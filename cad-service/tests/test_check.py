import io
import os
import stat
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import ezdxf
import pymupdf
import xlsxwriter
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app import dwg, job_check, job_metadata, processing
from app.db import Base
from app.models import Drawing, Job
from app.partlist import normalize_rev, parse_partlist, part_key
from app.revision import drawing_revision


def plate_dxf(width, height, texts=()):
    doc = ezdxf.new()
    doc.header["$INSUNITS"] = 4
    doc.modelspace().add_lwpolyline([(0, 0), (width, 0), (width, height), (0, height)], close=True)
    for i, text in enumerate(texts):
        doc.modelspace().add_text(text, dxfattribs={"insert": (0, height + 10 + i * 10)})
    stream = io.StringIO()
    doc.write(stream)
    return stream.getvalue().encode("utf-8")


def title_pdf(rev, label="REV"):
    document = pymupdf.open()
    page = document.new_page(width=1191, height=842)
    page.draw_rect(pymupdf.Rect(300, 200, 700, 500))
    for i, (key, value) in enumerate((("DRG NO", "X"), (label, rev), ("THK", "16"))):
        page.insert_text((779, 700 + i * 18), key, fontsize=9)
        page.insert_text((891, 700 + i * 18), value, fontsize=9)
    return document.tobytes()


def part_list(rows, header=("S.No", "Part No", "Description", "Rev", "Thk (mm)", "Qty / Set", "Total qty", "Material")):
    output = io.BytesIO()
    book = xlsxwriter.Workbook(output)
    sheet = book.add_worksheet("BOM")
    sheet.write(0, 0, "Customer part list")
    sheet.write_row(2, 0, header)
    for i, row in enumerate(rows):
        sheet.write_row(3 + i, 0, [i + 1, *row])
    book.close()
    return output.getvalue()


class PartListTests(unittest.TestCase):
    def test_xlsx_columns_qty_per_set_and_thickness_from_text(self):
        data = part_list([("TC-001", "FLANGE", 1, 16, 2, 14, "IS 2062 E250"),
                          ("TC-002", "LUG 12 THK X 100", "00", "—", 4, 28, None)])
        result = parse_partlist("list.xlsx", data)
        self.assertIsNone(result["error"])
        first, second = result["rows"]
        self.assertEqual((first["part"], first["rev"], first["thk"], first["qty"], first["material"]),
                         ("TC-001", "1", 16, 2, "IS 2062 E250"))       # Qty / Set wins over Total qty
        self.assertEqual((second["rev"], second["thk"], second["qty"]), ("0", 12, 4))

    def test_csv_and_missing_header(self):
        data = "Drawing No;Rev;THK;QTY\nA-100;B;6;3\n".encode()
        self.assertEqual(parse_partlist("a.csv", data)["rows"][0]["thk"], 6)
        self.assertIn("No header row", parse_partlist("b.csv", b"name,colour\nx,red\n")["error"])

    def test_part_keys_and_revisions(self):
        self.assertEqual(part_key("TC082-001-036-001-DXF-REV-1.DXF"), part_key("tc082-001-036-001_16MM_4NOS.dxf"))
        self.assertEqual(normalize_rev("Rev. 02"), "2")
        self.assertEqual(normalize_rev("A"), "A")
        self.assertIsNone(normalize_rev("-"))


class RevisionTests(unittest.TestCase):
    def test_pdf_title_block_and_revision_table(self):
        self.assertEqual(drawing_revision("pdf", title_pdf("03")), "3")
        self.assertEqual(drawing_revision("pdf", title_pdf("B", "REV NO")), "B")
        document = pymupdf.open()
        page = document.new_page(width=842, height=595)
        for i, (rev, text) in enumerate((("REV", "DESCRIPTION"), ("0", "FIRST ISSUE"), ("1", "HOLE ADDED"))):
            page.insert_text((600, 40 + i * 14), rev, fontsize=9)
            page.insert_text((630, 40 + i * 14), text, fontsize=9)
        self.assertEqual(drawing_revision("pdf", document.tobytes()), "1")    # last row of the table

    def test_dxf_text_and_attribute(self):
        doc = ezdxf.new()
        doc.modelspace().add_text("REV", height=3.5).set_placement((300, 20))
        doc.modelspace().add_text("C", height=3.5).set_placement((340, 20))
        stream = io.StringIO()
        doc.write(stream)
        self.assertEqual(drawing_revision("dxf", stream.getvalue().encode()), "C")
        doc = ezdxf.new()
        doc.blocks.new("TB").add_attdef("REVISION", (0, 0))
        doc.modelspace().add_blockref("TB", (0, 0)).add_auto_attribs({"REVISION": "02"})
        stream = io.StringIO()
        doc.write(stream)
        self.assertEqual(drawing_revision("dxf", stream.getvalue().encode()), "2")
        self.assertIsNone(drawing_revision("dxf", plate_dxf(10, 10)))


