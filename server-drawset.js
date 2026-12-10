/* Drawing sets: 1,000+ drawings from one ZIP upload or one SharePoint link, analysed on the server.
   The browser only uploads (or sends the link) and then receives the finished results, so the page never has to
   unzip, read or upload hundreds of drawings itself.

   One job = one drawing set, kept in DATA_DIR/drawsets/<job id>/
     source.zip        the uploaded ZIP (or the ZIP found behind a SharePoint link)
     files/            every PDF / DXF / other file, unpacked or downloaded (originals, for View)
     manifest.json     the file list (name, folder inside the ZIP, type, size, SHA-256)
     results.json      per drawing: title block, dimensions, material, weight, child BOM rows, operation lengths
     job.json          status and counts
   PDF and DXF files are analysed in isolated worker processes (server-drawset-worker.js) with the same readers as
   the browser (core.js, rfq-parse.js, drawing-extract.js, pdf.js). Other files (DWG, STEP, XLSX ...) are listed.

   API: /api/drawset?op=...
     POST upload&name=<zip name>   body = the ZIP (application/octet-stream, streamed to disk)
     POST upload-start&id          {name, size} opens a resumable ZIP upload
     POST upload-part&id&offset&length   body = the next ZIP segment
     POST upload-finish&id         queues the ZIP after all bytes are saved
     POST sharepoint                {url}  SharePoint / OneDrive folder link, sharing link, or link to a ZIP
     GET  status&id                 GET results&id (gzip)      GET file&id&n      GET list
     POST rerun&id   POST cancel&id   POST lookup {hashes}   POST delete&id (admin)
     GET/POST spconfig (admin)      Microsoft Graph app registration for SharePoint
   Settings (environment): DRAWSET_WORKERS, DRAWSET_MAX_MB (ZIP size, default 4096), DRAWSET_MAX_FILES (10000),
     NODE_USE_ENV_PROXY=1 + HTTPS_PROXY when the server reaches the internet through a proxy. */
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const { Readable, Transform } = require('stream');
const { fork } = require('child_process');
const DRAWSET_LAYOUT = require('./js/drawset-layout');
const MEASUREMENT_VERSION = 6;

