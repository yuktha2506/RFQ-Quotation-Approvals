/* RFQ tracker (enquiry register) - branch-wise and year-wise.
   - Imports the existing RFQ tracker workbook (any number of sheets: UNIT 1 / 2 / 3 / 4, Additive, year-wise lists).
     Each sheet becomes a register (format) that remembers its exact layout: title rows, header row, column order,
     headings, widths, styles, formula columns (e.g. Total value = qty x project value), the F/MKT/01 footer and the
     summary block.
   - Every row becomes an enquiry with a branch (unit) and financial year, searchable and editable in the app.
   - Exports back to Excel in the same format: one sheet per register, filtered by year / branch / status if wanted.
   Records live in the shared store tables `tracker` (rows) and `trackerFmt` (register layouts). */
(function () {
  'use strict';
  var M = RFQ_MASTERS;
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  var ISO = /^\d{4}-\d{2}-\d{2}$/;
  var DATE_FIELDS = ['custRfqDate', 'receivedDate', 'custDue', 'mtplDue', 'mtplQuotedDate', 'quotedDate'];
  var FIELD_LABEL = { slNo: 'Sl. No.', enqNo: 'MTPL ENQ NO.', unit: 'UNITS', customer: 'Customer', custRfqDate: 'Customer Rfq Date', receivedDate: 'RFQ Received Date', mtplRef: 'Micro Tech Ref', custRep: 'Customer Representative Name', assigned: 'Assigned Person', project: 'Project Name', items: 'No of items/dwgs', projectValue: 'project value', finishWt: 'Total finish weight(kg)', expQty: 'Expected qty (or ) RFQ qty', totalValue: 'Total value', custDue: 'Customer Rfq Due Date', mtplDue: 'MTPL approx Due Quote Date', mtplQuotedDate: 'MTPL Quoted date', parts: 'No. Of Parts', status: 'Status', quotedDate: 'Quoted Date', reviewedBy: 'Reviewed & Verified by', active: 'ACTIVE / INACTIVE', sap: 'SAP UPDATION STATUS', remarks: 'Remarks', rfqValue: 'Rfq Value' };
  /* heading (normalised) -> field. Anything else is kept as its own column (x_...) so nothing is lost. */
  var MAP = [
    [/^sl ?no$|^s ?no$|^serial/, 'slNo'], [/^mtpl enq no$|^rfq ?#?$|^enq(uiry)? no$/, 'enqNo'], [/^units?$/, 'unit'],
    [/^customer$/, 'customer'], [/^customer rfq date$|^customer date$|^rfq date$/, 'custRfqDate'], [/^rfq received date$|^received date$/, 'receivedDate'],
    [/^micro ?tech ref$|^a ?c manager$/, 'mtplRef'], [/^customer representative name$|^customer name( no)?$/, 'custRep'], [/^assigned person$/, 'assigned'],
    [/^project name$|^e ?mail subject$/, 'project'], [/^no of items ?dwgs$/, 'items'], [/^project value$/, 'projectValue'], [/^total finish weight ?kg$/, 'finishWt'],
    [/^expected qty/, 'expQty'], [/^total value$/, 'totalValue'], [/^customer (rfq )?due date$/, 'custDue'],
    [/^mtpl (approx )?due quote date$|^due date target date$/, 'mtplDue'], [/^mtpl quoted date$/, 'mtplQuotedDate'], [/^no of parts$/, 'parts'],
    [/^status$/, 'status'], [/^quoted date$|^quotation date$/, 'quotedDate'], [/^reviewed verified by$/, 'reviewedBy'], [/^active inactive$/, 'active'],
    [/^sap updation status$/, 'sap'], [/^remarks$/, 'remarks'], [/^rfq value$|^business size$/, 'rfqValue'], [/^quoted rfq status$/, 'quotedStatus'],
    [/^part ?#?$/, 'partNo'], [/^description$/, 'description'], [/^hg ?vg$/, 'hgvg'], [/^rfq tat$/, 'tat'], [/^effective rfq tat$/, 'effTat'],
    [/^probability of success$/, 'probability'], [/^proto order$/, 'protoOrder'], [/^order acknowledgement$/, 'orderAck']
  ];
  var COMMON = [['branch', 'Branch'], ['fy', 'FY'], ['enqNo', 'Enquiry no.'], ['customer', 'Customer'], ['receivedDate', 'Received'], ['assigned', 'Assigned'], ['project', 'Project'], ['parts', 'Parts'], ['status', 'Status'], ['quotedDate', 'Quoted'], ['remarks', 'Remarks']];
  var V = { fy: '', branch: '', fmt: '', status: '', q: '', limit: 300, preview: null, edit: null };

  function db() { var d = M.data(); if (!d.tracker) d.tracker = []; if (!d.trackerFmt) d.trackerFmt = []; return d; }
  function canEdit() { var u = M.me(); return !u || u.role !== 'viewer'; }
  function nh(s) { return String(s == null ? '' : s).replace(/ /g, ' ').toLowerCase().replace(/[^a-z0-9#]+/g, ' ').replace(/\s+/g, ' ').trim(); }
  function fieldFor(h) { var n = nh(h); if (!n) return null; for (var i = 0; i < MAP.length; i++) if (MAP[i][0].test(n)) return MAP[i][1]; return 'x_' + n.replace(/[^a-z0-9]+/g, '_').slice(0, 40); }
  function clean(v) { if (v == null) return ''; if (typeof v === 'string') { var t = v.replace(/ /g, ' ').trim(); return t; } return v; }
  function isoOf(d) { return d.toISOString().slice(0, 10); }
  function parseDate(v) {
    if (v instanceof Date && !isNaN(v)) return isoOf(v);
    if (typeof v === 'number' && v > 20000 && v < 80000) return isoOf(new Date(Math.round((v - 25569) * 86400000)));
    var m = String(v || '').trim().match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/);
    if (m) { var d = +m[1], mo = +m[2], y = +m[3]; if (y < 100) y += 2000; if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return y + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0'); }
    m = String(v || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return m[1] + '-' + m[2] + '-' + m[3];
    return null;
  }
  function fyOf(iso) { if (!iso || !ISO.test(iso)) return ''; var y = +iso.slice(0, 4), m = +iso.slice(5, 7), s = m >= 4 ? y : y - 1; return s + '-' + String(s + 1).slice(2); }
  function fyFromName(n) { var m = String(n || '').match(/(20\d\d)\s*[-–]\s*(\d{2})(?!\d)/); return m ? m[1] + '-' + m[2] : ''; }
  function branchFromName(n) {
    var s = String(n || '').toUpperCase();
    var m = s.match(/UNIT\s*([0-9][0-9\s&,AND]*)/); if (m) { var nums = m[1].match(/\d/g) || []; return 'UNIT ' + nums.join(' & '); }
    if (/ADDITIVE/.test(s)) return 'ADDITIVE MFG';
    return '';
  }
  function singleBranch(b) { return /^UNIT \d[A-Z]?$/.test(b) || b === 'ADDITIVE MFG'; }
  function recBranch(r, fb) {
    var u = String(r.unit || '').toUpperCase().match(/UNIT\s*(\d)/); if (u) return 'UNIT ' + u[1];
    if (singleBranch(fb)) return fb;
    var e = String(r.enqNo || '').toUpperCase(), m = e.match(/-U(\d)-/) || e.match(/^U(\d)[-\/]/);
    if (m) return 'UNIT ' + m[1];
    if (fb) { var f = fb.match(/\d/); return f ? 'UNIT ' + f[0] : fb; }
    return 'UNASSIGNED';
  }
  function statusGroup(s) {
    var t = String(s || '').toUpperCase();
    if (/WON|ORDER/.test(t)) return 'Won'; if (/LOST/.test(t)) return 'Lost'; if (/REGRET/.test(t)) return 'Regret'; if (/CLOS/.test(t)) return 'Closed';
    if (/HOLD/.test(t)) return 'Hold'; if (/POTENTIAL/.test(t)) return 'Potential'; if (/QUOT|SENT|SUBMIT/.test(t)) return 'Quoted'; if (/PEND|WORK|PROGRESS|OPEN/.test(t) || !t) return 'Pending';
    return 'Other';
  }
  function colLetter(n) { var s = ''; while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
  function decode(a) { var m = String(a).match(/^([A-Z]+)(\d+)$/); if (!m) return null; var c = 0; for (var i = 0; i < m[1].length; i++) c = c * 26 + m[1].charCodeAt(i) - 64; return { c: c, r: +m[2] }; }
  function styleOf(cell) { try { return JSON.parse(JSON.stringify(cell.style || {})); } catch (e) { return {}; } }
  function rawValue(cell) {
    var v = cell.value;
    if (v == null) return '';
    if (v instanceof Date) return v;
    if (typeof v === 'object') {
      if (v.richText) return v.richText.map(function (t) { return t.text; }).join('');
      if ('result' in v || v.formula || v.sharedFormula) { var r = v.result; if (r && typeof r === 'object' && r.error) return ''; return r == null ? '' : r; }
      if (v.text != null) return typeof v.text === 'object' && v.text.richText ? v.text.richText.map(function (t) { return t.text; }).join('') : v.text;
      if (v.error) return '';
      return '';
    }
    return v;
  }
  function serialTitle(v) { if (v instanceof Date) return { __date: isoOf(v) }; if (v && typeof v === 'object' && (v.formula || v.sharedFormula)) return v.result instanceof Date ? { __date: isoOf(v.result) } : (v.result == null ? '' : v.result); return v; }
  function formulaOf(cell) { try { var f = cell.formula; if (f) return f; } catch (e) { /* none */ } var v = cell.value; return v && typeof v === 'object' && v.formula ? v.formula : null; }
  function patternOf(f, row) { return String(f).replace(new RegExp('(\\$?[A-Z]{1,3}\\$?)' + row + '(?!\\d)', 'g'), '$1{r}'); }

  /* ---------------- import ---------------- */
  function findHeader(ws) {
    var best = null;
    for (var r = 1; r <= Math.min(12, ws.rowCount); r++) {
      var row = ws.getRow(r), hits = 0, filled = 0;
      row.eachCell({ includeEmpty: false }, function (c) { var f = fieldFor(rawValue(c)); if (!f) return; filled++; if (f.indexOf('x_') !== 0) hits++; });
      if (hits >= 4 && (!best || hits > best.hits)) best = { r: r, hits: hits, filled: filled };
    }
    return best && best.r;
  }
  function analyseSheet(ws, order) {
    var name = ws.name.trim(), hr = findHeader(ws);
    var info = { order: order, sheetName: name, key: name.toUpperCase().replace(/\s+/g, ' '), headerRow: hr, branch: branchFromName(name), fy: fyFromName(name), rows: [], cols: [], skip: '', include: true };
    if (/WEEK|STATUS SHEET/i.test(name)) { info.include = false; info.note = 'weekly status snapshot (duplicates the register)'; }
    if (!hr) { info.include = false; info.skip = 'no register heading found'; return info; }
    var hrow = ws.getRow(hr), maxC = 0, used = {};
    hrow.eachCell({ includeEmpty: false }, function (c, n) { if (String(rawValue(c)).trim()) maxC = Math.max(maxC, n); });
    for (var c = 1; c <= maxC; c++) {
      var cell = hrow.getCell(c), h = String(rawValue(cell) || '').replace(/ /g, ' ').trim(), f = fieldFor(h);
      if (f && used[f]) { used[f]++; f = f + '_' + used[f]; } else if (f) used[f] = 1;
      info.cols.push({ c: c, header: h, field: f, width: ws.getColumn(c).width || 10, hs: styleOf(cell), ds: null, formula: null, date: f ? DATE_FIELDS.indexOf(f.replace(/_\d+$/, '')) >= 0 : false });
    }
    info.headerHeight = hrow.height || null;
    var fIdx = {}; info.cols.forEach(function (k) { if (k.field) fIdx[k.field] = k; });
    var last = hr, formulas = {}, sumRow = null;
    for (var r = hr + 1; r <= ws.rowCount; r++) {
      var row = ws.getRow(r), rec = {}, any = false;
      var footerRow = false; row.eachCell({ includeEmpty: false }, function (cell) { if (/^\s*FORMAT NO/i.test(String(rawValue(cell)))) footerRow = true; });
      if (footerRow) continue;
      info.cols.forEach(function (k) { if (!k.field) return; var cell = row.getCell(k.c); if (cell.isMerged && cell.master && cell.master.address !== cell.address) return; var v = clean(rawValue(cell)); if (v instanceof Date) v = isoOf(v); if (v !== '') { rec[k.field] = v; any = true; } var f = formulaOf(cell); if (f) { (formulas[k.field] = formulas[k.field] || []).push(patternOf(f, r)); } });
      var txt = String(rec.customer || '') + ' ' + String(rec.slNo || '');
      if (/TOTAL NO OF ENQUIRY|^DESCRIPTION$/i.test(String(rec.customer || '').trim())) { sumRow = r; break; }
      var isData = !!rec.enqNo || (!!rec.customer && !!(rec.project || rec.custRfqDate || rec.receivedDate || rec.status));
      if (!isData) continue;
      if (!info.rows.length) info.cols.forEach(function (k) { k.ds = styleOf(row.getCell(k.c)); });
      DATE_FIELDS.forEach(function (f) { Object.keys(rec).forEach(function (kk) { if (kk.replace(/_\d+$/, '') === f) { var d = parseDate(rec[kk]); if (d) rec[kk] = d; else if (typeof rec[kk] === 'string' && /^-+$|^--$/.test(rec[kk].trim())) rec[kk] = rec[kk].trim(); } }); });
      rec.sheetRow = r; info.rows.push(rec); last = r;
      if (!info.dataHeight) info.dataHeight = row.height || null;
    }
    info.lastDataRow = last;
    info.cols.forEach(function (k) { var p = formulas[k.field]; if (p && p.length >= 2 && p.filter(function (x) { return x === p[0]; }).length >= p.length * 0.8 && /\{r\}/.test(p[0])) k.formula = p[0]; });
    // title area (rows above the heading)
    info.title = []; for (var tr = 1; tr < hr; tr++) ws.getRow(tr).eachCell({ includeEmpty: false }, function (cell, cn) { var v = serialTitle(cell.value); if (v === '' || v == null || (typeof v === 'string' && !v.trim())) return; info.title.push({ r: tr, c: cn, v: v, s: styleOf(cell) }); });
    info.titleHeights = {}; for (var th = 1; th < hr; th++) if (ws.getRow(th).height) info.titleHeights[th] = ws.getRow(th).height;
    var merges = (ws.model && ws.model.merges) || [];
    info.titleMerges = merges.filter(function (m) { var a = decode(m.split(':')[0]); return a && a.r < hr; });
    // footer (format no.) and summary block below the data
    info.footer = []; info.summary = null;
    for (var fr = last + 1; fr <= ws.rowCount; fr++) {
      ws.getRow(fr).eachCell({ includeEmpty: false }, function (cell, cn) {
        var v = rawValue(cell), s = String(v == null ? '' : v).trim(); if (!s) return;
        if (/FORMAT NO/i.test(s)) { var mg = merges.filter(function (m) { var a = decode(m.split(':')[0]); return a && a.r === fr && a.c === cn; })[0]; info.footer.push({ dr: fr - last, c: cn, v: s, s: styleOf(cell), span: mg ? decode(mg.split(':')[1]).c - cn + 1 : 1, h: ws.getRow(fr).height || null }); }
        if (/TOTAL NO OF ENQUIRY/i.test(s) && !info.summary) {
          var labels = []; for (var k = fr; k <= Math.min(ws.rowCount, fr + 12); k++) { var lv = String(rawValue(ws.getRow(k).getCell(cn)) || '').trim(); if (!lv) break; labels.push(lv); }
          var hdr = ws.getRow(fr - 1);
          info.summary = { dr: fr - last, c: cn, labels: labels, head: [rawValue(hdr.getCell(cn)), rawValue(hdr.getCell(cn + 1)), rawValue(hdr.getCell(cn + 2))].map(function (x) { return String(x || '').trim(); }), s: styleOf(cell), hs: styleOf(hdr.getCell(cn)) };
        }
      });
    }
    info.autofilter = !!ws.autoFilter;
    // branch / FY guesses
    if (!info.fy) { var fys = {}; info.rows.forEach(function (x) { var f = fyOf(x.receivedDate || x.custRfqDate); if (f) fys[f] = (fys[f] || 0) + 1; }); var top = Object.keys(fys).sort(function (a, b) { return fys[b] - fys[a]; })[0]; info.fyGuess = top || ''; }
    if (!info.branch) { var bs = {}; info.rows.forEach(function (x) { var b = recBranch(x, ''); if (b !== 'UNASSIGNED') bs[b] = (bs[b] || 0) + 1; }); var tb = Object.keys(bs).sort(function (a, b) { return bs[b] - bs[a]; })[0]; info.branchGuess = tb || 'UNIT 1'; info.branchGuessed = true; }
    if (!info.rows.length && info.include) { info.include = false; info.skip = 'no enquiry rows'; }
    return info;
  }
  async function readFile(file) {
    if (!window.ExcelJS) throw new Error('Excel library did not load');
    var wb = new ExcelJS.Workbook(); await wb.xlsx.load(await file.arrayBuffer());
    var sheets = []; wb.eachSheet(function (ws) { var info = analyseSheet(ws, sheets.length); info.hidden = !!(ws.state && ws.state !== 'visible'); if (info.hidden && !info.skip) { info.include = false; info.note = (info.note ? info.note + '; ' : '') + 'hidden sheet in the workbook - tick to load'; } sheets.push(info); });
    return sheets;
  }
  function showPreview(file, sheets) {
    V.preview = { file: file.name, sheets: sheets };
    var dlg = $('#trkImportDlg'), branches = ['UNIT 1', 'UNIT 2', 'UNIT 2A', 'UNIT 3', 'UNIT 4', 'UNIT 1 & 4', 'ADDITIVE MFG', 'UNASSIGNED'];
    $('#trkImportBody').innerHTML = '<p class="note">' + esc(file.name) + ' · ' + sheets.length + ' sheets. Each ticked sheet becomes a register with its own layout; rows are added or updated by enquiry number (nothing is deleted unless you tick <b>Replace</b>).</p><div class="scroll"><table class="trk-table"><thead><tr><th>Load</th><th>Sheet</th><th>Branch (unit)</th><th>Financial year</th><th class="num">Rows</th><th>Columns</th><th>Replace</th><th>Note</th></tr></thead><tbody>' +
      sheets.map(function (s, i) {
        var br = s.branch || s.branchGuess || '', fy = s.fy || '';
        return '<tr><td><input type="checkbox" data-pi="' + i + '" data-pk="include"' + (s.include ? ' checked' : '') + (s.skip ? ' disabled' : '') + '></td><td><b>' + esc(s.sheetName) + '</b></td><td><input list="trkBranchList" data-pi="' + i + '" data-pk="branch" value="' + esc(br) + '"' + (s.skip ? ' disabled' : '') + '>' + (s.branchGuessed ? '<small class="due-late">guessed - check</small>' : '') + '</td><td><input data-pi="' + i + '" data-pk="fy" value="' + esc(fy) + '" placeholder="' + esc(s.fyGuess ? 'by row date (' + s.fyGuess + ')' : 'by row date') + '"' + (s.skip ? ' disabled' : '') + '></td><td class="num">' + s.rows.length + '</td><td>' + s.cols.filter(function (c) { return c.header; }).length + (s.cols.some(function (c) { return c.formula; }) ? ' · formulas kept' : '') + (s.summary ? ' · summary block' : '') + '</td><td><input type="checkbox" data-pi="' + i + '" data-pk="replace"' + (s.skip ? ' disabled' : '') + '></td><td class="note">' + esc(s.skip || s.note || (existsFmt(s.key) ? 'register exists - rows will be updated' : 'new register')) + '</td></tr>';
      }).join('') + '</tbody></table></div><datalist id="trkBranchList">' + branches.map(function (b) { return '<option>' + b + '</option>'; }).join('') + '</datalist>';
    $$('#trkImportBody [data-pi]').forEach(function (el) { el.onchange = function () { var s = V.preview.sheets[+el.dataset.pi]; s[el.dataset.pk] = el.type === 'checkbox' ? el.checked : el.value.trim().toUpperCase(); if (el.dataset.pk === 'branch') s.branchGuessed = false; }; });
    dlg.showModal();
  }
  function existsFmt(key) { return db().trackerFmt.some(function (f) { return f.key === key; }); }
  function doImport() {
    var p = V.preview; if (!p) return;
    var d = db(), added = 0, updated = 0, removed = 0, regs = 0;
    var byKey = new Map(d.tracker.map(function (r, i) { return [r.key, i]; }));
    var maxOrder = d.trackerFmt.reduce(function (m, f) { return Math.max(m, f.order || 0); }, 0);
    p.sheets.forEach(function (s) {
      if (!s.include || s.skip) return;
      regs++;
      var fold = d.trackerFmt.filter(function (f) { return f.key === s.key; })[0];
      var fmt = { id: fold ? fold.id : M.uid(), key: s.key, sheetName: s.sheetName, hidden: !!s.hidden, branch: s.branch || s.branchGuess || '', fy: s.fy || '', order: fold ? fold.order : ++maxOrder, headerRow: s.headerRow, headerHeight: s.headerHeight, dataHeight: s.dataHeight, cols: s.cols, title: s.title, titleHeights: s.titleHeights, titleMerges: s.titleMerges, footer: s.footer, summary: s.summary, autofilter: s.autofilter, source: p.file, imported: M.today() };
      if (fold) Object.assign(fold, fmt); else d.trackerFmt.push(fmt);
      var seen = {};
      s.rows.forEach(function (row, i) {
        var idKey = row.enqNo ? String(row.enqNo).trim().toUpperCase() : 'ROW' + row.sheetRow + '|' + String(row.customer || '').toUpperCase().slice(0, 20);
        var key = s.key + '|' + idKey; if (seen[key]) key += '#' + i; seen[key] = 1;
        var rec = Object.assign({}, row, { key: key, fmt: s.key, branch: recBranch(row, fmt.branch), fy: fmt.fy || fyOf(row.receivedDate || row.custRfqDate) || s.fyGuess || '', src: p.file });
        if (byKey.has(key)) { var j = byKey.get(key), old = d.tracker[j]; d.tracker[j] = Object.assign({ id: old.id, createdBy: old.createdBy }, rec); updated++; }
        else { rec.id = M.uid(); d.tracker.push(rec); byKey.set(key, d.tracker.length - 1); added++; }
      });
      if (s.replace) { for (var k = d.tracker.length - 1; k >= 0; k--) if (d.tracker[k].fmt === s.key && !seen[d.tracker[k].key]) { d.tracker.splice(k, 1); removed++; } }
    });
    M.save();
    $('#trkImportDlg').close(); V.preview = null;
    msg('Loaded ' + regs + ' register(s): ' + added + ' new, ' + updated + ' updated' + (removed ? ', ' + removed + ' removed' : '') + ' enquiries.');
    render();
  }

  /* ---------------- filters & rendering ---------------- */
  function fmtByKey(k) { return db().trackerFmt.filter(function (f) { return f.key === k; })[0] || null; }
  function filtered(ignore) {
    ignore = ignore || {};
    var q = V.q.toUpperCase();
    return db().tracker.filter(function (r) {
      if (!ignore.fy && V.fy && r.fy !== V.fy) return false;
      if (!ignore.branch && V.branch && r.branch !== V.branch) return false;
      if (!ignore.fmt && V.fmt && r.fmt !== V.fmt) return false;
      if (!ignore.status && V.status && statusGroup(r.status) !== V.status) return false;
      if (!ignore.cust && V.custKey && custKey(r.customer) !== V.custKey) return false;
      if (q) { var hay = Object.keys(r).map(function (k) { return typeof r[k] === 'object' ? '' : r[k]; }).join(' ').toUpperCase(); if (hay.indexOf(q) < 0) return false; }
      return true;
    });
  }
  function sortRecs(list) { return list.slice().sort(function (a, b) { return String(b.fy).localeCompare(String(a.fy)) || String(a.branch).localeCompare(String(b.branch)) || ((fmtByKey(a.fmt) || {}).order || 0) - ((fmtByKey(b.fmt) || {}).order || 0) || (a.sheetRow || 1e9) - (b.sheetRow || 1e9) || String(a.enqNo).localeCompare(String(b.enqNo)); }); }
  function uniq(arr) { return Array.from(new Set(arr.filter(Boolean))).sort(); }
  function fillSelect(sel, opts, cur, all) { sel.innerHTML = '<option value="">' + all + '</option>' + opts.map(function (o) { var v = Array.isArray(o) ? o[0] : o, t = Array.isArray(o) ? o[1] : o; return '<option value="' + esc(v) + '"' + (v === cur ? ' selected' : '') + '>' + esc(t) + '</option>'; }).join(''); }
  var serverInfo = null;
  function checkServer() {
    fetch('api/whoami', { cache: 'no-store', credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : { error: 'HTTP ' + r.status }; }).then(function (j) { serverInfo = j; health(); }).catch(function (e) { serverInfo = { error: e.message }; health(); });
  }
  function health() {
    var el = $('#trkHealth'); if (!el) return;
    var st = M.status ? M.status() : {}, lines = [];
    if (serverInfo && !serverInfo.error && (!serverInfo.tables || serverInfo.tables.indexOf('tracker') < 0)) lines.push('<b>The server service is still running the old version</b>, so tracker data cannot be saved or shown. Restart the RFQ service on the server (Windows Services, or run SETUP-SECURE.bat again), then press Ctrl+F5 here.');
    if (serverInfo && serverInfo.error && st.shared !== false) lines.push('<b>Cannot reach the server service</b> (' + esc(serverInfo.error) + '). Check that the RFQ Node service is running on the server.');
    if (st.state === 'error' && st.error) lines.push('<b>Server message:</b> ' + esc(st.error) + (/413|large/i.test(st.error) ? ' - the upload is bigger than IIS allows; raise maxAllowedContentLength in web.config (see docs 3F).' : ''));
    el.innerHTML = lines.length ? lines.map(function (l) { return '<p>' + l + '</p>'; }).join('') + '<p><button class="btn ghost sm" type="button" id="trkRetry">Retry</button> <span class="note">Server build: ' + esc((serverInfo && serverInfo.build) || 'old / unknown') + ' · app build 2026.12.05-tracker</span></p>' : '';
    el.hidden = !lines.length;
    var rb = $('#trkRetry'); if (rb) rb.onclick = function () { location.reload(); };
  }
  function render() {
    try { renderInner(); } catch (e) { msg('Tracker screen error: ' + e.message, true); if (window.console) console.error(e); }
    health();
  }
  function renderInner() {
    if (!$('#trackerPanel')) return;
    var d = db();
    fillSelect($('#trkFy'), uniq(d.tracker.map(function (r) { return r.fy; })).reverse(), V.fy, 'All years');
    fillSelect($('#trkBranch'), uniq(d.tracker.map(function (r) { return r.branch; })), V.branch, 'All branches');
    var fmts = d.trackerFmt.slice().sort(function (a, b) { return (a.order || 0) - (b.order || 0); }).filter(function (f) { return (!V.fy || !f.fy || f.fy === V.fy || d.tracker.some(function (r) { return r.fmt === f.key && r.fy === V.fy; })) && (!V.branch || d.tracker.some(function (r) { return r.fmt === f.key && r.branch === V.branch; })); });
    if (V.fmt && !fmts.some(function (f) { return f.key === V.fmt; })) V.fmt = '';
    fillSelect($('#trkFmt'), fmts.map(function (f) { return [f.key, f.sheetName + (f.branch || f.fy ? ' (' + [f.branch, f.fy].filter(Boolean).join(' · ') + ')' : '')]; }), V.fmt, 'All registers (common columns)');
    fillSelect($('#trkStatus'), ['Pending', 'Quoted', 'Won', 'Potential', 'Hold', 'Regret', 'Closed', 'Lost', 'Other'], V.status, 'All statuses');
    var list = filtered(), g = {}; list.forEach(function (r) { var s = statusGroup(r.status); g[s] = (g[s] || 0) + 1; });
    var quoted = (g.Quoted || 0) + (g.Won || 0) + (g.Potential || 0) + (g.Lost || 0);
    $('#trkTiles').innerHTML = [['Enquiries', list.length, 1], ['Quoted', quoted], ['Quote ratio', list.length ? Math.round(quoted / list.length * 100) + '%' : '—'], ['Won', g.Won || 0], ['Win ratio (of quoted)', quoted ? Math.round((g.Won || 0) / quoted * 100) + '%' : '—'], ['Pending', g.Pending || 0], ['Hold', g.Hold || 0], ['Regret', g.Regret || 0], ['Closed', g.Closed || 0]].map(function (t) { return '<div class="tile' + (t[2] ? ' main' : '') + '"><div class="k">' + t[0] + '</div><div class="v">' + t[1] + '</div></div>'; }).join('');
    renderMatrix(); renderTable(list);
    renderCustStatus(filtered({ cust: true }));
    $('#trkCustChip').hidden = !V.custKey; if (V.custKey) $('#trkCustChip').innerHTML = 'Customer: <b>' + esc(V.custKey) + '</b> <a href="#" id="trkCustClr">clear</a>';
    var cc = $('#trkCustClr'); if (cc) cc.onclick = function (e) { e.preventDefault(); V.custKey = ''; render(); };
    if ($('#trkDash')) { if (!$('#trkDTiles')) $('#trkDash').innerHTML = DASH_HTML('trk').replace('<div id="trkTiles" class="tiles"></div>', ''); $('#trkDash').hidden = !list.length; if (list.length) dashInto('trkD', list); }
    $('#trkNew').disabled = !canEdit(); $('#trkNew').title = 'Manual entry: choose branch and year, same register format';
    $('#trkImportBtn').disabled = !canEdit();
    $('#trkEmpty').hidden = d.tracker.length > 0;
  }
  function renderMatrix() {
    var d = db(), all = filtered({ fy: true, branch: true, fmt: true }), fys = uniq(all.map(function (r) { return r.fy; })), brs = uniq(all.map(function (r) { return r.branch; }));
    if (!all.length) { $('#trkMatrix').innerHTML = ''; return; }
    var cell = function (b, f) { var l = all.filter(function (r) { return (!b || r.branch === b) && (!f || r.fy === f); }); if (!l.length) return '<td class="num note">—</td>'; var q = l.filter(function (r) { return /Quoted|Won|Potential|Lost/.test(statusGroup(r.status)); }).length, w = l.filter(function (r) { return statusGroup(r.status) === 'Won'; }).length; var on = (V.branch === (b || '') && V.fy === (f || '')); return '<td class="num"><a href="#" data-mb="' + esc(b || '') + '" data-mf="' + esc(f || '') + '"' + (on ? ' class="on"' : '') + '>' + l.length + '</a><small>' + q + ' quoted' + (w ? ' · ' + w + ' won' : '') + '</small></td>'; };
    $('#trkMatrix').innerHTML = '<table class="trk-table trk-matrix"><thead><tr><th>Branch \\ FY</th>' + fys.map(function (f) { return '<th class="num">' + esc(f || 'no year') + '</th>'; }).join('') + '<th class="num">All years</th></tr></thead><tbody>' + brs.map(function (b) { return '<tr><th>' + esc(b) + '</th>' + fys.map(function (f) { return cell(b, f); }).join('') + cell(b, null) + '</tr>'; }).join('') + '<tr><th>All branches</th>' + fys.map(function (f) { return cell(null, f); }).join('') + cell(null, null) + '</tr></tbody></table>';
    $$('#trkMatrix [data-mb]').forEach(function (a) { a.onclick = function (e) { e.preventDefault(); V.branch = a.dataset.mb; V.fy = a.dataset.mf; V.fmt = ''; render(); }; });
  }
  function show(v, date) { if (v == null || v === '') return ''; if (date && ISO.test(v)) { return v.slice(8, 10) + '-' + v.slice(5, 7) + '-' + v.slice(0, 4); } if (typeof v === 'number') return Math.abs(v) >= 1000 ? v.toLocaleString('en-IN', { maximumFractionDigits: 2 }) : String(Math.round(v * 1000) / 1000); return String(v); }
  function renderTable(list) {
    var f = V.fmt && fmtByKey(V.fmt), cols = f ? f.cols.filter(function (c) { return c.field && c.field !== 'slNo'; }).map(function (c) { return [c.field, c.header, c.date]; }) : COMMON.map(function (c) { return [c[0], c[1], DATE_FIELDS.indexOf(c[0]) >= 0]; });
    var rows = sortRecs(list), shown = rows.slice(0, V.limit);
    $('#trkCount').textContent = rows.length + ' of ' + db().tracker.length + ' enquiries' + (f ? ' · layout of ' + f.sheetName : '');
    $('#trkTable').innerHTML = rows.length ? '<table class="trk-table"><thead><tr><th class="num">#</th>' + cols.map(function (c) { return '<th>' + esc(c[1]) + '</th>'; }).join('') + '</tr></thead><tbody>' + shown.map(function (r, i) {
      var sg = statusGroup(r.status);
      return '<tr data-rid="' + esc(r.id) + '"><td class="num">' + (i + 1) + (r.files && r.files.length ? ' <span class="clip" title="' + esc(r.files.map(function (f) { return f.name; }).join(', ')) + '">📎' + r.files.length + '</span>' : '') + '</td>' + cols.map(function (c) { var v = show(r[c[0]], c[2]); if (c[0] === 'status') return '<td><span class="res ' + (sg === 'Won' ? 'ok' : /Regret|Lost/.test(sg) ? 'bad' : /Hold|Closed/.test(sg) ? 'dev' : sg === 'Quoted' ? 'q' : 'pend') + '">' + esc(v || '—') + '</span></td>'; return '<td' + (c[0] === 'project' || c[0] === 'remarks' ? ' class="wrap"' : '') + '>' + esc(v) + '</td>'; }).join('') + '</tr>';
    }).join('') + '</tbody></table>' + (rows.length > V.limit ? '<p><button class="btn ghost sm" type="button" id="trkMore">Show ' + Math.min(300, rows.length - V.limit) + ' more</button></p>' : '') : '<div class="empty">No enquiries match these filters.</div>';
    $$('#trkTable tr[data-rid]').forEach(function (tr) { tr.onclick = function () { var r = db().tracker.filter(function (x) { return x.id === tr.dataset.rid; })[0]; if (r) openEditor(r); }; });
    var more = $('#trkMore'); if (more) more.onclick = function () { V.limit += 300; renderTable(filtered()); };
  }


  /* ---------------- dashboard (tracker tab + main RFQ dashboard) ---------------- */
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var BR_COL = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)', '#8e6bd0', '#7f8c8d', '#c0587e'];
  var ST_ORDER = ['Pending', 'Quoted', 'Potential', 'Won', 'Hold', 'Regret', 'Closed', 'Lost', 'Other'];
  var ST_COL = { Pending: '#9aa3a0', Quoted: 'var(--series-1)', Potential: 'var(--series-4)', Won: 'var(--series-3)', Hold: '#8e6bd0', Regret: 'var(--series-2)', Closed: '#5d6d7e', Lost: '#c0392b', Other: '#b0b0b0' };
  function legend(items) { return '<div class="trk-legend">' + items.map(function (i) { return '<span><i style="background:' + i[1] + '"></i>' + esc(i[0]) + '</span>'; }).join('') + '</div>'; }
  function niceMax(v) { if (v <= 0) return 1; var p = Math.pow(10, Math.floor(Math.log10(v))), n = v / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p; }
  function rDate(r) { var d = r.receivedDate || r.custRfqDate; return d && ISO.test(d) ? d : ''; }
  function monthChart(el, list) {
    if (!el) return;
    var dated = list.filter(rDate); if (!dated.length) { el.innerHTML = '<div class="empty">No dated enquiries in this selection.</div>'; return; }
    var keys = dated.map(function (r) { return rDate(r).slice(0, 7); }).sort(), today = M.today().slice(0, 7);
    var end = keys[keys.length - 1] > today ? today : keys[keys.length - 1], start = keys[0];
    var months = [], y = +start.slice(0, 4), m = +start.slice(5, 7);
    while ((y + '-' + String(m).padStart(2, '0')) <= end) { months.push(y + '-' + String(m).padStart(2, '0')); m++; if (m > 12) { m = 1; y++; } }
    if (months.length > 24) months = months.slice(-24);
    var brs = uniq(dated.map(function (r) { return r.branch; })), col = {}; brs.forEach(function (b, i) { col[b] = BR_COL[i % BR_COL.length]; });
    var data = months.map(function (mo) { var o = { mo: mo, t: 0 }; brs.forEach(function (b) { o[b] = 0; }); return o; }), idx = {}; months.forEach(function (mo, i) { idx[mo] = i; });
    dated.forEach(function (r) { var i = idx[rDate(r).slice(0, 7)]; if (i == null) return; data[i][r.branch]++; data[i].t++; });
    var W = Math.max(600, Math.round(el.clientWidth) || 900), H = 250, L = 40, R = 8, T = 18, B = 26, iw = W - L - R, ih = H - T - B, max = niceMax(Math.max.apply(null, data.map(function (d) { return d.t; }))), step = iw / months.length, bw = Math.max(6, Math.min(40, step * 0.62)), g = '';
    var fr = (max / 4) % 1 === 0 ? [0, .25, .5, .75, 1] : [0, .2, .4, .6, .8, 1];
    fr.forEach(function (f) { var yy = T + ih - f * ih; g += '<line class="' + (f ? 'gridl' : 'base') + '" x1="' + L + '" x2="' + (W - R) + '" y1="' + yy + '" y2="' + yy + '"/><text x="' + (L - 6) + '" y="' + (yy + 4) + '" text-anchor="end">' + Math.round(max * f) + '</text>'; });
    data.forEach(function (d, i) {
      var x = L + i * step + (step - bw) / 2, yb = T + ih, tip = MON[+d.mo.slice(5) - 1] + ' ' + d.mo.slice(0, 4) + ': ' + d.t + ' enquiries' + brs.map(function (b) { return d[b] ? '\n' + b + ': ' + d[b] : ''; }).join('');
      g += '<g><title>' + esc(tip) + '</title>';
      brs.forEach(function (b) { if (!d[b]) return; var h = d[b] / max * ih; yb -= h; g += '<rect x="' + x + '" y="' + yb + '" width="' + bw + '" height="' + Math.max(0, h - 1) + '" fill="' + col[b] + '" rx="1.5"/>'; });
      g += '</g>';
      if (d.t) g += '<text class="val" x="' + (x + bw / 2) + '" y="' + (yb - 4) + '" text-anchor="middle">' + d.t + '</text>';
      var mi = +d.mo.slice(5) - 1; if (months.length <= 14 || i % Math.ceil(months.length / 12) === 0) g += '<text x="' + (x + bw / 2) + '" y="' + (H - 8) + '" text-anchor="middle">' + MON[mi] + (mi === 0 || i === 0 ? ' ' + d.mo.slice(2, 4) : '') + '</text>';
    });
    el.innerHTML = legend(brs.map(function (b) { return [b, col[b]]; })) + '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Enquiries by month and branch">' + g + '</svg>';
  }
  function stackRows(el, rows, unitLabel) {
    if (!el) return; if (!rows.length) { el.innerHTML = '<div class="empty">No enquiries in this selection.</div>'; return; }
    var W = Math.max(420, Math.round(el.clientWidth) || 520), LW = 130, VW = 175, row = 28, bh = 16, H = rows.length * row + 4, iw = W - LW - VW, max = Math.max.apply(null, rows.map(function (r) { return r.total; })), g = '';
    var used = {}; rows.forEach(function (r, i) {
      var y = 2 + i * row, x = LW; g += '<text class="lab" x="' + (LW - 8) + '" y="' + (y + bh - 3) + '" text-anchor="end">' + esc(String(r.label).slice(0, 20)) + '</text>';
      ST_ORDER.forEach(function (k) { var n = r.parts[k] || 0; if (!n) return; used[k] = 1; var w = n / max * iw; g += '<rect x="' + x + '" y="' + y + '" width="' + Math.max(1, w - 1) + '" height="' + bh + '" fill="' + ST_COL[k] + '" rx="1.5"><title>' + esc(r.label + ' · ' + k + ': ' + n) + '</title></rect>'; x += w; });
      g += '<text class="val" x="' + (x + 6) + '" y="' + (y + bh - 3) + '">' + esc(r.text || (r.total + ' ' + (unitLabel || ''))) + '</text>';
    });
    el.innerHTML = legend(ST_ORDER.filter(function (k) { return used[k]; }).map(function (k) { return [k, ST_COL[k]]; })) + '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img">' + g + '</svg>';
  }
  function groupRows(list, keyFn, top) {
    var o = {}; list.forEach(function (r) { var k = keyFn(r) || '—'; var x = o[k] = o[k] || { label: k, total: 0, parts: {} }; var sg = statusGroup(r.status); x.parts[sg] = (x.parts[sg] || 0) + 1; x.total++; });
    var rows = Object.keys(o).map(function (k) { return o[k]; }).sort(function (a, b) { return b.total - a.total; });
    if (top && rows.length > top) { var rest = rows.slice(top - 1), oth = { label: 'Other (' + rest.length + ')', total: 0, parts: {} }; rest.forEach(function (r) { oth.total += r.total; Object.keys(r.parts).forEach(function (k) { oth.parts[k] = (oth.parts[k] || 0) + r.parts[k]; }); }); rows = rows.slice(0, top - 1).concat([oth]); }
    rows.forEach(function (r) { var q = (r.parts.Quoted || 0) + (r.parts.Won || 0) + (r.parts.Potential || 0) + (r.parts.Lost || 0); r.text = r.total + ' · ' + q + ' quoted' + (r.parts.Won ? ' · ' + r.parts.Won + ' won' : ''); });
    return rows;
  }
  function custName(r) { return String(r.customer || '').toUpperCase().replace(/\s+/g, ' ').replace(/[.,]+$/, '').trim(); }
  function attention(el, list) {
    if (!el) return;
    var t = M.today(), open = list.filter(function (r) { return statusGroup(r.status) === 'Pending'; }).map(function (r) { var d = rDate(r), age = d ? Math.round((new Date(t) - new Date(d)) / 864e5) : null, due = ISO.test(r.mtplDue || '') ? r.mtplDue : (ISO.test(r.custDue || '') ? r.custDue : ''); return { r: r, age: age, due: due, late: due && due < t }; }).sort(function (a, b) { return (b.late ? 1 : 0) - (a.late ? 1 : 0) || (b.age || 0) - (a.age || 0); });
    el.innerHTML = open.length ? '<table class="trk-table"><thead><tr><th>Branch</th><th>Enquiry no.</th><th>Customer</th><th>Project</th><th>Assigned</th><th class="num">Age (days)</th><th>Due</th><th>Status</th></tr></thead><tbody>' + open.slice(0, 12).map(function (o) { var r = o.r; return '<tr data-rid="' + esc(r.id) + '"><td>' + esc(r.branch) + '</td><td>' + esc(r.enqNo || '') + '</td><td>' + esc(r.customer) + '</td><td class="wrap">' + esc(String(r.project || '').slice(0, 90)) + '</td><td>' + esc(r.assigned || '') + '</td><td class="num">' + (o.age == null ? '—' : o.age) + '</td><td' + (o.late ? ' class="due-late"' : '') + '>' + esc(o.due ? show(o.due, true) + (o.late ? ' · overdue' : '') : '—') + '</td><td>' + esc(r.status || 'PENDING') + '</td></tr>'; }).join('') + '</tbody></table>' + (open.length > 12 ? '<p class="note">' + (open.length - 12) + ' more pending enquiries - filter the tracker by status Pending.</p>' : '') : '<div class="empty">No pending enquiries in this selection.</div>';
    $$('#' + el.id + ' tr[data-rid]').forEach(function (tr) { tr.style.cursor = 'pointer'; tr.onclick = function () { var r = db().tracker.filter(function (x) { return x.id === tr.dataset.rid; })[0]; if (!r) return; if ($('#trackerPanel').hidden && window.RFQ_APP) RFQ_APP.showTab('trackerPanel'); openEditor(r); }; });
  }
  function dashInto(pre, list) {
    monthChart(document.getElementById(pre + 'Month'), list);
    stackRows(document.getElementById(pre + 'Branch'), groupRows(list, function (r) { return r.branch; }), 'enquiries');
    stackRows(document.getElementById(pre + 'Cust'), groupRows(list, custName, 10), 'enquiries');
    stackRows(document.getElementById(pre + 'People'), groupRows(list, function (r) { return String(r.assigned || '').replace(/^(MR|MS|MRS)\.?\s*/i, '').trim() || 'Not assigned'; }, 10), 'enquiries');
    attention(document.getElementById(pre + 'Attn'), list);
  }
  function tilesHtml(list) {
    var g = {}; list.forEach(function (r) { var s = statusGroup(r.status); g[s] = (g[s] || 0) + 1; });
    var quoted = (g.Quoted || 0) + (g.Won || 0) + (g.Potential || 0) + (g.Lost || 0);
    return [['Enquiries', list.length, 1], ['Quoted', quoted], ['Quote ratio', list.length ? Math.round(quoted / list.length * 100) + '%' : '—'], ['Won', g.Won || 0], ['Win ratio (of quoted)', quoted ? Math.round((g.Won || 0) / quoted * 100) + '%' : '—'], ['Pending', g.Pending || 0], ['Hold', g.Hold || 0], ['Regret', g.Regret || 0], ['Closed', g.Closed || 0]].map(function (t) { return '<div class="tile' + (t[2] ? ' main' : '') + '"><div class="k">' + t[0] + '</div><div class="v">' + t[1] + '</div></div>'; }).join('');
  }
  /* overview block on the main RFQ dashboard: own year / branch pickers, defaults to the current FY */
  var OV = { fy: null, branch: '' };
  function overview() {
    var box = $('#dashTracker'); if (!box) return;
    var all = db().tracker;
    if (!all.length) { box.hidden = false; $('#dtBody').innerHTML = '<div class="empty">No enquiry tracker loaded yet. Open <b>RFQ tracker · branch &amp; year</b> and load the tracker workbook.</div>'; $('#dtFy').innerHTML = ''; $('#dtBranch').innerHTML = ''; return; }
    var fys = uniq(all.map(function (r) { return r.fy; })).reverse(), cur = fyOf(M.today());
    if (OV.fy == null) OV.fy = fys.indexOf(cur) >= 0 ? cur : (fys.filter(function (f) { return f <= cur; })[0] || fys[0] || '');
    fillSelect($('#dtFy'), fys, OV.fy, 'All years'); fillSelect($('#dtBranch'), uniq(all.map(function (r) { return r.branch; })), OV.branch, 'All branches');
    var list = all.filter(function (r) { return (!OV.fy || r.fy === OV.fy) && (!OV.branch || r.branch === OV.branch); });
    $('#dtNote').textContent = (OV.branch || 'All branches') + ' · ' + (OV.fy ? 'FY ' + OV.fy : 'all years') + ' · ' + list.length + ' enquiries from the RFQ tracker';
    if (!$('#dtTiles')) $('#dtBody').innerHTML = DASH_HTML('dt');
    $('#dtTiles').innerHTML = tilesHtml(list);
    dashInto('dtD', list);
  }
  function DASH_HTML(p) {
    return '<div id="' + p + 'Tiles" class="tiles"></div><div class="dash-grid mt">' +
      '<figure class="dash-card wide"><figcaption><b>Enquiries received by month</b><span>Stacked by branch, by RFQ received date</span></figcaption><div id="' + p + 'DMonth" class="chart"></div></figure>' +
      '<figure class="dash-card"><figcaption><b>Status by branch</b><span>Enquiries · quoted · won</span></figcaption><div id="' + p + 'DBranch" class="chart"></div></figure>' +
      '<figure class="dash-card"><figcaption><b>Top customers</b><span>Enquiries by status</span></figcaption><div id="' + p + 'DCust" class="chart"></div></figure>' +
      '<figure class="dash-card"><figcaption><b>Workload by assigned person</b><span>Enquiries by status</span></figcaption><div id="' + p + 'DPeople" class="chart"></div></figure>' +
      '<figure class="dash-card"><figcaption><b>Pending enquiries - oldest first</b><span>Overdue against the MTPL due date first; click to open</span></figcaption><div id="' + p + 'DAttn" class="scroll"></div></figure></div>';
  }


  /* ---------------- customer-wise status by branch ---------------- */
  var CS_COLS = ['Pending', 'Quoted', 'Potential', 'Won', 'Hold', 'Regret', 'Closed', 'Lost', 'Other'];
  var CS = { open: {}, sort: 'total' };
  function custKey(name) {
    return String(name || '').toUpperCase().replace(/ /g, ' ').replace(/[.,()&\-\/]+/g, ' ')
      .replace(/\b(PVT|PRIVATE|LTD|LIMITED|TLD|LLP|INC|CO|COMPANY|CORPORATION|CORP|INDIA|IND|THE)\b/g, ' ').replace(/TECHNOLOGIES/g, 'TECHNOLOGY').replace(/\s+/g, '').trim() || '(NO CUSTOMER)';
  }
  function custRows(list) {
    var o = {};
    list.forEach(function (r) {
      var k = custKey(r.customer), c = o[k] = o[k] || { key: k, names: {}, total: 0, st: {}, br: {}, last: '' };
      c.names[String(r.customer || '').trim()] = (c.names[String(r.customer || '').trim()] || 0) + 1;
      var sg = statusGroup(r.status), b = r.branch || 'UNASSIGNED', bb = c.br[b] = c.br[b] || { total: 0, st: {}, last: '' };
      c.total++; c.st[sg] = (c.st[sg] || 0) + 1; bb.total++; bb.st[sg] = (bb.st[sg] || 0) + 1;
      var d = rDate(r); if (d > c.last) c.last = d; if (d > bb.last) bb.last = d;
    });
    return Object.keys(o).map(function (k) { var c = o[k]; c.name = Object.keys(c.names).sort(function (a, b) { return c.names[b] - c.names[a]; })[0] || k; return c; });
  }
  function ratios(x) { var q = (x.st.Quoted || 0) + (x.st.Won || 0) + (x.st.Potential || 0) + (x.st.Lost || 0); return { q: q, qr: x.total ? q / x.total : 0, wr: q ? (x.st.Won || 0) / q : 0 }; }
  function renderCustStatus(list) {
    var box = $('#trkCust'); if (!box) return;
    var rows = custRows(list), brs = uniq(list.map(function (r) { return r.branch; }));
    var sorters = { total: function (a, b) { return b.total - a.total; }, name: function (a, b) { return a.name.localeCompare(b.name); }, won: function (a, b) { return (b.st.Won || 0) - (a.st.Won || 0) || b.total - a.total; }, pending: function (a, b) { return (b.st.Pending || 0) - (a.st.Pending || 0) || b.total - a.total; }, last: function (a, b) { return String(b.last).localeCompare(String(a.last)); } };
    rows.sort(sorters[CS.sort] || sorters.total);
    var used = CS_COLS.filter(function (k) { return rows.some(function (c) { return c.st[k]; }); });
    $('#trkCustNote').textContent = rows.length + ' customers · ' + list.length + ' enquiries · ' + brs.length + ' branch(es)' + (V.fy ? ' · FY ' + V.fy : ' · all years') + '. Click a customer to see each branch.';
    var cell = function (n, k) { return '<td class="num">' + (n ? '<span class="cs-n" style="--c:' + (ST_COL[k] || '#999') + '">' + n + '</span>' : '<span class="note">·</span>') + '</td>'; };
    var line = function (label, x, cls, attrs, branchesHtml) { var r = ratios(x); return '<tr class="' + cls + '"' + (attrs || '') + '><td>' + label + '</td><td>' + (branchesHtml || '') + '</td><td class="num"><b>' + x.total + '</b></td>' + used.map(function (k) { return cell(x.st[k] || 0, k); }).join('') + '<td class="num">' + Math.round(r.qr * 100) + '%</td><td class="num">' + (r.q ? Math.round(r.wr * 100) + '%' : '—') + '</td><td>' + esc(x.last ? show(x.last, true) : '—') + '</td></tr>'; };
    var body = rows.map(function (c) {
      var bkeys = Object.keys(c.br).sort(), open = !!CS.open[c.key];
      var chips = bkeys.map(function (b) { return '<span class="cs-chip">' + esc(b.replace('UNIT ', 'U').replace('ADDITIVE MFG', 'AM')) + ' ' + c.br[b].total + '</span>'; }).join('');
      var other = Object.keys(c.names).length > 1 ? '<small>' + esc(Object.keys(c.names).filter(function (n) { return n !== c.name; }).slice(0, 3).join(' · ')) + '</small>' : '';
      var h = line('<a href="#" class="cs-tog">' + (open ? '▾' : '▸') + '</a> <b>' + esc(c.name) + '</b>' + other, c, 'cs-cust', ' data-ck="' + esc(c.key) + '"', chips);
      if (open) h += bkeys.map(function (b) { return line('<span class="cs-br">' + esc(b) + '</span>', c.br[b], 'cs-sub', ' data-ck="' + esc(c.key) + '" data-cb="' + esc(b) + '"'); }).join('');
      return h;
    }).join('');
    var tot = { total: list.length, st: {}, last: '' }; list.forEach(function (r) { var sg = statusGroup(r.status); tot.st[sg] = (tot.st[sg] || 0) + 1; var d = rDate(r); if (d > tot.last) tot.last = d; });
    box.innerHTML = rows.length ? '<table class="trk-table cs-table"><thead><tr><th>Customer</th><th>Branches (enquiries)</th><th class="num">Total</th>' + used.map(function (k) { return '<th class="num">' + k + '</th>'; }).join('') + '<th class="num">Quote %</th><th class="num">Win %</th><th>Last enquiry</th></tr></thead><tbody>' + body + line('<b>All customers</b>', tot, 'cs-total') + '</tbody></table>' : '<div class="empty">No enquiries in this selection.</div>';
    $$('#trkCust tr.cs-cust').forEach(function (tr) { tr.onclick = function (e) { e.preventDefault(); var k = tr.dataset.ck; CS.open[k] = !CS.open[k]; renderCustStatus(filtered()); }; });
    $$('#trkCust tr.cs-sub').forEach(function (tr) { tr.onclick = function () { V.q = ''; $('#trkSearch').value = ''; V.branch = tr.dataset.cb; V.custKey = tr.dataset.ck; V.fmt = ''; render(); var t = $('#trkTable'); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); }; });
  }
  function custSheet(wb, list) {
    var ws = wb.addWorksheet('CUSTOMER-BRANCH STATUS', { views: [{ state: 'frozen', ySplit: 3 }] });
    var rows = custRows(list).sort(function (a, b) { return b.total - a.total; });
    var head = ['Customer', 'Branch', 'Total'].concat(CS_COLS).concat(['Quote %', 'Win % (of quoted)', 'Last enquiry']);
    ws.mergeCells(1, 1, 1, head.length); ws.getCell('A1').value = 'CUSTOMER-WISE RFQ STATUS BY BRANCH' + (V.fy ? ' - FY ' + V.fy : ' - ALL YEARS') + (V.branch ? ' - ' + V.branch : '') + '   (generated ' + M.today() + ')';
    ws.getCell('A1').font = { bold: true, size: 12, color: { argb: 'FFFFFFFF' } }; ws.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3864' } };
    var thin = { style: 'thin', color: { argb: 'FFBFBFBF' } }, B = { top: thin, left: thin, bottom: thin, right: thin };
    head.forEach(function (h, i) { var c = ws.getCell(3, i + 1); c.value = h; c.font = { bold: true }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9E1F2' } }; c.border = B; c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; });
    var r = 3;
    var put = function (cust, br, x, bold, fill) {
      r++; var q = ratios(x), vals = [cust, br, x.total].concat(CS_COLS.map(function (k) { return x.st[k] || 0; })).concat([q.qr, q.q ? q.wr : null, x.last ? toDate(x.last) : null]);
      vals.forEach(function (v, i) { var c = ws.getCell(r, i + 1); c.value = v === 0 ? null : v; c.border = B; if (bold) c.font = { bold: true }; if (fill) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill } }; if (i === head.length - 3 || i === head.length - 2) c.numFmt = '0%'; if (i === head.length - 1) c.numFmt = 'dd-mm-yyyy'; });
    };
    rows.forEach(function (c) { put(c.name, 'ALL BRANCHES', c, true, 'FFF2F2F2'); Object.keys(c.br).sort().forEach(function (b) { put('', b, c.br[b], false); }); });
    var tot = { total: list.length, st: {}, last: '' }; list.forEach(function (x) { var sg = statusGroup(x.status); tot.st[sg] = (tot.st[sg] || 0) + 1; var d = rDate(x); if (d > tot.last) tot.last = d; });
    put('ALL CUSTOMERS', '', tot, true, 'FFFFE699');
    [34, 16, 8].concat(CS_COLS.map(function () { return 9; })).concat([9, 11, 13]).forEach(function (w, i) { ws.getColumn(i + 1).width = w; });
    ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: r, column: head.length } };
    return ws;
  }
  async function exportCust() {
    if (!window.ExcelJS) return; var wb = new ExcelJS.Workbook(); custSheet(wb, filtered());
    var buf = await wb.xlsx.writeBuffer(), tag = [V.branch, V.fy].filter(Boolean).join('_').replace(/\s+/g, '') || 'ALL';
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([buf], { type: XLSX_MIME })); a.download = 'Customer_RFQ_Status_' + tag + '_' + M.today() + '.xlsx'; document.body.appendChild(a); a.click(); a.remove();
  }

  /* ---------------- add / edit ---------------- */
  var BRANCHES = ['UNIT 1', 'UNIT 2', 'UNIT 2A', 'UNIT 3', 'UNIT 4', 'ADDITIVE MFG'];
  function lastEnqOf(fmtKey, branch) {
    var list = db().tracker.filter(function (r) { return r.fmt === fmtKey && r.enqNo && /\d$/.test(String(r.enqNo)); });
    var mine = branch ? list.filter(function (r) { return r.branch === branch; }) : [];
    return mine.length ? mine : list;
  }
  function nextEnq(fmtKey, branch) {
    var list = lastEnqOf(fmtKey, branch);
    if (!list.length) return '';
    var last = list.slice().sort(function (a, b) { return (a.sheetRow || 0) - (b.sheetRow || 0); }).pop().enqNo, m = String(last).match(/^(.*?)(\d+)$/);
    if (!m) return '';
    var pre = m[1], w = m[2].length, max = 0;
    db().tracker.forEach(function (r) { if (r.fmt !== fmtKey) return; var mm = String(r.enqNo || '').match(/^(.*?)(\d+)$/); if (mm && mm[1] === pre) max = Math.max(max, +mm[2]); });
    return pre + String(max + 1).padStart(w, '0');
  }
  /* enquiry number for the first enquiry of a new year: same pattern, year changed, counter back to 1 */
  function enqForYear(sample, oldFy, newFy) {
    var m = String(sample || '').match(/^(.*?)(\d+)$/); if (!m || !oldFy || !newFy) return '';
    var pre = m[1], o = oldFy.split('-'), n = newFy.split('-');
    pre = pre.replace(o[0] + '-' + o[1], n[0] + '-' + n[1]).replace(o[0].slice(2) + '-' + o[1], n[0].slice(2) + '-' + n[1]).replace('FY' + o[0].slice(2), 'FY' + n[0].slice(2));
    return pre + String(1).padStart(m[2].length, '0');
  }
  function fmtCovers(f, branch) { if (!f) return false; if (f.branch === branch) return true; var d = branch.match(/\d/); return !!(d && /^UNIT /.test(f.branch) && f.branch.indexOf(d[0]) >= 0); }
  /* register (format) for a branch + year: existing one, or a new one copied from that branch's latest register */
  function resolveFmt(branch, fy) {
    var all = db().trackerFmt.slice().sort(function (a, b) { return String(b.fy).localeCompare(String(a.fy)) || (b.order || 0) - (a.order || 0); });
    var exact = all.filter(function (f) { return f.branch === branch && f.fy === fy; })[0] || all.filter(function (f) { return fmtCovers(f, branch) && f.fy === fy; })[0] || all.filter(function (f) { return fmtCovers(f, branch) && !f.fy; })[0];
    if (exact) return { fmt: exact, isNewFmt: false };
    var tpl = all.filter(function (f) { return f.branch === branch && f.fy; })[0] || all.filter(function (f) { return fmtCovers(f, branch) && f.fy; })[0] || all.filter(function (f) { return /^UNIT/.test(f.branch) && f.fy; })[0] || all[0];
    if (!tpl) return { fmt: null, isNewFmt: false };
    var name = /20\d\d-\d\d/.test(tpl.sheetName) && fmtCovers(tpl, branch) && singleBranch(tpl.branch) ? tpl.sheetName.replace(/20\d\d-\d\d/, fy) : branch + ' RFQ LIST_' + fy;
    var key = name.toUpperCase().replace(/\s+/g, ' ');
    var dup = all.filter(function (f) { return f.key === key; })[0]; if (dup) return { fmt: dup, isNewFmt: false };
    var nf = JSON.parse(JSON.stringify(tpl)); nf.id = M.uid(); nf.key = key; nf.sheetName = name; nf.branch = branch; nf.fy = fy; nf.hidden = false; nf.source = 'Created in the app from ' + tpl.sheetName; nf.imported = M.today();
    nf.order = all.reduce(function (m, f) { return Math.max(m, f.order || 0); }, 0) + 1;
    (nf.title || []).forEach(function (t) { if (typeof t.v === 'string') t.v = t.v.replace(/20\d\d-\d\d/, fy); });
    var sample = (lastEnqOf(tpl.key, branch).slice().sort(function (a, b) { return (a.sheetRow || 0) - (b.sheetRow || 0); }).pop() || {}).enqNo;
    return { fmt: nf, isNewFmt: true, firstEnq: enqForYear(sample, tpl.fy, fy) };
  }
  function blankFor(branch, fy, keep) {
    var res = resolveFmt(branch, fy), f = res.fmt, t = M.today(), u = M.me();
    var rows = f ? db().tracker.filter(function (r) { return r.fmt === f.key; }) : [];
    var rec = Object.assign({ customer: '', receivedDate: t, custRfqDate: t, status: 'PENDING', assigned: u ? (u.name || u.username) : '' }, keep || {}, { id: (keep && keep.id) || M.uid(), fmt: f ? f.key : '', branch: branch, fy: fy, enqNo: res.isNewFmt ? (res.firstEnq || '') : (f ? nextEnq(f.key, branch) : ''), sheetRow: rows.reduce(function (m, r) { return Math.max(m, r.sheetRow || 0); }, (f && f.headerRow) || 5) + 1, files: (keep && keep.files) || [] });
    if (f && f.cols.some(function (c) { return c.field === 'unit'; })) rec.unit = branch;
    return { rec: rec, newFmt: res.isNewFmt ? f : null };
  }
  function newRecord() {
    var f = V.fmt && fmtByKey(V.fmt), cur = fyOf(M.today());
    var branch = V.branch || (f && singleBranch(f.branch) ? f.branch : 'UNIT 1'), fy = V.fy || (f && f.fy) || cur;
    var b = blankFor(branch, fy); openEditor(b.rec, true, b.newFmt);
  }
  function fileIcon(n) { var e = String(n).toLowerCase().split('.').pop(); return e === 'msg' || e === 'eml' ? '✉' : e === 'pdf' ? '📄' : /xls|csv/.test(e) ? '📊' : /dwg|dxf|step|stp|igs|iges|x_t|sld|prt/.test(e) ? '📐' : /png|jpe?g|gif|bmp|tif/.test(e) ? '🖼' : '📎'; }
  function kb(n) { return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }
  function renderFiles() {
    var e = V.edit, box = $('#trkFiles'); if (!e || !box) return;
    var ro = !canEdit(), files = (e.rec.files || []).filter(function (f) { return !e.removed[f.fid]; });
    box.innerHTML = (files.length ? '<ul class="trk-files">' + files.map(function (f) { return '<li><span class="ic">' + fileIcon(f.name) + '</span><a href="api/attach?fid=' + encodeURIComponent(f.fid) + '" target="_blank" rel="noopener">' + esc(f.name) + '</a> <span class="note">' + kb(f.size || 0) + ' · ' + esc(f.by || '') + ' · ' + esc(String(f.at || '').slice(0, 10)) + '</span>' + (/\.(pdf|png|jpe?g|gif|txt)$/i.test(f.name) ? ' <a class="note" href="api/attach?fid=' + encodeURIComponent(f.fid) + '&view=1" target="_blank" rel="noopener">view</a>' : '') + (ro ? '' : ' <button type="button" class="x" data-rmf="' + esc(f.fid) + '" aria-label="Remove">×</button>') + '</li>'; }).join('') + '</ul>' : '<p class="note">No e-mail or files attached yet.</p>') +
      (ro ? '' : '<label class="trk-drop" id="trkDrop"><input type="file" id="trkAttach" multiple hidden><b>Attach customer e-mail / files</b><span>Drag the e-mail from Outlook (save as .msg) or drop .eml, PDF, Excel, drawings (.dwg, .dxf, .step) here, or click to choose. Max 25 MB each. A .eml e-mail fills empty subject, sender and date fields.</span></label>') + '<p class="status" id="trkFileMsg"></p>';
    $$('#trkFiles [data-rmf]').forEach(function (b) { b.onclick = function () { e.removed[b.dataset.rmf] = true; renderFiles(); }; });
    var inp = $('#trkAttach'), drop = $('#trkDrop'); if (!inp) return;
    inp.onchange = function () { upload(Array.prototype.slice.call(this.files)); this.value = ''; };
    drop.ondragover = function (ev) { ev.preventDefault(); drop.classList.add('over'); };
    drop.ondragleave = function () { drop.classList.remove('over'); };
    drop.ondrop = function (ev) { ev.preventDefault(); drop.classList.remove('over'); upload(Array.prototype.slice.call(ev.dataTransfer.files || [])); };
  }
  function decodeWords(s) {
    return String(s || '').replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, function (_, cs, enc, txt) {
      try { var bytes = enc.toUpperCase() === 'B' ? Uint8Array.from(atob(txt), function (c) { return c.charCodeAt(0); }) : Uint8Array.from(txt.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, function (m, h) { return String.fromCharCode(parseInt(h, 16)); }), function (c) { return c.charCodeAt(0); }); return new TextDecoder(cs).decode(bytes); } catch (e) { return txt; }
    }).replace(/\s+/g, ' ').trim();
  }
  function prefillFromEml(text) {
    var head = String(text).split(/\r?\n\r?\n/)[0].replace(/\r?\n[ \t]+/g, ' '), get = function (h) { var m = head.match(new RegExp('^' + h + ':\\s*(.*)$', 'im')); return m ? decodeWords(m[1]) : ''; };
    var subj = get('Subject'), from = get('From'), date = get('Date'), filled = [];
    var setIf = function (k, v) { var el = document.querySelector('#trkEditBody [data-tf="' + k + '"]'); if (el && !el.value.trim() && v) { el.value = v; filled.push(k); } };
    setIf('project', subj);
    var name = from.replace(/<[^>]*>/, '').replace(/"/g, '').trim() || from; setIf('custRep', name.length > 60 ? name.slice(0, 60) : name);
    var d = date ? new Date(date) : null; if (d && !isNaN(d)) { var iso = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); ['custRfqDate', 'receivedDate'].forEach(function (k) { var el = document.querySelector('#trkEditBody [data-tf="' + k + '"]'); if (el && (!el.value.trim() || V.edit.isNew)) { el.value = show(iso, true); filled.push(k); } }); }
    return filled;
  }
  async function upload(files) {
    var e = V.edit; if (!e || !files.length) return;
    var m = $('#trkFileMsg'), ok = 0;
    for (var i = 0; i < files.length; i++) {
      var f = files[i]; if (m) { m.textContent = 'Uploading ' + f.name + ' …'; m.className = 'status'; }
      try {
        if (f.size > 25 * 1048576) throw new Error(f.name + ' is larger than 25 MB');
        var r = await fetch('api/attach?name=' + encodeURIComponent(f.name) + '&rec=' + encodeURIComponent(e.rec.id), { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
        var j = await r.json().catch(function () { return {}; }); if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
        e.rec.files = (e.rec.files || []).concat([{ fid: j.fid, name: j.name, size: j.size, by: j.by, at: j.at }]); e.uploaded.push(j.fid); ok++;
        if (/\.eml$/i.test(f.name)) { var filled = prefillFromEml(await f.text()); if (filled.length && m) { var LB = { project: 'project (subject)', custRep: 'customer representative (sender)', custRfqDate: 'RFQ date', receivedDate: 'received date' }; m.dataset.fill = 'Filled from the e-mail: ' + filled.map(function (k) { return LB[k] || k; }).join(', ') + '. '; } }
      } catch (err) { if (m) { m.textContent = 'Not attached: ' + err.message; m.className = 'status err'; } renderFiles(); return; }
    }
    var fill = m && m.dataset.fill || ''; renderFiles(); m = $('#trkFileMsg'); if (m) { m.textContent = fill + ok + ' file(s) attached - press Save to keep them on this enquiry.'; m.className = 'status ok'; }
  }
  function delFile(fid) { return fetch('api/attach?fid=' + encodeURIComponent(fid), { method: 'DELETE', credentials: 'same-origin' }).catch(function () {}); }
  function cancelEdit() {
    var e = V.edit; if (e) e.uploaded.forEach(delFile); // files attached in this dialog but not saved
    V.edit = null; $('#trkEditDlg').close();
  }
  function openEditor(r, isNew, newFmt) {
    var f = newFmt || fmtByKey(r.fmt), ro = !canEdit(), statuses = uniq(db().tracker.map(function (x) { return String(x.status || '').trim(); }));
    var prev = V.edit && V.edit.rec && V.edit.rec.id === r.id ? V.edit : null;
    V.edit = { rec: JSON.parse(JSON.stringify(r)), isNew: !!isNew, newFmt: newFmt || null, uploaded: prev ? prev.uploaded : [], removed: prev ? prev.removed : {} };
    var cols = (f ? f.cols.filter(function (c) { return c.field && c.field !== 'slNo' && c.field !== 'unit'; }) : COMMON.filter(function (c) { return c[0] !== 'branch' && c[0] !== 'fy'; }).map(function (c) { return { field: c[0], header: c[1], date: DATE_FIELDS.indexOf(c[0]) >= 0 }; }));
    var fld = function (k, label, v, opt) { opt = opt || {}; var dis = ro || opt.ro ? ' disabled' : ''; if (opt.area) return '<div class="fld wide"><label>' + esc(label) + '</label><textarea data-tf="' + k + '" rows="2"' + dis + '>' + esc(v) + '</textarea></div>'; return '<div class="fld' + (opt.wide ? ' wide' : '') + '"><label>' + esc(label) + '</label><input data-tf="' + k + '" value="' + esc(v == null ? '' : v) + '"' + (opt.list ? ' list="' + opt.list + '"' : '') + (opt.date ? ' placeholder="dd-mm-yyyy"' : '') + dis + '></div>'; };
    var fys = uniq(db().tracker.map(function (x) { return x.fy; }).concat([fyOf(M.today()), (function () { var c = fyOf(M.today()), y = +c.slice(0, 4) + 1; return y + '-' + String(y + 1).slice(2); })()])).filter(function (x) { return /^20\d\d-\d\d$/.test(x); }).reverse();
    var brs = uniq(BRANCHES.concat(db().tracker.map(function (x) { return x.branch; })).filter(function (b) { return b && b !== 'UNASSIGNED'; }));
    var sel = function (k, label, opts, v) { return '<div class="fld"><label>' + label + '</label><select data-sel="' + k + '"' + (ro || !isNew ? ' disabled' : '') + '>' + opts.map(function (o) { return '<option' + (o === v ? ' selected' : '') + '>' + esc(o) + '</option>'; }).join('') + '</select></div>'; };
    $('#trkEditTitle').textContent = (isNew ? 'New enquiry' : (r.enqNo || 'Enquiry')) + (f ? ' · ' + f.sheetName : '');
    $('#trkEditBody').innerHTML = (isNew ? '<p class="note">Choose the branch and financial year: the enquiry goes into that register, with its columns and the next enquiry number.' + (newFmt ? ' <b>New register ' + esc(newFmt.sheetName) + '</b> will be created in the same format as ' + esc(String(newFmt.source || '').replace('Created in the app from ', '')) + '.' : '') + '</p>' : '') +
      '<div class="fields">' + (isNew ? sel('branch', 'Branch (unit)', brs.indexOf(r.branch) >= 0 ? brs : brs.concat([r.branch]), r.branch) + sel('fy', 'Financial year', fys.indexOf(r.fy) >= 0 ? fys : [r.fy].concat(fys), r.fy) : fld('branch', 'Branch (unit)', r.branch, { list: 'trkBranchList2' }) + fld('fy', 'Financial year', r.fy)) +
      cols.map(function (c) { var v = r[c.field]; if (c.date && ISO.test(v || '')) v = show(v, true); return fld(c.field, c.header + (c.formula ? ' (formula in Excel)' : ''), v, { date: c.date, ro: !!c.formula, wide: c.field === 'project', area: c.field === 'remarks', list: c.field === 'status' ? 'trkStatusList' : null }); }).join('') +
      '</div><datalist id="trkStatusList">' + uniq(['PENDING', 'QUOTED', 'WON', 'POTENTIAL', 'HOLD', 'REGRET', 'CLOSED', 'LOST'].concat(statuses)).map(function (s) { return '<option>' + esc(s) + '</option>'; }).join('') + '</datalist><datalist id="trkBranchList2">' + BRANCHES.map(function (b) { return '<option>' + b + '</option>'; }).join('') + '</datalist>' +
      '<h3 class="sub-h">Customer e-mail &amp; files</h3><div id="trkFiles"></div>' +
      '<p class="note">Dates: dd-mm-yyyy. ' + (r.updatedBy ? 'Last change by ' + esc(r.updatedBy) + ' ' + esc(String(r.updatedAt || '').slice(0, 16).replace('T', ' ')) + '. ' : '') + (r.src ? 'Loaded from ' + esc(r.src) + (r.sheetRow ? ', row ' + r.sheetRow : '') + '.' : '') + '</p>';
    $$('#trkEditBody [data-sel]').forEach(function (s) { s.onchange = function () { var keep = collectInto(JSON.parse(JSON.stringify(V.edit.rec))); delete keep.enqNo; var b = $('#trkEditBody [data-sel="branch"]').value, y = $('#trkEditBody [data-sel="fy"]').value, nb = blankFor(b, y, keep); openEditor(nb.rec, true, nb.newFmt); }; });
    renderFiles();
    $('#trkSave').hidden = ro; $('#trkDel').hidden = ro || isNew;
    if (!$('#trkEditDlg').open) $('#trkEditDlg').showModal();
  }
  function collectInto(r) {
    var bad = [];
    $$('#trkEditBody [data-tf]').forEach(function (el) {
      var k = el.dataset.tf, v = el.value.trim(), isDate = DATE_FIELDS.indexOf(k.replace(/_\d+$/, '')) >= 0;
      if (isDate && v) { var d = parseDate(v); if (d) v = d; else if (!/^-+$/.test(v)) bad.push(k); }
      else if (v !== '' && /^-?\d+(\.\d+)?$/.test(v) && (typeof r[k] === 'number' || /^(projectValue|finishWt|expQty|items|rfqValue)$/.test(k))) v = +v;
      if (k === 'branch' || k === 'fy') v = v.toUpperCase();
      if (v === '') delete r[k]; else r[k] = v;
    });
    r._bad = bad; return r;
  }
  function saveEdit() {
    var e = V.edit; if (!e) return;
    var r = collectInto(e.rec), f = e.newFmt || fmtByKey(r.fmt), bad = r._bad; delete r._bad;
    if (bad.length) { alert('Check the date format (dd-mm-yyyy): ' + bad.join(', ')); return; }
    if (!r.customer) { alert('Enter the customer.'); return; }
    if (f) f.cols.forEach(function (c) { if (c.formula && c.field === 'totalValue') { var a = +r.expQty || 0, b = +r.projectValue || 0; if (a && b) r.totalValue = a * b; } });
    if (f && f.cols.some(function (c) { return c.field === 'unit'; })) r.unit = r.branch;
    r.files = (r.files || []).filter(function (x) { return !e.removed[x.fid]; });
    r.key = r.fmt + '|' + (r.enqNo ? String(r.enqNo).toUpperCase() : 'NEW' + r.id);
    var list = db().tracker;
    if (r.enqNo && list.some(function (x) { return x.id !== r.id && x.fmt === r.fmt && String(x.enqNo).toUpperCase() === String(r.enqNo).toUpperCase(); })) { alert(r.enqNo + ' already exists in this register.'); return; }
    if (e.newFmt && !fmtByKey(e.newFmt.key)) db().trackerFmt.push(e.newFmt);
    Object.keys(e.removed).forEach(delFile);
    var i = list.findIndex(function (x) { return x.id === r.id; }); if (i >= 0) list[i] = r; else list.push(r);
    M.save(); V.edit = null; $('#trkEditDlg').close(); msg('Saved ' + (r.enqNo || r.customer) + ' in ' + (f ? f.sheetName : r.branch) + (r.files.length ? ' with ' + r.files.length + ' attachment(s)' : '')); render();
  }
  function deleteEdit() {
    var e = V.edit; if (!e || !confirm('Delete enquiry ' + (e.rec.enqNo || e.rec.customer) + (e.rec.files && e.rec.files.length ? ' and its ' + e.rec.files.length + ' attachment(s)' : '') + '?')) return;
    (e.rec.files || []).forEach(function (f) { delFile(f.fid); }); e.uploaded.forEach(delFile);
    var list = db().tracker, i = list.findIndex(function (x) { return x.id === e.rec.id; }); if (i >= 0) list.splice(i, 1);
    M.save(); V.edit = null; $('#trkEditDlg').close(); render();
  }

  /* ---------------- export in the same format ---------------- */
  function cloneS(s) { return s ? JSON.parse(JSON.stringify(s)) : {}; }
  function toDate(iso) { return new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10))); }
  function titleVal(v) { return v && typeof v === 'object' && v.__date ? toDate(v.__date) : v; }
  function writeRegister(wb, f, recs, name) {
    var hr = f.headerRow || 5, ws = wb.addWorksheet(name, { state: f.hidden ? 'hidden' : 'visible', views: [{ state: 'frozen', ySplit: hr, xSplit: 0, zoomScale: 90 }], pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    var lastC = f.cols.reduce(function (m, c) { return Math.max(m, c.c); }, 1);
    f.cols.forEach(function (c) { ws.getColumn(c.c).width = c.width || 10; });
    (f.title || []).forEach(function (t) { var cell = ws.getCell(t.r, t.c); cell.value = titleVal(t.v); cell.style = cloneS(t.s); });
    Object.keys(f.titleHeights || {}).forEach(function (r) { ws.getRow(+r).height = f.titleHeights[r]; });
    (f.titleMerges || []).forEach(function (m) { try { ws.mergeCells(m); } catch (e) { /* overlap */ } });
    var hrow = ws.getRow(hr); if (f.headerHeight) hrow.height = f.headerHeight;
    f.cols.forEach(function (c) { var cell = hrow.getCell(c.c); cell.value = c.header || null; cell.style = cloneS(c.hs); });
    var r = hr;
    recs.forEach(function (rec, i) {
      r++; var row = ws.getRow(r); if (f.dataHeight) row.height = f.dataHeight;
      f.cols.forEach(function (c) {
        var cell = row.getCell(c.c), st = cloneS(c.ds || {}), v = c.field ? rec[c.field] : null;
        if (c.field === 'slNo') v = i + 1;
        if (c.formula && v != null && v !== '') { cell.value = { formula: c.formula.replace(/\{r\}/g, r), result: typeof v === 'number' ? v : undefined }; }
        else if (typeof v === 'string' && ISO.test(v)) { cell.value = toDate(v); st.numFmt = 'dd-mm-yyyy'; }
        else cell.value = v == null || v === '' ? null : v;
        cell.style = st;
      });
    });
    var last = r;
    (f.footer || []).forEach(function (ft) { var fr = last + ft.dr, cell = ws.getCell(fr, ft.c); cell.value = ft.v; cell.style = cloneS(ft.s); if (ft.h) ws.getRow(fr).height = ft.h; if (ft.span > 1) { try { ws.mergeCells(fr, ft.c, fr, ft.c + ft.span - 1); } catch (e) { /* ignore */ } } });
    if (f.summary) {
      var s = f.summary, sr = last + s.dr, c = s.c, total = recs.length;
      var cnt = function (re) { return recs.filter(function (x) { return re.test(String(x.status || '').toUpperCase()); }).length; };
      var quoted = cnt(/QUOT/);
      var hc = ws.getRow(sr - 1); [s.head[0] || 'DESCRIPTION', s.head[1] || 'NO OF RFQ', s.head[2] || 'Percentage Ratio'].forEach(function (h, k) { var cell = hc.getCell(c + k); cell.value = h; cell.style = cloneS(s.hs); cell.numFmt = 'General'; });
      s.labels.forEach(function (lab, k) {
        var u = lab.toUpperCase(), n, base = 'total';
        if (/TOTAL/.test(u)) n = total; else if (/QUOT/.test(u)) n = quoted; else if (/WON/.test(u)) { n = cnt(/WON/); base = 'quoted'; } else if (/POTENTIAL/.test(u)) { n = cnt(/POTENTIAL/); base = 'quoted'; }
        else if (/REGRET/.test(u)) n = cnt(/REGRET/); else if (/CLOS/.test(u)) n = cnt(/CLOS/); else if (/HOLD/.test(u)) n = cnt(/HOLD/); else if (/LOST/.test(u)) n = cnt(/LOST/); else if (/PEND/.test(u)) n = cnt(/PEND/); else n = cnt(new RegExp(u.replace(/^NO OF\s*/, '').replace(/[^A-Z]/g, '').slice(0, 5) || 'ZZZ'));
        var row = ws.getRow(sr + k), L = row.getCell(c), N = row.getCell(c + 1), P = row.getCell(c + 2);
        L.value = lab; N.value = n; [L, N, P].forEach(function (x) { x.style = cloneS(s.s); }); N.numFmt = '0'; P.numFmt = '0%';
        if (!/TOTAL/.test(u)) { var den = base === 'quoted' ? colLetter(c + 1) + (sr + s.labels.findIndex(function (x) { return /QUOT/i.test(x); })) : colLetter(c + 1) + sr; P.value = { formula: 'IFERROR(' + colLetter(c + 1) + (sr + k) + '/' + den + ',0)' }; }
      });
    }
    if (f.autofilter !== false) ws.autoFilter = { from: { row: hr, column: 1 }, to: { row: Math.max(hr, last), column: lastC } };
    return ws;
  }
  async function exportSame() {
    if (!window.ExcelJS) { msg('Excel library did not load', true); return; }
    var list = filtered(), d = db(), groups = {};
    list.forEach(function (r) { (groups[r.fmt] = groups[r.fmt] || []).push(r); });
    var fmts = Object.keys(groups).map(fmtByKey).filter(Boolean).sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
    if (!fmts.length) { msg('Nothing to export for these filters.', true); return; }
    var wb = new ExcelJS.Workbook(); wb.creator = 'RFQ & Quotation system'; var names = {};
    fmts.forEach(function (f) {
      var n = String(f.sheetName).replace(/[\\\/\?\*\[\]:]/g, '-').slice(0, 31), k = 2; while (names[n.toUpperCase()]) n = n.slice(0, 28) + ' ' + k++; names[n.toUpperCase()] = 1;
      writeRegister(wb, f, sortRecs(groups[f.key]).sort(function (a, b) { return (a.sheetRow || 1e9) - (b.sheetRow || 1e9); }), n);
    });
    if ($('#trkWithSummary').checked) { summarySheet(wb, list); custSheet(wb, list); }
    var buf = await wb.xlsx.writeBuffer(), tag = [V.branch, V.fy].filter(Boolean).join('_').replace(/\s+/g, '') || 'ALL';
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([buf], { type: XLSX_MIME })); a.download = 'RFQ_Tracker_' + tag + '_' + M.today() + '.xlsx'; document.body.appendChild(a); a.click(); a.remove();
    msg('Exported ' + fmts.length + ' register sheet(s), ' + list.length + ' enquiries.');
  }
  function summarySheet(wb, list) {
    var ws = wb.addWorksheet('BRANCH-FY SUMMARY'), fys = uniq(list.map(function (r) { return r.fy; })), brs = uniq(list.map(function (r) { return r.branch; }));
    var G = ['Pending', 'Quoted', 'Won', 'Potential', 'Hold', 'Regret', 'Closed', 'Lost', 'Other'];
    ws.getCell('A1').value = 'RFQ TRACKER SUMMARY - BRANCH WISE / YEAR WISE (generated ' + M.today() + ')'; ws.getCell('A1').font = { bold: true, size: 12 };
    var head = ['Branch', 'FY', 'Enquiries'].concat(G).concat(['Quote ratio', 'Win ratio (of quoted)']);
    head.forEach(function (h, i) { var c = ws.getCell(3, i + 1); c.value = h; c.font = { bold: true }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9E1F2' } }; });
    var r = 3; brs.forEach(function (b) { fys.forEach(function (f) { var l = list.filter(function (x) { return x.branch === b && x.fy === f; }); if (!l.length) return; r++; var g = {}; l.forEach(function (x) { var s = statusGroup(x.status); g[s] = (g[s] || 0) + 1; }); var q = (g.Quoted || 0) + (g.Won || 0) + (g.Potential || 0) + (g.Lost || 0); [b, f, l.length].concat(G.map(function (k) { return g[k] || 0; })).concat([q / l.length, q ? (g.Won || 0) / q : 0]).forEach(function (v, i) { var c = ws.getCell(r, i + 1); c.value = v; if (i >= head.length - 2) c.numFmt = '0%'; }); }); });
    head.forEach(function (_, i) { ws.getColumn(i + 1).width = i < 2 ? 16 : 12; });
  }
  function msg(t, err) { var el = $('#trkMsg'); if (el) { el.textContent = t; el.className = 'status ' + (err ? 'err' : 'ok'); } if (window.RFQ_APP && RFQ_APP.toast) RFQ_APP.toast(t); }

  /* ---------------- wiring ---------------- */
  function init() {
    if (!$('#trackerPanel')) return;
    $('#trkImportBtn').onclick = function () { $('#trkFile').click(); };
    $('#trkFile').onchange = async function () { var f = this.files[0]; this.value = ''; if (!f) return; msg('Reading ' + f.name + ' …'); try { showPreview(f, await readFile(f)); msg(''); } catch (e) { msg('Could not read ' + f.name + ': ' + e.message, true); } };
    $('#trkImportGo').onclick = doImport; $('#trkImportCancel').onclick = function () { $('#trkImportDlg').close(); V.preview = null; };
    $('#trkExport').onclick = exportSame;
    $('#trkCustXls').onclick = exportCust; $('#trkCustSort').onchange = function () { CS.sort = this.value; renderCustStatus(filtered({ cust: true })); };
    $('#trkCustExpand').onclick = function () { var all = custRows(filtered({ cust: true })), any = all.some(function (c) { return !CS.open[c.key]; }); all.forEach(function (c) { CS.open[c.key] = any; }); this.textContent = any ? 'Collapse all' : 'Expand all'; renderCustStatus(filtered({ cust: true })); }; $('#trkNew').onclick = newRecord;
    $('#trkSave').onclick = saveEdit; $('#trkDel').onclick = deleteEdit; $('#trkCancel').onclick = cancelEdit; $('#trkEditDlg').addEventListener('cancel', function (ev) { ev.preventDefault(); cancelEdit(); });
    $('#trkFy').onchange = function () { V.fy = this.value; V.limit = 300; render(); };
    $('#trkBranch').onchange = function () { V.branch = this.value; V.limit = 300; render(); };
    $('#trkFmt').onchange = function () { V.fmt = this.value; V.limit = 300; render(); };
    $('#trkStatus').onchange = function () { V.status = this.value; V.limit = 300; render(); };
    $('#trkSearch').oninput = function () { V.q = this.value.trim(); V.limit = 300; renderTable(filtered()); };
    $('#trkClear').onclick = function () { V.fy = V.branch = V.fmt = V.status = V.q = V.custKey = ''; $('#trkSearch').value = ''; render(); };
    document.addEventListener('rfq-sync', function () { health(); });
    if ($('#dtFy')) { $('#dtFy').onchange = function () { OV.fy = this.value; overview(); }; $('#dtBranch').onchange = function () { OV.branch = this.value; overview(); }; $('#dtOpen').onclick = function () { V.fy = OV.fy || ''; V.branch = OV.branch; V.fmt = ''; if (window.RFQ_APP) RFQ_APP.showTab('trackerPanel'); }; }
    checkServer(); if (!$('#trackerPanel').hidden) render();
    document.addEventListener('rfq-data-changed', function () { if (!$('#trackerPanel').hidden && !$('#trkEditDlg').open && !$('#trkImportDlg').open) render(); });
  }
  window.RFQ_TRACKER = { render: render, overview: overview, custRows: custRows, custKey: custKey, readFile: readFile, analyseSheet: analyseSheet, statusGroup: statusGroup, exportSame: exportSame, _state: V };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
