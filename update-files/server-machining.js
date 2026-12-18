/* Machining parts: PDF drawings, STEP / IGES 3D models and DWG / DXF files of machined parts, kept per upload set in
   DATA_DIR/machining/<set id>/ (set.json, files/, model-<n>.json, mesh-<n>-<body>.bin.gz).

   - STEP / IGES models are read on this server (OpenCascade, vendor/occt) in a separate process
     (server-machining-worker.js), one at a time: bodies with size, volume and surface area, and a mesh for the 3D view.
   - PDF drawings are read in the browser (pdf.js) and their part table is stored here (op=drawing).
   - DWG / DXF files are kept and can be downloaded; their sizes are not read.
   API (signed-in users; viewers read only): /api/machining?op=list | set | create | upload | drawing | settings | file |
   mesh | delete */
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const { Transform } = require('stream');
const { fork } = require('child_process');

module.exports = function machining(opts) {
  const { ROOT, DATA_DIR, sendJson, audit } = opts;
  const DIR = path.join(DATA_DIR, 'machining');
  const INDEX = path.join(DIR, 'index.json');
  const MAX_FILE = 600 * 1024 * 1024;
  const MODEL = /\.(stp|step|igs|iges)$/i, DRAWING = /\.pdf$/i, CAD2D = /\.(dwg|dxf)$/i;
  const err = (code, message) => Object.assign(new Error(message), { code });
  const id36 = (v) => /^[0-9a-f-]{36}$/.test(String(v || ''));

  function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; } }
  function writeJson(file, obj) { const tmp = file + '.' + process.pid + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(obj)); fs.renameSync(tmp, file); }
  const setDir = (id) => path.join(DIR, id);
  const setFile = (id) => path.join(setDir(id), 'set.json');
  const UNITS = require('./js/units.js');
  const setUnits = (s) => UNITS.unitsOf(s && s.unit);
  // the set must be in the units this request may see (header unit / the user's units)
  function seeSet(user, s) { if (user && user.view && !user.view.canSee(setUnits(s))) throw err(404, 'Upload set not found in this unit'); return s; }
  function loadSet(id) { if (!id36(id)) throw err(400, 'Bad set id'); const s = readJson(setFile(id), null); if (!s) throw err(404, 'Upload set not found'); return s; }
  function kindOf(name) { return MODEL.test(name) ? 'model' : DRAWING.test(name) ? 'drawing' : CAD2D.test(name) ? 'cad2d' : null; }

  /* register index: one summary line per set, for the list and the search */
  function summary(s) {
    const models = {};
    s.files.forEach((f) => { if (f.kind === 'model' && f.model) models[f.n] = readJson(path.join(setDir(s.id), 'model-' + f.n + '.json'), null); });
    const parts = [];
    s.files.forEach((f) => {
      const m = models[f.n];
      if (m) m.bodies.forEach((b) => parts.push({ file: f.name, size: b.size }));
      if (f.drawing) (f.drawing.rows || []).forEach((r) => parts.push({ file: f.name, part: r.part, size: [r.length, r.width, r.thk].filter(Boolean) }));
    });
    return { id: s.id, name: s.name, at: s.at, by: s.by, byName: s.byName, customer: s.customer || '', rfqNo: s.rfqNo || '', unit: s.unit || '', files: s.files.length,
      models: s.files.filter((f) => f.kind === 'model').length, drawings: s.files.filter((f) => f.kind === 'drawing').length,
      pending: s.files.filter((f) => f.status === 'queued' || f.status === 'reading').length,
      failed: s.files.filter((f) => f.status === 'failed').length,
      text: [s.name, s.material, s.customer, s.rfqNo].concat(s.files.map((f) => f.name)).concat(parts.map((p) => p.part || '')).join(' ').slice(0, 4000) };
  }
  function saveSet(s) {
    s.updated = new Date().toISOString();
    writeJson(setFile(s.id), s);
    const idx = readJson(INDEX, []).filter((x) => x.id !== s.id);
    idx.unshift(summary(s));
    writeJson(INDEX, idx.slice(0, 5000));
  }

  /* ---------------- STEP reading queue (one model at a time, in its own process) ---------------- */
  let running = false; const queue = [];
  function enqueue(setId, n) { queue.push([setId, n]); pump(); }
  function pump() {
    if (running || !queue.length) return;
    running = true;
    const [setId, n] = queue.shift();
    const done = () => { running = false; setImmediate(pump); };
    let s; try { s = loadSet(setId); } catch (e) { return done(); }
    const f = s.files.find((x) => x.n === n); if (!f || f.status === 'done') return done();
    f.status = 'reading'; f.started = new Date().toISOString(); saveSet(s);
    const child = fork(path.join(ROOT, 'server-machining-worker.js'), [], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    let finished = false, stderr = '';
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    const timer = setTimeout(() => { if (!finished) child.kill(); }, 15 * 60 * 1000);
    const finish = (result) => {
      if (finished) return; finished = true; clearTimeout(timer);
      let t; try { t = loadSet(setId); } catch (e) { return done(); }
      const g = t.files.find((x) => x.n === n);
      if (g) {
        if (result && result.ok) { g.status = 'done'; g.model = { bodies: result.bodies, ms: result.ms }; g.error = null; }
        else { g.status = 'failed'; g.error = (result && result.error) || ('The model could not be read' + (stderr ? ': ' + stderr.split('\n').filter(Boolean).pop() : '.')); }
        saveSet(t);
      }
      done();
    };
    child.on('message', finish);
    child.on('exit', () => finish(null));
    child.on('error', () => finish(null));
    child.send({ file: path.join(setDir(setId), 'files', f.stored), out: setDir(setId), n: n, ext: path.extname(f.name).toLowerCase() });
  }
  // at start: models that were waiting or being read when the service stopped are read again
  try {
    fs.mkdirSync(DIR, { recursive: true });
    const fresh = [];
    readJson(INDEX, []).forEach((x) => {
      const s = readJson(setFile(x.id), null); if (!s) return;
      s.files.forEach((f) => { if (f.kind === 'model' && (f.status === 'queued' || f.status === 'reading')) { f.status = 'queued'; queue.push([s.id, f.n]); } });
      writeJson(setFile(s.id), s);
      fresh.push(summary(s));                 // index lines of older versions get the customer / RFQ no
    });
    if (fresh.length) writeJson(INDEX, fresh);
    setTimeout(pump, 3000);
  } catch (e) { /* data folder not writable yet: reported on first use */ }

  /* ---------------- files ---------------- */
  function meter(limit) {
    let n = 0;
    return new Transform({ transform(chunk, enc, cb) { n += chunk.length; if (n > limit) return cb(err(413, 'The file is larger than ' + Math.round(limit / 1048576) + ' MB.')); cb(null, chunk); } });
  }
  function sameFile(s, name, size) { return s.files.find((f) => f.name.toLowerCase() === String(name).toLowerCase() && f.size === size); }
  function addFile(s, name, stored, size) {
    const n = (s.files.reduce((m, f) => Math.max(m, f.n), 0) || 0) + 1;
    const kind = kindOf(name);
    const f = { n, name, stored, size, kind, status: kind === 'model' ? 'queued' : kind === 'drawing' ? 'drawing' : 'stored',
      at: new Date().toISOString(), error: null };
    s.files.push(f);
    return f;
  }
  function safeName(name) { return path.basename(String(name || 'file')).replace(/[\u0000-\u001f<>:"|?*\\/]+/g, '_').slice(0, 180) || 'file'; }

  async function zipEntries(file) {
    const fh = await fsp.open(file, 'r');
    try {
      const size = (await fh.stat()).size;
      if (size < 22) throw err(400, 'The file is not a ZIP archive.');
      const tailLen = Math.min(size, 65557 + 20), tail = Buffer.alloc(tailLen);
      await fh.read(tail, 0, tailLen, size - tailLen);
      let e = -1; for (let p = tailLen - 22; p >= 0; p--) if (tail.readUInt32LE(p) === 0x06054b50) { e = p; break; }
      if (e < 0) throw err(400, 'The ZIP file is damaged, or it is not a normal .zip (7-Zip / RAR archives are not read).');
      let count = tail.readUInt16LE(e + 10), cdSize = tail.readUInt32LE(e + 12), cdOff = tail.readUInt32LE(e + 16);
      if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) {
        const loc = e - 20;
        if (loc < 0 || tail.readUInt32LE(loc) !== 0x07064b50) throw err(400, 'The ZIP64 directory could not be found.');
        const z64Off = Number(tail.readBigUInt64LE(loc + 8)), z = Buffer.alloc(56); await fh.read(z, 0, 56, z64Off);
        count = Number(z.readBigUInt64LE(32)); cdSize = Number(z.readBigUInt64LE(40)); cdOff = Number(z.readBigUInt64LE(48));
      }
      if (cdSize > 64 * 1024 * 1024) throw err(400, 'The ZIP directory is too large.');
      const cd = Buffer.alloc(cdSize); await fh.read(cd, 0, cdSize, cdOff);
      const out = []; let p = 0;
      for (let i = 0; i < count; i++) {
        if (cd.readUInt32LE(p) !== 0x02014b50) throw err(400, 'The ZIP directory is damaged.');
        const flags = cd.readUInt16LE(p + 8), method = cd.readUInt16LE(p + 10);
        let csize = cd.readUInt32LE(p + 20), usize = cd.readUInt32LE(p + 24), lho = cd.readUInt32LE(p + 42);
        const nl = cd.readUInt16LE(p + 28), xl = cd.readUInt16LE(p + 30), cl = cd.readUInt16LE(p + 32);
        const raw = cd.subarray(p + 46, p + 46 + nl);
        let x = p + 46 + nl; const xEnd = x + xl;
        while (x + 4 <= xEnd) {
          const tag = cd.readUInt16LE(x), len = cd.readUInt16LE(x + 2); let q = x + 4;
          if (tag === 0x0001) {
            if (usize === 0xffffffff) { usize = Number(cd.readBigUInt64LE(q)); q += 8; }
            if (csize === 0xffffffff) { csize = Number(cd.readBigUInt64LE(q)); q += 8; }
            if (lho === 0xffffffff) { lho = Number(cd.readBigUInt64LE(q)); q += 8; }
          }
          x += 4 + len;
        }
        p = xEnd + cl;
        let name = raw.toString('utf8'); if (!(flags & 0x800) && name.indexOf('�') >= 0) name = raw.toString('latin1');
        name = name.replace(/\\/g, '/');
        if (/\/$/.test(name) || /(^|\/)__MACOSX\//.test(name)) continue;
        const base = name.split('/').pop(); if (!base || /^\._/.test(base)) continue;
        out.push({ path: name, name: base, method, csize, usize, lho, encrypted: !!(flags & 1) });
      }
      return out;
    } finally { await fh.close(); }
  }
  async function extractEntry(zipFile, ent, dest) {
    const fh = await fsp.open(zipFile, 'r'); let start;
    try {
      const h = Buffer.alloc(30); await fh.read(h, 0, 30, ent.lho);
      if (h.readUInt32LE(0) !== 0x04034b50) throw err(400, 'damaged ZIP entry ' + ent.name);
      start = ent.lho + 30 + h.readUInt16LE(26) + h.readUInt16LE(28);
    } finally { await fh.close(); }
    const steps = [ent.csize ? fs.createReadStream(zipFile, { start, end: start + ent.csize - 1 }) : require('stream').Readable.from([])];
    if (ent.method === 8) steps.push(zlib.createInflateRaw());
    else if (ent.method !== 0) throw err(400, ent.name + ': compression method ' + ent.method + ' is not supported (use normal ZIP compression).');
    steps.push(meter(MAX_FILE), fs.createWriteStream(dest));
    await pipeline(steps);
  }

  async function upload(req, res, user, q) {
    const s = seeSet(user, loadSet(q.get('id')));
    const name = safeName(q.get('name'));
    const isZip = /\.zip$/i.test(name);
    if (!isZip && !kindOf(name)) throw err(400, name + ': upload PDF drawings, STEP / IGES models (.stp .step .igs .iges), DWG / DXF files or a ZIP of them.');
    const dir = path.join(setDir(s.id), 'files'); fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, 'upload-' + crypto.randomUUID());
    try { await pipeline(req, meter(MAX_FILE), fs.createWriteStream(tmp)); }
    catch (e) { fs.rmSync(tmp, { force: true }); throw e.code ? e : err(400, 'The upload was interrupted.'); }
    const added = [], skipped = [];
    const t = loadSet(s.id);           // re-read: other files of the same set may have been added meanwhile
    if (isZip) {
      try {
        for (const ent of await zipEntries(tmp)) {
          if (!kindOf(ent.name)) { skipped.push(ent.path); continue; }
          if (ent.encrypted) { skipped.push(ent.path + ' (password protected)'); continue; }
          if (sameFile(t, safeName(ent.name), ent.usize)) { skipped.push(ent.path + ' (already in this set)'); continue; }
          const stored = crypto.randomUUID() + path.extname(ent.name).toLowerCase();
          await extractEntry(tmp, ent, path.join(dir, stored));
          added.push(addFile(t, safeName(ent.name), stored, ent.usize));
        }
      } finally { fs.rmSync(tmp, { force: true }); }
    } else {
      const size = fs.statSync(tmp).size;
      if (sameFile(t, name, size)) { fs.rmSync(tmp, { force: true }); skipped.push(name + ' (already in this set)'); }
      else {
        const stored = crypto.randomUUID() + path.extname(name).toLowerCase();
        fs.renameSync(tmp, path.join(dir, stored));
        added.push(addFile(t, name, stored, size));
      }
    }
    saveSet(t);
    added.filter((f) => f.kind === 'model').forEach((f) => enqueue(t.id, f.n));
    audit(user.username, [{ table: 'machining', op: 'upload', id: t.id, key: name + ' (' + added.length + ' file' + (added.length === 1 ? '' : 's') + ')' }]);
    return sendJson(res, 200, { added: added.map((f) => f.name), skipped, set: t });
  }

  function readBody(req, limit) {
    return new Promise((resolve, reject) => {
      const chunks = []; let n = 0;
      req.on('data', (c) => { n += c.length; if (n > limit) { reject(err(413, 'Request too large')); req.destroy(); } else chunks.push(c); });
      req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { reject(err(400, 'Bad JSON')); } });
      req.on('error', reject);
    });
  }
  const num = (v, lo, hi) => { if (v === null || v === undefined || v === '') return null; const x = Number(v); return Number.isFinite(x) && x >= lo && x <= hi ? x : null; };
  const text = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);

  async function handle(req, res, user) {
    const q = new URL(req.url, 'http://x').searchParams, op = q.get('op') || 'list';
    const write = req.method !== 'GET';
    if (write && user.role === 'viewer') return sendJson(res, 403, { error: 'Your user is read-only.' });
    try {
      if (op === 'list' && req.method === 'GET') return sendJson(res, 200, { sets: readJson(INDEX, []).filter((x) => !user.view || user.view.canSee(UNITS.unitsOf(x.unit))) });
      if (op === 'set' && req.method === 'GET') {
        const s = seeSet(user, loadSet(q.get('id')));
        const models = {};
        s.files.forEach((f) => { if (f.kind === 'model' && f.status === 'done') models[f.n] = readJson(path.join(setDir(s.id), 'model-' + f.n + '.json'), null); });
        return sendJson(res, 200, { set: s, models, queue: queue.length + (running ? 1 : 0) });
      }
      if (op === 'create' && req.method === 'POST') {
        const b = await readBody(req, 64 * 1024);
        const s = { id: crypto.randomUUID(), name: text(b.name, 120) || 'Machining parts ' + new Date().toISOString().slice(0, 10),
          customer: text(b.customer, 120), rfqNo: text(b.rfqNo, 60), unit: UNITS.canon(b.unit) || (user.view && user.view.def) || '',
          at: new Date().toISOString(), by: user.username, byName: user.name || user.username,
          allowance: 5, material: 'Steel', density: 7.85, files: [] };
        fs.mkdirSync(path.join(setDir(s.id), 'files'), { recursive: true });
        saveSet(s);
        audit(user.username, [{ table: 'machining', op: 'create', id: s.id, key: s.name }]);
        return sendJson(res, 200, { set: s });
      }
      if (op === 'upload' && req.method === 'POST') return await upload(req, res, user, q);
      if (op === 'drawing' && req.method === 'POST') {          // part table read from a PDF in the browser
        const s = seeSet(user, loadSet(q.get('id'))), f = s.files.find((x) => x.n === Number(q.get('n')));
        if (!f || f.kind !== 'drawing') throw err(404, 'Drawing not found');
        const b = await readBody(req, 2 * 1024 * 1024);
        const rows = (Array.isArray(b.rows) ? b.rows : []).slice(0, 500).map((r) => ({
          sno: text(r.sno, 20), part: text(r.part, 80), length: num(r.length, 0, 1e6), width: num(r.width, 0, 1e6),
          thk: num(r.thk, 0, 1e5), qty: num(r.qty, 0, 1e6), material: text(r.material, 80) }));
        f.drawing = { v: num(b.v, 0, 1000), title: text(b.title, 160), rows, notes: (Array.isArray(b.notes) ? b.notes : []).slice(0, 20).map((x) => text(x, 300)),
          tolerance: num(b.tolerance, 0, 100), pages: num(b.pages, 0, 10000), readAt: new Date().toISOString() };
        f.status = rows.length ? 'done' : 'no-table';
        saveSet(s);
        return sendJson(res, 200, { ok: true });
      }
      if (op === 'settings' && req.method === 'POST') {
        const s = seeSet(user, loadSet(q.get('id'))), b = await readBody(req, 256 * 1024);
        if (b.name !== undefined) s.name = text(b.name, 120) || s.name;
        if (b.customer !== undefined) s.customer = text(b.customer, 120);
        if (b.rfqNo !== undefined) s.rfqNo = text(b.rfqNo, 60);
        if (b.costing !== undefined) {           // Unit 1 quotation inputs (rates, cycle times, terms)
          const j = JSON.stringify(b.costing || {});
          if (j.length > 200000) throw err(413, 'Quotation details are too large');
          s.costing = b.costing && typeof b.costing === 'object' ? JSON.parse(j) : {};
        }
        if (b.unit !== undefined) {
          const un = UNITS.canon(b.unit);
          if (un && user.view && !user.view.mayUse([un])) throw err(403, UNITS.label(un) + ' is not one of your units.');
          s.unit = un;
        }
        if (b.allowance !== undefined) { const a = num(b.allowance, 0, 500); if (a == null) throw err(400, 'Allowance must be 0 to 500 mm.'); s.allowance = a; }
        if (b.material !== undefined) s.material = text(b.material, 60);
        if (b.density !== undefined) { const d = num(b.density, 0.5, 25); if (d == null) throw err(400, 'Density must be 0.5 to 25 g/cm³.'); s.density = d; }
        if (b.overrides !== undefined && b.overrides && typeof b.overrides === 'object') {
          const o = {};
          Object.keys(b.overrides).slice(0, 2000).forEach((k) => { const v = b.overrides[k] || {}; o[text(k, 40)] = { qty: num(v.qty, 0, 1e6), note: text(v.note, 200) }; });
          s.overrides = o;
        }
        saveSet(s);
        audit(user.username, [{ table: 'machining', op: 'settings', id: s.id, key: s.name }]);
        return sendJson(res, 200, { set: s });
      }
      if (op === 'file' && req.method === 'GET') {
        const s = seeSet(user, loadSet(q.get('id'))), f = s.files.find((x) => x.n === Number(q.get('n')));
        if (!f) throw err(404, 'File not found');
        const full = path.join(setDir(s.id), 'files', f.stored);
        if (!fs.existsSync(full)) throw err(410, 'The stored file is missing.');
        const inline = q.get('view') === '1' && f.kind === 'drawing';
        res.writeHead(200, { 'Content-Type': inline ? 'application/pdf' : 'application/octet-stream', 'Content-Length': fs.statSync(full).size,
          'Content-Disposition': (inline ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(f.name),
          'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' });
        return fs.createReadStream(full).pipe(res);
      }
      if (op === 'mesh' && req.method === 'GET') {
        const s = seeSet(user, loadSet(q.get('id'))), n = Number(q.get('n')), b = Number(q.get('b'));
        if (!Number.isInteger(n) || !Number.isInteger(b)) throw err(400, 'Bad mesh id');
        const full = path.join(setDir(s.id), 'mesh-' + n + '-' + b + '.bin.gz');
        if (!fs.existsSync(full)) throw err(404, 'No 3D view for this body.');
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Encoding': 'gzip', 'Content-Length': fs.statSync(full).size,
          'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
        return fs.createReadStream(full).pipe(res);
      }
      if (op === 'delete' && req.method === 'POST') {
        const s = seeSet(user, loadSet(q.get('id')));
        if (user.role === 'estimator' && s.by !== user.username) throw err(403, 'Only the person who made this upload set, an approver or an administrator can delete it.');
        const n = q.get('n');
        if (n) {                                                  // one file of the set
          const f = s.files.find((x) => x.n === Number(n)); if (!f) throw err(404, 'File not found');
          if (f.status === 'reading') throw err(409, 'This model is being read; delete it when it is finished.');
          fs.rmSync(path.join(setDir(s.id), 'files', f.stored), { force: true });
          fs.readdirSync(setDir(s.id)).filter((x) => x.startsWith('model-' + f.n + '.') || x.startsWith('mesh-' + f.n + '-')).forEach((x) => fs.rmSync(path.join(setDir(s.id), x), { force: true }));
          s.files = s.files.filter((x) => x !== f); saveSet(s);
          audit(user.username, [{ table: 'machining', op: 'delete-file', id: s.id, key: f.name }]);
          return sendJson(res, 200, { set: s });
        }
        if (s.files.some((f) => f.status === 'reading')) throw err(409, 'A model of this set is being read; delete the set when it is finished.');
        fs.rmSync(setDir(s.id), { recursive: true, force: true });
        writeJson(INDEX, readJson(INDEX, []).filter((x) => x.id !== s.id));
        audit(user.username, [{ table: 'machining', op: 'delete', id: s.id, key: s.name }]);
        return sendJson(res, 200, { ok: true });
      }
      return sendJson(res, 405, { error: 'Unknown request' });
    } catch (e) {
      return sendJson(res, typeof e.code === 'number' ? e.code : 500, { error: e.message });
    }
  }
  /* units: sets with no unit, and assigning them (administrator, /api/units) */
  function unitSummary() {
    const by = {}; let none = 0; const idx = readJson(INDEX, []);
    idx.forEach((x) => { const us = UNITS.unitsOf(x.unit); if (!us.length) none++; us.forEach((u) => { by[u] = (by[u] || 0) + 1; }); });
    return { total: idx.length, none, by };
  }
  function assignUnassigned(unit) {
    let n = 0;
    readJson(INDEX, []).forEach((x) => {
      if (UNITS.unitsOf(x.unit).length) return;
      const s = readJson(setFile(x.id), null); if (!s || UNITS.unitsOf(s.unit).length) return;
      s.unit = unit; saveSet(s); n++;
    });
    return n;
  }
  return { handle, unitSummary, assignUnassigned };
};
