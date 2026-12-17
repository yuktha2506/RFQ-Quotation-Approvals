"""Nesting details workbook and layout DXFs (the format of a shop "NESTING FILE DETAILS" package).

Workbook
  1 Nesting Part List  one row per drawing: thickness, material, source file, quantity nested, flat size, net area,
                       weight, cut length, holes / slots, pierces, cut length x thickness, angles used, sheets.
                       Weights and totals are Excel formulas from the density cell (yellow), so a corrected
                       density or quantity recalculates everything.
  2 Nest Summary       one row per nesting sheet: plate W x L, plate length used, parts, net part weight,
                       plate weight (used length), yield, full-plate weight and yield, off-cut left, layout DXF
                       name; then every layout drawing with its part table.
  3 Notes & Checks     how the nest was made, the definitions used and the excluded drawings.
Layout DXF (one per sheet, mm): layers PLATE (stock outline), PARTS (outer cut contours), HOLES (inner contours),
TEXT (part labels "<part>#<n>"). Curves are written as fine polylines (max. deviation 0.05 mm).
"""
import re
import zipfile
from collections import OrderedDict
from datetime import datetime
from io import BytesIO, StringIO
from pathlib import PurePosixPath
from math import hypot, pi

import ezdxf
import xlsxwriter
from shapely import affinity
from shapely.geometry import Point, Polygon

from app.contours import cubic_vertices
from app.excel_export import _insert_image, _profile_image, _sheet_diagram
from app.report_geometry import parts_on_sheet

CURVE_TOLERANCE_MM = 0.05


def default_density(material):
    text = str(material or "").upper()
    if re.search(r"\bSS\b|STAINLESS|SS\s*3\d\d|AISI\s*3", text):
        return 7.93
    if re.search(r"\bAL\b|ALUMIN", text):
        return 2.70
    if re.search(r"\bCU\b|COPPER|BRASS", text):
        return 8.50
    return 7.85


NAME_TOKENS = re.compile(r"(?:[\s_.-]+(?:\d+(?:[.,]\d+)?\s*MM|T\d+(?:[.,]\d+)?|\d+\s*(?:NOS|PCS|PC)|QTY[\s_-]*\d+|X\d+|DXF|PDF|REV[\s_-]*\w{1,3}))+$", re.I)


def _clean(name):
    """TC082-001-036-005_16MM_4NOS.dxf -> TC082-001-036-005"""
    name = re.sub(r"\.(dxf|pdf|dwg)$", "", str(name or ""), flags=re.I)
    return NAME_TOKENS.sub("", name) or name


def _short(part_number, prefix=""):
    name = _clean(part_number) or "Part"
    return name[len(prefix):] if prefix and name.startswith(prefix) and len(name) > len(prefix) else name


def _common_prefix(names):
    """Shared start of all part numbers on a sheet, cut after the last '-', '_' or '.' (TC082-001-036-005 -> 005)."""
    names = [_clean(n) for n in names if n]
    if len(set(names)) < 2:
        return ""
    prefix = names[0]
    for name in names[1:]:
        while not name.startswith(prefix):
            prefix = prefix[:-1]
    cut = max(prefix.rfind("-"), prefix.rfind("_"), prefix.rfind("."))
    return prefix[:cut + 1] if cut >= 0 else ""


def layout_file_name(layout):
    thickness = f'{float(layout["thickness_mm"]):g}'.replace(".", "_")
    return (f'NEST_S{layout["sheet_number"]:02d}_{thickness}MM_'
            f'{float(layout["sheet_width_mm"]):g}x{float(layout["sheet_length_mm"]):g}.dxf')


# ---------------------------------------------------------------------------------------------- geometry facts
def _rings(part):
    """Closed contours of a placed part as point lists, curves flattened; classified outer / hole."""
    contours = part.get("contour_paths")
    rings = []
    if contours:
        for contour in contours:
            points, current = [], None
            for command, *xy in contour:
                if command == "M":
                    current = (xy[0], xy[1]); points.append(current)
                elif command == "L":
                    current = (xy[0], xy[1]); points.append(current)
                elif command == "C" and current is not None:
                    curve = cubic_vertices(current, (xy[0], xy[1]), (xy[2], xy[3]), (xy[4], xy[5]), CURVE_TOLERANCE_MM)
                    points.extend(curve[1:]); current = points[-1]
            if len(points) >= 3:
                rings.append(points)
    if not rings:
        for polygon in part["geometry"]:
            rings.append([tuple(p) for p in polygon["outer"]])
            rings.extend([tuple(p) for p in ring] for ring in polygon.get("holes", []))
    shapes = [Polygon(ring).buffer(0) if len(ring) >= 3 else None for ring in rings]
    out = []
    for i, ring in enumerate(rings):
        probe = shapes[i].representative_point() if shapes[i] is not None and not shapes[i].is_empty else Point(ring[0])
        depth = sum(1 for j, other in enumerate(shapes)
                    if j != i and other is not None and not other.is_empty and other.area > (shapes[i].area if shapes[i] else 0)
                    and other.contains(probe))
        out.append(("HOLES" if depth % 2 else "PARTS", ring))
    return out


def _part_facts(part):
    """Cut length (m), number of holes / slots and their sizes, from the placed outline (angle independent)."""
    rings = _rings(part)
    cut = sum(sum(hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(ring, ring[1:] + ring[:1])) for _, ring in rings)
    holes = [ring for kind, ring in rings if kind == "HOLES"]
    sizes = OrderedDict()
    for ring in holes:
        hole = Polygon(ring)
        if hole.is_empty or hole.area <= 0:
            continue
        # measure in the part's own frame (undo the nesting angle)
        hole = affinity.rotate(hole, -float(part.get("rotation") or 0), origin="centroid", use_radians=False)
        x0, y0, x1, y1 = hole.bounds
        w, h = x1 - x0, y1 - y0
        round_hole = abs(w - h) <= .02 * max(w, h) and abs(hole.area - pi * (w / 2) ** 2) <= .03 * hole.area
        label = f"Ø{w:.1f}".replace(".0", "") if round_hole else f"{min(w, h):.0f}x{max(w, h):.0f}"
        sizes[label] = sizes.get(label, 0) + 1
    size_text = ", ".join(f"{count}× {label}" if count > 1 else label for label, count in sizes.items()) or "—"
    return cut / 1000.0, len(holes), size_text


