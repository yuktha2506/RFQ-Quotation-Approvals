'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = __dirname;
globalThis.window = globalThis; // the browser modules attach themselves to window
globalThis.CORE = require(path.join(ROOT, 'js', 'core.js'));
globalThis.RFQ_PARSE = require(path.join(ROOT, 'js', 'rfq-parse.js'));
vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'js', 'drawing-extract.js'), 'utf8'), { filename: 'drawing-extract.js' });
const pdfjs = require(path.join(ROOT, 'vendor', 'pdf.min.js'));
pdfjs.GlobalWorkerOptions.workerSrc = path.join(ROOT, 'vendor', 'pdf.worker.min.js');
const P = globalThis.RFQ_PARSE, X = globalThis.DRAWING_EXTRACT;

/* same text-item shape as readPdf() in js/rfq.js */
async function readPdf(file, name) {
  const buffer = fs.readFileSync(file);
  const data = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const loading = pdfjs.getDocument({ data, isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 });
  const pages = []; let chars = 0;
  try {
    const pdf = await loading.promise;
    for (let p = 1; p <= pdf.numPages; p++) {
      const pg = await pdf.getPage(p), tc = await pg.getTextContent();
      pages.push(tc.items.map((it) => { chars += (it.str || '').trim().length; return { str: it.str, x: it.transform[4], y: it.transform[5], w: it.width, h: Math.hypot(it.transform[2], it.transform[3]) || 7, v: Math.abs(it.transform[1]) > Math.abs(it.transform[0]) }; }));
      pg.cleanup();
    }
    const fingerprints = pdf.fingerprints || [];
    pages.documentId = fingerprints[1] || fingerprints[0] || '';
    pages.flatProfile = await X.pdfFlatProfile(pdf, pages, pdfjs.OPS, () => P.detail(pages, name)).catch(() => null);
  } finally { await loading.destroy(); }
  if (chars < 20) throw Error('No text layer found; scanned drawing needs OCR or manual entry');
  return pages;
}
/* keep only what the RFQ screen uses, so 1,000+ results stay small */
function trimDetail(d) {
  const out = Object.assign({}, d);
  if (out.operations) {
    const o = out.operations;
    out.operations = { values: o.values || {}, warnings: (o.warnings || []).slice(0, 10), findings: (o.findings || []).slice(0, 60), dimensionCandidates: (o.dimensionCandidates || []).slice(0, 30), format: o.format, cutProfile: o.cutProfile };
  }
  delete out.text; delete out.pagesText;
  return out;
}
process.on('disconnect', () => process.exit());
process.on('message', async (job) => {
  try {
    if (job.type === 'pdf') {
      const pages = await readPdf(job.file, job.name);
      const detail = P.detail(pages, job.name);
      detail.operations = X.pdf(pages);
      process.send({ n: job.n, ok: true, pages: pages.length, detail: trimDetail(detail) });
    } else if (job.type === 'dxf') {
      const r = X.fromDxfText(fs.readFileSync(job.file, 'utf8'), job.name);
      process.send({ n: job.n, ok: true, pages: 1, detail: trimDetail({ drgNo: r.meta && r.meta.drgNo || '', title: r.meta && r.meta.title || '', rev: '', material: '', weight: null, children: [], format: 'DXF', dimensions: r.dimensions, operations: r.operations || {} }) });
    } else process.send({ n: job.n, ok: false, error: 'not analysed' });
  } catch (e) {
    process.send({ n: job.n, ok: false, error: String(e && e.message || e).slice(0, 300) });
  }
});
process.send({ ready: true });
