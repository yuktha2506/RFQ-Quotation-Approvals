(function () {
  'use strict';
  var TEMPLATE = 'templates/quotation-output-reference.xlsx';
  // These are the Base Price Master keys used by the existing RFQ costing formula.
  // Do not require names that exist only in the reference output workbook.
  var REQUIRED = ['R_VEH','R_PL_T','R_PL_K','R_IB','R_SHS','R_SCRAPREC','R_SCRAP','R_CA','K_INV','K_CREDIT','K_OH','K_PROFIT','K_PF'];
  var ALIASES = {
    R_CA6: 'Base Price Master has R_CA=10 mm only; reference uses 8 mm for <=6 mm.',
    R_CA25: 'Base Price Master has R_CA=10 mm only; reference uses 10 mm for 7-25 mm.',
    R_CA26: 'Base Price Master has R_CA=10 mm only; reference uses 15 mm above 25 mm.',
    G_INSP1: 'Reference tiers are Rs 1,000/set for >=100 kg, Rs 250/set for 5-100 kg, Rs 50/set below 5 kg; Base Price Master G_INSP is Rs 1,000/set only.',
    G_INSP2: 'Reference tier has no equivalent Base Price Master parameter.',
    G_INSP3: 'Reference tier has no equivalent Base Price Master parameter.',
    R_PRIMER: 'Reference uses Rs/kg; Base Price Master R_PAINT is Rs/m2, so units are incompatible.',
    R_RM: 'Reference uses one plate rate; Base Price Master has separate R_PL_T and R_PL_K plus R_VEH.',
    R_TUBE: 'Reference uses one tube rate; Base Price Master R_SHS applies only to SHS 80x80x5 plus R_VEH.',
    R_ROD: 'No rod/bar rate exists in Base Price Master.',
    K_INV: 'Reference uses 2%; Base Price Master K_INV is 1.5%.'
  };
  var CONFLICTS = [
    'Missing rate G_BEND: the reference shows Rs 12/kg; it is not present in the 38-parameter Base Price Master.',
    'Missing rate G_ROLL: the reference shows Rs 20/kg; it is not present in the 38-parameter Base Price Master.',
    'Missing rate W_BEV: the reference shows Rs 50/m; it is not present in the 38-parameter Base Price Master.',
    'Missing machining rule M_PLAIN: the reference assumes 6 minutes per plain hole; this is not a Base Price Master parameter.',
    'Missing machine-bed limits M1_L/M1_W, M2_L/M2_W and M3_L/M3_W; reference values are VMC-1 800x800 mm, VMC-2 2000x1500 mm, VMC-3 5000x2800 mm.',
    'Missing machine rates M2_R and M3_R: the reference shows Rs 2,000/hr and Rs 4,000/hr; M1_R Rs 500/hr is present in Base Price Master.',
    'R_RM: reference plate rate Rs 78/kg; Base Price Master plate rates are R_PL_T Rs 72/kg or R_PL_K Rs 74/kg, plus R_VEH Rs 1.5/kg. No substitution was made.',
    'R_TUBE: reference tube rate Rs 85/kg; Base Price Master R_SHS is Rs 75/kg for SHS 80x80x5, plus R_VEH Rs 1.5/kg. It does not define a general tube rate.',
    'R_ROD: reference rod/bar rate Rs 85/kg; no equivalent Base Price Master parameter exists.',
    'Primer: reference Rs 15/kg conflicts by unit with Base Price Master R_PAINT at Rs 180/m2.',
    'Cutting allowance: reference uses 8/10/15 mm by thickness; Base Price Master has one R_CA value of 10 mm.',
    'Inspection: reference uses three weight tiers (Rs 1,000/250/50 per set); Base Price Master has G_INSP Rs 1,000/set only.',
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
    var componentWeight = 0, hasComponentWeight = false, bomDrawingWeight = 0, hasBomDrawingWeight = false;
    var ca = Number(input.ca), rmWeightById = {}, workingWeight = 0, allRmWeightsCalculated = true, missingRmWeight = [];
    components.forEach(function (line) {
      var w = pdfDrawingWeight(line), extended = qtyById[line.id] || 1;
      if (w != null) { componentWeight += w * extended; hasComponentWeight = true; }
      if (!isBoughtOutLine(line) && w != null) { bomDrawingWeight += w * extended; hasBomDrawingWeight = true; }
      if (!isBoughtOutLine(line)) {
        var rmWtPc = calculateRmWeight(line, ca);
        rmWeightById[line.id] = rmWtPc == null ? null : rmWtPc * extended;
        if (rmWtPc == null) { allRmWeightsCalculated = false; missingRmWeight.push(line.partNo || line.desc || 'unnamed BOM item'); }
        else workingWeight += rmWtPc * extended;
      }
    });
    var titleBlockWeight = Number(meta.weight != null ? meta.weight : meta.drgWt), drawingWeight = hasBomDrawingWeight ? bomDrawingWeight : (Number.isFinite(titleBlockWeight) && titleBlockWeight > 0 ? titleBlockWeight : (hasComponentWeight ? componentWeight : null));
    var lot = Number(input.customerQty || (input.details && input.details.customerQty) || 1); if (!Number.isFinite(lot) || lot <= 0) lot = 1;
    return {
      errors: errors, warnings: [], drawingNo: drawingNo, partName: partName, revision: meta.rev || '',
      components: components, bomComponents: bomComponents, boughtOutComponents: boughtOutComponents,
      componentCount: bomComponents.length, boughtOutCount: boughtOutComponents.length,
      assemblyQtyPerSet: Number(meta.assemblyQty) || 1, customerQty: lot,
      drawingWeight: drawingWeight || null, bomDrawingWeight: hasBomDrawingWeight ? bomDrawingWeight : null, titleBlockWeight: titleBlockWeight || null, componentWeight: hasComponentWeight ? componentWeight : null,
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
    var parts = [line.partNo, line.desc, line.pdfDescription, line.subDrg && line.subDrg.title, line.name, line.description, line.rowMaterial];
    return parts.filter(function (x) { return x != null && x !== ''; }).map(function (x) { return String(x).toUpperCase().replace(/[^A-Z0-9]+/g, ' '); }).join(' | ');
  }
  function matchesBoughtOutKeyword(line) { var t = boughtOutText(line); return !!t && BOUGHT_OUT_PATTERNS.some(function (re) { return re.test(t); }); }
  function isBoughtOutLine(line) { return matchesBoughtOutKeyword(line); }
  function pdfDrawingWeight(line) {
    var source = String(line && line.wtSrc || '').toLowerCase();
    if (line && line.wt != null && Number.isFinite(Number(line.wt))) return Number(line.wt);
    if (line && line.bomWt != null && Number.isFinite(Number(line.bomWt))) return Number(line.bomWt);
    return null;
  }
  // RM RATE (Rs/kg) from the live Masters & Price List (Base Price Master), chosen by material type and thickness:
  // plate up to 10 mm -> R_PL_T, plate above 10 mm -> R_PL_K, SHS tube -> R_SHS, I-beam / ISMB -> R_IB; each plus vehicle R_VEH.
  // A rate the user typed or imported from Excel always wins; with no master match the line's own suggested rate is the fallback.
  function plateThickness(line) {
    var text = (String(line && line.desc || '') + ' ' + String(line && line.size || '')).toUpperCase().replace(/[\u00D7\u2715\uFF0A*]/g, 'X');
    var t = Number(line && line.thk); if (Number.isFinite(t) && t > 0) return t;
    var m = text.match(/(\d+(?:\.\d+)?)\s*(?:MM\s*)?THK\b/); return m ? Number(m[1]) : null;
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
    else if (/\b(?:SHS|RHS|SQR\s*TUBE|SQUARE\s*TUBE|RECT(?:ANGULAR)?\s*TUBE)\b/.test(text) || kindText === 'TUBE') key = 'R_SHS';
    else if (String(line.kind || '').toUpperCase() === 'PLATE' || String(line.type || '').toUpperCase() === 'PLATE' || isBomPlateDescription(line)) {
      var thk = plateThickness(line); key = thk == null ? '' : (thk <= 10 ? 'R_PL_T' : 'R_PL_K');
    }
    var basic = key ? finite(rates[key]) : null;
    if (basic != null && vehicle != null) return basic + vehicle;
    return own;
  }
  function calculateRmWeight(line, ca) {
    ca = Number(ca);
    if (!line || !Number.isFinite(ca) || ca < 0) return null;
    var text = (String(line.desc || '') + ' ' + String(line.size || '')).toUpperCase().replace(/[\u00D7\u2715\uFF0A*]/g, 'X');
    var positive = function (v) { var n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };
    var isHollow = /\b(?:SHS|RHS|SQR\s*TUBE|SQUARE\s*TUBE|RECT(?:ANGULAR)?\s*TUBE)\b/.test(text) || /\b(?:TUBE|SECTION)\b/.test(String(line.kind || line.type || '').toUpperCase());
    var isPlate = !isHollow && (String(line.kind || '').toUpperCase() === 'PLATE' || String(line.type || '').toUpperCase() === 'PLATE' || isBomPlateDescription(line));
    if (isPlate) {
      var thk = positive(line.thk), length = positive(line.l), breadth = positive(line.b);
      var thkMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:MM\s*)?THK\b/);
      if (!thk && thkMatch) thk = positive(thkMatch[1]);
      if (!length || !breadth) {
        var dimensions = thkMatch ? text.slice(thkMatch.index + thkMatch[0].length) : text;
        var nums = (dimensions.match(/\d+(?:\.\d+)?/g) || []).map(Number).filter(function (n) { return n > 0; });
        if (nums.length >= 2) { length = length || Math.max(nums[0], nums[1]); breadth = breadth || Math.min(nums[0], nums[1]); }
      }
      if (!thk || !length || !breadth) return null;
      return ((length + ca) * (breadth + ca) * thk * 7.85) / 1000000;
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
    if (!width || !height || !thickness || !tubeLength) return null;
    return (2 * thickness * (width + height - 2 * thickness) * (tubeLength + ca) * 7.85) / 1000000;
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
          if (cell.isMerged && cell.master && cell.master.address !== cell.address) return;
          var v = cell.value;
          if (v !== null && v !== undefined && v !== '') {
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
  function buildSegregation(wb, input) {
    var details = input.details || {};
    if (!String(details.customerName || '').trim() || !String(details.address || '').trim() || !String(details.number || '').trim() || !String(details.date || '').trim())
      throw new Error('Enter customer name, address, quotation number and quotation date before downloading.');
    var keep = ['1 CUSTOMER QUOTE', '2 MAIN', '03 HE17000009647'];
    wb.worksheets.slice().forEach(function (ws) { if (keep.indexOf(ws.name) < 0) wb.removeWorksheet(ws.id); });
    keep.forEach(function (name) { if (!wb.getWorksheet(name)) throw new Error('Output layout sheet missing: ' + name); });
    wb.definedNames.removeAllNames();
    var customerWs = wb.getWorksheet('1 CUSTOMER QUOTE'), mainWs = wb.getWorksheet('2 MAIN'), oldBom = wb.getWorksheet('03 HE17000009647');
    var state = input.state, lines = state.lines || [], parents = new Set(lines.map(function (l) { return l.parentId; }).filter(Boolean)), assembly = summarizeAssembly(input);
    // The current consolidated quotation produces one row per identified main
    // assembly. Remove unused template item slots so they do not print as blanks.
    var quoteItemCount = 1;
    function removeUnusedSlots(ws, firstRow, templateSlots, usedSlots) {
      var removeCount = Math.max(0, templateSlots - usedSlots);
      if (removeCount) ws.spliceRows(firstRow + usedSlots, removeCount);
      return removeCount;
    }
    var customerRowsRemoved = removeUnusedSlots(customerWs, 14, 3, quoteItemCount);
    var mainRowsRemoved = removeUnusedSlots(mainWs, 7, 3, quoteItemCount);
    var items = lines.filter(function (l) { var c = l.parentId; return !parents.has(l.id) && (!!String(l.partNo || '').trim() || !!String(l.desc || '').trim()); });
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
      var rmTotal = rmPc == null ? null : rmPc * qty;
      rmWeightByLine[line.id] = { perPiece: rmPc, total: rmTotal };
      if (rmTotal == null) allBomRmWeightsCalculated = false;
      else { bomRmWeightSum += rmTotal; hasBomRmWeight = true; }
    });
    assembly.workingWeight = hasBomRmWeight ? bomRmWeightSum : null;
    assembly.totalWorkingWeight = hasBomRmWeight ? bomRmWeightSum * assembly.customerQty : null;
    assembly.workingWeightComplete = allBomRmWeightsCalculated;
    var company = window.QUOTE_COMPANY || {}, mainMeta = state.main && state.main.parsed && state.main.parsed.meta || state.restored || {};
    customerWs.eachRow({ includeEmpty: true }, function (row) { row.eachCell({ includeEmpty: true }, function (cell) {
      var a = cell.address, r = cell.row, c = cell.col;
      var keepCell = ['A4','A6','E6','E7','E8','E9','A' + (17 - customerRowsRemoved),'A' + (18 - customerRowsRemoved),'A' + (20 - customerRowsRemoved),'E' + (33 - customerRowsRemoved)].indexOf(a) >= 0 || (r === 13 && c <= 8) || (r >= 21 - customerRowsRemoved && r <= 27 - customerRowsRemoved && c <= 2);
      if (!keepCell) clearValue(cell);
    }); });
    setValue(customerWs.getCell('A1'), company.name || null);
    setValue(customerWs.getCell('A2'), [company.address, company.gstin ? 'GSTIN: ' + company.gstin : ''].filter(Boolean).join(' | ') || null);
    setValue(customerWs.getCell('E' + (29 - customerRowsRemoved)), company.name ? 'For ' + company.name : null);
    setValue(customerWs.getCell('E' + (33 - customerRowsRemoved)), company.signatory || 'Authorised Signatory');
    setValue(customerWs.getCell('A7'), details.customerName);
    setValue(customerWs.getCell('A8'), details.address);
    setValue(customerWs.getCell('A9'), [details.city, details.state, details.pin, details.country].filter(Boolean).join(', '));
    setValue(customerWs.getCell('G6'), details.number);
    setValue(customerWs.getCell('G7'), new Date(details.date + 'T00:00:00'));
    setValue(customerWs.getCell('G8'), details.validTill ? new Date(details.validTill + 'T00:00:00') : null);
    setValue(customerWs.getCell('G9'), [details.currency, details.priceBasis].filter(Boolean).join(' / '));
    setValue(customerWs.getCell('A10'), [details.gstin ? 'GSTIN: ' + details.gstin : '', details.contact ? 'Contact: ' + details.contact : '', details.phone, details.email].filter(Boolean).join(' | '));
    setValue(customerWs.getCell('A11'), 'Sub: ' + (details.subject || details.project || mainMeta.title || 'Manufactured parts as per drawings') + (details.enquiry ? ' | Customer ref: ' + details.enquiry : ''));
    for (var itemRow = 14; itemRow < 14 + quoteItemCount; itemRow++) for (var c = 1; c <= 8; c++) clearValue(customerWs.getCell(itemRow,c));
    var customerRow = customerWs.getRow(14), assemblyName = assembly.drawingNo, assemblyDescription = assembly.partName;
    var quoteRemark = 'RM working weight / assembly: ' + (assembly.workingWeight == null ? 'unavailable' : assembly.workingWeight.toFixed(2) + ' kg' + (assembly.workingWeightComplete ? '' : ' (partial; dimensions missing for ' + assembly.missingRmWeight.length + ' BOM item(s))'));
    [[1,1],[2,assemblyName],[3,assemblyDescription],[4,assembly.drawingWeight],[5,assembly.customerQty],[8,quoteRemark]].forEach(function (x) { setValue(customerRow.getCell(x[0]), x[1]); });
    if (assembly.drawingWeight != null) customerRow.getCell(4).numFmt = '0.00';
    var drawingTotalRow = 17 - customerRowsRemoved, workingTotalRow = 18 - customerRowsRemoved;
    for (var tc = 1; tc <= 8; tc++) { clearValue(customerWs.getCell(drawingTotalRow,tc)); clearValue(customerWs.getCell(workingTotalRow,tc)); }
    setValue(customerWs.getCell('A' + drawingTotalRow), 'TOTAL ORDER DRAWING WEIGHT (kg)');
    setValue(customerWs.getCell('D' + drawingTotalRow), assembly.totalOrderWeight);
    if (assembly.totalOrderWeight != null) customerWs.getCell('D' + drawingTotalRow).numFmt = '0.00';
    setValue(customerWs.getCell('A' + workingTotalRow), 'TOTAL ORDER RAW MATERIAL WORKING WEIGHT (kg)');
    setValue(customerWs.getCell('D' + workingTotalRow), assembly.totalWorkingWeight);
    if (assembly.totalWorkingWeight != null) customerWs.getCell('D' + workingTotalRow).numFmt = '0.00';
    [[21,details.priceBasis],[22,details.finish],[23,details.exclusions],[24,details.material],[25,details.payment],[26,details.delivery],[27,details.validTill || details.validityText]].forEach(function (x) { setValue(customerWs.getCell('C' + (x[0] - customerRowsRemoved)), x[1]); });
    setValue(mainWs.getCell('B2'), '2 MAIN - CONSOLIDATED ASSEMBLY | PRICING NOT CALCULATED');
    mainWs.eachRow({ includeEmpty: true }, function (row, rowNo) { row.eachCell({ includeEmpty: true }, function (cell) {
      if (cell.type === ExcelJS.ValueType.Formula || (rowNo >= 7 && rowNo <= 11) || (rowNo >= 14 && rowNo <= 19) || (rowNo === 6 && typeof cell.value !== 'string')) clearValue(cell);
    }); });
    var root = lines.filter(function (l) { return !l.parentId; })[0] || {};
    var projectName = String(details.project || mainMeta.title || mainMeta.project || mainMeta.drgNo || '');
    var mainRow = mainWs.getRow(7), assemblyWeight = assembly.drawingWeight;
    [[2,1],[3,projectName],[4,assemblyName],[5,assemblyDescription],[6,assembly.customerQty],[7,assemblyWeight]].forEach(function (x) { setValue(mainRow.getCell(x[0]),x[1]); });
    if (assemblyWeight != null) mainRow.getCell(7).numFmt = '0.00';
    var mainTotalRow = 10 - mainRowsRemoved;
    setValue(mainWs.getCell('E' + mainTotalRow), 'TOTAL ORDER DRAWING WEIGHT (kg)'); setValue(mainWs.getCell('F' + mainTotalRow), assembly.customerQty); setValue(mainWs.getCell('G' + mainTotalRow), assembly.totalOrderWeight); setValue(mainWs.getCell('H' + mainTotalRow), assembly.totalWorkingWeight);
    if (assembly.totalOrderWeight != null) mainWs.getCell('G' + mainTotalRow).numFmt = '0.00';
    var sheetName = safeSheetName(mainMeta.drgNo || root.partNo || 'BOM');
    oldBom.name = '__ASSEMBLY_LAYOUT__';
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
    addTemplateRow(1, { 2:title }); addTemplateRow(2, { 2:'BOM and bought-outs, then plasma cutting, welding, machining and shot blast / paint sections. Rates come from the Base Price Master; a cost is left blank where its length, rate or rule is missing.' });
    addTemplateRow(3, {}); var bomHead = addTemplateRow(4, { 2:'A. BOM | HT-coded parts and plate descriptions' });
    var bomHeader = addTemplateRow(5, Object.fromEntries(Array.from({ length: 22 }, function (_, i) { var cell = oldBom.getCell(5, i + 1); return [i + 1, cell.type === ExcelJS.ValueType.Formula ? null : cell.value]; })));
    var scrapRows = [], scrapSum = 0, scrapValueRows = [], scrapValueSum = 0, netRows = [], netSum = 0, rmCostRows = [], rmCostSum = 0;
    var rates = input.rates || (window.BASE_PRICE && window.BASE_PRICE.values) || {};
    bomItems.forEach(function (line, i) {
      var isPdfLine = line.src === 'main' || line.src === 'sub-bom';
      var pdfType = line.pdfType || (isPdfLine ? line.type : '');
      var pdfGrade = quoteGrade(line) || gradeText(mainMeta.material);
      var wt = pdfDrawingWeight(line), qty = qtyById[line.id], rmValues = rmWeightByLine[line.id] || {}, rmPc = rmValues.perPiece, rmTotal = rmValues.total;
      var rmRate = calculateRmRate(line, input.rates);
      var bomDataRow = addTemplateRow(6, { 2:i + 1, 3:String(line.partNo || ''), 4:quoteDescription(line, mainMeta), 5:String(pdfType || ''), 6:String(pdfGrade || ''), 7:line.thk, 8:line.l, 9:line.b, 10:line.tubeLg, 11:assembly.cuttingAllowance, 12:qty, 13:wt, 14:wt == null ? null : wt * qty, 15:rmPc, 16:rmTotal, 17:rmRate });
      setValue(ws.getCell('K' + bomDataRow), assembly.cuttingAllowance);
      if (rmRate != null) ws.getCell('Q' + bomDataRow).numFmt = '0.00';
      // RM COST = RM WT TOTAL x RM RATE, written as a live Excel formula.
      if (rmTotal != null && rmRate != null) { setValue(ws.getCell('R' + bomDataRow), { formula: 'P' + bomDataRow + '*Q' + bomDataRow, result: rmTotal * rmRate }); ws.getCell('R' + bomDataRow).numFmt = '0.00'; }
      // SCRAP WT = MAX(RM WT TOTAL - TOTAL DRG WT, 0), written as a live Excel formula (column S).
      var drawingTotal = wt == null ? null : wt * qty;
      if (rmTotal != null && drawingTotal != null) {
        var scrapWt = Math.max(rmTotal - drawingTotal, 0);
        setValue(ws.getCell('S' + bomDataRow), { formula: 'MAX(P' + bomDataRow + '-N' + bomDataRow + ',0)', result: scrapWt });
        ws.getCell('S' + bomDataRow).numFmt = '0.00'; scrapRows.push(bomDataRow); scrapSum += scrapWt;
        // SCRAP VALUE (-) = SCRAP WT x R_SCRAPREC x R_SCRAP (scrap recovery and scrap rate from the Base Price Master).
        var scrapRec = Number(rates.R_SCRAPREC), scrapRate = Number(rates.R_SCRAP);
        if (Number.isFinite(scrapRec) && Number.isFinite(scrapRate) && rates.R_SCRAPREC !== undefined && rates.R_SCRAP !== undefined) {
          var scrapValue = scrapWt * scrapRec * scrapRate;
          setValue(ws.getCell('T' + bomDataRow), { formula: 'S' + bomDataRow + '*' + scrapRec + '*' + scrapRate, result: scrapValue });
          ws.getCell('T' + bomDataRow).numFmt = '0.00'; scrapValueRows.push(bomDataRow); scrapValueSum += scrapValue;
          // NET RM COST = RM COST - SCRAP VALUE
          if (rmTotal != null && rmRate != null) {
            var netCost = rmTotal * rmRate - scrapValue;
            setValue(ws.getCell('U' + bomDataRow), { formula: 'R' + bomDataRow + '-T' + bomDataRow, result: netCost });
            ws.getCell('U' + bomDataRow).numFmt = '0.00'; netRows.push(bomDataRow); netSum += netCost;
          }
        }
      }
      if (rmTotal != null && rmRate != null) { rmCostRows.push(bomDataRow); rmCostSum += rmTotal * rmRate; }
    });
    var bomWeightSum = 0, hasBomWeight = false;
    bomItems.forEach(function (line) { var wt = pdfDrawingWeight(line); if (wt != null) { bomWeightSum += wt * (qtyById[line.id] || 1); hasBomWeight = true; } });
    // One combined TOTAL row: each total sits directly under its own column (N = drawing wt, P = RM wt, S = scrap wt, R/T/U = costs).
    var rmWeightTotalRow = addTemplateRow(71, { 4:'TOTAL' + (allBomRmWeightsCalculated ? '' : ' (PARTIAL)'), 14:hasBomWeight ? bomWeightSum : null, 16:hasBomRmWeight ? bomRmWeightSum : null });
    if (hasBomWeight) ws.getRow(rmWeightTotalRow).getCell(14).numFmt = '0.00';
    if (hasBomRmWeight) ws.getRow(rmWeightTotalRow).getCell(16).numFmt = '0.00';
    // Total scrap weight = sum of the per-part SCRAP WT cells, shown on the combined TOTAL row.
    if (scrapRows.length) {
      setValue(ws.getCell('S' + rmWeightTotalRow), { formula: 'SUM(' + scrapRows.map(function (r) { return 'S' + r; }).join(',') + ')', result: scrapSum });
      ws.getCell('S' + rmWeightTotalRow).numFmt = '0.00';
    }
    // Column totals on the combined TOTAL row, as in the reference working sheet: RM COST, SCRAP VALUE and NET RM COST.
    [[18, rmCostRows, rmCostSum], [20, scrapValueRows, scrapValueSum], [21, netRows, netSum]].forEach(function (t) {
      if (!t[1].length) return;
      var col = String.fromCharCode(64 + t[0]), cell = ws.getCell(col + rmWeightTotalRow);
      setValue(cell, { formula: 'SUM(' + t[1].map(function (r) { return col + r; }).join(',') + ')', result: t[2] }); cell.numFmt = '0.00';
    });
    // Write the calculated total as a numeric value in MAIN. The dedicated
    // TOTAL row remains the auditable source for this same sum.
    if (hasBomRmWeight) {
      setValue(mainRow.getCell(8), bomRmWeightSum);
      mainRow.getCell(8).numFmt = '0.00';
      setValue(mainWs.getCell('H' + mainTotalRow), bomRmWeightSum * assembly.customerQty);
      mainWs.getCell('H' + mainTotalRow).numFmt = '0.00';
    }
    addTemplateRow(3, {}); var bopHead = addTemplateRow(75, { 2:'B. BOUGHT-OUT PARTS | All other coded items' });
    addTemplateRow(76, Object.fromEntries(Array.from({ length: 22 }, function (_, i) { var cell = oldBom.getCell(76, i + 1); return [i + 1, cell.type === ExcelJS.ValueType.Formula ? null : cell.value]; })));
    var bopStart = ws.rowCount + 1;
    var boughtRows = [], boughtSum = 0, boughtPriced = 0;
    boughtItems.forEach(function (line, i) {
      var wt = pdfDrawingWeight(line), qty = qtyById[line.id], rateTxt = line.rate == null ? '' : String(line.rate).trim(), rate = rateTxt === '' ? null : Number(rateTxt);
      if (rate != null && !Number.isFinite(rate)) rate = null;
      var rowNo = addTemplateRow(77, { 2:i + 1, 3:String(line.partNo || ''), 4:quoteDescription(line, mainMeta), 12:qty, 13:wt, 14:wt == null ? null : wt * qty, 17:rate });
      if (rate != null) { setValue(ws.getCell('U' + rowNo), { formula: 'L' + rowNo + '*Q' + rowNo, result: qty * rate }); ws.getCell('Q' + rowNo).numFmt = '0.00'; ws.getCell('U' + rowNo).numFmt = '0.00'; boughtRows.push(rowNo); boughtSum += qty * rate; boughtPriced++; }
    });
    var boughtTotalRow = null;
    if (boughtItems.length) {
      boughtTotalRow = addTemplateRow(71, { 17:'TOTAL B' });
      if (boughtRows.length) { setValue(ws.getCell('U' + boughtTotalRow), { formula: 'SUM(' + boughtRows.map(function (r) { return 'U' + r; }).join(',') + ')', result: boughtSum }); ws.getCell('U' + boughtTotalRow).numFmt = '0.00'; }
    }
    var boughtComplete = boughtPriced === boughtItems.length;

    // ---- C-F: process sections, laid out as in the sample working sheet ----
    var NUMF = '0.00';
    function rateOf(key) { var v = rates[key]; if (v === undefined || v === null || v === '') return null; v = Number(v); return Number.isFinite(v) ? v : null; }
    function headerOf(srcRow) { return Object.fromEntries(Array.from({ length: 22 }, function (_, i) { var cell = oldBom.getCell(srcRow, i + 1); return [i + 1, cell.type === ExcelJS.ValueType.Formula ? null : cell.value]; })); }
    function sectionHead(titleSrc, headSrc, titleText) {
      addTemplateRow(3, {});
      var r = addTemplateRow(titleSrc, { 2:titleText }); ws.mergeCells('B' + r + ':V' + r);
      addTemplateRow(headSrc, headerOf(headSrc));
    }
    function fx(addr, formula, result) { var cell = ws.getCell(addr); setValue(cell, { formula: formula, result: result }); cell.numFmt = NUMF; }
    function numCell(addr, v) { var cell = ws.getCell(addr); if (v != null) { setValue(cell, v); cell.numFmt = NUMF; } }
    function findings(line, re) { return (line.operationFindings || []).filter(function (f) { return re.test(f.process); }).map(function (f) { return f.evidence; }).filter(Boolean).join(' · '); }
    function qtyOf(line) { return qtyById[line.id] || 1; }
    var cutLines = bomItems.filter(function (l) { return Number(l.cutLengthMm) > 0 || findings(l, /cutting/i); });
    var weldLines = bomItems.filter(function (l) { return Number(l.weldLengthMm) > 0 || findings(l, /welding|weld symbol/i); });
    var machineRows = [];
    bomItems.forEach(function (l) {
      var found = (l.operationFindings || []).filter(function (f) { return /machining/i.test(f.process); });
      if (found.length) found.forEach(function (f) { machineRows.push({ line: l, evidence: String(f.evidence || 'Machining feature found') }); });
      else if (Number(l.machiningLengthMm) > 0) machineRows.push({ line: l, evidence: 'Machining path / depth' });
    });
    var cutTotalRow = null, cutComplete = true, weldTotalRow = null, weldComplete = true, machTotalRow = null, finishTotalRow = null, finishComplete = false;

    // C. PLASMA CUTTING = cut length (m) x thickness x R_CUT (Rs/m/mm)
    {
      sectionHead(94, 95, 'C. PLASMA CUTTING  |  total cut path per piece from the drawing (outer + holes) x thickness x rate');
      var cutRows = [], cutSum = 0, rCut = rateOf('R_CUT');
      cutLines.forEach(function (line, i) {
        var mm = Number(line.cutLengthMm), perPc = mm > 0 ? mm / 1000 : null, thk = Number(line.thk), q = qtyOf(line), thkOk = Number.isFinite(thk) && thk > 0;
        var r = addTemplateRow(96, { 2:i + 1, 3:String(line.partNo || ''), 4:findings(line, /cutting/i) || (perPc ? 'Extracted total cut path' : 'Cutting feature found; length needs verification'), 8:thkOk ? thk : null, 9:q });
        numCell('G' + r, perPc);
        if (perPc != null) fx('J' + r, 'G' + r + '*I' + r, perPc * q);
        if (rCut != null) numCell('K' + r, rCut);
        if (perPc != null && thkOk && rCut != null) { var cost = perPc * q * thk * rCut; fx('L' + r, 'J' + r + '*H' + r + '*K' + r, cost); cutRows.push(r); cutSum += cost; } else cutComplete = false;
      });
      if (!cutLines.length) { var rc = addTemplateRow(96, {}); fx('J' + rc, 'G' + rc + '*I' + rc, 0); fx('L' + rc, 'J' + rc + '*H' + rc + '*K' + rc, 0); cutRows.push(rc); }
      cutTotalRow = addTemplateRow(71, { 11:'TOTAL C' });
      if (cutRows.length) fx('L' + cutTotalRow, 'SUM(' + cutRows.map(function (r) { return 'L' + r; }).join(',') + ')', cutSum);
      cutComplete = cutComplete && (cutRows.length === cutLines.length || !cutLines.length);
    }

    // D. WELDING = run-metres x R_WELD (Rs/run-m)
    {
      sectionHead(163, 164, 'D. WELDING  |  weld run length from the drawing x rate (fillet, single pass; bevel not in Base Price Master)');
      var weldRows = [], weldRunRows = [], weldSum = 0, weldRunSum = 0, rWeld = rateOf('R_WELD');
      weldLines.forEach(function (line, i) {
        var mm = Number(line.weldLengthMm), mmOk = mm > 0, q = qtyOf(line), ev = findings(line, /welding|weld symbol/i);
        var sz = (ev.match(/(?:FILLET|FW)\s*(\d+(?:\.\d+)?)\s*(?:mm)?|(\d+(?:\.\d+)?)\s*mm\s*(?:FILLET|FW)/i) || []), size = sz[1] || sz[2] || null;
        var r = addTemplateRow(165, { 2:i + 1, 3:String(line.partNo || ''), 4:[line.desc, ev].filter(Boolean).join(' · ') || (mmOk ? 'Extracted weld run length' : 'Weld callout found; run length needs verification'), 5:ev && /BUTT/i.test(ev) ? 'BUTT' : (size ? 'FILLET' : null), 6:size ? Number(size) : null, 7:mmOk ? mm : null, 8:q, 9:1, 10:1, 22:(line.operationSources || {}).weldLengthMm || 'Drawing callout / extracted measurement' });
        if (mmOk) {
          var run = mm / 1000 * q; fx('K' + r, 'G' + r + '/1000*H' + r + '*I' + r + '*J' + r, run); weldRunRows.push(r); weldRunSum += run;
          if (rWeld != null) { fx('U' + r, 'K' + r + '*' + rWeld, run * rWeld); weldRows.push(r); weldSum += run * rWeld; } else weldComplete = false;
        } else weldComplete = false;
      });
      if (!weldLines.length) { var rw = addTemplateRow(165, {}); fx('K' + rw, 'G' + rw + '/1000*H' + rw + '*I' + rw + '*J' + rw, 0); fx('U' + rw, 'K' + rw + '*' + (rWeld == null ? 0 : rWeld), 0); weldRunRows.push(rw); weldRows.push(rw); }
      weldTotalRow = addTemplateRow(71, { 4:'TOTAL D - ACTUAL WELDING', 17:'TOTAL D' });
      if (weldRunRows.length === weldLines.length || !weldLines.length) fx('K' + weldTotalRow, 'SUM(' + weldRunRows.map(function (r) { return 'K' + r; }).join(',') + ')', weldRunSum);
      if (weldRows.length) fx('U' + weldTotalRow, 'SUM(' + weldRows.map(function (r) { return 'U' + r; }).join(',') + ')', weldSum);
      weldComplete = weldComplete && (weldRows.length === weldLines.length || !weldLines.length);
    }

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

    // F. SHOT BLAST + PAINT. Quantities come from this job's drawing weight; nothing is copied from the reference workbook.
    var drawWt = hasBomWeight ? bomWeightSum : null, rBlast = rateOf('R_BLAST'), rPaint = rateOf('R_PAINT'), finishRowsList = [], finishSum = 0;
    sectionHead(249, 250, 'F. SHOT BLAST + PAINT  |  shot blasting = drawing weight x rate; painting: enter area / weight and rate');
    var rb = addTemplateRow(251, { 2:1, 3:'Shot blasting (kg)', 17:rBlast }); ws.mergeCells('C' + rb + ':L' + rb); numCell('M' + rb, drawWt);
    fx('U' + rb, 'M' + rb + '*Q' + rb, drawWt != null && rBlast != null ? drawWt * rBlast : 0); finishRowsList.push(rb); if (drawWt != null && rBlast != null) finishSum += drawWt * rBlast;
    var rp = addTemplateRow(251, { 2:2, 3:'Painting (area / weight to be entered)', 17:rPaint }); ws.mergeCells('C' + rp + ':L' + rp);
    fx('U' + rp, 'M' + rp + '*Q' + rp, 0); finishRowsList.push(rp);
    finishTotalRow = addTemplateRow(71, { 17:'TOTAL F' });
    fx('U' + finishTotalRow, 'SUM(' + finishRowsList.map(function (r) { return 'U' + r; }).join(',') + ')', finishSum);
    finishComplete = drawWt != null && rBlast != null;

    // PART COST = A + B + C + D + E + F. Shown only when every section is fully priced.
    addTemplateRow(3, {});
    var partParts = [], partSum = 0, partComplete = netRows.length === bomItems.length && bomItems.length > 0;
    if (partComplete) { partParts.push('U' + rmWeightTotalRow); partSum += netSum; }
    if (boughtItems.length) { if (boughtComplete && boughtTotalRow) { partParts.push('U' + boughtTotalRow); partSum += boughtSum; } else partComplete = false; }
    if (cutComplete) { partParts.push('L' + cutTotalRow); partSum += cutSum; } else partComplete = false;
    if (weldComplete) { partParts.push('U' + weldTotalRow); partSum += weldSum; } else partComplete = false;
    if (machTotalRow) partParts.push('P' + machTotalRow);
    if (machineRows.length) partComplete = false;
    partParts.push('U' + finishTotalRow); partSum += finishSum; if (!finishComplete) partComplete = false;
    var partRow = addTemplateRow(255, { 2:'PART COST = A + B + C + D + E + F  (no other process, no mark-ups, no transport)' + (partComplete ? '' : '  |  NOT SHOWN: a section is unpriced, missing a length/rate, or has machining without an approved rate') });
    ws.mergeCells('B' + partRow + ':T' + partRow);
    if (partComplete) fx('U' + partRow, partParts.join('+'), partSum);
    ws.mergeCells('B1:V1'); ws.mergeCells('B2:V2'); ws.mergeCells('B4:V4'); ws.mergeCells('B' + bopHead + ':V' + bopHead);
    for (var br = bopStart; br < bopStart + boughtItems.length; br++) ws.mergeCells('D' + br + ':K' + br);
    wb.removeWorksheet(oldBom.id);
    ws.name = sheetName;
    ws.views = [{ state: 'frozen', xSplit: 3, ySplit: 5, topLeftCell: 'D6', activeCell: 'D6', zoomScale: 100 }];
    wb.creator = 'Quotation Generation Website'; wb.lastModifiedBy = input.details && input.details.generatedBy || 'Quotation team'; wb.title = 'BOM and bought-out parts'; wb.subject = 'Separated BOM and bought-out parts with quantities';
    wb.views = [{ x:0, y:0, width:23256, height:12456, firstSheet:0, activeTab:0, visibility:'visible' }];
    wb.worksheets.forEach(function (sheet) { if (sheet.properties) sheet.properties.outlineProperties = undefined; });
    return cleanCopy(wb).xlsx.writeBuffer().then(function (buffer) { return new Blob([buffer], { type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }); });
  }
  async function build(input) {
    input = Object.assign({}, input || {});
    // Always use the live database-backed Masters & Price List CA at export time.
    if (window.BASE_PRICE && typeof window.BASE_PRICE.getValue === 'function') {
      var liveCa = Number(window.BASE_PRICE.getValue('R_CA'));
      if (Number.isFinite(liveCa) && liveCa >= 0) input.ca = liveCa;
      input.rates = Object.assign({}, window.BASE_PRICE.values);
    }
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
  window.RFQ_QUOTE_OUTPUT = { diagnose: diagnose, summarizeAssembly: summarizeAssembly, calculateRmWeight: calculateRmWeight, calculateRmRate: calculateRmRate, build: build, quoteDrawingRef: quoteDrawingRef, quoteDescription: quoteDescription, quoteGrade: quoteGrade, requiredParameters: REQUIRED.slice(), conflicts: CONFLICTS.slice() };
})();
