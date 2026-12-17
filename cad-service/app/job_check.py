"""Check before nesting: apply the uploaded part list, read the title-block Rev No of every drawing, and
list what must be fixed or confirmed before nesting starts.

Files in storage/jobs/<job>/check/: partlist.json, revs.json, accepted.json, dwg.json (see dwg.py)."""
import json
import logging
import zipfile
from collections import defaultdict
from pathlib import Path, PurePosixPath

from app.dwg import read_report as read_dwg_report
from app.dxf_review import accepts_automatic_review
from app.job_metadata import ASSEMBLY_REFERENCE_FLAG, SECTION_STOCK_FLAG, drawing_folder, drawing_identity
from app.models import Drawing, Job
from app.nesting_exclusions import MANUAL_REASON, blocking_flags, drawing_exclusion
from app.partlist import PARTLIST_EXTENSIONS, normalize_rev, parse_partlist, part_key
from app.nesting_details import _clean
from app.recommend import SUGGESTED_SCALE, is_suggested
from app.revision import drawing_revision

logger = logging.getLogger(__name__)
PARTLIST_STATUS = "partlist"
MAX_REV_BYTES = 60 * 1024 * 1024
LIST_NOTE = "Info: {label} {value} from part list {file} row {row}."


def check_dir(storage_dir, job_id):
    return Path(storage_dir) / "jobs" / job_id / "check"


