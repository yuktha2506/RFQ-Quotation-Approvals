// Run with node tests/dxf-measurements.js.
'use strict';
const assert = require('node:assert/strict');
global.window = global;
require('../js/drawing-extract');
const DXF = global.DRAWING_EXTRACT;

const line = ([x, y], [u, v], layer = '0') => [0, 'LINE', 8, layer, 10, x, 20, y, 11, u, 21, v];
const circle = (x, y, r, layer = '0') => [0, 'CIRCLE', 8, layer, 10, x, 20, y, 40, r];
const label = (text) => [0, 'TEXT', 8, 'ANNOTATIONS', 1, text];
function file(entities, { units = 4, proEngineer = false } = {}) {
  const signature = proEngineer ? [999, 'Pro/ENGINEER 2023294 by Parametric Technology Corporation'] : [];
  return [...signature, 0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, units,
    9, '$EXTMAX', 10, 420, 20, 297, 0, 'ENDSEC',
    0, 'SECTION', 2, 'BLOCKS', ...circle(0, 0, 900), 0, 'ENDSEC',
    0, 'SECTION', 2, 'ENTITIES', ...entities.flat(), 0, 'ENDSEC', 0, 'EOF'].join('\n');
}
function rectangle(length, breadth, angle = 0) {
  const rotate = ([x, y]) => [x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle)];
  const points = [[0, 0], [length, 0], [length, breadth], [0, breadth]].map(rotate);
  return points.map((p, i) => line(p, points[(i + 1) % points.length]));
}

const plate = DXF.fromDxfText(file([...rectangle(120, 30, Math.PI / 6), circle(40.8, 32.3, 2),
  line([0, 0], [1000, 1000], '02___PRT_ALL_AXES')]), 'PART-DXF-REV-0.dxf').dimensions;
assert.deepEqual([plate.l, plate.b], [120, 30]);
assert.equal(plate.thk, undefined);
assert.deepEqual(plate.cutProfile, { outerMm: 300, holesMm: 4, holeCount: 1, otherCount: 0, unresolvedCount: 0 });

const inch = DXF.fromDxfText(file([...rectangle(4, 2), circle(2, 1, 0.25), label('THICKNESS: 0.25 in')], { units: 1 }), 'PART.dxf').dimensions;
assert.deepEqual([inch.l, inch.b, inch.thk], [101.6, 50.8, 6.35]);
assert.ok(Math.abs(inch.cutProfile.outerMm - 304.8) < 1e-9);
assert.equal(inch.cutProfile.holesMm, 12.7);

const outline = [0, 'LWPOLYLINE', 8, '0', 90, 2, 70, 1, 10, 0, 20, 0, 42, 1, 10, 40, 20, 0, 42, 1];
const arc = DXF.fromDxfText(file([outline]), 'BULGE.dxf').dimensions;
assert.deepEqual([arc.l, arc.b], [40, 40]);
assert.ok(Math.abs(arc.cutProfile.outerMm - 40 * Math.PI) < 1e-9);
assert.equal(arc.cutProfile.holesMm, 0);
const half = (start, end) => [0, 'ARC', 8, '0', 10, 10, 20, 5, 40, 1, 50, start, 51, end];
const multipleHoles = DXF.fromDxfText(file([...rectangle(40, 20), half(0, 180), half(180, 360), circle(30, 10, 2)]), 'HOLES.dxf').dimensions;
assert.deepEqual(multipleHoles.cutProfile, { outerMm: 120, holesMm: 6, holeCount: 2, otherCount: 0, unresolvedCount: 0 });
const rounded = DXF.fromDxfText(file([circle(0, 0, 10), circle(0, 0, 2)]), 'ROUND.dxf').dimensions;
assert.deepEqual(rounded.cutProfile, { outerMm: 20 * Math.PI, holesMm: 4, holeCount: 1, otherCount: 0, unresolvedCount: 0 });
const notch = [[0, 0], [40, 0], [40, 30], [25, 30], [25, 15], [15, 15], [15, 30], [0, 30]];
const notched = DXF.fromDxfText(file([...notch.map((point, i) => line(point, notch[(i + 1) % notch.length])),
  circle(20, 25, 2), circle(10, 10, 1)]), 'NOTCH.dxf').dimensions;
