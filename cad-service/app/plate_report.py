"""Plate report PDF in the layout of the cutting-machine reports the shop uses (one report per nested plate):

page 1   header (company, plate name, date), Plan information (job, programmer, customer, machine, process,
         process material), the nest picture with part IDs and the rapid-traverse path, scale, Plate information
         (material, thickness, plate dimension, min required plate dimension, plate weight X parts weight) and
         Production statistics (production time, cutting length, scrap rate, rapid traverse length, piercings);
page 2+  part table, 10 rows per page: ID, Picture, Item No. / Name, Quantity, Size, Weight, cutting time,
         cutting length, Customer.

Times are estimates from cutting speeds per thickness (NEST_CUT_SPEEDS) and a time per piercing
(NEST_PIERCE_SECONDS); the defaults were fitted to the shop's HPR130XD reports (5 / 8 / 10 mm mild steel)."""
import os
from datetime import datetime
from io import BytesIO
from math import hypot
from pathlib import PurePosixPath

from reportlab.lib.pagesizes import A4, landscape
from reportlab.pdfgen import canvas

from app.nesting_details import _part_facts, _rings, default_density

# mild steel, plasma, m/min (5, 8, 10 mm fitted to the shop's reports; the rest follow the usual HPR130 chart)
DEFAULT_SPEEDS = {1: 8.0, 2: 6.8, 3: 6.0, 4: 5.3, 5: 4.7, 6: 4.1, 8: 2.94, 10: 2.11, 12: 1.8, 16: 1.35, 20: 1.0,
                  25: 0.7, 32: 0.45, 40: 0.3}
GREY_PART, GREY_PLATE, LINE = (0.5, 0.5, 0.5), (0.85, 0.85, 0.85), (0.15, 0.15, 0.15)
PAGE_W, PAGE_H = landscape(A4)
MARGIN = 38
ROWS_PER_PAGE = 10


def _speeds():
    table = dict(DEFAULT_SPEEDS)
    for item in os.getenv("NEST_CUT_SPEEDS", "").replace(";", ",").split(","):
        if ":" in item:
            try:
                thickness, speed = item.split(":")
                if float(speed) > 0:
                    table[float(thickness)] = float(speed)
            except ValueError:
                continue
    return sorted(table.items())


def cut_speed(thickness):
    """m/min for a thickness, interpolated in the speed table."""
    table = _speeds()
    if thickness <= table[0][0]:
        return table[0][1]
    for (t0, s0), (t1, s1) in zip(table, table[1:]):
        if t0 <= thickness <= t1:
            return s0 + (s1 - s0) * (thickness - t0) / (t1 - t0)
    return table[-1][1]


def pierce_seconds():
    try:
        return max(0.0, float(os.getenv("NEST_PIERCE_SECONDS", "") or 14.5))
    except ValueError:
        return 14.5


def hms(seconds):
    seconds = int(round(seconds))
    return f"{seconds // 3600:02d}:{seconds % 3600 // 60:02d}:{seconds % 60:02d}"


def _start_points(part):
    """One pierce point per contour (holes first, outer last, as a cutter does)."""
    rings = _rings(part)
    return [ring[0] for kind, ring in rings if kind == "HOLES"] + [ring[0] for kind, ring in rings if kind != "HOLES"]


def rapid_path(parts):
    """Greedy nearest-neighbour order of the parts from the plate origin; returns (path points, length mm)."""
    remaining = list(range(len(parts)))
    starts = {i: _start_points(parts[i]) for i in remaining}
    position, path, length = (0.0, 0.0), [(0.0, 0.0)], 0.0
    while remaining:
        best = min(remaining, key=lambda i: hypot(starts[i][0][0] - position[0], starts[i][0][1] - position[1]) if starts[i] else 1e18)
        remaining.remove(best)
        for point in starts[best]:
            length += hypot(point[0] - position[0], point[1] - position[1])
            position = point
            path.append(point)
    return path, length


