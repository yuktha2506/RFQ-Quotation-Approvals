/* BOM in the company format - sheet "2A RAW MATERIAL" (standing format used for Hailstone / Propel quotes):
   No | MAIN PART (L1) | CHILD PART (L2) | SUB-CHILD (L3) | SUB-SUB-CHILD (L4+) | Description | Plate/Tube/I-beam/Rod/Section |
   SIZE | THK/SEC | QTY | DRG KG/PC | RM KG/PC | RM KG TOTAL | RATE | RM COST | SCRAP (-) | NET RM | REMARK
   Numbering 1 / 1.1 / 1.1.1; shaded assembly (L1 / L2) rows carry kg and cost totals of their parts.
   Built live from the lines on the RFQ screen (drawing / sub-drawing / Excel / manual), with their rates
   (manual, last purchase price or master). Shown on the RFQ screen and exported to Excel with formulas. */
(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var num = function (v) { if (v == null || v === '') return null; var n = Number(v); return isFinite(n) ? n : null; };
  var f2 = function (v, d) { return v == null || !isFinite(v) ? '' : Number(v).toLocaleString('en-IN', { minimumFractionDigits: d == null ? 2 : d, maximumFractionDigits: d == null ? 2 : d }); };
  var XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  var HEAD = ['No', 'MAIN PART (L1)', 'CHILD PART (L2)', 'SUB-CHILD (L3)', 'SUB-SUB-CHILD (L4+)', 'Description', 'Plate / Tube / I-beam / Rod / Section', 'SIZE', 'THK / SEC', 'QTY (per set)', 'DRG KG / PC', 'RM KG / PC', 'RM KG TOTAL', 'RATE (Rs)', 'RM COST (Rs)', 'SCRAP (-) (Rs)', 'NET RM (Rs)', 'REMARK'];

  function typeOf(l) {
    var d = String((l.size || '') + ' ' + (l.desc || '')).toUpperCase();
    if (l.kind === 'PLATE') return 'Plate'; if (l.kind === 'TUBE') return 'Tube'; if (l.kind === 'BAR') return 'Rod';
    if (l.kind === 'SECTION') return /ISMB|BEAM|NPB|WPB|HE[AB]|IPE|UB\b/.test(d) ? 'I-beam' : 'Section';
    if (l.kind === 'BOP') return 'Bought-out'; if (l.kind === 'ASSY') return 'Assembly'; return 'Other';
  }
  function sizeOf(l) {
    if (l.kind === 'PLATE') return [l.l, l.b].filter(function (x) { return x != null && x !== ''; }).join(' x ');
    if (l.kind === 'TUBE' || l.kind === 'SECTION' || l.kind === 'BAR') return String(l.size || '').trim() || String(l.desc || '').replace(/\s+/g, ' ').slice(0, 40);
    return '';
  }
  function thkOf(l) { if (l.kind === 'PLATE') return l.thk == null ? '' : l.thk; if (l.kind === 'TUBE' || l.kind === 'SECTION') return l.thk || (l.tubeLg ? 'L ' + l.tubeLg : ''); if (l.kind === 'BAR') return l.tubeLg || l.l ? 'L ' + (l.tubeLg || l.l) : ''; return ''; }
  function remarkOf(l, c) {
    var r = [];
    if (l.grade && l.kind !== 'BOP' && l.kind !== 'ASSY') r.push(l.grade);
    if (l.rateSrc === 'user') r.push('rate entered'); else if (l.rateSrc === 'excel') r.push('rate from Excel');
    else if (l.lpp && /last purchase/.test(l.rateWhy || '')) r.push('last purchase Rs ' + f2(l.lpp.price) + ' ' + (window.RFQ_LPP ? RFQ_LPP.show(l.lpp.date) : l.lpp.date) + ' ' + l.lpp.vendor.split(' ').slice(0, 2).join(' ') + (/vehicle/.test(l.rateWhy) ? ' + vehicle' : ''));
    else if (l.rateSrc === 'suggested') r.push('master rate');
    var bw = num(l.bomWt), L = num(l.l), B = num(l.b), T = num(l.thk);
    if (l.kind === 'PLATE' && bw && L && B && T) { var calc = L * B * T * 7.85e-6; if (Math.abs(bw - calc) / calc > 0.10) r.push('check wt: drg ' + f2(bw) + ' vs size ' + f2(calc) + ' kg'); }
    if (c && c.leaf && c.unit == null) r.push('rate missing');
    return r.join(' · ');
  }
  /* rows in display order with level, numbering and values; a missing top assembly is added from the main drawing */
  function build() {
    if (!window.RFQ_APP || !RFQ_APP.state) return null;
    var S = RFQ_APP.state, lines = S.lines; if (!lines.length) return null;
    var C = RFQ_APP.compute(), meta = RFQ_APP.meta ? RFQ_APP.meta() : {}, rows = [];
    meta.lot = C.totals && C.totals.lot;
    var tops = lines.filter(function (l) { return !l.parentId; });
    var synth = !(tops.length === 1 && (tops[0].kind === 'ASSY' || lines.some(function (x) { return x.parentId === tops[0].id; })));
    var kidsOf = function (id) { return lines.filter(function (x) { return x.parentId === id; }); };
    function add(l, level, no, parentExt) {
      var c = C.rows[l.id] || {}, kids = kidsOf(l.id), ext = c.ext != null ? c.ext : (num(l.qty) || 1) * parentExt;
      var isRm = ['PLATE', 'TUBE', 'SECTION', 'BAR', 'OTHER'].indexOf(l.kind) >= 0;
      var row = { no: no, level: level, part: l.partNo || '', desc: l.desc || '', type: kids.length ? 'Assembly' : typeOf(l), size: kids.length ? '' : sizeOf(l), thk: kids.length ? '' : thkOf(l), qty: ext, header: !!kids.length, line: l };
      if (!kids.length) {
        row.drg = c.wt; row.rmPc = l.kind === 'BOP' ? null : (c.rmWt != null ? c.rmWt : c.wt); row.rate = num(l.rate);
        row.rmTot = row.rmPc != null ? row.rmPc * ext : null;
        row.cost = l.kind === 'BOP' || l.kind === 'ASSY' ? (row.rate != null ? row.rate * ext : null) : (row.rmTot != null && row.rate != null ? row.rmTot * row.rate : null);
        row.scrap = c.scrap != null ? c.scrap * ext : (row.cost != null ? 0 : null);
        row.net = row.cost != null ? row.cost - (row.scrap || 0) : null; row.isRm = isRm; row.remark = remarkOf(l, c);
      } else row.remark = l.grade || '';
      row.note = l.note || ''; if (row.note) row.remark = row.note + (row.remark ? ' · ' + row.remark : '');
      row.manual = l.src === 'manual';
      rows.push(row);
      kids.forEach(function (k, i) { add(k, level + 1, no + '.' + (i + 1), ext); });
      if (kids.length) { var sub = rows.slice(rows.indexOf(row) + 1).filter(function (x) { return x.no.indexOf(no + '.') === 0 && !x.header; }); ['rmTot', 'cost', 'scrap', 'net'].forEach(function (k) { row[k] = sub.reduce(function (a, x) { return a + (x[k] || 0); }, 0); }); row.drgTot = sub.reduce(function (a, x) { return a + (x.drg || 0) * (x.qty || 0); }, 0); row.drg = ext ? row.drgTot / ext : null; }
    }
    if (synth) {
      var top = { no: '1', level: 1, note: (RFQ_APP.state.bomL1 && RFQ_APP.state.bomL1.note) || '', part: String(meta.drgNo || meta.mainFile || 'MAIN ASSEMBLY').replace(/\.(pdf|dxf|dwg|step|stp)$/i, ''), desc: meta.title || 'Main assembly (from drawing)', type: 'Assembly', size: '', thk: '', qty: num(meta.lot) || 1, header: true, synth: true, remark: meta.rev ? 'rev ' + meta.rev : '' };
      rows.push(top);
      tops.forEach(function (l, i) { add(l, 2, '1.' + (i + 1), 1); });
      var sub = rows.filter(function (x) { return !x.header; }); ['rmTot', 'cost', 'scrap', 'net'].forEach(function (k) { top[k] = sub.reduce(function (a, x) { return a + (x[k] || 0); }, 0); }); top.drgTot = sub.reduce(function (a, x) { return a + (x.drg || 0) * (x.qty || 0); }, 0); top.drg = top.drgTot; top.qty = 1;
    } else tops.forEach(function (l, i) { add(l, 1, String(i + 1), 1); });
    var leaves = rows.filter(function (x) { return !x.header; });
    var tot = { drg: leaves.reduce(function (a, x) { return a + (x.drg || 0) * (x.qty || 0); }, 0) };
    ['rmTot', 'cost', 'scrap', 'net'].forEach(function (k) { tot[k] = leaves.reduce(function (a, x) { return a + (x[k] || 0); }, 0); });
    return { rows: rows, tot: tot, meta: meta, missing: leaves.filter(function (x) { return x.net == null; }).length };
  }
  var KINDS = ['PLATE', 'TUBE', 'SECTION', 'BAR', 'BOP', 'ASSY', 'OTHER'];
  function canEdit() { var u = window.RFQ_MASTERS && RFQ_MASTERS.me ? RFQ_MASTERS.me() : null; return !u || u.role !== 'viewer'; }
  function inp(id, f, v, cls, ph) { return '<input class="bf ' + (cls || '') + '" data-id="' + esc(id) + '" data-bf="' + f + '" value="' + esc(v == null ? '' : v) + '"' + (ph ? ' placeholder="' + esc(ph) + '"' : '') + '>'; }
  var pendingRender = false;
  function render() {
    var box = $('#bomFmt'); if (!box) return;
    var ae = document.activeElement, inBox = ae && box.contains(ae) && /^(INPUT|SELECT)$/.test(ae.tagName);
    if (inBox && ae.tagName === 'INPUT' && ae.value !== ae.defaultValue) { pendingRender = true; return; } // never overwrite what the user is typing
    var keep = inBox ? [ae.dataset.id, ae.dataset.bf] : null;
    pendingRender = false;
    var b = build(); $('#bomFmtCard').hidden = !b;
    if (!b) { box.innerHTML = ''; return; }
    var ed = canEdit();
    $('#bomFmtNote').textContent = (b.meta.drgNo || '') + (b.meta.title ? ' · ' + b.meta.title : '') + ' · ' + b.rows.filter(function (r) { return !r.header; }).length + ' parts' + (b.rows.some(function (r) { return r.manual; }) ? ' (' + b.rows.filter(function (r) { return r.manual; }).length + ' added manually)' : '') + ' · drawing wt ' + f2(b.tot.drg) + ' kg · RM ' + f2(b.tot.rmTot) + ' kg · net RM Rs ' + f2(b.tot.net, 0) + (b.missing ? ' · ' + b.missing + ' line(s) without rate' : '');
    $('#bomFmtAdd').hidden = $('#bomFmtSave').hidden = !ed;
    var cell = function (v, cls) { return '<td' + (cls ? ' class="' + cls + '"' : '') + '>' + v + '</td>'; };
    box.innerHTML = '<table class="bomfmt' + (ed ? ' edit' : '') + '"><thead><tr>' + HEAD.map(function (h, i) { return '<th' + (i >= 9 && i <= 16 ? ' class="n"' : '') + '>' + esc(h) + '</th>'; }).join('') + (ed ? '<th></th>' : '') + '</tr></thead><tbody>' + b.rows.map(function (r) {
      var l = r.line, id = l ? l.id : '__L1__', lv = Math.min(r.level, 4), leaf = !r.header;
      var partCell = ed ? inp(id, 'partNo', r.part, 'pn', 'part no') : '<b>' + esc(r.part) + '</b>';
      var parts = [1, 2, 3, 4].map(function (k) { return k === lv ? partCell : ''; });
      var isPlate = l && l.kind === 'PLATE', parentExt = l ? (r.qty || 0) / (Number(l.qty) || 1) : 1;
      var typeCell = ed && l ? '<select class="bf" data-id="' + esc(id) + '" data-bf="kind">' + KINDS.map(function (k) { return '<option value="' + k + '"' + (k === l.kind ? ' selected' : '') + '>' + esc(typeOf({ kind: k, desc: l.desc, size: l.size }) === 'Other' ? 'Other' : (k === 'ASSY' ? 'Assembly' : typeOf({ kind: k, desc: l.desc, size: l.size }))) + '</option>'; }).join('') + '</select>' : esc(r.type);
      var tds = [
        cell(esc(r.no) + (r.manual ? '<small class="man-tag">added</small>' : '')),
      ].concat(parts.map(function (p) { return cell(p, 'pn'); })).concat([
        cell(ed ? inp(id, 'desc', r.desc, 'd') : esc(r.desc), 'd'),
        cell(typeCell),
        cell(ed && leaf && l && l.kind !== 'BOP' && l.kind !== 'ASSY' ? inp(id, isPlate ? 'plateSize' : 'size', isPlate ? r.size : (l.size || ''), 's', isPlate ? 'L x B' : 'e.g. 40x40x3') : esc(r.size)),
        cell(ed && leaf && l && l.kind !== 'BOP' ? inp(id, 'thk', l.thk, 'n4') : esc(r.thk)),
        cell(ed && l && !r.synth ? inp(id, 'qtySet', r.qty, 'n4 r', '') + (parentExt !== 1 ? '<small>' + f2(Number(l.qty) || 0, 0) + ' / assy</small>' : '') : f2(r.qty, 0), 'n'),
        cell(r.header ? f2(r.drgTot, 2) + '<small>total</small>' : (ed && l && l.kind !== 'BOP' ? inp(id, 'wt', l.wt != null && l.wt !== '' ? l.wt : (r.drg == null ? '' : Math.round(r.drg * 1000) / 1000), 'n6 r' + (l.wt != null && l.wt !== '' ? ' man' : '')) : f2(r.drg, 3)), 'n'),
        cell(r.header ? '' : f2(r.rmPc, 3), 'n'),
        cell(f2(r.rmTot, 2), 'n'),
        cell(r.header ? '' : (ed && l ? inp(id, 'rate', r.rate == null ? '' : r.rate, 'n6 r' + (l.rateSrc === 'user' ? ' man' : ''), 'rate') : f2(r.rate)), 'n' + (l && l.rateSrc === 'user' ? ' man' : l && l.lpp && /last purchase/.test(l.rateWhy || '') ? ' lpp' : '')),
        cell(f2(r.cost), 'n'), cell(f2(r.scrap), 'n'), cell('<b>' + f2(r.net) + '</b>', 'n'),
        cell(ed ? inp(id, 'note', r.note, 'rmk', 'your remark') + '<small>' + esc(r.note ? r.remark.slice(r.note.length).replace(/^ · /, '') : r.remark) + '</small>' : esc(r.remark), 'rm')
      ]);
      if (ed) tds.push(cell((r.header ? '<button type="button" class="btn ghost sm" data-bfadd="' + esc(r.synth ? '' : id) + '" title="Add a part under this assembly">+ part</button>' : '') + (r.synth ? '' : '<button type="button" class="x" data-bfdel="' + esc(id) + '" title="Delete line" aria-label="Delete line">×</button>'), 'act'));
      return '<tr class="' + (r.header ? 'h' + Math.min(r.level, 2) : '') + (r.manual ? ' manual' : '') + '">' + tds.join('') + '</tr>';
    }).join('') + '<tr class="tot"><td colspan="9">TOTAL (per set)</td><td></td><td class="n">' + f2(b.tot.drg) + '</td><td></td><td class="n">' + f2(b.tot.rmTot) + '</td><td></td><td class="n">' + f2(b.tot.cost) + '</td><td class="n">' + f2(b.tot.scrap) + '</td><td class="n"><b>' + f2(b.tot.net) + '</b></td><td></td>' + (ed ? '<td></td>' : '') + '</tr></tbody></table>' +
      '<p class="note"><span class="lg lpp"></span> rate from last purchase (SAP) <span class="lg man"></span> entered by you. ' + (ed ? 'Type in any white box to change it; press <b>+ part</b> on an assembly row or <b>+ Add line</b> for items not on the drawing, then <b>Save</b>.' : '') + '</p>';
    if (ed) bind();
    if (keep) { var el = box.querySelector('[data-id="' + keep[0] + '"][data-bf="' + keep[1] + '"]'); if (el) { el.focus(); if (el.select) try { el.select(); } catch (e) { /* select box */ } } }
  }
  function onEdit(id, f, v) {
    var S = RFQ_APP.state;
    if (id === '__L1__') { S.bomL1 = S.bomL1 || {}; S.bomL1[f === 'partNo' ? 'part' : f === 'desc' ? 'desc' : f] = v.trim(); RFQ_APP.render(); return; }
    var l = RFQ_APP.byId(id); if (!l) return;
    if (f === 'plateSize') { var m = String(v).toUpperCase().match(/(\d+(?:\.\d+)?)\s*[X*×]\s*(\d+(?:\.\d+)?)/); if (!m) { alert('Enter the plate size as L x B, e.g. 843 x 263'); RFQ_APP.render(); return; } RFQ_APP.edit(id, 'l', m[1]); RFQ_APP.edit(id, 'b', m[2]); }
    else if (f === 'qtySet') { var C = RFQ_APP.compute(), ext = (C.rows[id] || {}).ext || 0, per = Number(l.qty) || 1, parentExt = ext / per || 1, n = Number(v); if (!(n >= 0)) { RFQ_APP.render(); return; } RFQ_APP.edit(id, 'qty', String(Math.round(n / parentExt * 1000) / 1000)); }
    else if (f === 'note' || f === 'size') { l[f] = v.trim(); if (f === 'size' && l.rateSrc === 'suggested') l.rateSrc = ''; RFQ_APP.edit(id, 'partNo', l.partNo || ''); }
    else RFQ_APP.edit(id, f, v);
    RFQ_APP.render();
  }
  function bind() {
    Array.prototype.forEach.call(document.querySelectorAll('#bomFmt [data-bf]'), function (el) { el.onchange = function () { onEdit(el.dataset.id, el.dataset.bf, el.value); }; el.onkeydown = function (e) { if (e.key === 'Enter') el.blur(); }; });
    Array.prototype.forEach.call(document.querySelectorAll('#bomFmt [data-bfadd]'), function (b) { b.onclick = function () { addPart(b.dataset.bfadd || null); }; });
    Array.prototype.forEach.call(document.querySelectorAll('#bomFmt [data-bfdel]'), function (b) { b.onclick = function () { RFQ_APP.deleteLine(b.dataset.bfdel); }; });
  }
  function addPart(parentId) {
    var nid = RFQ_APP.addLine(parentId, { partNo: '', desc: 'NEW PART (not in drawing)', kind: 'PLATE', qty: 1 });
    setTimeout(function () { var el = document.querySelector('#bomFmt input[data-id="' + nid + '"][data-bf="partNo"]'); if (el) { el.focus(); el.scrollIntoView({ block: 'center' }); } }, 60);
  }
  function printReport() {
    var b = build(); if (!b) return; var m = b.meta, w = window.open('', '_blank'); if (!w) { alert('Allow pop-ups to open the BOM report'); return; }
    var company = (window.QUOTE_COMPANY && (window.QUOTE_COMPANY.name || window.QUOTE_COMPANY.companyName)) || 'MICRO-TECH C.N.C. PRIVATE LIMITED';
    var rows = b.rows.map(function (r) { var lv = Math.min(r.level, 4); return '<tr class="' + (r.header ? 'h' + Math.min(r.level, 2) : '') + '"><td>' + esc(r.no) + '</td>' + [1, 2, 3, 4].map(function (k) { return '<td class="pn">' + (k === lv ? esc(r.part) : '') + '</td>'; }).join('') + '<td>' + esc(r.desc) + (r.manual ? ' <i>(added)</i>' : '') + '</td><td>' + esc(r.type) + '</td><td style="white-space:nowrap">' + esc(r.size) + '</td><td>' + esc(r.thk) + '</td><td class="n">' + f2(r.qty, 0) + '</td><td class="n">' + (r.header ? f2(r.drgTot, 2) : f2(r.drg, 3)) + '</td><td class="n">' + (r.header ? '' : f2(r.rmPc, 3)) + '</td><td class="n">' + f2(r.rmTot, 2) + '</td><td class="n">' + (r.header ? '' : f2(r.rate)) + '</td><td class="n">' + f2(r.cost) + '</td><td class="n">' + f2(r.scrap) + '</td><td class="n"><b>' + f2(r.net) + '</b></td><td class="rm">' + esc(r.remark) + '</td></tr>'; }).join('');
    w.document.write('<!doctype html><html><head><meta charset="utf-8"><title>BOM report ' + esc(m.drgNo || '') + '</title><style>@page{size:A4 landscape;margin:8mm}body{font:9.5px Calibri,Arial,sans-serif;color:#111;margin:10px}h1{font-size:14px;margin:0;background:#1f3864;color:#fff;padding:6px 8px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #999;padding:2px 4px;vertical-align:top}th{background:#2f5597;color:#fff;font-size:8.5px}td.n{text-align:right;white-space:nowrap}td.pn{white-space:nowrap;font-family:Consolas,monospace;font-size:8.5px}td.rm{font-size:8px;color:#444;max-width:180px}tr.h1 td{background:#8ea9db;font-weight:bold}tr.h2 td{background:#d9e1f2;font-weight:bold}tr.tot td{background:#ffe699;font-weight:bold}.meta td{border:0;padding:2px 10px 2px 0;font-size:10.5px}.sign{margin-top:28px;display:flex;justify-content:space-between}.sign div{width:30%;border-top:1px solid #555;padding-top:3px;text-align:center}button{margin:8px 0;padding:6px 12px}@media print{button{display:none}}</style></head><body>' +
      '<h1>' + esc(company) + ' · BOM REPORT · 2A RAW MATERIAL</h1><table class="meta"><tr><td><b>Customer</b> ' + esc(m.customer || '') + '</td><td><b>Drawing</b> ' + esc((m.drgNo || '') + (m.rev ? ' rev ' + m.rev : '')) + '</td><td><b>Part name</b> ' + esc(m.title || '') + '</td><td><b>RFQ no.</b> ' + esc(m.rfqNo || '') + '</td><td><b>Date</b> ' + esc(m.date || '') + '</td><td><b>Lot</b> ' + esc(m.lot || 1) + ' set(s)</td></tr></table>' +
      '<table><thead><tr>' + HEAD.map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('') + '</tr></thead><tbody>' + rows + '<tr class="tot"><td colspan="9">TOTAL (per set)</td><td></td><td class="n">' + f2(b.tot.drg) + '</td><td></td><td class="n">' + f2(b.tot.rmTot) + '</td><td></td><td class="n">' + f2(b.tot.cost) + '</td><td class="n">' + f2(b.tot.scrap) + '</td><td class="n">' + f2(b.tot.net) + '</td><td></td></tr></tbody></table>' +
      '<p style="font-size:8px;color:#555">RM KG/PC includes cutting allowance; scrap deducted at the Base Price Master scrap rate. RATE: last purchase price (SAP) + vehicle where available, else master, or entered by the estimator.</p>' +
      '<div class="sign"><div>Prepared by</div><div>Checked by</div><div>Approved by</div></div><button onclick="print()">Print / Save as PDF</button><script>setTimeout(function(){print()},400)<\/script></body></html>');
    w.document.close();
  }
  async function exportXlsx() {
    var b = build(); if (!b || !window.ExcelJS) return;
    var wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('2A RAW MATERIAL', { views: [{ state: 'frozen', ySplit: 6, xSplit: 0 }], pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    var thin = { style: 'thin', color: { argb: 'FF999999' } }, BD = { top: thin, left: thin, bottom: thin, right: thin }, fill = function (c) { return { type: 'pattern', pattern: 'solid', fgColor: { argb: c } }; };
    var m = b.meta, company = (window.QUOTE_COMPANY && (window.QUOTE_COMPANY.name || window.QUOTE_COMPANY.companyName)) || 'MICRO-TECH C.N.C. PRIVATE LIMITED';
    ws.mergeCells('A1:R1'); ws.getCell('A1').value = company + ' - 2A RAW MATERIAL (BOM)'; ws.getCell('A1').font = { bold: true, size: 13, color: { argb: 'FFFFFFFF' } }; ws.getCell('A1').fill = fill('FF1F3864');
    [['A2', 'B2', 'Customer', m.customer], ['A3', 'B3', 'Drawing', [m.drgNo, m.rev ? 'rev ' + m.rev : ''].filter(Boolean).join(' ')], ['A4', 'B4', 'Part name', m.title], ['H2', 'I2', 'RFQ no.', m.rfqNo], ['H3', 'I3', 'Date', m.date], ['H4', 'I4', 'Lot (sets)', m.lot || 1]].forEach(function (x) { ws.getCell(x[0]).value = x[2]; ws.getCell(x[0]).font = { bold: true }; ws.getCell(x[1]).value = x[3] || ''; });
    var hr = 6; HEAD.forEach(function (h, i) { var c = ws.getCell(hr, i + 1); c.value = h; c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = fill('FF2F5597'); c.border = BD; c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; }); ws.getRow(hr).height = 32;
    var r = hr, rowOf = {}, first = hr + 1;
    b.rows.forEach(function (x) { r++; rowOf[x.no] = r; x._r = r; });
    var last = r;
    b.rows.forEach(function (x) {
      var R = x._r, lv = Math.min(x.level, 4), vals = [x.no, lv === 1 ? x.part : '', lv === 2 ? x.part : '', lv === 3 ? x.part : '', lv === 4 ? x.part : '', x.desc, x.type, x.size, x.thk === '' ? null : x.thk, x.qty];
      vals.forEach(function (v, i) { ws.getCell(R, i + 1).value = v === '' ? null : v; });
      if (x.header) {
        var end = R; for (var k = b.rows.indexOf(x) + 1; k < b.rows.length && b.rows[k].no.indexOf(x.no + '.') === 0; k++) end = b.rows[k]._r;
        var rng = function (col) { return col + (R + 1) + ':' + col + end; };
        ws.getCell(R, 11).value = { formula: 'SUMPRODUCT(' + rng('K') + ',' + rng('J') + ')', result: x.drgTot };
        ws.getCell(R, 13).value = { formula: 'SUBTOTAL(9,' + rng('M') + ')', result: x.rmTot }; ws.getCell(R, 15).value = { formula: 'SUBTOTAL(9,' + rng('O') + ')', result: x.cost };
        ws.getCell(R, 16).value = { formula: 'SUBTOTAL(9,' + rng('P') + ')', result: x.scrap }; ws.getCell(R, 17).value = { formula: 'SUBTOTAL(9,' + rng('Q') + ')', result: x.net };
      } else {
        ws.getCell(R, 11).value = x.drg == null ? null : Math.round(x.drg * 1000) / 1000;
        ws.getCell(R, 12).value = x.rmPc == null ? null : Math.round(x.rmPc * 1000) / 1000;
        ws.getCell(R, 13).value = x.rmPc == null ? null : { formula: 'L' + R + '*J' + R, result: x.rmTot };
        ws.getCell(R, 14).value = x.rate;
        ws.getCell(R, 15).value = x.rate == null ? null : { formula: x.rmPc == null ? 'N' + R + '*J' + R : 'M' + R + '*N' + R, result: x.cost };
        ws.getCell(R, 16).value = x.scrap == null ? null : Math.round(x.scrap * 100) / 100;
        ws.getCell(R, 17).value = x.rate == null ? null : { formula: 'O' + R + '-P' + R, result: x.net };
      }
      ws.getCell(R, 18).value = x.remark || null;
      for (var c = 1; c <= 18; c++) { var cl = ws.getCell(R, c); cl.border = BD; if (c >= 11 && c <= 17) cl.numFmt = c <= 13 ? '#,##0.000' : '#,##0.00'; if (c === 10) cl.numFmt = '#,##0'; if (x.header) { cl.font = { bold: true, color: x.level === 1 ? { argb: 'FFFFFFFF' } : undefined }; cl.fill = fill(x.level === 1 ? 'FF8EA9DB' : 'FFD9E1F2'); } if (c === 6 || c === 18) cl.alignment = { wrapText: true, vertical: 'top' }; }
      if (!x.header && x.line && x.line.rateSrc === 'user') ws.getCell(R, 14).fill = fill('FFFFF2CC');
    });
    r = last + 1; ws.mergeCells(r, 1, r, 9); ws.getCell(r, 1).value = 'TOTAL (per set)';
    ws.getCell(r, 11).value = { formula: 'SUMPRODUCT((LEN(B' + first + ':B' + last + ')+LEN(C' + first + ':C' + last + ')+LEN(D' + first + ':D' + last + ')+LEN(E' + first + ':E' + last + ')>0)*(L' + first + ':L' + last + '<>"")*K' + first + ':K' + last + '*J' + first + ':J' + last + ')', result: b.tot.drg };
    [[13, 'M'], [15, 'O'], [16, 'P'], [17, 'Q']].forEach(function (x) { ws.getCell(r, x[0]).value = { formula: 'SUBTOTAL(9,' + x[1] + first + ':' + x[1] + last + ')', result: b.tot[{ M: 'rmTot', O: 'cost', P: 'scrap', Q: 'net' }[x[1]]] }; });
    for (var c2 = 1; c2 <= 18; c2++) { var t = ws.getCell(r, c2); t.font = { bold: true }; t.fill = fill('FFFFE699'); t.border = BD; if (c2 >= 11 && c2 <= 17) t.numFmt = c2 <= 13 ? '#,##0.000' : '#,##0.00'; }
    r += 2; ws.mergeCells(r, 1, r, 18); ws.getCell(r, 1).value = 'RM KG/PC includes cutting allowance; scrap value deducted at the Base Price Master scrap rate. RATE: last purchase price (SAP) + vehicle where available, else master; yellow = rate entered by the estimator. Generated from the RFQ & Quotation system.'; ws.getCell(r, 1).font = { italic: true, size: 9 }; ws.getCell(r, 1).alignment = { wrapText: true }; ws.getRow(r).height = 28;
    [7, 18, 18, 16, 16, 34, 14, 14, 9, 9, 11, 11, 12, 10, 13, 12, 13, 40].forEach(function (w, i) { ws.getColumn(i + 1).width = w; });
    ws.autoFilter = { from: { row: hr, column: 1 }, to: { row: last, column: 18 } };
    var buf = await wb.xlsx.writeBuffer(), name = 'BOM_2A_RAW_MATERIAL_' + String(m.drgNo || m.rfqNo || 'RFQ').replace(/[^A-Za-z0-9._-]+/g, '_') + '.xlsx';
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([buf], { type: XLSX_MIME })); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  }
  function init() {
    var box = $('#bomFmt'); if (box) box.addEventListener('focusout', function () { setTimeout(function () { if (pendingRender && !(document.activeElement && box.contains(document.activeElement) && document.activeElement.value !== document.activeElement.defaultValue)) render(); }, 0); });
    var b = $('#bomFmtXls'); if (b) b.onclick = exportXlsx;
    var pdf = $('#bomFmtPdf'); if (pdf) pdf.onclick = printReport;
    var add = $('#bomFmtAdd'); if (add) add.onclick = function () { var S = RFQ_APP.state, tops = S.lines.filter(function (l) { return !l.parentId; }); var single = tops.length === 1 && S.lines.some(function (x) { return x.parentId === tops[0].id; }); addPart(single ? tops[0].id : null); };
    var sv = $('#bomFmtSave'); if (sv) sv.onclick = function () { var rec = RFQ_APP.save(true); if (rec) { var n = $('#bomFmtNote'); if (n) n.textContent = 'Saved as ' + rec.rfqNo + ' (' + rec.status + ') · ' + n.textContent; } };
  }
  window.RFQ_BOMFMT = { render: render, build: build, exportXlsx: exportXlsx, printReport: printReport };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
