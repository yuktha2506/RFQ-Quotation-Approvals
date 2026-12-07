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
    ['material', /^(MATERIAL|MATERIALS|MATL|MAT|MAT'L|MATL?\.? ?(?:SPEC|GRADE)|GRADE|GRADES|MATERIAL GRADE|MATERIAL SPEC|MATERIAL SPECIFICATION|MATERIAL SPECIFICATIONS|MATERIAL (?:AND|&)? ?GRADE|MATERIAL\/GRADE|GRADE\/MATERIAL|MATERIAL\/SPEC|MATERIAL\/SPECIFICATION|MATERIAL STD|MATERIAL STANDARD|RAW MATERIAL|RM|RM GRADE|RM SPEC|RM MATERIAL|STEEL GRADE|MATERIAL TYPE|SPEC|SPECIFICATION|MOC|MATERIAL OF CONSTRUCTION)$/],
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

  /* Material grades seen on Indian, EU, US, Japanese and Chinese drawings.
     findGrade() looks at EVERY match in the text and returns the most specific one. A single leftmost-match regex
     returned "MS" for "MS PLATE IS 2062 E250 BR" and cut "IS 2062 GR B" / "IS:2062 E250" / "ASTM A240 TYPE 304" short. */
  const G_STRONG = [
    /\bIS\s*[:\-]?\s*2062(?:\s*:\s*\d{4})?(?:[\s,\/-]*(?:(?:GR(?:ADE)?\.?\s*)?E\s*\d{3}(?:\s*(?:B[RO]|[ABCR])\b|[ABCR]\b)?|(?:GR(?:ADE)?\.?\s*)[A-C]\b))?/gi,
    /\bIS\s*[:\-]?\s*\d{3,5}(?:\s*[:\-]\s*\d{1,4})?(?:\s*(?:GR(?:ADE)?\.?\s*)[A-Z0-9]{1,4}\b|\s+[A-Z]{1,3}\s?\d{1,3}[A-Z]?\b)?/gi,
    /\bE\s*(?:165|250|275|300|350|410|450|550)(?:\s*(?:B[RO]|[ABC])\b|[ABCR]\b)?/gi,
    /\bEN\s*10\d{3}(?:\s*[-:]\s*\d+)*(?:\s*S\s*\d{3}\s*[A-Z0-9+]{0,5})?/gi,
    /\bEN\s*\d{1,2}[A-Z]{0,2}\b(?!\.)/gi,
    /\bS\s*(?:235|275|355|420|460)\s*(?:J[R0-2]|K2|NL|N|ML|MC|M|W)?G?\d?(?:\s*\+\s*[A-Z]{1,3})?\b/gi,
    /\bASTM\s*[AB]\s*\d{2,4}[A-Z]?(?:\s*(?:TYPE|TP|GR(?:ADE)?)\.?\s*[A-Z0-9]{1,5})?/gi,
    /\bSA[\s-]*\d{3}[A-Z]?(?:\s*(?:GR(?:ADE)?|TP|TYPE)\.?\s*[A-Z0-9]{1,5})?/gi,
    /\bA(?:36|283|572|240|105|106)\b(?:\s*(?:GR(?:ADE)?|TYPE|TP)\.?\s*[A-Z0-9]{1,5})?/gi,
    /\bA516\s*(?:GR(?:ADE)?\.?\s*)?\d+/gi,
    /\b(?:SS|SUS|AISI|STAINLESS\s*STEEL)\s*[-:]?\s*[234]\d{2}[A-Z]{0,2}\b/gi,
    /\bSS\s*400\b/gi,
    /\b(?:C\s*(?:20|35|45)|CK\s*45|ST\s*(?:37|52))\b/gi,
    /\bQ\s*(?:235|345|355)\s*[A-E]?\b/gi,
    /\b(?:SPCC|SPHC|CRCA|HRPO|SAILMA\s*\d*|HARDOX\s*\d+)\b/gi,
    /\b(?:AL|AA)\s*\d{4}(?:\s*[-]?\s*[HT]\d{1,4})?\b/gi,
    /\b(?:6061|6063|5052)(?:\s*[-]?\s*T\d)?\b/gi,
  ];
  const G_FASTENER = [
    // Bolts / nuts / screws: standard + property class ("BS3692 GR10", "IS 1367 CL 8.8") or a bare class ("GR 8.8", "CLASS 10.9").
    /\b(?:BS\s*-?\s*3692|BS\s*-?\s*4190|IS\s*:?\s*1367|ISO\s*898(?:-\d)?)\s*[-,:]?\s*(?:(?:GR(?:ADE)?|CL(?:ASS)?)\.?\s*)?\d{1,2}(?:\.\d)?\b/gi,
    /\b(?:GR(?:ADE)?|CL(?:ASS)?|PC)\.?\s*(?:\d{1,2}\.\d|4|5|6|8|10|12)\b(?!\s*(?:MM|X))/gi,
  ];
  const G_WEAK = [/\b(?:HR|CR|GP)\s*SHEET\b/gi, /\bMILD\s*STEEL\b/gi, /\bGI\b/gi, /\bMS\b/gi];
  /* noFasteners: leave out bolt / nut property classes (GR 8.8, BS3692 GR10) when scanning a whole drawing for ITS material. */
  function findGrade(text, noFasteners) {
    const t = String(text == null ? '' : text);
    if (!t.trim()) return '';
    let best = null;
    const consider = (list, penalty) => list.forEach((re) => {
      re.lastIndex = 0; let m;
      while ((m = re.exec(t)) !== null) {
        if (!m[0]) { re.lastIndex++; continue; }
        const v = m[0].replace(/[\s,.:;\-\/]+$/, '').replace(/\s+/g, ' ').toUpperCase().trim();
        if (!v) continue;
        const score = v.replace(/\s/g, '').length - penalty;
        if (!best || score > best.score || (score === best.score && m.index < best.at)) best = { v, score, at: m.index };
      }
    });
    consider(G_STRONG, 0); if (!noFasteners) consider(G_FASTENER, 0); consider(G_WEAK, 50);
    if (!best) return '';
    // Normalize compact title-block spellings to the full IS designation so
    // the UI/output consistently shows the standard, grade, and sub-grade.
    const is2062 = best.v.match(/\bIS\s*[:\-]?\s*2062(?:\s*[:\-]\s*(\d{4}))?(?:\s*(?:GR(?:ADE)?\.?\s*)?)\s*E\s*(\d{3})\s*(B[RO]|[ABCR])?\b/i);
    if (is2062) return 'IS 2062' + (is2062[1] ? ':' + is2062[1] : '') + ' E' + is2062[2] + (is2062[3] ? ' ' + is2062[3].toUpperCase() : '');
    return best.v;
  }
  /* Words that sit in a MATERIAL cell / title-block value but are not a grade. */
  const NOT_A_GRADE = /^(?:-+|—|NA|N\/A|NIL|NONE|TBD|TBA|STD|STANDARD|VARIOUS|AS\s+(?:PER|NOTED|SPECIFIED|MARKED|GIVEN)\b.*|REFER\b.*|SEE\b.*|SPECIFIED|DATE|SHEET|SCALE|DRAWN|CHECKED|APPROVED|SIZE|NUMBER|NO|NAME|TYPE|TITLE|PROJECT|REV|REVISION|WEIGHT|WT|QTY|ITEM|PART|DESCRIPTION|MATERIAL|GRADE|FINISH|NTS|ZONE|REMARKS?)$/i;
  const NAMED_MATERIAL = /^(?:BRASS|BRONZE|COPPER|NYLON|PTFE|RUBBER|ALUMINI?UM|CAST\s+IRON|SG\s+IRON|GREY\s+IRON|STAINLESS\s+STEEL|MILD\s+STEEL)$/i;
  /* A usable grade from one candidate string, or '' (never a caption such as DATE / AS PER BOM). */
  function gradeOf(candidate) {
    const t = String(candidate == null ? '' : candidate).replace(/\s+/g, ' ').trim();
    if (!t || NOT_A_GRADE.test(t)) return '';
    const g = findGrade(t);
    if (g) return g;
    if (NAMED_MATERIAL.test(t)) return t.toUpperCase();
    return /^[A-Za-z][A-Za-z0-9 .\/+-]{1,30}$/.test(t) && /\d/.test(t) ? t : '';
  }
  function gradeFromDescription(candidate) {
    const t = String(candidate == null ? '' : candidate);
    // Descriptions contain many size codes (e.g. M16X60); only accept grade
    // text when it has a recognizable material/specification prefix.
    if (!/\b(?:IS\s*[:\-]?\s*(?:2062|513|5986)|EN\s*\d{1,5}|ASTM\s*[AB]|SA\s*\d{3}|AISI\s*\d{3}|S(?:235|275|355|420|460)\w*|E(?:165|250|275|300|350|410|450|550)\w*|SS\s*\d{3}|HARDOX\s*\d+|CK\s*\d+|A36)\b/i.test(t)) return '';
    return gradeOf(t);
  }
  function isSpecificStandardGrade(candidate) {
    return /\b(?:IS\s*[:\-]?\s*(?:2062|513|5986)|EN\s*10\d{3}|ASTM\s*[AB]|SA\s*\d{3}|AISI\s*\d{3}|S(?:235|275|355|420|460)\w*|E(?:165|250|275|300|350|410|450|550)\w*|SS\s*\d{3}|HARDOX\s*\d+|CK\s*\d+|A36)\b/i.test(String(candidate || ''));
  }
  function materialNote(items) {
    const text = lines(items).map((line) => line.text).join('\n');
    const patterns = [
      /\bMATERIAL\s*(?:OF\s+CONSTRUCTION)?\s*[:=\-]\s*([^\n]{3,80})/i,
      /\bMATERIAL(?:\s+GRADE)?\s+((?:IS|SPEC(?:IFICATION)?)\s+[^\n]{3,80})/i,
    ];
    for (const re of patterns) { const m = text.match(re); if (m) { const grade = gradeOf(m[1]); if (grade) return grade; } }
    return '';
  }
  /* Rows that must NOT inherit the drawing's title-block material: purchased hardware and sub-assemblies.
     (A bolt on a frame drawing marked MATERIAL IS 2062 E250 is not made of E250.) */
  const HARDWARE_RE = /\b(?:BOLT|NUT|WASHER|SCREW|STUD|RIVET|CIRCLIP|COTTER|GROMMET|BEARING|O-?RING|OIL\s*SEAL|GASKET|SPRING|HINGE|HANDLE|KNOB|CASTOR|WHEEL|MOTOR|GEARBOX|COUPLING|CHAIN|SPROCKET|BELT|PULLEY|LATCH|SWITCH|CABLE|PLUG|GLAND|NIPPLE|VALVE|FITTING|ANCHOR|FASTENER|CLAMP|PIPES?|RODS?|HOSES?|RUBBER|STRAINERS?|BREATHERS?|THREAD(?:ED)?\s*BUSH(?:ES|ING|INGS)?|SPRINGS?)\b/i;
  const ASSEMBLY_RE = /\b(?:ASSY|ASSEMBLY|SUB[\s-]?ASSY|SUB[\s-]?ASSEMBLY)\b/i;
  const inheritsDrawingGrade = (r) => !(HARDWARE_RE.test(String(r.desc || '')) || ASSEMBLY_RE.test(String(r.desc || '')) || /(?:^|[-_ ])STD(?:[-_ ]|$)/i.test(String(r.partNo || '')));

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
          const found = []; let misses = 0, pending = [], lastY = l.y;
          // A wrapped description line sits right next to its row. Text further away (drawing notes under the table,
          // another block) used to be glued onto the last BOM row's description.
          const NOT_CONT = /^(NOTES?|UNLESS|ALL DIMENSIONS|DIMENSIONS|TOLERANCES?|SCALE|DRG|DWG|TITLE|CUSTOMER|CLIENT|REV|DATE|SHEET|DRAWN|CHECKED|APPROVED|MATERIAL|FINISH|WEIGHT|TOTAL)\b/i;
          const near = (line) => Math.abs(lastY - line.y) <= 3.4 * Math.max(7, ...line.items.map((it) => it.h || 7));
          for (let i = hIdx + dir; i >= 0 && i < ls.length; i += dir) {
            const line = ls[i];
            if (headerCols(line)) break;
            const v = cellsOf(line, cols, span);
            if (!Object.keys(v).length) { if (++misses > 2) break; continue; }
            const q = v.qty && String(v.qty).match(/\d+(?:\.\d+)?/);
            const looksRow = q && (v.part || v.desc) && !/^(QTY|QUANTITY|ITEM|PART|DESC)/i.test(line.text);
            if (looksRow) {
              misses = 0;
              if (pending.length && !near(line)) pending = [];
              lastY = line.y;
              const r = { sno: num((v.item || '').match(/\d+/) && (v.item || '').match(/\d+/)[0]), partNo: (v.part || '').trim(), desc: (v.desc || '').trim(), qty: num(q[0]), material: (v.material || '').trim(), size: (v.size || '').trim(), thk: num(v.thk), remarks: (v.remarks || '').trim(), page: pageNo + 1, extraction: 'generic-table' };
              const w = num((v.weight || v.weightTotal || '').match(/\d+(?:\.\d+)?/) && (v.weight || v.weightTotal).match(/\d+(?:\.\d+)?/)[0]);
              r.bomWt = w == null ? null : (isTotal && r.qty ? w / r.qty : w);
              if (pending.length) { r.desc = [r.desc].concat(pending).join(' ').trim(); pending = []; }
              found.push(r);
            } else if (!q && (v.desc || v.material || v.size) && !v.part && found.length + 1) {
              if (NOT_CONT.test(line.text) || !near(line)) break;   // notes / title block / unrelated text: the table has ended
              const extra = [v.desc, v.material, v.size].filter(Boolean).join(' ');
              lastY = line.y;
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
    drgNo: /^(DRG|DWG|DRAWING|DOC|DOCUMENT)( NO| NUMBER)?$/,
    title: /^(TITLE|DRAWING TITLE|DESCRIPTION|COMPONENT NAME|NAME OF PART|ITEM NAME)$/,
    partName: /^(PART NAME|PART DESCRIPTION|ASSEMBLY NAME)$/,
    material: /^(MATERIAL|MATL|MAT'L|MATERIAL GRADE|MATERIAL SPEC|MATERIAL SPECIFICATION|MATERIAL\/GRADE|MATERIAL (?:AND|&) GRADE|RAW MATERIAL|STEEL GRADE|MOC|MATERIAL OF CONSTRUCTION|GRADE)$/,
    rev: /^(REV|REVISION|REV NO|REVISION NO|ISSUE)$/,
    weight: /^(WEIGHT|WT|MASS|NET WT|NET WEIGHT|UNIT WT|WEIGHT KG|MASS KG|WT KG|DRAWING WT|DRAWING WEIGHT|OVERALL WEIGHT|ASSEMBLY WEIGHT)$/,
    thk: /^(THK|THICKNESS|PLATE THK|SHEET THK)$/,
    size: /^(SIZE|BLANK SIZE|CUT SIZE|STOCK SIZE|RAW SIZE|RM SIZE|DEVELOPED SIZE|FLAT SIZE)$/,
    customer: /^(CUSTOMER|CLIENT|CUSTOMER NAME|CLIENT NAME|FOR|OWNER)$/,
    // Some title blocks label the drawing number "PART NUMBER" / "PART NO". Used when no DRAWING NUMBER field exists.
    partNumber: /^(PART NO|PART NUMBER|PART NO\.?|PART #|PART CODE|PARTNO|P\/N|PN)$/,
    qty: /^(QTY|QUANTITY|QTY\/ASSY|NO OFF)$/,
    assemblyQty: /^(ASSEMBLY QTY|ASSY QTY|QTY OF ASSEMBLIES|NO OF ASSEMBLIES)$/,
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
    // Material can be a drawing note rather than a title-block field. Keep it
    // page-specific because large/multi-sheet PDFs can use different grades.
    const notesByPage = pages.map((page) => materialNote(page));
    // A multi-sheet drawing can repeat its material/title block on the sheet
    // containing each part. Read those blocks as well as page one so BOM rows
    // inherit the grade from their own drawing page.
    const pageBlocks = pages.map((page, index) => {
      const pageSkip = new Set();
      generic.headers.filter((h) => h.page === index + 1).forEach((h) => h.items.forEach((item) => pageSkip.add(item)));
      return titleBlock(page, pageSkip);
    });
    const coreRows = core && core.rows ? core.rows : [];
    const countRowGrades = (sourceRows) => sourceRows.filter((r) => gradeOf(r.grade) || gradeOf(r.material) || gradeFromDescription(r.desc)).length;
    // Prefer generic rows on a tie when they preserve more row-level material
    // data; the legacy reader can match the count while dropping the grade column.
    const useCore = coreRows.length && (coreRows.length > generic.rows.length ||
      (coreRows.length === generic.rows.length && countRowGrades(coreRows) >= countRowGrades(generic.rows)));
    let rows;
    if (useCore) rows = coreRows.map((r) => Object.assign({}, r, { extraction: 'core-format', page: r.page || 1 }));
    else rows = generic.rows.map(toLine);
    // A row's own material (its MATERIAL / GRADE cell) always wins. Only when the row has none does a
    // fabricated part inherit the grade from its sheet's title block, then the drawing's. Purchased hardware
    // (bolts, washers ...) and sub-assemblies never inherit: the title block describes the plates and sections.
    const pageGrades = pageBlocks.map((block, index) => gradeOf(block.material) || notesByPage[index]).filter(Boolean);
    const uniquePageGrades = Array.from(new Set(pageGrades));
    // A bought-out part's own spec (nut grade, spring steel ...) must not become the drawing's material.
    const explicitRowGrades = coreRows.concat(generic.rows).filter((r) => inheritsDrawingGrade(r)).map((r) =>
      [gradeOf(r.grade), gradeOf(r.material), gradeFromDescription(r.desc)].find(Boolean) || ''
    ).filter(Boolean);
    const uniqueRowGrades = Array.from(new Set(explicitRowGrades));
    const textGrade = findGrade(allText, true);
    const coreMetaGrade = gradeOf(core && core.meta.material);
    // The core parser can mistake a short token (for example C20) for the
    // drawing material. Prefer a fully qualified standard found in the PDF text.
    const textMaterial = isSpecificStandardGrade(textGrade) ? textGrade :
      (isSpecificStandardGrade(coreMetaGrade) ? coreMetaGrade : (coreMetaGrade || textGrade));
    const drawingGradeCandidates = [gradeOf(tbAll.material), notesByPage[0], coreMetaGrade, textGrade].filter(Boolean);
    const strongDrawingGrades = Array.from(new Set(drawingGradeCandidates.filter(isSpecificStandardGrade)));
    const commonSpecificDrawingGrade = strongDrawingGrades.length === 1 ? strongDrawingGrades[0] : '';
    // When the drawing has one unambiguous material and row-level values are
    // absent, inherit it across fabricated BOM parts. Do not spread one grade
    // across a drawing that explicitly contains multiple grades.
    const documentMaterial = uniquePageGrades.length === 1 ? uniquePageGrades[0] :
      (uniquePageGrades.length === 0 ? (uniqueRowGrades.length === 1 ? uniqueRowGrades[0] : (uniqueRowGrades.length === 0 ? textMaterial : '')) : '');
    rows.forEach((r) => {
      const genericMatches = generic.rows.filter((x) => x.partNo && norm(x.partNo) === norm(r.partNo));
      const genericRow = genericMatches.find((x) => norm(x.desc) === norm(r.desc)) ||
        genericMatches.find((x) => Number(x.sno) === Number(r.sno) && Number(x.page) === Number(r.page)) ||
        genericMatches.find((x) => Number(x.sno) === Number(r.sno)) || genericMatches[0];
      // The core parser may win table selection but omit row material text. The
      // generic parse still has useful per-row material/description/page data.
      const rowPage = Number((genericRow && genericRow.page) || r.page) || 1;
      const pageIndex = Math.max(0, Math.min(pages.length - 1, rowPage - 1));
      const pageBlock = pageBlocks[pageIndex] || {};
      const rowGrades = [r.grade, r.material, genericRow && genericRow.material].map(gradeOf).filter(Boolean);
      const rowDescriptionGrade = gradeFromDescription(r.desc) || gradeFromDescription(genericRow && genericRow.desc);
      const localMaterial = gradeOf(pageBlock.material) || notesByPage[pageIndex] || '';
      const canInheritDrawingGrade = inheritsDrawingGrade(r);
      const rowSpecific = rowGrades.find(isSpecificStandardGrade) || (isSpecificStandardGrade(rowDescriptionGrade) ? rowDescriptionGrade : '');
      const localSpecific = canInheritDrawingGrade && isSpecificStandardGrade(localMaterial) ? localMaterial : '';
      let grade = rowSpecific || localSpecific || (canInheritDrawingGrade ? commonSpecificDrawingGrade : '') || rowGrades[0] || rowDescriptionGrade || (canInheritDrawingGrade ? localMaterial : '');
      if (!grade && canInheritDrawingGrade) {
        grade = documentMaterial;
      }
      r.grade = grade;
      if (!r.desc && genericRow && genericRow.desc) r.desc = genericRow.desc;
    });
    // drawing number
    let drgNo = (tbAll.drgNo || tbAll.partNumber || '').split(/\s{2,}/)[0];
    if (!/\d/.test(drgNo) || drgNo.length < 4) drgNo = ''; // a drawing number has digits; SHEET / SKD / DATE are neighbouring captions
    const drgNoSource = drgNo ? 'title block' : (core && core.meta.drgNo ? 'drawing parser' : (fileName ? 'filename' : 'missing'));
    if (!drgNo && core && core.meta.drgNo) drgNo = core.meta.drgNo;
    if (!drgNo && fileName) drgNo = String(fileName).replace(/\.(pdf|dxf|dwg|step|stp)$/i, '');
    const weight = num(String(tbAll.weight || '').match(/\d+(?:\.\d+)?/) && String(tbAll.weight).match(/\d+(?:\.\d+)?/)[0]);
    const kg = allText.match(/(\d+(?:\.\d+)?)\s*KGS?\b/i);
    const meta = {
      drgNo, drgNoSource, partName: tbAll.partName || (core && core.meta.partName !== core.meta.drgNo ? core.meta.partName : '') || '', title: tbAll.title || tbAll.partName || (core && core.meta.partName !== core.meta.drgNo ? core.meta.partName : '') || '',
      rev: tbAll.rev || (core && core.meta.drgNo && core.meta.rev) || '',
      material: commonSpecificDrawingGrade || documentMaterial || (uniquePageGrades.length <= 1 && uniqueRowGrades.length <= 1 ? textMaterial : '') || '',
      customer: tbAll.customer || (core && core.meta.company) || '',
      weight: weight != null ? weight : (core && core.meta.drgWt) || (kg ? num(kg[1]) : null),
      assemblyQty: num(tbAll.assemblyQty) || 1,
      thk: num(tbAll.thk) != null ? num(tbAll.thk) : null,
      size: tbAll.size || '',
    };
    return { meta, rows, text: allText, pageCount: pages.length, tables: generic.headers.length || (coreRows.length ? 1 : 0), format: useCore ? 'existing format' : (generic.rows.length ? 'generic BOM table' : 'no BOM') };
  }

  /* Stock code in the MATERIAL column of some drawings: "6MM_PLT" / "10MM_PLT" = plate, thickness in mm;
     "57.1X9.5_HFS" = hollow section, outer diameter x wall; "100X100X6_HFS" = square / rectangular hollow section, last number = wall. */
  function parseMaterialStock(text) {
    const t = String(text || '').toUpperCase().replace(/[×*]/g, 'X').replace(/\s+/g, ' ').trim();
    let m = t.match(/^(\d+(?:\.\d+)?)\s*MM[\s_-]*(?:PLT|PLATE|PL|SHEET|SHT)\b/);
    if (m) return { kind: 'PLATE', thk: num(m[1]) };
    m = t.match(/^(\d+(?:\.\d+)?)\s*X\s*(\d+(?:\.\d+)?)\s*(?:X\s*(\d+(?:\.\d+)?))?[\s_-]*(?:HFS|CFS|RHS|SHS|CHS)\b/);
    if (m) return { kind: 'TUBE', thk: num(m[3] != null ? m[3] : m[2]), section: m[3] != null ? m[1] + 'X' + m[2] : 'OD ' + m[1] };
    return null;
  }
  function toLine(r) {
    const base = CORE_REF ? CORE_REF.buildRow({ sno: r.sno, partNo: r.partNo, desc: [r.desc, r.size].filter(Boolean).join(' '), qty: r.qty, wt: r.bomWt }) : { type: 'OTHER', thk: 0, l: 0, b: 0, tubeLg: 0 };
    const out = Object.assign({}, base, { desc: r.desc, page: r.page, extraction: r.extraction, grade: gradeOf(r.material) || findGrade(r.desc), material: r.material, size: r.size, remarks: r.remarks, bomWt: r.bomWt });
    const text = [r.size, r.desc].join(' ');
    // "LUG 16 THK X 120 X 150", "GUSSET 10THK 100X100": thickness + size means a plate part even without the word PLATE
    if (out.type === 'OTHER' && parseThk(text) && parseSize(text)) out.type = 'PLATE';
    applyDims(out, text, r.thk);
    // The MATERIAL column states the stock explicitly (e.g. 6MM_PLT), so it decides the thickness.
    const stock = parseMaterialStock(r.material);
    if (stock && stock.thk) {
      out.thk = stock.thk; out.thkSrc = 'material column';
      if (stock.kind === 'PLATE' && out.type === 'OTHER') out.type = 'PLATE';
      if (stock.kind === 'TUBE' && out.type === 'OTHER') out.type = 'TUBE';
    }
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

  return { lines, parse, detail, matchLine, extractTables, titleBlock, parseSize, parseThk, parseMaterialStock, findGrade, norm, toLine };
})();
if (typeof module !== 'undefined') module.exports = RFQ_PARSE;
