"""BOM structure from a finished nesting, in the RFQ workflow's BOM template format, so that
"RFQ · Main & sub drawings → BOM from Excel" can load it as it is.

Sheet "BOM" (same columns as the RFQ "Download BOM template"):
    Level | Parent Part No | Item | Part No | Description | Qty | Material | THK | Length | Width |
    Weight (kg/pc) | Type (RM/BOP) | Rate | Remarks
  - one PLATE line per nested part (qty per set, net weight from the cut shape, blank size L x W);
  - the assembly drawing, when the upload has exactly one, as the level-1 ASSY line with the parts under it;
  - part-list rows without a drawing (bars, bought-out items) so the structure is complete;
  - Rate is left empty: the RFQ screen suggests it from the RM master.
Sheet "Plate requirement": every plate option per thickness with yield and plate kg per set; the recommended
option (best full-plate yield) is marked. Its headings are chosen so the RFQ import does not read it as a BOM."""
from io import BytesIO
from pathlib import PurePosixPath

import xlsxwriter

from app.nesting_details import OPTION_NAMES, _clean, _part_facts, default_density

BOM_HEADERS = ["Level", "Parent Part No", "Item", "Part No", "Description", "Qty", "Material", "THK", "Length",
               "Width", "Weight (kg/pc)", "Type (RM/BOP)", "Rate", "Remarks"]
WIDTHS = [7, 18, 6, 24, 30, 6, 18, 7, 9, 9, 13, 13, 9, 60]


def recommended_option(group):
    """The plate option to buy for a thickness: best full-plate yield among full plates, else the best 1-set nest."""
    options = group.get("options") or []
    full = [o for o in options if o["kind"] == "full_plate" and o.get("placed") == o.get("expected")]
    pool = full or [o for o in options if o["kind"] == "one_set"] or options
    return max(pool, key=lambda o: (o.get("yield_full_percent") or 0) if full else (o.get("yield_used_percent") or 0)) if pool else None


def _option_label(option):
    label = OPTION_NAMES.get(option["kind"], option["kind"])
    if option["kind"] == "full_plate":
        label += f" {option['sets']} sets"
    return f"{label} {option['width']:g}x{option['length']:g}"


def _plate_kg_per_set(option, thickness, density):
    sheets = max(1, len(option.get("layouts") or []) or option.get("sheets") or 1)
    if option["kind"] in ("one_set", "job_qty"):     # cut from stock: full sheets, then the length used of the last
        last = (option["layouts"][-1].get("used_length_mm") if option.get("layouts") else None) or option.get("used_length_mm") or option["length"]
        plate = option["width"] * (option["length"] * (sheets - 1) + min(float(last), option["length"]))
    else:
        plate = option["width"] * option["length"] * sheets
    sets = option.get("sets") or 1
    return plate * thickness * density / 1e6 / sets


def build_bom(result, drawings, assemblies=(), extra_rows=(), job_name=""):
    """Rows for the BOM sheet. drawings: {drawing_id: info} as the quick-nest status gives it;
    assemblies: [{"part", "description"}]; extra_rows: part-list rows without a drawing."""
    lines, seen = [], set()
    parent = None
    if len(assemblies) == 1:
        parent = assemblies[0]
        lines.append({"level": 1, "parent": "", "part": parent["part"], "desc": parent.get("description") or "ASSEMBLY",
                      "qty": 1, "material": "", "thk": None, "length": None, "width": None, "weight": None,
                      "type": "ASSY", "remarks": "Assembly drawing" + (f" Rev {parent['rev']}" if parent.get("rev") else "")})
    level = 2 if parent else 1
    for group in result.get("groups", []):
        thickness = float(group["thickness_mm"])
        density = default_density(group.get("material"))
        best = recommended_option(group)
        factor = None
        if best and best.get("layouts"):
            parts_kg = sum(float(p["area_mm2"]) for layout in best["layouts"] for p in layout["parts"]) * thickness * density / 1e6
            if parts_kg:
                factor = _plate_kg_per_set(best, thickness, density) * (best.get("sets") or 1) / parts_kg
        shapes = {}
        for option in group.get("options", []):
            for layout in option.get("layouts", []):
                for part in layout["parts"]:
                    shapes.setdefault(part.get("drawing_id"), part)
        for drawing_id in group.get("drawings") or list(shapes):
            if drawing_id in seen:
                continue
            seen.add(drawing_id)
            info = drawings.get(drawing_id, {})
            part = shapes.get(drawing_id)
            name = info.get("part") or info.get("part_number") or _clean(PurePosixPath(str(info.get("source_name") or "")).name)
            net = float(part["area_mm2"]) * thickness * density / 1e6 if part else None
            remarks = []
            if info.get("rev"):
                remarks.append(f"Rev {info['rev']}")
            if part:
                cut, holes, _ = _part_facts(part)
                remarks.append(f"cut {cut:.3f} m")
                if holes:
                    remarks.append(f"{holes} hole{'s' if holes > 1 else ''}")
            if best and net:
                remarks.append(f"nest {_option_label(best)} yield {best.get('yield_full_percent') or best.get('yield_used_percent') or 0:.1f} %")
                if factor:
                    remarks.append(f"gross {net * factor:.3f} kg/pc")
            remarks.append(f"from {PurePosixPath(str(info.get('source_name') or '')).name}")
            sides = sorted(float(v) for v in (info.get("length_mm") or (part and part.get("original_length_mm")) or 0,
                                              info.get("width_mm") or (part and part.get("original_width_mm")) or 0))
            width, length = sides                         # RFQ convention: Length >= Width
            lines.append({"level": level, "parent": parent["part"] if parent else "", "part": name,
                          "desc": info.get("component_name") or f"PLATE {thickness:g} THK",
                          "qty": info.get("quantity") or 1, "material": group.get("material") or "", "thk": thickness,
                          "length": round(float(length)) if length else None, "width": round(float(width)) if width else None,
                          "weight": round(net, 3) if net else None, "type": "PLATE", "remarks": " · ".join(remarks)})
    for row in extra_rows:
        text = f"{row.get('description') or ''}".upper()
        kind = "BAR" if any(w in text for w in ("BAR", "ROD", "ROUND", "SAW")) else "BOP" if any(
            w in text for w in ("BOLT", "NUT", "WASHER", "BEARING", "BOUGHT")) else "PLATE" if row.get("thk") else ""
        lines.append({"level": level, "parent": parent["part"] if parent else "", "part": row["part"],
                      "desc": row.get("description") or "", "qty": row.get("qty") or 1, "material": row.get("material") or "",
                      "thk": row.get("thk"), "length": None, "width": None, "weight": None, "type": kind,
                      "remarks": "No drawing in the nesting upload (from the part list)" + (f" · Rev {row['rev']}" if row.get("rev") else "")})
    item = 0
    for line in lines:
        if line["type"] == "ASSY" and line["level"] == 1 and parent:
            line["item"] = 1
            continue
        item += 1
        line["item"] = item
    return lines


