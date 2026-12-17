"""Part lists (XLSX / CSV) uploaded with the drawings: part no, rev, thickness, qty per set, material.

No extra package is needed: an .xlsx file is read straight from its XML parts."""
import csv
import io
import re
import zipfile
import xml.etree.ElementTree as ET
from pathlib import PurePosixPath

PARTLIST_EXTENSIONS = {".xlsx", ".xlsm", ".csv"}
MAX_PART_BYTES = 30 * 1024 * 1024
NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
      "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
      "p": "http://schemas.openxmlformats.org/package/2006/relationships"}

# header text (letters and digits only, upper case) -> column meaning; first match wins per column
HEADERS = {
    "part": ("CHILDPARTNO", "CHILDPARTNUMBER", "PARTNO", "PARTNUMBER", "PARTNOS", "PARTCODE", "PARTID", "DRGNO",
             "DRAWINGNO", "DRAWINGNUMBER", "DRGNUMBER", "COMPONENTNO", "COMPONENTNUMBER", "ITEMCODE", "MATERIALCODE"),
    "rev": ("REV", "REVNO", "REVISION", "REVISIONNO", "DRGREV", "DRAWINGREV", "REVLEVEL"),
    "thk": ("THK", "THKMM", "THICKNESS", "THICKNESSMM", "PLATETHK", "PLATETHICKNESS", "SHEETTHK", "TMM", "THKINMM"),
    "qty_set": ("QTYSET", "QTYPERSET", "QTYASSY", "QTYPERASSY", "QTYPERASSEMBLY", "QTYMC", "QTYPERMC", "QTYUNIT",
                "QTYPERUNIT", "NOSSET", "NOSPERSET", "SETQTY"),
    "qty": ("QTY", "QUANTITY", "NOS", "REQDQTY", "REQQTY", "QTYNOS", "NOOFF", "NUMBEROFF"),
    "material": ("MATERIAL", "MATERIALGRADE", "MATL", "GRADE", "MOC", "MATERIALSPEC", "SPEC"),
    "description": ("DESCRIPTION", "PARTDESCRIPTION", "PARTNAME", "NAME", "DESC", "COMPONENTNAME", "ITEMDESCRIPTION"),
}
THK_TEXT = re.compile(r"(?:\bPL(?:ATE)?\s*|\bT\s*=?\s*)?(\d+(?:[.,]\d+)?)\s*(?:MM\s*)?(?:THK|THICK)\b|\bPL(?:ATE)?\s*(\d+(?:[.,]\d+)?)\b"
                      r"|\b(?:THK|THICKNESS)\s*[:=-]?\s*(\d+(?:[.,]\d+)?)", re.I)
NUMBER = re.compile(r"-?\d+(?:[.,]\d+)?")


def _key(text):
    return re.sub(r"[^A-Z0-9]", "", str(text or "").upper())


def _col_index(ref):
    letters = re.match(r"[A-Z]+", ref).group(0)
    index = 0
    for ch in letters:
        index = index * 26 + ord(ch) - 64
    return index - 1


def _read_xml(archive, name):
    info = archive.getinfo(name)
    if info.file_size > MAX_PART_BYTES:
        raise ValueError(f"{name} is too large to read.")
    return ET.fromstring(archive.read(info))


def xlsx_sheets(data):
    """[(sheet name, [[cell values]])] for every worksheet."""
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        names = set(archive.namelist())
        shared = []
        if "xl/sharedStrings.xml" in names:
            for item in _read_xml(archive, "xl/sharedStrings.xml").findall("m:si", NS):
                shared.append("".join(t.text or "" for t in item.iter(f"{{{NS['m']}}}t")))
        book = _read_xml(archive, "xl/workbook.xml")
        rels = {rel.get("Id"): rel.get("Target") for rel in _read_xml(archive, "xl/_rels/workbook.xml.rels").findall("p:Relationship", NS)}
        sheets = []
        for sheet in book.findall("m:sheets/m:sheet", NS):
            target = rels.get(sheet.get(f"{{{NS['r']}}}id"), "")
            path = target.lstrip("/") if target.startswith("/") else f"xl/{target}"
            path = str(PurePosixPath(path))
            if path not in names:
                continue
            rows = []
            for row in _read_xml(archive, path).iter(f"{{{NS['m']}}}row"):
                values = {}
                for cell in row.findall("m:c", NS):
                    kind, raw = cell.get("t"), cell.find("m:v", NS)
                    if kind == "s" and raw is not None:
                        value = shared[int(raw.text)] if raw.text and int(raw.text) < len(shared) else ""
                    elif kind == "inlineStr":
                        value = "".join(t.text or "" for t in cell.iter(f"{{{NS['m']}}}t"))
                    elif raw is None or raw.text is None:
                        value = None
                    elif kind in ("str", "e"):
                        value = raw.text
                    elif kind == "b":
                        value = raw.text == "1"
                    else:
                        try:
                            number = float(raw.text)
                            value = int(number) if number.is_integer() else number
                        except ValueError:
                            value = raw.text
                    ref = cell.get("r")
                    values[_col_index(ref) if ref else len(values)] = value
                index = int(row.get("r") or len(rows) + 1)
                while len(rows) < index - 1:
                    rows.append([])
                rows.append([values.get(i) for i in range(max(values) + 1)] if values else [])
            sheets.append((sheet.get("name") or "Sheet", rows))
        return sheets


