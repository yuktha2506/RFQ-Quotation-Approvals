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
  function decodeDxf(text, fileName) {
    var lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/), pairs = [];
    for (var i = 0; i + 1 < lines.length; i += 2) { var code = Number(lines[i].trim()); if (Number.isFinite(code)) pairs.push({ code: code, value: lines[i + 1].trim() }); }
    var units = 4, section = '';
    for (var j = 0; j < pairs.length; j++) { if (pairs[j].code === 2 && pairs[j].value === 'HEADER') section = 'HEADER'; else if (pairs[j].code === 0 && pairs[j].value === 'ENDSEC') section = ''; if (section === 'HEADER' && pairs[j].code === 9 && pairs[j].value === '$INSUNITS' && pairs[j + 1]) units = Number(pairs[j + 1].value) || 4; }
    var scale = ({1:25.4,2:304.8,3:1609344,4:1,5:10,6:1000,7:1000000,8:0.0000254,9:0.000001,10:914.4,11:0.000001})[units] || 1;
    var records = [], current = null;
    pairs.forEach(function (p) { if (p.code === 0) { if (current) records.push(current); current = { type: p.value.toUpperCase(), data: [] }; } else if (current) current.data.push(p); });
    if (current) records.push(current);
    var textBits = [], entities = [], poly = null;
    function vals(rec, code) { return rec.data.filter(function (p) { return p.code === code; }).map(function (p) { return Number(p.value); }); }
    function first(rec, code, fallback) { var p = rec.data.find(function (x) { return x.code === code; }); return p ? p.value : fallback; }
    function xy(rec) { var xs = vals(rec, 10), ys = vals(rec, 20), n = Math.min(xs.length, ys.length), pts = []; for (var k=0;k<n;k++) pts.push([xs[k],ys[k]]); return pts; }
    function polyLength(pts, closed, scaleFactor) { var sum=0; for(var k=1;k<pts.length;k++) sum+=Math.hypot(pts[k][0]-pts[k-1][0],pts[k][1]-pts[k-1][1]); if(closed&&pts.length>2)sum+=Math.hypot(pts[0][0]-pts[pts.length-1][0],pts[0][1]-pts[pts.length-1][1]); return sum*scaleFactor; }
    function pushPoly() { if(poly){entities.push({layer:poly.layer,length:polyLength(poly.points,!!(poly.flags&1),scale)});poly=null;} }
    records.forEach(function (r) {
      var layer=String(first(r,8,'0'));
      if(r.type==='POLYLINE'){pushPoly();poly={layer:layer,flags:Number(first(r,70,0)),points:[]};return;}
      if(r.type==='VERTEX'&&poly){var p=xy(r)[0];if(p)poly.points.push(p);return;}
      if(r.type==='SEQEND'){pushPoly();return;}
      if(r.type==='LWPOLYLINE'){var pts=xy(r);entities.push({layer:layer,length:polyLength(pts,(Number(first(r,70,0))&1)!==0,scale)});return;}
      if(r.type==='LINE'){var x1=Number(first(r,10,0)),y1=Number(first(r,20,0)),x2=Number(first(r,11,0)),y2=Number(first(r,21,0));entities.push({layer:layer,length:Math.hypot(x2-x1,y2-y1)*scale});return;}
      if(r.type==='ARC'){var radius=Number(first(r,40,0)),a=Number(first(r,50,0)),b=Number(first(r,51,0)),delta=((b-a)%360+360)%360;entities.push({layer:layer,length:radius*delta*Math.PI/180*scale});return;}
      if(r.type==='CIRCLE'){var radius=Number(first(r,40,0));entities.push({layer:layer,length:2*Math.PI*radius*scale});return;}
      if(r.type==='TEXT'||r.type==='MTEXT'||r.type==='ATTRIB'||r.type==='ATTDEF') { var t=r.data.filter(function(p){return p.code===1||p.code===3;}).map(function(p){return p.value;}).join(' '); if(t)textBits.push(t); }
    });
    pushPoly();
    var labelled=fromLabel(textBits.join('\n'), 'DXF annotation'), values=Object.assign({},labelled.values), warnings=labelled.warnings.slice();
    OPS.forEach(function(op){if(values[op.key])return;var sum=entities.filter(function(e){return op.layer.test(e.layer);}).reduce(function(a,e){return a+e.length;},0);if(sum>0)values[op.key]={value:Math.round(sum*1000)/1000,source:'DXF geometry on '+op.label+' layer (drawing units converted to mm)',confidence:'layer'};});
    var metaText=textBits.join('\n'), drg=(metaText.match(/(?:DRAWING|DWG|DRG)\s*(?:NO|NUMBER)?\s*[:#=]?\s*([A-Z0-9][A-Z0-9._/-]{2,})/i)||[])[1]||String(fileName||'').replace(/\.(dxf|step|stp)$/i,'');
    var title=(metaText.match(/(?:TITLE|PART\s*NAME|DESCRIPTION)\s*[:=]\s*([^\r\n]+)/i)||[])[1]||'';
    if(!Object.keys(values).length)warnings.push('No operation-labelled length or operation-named DXF layer was found. Geometry is not assigned to a process automatically.');
    var dimensions=[],dimSeen=new Set();textBits.join(' ').replace(/\b(\d+(?:\.\d+)?)\s*(mm|cm|m|in|ft)\b/ig,function(_,n,u){var v=Math.round(Number(n)*unitMm(u)*10)/10;if(v>0&&!dimSeen.has(v)){dimSeen.add(v);dimensions.push({value:v,unit:'mm'});}return _;});
    return {meta:{drgNo:drg,title:title,rev:'',material:'',weight:null},rows:[],operations:{values:values,warnings:warnings,dimensionCandidates:dimensions.slice(0,30),findings:processFindings(metaText,null)},format:'DXF'};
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
  window.DRAWING_EXTRACT={pdf:pdf,readCad:readCad,fromDxfText:decodeDxf,fromStepText:step};
})();
