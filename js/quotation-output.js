(function () {
  'use strict';
  var drawingCore = typeof CORE !== 'undefined' ? CORE : require('./core.js');
  var drawingParser = typeof RFQ_PARSE !== 'undefined' ? RFQ_PARSE : require('./rfq-parse.js');
  var TEMPLATE = 'templates/quotation-output-reference.xlsx';
  // These are the Base Price Master keys used by the existing RFQ costing formula.
  // Do not require names that exist only in the reference output workbook.
  var REQUIRED = ['R_VEH','R_PL_T','R_PL_K','R_IB','R_SHS','R_SCRAPREC','R_SCRAP','R_CA','K_INV','K_CREDIT','K_OH','K_PROFIT','K_PF'];
  var ALIASES = {
    R_CA6: 'Base Price Master has R_CA=10 mm only; reference uses 8 mm for <=6 mm.',
    R_CA25: 'Base Price Master has R_CA=10 mm only; reference uses 10 mm for 7-25 mm.',
    R_CA26: 'Base Price Master has R_CA=10 mm only; reference uses 15 mm above 25 mm.',
    G_INSP1: 'Reference tiers are Rs 1,000/set for >=100 kg, Rs 250/set for 5-100 kg, Rs 50/set below 5 kg; Base Price Master uses G_INSP Rs 1,000 (>=100 kg), G_INSP_50 Rs 500 (50-99 kg) and G_INSP_0 Rs 250 (<50 kg).',
    G_INSP2: 'Base Price Master tier G_INSP_50 (50-99 kg) is used instead.',
    G_INSP3: 'Base Price Master tier G_INSP_0 (<50 kg) is used instead.',
    R_PRIMER: 'Reference uses Rs/kg; Base Price Master R_PAINT is Rs/m2, so units are incompatible.',
    R_RM: 'Reference uses one plate rate; Base Price Master has separate R_PL_T and R_PL_K plus R_VEH.',
    R_TUBE: 'Reference uses one tube rate; Base Price Master R_SHS applies only to SHS 80x80x5 plus R_VEH.',
    R_ROD: 'Base Price Master R_ROD (round bar basic) is listed on RATES; rod rows are not yet priced from it.',
    K_INV: 'Reference uses 2%; Base Price Master K_INV is 1.5%.'
  };
  var CONFLICTS = [
    'Missing rate W_BEV: the reference shows Rs 50/m; it is not present in the Base Price Master.',
    'Missing machining rule M_PLAIN: the reference assumes 6 minutes per plain hole; this is not a Base Price Master parameter.',
    'Missing machine-bed limits M1_L/M1_W, M2_L/M2_W and M3_L/M3_W; reference values are VMC-1 800x800 mm, VMC-2 2000x1500 mm, VMC-3 5000x2800 mm.',
    'Missing machine rates M2_R and M3_R: the reference shows Rs 2,000/hr and Rs 4,000/hr; M1_R Rs 500/hr is present in Base Price Master.',
    'R_RM: reference plate rate Rs 78/kg; Base Price Master plate rates are R_PL_T Rs 72/kg or R_PL_K Rs 74/kg, plus R_VEH Rs 1.5/kg. No substitution was made.',
    'R_TUBE: reference tube rate Rs 85/kg; Base Price Master R_SHS is Rs 75/kg for SHS 80x80x5, plus R_VEH Rs 1.5/kg. It does not define a general tube rate.',
    'R_ROD: reference rod/bar rate Rs 85/kg; Base Price Master R_ROD is listed on RATES but rod rows are not yet priced from it.',
    'Primer: reference Rs 15/kg conflicts by unit with Base Price Master R_PAINT at Rs 180/m2.',
    'Cutting allowance: reference uses 8/10/15 mm by thickness; Base Price Master has one R_CA value of 10 mm.',
    'Inspection: reference uses three weight tiers (Rs 1,000/250/50 per set); Base Price Master tiers are G_INSP Rs 1,000 (>=100 kg), G_INSP_50 Rs 500 (50-99 kg) and G_INSP_0 Rs 250 (<50 kg).',
    'ICC: reference uses 2%; Base Price Master K_INV is 1.5%.',
    'Welding: reference heading says “150 + 20%” while its visible rate is Rs 120/run-m, matching R_WELD numerically but leaving the heading ambiguous.',
    'One-time fixture: reference sample lists Rs 340,000 per fixture; Base Price Master ONE_FIX is Rs 35,000/lot. Sample fixture prices were not imported.'
  ];
  function diagnose(input) {
    input = input || {};
    var s = input.state, lines = s && Array.isArray(s.lines) ? s.lines : [], parents = new Set(lines.map(function (l) { return l.parentId; }).filter(Boolean));
    var items = lines.filter(function (l) { return !parents.has(l.id) && (!!String(l.partNo || '').trim() || !!String(l.desc || '').trim()); });
    var summary = summarizeAssembly(input), errors = [];
    if (!items.length) errors.push('Add or import BOM / bought-out lines before generating a quotation.');
    if (!Number.isFinite(Number(input.ca)) || Number(input.ca) < 0) errors.push('Cutting allowance R_CA is unavailable in Masters & Price List. Load a valid master value before calculating working weight.');
    errors = errors.concat(summary.errors);
    return { ready: errors.length === 0, errors: errors, warnings: [], summary: summary, bomCount: items.filter(function (l) { return !isBoughtOutLine(l); }).length, boughtOutCount: items.filter(isBoughtOutLine).length };
  }
  function summarizeAssembly(input) {
    input = input || {};
    var state = input.state || {}, lines = state.lines || [], meta = state.main && state.main.parsed && state.main.parsed.meta || state.restored || {};
    var drawingNo = trimText(meta.drgNo), partName = trimText(meta.partName || meta.title), errors = [];
    if (!drawingNo || meta.drgNoSource === 'filename') errors.push('The main assembly drawing number was not confidently extracted from a labelled title-block field. Confirm the Master PDF has a DRAWING NUMBER field before generating.');
    var parents = new Set(lines.map(function (line) { return line.parentId; }).filter(Boolean)), byId = {}, qtyById = {};
    lines.forEach(function (line) { byId[line.id] = line; });
    function extendedQty(line, stack) {
      if (Object.prototype.hasOwnProperty.call(qtyById, line.id)) return qtyById[line.id];
      stack = stack || new Set(); if (stack.has(line.id)) return 1; stack.add(line.id);
      var n = Number(line.qty), own = Number.isFinite(n) && n > 0 ? n : 1, parent = line.parentId && byId[line.parentId];
      qtyById[line.id] = own * (parent ? extendedQty(parent, stack) : 1); stack.delete(line.id); return qtyById[line.id];
    }
    lines.forEach(function (line) { extendedQty(line); });
    var components = lines.filter(function (line) { return !parents.has(line.id) && (!!line.partNo || !!line.desc); });
    var bomComponents = components.filter(function (line) { return !isBoughtOutLine(line); }), boughtOutComponents = components.filter(isBoughtOutLine);
    var bomDrawingWeight = 0, hasBomDrawingWeight = false;
    var ca = Number(input.ca), rmWeightById = {}, workingWeight = 0, allRmWeightsCalculated = true, missingRmWeight = [];
    bomComponents.forEach(function (line) {
      var w = pdfDrawingWeight(line), extended = qtyById[line.id] || 1;
      if (w != null) { bomDrawingWeight += w * extended; hasBomDrawingWeight = true; }
      var rmWtPc = calculateRmWeight(line, ca);
      rmWeightById[line.id] = rmWtPc == null ? null : rmWtPc * extended;
      if (rmWtPc == null) { allRmWeightsCalculated = false; missingRmWeight.push(line.partNo || line.desc || 'unnamed BOM item'); }
      else workingWeight += rmWtPc * extended;
    });
    var titleBlockWeight = Number(meta.weight != null ? meta.weight : meta.drgWt);
    var drawingWeight = hasBomDrawingWeight ? bomDrawingWeight : (bomComponents.length && Number.isFinite(titleBlockWeight) && titleBlockWeight > 0 ? titleBlockWeight : null);
    var lot = Number(input.customerQty || (input.details && input.details.customerQty) || 1); if (!Number.isFinite(lot) || lot <= 0) lot = 1;
    return {
      errors: errors, warnings: [], drawingNo: drawingNo, partName: partName, revision: meta.rev || '',
      components: components, bomComponents: bomComponents, boughtOutComponents: boughtOutComponents,
      componentCount: bomComponents.length, boughtOutCount: boughtOutComponents.length,
      assemblyQtyPerSet: Number(meta.assemblyQty) || 1, customerQty: lot,
      drawingWeight: drawingWeight || null, bomDrawingWeight: hasBomDrawingWeight ? bomDrawingWeight : null, titleBlockWeight: titleBlockWeight || null, componentWeight: hasBomDrawingWeight ? bomDrawingWeight : null,
      cuttingAllowance: ca, rmWeightById: rmWeightById, workingWeight: allRmWeightsCalculated ? workingWeight : null,
      totalWorkingWeight: allRmWeightsCalculated ? workingWeight * lot : null, missingRmWeight: missingRmWeight,
      totalOrderWeight: drawingWeight ? drawingWeight * lot : null, quantityById: qtyById,
      finalUnitPrice: null, totalAmount: null, fixtureCharge: null, remarks: ''
    };
  }
  function cloneRow(ws, source, target) {
    var src = ws.getRow(source), row = ws.getRow(target);
    if (target !== source) {
      row.height = src.height;
      for (var c = 1; c <= ws.columnCount; c++) row.getCell(c).style = JSON.parse(JSON.stringify(src.getCell(c).style || {}));
    }
    return row;
  }
  
  function gradeText(g) { var t = String(g == null ? '' : g).replace(/\s+/g, ' ').trim(); return !t || /^(-+|NA|N\/A|DATE|SHEET|SCALE|DRAWN|CHECKED|APPROVED|SIZE|NUMBER|NO|NAME|TYPE|TITLE|PROJECT|REV|REVISION|WEIGHT|WT|QTY|ITEM|PART|DESCRIPTION|MATERIAL|GRADE|FINISH|NTS|ZONE|NONE|NIL|TBD|TBA|VARIOUS|AS PER\b.*|REFER\b.*|SEE\b.*)$/i.test(t) ? '' : t; }
  function fullGradeText(g) {
    var t = gradeText(g), m = t.match(/\bIS\s*[:\-]?\s*2062(?:\s*[:\-]\s*(\d{4}))?(?:\s*(?:GR(?:ADE)?\.?\s*)?)\s*E\s*(\d{3})\s*(B[RO]|[ABCR])?\b/i);
    return m ? 'IS 2062' + (m[1] ? ':' + m[1] : '') + ' E' + m[2] + (m[3] ? ' ' + m[3].toUpperCase() : '') : t;
  }
  // Grade printed for a part: what the user typed, the customer's Excel or the drawing said. A grade that was only
  // suggested from past quotations is not customer data and is left blank.
  function quoteGrade(line) {
    if (!line) return '';
    var src = line.gradeSrc, own = gradeText(line.grade);
    if (own && (src === 'user' || src === 'excel' || src === 'sub')) return fullGradeText(own);
    // A selected full IS specification from the UI may be a verified/history
    // suggestion while the PDF parser retained only a short token such as C20.
    if (src === 'suggested' && /\bIS\s*2062\b/i.test(own)) return fullGradeText(own);
    return fullGradeText(line.pdfGrade) || fullGradeText(line.drawingGrade) || fullGradeText(own) || '';
  }
  function clearValue(cell) { if (cell.isMerged && cell.address !== cell.master.address) return; cell.value = null; }
  function setValue(cell, value) { cell.value = value == null || value === '' ? null : value; }
  function startsBomPlateDescription(text) {
    var d = String(text || '').trim().replace(/^(?:(?:SNO|ITEM|NO)\s*)?\d+\s*[.)\-:]?\s*/i, '').replace(/^[#*•\-]+\s*/, '');
    return /^(?:(?:BEND(?:ING)?|BENT|ROLL(?:ED|ING)?)\s*[-:]?\s*)?(?:PLT|PLATE)(?![A-Z])/i.test(d);
  }
  function isBomPlateDescription(line) {
    var code = String(line && line.partNo || '').trim();
    return /^(?:HT|PLT)/i.test(code) || startsBomPlateDescription(line && line.desc) || startsBomPlateDescription(line && line.pdfDescription);
  }
  // Base Price Master rates that 2 MAIN's G. OTHER PROCESS and H. MARK-UPS columns read from the RATES sheet.
  var MAIN_RATE_KEYS = ['G_GRIND', 'G_BEND', 'G_ROLL', 'G_SET', 'G_HANDLE', 'G_FINISH', 'G_INSP', 'G_INSP_50', 'G_INSP_0', 'K_INV', 'K_CREDIT', 'K_OH', 'K_PROFIT', 'K_PF'];
  // BEND / ROLL marker of a BOM part for the working sheet's column X. Taken from the part's own description, then from the
  // bending notes / bend length read from the part's own drawing. Rolling wins when both are mentioned. Empty = neither.
  function bendRollOf(line) {
    if (!line) return '';
    // PRESSED = formed on a press brake (e.g. "BOX SECTION PRESSED GUSSET"). ROLLER (a part that carries a roller) is not rolling.
    var ROLL = /\bROLL(?:ED|ING|S)?\b/, BEND = /\b(?:BEND(?:ING|S)?|BENT|PRESS\s*BRAKE|PRESSED|FOLD(?:ED|ING)?)\b/;
    var text = [line.desc, line.pdfDescription, line.name, line.description].filter(Boolean).join(' ').toUpperCase();
    if (ROLL.test(text)) return 'ROLL';
    if (BEND.test(text)) return 'BEND';
    var notes = (line.operationFindings || []).filter(function (f) { return /bending/i.test(f.process || ''); })
      .map(function (f) { return String(f.evidence || ''); }).join(' ').toUpperCase();
    if (ROLL.test(notes)) return 'ROLL';
    if (BEND.test(notes) || Number(line.bendLengthMm) > 0) return 'BEND';
    return '';
  }
  // Bought-out = the description contains one of these keywords. Everything else is a BOM (manufactured) item.
  var BOUGHT_OUT_PATTERNS = [
    /(?:^|[^A-Z])[A-Z]{0,12}NUT(?:S|TED)?(?![A-Z])/,          // NUT, NUTS, HEXNUT, LOCKNUT, JAMNUT, M10NUT
    /(?:^|[^A-Z])[A-Z]{0,12}BOLT(?:S|ED)?(?![A-Z])/,          // BOLT, BOLTS, HEXBOLT, UBOLT, EYEBOLT
    /(?:^|[^A-Z])PIPES?(?![A-Z])/,                            // PIPE, PIPES, PIPE CLAMP
    /(?:^|[^A-Z])RODS?(?![A-Z])/,                             // ROD, RODS, TIE ROD
    /(?:^|[^A-Z])HOSES?(?![A-Z])/,                            // HOSE, HOSES
    /(?:^|[^A-Z])SPRINGS?(?![A-Z])/,                          // SPRING, SPRING LOCATOR, SPRING WASHER
    /(?:^|[^A-Z])RUBBER/,                                     // RUBBER, RUBBERISED
    /(?:^|[^A-Z])STRAINERS?(?![A-Z])/,                        // STRAINER
    /(?:^|[^A-Z])FILLER ?BREATHERS?(?![A-Z])/,                // FILLER BREATHER
    /(?:^|[^A-Z])THREAD(?:ED)? ?BUSH(?:ES|ING|INGS)?(?![A-Z])/ // THREADED BUSH
  ];
  function boughtOutText(line) {
    if (!line) return '';
    // Only the row's own text. Never the material / grade column: a drawing-level material such as "HEAD NUT GR 8.8" is copied onto every part and would turn all of them into bought-outs.
    // rowMaterial is the row's OWN material cell (e.g. "HEAD NUT GR 8.8"), kept apart from the drawing-level grade that is copied onto every part.
    var parts = [line.partNo, line.desc, line.pdfDescription, line.name, line.description, line.rowMaterial];
    return parts.filter(function (x) { return x != null && x !== ''; }).map(function (x) { return String(x).toUpperCase().replace(/[^A-Z0-9]+/g, ' '); }).join(' | ');
  }
  function matchesBoughtOutKeyword(line) { var t = boughtOutText(line); return !!t && BOUGHT_OUT_PATTERNS.some(function (re) { return re.test(t); }); }
  // Child drawings usually identify made-in-house parts. Apply known bought-out drawing rules first.
  function hasOwnDrawing(line) { return !!(line && line.subDrg && !/(^|[-_\/ ])(STD|BOP)([-_\/ ]|$)/i.test(String(line.partNo || ''))); }
  function isBoughtOutLine(line) {
    if (line.kindLocked && line.kind === 'BOP') return true;
    if (drawingCore.isBoughtOutDrawingPart(line)) return !line.kindLocked || line.kind === 'BOP';
    return !hasOwnDrawing(line) && matchesBoughtOutKeyword(line);
  }
  function pdfDrawingWeight(line) {
    var source = String(line && line.wtSrc || '').toLowerCase();
    if (line && line.wt != null && Number.isFinite(Number(line.wt))) return Number(line.wt);
    if (line && line.bomWt != null && Number.isFinite(Number(line.bomWt))) return Number(line.bomWt);
    return null;
  }
  // RM RATE (Rs/kg) from the live Masters & Price List (Base Price Master), chosen by material type and thickness:
  // plate up to 10 mm -> R_PL_T, plate above 10 mm -> R_PL_K, SHS tube -> R_SHS, I-beam / ISMB -> R_IB; each plus vehicle R_VEH.
  // Line rates entered by the user or imported from Excel take priority, followed by matching RM master overrides.
  function plateThickness(line) {
    var text = (String(line && line.desc || '') + ' ' + String(line && line.size || '')).toUpperCase().replace(/[\u00D7\u2715\uFF0A*]/g, 'X');
    var t = Number(line && line.thk); if (Number.isFinite(t) && t > 0) return t;
    var m = text.match(/(\d+(?:\.\d+)?)\s*(?:MM\s*)?THK\b/); return m ? Number(m[1]) : null;
  }
  // Master-rate key that prices a line's raw material (before the vehicle add-on), or '' when none applies.
  function rmRateKey(line) {
    if (!line) return '';
    var text = (String(line.desc || '') + ' ' + String(line.size || '')).toUpperCase().replace(/[\u00D7\u2715\uFF0A*]/g, 'X');
    var kindText = String(line.kind || line.type || '').toUpperCase();
    if (/\b(?:I[\s-]*BEAM|ISMB|ISMC)\b/.test(text) || kindText === 'SECTION') return 'R_IB';
    if (drawingCore.isHollowSection(line) || kindText === 'TUBE') return 'R_SHS'; // a side marker (RHS PLT) is not a tube
    if (String(line.kind || '').toUpperCase() === 'PLATE' || String(line.type || '').toUpperCase() === 'PLATE' || isBomPlateDescription(line)) {
      var thk = plateThickness(line); return thk == null ? '' : (thk <= 10 ? 'R_PL_T' : 'R_PL_K');
    }
    return '';
  }
  function calculateRmRate(line, rates) {
    if (!line) return null;
    var finite = function (v) { var n = Number(v); return v !== '' && v != null && Number.isFinite(n) ? n : null; };
    var own = finite(line.rate);
    if (own != null && (line.rateSrc === 'user' || line.rateSrc === 'excel')) return own;
    rates = rates || (window.BASE_PRICE && window.BASE_PRICE.values) || {};
    var vehicle = finite(rates.R_VEH);
    var text = (String(line.desc || '') + ' ' + String(line.size || '')).toUpperCase().replace(/[\u00D7\u2715\uFF0A*]/g, 'X');
    var kindText = String(line.kind || line.type || '').toUpperCase(), key = '';
    if (/\b(?:I[\s-]*BEAM|ISMB|ISMC)\b/.test(text) || kindText === 'SECTION') key = 'R_IB';
    else if (drawingCore.isHollowSection(line) || kindText === 'TUBE') key = 'R_SHS';
    else if (String(line.kind || '').toUpperCase() === 'PLATE' || String(line.type || '').toUpperCase() === 'PLATE' || isBomPlateDescription(line)) {
      var thk = plateThickness(line); key = thk == null ? '' : (thk <= 10 ? 'R_PL_T' : 'R_PL_K');
    }
    if (typeof RFQ_MASTERS !== 'undefined') {
      var override = RFQ_MASTERS.rmMasterOverride(Object.assign({}, line, { kind: kindText }), key);
      if (override != null) return override;
    }
    var basic = key ? finite(rates[key]) : null;
    if (basic != null && vehicle != null) return basic + vehicle;
    return own;
  }
  // Raw-material group a BOM row belongs to. 2 MAIN has one column block per group (plate / square tube / rectangular tube /
  // rod-bar); anything else is 'OTHER' so it is never silently dropped from a block it does not belong to.
  var MAIN_CATEGORY = { PLATE: 'PLATE', SQUARE: 'SQUARE TUBE', RECT: 'RECT TUBE', ROD: 'ROD BAR', OTHER: 'OTHER' };
  function rmCategory(line, tube, isPlateRow) {
    if (tube) return tube.a === tube.b ? MAIN_CATEGORY.SQUARE : MAIN_CATEGORY.RECT;
    if (isPlateRow) return MAIN_CATEGORY.PLATE;
    var text = (String(line.desc || '') + ' ' + String(line.size || '')).toUpperCase(), kind = String(line.kind || line.type || '').toUpperCase();
    if (kind === 'SECTION' || /\b(?:I[\s-]*BEAM|ISMB|ISMC)\b/.test(text)) return MAIN_CATEGORY.OTHER;
    if (kind === 'BAR' || kind === 'ROD' || /\b(?:ROD|ROUND\s*BAR|FLAT\s*BAR|BAR)\b/.test(text)) return MAIN_CATEGORY.ROD;
    return MAIN_CATEGORY.OTHER;
  }
  function plateBlank(line) {
    var positive = function (v) { var n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };
    var desc = drawingCore.dimensionText(line.desc);
    var explicit = drawingParser.parseSize(line.size) || drawingParser.parseSize(desc);
    var stock = drawingParser.parseMaterialStock(desc);
    return {
      thk: positive(line.thk) || (explicit && positive(explicit.thk)) || drawingParser.parseThk(desc) ||
        (stock && stock.kind !== 'TUBE' ? positive(stock.thk) : null),
      l: positive(line.l) || (explicit && positive(explicit.l)),
      b: positive(line.b) || (explicit && positive(explicit.b))
    };
  }
  function calculateRmWeight(line, ca) {
    ca = Number(ca);
    if (!line || isBoughtOutLine(line) || !Number.isFinite(ca) || ca < 0) return null;
    var tube = drawingCore.rectangularTube(line);
    if (tube) return drawingCore.rectangularTubeWeight(tube, ca);
    var text = (String(line.desc || '') + ' ' + String(line.size || '')).toUpperCase().replace(/[\u00D7\u2715\uFF0A*]/g, 'X');
    var positive = function (v) { var n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };
    var isHollow = drawingCore.isHollowSection(line) || /\b(?:TUBE|SECTION)\b/.test(String(line.kind || line.type || '').toUpperCase());
    var isPlate = !isHollow && (String(line.kind || '').toUpperCase() === 'PLATE' || String(line.type || '').toUpperCase() === 'PLATE' || isBomPlateDescription(line));
    if (isPlate) {
      var blank = plateBlank(line);
      if (!blank.thk || !blank.l || !blank.b) return null;
      return (blank.l + ca) * (blank.b + ca) * blank.thk * drawingCore.DENS / 1000000;
    }
    if (!isHollow) return null;
    var size = text.match(/(\d+(?:\.\d+)?)\s*X\s*(\d+(?:\.\d+)?)\s*X\s*(\d+(?:\.\d+)?)/);
    var width = size ? positive(size[1]) : positive(line.l), height = size ? positive(size[2]) : positive(line.b);
    var thickness = positive(line.thk) || (size ? positive(size[3]) : null);
    var tubeLength = positive(line.tubeLg);
    if (!tubeLength) {
      var lengthMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:MM\s*)?(?:LG|LONG|LENGTH|LEN)\b/) || text.match(/\bL\s*=\s*(\d+(?:\.\d+)?)/);
      if (lengthMatch) tubeLength = positive(lengthMatch[1]);
      else if (size) {
        var tail = text.slice(size.index + size[0].length).match(/X\s*(\d+(?:\.\d+)?)/);
        if (tail) tubeLength = positive(tail[1]);
      }
    }
    if (!width || !height || !thickness || thickness * 2 >= Math.min(width, height)) return null;
    return drawingCore.rectangularTubeWeight({ a: width, b: height, thk: thickness, length: tubeLength }, ca);
  }
  function normKey(t) { return String(t == null ? '' : t).toUpperCase().replace(/[^A-Z0-9]/g, ''); }
  function trimText(t) { return String(t == null ? '' : t).replace(/\s+/g, ' ').trim(); }
  
  function subDrawingNo(line) {
    var sub = line && line.subDrg; if (!sub) return '';
    var no = trimText(sub.drgNo), file = trimText(sub.name).replace(/\.pdf(\s+p\.\d+)?$/i, '');
    if (!no) return '';
    return normKey(no) === normKey(file) && normKey(no) !== normKey(line.partNo) ? '' : no;
  }
  
  function quoteDrawingRef(line, mainMeta) {
    var sub = subDrawingNo(line); if (sub) return sub;
    var manualDrawing = trimText(line && line.manualDrawingNo); if (manualDrawing) return manualDrawing;
    var part = trimText(line && line.partNo); if (part) return part;
    if (line && line.subDrg && line.subDrg.name) return trimText(line.subDrg.name);
    return trimText(line && line.pdfDrawingNo) || mainMeta && (mainMeta.drgNo || mainMeta.mainFile) || '';
  }
  
  function quoteDescription(line, mainMeta) {
    if (!line) return '';
    var partKey = normKey(line.partNo), own = trimText(line.desc), sub = line.subDrg || null;
    var subTitle = sub ? trimText(sub.title) : '';
    if (subTitle && (normKey(subTitle) === partKey || normKey(subTitle) === normKey(sub.drgNo))) subTitle = '';
    var subNo = subDrawingNo(line), subIsOtherDoc = !!subNo && !!partKey && normKey(subNo) !== partKey;
    if (own && (line.descSrc === 'user' || line.descSrc === 'excel')) return own;
    if (subIsOtherDoc && subTitle) return subTitle;
    if (own) return own;
    if (subTitle) return subTitle;
    var pdf = trimText(line.pdfDescription); if (pdf && normKey(pdf) !== partKey) return pdf;
    if (mainMeta && (!line.partNo || normKey(mainMeta.drgNo) === partKey)) return trimText(mainMeta.title);
    return '';
  }
  function safeSheetName(text) {
    var n = String(text || 'ASSEMBLY').replace(/[:\\/?*\[\]]/g, '-').trim();
    n = '03 ' + (n || 'ASSEMBLY');
    return n.slice(0, 31);
  }
  function putStyleRow(ws, source, target, maxCol) {
    var row = cloneRow(ws, source, target);
    for (var c = 1; c <= maxCol; c++) { var from = ws.getRow(source).getCell(c), to = row.getCell(c); to.style = Object.assign({}, from.style); }
    return row;
  }
  // Copy the finished sheets into a brand-new workbook. The reference file is an Excel-saved package with its own
  // sheet properties, row hints and package leftovers; round-tripping it through ExcelJS produced sheets that Excel
  // rejected ("Replaced Part: /xl/worksheets/sheetN.xml part with XML error"). A fresh ExcelJS workbook is the
  // structure Excel is known to open, so values, styles, merges, widths, heights and views are copied across.
  function cleanCopy(src) {
    var out = new ExcelJS.Workbook(), clone = function (o) { return o == null ? o : JSON.parse(JSON.stringify(o)); };
    out.calcProperties.fullCalcOnLoad = true;
    out.creator = src.creator; out.lastModifiedBy = src.lastModifiedBy; out.title = src.title; out.subject = src.subject;
    out.created = new Date(); out.modified = new Date();
    src.worksheets.forEach(function (ws) {
      var ps = clone(ws.pageSetup) || {};
      var o = out.addWorksheet(ws.name, { views: clone(ws.views), pageSetup: ps });
      for (var c = 1; c <= ws.columnCount; c++) { var sc = ws.getColumn(c); if (sc.width) o.getColumn(c).width = sc.width; if (sc.hidden) o.getColumn(c).hidden = true; }
      ws.eachRow({ includeEmpty: true }, function (row, rowNo) {
        var orow = o.getRow(rowNo);
        if (row.height) orow.height = row.height;
        if (row.hidden) orow.hidden = true;
        row.eachCell({ includeEmpty: true }, function (cell, colNo) {
          var oc = orow.getCell(colNo);
          if (cell.style && Object.keys(cell.style).length) oc.style = clone(cell.style);
          if (cell.dataValidation) oc.dataValidation = clone(cell.dataValidation);
          if (cell.isMerged && cell.master && cell.master.address !== cell.address) return;
          var v = cell.value;
          // ExcelJS omits a zero result from cell.value, while cell.result retains it.
          if (cell.type === ExcelJS.ValueType.Formula && cell.result === 0) v.result = 0;
          var fill = cell.fill;
          var yellow = fill && fill.type === 'pattern' && fill.pattern === 'solid' &&
            /^(?:FF)?FFFF00$/i.test(fill.fgColor && fill.fgColor.argb || '');
          if (!yellow && v !== null && v !== undefined && v !== '') {
            if (typeof v === 'number' && !isFinite(v)) return;
            oc.value = v;
          }
        });
      });
      (ws.model.merges || []).forEach(function (range) { o.mergeCells(range); });
    });
    out.views = [{ x: 0, y: 0, width: 23256, height: 12456, firstSheet: 0, activeTab: 0, visibility: 'visible' }];
    return out;
  }
  // Widens a column whose numbers do not fit, so Excel shows the value and not "#####" (2 MAIN's cost columns were left at
  // the default width of 8.43, which holds about 8 characters: "1,14,483.09" did not fit). Columns are never narrowed.
  // Merged cells are skipped, as their text spans several columns.
  function fitNumberColumns(ws) {
    var need = {};
    ws.eachRow(function (row) {
      row.eachCell(function (cell, col) {
        if (cell.isMerged) return;
        var v = cell.value, n = typeof v === 'number' ? v : v && typeof v === 'object' && typeof v.result === 'number' ? v.result : null;
        if (n == null || !isFinite(n)) return;
        var fmt = String(cell.numFmt || ''), dec = /0\.(0+)/.exec(fmt), digits = dec ? dec[1].length : (fmt ? 0 : 2);
        var text = n.toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: !fmt || fmt.indexOf(',') >= 0 });
        if (/%/.test(fmt)) text += '%';
        var bold = cell.font && cell.font.bold, size = cell.font && cell.font.size || 11;
        var width = Math.ceil(text.length * (bold ? 1.15 : 1.05) * size / 11) + 2;
        need[col] = Math.max(need[col] || 0, width);
      });
    });
    Object.keys(need).forEach(function (col) {
      var column = ws.getColumn(Number(col));
      if (column.hidden) return;
      var width = Math.min(need[col], 30);
      if ((column.width || 8.43) < width) column.width = width;
    });
  }
  function buildSegregation(wb, input) {
    var details = input.details || {};
    if (!String(details.customerName || '').trim() || !String(details.address || '').trim() || !String(details.number || '').trim() || !String(details.date || '').trim())
      throw new Error('Enter customer name, address, quotation number and quotation date before downloading.');
    var keep = ['1 CUSTOMER QUOTE', '2 MAIN', '03 HE17000009647'];
    wb.worksheets.slice().forEach(function (ws) { if (keep.indexOf(ws.name) < 0) wb.removeWorksheet(ws.id); });
    keep.forEach(function (name) { if (!wb.getWorksheet(name)) throw new Error('Output layout sheet missing: ' + name); });
    wb.definedNames.removeAllNames();
    var customerWs = wb.getWorksheet('1 CUSTOMER QUOTE'), mainWs = wb.getWorksheet('2 MAIN'), oldBom = wb.getWorksheet('03 HE17000009647');
    input.ratesRef = addRatesSheet(wb, input);
    var sheetRefs = [];
    var state = input.state, lines = state.lines || [], assembly = summarizeAssembly(input);
    var data = segregationData(input, assembly);
    var mainMeta = state.main && state.main.parsed && state.main.parsed.meta || state.restored || {};
    var groups = typeof DRAWSET_LAYOUT !== 'undefined' ? DRAWSET_LAYOUT.worksheetGroups(state) : [];
    populateQuoteSummary(customerWs, mainWs, details, mainMeta, assembly, quoteItems(groups, data));
    oldBom.name = '__ASSEMBLY_LAYOUT__';
    if (groups.length) {
      var reserved = new Set(wb.worksheets.map(function (sheet) { return sheet.name.toUpperCase(); }));
      groups.forEach(function (group) {
        group.sheetName = DRAWSET_LAYOUT.sheetName(reserved, group.drawing.partNo, '03 ');
      });
      groups.forEach(function (group) {
        var drawing = group.drawing;
        var meta = { drgNo: drawing.partNo, title: drawing.title || (group.lines[0] || {}).desc, rev: drawing.rev, material: drawing.material };
        var scoped = Object.assign({}, input, { state: { lines: group.lines, restored: meta } });
        sheetRefs.push(addSegregationSheet(wb, oldBom, scoped, segregationData(scoped, summarizeAssembly(scoped)), group.sheetName, group.references));
      });
    } else {
      var root = lines.find(function (line) { return !line.parentId; }) || {};
      sheetRefs.push(addSegregationSheet(wb, oldBom, input, data, safeSheetName(mainMeta.drgNo || root.partNo || 'BOM'), []));
    }
    linkSummaryToSheets(mainWs, quoteItems(groups, data), sheetRefs);
    wb.removeWorksheet(oldBom.id);
    wb.worksheets.forEach(fitNumberColumns);
    wb.getWorksheet('RATES').orderNo = 1e6; // RATES goes last, after every assembly sheet
    wb.creator = 'Quotation Generation Website'; wb.lastModifiedBy = input.details && input.details.generatedBy || 'Quotation team'; wb.title = 'BOM and bought-out parts'; wb.subject = 'Separated BOM and bought-out parts with quantities';
    wb.views = [{ x:0, y:0, width:23256, height:12456, firstSheet:0, activeTab:0, visibility:'visible' }];
    wb.worksheets.forEach(function (sheet) { if (sheet.properties) sheet.properties.outlineProperties = undefined; });
    return cleanCopy(wb).xlsx.writeBuffer().then(function (buffer) { return new Blob([buffer], { type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }); });
  }
  // RATES sheet: the Base Price Master values the working sheets use, so a rate can be corrected in one cell.
  function addRatesSheet(wb, input) {
    var rates = input.rates || (window.BASE_PRICE && window.BASE_PRICE.values) || {}, refs = {};
    var ws = wb.addWorksheet('RATES', { views: [{ state: 'frozen', ySplit: 3 }] });
    ws.getColumn(1).width = 16; ws.getColumn(2).width = 62; ws.getColumn(3).width = 14;
    ws.getCell('A1').value = 'RATES AND CONSTANTS USED BY THE WORKING SHEETS'; ws.getCell('A1').font = { bold: true, size: 12 };
    ws.getCell('A2').value = 'Every calculated cell in the assembly sheets reads these values. Correct a value in column C and the whole workbook recalculates. Values were taken from the Base Price Master when this file was generated.';
    ws.getCell('A2').font = { italic: true, size: 9, color: { argb: 'FF595959' } };
    ['PARAMETER', 'USED FOR', 'VALUE'].forEach(function (h, i) { var c = ws.getCell(3, i + 1); c.value = h; c.font = { bold: true }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9D9D9' } }; });
    var list = [
      ['R_CA', 'Cutting allowance added to each plate side / tube length (mm)', input.ca != null ? input.ca : rates.R_CA],
      ['DENS', 'Steel density (g/cc) for RM weight', drawingCore.DENS],
      ['R_PL_T', 'Plate rate, thickness up to 10 mm (Rs/kg)', rates.R_PL_T],
      ['R_PL_K', 'Plate rate, thickness above 10 mm (Rs/kg)', rates.R_PL_K],
      ['R_SHS', 'SHS / RHS tube rate (Rs/kg)', rates.R_SHS],
      ['R_IB', 'I-beam / ISMB rate (Rs/kg)', rates.R_IB],
      ['R_VEH', 'Vehicle / freight add-on to every RM rate (Rs/kg)', rates.R_VEH],
      ['R_SCRAPREC', 'Scrap recovery factor', rates.R_SCRAPREC],
      ['R_SCRAP', 'Scrap selling rate (Rs/kg)', rates.R_SCRAP],
      ['R_CUT', 'Plasma cutting rate (Rs per metre per mm thickness)', rates.R_CUT],
      ['R_WELD', 'Welding rate (Rs per run-metre)', rates.R_WELD],
      ['R_BLAST', 'Shot blasting rate', rates.R_BLAST],
      ['R_PAINT', 'Painting rate', rates.R_PAINT],
      ['G_GRIND', 'Grinding rate (Rs per kg of drawing weight)', rates.G_GRIND],
      ['G_BEND', 'Bending rate (Rs per kg of drawing weight of parts marked BEND)', rates.G_BEND],
      ['G_ROLL', 'Rolling rate (Rs per kg of drawing weight of parts marked ROLL)', rates.G_ROLL],
      ['G_SET', 'Setting rate (Rs per kg of drawing weight)', rates.G_SET],
      ['G_HANDLE', 'Handling rate (Rs per kg of RM working weight)', rates.G_HANDLE],
      ['G_FINISH', 'Finishing / putty rate (Rs per kg of drawing weight)', rates.G_FINISH],
      ['G_INSP', 'Inspection (Rs per part of 100 kg drawing weight or more)', rates.G_INSP],
      ['G_INSP_50', 'Inspection (Rs per part of 50 to 99 kg drawing weight)', rates.G_INSP_50],
      ['G_INSP_0', 'Inspection (Rs per part below 50 kg drawing weight)', rates.G_INSP_0],
      ['K_INV', 'ICC (fraction of part cost)', rates.K_INV],
      ['K_CREDIT', 'Credit (fraction of part cost)', rates.K_CREDIT],
      ['K_OH', 'Overheads (fraction of part cost)', rates.K_OH],
      ['K_PROFIT', 'Profit (fraction of part cost)', rates.K_PROFIT],
      ['K_PF', 'Packing & forwarding (fraction of part cost)', rates.K_PF],
      ['W_KG', 'Weld reference rate (Rs per kg of drawing weight) - reference only, not in price', rates.W_KG]
    ];
    var row = 4;
    list.forEach(function (x) {
      var v = Number(x[2]); if (x[2] === '' || x[2] == null || !Number.isFinite(v)) return;
      ws.getCell(row, 1).value = x[0]; ws.getCell(row, 2).value = x[1];
      var c = ws.getCell(row, 3); c.value = v; c.numFmt = '0.00##'; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDDEBF7' } };
      refs[x[0]] = "RATES!$C$" + row; row++;
    });
    // Every other Base Price Master parameter, including those added in Masters & price list, follows the fixed list so
    // a formula in the workbook can refer to it (RATES!$C$n).
    var masterRows = (input.basePrice && input.basePrice.rows) || (window.BASE_PRICE && window.BASE_PRICE.rows) || [];
    var extra = masterRows.filter(function (r) { var key = r.parameterName || r.key, v = Number(rates[key] != null ? rates[key] : r.rate); return key && !refs[key] && key !== 'DENS' && r.rate !== '' && r.rate != null && Number.isFinite(v); });
    if (extra.length) {
      row++;
      var head = ws.getCell(row, 1); head.value = 'OTHER BASE PRICE MASTER PARAMETERS (including parameters added in Masters & price list)'; head.font = { bold: true }; row++;
      extra.forEach(function (r) {
        var key = r.parameterName || r.key, unit = String(r.unit || '').trim();
        ws.getCell(row, 1).value = key;
        ws.getCell(row, 2).value = String(r.itemDescription || r.item || key) + (unit === '%' ? ' (fraction)' : unit ? ' (' + unit + ')' : '');
        var c = ws.getCell(row, 3); c.value = Number(rates[key] != null ? rates[key] : r.rate); c.numFmt = '0.00##'; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDDEBF7' } };
        refs[key] = "RATES!$C$" + row; row++;
      });
    }
    return refs;
  }
  // Point 2 MAIN's drawing / RM weight cells at the working-sheet totals, when those totals reproduce the figure already shown.
  function linkSummaryToSheets(mainWs, items, sheetRefs) {
    var near = function (a, b) { return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b)); };
    items.forEach(function (item, i) {
      var ref = sheetRefs[i]; if (!ref) return;
      var quoted = "'" + ref.sheetName.replace(/'/g, "''") + "'!", count = Number(item.assemblyQtyPerSet) > 0 ? Number(item.assemblyQtyPerSet) : 1;
      [['G', item.drawingWeight, ref.drawingTotal, 'N'], ['H', item.workingWeight, ref.rmTotal, 'P']].forEach(function (x) {
        if (x[1] == null || x[2] == null) return;
        var cell = mainWs.getCell(x[0] + (7 + i)), src = quoted + x[3] + ref.totalRow;
        if (near(x[1], x[2])) setValue(cell, { formula: src, result: x[1] });
        else if (count !== 1 && near(x[1], x[2] / count)) setValue(cell, { formula: src + '/' + count, result: x[1] });
        else return;
        cell.numFmt = '0.00';
      });
      fillMainCosts(mainWs, 7 + i, item, ref, quoted, rmDivisor(item, ref, count, near), dwDivisor(item, ref, count, near));
    });
  }
  // Same relation for the drawing weight (G): the sheet's drawing-weight total, or that total / quantity per set.
  function dwDivisor(item, ref, count, near) {
    if (item.drawingWeight != null && ref.drawingTotal != null && !near(item.drawingWeight, ref.drawingTotal) && count !== 1 && near(item.drawingWeight, ref.drawingTotal / count)) return count;
    return 1;
  }
  // Divisor that turns the working sheet's totals into the "per 1 qty" figures 2 MAIN shows. It is the same relation the
  // RM-weight link above uses: the sheet total itself, or the sheet total / quantity per set when that is what reproduces H.
  function rmDivisor(item, ref, count, near) {
    if (item.workingWeight != null && ref.rmTotal != null && !near(item.workingWeight, ref.rmTotal) && count !== 1 && near(item.workingWeight, ref.rmTotal / count)) return count;
    return 1;
  }
  // 2 MAIN, one row per drawing: raw material split into plate / square tube / rectangular tube / rod-bar, and every other
  // cost that the drawing's own working sheet already holds. All cells are live formulas into that sheet (looked up by the
  // drawing's own sheet name), so a rate or size corrected there flows to 2 MAIN. A block stays blank until every row that
  // feeds it has a value, the same rule the working sheet uses for its totals.
  function fillMainCosts(mainWs, rowNo, item, ref, quoted, div, dwDiv) {
    var d = div === 1 ? '' : '/' + div, row = mainWs.getRow(rowNo), n = ref.bomCount, info = ref.rowInfo || [], cached = ref.cached || {};
    var cell = function (col) { return row.getCell(col); };
    var per = function (v) { return v == null ? undefined : v / div; };
    var put = function (col, formula, result, fmt) { var c = cell(col); setValue(c, { formula: formula, result: result == null ? undefined : result }); c.numFmt = fmt || '#,##0.00'; };
    var at = function (col, r) { return quoted + col + r; };
    var rng = function (col) { return quoted + '$' + col + '$' + ref.bomFirst + ':$' + col + '$' + ref.bomLast; };
    var done = function (v) { return typeof v === 'number' && Number.isFinite(v); };
    if (n > 0) {
      // Each block adds up the rows of its category that have a value.
      // Price / kg is cost / the weight of the rows that have a cost, so a part without a rate never dilutes it.
      [['PLATE', 'K', 'L', 'M'], ['SQUARE TUBE', 'N', 'O', 'P'], ['RECT TUBE', 'Q', 'R', 'S'], ['ROD BAR', 'T', 'U', 'V']].forEach(function (blk) {
        var cat = rng('W') + ',"' + blk[0] + '"', count = 'COUNTIF(' + rng('W') + ',"' + blk[0] + '")';
        var rows = info.filter(function (x) { return x.cat === blk[0]; });
        var w = rows.filter(function (x) { return done(x.w); }).reduce(function (t, x) { return t + x.w; }, 0), hasW = rows.some(function (x) { return done(x.w); });
        var costRows = rows.filter(function (x) { return done(x.cost); }), c = costRows.reduce(function (t, x) { return t + x.cost; }, 0), cw = costRows.reduce(function (t, x) { return t + x.w; }, 0);
        put(blk[1], 'IF(COUNTIFS(' + cat + ',' + rng('P') + ',">=0")=0,"",SUMIFS(' + rng('P') + ',' + cat + ')' + d + ')', hasW ? per(w) : '');
        put(blk[3], 'IF(COUNTIFS(' + cat + ',' + rng('R') + ',">=0")=0,"",SUMIFS(' + rng('R') + ',' + cat + ')' + d + ')', costRows.length ? per(c) : '');
        put(blk[2], 'IF(COUNTIFS(' + cat + ',' + rng('R') + ',">=0")=0,"",SUMIFS(' + rng('R') + ',' + cat + ')/SUMIFS(' + rng('P') + ',' + cat + ',' + rng('R') + ',">=0"))', costRows.length && cw > 0 ? c / cw : '');
      });
      var sumT = info.reduce(function (t, x) { return t + (done(x.scrapValue) ? x.scrapValue : 0); }, 0), anyT = info.some(function (x) { return done(x.scrapValue); });
      var sumW = info.reduce(function (t, x) { return t + (done(x.w) ? x.w : 0); }, 0), anyW = info.some(function (x) { return done(x.w); });
      // J scrap value (-), W total RM weight: sums of the rows that have a value. X net RM cost: the sheet's own total, shown once every row has one.
      put('J', 'IF(COUNT(' + rng('T') + ')=0,"",SUM(' + rng('T') + ')' + d + ')', anyT ? per(sumT) : '');
      put('W', 'IF(COUNT(' + rng('P') + ')=0,"",SUM(' + rng('P') + ')' + d + ')', anyW ? per(sumW) : '');
      // X A. TOTAL RM COST (net of scrap) = the sheet's net RM cost total (sum of every row's NET RM COST).
      put('X', at('U', ref.totalRow) + d, per(cached.net));
    }
    // C cutting, D welding, E machining, F shot blast + paint, B bought-out and the part cost, from their section totals.
    var section = function (col, srcCol, srcRow, value) { if (srcRow != null) put(col, 'IF(ISNUMBER(' + at(srcCol, srcRow) + '),' + at(srcCol, srcRow) + d + ',"")', per(value) == null ? '' : per(value)); };
    section('Y', 'L', ref.cutTotalRow, cached.cut);
    // D. WELDING on 2 MAIN = drawing weight / 1 qty (G) x W_KG (Rs/kg drawing weight) from the list; blank without that rate.
    if (ref.weldRefRate) put('Z', 'IF(ISNUMBER(G' + rowNo + '),G' + rowNo + '*' + ref.weldRefRate + ',"")', done(item.drawingWeight) && done(ref.weldRefValue) ? item.drawingWeight * ref.weldRefValue : '');
    section('AA', 'P', ref.machTotalRow, cached.mach); section('AB', 'U', ref.finishTotalRow);
    if (ref.boughtTotalRow != null) section('AI', 'U', ref.boughtTotalRow, cached.bought); else { setValue(cell('AI'), 0); cell('AI').numFmt = '#,##0.00'; }
    // G. OTHER PROCESS, from the RATES sheet (Masters & Price list). A rate missing from the list leaves its cell blank.
    //   AC GRINDING          = drawing weight / 1 qty (G) x G_GRIND
    //   AD BENDING / ROLLING = drawing weight of the working-sheet rows marked BEND x G_BEND + rows marked ROLL x G_ROLL
    //   AE SETTING           = drawing weight (G) x G_SET
    //   AF HANDLING          = RM working weight / 1 qty (H) x G_HANDLE
    //   AG FINISHING         = drawing weight (G) x G_FINISH
    //   AH INSPECTION        = by drawing weight (G): 100 kg or more G_INSP, 50 to 99 kg G_INSP_50, below 50 kg G_INSP_0.
    //                          A tier whose rate is not in the list leaves the cell blank for parts in that tier.
    // A weight-based cell stays blank while its weight is missing; AJ then counts it as 0.
    var RR = ref.rateRefs || {}, RV = ref.rateValues || {}, otherCells = [];
    var perKg = function (col, weightCol, key, weight) {
      if (!RR[key]) return;
      var w = weightCol + rowNo;
      put(col, 'IF(ISNUMBER(' + w + '),' + w + '*' + RR[key] + ',"")', done(weight) && done(RV[key]) ? weight * RV[key] : '');
      otherCells.push(col + rowNo);
    };
    perKg('AC', 'G', 'G_GRIND', item.drawingWeight);
    if (n > 0 && RR.G_BEND && RR.G_ROLL) {
      var dd = dwDiv === 1 ? '' : '/' + dwDiv, mark = function (m) { return rng('X') + ',"' + m + '"'; };
      var marked = info.filter(function (x) { return x.bend; });
      var bendValue = marked.every(function (x) { return done(x.dw); }) && done(RV.G_BEND) && done(RV.G_ROLL)
        ? marked.reduce(function (t, x) { return t + x.dw * (x.bend === 'ROLL' ? RV.G_ROLL : RV.G_BEND); }, 0) / dwDiv : '';
      put('AD', 'IF(COUNTIFS(' + mark('BEND') + ',' + rng('N') + ',"")+COUNTIFS(' + mark('ROLL') + ',' + rng('N') + ',"")>0,"",' +
        '(SUMIFS(' + rng('N') + ',' + mark('BEND') + ')*' + RR.G_BEND + '+SUMIFS(' + rng('N') + ',' + mark('ROLL') + ')*' + RR.G_ROLL + ')' + dd + ')', bendValue);
      otherCells.push('AD' + rowNo);
    }
    perKg('AE', 'G', 'G_SET', item.drawingWeight);
    perKg('AF', 'H', 'G_HANDLE', item.workingWeight);
    perKg('AG', 'G', 'G_FINISH', item.drawingWeight);
    var tiers = [['G_INSP', 100], ['G_INSP_50', 50], ['G_INSP_0', 0]];
    if (tiers.some(function (t) { return RR[t[0]]; })) {
      var g = 'G' + rowNo, ref3 = function (k) { return RR[k] || '""'; };
      put('AH', 'IF(ISNUMBER(' + g + '),IF(' + g + '>=100,' + ref3('G_INSP') + ',IF(' + g + '>=50,' + ref3('G_INSP_50') + ',' + ref3('G_INSP_0') + ')),"")',
        done(item.drawingWeight) ? (function (k) { return done(RV[k]) ? RV[k] : ''; })((tiers.find(function (t) { return item.drawingWeight >= t[1]; }) || tiers[2])[0]) : '');
    }
    // AJ PER PART COST = SUM of this row's X (A. RM net of scrap), Y (C. cutting), Z (D. welding), AA (E. machining),
    // AB (F. primer), AC:AH (G. grinding, bending / rolling, setting, handling, finishing, inspection) and AI (B. bought-out),
    // i.e. the contiguous range X:AI = A + B + C + D + E + F + G. A blank cell counts as 0, so AJ and the
    // mark-ups always show; they grow as the working sheets are completed.
    // The computed value is stored with the formula as well, so AJ and the mark-ups show even where Excel does not
    // recalculate (Protected View for a downloaded file, file previews).
    var cachedNum = function (col) {
      var v = cell(col).value;
      if (v && typeof v === 'object' && 'formula' in v) v = v.result;
      return done(v) ? v : 0;
    };
    var ajValue = ['X', 'Y', 'Z', 'AA', 'AB', 'AC', 'AD', 'AE', 'AF', 'AG', 'AH', 'AI'].reduce(function (t, col) { return t + cachedNum(col); }, 0);
    put('AJ', 'SUM(X' + rowNo + ':AI' + rowNo + ')', ajValue);
    // H. MARK-UPS: each is the per-part cost (AJ) x its fraction from the list, as on the RFQ screen.
    [['AK', 'K_INV'], ['AL', 'K_CREDIT'], ['AM', 'K_OH'], ['AN', 'K_PROFIT'], ['AO', 'K_PF']].forEach(function (m) {
      if (RR[m[1]]) put(m[0], 'IF(ISNUMBER(AJ' + rowNo + '),AJ' + rowNo + '*' + RR[m[1]] + ',"")', done(RV[m[1]]) ? ajValue * RV[m[1]] : undefined);
    });
    // AP TOTAL (PRICE / NO) = per part cost (AJ) + the H. mark-ups (AK:AO); a blank mark-up counts as 0.
    var apValue = ajValue + ['AK', 'AL', 'AM', 'AN', 'AO'].reduce(function (t, col) { return t + cachedNum(col); }, 0);
    put('AP', 'SUM(AJ' + rowNo + ',AK' + rowNo + ':AO' + rowNo + ')', apValue);
    // AQ RATE / KG = total price (AP) / drawing weight per 1 qty (G); blank while the drawing weight is missing or 0.
    var gw = 'G' + rowNo;
    put('AQ', 'IF(AND(ISNUMBER(' + gw + '),' + gw + '>0),AP' + rowNo + '/' + gw + ',"")', done(item.drawingWeight) && item.drawingWeight > 0 ? apValue / item.drawingWeight : '');
    // Weld reference (drawing weight x W_KG) - reference only, never part of the price.
    if (ref.weldRefRate) put('AS', 'IF(ISNUMBER(G' + rowNo + '),G' + rowNo + '*' + ref.weldRefRate + ',"")', done(item.drawingWeight) && done(ref.weldRefValue) ? item.drawingWeight * ref.weldRefValue : '', '#,##0');
    // REMARKS (AR) is left blank.
    setValue(cell('AR'), null);
  }
  function segregationData(input, assembly) {
    var lines = input.state.lines || [], parents = new Set(lines.map(function (line) { return line.parentId; }).filter(Boolean));
    var items = lines.filter(function (line) { return !parents.has(line.id) && (!!String(line.partNo || '').trim() || !!String(line.desc || '').trim()) && !(line.mainAssembly && !line.parentId); });
    var qtyById = {}, byId = {};
    lines.forEach(function (line) { byId[line.id] = line; });
    function extendedQty(line, stack) {
      if (Object.prototype.hasOwnProperty.call(qtyById, line.id)) return qtyById[line.id];
      stack = stack || new Set(); if (stack.has(line.id)) return 1; stack.add(line.id);
      var n = Number(line.qty), own = Number.isFinite(n) && n > 0 ? n : 1, parent = line.parentId && byId[line.parentId];
      qtyById[line.id] = own * (parent ? extendedQty(parent, stack) : 1); stack.delete(line.id); return qtyById[line.id];
    }
    lines.forEach(function (line) { extendedQty(line); });
    var bomItems = items.filter(function (l) { return !isBoughtOutLine(l); }), boughtItems = items.filter(isBoughtOutLine);
    // Calculate the BOM RM total from the same per-item values written to the
    // detailed sheet's RM WT TOTAL column. This total is the source for MAIN.
    var rmWeightByLine = {}, bomRmWeightSum = 0, hasBomRmWeight = false, allBomRmWeightsCalculated = true;
    bomItems.forEach(function (line) {
      var rmPc = calculateRmWeight(line, assembly.cuttingAllowance), qty = qtyById[line.id] || 1;
      // Raw material can never weigh less than the finished part: the blank is at least the drawing weight per piece.
      var drgPc = pdfDrawingWeight(line);
      if (rmPc != null && drgPc != null && Number.isFinite(Number(drgPc)) && Number(drgPc) > rmPc) rmPc = Number(drgPc);
      var rmTotal = rmPc == null ? null : rmPc * qty;
      rmWeightByLine[line.id] = { perPiece: rmPc, total: rmTotal };
      if (rmTotal == null) allBomRmWeightsCalculated = false;
      else { bomRmWeightSum += rmTotal; hasBomRmWeight = true; }
    });
    assembly.workingWeight = hasBomRmWeight ? bomRmWeightSum : null;
    assembly.totalWorkingWeight = hasBomRmWeight ? bomRmWeightSum * assembly.customerQty : null;
    assembly.workingWeightComplete = allBomRmWeightsCalculated;
    return { assembly: assembly, bomItems: bomItems, boughtItems: boughtItems, qtyById: qtyById, rmWeightByLine: rmWeightByLine, bomRmWeightSum: bomRmWeightSum };
  }
  function quoteItems(groups, data) {
    var assembly = data.assembly;
    if (!groups.length) return [assembly];
    return groups.map(function (group) {
      var count = group.instances.length ? group.instances.reduce(function (total, line) { return total + data.qtyById[line.id]; }, 0) : 1;
      var drawing = 0, working = 0, drawingKnown = false, workingKnown = false, missingRmWeight = [];
      var parts = data.bomItems.filter(function (line) { return group.memberIds.has(line.id); });
      parts.forEach(function (line) {
        var wt = pdfDrawingWeight(line), rm = data.rmWeightByLine[line.id].total;
        if (wt != null) { drawing += wt * data.qtyById[line.id]; drawingKnown = true; }
        if (rm != null) { working += rm; workingKnown = true; }
        else missingRmWeight.push(line.partNo || line.desc || 'unnamed BOM item');
      });
      // A listed sub-assembly has its own row at its full quantity in the set.
      var onlyReferences = !parts.length && group.references.length;
      return { drawingNo: group.drawing.partNo, partName: group.drawing.title || (group.lines[0] || {}).desc || '',
        customerQty: count * assembly.customerQty, assemblyQtyPerSet: count,
        drawingWeight: drawingKnown || onlyReferences ? drawing / count : null,
        workingWeight: workingKnown || onlyReferences ? working / count : null,
        workingWeightComplete: !missingRmWeight.length, missingRmWeight: missingRmWeight };
    });
  }
  function resizeSummaryItems(ws, first, count) {
    var delta = count - 3;
    if (!delta) return delta;
    var firstFooter = first + 3;
    var merges = (ws.model.merges || []).filter(function (range) { return Number(range.match(/\d+/)[0]) >= firstFooter; });
    merges.forEach(function (range) { ws.unMergeCells(range); });
    if (delta < 0) ws.spliceRows(first + count, -delta);
    else {
      ws.spliceRows(firstFooter, 0, ...Array.from({ length: delta }, function () { return []; }));
      var styleRow = ws.getRow(first), width = ws.columnCount;
      for (var n = firstFooter; n < firstFooter + delta; n++) {
        var row = ws.getRow(n); row.height = styleRow.height;
        for (var col = 1; col <= width; col++) row.getCell(col).style = styleRow.getCell(col).style;
      }
    }
    merges.forEach(function (range) { ws.mergeCells(range.replace(/\d+/g, function (row) { return String(Number(row) + delta); })); });
    return delta;
  }
  function populateQuoteSummary(customerWs, mainWs, details, mainMeta, assembly, items) {
    var company = window.QUOTE_COMPANY || {};
    var multi = items.length > 1, customerDelta = resizeSummaryItems(customerWs, 14, items.length), mainDelta = resizeSummaryItems(mainWs, 7, items.length);
    customerWs.eachRow({ includeEmpty: true }, function (row) { row.eachCell({ includeEmpty: true }, function (cell) {
      var a = cell.address, r = cell.row, c = cell.col;
      var keepCell = ['A4','A6','E6','E7','E8','E9','A' + (17 + customerDelta),'A' + (18 + customerDelta),'A' + (20 + customerDelta),'E' + (33 + customerDelta)].indexOf(a) >= 0 || (r === 13 && c <= 8) || (r >= 21 + customerDelta && r <= 27 + customerDelta && c <= 2);
      if (!keepCell) clearValue(cell);
    }); });
    setValue(customerWs.getCell('A1'), company.name || null);
    setValue(customerWs.getCell('A2'), [company.address, company.gstin ? 'GSTIN: ' + company.gstin : ''].filter(Boolean).join(' | ') || null);
    setValue(customerWs.getCell('E' + (29 + customerDelta)), company.name ? 'For ' + company.name : null);
    setValue(customerWs.getCell('E' + (33 + customerDelta)), company.signatory || 'Authorised Signatory');
    setValue(customerWs.getCell('A7'), details.customerName);
    setValue(customerWs.getCell('A8'), details.address);
    setValue(customerWs.getCell('A9'), [details.city, details.state, details.pin, details.country].filter(Boolean).join(', '));
    setValue(customerWs.getCell('G6'), details.number);
    setValue(customerWs.getCell('G7'), new Date(details.date + 'T00:00:00'));
    setValue(customerWs.getCell('G8'), details.validTill ? new Date(details.validTill + 'T00:00:00') : null);
    setValue(customerWs.getCell('G9'), [details.currency, details.priceBasis].filter(Boolean).join(' / '));
    setValue(customerWs.getCell('A10'), [details.gstin ? 'GSTIN: ' + details.gstin : '', details.contact ? 'Contact: ' + details.contact : '', details.phone, details.email].filter(Boolean).join(' | '));
    setValue(customerWs.getCell('A11'), 'Sub: ' + (details.subject || details.project || mainMeta.title || 'Manufactured parts as per drawings') + (details.enquiry ? ' | Customer ref: ' + details.enquiry : ''));
    items.forEach(function (item, i) {
      var row = customerWs.getRow(14 + i);
      // The Remark column (H) is left blank.
      [[1,i + 1],[2,item.drawingNo],[3,item.partName],[4,item.drawingWeight],[5,item.customerQty],[8,null]].forEach(function (x) { setValue(row.getCell(x[0]), x[1]); });
      if (item.drawingWeight != null) { row.getCell(4).numFmt = '0.00'; setValue(row.getCell(4), { formula: "'2 MAIN'!G" + (7 + i), result: item.drawingWeight }); }
    });
    var drawingTotalRow = 17 + customerDelta, workingTotalRow = 18 + customerDelta, lastCustomer = drawingTotalRow - 1, lastMain = 6 + items.length;
    // This template row originally contained a fixture label merged across the weight column.
    customerWs.unMergeCells('A' + workingTotalRow + ':F' + workingTotalRow);
    customerWs.mergeCells('A' + workingTotalRow + ':C' + workingTotalRow);
    for (var tc = 1; tc <= 8; tc++) { clearValue(customerWs.getCell(drawingTotalRow,tc)); clearValue(customerWs.getCell(workingTotalRow,tc)); }
    setValue(customerWs.getCell('A' + drawingTotalRow), 'TOTAL ORDER DRAWING WEIGHT (kg)');
    setValue(customerWs.getCell('D' + drawingTotalRow), assembly.totalOrderWeight != null ?
      { formula: 'SUMPRODUCT(D14:D' + lastCustomer + ',E14:E' + lastCustomer + ')', result: assembly.totalOrderWeight } : assembly.totalOrderWeight);
    if (assembly.totalOrderWeight != null) customerWs.getCell('D' + drawingTotalRow).numFmt = '0.00';
    setValue(customerWs.getCell('A' + workingTotalRow), 'TOTAL ORDER RAW MATERIAL WORKING WEIGHT (kg)');
    setValue(customerWs.getCell('D' + workingTotalRow), assembly.totalWorkingWeight != null ?
      { formula: "SUMPRODUCT('2 MAIN'!H7:H" + lastMain + ',E14:E' + lastCustomer + ')', result: assembly.totalWorkingWeight } : assembly.totalWorkingWeight);
    if (assembly.totalWorkingWeight != null) customerWs.getCell('D' + workingTotalRow).numFmt = '0.00';
    [[21,details.priceBasis],[22,details.finish],[23,details.exclusions],[24,details.material],[25,details.payment],[26,details.delivery],[27,details.validTill || details.validityText]].forEach(function (x) { setValue(customerWs.getCell('C' + (x[0] + customerDelta)), x[1]); });
    setValue(mainWs.getCell('B2'), multi ? '2 MAIN - ASSEMBLY BREAKDOWN | PRICING NOT CALCULATED' : '2 MAIN - CONSOLIDATED ASSEMBLY | PRICING NOT CALCULATED');
    mainWs.eachRow({ includeEmpty: true }, function (row, rowNo) { row.eachCell({ includeEmpty: true }, function (cell) {
      if (cell.type === ExcelJS.ValueType.Formula || (rowNo >= 7 && rowNo <= 11 + mainDelta) || (rowNo >= 14 + mainDelta && rowNo <= 19 + mainDelta) || (rowNo === 6 && typeof cell.value !== 'string')) clearValue(cell);
    }); });
    var projectName = String(details.project || mainMeta.title || mainMeta.project || mainMeta.drgNo || '');
    if (multi) ['No.', 'Project', 'Drawing No.', 'Description', 'Order qty', 'Drawing kg / pc', 'RM kg / pc', 'Qty / set'].forEach(function (label, i) { setValue(mainWs.getCell(6, i + 2), label); });
    items.forEach(function (item, i) {
      var row = mainWs.getRow(7 + i);
      [[2,i + 1],[3,projectName],[4,item.drawingNo],[5,item.partName],[7,item.drawingWeight],[8,item.workingWeight]].forEach(function (x) { setValue(row.getCell(x[0]),x[1]); });
      if (multi) setValue(row.getCell(9), item.assemblyQtyPerSet);
      row.getCell(7).numFmt = row.getCell(8).numFmt = '0.00';
    });
    var mainTotalRow = 10 + mainDelta, qtyRange = 'F7:F' + lastMain, allQty = 'COUNT(' + qtyRange + ')=' + items.length;
    setValue(mainWs.getCell('E' + mainTotalRow), 'TOTAL ORDER DRAWING WEIGHT (kg)');
    setValue(mainWs.getCell('F' + mainTotalRow), { formula: multi ? 'IF(' + allQty + ',SUM(' + qtyRange + '),"")' : 'IF(ISNUMBER(F7),F7,"")' });
    ['G', 'H'].forEach(function (col) {
      var cell = mainWs.getCell(col + mainTotalRow);
      var range = col + '7:' + col + lastMain;
      setValue(cell, { formula: multi ? 'IF(AND(' + allQty + ',COUNT(' + range + ')=' + items.length + '),SUMPRODUCT(' + qtyRange + ',' + range + '),"")' : 'IF(COUNT(F7,' + col + '7)=2,F7*' + col + '7,"")' }); cell.numFmt = '0.00';
    });
  }
  function addSegregationSheet(wb, oldBom, input, data, sheetName, references) {
    var assembly = data.assembly, bomItems = data.bomItems, boughtItems = data.boughtItems;
    var qtyById = data.qtyById, rmWeightByLine = data.rmWeightByLine, bomRmWeightSum = data.bomRmWeightSum;
    var hasBomRmWeight = assembly.workingWeight != null, allBomRmWeightsCalculated = assembly.workingWeightComplete;
    var state = input.state, mainMeta = state.main && state.main.parsed && state.main.parsed.meta || state.restored || {};
    var ws = wb.addWorksheet(sheetName, { views: [{ state: 'frozen', xSplit: 3, ySplit: 5, topLeftCell: 'D6', activeCell: 'D6', zoomScale: 100 }], pageSetup: JSON.parse(JSON.stringify(oldBom.pageSetup || {})) });
    for (var col = 1; col <= oldBom.columnCount; col++) if (oldBom.getColumn(col).width) ws.getColumn(col).width = oldBom.getColumn(col).width;
    var sourceRows = { 1:1, 2:2, 3:3, 4:4, 5:5, 6:6, 75:75, 76:76, 77:77 };
    function addTemplateRow(sourceNo, values) {
      var src = oldBom.getRow(sourceNo), row = ws.addRow(new Array(22).fill(null));
      if (src.height) row.height = src.height;
      for (var c = 1; c <= 22; c++) row.getCell(c).style = JSON.parse(JSON.stringify(src.getCell(c).style || {}));
      Object.keys(values || {}).forEach(function (key) { setValue(row.getCell(Number(key)), values[key]); });
      return row.number;
    }
    var title = sheetName + ' - PART WORKING SHEET | BOM, bought-outs and process sections';
    addTemplateRow(1, { 2:title }); addTemplateRow(2, { 2:'Fill the yellow cells to complete the costing. Rates in other cells come from the Base Price Master.' });
    addTemplateRow(3, {}); var bomHead = addTemplateRow(4, { 2:'A. BOM | HT-coded parts and plate descriptions' });
    var bomHeader = addTemplateRow(5, Object.fromEntries(Array.from({ length: 22 }, function (_, i) { var cell = oldBom.getCell(5, i + 1); return [i + 1, cell.type === ExcelJS.ValueType.Formula ? null : cell.value]; })));
    var rates = input.rates || (window.BASE_PRICE && window.BASE_PRICE.values) || {};
    var RT = input.ratesRef || {}, DENSITY = drawingCore.DENS;
    var near = function (a, b) { return a == null || b == null ? a == b : Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b)); };
    var first = ws.rowCount + 1, rmCostSum = 0, scrapSum = 0, scrapValueSum = 0, netSum = 0, otherParts = [], rowInfo = [];
    // Column W: raw-material group of each row. 2 MAIN reads it (SUMIFS) to split this sheet's RM weight and cost into the
    // plate / square tube / rectangular tube / rod-bar blocks.
    ws.getColumn('W').width = 16;
    var catHead = ws.getCell('W' + bomHeader); catHead.value = 'MAIN CATEGORY'; catHead.style = JSON.parse(JSON.stringify(ws.getCell('V' + bomHeader).style || {}));
    // Column X: BEND / ROLL marker. 2 MAIN prices bending / rolling from the drawing weight (N) of the rows marked here.
    ws.getColumn('X').width = 12;
    var bendHead = ws.getCell('X' + bomHeader); bendHead.value = 'BEND / ROLL'; bendHead.style = JSON.parse(JSON.stringify(ws.getCell('V' + bomHeader).style || {}));
    // Every calculated cell below is a live Excel formula (inputs are the plain cells G-M and the RATES sheet), so a
    // thickness, size, quantity or rate corrected by hand flows through to the totals. The JS value is passed as the
    // cached result; if a formula could not reproduce the app's own figure the value is written instead.
    bomItems.forEach(function (line, i) {
      var isPdfLine = line.src === 'main' || line.src === 'sub-bom';
      var pdfType = line.pdfType || (isPdfLine ? line.type : '');
      var pdfGrade = quoteGrade(line) || gradeText(mainMeta.material);
      var wt = pdfDrawingWeight(line), qty = qtyById[line.id], rmValues = rmWeightByLine[line.id] || {}, rmPc = rmValues.perPiece, rmTotal = rmValues.total;
      var rmRate = calculateRmRate(line, input.rates);
      var tube = drawingCore.rectangularTube(line);
      var isPlateRow = !tube && (line.kind === 'PLATE' || line.type === 'PLATE' || isBomPlateDescription(line));
      var blank = isPlateRow ? plateBlank(line) : line;
      var G = tube ? tube.thk : blank.thk, H = tube ? tube.a : blank.l, I = tube ? tube.b : blank.b, J = tube ? tube.length : line.tubeLg;
      var r = addTemplateRow(6, { 2:i + 1, 3:String(line.partNo || ''), 4:quoteDescription(line, mainMeta), 5:String(pdfType || ''), 6:String(pdfGrade || ''), 7:G, 8:H, 9:I, 10:J, 11:assembly.cuttingAllowance, 12:qty, 13:wt });
      var category = rmCategory(line, tube, isPlateRow), catCell = ws.getCell('W' + r);
      catCell.value = category; catCell.style = JSON.parse(JSON.stringify(ws.getCell('V' + r).style || {}));
      if (category === MAIN_CATEGORY.OTHER) otherParts.push(String(line.partNo || line.desc || 'row ' + (i + 1)));
      var bend = bendRollOf(line), bendCell = ws.getCell('X' + r);
      bendCell.style = JSON.parse(JSON.stringify(ws.getCell('V' + r).style || {}));
      if (bend) bendCell.value = bend;
      bendCell.dataValidation = { type: 'list', allowBlank: true, formulae: ['"BEND,ROLL"'], showErrorMessage: true, errorTitle: 'BEND / ROLL', error: 'Choose BEND, ROLL or leave the cell empty.' };
      rowInfo.push({ cat: category, bend: bend });
      var f = function (col, formula, result) { var cell = ws.getCell(col + r); setValue(cell, { formula: formula, result: result == null ? undefined : result }); cell.numFmt = '0.00'; };
      // K  cutting allowance, linked to RATES
      if (RT.R_CA) setValue(ws.getCell('K' + r), { formula: RT.R_CA, result: assembly.cuttingAllowance });
      // N  drawing weight total = M x L
      f('N', 'IF(ISNUMBER(M' + r + '),M' + r + '*L' + r + ',"")', wt == null ? null : wt * qty);
      // O  RM weight per piece. Plate: (L+CA) x (B+CA) x THK x density.  SHS/RHS tube: (2a+2b-4t) x (length+CA) x t x density.
      //    Never below the drawing weight per piece (M): MAX(calculated blank, M).
      var num = function (v) { var n = Number(v); return v !== '' && v != null && Number.isFinite(n) ? n : null; };
      var g = num(G), h = num(H), b = num(I), j = num(J), ca = Number(assembly.cuttingAllowance);
      var dens = RT.DENS || DENSITY;
      var rmFormula = null, rmCheck = null;
      if (tube) {
        rmFormula = 'IF(COUNT(G' + r + ':J' + r + ')=4,MAX((2*H' + r + '+2*I' + r + '-4*G' + r + ')*(J' + r + '+K' + r + ')*G' + r + '*' + dens + '/1000000,N(M' + r + ')),"")';
        rmCheck = g != null && h != null && b != null && j != null ? Math.max((2 * h + 2 * b - 4 * g) * (j + ca) * g * DENSITY / 1e6, Number(wt) || 0) : null;
      } else if (isPlateRow) {
        rmFormula = 'IF(COUNT(G' + r + ':I' + r + ')=3,MAX((H' + r + '+K' + r + ')*(I' + r + '+K' + r + ')*G' + r + '*' + dens + '/1000000,N(M' + r + ')),"")';
        rmCheck = g != null && h != null && b != null ? Math.max((h + ca) * (b + ca) * g * DENSITY / 1e6, Number(wt) || 0) : null;
      }
      var plainRm = function () { var cell = ws.getCell('O' + r); setValue(cell, rmPc); if (rmPc != null) cell.numFmt = '0.00'; };
      if (rmFormula && near(rmCheck, rmPc == null ? null : rmPc)) f('O', rmFormula, rmPc);
      else plainRm();
      // P  RM weight total = O x L
      var oIsFormula = !!(rmFormula && near(rmCheck, rmPc == null ? null : rmPc));
      if (oIsFormula || rmPc == null) f('P', 'IF(ISNUMBER(O' + r + '),O' + r + '*L' + r + ',"")', rmTotal);
      else { setValue(ws.getCell('P' + r), rmTotal); ws.getCell('P' + r).numFmt = '0.00'; }
      // Q  RM rate (Rs/kg) = plate/tube/section master rate + vehicle, linked to RATES. Manual / master-override rates stay as values.
      var rateFormula = null, key = rmRateKey(line), manual = (line.rateSrc === 'user' || line.rateSrc === 'excel');
      if (!manual && key && RT[key] && RT.R_VEH) {
        var basic = (key === 'R_PL_T' || key === 'R_PL_K') && RT.R_PL_T && RT.R_PL_K ? 'IF(G' + r + '<=10,' + RT.R_PL_T + ',' + RT.R_PL_K + ')' : RT[key];
        var want = Number(rates[key === 'R_PL_T' || key === 'R_PL_K' ? (g != null && g <= 10 ? 'R_PL_T' : 'R_PL_K') : key]) + Number(rates.R_VEH);
        if (rmRate != null && Number.isFinite(want) && near(want, rmRate) && (basic.indexOf('G') < 0 || g != null)) rateFormula = basic + '+' + RT.R_VEH;
      }
      if (rateFormula) f('Q', rateFormula, rmRate);
      else if (rmRate != null) { setValue(ws.getCell('Q' + r), rmRate); ws.getCell('Q' + r).numFmt = '0.00'; }
      // R RM cost = P x Q;  S scrap weight = P - N;  T scrap value = S x recovery x scrap rate;  U net RM cost = R - T
      var drawingTotal = wt == null ? null : wt * qty;
      var cost = rmTotal != null && rmRate != null ? rmTotal * rmRate : null;
      var scrapWt = rmTotal != null && drawingTotal != null ? (tube ? rmTotal - drawingTotal : Math.max(rmTotal - drawingTotal, 0)) : null;
      var scrapRec = rateOf('R_SCRAPREC'), scrapRate = rateOf('R_SCRAP');
      var scrapValue = scrapWt != null && scrapRec != null && scrapRate != null ? scrapWt * scrapRec * scrapRate : null;
      var net = cost != null && scrapValue != null ? cost - scrapValue : null;
      f('R', 'IF(COUNT(P' + r + ',Q' + r + ')=2,P' + r + '*Q' + r + ',"")', cost);
      f('S', tube ? 'IF(COUNT(N' + r + ',P' + r + ')=2,P' + r + '-N' + r + ',"")' : 'IF(COUNT(N' + r + ',P' + r + ')=2,MAX(P' + r + '-N' + r + ',0),"")', scrapWt);
      if (scrapRec != null && scrapRate != null) {
        f('T', 'IF(ISNUMBER(S' + r + '),S' + r + '*' + (RT.R_SCRAPREC || scrapRec) + '*' + (RT.R_SCRAP || scrapRate) + ',"")', scrapValue);
        f('U', 'IF(COUNT(R' + r + ',T' + r + ')=2,R' + r + '-T' + r + ',"")', net);
      }
      Object.assign(rowInfo[rowInfo.length - 1], { w: rmTotal, dw: drawingTotal, cost: cost, scrapValue: scrapValue, net: net });
      if (cost != null) rmCostSum += cost; if (scrapWt != null) scrapSum += scrapWt; if (scrapValue != null) scrapValueSum += scrapValue; if (net != null) netSum += net;
    });
    var last = ws.rowCount, bomCount = bomItems.length;
    var bomWeightSum = 0, hasBomWeight = false;
    bomItems.forEach(function (line) { var wt = pdfDrawingWeight(line); if (wt != null) { bomWeightSum += wt * (qtyById[line.id] || 1); hasBomWeight = true; } });
    // One combined TOTAL row: each total sits directly under its own column and is a SUM of the rows above it.
    var rmWeightTotalRow = addTemplateRow(71, { 4:'TOTAL' + (allBomRmWeightsCalculated ? '' : ' (PARTIAL)') });
    if (bomCount) {
      var sumCol = function (col, result) { var cell = ws.getCell(col + rmWeightTotalRow); setValue(cell, { formula: 'SUM(' + col + first + ':' + col + last + ')', result: result }); cell.numFmt = '0.00'; };
      sumCol('N', hasBomWeight ? bomWeightSum : 0); sumCol('P', hasBomRmWeight ? bomRmWeightSum : 0); sumCol('R', rmCostSum); sumCol('S', scrapSum); sumCol('T', scrapValueSum);
      // Net RM cost total = SUM of the NET RM COST of every BOM row; a row without a value yet counts as 0. 2 MAIN column X
      // (A. TOTAL RM COST, net of scrap) reads this cell. The TOTAL / TOTAL (PARTIAL) label shows whether every row is priced.
      sumCol('U', netSum);
      setValue(ws.getCell('D' + rmWeightTotalRow), { formula: 'IF(COUNT(P' + first + ':P' + last + ')=' + bomCount + ',"TOTAL","TOTAL (PARTIAL)")', result: 'TOTAL' + (allBomRmWeightsCalculated ? '' : ' (PARTIAL)') });
    }
    var netRows = { length: bomItems.filter(function (l) { var rv = rmWeightByLine[l.id] || {}, w = pdfDrawingWeight(l); return rv.total != null && w != null && calculateRmRate(l, input.rates) != null; }).length };
    addTemplateRow(3, {}); var bopHead = addTemplateRow(75, { 2:'B. BOUGHT-OUT PARTS | All other coded items' });
    addTemplateRow(76, Object.fromEntries(Array.from({ length: 22 }, function (_, i) { var cell = oldBom.getCell(76, i + 1); return [i + 1, cell.type === ExcelJS.ValueType.Formula ? null : cell.value]; })));
    var bopStart = ws.rowCount + 1;
    var boughtRows = [], boughtSum = 0, boughtComplete = true;
    boughtItems.forEach(function (line, i) {
      var qty = qtyById[line.id], rate = null;
      if ((line.rateSrc === 'user' || line.rateSrc === 'excel') && line.rate != null && line.rate !== '') rate = Number(line.rate);
      else if (typeof RFQ_MASTERS !== 'undefined') {
        var match = RFQ_MASTERS.recommendRate('', Object.assign({}, line, { kind: 'BOP' }));
        if (match.ref && !match.weak) rate = match.rate;
      }
      var known = Number.isFinite(rate) && rate >= 0;
      var r = addTemplateRow(77, { 2:i + 1, 3:String(line.partNo || ''), 4:quoteDescription(line, mainMeta), 12:qty, 17:known ? rate : null });
      if (known) ws.getCell('Q' + r).fill = { type: 'pattern', pattern: 'none' };
      setValue(ws.getCell('U' + r), { formula: 'IF(ISNUMBER(Q' + r + '),L' + r + '*Q' + r + ',"")', result: known ? qty * rate : undefined });
      ws.getCell('Q' + r).numFmt = ws.getCell('U' + r).numFmt = '0.00';
      boughtRows.push(r);
      if (known) boughtSum += qty * rate;
      else boughtComplete = false;
    });
    var boughtTotalRow = null;
    if (boughtItems.length) {
      // Same rule as the net RM total: TOTAL B adds up the items that have a rate (an unpriced item counts as 0), and
      // 2 MAIN column AI (B. BOUGHT-OUT) reads it. The label says TOTAL B (PARTIAL) while any item still has no rate.
      var bRange = 'U' + boughtRows[0] + ':U' + boughtRows[boughtRows.length - 1];
      boughtTotalRow = addTemplateRow(71, {});
      setValue(ws.getCell('Q' + boughtTotalRow), { formula: 'IF(COUNT(' + bRange + ')=' + boughtRows.length + ',"TOTAL B","TOTAL B (PARTIAL)")', result: boughtComplete ? 'TOTAL B' : 'TOTAL B (PARTIAL)' });
      fx('U' + boughtTotalRow, 'SUM(' + bRange + ')', boughtSum);
    }

    // ---- C-F: process sections, laid out as in the sample working sheet ----
    var NUMF = '0.00';
    function rateOf(key) { var v = rates[key]; if (v === undefined || v === null || v === '') return null; v = Number(v); return Number.isFinite(v) ? v : null; }
    function headerOf(srcRow) { return Object.fromEntries(Array.from({ length: 22 }, function (_, i) { var cell = oldBom.getCell(srcRow, i + 1); return [i + 1, cell.type === ExcelJS.ValueType.Formula ? null : cell.value]; })); }
    function sectionHead(titleSrc, headSrc, titleText) {
      addTemplateRow(3, {});
      var r = addTemplateRow(titleSrc, { 2:titleText }); ws.mergeCells('B' + r + ':V' + r);
      addTemplateRow(headSrc, headerOf(headSrc));
    }
    function fx(addr, formula, result) { var cell = ws.getCell(addr); setValue(cell, { formula: formula, result: result }); cell.numFmt = '0.00'; }
    function totalWhenComplete(rows, col) {
      var range = col + rows[0] + ':' + col + rows[rows.length - 1];
      return 'IF(COUNT(' + range + ')=' + rows.length + ',SUM(' + range + '),"")';
    }
    function numCell(addr, v) { var cell = ws.getCell(addr); if (v != null) { setValue(cell, v); cell.numFmt = NUMF; } }
    function findings(line, re) { return (line.operationFindings || []).filter(function (f) { return re.test(f.process); }).map(function (f) { return f.evidence; }).filter(Boolean).join(' · '); }
    function qtyOf(line) { return qtyById[line.id] || 1; }
    var cutLines = bomItems.filter(function (line) {
      var cut = drawingCore.plasmaCut(line);
      if (cut.profile || cut.cutMm != null) return true;
      var kind = (line.kindLocked && line.kind) || line.type || line.kind;
      var nonPlate = /^(?:TUBE|SECTION|BAR|ASSY)$/.test(kind);
      if (!nonPlate && /^DXF\s/i.test(line.plasmaNote || '')) return true;
      return (line.operationFindings || []).some(function (finding) {
        if (!/cutting/i.test(finding.process)) return false;
        var genericEdgeNote = /^PROFILE\s+CUT\s+EDGES\s+TO\s+BE\s+DRESSED/i.test(finding.evidence || '');
        return !genericEdgeNote || !nonPlate;
      });
    });
    var machineRows = [];
    bomItems.forEach(function (l) {
      var found = (l.operationFindings || []).filter(function (f) { return /machining/i.test(f.process); });
      if (found.length) found.forEach(function (f) { machineRows.push({ line: l, evidence: String(f.evidence || 'Machining feature found') }); });
      else if (Number(l.machiningLengthMm) > 0) machineRows.push({ line: l, evidence: 'Machining path / depth' });
    });
    var cutSum0 = 0, cutTotalRow = null, cutComplete = true, machTotalRow = null, finishTotalRow = null;

    // R_CUT is in Rs/m/mm. The rate shown on each row is in Rs/m.
    {
      sectionHead(94, 95, 'C. PLASMA CUTTING  |  outer perimeter + sum of hole diameters');
      var cutHeader = ws.lastRow;
      setValue(cutHeader.getCell('H'), 'THK (mm)');
      setValue(cutHeader.getCell('K'), 'RATE (Rs/m)');
      ['E', 'F', 'G', 'J', 'K', 'L'].forEach(function (col) {
        var column = ws.getColumn(col);
        column.width = Math.max(column.width || 0, 14);
      });
      var cutRows = [], cutSum = 0, rCut = rateOf('R_CUT'), cutFormat = '0.000###';
      cutLines.forEach(function (line, i) {
        var cut = drawingCore.plasmaCut(line), profile = cut.profile, q = qtyOf(line);
        var perPc = cut.cutMm == null ? null : cut.cutMm / 1000, thk = plateBlank(line).thk;
        var outer = profile ? profile.outerMm / 1000 : null;
        var holes = profile && !profile.unresolvedCount ? profile.holesMm / 1000 : null;
        var source = profile && profile.sourceType === 'PDF' ? 'PDF flat profile, p. ' + profile.page : 'DXF';
        var evidence = profile ? source + ': ' + profile.holeCount + ' round hole(s)' + (profile.otherCount ? ' + ' + profile.otherCount + ' slot/other cut-out(s) by equivalent diameter' : '') :
          (perPc != null ? 'Recorded cut length; outer and holes not itemized' : (line.plasmaNote || 'No DXF profile for this part'));
        if (profile && profile.unresolvedCount) evidence += '. Verify ' + profile.unresolvedCount + ' unresolved contour(s) and enter HOLES.';
        else if (perPc == null) evidence = evidence.replace(/\.$/, '') + '. Enter verified OUTER and HOLES (0 if none).';
        if (!thk) evidence += ' Enter THK to calculate cost.';
        var r = addTemplateRow(96, { 2:i + 1, 3:String(line.partNo || ''), 4:evidence, 5:outer, 6:holes, 8:thk, 9:q });
        var cutRow = ws.getRow(r), evidenceCell = cutRow.getCell('D');
        evidenceCell.alignment = Object.assign({}, evidenceCell.alignment, { wrapText: true });
        var textWidth = Math.floor(ws.getColumn('D').width * 0.8);
        cutRow.height = Math.max(cutRow.height || 15, 15 * Math.ceil(evidence.length / textWidth) + 4);
        var length = perPc == null ? undefined : perPc * q;
        var rate = thk && rCut != null ? thk * rCut : undefined;
        var cost = length != null && rate != null ? length * rate : undefined;
        var fallback = !profile && perPc != null ? perPc : '""';
        fx('G' + r, 'IF(AND(COUNT(E' + r + ':F' + r + ')=2,E' + r + '>0,F' + r + '>=0),E' + r + '+F' + r + ',' + fallback + ')', perPc == null ? undefined : perPc);
        fx('J' + r, 'IF(AND(COUNT(G' + r + ',I' + r + ')=2,G' + r + '>0,I' + r + '>0),G' + r + '*I' + r + ',"")', length);
        if (rCut != null) fx('K' + r, 'IF(AND(ISNUMBER(H' + r + '),H' + r + '>0),H' + r + '*' + (RT.R_CUT || rCut) + ',"")', rate);
        fx('L' + r, 'IF(COUNT(J' + r + ':K' + r + ')=2,J' + r + '*K' + r + ',"")', cost);
        ['E', 'F', 'G', 'J', 'K', 'L'].forEach(function (col) {
          var cell = ws.getCell(col + r);
          if (col !== 'K' && col !== 'L') cell.numFmt = cutFormat;
          cell.alignment = Object.assign({}, cell.alignment, { wrapText: false, shrinkToFit: true });
        });
        cutRows.push(r);
        if (cost == null) cutComplete = false;
        else cutSum += cost;
      });
      cutSum0 = cutSum;
      if (!cutLines.length) addTemplateRow(96, {});
      cutTotalRow = addTemplateRow(71, { 11:'TOTAL C' });
      if (cutRows.length) fx('L' + cutTotalRow, totalWhenComplete(cutRows, 'L'), cutComplete ? cutSum : undefined);
      else numCell('L' + cutTotalRow, 0);
    }

    // D. WELDING is not worked on this sheet: 2 MAIN prices it as drawing weight x W_KG.

    // E. MACHINING (VMC): features are listed; time and cost need an approved rule, so cost stays blank.
    {
      sectionHead(235, 236, 'E. MACHINING (VMC)  |  features found on the drawing; machining time rule / rate not in Base Price Master, so cost is left blank');
      machineRows.forEach(function (item, i) {
        var line = item.line, feature = item.evidence, mc = (feature.match(/(?:\b(\d+)\s*[x\u00d7]\s*(?:\u00d8|DIA\.?\s*)(\d+(?:\.\d+)?)|\b(\d+)\s*(?:HOLES?)\s*(?:\u00d8|DIA\.?\s*)(\d+(?:\.\d+)?))/i) || []), count = mc[1] || mc[3], dia = mc[2] || mc[4];
        if (Number(line.machiningLengthMm) > 0) feature += ' · path/depth ' + Number(line.machiningLengthMm).toLocaleString('en-IN') + ' mm';
        addTemplateRow(237, { 2:i + 1, 3:String(line.partNo || ''), 4:feature, 5:dia ? Number(dia) : null, 6:count ? Number(count) : null, 7:qtyOf(line), 8:line.l, 9:line.b });
      });
      var machBlank = null; if (!machineRows.length) machBlank = addTemplateRow(237, {});
      machTotalRow = addTemplateRow(71, { 15:'TOTAL E' });
      if (machBlank) fx('P' + machTotalRow, 'SUM(P' + machBlank + ':P' + machBlank + ')', 0);
    }

    sectionHead(249, 250, 'F. SHOT BLAST + PAINT  |  enter quantity for each operation (0 if unused)');
    var rb = addTemplateRow(251, { 2:1, 3:'Shot blasting (kg)', 17:rateOf('R_BLAST') });
    var rp = addTemplateRow(251, { 2:2, 3:'Painting (area / weight)', 17:rateOf('R_PAINT') });
    [[rb, 'R_BLAST'], [rp, 'R_PAINT']].forEach(function (x) { if (RT[x[1]] && rateOf(x[1]) != null) setValue(ws.getCell('Q' + x[0]), { formula: RT[x[1]], result: rateOf(x[1]) }); });
    [rb, rp].forEach(function (r) {
      ws.mergeCells('C' + r + ':L' + r);
      fx('U' + r, 'IF(ISNUMBER(M' + r + '),IF(M' + r + '=0,0,IF(ISNUMBER(Q' + r + '),M' + r + '*Q' + r + ',"")),"")');
    });
    finishTotalRow = addTemplateRow(71, { 17:'TOTAL F' });
    fx('U' + finishTotalRow, totalWhenComplete([rb, rp], 'U'));

    // PART COST = A + B + C + E + F (welding D is priced on 2 MAIN). Shown only when every section is fully priced.
    addTemplateRow(3, {});
    var partParts = ['L' + cutTotalRow, 'P' + machTotalRow, 'U' + finishTotalRow];
    if (bomItems.length) partParts.push('U' + rmWeightTotalRow);
    if (boughtTotalRow) partParts.push('U' + boughtTotalRow);
    var partComplete = netRows.length === bomItems.length && cutComplete && !machineRows.length;
    var costLabel = references.length ? 'COST OF COMPONENTS ON THIS SHEET (see sub-assembly worksheets below)' : 'PART COST = A + B + C + E + F (welding is priced in 2 MAIN; before mark-ups and transport)';
    var partRow = addTemplateRow(255, { 2:costLabel + (partComplete ? '' : '  |  Pending fabrication pricing') });
    ws.mergeCells('B' + partRow + ':T' + partRow);
    // Live: the total and the "pending" note both follow the section totals, so they update as yellow cells are filled.
    var partRefs = partParts.join(',');
    fx('U' + partRow, 'IF(COUNT(' + partRefs + ')=' + partParts.length + ',SUM(' + partRefs + '),"")');
    setValue(ws.getCell('B' + partRow), { formula: '"' + costLabel.replace(/"/g, '""') + '"&IF(ISNUMBER(U' + partRow + '),"","  |  Pending fabrication pricing")', result: costLabel + (partComplete ? '' : '  |  Pending fabrication pricing') });
    ws.mergeCells('B1:V1'); ws.mergeCells('B2:V2'); ws.mergeCells('B4:V4'); ws.mergeCells('B' + bopHead + ':V' + bopHead);
    for (var br = bopStart; br < bopStart + boughtItems.length; br++) ws.mergeCells('D' + br + ':K' + br);
    references.forEach(function (ref) {
      var r = addTemplateRow(3, { 2:'Sub-assembly ' + ref.group.drawing.partNo + ' · quantity per parent ' + ref.line.qty + ' · see worksheet ' + ref.group.sheetName });
      ws.mergeCells('B' + r + ':V' + r);
    });
    function cutRows0() { return cutLines.length ? (cutComplete ? cutSum0 : undefined) : 0; }
    return { sheetName: sheetName, totalRow: rmWeightTotalRow, drawingTotal: hasBomWeight ? bomWeightSum : null, rmTotal: hasBomRmWeight ? bomRmWeightSum : null,
      bomFirst: first, bomLast: last, bomCount: bomCount, rowInfo: rowInfo,
      cached: { cut: cutRows0(), mach: machineRows.length ? undefined : 0, bought: boughtItems.length ? boughtSum : 0,
        scrapValue: rowInfo.every(function (x) { return x.scrapValue != null; }) ? scrapValueSum : undefined, net: netSum,
        weight: allBomRmWeightsCalculated && hasBomRmWeight ? bomRmWeightSum : undefined }, otherParts: otherParts, boughtTotalRow: boughtTotalRow, cutTotalRow: cutTotalRow,
      machTotalRow: machTotalRow, finishTotalRow: finishTotalRow, partRow: partRow, weldRefRate: RT.W_KG || null, weldRefValue: rateOf('W_KG'), hasReferences: references.length > 0,
      rateRefs: Object.fromEntries(MAIN_RATE_KEYS.map(function (k) { return [k, RT[k]]; })), rateValues: Object.fromEntries(MAIN_RATE_KEYS.map(function (k) { return [k, rateOf(k)]; })),
      referenceNames: references.map(function (ref) { return ref.group.drawing.partNo; }) };
  }
  async function build(input) {
    input = Object.assign({}, input || {});
    var priceMaster = input.basePrice || window.BASE_PRICE;
    if (priceMaster && typeof priceMaster.getValue === 'function') {
      if (typeof priceMaster.reload === 'function') await priceMaster.reload();
      input.ca = priceMaster.getValue('R_CA');
      input.rates = Object.assign({}, priceMaster.values);}
    var report = diagnose(input); if (!report.ready) { var e = new Error(report.errors.join(' ')); e.report = report; throw e; }
    var response = await fetch(TEMPLATE, { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) throw new Error('The quotation output layout is missing.');
    var wb = new ExcelJS.Workbook(); await wb.xlsx.load(await response.arrayBuffer());
    return buildSegregation(wb, input);
    var keep = ['1 CUSTOMER QUOTE', '2 MAIN', '03 HE17000009647'];
    wb.worksheets.slice().forEach(function (ws) { if (keep.indexOf(ws.name) < 0) wb.removeWorksheet(ws.id); });
    keep.forEach(function (name) { if (!wb.getWorksheet(name)) throw new Error('Output layout sheet missing: ' + name); });
    wb.definedNames.removeAllNames();
    wb.creator = 'Quotation Generation Website'; wb.lastModifiedBy = input.details.generatedBy || 'Quotation team'; wb.subject = 'Generated customer quotation'; wb.title = 'Customer quotation';
    var customerWs = wb.getWorksheet('1 CUSTOMER QUOTE'), mainWs = wb.getWorksheet('2 MAIN'), bomWs = wb.getWorksheet('03 HE17000009647');
    var details = input.details, state = input.state, comp = input.computed, totals = comp.totals, root = state.lines.filter(function (l) { return !l.parentId; })[0] || {}, mainMeta = state.main && state.main.parsed.meta || state.restored || {}, company = window.QUOTE_COMPANY || {}, assembly = summarizeAssembly(input);
    var priceSnapshot = state.basePriceSnapshot && state.basePriceSnapshot.values || {};
    var priceValues = input.basePrice.rows.reduce(function (a,r) { a[r.parameterName] = Object.prototype.hasOwnProperty.call(priceSnapshot,r.parameterName) ? Number(priceSnapshot[r.parameterName]) : Number(r.rate); return a; }, {});
    var bp = priceValues;
    var quoteNo = details.number, title = details.subject || mainMeta.title || 'Manufactured parts as per drawings';
    setValue(mainWs.getCell('B2'), '2 MAIN - QUOTE BREAK UP | ' + (details.project || mainMeta.title || 'Project') + ' | ' + quoteNo);
    setValue(bomWs.getCell('B1'), safeSheetName(mainMeta.drgNo || root.partNo || quoteNo) + ' - ASSEMBLY WORKING SHEET | ' + (mainMeta.drgNo || root.partNo || quoteNo));
    setValue(bomWs.getCell('B2'), 'Technical inputs and costs are from this quotation only. Rates are governed by the approved Base Price Master.');
    // Populate the letterhead only from application configuration, never from the reference workbook.
    setValue(customerWs.getCell('A1'), company.name);
    setValue(customerWs.getCell('A2'), [company.address, company.gstin ? 'GSTIN: ' + company.gstin : ''].filter(Boolean).join(' | '));
    setValue(customerWs.getCell('E29'), 'For ' + (company.name || ''));
    setValue(customerWs.getCell('E33'), company.signatory || 'Authorised Signatory');
    // Clear sample customer-specific cells while retaining layout and styles.
    [14,15,16].forEach(function (r) { for (var c = 1; c <= 8; c++) clearValue(customerWs.getCell(r,c)); });
    setValue(customerWs.getCell('A6'), 'To,'); setValue(customerWs.getCell('A7'), details.customerName);
    setValue(customerWs.getCell('A8'), details.address);
    setValue(customerWs.getCell('A9'), [details.city,details.state,details.pin,details.country].filter(Boolean).join(', '));
    setValue(customerWs.getCell('G6'), quoteNo); setValue(customerWs.getCell('G7'), details.date ? new Date(details.date + 'T00:00:00') : new Date());
    setValue(customerWs.getCell('G8'), details.validTill ? new Date(details.validTill + 'T00:00:00') : '');
    setValue(customerWs.getCell('G9'), [details.currency,details.priceBasis].filter(Boolean).join(' / '));
    setValue(customerWs.getCell('A10'), [details.gstin ? 'GSTIN: ' + details.gstin : '', details.contact ? 'Contact: ' + details.contact : '', details.phone, details.email].filter(Boolean).join(' | '));
    setValue(customerWs.getCell('A11'), 'Sub: ' + title + (details.enquiry ? ' | Customer ref: ' + details.enquiry : ''));
    // One customer-facing line represents the complete main assembly. Component
    // quantities and costs stay in the detailed working sheet.
    [14,15,16].forEach(function (r) { for (var c = 1; c <= 8; c++) clearValue(customerWs.getCell(r,c)); });
    var quoteTotalRow = 17, quoteRow = customerWs.getRow(14), quoteRemark = [details.remarks || '', assembly.remarks].filter(Boolean).join(' · ');
    [[1,1],[2,assembly.drawingNo],[3,assembly.partName],[4,assembly.drawingWeight],[5,assembly.customerQty],[6,assembly.finalUnitPrice],[7,assembly.totalAmount],[8,quoteRemark]].forEach(function (x) { setValue(quoteRow.getCell(x[0]),x[1]); });
    quoteRow.getCell(4).numFmt = '0.00'; quoteRow.getCell(6).numFmt = '#,##0.00'; quoteRow.getCell(7).numFmt = '#,##0.00';
    setValue(customerWs.getCell('A' + quoteTotalRow), 'TOTAL QUOTATION AMOUNT (excluding one-time charges)');
    setValue(customerWs.getCell('D' + quoteTotalRow), assembly.drawingWeight * assembly.customerQty); setValue(customerWs.getCell('G' + quoteTotalRow), assembly.totalAmount);
    var fixtureRow = quoteTotalRow + 1, grandRow = quoteTotalRow + 2;
    setValue(customerWs.getCell('A' + fixtureRow), 'One-time welding fixture / development charges');
    setValue(customerWs.getCell('G' + fixtureRow), details.fixtureCharge === '' || details.fixtureCharge == null ? null : Number(details.fixtureCharge));
    customerWs.mergeCells('A' + grandRow + ':F' + grandRow);
    customerWs.getCell('A' + grandRow).style = JSON.parse(JSON.stringify(customerWs.getCell('A' + quoteTotalRow).style || {}));
    customerWs.getCell('G' + grandRow).style = JSON.parse(JSON.stringify(customerWs.getCell('G' + quoteTotalRow).style || {}));
    setValue(customerWs.getCell('A' + grandRow), 'GRAND TOTAL INCLUDING ONE-TIME CHARGES');
    setValue(customerWs.getCell('G' + grandRow), assembly.totalAmount + assembly.fixtureCharge);
    var termsHeaderRow = grandRow + 1, termRows = [details.priceBasis, details.finish, details.exclusions, details.material, details.payment, details.delivery, details.validityText];
    termRows.forEach(function (value, i) { setValue(customerWs.getCell('C' + (termsHeaderRow + i + 1)), value); });
    // Remove the rate tables, not merely hide them; discard all named ranges and every formula.
    mainWs.spliceRows(22, 11);
    mainWs.eachRow({ includeEmpty: true }, function (row) { row.eachCell({ includeEmpty: true }, function (cell) { if (cell.type === ExcelJS.ValueType.Formula) cell.value = null; }); });
    // Preserve the worksheet headings and write a single assembly row from the actual quotation.
    // Clear only the costing rows and fixture-entry rows. Keep the fixture
    // column headings and the template's totals/terms labels intact.
    for (var mr = 7; mr <= 10; mr++) mainWs.getRow(mr).eachCell({ includeEmpty: true }, function (cell) { cell.value = null; });
    var lotQ = Number(totals.lot) || 1;
    // ---- 2 MAIN: one consolidated row for the main assembly ----
    var extra = 0, totalRowNo = 10;
    for (var fr = 14; fr <= 18; fr++) mainWs.getRow(fr).eachCell({ includeEmpty: true }, function (cell) { cell.value = null; });
    // rates shown in the sub-header (row 6) come from the saved Base Price Master
    [[25,bp.R_CUT],[26,bp.R_WELD],[27,bp.M1_R],[28,bp.R_PAINT],[29,bp.G_GRIND],[30,null],[31,bp.G_SET],[32,bp.G_HANDLE],[33,bp.G_FINISH],[34,bp.G_INSP],[37,bp.K_INV],[38,bp.K_CREDIT],[39,bp.K_OH],[40,bp.K_PROFIT],[41,bp.K_PF]].forEach(function (x) { setValue(mainWs.getRow(6).getCell(x[0]),x[1]); });
    var FMT = { w: '0.00', rate: '#,##0.00', money: '#,##0.00', pct: '0.0%', dw: '0.00;-0.00;"-"', dm: '#,##0.00;-#,##0.00;"-"' };
    function put(row, col, value, fmt) { var cell = row.getCell(col); setValue(cell, value); if (value != null && value !== '' && fmt) cell.numFmt = fmt; }
    function tubeShape(line) {
      var txt = String(line.desc || '') + ' ' + String(line.size || ''), m = txt.match(/(\d+(?:\.\d+)?)\s*[xX*]\s*(\d+(?:\.\d+)?)/);
      if (/\bRHS\b|RECT/i.test(txt)) return 'RECT'; if (/\bSHS\b|SQ/i.test(txt)) return 'SQ';
      return m && Number(m[1]) !== Number(m[2]) ? 'RECT' : 'SQ';
    }
    var BUCKET_COL = { PLATE: 11, SQ: 14, RECT: 17, ROD: 20 };
    var mk = { 37: bp.K_INV, 38: bp.K_CREDIT, 39: bp.K_OH, 40: bp.K_PROFIT, 41: bp.K_PF };
    var projectName = details.project || mainMeta.title || '';
    var row = mainWs.getRow(7), qty = assembly.customerQty, wt = assembly.drawingWeight || assembly.workingWeight;
    function putAssembly(col, value, fmt) { put(row, col, value, fmt); }
    var kindWeights = {}, kindCosts = {};
    assembly.bomComponents.forEach(function (line) {
      var c = comp.rows[line.id] || {}, q = Number(c.ext) || Number(line.qty) || 1;
      if (c.rmWt == null) return;
      var kind = line.kind === 'PLATE' ? 'PLATE' : line.kind === 'TUBE' ? tubeShape(line) : 'ROD', bc = BUCKET_COL[kind];
      if (!bc) return;
      kindWeights[bc] = (kindWeights[bc] || 0) + Number(c.rmWt) * q;
      kindCosts[bc] = (kindCosts[bc] || 0) + (Number(c.rmCost) || 0) * q;
    });
    putAssembly(2, 1); putAssembly(3, projectName); putAssembly(4, assembly.drawingNo); putAssembly(5, assembly.partName); putAssembly(6, qty, '0');
    putAssembly(7, wt, FMT.w); putAssembly(8, assembly.rawMaterialWeight, FMT.w);
    putAssembly(9, assembly.rawMaterialWeight ? wt / assembly.rawMaterialWeight : null, FMT.pct); putAssembly(10, assembly.scrapRecovery, FMT.money);
    [11,14,17,20].forEach(function (bc) {
      var bw = kindWeights[bc] || 0, cost = kindCosts[bc] || 0;
      putAssembly(bc, bw || null, FMT.dw); putAssembly(bc + 1, bw ? cost / bw : null, FMT.dm); putAssembly(bc + 2, cost || null, FMT.dm);
    });
    putAssembly(23, assembly.rawMaterialWeight, FMT.w); putAssembly(24, assembly.rawMaterialCost, FMT.money);
    putAssembly(25, assembly.cutting || null, FMT.money); putAssembly(26, assembly.welding || null, FMT.money);
    putAssembly(27, null); putAssembly(28, (assembly.blasting + assembly.painting) || null, FMT.money);
    putAssembly(29, assembly.grinding || null, FMT.money); putAssembly(30, (assembly.bending + assembly.rolling) || null, FMT.money);
    putAssembly(31, assembly.setting || null, FMT.money); putAssembly(32, assembly.handling || null, FMT.money); putAssembly(33, assembly.finishing || null, FMT.money); putAssembly(34, assembly.inspection || null, FMT.money);
    putAssembly(35, assembly.boughtOutCost || null, FMT.money); putAssembly(36, assembly.manufacturingCost, FMT.money);
    putAssembly(37, assembly.icc, FMT.money); putAssembly(38, assembly.credit, FMT.money); putAssembly(39, assembly.overheads, FMT.money); putAssembly(40, assembly.profit, FMT.money); putAssembly(41, assembly.packing, FMT.money);
    putAssembly(42, assembly.finalUnitPrice, FMT.money); putAssembly(43, assembly.ratePerKg, FMT.rate); putAssembly(44, assembly.remarks || ''); putAssembly(45, null);
    // ---- total row (sum of piece value x qty for the whole lot) ----
    var total = mainWs.getRow(totalRowNo);
    setValue(total.getCell(5), 'TOTAL FOR LOT OF ' + lotQ + ' SET' + (lotQ > 1 ? 'S' : ''));
    setValue(total.getCell(6), qty); setValue(total.getCell(7), wt * qty); setValue(total.getCell(8), assembly.rawMaterialWeight * qty);
    setValue(total.getCell(10), assembly.scrapRecovery * qty);
    setValue(total.getCell(23), assembly.rawMaterialWeight * qty); setValue(total.getCell(24), assembly.rawMaterialCost * qty);
    [[25,assembly.cutting],[26,assembly.welding],[28,assembly.blasting+assembly.painting],[29,assembly.grinding],[30,assembly.bending+assembly.rolling],[31,assembly.setting],[32,assembly.handling],[33,assembly.finishing],[34,assembly.inspection],[35,assembly.boughtOutCost],[36,assembly.manufacturingCost],[37,assembly.icc],[38,assembly.credit],[39,assembly.overheads],[40,assembly.profit],[41,assembly.packing]].forEach(function (x) { setValue(total.getCell(x[0]), Number(x[1]) * qty); total.getCell(x[0]).numFmt = FMT.money; });
    [[25,null],[26,null],[27,null],[30,null]].forEach(function (x) { setValue(total.getCell(x[0]),x[1]); });
    Object.keys(BUCKET_COL).forEach(function (k) {   // total row: weight, weighted-average price/kg and cost for every material type
      var bc = BUCKET_COL[k], w = (kindWeights[bc] || 0) * qty, cst = (kindCosts[bc] || 0) * qty;
      setValue(total.getCell(bc), w); total.getCell(bc).numFmt = FMT.dw;
      setValue(total.getCell(bc + 1), w ? cst / w : 0); total.getCell(bc + 1).numFmt = FMT.dm;
      setValue(total.getCell(bc + 2), cst); total.getCell(bc + 2).numFmt = FMT.dm;
    });
    if (wt && assembly.rawMaterialWeight) { var yc = total.getCell(9); setValue(yc, wt / assembly.rawMaterialWeight); yc.style = Object.assign({}, yc.style, { numFmt: FMT.pct }); yc.numFmt = FMT.pct; }
    // The approved quotation price is rounded to the rupee by the RFQ screen; keep the total identical to it.
    setValue(total.getCell(42), assembly.totalAmount); total.getCell(42).numFmt = FMT.money;
    if (wt) { setValue(total.getCell(43), assembly.totalAmount / (wt * qty)); total.getCell(43).numFmt = FMT.rate; }
    var noteCell = mainWs.getCell('B' + (totalRowNo + 1));
    setValue(noteCell, 'Note: part rows are unrounded; the total price is rounded to the nearest rupee. N/A process cells are excluded because operation inputs or an approved rate are unavailable. Primer uses the master area-per-set and paint rate plus shot-blasting by drawing weight.');
    noteCell.font = { italic: true, size: 9, color: { argb: 'FF595959' } }; noteCell.alignment = { horizontal: 'left', vertical: 'middle', wrapText: false };
    mainWs.getColumn(3).width = 26;
    var fixture = Number(details.fixtureCharge);
    if (Number.isFinite(fixture) && fixture > 0) {
      setValue(mainWs.getCell('B14'),1); setValue(mainWs.getCell('C14'),assembly.drawingNo);
      setValue(mainWs.getCell('D' + (14 + extra)),'One-time fixture / development charge'); setValue(mainWs.getCell('I' + (14 + extra)),fixture);
      setValue(mainWs.getCell('D19'),'TOTAL FIXTURES (one-time)'); setValue(mainWs.getCell('I19'),fixture);
    } else {
      setValue(mainWs.getCell('D19'),'TOTAL FIXTURES (one-time)'); setValue(mainWs.getCell('I19'),null);
    }
    // Rename the only assembly sheet from the real drawing / part number.
    var assemblyName = safeSheetName(mainMeta.drgNo || root.partNo || details.number); bomWs.name = assemblyName;
    setValue(bomWs.getCell('B1'), assemblyName + ' - ASSEMBLY WORKING SHEET | ' + (mainMeta.drgNo || root.partNo || details.number));
    setValue(bomWs.getCell('B2'), 'Rates from 2 MAIN and the approved Base Price Master. Optional process sections are populated only from applicable BOM items and drawing evidence.');
    setValue(bomWs.getCell('B75'), 'B. BOUGHT-OUTS');
    setValue(bomWs.getCell('B94'), 'C. PLASMA CUTTING | Drawing evidence and extracted cut lengths only');
    setValue(bomWs.getCell('B163'), 'D. WELDING | Drawing callouts and measured run lengths only');
    setValue(bomWs.getCell('B235'), 'E. MACHINING | Drawing features only; unsupported time / rate fields remain blank');
    setValue(bomWs.getCell('B249'), 'F. SHOT BLAST + PAINTING');
    setValue(bomWs.getCell('M250'), 'DRG WT / AREA'); setValue(bomWs.getCell('Q250'), 'RATE (MASTER UNIT)');
    // Remove all sample rows and formulas, retaining section labels and header rows.
    var keepRows = new Set([1,2,3,4,5,75,76,94,95,163,164,235,236,249,250,255]);
    bomWs.eachRow({ includeEmpty: true }, function (row, rowNo) {
      row.eachCell({ includeEmpty: true }, function (cell) { if (!keepRows.has(rowNo)) cell.value = null; else if (cell.type === ExcelJS.ValueType.Formula) cell.value = null; });
    });
    var rateMap = priceValues;
    var lines = state.lines.filter(function (l) { var c=comp.rows[l.id]; return c && c.leaf && !isBoughtOutLine(l) && (!!l.partNo || !!l.desc); });
    var boughtLines = state.lines.filter(function (l) { var c=comp.rows[l.id]; return c && c.leaf && isBoughtOutLine(l) && (!!l.partNo || !!l.desc); });
    var cutLines = lines.filter(function (l) { return Number(l.cutLengthMm)>0 || (l.operationFindings||[]).some(function(f){return /cutting/i.test(f.process);}); });
    var weldLines = lines.filter(function (l) { return Number(l.weldLengthMm)>0 || (l.operationFindings||[]).some(function(f){return /welding|weld symbol/i.test(f.process);}); });
    var machineRows = [];
    lines.forEach(function(l){var found=(l.operationFindings||[]).filter(function(f){return /machining/i.test(f.process);});if(found.length)found.forEach(function(f){machineRows.push({line:l,evidence:f.evidence});});else if(Number(l.machiningLengthMm)>0)machineRows.push({line:l,evidence:'Machining length: '+Number(l.machiningLengthMm).toLocaleString('en-IN')+' mm'});});
    var capacities = [[lines.length,65,'BOM'],[boughtLines.length,16,'bought-out'],[cutLines.length,66,'plasma cutting'],[weldLines.length,68,'welding'],[machineRows.length,11,'machining']];
    capacities.forEach(function(x){if(x[0]>x[1])throw new Error('The assembly-sheet layout supports '+x[1]+' '+x[2]+' rows. Split this quotation into more than one assembly sheet.');});
    var bomTotals = { dw:0, rmw:0, rmc:0, scrap:0, scrapValue:0, net:0 }, bentWt=0, rolledWt=0;
    lines.forEach(function (line, i) {
      var rowNo = 6 + i, c = comp.rows[line.id] || {}, qty = Number(c.ext) || Number(line.qty) || 1;
      var row = bomWs.getRow(rowNo), drawingWt=c.wt==null?null:Number(c.wt)*qty, rmw=c.rmWt==null?null:Number(c.rmWt)*qty;
      var rmCost=c.rmCost==null?null:Number(c.rmCost)*qty, scrapWt=rmw==null||drawingWt==null?null:Math.max(0,rmw-drawingWt), scrapValue=scrapWt==null?null:scrapWt*Number(rateMap.R_SCRAPREC||0)*Number(rateMap.R_SCRAP||0), net=rmCost==null||scrapValue==null?null:rmCost-scrapValue;
      if(drawingWt!=null)bomTotals.dw+=drawingWt; if(rmw!=null)bomTotals.rmw+=rmw; if(rmCost!=null)bomTotals.rmc+=rmCost; if(scrapWt!=null)bomTotals.scrap+=scrapWt; if(scrapValue!=null)bomTotals.scrapValue+=scrapValue; if(net!=null)bomTotals.net+=net;
      if(drawingWt!=null&&/\bBENT\b/i.test(String(line.desc||'')))bentWt+=drawingWt;
      if(drawingWt!=null&&/\bROLL(?:ED|ING)?\b/i.test(String(line.desc||'')))rolledWt+=drawingWt;
      [[2,i+1],[3,line.partNo],[4,line.desc],[5,line.kind],[6,quoteGrade(line)||gradeText(line.grade)],[7,line.thk],[8,line.l],[9,line.b],[10,line.tubeLg||line.remarks],[11,rateMap.R_CA],[12,qty],[13,c.wt],[14,drawingWt],[15,c.rmWt],[16,rmw],[17,line.rate],[18,rmCost],[19,scrapWt],[20,scrapValue],[21,net],[22,line.remarks]].forEach(function(x){put(row,x[0],x[1],typeof x[1]==='number'?FMT.money:null);});
    });
    var bomTotalRowNo=6+lines.length;
    if(bomTotalRowNo<71)cloneRow(bomWs,71,bomTotalRowNo);
    var bomTotal=bomWs.getRow(bomTotalRowNo);
    setValue(bomTotal.getCell(4),'TOTAL A - NET RM');setValue(bomTotal.getCell(14),bomTotals.dw);setValue(bomTotal.getCell(16),bomTotals.rmw);setValue(bomTotal.getCell(18),bomTotals.rmc);setValue(bomTotal.getCell(19),bomTotals.scrap);setValue(bomTotal.getCell(20),bomTotals.scrapValue);setValue(bomTotal.getCell(21),bomTotals.net);
    setValue(bomWs.getCell('D'+(bomTotalRowNo+1)),'Bent parts drg wt (kg)');setValue(bomWs.getCell('N'+(bomTotalRowNo+1)),bentWt);
    setValue(bomWs.getCell('D'+(bomTotalRowNo+2)),'Rolled parts drg wt (kg)');setValue(bomWs.getCell('N'+(bomTotalRowNo+2)),rolledWt);

    // Optional detail sections intentionally stay empty when the drawing/BOM has no matching rows.
    var boughtTotal=0, boughtComplete=true;
    boughtLines.forEach(function(line,i){var row=bomWs.getRow(77+i),c=comp.rows[line.id],qty=Number(c.ext)||Number(line.qty)||1,rate=c.unit==null?null:Number(c.unit),amount=rate==null?null:rate*qty;boughtTotal+=amount||0;if(amount==null)boughtComplete=false;[[2,i+1],[3,line.partNo],[4,line.desc],[12,qty],[17,rate],[21,amount]].forEach(function(x){put(row,x[0],x[1],typeof x[1]==='number'?FMT.money:null);});});
    if(boughtLines.length){cloneRow(bomWs,71,93);setValue(bomWs.getCell('Q93'),'TOTAL B');setValue(bomWs.getCell('U93'),boughtComplete?boughtTotal:null);}

    var cutTotal=0,cutComplete=true;
    cutLines.forEach(function(line,i){var row=bomWs.getRow(96+i),c=comp.rows[line.id]||{},qty=Number(c.ext)||Number(line.qty)||1,len=Number(line.cutLengthMm),mm=Number.isFinite(len)&&len>0?len:null,process=c.process||{},cost=process.cutting==null?null:Number(process.cutting),ev=(line.operationFindings||[]).filter(function(f){return /cutting/i.test(f.process);}).map(function(f){return f.evidence;}).join(' · ');if(cost==null)cutComplete=false;else cutTotal+=cost;[[2,line.sno||i+1],[3,line.partNo],[4,ev||(mm?'Extracted total cut path':'Cutting feature found; length needs verification')],[7,mm==null?null:mm/1000],[8,line.thk],[9,qty],[10,mm==null?null:mm/1000*qty],[11,mm==null?null:bp.R_CUT],[12,cost]].forEach(function(x){put(row,x[0],x[1],typeof x[1]==='number'?FMT.money:null);});});
    if(cutLines.length){cloneRow(bomWs,71,162);setValue(bomWs.getCell('K162'),'TOTAL C');setValue(bomWs.getCell('L162'),cutComplete?cutTotal:null);}

    var weldTotal=0,weldComplete=true;
    weldLines.forEach(function(line,i){var row=bomWs.getRow(165+i),c=comp.rows[line.id]||{},qty=Number(c.ext)||Number(line.qty)||1,len=Number(line.weldLengthMm),mm=Number.isFinite(len)&&len>0?len:null,process=c.process||{},cost=process.welding==null?null:Number(process.welding),ev=(line.operationFindings||[]).filter(function(f){return /welding|weld symbol/i.test(f.process);}).map(function(f){return f.evidence;}).join(' · '),sz=(ev.match(/(?:FILLET|FW)\s*(\d+(?:\.\d+)?)\s*(?:mm)?|(\d+(?:\.\d+)?)\s*mm\s*(?:FILLET|FW)/i)||[]),weldSize=sz[1]||sz[2]||null,runM=mm==null?null:mm/1000*qty;if(cost==null)weldComplete=false;else weldTotal+=cost;[[2,line.sno||i+1],[3,line.partNo],[4,[line.desc,ev].filter(Boolean).join(' · ')||(mm?'Extracted weld run length':'Weld callout found; run length needs verification')],[5,null],[6,weldSize?Number(weldSize):null],[7,mm],[8,qty],[11,runM],[21,cost],[22,(line.operationSources||{}).weldLengthMm||'Drawing callout / extracted measurement']].forEach(function(x){put(row,x[0],x[1],typeof x[1]==='number'?FMT.money:null);});});
    if(weldLines.length){cloneRow(bomWs,71,233);setValue(bomWs.getCell('D233'),'TOTAL D - ACTUAL WELDING');setValue(bomWs.getCell('K233'),weldLines.every(function(l){return Number(l.weldLengthMm)>0;})?weldLines.reduce(function(a,l){return a+Number(l.weldLengthMm)*(Number(comp.rows[l.id].ext)||Number(l.qty)||1)/1000;},0):null);setValue(bomWs.getCell('U233'),weldComplete?weldTotal:null);}

    machineRows.forEach(function(item,i){var line=item.line,row=bomWs.getRow(237+i),c=comp.rows[line.id]||{},qty=Number(c.ext)||Number(line.qty)||1,feature=item.evidence,mc=(feature.match(/(?:\b(\d+)\s*[x×]\s*(?:Ø|DIA\.?\s*)(\d+(?:\.\d+)?)|\b(\d+)\s*(?:HOLES?)\s*(?:Ø|DIA\.?\s*)(\d+(?:\.\d+)?))/i)||[]),count=mc[1]||mc[3],dia=mc[2]||mc[4];if(Number(line.machiningLengthMm)>0)feature+=' · path/depth '+Number(line.machiningLengthMm).toLocaleString('en-IN')+' mm';[[2,line.sno||i+1],[3,line.partNo],[4,feature],[5,dia?Number(dia):null],[6,count?Number(count):null],[7,qty],[8,line.l],[9,line.b]].forEach(function(x){put(row,x[0],x[1],typeof x[1]==='number'?FMT.money:null);});});
    if(machineRows.length){cloneRow(bomWs,71,248);setValue(bomWs.getCell('O248'),'TOTAL E');}

    var finishRows=0,finishTotal=0,drawWt=Number(totals.wt)||bomTotals.dw,blastRate=Number(bp.R_BLAST),paintArea=Number(bp.A_PAINT),paintRate=Number(bp.R_PAINT);
    if(drawWt>0&&Number.isFinite(blastRate)){var blastCost=Number(totals.shotBlast)||drawWt*blastRate,row=bomWs.getRow(251);[[2,1],[3,'Shot blasting (kg)'],[13,drawWt],[17,blastRate],[21,blastCost]].forEach(function(x){put(row,x[0],x[1],typeof x[1]==='number'?FMT.money:null);});finishTotal+=blastCost;finishRows++;}
    if(paintArea>0&&Number.isFinite(paintRate)){var paintCost=Number(totals.paint)||paintArea*paintRate,row=bomWs.getRow(251+finishRows);[[2,finishRows+1],[3,'Painting (m² / set)'],[13,paintArea],[17,paintRate],[21,paintCost]].forEach(function(x){put(row,x[0],x[1],typeof x[1]==='number'?FMT.money:null);});finishTotal+=paintCost;finishRows++;}
    if(finishRows){cloneRow(bomWs,71,254);setValue(bomWs.getCell('Q254'),'TOTAL F');setValue(bomWs.getCell('U254'),finishTotal);}
    // A working-sheet total is shown only when every detected cutting/welding process
    // has a usable length and no detected machining feature is awaiting an approved time rule.
    var processDataComplete=cutComplete&&weldComplete&&!machineRows.length;
    var partCost=processDataComplete?bomTotals.net+boughtTotal+cutTotal+weldTotal+finishTotal:null;
    if(processDataComplete)setValue(bomWs.getCell('U255'),partCost);
    // Compact the assembly sheet around the sections that actually contain data.
    // The reference worksheet reserves dozens of rows for each operation; retaining
    // those empty rows made a short BOM appear separated from its process details.
    var assemblyBlocks = [Array.from({ length: bomTotalRowNo + 2 }, function (_, i) { return i + 1; })];
    function operationBlock(titleRow, headerRow, dataStart, count, totalRow) {
      var block = [titleRow, headerRow];
      for (var j = 0; j < count; j++) block.push(dataStart + j);
      block.push(totalRow); return block;
    }
    if (boughtLines.length) assemblyBlocks.push(operationBlock(75, 76, 77, boughtLines.length, 93));
    if (cutLines.length) assemblyBlocks.push(operationBlock(94, 95, 96, cutLines.length, 162));
    if (weldLines.length) assemblyBlocks.push(operationBlock(163, 164, 165, weldLines.length, 233));
    if (machineRows.length) assemblyBlocks.push(operationBlock(235, 236, 237, machineRows.length, 248));
    if (finishRows) assemblyBlocks.push(operationBlock(249, 250, 251, finishRows, 254));
    var compactSequence = [];
    assemblyBlocks.forEach(function (block, i) {
      if (i) compactSequence.push(null); // exactly one blank row between populated sections
      block.forEach(function (rowNo) { compactSequence.push(rowNo); });
    });
    compactSequence.push(null, 255); // one blank row before the final part-cost line
    var compactKeep = new Set(compactSequence.filter(function (r) { return r != null; }));
    var oldMerges = (bomWs.model.merges || []).slice();
    oldMerges.forEach(function (range) { bomWs.unMergeCells(range); });
    for (var delAt = bomWs.rowCount; delAt >= 1;) {
      if (compactKeep.has(delAt)) { delAt--; continue; }
      var end = delAt;
      while (delAt > 1 && !compactKeep.has(delAt - 1)) delAt--;
      bomWs.spliceRows(delAt, end - delAt + 1);
      delAt--;
    }
    var oldToNew = {};
    compactSequence.forEach(function (oldRow, i) {
      var newRow = i + 1;
      if (oldRow == null) bomWs.spliceRows(newRow, 0, [new Array(22).fill(null)]);
      else oldToNew[oldRow] = newRow;
    });
    oldMerges.forEach(function (range) {
      var m = String(range).match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/);
      if (!m) return;
      var oldStart = Number(m[2]), oldEnd = Number(m[4]), newStart = oldToNew[oldStart], newEnd = oldToNew[oldEnd];
      if (newStart && newEnd && newEnd - newStart === oldEnd - oldStart)
        bomWs.mergeCells(m[1] + newStart + ':' + m[3] + newEnd);
    });
    if (wb.worksheets.length !== 3 || (wb.definedNames.model || []).length) throw new Error('The output workbook still contains an unrequested worksheet or named rate range.');
    var formulaFound = false;
    wb.worksheets.forEach(function (ws) { ws.eachRow({ includeEmpty: false }, function (row) { row.eachCell({ includeEmpty: false }, function (cell) { if (cell.type === ExcelJS.ValueType.Formula || cell.formula) formulaFound = true; }); }); });
    if (formulaFound) throw new Error('The generated workbook contains a formula dependency that could not be resolved.');
    if (mainWs.getCell('B22').value === 'MATERIAL & PROCESS RATES' || mainWs.getCell('B26').value === 'MACHINING (VMC)' || mainWs.getCell('B30').value === 'G. OTHER PROCESS RATES (worked on this page)') throw new Error('A rate table was not removed from 2 MAIN.');
    // The reference workbook was saved scrolled far down (03 sheet at D246, 2 MAIN at F14) with the 03 sheet
    // as the active tab. Excel opens a file exactly where it was saved, so the quotation looked blank even
    // though the values were written. Reset every sheet to its top and open on the customer quotation.
    customerWs.views = [{ showGridLines: false, zoomScale: 100, zoomScaleNormal: 100, activeCell: 'A1', tabSelected: true }];
    mainWs.views = [{ state: 'frozen', xSplit: 5, ySplit: 6, topLeftCell: 'F7', activeCell: 'F7', zoomScale: 100, zoomScaleNormal: 100, tabSelected: false }];
    bomWs.views = [{ state: 'frozen', xSplit: 3, ySplit: 5, topLeftCell: 'D6', activeCell: 'D6', zoomScale: 100, zoomScaleNormal: 100, tabSelected: false }];
    wb.views = [{ x: 0, y: 0, width: 23256, height: 12456, firstSheet: 0, activeTab: 0, visibility: 'visible' }];
    // ExcelJS 4.4 writes <pageSetUpPr> before <outlinePr> inside <sheetPr>, the reverse of the order Excel's schema
    // requires. Excel then reports "Replaced Part: /xl/worksheets/sheetN.xml part with XML error" and replaces every
    // sheet with an empty one. Dropping the outline properties leaves a single valid child.
    wb.worksheets.forEach(function (ws) { if (ws.properties) ws.properties.outlineProperties = undefined; });
    var out = await cleanCopy(wb).xlsx.writeBuffer();
    return new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }
  // ---- Compatibility with the current RFQ screen (js/rfq.js); calculations above are unchanged ----
  // The RFQ screen calls diagnose()/build() with { state, details, computed, basePrice } only. Supply the two inputs
  // this module expects from the values the screen already has: cutting allowance R_CA from the live Masters &
  // Price List, and the customer quantity from the RFQ 'Lot quantity (sets)' (computed.totals.lot).
  // The preview also reads three lists from the report; they are given as empty lists when absent.
  function screenInput(input) {
    input = Object.assign({}, input || {});
    if ((input.ca === undefined || input.ca === null || input.ca === '') && window.BASE_PRICE && typeof window.BASE_PRICE.getValue === 'function') {
      var liveCa = Number(window.BASE_PRICE.getValue('R_CA')); if (Number.isFinite(liveCa) && liveCa >= 0) input.ca = liveCa;
    }
    var lotQty = Number(input.computed && input.computed.totals && input.computed.totals.lot);
    if (input.customerQty == null && !(input.details && input.details.customerQty) && Number.isFinite(lotQty) && lotQty > 0) input.customerQty = lotQty;
    return input;
  }
  function diagnoseForScreen(input) {
    var r = diagnose(screenInput(input));
    r.missingParameters = r.missingParameters || []; r.unresolvedDrivers = r.unresolvedDrivers || []; r.conflicts = r.conflicts || [];
    return r;
  }
  function buildForScreen(input) { return build(screenInput(input)); }
  window.RFQ_QUOTE_OUTPUT = { plasmaThickness: function (line) { return plateBlank(line || {}).thk; }, diagnose: diagnoseForScreen, summarizeAssembly: summarizeAssembly, calculateRmWeight: calculateRmWeight, calculateRmRate: calculateRmRate, build: buildForScreen, quoteDrawingRef: quoteDrawingRef, quoteDescription: quoteDescription, quoteGrade: quoteGrade, requiredParameters: REQUIRED.slice(), conflicts: CONFLICTS.slice() };
})();
