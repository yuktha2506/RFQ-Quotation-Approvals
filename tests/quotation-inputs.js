// Run with node tests/quotation-inputs.js.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
global.window = global;
global.ExcelJS = require('../vendor/exceljs.min.js');
global.fetch = async (file) => ({
  ok: true,
  arrayBuffer: async () => new Uint8Array(fs.readFileSync(path.resolve(__dirname, '..', file))).buffer,
});
require('../js/quotation-output.js');

async function checkQuotationInputs() {
  const prices = {
    values: { R_CA: 5, R_PL_T: 50 },
    getValue(key) { return this.values[key]; },
    async reload() { this.values = { R_CA: 10, R_PL_T: 70, R_VEH: 1.5, R_SCRAPREC: 0.85, R_SCRAP: 28, R_WELD: 20, R_BLAST: 5, R_PAINT: 7 }; },
  };
  const lines = [
    { id: 'plate', partNo: 'P-1', desc: 'PLATE', type: 'PLATE', thk: 3, l: 250, b: 55, qty: 2, wt: 0.288,
      weldLengthMm: 250, operationFindings: [{ process: 'Welding', evidence: 'FILLET 6 MM' }] },
    { id: 'no-scrap', partNo: 'P-2', desc: 'PLATE', type: 'PLATE', thk: 3, l: 100, b: 30, qty: 1, wt: 0.10362 },
    { id: 'clamp', partNo: 'HC-1', desc: 'HOSE CLAMP', qty: 4, rate: 15, wt: 0.2 },
    { id: 'seal', partNo: 'S-1', desc: 'SEAL', qty: 2, rate: 30, bomWt: 0.4, kind: 'BOP', kindLocked: true },
  ];
  const blob = await RFQ_QUOTE_OUTPUT.build({
    state: { lines, restored: { drgNo: 'GA-1' }, basePriceSnapshot: { values: { R_CA: 5, R_PL_T: 50 } } },
    details: { customerName: 'Test', address: 'Test address', number: 'TEST', date: '2026-12-08' },
    customerQty: 5, ca: 5, basePrice: prices,
  });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await blob.arrayBuffer());
  const main = workbook.getWorksheet('2 MAIN');
  const detail = workbook.getWorksheet('03 GA-1');
  assert.equal(main.getCell('F7').value, null);
  assert.equal(main.getCell('G7').value, 0.576 + 0.10362);
  assert.equal(main.getCell('G8').formula, 'IF(COUNT(F7,G7)=2,F7*G7,"")');

  let yellowCells = 0;
  workbook.eachSheet((sheet) => sheet.eachRow((row) => row.eachCell({ includeEmpty: true }, (cell) => {
    if (cell.fill?.pattern === 'solid' && cell.fill.fgColor?.argb === 'FFFFFF00') {
      yellowCells++;
      assert.equal(cell.value, null, `${sheet.name}!${cell.address}`);
    }
  })));
  assert.ok(yellowCells > 0, 'Editable yellow styles survived export');

  const rows = [];
  detail.eachRow((row) => rows.push(row));
  const plate = rows.find((r) => r.getCell('C').value === 'P-1');
  assert.equal(plate.getCell('K').value, 10);
  assert.equal(plate.getCell('Q').value, 71.5);
  const noScrap = rows.find((r) => r.getCell('C').value === 'P-2');
  assert.equal(noScrap.getCell('S').result, 0);
  assert.equal(noScrap.getCell('T').result, 0);
  for (const partNo of ['HC-1', 'S-1']) {
    const row = rows.find((r) => r.getCell('C').value === partNo);
    for (const col of ['M', 'N', 'Q']) assert.equal(row.getCell(col).value, null);
    assert.equal(row.getCell('U').formula, `IF(ISNUMBER(Q${row.number}),L${row.number}*Q${row.number},"")`);
    assert.equal(row.getCell('U').result, undefined);
  }
  const boughtTotal = rows.find((r) => r.getCell('Q').value === 'TOTAL B');
  assert.match(boughtTotal.getCell('U').formula, /^IF\(COUNT\(U\d+:U\d+\)=2,/);
  const weld = rows.find((r) => r.getCell('C').value === 'P-1' && /FILLET/.test(String(r.getCell('D').value)));
  for (const col of ['E', 'F', 'G', 'H', 'I', 'J', 'L']) assert.equal(weld.getCell(col).value, null);
  assert.match(weld.getCell('K').formula, /^IF\(COUNT\(G\d+:J\d+\)=4,/);
  const blast = rows.find((r) => r.getCell('C').value === 'Shot blasting (kg)');
  assert.equal(blast.getCell('M').value, null);
  assert.equal(blast.getCell('Q').value, 5);
  assert.match(blast.getCell('U').formula, /^IF\(ISNUMBER\(M\d+\)/);
  assert.match(rows.find((r) => /^PART COST/.test(String(r.getCell('B').value))).getCell('U').formula, /^IF\(COUNT\(/);
}

checkQuotationInputs().then(() => console.log('Quotation weight and blank yellow inputs verified.')).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
