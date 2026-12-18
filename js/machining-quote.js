/* Unit 1 machining quotation: fills the Unit 1 template (templates/unit1-machining-quotation.xlsx: Quotation,
   Costing, Enquiry Review pages 1 and 2, Contract Format, CBD) with the parts of a Machining parts set, in the format
   of the "Final Output Sheet". All prices stay live Excel formulas, as in the template.
   Used in the browser (window.RFQ_MQUOTE, with ExcelJS) and in Node (tests). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RFQ_MQUOTE = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var TEMPLATE = 'templates/unit1-machining-quotation.xlsx';
  var DEFAULTS = {
    rev: '0', grade: 'P20 Steel', rmPrice: 205, allowLW: 20, allowT: 3, eff: 0.85,
    vmc2Name: 'VMC 2 meter M/c', vmc2Rate: 2500, vmc2MaxL: 2000, vmc5Name: 'VMC 5 meter M/c', vmc5Rate: 4000, setupHours: 12,
    cutting: 250, deepHole: 0, ht: 0, plating: 0, cleaning: 50, deburr: 250, inspection: 3000, rpOil: 50, marking: 50, bof: 0,
    cncRate: 300,
    pct: { tool: 0.04, inv: 0.02, credit: 0.02, oh: 0.1, profit: 0.1, pack: 0.02, rej: 0.02, trans: 0 },
    nre: { tooling: 25000, casting: 0, fixture: 500000, gauge: 25000 },
    devCost: null,          // empty = total NRE
    incoterms: 'Exworks ,Microtech CNC ,Hosur, TN, INDIA.',
    note: '', instrument: 'CMM', tools: 'Fixtures', outsourced: ''
  };
  var PLATE_THK = [6, 8, 10, 12, 16, 20, 25, 30, 32, 36, 40, 45, 50, 56, 60, 63, 65, 70, 75, 80, 90, 100, 110, 120, 125, 130, 140, 150,
    160, 180, 200, 220, 250, 280, 300];

  function num(v, d) { var n = Number(v); return v === '' || v == null || !isFinite(n) ? d : n; }
  function settings(c) {
    c = c || {};
    var o = {};
    Object.keys(DEFAULTS).forEach(function (k) {
      if (k === 'pct' || k === 'nre') { o[k] = {}; Object.keys(DEFAULTS[k]).forEach(function (j) { o[k][j] = num(c[k] && c[k][j], DEFAULTS[k][j]); }); }
      else if (typeof DEFAULTS[k] === 'number') o[k] = num(c[k], DEFAULTS[k]);
      else o[k] = c[k] != null && c[k] !== '' ? c[k] : DEFAULTS[k];
    });
    o.devCost = c.devCost === '' || c.devCost == null ? null : num(c.devCost, null);
    ['customer', 'program', 'date', 'enquiryNo', 'enquiryDate', 'reviewDate', 'buyer', 'drawingRev'].forEach(function (k) { o[k] = c[k] || ''; });
    return o;
  }
  // stock plate: next standard thickness over the part thickness + allowance
  function plateFor(t, allowT) { var x = t + allowT; return PLATE_THK.find(function (p) { return p >= x - 1e-6; }) || Math.ceil(x / 5) * 5; }
  // "E 60"", "E60''", "E 60inch" -> E60''
  function partNo(t) {
    var s = String(t || '').trim();
    var m = s.match(/^([A-Za-z]+)\s*(\d+(?:\.\d+)?)\s*(?:"|''|″|”|inch|in)?\s*$/i);
    return m ? m[1].toUpperCase() + m[2] + "''" : s.replace(/[″”"]/g, "''");
  }
  function machineFor(L, s) { return L > s.vmc2MaxL ? 'vmc5' : 'vmc2'; }
  /* the price of one part, with the template's formulas (for the screen; Excel keeps its own formulas) */
  function price(p, s) {
    var H = p.T, I = p.W + s.allowLW, J = p.L + s.allowLW, K = H * I * J * 0.00785 / 1000, M = K * s.rmPrice;
    var rate = p.machine === 'vmc5' ? s.vmc5Rate : s.vmc2Rate, vmc = (p.hours || 0) * rate / s.eff;
    var AJ = s.cutting + s.deepHole + s.ht + s.plating + s.cleaning + s.deburr + s.inspection + s.rpOil + s.marking + s.bof + vmc;
    var AK = M + AJ, P = s.pct;
    var AT = AK * (P.tool + P.credit + P.oh + P.profit + P.pack + P.rej + P.trans) + M * P.inv;
    var setup = (p.setup || 0) * rate / Math.max(1, p.qty || 1);
    return { H: H, I: I, J: J, K: K, rm: M, machining: vmc, process: AJ, manf: AK, adders: AT, setup: setup, total: AK + AT + setup };
  }
  function nreTotal(s) { return s.nre.tooling + s.nre.casting + s.nre.fixture + s.nre.gauge; }

  /* ---------------- ExcelJS helpers ---------------- */
  function shiftFormula(f, at, n) {
    // refs on this sheet at or below row "at" move down n rows (text in quotes and other sheets are left alone)
    return String(f).replace(/('[^']*'|"[^"]*")|(\$?)([A-Z]{1,3})(\$?)(\d+)(?![\w(!])/g, function (all, q, d1, col, d2, row) {
      if (q) return q;
      row = Number(row);
      return d1 + col + d2 + (row >= at ? row + n : row);
    });
  }
  // insert n rows before row "at" and give them the style of row "styleRow"; merges, pictures, heights and formulas follow
  function insertRows(ws, at, n, styleRow) {
    if (n <= 0) return;
    var merges = Object.keys(ws._merges).map(function (k) { var r = ws._merges[k]; return { top: r.top, left: r.left, bottom: r.bottom, right: r.right }; });
    var moving = merges.filter(function (m) { return m.top >= at; });
    moving.forEach(function (m) { ws.unMergeCells(m.top, m.left, m.bottom, m.right); });
    var heights = {}; ws.eachRow({ includeEmpty: true }, function (r, i) { if (i >= at && r.height) heights[i] = r.height; });
    var empty = []; for (var k = 0; k < n; k++) empty.push([]);
    ws.spliceRows.apply(ws, [at, 0].concat(empty));
    Object.keys(heights).forEach(function (i) { ws.getRow(Number(i) + n).height = heights[i]; });
    moving.forEach(function (m) { ws.mergeCells(m.top + n, m.left, m.bottom + n, m.right); });
    ws.getImages().forEach(function (img) {
      var r = img.range; if (!r || !r.tl) return;
      if (r.tl.nativeRow >= at - 1) { r.tl.nativeRow += n; if (r.br) r.br.nativeRow += n; }
    });
    ws.eachRow({ includeEmpty: false }, function (row) {
      row.eachCell({ includeEmpty: false }, function (c) {
        var v = c.value;
        if (v && typeof v === 'object' && v.formula) c.value = { formula: shiftFormula(v.formula, at, n) };
        else if (v && typeof v === 'object' && v.sharedFormula) c.value = null;
      });
    });
    if (styleRow) {
      var src = ws.getRow(styleRow >= at ? styleRow + n : styleRow), cols = ws.columnCount || 60;
      for (var i = 0; i < n; i++) {
        var dst = ws.getRow(at + i);
        dst.height = src.height;
        for (var c = 1; c <= cols; c++) { var sc = src.getCell(c); if (sc.style) dst.getCell(c).style = JSON.parse(JSON.stringify(sc.style)); }
      }
    }
    var pa = ws.pageSetup && ws.pageSetup.printArea;
    if (pa) ws.pageSetup.printArea = pa.replace(/(\$?[A-Z]+\$?)(\d+)$/, function (a, c, r) { return c + (Number(r) >= at ? Number(r) + n : r); });
  }
  function put(ws, addr, v) { var c = ws.getCell(addr); if (c.isMerged && c.master && c.master.address !== c.address) c = c.master; c.value = v == null || v === '' ? null : v; }
  function f(formula) { return { formula: formula }; }

  /* ---------------- fill the template ---------------- */
  // job: { settings (raw), parts: [{ partNo, name, rev, qty, grade, T (part thickness), W, L, machine, hours, setup }] }
  function fill(wb, job) {
    var s = settings(job.settings), parts = job.parts || [], n = parts.length;
    if (!n) throw new Error('No parts to quote.');
    var co = wb.getWorksheet('Costing'), qt = wb.getWorksheet('Quotation'), e1 = wb.getWorksheet('Enquiry Review-Page 1'), e2 = wb.getWorksheet('Enquiry Review-Page 2');
    if (!co || !qt) throw new Error('The Unit 1 template has no Quotation / Costing sheet.');

    /* Costing: part rows 6.. (the template has 2) */
    if (n > 2) insertRows(co, 8, n - 2, 7);
    var first = 6, last = 5 + n, P = s.pct;
    ['AL', 'AM', 'AN', 'AO', 'AP', 'AQ', 'AR', 'AS'].forEach(function (c, i) { put(co, c + '5', [P.tool, P.inv, P.credit, P.oh, P.profit, P.pack, P.rej, P.trans][i]); });
    put(co, 'T4', s.vmc2Name); put(co, 'X4', s.vmc5Name); put(co, 'AA4', 'VMC COST');
    put(co, 'AV4', 'SETTING HOURS- ' + s.vmc2Name.replace(/ M\/c$/i, '')); put(co, 'AW4', 'SETTING COST - ' + s.vmc2Name.replace(/ M\/c$/i, ''));
    put(co, 'AX4', s.vmc2Name.replace(/ M\/c$/i, '') + ' setting cost /pc ( INR ) ');
    put(co, 'AY4', 'SETTING HOURS- ' + s.vmc5Name.replace(/ M\/c$/i, '')); put(co, 'AZ4', 'SETTING COST - ' + s.vmc5Name.replace(/ M\/c$/i, ''));
    put(co, 'BA4', s.vmc5Name.replace(/ M\/c$/i, '') + ' setting cost /pc ( INR ) ');
    var eff = s.eff;
    parts.forEach(function (p, i) {
      var r = first + i, big = p.machine === 'vmc5', hrs = num(p.hours, 0), setup = num(p.setup, s.setupHours);
      var v = {
        B: i + 1, C: p.partNo, D: p.name, E: p.rev || '--', F: num(p.qty, 1), G: p.grade || s.grade,
        H: p.T, I: f(fmtN(p.W) + '+' + fmtN(s.allowLW)), J: f(fmtN(p.L) + '+' + fmtN(s.allowLW)),
        K: f('((H' + r + '*I' + r + '*J' + r + '*0.00785))/1000'), L: s.rmPrice, M: f('K' + r + '*L' + r),
        N: s.cutting, O: s.deepHole, P: 'Turning', Q: f('0/' + eff), R: s.cncRate, S: f('Q' + r + '*R' + r + '/3600'),
        T: 'VMC', U: f('(' + (big ? 0 : fmtN(hrs)) + '*60*60)/' + eff), V: s.vmc2Rate, W: f('U' + r + '*V' + r + '/3600'),
        X: 'VMC', Y: f('(' + (big ? fmtN(hrs) : 0) + '*60*60)/' + eff), Z: s.vmc5Rate, AA: f('Y' + r + '*Z' + r + '/3600'),
        AB: s.ht, AC: s.plating, AD: s.cleaning, AE: s.deburr, AF: s.inspection, AG: s.rpOil, AH: s.marking, AI: s.bof,
        AJ: f('N' + r + '+O' + r + '+S' + r + '+AB' + r + '+AC' + r + '+AD' + r + '+AE' + r + '+AF' + r + '+AG' + r + '+AH' + r + '+AI' + r + '+W' + r + '+AA' + r),
        AK: f('M' + r + '+AJ' + r),
        AL: f('$AK' + r + '*AL$5'), AM: f('$M' + r + '*AM$5'), AN: f('$AK' + r + '*AN$5'), AO: f('$AK' + r + '*AO$5'), AP: f('$AK' + r + '*AP$5'),
        AQ: f('$AK' + r + '*AQ$5'), AR: f('$AK' + r + '*AR$5'), AS: f('$AK' + r + '*AS$5'), AT: f('SUM(AL' + r + ':AS' + r + ')'), AU: f('AK' + r + '+AT' + r),
        AV: big ? 0 : setup, AW: s.vmc2Rate, AX: f('(AV' + r + '*AW' + r + ')/(F' + r + ')'),
        AY: big ? setup : 0, AZ: s.vmc5Rate, BA: f('(AY' + r + '*AZ' + r + ')/(F' + r + ')'), BB: f('AU' + r + '+AX' + r + '+BA' + r)
      };
      Object.keys(v).forEach(function (c) { put(co, c + r, v[c]); });
    });
    // one-time costs (NRE) for the whole set, on the first row and merged over all part rows
    put(co, 'BC' + first, s.nre.tooling || null); put(co, 'BD' + first, s.nre.casting || null); put(co, 'BE' + first, s.nre.fixture || null);
    put(co, 'BF' + first, s.nre.gauge || null); put(co, 'BG' + first, f('SUM(BC' + first + ':BF' + first + ')'));
    for (var r2 = first + 1; r2 <= last; r2++) ['BC', 'BD', 'BE', 'BF', 'BG'].forEach(function (c) { put(co, c + r2, null); });
    if (n > 1) ['BC', 'BD', 'BE', 'BF', 'BG'].forEach(function (c) { co.mergeCells(c + first + ':' + c + last); co.getCell(c + first).alignment = { vertical: 'middle', horizontal: 'center' }; });
    // customer sheet under the costing (template row 11 = "CUSTOMER SHEET", 16 = first part row)
    var sh = Math.max(0, n - 2), cs = 11 + sh, cRow = 16 + sh;
    put(co, 'D' + (cs + 2), s.customer); put(co, 'H' + (cs + 2), s.buyer); put(co, 'H' + (cs + 3), s.date);
    if (n > 1) insertRows(co, cRow + 1, n - 1, cRow);
    parts.forEach(function (p, i) {
      var r = cRow + i, src = first + i;
      var v = { B: i + 1, C: f('C' + src), D: f('D' + src), E: f('E' + src), F: f('F' + src), G: f('G' + src), H: f('BB' + src), I: i === 0 ? f('BG' + first) : null };
      Object.keys(v).forEach(function (c) { put(co, c + r, v[c]); });
    });

    /* Quotation: part rows 8.. (the template has 1) */
    if (n > 1) insertRows(qt, 9, n - 1, 8);
    put(qt, 'C5', s.customer); put(qt, 'F5', s.program);
    put(qt, 'H5', 'DATE & / Rev.\n' + [s.date, s.rev].filter(function (x) { return x !== ''; }).join(' / ') + '\n\n\n');
    var dev = s.devCost != null ? s.devCost : nreTotal(s);
    parts.forEach(function (p, i) {
      var r = 8 + i;
      var v = { A: i + 1, B: p.partNo, C: p.name, D: num(p.qty, 1), E: p.grade || s.grade, F: '--', G: f('Costing!BB' + (first + i)), H: i === 0 ? dev : null };
      Object.keys(v).forEach(function (c) { put(qt, c + r, v[c]); });
    });
    if (n > 1) { qt.mergeCells('H8:H' + (7 + n)); qt.getCell('H8').alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }; }
    var tr = 12 + (n - 1);   // the numbered terms
    if (s.incoterms) put(qt, 'B' + (tr + 2), 'Incoterms :  ' + s.incoterms);
    if (s.note) { put(qt, 'B' + (tr + 4), 'Note : ' + s.note); qt.getRow(tr + 4).height = Math.max(21.9, Math.ceil(s.note.length / 110) * 14.5); qt.getCell('B' + (tr + 4)).alignment = { wrapText: true, vertical: 'middle' }; }

    /* Enquiry review (feasibility) and risk assessment */
    if (e1) {
      put(e1, 'A5', s.customer); put(e1, 'C5', n === 1 ? parts[0].partNo : 'As per list'); put(e1, 'D5', n === 1 ? parts[0].name : 'As per list');
      put(e1, 'F5', s.drawingRev || null);
      put(e1, 'G5', [s.enquiryNo, s.enquiryDate].filter(Boolean).join(' / ') || null);
      put(e1, 'A6', 'Feasibility Review Date : ' + (s.reviewDate || ''));
      put(e1, 'F20', s.instrument || null); put(e1, 'F25', s.tools || null); put(e1, 'F30', '---');
    }
    if (e2) { put(e2, 'A2', 'RISK ASSESSMENT DATE: ' + (s.reviewDate || '')); if (s.outsourced) put(e2, 'H10', s.outsourced); }
    return { settings: s, parts: n };
  }
  function fmtN(x) { var n = Math.round(Number(x) * 10) / 10; return String(n); }

  async function build(ExcelJS, templateBuffer, job) {
    var wb = new ExcelJS.Workbook();
    await wb.xlsx.load(templateBuffer);
    fill(wb, job);
    wb.calcProperties = wb.calcProperties || {}; wb.calcProperties.fullCalcOnLoad = true;   // Excel works out every formula on opening
    return wb.xlsx.writeBuffer();
  }
  return { TEMPLATE: TEMPLATE, DEFAULTS: DEFAULTS, settings: settings, plateFor: plateFor, partNo: partNo, machineFor: machineFor, price: price, nreTotal: nreTotal, build: build, fill: fill };
}));
