const path = require('path'), assert = require('assert');
const proj = process.argv[2] || path.join(__dirname, '..');
global.window = global;
global.CORE = require(path.join(proj, 'js/core.js'));
const P = require(path.join(proj, 'js/rfq-parse.js'));
require(path.join(proj, 'js/quotation-output.js'));
const Q = global.RFQ_QUOTE_OUTPUT;
let n = 0; const ok = (c, m) => { n++; assert.ok(c, m); };

/* ---- raw material working-weight formulas ---- */
const plateRm = Q.calculateRmWeight({ partNo:'HT-P1', desc:'PLT 10 THK X 500 X 1000', kind:'PLATE', thk:10, l:1000, b:500 }, 10);
ok(Math.abs(plateRm - ((1010 * 510 * 10 * 7.85) / 1000000)) < 1e-10, 'plate RM WT/PC applies master CA');
const tubeRm = Q.calculateRmWeight({ partNo:'HT-T1', desc:'SHS 80 X 80 X 5 THK X 1000 LG', kind:'TUBE', thk:5, tubeLg:1000 }, 10);
ok(Math.abs(tubeRm - ((2 * 5 * (80 + 80 - 10) * 1010 * 7.85) / 1000000)) < 1e-10, 'SHS RM WT/PC applies master CA');
ok(Q.calculateRmWeight({ partNo:'SS-BOLT', desc:'SOCKET HEAD SCREW', kind:'BOP' }, 10) === null, 'bought-out parts have no RM working weight');
ok(Q.calculateRmWeight({ partNo:'HT-P1', desc:'PLT 10 THK X 500 X 1000', kind:'PLATE', thk:10, l:1000, b:500 }, 11) > plateRm, 'changed CA changes subsequent RM weight');

/* ---- findGrade ---- */
const G = [
  ['MS PLATE IS 2062 E250 BR', 'IS 2062 E250 BR'], ['IS 2062 E250', 'IS 2062 E250'], ['IS2062 E250', 'IS 2062 E250'], ['IS:2062 E250 BR', 'IS 2062 E250 BR'],
  ['IS2062 E250A', 'IS 2062 E250 A'], ['IS 2062 GR B', 'IS 2062 GR B'], ['IS 2062:2011 E250 A', 'IS 2062:2011 E250 A'], ['IS 2062 E250 BASE', 'IS 2062 E250'], ['E350', 'E350'],
  ['EN 10025-2 S355J2+N', 'EN 10025-2 S355J2+N'], ['S355J2', 'S355J2'], ['EN8', 'EN8'], ['EN 8D', 'EN 8D'], ['ASTM A240 TYPE 304', 'ASTM A240 TYPE 304'],
  ['SA 516 GR 70', 'SA 516 GR 70'], ['A36', 'A36'], ['SS 304', 'SS 304'], ['SS304L', 'SS304L'], ['AISI 316L', 'AISI 316L'], ['HR SHEET', 'HR SHEET'],
  ['MS', 'MS'], ['HARDOX 450', 'HARDOX 450'], ['CK45', 'CK45'], ['6061 T6', '6061 T6'], ['IS 513 CR2', 'IS 513 CR2'], ['', ''], ['AS PER BOM', ''], ['BASE PLATE', ''],
];
G.forEach(([i, o]) => assert.strictEqual(P.findGrade(i), o, 'findGrade(' + i + ')') || n++);

/* ---- synthetic BOM tables (pdf.js style items) ---- */
const it = (str, x, y, w) => ({ str, x, y, w: w || str.length * 4, h: 8 });
const hdr = (y) => [it('ITEM', 40, y), it('PART NO', 80, y), it('DESCRIPTION', 160, y), it('MATERIAL', 340, y), it('QTY', 440, y)];
const row = (y, n, p, d, m, q) => [it(String(n), 42, y), it(p, 80, y), it(d, 160, y), ...(m ? [it(m, 340, y)] : []), it(String(q), 442, y)];
// A. header on top, wrapped description, drawing NOTES under the table must not be glued to the last row
let items = [...hdr(700), ...row(680, 1, 'HT-101', 'BASE PLATE 12 THK', 'IS 2062 E250', 1), it('X 400 X 600', 160, 671),
  ...row(655, 2, 'HT-102', 'STIFFENER', '', 4), ...row(635, 3, 'BP-9001', 'HEX BOLT M16X60', '', 8),
  it('NOTES: 1. ALL DIMENSIONS IN MM', 160, 600), it('2. DEBURR ALL EDGES', 160, 590),
  it('MATERIAL', 300, 100), it('IS 2062 E250', 360, 100), it('DRG NO', 300, 80), it('HT-100-00', 360, 80), it('TITLE', 300, 60), it('FRAME ASSY', 360, 60)];
