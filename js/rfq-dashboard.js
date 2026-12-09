/* RFQ dashboard: KPIs, charts and the RFQ register built from RFQs saved on the RFQ screen.
   Charts are plain SVG (no chart library, works offline on IIS). Colours come from the
   --series-1..4 CSS variables (validated categorical palette, light + dark steps). */
(function () {
  'use strict';
  var M = RFQ_MASTERS;
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var OPEN = ['Received', 'In costing', 'Quoted', 'Pending approval', 'Approved', 'Rejected', 'Submitted', 'Negotiation', 'On hold'];
  var NOT_SENT = ['Received', 'In costing', 'Quoted', 'Pending approval', 'Approved', 'Rejected'];
  var F = { period: '12m', sort: 'date', dir: -1 };
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  /* Indian number formats: full (1,23,456) and compact (1.2 L, 3.45 Cr) */
  var inr = function (v, d) { return v == null || !isFinite(v) ? '—' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: d == null ? 0 : d, minimumFractionDigits: d == null ? 0 : d }); };
  function compact(v) {
    if (v == null || !isFinite(v)) return '—';
    var a = Math.abs(v);
    if (a >= 1e7) return (v / 1e7).toFixed(a >= 1e8 ? 1 : 2) + ' Cr';
    if (a >= 1e5) return (v / 1e5).toFixed(a >= 1e6 ? 1 : 2) + ' L';
    if (a >= 1e3) return (v / 1e3).toFixed(1) + ' K';
    return inr(v);
  }
  var day = function (s) { var d = s ? new Date(String(s).slice(0, 10) + 'T00:00:00') : null; return d && !isNaN(d) ? d : null; };
  var days = function (a, b) { var x = day(a), y = day(b); return x && y ? Math.round((y - x) / 864e5) : null; };
  var lotValue = function (r) { return r.lotTotal != null ? r.lotTotal : (Number(r.price != null ? r.price : r.total) || 0) * (Number(r.lot) || 1); };
  var rdate = function (r) { return r.date || r.savedDate || ''; };
  var who = function (r) { return String(r.statusBy || r.updatedBy || r.savedBy || '').replace(/^.*\\/, '') || '—'; };
  var stClass = function (s) { return s === 'Won' || s === 'Approved' ? 'won' : s === 'Lost' || s === 'Rejected' ? 'lost' : s === 'Regretted' ? 'regretted' : s === 'On hold' || s === 'Pending approval' ? 'hold' : 'open'; };

  /* ---------------- filtering ---------------- */
  function periodStart() {
    var t = day(M.today()), y = t.getFullYear(), m = t.getMonth();
    if (F.period === 'month') return new Date(y, m, 1);
    if (F.period === 'q') return new Date(y, m - 2, 1);
    if (F.period === '12m') return new Date(y, m - 11, 1);
    if (F.period === 'fy') return new Date(m >= 3 ? y : y - 1, 3, 1); // Indian FY: April-March
    return null;
  }
  function filtered(ignoreFlow) {
    var start = periodStart(), c = $('#dashCustomer').value, st = $('#dashStatus').value, ow = $('#dashOwner').value, q = $('#dashSearch').value.trim().toLowerCase();
    return M.data().rfqs.filter(function (r) {
      var d = day(rdate(r));
      if (start && (!d || d < start)) return false;
      if (c && r.customer !== c) return false;
      if (st && r.status !== st) return false;
      if (!ignoreFlow && F.flow && F.flow.indexOf(r.status) < 0) return false;
      if (ow && (r.owner || '') !== ow) return false;
      if (q && [r.rfqNo, r.customer, r.mainDrg, r.title, r.owner].join(' ').toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }
  function fillFilters() {
    var all = M.data().rfqs;
    var keep = function (sel, values, first) { var cur = sel.value; sel.innerHTML = '<option value="">' + first + '</option>' + values.map(function (v) { return '<option' + (v === cur ? ' selected' : '') + '>' + esc(v) + '</option>'; }).join(''); };
    keep($('#dashCustomer'), Array.from(new Set(all.map(function (r) { return r.customer; }).filter(Boolean))).sort(), 'All customers');
    keep($('#dashStatus'), M.STATUSES, 'All statuses');
    keep($('#dashOwner'), Array.from(new Set(all.map(function (r) { return r.owner; }).filter(Boolean))).sort(), 'All estimators');
  }

  /* ---------------- tooltip ---------------- */
  var tip = document.createElement('div'); tip.className = 'dtip'; tip.hidden = true; document.body.appendChild(tip);
  document.addEventListener('mousemove', function (e) {
    var t = e.target.closest && e.target.closest('[data-tip]');
    if (!t || !t.closest('#rfqDashboard')) { tip.hidden = true; return; }
    tip.innerHTML = t.getAttribute('data-tip'); tip.hidden = false;
    var x = e.clientX + 14, y = e.clientY + 14, w = tip.offsetWidth, h = tip.offsetHeight;
    if (x + w > innerWidth - 8) x = e.clientX - w - 14; if (y + h > innerHeight - 8) y = e.clientY - h - 14;
    tip.style.left = x + 'px'; tip.style.top = y + 'px';
  });
  var tipAttr = function (html) { return ' data-tip="' + esc(html) + '"'; };

  /* ---------------- chart primitives ---------------- */
  function niceMax(v) { if (v <= 0) return 1; var p = Math.pow(10, Math.floor(Math.log10(v))), n = v / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p; }
  /* bar with 4px rounded data end, square at the baseline */
  function vbarPath(x, y, w, h) { var r = Math.min(4, w / 2, h); return 'M' + x + ',' + (y + h) + 'V' + (y + r) + 'Q' + x + ',' + y + ' ' + (x + r) + ',' + y + 'H' + (x + w - r) + 'Q' + (x + w) + ',' + y + ' ' + (x + w) + ',' + (y + r) + 'V' + (y + h) + 'Z'; }
  function hbarPath(x, y, w, h) { var r = Math.min(4, h / 2, w); return 'M' + x + ',' + y + 'H' + (x + w - r) + 'Q' + (x + w) + ',' + y + ' ' + (x + w) + ',' + (y + r) + 'V' + (y + h - r) + 'Q' + (x + w) + ',' + (y + h) + ' ' + (x + w - r) + ',' + (y + h) + 'H' + x + 'Z'; }
  var empty = function (el, msg) { el.innerHTML = '<div class="empty">' + esc(msg || 'No RFQs in this selection.') + '</div>'; };

  function monthChart(el, list) {
    var start = periodStart(), end = day(M.today());
    if (!start) { var ds = list.map(function (r) { return day(rdate(r)); }).filter(Boolean); if (!ds.length) return empty(el); start = new Date(Math.min.apply(null, ds)); start = new Date(Math.max(start, new Date(end.getFullYear(), end.getMonth() - 23, 1))); }
    var buckets = [], d = new Date(start.getFullYear(), start.getMonth(), 1);
    while (d <= end) { buckets.push({ y: d.getFullYear(), m: d.getMonth(), v: 0, n: 0, won: 0 }); d = new Date(d.getFullYear(), d.getMonth() + 1, 1); }
    list.forEach(function (r) { var x = day(rdate(r)); if (!x) return; var b = buckets.find(function (b) { return b.y === x.getFullYear() && b.m === x.getMonth(); }); if (b) { b.v += lotValue(r); b.n++; if (r.status === 'Won') b.won += lotValue(r); } });
    if (!list.length) return empty(el);
    var W = Math.max(600, Math.round(el.clientWidth) || 900), H = 260, L = 56, R = 8, T = 18, B = 26, iw = W - L - R, ih = H - T - B;
    var max = niceMax(Math.max.apply(null, buckets.map(function (b) { return b.v; }))), step = iw / buckets.length, bw = Math.max(4, Math.min(44, step - 2 - step * 0.3));
    var g = '';
    [0, .25, .5, .75, 1].forEach(function (f) { var y = T + ih - f * ih; g += '<line class="' + (f ? 'gridl' : 'base') + '" x1="' + L + '" x2="' + (W - R) + '" y1="' + y + '" y2="' + y + '"/><text x="' + (L - 6) + '" y="' + (y + 4) + '" text-anchor="end">' + compact(max * f) + '</text>'; });
    var imax = buckets.reduce(function (a, b, i) { return b.v > buckets[a].v ? i : a; }, 0), ilast = buckets.length - 1;
    buckets.forEach(function (b, i) {
      var x = L + i * step + (step - bw) / 2, h = b.v / max * ih, y = T + ih - h, lab = MONTHS[b.m] + (b.m === 0 || i === 0 ? ' ' + String(b.y).slice(2) : '');
      var t = '<b>' + MONTHS[b.m] + ' ' + b.y + '</b><br>' + b.n + ' RFQ' + (b.n === 1 ? '' : 's') + ' · Rs ' + inr(b.v) + (b.won ? '<br>Won: Rs ' + inr(b.won) : '');
      g += '<g class="row"' + tipAttr(t) + '><rect class="hit" x="' + (L + i * step) + '" y="' + T + '" width="' + step + '" height="' + ih + '"/>' + (h > 0 ? '<path class="mark" fill="var(--series-1)" d="' + vbarPath(x, y, bw, h) + '"/>' : '') + '</g>';
      if (buckets.length <= 14 || i % Math.ceil(buckets.length / 12) === 0) g += '<text x="' + (x + bw / 2) + '" y="' + (H - 8) + '" text-anchor="middle">' + lab + '</text>';
      if (b.v > 0 && (i === imax || i === ilast)) g += '<text class="val" x="' + (x + bw / 2) + '" y="' + (y - 5) + '" text-anchor="middle">' + compact(b.v) + '</text>';
    });
    el.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Quoted value by month">' + g + '</svg>';
  }
  /* horizontal bars: items {label, value, text, tip} */
  function hbars(el, items, aria) {
    if (!items.length) return empty(el);
    var W = Math.max(440, Math.round(el.clientWidth) || 440), LW = 130, VW = 104, row = 26, bh = 14, H = items.length * row + 4, iw = W - LW - VW;
    var max = Math.max.apply(null, items.map(function (i) { return i.value; })) || 1, g = '';
    items.forEach(function (it, k) {
      var y = k * row + 4, w = Math.max(it.value > 0 ? 2 : 0, it.value / max * iw), lab = it.label.length > 20 ? it.label.slice(0, 19) + '…' : it.label;
      g += '<g class="row"' + tipAttr(it.tip) + '><rect class="hit" x="0" y="' + y + '" width="' + W + '" height="' + row + '"/><text class="lab" x="0" y="' + (y + bh - 2) + '">' + esc(lab) + '</text>' +
        (w > 0 ? '<path class="mark" fill="' + (it.color || 'var(--series-1)') + '" d="' + hbarPath(LW, y, w, bh) + '"/>' : '') +
        '<text class="val" x="' + (LW + w + 6) + '" y="' + (y + bh - 2) + '">' + esc(it.text) + '</text></g>';
    });
    g += '<line class="base" x1="' + LW + '" x2="' + LW + '" y1="0" y2="' + H + '"/>';
    el.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(aria) + '">' + g + '</svg>';
  }
  function mixChart(el, list) {
    var parts = [['Raw material', 'rm', 'var(--series-1)'], ['Bought-out', 'bop', 'var(--series-2)'], ['Conversion', 'conv', 'var(--series-3)'], ['Mark-ups', 'markup', 'var(--series-4)']];
    var tot = {}, sum = 0;
    parts.forEach(function (p) { tot[p[1]] = list.reduce(function (a, r) { return a + (Number(r[p[1]]) || 0) * (Number(r.lot) || 1); }, 0); sum += tot[p[1]]; });
    if (!sum) return empty(el, 'Cost break-up appears after RFQs are saved from the RFQ screen.');
    var W = Math.max(440, Math.round(el.clientWidth) || 440), H = 34, x = 0, g = '', gap = 2, segs = parts.filter(function (p) { return tot[p[1]] > 0; });
    var avail = W - gap * (segs.length - 1);
    segs.forEach(function (p, i) {
      var w = tot[p[1]] / sum * avail, first = i === 0, last = i === segs.length - 1, r = 4;
      var d = 'M' + (x + (first ? r : 0)) + ',0H' + (x + w - (last ? r : 0)) + (last ? 'Q' + (x + w) + ',0 ' + (x + w) + ',' + r + 'V' + (H - r) + 'Q' + (x + w) + ',' + H + ' ' + (x + w - r) + ',' + H : 'V' + H) + 'H' + (x + (first ? r : 0)) + (first ? 'Q' + x + ',' + H + ' ' + x + ',' + (H - r) + 'V' + r + 'Q' + x + ',0 ' + (x + r) + ',0' : 'V0') + 'Z';
      g += '<path fill="' + p[2] + '" d="' + d + '"' + tipAttr('<b>' + p[0] + '</b><br>Rs ' + inr(tot[p[1]]) + ' · ' + (tot[p[1]] / sum * 100).toFixed(1) + '%') + '/>';
      x += w + gap;
    });
    el.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Price break-up">' + g + '</svg>' +
      '<div class="legend-row">' + parts.map(function (p) { return '<span><i style="background:' + p[2] + '"></i>' + p[0] + ' <b style="color:var(--ink)">' + (tot[p[1]] / sum * 100).toFixed(0) + '%</b> · ' + compact(tot[p[1]]) + '</span>'; }).join('') + '</div>';
  }

  /* ---------------- KPIs ---------------- */
  function kpis(list) {
    var today = M.today(), val = list.reduce(function (a, r) { return a + lotValue(r); }, 0);
    var open = list.filter(function (r) { return OPEN.indexOf(r.status) >= 0; }), openVal = open.reduce(function (a, r) { return a + lotValue(r); }, 0);
    var won = list.filter(function (r) { return r.status === 'Won'; }), closed = list.filter(function (r) { return /^(Won|Lost|Regretted)$/.test(r.status); });
    var wonVal = won.reduce(function (a, r) { return a + lotValue(r); }, 0);
    var tat = list.map(function (r) { return days(r.date, r.quotedDate); }).filter(function (x) { return x != null && x >= 0; });
    var late = list.filter(function (r) { return NOT_SENT.indexOf(r.status) >= 0 && r.dueDate && days(today, r.dueDate) < 0; }).length;
    var soon = list.filter(function (r) { return NOT_SENT.indexOf(r.status) >= 0 && r.dueDate && days(today, r.dueDate) >= 0 && days(today, r.dueDate) <= 7; }).length;
    var wt = list.reduce(function (a, r) { return a + (Number(r.weight) || 0) * (Number(r.lot) || 1); }, 0);
    var k = function (label, v, sub, hero) { return '<div class="kpi' + (hero ? ' hero' : '') + '"><div class="k">' + label + '</div><div class="v">' + v + '</div><div class="s">' + sub + '</div></div>'; };
    $('#dashKpis').innerHTML =
      k('Quoted value', 'Rs ' + compact(val), list.length + ' RFQ' + (list.length === 1 ? '' : 's') + ' in period', true) +
      k('Open pipeline', 'Rs ' + compact(openVal), open.length + ' open RFQ' + (open.length === 1 ? '' : 's')) +
      k('Win rate', closed.length ? Math.round(won.length / closed.length * 100) + '%' : '—', closed.length ? won.length + ' of ' + closed.length + ' closed · Rs ' + compact(wonVal) : 'no closed RFQs yet') +
      k('Turnaround', tat.length ? (tat.reduce(function (a, b) { return a + b; }, 0) / tat.length).toFixed(1) + ' d' : '—', 'RFQ date to first quote') +
      k('Overdue', String(late), soon + ' due within 7 days') +
      k('Awaiting approval', String(list.filter(function (r) { return r.status === 'Pending approval'; }).length), 'Rs ' + compact(list.filter(function (r) { return r.status === 'Pending approval'; }).reduce(function (a, r) { return a + lotValue(r); }, 0)) + ' · avg ' + (wt ? inr(val / wt, 0) : '—') + ' Rs/kg');
  }

  /* ---------------- attention list ---------------- */
  function actions(list) {
    var today = M.today();
    var rows = list.filter(function (r) { return OPEN.indexOf(r.status) >= 0; }).map(function (r) {
      var dd = r.dueDate ? days(today, r.dueDate) : null, why = [];
      if (NOT_SENT.indexOf(r.status) >= 0 && dd != null && dd < 0) why.push('<span class="due-late">' + (-dd) + ' day' + (dd === -1 ? '' : 's') + ' overdue</span>');
      else if (NOT_SENT.indexOf(r.status) >= 0 && dd != null && dd <= 7) why.push('<span class="due-soon">due ' + (dd === 0 ? 'today' : 'in ' + dd + ' day' + (dd === 1 ? '' : 's')) + '</span>');
      if (r.missing) why.push(r.missing + ' unpriced line' + (r.missing === 1 ? '' : 's'));
      return { r: r, dd: dd == null ? 999 : dd, why: why };
    }).filter(function (x) { return x.why.length; }).sort(function (a, b) { return a.dd - b.dd; }).slice(0, 8);
    $('#dashActions').innerHTML = rows.length ? rows.map(function (x) { return '<div class="bulk-row"><span><b>' + esc(x.r.rfqNo) + '</b> · ' + esc(x.r.customer) + ' · <span class="st ' + stClass(x.r.status) + '">' + esc(x.r.status) + '</span><small>' + x.why.join(' · ') + (x.r.owner ? ' · ' + esc(x.r.owner) : '') + '</small></span><button class="btn ghost sm" data-open="' + x.r.id + '" type="button">Open</button></div>'; }).join('') : '<div class="empty">Nothing overdue or due this week.</div>';
  }

  /* ---------------- workflow strip ---------------- */
  var FLOW = [['Enquiry', ['Received', 'In costing']], ['Costed', ['Quoted', 'Rejected']], ['Pending approval', ['Pending approval']], ['Approved', ['Approved']], ['With customer', ['Submitted', 'Negotiation']], ['Won', ['Won']], ['Lost / regretted', ['Lost', 'Regretted']]];
  function flow(list) {
    $('#dashFlow').innerHTML = FLOW.map(function (f, i) {
      var l = list.filter(function (r) { return f[1].indexOf(r.status) >= 0; }), v = l.reduce(function (a, r) { return a + lotValue(r); }, 0);
      return '<button type="button" class="step' + (f[0] === 'Pending approval' && l.length ? ' hot' : '') + (F.flowIdx === i ? ' on' : '') + '" aria-pressed="' + (F.flowIdx === i) + '" data-flow="' + i + '"' + tipAttr('<b>' + f[0] + '</b><br>' + f[1].join(', ') + '<br>' + l.length + ' RFQ' + (l.length === 1 ? '' : 's') + ' · Rs ' + inr(v)) + '><span class="k">' + f[0] + '</span><span class="v">' + l.length + '</span><span class="s">Rs ' + compact(v) + '</span></button>';
    }).join('');
  }
  /* ---------------- approvals card ---------------- */
  function approvals() {
    var card = $('#dashApprovalsCard'), u = M.me();
    if (!u) { card.hidden = true; return; }
    card.hidden = false;
    var all = M.data().rfqs, pending = all.filter(function (r) { return r.approval && r.approval.state === 'pending'; }).sort(function (a, b) { return String(a.approval.requestedAt).localeCompare(String(b.approval.requestedAt)); });
    var mine = all.filter(function (r) { return r.approval && String(r.approval.requestedBy || '').toLowerCase() === String(u.username).toLowerCase() && (r.approval.state !== 'none'); }).sort(function (a, b) { return String((b.approval.decidedAt || b.approval.requestedAt)).localeCompare(String(a.approval.decidedAt || a.approval.requestedAt)); }).slice(0, 6);
    var row = function (r, buttons) {
      var ap = r.approval, age = ap.requestedAt ? Math.max(0, Math.round((Date.now() - new Date(ap.requestedAt)) / 36e5)) : null;
      var stateTxt = ap.state === 'pending' ? 'waiting ' + (age >= 24 ? Math.round(age / 24) + ' d' : age + ' h') : ap.state === 'approved' ? 'approved by ' + (ap.decidedName || ap.decidedBy) : ap.state === 'rejected' ? 'rejected by ' + (ap.decidedName || ap.decidedBy) + (ap.decisionComment ? ': “' + ap.decisionComment + '”' : '') : ap.state;
      return '<div class="bulk-row"><span><b>' + esc(r.rfqNo) + '</b> · ' + esc(r.customer) + ' · <b>Rs ' + inr(ap.amount || lotValue(r)) + '</b> <span class="st ' + stClass(r.status) + '">' + esc(r.status) + '</span><small>' + esc(stateTxt) + ' · requested by ' + esc(ap.requestedName || ap.requestedBy || '') + (ap.note ? ' · “' + esc(ap.note) + '”' : '') + '</small></span><span class="nowrap">' + buttons + '<button class="btn ghost sm" data-open="' + r.id + '" type="button">Open</button></span></div>';
    };
    var html = '';
    if (u.role === 'admin' || u.role === 'approver') {
      $('#dashApprovalsSub').textContent = pending.length ? pending.length + ' quotation' + (pending.length === 1 ? '' : 's') + ' waiting for a decision' + (u.role === 'approver' && u.limit != null ? ' · your limit Rs ' + inr(u.limit) : '') : 'Nothing is waiting for approval';
      html += pending.map(function (r) { var cd = RFQ_UI.canDecide(r); return row(r, (cd.ok ? '<button class="btn sm" data-apr="approve" data-id="' + r.id + '" type="button">Approve</button> ' : '<span class="note">' + esc(cd.why || '') + '</span> ') + (cd.ok || cd.reject ? '<button class="btn ghost sm" data-apr="reject" data-id="' + r.id + '" type="button">Reject</button> ' : '')); }).join('');
    } else {
      $('#dashApprovalsSub').textContent = 'Your quotations sent for approval';
    }
    if (mine.length && u.role !== 'admin') html += '<h3 class="sub-h">My requests</h3>' + mine.map(function (r) { return row(r, ''); }).join('');
    $('#dashApprovals').innerHTML = html || '<div class="empty">' + (u.role === 'estimator' ? 'Send a saved RFQ for approval from the RFQ screen.' : 'Nothing is waiting for approval.') + '</div>';
  }

  /* ---------------- register ---------------- */
  var COLS = [['rfqNo', 'RFQ no'], ['customer', 'Customer'], ['date', 'RFQ date'], ['dueDate', 'Due'], ['owner', 'Estimator'], ['mainDrg', 'Main drawing'], ['lines', 'Lines', 1], ['weight', 'Wt / set kg', 1], ['price', 'Price / set', 1], ['lot', 'Lot', 1], ['lotValue', 'Lot value', 1], ['tat', 'TAT d', 1], ['status', 'Status'], ['who', 'Last change']];
  function register(list) {
    var today = M.today();
    var val = function (r, k) { return k === 'who' ? who(r) : k === 'lotValue' ? lotValue(r) : k === 'tat' ? days(r.date, r.quotedDate) : k === 'date' ? rdate(r) : k === 'price' ? (r.price != null ? r.price : r.total) : r[k]; };
    var rows = list.slice().sort(function (a, b) { var x = val(a, F.sort), y = val(b, F.sort); if (x == null) x = ''; if (y == null) y = ''; return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * F.dir; });
    $('#dashCount').textContent = rows.length + ' of ' + M.data().rfqs.length + ' RFQs · total lot value Rs ' + inr(rows.reduce(function (a, r) { return a + lotValue(r); }, 0));
    if (!M.data().rfqs.length) { $('#dashTable').innerHTML = '<div class="empty">No RFQs yet. Build one on the <b>RFQ · Main &amp; sub drawings</b> screen and press <b>Save RFQ to register</b>.</div>'; return; }
    $('#dashTable').innerHTML = '<table><thead><tr>' + COLS.map(function (c) { return '<th' + (c[2] ? ' class="n"' : '') + '><button class="sortb" data-sort="' + c[0] + '" type="button" aria-label="Sort by ' + c[1] + '">' + c[1] + (F.sort === c[0] ? (F.dir > 0 ? ' ▲' : ' ▼') : '') + '</button></th>'; }).join('') + '<th></th></tr></thead><tbody>' + rows.map(function (r) {
      var dd = r.dueDate ? days(today, r.dueDate) : null, due = r.dueDate ? '<span class="' + (NOT_SENT.indexOf(r.status) >= 0 && dd < 0 ? 'due-late' : NOT_SENT.indexOf(r.status) >= 0 && dd <= 7 ? 'due-soon' : '') + '">' + esc(r.dueDate) + '</span>' : '—';
      return '<tr><td><b>' + esc(r.rfqNo) + '</b>' + (r.quoteAmend && r.quoteAmend !== 'R00' ? ' <span class="chip" title="Quotation amendment">' + esc(r.quoteAmend) + '</span>' : '') + '</td><td>' + esc(r.customer) + '</td><td>' + esc(rdate(r)) + '</td><td>' + due + '</td><td>' + esc(r.owner || '—') + '</td><td>' + esc(r.mainDrg || '—') + (r.title ? '<small style="display:block;color:var(--muted)">' + esc(r.title) + '</small>' : '') + '</td>' +
        '<td class="n">' + esc(r.lines) + (r.missing ? ' <span class="due-soon" title="unpriced lines">(' + r.missing + ')</span>' : '') + '</td><td class="n">' + inr(r.weight, 1) + '</td><td class="n">' + inr(r.price != null ? r.price : r.total) + '</td><td class="n">' + esc(r.lot || 1) + '</td><td class="n">' + inr(lotValue(r)) + '</td><td class="n">' + (days(r.date, r.quotedDate) == null ? '—' : days(r.date, r.quotedDate)) + '</td>' +
        '<td><select data-status="' + r.id + '" aria-label="Status of ' + esc(r.rfqNo) + '"' + (M.me() && M.me().role === 'viewer' ? ' disabled' : '') + '>' + M.STATUSES.map(function (s) { var lock = M.me() && s !== r.status && (M.APPROVAL_ONLY.indexOf(s) >= 0 || (M.NEEDS_APPROVAL.indexOf(s) >= 0 && !(r.approval && r.approval.state === 'approved'))); return '<option' + (s === r.status ? ' selected' : '') + (lock ? ' disabled' : '') + '>' + s + '</option>'; }).join('') + '</select>' + (r.approval && r.approval.state && r.approval.state !== 'none' ? '<small class="apr ' + r.approval.state + '">' + esc(r.approval.state === 'pending' ? 'awaiting approval' : r.approval.state + ' · ' + (r.approval.decidedName || r.approval.decidedBy || '')) + '</small>' : '') + '</td>' +
        '<td>' + esc(who(r)) + (r.updatedAt ? '<small style="display:block;color:var(--muted)">' + esc(String(r.updatedAt).slice(0, 16).replace('T', ' ')) + '</small>' : '') + '</td>' +
        '<td><button class="btn ghost sm" data-open="' + r.id + '" type="button">Open</button> <button class="x" data-rdel="' + r.id + '" aria-label="Delete RFQ" title="Delete from register">×</button></td></tr>';
    }).join('') + '</tbody></table>';
  }

  /* ---------------- render ---------------- */
  function render() {
    if (window.RFQ_TRACKER && RFQ_TRACKER.overview) { try { RFQ_TRACKER.overview(); } catch (e) { if (window.console) console.error(e); } }
    fillFilters();
    var list = filtered();
    var st = M.status(); $('#dashAsOf').textContent = 'As of ' + M.today() + ' · ' + (st.shared ? 'shared register on the server' : 'RFQs saved in this browser');
    flow(filtered(true));
    kpis(list);
    approvals();
    monthChart($('#chMonth'), list);
    var byStatus = M.STATUSES.map(function (s) { var l = list.filter(function (r) { return r.status === s; }); return { s: s, n: l.length, v: l.reduce(function (a, r) { return a + lotValue(r); }, 0) }; }).filter(function (x) { return x.n; });
    hbars($('#chStatus'), byStatus.map(function (x) { return { label: x.s, value: x.n, text: x.n + ' · Rs ' + compact(x.v), tip: '<b>' + x.s + '</b><br>' + x.n + ' RFQ' + (x.n === 1 ? '' : 's') + ' · Rs ' + inr(x.v) }; }), 'RFQs by status');
    var cust = {}; list.forEach(function (r) { var c = cust[r.customer] = cust[r.customer] || { v: 0, n: 0, won: 0 }; c.v += lotValue(r); c.n++; if (r.status === 'Won') c.won++; });
    var ci = Object.keys(cust).map(function (k) { return { k: k, v: cust[k].v, n: cust[k].n, won: cust[k].won }; }).sort(function (a, b) { return b.v - a.v; });
    if (ci.length > 8) { var rest = ci.slice(7); ci = ci.slice(0, 7).concat([{ k: 'Other (' + rest.length + ')', v: rest.reduce(function (a, x) { return a + x.v; }, 0), n: rest.reduce(function (a, x) { return a + x.n; }, 0), won: rest.reduce(function (a, x) { return a + x.won; }, 0) }]); }
    hbars($('#chCustomer'), ci.map(function (x) { return { label: x.k, value: x.v, text: 'Rs ' + compact(x.v), tip: '<b>' + esc(x.k) + '</b><br>' + x.n + ' RFQ' + (x.n === 1 ? '' : 's') + ' · Rs ' + inr(x.v) + (x.won ? '<br>' + x.won + ' won' : '') }; }), 'Quoted value by customer');
    mixChart($('#chMix'), list);
    var gr = {}; list.forEach(function (r) { Object.keys(r.grades || {}).forEach(function (g) { gr[g] = (gr[g] || 0) + r.grades[g] * (Number(r.lot) || 1); }); });
    var gi = Object.keys(gr).map(function (k) { return { k: k, v: gr[k] }; }).sort(function (a, b) { return b.v - a.v; });
    if (gi.length > 8) { var gre = gi.slice(7); gi = gi.slice(0, 7).concat([{ k: 'Other (' + gre.length + ')', v: gre.reduce(function (a, x) { return a + x.v; }, 0) }]); }
    hbars($('#chGrade'), gi.map(function (x) { return { label: x.k, value: x.v, text: inr(x.v, 0) + ' kg', tip: '<b>' + esc(x.k) + '</b><br>' + inr(x.v, 1) + ' kg' }; }), 'Material grades by weight');
    actions(list);
    register(list);
  }

  /* ---------------- events ---------------- */
  $$('#dashPeriod button').forEach(function (b) { b.onclick = function () { F.period = b.dataset.p; $$('#dashPeriod button').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); }); render(); }; });
  ['#dashCustomer', '#dashOwner'].forEach(function (s) { $(s).onchange = render; });
  $('#dashStatus').onchange = function () { F.flow = null; F.flowIdx = null; render(); };
  $('#dashSearch').oninput = render;
  $('#rfqDashboard').addEventListener('click', function (e) {
    var t = e.target.closest('button'); if (!t) return;
    if (t.dataset.apr) { var rr = M.data().rfqs.find(function (x) { return x.id === t.dataset.id; }); if (rr) RFQ_UI.act(rr, t.dataset.apr).then(render); return; }
    if (t.dataset.flow != null && FLOW[+t.dataset.flow]) { var f = FLOW[+t.dataset.flow]; F.flow = F.flowIdx === +t.dataset.flow ? null : f[1]; F.flowIdx = F.flow ? +t.dataset.flow : null; $('#dashStatus').value = ''; render(); return; }
    if (t.dataset.sort) { if (F.sort === t.dataset.sort) F.dir = -F.dir; else { F.sort = t.dataset.sort; F.dir = -1; } render(); }
    else if (t.dataset.open) { var r = M.data().rfqs.find(function (x) { return x.id === t.dataset.open; }); if (r) RFQ_APP.restore(r); }
    else if (t.dataset.rdel) { var i = M.data().rfqs.findIndex(function (x) { return x.id === t.dataset.rdel; }); if (i >= 0 && confirm('Remove ' + M.data().rfqs[i].rfqNo + ' from the register? Material and price history are kept.')) { M.data().rfqs.splice(i, 1); M.save(); render(); } }
  });
  $('#rfqDashboard').addEventListener('change', function (e) { var id = e.target.dataset && e.target.dataset.status; if (id) { M.setStatus(id, e.target.value); render(); } });
  $('#dashNew').onclick = function () { RFQ_APP.reset(); };
  $('#dashExport').onclick = async function () {
    var wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('RFQ Register', { views: [{ state: 'frozen', ySplit: 1 }] });
    var head = ['RFQ no', 'Customer', 'RFQ date', 'Due date', 'Estimator', 'Main drawing', 'Title', 'Lines', 'Unpriced lines', 'Weight / set kg', 'Raw material / set', 'Bought-out / set', 'Conversion / set', 'Mark-ups / set', 'Price / set', 'Lot', 'Lot value', 'Status', 'Quoted date', 'Submitted date', 'Closed date', 'Turnaround days', 'Last changed by', 'Last changed at'];
    ws.addRow(head); ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }; ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF20262A' } };
    filtered().forEach(function (r, i) { var x = i + 2; ws.addRow([r.rfqNo, r.customer, rdate(r), r.dueDate || '', r.owner || '', r.mainDrg || '', r.title || '', r.lines, r.missing || 0, r.weight, r.rm, r.bop, r.conv, r.markup, r.price != null ? r.price : r.total, r.lot || 1, null, r.status, r.quotedDate || '', r.submittedDate || '', r.closedDate || '', days(r.date, r.quotedDate), who(r), r.updatedAt || '']); ws.getCell(x, 17).value = { formula: 'O' + x + '*P' + x, result: lotValue(r) }; [10, 11, 12, 13, 14, 15, 17].forEach(function (c) { ws.getCell(x, c).numFmt = '#,##0'; }); });
    ws.columns.forEach(function (c, i) { c.width = [16, 24, 11, 11, 14, 18, 26][i] || 13; });
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })); a.download = 'RFQ register ' + M.today() + '.xlsx'; document.body.appendChild(a); a.click(); a.remove();
  };
  document.addEventListener('rfq-saved', function () { if (!$('#rfqDashboard').hidden) render(); });

  var rzT = null, rzW = window.innerWidth;
  window.addEventListener('resize', function () { if (Math.abs(window.innerWidth - rzW) < 40) return; clearTimeout(rzT); rzT = setTimeout(function () { rzW = window.innerWidth; try { render(); } catch (e) { /* panel not ready */ } }, 250); });
  window.RFQ_DASH = { render: render };
  if (!$('#rfqDashboard').hidden) render();
})();
