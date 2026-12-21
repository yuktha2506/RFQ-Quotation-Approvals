/* CORE: PDF text -> BOM rows, costing maths, Excel workbook. Pure functions, shared by page and tests. */
const CORE = (() => {
  const DENS = 7.85; // g/cc, mild steel (IS 2062)
  const num = (v) => { const n = parseFloat(v); return isFinite(n) ? n : 0; };
  const dimensionText = (v) => String(v || '').toUpperCase().replace(/[\u00D7\u2715\uFF0A*]/g, 'X');
  const PURCHASED_HOSE = /\b(?:HOSE\s*CLAMPS?|(?:RUBBER(?:\s+GAS)?|GAS|PU|POLYURETHANE)\s+HOSES?)\b/;
  const STANDARD_FASTENER = /\b(?:HEX(?:AGON(?:AL)?)?(?:\s*HEAD)?\s*(?:(?:CAP|SET)\s*)?(?:BOLTS?|NUTS?|SCREWS?)|SOCKET\s*HEAD\s*(?:COUNTER\s*SUNK\s*)?(?:(?:CAP|SET)\s*)?(?:BOLTS?|SCREWS?)|(?:CAP|SET|COUNTER\s*SUNK)\s*SCREWS?)\b/;
  const FABRICATED_FEATURE = /\b(?:BRACKETS?|MOUNTS?|MOUNTING|PLATES?|PLT|SUPPORTS?|HOLDERS?|HOUSINGS?|HOLES?|CUTOUTS?|TAPPED)\b/;
  function isBoughtOutDrawingPart(line) {
    const child = line.subDrg || {};
    const isSp2Number = [line.partNo, child.drgNo].some((number) =>
      /^10[. _-]26[. _-]0063(?:[ _-]+REV[ _-]*[A-Z0-9]+)?$/i.test(String(number || '').trim()));
    return isSp2Number || [line.desc, line.description, line.pdfDescription, child.title].some((description) => {
      const text = dimensionText(description).trim().replace(/[-_\u2010-\u2015\s]+/g, ' ');
      // BOSS / BOSSES are BOM (made-in-house) parts, not bought-outs.
      return /\bSP\s*2\s+WELD\s+PLATE\b/.test(text) ||
        (!FABRICATED_FEATURE.test(text) && (PURCHASED_HOSE.test(text) || STANDARD_FASTENER.test(text)));
    });
  }
  // Square / rectangular hollow section. Words such as SQUARE TUBE or RECT PIPE always mean one. A bare SHS / RHS does
  // too, except where it marks a side: "TAIL SECTION REAR RHS PLT" is a right-hand-side plate. So a bare SHS / RHS counts
  // only on a line that is not marked PLATE and has no plate word (PLT, PLATE, SHEET, SKIN), or, on a plate line, when the
  // marker leads a section size ("RHS 100X50X5"). On a plate line a size before the marker ("SIDE PLATE 6 THK X 300 X 400
  // RHS", "300X400X6 RHS PLT") is the plate's own size with a side marker after it, so it does not make the line a tube.
  const HOLLOW_WORDS = /\b(?:S(?:Q\.?|QR|QUARE)\s*(?:TUBE|PIPE|HOLLOW(?:\s+SECTION)?)|RECT(?:ANGULAR)?\s*(?:TUBE|PIPE|HOLLOW(?:\s+SECTION)?))\b/;
  const HOLLOW_TOKEN = /(?:^|[^A-Z])(?:SHS|RHS)(?![A-Z])/;
  const HOLLOW_SIZE_FIRST = /(?:^|[^A-Z])(?:SHS|RHS)\s*[-:_]?\s*\d+(?:\.\d+)?\s*X\s*\d/;
  const PLATE_WORD = /\b(?:PLT|PLATES?|SHEET|SKIN)\b/;
  function hollowSectionText(text, isPlateLine) {
    const t = dimensionText(text);
    if (HOLLOW_WORDS.test(t)) return true;
    if (!HOLLOW_TOKEN.test(t)) return false;
    if (!isPlateLine && !PLATE_WORD.test(t)) return true;
    return HOLLOW_SIZE_FIRST.test(t);
  }
  const plateLine = (line) => !!line && [line.kind, line.type].some((k) => String(k || '').toUpperCase() === 'PLATE');
  function isHollowSection(line) {
    if (!line) return false;
    return hollowSectionText(String(line.desc || '') + ' ' + String(line.size || line.stock || ''), plateLine(line));
  }
  const RECTANGULAR_TUBE = { test: (text) => hollowSectionText(text, false) };

  function rectangularTube(line) {
    const desc = dimensionText(line.desc);
    const size = dimensionText(line.size || line.stock);
    const isRectangular = hollowSectionText(desc, plateLine(line)) || hollowSectionText(size, plateLine(line));
    if (!isRectangular && line.kind !== 'TUBE' && line.type !== 'TUBE') return null;
    const text = desc + ' ' + size;
    const spec = text.match(/(?:^|[^A-Z0-9.])(\d+(?:\.\d+)?)\s*X\s*(\d+(?:\.\d+)?)\s*X\s*(\d+(?:\.\d+)?)(?![\d.])/);
    if (!spec && !isRectangular) return null;
    const a = Number(line.l) || (spec && Number(spec[1]));
    const b = Number(line.b) || (spec && Number(spec[2]));
    const thk = Number(line.thk) || (spec && Number(spec[3]));
    if (!(a > 0 && b > 0 && thk > 0 && thk * 2 < Math.min(a, b))) return null;
    const labelledLength = text.match(/(\d+(?:\.\d+)?)\s*(?:MM\s*)?(?:LG|LONG|LENGTH|LEN)\b/) || text.match(/\bL(?:ENGTH)?\s*[:=]\s*(\d+(?:\.\d+)?)/);
    const fourth = spec && text.slice(spec.index + spec[0].length).match(/^\s*(?:MM\s*)?(?:THK\.?\s*)?X\s*(\d+(?:\.\d+)?)/);
    return { a, b, thk, length: Number(line.tubeLg) || Number((labelledLength || fourth || [])[1]) || null };
  }

  function rectangularTubeWeight(tube, ca) {
    if (!tube || !(tube.length > 0) || !Number.isFinite(ca) || ca < 0) return null;
    return (2 * tube.a + 2 * tube.b - 4 * tube.thk) * (tube.length + ca) * tube.thk * DENS / 1e6;
  }

  /* ---------- text -> lines ---------- */
  function linesFromItems(items, tol) {
    tol = tol || 2.5;
    const rows = [];
    items
      .filter((i) => i.str && i.str.trim())
      .sort((a, b) => b.y - a.y || a.x - b.x)
      .forEach((it) => {
        let r = rows.find((r) => Math.abs(r.y - it.y) <= tol);
        if (!r) { r = { y: it.y, parts: [] }; rows.push(r); }
        r.parts.push(it);
      });
    return rows
      .sort((a, b) => b.y - a.y)
      .map((r) => r.parts.sort((a, b) => a.x - b.x).map((p) => p.str.trim()).join(' ').replace(/\s+/g, ' ').trim());
  }

  /* ---------- classification ---------- */
  function classify(desc, partNo) {
    const d = (desc || '').toUpperCase();
    if (RECTANGULAR_TUBE.test(d) || /\b(PIPE|TUBE|CHS|ERW)\b|\bNB\b/.test(d)) return 'TUBE';
    if (/\b(ISMC|ISMB|ISA|ISLB|ISWB|ANGLE|CHANNEL|BEAM|I-?BEAM|FLAT|ROUND|BAR|ROD)\b/.test(d)) return 'SECTION';
    if (/\b(PLT|PLATE|SHEET|SHT|CHEQ)/.test(d) || /PLT|PLATE/i.test(partNo || '')) return 'PLATE';
    return 'OTHER';
  }

  function plateDims(desc) {
    const d = (desc || '').toUpperCase().replace(/×/g, 'X');
    let m = d.match(/(\d+(?:\.\d+)?)\s*(?:MM)?\s*THK\.?\s*X\s*(\d+(?:\.\d+)?)\s*X\s*(\d+(?:\.\d+)?)/);
    if (!m) m = d.match(/(?:PLT|PLATE|SHEET|SHT)\.?\s*(\d+(?:\.\d+)?)\s*X\s*(\d+(?:\.\d+)?)\s*X\s*(\d+(?:\.\d+)?)/);
    if (!m) return null;
    const a = num(m[2]), b = num(m[3]);
    return { thk: num(m[1]), l: Math.max(a, b), b: Math.min(a, b) };
  }

  function sectionLength(desc) {
    const d = (desc || '').toUpperCase().replace(/×/g, 'X');
    let m = d.match(/(\d{3,6}(?:\.\d+)?)\s*(?:MM)?\s*(?:LG|LONG|LENGTH|LEN)\b/);
    if (!m) m = d.match(/\bL\s*=\s*(\d{3,6}(?:\.\d+)?)/);
    if (!m) m = d.match(/X\s*(\d{3,6}(?:\.\d+)?)\s*$/);
    return m ? num(m[1]) : 0;
  }


  /* overall blank size from the part's own "BEFORE BENDING / FLATTENED VIEW" region */
  function flattenedDims(items) {
    const fl = items.find((i) => /^FLATTENED VIEW$/i.test(i.str.trim()));
    if (!fl) return null;
    const before = items.find((i) => /^BEFORE BENDING$/i.test(i.str.trim()));
    const after = items.find((i) => /^AFTER BENDING$/i.test(i.str.trim()));
    const top = before ? before.y - 3 : fl.y + 260;
    const bottom = after ? after.y + 2 : fl.y - 5;
    let h = 0, v = 0;
    items.forEach((i) => {
      const t = i.str.trim();
      if (!/^\d+(\.\d+)?$/.test(t) || i.y >= top || i.y <= bottom) return;
      const n = num(t);
      if (i.v) v = Math.max(v, n); else h = Math.max(h, n);
    });
    if (!h || !v) return null;
    return { l: Math.max(h, v), b: Math.min(h, v) };
  }

  function buildRow(raw) {
    const type = classify(raw.desc, raw.partNo);
    const row = {
      sno: raw.sno, partNo: raw.partNo, desc: raw.desc, type,
      thk: 0, l: 0, b: 0, tubeLg: 0, qty: raw.qty || 1,
      bomWt: raw.wt, wt: null, remarks: '',
    };
    if (type === 'PLATE') {
      const dm = plateDims(raw.desc);
      if (dm) { row.thk = dm.thk; row.l = dm.l; row.b = dm.b; }
    } else if (type === 'TUBE' || type === 'SECTION') {
      const tube = rectangularTube(row);
      if (tube) Object.assign(row, { l: tube.a, b: tube.b, thk: tube.thk, tubeLg: tube.length });
      else row.tubeLg = sectionLength(raw.desc);
    }
    return row;
  }

  /* ---------- parse the drawing ---------- */
  const ROW_RE = /(?:^|\s)(\d{1,3})\s+([A-Z0-9][A-Z0-9_.\/]*(?:-[A-Z0-9_.\/]+)+)\s+([A-Za-z].*?)\s+(\d{1,4})\s+(\d+(?:\.\d+)?)\s*$/;

  function parseDrawing(pages) {
    const warnings = [];
    const pageLines = pages.map((p) => linesFromItems(p));
    const allText = pageLines.map((l) => l.join('\n')).join('\n');

    // BOM rows, first page that has any
    let rows = [];
    for (let p = 0; p < pageLines.length && !rows.length; p++) {
      const seen = new Set();
      pageLines[p].forEach((ln) => {
        const m = ln.match(ROW_RE);
        if (!m) return;
        const partNo = m[2];
        if (seen.has(partNo)) return;
        seen.add(partNo);
        rows.push({ sno: parseInt(m[1], 10), partNo, desc: m[3].trim(), qty: parseInt(m[4], 10), wt: num(m[5]) });
      });
    }
    rows.sort((a, b) => a.sno - b.sno);
    if (!rows.length) warnings.push('No bill of materials table was found in this PDF.');

    // title block
    const first = pages[0] || [];
    const drgMatch = allText.match(/\b([A-Z0-9]+(?:-[A-Z0-9]+)+_[A-Z]+)\b/);
    const drgFull = drgMatch ? drgMatch[1] : '';
    const drgNo = drgFull.replace(/_[A-Z]+$/, '');

    let partName = '';
    const label = first.find((i) => /^PART NAME$/i.test(i.str.trim()));
    if (label) {
      const cand = first
        .filter((i) => i.y < label.y - 2 && i.y > label.y - 45 && i.x >= label.x - 5 && i.str.trim().length > 3 && !/DRAWING NUMBER|REV|SHEET/i.test(i.str))
        .sort((a, b) => b.y - a.y)[0];
      if (cand) partName = cand.str.trim();
    }
    if (!partName) partName = drgNo;

    let rev = '00';
    if (drgFull) {
      const ln = pageLines[0].find((l) => l.includes(drgFull));
      if (ln) {
        const after = ln.slice(ln.indexOf(drgFull) + drgFull.length).trim().split(/\s+/);
        const r = after.find((t) => /^\d{2}$/.test(t));
        if (r) rev = r;
      }
    }

    const kgs = [...(pageLines[0] || []).join('\n').matchAll(/(\d+(?:\.\d+)?)\s*Kg\b/gi)].map((m) => num(m[1]));
    const drgWt = kgs.length ? Math.max.apply(null, kgs) : 0;

    const mat = allText.match(/IS\s*\d{3,4}\s*E\s*\d{3}\s*[A-Z]?\b/);
    const material = mat ? mat[0].replace(/\s+/g, ' ').replace(/E\s*(\d)/, 'E$1').trim() : '';

    const co = allText.match(/\b([A-Z][a-z]+(?: [A-Z][a-z]+)?)\s+Pvt\.?\s*Ltd/);
    const company = co ? co[1].toUpperCase() : '';

    const builtRows = rows.map(buildRow);
    builtRows.forEach((r) => {
      r.dimSrc = 'description';
      if (r.type !== 'PLATE' || !r.l) return;
      const pg = pages.find((items) => items.some((i) => i.str.trim() === r.partNo) && items.some((i) => /^FLATTENED VIEW$/i.test(i.str.trim())));
      const fd = pg && flattenedDims(pg);
      if (fd && Math.abs(fd.l - r.l) / r.l < 0.08 && Math.abs(fd.b - r.b) / r.b < 0.15) {
        r.l = fd.l; r.b = fd.b; r.dimSrc = 'flattened view';
      }
    });
    return {
      meta: { drgNo: drgNo || '', partName, rev, material, company, drgWt },
      rows: builtRows,
      warnings,
      textLength: allText.length,
    };
  }

  /* ---------- costing ---------- */
  function rowWt(r, mode) {
    if (r.wt !== null && r.wt !== undefined) return r.wt;
    return mode === 'total' && r.qty > 0 ? r.bomWt / r.qty : r.bomWt;
  }

  function calc(rows, p) {
    const out = rows.map((r) => {
      const drg = rowWt(r, p.wtMode), ca = r.ca == null ? p.ca : r.ca;
      const rmRate = r.rmRate == null ? p.rmRate : r.rmRate;
      const scrapRate = r.scrapRate == null ? p.scrapRate : r.scrapRate;
      const scrapRecovery = r.scrapRecovery == null ? (p.scrapRecovery == null ? 1 : p.scrapRecovery) : r.scrapRecovery;
      let rm;
      const tubeWt = rectangularTubeWeight(rectangularTube(r), Number(ca));
      if (tubeWt != null) rm = tubeWt;
      else if (r.type === 'PLATE') rm = (r.l + ca) * (r.b + ca) * r.thk * DENS / 1e6;
      else if (r.type === 'TUBE' || r.type === 'SECTION') rm = r.tubeLg > 0 ? drg * (r.tubeLg + ca) / r.tubeLg : drg;
      else rm = drg;
      const totDrg = drg * r.qty;
      const rmTot = rm * r.qty;
      const rmCost = rmTot * rmRate;
      const scrapWt = rmTot - totDrg;
      const scrapVal = scrapWt * scrapRate * scrapRecovery;
      return { drg, totDrg, rm, rmTot, rmCost, scrapWt, scrapVal, net: rmCost - scrapVal, rmRate, scrapRate, scrapRecovery, ca };
    });
    const sum = (k) => out.reduce((a, c) => a + c[k], 0);
    const bentIdx = rows.map((r, i) => (/BENT|BPLT|BEND/i.test(r.desc + ' ' + r.partNo) ? i : -1)).filter((i) => i >= 0);
    const rolledIdx = rows.map((r, i) => (/ROLL/i.test(r.desc + ' ' + r.partNo) ? i : -1)).filter((i) => i >= 0);
    return {
      rows: out,
      totals: {
        totDrg: sum('totDrg'), rmTot: sum('rmTot'), rmCost: sum('rmCost'),
        scrapWt: sum('scrapWt'), scrapVal: sum('scrapVal'), net: sum('net'),
        bent: bentIdx.reduce((a, i) => a + out[i].totDrg, 0),
        rolled: rolledIdx.reduce((a, i) => a + out[i].totDrg, 0),
      },
      bentIdx, rolledIdx,
    };
  }

  /* ---------- Excel ---------- */
  const HEAD = ['SNO', 'PART NO', 'DESCRIPTION', 'TYPE', 'GRADE', 'THK', 'L / A', 'B', 'TUBE LG', 'CA', 'QTY',
    'DRG WT/PC', 'TOTAL DRG WT', 'RM WT/PC', 'RM WT TOTAL', 'RM RATE', 'RM COST', 'SCRAP WT', 'SCRAP VALUE (-)', 'NET RM COST', 'REMARKS'];
  const WIDTH = [6, 24, 40, 9, 16, 6, 9, 9, 10, 6, 6, 11, 11, 11, 11, 9, 11, 10, 13, 13, 26];
  const NOTE = 'Rates and allowances from the default 0 BASE PRICE MASTER. Part dimensions, weights and quantities are taken from the selected drawing BOM or uploaded item list.';

  function buildWorkbook(ExcelJS, st, existingWorkbook) {
    const { meta, params: p, rows } = st;
    const c = calc(rows, p);
    const wb = existingWorkbook || new ExcelJS.Workbook();
    const previous = wb.getWorksheet('RM WORKING');
    if (previous) wb.removeWorksheet(previous.id);
    const ws = wb.addWorksheet('RM WORKING', { views: [{ state: 'frozen', xSplit: 2, ySplit: 5 }] });
    const NCOL = HEAD.length;
    WIDTH.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
    const thin = { style: 'thin', color: { argb: 'FF8C8C8C' } };
    const box = { top: thin, left: thin, bottom: thin, right: thin };
    const base = (meta.drgNo || 'DRAWING');
    const wtTxt = (meta.drgWt || c.totals.totDrg).toFixed(2);

    // title
    ws.mergeCells(1, 1, 1, NCOL);
    const t = ws.getCell(1, 1);
    t.value = `${meta.sheetNo || '01'} ${base} - PART WORKING SHEET  |  ${base}  -  ${meta.partName || base}  -  REV ${meta.rev || '00'}  -  DRAWING WT ${wtTxt} KG` + (meta.company ? `  |  ${meta.company}` : '');
    t.font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
    t.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3864' } };
    t.alignment = { vertical: 'middle' };
    ws.getRow(1).height = 24;

    // note
    ws.mergeCells(2, 1, 2, NCOL);
    const n = ws.getCell(2, 1);
    n.value = NOTE;
    n.font = { name: 'Calibri', size: 11, italic: true };
    n.alignment = { vertical: 'middle' };
    ws.getRow(2).height = 20;

    // scrap rate parameter (row 3)
    ws.getCell(3, 18).value = 'Scrap rate (Rs/kg)';
    ws.getCell(3, 18).font = { name: 'Calibri', size: 10, italic: true };
    ws.mergeCells(3, 18, 3, 19);
    ws.getCell(3, 18).alignment = { horizontal: 'right' };
    const sr = ws.getCell(3, 20);
    sr.value = p.scrapRate;
    sr.font = { name: 'Calibri', size: 11, color: { argb: 'FF00803C' } };
    sr.numFmt = '0.0';
    sr.border = box;
    sr.alignment = { horizontal: 'center' };

    // section band
    ws.mergeCells(4, 1, 4, NCOL);
    const s = ws.getCell(4, 1);
    s.value = 'A. BOM WORKING  |  RM cost less scrap value';
    s.font = { name: 'Calibri', size: 13, bold: true };
    s.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFBFBFBF' } };
    s.alignment = { vertical: 'middle' };
    ws.getRow(4).height = 22;

    // header
    const hr = ws.getRow(5);
    hr.height = 32;
    HEAD.forEach((h, i) => {
      const cell = hr.getCell(i + 1);
      cell.value = h;
      cell.font = { name: 'Calibri', size: 11, bold: true };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9E1F2' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cell.border = box;
    });

    const BLUE = { argb: 'FF0000FF' }, GREEN = { argb: 'FF00803C' };
    const first = 6;
    rows.forEach((r, i) => {
      const x = first + i;
      const k = c.rows[i];
      const row = ws.getRow(x);
      const put = (col, val, o) => {
        const cell = row.getCell(col);
        cell.value = val;
        cell.border = box;
        cell.font = { name: 'Calibri', size: 11, color: (o && o.color) || undefined };
        if (o && o.fmt) cell.numFmt = o.fmt;
        cell.alignment = { horizontal: (o && o.align) || 'center', vertical: 'middle' };
      };
      put(1, r.sno);
      put(2, r.partNo, { align: 'left' });
      put(3, r.desc, { align: 'left' });
      put(4, r.type);
      put(5, r.grade || st.meta.material || '');
      put(6, r.thk || null, { color: BLUE, fmt: '0.##' });
      put(7, r.l || null, { color: BLUE, fmt: '0.0#' });
      put(8, r.b || null, { color: BLUE, fmt: '0.0#' });
      put(9, r.tubeLg || null, { color: BLUE, fmt: '0.##' });
      put(10, r.basePriceRows ? { formula: `'0 BASE PRICE MASTER'!D${r.basePriceRows.R_CA}`, result: k.ca } : (r.ca == null ? p.ca : r.ca), { color: GREEN, fmt: '0.##' });
      put(11, r.qty, { color: BLUE });
      put(12, k.drg, { color: BLUE, fmt: '0.000' });
      put(13, { formula: `L${x}*K${x}`, result: k.totDrg }, { fmt: '0.000' });
      let f;
      if (r.type === 'PLATE') f = `(G${x}+J${x})*(H${x}+J${x})*F${x}*${DENS}/1000000`;
      else if (r.type === 'TUBE' || r.type === 'SECTION') f = `IF(I${x}>0,L${x}*(I${x}+J${x})/I${x},L${x})`;
      else f = `L${x}`;
      put(14, { formula: f, result: k.rm }, { fmt: '0.000' });
      put(15, { formula: `N${x}*K${x}`, result: k.rmTot }, { fmt: '0.000' });
      const rateFormula = r.basePriceRows && r.basePriceKey
        ? `'0 BASE PRICE MASTER'!D${r.basePriceRows[r.basePriceKey]}+'0 BASE PRICE MASTER'!D${r.basePriceRows.R_VEH}`
        : null;
      put(16, rateFormula ? { formula: rateFormula, result: k.rmRate } : (r.rmRate == null ? p.rmRate : r.rmRate), { color: GREEN, fmt: '0.##' });
      put(17, { formula: `O${x}*P${x}`, result: k.rmCost }, { fmt: '#,##0' });
      put(18, { formula: `O${x}-M${x}`, result: k.scrapWt }, { fmt: '0.00' });
      const scrapFormula = r.basePriceRows
        ? `R${x}*'0 BASE PRICE MASTER'!D${r.basePriceRows.R_SCRAP}*'0 BASE PRICE MASTER'!D${r.basePriceRows.R_SCRAPREC}`
        : `R${x}*${k.scrapRate}*${k.scrapRecovery}`;
      put(19, { formula: scrapFormula, result: k.scrapVal }, { fmt: '#,##0' });
      put(20, { formula: `Q${x}-S${x}`, result: k.net }, { fmt: '#,##0' });
      put(21, r.remarks || '', { align: 'left' });
      row.height = 18;
    });

    const last = first + rows.length - 1;
    const tr = first + rows.length;
    const trow = ws.getRow(tr);
    trow.height = 22;
    for (let col = 1; col <= NCOL; col++) {
      const cell = trow.getCell(col);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFA000' } };
      cell.font = { name: 'Calibri', size: 12, bold: true };
      cell.border = box;
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
    }
    trow.getCell(3).value = 'TOTAL A - NET RM';
    trow.getCell(3).alignment = { horizontal: 'left', vertical: 'middle' };
    const tot = (col, letter, key, fmt) => {
      const cell = trow.getCell(col);
      cell.value = rows.length ? { formula: `SUM(${letter}${first}:${letter}${last})`, result: c.totals[key] } : 0;
      cell.numFmt = fmt;
    };
    tot(13, 'M', 'totDrg', '0.00');
    tot(15, 'O', 'rmTot', '0.00');
    tot(17, 'Q', 'rmCost', '#,##0');
    tot(18, 'R', 'scrapWt', '0.00');
    tot(19, 'S', 'scrapVal', '#,##0');
    tot(20, 'T', 'net', '#,##0');

    // bent / rolled
    const sub = (rowNo, label, idx, key) => {
      const lc = ws.getCell(rowNo, 3);
      lc.value = label;
      lc.font = { name: 'Calibri', size: 11, italic: true };
      lc.border = box;
      const vc = ws.getCell(rowNo, 13);
      vc.value = idx.length ? { formula: idx.map((i) => `M${first + i}`).join('+'), result: c.totals[key] } : 0;
      vc.numFmt = '0.00';
      vc.border = box;
      vc.font = { name: 'Calibri', size: 11 };
      vc.alignment = { horizontal: 'center' };
    };
    sub(tr + 1, 'Bent parts drg wt (kg)', c.bentIdx, 'bent');
    sub(tr + 2, 'Rolled parts drg wt (kg)', c.rolledIdx, 'rolled');
    return wb;
  }

  function plasmaCut(line) {
    const profile = line.plasmaProfile;
    const length = Number(line.cutLengthMm);
    const recorded = Number.isFinite(length) && length > 0 ? length : null;
    if (profile && (line.operationSources || {}).cutLengthMm !== 'manual' &&
        Number.isFinite(profile.outerMm) && profile.outerMm > 0 &&
        Number.isFinite(profile.holesMm) && profile.holesMm >= 0) {
      if (!profile.unresolvedCount) return { cutMm: profile.outerMm + profile.holesMm, profile };
      if (recorded == null) return { cutMm: null, profile };
    }
    return { cutMm: recorded, profile: null };
  }
  return { DENS, calc, parseDrawing, buildRow, buildWorkbook, linesFromItems, rowWt, HEAD, dimensionText, rectangularTube, rectangularTubeWeight, isHollowSection, hollowSectionText, isBoughtOutDrawingPart, plasmaCut };
})();
if (typeof module !== 'undefined') module.exports = CORE;
