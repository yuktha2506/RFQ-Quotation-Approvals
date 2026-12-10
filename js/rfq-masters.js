/* RFQ_MASTERS: customer master, raw-material (RM) master, bought-out part (BOP) master, material-usage
   and price history, plus the recommendation and costing rules used by the RFQ screen.
   Data is kept in this browser (localStorage) and can be exported to / imported from Excel so it can be
   backed up or shared. Logic functions are pure and can be tested in Node. */
const RFQ_MASTERS = (() => {
  'use strict';
  const drawingCore = typeof CORE !== 'undefined' ? CORE : require('./core.js');
  const KEY = 'rfq.masters.v1', DENS = 7.85;
  const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const num = (v) => { const n = parseFloat(String(v == null ? '' : v).replace(/,/g, '')); return isFinite(n) ? n : null; };
  const today = () => new Date().toISOString().slice(0, 10);
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const empty = () => ({ version: 1, seeded: false, customers: [], rm: [], bop: [], usage: [], prices: [], rfqs: [], iis: [], iisSpec: [], tracker: [], trackerFmt: [], lpp: [], uploads: [], bomdocs: [] });
  let db = empty();

  
  const TABLES = ['customers', 'rm', 'bop', 'usage', 'prices', 'rfqs', 'iis', 'iisSpec', 'tracker', 'trackerFmt', 'lpp', 'uploads', 'bomdocs'];
  const PRICE_TABLES = ['rm', 'bop'];
  const SYNC = { shared: false, user: '', version: -1, base: null, counter: 0, sentCounter: 0, inflight: false, again: false, timer: null, poll: null, lastOk: null, error: '', seededSent: false };
  const emit = (name, detail) => { try { document.dispatchEvent(new CustomEvent(name, { detail })); } catch (e) { /* node tests */ } };
  function ensureIds() { TABLES.forEach((t) => { db[t].forEach((r) => { if (!r.id) r.id = uid(); }); }); }
  function load() {
    try { const s = typeof localStorage !== 'undefined' && localStorage.getItem(KEY); if (s) db = Object.assign(empty(), JSON.parse(s)); } catch (e) { db = empty(); }
    ensureIds();
    return db;
  }
  function saveLocal() { try { localStorage.setItem(KEY, JSON.stringify(db)); return true; } catch (e) { return false; } }
  function save() {
    ensureIds(); saveLocal();
    if (SYNC.shared && SYNC.base) { SYNC.counter++; rememberPrices(); schedule(); }
    return true;
  }
  function data() { return db; }
  function replace(next) { db = Object.assign(empty(), next); ensureIds(); return db; }

  const serial = () => { const b = {}; TABLES.forEach((t) => { b[t] = new Map(db[t].map((r) => [r.id, JSON.stringify(r)])); }); return b; };
  function diff(base) {
    const ch = {}; let n = 0;
    TABLES.forEach((t) => {
      const ids = new Set(), up = [];
      db[t].forEach((r) => { ids.add(r.id); if (!base[t] || base[t].get(r.id) !== JSON.stringify(r)) up.push(r); });
      const del = base[t] ? Array.from(base[t].keys()).filter((id) => !ids.has(id)) : [];
      if (up.length || del.length) { ch[t] = { upsert: up, delete: del }; n += up.length + del.length; }
    });
    return { changes: ch, count: n };
  }
  function priceQueueKey() { return KEY + '.pending-prices:' + location.pathname + ':' + SYNC.login; }
  function pendingPrices() {
    try { return JSON.parse(sessionStorage.getItem(priceQueueKey()) || '{}'); } catch (e) { return {}; }
  }
  function rememberPrices() {
    const pending = {};
    PRICE_TABLES.forEach((table) => {
      const before = SYNC.base[table], current = new Set(db[table].map((row) => row.id));
      const deleted = Array.from(before.keys()).filter((id) => !current.has(id));
      const upsert = db[table].filter((row) => before.get(row.id) !== JSON.stringify(row)).map((row) => {
        const old = JSON.parse(before.get(row.id) || 'null');
        return { row, fields: old && Object.keys(row).filter((key) => JSON.stringify(old[key]) !== JSON.stringify(row[key])) };
      });
      if (deleted.length || upsert.length) pending[table] = { deleted, upsert };
    });
    try {
      if (Object.keys(pending).length) sessionStorage.setItem(priceQueueKey(), JSON.stringify(pending));
      else sessionStorage.removeItem(priceQueueKey());
    } catch (e) { /* The in-memory sync remains available. */ }
  }
  function adopt(server, replayPrices) {
    db = Object.assign(empty(), server.data); ensureIds();
    SYNC.version = server.version; SYNC.base = serial(); SYNC.lastOk = new Date(); SYNC.error = '';
    if (replayPrices) {
      const pending = pendingPrices();
      PRICE_TABLES.forEach((table) => {
        const change = pending[table]; if (!change) return;
        db[table] = db[table].filter((row) => !change.deleted.includes(row.id));
        change.upsert.forEach(({ row, fields }) => {
          const match = db[table].find((item) => item.id === row.id || (row.code && norm(item.code) === norm(row.code)));
          if (match) (fields || Object.keys(row)).forEach((field) => { if (field !== 'id') match[field] = row[field]; });
          else if (!fields) db[table].push(row);
        });
      });
    }
    rememberPrices();
    saveLocal(); emit('rfq-data-changed', { version: server.version, basePriceVersion: server.basePriceVersion });
  }
  async function http(url, opt) {
    const r = await fetch(url, Object.assign({ cache: 'no-store', credentials: 'same-origin' }, opt || {}));
    const body = await r.json().catch(() => ({}));
    if (r.status === 401 && SYNC.shared && typeof location !== 'undefined') { location.replace('login.html'); }
    if (!r.ok) throw Object.assign(new Error(body.error || ('HTTP ' + r.status)), { status: r.status });
    return body;
  }
  function schedule() { clearTimeout(SYNC.timer); SYNC.timer = setTimeout(push, 400); }
  async function push() {
    if (!SYNC.shared || !SYNC.base) return;
    if (SYNC.inflight) { SYNC.again = true; return; }
    const d = diff(SYNC.base), seeded = db.seeded && !SYNC.seededSent;
    if (!d.count && !seeded) return;
    SYNC.inflight = true; const sentAt = SYNC.counter, sentBase = serial();
    emit('rfq-sync', status('saving'));
    try {
      const body = JSON.stringify({ changes: d.changes, seeded });
      const keepalive = (d.changes.rm || d.changes.bop) && typeof TextEncoder !== 'undefined' && new TextEncoder().encode(body).length <= 60000;
      const res = await http('api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: !!keepalive });
      if (seeded) SYNC.seededSent = true;
      if (SYNC.counter === sentAt) adopt(res);
      else { SYNC.base = sentBase; SYNC.version = res.version; rememberPrices(); SYNC.again = true; }
      if (res.notes && res.notes.length) emit('rfq-notes', res.notes);
      emit('rfq-sync', status('ok'));
      return true;
    } catch (e) { SYNC.error = e.message; emit('rfq-sync', status('error')); setTimeout(schedule, 5000); return false; }
    finally { SYNC.inflight = false; if (SYNC.again) { SYNC.again = false; schedule(); } }
  }
  async function pull() {
    if (!SYNC.shared || !SYNC.base || SYNC.inflight || diff(SYNC.base).count) return false;
    try {
      const res = await http('api/data?v=' + SYNC.version);
      if (!res.same && !SYNC.inflight && !diff(SYNC.base).count) adopt(res);
      SYNC.lastOk = new Date(); SYNC.error = ''; emit('rfq-sync', status('ok'));
      return true;
    } catch (e) { SYNC.error = e.message; emit('rfq-sync', status('error')); return false; }
  }
  /* Try the server. On the first shared connection from this browser, records that exist only here
     (made before the server was set up) are uploaded once so nothing is lost. */
  async function connect() {
    if (typeof fetch === 'undefined' || (typeof location !== 'undefined' && location.protocol === 'file:')) return status();
    let who;
    try { who = await http('api/whoami'); }
    catch (e) {
      SYNC.error = e.message;
      emit('rfq-sync', status('error'));
      if (e.status === 401 && typeof location !== 'undefined') location.replace('login.html');
      return status('error');
    }
    // Authentication is independent of the shared data endpoint. Reveal the signed-in
    // user and role-based menus as soon as whoami confirms the session.
    SYNC.shared = true; SYNC.user = who.name || who.user || ''; SYNC.login = who.username || who.login || ''; SYNC.me = who;
    emit('rfq-sync', status('saving'));
    let server;
    try { server = await http('api/data'); }
    catch (e) {
      SYNC.error = 'Signed in, but shared data could not be loaded: ' + e.message;
      emit('rfq-sync', status('error'));
      clearTimeout(SYNC.retry); SYNC.retry = setTimeout(connect, 15000); // keep trying until the service answers
      return status('error');
    }
    SYNC.error = '';
    const local = db, migrated = (typeof localStorage !== 'undefined' && localStorage.getItem(KEY + '.migrated')) || '';
    const sid = String(server.data && server.data.seeded) + ':' + location.host + location.pathname;
    adopt(server, true);
    if (migrated !== sid) {
      const ids = {}; TABLES.forEach((t) => { ids[t] = new Set(db[t].map((r) => r.id)); });
      let n = 0; TABLES.forEach((t) => { (local[t] || []).forEach((r) => { if (r.id && !ids[t].has(r.id)) { db[t].push(r); n++; } }); });
      try { localStorage.setItem(KEY + '.migrated', sid); } catch (e) { /* ignore */ }
      if (n) SYNC.counter++;
    }
    if (diff(SYNC.base).count) { rememberPrices(); await push(); }
    clearInterval(SYNC.poll); SYNC.poll = setInterval(pull, 20000);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (!document.hidden) pull(); });
    emit('rfq-sync', status('ok'));
    return status();
  }
  function status(state) { return { shared: SYNC.shared, user: SYNC.user, login: SYNC.login, version: SYNC.version, lastOk: SYNC.lastOk, error: SYNC.error, state: state || (SYNC.error ? 'error' : 'ok'), pending: SYNC.shared && SYNC.base ? diff(SYNC.base).count : 0 }; }
  const currentUser = () => SYNC.user;
  const me = () => SYNC.me || null;
  /* wait until every local change has reached the server */
  async function flush() {
    if (!SYNC.shared || !SYNC.base) return false;
    clearTimeout(SYNC.timer);
    for (let i = 0; i < 50; i++) {
      if (!SYNC.inflight) {
        if (!diff(SYNC.base).count) return true;
        if (!await push()) return false;
      } else await new Promise((r) => setTimeout(r, 120));
    }
    return false;
  }
  async function call(url, body) {
    const res = await http(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    if (res && res.data) adopt(res, true);
    return res;
  }
  async function approval(id, action, comment) { await flush(); return call('api/approval', { id, action, comment }); }
  async function logout() { try { await http('api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); } catch (e) { /* ignore */ } location.replace('login.html'); }
  async function changePassword(current, next) { return http('api/password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ current, next }) }); }
  async function users(body) { return body ? http('api/users', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) : http('api/users'); }

  /* First run: copy RM and BOP rates from templates/base-price-template.xlsx (0 BASE PRICE MASTER). */
  const TEMPLATE_RM = {
    R_PL_T: { category: 'PLATE', thkMin: 3, thkMax: 10, spec: '' },
    R_PL_K: { category: 'PLATE', thkMin: 12, thkMax: 25, spec: '' },
    R_IB: { category: 'SECTION', spec: 'ISMB 250 / I-BEAM 250X116X8 / I-BEAM 25A' },
    R_SHS: { category: 'TUBE', spec: 'SHS 80X80X5' },
  };
  let basePriceProvider = null;
  function setBasePriceProvider(fn) { basePriceProvider = typeof fn === 'function' ? fn : null; }
  function currentBaseRate(key, fallback) { const v = basePriceProvider && Number(basePriceProvider(key)); return Number.isFinite(v) ? v : fallback; }
  function seedFromTemplate(bp, force) {
    if (db.seeded && !force) return false;
    if (!bp || !bp.rows || !bp.rows.length) return false;
    const vehicle = Number(bp.values.R_VEH) || 0;
    const sectionGrade = (bp.rows.find((r) => /^A\./.test(r.section || '')) || {}).section || '';
    const gm = sectionGrade.match(/grade\s+(.+?)(?:\s*\(|\s*\||$)/i);
    const defGrade = gm ? gm[1].trim().toUpperCase() : '';
    bp.rows.forEach((r) => {
      if (TEMPLATE_RM[r.key]) {
        const t = TEMPLATE_RM[r.key];
        const grade = /YST\s*\d+/i.test(r.item) ? r.item.match(/YST\s*\d+/i)[0].toUpperCase() : defGrade;
        const old = db.rm.find((x) => norm(x.code) === norm(r.key));
        if (!old || old.source === 'Base price template') upsert('rm', { code: r.key, desc: r.item, category: t.category, grade, spec: t.spec, thkMin: t.thkMin == null ? null : t.thkMin, thkMax: t.thkMax == null ? null : t.thkMax, rate: r.rate, vehicle, unit: 'Rs/kg', supplier: '', date: today(), source: 'Base price template' }, 'code');
      } else if (/^BO_/.test(r.key)) {
        const old = db.bop.find((x) => norm(x.code) === norm(r.key));
        if (!old || old.source === 'Base price template') upsert('bop', { code: r.key, desc: r.item, keywords: '', make: '', unit: (r.unit || 'Rs/pc').replace(/^Rs\//i, '') || 'pc', rate: r.rate, supplier: '', date: today(), source: 'Base price template' }, 'code');
      }
    });
    db.seeded = true; save(); return true;
  }

  function upsert(table, rec, key) {
    const list = db[table];
    const k = norm(rec[key]);
    const i = k ? list.findIndex((x) => norm(x[key]) === k) : -1;
    if (i >= 0) list[i] = Object.assign({}, list[i], rec); else list.push(Object.assign({ id: uid() }, rec));
    return rec;
  }

  /* ---------- customers ---------- */
  function findCustomer(name) {
    const n = norm(name); if (!n) return null;
    return db.customers.find((c) => norm(c.name) === n || (c.code && norm(c.code) === n) || (c.aliases || '').split(/[,;]/).some((a) => norm(a) && norm(a) === n)) ||
      db.customers.find((c) => n.length >= 4 && (norm(c.name).indexOf(n) === 0 || n.indexOf(norm(c.name)) === 0)) || null;
  }
  function addCustomer(name, extra) {
    if (!String(name || '').trim()) return null;
    const hit = findCustomer(name); if (hit) return hit;
    const c = Object.assign({ id: uid(), name: String(name).trim().toUpperCase(), code: '', aliases: '', defaultGrade: '', currency: 'INR', contact: '', notes: '', created: today() }, extra || {});
    db.customers.push(c); save(); return c;
  }

  /* ---------- classification ---------- */
  const BOP_RE = /\b(BOLTS?|SCREWS?|NUTS?|WASHERS?|STUDS?|RIVETS?|DOWEL|CIRCLIP|SPLIT PIN|COTTER|BEARINGS?|BUSH(ING)?|SEALS?|O[- ]?RING|GASKET|SPRINGS?|MOTOR|GEAR ?BOX|COUPLING|VALVE|HOSE|FITTINGS?|CYLINDER|SENSOR|SWITCH|CABLE|CAST[OE]R|WHEEL|KNOB|HINGE|LOCK|LATCH|TOGGLE CLAMP|GROMMET|PAD|RUBBER|POLYURETHANE|NYLON|PLUG|EYE ?BOLT|SHACKLE|CHAIN|SPROCKET|BELT|PULLEY|LEVELLING FOOT|GREASE NIPPLE|DIN ?\d{2,5}|ISO ?\d{3,5}|IS ?1364|IS ?2016|IS ?1367|BOP|BOUGHT[- ]?OUT|PURCHASED)\b/i;
  const THREAD_RE = /\bM\d{1,2}(?:\.\d)?\s*(?:X\s*\d+(?:\.\d+)?)?\b/i;
  function classify(line) {
    if (line.kindLocked && line.kind) return line.kind;
    if (line.children && line.children.length) return 'ASSY';
    if (drawingCore.isBoughtOutDrawingPart(line)) return 'BOP';
    const text = [line.desc, line.remarks, line.size].join(' ');
    // A part that arrives with its own drawing (child PDF / zip) is made in-house, even when its name sounds like a purchased item (CABLE RAIL, GREASE NIPPLE COVER)
    const inHouse = !!(line.subDrg && !/(^|[-_\/ ])(STD|BOP)([-_\/ ]|$)/i.test(line.partNo || ''));
    const fabricatedCover = line.type === 'PLATE' && /\bGREASE NIPPLE COVER\b/i.test(line.desc || '');
    if (!inHouse && !fabricatedCover && (BOP_RE.test(text) || (THREAD_RE.test(text) && !/\b(PLATE|PLT|TUBE|PIPE|SHS|RHS|ISMB|ISMC|ANGLE)\b/i.test(text)) || /(^|[-_\/ ])(STD|BOP)([-_\/ ]|$)/i.test(line.partNo || ''))) return 'BOP';
    if (/\b(SUB[- ]?ASSY|SUB[- ]?ASSEMBLY|ASSEMBLY|ASSY|WELDMENT)\b/i.test(line.desc || '')) return 'ASSY';
    if (/\b(DIA|Ø|ROUND|RD|ROD|SHAFT|PIN|BAR)\b/i.test(line.desc || '') && !/\b(FLAT BAR|FLAT)\b/i.test(line.desc || '') && line.type !== 'PLATE' && line.type !== 'TUBE') return 'BAR';
    if (line.type === 'PLATE' || line.type === 'TUBE' || line.type === 'SECTION') return line.type;
    if (line.thk && line.l && line.b) return 'PLATE';
    return 'OTHER';
  }

  /* ---------- weights ---------- */
  function sectionKgPerM(desc) {
    const d = String(desc || '').toUpperCase().replace(/×/g, 'X');
    let m = d.match(/\b(?:SHS|RHS|SQ(?:UARE)?\s*TUBE|RECT(?:ANGULAR)?\s*TUBE)\s*(\d+(?:\.\d+)?)\s*X\s*(\d+(?:\.\d+)?)\s*X\s*(\d+(?:\.\d+)?)/);
    if (m) { const a = +m[1], b = +m[2], t = +m[3]; return (2 * (a + b) - 4 * t) * t * DENS / 1000; }
    m = d.match(/\b(?:PIPE|CHS|TUBE)\s*(?:OD\s*)?(\d+(?:\.\d+)?)\s*(?:OD)?\s*X\s*(\d+(?:\.\d+)?)\s*(?:THK|WT)?/);
    if (m) { const od = +m[1], t = +m[2]; if (t < od / 2) return Math.PI * (od - t) * t * DENS / 1000; }
    m = d.match(/\b(?:FLAT|FLAT BAR)\s*(\d+(?:\.\d+)?)\s*X\s*(\d+(?:\.\d+)?)/);
    if (m) return (+m[1]) * (+m[2]) * DENS / 1000;
    m = d.match(/\b(?:ISA|ANGLE)\s*(\d+(?:\.\d+)?)\s*X\s*(\d+(?:\.\d+)?)\s*X\s*(\d+(?:\.\d+)?)/);
    if (m) { const a = +m[1], b = +m[2], t = +m[3]; return (a + b - t) * t * DENS / 1000; }
    return null;
  }
  function barDims(desc) {
    const d = String(desc || '').toUpperCase().replace(/×/g, 'X');
    const m = d.match(/(?:DIA\.?|Ø|RD\.?|ROUND)\s*(\d+(?:\.\d+)?)\s*(?:MM)?\s*(?:X\s*(\d+(?:\.\d+)?))?/) || d.match(/(\d+(?:\.\d+)?)\s*(?:MM)?\s*(?:DIA|Ø)\s*(?:X\s*(\d+(?:\.\d+)?))?/);
    if (!m) return null;
    return { dia: +m[1], len: m[2] ? +m[2] : null };
  }
  /* weight per piece (kg) and where it came from */
  function unitWeight(line) {
    if (line.kind === 'BOP') return { wt: null, src: '' };
    if (num(line.wt) != null && line.wt !== '') return { wt: num(line.wt), src: line.wtSrc || 'drawing' };
    if (num(line.bomWt) != null) return { wt: num(line.bomWt), src: 'drawing BOM' };
    const k = line.kind;
    if (k === 'PLATE' && line.thk && line.l && line.b) return { wt: line.l * line.b * line.thk * DENS / 1e6, src: 'estimated from size' };
    if (k === 'BAR') { const b = barDims(line.desc); const len = (b && b.len) || line.tubeLg || line.l; if (b && len) return { wt: Math.PI / 4 * b.dia * b.dia * len * DENS / 1e6, src: 'estimated from size' }; }
    if (k === 'TUBE' || k === 'SECTION') {
      const tube = drawingCore.rectangularTube(line);
      const wt = drawingCore.rectangularTubeWeight(tube, 0);
      if (wt != null) return { wt, src: 'estimated from section' };
      const kgm = sectionKgPerM(line.desc); const len = line.tubeLg || line.l;
      if (!tube && kgm && len) return { wt: kgm * len / 1000, src: 'estimated from section' };
    }
    return { wt: null, src: '' };
  }

  /* ---------- material recommendation ---------- */
  // Title-block captions (DATE, SHEET, SCALE ...) are never a material grade; a grade also contains a digit or is a known short code.
  const CAPTION_RE = /^(-|NA|N\/A|AS PER BOM|REFER BOM|SEE BOM|STD|STANDARD|DATE|SHEET|SCALE|DRAWN|CHECKED|APPROVED|SIZE|NUMBER|NO|NAME|TYPE|TITLE|PROJECT|REV|REVISION|WEIGHT|WT|QTY|ITEM|PART|PART NO|DESCRIPTION|MATERIAL|GRADE|FINISH|TOLERANCE|NTS|ZONE|OF|BY|NONE|NIL|TBD|--+)$/i;
  const realGrade = (g) => { const t = String(g == null ? '' : g).trim(); return !!t && !CAPTION_RE.test(t) && (/\d/.test(t) || /^(MS|GI|SS|CRCA|HRPO|SPCC|SPHC|A36)$/i.test(t) || /\s/.test(t)); };
  function recommendMaterial(customer, line, ctx) {
    ctx = ctx || {};
    const cust = norm(customer), kind = line.kind, score = {};
    const add = (g, s, why) => { if (!realGrade(g)) return; const k = String(g).toUpperCase().replace(/\s+/g, ' ').trim(); if (!score[k]) score[k] = { grade: k, score: 0, why: [] }; score[k].score += s; if (why && score[k].why.indexOf(why) < 0) score[k].why.push(why); };
    if (realGrade(line.drawingGrade)) add(line.drawingGrade, 1000, 'on drawing');
    const pn = norm(line.partNo);
    const custUse = db.usage.filter((u) => cust && norm(u.customer) === cust);
    if (pn) custUse.filter((u) => norm(u.partNo) === pn).forEach((u) => add(u.grade, 100, 'used before for this part'));
    const sameKind = custUse.filter((u) => u.kind === kind);
    sameKind.forEach((u) => add(u.grade, (line.thk && u.thk && Number(u.thk) === Number(line.thk)) ? 14 : 8, 'customer usually uses for ' + kind.toLowerCase()));
    const c = findCustomer(customer);
    if (c && realGrade(c.defaultGrade)) add(c.defaultGrade, 30, 'customer default grade');
    if (realGrade(ctx.drawingMaterial)) add(ctx.drawingMaterial, 25, 'main drawing title block');
    db.usage.filter((u) => u.kind === kind && norm(u.customer) !== cust).forEach((u) => add(u.grade, 2, 'common for ' + kind.toLowerCase()));
    db.rm.filter((r) => catMatch(r.category, kind)).forEach((r) => add(r.grade, 3, 'RM master'));
    const list = Object.values(score).sort((a, b) => b.score - a.score);
    if (!list.length) return { grade: '', source: '', alternatives: [] };
    const top = list[0];
    return { grade: top.grade, source: top.why[0], confidence: top.score >= 100 ? 'high' : top.score >= 25 ? 'medium' : 'low', alternatives: list.slice(1, 4).map((x) => x.grade) };
  }

  /* ---------- price recommendation ---------- */
  function catMatch(cat, kind) {
    cat = String(cat || '').toUpperCase();
    if (cat === kind) return true;
    if (kind === 'PLATE' && /SHEET|PLATE|COIL/.test(cat)) return true;
    if (kind === 'BAR' && /BAR|ROUND|ROD/.test(cat)) return true;
    if (kind === 'TUBE' && /TUBE|PIPE|SHS|RHS|HOLLOW/.test(cat)) return true;
    if (kind === 'SECTION' && /SECTION|BEAM|CHANNEL|ANGLE|FLAT/.test(cat)) return true;
    return false;
  }
  const gradeKey = (g) => { const m = norm(g).match(/(E\d{3}|S\d{3}|SS\d{3}|AISI\d{3}|EN\d+|C\d{2}|Q\d{3}|A\d{2,3}|YST\d{3}|SA\d{3}|AL\d{4}|\d{4}T\d)/); return m ? m[1].replace(/^AISI/, 'SS') : norm(g); };
  function rmCandidates(line) {
    const desc = norm(line.desc + ' ' + (line.size || ''));
    const g = line.grade;
    return db.rm.filter((r) => catMatch(r.category, line.kind) && num(r.rate) != null).map((source) => {
      const r = Object.assign({}, source);
      if (r.source === 'Base price template') { r.rate = currentBaseRate(r.code, r.rate); r.vehicle = currentBaseRate('R_VEH', r.vehicle); }
      let s = 10; const why = [];
      if (g && r.grade) { if (norm(r.grade) === norm(g)) { s += 50; why.push('same grade'); } else if (gradeKey(r.grade) === gradeKey(g)) { s += 35; why.push('grade family'); } else s -= 15; }
      if (line.thk && (r.thkMin != null || r.thkMax != null)) {
        const lo = num(r.thkMin), hi = num(r.thkMax);
        if ((lo == null || line.thk >= lo) && (hi == null || line.thk <= hi)) { s += 30; why.push('thickness in range'); } else s -= 20;
      }
      if (r.spec) {
        const hit = String(r.spec).split(/[\/,;]/).map(norm).filter((t) => t.length >= 3).some((t) => desc.indexOf(t) >= 0);
        if (hit) { s += 45; why.push('section size'); }
      }
      return { rec: r, score: s, why };
    }).sort((a, b) => b.score - a.score || String(b.rec.date || '').localeCompare(String(a.rec.date || '')));
  }
  function rmMasterOverride(line, key) {
    const thickness = num(line.thk);
    const best = rmCandidates(line).find(({ rec }) => thickness == null ||
      ((num(rec.thkMin) == null || thickness >= num(rec.thkMin)) && (num(rec.thkMax) == null || thickness <= num(rec.thkMax))));
    const matched = best && best.score >= 30 && best.rec.source !== 'Base price template' ? best.rec : null;
    const override = matched || (key && db.rm.find((r) => norm(r.code) === norm(key) && r.source === 'Manual master override'));
    if (!override) return null;
    const rate = num(override.rate);
    return rate == null ? null : rate + (num(override.vehicle) || 0);
  }
  const tokens = (s) => {
    const t = String(s || '').toUpperCase().replace(/×/g, 'X');
    const sizes = (t.match(/\bM\d{1,2}(?:\.\d)?(?:\s*X\s*\d+(?:\.\d+)?)?|\b\d+(?:\.\d+)?\s*X\s*\d+(?:\.\d+)?(?:\s*X\s*\d+(?:\.\d+)?)?/g) || []).map(norm);
    const words = (t.match(/[A-Z]{2,}/g) || []).filter((w) => !/^(THE|AND|FOR|WITH|MM|NOS|PCS|SS|GR|OF|X)$/.test(w));
    return { sizes, words };
  };
  function bopCandidates(line) {
    const a = tokens([line.desc, line.size, line.remarks].join(' '));
    return db.bop.filter((source) => num(source.rate) != null).map((b) => {
      b = Object.assign({}, b);
      if (b.source === 'Base price template') b.rate = currentBaseRate(b.code, b.rate);
      if (b.code && norm(b.code) === norm(line.partNo)) return { rec: b, score: 200, why: ['same code'] };
      const t = tokens([b.desc, b.keywords, b.make].join(' '));
      let s = 0; const why = [];
      const sizeHits = a.sizes.filter((x) => t.sizes.some((y) => y === x || y.indexOf(x) === 0 || x.indexOf(y) === 0));
      if (a.sizes.length && t.sizes.length) { if (sizeHits.length) { s += 40; why.push('size ' + sizeHits[0]); } else s -= 30; }
      const common = a.words.filter((w) => t.words.indexOf(w) >= 0);
      const union = new Set(a.words.concat(t.words)).size || 1;
      s += Math.round(60 * common.length / union);
      if (common.length) why.push(common.slice(0, 3).join(', ').toLowerCase());
      return { rec: b, score: s, why };
    }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score || String(b.rec.date || '').localeCompare(String(a.rec.date || '')));
  }
  function history(customer, line) {
    const pn = norm(line.partNo); if (!pn) return null;
    const list = db.prices.filter((p) => norm(p.partNo) === pn && p.kind === (line.kind === 'BOP' ? 'BOP' : 'RM')).sort((a, b) => String(b.date).localeCompare(String(a.date)));
    return list.find((p) => norm(p.customer) === norm(customer)) || list[0] || null;
  }
  function recommendRate(customer, line) {
    const hist = history(customer, line);
    if (line.kind === 'BOP') {
      const c = bopCandidates(line);
      if (c.length && c[0].score >= 40) return { rate: num(c[0].rec.rate), source: 'BOP master · ' + (c[0].rec.code || c[0].rec.desc), ref: c[0].rec, why: c[0].why.join('; '), history: hist, alternatives: c.slice(1, 4) };
      if (hist) return { rate: num(hist.rate), source: 'last quoted ' + hist.date + (hist.customer ? ' · ' + hist.customer : ''), history: hist, alternatives: c.slice(0, 3) };
      if (c.length) return { rate: num(c[0].rec.rate), source: 'BOP master (weak match) · ' + (c[0].rec.code || c[0].rec.desc), ref: c[0].rec, why: c[0].why.join('; '), weak: true, history: hist, alternatives: c.slice(1, 4) };
      return { rate: null, source: '', history: hist, alternatives: [] };
    }
    if (line.kind === 'ASSY') return { rate: null, source: 'sum of child parts' };
    const c = rmCandidates(line);
    if (c.length) { const r = c[0].rec; return { rate: num(r.rate) + (num(r.vehicle) || 0), source: 'RM master · ' + (r.code || r.desc) + (r.vehicle ? ' (incl. vehicle ' + r.vehicle + ')' : ''), ref: r, why: c[0].why.join('; '), weak: c[0].score < 30, history: hist, alternatives: c.slice(1, 4) }; }
    if (hist) return { rate: num(hist.rate), source: 'last quoted ' + hist.date, history: hist, alternatives: [] };
    return { rate: null, source: '', history: hist, alternatives: [] };
  }

  /* ---------- costing (per piece; the tree multiplies quantities) ---------- */
  function cost(line, p) {
    p = p || {};
    const ca = num(p.ca) || 0, scrapRate = num(p.scrapRate) || 0, rec = p.scrapRecovery == null ? 1 : num(p.scrapRecovery);
    const rate = line.rate === '' || line.rate == null ? null : num(line.rate);
    const w = unitWeight(line);
    const out = { wt: w.wt, wtSrc: w.src, rmWt: null, rmCost: null, scrap: null, unit: null };
    if (line.kind === 'BOP') { out.unit = rate; return out; }
    if (line.kind === 'ASSY') return out;
    const tube = line.kind === 'TUBE' && drawingCore.rectangularTube(line);
    if (tube) {
      const rm = drawingCore.rectangularTubeWeight(tube, ca);
      out.rmWt = rm;
      if (rm != null && rate != null) {
        out.rmCost = rm * rate;
        if (w.wt != null) { out.scrap = (rm - w.wt) * scrapRate * rec; out.unit = out.rmCost - out.scrap; }
      }
      return out;
    }
    if (w.wt == null) return out;
    let rm = w.wt;
    if (line.kind === 'PLATE' && line.thk && line.l && line.b) rm = (Number(line.l) + ca) * (Number(line.b) + ca) * line.thk * DENS / 1e6;
    else if (line.kind === 'BAR') { const b = barDims(line.desc); const len = (b && b.len) || line.tubeLg || line.l; if (len) rm = w.wt * (len + ca) / len; }
    else if ((line.kind === 'TUBE' || line.kind === 'SECTION') && line.tubeLg) rm = w.wt * (Number(line.tubeLg) + ca) / Number(line.tubeLg);
    if (rm < w.wt) rm = w.wt;
    out.rmWt = rm;
    if (rate == null) return out;
    out.rmCost = rm * rate; out.scrap = (rm - w.wt) * scrapRate * rec; out.unit = out.rmCost - out.scrap;
    return out;
  }

  /* ---------- learning from a saved RFQ ---------- */
  const STATUSES = ['Received', 'In costing', 'Quoted', 'Pending approval', 'Approved', 'Rejected', 'Submitted', 'Negotiation', 'Won', 'Lost', 'Regretted', 'On hold'];
  const APPROVAL_ONLY = ['Pending approval', 'Approved', 'Rejected'], NEEDS_APPROVAL = ['Submitted', 'Negotiation', 'Won', 'Lost'];
  function learn(rfq) {
    const date = today();
    if (!rfq.rfqNo) rfq.rfqNo = 'RFQ-' + date.replace(/-/g, '') + '-' + String(db.rfqs.length + 1).padStart(3, '0');
    const same = (x) => norm(x.rfqNo) === norm(rfq.rfqNo) && norm(x.customer) === norm(rfq.customer);
    // re-saving the same RFQ replaces its history instead of counting it twice
    db.usage = db.usage.filter((u) => !same(u));
    db.prices = db.prices.filter((p) => !same(p));
    rfq.lines.forEach((l) => {
      if (l.kind !== 'BOP' && l.kind !== 'ASSY' && realGrade(l.grade)) db.usage.push({ customer: rfq.customer, kind: l.kind, grade: l.grade, partNo: l.partNo, desc: l.desc, thk: l.thk || null, date, rfqNo: rfq.rfqNo });
      if (l.rate != null && l.rate !== '' && l.kind !== 'ASSY') db.prices.push({ customer: rfq.customer, partNo: l.partNo, desc: l.desc, kind: l.kind === 'BOP' ? 'BOP' : 'RM', rate: num(l.rate), unitCost: l.unitCost == null ? null : Math.round(l.unitCost * 100) / 100, date, rfqNo: rfq.rfqNo });
    });
    const i = db.rfqs.findIndex(same), prev = i >= 0 ? db.rfqs[i] : null;
    const rec = Object.assign({ id: uid(), status: 'Quoted', quotedDate: date, history: [] }, prev || {}, rfq.record || {}, { rfqNo: rfq.rfqNo, customer: rfq.customer, mainDrg: rfq.mainDrg, lines: rfq.lines.length, total: rfq.total, savedDate: date });
    if (prev && prev.status && !(rfq.record && rfq.record.statusForce)) rec.status = prev.status;
    delete rec.statusForce;
    rec.history = (rec.history || []).concat([{ date, event: prev ? 'revised' : 'saved', price: rfq.total, by: SYNC.user || '' }]).slice(-30);
    if (SYNC.user) rec.savedBy = SYNC.user;
    if (i >= 0) db.rfqs[i] = rec; else db.rfqs.push(rec);
    if (db.usage.length > 20000) db.usage = db.usage.slice(-20000);
    if (db.prices.length > 20000) db.prices = db.prices.slice(-20000);
    save();
    return rec;
  }
  function setStatus(id, status) {
    const r = db.rfqs.find((x) => x.id === id); if (!r) return null;
    r.status = status; r.statusDate = today(); r.statusBy = SYNC.user || ''; r.history = (r.history || []).concat([{ date: today(), event: 'status: ' + status, by: SYNC.user || '' }]).slice(-30);
    if (status === 'Submitted' && !r.submittedDate) r.submittedDate = today();
    if (/Won|Lost|Regretted/.test(status)) r.closedDate = today();
    save(); return r;
  }

  /* ---------- Excel import / export of the masters ---------- */
  const SHEETS = {
    Customers: ['name', 'code', 'aliases', 'defaultGrade', 'currency', 'contact', 'notes', 'created'],
    'RM Master': ['code', 'desc', 'category', 'grade', 'spec', 'thkMin', 'thkMax', 'rate', 'vehicle', 'unit', 'supplier', 'date', 'source'],
    'BOP Master': ['code', 'desc', 'keywords', 'make', 'unit', 'rate', 'supplier', 'date', 'source'],
    'Material Usage': ['customer', 'kind', 'grade', 'partNo', 'desc', 'thk', 'date', 'rfqNo'],
    'Price History': ['customer', 'partNo', 'desc', 'kind', 'rate', 'unitCost', 'date', 'rfqNo'],
  };
  const TABLE = { Customers: 'customers', 'RM Master': 'rm', 'BOP Master': 'bop', 'Material Usage': 'usage', 'Price History': 'prices' };
  const KEYF = { customers: 'name', rm: 'code', bop: 'code' };
  async function exportXlsx(ExcelJS) {
    const wb = new ExcelJS.Workbook();
    Object.keys(SHEETS).forEach((name) => {
      const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
      ws.addRow(SHEETS[name]);
      ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF20262A' } };
      db[TABLE[name]].forEach((r) => ws.addRow(SHEETS[name].map((k) => r[k] == null ? '' : r[k])));
      ws.columns.forEach((c, i) => { c.width = /desc|notes|spec|keywords/.test(SHEETS[name][i]) ? 40 : 16; });
    });
    return wb.xlsx.writeBuffer();
  }
  async function importXlsx(ExcelJS, buffer) {
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buffer);
    const counts = {};
    Object.keys(SHEETS).forEach((name) => {
      const ws = wb.getWorksheet(name); if (!ws) return;
      const table = TABLE[name]; let head = null, n = 0;
      ws.eachRow({ includeEmpty: false }, (row) => {
        const v = row.values.slice(1).map((x) => (x && typeof x === 'object' && 'result' in x) ? x.result : (x && x.text) ? x.text : x);
        if (!head) { head = v.map((h) => String(h || '').trim()); return; }
        const rec = {}; head.forEach((h, i) => { if (SHEETS[name].indexOf(h) >= 0) rec[h] = v[i] == null ? '' : v[i]; });
        ['rate', 'vehicle', 'thkMin', 'thkMax', 'thk', 'unitCost'].forEach((k) => { if (k in rec) rec[k] = rec[k] === '' ? null : num(rec[k]); });
        if (rec.date instanceof Date) rec.date = rec.date.toISOString().slice(0, 10);
        if (KEYF[table]) { if (!String(rec[KEYF[table]] || '').trim()) return; upsert(table, rec, KEYF[table]); }
        else db[table].push(rec);
        n++;
      });
      counts[name] = n;
    });
    db.seeded = true; save();
    return counts;
  }

  /* used by the BOM document register: the server numbers the document and returns the shared data */
  function adoptServer(res) { if (res && res.data) { adopt(res, true); if (diff(SYNC.base).count) schedule(); } }
  return { adoptServer, load, save, data, replace, seedFromTemplate, setBasePriceProvider, upsert, findCustomer, addCustomer, classify, unitWeight, sectionKgPerM, barDims, recommendMaterial, recommendRate, rmCandidates, rmMasterOverride, bopCandidates, cost, learn, setStatus, STATUSES, connect, status, pull, currentUser, me, flush, approval, logout, changePassword, users, APPROVAL_ONLY, NEEDS_APPROVAL, exportXlsx, importXlsx, norm, num, uid, today, realGrade };
})();
if (typeof module !== 'undefined') module.exports = RFQ_MASTERS;