let p = P.parse([items], 'x.pdf'); let r = p.rows;
ok(r.length === 3, 'rows ' + r.length);
ok(r[0].desc === 'BASE PLATE 12 THK X 400 X 600', 'wrapped desc: ' + r[0].desc);
ok(r[2].desc === 'HEX BOLT M16X60', 'notes glued to last row: ' + r[2].desc);
ok(r[0].grade === 'IS 2062 E250', 'own grade');
ok(r[1].grade === 'IS 2062 E250', 'plate inherits title-block grade: ' + r[1].grade);
ok(r[2].grade === '', 'bolt must not inherit: ' + r[2].grade);
ok(p.meta.drgNo === 'HT-100-00', 'drg ' + p.meta.drgNo);

// Main assembly identifiers come from explicitly labelled title-block fields,
// not from individual BOM part numbers or the PDF filename.
const assemblyMeta = P.parse([[it('DRAWING NUMBER', 300, 200), it('HT45-BEAK-ASSY-1_FAB', 400, 200),
  it('PART NAME', 300, 180), it('HT45-BEAK ASSEMBLY RH', 400, 180),
  it('REVISION', 300, 160), it('REV 00', 400, 160), it('DRAWING WEIGHT', 300, 140), it('37.73 KG', 400, 140)]], 'wrong-file-name.pdf').meta;
ok(assemblyMeta.drgNo === 'HT45-BEAK-ASSY-1_FAB', 'main assembly no from title block');
ok(assemblyMeta.drgNoSource === 'title block', 'main assembly number source');
ok(assemblyMeta.partName === 'HT45-BEAK ASSEMBLY RH', 'assembly part name');
ok(assemblyMeta.weight === 37.73, 'overall assembly weight');

const materialItems = [...hdr(700), ...row(680, 1, 'HT-PLT-1', 'ROLLED PLT 12 THK X 1413 X 310', '', 1),
  ...row(660, 2, 'STD-M10', 'HEX BOLT M10', '', 4), it('MATERIAL', 300, 100), it('IS 2062 E250 A', 360, 100)];
const materialParsed = P.parse([materialItems], 'material-grade.pdf');
ok(materialParsed.rows[0].grade === 'IS 2062 E250 A', 'title-block grade inherited by BOM plate');
ok(materialParsed.rows[1].grade === '', 'title-block grade not inherited by bought-out fastener');

