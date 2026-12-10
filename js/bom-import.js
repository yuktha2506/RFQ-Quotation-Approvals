(function (root) {
  'use strict';
  var fields = [
    ['level', 'Level', 'level lvl bomlevel indent'],
    ['parent', 'Parent part no', 'parent parentpartno parentpart parentpartnumber parentitem assembly assyno'],
    ['item', 'Item / position', 'item itemno pos position sno slno srno findno no serialno'],
    ['part', 'Part number', 'partno partnumber part drgno drawingno drawingnumber dwgno code itemcode partcode childpartno childpartnumber component componentno componentnumber materialnumber materialno'],
    ['desc', 'Description', 'description desc partname name title itemdescription componentdescription materialdescription'],
    ['qty', 'Quantity', 'qty quantity nos nooff qtyassy qtyperassy qtynos quantitynos qtyrequired requiredqty noofpcs noofpieces qtyperpc qtyperset pieces pcs'],
    ['material', 'Material / grade', 'material grade matl moc materialgrade spec rawmaterialgr rawmaterialgrade rawmaterialgrasperdrawing'],
    ['thk', 'Thickness', 'thk thickness thksec'],
    ['length', 'Length', 'length len lg l la'],
    ['width', 'Width', 'width breadth b'],
    ['tubeLength', 'Tube length', 'tubelen tubelength tubelg tublg tubelgtag'],
    ['size', 'Size', 'size dimension dimensions stocksize'],
    ['weight', 'Weight (kg per piece)', 'weight wt mass unitwt weightkg wtkg unitweight weightkgpc weightkgperpiece weightperpc drgwtpc drawingwtpc drgkgpc drawingweightperpiece partweight partweightkg wtperpc unitweightkg'],
    ['kind', 'Type (RM / BOP / Plate)', 'type kind category rmbop makebuy itemtype typermbop platetubeibeamrodsection'],
    ['rate', 'Rate', 'rate price unitprice cost unitrate rmrate rmraterskg raterskg raters rateperkg'],
    ['remarks', 'Remarks', 'remarks remark notes make descriptionremark'],
  ];
  var keys = new Map();
  fields.forEach(function (field) { field[2].split(' ').forEach(function (alias) { keys.set(alias, field[0]); }); });
  var hierarchy = ['mainpartl1', 'childpartl2', 'subchildl3', 'subsubchildl4'];
  var text = function (value) { return value == null ? '' : value instanceof Date ? value.toISOString().slice(0, 10) : String(value).trim(); };
  var key = function (value) { return text(value).toLowerCase().replace(/[^a-z0-9]/g, ''); };
  var footer = /^(?:sub\s*total|grand\s*total|total)(?:\s*\([^)]*\)|\s*[a-f]|\s*:)?$/i;
  var indexOfHeading = function (headers, name) { return headers.findIndex(function (label) { return key(label) === name; }); };

  // A formula saved without a calculated value (files written by libraries, never opened in Excel) is read when it is
  // a plain number expression or a reference to another cell of the same sheet; anything else stays empty.
  function formulaValue(formula, sheet, depth) {
    var f = String(formula || '').replace(/^=/, '').trim();
    if (/^[0-9+\-*\/().\s]+$/.test(f) && /\d/.test(f)) { try { var n = Function('"use strict";return (' + f + ')')(); return isFinite(n) ? n : ''; } catch (e) { return ''; } }
    var ref = f.match(/^\$?([A-Z]{1,3})\$?(\d+)$/);
    if (ref && sheet && depth < 5) return cellValue(sheet.getCell(ref[1] + ref[2]).value, sheet, depth + 1);
    return '';
  }
  function cellValue(value, sheet, depth) {
    depth = depth || 0;
    if (!value || typeof value !== 'object' || value instanceof Date) return value;
    if ('result' in value && value.result != null) return cellValue(value.result, sheet, depth);
    if (value.formula || value.sharedFormula) return formulaValue(value.formula || value.sharedFormula, sheet, depth);
    if (value.richText) return value.richText.map(function (run) { return run.text; }).join('');
    return value.text || '';
  }
  function worksheetRows(sheet) {
    var rows = [];
    sheet.eachRow(function (row, number) {
      var cells = [];
      row.eachCell(function (cell, col) {
        if (!cell.isMerged || cell.master.address === cell.address) cells[col - 1] = text(cellValue(cell.value, sheet, 0));
      });
      if (cells.some(Boolean)) rows.push({ number: number, cells: cells });
    });
    return rows;
  }
  function columns(headers) {
    var map = {};
    headers.forEach(function (label, col) {
      var name = key(label), field = keys.get(name) || keys.get(name.replace(/(?:mm|kgs?|inr|rs)$/, ''));
      if (field && map[field] == null) map[field] = col;
    });
    var partColumns = hierarchy.map(function (name) { return indexOfHeading(headers, name); });
    if (partColumns[0] >= 0 && partColumns[1] >= 0) map.part = partColumns[0];
    var legacy = indexOfHeading(headers, 'childpartno') >= 0 && indexOfHeading(headers, 'rawmaterialsize') >= 0;
    if (legacy) {
      var assembly = indexOfHeading(headers, 'subassyno');
      var thickness = indexOfHeading(headers, 'h');
      var sectionWidth = indexOfHeading(headers, 'a');
      if (assembly >= 0) map.parent = assembly;
      if (thickness >= 0) map.thk = thickness;
      else if (sectionWidth >= 0 && map.width != null && indexOfHeading(headers, 'w') >= 0) {
        map.length = sectionWidth;
        map.thk = indexOfHeading(headers, 'w');
        map.tubeLength = indexOfHeading(headers, 'finishsizel');
      } else map.tubeLength = indexOfHeading(headers, 'finishsizel');
      if (map.tubeLength === -1) delete map.tubeLength;
    }
    return { map: map, partColumns: partColumns, legacy: legacy };
  }
  function table(name, rows, sheetName) {
    var best = null;
    rows.forEach(function (row, i) {
      var headers = Array.from(row.cells, text);
      var mapping = columns(headers), map = mapping.map;
      if (map.part == null && map.desc == null) return;
      var count = Object.keys(map).length;
      if (count < 2 || (map.part == null && map.qty == null)) return;
      if (best && best.legacy && mapping.legacy) return;
      var score = count + (map.part != null ? 3 : 0) + (map.qty != null ? 3 : 0);
      if (!best || score > best.score) best = { name: name, sheetName: sheetName, headers: headers,
        map: map, partColumns: mapping.partColumns, legacy: mapping.legacy,
        start: i + 1, headerRow: row.number, score: score, data: rows };
    });
    return best;
  }
  function tables(workbook) {
    return workbook.worksheets.filter(function (sheet) {
      return sheet.state === 'visible' && !/^(?:\d+\s+customer quote|2\s+main|cost summary|(?:cutting|welding|machining|painting)\s+cost)$/i.test(sheet.name.trim());
    }).map(function (sheet) {
      return table(sheet.name, worksheetRows(sheet), sheet.name);
    }).filter(function (candidate) {
      return candidate && readRows(candidate, candidate.map).length;
    }).sort(function (a, b) {
      return Number(/^(?:bom|bill of materials|2a raw material)$/i.test(b.name)) -
        Number(/^(?:bom|bill of materials|2a raw material)$/i.test(a.name)) || b.score - a.score;
    });
  }
  function readRows(source, mapping) {
    var rows = [], map = mapping, hierarchyMode = map.part != null && map.part === source.partColumns[0];
    var extendedQty = hierarchyMode && key(source.headers[map.qty]) === 'qtyperset';
    var parentQuantities = [], bought = false, sectionKind = source.legacy ? 'PLATE' : '';
    var workingSheet = /^03\s/i.test(source.sheetName || '');
    for (var record of source.data.slice(source.start)) {
      var cells = record.cells, first = cells.find(Boolean) || '';
      if (source.legacy && /^RAW MATERIAL SUMMARY$/i.test(first)) break;
      if (source.legacy && /^BOUGHT[- ]OUTS$/i.test(first)) {
        map = { item: map.item, part: map.part, desc: map.material, qty: map.qty, rate: map.rate, remarks: map.remarks };
        bought = true;
        continue;
      }
      if (source.legacy && /^(?:(?:SQ|REC) TUBE|ROD|I BEAM \/ SECTION)$/i.test(first)) {
        sectionKind = /TUBE/i.test(first) ? 'TUBE' : /ROD/i.test(first) ? 'BAR' : 'SECTION';
        continue;
      }
      if (workingSheet && /^[C-Z]\.\s/i.test(first)) break;
      if (workingSheet && /^B\.\s+BOUGHT/i.test(first)) { bought = true; continue; }
      if (footer.test(first)) continue;
      var repeated = columns(cells).map;
      if (repeated.part != null && (repeated.qty != null || repeated.desc != null)) {
        if (!bought && key(cells[repeated.part]) !== key(source.headers[mapping.part])) continue;
        map = Object.assign({}, mapping);
        Object.keys(Object.assign({}, source.map, repeated)).forEach(function (field) {
          if (mapping[field] === source.map[field] && (!bought || field !== 'kind')) map[field] = repeated[field];
        });
        continue;
      }
      var row = {};
      Object.keys(map).forEach(function (field) { row[field] = text(cells[map[field]]); });
      if (source.legacy && !bought) {
        if (row.parent && row.part && !row.qty && !row.material) {
          row.desc = row.part; row.part = row.parent; row.parent = ''; row.kind = 'ASSY';
        } else {
          if (!row.qty || !row.part) continue;
          if (row.parent === row.part) row.parent = '';
          row.kind = sectionKind;
          if (sectionKind === 'BAR') { row.length = ''; row.width = ''; row.thk = ''; }
        }
      }
      if (hierarchyMode) {
        var depth = source.partColumns.findIndex(function (col) { return col >= 0 && text(cells[col]); });
        if (depth < 0) continue;
        row.part = text(cells[source.partColumns[depth]]);
        row.level = String(depth + 1);
        var qty = Number(row.qty);
        if (extendedQty && qty > 0) {
          parentQuantities[depth] = qty;
          if (depth > 0 && parentQuantities[depth - 1] > 0) row.qty = String(qty / parentQuantities[depth - 1]);
        }
        parentQuantities.length = depth + 1;
      }
      if (bought) {
        row.kind = 'BOP';
        if (source.legacy && !row.qty) continue;
        if (row.part === '-') row.part = '';
      }
      if ((!row.part && !row.desc) || footer.test(row.part || row.desc)) continue;
      rows.push(row);
    }
    return rows;
  }
  var api = { fields: fields, table: table, tables: tables, readRows: readRows };
  if (typeof module !== 'undefined') module.exports = api;
  else root.RFQ_BOM_IMPORT = api;
})(typeof window === 'undefined' ? null : window);
