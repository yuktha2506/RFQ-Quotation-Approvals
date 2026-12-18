/* Nesting tab: passes <site>/cad/... to CAD Nesting Studio (the Python / FastAPI service in cad-service\),
   which listens on this server only (127.0.0.1:CAD_PORT, default 8000; started by start-cad.cmd).
   - Only signed-in RFQ users reach it; there is no second login.
   - Viewers can look and download, but not upload, edit or delete.
   - Every upload / change / delete is written to the RFQ audit.log (table "cad").
   Nothing in the CAD service itself is changed by this file. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const UNITS = require('./js/units.js');

module.exports = function ({ sessionUser, publicUser, sendJson, audit, unitView, DATA_DIR }) {
  /* units: the CAD service knows nothing about units, so the unit of each nesting job is kept here
     (DATA_DIR\cad-units.json: job id -> unit). The job list and every job address follow the unit chosen in the header. */
  const UNIT_FILE = DATA_DIR ? path.join(DATA_DIR, 'cad-units.json') : null;
  let unitMap = null;
  function units() { if (!unitMap) { try { unitMap = JSON.parse(fs.readFileSync(UNIT_FILE, 'utf8')); } catch (e) { unitMap = {}; } } return unitMap; }
  function saveUnits() { if (!UNIT_FILE) return; const tmp = UNIT_FILE + '.' + process.pid + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(units())); fs.renameSync(tmp, UNIT_FILE); }
  const jobUnits = (id) => UNITS.unitsOf(units()[id] || '');
  function cadJson(method, sub) {               // a call to the CAD service from here (unit summary / assign)
    return new Promise((resolve, reject) => {
      const r = http.request({ host: CAD_HOST, port: CAD_PORT, method, path: sub, headers: { host: CAD_HOST + ':' + CAD_PORT, accept: 'application/json' } }, (x) => {
        const c = []; x.on('data', (d) => c.push(d));
        x.on('end', () => { try { resolve(JSON.parse(Buffer.concat(c).toString('utf8'))); } catch (e) { reject(new Error('CAD service answer not readable')); } });
      });
      r.on('error', (e) => reject(new Error(e.code === 'ECONNREFUSED' ? 'CAD Nesting service is not running' : e.message))); r.setTimeout(15000, () => r.destroy(new Error('CAD service timeout'))); r.end();
    });
  }
  async function unitSummary() {
    const jobs = await cadJson('GET', '/api/jobs'), by = {}; let none = 0;
    (Array.isArray(jobs) ? jobs : []).forEach((j) => { const us = jobUnits(j.id); if (!us.length) none++; us.forEach((x) => { by[x] = (by[x] || 0) + 1; }); });
    return { total: Array.isArray(jobs) ? jobs.length : 0, none, by, note: 'last 50 jobs' };
  }
  async function assignUnassigned(unit) {
    const jobs = await cadJson('GET', '/api/jobs'); let n = 0;
    (Array.isArray(jobs) ? jobs : []).forEach((j) => { if (j && j.id && !jobUnits(j.id).length) { units()[j.id] = unit; n++; } });
    if (n) saveUnits();
    return n;
  }
  const CAD_HOST = process.env.CAD_HOST || '127.0.0.1';
  const CAD_PORT = parseInt(process.env.CAD_PORT || '8000', 10);
  const READ = new Set(['GET', 'HEAD', 'OPTIONS']);
  // hop-by-hop headers are not passed on; the RFQ session cookie stays with the RFQ service
  const DROP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'cookie', 'host']);

  function down(req, res, sub, msg) {
    if (/^\/(?:index\.html)?$/.test(sub) && req.method === 'GET') {
      res.writeHead(502, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end('<!doctype html><meta charset="utf-8"><title>Nesting</title><body style="font:14px system-ui,sans-serif;padding:24px;color:#333">' +
        '<h2 style="margin-top:0">CAD Nesting service is not running</h2><p>' + msg + '</p>' +
        '<p>Start it on the server with <b>start-cad.cmd</b> (or the startup task <b>Quotation-CAD-Nesting</b> created by <b>install-cad-service.ps1</b>), then reload this page.</p></body>');
    }
    return sendJson(res, 502, { detail: 'CAD Nesting service is not running. ' + msg, error: 'CAD Nesting service is not running. ' + msg });
  }

  /* works at the site root and under an IIS sub-path such as /Quotation-Drawing/cad/ */
  function handle(req, res) {
    const url = new URL(req.url, 'http://x'), raw = url.pathname, at = raw.indexOf('/cad/');
    if (at < 0) {
      if (!/\/cad$/.test(raw)) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); } // e.g. an encoded %2Fcad%2F
      // ".../cad" without the slash: relative links in the CAD page need it
      res.writeHead(302, { Location: raw + '/' + url.search, 'Cache-Control': 'no-store' }); return res.end();
    }
    const sub = raw.slice(at + 4) || '/';
    const u = sessionUser(req);
    if (!u) {
      if (req.method === 'GET' && /^\/(?:index\.html)?$/.test(sub)) {
        res.writeHead(302, { Location: raw.slice(0, at + 1) + 'login.html', 'Cache-Control': 'no-store' }); return res.end();
      }
      return sendJson(res, 401, { detail: 'Please sign in.', error: 'Please sign in.' });
    }
    const user = publicUser(u), write = !READ.has(req.method);
    const view = unitView ? unitView(req, u) : null;
    const jm = sub.match(/^\/api\/jobs\/([0-9a-fA-F-]{36})(?:\/|$)/);
    if (jm && view && !view.canSee(jobUnits(jm[1]))) return sendJson(res, 404, { detail: 'This nesting job belongs to another unit.', error: 'This nesting job belongs to another unit.' });
    const listJobs = req.method === 'GET' && /^\/api\/jobs\/?$/.test(sub) && view && !view.open;
    const newJob = req.method === 'POST' && /^\/api\/jobs(?:\/files)?\/?$/.test(sub) && view && view.def;
    if (write && user.role === 'viewer') return sendJson(res, 403, { detail: 'Your user is read-only.', error: 'Your user is read-only.' });
    // changes are accepted only from the RFQ pages themselves (the session cookie is SameSite=Lax as well)
    if (write && /cross-site/i.test(req.headers['sec-fetch-site'] || '')) return sendJson(res, 403, { detail: 'Request from another site refused.', error: 'Request from another site refused.' });

    const headers = {};
    Object.keys(req.headers).forEach((k) => { if (!DROP.has(k)) headers[k] = req.headers[k]; });
    headers.host = CAD_HOST + ':' + CAD_PORT;
    headers['x-forwarded-user'] = user.username;

    const up = http.request({ host: CAD_HOST, port: CAD_PORT, method: req.method, path: sub + url.search, headers }, (r) => {
      const out = {};
      Object.keys(r.headers).forEach((k) => { if (!DROP.has(k) && k !== 'set-cookie') out[k] = r.headers[k]; });
      out['x-content-type-options'] = 'nosniff'; out['x-frame-options'] = 'SAMEORIGIN';
      if (!out['cache-control']) out['cache-control'] = 'no-cache';
      // The stand-alone CAD app (e.g. started from the original CAD_Nesting folder) links "/static/..." and calls
      // "/api/..." at the site root, where the RFQ site has no such files: the CAD page then shows without its styles
      // and cannot reach its API. Point those addresses at <site>/cad/ in the CAD page and its script. The copy in
      // cad-service\ already uses relative addresses, so for it nothing is changed.
      const type = String(r.headers['content-type'] || '');
      // job list: only the jobs of the units this request may see; new job: remember its unit
      if ((listJobs || newJob) && r.statusCode < 300 && /json/i.test(type) && !r.headers['content-encoding']) {
        const chunks = [];
        r.on('data', (c) => chunks.push(c));
        r.on('end', () => {
          let body = Buffer.concat(chunks);
          try {
            const j = JSON.parse(body.toString('utf8'));
            if (listJobs && Array.isArray(j)) body = Buffer.from(JSON.stringify(j.filter((x) => x && view.canSee(jobUnits(x.id)))), 'utf8');
            if (newJob && j && j.id) { units()[j.id] = view.def; saveUnits(); }
          } catch (e) { /* not JSON: passed on as it is */ }
          out['content-length'] = String(body.length);
          res.writeHead(r.statusCode, out); res.end(body);
          if (write) audit(user.username, [{ table: 'cad', op: req.method.toLowerCase(), key: sub.slice(0, 200), status: r.statusCode, unit: newJob ? view.def : undefined }]);
        });
        r.on('error', () => res.destroy());
        return;
      }
      if (req.method === 'GET' && r.statusCode === 200 && /text\/html|javascript/i.test(type) && !r.headers['content-encoding']) {
        const base = raw.slice(0, at) + '/cad/', chunks = [];
        r.on('data', (c) => chunks.push(c));
        r.on('end', () => {
          const body = Buffer.from(Buffer.concat(chunks).toString('utf8').replace(/(["'`])\/(api|static)\//g, (m, q, d) => q + base + d + '/'), 'utf8');
          out['content-length'] = String(body.length);
          res.writeHead(r.statusCode, out); res.end(body);
        });
        r.on('error', () => res.destroy());
        return;
      }
      res.writeHead(r.statusCode, out);
      r.pipe(res);
      if (write) r.on('end', () => audit(user.username, [{ table: 'cad', op: req.method.toLowerCase(), key: sub.slice(0, 200), status: r.statusCode }]));
    });
    up.on('error', (e) => {
      if (res.headersSent) { res.destroy(); return; }
      down(req, res, sub, e.code === 'ECONNREFUSED' ? 'Nothing answers on ' + CAD_HOST + ':' + CAD_PORT + '.' : 'Error: ' + e.message);
    });
    res.on('close', () => { if (!res.writableFinished) up.destroy(); }); // browser left: stop the CAD request too
    req.pipe(up);
  }

  /* true when this request is for the Nesting tab's CAD service */
  function matches(rel) { return rel.indexOf('/cad/') >= 0 || /\/cad$/.test(rel); }

  return { handle, matches, port: CAD_PORT, unitSummary, assignUnassigned };
};