def csv_sheets(data):
    text = data.decode("utf-8-sig", errors="replace")
    dialect = csv.Sniffer().sniff(text[:4096], delimiters=",;\t") if text.strip() else csv.excel
    return [("CSV", [row for row in csv.reader(io.StringIO(text), dialect)])]


def _columns(row):
    found = {}
    for index, cell in enumerate(row):
        key = _key(cell)
        if not key or len(key) > 40:
            continue
        for meaning, names in HEADERS.items():
            if meaning not in found and key in names:
                found[meaning] = index
                break
    return found


def _number(value):
    """12, 12.0, "12", "12 mm", "4 NOS" -> number; text like "16 THK X 120" -> None (read by thickness_from_text)."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    match = re.fullmatch(r"\s*(\d+(?:[.,]\d+)?)\s*(?:MM|NOS?\.?|THK|PCS|PC|SETS?)?\s*", str(value).upper())
    return float(match.group(1).replace(",", ".")) if match else None


def thickness_from_text(text):
    match = THK_TEXT.search(str(text or ""))
    if not match:
        return None
    value = next(group for group in match.groups() if group)
    return float(value.replace(",", "."))


def _text(value):
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return str(value).strip()


def normalize_rev(value):
    text = _text(value).upper()
    text = re.sub(r"^(?:REV(?:ISION)?\.?\s*(?:NO\.?)?\s*[:\-]?\s*)", "", text).strip()
    if not text or text in ("-", "—", "NA", "N/A", "NIL"):
        return None
    if text.isdigit():
        return str(int(text))
    return text[:8]


def parse_partlist(name, data):
    """{"file", "sheet", "rows": [{"row", "part", "rev", "thk", "qty", "material", "description"}], "error"}"""
    suffix = PurePosixPath(name).suffix.lower()
    try:
        sheets = csv_sheets(data) if suffix == ".csv" else xlsx_sheets(data)
    except (zipfile.BadZipFile, KeyError, ET.ParseError, ValueError, csv.Error) as exc:
        return {"file": name, "sheet": None, "rows": [], "error": f"Could not read the part list: {exc}"}
    best = None
    for sheet_name, rows in sheets:
        for index, row in enumerate(rows[:40]):
            columns = _columns(row)
            if "part" in columns and ({"thk", "qty", "qty_set", "rev"} & set(columns)):
                score = len(columns)
                if best is None or score > best[0]:
                    best = score, sheet_name, rows, index, columns
                break
    if best is None:
        return {"file": name, "sheet": None, "rows": [],
                "error": "No header row with a Part No column and a Thk / Qty / Rev column was found."}
    _, sheet_name, rows, header_index, columns = best
    qty_column = columns.get("qty_set", columns.get("qty"))
    out = []
    blank = 0
    for offset, row in enumerate(rows[header_index + 1:], start=header_index + 2):
        cell = lambda meaning: row[columns[meaning]] if meaning in columns and columns[meaning] < len(row) else None  # noqa: E731
        part = _text(cell("part"))
        if not part:
            blank += 1
            if blank >= 20:
                break
            continue
        blank = 0
        if _key(part) in HEADERS["part"]:
            continue
        description = _text(cell("description"))
        thickness = _number(cell("thk"))
        if thickness is None:
            thickness = thickness_from_text(cell("thk")) or thickness_from_text(description)
        quantity = _number(row[qty_column]) if qty_column is not None and qty_column < len(row) else None
        out.append({
            "row": offset, "part": part[:120], "rev": normalize_rev(cell("rev")),
            "thk": thickness if thickness and 0 < thickness < 1000 else None,
            "qty": int(round(quantity)) if quantity and quantity > 0 else None,
            "material": _text(cell("material"))[:120] or None, "description": description[:200] or None,
        })
    return {"file": name, "sheet": sheet_name, "rows": out, "error": None if out else "The part list has no part rows."}


def part_key(text):
    """Comparable part number: TC082-001-036-001-DXF-REV-1.DXF and tc082-001-036-001 match."""
    stem = re.sub(r"\.(dxf|dwg|pdf|step|stp|xlsx|csv)$", "", _text(text), flags=re.I).upper()
    stem = re.sub(r"[-_ ]+REV(?:ISION)?[-_ ]*[A-Z0-9]{1,3}$", "", stem)
    stem = re.sub(r"[-_ ]+(?:DXF|DWG|PDF)$", "", stem)
    stem = re.sub(r"(?:[-_ ]+(?:\d+(?:[.,]\d+)?\s*MM|T\d+(?:[.,]\d+)?|\d+\s*(?:NOS|PCS|PC)|QTY[-_ ]*\d+|X\d+))+$", "", stem)
    return re.sub(r"[^A-Z0-9]", "", stem)
