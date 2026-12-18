/* Left menu with branches (like the Approval Portal on :3002). It only drives the existing tab buttons: every screen,
   tab and feature stays as it was. Order: 1 RFQ dashboard, 2 RFQ tracker, 3 RFQ main & sub drawings, 3-1 Masters &
   price list, 4 Nesting, 5 Machining parts, 6 Incoming inspection (IIS), then Users (administrators). */
(function () {
  'use strict';
  var KEY = 'rfq.sidebar.v1';
  var BRANCHES = [
    { id: 'rfq', name: 'RFQ & Costing', color: 'blue', items: [['1', 'rfqDashboard'], ['2', 'trackerPanel']] },
    { id: 'eng', name: 'Engineering', color: 'amber', items: [['3', 'rfqWorkflow'], ['3-1', 'mastersPanel'], ['4', 'nestingPanel'], ['5', 'machiningPanel']] },
    { id: 'qa', name: 'Quality Process', color: 'green', items: [['6', 'iisPanel']] },
    { id: 'adm', name: 'Administration', color: 'pink', items: [['', 'usersPanel']] }
  ];
  var ORDER = ['rfqDashboard', 'trackerPanel', 'rfqWorkflow', 'mastersPanel', 'nestingPanel', 'machiningPanel', 'iisPanel', 'usersPanel'];
  var ICON = {
    home: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 9.5 10 3.5l7 6V17h-4.5v-4.5h-5V17H3z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
    layers: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m10 3 7 3.8-7 3.8-7-3.8z M3 10.4l7 3.8 7-3.8 M3 13.8l7 3.8 7-3.8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>',
    chev: '<svg class="chev" viewBox="0 0 12 12" aria-hidden="true"><path d="m4.5 2.5 3.5 3.5-3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
    menu: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5.5h14M3 10h14M3 14.5h14" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>'
  };
  var esc = function (v) { return String(v).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  function load() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } }
  function save(st) { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) { /* private mode */ } }

  function init() {
    var nav = document.querySelector('nav.tabs'); if (!nav || document.getElementById('sideNav')) return;
    var tab = function (id) { return nav.querySelector('.tab[data-tab="' + id + '"]'); };
    // the tab bar in the same order (it is shown when the left menu is hidden)
    ORDER.forEach(function (id) { var b = tab(id); if (b) nav.appendChild(b); });
    nav.querySelectorAll('.tab').forEach(function (b) { if (ORDER.indexOf(b.dataset.tab) < 0) nav.appendChild(b); });

    var st = load(); st.open = st.open || { rfq: true, eng: true };
    var side = document.createElement('aside');
    side.id = 'sideNav'; side.className = 'side'; side.setAttribute('aria-label', 'Menu');
    side.innerHTML =
      '<div class="side-brand"><img src="css/logo.png" alt="" width="34" height="34"><span><b>Micro Tech CNC Group</b><small>RFQ &amp; Quotation</small></span></div>' +
      '<nav class="side-list">' +
      '<button type="button" class="side-item side-home" data-home="1">' + ICON.home + '<span>Home · All menus</span></button>' +
      BRANCHES.map(function (g) {
        return '<div class="side-group c-' + g.color + '" data-g="' + g.id + '"><button type="button" class="side-head" aria-expanded="false">' + ICON.layers +
          '<span>' + esc(g.name) + '</span>' + ICON.chev + '</button><div class="side-sub">' +
          g.items.map(function (it) {
            var b = tab(it[1]); if (!b) return '';
            return '<button type="button" class="side-item" data-go="' + it[1] + '">' + (it[0] ? '<i class="num">' + it[0] + '</i>' : '<i class="num dot"></i>') +
              '<span>' + esc(b.textContent.trim()) + '</span></button>';
          }).join('') + '</div></div>';
      }).join('') + '</nav>' +
      '<button type="button" class="side-hide" title="Hide the menu (the tabs come back)">« Hide menu</button>';
    document.body.insertBefore(side, document.body.firstChild);
    var scrim = document.createElement('div'); scrim.className = 'side-scrim'; document.body.appendChild(scrim);
    // menu button in the header
    var brand = document.querySelector('header .brand');
    var tog = document.createElement('button');
    tog.type = 'button'; tog.className = 'side-toggle'; tog.title = 'Show / hide the menu'; tog.setAttribute('aria-label', 'Menu'); tog.innerHTML = ICON.menu;
    if (brand) brand.insertBefore(tog, brand.firstChild);

    var root = document.documentElement, narrow = window.matchMedia('(max-width: 900px)');
    function applyHidden() {
      root.classList.toggle('side-on', !narrow.matches && !st.hidden);
      root.classList.toggle('side-off', narrow.matches || !!st.hidden);
    }
    function setOpen(id, on) {
      var g = side.querySelector('.side-group[data-g="' + id + '"]'); if (!g) return;
      g.classList.toggle('open', on); g.querySelector('.side-head').setAttribute('aria-expanded', on ? 'true' : 'false');
      st.open[id] = on; save(st);
    }
    function sync() {
      var sel = nav.querySelector('.tab[aria-selected="true"]'), cur = sel && sel.dataset.tab;
      side.querySelectorAll('[data-go]').forEach(function (b) {
        var t = tab(b.dataset.go);
        b.hidden = !t || t.hidden;
        b.classList.toggle('on', b.dataset.go === cur);
        if (b.dataset.go === cur) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
      });
      side.querySelectorAll('.side-group').forEach(function (g) {
        g.hidden = !g.querySelector('[data-go]:not([hidden])');
        g.classList.toggle('has-on', !!g.querySelector('.side-item.on'));
      });
      var grp = cur && side.querySelector('.side-item.on'); grp = grp && grp.closest('.side-group');
      if (grp && !grp.classList.contains('open')) setOpen(grp.dataset.g, true);
    }
    BRANCHES.forEach(function (g) { setOpen(g.id, !!st.open[g.id]); });

    side.addEventListener('click', function (e) {
      var head = e.target.closest('.side-head');
      if (head) { var g = head.parentNode; setOpen(g.dataset.g, !g.classList.contains('open')); return; }
      var go = e.target.closest('[data-go]');
      if (go) { var t = tab(go.dataset.go); if (t) t.click(); if (narrow.matches) root.classList.remove('side-show'); return; }
      if (e.target.closest('[data-home]')) {
        BRANCHES.forEach(function (g) { setOpen(g.id, true); });
        var d = tab('rfqDashboard'); if (d) d.click();
        if (narrow.matches) root.classList.remove('side-show');
        return;
      }
      if (e.target.closest('.side-hide')) { st.hidden = true; save(st); root.classList.remove('side-show'); applyHidden(); }
    });
    tog.addEventListener('click', function () {
      if (narrow.matches) { root.classList.toggle('side-show'); return; }
      st.hidden = !st.hidden; save(st); applyHidden();
    });
    scrim.addEventListener('click', function () { root.classList.remove('side-show'); });

    /* header: Home button and the unit (branch) selector, like the Approval Portal */
    var right = document.querySelector('header .hdr-right');
    if (right) {
      var bar = document.createElement('div'); bar.className = 'hdr-quick';
      bar.innerHTML = '<button type="button" class="hq-home" title="Home · all menus" aria-label="Home">' + ICON.home + '</button>' +
        '<label class="hq-unit" title="Unit (branch): every menu shows only this unit\'s records; new records are saved in this unit">' + ICON.layers +
        '<select id="unitSelect" aria-label="Unit"><option value="">All Units</option></select></label>';
      if (brand) brand.appendChild(bar); else right.insertBefore(bar, right.firstChild);
      bar.querySelector('.hq-home').addEventListener('click', function () { side.querySelector('[data-home]').click(); });
    }
    if (narrow.addEventListener) narrow.addEventListener('change', applyHidden);

    if (window.MutationObserver) new MutationObserver(sync).observe(nav, { attributes: true, attributeFilter: ['aria-selected', 'hidden'], subtree: true });
    applyHidden(); sync();
    setTimeout(sync, 300);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
