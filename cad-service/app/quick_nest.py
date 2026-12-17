"""Quick nest: one click from an uploaded ZIP to the plate-requirement package.

For every material and thickness in the job (drawing values as read or suggested; review is skipped on purpose,
the workbook lists every suggested value) it nests:
  1 set   on each plate width (default 2000 and 2500) with a long plate, reporting the length used;
  full    as many sets as fit on each full plate (default 2000 x 6300 and 2500 x 6300);
  job     the job quantities on one stock size (several sheets if needed).
Runs in a background thread; progress and results are stored in <storage>/jobs/<job>/quick/result.json,
the workbook and layout DXFs next to it.
"""
import json
import logging
import threading
from datetime import datetime, timezone
from math import floor
from pathlib import Path
from time import monotonic

from app.quick_engine import NestingError, nest_parts, usage_summary, validate_layout

logger = logging.getLogger(__name__)
_running = {}
_lock = threading.Lock()

DEFAULT_OPTIONS = {
    "one_set_widths": [2000, 2500],
    "one_set_length": 6300,
    "full_plates": [[2000, 6300], [2500, 6300]],
    "job_stock": [2500, 6300],
    "spacing_mm": 10, "sheet_margin_mm": 10, "kerf_mm": 0,
    "free_rotation": True, "rotation_step": 15,
    "search_seconds": 15,          # each 1-set / job run
    "full_plate_seconds": 10,      # each try while looking for the most sets on a full plate
    "max_sets": 200,
}


def quick_dir(storage_dir, job_id):
    return Path(storage_dir) / "jobs" / job_id / "quick"


def read_result(storage_dir, job_id):
    path = quick_dir(storage_dir, job_id) / "result.json"
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _write(directory, result):
    directory.mkdir(parents=True, exist_ok=True)
    tmp = directory / "result.json.tmp"
    tmp.write_text(json.dumps(result), encoding="utf-8")
    tmp.replace(directory / "result.json")


def is_running(job_id):
    with _lock:
        thread = _running.get(job_id)
        return bool(thread and thread.is_alive())


def _now():
    return datetime.now(timezone.utc).isoformat()


def thickness_label(value):
    return f"{float(value):g}".replace(".", "_")


def option_file(group, option, sheet_number=None, sheets=1):
    t = thickness_label(group["thickness_mm"])
    material = group.get("file_tag") or ""
    if option["kind"] == "one_set":
        name = f"NEST_{t}MM{material}_1SET_W{option['width']:g}"
    elif option["kind"] == "full_plate":
        name = f"NEST_{t}MM{material}_FULLPLATE_{option['width']:g}x{option['length']:g}_{option['sets']}SETS"
    else:
        name = f"NEST_{t}MM{material}_JOBQTY_{option['width']:g}x{option['length']:g}"
    if sheets > 1 and sheet_number:
        name += f"_S{sheet_number:02d}"
    return name + ".dxf"


def _config(options, group, width, length, seconds):
    return {
        "sheet_length_mm": float(length), "sheet_width_mm": float(width),
        "spacing_mm": float(options["spacing_mm"]), "kerf_mm": float(options["kerf_mm"]),
        "sheet_margin_mm": float(options["sheet_margin_mm"]),
        "material": group["material"], "thickness_mm": float(group["thickness_mm"]),
        "rotations": [0, 90, 180, 270], "free_rotation": bool(options["free_rotation"]),
        "rotation_step": float(options["rotation_step"]), "search_seconds": float(seconds),
        "_deadline": monotonic() + float(seconds) + 60,
    }


def _records(records, sets):
    return [{**record, "quantity": int(record["quantity"]) * sets, "review_confirmed": True} for record in records]


def _nest(options, group, width, length, seconds, sets=1):
    layouts, excluded, summary = nest_parts(_records(group["records"], sets), _config(options, group, width, length, seconds))
    if layouts:
        validate_layout(layouts, options["spacing_mm"], options["kerf_mm"], options["sheet_margin_mm"])
        summary = usage_summary(summary, layouts)        # plate length used, used-length yield, off-cut per plate
    return layouts, excluded, summary


