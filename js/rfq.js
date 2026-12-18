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
  function baseVal(key) {
    var live = BASE_PRICE.getValue(key);
    if (Number.isFinite(live)) return live;
    if (S.basePriceSnapshot && Object.prototype.hasOwnProperty.call(S.basePriceSnapshot.values, key)) return Number(S.basePriceSnapshot.values[key]);
    return live;
  }
  M.setBasePriceProvider(baseVal);
  var toastTimer;
  function toast(msg) { var t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, 4200); }
  function download(blob, name) { var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 1500); }
  var XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

  function showTab(id) {
    $$('.tab').forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.tab === id)); });
    ['rfqDashboard', 'trackerPanel', 'rfqWorkflow', 'iisPanel', 'mastersPanel', 'usersPanel'].forEach(function (s) { var el = document.getElementById(s); if (el) el.hidden = s !== id; });
    if (id === 'mastersPanel') { renderMasters(); if (window.RFQ_LPP) RFQ_LPP.render(); }
    if (id === 'rfqDashboard' && window.RFQ_DASH) RFQ_DASH.render();
    if (id === 'usersPanel' && window.RFQ_UI) RFQ_UI.renderUsers();
    if (id === 'iisPanel' && window.RFQ_IIS) RFQ_IIS.render();
    if (id === 'trackerPanel' && window.RFQ_TRACKER) RFQ_TRACKER.render();
    if (id === 'rfqWorkflow' && typeof DRAWSET !== 'undefined' && DRAWSET) DRAWSET.refreshList();
    if (id === 'usersPanel' && window.RFQ_SPCFG) RFQ_SPCFG.render();
    if (location.hash !== '#' + id) history.replaceState(null, '', '#' + id);
  }
  $$('.tab').forEach(function (b) { b.addEventListener('click', function () { showTab(b.dataset.tab); }); });

  /* ---------------- PDF reading ---------------- */
  async function readPdf(file) {
    if (!window.pdfjsLib) throw Error('PDF reader did not load');
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
    var loading = pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }), pages = [], chars = 0;
    try {
      var pdf = await loading.promise;
      for (var p = 1; p <= pdf.numPages; p++) {
        var pg = await pdf.getPage(p), tc = await pg.getTextContent();
        pages.push(tc.items.map(function (it) { chars += (it.str || '').trim().length; return { str: it.str, x: it.transform[4], y: it.transform[5], w: it.width, h: Math.hypot(it.transform[2], it.transform[3]) || 7, v: Math.abs(it.transform[1]) > Math.abs(it.transform[0]) }; }));
        pg.cleanup();
      }
      var fingerprints = pdf.fingerprints || [];
      pages.documentId = fingerprints[1] || fingerprints[0] || '';
      pages.flatProfile = await DRAWING_EXTRACT.pdfFlatProfile(pdf, pages, pdfjsLib.OPS, function () {
        return P.detail(pages, file.name);
      }).catch(function () { return null; });
    } finally { await loading.destroy(); }
    if (chars < 20) throw Error('No text layer found; scanned drawing needs OCR or manual entry');
    return pages;
  }

  /* ---------------- line helpers ---------------- */
  function newLine(o) {
    return Object.assign({ id: M.uid(), parentId: null, level: 0, sno: '', partNo: '', desc: '', qty: 1, type: 'OTHER', kind: '', kindLocked: false, drawingGrade: '', grade: '', gradeSrc: '', gradeWhy: '', thk: null, l: null, b: null, tubeLg: null, wt: null, wtSrc: '', bomWt: null, rate: null, rateSrc: '', rateWhy: '', cutLengthMm: null, bendLengthMm: null, weldLengthMm: null, machiningLengthMm: null, operationSources: {}, src: 'manual', page: null, subDrg: null, updated: [], remarks: '', size: '' }, o || {});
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
  function fromRow(r, extra) {
    return newLine(Object.assign({ sno: r.sno == null ? '' : r.sno, partNo: r.partNo || '', desc: r.desc || '', qty: num(r.qty) || 1, type: r.type || 'OTHER', drawingGrade: r.grade || '', thk: r.thk || null, l: r.l || null, b: r.b || null, tubeLg: r.tubeLg || null, bomWt: r.bomWt == null ? null : num(r.bomWt), page: r.page || null, size: r.size || '', remarks: r.remarks || '' }, extra || {}));
  }
  var byId = function (id) { return S.lines.find(function (l) { return l.id === id; }); };
  var childrenOf = function (id) { return S.lines.filter(function (l) { return l.parentId === id; }); };
  function indexChildren(lines) {
    var byParent = new Map();
    lines.forEach(function (line) {
      if (!byParent.has(line.parentId)) byParent.set(line.parentId, []);
      byParent.get(line.parentId).push(line);
    });
    return byParent;
  }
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
  var SNAP = ['size', 'grade', 'gradeSrc', 'drawingGrade', 'wt', 'wtSrc', 'thk', 'l', 'b', 'tubeLg', 'dimensionSources', 'dimensionNote', 'kind', 'type', 'desc', 'updated', 'subDrg', 'cutLengthMm', 'plasmaProfile', 'plasmaNote', 'bendLengthMm', 'weldLengthMm', 'machiningLengthMm', 'operationSources', 'operationWarnings', 'operationCandidates', 'operationFindings'];
  function applyDetail(line, d, srcName, tag, childrenHandled) {
    line.snap = line.snap || {};
    if (!line.snap[tag]) { var s = {}; SNAP.forEach(function (k) { s[k] = Array.isArray(line[k]) ? line[k].slice() : line[k]; }); line.snap[tag] = s; }
    var upd = new Set(line.updated || []);
    line.subDrg = { name: srcName, drgNo: d.drgNo, rev: d.rev, title: d.title, tag: tag };
    if (d.material && line.gradeSrc !== 'user') { line.drawingGrade = d.material; line.grade = d.material; line.gradeSrc = 'sub'; upd.add('grade'); }
    if (d.weight != null && line.wtSrc !== 'user' && !d.assembly && M.classify(line) !== 'BOP') { line.wt = d.weight; line.wtSrc = 'sub drawing'; upd.add('wt'); }
    var sources = Object.assign({}, line.dimensionSources);
    ['thk', 'l', 'b'].forEach(function (field) {
      if (!d[field] || sources[field] === 'manual' || sources[field] === 'Excel BOM') return;
      var evidence = field === 'thk' ? d.stock : d.dimNote;
      line[field] = d[field]; sources[field] = 'PDF · ' + srcName + (evidence ? ' · ' + evidence : ''); upd.add(field);
    });
    line.dimensionSources = sources;
    if (d.tubeLg) { line.tubeLg = d.tubeLg; upd.add('tubeLg'); }
    if (d.stock && d.type === 'TUBE' && !line.size) { line.size = String(d.stock).replace(/_.*$/, ''); upd.add('size'); }
    // "800MM CABLE RAIL": a length in the BOM description fills a missing one
    if (!line.l && !line.tubeLg && d.type === 'PLATE' && d.thk) { var dm = String(line.desc || '').toUpperCase().match(/^\s*(\d{2,4})\s*MM\b/); if (dm) { line.l = Number(dm[1]); upd.add('l'); } }
    applyOperationMeasurements(line, d.operations);
    if (d.operations && d.operations.cutProfile && (!line.plasmaProfile || line.plasmaProfile.sourceType === 'PDF')) {
      line.plasmaProfile = Object.assign({ source: srcName }, d.operations.cutProfile);
      delete line.plasmaNote;
    }
    if (d.type && d.type !== 'OTHER' && d.type !== 'ASSY') line.type = d.type;
    if (!line.desc && d.title) { line.desc = d.title; upd.add('desc'); }
    if (!childrenHandled && d.children && d.children.length) {
      removeLines(S.lines.filter(function (c) { return c.parentId === line.id && c.fromTag === tag; }));
      var kids = d.children.filter(function (r) { return !P.isSkeleton(r); }).map(function (r) { return fromRow(r, { parentId: line.id, level: line.level + 1, src: 'sub-bom', fromTag: tag, subOf: srcName }); });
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
  function subLineIds(sub) { return sub.lineIds || (sub.lineId ? [sub.lineId] : []); }
  function unlinkSub(sub) {
    subLineIds(sub).forEach(function (id) { revertDetail(byId(id), sub.id); });
    sub.lineIds = null; sub.lineId = null;
  }
  function refreshSubLinks(reason) {
    var ids = new Set(S.lines.map(function (line) { return line.id; }));
    S.subs.forEach(function (sub) {
      var prior = subLineIds(sub);
      if (!prior.length) return;
      var kept = prior.filter(function (id) { return ids.has(id); });
      sub.lineId = kept[0] || null;
      if (sub.lineIds) sub.lineIds = kept;
      if (!kept.length && sub.status === 'matched') { sub.status = 'unmatched'; sub.why = reason; sub.manual = true; }
    });
  }
  function matchSub(sub) {
    var m = P.matchLine(S.lines, { drgNo: sub.detail.drgNo, fileName: sub.name, title: sub.detail.title });
    if (!m || m.ambiguous) { sub.status = 'unmatched'; sub.why = m && m.ambiguous ? 'matches more than one line' : 'no line with this drawing / part number'; return false; }
    var line = S.lines[m.index];
    if (line.subDrg && line.subDrg.tag !== sub.id && line.subDrg.tag && line.subDrg.tag.indexOf('page') !== 0) { sub.status = 'unmatched'; sub.why = 'line already updated by ' + line.subDrg.name; return false; }
    applyDetail(line, sub.detail, sub.name, sub.id); sub.lineId = line.id; sub.status = 'matched'; sub.why = m.why; return true;
  }
  function* retryMatches() {
    var changed = true, guard = 0;
    while (changed && guard++ < 6) {
      changed = false;
      for (var s of S.subs) {
        if (s.status !== 'unmatched' || s.manual) continue;
        if (matchSub(s)) changed = true;
        yield;
      }
    }
  }
  function retryUnmatched() { for (var attempt of retryMatches()) { /* complete the retries synchronously */ } }

  /* ---------------- main drawing ---------------- */
  async function loadMain(file, opts) {
    opts = opts || {};
    if (!opts.noConfirm && S.lines.some(function (l) { return l.gradeSrc === 'user' || l.rateSrc === 'user'; }) && !confirm('Replace the main drawing? Lines and your manual edits will be rebuilt from the new drawing. Sub drawings and Excel are re-applied.')) return;
    $('#rfqMainInfo').innerHTML = '<span class="spin"></span>Reading ' + esc(file.name) + '…';
    try {
      await BASE_PRICE.ready.catch(function () {});
      if (!S.basePriceSnapshot) captureBasePrice();
      var isPdf = /\.pdf$/i.test(file.name), pages = [], parsed;
      if (isPdf) { pages = await readPdf(file); parsed = P.parse(pages, file.name); parsed.operations = DRAWING_EXTRACT.pdf(pages); }
      else parsed = await DRAWING_EXTRACT.readCad(file);
      S.main = { file: file, name: file.name, parsed: parsed, pages: pages.length || 1, format: parsed.format || 'PDF', ref: opts.ref || { file: file, name: file.name }, zipNote: opts.zipNote || '' }; S.restored = null; S.bomL1 = null; S.setMains = null;
      S.lines = (parsed.rows || []).map(function (r) { return fromRow(r, { src: 'main' }); });
      S.tablePage = S.bomPage = 0;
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
      S.subs.forEach(function (s) { if (s.detail) { s.status = 'pending'; s.lineId = null; s.lineIds = null; s.manual = false; } });
      S.subs.forEach(function (s) { if (s.detail) matchSub(s); });
      retryUnmatched();
      if (S.xl) applyExcel(true, S.xl, false);
      if (S.xlChild) applyExcel(true, S.xlChild, true);
      if (!opts.deferRender) applyDxfs();
      applyMainOperationMeasurements();
      var meta = parsed.meta;
      var rowCount = (parsed.rows || []).length, sourceSummary = parsed.operations && Object.keys(parsed.operations.values || {}).length ? ' · ' + Object.keys(parsed.operations.values).length + ' operation length(s) extracted' : '';
      var warnSummary = ''; // operation-length warnings are not shown in the drawing summary
      var reviewSummary = S.main.operationReview ? ' · Assembly-level operation lengths need assignment to the applicable parts: ' + OP_LENGTHS.filter(function (f) { return S.main.operationReview.values[f[0]]; }).map(function (f) { var m = S.main.operationReview.values[f[0]]; return f[1] + ' ' + Number(m.value).toLocaleString('en-IN') + ' mm'; }).join(', ') : '';
      var findingSummary = ''; // detected process notes are kept on the lines, not repeated in the drawing summary
      $('#rfqMainInfo').innerHTML = '<b>' + esc(meta.drgNo || file.name) + '</b>' + (meta.rev ? ' · Rev ' + esc(meta.rev) : '') + (meta.title ? ' · ' + esc(meta.title) : '') + '<br>' + rowCount + ' BOM lines (' + esc(parsed.format || S.main.format) + ')' + (isPdf ? ' · ' + pages.length + ' page' + (pages.length === 1 ? '' : 's') : '') + sourceSummary + warnSummary + reviewSummary + findingSummary + (meta.material ? ' · Material ' + esc(meta.material) : '') + (meta.weight ? ' · ' + fmt(meta.weight) + ' kg' : '') + (rowCount ? '' : '<br><span class="status err">No BOM table found. Load the BOM from Excel or add lines manually.</span>') + (S.main.zipNote ? '<br><small>' + esc(S.main.zipNote) + '</small>' : '') + fileActions('main');
      if (meta.customer) customerFromDrawing(meta.customer);
      if (!opts.deferRender) { suggestAll(); render(); renderSubs(); }
      return true;
    } catch (e) {
      $('#rfqMainInfo').innerHTML = '<span class="status err">' + esc(e.message || 'Could not read drawing file') + '</span>';
      return false;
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
  async function addSubs(files, refs) {
    var list = Array.prototype.slice.call(files).filter(function (f) { return /\.pdf$/i.test(f.name) || f.type === 'application/pdf'; });
    for (var i = 0; i < list.length; i++) {
      var f = list[i];
      if (S.subs.some(function (s) { return s.name === f.name && s.size === f.size; })) continue;
      var sub = { id: 'sub-' + M.uid(), file: f, name: f.name, size: f.size, status: 'reading', ref: (refs && refs[f.name]) || { file: f, name: f.name } };
      S.subs.push(sub);
      if (i === 0) renderSubs();
      try { var pages = await readPdf(f); sub.detail = P.detail(pages, f.name); sub.detail.operations = DRAWING_EXTRACT.pdf(pages); sub.pages = pages.length; matchSub(sub); }
      catch (e) { sub.status = 'failed'; sub.why = e.message || 'Could not read PDF'; }
      if (Date.now() - (addSubs.shown || 0) > 500 || i === list.length - 1) { addSubs.shown = Date.now(); renderSubs(); await new Promise(function (r) { setTimeout(r, 0); }); }
    }
    retryUnmatched(); suggestAll(); render(); renderSubs();
  }
  /* Keep one line picker open at a time, even when a page has many unmatched drawings. */
  var SUBS_PAGE = 100;
  S.subView = { page: 0, show: 'all', q: '', edit: null };
  function subFacts(s, line) {
    var d = s.detail || {};
    var dimensions = d.l && d.b && d.thk ? [d.l, d.b, d.thk].join(' × ') + ' mm' : (d.thk ? d.thk + ' mm thk' : '');
    return [d.drgNo, d.material, dimensions, d.tubeLg ? d.tubeLg + ' mm cut length' : '', d.weight != null && (!line || line.kind !== 'BOP') ? fmt(d.weight) + ' kg' : '', d.children && d.children.length ? d.children.length + ' child parts' : ''].filter(Boolean).join(' · ');
  }
  function renderSubs() {
    var V = S.subView, box = $('#rfqSubList'), dx = S.dxfs || [];
    var supporting = S.subs.filter(function (s) { return s.supporting; });
    var all = S.subs.filter(function (s) { return !s.supporting; });
    var cnt = { matched: 0, reference: 0, unmatched: 0, failed: 0, reading: 0, saved: 0, pending: 0 };
    all.forEach(function (s) { cnt[s.status] = (cnt[s.status] || 0) + 1; });
    var q = V.q.trim().toUpperCase();
    var list = (V.show === 'supporting' ? supporting : all).filter(function (s) {
      var okShow = V.show === 'all' || V.show === 'supporting' || s.status === V.show || (V.show === 'matched' && s.status === 'saved' && s.lineId) || (V.show === 'unmatched' && s.status === 'pending');
      return okShow && (!q || (s.name + ' ' + ((s.detail || {}).drgNo || '') + ' ' + ((s.detail || {}).title || '')).toUpperCase().indexOf(q) >= 0);
    });
    var pages = Math.max(1, Math.ceil(list.length / SUBS_PAGE)); if (V.page >= pages) V.page = pages - 1; if (V.page < 0) V.page = 0;
    var shown = list.slice(V.page * SUBS_PAGE, (V.page + 1) * SUBS_PAGE);
    var lineById = new Map(S.lines.map(function (l) { return [l.id, l]; }));
    var opts = function (sel) {
      return '<option value="">' + (sel ? 'Unlink' : 'Assign to line…') + '</option>' + S.lines.map(function (l) {
        return '<option value="' + l.id + '"' + (l.id === sel ? ' selected' : '') + '>' + esc(lineLabel(l)) + '</option>';
      }).join('');
    };
    var bar = '';
    if (all.length > 12 || dx.length || supporting.length) {
      bar = '<div class="subs-bar"><span class="note"><b>' + all.length + '</b> child PDF' + (all.length === 1 ? '' : 's') + ' · ' + cnt.matched + ' matched' + (cnt.reference ? ' · ' + cnt.reference + ' alternate copies' : '') + (cnt.unmatched + cnt.pending ? ' · <b>' + (cnt.unmatched + cnt.pending) + ' not matched</b>' : '') + (cnt.failed ? ' · ' + cnt.failed + ' failed' : '') + (cnt.saved ? ' · ' + cnt.saved + ' saved' : '') + (cnt.reading ? ' · ' + cnt.reading + ' reading' : '') + (dx.length ? ' · ' + dx.length + ' DXF' : '') + '</span>' +
        '<select data-subshow aria-label="Show"><option value="all">All child PDFs</option><option value="unmatched"' + (V.show === 'unmatched' ? ' selected' : '') + '>Not matched</option><option value="matched"' + (V.show === 'matched' ? ' selected' : '') + '>Matched</option><option value="failed"' + (V.show === 'failed' ? ' selected' : '') + '>Failed</option>' +
        (cnt.reference ? '<option value="reference"' + (V.show === 'reference' ? ' selected' : '') + '>Alternate copies</option>' : '') +
        (supporting.length ? '<option value="supporting"' + (V.show === 'supporting' ? ' selected' : '') + '>Main-folder references (' + supporting.length + ')</option>' : '') + '</select>' +
        '<input data-subq type="search" placeholder="Find part / file" value="' + esc(V.q) + '" aria-label="Find child drawing">' +
        (pages > 1 ? '<span class="subs-pg"><button type="button" class="btn ghost sm" data-subpg="-1"' + (V.page ? '' : ' disabled') + '>‹</button> ' + (V.page + 1) + ' / ' + pages + ' <button type="button" class="btn ghost sm" data-subpg="1"' + (V.page < pages - 1 ? '' : ' disabled') + '>›</button></span>' : '') + '</div>';
    }
    var rows = shown.map(function (s) {
      var line = lineById.get(s.lineId);
      var linked = subLineIds(s).filter(function (id) { return lineById.has(id); }).length;
      var info = s.status === 'reading' ? 'Reading…' : s.status === 'failed' ? 'Failed · ' + esc(s.why) : s.status === 'reference' ? esc(s.why) : linked > 1 ? 'Updated ' + linked + ' BOM lines' : line ? 'Updated line ' + esc(lineLabel(line)) + ' · ' + esc(s.why || '') : 'Not matched · ' + esc(s.why || '');
      var ctl = s.status === 'failed' || s.status === 'reading' ? '<span class="chip warn">' + esc(s.status) + '</span>' : s.status === 'saved' ? '' :
        V.edit === s.id ? '<select data-assign="' + s.id + '" aria-label="Assign drawing to BOM line">' + opts(s.lineId) + '</select>' : '<button type="button" class="btn ghost sm" data-subchange="' + s.id + '" title="Assign this drawing to a BOM line">' + (line ? 'Change' : 'Assign') + '</button>';
      return '<div class="bulk-row"><span><b>' + esc(s.name) + '</b>' + (s.ref && s.ref.rel && s.ref.rel !== s.name ? '<small>' + esc(s.ref.rel) + '</small>' : '') + '<small>' + esc(subFacts(s, line)) + '</small><small>' + info + '</small></span>' + ctl + fileActions('sub', s) + '</div>';
    }).join('');
    if ((all.length || supporting.length) && !list.length) rows = '<div class="bulk-row"><span class="note">No drawing matches this filter.</span></div>';
    var dxHtml = '';
    if (dx.length) {
      var merged = dx.filter(function (x) { return lineById.has(x.lineId); }).length;
      var dxfPage = S.dxfOpen ? pageRows(dx, S.dxfPage, 'DXF drawings') : null;
      if (dxfPage) S.dxfPage = dxfPage.page;
      dxHtml = '<details class="dxf-list"' + (S.dxfOpen ? ' open' : '') + '><summary><b>DXF files: ' + dx.length + '</b> · ' + merged + ' applied to BOM lines' + '</summary>' +
        (dxfPage ? dxfPage.controls + dxfPage.rows.map(function (x) {
          var line = lineById.get(x.lineId), ops = OP_LENGTHS.filter(function (f) { return x.ops && x.ops[f[0]]; }).map(function (f) { return f[1] + ' ' + Number(x.ops[f[0]]).toLocaleString('en-IN'); }).join(' · ');
          var dim = x.dimensions || {}, blank = dim.sizeSource ? 'Flat profile ' + dim.l + ' × ' + dim.b + ' mm' : '';
          var measures = [blank, dim.thk ? 'Thickness ' + dim.thk + ' mm' : '', ops, dim.note].filter(Boolean).join(' · ');
          return '<div class="bulk-row"><span><b>' + esc(x.name) + '</b>' + (x.rel && x.rel !== x.name ? '<small>' + esc(x.rel) + '</small>' : '') + '<small>' + esc(measures || (x.error ? 'Failed · ' + x.error : 'No verified measurements')) + '</small><small>' + (line ? 'Applied to line ' + esc(lineLabel(line)) : 'No measurements applied') + '</small></span>' +
            (x.set ? '<a class="btn ghost sm" href="api/drawset?op=file&id=' + encodeURIComponent(x.set) + '&n=' + x.n + '">Download</a>' : '') + '</div>';
        }).join('') : '') + '</details>';
    }
    var hadFocus = document.activeElement && document.activeElement.hasAttribute && document.activeElement.hasAttribute('data-subq');
    box.innerHTML = bar + rows + dxHtml;
    if (hadFocus) { var qi = box.querySelector('[data-subq]'); if (qi) { qi.focus(); qi.setSelectionRange(qi.value.length, qi.value.length); } }
  }
  (function wireSubList() {
    var box = $('#rfqSubList'), qt;
    box.addEventListener('change', function (e) {
      var t = e.target;
      if (t.hasAttribute('data-subshow')) { S.subView.show = t.value; S.subView.page = 0; renderSubs(); return; }
      if (!t.dataset || !t.dataset.assign) return;
      var sub = S.subs.find(function (s) { return s.id === t.dataset.assign; }); if (!sub) return;
      if (subLineIds(sub).length > 1 && !confirm('Replace this drawing’s existing BOM assignments with the selected line?')) { renderSubs(); return; }
      unlinkSub(sub);
      sub.manual = true; S.subView.edit = null;
      var line = byId(t.value);
      if (line) { applyDetail(line, sub.detail, sub.name, sub.id); sub.lineId = line.id; sub.status = 'matched'; sub.why = 'assigned manually'; }
      else { sub.status = 'unmatched'; sub.why = 'unlinked'; }
      refreshSubLinks('BOM line was removed');
      suggestAll(); render(); renderSubs();
    });
    box.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-subchange],[data-subpg],[data-bom-page]'); if (!b) return;
      if (b.hasAttribute('data-bom-page')) { S.dxfPage = Number(b.dataset.bomPage); renderSubs(); }
      else if (b.dataset.subchange) { S.subView.edit = b.dataset.subchange; renderSubs(); var sel = box.querySelector('[data-assign="' + b.dataset.subchange + '"]'); if (sel) sel.focus(); }
      else { S.subView.page += Number(b.dataset.subpg); renderSubs(); box.scrollTop = 0; }
    });
    box.addEventListener('input', function (e) { if (!e.target.hasAttribute('data-subq')) return; clearTimeout(qt); var v = e.target.value; qt = setTimeout(function () { S.subView.q = v; S.subView.page = 0; renderSubs(); }, 250); });
    box.addEventListener('toggle', function (e) { if (e.target.classList && e.target.classList.contains('dxf-list')) { var o = e.target.open; if (o !== !!S.dxfOpen) { S.dxfOpen = o; renderSubs(); } } }, true);
  })();

  /* ---------------- drawing files: view / remove, ZIP upload, stored uploads ---------------- */
  // Every uploaded drawing (PDF, or ZIP of PDFs) is fingerprinted (SHA-256). The file is kept on the server and its
  // BOM lines are kept in RFQ format (same shape as a saved RFQ snapshot) in the 'uploads' table, so uploading the
  // same file again offers Edit (open the saved data) or Proceed (read the file again).
  var BRANCHES = ['UNIT 1', 'UNIT 2', 'UNIT 2A', 'UNIT 3', 'UNIT 4', 'ADDITIVE MFG'];
  function nowIso() { return new Date().toISOString(); }
  function isPdfName(n) { return /\.pdf$/i.test(String(n || '')); }
  function baseName(n) { return String(n || '').replace(/\.[^.]+$/, ''); }
  function mainRef() { return (S.main && S.main.ref) || (S.restored && S.restored.fileRef) || null; }
  function refOut(r) { if (!r) return null; var o = { name: r.name || '', fid: r.fid || null, hash: r.hash || null, uploadId: r.uploadId || null }; if (r.set) { o.set = r.set; o.n = r.n; if (r.rel) o.rel = r.rel; } return o; }
  function renderSetMains() {
    if (!S.setMains || !S.setMains.length) return false;
    $('#rfqMainInfo').innerHTML = '<b>' + S.setMains.length + ' main drawings</b> <button type="button" class="btn ghost sm" data-fremove="main">Remove drawing set</button>' +
      S.setMains.map(function (m) {
        var ref = m.ref, url = 'api/drawset?op=file&id=' + encodeURIComponent(ref.set) + '&n=' + encodeURIComponent(ref.n) + '&view=1';
        return '<div class="bulk-row"><span><b>' + esc(m.partNo) + '</b><small>' + esc(ref.name) + ' · ' + (m.rows || 0) + ' BOM lines' + (m.error ? ' · ' + esc(m.error) : '') + '</small></span>' +
          (ref.hash ? '<a class="btn ghost sm" href="' + url + '" target="_blank" rel="noopener">View PDF</a>' : '') + '</div>';
      }).join('');
    return true;
  }
  function fileActions(kind, sub) {
    var ref = kind === 'main' ? mainRef() : sub && sub.ref, id = kind === 'main' ? 'main' : sub.id;
    var canView = !!(ref && (ref.file || ref.fid || ref.set) && isPdfName(ref.name));
    return '<span class="file-acts">' + (canView ? '<button type="button" class="btn ghost sm" data-fview="' + id + '" title="Open the drawing in a new tab">View</button>' : '') +
      '<button type="button" class="btn ghost sm" data-fremove="' + id + '" title="Remove this drawing from the RFQ">Remove</button></span>';
  }
  function viewFile(id) {
    var ref = id === 'main' ? mainRef() : (S.subs.find(function (x) { return x.id === id; }) || {}).ref;
    if (!ref) return;
    RFQ_FILES.view(ref).catch(function (e) { toast(e.message); });
  }
  function removeMain() {
    var name = (S.main && S.main.name) || (S.restored && (S.restored.mainFile || S.restored.drgNo)) || 'the main drawing';
    var top = S.lines.filter(function (l) { return l.src === 'main' && !l.parentId; }), n = top.length;
    if (!confirm('Remove ' + name + ' from this RFQ?\n\n' + (n ? 'Its ' + n + ' BOM line(s) and their child lines are removed. ' : '') + 'Child drawings stay in the list and are matched again when you load another main drawing. The stored copy on the server is kept.')) return;
    removeLines(top);
    S.main = null; S.restored = null; S.bomL1 = null; S.setMains = null;
    refreshSubLinks('main drawing removed');
    $('#rfqMainInfo').textContent = 'No main drawing loaded.';
    suggestAll(); render(); renderSubs(); snapshotUploads();
    toast('Removed ' + name + '.');
  }
  function removeSub(id) {
    var i = S.subs.findIndex(function (x) { return x.id === id; }); if (i < 0) return;
    var sub = S.subs[i], line = sub.lineId && byId(sub.lineId);
    if (!confirm('Remove ' + sub.name + ' from this RFQ?' + (line && sub.status !== 'saved' ? '\n\nThe values it filled in on line ' + lineLabel(line) + ' are put back to what they were before.' : ''))) return;
    if (sub.status !== 'saved') unlinkSub(sub);
    S.subs.splice(i, 1);
    refreshSubLinks('BOM line was removed');
    suggestAll(); render(); renderSubs(); snapshotUploads();
    toast('Removed ' + sub.name + '.');
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-fview],[data-fremove]'); if (!b || !b.closest('#rfqWorkflow')) return;
    if (b.dataset.fview) viewFile(b.dataset.fview);
    else if (b.dataset.fremove === 'main') removeMain(); else removeSub(b.dataset.fremove);
  });

  /* ---- stored uploads ---- */
  function uploads() { return M.data().uploads || (M.data().uploads = []); }
  function findUpload(hash) { return uploads().find(function (u) { return u.hash === hash; }) || null; }
  function uploadById(id) { return uploads().find(function (u) { return u.id === id; }) || null; }
  async function rememberUpload(file, hash, role, extra, noStore) {
    var rec = findUpload(hash), who = M.me() || {};
    if (!rec) { rec = { id: M.uid(), hash: hash, name: file.name, size: file.size, type: (/\.zip$/i.test(file.name) ? 'zip' : String(file.name.split('.').pop() || '').toLowerCase()), role: role, at: nowIso(), by: who.username || M.currentUser() || '', byName: who.name || who.username || M.currentUser() || '' }; uploads().push(rec); }
    Object.assign(rec, extra || {}); rec.lastUsed = nowIso(); rec.uses = (rec.uses || 0) + 1;
    if (!noStore && !rec.fid && RFQ_FILES.shared()) {
      try { rec.fid = await RFQ_FILES.store(file, 'drawing:' + hash.slice(0, 16)); }
      catch (e) { toast('The drawing data is saved, but the file copy could not be stored on the server: ' + e.message); }
    }
    // the shared data may have been refreshed while the file was being sent
    var cur = uploadById(rec.id); if (!cur) uploads().push(rec); else if (cur !== rec) Object.assign(cur, rec);
    M.save(); return uploadById(rec.id) || rec;
  }
  function lightDetail(d) { d = d || {}; return { drgNo: d.drgNo || '', title: d.title || '', rev: d.rev || '', material: d.material || '', weight: d.weight == null ? null : d.weight, thk: d.thk || null, l: d.l || null, b: d.b || null, tubeLg: d.tubeLg || null, type: d.type || '', stock: d.stock || '', dimNote: d.dimNote || '', children: [] }; }
  function fileSnapshot() {
    return { main: refOut(mainRef()), mains: S.setMains || [], subs: S.subs.filter(function (x) { return x.status !== 'reading'; }).map(function (x) { return { id: x.id, name: x.name, lineId: x.lineId || null, lineIds: x.lineIds || null, supporting: !!x.supporting, status: x.status, why: x.why || '', detail: lightDetail(x.detail), ref: refOut(x.ref) }; }), dxfs: (S.dxfs || []).map(function (x) { return { name: x.name, rel: x.rel || '', set: x.set || null, n: x.n, hash: x.hash, drgNo: x.drgNo, dimensions: x.dimensions, ops: x.ops || {}, lineId: x.lineId || null, error: x.error || '' }; }), uploadIds: (S.uploadIds || []).slice() };
  }
  /* RFQ-format copy of the current lines on every upload record of this RFQ */
  function snapshotUploads(rfq) {
    if (!S.uploadIds || !S.uploadIds.length) return;
    var meta = (S.main && S.main.parsed && S.main.parsed.meta) || S.restored || {}, files = fileSnapshot();
    var snap = { at: nowIso(), meta: Object.assign({}, meta, { mainFile: (S.main && S.main.name) || meta.mainFile || '', fileRef: files.main }), lines: S.lines.map(function (l) { var o = Object.assign({}, l); delete o.snap; return o; }), files: files };
    S.uploadIds.forEach(function (id) {
      var u = uploadById(id); if (!u) return;
      if (u.jobId && RFQ_FILES.shared()) { u.snapshot = null; u.snapshotAt = snap.at; sendSetSnapshot(u.jobId, snap); }
      else u.snapshot = snap; u.drgNo = meta.drgNo || u.drgNo || ''; u.title = meta.title || meta.partName || u.title || ''; u.lineCount = S.lines.length;
      if (rfq) { u.rfqId = rfq.id; u.rfqNo = rfq.rfqNo; u.customer = rfq.customer; }
    });
    if (!RFQ_FILES.shared()) { var keep = uploads().filter(function (u) { return u.snapshot; }).sort(function (a, b) { return String(b.lastUsed).localeCompare(String(a.lastUsed)); }).slice(25); keep.forEach(function (u) { delete u.snapshot; }); }
    M.save();
  }
  /* drawing-set lines are stored with the set on the server (they are too large for the shared data file) */
  var setSnapTimers = {};
  function sendSetSnapshot(jobId, snap) {
    clearTimeout(setSnapTimers[jobId]);
    setSnapTimers[jobId] = setTimeout(function () {
      fetch('api/drawset?op=snapshot&id=' + encodeURIComponent(jobId), { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(snap) })
        .then(function (r) { if (!r.ok) throw Error('HTTP ' + r.status); }).catch(function (e) { toast('The lines of this drawing set could not be stored on the server: ' + e.message); });
    }, 1500);
  }
  function whenText(iso) { var d = new Date(iso); return isNaN(d) ? String(iso || '') : d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); }
  /* "Already uploaded" dialog: resolves 'edit', 'proceed' or null (cancel) */
  function askExisting(u, file, more) {
    return new Promise(function (resolve) {
      var root = (u.parentId && uploadById(u.parentId)) || u, rfq = linkedRfq(root), d = $('#dupDialog');
      $('#dupTitle').textContent = file.name + ' was already uploaded';
      $('#dupBody').innerHTML = '<table class="dup-tab"><tbody>' +
        '<tr><th>Uploaded</th><td>' + esc(whenText(u.at)) + (u.byName ? ' by ' + esc(u.byName) : '') + (u.uses > 1 ? ' · used ' + u.uses + ' times' : '') + '</td></tr>' +
        (root !== u ? '<tr><th>Part of</th><td>' + esc(root.name) + '</td></tr>' : '') +
        ((root.drgNo || u.drgNo) ? '<tr><th>Drawing</th><td>' + esc(root.drgNo || u.drgNo) + (root.title ? ' · ' + esc(root.title) : '') + '</td></tr>' : '') +
        '<tr><th>Saved data</th><td>' + (rfq ? 'RFQ <b>' + esc(rfq.rfqNo) + '</b> · ' + esc(rfq.customer) + ' · ' + esc(rfq.status || '') : root.snapshot ? (root.lineCount || root.snapshot.lines.length) + ' BOM lines (not yet saved as an RFQ)' : 'no lines saved yet') + '</td></tr>' +
        (more ? '<tr><th>Also known</th><td>' + esc(more) + '</td></tr>' : '') + '</tbody></table>' +
        '<p class="note"><b>Edit</b> opens the saved data so you can change it. <b>Proceed</b> reads the file again and continues as a new upload.</p>';
      $('#dupEdit').disabled = !(rfq && rfq.snapshot) && !root.snapshot && !(root.jobId && root.snapshotAt);
      var done = function (v) { d.close(); resolve(v); };
      $('#dupEdit').onclick = function () { done('edit'); }; $('#dupProceed').onclick = function () { done('proceed'); }; $('#dupCancel').onclick = function () { done(null); };
      d.oncancel = function () { resolve(null); };
      d.showModal();
    });
  }
  function linkedRfq(u) {
    var list = M.data().rfqs || [];
    return (u.rfqId && list.find(function (r) { return r.id === u.rfqId; })) || (u.rfqNo && list.find(function (r) { return r.rfqNo === u.rfqNo && norm(r.customer) === norm(u.customer || r.customer); })) || null;
  }
  function openExisting(u) {
    var root = (u.parentId && uploadById(u.parentId)) || u, rfq = linkedRfq(root);
    if (rfq && rfq.snapshot) { restore(rfq); S.uploadIds = [root.id]; return; }
    if (!root.snapshot && root.jobId && root.snapshotAt) {
      fetch('api/drawset?op=snapshot&id=' + encodeURIComponent(root.jobId), { credentials: 'same-origin', cache: 'no-store' })
        .then(function (r) { if (!r.ok) throw Error(); return r.json(); })
        .then(function (sn) { openExisting(Object.assign({}, root, { snapshot: sn, parentId: null })); })
        .catch(function () { toast('The saved lines of ' + root.name + ' were not found on the server. Use Proceed to open the analysis again.'); });
      return;
    }
    if (!root.snapshot) { toast('No saved lines for ' + root.name + ' yet. Use Proceed to read it again.'); return; }
    if (S.lines.length && !confirm('Open the saved data of ' + root.name + '? The lines on the RFQ screen will be replaced.')) return;
    var snap = root.snapshot;
    S.main = null; S.xl = null; S.xlChild = null; S.bomL1 = null; S.quoteDetails = null;
    S.restored = Object.assign({}, snap.meta || {}, { fileRef: snap.files && snap.files.main || (snap.meta && snap.meta.fileRef) || null });
    S.lines = (snap.lines || []).map(function (l) { return Object.assign({}, l); });
    S.tablePage = S.bomPage = 0;
    S.subs = restoredSubs(snap.files); S.uploadIds = [root.id];
    var m = S.restored;
    $('#rfqMainInfo').innerHTML = '<b>' + esc(m.drgNo || root.name) + '</b>' + (m.rev ? ' · Rev ' + esc(m.rev) : '') + (m.title ? ' · ' + esc(m.title) : '') + '<br>Opened the saved data of ' + esc(root.name) + ' (uploaded ' + esc(whenText(root.at)) + (root.byName ? ' by ' + esc(root.byName) : '') + '). Edit the lines, then save the RFQ.' + fileActions('main');
    renderSetMains();
    renderSubs(); customerHint(); suggestAll(); render(); showTab('rfqWorkflow');
  }
  function restoredSubs(files) {
    S.setMains = (files && files.mains) || null;
    S.subView = { page: 0, show: 'all', q: '', edit: null };
    S.dxfPage = 0; S.dxfOpen = false;
    S.dxfs = ((files && files.dxfs) || []).map(function (x) { return Object.assign({}, x, { lineId: x.lineId && byId(x.lineId) ? x.lineId : null }); });
    var ids = new Set(S.lines.map(function (line) { return line.id; }));
    return ((files && files.subs) || []).map(function (x) {
      var links = subLineIds(x).filter(function (id) { return ids.has(id); });
      var status = x.status === 'failed' || x.status === 'reference' ? x.status : S.setMains && S.setMains.length && !links.length ? 'unmatched' : 'saved';
      return { id: x.id || ('sub-' + M.uid()), name: x.name, lineId: links[0] || null, lineIds: links, supporting: !!x.supporting, why: x.why || 'saved', detail: x.detail || {}, ref: x.ref || { name: x.name }, status: status };
    });
  }
  /* check a set of files against earlier uploads; returns false when the user chose Edit or Cancel */
  // children of the RFQ already on screen are not asked about again (a ZIP re-reads all its children)
  async function checkKnown(files, hashes, skipCurrent) {
    var cur = S.uploadIds || [];
    var known = files.map(function (f, i) { return { f: f, u: findUpload(hashes[i]) }; }).filter(function (x) { return x.u && !(skipCurrent && (cur.indexOf(x.u.id) >= 0 || cur.indexOf(x.u.parentId) >= 0)); });
    if (!known.length) return true;
    var more = known.length > 1 ? (known.length - 1) + ' more of these files were uploaded before: ' + known.slice(1, 6).map(function (x) { return x.f.name; }).join(', ') + (known.length > 6 ? ' …' : '') : '';
    var ch = await askExisting(known[0].u, known[0].f, more);
    if (ch === 'edit') { openExisting(known[0].u); return false; }
    return ch === 'proceed';
  }

  /* ---- main drawing (single file) ---- */
  async function handleMainFile(file) {
    if (/\.(zip|7z|rar)$/i.test(file.name)) return handleZip(file);
    var hash;
    try { hash = await RFQ_FILES.sha256(file); } catch (e) { hash = null; }
    if (hash && !(await checkKnown([file], [hash]))) return;
    var ok = await loadMain(file); if (!ok || !hash) return;
    var rec = await rememberUpload(file, hash, 'main', {});
    if (S.main) { S.main.ref = { file: file, name: file.name, fid: rec.fid || null, hash: hash, uploadId: rec.id }; }
    S.uploadIds = [rec.id];
    snapshotUploads();
  }
  /* ---- child drawings ---- */
  async function handleSubFiles(files) {
    var list = Array.prototype.slice.call(files).filter(function (f) { return isPdfName(f.name) || f.type === 'application/pdf'; });
    if (!list.length) return;
    var hashes = [];
    for (var i = 0; i < list.length; i++) { try { hashes.push(await RFQ_FILES.sha256(list[i])); } catch (e) { hashes.push(null); } }
    if (!(await checkKnown(list, hashes, true))) return;
    var refs = {}, parent = S.uploadIds && S.uploadIds[0];
    for (i = 0; i < list.length; i++) {
      if (!hashes[i]) continue;
      var rec = await rememberUpload(list[i], hashes[i], 'child', parent ? { parentId: parent } : {});
      refs[list[i].name] = { file: list[i], name: list[i].name, fid: rec.fid || null, hash: hashes[i], uploadId: rec.id };
      if (!parent) { S.uploadIds = (S.uploadIds || []).concat([rec.id]); }
    }
    await addSubs(list, refs);
    snapshotUploads();
  }
  /* ---- ZIP with the master drawing and its child drawings (file name = part number) ---- */
  async function pickMaster(pdfs) {
    var infos = [];
    for (var i = 0; i < pdfs.length; i++) {
      var f = pdfs[i];
      try { var pages = await readPdf(f), parsed = P.parse(pages, f.name); infos.push({ file: f, key: norm(baseName(f.name)), parts: (parsed.rows || []).map(function (r) { return norm(r.partNo); }).filter(Boolean), rows: (parsed.rows || []).length, pages: pages.length }); }
      catch (e) { infos.push({ file: f, key: norm(baseName(f.name)), parts: [], rows: 0, pages: 0, error: e.message }); }
    }
    var lists = function (a, key) { return a.parts.some(function (p) { return p === key || (p.length >= 4 && key.length >= 4 && (key.indexOf(p) === 0 || p.indexOf(key) === 0)); }); };
    infos.forEach(function (a) {
      a.hits = infos.filter(function (b) { return b !== a && lists(a, b.key); }).length;
      a.listedBy = infos.filter(function (b) { return b !== a && lists(b, a.key); }).length;
    });
    // the master is the drawing that lists the others in its BOM and is not itself listed in another drawing's BOM
    var cands = infos.filter(function (a) { return a.rows > 0; });
    var roots = cands.filter(function (a) { return !a.listedBy; });
    var pool = (roots.length ? roots : cands).slice().sort(function (a, b) { return b.hits - a.hits || b.rows - a.rows || b.pages - a.pages; });
    return { master: pool[0] || null, infos: infos };
  }
  async function handleZip(file) {
    if (RFQ_FILES.shared()) return DRAWSET.zip(file);
    return handleZipLocal(file);
  }
  async function handleZipLocal(file) {
    var info = $('#rfqMainInfo'), hash = null;
    try { hash = await RFQ_FILES.sha256(file); } catch (e) { hash = null; }
    var asked = !!(hash && findUpload(hash));
    if (hash && !(await checkKnown([file], [hash]))) return;
    if (!asked && S.lines.length && !confirm('Load ' + file.name + '? The lines and drawings on the RFQ screen are replaced by the drawings in this ZIP.')) return;
    info.innerHTML = '<span class="spin"></span>Opening ' + esc(file.name) + '…';
    try {
      var z = await RFQ_FILES.pdfsFromZip(file);
      if (!z.pdfs.length) throw Error('No PDF drawings found in ' + file.name + (z.skipped.length ? ' (skipped: ' + z.skipped.join(', ') + ')' : '') + '.');
      info.innerHTML = '<span class="spin"></span>Reading ' + z.pdfs.length + ' drawings from ' + esc(file.name) + '…';
      var pick = await pickMaster(z.pdfs);
      if (!pick.master) throw Error('None of the ' + z.pdfs.length + ' PDFs in ' + file.name + ' has a BOM table, so the master drawing cannot be found. Upload the master drawing on its own, then the child drawings.');
      var master = pick.master.file, children = z.pdfs.filter(function (f) { return f !== master; });
      var zipRec = hash ? await rememberUpload(file, hash, 'zip', { files: z.pdfs.map(function (f) { return f.name; }), master: master.name }, true) : null;
      var refs = {};
      for (var i = 0; i < z.pdfs.length; i++) {
        var f = z.pdfs[i], h = await RFQ_FILES.sha256(f);
        info.innerHTML = '<span class="spin"></span>Saving drawing ' + (i + 1) + ' of ' + z.pdfs.length + '…';
        var rec = await rememberUpload(f, h, f === master ? 'main' : 'child', zipRec ? { parentId: zipRec.id, zip: file.name } : {});
        refs[f.name] = { file: f, name: f.name, fid: rec.fid || null, hash: h, uploadId: rec.id };
      }
      S.subs = []; S.uploadIds = zipRec ? [zipRec.id] : [];
      var note = 'From ' + file.name + ': ' + z.pdfs.length + ' PDF' + (z.pdfs.length === 1 ? '' : 's') + ' · master ' + master.name + ' · ' + children.length + ' child drawing' + (children.length === 1 ? '' : 's') + (z.skipped.length ? ' · skipped ' + z.skipped.length + ': ' + z.skipped.slice(0, 4).join(', ') + (z.skipped.length > 4 ? ' …' : '') : '');
      var ok = await loadMain(master, { noConfirm: true, ref: refs[master.name], zipNote: note });
      if (!ok) return;
      if (children.length) await addSubs(children, refs);
      snapshotUploads();
      var matched = S.subs.filter(function (x) { return x.status === 'matched'; }).length;
      toast(file.name + ': master ' + master.name + ', ' + matched + ' of ' + children.length + ' child drawings matched to their BOM lines' + (matched < children.length ? '. Assign the others from the child drawing list.' : '.'));
    } catch (e) { info.innerHTML = '<span class="status err">' + esc(e.message || 'Could not read the ZIP file') + '</span>'; }
  }

  /* ---- drawing sets analysed on the server: a ZIP of 1,000+ drawings, or a SharePoint / OneDrive link ----
     The browser sends the ZIP (or the link) once; the server unpacks or downloads it, separates PDF / DXF / other
     files and reads every drawing in parallel. The page then loads only the master PDF (to build the BOM lines)
     and applies the child drawings from the server's results, so nothing is read twice and nothing is sent
     back file by file. DXF files update the line whose part number is the DXF file name. */
  function applyDxf(line, dxf, operations, assembly) {
    if (!operations) {
      var values = {};
      Object.keys(dxf.ops || {}).forEach(function (key) { values[key] = { value: dxf.ops[key], source: 'DXF ' + dxf.name }; });
      operations = { values: values };
    }
    applyOperationMeasurements(line, operations);
    var kind = M.classify(line), blank = dxf.dimensions, fields = [];
    if (line.plasmaProfile && line.plasmaProfile.sourceType !== 'PDF') delete line.plasmaProfile;
    delete line.plasmaNote;
    // Use the verified developed blank for plate size and plasma measurements.
    if (!assembly && blank && kind !== 'BOP' && kind !== 'ASSY' && kind !== 'TUBE' && (kind === 'PLATE' || line.thk || blank.thk || blank.cutProfile || blank.sizeSource)) {
      fields = DRAWING_EXTRACT.mergePlateDimensions(line, blank, dxf.name);
      if (blank.cutProfile && (!line.plasmaProfile || !blank.cutProfile.unresolvedCount)) {
        line.plasmaProfile = Object.assign({ source: dxf.name, sourceType: 'DXF' }, blank.cutProfile);
      }
      if (fields.length) {
        line.updated = Array.from(new Set((line.updated || []).concat(fields)));
        if (line.thk && line.l && line.b && !line.kindLocked) line.type = 'PLATE';
        if (fields.includes('thk') && line.rateSrc === 'suggested') line.rateSrc = '';
      }
    }
    if (!assembly && !line.plasmaProfile) line.plasmaNote = blank && blank.note ? 'DXF ' + dxf.name + ': ' + blank.note : 'DXF ' + dxf.name + ' has no closed outline';
    if (fields.length || (line.plasmaProfile && line.plasmaProfile.sourceType === 'DXF') || Object.keys(operations.values || {}).length) dxf.lineId = dxf.lineId || line.id;
  }
  function applyDxfs() {
    var dx = S.dxfs || []; if (!dx.length) return;
    dx.forEach(function (file) { file.lineId = null; });
    var pick = DRAWSET_LAYOUT.dxfPicker(dx.map(function (file) {
      return Object.assign({}, file, { detail: file.error ? null : { drgNo: file.drgNo }, entry: file });
    }));
    var children = indexChildren(S.lines);
    S.lines.forEach(function (line) {
      var file = pick(line.partNo, line.subDrg && line.subDrg.name);
      if (file) applyDxf(line, file.entry, null, children.has(line.id));
      else if (!children.has(line.id) && !line.plasmaProfile) line.plasmaNote = 'No DXF file matched this part number';
    });
  }
  var DRAWSET = (function () {
    var active = null, lastResults = null, listTimer = null, zipUpload = null, retryUpload = null;
    var ZIP_PROTOCOL = 4, MEASUREMENT_VERSION = 7;
    var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    var mb = function (v) { return (v / 1048576).toFixed(v > 104857600 ? 0 : 1); };
    function requestError(status, body, op, fallback) {
      var unsupported = status === 404 && (body.code === 'DRAWSET_UNKNOWN_OPERATION' || /^Unknown drawing-set request\.?$/i.test(body.error || ''));
      var message = unsupported || (op === 'version' && (status === 404 || status === 401))
        ? 'The IIS site did not reach a compatible drawing-set service (' + op + '). Ask IT to check the IIS rewrite and restart Quotation-RFQ-Data from the updated site folder.'
        : body.error || fallback;
      return Object.assign(Error(message), { status: status, retry: body.retry });
    }
    async function api(op, q, body) {
      var r = await fetch('api/drawset?op=' + op + (q || ''), body === undefined ? { credentials: 'same-origin', cache: 'no-store' } : { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      var b = await r.json().catch(function () { return {}; }) || {};
      if (!r.ok) throw requestError(r.status, b, op, 'The server answered HTTP ' + r.status);
      return b;
    }
    function requireProtocol(version, refreshMeasurements) {
      if (!Number.isInteger(version.protocol) || version.protocol < ZIP_PROTOCOL ||
          (refreshMeasurements && !(version.measurementVersion >= MEASUREMENT_VERSION))) {
        throw Error('The IIS site is connected to an older drawing-set service. Ask IT to restart Quotation-RFQ-Data from the updated site folder.');
      }
    }
    function showProg(html) { var p = $('#rfqSetProg'); p.hidden = !html; p.innerHTML = html || ''; }
    function bar(pct, text, jobId) {
      return '<div class="setbar"><i style="width:' + Math.max(2, Math.min(100, pct)).toFixed(1) + '%"></i></div><div class="setprog-t"><span>' + text + '</span>' + (jobId ? '<button type="button" class="btn ghost sm" data-setcancel="' + esc(jobId) + '">Cancel</button>' : '') + '</div>';
    }
    function fail(msg, canResume) {
      var sp = /SharePoint is not connected|Microsoft sign-in for the app|Microsoft Graph|may not read this site|Access denied|Insufficient privileges/i.test(msg);
      showProg('<div class="setprog-t"><span class="status err">' + esc(msg) + '</span>' + (sp ? '<button type="button" class="btn sm" data-spopen>⚙ SharePoint settings</button>' : '') + (canResume ? '<button type="button" class="btn sm" data-zipretry>Resume upload</button>' : '') + '</div>');
      if (sp && window.RFQ_SPCFG) RFQ_SPCFG.refresh();
    }
    function confirmReplace(name) { return !S.lines.length || confirm('Load ' + name + '? The lines and drawings on the RFQ screen are replaced by the drawings in this set.'); }
    function pct(j) {
      var f = j.total ? j.done / j.total : 0;
      if (j.state === 'analysing') return 25 + 75 * f;
      if (j.state === 'collecting') return 2 + 23 * f;
      return 2;
    }
    function progText(j, pos) {
      if (j.state === 'queued') return 'Waiting for ' + (pos > 1 ? (pos - 1) + ' other drawing set(s)' : 'the drawing set before it') + ' to finish…';
      if (j.state === 'collecting') return esc(j.name) + ' · ' + esc(j.phase || 'collecting files') + (j.total ? ' · ' + j.done + ' of ' + j.total : '');
      if (j.state === 'analysing') return esc(j.name) + ' · reading drawings on the server · ' + j.done + ' of ' + j.total + (j.failed ? ' · ' + j.failed + ' could not be read' : '') + (j.counts ? ' · ' + (j.counts.pdf || 0) + ' PDF, ' + (j.counts.dxf || 0) + ' DXF' : '');
      if (j.state === 'receiving') return 'ZIP upload awaiting completion';
      return esc(j.state);
    }
    function part(s, offset, length, progress) {
      return new Promise(function (resolve, reject) {
        var x = new XMLHttpRequest();
        s.request = x;
        x.open('POST', 'api/drawset?op=upload-part&id=' + s.id + '&offset=' + offset + '&length=' + length);
        x.setRequestHeader('Content-Type', 'application/octet-stream');
        x.timeout = 120000;
        x.upload.onprogress = function (e) { if (!s.cancelled) progress(offset + e.loaded); };
        x.onload = function () {
          var b = {}; try { b = JSON.parse(x.responseText) || {}; } catch (e) { /* IIS error page */ }
          if (x.status === 200 && b.job) return resolve(b);
          var status = /404\.13|maxAllowedContentLength/i.test(x.responseText) ? 413 : x.status;
          reject(requestError(status, b, 'upload-part', 'The gateway rejected a ZIP segment (HTTP ' + status + ').'));
        };
        x.onerror = x.ontimeout = x.onabort = function () { reject(Object.assign(Error('The connection was interrupted while uploading the ZIP.'), { retry: true })); };
        x.send(s.file.slice(offset, offset + length));
      });
    }
    async function retryTransfer(s, send, progress, isPart) {
      for (var attempt = 0; ; attempt++) {
        if (s.cancelled) throw Error('Upload cancelled.');
        try { return await send(); }
        catch (e) {
          var transient = e.retry || e instanceof TypeError || [408, 429, 502, 503, 504].indexOf(e.status) >= 0 || (isPart && e.status === 413);
          if (s.cancelled || !transient || attempt >= 5) { e.canResume = !!transient; throw e; }
          if (isPart && e.status !== 409) s.partSize = Math.max(256 * 1024, Math.floor(s.partSize / 2));
          progress('Connection interrupted. Retrying from the last saved byte…');
          await sleep(Math.min(4000, 400 * Math.pow(2, attempt)));
        }
      }
    }
    async function upload(s) {
      var file = s.file, q = '&id=' + s.id, offset = 0;
      function progress(bytes, message) {
        if (s.cancelled) return;
        showProg(bar(2 * bytes / file.size, 'Uploading ' + esc(file.name) + ' · ' + mb(bytes) + ' of ' + mb(file.size) + ' MB' + (message ? ' · ' + esc(message) : ''), s.started ? s.id : null));
      }
      function retryMessage(message) { progress(offset, message); }
      progress(0);
      var version = await retryTransfer(s, function () { return api('version'); }, retryMessage);
      requireProtocol(version);
      var reply = await retryTransfer(s, function () { return api('upload-start', q, { name: file.name, size: file.size }); }, retryMessage);
      s.started = true;
      if (reply.job.state !== 'receiving') return reply;
      offset = reply.received;
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > file.size) throw Error('The server returned an invalid ZIP upload position. Select the original file to start a new upload.');
      while (offset < file.size) {
        progress(offset);
        reply = await retryTransfer(s, function () {
          return part(s, offset, Math.min(s.partSize, file.size - offset), progress);
        }, retryMessage, true);
        if (reply.job.state !== 'receiving') return reply;
        if (!Number.isSafeInteger(reply.received) || reply.received <= offset || reply.received > file.size) throw Error('The server returned an invalid ZIP upload position. Select the original file to start a new upload.');
        offset = reply.received;
      }
      progress(offset, 'Waiting for the server to queue the ZIP…');
      return retryTransfer(s, function () { return api('upload-finish', q, {}); }, retryMessage);
    }
    async function sendZip(s) {
      if (zipUpload) return;
      zipUpload = s; retryUpload = null;
      var result;
      try { result = await upload(s); }
      catch (e) {
        if (!s.cancelled) { if (e.canResume) retryUpload = s; fail(e.message, !!retryUpload); refreshList(); }
      } finally { s.request = null; zipUpload = null; }
      if (result && !s.cancelled) {
        try { await follow(result); } catch (e) { active = null; fail(e.message); refreshList(); }
      }
    }
    async function zip(file) {
      if (zipUpload) { toast('A ZIP upload is already in progress.'); return; }
      if (/\.(7z|rar)$/i.test(file.name)) { fail(file.name + ' is not a .zip. Save the drawings as a normal ZIP (Windows: select them, right-click, Send to, Compressed (zipped) folder).'); return; }
      if (!confirmReplace(file.name)) return;
      var id = Array.from(crypto.getRandomValues(new Uint8Array(16)), function (b) { return b.toString(16).padStart(2, '0'); }).join('');
      await sendZip({ id: id, file: file, partSize: 8 * 1024 * 1024 });
    }
    async function sharepoint(url) {
      url = String(url || '').trim();
      if (!url) { fail('Paste the SharePoint folder link first.'); return; }
      if (!RFQ_FILES.shared()) { fail('SharePoint links work only when the site runs on the shared server.'); return; }
      if (!confirmReplace('the drawings from this SharePoint link')) return;
      showProg(bar(1, 'Opening the SharePoint link…'));
      try { await follow(await api('sharepoint', '', { url: url })); } catch (e) { active = null; fail(e.message); refreshList(); }
    }
    /* wait for the server; opens the result when done (resume = just say it is ready) */
    async function follow(b, resume) {
      var job = b.job, errors = 0, pos = 0;
      if (job.state === 'duplicate') return dup(job, b.existing);
      active = job.id; refreshList();
      for (;;) {
        if (active !== job.id) return;
        showProg(bar(pct(job), progText(job, pos), job.id));
        await sleep(job.state === 'queued' ? 2000 : 1000);
        if (active !== job.id) return;
        var st;
        try { st = await api('status', '&id=' + encodeURIComponent(job.id)); errors = 0; }
        catch (e) { if (++errors > 20) throw e; continue; }
        job = st.job; pos = st.queuePos;
        if (job.state === 'duplicate') { active = null; return dup(job, st.existing); }
        if (job.state === 'failed' || job.state === 'cancelled') { active = null; refreshList(); throw Error(job.state === 'cancelled' ? job.name + ': cancelled.' : job.name + ': ' + (job.error || 'the drawing set could not be analysed.')); }
        if (job.state === 'done') {
          active = null; refreshList();
          if (resume) { showProg('<div class="setprog-t"><span><b>' + esc(job.name) + '</b> is analysed (' + job.total + ' drawings).</span><button type="button" class="btn sm" data-setopen="' + esc(job.id) + '">Open</button></div>'); return; }
          return open(job.id, { confirmed: true });
        }
      }
    }
    function setRecord(job) { return uploads().find(function (u) { return u.jobId === job.id; }) || null; }
    async function dup(job, existing) {
      if (!existing) { fail('This drawing set was analysed before, but the earlier result was not found.'); return; }
      var rec = setRecord(existing);
      if (rec) {
        showProg('');
        var ch = await askExisting(rec, { name: job.name }, 'Proceed uses the analysis already on the server (analysed ' + whenText(existing.finishedAt) + '); the drawings are not read again.');
        if (ch === 'edit') { openExisting(rec); return; }
        if (ch !== 'proceed') return;
      } else toast(job.name + ' was analysed before (' + whenText(existing.finishedAt) + '). Using that result.');
      return open(existing.id, { confirmed: true });
    }
    function opsOf(d) { var v = d && d.operations && d.operations.values, o = {}; if (v) Object.keys(v).forEach(function (k) { if (v[k] && isFinite(Number(v[k].value))) o[k] = Number(v[k].value); }); return o; }
    function drawingRef(id, rec, f) { return { name: f.name, set: id, n: f.n, hash: f.hash, rel: f.rel, uploadId: rec.id }; }
    function childDrawing(id, rec, f, supporting) {
      return { id: 'sub-' + M.uid(), name: f.name, size: f.size, ref: drawingRef(id, rec, f), supporting: supporting,
        detail: f.detail, pages: f.pages, status: f.detail ? 'pending' : 'failed', why: f.detail ? '' : f.error || 'could not be read' };
    }
    async function openAssemblies(job, layout, dxfs, rec) {
      await BASE_PRICE.ready.catch(function () {});
      if (!S.basePriceSnapshot) captureBasePrice();
      var mainFiles = new Set(layout.mains), byFile = new Map(), byDxf = new Map();
      S.setMains = layout.mains.map(function (f) {
        var d = f.detail || {}, number = DRAWSET_LAYOUT.part(f.name).number;
        return { partNo: number, title: d.title || '', rev: d.rev || '', material: d.material || '', ref: drawingRef(job.id, rec, f), rows: (d.children || []).length, error: f.error || (!(d.children || []).length ? 'No BOM found' : '') };
      });
      layout.children.forEach(function (f) { byFile.set(f.n, childDrawing(job.id, rec, f, false)); });
      layout.supporting.forEach(function (f) { byFile.set(f.n, childDrawing(job.id, rec, f, true)); });
      S.subs = Array.from(byFile.values());
      S.dxfs.forEach(function (d) { byDxf.set(d.n, d); });
      var lines = [];
      var title = baseName(job.name), drgNo = S.setMains.map(function (m) { return m.partNo; }).join(' / ');
      var customers = new Map(layout.mains.filter(function (f) { return f.detail && f.detail.customer; }).map(function (f) { return [norm(f.detail.customer), f.detail.customer]; }));
      var meta = { drgNo: drgNo, title: title, customer: customers.size === 1 ? customers.values().next().value : '' };
      S.main = { name: job.name, parsed: { meta: meta }, ref: S.setMains[0].ref };
      S.restored = null; S.bomL1 = null; S.tablePage = S.bomPage = 0;
      function add(node, parent, index) {
        var f = node.file, d = f && f.detail, row = node.row;
        var assy = f && mainFiles.has(f);
        var extra = { parentId: parent ? parent.id : null, level: parent ? parent.level + 1 : 0, src: parent && !parent.mainAssembly ? 'sub-bom' : 'main', fromTag: parent && parent.subDrg ? parent.subDrg.tag : null, subOf: parent && parent.subDrg ? parent.subDrg.name : '' };
        var line = row ? fromRow(row, extra) : newLine(Object.assign(extra, { sno: index + 1, partNo: DRAWSET_LAYOUT.part(f.name).number, desc: (d && d.title) || f.name }));
        if (assy) { line.mainAssembly = true; line.mainDrawingId = f.n; line.kind = 'ASSY'; line.kindLocked = true; }
        lines.push(line);
        if (d) {
          var sub = byFile.get(f.n);
          applyDetail(line, d, f.name, sub ? sub.id : 'main-' + f.n, true);
          if (sub) {
            if (!sub.lineIds) { sub.lineIds = []; sub.lineId = line.id; }
            sub.lineIds.push(line.id); sub.status = 'matched'; sub.why = 'matched by part number';
          }
          if (node.children.length && !line.kindLocked) line.kind = 'ASSY';
        }
        if (node.dxf) {
          var dx = byDxf.get(node.dxf.n);
          applyDxf(line, dx, node.dxf.detail.operations, assy || node.children.length > 0);
        } else if (S.dxfs.length && !assy && !node.children.length && !line.plasmaProfile) line.plasmaNote = 'No DXF file matched this part number';
        node.children.forEach(function (child, i) { add(child, line, i); });
      }
      DRAWSET_LAYOUT.assemblyPlan(layout, dxfs).forEach(function (node, i) { add(node, null, i); });
      S.lines = lines;
      var linkedParts = new Set(lines.filter(function (line) { return line.parentId && line.subDrg; }).map(function (line) { return DRAWSET_LAYOUT.part(line.partNo).key; }));
      S.subs.forEach(function (s) {
        if (s.status !== 'pending') return;
        if (linkedParts.has(DRAWSET_LAYOUT.part(s.name).key)) { s.status = 'reference'; s.why = 'The BOM uses a different copy or revision of this part.'; }
        else { s.status = 'unmatched'; s.why = 'no BOM line used this drawing or revision'; }
      });
      if (S.xl) applyExcel(true, S.xl, false);
      if (S.xlChild) applyExcel(true, S.xlChild, true);
      if (meta.customer) customerFromDrawing(meta.customer);
      renderSetMains(); suggestAll(); render(); renderSubs(); snapshotUploads();
      var detail = layout.mains.length + ' main drawings · ' + layout.children.length + ' child PDFs · ' + S.lines.filter(function (line) { return line.parentId && !line.mainAssembly; }).length + ' component BOM lines';
      showProg(bar(100, esc(job.name) + ' · ' + detail));
      toast(detail);
    }
    async function open(id, o) {
      o = o || {};
      if (!o.confirmed && !confirmReplace('this drawing set')) return;
      try {
        showProg(bar(100, 'Loading the results…'));
        var r = lastResults && lastResults.job.id === id ? lastResults : null;
        if (!r) { r = await api('results', '&id=' + encodeURIComponent(id)); lastResults = r; }
        var job = r.job, files = r.files, mIdx = o.master != null ? o.master : r.master;
        var pdfs = files.filter(function (f) { return f.type === 'pdf'; }), dxfs = files.filter(function (f) { return f.type === 'dxf'; }), others = files.filter(function (f) { return f.type !== 'pdf' && f.type !== 'dxf'; });
        var layout = DRAWSET_LAYOUT.classify(pdfs), structured = layout.mains.length > 0;
        var rebuildLayout = structured && job.source === 'zip' && !job.layoutVersion;
        var refreshMeasurements = (dxfs.length || pdfs.length) && (Number(job.measurementVersion) || 0) < MEASUREMENT_VERSION;
        if ((rebuildLayout || refreshMeasurements) && (M.me() || {}).role !== 'viewer') {
          if (refreshMeasurements) requireProtocol(await api('version'), true);
          var rerun = await api('rerun', '&id=' + encodeURIComponent(id) + (rebuildLayout ? '&rebuild=1' : ''), {});
          lastResults = null;
          return await follow(rerun);
        }
        if (!structured && mIdx == null) throw Error('None of the ' + pdfs.length + ' PDFs in ' + job.name + ' has a BOM table, so the master drawing cannot be found. Upload the master drawing on its own, then the child drawings.');
        var mf = structured ? layout.mains[0] : files[mIdx], mfile;
        if (!structured) {
          showProg(bar(100, 'Reading the master drawing ' + esc(mf.name) + '…'));
          var fr = await fetch('api/drawset?op=file&id=' + encodeURIComponent(id) + '&n=' + mf.n, { credentials: 'same-origin' });
          if (!fr.ok) throw Error('The master drawing ' + mf.name + ' could not be loaded from the server.');
          mfile = new File([await fr.blob()], mf.name, { type: 'application/pdf' });
        }
        var rec = setRecord(job), h = job.hash || job.setHash;
        if (!rec && h) rec = findUpload(h);
        if (!rec) { var who = M.me() || {}; rec = { id: M.uid(), hash: h, name: job.name, size: job.bytes || 0, type: job.source === 'sharepoint' ? 'sharepoint' : 'zip', role: 'zip', at: nowIso(), by: who.username || M.currentUser() || '', byName: who.name || who.username || M.currentUser() || '' }; uploads().push(rec); }
        Object.assign(rec, { jobId: job.id, url: job.url || '', master: structured ? layout.mains.map(function (f) { return f.name; }).join(' / ') : mf.name, fileCount: files.length, lastUsed: nowIso(), uses: (rec.uses || 0) + 1 });
        delete rec.files;
        M.save();
        S.subs = []; S.uploadIds = [rec.id]; S.subView = { page: 0, show: 'all', q: '', edit: null }; S.dxfOpen = false; S.dxfPage = 0;
        S.dxfs = dxfs.map(function (f) { return { name: f.name, rel: f.rel, set: id, n: f.n, hash: f.hash, drgNo: f.detail ? f.detail.drgNo || '' : '', dimensions: f.detail && f.detail.dimensions, ops: opsOf(f.detail), error: f.error || '' }; });
        if (structured) return await openAssemblies(job, layout, dxfs, rec);
        var failed = files.filter(function (f) { return f.error; }).length;
        var note = (job.source === 'sharepoint' ? 'SharePoint: ' : 'From ') + job.name + ': ' + files.length + ' files · ' + pdfs.length + ' PDF · ' + dxfs.length + ' DXF' + (others.length ? ' · ' + others.length + ' other' : '') + ' · master ' + mf.name + (failed ? ' · ' + failed + ' could not be read' : '');
        var ok = await loadMain(mfile, { noConfirm: true, deferRender: true, ref: { file: mfile, name: mf.name, set: id, n: mf.n, hash: mf.hash, uploadId: rec.id, rel: mf.rel }, zipNote: note });
        if (!ok) { showProg(''); return; }
        pdfs.forEach(function (f) {
          if (f.n === mf.n) return;
          S.subs.push(childDrawing(id, rec, f, false));
        });
        for (var i = 0; i < S.subs.length; i++) {
          if (S.subs[i].status === 'pending') matchSub(S.subs[i]);
          if (i % 100 === 99) { showProg(bar(100, 'Matching child drawings to BOM lines · ' + (i + 1) + ' of ' + S.subs.length + '…')); await sleep(0); }
        }
        var retries = 0;
        for (var attempt of retryMatches()) {
          if (++retries % 100 === 0) {
            showProg(bar(100, 'Checking remaining child drawings against BOM lines…'));
            await sleep(0);
          }
        }
        applyDxfs(); suggestAll(); render(); renderSubs(); snapshotUploads();
        var matched = S.subs.filter(function (x) { return x.status === 'matched'; }).length, children = S.subs.length;
        var cands = (r.candidates || []).filter(function (c) { return c.n !== mf.n; });
        showProg('<div class="setprog-t"><span><b>' + esc(job.name) + '</b> · master <b>' + esc(mf.name) + '</b> · ' + matched + ' of ' + children + ' child drawings matched' + (dxfs.length ? ' · ' + S.dxfs.filter(function (x) { return x.lineId; }).length + ' of ' + dxfs.length + ' DXF merged' : '') + '</span>' +
          (cands.length ? '<select data-setmaster="' + esc(id) + '" aria-label="Use another master drawing"><option value="">Wrong master? Choose…</option>' + cands.map(function (c) { return '<option value="' + c.n + '">' + esc(c.name) + ' (' + c.rows + ' BOM rows)</option>'; }).join('') + '</select>' : '') + '</div>');
        toast(job.name + ': master ' + mf.name + ', ' + matched + ' of ' + children + ' child drawings matched to their BOM lines' + (matched < children ? '. Pick "Not matched" in the child list to assign the others.' : '.'));
      } catch (e) { fail(e.message || 'Could not open the drawing set'); }
    }
    async function refreshList() {
      var box = $('#rfqSets'), wrap = $('#rfqSetsBox');
      if (!box) return;
      if (!RFQ_FILES.shared()) { wrap.hidden = true; $('#rfqSpRow').classList.add('off'); return; }
      wrap.hidden = false; $('#rfqSpRow').classList.remove('off');
      var b; try { b = await api('list'); } catch (e) { box.innerHTML = '<div class="note">' + esc(e.message) + '</div>'; return; }
      var me = M.me() || {}, admin = me.role === 'admin', busy = false;
      $('#rfqSetsCount').textContent = b.jobs.length ? '(' + b.jobs.length + ')' : '';
      box.innerHTML = b.jobs.length ? b.jobs.map(function (j) {
        var run = ['queued', 'collecting', 'analysing', 'receiving'].indexOf(j.state) >= 0; busy = busy || run;
        var stateTxt = j.state === 'done' ? (j.total || 0) + ' drawings read' + (j.failed ? ' · ' + j.failed + ' failed' : '') + (j.mainCount ? ' · ' + j.mainCount + ' main drawings · ' + j.childCount + ' child PDFs' : j.masterName ? ' · master ' + j.masterName : '') : run ? progText(j, 0) : j.state === 'failed' ? 'Failed · ' + esc(j.error || '') : esc(j.state);
        return '<div class="bulk-row"><span><b>' + esc(j.name) + '</b> <span class="chip">' + (j.source === 'sharepoint' ? 'SharePoint' : 'ZIP') + '</span><small>' + (j.counts ? (j.counts.pdf || 0) + ' PDF · ' + (j.counts.dxf || 0) + ' DXF · ' + (j.counts.other || 0) + ' other · ' : '') + esc(whenText(j.at)) + ' · ' + esc(j.byName || j.by || '') + '</small><small>' + (j.state === 'done' ? esc(stateTxt) : stateTxt) + '</small></span><span class="file-acts">' +
          (j.state === 'done' ? '<button type="button" class="btn ghost sm" data-setopen="' + esc(j.id) + '">Open</button>' : '') +
          (run && (admin || j.by === me.username) ? '<button type="button" class="btn ghost sm" data-setcancel="' + esc(j.id) + '">Cancel</button>' : '') +
          ((j.state === 'failed' || j.state === 'cancelled') && j.source === 'zip' && j.canRerun !== false ? '<button type="button" class="btn ghost sm" data-setrerun="' + esc(j.id) + '">Try again</button>' : '') +
          (admin && !run ? '<button type="button" class="btn ghost sm" data-setdel="' + esc(j.id) + '">Delete</button>' : '') + '</span></div>';
      }).join('') : '<div class="note">No drawing sets yet.</div>';
      clearTimeout(listTimer);
      if (busy && !$('#rfqWorkflow').hidden) listTimer = setTimeout(refreshList, 4000);
      // after a page reload, keep following my own set that is still being analysed
      if (!active) { var mine = b.jobs.find(function (j) { return ['queued', 'collecting', 'analysing'].indexOf(j.state) >= 0 && j.by === me.username; }); if (mine) follow({ job: mine }, true).catch(function (e) { fail(e.message); }); }
    }
    document.addEventListener('click', async function (e) {
      var b = e.target.closest && e.target.closest('[data-setcancel],[data-setopen],[data-setdel],[data-setrerun],[data-zipretry],#rfqSpGo'); if (!b) return;
      try {
        if (b.hasAttribute('data-zipretry') && retryUpload) return sendZip(retryUpload);
        if (b.id === 'rfqSpGo') return sharepoint($('#rfqSpUrl').value);
        if (b.dataset.setopen) return open(b.dataset.setopen, {});
        if (b.dataset.setcancel) {
          if (!confirm('Cancel this drawing set?')) return;
          if (active === b.dataset.setcancel) active = null;
          if (zipUpload && zipUpload.id === b.dataset.setcancel) { zipUpload.cancelled = true; if (zipUpload.request) zipUpload.request.abort(); }
          if (retryUpload && retryUpload.id === b.dataset.setcancel) retryUpload = null;
          await api('cancel', '&id=' + encodeURIComponent(b.dataset.setcancel), {}); showProg(''); return refreshList();
        }
        if (b.dataset.setrerun) { var rr = await api('rerun', '&id=' + encodeURIComponent(b.dataset.setrerun), {}); if (lastResults && lastResults.job.id === rr.job.id) lastResults = null; if (confirmReplace(rr.job.name)) return follow(rr).catch(function (x) { fail(x.message); }); return refreshList(); }
        if (b.dataset.setdel) { if (!confirm('Delete this drawing set and its stored files from the server? RFQs already saved keep their lines, but View of its drawings stops working.')) return; await api('delete', '&id=' + encodeURIComponent(b.dataset.setdel), {}); if (lastResults && lastResults.job.id === b.dataset.setdel) lastResults = null; return refreshList(); }
      } catch (x) { toast(x.message); }
    });
    document.addEventListener('change', function (e) { var t = e.target; if (t.dataset && t.dataset.setmaster && t.value !== '') open(t.dataset.setmaster, { master: Number(t.value), confirmed: !S.lines.some(function (l) { return l.gradeSrc === 'user' || l.rateSrc === 'user'; }) || confirm('Rebuild the lines from ' + t.options[t.selectedIndex].text + '? Your manual edits are replaced.') }); });
    $('#rfqSetsBox').addEventListener('toggle', function () { if ($('#rfqSetsBox').open) refreshList(); });
    $('#rfqSpUrl').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); sharepoint(e.target.value); } });
    var wasShared = null;
    document.addEventListener('rfq-sync', function () { var sh = RFQ_FILES.shared(); if (sh !== wasShared) { wasShared = sh; refreshList(); } });
    return { zip: zip, sharepoint: sharepoint, open: open, refreshList: refreshList };
  })();

  /* ---- branch-wise BOM documents ---- */
  function branchList() {
    var seen = {}; return BRANCHES.concat((M.data().tracker || []).map(function (r) { return r.branch; })).filter(function (b) { b = String(b || '').trim(); if (!b || b === 'UNASSIGNED' || seen[b]) return false; seen[b] = 1; return true; });
  }
  function fillBranches(sel, value) { sel.innerHTML = '<option value="">Choose branch…</option>' + branchList().map(function (b) { return '<option' + (b === value ? ' selected' : '') + '>' + esc(b) + '</option>'; }).join(''); if (value && sel.value !== value) { sel.insertAdjacentHTML('beforeend', '<option selected>' + esc(value) + '</option>'); } }
  function finYearOf(d) { var y = d.getFullYear(), s0 = d.getMonth() >= 3 ? y : y - 1; return s0 + '-' + String((s0 + 1) % 100).padStart(2, '0'); }
  function branchCodeOf(b) { var t = String(b || '').toUpperCase().trim(), m = t.match(/^UNIT\s*(\d+[A-Z]?)$/); if (m) return 'U' + m[1]; if (/ADDITIVE/.test(t)) return 'AM'; return ((t.match(/[A-Z0-9]+/g) || ['BR']).map(function (w) { return /^\d+$/.test(w) ? w : w[0]; }).join('').slice(0, 6)) || 'BR'; }
  /* numbers the document in its branch series and keeps it (server: file in DATA_DIR/bom-documents/<branch>/<FY>/) */
  async function issueBomDoc(blob, name, qd, meta) {
    var branch = String(qd.branch || '').trim().toUpperCase();
    if (!branch) throw Error('Choose the branch (unit) in Customer and Quotation Details. Every BOM document is numbered in its branch series.');
    var info = { branch: branch, name: name, rfqNo: $('#rfqNo').value.trim(), quoteNo: qd.number || '', amend: qd.amend || 'R00', customer: qd.customerName || '', drgNo: meta.drgNo || '' };
    if (RFQ_FILES.shared()) {
      await M.flush();
      var q = Object.keys(info).map(function (k) { return k + '=' + encodeURIComponent(info[k]); }).join('&');
      var r = await fetch('api/bomdoc?' + q, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' }, body: blob });
      var b = await r.json().catch(function () { return {}; });
      if (!r.ok) throw Error(b.error || ('Could not store the BOM document (HTTP ' + r.status + ')'));
      M.adoptServer(b); return b.doc;
    }
    var fy = finYearOf(new Date()), list = M.data().bomdocs || (M.data().bomdocs = []);
    var seq = list.filter(function (d) { return d.branch === branch && d.fy === fy; }).reduce(function (m, d) { return Math.max(m, Number(d.seq) || 0); }, 0) + 1, code = branchCodeOf(branch);
    var doc = Object.assign({ id: M.uid(), docNo: code + '/BOM/' + fy + '/' + String(seq).padStart(4, '0'), branchCode: code, fy: fy, seq: seq, fileName: '', size: blob.size, by: M.currentUser() || '', at: nowIso(), local: true }, info);
    doc.fileName = doc.docNo.replace(/\//g, '-') + ' ' + name; list.push(doc); M.save(); return doc;
  }
  function renderBomDocs() {
    var box = $('#bomDocsTable'); if (!box) return;
    var sel = $('#bomDocsBranch'), cur = sel.value; fillBranches(sel, cur); sel.options[0].textContent = 'All branches';
    var list = (M.data().bomdocs || []).filter(function (d) { return !cur || d.branch === cur; }).slice().sort(function (a, b) { return String(b.at).localeCompare(String(a.at)); });
    $('#bomDocsCount').textContent = list.length + ' document' + (list.length === 1 ? '' : 's');
    box.innerHTML = list.length ? '<table><thead><tr><th>Document no.</th><th>Branch</th><th>FY</th><th>RFQ / quotation</th><th>Customer</th><th>Drawing</th><th>Issued</th><th></th></tr></thead><tbody>' + list.slice(0, 300).map(function (d) {
      return '<tr><td><b class="mono">' + esc(d.docNo) + '</b></td><td>' + esc(d.branch) + '</td><td>' + esc(d.fy) + '</td><td>' + esc([d.rfqNo, d.quoteNo && d.quoteNo !== d.rfqNo ? d.quoteNo : '', d.amend].filter(Boolean).join(' · ')) + '</td><td>' + esc(d.customer) + '</td><td>' + esc(d.drgNo) + '</td><td>' + esc(whenText(d.at)) + (d.byName || d.by ? '<small>' + esc(d.byName || d.by) + '</small>' : '') + '</td><td>' + (d.local ? '<small>not stored (browser-only mode)</small>' : '<a class="btn ghost sm" href="api/bomdoc?id=' + encodeURIComponent(d.id) + '">Download</a>') + '</td></tr>';
    }).join('') + '</tbody></table>' : '<div class="empty">No BOM documents issued' + (cur ? ' for ' + esc(cur) : '') + ' yet. They are numbered when a quotation workbook is downloaded.</div>';
  }
  document.addEventListener('rfq-data-changed', function () { if (!$('#rfqWorkflow').hidden) renderBomDocs(); });
  $('#bomDocsBranch').addEventListener('change', renderBomDocs);

  /* ---------------- Excel BOM ---------------- */
  function parseCsv(text) { var rows = [], row = [], field = '', q = false; for (var i = 0; i < text.length; i++) { var c = text[i]; if (q) { if (c === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (c === '"') q = false; else field += c; } else if (c === '"') q = true; else if (c === ',') { row.push(field); field = ''; } else if (c === '\n') { row.push(field.replace(/\r$/, '')); if (row.some(function (v) { return String(v).trim() !== ''; })) rows.push(row); row = []; field = ''; } else field += c; } row.push(field.replace(/\r$/, '')); if (row.some(function (v) { return String(v).trim() !== ''; })) rows.push(row); return rows; }
  var xlLoadId = 0;
  async function loadExcel(file, role) {
    role = role === 'child' ? 'child' : 'main';
    var info = role === 'child' ? $('#rfqChildXlInfo') : $('#rfqXlInfo'), panel = $('#rfqXlMap');
    var loadId = ++xlLoadId;
    S.xlPending = null; panel.hidden = true;
    info.textContent = 'Reading ' + file.name + '\u2026';
    try {
      var tables;
      if (/\.csv$/i.test(file.name)) {
        var data = parseCsv((await file.text()).replace(/^\uFEFF/, '')).map(function (cells, i) { return { cells: cells, number: i + 1 }; });
        tables = [RFQ_BOM_IMPORT.table(file.name, data)].filter(Boolean);
      } else if (/\.xlsx$/i.test(file.name)) {
        var wb = new ExcelJS.Workbook(); await wb.xlsx.load(await file.arrayBuffer());
        tables = RFQ_BOM_IMPORT.tables(wb);
      } else throw Error('Use .xlsx or .csv (resave legacy .xls).');
      if (loadId !== xlLoadId) return;
      if (!tables.length) throw Error('No BOM table was found. Use a worksheet with a Part Number or Description heading and BOM data, or use the BOM template.');
      S.xlPending = { name: file.name, tables: tables, role: role };
      showXlMap(0);
    } catch (e) { if (loadId === xlLoadId) info.textContent = e.message || 'Could not read Excel file.'; }
  }
  function showXlMap(index) {
    var pend = S.xlPending, source = pend.tables[index], isChild = pend.role === 'child';
    var info = $(isChild ? '#rfqChildXlInfo' : '#rfqXlInfo'), panel = $('#rfqXlMap');
    var count = RFQ_BOM_IMPORT.readRows(source, source.map).length;
    info.textContent = pend.name + (source.sheetName ? ' \u00b7 ' + source.sheetName : '') + ' \u00b7 ' + count + ' BOM rows';
    panel.hidden = false;
    var selector = pend.tables.length > 1 ? '<label>BOM worksheet<select id="rfqXlSheet">' + pend.tables.map(function (table, i) {
      return '<option value="' + i + '"' + (index === i ? ' selected' : '') + '>' + esc(table.sheetName) + '</option>';
    }).join('') + '</select></label>' : '';
    panel.innerHTML = selector + '<p class="note">Review the columns detected on row ' + source.headerRow + '. Part number or description is used to match existing BOM lines.</p><div class="mapping">' +
      RFQ_BOM_IMPORT.fields.map(function (f) {
        return '<label>' + esc(f[1]) + '<select data-xl="' + f[0] + '"><option value="">\u2014 not used \u2014</option>' +
          source.headers.map(function (h, i) {
            return '<option value="' + i + '"' + (source.map[f[0]] === i ? ' selected' : '') + '>' + esc(h || 'Column ' + (i + 1)) + '</option>';
          }).join('') + '</select></label>';
      }).join('') + '</div><div id="rfqXlPreview"></div><button class="btn sm" id="rfqXlApply" type="button">Apply ' + (isChild ? 'sub-class ' : '') +
      'Excel BOM</button> <button class="btn ghost sm" id="rfqXlCancel" type="button">Cancel</button>';
    if (selector) $('#rfqXlSheet').onchange = function () { showXlMap(+this.value); };
    // Live preview of the values read with the selected columns, so the extraction can be checked before applying.
    function chosenMap() { var m = {}; $$('#rfqXlMap [data-xl]').forEach(function (sel) { if (sel.value !== '') m[sel.dataset.xl] = +sel.value; }); return m; }
    function refreshXlPreview() {
      var box = $('#rfqXlPreview'); if (!box) return;
      var m = chosenMap(), fields = RFQ_BOM_IMPORT.fields.filter(function (f) { return m[f[0]] != null; });
      if (m.part == null && m.desc == null) { box.innerHTML = '<p class="note">Choose the part number or description column to read the BOM rows.</p>'; return; }
      var rows = RFQ_BOM_IMPORT.readRows(source, m);
      info.textContent = pend.name + (source.sheetName ? ' \u00b7 ' + source.sheetName : '') + ' \u00b7 ' + rows.length + ' BOM rows';
      if (!rows.length) { box.innerHTML = '<p class="note"><b>No BOM rows were read with these columns.</b> Check the part number / description column.</p>'; return; }
      var empty = fields.filter(function (f) { return !rows.some(function (r) { return String(r[f[0]] == null ? '' : r[f[0]]).trim() !== ''; }); });
      var shown = rows.slice(0, 10);
      box.innerHTML = '<p class="note"><b>' + rows.length + '</b> BOM row' + (rows.length === 1 ? '' : 's') + ' read from "' + esc(source.sheetName || pend.name) + '". Preview of the first ' + shown.length + ':' +
        (empty.length ? ' <span class="status err">No values found in: ' + empty.map(function (f) { return esc(f[1]) + ' (' + esc(source.headers[m[f[0]]] || 'Column ' + (m[f[0]] + 1)) + ')'; }).join(', ') + '. If the cells hold formulas, open and save the file in Excel first so the calculated values are stored.</span>' : '') + '</p>' +
        '<div style="overflow:auto;max-height:260px;margin:6px 0 12px"><table><thead><tr>' + fields.map(function (f) { return '<th>' + esc(f[1]) + '</th>'; }).join('') + '</tr></thead><tbody>' +
        shown.map(function (r) { return '<tr>' + fields.map(function (f) { return '<td>' + esc(r[f[0]] == null ? '' : r[f[0]]) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table></div>';
    }
    $$('#rfqXlMap [data-xl]').forEach(function (sel) { sel.onchange = refreshXlPreview; });
    refreshXlPreview();
    $('#rfqXlCancel').onclick = function () { panel.hidden = true; S.xlPending = null; var existing = isChild ? S.xlChild : S.xl; info.textContent = existing ? existing.name + ' applied' : (isChild ? 'No sub-class Excel loaded.' : 'No main BOM Excel loaded.'); };
    $('#rfqXlApply').onclick = function () {
      var m = {}; $$('#rfqXlMap [data-xl]').forEach(function (sel) { if (sel.value !== '') m[sel.dataset.xl] = +sel.value; });
      if (m.part == null && m.desc == null) { toast('Choose the part number or description column.'); return; }
      var rows = RFQ_BOM_IMPORT.readRows(source, m);
      if (!rows.length) { toast('No BOM rows match the selected columns.'); return; }
      var workbook = { name: pend.name, rows: rows };
      if (isChild) S.xlChild = workbook; else S.xl = workbook;
      S.xlPending = null; panel.hidden = true;
      var res = applyExcel(false, workbook, isChild); if (!isChild) applyMainOperationMeasurements(); suggestAll(); render(); renderSubs();
      info.textContent = workbook.name + ' ? ' + res.updated + ' lines updated ? ' + res.added + ' lines added' + (S.main && S.main.operationReview ? ' ? Main drawing lengths need part assignment: ' + OP_LENGTHS.filter(function (f) { return S.main.operationReview.values[f[0]]; }).map(function (f) { var m = S.main.operationReview.values[f[0]]; return f[1] + ' ' + Number(m.value).toLocaleString('en-IN') + ' mm'; }).join(', ') : '');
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
    var rows = source.rows, updated = 0, added = 0, lastAt = new Map(), applied = new Set();
    var numbered = rows.some(function (r) { return /^\d+(\.\d+)+$/.test(r.item || ''); });
    var levels = rows.map(function (r) {
      var n = num(r.level), it = String(r.item || '');
      return Number.isInteger(n) && n >= 0 ? n : numbered && /^\d+(\.\d+)*$/.test(it) ? it.split('.').length : null;
    });
    var minLv = levels.reduce(function (min, level) { return level == null ? min : Math.min(min, level); }, Infinity);
    rows.forEach(function (r, i) {
      var depth = levels[i] == null ? null : levels[i] - minLv;
      var parent = null;
      if (r.parent && norm(r.parent) !== norm(r.part)) parent = S.lines.find(function (l) { return norm(l.partNo) === norm(r.parent); }) || null;
      if (!parent && !r.parent && depth > 0) parent = lastAt.get(depth - 1) || null;
      var identity = norm(r.part || r.desc);
      var matches = S.lines.filter(function (l) {
        return !applied.has(l.id) && (!parent || l.parentId === parent.id) &&
          (r.part ? norm(l.partNo) === identity : norm(l.desc) === identity);
      });
      var line = matches.find(function (l) { return r.item && String(l.sno) === r.item; }) || matches[0];
      var upd;
      if (line) { upd = new Set(line.updated || []); updated++; }
      else {
        if (!parent && childOnly && (depth == null || depth === 0)) { var assemblies = S.lines.filter(function (l) { return !l.parentId && (l.kind === 'ASSY' || /ASSY|ASSEMBLY/i.test((l.partNo || '') + ' ' + (l.desc || ''))); }); if (assemblies.length === 1) parent = assemblies[0]; }
        line = newLine({ src: 'excel', parentId: parent ? parent.id : null, level: parent ? parent.level + 1 : 0, partNo: r.part || '', desc: r.desc || '' });
        var tl = P.toLine({ partNo: r.part, desc: r.desc, size: r.size, qty: 1 });
        line.type = tl.type; line.thk = tl.thk || null; line.l = tl.l || null; line.b = tl.b || null; line.tubeLg = tl.tubeLg || null; line.drawingGrade = tl.grade || '';
        if (parent) insertAfterBranch(parent, [line]); else S.lines.push(line);
        upd = new Set(); added++;
      }
      applied.add(line.id);
      if (depth != null) {
        lastAt.forEach(function (_, level) { if (level > depth) lastAt.delete(level); });
        lastAt.set(depth, line);
      }
      var set = function (k, v, mark) {
        if (v === '' || v == null) return;
        line[k] = v;
        if (['thk', 'l', 'b'].includes(k)) line.dimensionSources = Object.assign({}, line.dimensionSources, { [k]: 'Excel BOM' });
        if (mark !== false) upd.add(k);
      };
      if (r.item !== undefined && r.item !== '') set('sno', r.item, false);
      var k = xlKind(r.kind);
      if (k) { line.kind = k; line.kindLocked = true; if (k !== 'BOP' && k !== 'ASSY') line.type = k === 'BAR' ? 'SECTION' : k; }
      if (r.desc && r.desc !== line.desc) set('desc', r.desc);
      if (num(r.qty) != null) set('qty', num(r.qty));
      if (r.material && line.gradeSrc !== 'user') { line.drawingGrade = P.findGrade(r.material) || r.material; line.grade = line.drawingGrade; line.gradeSrc = 'excel'; upd.add('grade'); }
      if (num(r.thk) != null) set('thk', num(r.thk));
      if (num(r.length) != null) { if (line.type === 'PLATE' || num(r.width) != null) set('l', num(r.length)); else set('tubeLg', num(r.length)); }
      if (num(r.width) != null) set('b', num(r.width));
      if (num(r.tubeLength) != null) set('tubeLg', num(r.tubeLength));
      if (r.size) { line.size = r.size; var sz = P.parseSize(r.size); if (sz) { if (sz.thk && !line.thk) set('thk', sz.thk); if (num(r.length) == null) set('l', sz.l); if (num(r.width) == null) set('b', sz.b); } }
      if (num(r.weight) != null && line.wtSrc !== 'user') { line.wt = num(r.weight); line.wtSrc = 'excel'; upd.add('wt'); }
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
  function suggest(line, kids) {
    kids = kids || childrenOf(line.id);
    if (!line.kindLocked) line.kind = M.classify(Object.assign({}, line, { children: kids }));
    var cust = customer(), ctx = { drawingMaterial: S.main && S.main.parsed.meta.material };
    var rec = M.recommendMaterial(cust, line, ctx);
    line.gradeAlt = rec.alternatives || [];
    if (line.gradeSrc !== 'user' && line.gradeSrc !== 'sub' && line.gradeSrc !== 'excel') {
      if (line.kind === 'BOP' || line.kind === 'ASSY') { line.grade = line.drawingGrade || ''; line.gradeSrc = line.drawingGrade ? 'drawing' : ''; line.gradeWhy = ''; }
      else if (M.realGrade(line.drawingGrade)) { line.grade = line.drawingGrade; line.gradeSrc = 'drawing'; line.gradeWhy = 'from drawing BOM'; }
      else { line.grade = rec.grade || ''; line.gradeSrc = rec.grade ? 'suggested' : ''; line.gradeWhy = rec.grade ? 'suggested: ' + rec.source : 'no history yet'; }
    } else if (line.gradeSrc === 'sub') line.gradeWhy = 'from sub drawing'; else if (line.gradeSrc === 'excel') line.gradeWhy = 'from Excel';
    var rr = M.recommendRate(cust, line);
    line.rateHist = rr.history ? 'last quoted Rs ' + fmt(rr.history.rate) + ' on ' + rr.history.date + (rr.history.customer ? ' (' + rr.history.customer + ')' : '') : '';
    line.lpp = window.RFQ_LPP ? RFQ_LPP.match(line) : null;
    if (line.rateSrc !== 'user' && line.rateSrc !== 'excel') {
      var hasKids = kids.length > 0;
      if (line.lpp && useLpp() && !(rr.ref && rr.ref.source === 'Manual master override' && !rr.weak) && !(line.kind === 'ASSY' && hasKids)) {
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
  function vehicleRate() { var rate = baseVal('R_VEH'); return Number.isFinite(rate) ? rate : 1.5; }
  function suggestAll() {
    var byParent = indexChildren(S.lines);
    for (var i = S.lines.length - 1; i >= 0; i--) suggest(S.lines[i], byParent.get(S.lines[i].id) || []);
  }

  /* ---------------- costing ---------------- */
  function params() { return { ca: baseVal('R_CA'), scrapRate: baseVal('R_SCRAP'), scrapRecovery: baseVal('R_SCRAPREC') }; }
  function compute(lines) {
    lines = lines || S.lines;
    var p = params(), res = {}, ext = {}, byParent = indexChildren(lines);
    lines.forEach(function (l) { var parent = l.parentId && ext[l.parentId]; ext[l.id] = (num(l.qty) || 0) * (parent == null ? 1 : parent); });
    for (var i = lines.length - 1; i >= 0; i--) {
      var l = lines[i], kids = byParent.get(l.id) || [], c;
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
    lines.forEach(function (l) {
      var c = res[l.id]; if (!c.leaf) return; t.leaves++;
      var extQty = Number(c.ext) || 0, rmWt = c.rmWt == null ? NaN : Number(c.rmWt), drawingWt = c.wt == null ? NaN : Number(c.wt);
      var cutMm = CORE.plasmaCut(l).cutMm, weldMm = Number(l.weldLengthMm), thk = Number(l.thk);
      // Same thickness the quotation sheet uses: the THK column, else the thickness read from the description / size.
      if (!(thk > 0) && typeof RFQ_QUOTE_OUTPUT !== 'undefined' && RFQ_QUOTE_OUTPUT.plasmaThickness) thk = Number(RFQ_QUOTE_OUTPUT.plasmaThickness(l));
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
  var BOM_PAGE_SIZE = 100;
  function pageRows(rows, page, name) {
    var last = Math.max(0, Math.ceil(rows.length / BOM_PAGE_SIZE) - 1);
    page = Math.max(0, Math.min(last, page || 0));
    var start = page * BOM_PAGE_SIZE, end = Math.min(rows.length, start + BOM_PAGE_SIZE);
    var controls = last ? '<nav class="subs-pg" aria-label="' + name + '"><button type="button" class="btn ghost sm" data-bom-page="' + (page - 1) + '"' + (!page ? ' disabled' : '') + '>Previous</button> Rows ' + (start + 1) + '–' + end + ' of ' + rows.length + ' <button type="button" class="btn ghost sm" data-bom-page="' + (page + 1) + '"' + (page === last ? ' disabled' : '') + '>Next</button></nav>' : '';
    return { rows: rows.slice(start, end), page: page, controls: controls };
  }
  function gradeList() { var g = new Set(); M.data().rm.forEach(function (r) { if (r.grade) g.add(r.grade); }); M.data().usage.forEach(function (u) { if (M.realGrade(u.grade)) g.add(u.grade); }); M.data().customers.forEach(function (c) { if (c.defaultGrade) g.add(c.defaultGrade); }); S.lines.forEach(function (l) { if (M.realGrade(l.grade)) g.add(l.grade); }); return Array.from(g).sort(); }
  function render() {
    var C = compute(), q = $('#rfqSearch').value.toLowerCase(), kf = $('#rfqKindFilter').value;
    var dl = document.getElementById('rfqGrades'); if (!dl) { dl = document.createElement('datalist'); dl.id = 'rfqGrades'; document.body.appendChild(dl); }
    dl.innerHTML = gradeList().map(function (g) { return '<option value="' + esc(g) + '">'; }).join('');
    var t = C.totals, counts = {}; S.lines.forEach(function (l) { counts[l.kind] = (counts[l.kind] || 0) + 1; });
    $('#rfqTiles').innerHTML = [['Lines', S.lines.length], ['Raw material lines', RM_KINDS.reduce(function (a, k) { return a + (counts[k] || 0); }, 0)], ['BOP lines', counts.BOP || 0], ['Sub-assemblies', counts.ASSY || 0], ['Updated from sub drg / Excel', S.lines.filter(function (l) { return l.updated && l.updated.length; }).length], ['Need input', t.missing]].map(function (x) { return '<div class="tile"><div class="k">' + x[0] + '</div><div class="v">' + x[1] + '</div></div>'; }).join('');
    var rows = S.lines.filter(function (l) { return (!kf || l.kind === kf) && (!q || (l.partNo + ' ' + l.desc + ' ' + l.grade).toLowerCase().indexOf(q) >= 0); });
    var page = pageRows(rows, S.tablePage, 'RFQ lines'); S.tablePage = page.page;
    var cell = function (l, f, val, cls, extra) {
      var u = (l.updated || []).indexOf(f) >= 0 ? ' upd' : '';
      var tip = ['thk', 'l', 'b'].includes(f) ? [(l.dimensionSources || {})[f], l.dimensionNote].filter(Boolean).join(' · ') : '';
      return '<input class="in ' + (cls || '') + u + '" data-f="' + f + '" data-id="' + l.id + '" value="' + esc(val == null ? '' : val) + '"' + (tip ? ' title="' + esc(tip) + '"' : '') + (extra || '') + '>';
    };
    var operationFields = function (line) {
      return '<div class="operation-fields">' + OP_LENGTHS.map(function (field) {
        var value = field[0] === 'cutLengthMm' ? CORE.plasmaCut(line).cutMm : line[field[0]];
        var step = field[0] === 'cutLengthMm' ? 'any' : '0.1';
        return '<label>' + field[1] + cell(line, field[0], value, 'num op-length', ' type="number" min="0" step="' + step + '"') + '</label>';
      }).join('') + '</div>';
    };
    var html = rows.length ? '<table><thead><tr><th>Item</th><th>Part no</th><th>Description</th><th>Kind</th><th>Material</th><th class="n">THK</th><th class="n">L / A</th><th class="n">B</th><th class="n">Length</th><th class="n">Qty / assy</th><th class="n">Qty / set</th><th class="n">Wt / pc kg</th><th class="n">Rate</th><th class="n lpp-h" title="From the SAP purchase register - cannot be edited">Last purchase 🔒</th><th class="n">Cost / pc</th><th class="n">Amount / set</th><th></th></tr></thead><tbody>' + page.rows.map(function (l) {
      var c = C.rows[l.id], kids = !c.leaf, isRm = RM_KINDS.indexOf(l.kind) >= 0, needRate = c.leaf && c.unit == null;
      var srcChip = l.src === 'main' ? 'Main' + (l.page ? ' p.' + l.page : '') : l.src === 'sub-bom' ? 'Sub BOM' : l.src === 'excel' ? 'Excel' : 'Manual';
      var gradeCls = l.gradeSrc === 'suggested' ? 'sug' : (isRm && !l.grade ? 'miss' : '');
      var rateCls = l.rateSrc === 'suggested' ? 'num sug' : 'num' + (needRate && !kids ? ' miss' : '');
      var wtPh = c.wt != null && (l.wt == null || l.wt === '') ? ' placeholder="' + fmt(c.wt, 3) + '"' : '';
      return '<tr class="' + (kids ? 'assy' : '') + (l.level ? ' child' : '') + '">' +
        '<td class="tree">' + '<span class="lv" style="width:' + (l.level * 14) + 'px"></span>' + (l.level ? '↳ ' : '') + esc(l.sno) + '</td>' +
        '<td>' + cell(l, 'partNo', l.partNo, 'mono') + '</td>' +
        '<td>' + cell(l, 'desc', l.desc) + '<small><span class="chip src">' + esc(srcChip) + '</span>' + (l.subDrg ? ' <span class="chip ok">Sub drg: ' + esc(l.subDrg.drgNo || l.subDrg.name) + (l.subDrg.rev ? ' r' + esc(l.subDrg.rev) : '') + '</span>' : '') + '</small>' + operationFields(l) + '</td>' +
        '<td><select class="in" data-f="kind" data-id="' + l.id + '">' + KINDS.map(function (k) { return '<option' + (k === l.kind ? ' selected' : '') + '>' + k + '</option>'; }).join('') + '</select></td>' +
        '<td>' + (l.kind === 'BOP' || kids ? '<small>' + (l.kind === 'BOP' ? 'bought-out' : 'see child parts') + '</small>' : cell(l, 'grade', l.grade, gradeCls, ' list="rfqGrades"') + '<small class="' + (l.gradeSrc === 'suggested' ? 'why' : '') + '">' + esc(l.gradeWhy || '') + (l.gradeAlt && l.gradeAlt.length && l.gradeSrc === 'suggested' ? ' · also: ' + esc(l.gradeAlt.join(', ')) : '') + '</small>') + '</td>' +
        '<td>' + (isRm ? cell(l, 'thk', l.thk, 'num') : '') + '</td><td>' + (isRm ? cell(l, 'l', l.l, 'num') : '') + '</td><td>' + (isRm ? cell(l, 'b', l.b, 'num') : '') + '</td><td>' + (isRm && l.kind !== 'PLATE' ? cell(l, 'tubeLg', l.tubeLg, 'num') : '') + '</td>' +
        '<td>' + cell(l, 'qty', l.qty, 'num') + '</td><td class="calc n">' + fmt(c.ext, 0) + '</td>' +
        '<td>' + (l.kind === 'BOP' ? '' : kids ? '<span class="calc">' + fmt(c.wt, 3) + '</span>' : cell(l, 'wt', l.wt, 'num' + (isRm && c.wt == null ? ' miss' : ''), wtPh) + '<small>' + esc(l.wt != null && l.wt !== '' ? l.wtSrc : c.wtSrc) + '</small>') + '</td>' +
        '<td>' + (kids ? '<small>' + esc(l.rateWhy || '') + '</small>' : cell(l, 'rate', l.rate == null ? '' : Math.round(l.rate * 100) / 100, rateCls) + '<small class="' + (l.rateSrc === 'suggested' ? 'why' : '') + '">' + (l.kind === 'BOP' || l.kind === 'ASSY' ? 'Rs/pc · ' : 'Rs/kg · ') + esc(l.rateWhy || '') + (l.rateHist ? ' · ' + esc(l.rateHist) : '') + '</small>') + '</td>' +
        '<td class="lpp-c">' + (kids ? '' : l.lpp ? '<b>' + fmt(l.lpp.price) + '</b><small' + (l.lpp.old ? ' class="due-late"' : '') + '>' + esc(RFQ_LPP.show(l.lpp.date) + ' · ' + l.lpp.vendor + (l.lpp.branch ? ' · ' + l.lpp.branch.replace('UNIT ', 'U') : '')) + '</small><small title="' + esc(l.lpp.desc + (l.lpp.avg12 != null ? ' · 12-month avg Rs ' + l.lpp.avg12 + ' · min ' + l.lpp.min12 + ' max ' + l.lpp.max12 : '') + (l.lpp.prev ? ' · previous Rs ' + l.lpp.prev : '')) + '">' + esc(l.lpp.item) + (l.lpp.prev ? ' · prev ' + fmt(l.lpp.prev) : '') + '</small>' : '<small class="note">no purchase found</small>') + '</td>' +
        '<td class="calc n">' + fmt(c.unit) + (c.missing ? '<small>' + c.missing + ' child missing</small>' : '') + '</td><td class="calc n net">' + (c.unit == null ? '' : fmt(c.unit * c.ext)) + '</td>' +
        '<td><button class="x" data-del="' + l.id + '" title="Delete line" aria-label="Delete line">×</button>' + (kids || l.kind === 'ASSY' ? '<button class="btn ghost sm" data-addchild="' + l.id + '" type="button">+ child</button>' : '') + '</td></tr>';
    }).join('') + '</tbody></table>' : '<div class="empty">' + (S.lines.length ? 'No lines match the filter.' : 'Upload the main drawing, or load a BOM from Excel, or add lines manually.') + '</div>';
    $('#rfqTable').innerHTML = page.controls + html;
    if (window.RFQ_BOMFMT) setTimeout(function () { try { RFQ_BOMFMT.render(); } catch (e) { if (window.console) console.error(e); } }, 0);
    var tile = function (k, v, main) { return '<div class="tile' + (main ? ' main' : '') + '"><div class="k">' + k + '</div><div class="v">' + v + '</div></div>'; };
    $('#rfqSummary').innerHTML = tile('Weight / set (kg)', fmt(t.wt)) + tile('Raw material / set (net of scrap)', fmt(t.rm, 0)) + tile('Bought-out / set', fmt(t.bop, 0)) + (t.other ? tile('Sub-assy priced / set', fmt(t.other, 0)) : '') + tile('Conversion / set', fmt(t.conv, 0)) + tile('Default process costs / set', fmt(t.process, 0)) + tile('Mark-ups (' + fmt(t.markupPct * 100, 1) + '%)', fmt(t.markup, 0)) + tile('Price / set (Rs)', fmt(t.price, 0), true) + tile('Lot of ' + t.lot + ' (Rs)', fmt(t.lotTotal, 0)) + (t.usd ? tile('Price / set (USD)', fmt(t.usd, 0)) : '');
    var priceReady = BASE_PRICE.rows.length >= BASE_PRICE.minCount;
    $('#rfqStatus').textContent = !priceReady ? 'Base Price Master is unavailable or incomplete. Quotation export is disabled until the pricing data is restored.' : S.lines.length ? (t.missing ? t.missing + ' line(s) still need a weight or rate; they are left out of the price until filled.' : 'All lines priced.') + ' Cutting and welding costs require drawing-derived lengths. Bending and machining values are included only when the drawing provides usable operation data and an approved pricing rule exists. Inspection uses the Base Price Master rate per set.' : '';
    $('#rfqExport').disabled = !S.lines.length || !priceReady;
    bindTable();
    renderBomDocs();
    document.dispatchEvent(new CustomEvent('rfq-rendered'));
  }
  var pending = false;
  function later() { if (pending) return; pending = true; setTimeout(function () { pending = false; render(); renderSubs(); }, 0); }
  /* one edit on a line (used by the RFQ table and by the BOM in our format) */
  function applyEdit(id, f, raw) {
    var l = byId(id); if (!l) return; var v = String(raw == null ? '' : raw).trim();
        if (['thk', 'l', 'b', 'tubeLg', 'qty', 'wt', 'rate', 'cutLengthMm', 'bendLengthMm', 'weldLengthMm', 'machiningLengthMm'].indexOf(f) >= 0) v = v === '' ? null : num(v);
    l[f] = v;
    if (['thk', 'l', 'b'].includes(f)) l.dimensionSources = Object.assign({}, l.dimensionSources, { [f]: 'manual' });
    if (['cutLengthMm', 'bendLengthMm', 'weldLengthMm', 'machiningLengthMm'].indexOf(f) >= 0) { l.operationSources = l.operationSources || {}; l.operationSources[f] = v == null ? '' : 'manual'; }
    if (f === 'grade') { l.gradeSrc = v ? 'user' : ''; l.gradeWhy = v ? 'entered' : ''; if (l.rateSrc === 'suggested') l.rateSrc = ''; }
    if (f === 'rate') { l.rateSrc = v == null ? '' : 'user'; l.rateWhy = v == null ? '' : 'entered'; }
    if (f === 'wt') l.wtSrc = v == null ? '' : 'user';
    if (f === 'kind') { l.kindLocked = true; if (RM_KINDS.indexOf(v) >= 0 && v !== 'OTHER') l.type = v === 'BAR' ? 'SECTION' : v; if (l.rateSrc === 'suggested') l.rateSrc = ''; if (l.gradeSrc === 'suggested') l.gradeSrc = ''; }
    if (f === 'desc' && !l.kindLocked) { var tl = P.toLine({ partNo: l.partNo, desc: v, qty: 1 }); l.type = tl.type; ['thk', 'l', 'b', 'tubeLg'].forEach(function (k) { if (l[k] == null && tl[k]) l[k] = tl[k]; }); if (l.rateSrc === 'suggested') l.rateSrc = ''; }
    if (f === 'thk' && l.rateSrc === 'suggested') l.rateSrc = '';
    suggest(l); var p = l.parentId && byId(l.parentId); if (p) suggest(p);
  }
  function deleteLine(id, noAsk) { var l = byId(id); if (!l) return false; var n = descendants(l.id).length; if (!noAsk && n && !confirm('Delete this line and its ' + n + ' child line(s)?')) return false; removeLines([l]); refreshSubLinks('line deleted'); suggestAll(); render(); renderSubs(); return true; }
  function addLine(parentId, fields) {
    var p = parentId && byId(parentId), c;
    if (p) { c = newLine(Object.assign({ parentId: p.id, level: p.level + 1, sno: childrenOf(p.id).length + 1, src: 'manual' }, fields || {})); insertAfterBranch(p, [c]); }
    else { c = newLine(Object.assign({ sno: S.lines.filter(function (l) { return !l.parentId; }).length + 1, src: 'manual' }, fields || {})); S.lines.push(c); }
    if (fields && fields.kind) c.kindLocked = true;
    suggestAll(); render(); return c.id;
  }
  function bindTable() {
    $$('#rfqTable [data-bom-page]').forEach(function (b) { b.onclick = function () { S.tablePage = Number(b.dataset.bomPage); render(); }; });
    $$('#rfqTable [data-f]').forEach(function (el) {
      el.onchange = function () {
        applyEdit(el.dataset.id, el.dataset.f, el.value);
        later();
      };
    });
    $$('#rfqTable [data-del]').forEach(function (b) { b.onclick = function () { deleteLine(b.dataset.del); }; });
    $$('#rfqTable [data-addchild]').forEach(function (b) { b.onclick = function () { var p = byId(b.dataset.addchild); var c = newLine({ parentId: p.id, level: p.level + 1, sno: childrenOf(p.id).length + 1 }); insertAfterBranch(p, [c]); suggestAll(); render(); }; });
  }

  /* ---------------- quotation output ---------------- */
  function cleanRev(v) { var t = String(v == null ? '' : v).trim().replace(/^REV\.?\s*/i, ''); return /^[A-Z0-9]{1,4}$/i.test(t) ? t.toUpperCase() : ''; }
  function rfqMeta() { var m = S.main && S.main.parsed.meta || S.restored || {}; return { customer: customer(), rfqNo: $('#rfqNo').value.trim(), date: $('#rfqDate').value, drgNo: (S.bomL1 && S.bomL1.part) || m.drgNo || '', title: (S.bomL1 && S.bomL1.desc) || m.title || '', rev: cleanRev(m.rev), mainFile: S.main ? S.main.name : (S.restored && S.restored.mainFile) || '' }; }
  var HEAD = ['Level', 'Item', 'Part no', 'Description', 'Kind', 'Material', 'Material source', 'THK', 'L / A', 'B', 'Length', 'Qty / assy', 'Qty / set', 'Wt / pc (kg)', 'RM wt / pc (kg)', 'Rate', 'Rate source', 'Cost / pc', 'Amount / set', 'Priced in total', 'Drawing reference', 'Operation lengths (mm)'];
  function operationLengthSummary(l) {
    var cut = CORE.plasmaCut(l), sources = l.operationSources || {};
    return OP_LENGTHS.map(function (f) {
      var value = f[0] === 'cutLengthMm' ? cut.cutMm : Number(l[f[0]]);
      var source = f[0] === 'cutLengthMm' && cut.profile ? 'DXF profile: ' + cut.profile.source : sources[f[0]];
      return value > 0 ? f[1].replace(' mm', '') + ': ' + value.toLocaleString('en-IN') + (source ? ' [' + source + ']' : '') : '';
    }).filter(Boolean).join(' · ');
  }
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
    var rec = M.learn({ customer: c.name, rfqNo: meta.rfqNo, mainDrg: meta.drgNo, total: t.price, record: { status: draft ? 'In costing' : 'Quoted', date: meta.date, dueDate: $('#rfqDue').value, owner: $('#rfqOwner').value.trim(), title: meta.title, rev: meta.rev, mainFile: meta.mainFile, lot: t.lot, weight: t.wt, rm: t.rm, bop: t.bop + t.other, conv: t.conv, markup: t.markup, markupPct: t.markupPct, price: t.price, lotTotal: t.lotTotal, missing: t.missing, quoteAmend: (S.quoteDetails && S.quoteDetails.amend) || '', grades: grades, kinds: kinds, subDrawings: S.subs.filter(function (x) { return x.status === 'matched'; }).length, snapshot: { lines: snapLines, conv: num($('#rfqConv').value) || 0, meta: meta, basePrice: BASE_PRICE.rows.length ? captureBasePrice() : S.basePriceSnapshot, quotationDetails: S.quoteDetails, files: fileSnapshot() } },
      lines: S.lines.filter(function (l) { return C.rows[l.id].leaf; }).map(function (l) { return { kind: l.kind, grade: l.grade, partNo: l.partNo, desc: l.desc, thk: l.thk, rate: l.rate, unitCost: C.rows[l.id].unit }; }) });
    $('#rfqNo').value = rec.rfqNo;
    snapshotUploads(rec);
    fillCustomerList(); customerHint();
    toast('Saved ' + rec.rfqNo + ' to the RFQ register (' + rec.status + ') and ' + c.name + '\u2019s material and price history.' + (wtFlags.length ? ' Check: ' + wtFlags.length + ' plate(s) where the BOM weight differs from L x B x T by more than 10% (' + wtFlags.slice(0, 5).map(function (l) { return l.partNo || l.desc; }).join(', ') + ').' : ''));
    if (wtFlags.length) $('#rfqStatus').textContent = 'Weight check: ' + wtFlags.map(function (l) { var calc = num(l.l) * num(l.b) * num(l.thk) * 7.85e-6; return (l.partNo || l.desc) + ' BOM ' + num(l.bomWt) + ' kg vs ' + calc.toFixed(2) + ' kg'; }).join(' · ') + '. Confirm the BOM weights or the plate sizes.';
    document.dispatchEvent(new CustomEvent('rfq-saved'));
    return rec;
  }
  function restore(rec) {
    var snap = rec.snapshot; if (!snap) { toast('This RFQ was saved without its lines.'); return; }
    if (S.lines.length && !confirm('Open ' + rec.rfqNo + '? The lines on the RFQ screen will be replaced.')) return;
    S.main = null; S.subs = []; S.dxfs = []; S.xl = null; S.xlChild = null; S.bomL1 = null; S.setMains = null; S.restored = snap.meta || {}; S.basePriceSnapshot = snap.basePrice || null; S.quoteDetails = snap.quotationDetails || null;
    S.lines = snap.lines.map(function (l) { return Object.assign({}, l); });
    S.tablePage = S.bomPage = 0;
    if (snap.files) { S.restored = Object.assign({}, S.restored, { fileRef: snap.files.main || null }); S.subs = restoredSubs(snap.files); S.uploadIds = (snap.files.uploadIds || []).slice(); } else S.uploadIds = [];
    $('#rfqCustomer').value = rec.customer; $('#rfqNo').value = rec.rfqNo; $('#rfqDate').value = rec.date || ''; $('#rfqDue').value = rec.dueDate || ''; $('#rfqOwner').value = rec.owner || ''; $('#rfqLot').value = rec.lot || 1; $('#rfqConv').value = snap.conv || 0;
    $('#rfqMainInfo').innerHTML = '<b>' + esc(S.restored.drgNo || rec.mainDrg || rec.rfqNo) + '</b>' + (S.restored.rev ? ' · Rev ' + esc(S.restored.rev) : '') + (S.restored.title ? ' · ' + esc(S.restored.title) : '') + '<br>Opened from the RFQ register (saved ' + esc(rec.savedDate || '') + '). Upload the drawings again only if they changed.' + (snap.files && snap.files.main ? fileActions('main') : '');
    renderSetMains();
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
      if (r.source === 'Base price template') {
        var rate = BASE_PRICE.getValue(r.code), vehicle = BASE_PRICE.getValue('R_VEH');
        r = Object.assign({}, r);
        if (Number.isFinite(rate)) r.rate = rate;
        if (table === 'rm' && Number.isFinite(vehicle)) r.vehicle = vehicle;
      }
      return '<tr>' + cols.map(function (c) { var v = r[c[0]] == null ? '' : r[c[0]]; if (Array.isArray(c[3])) return '<td><select class="in" data-mt="' + table + '" data-rid="' + r.id + '" data-k="' + c[0] + '">' + c[3].map(function (o) { return '<option' + (o === v ? ' selected' : '') + '>' + o + '</option>'; }).join('') + '</select></td>'; return '<td><input class="in' + (c[3] === 'n' ? ' num' : '') + '" style="min-width:' + c[2] * 9 + 'px" data-mt="' + table + '" data-rid="' + r.id + '" data-k="' + c[0] + '" value="' + esc(v) + '"' + (c[0] === 'defaultGrade' || c[0] === 'grade' ? ' list="rfqGrades"' : '') + '>' + (c[0] === 'name' && r.source ? '' : '') + '</td>'; }).join('') + '<td><button class="x" data-mdel="' + table + '" data-rid="' + r.id + '" aria-label="Delete">×</button>' + (r.updatedBy ? '<small>' + esc(String(r.updatedBy).replace(/^.*\\/, '')) + '</small>' : '') + '</td></tr>';
    }).join('') + '</tbody></table>' : '<div class="empty">No records yet.</div>';
  }
  function commitMasterField(el) {
    var table = el.dataset.mt, field = el.dataset.k, rec = M.data()[table].find(function (x) { return x.id === el.dataset.rid; });
    if (!rec) return;
    var value = el.value.trim(), rateField = field === 'rate' || field === 'vehicle';
    var replacement = ['rate', 'vehicle', 'thkMin', 'thkMax'].includes(field) ? (value === '' ? null : num(value)) : (field === 'name' ? value.toUpperCase() : value);
    if (rec[field] === replacement && (!rateField || rec.source !== 'Base price template' || el.value === el.defaultValue)) return;
    rec[field] = replacement;
    if (rateField) {
      rec.date = M.today();
      if (rec.source === 'Base price template') {
        var otherField = field === 'rate' ? 'vehicle' : 'rate';
        var live = BASE_PRICE.getValue(otherField === 'rate' ? rec.code : 'R_VEH');
        if ((table === 'rm' || otherField === 'rate') && Number.isFinite(live)) rec[otherField] = live;
      }
      rec.source = 'Manual master override';
    }
    M.save();
    return table;
  }
  function editingMasters() {
    var el = document.activeElement;
    return el && /INPUT|SELECT|TEXTAREA/.test(el.tagName) && el.closest('#mastersPanel');
  }
  window.addEventListener('pagehide', function () {
    var el = document.activeElement;
    if (el && el.matches('input[data-mt="rm"], input[data-mt="bop"]') && el.value !== el.defaultValue) commitMasterField(el);
  });
  function renderMasters() {
    var d = M.data();
    $('#mCounts').innerHTML = [['Customers', d.customers.length], ['Raw materials', d.rm.length], ['BOP items', d.bop.length], ['Material usage records', d.usage.length], ['Price history records', d.prices.length], ['RFQs saved', d.rfqs.length]].map(function (x) { return '<div class="tile"><div class="k">' + x[0] + '</div><div class="v">' + x[1] + '</div></div>'; }).join('');
    mTable('customers', '#mCustomers'); mTable('rm', '#mRm'); mTable('bop', '#mBop');
    var agg = {}; d.usage.forEach(function (u) { var k = u.customer + '|' + u.kind + '|' + u.grade; if (!agg[k]) agg[k] = { customer: u.customer, kind: u.kind, grade: u.grade, n: 0, last: '' }; agg[k].n++; if (String(u.date) > agg[k].last) agg[k].last = String(u.date); });
    var a = Object.values(agg).sort(function (x, y) { return String(x.customer).localeCompare(String(y.customer)) || y.n - x.n; });
    $('#mUsage').innerHTML = a.length ? '<table><thead><tr><th>Customer</th><th>Part type</th><th>Material grade</th><th class="n">Times used</th><th>Last used</th></tr></thead><tbody>' + a.map(function (x) { return '<tr><td>' + esc(x.customer) + '</td><td>' + esc(x.kind) + '</td><td>' + esc(x.grade) + '</td><td class="n">' + x.n + '</td><td>' + esc(x.last) + '</td></tr>'; }).join('') + '</tbody></table>' : '<div class="empty">History builds up when you press “Save to customer history” on the RFQ screen.</div>';
    $$('#mastersPanel [data-mt]').forEach(function (el) {
      el.onchange = async function () {
        var table = commitMasterField(el);
        if (!table) return;
        if ((table === 'rm' || table === 'bop') && M.status().shared) {
          if (!await M.flush()) {
            toast('Pricing master change is pending. Sync will retry when the server is available.');
            return;
          }
          toast('Pricing master saved.');
        }
        fillCustomerList(); if (!editingMasters()) renderMasters(); refreshRfq();
      };
    });
    $$('#mastersPanel [data-mdel]').forEach(function (b) { b.onclick = function () { var list = M.data()[b.dataset.mdel], idx = list.findIndex(function (x) { return x.id === b.dataset.rid; }), r = list[idx]; if (!r || !confirm('Delete ' + (r.name || r.code || r.desc || 'this record') + '?')) return; list.splice(idx, 1); M.save(); fillCustomerList(); renderMasters(); refreshRfq(); }; });
    renderBasePrice();
  }
  function basePriceCanEdit() { var u = M.me(); return !!u && u.canEditBasePrice; }
  var bpDraft = {}, bpSaving = false, bpDraftKey = '';
  function readBasePriceDraft() {
    var user = M.me();
    var key = user && user.username ? 'rfq.base-price.draft:' + location.pathname + ':' + user.username : '';
    if (key === bpDraftKey) return;
    bpDraftKey = key;
    var saved;
    try { if (key) saved = JSON.parse(sessionStorage.getItem(key)); } catch (e) { /* Storage is optional. */ }
    bpDraft = (saved && saved.values) || {};
    $('#basePriceReason').value = (saved && saved.reason) || '';
  }
  function rememberBasePriceDraft() {
    if (!bpDraftKey) return;
    try {
      var reason = $('#basePriceReason').value;
      if (Object.keys(bpDraft).length || reason) sessionStorage.setItem(bpDraftKey, JSON.stringify({ values: bpDraft, reason: reason }));
      else sessionStorage.removeItem(bpDraftKey);
    } catch (e) { /* The in-memory draft remains available. */ }
  }
  function bpDisplay(r) { return r.unit === '%' ? (Number(r.rate) * 100).toLocaleString('en-IN', { maximumFractionDigits: 6 }) + '%' : Number(r.rate).toLocaleString('en-IN', { maximumFractionDigits: 8 }); }
  var bpHistoryKey = '';
  // Change history of one Base Price parameter. The panel sits below the long parameter table, so it is scrolled into
  // view when opened, shows a loading / error state of its own (a toast alone is easy to miss) and can be closed.
  async function showBasePriceHistory(key, scroll) {
    var box = $('#basePriceHistory'); if (!box) return;
    bpHistoryKey = key;
    var row = (window.BASE_PRICE && BASE_PRICE.rows || []).find(function (r) { return r.parameterName === key; }) || {};
    var fmtVal = function (v, none) { if (v == null || v === '') return '<span class="note">— ' + (none || '') + '</span>'; var n = Number(v); if (!Number.isFinite(n)) return esc(v == null ? '' : v); return esc(row.unit === '%' ? (n * 100).toLocaleString('en-IN', { maximumFractionDigits: 6 }) + '%' : n.toLocaleString('en-IN', { maximumFractionDigits: 8 })); };
    var head = '<div class="hd" style="padding:0"><h3>Change history \u00b7 ' + esc(key) + (row.itemDescription ? ' <span class="note">' + esc(row.itemDescription) + '</span>' : '') + '</h3><button class="btn ghost sm" id="basePriceHistoryClose" type="button">Close</button></div>';
    var wire = function () { var c = $('#basePriceHistoryClose'); if (c) c.onclick = function () { bpHistoryKey = ''; box.innerHTML = ''; }; };
    box.innerHTML = head + '<p class="note">Loading history\u2026</p>'; wire();
    if (scroll && box.scrollIntoView) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    try {
      var list = await BASE_PRICE.history(key);
      if (bpHistoryKey !== key) return;   // another parameter was opened meanwhile
      box.innerHTML = head + '<p class="note">Current value: <b>' + fmtVal(row.rate) + '</b> ' + esc(row.unit || '') + ' \u00b7 last updated by ' + esc(row.updatedBy || 'System defaults') + (row.updatedAt ? ' on ' + esc(new Date(row.updatedAt).toLocaleString()) : '') + '</p>' +
        (list.length ? '<div class="scroll"><table><thead><tr><th>Changed</th><th>By</th><th class="n">Previous</th><th class="n">New</th><th>Reason</th><th>Version</th></tr></thead><tbody>' + list.map(function (x) {
          return '<tr><td>' + esc(x.modifiedAt ? new Date(x.modifiedAt).toLocaleString() : '') + '</td><td>' + esc(x.modifiedBy) + '</td><td class="n">' + fmtVal(x.previousValue, '(added)') + '</td><td class="n">' + fmtVal(x.newValue, '(removed)') + '</td><td>' + esc(x.reason) + '</td><td>' + esc(x.version) + '</td></tr>'; }).join('') + '</tbody></table></div>'
          : '<p class="note">No changes recorded since the default value was loaded.</p>');
      wire();
    } catch (e) {
      if (bpHistoryKey !== key) return;
      box.innerHTML = head + '<p class="note" style="color:var(--bad,#b00020)">Could not load the history: ' + esc(e.message || e) + '</p>'; wire();
    }
  }
  function renderBasePrice() {
    if (!window.BASE_PRICE || !$('#basePriceEditor')) return;
    readBasePriceDraft();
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
    $('#basePriceAdd').hidden = !canEdit;
    $('#bpAddCategories').innerHTML = categories.map(function (c) { return '<option value="' + esc(c) + '">'; }).join('');
    var groups = categories.filter(function (c) { return !category || c === category; });
    $('#basePriceEditor').innerHTML = filtered.length ? groups.map(function (c) {
      var part = filtered.filter(function (r) { return r.category === c; }); if (!part.length) return '';
      return '<h3 class="sub-h">' + esc(c) + '</h3><table><thead><tr><th>No.</th><th>Item description</th><th>Parameter</th><th class="n">Rate / value</th><th>Unit</th><th>Remarks / source</th><th>Last updated by</th><th>Last updated</th><th>Action</th></tr></thead><tbody>' +
        part.map(function (r) { var value = Object.prototype.hasOwnProperty.call(bpDraft, r.parameterName) ? bpDraft[r.parameterName] : (r.unit === '%' ? (Number(r.rate) * 100) : r.rate);
          return '<tr><td class="n">' + esc(r.serialNumber) + '</td><td>' + esc(r.itemDescription) + '</td><td><code>' + esc(r.parameterName) + '</code></td><td class="n">' +
            (canEdit ? '<input class="in num bp-rate" data-bp-key="' + esc(r.parameterName) + '" type="number" min="0" step="any" value="' + esc(value) + '"' + (bpSaving ? ' disabled' : '') + '>' : esc(bpDisplay(r))) +
            '</td><td>' + esc(r.unit) + '</td><td>' + esc(r.remarks) + '</td><td>' + esc(r.updatedBy || 'System defaults') + '</td><td>' + esc(r.updatedAt ? new Date(r.updatedAt).toLocaleString() : '') + '</td><td>' +
            (canEdit ? '<button class="btn ghost sm" data-bp-history="' + esc(r.parameterName) + '" type="button">History</button>' +
              (r.userAdded ? ' <button class="btn ghost sm" data-bp-remove="' + esc(r.parameterName) + '" type="button">Remove</button>' : '') : 'Read only') + '</td></tr>';
        }).join('') + '</tbody></table>';
    }).join('') : '<div class="empty">No Base Price parameters match this search.</div>';
    $$('#basePriceEditor .bp-rate').forEach(function (el) {
      var key = el.dataset.bpKey;
      el.oninput = function () {
        bpDraft[key] = el.value;
        rememberBasePriceDraft();
        $$('#basePriceEditor .bp-rate').forEach(function (x) { if (x.dataset.bpKey === key && x !== el) x.value = el.value; });
      };
    });
    $$('#basePriceEditor [data-bp-history]').forEach(function (b) { b.onclick = function () { showBasePriceHistory(b.dataset.bpHistory, true); }; });
    $$('#basePriceEditor [data-bp-remove]').forEach(function (b) {
      b.onclick = async function () {
        var key = b.dataset.bpRemove, reason = $('#basePriceReason').value.trim();
        if (reason.length < 3) { toast('Enter a reason for the pricing change (at least 3 characters) before removing ' + key + '.'); $('#basePriceReason').focus(); return; }
        if (!confirm('Remove ' + key + ' from the Base Price Master? Workbooks generated after this will no longer list it on RATES.')) return;
        try { await BASE_PRICE.remove(key, reason); delete bpDraft[key]; rememberBasePriceDraft(); toast(key + ' removed from the Base Price Master.'); }
        catch (e) { toast(e.message); }
        renderBasePrice();
      };
    });
    // keep an already-open history panel in step with the table (it lives outside the re-rendered editor)
    if (bpHistoryKey && !$('#basePriceHistory').innerHTML) showBasePriceHistory(bpHistoryKey, false);
  }
  $('#basePriceSearch').oninput = renderBasePrice; $('#basePriceCategory').onchange = renderBasePrice;
  // "Add price / cost parameter" panel: live preview, field-level validation (shown after the first attempt), and the
  // new row highlighted in the table once saved.
  var bpAddFields = ['bpAddKey', 'bpAddDesc', 'bpAddRate', 'bpAddUnit', 'bpAddCategory', 'bpAddRemarks', 'bpAddReason'], bpAddTried = false;
  function bpAddRead() {
    var val = function (id) { return $('#' + id).value.trim(); };
    var v = { key: val('bpAddKey').toUpperCase(), desc: val('bpAddDesc'), rateText: val('bpAddRate'), unit: val('bpAddUnit'), category: val('bpAddCategory'), remarks: val('bpAddRemarks'), reason: val('bpAddReason') }, errors = {};
    if (!v.key) errors.bpAddKey = 'Enter a parameter code.';
    else if (!/^[A-Z][A-Z0-9_]{0,31}$/.test(v.key)) errors.bpAddKey = 'The code must start with a letter and use only A-Z, 0-9 and _.';
    else if (BASE_PRICE.rows.some(function (r) { return r.parameterName === v.key; })) errors.bpAddKey = v.key + ' already exists. Change its value in the table above instead.';
    if (!v.desc) errors.bpAddDesc = 'Enter an item description.';
    v.rate = Number(v.rateText);
    if (v.rateText === '' || !Number.isFinite(v.rate) || v.rate < 0) errors.bpAddRate = 'Enter a rate / value of 0 or more.';
    else if (v.unit === '%' && v.rate > 100) errors.bpAddRate = 'A percentage cannot be more than 100.';
    if (v.reason.length < 3) errors.bpAddReason = 'Enter a reason of at least 3 characters.';
    return { v: v, errors: errors };
  }
  function bpAddPaint() {
    var r = bpAddRead(), v = r.v, show = bpAddTried;
    bpAddFields.forEach(function (id) { var el = $('#' + id); if (show && r.errors[id]) el.setAttribute('aria-invalid', 'true'); else el.removeAttribute('aria-invalid'); });
    var msgs = Object.keys(r.errors).map(function (k) { return r.errors[k]; });
    $('#bpAddErr').hidden = !(show && msgs.length); $('#bpAddErr').textContent = show && msgs.length ? msgs.join(' ') : '';
    $('#bpAddKeyHint').textContent = v.key && r.errors.bpAddKey && /exists/.test(r.errors.bpAddKey) ? r.errors.bpAddKey : 'Letters, digits and _ · starts with a letter';
    $('#bpAddUnitHint').textContent = v.unit === '%' ? 'Saved as ' + (Number.isFinite(v.rate) ? (v.rate / 100).toLocaleString('en-IN', { maximumFractionDigits: 8 }) : '…') + ' (fraction)' : 'For %, enter 2 for 2%';
    var any = v.key || v.desc || v.rateText;
    $('#bpAddPreview').innerHTML = any ? '<span class="k">Preview</span><code>' + esc(v.key || 'CODE') + '</code><span>' + esc(v.desc || 'Item description') + '</span><span class="v">' + esc(v.rateText === '' ? '—' : Number(v.rateText).toLocaleString('en-IN', { maximumFractionDigits: 8 })) + ' ' + esc(v.unit) + '</span><span class="note">' + esc(v.category || 'E. ADDED PARAMETERS') + ' · RATES sheet</span>' : '';
    return r;
  }
  function bpAddReset() {
    bpAddFields.forEach(function (id) { $('#' + id).value = ''; });
    bpAddTried = false; bpAddPaint();
  }
  bpAddFields.forEach(function (id) { $('#' + id).addEventListener('input', bpAddPaint); });
  $('#bpAddClear').onclick = function () { bpAddReset(); $('#bpAddKey').focus(); };
  $('#basePriceAdd').addEventListener('toggle', function () { if (this.open) setTimeout(function () { $('#bpAddKey').focus(); }, 0); });
  $('#bpAddForm').onsubmit = async function (ev) {
    ev.preventDefault();
    if (bpSaving || !basePriceCanEdit()) return;
    bpAddTried = true;
    var r = bpAddPaint(), first = bpAddFields.find(function (id) { return r.errors[id]; });
    if (first) { $('#' + first).focus(); return; }
    var v = r.v, btn = $('#bpAddSave');
    try {
      bpSaving = true; btn.disabled = true; btn.textContent = 'Adding…';
      await BASE_PRICE.add({ parameterName: v.key, itemDescription: v.desc, category: v.category, rate: v.unit === '%' ? Number((v.rate / 100).toFixed(8)) : v.rate, unit: v.unit, remarks: v.remarks }, v.reason);
      bpAddReset();
      toast(v.key + ' added to the Base Price Master. New quotation workbooks list it on the RATES sheet.');
      bpSaving = false; renderBasePrice();
      var cell = $('#basePriceEditor [data-bp-key="' + v.key + '"]'), row = cell && cell.closest('tr');
      if (row) { row.classList.add('bp-new'); row.scrollIntoView({ behavior: 'smooth', block: 'center' }); setTimeout(function () { row.classList.remove('bp-new'); }, 2600); }
    } catch (e) { $('#bpAddErr').hidden = false; $('#bpAddErr').textContent = e.message; }
    finally { bpSaving = false; btn.disabled = false; btn.textContent = 'Add parameter'; }
  };
  $('#basePriceReason').oninput = rememberBasePriceDraft;
  $('#basePriceCancel').onclick = function () { bpDraft = {}; $('#basePriceReason').value = ''; rememberBasePriceDraft(); renderBasePrice(); };
  $('#basePriceSave').onclick = async function () {
    if (bpSaving || !basePriceCanEdit()) return;
    try {
      var reason = $('#basePriceReason').value.trim(), updates = [];
      Object.keys(bpDraft).forEach(function (key) {
        var r = BASE_PRICE.rows.find(function (x) { return x.parameterName === key; });
        if (!r || bpDraft[key] === '') throw Error('Enter a value for ' + key + '.');
        var display = Number(bpDraft[key]); if (!Number.isFinite(display) || display < 0) throw Error('Enter a valid non-negative number for ' + key + '.');
        var raw = r.unit === '%' ? Number((display / 100).toFixed(8)) : display;
        if (raw !== Number(r.rate)) updates.push({ parameterName: r.parameterName, rate: raw });
      });
      if (!updates.length) { bpDraft = {}; $('#basePriceReason').value = ''; rememberBasePriceDraft(); toast('No Base Price changes to save.'); return; }
      if (reason.length < 3) throw Error('Enter a reason for the pricing change (at least 3 characters).');
      bpSaving = true; $('#basePriceSave').disabled = $('#basePriceCancel').disabled = $('#basePriceReason').disabled = true;
      renderBasePrice();
      await BASE_PRICE.update(updates, reason); bpDraft = {}; $('#basePriceReason').value = ''; rememberBasePriceDraft();
      toast('Base Price Master saved. New quotations will use these values.');
      if (bpHistoryKey) showBasePriceHistory(bpHistoryKey, false);
    } catch (e) { toast(e.message); }
    finally { bpSaving = false; $('#basePriceSave').disabled = $('#basePriceCancel').disabled = $('#basePriceReason').disabled = false; renderBasePrice(); }
  };
  document.addEventListener('base-price-loaded', function () { if (!$('#mastersPanel').hidden && !editingMasters()) renderMasters(); refreshRfq(); });
  function refreshRfq() { if (S.lines.length) { suggestAll(); render(); } customerHint(); }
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
  drop('#rfqMainDrop', '#rfqMainFile', handleMainFile, false);
  drop('#rfqSubDrop', '#rfqSubFiles', handleSubFiles, true);
  drop('#rfqZipDrop', '#rfqZipFile', handleZip, false);
  drop('#rfqXlDrop', '#rfqXlFile', function (file) { loadExcel(file, 'main'); }, false);
  drop('#rfqChildXlDrop', '#rfqChildXlFile', function (file) { loadExcel(file, 'child'); }, false);
  $('#rfqXlTemplate').onclick = xlTemplate;
  $('#rfqCustomer').addEventListener('change', function () { var c = M.findCustomer(customer()); if (c) $('#rfqCustomer').value = c.name; customerHint(); refreshRfq(); });
  $('#rfqSearch').oninput = $('#rfqKindFilter').onchange = function () { S.tablePage = 0; render(); };
  $('#rfqConv').oninput = render; $('#rfqLot').oninput = render;
  $('#rfqRecalc').onclick = async function () {
    try { await BASE_PRICE.reload(); toast('Latest Base Price Master rates applied.'); }
    catch (e) { toast(e.message); }
  };
  $('#rfqAddLine').onclick = function () { S.tablePage = Math.floor(S.lines.length / BOM_PAGE_SIZE); addLine(null); };
  var quoteFields = {
    customerName:'qdCustomer', address:'qdAddress', city:'qdCity', state:'qdState', pin:'qdPin', country:'qdCountry',
    contact:'qdContact', phone:'qdPhone', email:'qdEmail', gstin:'qdGstin', number:'qdNumber', date:'qdDate',
    validTill:'qdValidity', project:'qdProject', subject:'qdSubject', enquiry:'qdEnquiry', priceBasis:'qdBasis',
    currency:'qdCurrency', fixtureCharge:'qdFixture', payment:'qdPayment', delivery:'qdDelivery', finish:'qdFinish',
    material:'qdMaterial', exclusions:'qdExclusions', packing:'qdPacking', transport:'qdTransport', remarks:'qdRemarks',
    amend:'qdAmend', amendReason:'qdAmendReason', branch:'qdBranch'
  };
  function nextQuoteNumber() {
    var d = M.today().replace(/-/g, ''), records = M.data().rfqs;
    return 'RFQ-' + d + '-' + String(records.length + 1).padStart(3, '0');
  }
  function openQuoteDetails() {
    var d = S.quoteDetails || {};
    Object.keys(quoteFields).forEach(function (k) { var el = $('#' + quoteFields[k]); el.value = d[k] == null ? '' : d[k]; });
    $('#qdCustomer').value = d.customerName || customer();
    $('#qdNumber').value = d.number || $('#rfqNo').value.trim() || nextQuoteNumber();
    $('#qdDate').value = d.date || $('#rfqDate').value || M.today();
    var meta = S.main && S.main.parsed.meta || S.restored || {};
    $('#qdProject').value = d.project || meta.title || '';
    $('#qdSubject').value = d.subject || meta.title || '';
    $('#qdCurrency').value = d.currency || 'INR';
    $('#qdAmend').value = d.amend || 'R00';
    var lastBranch = ''; try { lastBranch = localStorage.getItem('rfq.branch') || ''; } catch (e) { /* ignore */ }
    fillBranches($('#qdBranch'), d.branch || lastBranch);
    $('#qdError').textContent = '';
    $('#quoteDetailsDialog').showModal();
  }
  function collectQuoteDetails() {
    var d = {}; Object.keys(quoteFields).forEach(function (k) { d[k] = $('#' + quoteFields[k]).value.trim(); });
    if (d.fixtureCharge && (!Number.isFinite(Number(d.fixtureCharge)) || Number(d.fixtureCharge) < 0)) throw Error('Fixture charge must be a valid non-negative amount.');
    d.validityText = d.validTill;
    return d;
  }
  function amendNo(a) { var n = parseInt(String(a || 'R00').replace(/\D/g, ''), 10); return isFinite(n) ? n : 0; }
  function amendLabel(n) { return 'R' + String(n).padStart(2, '0'); }
  function quoteHistory() { return (S.quoteDetails && S.quoteDetails.history) || []; }
  function applyQuoteDetails(d) {
    d.amend = d.amend || 'R00'; d.history = quoteHistory();
    S.quoteDetails = d; $('#rfqCustomer').value = d.customerName; $('#rfqNo').value = d.number; $('#rfqDate').value = d.date;
    customerHint();
  }
  function quoteIssueMarkup(report) {
    if (report.ready) return '<p class="status ok">Quotation is ready using the existing RFQ calculation and saved Base Price Master values only. No extra reference-workbook rates or calculations are added.</p>';
    var other = report.errors.filter(function (x) {
      return x.indexOf('The selected output format expects additional pricing, rule or machine-limit keys') !== 0 && x.indexOf('The current RFQ workflow does not collect all required per-part manufacturing inputs:') !== 0;
    });
    var loaded = window.BASE_PRICE && BASE_PRICE.rows ? BASE_PRICE.rows.length : 0;
    var html = '<div class="quote-blocker"><b>Quotation cannot be generated yet</b><p><b>Base Price Master: ' + loaded + ' of ' + BASE_PRICE.expectedCount + ' values loaded.</b> Matching values are used exactly as saved. You do not need to re-enter or change them. The block is for extra values/rules required by the selected output format that are not in that master.</p><p>No rates were copied from the reference workbook or guessed.</p>';
    if (other.length) html += '<ul>' + other.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>';
    if (report.missingParameters.length) html += '<details><summary>' + report.missingParameters.length + ' extra output keys are not defined in the Base Price Master</summary><p>These are not missing entries among the ' + BASE_PRICE.expectedCount + ' source values. They are additional keys expected by the selected output format:</p><p class="mono">' + report.missingParameters.map(esc).join(', ') + '</p></details>';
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
      renderAmend(t);
      $('#quoteDetailsDialog').close(); $('#quotePreviewDialog').showModal();
    } catch (e) { $('#qdError').textContent = e.message; }
  }
  function renderAmend(t) {
    var d = S.quoteDetails || {}, h = quoteHistory(), cur = d.amend || 'R00', issued = h.filter(function (x) { return x.amend === cur; })[0];
    $('#qpAmendTag').textContent = (d.number || '') + ' · Amendment ' + cur;
    $('#qpAmendNext').textContent = amendLabel(Math.max(amendNo(cur), h.reduce(function (m, x) { return Math.max(m, amendNo(x.amend)); }, -1)) + 1);
    $('#qpAmend').textContent = 'Regenerate as amendment ' + $('#qpAmendNext').textContent;
    var warn = '';
    if (issued) warn = Math.round(issued.lotTotal) !== Math.round(t.lotTotal) ? '<p class="status err"><b>' + cur + ' was already issued</b> on ' + esc(issued.date) + ' at Rs ' + Math.round(issued.lotTotal).toLocaleString('en-IN') + '; the price is now Rs ' + Math.round(t.lotTotal).toLocaleString('en-IN') + '. Use <b>Regenerate as amendment</b> to issue the change with a new amendment number.</p>' : '<p class="note">' + cur + ' was issued on ' + esc(issued.date) + ' - downloading again gives the same amendment.</p>';
    $('#qpHistory').innerHTML = (h.length ? '<table class="amend-hist"><thead><tr><th>Amendment</th><th>Issued</th><th>By</th><th class="n">Price / set</th><th class="n">Lot total</th><th>Reason</th></tr></thead><tbody>' + h.slice().sort(function (a, b) { return amendNo(a.amend) - amendNo(b.amend); }).map(function (x) { return '<tr' + (x.amend === cur ? ' class="cur"' : '') + '><td><b>' + esc(x.amend) + '</b></td><td>' + esc(x.date) + '</td><td>' + esc(x.by || '') + '</td><td class="n">' + Math.round(x.price || 0).toLocaleString('en-IN') + '</td><td class="n">' + Math.round(x.lotTotal || 0).toLocaleString('en-IN') + '</td><td>' + esc(x.reason || (x.amend === 'R00' ? 'original issue' : '')) + '</td></tr>'; }).join('') + '</tbody></table>' : '') + warn;
  }
  $('#qpAmend').onclick = function () { $('#qpAmendBox').hidden = false; $('#qpAmendReason').value = ''; $('#qpAmendReason').focus(); };
  $('#qpAmendCancel').onclick = function () { $('#qpAmendBox').hidden = true; };
  $('#qpAmendGo').onclick = function () {
    var why = $('#qpAmendReason').value.trim(); if (!why) { $('#qpAmendReason').focus(); $('#qpAmendReason').classList.add('invalid'); return; }
    $('#qpAmendReason').classList.remove('invalid');
    $('#qdAmend').value = $('#qpAmendNext').textContent; $('#qdAmendReason').value = why;
    $('#qpAmendBox').hidden = true; showQuotePreview(true);
    toast('Amendment ' + $('#qdAmend').value + ' prepared - download to issue it.');
  };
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
  $('#qpEdit').onclick = function () { $('#quotePreviewDialog').close(); openQuoteDetails(); };
  $('#qpRegenerate').onclick = function () { showQuotePreview(false); };
  $('#qpDownload').onclick = async function () {
    var button = $('#qpDownload');
    button.disabled = true;
    try {
      if (M.status().shared && (!await M.flush() || !await M.pull())) throw Error('Could not synchronize the pricing masters. Try downloading again.');
      suggestAll();
      var blob = await RFQ_QUOTE_OUTPUT.build({ state:S, details:Object.assign({},S.quoteDetails,{generatedBy:(M.me()||{}).name||''}), computed:compute(), basePrice:BASE_PRICE });
      var qd = S.quoteDetails, safe = (qd.customerName+'_'+qd.number+'_'+(qd.amend || 'R00')).replace(/[^A-Za-z0-9._-]+/g,'_').replace(/^_+|_+$/g,'');
      // every generated BOM document gets the next number of its branch series and is stored with that number
      var docName = 'Quotation_'+safe+'.xlsx', doc = await issueBomDoc(blob, docName, qd, S.main && S.main.parsed.meta || S.restored || {});
      try { localStorage.setItem('rfq.branch', doc.branch); } catch (e2) { /* ignore */ }
      download(blob, doc.docNo.replace(/\//g, '-') + '_' + docName);
      var tt = compute().totals, entry = { amend: qd.amend || 'R00', date: M.today(), at: new Date().toISOString(), by: (M.me() || {}).name || (M.me() || {}).username || '', price: tt.price, lotTotal: tt.lotTotal, lot: tt.lot, reason: qd.amend && qd.amend !== 'R00' ? qd.amendReason || '' : 'original issue', docNo: doc.docNo, branch: doc.branch };
      toast('BOM document ' + doc.docNo + ' issued' + (doc.local ? ' (browser-only mode: numbered here, not stored on a server).' : ' and stored under ' + doc.branch + ' / ' + doc.fy + '.'));
      qd.history = (qd.history || []).filter(function (x) { return x.amend !== entry.amend; }).concat([entry]);
      saveHistory(false); $('#quotePreviewDialog').close();
    } catch (e) {
      var report = e.report;
      $('#quotePreviewIssues').innerHTML = report ? quoteIssueMarkup(report) : '<p class="status err">' + esc(e.message) + '</p>';
      button.disabled = !!report;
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
    if (!$('#mastersPanel').hidden && window.BASE_PRICE && !editingMasters()) renderBasePrice();
  });
  document.addEventListener('rfq-data-changed', function (e) {
    fillCustomerList();
    if (!$('#mastersPanel').hidden && !editingMasters()) renderMasters();
    if (e.detail && e.detail.basePriceVersion > BASE_PRICE.version()) BASE_PRICE.reload().catch(function () {});
    refreshRfq();
    if (!$('#rfqDashboard').hidden && window.RFQ_DASH) RFQ_DASH.render();
  });
  M.connect().catch(function () { return M.status(); }).then(function (st) {
    syncBadge(st);
    if (st && st.shared && !$('#rfqOwner').value) $('#rfqOwner').value = st.user;
    customerHint();
    return BASE_PRICE.ready.then(function () { if (!S.basePriceSnapshot) captureBasePrice(); if (M.seedFromTemplate(BASE_PRICE)) fillCustomerList(); render(); });
  }).catch(function (err) { render(); if (BASE_PRICE.rows.length < BASE_PRICE.minCount) { $('#rfqStatus').textContent = 'Base Price Master could not be loaded: ' + err.message; $('#rfqExport').disabled = true; } });
  var start = (location.hash || '').slice(1);
  function reset() {
    if (S.lines.length && !confirm('Start a new RFQ? Unsaved lines on the RFQ screen will be cleared.')) return;
    xlLoadId++; S.xlPending = null; $('#rfqXlMap').hidden = true;
    S.main = null; S.subs = []; S.dxfs = []; S.xl = null; S.xlChild = null; S.bomL1 = null; S.setMains = null; S.lines = []; S.restored = null; S.quoteDetails = null; S.basePriceSnapshot = captureBasePrice(); S.uploadIds = [];
    S.tablePage = S.bomPage = 0;
    ['#rfqCustomer', '#rfqNo', '#rfqDue', '#rfqOwner'].forEach(function (k) { $(k).value = ''; });
    $('#rfqDate').value = M.today(); $('#rfqLot').value = 1; $('#rfqConv').value = 0; if (M.currentUser()) $('#rfqOwner').value = M.currentUser();
    $('#rfqMainInfo').textContent = 'No main drawing loaded.'; $('#rfqXlInfo').textContent = 'No main BOM Excel loaded.';
    $('#rfqChildXlInfo').textContent = 'No sub-class Excel loaded.';
    customerHint(); renderSubs(); render(); showTab('rfqWorkflow');
  }
  window.RFQ_APP = { state: S, render: render, compute: compute, edit: applyEdit, addLine: addLine, deleteLine: deleteLine, byId: byId, restore: restore, reset: reset, showTab: showTab, save: saveHistory, toast: toast, meta: rfqMeta, indexChildren: indexChildren, pageRows: pageRows, bomPageSize: BOM_PAGE_SIZE };
  showTab(['rfqDashboard', 'trackerPanel', 'rfqWorkflow', 'iisPanel', 'mastersPanel', 'usersPanel'].indexOf(start) >= 0 ? start : 'rfqDashboard');
})();
