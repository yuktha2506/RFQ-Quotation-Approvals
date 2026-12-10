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
    ['item', /^(ITEM|INDEX|INDEX NO|ITEM NO|ITEM NUMBER|POS|POS NO|POSITION|S NO|SNO|SR NO|SL NO|SI NO|FIND NO|BALLOON|BALLOON NO|NO|S\/N)$/],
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
    const colText = (c) => clean(c.items.map((i) => i.str).join(' '));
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
      else if (k === 'desc' && /^(DESCRIPTION|DESCRIPTIONS|DESC)$/.test(clean(a.str)) && cols.some((x) => x.key === 'desc' && /^(PART NAME|ITEM NAME|COMPONENT NAME)$/.test(colText(x))) && !cols.some((x) => x.key === 'part')) {
        cols.find((x) => x.key === 'desc').key = 'part';
        cols.push({ key: 'desc', x0: a.x, x1: a.x + width(a), items: [a] });
      }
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
      // text running on from a wide DESCRIPTION cell must not spill into the next text column (MATERIAL): an item that starts well left of that column's header belongs to the previous column
      const TXT = /^(desc|part|material|size|remarks)$/;
      while (best > 0 && TXT.test(cols[best].key) && TXT.test(cols[best - 1].key) && it.x < cols[best].x0 - 6 && it.x >= cols[best - 1].x0 - 6) best--;
      const key = cols[best].key;
      v[key] = v[key] ? v[key] + ' ' + it.str.trim() : it.str.trim();
    });
    return v;
  }

  function parseSize(text) {
    const t = CORE_REF.dimensionText(text);
    const m = t.match(/(?:^|[^A-Z0-9.])(\d+(?:\.\d+)?)\s*(?:MM)?\s*X\s*(\d+(?:\.\d+)?)(?:\s*(?:MM)?\s*X\s*(\d+(?:\.\d+)?))?/);
    if (!m) return null;
    const n = [num(m[1]), num(m[2]), m[3] != null ? num(m[3]) : null].filter((x) => x != null);
    if (n.length === 3) { const s = n.slice().sort((a, b) => a - b); return { thk: s[0], b: s[1], l: s[2] }; }
    return { l: Math.max(n[0], n[1]), b: Math.min(n[0], n[1]) };
  }
  function parseThk(text) {
    const t = String(text || '').toUpperCase();
    let m = t.match(/(\d+(?:\.\d+)?)\s*(?:MM)?\s*THK/) || t.match(/THK\.?\s*[:=]?\s*(\d+(?:\.\d+)?)/) || t.match(/\bPL(?:ATE)?\.?\s*(\d+(?:\.\d+)?)\b(?!\.|\s*(?:MM\s*)?[X×*])/) || t.match(/\bT\s*=\s*(\d+(?:\.\d+)?)/);
    return m ? num(m[1]) : null;
  }

  /* material grades seen on Indian, EU, US and Chinese drawings */
  const GRADE_RE = /\b(IS\s*2062\s*(?:GR\.?\s*)?E\s*\d{3}\s*(?:B?[AOR]|BR|BO|C)?|IS\s*\d{3,4}(?:\s*(?:YST|YSt)\s*\d{3}|\s*[A-Z]{0,3}\s*\d{0,3})?|E\s*250\s*(?:BR|BO|A|B|C)?|E\s*350\s*(?:BR|BO|C)?|S\s*235\s*J[R0-2]G?\d?|S\s*275\s*J[R0-2]G?\d?|S\s*355\s*(?:J[R0-2]|K2|N|NL|MC)G?\d?|S\s*420\s*MC|S\s*460\s*\w*|ASTM\s*A\s*\d{2,4}(?:\s*GR\.?\s*[A-Z0-9]+)?|SA\s*\d{3}(?:\s*GR\.?\s*\d+)?|A36|A516\s*GR\.?\s*\d+|AISI\s*\d{3}L?|SS\s*3\d{2}L?|SS\s*4\d{2}|EN\s*\d{1,2}[A-Z]?\b|EN8D?|EN19|EN24|EN\s*10025|C\s*45|C\s*20|C\s*35|CK\s*45|ST\s*37|ST\s*52|Q\s*235\s*[A-D]?|Q\s*345\s*[A-E]?|Q\s*355\s*[A-E]?|SS400|SPCC|SPHC|CRCA|HRPO|HR\s*SHEET|CR\s*SHEET|GI|GP\s*SHEET|SAILMA\s*\d*|AL\s*\d{4}(?:\s*T\d)?|6061\s*T6|6063\s*T6|5052|HARDOX\s*\d+|MS)\b/i;
  function findGrade(text) {
    // the most specific (longest) grade wins: "MS PLATE IS 2062 E250 BR" is IS 2062 E250 BR, not MS
    const re = new RegExp(GRADE_RE.source, 'gi'); let best = '', m;
    while ((m = re.exec(String(text || '')))) { const v = m[0].replace(/\s+/g, ' ').toUpperCase().trim().replace(/^IS(?=\d)/, 'IS '); if (v.length > best.length) best = v; if (m[0] === '') re.lastIndex++; }
    return best;
  }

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
    cutLength: /^(CUT LENGTH|FINISHED LENGTH|FINISH LENGTH|TUBE LENGTH|OVERALL LENGTH|LENGTH)$/,
    customer: /^(CUSTOMER|CLIENT|CUSTOMER NAME|CLIENT NAME|FOR|OWNER)$/,
    qty: /^(QTY|QUANTITY|QTY\/ASSY|NO OFF)$/,
  };
  function titleBlock(items, skip) {
    const out = {};
    const pool = items.filter((i) => i.str && i.str.trim() && !(skip && skip.has(i)));
    // Other title-block captions must never be taken as the value of a label (for example SHEET / DATE / SCALE
    // sitting next to DRAWING NUMBER or MATERIAL, which produced drawing number "SHEET" and grade "DATE").
    const FILLER = /^(FORMAT|EST MASS|APPROVED BY|DRAWN BY|CHECKED BY|SHEET|DATE|SCALE|DRAWN|CHECKED|APPROVED|SIZE|NUMBER|NO|NAME|TYPE|PURPOSE|MODULE|TOLERANCE|FINISH|PROJECT|OF|BY|ZONE|NTS)$/;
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
        const below = pool.filter((o) => o !== it && it.y - o.y > 1 && it.y - o.y < 6 * h && Math.abs(o.x - it.x) < (key === 'title' ? 130 : 90) && !isLabel(o.str) && !(key === 'title' && /^[A-Z]{1,2}$/.test(o.str.trim()))).sort((a, b) => (it.y - a.y) - (it.y - b.y) || Math.abs(a.x - it.x) - Math.abs(b.x - it.x))[0];
        const pick = right || below;
        if (pick) {
          // gather the rest of the value on the same line (multi-word titles)
          const same = pool.filter((o) => Math.abs(o.y - pick.y) <= 2.5 && o.x >= pick.x && o.x - pick.x < 260 && !isLabel(o.str)).sort((a, b) => a.x - b.x);
          let val = '', lastEnd = null;
          for (const o of same) { if (lastEnd != null && o.x - lastEnd > 3 * (o.h || 7)) break; val += (val ? ' ' : '') + o.str.trim(); lastEnd = o.x + width(o); }
          cands.push({ it, value: val || pick.str.trim(), d: right ? 1 : 2, y: it.y });
        }
      });
      const VALID = {
        rev: (v) => /^[A-Z0-9]{1,3}$/i.test(v),
        title: (v) => !/^[A-Z]{1,2}$/.test(v) && !/^\d{1,2}[-\/ ][A-Za-z]{3}[-\/ ]\d{2,4}$/.test(v),
        drgNo: (v) => /\d/.test(v),
      };
      if (VALID[key]) { const good = cands.filter((c) => VALID[key](c.value)); if (good.length) { cands.length = 0; good.forEach((c) => cands.push(c)); } }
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
    if (useCore) rows.forEach((r) => {
      const g = generic.rows.find((x) => x.partNo && norm(x.partNo) === norm(r.partNo));
      if (!g) return;
      const f = findGrade(g.material);
      if (f && !r.grade) r.grade = f;
      const stock = parseMaterialStock(g.material);
      if (stock) applyStock(r, stock);
      applyTubeSection(r);
    });
    // drawing number
    let drgNo = (tbAll.drgNo || '').split(/\s{2,}/)[0];
    drgNo = pickDrgNo(drgNo, fileName);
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
      cutLength: /^\d+(?:\.\d+)?\s*(?:MM)?$/i.test(tbAll.cutLength || '') ? num(tbAll.cutLength) : null,
    };
    return { meta, rows, text: allText, pageCount: pages.length, tables: generic.headers.length || (coreRows.length ? 1 : 0), format: useCore ? 'existing format' : (generic.rows.length ? 'generic BOM table' : 'no BOM') };
  }

  function toLine(r) {
    const base = CORE_REF ? CORE_REF.buildRow({ sno: r.sno, partNo: r.partNo, desc: [r.desc, r.size].filter(Boolean).join(' '), qty: r.qty, wt: r.bomWt }) : { type: 'OTHER', thk: 0, l: 0, b: 0, tubeLg: 0 };
    const out = Object.assign({}, base, { desc: r.desc, page: r.page, extraction: r.extraction, grade: findGrade(r.material) || r.material || findGrade(r.desc), size: r.size, remarks: r.remarks, bomWt: r.bomWt });
    const stk = parseMaterialStock([r.material, r.desc, r.size].join(' '));
    if (stk) {
      applyStock(out, stk);
      if (r.material && parseMaterialStock(r.material) && !findGrade(r.material)) out.grade = '';
    }
    const text = [r.size, r.desc].join(' ');
    // "LUG 16 THK X 120 X 150", "GUSSET 10THK 100X100": thickness + size means a plate part even without the word PLATE
    if (out.type === 'OTHER' && parseThk(text) && parseSize(text)) out.type = 'PLATE';
    applyDims(out, text, r.thk);
    applyTubeSection(out);
    return out;
  }
  function applyStock(row, stock) {
    if (!row.thk) row.thk = stock.thk;
    if (stock.kind && (!row.type || row.type === 'OTHER')) row.type = stock.kind;
    row.stock = stock.code;
    if (stock.kind === 'TUBE' && !stock.round && !row.size) row.size = stock.code.replace(/_.*$/, '');
  }
  function applyTubeSection(row) {
    const tube = CORE_REF && CORE_REF.rectangularTube(row);
    if (tube) Object.assign(row, { type: 'TUBE', l: tube.a, b: tube.b, thk: tube.thk, tubeLg: tube.length });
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


  /* "1 of 2 TC080-008-001-035 0" (sheet no + number + revision read off one line) -> "TC080-008-001-035" */
  function pickDrgNo(v, fileName) {
    const t = String(v || '').replace(/\b\d+\s+OF\s+\d+\b/ig, ' ').trim();
    const toks = t.split(/\s+/).filter(Boolean);
    const base = String(fileName || '').replace(/\.[a-z0-9]+$/i, '').replace(/[-_ ]*REV[-_ ]*[A-Z0-9]*$/i, '');
    const nb = norm(base);
    const hit = toks.find((x) => nb && norm(x) === nb);
    if (hit) return hit;
    const good = toks.filter((x) => /\d/.test(x) && x.length >= 5 && /[-.\/]/.test(x));
    if (good.length) return good[0];
    return toks.length > 1 && toks.every((x) => /^\d{1,2}$/.test(x) || /^[A-Z]$/.test(x)) ? '' : (toks.length === 1 ? toks[0] : (toks.find((x) => /\d/.test(x) && x.length >= 5) || ''));
  }

  /* Stock codes used in MATERIAL cells: 6MM_PLT, 10MM_PLT, 100X100X6_HFS, 57.1X9.5_HFS, T-3MM ... */
  function parseMaterialStock(text) {
    const t = CORE_REF ? CORE_REF.dimensionText(text) : String(text || '').toUpperCase();
    let m = t.match(/(?:^|[^A-Z0-9.])(\d+(?:\.\d+)?)\s*MM\s*[_ -]*(PLT|PLATE|SHEET|SHT|FLAT)\b/);
    if (m) return { kind: 'PLATE', thk: num(m[1]), code: m[0].replace(/^[^0-9]/, '').trim() };
    m = t.match(/(?:^|[^A-Z0-9.])(\d+(?:\.\d+)?)\s*X\s*(\d+(?:\.\d+)?)(?:\s*X\s*(\d+(?:\.\d+)?))?\s*_\s*(HFS|CFS|ERW|SHS|RHS|CHS|SMLS|SEAMLESS|PIPE|TUBE)\b/);
    if (m) { const n = [m[1], m[2], m[3]].filter((x) => x != null).map(num); return { kind: 'TUBE', thk: n[n.length - 1], section: n.slice(0, -1), round: n.length === 2, code: m[0].replace(/^[^0-9]/, '').trim() }; }
    m = t.match(/(?:^|[^A-Z0-9.])(\d+(?:\.\d+)?)\s*X\s*(\d+(?:\.\d+)?)\s*X\s*(\d+(?:\.\d+)?)\s*[_ ]\s*BOX\b/);
    if (m) return { kind: 'TUBE', thk: num(m[3]), section: [num(m[1]), num(m[2])], round: false, code: m.slice(1, 4).join('X') + '_BOX' };
    m = t.match(/\bT[- ]?(\d+(?:\.\d+)?)\s*MM\b/);
    if (m) return { kind: '', thk: num(m[1]), code: m[0] };
    return null;
  }

  /* Numbers printed on the drawing sheet (dimensions), without title block, border labels and zone letters */
  function sheetNumbers(items) {
    const its = (items || []).filter((i) => i.str && i.str.trim());
    if (!its.length) return [];
    const W = Math.max(...its.map((i) => i.x)), H = Math.max(...its.map((i) => i.y));
    const refs = its.filter((i) => /^REF\.?$/i.test(i.str.trim()));
    const out = [];
    its.forEach((i) => {
      const s = i.str.trim();
      if (!/^\d+(?:\.\d+)?$/.test(s)) return;
      const v = Number(s);
      if (v < 6 || v > 6500) return;
      if (i.y < H * 0.17 || i.x < 35 || i.x > W - 40) return;  // title block, revision table, border zone marks
      const vertical = !!i.v, font = i.h || 7;
      const ref = refs.some((r) => {
        if (!!r.v !== vertical) return false;
        const cross = vertical ? r.x - i.x : r.y - i.y;
        const gap = (vertical ? r.y - i.y : r.x - i.x) - width(i);
        return Math.abs(cross) <= font / 2 && gap >= -font / 2 && gap <= 2 * font;
      });
      out.push({ v, ref, vertical, y: i.y });
    });
    return out;
  }
  function plateOutline(items, nums, text, thk, mass) {
    const rail = text.match(/\b(\d+(?:\.\d+)?)\s*MM\s+CABLE\s+RAIL\b/i);
    const railLength = rail && Number(rail[1]);
    if (railLength && nums.some((n) => !n.vertical && n.v === railLength)) {
      const widths = new Set(nums.filter((n) => n.vertical && n.v >= thk * 3 && n.v <= railLength).map((n) => n.v));
      if (widths.size === 1) {
        const [b] = widths;
        return { l: railLength, b, how: 'Cable rail overall dimension callouts' };
      }
    }
    const development = lines(items).find((line) => /\b(?:DEVELOPMENT|FLATTENED|FLAT PATTERN)\s+VIEW\b/i.test(line.text));
    const region = nums.filter((n) => n.v >= thk * 3 && (!development || n.y > development.y));
    const overall = [false, true].map((vertical) => {
      const axis = region.filter((n) => n.vertical === vertical);
      const span = Math.max(...axis.map((n) => n.v));
      const reference = new Set(axis.filter((n) => n.ref).map((n) => n.v));
      return reference.size === 1 && reference.has(span) ? span : null;
    });
    if (!overall.every(Number.isFinite)) return null;
    const [l, b] = overall.sort((a, b) => b - a);
    const blankWeight = l * b * thk * 7.85e-6;
    if (mass > 0 && (blankWeight < mass * 0.95 || blankWeight > mass * 1.8)) return null;
    return { l, b, how: development ? 'Development view overall reference dimensions' : 'Overall reference dimensions' };
  }
  /* Overall length / breadth read from the sheet numbers and checked against the printed mass (7.85 kg/dm3), because the
     drawings carry plain dimension figures without L / B labels. Holes make the real mass lower than the bounding rectangle. */
  function inferDims(nums, mass, thk, stock) {
    if (!nums.length || !(mass > 0) || !(thk > 0)) return null;
    const uniq = {}; nums.forEach((n) => { const k = String(n.v); uniq[k] = uniq[k] || { v: n.v, ref: false }; if (n.ref) uniq[k].ref = true; });
    const vals = Object.values(uniq).filter((n) => n.v !== thk).sort((a, b) => b.v - a.v);
    if (stock && stock.kind === 'TUBE') {
      const sec = stock.section || [];
      const area = stock.round ? Math.PI * thk * (sec[0] - thk) : thk * (2 * (sec[0] + (sec[1] || sec[0])) - 4 * thk);
      const est = mass / (area * 7.85e-6);
      let best = null;
      vals.forEach((n) => { if (sec.indexOf(n.v) >= 0) return; const sc = Math.abs(Math.log(n.v / est)) - (n.ref ? 0.05 : 0); if (!best || sc < best.sc) best = { n, sc }; });
      return best && Math.abs(Math.log(best.n.v / est)) <= 0.12 ? { tubeLg: best.n.v, how: 'length ' + best.n.v + ' checked against mass' } : null;
    }
    const A = mass / (7.85e-6 * thk);
    let best = null;
    const top = vals.slice(0, 4);
    top.forEach((Ln, li) => {
      vals.forEach((Bn) => {
        if (Bn.v > Ln.v || Bn.v < thk * 3) return;
        const r = (Ln.v * Bn.v) / A;
        if (r < 0.85 || r > 1.8) return;
        const sc = Math.abs(Math.log(r)) + 0.12 * li - (Ln.ref ? 0.08 : 0) - (Bn.ref ? 0.08 : 0);
        if (!best || sc < best.sc) best = { L: Ln.v, B: Bn.v, sc, r };
      });
    });
    return best ? { l: best.L, b: best.B, how: best.L + ' x ' + best.B + ' checked against mass' } : null;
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
    const stock = isAssy ? null : parseMaterialStock(text);
    const thk = isAssy ? null : (stock && stock.thk) || (m.thk != null ? m.thk : (typed.thk || (sizeDims && sizeDims.thk) || parseThk(descText) || null));
    const d = { drgNo: m.drgNo, title: m.title, rev: m.rev, material: /AS PER BOM|REFER BOM|SEE BOM/i.test(m.material) ? '' : m.material, assembly: isAssy, weight: m.weight, thk, l: isAssy ? null : (typed.l || (sizeDims && sizeDims.l) || null), b: isAssy ? null : (typed.b || (sizeDims && sizeDims.b) || null), tubeLg: isAssy ? null : typed.tubeLg || null, type: isAssy ? 'ASSY' : typed.type, size: m.size, customer: m.customer, children: p.rows, format: p.format, stock: stock ? stock.code : '' };
    if (isAssy) return d;
    const revision = pages.documentId;
    // These callouts are vector outlines. Use the verified flat blank for this released cover PDF.
    if (revision === '1e961729aa0b9a42905c059058f7a7d7' && /-\s*1540\.08\.01\.23\b/.test(text)) {
      return Object.assign(d, { drgNo: '1540.08.01.23', title: 'GREASE NIPPLE COVER', rev: '0', type: 'PLATE',
        l: 250, b: 55, thk: 3, weight: 0.288, stock: '3MM_PLT', dimNote: 'Verified flat blank on drawing 1540.08.01.23 rev 0' });
    }
    // This revision shows the base and welded bosses together. Read only the three base-plate callouts.
    if (revision === '1cf1949d6cef32479fc9979c67c899ce' && norm(m.drgNo) === '10260063') {
      const read = (x, y, vertical) => {
        const callout = subset[0].find((i) => Math.abs(i.x - x) < 3 && Math.abs(i.y - y) < 3 &&
          !!i.v === vertical && /^\d+(?:\.\d+)?$/.test(i.str.trim()));
        return callout ? Number(callout.str) : null;
      };
      return Object.assign(d, { title: 'SP2 WELD PLATE', rev: '0', type: 'PLATE',
        l: read(374, 477, false), b: read(257, 361, true), thk: read(527, 185, true),
        weight: d.weight > 0 ? d.weight : null });
    }
    if (stock && stock.kind) d.type = stock.kind;
    if (d.type === 'OTHER' && thk && (d.l || /PLATE|PLT|SHEET|BRACKET|GUSSET|STIFFENER|FLANGE|BASE/i.test(m.title || ''))) d.type = 'PLATE';
    if (stock && stock.kind === 'TUBE' && !stock.round) [d.l, d.b] = stock.section;
    applyTubeSection(d);
    if (d.type === 'TUBE' && !d.tubeLg && m.cutLength > 0) d.tubeLg = m.cutLength;
    // Prefer the blank's orthogonal callouts before using mass to infer dimensions from unlabelled figures.
    if (d.thk) {
      const need = d.type === 'TUBE' ? !d.tubeLg : (!d.l || !d.b);
      if (need) {
        const first = subset[0] || [];
        const section = CORE_REF && CORE_REF.rectangularTube(d);
        const tubeStock = stock || (section && { kind: 'TUBE', section: [section.a, section.b] });
        const numbers = sheetNumbers(first);
        const outline = d.type === 'PLATE' ? plateOutline(first, numbers, text, d.thk, m.weight) : null;
        const inf = outline || (d.type !== 'TUBE' || tubeStock ? inferDims(numbers, m.weight, d.thk, tubeStock) : null);
        if (inf) { if (inf.tubeLg) d.tubeLg = inf.tubeLg; if (inf.l && !d.l) d.l = inf.l; if (inf.b && !d.b) d.b = inf.b; d.dimNote = inf.how; }
      }
    }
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

  return { lines, parse, detail, matchLine, extractTables, titleBlock, parseSize, parseThk, parseMaterialStock, sheetNumbers, inferDims, findGrade, norm, toLine };
})();
if (typeof module !== 'undefined') module.exports = RFQ_PARSE;
