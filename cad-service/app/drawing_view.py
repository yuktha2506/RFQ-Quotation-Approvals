"""Viewable picture of an original drawing for the web page: DXF -> SVG (all entities: lines, arcs, text, holes,
in their layer colours on a dark background, like a CAD viewer), PDF -> PNG of page 1. Cached per drawing."""
import re
import tempfile
import zipfile
from pathlib import Path

import ezdxf
import pymupdf
from ezdxf.addons.drawing import Frontend, RenderContext, config, layout, svg

MAX_PDF_PX = 2200


def _member_bytes(archive_path, index):
    with zipfile.ZipFile(archive_path) as archive:
        info = archive.infolist()[index]
        if info.file_size > 200 * 1024 * 1024:
            raise ValueError("The drawing is too large to preview.")
        return archive.read(info)


def dxf_svg(data):
    with tempfile.NamedTemporaryFile(suffix=".dxf", delete=False) as handle:
        handle.write(data)
        path = handle.name
    try:
        try:
            document = ezdxf.readfile(path)
        except ezdxf.DXFStructureError:
            from ezdxf import recover
            document, _ = recover.readfile(path)
    finally:
        Path(path).unlink(missing_ok=True)
    backend = svg.SVGBackend()
    # colours for a dark background (white lines, layer colours kept); the page itself is transparent
    settings = config.Configuration(background_policy=config.BackgroundPolicy.CUSTOM, custom_bg_color="#1b2328",
                                    color_policy=config.ColorPolicy.COLOR, lineweight_scaling=0.6)
    Frontend(RenderContext(document), backend, config=settings).draw_layout(document.modelspace())
    page = layout.Page(0, 0, layout.Units.mm, margins=layout.Margins.all(3), max_width=1000, max_height=1000)
    text = backend.get_string(page)
    # like a CAD viewer: lines stay about 1.2 px wide at any zoom (thumbnail or full screen)
    text = re.sub(r"stroke-width:\s*[0-9.]+;", "stroke-width: 1.2; vector-effect: non-scaling-stroke;", text)
    return text.encode("utf-8")


def pdf_png(data):
    with pymupdf.open(stream=data, filetype="pdf") as document:
        page = document[0]
        zoom = min(4.0, MAX_PDF_PX / max(page.rect.width, page.rect.height))
        return page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False).tobytes("png")


def render(storage_dir, job, drawing):
    """(bytes, media type), cached in <storage>/jobs/<job>/views/."""
    if drawing.extension not in ("dxf", "pdf"):
        raise ValueError("Only DXF and PDF drawings can be previewed here; use Open in eDrawings.")
    suffix = ".svg" if drawing.extension == "dxf" else ".png"
    cache = Path(storage_dir) / "jobs" / job.id / "views" / f"{drawing.id}{suffix}"
    media = "image/svg+xml" if suffix == ".svg" else "image/png"
    if cache.is_file():
        return cache.read_bytes(), media
    if not job.archive_path or drawing.archive_index is None or not Path(job.archive_path).is_file():
        raise FileNotFoundError("The original ZIP is no longer available.")
    data = _member_bytes(job.archive_path, drawing.archive_index)
    content = dxf_svg(data) if drawing.extension == "dxf" else pdf_png(data)
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_bytes(content)
    return content, media