def plate_facts(layout, thickness, density):
    """Figures of one plate, the same way the shop's reports state them."""
    length, width = float(layout["sheet_length_mm"]), float(layout["sheet_width_mm"])
    parts = layout["parts"]
    xs = [p[0] for part in parts for g in part["geometry"] for p in g["outer"]]
    ys = [p[1] for part in parts for g in part["geometry"] for p in g["outer"]]
    margin = float(layout.get("sheet_margin_mm") or 0)
    need_l = min(length, (max(xs) if xs else 0) + margin)
    need_w = min(width, (max(ys) if ys else 0) + margin)
    rows, order = {}, []
    speed = cut_speed(thickness)
    for part in parts:
        key = part.get("drawing_id") or part.get("part_number")
        if key not in rows:
            cut, holes, _ = _part_facts(part)
            rows[key] = {"part": part, "count": 0, "cut_m": cut, "pierces": 1 + holes,
                         "weight": float(part["area_mm2"]) * thickness * density / 1e6,
                         "seconds": cut / speed * 60}
            order.append(key)
        rows[key]["count"] += 1
    items = [rows[k] for k in order]
    _, rapid = rapid_path(parts)
    pierces = sum(r["pierces"] * r["count"] for r in items)
    cut_m = sum(r["cut_m"] * r["count"] for r in items)
    parts_kg = sum(r["weight"] * r["count"] for r in items)
    plate_kg = length * width * thickness * density / 1e6
    need_kg = need_l * need_w * thickness * density / 1e6
    return {
        "items": items, "length": length, "width": width, "need_length": need_l, "need_width": need_w,
        "plate_kg": plate_kg, "parts_kg": parts_kg, "cut_m": cut_m, "rapid_m": rapid / 1000, "pierces": pierces,
        "scrap": max(0.0, (1 - parts_kg / need_kg) * 100) if need_kg else 0.0,
        "seconds": sum(r["seconds"] * r["count"] for r in items) + pierces * pierce_seconds(), "speed": speed,
    }


# ------------------------------------------------------------------------------------------------ drawing
def _header(pdf, title, company, stamp):
    pdf.setFillColorRGB(0.1, 0.24, 0.45)
    pdf.setFont("Helvetica-Bold", 15)
    pdf.drawString(MARGIN, PAGE_H - 52, (company or "CAD NESTING")[:34])
    pdf.setFillColorRGB(0.2, 0.3, 0.45)
    pdf.setFont("Helvetica", 9)
    pdf.drawString(MARGIN, PAGE_H - 64, "Nesting report")
    pdf.setFillColorRGB(0, 0, 0)
    pdf.setFont("Helvetica-Bold", 15)
    pdf.drawCentredString(PAGE_W / 2, PAGE_H - 55, title[:60])
    pdf.setFont("Helvetica", 8.5)
    pdf.drawRightString(PAGE_W - MARGIN, PAGE_H - 62, stamp)


def _footer(pdf, title, page, pages):
    pdf.setFont("Helvetica", 7.5)
    pdf.setFillColorRGB(0, 0, 0)
    pdf.drawString(MARGIN, 26, title[:80])
    pdf.drawRightString(PAGE_W - MARGIN, 26, f"{page}/{pages}")


def _bar(pdf, x, y, w, text, h=14):
    pdf.setFillColorRGB(0.83, 0.83, 0.83)
    pdf.setStrokeColorRGB(*LINE)
    pdf.setLineWidth(0.6)
    pdf.rect(x, y - h, w, h, stroke=1, fill=1)
    pdf.setFillColorRGB(0, 0, 0)
    pdf.setFont("Helvetica-Bold", 9)
    pdf.drawCentredString(x + w / 2, y - h + 4, text)
    return y - h


def _pairs(pdf, x, y, w, rows, value_x, size=8.2, step=11, bold_values=True, box=True, lines=False):
    height = step * len(rows) + 5
    if box:
        pdf.setStrokeColorRGB(*LINE)
        pdf.rect(x, y - height, w, height, stroke=1, fill=0)
    for i, (label, value) in enumerate(rows):
        base = y - 10 - i * step
        pdf.setFont("Helvetica" if not bold_values or lines else "Helvetica-Bold", size)
        pdf.drawString(x + 3, base, label)
        pdf.setFont("Helvetica-Bold" if bold_values else "Helvetica", size)
        pdf.drawString(x + value_x, base, str(value))
        if lines and i < len(rows) - 1:
            pdf.setStrokeColorRGB(*LINE)
            pdf.line(x, base - step + 7.5, x + w, base - step + 7.5)
    return y - height


