/* Last purchase price (LPP) - from the SAP purchase / goods-receipt register (e.g. u2_cost_details.xlsx).
   - Loaded only from the SAP Excel export (approvers / administrators); nobody can type or edit a purchase price.
   - One record per SAP item code: last price, date, vendor, document, branch, previous price, 12-month min / max /
     weighted average and the last 8 purchases.
   - match(line) finds the purchase that fits a BOM line: plates by thickness + grade family, sections / tubes / bars
     by shape + size, bought-out by description tokens (size such as M12 must agree). The RFQ screen shows it as a
     locked column and uses it for the recommended rate when one exists. */
(function () {
  'use strict';
  var M = RFQ_MASTERS;
  var $ = function (s) { return document.querySelector(s); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var num = function (v) { if (v == null || v === '') return null; var n = parseFloat(String(v).replace(/,/g, '')); return isFinite(n) ? n : null; };
  var GROUPS = /RAW MATERIAL|BOUGHT ?OUT/i;
  var V = { q: '', grp: '', limit: 200 };
  function db() { var d = M.data(); if (!d.lpp) d.lpp = []; return d; }
  function canLoad() { var u = M.me(); return !u || u.role === 'admin' || u.role === 'approver'; }
  function isoOf(v) {
    if (v instanceof Date && !isNaN(v)) return v.toISOString().slice(0, 10);
    if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10);
    var m = String(v || '').trim().match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})/); if (m) { var y = +m[3]; if (y < 100) y += 2000; return y + '-' + String(+m[2]).padStart(2, '0') + '-' + String(+m[1]).padStart(2, '0'); }
    m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? m[0] : '';
  }
  function show(iso) { return iso ? iso.slice(8, 10) + '-' + iso.slice(5, 7) + '-' + iso.slice(0, 4) : ''; }
  function days(iso) { return iso ? Math.round((new Date(M.today()) - new Date(iso)) / 864e5) : null; }

  /* ---------- describe an item / a BOM line in comparable terms ---------- */
  function gradeFam(t) {
    var s = String(t || '').toUpperCase().replace(/\s+/g, '');
    if (/HARDOX?450|AR450/.test(s)) return 'HARDOX450'; if (/HARDOX?500|AR500/.test(s)) return 'HARDOX500'; if (/HARDOX|AR400/.test(s)) return 'HARDOX400';
    if (/SS?304|SUS304|AISI304/.test(s)) return 'SS304'; if (/SS?316/.test(s)) return 'SS316'; if (/SS?202/.test(s)) return 'SS202';
    if (/E350|S355|E-350|FE490|ST52/.test(s)) return 'E350'; if (/E410|E450/.test(s)) return 'E410+';
    if (/EN8|080M40|C45/.test(s)) return 'EN8'; if (/EN3|070M20|EN1A|BRB|BRIGHT/.test(s)) return 'EN3';
    if (/YST240|YST210|IS1161/.test(s)) return 'YST240'; if (/YST310|YST355|YST/.test(s)) return 'YST310';
    if (/CRCA|IS513/.test(s)) return 'CRCA'; if (/GI|GALV|IS277/.test(s)) return 'GI'; if (/ALUMIN|AL6061|AL5052|AL6063/.test(s)) return 'AL';
    if (/E250|S275|S235|IS2062|FE410|MSHR|\bMS\b|^MS|HR(PLATE|SHEET)|CHEQ/.test(s) || /\bMS\b|M\.S\.|MILD STEEL/i.test(String(t))) return 'E250';
    return '';
  }
  function gradeExact(t) { var m = String(t || '').toUpperCase().replace(/\s+/g, '').match(/E(250|350|410|450)(BR|BO|A|B|C)?/); return m ? 'E' + m[1] + (m[2] || '') : ''; }
  function shapeOf(t) {
    var s = String(t || '').toUpperCase();
    if (/CHEQ|CHEC?KER/.test(s)) return 'CHEQUER';
    if (/\bPLATE\b|\bPLT\b|\bPL\b/.test(s)) return 'PLATE'; if (/\bSHEET\b|\bSHT\b|\bCRCA\b/.test(s)) return 'SHEET';
    if (/\bSHS\b|SQUARE TUBE|SQ\.? ?TUBE|SQUARE PIPE|SQUARE HOLLOW/.test(s)) return 'SHS'; if (/\bRHS\b|RECT(ANGULAR)? ?(TUBE|PIPE|HOLLOW)/.test(s)) return 'RHS';
    if (/\bCHS\b|\bPIPE\b|\bTUBE\b|\bNB\b|ERW|SEAMLESS/.test(s)) return 'PIPE';
    if (/\bANGLE\b|\bISA\b|\bL ?\d/.test(s)) return 'ANGLE'; if (/CHANNEL|\bISMC\b|\bMC\b|\bC ?\d+X/.test(s)) return 'CHANNEL'; if (/\bBEAM\b|\bISMB\b|\bNPB\b|\bWPB\b|\bHE[AB]\b|\bIPE\b|\bUB\b/.test(s)) return 'BEAM';
    if (/\bFLAT\b|\bFLATS\b/.test(s)) return 'FLAT'; if (/\bROUND\b|\bRD\b|\bROD\b|\bBAR\b|\bDIA\b|Ø/.test(s)) return 'ROUND'; if (/\bHEX(AGON)? ?BAR\b/.test(s)) return 'HEXBAR';
    return '';
  }
  function thkOf(t) {
    var s = String(t || '').toUpperCase(), m = s.match(/(\d+(?:\.\d+)?)\s*(?:MM)?\s*(?:THK|THICK|T\b)/) || s.match(/^\s*(\d+(?:\.\d+)?)\s*MM\s+(?:PLATE|SHEET|PLT|CHEQ)/) || s.match(/(?:PLATE|SHEET|PLT)\s*(\d+(?:\.\d+)?)\s*MM/) || s.match(/(?:THK|T)\s*[:=]?\s*(\d+(?:\.\d+)?)/);
    return m ? +m[1] : null;
  }
  function dimsOf(t) { return (String(t || '').toUpperCase().replace(/(\d),(\d)/g, '$1.$2').match(/\d+(?:\.\d+)?/g) || []).map(Number); }
  function tokens(t) { return String(t || '').toUpperCase().replace(/(\d)\s*[Xx×]\s*(\d)/g, '$1X$2').replace(/[^A-Z0-9.X]+/g, ' ').split(' ').filter(function (w) { return w && w.length > 1 && !/^(MM|NOS|NO|PCS|THE|AND|FOR|WITH|OF|TO)$/.test(w); }); }
  function describe(desc) { return { shape: shapeOf(desc), thk: thkOf(desc), fam: gradeFam(desc), exact: gradeExact(desc), dims: dimsOf(desc) }; }

  /* ---------- import ---------- */
  var HDR = { item: /^item ?no\.?$|^item ?code$/i, desc: /^item\/service description$|^item description$|^description$/i, qty: /^quantity$/i, uom: /^inventory uom$|^uom$|^unit$/i, price: /^price$|^unit price$/i, date: /^posting date$|^doc(ument)? date$/i, vendor: /^customer\/vendor name$|^vendor name$|^supplier$/i, vcode: /^customer\/vendor code$/i, branch: /^branch$/i, doc: /^goods receipt po no$|^doc(ument)? no\.?$/i, docType: /^doctype$/i, sub: /^doc sub type$/i, grp: /^group name$/i, row: /^row number$/i, cancel: /^canceled$|^cancelled$/i, cur: /^document currency$/i };
  function cellVal(c) { var v = c.value; if (v && typeof v === 'object' && !(v instanceof Date)) { if (v.richText) return v.richText.map(function (x) { return x.text; }).join(''); if ('result' in v) return v.result; if (v.text) return v.text; return ''; } return v; }
  async function readRegister(file) {
    var wb = new ExcelJS.Workbook(); await wb.xlsx.load(await file.arrayBuffer());
    var rows = [], seen = {}, sheets = 0;
    wb.eachSheet(function (ws) {
      var hr = null, col = {};
      for (var r = 1; r <= Math.min(10, ws.rowCount) && !hr; r++) { var row = ws.getRow(r), c = {}, groups = [];
        row.eachCell({ includeEmpty: false }, function (cell, n) { var h = String(cellVal(cell) || '').trim(); Object.keys(HDR).forEach(function (k) { if (HDR[k].test(h)) { if (k === 'grp') groups.push(n); else if (!c[k]) c[k] = n; } }); });
        if (c.item && c.price && c.date) { hr = r; col = c; col.grp = groups[groups.length - 1] || groups[0]; } }
      if (!hr) return; sheets++;
      for (var i = hr + 1; i <= ws.rowCount; i++) {
        var row = ws.getRow(i), g = function (k) { return col[k] ? cellVal(row.getCell(col[k])) : ''; };
        var item = String(g('item') || '').trim(), price = num(g('price')), grp = String(g('grp') || '');
        if (!item || price == null || price <= 0) continue;
        if (col.grp && !GROUPS.test(grp)) continue;
        if (/^Y/i.test(String(g('cancel') || ''))) continue;
        var dt = String(g('docType') || ''); if (dt && !/PURCHASE ORDER|GOODS RECEIPT|GRPO/i.test(dt)) continue;
        if (col.cur && g('cur') && !/INR/i.test(String(g('cur')))) continue;
        var date = isoOf(g('date')); if (!date) continue;
        var key = [g('doc'), g('row'), item, date, price, g('qty')].join('|'); if (seen[key]) continue; seen[key] = 1;
        rows.push({ item: item, desc: String(g('desc') || '').replace(/\s+/g, ' ').trim(), qty: num(g('qty')), uom: String(g('uom') || '').trim(), price: price, date: date, vendor: String(g('vendor') || '').trim(), branch: String(g('branch') || '').trim(), doc: String(g('doc') || '').trim(), grp: /RAW/i.test(grp) ? 'RAW MATERIAL' : 'BOUGHT-OUT' });
      }
    });
    return { rows: rows, sheets: sheets };
  }
  function summarise(rows, source) {
    var by = {}, t = M.today(), y1 = new Date(new Date(t).getTime() - 365 * 864e5).toISOString().slice(0, 10);
    rows.forEach(function (r) { (by[r.item] = by[r.item] || []).push(r); });
    return Object.keys(by).map(function (k) {
      var h = by[k].sort(function (a, b) { return b.date.localeCompare(a.date) || b.qty - a.qty; }), last = h[0], prev = h.filter(function (x) { return x.price !== last.price; })[0];
      var yr = h.filter(function (x) { return x.date >= y1; }), q = yr.reduce(function (a, x) { return a + (x.qty || 0); }, 0);
      var d = describe(last.desc);
      return { id: 'lpp-' + k.replace(/[^A-Za-z0-9]+/g, '-'), item: k, desc: last.desc, uom: last.uom, grp: last.grp, shape: d.shape, thk: d.thk, fam: d.fam, exact: d.exact, dims: d.dims,
        price: last.price, date: last.date, vendor: last.vendor, branch: last.branch, doc: last.doc, qty: last.qty,
        prevPrice: prev ? prev.price : null, prevDate: prev ? prev.date : '', n: h.length,
        min12: yr.length ? Math.min.apply(null, yr.map(function (x) { return x.price; })) : null, max12: yr.length ? Math.max.apply(null, yr.map(function (x) { return x.price; })) : null,
        avg12: q ? Math.round(yr.reduce(function (a, x) { return a + x.price * (x.qty || 0); }, 0) / q * 100) / 100 : null,
        hist: h.slice(0, 8).map(function (x) { return [x.date, x.price, x.qty, x.vendor, x.branch, x.doc]; }), src: 'import', file: source, imported: t };
    });
  }

  /* ---------- matching a BOM line ---------- */
  function lineGrade(l) { return (l.grade || l.drawingGrade || '') + ''; }
  function match(l) {
    var list = db().lpp; if (!list.length || !l) return null;
    var kind = l.kind, best = null, how = '';
    var pick = function (cands, h) { if (!cands.length) return false; cands.sort(function (a, b) { return b.date.localeCompare(a.date); }); best = cands[0]; how = h; return true; };
    if (kind === 'PLATE' || kind === 'SHEET') {
      var thk = num(l.thk); if (thk == null) return null;
      var fam = gradeFam(lineGrade(l)) || gradeFam(l.desc) || 'E250', ex = gradeExact(lineGrade(l));
      var plates = list.filter(function (x) { return x.grp === 'RAW MATERIAL' && (x.shape === 'PLATE' || x.shape === 'SHEET') && x.thk != null && Math.abs(x.thk - thk) < 0.01; });
      var famM = plates.filter(function (x) { return x.fam === fam; });
      if (!(ex && pick(famM.filter(function (x) { return x.exact === ex; }), 'same grade ' + ex + ', ' + thk + ' mm')) && !pick(famM, 'same grade family ' + fam + ', ' + thk + ' mm')) return null;
    } else if (kind === 'TUBE' || kind === 'SECTION' || kind === 'BAR') {
      var txt = (l.size || '') + ' ' + (l.desc || ''), sh = shapeOf(txt) || (kind === 'TUBE' ? 'PIPE' : kind === 'BAR' ? 'ROUND' : ''), dims = dimsOf(l.size || l.desc).filter(function (n) { return n < 2000; }).slice(0, 3);
      if (!sh || !dims.length) return null;
      var fam2 = gradeFam(lineGrade(l));
      var cands = list.filter(function (x) { if (x.grp !== 'RAW MATERIAL' || x.shape !== sh) return false; var d = (x.dims || []).slice(0, dims.length); return d.length === dims.length && d.every(function (v, i) { return Math.abs(v - dims[i]) < 0.01; }); });
      if (!pick(cands.filter(function (x) { return !fam2 || x.fam === fam2; }), sh + ' ' + dims.join('x') + (fam2 ? ' ' + fam2 : '')) && !pick(cands, sh + ' ' + dims.join('x') + ' (grade not checked)')) return null;
    } else if (kind === 'BOP') {
      var tk = tokens((l.partNo || '') + ' ' + (l.desc || '')); if (!tk.length) return null;
      var thread = tk.filter(function (w) { return /^M\d{1,2}(X[\d.]+)?$/.test(w); })[0];
      var exactItem = list.filter(function (x) { return x.item.toUpperCase() === String(l.partNo || '').toUpperCase(); });
      if (!pick(exactItem, 'same item code')) {
        var scored = list.filter(function (x) { return x.grp === 'BOUGHT-OUT'; }).map(function (x) { var xt = tokens(x.desc), set = {}; xt.forEach(function (w) { set[w] = 1; }); var inter = tk.filter(function (w) { return set[w]; }).length, uni = new Set(tk.concat(xt)).size; return { x: x, s: uni ? inter / uni : 0, th: !thread || set[thread] }; }).filter(function (o) { return o.th && o.s >= 0.5; });
        scored.sort(function (a, b) { return b.s - a.s || b.x.date.localeCompare(a.x.date); });
        if (!scored.length) return null; best = scored[0].x; how = 'description match ' + Math.round(scored[0].s * 100) + '%';
      }
    } else return null;
    var age = days(best.date);
    return { price: best.price, date: best.date, vendor: best.vendor, branch: best.branch, item: best.item, desc: best.desc, uom: best.uom, doc: best.doc, prev: best.prevPrice, avg12: best.avg12, min12: best.min12, max12: best.max12, how: how, age: age, old: age != null && age > 180 };
  }
  function text(m) { return m ? 'Rs ' + m.price.toLocaleString('en-IN', { maximumFractionDigits: 2 }) + '/' + (m.uom === 'KGS' || m.uom === 'KG' ? 'kg' : (m.uom || 'unit').toLowerCase()) + ' · ' + show(m.date) + ' · ' + m.vendor + (m.branch ? ' · ' + m.branch.replace('UNIT ', 'U') : '') : ''; }

  /* ---------- masters screen ---------- */
  function render() {
    var box = $('#lppTable'); if (!box) return;
    var all = db().lpp, q = V.q.toUpperCase();
    var rows = all.filter(function (x) { return (!V.grp || x.grp === V.grp) && (!q || (x.item + ' ' + x.desc + ' ' + x.vendor).toUpperCase().indexOf(q) >= 0); }).sort(function (a, b) { return a.grp.localeCompare(b.grp) || String(a.desc).localeCompare(String(b.desc)); });
    var src = all[0] ? all[0].file + ' · loaded ' + show(all[0].imported) : 'not loaded yet';
    $('#lppNote').textContent = all.length + ' items (' + all.filter(function (x) { return x.grp === 'RAW MATERIAL'; }).length + ' raw material, ' + all.filter(function (x) { return x.grp === 'BOUGHT-OUT'; }).length + ' bought-out) · ' + src + ' · read-only: reload the SAP register to update' + (canLoad() ? '' : ' (approvers / administrators)');
    $('#lppLoad').disabled = !canLoad();
    box.innerHTML = rows.length ? '<table><thead><tr><th>Item code</th><th>Description</th><th>Type</th><th class="n">Last price</th><th>Unit</th><th>Date</th><th>Vendor</th><th>Branch</th><th class="n">Previous</th><th class="n">12-m avg</th><th class="n">12-m min-max</th><th class="n">Purchases</th></tr></thead><tbody>' + rows.slice(0, V.limit).map(function (x) {
      var ch = x.prevPrice ? (x.price - x.prevPrice) / x.prevPrice * 100 : null, age = days(x.date);
      return '<tr title="' + esc(x.hist.map(function (h) { return show(h[0]) + '  Rs ' + h[1] + '  ' + (h[2] || '') + '  ' + h[3]; }).join('\n')) + '"><td class="mono">' + esc(x.item) + '</td><td>' + esc(x.desc) + '</td><td>' + esc(x.grp === 'RAW MATERIAL' ? (x.shape || 'RM') + (x.thk ? ' ' + x.thk + ' mm' : '') + (x.fam ? ' · ' + x.fam : '') : 'BOP') + '</td><td class="n"><b>' + x.price.toLocaleString('en-IN', { maximumFractionDigits: 2 }) + '</b>' + (ch != null && Math.abs(ch) >= 0.5 ? '<small class="' + (ch > 0 ? 'due-late' : '') + '">' + (ch > 0 ? '+' : '') + ch.toFixed(1) + '%</small>' : '') + '</td><td>' + esc(x.uom) + '</td><td' + (age > 180 ? ' class="due-late" title="older than 6 months"' : '') + '>' + show(x.date) + '</td><td>' + esc(x.vendor) + '</td><td>' + esc(x.branch) + '</td><td class="n">' + (x.prevPrice == null ? '—' : x.prevPrice.toLocaleString('en-IN', { maximumFractionDigits: 2 })) + '</td><td class="n">' + (x.avg12 == null ? '—' : x.avg12.toLocaleString('en-IN', { maximumFractionDigits: 2 })) + '</td><td class="n">' + (x.min12 == null ? '—' : x.min12 + ' - ' + x.max12) + '</td><td class="n">' + x.n + '</td></tr>';
    }).join('') + '</tbody></table>' + (rows.length > V.limit ? '<p><button class="btn ghost sm" type="button" id="lppMore">Show more</button></p>' : '') : '<div class="empty">' + (all.length ? 'No items match.' : 'Load the SAP purchase / goods-receipt register (Excel) to see last purchase prices.') + '</div>';
    var mo = $('#lppMore'); if (mo) mo.onclick = function () { V.limit += 300; render(); };
  }
  async function load(file) {
    var st = $('#lppMsg'); st.textContent = 'Reading ' + file.name + ' …'; st.className = 'status';
    try {
      var r = await readRegister(file);
      if (!r.rows.length) throw new Error('no raw-material or bought-out purchase rows found (needs columns Item No., Price, Posting Date)');
      var items = summarise(r.rows, file.name), d = db(), old = {};
      d.lpp.forEach(function (x) { old[x.item] = x; });
      var changed = 0; items.forEach(function (x) { var o = old[x.item]; if (o) { x.id = o.id; if (o.price !== x.price || o.date !== x.date) changed++; } });
      d.lpp = items; M.save();
      st.textContent = 'Loaded ' + r.rows.length + ' purchase lines from ' + r.sheets + ' sheet(s): ' + items.length + ' items, ' + changed + ' with a new last price.'; st.className = 'status ok';
      render(); document.dispatchEvent(new CustomEvent('lpp-changed'));
    } catch (e) { st.textContent = 'Could not load: ' + e.message; st.className = 'status err'; }
  }
  function init() {
    if (!$('#lppTable')) return;
    $('#lppLoad').onclick = function () { $('#lppFile').click(); };
    $('#lppFile').onchange = function () { var f = this.files[0]; this.value = ''; if (f) load(f); };
    $('#lppSearch').oninput = function () { V.q = this.value.trim(); V.limit = 200; render(); };
    $('#lppGrp').onchange = function () { V.grp = this.value; render(); };
    document.addEventListener('rfq-data-changed', function () { if ($('#mastersPanel') && !$('#mastersPanel').hidden) render(); });
  }
  window.RFQ_LPP = { match: match, text: text, render: render, summarise: summarise, readRegister: readRegister, describe: describe, gradeFam: gradeFam, show: show };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