assert.deepEqual(notched.cutProfile, { outerMm: 170, holesMm: 2, holeCount: 1, otherCount: 0, unresolvedCount: 1 });
const multi = DXF.fromDxfText(file([...rectangle(120, 30), circle(1000, 0, 20)]), 'MULTI.dxf').dimensions;
assert.equal(multi.l, undefined);
assert.match(multi.note, /one verifiable closed/);
assert.match(DXF.fromDxfText(file(rectangle(120, 30).slice(1)), 'OPEN.dxf').dimensions.note, /closed/);
const unitless = DXF.fromDxfText(file([...rectangle(120, 30), circle(20, 15, 3)], { units: 0 }), 'UNITS.dxf').dimensions;
assert.deepEqual([unitless.l, unitless.b], [120, 30]);
assert.deepEqual(unitless.cutProfile, { outerMm: 300, holesMm: 6, holeCount: 1, otherCount: 0, unresolvedCount: 0 });
assert.match(unitless.note, /units are unspecified/);
const legacy = DXF.fromDxfText(file(rectangle(120, 30), { units: 0, proEngineer: true }), 'LEGACY.dxf').dimensions;
assert.deepEqual([legacy.l, legacy.b], [120, 30]);
const axesLayer = '02___PRT_ALL_AXES';
const withAxisHoles = DXF.fromDxfText(file([
  ...rectangle(374, 255), ...[[70, 80], [130, 130], [250, 130], [310, 80]].map(([x, y]) => circle(x, y, 8.75, axesLayer)),
  circle(70, 80, 8.75), circle(0, 100, 8.75, axesLayer), circle(800, 800, 5, axesLayer),
  circle(190, 130, 4, 'CENTER'), line([0, 0], [1000, 1000], axesLayer),
], { units: 0, proEngineer: true }), 'FLAT.dxf').dimensions;
assert.deepEqual([withAxisHoles.l, withAxisHoles.b], [374, 255]);
assert.deepEqual(withAxisHoles.cutProfile, { outerMm: 1258, holesMm: 70, holeCount: 4, otherCount: 0, unresolvedCount: 0 });

// Some legacy boundary segments share PRT_ALL_AXES with reference geometry.
const mixedLayers = [line([0, 0], [100, 0]), line([100, 50], [0, 50]), line([0, 50], [0, 0]),
  line([100, 0], [100, 20], axesLayer), line([100, 20], [100, 50], axesLayer),
  line([100, 20], [200, 20], axesLayer), line([200, 10], [200, 50], axesLayer), circle(30, 20, 3, axesLayer)];
assert.deepEqual(DXF.fromDxfText(file(mixedLayers, { proEngineer: true }), 'MIXED.dxf').dimensions.cutProfile,
  { outerMm: 300, holesMm: 6, holeCount: 1, otherCount: 0, unresolvedCount: 0 });
assert.equal(DXF.fromDxfText(file(mixedLayers), 'MIXED.dxf').dimensions.cutProfile, undefined);
const ambiguous = mixedLayers.concat(line([100, 0], [110, 25], axesLayer), line([110, 25], [100, 50], axesLayer));
assert.equal(DXF.fromDxfText(file(ambiguous, { proEngineer: true }), 'AMBIGUOUS.dxf').dimensions.cutProfile, undefined);

// PDF / BOM values come first; the DXF only fills what is missing.
const row = { l: 104, b: 11, thk: 10, dimensionSources: { l: 'manual' } };
assert.deepEqual(DXF.mergePlateDimensions(row, inch, 'PART.dxf'), []);
assert.deepEqual([row.l, row.b, row.thk], [104, 11, 10]);
assert.match(row.dimensionNote, /differs/);
const partial = { l: 104, thk: 10 };
assert.deepEqual(DXF.mergePlateDimensions(partial, inch, 'PART.dxf'), ['b']);
assert.deepEqual([partial.l, partial.b], [104, 50.8]);
assert.match(partial.dimensionSources.b, /DXF flat profile/);
const missing = {};
assert.deepEqual(DXF.mergePlateDimensions(missing, plate, 'PART.dxf'), ['l', 'b']);
assert.equal(missing.thk, undefined);
assert.match(missing.dimensionNote, /Thickness needs/);

// Exported flat patterns: gaps, INSERTed blocks, ellipses and splines.
const gapped = DXF.fromDxfText(file([line([0, 0], [100, 0]), line([100, 0.3], [100, 50]), line([100, 50], [0, 50]), line([0, 50], [0, 0])]), 'GAP.dxf').dimensions;
assert.deepEqual([gapped.l, gapped.b], [100, 50]);
assert.equal(gapped.cutProfile.outerMm, 300);
const withBlocks = [0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
  0, 'SECTION', 2, 'BLOCKS', 0, 'BLOCK', 2, 'HOLE', 10, 0, 20, 0, ...circle(0, 0, 5), 0, 'ENDBLK',
  0, 'BLOCK', 2, 'OUTLINE', 10, 0, 20, 0, ...rectangle(60, 40).flat(), 0, 'ENDBLK', 0, 'ENDSEC',
  0, 'SECTION', 2, 'ENTITIES', 0, 'INSERT', 8, '0', 2, 'OUTLINE', 10, 10, 20, 10,
  0, 'INSERT', 8, '0', 2, 'HOLE', 10, 30, 20, 30, 41, 2, 42, 2, 0, 'ENDSEC', 0, 'EOF'].join('\n');