def _read(storage_dir, job_id, name, default):
    try:
        return json.loads((check_dir(storage_dir, job_id) / name).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def _write(storage_dir, job_id, name, data):
    directory = check_dir(storage_dir, job_id)
    directory.mkdir(parents=True, exist_ok=True)
    temp = directory / f"{name}.tmp"
    temp.write_text(json.dumps(data, indent=1, default=str), encoding="utf-8")
    temp.replace(directory / name)


def _member_bytes(archive, drawing, limit):
    if drawing.archive_index is None:
        return None
    info = archive.infolist()[drawing.archive_index]
    if info.file_size > limit:
        return None
    return archive.read(info)


def _drawing_key(drawing):
    return part_key(drawing.part_number) if drawing.part_number else part_key(PurePosixPath(drawing.source_name).name)


def _keys(drawing):
    keys = {part_key(PurePosixPath(drawing.source_name).name)}
    if drawing.part_number:
        keys.add(part_key(drawing.part_number))
    return {key for key in keys if key}


def has_cutting_dxf(drawings):
    """Function(pdf drawing) -> True when a DXF of the same part supplies the cut profile: same folder, or the
    only DXF with that part number in the job (PDF/ and DXF/ folders), whatever the revision in the file name."""
    same_folder, anywhere = set(), defaultdict(int)
    for item in drawings:
        if item.extension == "dxf" and item.geometry and item.status in ("processed", "review"):
            stem = drawing_identity(item.source_name)[0]
            same_folder.add((drawing_folder(item.source_name), stem))
            anywhere[stem] += 1
    def check(pdf):
        stem = drawing_identity(pdf.source_name)[0]
        return (drawing_folder(pdf.source_name), stem) in same_folder or anywhere.get(stem) == 1
    return check


def apply_partlist(job_id, session_factory, storage_dir):
    """Read XLSX / CSV part lists in the job ZIP and use their thickness, qty per set and material.
    The part list wins over values read from the drawing; differences are kept as conflicts to confirm."""
    with session_factory() as db:
        job = db.get(Job, job_id)
        if not job or not job.archive_path or not Path(job.archive_path).is_file():
            return None
        archive_path = job.archive_path
        list_drawings = [d for d in db.query(Drawing).filter(Drawing.job_id == job_id)
                         if PurePosixPath(d.source_name).suffix.lower() in PARTLIST_EXTENSIONS]
        if not list_drawings:
            return None
        files = []
        with zipfile.ZipFile(archive_path) as archive:
            for item in list_drawings:
                data = _member_bytes(archive, item, 30 * 1024 * 1024)
                parsed = parse_partlist(item.source_name, data) if data is not None else {
                    "file": item.source_name, "sheet": None, "rows": [], "error": "The part list is too large."}
                parsed["drawing_id"] = item.id
                files.append(parsed)
                item.status = PARTLIST_STATUS
                item.extraction_error = parsed["error"]
                item.review_flags = [f"Info: Part list, {len(parsed['rows'])} part rows read"
                                     + (f" from sheet {parsed['sheet']}." if parsed["sheet"] else ".")]
        db.commit()
    rows = [{**row, "file": f["file"]} for f in files for row in f["rows"]]
    by_key = defaultdict(list)
    for row in rows:
        key = part_key(row["part"])
        if key:
            by_key[key].append(row)
    matches, conflicts = defaultdict(list), []
    with session_factory() as db:
        for drawing in db.query(Drawing).filter(Drawing.job_id == job_id, Drawing.status != PARTLIST_STATUS):
            if PurePosixPath(drawing.source_name).suffix.lower() in PARTLIST_EXTENSIONS:
                continue
            found = next((by_key[key] for key in _keys(drawing) if key in by_key), None)
            if not found:
                continue
            row = found[0]
            matches[part_key(row["part"])].append(drawing.id)
            if drawing.review_confirmed:
                continue
            flags = list(drawing.review_flags or [])
            changes = (("thickness_mm", "thk", "Thickness", lambda v: f"{v:g} mm"),
                       ("quantity", "qty", "Qty/set", lambda v: f"{v}"),
                       ("material", "material", "Material", lambda v: f"{v}"))
            for field, column, label, show in changes:
                value = row.get(column)
                if value in (None, ""):
                    continue
                current = getattr(drawing, field)
                suggested = is_suggested(drawing, field)
                same = current is not None and (abs(float(current) - float(value)) < 1e-6 if field != "material"
                                                 else str(current).strip().casefold() == str(value).strip().casefold())
                if current not in (None, "") and not suggested and not same:
                    conflicts.append({"drawing_id": drawing.id, "name": drawing.source_name, "field": field,
                                      "label": label, "drawing_value": current, "list_value": value,
                                      "file": row["file"], "row": row["row"]})
                prefix = {"thickness_mm": "Info: Thickness ", "quantity": "Info: Quantity ", "material": "Info: Material "}[field]
                flags = [f for f in flags if not (f.startswith(prefix) and "suggested" in f)]
                setattr(drawing, field, value)
                flags.append(LIST_NOTE.format(label=label, value=show(value), file=PurePosixPath(row["file"]).name, row=row["row"]))
            if not drawing.component_name and row.get("description"):
                drawing.component_name = row["description"][:255]
            drawing.review_flags = flags
        db.commit()
    old = _read(storage_dir, job_id, "partlist.json", {}) or {}
    seen = {(c["drawing_id"], c["field"]) for c in conflicts}
    conflicts += [c for c in old.get("conflicts", []) if (c["drawing_id"], c["field"]) not in seen]
    data = {"files": [{k: f[k] for k in ("file", "sheet", "error", "drawing_id")} | {"rows": f["rows"]} for f in files],
            "matches": dict(matches), "conflicts": conflicts}
    _write(storage_dir, job_id, "partlist.json", data)
    return data


def read_revisions(job_id, session_factory, storage_dir):
    """Title-block Rev No of every PDF / DXF drawing (None when not shown)."""
    with session_factory() as db:
        job = db.get(Job, job_id)
        if not job or not job.archive_path or not Path(job.archive_path).is_file():
            return {}
        drawings = [(d.id, d.extension, d.archive_index, d.source_name)
                    for d in db.query(Drawing).filter(Drawing.job_id == job_id, Drawing.extension.in_(("pdf", "dxf")),
                                                      Drawing.status.notin_(("unsupported", PARTLIST_STATUS)))]
        archive_path = job.archive_path
    revs = {}
    with zipfile.ZipFile(archive_path) as archive:
        members = archive.infolist()
        for drawing_id, extension, index, name in drawings:
            title = None
            if index is not None and index < len(members) and members[index].file_size <= MAX_REV_BYTES:
                try:
                    title = drawing_revision(extension, archive.read(members[index]))
                except (OSError, zipfile.BadZipFile, RuntimeError):
                    title = None
            revs[drawing_id] = {"title": title, "file": normalize_rev(drawing_identity(name)[1])}
    _write(storage_dir, job_id, "revs.json", revs)
    return revs


def prepare(job_id, session_factory, storage_dir):
    """After processing: part list first (its values win), then revisions."""
    for step in (apply_partlist, read_revisions):
        try:
            step(job_id, session_factory, storage_dir)
        except Exception:  # noqa: BLE001 - the check list reports what is missing; never stop the job
            logger.exception("Check step %s failed for job %s", step.__name__, job_id)


def _source(drawing, field, listed=()):
    """Where a value came from. listed: fields the part list gives for this drawing (its note is gone once typed)."""
    flags = drawing.review_flags or []
    prefix = {"thickness_mm": "Info: Thickness ", "quantity": "Info: Qty/set ", "material": "Info: Material "}[field]
    if any(f.startswith(prefix) and "from part list" in f for f in flags):
        return "part list"
    if getattr(drawing, field) in (None, ""):
        return "missing"
    if field in listed:
        return "typed"
    if getattr(drawing, field) in (None, ""):
        return "missing"
    if is_suggested(drawing, field):
        note = next(f for f in flags if f.startswith({"thickness_mm": "Info: Thickness ", "quantity": "Info: Quantity ",
                                                      "material": "Info: Material "}[field]) and "suggested" in f)
        return "file name" if "from the file name" in note else "guess"
    return "manual" if drawing.review_confirmed else "drawing"


def build_check(db, job_id, storage_dir):
    job = db.get(Job, job_id)
    drawings = db.query(Drawing).filter(Drawing.job_id == job_id).order_by(Drawing.source_name).all()
    partlist = _read(storage_dir, job_id, "partlist.json", None)
    revs = _read(storage_dir, job_id, "revs.json", None)
    if revs is None and job and job.status not in ("queued", "processing"):
        from app.db import SessionLocal
        revs = read_revisions(job_id, SessionLocal, storage_dir)
    revs = revs or {}
    accepted = set(_read(storage_dir, job_id, "accepted.json", []))
    dwg = read_dwg_report(storage_dir, job_id)
    dwg_failed = {item["name"].casefold(): item["reason"] for item in dwg.get("failed", [])}
    issues = []
    listed_fields = defaultdict(set)
    if partlist:
        rows_by_key = {part_key(r["part"]): r for f in partlist.get("files", []) for r in f.get("rows", [])}
        for key, ids in partlist.get("matches", {}).items():
            row = rows_by_key.get(key, {})
            fields = {f for f, c in (("thickness_mm", "thk"), ("quantity", "qty"), ("material", "material")) if row.get(c) not in (None, "")}
            for drawing_id in ids:
                listed_fields[drawing_id] |= fields

    def issue(key, level, text, drawing=None, part=None, fix=None, accept=True):
        issues.append({"id": key, "level": level, "text": text, "drawing_id": drawing.id if drawing else None,
                       "name": drawing.source_name if drawing else None, "part": part, "fix": fix or [],
                       "can_accept": accept, "accepted": key in accepted})

    usable = [d for d in drawings if d.status not in ("unsupported", PARTLIST_STATUS)]
    paired = has_cutting_dxf(usable)
    parts, references = [], []
    by_part = defaultdict(list)
    for d in drawings:
        if d.status == PARTLIST_STATUS:
            continue
        name = d.source_name
        if d.status == "unsupported":
            reason = dwg_failed.get(name.casefold())
            if reason:
                issue(f"dwg:{d.id}", "error", f"DWG not converted: {reason}", d, accept=True)
            else:
                references.append({"drawing_id": d.id, "name": name, "reason": d.extraction_error or "Not a drawing file."})
            continue
        part = d.part_number or _clean(drawing_identity(name)[0])
        rev = revs.get(d.id, {})
        if d.extension == "pdf" and ((ASSEMBLY_REFERENCE_FLAG in (d.review_flags or []))
                                     or paired(d)):
            references.append({"drawing_id": d.id, "name": name, "part": part, "rev": rev.get("title"),
                               "reason": "Assembly / reference drawing" if ASSEMBLY_REFERENCE_FLAG in (d.review_flags or [])
                               else "PDF of a part whose DXF is used for cutting"})
            by_part[part_key(part)].append(("ref", d, rev))
            continue
        exclusion = drawing_exclusion(name, d.component_name, d.review_flags) or (
            SECTION_STOCK_FLAG if SECTION_STOCK_FLAG in (d.review_flags or []) else None)
        if exclusion:
            references.append({"drawing_id": d.id, "name": name, "part": part, "reason": exclusion,
                               "excluded": True, "manual": MANUAL_REASON in (d.review_flags or [])})
            continue
        by_part[part_key(part)].append(("part", d, rev))
        row = {"drawing_id": d.id, "name": name, "part": part, "description": d.component_name, "kind": d.extension,
               "thickness_mm": d.thickness_mm, "quantity": d.quantity, "material": d.material,
               "length_mm": d.length_mm, "width_mm": d.width_mm, "has_geometry": bool(d.geometry),
               "sources": {f: _source(d, f, listed_fields.get(d.id, ())) for f in ("thickness_mm", "quantity", "material")},
               "rev_title": rev.get("title"), "rev_file": rev.get("file"), "rev_list": None, "status": d.status}
        parts.append(row)
        if d.status == "failed" or not d.geometry:
            issue(f"geometry:{d.id}", "error", d.extraction_error and f"Drawing could not be read: {d.extraction_error[:200]}"
                  or "No closed cutting outline was found in this drawing.", d, part,
                  fix=["exclude"], accept=False)
            continue
        if d.thickness_mm in (None, 0):
            issue(f"thk:{d.id}", "error", "Thickness is missing.", d, part, fix=["thickness_mm"], accept=False)
        elif row["sources"]["thickness_mm"] == "file name":
            issue(f"thk:{d.id}", "check", f"Thickness {d.thickness_mm:g} mm taken from the file name.", d, part, fix=["thickness_mm"])
        if not d.quantity:
            issue(f"qty:{d.id}", "error", "Qty per set is missing.", d, part, fix=["quantity"], accept=False)
        elif row["sources"]["quantity"] == "guess":
            issue(f"qty:{d.id}", "error", "Qty per set is not stated on the drawing or in a part list (1 assumed).",
                  d, part, fix=["quantity"])
        elif row["sources"]["quantity"] == "file name":
            issue(f"qty:{d.id}", "check", f"Qty per set {d.quantity} taken from the file name.", d, part, fix=["quantity"])
        if not d.material:
            issue(f"mat:{d.id}", "error", "Material is missing.", d, part, fix=["material"], accept=False)
        elif row["sources"]["material"] in ("guess", "file name"):
            issue(f"mat:{d.id}", "check", f"Material {d.material} was suggested; confirm the grade.", d, part, fix=["material"])
        if any(f.startswith(SUGGESTED_SCALE) for f in (d.review_flags or [])) and not d.review_confirmed:
            issue(f"scale:{d.id}", "error", "Drawing units are not stated; the size "
                  f"{(d.length_mm or 0):.0f} × {(d.width_mm or 0):.0f} mm is assumed. Confirm the size.", d, part)
        elif not (d.review_confirmed or accepts_automatic_review(d)):
            other = [f for f in blocking_flags(d.review_flags) if not f.startswith(SUGGESTED_SCALE)]
            if other:
                issue(f"flag:{d.id}", "check", "; ".join(other)[:300], d, part)

    # revisions: title block vs part list vs file name, and two revisions of one part
    list_rows = {}
    if partlist:
        for f in partlist.get("files", []):
            for row in f.get("rows", []):
                list_rows.setdefault(part_key(row["part"]), row)
    for row in parts:
        key = part_key(row["part"])
        entries = by_part.get(key, [])
        title_revs = {e[2].get("title") for e in entries if e[2].get("title")}
        listed = list_rows.get(key, {}).get("rev") if list_rows else None
        row["rev_list"] = listed
        row["rev_title"] = row["rev_title"] or (sorted(title_revs)[-1] if len(title_revs) == 1 else row["rev_title"])
        row["rev"] = row["rev_title"] or listed or row["rev_file"]
        drawing = next(d for d in drawings if d.id == row["drawing_id"])
        if len(title_revs) > 1:
            issue(f"rev2:{row['drawing_id']}", "error", "The drawings of this part show different Rev No in the title block: "
                  + ", ".join(sorted(title_revs)) + ".", drawing, row["part"], fix=["exclude"])
        elif title_revs and listed and listed not in title_revs:
            issue(f"revlist:{row['drawing_id']}", "error", f"Rev mismatch: title block Rev {', '.join(title_revs)}, "
                  f"part list Rev {listed}. Use the correct revision drawing.", drawing, row["part"], fix=["exclude"])
        elif title_revs and row["rev_file"] and row["rev_file"] not in title_revs:
            issue(f"revfile:{row['drawing_id']}", "error", f"Rev mismatch: title block Rev {', '.join(title_revs)}, "
                  f"file name Rev {row['rev_file']}.", drawing, row["part"], fix=["exclude"])
        elif not title_revs:
            issue(f"revnone:{row['drawing_id']}", "check", "Rev No not found in the title block"
                  + (f"; Rev {listed or row['rev_file']} from the {'part list' if listed else 'file name'} is used."
                     if (listed or row["rev_file"]) else "."), drawing, row["part"])
    # one part number cut from two different drawings (e.g. Rev 0 and Rev 1 both in the ZIP)
    cut = defaultdict(list)
    for row in parts:
        cut[part_key(row["part"])].append(row)
    for key, rows in cut.items():
        if len(rows) > 1 and key:
            names = ", ".join(PurePosixPath(r["name"]).name for r in rows)
            for r in rows:
                drawing = next(d for d in drawings if d.id == r["drawing_id"])
                issue(f"dup:{r['drawing_id']}", "error", f"Part {r['part']} is in the ZIP more than once ({names}). "
                      "Exclude the old one, or accept to cut both.", drawing, r["part"], fix=["exclude"])
    # part list rows without a drawing, drawings missing from the part list
    if partlist:
        for f in partlist.get("files", []):
            if f.get("error"):
                issues.append({"id": f"list:{f['file']}", "level": "error", "text": f"Part list {f['file']}: {f['error']}",
                               "drawing_id": None, "name": f["file"], "part": None, "fix": [], "can_accept": True,
                               "accepted": f"list:{f['file']}" in accepted})
        drawn = {part_key(r["part"]) for r in parts} | {part_key(r.get("part") or "") for r in references}
        matched = set(partlist.get("matches", {}))
        for key, row in list_rows.items():
            if key in drawn or key in matched:
                continue
            not_plate = row.get("thk") is None and row.get("description") and "NOT NEST" in row["description"].upper()
            ident = f"nodrg:{key}"
            issues.append({"id": ident, "level": "check" if not_plate else "error",
                           "text": f"Part list row {row['row']}: {row['part']} (Rev {row.get('rev') or '-'}, "
                                   f"{row.get('thk') or '-'} mm, qty {row.get('qty') or '-'}) has no drawing in the ZIP."
                                   + (" Marked as not nested." if not_plate else ""),
                           "drawing_id": None, "name": row.get("file"), "part": row["part"], "fix": [],
                           "can_accept": True, "accepted": ident in accepted})
        for row in parts:
            if part_key(row["part"]) not in list_rows:
                drawing = next(d for d in drawings if d.id == row["drawing_id"])
                issue(f"notlisted:{row['drawing_id']}", "check", "This drawing is not in the part list; it will be nested "
                      "with the values shown.", drawing, row["part"], fix=["exclude"])
        for conflict in partlist.get("conflicts", []):
            drawing = next((d for d in drawings if d.id == conflict["drawing_id"]), None)
            if drawing is None or any(i["drawing_id"] == drawing.id and i["id"].startswith("geometry:") for i in issues):
                continue
            issue(f"conflict:{conflict['field']}:{conflict['drawing_id']}", "error",
                  f"{conflict['label']}: the drawing says {conflict['drawing_value']}, part list row {conflict['row']} says "
                  f"{conflict['list_value']}. The part list value is used.", drawing, None, fix=[conflict["field"]])

    groups = defaultdict(lambda: {"parts": 0, "qty_per_set": 0, "drawings": []})
    for row in parts:
        if row["thickness_mm"] and row["has_geometry"]:
            key = (row["thickness_mm"], (row["material"] or "").strip())
            group = groups[key]
            group["parts"] += 1
            group["qty_per_set"] += row["quantity"] or 0
            group["drawings"].append(row["drawing_id"])
    thickness = [{"thickness_mm": k[0], "material": k[1] or None, **v}
                 for k, v in sorted(groups.items(), key=lambda item: (-item[0][0], item[0][1]))]
    # one "please check" line per drawing (thickness / qty from the file name, material suggested, no Rev ...)
    merged, by_drawing = [], defaultdict(list)
    for item in issues:
        (by_drawing[item["drawing_id"]] if item["level"] == "check" and item["drawing_id"] else merged).append(item)
    for items in by_drawing.values():
        if len(items) == 1:
            merged.append(items[0])
            continue
        merged.append({**items[0], "id": "|".join(i["id"] for i in items), "text": " ".join(i["text"] for i in items),
                       "fix": sorted({f for i in items for f in i["fix"]}), "can_accept": all(i["can_accept"] for i in items),
                       "accepted": all(i["accepted"] for i in items)})
    issues = merged
    order = {"error": 0, "check": 1}
    issues.sort(key=lambda i: (i["accepted"], order[i["level"]], i["name"] or "", i["id"]))
    blocking = [i for i in issues if i["level"] == "error" and not i["accepted"]]
    return {
        "job_id": job_id, "job_status": job.status if job else None,
        "ready": not blocking, "blocking": len(blocking),
        "checks": sum(1 for i in issues if i["level"] == "check" and not i["accepted"]),
        "parts": parts, "thickness": thickness, "references": references, "issues": issues,
        "partlist": [{k: f.get(k) for k in ("file", "sheet", "error")} | {"rows": len(f.get("rows", []))}
                     for f in (partlist or {}).get("files", [])],
        "dwg": dwg,
    }


def accept(storage_dir, job_id, ids, value=True):
    accepted = set(_read(storage_dir, job_id, "accepted.json", []))
    accepted = accepted | set(ids) if value else accepted - set(ids)
    _write(storage_dir, job_id, "accepted.json", sorted(accepted))
    return sorted(accepted)


def revisions_by_drawing(storage_dir, job_id, drawings=()):
    """{drawing_id: Rev No} as the check list shows it: the title block of any drawing of the part
    (DXF or its PDF), else the part list, else the file name."""
    revs = _read(storage_dir, job_id, "revs.json", {}) or {}
    partlist = _read(storage_dir, job_id, "partlist.json", None) or {}
    listed = {part_key(r["part"]): r.get("rev") for f in partlist.get("files", []) for r in f.get("rows", [])}
    titles = defaultdict(set)
    keys = {}
    for d in drawings:
        keys[d.id] = part_key(d.part_number or drawing_identity(d.source_name)[0])
        if (revs.get(d.id) or {}).get("title"):
            titles[keys[d.id]].add(revs[d.id]["title"])
    out = {}
    for d in drawings:
        key = keys[d.id]
        title = (revs.get(d.id) or {}).get("title") or (sorted(titles[key])[-1] if len(titles[key]) == 1 else None)
        out[d.id] = title or listed.get(key) or (revs.get(d.id) or {}).get("file")
    return out


def bom_context(db, job_id, storage_dir):
    """For the BOM export: the assembly drawings of the job, and part-list rows that have no drawing."""
    drawings = db.query(Drawing).filter(Drawing.job_id == job_id).all()
    revs = revisions_by_drawing(storage_dir, job_id, drawings)
    assemblies = [{"part": d.part_number or _clean(drawing_identity(d.source_name)[0]), "description": d.component_name,
                   "rev": revs.get(d.id), "drawing_id": d.id}
                  for d in drawings if d.extension == "pdf" and ASSEMBLY_REFERENCE_FLAG in (d.review_flags or [])]
    drawn = {part_key(d.part_number or drawing_identity(d.source_name)[0]) for d in drawings if d.status != PARTLIST_STATUS}
    partlist = _read(storage_dir, job_id, "partlist.json", None) or {}
    matched = set(partlist.get("matches", {}))
    extra, seen = [], set()
    for f in partlist.get("files", []):
        for row in f.get("rows", []):
            key = part_key(row["part"])
            if key and key not in drawn and key not in matched and key not in seen:
                seen.add(key)
                extra.append(row)
    return assemblies, extra
