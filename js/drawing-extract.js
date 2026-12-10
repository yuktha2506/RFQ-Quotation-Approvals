/* Drawing measurement extraction for PDF annotations, ASCII DXF geometry and STEP annotations.
   Only explicitly operation-labelled dimensions and geometry on operation-named layers are assigned. */
(function () {
  'use strict';
  var OPS = [
    { key: 'cutLengthMm', label: 'cut', title: 'Cutting', re: /(?:(?:TOTAL\s+)?CUT(?:TING)?\s*(?:PATH|PROFILE|PERIMETER|RUN|LENGTH|LEN)|(?:PROFILE|LASER|PLASMA|WATER\s*JET|OXY(?:GEN)?\s*FUEL|SHEAR(?:ING)?|SAW(?:ING)?)\s*(?:CUT(?:TING)?\s*)?(?:PATH|LENGTH|LEN))/i, layer: /CUT|PROFILE|LASER|PLASMA|WATER.?JET|OXY|SHEAR|SAW|CONTOUR/i },
    { key: 'bendLengthMm', label: 'bend', title: 'Bending', re: /(?:BEND(?:ING)?\s*(?:(?:LINE|FLANGE|DEVELOPED)\s*)?(?:LENGTH|LEN)|FOLD\s*(?:LINE\s*)?(?:LENGTH|LEN)|ROLL(?:ING)?\s*(?:LENGTH|LEN))/i, layer: /BEND|FOLD|CREASE|ROLL/i },
    { key: 'weldLengthMm', label: 'weld', title: 'Welding', re: /(?:(?:TOTAL\s+)?WELD(?:ING)?\s*(?:(?:RUN|BEAD|SEAM|JOINT|FILLET)\s*)?(?:LENGTH|LEN)|WELD\s*(?:RUN|BEAD|SEAM)\s*(?:LENGTH|LEN))/i, layer: /WELD/i },
    { key: 'machiningLengthMm', label: 'machining', title: 'Machining', re: /(?:(?:MACHIN(?:ING|ED)|MILL(?:ING)?|TURN(?:ING)?|BOR(?:ING|E)|GRIND(?:ING)?)\s*(?:PATH|TRAVEL|PASS|LENGTH|LEN)|DRILL(?:ING)?\s*(?:DEPTH|TRAVEL|LENGTH|LEN))/i, layer: /MACH|MILL|TURN|BORE|GRIND|DRILL|HOLE/i }
  ];
  var unitMm = function (unit) { unit = String(unit || 'mm').toLowerCase(); return unit === 'm' || unit === 'meter' || unit === 'metre' ? 1000 : unit === 'cm' ? 10 : unit === 'in' || unit === 'inch' || unit === 'inches' ? 25.4 : unit === 'ft' ? 304.8 : 1; };
  function fromLabel(text, source) {
    var out = {}, warnings = [], all = String(text || '').replace(/[\u00a0]/g, ' ');
    OPS.forEach(function (op) {
      var values = [], re = new RegExp('(?:' + op.re.source + ')\\s*(?:[:=]\\s*)?([0-9][0-9,]*(?:\\.[0-9]+)?|\\.[0-9]+)\\s*(mm|millimeters?|millimetres?|cm|m|meters?|metres?|in(?:ches)?|ft)?\\b', 'ig'), match;
      while ((match = re.exec(all))) { var v = Number(match[1].replace(/,/g, '')) * unitMm(match[2]); if (Number.isFinite(v) && v > 0) values.push(v); }
      // A labelled value is safe to auto-apply only when it is unique. Different labelled values
      // may refer to separate parts or operations and must be reviewed rather than added together.
      var unique = Array.from(new Set(values.map(function (v) { return Math.round(v * 1000) / 1000; })));
      if (unique.length === 1) out[op.key] = { value: unique[0], source: source + ' labelled ' + op.label + ' measurement', confidence: 'explicit' };
      else if (unique.length > 1) warnings.push('Multiple ' + op.label + ' lengths found; values are retained for review and are not combined automatically.');
    });
    return { values: out, warnings: warnings };
  }
  function processFindings(text, pageNo) {
    var all=String(text||'').replace(/[\u00a0]/g,' '), findings=[], seen=new Set();
    function add(process,evidence,confidence){var key=process+'|'+evidence.toUpperCase();if(!seen.has(key)){seen.add(key);findings.push({process:process,evidence:evidence.trim().slice(0,180),page:pageNo||null,confidence:confidence});}}
    OPS.forEach(function(op){var re=new RegExp(op.re.source+'\\s*(?:[:=]\\s*)?([0-9][0-9,]*(?:\\.[0-9]+)?|\\.[0-9]+)\\s*(mm|millimeters?|millimetres?|cm|m|meters?|metres?|in(?:ches)?|ft)?\\b','ig'),m;while((m=re.exec(all)))add(op.title,m[0],'explicit');});
    // Record common manufacturing callouts as evidence, not as a length value.
    // In particular a hole count, weld size, pitch, or bend angle is not a run length.
    var rules=[
      ['Machining',/\b\d+\s*[x×]\s*(?:Ø|DIA\.?\s*)\d+(?:\.\d+)?(?:\s*(?:THRU|THROUGH|DEEP|DEPTH|MM))?/ig],
      ['Machining',/\b\d+\s*(?:HOLES?|DRILLED\s+HOLES?)\s*(?:Ø|DIA\.?\s*)\d+(?:\.\d+)?/ig],
      ['Machining',/\b(?:MACHINED?|MILL(?:ED|ING)?|TURN(?:ED|ING)?|BOR(?:ED|ING)|DRILL(?:ED|ING)?|TAPP?ED?|THREAD(?:ED|ING)?|REAMED?|COUNTERBORE|COUNTERSINK|SLOT(?:TED)?)\b[^\r\n]{0,90}/ig],
      ['Welding',/\b(?:FILLET|WELD(?:ED|ING)?|MIG|TIG|GMAW|GTAW|SMAW|FCAW|SAW)\b[^\r\n]{0,70}/ig],
      ['Bending',/\b(?:BEND(?:ING)?|PRESS\s*BRAKE|FOLD(?:ING)?|ROLL(?:ING)?|HEM(?:MING)?)\b[^\r\n]{0,70}/ig],
      ['Cutting',/\b(?:CUT(?:TING)?|LASER|PLASMA|PROFILE|WATER\s*JET|OXY(?:GEN)?\s*FUEL|SHEAR(?:ING)?|SAW(?:ING)?)\b[^\r\n]{0,70}/ig],
      ['Finishing',/\b(?:PAINT(?:ING)?|POWDER\s*COAT(?:ING)?|COAT(?:ING)?|PRIMER|SHOT\s*BLAST(?:ING)?|SAND\s*BLAST(?:ING)?|GALVAN(?:I[ZS]E|I[ZS]ING)|PLAT(?:E|ING))\b[^\r\n]{0,70}/ig]
    ];
    rules.forEach(function(rule){var re=new RegExp(rule[1].source,'ig'),m;while((m=re.exec(all)))add(rule[0],m[0],'review');});
    // Weld symbol text can specify size and pitch rather than total weld length.
    var weldSymbol=/\b\d+(?:\.\d+)?\s*(?:mm\s*)?(?:FILLET|FW)\b|\b(?:FILLET|FW)\s*\d+(?:\.\d+)?\s*(?:mm)?/ig,m;
    while((m=weldSymbol.exec(all)))add('Weld symbol / size',m[0],'review');
    return findings.slice(0,100);
  }
  function pdf(pages) {
    var text = (pages || []).map(function (page) { return page.map(function (it) { return it.str || ''; }).join(' '); }).join('\n');
    var result=fromLabel(text, 'PDF'), candidates=[], seen=new Set();
    (pages||[]).forEach(function(page,pageNo){page.forEach(function(it){var re=/\b(\d+(?:\.\d+)?)\s*(mm|cm|m|in|ft)\b/ig,m;while((m=re.exec(it.str||''))){var value=Number(m[1])*unitMm(m[2]),key=Math.round(value*10)/10;if(value>0&&!seen.has(key)){seen.add(key);candidates.push({value:key,unit:'mm',page:pageNo+1});}}});});
    result.dimensionCandidates=candidates.slice(0,30);
    var findingSeen=new Set(); result.findings=[];
    (pages||[]).forEach(function(page,pageNo){var pageText=page.map(function(it){return it.str||'';}).join(' ');processFindings(pageText,pageNo+1).forEach(function(f){var key=f.process+'|'+f.evidence.toUpperCase();if(!findingSeen.has(key)){findingSeen.add(key);result.findings.push(f);}});});
    if(!Object.keys(result.values).length)result.warnings.push('No operation-labelled lengths found. Dimension callouts are listed for manual assignment; ordinary dimensions are not assumed to be cut, bend, weld or machining lengths.');
    if (pages && pages.flatProfile) result.cutProfile = pages.flatProfile;
    return result;
  }
  // The supplementary contour page in a released Creo export contains unscaled
  // CAD paths at 72 points/inch, independently of the title sheet's view scale.
  async function pdfFlatProfile(document, pages, ops, getDetail) {
    if (pages.length !== 2) return null;
    var stamp = pages[1].map(function (item) { return item.str; }).join(' ').trim();
    var release = stamp.match(/^UNCONTROLLED DOCUMENT WHEN PRINTED\s*-\s*RELEASED\s*-\s*\d{2}-\d{2}-\d{4}\s+\d{2}:\d{2}:\d{2}\s*-\s*([A-Z0-9._-]+)$/i);
    if (!release) return null;
    var info = (await document.getMetadata()).info;
    if (!/^Creo Parametric\b/i.test(info.Creator || '') || !/^PDFsharp .+\(Original: Adobe PDF Library\b/i.test(info.Producer || '')) return null;
    var detail = getDetail();
    if (detail.assembly || detail.type !== 'PLATE' || !(detail.thk > 0 && detail.weight > 0) ||
        String(detail.drgNo).toUpperCase() !== release[1].toUpperCase()) return null;
    var page = await document.getPage(2);
    try {
      if (page.userUnit !== 1) return null;
      var paths = await page.getOperatorList(), geometry = [], pending = [], layers = [], config;
      // Allow only the strokes of the flat profile and the release stamp. A
      // transform, clip, image or fill can change what those coordinates mean.
      var allowed = new Set([ops.save, ops.restore, ops.setStrokeRGBColor, ops.setLineWidth, ops.setMiterLimit,
        ops.setLineCap, ops.setLineJoin, ops.beginText, ops.endText, ops.setFillRGBColor, ops.dependency,
        ops.setFont, ops.moveText, ops.showText]);
      for (var i = 0; i < paths.fnArray.length; i++) {
        var op = paths.fnArray[i], args = paths.argsArray[i];
        if (op === ops.beginMarkedContent || op === ops.beginMarkedContentProps) {
          if (pending.length) return null;
          if (args[0] === 'OC' && args[1]) {
            if (!config) config = await document.getOptionalContentConfig();
            layers.push(config.isVisible(args[1]));
          } else layers.push(true);
          continue;
        }
        if (op === ops.endMarkedContent) {
          if (pending.length || !layers.length) return null;
          layers.pop();
          continue;
        }
        if (layers.includes(false)) continue;
        if (op === ops.constructPath) {
          if (!appendPdfPath(args, ops, pending) || pending.length > 60000) return null;
        } else if (op === ops.stroke) {
          pending.forEach(function (edge) { geometry.push(edge); });
          pending = [];
        } else if (!allowed.has(op)) return null;
        if (geometry.length > 60000) return null;
      }
      if (pending.length || layers.length || geometry.length < 3) return null;
      var outline = profileSize(geometry, [], 25.4 / 72, 0.01);
      if (!outline || outline.cutProfile.unresolvedCount) return null;
      // The independently printed steel mass verifies the CAD units and that
      // the page shows the whole part at the expected size.
      var mass = outline.areaMm2 * detail.thk * 7.85e-6;
      if (!Number.isFinite(mass) || mass <= 0 || Math.abs(mass - detail.weight) > Math.max(0.055, detail.weight * 0.15)) return null;
      return Object.assign({ sourceType: 'PDF', page: 2 }, outline.cutProfile);
    } finally { page.cleanup(); }
  }
  function appendPdfPath(args, ops, edges) {
    var codes = args[0], points = args[1], at = 0, current, start;
    if (!points.every(Number.isFinite)) return false;
    function point() { var next = [points[at], points[at + 1]]; at += 2; return next; }
    function join(end) { edges.push({ start: current, end: end }); current = end; }
    function midpoint(a, b) { return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; }
    function distance(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }
    function cubic(a, b, c, d, depth) {
      // Compare the control polygon with the chord to bound length error.
      if (depth >= 12 || distance(a, b) + distance(b, c) + distance(c, d) - distance(a, d) < 0.0001) { join(d); return; }
      var ab = midpoint(a, b), bc = midpoint(b, c), cd = midpoint(c, d);
      var left = midpoint(ab, bc), right = midpoint(bc, cd), mid = midpoint(left, right);
      cubic(a, ab, left, mid, depth + 1); cubic(mid, right, cd, d, depth + 1);
    }
    for (var code of codes) {
      if (code === ops.moveTo) start = current = point();
      else if (!current) return false;
      else if (code === ops.lineTo) join(point());
      else if (code === ops.curveTo) cubic(current, point(), point(), point(), 0);
      else if (code === ops.closePath) join(start);
      else return false;
    }
    return at === points.length;
  }
  var TAU = 2 * Math.PI;
  var wrapAngle = function (angle) { return (angle % TAU + TAU) % TAU; };
  function arcEnds(center, radius, angle, sweep) {
    function at(a) { return [center[0] + radius * Math.cos(a), center[1] + radius * Math.sin(a)]; }
    return { start: at(angle), end: at(angle + sweep), arc: { center: center, radius: radius, angle: angle, sweep: sweep } };
  }
  function polyEdges(points, closed) {
    var edges = [];
    for (var i = 0, count = points.length - (closed ? 0 : 1); i < count; i++) {
      var p = points[i], q = points[(i + 1) % points.length], bulge = p[2];
      var edge = { start: p.slice(0, 2), end: q.slice(0, 2) };
      var dx = q[0] - p[0], dy = q[1] - p[1];
      if (bulge && (dx || dy)) {
        var offset = (1 / bulge - bulge) / 4;
        var center = [(p[0] + q[0]) / 2 - dy * offset, (p[1] + q[1]) / 2 + dx * offset];
        var angle = Math.atan2(p[1] - center[1], p[0] - center[0]);
        var sweep = 4 * Math.atan(bulge);
        edge.arc = { center: center, radius: Math.hypot(p[0] - center[0], p[1] - center[1]), angle: sweep < 0 ? angle + sweep : angle, sweep: Math.abs(sweep) };
      }
      edges.push(edge);
    }
    return edges;
  }
  function span(edges, angle) {
    var x = Math.cos(angle), y = Math.sin(angle), min = Infinity, max = -Infinity;
    function include(value) { min = Math.min(min, value); max = Math.max(max, value); }
    edges.forEach(function (edge) {
      include(edge.start[0] * x + edge.start[1] * y);
      include(edge.end[0] * x + edge.end[1] * y);
      var arc = edge.arc;
      if (!arc) return;
      var center = arc.center[0] * x + arc.center[1] * y;
      if (wrapAngle(angle - arc.angle) <= arc.sweep + 1e-9) include(center + arc.radius);
      if (wrapAngle(angle + Math.PI - arc.angle) <= arc.sweep + 1e-9) include(center - arc.radius);
    });
    return [min, max];
  }
  function edgeLength(edge) {
    return edge.arc ? edge.arc.radius * edge.arc.sweep : Math.hypot(edge.end[0] - edge.start[0], edge.end[1] - edge.start[1]);
  }
  function outlineSegments(edges) {
    var segments = [];
    edges.forEach(function (edge) {
      var arc = edge.arc;
      if (!arc) { segments.push([edge.start, edge.end]); return; }
      var count = Math.ceil(arc.sweep / (Math.PI / 90)), point = null;
      for (var i = 0; i <= count; i++) {
        var angle = arc.angle + arc.sweep * i / count;
        var next = [arc.center[0] + arc.radius * Math.cos(angle), arc.center[1] + arc.radius * Math.sin(angle)];
        if (point) segments.push([point, next]);
        point = next;
      }
    });
    return segments;
  }
  function traceContour(component, nodes) {
    var edge = component[0], at = edge.nodes[0], segments = [], length = 0;
    for (var i = 0; i < component.length; i++) {
      var forward = edge.nodes[0] === at;
      var next = edge.nodes[forward ? 1 : 0];
      var start = forward ? edge.start : edge.end;
      var path = outlineSegments([edge]);
      if (Math.hypot(path[0][0][0] - start[0], path[0][0][1] - start[1]) >
          Math.hypot(path[path.length - 1][1][0] - start[0], path[path.length - 1][1][1] - start[1])) {
        path.reverse();
        path = path.map(function (segment) { return [segment[1], segment[0]]; });
      }
      if (segments.length) bridge(segments[segments.length - 1][1], path[0][0]);
      path.forEach(function (segment) { segments.push(segment); });
      length += edgeLength(edge);
      edge = nodes.get(next).find(function (link) { return link !== edge; });
      at = next;
    }
    bridge(segments[segments.length - 1][1], segments[0][0]);
    return { segments: segments, length: length, area: Math.abs(segments.reduce(function (sum, segment) {
      return sum + segment[0][0] * segment[1][1] - segment[1][0] * segment[0][1];
    }, 0)) / 2 };
    function bridge(a, b) {
      var gap = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (gap > 1e-9) { segments.push([a, b]); length += gap; }
    }
  }
  function insideOutline(point, segments) {
    var inside = false, x = point[0], y = point[1];
    for (var segment of segments) {
      var a = segment[0], b = segment[1];
      if ((a[1] > y) !== (b[1] > y) && x < a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1])) inside = !inside;
    }
    return inside;
  }
  function circularDiameter(profile, tolerance) {
    var first = profile.edges[0].arc;
    if (!first) return 0;
    var sweep = 0;
    for (var edge of profile.edges) {
      var arc = edge.arc;
      if (!arc || Math.abs(arc.radius - first.radius) > tolerance ||
        Math.hypot(arc.center[0] - first.center[0], arc.center[1] - first.center[1]) > tolerance) return 0;
      sweep += arc.sweep;
    }
    var diameter = first.radius * 2;
    return Math.abs(sweep - TAU) < 1e-5 && [profile.x, profile.y].every(function (range) {
      return Math.abs(range[1] - range[0] - diameter) <= tolerance;
    }) ? diameter : 0;
  }
  // A circle drawn as a spline / many short chords: constant radius about the centroid and the area of a disc.
  function polygonDiameter(points, profile, tolerance) {
    var n = points.length; if (n < 8) return 0;
    var area = 0, cx = 0, cy = 0;
    for (var i = 0; i < n; i++) {
      var p = points[i], q = points[(i + 1) % n], cross = p[0] * q[1] - q[0] * p[1];
      area += cross; cx += (p[0] + q[0]) * cross; cy += (p[1] + q[1]) * cross;
    }
    area /= 2; if (Math.abs(area) < 1e-12) return 0;
    cx /= 6 * area; cy /= 6 * area;
    var radii = points.map(function (p) { return Math.hypot(p[0] - cx, p[1] - cy); });
    var mean = radii.reduce(function (t, r) { return t + r; }, 0) / n;
    var spread = Math.max.apply(null, radii) - Math.min.apply(null, radii);
    if (!(mean > 0) || spread > Math.max(tolerance * 2, mean * 0.01) ||
        Math.abs(Math.abs(area) - Math.PI * mean * mean) > Math.PI * mean * mean * 0.03) return 0;
    return ((profile.x[1] - profile.x[0]) + (profile.y[1] - profile.y[0])) / 2;
  }
  function profileSize(geometry, axisCircles, scale, gapMm, axisEdges) {
    var tolerance = (gapMm || 0.05) / scale, nodes = new Map(), cells = new Map(), seen = new Set(), profiles = [], next = 0;
    function key(point) {
      var x = Math.floor(point[0] / tolerance), y = Math.floor(point[1] / tolerance);
      for (var i = x - 1; i <= x + 1; i++) for (var j = y - 1; j <= y + 1; j++) {
        var cell = cells.get(i + ',' + j) || [];
        var match = cell.find(function (node) { return Math.hypot(node.point[0] - point[0], node.point[1] - point[1]) <= tolerance; });
        if (match) return match.id;
      }
      var name = x + ',' + y;
      if (!cells.has(name)) cells.set(name, []);
      var id = next++; cells.get(name).push({ point: point, id: id });
      return id;
    }
    // Duplicated entities (a circle or line drawn twice) would give a node four edges and hide a closed contour.
    var drawn = new Set(), round = function (v) { return Math.round(v / tolerance); };
    var edges = geometry.concat(axisEdges || []).filter(function (edge) {
      if (!edge.start.concat(edge.end).every(Number.isFinite)) return false;
      if (!edge.arc && Math.hypot(edge.start[0] - edge.end[0], edge.start[1] - edge.end[1]) <= tolerance) return false;
      var id = edge.arc
        ? ['A', round(edge.arc.center[0]), round(edge.arc.center[1]), round(edge.arc.radius), Math.round(edge.arc.angle * 1e4), Math.round(edge.arc.sweep * 1e4)].join(',')
        : ['L'].concat([[round(edge.start[0]), round(edge.start[1])], [round(edge.end[0]), round(edge.end[1])]].sort().map(String)).join(',');
      if (drawn.has(id)) return false;
      drawn.add(id); return true;
    });
    edges.forEach(function (edge) {
      var a = key(edge.start), b = edge.closed ? a : key(edge.end);
      edge.nodes = [a, b];
      edge.nodes.forEach(function (id) { if (!nodes.has(id)) nodes.set(id, []); nodes.get(id).push(edge); });
    });
    if (axisEdges && axisEdges.length) {
      // Legacy exports can put actual boundary segments on PRT_ALL_AXES. Keep
      // only unbranched chains that join two open ends of the primary geometry.
      var optional = new Set(axisEdges), used = new Set(), deadEnds = [];
      nodes.forEach(function (links, id) {
        if (links.length === 1 && optional.has(links[0])) deadEnds.push(id);
      });
      // Discard reference strokes that end without joining any other geometry.
      while (deadEnds.length) {
        var leaf = deadEnds.pop(), links = nodes.get(leaf);
        if (links.length !== 1 || !optional.has(links[0])) continue;
        var stub = links.pop(), other = stub.nodes[stub.nodes[0] === leaf ? 1 : 0];
        nodes.set(other, nodes.get(other).filter(function (edge) { return edge !== stub; }));
        deadEnds.push(other);
      }
      nodes.forEach(function (links, start) {
        if (links.filter(function (edge) { return !optional.has(edge); }).length !== 1) return;
        var chain = [], visited = new Set([start]), at = start;
        while (true) {
          var adjacent = nodes.get(at);
          var choices = adjacent.filter(function (edge) { return optional.has(edge) && edge !== chain[chain.length - 1]; });
          if (choices.length !== 1) return;
          var edge = choices[0];
          at = edge.nodes[edge.nodes[0] === at ? 1 : 0];
          if (visited.has(at)) return;
          visited.add(at); chain.push(edge);
          var primary = nodes.get(at).filter(function (link) { return !optional.has(link); }).length;
          if (!primary) continue;
          if (primary === 1 && nodes.get(at).length === 2) chain.forEach(function (link) { used.add(link); });
          return;
        }
      });
      edges = edges.filter(function (edge) { return !optional.has(edge) || used.has(edge); });
      nodes.forEach(function (links, id) {
        nodes.set(id, links.filter(function (edge) { return !optional.has(edge) || used.has(edge); }));
      });
    }
    var openCount = 0;
    for (var edge of edges) {
      if (seen.has(edge)) continue;
      var pending = [edge], component = [], closed = true;
      seen.add(edge);
      while (pending.length) {
        var current = pending.pop(); component.push(current);
        for (var id of current.nodes) {
          var links = nodes.get(id);
          if (links.length !== 2) closed = false;
          for (var link of links) { if (!seen.has(link)) { seen.add(link); pending.push(link); } }
        }
      }
      if (closed && (component.length >= 2 || component[0].closed)) {
        var px = span(component, 0), py = span(component, Math.PI / 2);
        var area = (px[1] - px[0]) * (py[1] - py[0]);
        if (area > 0) profiles.push({ edges: component, x: px, y: py, area: area });
      } else openCount++;
    }
    if (!profiles.length) return null;
    var outer = profiles.reduce(function (a, b) { return a.area >= b.area ? a : b; });
    // The outer contour must enclose all the geometry. Otherwise the file holds several parts, or the real outline is
    // broken and the largest closed contour found is only a hole.
    var extentX = span(edges, 0), extentY = span(edges, Math.PI / 2);
    function contains(outerSpan, all) { return all[0] >= outerSpan[0] - tolerance && all[1] <= outerSpan[1] + tolerance; }
    if (!contains(outer.x, extentX) || !contains(outer.y, extentY)) return null;
    // Check straight edges of the outer contour for a rotated flat blank. Arc extrema are included analytically.
    var angles = new Set([0]);
    outer.edges.forEach(function (e) {
      if (e.arc || angles.size >= 256) return;
      var angle = wrapAngle(Math.atan2(e.end[1] - e.start[1], e.end[0] - e.start[0])) % (Math.PI / 2);
      angles.add(Math.round(angle * 1000000) / 1000000);
    });
    var best = { w: outer.x[1] - outer.x[0], h: outer.y[1] - outer.y[0], area: outer.area };
    angles.forEach(function (angle) {
      var u = span(outer.edges, angle), v = span(outer.edges, angle + Math.PI / 2);
      var w = u[1] - u[0], h = v[1] - v[0];
      if (w * h < best.area) best = { w: w, h: h, area: w * h };
    });
    function mm(value) { return Math.round(value * scale * 1000) / 1000; }
    var traced = traceContour(outer.edges, nodes), netArea = traced.area;
    var holes = 0, holeCount = 0, otherCount = 0, unresolvedCount = openCount;
    if (profiles.length > 1 || axisCircles.length) {
      var boundary = traced.segments;
      var interiors = profiles.filter(function (item) { return item !== outer; });
      // Pro/ENGINEER can export real holes as circles on PRT_ALL_AXES. They may
      // contribute holes only after the outline has been verified independently.
      axisCircles.forEach(function (circle) {
        var x = span([circle], 0), y = span([circle], Math.PI / 2);
        if (!contains(outer.x, x) || !contains(outer.y, y) ||
            !outlineSegments([circle]).every(function (segment) { return insideOutline(segment[0], boundary); })) return;
        var alreadyTraced = interiors.some(function (item) {
          return [0, 1].every(function (i) { return Math.abs(item.x[i] - x[i]) <= tolerance && Math.abs(item.y[i] - y[i]) <= tolerance; });
        });
        if (!alreadyTraced) interiors.push({ axisCircle: true, edges: [circle], x: x, y: y, area: (x[1] - x[0]) * (y[1] - y[0]) });
      });
      var inner = interiors.map(function (item) {
        var circle = item.axisCircle && item.edges[0];
        var trace = circle ? { segments: outlineSegments([circle]), length: edgeLength(circle), area: Math.PI * circle.arc.radius ** 2 } : traceContour(item.edges, nodes);
        var pts = trace.segments.map(function (segment) { return segment[0]; });
        return { item: item, trace: trace, pts: pts, probe: pts[0] };
      });
      inner.forEach(function (entry) {
        var item = entry.item;
        var inside = entry.pts.every(function (pt) { return insideOutline(pt, boundary); });
        if (!inside) { unresolvedCount++; return; }
        // A contour inside another hole is an island, not a hole.
        var depth = inner.filter(function (other) { return other !== entry && other.item.area > item.area && insideOutline(entry.probe, other.trace.segments); }).length;
        netArea += depth % 2 ? entry.trace.area : -entry.trace.area;
        if (depth % 2) return;
        var diameter = circularDiameter(item, tolerance) || polygonDiameter(entry.pts, item, tolerance);
        if (diameter) { holes += diameter; holeCount++; }
        else if (entry.trace.length > 0) { holes += entry.trace.length / Math.PI; otherCount++; }   // slot / square cut-out: equivalent diameter
      });
    }
    return {
      l: mm(Math.max(best.w, best.h)), b: mm(Math.min(best.w, best.h)),
      areaMm2: netArea * scale * scale,
      cutProfile: { outerMm: traced.length * scale, holesMm: holes * scale, holeCount: holeCount, otherCount: otherCount, unresolvedCount: unresolvedCount }
    };
  }
  function splitAxisEdges(geometry, axisEdges, tolerance) {
    // Creo can export a bend/fold guide in green (ACI 3) alongside white
    // contour edges. For these mixed exports, split white segments where
    // another contour endpoint lands on them and discard dead ends later.
    if (!axisEdges.some(function (edge) { return edge.bendGuide; })) return [];
    var candidates = axisEdges.filter(function (edge) { return !edge.bendGuide; });
    var endpoints = geometry.concat(candidates).flatMap(function (edge) { return [edge.start, edge.end]; });
    return candidates.flatMap(function (edge) {
      if (edge.arc) return [edge];
      var dx = edge.end[0] - edge.start[0], dy = edge.end[1] - edge.start[1];
      var length = Math.hypot(dx, dy), steps = [0, length];
      if (!(length > tolerance * 2)) return [edge];
      var ux = dx / length, uy = dy / length;
      endpoints.forEach(function (point) {
        var x = point[0] - edge.start[0], y = point[1] - edge.start[1];
        var along = x * ux + y * uy;
        if (along > tolerance && along < length - tolerance && Math.abs(x * uy - y * ux) <= tolerance) steps.push(along);
      });
      steps.sort(function (a, b) { return a - b; });
      var segments = [], start = edge.start, previous = 0;
      steps.slice(1).forEach(function (along) {
        if (along - previous <= tolerance && along !== length) return;
        var end = along === length ? edge.end : [edge.start[0] + along * ux, edge.start[1] + along * uy];
        segments.push({ start: start, end: end });
        start = end; previous = along;
      });
      return segments;
    });
  }
  // Closed-contour search with growing gap tolerance: exported flat patterns often leave gaps of a few tenths of a mm.
  function profileSizeTolerant(geometry, axisCircles, scale, axisEdges) {
    var gaps = [0.001, 0.01, 0.05, 0.3, 1];
    var best = null;
    for (var i = 0; i < gaps.length; i++) {
      var found = profileSize(geometry, axisCircles, scale, gaps[i]);
      if (found && !found.cutProfile.unresolvedCount) return found;
      if (axisEdges.length) {
        var repaired = profileSize(geometry, axisCircles, scale, gaps[i], axisEdges);
        if (repaired && (!found || repaired.cutProfile.unresolvedCount < found.cutProfile.unresolvedCount)) found = repaired;
      }
      if (found && (!best || found.cutProfile.unresolvedCount < best.cutProfile.unresolvedCount)) best = found;
      if (best && !best.cutProfile.unresolvedCount) return best;
    }
    var split = splitAxisEdges(geometry, axisEdges, 0.001 / scale);
    if (split.length) {
      var joined = profileSize(geometry, axisCircles, scale, 0.01, split);
      if (joined && !joined.cutProfile.unresolvedCount) return joined;
    }
    return best;
  }
  function decodeDxf(text, fileName) {
    var lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/), pairs = [];
    for (var i = 0; i + 1 < lines.length; i += 2) { var code = Number(lines[i].trim()); if (Number.isFinite(code)) pairs.push({ code: code, value: lines[i + 1].trim() }); }
    var units = 0, metric = false, sheet = null, section = '';
    for (var j = 0; j < pairs.length; j++) {
      if (pairs[j].code === 2 && pairs[j].value === 'HEADER') section = 'HEADER';
      if (pairs[j].code === 0 && pairs[j].value === 'ENDSEC') section = '';
      if (section !== 'HEADER' || pairs[j].code !== 9) continue;
      var value = pairs[j + 1], second = pairs[j + 2];
      if (!value) continue;
      if (pairs[j].value === '$INSUNITS') units = Number(value.value) || 0;
      if (pairs[j].value === '$MEASUREMENT') metric = value.value === '1';
      if (pairs[j].value === '$EXTMAX' && value.code === 10 && second && second.code === 20) sheet = [Number(value.value), Number(second.value)];
    }
    var unitScale = ({1:25.4,2:304.8,3:1609344,4:1,5:10,6:1000,7:1000000,8:0.0000254,9:0.0254,10:914.4,11:0.0000001,12:0.000001,13:0.001,14:100,15:10000,16:100000,17:1e12,18:1.495978707e14,19:9.460730472e18,20:3.085677581e19,21:1200000/3937})[units];
    // The supplied legacy Pro/ENGINEER profiles identify mm through their metric export headers.
    var isoSheet = sheet && [[210,297],[297,420],[420,594],[594,841],[841,1189]].some(function (size) {
      var long = Math.max.apply(null, sheet), short = Math.min.apply(null, sheet), ratio = short / size[0];
      return ratio > 0 && Math.abs(ratio - Math.round(ratio)) < 1e-6 && Math.abs(long - size[1] * ratio) < 0.01;
    });
    var legacyProEngineer = pairs.some(function (p) { return p.code === 999 && /\bPro\/ENGINEER\b/i.test(p.value); });
    var profileMm = !units && (metric || isoSheet) && legacyProEngineer;
    var axesLayer = /^(?:\d+_+)?PRT_ALL_AXES$/i;
    var unitFallback = !unitScale && !profileMm, scale = unitScale || 1, records = [], current = null;
    pairs.forEach(function (p) { if (p.code === 0) { if (current) records.push(current); current = { type: p.value.toUpperCase(), data: [] }; } else if (current) current.data.push(p); });
    if (current) records.push(current);
    var textBits = [], entities = [], geometry = [], axisCircles = [], axisEdges = [], unsupported = false;
    function first(rec, code, fallback) { var p = rec.data.find(function (x) { return x.code === code; }); return p ? p.value : fallback; }
    function all(rec, code) { return rec.data.filter(function (x) { return x.code === code; }).map(function (x) { return Number(x.value); }); }
    function excluded(layer) { return /DIM|ANNOT|TEXT|TITLE|BORDER|FRAME|CONSTRUCT|CENTER|CENTRE|AXIS|AXES|BEND|FOLD|HIDDEN|ETCH|MARK|WELD/i.test(layer); }
    // Block definitions, so INSERTed geometry (very common in exported flat patterns) is read as well.
    var blocks = {}, baseOf = {}, blockName = null, inBlocks = false;
    records.forEach(function (r) {
      if (r.type === 'SECTION') { inBlocks = first(r, 2) === 'BLOCKS'; return; }
      if (r.type === 'ENDSEC') { inBlocks = false; blockName = null; return; }
      if (!inBlocks) return;
      if (r.type === 'BLOCK') { blockName = String(first(r, 2, '')).toUpperCase(); blocks[blockName] = []; baseOf[blockName] = [Number(first(r, 10, 0)) || 0, Number(first(r, 20, 0)) || 0]; return; }
      if (r.type === 'ENDBLK') { blockName = null; return; }
      if (blockName != null) blocks[blockName].push(r);
    });
    // Similarity transform x' = a*x - b*y + tx, y' = b*x + a*y + ty (uniform scale, rotation, move).
    var IDENTITY = { a: 1, b: 0, tx: 0, ty: 0 };
    function tp(tf, x, y) { return [tf.a * x - tf.b * y + tf.tx, tf.b * x + tf.a * y + tf.ty]; }
    function compose(parent, local) {
      return { a: parent.a * local.a - parent.b * local.b, b: parent.b * local.a + parent.a * local.b,
        tx: parent.a * local.tx - parent.b * local.ty + parent.tx, ty: parent.b * local.tx + parent.a * local.ty + parent.ty };
    }
    function add(layer, edges, profile) {
      var length = edges.reduce(function (total, edge) {
        return total + edgeLength(edge);
      }, 0);
      if (Number.isFinite(length)) entities.push({ layer: layer, length: length * scale });
      if (profile && !excluded(layer)) {
        if (Number.isFinite(length)) edges.forEach(function (edge) { geometry.push(edge); });
        else unsupported = true;
      }
      if (profile && Number.isFinite(length) && legacyProEngineer && axesLayer.test(layer)) {
        edges.forEach(function (edge) { if (!edge.closed) axisEdges.push(edge); });
      }
    }
    function chain(points, closed) {
      var edges = [];
      for (var i = 0, n = points.length - (closed ? 0 : 1); i < n; i++) edges.push({ start: points[i], end: points[(i + 1) % points.length] });
      return edges;
    }
    // Open B-spline sampled into short chords; fit points are used when the file has them.
    function splinePoints(r, tf) {
      var fit = [], ctrl = [], d, i;
      r.data.forEach(function (t, k) {
        if (t.code === 11) fit.push([Number(t.value), Number(((r.data[k + 1] || {}).code === 21 ? r.data[k + 1].value : NaN))]);
        if (t.code === 10) ctrl.push([Number(t.value), Number(((r.data[k + 1] || {}).code === 20 ? r.data[k + 1].value : NaN))]);
      });
      var pts = fit.length > 1 ? fit : ctrl;
      if (pts.length < 2 || pts.some(function (p) { return !p.every(Number.isFinite); })) return null;
      if (fit.length < 2) {
        var degree = Number(first(r, 71, 3)), knots = all(r, 40), weights = all(r, 41);
        if (knots.length === pts.length + degree + 1 && pts.length > degree) {
          var out = [], lo = knots[degree], hi = knots[pts.length], steps = Math.max(24, pts.length * 12);
          for (i = 0; i <= steps; i++) {
            var u = lo + (hi - lo) * i / steps, k = degree;
            while (k < pts.length - 1 && u >= knots[k + 1]) k++;
            var dd = []; for (d = 0; d <= degree; d++) dd.push(pts[k - degree + d].slice());
            for (var rr = 1; rr <= degree; rr++) for (var j = degree; j >= rr; j--) {
              var den = knots[j + 1 + k - rr] - knots[j + k - degree], alpha = den ? (u - knots[j + k - degree]) / den : 0;
              dd[j] = [(1 - alpha) * dd[j - 1][0] + alpha * dd[j][0], (1 - alpha) * dd[j - 1][1] + alpha * dd[j][1]];
            }
            out.push(dd[degree]);
          }
          pts = out;
        }
      }
      return pts.map(function (p) { return tp(tf, p[0], p[1]); });
    }
    function run(list, tf, depth, inherit) {
      var poly = null;
      function pushPoly() { if (poly) { add(poly.layer, polyEdges(poly.points, !!(poly.flags & 1)), poly.planar); poly = null; } }
      list.forEach(function (r) {
        if (Number(first(r, 67, 0)) === 1) return;
        var layer = first(r, 8, '0'); if (layer === '0' && inherit) layer = inherit;
        var flags = Number(first(r, 70, 0));
        var planar = !Number(first(r, 210, 0)) && !Number(first(r, 220, 0)) && Number(first(r, 230, 1)) === 1;
        var scaleOf = Math.hypot(tf.a, tf.b), turn = Math.atan2(tf.b, tf.a);
        if (r.type === 'POLYLINE') { pushPoly(); poly = { layer: layer, flags: flags, planar: planar && !(flags & 120), points: [] }; if (!poly.planar && !excluded(layer)) unsupported = true; return; }
        if (r.type === 'VERTEX' && poly) { var v = tp(tf, Number(first(r, 10, NaN)), Number(first(r, 20, NaN))); poly.points.push(v.concat(Number(first(r, 42, 0)))); return; }
        if (r.type === 'SEQEND') { pushPoly(); return; }
        pushPoly();
        if (r.type === 'LWPOLYLINE' || r.type === 'LINE' || r.type === 'ARC' || r.type === 'CIRCLE') {
          if (r.type === 'LINE' && Number(first(r, 30, 0)) !== Number(first(r, 31, 0))) planar = false;
          if (!planar && !excluded(layer)) unsupported = true;
          if (r.type === 'LWPOLYLINE') {
            var pts = [], q;
            r.data.forEach(function (tag) {
              if (tag.code === 10) { q = [Number(tag.value), NaN, 0]; pts.push(q); }
              if (q && tag.code === 20) q[1] = Number(tag.value);
              if (q && tag.code === 42) q[2] = Number(tag.value);
            });
            pts.forEach(function (pt) { var m = tp(tf, pt[0], pt[1]); pt[0] = m[0]; pt[1] = m[1]; });
            add(layer, polyEdges(pts, !!(flags & 1)), planar);
          }
          if (r.type === 'LINE') add(layer, [{ start: tp(tf, Number(first(r, 10, NaN)), Number(first(r, 20, NaN))), end: tp(tf, Number(first(r, 11, NaN)), Number(first(r, 21, NaN))), bendGuide: first(r, 62) === '3' }], planar);
          if (r.type === 'ARC' || r.type === 'CIRCLE') {
            var circle = r.type === 'CIRCLE', radius = Number(first(r, 40, NaN)) * scaleOf;
            var angle = circle ? 0 : Number(first(r, 50, NaN)) * Math.PI / 180 + turn;
            var sweep = circle ? TAU : wrapAngle(Number(first(r, 51, NaN)) * Math.PI / 180 + turn - angle);
            if (!(radius > 0 && sweep > 0)) { if (!excluded(layer)) unsupported = true; return; }
            var arc = arcEnds(tp(tf, Number(first(r, 10, NaN)), Number(first(r, 20, NaN))), radius, angle, sweep); arc.closed = circle;
            if (circle && planar && axesLayer.test(layer) && arc.arc.center.every(Number.isFinite)) axisCircles.push(arc);
            add(layer, [arc], planar);
          }
          return;
        }
        if (r.type === 'ELLIPSE') {
          var cx = Number(first(r, 10, NaN)), cy = Number(first(r, 20, NaN)), mx = Number(first(r, 11, NaN)), my = Number(first(r, 21, NaN)), ratio = Number(first(r, 40, NaN));
          var t0 = Number(first(r, 41, 0)), t1 = Number(first(r, 42, TAU)), full = Math.abs(t1 - t0 - TAU) < 1e-6 || Math.abs(t1 - t0) < 1e-9;
          if (![cx, cy, mx, my, ratio].every(Number.isFinite) || !planar) { if (!excluded(layer)) unsupported = true; return; }
          if (t1 <= t0) t1 += TAU;
          var n = Math.max(36, Math.ceil((t1 - t0) / (Math.PI / 90))), ep = [];
          for (var k = 0; k <= n; k++) {
            var tt = t0 + (t1 - t0) * k / n, ex = Math.cos(tt), ey = Math.sin(tt) * ratio;
            ep.push(tp(tf, cx + mx * ex - my * ey, cy + my * ex + mx * ey));
          }
          if (full) ep.pop();
          add(layer, chain(ep, full), true);
          return;
        }
        if (r.type === 'SPLINE') {
          var sp = planar ? splinePoints(r, tf) : null;
          if (!sp) { if (!excluded(layer)) unsupported = true; return; }
          var closedSpline = !!(flags & 1) || Math.hypot(sp[0][0] - sp[sp.length - 1][0], sp[0][1] - sp[sp.length - 1][1]) < 1e-6;
          if (closedSpline && Math.hypot(sp[0][0] - sp[sp.length - 1][0], sp[0][1] - sp[sp.length - 1][1]) < 1e-6) sp.pop();
          add(layer, chain(sp, closedSpline), true);
          return;
        }
        if (r.type === 'INSERT') {
          var name = String(first(r, 2, '')).toUpperCase(), def = blocks[name];
          if (!def || depth > 8) { if (!excluded(layer)) unsupported = true; return; }
          var sx = Number(first(r, 41, 1)), sy = Number(first(r, 42, first(r, 41, 1))), rot = Number(first(r, 50, 0)) * Math.PI / 180;
          if (!(sx > 0 && Math.abs(sx - sy) < 1e-9 * Math.max(1, sx)) || (Number(first(r, 70, 1)) > 1 || Number(first(r, 71, 1)) > 1)) { if (!excluded(layer)) unsupported = true; return; }
          var base = baseOf[name] || [0, 0], ca = sx * Math.cos(rot), sa = sx * Math.sin(rot);
          var local = { a: ca, b: sa, tx: Number(first(r, 10, 0)) - (ca * base[0] - sa * base[1]), ty: Number(first(r, 20, 0)) - (sa * base[0] + ca * base[1]) };
          run(def, compose(tf, local), depth + 1, layer);
          return;
        }
        if (/^(?:SOLID|REGION|3DFACE|MESH)$/.test(r.type) && !excluded(layer)) unsupported = true;
        if (r.type === 'TEXT' || r.type === 'MTEXT' || r.type === 'ATTRIB' || r.type === 'ATTDEF') { var t = r.data.filter(function (p) { return p.code === 1 || p.code === 3; }).map(function (p) { return p.value; }).join(' '); if (t) textBits.push(t); }
      });
      pushPoly();
    }
    var modelRecords = [], inModel = false;
    records.forEach(function (r) {
      if (r.type === 'SECTION') { inModel = first(r, 2) === 'ENTITIES'; return; }
      if (r.type === 'ENDSEC') { inModel = false; return; }
      if (inModel) modelRecords.push(r);
    });
    run(modelRecords, IDENTITY, 0, '');
    var labelled=fromLabel(textBits.join('\n'), 'DXF annotation'), values=Object.assign({},labelled.values), warnings=labelled.warnings.slice();
    OPS.forEach(function(op){if(values[op.key])return;var sum=entities.filter(function(e){return op.layer.test(e.layer);}).reduce(function(a,e){return a+e.length;},0);if(sum>0)values[op.key]={value:Math.round(sum*1000)/1000,source:'DXF geometry on '+op.label+' layer (drawing units converted to mm)',confidence:'layer'};});
    var metaText=textBits.join('\n'), drg=(metaText.match(/(?:DRAWING|DWG|DRG)\s*(?:NO|NUMBER)?\s*[:#=]?\s*([A-Z0-9][A-Z0-9._/-]{2,})/i)||[])[1]||String(fileName||'').replace(/\.(dxf|step|stp)$/i,'');
    var title=(metaText.match(/(?:TITLE|PART\s*NAME|DESCRIPTION)\s*[:=]\s*([^\r\n]+)/i)||[])[1]||'';
    if(!Object.keys(values).length)warnings.push('No operation-labelled length or operation-named DXF layer was found. Geometry is not assigned to a process automatically.');
    var dimensions=[],dimSeen=new Set();textBits.join(' ').replace(/\b(\d+(?:\.\d+)?)\s*(mm|cm|m|in|ft)\b/ig,function(_,n,u){var v=Math.round(Number(n)*unitMm(u)*10)/10;if(v>0&&!dimSeen.has(v)){dimSeen.add(v);dimensions.push({value:v,unit:'mm'});}return _;});
    var blank = {}, outline = !unsupported && geometry.length ? profileSizeTolerant(geometry, axisCircles, scale, axisEdges) : null;
    if (outline) {
      Object.assign(blank, { l: outline.l, b: outline.b, cutProfile: outline.cutProfile, sizeSource: profileMm ? 'DXF flat profile (legacy Pro/ENGINEER mm export)' : unitFallback ? 'DXF flat profile (units not stated, taken as mm)' : 'DXF flat profile' });
      if (unitFallback) blank.note = 'DXF units are unspecified; the profile is taken as millimetres. Verify the size.';
    } else if (geometry.length || unsupported) blank.note = 'DXF does not contain one verifiable closed flat profile.';
    var thicknesses = new Set(), annotations = /\b(\d+(?:\.\d+)?)\s*(mm|cm|m|in|ft)?\s*(?:THK\b|THICKNESS\b)|\b(?:THK|THICKNESS)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(mm|cm|m|in|ft)?\b/ig;
    for (var label of metaText.matchAll(annotations)) {
      var thickness = Number(label[1] || label[3]) * (label[2] || label[4] ? unitMm(label[2] || label[4]) : unitScale || 1);
      if (thickness > 0) thicknesses.add(Math.round(thickness * 1000) / 1000);
    }
    if (thicknesses.size === 1) { blank.thk = thicknesses.values().next().value; blank.thicknessSource = 'DXF thickness annotation'; }
    if (thicknesses.size > 1) blank.note = [blank.note, 'DXF has conflicting thickness annotations.'].filter(Boolean).join(' ');
    return {meta:{drgNo:drg,title:title,rev:'',material:'',weight:null},rows:[],dimensions:blank,operations:{values:values,warnings:warnings,dimensionCandidates:dimensions.slice(0,30),findings:processFindings(metaText,null)},format:'DXF'};
  }
  function step(text, fileName) {
    var content=String(text||''), annotations=[];
    content.replace(/'((?:[^']|'')*)'/g,function(_,s){annotations.push(s.replace(/''/g,"'"));return _;});
    var labelled=fromLabel(annotations.join('\n')+'\n'+content,'STEP annotation');
    var drg=(content.match(/(?:DRAWING|DWG|DRG)\s*(?:NO|NUMBER)?\s*[:#=]?\s*([A-Z0-9][A-Z0-9._/-]{2,})/i)||[])[1]||String(fileName||'').replace(/\.(step|stp)$/i,'');
    var title=(content.match(/(?:TITLE|PART\s*NAME|DESCRIPTION)\s*[:=]\s*'([^']+)'/i)||[])[1]||'';
    var dimensions=[],dimSeen=new Set();annotations.join(' ').replace(/\b(\d+(?:\.\d+)?)\s*(mm|cm|m|in|ft)\b/ig,function(_,n,u){var v=Math.round(Number(n)*unitMm(u)*10)/10;if(v>0&&!dimSeen.has(v)){dimSeen.add(v);dimensions.push({value:v,unit:'mm'});}return _;});
    labelled.dimensionCandidates=dimensions.slice(0,30); labelled.findings=processFindings(annotations.join('\n'),null);
    if(!Object.keys(labelled.values).length)labelled.warnings.push('STEP model has no operation-labelled length properties. Dimension properties are listed for manual assignment; model geometry alone does not identify process lengths.');
    return {meta:{drgNo:drg,title:title,rev:'',material:'',weight:null},rows:[],operations:labelled,format:'STEP'};
  }
  function mergePlateDimensions(line, blank, name) {
    if (!blank) return [];
    var sources = Object.assign({}, line.dimensionSources), applied = [], notes = [];
    var verifiedBlank = blank.cutProfile && !blank.cutProfile.unresolvedCount && blank.sizeSource && !/units not stated/i.test(blank.sizeSource);
    function use(field, value, source) {
      if (!(Number.isFinite(value) && value > 0) || sources[field] === 'manual' || sources[field] === 'Excel BOM') return;
      if (+line[field] > 0) {
        var differs = Math.abs(+line[field] - value) > Math.max(1, value * 0.02);
        var pdfDimension = /^PDF\s/i.test(sources[field] || '');
        if (field === 'thk' || !verifiedBlank || !pdfDimension) {
          if (differs) notes.push('DXF ' + ({ l: 'length', b: 'width', thk: 'thickness' }[field]) + ' ' + value + ' mm differs from the recorded ' + line[field] + ' mm.');
          return;
        }
      }
      line[field] = value; sources[field] = source + (name ? ' \u00b7 ' + name : ''); applied.push(field);
    }
    if (blank.sizeSource) {
      use('l', blank.l, blank.sizeSource);
      use('b', blank.b, blank.sizeSource);
    }
    if (blank.thicknessSource) use('thk', blank.thk, blank.thicknessSource);
    if (!(+line.thk > 0)) notes.push('Thickness needs a drawing or stock specification.');
    if (blank.note) notes.push(blank.note);
    line.dimensionNote = notes.join(' ');
    if (applied.length) line.dimensionSources = sources;
    return applied;
  }
  async function readCad(file) {
    var ext=(file.name.split('.').pop()||'').toLowerCase();
    if(ext==='dxf')return decodeDxf(await file.text(),file.name);
    if(ext==='step'||ext==='stp')return step(await file.text(),file.name);
    if(ext==='dwg'){
      if(file.size>28*1024*1024)throw Error('DWG exceeds the 28 MB conversion limit. Convert it to DXF or reduce the file size.');
      var bytes=new Uint8Array(await file.arrayBuffer()),binary=''; for(var i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode.apply(null,bytes.subarray(i,i+0x8000));
      var response=await fetch('api/convert-dwg',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({fileName:file.name,data:btoa(binary)})});
      var body=await response.json().catch(function(){return {};}); if(!response.ok)throw Error(body.error||'DWG conversion failed.');
      var raw=atob(body.dxf||''),out=new Uint8Array(raw.length);for(var j=0;j<raw.length;j++)out[j]=raw.charCodeAt(j);
      var result=decodeDxf(new TextDecoder().decode(out),file.name);result.format='DWG converted to DXF';return result;
    }
    throw Error('Use PDF, DXF, STEP or DWG for the master drawing.');
  }
  window.DRAWING_EXTRACT={pdf:pdf,pdfFlatProfile:pdfFlatProfile,readCad:readCad,fromDxfText:decodeDxf,fromStepText:step,mergePlateDimensions:mergePlateDimensions};
})();