module.exports = function drawsets(opts) {
  const { ROOT, DATA_DIR, sendJson, audit } = opts;
  const DIR = path.join(DATA_DIR, 'drawsets');
  const SP_FILE = path.join(DATA_DIR, 'sharepoint.json');
  const MAX_UPLOAD = (Number(process.env.DRAWSET_MAX_MB) || 4096) * 1024 * 1024;
  const MAX_FILES = Number(process.env.DRAWSET_MAX_FILES) || 10000;
  const MAX_ENTRY = 600 * 1024 * 1024;          // one file inside a ZIP / one SharePoint file
  const MAX_TOTAL = 40 * 1024 * 1024 * 1024;    // all files of one set, unpacked
  const MB = 1024 * 1024;
  const UPLOAD_PART = 8 * MB;
  const CPUS = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  const CPU_LIMIT = Math.max(1, CPUS - 1);
  const configuredWorkers = Number(process.env.DRAWSET_WORKERS);
  const WORKERS = Number.isInteger(configuredWorkers) && configuredWorkers > 0
    ? Math.min(CPU_LIMIT, configuredWorkers) : Math.min(CPU_LIMIT, 8);
  const FILE_TIMEOUT = 120 * 1000;
  const GRAPH = (process.env.DRAWSET_GRAPH_BASE || 'https://graph.microsoft.com/v1.0').replace(/\/$/, '');
  const LOGIN = (process.env.DRAWSET_LOGIN_BASE || 'https://login.microsoftonline.com').replace(/\/$/, '');
  const ANALYSE = { pdf: 'pdf', dxf: 'dxf' };
  const jobs = new Map();
  const queue = [];
  const receiving = new Set();
  let running = null;
  let runningPool = null;
  fs.mkdirSync(DIR, { recursive: true });

  /* ---------------- helpers ---------------- */
  const nowIso = () => new Date().toISOString();
  const err = (code, msg) => Object.assign(new Error(msg), { code });
  const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const extOf = (n) => (String(n).match(/\.([A-Za-z0-9]+)$/) || [, ''])[1].toLowerCase();
  const safeBase = (n) => String(n || 'file').replace(/[\u0000-\u001f<>:"|?*\\/]+/g, '_').replace(/^\.+/, '_').slice(0, 150) || 'file';
  const safeRel = (p) => String(p || '').replace(/\\/g, '/').split('/').filter((s) => s && s !== '.' && s !== '..').map(safeBase).join('/');
  const jobDir = (id) => path.join(DIR, id);
  const zipPath = (job) => path.join(jobDir(job.id), 'source.zip');
  function canRerunZip(job) {
    return job.source === 'zip' && (job.uploadSize ? job.bytes === job.uploadSize : !!job.hash) &&
      job.phase !== 'invalid ZIP' && !/no ZIP directory found|not a ZIP archive/i.test(job.error || '');
  }
  function summary(j) {
    if (!j) return null;
    const out = {};
    ['id', 'source', 'name', 'url', 'state', 'phase', 'at', 'by', 'byName', 'startedAt', 'finishedAt', 'total', 'done', 'failed', 'counts', 'bytes', 'uploadSize', 'downloaded', 'error', 'master', 'masterName', 'layoutVersion', 'measurementVersion', 'mainCount', 'childCount', 'existingId', 'hash', 'setHash', 'note'].forEach((k) => { if (j[k] !== undefined) out[k] = j[k]; });
    if (j.source === 'zip') out.canRerun = canRerunZip(j);
    return out;
  }
  let saveTimer = new Map();
  function saveJob(j, now) {
    const write = () => { saveTimer.delete(j.id); try { writeJson(path.join(jobDir(j.id), 'job.json'), summary(j)); } catch (e) { /* disk full etc. is reported by the next step */ } };
    if (now) { clearTimeout(saveTimer.get(j.id)); write(); return; }
    if (!saveTimer.has(j.id)) saveTimer.set(j.id, setTimeout(write, 1500));
  }
  function readJson(file, dflt) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return dflt; } }
  function writeJson(file, obj) { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(obj)); fs.renameSync(tmp, file); }

  /* index of every analysed file (SHA-256 -> set + position) and of every source (ZIP hash / SharePoint set hash) */
  const INDEX = path.join(DIR, 'index.json');
  let index = readJson(INDEX, { files: {}, sources: {} });
  function indexJob(j, manifest) {
    index.sources[j.hash || j.setHash] = j.id;
    manifest.forEach((f) => { if (f.hash) index.files[f.hash] = { id: j.id, n: f.n }; });
    writeJson(INDEX, index);
  }
  function unindexJob(id) {
    Object.keys(index.sources).forEach((h) => { if (index.sources[h] === id) delete index.sources[h]; });
    Object.keys(index.files).forEach((h) => { if (index.files[h].id === id) delete index.files[h]; });
    writeJson(INDEX, index);
  }

  /* ---------------- startup: reload jobs; a set interrupted by a restart is analysed again ---------------- */
  function init() {
    fs.readdirSync(DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).forEach((d) => {
      const j = readJson(path.join(DIR, d.name, 'job.json'), null); if (!j || !j.id) return;
      if (j.state === 'duplicate' && Date.now() - Date.parse(j.finishedAt || j.at) > 86400000) { fs.rmSync(path.join(DIR, d.name), { recursive: true, force: true }); return; }
      jobs.set(j.id, j);
      if (j.state === 'receiving' && !j.uploadSize) {
        j.state = 'failed'; j.error = 'The ZIP upload was interrupted. Select the original ZIP to upload it again.'; j.finishedAt = nowIso(); saveJob(j, true);
      }
      if (['queued', 'collecting', 'analysing'].indexOf(j.state) >= 0) {
        if (fs.existsSync(path.join(jobDir(j.id), 'manifest.json'))) { j.state = 'queued'; j.phase = 'restarted after a server restart'; queue.push(j.id); }
        else if (j.source === 'zip' && fs.existsSync(path.join(jobDir(j.id), 'source.zip'))) { j.state = 'queued'; queue.push(j.id); }
        else { j.state = 'failed'; j.error = 'The server restarted while the files were being collected. Start the upload again.'; }
        saveJob(j, true);
      }
    });
    pump();
  }

  /* ---------------- ZIP reading straight from disk (ZIP64, data descriptors, folders) ---------------- */
  async function zipEntries(file) {
    const fh = await fsp.open(file, 'r');
    try {
      const size = (await fh.stat()).size;
      if (size < 22) throw err(400, 'The file is not a ZIP archive.');
      const tailLen = Math.min(size, 65557 + 20), tail = Buffer.alloc(tailLen);
      await fh.read(tail, 0, tailLen, size - tailLen);
      let e = -1; for (let p = tailLen - 22; p >= 0; p--) if (tail.readUInt32LE(p) === 0x06054b50) { e = p; break; }
      if (e < 0) {
        const head = Buffer.alloc(4); await fh.read(head, 0, 4, 0);
        if (head.toString('latin1') === '7z¼¯') throw err(400, 'This is a 7-Zip (.7z) archive. Save the drawings as a normal .zip (Windows: select them, right-click, Send to, Compressed (zipped) folder).');
        if (head.toString('latin1', 0, 4) === 'Rar!') throw err(400, 'This is a RAR archive. Save the drawings as a normal .zip.');
        throw err(400, 'The ZIP file is damaged or incomplete (no ZIP directory found).');
      }
      let count = tail.readUInt16LE(e + 10), cdSize = tail.readUInt32LE(e + 12), cdOff = tail.readUInt32LE(e + 16);
      if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) {
        const loc = e - 20;
        if (loc < 0 || tail.readUInt32LE(loc) !== 0x07064b50) throw err(400, 'The ZIP64 directory could not be found.');
        const z64Off = Number(tail.readBigUInt64LE(loc + 8)), z = Buffer.alloc(56); await fh.read(z, 0, 56, z64Off);
        if (z.readUInt32LE(0) !== 0x06064b50) throw err(400, 'The ZIP64 directory is damaged.');
        count = Number(z.readBigUInt64LE(32)); cdSize = Number(z.readBigUInt64LE(40)); cdOff = Number(z.readBigUInt64LE(48));
      }
      if (cdSize > 512 * 1024 * 1024) throw err(400, 'The ZIP directory is too large.');
      const cd = Buffer.alloc(cdSize); await fh.read(cd, 0, cdSize, cdOff);
      const out = []; let p = 0;
      for (let i = 0; i < count; i++) {
        if (cd.readUInt32LE(p) !== 0x02014b50) throw err(400, 'The ZIP directory is damaged (entry ' + (i + 1) + ').');
        const flags = cd.readUInt16LE(p + 8), method = cd.readUInt16LE(p + 10);
        let csize = cd.readUInt32LE(p + 20), usize = cd.readUInt32LE(p + 24), lho = cd.readUInt32LE(p + 42);
        const nl = cd.readUInt16LE(p + 28), xl = cd.readUInt16LE(p + 30), cl = cd.readUInt16LE(p + 32);
        const rawName = cd.subarray(p + 46, p + 46 + nl);
        let x = p + 46 + nl; const xEnd = x + xl;
        while (x + 4 <= xEnd) {
          const id = cd.readUInt16LE(x), len = cd.readUInt16LE(x + 2); let q = x + 4;
          if (id === 0x0001) {
            if (usize === 0xffffffff) { usize = Number(cd.readBigUInt64LE(q)); q += 8; }
            if (csize === 0xffffffff) { csize = Number(cd.readBigUInt64LE(q)); q += 8; }
            if (lho === 0xffffffff) { lho = Number(cd.readBigUInt64LE(q)); q += 8; }
          }
          x += 4 + len;
        }
        p = xEnd + cl;
        let name; if (flags & 0x800) name = rawName.toString('utf8'); else { name = rawName.toString('utf8'); if (name.indexOf('�') >= 0) name = rawName.toString('latin1'); }
        name = name.replace(/\\/g, '/');
        if (/\/$/.test(name) || /(^|\/)__MACOSX\//.test(name)) continue;
        const base = name.split('/').pop(); if (!base || /^\._/.test(base) || /^(thumbs\.db|desktop\.ini|\.ds_store)$/i.test(base)) continue;
        out.push({ path: name, name: base, method, csize, usize, lho, encrypted: !!(flags & 1) });
      }
      return out;
    } finally { await fh.close(); }
  }
  function meter(limit, hash) {
    let n = 0;
    return new Transform({ transform(chunk, enc, cb) { n += chunk.length; if (n > limit) return cb(err(400, 'A file is larger than ' + Math.round(limit / 1048576) + ' MB')); if (hash) hash.update(chunk); cb(null, chunk); } });
  }
  async function extractEntry(zipFile, ent, dest) {
    const fh = await fsp.open(zipFile, 'r'); let start;
    try {
      const h = Buffer.alloc(30); await fh.read(h, 0, 30, ent.lho);
      if (h.readUInt32LE(0) !== 0x04034b50) throw err(400, 'damaged entry');
      start = ent.lho + 30 + h.readUInt16LE(26) + h.readUInt16LE(28);
    } finally { await fh.close(); }
    const hash = crypto.createHash('sha256');
    const src = ent.csize ? fs.createReadStream(zipFile, { start, end: start + ent.csize - 1 }) : require('stream').Readable.from([]);
    const steps = [src];
    if (ent.method === 8) steps.push(zlib.createInflateRaw());
    else if (ent.method !== 0) throw err(400, 'compression method ' + ent.method + ' is not supported (use normal ZIP compression)');
    steps.push(meter(Math.min(MAX_ENTRY, Math.max(ent.usize * 1.01 + 1024, 1024)), hash), fs.createWriteStream(dest));
    await pipeline(steps);
    return hash.digest('hex');
  }

  /* ---------------- worker pool ---------------- */
  function availableMemory() { return Math.min(os.freemem(), process.availableMemory?.() ?? Infinity); }
  function workerCount(remaining, largest, maximum, idle) {
    // An idle parser already occupies part of the budget. Drawing libraries can
    // expand source files several times over when building text or geometry.
    const budget = Math.max(0, availableMemory() - 192 * MB) + idle * 32 * MB;
    const perDrawing = 96 * MB + 6 * largest;
    return Math.max(1, Math.min(maximum, Math.ceil(remaining / 16), Math.floor(budget / perDrawing)));
  }

  function makePool() {
    const slots = new Map();
    function spawn(lane, heap) {
      const child = fork(path.join(ROOT, 'server-drawset-worker.js'), [], {
        execArgv: ['--max-old-space-size=' + heap], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        serialization: 'advanced', windowsHide: true,
      });
      const slot = { child, heap, ready: false };
      slots.set(lane, slot);
      child.on('error', () => {}); // the task settles on close even if the process failed to launch
      child.on('message', (m) => { if (m.ready) slot.ready = true; });
      slot.closed = new Promise((resolve) => child.once('close', () => { slots.delete(lane); resolve(); }));
      return slot;
    }
    function run(lane, heap, task) {
      const slot = slots.get(lane) || spawn(lane, heap), { child } = slot;
      return new Promise((resolve, reject) => {
        let error = '';
        const timer = setTimeout(() => {
          error = 'took longer than ' + FILE_TIMEOUT / 1000 + ' s; check this drawing manually';
          child.kill();
        }, FILE_TIMEOUT);
        function cleanup() {
          clearTimeout(timer);
          child.off('message', onResult);
          child.off('close', onClose);
        }
        function onResult(result) {
          if (error || result.ready || result.n !== task.n) return;
          cleanup();
          resolve(result);
        }
        function onClose() {
          cleanup();
          if (!slot.ready) return reject(Error(error || 'A drawing worker could not start. Check the Node service and drawing reader files.'));
          resolve({ n: task.n, ok: false, error: error || 'the drawing worker exited while reading this file; check the drawing manually' });
        }
        child.on('message', onResult);
        child.once('close', onClose);
        child.send(task, (e) => { if (e) child.kill(); });
      });
    }
    async function resize(size, heap) {
      const stopped = [];
      for (const [lane, slot] of slots) {
        if (lane < size && slot.heap === heap) continue;
        slot.child.kill();
        stopped.push(slot.closed);
      }
      await Promise.all(stopped);
    }
    return { run, resize, size: () => slots.size };
  }

  /* ---------------- master drawing: lists the others in its BOM and is not listed by any other ---------------- */
  function findMaster(infos) {
    const keys = new Map(infos.map((a) => [a.key, a]));
    const owners = new Map();
    for (const a of infos) {
      a.hits = 0;
      for (const p of a.parts) {
        if (keys.has(p) && keys.get(p) !== a) a.hits++;
        if (!owners.has(p)) owners.set(p, a);
        else if (owners.get(p) !== a) owners.set(p, null);
      }
    }
    const sortedParts = infos.length <= 3000 ? Array.from(owners.keys()).sort() : [];
    const listedByOther = (key, a) => owners.has(key) && owners.get(key) !== a;
    function isListed(a) {
      if (listedByOther(a.key, a)) return true;
      if (a.key.length < 4 || !sortedParts.length) return false;
      for (let length = 4; length < a.key.length; length++) {
        if (listedByOther(a.key.slice(0, length), a)) return true;
      }
      let low = 0, high = sortedParts.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (sortedParts[mid] < a.key) low = mid + 1;
        else high = mid;
      }
      for (let i = low; i < sortedParts.length && sortedParts[i].startsWith(a.key); i++) {
        if (listedByOther(sortedParts[i], a)) return true;
      }
      return false;
    }
    const cands = infos.filter((a) => a.rows > 0), roots = cands.filter((a) => !isListed(a));
    const pool = (roots.length ? roots : cands).slice().sort((a, b) => b.hits - a.hits || b.rows - a.rows || b.pages - a.pages);
    return { master: pool[0] ? pool[0].f.n : null, candidates: pool.slice(0, 25).map((a) => ({ n: a.f.n, name: a.f.name, rows: a.rows, hits: a.hits })) };
  }

  /* ---------------- job runner (one set at a time; files inside a set in parallel) ---------------- */
  function pump() {
    if (running || !queue.length) return;
    const id = queue.shift(), j = jobs.get(id);
    if (!j || j.state === 'cancelled') return pump();
    running = id;
    runJob(j).catch((e) => { if (!cancelled(j)) { j.state = 'failed'; j.error = e.message || String(e); j.finishedAt = nowIso(); saveJob(j, true); } })
      .finally(() => { running = null; setImmediate(pump); });
  }
  const cancelled = (j) => j.state === 'cancelled';
  async function runJob(j) {
    j.state = 'collecting'; j.startedAt = j.startedAt || nowIso(); j.error = ''; saveJob(j, true);
    const dir = jobDir(j.id), filesDir = path.join(dir, 'files'), manFile = path.join(dir, 'manifest.json');
    let manifest = readJson(manFile, null);
    if (!manifest) {
      if (j.source === 'zip' && !j.hash) {
        if (uploadOffset(j) !== j.uploadSize) { j.phase = 'invalid ZIP'; throw err(400, 'The stored ZIP is incomplete. Select the original ZIP to upload it again.'); }
        j.phase = 'checking ZIP'; j.total = 0; j.done = 0; saveJob(j);
        const hash = crypto.createHash('sha256');
        for await (const bytes of fs.createReadStream(zipPath(j))) {
          if (cancelled(j)) return;
          hash.update(bytes);
        }
        if (cancelled(j)) return;
        j.hash = hash.digest('hex');
        if (dupCheck(j)) return;
      }
      fs.mkdirSync(filesDir, { recursive: true });
      if (j.source === 'sharepoint') manifest = await collectSharePoint(j, filesDir);
      if (cancelled(j) || j.state === 'duplicate') return;
      if (j.source === 'zip' || j.zipFromSharePoint) manifest = await collectZip(j, path.join(dir, 'source.zip'), filesDir);
      if (cancelled(j) || j.state === 'duplicate') return;
      writeJson(manFile, manifest);
    }
    j.counts = { pdf: manifest.filter((f) => f.type === 'pdf').length, dxf: manifest.filter((f) => f.type === 'dxf').length, other: manifest.filter((f) => !ANALYSE[f.type]).length, skipped: manifest.filter((f) => f.skip).length };
    const layout = DRAWSET_LAYOUT.classify(manifest);
    if (layout.mains.length) { j.mainCount = layout.mains.length; j.childCount = layout.children.length; }
    const total = manifest.filter((f) => ANALYSE[f.type] && !f.skip).length;
    if (!total) throw err(400, 'No PDF or DXF drawings were found' + (manifest.length ? ' (found ' + manifest.length + ' other files).' : '.'));
    j.state = 'analysing'; j.phase = 'reading drawings'; j.total = total; j.done = 0; j.failed = 0; saveJob(j, true);
    const pool = runningPool = makePool();
    const resultFile = path.join(dir, 'results.json'), tmp = resultFile + '.tmp';
    const infos = [];
    async function* results() {
      yield '{"files":[';
      const batchSize = WORKERS * 4;
      for (let i = 0; i < manifest.length && !cancelled(j); i += batchSize) {
        const batch = manifest.slice(i, i + batchSize);
        const todo = batch.filter((f) => ANALYSE[f.type] && !f.skip);
        const largest = todo.reduce((max, f) => Math.max(max, f.size), 0);
        const width = todo.length ? workerCount(total - j.done, largest, Math.min(WORKERS, todo.length), pool.size()) : 0;
        const heapBudget = (availableMemory() / MB - 192) / Math.max(1, width) - 2 * largest / MB;
        const targetHeap = 128 + 4 * largest / MB;
        const heap = [2048, 1024, 512].find((size) => size <= heapBudget && size / 2 < targetHeap) || 256;
        await pool.resize(width, heap);
        const parsed = new Map();
        let next = 0, stopped = false;
        const lane = async (_, slot) => {
          try {
            while (next < todo.length && !stopped && !cancelled(j)) {
              const f = todo[next++];
              const r = await pool.run(slot, heap, { n: f.n, file: path.join(filesDir, f.stored), name: f.name, type: f.type });
              if (stopped || cancelled(j)) break;
              parsed.set(f.n, r); j.done++; if (!r.ok) j.failed++; saveJob(j);
            }
          } catch (e) {
            stopped = true;
            throw e;
          }
        };
        await Promise.all(Array.from({ length: width }, lane));
        if (cancelled(j)) return;
        for (const f of batch) {
          const r = parsed.get(f.n), out = { n: f.n, name: f.name, rel: f.rel, type: f.type, size: f.size, hash: f.hash };
          if (f.skip) out.error = f.skip;
          else if (r?.ok) { out.pages = r.pages; out.detail = r.detail; }
          else if (r) out.error = r.error || 'could not be read';
          if (f.type === 'pdf' && out.detail) {
            const children = out.detail.children || [];
            infos.push({ f, key: norm(f.name.replace(/\.[^.]+$/, '')), parts: children.map((row) => norm(row.partNo)).filter(Boolean), rows: children.length, pages: out.pages || 0 });
          }
          yield (f.n ? ',' : '') + JSON.stringify(out);
        }
      }
      if (cancelled(j)) return;
      await pool.resize(0);
      const m = findMaster(infos);
      if (layout.mains.length && !layout.mains.some((drawing) => drawing.n === m.master)) m.master = layout.mains[0].n;
      j.master = m.master; j.masterName = m.master == null ? '' : manifest[m.master].name;
      yield '],"master":' + JSON.stringify(m.master) + ',"mains":' + JSON.stringify(layout.mains.map((drawing) => drawing.n)) + ',"candidates":' + JSON.stringify(m.candidates) + '}';
    }
    try {
      await pipeline(Readable.from(results(), { objectMode: false }), fs.createWriteStream(tmp));
      if (cancelled(j)) return;
      await fsp.rename(tmp, resultFile);
      if (cancelled(j)) return;
    } finally {
      await pool.resize(0);
      runningPool = null;
      await fsp.rm(tmp, { force: true });
    }
    if (cancelled(j)) return;
    indexJob(j, manifest);
    j.state = 'done'; j.phase = ''; j.measurementVersion = MEASUREMENT_VERSION; j.finishedAt = nowIso(); saveJob(j, true);
    audit(j.by, [{ table: 'drawsets', op: 'analysed', id: j.id, key: j.name + ' · ' + manifest.length + ' files · ' + j.failed + ' failed' }]);
  }
  async function collectZip(j, zipFile, filesDir) {
    j.phase = 'unpacking ZIP'; saveJob(j);
    const entries = await zipEntries(zipFile).catch((e) => { if (e.code === 400 && !cancelled(j)) j.phase = 'invalid ZIP'; throw e; });
    if (entries.length > MAX_FILES) throw err(400, 'The ZIP has ' + entries.length + ' files; the limit is ' + MAX_FILES + '.');
    const total = entries.reduce((a, e) => a + e.usize, 0);
    if (total > MAX_TOTAL) throw err(400, 'The ZIP unpacks to ' + Math.round(total / 1073741824) + ' GB, more than the limit.');
    const manifest = new Array(entries.length), groups = [], byName = new Map();
    const structured = DRAWSET_LAYOUT.classify(entries).mains.length > 0;
    entries.forEach((entry, n) => {
      const key = (structured ? entry.path : entry.name).toUpperCase();
      if (!ANALYSE[extOf(entry.name)]) { groups.push([n]); return; }
      if (!byName.has(key)) { const group = []; byName.set(key, group); groups.push(group); }
      byName.get(key).push(n);
    });
    j.total = entries.length; j.done = 0; saveJob(j);
    let next = 0;
    const unpack = async () => {
      while (next < groups.length && !cancelled(j)) {
        let firstCopy = '';
        for (const n of groups[next++]) {
          if (cancelled(j)) return;
          const e = entries[n], type = extOf(e.name), stored = n + '-' + safeBase(e.name);
          const item = { n, name: e.name, rel: safeRel(e.path), type, size: e.usize, stored, hash: null };
          if (e.encrypted) item.skip = 'password protected';
          else if (e.usize > MAX_ENTRY) item.skip = 'larger than ' + Math.round(MAX_ENTRY / 1048576) + ' MB';
          else if (firstCopy) item.skip = 'same file name as ' + firstCopy + '; first copy used';
          else if (ANALYSE[type] || /^(dwg|step|stp|igs|iges|xlsx|xls|csv)$/.test(type)) {
            try { item.hash = await extractEntry(zipFile, e, path.join(filesDir, stored)); } catch (x) { item.skip = x.message; }
          }
          if (ANALYSE[type] && !item.skip) firstCopy = item.rel;
          manifest[n] = item; j.done++; saveJob(j);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, WORKERS, Math.ceil(groups.length / 64)) }, unpack));
    j.layoutVersion = 1;
    return manifest;
  }

  /* ---------------- SharePoint (Microsoft Graph, app registration with Sites.Read.All or Sites.Selected) ---------------- */
  function spCfg() { return readJson(SP_FILE, {}); }
  let tokenCache = null;
  async function token(cfg) {
    if (!cfg.tenantId || !cfg.clientId || !cfg.clientSecret) throw err(400, 'SharePoint is not connected yet. An administrator opens SharePoint settings (next to the link box) and enters the Microsoft app registration.');
    if (tokenCache && tokenCache.key === cfg.tenantId + cfg.clientId && tokenCache.exp > Date.now() + 60000) return tokenCache.token;
    const body = new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' });
    const r = await fetch(LOGIN + '/' + encodeURIComponent(cfg.tenantId) + '/oauth2/v2.0/token', { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    const b = await r.json().catch(() => ({}));
    if (!r.ok || !b.access_token) throw err(502, 'Microsoft sign-in for the app failed: ' + (b.error_description || b.error || 'HTTP ' + r.status).split('\r\n')[0]);
    tokenCache = { key: cfg.tenantId + cfg.clientId, token: b.access_token, exp: Date.now() + (Number(b.expires_in) || 3600) * 1000 };
    return b.access_token;
  }
  async function graph(cfg, url, tries) {
    tries = tries || 0;
    const r = await fetch(/^https?:/.test(url) ? url : GRAPH + url, { headers: { Authorization: 'Bearer ' + await token(cfg), Accept: 'application/json' } });
    if ((r.status === 429 || r.status === 503 || r.status === 504) && tries < 6) { await new Promise((res) => setTimeout(res, Math.min(60, Number(r.headers.get('retry-after')) || 2 ** tries) * 1000)); return graph(cfg, url, tries + 1); }
    const b = await r.json().catch(() => ({}));
    if (!r.ok) throw err(r.status === 404 ? 404 : r.status === 401 || r.status === 403 ? 403 : 502, (b.error && b.error.message) || ('Microsoft Graph HTTP ' + r.status));
    return b;
  }
  function allowedHost(h, cfg) {
    h = String(h || '').toLowerCase();
    const extra = String(cfg.allowedHosts || '').toLowerCase().split(/[\s,;]+/).filter(Boolean);
    return /\.sharepoint\.com$/.test(h) || /\.sharepoint-df\.com$/.test(h) || /^[a-z0-9-]+-my\.sharepoint\.com$/.test(h) || extra.some((x) => h === x || h.endsWith('.' + x));
  }
  const shareId = (u) => 'u!' + Buffer.from(u, 'utf8').toString('base64').replace(/=+$/, '').replace(/\//g, '_').replace(/\+/g, '-');
  async function resolveLink(cfg, link) {
    let u; try { u = new URL(String(link).trim()); } catch (e) { throw err(400, 'That is not a valid link.'); }
    if (u.protocol !== 'https:' || !allowedHost(u.hostname, cfg)) throw err(400, 'Use a SharePoint or OneDrive link (https://<company>.sharepoint.com/...).');
    try { return await graph(cfg, '/shares/' + shareId(u.href) + '/driveItem'); }
    catch (e) { if (e.code !== 404 && e.code !== 403 && e.code !== 502) throw e; }
    // a plain library / folder address, e.g. .../sites/Eng/Shared Documents/RFQ 123 or .../AllItems.aspx?id=/sites/Eng/Shared Documents/RFQ 123
    let p = u.searchParams.get('id') || u.searchParams.get('RootFolder') || decodeURIComponent(u.pathname);
    p = p.replace(/\/Forms\/[^/]+\.aspx$/i, '').replace(/\/[^/]+\.aspx$/i, '');
    const m = p.match(/^\/(sites|teams)\/([^/]+)(\/.*)?$/i);
    const site = await graph(cfg, '/sites/' + u.hostname + (m ? ':/' + m[1] + '/' + m[2] : ''));
    const drives = (await graph(cfg, '/sites/' + site.id + '/drives')).value || [];
    let best = null, bestLen = -1;
    drives.forEach((d) => { let dp; try { dp = decodeURIComponent(new URL(d.webUrl).pathname).replace(/\/$/, ''); } catch (e) { return; } if ((p + '/').toLowerCase().startsWith((dp + '/').toLowerCase()) && dp.length > bestLen) { best = { d, dp }; bestLen = dp.length; } });
    if (!best) throw err(404, 'The folder was not found in SharePoint. Copy the link with Share -> Copy link, or the address from the browser while the folder is open.');
    const rest = p.slice(best.dp.length).replace(/^\/+/, '');
    return graph(cfg, '/drives/' + best.d.id + (rest ? '/root:/' + rest.split('/').map(encodeURIComponent).join('/') : '/root'));
  }
  async function listTree(cfg, driveId, item, j) {
    const out = [], stack = [{ id: item.id, prefix: '' }];
    while (stack.length) {
      const cur = stack.pop();
      let url = '/drives/' + driveId + '/items/' + cur.id + '/children?$top=999';
      while (url) {
        if (cancelled(j)) return out;
        const b = await graph(cfg, url);
        (b.value || []).forEach((it) => {
          if (it.folder) stack.push({ id: it.id, prefix: cur.prefix + it.name + '/' });
          else if (it.file) out.push({ id: it.id, name: it.name, rel: cur.prefix + it.name, size: it.size || 0, eTag: it.eTag || it.cTag || '', modified: it.lastModifiedDateTime || '', url: it['@microsoft.graph.downloadUrl'] || '' });
        });
        url = b['@odata.nextLink'] || '';
        j.phase = 'listing SharePoint folder · ' + out.length + ' files found'; saveJob(j);
        if (out.length > MAX_FILES) throw err(400, 'The folder has more than ' + MAX_FILES + ' files.');
      }
    }
    return out;
  }
  async function download(cfg, driveId, f, dest, tries) {
    tries = tries || 0;
    let url = f.url, headers = {};
    if (url) { let h; try { h = new URL(url).hostname; } catch (e) { h = ''; } if (!allowedHost(h, cfg)) url = ''; }
    if (!url) { url = GRAPH + '/drives/' + driveId + '/items/' + f.id + '/content'; headers = { Authorization: 'Bearer ' + await token(cfg) }; }
    const r = await fetch(url, { headers, redirect: 'follow' });
    if ((r.status === 429 || r.status === 503 || r.status === 504 || r.status === 401) && tries < 5) {
      await new Promise((res) => setTimeout(res, Math.min(60, Number(r.headers.get('retry-after')) || 2 ** tries) * 1000));
      return download(cfg, driveId, Object.assign({}, f, { url: '' }), dest, tries + 1);
    }
    if (!r.ok || !r.body) throw err(502, 'download failed (HTTP ' + r.status + ')');
    const hash = crypto.createHash('sha256');
    await pipeline(require('stream').Readable.fromWeb(r.body), meter(MAX_ENTRY, hash), fs.createWriteStream(dest));
    return hash.digest('hex');
  }
  async function collectSharePoint(j, filesDir) {
    const cfg = spCfg();
    j.phase = 'opening SharePoint link'; saveJob(j);
    const item = await resolveLink(cfg, j.url);
    const driveId = item.parentReference && item.parentReference.driveId;
    if (!driveId) throw err(502, 'SharePoint did not return the document library of this link.');
    let list;
    if (item.folder) list = await listTree(cfg, driveId, item, j);
    else list = [{ id: item.id, name: item.name, rel: item.name, size: item.size || 0, eTag: item.eTag || '', url: item['@microsoft.graph.downloadUrl'] || '' }];
    if (item.name) j.name = item.name;
    // a link to a single ZIP file: download it and unpack it like an upload
    if (list.length === 1 && extOf(list[0].name) === 'zip') {
      j.phase = 'downloading ZIP from SharePoint'; saveJob(j);
      j.hash = await download(cfg, driveId, list[0], path.join(jobDir(j.id), 'source.zip'));
      j.zipFromSharePoint = true; j.setHash = j.hash;
      if (dupCheck(j)) return null;
      return null;
    }
    // the same folder content analysed before (same names, sizes and versions) -> offer the earlier result
    j.setHash = crypto.createHash('sha256').update(list.map((f) => f.rel + '|' + f.size + '|' + f.eTag).sort().join('\n')).digest('hex');
    if (dupCheck(j)) return null;
    const keep = list.filter((f) => ANALYSE[extOf(f.name)] || /^(dwg|step|stp|xlsx|xls|csv)$/.test(extOf(f.name)));
    j.counts = { pdf: keep.filter((f) => extOf(f.name) === 'pdf').length, dxf: keep.filter((f) => extOf(f.name) === 'dxf').length, other: list.length - keep.length };
    j.phase = 'downloading from SharePoint'; j.total = keep.length; j.downloaded = 0; saveJob(j);
    const manifest = [], seen = new Map(); let next = 0;
    const structured = DRAWSET_LAYOUT.classify(keep).mains.length > 0;
    keep.forEach((f, n) => {
      const type = extOf(f.name), item2 = { n, name: f.name, rel: safeRel(f.rel), type, size: f.size, stored: n + '-' + safeBase(f.name), hash: null, src: f };
      const key = (structured ? f.rel : f.name).toUpperCase();
      if (ANALYSE[type] && seen.has(key)) item2.skip = 'same file name as ' + seen.get(key) + '; first copy used';
      else if (f.size > MAX_ENTRY) item2.skip = 'larger than ' + Math.round(MAX_ENTRY / 1048576) + ' MB';
      if (ANALYSE[type] && !item2.skip) seen.set(key, item2.rel);
      manifest.push(item2);
    });
    const lane = async () => {
      while (next < manifest.length && !cancelled(j)) {
        const m = manifest[next++];
        if (!m.skip) { try { m.hash = await download(cfg, driveId, m.src, path.join(filesDir, m.stored)); } catch (e) { m.skip = e.message; } }
        j.downloaded++; j.done = j.downloaded; saveJob(j);
      }
    };
    await Promise.all(Array.from({ length: 6 }, lane));
    manifest.forEach((m) => { delete m.src; });
    return manifest;
  }
  function dupCheck(j) {
    const prev = index.sources[j.setHash || j.hash];
    const pj = prev && jobs.get(prev);
    if (pj && ((j.source === 'zip' && !pj.layoutVersion) || (Number(pj.measurementVersion) || 0) < MEASUREMENT_VERSION)) return false;
    if (pj && pj.id !== j.id && pj.state === 'done' && !j.force) {
      j.state = 'duplicate'; j.existingId = pj.id; j.finishedAt = nowIso(); saveJob(j, true);
      // the earlier set already holds these files; keep only job.json so the browser can read the answer
      ['source.zip', 'files', 'manifest.json'].forEach((n) => fs.rmSync(path.join(jobDir(j.id), n), { recursive: true, force: true }));
      return true;
    }
    return false;
  }

  /* ---------------- HTTP ---------------- */
  function newJob(user, fields) {
    const j = Object.assign({ id: crypto.randomUUID(), state: 'queued', phase: '', at: nowIso(), by: user.username, byName: user.name || user.username, total: 0, done: 0, failed: 0, counts: {} }, fields);
    fs.mkdirSync(jobDir(j.id), { recursive: true });
    writeJson(path.join(jobDir(j.id), 'job.json'), summary(j));
    jobs.set(j.id, j);
    return j;
  }
  function uploadOffset(job) { return fs.statSync(zipPath(job), { throwIfNoEntry: false })?.size || 0; }
  function uploadReply(res, job) {
    return sendJson(res, 200, { job: summary(job), received: job.state === 'receiving' ? uploadOffset(job) : job.bytes || 0,
      existing: job.existingId ? summary(jobs.get(job.existingId)) : null });
  }
  function queueUpload(job) {
    job.state = 'queued'; job.phase = 'waiting'; saveJob(job, true); queue.push(job.id); pump();
    audit(job.by, [{ table: 'drawsets', op: 'upload', id: job.id, key: job.name + ' ' + job.bytes + ' bytes' }]);
  }
  async function receivePart(req, res, job, offset, length) {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1 || length > UPLOAD_PART || offset + length > job.uploadSize ||
        (req.headers['content-length'] !== undefined && Number(req.headers['content-length']) !== length)) {
      req.resume();
      return sendJson(res, 400, { error: 'Invalid ZIP upload segment.' });
    }
    if (offset !== uploadOffset(job)) { req.resume(); return uploadReply(res, job); }
    receiving.add(job.id);
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size <= length) chunks.push(chunk);
      }
      if (size !== length) return sendJson(res, 400, { error: 'The ZIP segment ended early. Retry this upload.', retry: true });
      if (cancelled(job)) return sendJson(res, 409, { error: 'This upload was cancelled.' });
      await fsp.appendFile(zipPath(job), Buffer.concat(chunks, size));
      if (cancelled(job)) return sendJson(res, 409, { error: 'This upload was cancelled.' });
      return uploadReply(res, job);
    } catch (e) {
      if (req.aborted || res.destroyed) return;
      if (e.code === 'ENOSPC') return sendJson(res, 507, { error: 'The server has run out of disk space for this ZIP.' });
      throw e;
    } finally {
      try { if (cancelled(job)) await fsp.rm(zipPath(job), { force: true }); }
      finally { receiving.delete(job.id); }
    }
  }
  async function sendResults(req, res, file, job) {
    const handle = await fsp.open(file, 'r').catch((e) => { if (e.code !== 'ENOENT') throw e; return null; });
    if (!handle) return sendJson(res, 404, { error: job ? 'Results are missing.' : 'No saved lines for this drawing set yet.' });
    const stream = handle.createReadStream({ start: job ? 1 : 0 });
    async function* body() {
      if (job) yield '{"job":' + JSON.stringify(summary(job)) + ',';
      yield* stream;
    }
    const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    res.writeHead(200, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Vary: 'Accept-Encoding' }, gz ? { 'Content-Encoding': 'gzip' } : {}));
    try {
      const source = Readable.from(body(), { objectMode: false });
      if (gz) await pipeline(source, zlib.createGzip(), res);
      else await pipeline(source, res);
    } catch (e) {
      if (!res.destroyed) res.destroy(e);
    } finally { stream.destroy(); }
  }
  async function handle(req, res, user) {
    const q = new URL(req.url, 'http://x').searchParams, op = q.get('op') || '', id = q.get('id') || '';
    const j = id ? jobs.get(id) : null;
    const writer = user.role !== 'viewer';
    // JSON or binary upload content types require a cross-origin preflight in browsers.
    const binaryUpload = op === 'upload' || op === 'upload-part';
    if (req.method === 'POST' && !binaryUpload && !/json/i.test(req.headers['content-type'] || '')) return sendJson(res, 415, { error: 'JSON expected' });
    if (req.method === 'POST' && binaryUpload && !/^(application\/(octet-stream|zip|x-zip-compressed))(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
      req.resume(); return sendJson(res, 415, { error: 'ZIP upload expected' });
    }
    if (op === 'upload-start' && req.method === 'POST') {
      if (!writer) return sendJson(res, 403, { error: 'Your user is read-only.' });
      if (!/^[a-f0-9]{32}$/.test(id)) return sendJson(res, 400, { error: 'Invalid ZIP upload ID.' });
      const body = JSON.parse((await opts.readBody(req)) || '{}') || {}, name = safeBase(body.name || 'drawings.zip');
      const size = body.size;
      if (!Number.isSafeInteger(size) || size < 22) return sendJson(res, 400, { error: 'The selected file is too small to be a ZIP archive.' });
      if (size > MAX_UPLOAD) return sendJson(res, 413, { error: 'The ZIP exceeds the server limit of ' + Math.round(MAX_UPLOAD / MB) + ' MB.' });
      // Re-read after consuming the body so concurrent retries cannot create the same job twice.
      const prior = jobs.get(id);
      if (prior && (prior.by !== user.username || prior.uploadSize !== size || prior.name !== name)) return sendJson(res, 409, { error: 'This upload ID is already in use.' });
      return uploadReply(res, prior || newJob(user, { id, source: 'zip', name, uploadSize: size, state: 'receiving', phase: 'receiving ZIP' }));
    }
    if ((op === 'upload-part' || op === 'upload-finish') && req.method === 'POST') {
      if (!writer || (j && j.by !== user.username)) { req.resume(); return sendJson(res, 403, { error: 'Only the person who started the upload can continue it.' }); }
      if (!j || !j.uploadSize) { req.resume(); return sendJson(res, 404, { error: 'ZIP upload not found.' }); }
      if (j.state !== 'receiving') { req.resume(); return uploadReply(res, j); }
      if (receiving.has(j.id)) { req.resume(); return sendJson(res, 409, { error: 'A ZIP segment is still being saved.', retry: true }); }
      if (op === 'upload-part') return receivePart(req, res, j, Number(q.get('offset') ?? NaN), Number(q.get('length') ?? NaN));
      req.resume();
      const received = uploadOffset(j);
      if (received !== j.uploadSize) return sendJson(res, 409, { error: 'The ZIP upload is incomplete.', received });
      j.bytes = received;
      queueUpload(j);
      return uploadReply(res, j);
    }
    if (op === 'upload' && req.method === 'POST') {
      if (!writer) return sendJson(res, 403, { error: 'Your user is read-only.' });
      if (Number(req.headers['content-length']) > MAX_UPLOAD) { req.resume(); return sendJson(res, 413, { error: 'The ZIP exceeds the server limit of ' + Math.round(MAX_UPLOAD / MB) + ' MB.' }); }
      const name = safeBase(q.get('name') || 'drawings.zip');
      const job = newJob(user, { source: 'zip', name, state: 'receiving', phase: 'receiving ZIP' });
      const hash = crypto.createHash('sha256'), dest = path.join(jobDir(job.id), 'source.zip');
      receiving.add(job.id);
      try { await pipeline(req, meter(MAX_UPLOAD, hash), fs.createWriteStream(dest)); }
      catch (e) {
        await fsp.rm(dest, { force: true });
        if (!cancelled(job)) { job.state = 'failed'; job.error = 'The ZIP upload was interrupted. Select the original ZIP to upload it again.'; job.finishedAt = nowIso(); saveJob(job, true); }
        if (!res.destroyed) return sendJson(res, 400, { error: job.error || 'The ZIP upload was cancelled.' });
        return;
      }
      finally { receiving.delete(job.id); }
      job.hash = hash.digest('hex'); job.bytes = fs.statSync(dest).size;
      if (cancelled(job)) { saveJob(job, true); return sendJson(res, 200, { job: summary(job) }); }
      if (dupCheck(job)) return sendJson(res, 200, { job: summary(job), existing: summary(jobs.get(job.existingId)) });
      queueUpload(job);
      return sendJson(res, 200, { job: summary(job) });
    }
    if (op === 'sharepoint' && req.method === 'POST') {
      if (!writer) return sendJson(res, 403, { error: 'Your user is read-only.' });
      const b = JSON.parse((await opts.readBody(req)) || '{}'), url = String(b.url || '').trim();
      const cfg = spCfg();
      let u; try { u = new URL(url); } catch (e) { return sendJson(res, 400, { error: 'Paste the full SharePoint link (it starts with https://).' }); }
      if (u.protocol !== 'https:' || !allowedHost(u.hostname, cfg)) return sendJson(res, 400, { error: 'Use a SharePoint or OneDrive link (https://<company>.sharepoint.com/...).' });
      if (!cfg.tenantId || !cfg.clientId || !cfg.clientSecret) return sendJson(res, 400, { error: 'SharePoint is not connected yet. An administrator opens SharePoint settings (next to the link box) and enters the Microsoft app registration.' });
      const job = newJob(user, { source: 'sharepoint', url: u.href, name: decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || 'SharePoint folder'), force: !!b.force });
      queue.push(job.id); pump();
      audit(user.username, [{ table: 'drawsets', op: 'sharepoint', id: job.id, key: u.href.slice(0, 200) }]);
      return sendJson(res, 200, { job: summary(job) });
    }
    if (op === 'status' && req.method === 'GET') { if (!j) return sendJson(res, 404, { error: 'Drawing set not found' }); return sendJson(res, 200, { job: summary(j), queuePos: queue.indexOf(j.id) + 1, existing: j.existingId ? summary(jobs.get(j.existingId)) : null }); }
    if (op === 'results' && req.method === 'GET') {
      if (!j) return sendJson(res, 404, { error: 'Drawing set not found' });
      if (j.state !== 'done') return sendJson(res, 409, { error: 'The drawing set is not analysed yet.' });
      return sendResults(req, res, path.join(jobDir(j.id), 'results.json'), j);
    }
    if (op === 'file' && req.method === 'GET') {
      if (!j) return sendJson(res, 404, { error: 'Drawing set not found' });
      const man = readJson(path.join(jobDir(j.id), 'manifest.json'), []), f = man[Number(q.get('n'))];
      if (!f || !f.hash) return sendJson(res, 404, { error: 'File not found' });
      const full = path.join(jobDir(j.id), 'files', f.stored);
      if (!full.startsWith(path.join(jobDir(j.id), 'files') + path.sep) || !fs.existsSync(full)) return sendJson(res, 404, { error: 'File not found' });
      const type = { pdf: 'application/pdf', dxf: 'application/dxf' }[f.type] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': fs.statSync(full).size, 'Content-Disposition': (f.type === 'pdf' && q.get('view') ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(f.name), 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox', 'Cache-Control': 'private, max-age=3600' });
      return fs.createReadStream(full).pipe(res);
    }
    if (op === 'list' && req.method === 'GET') {
      const list = Array.from(jobs.values()).filter((x) => x.state !== 'duplicate').sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 40).map(summary);
      return sendJson(res, 200, { jobs: list, running, queued: queue.length, workers: WORKERS });
    }
    if (op === 'cancel' && req.method === 'POST') {
      if (!j) return sendJson(res, 404, { error: 'Drawing set not found' });
      if (user.role !== 'admin' && j.by !== user.username) return sendJson(res, 403, { error: 'Only the person who started it or an administrator can cancel.' });
      if (['done', 'failed', 'cancelled', 'duplicate'].indexOf(j.state) < 0) {
        const partial = j.state === 'receiving' && j.uploadSize;
        j.state = 'cancelled'; j.finishedAt = nowIso();
        const qi = queue.indexOf(j.id); if (qi >= 0) queue.splice(qi, 1);
        saveJob(j, true);
        if (partial && !receiving.has(j.id)) await fsp.rm(zipPath(j), { force: true });
        if (running === j.id && runningPool) await runningPool.resize(0);
      }
      return sendJson(res, 200, { job: summary(j) });
    }
    if (op === 'rerun' && req.method === 'POST') {
      if (!writer) return sendJson(res, 403, { error: 'Your user is read-only.' });
      if (!j) return sendJson(res, 404, { error: 'Drawing set not found' });
      if (running === j.id || receiving.has(j.id) || ['done', 'failed', 'cancelled'].indexOf(j.state) < 0) return sendJson(res, 409, { error: 'This drawing set is still being processed.' });
      if (j.source === 'zip' && !canRerunZip(j)) return sendJson(res, 409, { error: 'Select the original ZIP to upload it again.' });
      if (q.has('rebuild') && j.source === 'zip' && !j.layoutVersion) {
        if (!fs.existsSync(zipPath(j))) return sendJson(res, 409, { error: 'Select the original ZIP to upload it again.' });
        fs.rmSync(path.join(jobDir(j.id), 'manifest.json'), { force: true });
      }
      const dup = q.get('dup') ? jobs.get(q.get('dup')) : null;
      if (dup && dup.state === 'duplicate') { jobs.delete(dup.id); fs.rmSync(jobDir(dup.id), { recursive: true, force: true }); }
      try { fs.unlinkSync(path.join(jobDir(j.id), 'results.json')); } catch (e) { /* none */ }
      Object.assign(j, { state: 'queued', phase: 'analysing again', error: '', done: 0, failed: 0, finishedAt: null, startedAt: nowIso() }); saveJob(j, true); queue.push(j.id); pump();
      return sendJson(res, 200, { job: summary(j) });
    }
    // the RFQ-format lines of a drawing set (kept here, not in the shared data file, because 1,000+ lines are large)
    if (op === 'snapshot') {
      if (!j) return sendJson(res, 404, { error: 'Drawing set not found' });
      const file = path.join(jobDir(j.id), 'snapshot.json');
      if (req.method === 'GET') return sendResults(req, res, file);
      if (req.method === 'POST') {
        if (!writer) return sendJson(res, 403, { error: 'Your user is read-only.' });
        const body = await opts.readBody(req); JSON.parse(body);
        const tmp = file + '.tmp'; fs.writeFileSync(tmp, body); fs.renameSync(tmp, file);
        return sendJson(res, 200, { ok: true });
      }
    }
    if (op === 'lookup' && req.method === 'POST') {
      const b = JSON.parse((await opts.readBody(req)) || '{}'), out = {};
      (Array.isArray(b.hashes) ? b.hashes.slice(0, 5000) : []).forEach((h) => {
        const hit = index.files[h] || (index.sources[h] ? { id: index.sources[h], n: null } : null), pj = hit && jobs.get(hit.id);
        if (pj) { let name = ''; if (hit.n != null) { const man = readJson(path.join(jobDir(pj.id), 'manifest.json'), []); name = man[hit.n] ? man[hit.n].name : ''; } out[h] = { id: pj.id, n: hit.n, name, set: summary(pj) }; }
      });
      return sendJson(res, 200, { found: out });
    }
    if (op === 'delete' && req.method === 'POST') {
      if (user.role !== 'admin') return sendJson(res, 403, { error: 'Administrators only.' });
      if (!j) return sendJson(res, 404, { error: 'Drawing set not found' });
      if (running === j.id || receiving.has(j.id)) return sendJson(res, 409, { error: 'This drawing set is still being processed.' });
      jobs.delete(j.id); unindexJob(j.id); fs.rmSync(jobDir(j.id), { recursive: true, force: true });
      audit(user.username, [{ table: 'drawsets', op: 'delete', id: j.id, key: j.name }]);
      return sendJson(res, 200, { ok: true });
    }
    if (op === 'spstatus' && req.method === 'GET') {
      const c = spCfg();
      return sendJson(res, 200, { configured: !!(c.tenantId && c.clientId && c.clientSecret), testOk: c.testOk == null ? null : !!c.testOk, testMsg: c.testMsg || '', testedAt: c.testedAt || null, updatedAt: c.updatedAt || null, admin: user.role === 'admin' });
    }
    if (op === 'spconfig') {
      if (user.role !== 'admin') return sendJson(res, 403, { error: 'Administrators only.' });
      const cfg = spCfg();
      const remember = (ok, message) => { const c = spCfg(); c.testOk = ok; c.testMsg = message; c.testedAt = nowIso(); writeJson(SP_FILE, c); return sendJson(res, 200, { ok, message, testedAt: c.testedAt }); };
      if (req.method === 'GET') return sendJson(res, 200, { tenantId: cfg.tenantId || '', clientId: cfg.clientId || '', secretSet: !!cfg.clientSecret, allowedHosts: cfg.allowedHosts || '', updatedAt: cfg.updatedAt || null, updatedBy: cfg.updatedBy || '' });
      if (req.method === 'POST') {
        const b = JSON.parse((await opts.readBody(req)) || '{}');
        if (b.action === 'test') {
          const net = (m) => /fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ECONNRESET|certificate/i.test(m) ? ' The server cannot reach Microsoft (login.microsoftonline.com / graph.microsoft.com). If the office uses a proxy, set it in start-shared.cmd and restart the service.' : '';
          if (!cfg.tenantId || !cfg.clientId || !cfg.clientSecret) return sendJson(res, 200, { ok: false, message: 'Enter and save the tenant ID, client ID and client secret first.' });
          try { await token(cfg); } catch (e) { return remember(false, e.message + net(e.message)); }
          if (b.url) {
            // check a real folder link end to end: resolve it and count what is inside
            try {
              let u; try { u = new URL(String(b.url).trim()); } catch (e) { return remember(false, 'The test link is not a valid address.'); }
              if (u.protocol !== 'https:' || !allowedHost(u.hostname, cfg)) return remember(false, 'The test link is not a SharePoint / OneDrive address. Add its host name under "Other SharePoint host names" if your company uses its own domain.');
              const it = await resolveLink(cfg, u.href);
              if (!it.folder) return remember(true, 'Connected. The link opens the file "' + it.name + '".');
              const kids = await graph(cfg, '/drives/' + it.parentReference.driveId + '/items/' + it.id + '/children?$top=999');
              const list = kids.value || [], pdf = list.filter((x) => /\.pdf$/i.test(x.name)).length, dxf = list.filter((x) => /\.dxf$/i.test(x.name)).length, sub = list.filter((x) => x.folder).length;
              return remember(true, 'Connected. Folder "' + it.name + '": ' + pdf + ' PDF, ' + dxf + ' DXF, ' + sub + ' sub-folder(s)' + (kids['@odata.nextLink'] ? ' (first 999 items counted)' : '') + '. Links can now be analysed.');
            } catch (e) {
              return remember(false, (e.code === 403 ? 'Signed in, but the app may not read this site. Give the app Sites.Read.All (with admin consent), or grant it this site under Sites.Selected. ' : e.code === 404 ? 'Signed in, but the link was not found. Copy it with Share → Copy link, or from the browser address bar while the folder is open. ' : '') + '(' + e.message + ')' + net(e.message));
            }
          }
          try { const s = await graph(cfg, '/sites/root'); return remember(true, 'Connected to ' + (s.displayName || s.webUrl || 'SharePoint') + '. SharePoint links can now be analysed.'); }
          catch (e) {
            if (e.code === 403) return remember(true, 'Signed in to Microsoft. The app can read only the sites it was given (Sites.Selected). Test with a folder link from one of those sites.');
            return remember(false, 'Signed in, but SharePoint could not be read: ' + e.message + net(e.message));
          }
        }
        const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        const tid = String(b.tenantId || '').trim(), cid = String(b.clientId || '').trim();
        if (tid && !guid.test(tid) && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(tid)) return sendJson(res, 400, { error: 'The tenant ID looks wrong. Copy "Directory (tenant) ID" from the app\'s Overview page (format xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx).' });
        if (cid && !guid.test(cid)) return sendJson(res, 400, { error: 'The client ID looks wrong. Copy "Application (client) ID" from the app\'s Overview page (format xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx).' });
        if (b.clientSecret && guid.test(String(b.clientSecret).trim())) return sendJson(res, 400, { error: 'That looks like the Secret ID. Paste the secret VALUE instead (shown only once, when the secret is created).' });
        const next = { tenantId: tid, clientId: cid, clientSecret: b.clientSecret ? String(b.clientSecret).trim() : cfg.clientSecret || '', allowedHosts: String(b.allowedHosts || '').trim(), updatedAt: nowIso(), updatedBy: user.username };
        if (b.clearSecret) next.clientSecret = '';
        writeJson(SP_FILE, next); tokenCache = null;
        try { fs.chmodSync(SP_FILE, 0o600); } catch (e) { /* Windows: folder permissions protect it */ }
        audit(user.username, [{ op: 'sharepoint-config', key: next.tenantId + ' / ' + next.clientId, secretChanged: !!b.clientSecret || !!b.clearSecret }]);
        return sendJson(res, 200, { tenantId: next.tenantId, clientId: next.clientId, secretSet: !!next.clientSecret, allowedHosts: next.allowedHosts });
      }
    }
    return sendJson(res, 404, { error: 'Unknown drawing-set request', code: 'DRAWSET_UNKNOWN_OPERATION' });
  }
  init();
  return { handle, workers: WORKERS, protocol: 4, measurementVersion: MEASUREMENT_VERSION };
};
