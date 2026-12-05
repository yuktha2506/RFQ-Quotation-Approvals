/* RM Sheet Builder UI: upload, review table, export. Uses CORE from core.js. */
(function () {
  var $ = function (s) { return document.querySelector(s); };
  var esc = function (v) { return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'); };
  var fmtN = function (n, d) { return n ? String(+Number(n).toFixed(d == null ? 3 : d)) : ''; };
  var inr = function (n) { return Math.round(n).toLocaleString('en-IN'); };

  var S = {
    meta: { sheetNo: '01', drgNo: '', partName: '', rev: '', material: '', drgWt: 0, company: '' },
    params: { ca: 10, rmRate: 78, scrapRate: 23.8, wtMode: 'piece' },
    rows: [],
    source: 'empty', fileName: '', note: ''
  };

  /* ---------- toast / status ---------- */
  var toastT;
  function toast(msg) {
    var t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastT); toastT = setTimeout(function () { t.hidden = true; }, 4200);
  }
  function setStatus(kind, html) { var s = $('#status'); s.className = 'status ' + (kind || ''); s.innerHTML = html || ''; }

  /* ---------- fields ---------- */
  var META_KEYS = ['sheetNo', 'drgNo', 'partName', 'rev', 'material', 'drgWt', 'company'];
  function fillFields() {
    META_KEYS.forEach(function (k) { var el = $('#m-' + k); el.value = k === 'drgWt' ? fmtN(S.meta[k], 3) : (S.meta[k] || ''); });
    ['ca', 'rmRate', 'scrapRate'].forEach(function (k) { $('#p-' + k).value = S.params[k]; });
    $('#p-wtMode').value = S.params.wtMode;
  }
  META_KEYS.forEach(function (k) {
    $('#m-' + k).addEventListener('input', function (e) {
      S.meta[k] = k === 'drgWt' ? (parseFloat(e.target.value) || 0) : e.target.value;
      update();
    });
  });
  ['ca', 'rmRate', 'scrapRate'].forEach(function (k) {
    $('#p-' + k).addEventListener('input', function (e) { S.params[k] = parseFloat(e.target.value) || 0; update(); });
  });
  $('#p-wtMode').addEventListener('change', function (e) { S.params.wtMode = e.target.value; renderTable(); update(); });

  /* ---------- table ---------- */
  var NUM = { thk: 1, l: 1, b: 1, tubeLg: 1, qty: 1 };
  function renderTable() {
    var w = $('#tableWrap');
    if (!S.rows.length) {
      w.innerHTML = '<div class="empty">Nothing here yet. Upload a drawing PDF above and the parts will appear in this table, or add rows by hand.</div>';
      return;
    }
    var h = '<table><thead><tr><th class="n">#</th><th>Part no</th><th>Description</th><th>Type</th><th class="n">THK</th><th class="n">L / A</th><th class="n">B</th><th class="n">Tube lg</th><th class="n">Qty</th><th class="n">Drg wt/pc</th><th class="n">RM wt/pc</th><th class="n">RM cost</th><th class="n">Scrap value</th><th class="n">Net RM cost</th><th></th></tr></thead><tbody>';
    S.rows.forEach(function (r, i) {
      var fv = r.dimSrc === 'flattened view' ? ' fv' : '';
      var inp = function (k, v, cls, label) { return '<input class="in ' + cls + '" data-i="' + i + '" data-k="' + k + '" value="' + esc(v) + '" aria-label="' + label + ', row ' + (i + 1) + '"' + (NUM[k] || k === 'wt' ? ' inputmode="decimal"' : '') + '>'; };
      h += '<tr>' +
        '<td class="n" style="font-family:var(--mono);font-size:13px;padding-right:8px">' + esc(r.sno) + '</td>' +
        '<td style="min-width:170px">' + inp('partNo', r.partNo, 'mono', 'Part number') + '</td>' +
        '<td style="min-width:250px">' + inp('desc', r.desc, '', 'Description') + '</td>' +
        '<td style="min-width:100px"><select class="in" data-i="' + i + '" data-k="type" aria-label="Type, row ' + (i + 1) + '">' +
          ['PLATE', 'TUBE', 'SECTION', 'OTHER'].map(function (t) { return '<option' + (t === r.type ? ' selected' : '') + '>' + t + '</option>'; }).join('') + '</select></td>' +
        '<td style="min-width:64px">' + inp('thk', fmtN(r.thk), 'num', 'Thickness') + '</td>' +
        '<td style="min-width:90px">' + inp('l', fmtN(r.l), 'num' + fv, 'Length') + '</td>' +
        '<td style="min-width:90px">' + inp('b', fmtN(r.b), 'num' + fv, 'Breadth') + '</td>' +
        '<td style="min-width:90px">' + inp('tubeLg', fmtN(r.tubeLg), 'num', 'Tube length') + '</td>' +
        '<td style="min-width:60px">' + inp('qty', r.qty, 'num', 'Quantity') + '</td>' +
        '<td style="min-width:92px">' + inp('wt', fmtN(CORE.rowWt(r, S.params.wtMode), 3), 'num', 'Drawing weight per piece') + '</td>' +
        '<td class="calc n" data-i="' + i + '" data-c="rm"></td>' +
        '<td class="calc n" data-i="' + i + '" data-c="rmCost"></td>' +
        '<td class="calc n" data-i="' + i + '" data-c="scrapVal"></td>' +
        '<td class="calc n net" data-i="' + i + '" data-c="net"></td>' +
        '<td><button class="x" type="button" data-del="' + i + '" aria-label="Delete row ' + (i + 1) + '">&times;</button></td></tr>';
    });
    w.innerHTML = h + '</tbody></table>';
  }

  $('#tableWrap').addEventListener('input', function (e) {
    var el = e.target, i = el.getAttribute('data-i'), k = el.getAttribute('data-k');
    if (i === null || !k || el.tagName === 'SELECT') return;
    var r = S.rows[+i];
    if (k === 'wt') { var v = parseFloat(el.value); r.wt = isFinite(v) ? v : null; }
    else if (NUM[k]) { r[k] = parseFloat(el.value) || 0; if (k === 'l' || k === 'b') r.dimSrc = 'edited'; }
    else r[k] = el.value;
    update();
  });
  $('#tableWrap').addEventListener('change', function (e) {
    var el = e.target;
    if (el.tagName === 'SELECT' && el.getAttribute('data-k') === 'type') { S.rows[+el.getAttribute('data-i')].type = el.value; update(); }
  });
  $('#tableWrap').addEventListener('click', function (e) {
    var d = e.target.getAttribute && e.target.getAttribute('data-del');
    if (d === null || d === undefined) return;
    S.rows.splice(+d, 1);
    S.rows.forEach(function (r, i) { r.sno = i + 1; });
    renderTable(); update();
  });
  $('#addRow').addEventListener('click', function () {
    S.rows.push({ sno: S.rows.length + 1, partNo: '', desc: '', type: 'PLATE', thk: 10, l: 0, b: 0, tubeLg: 0, qty: 1, bomWt: 0, wt: null, remarks: '', dimSrc: 'edited' });
    renderTable(); update();
    var ins = document.querySelectorAll('#tableWrap tbody tr:last-child input'); if (ins[0]) ins[0].focus();
  });

  /* ---------- live numbers ---------- */
  function update() {
    var c = CORE.calc(S.rows, S.params);
    c.rows.forEach(function (k, i) {
      var set = function (key, txt) { var el = document.querySelector('td[data-i="' + i + '"][data-c="' + key + '"]'); if (el) el.textContent = txt; };
      set('rm', k.rm.toFixed(3)); set('rmCost', inr(k.rmCost)); set('scrapVal', inr(k.scrapVal)); set('net', inr(k.net));
    });
    var t = c.totals;
    $('#tiles').innerHTML =
      '<div class="tile"><div class="k">Drawing weight</div><div class="v">' + t.totDrg.toFixed(2) + ' kg</div></div>' +
      '<div class="tile"><div class="k">RM weight</div><div class="v">' + t.rmTot.toFixed(2) + ' kg</div></div>' +
      '<div class="tile"><div class="k">RM cost</div><div class="v">&#8377;' + inr(t.rmCost) + '</div></div>' +
      '<div class="tile"><div class="k">Scrap weight</div><div class="v">' + t.scrapWt.toFixed(2) + ' kg</div></div>' +
      '<div class="tile"><div class="k">Scrap value (&minus;)</div><div class="v">&#8377;' + inr(t.scrapVal) + '</div></div>' +
      '<div class="tile main"><div class="k">Net RM cost</div><div class="v">&#8377;' + inr(t.net) + '</div></div>';
    var ck = $('#check');
    if (S.meta.drgWt > 0 && S.rows.length) {
      var d = Math.abs(t.totDrg - S.meta.drgWt);
      ck.innerHTML = d < 0.06
        ? '<span class="chip ok">BOM weights add up to ' + t.totDrg.toFixed(2) + ' kg, matching the drawing</span>'
        : '<span class="chip warn">BOM weights add up to ' + t.totDrg.toFixed(2) + ' kg, drawing says ' + S.meta.drgWt.toFixed(2) + ' kg</span>';
    } else ck.innerHTML = '';
    $('#dl').disabled = !S.rows.length;
    $('#copy').disabled = !S.rows.length;
  }

  function renderBanner() {
    var b = $('#banner');
    if (S.note) b.innerHTML = '<div class="banner"><span>' + esc(S.note) + '</span></div>';
    else b.innerHTML = '';
  }

  /* ---------- PDF reading ---------- */
  async function handleFile(file) {
    if (!file) return;
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') { setStatus('err', 'That file is not a PDF.'); return; }
    if (!window.pdfjsLib) { setStatus('err', 'The PDF reader did not load. Check your connection and reload the page.'); return; }
    setStatus('busy', '<span class="spin"></span>Reading ' + esc(file.name) + '...');
    try {
      pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
      var buf = new Uint8Array(await file.arrayBuffer());
      var pdf = await pdfjsLib.getDocument({ data: buf }).promise;
      var pages = [];
      for (var p = 1; p <= pdf.numPages; p++) {
        var pg = await pdf.getPage(p);
        var tc = await pg.getTextContent();
        pages.push(tc.items.map(function (i) { return { str: i.str, x: i.transform[4], y: i.transform[5], v: Math.abs(i.transform[1]) > Math.abs(i.transform[0]) }; }));
      }
      var res = CORE.parseDrawing(pages);
      if (res.textLength < 40) {
        setStatus('err', 'This PDF has no readable text, so it is probably a scan. Export the drawing from CAD as a text PDF and try again.');
        return;
      }
      S.meta = Object.assign({}, S.meta, res.meta);
      S.rows = res.rows; S.source = 'pdf'; S.fileName = file.name;
      S.note = res.rows.length ? '' : 'No bill of materials table was found in ' + file.name + '. Add the parts by hand with Add row.';
      fillFields(); renderTable(); update(); renderBanner();
      if (res.rows.length) {
        setStatus('', '');
        toast('Read ' + res.rows.length + ' part' + (res.rows.length === 1 ? '' : 's') + ' from ' + file.name);
      } else setStatus('err', 'No bill of materials table found in this PDF.');
    } catch (err) {
      setStatus('err', 'Could not read this PDF (' + esc(err && err.message ? err.message : 'unknown error') + ').');
    }
  }
  var drop = $('#drop');
  $('#file').addEventListener('change', function (e) { handleFile(e.target.files[0]); e.target.value = ''; });
  ['dragenter', 'dragover'].forEach(function (n) { drop.addEventListener(n, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
  ['dragleave', 'drop'].forEach(function (n) { drop.addEventListener(n, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
  drop.addEventListener('drop', function (e) { var f = e.dataTransfer && e.dataTransfer.files[0]; handleFile(f); });

  /* ---------- export ---------- */
  $('#dl').addEventListener('click', async function () {
    try {
      var wb = CORE.buildWorkbook(ExcelJS, S);
      var out = await wb.xlsx.writeBuffer();
      var name = (S.meta.drgNo || 'drawing') + '_RM_working_sheet.xlsx';
      var blob = new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      if (navigator.msSaveOrOpenBlob) navigator.msSaveOrOpenBlob(blob, name);
      else {
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = name;
        document.body.appendChild(a); a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
      }
      toast('Downloaded ' + name);
    } catch (err) {
      toast('Could not create the Excel file' + (err && err.message ? ': ' + err.message : '.'));
    }
  });
  $('#copy').addEventListener('click', async function () {
    var c = CORE.calc(S.rows, S.params);
    var lines = [CORE.HEAD.slice(0, 4).concat(['THK', 'L / A', 'B', 'TUBE LG', 'QTY', 'DRG WT/PC', 'RM WT/PC', 'RM COST', 'SCRAP VALUE', 'NET RM COST']).join('\t')];
    S.rows.forEach(function (r, i) {
      var k = c.rows[i];
      lines.push([r.sno, r.partNo, r.desc, r.type, r.thk || '', r.l || '', r.b || '', r.tubeLg || '', r.qty, k.drg.toFixed(3), k.rm.toFixed(3), Math.round(k.rmCost), Math.round(k.scrapVal), Math.round(k.net)].join('\t'));
    });
    try { await navigator.clipboard.writeText(lines.join('\n')); toast('Table copied. Paste it into Excel.'); }
    catch (e) { toast('Copy was blocked here. Select the table cells and copy them instead.'); }
  });

  /* ---------- boot ---------- */
  fillFields(); renderTable(); update(); renderBanner();
  $('#dlNote').textContent = 'Creates the Excel file in your layout, with live formulas.';
})();
