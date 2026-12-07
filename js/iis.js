/* Incoming Inspection Sheet (IIS) module.
   - Builds an inspection plan (raw material by grade / thickness, bought-out items) from a saved RFQ / quotation.
   - Creates IIS records (formats MTC/U2/QA/F-IIS-01 raw material and F-IIS-02 bought-out) with checks taken
     from the IIS specification master; observations give an automatic OK / NOT OK result per check.
   - QA decision (Accepted / Accepted under deviation / Rejected) is enforced on the server: approvers and
     administrators only, NCR number needed to reject, deviation text needed to accept under deviation; a decided
     IIS is locked.
   - Exports one IIS, the register and the plan to Excel (ExcelJS, live result formulas), and prints one IIS. */
(function () {
  'use strict';
  var M = RFQ_MASTERS;
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var num = function (v) { if (v == null || v === '') return null; var n = parseFloat(String(v).replace(/,/g, '')); return isFinite(n) ? n : null; };
  var inr = function (v, d) { return v == null || !isFinite(v) ? '—' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: d == null ? 0 : d, minimumFractionDigits: d == null ? 0 : d }); };
  var XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  var UNIT = (window.QUOTE_COMPANY && window.QUOTE_COMPANY.iisUnit) || 'U2';
  var FORMAT = { RM: 'MTC/' + UNIT + '/QA/F-IIS-01', BO: 'MTC/' + UNIT + '/QA/F-IIS-02' };
  var FORMAT_REV = '01 / 05-12-2026';
  var DECISIONS = ['Pending', 'On hold', 'Accepted', 'Accepted under deviation', 'Rejected'];
  var FINAL = ['Accepted', 'Accepted under deviation', 'Rejected'];
  var NOBS = 5;
  var V = { open: null, plan: null, filter: { type: '', decision: '', q: '' } };

  /* ---------------- specification master (defaults) ----------------
     Limits are typical values from IS 2062:2011, IS 4923, BS 970 and the SSAB Hardox data sheets.
     QA should confirm them against the current standard / PO before use; they are editable in the master. */
  function mtc(param, spec, min, max, unit) { return { param: param, spec: spec, min: min, max: max, unit: unit, method: 'MTC review', sample: '1', type: 'num', from: 'MTC' }; }
  var COMMON_RM = [
    { param: 'Visual - surface (rust, pitting, lamination, cracks)', spec: 'Free from defects', min: null, max: null, unit: '-', method: 'Visual', sample: '3', type: 'ok' },
    { param: 'Thickness', spec: '{THK}', min: '{TMIN}', max: '{TMAX}', unit: 'mm', method: 'Micrometer / ultrasonic gauge', sample: '3', type: 'num', dyn: 'thk' },
    { param: 'Width', spec: 'As per PO', min: null, max: null, unit: 'mm', method: 'Measuring tape', sample: '3', type: 'num' },
    { param: 'Length', spec: 'As per PO', min: null, max: null, unit: 'mm', method: 'Measuring tape', sample: '3', type: 'num' },
    { param: 'Flatness', spec: 'As per IS 1852 / PO', min: null, max: 8, unit: 'mm per m', method: 'Straight edge + feeler', sample: '3', type: 'num' },
    { param: 'Weight check (actual vs invoice)', spec: 'Within +/-1.5% of invoice', min: -1.5, max: 1.5, unit: '%', method: 'Weighbridge', sample: '1', type: 'num' },
    { param: 'Marking / heat no. on material', spec: 'Heat no. matches MTC', min: null, max: null, unit: '-', method: 'Visual', sample: '3', type: 'ok' },
    { param: 'MTC EN 10204 3.1 received and matches grade', spec: 'Grade, heat no., size as per PO', min: null, max: null, unit: '-', method: 'Document review', sample: '1', type: 'ok' }
  ];
  var DEFAULT_SPECS = [
    { code: 'E250A', name: 'IS 2062 E250 A', family: 'RM', match: 'E ?250 ?A\\b|E250A', ys: [[20, 250], [40, 240], [999, 230]],
      checks: [mtc('Chemical - C', 'C max 0.23', null, 0.23, '%'), mtc('Chemical - Mn', 'Mn max 1.50', null, 1.5, '%'), mtc('Chemical - S', 'S max 0.045', null, 0.045, '%'), mtc('Chemical - P', 'P max 0.045', null, 0.045, '%'), mtc('Carbon equivalent', 'CE max 0.42', null, 0.42, '%'), mtc('Yield strength', '{YS}', '{YSMIN}', null, 'MPa'), mtc('Tensile strength', 'min 410 MPa', 410, null, 'MPa'), mtc('Elongation', 'min 23 %', 23, null, '%')] },
    { code: 'E250BR', name: 'IS 2062 E250 BR', family: 'RM', match: 'E ?250 ?BR|E250|IS ?2062|S ?275|S ?235|MS PLATE|\\bMS\\b', ys: [[20, 250], [40, 240], [999, 230]],
      checks: [mtc('Chemical - C', 'C max 0.22', null, 0.22, '%'), mtc('Chemical - Mn', 'Mn max 1.50', null, 1.5, '%'), mtc('Chemical - S', 'S max 0.045', null, 0.045, '%'), mtc('Chemical - P', 'P max 0.045', null, 0.045, '%'), mtc('Carbon equivalent', 'CE max 0.41', null, 0.41, '%'), mtc('Yield strength', '{YS}', '{YSMIN}', null, 'MPa'), mtc('Tensile strength', 'min 410 MPa', 410, null, 'MPa'), mtc('Elongation', 'min 23 %', 23, null, '%'), mtc('Impact (BR)', '27 J at room temp (t >= 12 mm)', 27, null, 'J')] },
    { code: 'E250C', name: 'IS 2062 E250 C', family: 'RM', match: 'E ?250 ?C\\b', ys: [[20, 250], [40, 240], [999, 230]],
      checks: [mtc('Chemical - C', 'C max 0.20', null, 0.2, '%'), mtc('Chemical - Mn', 'Mn max 1.50', null, 1.5, '%'), mtc('Chemical - S', 'S max 0.040', null, 0.04, '%'), mtc('Chemical - P', 'P max 0.040', null, 0.04, '%'), mtc('Carbon equivalent', 'CE max 0.39', null, 0.39, '%'), mtc('Yield strength', '{YS}', '{YSMIN}', null, 'MPa'), mtc('Tensile strength', 'min 410 MPa', 410, null, 'MPa'), mtc('Elongation', 'min 23 %', 23, null, '%'), mtc('Impact (C)', '27 J at -20 C', 27, null, 'J')] },
    { code: 'E350BR', name: 'IS 2062 E350 BR (for S355)', family: 'RM', match: 'E ?350|S ?355', ys: [[20, 350], [40, 330], [999, 320]],
      checks: [mtc('Chemical - C', 'C max 0.20', null, 0.2, '%'), mtc('Chemical - Mn', 'Mn max 1.55', null, 1.55, '%'), mtc('Chemical - S', 'S max 0.045', null, 0.045, '%'), mtc('Chemical - P', 'P max 0.045', null, 0.045, '%'), mtc('Carbon equivalent', 'CE max 0.45', null, 0.45, '%'), mtc('Yield strength', '{YS}', '{YSMIN}', null, 'MPa'), mtc('Tensile strength', 'min 490 MPa', 490, null, 'MPa'), mtc('Elongation', 'min 22 %', 22, null, '%'), mtc('Impact (BR)', '27 J at room temp (t >= 12 mm)', 27, null, 'J')] },
    { code: 'HARDOX450', name: 'Hardox 450 wear plate', family: 'RM', match: 'HARDOX ?450|AR ?450', ys: null,
      checks: [mtc('Hardness', '425 - 475 HBW', 425, 475, 'HBW'), mtc('Chemical - C', 'as per SSAB data sheet for thickness', null, null, '%'), { param: 'Hardness check at receipt (portable)', spec: '425 - 475 HBW', min: 425, max: 475, unit: 'HBW', method: 'Portable hardness tester', sample: '3', type: 'num' }] },
    { code: 'HARDOX400', name: 'Hardox 400 wear plate', family: 'RM', match: 'HARDOX|AR ?400', ys: null,
      checks: [mtc('Hardness', '370 - 430 HBW', 370, 430, 'HBW'), mtc('Chemical - C', 'as per SSAB data sheet for thickness', null, null, '%'), { param: 'Hardness check at receipt (portable)', spec: '370 - 430 HBW', min: 370, max: 430, unit: 'HBW', method: 'Portable hardness tester', sample: '3', type: 'num' }] },
    { code: 'EN8', name: 'EN8 / 080M40 / C45 round bar', family: 'RM', match: '\\bEN ?8\\b|080M40|C ?45', ys: null,
      checks: [mtc('Chemical - C', 'C 0.36 - 0.44', 0.36, 0.44, '%'), mtc('Chemical - Mn', 'Mn 0.60 - 1.00', 0.6, 1.0, '%'), mtc('Tensile strength', '550 - 700 MPa (normalised)', 550, 700, 'MPa'), { param: 'Diameter', spec: 'As per PO, h11 / bright as ordered', min: null, max: null, unit: 'mm', method: 'Vernier / micrometer', sample: '3', type: 'num' }] },
    { code: 'EN3B', name: 'EN3B / 070M20 bright bar', family: 'RM', match: '\\bEN ?3B?\\b|070M20|BRB', ys: null,
      checks: [mtc('Chemical - C', 'C 0.16 - 0.24', 0.16, 0.24, '%'), mtc('Tensile strength', 'min 430 MPa (bright)', 430, null, 'MPa'), { param: 'Diameter', spec: 'As per PO, h9 / h11 bright', min: null, max: null, unit: 'mm', method: 'Micrometer', sample: '3', type: 'num' }] },
    { code: 'YST310', name: 'IS 4923 YST 310 hollow section', family: 'RM', match: 'YST ?310|IS ?4923|SHS|RHS|CHS|TUBE|PIPE', ys: [[999, 310]],
      checks: [mtc('Yield strength', '{YS}', '{YSMIN}', null, 'MPa'), mtc('Tensile strength', 'min 450 MPa', 450, null, 'MPa'), { param: 'Section size / wall thickness', spec: 'As per PO and IS 4923 tolerance', min: null, max: null, unit: 'mm', method: 'Vernier / UT gauge', sample: '3', type: 'num' }, { param: 'Straightness', spec: 'max 0.2% of length', min: null, max: 0.2, unit: '%', method: 'String line', sample: '3', type: 'num' }] },
    { code: 'RM_GENERIC', name: 'Other raw material', family: 'RM', match: '', ys: null,
      checks: [mtc('Chemical composition', 'As per grade standard / PO', null, null, '-'), mtc('Mechanical properties', 'As per grade standard / PO', null, null, '-')] },
    { code: 'BO_FASTENER', name: 'Fasteners', family: 'BO', match: 'BOLT|SCREW|NUT|WASHER|STUD|\\bM\\d{1,2}\\b|DIN ?9\\d\\d|ISO ?4\\d\\d\\d',
      checks: [
        { param: 'Visual (burrs, dents, rust, damage)', spec: 'Free from defects', unit: '-', method: 'Visual', sample: '5', type: 'ok' },
        { param: 'Thread', spec: 'Go / no-go gauge as per size', unit: '-', method: 'Thread gauge', sample: '5', type: 'ok' },
        { param: 'Length / size', spec: 'As per PO', unit: 'mm', method: 'Vernier caliper', sample: '5', type: 'num' },
        { param: 'Property class marking (8.8 / 10.9 / A2-70)', spec: 'As per PO', unit: '-', method: 'Visual', sample: '5', type: 'ok' },
        { param: 'Surface finish / plating', spec: 'As per PO (e.g. zinc, HDG, plain)', unit: '-', method: 'Visual / coating gauge', sample: '5', type: 'ok' },
        { param: 'Test certificate / COC', spec: 'Received', unit: '-', method: 'Document review', sample: '1', type: 'ok' },
        { param: 'Quantity check', spec: 'Matches invoice / DC', unit: '-', method: 'Count', sample: '1', type: 'ok' }] },
    { code: 'BO_BUSH', name: 'Bushes / bearings', family: 'BO', match: 'BUSH|BUCHSE|BEARING|LAGER',
      checks: [
        { param: 'Visual (burrs, dents, damage, lube pockets)', spec: 'Free from defects', unit: '-', method: 'Visual', sample: '5', type: 'ok' },
        { param: 'Outside diameter', spec: 'As per drawing', unit: 'mm', method: 'Micrometer', sample: '5', type: 'num' },
        { param: 'Inside diameter', spec: 'As per drawing', unit: 'mm', method: 'Bore gauge', sample: '5', type: 'num' },
        { param: 'Length', spec: 'As per drawing', unit: 'mm', method: 'Vernier caliper', sample: '5', type: 'num' },
        { param: 'Make / approved equivalent', spec: 'As per PO / customer approval', unit: '-', method: 'Document review', sample: '1', type: 'ok' },
        { param: 'Material certificate / COC', spec: 'Received', unit: '-', method: 'Document review', sample: '1', type: 'ok' },
        { param: 'Quantity check', spec: 'Matches invoice / DC', unit: '-', method: 'Count', sample: '1', type: 'ok' }] },
    { code: 'BO_GENERIC', name: 'Bought-out / machined part', family: 'BO', match: '',
      checks: [
        { param: 'Visual (burrs, dents, rust, damage)', spec: 'Free from defects', unit: '-', method: 'Visual', sample: '5', type: 'ok' },
        { param: 'Critical dimension 1', spec: 'As per drawing', unit: 'mm', method: 'Micrometer / vernier', sample: '5', type: 'num' },
        { param: 'Critical dimension 2', spec: 'As per drawing', unit: 'mm', method: 'Vernier caliper', sample: '5', type: 'num' },
        { param: 'Bore / thread (if any)', spec: 'As per drawing', unit: '-', method: 'Bore / thread gauge', sample: '5', type: 'ok' },
        { param: 'Surface finish / plating', spec: 'As per drawing', unit: '-', method: 'Visual / coating gauge', sample: '5', type: 'ok' },
        { param: 'Hardness (if specified)', spec: 'As per drawing', unit: 'HRC', method: 'Hardness tester', sample: '3', type: 'num' },
        { param: 'Material / grade - TC review', spec: 'As per drawing / TC', unit: '-', method: 'TC review', sample: '1', type: 'ok' },
        { param: 'Marking / identification', spec: 'Part no. / lot marked', unit: '-', method: 'Visual', sample: '5', type: 'ok' },
        { param: 'Quantity check', spec: 'Matches invoice / DC', unit: '-', method: 'Count', sample: '1', type: 'ok' }] }
  ];
  /* plate thickness tolerance (typical, IS 1852 widths up to 2500 mm) - minus / plus in mm by nominal thickness band */
  var THK_TOL = [[8, 0.3, 0.6], [15, 0.3, 0.8], [25, 0.3, 1.0], [40, 0.3, 1.2], [999, 0.3, 1.4]];

  function canQA() { var u = M.me(); return !u || u.role === 'admin' || u.role === 'approver'; }
  function canEdit() { var u = M.me(); return !u || u.role !== 'viewer'; }
  function isAdmin() { var u = M.me(); return !u || u.role === 'admin'; }
  function db() { var d = M.data(); if (!d.iis) d.iis = []; if (!d.iisSpec) d.iisSpec = []; return d; }
  function specs() { var s = db().iisSpec; return s.length ? s : DEFAULT_SPECS; }
  function specByCode(code) { return specs().filter(function (s) { return s.code === code; })[0] || DEFAULT_SPECS.filter(function (s) { return s.code === code; })[0] || null; }
  function seedSpecs(force) {
    var d = db(); if (d.iisSpec.length && !force) return false;
    if (!canQA()) return false;
    d.iisSpec = DEFAULT_SPECS.map(function (s) { return Object.assign(JSON.parse(JSON.stringify(s)), { id: M.uid(), source: 'Default (typical limits - confirm with standard)', date: M.today() }); });
    M.save(); return true;
  }
  function matchSpec(text, family) {
    var t = String(text || '').toUpperCase();
    var list = specs().filter(function (s) { return s.family === family; });
    // specific codes first: E250 A / C before the generic E250 BR, Hardox 450 before 400
    var order = ['HARDOX450', 'HARDOX400', 'E350BR', 'E250A', 'E250C', 'E250BR', 'EN8', 'EN3B', 'YST310', 'BO_BUSH', 'BO_FASTENER'];
    list.sort(function (a, b) { var ia = order.indexOf(a.code), ib = order.indexOf(b.code); return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib); });
    for (var i = 0; i < list.length; i++) { var m = list[i].match; if (!m) continue; try { if (new RegExp(m, 'i').test(t)) return list[i]; } catch (e) { /* bad pattern in master */ } }
    return specByCode(family === 'RM' ? 'RM_GENERIC' : 'BO_GENERIC');
  }
  function tol(thk) { for (var i = 0; i < THK_TOL.length; i++) if (thk <= THK_TOL[i][0]) return THK_TOL[i]; return THK_TOL[THK_TOL.length - 1]; }
  function ysMin(spec, thk) { if (!spec || !spec.ys) return null; var t = thk || 10; for (var i = 0; i < spec.ys.length; i++) if (t < spec.ys[i][0] || i === spec.ys.length - 1) return spec.ys[i][1]; return null; }
  function buildChecks(type, spec, thk) {
    var base = type === 'RM' ? COMMON_RM.concat(spec ? spec.checks : []) : (spec ? spec.checks : []);
    return base.map(function (c) {
      var x = { param: c.param, spec: c.spec, min: c.min == null ? null : c.min, max: c.max == null ? null : c.max, unit: c.unit || '', method: c.method || '', sample: c.sample || '', type: c.type || 'num', obs: new Array(NOBS).fill('') };
      if (c.dyn === 'thk') {
        if (thk) { var t = tol(thk); x.spec = 'Nominal ' + thk + ' mm; -' + t[1] + ' / +' + t[2] + ' mm (typical IS 1852, confirm with PO)'; x.min = Math.round((thk - t[1]) * 100) / 100; x.max = Math.round((thk + t[2]) * 100) / 100; }
        else { x.spec = 'As per PO / IS 1852'; x.min = null; x.max = null; }
      }
      if (x.spec === '{YS}') { var ys = ysMin(spec, thk); x.spec = ys ? 'min ' + ys + ' MPa' + (thk ? ' (t = ' + thk + ' mm)' : '') : 'As per standard'; x.min = ys; }
      if (x.min === '{YSMIN}') x.min = ysMin(spec, thk);
      return x;
    });
  }

  /* ---------------- results ---------------- */
  function rowResult(c) {
    var vals = (c.obs || []).filter(function (v) { return String(v == null ? '' : v).trim() !== ''; });
    if (!vals.length) return '';
    if (c.type === 'ok') return vals.some(function (v) { return /^(NOT ?OK|NG|X|NO|FAIL|REJ)/i.test(String(v).trim()); }) ? 'NOT OK' : 'OK';
    var bad = vals.some(function (v) { var n = num(v); if (n == null) return /^(NOT ?OK|NG|X|FAIL)/i.test(String(v).trim()); return (c.min != null && n < Number(c.min)) || (c.max != null && n > Number(c.max)); });
    return bad ? 'NOT OK' : 'OK';
  }
  function overall(rec) {
    var r = (rec.checks || []).map(rowResult);
    if (r.indexOf('NOT OK') >= 0) return 'NOT OK';
    if (r.length && r.every(function (x) { return x === 'OK'; })) return 'OK';
    return r.some(function (x) { return x; }) ? 'Incomplete' : 'Not started';
  }

  /* ---------------- numbering ---------------- */
  function fy(dateStr) { var d = new Date(String(dateStr || M.today()).slice(0, 10) + 'T00:00:00'); var y = d.getFullYear(), m = d.getMonth(); var s = m >= 3 ? y : y - 1; return String(s).slice(2) + '-' + String(s + 1).slice(2); }
  function nextNo(dateStr) {
    var f = fy(dateStr), pre = 'IIS/' + UNIT + '/' + f + '/', max = 0;
    db().iis.forEach(function (r) { if (String(r.iisNo || '').indexOf(pre) === 0) { var n = parseInt(String(r.iisNo).slice(pre.length), 10); if (n > max) max = n; } });
    return pre + String(max + 1).padStart(4, '0');
  }

  /* ---------------- plan from a quotation ---------------- */
  function effQty(lines, l) { var q = num(l.qty) || 1, p = l.parentId, guard = 0; while (p && guard++ < 20) { var par = lines.filter(function (x) { return x.id === p; })[0]; if (!par) break; q *= (num(par.qty) || 1); p = par.parentId; } return q; }
  function buildPlan(rfq) {
    var snap = rfq && rfq.snapshot; var lines = snap && snap.lines || [];
    var lot = num(rfq.lot) || 1, hasKids = {}; lines.forEach(function (l) { if (l.parentId) hasKids[l.parentId] = true; });
    var rm = {}, bo = {};
    lines.forEach(function (l) {
      if (hasKids[l.id] || l.kind === 'ASSY') return;
      if (l.scope && String(l.scope).toUpperCase() !== 'MTPL') return;
      var q = effQty(lines, l) * lot;
      if (l.kind === 'BOP') {
        var bk = M.norm(l.partNo || l.desc); if (!bk) return;
        var sp = matchSpec((l.partNo || '') + ' ' + (l.desc || ''), 'BO');
        if (!bo[bk]) bo[bk] = { key: 'BO|' + bk, type: 'BO', partNo: l.partNo || '', desc: l.desc || '', make: l.remarks || '', qty: 0, specCode: sp.code, specName: sp.name };
        bo[bk].qty += q; return;
      }
      var gradeTxt = l.grade || l.drawingGrade || '';
      var spec = matchSpec(gradeTxt + ' ' + (l.kind === 'TUBE' ? 'TUBE ' : '') + (l.desc || ''), 'RM');
      var thk = l.kind === 'PLATE' ? num(l.thk) : null;
      var sec = l.kind === 'PLATE' ? (thk ? thk + ' mm plate' : 'plate') : (l.size || String(l.desc || '').toUpperCase().replace(/\s+X\s+\d+\s*(LG|LONG|L)?\s*$/, '')).slice(0, 60);
      var key = 'RM|' + spec.code + '|' + l.kind + '|' + (thk || M.norm(sec));
      var w = M.unitWeight(l).wt;
      if (!rm[key]) rm[key] = { key: key, type: 'RM', kind: l.kind, grade: gradeTxt || spec.name, specCode: spec.code, specName: spec.name, thk: thk, section: sec, kg: 0, kgMissing: 0, parts: [] };
      if (w != null) rm[key].kg += w * q; else rm[key].kgMissing++;
      rm[key].parts.push(l.partNo || l.desc);
    });
    var list = function (o) { return Object.keys(o).map(function (k) { return o[k]; }); };
    return { rfq: rfq, rm: list(rm).sort(function (a, b) { return String(a.specCode).localeCompare(b.specCode) || (a.thk || 0) - (b.thk || 0); }), bo: list(bo).sort(function (a, b) { return String(a.partNo).localeCompare(b.partNo); }) };
  }
  function iisFor(planKey, rfqNo) { return db().iis.filter(function (r) { return r.planKey === planKey && r.rfqNo === rfqNo; }); }

  /* ---------------- create / open / save ---------------- */
  function blank(type, from) {
    var d = M.today(), u = M.me();
    var spec = from && from.specCode ? specByCode(from.specCode) : specByCode(type === 'RM' ? 'E250BR' : 'BO_GENERIC');
    var rfq = V.plan && V.plan.rfq;
    var rec = {
      id: M.uid(), iisNo: nextNo(d), type: type, date: d, grpoNo: '', grpoDate: d, supplier: '', invoiceNo: '', poNo: '', itemCode: '',
      desc: from ? (type === 'RM' ? (from.kind === 'PLATE' && from.thk ? from.thk + ' MM PLATE ' : (from.section || '') + ' ') + (from.grade || '') : (from.partNo ? from.partNo + ' - ' : '') + (from.desc || '')) : '',
      grade: from && type === 'RM' ? from.grade : '', specCode: spec ? spec.code : '', thk: from && from.thk || null,
      qty: from ? (type === 'RM' ? Math.round(from.kg) : from.qty) : null, qtyUnit: type === 'RM' ? 'kg' : 'nos', qtyInspected: '',
      heatNo: '', mtcNo: '', drawingNo: from && type === 'BO' ? from.partNo : '', make: from && from.make || '',
      sampling: type === 'RM' ? 'Each heat: 3 readings per plate, min. 3 plates' : '5 pcs per lot or 100% for safety parts', location: '',
      customer: rfq ? rfq.customer : '', rfqNo: rfq ? rfq.rfqNo : '', rfqRev: rfq ? (rfq.rev || '') : '', planKey: from ? from.key : '',
      special: ($('#iisSpecial') && $('#iisSpecial').value.trim()) || '', checks: buildChecks(type, spec, from && from.thk),
      remarks: '', ncrNo: '', decision: 'Pending', receivedBy: '', inspectedBy: u ? (u.name || u.username) : '', createdAt: new Date().toISOString()
    };
    return rec;
  }
  function openRec(rec, isNew) { V.open = JSON.parse(JSON.stringify(rec)); V.isNew = !!isNew; renderEditor(); var el = $('#iisEditor'); if (el) { el.hidden = false; el.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }
  function collect() {
    var r = V.open; if (!r) return null;
    $$('#iisEditor [data-f]').forEach(function (el) { var k = el.dataset.f, v = el.value; r[k] = (k === 'qty' || k === 'thk') ? num(v) : v; });
    $$('#iisEditor [data-c]').forEach(function (el) { var i = +el.dataset.i, k = el.dataset.c, c = r.checks[i]; if (!c) return; if (k === 'obs') c.obs[+el.dataset.o] = el.value; else if (k === 'min' || k === 'max') c[k] = num(el.value); else c[k] = el.value; });
    return r;
  }
  function saveOpen() {
    var r = collect(); if (!r) return;
    if (!r.supplier.trim() || !r.desc.trim()) { msg('Enter at least the supplier and the description before saving.', true); return; }
    var list = db().iis, i = list.findIndex(function (x) { return x.id === r.id; });
    if (i < 0 && list.some(function (x) { return x.iisNo === r.iisNo; })) r.iisNo = nextNo(r.date);
    r.result = overall(r);
    if (i >= 0) { var prev = list[i]; if (prev.locked && !isAdmin()) { msg('This IIS is decided and locked. Only an administrator can change it.', true); return; } list[i] = r; } else list.push(r);
    M.save(); V.isNew = false; msg('Saved ' + r.iisNo + ' · result ' + r.result + (FINAL.indexOf(r.decision) >= 0 ? ' · decision sent to the server for QA check' : ''));
    render(); setTimeout(function () { var fresh = db().iis.filter(function (x) { return x.id === r.id; })[0]; if (fresh) { V.open = JSON.parse(JSON.stringify(fresh)); renderEditor(); } }, 1500);
  }
  function deleteOpen() {
    var r = V.open; if (!r) return;
    var list = db().iis, i = list.findIndex(function (x) { return x.id === r.id; });
    if (i < 0) { closeEditor(); return; }
    if (list[i].locked && !isAdmin()) { msg('A decided IIS can only be deleted by an administrator.', true); return; }
    if (!confirm('Delete ' + r.iisNo + '?')) return;
    list.splice(i, 1); M.save(); closeEditor(); render();
  }
  function closeEditor() { V.open = null; var el = $('#iisEditor'); if (el) { el.hidden = true; el.innerHTML = ''; } }
  function msg(t, err) { var el = $('#iisMsg'); if (el) { el.textContent = t; el.className = 'status ' + (err ? 'err' : 'ok'); } if (window.RFQ_APP && RFQ_APP.toast) RFQ_APP.toast(t); }
  function respec() {
    var r = collect(); if (!r) return;
    var sp = specByCode(r.specCode); if (!sp) return;
    if (r.checks.some(function (c) { return c.obs.some(function (o) { return String(o).trim(); }); }) && !confirm('Rebuild the check list from ' + sp.name + '? Observations already typed will be cleared.')) return;
    r.checks = buildChecks(r.type, sp, num(r.thk)); renderEditor();
  }

  /* ---------------- rendering ---------------- */
  function rfqOptions() {
    var rf = db().rfqs.slice().sort(function (a, b) { var wa = a.status === 'Won' ? 0 : 1, wb = b.status === 'Won' ? 0 : 1; return wa - wb || String(b.date || b.savedDate || '').localeCompare(String(a.date || a.savedDate || '')); });
    return '<option value="">Select a saved quotation…</option>' + rf.map(function (r) { return '<option value="' + esc(r.id) + '"' + (V.plan && V.plan.rfq && V.plan.rfq.id === r.id ? ' selected' : '') + '>' + esc((r.rfqNo || '') + ' · ' + (r.customer || '') + ' · ' + (r.mainDrg || r.title || '') + (r.rev ? ' rev ' + r.rev : '') + ' · ' + (r.status || '')) + '</option>'; }).join('');
  }
  function render() {
    var panel = $('#iisPanel'); if (!panel) return;
    var list = db().iis, mm = M.today().slice(0, 7);
    var cnt = function (f) { return list.filter(f).length; };
    $('#iisTiles').innerHTML = [['IIS records', list.length], ['Pending decision', cnt(function (r) { return FINAL.indexOf(r.decision) < 0; })], ['Accepted', cnt(function (r) { return r.decision === 'Accepted'; })], ['Under deviation', cnt(function (r) { return r.decision === 'Accepted under deviation'; })], ['Rejected', cnt(function (r) { return r.decision === 'Rejected'; })], ['This month', cnt(function (r) { return String(r.date || '').slice(0, 7) === mm; })]].map(function (t, i) { return '<div class="tile' + (i === 1 && t[1] ? ' main' : '') + '"><div class="k">' + t[0] + '</div><div class="v">' + t[1] + '</div></div>'; }).join('');
    $('#iisRfq').innerHTML = rfqOptions();
    $('#iisNewRm').disabled = $('#iisNewBo').disabled = !canEdit();
    renderPlan(); renderRegister(); renderSpecs();
  }
  function renderPlan() {
    var box = $('#iisPlan'); if (!box) return;
    var p = V.plan;
    if (!p) { box.innerHTML = '<p class="note">Pick a saved quotation (Won first) and press <b>Build inspection plan</b>. Raw material is grouped by grade and thickness / section with the kg for the lot; bought-out items are listed with their quantity. Each row creates a pre-filled IIS.</p>'; return; }
    var rfqNo = p.rfq.rfqNo;
    var rmRows = p.rm.map(function (g) {
      var done = iisFor(g.key, rfqNo);
      return '<tr><td>' + esc(g.specName) + '<small>' + esc(g.grade) + '</small></td><td>' + esc(g.kind) + '</td><td>' + esc(g.thk ? g.thk + ' mm' : g.section) + '</td><td class="num">' + inr(g.kg, 1) + (g.kgMissing ? '<small class="due-late">' + g.kgMissing + ' line(s) without weight</small>' : '') + '</td><td>' + esc(g.parts.slice(0, 6).join(', ') + (g.parts.length > 6 ? ' +' + (g.parts.length - 6) : '')) + '</td><td>' + (done.length ? done.map(function (r) { return '<a href="#" data-iisopen="' + esc(r.id) + '">' + esc(r.iisNo) + '</a> <small>' + esc(r.decision) + '</small>'; }).join('<br>') : '<span class="note">none yet</span>') + '</td><td><button class="btn ghost sm" type="button" data-plan="' + esc(g.key) + '"' + (canEdit() ? '' : ' disabled') + '>Create IIS</button></td></tr>';
    }).join('');
    var boRows = p.bo.map(function (g) {
      var done = iisFor(g.key, rfqNo);
      return '<tr><td>' + esc(g.partNo) + '</td><td>' + esc(g.desc) + '</td><td>' + esc(g.specName) + '</td><td class="num">' + inr(g.qty) + '</td><td>' + (done.length ? done.map(function (r) { return '<a href="#" data-iisopen="' + esc(r.id) + '">' + esc(r.iisNo) + '</a> <small>' + esc(r.decision) + '</small>'; }).join('<br>') : '<span class="note">none yet</span>') + '</td><td><button class="btn ghost sm" type="button" data-plan="' + esc(g.key) + '"' + (canEdit() ? '' : ' disabled') + '>Create IIS</button></td></tr>';
    }).join('');
    box.innerHTML = '<p class="note">' + esc(rfqNo + ' · ' + (p.rfq.customer || '') + ' · lot ' + (p.rfq.lot || 1) + ' · status ' + (p.rfq.status || '')) + (p.rfq.status !== 'Won' ? ' <span class="chip warn">not yet Won - plan is for preparation only</span>' : '') + '</p>' +
      '<h3 class="sub-h">Raw material (' + p.rm.length + ' groups)</h3>' + (p.rm.length ? '<div class="scroll"><table class="iis-table"><thead><tr><th>Specification</th><th>Kind</th><th>Thk / section</th><th>Kg for lot</th><th>Parts</th><th>IIS raised</th><th></th></tr></thead><tbody>' + rmRows + '</tbody></table></div>' : '<p class="note">No raw-material lines in this quotation.</p>') +
      '<h3 class="sub-h">Bought-out (' + p.bo.length + ' items)</h3>' + (p.bo.length ? '<div class="scroll"><table class="iis-table"><thead><tr><th>Part no</th><th>Description</th><th>Check list</th><th>Qty for lot</th><th>IIS raised</th><th></th></tr></thead><tbody>' + boRows + '</tbody></table></div>' : '<p class="note">No bought-out lines in this quotation.</p>');
    $$('#iisPlan [data-plan]').forEach(function (b) { b.onclick = function () { var k = b.dataset.plan, g = p.rm.concat(p.bo).filter(function (x) { return x.key === k; })[0]; if (g) openRec(blank(g.type, g), true); }; });
    bindOpenLinks('#iisPlan');
  }
  function filtered() {
    var f = V.filter, q = f.q.toUpperCase();
    return db().iis.filter(function (r) {
      if (f.type && r.type !== f.type) return false;
      if (f.decision && (r.decision || 'Pending') !== f.decision) return false;
      if (q && [r.iisNo, r.supplier, r.desc, r.grade, r.grpoNo, r.poNo, r.heatNo, r.rfqNo, r.customer].join(' ').toUpperCase().indexOf(q) < 0) return false;
      return true;
    }).sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')) || String(b.iisNo).localeCompare(String(a.iisNo)); });
  }
  function bindOpenLinks(scope) { $$(scope + ' [data-iisopen]').forEach(function (a) { a.onclick = function (e) { e.preventDefault(); var r = db().iis.filter(function (x) { return x.id === a.dataset.iisopen; })[0]; if (r) openRec(r, false); }; }); }
  function renderRegister() {
    var rows = filtered();
    $('#iisCount').textContent = rows.length + ' of ' + db().iis.length + ' IIS';
    $('#iisRegister').innerHTML = rows.length ? '<table class="iis-table"><thead><tr><th>IIS no</th><th>Date</th><th>Type</th><th>GRPO</th><th>Supplier</th><th>Description</th><th>Grade / spec</th><th>Qty</th><th>Heat / MTC</th><th>Quotation</th><th>Result</th><th>Decision</th><th>By</th></tr></thead><tbody>' + rows.map(function (r) {
      var res = overall(r), dc = r.decision || 'Pending';
      return '<tr><td><a href="#" data-iisopen="' + esc(r.id) + '">' + esc(r.iisNo) + '</a></td><td>' + esc(r.date) + '</td><td>' + (r.type === 'RM' ? 'Raw material' : 'Bought-out') + '</td><td>' + esc(r.grpoNo) + '</td><td>' + esc(r.supplier) + '</td><td>' + esc(r.desc) + '</td><td>' + esc(r.grade || (specByCode(r.specCode) || {}).name || '') + '</td><td class="num">' + inr(r.qty) + ' ' + esc(r.qtyUnit || '') + '</td><td>' + esc([r.heatNo, r.mtcNo].filter(Boolean).join(' / ')) + '</td><td>' + esc([r.rfqNo, r.customer].filter(Boolean).join(' · ')) + '</td><td><span class="res ' + (res === 'OK' ? 'ok' : res === 'NOT OK' ? 'bad' : 'pend') + '">' + esc(res) + '</span></td><td><span class="res ' + (dc === 'Accepted' ? 'ok' : dc === 'Rejected' ? 'bad' : dc === 'Accepted under deviation' ? 'dev' : 'pend') + '">' + esc(dc) + '</span>' + (r.ncrNo ? '<small>NCR ' + esc(r.ncrNo) + '</small>' : '') + '</td><td>' + esc(r.decidedName || r.inspectedBy || r.updatedBy || '') + '</td></tr>';
    }).join('') + '</tbody></table>' : '<div class="empty">No IIS yet. Create one from a quotation plan, or with New raw-material IIS / New bought-out IIS.</div>';
    bindOpenLinks('#iisRegister');
  }
  function fld(label, key, val, opt) {
    opt = opt || {}; var dis = opt.ro ? ' disabled' : '';
    if (opt.select) return '<div class="fld' + (opt.wide ? ' wide' : '') + '"><label>' + esc(label) + '</label><select data-f="' + key + '"' + dis + '>' + opt.select.map(function (o) { var v = typeof o === 'string' ? o : o[0], t = typeof o === 'string' ? o : o[1]; return '<option value="' + esc(v) + '"' + (String(val) === String(v) ? ' selected' : '') + '>' + esc(t) + '</option>'; }).join('') + '</select></div>';
    if (opt.area) return '<div class="fld wide"><label>' + esc(label) + '</label><textarea data-f="' + key + '" rows="2"' + dis + '>' + esc(val) + '</textarea></div>';
    return '<div class="fld' + (opt.wide ? ' wide' : '') + '"><label>' + esc(label) + '</label><input data-f="' + key + '" value="' + esc(val == null ? '' : val) + '"' + (opt.type ? ' type="' + opt.type + '"' : '') + dis + '></div>';
  }
  function renderEditor() {
    var el = $('#iisEditor'), r = V.open; if (!el || !r) return;
    var locked = !!r.locked && !isAdmin(), ro = locked || !canEdit();
    var specOpts = specs().filter(function (s) { return s.family === r.type; }).map(function (s) { return [s.code, s.name]; });
    var decOpts = DECISIONS.map(function (d) { return [d, d + (FINAL.indexOf(d) >= 0 && !canQA() ? ' (QA only)' : '')]; });
    var res = overall(r);
    var checks = r.checks.map(function (c, i) {
      var rr = rowResult(c), d = ro ? ' disabled' : '';
      return '<tr><td class="num">' + (i + 1) + '</td><td><input data-c="param" data-i="' + i + '" value="' + esc(c.param) + '"' + d + '></td><td><input data-c="spec" data-i="' + i + '" value="' + esc(c.spec) + '"' + d + '></td><td><input class="num-in" data-c="min" data-i="' + i + '" value="' + esc(c.min == null ? '' : c.min) + '"' + d + '></td><td><input class="num-in" data-c="max" data-i="' + i + '" value="' + esc(c.max == null ? '' : c.max) + '"' + d + '></td><td><input class="num-in" data-c="unit" data-i="' + i + '" value="' + esc(c.unit) + '"' + d + '></td><td><input data-c="method" data-i="' + i + '" value="' + esc(c.method) + '"' + d + '></td><td><input class="num-in" data-c="sample" data-i="' + i + '" value="' + esc(c.sample) + '"' + d + '></td>' +
        c.obs.map(function (o, k) { return '<td><input class="obs" data-c="obs" data-i="' + i + '" data-o="' + k + '" value="' + esc(o) + '" placeholder="' + (c.type === 'ok' ? 'OK' : '') + '"' + d + '></td>'; }).join('') +
        '<td><span class="res ' + (rr === 'OK' ? 'ok' : rr === 'NOT OK' ? 'bad' : 'pend') + '" data-rr="' + i + '">' + (rr || '—') + '</span></td></tr>';
    }).join('');
    el.innerHTML = '<div class="hd"><div><h2>' + esc(r.iisNo) + ' · ' + (r.type === 'RM' ? 'Raw material' : 'Bought-out') + ' IIS</h2><span class="note">Format ' + esc(FORMAT[r.type]) + ' · rev ' + esc(FORMAT_REV) + (r.locked ? ' · <b>locked</b> after QA decision by ' + esc(r.decidedName || r.decidedBy || '') + ' on ' + esc(String(r.decidedAt || '').slice(0, 10)) : '') + '</span></div>' +
      '<div class="export"><button class="btn ghost sm" type="button" id="iisPrint">Print</button><button class="btn ghost sm" type="button" id="iisXls">Export this IIS (Excel)</button>' + (ro ? '' : '<button class="btn ghost sm" type="button" id="iisDel">Delete</button><button class="btn" type="button" id="iisSave">Save IIS</button>') + '<button class="btn ghost sm" type="button" id="iisClose">Close</button></div></div>' +
      '<div class="bd"><div class="fields">' +
      fld('IIS no.', 'iisNo', r.iisNo, { ro: true }) + fld('Inspection date', 'date', r.date, { type: 'date', ro: ro }) + fld('GRPO no.', 'grpoNo', r.grpoNo, { ro: ro }) + fld('GRPO date', 'grpoDate', r.grpoDate, { type: 'date', ro: ro }) +
      fld('Supplier *', 'supplier', r.supplier, { ro: ro, wide: true }) + fld('Supplier invoice / DC no.', 'invoiceNo', r.invoiceNo, { ro: ro }) + fld('PO no.', 'poNo', r.poNo, { ro: ro }) + fld('Item code', 'itemCode', r.itemCode, { ro: ro }) +
      fld('Description *', 'desc', r.desc, { ro: ro, wide: true }) + (r.type === 'RM' ? fld('Grade (PO / drawing)', 'grade', r.grade, { ro: ro }) + fld('Nominal thickness (mm)', 'thk', r.thk, { ro: ro }) + fld('Heat no. / cast no.', 'heatNo', r.heatNo, { ro: ro }) + fld('MTC no. & date (EN 10204 3.1)', 'mtcNo', r.mtcNo, { ro: ro }) : fld('Drawing no. / rev', 'drawingNo', r.drawingNo, { ro: ro }) + fld('Make / approved equivalent', 'make', r.make, { ro: ro }) + fld('Test certificate / COC', 'mtcNo', r.mtcNo, { ro: ro }) + fld('Qty inspected', 'qtyInspected', r.qtyInspected, { ro: ro })) +
      fld('Qty received', 'qty', r.qty, { ro: ro }) + fld('Unit', 'qtyUnit', r.qtyUnit, { ro: ro, select: ['kg', 'nos', 'm', 'set'] }) + fld('Check list (specification master)', 'specCode', r.specCode, { ro: ro, select: specOpts }) +
      fld('Sampling plan', 'sampling', r.sampling, { ro: ro, wide: true }) + fld('Storage location', 'location', r.location, { ro: ro }) + fld('Customer / project', 'customer', r.customer, { ro: ro }) + fld('Quotation (RFQ) no. / rev', 'rfqNo', r.rfqNo + (r.rfqRev ? '' : ''), { ro: true }) +
      fld('Customer special requirements (from quotation / clarifications)', 'special', r.special, { ro: ro, area: true }) +
      '</div>' + (ro ? '' : '<p class="note mt"><button class="btn ghost sm" type="button" id="iisRespec">Rebuild check list from master</button> Thickness tolerance and yield strength follow the nominal thickness. Type a number for measured checks, OK / NOT OK for the others.</p>') +
      '<div class="scroll mt"><table class="iis-table iis-checks"><thead><tr><th>No</th><th>Parameter</th><th>Specification / standard</th><th>Min</th><th>Max</th><th>Unit</th><th>Method / instrument</th><th>Sample</th>' + Array.from({ length: NOBS }, function (_, k) { return '<th>Obs ' + (k + 1) + '</th>'; }).join('') + '<th>Result</th></tr></thead><tbody>' + checks + '</tbody></table></div>' +
      '<div class="fields mt"><div class="fld"><label>Overall result (automatic)</label><div class="res big ' + (res === 'OK' ? 'ok' : res === 'NOT OK' ? 'bad' : 'pend') + '" id="iisOverall">' + esc(res) + '</div></div>' +
      fld('QA decision', 'decision', r.decision || 'Pending', { ro: locked || !canEdit(), select: decOpts }) + fld('NCR no. (needed to reject)', 'ncrNo', r.ncrNo, { ro: ro }) +
      fld('Remarks / deviation (needed for acceptance under deviation)', 'remarks', r.remarks, { ro: ro, area: true }) +
      fld('Received by (Stores)', 'receivedBy', r.receivedBy, { ro: ro }) + fld('Inspected by (QC)', 'inspectedBy', r.inspectedBy, { ro: ro }) + '<div class="fld"><label>Approved by (QA head)</label><input disabled value="' + esc(r.decidedName ? r.decidedName + ' · ' + String(r.decidedAt || '').slice(0, 10) : 'set by the server on QA decision') + '"></div></div>' +
      '<p class="status" id="iisMsg"></p></div>';
    var on = function (id, fn) { var b = document.getElementById(id); if (b) b.onclick = fn; };
    on('iisSave', saveOpen); on('iisDel', deleteOpen); on('iisClose', closeEditor); on('iisRespec', respec);
    on('iisXls', function () { collect(); exportOne(V.open); }); on('iisPrint', function () { collect(); printOne(V.open); });
    $$('#iisEditor [data-c="obs"], #iisEditor [data-c="min"], #iisEditor [data-c="max"]').forEach(function (inp) { inp.oninput = function () { collect(); var i = +inp.dataset.i, rr = rowResult(V.open.checks[i]), s = document.querySelector('#iisEditor [data-rr="' + i + '"]'); if (s) { s.textContent = rr || '—'; s.className = 'res ' + (rr === 'OK' ? 'ok' : rr === 'NOT OK' ? 'bad' : 'pend'); } var o = overall(V.open), ov = $('#iisOverall'); ov.textContent = o; ov.className = 'res big ' + (o === 'OK' ? 'ok' : o === 'NOT OK' ? 'bad' : 'pend'); }; });
    var sc = document.querySelector('#iisEditor [data-f="specCode"]'); if (sc) sc.onchange = respec;
  }
  function renderSpecs() {
    var box = $('#iisSpecs'); if (!box) return;
    var list = specs(), dbHas = db().iisSpec.length > 0, qa = canQA();
    $('#iisSpecNote').textContent = (dbHas ? 'Stored master' : 'Built-in defaults (not yet saved)') + ' · ' + list.length + ' check lists · typical limits, confirm against the current standard / PO' + (qa ? '' : ' · editing: approvers and administrators');
    $('#iisSpecSeed').hidden = !qa; $('#iisSpecSeed').textContent = dbHas ? 'Reset master to defaults' : 'Save defaults as master';
    box.innerHTML = list.map(function (s) {
      return '<details class="iis-spec"><summary><b>' + esc(s.name) + '</b> <span class="note">' + esc(s.code) + ' · ' + (s.family === 'RM' ? 'raw material' : 'bought-out') + ' · ' + s.checks.length + ' grade checks' + (s.match ? ' · matches /' + esc(s.match) + '/' : ' · fallback') + '</span></summary><div class="scroll"><table class="iis-table"><thead><tr><th>Parameter</th><th>Specification</th><th>Min</th><th>Max</th><th>Unit</th><th>Method</th></tr></thead><tbody>' +
        s.checks.map(function (c, i) { var d = qa && dbHas ? '' : ' disabled'; return '<tr><td>' + esc(c.param) + '</td><td><input data-sc="' + esc(s.code) + '" data-si="' + i + '" data-sk="spec" value="' + esc(c.spec) + '"' + d + '></td><td><input class="num-in" data-sc="' + esc(s.code) + '" data-si="' + i + '" data-sk="min" value="' + esc(c.min == null || typeof c.min === 'string' ? (c.min || '') : c.min) + '"' + d + '></td><td><input class="num-in" data-sc="' + esc(s.code) + '" data-si="' + i + '" data-sk="max" value="' + esc(c.max == null ? '' : c.max) + '"' + d + '></td><td>' + esc(c.unit) + '</td><td>' + esc(c.method) + '</td></tr>'; }).join('') + '</tbody></table></div></details>';
    }).join('') + '<p class="note">Common raw-material checks added to every raw-material IIS: ' + esc(COMMON_RM.map(function (c) { return c.param; }).join(' · ')) + '.</p>';
    $$('#iisSpecs [data-sc]').forEach(function (inp) { inp.onchange = function () { var s = db().iisSpec.filter(function (x) { return x.code === inp.dataset.sc; })[0]; if (!s) return; var c = s.checks[+inp.dataset.si], k = inp.dataset.sk; if (!c) return; c[k] = k === 'spec' ? inp.value : (String(inp.value).charAt(0) === '{' ? inp.value : num(inp.value)); s.date = M.today(); s.source = 'Edited by ' + ((M.me() || {}).name || 'user'); M.save(); }; });
  }

  /* ---------------- Excel exports ---------------- */
  function download(blob, name) { var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 1500); }
  var thin = { style: 'thin', color: { argb: 'FF999999' } }, BORDER = { top: thin, left: thin, bottom: thin, right: thin };
  var FILL = function (argb) { return { type: 'pattern', pattern: 'solid', fgColor: { argb: argb } }; };
  function iisSheet(wb, r) {
    var name = String(r.iisNo || 'IIS').replace(/[\\\/\?\*\[\]:]/g, '-').slice(-31);
    var ws = wb.addWorksheet(name, { pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    var widths = [5, 38, 34, 8, 8, 8, 24, 7, 9, 9, 9, 9, 9, 10]; widths.forEach(function (w, i) { ws.getColumn(i + 1).width = w; });
    var company = (window.QUOTE_COMPANY && (window.QUOTE_COMPANY.name || window.QUOTE_COMPANY.companyName)) || 'MICRO-TECH C.N.C. PRIVATE LIMITED';
    ws.mergeCells('A1:N1'); ws.getCell('A1').value = company + ', UNIT-' + UNIT.replace(/^U/, ''); ws.getCell('A1').font = { bold: true, size: 13, color: { argb: 'FFFFFFFF' } }; ws.getCell('A1').fill = FILL('FF1F3864');
    ws.mergeCells('A2:I2'); ws.getCell('A2').value = 'INCOMING INSPECTION SHEET (IIS) - ' + (r.type === 'RM' ? 'RAW MATERIAL' : 'BOUGHT-OUT / MACHINED PARTS'); ws.getCell('A2').font = { bold: true, size: 12 };
    ws.getCell('J2').value = 'Format no.'; ws.mergeCells('K2:N2'); ws.getCell('K2').value = FORMAT[r.type];
    ws.mergeCells('A3:I3'); ws.getCell('A3').value = 'Result column is automatic: numeric observations against Min / Max, OK / NOT OK for visual and document checks.'; ws.getCell('A3').font = { italic: true, size: 9 };
    ws.getCell('J3').value = 'Rev / date'; ws.mergeCells('K3:N3'); ws.getCell('K3').value = FORMAT_REV;
    var hdr = r.type === 'RM'
      ? [['IIS no.', r.iisNo, 'Inspection date', r.date], ['GRPO no.', r.grpoNo, 'GRPO date', r.grpoDate], ['Supplier', r.supplier, 'Supplier invoice / DC no.', r.invoiceNo], ['PO no.', r.poNo, 'Item code', r.itemCode], ['Description', r.desc, 'Grade (PO / drawing)', r.grade], ['Qty received', (r.qty == null ? '' : r.qty) + ' ' + (r.qtyUnit || ''), 'Heat no. / cast no.', r.heatNo], ['MTC no. & date (EN 10204 3.1)', r.mtcNo, 'Project / customer', r.customer], ['Sampling plan', r.sampling, 'Storage location', r.location], ['Quotation (RFQ) no.', [r.rfqNo, r.rfqRev ? 'rev ' + r.rfqRev : ''].filter(Boolean).join(' '), 'Check list', (specByCode(r.specCode) || {}).name || r.specCode]]
      : [['IIS no.', r.iisNo, 'Inspection date', r.date], ['GRPO no.', r.grpoNo, 'GRPO date', r.grpoDate], ['Supplier', r.supplier, 'Supplier invoice / DC no.', r.invoiceNo], ['PO no.', r.poNo, 'Item code', r.itemCode], ['Description / part no.', r.desc, 'Drawing no. / rev', r.drawingNo], ['Qty received', (r.qty == null ? '' : r.qty) + ' ' + (r.qtyUnit || ''), 'Qty inspected', r.qtyInspected], ['Make / approved equivalent', r.make, 'Test certificate / COC', r.mtcNo], ['Sampling plan', r.sampling, 'Storage location', r.location], ['Quotation (RFQ) no.', [r.rfqNo, r.rfqRev ? 'rev ' + r.rfqRev : ''].filter(Boolean).join(' '), 'Project / customer', r.customer]];
    var row = 4;
    hdr.forEach(function (h) { ws.getCell('A' + row).value = h[0]; ws.mergeCells('A' + row + ':B' + row); ws.mergeCells('C' + row + ':F' + row); ws.getCell('C' + row).value = h[1] || ''; ws.getCell('G' + row).value = h[2]; ws.mergeCells('H' + row + ':N' + row); ws.getCell('H' + row).value = h[3] || ''; ['A', 'G'].forEach(function (c) { ws.getCell(c + row).font = { bold: true, size: 9 }; }); ['A', 'C', 'G', 'H'].forEach(function (c) { ws.getCell(c + row).border = BORDER; }); row++; });
    if (r.special) { ws.getCell('A' + row).value = 'Customer special requirements'; ws.getCell('A' + row).font = { bold: true, size: 9 }; ws.mergeCells('A' + row + ':B' + row); ws.mergeCells('C' + row + ':N' + row); ws.getCell('C' + row).value = r.special; ws.getCell('C' + row).alignment = { wrapText: true }; ws.getRow(row).height = 30; row++; }
    row++;
    ws.mergeCells('A' + row + ':N' + row); ws.getCell('A' + row).value = 'INSPECTION CHECKS'; ws.getCell('A' + row).font = { bold: true }; ws.getCell('A' + row).fill = FILL('FFD9E1F2'); row++;
    var heads = ['No', 'Parameter', 'Specification / standard', 'Min', 'Max', 'Unit', 'Method / instrument', 'Sample', 'Obs 1', 'Obs 2', 'Obs 3', 'Obs 4', 'Obs 5', 'Result'];
    heads.forEach(function (h, i) { var c = ws.getCell(row, i + 1); c.value = h; c.font = { bold: true, size: 9 }; c.fill = FILL('FFD9E1F2'); c.border = BORDER; c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; });
    var first = row + 1;
    (r.checks || []).forEach(function (ck, i) {
      row++; var vals = [i + 1, ck.param, ck.spec, ck.min, ck.max, ck.unit, ck.method, ck.sample].concat(ck.obs.map(function (o) { var n = num(o); return n != null && String(o).trim() === String(n) ? n : (o || null); }));
      vals.forEach(function (v, k) { var c = ws.getCell(row, k + 1); c.value = v == null ? null : v; c.border = BORDER; c.alignment = { vertical: 'middle', wrapText: k === 1 || k === 2 }; if (k >= 8 && k <= 12) c.fill = FILL('FFFFFF99'); });
      var rr = 'I' + row + ':M' + row, f;
      if (ck.type === 'ok') f = 'IF(COUNTA(' + rr + ')=0,"",IF(COUNTIF(' + rr + ',"NOT OK")+COUNTIF(' + rr + ',"NG")>0,"NOT OK","OK"))';
      else f = 'IF(COUNT(' + rr + ')=0,"",IF(AND(' + (ck.min != null ? 'MIN(' + rr + ')>=D' + row : 'TRUE') + ',' + (ck.max != null ? 'MAX(' + rr + ')<=E' + row : 'TRUE') + '),"OK","NOT OK"))';
      var res = ws.getCell(row, 14); res.value = { formula: f, result: rowResult(ck) }; res.border = BORDER; res.font = { bold: true }; res.alignment = { horizontal: 'center' };
    });
    var last = row; row += 2;
    ws.getCell('A' + row).value = 'Overall result'; ws.mergeCells('A' + row + ':B' + row); ws.getCell('A' + row).font = { bold: true };
    ws.mergeCells('C' + row + ':F' + row); ws.getCell('C' + row).value = { formula: 'IF(COUNTIF(N' + first + ':N' + last + ',"NOT OK")>0,"NOT OK",IF(COUNTIF(N' + first + ':N' + last + ',"OK")=' + (last - first + 1) + ',"OK","INCOMPLETE"))', result: overall(r).toUpperCase() }; ws.getCell('C' + row).font = { bold: true };
    ws.getCell('G' + row).value = 'Decision'; ws.getCell('G' + row).font = { bold: true }; ws.mergeCells('H' + row + ':N' + row); ws.getCell('H' + row).value = (r.decision || 'Pending') + (r.decidedName ? ' · ' + r.decidedName + ' · ' + String(r.decidedAt || '').slice(0, 10) : '');
    row++; ws.getCell('A' + row).value = 'Remarks / deviation'; ws.mergeCells('A' + row + ':B' + row); ws.mergeCells('C' + row + ':N' + row); ws.getCell('C' + row).value = r.remarks || '';
    row++; ws.getCell('A' + row).value = 'NCR no. (if rejected)'; ws.mergeCells('A' + row + ':B' + row); ws.mergeCells('C' + row + ':N' + row); ws.getCell('C' + row).value = r.ncrNo || '';
    row += 2; [['A', 'Received by (Stores)', r.receivedBy], ['F', 'Inspected by (QC)', r.inspectedBy], ['K', 'Approved by (QA head)', r.decidedName || '']].forEach(function (s) { ws.getCell(s[0] + row).value = s[1]; ws.getCell(s[0] + row).font = { bold: true }; ws.getCell(s[0] + (row + 1)).value = (s[2] || '') + '  Name / sign / date'; });
    row += 3; ws.mergeCells('A' + row + ':N' + row); ws.getCell('A' + row).value = 'Limits are typical values from the specification master; confirm against the current standard, PO and customer drawing. Generated from the RFQ & Quotation system.'; ws.getCell('A' + row).font = { italic: true, size: 8 };
    return ws;
  }
  async function exportOne(r) { if (!window.ExcelJS) { msg('Excel library did not load', true); return; } var wb = new ExcelJS.Workbook(); wb.creator = 'RFQ & Quotation system'; iisSheet(wb, r); var buf = await wb.xlsx.writeBuffer(); download(new Blob([buf], { type: XLSX_MIME }), String(r.iisNo || 'IIS').replace(/[\\\/:]/g, '-') + '.xlsx'); }
  async function exportRegister() {
    if (!window.ExcelJS) { msg('Excel library did not load', true); return; }
    var rows = filtered(), wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('IIS REGISTER');
    var heads = ['S.No', 'IIS no.', 'Inspection date', 'Type', 'GRPO no.', 'GRPO date', 'Supplier', 'Invoice / DC', 'PO no.', 'Item code', 'Description', 'Grade / check list', 'Qty', 'Unit', 'Heat no.', 'MTC / COC', 'Customer', 'Quotation no.', 'Result', 'Decision', 'NCR no.', 'Decided by', 'Decided on', 'Remarks'];
    ws.mergeCells(1, 1, 1, heads.length); ws.getCell('A1').value = 'INCOMING INSPECTION REGISTER - UNIT ' + UNIT.replace(/^U/, '') + '  (exported ' + M.today() + ')'; ws.getCell('A1').font = { bold: true, size: 12, color: { argb: 'FFFFFFFF' } }; ws.getCell('A1').fill = FILL('FF1F3864');
    heads.forEach(function (h, i) { var c = ws.getCell(2, i + 1); c.value = h; c.font = { bold: true }; c.fill = FILL('FFD9E1F2'); c.border = BORDER; });
    rows.forEach(function (r, i) { var vals = [i + 1, r.iisNo, r.date, r.type === 'RM' ? 'Raw material' : 'Bought-out', r.grpoNo, r.grpoDate, r.supplier, r.invoiceNo, r.poNo, r.itemCode, r.desc, r.grade || (specByCode(r.specCode) || {}).name || '', r.qty, r.qtyUnit, r.heatNo, r.mtcNo, r.customer, r.rfqNo, overall(r), r.decision || 'Pending', r.ncrNo, r.decidedName || '', String(r.decidedAt || '').slice(0, 10), r.remarks]; vals.forEach(function (v, k) { var c = ws.getCell(i + 3, k + 1); c.value = v == null ? null : v; c.border = BORDER; }); });
    [6, 18, 12, 12, 16, 12, 30, 16, 12, 14, 36, 22, 10, 6, 14, 16, 22, 18, 12, 22, 12, 16, 12, 30].forEach(function (w, i) { ws.getColumn(i + 1).width = w; });
    ws.views = [{ state: 'frozen', ySplit: 2 }]; ws.autoFilter = { from: 'A2', to: { row: 2, column: heads.length } };
    if ($('#iisWithSheets') && $('#iisWithSheets').checked) rows.slice(0, 60).forEach(function (r) { iisSheet(wb, r); });
    var buf = await wb.xlsx.writeBuffer(); download(new Blob([buf], { type: XLSX_MIME }), 'IIS_REGISTER_' + UNIT + '_' + M.today() + '.xlsx');
  }
  async function exportPlan() {
    var p = V.plan; if (!p || !window.ExcelJS) return;
    var wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('INSPECTION PLAN');
    ws.mergeCells('A1:H1'); ws.getCell('A1').value = 'INCOMING INSPECTION PLAN - ' + p.rfq.rfqNo + ' · ' + (p.rfq.customer || '') + ' · lot ' + (p.rfq.lot || 1); ws.getCell('A1').font = { bold: true, size: 12, color: { argb: 'FFFFFFFF' } }; ws.getCell('A1').fill = FILL('FF1F3864');
    var sp = $('#iisSpecial') ? $('#iisSpecial').value.trim() : ''; if (sp) { ws.mergeCells('A2:H2'); ws.getCell('A2').value = 'Customer special requirements: ' + sp; ws.getCell('A2').alignment = { wrapText: true }; ws.getRow(2).height = 30; }
    var r = 4; ['Type', 'Check list (specification)', 'Grade / part', 'Kind', 'Thk / section / description', 'Kg / qty for lot', 'Parts', 'IIS raised'].forEach(function (h, i) { var c = ws.getCell(r, i + 1); c.value = h; c.font = { bold: true }; c.fill = FILL('FFD9E1F2'); c.border = BORDER; });
    p.rm.forEach(function (g) { r++; [ 'Raw material', g.specName, g.grade, g.kind, g.thk ? g.thk + ' mm' : g.section, Math.round(g.kg * 10) / 10, g.parts.join(', '), iisFor(g.key, p.rfq.rfqNo).map(function (x) { return x.iisNo; }).join(', ') ].forEach(function (v, i) { var c = ws.getCell(r, i + 1); c.value = v; c.border = BORDER; }); });
    p.bo.forEach(function (g) { r++; [ 'Bought-out', g.specName, g.partNo, 'BOP', g.desc, g.qty, '', iisFor(g.key, p.rfq.rfqNo).map(function (x) { return x.iisNo; }).join(', ') ].forEach(function (v, i) { var c = ws.getCell(r, i + 1); c.value = v; c.border = BORDER; }); });
    [14, 30, 22, 10, 34, 14, 50, 24].forEach(function (w, i) { ws.getColumn(i + 1).width = w; });
    var buf = await wb.xlsx.writeBuffer(); download(new Blob([buf], { type: XLSX_MIME }), 'IIS_PLAN_' + String(p.rfq.rfqNo || 'RFQ').replace(/[\\\/:]/g, '-') + '.xlsx');
  }
  function printOne(r) {
    var w = window.open('', '_blank'); if (!w) { msg('Allow pop-ups to print', true); return; }
    var h = function (a, b) { return '<tr><th>' + esc(a) + '</th><td>' + esc(b == null ? '' : b) + '</td></tr>'; };
    w.document.write('<!doctype html><html><head><meta charset="utf-8"><title>' + esc(r.iisNo) + '</title><style>body{font:12px Calibri,Arial,sans-serif;margin:16px}table{border-collapse:collapse;width:100%;margin:6px 0}th,td{border:1px solid #999;padding:3px 5px;text-align:left;vertical-align:top}th{background:#eef}h1{font-size:15px;margin:0}.ok{color:#060;font-weight:bold}.bad{color:#b00;font-weight:bold}@page{size:A4 landscape;margin:10mm}</style></head><body>' +
      '<h1>' + esc(((window.QUOTE_COMPANY && window.QUOTE_COMPANY.name) || 'MICRO-TECH C.N.C. PRIVATE LIMITED') + ' · INCOMING INSPECTION SHEET - ' + (r.type === 'RM' ? 'RAW MATERIAL' : 'BOUGHT-OUT')) + '</h1><p>' + esc(FORMAT[r.type] + ' · rev ' + FORMAT_REV) + '</p>' +
      '<table>' + h('IIS no.', r.iisNo) + h('Date', r.date) + h('GRPO no. / date', [r.grpoNo, r.grpoDate].join(' / ')) + h('Supplier', r.supplier) + h('Invoice / DC', r.invoiceNo) + h('PO no.', r.poNo) + h('Description', r.desc) + h(r.type === 'RM' ? 'Grade' : 'Drawing no.', r.type === 'RM' ? r.grade : r.drawingNo) + h('Qty', (r.qty == null ? '' : r.qty) + ' ' + (r.qtyUnit || '')) + h(r.type === 'RM' ? 'Heat no. / MTC' : 'Make / COC', r.type === 'RM' ? [r.heatNo, r.mtcNo].join(' / ') : [r.make, r.mtcNo].join(' / ')) + h('Quotation / customer', [r.rfqNo, r.customer].join(' · ')) + (r.special ? h('Special requirements', r.special) : '') + '</table>' +
      '<table><tr><th>No</th><th>Parameter</th><th>Specification</th><th>Min</th><th>Max</th><th>Unit</th><th>Method</th><th>Sample</th><th>Obs 1</th><th>Obs 2</th><th>Obs 3</th><th>Obs 4</th><th>Obs 5</th><th>Result</th></tr>' +
      r.checks.map(function (c, i) { var rr = rowResult(c); return '<tr><td>' + (i + 1) + '</td><td>' + esc(c.param) + '</td><td>' + esc(c.spec) + '</td><td>' + esc(c.min == null ? '' : c.min) + '</td><td>' + esc(c.max == null ? '' : c.max) + '</td><td>' + esc(c.unit) + '</td><td>' + esc(c.method) + '</td><td>' + esc(c.sample) + '</td>' + c.obs.map(function (o) { return '<td>' + esc(o) + '</td>'; }).join('') + '<td class="' + (rr === 'OK' ? 'ok' : rr === 'NOT OK' ? 'bad' : '') + '">' + esc(rr) + '</td></tr>'; }).join('') + '</table>' +
      '<table>' + h('Overall result', overall(r)) + h('Decision', (r.decision || 'Pending') + (r.decidedName ? ' · ' + r.decidedName + ' · ' + String(r.decidedAt || '').slice(0, 10) : '')) + h('Remarks / deviation', r.remarks) + h('NCR no.', r.ncrNo) + '</table>' +
      '<table><tr><th>Received by (Stores)</th><th>Inspected by (QC)</th><th>Approved by (QA head)</th></tr><tr><td style="height:40px">' + esc(r.receivedBy) + '</td><td>' + esc(r.inspectedBy) + '</td><td>' + esc(r.decidedName || '') + '</td></tr></table><script>window.onload=function(){window.print();}<\/script></body></html>');
    w.document.close();
  }

  /* ---------------- wiring ---------------- */
  function init() {
    if (!$('#iisPanel')) return;
    $('#iisBuild').onclick = function () { var id = $('#iisRfq').value, r = db().rfqs.filter(function (x) { return x.id === id; })[0]; if (!r) { msg('Pick a saved quotation first.', true); return; } if (!r.snapshot || !r.snapshot.lines) { msg('This RFQ has no saved BOM lines. Open it on the RFQ screen and save it again.', true); return; } V.plan = buildPlan(r); renderPlan(); $('#iisPlanXls').disabled = false; };
    $('#iisPlanXls').onclick = exportPlan;
    $('#iisNewRm').onclick = function () { openRec(blank('RM', null), true); };
    $('#iisNewBo').onclick = function () { openRec(blank('BO', null), true); };
    $('#iisExport').onclick = exportRegister;
    $('#iisType').onchange = function () { V.filter.type = this.value; renderRegister(); };
    $('#iisDecision').onchange = function () { V.filter.decision = this.value; renderRegister(); };
    $('#iisSearch').oninput = function () { V.filter.q = this.value; renderRegister(); };
    $('#iisSpecSeed').onclick = function () { var has = db().iisSpec.length > 0; if (has && !confirm('Reset the IIS specification master to the built-in defaults? Edited limits will be replaced.')) return; if (seedSpecs(true)) { renderSpecs(); msg('IIS specification master saved'); } };
    $('#iisDecision').innerHTML = '<option value="">All decisions</option>' + DECISIONS.map(function (d) { return '<option>' + d + '</option>'; }).join('');
    document.addEventListener('rfq-data-changed', function () { if (!$('#iisPanel').hidden) { var keep = V.open && V.open.id; render(); if (keep) { var fresh = db().iis.filter(function (x) { return x.id === keep; })[0]; if (fresh && (fresh.locked !== V.open.locked || fresh.decision !== V.open.decision)) { V.open = JSON.parse(JSON.stringify(fresh)); renderEditor(); } } } });
  }
  window.RFQ_IIS = { render: render, buildPlan: buildPlan, matchSpec: matchSpec, buildChecks: buildChecks, rowResult: rowResult, overall: overall, nextNo: nextNo, DEFAULT_SPECS: DEFAULT_SPECS };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
