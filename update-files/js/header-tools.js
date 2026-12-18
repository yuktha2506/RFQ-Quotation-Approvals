/* Header tools like the Approval Portal: one search box for the whole site and the font / size picker.
   - Search: RFQ / quotation no., customer, drawing, enquiry no., IIS no., supplier, heat no., BOM document no.,
     SAP item (last purchase price), machining set / part. Results follow the chosen unit (the server sends only that
     unit's records). A result opens its screen with the screen's own search filled in.
   - Font: family and size for this browser (kept in localStorage); "Theme" keeps the Modern / Classic font. */
(function () {
  'use strict';
  var KEY = 'rfq.font.v1';
  var FONTS = [['', 'Theme'], ['"Aptos Narrow", "Arial Narrow", "Segoe UI", sans-serif', 'Aptos Narrow'], ['Aptos, "Segoe UI", sans-serif', 'Aptos'],
    ['"Segoe UI", system-ui, sans-serif', 'Segoe UI'], ['Calibri, "Segoe UI", sans-serif', 'Calibri'], ['Arial, Helvetica, sans-serif', 'Arial'],
    ['Tahoma, "Segoe UI", sans-serif', 'Tahoma'], ['Verdana, "Segoe UI", sans-serif', 'Verdana']];
  var SIZES = [11, 12, 13, 14, 15, 16];   // 14 = the normal size of the site
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var MS = function () { return typeof RFQ_MASTERS !== 'undefined' ? RFQ_MASTERS : null; };
  var ICON = {
    search: '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="m13 13 4.5 4.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
    font: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 4.5h12M10 4.5V16M7.5 16h5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>'
  };

  /* ---------------- font ---------------- */
  function loadFont() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } }
  function applyFont(f) {
    var root = document.documentElement;
    if (f.family) root.style.setProperty('--sans', f.family); else root.style.removeProperty('--sans');
    var z = f.size && f.size !== 14 ? f.size / 14 : '';
    root.style.zoom = z ? String(Math.round(z * 1000) / 1000) : '';
  }
  applyFont(loadFont());          // as early as possible

  /* ---------------- search ---------------- */
  var sets = { at: 0, list: [] };
  async function machiningSets() {
    if (Date.now() - sets.at < 60000) return sets.list;
    try { var r = await fetch('api/machining?op=list', { credentials: 'same-origin', cache: 'no-store' }); if (r.ok) sets = { at: Date.now(), list: (await r.json()).sets || [] }; } catch (e) { /* not available */ }
    return sets.list;
  }
  function has(q, parts) { return parts.join(' ').toLowerCase().indexOf(q) >= 0; }
  async function find(q) {
    q = q.trim().toLowerCase(); if (q.length < 2) return [];
    var d = MS() ? MS().data() : {}, out = [];
    var add = function (group, list, max) { list.slice(0, max).forEach(function (x) { x.group = group; out.push(x); }); return list.length; };
    var counts = {};
    counts.rfq = add('RFQs / quotations', (d.rfqs || []).filter(function (r) { return has(q, [r.rfqNo, r.customer, r.mainDrg, r.title, r.owner, r.status]); }).map(function (r) {
      return { title: r.rfqNo || '(no number)', sub: [r.customer, r.mainDrg, r.status].filter(Boolean).join(' · '), tab: 'rfqDashboard', field: '#dashSearch', value: r.rfqNo || q };
    }), 6);
    counts.trk = add('RFQ tracker', (d.tracker || []).filter(function (r) { return has(q, [r.enqNo, r.customer, r.project, r.parts, r.assigned, r.remarks, r.branch]); }).map(function (r) {
      return { title: r.enqNo || '(no enquiry no.)', sub: [r.customer, r.project, r.branch, r.fy, r.status].filter(Boolean).join(' · '), tab: 'trackerPanel', field: '#trkSearch', value: r.enqNo || q };
    }), 6);
    counts.iis = add('Incoming inspection', (d.iis || []).filter(function (r) { return has(q, [r.iisNo, r.supplier, r.desc, r.heatNo, r.grpoNo, r.poNo, r.rfqNo, r.itemCode]); }).map(function (r) {
      return { title: r.iisNo || 'IIS', sub: [r.supplier, r.desc, r.decision].filter(Boolean).join(' · '), tab: 'iisPanel', field: '#iisSearch', value: r.iisNo || q };
    }), 5);
    counts.bom = add('BOM documents', (d.bomdocs || []).filter(function (r) { return has(q, [r.docNo, r.rfqNo, r.quoteNo, r.customer, r.drgNo]); }).map(function (r) {
      return { title: r.docNo, sub: [r.customer, r.rfqNo, r.drgNo].filter(Boolean).join(' · '), href: r.local ? '' : 'api/bomdoc?id=' + encodeURIComponent(r.id), tab: r.local ? 'rfqWorkflow' : '' };
    }), 4);
    counts.lpp = add('SAP items · last purchase price', (d.lpp || []).filter(function (r) { return has(q, [r.item, r.desc, r.vendor, r.doc]); }).map(function (r) {
      return { title: r.item || r.desc, sub: [r.desc, r.vendor, r.price != null ? 'Rs ' + Number(r.price).toLocaleString('en-IN') : ''].filter(Boolean).join(' · '), tab: 'mastersPanel', field: '#lppSearch', value: r.item || q };
    }), 5);
    counts.mc = add('Machining parts', (await machiningSets()).filter(function (x) { return has(q, [x.text, x.name, x.customer, x.rfqNo]); }).map(function (x) {
      return { title: x.name, sub: [x.customer, x.rfqNo, x.models + ' models · ' + x.drawings + ' drawings'].filter(Boolean).join(' · '), tab: 'machiningPanel', field: '#mcSearch', value: q, set: x.id };
    }), 5);
    out.counts = counts;
    return out;
  }
  function go(r) {
    if (r.href) { location.href = r.href; return; }
    var t = document.querySelector('.tab[data-tab="' + r.tab + '"]'); if (t) t.click();
    setTimeout(function () {
      var el = r.field && $(r.field);
      if (el) { el.value = r.value; el.dispatchEvent(new Event('input', { bubbles: true })); }
      if (r.set) { var b = document.querySelector('#mcSets [data-set="' + r.set + '"]'); if (b) b.click(); }
      var panel = document.getElementById(r.tab); if (panel) panel.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }, 350);
  }

  function init() {
    var bar = $('.hdr-quick'); if (!bar || $('#gSearch')) return;
    var f = loadFont();
    var wrap = document.createElement('div'); wrap.className = 'hq-tools';
    wrap.innerHTML =
      '<div class="hq-search">' + ICON.search + '<input id="gSearch" type="search" autocomplete="off" placeholder="Search RFQ no., enquiry, drawing, IIS, SAP item…" aria-label="Search the whole site">' +
        '<div class="hq-results" id="gResults" hidden></div></div>' +
      '<label class="hq-font" title="Font and size (this browser)">' + ICON.font +
        '<select id="gFont" aria-label="Font">' + FONTS.map(function (x) { return '<option value="' + esc(x[0]) + '"' + (x[0] === (f.family || '') ? ' selected' : '') + '>' + esc(x[1]) + '</option>'; }).join('') + '</select>' +
        '<select id="gSize" aria-label="Font size">' + SIZES.map(function (s) { return '<option' + (s === (f.size || 14) ? ' selected' : '') + '>' + s + '</option>'; }).join('') + '</select></label>';
    bar.appendChild(wrap);

    var save = function () { var nf = { family: $('#gFont').value, size: Number($('#gSize').value) || 14 }; try { localStorage.setItem(KEY, JSON.stringify(nf)); } catch (e) { /* ignore */ } applyFont(nf); };
    $('#gFont').addEventListener('change', save); $('#gSize').addEventListener('change', save);

    var input = $('#gSearch'), box = $('#gResults'), timer = null, items = [], cur = -1;
    function paint(list, q) {
      items = list; cur = -1;
      if (!q || q.trim().length < 2) { box.hidden = true; return; }
      var last = '', html = '';
      list.forEach(function (r, i) {
        if (r.group !== last) { html += '<div class="hq-group">' + esc(r.group) + '</div>'; last = r.group; }
        html += '<button type="button" class="hq-item" data-i="' + i + '"><b>' + esc(r.title) + '</b><small>' + esc(r.sub || '') + '</small></button>';
      });
      var unit = window.RFQ_UNIT && RFQ_UNIT.current() ? ' in ' + RFQ_UNIT.label(RFQ_UNIT.current()) : '';
      box.innerHTML = html || '<div class="hq-none">Nothing found for "' + esc(q.trim()) + '"' + esc(unit) + '.</div>';
      box.hidden = false;
    }
    input.addEventListener('input', function () {
      clearTimeout(timer); var q = input.value;
      timer = setTimeout(async function () { var r = await find(q); if (input.value === q) paint(r, q); }, 180);
    });
    input.addEventListener('keydown', function (e) {
      if (box.hidden) return;
      var btns = box.querySelectorAll('.hq-item');
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); if (!btns.length) return;
        cur = (cur + (e.key === 'ArrowDown' ? 1 : -1) + btns.length) % btns.length;
        btns.forEach(function (b, i) { b.classList.toggle('on', i === cur); }); btns[cur].scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter') { e.preventDefault(); var r = items[cur >= 0 ? cur : 0]; if (r) { box.hidden = true; go(r); } }
      else if (e.key === 'Escape') { box.hidden = true; }
    });
    input.addEventListener('focus', function () { if (input.value.trim().length >= 2) input.dispatchEvent(new Event('input')); });
    box.addEventListener('mousedown', function (e) { var b = e.target.closest('.hq-item'); if (!b) return; e.preventDefault(); box.hidden = true; go(items[Number(b.dataset.i)]); });
    document.addEventListener('mousedown', function (e) { if (!e.target.closest('.hq-search')) box.hidden = true; });
    document.addEventListener('keydown', function (e) {
      if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test((document.activeElement || {}).tagName || '')) { e.preventDefault(); input.focus(); }
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
