"""Revision (Rev No) printed in a drawing's title block, for PDF and DXF drawings."""
import io
import math
import re

from app.partlist import normalize_rev

LABEL = re.compile(r"^(?:REV(?:ISION)?|REV\.|REVN)(?:\.?\s*NO\.?)?[:.]?$", re.I)
INLINE = re.compile(r"^(?:REV(?:ISION)?\.?)\s*(?:NO\.?)?\s*[:=\-]\s*([A-Z0-9]{1,3})$", re.I)
VALUE = re.compile(r"^[A-Z]{1,2}$|^\d{1,3}$|^[A-Z]\d{1,2}$|^\d{1,2}[A-Z]$", re.I)
SKIP = {"NO", "NO.", ":", "-", "#", "NO:", "LEVEL"}
NOT_VALUE = {"BY", "DATE", "DESC", "ZONE", "ECN", "ECO", "APP", "CHK", "DRN", "SH", "OF", "NO", "MM", "KG", "A3", "A4",
             "A2", "A1", "A0", "QTY", "THK", "SIZE", "PL"}


def _pick(candidates):
    """Best (score, value): title-block value right of the label beats a revision-table column."""
    candidates = [c for c in candidates if c[1]]
    return max(candidates, key=lambda c: c[0])[1] if candidates else None


def pdf_revision(data):
    import pymupdf

    with pymupdf.open(stream=data, filetype="pdf") as document:
        if not document.page_count:
            return None
        page = document[0]
        width, height = page.rect.width, page.rect.height
        words = [w for w in page.get_text("words") if w[4].strip()]
    candidates = []
    for index, (x0, y0, x1, y1, text, *_rest) in enumerate(words):
        lower_right = (x0 > width * 0.45) + (y0 > height * 0.6)
        inline = INLINE.match(text)
        if inline:
            candidates.append((2 + lower_right, normalize_rev(inline.group(1))))
            continue
        label = text.upper()
        if not LABEL.match(label):
            continue
        if label in ("REV", "REV.", "REVISION") and index + 1 < len(words) and words[index + 1][4].upper().rstrip(".:") == "NO" \
                and abs(words[index + 1][1] - y0) < (y1 - y0) * 0.6:
            x1 = words[index + 1][2]
        line = (y0 + y1) / 2
        size = max(y1 - y0, 4)
        right = sorted((w for w in words if abs((w[1] + w[3]) / 2 - line) < size * 0.6 and 0 <= w[0] - x1 < size * 25),
                       key=lambda w: w[0])
        right = [w for w in right if w[4].upper() not in SKIP]
        if right and VALUE.match(right[0][4]) and right[0][4].upper() not in NOT_VALUE:
            candidates.append((3 + lower_right, normalize_rev(right[0][4])))
            continue
        # revision table: REV is a column header; the last entry is the current revision
        below = sorted((w for w in words if 0 < w[1] - y1 < size * 12 and x0 - size < (w[0] + w[2]) / 2 < x1 + size),
                       key=lambda w: (w[1], w[0]))
        column = []
        for word in below:
            if not VALUE.match(word[4]) or word[4].upper() in NOT_VALUE:
                break
            column.append(word[4])
        if column:
            candidates.append((1 + lower_right * 0.5, normalize_rev(column[-1])))
    return _pick(candidates)


def _dxf_texts(doc):
    for layout in doc.layouts:
        for entity in layout:
            kind = entity.dxftype()
            if kind == "INSERT":
                for attrib in entity.attribs:
                    yield "ATTRIB", attrib.dxf.tag, attrib.dxf.text, attrib.dxf.insert, attrib.dxf.get("height", 2.5)
                try:
                    for virtual in entity.virtual_entities():
                        if virtual.dxftype() in ("TEXT", "MTEXT", "ATTDEF"):
                            yield from _text_entity(virtual)
                except Exception:  # noqa: BLE001 - broken blocks just give no text
                    continue
            elif kind in ("TEXT", "MTEXT"):
                yield from _text_entity(entity)


def _text_entity(entity):
    try:
        if entity.dxftype() == "MTEXT":
            text, height = entity.plain_text(), entity.dxf.get("char_height", 2.5)
        elif entity.dxftype() == "ATTDEF":
            return
        else:
            text, height = entity.dxf.text, entity.dxf.get("height", 2.5)
        yield "TEXT", None, text, entity.dxf.insert, height
    except Exception:  # noqa: BLE001
        return


def dxf_revision(data):
    import ezdxf
    from ezdxf import recover

    try:
        doc = ezdxf.read(io.StringIO(data.decode("utf-8", errors="replace")))
    except Exception:  # noqa: BLE001 - damaged files: try the recover reader
        doc, _ = recover.read(io.BytesIO(data))
    texts = []
    candidates = []
    for kind, tag, text, insert, height in _dxf_texts(doc):
        text = str(text or "").strip()
        if not text:
            continue
        if kind == "ATTRIB" and tag and re.match(r"^(?:REV|REVISION|REV_?NO|DRG_?REV)$", tag, re.I):
            candidates.append((5, normalize_rev(text)))
            continue
        for line in text.splitlines():
            inline = INLINE.match(line.strip())
            if inline:
                candidates.append((3, normalize_rev(inline.group(1))))
        texts.append((text, float(insert[0]), float(insert[1]), float(height or 2.5)))
    for text, x, y, height in texts:
        if not LABEL.match(text.upper()):
            continue
        right = sorted((t for t in texts if abs(t[2] - y) < height * 0.8 and 0 < t[1] - x < height * 30
                        and t[0].upper() not in SKIP), key=lambda t: t[1] - x)
        if right and VALUE.match(right[0][0]) and right[0][0].upper() not in NOT_VALUE:
            candidates.append((4, normalize_rev(right[0][0])))
            continue
        below = sorted((t for t in texts if 0 < y - t[2] < height * 4 and abs(t[1] - x) < height * 3
                        and VALUE.match(t[0]) and t[0].upper() not in NOT_VALUE), key=lambda t: math.hypot(t[1] - x, t[2] - y))
        if below:
            candidates.append((2, normalize_rev(below[0][0])))
    return _pick(candidates)


def drawing_revision(extension, data):
    """Rev No from the title block, or None when the drawing does not show one."""
    try:
        if extension == "pdf":
            return pdf_revision(data)
        if extension in ("dxf", "dwg"):
            return dxf_revision(data)
    except Exception:  # noqa: BLE001 - an unreadable title block just means "not found"
        return None
    return None