# ---------------------------------------------------------------------------------------------- layout DXF
def layout_dxf(layout):
    document = ezdxf.new("R2010", units=4)
    document.header["$INSUNITS"] = 4
    document.header["$MEASUREMENT"] = 1
    for name, colour in (("PLATE", 7), ("PARTS", 5), ("HOLES", 1), ("TEXT", 3)):
        document.layers.add(name, color=colour)
    space = document.modelspace()
    length, width = float(layout["sheet_length_mm"]), float(layout["sheet_width_mm"])
    space.add_lwpolyline([(0, 0), (length, 0), (length, width), (0, width)], close=True, dxfattribs={"layer": "PLATE"})
    counters = {}
    prefix = _common_prefix(part.get("part_number") for part in layout["parts"])
    for part in layout["parts"]:
        name = _short(part.get("part_number"), prefix)
        counters[name] = counters.get(name, 0) + 1
        for layer, ring in _rings(part):
            space.add_lwpolyline(ring, close=True, dxfattribs={"layer": layer})
        shape = Polygon(part["geometry"][0]["outer"], part["geometry"][0].get("holes", []))
        anchor = shape.representative_point() if shape.is_valid and not shape.is_empty else shape.centroid
        x0, y0, x1, y1 = shape.bounds
        height = max(4.0, min(25.0, min(x1 - x0, y1 - y0) / 6))
        text = space.add_text(f"{name}#{counters[name]}", height=height, dxfattribs={"layer": "TEXT"})
        text.set_placement((anchor.x, anchor.y), align=ezdxf.enums.TextEntityAlignment.MIDDLE_CENTER)
    stream = StringIO()
    document.write(stream)
    return stream.getvalue().encode("utf-8")


def layouts_dxf_zip(layouts):
    output = BytesIO()
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
        for layout in layouts:
            archive.writestr(layout_file_name(layout), layout_dxf(layout))
    output.seek(0)
    return output


