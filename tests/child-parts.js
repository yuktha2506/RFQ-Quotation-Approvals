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
assert.equal(masters.classify(boss), 'BOP');
assert.equal(masters.classify({ desc: 'BOSS MOUNTING PLATE', type: 'PLATE' }), 'PLATE');
assert.equal(masters.classify(cover), 'PLATE');
assert.equal(masters.classify(sp2), 'BOP');
assert.equal(masters.classify(hoseClamp), 'BOP');
assert.equal(masters.classify({ ...hoseClamp, desc: 'HOSE CLAMP BRACKET' }), 'PLATE');
assert.equal(masters.classify({ partNo: sp2.partNo, type: 'PLATE' }), 'BOP');
assert.equal(masters.classify({ desc: 'Weld plate with threaded bosses', type: 'PLATE' }), 'BOP');
assert.equal(masters.classify({ desc: 'Weld plate with M6 holes', type: 'PLATE' }), 'PLATE');
assert.equal(quotation.calculateRmWeight(boss, 10), null);
assert.equal(quotation.calculateRmWeight(sp2, 10), null);
assert.equal(masters.cost({ ...sp2, kind: masters.classify(sp2) }, { ca: 10 }).unit, 12);
assert.equal(quotation.calculateRmWeight(hoseClamp, 10), null);
assert.equal(masters.cost({ ...hoseClamp, kind: 'BOP' }, { ca: 10 }).wt, null);
const assembly = quotation.summarizeAssembly({ state: { lines: [boss, cover, sp2, hoseClamp], restored: { drgNo: 'GA-1' } }, ca: 10 });
assert.deepEqual(assembly.boughtOutComponents, [boss, sp2, hoseClamp]);
assert.equal(assembly.drawingWeight, 0.288);
assert.equal(assembly.componentWeight, 0.288);
assert.equal(quotation.summarizeAssembly({ state: { lines: [hoseClamp], restored: { drgNo: 'GA-1', weight: 0.8 } }, ca: 10 }).drawingWeight, null);
near(assembly.workingWeight, 0.397995);
console.log('Child-part classification and square-tube costing checks passed.');
