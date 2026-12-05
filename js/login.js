/* Sign-in screen behaviour. The password goes only to /api/login over the same site; the session is an
   HttpOnly cookie that scripts cannot read. */
(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };
  var form = $('#loginForm'), err = $('#err'), go = $('#go');
  var MOON = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M13.6 10.2A6 6 0 0 1 5.8 2.4a6 6 0 1 0 7.8 7.8z" fill="currentColor"/></svg>';
  var SUN = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="3.2" fill="currentColor"/><path d="M8 .8v2M8 13.2v2M.8 8h2M13.2 8h2M2.9 2.9l1.4 1.4M11.7 11.7l1.4 1.4M2.9 13.1l1.4-1.4M11.7 4.3l1.4-1.4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  var isLight = function () { return document.documentElement.getAttribute('data-theme') === 'light'; };
  function paintMode() { $('#modeBtn').innerHTML = isLight() ? MOON : SUN; $('#modeBtn').title = isLight() ? 'Dark mode' : 'Light mode'; }
  $('#modeBtn').onclick = function () { window.UI_THEME.set(null, isLight() ? 'dark' : 'light'); paintMode(); };
  paintMode();
  var isClassic = function () { return document.documentElement.getAttribute('data-style') === 'classic'; };
  function paintStyle() { $('#styleBtn').textContent = isClassic() ? 'Modern' : 'Classic'; $('#styleBtn').setAttribute('aria-label', 'Switch to ' + (isClassic() ? 'Modern' : 'Classic') + ' design'); }
  $('#styleBtn').onclick = function () { window.UI_THEME.set(isClassic() ? 'modern' : 'classic', null); paintStyle(); };
  paintStyle();
  $('#eye').onclick = function () { var p = $('#pwd'), show = p.type === 'password'; p.type = show ? 'text' : 'password'; this.setAttribute('aria-pressed', String(show)); this.setAttribute('aria-label', show ? 'Hide password' : 'Show password'); p.focus(); };
  function fail(msg) { err.textContent = msg; err.hidden = false; go.disabled = false; go.textContent = 'Sign in'; }
  // already signed in -> straight to the app
  fetch('api/whoami', { cache: 'no-store', credentials: 'same-origin' }).then(function (r) { if (r.ok) location.replace('index.html'); }).catch(function () {});
  form.addEventListener('submit', function (e) {
    e.preventDefault(); err.hidden = true;
    var u = $('#uid').value.trim(), p = $('#pwd').value;
    if (!u || !p) { fail('Enter your user ID and password.'); (u ? $('#pwd') : $('#uid')).focus(); return; }
    go.disabled = true; go.textContent = 'Signing in…';
    fetch('api/login', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (b) { return { ok: r.ok, status: r.status, b: b }; }); })
      .then(function (x) {
        if (x.ok) { location.replace('index.html'); return; }
        if (x.status === 404 || x.status === 405) return fail('The sign-in service is not running on this server. Contact IT.');
        fail(x.b.error || 'Sign-in failed.'); $('#pwd').select();
      })
      .catch(function () { fail('Cannot reach the server. Check the network and try again.'); });
  });
})();
