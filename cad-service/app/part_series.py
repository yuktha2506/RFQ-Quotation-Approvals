"""Resolve assembly demand from BOMs, with a series fallback for legacy jobs."""
from collections import defaultdict
from graphlib import TopologicalSorter, CycleError
import re
from pathlib import PurePosixPath

from app.job_metadata import ASSEMBLY_REFERENCE_FLAG, drawing_folder, drawing_identity, normalize_part, profile_key

SEPARATORS = "-._ /"
NOT_IN_SERIES_REASON = "Part number is not in the series of the main part number {main}."
NOT_IN_BOM_REASON = "Not listed in the bill of materials of the main drawing {main}."
BOM_QUANTITY_FLAG = "Quantity per assembly read from "


def _normalise(value):
    return re.sub(r"\s+", "", str(value or "")).upper()


def part_key(part_number, source_name):
    """The part number used for series matching: the edited/extracted one, else the one in the file name."""
    return _normalise(part_number) or drawing_identity(source_name)[0]


def in_series(part, main):
    """True when ``part`` is the main part number itself or a number that extends it (``MAIN-001``, ``MAIN.2``)."""
    part, main = _normalise(part), _normalise(main)
    if not part or not main:
        return False
    return part == main or (part.startswith(main) and part[len(main)] in SEPARATORS)


def detect_main_part_number(items):
    """Pick the main part number from the uploaded drawings, or None when it cannot be told.

    Candidates are the assembly drawings (PDFs with a bill of materials) and the names of the folders the
    drawings sit in. The candidate that has the most other part numbers in its series wins, and the shortest
    one wins a tie so a top-level assembly beats its sub-assemblies.
    ``items`` are dicts with ``part_number``, ``source_name`` and ``review_flags``.
    """
    candidates = set()
    for item in items:
        if ASSEMBLY_REFERENCE_FLAG in (item.get("review_flags") or []):
            candidates.add(part_key(item.get("part_number"), item["source_name"]))
        for folder in PurePosixPath(item["source_name"].replace("\\", "/")).parent.parts:
            name = drawing_identity(folder)[0]
            if name:
                candidates.add(_normalise(name))
    keys = [part_key(item.get("part_number"), item["source_name"]) for item in items]
    best = None
    for candidate in sorted(candidates):
        members = sum(1 for key in set(keys) if key != candidate and in_series(key, candidate))
        if members and (best is None or (members, -len(candidate)) > (best[0], -len(best[1]))):
            best = (members, candidate)
    return best[1] if best else None


def _bom_source(item):
    """Identity of the assembly drawing whose bill of materials supplied this drawing's quantity, or None."""
    for flag in item.get("review_flags") or []:
        if str(flag).startswith(BOM_QUANTITY_FLAG):
            return drawing_identity(str(flag)[len(BOM_QUANTITY_FLAG):].rstrip(". "))[0]
    return None


def _main_folder(source):
    return any(normalize_part(folder) in {"MAINDRAWING", "MAINDRAWINGS"}
               for folder in PurePosixPath(drawing_folder(source)).parts)


def _source_rank(source):
    part, revision = profile_key(source)
    local = part == profile_key(drawing_folder(source))[0]
    revision = revision or ""
    return (_main_folder(source), revision.isdigit(), int(revision) if revision.isdigit() else revision,
            local, source.casefold())


def resolve_bom(rows, main=None):
    """Expand one copy of each root assembly. A repeated file is not another assembly order."""
    by_file = defaultdict(list)
    for row in rows:
        by_file[row["source"]].append(row)
    sources = {profile_key(name)[0]: name for name in sorted(by_file, key=_source_rank)}
    children = {key: by_file[name] for key, name in sources.items()}
    if main:
        roots = {normalize_part(main)} & sources.keys()
    else:
        marked = {key for key, name in sources.items() if _main_folder(name)}
        local = {key for key, name in sources.items() if key == profile_key(drawing_folder(name))[0]}
        candidates = marked or local or set(sources)
        # An unrelated reference assembly may also list a main drawing.
        referenced = {normalize_part(row["part"]) for key in candidates for row in children[key]}
        roots = candidates - referenced
        roots = roots or candidates
    graph = TopologicalSorter()
    pending = list(sorted(roots))
    seen = set()
    while pending:
        parent = pending.pop()
        if parent in seen:
            continue
        seen.add(parent)
        graph.add(parent)
        for row in children[parent]:
            child = normalize_part(row["part"])
            if child in children:
                graph.add(child, parent)
                pending.append(child)
    try:
        order = list(graph.static_order())
    except CycleError as exc:
        raise ValueError("Circular assembly references in the bill of materials.") from exc

    demand = defaultdict(int, {root: 1 for root in roots})
    required = {}
    for parent in order:
        for row in children[parent]:
            key = normalize_part(row["part"])
            quantity = row.get("quantity")
            if quantity and demand[parent] is not None and demand[key] is not None:
                demand[key] += demand[parent] * quantity
            else:
                demand[key] = None
            entry = required.setdefault(key, dict(part=row["part"], sources=set(), thicknesses=set(), revisions=set()))
            entry["sources"].add(row["source"])
            entry["quantity"] = demand[key]
            if row.get("revision") is not None:
                entry["revisions"].add(str(row["revision"]).upper())
            if row.get("thickness_mm"):
                entry["thicknesses"].add(row["thickness_mm"])
    label = ", ".join(sorted(drawing_identity(sources[key])[0] for key in roots))
    return label, required


def bom_key(item, required):
    # A title block may contain a parent number. Match a whole filename first.
    key = profile_key(item["source_name"])[0]
    if key in required:
        return key
    return normalize_part(item.get("part_number")) or key


def series_exclusions(items, main_part_number=None, bom_rows=None, *, resolved=None):
    """Prefer filename matches against the selected assemblies, falling back to the series."""
    explicit = _normalise(main_part_number)
    if bom_rows:
        label, required = resolved or resolve_bom(bom_rows, explicit)
        if required:
            reason = NOT_IN_BOM_REASON.format(main=label)
            return label, {item["id"]: reason for item in items
                           if bom_key(item, required) not in required
                           and ASSEMBLY_REFERENCE_FLAG not in (item.get("review_flags") or [])}
    main = explicit or detect_main_part_number(items)
    if not main:
        return None, {}
    sources = {item["id"]: _bom_source(item) for item in items}
    if not explicit and any(sources.values()):
        # Prefer the main drawing's own list; accept any assembly's list if its name does not match.
        listed = {i for i, source in sources.items() if source == main} or {i for i, source in sources.items() if source}
        listed |= {item["id"] for item in items if ASSEMBLY_REFERENCE_FLAG in (item.get("review_flags") or [])}
        reason = NOT_IN_BOM_REASON.format(main=main)
        return main, {item["id"]: reason for item in items if item["id"] not in listed}
    reason = NOT_IN_SERIES_REASON.format(main=main)
    return main, {
        item["id"]: reason for item in items
        if not in_series(part_key(item.get("part_number"), item["source_name"]), main)
    }


def missing_bom_parts(items, bom_rows, main):
    """Parts the main drawing lists that have no drawing file in the ZIP: ``[(part number, quantity)]``."""
    _, required = resolve_bom(bom_rows, main if main and "," not in main else None)
    have = {bom_key(item, required) for item in items}
    return sorted((row["part"], row["quantity"]) for key, row in required.items() if key not in have)
