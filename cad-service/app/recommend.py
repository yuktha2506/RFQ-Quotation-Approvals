"""Recommended values for drawing details that neither the drawing text nor a BOM / reference PDF supplied.

Runs at the end of processing, after refresh_job_metadata, and fills only empty fields:
  scale      DXF without usable units: the unit that gives a normal part size (1 mm per unit first, then inch, cm, m).
  thickness  from the file name: 10MM, 10 MM, T10, THK10, 10THK, PL10, PLT-10 ...
  material   from the file name (IS 2062, E250, S355, SS304, A36, EN8, HARDOX, AL5052 ...), otherwise the material
             most used on the other drawings of the same job, otherwise the material most often confirmed on earlier
             jobs for the same thickness (or overall), otherwise DEFAULT_MATERIAL from .env, otherwise the standard
             grade: IS 2062 E250 (CRCA below 3 mm).
  quantity   from the file name (2NOS, QTY-2, 2PCS, X2), 1 for nest / layout files, otherwise 1.
Every value written gets a note saying where it came from. Thickness, material and quantity notes are
informational; a suggested scale must still be verified (it is a review flag), as before.
Everything stays editable on the review screen.
"""
import re
from collections import Counter
from pathlib import PurePosixPath

from app.config import DEFAULT_MATERIAL
from app.db import SessionLocal
from app.models import Drawing, NestingRun

HEADER_FACTORS = {"in": 25.4, "ft": 304.8, "mm": 1.0, "cm": 10.0, "m": 1000.0, "yd": 914.4, "um": 0.001, "dm": 100.0}

PLAUSIBLE_MM = (0.5, 30000.0)          # longest side of a nested part / plate
SCALE_CANDIDATES = ((1.0, "1 mm per unit (millimetres)"), (25.4, "25.4 mm per unit (inches)"),
                    (10.0, "10 mm per unit (centimetres)"), (1000.0, "1000 mm per unit (metres)"))
SUGGESTED_SCALE = "Scale suggested:"

_N = r"(\d{1,3}(?:[.,]\d{1,2})?)"
THICKNESS_PATTERNS = (
    re.compile(r"(?<![A-Z0-9.])" + _N + r"\s*MM(?![A-Z])"),                  # 10MM, 10 MM, 12.5MM
    re.compile(r"(?<![A-Z0-9])(?:THK|THICK|T)[\s_-]*" + _N + r"(?![\d.])"),   # THK10, T10, T-10
    re.compile(r"(?<![A-Z0-9.])" + _N + r"[\s_-]*(?:THK|THICK|T)(?![A-Z0-9])"),  # 10THK, 10T, 10_THK
    re.compile(r"(?<![A-Z0-9])(?:PL|PLT|PLATE)[\s_-]*" + _N + r"(?![\d.])"),  # PL10, PLT-10, PLATE 10
)
MATERIAL_PATTERNS = (
    (re.compile(r"IS[\s_-]*2062[\s_-]*(E[\s_-]*\d{3}[\s_-]*(?:BR|B0|C|A)?)?"), lambda m: "IS 2062" + (" " + re.sub(r"[\s_-]+", "", m.group(1)) if m.group(1) else "")),
    (re.compile(r"(?<![A-Z0-9])E[\s_-]?(250|350|410|450)(?:[\s_-]?(BR|B0|C|A))?(?![0-9])"), lambda m: "IS 2062 E" + m.group(1) + (" " + m.group(2) if m.group(2) else "")),
    (re.compile(r"(?<![A-Z0-9])S[\s_-]?(235|275|355|460)(JR|J0|J2|K2)?(?![0-9])"), lambda m: "S" + m.group(1) + (m.group(2) or "")),
    (re.compile(r"(?<![A-Z0-9])(?:SS|AISI)[\s_-]?(304L?|316L?|310S?|410|430|202)(?![0-9])"), lambda m: "SS " + m.group(1)),
    (re.compile(r"(?<![A-Z0-9])SA[\s_-]?516[\s_-]?(?:GR[\s_-]?)?(60|70)?(?![0-9])"), lambda m: "SA 516" + (" Gr " + m.group(1) if m.group(1) else "")),
    (re.compile(r"(?<![A-Z0-9])A[\s_-]?36(?![0-9])"), lambda m: "ASTM A36"),
    (re.compile(r"(?<![A-Z0-9])EN[\s_-]?(8|9|19|24|31|353)(?![0-9])"), lambda m: "EN" + m.group(1)),
    (re.compile(r"(?<![A-Z0-9])HARDOX[\s_-]?(400|450|500|550|600)?(?![0-9])"), lambda m: "HARDOX" + (" " + m.group(1) if m.group(1) else "")),
    (re.compile(r"(?<![A-Z0-9])(?:AL|ALU|ALUMINIUM)[\s_-]?(1100|5052|5083|6061|6063|6082)(?![0-9])"), lambda m: "AL " + m.group(1)),
    (re.compile(r"(?<![A-Z0-9])(CRCA|HRPO|HRC|GI|MS)(?![A-Z0-9])"), lambda m: {"MS": "MS (mild steel)"}.get(m.group(1), m.group(1))),
)
QUANTITY_PATTERNS = (
    re.compile(r"(?<![A-Z0-9.])(\d{1,4})[\s_-]*(?:NOS|NO'S|PCS|PC|QTY)(?![A-Z])"),   # 2NOS, 4 PCS
    re.compile(r"(?<![A-Z0-9])QTY[\s_.-]*(\d{1,4})(?![\d.])"),                       # QTY-2, QTY 4
    re.compile(r"(?<![A-Z0-9])X[\s_-]?(\d{1,3})(?![\d.A-Z])"),                       # _X2, -X 4
)
LAYOUT_NAME = re.compile(r"^(?:NEST|NESTING|LAYOUT|SHEET)(?![A-Z])")


