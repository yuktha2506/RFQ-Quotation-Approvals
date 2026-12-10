/* Database-backed Base Price Master. The server is the authoritative store. */
(function () {
  'use strict';
  var state = { rows: [], values: {}, version: 0, ready: null };
  var pendingSave = null;
  function keyOf(r) { return r.parameterName || r.key; }
  function setRows(rows, version) {
    if (state.rows.length && Number(version) <= state.version) return;
    state.rows.splice(0, state.rows.length);
    Object.keys(state.values).forEach(function (k) { delete state.values[k]; });
    (rows || []).forEach(function (r) {
      var key = keyOf(r); if (!key) return;
      var row = Object.assign({}, r, { key: key, item: r.itemDescription, section: r.category });
      state.rows.push(row); state.values[key] = Number(r.rate);
    });
    state.version = Number(version || 0);
    document.dispatchEvent(new CustomEvent('base-price-loaded'));
  }
  async function load() {
    if (pendingSave) await pendingSave;
    var response = await fetch('api/base-price', { credentials: 'same-origin', cache: 'no-store' });
    var body = await response.json();
    if (!response.ok) throw Error(body.error || 'Base Price Master could not be loaded.');
    var keys = new Set((body.rows || []).map(keyOf));
    if (!body.rows || body.rows.length !== 38 || keys.size !== 38 || body.rows.some(function (r) { return !keyOf(r) || !Number.isFinite(Number(r.rate)); }))
      throw Error('Base Price Master data is incomplete or invalid. Contact an administrator before preparing quotations.');
    setRows(body.rows, body.version); return state;
  }
  function val(key) { return Object.prototype.hasOwnProperty.call(state.values, key) ? Number(state.values[key]) : NaN; }
  function rateKey(row, selected) {
    if (selected && Number.isFinite(val(selected))) return selected;
    var text = ((row.partNo || '') + ' ' + (row.desc || '')).toUpperCase();
    if (/\b(I\s*[- ]?BEAM\s*25A|ISMB\s*250|250\s*X\s*116\s*X\s*8)\b/.test(text)) return 'R_IB';
    if (/\b(SHS|SQR\s*TUBE|SQUARE\s*TUBE)\b/.test(text) && /80\s*[X×]\s*80\s*[X×]\s*5/.test(text)) return 'R_SHS';
    if (row.type === 'PLATE' && [3, 4, 5, 10].includes(Number(row.thk))) return 'R_PL_T';
    if (row.type === 'PLATE' && [12, 14, 16, 18, 20, 22, 25].includes(Number(row.thk))) return 'R_PL_K';
    return '';
  }
  function applyRow(row, selected) {
    var chosen = rateKey(row, selected), basic = chosen ? val(chosen) : NaN, vehicle = val('R_VEH');
    row.basePriceKey = chosen; row.ca = val('R_CA'); row.scrapRate = val('R_SCRAP'); row.scrapRecovery = val('R_SCRAPREC');
    row.rmRate = Number.isFinite(basic) && Number.isFinite(vehicle) ? basic + vehicle : null;
    return row;
  }
  async function saveRates(updates, reason) {
    var bodyText = JSON.stringify({ updates: updates, reason: reason });
    var response = await fetch('api/base-price', { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: bodyText });
    var body = await response.json();
    if (!response.ok) throw Error(body.error || 'Base Price Master update failed.');
    setRows(body.rows, body.version); document.dispatchEvent(new CustomEvent('base-price-updated', { detail: { version: body.version } }));
    return body;
  }
  function update(updates, reason) {
    var save = pendingSave ? pendingSave.catch(function () {}).then(function () { return saveRates(updates, reason); }) : saveRates(updates, reason);
    pendingSave = save;
    return save.finally(function () { if (pendingSave === save) pendingSave = null; });
  }
  async function history(parameterName) {
    var response = await fetch('api/base-price/history?parameterName=' + encodeURIComponent(parameterName || ''), { credentials: 'same-origin', cache: 'no-store' });
    var body = await response.json(); if (!response.ok) throw Error(body.error || 'Could not load pricing history.'); return body.history || [];
  }
  state.ready = load();
  window.BASE_PRICE = { ready: state.ready, rows: state.rows, values: state.values, getValue: val, applyRow: applyRow,
    inferKey: function (row) { return rateKey(row, ''); }, rateOptions: function () { return state.rows.filter(function (r) { return ['R_PL_T', 'R_PL_K', 'R_IB', 'R_SHS'].includes(r.key); }); },
    reload: load, update: update, history: history, version: function () { return state.version; } };
})();
