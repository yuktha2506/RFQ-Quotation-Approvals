'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ExcelJS = require('../vendor/exceljs.min.js');
const bom = require('../js/bom-import.js');

async function run() {
  const original = new ExcelJS.Workbook();
  await original.xlsx.load(fs.readFileSync(path.join(__dirname, '../samples/customer BOM.xlsx')));
  const [customer] = bom.tables(original);
  assert.equal(customer.headerRow, 3);
  const customerRows = bom.readRows(customer, customer.map);
  assert.equal(customerRows.length, 4);
  assert.equal(customerRows[3].parent, 'ACM-100-04');

  const workbook = new ExcelJS.Workbook();
  const cover = workbook.addWorksheet('COST SUMMARY');
  cover.mergeCells('A1:E1');
  cover.getCell('A1').value = 'Project costing';
  cover.addRow(['No', 'Cost head', 'Basis', 'Rate', 'Amount (Rs)']);
  const working = workbook.addWorksheet('03 ASSY-A');
  working.getRow(16).values = [null, 'SNO', 'PART NO', { richText: [{ text: 'Descrip' }, { text: 'tion' }] },
    'TYPE', 'GRADE', 'THK', 'L / A', 'B', 'TUBE LG / TAG', 'CA', 'QTY', 'DRG WT/PC', 'TOTAL DRG WT', 'RM WT/PC', 'RM WT TOTAL', 'RM RATE'];
  working.addRow([null, 1, 'P-1', 'Tube', 'TUBE', 'S355', 6, 100, 80, 500, 10, { formula: '1+1', result: 2 }, 0, 25, 17, 34, 72]);
  working.addRow([null, 'B. BOUGHT-OUT PARTS']);
  working.addRow([null, 'SNO', 'PART NO', 'DESCRIPTION', null, null, null, null, null, null, null, 'QTY', null, null, null, null, 'RATE (Rs)']);
  working.addRow([null, 1, 'B-1', 'HEX NUT', null, null, null, null, null, null, null, 8, null, null, null, null, 45]);
  working.addRow([null, 'C. PLASMA CUTTING']);
  working.addRow([null, 'SNO', 'PART NO', 'HOLES / SLOTS TO PLASMA', 'OUTER (m)', 'HOLES (m)', 'CUT / PC (m)', 'THK', 'QTY']);
  working.addRow([null, 1, 'P-1', 'Holes', 0.5, 0.02, 0.52, 6, 2]);

  const raw = workbook.addWorksheet('2A RAW MATERIAL');
  raw.addRow(['No', 'MAIN PART (L1)', 'CHILD PART (L2)', 'SUB-CHILD (L3)', 'SUB-SUB-CHILD (L4+)', 'Description',
    'Plate / Tube / I-beam / Rod / Section', 'SIZE', 'THK / SEC', 'QTY (per set)', 'DRG KG / PC', 'RM KG / PC', 'RM KG TOTAL', 'RATE (Rs)']);
  raw.addRow(['1', 'ASSY-B', null, null, null, 'Assembly', 'Assembly', null, null, 2]);
  raw.addRow(['1.1', null, 'SUB-B', null, null, 'Subassembly', 'Assembly', null, null, 6]);
  raw.addRow(['1.1.1', null, null, 'P-2', null, 'Plate', 'Plate', '500 x 300', 12, 24, 8, 10, 240, 73]);
  raw.mergeCells('A5:I5');
  raw.getCell('A5').value = 'TOTAL (per set)';
  raw.getCell('K5').value = 192;

  const saved = new ExcelJS.Workbook();
  await saved.xlsx.load(await workbook.xlsx.writeBuffer());
  const tables = bom.tables(saved);
  assert.deepEqual(tables.map((t) => t.name), ['2A RAW MATERIAL', '03 ASSY-A']);
  const [rawTable, quoteTable] = tables;
  assert.deepEqual(bom.readRows(rawTable, rawTable.map).map((r) => [r.part, r.level, r.qty]), [
    ['ASSY-B', '1', '2'], ['SUB-B', '2', '3'], ['P-2', '3', '4'],
  ]);
  assert.equal(quoteTable.headerRow, 16);
  const [tube, bought, extra] = bom.readRows(quoteTable, quoteTable.map);
  assert.deepEqual([tube.part, tube.desc, tube.qty, tube.thk, tube.length, tube.width, tube.tubeLength, tube.weight, tube.rate],
    ['P-1', 'Tube', '2', '6', '100', '80', '500', '0', '72']);
  assert.deepEqual([bought.part, bought.kind, bought.qty, bought.rate, extra], ['B-1', 'BOP', '8', '45', undefined]);

  const plain = new ExcelJS.Workbook(), pw = plain.addWorksheet('BOM');
  pw.addRow(['Part No', 'Description', 'Qty', 'THK']);
  pw.addRow(['P-9', 'Plate', { formula: '1+1' }, { formula: 'D5' }]);
  pw.getCell('D5').value = 8;
  const plainTable = bom.tables(plain)[0];
  const [formulaRow] = bom.readRows(plainTable, plainTable.map);
  assert.deepEqual([formulaRow.qty, formulaRow.thk], ['2', '8']);

  const csv = bom.table('bom.csv', [
    { number: 1, cells: ['Export'] },
    { number: 2, cells: ['Component Number', 'Description', 'Quantity (Nos)', 'Thickness [mm]', 'Weight (kg/pc)'] },
    { number: 3, cells: ['00143', 'Plate, top', '3', '12', '0'] },
  ]);
  assert.deepEqual(bom.readRows(csv, csv.map), [{ part: '00143', desc: 'Plate, top', qty: '3', thk: '12', weight: '0' }]);

  const legacy = [
    ['PLATE'],
    ['SNO', 'PARENT PART #', 'SUB ASSY NO', 'CHILD PART NO', 'RAW MATERIAL GR AS PER DRAWING', 'RAW MATERIAL SIZE',
      'FINISH SIZE', 'L', 'B', 'H', 'DRAWING WT/PC', 'NO OF PCS', 'RM RATE (Rs/kg)', 'REMARKS'],
    ['1', 'A-1', 'A-2', 'P-3', 'Q355D', '410*150*40', '', '410', '150', '40', '21', '6', '78'],
    ['SQ TUBE'],
    ['SNO', 'PARENT PART #', 'SUB ASSY NO', 'CHILD PART NO', 'RAW MATERIAL GR', 'RAW MATERIAL SIZE',
      'FINISH SIZE (L)', 'A', 'B', 'W', 'DRAWING WT/PC', 'NO OF PCS', 'RM RATE (Rs/kg)', 'REMARKS'],
    ['2', 'A-1', 'A-2', 'P-4', 'Q355D', '150*150*8', '406', '150', '150', '8', '', '2', '78'],
    ['BOUGHT-OUTS'],
    ['3', 'A-1', '', 'B-3', 'Corner fitting', '', '', '', '', '', '', '4', '300'],
    ['RAW MATERIAL SUMMARY'],
    ['1', '10 MM PLATE', 'Q355D', '661.4'],
  ];
  const legacyTable = bom.table('BOM', legacy.map((cells, i) => ({ cells, number: i + 1 })));
  assert.equal(legacyTable.headerRow, 2);
  const legacyParts = bom.readRows(legacyTable, legacyTable.map);
  assert.deepEqual(legacyParts.map((r) => [r.part, r.kind, r.qty]), [['P-3', 'PLATE', '6'], ['P-4', 'TUBE', '2'], ['B-3', 'BOP', '4']]);
  assert.deepEqual([legacyParts[0].thk, legacyParts[0].weight, legacyParts[1].tubeLength, legacyParts[2].desc], ['40', '21', '406', 'Corner fitting']);
  console.log('BOM import detected data tabs and headers, preserved dimensions and quantities, and skipped costing rows.');
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
