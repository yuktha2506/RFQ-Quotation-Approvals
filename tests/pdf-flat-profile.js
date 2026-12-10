'use strict';
const assert = require('node:assert/strict');
const { OPS } = require('../vendor/pdf.min.js');
global.window = global;
global.CORE = require('../js/core');
const parse = require('../js/rfq-parse');
require('../js/drawing-extract');

const { pdfFlatProfile } = global.DRAWING_EXTRACT;
const stamp = 'UNCONTROLLED DOCUMENT WHEN PRINTED - RELEASED - 02-12-2026 14:28:00 - P-123';
const pages = [[], [{ str: stamp }]];
const plate = { drgNo: 'P-123', type: 'PLATE', thk: 8, weight: (100 * 75 - 25 * Math.PI) * 8 * 7.85e-6 };
const toPt = mm => mm * 72 / 25.4;
const k = 5 * (4 / 3) * Math.tan(Math.PI / 8);
const rectangle = [[OPS.moveTo, OPS.lineTo, OPS.lineTo, OPS.lineTo, OPS.closePath], [0, 0, 100, 0, 100, 75, 0, 75].map(toPt)];
const circle = [[OPS.moveTo, OPS.curveTo, OPS.curveTo, OPS.curveTo, OPS.curveTo], [
  55, 30, 55, 30 + k, 50 + k, 35, 50, 35, 50 - k, 35, 45, 30 + k, 45, 30,
  45, 30 - k, 50 - k, 25, 50, 25, 50 + k, 25, 55, 30 - k, 55, 30,
].map(toPt)];

function pdf({ creator = 'Creo Parametric 6.0', userUnit = 1, modifier, factor = 1 } = {}) {
  const entries = [
    [OPS.constructPath, rectangle], [OPS.stroke],
    [OPS.beginMarkedContentProps, ['OC', { id: 'holes' }]],
    [OPS.constructPath, circle], [OPS.stroke], [OPS.endMarkedContent],
    [OPS.beginMarkedContentProps, ['OC', { id: 'hidden' }]],
    [OPS.constructPath, [[OPS.moveTo, OPS.lineTo], [-100, 0, 200, 0].map(toPt)]],
    [OPS.stroke], [OPS.endMarkedContent],
  ];
  const fnArray = entries.map(([op]) => op);
  const argsArray = entries.map(([op, args]) => op === OPS.constructPath ? [args[0], args[1].map(x => x * factor)] : args);
  if (modifier) { fnArray.push(modifier); argsArray.push([]); }
  return {
    getMetadata: async () => ({ info: { Creator: creator, Producer: 'PDFsharp 6.1.0-gdi (Original: Adobe PDF Library 15.0.4)' } }),
    getOptionalContentConfig: async () => ({ isVisible: lyr => lyr.id !== 'hidden' }),
    getPage: async () => ({ userUnit, getOperatorList: async () => ({ fnArray, argsArray }), cleanup() {} }),
  };
}

async function main() {
  const profile = await pdfFlatProfile(pdf(), pages, OPS, () => plate);
  assert.equal(profile.sourceType, 'PDF');
  assert.equal(profile.page, 2);
  assert.equal(profile.holeCount, 1);
  assert.equal(profile.otherCount, 0);
  assert.ok(Math.abs(profile.outerMm - 350) < 1e-9);
  assert.ok(Math.abs(profile.holesMm - 10) < 1e-9);
  for (const input of [pdf({ creator: 'Print Driver' }), pdf({ userUnit: 2 }), pdf({ factor: 0.5 }), pdf({ modifier: OPS.clip })]) {
    assert.equal(await pdfFlatProfile(input, pages, OPS, () => plate), null);
  }
  assert.equal(await pdfFlatProfile(pdf(), [[], [{ str: stamp.replace('RELEASED', 'WIP') }]], OPS, () => plate), null);
  assert.equal(await pdfFlatProfile(pdf(), pages, OPS, () => ({ ...plate, drgNo: 'OTHER' })), null);
  assert.deepEqual(parse.parseMaterialStock('100X60X5 BOX'), { kind: 'TUBE', thk: 5, section: [100, 60], round: false, code: '100X60X5_BOX' });
  console.log('Creo PDF profile units, contour length, bore diameter, layer visibility, and source validation verified.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
