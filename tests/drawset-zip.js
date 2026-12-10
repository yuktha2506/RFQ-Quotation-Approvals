// Run with Node 18+ (fetch): node tests/drawset-zip.js
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const { randomBytes } = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { deflateRawSync } = require('node:zlib');
const { setTimeout: delay } = require('node:timers/promises');
const drawsets = require('../server-drawset');
const { classify, assemblyPlan } = require('../js/drawset-layout');
const root = path.resolve(__dirname, '..');

function zip(files) {
  const contents = [], directory = [];
  let offset = 0, directorySize = 0;
  for (const [filename, data] of files) {
    const name = Buffer.from(filename), compressed = deflateRawSync(data);
    let crc = -1;
    for (const byte of data) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(~crc >>> 0, 14); local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4, 28); central.writeUInt32LE(offset, 42);
    contents.push(local, name, compressed); directory.push(central, name);
    offset += local.length + name.length + compressed.length;
    directorySize += central.length + name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directorySize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...contents, ...directory, end]);
}

async function withServer(workerRoot, run) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'drawset-test-'));
  const sendJson = (res, code, data) => {
    if (code === 200 && res.req.headers['x-test-drop-reply']) { code = 502; data = { error: 'Gateway lost the upstream reply' }; }
    res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data));
  };
  const readBody = async (req) => { const chunks = []; for await (const chunk of req) chunks.push(chunk); return Buffer.concat(chunks).toString(); };
  const restart = () => drawsets({ ROOT: workerRoot, DATA_DIR: dir, sendJson, readBody, audit() {} }).handle;
  let handle = restart();
  const server = http.createServer((req, res) => {
    if (req.headers['x-test-reject-request']) { req.resume(); return sendJson(res, 502, { error: 'Gateway rejected the request' }); }
    handle(req, res, { username: req.headers['x-test-user'] || 'test', role: 'admin' })
      .catch((e) => sendJson(res, 500, { error: e.message }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = 'http://127.0.0.1:' + server.address().port + '/api/drawset?op=';
    await run(async (op, options, expected = 200) => {
      const res = await fetch(url + op, options);
      const data = await res.json();
      assert.equal(res.status, expected, JSON.stringify(data));
      return { data, headers: res.headers };
    }, url, () => { handle = restart(); });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function upload(api, files) {
  const { data } = await api('upload&name=drawings.zip', { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: zip(files) });
  return data.job.id;
}

const json = (body) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
function segment(api, id, offset, data, headers, expected) {
  return api('upload-part&id=' + id + '&offset=' + offset + '&length=' + data.length, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream', ...headers }, body: data,
  }, expected);
}

async function resumableUpload(api, url, restart, files) {
  const id = randomBytes(16).toString('hex'), archive = zip(files), start = 'upload-start&id=' + id, end = 'upload-finish&id=' + id;
  const metadata = json({ name: 'drawings.zip', size: archive.length });
  const first = archive.subarray(0, 65536);
  await api(start, metadata);
  await api(end, json({}), 409);
  await segment(api, id, 0, first, { 'X-Test-User': 'someone-else' }, 403);
  await segment(api, id, 0, first, { 'X-Test-Reject-Request': 'yes' }, 502);
  assert.equal((await api(start, metadata)).data.received, 0);

  await new Promise((resolve) => {
    const req = http.request(url + 'upload-part&id=' + id + '&offset=0&length=' + first.length, {
      method: 'POST', headers: { 'Content-Length': first.length, 'Content-Type': 'application/octet-stream' },
    });
    req.on('error', resolve);
    req.write(first.subarray(0, first.length / 2));
    setTimeout(() => req.destroy(), 30);
  });
  await delay(75);
  assert.equal((await api(start, metadata)).data.received, 0);
  await segment(api, id, 0, first, { 'X-Test-Drop-Reply': 'yes' }, 502);
  restart();
  const replay = await segment(api, id, 0, first.subarray(0, first.length / 2));
  assert.equal(replay.data.received, first.length);
  assert.equal((await api(start, metadata)).data.received, first.length);
  let offset = first.length;
  while (offset < archive.length) {
    const chunk = archive.subarray(offset, offset + first.length);
    const { data } = await segment(api, id, offset, chunk);
    assert.equal(data.received, offset + chunk.length);
    offset = data.received;
  }
  const lostFinish = json({}); lostFinish.headers['X-Test-Drop-Reply'] = 'yes';
  await api(end, lostFinish, 502);
  assert.equal((await api(end, json({}))).data.job.id, id);
  return id;
}

async function finish(api, id) {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    const { data: { job } } = await api('status&id=' + id);
    if (job.state === 'done') return job;
    assert.notEqual(job.state, 'failed', job.error);
    await delay(75);
  }
  assert.fail('Drawing set did not finish within 90 seconds');
}

async function main() {
  const master = await fs.readFile(path.join(root, 'samples', 'ACM-100-00 Mounting frame GA.pdf'));
  const child = await fs.readFile(path.join(root, 'samples', 'ACM-100-02.pdf'));
  const dxf = Buffer.from('0\nSECTION\n2\nENTITIES\n0\nLINE\n8\nCUT\n10\n0\n20\n0\n11\n10\n21\n0\n0\nENDSEC\n0\nEOF\n');
  const plate = Buffer.from([
    0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
    0, 'SECTION', 2, 'ENTITIES', 0, 'LWPOLYLINE', 90, 4, 70, 1,
    10, 0, 20, 0, 10, 120, 20, 0, 10, 120, 20, 30, 10, 0, 20, 30,
    0, 'CIRCLE', 8, '02___PRT_ALL_AXES', 10, 60, 20, 15, 40, 4, 0, 'TEXT', 1, 'THICKNESS: 6 mm',
    0, 'ENDSEC', 0, 'EOF',
  ].join('\n'));
  await withServer(root, async (api, url, restart) => {
    const files = [['assembly/ACM-100-00.pdf', master], ['parts/ACM-100-02.pdf', child]];
    for (let i = 0; i < 1200; i++) {
      const pdf = i > 0 && i <= 620;
      files.push(['parts/part-' + i + (pdf ? '.pdf' : '.dxf'), pdf ? child : i === 0 ? plate : dxf]);
    }
    files.push(['duplicates/PART-0.dxf', dxf], ['bad.pdf', Buffer.from('invalid drawing')]);
    const id = await resumableUpload(api, url, restart, files);
    const job = await finish(api, id);
    assert.equal(job.done, 1203);
    assert.equal(job.failed, 1);
    assert.equal(job.master, 0);
    assert.equal(job.measurementVersion, 6);
    const result = await api('results&id=' + id);
    assert.equal(result.headers.get('content-encoding'), 'gzip');
    assert.equal(result.data.files.length, files.length);
    assert.deepEqual(result.data.files.map((file) => file.rel), files.map(([name]) => name));
    const plateDimensions = result.data.files[2].detail.dimensions;
    assert.deepEqual(plateDimensions.cutProfile, { outerMm: 300, holesMm: 8, holeCount: 1, otherCount: 0, unresolvedCount: 0 });
    assert.equal(plateDimensions.thk, 6);
    assert.match(result.data.files[1202].error, /first copy used/);
    assert.ok(result.data.files[1203].error);
    const plain = await api('results&id=' + id, { headers: { 'Accept-Encoding': 'identity' } });
    assert.deepEqual(plain.data, result.data);

    const incomplete = randomBytes(16).toString('hex');
    const meta = json({ name: 'interrupted.zip', size: 100 });
    await api('upload-start&id=' + incomplete, meta);
    await segment(api, incomplete, 0, Buffer.alloc(32));
    await api('cancel&id=' + incomplete, json({}));
    const cancelled = await api('upload-start&id=' + incomplete, meta);
    assert.equal(cancelled.data.job.state, 'cancelled');
    assert.equal(cancelled.data.job.canRerun, false);
    assert.equal(cancelled.data.received, 0);
    await api('rerun&id=' + incomplete, json({}), 409);

    const structured = await upload(api, [
      ['Main Drawing/ACM-100-00/ACM-100-00-REV-1.pdf', master],
      ['Main Drawing/ASM-200/ASM-200-REV-0.pdf', master],
      ['Main Drawing/ACM-100-00/ACM-100-02-REV-0.pdf', child],
      ['Sub Drawing/ACM-100-02-REV-0.pdf', child],
    ]);
    assert.equal((await finish(api, structured)).failed, 0);
    const { data: resultWithFolders } = await api('results&id=' + structured);
    assert.deepEqual(resultWithFolders.mains, [0, 1]);
    assert.equal(resultWithFolders.job.childCount, 1);
    assert.ok(resultWithFolders.files.every((file) => file.hash && file.detail));
  });

  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'drawset-worker-test-'));
  const free = os.freemem, available = process.availableMemory, configuredWorkers = process.env.DRAWSET_WORKERS;
  try {
    let availableBytes = 2 * 1024 ** 3;
    os.freemem = () => availableBytes;
    process.availableMemory = () => availableBytes;
    process.env.DRAWSET_WORKERS = '3';
    await fs.writeFile(path.join(fixture, 'server-drawset-worker.js'), `
      process.send({ ready: true });
      process.on('message', ({ n, name }) => {
        if (name === 'crash.dxf') process.exit(1);
        process.send({ n, ok: true, pages: 1, detail: { pid: process.pid } });
      });
    `);
    await withServer(fixture, async (api) => {
      const id = await upload(api, [['small.dxf', dxf], ['crash.dxf', dxf], ['next.dxf', dxf]]);
      const job = await finish(api, id);
      assert.equal(job.failed, 1);
      const { data: { files } } = await api('results&id=' + id);
      assert.match(files[1].error, /worker exited/);
      assert.notEqual(files[0].detail.pid, files[2].detail.pid);
      for (const pid of [files[0].detail.pid, files[2].detail.pid]) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });

      const drawings = Array.from({ length: 72 }, (_, i) => ['part-' + i + '.dxf', dxf]);
      const large = await upload(api, drawings);
      await finish(api, large);
      const { data: highMemory } = await api('results&id=' + large);
      const cpus = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
      const maxWorkers = Math.min(3, Math.max(1, cpus - 1));
      const pids = (rows) => new Set(rows.map((row) => row.detail.pid));
      assert.equal(pids(highMemory.files.slice(0, 4 * maxWorkers)).size, maxWorkers);
      assert.equal(pids(highMemory.files.slice(-4)).size, 1);

      availableBytes = 192 * 1024 ** 2;
      const constrained = await upload(api, drawings.map(([name, data]) => ['constrained/' + name, data]));
      await finish(api, constrained);
      const { data: lowMemory } = await api('results&id=' + constrained);
      assert.equal(pids(lowMemory.files).size, 1);
    });
  } finally {
    os.freemem = free;
    if (available) process.availableMemory = available;
    else delete process.availableMemory;
    if (configuredWorkers === undefined) delete process.env.DRAWSET_WORKERS;
    else process.env.DRAWSET_WORKERS = configuredWorkers;
    await fs.rm(fixture, { recursive: true, force: true });
  }
  console.log('Drawing ZIP regression passed (1,204 entries, interrupted transfers, HTTP 502 retries, and worker scaling).');
}

