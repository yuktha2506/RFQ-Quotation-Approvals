/* Units (branches): every RFQ, RFQ tracker row, BOM document, incoming inspection, machining set and nesting job
   belongs to a unit, because each unit has its own process.
   - The unit chosen in the header (cookie rfq_unit) shows only that unit's records; "All Units" shows everything the
     user may see, including records that have no unit yet (they can be assigned later).
   - An administrator gives each user the units they may see (Users screen); no units = all units.
   - New records get the chosen unit (or the user's only unit).
   Masters (customers, RM / BOP rates, price list, IIS specifications) stay shared by all units. */
const fs = require('fs');
const path = require('path');
const U = require('./js/units.js');

module.exports = function ({ DATA_DIR, loadStore, writeStore, loadUsers, saveUsers, sendJson, audit, httpErr, jsonBody, nowIso }) {
  const GOVERNED = ['rfqs', 'iis', 'tracker', 'bomdocs'];
  const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

  function cookieUnit(req) {
    const m = String(req.headers.cookie || '').match(/(?:^|;\s*)rfq_unit=([^;]*)/);
    try { return m ? U.canon(decodeURIComponent(m[1])) : ''; } catch (e) { return ''; }
  }
  function allowedOf(u) {
    if (!u || u.role === 'admin' || !Array.isArray(u.units)) return null;
    const a = u.units.map(U.canon).filter(Boolean);
    return a.length ? a : null;
  }
  /* what this request may see */
  function view(req, u) {
    const allowed = allowedOf(u);
    let sel = cookieUnit(req);
    if (sel && allowed && allowed.indexOf(sel) < 0) sel = '';
    const v = { sel, allowed, def: sel || (allowed && allowed.length === 1 ? allowed[0] : '') };
    v.open = !sel && !allowed;                      // sees everything
    v.canSee = (units) => {
      units = units || [];
      if (v.sel) return units.indexOf(v.sel) >= 0;
      if (!v.allowed) return true;
      return !units.length || units.some((x) => v.allowed.indexOf(x) >= 0);
    };
    v.mayUse = (units) => !v.allowed || !units.length || units.some((x) => v.allowed.indexOf(x) >= 0);
    return v;
  }

  const qdBranch = (r) => (r && r.snapshot && r.snapshot.quotationDetails && r.snapshot.quotationDetails.branch) || '';
  function rfqIndex(data) {
    const idx = new Map();
    (data.rfqs || []).forEach((r) => { const us = U.unitsOf(r.unit || qdBranch(r)); if (us.length && r.rfqNo) idx.set(norm(r.rfqNo), us); });
    return idx;
  }
  function unitsOfRecord(t, r, idx) {
    if (t === 'rfqs') return U.unitsOf(r.unit || qdBranch(r));
    if (t === 'iis') return r.unit ? U.unitsOf(r.unit) : (idx && idx.get(norm(r.rfqNo))) || [];
    if (t === 'tracker' || t === 'bomdocs') return U.unitsOf(r.branch);
    return null;
  }
  /* the shared data as this request may see it (masters are not filtered) */
  function filter(v, data) {
    if (!v || v.open) return data;
    const out = Object.assign({}, data), idx = rfqIndex(data);
    GOVERNED.forEach((t) => { if (Array.isArray(data[t])) out[t] = data[t].filter((r) => v.canSee(unitsOfRecord(t, r, idx))); });
    return out;
  }
  function visible(t, r, s, v) {
    if (!v || v.open || GOVERNED.indexOf(t) < 0) return true;
    return v.canSee(unitsOfRecord(t, r, t === 'iis' ? rfqIndex(s.data) : null));
  }
  /* a record that is saved: give it its unit; false = not allowed for this user */
  function stamp(t, out, prev, s, v, notes) {
    if (!v || GOVERNED.indexOf(t) < 0) return true;
    if (t === 'rfqs') {
      const b = U.canon(qdBranch(out));
      out.unit = b || U.canon(out.unit) || (prev && U.canon(prev.unit)) || v.def || '';
    } else if (t === 'iis') {
      const fromRfq = (rfqIndex(s.data).get(norm(out.rfqNo)) || [])[0] || '';
      out.unit = U.canon(out.unit) || (prev && U.canon(prev.unit)) || fromRfq || v.def || '';
    } else if (t === 'tracker') {
      if (!U.unitsOf(out.branch).length && v.def) out.branch = v.def;
    }
    const us = unitsOfRecord(t, out, t === 'iis' ? rfqIndex(s.data) : null);
    if (!v.mayUse(us)) { notes.push((out.rfqNo || out.iisNo || out.enqNo || 'A record') + ': ' + us.map(U.label).join(', ') + ' is not one of your units'); return false; }
    return true;
  }

  /* ---------------- /api/units ---------------- */
  let MACHINING = null, CAD = null;
  function attach(m, c) { MACHINING = m; CAD = c; }
  async function api(req, res, u) {
    const q = new URL(req.url, 'http://x').searchParams, op = q.get('op') || '';
    if (op === 'me' && req.method === 'GET') {
      const v = view(req, u);
      return sendJson(res, 200, { units: (v.allowed || U.LIST).map((x) => ({ code: x, label: U.label(x) })), restricted: !!v.allowed, selected: v.sel });
    }
    if (u.role !== 'admin') return sendJson(res, 403, { error: 'Administrators only.' });
    if (op === 'summary' && req.method === 'GET') {
      const s = loadStore(), idx = rfqIndex(s.data), out = {};
      GOVERNED.filter((t) => t !== 'bomdocs').forEach((t) => {
        const by = {}; let none = 0;
        (s.data[t] || []).forEach((r) => { const us = unitsOfRecord(t, r, idx); if (!us.length) none++; us.forEach((x) => { by[x] = (by[x] || 0) + 1; }); });
        out[t] = { total: (s.data[t] || []).length, none, by };
      });
      if (MACHINING && MACHINING.unitSummary) out.machining = MACHINING.unitSummary();
      if (CAD && CAD.unitSummary) out.cad = await CAD.unitSummary().catch((e) => ({ error: e.message }));
      return sendJson(res, 200, { units: U.LIST.map((x) => ({ code: x, label: U.label(x) })), summary: out });
    }
    if (op === 'assign' && req.method === 'POST') {
      const b = await jsonBody(req), unit = U.canon(b.unit), t = String(b.table || '');
      if (U.LIST.indexOf(unit) < 0) throw httpErr(400, 'Choose a unit');
      let n = 0;
      if (t === 'machining') n = MACHINING ? MACHINING.assignUnassigned(unit) : 0;
      else if (t === 'cad') n = CAD ? await CAD.assignUnassigned(unit) : 0;
      else if (['rfqs', 'iis', 'tracker'].indexOf(t) >= 0) {
        const s = loadStore(), idx = rfqIndex(s.data);
        (s.data[t] || []).forEach((r) => {
          if (unitsOfRecord(t, r, idx).length) return;
          if (t === 'tracker') r.branch = unit; else r.unit = unit;
          r.updatedBy = u.username; r.updatedAt = nowIso(); n++;
        });
        if (n) { s.version += 1; s.updatedAt = nowIso(); s.updatedBy = u.username; writeStore(); }
      } else throw httpErr(400, 'Unknown list');
      audit(u.username, [{ table: 'units', op: 'assign', key: t + ' -> ' + unit, count: n }]);
      return sendJson(res, 200, { assigned: n });
    }
    if (op === 'user' && req.method === 'POST') {
      const b = await jsonBody(req), list = loadUsers().users, rec = list.find((x) => x.id === b.id);
      if (!rec) throw httpErr(404, 'User not found');
      rec.units = (Array.isArray(b.units) ? b.units : []).map(U.canon).filter((x, i, a) => x && U.LIST.indexOf(x) >= 0 && a.indexOf(x) === i);
      saveUsers();
      audit(u.username, [{ op: 'user-units', key: rec.username, units: rec.units.join(', ') || 'all' }]);
      return sendJson(res, 200, { id: rec.id, units: rec.units });
    }
    if (op === 'users' && req.method === 'GET') return sendJson(res, 200, { users: loadUsers().users.map((x) => ({ id: x.id, units: Array.isArray(x.units) ? x.units : [] })) });
    return sendJson(res, 405, { error: 'Unknown request' });
  }
  return { view, filter, visible, stamp, api, attach, unitsOfRecord, U };
};
