const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { execFile } = require('child_process');

const ROOT = __dirname;
const PORT = parseInt(process.argv[2] || process.env.PORT || '8080', 10);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const DATA_FILE = path.join(DATA_DIR, 'rfq-data.json');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const AUDIT = path.join(DATA_DIR, 'audit.log');
const SESSION_HOURS = parseFloat(process.env.SESSION_HOURS || '10');
const MAX_BODY = 40 * 1024 * 1024;
const COOKIE = 'rfq_sid';
const BASE_PRICE_DEFAULTS = require(path.join(ROOT, 'templates', 'base-price-master-defaults.json')).parameters;

const TABLES = ['customers', 'rm', 'bop', 'usage', 'prices', 'rfqs', 'iis', 'iisSpec', 'tracker', 'trackerFmt', 'lpp', 'uploads', 'bomdocs'];
const BUILD = '2026.12.10-plasma-hole-layer';
const NATURAL_KEY = { customers: 'name', rm: 'code', bop: 'code', iis: 'iisNo', iisSpec: 'code', tracker: 'key', trackerFmt: 'key', lpp: 'item', uploads: 'hash' };
const IIS_FINAL = ['Accepted', 'Accepted under deviation', 'Rejected'];
const ROLES = ['admin', 'approver', 'estimator', 'viewer'];
const NEEDS_APPROVAL = ['Submitted', 'Negotiation', 'Won', 'Lost'];
const APPROVAL_ONLY = ['Pending approval', 'Approved', 'Rejected'];
const PUBLIC = new Set(['/login.html', '/css/app.css', '/css/login.css', '/css/logo.png', '/js/theme.js', '/js/login.js']);

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.pdf': 'application/pdf',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/* ---------------- files ---------------- */
function atomicWrite(file, obj) { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(obj, null, file === USERS_FILE ? 1 : 0)); fs.renameSync(tmp, file); }
function audit(user, entries) {
  if (!entries.length) return;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const at = new Date().toISOString();
  fs.appendFileSync(AUDIT, entries.map((e) => JSON.stringify(Object.assign({ at, user }, e))).join('\n') + '\n');
}

/* ---------------- users & passwords ---------------- */
let users = null;
function hashPw(pw, salt) { salt = salt || crypto.randomBytes(16).toString('hex'); return { salt, hash: crypto.scryptSync(String(pw), salt, 64).toString('hex') }; }
function checkPw(u, pw) { const h = crypto.scryptSync(String(pw), u.salt, 64); const ref = Buffer.from(u.hash, 'hex'); return ref.length === h.length && crypto.timingSafeEqual(ref, h); }
const uname = (s) => String(s || '').trim().toLowerCase();
function loadUsers() {
  if (users) return users;
  try { users = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw e; users = { users: [] }; }
  if (!users.users.length) {
    const pw = process.env.INITIAL_ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64').replace(/[+/=]/g, '').slice(0, 10);
    const h = hashPw(pw);
    if (!process.env.INITIAL_ADMIN_PASSWORD) {
      try { fs.writeFileSync(path.join(DATA_DIR, 'FIRST-ADMIN-PASSWORD.txt'), 'User ID: Admin\r\nPassword: ' + pw + '\r\nSign in, change the password (menu at top right), then delete this file.\r\n'); } catch (e) { /* folder not writable */ }
      console.log('First administrator password: ' + pw + '  (also in ' + path.join(DATA_DIR, 'FIRST-ADMIN-PASSWORD.txt') + ')');
    }
    users.users.push({ id: crypto.randomUUID(), username: 'Admin', name: 'Admin', role: 'admin', limit: null, active: true, salt: h.salt, hash: h.hash, created: new Date().toISOString(), defaultPassword: true });
    atomicWrite(USERS_FILE, users);
    console.log('Created the first administrator: user "Admin". Change its password after signing in.');
  }
  return users;
}
const publicUser = (u) => ({ id: u.id, username: u.username, name: u.name || u.username, role: u.role, limit: u.limit == null ? null : u.limit, active: u.active !== false, email: u.email || '', created: u.created, lastLogin: u.lastLogin || null, defaultPassword: !!u.defaultPassword, permissions: { base_price_master_edit: !!(u.permissions && u.permissions.base_price_master_edit) } });
const canEditBasePrice = (u) => !!u && (u.role === 'admin' || u.role === 'estimator' || !!(u.permissions && u.permissions.base_price_master_edit));
const findUser = (name) => loadUsers().users.find((u) => uname(u.username) === uname(name));

/* ---------------- sessions & login throttling ---------------- */
const sessions = new Map(); // token -> {userId, expires}
const fails = new Map();    // key -> {n, until}
function newSession(u) { const t = crypto.randomBytes(32).toString('hex'); sessions.set(t, { userId: u.id, expires: Date.now() + SESSION_HOURS * 3600e3 }); return t; }
function cookieOf(req) { const m = String(req.headers.cookie || '').match(new RegExp('(?:^|;\\s*)' + COOKIE + '=([a-f0-9]{64})')); return m ? m[1] : null; }
function sessionUser(req) {
  const t = cookieOf(req); if (!t) return null;
  const s = sessions.get(t); if (!s || s.expires < Date.now()) { sessions.delete(t); return null; }
  const u = loadUsers().users.find((x) => x.id === s.userId && x.active !== false);
  if (!u) { sessions.delete(t); return null; }
  s.expires = Date.now() + SESSION_HOURS * 3600e3; // sliding expiry while in use
  return u;
}
const secure = (req) => req.socket.encrypted || /https/i.test(req.headers['x-forwarded-proto'] || '') || req.headers['x-arr-ssl'] != null;
const setCookie = (req, res, t, maxAge) => res.setHeader('Set-Cookie', COOKIE + '=' + t + '; Path=/; HttpOnly; SameSite=Lax' + (secure(req) ? '; Secure' : '') + '; Max-Age=' + maxAge);
const clientIp = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
function throttled(key) { const f = fails.get(key); return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 60000) : 0; }
function failed(key, max, mins) { const f = fails.get(key) || { n: 0, until: 0 }; f.n++; if (f.n >= max) { f.until = Date.now() + mins * 60000; f.n = 0; } fails.set(key, f); }
setInterval(() => { const now = Date.now(); sessions.forEach((s, t) => { if (s.expires < now) sessions.delete(t); }); fails.forEach((f, k) => { if (f.until < now && !f.n) fails.delete(k); }); }, 600000).unref();

