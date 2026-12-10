// Run with node tests/drawset-worksheets.js.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
global.window = global;
global.document = { readyState: 'loading', addEventListener() {} };
global.ExcelJS = require('../vendor/exceljs.min.js');
global.DRAWSET_LAYOUT = require('../js/drawset-layout');
global.fetch = async (file) => ({
  ok: true,
  arrayBuffer: async () => new Uint8Array(fs.readFileSync(path.resolve(__dirname, '..', file))).buffer,
});
require('../js/bom-format');
require('../js/quotation-output');

const [a, b, c, d] = ['TCS040-003-400', 'TCS040-003-403', 'TCS040-003-422', 'TCS040-003-426'];
const main = (partNo, n, parentId = null, qty = 1) => ({ id: partNo, parentId, qty, partNo, kind: 'ASSY', mainAssembly: true, mainDrawingId: n });
const plate = (partNo, parentId, qty) => ({ id: partNo, parentId, partNo, desc: 'PLATE', type: 'PLATE', kind: 'PLATE', thk: 3, l: 100, b: 50, qty, bomWt: 1 });
const state = {
  lines: [main(a, 1), plate('PART-A', a, 2), main(b, 2), plate('PART-B', b, 3), main(c, 3), plate('PART-C', c, 4), main(d, 4, c, 5), plate('PART-D', d, 6)],
  setMains: [a, b, c, d].map((partNo, i) => ({ partNo, ref: { n: i + 1 } })),
  restored: { drgNo: [a, b, c, d].join(' / '), title: 'Drawing set' },
};

global.RFQ_APP = {
  state,
  meta: () => ({ ...state.restored }),
  indexChildren(lines) {
    const byParent = new Map();
    for (const line of lines) {
      if (!byParent.has(line.parentId)) byParent.set(line.parentId, []);
      byParent.get(line.parentId).push(line);
    }
    return byParent;
  },
  compute(lines) {
    const rows = {};
    for (const line of lines) rows[line.id] = { ext: line.qty * (rows[line.parentId]?.ext || 1), wt: line.bomWt, rmWt: 1 };
    return { rows, totals: { lot: 1 } };
  },
};

function findRow(sheet, column, value) {
  let found;
  sheet.eachRow((row) => { if (row.getCell(column).value === value) found = row; });
  return found;
}

function referenceText(sheet, column) {
  const values = [];
  sheet.eachRow((row) => values.push(row.getCell(column).text));
  return values.find((value) => value.includes('quantity per parent'));
}