def _nest_picture(pdf, layout, ids, box):
    """Plate (light grey), parts (grey, holes cut out), rapid-traverse path (thin) and part IDs."""
    x0, y0, bw, bh = box
    length, width = float(layout["sheet_length_mm"]), float(layout["sheet_width_mm"])
    scale = min((bw - 40) / length, (bh - 40) / width)
    ox, oy = x0 + (bw - length * scale) / 2, y0 + (bh - width * scale) / 2 + 6
    pdf.setLineWidth(0.5)
    pdf.setStrokeColorRGB(0.35, 0.35, 0.35)
    pdf.setFillColorRGB(*GREY_PLATE)
    pdf.rect(ox, oy, length * scale, width * scale, stroke=1, fill=1)
    for part in layout["parts"]:
        path = pdf.beginPath()
        for _, ring in _rings(part):
            path.moveTo(ox + ring[0][0] * scale, oy + ring[0][1] * scale)
            for px, py in ring[1:]:
                path.lineTo(ox + px * scale, oy + py * scale)
            path.close()
        pdf.setFillColorRGB(*GREY_PART)
        pdf.setStrokeColorRGB(0.25, 0.25, 0.25)
        pdf.setLineWidth(0.3)
        pdf.drawPath(path, stroke=1, fill=1, fillMode=0)
    path_points, _ = rapid_path(layout["parts"])
    pdf.setStrokeColorRGB(0.2, 0.2, 0.2)
    pdf.setLineWidth(0.25)
    for a, b in zip(path_points, path_points[1:]):
        pdf.line(ox + a[0] * scale, oy + a[1] * scale, ox + b[0] * scale, oy + b[1] * scale)
    from shapely.geometry import Polygon
    for part in layout["parts"]:
        shape = Polygon(part["geometry"][0]["outer"], part["geometry"][0].get("holes", []))
        anchor = shape.representative_point() if shape.is_valid and not shape.is_empty else shape.centroid
        key = part.get("drawing_id") or part.get("part_number")
        bx0, by0, bx1, by1 = shape.bounds
        size = max(5.0, min(8.0, min(bx1 - bx0, by1 - by0) * scale * 0.8))
        pdf.setFont("Helvetica", size)
        pdf.setFillColorRGB(0, 0, 0)
        pdf.drawCentredString(ox + anchor.x * scale, oy + anchor.y * scale - size / 3, str(ids.get(key, "")))
    pdf.setFont("Helvetica", 10)
    pdf.drawRightString(x0 + bw - 4, y0 + 5, f"1 : {1 / (scale / 72 * 25.4):.1f}")


def _thumbnail(pdf, part, x, y, w, h):
    from math import cos, radians, sin
    angle = -radians(float(part.get("rotation") or 0))          # as drawn, not as turned on the plate
    c, s = cos(angle), sin(angle)
    rings = [(kind, [(px * c - py * s, px * s + py * c) for px, py in ring]) for kind, ring in _rings(part)]
    points = [p for _, ring in rings for p in ring]
    if not points:
        return
    xs, ys = [p[0] for p in points], [p[1] for p in points]
    span_x, span_y = max(xs) - min(xs) or 1, max(ys) - min(ys) or 1
    scale = min((w - 8) / span_x, (h - 8) / span_y)
    ox = x + (w - span_x * scale) / 2 - min(xs) * scale
    oy = y + (h - span_y * scale) / 2 - min(ys) * scale
    pdf.setStrokeColorRGB(0.3, 0.3, 0.3)
    pdf.setLineWidth(0.4)
    for _, ring in rings:
        path = pdf.beginPath()
        path.moveTo(ox + ring[0][0] * scale, oy + ring[0][1] * scale)
        for px, py in ring[1:]:
            path.lineTo(ox + px * scale, oy + py * scale)
        path.close()
        pdf.drawPath(path, stroke=1, fill=0)


def _item_name(part, info):
    source = info.get("source_name") or part.get("source_name") or part.get("part_number") or "Part"
    name = PurePosixPath(str(source).replace("\\", "/")).stem
    qty = info.get("quantity")
    return f"{name}  qty;{qty}" if qty else name


COLUMNS = (("ID", 40), ("Picture", 60), ("Item No. / Name", 170), ("Quantity", 55), ("Size", 108),
           ("Weight", 68), ("cutting time", 68), ("cutting length", 60), ("Customer", 76))


def _table_page(pdf, rows, first_id, thickness, drawings, customer):
    widths = [w for _, w in COLUMNS]
    total = sum(widths)
    x = (PAGE_W - total) / 2
    top = PAGE_H - 72
    head, row_h = 14, 40
    pdf.setLineWidth(0.6)
    pdf.setStrokeColorRGB(*LINE)
    pdf.setFillColorRGB(0.83, 0.83, 0.83)
    pdf.rect(x, top - head, total, head, stroke=1, fill=1)
    pdf.setFillColorRGB(0, 0, 0)
    cx = x
    for (label, w) in COLUMNS:
        pdf.setFont("Helvetica-Bold", 8)
        pdf.drawCentredString(cx + w / 2, top - head + 4, label)
        pdf.line(cx, top, cx, top - head - row_h * len(rows))
        cx += w
    pdf.line(cx, top, cx, top - head - row_h * len(rows))
    for i, row in enumerate(rows):
        y = top - head - (i + 1) * row_h
        pdf.line(x, y, x + total, y)
        part = row["part"]
        info = drawings.get(part.get("drawing_id"), {})
        length = float(part.get("original_length_mm") or 0)
        width = float(part.get("original_width_mm") or 0)
        values = [str(first_id + i), None, _item_name(part, info), str(row["count"]),
                  f"{length:.0f} × {width:.0f} mm", f"{row['weight']:.3f} kg", hms(row["seconds"]),
                  f"{row['cut_m']:.3f}", customer or ""]
        cx = x
        for (label, w), value in zip(COLUMNS, values):
            if label == "Picture":
                _thumbnail(pdf, part, cx + 3, y + 3, w - 6, row_h - 6)
            elif value:
                size = 7.6
                while pdf.stringWidth(value, "Helvetica", size) > w - 6 and size > 5.4:
                    size -= 0.2
                pdf.setFont("Helvetica", size)
                pdf.drawCentredString(cx + w / 2, y + row_h / 2 - 3, value)
            cx += w


