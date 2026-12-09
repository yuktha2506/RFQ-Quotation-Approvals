/* RFQ_FILES: drawing files for the RFQ screen.
   - readZip(file): the PDFs inside a .zip (stored or deflated entries; folders inside the zip are allowed).
   - sha256(buffer): fingerprint used to recognise a PDF / ZIP that was uploaded before.
   - store(file, rec): keeps the original file on the server (the existing /api/attach store) and returns its id.
   - view(ref): opens a drawing in a new browser tab, from memory or from the server copy.
   No library needed: unzipping uses the browser's own DecompressionStream. */
var RFQ_FILES = (function () {
  'use strict';

  /* ---------------- SHA-256 (Web Crypto when the page is HTTPS/localhost, otherwise plain JS) ---------------- */
  var K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
  function sha256js(bytes) {
    var len = bytes.length, bitLenHi = Math.floor(len / 0x20000000), bitLenLo = (len * 8) >>> 0;
    var padded = new Uint8Array(((len + 9 + 63) >> 6) << 6); padded.set(bytes); padded[len] = 0x80;
    var dv = new DataView(padded.buffer); dv.setUint32(padded.length - 8, bitLenHi); dv.setUint32(padded.length - 4, bitLenLo);
    var h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19], w = new Uint32Array(64);
    for (var off = 0; off < padded.length; off += 64) {
      for (var i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
      for (i = 16; i < 64; i++) {
        var a = w[i - 15], b = w[i - 2];
        var s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3), s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      var A = h[0], B = h[1], C = h[2], D = h[3], E = h[4], F = h[5], G = h[6], H = h[7];
      for (i = 0; i < 64; i++) {
        var S1 = ((E >>> 6) | (E << 26)) ^ ((E >>> 11) | (E << 21)) ^ ((E >>> 25) | (E << 7)), ch = (E & F) ^ (~E & G);
        var t1 = (H + S1 + ch + K[i] + w[i]) >>> 0, S0 = ((A >>> 2) | (A << 30)) ^ ((A >>> 13) | (A << 19)) ^ ((A >>> 22) | (A << 10)), mj = (A & B) ^ (A & C) ^ (B & C), t2 = (S0 + mj) >>> 0;
        H = G; G = F; F = E; E = (D + t1) >>> 0; D = C; C = B; B = A; A = (t1 + t2) >>> 0;
      }
      h[0] = (h[0] + A) >>> 0; h[1] = (h[1] + B) >>> 0; h[2] = (h[2] + C) >>> 0; h[3] = (h[3] + D) >>> 0; h[4] = (h[4] + E) >>> 0; h[5] = (h[5] + F) >>> 0; h[6] = (h[6] + G) >>> 0; h[7] = (h[7] + H) >>> 0;
    }
    return h.map(function (x) { return ('00000000' + x.toString(16)).slice(-8); }).join('');
  }
  async function sha256(input) {
    var buf = input instanceof ArrayBuffer ? input : (input.arrayBuffer ? await input.arrayBuffer() : input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength));
    if (window.crypto && window.crypto.subtle && window.isSecureContext) {
      try { var d = await crypto.subtle.digest('SHA-256', buf); return Array.prototype.map.call(new Uint8Array(d), function (x) { return ('0' + x.toString(16)).slice(-2); }).join(''); } catch (e) { /* fall back */ }
    }
    return sha256js(new Uint8Array(buf));
  }

  /* ---------------- ZIP reader ---------------- */
  async function inflateRaw(bytes) {
    if (typeof DecompressionStream === 'undefined') throw Error('This browser cannot open ZIP files. Use a current Chrome or Edge, or upload the PDFs directly.');
    var ds;
    try { ds = new DecompressionStream('deflate-raw'); } catch (e) { throw Error('This browser cannot open ZIP files. Use a current Chrome or Edge, or upload the PDFs directly.'); }
    return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(ds)).arrayBuffer());
  }
  function decodeName(bytes, utf8) {
    try { return new TextDecoder(utf8 ? 'utf-8' : 'utf-8', { fatal: !utf8 }).decode(bytes); }
    catch (e) { var s = ''; for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return s; }
  }
  async function readZip(file) {
    var buf = new Uint8Array(await file.arrayBuffer()), dv = new DataView(buf.buffer), n = buf.length, eocd = -1;
    if (n < 22 || dv.getUint32(0, true) !== 0x04034b50 && dv.getUint32(0, true) !== 0x06054b50) {
      if (/\.(7z|rar)$/i.test(file.name)) throw Error(file.name + ' is a ' + file.name.split('.').pop().toUpperCase() + ' archive. Save the drawings as a normal .zip (Windows: select the PDFs → right-click → Send to → Compressed (zipped) folder).');
      throw Error(file.name + ' is not a ZIP file.');
    }
    for (var p = n - 22; p >= Math.max(0, n - 65557); p--) if (dv.getUint32(p, true) === 0x06054b50) { eocd = p; break; }
    if (eocd < 0) throw Error(file.name + ' looks damaged (no ZIP directory found).');
    var count = dv.getUint16(eocd + 10, true), cdOff = dv.getUint32(eocd + 16, true);
    if (cdOff === 0xffffffff || count === 0xffff) throw Error(file.name + ' is a ZIP64 archive (over 4 GB or 65,535 files), which is not supported.');
    var out = [], ptr = cdOff;
    for (var i = 0; i < count; i++) {
      if (dv.getUint32(ptr, true) !== 0x02014b50) throw Error(file.name + ' looks damaged (bad ZIP directory entry).');
      var flags = dv.getUint16(ptr + 8, true), method = dv.getUint16(ptr + 10, true), csize = dv.getUint32(ptr + 20, true), usize = dv.getUint32(ptr + 24, true);
      var nl = dv.getUint16(ptr + 28, true), xl = dv.getUint16(ptr + 30, true), cl = dv.getUint16(ptr + 32, true), lho = dv.getUint32(ptr + 42, true);
      var path = decodeName(buf.subarray(ptr + 46, ptr + 46 + nl), !!(flags & 0x800)).replace(/\\/g, '/');
      ptr += 46 + nl + xl + cl;
      var base = path.split('/').pop();
      if (!base || /\/$/.test(path) || /(^|\/)__MACOSX\//.test(path) || /^\._/.test(base)) continue;
      var entry = { path: path, name: base, size: usize, method: method, encrypted: !!(flags & 1) };
      if (entry.encrypted) { entry.error = 'password protected'; out.push(entry); continue; }
      if (dv.getUint32(lho, true) !== 0x04034b50) { entry.error = 'damaged entry'; out.push(entry); continue; }
      var start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true), raw = buf.subarray(start, start + csize);
      entry.read = (function (raw, method, usize) { return async function () {
        if (method === 0) return raw.slice();
        if (method === 8) { var d = await inflateRaw(raw); if (usize && d.length !== usize) throw Error('size mismatch'); return d; }
        throw Error('compression method ' + method + ' is not supported');
      }; })(raw, method, usize);
      out.push(entry);
    }
    return out;
  }
  /* The PDFs of a zip as File objects (name = file name inside the zip) plus what was skipped and why. */
  async function pdfsFromZip(file) {
    var entries = await readZip(file), pdfs = [], skipped = [];
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (!/\.pdf$/i.test(e.name)) { skipped.push(e.name + ' (not a PDF)'); continue; }
      if (e.error) { skipped.push(e.name + ' (' + e.error + ')'); continue; }
      try { var bytes = await e.read(); pdfs.push(new File([bytes], e.name, { type: 'application/pdf' })); }
      catch (err) { skipped.push(e.name + ' (' + err.message + ')'); }
    }
    var seen = {}, unique = [];
    pdfs.forEach(function (f) { var k = f.name.toUpperCase(); if (seen[k]) skipped.push(f.name + ' (same name appears twice; first copy used)'); else { seen[k] = 1; unique.push(f); } });
    return { pdfs: unique, skipped: skipped };
  }

  /* ---------------- server copy, viewing ---------------- */
  function shared() { return typeof RFQ_MASTERS !== 'undefined' && !!(RFQ_MASTERS.status && RFQ_MASTERS.status().shared); }
  async function store(file, rec) {
    if (!shared()) return null;
    var r = await fetch('api/attach?name=' + encodeURIComponent(file.name) + '&rec=' + encodeURIComponent(rec || 'drawing'), { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
    var b = await r.json().catch(function () { return {}; });
    if (!r.ok) throw Error(b.error || ('Could not store ' + file.name + ' (HTTP ' + r.status + ')'));
    return b.fid;
  }
  /* ref = { file?: File, fid?: string, set?: drawing-set id, n?: file number in the set, name } ; opens a tab first so the browser does not block it as a pop-up */
  async function view(ref) {
    var w = window.open('', '_blank');
    try {
      var blob = ref.file;
      if (!blob && ref.set) {
        var rs = await fetch('api/drawset?op=file&id=' + encodeURIComponent(ref.set) + '&n=' + encodeURIComponent(ref.n) + '&view=1', { credentials: 'same-origin', cache: 'no-store' });
        if (!rs.ok) throw Error('The stored copy of ' + (ref.name || 'this drawing') + ' was not found on the server (the drawing set may have been deleted).');
        blob = await rs.blob();
      }
      if (!blob && ref.fid) {
        var r = await fetch('api/attach?fid=' + encodeURIComponent(ref.fid) + '&view=1', { credentials: 'same-origin', cache: 'no-store' });
        if (!r.ok) throw Error('The stored copy of ' + (ref.name || 'this drawing') + ' was not found on the server.');
        blob = await r.blob();
      }
      if (!blob) throw Error('No copy of ' + (ref.name || 'this drawing') + ' is available. Upload it again to view it.');
      var url = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }));
      if (w) w.location.href = url; else window.open(url, '_blank');
      setTimeout(function () { URL.revokeObjectURL(url); }, 120000);
    } catch (e) { if (w) w.close(); throw e; }
  }

  return { sha256: sha256, sha256js: sha256js, readZip: readZip, pdfsFromZip: pdfsFromZip, store: store, view: view, shared: shared };
})();
