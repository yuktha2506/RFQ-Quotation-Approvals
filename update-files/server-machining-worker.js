/* Reads one STEP / IGES model for server-machining.js (own process: a big model never slows the site).
   Writes model-<n>.json (bodies: size, bounding box, volume, surface area) and mesh-<n>-<body>.bin.gz for the 3D view:
   uint32 vertex count, uint32 index count, float32 positions (mm), uint32 indices. */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function measure(mesh) {
  const p = mesh.attributes.position.array, ix = mesh.index.array;
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) { if (p[i + k] < box[k]) box[k] = p[i + k]; if (p[i + k] > box[k + 3]) box[k + 3] = p[i + k]; }
  let volume = 0, area = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    const ax = p[a], ay = p[a + 1], az = p[a + 2], bx = p[b], by = p[b + 1], bz = p[b + 2], cx = p[c], cy = p[c + 1], cz = p[c + 2];
    volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    const ux = bx - ax, uy = by - ay, uz = bz - az, wx = cx - ax, wy = cy - ay, wz = cz - az;
    area += Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx) / 2;
  }
  return { box, volume: Math.abs(volume), area };
}

process.on('message', async (job) => {
  const t0 = Date.now();
  try {
    const occt = await require(path.join(__dirname, 'vendor', 'occt', 'occt-import-js.js'))();
    const data = new Uint8Array(fs.readFileSync(job.file));
    const params = { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.006, angularDeflection: 0.5 };
    const r = /\.(igs|iges)$/.test(job.ext) ? occt.ReadIgesFile(data, params) : occt.ReadStepFile(data, params);
    if (!r || !r.success) throw new Error('The 3D model could not be read (not a valid STEP / IGES file).');
    if (!r.meshes.length) throw new Error('The 3D model has no solid bodies.');
    const names = {};
    (function walk(node, trail) {
      const here = [trail, node.name].filter(Boolean).join(' / ');
      (node.meshes || []).forEach((m) => { names[m] = here; });
      (node.children || []).forEach((c) => walk(c, here));
    })(r.root, '');
    const bodies = r.meshes.map((mesh, i) => {
      const m = measure(mesh);
      const dims = [0, 1, 2].map((k) => m.box[k + 3] - m.box[k]);
      const pos = Float32Array.from(mesh.attributes.position.array), idx = Uint32Array.from(mesh.index.array);
      const head = Buffer.alloc(8); head.writeUInt32LE(pos.length / 3, 0); head.writeUInt32LE(idx.length, 4);
      fs.writeFileSync(path.join(job.out, 'mesh-' + job.n + '-' + i + '.bin.gz'),
        zlib.gzipSync(Buffer.concat([head, Buffer.from(pos.buffer), Buffer.from(idx.buffer)]), { level: 6 }));
      return {
        i, name: mesh.name || names[i] || 'Body ' + (i + 1), path: names[i] || '',
        size: dims.slice().sort((a, b) => b - a).map((v) => Math.round(v * 10) / 10),      // L >= W >= T
        box: m.box.map((v) => Math.round(v * 100) / 100),
        volume_mm3: Math.round(m.volume), area_mm2: Math.round(m.area),
        triangles: idx.length / 3, color: mesh.color || null,
      };
    });
    fs.writeFileSync(path.join(job.out, 'model-' + job.n + '.json'), JSON.stringify({ bodies, unit: 'mm', ms: Date.now() - t0 }));
    process.send({ ok: true, bodies: bodies.length, ms: Date.now() - t0 }, () => process.exit(0));
  } catch (e) {
    process.send({ ok: false, error: String(e && e.message || e).slice(0, 300) }, () => process.exit(0));
  }
});
