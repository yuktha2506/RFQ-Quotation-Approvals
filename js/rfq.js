/* RFQ screen + Masters screen.
   Main drawing PDF -> BOM lines. Sub-part drawing PDFs update the SAME line (material, thickness, size, weight)
   and sub-assembly drawings add child lines. Optional Excel BOM creates or updates lines by part number.
   Material grade and rate are suggested from drawing data, the customer's history and the RM / BOP masters.
   Everything runs in the browser; quotation uses the RFQ main/sub drawing workflow. */
(function () {
  'use strict';
  var P = RFQ_PARSE, M = RFQ_MASTERS;
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var norm = M.norm, num = M.num;
  var fmt = function (v, d) { return v == null || !isFinite(v) ? '' : Number(v).toLocaleString('en-IN', { minimumFractionDigits: d == null ? 2 : d, maximumFractionDigits: d == null ? 2 : d }); };
  var KINDS = ['PLATE', 'TUBE', 'SECTION', 'BAR', 'BOP', 'ASSY', 'OTHER'];
  var RM_KINDS = ['PLATE', 'TUBE', 'SECTION', 'BAR', 'OTHER'];
  var S = { main: null, subs: [], xl: null, xlChild: null, lines: [], basePriceSnapshot: null, quoteDetails: null };
  function captureBasePrice() {
    var values = {}; (BASE_PRICE.rows || []).forEach(function (r) { values[r.key] = Number(r.rate); });
    S.basePriceSnapshot = { version: BASE_PRICE.version(), values: values };
    return S.basePriceSnapshot;
  }
  // Always the live Masters & Price List value. The snapshot is kept only as a record of what was used when the RFQ was saved;
  // it must never override a value an administrator has since changed.
  function baseVal(key) {
    return BASE_PRICE.getValue(key);
  }
  // Re-derive every auto-suggested rate / grade from the current master. Manually entered values are kept.
  function applyLiveRates() {
    S.lines.forEach(function (l) { if (l.gradeSrc === 'suggested') l.gradeSrc = ''; if (l.rateSrc === 'suggested') l.rateSrc = ''; });
    suggestAll();
  }
  M.setBasePriceProvider(baseVal);
  var toastTimer;
  function toast(msg) { var t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, 4200); }
  function download(blob, name) { var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 1500); }
  var XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

  /* ---------------- tabs ---------------- */
  function showTab(id) {
    $$('.tab').forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.tab === id)); });
    ['rfqDashboard', 'trackerPanel', 'rfqWorkflow', 'iisPanel', 'mastersPanel', 'usersPanel'].forEach(function (s) { var el = document.getElementById(s); if (el) el.hidden = s !== id; });
    if (id === 'mastersPanel') { renderMasters(); if (window.RFQ_LPP) RFQ_LPP.render(); }
    if (id === 'rfqDashboard' && window.RFQ_DASH) RFQ_DASH.render();
    if (id === 'usersPanel' && window.RFQ_UI) RFQ_UI.renderUsers();
    if (id === 'iisPanel' && window.RFQ_IIS) RFQ_IIS.render();
    if (id === 'trackerPanel' && window.RFQ_TRACKER) RFQ_TRACKER.render();
    if (location.hash !== '#' + id) history.replaceState(null, '', '#' + id);
  }
  $$('.tab').forEach(function (b) { b.addEventListener('click', function () { showTab(b.dataset.tab); }); });

  /* ---------------- PDF reading ---------------- */
  async function readPdf(file) {
    if (!window.pdfjsLib) throw Error('PDF reader did not load');
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
    var pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise, pages = [], chars = 0;
    for (var p = 1; p <= pdf.numPages; p++) {
      var pg = await pdf.getPage(p), tc = await pg.getTextContent();
      pages.push(tc.items.map(function (it) { chars += (it.str || '').trim().length; return { str: it.str, x: it.transform[4], y: it.transform[5], w: it.width, h: Math.hypot(it.transform[2], it.transform[3]) || 7, v: Math.abs(it.transform[1]) > Math.abs(it.transform[0]) }; }));
    }
    if (chars < 20) throw Error('No text layer found; scanned drawing needs OCR or manual entry');
    return pages;
  }

  /* ---------------- line helpers ---------------- */
  function newLine(o) {
    return Object.assign({ id: M.uid(), parentId: null, level: 0, sno: '', partNo: '', desc: '', pdfDescription: '', pdfDrawingNo: '', manualDrawingNo: '', qty: 1, type: 'OTHER', kind: '', kindLocked: false, drawingGrade: '', grade: '', gradeSrc: '', gradeWhy: '', thk: null, l: null, b: null, tubeLg: null, wt: null, wtSrc: '', bomWt: null, rate: null, rateSrc: '', rateWhy: '', cutLengthMm: null, bendLengthMm: null, weldLengthMm: null, machiningLengthMm: null, operationSources: {}, src: 'manual', page: null, subDrg: null, updated: [], remarks: '', size: '' }, o || {});
  }
  var OP_LENGTHS = [['cutLengthMm','Cut mm'],['bendLengthMm','Bend mm'],['weldLengthMm','Weld mm'],['machiningLengthMm','Machine mm']];
  function applyOperationMeasurements(line, operationData) {
    if (!line || !operationData || !operationData.values) return;
    line.operationSources = line.operationSources || {};
    OP_LENGTHS.forEach(function (f) {
      var m = operationData.values[f[0]];
      if (!m || !Number.isFinite(Number(m.value)) || Number(m.value) <= 0 || line.operationSources[f[0]] === 'manual') return;
      line[f[0]] = Number(m.value); line.operationSources[f[0]] = m.source || 'drawing extraction';
    });
    if (operationData.dimensionCandidates && operationData.dimensionCandidates.length) line.operationCandidates = operationData.dimensionCandidates.slice(0, 30);
    if (operationData.warnings && operationData.warnings.length) line.operationWarnings = operationData.warnings.slice();
    if (operationData.findings && operationData.findings.length) line.operationFindings = operationData.findings.slice(0, 100);
  }
  function applyMainOperationMeasurements() {
    var data = S.main && S.main.parsed && S.main.parsed.operations;
    if (!data || !Object.keys(data.values || {}).length) return;
    // A drawing-level total is safe to assign only when the RFQ contains one
    // part. For an assembly BOM, keep the values visible for review instead of
    // copying an assembly-wide total onto every part.
    var leafLines = S.lines.filter(function (line) { return !childrenOf(line.id).length; });
    if (leafLines.length === 1) {
      applyOperationMeasurements(leafLines[0], data);
      S.main.operationReview = null;
    } else {
      S.main.operationReview = data;
    }
  }
  // Some drawing BOMs read as one cell: "45 2215-0014 M12-1.75 PLAIN HEX NUT" in the part-number column and nothing in
  // description. Drop the repeated item number, then split the part code from the description text.
  function splitPartCell(r) {
    var part = String(r.partNo || '').replace(/\s+/g, ' ').trim();
    if (String(r.desc || '').trim() || !part || r.sno == null || r.sno === '') return r;
    var m = part.match(new RegExp('^' + String(r.sno).replace(/[^0-9A-Za-z]/g, '') + '\\s+(.+)$'));
    if (!m) return r;
    var rest = m[1], c = rest.match(/^([A-Za-z0-9][A-Za-z0-9\-\/.]*[0-9][A-Za-z0-9\-\/.]*)\s+(\S.*)$/);
    return Object.assign({}, r, c ? { partNo: c[1], desc: c[2] } : { partNo: '', desc: rest });
  }
  function fromRow(r, extra) {
    r = splitPartCell(r);
    var opts = Object.assign({ sno: r.sno == null ? '' : r.sno, partNo: r.partNo || '', desc: r.desc || '', qty: num(r.qty) || 1, type: r.type || 'OTHER', drawingGrade: r.grade || '', thk: r.thk || null, l: r.l || null, b: r.b || null, tubeLg: r.tubeLg || null, bomWt: r.bomWt == null ? null : num(r.bomWt), page: r.page || null, size: r.size || '', remarks: r.remarks || '' }, extra || {});
    var line = newLine(opts);
    if (opts.src === 'main' || opts.src === 'sub-bom') {
      line.pdfType = r.type || '';
      line.pdfDescription = r.desc || '';
      line.rowMaterial = String(r.material || '').trim();
      line.pdfDrawingNo = opts.drawingNo || '';
      // Many drawings specify material once in the title block, not on each BOM row.
      // Carry that drawing-level grade onto extracted parts when a row has no grade.
      line.pdfGrade = r.grade || opts.drawingGrade || '';
      // A bought-out part (nut, bolt, spring, pipe ...) has its own specification, never the drawing's plate material:
      // keep only the grade read from its own row.
      if (matchesBoughtOutKeyword(line)) line.pdfGrade = r.grade || '';
      if (line.pdfGrade) line.drawingGrade = line.pdfGrade; else if (matchesBoughtOutKeyword(line)) line.drawingGrade = '';
    }
    return line;
  }
  var byId = function (id) { return S.lines.find(function (l) { return l.id === id; }); };
  var childrenOf = function (id) { return S.lines.filter(function (l) { return l.parentId === id; }); };
  function descendants(id) { var out = []; childrenOf(id).forEach(function (c) { out.push(c); out = out.concat(descendants(c.id)); }); return out; }
  function insertAfterBranch(parent, newLines) {
    var branch = [parent].concat(descendants(parent.id)), last = branch[branch.length - 1];
    var at = S.lines.indexOf(last) + 1;
    Array.prototype.splice.apply(S.lines, [at, 0].concat(newLines));
  }
  function removeLines(list) { var ids = new Set(); list.forEach(function (l) { ids.add(l.id); descendants(l.id).forEach(function (d) { ids.add(d.id); }); }); S.lines = S.lines.filter(function (l) { return !ids.has(l.id); }); }
  function lineLabel(l) { return (l.level ? '  '.repeat(l.level) + '↳ ' : '') + (l.sno !== '' ? l.sno + ' · ' : '') + (l.partNo || '—') + (l.desc ? ' · ' + l.desc.slice(0, 32) : ''); }
  var customer = function () { return $('#rfqCustomer').value.trim(); };

  /* ---------------- applying a child drawing to its BOM line ---------------- */
  var SNAP = ['grade', 'gradeSrc', 'drawingGrade', 'rowMaterial', 'pdfType', 'pdfGrade', 'pdfDescription', 'pdfDrawingNo', 'wt', 'wtSrc', 'thk', 'l', 'b', 'type', 'desc', 'updated', 'subDrg', 'cutLengthMm', 'bendLengthMm', 'weldLengthMm', 'machiningLengthMm', 'operationSources', 'operationWarnings', 'operationCandidates', 'operationFindings'];
  function applyDetail(line, d, srcName, tag) {
    line.snap = line.snap || {};
    if (!line.snap[tag]) { var s = {}; SNAP.forEach(function (k) { s[k] = Array.isArray(line[k]) ? line[k].slice() : line[k]; }); line.snap[tag] = s; }
    var upd = new Set(line.updated || []);
    line.subDrg = { name: srcName, drgNo: d.drgNo, rev: d.rev, title: d.title, tag: tag };
    if (d.drgNo) line.pdfDrawingNo = d.drgNo;
    if (d.title && String(d.title).trim() && String(d.title).trim().toUpperCase() !== String(d.drgNo || '').trim().toUpperCase()) line.pdfDescription = String(d.title).trim();
    if (d.material && !d.assembly && line.gradeSrc !== 'user') { line.drawingGrade = d.material; line.pdfGrade = d.material; line.grade = d.material; line.gradeSrc = 'sub'; upd.add('grade'); }
    if (d.weight != null && line.wtSrc !== 'user' && !d.assembly) { line.wt = d.weight; line.wtSrc = 'sub drawing'; upd.add('wt'); }
    if (d.thk) { line.thk = d.thk; upd.add('thk'); }
    if (d.l) { line.l = d.l; upd.add('l'); }
    if (d.b) { line.b = d.b; upd.add('b'); }
    applyOperationMeasurements(line, d.operations);
    if (d.type && d.type !== 'OTHER' && d.type !== 'ASSY') { line.type = d.type; line.pdfType = d.type; }
    if (!line.desc && d.title) { line.desc = d.title; upd.add('desc'); }
    if (d.children && d.children.length) {
      removeLines(S.lines.filter(function (c) { return c.parentId === line.id && c.fromTag === tag; }));
      var kids = d.children.map(function (r) { return fromRow(r, { parentId: line.id, level: line.level + 1, src: 'sub-bom', fromTag: tag, subOf: srcName, drawingNo: d.drgNo || srcName, drawingGrade: r.grade || (isBomPart(r) && !matchesBoughtOutKeyword({ desc: d.material || '' }) ? d.material || '' : '') }); });
      insertAfterBranch(line, kids);
      if (!line.kindLocked) line.kind = 'ASSY';
    }
    line.updated = Array.from(upd);
    if (line.rateSrc !== 'user') line.rateSrc = '';
  }
  function revertDetail(line, tag) {
    if (!line || !line.snap || !line.snap[tag]) return;
    var s = line.snap[tag]; SNAP.forEach(function (k) { line[k] = s[k]; }); delete line.snap[tag];
    removeLines(S.lines.filter(function (c) { return c.parentId === line.id && c.fromTag === tag; }));
    if (line.rateSrc !== 'user') line.rateSrc = '';
  }
  function matchSub(sub) {
    var m = P.matchLine(S.lines, { drgNo: sub.detail.drgNo, fileName: sub.name, title: sub.detail.title });
    if (!m || m.ambiguous) { sub.status = 'unmatched'; sub.why = m && m.ambiguous ? 'matches more than one line' : 'no line with this drawing / part number'; return false; }
    var line = S.lines[m.index];
    if (line.subDrg && line.subDrg.tag !== sub.id && line.subDrg.tag && line.subDrg.tag.indexOf('page') !== 0) { sub.status = 'unmatched'; sub.why = 'line already updated by ' + line.subDrg.name; return false; }
    applyDetail(line, sub.detail, sub.name, sub.id); sub.lineId = line.id; sub.status = 'matched'; sub.why = m.why; return true;
  }
  function retryUnmatched() {
    var changed = true, guard = 0;
    while (changed && guard++ < 6) { changed = false; S.subs.forEach(function (s) { if (s.status === 'unmatched' && !s.manual && matchSub(s)) changed = true; }); }
  }

  function removeMainDrawing() {
    if (!S.main) return;
    var name = S.main.name || 'main drawing';
    if (!confirm('Remove ' + name + ' and its extracted parts? Manual parts are kept. Uploaded Excel item lists remain available and will be reapplied.')) return;
    if (S.main.viewUrl) URL.revokeObjectURL(S.main.viewUrl);
    S.main = null; S.restored = null;
    S.lines = S.lines.filter(function (line) { return line.src === 'manual'; });
    if (S.xl) applyExcel(true, S.xl, false);
    if (S.xlChild) applyExcel(true, S.xlChild, true);
    S.subs.forEach(function (sub) { sub.lineId = null; sub.status = 'unmatched'; sub.manual = false; sub.why = 'Main drawing removed; upload a main drawing to match this file.'; });
    $('#rfqMainInfo').textContent = 'No main drawing loaded.';
    suggestAll(); render(); renderSubs();
    toast('Removed ' + name + '.');
  }
  function viewMainDrawing() {
    if (!S.main || !S.main.file || !/\.pdf$/i.test(S.main.name || '')) return;
    var url = S.main.viewUrl || (S.main.viewUrl = URL.createObjectURL(S.main.file)), opened = window.open(url, '_blank');
    if (opened) { try { opened.opener = null; } catch (_) {} }
    if (!opened) {
      var link = document.createElement('a'); link.href = url; link.target = '_blank'; link.rel = 'noopener';
      document.body.appendChild(link); link.click(); link.remove();
    }
  }
  function removeSubDrawing(id) {
    var sub = S.subs.find(function (item) { return item.id === id; }); if (!sub || sub.status === 'reading') return;
    if (!confirm('Remove ' + sub.name + '? Any changes applied from this child drawing will be reverted.')) return;
    if (sub.lineId) revertDetail(byId(sub.lineId), sub.id);
    S.subs = S.subs.filter(function (item) { return item.id !== id; });
    retryUnmatched(); suggestAll(); render(); renderSubs();
    toast('Removed ' + sub.name + '.');
  }

  /* ---------------- main drawing ---------------- */
  async function loadMain(file) {
    if (S.lines.some(function (l) { return l.gradeSrc === 'user' || l.rateSrc === 'user'; }) && !confirm('Replace the main drawing? Lines and your manual edits will be rebuilt from the new drawing. Sub drawings and Excel are re-applied.')) return;
    $('#rfqMainInfo').innerHTML = '<span class="spin"></span>Reading ' + esc(file.name) + '…';
    try {
      await BASE_PRICE.ready.catch(function () {});
      if (!S.basePriceSnapshot) captureBasePrice();
      var isPdf = /\.pdf$/i.test(file.name), pages = [], parsed;
      if (isPdf) { pages = await readPdf(file); parsed = P.parse(pages, file.name); parsed.operations = DRAWING_EXTRACT.pdf(pages); }
      else parsed = await DRAWING_EXTRACT.readCad(file);
      if (S.main && S.main.viewUrl) URL.revokeObjectURL(S.main.viewUrl);
      S.main = { file: file, name: file.name, parsed: parsed, pages: pages.length || 1, format: parsed.format || 'PDF' }; S.restored = null;
      var mainMaterialGrade = parsed.meta && parsed.meta.material || '';
      // A drawing-level material that names a bought-out item (for example "HEAD NUT GR 8.8") is not a plate grade; do not copy it onto BOM parts.
      if (mainMaterialGrade && matchesBoughtOutKeyword({ desc: mainMaterialGrade })) mainMaterialGrade = '';
      S.lines = (parsed.rows || []).map(function (r) { return fromRow(r, { src: 'main', drawingNo: parsed.meta && parsed.meta.drgNo || file.name, drawingGrade: r.grade || (isBomPart(r) ? mainMaterialGrade : '') }); });
      if (isPdf) {
        if (S.lines.length === 1) applyOperationMeasurements(S.lines[0], parsed.operations);
        // Extra sheets in the same PDF can supply operation labels for their matched BOM part.
        var bomPages = new Set((parsed.rows || []).map(function (r) { return r.page; }));
        for (var i = 0; i < pages.length; i++) {
          if (bomPages.has(i + 1)) continue;
          var d = P.detail(pages, '', i); d.operations = DRAWING_EXTRACT.pdf([pages[i]]);
          if (!d.drgNo || norm(d.drgNo) === norm(parsed.meta.drgNo)) continue;
          var m = P.matchLine(S.lines, { drgNo: d.drgNo, fileName: '', title: d.title });
          if (m && !m.ambiguous && m.score >= 70) applyDetail(S.lines[m.index], d, file.name + ' p.' + (i + 1), 'page' + (i + 1));
        }
      }
      S.subs.forEach(function (s) { if (s.detail) { s.status = 'pending'; s.lineId = null; s.manual = false; } });
      S.subs.forEach(function (s) { if (s.detail) matchSub(s); });
      retryUnmatched();
      if (S.xl) applyExcel(true, S.xl, false);
      if (S.xlChild) applyExcel(true, S.xlChild, true);
      applyMainOperationMeasurements();
      var meta = parsed.meta || {};
      $('#rfqMainInfo').innerHTML = '<div class="rfq-file-actions"><span class="rfq-file-name" title="' + esc(file.name) + '">' + esc(file.name) + '</span>' + (isPdf ? '<button class="btn ghost sm" id="rfqMainView" type="button">View</button>' : '') + '<button class="btn ghost sm" id="rfqMainRemove" type="button">Remove</button></div>';
      var viewButton = $('#rfqMainView'); if (viewButton) viewButton.onclick = viewMainDrawing;
      $('#rfqMainRemove').onclick = removeMainDrawing;
      if (meta.customer) customerFromDrawing(meta.customer);
      suggestAll(); render(); renderSubs();
    } catch (e) {
      $('#rfqMainInfo').innerHTML = '<span class="status err">' + esc(e.message || 'Could not read drawing file') + '</span>';
    }
  }
  function customerFromDrawing(name) {
    var c = M.findCustomer(name);
    if (!customer()) { $('#rfqCustomer').value = c ? c.name : String(name).toUpperCase(); }
    customerHint(c ? 'Customer read from the drawing title block and found in the master.' : 'Customer read from the drawing title block.');
  }
  function customerHint(prefix) {
    var name = customer(), c = M.findCustomer(name), el = $('#rfqCustomerHint');
    if (!name) { el.innerHTML = 'Material and price suggestions use this customer’s history.'; return; }
    if (c) { var uses = M.data().usage.filter(function (u) { return norm(u.customer) === norm(c.name); }).length; el.innerHTML = esc(prefix ? prefix + ' ' : '') + 'In master' + (c.defaultGrade ? ' · default grade ' + esc(c.defaultGrade) : '') + ' · ' + uses + ' material records.'; }
    else el.innerHTML = esc(prefix ? prefix + ' ' : '') + 'New customer. <button class="btn ghost sm" type="button" id="rfqAddCust">Add to customer master</button>';
    var b = $('#rfqAddCust'); if (b) b.onclick = function () { var nc = M.addCustomer(customer()); $('#rfqCustomer').value = nc.name; fillCustomerList(); customerHint('Added.'); };
  }

  /* ---------------- sub drawings ---------------- */
  async function addSubs(files) {
    var list = Array.prototype.slice.call(files).filter(function (f) { return /\.pdf$/i.test(f.name) || f.type === 'application/pdf'; });
    for (var i = 0; i < list.length; i++) {
      var f = list[i];
      if (S.subs.some(function (s) { return s.name === f.name && s.size === f.size; })) continue;
      var sub = { id: 'sub-' + M.uid(), file: f, name: f.name, size: f.size, status: 'reading' };
      S.subs.push(sub); renderSubs();
      try { var pages = await readPdf(f); sub.detail = P.detail(pages, f.name); sub.detail.operations = DRAWING_EXTRACT.pdf(pages); sub.pages = pages.length; matchSub(sub); }
      catch (e) { sub.status = 'failed'; sub.why = e.message || 'Could not read PDF'; }
      renderSubs();
    }
    retryUnmatched(); suggestAll(); render(); renderSubs();
  }
  function renderSubs() {
    var opts = function (sel) { return '<option value="">' + (sel ? 'Unlink' : 'Assign to line…') + '</option>' + S.lines.map(function (l) { return '<option value="' + l.id + '"' + (l.id === sel ? ' selected' : '') + '>' + esc(lineLabel(l)) + '</option>'; }).join(''); };
    $('#rfqSubList').innerHTML = S.subs.map(function (s) {
      var d = s.detail || {}, line = s.lineId && byId(s.lineId);
      var info = s.status === 'reading' ? 'Reading…' : s.status === 'failed' ? 'Failed · ' + s.why : line ? 'Updated line ' + esc(lineLabel(line)) + ' · ' + esc(s.why || '') : 'Not matched · ' + esc(s.why || '');
      var facts = [d.drgNo, d.material, d.thk ? d.thk + ' thk' : '', d.weight != null ? fmt(d.weight) + ' kg' : '', d.children && d.children.length ? d.children.length + ' child parts' : ''].filter(Boolean).join(' · ');
      return '<div class="bulk-row"><span><b>' + esc(s.name) + '</b><small>' + esc(facts) + '</small><small>' + info + '</small></span>' +
        (s.status === 'failed' || s.status === 'reading' ? '<span class="chip warn">' + esc(s.status) + '</span>' : '<select data-assign="' + s.id + '" aria-label="Assign drawing to BOM line">' + opts(s.lineId) + '</select>') + (s.status === 'reading' ? '' : '<button class="btn ghost sm" data-sub-remove="' + s.id + '" type="button">Remove</button>') + '</div>';
    }).join('');
    $$('[data-assign]').forEach(function (sel) {
      sel.onchange = function () {
        var sub = S.subs.find(function (s) { return s.id === sel.dataset.assign; });
        if (sub.lineId) revertDetail(byId(sub.lineId), sub.id);
        sub.lineId = null; sub.manual = true;
        var line = byId(sel.value);
        if (line) { applyDetail(line, sub.detail, sub.name, sub.id); sub.lineId = line.id; sub.status = 'matched'; sub.why = 'assigned manually'; }
        else { sub.status = 'unmatched'; sub.why = 'unlinked'; }
        suggestAll(); render(); renderSubs();
      };
    });
    $$('[data-sub-remove]').forEach(function (button) { button.onclick = function () { removeSubDrawing(button.dataset.subRemove); }; });
  }

  /* ---------------- Excel BOM ---------------- */
  var XL_FIELDS = [
    ['level', 'Level', ['level', 'lvl', 'bomlevel', 'indent']],
    ['parent', 'Parent part no', ['parent', 'parentpartno', 'parentpart', 'parentpartnumber', 'parentitem', 'assembly', 'assyno']],
    ['item', 'Item / position', ['item', 'itemno', 'pos', 'position', 'sno', 'slno', 'srno', 'findno']],
    ['part', 'Part number', ['partno', 'partnumber', 'part', 'drgno', 'drawingno', 'drawingnumber', 'dwgno', 'code', 'itemcode', 'partcode']],
    ['desc', 'Description', ['description', 'desc', 'partname', 'name', 'title', 'itemdescription']],
    ['qty', 'Quantity', ['qty', 'quantity', 'nos', 'nooff', 'qtyassy', 'qtyperassy']],
    ['material', 'Material / grade', ['material', 'grade', 'matl', 'moc', 'materialgrade', 'spec']],
    ['thk', 'Thickness', ['thk', 'thickness', 'thkmm']],
    ['length', 'Length', ['length', 'len', 'lg', 'lengthmm']],
    ['width', 'Width', ['width', 'breadth', 'widthmm']],
    ['size', 'Size', ['size', 'dimension', 'dimensions', 'stocksize']],
    ['weight', 'Weight (kg per piece)', ['weight', 'wt', 'mass', 'unitwt', 'weightkg', 'wtkg', 'unitweight']],
    ['kind', 'Type (RM / BOP / PLATE…)', ['type', 'kind', 'category', 'rmbop', 'makebuy', 'itemtype']],
    ['rate', 'Rate', ['rate', 'price', 'unitprice', 'cost', 'unitrate']],
    ['remarks', 'Remarks', ['remarks', 'remark', 'notes', 'make']],
  ];
  function parseCsv(text) { var rows = [], row = [], field = '', q = false; for (var i = 0; i < text.length; i++) { var c = text[i]; if (q) { if (c === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (c === '"') q = false; else field += c; } else if (c === '"') q = true; else if (c === ',') { row.push(field); field = ''; } else if (c === '\n') { row.push(field.replace(/\r$/, '')); if (row.some(function (v) { return String(v).trim() !== ''; })) rows.push(row); row = []; field = ''; } else field += c; } row.push(field.replace(/\r$/, '')); if (row.some(function (v) { return String(v).trim() !== ''; })) rows.push(row); return rows; }
  var cellVal = function (x) { return x && typeof x === 'object' ? ('result' in x ? x.result : x.text != null ? x.text : x.richText ? x.richText.map(function (r) { return r.text; }).join('') : '') : x; };
  async function loadExcel(file, role) {
    role = role === 'child' ? 'child' : 'main';
    var info = role === 'child' ? $('#rfqChildXlInfo') : $('#rfqXlInfo');
    info.textContent = 'Reading ' + file.name + '…';
    try {
      var matrix;
      if (/\.csv$/i.test(file.name)) matrix = parseCsv((await file.text()).replace(/^﻿/, ''));
      else if (/\.xlsx$/i.test(file.name)) { var wb = new ExcelJS.Workbook(); await wb.xlsx.load(await file.arrayBuffer()); var ws = wb.worksheets[0]; matrix = []; ws.eachRow({ includeEmpty: true }, function (r) { matrix.push(r.values.slice(1).map(cellVal)); }); }
      else throw Error('Use .xlsx or .csv (resave legacy .xls).');
      var key = function (h) { return String(h == null ? '' : h).toLowerCase().replace(/[^a-z]/g, ''); };
      var hRow = 0, best = -1;
      for (var r = 0; r < Math.min(12, matrix.length); r++) { var hits = (matrix[r] || []).filter(function (h) { var k = key(h); return k && XL_FIELDS.some(function (f) { return f[2].indexOf(k) >= 0; }); }).length; if (hits > best) { best = hits; hRow = r; } }
      var headers = (matrix[hRow] || []).map(function (h) { return String(h == null ? '' : h).trim(); });
      var map = {}, used = new Set();
      [true, false].forEach(function (exact) { XL_FIELDS.forEach(function (f) { if (map[f[0]] != null) return; headers.forEach(function (h, i) { if (map[f[0]] != null || used.has(i)) return; var k = key(h); if (!k) return; if (exact ? f[2].indexOf(k) >= 0 : f[2].some(function (s) { return s.length > 3 && k.indexOf(s) >= 0; })) { map[f[0]] = i; used.add(i); } }); }); });
      S.xlPending = { name: file.name, headers: headers, data: matrix.slice(hRow + 1), role: role };
      showXlMap(map);
      info.textContent = file.name + ' · ' + S.xlPending.data.length + ' rows · confirm columns';
    } catch (e) { info.textContent = e.message || 'Could not read Excel file.'; }
  }
  function showXlMap(map) {
    var pend = S.xlPending, isChild = pend.role === 'child', info = $(isChild ? '#rfqChildXlInfo' : '#rfqXlInfo'), panel = $('#rfqXlMap'); panel.hidden = false;
    panel.innerHTML = '<p class="note">Confirm the detected columns for the ' + (isChild ? 'sub-class' : 'main') + ' BOM. Part number (or description) is used to find the same line.</p><div class="mapping">' + XL_FIELDS.map(function (f) { return '<label>' + esc(f[1]) + '<select data-xl="' + f[0] + '"><option value="">— not used —</option>' + pend.headers.map(function (h, i) { return '<option value="' + i + '"' + (map[f[0]] === i ? ' selected' : '') + '>' + esc(h || 'Column ' + (i + 1)) + '</option>'; }).join('') + '</select></label>'; }).join('') + '</div><button class="btn sm" id="rfqXlApply" type="button">Apply ' + (isChild ? 'sub-class ' : '') + 'Excel BOM</button> <button class="btn ghost sm" id="rfqXlCancel" type="button">Cancel</button>';
    $('#rfqXlCancel').onclick = function () { panel.hidden = true; S.xlPending = null; var existing = isChild ? S.xlChild : S.xl; info.textContent = existing ? existing.name + ' applied' : (isChild ? 'No sub-class Excel loaded.' : 'No main BOM Excel loaded.'); };
    $('#rfqXlApply').onclick = function () {
      var m = {}; $$('#rfqXlMap [data-xl]').forEach(function (sel) { if (sel.value !== '') m[sel.dataset.xl] = +sel.value; });
      if (m.part == null && m.desc == null) { toast('Choose the part number or description column.'); return; }
      var rows = pend.data.map(function (row) { var o = {}; Object.keys(m).forEach(function (k) { var v = row[m[k]]; o[k] = v == null ? '' : (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).trim()); }); return o; }).filter(function (o) { return o.part || o.desc; });
      var workbook = { name: pend.name, rows: rows };
      if (isChild) S.xlChild = workbook; else S.xl = workbook;
      S.xlPending = null; panel.hidden = true;
      var res = applyExcel(false, workbook, isChild); if (!isChild) applyMainOperationMeasurements(); suggestAll(); render(); renderSubs();
      info.textContent = workbook.name + ' · ' + res.updated + ' lines updated · ' + res.added + ' lines added' + (S.main && S.main.operationReview ? ' · Main drawing lengths need part assignment: ' + OP_LENGTHS.filter(function (f) { return S.main.operationReview.values[f[0]]; }).map(function (f) { return f[1] + ' ' + Number(S.main.operationReview.values[f[0]].value).toLocaleString('en-IN') + ' mm'; }).join(', ') : '');
    };
  }
  function xlKind(v) {
    var t = String(v || '').toUpperCase().trim(); if (!t) return '';
    if (/^(BOP|B\/?O|BOUGHT|PURCHASE|BUY|STD|STANDARD)/.test(t)) return 'BOP';
    if (/ASSY|ASSEMBLY/.test(t)) return 'ASSY';
    if (/PLATE|SHEET|PLT/.test(t)) return 'PLATE';
    if (/TUBE|PIPE|SHS|RHS/.test(t)) return 'TUBE';
    if (/SECTION|BEAM|CHANNEL|ANGLE|ISMB|ISMC/.test(t)) return 'SECTION';
    if (/BAR|ROD|ROUND/.test(t)) return 'BAR';
    return '';
  }
  function applyExcel(silent, workbook, childOnly) {
    var source = workbook || S.xl; if (!source) return { updated: 0, added: 0 };
    var rows = source.rows, updated = 0, added = 0, lastAt = {};
    var levels = rows.map(function (r) { var n = num(r.level); if (n != null) return n; var it = String(r.item || ''); return /^\d+(\.\d+)+$/.test(it) ? it.split('.').length : null; });
    var minLv = Math.min.apply(null, levels.filter(function (x) { return x != null; }).concat([Infinity])); if (!isFinite(minLv)) minLv = 0;
    rows.forEach(function (r, i) {
      var depth = levels[i] == null ? null : levels[i] - minLv;
      var line = r.part ? S.lines.find(function (l) { return norm(l.partNo) === norm(r.part); }) : S.lines.find(function (l) { return !l.partNo && norm(l.desc) === norm(r.desc); });
      var upd;
      if (line) { upd = new Set(line.updated || []); updated++; }
      else {
        var parent = null;
        if (r.parent) parent = S.lines.find(function (l) { return norm(l.partNo) === norm(r.parent); }) || null;
        if (!parent && depth != null && depth > 0) parent = byId(lastAt[depth - 1]) || null;
        if (!parent && childOnly && (depth == null || depth === 0)) { var assemblies = S.lines.filter(function (l) { return !l.parentId && (l.kind === 'ASSY' || /ASSY|ASSEMBLY/i.test((l.partNo || '') + ' ' + (l.desc || ''))); }); if (assemblies.length === 1) parent = assemblies[0]; }
        line = newLine({ src: 'excel', parentId: parent ? parent.id : null, level: parent ? parent.level + 1 : 0, partNo: r.part || '', desc: r.desc || '' });
        var tl = P.toLine({ partNo: r.part, desc: r.desc, size: r.size, qty: 1 });
        line.type = tl.type; line.thk = tl.thk || null; line.l = tl.l || null; line.b = tl.b || null; line.tubeLg = tl.tubeLg || null; line.drawingGrade = tl.grade || '';
        if (parent) insertAfterBranch(parent, [line]); else S.lines.push(line);
        upd = new Set(); added++;
      }
      if (depth != null) lastAt[depth] = line.id;
      var set = function (k, v, mark) { if (v === '' || v == null) return; line[k] = v; if (mark !== false) upd.add(k); };
      if (r.item !== undefined && r.item !== '') set('sno', r.item, false);
      if (r.desc && r.desc !== line.desc) { set('desc', r.desc); line.descSrc = 'excel'; }
      if (num(r.qty) != null) set('qty', num(r.qty));
      if (r.material && line.gradeSrc !== 'user') { line.drawingGrade = P.findGrade(r.material) || r.material; line.grade = line.drawingGrade; line.gradeSrc = 'excel'; upd.add('grade'); }
      if (num(r.thk) != null) set('thk', num(r.thk));
      if (num(r.length) != null) { if (line.type === 'PLATE' || num(r.width) != null) set('l', num(r.length)); else set('tubeLg', num(r.length)); }
      if (num(r.width) != null) set('b', num(r.width));
      if (r.size) { line.size = r.size; var sz = P.parseSize(r.size); if (sz) { if (sz.thk && !line.thk) set('thk', sz.thk); set('l', sz.l); set('b', sz.b); } }
      if (num(r.weight) != null && line.wtSrc !== 'user') { line.wt = num(r.weight); line.wtSrc = 'excel'; upd.add('wt'); }
      var k = xlKind(r.kind); if (k) { line.kind = k; line.kindLocked = true; if (k !== 'BOP' && k !== 'ASSY') line.type = k === 'BAR' ? 'SECTION' : k; }
      if (num(r.rate) != null && line.rateSrc !== 'user') { line.rate = num(r.rate); line.rateSrc = 'excel'; line.rateWhy = 'from Excel'; upd.add('rate'); }
      if (r.remarks) line.remarks = r.remarks;
      line.updated = Array.from(upd);
    });
    if (!silent) toast('Excel BOM applied: ' + updated + ' updated, ' + added + ' added.');
    return { updated: updated, added: added };
  }
  async function xlTemplate() {
    var wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('BOM');
    var head = ['Level', 'Parent Part No', 'Item', 'Part No', 'Description', 'Qty', 'Material', 'THK', 'Length', 'Width', 'Weight (kg/pc)', 'Type (RM/BOP)', 'Rate', 'Remarks'];
    ws.addRow(head); ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }; ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF20262A' } };
    [[1, '', 1, 'DRG-100-01', 'BASE PLATE', 1, 'IS 2062 E250', 12, 600, 400, '', 'RM', '', ''], [1, '', 2, 'DRG-100-02', 'SUPPORT ARM SUB-ASSY', 2, '', '', '', '', '', 'ASSY', '', ''], [2, 'DRG-100-02', 1, 'DRG-102-01', 'ARM PLATE', 1, 'S275JR', 8, 500, 100, '', 'RM', '', ''], [1, '', 3, 'STD-M16X60', 'HEX BOLT M16X60 GR 8.8', 8, '', '', '', '', '', 'BOP', '', 'Rate optional; suggested from BOP master']].forEach(function (r) { ws.addRow(r); });
    ws.columns.forEach(function (c, i) { c.width = [7, 16, 6, 16, 30, 6, 16, 7, 9, 9, 13, 13, 9, 34][i]; });
    download(new Blob([await wb.xlsx.writeBuffer()], { type: XLSX_MIME }), 'rfq-bom-template.xlsx');
  }

  /* ---------------- recommendations ---------------- */
  function startsBomPlateDescription(text) {
    var d = String(text || '').trim().replace(/^(?:(?:SNO|ITEM|NO)\s*)?\d+\s*[.)\-:]?\s*/i, '').replace(/^[#*•\-]+\s*/, '');
    return /^(?:(?:BEND(?:ING)?|BENT|ROLL(?:ED|ING)?)\s*[-:]?\s*)?(?:PLT|PLATE)(?![A-Z])/i.test(d);
  }
  // Bought-out = the description contains one of these keywords. Everything else is a BOM (manufactured) item.
  var BOUGHT_OUT_PATTERNS = [
    /(?:^|[^A-Z])SPRINGS?(?![A-Z])/,                          // SPRING, SPRING LOCATOR, SPRING WASHER
    /(?:^|[^A-Z])[A-Z]{0,12}NUT(?:S|TED)?(?![A-Z])/,          // NUT, NUTS, HEXNUT, LOCKNUT, JAMNUT, M10NUT
    /(?:^|[^A-Z])[A-Z]{0,12}BOLT(?:S|ED)?(?![A-Z])/,          // BOLT, BOLTS, HEXBOLT, UBOLT, EYEBOLT
    /(?:^|[^A-Z])PIPES?(?![A-Z])/,                            // PIPE, PIPES, PIPE CLAMP
    /(?:^|[^A-Z])RODS?(?![A-Z])/,                             // ROD, RODS, TIE ROD
    /(?:^|[^A-Z])HOSES?(?![A-Z])/,                            // HOSE, HOSES
    /(?:^|[^A-Z])RUBBER/,                                     // RUBBER, RUBBERISED
    /(?:^|[^A-Z])STRAINERS?(?![A-Z])/,                        // STRAINER
    /(?:^|[^A-Z])FILLER ?BREATHERS?(?![A-Z])/,                // FILLER BREATHER
    /(?:^|[^A-Z])THREAD(?:ED)? ?BUSH(?:ES|ING|INGS)?(?![A-Z])/ // THREADED BUSH
  ];
  function boughtOutText(line) {
    if (!line) return '';
    // Only the row's own text. Never the material / grade column: a drawing-level material such as "HEAD NUT GR 8.8" is copied onto every part and would turn all of them into bought-outs.
    // rowMaterial is the row's OWN material cell (e.g. "HEAD NUT GR 8.8"), kept apart from the drawing-level grade that is copied onto every part.
    var parts = [line.partNo, line.desc, line.pdfDescription, line.subDrg && line.subDrg.title, line.name, line.description, line.rowMaterial];
    return parts.filter(function (x) { return x != null && x !== ''; }).map(function (x) { return String(x).toUpperCase().replace(/[^A-Z0-9]+/g, ' '); }).join(' | ');
  }
  function matchesBoughtOutKeyword(line) { var t = boughtOutText(line); return !!t && BOUGHT_OUT_PATTERNS.some(function (re) { return re.test(t); }); }
  function isBoughtOutPart(line) { return matchesBoughtOutKeyword(line); }
  function isBomPart(line) {
    if (!line || !boughtOutText(line).replace(/[ |]/g, '')) return false;
    return !isBoughtOutPart(line);
  }
  function applyPartCodeKind(line) {
    var code = String(line.partNo || '').trim();
    if (line.kindSrc === 'user' || childrenOf(line.id).length || (!code && !isBomPart(line))) return;
    if (isBomPart(line)) {
      // HT-coded parts and plate descriptions are manufactured BOM items. Keep an available
      // material type; otherwise infer plate from dimensions or retain as OTHER.
      if (startsBomPlateDescription(line.desc) || startsBomPlateDescription(line.pdfDescription)) {
        line.type = 'PLATE'; line.kind = 'PLATE';
      } else if (line.kind === 'BOP' || line.kind === 'ASSY') {
        var type = String(line.type || '').toUpperCase();
        line.kind = RM_KINDS.indexOf(type) >= 0 ? type : (line.thk && line.l && line.b ? 'PLATE' : 'OTHER');
      }
    } else {
      // Description matches a bought-out keyword (nut, bolt, pipe, ...): purchased and priced as BOP.
      line.kind = 'BOP';
    }
    line.kindLocked = true;
  }
  function suggest(line) {
    applyPartCodeKind(line);
    if (!line.kindLocked) line.kind = M.classify(Object.assign({}, line, { children: childrenOf(line.id) }));
    var cust = customer(), ctx = { drawingMaterial: S.main && S.main.parsed.meta.material };
    var rec = M.recommendMaterial(cust, line, ctx);
    line.gradeAlt = rec.alternatives || [];
    var shortDrawingGrade = /^[A-Z]\s*\d{1,3}$/i.test(String(line.drawingGrade || '').trim());
    var fullGradeRecommendation = [rec.grade].concat(rec.alternatives || []).map(function (g) { return P.findGrade(g); })
      .find(function (g) { return /\bIS\s*2062\b/i.test(g) && /\bE\s*\d{3}\b/i.test(g); });
    if (line.gradeSrc !== 'user' && line.gradeSrc !== 'sub' && line.gradeSrc !== 'excel') {
      if (line.kind === 'BOP' || line.kind === 'ASSY') { line.grade = line.drawingGrade || ''; line.gradeSrc = line.drawingGrade ? 'drawing' : ''; line.gradeWhy = ''; }
      else if (shortDrawingGrade && fullGradeRecommendation) {
        line.grade = fullGradeRecommendation; line.gradeSrc = 'suggested';
        line.gradeWhy = 'suggested: customer material history; drawing BOM says ' + line.drawingGrade + ' — verify';
      }
      else if (M.realGrade(line.drawingGrade)) { line.grade = line.drawingGrade; line.gradeSrc = 'drawing'; line.gradeWhy = 'from drawing BOM'; }
      else { line.grade = rec.grade || ''; line.gradeSrc = rec.grade ? 'suggested' : ''; line.gradeWhy = rec.grade ? 'suggested: ' + rec.source : 'no history yet'; }
    } else if (line.gradeSrc === 'sub') line.gradeWhy = 'from sub drawing'; else if (line.gradeSrc === 'excel') line.gradeWhy = 'from Excel';
    var rr = M.recommendRate(cust, line);
    line.rateHist = rr.history ? 'last quoted Rs ' + fmt(rr.history.rate) + ' on ' + rr.history.date + (rr.history.customer ? ' (' + rr.history.customer + ')' : '') : '';
    line.lpp = window.RFQ_LPP ? RFQ_LPP.match(line) : null;
    if (line.rateSrc !== 'user' && line.rateSrc !== 'excel') {
      var hasKids = childrenOf(line.id).length > 0;
      if (line.lpp && useLpp() && !(line.kind === 'ASSY' && hasKids)) {
        var veh = RM_KINDS.indexOf(line.kind) >= 0 ? vehicleRate() : 0;
        line.rate = Math.round((line.lpp.price + veh) * 100) / 100; line.rateSrc = 'suggested';
        line.rateWhy = 'last purchase Rs ' + fmt(line.lpp.price) + (veh ? ' + vehicle ' + fmt(veh) : '') + ' (' + line.lpp.how + ')' + (line.lpp.old ? ' · older than 6 months, check' : '') + (rr.rate != null ? ' · master Rs ' + fmt(rr.rate) : '');
        return;
      }
      if (line.kind === 'ASSY' && hasKids) { line.rate = null; line.rateSrc = ''; line.rateWhy = 'sum of child parts'; }
      else { line.rate = rr.rate; line.rateSrc = rr.rate != null ? 'suggested' : ''; line.rateWhy = rr.rate != null ? rr.source + (rr.why ? ' · ' + rr.why : '') + (rr.weak ? ' · weak match, check' : '') : (line.kind === 'BOP' ? 'not in BOP master: enter rate' : line.kind === 'ASSY' ? 'upload sub-assembly drawing or enter price/pc' : 'no RM master match: enter rate'); }
    }
  }
  function useLpp() { try { return localStorage.getItem('rfq.useLpp') !== '0'; } catch (e) { return true; } }
  function vehicleRate() { var v = {}; (M.data().rm || []).forEach(function (r) { var n = num(r.vehicle); if (n != null) v[n] = (v[n] || 0) + 1; }); var k = Object.keys(v).sort(function (a, b) { return v[b] - v[a]; })[0]; return k != null ? +k : 1.5; }
  function suggestAll() {
    for (var i = S.lines.length - 1; i >= 0; i--) suggest(S.lines[i]);
    // If several like BOM items have the same full customer grade suggestion,
    // offer that value for other short C20-style tokens in the same material
    // category. Keep it labelled as a suggestion so the drawing value remains
    // visible to the reviewer and can be corrected when it is genuinely C20.
    var votes = {};
    S.lines.forEach(function (line) {
      if (line.gradeSrc !== 'suggested' || !isBomPart(line) || RM_KINDS.indexOf(line.kind) < 0) return;
      var grade = P.findGrade(line.grade || '');
      if (!/\bIS\s*2062\b/i.test(grade) || !/\bE\s*\d{3}\b/i.test(grade)) return;
      var key = line.kind + '|' + norm(grade); if (!votes[key]) votes[key] = { grade: grade, count: 0, kind: line.kind }; votes[key].count++;
    });
    var consensus = Object.keys(votes).map(function (k) { return votes[k]; }).filter(function (v) { return v.count >= 2; });
    S.lines.forEach(function (line) {
      if (line.gradeSrc !== 'drawing' || !isBomPart(line) || !/^[A-Z]\s*\d{1,3}$/i.test(String(line.drawingGrade || '').trim())) return;
      var matching = consensus.filter(function (v) { return v.kind === line.kind; });
      if (matching.length !== 1) return;
      line.grade = matching[0].grade; line.gradeSrc = 'suggested';
      line.gradeWhy = 'suggested: same grade recommended for ' + matching[0].count + ' similar BOM items; drawing BOM says ' + line.drawingGrade + ' — verify';
    });
  }

  /* ---------------- costing ---------------- */
  function params() { return { ca: baseVal('R_CA'), scrapRate: baseVal('R_SCRAP'), scrapRecovery: baseVal('R_SCRAPREC') }; }
  function compute() {
    var p = params(), res = {}, ext = {};
    S.lines.forEach(function (l) { var parent = l.parentId && ext[l.parentId]; ext[l.id] = (num(l.qty) || 0) * (parent == null ? 1 : parent); });
    for (var i = S.lines.length - 1; i >= 0; i--) {
      var l = S.lines[i], kids = childrenOf(l.id), c;
      if (kids.length) {
        var sum = 0, wt = 0, missing = 0;
        kids.forEach(function (k) { var r = res[k.id]; if (r.unit == null) missing++; else sum += r.unit * (num(k.qty) || 0); if (r.wt != null) wt += r.wt * (num(k.qty) || 0); });
        c = { unit: sum, wt: wt, wtSrc: 'sum of children', missing: missing, rmWt: null };
      } else {
        c = M.cost(l, p);
        if (l.kind === 'ASSY' || (l.kind === 'OTHER' && c.unit == null && c.wt == null)) c.unit = l.rate == null || l.rate === '' ? null : num(l.rate);
      }
      c.ext = ext[l.id]; c.leaf = !kids.length; res[l.id] = c; l.unitCost = c.unit;
    }
    var t = { wt: 0, rm: 0, bop: 0, other: 0, missing: 0, leaves: 0, cutting: 0, welding: 0, grinding: 0, setting: 0, handling: 0, finishing: 0, shotBlast: 0 };
    S.lines.forEach(function (l) {
      var c = res[l.id]; if (!c.leaf) return; t.leaves++;
      var extQty = Number(c.ext) || 0, rmWt = c.rmWt == null ? NaN : Number(c.rmWt), drawingWt = c.wt == null ? NaN : Number(c.wt);
      var cutMm = Number(l.cutLengthMm), weldMm = Number(l.weldLengthMm), thk = Number(l.thk);
      c.process = {
        cutting: Number.isFinite(cutMm) && cutMm > 0 && Number.isFinite(thk) && thk > 0 ? (cutMm / 1000) * thk * (Number(baseVal('R_CUT')) || 0) * extQty : null,
        welding: Number.isFinite(weldMm) && weldMm > 0 ? (weldMm / 1000) * (Number(baseVal('R_WELD')) || 0) * extQty : null,
        grinding: Number.isFinite(rmWt) ? rmWt * extQty * (Number(baseVal('G_GRIND')) || 0) : null,
        setting: Number.isFinite(drawingWt) ? drawingWt * extQty * (Number(baseVal('G_SET')) || 0) : null,
        handling: Number.isFinite(rmWt) ? rmWt * extQty * (Number(baseVal('G_HANDLE')) || 0) : null,
        finishing: Number.isFinite(drawingWt) ? drawingWt * extQty * (Number(baseVal('G_FINISH')) || 0) : null,
        shotBlast: Number.isFinite(drawingWt) ? drawingWt * extQty * (Number(baseVal('R_BLAST')) || 0) : null
      };
      t.cutting += c.process.cutting || 0; t.welding += c.process.welding || 0;
      t.grinding += c.process.grinding || 0; t.setting += c.process.setting || 0; t.handling += c.process.handling || 0; t.finishing += c.process.finishing || 0; t.shotBlast += c.process.shotBlast || 0;
      if (c.wt != null && l.kind !== 'BOP') t.wt += c.wt * extQty;
      if (c.unit == null) { t.missing++; return; }
      var amt = c.unit * extQty; if (l.kind === 'BOP') t.bop += amt; else if (l.kind === 'ASSY') t.other += amt; else t.rm += amt;
    });
    var conv = num($('#rfqConv').value) || 0, mk = ['K_INV', 'K_CREDIT', 'K_OH', 'K_PROFIT', 'K_PF'].reduce(function (a, k) { var n = baseVal(k); return a + (isFinite(n) ? n : 0); }, 0);
    // Base Price Master defines G_INSP as a flat Rs/set value; do not invent
    // weight bands that are not present in the approved master.
    t.conv = conv * t.wt; t.inspection = t.leaves ? Number(baseVal('G_INSP')) : 0;
    t.paint = (t.leaves ? (Number(baseVal('A_PAINT')) || 0) * (Number(baseVal('R_PAINT')) || 0) : 0);
    t.process = t.cutting + t.welding + t.grinding + t.setting + t.handling + t.finishing + t.shotBlast + t.paint + t.inspection;
    t.material = t.rm + t.bop + t.other; t.cost = t.material + t.conv + t.process; t.markupPct = mk; t.markup = t.cost * mk; t.price = Math.round(t.cost + t.markup);
    t.lot = Math.max(1, num($('#rfqLot').value) || 1); t.lotTotal = t.price * t.lot; var fx = baseVal('FX_USD'); t.usd = isFinite(fx) && fx ? t.price / fx : null;
    return { rows: res, totals: t };
  }

  /* ---------------- rendering ---------------- */
  function gradeList() { var g = new Set(); M.data().rm.forEach(function (r) { if (r.grade) g.add(r.grade); }); M.data().usage.forEach(function (u) { if (M.realGrade(u.grade)) g.add(u.grade); }); M.data().customers.forEach(function (c) { if (c.defaultGrade) g.add(c.defaultGrade); }); S.lines.forEach(function (l) { if (M.realGrade(l.grade)) g.add(l.grade); }); return Array.from(g).sort(); }
  function render() {
    var C = compute(), q = $('#rfqSearch').value.toLowerCase(), kf = $('#rfqKindFilter').value;
    var dl = document.getElementById('rfqGrades'); if (!dl) { dl = document.createElement('datalist'); dl.id = 'rfqGrades'; document.body.appendChild(dl); }
    dl.innerHTML = gradeList().map(function (g) { return '<option value="' + esc(g) + '">'; }).join('');
    var t = C.totals, counts = {}; S.lines.forEach(function (l) { counts[l.kind] = (counts[l.kind] || 0) + 1; });
    $('#rfqTiles').innerHTML = [['Lines', S.lines.length], ['Raw material lines', RM_KINDS.reduce(function (a, k) { return a + (counts[k] || 0); }, 0)], ['BOP lines', counts.BOP || 0], ['Sub-assemblies', counts.ASSY || 0], ['Updated from sub drg / Excel', S.lines.filter(function (l) { return l.updated && l.updated.length; }).length], ['Need input', t.missing]].map(function (x) { return '<div class="tile"><div class="k">' + x[0] + '</div><div class="v">' + x[1] + '</div></div>'; }).join('');
    var rows = S.lines.filter(function (l) { return (!kf || l.kind === kf) && (!q || (l.partNo + ' ' + l.desc + ' ' + l.grade).toLowerCase().indexOf(q) >= 0); });
    var cell = function (l, f, val, cls, extra) { var u = (l.updated || []).indexOf(f) >= 0 ? ' upd' : ''; return '<input class="in ' + (cls || '') + u + '" data-f="' + f + '" data-id="' + l.id + '" value="' + esc(val == null ? '' : val) + '"' + (extra || '') + '>'; };
    var operationFields = function (l) { var candidates=(l.operationCandidates||[]).map(function(x){return Number(x.value).toLocaleString('en-IN')+' mm';}).join(', '), findings=(l.operationFindings||[]).map(function(x){return x.process+': '+x.evidence+(x.page?' (p.'+x.page+')':'');}).join(' · '); return '<div class="operation-fields">' + OP_LENGTHS.map(function (f) { var src = l.operationSources && l.operationSources[f[0]] || ''; return '<label title="' + esc(src || 'No explicitly labelled process length extracted') + '">' + f[1] + cell(l, f[0], l[f[0]], 'num op-length', ' type="number" min="0" step="0.1"') + '</label>'; }).join('') + (findings ? '<small class="operation-candidates">Detected process notes (review): ' + esc(findings) + '</small>' : '') + (candidates ? '<small class="operation-candidates">Other detected dimensions (verify before assigning): ' + esc(candidates) + '</small>' : '') + (l.operationWarnings && l.operationWarnings.length ? '<small class="operation-warning">' + esc(l.operationWarnings.join(' ')) + '</small>' : '') + '</div>'; };
    var html = rows.length ? '<table class="parts-table"><thead><tr><th>Item</th><th>Part no</th><th>Description</th><th>Kind</th><th>Material</th><th class="n">THK</th><th class="n">L / A</th><th class="n">B</th><th class="n">Length</th><th class="n">Qty / assy</th><th class="n">Qty / set</th><th class="n">Wt / pc kg</th><th class="n">Rate</th><th class="n">Cost / pc</th><th class="n">Amount / set</th><th></th></tr></thead><tbody>' + rows.map(function (l) {
      var c = C.rows[l.id], kids = !c.leaf, isRm = RM_KINDS.indexOf(l.kind) >= 0, needRate = c.leaf && c.unit == null;
      var srcChip = l.src === 'main' ? 'Main' + (l.page ? ' p.' + l.page : '') : l.src === 'sub-bom' ? 'Sub BOM' : l.src === 'excel' ? 'Excel' : 'Manual';
      var gradeCls = l.gradeSrc === 'suggested' ? 'sug' : (isRm && !l.grade ? 'miss' : '');
      var rateCls = l.rateSrc === 'suggested' ? 'num sug' : 'num' + (needRate && !kids ? ' miss' : '');
      var wtPh = c.wt != null && (l.wt == null || l.wt === '') ? ' placeholder="' + fmt(c.wt, 3) + '"' : '';
      return '<tr class="' + (kids ? 'assy' : '') + (l.level ? ' child' : '') + '">' +
        '<td class="tree">' + '<span class="lv" style="width:' + (l.level * 14) + 'px"></span>' + (l.level ? '↳ ' : '') + esc(l.sno) + '</td>' +
        '<td>' + cell(l, 'partNo', l.partNo, 'mono') + '</td>' +
        '<td>' + cell(l, 'desc', l.desc) + '<small><span class="chip src">' + esc(srcChip) + '</span>' + (l.subDrg ? ' <span class="chip ok">Sub drg: ' + esc(l.subDrg.drgNo || l.subDrg.name) + (l.subDrg.rev ? ' r' + esc(l.subDrg.rev) : '') + '</span>' : '') + '</small>' + operationFields(l) + '</td>' +
        '<td><span class="chip">' + (isBomPart(l) ? 'BOM' : 'Bought-out') + '</span></td>' +
        '<td>' + (l.kind === 'BOP' || kids ? '<small>' + (l.kind === 'BOP' ? 'bought-out' : 'see child parts') + '</small>' : cell(l, 'grade', l.grade, gradeCls, ' list="rfqGrades"') + '<small class="' + (l.gradeSrc === 'suggested' ? 'why' : '') + '">' + esc(l.gradeWhy || '') + (l.gradeAlt && l.gradeAlt.length && l.gradeSrc === 'suggested' ? ' · also: ' + esc(l.gradeAlt.join(', ')) : '') + '</small>') + '</td>' +
        '<td>' + (isRm ? cell(l, 'thk', l.thk, 'num') : '') + '</td><td>' + (isRm ? cell(l, 'l', l.l, 'num') : '') + '</td><td>' + (isRm ? cell(l, 'b', l.b, 'num') : '') + '</td><td>' + (isRm && l.kind !== 'PLATE' ? cell(l, 'tubeLg', l.tubeLg, 'num') : '') + '</td>' +
        '<td>' + cell(l, 'qty', l.qty, 'num') + '</td><td class="calc n">' + fmt(c.ext, 0) + '</td>' +
        '<td>' + (kids ? '<span class="calc">' + fmt(c.wt, 3) + '</span>' : cell(l, 'wt', l.wt, 'num' + (isRm && c.wt == null ? ' miss' : ''), wtPh) + '<small>' + esc(l.wt != null && l.wt !== '' ? l.wtSrc : c.wtSrc) + '</small>') + '</td>' +
        '<td>' + (kids ? '<small>' + esc(l.rateWhy || '') + '</small>' : cell(l, 'rate', l.rate == null ? '' : Math.round(l.rate * 100) / 100, rateCls) + '<small class="' + (l.rateSrc === 'suggested' ? 'why' : '') + '">' + (l.kind === 'BOP' || l.kind === 'ASSY' ? 'Rs/pc · ' : 'Rs/kg · ') + esc(l.rateWhy || '') + (l.rateHist ? ' · ' + esc(l.rateHist) : '') + '</small>') + '</td>' +
        '<td class="calc n">' + fmt(c.unit) + (c.missing ? '<small>' + c.missing + ' child missing</small>' : '') + '</td><td class="calc n net">' + (c.unit == null ? '' : fmt(c.unit * c.ext)) + '</td>' +
        '<td><button class="x" data-del="' + l.id + '" title="Delete line" aria-label="Delete line">×</button>' + (kids || l.kind === 'ASSY' ? '<button class="btn ghost sm" data-addchild="' + l.id + '" type="button">+ child</button>' : '') + '</td></tr>';
    }).join('') + '</tbody></table>' : '<div class="empty">' + (S.lines.length ? 'No lines match the filter.' : 'Upload the main drawing, or load a BOM from Excel, or add lines manually.') + '</div>';
    $('#rfqTable').innerHTML = html;
    var tile = function (k, v, main) { return '<div class="tile' + (main ? ' main' : '') + '"><div class="k">' + k + '</div><div class="v">' + v + '</div></div>'; };
    var leafParts = S.lines.filter(function (l) { return !childrenOf(l.id).length && (String(l.partNo || '').trim() || String(l.desc || '').trim()); });
    var purchasedParts = leafParts.filter(function (l) { return !isBomPart(l); });
    $('#rfqSummary').innerHTML = tile('BOM items', leafParts.length - purchasedParts.length) + tile('Bought-out items', purchasedParts.length) + tile('Total leaf parts', leafParts.length);
    $('#rfqStatus').textContent = 'HT/PLT-coded parts and descriptions beginning with BEND PLT, BENT PLT, PLT or PLATE are grouped as BOM; other coded parts are grouped as bought-outs. The parts workbook contains quantities only; quotation pricing is currently disabled.';
    $('#rfqExport').disabled = !leafParts.length;
    bindTable();
    document.dispatchEvent(new CustomEvent('rfq-rendered'));
  }
  var pending = false;
  function later() { if (pending) return; pending = true; setTimeout(function () { pending = false; render(); renderSubs(); }, 0); }
  function bindTable() {
    $$('#rfqTable [data-f]').forEach(function (el) {
      el.onchange = function () {
        var l = byId(el.dataset.id), f = el.dataset.f, v = el.value.trim();
        if (['thk', 'l', 'b', 'tubeLg', 'qty', 'wt', 'rate', 'cutLengthMm', 'bendLengthMm', 'weldLengthMm', 'machiningLengthMm'].indexOf(f) >= 0) v = v === '' ? null : num(v);
        l[f] = v;
        if (f === 'desc') l.descSrc = v ? 'user' : '';
        if (['cutLengthMm', 'bendLengthMm', 'weldLengthMm', 'machiningLengthMm'].indexOf(f) >= 0) { l.operationSources = l.operationSources || {}; l.operationSources[f] = v == null ? '' : 'manual'; }
        if (f === 'grade') { l.gradeSrc = v ? 'user' : ''; l.gradeWhy = v ? 'entered' : ''; if (l.rateSrc === 'suggested') l.rateSrc = ''; }
        if (f === 'rate') { l.rateSrc = v == null ? '' : 'user'; l.rateWhy = v == null ? '' : 'entered'; }
        if (f === 'wt') l.wtSrc = v == null ? '' : 'user';
        if (f === 'kind') { l.kindLocked = true; l.kindSrc = 'user'; if (RM_KINDS.indexOf(v) >= 0 && v !== 'OTHER') l.type = v === 'BAR' ? 'SECTION' : v; if (l.rateSrc === 'suggested') l.rateSrc = ''; if (l.gradeSrc === 'suggested') l.gradeSrc = ''; }
        if (f === 'desc' && !l.kindLocked) { var tl = P.toLine({ partNo: l.partNo, desc: v, qty: 1 }); l.type = tl.type; ['thk', 'l', 'b', 'tubeLg'].forEach(function (k) { if (l[k] == null && tl[k]) l[k] = tl[k]; }); if (l.rateSrc === 'suggested') l.rateSrc = ''; }
        if (f === 'thk' && l.rateSrc === 'suggested') l.rateSrc = '';
        suggest(l); var p = l.parentId && byId(l.parentId); if (p) suggest(p);
        later();
      };
    });
    $$('#rfqTable [data-del]').forEach(function (b) { b.onclick = function () { var l = byId(b.dataset.del); var n = descendants(l.id).length; if (n && !confirm('Delete this line and its ' + n + ' child line(s)?')) return; S.subs.forEach(function (s) { if (s.lineId === l.id) { s.lineId = null; s.status = 'unmatched'; s.why = 'line deleted'; s.manual = true; } }); removeLines([l]); suggestAll(); render(); renderSubs(); }; });
    $$('#rfqTable [data-addchild]').forEach(function (b) { b.onclick = function () { var p = byId(b.dataset.addchild); var c = newLine({ parentId: p.id, level: p.level + 1, sno: childrenOf(p.id).length + 1 }); insertAfterBranch(p, [c]); suggestAll(); render(); }; });
  }

  /* ---------------- quotation output ---------------- */
  function cleanRev(v) { var t = String(v == null ? '' : v).trim().replace(/^REV\.?\s*/i, ''); return /^[A-Z0-9]{1,4}$/i.test(t) ? t.toUpperCase() : ''; }
  function rfqMeta() { var m = S.main && S.main.parsed.meta || S.restored || {}; return { customer: customer(), rfqNo: $('#rfqNo').value.trim(), date: $('#rfqDate').value, drgNo: (S.bomL1 && S.bomL1.part) || m.drgNo || '', title: (S.bomL1 && S.bomL1.desc) || m.title || '', rev: cleanRev(m.rev), mainFile: S.main ? S.main.name : (S.restored && S.restored.mainFile) || '' }; }
  var HEAD = ['Level', 'Item', 'Part no', 'Description', 'Kind', 'Material', 'Material source', 'THK', 'L / A', 'B', 'Length', 'Qty / assy', 'Qty / set', 'Wt / pc (kg)', 'RM wt / pc (kg)', 'Rate', 'Rate source', 'Cost / pc', 'Amount / set', 'Priced in total', 'Drawing reference', 'Operation lengths (mm)'];
  function operationLengthSummary(l) { return OP_LENGTHS.filter(function (f) { return Number(l[f[0]]) > 0; }).map(function (f) { return f[1].replace(' mm','') + ': ' + Number(l[f[0]]).toLocaleString('en-IN') + (l.operationSources && l.operationSources[f[0]] ? ' [' + l.operationSources[f[0]] + ']' : ''); }).join(' · '); }
  function exportRows(C) {
    return S.lines.map(function (l) {
      var c = C.rows[l.id];
      var srcTxt = { drawing: 'drawing', sub: 'sub drawing', excel: 'Excel', user: 'entered', suggested: 'suggested' }[l.gradeSrc] || '';
      return [l.level, l.sno, l.partNo, l.desc, l.kind, l.kind === 'BOP' ? '' : l.grade, srcTxt + (l.gradeSrc === 'suggested' && l.gradeWhy ? ' (' + l.gradeWhy.replace(/^suggested: /, '') + ')' : ''), l.thk, l.l, l.b, l.tubeLg, num(l.qty), c.ext, c.wt == null ? null : Math.round(c.wt * 1000) / 1000, c.rmWt == null ? null : Math.round(c.rmWt * 1000) / 1000, l.rate == null ? null : num(l.rate), (l.rateSrc === 'user' ? 'entered' : l.rateSrc === 'excel' ? 'Excel' : '') + (l.rateWhy && l.rateSrc !== 'user' ? (l.rateSrc ? ' · ' : '') + l.rateWhy : ''), c.unit == null ? null : Math.round(c.unit * 100) / 100, null, c.leaf && c.unit != null ? 'Y' : 'N', [l.src === 'main' ? (S.main ? S.main.parsed.meta.drgNo || S.main.name : '') + (l.page ? ' p.' + l.page : '') : l.src === 'sub-bom' ? l.subOf : l.src === 'excel' ? 'Excel' : '', l.subDrg ? 'Sub drg ' + (l.subDrg.drgNo || l.subDrg.name) + (l.subDrg.rev ? ' rev ' + l.subDrg.rev : '') : ''].filter(Boolean).join(' · '), operationLengthSummary(l)];
    });
  }
  async function exportXlsx() {
    var C = compute(), t = C.totals, meta = rfqMeta(), wb = new ExcelJS.Workbook();
    var thin = { style: 'thin', color: { argb: 'FFAAAAAA' } }, box = { top: thin, left: thin, bottom: thin, right: thin };
    var sum = wb.addWorksheet('RFQ Summary'), bom = wb.addWorksheet('RFQ BOM', { views: [{ state: 'frozen', ySplit: 3, xSplit: 4 }] });
    // BOM sheet
    bom.mergeCells(1, 1, 1, HEAD.length); bom.getCell(1, 1).value = 'RFQ BOM WORKING | ' + (meta.customer || 'Customer') + ' | ' + (meta.rfqNo || 'RFQ') + ' | Main drawing ' + (meta.drgNo || meta.mainFile || '-') + (meta.rev ? ' rev ' + meta.rev : '');
    bom.getCell(1, 1).font = { bold: true, size: 13, color: { argb: 'FFFFFFFF' } }; bom.getCell(1, 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3864' } };
    bom.mergeCells(2, 1, 2, HEAD.length); bom.getCell(2, 1).value = 'Material and rates marked "suggested" were recommended from customer history and the RM / BOP masters; confirm before issue. Amount = cost per piece x quantity per set.'; bom.getCell(2, 1).font = { italic: true, size: 10 };
    HEAD.forEach(function (h, i) { var c = bom.getCell(3, i + 1); c.value = h; c.font = { bold: true }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9E1F2' } }; c.alignment = { wrapText: true, vertical: 'middle', horizontal: 'center' }; c.border = box; });
    bom.getRow(3).height = 32;
    var rows = exportRows(C), first = 4;
    rows.forEach(function (r, i) {
      var x = first + i, row = bom.getRow(x);
      r.forEach(function (v, j) { var c = row.getCell(j + 1); c.value = v === '' ? null : v; c.border = box; });
      var unit = r[17], ext = r[12]; row.getCell(19).value = unit == null ? null : { formula: 'R' + x + '*M' + x, result: unit * ext };
      row.getCell(4).alignment = { indent: Math.min(6, r[0] * 2) };
      [14, 15].forEach(function (j) { row.getCell(j).numFmt = '0.000'; }); [16, 18, 19].forEach(function (j) { row.getCell(j).numFmt = '#,##0.00'; });
      if (r[19] === 'N' && unit != null) row.font = { bold: true, color: { argb: 'FF555555' } };
      var line = S.lines[i]; if (line.rateSrc === 'suggested') row.getCell(16).font = { italic: true, color: { argb: 'FFD35A06' } }; if (line.gradeSrc === 'suggested') row.getCell(6).font = { italic: true, color: { argb: 'FFD35A06' } };
    });
    var last = first + rows.length - 1, tr = last + 2;
    var sumif = function (kind) { return rows.length ? 'SUMIFS(S' + first + ':S' + last + ',T' + first + ':T' + last + ',"Y",E' + first + ':E' + last + ',"' + kind + '")' : '0'; };
    [['Raw material (net of scrap)', 'SUM(' + ['PLATE', 'TUBE', 'SECTION', 'BAR', 'OTHER'].map(sumif).join(',') + ')', t.rm], ['Bought-out parts', sumif('BOP'), t.bop], ['Sub-assemblies priced per piece', sumif('ASSY'), t.other], ['Weight per set (kg)', rows.length ? 'SUMPRODUCT((T' + first + ':T' + last + '="Y")*(E' + first + ':E' + last + '<>"BOP"),N' + first + ':N' + last + ',M' + first + ':M' + last + ')' : '0', t.wt]].forEach(function (x, i) {
      bom.getCell(tr + i, 4).value = x[0]; bom.getCell(tr + i, 4).font = { bold: true };
      var c = bom.getCell(tr + i, 19); c.value = { formula: x[1], result: x[2] }; c.numFmt = '#,##0.00'; c.font = { bold: true }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFE0B2' } };
    });
    bom.columns.forEach(function (c, i) { c.width = [6, 6, 18, 36, 9, 16, 26, 7, 8, 8, 8, 8, 8, 10, 10, 9, 40, 11, 13, 8, 36, 42][i]; });
    // Summary sheet
    var lines_ = [['RFQ QUOTATION SUMMARY', ''], ['Customer', meta.customer], ['RFQ number', meta.rfqNo], ['RFQ date', meta.date], ['Main drawing', meta.drgNo + (meta.rev ? ' rev ' + meta.rev : '')], ['Title', meta.title], ['Lot quantity (sets)', t.lot], ['', ''],
      ['Raw material per set (net of scrap)', { formula: "'RFQ BOM'!S" + tr, result: t.rm }], ['Bought-out parts per set', { formula: "'RFQ BOM'!S" + (tr + 1), result: t.bop }], ['Sub-assemblies priced per piece', { formula: "'RFQ BOM'!S" + (tr + 2), result: t.other }], ['Weight per set (kg)', { formula: "'RFQ BOM'!S" + (tr + 3), result: t.wt }], ['Operation costs per set', t.process],
      ['Conversion rate (Rs/kg)', num($('#rfqConv').value) || 0], ['Conversion per set', { formula: 'B14*B12', result: t.conv }], ['Cost per set', { formula: 'B9+B10+B11+B13+B15', result: t.cost }], ['Mark-ups % (ICC, credit, OH, profit, packing)', t.markupPct], ['Mark-ups per set', { formula: 'B16*B17', result: t.markup }], ['PRICE PER SET (Rs)', { formula: 'ROUND(B16+B18,0)', result: t.price }], ['PRICE FOR LOT (Rs)', { formula: 'B19*B7', result: t.lotTotal }],
      ['', ''], ['Notes', 'Budgetary. Drawing-labelled cutting and welding are costed only when usable lengths are extracted or entered. Bending and machining lengths are shown for review but are not priced without an approved rate/time rule. Material suggestions require confirmation. GST extra.']];
    lines_.forEach(function (r, i) { var row = sum.getRow(i + 1); row.getCell(1).value = r[0]; row.getCell(2).value = r[1] === '' ? null : r[1]; row.getCell(1).font = { bold: i === 0 || /PRICE/.test(r[0]) }; });
    sum.getCell('A1').font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } }; sum.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3864' } }; sum.mergeCells('A1:B1');
    ['B9', 'B10', 'B11', 'B13', 'B15', 'B16', 'B18', 'B19', 'B20'].forEach(function (a) { sum.getCell(a).numFmt = '#,##0'; }); sum.getCell('B12').numFmt = '#,##0.00'; sum.getCell('B17').numFmt = '0.0%'; sum.getCell('B4').numFmt = 'yyyy-mm-dd';
    ['B19', 'B20'].forEach(function (a) { sum.getCell(a).font = { bold: true }; sum.getCell(a).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFA000' } }; });
    sum.getCell('B22').alignment = { wrapText: true, vertical: 'top' }; sum.getRow(22).height = 60;
    sum.columns = [{ width: 44 }, { width: 60 }];
    var name = 'RFQ quotation ' + (meta.customer || '') + ' ' + (meta.rfqNo || meta.drgNo || '');
    download(new Blob([await wb.xlsx.writeBuffer()], { type: XLSX_MIME }), name.replace(/[^A-Za-z0-9 ._-]/g, '').replace(/\s+/g, ' ').trim() + '.xlsx');
    $('#rfqStatus').textContent = 'Exported the RFQ quotation workbook (RFQ Summary + RFQ BOM).';
  }
  function printView() {
    var C = compute(), t = C.totals, meta = rfqMeta(), rows = exportRows(C);
    var cols = [0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13, 15, 17];
    var html = '<!doctype html><html><head><meta charset="utf-8"><title>RFQ quotation</title><style>@page{size:A4 landscape;margin:8mm}body{font:10px Calibri,Arial;margin:12px;color:#111}h1{background:#1f3864;color:#fff;padding:8px;font-size:15px;margin:0 0 8px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #999;padding:3px 5px}th{background:#d9e1f2}td.n{text-align:right}tr.assy td{background:#f1f1f1;font-weight:bold}.sum td{font-size:12px}.sug{color:#d35a06;font-style:italic}button{padding:8px 14px;background:#d35a06;color:#fff;border:0;margin:10px 0}@media print{button{display:none}}</style></head><body>' +
      '<h1>RFQ QUOTATION · ' + esc(meta.customer || '') + ' · ' + esc(meta.rfqNo || '') + '</h1><p>Main drawing <b>' + esc(meta.drgNo || meta.mainFile) + '</b> ' + esc(meta.rev ? 'rev ' + meta.rev : '') + ' · ' + esc(meta.title) + ' · Date ' + esc(meta.date || '') + ' · Lot ' + t.lot + ' set(s)</p>' +
      '<table><thead><tr>' + cols.map(function (i) { return '<th>' + esc(HEAD[i]) + '</th>'; }).join('') + '<th>Amount / set</th></tr></thead><tbody>' + rows.map(function (r, k) { var l = S.lines[k]; return '<tr class="' + (r[19] === 'N' && r[17] != null ? 'assy' : '') + '">' + cols.map(function (i) { var v = r[i], cls = (typeof v === 'number' ? 'n' : '') + ((i === 5 && l.gradeSrc === 'suggested') || (i === 15 && l.rateSrc === 'suggested') ? ' sug' : ''); return '<td class="' + cls + '">' + esc(typeof v === 'number' ? (i === 0 || i === 11 || i === 12 ? v : fmt(v, i === 13 ? 3 : 2)) : v == null ? '' : (i === 3 ? ' '.repeat(r[0] * 3) + v : v)) + '</td>'; }).join('') + '<td class="n">' + (r[17] == null ? '' : fmt(r[17] * r[12])) + '</td></tr>'; }).join('') + '</tbody></table>' +
      '<table class="sum" style="width:420px;margin-top:12px"><tr><td>Weight / set (kg)</td><td class="n">' + fmt(t.wt) + '</td></tr><tr><td>Raw material / set</td><td class="n">' + fmt(t.rm, 0) + '</td></tr><tr><td>Bought-out / set</td><td class="n">' + fmt(t.bop, 0) + '</td></tr>' + (t.other ? '<tr><td>Sub-assemblies / set</td><td class="n">' + fmt(t.other, 0) + '</td></tr>' : '') + '<tr><td>Conversion / set</td><td class="n">' + fmt(t.conv, 0) + '</td></tr><tr><td>Process costs / set</td><td class="n">' + fmt(t.process, 0) + '</td></tr><tr><td>Mark-ups (' + fmt(t.markupPct * 100, 1) + '%)</td><td class="n">' + fmt(t.markup, 0) + '</td></tr><tr><td><b>Price / set (Rs)</b></td><td class="n"><b>' + fmt(t.price, 0) + '</b></td></tr><tr><td><b>Lot total (Rs)</b></td><td class="n"><b>' + fmt(t.lotTotal, 0) + '</b></td></tr></table>' +
      '<p class="sug">Orange italic = system suggestion; confirm before issue.</p><button onclick="print()">Print / Save as PDF</button></body></html>';
    var w = window.open('', '_blank'); if (w) { w.document.write(html); w.document.close(); } else toast('Allow pop-ups to open the print view.');
  }
  function saveHistory(draft) {
    var name = customer();
    if (!name) { toast('Enter the customer name first.'); $('#rfqCustomer').focus(); return; }
    if (!S.lines.length) return;
    var meta0 = rfqMeta(), curNo = $('#rfqNo').value.trim(), nm = M.norm(name), dk = M.norm(meta0.drgNo || meta0.mainFile || '');
    var dups = dk ? M.data().rfqs.filter(function (r) { return r.rfqNo !== curNo && M.norm(r.customer) === nm && M.norm(r.mainDrg || '') === dk && cleanRev(r.rev) === cleanRev(meta0.rev); }) : [];
    if (dups.length && !confirm('Possible duplicate: ' + dups.length + ' saved RFQ(s) already exist for ' + name + ' · drawing ' + (meta0.drgNo || meta0.mainFile) + (meta0.rev ? ' rev ' + meta0.rev : '') + ' (' + dups.slice(0, 4).map(function (r) { return r.rfqNo + ' Rs ' + Math.round(r.price || 0); }).join(', ') + (dups.length > 4 ? ' …' : '') + ').\n\nOpen the existing one from the dashboard to revise it, or press OK to save a new RFQ anyway.')) return;
    var wtFlags = S.lines.filter(function (l) { if (l.kind !== 'PLATE') return false; var bw = num(l.bomWt), L = num(l.l), B = num(l.b), T = num(l.thk); if (!bw || !L || !B || !T) return false; var calc = L * B * T * 7.85e-6; return Math.abs(bw - calc) / calc > 0.10; });
    var c = M.addCustomer(name); $('#rfqCustomer').value = c.name;
    var C = compute(), meta = rfqMeta(), t = C.totals, grades = {}, kinds = {};
    S.lines.forEach(function (l) { var r = C.rows[l.id]; if (!r.leaf) return; kinds[l.kind] = (kinds[l.kind] || 0) + 1; if (l.kind !== 'BOP' && l.kind !== 'ASSY' && r.wt != null) { var g = M.realGrade(l.grade) ? l.grade : 'Not set'; grades[g] = (grades[g] || 0) + r.wt * r.ext; } });
    var snapLines = S.lines.map(function (l) { var o = Object.assign({}, l); delete o.snap; return o; });
    var rec = M.learn({ customer: c.name, rfqNo: meta.rfqNo, mainDrg: meta.drgNo, total: t.price, record: { status: draft ? 'In costing' : 'Quoted', date: meta.date, dueDate: $('#rfqDue').value, owner: $('#rfqOwner').value.trim(), title: meta.title, rev: meta.rev, mainFile: meta.mainFile, lot: t.lot, weight: t.wt, rm: t.rm, bop: t.bop + t.other, conv: t.conv, markup: t.markup, markupPct: t.markupPct, price: t.price, lotTotal: t.lotTotal, missing: t.missing, quoteAmend: (S.quoteDetails && S.quoteDetails.amend) || '', grades: grades, kinds: kinds, subDrawings: S.subs.filter(function (x) { return x.status === 'matched'; }).length, snapshot: { lines: snapLines, conv: num($('#rfqConv').value) || 0, meta: meta, basePrice: S.basePriceSnapshot || captureBasePrice(), quotationDetails: S.quoteDetails } },
      lines: S.lines.filter(function (l) { return C.rows[l.id].leaf; }).map(function (l) { return { kind: l.kind, grade: l.grade, partNo: l.partNo, desc: l.desc, thk: l.thk, rate: l.rate, unitCost: C.rows[l.id].unit }; }) });
    $('#rfqNo').value = rec.rfqNo;
    fillCustomerList(); customerHint();
    toast('Saved ' + rec.rfqNo + ' to the RFQ register (' + rec.status + ') and ' + c.name + '\u2019s material and price history.' + (wtFlags.length ? ' Check: ' + wtFlags.length + ' plate(s) where the BOM weight differs from L x B x T by more than 10% (' + wtFlags.slice(0, 5).map(function (l) { return l.partNo || l.desc; }).join(', ') + ').' : ''));
    if (wtFlags.length) $('#rfqStatus').textContent = 'Weight check: ' + wtFlags.map(function (l) { var calc = num(l.l) * num(l.b) * num(l.thk) * 7.85e-6; return (l.partNo || l.desc) + ' BOM ' + num(l.bomWt) + ' kg vs ' + calc.toFixed(2) + ' kg'; }).join(' · ') + '. Confirm the BOM weights or the plate sizes.';
    document.dispatchEvent(new CustomEvent('rfq-saved'));
    return rec;
  }
  function restore(rec) {
    var snap = rec.snapshot; if (!snap) { toast('This RFQ was saved without its lines.'); return; }
    if (S.lines.length && !confirm('Open ' + rec.rfqNo + '? The lines on the RFQ screen will be replaced.')) return;
    S.main = null; S.subs = []; S.xl = null; S.xlChild = null; S.restored = snap.meta || {}; S.basePriceSnapshot = snap.basePrice || null; S.quoteDetails = snap.quotationDetails || null;
    S.lines = snap.lines.map(function (l) { return Object.assign({}, l); });
    S.basePriceSnapshot = null; applyLiveRates();
    $('#rfqCustomer').value = rec.customer; $('#rfqNo').value = rec.rfqNo; $('#rfqDate').value = rec.date || ''; $('#rfqDue').value = rec.dueDate || ''; $('#rfqOwner').value = rec.owner || ''; $('#rfqLot').value = rec.lot || 1; $('#rfqConv').value = snap.conv || 0;
    $('#rfqMainInfo').innerHTML = '<b>' + esc(S.restored.drgNo || rec.mainDrg || rec.rfqNo) + '</b>' + (S.restored.rev ? ' · Rev ' + esc(S.restored.rev) : '') + (S.restored.title ? ' · ' + esc(S.restored.title) : '') + '<br>Opened from the RFQ register (saved ' + esc(rec.savedDate || '') + '). Upload the drawings again only if they changed.';
    renderSubs(); customerHint(); suggestAll(); render(); showTab('rfqWorkflow');
  }

  /* ---------------- masters screen ---------------- */
  var MCOLS = {
    customers: [['name', 'Customer name', 22], ['code', 'Code', 8], ['aliases', 'Other names on drawings', 20], ['defaultGrade', 'Default material', 14], ['currency', 'Currency', 6], ['contact', 'Contact', 14], ['notes', 'Notes', 22]],
    rm: [['code', 'Code', 9], ['category', 'Type', 9, ['PLATE', 'SHEET', 'TUBE', 'SECTION', 'BAR', 'OTHER']], ['grade', 'Grade', 13], ['spec', 'Size / spec keywords', 18], ['thkMin', 'THK min', 5, 'n'], ['thkMax', 'THK max', 5, 'n'], ['rate', 'Basic Rs/kg', 6, 'n'], ['vehicle', 'Vehicle Rs/kg', 6, 'n'], ['supplier', 'Supplier', 12], ['date', 'Rate date', 9], ['desc', 'Description', 24]],
    bop: [['code', 'Code / part no', 11], ['desc', 'Description', 30], ['keywords', 'Match keywords', 16], ['make', 'Make', 10], ['unit', 'Unit', 5], ['rate', 'Rate Rs/unit', 7, 'n'], ['supplier', 'Supplier', 12], ['date', 'Rate date', 9]],
  };
  function mTable(table, el) {
    var cols = MCOLS[table], list = M.data()[table];
    $(el).innerHTML = list.length ? '<table><thead><tr>' + cols.map(function (c) { return '<th' + (c[3] === 'n' ? ' class="n"' : '') + '>' + esc(c[1]) + '</th>'; }).join('') + '<th></th></tr></thead><tbody>' + list.map(function (r, i) {
      return '<tr>' + cols.map(function (c) { var v = r[c[0]] == null ? '' : r[c[0]]; if (Array.isArray(c[3])) return '<td><select class="in" data-mt="' + table + '" data-rid="' + r.id + '" data-k="' + c[0] + '">' + c[3].map(function (o) { return '<option' + (o === v ? ' selected' : '') + '>' + o + '</option>'; }).join('') + '</select></td>'; return '<td><input class="in' + (c[3] === 'n' ? ' num' : '') + '" style="min-width:' + c[2] * 9 + 'px" data-mt="' + table + '" data-rid="' + r.id + '" data-k="' + c[0] + '" value="' + esc(v) + '"' + (c[0] === 'defaultGrade' || c[0] === 'grade' ? ' list="rfqGrades"' : '') + '>' + (c[0] === 'name' && r.source ? '' : '') + '</td>'; }).join('') + '<td><button class="x" data-mdel="' + table + '" data-rid="' + r.id + '" aria-label="Delete">×</button>' + (r.updatedBy ? '<small>' + esc(String(r.updatedBy).replace(/^.*\\/, '')) + '</small>' : '') + '</td></tr>';
    }).join('') + '</tbody></table>' : '<div class="empty">No records yet.</div>';
  }
  function renderMasters() {
    var d = M.data();
    $('#mCounts').innerHTML = [['Customers', d.customers.length], ['Raw materials', d.rm.length], ['BOP items', d.bop.length], ['Material usage records', d.usage.length], ['Price history records', d.prices.length], ['RFQs saved', d.rfqs.length]].map(function (x) { return '<div class="tile"><div class="k">' + x[0] + '</div><div class="v">' + x[1] + '</div></div>'; }).join('');
    mTable('customers', '#mCustomers'); mTable('rm', '#mRm'); mTable('bop', '#mBop');
    var agg = {}; d.usage.forEach(function (u) { var k = u.customer + '|' + u.kind + '|' + u.grade; if (!agg[k]) agg[k] = { customer: u.customer, kind: u.kind, grade: u.grade, n: 0, last: '' }; agg[k].n++; if (String(u.date) > agg[k].last) agg[k].last = String(u.date); });
    var a = Object.values(agg).sort(function (x, y) { return String(x.customer).localeCompare(String(y.customer)) || y.n - x.n; });
    $('#mUsage').innerHTML = a.length ? '<table><thead><tr><th>Customer</th><th>Part type</th><th>Material grade</th><th class="n">Times used</th><th>Last used</th></tr></thead><tbody>' + a.map(function (x) { return '<tr><td>' + esc(x.customer) + '</td><td>' + esc(x.kind) + '</td><td>' + esc(x.grade) + '</td><td class="n">' + x.n + '</td><td>' + esc(x.last) + '</td></tr>'; }).join('') + '</tbody></table>' : '<div class="empty">History builds up when you press “Save to customer history” on the RFQ screen.</div>';
    $$('#mastersPanel [data-mt]').forEach(function (el) { el.onchange = function () { var rec = M.data()[el.dataset.mt].find(function (x) { return x.id === el.dataset.rid; }), k = el.dataset.k; if (!rec) return; var v = el.value.trim(); rec[k] = ['rate', 'vehicle', 'thkMin', 'thkMax'].indexOf(k) >= 0 ? (v === '' ? null : num(v)) : (k === 'name' ? v.toUpperCase() : v); if (k === 'rate' || k === 'vehicle') { rec.date = M.today(); if (rec.source === 'Base price template') rec.source = 'Manual master override'; } M.save(); setTimeout(function () { fillCustomerList(); renderMasters(); refreshRfq(); }, 0); }; });
    $$('#mastersPanel [data-mdel]').forEach(function (b) { b.onclick = function () { var list = M.data()[b.dataset.mdel], idx = list.findIndex(function (x) { return x.id === b.dataset.rid; }), r = list[idx]; if (!r || !confirm('Delete ' + (r.name || r.code || r.desc || 'this record') + '?')) return; list.splice(idx, 1); M.save(); fillCustomerList(); renderMasters(); refreshRfq(); }; });
    renderBasePrice();
  }
  function basePriceCanEdit() { var u = M.me(); return !!u && (u.role === 'admin' || !!(u.permissions && u.permissions.base_price_master_edit)); }
  var bpDraft = {};
  function bpDisplay(r) { return r.unit === '%' ? (Number(r.rate) * 100).toLocaleString('en-IN', { maximumFractionDigits: 6 }) + '%' : Number(r.rate).toLocaleString('en-IN', { maximumFractionDigits: 8 }); }
  function renderBasePrice() {
    if (!window.BASE_PRICE || !$('#basePriceEditor')) return;
    var q = ($('#basePriceSearch').value || '').trim().toLowerCase(), category = $('#basePriceCategory').value, rows = BASE_PRICE.rows;
    var categories = Array.from(new Set(rows.map(function (r) { return r.category; })));
    var select = $('#basePriceCategory'), prev = select.value;
    select.innerHTML = '<option value="">All categories</option>' + categories.map(function (c) { return '<option value="' + esc(c) + '">' + esc(c) + '</option>'; }).join('');
    if (categories.indexOf(category || prev) >= 0) select.value = category || prev;
    category = select.value;
    $('#basePriceVersion').textContent = rows.length + ' parameters · Version ' + BASE_PRICE.version();
    var filtered = rows.filter(function (r) { return (!category || r.category === category) && (!q || (r.parameterName + ' ' + r.itemDescription + ' ' + r.remarks).toLowerCase().indexOf(q) >= 0); });
    var canEdit = basePriceCanEdit();
    $('#basePriceActions').hidden = !canEdit;
    var groups = categories.filter(function (c) { return !category || c === category; });
    $('#basePriceEditor').innerHTML = filtered.length ? groups.map(function (c) {
      var part = filtered.filter(function (r) { return r.category === c; }); if (!part.length) return '';
      return '<h3 class="sub-h">' + esc(c) + '</h3><table><thead><tr><th>No.</th><th>Item description</th><th>Parameter</th><th class="n">Rate / value</th><th>Unit</th><th>Remarks / source</th><th>Last updated by</th><th>Last updated</th><th>Action</th></tr></thead><tbody>' +
        part.map(function (r) { var value = Object.prototype.hasOwnProperty.call(bpDraft, r.parameterName) ? bpDraft[r.parameterName] : (r.unit === '%' ? (Number(r.rate) * 100) : r.rate);
          return '<tr><td class="n">' + esc(r.serialNumber) + '</td><td>' + esc(r.itemDescription) + '</td><td><code>' + esc(r.parameterName) + '</code></td><td class="n">' +
            (canEdit ? '<input class="in num bp-rate" data-bp-key="' + esc(r.parameterName) + '" type="number" min="0" step="any" value="' + esc(value) + '">' : esc(bpDisplay(r))) +
            '</td><td>' + esc(r.unit) + '</td><td>' + esc(r.remarks) + '</td><td>' + esc(r.updatedBy || 'System defaults') + '</td><td>' + esc(r.updatedAt ? new Date(r.updatedAt).toLocaleString() : '') + '</td><td>' +
            (canEdit ? '<button class="btn ghost sm" data-bp-history="' + esc(r.parameterName) + '" type="button">History</button>' : 'Read only') + '</td></tr>';
        }).join('') + '</tbody></table>';
    }).join('') : '<div class="empty">No Base Price parameters match this search.</div>';
    $$('#basePriceEditor .bp-rate').forEach(function (el) {
      var key = el.dataset.bpKey;
      el.oninput = function () {
        bpDraft[key] = el.value;
        $$('#basePriceEditor .bp-rate').forEach(function (x) { if (x.dataset.bpKey === key && x !== el) x.value = el.value; });
      };
      // Save to the server as soon as the value is committed (Tab / Enter / click away), so a refresh can never bring the old value back.
      el.onchange = async function () {
        var r = BASE_PRICE.rows.find(function (x) { return x.parameterName === key; });
        try {
          if (!r) return;
          var display = Number(el.value);
          if (el.value === '' || !Number.isFinite(display) || display < 0) throw Error('Enter a valid non-negative number for ' + key + '.');
          var raw = r.unit === '%' ? Number((display / 100).toFixed(8)) : display;
          if (raw === Number(r.rate)) { delete bpDraft[key]; return; }
          await BASE_PRICE.update([{ parameterName: key, rate: raw }], ($('#basePriceReason').value || '').trim() || 'Updated in Masters & Price List');
          delete bpDraft[key]; toast(key + ' saved. New quotations use this value.'); renderBasePrice(); refreshRfq();
        } catch (e) { delete bpDraft[key]; toast(e.message); renderBasePrice(); }
      };
    });
    $$('#basePriceEditor [data-bp-history]').forEach(function (b) { b.onclick = async function () {
      try {
        var list = await BASE_PRICE.history(b.dataset.bpHistory);
        $('#basePriceHistory').innerHTML = '<h3>Change history · ' + esc(b.dataset.bpHistory) + '</h3>' + (list.length ? '<div class="scroll"><table><thead><tr><th>Changed</th><th>By</th><th>Previous</th><th>New</th><th>Reason</th><th>Version</th></tr></thead><tbody>' + list.map(function (x) { return '<tr><td>' + esc(new Date(x.modifiedAt).toLocaleString()) + '</td><td>' + esc(x.modifiedBy) + '</td><td class="n">' + esc(x.previousValue) + '</td><td class="n">' + esc(x.newValue) + '</td><td>' + esc(x.reason) + '</td><td>' + esc(x.version) + '</td></tr>'; }).join('') + '</tbody></table></div>' : '<p class="note">No changes recorded.</p>');
      } catch (e) { toast(e.message); }
    }; });
  }
  $('#basePriceSearch').oninput = renderBasePrice; $('#basePriceCategory').onchange = renderBasePrice;
  $('#basePriceCancel').onclick = function () { bpDraft = {}; $('#basePriceReason').value = ''; renderBasePrice(); };
  $('#basePriceSave').onclick = async function () {
    try {
      var reason = $('#basePriceReason').value.trim(), updates = [];
      Object.keys(bpDraft).forEach(function (key) {
        var r = BASE_PRICE.rows.find(function (x) { return x.parameterName === key; });
        if (!r || bpDraft[key] === '') throw Error('Enter a value for ' + key + '.');
        var display = Number(bpDraft[key]); if (!Number.isFinite(display) || display < 0) throw Error('Enter a valid non-negative number for ' + key + '.');
        var raw = r.unit === '%' ? display / 100 : display;
        if (raw !== Number(r.rate)) updates.push({ parameterName: r.parameterName, rate: raw });
      });
      if (!updates.length) { toast('No Base Price changes to save.'); return; }
      if (reason.length < 3) reason = 'Updated in Masters & Price List';
      await BASE_PRICE.update(updates, reason); bpDraft = {}; $('#basePriceReason').value = '';
      toast('Base Price Master saved. New quotations will use these values.'); renderBasePrice(); refreshRfq();
    } catch (e) { toast(e.message); }
  };
  // The RM / BOP master rows that came from the Base Price Master always show its current values (also after a page refresh).
  document.addEventListener('base-price-loaded', function () { try { if (db0Ready()) M.syncFromBasePrice(BASE_PRICE); } catch (e) { /* ignore */ } if (!$('#mastersPanel').hidden) renderMasters(); });
  function db0Ready() { return !!(M.data() && M.data().rm); }
  function refreshRfq() { if (S.lines.length) { applyLiveRates(); render(); } customerHint(); }
  // Whenever the master is (re)loaded from the server (page refresh, save, export) rates on screen follow it.
  document.addEventListener('base-price-loaded', function () { if (S.lines.length) { applyLiveRates(); render(); } });
  document.addEventListener('lpp-changed', refreshRfq);
  (function () { var cb = document.getElementById('rfqUseLpp'); if (!cb) return; cb.checked = useLpp(); cb.onchange = function () { try { localStorage.setItem('rfq.useLpp', cb.checked ? '1' : '0'); } catch (e) { /* ignore */ } refreshRfq(); }; })();
  $$('[data-madd]').forEach(function (b) { b.onclick = function () { var t = b.dataset.madd, rec = t === 'customers' ? { id: M.uid(), name: 'NEW CUSTOMER', currency: 'INR', created: M.today() } : t === 'rm' ? { id: M.uid(), code: 'RM-' + (M.data().rm.length + 1), category: 'PLATE', rate: null, vehicle: 0, unit: 'Rs/kg', date: M.today() } : { id: M.uid(), code: 'BOP-' + (M.data().bop.length + 1), unit: 'pc', rate: null, date: M.today() }; M.data()[t].push(rec); M.save(); renderMasters(); }; });
  $('#mExport').onclick = async function () { download(new Blob([await M.exportXlsx(ExcelJS)], { type: XLSX_MIME }), 'rfq-masters-' + M.today() + '.xlsx'); };
  $('#mImport').onchange = async function (e) { var f = e.target.files[0]; e.target.value = ''; if (!f) return; try { var n = await M.importXlsx(ExcelJS, await f.arrayBuffer()); toast('Imported: ' + Object.keys(n).map(function (k) { return k + ' ' + n[k]; }).join(', ')); fillCustomerList(); renderMasters(); refreshRfq(); } catch (err) { toast('Import failed: ' + err.message); } };
  $('#mSeed').onclick = async function () { await BASE_PRICE.ready; M.seedFromTemplate(BASE_PRICE, true); toast('RM and BOP defaults refreshed from Base Price Master (manual master rates kept).'); renderMasters(); refreshRfq(); };
  $('#mClearHist').onclick = function () { if (!confirm('Clear all material usage and price history? Masters are kept.')) return; var d = M.data(); d.usage = []; d.prices = []; d.rfqs = []; M.save(); renderMasters(); refreshRfq(); };

  /* ---------------- wiring ---------------- */
  function fillCustomerList() { $('#rfqCustomerList').innerHTML = M.data().customers.map(function (c) { return '<option value="' + esc(c.name) + '">' + esc(c.code || '') + '</option>'; }).join(''); }
  function drop(zone, input, handler, multi) {
    ['dragenter', 'dragover'].forEach(function (n) { $(zone).addEventListener(n, function (e) { e.preventDefault(); $(zone).classList.add('over'); }); });
    ['dragleave', 'drop'].forEach(function (n) { $(zone).addEventListener(n, function (e) { e.preventDefault(); $(zone).classList.remove('over'); }); });
    $(zone).addEventListener('drop', function (e) { var f = e.dataTransfer.files; if (f.length) handler(multi ? f : f[0]); });
    $(input).addEventListener('change', function (e) { var f = e.target.files; if (f.length) handler(multi ? f : f[0]); e.target.value = ''; });
  }
  drop('#rfqMainDrop', '#rfqMainFile', loadMain, false);
  drop('#rfqSubDrop', '#rfqSubFiles', addSubs, true);
  drop('#rfqXlDrop', '#rfqXlFile', function (file) { loadExcel(file, 'main'); }, false);
  drop('#rfqChildXlDrop', '#rfqChildXlFile', function (file) { loadExcel(file, 'child'); }, false);
  $('#rfqXlTemplate').onclick = xlTemplate;
  $('#rfqCustomer').addEventListener('change', function () { var c = M.findCustomer(customer()); if (c) $('#rfqCustomer').value = c.name; customerHint(); refreshRfq(); });
  $('#rfqSearch').oninput = render; $('#rfqKindFilter').onchange = render;
  $('#rfqConv').oninput = render; $('#rfqLot').oninput = render;
  $('#rfqRecalc').onclick = function () { captureBasePrice(); applyLiveRates(); render(); toast('Latest Base Price Master rates applied. Manually entered values are kept.'); };
  $('#rfqAddLine').onclick = function () {
    $('#manualPartNo').value = ''; $('#manualPartDrawing').value = ''; $('#manualPartDesc').value = ''; $('#manualPartQty').value = '1'; $('#manualPartError').textContent = '';
    $('#manualPartDialog').showModal(); $('#manualPartNo').focus();
  };
  $('#manualPartCancel').onclick = function () { $('#manualPartDialog').close(); };
  $('#manualPartAdd').onclick = function () {
    var partNo = $('#manualPartNo').value.trim(), description = $('#manualPartDesc').value.trim(), drawingNo = $('#manualPartDrawing').value.trim(), quantity = Number($('#manualPartQty').value);
    if (!partNo) { $('#manualPartError').textContent = 'Enter a part number.'; $('#manualPartNo').focus(); return; }
    if (!Number.isFinite(quantity) || quantity <= 0) { $('#manualPartError').textContent = 'Enter a quantity greater than zero.'; $('#manualPartQty').focus(); return; }
    var inferred = P.toLine({ partNo: partNo, desc: description, qty: quantity });
    var line = newLine({ sno: '', partNo: partNo, desc: description, qty: quantity, type: inferred.type || 'OTHER', thk: inferred.thk || null, l: inferred.l || null, b: inferred.b || null, tubeLg: inferred.tubeLg || null, manualDrawingNo: drawingNo, src: 'manual' });
    S.lines.push(line); suggest(line); $('#rfqSearch').value = ''; $('#rfqKindFilter').value = ''; $('#manualPartDialog').close(); render(); renderSubs();
    var input = $$('#rfqTable [data-f="partNo"]').find(function (el) { return el.dataset.id === line.id; }); if (input) { input.focus(); input.select(); }
    toast('Part added to ' + (isBomPart(line) ? 'BOM.' : 'bought-outs.'));
  };
  var quoteFields = {
    customerName:'qdCustomer', address:'qdAddress', city:'qdCity', state:'qdState', pin:'qdPin', country:'qdCountry',
    contact:'qdContact', phone:'qdPhone', email:'qdEmail', gstin:'qdGstin', number:'qdNumber', date:'qdDate',
    validTill:'qdValidity', project:'qdProject', subject:'qdSubject', enquiry:'qdEnquiry', priceBasis:'qdBasis',
    currency:'qdCurrency', fixtureCharge:'qdFixture', payment:'qdPayment', delivery:'qdDelivery', finish:'qdFinish',
    material:'qdMaterial', exclusions:'qdExclusions', packing:'qdPacking', transport:'qdTransport', remarks:'qdRemarks'
  };
  function nextQuoteNumber() {
    var d = M.today().replace(/-/g, ''), records = M.data().rfqs;
    return 'RFQ-' + d + '-' + String(records.length + 1).padStart(3, '0');
  }
  function openQuoteDetails() {
    var meta = S.main && S.main.parsed.meta || S.restored || {};
    Object.keys(quoteFields).forEach(function (k) { $('#' + quoteFields[k]).value = ''; });
    $('#qdNumber').value = nextQuoteNumber(); $('#qdDate').value = M.today();
    $('#qdProject').value = meta.title || meta.drgNo || ''; $('#qdSubject').value = meta.title || '';
    $('#qdCurrency').value = 'INR'; $('#qdError').textContent = '';
    $('#qdCustomer').classList.remove('invalid'); $('#qdAddress').classList.remove('invalid'); $('#qdEmail').classList.remove('invalid');
    S.quoteDetails = null; $('#quoteDetailsDialog').showModal();
  }
  function collectQuoteDetails() {
    var d = {}; Object.keys(quoteFields).forEach(function (k) { d[k] = $('#' + quoteFields[k]).value.trim(); });
    if (d.fixtureCharge && (!Number.isFinite(Number(d.fixtureCharge)) || Number(d.fixtureCharge) < 0)) throw Error('Fixture charge must be a valid non-negative amount.');
    d.validityText = d.validTill;
    return d;
  }
  function applyQuoteDetails(d) {
    S.quoteDetails = d; $('#rfqCustomer').value = d.customerName; $('#rfqNo').value = d.number; $('#rfqDate').value = d.date;
    customerHint();
  }
  function quoteIssueMarkup(report) {
    if (report.ready) return '<p class="status ok">Quotation is ready using the existing RFQ calculation and saved Base Price Master values only. No extra reference-workbook rates or calculations are added.</p>';
    var other = report.errors.filter(function (x) {
      return x.indexOf('The selected output format expects additional pricing, rule or machine-limit keys') !== 0 && x.indexOf('The current RFQ workflow does not collect all required per-part manufacturing inputs:') !== 0;
    });
    var loaded = window.BASE_PRICE && BASE_PRICE.rows ? BASE_PRICE.rows.length : 0;
    var html = '<div class="quote-blocker"><b>Quotation cannot be generated yet</b><p><b>Base Price Master: ' + loaded + ' of 38 values loaded.</b> Matching values are used exactly as saved. You do not need to re-enter or change them. The block is for extra values/rules required by the selected output format that are not in that master.</p><p>No rates were copied from the reference workbook or guessed.</p>';
    if (other.length) html += '<ul>' + other.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>';
    if (report.missingParameters.length) html += '<details><summary>' + report.missingParameters.length + ' extra output keys are not defined in the Base Price Master</summary><p>These are not missing entries among the 38 source values. They are additional keys expected by the selected output format:</p><p class="mono">' + report.missingParameters.map(esc).join(', ') + '</p></details>';
    if (report.unresolvedDrivers.length) html += '<details><summary>' + report.unresolvedDrivers.length + ' manufacturing input groups are not collected by this workflow</summary><ul>' + report.unresolvedDrivers.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></details>';
    if (report.conflicts.length) html += '<details><summary>Reference workbook comparisons (not used for pricing)</summary><ul>' + report.conflicts.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></details>';
    return html + '</div>';
  }
  function showQuotePreview(requireMandatory) {
    try {
      var d = collectQuoteDetails();
      $('#qdCustomer').classList.toggle('invalid', !!requireMandatory && !d.customerName);
      $('#qdAddress').classList.toggle('invalid', !!requireMandatory && !d.address);
      if (requireMandatory && !d.customerName) { $('#qdCustomer').focus(); throw Error('Enter the customer / company name.'); }
      if (requireMandatory && !d.address) { $('#qdAddress').focus(); throw Error('Enter the customer address.'); }
      if (requireMandatory && !d.number) throw Error('Enter or generate a quotation number.');
      var currentNumber = norm($('#rfqNo').value), currentCustomer = norm(customer());
      var duplicate = M.data().rfqs.some(function (r) { return norm(r.rfqNo) === norm(d.number) && norm(r.customer) === norm(d.customerName); });
      var editingCurrent = currentNumber === norm(d.number) && currentCustomer === norm(d.customerName);
      if (requireMandatory && duplicate && !editingCurrent) throw Error('That quotation number already exists for this customer. Use a unique quotation number.');
      if (requireMandatory && !d.date) throw Error('Enter the quotation date.');
      if ($('#qdEmail').value && $('#qdEmail').validity.typeMismatch) { $('#qdEmail').classList.add('invalid'); $('#qdEmail').focus(); throw Error('Enter a valid email address or leave it blank.'); }
      $('#qdEmail').classList.remove('invalid');
      applyQuoteDetails(d);
      var C = compute(), t = C.totals, report = RFQ_QUOTE_OUTPUT.diagnose({ state:S, details:d, basePrice:BASE_PRICE, computed:C });
      var quoteMeta = S.main && S.main.parsed.meta || S.restored || {};
      var terms = [['Customer',d.customerName],['Address',[d.address,d.city,d.state,d.pin,d.country].filter(Boolean).join(', ')],['Contact',[d.contact,d.phone,d.email].filter(Boolean).join(' · ')],['Quotation',d.number],['Date',d.date],['Valid till',d.validTill],['Project',d.project],['Subject',d.subject],['Price basis',[d.currency,d.priceBasis].filter(Boolean).join(' / ')]];
      var rows = '<tr><td>'+esc(quoteMeta.drgNo || '')+'</td><td>'+esc(d.project || quoteMeta.title || 'Manufactured parts as per drawings')+'</td><td class=\"n\">'+esc(t.lot)+'</td><td class=\"n\">'+esc(t.wt == null ? '' : t.wt)+'</td></tr>';
      $('#quotePreviewBody').innerHTML = '<div class=\"scroll\"><table><tbody>'+terms.map(function (x) { return '<tr><th>'+esc(x[0])+'</th><td colspan=\"3\">'+esc(x[1] || '')+'</td></tr>'; }).join('')+'</tbody></table><table><thead><tr><th>Part number</th><th>Description</th><th>Qty</th><th>Wt/No (kg)</th></tr></thead><tbody>'+rows+'</tbody></table></div><p class=\"note\">Pricing uses the existing RFQ calculation and saved Base Price Master values. Additional operation costs that require uncollected measurements are not added.</p><p><b>Calculated price / set:</b> Rs '+esc(fmt(t.price,0))+' &nbsp; <b>Lot:</b> '+esc(t.lot)+' &nbsp; <b>Lot amount:</b> Rs '+esc(fmt(t.lotTotal,0))+'</p><p><b>One-time fixture charge:</b> '+(d.fixtureCharge ? 'Rs '+esc(fmt(Number(d.fixtureCharge),0)) : 'Not specified')+'</p><p class=\"note\">Payment: '+esc(d.payment)+' · Delivery: '+esc(d.delivery)+' · Finish: '+esc(d.finish)+' · Material: '+esc(d.material)+' · Exclusions: '+esc(d.exclusions)+'</p>';
      $('#quotePreviewIssues').innerHTML = quoteIssueMarkup(report);
      $('#qpDownload').disabled = !report.ready;
      $('#quoteDetailsDialog').close(); $('#quotePreviewDialog').showModal();
    } catch (e) { $('#qdError').textContent = e.message; }
  }
  // The quote preview mirrors the same consolidated assembly summary used by
  // both quotation sheets. Component detail remains on the assembly working sheet.
  function showQuotePreview(requireMandatory) {
    var d = collectQuoteDetails();
    $('#qdCustomer').classList.toggle('invalid', !!requireMandatory && !d.customerName);
    $('#qdAddress').classList.toggle('invalid', !!requireMandatory && !d.address);
    if (requireMandatory && !d.customerName) { $('#qdCustomer').focus(); $('#qdError').textContent = 'Enter the customer / company name.'; return; }
    if (requireMandatory && !d.address) { $('#qdAddress').focus(); $('#qdError').textContent = 'Enter the customer address.'; return; }
    if (requireMandatory && !d.number) { $('#qdNumber').focus(); $('#qdError').textContent = 'Enter the quotation number.'; return; }
    if (requireMandatory && !d.date) { $('#qdDate').focus(); $('#qdError').textContent = 'Enter the quotation date.'; return; }
    var emailInvalid = !!($('#qdEmail').value && $('#qdEmail').validity.typeMismatch);
    if (emailInvalid) { $('#qdEmail').classList.add('invalid'); if (requireMandatory) { $('#qdEmail').focus(); $('#qdError').textContent = 'Enter a valid email address or leave it blank.'; return; } }
    else $('#qdEmail').classList.remove('invalid');
    $('#qdError').textContent = ''; applyQuoteDetails(d);
    var orderQty = Math.max(1, Number($('#rfqLot').value) || 1), ca = BASE_PRICE.getValue('R_CA');
    var report = RFQ_QUOTE_OUTPUT.diagnose({ state:S, details:d, customerQty:orderQty, ca:ca }), a = report.summary;
    var customerLines = [['Customer',d.customerName],['Address',[d.address,d.city,d.state,d.pin,d.country].filter(Boolean).join(', ')],['Contact',[d.contact,d.phone,d.email].filter(Boolean).join(' · ')],['Quotation No.',d.number],['Date',d.date],['Project',d.project],['Subject',d.subject]];
    var needsDetails = !d.customerName || !d.address || !d.number || !d.date || emailInvalid;
    var assemblyTable = a ? '<h3 class="sub-h">Consolidated assembly</h3><div class="scroll"><table><thead><tr><th>Drawing No.</th><th>Description</th><th>Drawing Wt / No. (kg)</th><th>Working Wt / No. (kg)</th><th>Qty</th><th>Total Drawing Wt (kg)</th><th>Total Working Wt (kg)</th></tr></thead><tbody><tr><td>' + esc(a.drawingNo) + '</td><td>' + esc(a.partName) + '</td><td class="n">' + esc(a.drawingWeight == null ? '' : fmt(a.drawingWeight,2)) + '</td><td class="n">' + esc(a.workingWeight == null ? 'Incomplete' : fmt(a.workingWeight,2)) + '</td><td class="n">' + esc(a.customerQty) + '</td><td class="n">' + esc(a.totalOrderWeight == null ? '' : fmt(a.totalOrderWeight,2)) + '</td><td class="n">' + esc(a.totalWorkingWeight == null ? 'Incomplete' : fmt(a.totalWorkingWeight,2)) + '</td></tr></tbody></table></div><p><b>Cutting allowance:</b> ' + esc(Number.isFinite(ca) ? fmt(ca,2) + ' mm (Masters &amp; Price List, R_CA)' : 'Unavailable') + '</p>' + (a.missingRmWeight && a.missingRmWeight.length ? '<p class="note">Working weight is incomplete because RM dimensions could not be read for: ' + esc(a.missingRmWeight.join(', ')) + '. Review the component dimensions in the detailed BOM.</p>' : '') + '<p><b>Separate detailed lists:</b> ' + esc(a.componentCount) + ' BOM parts · ' + esc(a.boughtOutCount) + ' bought-outs</p><p class="note">Cost and price calculations are not included in this quotation yet.</p>' : '';
    var issues = report.errors || [];
    $('#quotePreviewBody').innerHTML = '<h3 class="sub-h">Customer details</h3><div class="scroll"><table><tbody>' + customerLines.map(function (x) { return '<tr><th>' + esc(x[0]) + '</th><td>' + esc(x[1] || '') + '</td></tr>'; }).join('') + '</tbody></table></div>' + assemblyTable;
    $('#quotePreviewIssues').textContent = issues.length ? issues.join(' ') : emailInvalid ? 'Enter a valid email address or leave the field blank.' : needsDetails ? 'Complete customer name, address, quotation number and date to enable the download.' : 'Review the consolidated assembly and download the workbook.';
    $('#qpDownload').disabled = !report.ready || needsDetails; $('#quoteDetailsDialog').close(); $('#quotePreviewDialog').showModal();
  }
  $('#rfqExport').onclick = openQuoteDetails;
  $('#qdCancel').onclick = function () { $('#quoteDetailsDialog').close(); };
  $('#qdPreview').onclick = function () { showQuotePreview(false); };
  $('#qdGenerate').onclick = function () { showQuotePreview(true); };
  $('#qdDraft').onclick = function () {
    try {
      var d = collectQuoteDetails(); if (!d.customerName) throw Error('Enter a customer name to save this draft.');
      applyQuoteDetails(d); var rec = saveHistory(true);
      if (rec) { $('#quoteDetailsDialog').close(); toast('Quotation details saved as draft ' + rec.rfqNo + '.'); }
    } catch (e) { $('#qdError').textContent = e.message; }
  };
  $('#qpEdit').onclick = function () { $('#quotePreviewDialog').close(); $('#quoteDetailsDialog').showModal(); };
  $('#qpRegenerate').onclick = function () { showQuotePreview(); };
  $('#qpDownload').onclick = async function () {
    try {
      // Fetch the latest Masters & Price List from the server so the workbook uses any value changed since the page was opened.
      await BASE_PRICE.reload(); captureBasePrice(); applyLiveRates(); render();
      var blob = await RFQ_QUOTE_OUTPUT.build({ state:S, details:Object.assign({}, S.quoteDetails, { generatedBy:(M.me()||{}).name||'' }), customerQty:Math.max(1, Number($('#rfqLot').value) || 1), ca:BASE_PRICE.getValue('R_CA') });
      var d = S.quoteDetails || {}, safe = String((d.customerName || 'Customer') + '_' + (d.number || 'Quotation')).replace(/[^A-Za-z0-9._-]+/g,'_').replace(/^_+|_+$/g,'');
      download(blob, 'Quotation_' + safe + '.xlsx'); $('#quotePreviewDialog').close();
    } catch (e) {
      $('#quotePreviewIssues').textContent = e.message;
      $('#qpDownload').disabled = true;
    }
  };
  // The legacy RFQ print view bypassed the customer details and the final pricing gate.
  // Route the action through the same review flow as quotation generation.
  $('#rfqPrint').onclick = openQuoteDetails;
  $('#rfqSave').onclick = function () { saveHistory(true); };
  $('#rfqDate').value = M.today();

  M.load();
  fillCustomerList();
  customerHint();
  function syncBadge(st) {
    var b = $('#syncBadge'); if (!b || !st) return;
    if (!st.shared) { b.className = 'sync ' + (st.error ? 'err' : 'local'); b.textContent = st.error ? 'Unable to verify sign-in' : 'Local · no sign-in'; b.title = st.error || 'Data is saved only in this browser. Start the shared service to share it.'; return; }
    var t = st.lastOk ? st.lastOk.toTimeString().slice(0, 5) : '';
    b.className = 'sync ' + (st.state === 'error' ? 'err' : st.state === 'saving' ? 'busy' : 'ok');
    b.textContent = (st.state === 'error' ? 'Signed in · data unavailable' : st.state === 'saving' ? 'Connecting…' : 'Online · shared');
    b.title = st.state === 'error' ? st.error : 'Shared data on the server · signed in as ' + (st.login || st.user) + (t ? ' · last synced ' + t : '');
  }
  document.addEventListener('rfq-sync', function (e) {
    syncBadge(e.detail);
    // The user role arrives asynchronously from /api/whoami. Re-render the pricing
    // controls after authentication so an admin does not remain stuck in read-only UI.
    if (!$('#mastersPanel').hidden && window.BASE_PRICE) renderBasePrice();
  });
  document.addEventListener('rfq-data-changed', function () {
    fillCustomerList();
    var busy = document.activeElement && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName) && document.activeElement.closest('#mastersPanel');
    if (!$('#mastersPanel').hidden && !busy) renderMasters();
    if (!$('#rfqDashboard').hidden && window.RFQ_DASH) RFQ_DASH.render();
  });
  M.connect().catch(function () { return M.status(); }).then(function (st) {
    syncBadge(st);
    if (st && st.shared && !$('#rfqOwner').value) $('#rfqOwner').value = st.user;
    customerHint();
    return BASE_PRICE.ready.then(function () { if (!S.basePriceSnapshot) captureBasePrice(); if (M.seedFromTemplate(BASE_PRICE)) fillCustomerList(); M.syncFromBasePrice(BASE_PRICE); if (!$('#mastersPanel').hidden) renderMasters(); render(); });
  }).catch(function (err) { render(); if (BASE_PRICE.rows.length !== 38) { $('#rfqStatus').textContent = 'Base Price Master could not be loaded: ' + err.message; $('#rfqExport').disabled = true; } });
  var start = (location.hash || '').slice(1);
  function reset() {
    if (S.lines.length && !confirm('Start a new RFQ? Unsaved lines on the RFQ screen will be cleared.')) return;
    S.main = null; S.subs = []; S.xl = null; S.xlChild = null; S.lines = []; S.restored = null; S.quoteDetails = null; S.basePriceSnapshot = captureBasePrice();
    ['#rfqCustomer', '#rfqNo', '#rfqDue', '#rfqOwner'].forEach(function (k) { $(k).value = ''; });
    $('#rfqDate').value = M.today(); $('#rfqLot').value = 1; $('#rfqConv').value = 0; if (M.currentUser()) $('#rfqOwner').value = M.currentUser();
    $('#rfqMainInfo').textContent = 'No main drawing loaded.'; $('#rfqXlInfo').textContent = 'No Excel loaded.';
    customerHint(); renderSubs(); render(); showTab('rfqWorkflow');
  }
  window.RFQ_APP = { state: S, render: render, compute: compute, restore: restore, reset: reset, showTab: showTab, save: saveHistory, toast: toast, meta: rfqMeta };
  showTab(['rfqDashboard', 'trackerPanel', 'rfqWorkflow', 'iisPanel', 'mastersPanel', 'usersPanel'].indexOf(start) >= 0 ? start : 'rfqDashboard');
})();
