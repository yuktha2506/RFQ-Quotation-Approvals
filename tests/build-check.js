// Builds no-cost, assembly-level output for synthetic component trees. Run: node tests/build-check.js
const path = require('path'), fs = require('fs'), assert = require('assert');
const proj = path.join(__dirname, '..');
global.window = global; global.self = global;
global.ExcelJS = require(path.join(proj, 'vendor/exceljs.min.js'));
global.fetch = async (u) => { const b = fs.readFileSync(path.join(proj, u)); return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) }; };
global.QUOTE_COMPANY = { name: 'TEST CO' };
require(path.join(proj, 'js/quotation-output.js'));

(async () => {
  for (const N of [1, 3, 4, 12]) {
    const lines = [{ id: 'r', parentId: null, partNo: 'GA-00', desc: 'FRAME', qty: 1, kind: 'ASSY' }];
    const rows = { r: { leaf: false, ext: 1, unit: 0, wt: 37.73 } };
    for (let i = 1; i <= N; i++) {
      const id = 'l' + i;
      lines.push({ id, parentId: 'r', partNo: 'HT-' + i, desc: 'PLT 10 THK X 100 X 200', qty: 1, kind: 'PLATE', thk: 10, l: 200, b: 100, src: 'main', pdfDrawingNo: 'GA-00', bomWt: 37.73 / N, gradeSrc: i === 1 ? 'suggested' : 'drawing', grade: i === 1 ? 'IS 2062 E250 A' : 'IS 2062 E250', pdfGrade: i === 1 ? 'C 20' : '' });
    }
    lines.push({ id: 'bend-plate', parentId: 'r', partNo: 'FAB-PLT-9', desc: 'BEND PLT 10 THK X 100 X 200', qty: 1, kind: 'BOP', thk: 10, l: 200, b: 100, src: 'main', bomWt: 2 });
    lines.push({ id: 'bought-1', parentId: 'r', partNo: 'SS-01', desc: 'SOCKET HEAD SCREW', qty: 2, kind: 'BOP', src: 'main' });
    const lot = 2;
    const d = { customerName: 'C', address: 'A', number: 'Q1', date: '2026-12-05', project: 'Project A', fixtureCharge: 0, priceBasis: 'TERM-BASIS', finish: 'TERM-FINISH', exclusions: 'TERM-EXCL', material: 'TERM-MAT', payment: 'TERM-PAY', delivery: 'TERM-DEL', validityText: 'TERM-VAL' };
    const state = { lines, main: { parsed: { meta: { drgNo: 'GA-00', drgNoSource: 'title block', partName: 'FRAME ASSEMBLY', title: 'FRAME ASSEMBLY', weight: 37.73, rev: 'A' } } } };
    const ca = 10, rmPc = ((200 + ca) * (100 + ca) * 10 * 7.85) / 1000000, rmAssembly = (N + 1) * rmPc;
    const blob = await window.RFQ_QUOTE_OUTPUT.build({ state, details: d, customerQty: lot, ca });
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(await blob.arrayBuffer()));
    const customer = wb.getWorksheet('1 CUSTOMER QUOTE'), main = wb.getWorksheet('2 MAIN');
    assert.strictEqual(customer.getCell('B14').value, 'GA-00');
    assert.strictEqual(customer.getCell('C14').value, 'FRAME ASSEMBLY');
    assert.strictEqual(customer.getCell('D14').result, 39.73);
    assert.strictEqual(customer.getCell('E14').value, lot, 'customer assembly quantity');
    assert.strictEqual(customer.getCell('F14').value, null, 'price left blank');
    assert.strictEqual(customer.getCell('G14').value, null, 'amount left blank');
    assert.strictEqual(customer.getCell('D15').value, 39.73 * lot, 'customer total order weight');
    assert.strictEqual(customer.getCell('D16').value, rmAssembly * lot, 'customer total order raw material working weight');
    assert.strictEqual(main.getCell('D7').value, 'GA-00');
    assert.strictEqual(main.getCell('E7').value, 'FRAME ASSEMBLY');
    assert.strictEqual(main.getCell('F7').value, null, 'yellow lot quantity is left for entry');
    assert.strictEqual(main.getCell('G7').value, 39.73);
    assert.strictEqual(main.getCell('H7').value, rmAssembly, 'MAIN working weight per assembly is a numeric value');
    assert.strictEqual(main.getCell('D8').value, null, 'no child quotation rows');
    assert.strictEqual(main.getRow(9).values.slice(1).filter((v) => v != null && v !== '').length, 0, 'unused MAIN template item rows are removed');
    assert.strictEqual(main.getCell('F8').formula, 'IF(ISNUMBER(F7),F7,"")', 'total row quantity follows manual entry');
    assert.strictEqual(main.getRow(7).getCell(42).value, null, 'MAIN price left blank');
    assert.strictEqual(main.getCell('G8').formula, 'IF(COUNT(F7,G7)=2,F7*G7,"")', 'MAIN total order weight follows manual entry');
    assert.strictEqual(main.getCell('H8').formula, 'IF(COUNT(F7,H7)=2,F7*H7,"")', 'MAIN total order working weight follows manual entry');
    const detail = wb.getWorksheet('03 GA-00');
    for (let i = 1; i <= N; i++) assert.strictEqual(detail.getCell('C' + (5 + i)).value, 'HT-' + i, 'detail child row ' + i);
    assert.strictEqual(detail.getCell('F6').value, 'IS 2062 E250 A', 'grade value is exported into the grade column');
    assert.strictEqual(detail.getCell('C' + (6 + N)).value, 'FAB-PLT-9', 'BEND PLT description remains in BOM');
    assert.strictEqual(detail.getCell('N' + (7 + N)).value, 39.73, 'BOM total drawing weight row');
    assert.strictEqual(detail.getCell('D' + (7 + N)).value, 'TOTAL DRAWING WT');
    assert.strictEqual(detail.getCell('P6').value, rmPc, 'per-piece RM weight');
    assert.strictEqual(detail.getCell('K6').value, ca, 'BOM CA cell uses the supplied Base Price Master allowance');
    assert.strictEqual(detail.getCell('D' + (8 + N)).value, 'TOTAL RM WT', 'dedicated RM total row follows drawing total row');
    assert.strictEqual(detail.getCell('P' + (8 + N)).value, rmAssembly, 'BOM total RM working weight row');
    assert.strictEqual(main.getCell('H7').value, detail.getCell('P' + (8 + N)).value, 'MAIN working weight equals the dedicated BOM RM total');
    assert.strictEqual(detail.getCell('C' + (12 + N)).value, 'SS-01', 'other coded item appears in bought-outs');
    assert.strictEqual(detail.getCell('R' + (12 + N)).value, null, 'bought-out price remains blank');
    assert.strictEqual(detail.getCell('O' + (12 + N)).value, null, 'bought-out RM weight remains blank');
    const mainText = []; main.eachRow((row) => row.eachCell((c) => mainText.push(String(c.value))));
    assert.ok(!mainText.some((v) => /^HT-\d+$/.test(v)), 'MAIN must not list component part numbers');
    assert.strictEqual(wb.worksheets.length, 3, 'only customer, main and assembly working sheets');
    let formulaCount = 0; wb.eachSheet((sheet) => sheet.eachRow((row) => row.eachCell((cell) => { if (cell.type === ExcelJS.ValueType.Formula) formulaCount++; })));
    assert.strictEqual(formulaCount, 0, 'generated workbook contains calculated values, not formulas');
    assert.ok(!mainText.some((v) => /MATERIAL & PROCESS RATES|MACHINING \(VMC\)|OTHER PROCESS RATES/i.test(v)), 'rate tables removed');
    console.log(N + ' component assembly OK');
  }
  const rmPerPiece = ((110 * 210 * 10 * 7.85) / 1000000);
  const partialState = { main:{ parsed:{ meta:{ drgNo:'GA-PARTIAL', drgNoSource:'title block', partName:'PARTIAL TEST', weight:3 } } }, lines:[
    { id:'root', parentId:null, partNo:'GA-PARTIAL', desc:'PARTIAL TEST', qty:1, kind:'ASSY' },
    { id:'known', parentId:'root', partNo:'HT-KNOWN', desc:'PLT 10 THK X 100 X 200', qty:1, kind:'PLATE', thk:10, l:200, b:100, bomWt:1 },
    { id:'missing', parentId:'root', partNo:'HT-MISSING', desc:'PLT 10 THK', qty:1, kind:'PLATE', thk:10, bomWt:2 }
  ] };
  const partialBlob = await window.RFQ_QUOTE_OUTPUT.build({ state:partialState, ca:10, details:{ customerName:'C', address:'A', number:'QP', date:'2026-12-05' } });
  const partialWb = new ExcelJS.Workbook(); await partialWb.xlsx.load(Buffer.from(await partialBlob.arrayBuffer()));
  const partialMain = partialWb.getWorksheet('2 MAIN'), partialDetail = partialWb.getWorksheet('03 GA-PARTIAL');
  assert.strictEqual(partialDetail.getCell('P9').value, rmPerPiece, 'partial BOM RM total sums available RM WT TOTAL cells');
  assert.strictEqual(partialDetail.getCell('D9').value, 'TOTAL RM WT (PARTIAL)', 'partial RM total is labelled visibly');
  assert.strictEqual(partialMain.getCell('H7').value, rmPerPiece, 'MAIN working weight keeps the available RM sum');
  console.log('partial RM working weight transfer OK');
  global.BASE_PRICE = { getValue: (key) => key === 'R_CA' ? 12 : NaN };
  const masterCaBlob = await window.RFQ_QUOTE_OUTPUT.build({ state:partialState, ca:10, details:{ customerName:'C', address:'A', number:'QCA', date:'2026-12-05' } });
  delete global.BASE_PRICE;
  const masterCaWb = new ExcelJS.Workbook(); await masterCaWb.xlsx.load(Buffer.from(await masterCaBlob.arrayBuffer()));
  const masterCaDetail = masterCaWb.getWorksheet('03 GA-PARTIAL');
  assert.strictEqual(masterCaDetail.getCell('K6').value, 12, 'exported CA is read from the live Base Price Master');
  assert.strictEqual(masterCaDetail.getCell('P6').value, ((212 * 112 * 10 * 7.85) / 1000000), 'RM WT calculation uses the live Base Price Master CA');
  console.log('live Base Price Master CA export OK');
})().catch((e) => { console.error('FAIL', e.stack || e.message); process.exit(1); });
