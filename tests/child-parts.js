// Run with node tests/child-parts.js.
const assert = require('node:assert/strict');
const parser = require('../js/rfq-parse.js');
const masters = require('../js/rfq-masters.js');
global.window = global;
require('../js/quotation-output.js');
const quotation = global.RFQ_QUOTE_OUTPUT;

const bomTube = parser.toLine({ desc: 'SHS', material: '100X100X6_HFS', qty: 2 });
assert.deepEqual([bomTube.l, bomTube.b, bomTube.thk, bomTube.tubeLg], [100, 100, 6, null]);
assert.equal(quotation.calculateRmWeight(bomTube, 10), null);
assert.equal(quotation.calculateRmWeight({ desc: '100MM CABLE RAIL T-3MM', kind: 'PLATE', l: 100, thk: 3 }, 10), null);
assert.equal(quotation.calculateRmWeight({ desc: 'PLATE 400X600', kind: 'PLATE' }, 10), null);

const pdfItem = (str, x, y, v = false) => ({ str, x, y, v, h: 8, w: str.length * 4 });
const railDrawing = parser.detail([[
  pdfItem('DESCRIPTION: 100MM CABLE RAIL T-3MM', 350, 60),
  pdfItem('MATERIAL: 3MM_PLT', 350, 85),
  pdfItem('WEIGHT: 0.1 KG', 350, 40),
  pdfItem('100', 250, 340), pdfItem('30', 120, 270, true),
  pdfItem('8', 720, 580),
]], '49-03-100-REV-0.pdf');
assert.deepEqual([railDrawing.l, railDrawing.b, railDrawing.thk], [100, 30, 3]);
assert.equal(quotation.calculateRmWeight(railDrawing, 10), 0.10362);

const developedPlate = parser.detail([[
  pdfItem('DESCRIPTION: SIDE PLATE LH', 350, 60),
  pdfItem('MATERIAL: 6MM_PLT', 350, 85),
  pdfItem('WEIGHT: 126.5 KG', 350, 40),
  pdfItem('DEVELOPMENT VIEW', 350, 395),
  pdfItem('5081', 360, 540), pdfItem('REF', 382, 540),
  pdfItem('567.7', 660, 445, true), pdfItem('REF', 660, 471, true),
  pdfItem('495', 490, 280),
  pdfItem('8', 720, 580),
]], 'side-plate.pdf');
assert.deepEqual([developedPlate.l, developedPlate.b, developedPlate.thk], [5081, 567.7, 6]);

const shortTube = parser.toLine({ desc: 'SQ TUBE 100×100×5 X 80 LG', qty: 1 });
assert.deepEqual([shortTube.l, shortTube.b, shortTube.thk, shortTube.tubeLg], [100, 100, 5, 80]);

