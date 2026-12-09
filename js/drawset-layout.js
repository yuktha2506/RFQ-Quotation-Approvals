/* Folder layout and part-number matching for structured RFQ drawing sets. */
var DRAWSET_LAYOUT = (function () {
  'use strict';
  var norm = function (s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); };
  function part(value) {
    var stem = String(value || '').toUpperCase().trim().replace(/\.(?:PDF|DXF)$/i, '');
    var revision = stem.match(/[-_\s]+REV(?:ISION)?[\s._-]*([A-Z0-9]+)$/);
    if (revision) stem = stem.slice(0, revision.index);
    stem = stem.replace(/[-_\s]+DXF$/, '');
    return { key: norm(stem), number: stem, revision: revision ? revision[1] : '' };
  }
  function folder(rel) {
    var segments = String(rel || '').split(/[\\/]/).slice(0, -1);
    var main = segments.findIndex(function (name) { return /^MAINDRAWINGS?$/.test(norm(name)); });
    if (main < 0) return { inMain: false, scope: '', assembly: '' };
    return { inMain: true, scope: segments.slice(0, main + 2).join('/').toUpperCase(), assembly: segments[main + 1] || '' };
  }
  function classify(files) {
    var mainByKey = new Map(), pdfs = [];
    for (var file of files) {
      if ((file.type || (file.name.match(/\.([^.]+)$/) || [])[1] || '').toLowerCase() !== 'pdf') continue;
      var location = folder(file.rel || file.path), name = part(file.name);
      pdfs.push(file);
      if (!location.inMain || !name.key || (location.assembly && part(location.assembly).key !== name.key)) continue;
      var key = location.scope + '/' + name.key, previous = mainByKey.get(key);
      if (!previous || newer(file, previous) < 0) mainByKey.set(key, file);
    }
    var mains = Array.from(mainByKey.values()), selected = new Set(mains);
    var supporting = [], children = [];
    pdfs.forEach(function (file) {
      if (selected.has(file)) return;
      (folder(file.rel || file.path).inMain ? supporting : children).push(file);
    });
    return { mains: mains, children: children, supporting: supporting };
  }
  function newer(a, b) {
    return part(b.name).revision.localeCompare(part(a.name).revision, 'en', { numeric: true });
  }
  function picker(files, usable) {
    var byKey = new Map();
    files.filter(usable).forEach(function (file) {
      var keys = new Set([part(file.name).key, part(file.detail && file.detail.drgNo).key]);
      keys.delete('');
      keys.forEach(function (key) {
        if (!byKey.has(key)) byKey.set(key, []);
        byKey.get(key).push(file);
      });
    });
    return function (value, scope) {
      var target = part(value), candidates = byKey.get(target.key) || [];
      if (target.revision) candidates = candidates.filter(function (file) { return part(file.name).revision === target.revision; });
      var local = scope ? candidates.filter(function (file) { return folder(file.rel).scope === scope; }) : [];
      var common = candidates.filter(function (file) { return !folder(file.rel).inMain; });
      var pool = local.length ? local : common.length ? common : candidates;
      var named = pool.filter(function (file) { return part(file.name).key === target.key; });
      if (named.length) pool = named;
      if (!pool.length) return null;
      if (!local.length && !common.length && new Set(pool.map(function (file) { return folder(file.rel).scope; })).size > 1) return null;
      pool = pool.slice().sort(newer);
      var first = pool[0];
      return pool.some(function (file) { return file !== first && newer(first, file) === 0 && file.hash !== first.hash; }) ? null : first;
    };
  }
  function assemblyPlan(layout, dxfs) {
    var readPdf = function (file) { return !!file.detail; };
    var main = picker(layout.mains, function () { return true; });
    var child = picker(layout.children.concat(layout.supporting), readPdf);
    var cad = picker(dxfs, readPdf);
    var declared = new Set(layout.mains), nested = new Set();
    var bom = function (file) { return (file.detail && file.detail.children) || []; };
    layout.mains.forEach(function (root) {
      var scope = folder(root.rel).scope, pending = [root], seen = new Set([root]);
      while (pending.length) {
        for (var row of bom(pending.pop())) {
          var next = main(row.partNo, scope) || child(row.partNo, scope);
          if (!next || seen.has(next)) continue;
          seen.add(next);
          if (declared.has(next)) nested.add(next);
          else pending.push(next);
        }
      }
    });
    var included = new Set(), roots = [];
    function expand(file, scope, parents, row, dxf) {
      var node = { file: file, row: row, dxf: dxf, children: [] };
      if (!file || parents.has(file)) return node;
      if (declared.has(file)) { included.add(file); scope = folder(file.rel).scope; }
      parents.add(file);
      node.children = bom(file).map(function (item) {
        var drawing = main(item.partNo, scope) || child(item.partNo, scope);
        var partNo = part(item.partNo), revision = partNo.revision || (drawing && part(drawing.name).revision);
        var dxf = cad(revision ? partNo.number + '-REV-' + revision : partNo.number, scope);
        return expand(drawing, scope, parents, item, dxf);
      });
      parents.delete(file);
      return node;
    }
    layout.mains.filter(function (file) { return !nested.has(file); }).concat(layout.mains).forEach(function (file) {
      if (!included.has(file)) roots.push(expand(file, folder(file.rel).scope, new Set(), null, null));
    });
    return roots;
  }
  function worksheetGroups(state) {
    var mains = state.setMains || [];
    if (mains.length < 2) return [];
    var groups = mains.map(function (drawing) { return { drawing: drawing, lines: [], references: [] }; });
    var byDrawing = new Map(), byPart = new Map(), children = new Map();
    groups.forEach(function (group) {
      var ref = group.drawing.ref;
      if (ref && ref.n != null) byDrawing.set(ref.n, group);
      byPart.set(part(group.drawing.partNo).key, group);
    });
    state.lines.forEach(function (line) {
      var parent = line.parentId || null;
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(line);
    });
    var other = { drawing: { partNo: 'Other BOM lines' }, lines: [], references: [] };
    function add(line, group, level) {
      var own = line.mainAssembly && (byDrawing.get(line.mainDrawingId) || byPart.get(part(line.partNo).key));
      if (own && own !== group) {
        if (group !== other) group.references.push({ line: line, group: own });
        if (own.lines.length) return;
        group = own;
        level = 0;
        group.lines.push(Object.assign({}, line, { parentId: null, level: 0, qty: 1 }));
      } else group.lines.push(Object.assign({}, line, { level: level }));
      (children.get(line.id) || []).forEach(function (child) { add(child, group, level + 1); });
    }
    (children.get(null) || []).forEach(function (line) { add(line, other, 0); });
    if (other.lines.length) groups.push(other);
    return groups;
  }
  function sheetName(used, partNo, prefix) {
    var base = ((prefix || '') + partNo).replace(/[\\/:*?\[\]]/g, '-').trim().replace(/^'+|'+$/g, '') || 'BOM';
    if (/^history$/i.test(base)) base += ' BOM';
    var name = base.slice(0, 31).replace(/'+$/, '');
    for (var i = 2; used.has(name.toUpperCase()); i++) {
      var suffix = ' (' + i + ')';
      name = base.slice(0, 31 - suffix.length) + suffix;
    }
    used.add(name.toUpperCase());
    return name;
  }
  return { classify: classify, assemblyPlan: assemblyPlan, part: part, worksheetGroups: worksheetGroups, sheetName: sheetName };
})();
if (typeof module !== 'undefined') module.exports = DRAWSET_LAYOUT;