async function mainTest() {
  const raw = new ExcelJS.Workbook();
  await raw.xlsx.load(await RFQ_BOMFMT.buildWorkbook().xlsx.writeBuffer());
  const quotation = await RFQ_QUOTE_OUTPUT.build({ state, ca: 10, customerQty: 2,
    details: { customerName: 'Test', address: 'Test address', number: 'TEST-4', date: '2026-12-09' },
  });
  const quote = new ExcelJS.Workbook();
  await quote.xlsx.load(await quotation.arrayBuffer());

  assert.deepEqual(raw.worksheets.map((ws) => ws.name), ['2 MAIN', a, b, c, d]);
  assert.deepEqual(quote.worksheets.map((ws) => ws.name), ['1 CUSTOMER QUOTE', '2 MAIN', ...[a, b, c, d].map((drawing) => '03 ' + drawing), 'RATES']);
  const rawMain = raw.getWorksheet('2 MAIN'), quoteMain = quote.getWorksheet('2 MAIN');
  const customer = quote.getWorksheet('1 CUSTOMER QUOTE');
  for (const [i, drawing] of [a, b, c, d].entries()) {
    const part = 'PART-' + 'ABCD'[i];
    assert.equal(rawMain.getCell('B' + (3 + i)).value, drawing);
    assert.equal(rawMain.getCell('D' + (3 + i)).value, i === 3 ? 5 : 1);
    assert.equal(rawMain.getCell('H' + (3 + i)).value, drawing);
    assert.match(rawMain.getCell('E' + (3 + i)).formula, new RegExp("'" + drawing + "'!K"));
    assert.equal(quoteMain.getCell('D' + (7 + i)).value, drawing);
    assert.equal(quoteMain.getCell('F' + (7 + i)).value, null);
    assert.equal(quoteMain.getCell('F' + (7 + i)).fill.fgColor.argb, 'FFFFFF00');
    assert.match(quoteMain.getCell('G' + (7 + i)).formula, /^'03 .*'!N\d+/);
    assert.equal(quoteMain.getCell('G' + (7 + i)).result, i === 3 ? 6 : i + 2);
    assert.equal(quoteMain.getCell('I' + (7 + i)).value, i === 3 ? 5 : 1);
    assert.equal(customer.getCell('B' + (14 + i)).value, drawing);
    assert.equal(customer.getCell('E' + (14 + i)).value, i === 3 ? 10 : 2);
    const bomSheet = raw.getWorksheet(drawing), workSheet = quote.getWorksheet('03 ' + drawing);
    assert.equal(findRow(bomSheet, 'C', part).getCell('J').value, i === 3 ? 6 : i + 2);
    assert.equal(findRow(workSheet, 'C', part).getCell('L').value, i === 3 ? 6 : i + 2);
    for (const other of ['PART-A', 'PART-B', 'PART-C', 'PART-D'].filter((n) => n !== part)) {
      assert.equal(findRow(bomSheet, 'C', other), undefined);
      assert.equal(findRow(workSheet, 'C', other), undefined);
    }
  }
  assert.match(referenceText(raw.getWorksheet(c), 'A'), /quantity per parent 5/);
  assert.match(referenceText(quote.getWorksheet('03 ' + c), 'B'), /quantity per parent 5/);
  assert.equal(customer.getCell('D18').result, 78);
  assert.equal(customer.getCell('D18').formula, 'SUMPRODUCT(D14:D17,E14:E17)');
  assert.match(customer.getCell('D19').formula, /'2 MAIN'!H7:H10/);
  assert.ok(customer.model.merges.includes('A18:C18'));
  assert.ok(customer.model.merges.includes('A21:H21'));
  assert.match(quoteMain.getCell('G11').formula, /SUMPRODUCT\(F7:F10,G7:G10\)/);
  assert.equal(rawMain.getCell('E7').result, 39);
  assert.equal(state.lines.find((line) => line.id === d).qty, 5);

  // A saved RFQ may carry assembly marks on its BOM lines without the drawing-set manifest.
  const older = { ...state, setMains: undefined, lines: state.lines.concat(
    { ...main(d, 4, b, 2), id: 'repeat-D' }, { ...plate('PART-D', 'repeat-D', 6), id: 'repeat-part-D' },
  ) };
  const olderFile = await RFQ_QUOTE_OUTPUT.build({ state: older, ca: 10, customerQty: 2,
    details: { customerName: 'Test', address: 'Test address', number: 'TEST-OLD', date: '2026-12-09' },
  });
  const olderBook = new ExcelJS.Workbook();
  await olderBook.xlsx.load(await olderFile.arrayBuffer());
  assert.equal(olderBook.getWorksheet('2 MAIN').getCell('D10').value, d);
  assert.equal(olderBook.getWorksheet('2 MAIN').getCell('I10').value, 7);
  assert.equal(olderBook.getWorksheet('1 CUSTOMER QUOTE').getCell('D18').result, 102);
  assert.equal(findRow(olderBook.getWorksheet('03 ' + d), 'C', 'PART-D').getCell('L').value, 6);
  console.log('Four assembly worksheets and separate summary rows verified for both exports, including nested quantities and older saved RFQs.');
}

mainTest().catch((e) => { console.error(e); process.exitCode = 1; });