# ---------------------------------------------------------------------------------------------- workbook
def generate_nesting_details(job_name, layouts, summary, config, drawings, company=""):
    """drawings: {drawing_id: {"source_name", "component_name", "material", "quantity"}} for the part list."""
    if not layouts:
        raise ValueError("There are no validated sheets to export.")
    materials = [layout["material"] for layout in layouts]
    density = default_density(max(set(materials), key=materials.count))
    output = BytesIO()
    with xlsxwriter.Workbook(output, {"in_memory": True, "strings_to_formulas": False, "strings_to_urls": False}) as book:
        base = {"font_name": "Calibri", "font_size": 10, "valign": "vcenter"}
        f_title = book.add_format({**base, "font_size": 14, "bold": True})
        f_sub = book.add_format({**base, "italic": True, "font_color": "#44546A"})
        f_head = book.add_format({**base, "bold": True, "bg_color": "#1F4E78", "font_color": "#FFFFFF", "text_wrap": True,
                                  "border": 1, "align": "center"})
        f_text = book.add_format({**base, "border": 1, "text_wrap": True})
        f_int = book.add_format({**base, "border": 1, "num_format": "0"})
        f_num1 = book.add_format({**base, "border": 1, "num_format": "#,##0.0"})
        f_num2 = book.add_format({**base, "border": 1, "num_format": "#,##0.00"})
        f_num3 = book.add_format({**base, "border": 1, "num_format": "#,##0.000"})
        f_area = book.add_format({**base, "border": 1, "num_format": "#,##0"})
        f_pct = book.add_format({**base, "border": 1, "num_format": "0.0%", "bold": True})
        f_input = book.add_format({**base, "border": 1, "bg_color": "#FFF2CC", "bold": True, "num_format": "0.00"})
        f_total = book.add_format({**base, "border": 1, "bold": True, "bg_color": "#DDEBF7", "num_format": "#,##0.00"})
        f_total_t = book.add_format({**base, "border": 1, "bold": True, "bg_color": "#DDEBF7"})
        f_block = book.add_format({**base, "bold": True, "font_size": 12, "font_color": "#1F4E78"})

        # ---------------- 1 Nesting Part List
        ws = book.add_worksheet("1 Nesting Part List")
        ws.hide_gridlines(2)
        heading = f"{company}   |   NESTING FILE DETAILS" if company else "NESTING FILE DETAILS"
        ws.write("A1", heading, f_title)
        ws.write("A2", f"Job: {job_name}   |   Generated {datetime.now():%d-%m-%Y %H:%M}   |   "
                       f"{summary.get('sheet_count', len(layouts))} sheet(s), {summary.get('placed_count', 0)} parts", f_sub)
        ws.write("A3", "Density (g/cm³)", f_text)
        ws.write_number("C3", density, f_input)
        ws.write("D3", "← change if needed (yellow); all weights follow", f_sub)
        ws.write("A4", "Sizes, net area, cut length and holes are measured on the nested contours (any rotation); "
                       "weight = net area × thickness × density.", f_sub)
        headers = ["S.No", "Part no", "Description", "Thk (mm)", "Material", "Source file", "Qty nested",
                   "Flat size L (mm)", "Flat size B (mm)", "Net area / pc (mm²)", "Wt / pc (kg)", "Total wt (kg)",
                   "Cut length / pc (m)", "Total cut length (m)", "Holes / slots per pc", "Pierces / pc",
                   "Total pierces", "Cut length × thk (m·mm)", "Hole / slot sizes (mm)", "Angles used (°)", "Sheets"]
        widths = [5, 22, 24, 7, 16, 30, 8, 10, 10, 12, 9, 10, 10, 11, 9, 8, 9, 12, 30, 16, 10]
        for col, (text, width) in enumerate(zip(headers, widths)):
            ws.set_column(col, col, width)
        ws.set_row(5, 42)
        ws.write_row(5, 0, headers, f_head)
        rows = OrderedDict()
        for layout in layouts:
            for part in layout["parts"]:
                key = (part.get("drawing_id") or part.get("part_number"), float(layout["thickness_mm"]))
                entry = rows.setdefault(key, {"part": part, "layout": layout, "count": 0, "angles": set(), "sheets": set()})
                entry["count"] += 1
                entry["angles"].add(round(float(part.get("rotation") or 0), 1))
                entry["sheets"].add(layout["sheet_number"])
        ordered = sorted(rows.values(), key=lambda e: (-float(e["layout"]["thickness_mm"]), str(e["part"].get("part_number"))))
        first = 6
        totals = {}
        for n, entry in enumerate(ordered):
            r = first + n
            part, layout = entry["part"], entry["layout"]
            info = drawings.get(part.get("drawing_id"), {})
            cut, holes, sizes = _part_facts(part)
            thickness = float(layout["thickness_mm"])
            R = r + 1  # Excel row number
            ws.write_number(r, 0, n + 1, f_int)
            ws.write_string(r, 1, str(part.get("part_number") or ""), f_text)
            ws.write_string(r, 2, str(part.get("component_name") or info.get("component_name") or ""), f_text)
            ws.write_number(r, 3, thickness, f_num1)
            ws.write_string(r, 4, str(layout.get("material") or ""), f_text)
            ws.write_string(r, 5, str(info.get("source_name") or ""), f_text)
            ws.write_number(r, 6, entry["count"], f_int)
            sides = sorted((float(part.get("original_length_mm") or 0), float(part.get("original_width_mm") or 0)), reverse=True)
            ws.write_number(r, 7, sides[0], f_num1)   # L = longer side of the flat blank
            ws.write_number(r, 8, sides[1], f_num1)
            ws.write_number(r, 9, float(part["area_mm2"]), f_area)
            weight = part["area_mm2"] * thickness * density / 1e6
            ws.write_formula(r, 10, f"=ROUND(J{R}*D{R}*$C$3/1000000,2)", f_num2, round(weight, 2))
            ws.write_formula(r, 11, f"=G{R}*K{R}", f_num2, round(weight, 2) * entry["count"])
            ws.write_number(r, 12, round(cut, 3), f_num3)
            ws.write_formula(r, 13, f"=G{R}*M{R}", f_num3, round(cut, 3) * entry["count"])
            ws.write_number(r, 14, holes, f_int)
            ws.write_formula(r, 15, f"=O{R}+1", f_int, holes + 1)
            ws.write_formula(r, 16, f"=G{R}*P{R}", f_int, (holes + 1) * entry["count"])
            ws.write_formula(r, 17, f"=N{R}*D{R}", f_num2, round(cut, 3) * entry["count"] * thickness)
            ws.write_string(r, 18, sizes, f_text)
            ws.write_string(r, 19, ", ".join(f"{a:g}" for a in sorted(entry["angles"])), f_text)
            ws.write_string(r, 20, ", ".join(str(s) for s in sorted(entry["sheets"])), f_text)
            values = {"G": entry["count"], "L": round(weight, 2) * entry["count"], "N": round(cut, 3) * entry["count"],
                      "Q": (holes + 1) * entry["count"], "R": round(cut, 3) * entry["count"] * thickness}
            for letter, value in values.items():
                totals.setdefault(thickness, {}).setdefault(letter, 0)
                totals[thickness][letter] += value
        last = first + len(ordered) - 1
        r = last + 1
        thicknesses = sorted({float(layout["thickness_mm"]) for layout in layouts}, reverse=True)
        for t in thicknesses:
            ws.write_string(r, 2, f"{t:g} mm plate", f_total_t)
            for col, letter in ((6, "G"), (11, "L"), (13, "N"), (16, "Q"), (17, "R")):
                ws.write_formula(r, col, f"=SUMIF($D${first + 1}:$D${last + 1},{t:g},{letter}{first + 1}:{letter}{last + 1})",
                                 f_total, round(totals.get(t, {}).get(letter, 0), 3))
            r += 1
        ws.write_string(r, 2, "All plate", f_total_t)
        for col, letter in ((6, "G"), (11, "L"), (13, "N"), (16, "Q"), (17, "R")):
            ws.write_formula(r, col, f"=SUM({letter}{first + 1}:{letter}{last + 1})", f_total,
                             round(sum(group.get(letter, 0) for group in totals.values()), 3))
        ws.freeze_panes(6, 2)
        ws.set_landscape(); ws.fit_to_pages(1, 0)

        # ---------------- 2 Nest Summary
        ns = book.add_worksheet("2 Nest Summary")
        ns.hide_gridlines(2)
        ns.write("A1", "NEST SUMMARY – plate requirement (shape nesting, true outline, holes kept)", f_title)
        ns.write("A2", "Plate weight = W × L × thk × density / 10^6.  Yield = net part weight ÷ plate weight.  "
                       "\"Used\" counts the plate up to the last part plus the edge margin; the off-cut returns to stock.", f_sub)
        head = ["Sheet", "Thk (mm)", "Material", "Plate W (mm)", "Plate L (mm)", "Plate L used (mm)", "Parts in nest",
                "Net part area (mm²)", "Net part wt (kg)", "Plate wt – used L (kg)", "Yield – used L", "Full plate wt (kg)",
                "Yield – full plate", "Off-cut left (mm)", "Layout DXF"]
        for col, width in enumerate([7, 8, 16, 10, 10, 11, 8, 13, 11, 12, 10, 11, 10, 10, 40]):
            ns.set_column(col, col, width)
        ns.set_row(3, 42)
        ns.write_row(3, 0, head, f_head)
        dens = "'1 Nesting Part List'!$C$3"
        for i, layout in enumerate(layouts):
            r = 4 + i; R = r + 1
            area = sum(p["area_mm2"] for p in layout["parts"])
            t, W, L = float(layout["thickness_mm"]), float(layout["sheet_width_mm"]), float(layout["sheet_length_mm"])
            used = float(layout.get("used_length_mm") or L)
            ns.write_number(r, 0, layout["sheet_number"], f_int)
            ns.write_number(r, 1, t, f_num1)
            ns.write_string(r, 2, str(layout.get("material") or ""), f_text)
            ns.write_number(r, 3, W, f_num1)
            ns.write_number(r, 4, L, f_num1)
            ns.write_number(r, 5, used, f_num1)
            ns.write_number(r, 6, layout["placed_count"], f_int)
            ns.write_number(r, 7, round(area, 1), f_area)
            ns.write_formula(r, 8, f"=H{R}*B{R}*{dens}/1000000", f_num2, round(area * t * density / 1e6, 2))
            ns.write_formula(r, 9, f"=D{R}*F{R}*B{R}*{dens}/1000000", f_num2, round(W * used * t * density / 1e6, 2))
            ns.write_formula(r, 10, f"=IF(J{R}>0,I{R}/J{R},0)", f_pct, area / (W * used) if used else 0)
            ns.write_formula(r, 11, f"=D{R}*E{R}*B{R}*{dens}/1000000", f_num2, round(W * L * t * density / 1e6, 2))
            ns.write_formula(r, 12, f"=IF(L{R}>0,I{R}/L{R},0)", f_pct, area / (W * L))
            ns.write_formula(r, 13, f"=E{R}-F{R}", f_num1, L - used)
            ns.write_string(r, 14, layout_file_name(layout), f_text)
        r = 4 + len(layouts); R0, R1 = 5, 4 + len(layouts)
        sums = {"G": 0, "H": 0, "I": 0, "J": 0, "L": 0}
        for layout in layouts:
            area = sum(p["area_mm2"] for p in layout["parts"])
            t, W, L = float(layout["thickness_mm"]), float(layout["sheet_width_mm"]), float(layout["sheet_length_mm"])
            used = float(layout.get("used_length_mm") or L)
            sums["G"] += layout["placed_count"]; sums["H"] += area; sums["I"] += area * t * density / 1e6
            sums["J"] += W * used * t * density / 1e6; sums["L"] += W * L * t * density / 1e6
        ns.write_string(r, 0, "Total", f_total_t)
        for col, letter in ((6, "G"), (7, "H"), (8, "I"), (9, "J"), (11, "L")):
            ns.write_formula(r, col, f"=SUM({letter}{R0}:{letter}{R1})", f_total, round(sums[letter], 2))
        ns.write_formula(r, 10, f"=IF(J{r + 1}>0,I{r + 1}/J{r + 1},0)", f_pct, sums["I"] / sums["J"] if sums["J"] else 0)
        ns.write_formula(r, 12, f"=IF(L{r + 1}>0,I{r + 1}/L{r + 1},0)", f_pct, sums["I"] / sums["L"] if sums["L"] else 0)
        row = r + 3
        for layout in layouts:
            ns.write_string(row, 0, f'Sheet {layout["sheet_number"]} · {float(layout["thickness_mm"]):g} mm · '
                                    f'{layout["material"]} · {float(layout["sheet_length_mm"]):g} × {float(layout["sheet_width_mm"]):g} mm · '
                                    f'used {float(layout.get("used_length_mm") or 0):,.0f} mm · '
                                    f'yield {float(layout.get("used_yield_percent") or 0):.1f} % (used) / '
                                    f'{float(layout["utilization_percent"]):.1f} % (full)', f_block)
            height, diagram = _sheet_diagram(layout)
            ns.set_row_pixels(row + 1, int(height) + 8)
            _insert_image(ns, row + 1, 0, f'Nesting sheet {layout["sheet_number"]}', diagram)
            table = row + 3
            ns.write_row(table, 0, ["", "Part no", "", "", "Qty on sheet", "Drawing view"], f_head)
            for k, (part, quantity) in enumerate(parts_on_sheet(layout), start=1):
                ns.set_row_pixels(table + k, 57)
                ns.write_string(table + k, 1, str(part.get("part_number") or part.get("component_name") or "Part"), f_text)
                ns.write_number(table + k, 4, quantity, f_int)
                _insert_image(ns, table + k, 5, f'Outline {part.get("part_number")}', _profile_image(part), 6)
            row = table + len(parts_on_sheet(layout)) + 3
        ns.set_landscape(); ns.fit_to_pages(1, 0)

        # ---------------- 3 Notes & Checks
        nt = book.add_worksheet("3 Notes & Checks")
        nt.set_column(0, 0, 24); nt.set_column(1, 1, 120)
        nt.write_row(0, 0, ["Item", "Note"], f_head)
        rotation = ("Free rotation: every %g° plus the angles that put each part's own edges square to the sheet, "
                    "and the fixed angles %s." % (float(config.get("rotation_step") or 15), ", ".join(f"{a:g}°" for a in config.get("rotations", [])))
                    if config.get("free_rotation") else
                    "Fixed angles only: %s." % ", ".join(f"{a:g}°" for a in config.get("rotations", [])))
        notes = [
            ("Nest method", "Shape nesting on the true outline (holes and cut-outs reused for smaller parts). Each position is "
                            "checked against the exact contours. Several part orders are tried and the layout with the fewest "
                            f"sheets and the shortest used length is kept (search time {float(config.get('search_seconds') or 90):g} s)."),
            ("Rotation", rotation),
            ("Spacing", f"Part clearance {float(config.get('spacing_mm', 0)):g} mm, kerf {float(config.get('kerf_mm', 0)):g} mm, "
                        f"sheet edge margin {float(config.get('sheet_margin_mm', 0)):g} mm."),
            ("Yield", "Yield (used L) = net part area ÷ (plate W × length used up to the last part + edge margin). "
                      "Yield (full plate) = net part area ÷ full plate area."),
            ("Weights", f"Net area × thickness × density (density {density:g} g/cm³ on sheet 1, cell C3)."),
            ("Layout DXF", "NEST_*.dxf: layers PLATE (stock outline), PARTS (outer cut contours), HOLES (inner contours), "
                           "TEXT (part labels). Units mm, curves as polylines within 0.05 mm."),
            ("Before cutting", "Re-check the final nest in the shop nesting / CAM software (lead-ins, common-line cutting, "
                               "bridges); the figures here are for planning and raw-material booking."),
        ]
        excluded = summary.get("excluded") or []
        if excluded:
            notes.append(("Not nested", "; ".join(f"{item.get('name')}: {item.get('reason')}" for item in excluded[:40])
                          + (" …" if len(excluded) > 40 else "")))
        for k, (item, note) in enumerate(notes, start=1):
            nt.write_string(k, 0, item, f_text)
            nt.write_string(k, 1, note, f_text)
    output.seek(0)
    return output


