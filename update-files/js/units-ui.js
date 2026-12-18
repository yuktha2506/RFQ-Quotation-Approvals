/* Units (branches) in the browser: the unit selector in the header, the unit of an incoming inspection, the units of
   each user and assigning records that have no unit yet (Users screen). The filtering itself is done by the server
   (server-units.js): every menu and sub menu then shows only the chosen unit's records. */
(function () {
  'use strict';
  var U = window.RFQ_UNITS, $ = function (s, r) { return (r || document).querySelector(s); };
  if (!U) return;
  var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var MS = function () { return typeof RFQ_MASTERS !== 'undefined' ? RFQ_MASTERS : null; };   // const in app scripts, not on window
  var ME = { units: U.LIST.map(function (x) { return { code: x, label: U.label(x) }; }), restricted: false, selected: '' };

  async function api(op, body) {
    var r = await fetch('api/units?op=' + op, body ? { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { credentials: 'same-origin', cache: 'no-store' });
    var b = await r.json().catch(function () { return {}; });
    if (!r.ok) throw Error(b.error || ('HTTP ' + r.status));
    return b;
  }
  function cookieUnit() { var m = document.cookie.match(/(?:^|;\s*)rfq_unit=([^;]*)/); try { return m ? U.canon(decodeURIComponent(m[1])) : ''; } catch (e) { return ''; } }
  function setCookie(v) { document.cookie = 'rfq_unit=' + encodeURIComponent(v || '') + '; path=/; max-age=' + (v ? 31536000 : 0) + '; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : ''); }
  function current() { return ME.selected || ''; }
  window.RFQ_UNIT = { current: current, label: U.label, units: function () { return ME.units.map(function (x) { return x.code; }); } };

  /* ---------------- header selector ---------------- */
  function paintSelector() {
    var sel = $('#unitSelect'); if (!sel) return;
    sel.innerHTML = '<option value="">' + (ME.restricted ? 'All my units' : 'All Units') + '</option>' +
      ME.units.map(function (x) { return '<option value="' + esc(x.code) + '"' + (x.code === ME.selected ? ' selected' : '') + '>' + esc(x.label) + '</option>'; }).join('');
    sel.value = ME.selected;
    var bar = sel.closest('.hdr-quick'); if (bar) bar.classList.toggle('on', !!ME.selected);
    var ban = $('#unitBanner');
    if (!ban) {
      var main = $('main.inner'); if (!main) return;
      ban = document.createElement('div'); ban.id = 'unitBanner'; ban.className = 'unit-banner';
      main.insertBefore(ban, main.firstChild);
    }
    ban.hidden = !ME.selected;
    ban.innerHTML = ME.selected ? '<span class="dot"></span><b>' + esc(U.label(ME.selected)) + '</b><span>Every menu shows only this unit\'s RFQs, tracker, BOM documents, inspections, nesting jobs and machining sets. New records are saved in ' + esc(U.label(ME.selected)) + '. Masters and price lists are shared.</span>' +
      '<button type="button" class="linkish" data-allunits>Show all units</button>' : '';
  }
  async function choose(v) {
    v = U.canon(v);
    setCookie(v);
    if (v) { try { localStorage.setItem('rfq.branch', v); } catch (e) { /* private mode */ } }
    var sel = $('#unitSelect'); if (sel) sel.disabled = true;
    // changes not yet sent are saved first, then the page opens again with the chosen unit's records
    try { if (MS() && MS().flush) await Promise.race([MS().flush(), new Promise(function (r) { setTimeout(r, 8000); })]); } catch (e) { /* the page reload keeps local changes */ }
    location.reload();
  }
  async function initSelector() {
    try { ME = await api('me'); } catch (e) { /* signed out or old server: the list stays as it is */ }
    if (cookieUnit() && cookieUnit() !== ME.selected) setCookie(ME.selected);   // a unit this user may not use any more
    if (ME.selected) { try { localStorage.setItem('rfq.branch', ME.selected); } catch (e) { /* ignore */ } }
    paintSelector();
    var sel = $('#unitSelect');
    if (sel && !sel.dataset.wired) { sel.dataset.wired = '1'; sel.addEventListener('change', function () { choose(sel.value); }); }
  }
  document.addEventListener('click', function (e) { if (e.target.closest('[data-allunits]')) choose(''); });

  /* ---------------- incoming inspection: unit of the IIS ---------------- */
  function iisUnit(ed) {
    var fields = $('.fields', ed); if (!fields || $('[data-f="unit"]', ed)) return;
    var noEl = $('[data-f="iisNo"]', ed), no = noEl ? noEl.value : '', d = MS() ? MS().data() : { iis: [], rfqs: [] };
    var rec = (d.iis || []).filter(function (x) { return x.iisNo === no; })[0] || {};
    var rfq = rec.rfqNo ? (d.rfqs || []).filter(function (x) { return x.rfqNo === rec.rfqNo; })[0] : null;
    var val = U.canon(rec.unit) || (rfq && U.canon(rfq.unit)) || current();
    var ro = !!(noEl && $('[data-f="date"]', ed) && $('[data-f="date"]', ed).disabled);
    var box = document.createElement('div'); box.className = 'fld';
    box.innerHTML = '<label>Unit</label><select data-f="unit"' + (ro ? ' disabled' : '') + '><option value="">Not assigned</option>' +
      ME.units.map(function (x) { return '<option value="' + esc(x.code) + '"' + (x.code === val ? ' selected' : '') + '>' + esc(x.label) + '</option>'; }).join('') + '</select>';
    fields.insertBefore(box, fields.children[1] || null);
  }
  function watchIis() {
    var ed = $('#iisEditor'); if (!ed || !window.MutationObserver) return;
    new MutationObserver(function () { iisUnit(ed); }).observe(ed, { childList: true });
  }

  /* ---------------- Users screen: units of each user, records without a unit ---------------- */
  var userUnits = {};
  async function usersColumn() {
    var box = $('#usersTable'), table = box && $('table', box); if (!table || table.dataset.units) return;
    table.dataset.units = '1';
    try { (await api('users')).users.forEach(function (x) { userUnits[x.id] = x.units || []; }); } catch (e) { return; }
    var head = table.tHead && table.tHead.rows[0]; if (head) { var th = document.createElement('th'); th.textContent = 'Units (blank = all)'; head.insertBefore(th, head.cells[3]); }
    Array.prototype.forEach.call(table.tBodies[0].rows, function (tr) {
      var id = tr.dataset.uid, td = tr.insertCell(3), mine = userUnits[id] || [];
      td.className = 'unit-cell';
      var rs = tr.querySelector('[data-k="role"]');
      if (rs && rs.value === 'admin') { td.innerHTML = '<span class="note">Administrators see all units</span>'; return; }
      td.innerHTML = '<div class="unit-picks">' + U.LIST.map(function (c) { return '<label><input type="checkbox" value="' + esc(c) + '"' + (mine.indexOf(c) >= 0 ? ' checked' : '') + '>' + esc(U.label(c).replace('AF · ', 'AF ')) + '</label>'; }).join('') +
        '</div><button class="btn ghost sm" type="button" data-saveunits="' + esc(id) + '">Save units</button><small class="note" data-unitsmsg></small>';
    });
  }
  async function saveUserUnits(btn) {
    var td = btn.closest('td'), units = Array.prototype.filter.call(td.querySelectorAll('input:checked'), function (i) { return true; }).map(function (i) { return i.value; });
    var msg = $('[data-unitsmsg]', td);
    try { var r = await api('user', { id: btn.dataset.saveunits, units: units }); userUnits[r.id] = r.units; msg.textContent = r.units.length ? 'saved' : 'saved · all units'; msg.className = 'note ok'; }
    catch (e) { msg.textContent = e.message; msg.className = 'note err'; }
  }
  var NAMES = { rfqs: 'RFQs / quotations', tracker: 'RFQ tracker rows', iis: 'Incoming inspections', machining: 'Machining parts sets', cad: 'Nesting jobs' };
  async function unitsCard() {
    var panel = $('#usersPanel'); if (!panel || panel.hidden) return;
    var card = $('#unitsAdmin');
    if (!card) {
      card = document.createElement('div'); card.className = 'bd units-admin'; card.id = 'unitsAdmin';
      var after = $('#usersTable'); after.parentNode.insertBefore(card, after.nextSibling);
    }
    card.innerHTML = '<h2>Units · records per unit</h2><p class="note">Loading…</p>';
    var d; try { d = await api('summary'); } catch (e) { card.innerHTML = '<h2>Units · records per unit</h2><p class="note">' + esc(e.message) + '</p>'; return; }
    var opts = d.units.map(function (x) { return '<option value="' + esc(x.code) + '">' + esc(x.label) + '</option>'; }).join('');
    card.innerHTML = '<h2>Units · records per unit</h2><p class="note">Records made before units were used have no unit. They are shown under <b>All Units</b> only. Assign them here, or open a record and choose its unit ' +
      '(RFQ: branch in Customer and Quotation Details · inspection: Unit field · machining set: Unit field).</p>' +
      '<div class="scroll"><table><thead><tr><th>List</th>' + d.units.map(function (x) { return '<th class="n">' + esc(x.label) + '</th>'; }).join('') + '<th class="n">Not assigned</th><th>Assign all not assigned to</th></tr></thead><tbody>' +
      Object.keys(NAMES).filter(function (k) { return d.summary[k]; }).map(function (k) {
        var s = d.summary[k];
        if (s.error) return '<tr><td>' + NAMES[k] + '</td><td colspan="' + (d.units.length + 2) + '" class="note">' + esc(s.error) + '</td></tr>';
        return '<tr><td>' + NAMES[k] + (s.note ? '<small class="note"> (' + esc(s.note) + ')</small>' : '') + '</td>' + d.units.map(function (x) { return '<td class="n">' + (s.by[x.code] || 0) + '</td>'; }).join('') +
          '<td class="n"><b>' + s.none + '</b></td><td>' + (s.none ? '<select data-assignunit="' + k + '">' + opts + '</select> <button class="btn sm" type="button" data-assign="' + k + '">Assign ' + s.none + '</button>' : '<span class="note">all assigned</span>') + '</td></tr>';
      }).join('') + '</tbody></table></div><p class="status" id="unitsAdminMsg"></p>';
  }
  async function assign(btn) {
    var k = btn.dataset.assign, unit = $('[data-assignunit="' + k + '"]').value;
    if (!confirm('Assign every ' + NAMES[k].toLowerCase() + ' record without a unit to ' + U.label(unit) + '?')) return;
    try {
      var r = await api('assign', { table: k, unit: unit });
      if (MS() && MS().pull) MS().pull();
      await unitsCard(); $('#unitsAdminMsg').textContent = r.assigned + ' record(s) assigned to ' + U.label(unit) + '.';
    } catch (e) { $('#unitsAdminMsg').textContent = e.message; }
  }
  function watchUsers() {
    var box = $('#usersTable'); if (!box || !window.MutationObserver) return;
    new MutationObserver(function () { usersColumn(); }).observe(box, { childList: true });
    var panel = $('#usersPanel');
    if (panel) new MutationObserver(function () { if (!panel.hidden) unitsCard(); }).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
    document.addEventListener('click', function (e) {
      var s = e.target.closest('[data-saveunits]'); if (s) { saveUserUnits(s); return; }
      var a = e.target.closest('[data-assign]'); if (a) assign(a);
    });
  }

  function init() { initSelector(); watchIis(); watchUsers(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
