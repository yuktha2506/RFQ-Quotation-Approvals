/* Look & feel: style (Modern / Classic) and mode (Auto / Light / Dark), remembered per browser.
   Loaded in <head> so the saved look is applied before the page is drawn (no flash). */
(function () {
  'use strict';
  var root = document.documentElement, KEY_S = 'ui.style', KEY_M = 'ui.mode';
  var get = function (k, d) { try { return localStorage.getItem(k) || d; } catch (e) { return d; } };
  var put = function (k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } };
  function apply(style, mode) {
    if (style === 'classic') root.setAttribute('data-style', 'classic'); else root.removeAttribute('data-style');
    if (mode === 'light' || mode === 'dark') root.setAttribute('data-theme', mode); else root.removeAttribute('data-theme');
  }
  var state = { style: get(KEY_S, 'modern'), mode: get(KEY_M, 'auto') };
  apply(state.style, state.mode);
  function sync() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-ui-style]'), function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-ui-style') === state.style)); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-ui-mode]'), function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-ui-mode') === state.mode)); });
  }
  function set(style, mode) {
    if (style) { state.style = style; put(KEY_S, style); }
    if (mode) { state.mode = mode; put(KEY_M, mode); }
    apply(state.style, state.mode); sync();
    try { document.dispatchEvent(new CustomEvent('ui-theme', { detail: state })); } catch (e) { /* old browser */ }
  }
  document.addEventListener('DOMContentLoaded', function () {
    document.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-ui-style],[data-ui-mode]'); if (!b) return;
      set(b.getAttribute('data-ui-style'), b.getAttribute('data-ui-mode'));
    });
    sync();
  });
  window.UI_THEME = { set: set, state: function () { return { style: state.style, mode: state.mode }; } };
})();