# ---------------------------------------------------------------------------------------------- quick nest
def layout_svg(layout, max_px=1400):
    """Plain SVG picture of a nested sheet (plate, parts with holes, short labels) for the web page."""
    length, width = float(layout["sheet_length_mm"]), float(layout["sheet_width_mm"])
    prefix = _common_prefix(part.get("part_number") for part in layout["parts"])
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="-10 -10 {length + 20:g} {width + 20:g}" '
           f'width="{max_px}" preserveAspectRatio="xMidYMid meet" style="max-width:100%;height:auto;background:#fff">',
           f'<g transform="translate(0,{width:g}) scale(1,-1)">',
           f'<rect x="0" y="0" width="{length:g}" height="{width:g}" fill="#f4f7f8" stroke="#33444c" stroke-width="{max(length, width) / 900:.2f}"/>']
    used = layout.get("used_length_mm")
    if used and used < length:
        out.append(f'<rect x="{used:.1f}" y="0" width="{length - used:.1f}" height="{width:g}" fill="#e8f3ea" stroke="none"/>')
    counters, labels = {}, []
    stroke = max(length, width) / 1400
    for part in layout["parts"]:
        d = []
        for kind, ring in _rings(part):
            d.append("M" + "L".join(f"{x:.1f},{y:.1f}" for x, y in ring) + "Z")
        out.append(f'<path d="{" ".join(d)}" fill="#bcd9e6" fill-rule="evenodd" stroke="#1f5f7a" stroke-width="{stroke:.2f}"/>')
        name = _short(part.get("part_number"), prefix)
        counters[name] = counters.get(name, 0) + 1
        shape = Polygon(part["geometry"][0]["outer"], part["geometry"][0].get("holes", []))
        anchor = shape.representative_point() if shape.is_valid and not shape.is_empty else shape.centroid
        x0, y0, x1, y1 = shape.bounds
        size = max(10.0, min(60.0, min(x1 - x0, y1 - y0) / 4))
        labels.append(f'<text x="{anchor.x:.1f}" y="{width - anchor.y:.1f}" font-size="{size:.1f}" text-anchor="middle" '
                      f'dominant-baseline="middle" font-family="Arial" fill="#12323f">{_xml(name)}#{counters[name]}</text>')
    out.append("</g>")
    out.extend(labels)
    out.append("</svg>")
    return "".join(out)