def _option(kind, width, length, sets, layouts, summary, group):
    placed = sum(layout["placed_count"] for layout in layouts)
    used = (len(layouts) - 1) * float(length) + float(layouts[-1].get("used_length_mm") or length) if layouts else 0
    area = sum(part["area_mm2"] for layout in layouts for part in layout["parts"])
    option = {
        "kind": kind, "width": float(width), "length": float(length), "sets": sets,
        "sheets": len(layouts), "placed": placed, "expected": group["set_parts"] * sets,
        "used_length_mm": round(used, 1), "part_area_mm2": round(area, 2),
        "yield_used_percent": round(area / (float(width) * used) * 100, 2) if used else 0,
        "yield_full_percent": round(area / (float(width) * float(length) * max(1, len(layouts))) * 100, 2),
        "offcut_length_mm": round(float(length) - float(layouts[-1].get("used_length_mm") or length), 1) if layouts else 0,
        "layouts": layouts,
    }
    option["files"] = [option_file(group, option, layout["sheet_number"], len(layouts)) for layout in layouts]
    return option


def _groups(records):
    groups = {}
    for record in records:
        if not record.get("geometry") or record.get("status") in ("failed", "unsupported"):
            continue
        if not record.get("material") or record.get("thickness_mm") is None or not record.get("quantity") \
                or not record.get("scale_mm_per_unit"):
            continue
        key = (record["material"].strip().casefold(), round(float(record["thickness_mm"]), 3))
        group = groups.setdefault(key, {"material": record["material"].strip(), "thickness_mm": float(record["thickness_mm"]),
                                        "records": []})
        group["records"].append(record)
    out = sorted(groups.values(), key=lambda g: (-g["thickness_mm"], g["material"]))
    thickness_count = {}
    for group in out:
        thickness_count[group["thickness_mm"]] = thickness_count.get(group["thickness_mm"], 0) + 1
    for group in out:
        group["set_parts"] = sum(int(r["quantity"]) for r in group["records"])
        if thickness_count[group["thickness_mm"]] > 1:     # two materials in one thickness: keep file names apart
            group["file_tag"] = "_" + "".join(ch for ch in group["material"].upper() if ch.isalnum())[:12]
    return out