class DwgTests(unittest.TestCase):
    def test_dwg_replaced_by_converted_dxf(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "plate.dxf").write_bytes(plate_dxf(200, 100))
            tool = root / "dwg2dxf"                     # stands in for LibreDWG: copies a DXF to the -o path
            tool.write_text(f"#!{sys.executable}\nimport shutil, sys\nshutil.copy({str(root / 'plate.dxf')!r}, sys.argv[sys.argv.index('-o') + 1])\n")
            tool.chmod(tool.stat().st_mode | stat.S_IEXEC)
            archive = root / "upload.zip"
            with zipfile.ZipFile(archive, "w") as z:
                z.writestr("parts/A-100.DWG", b"AC1032 dwg")
                z.writestr("parts/B-200.dwg", b"AC1032 dwg")
                z.writestr("parts/B-200.dxf", plate_dxf(10, 10))
                z.writestr("list.csv", b"Part No,Thk\nA-100,6\n")
            report = dwg.prepare_archive(archive, root / "storage", "job", converter=("libredwg", str(tool)))
            self.assertEqual([c["dxf"] for c in report["converted"]], ["parts/A-100.dxf"])
            self.assertIn("same name", report["failed"][0]["reason"])
            names = zipfile.ZipFile(archive).namelist()
            self.assertIn("parts/A-100.dxf", names)
            self.assertNotIn("parts/A-100.DWG", names)
            self.assertIn("list.csv", names)
            self.assertEqual(dwg.read_report(root / "storage", "job")["converter"], "libredwg")
            with zipfile.ZipFile(archive, "a") as z:
                z.writestr("C-300.dwg", b"x")
            report = dwg.prepare_archive(archive, root / "storage", "job2", converter=None)
            self.assertIn("No DWG converter", report["failed"][-1]["reason"])


