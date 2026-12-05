/* RFQ & Quotation Approvals - web server, secure login and shared data API. No packages needed (Node 14+).
   Usage:  node server.js            -> http://localhost:8080
           node server.js 3000       -> http://localhost:3000
   HOST=0.0.0.0 lets other PCs open it directly; behind IIS keep HOST=127.0.0.1 (web.config.shared).

   Secure access: every page and file except the login screen needs a signed-in user.
   Users live in DATA_DIR/users.json (scrypt-hashed passwords, never sent to browsers). On first start an
   administrator is created:  user "Admin", password "S1L1C0N"  (change it under Users after first sign-in).
   Roles: admin (everything + users), approver (approves quotations up to an amount limit),
          estimator (enquiries, costing, sends for approval), viewer (read only).

   API
     POST /api/login {username,password}   POST /api/logout   GET /api/whoami   POST /api/password {current,next}
     GET  /api/data?v=<n>                  POST /api/sync {changes,seeded}
     POST /api/approval {id, action: request|approve|reject|recall, comment}
     GET  /api/users                        POST /api/users {action: save|delete, user, password}   (admin)
   Files in DATA_DIR (default ./data): rfq-data.json, users.json, audit.log, backups/ (daily, 60 kept). */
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

const TABLES = ['customers', 'rm', 'bop', 'usage', 'prices', 'rfqs'];
const NATURAL_KEY = { customers: 'name', rm: 'code', bop: 'code' };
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
    const h = hashPw('S1L1C0N');
    users.users.push({ id: crypto.randomUUID(), username: 'Admin', name: 'Admin', role: 'admin', limit: null, active: true, salt: h.salt, hash: h.hash, created: new Date().toISOString(), defaultPassword: true });
    atomicWrite(USERS_FILE, users);
    console.log('Created the first administrator: user "Admin". Change its password after signing in.');
  }
  return users;
}
const publicUser = (u) => ({ id: u.id, username: u.username, name: u.name || u.username, role: u.role, limit: u.limit == null ? null : u.limit, active: u.active !== false, email: u.email || '', created: u.created, lastLogin: u.lastLogin || null, defaultPassword: !!u.defaultPassword, permissions: { base_price_master_edit: !!(u.permissions && u.permissions.base_price_master_edit) } });
// The three operational roles can maintain the shared master and price list.
// Keep the explicit permission for any other role granted by an administrator.
const canEditBasePrice = (u) => !!u && (['admin', 'approver', 'viewer'].includes(u.role) || !!(u.permissions && u.permissions.base_price_master_edit));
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
const label = (r) => r.rfqNo || r.name || r.code || r.partNo || r.id;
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
function applyChanges(changes, user, seeded) {
  const s = loadStore(), now = nowIso(), log = [], notes = [];
  const canMasters = ['admin', 'approver', 'viewer'].includes(user.role);
  TABLES.forEach((t) => {
    const c = changes && changes[t]; if (!c) return;
    if ((t === 'rm' || t === 'bop') && !canMasters) { if ((c.upsert || []).length || (c.delete || []).length) notes.push('Only administrators, approvers and viewers can change ' + (t === 'rm' ? 'raw-material' : 'BOP') + ' rates'); return; }
    const list = s.data[t];
    (Array.isArray(c.delete) ? c.delete : []).forEach((id) => {
      const i = list.findIndex((r) => r.id === id); if (i < 0) return;
      if (t === 'rfqs' && user.role !== 'admin' && list[i].createdBy !== user.username) { notes.push('Only the creator or an administrator can delete ' + label(list[i])); return; }
      if (t !== 'usage' && t !== 'prices') log.push({ table: t, op: 'delete', id, key: label(list[i]) });
      list.splice(i, 1);
    });
    (Array.isArray(c.upsert) ? c.upsert : []).forEach((rec) => {
      if (!rec || typeof rec !== 'object' || !rec.id) return;
      let i = list.findIndex((r) => r.id === rec.id);
      const k = NATURAL_KEY[t];
      if (i < 0 && k && norm(rec[k])) i = list.findIndex((r) => norm(r[k]) === norm(rec[k]));
      let out = Object.assign({}, rec, { updatedBy: user.username, updatedAt: now });
      if (t === 'rfqs') out = guardRfq(i >= 0 ? list[i] : null, out, user, notes);
      if (i >= 0) { out.id = list[i].id; out.createdBy = list[i].createdBy || out.createdBy; list[i] = out; if (t !== 'usage' && t !== 'prices') log.push({ table: t, op: 'update', id: out.id, key: label(out) }); }
      else { out.createdBy = user.username; list.push(out); if (t !== 'usage' && t !== 'prices') log.push({ table: t, op: 'add', id: out.id, key: label(out) }); }
    });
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
async function jsonBody(req) {
  if (!/json/i.test(req.headers['content-type'] || '')) throw httpErr(415, 'JSON expected'); // also blocks cross-site form posts
  try { return JSON.parse((await readBody(req)) || '{}'); } catch (e) { if (e.code) throw e; throw httpErr(400, 'Bad JSON'); }
}
const me = (u) => Object.assign(publicUser(u), { shared: true });

async function api(req, res, rel) {
  try {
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
    if (rel === '/api/whoami' && req.method === 'GET') return sendJson(res, 200, Object.assign(me(u), { user: user.name, login: user.username }));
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
      return sendJson(res, 200, { version: s.version, updatedAt: s.updatedAt, updatedBy: s.updatedBy, data: s.data, user: user.name });
    }
    if (rel === '/api/sync' && req.method === 'POST') {
      const b = await jsonBody(req), changes = b.changes || {};
      // Viewers may maintain shared material and bought-out components at the
      // user's request, but remain read-only for customers, RFQs and history.
      if (u.role === 'viewer') {
        const forbidden = Object.keys(changes).filter((t) => !['rm', 'bop'].includes(t) &&
          ((changes[t] && Array.isArray(changes[t].upsert) && changes[t].upsert.length) ||
           (changes[t] && Array.isArray(changes[t].delete) && changes[t].delete.length)));
        if (forbidden.length || b.seeded) return sendJson(res, 403, { error: 'Viewers can edit raw-material and bought-out component masters only.' });
      }
      const r = applyChanges(changes, u, !!b.seeded);
      return sendJson(res, 200, { version: r.s.version, updatedAt: r.s.updatedAt, data: r.s.data, notes: r.notes });
    }
    if (rel === '/api/approval' && req.method === 'POST') {
      const s = approval(await jsonBody(req), u);
      return sendJson(res, 200, { version: s.version, updatedAt: s.updatedAt, data: s.data });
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
http
  .createServer((req, res) => {
    let rel;
    try { rel = decodeURIComponent(new URL(req.url, 'http://x').pathname); }
    catch (e) { res.writeHead(400); return res.end('Bad request'); }
    // works at the site root and under an IIS sub-path such as /Quotation-Drawing/
    const apiAt = rel.indexOf('/api/');
    if (apiAt >= 0 && /^\/api\/[a-z-]+(?:\/[a-z-]+)?$/.test(rel.slice(apiAt))) return api(req, res, rel.slice(apiAt));
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end('Method not allowed'); }
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.normalize(path.join(ROOT, rel));
    if (!file.startsWith(ROOT + path.sep) && file !== ROOT) { res.writeHead(403); return res.end('Forbidden'); }
    if (file.startsWith(DATA_DIR + path.sep) || file === DATA_DIR) { res.writeHead(404); return res.end('Not found'); }
    const name = path.basename(file);
    if (name === 'server.js' || name === 'package.json' || /^web\.config/.test(name) || name.startsWith('.') || /\.(ps1|cmd|bat|log|md)$/i.test(name)) { res.writeHead(404); return res.end('Not found'); }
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
    console.log('RFQ & Quotation Approvals running at http://' + (HOST === '0.0.0.0' ? 'localhost' : HOST) + ':' + PORT + '/');
    console.log('Data folder: ' + DATA_DIR + ' (data version ' + store.version + ', ' + users.users.length + ' user' + (users.users.length === 1 ? '' : 's') + ')');
    console.log('Press Ctrl+C to stop.');
  });