function testAssemblyLayout() {
  const file = (rel, partNumbers = []) => {
    const name = rel.split('/').pop();
    return { rel, name, type: name.endsWith('.pdf') ? 'pdf' : 'dxf', hash: rel, detail: { children: partNumbers.map((partNo) => ({ partNo, qty: 2 })) } };
  };
  const rootA = file('ZIP/Main Drawing/ASM-A/ASM-A-REV-1.pdf', ['PART-100', 'ASM-C']);
  const rootB = file('ZIP/Main Drawing/ASM-B/ASM-B-REV-0.pdf', ['PART-100']);
  const nested = file('ZIP/Main Drawing/ASM-C/ASM-C-REV-0.pdf', ['PART-200']);
  const copyA = file('ZIP/Main Drawing/ASM-A/PART-100-REV-1.pdf');
  const copyB = file('ZIP/Main Drawing/ASM-B/PART-100-REV-1.pdf');
  const shared = file('ZIP/Sub Drawing/PART-200-REV-0.pdf');
  const unrelated = file('ZIP/Sub Drawing/UNRELATED.pdf');
  const dxf = file('ZIP/Main Drawing/ASM-A/PART-100-DXF-REV-1.dxf');
  const layout = classify([rootA, rootB, nested, copyA, copyB, shared, unrelated, dxf]);
  assert.deepEqual(layout.mains, [rootA, rootB, nested]);
  assert.deepEqual(layout.children, [shared, unrelated]);
  const [a, b, extra] = assemblyPlan(layout, [dxf]);
  assert.equal(extra, undefined);
  assert.equal(a.children[0].file, copyA);
  assert.equal(a.children[0].dxf, dxf);
  assert.equal(a.children[1].file, nested);
  assert.equal(a.children[1].children[0].file, shared);
  assert.equal(a.children[1].row.qty, 2);
  assert.equal(b.children[0].file, copyB);
}

main().then(testAssemblyLayout).catch((e) => { console.error(e); process.exitCode = 1; });