SUGGESTION_NOTES = {"material": "Info: Material ", "thickness_mm": "Info: Thickness ", "quantity": "Info: Quantity ",
                    "scale_mm_per_unit": SUGGESTED_SCALE}


def is_suggested(drawing, field):
    """True when the field's value was only recommended (not read from the drawing, a BOM or typed by hand)."""
    prefix = SUGGESTION_NOTES[field]
    return any(flag.startswith(prefix) and "suggested" in flag for flag in (getattr(drawing, "review_flags", None) or []))


def _stem(source_name):
    return PurePosixPath(str(source_name).replace("\\", "/")).stem.upper()


def _number(text):
    return float(text.replace(",", "."))


def thickness_from_name(source_name):
    stem = _stem(source_name)
    found = set()
    for pattern in THICKNESS_PATTERNS:
        for match in pattern.finditer(stem):
            value = _number(match.group(1))
            if 0.3 <= value <= 150:
                found.add(round(value, 2))
    return found.pop() if len(found) == 1 else None


def material_from_name(source_name):
    stem = _stem(source_name)
    for pattern, label in MATERIAL_PATTERNS:
        match = pattern.search(stem)
        if match:
            return label(match).strip()
    return None


def quantity_from_name(source_name):
    stem = _stem(source_name)
    found = {int(m.group(1)) for pattern in QUANTITY_PATTERNS for m in pattern.finditer(stem) if 0 < int(m.group(1)) <= 9999}
    if len(found) == 1:
        return found.pop(), "the file name"
    if not found and LAYOUT_NAME.match(stem):
        return 1, "the file name (a nest / layout file is one piece)"
    return None


def plausible(length_mm, width_mm):
    longest = max(length_mm or 0, width_mm or 0)
    return PLAUSIBLE_MM[0] <= longest <= PLAUSIBLE_MM[1]


def scale_for(raw_length, raw_width):
    for factor, label in SCALE_CANDIDATES:
        if plausible(raw_length * factor, raw_width * factor):
            return factor, label
    return None


def _raw_size(geometry):
    points = [point for item in geometry or [] for point in item.get("outer", [])]
    if not points:
        return None
    xs, ys = [p[0] for p in points], [p[1] for p in points]
    return max(xs) - min(xs), max(ys) - min(ys)


def _confirmed_materials(db, job_id, limit=5000):
    """{thickness: Counter(material)} and {None: Counter(material)} from drawings people confirmed on other jobs."""
    rows = (db.query(Drawing.material, Drawing.thickness_mm)
            .filter(Drawing.job_id != job_id, Drawing.review_confirmed.is_(True), Drawing.material.isnot(None))
            .order_by(Drawing.updated_at.desc()).limit(limit).all())
    result = {None: Counter()}
    for material, thickness in rows:
        if not (material or "").strip():
            continue
        result[None][material] += 1
        if thickness:
            result.setdefault(round(thickness, 2), Counter())[material] += 1
    return result


def recommend_all_jobs(session_factory=None):
    """Fill missing details of every finished job (used at service start, so jobs processed before this
    feature existed get their recommendations too). Idempotent: filled fields are not touched again."""
    from app.models import Job
    with (session_factory or SessionLocal)() as db:
        job_ids = [row[0] for row in db.query(Job.id).filter(Job.status.in_(("complete", "complete_with_errors"))).all()]
    total = Counter()
    for job_id in job_ids:
        total.update(recommend_missing(job_id, session_factory))
    return dict(total)