def _xml(text):
    return str(text).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def _selected(result, group=None, option=None):
    """(group, option) pairs: all, one thickness group, or one option."""
    for g, entry in enumerate(result["groups"]):
        if group is not None and g != group:
            continue
        for o, item in enumerate(entry["options"]):
            if option is None or o == option:
                yield entry, item


def quick_dxf_zip(result, group=None, option=None):
    output = BytesIO()
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
        for entry, item in _selected(result, group, option):
            for layout, name in zip(item["layouts"], item["files"]):
                archive.writestr(name, layout_dxf(layout))
    output.seek(0)
    return output


def quick_pdf(result, job_name="", group=None, option=None, revs=None):
    """A3 landscape: one page per nested plate, with option title, plate, yield and the part list."""
    from reportlab.lib.pagesizes import A3, landscape
    from reportlab.pdfgen import canvas

    revs = revs or {}
    page_w, page_h = landscape(A3)
    output = BytesIO()
    pdf = canvas.Canvas(output, pagesize=(page_w, page_h), pageCompression=1)
    pdf.setTitle(f"Nesting layouts {job_name}".strip())
    pages = 0
    for entry, item in _selected(result, group, option):
        for number, layout in enumerate(item["layouts"], start=1):
            pages += 1
            length, width = float(layout["sheet_length_mm"]), float(layout["sheet_width_mm"])
            margin, table_w, head = 28, 250, 64
            area_w, area_h = page_w - 2 * margin - table_w - 16, page_h - head - 2 * margin
            scale = min(area_w / length, area_h / width)
            x0, y0 = margin, page_h - head - margin - width * scale
            pdf.setFont("Helvetica-Bold", 15)
            title = option_title(entry, item) + (f"  (sheet {number} of {len(item['layouts'])})" if len(item["layouts"]) > 1 else "")
            pdf.drawString(margin, page_h - 32, title)
            pdf.setFont("Helvetica", 9.5)
            facts = (f'{entry["material"]}  |  plate {item["width"]:g} x {item["length"]:g} mm  |  length used '
                     f'{item["used_length_mm"]:,.0f} mm  |  yield (used) {item["yield_used_percent"]:.1f} %  |  yield (full) '
                     f'{item["yield_full_percent"]:.1f} %  |  off-cut {item["offcut_length_mm"]:,.0f} mm  |  '
                     f'{layout["placed_count"]} parts')
            pdf.drawString(margin, page_h - 48, facts)
            pdf.drawRightString(page_w - margin, page_h - 32, (job_name or "")[:60])
            pdf.drawRightString(page_w - margin, page_h - 48, PurePosixPath(item["files"][number - 1]).name)
            # plate and parts (y up in the layout, y up in the PDF)
            pdf.setLineWidth(0.8)
            pdf.setStrokeColorRGB(0.2, 0.27, 0.3)
            pdf.setFillColorRGB(0.96, 0.97, 0.97)
            pdf.rect(x0, y0, length * scale, width * scale, stroke=1, fill=1)
            used = layout.get("used_length_mm") or item.get("used_length_mm")
            if used and used < length:
                pdf.setFillColorRGB(0.91, 0.95, 0.92)
                pdf.rect(x0 + used * scale, y0, (length - used) * scale, width * scale, stroke=0, fill=1)
            prefix = _common_prefix(part.get("part_number") for part in layout["parts"])
            counters = {}
            pdf.setLineWidth(0.35)
            for part in layout["parts"]:
                path = pdf.beginPath()
                for _, ring in _rings(part):
                    path.moveTo(x0 + ring[0][0] * scale, y0 + ring[0][1] * scale)
                    for px, py in ring[1:]:
                        path.lineTo(x0 + px * scale, y0 + py * scale)
                    path.close()
                pdf.setFillColorRGB(0.74, 0.85, 0.9)
                pdf.setStrokeColorRGB(0.12, 0.37, 0.48)
                pdf.drawPath(path, stroke=1, fill=1, fillMode=0)
                name = _short(part.get("part_number"), prefix)
                counters[name] = counters.get(name, 0) + 1
                shape = Polygon(part["geometry"][0]["outer"], part["geometry"][0].get("holes", []))
                anchor = shape.representative_point() if shape.is_valid and not shape.is_empty else shape.centroid
                bx0, by0, bx1, by1 = shape.bounds
                size = max(4.0, min(9.0, min(bx1 - bx0, by1 - by0) * scale / 3))
                pdf.setFillColorRGB(0.07, 0.2, 0.25)
                pdf.setFont("Helvetica", size)
                pdf.drawCentredString(x0 + anchor.x * scale, y0 + anchor.y * scale - size / 3, f"{name}#{counters[name]}")
            # part list
            tx, ty = page_w - margin - table_w, page_h - head - margin
            pdf.setFillColorRGB(0.9, 0.94, 0.95)
            pdf.rect(tx, ty - 16, table_w, 16, stroke=0, fill=1)
            pdf.setFillColorRGB(0.1, 0.15, 0.18)
            pdf.setFont("Helvetica-Bold", 8.5)
            for text, dx in (("Label", 4), ("Part no", 46), ("Rev", 192), ("Qty", 222)):
                pdf.drawString(tx + dx, ty - 11.5, text)
            pdf.setFont("Helvetica", 8.5)
            y = ty - 16
            for part, count in parts_on_sheet(layout):
                y -= 14
                if y < margin:
                    pdf.drawString(tx + 4, y, "… more parts (see the Excel)")
                    break
                full = _clean(part.get("part_number")) or "Part"
                pdf.drawString(tx + 4, y, _short(part.get("part_number"), prefix)[:8])
                pdf.drawString(tx + 46, y, full[:28])
                pdf.drawString(tx + 192, y, str(revs.get(part.get("drawing_id")) or "-")[:4])
                pdf.drawRightString(tx + table_w - 6, y, str(count))
                pdf.setStrokeColorRGB(0.85, 0.88, 0.9)
                pdf.line(tx, y - 4, tx + table_w, y - 4)
            pdf.setFont("Helvetica", 7.5)
            pdf.setFillColorRGB(0.35, 0.4, 0.43)
            pdf.drawString(margin, 14, f'Gap {layout.get("part_clearance_mm", 0):g} mm, edge {layout.get("sheet_margin_mm", 0):g} mm. '
                           "Check the layout DXF before cutting; the PDF is for viewing and printing (not to scale).")
            pdf.showPage()
    if not pages:
        raise ValueError("There are no nested plates to print.")
    pdf.save()
    output.seek(0)
    return output