def run_quick(job_id, records, left_out, notes, options, storage_dir, on_done=None):
    """records: nesting records (see main._nesting_records); left_out: drawings not nested, with reasons;
    notes: {drawing_id: [suggestion notes]}. Writes result.json as it goes."""
    options = {**DEFAULT_OPTIONS, **{k: v for k, v in (options or {}).items() if v is not None}}
    directory = quick_dir(storage_dir, job_id)
    groups = _groups(records)
    missing = [{"drawing_id": r["id"], "name": r.get("source_name"), "reason": "Material, thickness, quantity or scale is missing."}
               for r in records if r.get("geometry") and r["id"] not in {x["id"] for g in groups for x in g["records"]}]
    steps = len(groups) * (len(options["one_set_widths"]) + len(options["full_plates"]) * 4 + (1 if options["job_stock"] else 0))
    result = {"status": "running", "started": _now(), "finished": None, "options": options,
              "progress": {"done": 0, "total": max(1, steps), "step": "starting"},
              "groups": [], "left_out": list(left_out) + missing, "notes": notes, "error": None}
    _write(directory, result)

    def tick(step, n=1):
        result["progress"]["done"] = min(result["progress"]["total"], result["progress"]["done"] + n)
        result["progress"]["step"] = step
        _write(directory, result)

    try:
        for group in groups:
            label = f'{group["thickness_mm"]:g} mm {group["material"]}'
            set_area = sum(_area(r) * int(r["quantity"]) for r in group["records"])
            entry = {"material": group["material"], "thickness_mm": group["thickness_mm"], "file_tag": group.get("file_tag", ""),
                     "set_parts": group["set_parts"], "set_area_mm2": round(set_area, 2),
                     "drawings": [r["id"] for r in group["records"]], "options": [], "excluded": []}
            result["groups"].append(entry)
            # 1 set on each width, long plate: report the length used
            for width in options["one_set_widths"]:
                tick(f"{label}: 1 set on width {width:g}", 0)
                try:
                    layouts, excluded, summary = _nest(options, group, width, options["one_set_length"], options["search_seconds"])
                    if layouts:
                        entry["options"].append(_option("one_set", width, options["one_set_length"], 1, layouts, summary, group))
                    entry["excluded"].extend(e for e in excluded if e not in entry["excluded"])
                except NestingError as exc:
                    entry["excluded"].append({"name": f"1 set W{width:g}", "reason": str(exc)})
                tick(f"{label}: 1 set on width {width:g}")
            # most sets on a full plate
            for width, length in options["full_plates"]:
                tick(f"{label}: sets on {width:g} x {length:g}", 0)
                best, tries = None, 0
                upper = max(1, min(int(options["max_sets"]), floor(width * length / set_area))) if set_area else 1
                low, high = 0, upper + 1          # low always fits (0 sets), high never fits
                guess = max(1, int(upper * 0.8))
                while high - low > 1 and tries < 7:
                    n = guess if tries == 0 else (low + high) // 2
                    tries += 1
                    try:
                        layouts, _, summary = _nest(options, group, width, length, options["full_plate_seconds"], n)
                    except NestingError:
                        layouts = []
                    fits = len(layouts) == 1 and layouts[0]["placed_count"] == group["set_parts"] * n
                    if fits:
                        low = n
                        best = (n, layouts, summary)
                    else:
                        high = n
                    tick(f"{label}: {n} set(s) on {width:g} x {length:g} {'fit' if fits else 'do not fit'}", 1 if tries <= 4 else 0)
                if tries < 4:
                    tick(f"{label}: sets on {width:g} x {length:g}", 4 - tries)
                if best:
                    entry["options"].append(_option("full_plate", width, length, best[0], best[1], best[2], group))
                else:
                    entry["excluded"].append({"name": f"Full plate {width:g} x {length:g}", "reason": "Not even one set fits on this plate."})
            # the job quantity on one stock size
            if options["job_stock"]:
                width, length = options["job_stock"]
                tick(f"{label}: job quantity on {width:g} x {length:g}", 0)
                try:
                    layouts, excluded, summary = _nest(options, group, width, length, options["search_seconds"])
                    if layouts:
                        entry["options"].append(_option("job_qty", width, length, 1, layouts, summary, group))
                except NestingError as exc:
                    entry["excluded"].append({"name": f"Job quantity {width:g} x {length:g}", "reason": str(exc)})
                tick(f"{label}: job quantity on {width:g} x {length:g}")
        result["status"] = "complete"
    except Exception as exc:  # noqa: BLE001 - report every failure on the screen
        logger.exception("Quick nest failed for job %s", job_id)
        result["status"], result["error"] = "failed", str(exc)[:500]
    result["finished"] = _now()
    result["progress"]["done"] = result["progress"]["total"]
    result["progress"]["step"] = "done"
    _write(directory, result)
    if on_done:
        try:
            on_done(result)
        except Exception:  # noqa: BLE001
            logger.exception("Could not write the quick nest files for job %s", job_id)
            result["status"], result["error"] = "failed", "The nest finished, but the Excel / DXF files could not be written."
            _write(directory, result)
    return result


def _area(record):
    from shapely.geometry import Polygon
    scale = float(record.get("scale_mm_per_unit") or 1)
    total = 0.0
    for item in record.get("geometry") or []:
        try:
            total += Polygon(item["outer"], item.get("holes", [])).area * scale * scale
        except (ValueError, TypeError):
            pass
    return total


def start(job_id, records, left_out, notes, options, storage_dir, on_done=None):
    with _lock:
        thread = _running.get(job_id)
        if thread and thread.is_alive():
            return False
        thread = threading.Thread(target=run_quick, name=f"quick-{job_id[:8]}", daemon=True,
                                  args=(job_id, records, left_out, notes, options, storage_dir, on_done))
        _running[job_id] = thread
        thread.start()
    return True