def recommend_missing(job_id, session_factory=None):
    """Fill empty material / thickness / quantity / scale with recommended values. Returns counts.
    session_factory: the caller's database session factory (processing passes its own)."""
    counts = Counter()
    with (session_factory or SessionLocal).begin() as db:
        drawings = db.query(Drawing).filter(Drawing.job_id == job_id, Drawing.status.in_(("processed", "review"))).all()
        materials = Counter(d.material for d in drawings if d.material)
        common = materials.most_common(1)[0] if materials else None
        history = None                       # materials people confirmed on earlier jobs (loaded only when needed)
        for drawing in drawings:
            if drawing.review_confirmed:
                continue                       # already checked by a person: leave it as it is
            notes = list(drawing.review_flags or [])
            name = PurePosixPath(drawing.source_name.replace("\\", "/")).name
            if drawing.thickness_mm is None:
                value = thickness_from_name(drawing.source_name)
                if value is not None:
                    drawing.thickness_mm = value
                    notes.append(f"Info: Thickness {value:g} mm suggested from the file name {name}; change it if needed.")
                    counts["thickness"] += 1
            if not drawing.material:
                value = material_from_name(drawing.source_name)
                if value:
                    drawing.material = value
                    notes.append(f"Info: Material {value} suggested from the file name {name}; change it if needed.")
                    counts["material"] += 1
                elif common:
                    drawing.material = common[0]
                    others = common[1]
                    notes.append(f"Info: Material {common[0]} suggested: it is used on {others} other drawing"
                                 f"{'s' if others != 1 else ''} of this job; change it if needed.")
                    counts["material_job"] += 1
                else:
                    if history is None:
                        history = _confirmed_materials(db, job_id)
                    by_thickness = history.get(round(drawing.thickness_mm, 2)) if drawing.thickness_mm else None
                    pick = (by_thickness or history.get(None) or Counter()).most_common(1)
                    if pick:
                        value, uses = pick[0]
                        drawing.material = value
                        where = f"for {drawing.thickness_mm:g} mm plate " if by_thickness else ""
                        notes.append(f"Info: Material {value} suggested: confirmed {where}on {uses} drawing"
                                     f"{'s' if uses != 1 else ''} of earlier jobs; change it if needed.")
                        counts["material_history"] += 1
                    else:
                        # nothing to learn from yet: the configured default, else the standard grade
                        thin = drawing.thickness_mm is not None and drawing.thickness_mm < 3
                        value = DEFAULT_MATERIAL or ("CRCA" if thin else "IS 2062 E250")
                        drawing.material = value
                        why = "the default material set in .env" if DEFAULT_MATERIAL else (
                            "the standard grade for sheet below 3 mm" if thin else "the standard plate grade")
                        notes.append(f"Info: Material {value} suggested: {why}; change it if needed "
                                     "(DEFAULT_MATERIAL in cad-service\\.env sets this default).")
                        counts["material_default"] += 1
            if drawing.quantity is None:
                found = quantity_from_name(drawing.source_name)
                if found:
                    drawing.quantity = found[0]
                    notes.append(f"Info: Quantity {found[0]} suggested from {found[1]}; change it if needed.")
                else:
                    drawing.quantity = 1
                    notes.append("Info: Quantity 1 suggested (not stated on the drawing or in a BOM); "
                                 "change it to the number needed.")
                counts["quantity"] += 1
            header = HEADER_FACTORS.get(drawing.units or "")
            size = _raw_size(drawing.geometry) if drawing.geometry else None
            if (drawing.scale_mm_per_unit is not None and header and drawing.scale_mm_per_unit == header and size
                    and not plausible(size[0] * header, size[1] * header)):
                # scale taken from an impossible unit header (e.g. metres for mm values) in an earlier version
                notes.append(f"DXF drawing units are missing or unsupported; the file states {drawing.units}, but the "
                             f"outline would then be {max(size) * header / 1000:,.1f} m long.")
                drawing.scale_mm_per_unit = None
                drawing.length_mm = drawing.width_mm = None
                counts["scale_header_fixed"] += 1
            if drawing.scale_mm_per_unit is None and drawing.units != "pdf_pt" and drawing.geometry:
                size = _raw_size(drawing.geometry)
                found = scale_for(*size) if size else None
                if found:
                    factor, label = found
                    drawing.scale_mm_per_unit = factor
                    drawing.length_mm, drawing.width_mm = size[0] * factor, size[1] * factor
                    notes.append(f"{SUGGESTED_SCALE} {label}, which makes the outline "
                                 f"{size[0] * factor:,.0f} × {size[1] * factor:,.0f} mm. Check it against the drawing "
                                 "and tick 'I verified the outline and scale'.")
                    counts["scale"] += 1
            if notes != (drawing.review_flags or []):
                drawing.review_flags = notes
        if counts:
            db.query(NestingRun).filter(NestingRun.job_id == job_id, NestingRun.status == "complete").update(
                {"status": "stale"}, synchronize_session=False)
    return dict(counts)
