/* SharePoint settings, opened from the RFQ screen (next to the link box) or from Users.
   Everyone sees whether SharePoint is connected; administrators can enter and test the Microsoft app registration.
   The client secret is sent to the server once and is never sent back to any browser. */
(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var dlg = $('#spDialog'); if (!dlg) return;
  var state = null;
  function shared() { return !!(window.RFQ_FILES && RFQ_FILES.shared()); }
  function isAdmin() { var me = typeof RFQ_MASTERS !== 'undefined' && RFQ_MASTERS.me && RFQ_MASTERS.me(); return !!(me && me.role === 'admin'); }
  function when(iso) { var d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); }
  async function call(op, body) {
    var r = await fetch('api/drawset?op=' + op, body ? { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { credentials: 'same-origin', cache: 'no-store' });
    var b = await r.json().catch(function () { return {}; });
    if (!r.ok) throw Error(b.error || 'HTTP ' + r.status);
    return b;
  }
  function chip(st) {
    if (!st) return '';
    if (!st.configured) return '<span class="chip bad">SharePoint not connected</span>';
    if (st.testOk === false) return '<span class="chip bad">SharePoint connection failing</span>';
    return '<span class="chip ok">SharePoint connected</span>';
  }
  function paintState() {
    var st = state, txt = chip(st);
    var line = !st ? '' : !st.configured ? (st.admin ? 'Open SharePoint settings to connect.' : 'Ask an administrator to connect SharePoint.') : st.testOk === false ? esc(st.testMsg || '') : (st.testedAt ? 'Last checked ' + esc(when(st.testedAt)) : '');
    if ($('#spState')) $('#spState').innerHTML = txt + '<span class="note">' + line + '</span>';
    if ($('#spAdminState')) $('#spAdminState').innerHTML = txt + ' ' + line;
  }
  async function refresh() {
    if (!shared()) { state = null; if ($('#spState')) $('#spState').innerHTML = ''; return null; }
    try { state = await call('spstatus'); } catch (e) { state = null; }
    paintState(); return state;
  }
  function status(html, err) { $('#spStatus').innerHTML = err ? '<span class="status err">' + esc(html) + '</span>' : html; }
  function paintNow() { $('#spNow').innerHTML = chip(state) + (state && state.testedAt ? ' <span class="note">' + (state.testOk ? 'Last test OK' : 'Last test failed') + ' · ' + esc(when(state.testedAt)) + '</span>' : ''); }
  async function open() {
    if (!shared()) { alert('SharePoint links work only when the site runs on the shared server (sign-in mode).'); return; }
    var admin = isAdmin();
    $('#spEdit').hidden = !admin; ['#spSave', '#spTest', '#spClear'].forEach(function (s) { $(s).hidden = !admin; });
    status(''); await refresh(); paintNow();
    if (!admin) {
      status(state && state.configured ? 'SharePoint is set up by an administrator. Paste a folder link next to <b>Analyse link</b>.' : 'Only an administrator can connect SharePoint. Ask your administrator to open <b>SharePoint settings</b> and enter the Microsoft app registration.');
      dlg.showModal(); return;
    }
    try {
      var c = await call('spconfig');
      $('#spTenant').value = c.tenantId || ''; $('#spClient').value = c.clientId || ''; $('#spHosts').value = c.allowedHosts || '';
      $('#spSecret').value = ''; $('#spSecret').type = 'password'; $('#spShow').textContent = 'Show';
      $('#spSecret').placeholder = c.secretSet ? 'saved · leave blank to keep it' : 'not set';
      $('#spTestUrl').value = $('#rfqSpUrl') ? $('#rfqSpUrl').value.trim() : '';
      $('#spClear').hidden = !(c.tenantId || c.clientId || c.secretSet);
      if (!c.tenantId) $('.sp-help').open = true;
      status(c.updatedAt ? 'Saved ' + esc(when(c.updatedAt)) + (c.updatedBy ? ' by ' + esc(c.updatedBy) : '') + '.' : 'Not connected yet. Follow the steps below, paste the three values, then <b>Save &amp; test</b>.');
    } catch (e) { status(e.message, true); }
    dlg.showModal();
    setTimeout(function () { var f = !$('#spTenant').value ? '#spTenant' : !$('#spClient').value ? '#spClient' : '#spSecret'; $(f).focus(); }, 0);
  }
  async function test() {
    status('<span class="spin"></span>Checking with Microsoft…');
    try { var t = await call('spconfig', { action: 'test', url: $('#spTestUrl').value.trim() }); if (t.ok) { status('✔ ' + esc(t.message)); $('.sp-help').open = false; } else status(t.message, true); }
    catch (x) { status(x.message, true); }
    await refresh(); paintNow();
  }
  $('#spForm').addEventListener('submit', async function (e) {
    e.preventDefault();
    var tid = $('#spTenant').value.trim(), cid = $('#spClient').value.trim();
    if (!tid || !cid) { status('Enter the tenant ID and the client ID.', true); return; }
    if ($('#spSecret').placeholder === 'not set' && !$('#spSecret').value.trim()) { status('Enter the client secret value.', true); $('#spSecret').focus(); return; }
    try {
      await call('spconfig', { tenantId: tid, clientId: cid, clientSecret: $('#spSecret').value.trim(), allowedHosts: $('#spHosts').value.trim() });
      $('#spSecret').value = ''; $('#spSecret').placeholder = 'saved · leave blank to keep it'; $('#spClear').hidden = false;
      await test();
    } catch (x) { status(x.message, true); }
  });
  $('#spTest').addEventListener('click', test);
  $('#spShow').addEventListener('click', function () { var i = $('#spSecret'); i.type = i.type === 'password' ? 'text' : 'password'; this.textContent = i.type === 'password' ? 'Show' : 'Hide'; });
  $('#spClear').addEventListener('click', async function () {
    if (!confirm('Remove the SharePoint connection? SharePoint links stop working until it is entered again.')) return;
    try { await call('spconfig', { tenantId: '', clientId: '', allowedHosts: '', clearSecret: true }); $('#spTenant').value = ''; $('#spClient').value = ''; $('#spHosts').value = ''; $('#spSecret').placeholder = 'not set'; this.hidden = true; status('Connection removed.'); await refresh(); paintNow(); }
    catch (x) { status(x.message, true); }
  });
  dlg.addEventListener('close', function () {
    // the "not connected" error under the link box is out of date once the connection works
    var pr = $('#rfqSetProg'); if (pr && state && state.configured && state.testOk !== false && pr.querySelector('[data-spopen]')) { pr.hidden = true; pr.innerHTML = ''; }
  });
  $('#spClose').addEventListener('click', function () { dlg.close(); });
  document.addEventListener('click', function (e) { var b = e.target.closest && e.target.closest('[data-spopen]'); if (b) { e.preventDefault(); open(); } });
  document.addEventListener('rfq-sync', function () { if (shared() && !state) refresh(); });
  setTimeout(refresh, 1500);
  window.RFQ_SPCFG = { render: refresh, open: open, refresh: refresh };
})();
