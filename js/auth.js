/* Signed-in user: header menu, password change, Users & roles screen, and the online-approval panel on
   the RFQ screen. All permission checks are repeated on the server; the browser only hides what a role
   cannot use. */
(function () {
  'use strict';
  var M = RFQ_MASTERS;
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var inr = function (v) { return v == null || !isFinite(v) ? '—' : 'Rs ' + Math.round(v).toLocaleString('en-IN'); };
  var when = function (iso) { if (!iso) return ''; var d = new Date(iso); return isNaN(d) ? String(iso) : d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); };
  var ROLE = { admin: 'Administrator', approver: 'Approver', estimator: 'Estimator', viewer: 'Viewer' };
  var toast = function (m) { if (window.RFQ_APP) RFQ_APP.toast(m); };
  var me = function () { return M.me(); };
  var role = function () { var u = me(); return u ? u.role : null; };
  var lotValue = function (r) { return r.lotTotal != null ? Number(r.lotTotal) : (Number(r.price != null ? r.price : r.total) || 0) * (Number(r.lot) || 1); };

  /* ---------------- small dialog helper ---------------- */
  function ask(o) {
    return new Promise(function (resolve) {
      var d = $('#askDialog'); $('#askTitle').textContent = o.title; $('#askText').textContent = o.text || ''; $('#askLabel').textContent = o.label || 'Comment (optional)';
      $('#askComment').value = ''; $('#askErr').textContent = ''; $('#askOk').textContent = o.ok || 'OK'; $('#askOk').className = 'btn' + (o.danger ? ' danger' : '');
      var done = function (v) { d.close(); $('#askForm').onsubmit = null; resolve(v); };
      $('#askForm').onsubmit = function (e) { e.preventDefault(); var v = $('#askComment').value.trim(); if (o.required && !v) { $('#askErr').textContent = o.required; return; } done(v); };
      $('#askCancel').onclick = function () { done(null); };
      d.oncancel = function () { resolve(null); };
      d.showModal(); $('#askComment').focus();
    });
  }

  /* ---------------- approval actions (shared with the dashboard) ---------------- */
  async function act(rec, action) {
    var amount = inr(lotValue(rec));
    var cfg = {
      request: { title: 'Send ' + rec.rfqNo + ' for approval', text: rec.customer + ' · ' + amount + ' for the lot. Approvers will see it in their Approvals list.', label: 'Note for the approver (optional)', ok: 'Send for approval' },
      approve: { title: 'Approve ' + rec.rfqNo, text: rec.customer + ' · ' + amount + '. After approval the estimator can submit it to the customer.', label: 'Comment (optional)', ok: 'Approve' },
      reject: { title: 'Reject ' + rec.rfqNo, text: rec.customer + ' · ' + amount + '. It goes back to the estimator with your reason.', label: 'Reason (required)', ok: 'Reject', danger: true, required: 'Give a reason so the estimator knows what to change.' },
      recall: { title: 'Recall ' + rec.rfqNo, text: 'Take the quotation back from approval to change it.', label: 'Comment (optional)', ok: 'Recall' },
    }[action];
    var c = await ask(cfg); if (c === null) return false;
    try { await M.approval(rec.id, action, c); toast({ request: 'Sent for approval', approve: 'Approved', reject: 'Rejected', recall: 'Recalled' }[action] + ': ' + rec.rfqNo); return true; }
    catch (e) { toast(e.message); return false; }
  }
  function canDecide(rec) {
    var u = me(), ap = rec.approval || {}; if (!u || ap.state !== 'pending') return { ok: false };
    if (u.role === 'admin') return { ok: true };
    if (u.role !== 'approver') return { ok: false };
    if (String(ap.requestedBy || '').toLowerCase() === String(u.username).toLowerCase()) return { ok: false, why: 'your own request' };
    if (u.limit != null && lotValue(rec) > u.limit) return { ok: false, reject: true, why: 'above your limit of ' + inr(u.limit) };
    return { ok: true };
  }

  /* ---------------- approval panel on the RFQ screen ---------------- */
  function currentRec() {
    var m = RFQ_APP.meta(); if (!m.customer) return null;
    return M.data().rfqs.find(function (r) { return M.norm(r.customer) === M.norm(m.customer) && m.rfqNo && M.norm(r.rfqNo) === M.norm(m.rfqNo); }) || null;
  }
  function trail(ap) {
    var t = (ap && ap.trail || []).slice(-5).reverse(); if (!t.length) return '';
    return '<ul class="trail">' + t.map(function (x) { return '<li><b>' + esc(x.action) + '</b> · ' + esc(x.name || x.by) + ' · ' + esc(when(x.at)) + (x.amount ? ' · ' + inr(x.amount) : '') + (x.comment ? '<span>“' + esc(x.comment) + '”</span>' : '') + '</li>'; }).join('') + '</ul>';
  }
  function renderRfqApproval() {
    var box = $('#rfqApproval'); if (!box) return;
    var S = RFQ_APP.state;
    if (!S.lines.length) { box.innerHTML = ''; return; }
    if (!me()) { box.innerHTML = '<div class="ap-state none"><b>Online approval</b><span>Sign-in and approvals work when the app runs on the shared server. In browser-only mode you can still save and export quotations.</span></div>'; return; }
    var rec = currentRec(), r = role(), ap = rec && rec.approval || {}, btns = [], head, cls = 'none';
    var screenTotal = RFQ_APP.compute().totals.lotTotal;
    if (!rec) { head = '<b>Not sent for approval</b><span>Save the RFQ and send it for approval in one step.</span>'; if (r !== 'viewer') btns.push('<button class="btn" type="button" data-ap="save-request">Save &amp; send for approval</button>'); }
    else if (ap.state === 'pending') {
      cls = 'pending'; head = '<b>Waiting for approval</b><span>Sent by ' + esc(ap.requestedName || ap.requestedBy) + ' · ' + esc(when(ap.requestedAt)) + ' · ' + inr(ap.amount) + (ap.note ? ' · “' + esc(ap.note) + '”' : '') + '</span>';
      var cd = canDecide(rec);
      if (cd.ok) btns.push('<button class="btn" type="button" data-ap="approve">Approve</button>', '<button class="btn ghost" type="button" data-ap="reject">Reject</button>');
      else if (cd.reject) btns.push('<button class="btn ghost" type="button" data-ap="reject">Reject</button><span class="note">Approval ' + esc(cd.why) + '</span>');
      if (r === 'admin' || String(ap.requestedBy).toLowerCase() === String(me().username).toLowerCase()) btns.push('<button class="btn ghost" type="button" data-ap="recall">Recall</button>');
    } else if (ap.state === 'approved') {
      cls = 'approved'; head = '<b>Approved</b><span>by ' + esc(ap.decidedName || ap.decidedBy) + ' · ' + esc(when(ap.decidedAt)) + ' · ' + inr(ap.amount) + (ap.decisionComment ? ' · “' + esc(ap.decisionComment) + '”' : '') + '</span>';
      if (rec.status === 'Approved' && r !== 'viewer') btns.push('<button class="btn" type="button" data-ap="submitted">Mark as submitted to customer</button>');
    } else if (ap.state === 'rejected') {
      cls = 'rejected'; head = '<b>Rejected</b><span>by ' + esc(ap.decidedName || ap.decidedBy) + ' · ' + esc(when(ap.decidedAt)) + ' · “' + esc(ap.decisionComment || '') + '”. Change the quotation, save it and send it again.</span>';
      if (r !== 'viewer') btns.push('<button class="btn" type="button" data-ap="save-request">Save &amp; send again</button>');
    } else {
      head = '<b>Not sent for approval</b><span>Saved as ' + esc(rec.rfqNo) + ' (' + esc(rec.status) + ').' + ((ap.trail || []).length ? ' The earlier approval was reset because the price changed.' : '') + '</span>';
      if (r !== 'viewer') btns.push('<button class="btn" type="button" data-ap="save-request">Save &amp; send for approval</button>');
    }
    var differs = rec && (ap.state === 'approved' || ap.state === 'pending') && Math.round(screenTotal) !== Math.round(ap.amount || 0);
    box.innerHTML = '<div class="ap-state ' + cls + '">' + head + (differs ? '<span class="warnline">The price on screen (' + inr(screenTotal) + ') differs from the ' + (ap.state === 'approved' ? 'approved' : 'requested') + ' amount. Saving it will need approval again.</span>' : '') + '<div class="export">' + btns.join('') + '</div>' + trail(ap) + '</div>';
    $$('#rfqApproval [data-ap]').forEach(function (b) {
      b.onclick = async function () {
        var a = b.dataset.ap;
        if (a === 'save-request') { var saved = RFQ_APP.save(); if (!saved) return; await M.flush(); var fresh = currentRec(); if (fresh) await act(fresh, 'request'); }
        else if (a === 'submitted') { M.setStatus(rec.id, 'Submitted'); await M.flush(); toast(rec.rfqNo + ' marked as submitted to the customer.'); }
        else await act(rec, a);
        renderRfqApproval();
      };
    });
  }

  /* ---------------- header user menu ---------------- */
  function initials(n) { return String(n || '?').split(/\s+/).map(function (w) { return w[0]; }).join('').slice(0, 2).toUpperCase(); }
  function paintUser() {
    var u = me(); if (!u) return;
    $('#userMenu').hidden = false; $('#userName').textContent = u.name || u.username; $('#userRole').textContent = ROLE[u.role] || u.role; $('#userAvatar').textContent = initials(u.name || u.username);
    $('#menuUsers').hidden = u.role !== 'admin'; $('#usersTab').hidden = u.role !== 'admin';
    $('#pwBanner').hidden = !u.defaultPassword;
    document.documentElement.setAttribute('data-role', u.role);
  }
  $('#userBtn').onclick = function (e) { e.stopPropagation(); var d = $('#userDrop'), open = d.hidden; d.hidden = !open; this.setAttribute('aria-expanded', String(open)); };
  document.addEventListener('click', function () { $('#userDrop').hidden = true; $('#userBtn').setAttribute('aria-expanded', 'false'); });
  $('#menuOut').onclick = function () { M.logout(); };
  $('#menuUsers').onclick = function () { RFQ_APP.showTab('usersPanel'); };

  /* ---------------- change password ---------------- */
  function openPw() { $('#pwForm').reset(); $('#pwErr').textContent = ''; $('#pwDialog').showModal(); $('#pwCur').focus(); }
  $('#menuPw').onclick = openPw; $('#pwBannerBtn').onclick = openPw;
  $('#pwCancel').onclick = function () { $('#pwDialog').close(); };
  $('#pwForm').onsubmit = async function (e) {
    e.preventDefault();
    var a = $('#pwNew').value, b = $('#pwNew2').value;
    if (a.length < 6) { $('#pwErr').textContent = 'Use at least 6 characters.'; return; }
    if (a !== b) { $('#pwErr').textContent = 'The two new passwords are different.'; return; }
    try { await M.changePassword($('#pwCur').value, a); $('#pwDialog').close(); if (me()) me().defaultPassword = false; paintUser(); toast('Password changed.'); }
    catch (err) { $('#pwErr').textContent = err.message; }
  };

  /* ---------------- users & roles (admin) ---------------- */
  var userList = [];
  async function renderUsers() {
    if (role() !== 'admin') { $('#usersTable').innerHTML = '<div class="empty">Administrators only.</div>'; return; }
    try { userList = (await M.users()).users; } catch (e) { $('#usersErr').textContent = e.message; return; }
    $('#usersCount').textContent = userList.length + ' user' + (userList.length === 1 ? '' : 's');
    var opt = function (v) { return Object.keys(ROLE).map(function (k) { return '<option value="' + k + '"' + (k === v ? ' selected' : '') + '>' + ROLE[k] + '</option>'; }).join(''); };
    $('#usersTable').innerHTML = '<table><thead><tr><th>User ID</th><th>Full name</th><th>Role</th><th class="n">Approval limit (Rs)</th><th>Email</th><th>Base Price Master editor</th><th>Active</th><th>Last sign-in</th><th></th></tr></thead><tbody>' + userList.map(function (u) {
      return '<tr data-uid="' + esc(u.id) + '"><td><input class="in mono" data-k="username" value="' + esc(u.username) + '">' + (u.defaultPassword ? '<small class="due-late">default password</small>' : '') + '</td><td><input class="in" data-k="name" value="' + esc(u.name) + '"></td><td><select class="in" data-k="role">' + opt(u.role) + '</select></td>' +
        '<td><input class="in num" data-k="limit" type="number" min="0" step="1000" value="' + (u.limit == null ? '' : u.limit) + '" placeholder="no limit"></td><td><input class="in" data-k="email" value="' + esc(u.email) + '"></td>' +
        '<td><input type="checkbox" data-k="basePriceEdit"' + (u.permissions && u.permissions.base_price_master_edit ? ' checked' : '') + ' aria-label="Can edit Base Price Master"></td>' +
        '<td><input type="checkbox" data-k="active"' + (u.active ? ' checked' : '') + ' aria-label="Active"></td><td>' + esc(u.lastLogin ? when(u.lastLogin) : 'never') + '</td>' +
        '<td class="nowrap"><button class="btn sm" type="button" data-u="save">Save</button> <button class="btn ghost sm" type="button" data-u="pw">Reset password</button> <button class="x" type="button" data-u="del" aria-label="Delete user" title="Delete user">×</button></td></tr>';
    }).join('') + '</tbody></table>';
    $$('#usersTable [data-u]').forEach(function (b) {
      b.onclick = async function () {
        var tr = b.closest('tr'), id = tr.dataset.uid, u = userList.find(function (x) { return x.id === id; });
        var val = function (k) { var el = tr.querySelector('[data-k="' + k + '"]'); return el.type === 'checkbox' ? el.checked : el.value.trim(); };
        var rec = { id: id, username: val('username'), name: val('name'), role: val('role'), limit: val('limit'), email: val('email'), active: val('active'), permissions: { base_price_master_edit: val('basePriceEdit') } };
        try {
          $('#usersErr').textContent = '';
          if (b.dataset.u === 'save') { await M.users({ action: 'save', user: rec }); toast('Saved ' + rec.username + '.'); }
          else if (b.dataset.u === 'pw') { var p = await ask({ title: 'New password for ' + u.username, text: 'Tell the user their new password in person. They can change it from their menu.', label: 'New password (at least 6 characters)', ok: 'Set password', required: 'Type the new password.' }); if (p === null) return; await M.users({ action: 'save', user: rec, password: p }); toast('Password set for ' + u.username + '.'); }
          else if (b.dataset.u === 'del') { if (!confirm('Delete user ' + u.username + '? Their RFQs and history are kept.')) return; await M.users({ action: 'delete', user: { id: id } }); toast('Deleted ' + u.username + '.'); }
          renderUsers();
        } catch (e) { $('#usersErr').textContent = e.message; }
      };
    });
  }
  $('#newUser').onsubmit = async function (e) {
    e.preventDefault(); $('#usersErr').textContent = '';
    try {
      await M.users({ action: 'save', user: { username: $('#nuId').value.trim(), name: $('#nuName').value.trim(), role: $('#nuRole').value, limit: $('#nuLimit').value, email: $('#nuEmail').value.trim(), active: true }, password: $('#nuPw').value });
      toast('Added ' + $('#nuId').value.trim() + '.'); this.reset(); renderUsers();
    } catch (err) { $('#usersErr').textContent = err.message; }
  };

  /* ---------------- wiring ---------------- */
  document.addEventListener('rfq-sync', function () { paintUser(); });
  document.addEventListener('rfq-data-changed', renderRfqApproval);
  document.addEventListener('rfq-rendered', renderRfqApproval);
  document.addEventListener('rfq-notes', function (e) { toast((e.detail || []).join(' · ')); });
  window.RFQ_UI = { ask: ask, act: act, canDecide: canDecide, renderUsers: renderUsers, lotValue: lotValue, role: role };
  paintUser();
})();