class CheckFlowTests(unittest.TestCase):
    def test_part_list_values_rev_checks_and_accept(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            engine = create_engine(f"sqlite:///{root / 'test.db'}", connect_args={"check_same_thread": False})
            self.addCleanup(engine.dispose)
            Base.metadata.create_all(engine)
            session = sessionmaker(bind=engine, expire_on_commit=False)
            archive_path = root / "upload.zip"
            with zipfile.ZipFile(archive_path, "w") as z:
                z.writestr("DXF/P-001-DXF-REV-1.dxf", plate_dxf(300, 200, ["Thickness: 12 mm"]))
                z.writestr("DXF/P-002-DXF-REV-0.dxf", plate_dxf(150, 100))
                z.writestr("PDF/P-001-PDF-REV-1.pdf", title_pdf("0"))
                z.writestr("P list.xlsx", part_list([("P-001", "PLATE", 1, 16, 2, 2, "IS 2062 E350"),
                                                     ("P-002", "RIB", 0, 10, 4, 4, "IS 2062 E350"),
                                                     ("P-003", "COVER", 0, 6, 1, 1, "IS 2062 E350")]))
            job_id = str(uuid4())
            with session.begin() as db:
                db.add(Job(id=job_id, name="upload.zip", archive_path=str(archive_path), status="queued"))
            storage = root / "storage"
            with patch.object(processing, "STORAGE_DIR", storage), patch.object(processing, "SessionLocal", session), \
                    patch.object(job_metadata, "SessionLocal", session), patch.object(processing, "DRAWING_WORKERS", 1):
                processing.process_job(job_id)
            with session() as db:
                job = db.get(Job, job_id)
                self.assertEqual(job.status, "complete")                     # the part list is not "unsupported"
                by_name = {d.source_name: d for d in db.query(Drawing).filter(Drawing.job_id == job_id)}
                one, two = by_name["DXF/P-001-DXF-REV-1.dxf"], by_name["DXF/P-002-DXF-REV-0.dxf"]
                self.assertEqual((one.thickness_mm, one.quantity, one.material), (16, 2, "IS 2062 E350"))   # list wins
                self.assertEqual((two.thickness_mm, two.quantity), (10, 4))
                self.assertEqual(by_name["P list.xlsx"].status, job_check.PARTLIST_STATUS)
                check = job_check.build_check(db, job_id, storage)
            kinds = {i["id"].split(":")[0] for i in check["issues"] if i["level"] == "error"}
            self.assertEqual(kinds, {"revlist", "nodrg", "conflict"})
            conflict = next(i for i in check["issues"] if i["id"].startswith("conflict"))
            self.assertIn("12", conflict["text"])
            self.assertIn("16", conflict["text"])
            self.assertFalse(check["ready"])
            self.assertEqual([(t["thickness_mm"], t["qty_per_set"]) for t in check["thickness"]], [(16, 2), (10, 4)])
            parts = {p["part"]: p for p in check["parts"]}
            self.assertEqual(set(parts), {"P-001", "P-002"})                 # the PDF is the reference of P-001
            self.assertEqual((parts["P-001"]["rev_title"], parts["P-001"]["rev_list"]), ("0", "1"))
            self.assertEqual(parts["P-002"]["sources"]["thickness_mm"], "part list")
            errors = [i["id"] for i in check["issues"] if i["level"] == "error"]
            job_check.accept(storage, job_id, errors)
            with session() as db:
                self.assertTrue(job_check.build_check(db, job_id, storage)["ready"])
            # a value typed over the part list shows as typed
            from app.main import DrawingUpdate, update_drawing
            with session() as db:
                update_drawing(job_id, two.id, DrawingUpdate(quantity=5), db)
            with session() as db:
                parts = {p["part"]: p for p in job_check.build_check(db, job_id, storage)["parts"]}
            self.assertEqual((parts["P-002"]["quantity"], parts["P-002"]["sources"]["quantity"]), (5, "typed"))


if __name__ == "__main__":
    unittest.main()


class MovedDataFolderTests(unittest.TestCase):
    def test_paths_follow_the_data_folder(self):
        import shutil
        from app.storage_paths import relocate_all, relocated
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            old, new = root / "D" / "cad-nesting", root / "C" / "cad-nesting"
            (old / "jobs" / "J1" / "files").mkdir(parents=True)
            (old / "jobs" / "J1" / "upload.zip").write_bytes(b"zip")
            (old / "jobs" / "J1" / "files" / "a.dxf").write_bytes(b"dxf")
            engine = create_engine(f"sqlite:///{root / 'test.db'}")
            self.addCleanup(engine.dispose)
            Base.metadata.create_all(engine)
            session = sessionmaker(bind=engine, expire_on_commit=False)
            with session.begin() as db:
                db.add(Job(id="J1", name="a.zip", status="complete", archive_path=str(old / "jobs" / "J1" / "upload.zip")))
                db.add(Job(id="J2", name="b.zip", status="complete", archive_path="D:\\Quotation-Data\\cad-nesting\\jobs\\J1\\upload.zip"))
                db.add(Drawing(id="D1", job_id="J1", source_name="a.dxf", extension="dxf", status="processed",
                               source_path=str(old / "jobs" / "J1" / "files" / "a.dxf")))
            self.assertEqual(relocate_all(session, old), 1)          # only the Windows path of J2 is missing
            shutil.copytree(old, new)
            shutil.rmtree(old)
            self.assertEqual(relocate_all(session, new), 3)          # J1 zip, J2 zip (old folder again) and the drawing
            with session() as db:
                self.assertEqual(db.get(Job, "J1").archive_path, str(new / "jobs" / "J1" / "upload.zip"))
                self.assertEqual(db.get(Job, "J2").archive_path, str(new / "jobs" / "J1" / "upload.zip"))
                self.assertEqual(db.get(Drawing, "D1").source_path, str(new / "jobs" / "J1" / "files" / "a.dxf"))
            self.assertEqual(relocate_all(session, new), 0)          # nothing left to change
            self.assertIsNone(relocated(str(root / "elsewhere" / "x.zip"), new))
