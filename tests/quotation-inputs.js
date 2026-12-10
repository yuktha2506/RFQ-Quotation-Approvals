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
    async reload() { this.values = { R_CA: 10, R_PL_T: 70, R_PL_K: 72, R_VEH: 1.5, R_SCRAPREC: 0.85, R_SCRAP: 28, R_CUT: 8, R_WELD: 20, R_BLAST: 5, R_PAINT: 7 }; },
  };
  const lines = [
    { id: 'plate', partNo: 'P-1', desc: 'PLATE', type: 'PLATE', thk: 3, l: 250, b: 55, qty: 2, wt: 0.288,
      plasmaProfile: { outerMm: 1102.6745647751097, holesMm: 70, holeCount: 4 },
      weldLengthMm: 250, operationFindings: [{ process: 'Welding', evidence: 'FILLET 6 MM' }] },
    { id: 'no-scrap', partNo: 'P-2', desc: 'PLATE', type: 'PLATE', thk: 3, l: 100, b: 30, qty: 1, wt: 0.10362,
      plasmaProfile: { outerMm: 260, holesMm: 0, holeCount: 0 }, cutLengthMm: 275, operationSources: { cutLengthMm: 'manual' } },
    { id: 'clamp', partNo: 'HC-1', desc: 'HOSE CLAMP', qty: 4, rate: 15, wt: 0.2 },
    { id: 'seal', partNo: 'S-1', desc: 'SEAL', qty: 2, rate: 30, bomWt: 0.4, kind: 'BOP', kindLocked: true },
    { id: 'boss', partNo: 'B-1', desc: 'Boss mounting plate', type: 'PLATE', thk: 5, l: 50, b: 20,
      qty: 3, subDrg: { drgNo: 'B-1' }, plasmaProfile: { outerMm: 140, holesMm: 0, holeCount: 0 } },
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
  assert.match(main.getCell('G7').formula, /^'03 GA-1'!N\d+$/, 'MAIN drawing weight is linked to the working-sheet total');
  assert.equal(main.getCell('G7').result, 0.576 + 0.10362);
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
  assert.equal(plate.getCell('K').result, 10);
  assert.match(plate.getCell('K').formula, /^IF\(G\d+<=6,RATES!\$C\$\d+,IF\(G\d+>25,RATES!\$C\$\d+,RATES!\$C\$\d+\)\)$/, 'cutting allowance follows the thickness band on RATES');
  assert.equal(plate.getCell('Q').result, 71.5);
  assert.match(plate.getCell('Q').formula, /^IF\(G\d+<=10,RATES!.*\)\+RATES!/, 'RM rate = plate rate by thickness + vehicle');
  const pn = plate.number;
  assert.equal(plate.getCell('N').formula, `IF(ISNUMBER(M${pn}),M${pn}*L${pn},"")`);
  assert.match(plate.getCell('O').formula, /^IF\(COUNT\(G\d+:I\d+\)=3,\(H\d+\+K\d+\)\*\(I\d+\+K\d+\)\*G\d+\*RATES!\$C\$\d+\/1000000/);
  assert.ok(Math.abs(plate.getCell('O').result - 260 * 65 * 3 * 7.85 / 1e6) < 1e-9);
  assert.equal(plate.getCell('P').formula, `IF(ISNUMBER(O${pn}),O${pn}*L${pn},"")`);
  assert.equal(plate.getCell('R').formula, `IF(COUNT(P${pn},Q${pn})=2,P${pn}*Q${pn},"")`);
  assert.match(plate.getCell('T').formula, /^IF\(ISNUMBER\(S\d+\),S\d+\*RATES!\$C\$\d+\*RATES!\$C\$\d+,""\)$/);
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
  const bossRows = rows.filter((r) => r.getCell('C').text === 'B-1');
  // BOSS is a BOM (made-in-house) part: one BOM row (RM rate present) plus its plasma-cut row, and no bought-out row.
  assert.equal(bossRows.length, 2);
  assert.equal(bossRows[0].getCell('L').value, 3);
  assert.equal(bossRows[0].getCell('Q').result, 71.5);
  const cut = rows.find((r) => r.getCell('C').value === 'P-1' && /4 round holes?/.test(String(r.getCell('D').value)));
  const n = cut.number;
  assert.deepEqual(['F', 'H', 'I'].map((col) => cut.getCell(col).value), [0.07, 3, 2]);
  const cutPerPiece = cut.getCell('E').value + 0.07;
  assert.ok(Math.abs(cut.getCell('G').result - cutPerPiece) < 1e-9);
  assert.ok(Math.abs(cut.getCell('J').result - cutPerPiece * 2) < 1e-9);
  assert.equal(cut.getCell('K').result, 24);
  assert.ok(Math.abs(cut.getCell('L').result - cutPerPiece * 2 * 24) < 1e-9);
  assert.ok(detail.getColumn('G').width >= 14);
  assert.equal(cut.getCell('G').alignment.shrinkToFit, true);
  assert.equal(cut.getCell('G').formula, `IF(AND(COUNT(E${n}:F${n})=2,E${n}>0,F${n}>=0),E${n}+F${n},"")`);
  assert.equal(cut.getCell('J').formula, `IF(AND(COUNT(G${n},I${n})=2,G${n}>0,I${n}>0),G${n}*I${n},"")`);
  assert.equal(cut.getCell('L').formula, `IF(COUNT(J${n}:K${n})=2,J${n}*K${n},"")`);
  const manualCut = rows.find((r) => r.getCell('C').value === 'P-2' && /Recorded cut length/.test(String(r.getCell('D').value)));
  assert.deepEqual(['E', 'F'].map((col) => manualCut.getCell(col).value), [null, null]);
  assert.equal(manualCut.getCell('G').result, 0.275);
  assert.equal(RFQ_QUOTE_OUTPUT.plasmaThickness({ desc: 'PLATE 6 THK', type: 'PLATE' }), 6);
  assert.equal(RFQ_QUOTE_OUTPUT.plasmaThickness({ thk: 12, desc: 'PLATE' }), 12);
  const weld = rows.find((r) => r.getCell('C').value === 'P-1' && /FILLET/.test(String(r.getCell('D').value)));
  for (const col of ['E', 'F', 'G', 'H', 'I', 'J', 'L']) assert.equal(weld.getCell(col).value, null);
  assert.match(weld.getCell('K').formula, /^IF\(COUNT\(G\d+:J\d+\)=4,/);
  const blast = rows.find((r) => r.getCell('C').value === 'Shot blasting (kg)');
  assert.equal(blast.getCell('M').value, null);
  assert.equal(blast.getCell('Q').result, 5);
  assert.match(blast.getCell('Q').formula, /^RATES!\$C\$\d+$/);
  assert.match(blast.getCell('U').formula, /^IF\(ISNUMBER\(M\d+\)/);
  assert.match(rows.find((r) => /^PART COST/.test(r.getCell('B').text)).getCell('U').formula, /^IF\(COUNT\(/);

  const edgeNote = [{ process: 'Cutting', evidence: 'PROFILE CUT EDGES TO BE DRESSED' }];
  const review = await RFQ_QUOTE_OUTPUT.build({
    state: { restored: { drgNo: 'GA-2' }, lines: [
      { id: 'open', partNo: 'OPEN', type: 'PLATE', qty: 2, thk: 5, plasmaProfile: { outerMm: 300, holesMm: 8, holeCount: 1, unresolvedCount: 1 } },
      { id: 'pdf', partNo: 'PDF-ONLY', type: 'PLATE', qty: 1, operationFindings: edgeNote, plasmaNote: 'No DXF file matched this part number' },
      { id: 'failed', partNo: 'UNMEASURED', type: 'PLATE', qty: 1, thk: 5, plasmaNote: 'DXF test.dxf: DXF does not contain one verifiable closed flat profile.' },
      { id: 'tube', partNo: 'BOX', type: 'TUBE', qty: 1, operationFindings: edgeNote },
    ] },
    details: { customerName: 'Test', address: 'Test address', number: 'TEST-2', date: '2026-12-08' },
    customerQty: 1, ca: 5, basePrice: prices,
  });
  await workbook.xlsx.load(await review.arrayBuffer());
  const reviewRows = [];
  workbook.getWorksheet('03 GA-2').eachRow((r) => reviewRows.push(r));
  const reviewCut = reviewRows.findIndex((r) => /C\. PLASMA CUTTING/.test(r.getCell('B').text));
  const [open, pdfOnly, unmeasured, total] = reviewRows.slice(reviewCut + 2);
  assert.equal(open.getCell('C').text, 'OPEN');
  assert.equal(open.getCell('E').value, 0.3);
  assert.equal(open.getCell('F').value, null);
  assert.equal(open.getCell('L').result, undefined);
  assert.equal(pdfOnly.getCell('C').text, 'PDF-ONLY');
  assert.match(pdfOnly.getCell('D').text, /Enter verified OUTER and HOLES/);
  assert.ok(pdfOnly.height > 30 && pdfOnly.getCell('D').alignment.wrapText);
  for (const col of ['E', 'F', 'H']) {
    assert.equal(pdfOnly.getCell(col).value, null);
    assert.notEqual(pdfOnly.getCell(col).fill?.fgColor?.argb, 'FFFFFF00');
  }
  assert.equal(unmeasured.getCell('C').text, 'UNMEASURED');
  assert.equal(unmeasured.getCell('K').result, 40);
  assert.equal(unmeasured.getCell('L').result, undefined);
  assert.equal(total.getCell('K').text, 'TOTAL C');
  assert.equal(total.getCell('L').result, undefined);
}

checkQuotationInputs().then(() => console.log('Quotation weight and blank yellow inputs verified.')).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