// Inputs and cached results from the first working row in Sq_tube.xlsx.
const tube = { desc: 'SHS', size: '150*150*8', kind: 'TUBE', tubeLg: 406, wt: 11, rate: 78, qty: 2 };
const cost = masters.cost(tube, { ca: 10, scrapRecovery: 0.85, scrapRate: 28 });
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} differs from ${expected}`);
near(cost.rmWt, 14.8388864);
near(quotation.calculateRmWeight(tube, 10), cost.rmWt);
near(cost.unit * tube.qty, 2132.13528576);

const boss = { id: 'boss', desc: 'BOSS', type: 'TUBE', subDrg: { drgNo: 'B-1' }, qty: 8 };
const cover = { id: 'cover', desc: 'GREASE NIPPLE COVER', type: 'PLATE', l: 250, b: 55, thk: 3, wt: 0.288 };
const sp2 = { id: 'sp2', partNo: '10.26.0063', desc: 'SP2 WELD PLATE', kind: 'PLATE', type: 'PLATE',
  l: 42, b: 30, thk: 3, qty: 10, rate: 12, subDrg: { drgNo: '10.26.0063', rev: '0' } };
const hoseClamp = { id: 'clamp', partNo: 'HC-1', desc: 'HOSE-CLAMP 20–32 MM', kind: 'PLATE', type: 'PLATE',
  qty: 4, rate: 15, wt: 0.2, subDrg: { drgNo: 'HC-1' } };
// BOSS is a BOM (made-in-house) part, never a bought-out.
assert.equal(masters.classify(boss), 'TUBE');
assert.equal(masters.classify({ desc: 'BOSS MOUNTING PLATE', type: 'PLATE' }), 'PLATE');
assert.equal(masters.classify({ desc: 'MOUNTING PLATE', type: 'PLATE', subDrg: { title: 'Machined-bosses LH' } }), 'PLATE');
assert.equal(masters.classify({ desc: 'EMBOSSED PLATE', type: 'PLATE' }), 'PLATE');
assert.equal(masters.classify({ desc: 'BOSS MOUNTING PLATE', kind: 'PLATE', kindLocked: true }), 'PLATE');
assert.equal(masters.classify(cover), 'PLATE');
assert.equal(masters.classify(sp2), 'BOP');
assert.equal(masters.classify(hoseClamp), 'BOP');
assert.equal(masters.classify({ ...hoseClamp, desc: 'HOSE CLAMP BRACKET' }), 'PLATE');
assert.equal(masters.classify({ partNo: sp2.partNo, type: 'PLATE' }), 'BOP');
assert.equal(masters.classify({ desc: 'Weld plate with threaded bosses', type: 'PLATE' }), 'PLATE');
assert.equal(masters.classify({ desc: 'Weld plate with M6 holes', type: 'PLATE' }), 'PLATE');
assert.ok(quotation.calculateRmWeight(boss, 10) === null || quotation.calculateRmWeight(boss, 10) > 0);
assert.equal(quotation.calculateRmWeight(sp2, 10), null);
assert.equal(masters.cost({ ...sp2, kind: masters.classify(sp2) }, { ca: 10 }).unit, 12);
assert.equal(quotation.calculateRmWeight(hoseClamp, 10), null);
assert.equal(masters.cost({ ...hoseClamp, kind: 'BOP' }, { ca: 10 }).wt, null);
const assembly = quotation.summarizeAssembly({ state: { lines: [boss, cover, sp2, hoseClamp], restored: { drgNo: 'GA-1' } }, ca: 10 });
assert.deepEqual(assembly.boughtOutComponents, [sp2, hoseClamp]);
assert.ok(assembly.bomComponents.includes(boss), 'BOSS is a BOM line');
assert.equal(assembly.drawingWeight, 0.288);
assert.equal(assembly.componentWeight, 0.288);
assert.equal(quotation.summarizeAssembly({ state: { lines: [hoseClamp], restored: { drgNo: 'GA-1', weight: 0.8 } }, ca: 10 }).drawingWeight, null);
// BOSS (type TUBE, no dimensions) is now a BOM line with no calculable RM weight, so the set RM weight is partial.
assert.equal(assembly.workingWeight, null);
near(quotation.calculateRmWeight(cover, 10), 0.397995);

const purchasedDescriptions = [
  '85x30 DOUBLE HOSE CLAMP',
  '55x30 DOUBLE HOSE CLAMP',
  '110x30 DOUBLE HOSE CLAMP',
  '42x30 SINGLE HOSE CLAMP',
  'M10-1.50 X 25 BLACK HEX HEAD CAP SCREW GR 8.8 DIN933',
  'M10-1.50 X 35 ZINC HEX HEAD SET SCREW GR 8.8 DIN933',
  'M12-1.75 X 25 ZINC HEX HEAD SET SCREW GR 8.8 DIN933',
  'M12-1.75 X 30 ZINC HEX HEAD SET SCREW GR 8.8 DIN933',
  'M12-1.75 X 35 ZINC HEX HEAD SET SCREW GR 8.8 DIN933',
  'M12-1.75 X 55 ZINC HEX HEAD SET SCREW GR 8.8 DIN933',
  'M12-1.75 X 45 BLACK HEX HEAD BOLT GR 8.8 DIN931',
  'M12-1.75X45 ZINC SOCKET HEAD COUNTERSUNK SET SCREW GR 10.9',
  'M12 HEX NUT GR: 8.8',
  'M20 HEX NUT ISO 4032 FZV 8.8',
  'M12x60 MM HEX BOLT F/T (ISO4014 8.8 FZB)',
  'RUBBER GAS HOSE BLUE',
  'RUBBER GAS HOSE RED',
  '12 MM PU HOSE MAKE JANATICK',
  'M24-3.0 × 120 black hexagon head bolts',
  '160x25 TRIPLE HOSE–CLAMP',
  '16mm POLYURETHANE HOSE',
];
const purchasedLines = purchasedDescriptions.map((desc, i) => ({
  id: 'bop-' + i, partNo: 'TCS-123-' + i, desc, type: 'PLATE', thk: 2, l: 70, b: 30,
  qty: 3, rate: 11, subDrg: { drgNo: 'DRAWING-' + i },
}));
for (const line of purchasedLines) {
  const kind = masters.classify(line);
  assert.equal(kind, 'BOP', line.desc);
  assert.equal(quotation.calculateRmWeight(line, 10), null, line.desc);
  assert.equal(masters.cost({ ...line, kind }, { ca: 10 }).unit * line.qty, 33, line.desc);
}
assert.deepEqual(quotation.summarizeAssembly({ state: { lines: purchasedLines, restored: { drgNo: 'GA-1' } }, ca: 10 }).boughtOutComponents,
  purchasedLines);

const bracket = { ...purchasedLines[0], desc: '85x30 DOUBLE HOSE CLAMP BRACKET' };
const tappedPlate = { ...purchasedLines[0], desc: 'MOUNTING PLATE FOR M12 HEX BOLT' };
const locked = { ...purchasedLines[0], kind: 'PLATE', kindLocked: true };
assert.equal(masters.classify(bracket), 'PLATE');
assert.equal(masters.classify(tappedPlate), 'PLATE');
assert.equal(masters.classify(locked), 'PLATE');
assert.deepEqual(quotation.summarizeAssembly({ state: { lines: [bracket, tappedPlate, locked], restored: { drgNo: 'GA-1' } }, ca: 10 }).boughtOutComponents, []);
console.log('Child-part classification and square-tube costing checks passed.');
