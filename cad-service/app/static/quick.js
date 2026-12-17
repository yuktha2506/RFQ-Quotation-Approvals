/* Nesting from drawings:
   1 upload drawings (PDF / DXF / DWG, loose or ZIP) + part list (XLSX)  2 check: thickness / qty per set / Rev No and
   the list of what must be fixed  3 nesting (starts by itself when nothing blocks)  4 thickness-wise result with
   PDF / DXF / Excel downloads. Addresses are relative ("api/..."), so this works on its own and inside the RFQ site. */
(function () {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const base = (name) => String(name || "").split(/[\\/]/).pop();
  const PAGE = 60;
  let jobId = null, shown = 0, drawings = [], busy = false, zoom = 1, check = null;

  async function api(path, options = {}) {
    const response = await fetch(path, { cache: "no-store", ...options });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(typeof body.detail === "string" ? body.detail : body.detail?.message || `HTTP ${response.status}`), { status: response.status });
    return body;
  }
  const json = (method, body) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  function notice(message, kind = "") {
    const el = $("#quick-notice");
    el.textContent = message || "";
    el.className = `notice${kind ? ` ${kind}` : ""}${message ? "" : " hidden"}`;
  }
  function progress(label, fraction) {
    $("#quick-progress").classList.toggle("hidden", label == null);
    if (label == null) return;
    $("#quick-progress-label").textContent = label;
    const pct = Math.max(0, Math.min(100, Math.round((fraction || 0) * 100)));
    $("#quick-progress-value").textContent = `${pct}%`;
    $("#quick-progress-fill").style.width = `${pct}%`;
  }
  function step(name) {
    const order = ["upload", "check", "nest", "result"];
    document.querySelectorAll("#quick-steps li").forEach((li) => {
      const i = order.indexOf(li.dataset.step), now = order.indexOf(name);
      li.className = i < now ? "done" : i === now ? "now" : "";
    });
  }
  const numbers = (text) => String(text || "").split(/[,;\s]+/).map(Number).filter((v) => v > 0);
  const sizes = (text) => String(text || "").split(/[,;]+/).map((s) => s.toLowerCase().split(/[x×*]/).map((v) => Number(v.trim())))
    .filter((p) => p.length === 2 && p.every((v) => v > 0));
  const num = (v, d = 0) => Number(v || 0).toLocaleString(undefined, { maximumFractionDigits: d });

  function options() {
    const f = $("#quick-form").elements;
    const stock = sizes(f.stock.value)[0] || null;
    return {
      one_set_widths: numbers(f.widths.value), one_set_length: Number(f.one_len.value) || 6300,
      full_plates: sizes(f.full.value), job_stock: stock,
      spacing_mm: Number(f.spacing.value) || 0, sheet_margin_mm: Number(f.margin.value) || 0,
      free_rotation: f.free.checked, rotation_step: Number(f.step.value) || 15,
      search_seconds: Number(f.seconds.value) || 15, full_plate_seconds: Math.max(3, Math.round((Number(f.seconds.value) || 15) * 0.7)),
    };
  }

  async function loadJobs(select) {
    try {
      const data = await api("api/jobs");
      const jobs = Array.isArray(data) ? data : data.items || data.jobs || [];
      $("#quick-job").innerHTML = '<option value="">—</option>' + jobs.map((j) =>
        `<option value="${esc(j.id)}">${esc(j.name)} · ${esc(String(j.status).replace(/_/g, " "))}</option>`).join("");
      if (select) $("#quick-job").value = select;
    } catch (error) { /* list is optional */ }
  }

  // one ZIP goes as it is; anything else (loose drawings, part list, several ZIPs) is packed by the server
  function upload(files) {
    return new Promise((resolve, reject) => {
      const form = new FormData();
      const single = files.length === 1 && /\.zip$/i.test(files[0].name);
      if (single) form.append("file", files[0]); else files.forEach((f) => form.append("files", f));
      const xhr = new XMLHttpRequest();
      xhr.open("POST", single ? "api/jobs" : "api/jobs/files");
      const label = files.length === 1 ? files[0].name : `${files.length} files`;
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) progress(`Uploading ${label}`, e.loaded / e.total * 0.5); };
      xhr.onload = () => {
        let body = {};
        try { body = JSON.parse(xhr.responseText); } catch (e) { /* IIS error page */ }
        if (xhr.status >= 200 && xhr.status < 300 && body.id) resolve(body);
        else reject(new Error(typeof body.detail === "string" ? body.detail : `Upload failed (HTTP ${xhr.status}). For very large uploads ask IT to run SETUP-CAD.bat (upload time limit).`));
      };
      xhr.onerror = () => reject(new Error("The upload was interrupted."));
      xhr.send(form);
    });
  }

  async function waitForJob(id) {
    for (;;) {
      const job = await api(`api/jobs/${id}`);
      if (!["queued", "processing"].includes(job.status)) return job;
      const total = job.total_files || 0, done = total - (job.pending_files || 0);
      progress(total ? `Reading drawings · ${done} of ${total}` : "Reading drawings", 0.5 + (total ? done / total : 0) * 0.45);
      await sleep(1500);
    }
  }

  async function waitForNest(id) {
    for (;;) {
      const result = await api(`api/jobs/${id}/quick`);
      const p = result.progress || {};
      progress(`Nesting · ${p.step || ""}`, p.total ? p.done / p.total : 0);
      if (result.status !== "running" && (result.files_ready || result.status !== "complete")) return result;
      await sleep(2000);
    }
  }

  function lock(on) {
    busy = on;
    ["#quick-go", "#quick-again", "#quick-generate", "#quick-recheck", "#quick-accept-all"].forEach((s) => { $(s).disabled = on; });
  }

  async function run(event) {
    event?.preventDefault();
    if (busy) return;
    const files = Array.from($("#quick-file").files || []);
    let id = files.length ? null : $("#quick-job").value;
    if (!files.length && !id) { notice("Choose the drawings (and the part list), or pick a job that is already uploaded.", "error"); return; }
    lock(true);
    notice(""); $("#quick-result").classList.add("hidden"); $("#quick-check").classList.add("hidden");
    try {
      if (files.length) {
        step("upload");
        const job = await upload(files);
        id = job.id;
        await loadJobs(id);
      }
      jobId = id;
      progress("Reading drawings", 0.5);
      const job = await waitForJob(id);
      if (job.status === "failed") throw new Error(job.error || "The files could not be read.");
      if (typeof window.openJob === "function") window.openJob(id).catch(() => {});   // other CAD screens follow
      progress(null);
      await loadCheck(true);
    } catch (error) {
      progress(null);
      notice(error.message, "error");
    } finally {
      lock(false);
    }
  }

  // ---------------- 2 Check
  const SRC = { "part list": "part list", drawing: "drawing", "file name": "file name", guess: "assumed", manual: "typed", typed: "typed", missing: "missing" };
  async function loadCheck(auto) {
    check = await api(`api/jobs/${jobId}/check`);
    renderCheck();
    step("check");
    if (auto && check.ready && check.parts.length) {
      notice("Nothing needs clarification — nesting started.", "success");
      await generate(true);
    } else if (!check.ready) {
      notice(`${check.blocking} item${check.blocking === 1 ? "" : "s"} must be fixed or accepted before nesting. Fix them below, then press Generate nesting.`, "warning");
    } else if (auto) {
      notice("No cuttable drawings were found.", "error");
    }
  }

  function issueHtml(issue) {
    const actions = [];
    if (issue.drawing_id && issue.fix.includes("exclude")) actions.push(`<button type="button" class="button button-secondary" data-exclude="${esc(issue.drawing_id)}">Leave out</button>`);
    if (issue.drawing_id && issue.fix.some((f) => f !== "exclude")) actions.push(`<button type="button" class="button button-secondary" data-goto="${esc(issue.drawing_id)}">Edit</button>`);
    if (issue.can_accept) actions.push(issue.accepted
      ? `<button type="button" class="button button-secondary" data-unaccept="${esc(issue.id)}">Undo</button>`
      : `<button type="button" class="button button-secondary" data-accept="${esc(issue.id)}">Accept</button>`);
    return `<li class="issue ${issue.accepted ? "accepted" : issue.level}">
      <span class="tag">${issue.accepted ? "Accepted" : issue.level === "error" ? "Must fix" : "Please check"}</span>
      <span class="what"><b>${esc(issue.part || base(issue.name) || "")}</b> ${esc(issue.text)}</span>
      <span class="acts">${actions.join("")}</span></li>`;
  }

  function renderCheck() {
    $("#quick-check").classList.remove("hidden");
    const c = check;
    const lists = c.partlist.map((p) => `${esc(base(p.file))}${p.error ? ` <b class="bad">(${esc(p.error)})</b>` : ` (${p.rows} rows)`}`).join(", ");
    const dwg = c.dwg && (c.dwg.converted.length || c.dwg.failed.length) ? ` · DWG converted ${c.dwg.converted.length}, not converted ${c.dwg.failed.length}` : "";
    $("#quick-check-summary").innerHTML = `
      <span class="pill ${c.ready ? "ok" : "bad"}">${c.ready ? "Ready to nest" : `${c.blocking} must fix`}</span>
      ${c.checks ? `<span class="pill warn">${c.checks} please check</span>` : ""}
      <span>${c.parts.length} drawings to cut · ${c.thickness.length} thickness${c.thickness.length === 1 ? "" : "es"} ·
      part list: ${lists || "<b>none uploaded</b> (values from drawings / file names)"}${dwg}</span>`;
    const open = c.issues.filter((i) => !i.accepted), done = c.issues.filter((i) => i.accepted);
    $("#quick-issues").innerHTML = c.issues.length ? `<h3 class="quick-h3">Before nesting</h3>
      <ul class="quick-issues">${open.map(issueHtml).join("")}</ul>
      ${done.length ? `<details class="quick-accepted"><summary>${done.length} accepted</summary><ul class="quick-issues">${done.map(issueHtml).join("")}</ul></details>` : ""}` : "";
    const marks = {};
    c.issues.filter((i) => !i.accepted && i.drawing_id).forEach((i) => { (marks[i.drawing_id] = marks[i.drawing_id] || []).push(i.level); });
    const rows = (p) => {
      const m = marks[p.drawing_id] || [];
      const cls = m.includes("error") ? "row-error" : m.length ? "row-check" : "";
      const view = `api/jobs/${jobId}/drawings/${p.drawing_id}/view`;
      const rev = p.rev_title || p.rev_list || p.rev_file;
      const revNote = [p.rev_title ? `title ${p.rev_title}` : "not in title block", p.rev_list ? `list ${p.rev_list}` : "", p.rev_file ? `file ${p.rev_file}` : ""].filter(Boolean).join(" · ");
      return `<tr class="${cls}" id="qrow-${esc(p.drawing_id)}">
        <td class="thumbcell"><img loading="lazy" src="${esc(view)}" alt="" data-view="${esc(view)}" data-name="${esc(base(p.name))}" data-source="api/jobs/${esc(jobId)}/drawings/${esc(p.drawing_id)}/source" ${p.kind === "pdf" ? 'data-light="1"' : ""}></td>
        <td><b>${esc(p.part)}</b><div class="sub">${esc(p.description || base(p.name))}</div></td>
        <td class="num" title="${esc(revNote)}">${esc(rev || "—")}<div class="sub">${esc(p.rev_title ? "title block" : p.rev_list ? "part list" : p.rev_file ? "file name" : "")}</div></td>
        <td><input class="cell num" type="number" min="0.1" step="any" value="${esc(p.thickness_mm ?? "")}" data-id="${esc(p.drawing_id)}" data-field="thickness_mm"><div class="sub src-${esc(p.sources.thickness_mm.replace(" ", "-"))}">${esc(SRC[p.sources.thickness_mm] || "")}</div></td>
        <td><input class="cell num" type="number" min="1" step="1" value="${esc(p.quantity ?? "")}" data-id="${esc(p.drawing_id)}" data-field="quantity"><div class="sub src-${esc(p.sources.quantity.replace(" ", "-"))}">${esc(SRC[p.sources.quantity] || "")}</div></td>
        <td><input class="cell" value="${esc(p.material ?? "")}" data-id="${esc(p.drawing_id)}" data-field="material"><div class="sub src-${esc(p.sources.material.replace(" ", "-"))}">${esc(SRC[p.sources.material] || "")}</div></td>
        <td class="num">${p.length_mm ? `${num(p.length_mm)} × ${num(p.width_mm)}` : "—"}</td>
        <td><button type="button" class="button button-secondary small" data-exclude="${esc(p.drawing_id)}" title="Do not nest this drawing">Leave out</button></td></tr>`;
    };
    const head = `<thead><tr><th></th><th>Part / description</th><th>Rev</th><th>Thk (mm)</th><th>Qty / set</th><th>Material</th><th>Size L × B</th><th></th></tr></thead>`;
    const grouped = c.thickness.map((t) => {
      const set = new Set(t.drawings);
      const parts = c.parts.filter((p) => set.has(p.drawing_id));
      return `<h3 class="quick-h3">${num(t.thickness_mm, 2)} mm · ${esc(t.material || "material ?")} <small class="section-description">${t.parts} part${t.parts === 1 ? "" : "s"} · ${t.qty_per_set} pcs per set</small></h3>
        <div class="quick-table-wrap"><table class="quick-table check-table">${head}<tbody>${parts.map(rows).join("")}</tbody></table></div>`;
    });
    const grouped_ids = new Set(c.thickness.flatMap((t) => t.drawings));
    const other = c.parts.filter((p) => !grouped_ids.has(p.drawing_id));
    if (other.length) grouped.push(`<h3 class="quick-h3">No thickness / not readable <small class="section-description">${other.length} drawing${other.length === 1 ? "" : "s"}</small></h3>
      <div class="quick-table-wrap"><table class="quick-table check-table">${head}<tbody>${other.map(rows).join("")}</tbody></table></div>`);
    $("#quick-check-tables").innerHTML = grouped.join("");
    const refs = c.references;
    $("#quick-refs").classList.toggle("hidden", !refs.length);
    $("#quick-refs summary").textContent = `Not nested (${refs.length}): reference PDFs, assemblies, left out, other files`;
    $("#quick-refs ul").innerHTML = refs.map((r) => `<li><b>${esc(base(r.name))}</b> — ${esc(r.reason)}${r.rev ? ` · title-block Rev ${esc(r.rev)}` : ""}${r.manual ? ` <button type="button" class="button button-secondary small" data-include="${esc(r.drawing_id)}">Nest it again</button>` : ""}</li>`).join("");
    $("#quick-generate").textContent = c.ready ? "Generate nesting" : "Generate nesting anyway";
    $("#quick-generate").classList.toggle("button-primary", c.ready);
    $("#quick-generate").classList.toggle("button-secondary", !c.ready);
  }

  async function patchDrawing(id, values) {
    await api(`api/jobs/${jobId}/drawings/${id}`, json("PATCH", values));
    await loadCheck(false);
  }

  // ---------------- 3 Nesting
  async function generate(auto) {
    if (!auto && check && !check.ready &&
        !window.confirm(`${check.blocking} item(s) still need clarification. Nest anyway with the values shown?`)) return;
    lock(true);
    step("nest");
    $("#quick-result").classList.add("hidden");
    try {
      progress("Nesting", 0);
      await api(`api/jobs/${jobId}/quick`, json("POST", options()));
      const result = await waitForNest(jobId);
      progress(null);
      if (result.status === "failed") throw new Error(result.error || "The nesting failed.");
      $("#quick-check").classList.add("hidden");
      notice("");
      show(result);
    } catch (error) {
      progress(null);
      notice(error.message, "error");
      step("check");
    } finally {
      lock(false);
    }
  }

  // ---------------- 4 Result
  const pct = (v) => `${Number(v || 0).toFixed(1)}%`;
  const KIND = { one_set: "1 set", full_plate: "Full plate", job_qty: "Job quantity" };

  function show(result) {
    step("result");
    $("#quick-result").classList.remove("hidden");
    $("#quick-excel").href = `api/jobs/${jobId}/quick/details.xlsx`;
    $("#quick-bom").href = `api/jobs/${jobId}/quick/bom.xlsx`;
    $("#quick-pdf").href = `api/jobs/${jobId}/quick/layouts.pdf`;
    $("#quick-pdf").classList.toggle("hidden", !result.pdf_ready);
    $("#quick-dxf").href = `api/jobs/${jobId}/quick/dxf.zip`;
    const left = result.left_out || [];
    const info = result.drawings || {};
    const warn = left.length ? `${left.length} file${left.length === 1 ? " was" : "s were"} not nested: ${left.slice(0, 4).map((x) => `${base(x.name)} (${x.reason})`).join("; ")}${left.length > 4 ? " …" : ""}` : "";
    $("#quick-warning").textContent = warn;
    $("#quick-warning").classList.toggle("hidden", !warn);
    $("#quick-tables").innerHTML = (result.groups || []).map((group, g) => {
      const title = `${num(group.thickness_mm, 2)} mm · ${esc(group.material)}`;
      const parts = (group.drawings || []).map((id) => ({ id, ...(info[id] || {}) }));
      const partRows = parts.map((p) => {
        const view = `api/jobs/${jobId}/drawings/${p.id}/view`;
        return `<tr><td class="thumbcell"><img loading="lazy" src="${esc(view)}" alt="" data-view="${esc(view)}" data-name="${esc(base(p.source_name))}" data-source="api/jobs/${esc(jobId)}/drawings/${esc(p.id)}/source" ${p.extension === "pdf" ? 'data-light="1"' : ""}></td>
          <td><b>${esc(p.part || p.part_number || base(p.source_name))}</b><div class="sub">${esc(p.component_name || base(p.source_name))}</div></td>
          <td class="num">${esc(p.rev || "—")}</td><td class="num">${esc(p.quantity ?? "")}</td>
          <td class="num">${p.length_mm ? `${num(p.length_mm)} × ${num(p.width_mm)}` : "—"}</td>
          ${group.options.map((o) => `<td class="num">${(p.quantity || 0) * (o.kind === "full_plate" ? o.sets : 1)}</td>`).join("")}</tr>`;
      }).join("");
      const optionHead = group.options.map((o) => `<th class="num">${KIND[o.kind]}${o.kind === "full_plate" ? ` ${o.sets} sets` : ""}<div class="sub">${num(o.width)}×${num(o.length)}</div></th>`).join("");
      const rows = group.options.map((o, k) => `<tr>
        <td><b>${KIND[o.kind]}</b>${o.kind === "full_plate" ? ` · ${o.sets} sets` : ""}</td>
        <td class="num">${num(o.width)} × ${num(o.length)}</td>
        <td class="num">${num(o.used_length_mm)}</td>
        <td class="num">${o.placed}${o.sheets > 1 ? ` · ${o.sheets} sheets` : ""}</td>
        <td class="num yield">${pct(o.yield_used_percent)}</td>
        <td class="num">${pct(o.yield_full_percent)}</td>
        <td class="num">${num(o.offcut_length_mm)}</td>
        <td class="pics">${o.svg.map((src, s) => `<img src="${esc(src)}" alt="${esc(o.files[s])}" title="${esc(o.files[s])}" data-view="${esc(src)}" data-name="${esc(o.files[s])}" data-light="1">`).join(" ")}</td>
        <td class="dl"><a class="button button-secondary small" href="api/jobs/${esc(jobId)}/quick/pdf/${g}/${k}" download>PDF</a>
          <a class="button button-secondary small" href="api/jobs/${esc(jobId)}/quick/dxf/${g}/${k}" download>DXF</a></td>
      </tr>`).join("");
      const body = group.options.length ? `
        <div class="quick-table-wrap"><table class="quick-table"><thead><tr><th>Option</th><th>Plate W × L (mm)</th><th>Length used</th><th>Parts</th><th>Yield (used)</th><th>Yield (full)</th><th>Off-cut (mm)</th><th>Layout</th><th>Download</th></tr></thead><tbody>${rows}</tbody></table></div>`
        : `<p class="notice error">No layout: ${esc((group.excluded || []).map((x) => x.reason).join("; "))}</p>`;
      return `<div class="quick-group">
        <div class="quick-group-head"><h3 class="quick-h3">${title} <small class="section-description">${parts.length} parts · ${group.set_parts} pcs per set</small></h3>
          ${group.options.length ? `<span><a class="button button-secondary small" href="api/jobs/${esc(jobId)}/quick/pdf/${g}" download>PDF ${num(group.thickness_mm, 2)} mm</a>
          <a class="button button-secondary small" href="api/jobs/${esc(jobId)}/quick/dxf/${g}" download>DXF ${num(group.thickness_mm, 2)} mm</a></span>` : ""}</div>
        <div class="quick-table-wrap"><table class="quick-table parts-table"><thead><tr><th></th><th>Part</th><th>Rev</th><th>Qty / set</th><th>Size L × B</th>${optionHead}</tr></thead><tbody>${partRows}</tbody></table></div>
        ${body}</div>`;
    }).join("");
    drawings = Object.entries(info).map(([id, d]) => ({ id, ...d }))
      .sort((a, b) => String(a.source_name).localeCompare(String(b.source_name)));
    shown = 0;
    $("#quick-gallery").innerHTML = "";
    more();
  }

  function more() {
    const next = drawings.slice(shown, shown + PAGE);
    shown += next.length;
    $("#quick-gallery").insertAdjacentHTML("beforeend", next.map((d) => {
      const viewable = ["dxf", "pdf"].includes(d.extension);
      const view = `api/jobs/${jobId}/drawings/${d.id}/view`;
      const source = `api/jobs/${jobId}/drawings/${d.id}/source`;
      const name = base(d.source_name);
      return `<div class="quick-card">
        <div class="thumb ${d.extension === "pdf" ? "pdf" : ""}" ${viewable ? `data-view="${esc(view)}" data-name="${esc(name)}" data-source="${esc(source)}" ${d.extension === "pdf" ? 'data-light="1"' : ""}` : ""}>
          ${viewable ? `<img loading="lazy" src="${esc(view)}" alt="${esc(name)}">` : `<span class="facts">${esc(d.extension || "file").toUpperCase()}</span>`}</div>
        <div class="name">${esc(name)}</div>
        <div class="facts">${esc(d.part_number || "")}${d.rev ? ` · Rev ${esc(d.rev)}` : ""}${d.thickness_mm ? ` · ${esc(d.thickness_mm)} mm` : ""}${d.quantity ? ` · qty ${esc(d.quantity)}` : ""}</div>
        <div class="acts">${viewable ? `<button type="button" class="button button-secondary" data-view="${esc(view)}" data-name="${esc(name)}" data-source="${esc(source)}" ${d.extension === "pdf" ? 'data-light="1"' : ""}>View</button>` : ""}
          <a class="button button-secondary" href="${esc(source)}" download="${esc(name)}" title="Downloads the drawing file to open in eDrawings">Open in eDrawings</a></div>
      </div>`;
    }).join(""));
    $("#quick-more").classList.toggle("hidden", shown >= drawings.length);
  }

  // ---------------- viewer
  function openViewer(src, name, source, light) {
    zoom = 1;
    $("#quick-viewer-title").textContent = name || "";
    const img = $("#quick-viewer-img");
    img.style.transform = "";
    img.onload = () => fit();
    img.src = src;
    $("#quick-viewer-body").classList.toggle("light", Boolean(light));
    const open = $("#quick-viewer-open");
    open.classList.toggle("hidden", !source);
    if (source) { open.href = source; open.setAttribute("download", name || ""); }
    const dialog = $("#quick-viewer");
    dialog.showModal();
    place(dialog);
  }
  // Inside the RFQ site the frame is as tall as its content: open the viewer where the user is looking.
  function place(dialog) {
    dialog.style.margin = ""; dialog.style.height = "";
    try {
      const frame = window.frameElement;
      if (!frame) return;
      const box = frame.getBoundingClientRect(), view = window.parent.innerHeight;
      const height = Math.max(320, Math.min(900, view - 40));
      dialog.style.height = `${height}px`;
      dialog.style.margin = `${Math.max(0, -box.top) + 20}px auto auto auto`;
    } catch (error) { /* not same-origin: keep the default centred position */ }
  }
  function fit() {
    const img = $("#quick-viewer-img"), body = $("#quick-viewer-body");
    img.style.width = `${Math.max(200, body.clientWidth - 20) * zoom}px`;
    img.style.height = "auto";
  }

  async function act(fn) {
    if (busy) return;
    lock(true);
    try { await fn(); } catch (error) { notice(error.message, "error"); } finally { lock(false); }
  }

  document.addEventListener("click", (event) => {
    if (!event.target.closest("#quick, #quick-viewer")) return;
    const t = event.target.closest("[data-view],[data-zoom],[data-accept],[data-unaccept],[data-exclude],[data-include],[data-goto]");
    if (!t) return;
    const d = t.dataset;
    if (d.view) openViewer(d.view, d.name, d.source, d.light);
    else if (d.zoom) { const k = Number(d.zoom); zoom = k === 0 ? 1 : Math.max(0.25, Math.min(12, zoom * (k > 0 ? 1.5 : 1 / 1.5))); fit(); }
    else if (d.accept || d.unaccept) act(async () => { check = await api(`api/jobs/${jobId}/check/accept`, json("POST", { ids: (d.accept || d.unaccept).split("|"), accept: Boolean(d.accept) })); renderCheck(); });
    else if (d.exclude) act(() => patchDrawing(d.exclude, { exclude_from_nesting: true }));
    else if (d.include) act(() => patchDrawing(d.include, { exclude_from_nesting: false }));
    else if (d.goto) {
      const row = document.getElementById(`qrow-${d.goto}`);
      if (row) { row.scrollIntoView({ block: "center" }); row.classList.add("flash"); setTimeout(() => row.classList.remove("flash"), 1600); row.querySelector("input")?.focus(); }
    }
  });
  document.addEventListener("change", (event) => {
    const input = event.target.closest("#quick-check-tables input[data-field]");
    if (!input) return;
    const field = input.dataset.field;
    const raw = input.value.trim();
    const value = raw === "" ? null : field === "material" ? raw : field === "quantity" ? Math.round(Number(raw)) : Number(raw);
    if (field !== "material" && raw !== "" && !(value > 0)) { notice("Enter a number above 0.", "error"); return; }
    act(() => patchDrawing(input.dataset.id, { [field]: value }));
  });
  $("#quick-viewer-body").addEventListener("wheel", (event) => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    zoom = Math.max(0.25, Math.min(12, zoom * (event.deltaY < 0 ? 1.2 : 1 / 1.2)));
    fit();
  }, { passive: false });
  $("#quick-viewer-close").addEventListener("click", () => $("#quick-viewer").close());
  $("#quick-form").addEventListener("submit", run);
  $("#quick-generate").addEventListener("click", () => generate(false));
  $("#quick-recheck").addEventListener("click", () => act(() => loadCheck(false)));
  $("#quick-accept-all").addEventListener("click", () => act(async () => {
    const ids = check.issues.filter((i) => i.level === "check" && !i.accepted && i.can_accept).flatMap((i) => i.id.split("|"));
    if (ids.length) { check = await api(`api/jobs/${jobId}/check/accept`, json("POST", { ids, accept: true })); renderCheck(); }
  }));
  $("#quick-show-check").addEventListener("click", () => act(async () => { await loadCheck(false); $("#quick-check").scrollIntoView({ block: "start" }); }));
  $("#quick-again").addEventListener("click", () => generate(false));
  $("#quick-more").addEventListener("click", more);
  const resetFiles = () => {
    $("#quick-file").value = "";
    $("#quick-file-title").textContent = "Choose or drop drawings and part list";
    $("#quick-file-sub").textContent = "PDF, DXF, DWG, XLSX or one ZIP · or pick a job that is already uploaded";
  };
  $("#quick-file").addEventListener("change", (event) => {
    const files = Array.from(event.target.files || []);
    if (!files.length) { resetFiles(); return; }
    const mb = files.reduce((s, f) => s + f.size, 0) / 1048576;
    const kinds = {};
    files.forEach((f) => { const k = (f.name.split(".").pop() || "").toUpperCase(); kinds[k] = (kinds[k] || 0) + 1; });
    $("#quick-file-title").textContent = files.length === 1 ? files[0].name : `${files.length} files selected`;
    $("#quick-file-sub").textContent = `${Object.entries(kinds).map(([k, n]) => `${n} ${k}`).join(", ")} · ${mb.toFixed(1)} MB`;
    step("upload");
  });
  const drop = $("#quick-drop");
  ["dragenter", "dragover"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("dragging"); }));
  ["dragleave", "drop"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove("dragging"); }));
  drop.addEventListener("drop", (e) => {
    if (!e.dataTransfer.files.length) return;
    const transfer = new DataTransfer();
    Array.from(e.dataTransfer.files).forEach((f) => transfer.items.add(f));
    $("#quick-file").files = transfer.files;
    $("#quick-file").dispatchEvent(new Event("change"));
  });
  $("#quick-job").addEventListener("change", (event) => {
    const id = event.target.value;
    if (!id || busy) return;
    resetFiles();
    jobId = id;
    notice(""); $("#quick-result").classList.add("hidden");
    act(async () => {
      try {
        const result = await api(`api/jobs/${id}/quick`);
        if (result.status === "complete") { $("#quick-check").classList.add("hidden"); show(result); return; }
      } catch (error) { /* no nesting yet */ }
      try { await loadCheck(false); } catch (error) { notice(error.message, error.status === 409 ? "warning" : "error"); }
    });
  });
  step("upload");
  loadJobs();
})();
