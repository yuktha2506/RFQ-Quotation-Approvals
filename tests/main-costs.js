// Run with node tests/main-costs.js.
// 2 MAIN must read each drawing's RM weight / price / cost (plate, square tube, rectangular tube, rod-bar) and the other
// section costs from that drawing's own working sheet, by drawing number.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
global.window = global;
global.document = { readyState: 'loading', addEventListener() {} };
global.ExcelJS = require('../vendor/exceljs.min.js');
global.DRAWSET_LAYOUT = require('../js/drawset-layout');
global.fetch = async (file) => ({ ok: true, arrayBuffer: async () => new Uint8Array(fs.readFileSync(path.resolve(__dirname, '..', file))).buffer });
require('../js/bom-format');
require('../js/quotation-output');

const defaults = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../templates/base-price-master-defaults.json'), 'utf8'));
const rates = Object.fromEntries(defaults.parameters.map((p) => [p.parameterName, p.rate]));
const [A, B] = ['ACM-100-00', 'ACM-100-02'];
const main = (partNo, n) => ({ id: partNo, parentId: null, qty: 1, partNo, desc: 'ASSY', kind: 'ASSY', mainAssembly: true, mainDrawingId: n });
const state = {
  lines: [main(A, 1),
    { id: 'a1', parentId: A, partNo: 'HT-A1', desc: 'PLATE 6 THK', type: 'PLATE', kind: 'PLATE', thk: 6, l: 200, b: 100, qty: 2, bomWt: 1 },
    { id: 'a2', parentId: A, partNo: 'T-A3', desc: 'SHS 50x50x3', type: 'TUBE', kind: 'TUBE', l: 50, b: 50, thk: 3, tubeLg: 600, qty: 4, bomWt: 2.6 },
    { id: 'a3', parentId: A, partNo: 'T-A4', desc: 'RHS 60x40x3', type: 'TUBE', kind: 'TUBE', l: 60, b: 40, thk: 3, tubeLg: 500, qty: 2, bomWt: 2.1 },
    main(B, 2),
    { id: 'b1', parentId: B, partNo: 'HT-B1', desc: 'PLATE 16 THK', type: 'PLATE', kind: 'PLATE', thk: 16, l: 120, b: 80, qty: 3, bomWt: 0.7 },
    { id: 'b2', parentId: B, partNo: 'HT-B2', desc: 'PLATE', type: 'PLATE', kind: 'PLATE', qty: 1, bomWt: 0.5 }],
  setMains: [A, B].map((partNo, i) => ({ partNo, title: partNo, ref: { n: i + 1 } })), restored: { drgNo: A + ' / ' + B, title: 'Set' },
};
global.RFQ_APP = { state, meta: () => ({ ...state.restored }), indexChildren: () => new Map(), compute: () => ({ rows: {}, totals: {} }) };

(async () => {
  const blob = await RFQ_QUOTE_OUTPUT.build({ state, ca: 10, rates, customerQty: 2, details: { customerName: 'T', address: 'x', number: 'Q', date: '2026-12-16' } });
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await blob.arrayBuffer());
  const mainWs = wb.getWorksheet('2 MAIN');
  for (const [i, drawing] of [A, B].entries()) {
    const sheet = wb.getWorksheet('03 ' + drawing), r = 7 + i;
    assert.equal(mainWs.getCell('D' + r).value, drawing);
    // every RM / section figure on this MAIN row points at the sheet named after the same drawing number
    for (const col of ['K', 'M', 'N', 'P', 'Q', 'S', 'T', 'V', 'J', 'W', 'X', 'Y', 'Z', 'AA', 'AB', 'AJ']) {
      const f = mainWs.getCell(col + r).formula;
      assert.ok(f && f.includes("'03 " + drawing + "'!"), `${col}${r} links to the ${drawing} sheet`);
      assert.ok(!f.includes("'03 " + [A, B].find((d) => d !== drawing) + "'!"), `${col}${r} does not read the other drawing's sheet`);
    }
    assert.match(mainWs.getCell('L' + r).formula, /SUMIFS\('03 [^']+'!\$R\$\d+:\$R\$\d+,.*\)\/SUMIFS\('03 [^']+'!\$P\$/, 'price/kg = cost / weight of the rows that have a cost');
    // the category column that feeds the blocks
    const cats = []; sheet.eachRow((row) => { if (row.getCell('C').value && row.getCell('W').value && row.getCell('W').value !== 'MAIN CATEGORY') cats.push(row.getCell('C').value + ':' + row.getCell('W').value); });
    assert.deepEqual(cats, i === 0 ? ['HT-A1:PLATE', 'T-A3:SQUARE TUBE', 'T-A4:RECT TUBE'] : ['HT-B1:PLATE', 'HT-B2:PLATE']);
  }
  assert.match(mainWs.getCell('N7').formula, /SUMIFS\('03 ACM-100-00'!\$P\$\d+:\$P\$\d+,'03 ACM-100-00'!\$W\$\d+:\$W\$\d+,"SQUARE TUBE"\)/);
  assert.match(mainWs.getCell('AR8').formula, /RM weight \/ rate pending for/, 'a part with no size is flagged');
  const rateNames = []; wb.getWorksheet('RATES').eachRow((row) => rateNames.push(row.getCell('A').value));
  assert.ok(rateNames.includes('W_KG'), 'RATES carries the weld reference rate used by 2 MAIN column AS');
  console.log('2 MAIN reads RM weight, price/kg, cost and section costs from each drawing sheet by drawing number.');
})().catch((e) => { console.error(e); process.exitCode = 1; });