const descGradePage = [...hdr(700), ...row(680, 1, 'HT-PLT-DESC', 'PLT 12 THK X 500 X 700 IS 2062 E350', '', 1)];
const descGradeParsed = P.parse([descGradePage], 'description-grade.pdf');
ok(descGradeParsed.rows.some((part) => part.partNo === 'HT-PLT-DESC' && part.grade === 'IS 2062 E350'), 'grade present in a core/generic BOM description is retained');
const pageOneGrade = [...hdr(700), ...row(680, 1, 'HT-P1', 'PLT 10 THK X 100 X 200', '', 1), it('MATERIAL: IS 2062 E250 A', 20, 500)];
const pageTwoGrade = [...hdr(700), ...row(680, 2, 'HT-P2', 'PLT 12 THK X 200 X 300', '', 1), it('MATERIAL IS 2062 E350', 20, 500)];
const multiPageGrades = P.parse([pageOneGrade, pageTwoGrade], 'multi-page-grades.pdf');
ok(multiPageGrades.rows.find((part) => part.partNo === 'HT-P1').grade === 'IS 2062 E250 A', 'page one material note is assigned to its BOM');
ok(multiPageGrades.rows.find((part) => part.partNo === 'HT-P2').grade === 'IS 2062 E350', 'page two material note is assigned to its BOM');
const largeGradeItems = [it('ITEM', 40, 700), it('PART NO', 80, 700), it('DESCRIPTION', 160, 700), it('MATL GRADE', 340, 700), it('QTY', 440, 700)];
for (let i = 1; i <= 40; i++) largeGradeItems.push(...row(680 - i * 11, i, 'HT-LG-' + i, 'PLT 10 THK X 100 X 200', i % 2 ? 'IS 2062 E250 A' : 'IS 2062 E350', 1));
const largeGradeParsed = P.parse([largeGradeItems], 'large-bom-grades.pdf');
ok(largeGradeParsed.rows.length === 40, 'large BOM lines retained');
ok(largeGradeParsed.rows.every((part, i) => part.grade === (i % 2 === 0 ? 'IS 2062 E250 A' : 'IS 2062 E350')), 'row-level grades are retained for all lines in a large BOM');
const sharedGradeItems = [...hdr(700)];
for (let i = 1; i <= 8; i++) sharedGradeItems.push(...row(680 - i * 14, i, 'HT-SH-' + i, 'PLT 10 THK X 100 X 200', '', 1));
sharedGradeItems.push(it('IS 2062 E250 A', 250, 400));
const sharedGradeParsed = P.parse([sharedGradeItems], 'shared-grade.pdf');
ok(sharedGradeParsed.meta.material === 'IS 2062 E250 A', 'unambiguous drawing material is kept in metadata when a BOM exists');
ok(sharedGradeParsed.rows.length === 8 && sharedGradeParsed.rows.every((part) => part.grade === 'IS 2062 E250 A'), 'single drawing grade is inherited by every fabricated BOM row');
const conflictGradeItems = [...hdr(700), ...row(680, 1, 'HT-CF-1', 'PLT 10 THK X 100 X 200', 'C 20', 1),
  ...row(660, 2, 'HT-CF-2', 'PLT 10 THK X 100 X 200', 'C20', 1), it('MATERIAL', 300, 120), it('IS 2062 E250 A', 360, 120)];
const conflictGradeParsed = P.parse([conflictGradeItems], 'conflicting-grade.pdf');
ok(conflictGradeParsed.rows.every((part) => part.grade === 'IS 2062 E250 A'), 'full title-block material standard takes precedence over ambiguous C20 row token');

/* ---- customer quote: drawing number + description pairing ---- */
const meta = { drgNo: 'ACM-100-00', title: 'MOUNTING FRAME ASSY' };
const L = (o) => Object.assign({ partNo: '', desc: '', pdfDescription: '', pdfDrawingNo: 'ACM-100-00', src: 'main', subDrg: null }, o);
// BOM row, no child drawing: its own part number, not the GA number
let l = L({ partNo: 'ACM-100-03', desc: 'SHS 80X80X5 X 1200 LG', pdfDescription: 'SHS 80X80X5 X 1200 LG' });
ok(Q.quoteDrawingRef(l, meta) === 'ACM-100-03', 'drawing ref ' + Q.quoteDrawingRef(l, meta));
ok(Q.quoteDescription(l, meta) === 'SHS 80X80X5 X 1200 LG', 'desc');
// child-BOM row of a sub-assembly: own part number, not the sub-assembly drawing number
l = L({ partNo: 'ACM-104-01', desc: 'ARM PLATE 8 THK X 100 X 500', src: 'sub-bom', pdfDrawingNo: 'ACM-100-04' });
ok(Q.quoteDrawingRef(l, meta) === 'ACM-104-01', 'sub-bom ref');
// matched child drawing: its drawing number; BOM description stays (same document pair)
l = L({ partNo: 'ACM-100-02', desc: 'STIFFENER', pdfDescription: 'STIFFENER PLATE', subDrg: { name: 'ACM-100-02.pdf', drgNo: 'ACM-100-02', title: 'STIFFENER PLATE' } });
ok(Q.quoteDrawingRef(l, meta) === 'ACM-100-02' && Q.quoteDescription(l, meta) === 'STIFFENER', 'matched sub');
// child drawing matched under a different number: number and title come together from that drawing
l = L({ partNo: 'ACM-100-09', desc: 'COVER', subDrg: { name: 'rev-b.pdf', drgNo: 'ACM-100-09-B', title: 'COVER SHEET' } });
ok(Q.quoteDrawingRef(l, meta) === 'ACM-100-09-B' && Q.quoteDescription(l, meta) === 'COVER SHEET', 'other-doc pair');
// reader fell back to the file name as "drawing number": show the part number instead
l = L({ partNo: 'ACM-100-05', desc: 'BRACKET', subDrg: { name: 'bracket scan.pdf', drgNo: 'bracket scan', title: 'BRACKET' } });
ok(Q.quoteDrawingRef(l, meta) === 'ACM-100-05', 'filename not a drawing no: ' + Q.quoteDrawingRef(l, meta));
// user / Excel description wins over drawing text; blank BOM description falls back to the child drawing title
l = L({ partNo: 'ACM-100-02', desc: 'STIFFENER 10 THK', descSrc: 'user', subDrg: { name: 'a.pdf', drgNo: 'ACM-100-02', title: 'STIFFENER PLATE' } });
ok(Q.quoteDescription(l, meta) === 'STIFFENER 10 THK', 'user desc');
l = L({ partNo: 'ACM-100-02', desc: '', subDrg: { name: 'a.pdf', drgNo: 'ACM-100-02', title: 'STIFFENER PLATE' } });
ok(Q.quoteDescription(l, meta) === 'STIFFENER PLATE', 'title fallback');
// root drawing line with no part number
l = L({ partNo: '', desc: '' }); ok(Q.quoteDescription(l, meta) === 'MOUNTING FRAME ASSY' && Q.quoteDrawingRef(l, meta) === 'ACM-100-00', 'root');

