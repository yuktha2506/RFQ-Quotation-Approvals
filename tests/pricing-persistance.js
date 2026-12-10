'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const vm = require('node:vm');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const ExcelJS = require('../vendor/exceljs.min.js');

const root = path.resolve(__dirname, '..');
const password = 'temporary-test-password';
const storage = () => {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
};

async function startServer(dir) {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const child = spawn(process.execPath, ['server.js', String(port)], {
    cwd: root, env: { ...process.env, DATA_DIR: dir, HOST: '127.0.0.1', INITIAL_ADMIN_PASSWORD: password },
  });
  const url = 'http://127.0.0.1:' + port + '/';
  let cookie, output = '';
  child.stderr.on('data', chunk => { output += chunk; });
  try {
    await Promise.race([
      new Promise(resolve => child.stdout.on('data', chunk => { output += chunk; if (output.includes('running at')) resolve(); })),
      once(child, 'exit').then(([code]) => { throw Error('Test server exited with ' + code + '\n' + output); }),
    ]);
    const login = await fetch(url + 'api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'Admin', password }) });
    assert.equal(login.status, 200);
    cookie = login.headers.get('set-cookie').split(';')[0];
    return {
      async request(resource, options) {
        if (!resource.startsWith('api/')) return { ok: true, arrayBuffer: async () => new Uint8Array(fs.readFileSync(path.join(root, resource))).buffer };
        return fetch(url + resource, { ...options, headers: { ...options?.headers, Cookie: cookie } });
      },
      async close() { const closed = once(child, 'exit'); child.kill(); await closed; },
    };
  } catch (error) { child.kill(); throw error; }
}

function openBrowser(server, localStorage, sessionStorage, failPriceSync = false) {
  const context = vm.createContext({
    console, ExcelJS, Blob, TextEncoder, localStorage, sessionStorage,
    location: { host: 'localhost', pathname: '/index.html', protocol: 'http:' },
    document: { addEventListener() {}, dispatchEvent() {} }, CustomEvent: class {},
    setTimeout: (...args) => setTimeout(...args).unref(), clearTimeout, setInterval: () => 0, clearInterval,
    fetch(resource, options) {
      if (failPriceSync && resource === 'api/sync') return Promise.reject(Error('Connection interrupted'));
      return server.request(resource, options);
    },
  });
  context.window = context;
  for (const file of ['core.js', 'rfq-parse.js', 'pricing.js', 'rfq-masters.js', 'quotation-output.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'js', file), 'utf8'), context, { filename: file });
  }
  const masters = vm.runInContext('RFQ_MASTERS', context);
  masters.load();
  masters.setBasePriceProvider(context.BASE_PRICE.getValue);
  return { masters, base: context.BASE_PRICE, quote: context.RFQ_QUOTE_OUTPUT };
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rfq-prices-'));
  let server;
  try {
    server = await startServer(dir);
    const local = storage(), session = storage();
    const original = openBrowser(server, local, session);
    await Promise.all([original.base.ready, original.masters.connect()]);
    const update = await original.base.update([{ parameterName: 'R_CUT', rate: 13 }], 'Pricing persistence test');
    assert.equal(original.base.getValue('R_CUT'), 13);
    assert.equal((await (await server.request('api/data')).json()).basePriceVersion, update.version);
    original.masters.upsert('rm', { code: 'R_PL_T', desc: 'PLATE', category: 'PLATE', rate: 70, vehicle: 5, thkMin: 3, thkMax: 10, source: 'Manual master override' }, 'code');
    original.masters.upsert('bop', { code: 'B-1', desc: 'HEX BOLT', rate: 25, source: 'Manual master override' }, 'code');
    original.masters.save();
    assert.equal(await original.masters.flush(), true);

    const interrupted = openBrowser(server, local, session, true);
    await Promise.all([interrupted.base.ready, interrupted.masters.connect()]);
    const rm = interrupted.masters.data().rm.find(row => row.code === 'R_PL_T');
    const bop = interrupted.masters.data().bop.find(row => row.code === 'B-1');
    rm.rate = 92;
    bop.rate = 44;
    interrupted.masters.save();
    assert.equal(await interrupted.masters.flush(), false);
    assert.ok(session.getItem('rfq.masters.v1.pending-prices:/index.html:Admin'));
    // Reload while the debounced request is still pending. A fresh server
    // starts with the previously committed prices, and the browser replays the edits.
    await server.close();
    server = null;
    server = await startServer(dir);
    const restored = openBrowser(server, local, session);
    await Promise.all([restored.base.ready, restored.masters.connect()]);
    assert.equal(restored.base.getValue('R_CUT'), 13);
    assert.equal(session.getItem('rfq.masters.v1.pending-prices:/index.html:Admin'), null);
    const fresh = openBrowser(server, storage(), storage());
    await Promise.all([fresh.base.ready, fresh.masters.connect()]);
    const plate = { id: 'p', partNo: 'P-1', desc: 'PLATE', kind: 'PLATE', qty: 1, l: 100, b: 50, thk: 5, cutLengthMm: 300 };
    const boss = { id: 'b', partNo: 'B-1', desc: 'HEX BOLT', kind: 'BOP', qty: 2 };
    assert.equal(fresh.masters.recommendRate('', plate).rate, 97);
    assert.equal(fresh.masters.recommendRate('', boss).rate, 44);
    const blob = await fresh.quote.build({
      state: { lines: [plate, boss], restored: { drgNo: 'GA-1' } },
      details: { customerName: 'Test', address: 'Test', number: 'PERSIST', date: '2026-12-10' },
      customerQty: 1, basePrice: fresh.base,
    });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await blob.arrayBuffer());
    const rows = [];
    workbook.getWorksheet('03 GA-1').eachRow(row => rows.push(row));
    assert.equal(rows.find(row => row.getCell('C').text === 'P-1').getCell('Q').value, 97);
    const bought = rows.find(row => row.getCell('C').text === 'B-1');
    assert.equal(bought.getCell('Q').value, 44);
    assert.equal(bought.getCell('U').result, 88);
    const cut = rows.find(row => row.getCell('C').text === 'P-1' && row.getCell('K').result === 65);
    assert.equal(cut.getCell('L').result, 19.5);
  } finally {
    if (server) await server.close();
    if (path.dirname(dir) === path.resolve(os.tmpdir())) fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('Master prices survive refresh and service restart, and the persisted rates feed quotation calculations.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
