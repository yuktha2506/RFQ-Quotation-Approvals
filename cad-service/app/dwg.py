"""DWG drawings: converted to DXF before processing, with ODA File Converter (free, from opendesign.com)
or LibreDWG's dwg2dxf. The job ZIP is rewritten with each DWG replaced by its DXF, so every later step
(outline, scale, preview, nesting) works on DXF as usual. The converter result is kept in check/dwg.json."""
import glob
import json
import logging
import os
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

logger = logging.getLogger(__name__)
CONVERT_SECONDS = 600


def find_converter():
    """("oda" | "libredwg", path) or None. ODA_CONVERTER in .env wins."""
    configured = os.getenv("ODA_CONVERTER", "").strip().strip('"')
    if configured and Path(configured).is_file():
        return ("libredwg" if Path(configured).stem.lower() == "dwg2dxf" else "oda"), configured
    patterns = []
    for root in filter(None, (os.getenv("ProgramFiles"), os.getenv("ProgramFiles(x86)"), r"C:\Program Files")):
        patterns.append(str(Path(root) / "ODA" / "ODAFileConverter*" / "ODAFileConverter.exe"))
    patterns += ["/usr/bin/ODAFileConverter", "/opt/ODAFileConverter*/ODAFileConverter"]
    for pattern in patterns:
        found = sorted(glob.glob(pattern))
        if found:
            return "oda", found[-1]
    tool = shutil.which("dwg2dxf")
    return ("libredwg", tool) if tool else None


def _convert_all(converter, source_dir, target_dir):
    kind, path = converter
    if kind == "oda":
        # ODAFileConverter <in> <out> <version> <type> <recurse> <audit> [filter]
        subprocess.run([path, str(source_dir), str(target_dir), "ACAD2018", "DXF", "1", "1", "*.DWG"],
                       check=False, timeout=CONVERT_SECONDS, capture_output=True,
                       creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        return
    for dwg in source_dir.rglob("*"):
        if dwg.suffix.lower() == ".dwg":
            out = target_dir / dwg.relative_to(source_dir).with_suffix(".dxf")
            out.parent.mkdir(parents=True, exist_ok=True)
            subprocess.run([path, "-y", "-o", str(out), str(dwg)], check=False, timeout=CONVERT_SECONDS,
                           capture_output=True)


def report_path(storage_dir, job_id):
    return Path(storage_dir) / "jobs" / job_id / "check" / "dwg.json"


def read_report(storage_dir, job_id):
    path = report_path(storage_dir, job_id)
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"converted": [], "failed": [], "converter": None}


def prepare_archive(archive_path, storage_dir, job_id, converter="auto"):
    """Replace DWG members by converted DXFs inside the job ZIP. Returns the report."""
    archive_path = Path(archive_path)
    with zipfile.ZipFile(archive_path) as archive:
        members = [info for info in archive.infolist() if not info.is_dir()]
        dwgs = [info for info in members if PurePosixPath(info.filename.replace("\\", "/")).suffix.lower() == ".dwg"]
        if not dwgs:
            return None
        names = {info.filename.replace("\\", "/").casefold() for info in members}
        converter = find_converter() if converter == "auto" else converter
        report = {"converter": converter[0] if converter else None, "converted": [], "failed": []}
        with tempfile.TemporaryDirectory(prefix="dwg-") as temp:
            source_dir, target_dir = Path(temp) / "in", Path(temp) / "out"
            source_dir.mkdir()
            target_dir.mkdir()
            plan = []
            for number, info in enumerate(dwgs):
                name = info.filename.replace("\\", "/")
                dxf_name = str(PurePosixPath(name).with_suffix(".dxf"))
                if dxf_name.casefold() in names:
                    report["failed"].append({"name": name, "reason": "A DXF with the same name is already in the ZIP; that DXF is used."})
                    continue
                if not converter:
                    report["failed"].append({"name": name, "reason": "No DWG converter is installed on the server. Install the free "
                                             "ODA File Converter (see README), or send this drawing as DXF."})
                    continue
                local = source_dir / f"{number:05d}" / "drawing.dwg"
                local.parent.mkdir()
                with archive.open(info) as src, local.open("wb") as out:
                    shutil.copyfileobj(src, out, 1024 * 1024)
                plan.append((info, name, dxf_name, target_dir / f"{number:05d}" / "drawing.dxf"))
            if plan:
                try:
                    _convert_all(converter, source_dir, target_dir)
                except (OSError, subprocess.SubprocessError) as exc:
                    logger.exception("DWG conversion failed for job %s", job_id)
                    for _, name, _, _ in plan:
                        report["failed"].append({"name": name, "reason": f"The DWG converter did not run: {exc}"})
                    plan = []
            converted = {}
            for info, name, dxf_name, out in plan:
                matches = [out] if out.is_file() else list(out.parent.glob("*.[dD][xX][fF]")) if out.parent.is_dir() else []
                if matches and matches[0].stat().st_size > 0:
                    converted[info.filename] = (dxf_name, matches[0])
                    report["converted"].append({"name": name, "dxf": dxf_name})
                else:
                    report["failed"].append({"name": name, "reason": "The converter could not read this DWG (damaged or too new)."})
            if converted:
                rewritten = archive_path.with_suffix(".tmp")
                with zipfile.ZipFile(rewritten, "w", zipfile.ZIP_DEFLATED, compresslevel=1, allowZip64=True) as out:
                    for info in archive.infolist():
                        if info.filename in converted:
                            dxf_name, path = converted[info.filename]
                            out.write(path, dxf_name)
                        elif info.is_dir():
                            out.writestr(info, b"")
                        else:
                            with archive.open(info) as src, out.open(info.filename, "w", force_zip64=True) as dst:
                                shutil.copyfileobj(src, dst, 1024 * 1024)
    if converted:
        os.replace(rewritten, archive_path)
    path = report_path(storage_dir, job_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(report, indent=1), encoding="utf-8")
    return report
