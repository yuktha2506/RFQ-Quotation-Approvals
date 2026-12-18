/* Nesting tab: shows CAD Nesting Studio (the CAD service at <site>/cad/, see server-cad.js) inside the RFQ site.
   Nothing in the existing screens is changed:
   - rfq.js already switches tabs (it hides its own screens and marks the clicked tab selected);
   - this file shows the Nesting screen while the Nesting tab is selected and hides it for every other tab.
   It is loaded before rfq.js, so it still sees an index.html#nestingPanel address when the page opens. */
(function () {
  'use strict';
  var TAB = 'nestingPanel';
  var $ = function (s) { return document.querySelector(s); };
  var startHash = (location.hash || '').slice(1);
  var loaded = false, healthAt = 0, watching = false;

  function frame() { return $('#nestFrame'); }
  function doc() { try { var d = frame().contentDocument; return d && d.body && d.getElementById('workspace') ? d : null; } catch (e) { return null; } }

  /* the frame grows with the CAD page, so the RFQ page has one scroll bar */
  function fit() {
    var d = doc(), f = frame(); if (!d) return;
    // the body's own height (html's scrollHeight is never below the frame height, so it would only ever grow)
    var h = d.body.scrollHeight;
    f.style.height = Math.max(560, Math.min(h + 8, 30000)) + 'px';
  }
  function watch() {
    var d = doc(); if (!d || watching) return; watching = true;
    if (window.ResizeObserver) new ResizeObserver(fit).observe(d.body);
    if (window.MutationObserver) new MutationObserver(fit).observe(d.body, { attributes: true, attributeFilter: ['class'], subtree: true, childList: true });
  }
  async function health() {
    if (Date.now() - healthAt < 15000) return; healthAt = Date.now();
    var el = $('#nestState');
    try {
      var r = await fetch('cad/api/health', { credentials: 'same-origin', cache: 'no-store' });
      var ok = r.ok && /ok/i.test(await r.text());
      el.innerHTML = ok ? '<span class="chip ok">CAD service running</span>' : '<span class="chip warn">CAD service not running</span>';
    } catch (e) { el.innerHTML = '<span class="chip warn">CAD service not reachable</span>'; }
  }
  function open() {
    var f = frame();
    if (!loaded) {
      loaded = true;
      f.addEventListener('load', function () { watching = false; if (doc()) { watch(); fit(); } else f.style.height = '560px'; });
      f.setAttribute('src', 'cad/');
    } else fit();
    health();
  }
  function sync() {
    var p = $('#' + TAB); if (!p) return;
    var sel = document.querySelector('.tab[aria-selected="true"]'), on = !!sel && sel.dataset.tab === TAB;
    p.hidden = !on;
    if (on) open();
  }
  function wire() {
    var p = $('#' + TAB); if (!p) return;
    // rfq.js marks the selected tab with aria-selected (by click or by code, e.g. "Open RFQ tracker")
    if (window.MutationObserver) new MutationObserver(sync).observe($('.tabs'), { attributes: true, attributeFilter: ['aria-selected'], subtree: true });
    document.querySelectorAll('.tab').forEach(function (b) { b.addEventListener('click', function () { setTimeout(sync, 0); }); });
    $('#nestReload').addEventListener('click', function () { healthAt = 0; if (loaded) { try { frame().contentWindow.location.reload(); } catch (e) { frame().setAttribute('src', 'cad/'); } } health(); });
    // opened with the address index.html#nestingPanel
    if (startHash === TAB) window.addEventListener('load', function () { setTimeout(function () { var b = document.querySelector('.tab[data-tab="' + TAB + '"]'); if (b) b.click(); }, 0); });
    sync();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire); else wire();
  window.RFQ_NESTING = { open: function () { var b = document.querySelector('.tab[data-tab="' + TAB + '"]'); if (b) b.click(); } };
})();
