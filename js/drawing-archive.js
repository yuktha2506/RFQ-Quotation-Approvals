/* Uses the JSZip copy already bundled with ExcelJS to read drawing archives. */
(function () {
  'use strict';
  var DRAWING_EXT = /\.(?:pdf|dxf|step|stp|dwg)$/i;
  var MAX_ENTRIES = 5000, MAX_FILE_BYTES = 250 * 1024 * 1024, MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;
  function safePath(name) {
    var path = String(name || '').replace(/\\/g, '/');
    return !path || path.charAt(0) === '/' || /^[A-Za-z]:/.test(path) || path.split('/').some(function (part) { return part === '..'; }) ? '' : path;
  }
  async function entries(file) {
    if (!file || !/\.zip$/i.test(file.name || '')) throw Error('Choose a ZIP archive containing PDF, DXF, STEP or DWG drawings.');
    if (file.size > 1024 * 1024 * 1024) throw Error('ZIP archive exceeds the 1 GB upload limit.');
    if (!window.JSZip || typeof window.JSZip.loadAsync !== 'function') throw Error('The bundled ZIP reader did not load. Refresh the website and try again.');
    var zip;
    try { zip = await window.JSZip.loadAsync(file, { checkCRC32:false, createFolders:false }); }
    catch (blobError) {
      try { zip = await window.JSZip.loadAsync(await file.arrayBuffer(), { checkCRC32:false, createFolders:false }); }
      catch (e) { throw Error('Could not open this ZIP archive: ' + (e && e.message || blobError && blobError.message || 'archive is invalid or damaged')); }
    }
    var names = Object.keys(zip.files);
    if (names.length > MAX_ENTRIES) throw Error('ZIP archive contains too many files to process safely.');
    var result = [], total = 0;
    names.forEach(function (originalName) {
      var item = zip.files[originalName], path = safePath(item.name || originalName);
      if (item.dir || !path || !DRAWING_EXT.test(path) || /(^|\/)__MACOSX\//i.test(path)) return;
      var size = item._data && Number(item._data.uncompressedSize);
      if (Number.isFinite(size) && size > MAX_FILE_BYTES) throw Error('ZIP drawing exceeds the 250 MB per-file limit: ' + path);
      if (Number.isFinite(size)) { total += size; if (total > MAX_TOTAL_BYTES) throw Error('Expanded ZIP contents exceed the 2 GB processing limit.'); }
      result.push({ path:path, name:path.split('/').pop(), size:Number.isFinite(size) ? size : null, zipEntry:item });
    });
    if (!result.length) throw Error('No PDF, DXF, STEP or DWG drawings were found in the ZIP archive.');
    return result;
  }
  async function extract(file, entry) {
    if (!entry || !entry.zipEntry || typeof entry.zipEntry.async !== 'function') throw Error('ZIP entry is invalid.');
    var bytes;
    try { bytes = await entry.zipEntry.async('uint8array'); }
    catch (e) { throw Error('Could not decompress ' + entry.path + ': ' + (e && e.message || 'ZIP entry is damaged')); }
    if (bytes.byteLength > MAX_FILE_BYTES || (entry.size != null && bytes.byteLength !== entry.size)) throw Error('ZIP entry size validation failed: ' + entry.path);
    var mime = /\.pdf$/i.test(entry.name) ? 'application/pdf' : /\.dwg$/i.test(entry.name) ? 'application/acad' : 'application/octet-stream';
    return new File([bytes], entry.name, { type:mime, lastModified:file && file.lastModified || Date.now() });
  }
  window.DRAWING_ARCHIVE = { entries:entries, extract:extract };
})();