const inserted = DXF.fromDxfText(withBlocks, 'BLOCK.dxf').dimensions;
assert.deepEqual([inserted.l, inserted.b], [60, 40]);
assert.deepEqual(inserted.cutProfile, { outerMm: 200, holesMm: 20, holeCount: 1, otherCount: 0, unresolvedCount: 0 });
const ellipse = DXF.fromDxfText(file([[0, 'ELLIPSE', 8, '0', 10, 0, 20, 0, 11, 20, 21, 0, 40, 0.5, 41, 0, 42, 2 * Math.PI]]), 'ELL.dxf').dimensions;
assert.ok(Math.abs(ellipse.l - 40) < 0.05 && Math.abs(ellipse.b - 20) < 0.05);
assert.ok(Math.abs(ellipse.cutProfile.outerMm - 96.884) < 0.3);
const fitSpline = (pts) => [0, 'SPLINE', 8, '0', 70, 11, 71, 3, 74, pts.length, ...pts.flatMap(([x, y]) => [11, x, 21, y])];
const splined = DXF.fromDxfText(file([fitSpline([[0, 0], [50, -5], [100, 0], [100, 40], [50, 45], [0, 40], [0, 0]])]), 'SPL.dxf').dimensions;
assert.ok(splined.cutProfile && splined.cutProfile.outerMm > 270, 'closed spline outline measured');

// Hole recognition: duplicated circles, chord-drawn circles, slots, square cut-outs and islands.
const dup = DXF.fromDxfText(file([...rectangle(100, 60), circle(30, 30, 5), circle(30, 30, 5), circle(70, 30, 4)]), 'DUP.dxf').dimensions;
assert.deepEqual(dup.cutProfile, { outerMm: 320, holesMm: 18, holeCount: 2, otherCount: 0, unresolvedCount: 0 });
const chords = Array.from({ length: 48 }, (_, i) => [50 + 8 * Math.cos(2 * Math.PI * i / 48), 30 + 8 * Math.sin(2 * Math.PI * i / 48)]);
const shuffledChords = chords.map((_, i) => {
  const at = (i * 13) % chords.length;
  return line(chords[(at + 1) % chords.length], chords[at]);
});
const polyCircle = DXF.fromDxfText(file([...rectangle(100, 60), ...shuffledChords]), 'CHORD.dxf').dimensions;
assert.equal(polyCircle.cutProfile.holeCount, 1);
assert.ok(Math.abs(polyCircle.cutProfile.holesMm - 16) < 0.05);
const slotShape = (x, y) => [line([x, y], [x + 20, y]), line([x + 20, y + 8], [x, y + 8]), [0, 'ARC', 8, '0', 10, x + 20, 20, y + 4, 40, 4, 50, -90, 51, 90], [0, 'ARC', 8, '0', 10, x, 20, y + 4, 40, 4, 50, 90, 51, 270]];
const slotted = DXF.fromDxfText(file([...rectangle(100, 60), ...slotShape(30, 20)]), 'SLOT.dxf').dimensions;
assert.equal(slotted.cutProfile.holeCount, 0);
assert.equal(slotted.cutProfile.otherCount, 1);
assert.ok(Math.abs(slotted.cutProfile.holesMm - (40 + 8 * Math.PI) / Math.PI) < 0.01);
const square = DXF.fromDxfText(file([...rectangle(100, 60), ...rectangle(10, 10).map((l) => l.map((v, i) => (i === 5 || i === 7 ? v + 20 : i === 9 || i === 11 ? v + 20 : v)))]), 'SQ.dxf').dimensions;
assert.equal(square.cutProfile.otherCount, 1);
assert.ok(Math.abs(square.cutProfile.holesMm - 40 / Math.PI) < 0.01);
const island = DXF.fromDxfText(file([...rectangle(100, 60), circle(50, 30, 20), circle(50, 30, 5)]), 'ISLAND.dxf').dimensions;
assert.deepEqual([island.cutProfile.holeCount, island.cutProfile.holesMm], [1, 40]);
console.log('DXF profile measurements, units, thickness evidence and manual overrides verified.');