def generate_bom_workbook(job_name, result, drawings, assemblies=(), extra_rows=(), company=""):
    lines = build_bom(result, drawings, assemblies, extra_rows, job_name)
    output = BytesIO()
    book = xlsxwriter.Workbook(output, {"in_memory": True})
    head = book.add_format({"bold": True, "font_color": "#FFFFFF", "bg_color": "#20262A", "border": 1, "text_wrap": True, "valign": "vcenter"})
    text = book.add_format({"border": 1, "valign": "vcenter"})
    bold = book.add_format({"border": 1, "bold": True, "valign": "vcenter"})
    num0 = book.add_format({"border": 1, "num_format": "0", "valign": "vcenter"})
    num1 = book.add_format({"border": 1, "num_format": "0.0", "valign": "vcenter"})
    num3 = book.add_format({"border": 1, "num_format": "0.000", "valign": "vcenter"})
    small = book.add_format({"border": 1, "font_color": "#555555", "font_size": 9, "valign": "vcenter"})

    ws = book.add_worksheet("BOM")
    ws.write_row(0, 0, BOM_HEADERS, head)
    for col, width in enumerate(WIDTHS):
        ws.set_column(col, col, width)
    ws.freeze_panes(1, 0)
    for r, line in enumerate(lines, start=1):
        assy = line["type"] == "ASSY"
        ws.write_number(r, 0, line["level"], num0)
        ws.write_string(r, 1, line["parent"], text)
        ws.write_number(r, 2, line["item"], num0)
        ws.write_string(r, 3, line["part"], bold if assy else text)
        ws.write_string(r, 4, line["desc"], bold if assy else text)
        ws.write_number(r, 5, line["qty"], num0)
        ws.write_string(r, 6, line["material"], text)
        for col, key, fmt in ((7, "thk", num1), (8, "length", num0), (9, "width", num0), (10, "weight", num3)):
            if line[key] is None:
                ws.write_blank(r, col, None, text)
            else:
                ws.write_number(r, col, line[key], fmt)
        ws.write_string(r, 11, line["type"], text)
        ws.write_blank(r, 12, None, text)
        ws.write_string(r, 13, line["remarks"], small)

    plates = book.add_worksheet("Plate requirement")
    plate_head = ["Thickness (mm)", "Grade", "Nesting option", "Plate W x L (mm)", "Sets per plate", "Plates",
                  "Parts on plates", "Yield used %", "Yield full plate %", "Plate kg per set", "Recommended"]
    plates.write_row(0, 0, plate_head, head)
    for col, width in enumerate([13, 18, 26, 16, 12, 8, 14, 12, 15, 15, 13]):
        plates.set_column(col, col, width)
    r = 1
    for group in result.get("groups", []):
        thickness = float(group["thickness_mm"])
        density = default_density(group.get("material"))
        best = recommended_option(group)
        for option in group.get("options", []):
            plates.write_number(r, 0, thickness, num1)
            plates.write_string(r, 1, group.get("material") or "", text)
            plates.write_string(r, 2, OPTION_NAMES.get(option["kind"], option["kind"]), text)
            plates.write_string(r, 3, f"{option['width']:g} x {option['length']:g}", text)
            plates.write_number(r, 4, option.get("sets") or 1, num0)
            plates.write_number(r, 5, max(1, len(option.get("layouts") or []) or option.get("sheets") or 1), num0)
            plates.write_number(r, 6, option.get("placed") or 0, num0)
            plates.write_number(r, 7, option.get("yield_used_percent") or 0, num1)
            plates.write_number(r, 8, option.get("yield_full_percent") or 0, num1)
            plates.write_number(r, 9, round(_plate_kg_per_set(option, thickness, density), 3), num3)
            plates.write_string(r, 10, "Recommended" if option is best else "", bold if option is best else text)
            r += 1
    r += 1
    plates.write_string(r, 0, "BOM sheet: load it in RFQ · Main & sub drawings → BOM from Excel. Lines with the same part "
                              "number are updated; new ones are added. Rate is left empty so the RFQ suggests it from the RM master.")
    plates.write_string(r + 1, 0, "Weight (kg/pc) is the net weight of the cut shape; 'gross' in Remarks is the plate weight "
                                  "per piece on the recommended nest (plate kg ÷ parts kg × net).")
    if job_name:
        plates.write_string(r + 2, 0, f"Job: {job_name}" + (f" · {company}" if company else ""))
    book.close()
    output.seek(0)
    return output