/* ---------------- shared data ---------------- */
let store = null;
function loadStore() {
  if (store) return store;
  try { store = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw e; store = { version: 0, updatedAt: null, data: { seeded: false } }; }
  TABLES.forEach((t) => { if (!Array.isArray(store.data[t])) store.data[t] = []; });
  // One-time load of last purchase prices shipped with this build (templates/lpp-seed.json, from the SAP register).
  if (!Array.isArray(store.data.lpp) || (!store.data.lpp.length && !store.lppSeeded)) {
    try {
      const seed = JSON.parse(fs.readFileSync(path.join(ROOT, 'templates', 'lpp-seed.json'), 'utf8'));
      if (Array.isArray(seed.lpp) && seed.lpp.length) {
        const now = nowIso(); store.data.lpp = seed.lpp.map((r) => Object.assign({}, r, { createdBy: 'System (SAP register seed)', updatedBy: 'System (SAP register seed)', updatedAt: now }));
        store.lppSeeded = seed.source || true; store.version = Number(store.version || 0) + 1; store.updatedAt = now; writeStore();
        console.log('Loaded last purchase prices: ' + store.data.lpp.length + ' items from ' + (seed.source || 'seed'));
      }
    } catch (e) { if (e.code !== 'ENOENT') console.log('Last purchase price seed not loaded: ' + e.message); }
  }
  // One-time load of the RFQ tracker workbook shipped with this build (templates/tracker-seed.json).
  // Runs only while the tracker is empty; afterwards the tracker is maintained in the app.
  if (!store.data.tracker.length && !store.trackerSeeded) {
    try {
      const seed = JSON.parse(fs.readFileSync(path.join(ROOT, 'templates', 'tracker-seed.json'), 'utf8'));
      if (Array.isArray(seed.tracker) && seed.tracker.length) {
        const now = nowIso();
        store.data.trackerFmt = (seed.trackerFmt || []).map((f) => Object.assign({}, f, { createdBy: 'System (tracker seed)', updatedBy: 'System (tracker seed)', updatedAt: now }));
        store.data.tracker = seed.tracker.map((r) => Object.assign({}, r, { createdBy: 'System (tracker seed)', updatedBy: 'System (tracker seed)', updatedAt: now }));
        store.trackerSeeded = seed.source || true; store.version = Number(store.version || 0) + 1; store.updatedAt = now; store.updatedBy = 'System (tracker seed)';
        writeStore(); console.log('Loaded RFQ tracker seed: ' + store.data.tracker.length + ' enquiries in ' + store.data.trackerFmt.length + ' registers');
      }
    } catch (e) { if (e.code !== 'ENOENT') console.log('Tracker seed not loaded: ' + e.message); }
  }
  // One-time seed. Existing database values are always retained.
  if (!Array.isArray(store.data.basePrice) || !store.data.basePrice.length) {
    store.data.basePrice = BASE_PRICE_DEFAULTS.map((r) => Object.assign({ id: r.parameterName, createdAt: nowIso(), updatedAt: nowIso(), updatedBy: 'System defaults', version: 1 }, r));
    store.basePriceVersion = store.basePriceVersion || 1;
    store.basePriceHistory = Array.isArray(store.basePriceHistory) ? store.basePriceHistory : [];
    store.version = Number(store.version || 0) + 1;
    store.updatedAt = nowIso(); store.updatedBy = 'System defaults';
    writeStore();
  }
  if (!Array.isArray(store.basePriceHistory)) store.basePriceHistory = [];
  if (!store.basePriceVersion) store.basePriceVersion = 1;
  return store;
}
function writeStore() {
  atomicWrite(DATA_FILE, store);
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const bk = path.join(BACKUP_DIR, 'rfq-data-' + new Date().toISOString().slice(0, 10) + '.json');
  if (!fs.existsSync(bk)) {
    fs.copyFileSync(DATA_FILE, bk);
    const old = fs.readdirSync(BACKUP_DIR).filter((f) => /^rfq-data-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
    old.slice(0, Math.max(0, old.length - 60)).forEach((f) => fs.unlinkSync(path.join(BACKUP_DIR, f)));
  }
}
const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const label = (r) => r.rfqNo || r.iisNo || r.enqNo || r.sheetName || r.name || r.code || r.partNo || r.id;
const lotValue = (r) => r.lotTotal != null ? Number(r.lotTotal) : (Number(r.price != null ? r.price : r.total) || 0) * (Number(r.lot) || 1);
const nowIso = () => new Date().toISOString();

/* Approval state belongs to the server: the browser can never mark its own quotation approved. */
function guardRfq(prev, rec, user, notes) {
  rec.approval = prev ? prev.approval : undefined;
  if (!prev) { if (APPROVAL_ONLY.concat(NEEDS_APPROVAL).indexOf(rec.status) >= 0) rec.status = 'Quoted'; return rec; }
  const ap = prev.approval || {};
  if (rec.status !== prev.status) {
    if (APPROVAL_ONLY.indexOf(rec.status) >= 0) { rec.status = prev.status; notes.push(rec.rfqNo + ': approval statuses are set by the approval buttons'); }
    else if (NEEDS_APPROVAL.indexOf(rec.status) >= 0 && ap.state !== 'approved') { rec.status = prev.status; notes.push(rec.rfqNo + ': approve the quotation before marking it ' + rec.status); }
  }
  // price changed after approval or while pending -> approval no longer valid
  if ((ap.state === 'approved' || ap.state === 'pending') && Math.round(lotValue(rec)) !== Math.round(ap.amount || 0)) {
    rec.approval = Object.assign({}, ap, { state: 'none', trail: (ap.trail || []).concat([{ at: nowIso(), by: user.username, action: 'reset', comment: 'Price changed from Rs ' + Math.round(ap.amount || 0) + ' to Rs ' + Math.round(lotValue(rec)) + '; approval needed again' }]) });
    if (APPROVAL_ONLY.indexOf(rec.status) >= 0 || NEEDS_APPROVAL.indexOf(rec.status) >= 0) rec.status = 'Quoted';
    notes.push(rec.rfqNo + ': price changed, approval must be requested again');
  }
  return rec;
}
/* IIS decisions belong to QA: only approvers / administrators can accept or reject a receipt, and a decided IIS is locked. */
function guardIis(prev, rec, user, notes) {
  const qa = user.role === 'admin' || user.role === 'approver';
  if (prev && prev.locked && user.role !== 'admin') { notes.push((prev.iisNo || 'IIS') + ': already decided and locked; only an administrator can change it'); return prev; }
  const before = prev ? prev.decision || 'Pending' : 'Pending', after = rec.decision || 'Pending';
  rec.decidedBy = prev ? prev.decidedBy : undefined; rec.decidedName = prev ? prev.decidedName : undefined; rec.decidedAt = prev ? prev.decidedAt : undefined; rec.locked = prev ? !!prev.locked : false;
  if (after !== before) {
    if (IIS_FINAL.indexOf(after) >= 0 && !qa) { rec.decision = before; notes.push((rec.iisNo || 'IIS') + ': only an approver or administrator (QA) can set ' + after); }
    else if (IIS_FINAL.indexOf(after) >= 0) {
      if (after === 'Rejected' && !String(rec.ncrNo || '').trim()) { rec.decision = before; notes.push((rec.iisNo || 'IIS') + ': enter an NCR number before rejecting'); }
      else if (after === 'Accepted under deviation' && !String(rec.remarks || '').trim()) { rec.decision = before; notes.push((rec.iisNo || 'IIS') + ': write the deviation in Remarks before accepting under deviation'); }
      else { rec.decidedBy = user.username; rec.decidedName = user.name || user.username; rec.decidedAt = nowIso(); rec.locked = true; }
    } else { rec.decidedBy = undefined; rec.decidedName = undefined; rec.decidedAt = undefined; rec.locked = false; }
  }
  return rec;
}
function applyChanges(changes, user, seeded, view) {
  const s = loadStore(), now = nowIso(), log = [], notes = [];
  const canMasters = user.role === 'admin' || user.role === 'approver';
  TABLES.forEach((t) => {
    const c = changes && changes[t]; if (!c) return;
    if (t === 'bomdocs') return; // BOM document register is numbered and written only by /api/bomdoc
    const existingPriceRowsOnly = user.role === 'estimator' && (t === 'rm' || t === 'bop');
    if ((t === 'rm' || t === 'bop' || t === 'iisSpec' || t === 'lpp') && !canMasters && !existingPriceRowsOnly) { if ((c.upsert || []).length || (c.delete || []).length) notes.push('Only approvers and administrators can change ' + (t === 'rm' ? 'raw-material rates' : t === 'bop' ? 'BOP rates' : t === 'lpp' ? 'last purchase prices (load the SAP register)' : 'the IIS specification master')); return; }
    if (t === 'lpp' && (c.upsert || []).some((r) => r && r.src !== 'import')) { notes.push('Last purchase prices come only from the SAP register import and cannot be edited'); c.upsert = (c.upsert || []).filter((r) => r && r.src === 'import'); }
    const list = s.data[t];
    (Array.isArray(c.delete) ? c.delete : []).forEach((id) => {
      const i = list.findIndex((r) => r.id === id); if (i < 0) return;
      if (!UNITSRV.visible(t, list[i], s, view)) return;      // a record of another unit
      if (existingPriceRowsOnly) { notes.push('Only approvers and administrators can delete pricing master records.'); return; }
      if (t === 'rfqs' && user.role !== 'admin' && list[i].createdBy !== user.username) { notes.push('Only the creator or an administrator can delete ' + label(list[i])); return; }
      if (t === 'iis' && user.role !== 'admin' && (list[i].locked || list[i].createdBy !== user.username)) { notes.push('Only the creator (before the QA decision) or an administrator can delete ' + label(list[i])); return; }
      if ((t === 'tracker' || t === 'trackerFmt') && !canMasters && list[i].createdBy !== user.username) { notes.push('Only the creator, an approver or an administrator can delete ' + label(list[i])); return; }
      if (t !== 'usage' && t !== 'prices') log.push({ table: t, op: 'delete', id, key: label(list[i]) });
      list.splice(i, 1);
    });
    const ups = Array.isArray(c.upsert) ? c.upsert : [], bulk = ups.length > 50, k = NATURAL_KEY[t];
    let byId = null, byKey = null;
    if (bulk) { byId = new Map(); byKey = new Map(); list.forEach((r, j) => { byId.set(r.id, j); if (k && norm(r[k])) byKey.set(norm(r[k]), j); }); }
    let bulkAdd = 0, bulkUpd = 0;
    ups.forEach((rec) => {
      if (!rec || typeof rec !== 'object' || !rec.id) return;
      let i = bulk ? (byId.has(rec.id) ? byId.get(rec.id) : -1) : list.findIndex((r) => r.id === rec.id);
      if (i < 0 && k && norm(rec[k])) i = bulk ? (byKey.has(norm(rec[k])) ? byKey.get(norm(rec[k])) : -1) : list.findIndex((r) => norm(r[k]) === norm(rec[k]));
      if (i < 0 && existingPriceRowsOnly) { notes.push('Only approvers and administrators can add pricing master records.'); return; }
      if (i >= 0 && !UNITSRV.visible(t, list[i], s, view)) { notes.push(label(list[i]) + ' belongs to another unit and was not changed'); return; }
      let out = Object.assign({}, rec, { updatedBy: user.username, updatedAt: now });
      if ((t === 'rm' || t === 'bop') && i >= 0 && out.source === 'Base price template' && list[i].source === 'Base price template' &&
          (out.rate !== list[i].rate || (t === 'rm' && out.vehicle !== list[i].vehicle))) {
        const baseRate = s.data.basePrice.find((r) => r.parameterName === out.code);
        const vehicle = s.data.basePrice.find((r) => r.parameterName === 'R_VEH');
        const followsBase = baseRate && out.rate != null && Number(out.rate) === Number(baseRate.rate) &&
          (t !== 'rm' || (vehicle && out.vehicle != null && Number(out.vehicle) === Number(vehicle.rate)));
        if (!followsBase) out.source = 'Manual master override';
      }
      if (t === 'rfqs') out = guardRfq(i >= 0 ? list[i] : null, out, user, notes);
      if (t === 'iis') out = guardIis(i >= 0 ? list[i] : null, out, user, notes);
      if (!UNITSRV.stamp(t, out, i >= 0 ? list[i] : null, s, view, notes)) return;
      const quiet = t === 'usage' || t === 'prices' || bulk;
      if (i >= 0) { out.id = list[i].id; out.createdBy = list[i].createdBy || out.createdBy; list[i] = out; bulkUpd++; if (!quiet) log.push({ table: t, op: 'update', id: out.id, key: label(out) }); }
      else { out.createdBy = user.username; list.push(out); bulkAdd++; if (bulk) { byId.set(out.id, list.length - 1); if (k && norm(out[k])) byKey.set(norm(out[k]), list.length - 1); } if (!quiet) log.push({ table: t, op: 'add', id: out.id, key: label(out) }); }
    });
    if (bulk && t !== 'usage' && t !== 'prices') log.push({ table: t, op: 'bulk', id: '-', key: bulkAdd + ' added, ' + bulkUpd + ' updated' });
  });
  if (seeded && canMasters) s.data.seeded = true;
  s.version += 1; s.updatedAt = now; s.updatedBy = user.username;
  writeStore(); audit(user.username, log);
  return { s, notes };
}
function approval(body, user) {
  const s = loadStore(), r = s.data.rfqs.find((x) => x.id === body.id);
  if (!r) throw httpErr(404, 'RFQ not found');
  const ap = r.approval || { state: 'none', trail: [] }, act = String(body.action || ''), comment = String(body.comment || '').slice(0, 1000), amt = lotValue(r);
  const step = (action, extra) => { r.approval = Object.assign({}, ap, extra, { trail: (ap.trail || []).concat([{ at: nowIso(), by: user.username, name: user.name || user.username, action, comment, amount: amt }]) }); };
  if (act === 'request') {
    if (user.role === 'viewer') throw httpErr(403, 'Viewers cannot send quotations for approval');
    if (ap.state === 'pending') throw httpErr(409, 'Already waiting for approval');
    if (!(amt > 0)) throw httpErr(400, 'Price the quotation before sending it for approval');
    step('requested', { state: 'pending', requestedBy: user.username, requestedName: user.name || user.username, requestedAt: nowIso(), amount: amt, note: comment, decidedBy: null, decidedAt: null, decisionComment: '' });
    r.status = 'Pending approval';
  } else if (act === 'approve' || act === 'reject') {
    if (user.role !== 'admin' && user.role !== 'approver') throw httpErr(403, 'Only approvers can approve or reject');
    if (ap.state !== 'pending') throw httpErr(409, 'This quotation is not waiting for approval');
    if (user.role !== 'admin' && uname(ap.requestedBy) === uname(user.username)) throw httpErr(403, 'You cannot approve your own quotation; another approver or an administrator must');
    if (act === 'approve' && user.role !== 'admin' && user.limit != null && amt > Number(user.limit)) throw httpErr(403, 'Rs ' + Math.round(amt).toLocaleString('en-IN') + ' is above your approval limit of Rs ' + Number(user.limit).toLocaleString('en-IN') + '; an administrator must approve');
    if (act === 'reject' && !comment.trim()) throw httpErr(400, 'Give a reason for rejecting');
    step(act === 'approve' ? 'approved' : 'rejected', { state: act === 'approve' ? 'approved' : 'rejected', decidedBy: user.username, decidedName: user.name || user.username, decidedAt: nowIso(), decisionComment: comment, amount: amt });
    r.status = act === 'approve' ? 'Approved' : 'Rejected';
  } else if (act === 'recall') {
    if (ap.state !== 'pending') throw httpErr(409, 'Nothing to recall');
    if (user.role !== 'admin' && uname(ap.requestedBy) !== uname(user.username)) throw httpErr(403, 'Only the requester or an administrator can recall');
    step('recalled', { state: 'none' }); r.status = 'Quoted';
  } else throw httpErr(400, 'Unknown action');
  r.statusDate = new Date().toISOString().slice(0, 10); r.statusBy = user.username; r.updatedBy = user.username; r.updatedAt = nowIso();
  r.history = (r.history || []).concat([{ date: r.statusDate, event: 'approval: ' + act, by: user.username }]).slice(-30);
  s.version += 1; s.updatedAt = nowIso(); s.updatedBy = user.username;
  writeStore(); audit(user.username, [{ table: 'rfqs', op: 'approval-' + act, id: r.id, key: r.rfqNo, amount: Math.round(amt), comment }]);
  return s;
}

/* ---------------- request helpers ---------------- */
function httpErr(code, msg) { return Object.assign(new Error(msg), { code }); }
function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { reject(httpErr(413, 'Request too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(httpErr(413, 'File is larger than ' + Math.round(limit / 1048576) + ' MB')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
/* Attachments (customer RFQ e-mails, drawings, specifications) are kept in DATA_DIR/attachments/<id>/ */
const ATT_DIR = path.join(DATA_DIR, 'attachments');
const ATT_MAX = 25 * 1024 * 1024;
const DRAWING_MAX = 100 * 1024 * 1024; // drawing PDFs uploaded on the RFQ screen
const ATT_EXT = /\.(msg|eml|pdf|xlsx|xlsm|xls|csv|docx|doc|pptx|txt|zip|7z|rar|png|jpe?g|gif|bmp|tiff?|dwg|dxf|step|stp|igs|iges|x_t|sldprt|sldasm|prt)$/i;
const ATT_TYPES = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.txt': 'text/plain; charset=utf-8', '.eml': 'message/rfc822', '.msg': 'application/vnd.ms-outlook', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
async function attachApi(req, res, user) {
  const q = new URL(req.url, 'http://x').searchParams, fid = String(q.get('fid') || '');
  if (req.method === 'POST') {
    if (user.role === 'viewer') return sendJson(res, 403, { error: 'Your user is read-only.' });
    if (!/octet-stream/i.test(req.headers['content-type'] || '')) return sendJson(res, 415, { error: 'File upload expected' });
    const name = path.basename(String(q.get('name') || '')).replace(/[\u0000-\u001f<>:"|?*\\/]+/g, '_').slice(0, 180);
    if (!name || !ATT_EXT.test(name)) return sendJson(res, 400, { error: 'File type not allowed: ' + (name || '(no name)') + '. Allowed: e-mail (.msg, .eml), PDF, Office, images, CAD (.dwg, .dxf, .step, .igs), zip.' });
    const buf = await readRaw(req, /^drawing/.test(String(q.get('rec') || '')) ? DRAWING_MAX : ATT_MAX);
    const id = crypto.randomUUID(), dir = path.join(ATT_DIR, id);
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'file.bin'), buf);
    const meta = { fid: id, name, size: buf.length, by: user.username, at: nowIso(), rec: String(q.get('rec') || '').slice(0, 60) };
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta));
    audit(user.username, [{ table: 'attachments', op: 'upload', id, key: name + ' (' + buf.length + ' bytes)' }]);
    return sendJson(res, 200, meta);
  }
  if (!/^[0-9a-f-]{36}$/.test(fid)) return sendJson(res, 400, { error: 'Bad attachment id' });
  const dir = path.join(ATT_DIR, fid);
  let meta; try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')); } catch (e) { return sendJson(res, 404, { error: 'Attachment not found' }); }
  if (req.method === 'GET') {
    const ext = path.extname(meta.name).toLowerCase(), inline = q.get('view') === '1' && /^\.(pdf|png|jpe?g|gif|txt)$/.test(ext);
    res.writeHead(200, { 'Content-Type': ATT_TYPES[ext] || 'application/octet-stream', 'Content-Length': meta.size, 'Content-Disposition': (inline ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(meta.name), 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store', 'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox" });
    return fs.createReadStream(path.join(dir, 'file.bin')).pipe(res);
  }
  if (req.method === 'DELETE') {
    if (user.role === 'viewer' || (user.role === 'estimator' && meta.by !== user.username)) return sendJson(res, 403, { error: 'Only the person who attached the file, an approver or an administrator can remove it.' });
    fs.rmSync(dir, { recursive: true, force: true });
    audit(user.username, [{ table: 'attachments', op: 'delete', id: fid, key: meta.name }]);
    return sendJson(res, 200, { ok: true });
  }
  return sendJson(res, 405, { error: 'Method not allowed' });
}
/* BOM documents: every generated quotation / BOM workbook gets the next number of its branch's series for the
   financial year (April-March), e.g. U1/BOM/2026-27/0001, and is kept in
   DATA_DIR/bom-documents/<branch>/<financial year>/<number> <file name>.xlsx. */
const BOMDOC_DIR = path.join(DATA_DIR, 'bom-documents');
const BOMDOC_MAX = 40 * 1024 * 1024;
function branchCode(b) {
  const t = String(b || '').toUpperCase().trim(), m = t.match(/^UNIT\s*(\d+)$/);
  if (m) return 'U' + m[1];
  const m2 = t.match(/^UNIT\s*(\d+[A-Z])$/); if (m2) return 'U' + m2[1];   // UNIT 2A -> U2A (not U2)
  if (/ADDITIVE/.test(t)) return 'AM';
  return (t.match(/[A-Z0-9]+/g) || ['BR']).map((w) => /^\d+$/.test(w) ? w : w[0]).join('').slice(0, 6) || 'BR';
}
function finYear(d) { const y = d.getFullYear(), m = d.getMonth(); const s = m >= 3 ? y : y - 1; return s + '-' + String((s + 1) % 100).padStart(2, '0'); }
const safeSeg = (x) => String(x || '').replace(/[\u0000-\u001f<>:"|?*\\/]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 120) || 'x';
async function bomdocApi(req, res, user) {
  const q = new URL(req.url, 'http://x').searchParams, s = loadStore();
  if (req.method === 'POST') {
    if (user.role === 'viewer') return sendJson(res, 403, { error: 'Your user is read-only.' });
    if (!/octet-stream/i.test(req.headers['content-type'] || '')) return sendJson(res, 415, { error: 'File upload expected' });
    const branch = String(q.get('branch') || '').trim().toUpperCase().slice(0, 40);
    if (!branch) return sendJson(res, 400, { error: 'Choose the branch (unit) for this BOM document.' });
    if (!user.view.mayUse(UNITSRV.U.unitsOf(branch))) return sendJson(res, 403, { error: UNITSRV.U.label(branch) + ' is not one of your units.' });
    const name = path.basename(String(q.get('name') || 'BOM.xlsx')).replace(/[\u0000-\u001f<>:"|?*\\/]+/g, '_').slice(0, 150);
    if (!/\.xlsx$/i.test(name)) return sendJson(res, 400, { error: 'Only .xlsx BOM documents are stored.' });
    const buf = await readRaw(req, BOMDOC_MAX);
    const fy = finYear(new Date()), code = branchCode(branch);
    const seq = s.data.bomdocs.filter((d) => d.branch === branch && d.fy === fy).reduce((m, d) => Math.max(m, Number(d.seq) || 0), 0) + 1;
    const docNo = code + '/BOM/' + fy + '/' + String(seq).padStart(4, '0');
    const dir = path.join(BOMDOC_DIR, safeSeg(branch), fy), fileName = docNo.replace(/\//g, '-') + ' ' + name;
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, fileName), buf);
    const rec = { id: crypto.randomUUID(), docNo, branch, branchCode: code, fy, seq, fileName, file: path.join(safeSeg(branch), fy, fileName), size: buf.length,
      rfqNo: String(q.get('rfqNo') || '').slice(0, 60), quoteNo: String(q.get('quoteNo') || '').slice(0, 60), amend: String(q.get('amend') || '').slice(0, 10),
      customer: String(q.get('customer') || '').slice(0, 120), drgNo: String(q.get('drgNo') || '').slice(0, 80), by: user.username, byName: user.name || user.username, at: nowIso(), createdBy: user.username };
    s.data.bomdocs.push(rec); s.version += 1; s.updatedAt = nowIso(); s.updatedBy = user.username; writeStore();
    audit(user.username, [{ table: 'bomdocs', op: 'add', id: rec.id, key: docNo + ' ' + name }]);
    return sendJson(res, 200, { doc: rec, version: s.version, data: UNITSRV.filter(user.view, s.data) });
  }
  if (req.method === 'GET') {
    const id = String(q.get('id') || ''), d = s.data.bomdocs.find((x) => x.id === id);
    if (!d) return sendJson(res, 404, { error: 'BOM document not found' });
    if (!UNITSRV.visible('bomdocs', d, s, user.view)) return sendJson(res, 404, { error: 'BOM document not found in your unit' });
    const full = path.join(BOMDOC_DIR, d.file);
    if (!full.startsWith(BOMDOC_DIR + path.sep) || !fs.existsSync(full)) return sendJson(res, 404, { error: 'The stored file for ' + d.docNo + ' is missing.' });
    res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(d.fileName), 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' });
    return fs.createReadStream(full).pipe(res);
  }
  return sendJson(res, 405, { error: 'Method not allowed' });
}
async function jsonBody(req) {
  if (!/json/i.test(req.headers['content-type'] || '')) throw httpErr(415, 'JSON expected'); // also blocks cross-site form posts
  try { return JSON.parse((await readBody(req)) || '{}'); } catch (e) { if (e.code) throw e; throw httpErr(400, 'Bad JSON'); }
}
const me = (u) => Object.assign(publicUser(u), { shared: true, canEditBasePrice: canEditBasePrice(u) });

async function api(req, res, rel) {
  try {
    // IIS setup checks this route before sign-in. It exposes only the API version.
    if (rel === '/api/drawset' && req.method === 'GET' && new URL(req.url, 'http://x').searchParams.get('op') === 'version') {
      return sendJson(res, 200, { protocol: DRAWSETS.protocol, measurementVersion: DRAWSETS.measurementVersion });
    }
    if (rel === '/api/login' && req.method === 'POST') {
      const b = await jsonBody(req), ip = clientIp(req), key = 'u:' + uname(b.username);
      const wait = Math.max(throttled(key), throttled('ip:' + ip));
      if (wait) return sendJson(res, 429, { error: 'Too many failed attempts. Try again in ' + wait + ' minute' + (wait === 1 ? '' : 's') + '.' });
      const u = findUser(b.username);
      if (!u || u.active === false || !checkPw(u, b.password || '')) {
        failed(key, 5, 5); failed('ip:' + ip, 20, 15);
        audit(String(b.username || '').slice(0, 60), [{ op: 'login-failed', ip }]);
        return sendJson(res, 401, { error: 'User ID or password is not correct.' });
      }
      fails.delete(key);
      u.lastLogin = nowIso(); atomicWrite(USERS_FILE, users);
      setCookie(req, res, newSession(u), Math.round(SESSION_HOURS * 3600));
      audit(u.username, [{ op: 'login', ip }]);
      return sendJson(res, 200, { user: me(u) });
    }
    if (rel === '/api/logout' && req.method === 'POST') {
      const t = cookieOf(req); if (t) sessions.delete(t);
      setCookie(req, res, '', 0); return sendJson(res, 200, { ok: true });
    }
    const u = sessionUser(req);
    if (!u) return sendJson(res, 401, { error: 'Please sign in.' });
    const user = publicUser(u);
    user.view = UNITSRV.view(req, u);       // the unit chosen in the header and the units this user may see
    if (rel === '/api/convert-dwg' && req.method === 'POST') {
      const converter = process.env.ODA_FILE_CONVERTER;
      if (!converter) throw httpErr(501, 'DWG conversion is not configured. Install ODA File Converter and set ODA_FILE_CONVERTER to its executable path, or upload a PDF/DXF/STEP file.');
      const b = await jsonBody(req), name = String(b.fileName || 'drawing.dwg');
      if (!/\.dwg$/i.test(name) || typeof b.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(b.data)) throw httpErr(400, 'A valid DWG file is required.');
      if (b.data.length > 38 * 1024 * 1024) throw httpErr(413, 'DWG file is too large for conversion.');
      const bytes = Buffer.from(b.data, 'base64');
      if (!bytes.length || bytes.length > 28 * 1024 * 1024) throw httpErr(413, 'DWG file is empty or exceeds the 28 MB limit.');
      const job = fs.mkdtempSync(path.join(os.tmpdir(), 'quotation-dwg-'));
      const input = path.join(job, 'in'), output = path.join(job, 'out');
      fs.mkdirSync(input); fs.mkdirSync(output);
      try {
        fs.writeFileSync(path.join(input, 'drawing.dwg'), bytes, { flag: 'wx', mode: 0o600 });
        await new Promise((resolve, reject) => execFile(converter, [input, output, 'ACAD2018', 'DXF', '0', '1', '*.dwg'], { windowsHide: true, timeout: 120000, maxBuffer: 1024 * 1024 }, (err) => err ? reject(httpErr(422, 'DWG conversion failed. Check that ODA_FILE_CONVERTER points to a working ODA File Converter installation.')) : resolve()));
        const converted = path.join(output, 'drawing.dxf');
        if (!fs.existsSync(converted)) throw httpErr(422, 'DWG converter completed without producing a DXF file.');
        const dxf = fs.readFileSync(converted);
        if (!dxf.length || dxf.length > 32 * 1024 * 1024) throw httpErr(422, 'Converted DXF is empty or too large to process.');
        return sendJson(res, 200, { dxf: dxf.toString('base64') });
      } finally { fs.rmSync(job, { recursive: true, force: true }); }
    }
    if (rel === '/api/attach') return await attachApi(req, res, user);
    if (rel === '/api/bomdoc') return await bomdocApi(req, res, user);
    if (rel === '/api/drawset') return await DRAWSETS.handle(req, res, user);
    if (rel === '/api/machining') return await MACHINING.handle(req, res, user);
    if (rel === '/api/units') return await UNITSRV.api(req, res, u);
    if (rel === '/api/whoami' && req.method === 'GET') return sendJson(res, 200, Object.assign(me(u), { user: user.name, login: user.username, build: BUILD, tables: TABLES }));
    if (rel === '/api/base-price' && req.method === 'GET') {
      const s = loadStore();
      return sendJson(res, 200, { rows: s.data.basePrice, version: s.basePriceVersion });
    }
    if (rel === '/api/base-price/history' && req.method === 'GET') {
      if (!canEditBasePrice(u)) return sendJson(res, 403, { error: 'Base Price Master history is restricted to authorized pricing editors.' });
      const s = loadStore(), key = String(new URL(req.url, 'http://x').searchParams.get('parameterName') || '');
      const history = s.basePriceHistory.filter((x) => !key || x.parameterName === key).slice().reverse();
      return sendJson(res, 200, { history: history, version: s.basePriceVersion });
    }
    if (rel === '/api/base-price' && req.method === 'POST') {
      if (!canEditBasePrice(u)) return sendJson(res, 403, { error: 'You do not have base_price_master_edit permission.' });
      const b = await jsonBody(req), reason = String(b.reason || '').trim(), updates = Array.isArray(b.updates) ? b.updates : [];
      if (reason.length < 3 || reason.length > 500) throw httpErr(400, 'Enter a change reason of 3 to 500 characters.');
      if (!updates.length) throw httpErr(400, 'There are no Base Price Master changes to save.');
      const s = loadStore(), seen = new Set(), pending = [];
      updates.forEach((x) => {
        const key = String(x && x.parameterName || '').trim(), rec = s.data.basePrice.find((r) => r.parameterName === key);
        if (!rec) throw httpErr(400, 'Unknown Base Price parameter: ' + key);
        if (seen.has(key)) throw httpErr(400, 'Duplicate Base Price parameter: ' + key);
        seen.add(key);
        const value = x.rate === '' || x.rate == null ? NaN : Number(x.rate);
        if (!Number.isFinite(value) || value < 0 || value > 1000000000) throw httpErr(400, 'Enter a valid non-negative value for ' + key + '.');
        if (rec.unit === '%' && value > 1) throw httpErr(400, key + ' is stored as a decimal percentage from 0 to 1.');
        if (String(value).replace(/^-/, '').split('.')[1] && String(value).replace(/^-/, '').split('.')[1].length > 8) throw httpErr(400, key + ' supports up to 8 decimal places.');
        if (value !== Number(rec.rate)) pending.push({ rec: rec, value: value });
      });
      if (!pending.length) return sendJson(res, 200, { rows: s.data.basePrice, version: s.basePriceVersion, unchanged: true });
      const at = nowIso(), version = s.basePriceVersion + 1, events = [];
      pending.forEach(({ rec, value }) => {
        const previousValue = Number(rec.rate);
        rec.rate = value; rec.updatedAt = at; rec.updatedBy = u.username; rec.version = version;
        const event = { id: crypto.randomUUID(), parameterName: rec.parameterName, itemDescription: rec.itemDescription, previousValue: previousValue, newValue: value, modifiedBy: u.username, modifiedAt: at, reason: reason, version: version };
        s.basePriceHistory.push(event); events.push({ table: 'basePrice', op: 'update', key: rec.parameterName, previousValue: previousValue, newValue: value, reason: reason });
      });
      s.basePriceVersion = version; s.version += 1; s.updatedAt = at; s.updatedBy = u.username;
      writeStore(); audit(u.username, events);
      return sendJson(res, 200, { rows: s.data.basePrice, version: version });
    }
    if (rel === '/api/password' && req.method === 'POST') {
      const b = await jsonBody(req);
      if (!checkPw(u, b.current || '')) return sendJson(res, 400, { error: 'Current password is not correct.' });
      if (String(b.next || '').length < 6) return sendJson(res, 400, { error: 'Use at least 6 characters.' });
      Object.assign(u, hashPw(b.next)); u.defaultPassword = false; atomicWrite(USERS_FILE, users);
      audit(u.username, [{ op: 'password-changed' }]); return sendJson(res, 200, { ok: true });
    }
    if (rel === '/api/data' && req.method === 'GET') {
      const s = loadStore(), v = parseInt(new URL(req.url, 'http://x').searchParams.get('v') || '-1', 10);
      if (v === s.version) return sendJson(res, 200, { same: true, version: s.version });
      return sendJson(res, 200, { version: s.version, basePriceVersion: s.basePriceVersion, updatedAt: s.updatedAt, updatedBy: s.updatedBy, data: UNITSRV.filter(user.view, s.data), user: user.name });
    }
    if (rel === '/api/sync' && req.method === 'POST') {
      if (u.role === 'viewer') return sendJson(res, 403, { error: 'Your user is read-only.' });
      const b = await jsonBody(req), r = applyChanges(b.changes || {}, u, !!b.seeded, user.view);
      return sendJson(res, 200, { version: r.s.version, basePriceVersion: r.s.basePriceVersion, updatedAt: r.s.updatedAt, data: UNITSRV.filter(user.view, r.s.data), notes: r.notes });
    }
    if (rel === '/api/approval' && req.method === 'POST') {
      const s = approval(await jsonBody(req), u);
      return sendJson(res, 200, { version: s.version, updatedAt: s.updatedAt, data: UNITSRV.filter(user.view, s.data) });
    }
    if (rel === '/api/users') {
      if (u.role !== 'admin') return sendJson(res, 403, { error: 'Administrators only.' });
      if (req.method === 'GET') return sendJson(res, 200, { users: loadUsers().users.map(publicUser), roles: ROLES });
      if (req.method === 'POST') {
        const b = await jsonBody(req), list = loadUsers().users, x = b.user || {};
        if (b.action === 'delete') {
          const i = list.findIndex((y) => y.id === x.id); if (i < 0) throw httpErr(404, 'User not found');
          if (list[i].id === u.id) throw httpErr(400, 'You cannot delete yourself');
          audit(u.username, [{ op: 'user-delete', key: list[i].username }]); list.splice(i, 1);
        } else {
          const username = String(x.username || '').trim();
          if (!/^[A-Za-z0-9._@-]{2,40}$/.test(username)) throw httpErr(400, 'User ID: 2-40 letters, digits or . _ @ -');
          if (ROLES.indexOf(x.role) < 0) throw httpErr(400, 'Choose a role');
          let rec = x.id ? list.find((y) => y.id === x.id) : null;
          const clash = list.find((y) => uname(y.username) === uname(username) && (!rec || y.id !== rec.id));
          if (clash) throw httpErr(409, 'That user ID already exists');
          if (!rec) { if (String(b.password || '').length < 6) throw httpErr(400, 'Set a password of at least 6 characters'); rec = { id: crypto.randomUUID(), created: nowIso() }; list.push(rec); }
          if (rec.id === u.id && (x.role !== 'admin' || x.active === false)) throw httpErr(400, 'You cannot remove your own administrator access');
          Object.assign(rec, { username, name: String(x.name || username).slice(0, 80), role: x.role, email: String(x.email || '').slice(0, 120), active: x.active !== false, limit: x.limit === '' || x.limit == null ? null : Math.max(0, Number(x.limit) || 0), permissions: { base_price_master_edit: !!(x.permissions && x.permissions.base_price_master_edit) } });
          if (b.password) { if (String(b.password).length < 6) throw httpErr(400, 'Use at least 6 characters'); Object.assign(rec, hashPw(b.password)); rec.defaultPassword = false; }
          if (rec.active === false) sessions.forEach((s, t) => { if (s.userId === rec.id) sessions.delete(t); });
          audit(u.username, [{ op: 'user-save', key: username, role: rec.role, limit: rec.limit, active: rec.active, passwordSet: !!b.password }]);
        }
        atomicWrite(USERS_FILE, users);
        return sendJson(res, 200, { users: list.map(publicUser), roles: ROLES });
      }
    }
    return sendJson(res, 404, { error: 'Unknown API' });
  } catch (e) {
    if (!e.code || e.code >= 500) console.error(new Date().toISOString(), rel, e.stack || e.message);
    return sendJson(res, typeof e.code === 'number' ? e.code : 500, { error: e.message });
  }
}

/* ---------------- server ---------------- */
/* drawing sets: 1,000+ drawings from a ZIP or a SharePoint link, analysed on the server (server-drawset.js) */
const DRAWSETS = require('./server-drawset.js')({ ROOT, DATA_DIR, sendJson, audit, readBody });
/* Nesting tab: <site>/cad/... goes to the CAD Nesting service in cad-service\ after the RFQ sign-in (server-cad.js) */
/* Machining parts tab: PDF drawings, STEP / IGES models, DWG / DXF files per upload set (server-machining.js) */
const MACHINING = require('./server-machining.js')({ ROOT, DATA_DIR, sendJson, audit });
const UNITSRV = require('./server-units.js')({ DATA_DIR, loadStore, writeStore, loadUsers, saveUsers: () => atomicWrite(USERS_FILE, users), sendJson, audit, httpErr, jsonBody, nowIso });
const CAD = require('./server-cad.js')({ sessionUser, publicUser, sendJson, audit, unitView: UNITSRV.view, DATA_DIR });
UNITSRV.attach(MACHINING, CAD);

http
  .createServer((req, res) => {
    let rel;
    try { rel = decodeURIComponent(new URL(req.url, 'http://x').pathname); }
    catch (e) { res.writeHead(400); return res.end('Bad request'); }
    if (CAD.matches(rel)) return CAD.handle(req, res);
    // works at the site root and under an IIS sub-path such as /Quotation-Drawing/
    const apiAt = rel.indexOf('/api/');
    if (apiAt >= 0 && /^\/api\/[a-z-]+(?:\/[a-z-]+)?$/.test(rel.slice(apiAt))) return api(req, res, rel.slice(apiAt));
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end('Method not allowed'); }
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.normalize(path.join(ROOT, rel));
    if (!file.startsWith(ROOT + path.sep) && file !== ROOT) { res.writeHead(403); return res.end('Forbidden'); }
    if (file.startsWith(DATA_DIR + path.sep) || file === DATA_DIR) { res.writeHead(404); return res.end('Not found'); }
    if (file.toLowerCase().startsWith((path.join(ROOT, 'cad-service') + path.sep).toLowerCase())) { res.writeHead(404); return res.end('Not found'); } // CAD service files: served only through /cad/
    const name = path.basename(file);
    if (/^server[\w.-]*\.js$/.test(name) || name === 'package.json' || /^web\.config/.test(name) || name.startsWith('.') || /\.(ps1|cmd|bat|log|md)$/i.test(name)) { res.writeHead(404); return res.end('Not found'); }
    const relFromRoot = '/' + path.relative(ROOT, file).split(path.sep).join('/');
    if (!PUBLIC.has(relFromRoot) && !sessionUser(req)) {
      if (/\.html$/i.test(file)) {
        const base = rel.slice(0, rel.lastIndexOf('/') + 1) || '/';
        res.writeHead(302, { Location: base + 'login.html', 'Cache-Control': 'no-store' }); return res.end();
      }
      res.writeHead(401, { 'Content-Type': 'text/plain' }); return res.end('Sign in required');
    }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
      res.writeHead(200, {
        'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'no-referrer',
      });
      res.end(data);
    });
  })
  .listen(PORT, HOST, () => {
    loadStore(); loadUsers();
    console.log('Build ' + BUILD); console.log('RFQ & Quotation Approvals running at http://' + (HOST === '0.0.0.0' ? 'localhost' : HOST) + ':' + PORT + '/');
    console.log('Data folder: ' + DATA_DIR + ' (data version ' + store.version + ', ' + users.users.length + ' user' + (users.users.length === 1 ? '' : 's') + ')');
    console.log('Press Ctrl+C to stop.');
  });