/* ---- quote grade ---- */
ok(Q.quoteGrade({ gradeSrc: 'user', grade: 'S355J2', pdfGrade: 'IS 2062 E250' }) === 'S355J2', 'user grade wins');
ok(Q.quoteGrade({ gradeSrc: 'excel', grade: 'SS 304', pdfGrade: '' }) === 'SS 304', 'excel grade for non-pdf line');
ok(Q.quoteGrade({ gradeSrc: 'suggested', grade: 'IS 2062 E250 A', pdfGrade: '' }) === 'IS 2062 E250 A', 'recognized grade value is retained');
ok(Q.quoteGrade({ gradeSrc: 'suggested', grade: 'IS2062 E250A', pdfGrade: 'C 20' }) === 'IS 2062 E250 A', 'full suggested IS grade overrides short PDF token and is normalized');
ok(Q.quoteGrade({ gradeSrc: 'suggested', grade: 'E250', drawingGrade: 'IS 2062 E250 A' }) === 'IS 2062 E250 A', 'drawing grade takes precedence over recommendation');
ok(Q.quoteGrade({ gradeSrc: 'drawing', grade: 'EN8', pdfGrade: 'EN8' }) === 'EN8', 'drawing grade');
ok(Q.quoteGrade({ gradeSrc: '', grade: '', pdfGrade: 'AS PER BOM' }) === '', 'placeholder');
console.log('all', n, 'checks passed');

/* ---- thickness read from the MATERIAL column stock code (6MM_PLT, 100X100X6_HFS) ---- */
{
  const PS = require('../js/rfq-parse.js');
  assert.deepStrictEqual(PS.parseMaterialStock('6MM_PLT'), { kind: 'PLATE', thk: 6 });
  assert.strictEqual(PS.parseMaterialStock('10MM_PLT').thk, 10);
  assert.strictEqual(PS.parseMaterialStock('100X100X6_HFS').thk, 6);
  assert.strictEqual(PS.parseMaterialStock('57.1X9.5_HFS').thk, 9.5);
  assert.strictEqual(PS.parseMaterialStock('BS3692 GR10 PLAIN_NUT'), null);
  n += 5;
}

/* ---- bought-out parts: fastener grades are read, and never leak onto fabricated parts ---- */
{
  const PS = require('../js/rfq-parse.js');
  assert.strictEqual(PS.findGrade('BS3692 GR10 PLAIN_NUT'), 'BS3692 GR10');
  assert.strictEqual(PS.findGrade('M12 GR 8.8 HEX NUT'), 'GR 8.8');
  assert.strictEqual(PS.findGrade('C 20'), 'C 20');
  n += 3;
}
