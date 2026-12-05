/* Bulk drawing and item-list matching. PDF pages are read one file at a time. */
(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); }, docs = [], items = [], matches = [], itemFileName = '', page = 0, excelUploaded = false;
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); };
  var norm = function (s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); };
  var statusName = { uploaded: 'Uploaded', processing: 'Processing', processed: 'Processed successfully', failed: 'Failed' };
  function extractHeaderRows(pages) {
    var result=[], tableCount=0, active=null, tol=2.5;
    pages.forEach(function(items,pageNo){
      var grouped=[];items.filter(function(i){return i.str&&i.str.trim();}).sort(function(a,b){return b.y-a.y||a.x-b.x;}).forEach(function(it){var line=grouped.find(function(g){return Math.abs(g.y-it.y)<=tol;});if(!line){line={y:it.y,items:[]};grouped.push(line);}line.items.push(it);});
      grouped.forEach(function(g){g.items.sort(function(a,b){return a.x-b.x;});g.text=g.items.map(function(i){return i.str.trim();}).join(' ').replace(/\s+/g,' ').trim();});
      grouped.sort(function(a,b){return b.y-a.y;});
      grouped.forEach(function(g){
        var cols=[];g.items.forEach(function(it){var t=it.str.trim().toUpperCase().replace(/[.]/g,'');var key=/\b(ITEM|SNO|SL\s*NO)\b/.test(t)?'item':/PART\s*(NO|NUMBER)|PARTNO/.test(t)?'part':/DESC(RIPTION)?/.test(t)?'desc':/\b(QTY|QUANTITY)\b/.test(t)?'qty':/\b(WEIGHT|WT)\b/.test(t)?'weight':/MATERIAL|GRADE/.test(t)?'material':'';if(key&&!cols.some(function(c){return c.key===key;}))cols.push({key:key,x:it.x});});
        if(cols.some(function(c){return c.key==='part';})&&cols.some(function(c){return c.key==='desc';})&&cols.some(function(c){return c.key==='qty';})){cols.sort(function(a,b){return a.x-b.x;});active=cols;tableCount++;return;}
        if(!active)return;
        var values={}; active.forEach(function(c,i){var left=i===0?-Infinity:(active[i-1].x+c.x)/2,right=i===active.length-1?Infinity:(c.x+active[i+1].x)/2;values[c.key]=g.items.filter(function(it){return it.x>=left&&it.x<right;}).sort(function(a,b){return a.x-b.x;}).map(function(it){return it.str.trim();}).join(' ').trim();});
        if(!values.part||!values.desc||!values.qty)return;
        if(/^(ITEM|PART|DESCRIPTION|QTY|QUANTITY|WEIGHT|MATERIAL)/i.test(g.text))return;
        var part=values.part.replace(/\s+(?=[A-Z0-9])/g,' ').trim(), qty=values.qty.match(/\d+(?:\.\d+)?/), weight=(values.weight||'').match(/\d+(?:\.\d+)?/), itemNo=(values.item||'').match(/\d+/);
        if(!/[A-Z0-9].*-[A-Z0-9]/i.test(part)||!qty)return;
        result.push({sno:itemNo?Number(itemNo[0]):result.length+1,partNo:part,desc:values.desc,qty:Number(qty[0]),bomWt:weight?Number(weight[0]):null,wt:null,page:pageNo+1,extraction:'header-table'});
      });
    });
    return {rows:result,tableCount:tableCount};
  }
  async function fileHash(file){try{var bytes=await file.arrayBuffer(),digest=await crypto.subtle.digest('SHA-256',bytes),out=Array.prototype.map.call(new Uint8Array(digest),function(b){return b.toString(16).padStart(2,'0');}).join('');return out;}catch(e){return file.name+':'+file.size;}}
  function parseCsv(text){var rows=[],row=[],field='',quoted=false;for(var i=0;i<text.length;i++){var c=text[i];if(quoted){if(c==='"'&&text[i+1]==='"'){field+='"';i++;}else if(c==='"')quoted=false;else field+=c;}else if(c==='"'){quoted=true;}else if(c===','){row.push(field);field='';}else if(c==='\n'){row.push(field.replace(/\r$/,''));if(row.some(function(v){return v.trim()!=='';}))rows.push(row);row=[];field='';}else field+=c;}row.push(field.replace(/\r$/,''));if(row.some(function(v){return v.trim()!=='';}))rows.push(row);return rows;}
  function csvCell(value){var s=String(value==null?'':value);if(/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';}
  function renderDocs() {
    $('#drawingList').innerHTML = docs.map(function (d, i) { var detail=d.status==='processed'?(d.extracted.rows.length?'BOM extracted · '+d.extracted.rows.length+' parts · '+d.extracted.tableCount+' table headers':'Needs verification · no BOM rows detected'):(statusName[d.status]||d.status); return '<div class="bulk-row"><span><b>' + esc(d.name) + '</b><small>' + (d.size / 1048576).toFixed(2) + ' MB · ' + esc(detail) + (d.error ? ' · ' + esc(d.error) : '') + '</small></span>' + (d.status === 'failed' ? '<button class="btn ghost sm" data-retry="' + i + '">Retry</button>' : '<span class="chip ' + (d.status === 'processed' ? 'ok' : d.status === 'failed' ? 'warn' : '') + '">' + esc(statusName[d.status] || d.status) + '</span>') + '</div>'; }).join('');
  }
  async function parsePdf(file) {
    if (!window.pdfjsLib) throw Error('PDF.js did not load');
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
    var pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise, pages = [], text = '';
    for (var p = 1; p <= pdf.numPages; p++) { var pg = await pdf.getPage(p), tc = await pg.getTextContent(); var page = tc.items.map(function (it) { return {str: it.str, x: it.transform[4], y: it.transform[5], v: Math.abs(it.transform[1]) > Math.abs(it.transform[0])}; }); pages.push(page); text += page.map(function (x) { return x.str; }).join(' ') + '\n'; }
    var parsed = CORE.parseDrawing(pages); if (text.trim().length < 20) throw Error('No text layer found; scanned drawing needs OCR/manual review');
    var table=extractHeaderRows(pages), rows=parsed.rows.length?parsed.rows:table.rows;
    rows=rows.map(function(r){if(!r.type){var built=CORE.buildRow({sno:r.sno,partNo:r.partNo,desc:r.desc,qty:r.qty,wt:r.bomWt});built.bomWt=r.bomWt;built.page=r.page;return built;}return r;});
    rows.forEach(function (r) { if(!r.page){var p = pages.findIndex(function (pg) { return pg.some(function (it) { return it.str.trim() === r.partNo; }); }); r.page = p < 0 ? 1 : p + 1;} });
    return { meta: parsed.meta, rows: rows, text: text, pageCount: pdf.numPages, tableCount: table.tableCount || (parsed.rows.length ? 1 : 0) };
  }
  async function handlePdfs(files) {
    var list = Array.prototype.slice.call(files).filter(function (f) { return /\.pdf$/i.test(f.name) || f.type === 'application/pdf'; });
    var seen = new Set(docs.map(function (d) { return d.hash; }).filter(Boolean)), unique=[];
    for(var h=0;h<list.length;h++){var hash=await fileHash(list[h]);if(seen.has(hash))continue;seen.add(hash);unique.push({file:list[h],hash:hash});}
    list = unique;
    if (!list.length) return;
    var start = docs.length; list.forEach(function (entry) { docs.push({file:entry.file,hash:entry.hash,name:entry.file.name,size:entry.file.size,status:'uploaded'}); }); renderDocs();
    for (var i = start; i < docs.length; i++) await processDoc(i);
    if (!excelUploaded) buildPdfOnly(); else if(items.length) matchItems();
  }
  async function processDoc(i) {
    var d = docs[i]; d.status = 'processing'; d.error = ''; renderDocs();
    try { await BASE_PRICE.ready; d.extracted = await parsePdf(d.file); d.status = 'processed'; }
    catch (e) { d.status = 'failed'; d.error = e.message || 'Could not read PDF'; }
    renderDocs(); var done = docs.filter(function (x) { return x.status === 'processed' || x.status === 'failed'; }).length;
    $('#uploadProgress').value = docs.length ? Math.round(done * 100 / docs.length) : 0;
    $('#uploadSummary').textContent = done + ' of ' + docs.length + ' files processed · ' + docs.filter(function (x) { return x.status === 'processed'; }).length + ' successful · ' + docs.filter(function (x) { return x.status === 'failed'; }).length + ' failed';
  }

  $('#bulkFiles').addEventListener('change', function (e) { handlePdfs(e.target.files); e.target.value = ''; });
  ['dragenter','dragover'].forEach(function (n) { $('#bulkDrop').addEventListener(n, function (e) { e.preventDefault(); $('#bulkDrop').classList.add('over'); }); });
  ['dragleave','drop'].forEach(function (n) { $('#bulkDrop').addEventListener(n, function (e) { e.preventDefault(); $('#bulkDrop').classList.remove('over'); }); });
  $('#bulkDrop').addEventListener('drop', function (e) { handlePdfs(e.dataTransfer.files); });
  $('#drawingList').addEventListener('click', function (e) { var i = e.target.getAttribute('data-retry'); if (i !== null) processDoc(+i).then(function(){if(!excelUploaded)buildPdfOnly();}); });

  function detect(headers, terms) { for (var i=0;i<headers.length;i++) if (terms.some(function(t){return String(headers[i]).toLowerCase().replace(/[^a-z]/g,'').indexOf(t)>=0;})) return i; return -1; }
  function importMatrix(matrix) {
    if (!matrix.length) throw Error('The spreadsheet has no rows');
    var headers = matrix[0].map(function(v){return String(v || '').trim();});
    var mapping = { drawing:detect(headers,['drawingnumber','drawingno','drgno','drawing']), item:detect(headers,['itemnumber','itemno','sno','slno']), part:detect(headers,['partnumber','partno','component']), name:detect(headers,['partname','description','itemdescription','partdescription']), qty:detect(headers,['quantity','qty']), weight:detect(headers,['weight','wt']) };
    showMapping(headers, matrix, mapping);
  }
  function showMapping(headers, matrix, mapping) {
    var panel=$('#mappingPanel'); panel.hidden=false;
    var fields=[['drawing','Drawing number'],['item','Item number (optional)'],['part','Part number'],['name','Description (optional)'],['qty','Quantity'],['weight','Weight (optional)']];
    panel.innerHTML='<p>Confirm detected columns. Rows without both drawing/part number or a positive quantity will be listed as errors.</p><div class="mapping">'+fields.map(function(f){return '<label>'+f[1]+'<select data-map="'+f[0]+'"><option value="-1">— select —</option>'+headers.map(function(h,i){return '<option value="'+i+'" '+(mapping[f[0]]===i?'selected':'')+'>'+esc(h||('Column '+(i+1)))+'</option>';}).join('')+'</select></label>';}).join('')+'</div><button class="btn sm" id="confirmImport" type="button">Import rows</button><span id="importError" class="status err"></span>';
    $('#confirmImport').onclick=function(){
      var m={}; Array.prototype.forEach.call(panel.querySelectorAll('select'),function(s){m[s.dataset.map]=+s.value;});
      if(m.drawing<0||m.part<0||m.qty<0){$('#importError').textContent='Select drawing number, part number and quantity columns.';return;}
      items=[]; matches=[]; var errors=[], seen={};
      matrix.slice(1).forEach(function(row,index){var drg=String(row[m.drawing]||'').trim(), part=String(row[m.part]||'').trim(), qty=Number(row[m.qty]), name=m.name>=0?String(row[m.name]||'').trim():'', weight=m.weight>=0?Number(row[m.weight]):null, itemNo=m.item>=0?String(row[m.item]||'').trim():''; var errs=[]; if(!drg)errs.push('Missing drawing number'); if(!part)errs.push('Missing part number'); if(!isFinite(qty)||qty<=0)errs.push('Quantity must be positive'); if(m.weight>=0&&row[m.weight]!==''&&row[m.weight]!=null&&(!isFinite(weight)||weight<0))errs.push('Weight must be zero or a positive number'); if(errs.length) errors.push({row:index+2,values:row,errors:errs.join('; ')}); else {var key=norm(drg)+'|'+norm(part); items.push({drawing:drg,itemNo:itemNo,part:part,name:name,qty:qty,excelWeight:weight,duplicate:!!seen[key]});seen[key]=true;} });
      itemFileName=window._itemName||''; $('#mappingPanel').hidden=true; $('#itemSummary').textContent=items.length+' rows imported · '+errors.length+' invalid rows'+(Object.keys(seen).length<items.length?' · duplicates identified':''); $('#workflowMode').textContent='Option A active: Excel defines requested parts and quantities; PDF drawings supply references and technical details.'; $('#runMatch').textContent='Match Excel items'; if(items.length&&docs.some(function(d){return d.status==='processed';}))matchItems();else renderMatches();
      if(errors.length){var csv='Row,Errors,Original row\n'+errors.map(function(x){return [x.row,csvCell(x.errors),csvCell(x.values.join(' | '))].join(',');}).join('\n'); download(new Blob([csv],{type:'text/csv'}),'item-list-errors.csv');}
    };
  }
  $('#itemFile').addEventListener('change', async function(e){var f=e.target.files[0];e.target.value='';if(!f)return;excelUploaded=true;window._itemName=f.name;items=[];matches=[];$('#workflowMode').textContent='Reading Excel item list…';try{
    var matrix;
    if(/\.csv$/i.test(f.name)){matrix=parseCsv((await f.text()).replace(/^\uFEFF/,''));}
    else if(/\.xlsx$/i.test(f.name)){var wb=new ExcelJS.Workbook(); await wb.xlsx.load(await f.arrayBuffer());var ws=wb.worksheets[0];matrix=[];ws.eachRow({includeEmpty:false},function(r){matrix.push(r.values.slice(1));});}
    else throw Error('.xls binary workbooks are not supported by the bundled reader. Save as .xlsx or .csv.');
    importMatrix(matrix);
  }catch(err){$('#itemSummary').textContent=err.message;}});
  $('#sampleTemplate').onclick=async function(){var wb=new ExcelJS.Workbook(),ws=wb.addWorksheet('Requested Parts');ws.addRow(['Drawing Number','Part Number','Part Name','Quantity']);ws.getRow(1).font={bold:true,color:{argb:'FFFFFFFF'}};ws.getRow(1).fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF20262A'}};ws.columns=[{width:24},{width:24},{width:34},{width:14}];ws.addRow(['DRG-001','PART-001','Example component',1]);var b=await wb.xlsx.writeBuffer();download(new Blob([b],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),'item-list-template.xlsx');};
  $('#clearItemList').onclick=function(){excelUploaded=false;items=[];matches=[];itemFileName='';$('#itemFile').value='';$('#mappingPanel').hidden=true;$('#itemSummary').textContent='No item list imported · PDF-only mode';$('#runMatch').textContent='Build parts list from PDFs';$('#workflowMode').textContent='Option B active: PDF BOM extraction supplies selectable items.';buildPdfOnly();};
  function download(blob,name){var a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(function(){URL.revokeObjectURL(a.href);},1000);}
  function matchItems(){
    matches=items.map(function(it){var sameDrg=docs.filter(function(d){return d.status==='processed'&&(norm(d.extracted.meta.drgNo)===norm(it.drawing)||norm(d.name).indexOf(norm(it.drawing))>=0);}); if(!sameDrg.length)return Object.assign({},it,{status:'not_found',reason:'Drawing number was not found in extracted drawing content or filenames'});
      var hits=[]; sameDrg.forEach(function(d){(d.extracted.rows||[]).forEach(function(r){if(norm(r.partNo)===norm(it.part))hits.push({doc:d,row:r});});});
      if(hits.length===1){var pdfWt=Number(hits[0].row.bomWt)||null,descConflict=!!(it.name&&norm(it.name)!==norm(hits[0].row.desc)),weightConflict=it.excelWeight!=null&&pdfWt!=null&&Math.abs(it.excelWeight-pdfWt)>0.01,conflict=descConflict||weightConflict||it.duplicate;var reasons=[];if(descConflict)reasons.push('Description differs · PDF: '+hits[0].row.desc);if(weightConflict)reasons.push('Weight differs · Excel: '+it.excelWeight+' / PDF: '+pdfWt);if(it.duplicate)reasons.push('Duplicate Excel line · confirm whether it is intentional');var pricing=BASE_PRICE.applyRow(hits[0].row);return Object.assign({},it,{status:conflict?'verify':'matched',reason:reasons.join(' | '),pdfDescription:hits[0].row.desc,doc:hits[0].doc,row:hits[0].row,itemNo:it.itemNo||hits[0].row.sno,weight:pdfWt==null?it.excelWeight:pdfWt,priceKey:pricing.basePriceKey,selected:!conflict,source:'excel'});}
      if(hits.length>1)return Object.assign({},it,{status:'verify',reason:'Part number appears in multiple drawings; verify the drawing reference',candidates:hits,doc:hits[0].doc,row:hits[0].row,itemNo:hits[0].row.sno,weight:hits[0].row.bomWt,selected:false,source:'excel'});
      var nameHits=[];if(it.name)sameDrg.forEach(function(d){(d.extracted.rows||[]).forEach(function(r){if(norm(r.desc)===norm(it.name))nameHits.push({doc:d,row:r});});});
      if(nameHits.length===1)return Object.assign({},it,{status:'verify',reason:'Part number not found; exact part name candidate needs review',doc:nameHits[0].doc,row:nameHits[0].row,itemNo:nameHits[0].row.sno,weight:nameHits[0].row.bomWt,selected:false,source:'excel'});
      return Object.assign({},it,{status:'not_found',reason:'Drawing found, requested part number not found'});
    }); $('#workflowMode').textContent='Option A active: Excel defines requested parts and quantities; PDF drawings supply references and technical details.'; renderMatches();
  }
  function buildPdfOnly(){
    if(excelUploaded)return;
    matches=[];
    docs.filter(function(d){return d.status==='processed';}).forEach(function(d){(d.extracted.rows||[]).forEach(function(r){var pricing=BASE_PRICE.applyRow(r);matches.push({drawing:d.extracted.meta.drgNo||d.name.replace(/\.pdf$/i,''),itemNo:r.sno,part:r.partNo,name:r.desc,qty:r.qty,weight:r.bomWt,status:'matched',source:'pdf',doc:d,row:r,page:r.page||1,priceKey:pricing.basePriceKey,selected:true});});});
    $('#workflowMode').textContent='Option B active: no Excel list uploaded. Extracted BOM parts are selected by default; clear any parts you do not want to quote.';
    $('#runMatch').textContent='Refresh extracted parts'; renderMatches();
  }
  $('#runMatch').onclick=function(){if(items.length)matchItems();else buildPdfOnly();};
  $('#matchSearch').oninput=renderMatches; $('#matchFilter').onchange=renderMatches;
  document.addEventListener('base-price-loaded',renderMatches);
  document.addEventListener('base-price-updated',function(){matches.forEach(function(m){if(m.row)BASE_PRICE.applyRow(m.row,m.priceKey);});renderMatches();});
  $('#pageSize').onchange=function(){page=0;renderMatches();};
  $('#sortRows').onchange=function(){page=0;renderMatches();};
  $('#prevPage').onclick=function(){page=Math.max(0,page-1);renderMatches();};
  $('#nextPage').onclick=function(){page++;renderMatches();};
  $('#addPart').onclick=function(){matches.push({drawing:'',itemNo:'',part:'',name:'',qty:1,weight:'',status:'verify',source:'manual',selected:true,reason:'Manually added; review before quotation'});renderMatches();};
  function renderMatches(){
    var counts={matched:0,not_found:0,verify:0}; matches.forEach(function(m){counts[m.status]++;if(m.row&&!m.priceKey)m.priceKey=BASE_PRICE.inferKey(m.row);});
    var processed=docs.filter(function(d){return d.status==='processed';}).length, bomDocs=docs.filter(function(d){return d.status==='processed'&&d.extracted.rows.length;}).length;
    var tableCount=docs.reduce(function(n,d){return n+(d.status==='processed'&&d.extracted?d.extracted.tableCount:0);},0), extractedCount=docs.reduce(function(n,d){return n+(d.status==='processed'&&d.extracted?d.extracted.rows.length:0);},0);
    $('#matchCounts').innerHTML=['matched','not_found','verify'].map(function(k){return '<div class="tile"><div class="k">'+(k==='matched'?'Matched / extracted':k==='not_found'?'Not found':'Needs verification')+'</div><div class="v">'+counts[k]+'</div></div>';}).join('')+'<div class="tile"><div class="k">PDFs processed / BOMs detected</div><div class="v">'+processed+' / '+bomDocs+'</div></div>'+'<div class="tile"><div class="k">BOM tables / extracted rows</div><div class="v">'+tableCount+' / '+extractedCount+'</div></div>'+'<div class="tile"><div class="k">Excel items</div><div class="v">'+(excelUploaded?items.length:'Not provided')+'</div></div>';
    var q=$('#matchSearch').value.toLowerCase(),filter=$('#matchFilter').value, sort=$('#sortRows').value, list=matches.map(function(m,i){return {m:m,i:i};}).filter(function(x){return (filter==='all'||x.m.status===filter)&&(!q||(x.m.part+' '+x.m.drawing+' '+x.m.name+' '+(x.m.row&&x.m.row.desc||'')).toLowerCase().includes(q));});list.sort(function(a,b){var av=a.m[sort],bv=b.m[sort];if(sort==='itemNo'||sort==='qty'||sort==='weight')return (Number(av)||0)-(Number(bv)||0);return String(av||'').localeCompare(String(bv||''),undefined,{numeric:true,sensitivity:'base'});});
    var pageSize=+$('#pageSize').value||100,pages=Math.max(1,Math.ceil(list.length/pageSize));page=Math.min(page,pages-1);$('#pageInfo').textContent=list.length?'Page '+(page+1)+' of '+pages+' · '+list.length+' rows':'No matching rows';$('#prevPage').disabled=page===0;$('#nextPage').disabled=page>=pages-1;
    var visible=list.slice(page*pageSize,(page+1)*pageSize);
    function edit(i,key,value,type){return '<input class="in '+(type==='number'?'num':'')+'" data-edit="'+key+'" data-i="'+i+'" value="'+esc(value)+'" aria-label="Edit '+key+'">';}
    function rateSelect(i,key){var options=BASE_PRICE.rateOptions(),html='<select class="in" data-edit="priceKey" data-i="'+i+'"><option value="">Choose material category</option>';options.forEach(function(o){html+='<option value="'+esc(o.key)+'" '+(key===o.key?'selected':'')+'>'+esc(o.key)+'</option>';});return html+'</select>';}
    $('#matchTable').innerHTML=visible.length?'<table><thead><tr><th>Select</th><th>Status</th><th>Drawing</th><th>Item</th><th>Part number</th><th>Description</th><th>Qty</th><th>Weight</th><th>Base rate</th><th>Page / PDF</th><th></th></tr></thead><tbody>'+visible.map(function(x){var m=x.m;return '<tr><td><input type="checkbox" data-select="'+x.i+'" '+(m.selected?'checked':'')+' aria-label="Select part"></td><td>'+esc(m.status)+'</td><td>'+edit(x.i,'drawing',m.drawing)+'</td><td>'+edit(x.i,'itemNo',m.itemNo||'')+'</td><td>'+edit(x.i,'part',m.part)+'</td><td>'+edit(x.i,'name',m.name||(m.row&&m.row.desc)||'')+(m.reason?'<small>'+esc(m.reason)+'</small>':'')+'</td><td>'+edit(x.i,'qty',m.qty,'number')+'</td><td>'+edit(x.i,'weight',m.weight==null?'':m.weight,'number')+'</td><td>'+rateSelect(x.i,m.priceKey)+'</td><td>'+(m.doc?'<button class="btn ghost sm" data-preview="'+x.i+'">Page '+esc(m.page||1)+' · View PDF</button>':'—')+'</td><td><button class="btn ghost sm" data-delete="'+x.i+'">Delete</button></td></tr>';}).join('')+'</tbody></table>':'<div class="empty">'+(docs.length&&!excelUploaded?'No BOM parts were extracted from readable PDFs. Scanned drawings need OCR or manual entry.':'Upload drawings and optionally an Excel list, then build the parts list.')+'</div>';
    Array.prototype.forEach.call(document.querySelectorAll('[data-select]'),function(c){c.onchange=function(){matches[+c.dataset.select].selected=c.checked;quoteState();};});
    Array.prototype.forEach.call(document.querySelectorAll('[data-edit]'),function(c){c.onchange=function(){var m=matches[+c.dataset.i],key=c.dataset.edit,v=c.value;m[key]=key==='qty'||key==='weight'||key==='unitPrice'?(v===''?'':Number(v)):v;if(m.row){if(key==='part')m.row.partNo=v;if(key==='name')m.row.desc=v;if(key==='qty')m.row.qty=Number(v);if(key==='weight')m.row.bomWt=v===''?null:Number(v);if(key==='priceKey'){m.priceKey=v;BASE_PRICE.applyRow(m.row,v);}}renderMatches();};});
    Array.prototype.forEach.call(document.querySelectorAll('[data-preview]'),function(b){b.onclick=function(){var m=matches[+b.dataset.preview];var url=URL.createObjectURL(m.doc.file);window.open(url+'#page='+(m.page||1),'_blank','noopener');};}); quoteState();
    Array.prototype.forEach.call(document.querySelectorAll('[data-delete]'),function(b){b.onclick=function(){matches.splice(+b.dataset.delete,1);renderMatches();};});
  }
  function quoteState(){var selected=matches.filter(function(m){return m.selected&&m.status!=='not_found'&&m.part&&Number(m.qty)>0&&m.priceKey;});var missing=matches.filter(function(m){return m.selected&&m.status!=='not_found'&&m.part&&Number(m.qty)>0&&!m.priceKey;}).length;$('#generateQuote').disabled=!selected.length||missing>0;$('#quotePanel').textContent=selected.length+' selected parts priced from the base template · '+missing+' selected parts need a base-rate category · '+matches.filter(function(m){return m.status==='not_found'||m.status==='verify'&&!m.selected;}).length+' unresolved or unselected items';}
  function addQuoteSummary(wb,rateRows,itemCount){
    var ws=wb.addWorksheet('2 MAIN',{views:[{state:'frozen',ySplit:5}]});
    var headers=['Lot (sets)','Drg wt kg','RM kg','A. Net RM','Plate RM extra (lot)','G. Bought-out','H. Cutting','I. Welding','J. Machining','K. Blast + paint','L. Grinding','M. Setting','N. Handling','O. Finishing','P. Inspection','Q. One-time / lot share','COST / SET','ICC','Credit','OH','Profit','Packing','PRICE / SET (Rs)','PRICE / SET (USD)','Rs/kg','Weld ref (wt x10)','Paint area m2 / set','Cut basis m·mm / set','Weld length m / set','M10 holes / set','Pad qty','Screw qty','Washer qty','I-beam saw cuts','Other saw/mitre cuts'];
    ws.mergeCells(1,2,1,36);ws.getCell(1,2).value='2 MAIN - QUOTE BREAK-UP PER SET | linked to selected BOM and 0 BASE PRICE MASTER';ws.getCell(1,2).font={bold:true,color:{argb:'FFFFFFFF'},size:14};ws.getCell(1,2).fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF1F3864'}};
    ws.mergeCells(2,2,2,36);ws.getCell(2,2).value='Fill applicable yellow production inputs before issue. BOMs do not consistently include paint area, cut basis, weld length, machined holes or bought-out quantities.';ws.getCell(2,2).font={italic:true,size:10};
    headers.forEach(function(h,i){var c=ws.getCell(4,i+2);c.value=h;c.font={bold:true,size:10};c.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFD9E1F2'}};c.alignment={horizontal:'center',vertical:'middle',wrapText:true};c.border={bottom:{style:'thin',color:{argb:'FF888888'}}};});
    ['K_INV','K_CREDIT','K_OH','K_PROFIT','K_PF'].forEach(function(k,i){var c=ws.getCell(5,19+i);c.value={formula:`'0 BASE PRICE MASTER'!D${rateRows[k]}`};c.numFmt='0.0%';});
    [1,5,12].forEach(function(lot,i){var r=6+i;ws.getCell(r,2).value=lot;
      var set=function(col,formula,fmt){var c=ws.getCell(r,col);c.value=typeof formula==='string'?{formula:formula}:formula;if(fmt)c.numFmt=fmt;};
      var last=5+itemCount, rmEnd=Math.max(6,last);set(3,`SUM('RM WORKING'!M6:M${rmEnd})`,'0.00');set(4,`SUM('RM WORKING'!O6:O${rmEnd})`,'0.00');set(5,`SUM('RM WORKING'!T6:T${rmEnd})`,'#,##0');
      set(6,`SUMIF('RM WORKING'!D6:D${rmEnd},"PLATE",'RM WORKING'!O6:O${rmEnd})*'0 BASE PRICE MASTER'!D${rateRows[lot===1?'Y1':lot===5?'Y5':'Y12']}`,'#,##0');
      set(7,`AF${r}*'0 BASE PRICE MASTER'!D${rateRows.BO_PAD}+AG${r}*'0 BASE PRICE MASTER'!D${rateRows.BO_SCR}+AH${r}*'0 BASE PRICE MASTER'!D${rateRows.BO_WSH}`,'#,##0.00');set(8,`AC${r}*'0 BASE PRICE MASTER'!D${rateRows.R_CUT}+AI${r}*'0 BASE PRICE MASTER'!D${rateRows.R_SAW_IB}+AJ${r}*'0 BASE PRICE MASTER'!D${rateRows.R_SAW}`,'#,##0.00');set(9,`AD${r}*'0 BASE PRICE MASTER'!D${rateRows.R_WELD}`,'#,##0.00');set(10,`'0 BASE PRICE MASTER'!D${rateRows.M1_R}*('0 BASE PRICE MASTER'!D${rateRows.M_SET}+AE${r}*'0 BASE PRICE MASTER'!D${rateRows.M_TAP}/60)`,'#,##0.00');set(11,`D${r}*'0 BASE PRICE MASTER'!D${rateRows.R_BLAST}+AB${r}*'0 BASE PRICE MASTER'!D${rateRows.R_PAINT}`,'#,##0.00');
      set(12,`D${r}*'0 BASE PRICE MASTER'!D${rateRows.G_GRIND}`,'#,##0.00');set(13,`C${r}*'0 BASE PRICE MASTER'!D${rateRows.G_SET}`,'#,##0.00');set(14,`D${r}*'0 BASE PRICE MASTER'!D${rateRows.G_HANDLE}`,'#,##0.00');set(15,`C${r}*'0 BASE PRICE MASTER'!D${rateRows.G_FINISH}`,'#,##0.00');set(16,`IF(C${r}>=100,'0 BASE PRICE MASTER'!D${rateRows.G_INSP},0)`,'#,##0.00');set(17,`('0 BASE PRICE MASTER'!D${rateRows.ONE_FIX}+'0 BASE PRICE MASTER'!D${rateRows.ONE_LOT})/B${r}`,'#,##0.00');
      set(18,`SUM(E${r}:Q${r})`,'#,##0.00');['K_INV','K_CREDIT','K_OH','K_PROFIT','K_PF'].forEach(function(k,j){set(19+j,`R${r}*'0 BASE PRICE MASTER'!D${rateRows[k]}`,'#,##0.00');});set(24,`ROUND(SUM(R${r}:W${r}),-2)`,'#,##0');set(25,`ROUND(X${r}/'0 BASE PRICE MASTER'!D${rateRows.FX_USD},0)`,'#,##0');set(26,`IF(C${r}>0,X${r}/C${r},0)`,'#,##0.00');
      [28,29,30,31,32,33,34,35,36].forEach(function(col){var input=ws.getCell(r,col);input.value=null;input.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFFFFF00'}};input.protection={locked:false};input.numFmt=col>=32?'0.##':'#,##0.00';});
      for(var col=2;col<=36;col++){var c=ws.getCell(r,col);c.border={top:{style:'thin',color:{argb:'FFAAAAAA'}},bottom:{style:'thin',color:{argb:'FFAAAAAA'}},left:{style:'thin',color:{argb:'FFAAAAAA'}},right:{style:'thin',color:{argb:'FFAAAAAA'}}};}
    });
    ws.getRow(4).height=52;ws.columns.forEach(function(c,i){c.width=i<1?3:i===1?12:i<8?16:i>=27?18:14;});
  }
  function fillCustomerQuotation(wb,itemCount,prices){
    var q=wb.getWorksheet('1 CUSTOMER QUOTE');if(!q)throw Error('The supplied customer quotation sheet is missing.');
    q.getCell('H6').value='';q.getCell('A7').value='';q.getCell('H7').value=new Date();q.getCell('A8').value='';q.getCell('H8').value='';
    q.getCell('A9').value='Sub: Consolidated quotation for '+itemCount+' selected drawing item'+(itemCount===1?'':'s');q.getCell('H9').value='INR, budgetary';
    q.getCell('B13').value='';q.getCell('C13').value='Selected drawing parts package ('+itemCount+' items)';q.getCell('D13').value=1;
    q.getCell('E13').value=prices[0].inr;q.getCell('F13').value=prices[1].inr;q.getCell('G13').value=prices[2].inr;q.getCell('H13').value=prices[2].inr*12;q.getCell('I13').value=prices[2].usd;
    q.getCell('J13').value='Selected items are costed from the attached drawing BOMs and base-price master.';
    q.getCell('C16').value='Budgetary, per set. Final production scope and missing process inputs to be confirmed.';
    q.getCell('C17').value='As specified in the uploaded drawing PDFs; confirm before order.';
    q.getCell('C18').value='Surface treatment charges apply only where the required paint area is entered in the costing inputs.';
    q.getCell('C19').value='GST extra, if applicable.';
    q.getCell('C20').value='To be confirmed.';q.getCell('C21').value='To be confirmed.';q.getCell('C22').value='To be confirmed.';
    q.getCell('C23').value='Includes the selected parts from the uploaded item list / PDF BOM. See quotation scope.';
    q.state='visible';
  }
  $('#generateQuote').onclick=async function(){
    var selectedParts=matches.filter(function(m){return m.status!=='not_found'&&m.selected&&m.part&&Number(m.qty)>0;});if(!selectedParts.length)return;
    if(!confirm('Generate the consolidated quotation in the drawing working-sheet format?\n\nPDFs uploaded: '+docs.length+'\nPDFs processed: '+docs.filter(function(d){return d.status==='processed';}).length+'\nParts in list: '+matches.length+'\nSelected for quotation: '+selectedParts.length))return;
    var quotationRows=selectedParts.map(function(m,i){var r=m.row?Object.assign({},m.row):CORE.buildRow({sno:i+1,partNo:m.part,desc:m.name||'',qty:Number(m.qty),wt:m.weight==null?null:Number(m.weight)});r.sno=i+1;r.partNo=m.part;r.desc=m.name||(r.desc||'');r.qty=Number(m.qty);if(m.weight!==''&&m.weight!=null){r.wt=Number(m.weight);r.bomWt=Number(m.weight);}r.grade=m.doc&&m.doc.extracted.meta.material||'';var refs=[];if(m.drawing)refs.push('Drawing '+m.drawing);if(m.page)refs.push('Page '+m.page);r.remarks=[r.remarks,refs.join(' · ')].filter(Boolean).join(' | ');return r;});
    var totalWt=quotationRows.reduce(function(n,r){return n+(Number(r.bomWt)||0)*(Number(r.qty)||0);},0),params={ca:BASE_PRICE.getValue('R_CA'),rmRate:0,scrapRate:BASE_PRICE.getValue('R_SCRAP'),scrapRecovery:BASE_PRICE.getValue('R_SCRAPREC'),wtMode:'piece'};
    await BASE_PRICE.ready;quotationRows.forEach(function(r,i){BASE_PRICE.applyRow(r,selectedParts[i].priceKey);});
    var meta={sheetNo:'01',drgNo:'CONSOLIDATED',partName:'QUOTATION',rev:'00',material:'',drgWt:totalWt,company:''};
    var wb=CORE.buildWorkbook(ExcelJS,{meta:meta,params:params,rows:quotationRows},new ExcelJS.Workbook());
    wb.worksheets[0].name='Quotation';wb.views=[{activeTab:0,firstSheet:0,visibility:'visible',x:0,y:0}];
    var buf=await wb.xlsx.writeBuffer();download(new Blob([buf],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),'consolidated-quotation.xlsx');
    var calc=CORE.calc(quotationRows,params),heads=CORE.HEAD,tableRows=quotationRows.map(function(r,i){var c=calc.rows[i];var vals=[r.sno,r.partNo,r.desc,r.type,r.grade||'',r.thk||'',r.l||'',r.b||'',r.tubeLg||'',params.ca,r.qty,c.drg,c.totDrg,c.rm,c.rmTot,c.rmRate,c.rmCost,c.scrapWt,c.scrapVal,c.net,r.remarks||''];return '<tr>'+vals.map(function(v){return '<td>'+esc(typeof v==='number'?v.toFixed(2):v==null?'':v)+'</td>';}).join('')+'</tr>';}).join('');
    var totals=Array(heads.length).fill('');totals[2]='TOTAL A - NET RM';totals[12]=calc.totals.totDrg;totals[14]=calc.totals.rmTot;totals[16]=calc.totals.rmCost;totals[17]=calc.totals.scrapWt;totals[18]=calc.totals.scrapVal;totals[19]=calc.totals.net;
    var html='<!doctype html><html><head><meta charset="utf-8"><title>Consolidated Quotation</title><style>@page{size:landscape;margin:8mm}body{font:10px Calibri,Arial;margin:12px;color:#111}h1{background:#1f3864;color:white;padding:8px;font-size:15px}p.note{font-style:italic}table{border-collapse:collapse;width:100%;table-layout:auto}th,td{border:1px solid #999;padding:4px 5px}th{background:#d9e1f2;text-align:center}td{white-space:nowrap}.total{background:#ffa000;font-weight:bold}button{padding:9px 16px;background:#d35a06;color:white;border:0;margin:12px 0}@media print{button{display:none}}</style></head><body><h1>01 CONSOLIDATED - PART WORKING SHEET | CONSOLIDATED - QUOTATION - REV 00 - DRAWING WT '+totalWt.toFixed(2)+' KG</h1><p class="note">Rates and allowances are calculated from the default 0 BASE PRICE MASTER. Technical dimensions, weights and quantities are taken from the selected drawing BOM or uploaded item list.</p><h2>A. BOM WORKING | RM cost less scrap value</h2><table><thead><tr>'+heads.map(function(h){return '<th>'+esc(h)+'</th>';}).join('')+'</tr></thead><tbody>'+tableRows+'<tr class="total">'+totals.map(function(v){return '<td>'+esc(v==null?'':typeof v==='number'?v.toFixed(2):v)+'</td>';}).join('')+'</tr></tbody></table><button onclick="print()">Print / Save as PDF</button></body></html>';
    var w=window.open('','_blank');if(w){w.document.write(html);w.document.close();}$('#quotePanel').textContent='Generated the consolidated quotation in the drawing working-sheet format. The Excel file contains a single Quotation sheet; default rates are calculated from 0 BASE PRICE MASTER, which is not included.';
  };
})();