def plate_report(pdf, layout, title, job, material, thickness, drawings, programmer="", customer="", company="",
                 machine="", process="", stamp=None):
    """Draw one plate report (page 1 + part pages) on the canvas."""
    density = default_density(material)
    facts = plate_facts(layout, thickness, density)
    ids = {}
    for number, row in enumerate(facts["items"], start=1):
        ids[row["part"].get("drawing_id") or row["part"].get("part_number")] = number
    chunks = [facts["items"][i:i + ROWS_PER_PAGE] for i in range(0, len(facts["items"]), ROWS_PER_PAGE)]
    pages = 1 + len(chunks)
    stamp = stamp or datetime.now().strftime("%d-%m-%Y %H:%M")
    # page 1
    _header(pdf, title, company, stamp)
    left, width = MARGIN, PAGE_W - 2 * MARGIN
    y = _bar(pdf, left, PAGE_H - 74, width, "Plan information")
    half = width * 0.535
    plan_left = [("Job:", job or ""), ("Programmer:", programmer or ""), ("Customer:", customer or "")]
    plan_right = [("Machine:", machine or ""), ("Process:", process or ""), ("Process material:", material or "")]
    pdf.setFont("Helvetica-Bold", 8.2)
    bottom = _pairs(pdf, left, y, half, plan_left, 110)
    _pairs(pdf, left + half, y, width - half, plan_right, 120)
    picture_bottom = 168
    pdf.setStrokeColorRGB(*LINE)
    pdf.rect(left, picture_bottom, width, bottom - picture_bottom, stroke=1, fill=0)
    _nest_picture(pdf, layout, ids, (left, picture_bottom, width, bottom - picture_bottom))
    y = picture_bottom
    _bar(pdf, left, y, half, "Plate information")
    _bar(pdf, left + half, y, width - half, "Production statistics")
    plate_rows = [("Plate material:", material or ""), ("Thickness:", f"{thickness:.1f} mm"),
                  ("Plate dimension:", f"{facts['length']:.0f} × {facts['width']:.0f} mm"),
                  ("Min required plate dimension:", f"{facts['need_length']:.0f} × {facts['need_width']:.0f} mm"),
                  ("PlateWeightXPartsWeight", f"{facts['plate_kg']:.3f} X {facts['parts_kg']:.3f}")]
    stats_rows = [("Production time:", hms(facts["seconds"])), ("Cutting length:", f"{facts['cut_m']:.3f} m"),
                  (" Scrap rate", f"{facts['scrap']:.3f}"), ("Rapid traverse length:", f"{facts['rapid_m']:.3f} m"),
                  ("Number of piercings:", str(facts["pierces"]))]
    _pairs(pdf, left, y - 14, half, plate_rows, 170, size=8.4, step=17, lines=True)
    _pairs(pdf, left + half, y - 14, width - half, stats_rows, 160, size=8.4, step=17, lines=True)
    _footer(pdf, title, 1, pages)
    pdf.showPage()
    first = 1
    for page, chunk in enumerate(chunks, start=2):
        _header(pdf, title, company, stamp)
        _table_page(pdf, chunk, first, thickness, drawings, customer)
        _footer(pdf, title, page, pages)
        pdf.showPage()
        first += len(chunk)
    return facts


def quick_plate_reports(result, job_name, drawings, group=None, option=None, programmer="", customer=""):
    """PDF with one plate report per nested plate of the quick nest (all, one thickness, or one option)."""
    from app.nesting_details import _selected

    output = BytesIO()
    pdf = canvas.Canvas(output, pagesize=(PAGE_W, PAGE_H), pageCompression=1)
    pdf.setTitle(f"Nesting report {job_name}".strip())
    company = os.getenv("NESTING_COMPANY", "").strip()
    machine = os.getenv("NESTING_MACHINE", "").strip()
    process = os.getenv("NESTING_PROCESS", "").strip()
    stamp = datetime.now().strftime("%d-%m-%Y %H:%M")
    count = 0
    for entry, item in _selected(result, group, option):
        for layout, name in zip(item["layouts"], item["files"]):
            count += 1
            title = PurePosixPath(name).stem
            plate_report(pdf, layout, title, job_name, entry["material"], float(entry["thickness_mm"]), drawings,
                         programmer, customer, company, machine, process, stamp)
    if not count:
        raise ValueError("There are no nested plates to print.")
    pdf.save()
    output.seek(0)
    return output
