/* RFQ_PARSE: format-independent drawing reader used by the RFQ screen.
   Works on pdf.js text items ({str,x,y,w,h,v}) so it does not depend on one customer's layout.
   - BOM tables are found by their header row (ITEM / POS / PART NO / DESCRIPTION / QTY / MATERIAL ...),
     whether rows run downwards (header on top) or upwards (ISO style, header at the bottom).
   - Title blocks are read by label (DRG NO, TITLE, MATERIAL, REV, WEIGHT, THK, SIZE, CUSTOMER ...).
   - Falls back to the existing CORE.parseDrawing so the current drawing format keeps working.
   Pure functions: no DOM access, also loadable in Node for tests. */
const RFQ_PARSE = (() => {
  'use strict';
  const CORE_REF = (typeof CORE !== 'undefined') ? CORE : (typeof require !== 'undefined' ? require('./core.js') : null);
  const num = (v) => { const n = parseFloat(String(v == null ? '' : v).replace(/,/g, '')); return isFinite(n) ? n : null; };
  const clean = (s) => String(s || '').toUpperCase().replace(/\(.*?\)/g, ' ').replace(/[.:#]/g, ' ').replace(/\s+/g, ' ').trim();
  const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

  /* ---------- lines ---------- */
  function lines(items, tol) {
    tol = tol || 2.5;
    const out = [];
    items.filter((i) => i.str && i.str.trim()).sort((a, b) => b.y - a.y || a.x - b.x).forEach((it) => {
      let l = out.find((g) => Math.abs(g.y - it.y) <= tol);
      if (!l) { l = { y: it.y, items: [] }; out.push(l); }
      l.items.push(it);
    });
    out.sort((a, b) => b.y - a.y);
    out.forEach((l) => { l.items.sort((a, b) => a.x - b.x); l.text = l.items.map((i) => i.str.trim()).join(' ').replace(/\s+/g, ' ').trim(); });
    return out;
  }
  const width = (it) => (it.w && isFinite(it.w) ? it.w : String(it.str || '').length * (it.h || 7) * 0.5);
  const center = (it) => it.x + width(it) / 2;

  /* ---------- BOM header vocabulary (order matters) ---------- */
  const HEAD = [
    ['desc', /^(PART NAME|ITEM NAME|COMPONENT NAME|DESCRIPTION|DESCRIPTIONS|DESC|DESIGNATION|NAME|TITLE|COMPONENT|PARTICULARS)$/],
    ['part', /^(PART NO|PART NUMBER|PART NO\/DRG NO|PART CODE|ITEM CODE|MATERIAL CODE|CODE|CODE NO|DRG NO|DWG NO|DRAWING NO|DRAWING NUMBER|REF NO|REFERENCE|PART|ARTICLE NO|PN|P\/N)$/],
    ['item', /^(ITEM|ITEM NO|ITEM NUMBER|POS|POS NO|POSITION|S NO|SNO|SR NO|SL NO|SI NO|FIND NO|BALLOON|BALLOON NO|NO|S\/N)$/],
    ['qty', /^(QTY|QTY\/ASSY|QTY PER ASSY|QTY\/SET|QUANTITY|NOS|NO OFF|NO OF PCS|NO OF|PCS|REQD|REQ QTY|QTY REQD)$/],
    ['material', /^(MATERIAL|MATL|MAT|MAT'L|GRADE|MATERIAL GRADE|MATERIAL SPEC|SPEC|SPECIFICATION|MOC)$/],
    ['size', /^(SIZE|SIZES|DIMENSION|DIMENSIONS|STOCK SIZE|RAW SIZE|BLANK SIZE|CUT SIZE|RM SIZE)$/],
    ['thk', /^(THK|THICKNESS|THK MM|T)$/],
    ['weightTotal', /^(TOTAL WT|TOTAL WEIGHT|TOT WT|TOTAL MASS|WT TOTAL)$/],
    ['weight', /^(WEIGHT|WT|MASS|UNIT WT|UNIT WEIGHT|WT\/PC|WT PER PC|WEIGHT\/PC|UNIT MASS|WT KG|WEIGHT KG)$/],
    ['remarks', /^(REMARKS|REMARK|NOTES|NOTE|TYPE|STD|STANDARD|MAKE|SUPPLIER)$/],
  ];
  const keyOf = (t) => { const c = clean(t).replace(/\s*\/\s*/g, '/'); for (const [k, re] of HEAD) if (re.test(c)) return k; return ''; };

  function headerCols(line) {
    const its = line.items, cols = [];
    for (let i = 0; i < its.length; i++) {
      const a = its[i], b = its[i + 1], c = its[i + 2];
      const gap = (p, q) => q.x - (p.x + width(p));
      const h = a.h || 7;
      if (b && c && gap(a, b) < 2.5 * h && gap(b, c) < 2.5 * h) {
        const k3 = keyOf(a.str + ' ' + b.str + ' ' + c.str);
        if (k3 && !cols.some((x) => x.key === k3)) { cols.push({ key: k3, x0: a.x, x1: c.x + width(c), items: [a, b, c] }); i += 2; continue; }
      }
      if (b && gap(a, b) < 2.5 * h) {
        const k2 = keyOf(a.str + ' ' + b.str);
        if (k2 && !cols.some((x) => x.key === k2)) { cols.push({ key: k2, x0: a.x, x1: b.x + width(b), items: [a, b] }); i++; continue; }
      }
      const k = keyOf(a.str);
      if (k && !cols.some((x) => x.key === k)) cols.push({ key: k, x0: a.x, x1: a.x + width(a), items: [a] });
    }
    const keys = cols.map((c) => c.key);
    // "NO" alone is only an item column when it is the leftmost column
    if (cols.length && cols.some((c) => c.key === 'item' && /^NO$/.test(clean(c.items.map((i) => i.str).join(' ')))) && cols[0].key !== 'item') return null;
    const ok = keys.includes('qty') && (keys.includes('part') || keys.includes('desc')) && cols.length >= 3;
    if (!ok) return null;
    cols.sort((a, b) => a.x0 - b.x0);
    cols.forEach((c) => { c.c = (c.x0 + c.x1) / 2; });
    return cols;
  }

  function cellsOf(line, cols, span) {
    const v = {};
    line.items.forEach((it) => {
      const cx = center(it);
      if (cx < span[0] || cx > span[1]) return;
      let best = 0;
      for (let k = 1; k < cols.length; k++) if (cx >= (cols[k - 1].c + cols[k].c) / 2) best = k;
      const key = cols[best].key;
      v[key] = v[key] ? v[key] + ' ' + it.str.trim() : it.str.trim();
    });
    return v;
  }

  function parseSize(text) {
    const t = String(text || '').toUpperCase().replace(/×/g, 'X').replace(/\*/g, 'X');
    const m = t.match(/(\d+(?:\.\d+)?)\s*(?:MM)?\s*X\s*(\d+(?:\.\d+)?)(?:\s*(?:MM)?\s*X\s*(\d+(?:\.\d+)?))?/);
    if (!m) return null;
    const n = [num(m[1]), num(m[2]), m[3] != null ? num(m[3]) : null].filter((x) => x != null);
    if (n.length === 3) { const s = n.slice().sort((a, b) => a - b); return { thk: s[0], b: s[1], l: s[2] }; }
    return { l: Math.max(n[0], n[1]), b: Math.min(n[0], n[1]) };
  }
  function parseThk(text) {
    const t = String(text || '').toUpperCase();
    let m = t.match(/(\d+(?:\.\d+)?)\s*(?:MM)?\s*THK/) || t.match(/THK\.?\s*[:=]?\s*(\d+(?:\.\d+)?)/) || t.match(/\bPL(?:ATE)?\.?\s*(\d+(?:\.\d+)?)\b/) || t.match(/\bT\s*=\s*(\d+(?:\.\d+)?)/);
    return m ? num(m[1]) : null;
  }

  /* material grades seen on Indian, EU, US and Chinese drawings */
  const GRADE_RE = /\b(IS\s*2062\s*(?:GR\.?\s*)?E\s*\d{3}\s*(?:B?[AOR]|BR|BO|C)?|IS\s*\d{3,4}(?:\s*[A-Z]{0,3}\s*\d{0,3})?|E\s*250\s*(?:BR|BO|A|B|C)?|E\s*350\s*(?:BR|BO|C)?|S\s*235\s*J[R0-2]G?\d?|S\s*275\s*J[R0-2]G?\d?|S\s*355\s*(?:J[R0-2]|K2|N|NL|MC)G?\d?|S\s*420\s*MC|S\s*460\s*\w*|ASTM\s*A\s*\d{2,4}(?:\s*GR\.?\s*[A-Z0-9]+)?|SA\s*\d{3}(?:\s*GR\.?\s*\d+)?|A36|A516\s*GR\.?\s*\d+|AISI\s*\d{3}L?|SS\s*3\d{2}L?|SS\s*4\d{2}|EN\s*\d{1,2}[A-Z]?\b|EN8D?|EN19|EN24|EN\s*10025|C\s*45|C\s*20|C\s*35|CK\s*45|ST\s*37|ST\s*52|Q\s*235\s*[A-D]?|Q\s*345\s*[A-E]?|Q\s*355\s*[A-E]?|SS400|SPCC|SPHC|CRCA|HRPO|HR\s*SHEET|CR\s*SHEET|GI|GP\s*SHEET|SAILMA\s*\d*|AL\s*\d{4}(?:\s*T\d)?|6061\s*T6|6063\s*T6|5052|HARDOX\s*\d+|MS)\b/i;
  function findGrade(text) { const m = String(text || '').match(GRADE_RE); return m ? m[0].replace(/\s+/g, ' ').toUpperCase().trim() : ''; }

  /* ---------- BOM tables ---------- */
  function extractTables(pages) {
    const rows = [], headers = [];
    pages.forEach((items, pageNo) => {
      const ls = lines(items);
      ls.forEach((l, hIdx) => {
        const cols = headerCols(l);
        if (!cols) return;
        const hdrItems = new Set(cols.flatMap((c) => c.items));
        const left = Math.min(...cols.map((c) => c.x0)) - 25;
        const right = Math.max(...cols.map((c) => c.x1)) + Math.max(60, (cols[cols.length - 1].x1 - cols[cols.length - 1].x0) * 2);
        const span = [left, right];
        const isTotal = cols.some((c) => c.key === 'weightTotal') && !cols.some((c) => c.key === 'weight');
        headers.push({ page: pageNo + 1, y: l.y, keys: cols.map((c) => c.key), items: hdrItems });
        const walk = (dir) => {
          const found = []; let misses = 0, pending = [];
          for (let i = hIdx + dir; i >= 0 && i < ls.length; i += dir) {
            const line = ls[i];
            if (headerCols(line)) break;
            const v = cellsOf(line, cols, span);
            if (!Object.keys(v).length) { if (++misses > 2) break; continue; }
            const q = v.qty && String(v.qty).match(/\d+(?:\.\d+)?/);
            const looksRow = q && (v.part || v.desc) && !/^(QTY|QUANTITY|ITEM|PART|DESC)/i.test(line.text);
            if (looksRow) {
              misses = 0;
              const r = { sno: num((v.item || '').match(/\d+/) && (v.item || '').match(/\d+/)[0]), partNo: (v.part || '').trim(), desc: (v.desc || '').trim(), qty: num(q[0]), material: (v.material || '').trim(), size: (v.size || '').trim(), thk: num(v.thk), remarks: (v.remarks || '').trim(), page: pageNo + 1, extraction: 'generic-table' };
              const w = num((v.weight || v.weightTotal || '').match(/\d+(?:\.\d+)?/) && (v.weight || v.weightTotal).match(/\d+(?:\.\d+)?/)[0]);
              r.bomWt = w == null ? null : (isTotal && r.qty ? w / r.qty : w);
              if (pending.length) { r.desc = [r.desc].concat(pending).join(' ').trim(); pending = []; }
              found.push(r);
            } else if (!q && (v.desc || v.material || v.size) && !v.part && found.length + 1) {
              const extra = [v.desc, v.material, v.size].filter(Boolean).join(' ');
              if (dir > 0 && found.length) found[found.length - 1].desc += ' ' + extra; else pending.push(extra);
            } else if (++misses > 2) break;
          }
          return found;
        };
        const down = walk(1), up = walk(-1);
        const picked = up.length > down.length ? up : down;
        if (picked.every((r) => r.sno != null)) picked.sort((a, b) => a.sno - b.sno);
        picked.forEach((r) => rows.push(r));
      });
    });
    // de-duplicate across repeated tables
    const seen = new Set();
    const unique = rows.filter((r) => { const k = norm(r.partNo) + '|' + norm(r.desc) + '|' + r.sno; if (seen.has(k)) return false; seen.add(k); return true; });
    unique.forEach((r, i) => { if (r.sno == null) r.sno = i + 1; });
    return { rows: unique, headers };
  }

  /* ---------- title block ---------- */
  const LABELS = {
    drgNo: /^(DRG|DWG|DRAWING|DOC|DOCUMENT|DRAWING NUMBER|DRG NUMBER|DWG NUMBER|PART NO|PART NUMBER)( NO| NUMBER)?$/,
    title: /^(TITLE|PART NAME|DRAWING TITLE|DESCRIPTION|COMPONENT NAME|NAME OF PART|ITEM NAME)$/,
    material: /^(MATERIAL|MATL|MATERIAL GRADE|MATERIAL SPEC|MOC|GRADE)$/,
    rev: /^(REV|REVISION|REV NO|REVISION NO|ISSUE)$/,
    weight: /^(WEIGHT|WT|MASS|NET WT|NET WEIGHT|UNIT WT|WEIGHT KG|MASS KG|WT KG)$/,
    thk: /^(THK|THICKNESS|PLATE THK|SHEET THK)$/,
    size: /^(SIZE|BLANK SIZE|CUT SIZE|STOCK SIZE|RAW SIZE|RM SIZE|DEVELOPED SIZE|FLAT SIZE)$/,
    customer: /^(CUSTOMER|CLIENT|CUSTOMER NAME|CLIENT NAME|FOR|OWNER)$/,
    qty: /^(QTY|QUANTITY|QTY\/ASSY|NO OFF)$/,
  };
  function titleBlock(items, skip) {
    const out = {};
    const pool = items.filter((i) => i.str && i.str.trim() && !(skip && skip.has(i)));
    // Other title-block captions must never be taken as the value of a label (for example SHEET / DATE / SCALE
    // sitting next to DRAWING NUMBER or MATERIAL, which produced drawing number "SHEET" and grade "DATE").
    const FILLER = /^(SHEET|DATE|SCALE|DRAWN|CHECKED|APPROVED|SIZE|NUMBER|NO|NAME|TYPE|PURPOSE|MODULE|TOLERANCE|FINISH|PROJECT|OF|BY|ZONE|NTS)$/;
    const isLabel = (s) => { const c = clean(s); return FILLER.test(c) || Object.values(LABELS).some((re) => re.test(c)); };
    const take = (key) => {
      const re = LABELS[key];
      const cands = [];
      pool.forEach((it) => {
        const raw = it.str.trim();
        const inline = raw.match(/^([A-Za-z .\/'#]+?)\s*[:=]\s*(.+)$/);
        if (inline && re.test(clean(inline[1]))) { cands.push({ it, value: inline[2].trim(), d: 0 }); return; }
        if (!re.test(clean(raw))) return;
        const h = it.h || 7;
        const right = pool.filter((o) => o !== it && Math.abs(o.y - it.y) <= 2.5 && o.x > it.x + width(it) - 1 && o.x - (it.x + width(it)) < 220 && !isLabel(o.str)).sort((a, b) => a.x - b.x)[0];
        const below = pool.filter((o) => o !== it && it.y - o.y > 1 && it.y - o.y < 6 * h && Math.abs(o.x - it.x) < 90 && !isLabel(o.str)).sort((a, b) => (it.y - a.y) - (it.y - b.y) || Math.abs(a.x - it.x) - Math.abs(b.x - it.x))[0];
        const pick = right || below;
        if (pick) {
          // gather the rest of the value on the same line (multi-word titles)
          const same = pool.filter((o) => Math.abs(o.y - pick.y) <= 2.5 && o.x >= pick.x && o.x - pick.x < 260 && !isLabel(o.str)).sort((a, b) => a.x - b.x);
          let val = '', lastEnd = null;
          for (const o of same) { if (lastEnd != null && o.x - lastEnd > 3 * (o.h || 7)) break; val += (val ? ' ' : '') + o.str.trim(); lastEnd = o.x + width(o); }
          cands.push({ it, value: val || pick.str.trim(), d: right ? 1 : 2, y: it.y });
        }
      });
      if (!cands.length) return '';
      // title blocks sit low on the sheet: prefer inline, then the lowest label
      cands.sort((a, b) => a.d - b.d || (a.y || 0) - (b.y || 0));
      return cands[0].value;
    };
    Object.keys(LABELS).forEach((k) => { const v = take(k); if (v) out[k] = v; });
    return out;
  }

  /* ---------- whole drawing ---------- */
  function parse(pages, fileName) {
    const allText = pages.map((p) => lines(p).map((l) => l.text).join('\n')).join('\n');
    let core = null;
    try { core = CORE_REF ? CORE_REF.parseDrawing(pages.map((p) => p.map((i) => ({ str: i.str, x: i.x, y: i.y, v: i.v })))) : null; } catch (e) { core = null; }
    const generic = extractTables(pages);
    const skip = new Set(); generic.headers.forEach((h) => h.items.forEach((i) => skip.add(i)));
    const tbAll = titleBlock(pages[0] || [], skip);
    const coreRows = core && core.rows ? core.rows : [];
    const useCore = coreRows.length && coreRows.length >= generic.rows.length;
    let rows;
    if (useCore) rows = coreRows.map((r) => Object.assign({}, r, { extraction: 'core-format', page: r.page || 1 }));
    else rows = generic.rows.map(toLine);
    // The existing-format reader has no MATERIAL column, so a BOM grade was lost. Take it from the generic table
    // (matched by part number) when that table has one.
    if (useCore) rows.forEach((r) => { if (r.grade) return; const g = generic.rows.find((x) => x.partNo && norm(x.partNo) === norm(r.partNo) && x.material); const f = g && findGrade(g.material); if (f) r.grade = f; });
    // drawing number
    let drgNo = (tbAll.drgNo || '').split(/\s{2,}/)[0];
    if (!/\d/.test(drgNo) || drgNo.length < 4) drgNo = ''; // a drawing number has digits; SHEET / SKD / DATE are neighbouring captions
    if (!drgNo && core && core.meta.drgNo) drgNo = core.meta.drgNo;
    if (!drgNo && fileName) drgNo = String(fileName).replace(/\.pdf$/i, '');
    const weight = num(String(tbAll.weight || '').match(/\d+(?:\.\d+)?/) && String(tbAll.weight).match(/\d+(?:\.\d+)?/)[0]);
    const kg = allText.match(/(\d+(?:\.\d+)?)\s*KGS?\b/i);
    const meta = {
      drgNo, title: tbAll.title || (core && core.meta.partName !== core.meta.drgNo ? core.meta.partName : '') || '',
      rev: tbAll.rev || (core && core.meta.drgNo && core.meta.rev) || '',
      material: findGrade(tbAll.material) || (/[A-Za-z]/.test(tbAll.material || '') && /\d/.test(tbAll.material || '') && String(tbAll.material).length >= 3 ? tbAll.material : '') || (core && core.meta.material) || findGrade(allText.replace(/\n/g, ' ').slice(-2000)) || '',
      customer: tbAll.customer || (core && core.meta.company) || '',
      weight: weight != null ? weight : (core && core.meta.drgWt) || (kg ? num(kg[1]) : null),
      thk: num(tbAll.thk) != null ? num(tbAll.thk) : null,
      size: tbAll.size || '',
    };
    return { meta, rows, text: allText, pageCount: pages.length, tables: generic.headers.length || (coreRows.length ? 1 : 0), format: useCore ? 'existing format' : (generic.rows.length ? 'generic BOM table' : 'no BOM') };
  }

  function toLine(r) {
    const base = CORE_REF ? CORE_REF.buildRow({ sno: r.sno, partNo: r.partNo, desc: [r.desc, r.size].filter(Boolean).join(' '), qty: r.qty, wt: r.bomWt }) : { type: 'OTHER', thk: 0, l: 0, b: 0, tubeLg: 0 };
    const out = Object.assign({}, base, { desc: r.desc, page: r.page, extraction: r.extraction, grade: findGrade(r.material) || r.material || findGrade(r.desc), size: r.size, remarks: r.remarks, bomWt: r.bomWt });
    const text = [r.size, r.desc].join(' ');
    // "LUG 16 THK X 120 X 150", "GUSSET 10THK 100X100": thickness + size means a plate part even without the word PLATE
    if (out.type === 'OTHER' && parseThk(text) && parseSize(text)) out.type = 'PLATE';
    applyDims(out, text, r.thk);
    return out;
  }
  function applyDims(row, text, thk) {
    if (thk != null && !row.thk) row.thk = thk;
    if (row.type === 'PLATE' && (!row.l || !row.b)) {
      const s = parseSize(text);
      if (s) { row.l = row.l || s.l; row.b = row.b || s.b; if (s.thk != null && !row.thk) row.thk = s.thk; }
      if (!row.thk) { const t = parseThk(text); if (t) row.thk = t; }
    }
    return row;
  }

  /* A single-part (child) drawing: everything needed to update one BOM line */
  function detail(pages, fileName, pageIndex) {
    const subset = pageIndex == null ? pages : [pages[pageIndex]];
    const p = parse(subset, fileName);
    const text = p.text.replace(/\n/g, ' ');
    const m = p.meta;
    const descText = [m.title, m.size, text.match(/[^.]{0,40}\d+\s*(?:MM)?\s*THK[^.]{0,40}/i) && text.match(/[^.]{0,40}\d+\s*(?:MM)?\s*THK[^.]{0,40}/i)[0]].filter(Boolean).join(' ');
    const typed = CORE_REF ? CORE_REF.buildRow({ partNo: m.drgNo, desc: [m.title, m.size].filter(Boolean).join(' ') || descText, qty: 1, wt: m.weight }) : { type: 'OTHER' };
    const sizeDims = parseSize(m.size);
    const isAssy = p.rows.length > 0;
    const thk = m.thk != null ? m.thk : (isAssy ? null : (typed.thk || (sizeDims && sizeDims.thk) || parseThk(descText) || null));
    const d = { drgNo: m.drgNo, title: m.title, rev: m.rev, material: /AS PER BOM|REFER BOM|SEE BOM/i.test(m.material) ? '' : m.material, assembly: isAssy, weight: m.weight, thk, l: isAssy ? null : (typed.l || (sizeDims && sizeDims.l) || null), b: isAssy ? null : (typed.b || (sizeDims && sizeDims.b) || null), type: isAssy ? 'ASSY' : typed.type, size: m.size, customer: m.customer, children: p.rows, format: p.format };
    if (d.type === 'OTHER' && thk && (d.l || /PLATE|PLT|SHEET|BRACKET|GUSSET|STIFFENER|FLANGE|BASE/i.test(m.title || ''))) d.type = 'PLATE';
    return d;
  }

  /* Which BOM line does a child drawing belong to? returns {index, score, why} or null */
  function matchLine(lines_, info) {
    const keys = { drg: norm(info.drgNo), file: norm(String(info.fileName || '').replace(/\.pdf$/i, '')), title: norm(info.title) };
    let best = null;
    lines_.forEach((ln, i) => {
      const p = norm(ln.partNo), d = norm(ln.desc);
      let s = 0, why = '';
      if (p && keys.drg && p === keys.drg) { s = 100; why = 'drawing no = part no'; }
      else if (p && keys.file && p === keys.file) { s = 95; why = 'file name = part no'; }
      else if (p && p.length >= 4 && keys.file && keys.file.indexOf(p) >= 0) { s = 80 + Math.min(10, p.length / 3); why = 'file name contains part no'; }
      else if (p && p.length >= 4 && keys.drg && (keys.drg.indexOf(p) >= 0 || p.indexOf(keys.drg) >= 0) && Math.min(p.length, keys.drg.length) >= 5) { s = 70 + Math.min(10, p.length / 3); why = 'drawing no contains part no'; }
      else if (d && keys.title && d === keys.title) { s = 60; why = 'title = description'; }
      if (s && (!best || s > best.score)) best = { index: i, score: s, why };
      else if (s && best && s === best.score) best.tie = true;
    });
    return best && !best.tie ? best : (best && best.tie ? Object.assign(best, { ambiguous: true }) : null);
  }

  return { lines, parse, detail, matchLine, extractTables, titleBlock, parseSize, parseThk, findGrade, norm, toLine };
})();
if (typeof module !== 'undefined') module.exports = RFQ_PARSE;