OPTION_NAMES = {"one_set": "1 SET", "full_plate": "FULL PLATE", "job_qty": "JOB QTY"}


def option_title(group, option):
    if option["kind"] == "one_set":
        return f'{group["thickness_mm"]:g}MM – 1 SET – W{option["width"]:g}'
    if option["kind"] == "full_plate":
        return f'{group["thickness_mm"]:g}MM – FULL PLATE {option["width"]:g}x{option["length"]:g} – {option["sets"]} SETS'
    return f'{group["thickness_mm"]:g}MM – JOB QTY on {option["width"]:g}x{option["length"]:g}'


def generate_quick_workbook(job_name, result, drawings, company=""):
    """drawings: {id: {"source_name", "part_number", "component_name", "quantity"}}."""
    groups = [g for g in result["groups"] if g["options"]]
    if not groups:
        raise ValueError("No layout was produced.")
    materials = [g["material"] for g in groups]
    density = default_density(max(set(materials), key=materials.count))
    options = result["options"]
    output = BytesIO()
    with xlsxwriter.Workbook(output, {"in_memory": True, "strings_to_formulas": False, "strings_to_urls": False}) as book:
        base = {"font_name": "Calibri", "font_size": 10, "valign": "vcenter"}
        f_title = book.add_format({**base, "font_size": 14, "bold": True})
        f_sub = book.add_format({**base, "italic": True, "font_color": "#44546A"})
        f_head = book.add_format({**base, "bold": True, "bg_color": "#1F4E78", "font_color": "#FFFFFF", "text_wrap": True, "border": 1, "align": "center"})
        f_text = book.add_format({**base, "border": 1, "text_wrap": True})
        f_sugg = book.add_format({**base, "border": 1, "text_wrap": True, "bg_color": "#FFF4DD"})
        f_int = book.add_format({**base, "border": 1, "num_format": "0"})
        f_num1 = book.add_format({**base, "border": 1, "num_format": "#,##0.0"})
        f_num2 = book.add_format({**base, "border": 1, "num_format": "#,##0.00"})
        f_num3 = book.add_format({**base, "border": 1, "num_format": "#,##0.000"})
        f_area = book.add_format({**base, "border": 1, "num_format": "#,##0"})
        f_pct = book.add_format({**base, "border": 1, "num_format": "0.0%", "bold": True})
        f_input = book.add_format({**base, "border": 1, "bg_color": "#FFF2CC", "bold": True, "num_format": "0.00"})
        f_input_int = book.add_format({**base, "border": 1, "bg_color": "#FFF2CC", "bold": True, "num_format": "0"})
        f_total = book.add_format({**base, "border": 1, "bold": True, "bg_color": "#DDEBF7", "num_format": "#,##0.00"})
        f_total_t = book.add_format({**base, "border": 1, "bold": True, "bg_color": "#DDEBF7"})
        f_block = book.add_format({**base, "bold": True, "font_size": 12, "font_color": "#1F4E78"})

        # ---------------- 1 Nesting Part List (one set)
        ws = book.add_worksheet("1 Nesting Part List")
        ws.hide_gridlines(2)
        ws.write("A1", f"{company}   |   NESTING FILE DETAILS" if company else "NESTING FILE DETAILS", f_title)
        ws.write("A2", f"Job: {job_name}   |   Generated {datetime.now():%d-%m-%Y %H:%M}   |   quick nest", f_sub)
        ws.write("A3", "Density (g/cm³)", f_text); ws.write_number("C3", density, f_input)
        ws.write("A4", "Sets to cut", f_text); ws.write_number("C4", 1, f_input_int)
        ws.write("D3", "← yellow cells can be changed; weights and totals follow", f_sub)
        ws.write("D4", "Values on a light-orange background were suggested (not stated on the drawing): see 3 Notes & Checks.", f_sub)
        headers = ["S.No", "Part no", "Description", "Thk (mm)", "Material", "Source file", "Qty / set", "Total qty",
                   "Flat size L (mm)", "Flat size B (mm)", "Net area / pc (mm²)", "Wt / pc (kg)", "Total wt (kg)",
                   "Cut length / pc (m)", "Total cut length (m)", "Holes / slots per pc", "Pierces / pc", "Total pierces",
                   "Cut length × thk (m·mm)", "Hole / slot sizes (mm)", "Rev (title block)"]
        for col, width in enumerate([5, 22, 22, 7, 16, 30, 7, 8, 10, 10, 12, 9, 10, 10, 11, 9, 8, 9, 12, 30, 9]):
            ws.set_column(col, col, width)
        ws.set_row(5, 42)
        ws.write_row(5, 0, headers, f_head)
        placed = {}
        for group in groups:
            for option in group["options"]:
                for layout in option["layouts"]:
                    for part in layout["parts"]:
                        placed.setdefault(part.get("drawing_id"), part)
        notes = result.get("notes") or {}
        r = 6
        first = r
        for group in groups:
            for drawing_id in group["drawings"]:
                part = placed.get(drawing_id)
                info = drawings.get(drawing_id, {})
                if not part:
                    continue
                cut, holes, sizes = _part_facts(part)
                thickness = float(group["thickness_mm"])
                qty = int(info.get("quantity") or 0)
                sides = sorted((float(part.get("original_length_mm") or 0), float(part.get("original_width_mm") or 0)), reverse=True)
                weight = part["area_mm2"] * thickness * density / 1e6
                R = r + 1
                suggested = notes.get(drawing_id) or []
                fmt_t = f_sugg if any("Thickness" in n for n in suggested) else f_num1
                fmt_m = f_sugg if any("Material" in n for n in suggested) else f_text
                fmt_q = f_sugg if any("Quantity" in n for n in suggested) else f_int
                ws.write_number(r, 0, r - first + 1, f_int)
                ws.write_string(r, 1, str(part.get("part_number") or info.get("part_number") or ""), f_text)
                ws.write_string(r, 2, str(part.get("component_name") or info.get("component_name") or ""), f_text)
                ws.write_number(r, 3, thickness, fmt_t)
                ws.write_string(r, 4, group["material"], fmt_m)
                ws.write_string(r, 5, str(info.get("source_name") or ""), f_text)
                ws.write_number(r, 6, qty, fmt_q)
                ws.write_formula(r, 7, f"=G{R}*$C$4", f_int, qty)
                ws.write_number(r, 8, sides[0], f_num1)
                ws.write_number(r, 9, sides[1], f_num1)
                ws.write_number(r, 10, float(part["area_mm2"]), f_area)
                ws.write_formula(r, 11, f"=ROUND(K{R}*D{R}*$C$3/1000000,2)", f_num2, round(weight, 2))
                ws.write_formula(r, 12, f"=H{R}*L{R}", f_num2, round(weight, 2) * qty)
                ws.write_number(r, 13, round(cut, 3), f_num3)
                ws.write_formula(r, 14, f"=H{R}*N{R}", f_num3, round(cut, 3) * qty)
                ws.write_number(r, 15, holes, f_int)
                ws.write_formula(r, 16, f"=P{R}+1", f_int, holes + 1)
                ws.write_formula(r, 17, f"=H{R}*Q{R}", f_int, (holes + 1) * qty)
                ws.write_formula(r, 18, f"=O{R}*D{R}", f_num2, round(cut, 3) * qty * thickness)
                ws.write_string(r, 19, sizes, f_text)
                ws.write_string(r, 20, str(info.get("rev") or "-"), f_text)
                r += 1
        last = r - 1
        for t in sorted({float(g["thickness_mm"]) for g in groups}, reverse=True):
            ws.write_string(r, 2, f"{t:g} mm plate", f_total_t)
            for col, letter in ((7, "H"), (12, "M"), (14, "O"), (17, "R"), (18, "S")):
                ws.write_formula(r, col, f"=SUMIF($D${first + 1}:$D${last + 1},{t:g},{letter}{first + 1}:{letter}{last + 1})", f_total)
            r += 1
        ws.write_string(r, 2, "All plate", f_total_t)
        for col, letter in ((7, "H"), (12, "M"), (14, "O"), (17, "R"), (18, "S")):
            ws.write_formula(r, col, f"=SUM({letter}{first + 1}:{letter}{last + 1})", f_total)
        ws.freeze_panes(6, 2); ws.set_landscape(); ws.fit_to_pages(1, 0)

        # ---------------- 2 Nest Summary (all plate options)
        ns = book.add_worksheet("2 Nest Summary")
        ns.hide_gridlines(2)
        ns.write("A1", "NEST SUMMARY – plate requirement per option (shape nesting, true outline, holes kept)", f_title)
        ns.write("A2", "Plate weight = W × L × thk × density / 10^6.  Yield = net part weight ÷ plate weight.  \"Used\" counts the plate "
                       "up to the last part plus the edge margin; the off-cut returns to stock.", f_sub)
        head = ["Option", "Thk (mm)", "Material", "Plate W (mm)", "Plate L (mm)", "Plate L used (mm)", "Sets in nest", "Parts",
                "Net part area (mm²)", "Net part wt (kg)", "Plate wt – used L (kg)", "Yield – used L", "Full plate wt (kg)",
                "Yield – full plate", "Off-cut left (mm)", "Sheets", "Layout DXF"]
        for col, width in enumerate([34, 8, 16, 10, 10, 11, 8, 7, 13, 11, 12, 10, 11, 10, 10, 7, 46]):
            ns.set_column(col, col, width)
        ns.set_row(3, 42); ns.write_row(3, 0, head, f_head)
        dens = "'1 Nesting Part List'!$C$3"
        r = 4
        for group in groups:
            for option in group["options"]:
                R = r + 1
                t, W, L = float(group["thickness_mm"]), option["width"], option["length"]
                used, area, sheets = option["used_length_mm"], option["part_area_mm2"], option["sheets"]
                ns.write_string(r, 0, option_title(group, option), f_text)
                ns.write_number(r, 1, t, f_num1)
                ns.write_string(r, 2, group["material"], f_text)
                ns.write_number(r, 3, W, f_num1)
                ns.write_number(r, 4, L, f_num1)
                ns.write_number(r, 5, used, f_num1)
                ns.write_number(r, 6, option["sets"], f_int)
                ns.write_number(r, 7, option["placed"], f_int)
                ns.write_number(r, 8, round(area, 1), f_area)
                ns.write_formula(r, 9, f"=I{R}*B{R}*{dens}/1000000", f_num2, round(area * t * density / 1e6, 2))
                ns.write_formula(r, 10, f"=D{R}*F{R}*B{R}*{dens}/1000000", f_num2, round(W * used * t * density / 1e6, 2))
                ns.write_formula(r, 11, f"=IF(K{R}>0,J{R}/K{R},0)", f_pct, area / (W * used) if used else 0)
                ns.write_formula(r, 12, f"=D{R}*E{R}*B{R}*P{R}*{dens}/1000000", f_num2, round(W * L * t * sheets * density / 1e6, 2))
                ns.write_formula(r, 13, f"=IF(M{R}>0,J{R}/M{R},0)", f_pct, area / (W * L * sheets))
                ns.write_number(r, 14, option["offcut_length_mm"], f_num1)
                ns.write_number(r, 15, sheets, f_int)
                ns.write_string(r, 16, ", ".join(option["files"]), f_text)
                r += 1
        row = r + 2
        for group in groups:
            for option in group["options"]:
                for layout, name in zip(option["layouts"], option["files"]):
                    ns.write_string(row, 0, f'{option_title(group, option)}  ·  {name}  ·  used {float(layout.get("used_length_mm") or 0):,.0f} mm  ·  '
                                            f'yield {float(layout.get("used_yield_percent") or 0):.1f} % (used) / {float(layout["utilization_percent"]):.1f} % (full)', f_block)
                    height, diagram = _sheet_diagram(layout)
                    ns.set_row_pixels(row + 1, int(height) + 8)
                    _insert_image(ns, row + 1, 0, name, diagram)
                    row += 3
        ns.set_landscape(); ns.fit_to_pages(1, 0)

        # ---------------- 3 Notes & Checks
        nt = book.add_worksheet("3 Notes & Checks")
        nt.set_column(0, 0, 26); nt.set_column(1, 1, 120)
        nt.write_row(0, 0, ["Item", "Note"], f_head)
        rows = [
            ("Nest method", "Shape nesting on the true outline (holes and cut-outs reused for smaller parts); every position checked on "
                            "the exact contours. Free rotation: " + (f"every {float(options['rotation_step']):g}° plus each part's edge angles."
                                                                     if options.get("free_rotation") else "0/90/180/270° only.")),
            ("Options", f"1 set on widths {', '.join(f'{w:g}' for w in options['one_set_widths'])} (length {float(options['one_set_length']):g}); "
                        f"most sets on {', '.join(f'{w:g}x{l:g}' for w, l in options['full_plates'])}; "
                        + (f"job quantity on {options['job_stock'][0]:g}x{options['job_stock'][1]:g}." if options.get("job_stock") else "no job-quantity nest.")),
            ("Spacing", f"Part clearance {float(options['spacing_mm']):g} mm, kerf {float(options['kerf_mm']):g} mm, edge margin {float(options['sheet_margin_mm']):g} mm."),
            ("Yield", "Yield (used L) = net part area ÷ (plate W × length used up to the last part + edge margin). Yield (full) = net part area ÷ full plate area × sheets."),
            ("Weights", f"Net area × thickness × density ({density:g} g/cm³, sheet 1 cell C3). Total qty = qty per set × sets to cut (cell C4)."),
            ("Layout DXF", "NEST_*.dxf: layers PLATE, PARTS, HOLES, TEXT; mm; curves as polylines within 0.05 mm."),
            ("Before cutting", "This quick nest used the drawing values as read or suggested, without the Review step. Check the "
                               "suggested values below, then re-check the final nest in the shop CAM software."),
        ]
        for drawing_id, items in (result.get("notes") or {}).items():
            name = drawings.get(drawing_id, {}).get("source_name") or drawing_id
            for note in items:
                rows.append(("Suggested: " + str(name)[:40], note.replace("Info: ", "")))
        for item in result.get("left_out") or []:
            rows.append(("Not nested: " + str(item.get("name"))[:40], str(item.get("reason"))))
        for group in result["groups"]:
            for item in group.get("excluded") or []:
                rows.append(("Not nested: " + str(item.get("name"))[:40], str(item.get("reason"))))
        for k, (item, note) in enumerate(rows, start=1):
            nt.write_string(k, 0, item, f_text)
            nt.write_string(k, 1, note, f_sugg if item.startswith("Suggested") else f_text)
    output.seek(0)
    return output
