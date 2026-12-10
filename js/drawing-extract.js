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
    return result;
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
  function profileSize(geometry, scale) {
    var tolerance = 0.05 / scale, nodes = new Map(), cells = new Map(), seen = new Set(), profiles = [], next = 0;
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
    var edges = geometry.filter(function (edge) {
      if (!edge.start.concat(edge.end).every(Number.isFinite)) return false;
      return edge.arc || Math.hypot(edge.start[0] - edge.end[0], edge.start[1] - edge.end[1]) > tolerance;
    });
    edges.forEach(function (edge) {
      var a = key(edge.start), b = edge.closed ? a : key(edge.end);
      edge.nodes = [a, b];
      edge.nodes.forEach(function (id) { if (!nodes.has(id)) nodes.set(id, []); nodes.get(id).push(edge); });
    });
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
    var perimeter = outer.edges.reduce(function (total, edge) { return total + edgeLength(edge); }, 0);
    var holes = 0, holeCount = 0, unresolvedCount = openCount;
    if (profiles.length > 1) {
      var boundary = outlineSegments(outer.edges);
      profiles.forEach(function (profile) {
        if (profile === outer) return;
        var diameter = circularDiameter(profile, tolerance);
        if (diameter && insideOutline(profile.edges[0].arc.center, boundary) &&
          outlineSegments(profile.edges).every(function (segment) { return insideOutline(segment[0], boundary); })) {
          holes += diameter;
          holeCount++;
        } else unresolvedCount++;
      });
    }
    return {
      l: mm(Math.max(best.w, best.h)), b: mm(Math.min(best.w, best.h)),
      cutProfile: { outerMm: perimeter * scale, holesMm: holes * scale, holeCount: holeCount, unresolvedCount: unresolvedCount }
    };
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
    var profileMm = !units && (metric || isoSheet) && pairs.some(function (p) { return p.code === 999 && /\bPro\/ENGINEER\b/i.test(p.value); });
    var scale = unitScale || 1, records = [], current = null;
    pairs.forEach(function (p) { if (p.code === 0) { if (current) records.push(current); current = { type: p.value.toUpperCase(), data: [] }; } else if (current) current.data.push(p); });
    if (current) records.push(current);
    var textBits = [], entities = [], geometry = [], poly = null, modelSpace = false, unsupported = false;
    function first(rec, code, fallback) { var p = rec.data.find(function (x) { return x.code === code; }); return p ? p.value : fallback; }
    function point(rec, code) { return [Number(first(rec, code, NaN)), Number(first(rec, code + 10, NaN))]; }
    function vertices(rec) {
      var result = [], p;
      rec.data.forEach(function (tag) {
        if (tag.code === 10) { p = [Number(tag.value), NaN, 0]; result.push(p); }
        if (p && tag.code === 20) p[1] = Number(tag.value);
        if (p && tag.code === 42) p[2] = Number(tag.value);
      });
      return result;
    }
    function excluded(layer) { return /DIM|ANNOT|TEXT|TITLE|BORDER|FRAME|CONSTRUCT|CENTER|CENTRE|AXIS|AXES|BEND|FOLD|HIDDEN|ETCH|MARK|WELD/i.test(layer); }
    function add(layer, edges, profile) {
      var length = edges.reduce(function (total, edge) {
        return total + edgeLength(edge);
      }, 0);
      if (Number.isFinite(length)) entities.push({ layer: layer, length: length * scale });
      if (profile && !excluded(layer)) {
        if (Number.isFinite(length)) edges.forEach(function (edge) { geometry.push(edge); });
        else unsupported = true;
      }
    }
    function pushPoly() { if (poly) { add(poly.layer, polyEdges(poly.points, !!(poly.flags & 1)), poly.planar); poly = null; } }
    records.forEach(function (r) {
      if (r.type === 'SECTION') { modelSpace = first(r, 2) === 'ENTITIES'; return; }
      if (r.type === 'ENDSEC') { pushPoly(); modelSpace = false; return; }
      if (!modelSpace || Number(first(r, 67, 0)) === 1) return;
      var layer = first(r, 8, '0'), flags = Number(first(r, 70, 0));
      var planar = !Number(first(r, 210, 0)) && !Number(first(r, 220, 0)) && Number(first(r, 230, 1)) === 1;
      if (r.type === 'POLYLINE') { pushPoly(); poly = { layer: layer, flags: flags, planar: planar && !(flags & 120), points: [] }; if (!poly.planar && !excluded(layer)) unsupported = true; return; }
      if (r.type === 'VERTEX' && poly) { poly.points.push(point(r, 10).concat(Number(first(r, 42, 0)))); return; }
      if (r.type === 'SEQEND') { pushPoly(); return; }
      if (r.type === 'LWPOLYLINE' || r.type === 'LINE' || r.type === 'ARC' || r.type === 'CIRCLE') {
        if (r.type === 'LINE' && Number(first(r, 30, 0)) !== Number(first(r, 31, 0))) planar = false;
        if (!planar && !excluded(layer)) unsupported = true;
        if (r.type === 'LWPOLYLINE') add(layer, polyEdges(vertices(r), !!(flags & 1)), planar);
        if (r.type === 'LINE') add(layer, [{ start: point(r, 10), end: point(r, 11) }], planar);
        if (r.type === 'ARC' || r.type === 'CIRCLE') {
          var circle = r.type === 'CIRCLE', radius = Number(first(r, 40, NaN));
          var angle = circle ? 0 : Number(first(r, 50, NaN)) * Math.PI / 180;
          var sweep = circle ? TAU : wrapAngle(Number(first(r, 51, NaN)) * Math.PI / 180 - angle);
          if (!(radius > 0 && sweep > 0)) { if (!excluded(layer)) unsupported = true; return; }
          var arc = arcEnds(point(r, 10), radius, angle, sweep); arc.closed = circle;
          add(layer, [arc], planar);
        }
        return;
      }
      if (/^(?:INSERT|ELLIPSE|SPLINE|HATCH|SOLID|REGION|3DFACE|MESH)$/.test(r.type) && !excluded(layer)) unsupported = true;
      if(r.type==='TEXT'||r.type==='MTEXT'||r.type==='ATTRIB'||r.type==='ATTDEF') { var t=r.data.filter(function(p){return p.code===1||p.code===3;}).map(function(p){return p.value;}).join(' '); if(t)textBits.push(t); }
    });
    pushPoly();
    var labelled=fromLabel(textBits.join('\n'), 'DXF annotation'), values=Object.assign({},labelled.values), warnings=labelled.warnings.slice();
    OPS.forEach(function(op){if(values[op.key])return;var sum=entities.filter(function(e){return op.layer.test(e.layer);}).reduce(function(a,e){return a+e.length;},0);if(sum>0)values[op.key]={value:Math.round(sum*1000)/1000,source:'DXF geometry on '+op.label+' layer (drawing units converted to mm)',confidence:'layer'};});
    var metaText=textBits.join('\n'), drg=(metaText.match(/(?:DRAWING|DWG|DRG)\s*(?:NO|NUMBER)?\s*[:#=]?\s*([A-Z0-9][A-Z0-9._/-]{2,})/i)||[])[1]||String(fileName||'').replace(/\.(dxf|step|stp)$/i,'');
    var title=(metaText.match(/(?:TITLE|PART\s*NAME|DESCRIPTION)\s*[:=]\s*([^\r\n]+)/i)||[])[1]||'';
    if(!Object.keys(values).length)warnings.push('No operation-labelled length or operation-named DXF layer was found. Geometry is not assigned to a process automatically.');
    var dimensions=[],dimSeen=new Set();textBits.join(' ').replace(/\b(\d+(?:\.\d+)?)\s*(mm|cm|m|in|ft)\b/ig,function(_,n,u){var v=Math.round(Number(n)*unitMm(u)*10)/10;if(v>0&&!dimSeen.has(v)){dimSeen.add(v);dimensions.push({value:v,unit:'mm'});}return _;});
    var blank = {}, outline = !unsupported && (unitScale || profileMm) && geometry.length ? profileSize(geometry, scale) : null;
    if (outline) Object.assign(blank, outline, { sizeSource: profileMm ? 'DXF flat profile (legacy Pro/ENGINEER mm export)' : 'DXF flat profile' });
    else if (geometry.length || unsupported) blank.note = !unitScale && !profileMm ? 'DXF profile units are unspecified.' : 'DXF does not contain one verifiable closed flat profile.';
    var thicknesses = new Set(), annotations = /\b(\d+(?:\.\d+)?)\s*(mm|cm|m|in|ft)?\s*(?:THK\b|THICKNESS\b)|\b(?:THK|THICKNESS)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(mm|cm|m|in|ft)?\b/ig;
    for (var label of metaText.matchAll(annotations)) {
      var thickness = Number(label[1] || label[3]) * (label[2] || label[4] ? unitMm(label[2] || label[4]) : unitScale || (profileMm ? 1 : NaN));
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
    function use(field, value, source) {
      if (!(Number.isFinite(value) && value > 0) || sources[field] === 'manual' || sources[field] === 'Excel BOM') return;
      line[field] = value; sources[field] = source + (name ? ' · ' + name : ''); applied.push(field);
    }
    if (blank.sizeSource) {
      use('l', blank.l, blank.sizeSource);
      use('b', blank.b, blank.sizeSource);
    }
    if (+line.thk > 0 && blank.thk && Math.abs(+line.thk - blank.thk) > 0.05) {
      notes.push('DXF thickness ' + blank.thk + ' mm differs from the recorded ' + line.thk + ' mm. Verify the thickness.');
    } else if (!line.thk && blank.thicknessSource) use('thk', blank.thk, blank.thicknessSource);
    if (!line.thk && blank.sizeSource) notes.push('Thickness needs a drawing or stock specification.');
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
  window.DRAWING_EXTRACT={pdf:pdf,readCad:readCad,fromDxfText:decodeDxf,fromStepText:step,mergePlateDimensions:mergePlateDimensions};
})();
