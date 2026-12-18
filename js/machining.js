/* Machining parts tab: upload PDF drawings, STEP / IGES 3D models and DWG / DXF files of machined parts, read the
   sizes, work out the raw block (allowance per side), block / part weight and material removed, check the drawing
   against the model, show the model in 3D and keep everything in a searchable register (server-machining.js).
   Nothing in the existing screens is changed. */
(function () {
  'use strict';
  var TAB = 'machiningPanel', API = 'api/machining';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var fmt = function (v, d) { return v == null || !isFinite(v) ? '—' : Number(v).toLocaleString('en-IN', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); };
  var startHash = (location.hash || '').slice(1);
  var S = { sets: [], current: null, data: null, poll: null, busy: false, viewer: null, shownModel: null, readingPdf: {} };
  var MATERIALS = [['Steel', 7.85], ['Alloy steel', 7.85], ['Tool steel', 7.80], ['Stainless steel', 7.93], ['Cast iron', 7.20],
    ['Aluminium', 2.70], ['Brass', 8.50], ['Copper', 8.96], ['Other', null]];
  var PARSER_V = 2;   // raise when the PDF table reader changes: older readings are read again
  var PLATE_THK = [6, 8, 10, 12, 16, 20, 25, 30, 32, 36, 40, 45, 50, 56, 60, 63, 65, 70, 75, 80, 90, 100, 110, 120, 125, 130, 140, 150,
    160, 180, 200, 220, 250, 280, 300];

  var UN = function () { return window.RFQ_UNITS || null; };
  function unitOptions(val, blank) {
    var list = window.RFQ_UNIT ? RFQ_UNIT.units() : (UN() ? UN().LIST : []);
    return '<option value="">' + (blank || 'Not assigned') + '</option>' + list.map(function (c) { return '<option value="' + esc(c) + '"' + (c === val ? ' selected' : '') + '>' + esc(UN() ? UN().label(c) : c) + '</option>'; }).join('');
  }
  function role() { try { return (window.RFQ_UI && RFQ_UI.role && RFQ_UI.role()) || ''; } catch (e) { return ''; } }
  async function api(op, params, opts) {
    var q = new URLSearchParams(Object.assign({ op: op }, params || {}));
    var r = await fetch(API + '?' + q, Object.assign({ credentials: 'same-origin', cache: 'no-store' }, opts || {}));
    var b = await r.json().catch(function () { return {}; });
    if (!r.ok) throw Error(b.error || ('HTTP ' + r.status));
    return b;
  }
  var post = function (op, params, body) { return api(op, params, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }); };
  function notice(msg, kind) { var el = $('#mcMsg'); el.textContent = msg || ''; el.className = 'status' + (kind ? ' ' + kind : ''); }

  /* ---------------- reading names and drawings ---------------- */
  // "E 72inch _ SC Mold_stp -.stp" -> "E 72"; "C 48”" -> "C 48"
  function partCode(text) {
    var m = String(text || '').match(/(?:^|[^A-Z0-9])([A-Z]{1,3})[\s_-]*(\d{1,4}(?:\.\d+)?)\s*(?:inch|in\b|"|”|''|\b)/i);
    return m ? (m[1].toUpperCase() + ' ' + m[2]) : '';
  }
  var stem = function (name) { return String(name || '').replace(/\.[^.]+$/, ''); };
  var titleOf = function (name) { return stem(name).replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim(); };
  var number = function (v) { var m = String(v == null ? '' : v).replace(/,/g, '').match(/-?\d+(?:\.\d+)?/); return m ? Number(m[0]) : null; };

  var HEAD = [['sno', /^(s\.?\s*no\.?|sl\.?\s*no\.?|sr\.?\s*no\.?|item)$/i], ['part', /part|drg|drawing|code|description|name/i],
    ['length', /^(length|l)\b|length/i], ['width', /^(width|w|breadth|b)\b|width|breadth/i], ['thk', /thk|thick|height|^t\b/i],
    ['qty', /qty|quantity|nos/i], ['material', /material|grade|moc/i]];
  async function readPdf(blob, name) {
    if (!window.pdfjsLib) throw Error('The PDF reader is not loaded.');
    if (!pdfjsLib.GlobalWorkerOptions.workerSrc) pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
    var doc = await pdfjsLib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
    var rows = [], notes = [], tolerance = null, title = '', biggest = 0;
    for (var p = 1; p <= Math.min(doc.numPages, 50); p++) {
      var tc = await (await doc.getPage(p)).getTextContent();
      var items = tc.items.filter(function (it) { return String(it.str).trim(); }).map(function (it) {
        return { s: String(it.str).trim(), x: it.transform[4], y: it.transform[5], w: it.width || 0, h: Math.abs(it.transform[3]) || it.height || 10 };
      });
      items.forEach(function (it) { if (it.h > biggest && it.h >= 14 && /[A-Za-z]{3}/.test(it.s)) { biggest = it.h; title = it.s; } });
      // lines (same baseline), then cells: pieces of text closer than about one character are one cell
      var lines = [];
      items.sort(function (a, b) { return b.y - a.y || a.x - b.x; }).forEach(function (it) {
        var line = lines.find(function (l) { return Math.abs(l.y - it.y) <= Math.max(2.5, it.h * 0.35); });
        if (line) line.items.push(it); else lines.push({ y: it.y, items: [it] });
      });
      lines.forEach(function (l) {
        l.items.sort(function (a, b) { return a.x - b.x; });
        var cells = [];
        l.items.forEach(function (it) {
          var last = cells[cells.length - 1];
          if (last && it.x - (last.x + last.w) <= Math.max(1.5, it.h * 0.6)) { last.s += (it.x - (last.x + last.w) > it.h * 0.15 ? ' ' : '') + it.s; last.w = it.x + it.w - last.x; }
          else cells.push({ s: it.s, x: it.x, w: it.w, h: it.h });
        });
        l.cells = cells;
        l.text = cells.map(function (c) { return c.s; }).join(' ');
      });
      lines.forEach(function (l) {
        if (/±|tolerance|as per 3d model|unspecified/i.test(l.text) && l.text.length > 6) {
          notes.push(l.text.replace(/^"|"$/g, '').trim());
          var tm = l.text.match(/±\s*(\d+(?:\.\d+)?)/); if (tm && tolerance == null) tolerance = Number(tm[1]);
        }
      });
      // header line of a part table, then its rows (the table ends at the first line that is not a part row)
      for (var i = 0; i < lines.length; i++) {
        var cols = [];
        lines[i].cells.forEach(function (it) {
          if (it.s.length > 30) return;
          var f = HEAD.find(function (h) { return h[1].test(it.s) && !cols.some(function (c) { return c.f === h[0]; }); });
          if (f) cols.push({ f: f[0], x: it.x + it.w / 2, l: it.x, r: it.x + it.w });
        });
        if (!cols.some(function (c) { return c.f === 'part'; }) || !cols.some(function (c) { return c.f === 'length' || c.f === 'width' || c.f === 'thk'; })) continue;
        for (var j = i + 1; j < lines.length; j++) {
          if (lines[j].text.length > 120) break;
          var row = {};
          lines[j].cells.forEach(function (it) {
            var cx = it.x + it.w / 2, best = null;
            cols.forEach(function (c) { if (!best || Math.abs(c.x - cx) < Math.abs(best.x - cx)) best = c; });
            row[best.f] = row[best.f] ? row[best.f] + ' ' + it.s : it.s;
          });
          var L = number(row.length), W = number(row.width), T = number(row.thk);
          if (!row.part || (L == null && W == null && T == null) || row.part.length > 60) break;
          rows.push({ sno: row.sno || '', part: row.part.replace(/\s+/g, ' ').replace(/\s+([”"])/g, '$1').trim(), length: L, width: W, thk: T,
            qty: number(row.qty), material: row.material || '' });
        }
        if (rows.length) break;
      }
    }
    return { v: PARSER_V, title: title || titleOf(name), rows: rows, notes: notes.slice(0, 10), tolerance: tolerance, pages: doc.numPages };
  }

  /* ---------------- the part list of a set ---------------- */
  function rawBlock(size, a) {
    var up5 = function (v) { return Math.ceil((v + 2 * a) / 5) * 5; };
    var t = size[2] + 2 * a, thk = PLATE_THK.find(function (x) { return x >= t - 1e-6; }) || Math.ceil(t / 10) * 10;
    return [up5(size[0]), up5(size[1]), thk];
  }
  // the sets that belong to the same RFQ (same RFQ no and customer) are read together: the PDF drawings of one set
  // and the STEP models of another are cross-checked as one job, and every part is listed once
  function linkKey(x) {
    var r = String((x && x.rfqNo) || '').trim().toUpperCase().replace(/\s+/g, '');
    return r ? r + '|' + String(x.customer || '').trim().toUpperCase().replace(/\s+/g, ' ') + '|' + String(x.unit || '').trim().toUpperCase() : '';
  }
  function groupsOf(data) {
    return [{ set: data.set, models: data.models || {}, own: true }].concat((data.linked || []).map(function (l) { return { set: l.set, models: l.models || {}, own: false }; }));
  }
  var sid = function (g) { return String(g.set.id).slice(0, 8); };
  var desc = function (a, b) { return b - a; };
  function compute(data) {
    var s = data.set, a = Number(s.allowance) || 0, rho = Number(s.density) || 7.85, ov = s.overrides || {};
    var groups = groupsOf(data), checks = [], seen = {}, files = [];
    if (groups.length > 1) checks.push({ level: 'info', text: 'RFQ ' + s.rfqNo + (s.customer ? ' · ' + s.customer : '') + ': the drawings and models of ' + groups.length +
      ' upload sets are checked together (' + groups.map(function (g) { return g.set.name; }).join(', ') + '). Settings (allowance, material) come from this set.' });
    // 1. every file once: the same file name and size in two sets is counted once
    groups.forEach(function (g) { g.set.files.forEach(function (f) {
      var k = String(f.name).toLowerCase() + '|' + f.size;
      if (seen[k]) { checks.push({ level: 'info', text: f.name + ' is uploaded twice (' + seen[k].set.name + (seen[k] === g ? '' : ' and ' + g.set.name) + '); it is counted once.' }); return; }
      seen[k] = g; files.push({ f: f, g: g });
    }); });
    // 2. the part rows of the PDF drawings (the master list)
    var rows = [], rowSeen = {};
    files.forEach(function (x) {
      var f = x.f; if (f.kind !== 'drawing' || !f.drawing) return;
      (f.drawing.rows || []).forEach(function (r, k) {
        var row = Object.assign({ file: f, g: x.g, key: 'r' + sid(x.g) + ':' + f.n + ':' + k, title: f.drawing.title || titleOf(f.name) }, r);
        ['length', 'width', 'thk', 'qty'].forEach(function (c) { if (!(row[c] > 0)) row[c] = null; });     // empty cells, not 0
        if (row.length == null && row.width == null) return;
        if (row.length != null && row.width != null && row.width > row.length) { var t = row.length; row.length = row.width; row.width = t; }
        var dk = [row.title, row.sno, row.part, row.length, row.width, row.thk].join('|').toLowerCase();
        if (rowSeen[dk]) { checks.push({ level: 'info', text: (row.part || 'A row') + ' of ' + row.title + ' is in two PDF files (' + rowSeen[dk].file.name + ', ' + f.name + '); it is counted once.' }); return; }
        rowSeen[dk] = row; rows.push(row);
      });
    });
    // 3. the bodies of the STEP / IGES models
    var bodies = [];
    files.forEach(function (x) {
      var f = x.f; if (f.kind !== 'model') return;
      if (f.status === 'failed') checks.push({ level: 'error', text: f.name + ': ' + (f.error || 'could not be read') + '.' });
      var m = x.g.models[f.n]; if (!m) return;
      m.bodies.forEach(function (b) { bodies.push({ file: f, g: x.g, b: b, size: b.size, code: partCode(f.name), key: 'b' + sid(x.g) + ':' + f.n + ':' + b.i, oldKey: x.g.own ? f.n + ':' + b.i : null }); });
    });
    // 4. cross-check: each PDF row gets at most one body and each body one row (never a part twice)
    function diff(r, b) {
      var d = { l: r.length == null ? null : b.size[0] - r.length, w: r.width == null ? null : b.size[1] - r.width, t: r.thk == null ? null : b.size[2] - r.thk };
      d.ok = (d.l == null || Math.abs(d.l) <= Math.max(2, r.length * 0.002)) && (d.w == null || Math.abs(d.w) <= 2) && (d.t == null || Math.abs(d.t) <= 2);
      d.err = Math.abs(d.l || 0) + Math.abs(d.w || 0) + Math.abs(d.t || 0);
      return d;
    }
    var sameCode = function (r, b) { var rc = partCode(r.part); return !!rc && !!b.code && rc.replace(/\s/g, '') === b.code.replace(/\s/g, ''); };
    var pairs = [];
    rows.forEach(function (r) { bodies.forEach(function (b) { var d = diff(r, b); if (d.ok) pairs.push({ r: r, b: b, d: d, rank: d.err + (sameCode(r, b) ? 0 : 0.5) }); }); });
    pairs.sort(function (x, y) { return x.rank - y.rank; });
    pairs.forEach(function (p) { if (!p.r.body && !p.b.row) { p.r.body = p.b; p.r.d = p.d; p.b.row = p.r; } });
    // rows still without a model: the body of the same part number (file name), if any, is a size difference to check
    rows.forEach(function (r) {
      if (r.body) return;
      var best = null;
      bodies.forEach(function (b) { if (b.row || !sameCode(r, b)) return; var d = diff(r, b); if (!best || d.err < best.d.err) best = { b: b, d: d }; });
      if (best) { r.body = best.b; r.d = best.d; r.differs = true; best.b.row = r; }
    });
    // 5. one line per part: the PDF row (sizes from the PDF, missing ones from STEP), then the bodies in no PDF
    var anyModel = files.some(function (x) { return x.f.kind === 'model'; });
    var item = function (r, b) {
      var from = {}, size = [0, 1, 2].map(function (i) {
        var pv = r ? [r.length, r.width, r.thk][i] : null;
        if (pv != null) { from[i] = 'pdf'; return pv; }
        if (b) { from[i] = 'step'; return b.size[i]; }
        from[i] = 'none'; return null;
      });
      var known = size.every(function (v) { return v != null; });
      var block = known ? rawBlock(size, a) : null;
      var blockKg = block ? block[0] * block[1] * block[2] * rho / 1e6 : null;
      var partKg = b ? b.b.volume_mm3 * rho / 1e6 : known ? size[0] * size[1] * size[2] * rho / 1e6 : null;
      var o = (r && ov[r.key]) || (b && (ov[b.key] || (b.oldKey && ov[b.oldKey]))) || {};
      var p = { key: r ? r.key : b.key, row: r, body: b, code: (r && (partCode(r.part) || r.part)) || (b && b.code) || '', title: r ? r.title : '',
        size: size, from: from, block: block, blockKg: blockKg, partKg: partKg, partEst: !b, removedKg: blockKg != null && partKg != null ? blockKg - partKg : null,
        removedPct: blockKg ? (1 - partKg / blockKg) * 100 : null, areaM2: b ? b.b.area_mm2 / 1e6 : null, volumeDm3: b ? b.b.volume_mm3 / 1e6 : null,
        qty: o.qty || (r && r.qty) || 1, d: r && r.d, notes: [], status: !r ? 'step-only' : !b ? 'no-step' : r.differs ? 'differs' : 'match' };
      var where = function () { return (p.code || 'Part') + (r ? ' in ' + r.title : ''); };
      var dims = function (v) { return v.map(function (x) { return fmt(x, 1); }).join(' × '); };
      if (p.status === 'differs') {
        var dd = [['L', r.d.l, r.length], ['W', r.d.w, r.width], ['T', r.d.t, r.thk]].filter(function (x) { return x[1] != null && Math.abs(x[1]) > (x[0] === 'L' ? Math.max(2, x[2] * 0.002) : 2); })
          .map(function (x) { return x[0] + ' ' + (x[1] > 0 ? '+' : '') + fmt(x[1], 1); });
        p.notes.push('PDF ≠ STEP: ' + dd.join(', '));
        checks.push({ level: 'error', key: p.key, text: where() + ': PDF ' + dims([r.length, r.width, r.thk]) + ' mm but STEP "' + b.file.name + '" body ' + (b.b.i + 1) + ' is ' + dims(b.size) +
          ' mm (' + dd.join(', ') + ' mm). Check the drawing / model; the PDF sizes are used.' });
      } else if (p.status === 'match' && b.code && partCode(r.part) && !sameCode(r, b)) {
        p.notes.push('File name ' + b.code + ' ≠ PDF ' + partCode(r.part));
        checks.push({ level: 'error', key: p.key, text: 'STEP "' + b.file.name + '" (' + b.code + ') is ' + dims(b.size) + ' mm: that is ' + r.part + ' in ' + r.title + '. Check the file name / part number.' });
      } else if (p.status === 'no-step' && anyModel) {
        p.notes.push('No STEP model');
        checks.push({ level: 'warn', key: p.key, text: where() + ' (' + dims([r.length, r.width, r.thk]) + ' mm): no STEP model matches it; sizes from the PDF, part weight estimated from the box.' });
      } else if (p.status === 'step-only' && rows.length) {
        p.notes.push('Not in the PDF drawings');
        checks.push({ level: 'warn', key: p.key, text: 'STEP "' + b.file.name + '" body ' + (b.b.i + 1) + ' (' + dims(b.size) + ' mm) is in no PDF drawing table; its sizes come from the model.' });
      }
      if (r && b) p.hint = [0, 1, 2].filter(function (i) { return from[i] === 'step'; }).map(function (i) { return 'LWT'[i]; }).join(', ');
      if (p.hint) p.hint += ' from STEP (not in the PDF)';
      return p;
    };
    var parts = rows.map(function (r) { return item(r, r.body || null); })
      .concat(bodies.filter(function (b) { return !b.row; }).map(function (b) { return item(null, b); }));
    files.forEach(function (x) {
      var f = x.f;
      if (f.kind === 'drawing') {
        if (f.status === 'no-table') checks.push({ level: 'warn', text: f.name + ': no part table (Part No / Length / Width) was found; sizes come from the 3D model only.' });
        if (f.drawing && f.drawing.tolerance != null) checks.push({ level: 'info', text: (f.drawing.title || titleOf(f.name)) + ': tolerance ±' + f.drawing.tolerance + ' mm' + (f.drawing.notes && f.drawing.notes[0] ? ' — ' + f.drawing.notes[0] : '') + '.' });
      } else if (f.kind === 'cad2d') checks.push({ level: 'info', text: f.name + ': stored for reference (sizes are read from PDF drawings and STEP / IGES models).' });
    });
    var order = { error: 0, warn: 1, info: 2 };
    checks.sort(function (x, y) { return order[x.level] - order[y.level]; });
    var natural = function (x, y) { return String(x).localeCompare(String(y), undefined, { numeric: true }); };
    parts.sort(function (x, y) { return natural(x.code || (x.body && x.body.file.name), y.code || (y.body && y.body.file.name)) || natural(x.title, y.title) || desc(x.size[1] || 0, y.size[1] || 0); });
    var count = function (st) { return parts.filter(function (p) { return p.status === st; }).length; };
    return { parts: parts, checks: checks, rows: rows, files: files, groups: groups,
      counts: { match: count('match'), differs: count('differs'), noStep: count('no-step'), stepOnly: count('step-only') } };
  }

  /* ---------------- rendering ---------------- */
  function renderSets() {
    var q = ($('#mcSearch').value || '').toLowerCase().trim();
    var list = S.sets.filter(function (x) { return !q || String(x.text || '').toLowerCase().indexOf(q) >= 0; });
    $('#mcSets').innerHTML = list.length ? list.map(function (x) {
      return '<button type="button" class="mc-set' + (S.current === x.id ? ' on' : '') + '" data-set="' + esc(x.id) + '"><b>' + esc(x.name) + '</b>' +
        '<small>' + esc(new Date(x.at).toLocaleDateString('en-IN')) + ' · ' + esc(x.byName || x.by || '') + (x.unit && UN() ? ' · ' + esc(UN().label(x.unit)) : '') + '</small>' +
        '<small>' + x.models + ' model' + (x.models === 1 ? '' : 's') + ' · ' + x.drawings + ' drawing' + (x.drawings === 1 ? '' : 's') +
        (x.pending ? ' · <span class="chip warn">reading ' + x.pending + '</span>' : '') + (x.failed ? ' · <span class="chip err">' + x.failed + ' failed</span>' : '') + '</small></button>';
    }).join('') : '<div class="empty">' + (q ? 'No upload set matches "' + esc(q) + '".' : 'No machining parts uploaded yet.') + '</div>';
  }
  function statusChip(f) {
    var t = { queued: ['warn', 'waiting'], reading: ['warn', 'reading 3D…'], done: ['ok', f.kind === 'drawing' ? 'table read' : 'read'], failed: ['err', 'failed'],
      drawing: ['warn', 'reading…'], 'no-table': ['warn', 'no table'], stored: ['', 'stored'] }[f.status] || ['', f.status];
    return '<span class="chip ' + t[0] + '">' + esc(t[1]) + '</span>';
  }
  /* ---------------- Unit 1 quotation (template: Quotation, Costing, Enquiry review, Contract, CBD) ---------------- */
  var MQ = function () { return window.RFQ_MQUOTE || null; };
  var Q_FIELDS = [
    ['Quote details', [['program', 'Program', 'text'], ['date', 'Quote date', 'text'], ['rev', 'Rev', 'text'], ['enquiryNo', 'Enquiry no', 'text'],
      ['enquiryDate', 'Enquiry date', 'text'], ['reviewDate', 'Feasibility review date', 'text'], ['buyer', 'Buyer', 'text'], ['drawingRev', 'Drawing rev / date', 'text'],
      ['grade', 'RM grade', 'text'], ['rmPrice', 'RM price / kg (Rs)', 'num'], ['devCost', 'Development cost (Rs, blank = NRE total)', 'num'],
      ['incoterms', 'Incoterms', 'text'], ['note', 'Note (term 5)', 'area'], ['instrument', 'Special instrument (review 10)', 'text'], ['tools', 'New tools / fixtures (review 15)', 'text']]],
    ['Stock and machines', [['allowLW', 'Stock allowance on L and W (total mm)', 'num'], ['allowT', 'Thickness allowance before standard plate (mm)', 'num'],
      ['vmc2Name', 'Machine 1 name', 'text'], ['vmc2Rate', 'Machine 1 rate (Rs/h)', 'num'], ['vmc2MaxL', 'Machine 1 max part length (mm)', 'num'],
      ['vmc5Name', 'Machine 2 name', 'text'], ['vmc5Rate', 'Machine 2 rate (Rs/h)', 'num'], ['eff', 'Machine efficiency', 'num'], ['setupHours', 'Setting hours per part', 'num']]],
    ['Process costs per part (Rs)', [['cutting', 'Cutting', 'num'], ['deepHole', 'Deep hole drilling', 'num'], ['ht', 'HT', 'num'], ['plating', 'Plating', 'num'],
      ['cleaning', 'Cleaning', 'num'], ['deburr', 'Deburring', 'num'], ['inspection', 'Inspection', 'num'], ['rpOil', 'RP oil', 'num'], ['marking', 'Marking', 'num'], ['bof', 'BOF', 'num']]],
    ['Percentages and one-time costs', [['pct.tool', 'Tool maintenance %', 'pct'], ['pct.inv', 'Inventory carrying % (on RM)', 'pct'], ['pct.credit', 'Cost of credit %', 'pct'],
      ['pct.oh', 'Overheads %', 'pct'], ['pct.profit', 'Profit %', 'pct'], ['pct.pack', 'Packing %', 'pct'], ['pct.rej', 'Rejection %', 'pct'], ['pct.trans', 'Transportation %', 'pct'],
      ['nre.tooling', 'Tooling (Rs)', 'num'], ['nre.casting', 'Forging / casting tools (Rs)', 'num'], ['nre.fixture', 'Fixture (Rs)', 'num'], ['nre.gauge', 'Gauge (Rs)', 'num']]]
  ];
  function today() { var d = new Date(); return String(d.getDate()).padStart(2, '0') + '.' + String(d.getMonth() + 1).padStart(2, '0') + '.' + d.getFullYear(); }
  function getPath(o, k) { return k.split('.').reduce(function (x, j) { return x == null ? x : x[j]; }, o); }
  function setPath(o, k, v) { var p = k.split('.'), x = o; while (p.length > 1) { var j = p.shift(); x = x[j] = x[j] || {}; } x[p[0]] = v; }
  // the saved inputs, the draft being typed, then the defaults
  function quoteInput(set) {
    S.qdraft = S.qdraft || {};
    var c = S.qdraft[set.id] || JSON.parse(JSON.stringify(set.costing || {}));
    if (!c.program) c.program = set.name; c.customer = set.customer || '';
    if (!c.enquiryNo) c.enquiryNo = set.rfqNo || ''; if (!c.date) c.date = today(); if (!c.reviewDate) c.reviewDate = c.date;
    if (!c.grade && set.material && !/^steel$/i.test(set.material)) c.grade = set.material;
    c.parts = c.parts || {};
    return c;
  }
  // the parts of the quotation, in the order of the drawing tables (then the models that are in no drawing)
  function quoteParts(c, q, s) {
    var M = MQ(); if (!M) return [];
    var list = c.parts.slice().sort(function (a, b) {
      var ia = a.row ? c.rows.indexOf(a.row) : 1e6, ib = b.row ? c.rows.indexOf(b.row) : 1e6; return ia - ib;
    });
    return list.filter(function (p) { return p.size[0] != null && p.size[1] != null; }).map(function (p) {
      var o = q.parts[p.key] || {}, L = p.size[0], W = p.size[1], t = p.size[2] || 0;
      var part = {
        key: p.key, partNo: M.partNo(p.row ? p.row.part || p.code : p.code || (p.body && stem(p.body.file.name))),
        name: p.row ? p.row.title : (p.body ? stem(p.body.file.name) : ''), qty: p.qty, grade: (p.row && p.row.material) || '',
        L: L, W: W, t: t, T: o.T != null && o.T !== '' ? Number(o.T) : M.plateFor(t, s.allowT),
        machine: o.machine || M.machineFor(L, s), hours: o.hours != null && o.hours !== '' ? Number(o.hours) : null, setup: o.setup != null && o.setup !== '' ? Number(o.setup) : s.setupHours
      };
      part.calc = M.price(part, s);
      return part;
    });
  }
  function quoteSection(c, set, canEdit) {
    var M = MQ(); if (!M) return '';
    var q = quoteInput(set), s = M.settings(q), parts = quoteParts(c, q, s), dis = canEdit ? '' : ' disabled';
    var fld = function (f) {
      var v = getPath(q, f[0]); if (v == null || v === '') v = f[2] === 'pct' ? (getPath(M.DEFAULTS, f[0]) * 100) : (getPath(M.DEFAULTS, f[0]) != null ? getPath(M.DEFAULTS, f[0]) : '');
      else if (f[2] === 'pct') v = Math.round(Number(v) * 10000) / 100;
      if (f[0] === 'devCost' && (q.devCost == null || q.devCost === '')) v = '';
      if (f[2] === 'area') return '<label class="mq-wide">' + esc(f[1]) + '<textarea data-q="' + f[0] + '" rows="2"' + dis + '>' + esc(v) + '</textarea></label>';
      return '<label>' + esc(f[1]) + '<input data-q="' + f[0] + '" data-kind="' + f[2] + '"' + (f[2] === 'text' ? '' : ' type="number" step="any"') + ' value="' + esc(v) + '"' + dis + '></label>';
    };
    var total = parts.reduce(function (t, p) { return t + p.calc.total * (p.qty || 1); }, 0), missing = parts.filter(function (p) { return !(p.hours > 0); }).length;
    return '<h3 id="mcQuote">Quotation · Unit 1 format <small class="note">Quotation, Costing, Enquiry review, Contract format and CBD sheets of the Unit 1 template, with live formulas</small></h3>' +
      '<div class="mq">' + Q_FIELDS.map(function (g, gi) {
        return '<details class="mq-group"' + (gi === 0 ? ' open' : '') + '><summary>' + esc(g[0]) + '</summary><div class="mq-grid">' + g[1].map(fld).join('') + '</div></details>';
      }).join('') +
      '<div class="scroll"><table class="tbl mq-parts"><thead><tr><th>#</th><th>Part no</th><th>Part name <small>(part L × W × T)</small></th><th class="num">Stock T × W × L (mm)</th>' +
        '<th class="num">RM kg</th><th>Machine</th><th class="num">Cycle time (h)</th><th class="num">Setting (h)</th><th class="num">Qty</th><th class="num">Price / part (Rs)</th></tr></thead><tbody>' +
      (parts.length ? parts.map(function (p, i) {
        return '<tr data-qk="' + esc(p.key) + '"><td>' + (i + 1) + '</td><td><b>' + esc(p.partNo) + '</b></td><td>' + esc(p.name) + '<small>' + [p.L, p.W, p.t].map(function (x) { return fmt(x, 1); }).join(' × ') + '</small></td>' +
          '<td class="num"><input class="mq-t" type="number" step="1" data-qp="T" value="' + esc(p.T) + '"' + dis + ' title="Stock plate thickness"> × ' + fmt(p.calc.I, 0) + ' × ' + fmt(p.calc.J, 0) + '</td>' +
          '<td class="num">' + fmt(p.calc.K, 1) + '</td>' +
          '<td><select data-qp="machine"' + dis + '><option value="vmc2"' + (p.machine === 'vmc2' ? ' selected' : '') + '>' + esc(s.vmc2Name) + '</option><option value="vmc5"' + (p.machine === 'vmc5' ? ' selected' : '') + '>' + esc(s.vmc5Name) + '</option></select></td>' +
          '<td class="num"><input type="number" min="0" step="0.5" data-qp="hours" value="' + (p.hours == null ? '' : p.hours) + '"' + dis + ' class="' + (p.hours > 0 ? '' : 'mq-need') + '"></td>' +
          '<td class="num"><input type="number" min="0" step="0.5" data-qp="setup" value="' + p.setup + '"' + dis + '></td>' +
          '<td class="num">' + fmt(p.qty) + '</td><td class="num"><b>' + fmt(p.calc.total, 0) + '</b><small>RM ' + fmt(p.calc.rm, 0) + ' · machining ' + fmt(p.calc.machining, 0) + '</small></td></tr>';
      }).join('') : '<tr><td colspan="10" class="empty">No parts with sizes yet.</td></tr>') +
      '</tbody><tfoot><tr><td colspan="9" class="num">Total for the set (price × qty) · one-time costs ' + fmt(M.nreTotal(s), 0) + ' · development cost ' + fmt(s.devCost != null ? s.devCost : M.nreTotal(s), 0) + '</td><td class="num"><b>' + fmt(total, 0) + '</b></td></tr></tfoot></table></div>' +
      (missing ? '<p class="note mq-warn">Enter the cycle time of ' + missing + ' part' + (missing === 1 ? '' : 's') + ' (hours on the machine).</p>' : '') +
      '<div class="export">' + (canEdit ? '<button class="btn ghost sm" type="button" id="mqSave">Save quotation details</button>' : '') +
        '<button class="btn sm" type="button" id="mqExcel"' + (parts.length ? '' : ' disabled') + '>Download Unit 1 quotation (Excel)</button><span class="note" id="mqMsg"></span></div></div>';
  }
  function readQuoteForm(set) {
    var q = quoteInput(set);
    document.querySelectorAll('#mcDetail [data-q]').forEach(function (el) {
      var k = el.dataset.q, kind = el.dataset.kind, v = el.value;
      if (kind === 'num') v = v === '' ? '' : Number(v);
      else if (kind === 'pct') v = v === '' ? '' : Number(v) / 100;
      setPath(q, k, v);
    });
    document.querySelectorAll('#mcDetail tr[data-qk]').forEach(function (tr) {
      var o = q.parts[tr.dataset.qk] = q.parts[tr.dataset.qk] || {};
      tr.querySelectorAll('[data-qp]').forEach(function (el) { o[el.dataset.qp] = el.value === '' ? '' : (el.dataset.qp === 'machine' ? el.value : Number(el.value)); });
    });
    S.qdraft[set.id] = q;
    return q;
  }
  function wireQuote() {
    var set = S.data && S.data.set, box = $('#mcDetail'); if (!set || !MQ() || !$('#mcQuote')) return;
    var t = null;
    box.querySelectorAll('.mq [data-q], .mq [data-qp]').forEach(function (el) {
      el.addEventListener('change', function () { readQuoteForm(set); clearTimeout(t); t = setTimeout(function () { var y = window.scrollY; renderSet(); window.scrollTo(0, y); }, 50); });
    });
    var sv = $('#mqSave'); if (sv) sv.onclick = async function () {
      var q = readQuoteForm(set), body = JSON.parse(JSON.stringify(q));
      try { S.data.set = (await post('settings', { id: set.id }, { costing: body })).set; delete S.qdraft[set.id]; $('#mqMsg').textContent = 'Saved.'; }
      catch (e) { $('#mqMsg').textContent = e.message; }
    };
    $('#mqExcel').onclick = async function () {
      var msg = $('#mqMsg');
      try {
        if (!window.ExcelJS) throw Error('The Excel library is not loaded.');
        var q = readQuoteForm(set), M = MQ(), s = M.settings(q), parts = quoteParts(compute(S.data), q, s);
        msg.textContent = 'Preparing…';
        var r = await fetch(M.TEMPLATE, { credentials: 'same-origin', cache: 'no-store' });
        if (!r.ok) throw Error('Unit 1 template not found (' + M.TEMPLATE + ')');
        var buf = await M.build(window.ExcelJS, await r.arrayBuffer(), { settings: q, parts: parts.map(function (p) {
          return { partNo: p.partNo, name: p.name, qty: p.qty, grade: p.grade, L: p.L, W: p.W, T: p.T, machine: p.machine, hours: p.hours || 0, setup: p.setup };
        }) });
        var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
        a.download = ('Unit1 Quotation ' + (q.customer || set.customer || '') + ' ' + (q.program || set.name)).replace(/[^\w .-]+/g, '_').replace(/\s+/g, ' ').trim() + '.xlsx';
        document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
        msg.textContent = 'Downloaded (' + parts.length + ' parts).';
      } catch (e) { msg.textContent = e.message; }
    };
  }

  function renderSet() {
    var box = $('#mcDetail'), d = S.data;
    if (!d) { box.innerHTML = '<div class="empty">Choose an upload set on the left, or upload drawings and 3D models.</div>'; return; }
    var s = d.set, c = compute(d), canEdit = role() !== 'viewer';
    var mats = MATERIALS.map(function (m) { return '<option' + (m[0] === s.material ? ' selected' : '') + ' data-rho="' + (m[1] || '') + '">' + esc(m[0]) + '</option>'; }).join('');
    if (!MATERIALS.some(function (m) { return m[0] === s.material; }) && s.material) mats += '<option selected>' + esc(s.material) + '</option>';
    var tot = c.parts.reduce(function (t, p) { t.block += (p.blockKg || 0) * p.qty; t.part += (p.partKg || 0) * p.qty; t.n += p.qty; return t; }, { block: 0, part: 0, n: 0 });
    var dims = function (v, src, want) { return v.map(function (x, i) { var t = fmt(x, 1); return src && src[i] !== want ? '<i title="from the ' + (src[i] === 'step' ? 'STEP model' : 'PDF') + '">' + t + '</i>' : t; }).join(' × '); };
    var chip = function (p) {
      var t = { match: ['ok', 'PDF = STEP'], differs: ['err', 'PDF ≠ STEP'], 'no-step': ['warn', 'no STEP'], 'step-only': ['warn', 'not in PDF'] }[p.status];
      var delta = p.d && p.body ? '<small>Δ ' + [p.d.l, p.d.w, p.d.t].map(function (x) { return x == null ? '—' : fmt(Math.abs(x), 1); }).join(' / ') + '</small>' : '';
      return '<span class="chip ' + t[0] + '">' + t[1] + '</span>' + delta;
    };
    var linked = c.groups.filter(function (g) { return !g.own; });
    var busy = c.files.some(function (x) { return x.f.status === 'queued' || x.f.status === 'reading'; });
    box.innerHTML =
      '<div class="mc-head"><div><h2>' + esc(s.name) + '</h2><span class="note">' + esc([s.unit && UN() ? UN().label(s.unit) : '', s.customer, s.rfqNo, new Date(s.at).toLocaleString('en-IN'), s.byName || s.by].filter(Boolean).join(' · ')) + '</span>' +
        (linked.length ? '<small class="note mc-linked">Same RFQ: ' + linked.map(function (g) { return '<button type="button" class="linkish" data-set="' + esc(g.set.id) + '">' + esc(g.set.name) + '</button>'; }).join(', ') +
          ' — their files are included below.</small>' : '') + '</div>' +
      '<div class="export"><button class="btn ghost sm" id="mcExcel" type="button">Excel</button>' + (canEdit ? '<button class="btn ghost sm" id="mcDelete" type="button">Delete set</button>' : '') + '</div></div>' +
      '<div class="mc-settings"><label>Allowance per side (mm)<input id="mcAllow" type="number" min="0" max="500" step="0.5" value="' + esc(s.allowance) + '"' + (canEdit ? '' : ' disabled') + '></label>' +
      '<label>Material<select id="mcMat"' + (canEdit ? '' : ' disabled') + '>' + mats + '</select></label>' +
      '<label>Density (g/cm³)<input id="mcRho" type="number" min="0.5" max="25" step="0.01" value="' + esc(s.density) + '"' + (canEdit ? '' : ' disabled') + '></label>' +
      '<label>Customer<input id="mcCust" value="' + esc(s.customer || '') + '"' + (canEdit ? '' : ' disabled') + '></label>' +
      '<label>RFQ no<input id="mcRfq" value="' + esc(s.rfqNo || '') + '"' + (canEdit ? '' : ' disabled') + '></label>' +
      '<label>Unit<select id="mcUnit"' + (canEdit ? '' : ' disabled') + '>' + unitOptions(s.unit || '') + '</select></label>' +
      (canEdit ? '<button class="btn sm" id="mcSave" type="button">Save</button>' : '') + '</div>' +
      (canEdit ? '<label class="drop mc-drop" for="mcAddFile"><span class="btn ghost sm">Add files to this set</span><small>PDF · STEP / IGES · DWG / DXF · ZIP</small>' +
        '<input type="file" id="mcAddFile" multiple accept=".pdf,.stp,.step,.igs,.iges,.dwg,.dxf,.zip"></label>' : '') +
      (c.checks.length ? '<h3>Checks</h3><ul class="mc-checks">' + c.checks.map(function (k) {
        return '<li class="' + k.level + '"><span class="tag">' + { error: 'Check', warn: 'Note', info: 'Info' }[k.level] + '</span>' + esc(k.text) + '</li>';
      }).join('') + '</ul>' : '') +
      '<h3>Parts <small class="note">' + c.parts.length + ' part' + (c.parts.length === 1 ? '' : 's') + ' · ' + fmt(tot.n) + ' pcs · ' +
        [c.counts.match && c.counts.match + ' PDF = STEP', c.counts.differs && c.counts.differs + ' differ', c.counts.noStep && c.counts.noStep + ' no STEP', c.counts.stepOnly && c.counts.stepOnly + ' not in PDF'].filter(Boolean).join(' · ') +
        ' · raw blocks ' + fmt(tot.block, 1) + ' kg · parts ' + fmt(tot.part, 1) + ' kg · removed ' + fmt(tot.block - tot.part, 1) + ' kg (' + (tot.block ? fmt((1 - tot.part / tot.block) * 100, 1) : '—') + ' %)</small></h3>' +
      '<p class="note mc-legend">Sizes come from the PDF drawing; a size missing in the PDF is taken from the STEP model (<i>italic</i>). Every part is cross-checked PDF against STEP and listed once.</p>' +
      '<div class="scroll"><table class="tbl mc-parts"><thead><tr><th>Part</th><th>Drawing</th><th class="num">PDF L × W × T (mm)</th><th class="num">STEP L × W × T (mm)</th><th>Cross-check</th>' +
      '<th class="num">Raw block (+' + esc(s.allowance) + ' /side)</th><th class="num">Qty</th><th class="num">Block kg</th><th class="num">Part kg</th><th class="num">Removed kg</th>' +
      '<th class="num">Surface m²</th><th>3D</th></tr></thead><tbody>' +
      (c.parts.length ? c.parts.map(function (p) {
        var r = p.row, b = p.body;
        return '<tr class="' + (p.status === 'differs' || p.notes.some(function (n) { return /≠/.test(n); }) ? 'mc-flag' : '') + '"><td><b>' + esc(p.code || (b ? stem(b.file.name) : '')) + '</b>' +
          (b ? '<small>' + esc(stem(b.file.name)) + ' · body ' + (b.b.i + 1) + '</small>' : '') +
          (p.notes.length ? '<small class="mc-note">' + esc(p.notes.join('; ')) + '</small>' : '') + (p.hint ? '<small>' + esc(p.hint) + '</small>' : '') + '</td>' +
          '<td>' + (r ? esc(r.title) + '<small>' + esc([r.sno && 'S.No ' + r.sno, r.part].filter(Boolean).join(' · ')) + '</small>' : '<small>—</small>') + '</td>' +
          '<td class="num">' + (r ? dims(p.size, p.from, 'pdf') : '—') + '</td>' +
          '<td class="num">' + (b ? dims(b.size) : '—') + '</td>' +
          '<td>' + chip(p) + '</td>' +
          '<td class="num">' + (p.block ? p.block.join(' × ') : '—') + '</td>' +
          '<td class="num">' + (canEdit ? '<input class="mc-qty" type="number" min="1" step="1" value="' + p.qty + '" data-qty="' + esc(p.key) + '">' : p.qty) + '</td>' +
          '<td class="num">' + fmt(p.blockKg, 2) + '</td><td class="num">' + fmt(p.partKg, 2) + (p.partEst && p.partKg != null ? '<small>box, no STEP</small>' : '') + '</td>' +
          '<td class="num">' + fmt(p.removedKg, 2) + '<small>' + fmt(p.removedPct, 1) + ' %</small></td>' +
          '<td class="num">' + fmt(p.areaM2, 3) + '</td>' +
          '<td>' + (b ? '<button class="btn ghost sm" type="button" data-view="' + b.file.n + '" data-vset="' + esc(b.g.set.id) + '" data-body="' + b.b.i + '">View</button>' : '') + '</td></tr>';
      }).join('') : '<tr><td colspan="12" class="empty">' + (busy ? 'The 3D models are being read on the server (about 20–40 s each)…' : 'No PDF part table or 3D model (STEP / IGES) in this set yet.') + '</td></tr>') +
      '</tbody></table></div>' +
      '<div class="mc-viewer" id="mcViewer" hidden><div class="mc-vbar"><b id="mcVTitle"></b><span class="export"><button class="btn ghost sm" data-cam="iso" type="button">Iso</button>' +
        '<button class="btn ghost sm" data-cam="top" type="button">Top</button><button class="btn ghost sm" data-cam="front" type="button">Front</button>' +
        '<button class="btn ghost sm" data-cam="fit" type="button">Fit</button><button class="btn ghost sm" id="mcVClose" type="button">Close</button></span></div>' +
        '<div class="mc-canvas" id="mcCanvas"></div><small class="note">Drag to rotate · right-drag to pan · wheel to zoom. The selected body is orange.</small></div>' +
      quoteSection(c, s, canEdit) +
      '<h3>Files <small class="note">' + c.files.length + ' file' + (c.files.length === 1 ? '' : 's') + (linked.length ? ' (with the sets of the same RFQ)' : '') + '</small></h3>' +
      '<div class="scroll"><table class="tbl"><thead><tr><th>File</th><th>Type</th><th class="num">Size</th><th>Status</th><th></th></tr></thead><tbody>' +
      c.files.map(function (x) {
        var f = x.f, g = x.g, m = g.models[f.n];
        var kind = { model: '3D model', drawing: 'PDF drawing', cad2d: f.name.split('.').pop().toUpperCase() }[f.kind];
        var info = f.kind === 'model' && m ? m.bodies.length + ' bod' + (m.bodies.length === 1 ? 'y' : 'ies') + ' · ' + fmt((m.ms || 0) / 1000, 0) + ' s' :
          f.kind === 'drawing' && f.drawing ? (f.drawing.rows || []).length + ' table row' + ((f.drawing.rows || []).length === 1 ? '' : 's') : '';
        var url = API + '?op=file&id=' + encodeURIComponent(g.set.id) + '&n=' + f.n;
        return '<tr><td>' + esc(f.name) + (g.own ? '' : '<small>in set ' + esc(g.set.name) + '</small>') + (f.error ? '<small class="mc-note">' + esc(f.error) + '</small>' : '') + '</td><td>' + esc(kind) + '</td><td class="num">' + fmt(f.size / 1048576, 1) + ' MB</td>' +
          '<td>' + statusChip(f) + ' <small>' + esc(info) + '</small></td><td class="mc-acts">' +
          (f.kind === 'drawing' ? '<a class="btn ghost sm" target="_blank" rel="noopener" href="' + url + '&view=1">Open</a>' : '') +
          (f.kind === 'model' && m ? '<button class="btn ghost sm" type="button" data-view="' + f.n + '" data-vset="' + esc(g.set.id) + '" data-body="-1">View 3D</button>' : '') +
          '<a class="btn ghost sm" href="' + url + '">Download</a>' +
          (canEdit && g.own ? '<button class="btn ghost sm" type="button" data-delfile="' + f.n + '" title="Remove this file from the set">×</button>' : '') + '</td></tr>';
      }).join('') + '</tbody></table></div>';
    wireSet();
  }
  // a set with the sets of the same RFQ no / customer (their drawings and models are checked together)
  async function loadData(id) {
    var d = await api('set', { id: id }), key = linkKey(d.set);
    var others = key ? S.sets.filter(function (x) { return x.id !== id && linkKey(x) === key; }) : [];
    d.linked = (await Promise.all(others.map(function (x) { return api('set', { id: x.id }).catch(function () { return null; }); }))).filter(Boolean);
    return d;
  }
  async function loadSets() { try { S.sets = (await api('list')).sets || []; } catch (e) { notice(e.message, 'err'); } renderSets(); }
  async function openSet(id, quiet) {
    S.current = id; renderSets();
    try { S.data = await loadData(id); } catch (e) { S.data = null; notice(e.message, 'err'); }
    if (S.shownModel && S.data) { var sg = groupsOf(S.data).find(function (g) { return g.set.id === S.shownModel.sid; }); if (!sg || !sg.models[S.shownModel.n]) closeViewer(); }
    var keepViewer = S.viewer && !$('#mcViewer') ? null : null;
    renderSet(); if (S.shownModel) showModel(S.shownModel.sid, S.shownModel.n, S.shownModel.b, true);
    await readDrawings();
    schedule();
    if (!quiet) $('#mcDetail').scrollIntoView({ block: 'start', behavior: 'smooth' });
    return keepViewer;
  }
  function schedule() {
    clearTimeout(S.poll);
    var s = S.data && S.data.set;
    if (s && groupsOf(S.data).some(function (g) { return g.set.files.some(function (f) { return f.status === 'queued' || f.status === 'reading'; }); }))
      S.poll = setTimeout(async function () { if (!panelOn()) return schedule(); await loadSets(); if (S.current === s.id) await openSet(s.id, true); }, 5000);
  }
  // PDFs of the set that are not read yet: read their part table here, store it on the server
  async function readDrawings() {
    if (!S.data || role() === 'viewer') return;
    var id = S.data.set.id, todo = [];
    groupsOf(S.data).forEach(function (g) { g.set.files.forEach(function (f) {
      if (f.kind === 'drawing' && (f.status === 'drawing' || !f.drawing || f.drawing.v !== PARSER_V) && !S.readingPdf[g.set.id + ':' + f.n]) todo.push({ s: g.set, f: f });
    }); });
    if (!todo.length) return;
    for (var i = 0; i < todo.length; i++) {
      var s = todo[i].s, f = todo[i].f; S.readingPdf[s.id + ':' + f.n] = true;
      try {
        var r = await fetch(API + '?op=file&id=' + encodeURIComponent(s.id) + '&n=' + f.n, { credentials: 'same-origin' });
        if (!r.ok) throw Error('HTTP ' + r.status);
        var info = await readPdf(await r.blob(), f.name);
        await post('drawing', { id: s.id, n: f.n }, info);
      } catch (e) { await post('drawing', { id: s.id, n: f.n }, { title: titleOf(f.name), rows: [], notes: ['Could not read: ' + e.message] }).catch(function () {}); }
    }
    if (S.current === id) { S.data = await loadData(id); renderSet(); }
    loadSets();
  }

  /* ---------------- upload ---------------- */
  function sendFile(setId, file, label) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest();
      x.open('POST', API + '?' + new URLSearchParams({ op: 'upload', id: setId, name: file.name }));
      x.setRequestHeader('Content-Type', 'application/octet-stream');
      x.upload.onprogress = function (e) { if (e.lengthComputable) notice(label + ' · ' + Math.round(e.loaded / e.total * 100) + ' %'); };
      x.onload = function () { var b = {}; try { b = JSON.parse(x.responseText); } catch (e) { /* IIS page */ } x.status < 300 ? resolve(b) : reject(Error(b.error || ('Upload failed (HTTP ' + x.status + ')'))); };
      x.onerror = function () { reject(Error('The upload was interrupted.')); };
      x.send(file);
    });
  }
  async function uploadFiles(files, setId) {
    files = Array.from(files || []); if (!files.length) return;
    if (S.busy) return; S.busy = true;
    try {
      if (!setId) {
        var name = ($('#mcName').value || '').trim() || stem(files[0].name).replace(/[_]+/g, ' ') + (files.length > 1 ? ' (+' + (files.length - 1) + ')' : '');
        setId = (await post('create', {}, { name: name, customer: $('#mcNewCust').value, rfqNo: $('#mcNewRfq').value, unit: $('#mcNewUnit') ? $('#mcNewUnit').value : '' })).set.id;
      }
      var skipped = [], added = 0;
      for (var i = 0; i < files.length; i++) {
        var r = await sendFile(setId, files[i], 'Uploading ' + (i + 1) + ' of ' + files.length + ': ' + files[i].name);
        skipped = skipped.concat(r.skipped || []); added += (r.added || []).length;
      }
      notice(added + ' file' + (added === 1 ? '' : 's') + ' added. 3D models are read on the server (about 20–40 s each).' +
        (skipped.length ? ' Skipped: ' + skipped.slice(0, 5).join(', ') + (skipped.length > 5 ? ' …' : '') : ''), 'ok');
      $('#mcFiles').value = ''; $('#mcName').value = ''; $('#mcPicked').textContent = '';
      await loadSets(); await openSet(setId);
    } catch (e) { notice(e.message, 'err'); }
    finally { S.busy = false; }
  }

  /* ---------------- 3D view ---------------- */
  async function showModel(setId, n, b, keepCamera) {
    var g = groupsOf(S.data).find(function (x) { return x.set.id === setId; }); if (!g) return;
    var s = g.set, m = g.models[n]; if (!m) return;
    var v = $('#mcViewer'); v.hidden = false;
    $('#mcVTitle').textContent = (s.files.find(function (f) { return f.n === n; }) || {}).name + (b >= 0 ? ' · body ' + (b + 1) : '');
    S.shownModel = { sid: setId, n: n, b: b };
    try {
      var mod = await import(new URL('js/machining-viewer.js', document.baseURI).href);
      var meshes = await Promise.all(m.bodies.map(async function (body) {
        var r = await fetch(API + '?' + new URLSearchParams({ op: 'mesh', id: s.id, n: n, b: body.i }), { credentials: 'same-origin' });
        if (!r.ok) throw Error('3D data not available (HTTP ' + r.status + ')');
        var buf = await r.arrayBuffer(), dv = new DataView(buf), nv = dv.getUint32(0, true), ni = dv.getUint32(4, true);
        return { positions: new Float32Array(buf, 8, nv * 3), indices: new Uint32Array(buf.slice(8 + nv * 12, 8 + nv * 12 + ni * 4)), highlight: body.i === b };
      }));
      S.viewer = mod.show($('#mcCanvas'), meshes, { keepCamera: keepCamera });
      if (!keepCamera) v.scrollIntoView({ block: 'center', behavior: 'smooth' });
    } catch (e) { $('#mcCanvas').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; }
  }
  function closeViewer() { var v = $('#mcViewer'); if (v) v.hidden = true; S.shownModel = null; if (S.viewer) { S.viewer.dispose(); S.viewer = null; } }

  /* ---------------- Excel ---------------- */
  async function excel(sets) {
    if (!window.ExcelJS) { notice('The Excel library is not loaded.', 'err'); return; }
    var wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('Machining parts'), wc = wb.addWorksheet('Checks');
    var head = ['Set', 'Customer', 'RFQ no', 'Part', 'Drawing', 'S.No', 'PDF part no', 'PDF L', 'PDF W', 'PDF T', 'STEP file', 'Body', 'STEP L', 'STEP W', 'STEP T',
      'Cross-check', 'Used L', 'Used W', 'Used T', 'Allowance /side', 'Block L', 'Block W', 'Block T', 'Material', 'Density', 'Qty',
      'Block kg/pc', 'Part kg/pc', 'Removed kg/pc', 'Removed %', 'Surface m²', 'Volume dm³', 'Notes'];
    var col = function (name) { var k = head.indexOf(name) + 1, t = ''; while (k) { t = String.fromCharCode(65 + (k - 1) % 26) + t; k = Math.floor((k - 1) / 26); } return t; };
    ws.addRow(head); wc.addRow(['Set', 'Level', 'Check']);
    [ws, wc].forEach(function (w) { w.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }; w.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF20262A' } }; w.views = [{ state: 'frozen', ySplit: 1 }]; });
    var done = {};
    for (var i = 0; i < sets.length; i++) {
      var id = sets[i].set ? sets[i].set.id : sets[i].id;
      if (done[id]) continue;                                   // already in the job of another set of the same RFQ
      var d = sets[i].set ? sets[i] : await loadData(id), s = d.set, c = compute(d);
      c.groups.forEach(function (g) { done[g.set.id] = true; });
      var setName = c.groups.map(function (g) { return g.set.name; }).join(' + ');
      c.parts.forEach(function (p) {
        var r = p.row, b = p.body;
        var row = ws.addRow([setName, s.customer || '', s.rfqNo || '', p.code, r ? r.title : '', r ? r.sno || '' : '', r ? r.part || '' : '',
          r ? r.length : null, r ? r.width : null, r ? r.thk : null, b ? b.file.name : '', b ? b.b.i + 1 : null,
          b ? +b.size[0].toFixed(1) : null, b ? +b.size[1].toFixed(1) : null, b ? +b.size[2].toFixed(1) : null,
          { match: 'PDF = STEP', differs: 'PDF ≠ STEP', 'no-step': 'No STEP', 'step-only': 'Not in PDF' }[p.status],
          p.size[0] != null ? +p.size[0].toFixed(1) : null, p.size[1] != null ? +p.size[1].toFixed(1) : null, p.size[2] != null ? +p.size[2].toFixed(1) : null,
          Number(s.allowance), p.block ? p.block[0] : null, p.block ? p.block[1] : null, p.block ? p.block[2] : null, s.material, Number(s.density), p.qty,
          null, p.partKg != null ? +p.partKg.toFixed(3) : null, null, null, p.areaM2 != null ? +p.areaM2.toFixed(3) : null, p.volumeDm3 != null ? +p.volumeDm3.toFixed(3) : null,
          p.notes.concat(p.hint ? [p.hint] : []).join('; ')]);
        var n = row.number, at = function (h) { return col(h) + n; };   // live formulas: change sizes / density in Excel and the weights follow
        if (p.block) row.getCell(head.indexOf('Block kg/pc') + 1).value = { formula: 'ROUND(' + at('Block L') + '*' + at('Block W') + '*' + at('Block T') + '*' + at('Density') + '/1000000,3)' };
        if (p.volumeDm3 != null) row.getCell(head.indexOf('Part kg/pc') + 1).value = { formula: 'ROUND(' + at('Volume dm³') + '*' + at('Density') + ',3)' };
        else if (p.partKg != null) row.getCell(head.indexOf('Part kg/pc') + 1).value = { formula: 'ROUND(' + at('Used L') + '*' + at('Used W') + '*' + at('Used T') + '*' + at('Density') + '/1000000,3)' };
        if (p.block && p.partKg != null) {
          row.getCell(head.indexOf('Removed kg/pc') + 1).value = { formula: 'ROUND(' + at('Block kg/pc') + '-' + at('Part kg/pc') + ',3)' };
          row.getCell(head.indexOf('Removed %') + 1).value = { formula: 'IF(' + at('Block kg/pc') + '>0,ROUND((1-' + at('Part kg/pc') + '/' + at('Block kg/pc') + ')*100,1),0)' };
        }
        if (p.status === 'differs') row.getCell(head.indexOf('Cross-check') + 1).font = { bold: true, color: { argb: 'FFC0392B' } };
      });
      c.checks.forEach(function (k) { wc.addRow([setName, { error: 'Check', warn: 'Note', info: 'Info' }[k.level], k.text]); });
    }
    ws.columns.forEach(function (cl, k) { cl.width = [24, 16, 12, 10, 16, 6, 14, 8, 8, 7, 30, 6, 8, 8, 7, 12, 8, 8, 7, 9, 8, 8, 7, 14, 8, 6, 10, 10, 11, 9, 9, 10, 40][k]; });
    wc.columns = [{ width: 24 }, { width: 8 }, { width: 110 }];
    var blob = new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = (sets.length === 1 ? (sets[0].set ? sets[0].set.name : sets[0].name) : 'Machining-parts-register').replace(/[^\w .-]+/g, '_') + '.xlsx';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
  }

  /* ---------------- wiring ---------------- */
  function wireSet() {
    var s = S.data.set;
    var mat = $('#mcMat'); if (mat) mat.onchange = function () { var r = mat.selectedOptions[0].dataset.rho; if (r) $('#mcRho').value = r; };
    var save = $('#mcSave'); if (save) save.onclick = async function () {
      try {
        S.data.set = (await post('settings', { id: s.id }, { allowance: $('#mcAllow').value, material: $('#mcMat').value, density: $('#mcRho').value,
          customer: $('#mcCust').value, rfqNo: $('#mcRfq').value, unit: $('#mcUnit') ? $('#mcUnit').value : undefined })).set;
        notice('Saved.', 'ok'); await loadSets(); await openSet(s.id, true);
      } catch (e) { notice(e.message, 'err'); }
    };
    var add = $('#mcAddFile'); if (add) add.onchange = function () { uploadFiles(add.files, s.id); };
    var del = $('#mcDelete'); if (del) del.onclick = async function () {
      if (!confirm('Delete the upload set "' + s.name + '" with its ' + s.files.length + ' file(s)? This cannot be undone.')) return;
      try { await post('delete', { id: s.id }); S.current = null; S.data = null; closeViewer(); notice('Deleted.', 'ok'); renderSet(); loadSets(); } catch (e) { notice(e.message, 'err'); }
    };
    $('#mcExcel').onclick = function () { excel([S.data]).catch(function (e) { notice(e.message, 'err'); }); };
    wireQuote();
  }
  function panelOn() { var p = $('#' + TAB); return p && !p.hidden; }
  function sync() {
    var p = $('#' + TAB); if (!p) return;
    var sel = document.querySelector('.tab[aria-selected="true"]'), on = !!sel && sel.dataset.tab === TAB;
    p.hidden = !on;
    var nu = $('#mcNewUnit'); if (on && nu && !nu.dataset.filled) { nu.dataset.filled = '1'; nu.innerHTML = unitOptions(window.RFQ_UNIT ? RFQ_UNIT.current() : '', 'Not assigned'); }
    if (on && !S.loaded) { S.loaded = true; loadSets().then(function () { if (S.sets[0] && !S.current) openSet(S.sets[0].id, true); }); }
  }
  function wire() {
    var p = $('#' + TAB); if (!p) return;
    if (window.MutationObserver) new MutationObserver(sync).observe($('.tabs'), { attributes: true, attributeFilter: ['aria-selected'], subtree: true });
    document.querySelectorAll('.tab').forEach(function (b) { b.addEventListener('click', function () { setTimeout(sync, 0); }); });
    $('#mcSearch').addEventListener('input', renderSets);
    $('#mcRefresh').addEventListener('click', function () { loadSets(); if (S.current) openSet(S.current, true); });
    $('#mcExportAll').addEventListener('click', function () {
      var q = ($('#mcSearch').value || '').toLowerCase().trim();
      var list = S.sets.filter(function (x) { return !q || String(x.text || '').toLowerCase().indexOf(q) >= 0; });
      if (!list.length) { notice('No upload sets to export.', 'err'); return; }
      notice('Preparing the register (' + list.length + ' set' + (list.length === 1 ? '' : 's') + ')…');
      excel(list).then(function () { notice('Register exported.', 'ok'); }).catch(function (e) { notice(e.message, 'err'); });
    });
    $('#mcFiles').addEventListener('change', function (e) {
      var f = Array.from(e.target.files || []);
      $('#mcPicked').textContent = f.length ? f.length + ' file' + (f.length === 1 ? '' : 's') + ': ' + f.map(function (x) { return x.name; }).slice(0, 4).join(', ') + (f.length > 4 ? ' …' : '') : '';
    });
    $('#mcUpload').addEventListener('click', function () {
      var f = $('#mcFiles').files; if (!f || !f.length) { notice('Choose PDF drawings, STEP / IGES models, DWG / DXF files or a ZIP.', 'err'); return; }
      uploadFiles(f, null);
    });
    var drop = $('#mcDrop');
    ['dragenter', 'dragover'].forEach(function (t) { drop.addEventListener(t, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
    ['dragleave', 'drop'].forEach(function (t) { drop.addEventListener(t, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
    drop.addEventListener('drop', function (e) { if (e.dataTransfer.files.length) { var dt = new DataTransfer(); Array.from(e.dataTransfer.files).forEach(function (f) { dt.items.add(f); }); $('#mcFiles').files = dt.files; $('#mcFiles').dispatchEvent(new Event('change')); } });
    p.addEventListener('click', function (e) {
      var t = e.target.closest('[data-set],[data-view],[data-cam],[data-delfile],#mcVClose'); if (!t) return;
      if (t.dataset.set) openSet(t.dataset.set);
      else if (t.dataset.view) showModel(t.dataset.vset || S.data.set.id, Number(t.dataset.view), Number(t.dataset.body));
      else if (t.dataset.cam && S.viewer) S.viewer.view(t.dataset.cam);
      else if (t.id === 'mcVClose') closeViewer();
      else if (t.dataset.delfile) {
        var f = S.data.set.files.find(function (x) { return x.n === Number(t.dataset.delfile); });
        if (f && confirm('Remove "' + f.name + '" from this set?')) post('delete', { id: S.data.set.id, n: f.n }).then(function () { if (S.shownModel && S.shownModel.sid === S.data.set.id && S.shownModel.n === f.n) closeViewer(); return openSet(S.data.set.id, true); }).catch(function (er) { notice(er.message, 'err'); });
      }
    });
    p.addEventListener('change', function (e) {
      var q = e.target.closest('[data-qty]'); if (!q) return;
      var o = Object.assign({}, S.data.set.overrides || {}); o[q.dataset.qty] = Object.assign({}, o[q.dataset.qty], { qty: Math.max(1, Math.round(Number(q.value) || 1)) });
      post('settings', { id: S.data.set.id }, { overrides: o }).then(function (b) { S.data.set = b.set; renderSet(); if (S.shownModel) showModel(S.shownModel.sid, S.shownModel.n, S.shownModel.b, true); }).catch(function (er) { notice(er.message, 'err'); });
    });
    if (role() === 'viewer') { var up = $('#mcNew'); if (up) up.hidden = true; }
    if (startHash === TAB) window.addEventListener('load', function () { setTimeout(function () { var b = document.querySelector('.tab[data-tab="' + TAB + '"]'); if (b) b.click(); }, 0); });
    sync();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire); else wire();
  window.RFQ_MACHINING = { partCode: partCode, readPdf: readPdf, compute: compute, rawBlock: rawBlock };
})();
