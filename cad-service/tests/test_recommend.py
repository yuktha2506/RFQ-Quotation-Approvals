import tempfile
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

import ezdxf
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app import job_metadata, processing
from app.db import Base
from app.extraction import extract_drawing
from app.models import Drawing, Job
from app.recommend import (is_suggested, material_from_name, quantity_from_name, scale_for,
                           thickness_from_name)


def plate_dxf(path, width, height, units, texts=()):
    doc = ezdxf.new()
    doc.header["$INSUNITS"] = units
    doc.modelspace().add_lwpolyline([(0, 0), (width, 0), (width, height), (0, height)], close=True)
    for i, text in enumerate(texts):
        doc.modelspace().add_text(text, dxfattribs={"insert": (0, height + 10 + i * 10)})
    doc.saveas(path)


class FileNameTests(unittest.TestCase):
    def test_thickness_from_name(self):
        for name, value in (("NEST_10MM_1SET_W2000.dxf", 10), ("BRKT-T12.dxf", 12), ("PL16_BASE.pdf", 16),
                            ("GUSSET 8 MM.dxf", 8), ("RIB_6THK.dxf", 6), ("COVER-THK2.5.dxf", 2.5)):
            self.assertEqual(thickness_from_name(name), value, name)
        for name in ("TC082-001-036-005-DXF.dxf", "W2000_L6300.dxf", "PLATE 10MM 12MM.dxf"):
            self.assertIsNone(thickness_from_name(name), name)

    def test_material_from_name(self):
        self.assertEqual(material_from_name("BASE_IS2062_E250BR.dxf"), "IS 2062 E250BR")
        self.assertEqual(material_from_name("RIB-E350-T10.dxf"), "IS 2062 E350")
        self.assertEqual(material_from_name("COVER_SS304_2MM.dxf"), "SS 304")
        self.assertEqual(material_from_name("FLANGE S355J2.dxf"), "S355J2")
        self.assertEqual(material_from_name("LINER_HARDOX450.dxf"), "HARDOX 450")
        self.assertIsNone(material_from_name("TC082-001-036-005.dxf"))

    def test_quantity_from_name(self):
        self.assertEqual(quantity_from_name("RIB_4NOS.dxf"), (4, "the file name"))
        self.assertEqual(quantity_from_name("LUG-QTY-2.dxf"), (2, "the file name"))
        self.assertEqual(quantity_from_name("PAD_X6.dxf"), (6, "the file name"))
        self.assertEqual(quantity_from_name("NEST_10MM_1SET_W2000.dxf")[0], 1)
        self.assertIsNone(quantity_from_name("TC082-001-036-005.dxf"))

    def test_scale_choice(self):
        self.assertEqual(scale_for(1450, 2000)[0], 1.0)       # mm
        self.assertEqual(scale_for(0.06, 0.04)[0], 25.4)      # tiny in mm, normal in inches
        self.assertIsNone(scale_for(1e9, 1e9))

    def test_is_suggested(self):
        drawing = SimpleNamespace(review_flags=["Info: Quantity 1 suggested (not stated ...)"])
        self.assertTrue(is_suggested(drawing, "quantity"))
        self.assertFalse(is_suggested(drawing, "material"))
        self.assertFalse(is_suggested(SimpleNamespace(), "quantity"))


class WrongUnitHeaderTests(unittest.TestCase):
    def test_metres_header_with_millimetre_coordinates_is_not_trusted(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "NEST_10MM_1SET_W2000.dxf"
            plate_dxf(path, 1450, 2000, 6)                    # header says metres, values are mm
            result = extract_drawing(path, path.name, "dxf")
            # the impossible metres header is not trusted; the plausible size is read as 1 mm per unit (flagged)
            self.assertEqual(result["scale_mm_per_unit"], 1.0)
            self.assertTrue(any(flag.startswith("Info: DXF has no unit information; assumed 1 mm per unit")
                                for flag in result["review_flags"]))
            path2 = Path(directory) / "real_metres.dxf"
            plate_dxf(path2, 1.45, 2.0, 6)                    # a real metres drawing stays as it is
            self.assertEqual(extract_drawing(path2, path2.name, "dxf")["scale_mm_per_unit"], 1000)


class RecommendationJobTests(unittest.TestCase):
    def test_processing_fills_missing_details_and_job_defaults_can_replace_them(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            engine = create_engine(f"sqlite:///{root / 'test.db'}", connect_args={"check_same_thread": False})
            self.addCleanup(engine.dispose)
            Base.metadata.create_all(engine)
            session = sessionmaker(bind=engine, expire_on_commit=False)
            plate_dxf(root / "a.dxf", 1450, 2000, 6)
            plate_dxf(root / "b.dxf", 300, 200, 4, ["Material: IS 2062 E250"])
            plate_dxf(root / "c.dxf", 120, 80, 0)
            plate_dxf(root / "d.dxf", 100, 50, 4, ["Material: Steel", "Thickness: 3 mm", "Quantity: 5"])
            archive_path = root / "upload.zip"
            with zipfile.ZipFile(archive_path, "w") as archive:
                archive.write(root / "a.dxf", "NEST_10MM_1SET_W2000.dxf")
                archive.write(root / "b.dxf", "RIB-T12-2NOS.dxf")
                archive.write(root / "c.dxf", "BRACKET.dxf")
                archive.write(root / "d.dxf", "STATED.dxf")
            job_id = str(uuid4())
            with session.begin() as db:
                db.add(Job(id=job_id, name="upload.zip", archive_path=str(archive_path), status="queued"))
            with patch.object(processing, "STORAGE_DIR", root / "storage"), patch.object(processing, "SessionLocal", session), \
                    patch.object(job_metadata, "SessionLocal", session), patch.object(processing, "DRAWING_WORKERS", 1):
                processing.process_job(job_id)
            with session() as db:
                by_name = {d.source_name: d for d in db.query(Drawing).filter(Drawing.job_id == job_id)}
                nest, rib, bracket, stated = (by_name[n] for n in ("NEST_10MM_1SET_W2000.dxf", "RIB-T12-2NOS.dxf",
                                                                     "BRACKET.dxf", "STATED.dxf"))
                # file name: thickness and quantity; the unit header (metres) was impossible -> 1 mm per unit
                self.assertEqual((nest.thickness_mm, nest.quantity, nest.scale_mm_per_unit), (10, 1, 1.0))
                self.assertEqual((round(nest.length_mm), round(nest.width_mm)), (1450, 2000))
                self.assertTrue(any(f.startswith("Info: DXF has no unit information; assumed 1 mm per unit")
                                    for f in nest.review_flags))
                self.assertEqual((rib.thickness_mm, rib.quantity, rib.material), (12, 2, "IS 2062 E250"))
                # nothing in the name: material of the other drawings of the job, quantity 1, scale from the size
                self.assertEqual(bracket.material, "IS 2062 E250")
                self.assertEqual((bracket.quantity, bracket.scale_mm_per_unit, bracket.thickness_mm), (1, 1.0, None))
                self.assertTrue(is_suggested(bracket, "quantity") and is_suggested(bracket, "material"))
                # values stated on the drawing are never replaced
                self.assertEqual((stated.material, stated.thickness_mm, stated.quantity), ("Steel", 3, 5))
                self.assertFalse(any("suggested" in f for f in stated.review_flags))
            # the job defaults form replaces suggested values but keeps stated ones
            from app.main import BulkFill, bulk_fill_drawings
            with session() as db:
                bulk_fill_drawings(job_id, BulkFill(material="S355", quantity=4), db)
                db.commit()
            with session() as db:
                bracket = db.query(Drawing).filter_by(job_id=job_id, source_name="BRACKET.dxf").one()
                stated = db.query(Drawing).filter_by(job_id=job_id, source_name="STATED.dxf").one()
                self.assertEqual((bracket.material, bracket.quantity), ("S355", 4))
                self.assertFalse(is_suggested(bracket, "quantity"))
                self.assertEqual((stated.material, stated.quantity), ("Steel", 5))


    def test_material_from_confirmed_earlier_jobs(self):
        from app.recommend import recommend_missing
        with tempfile.TemporaryDirectory() as directory:
            engine = create_engine(f"sqlite:///{Path(directory) / 'h.db'}")
            self.addCleanup(engine.dispose)
            Base.metadata.create_all(engine)
            session = sessionmaker(bind=engine, expire_on_commit=False)
            square = [{"outer": [[0, 0], [100, 0], [100, 50], [0, 50], [0, 0]], "holes": []}]
            old, new = str(uuid4()), str(uuid4())
            with session.begin() as db:
                db.add_all([Job(id=old, name="old.zip", status="complete"), Job(id=new, name="new.zip", status="complete")])
                for i, (material, thickness) in enumerate([("IS 2062 E250", 10)] * 3 + [("SS 304", 3)] * 4):
                    db.add(Drawing(id=str(uuid4()), job_id=old, source_name=f"old{i}.dxf", extension="dxf", status="processed",
                                   material=material, thickness_mm=thickness, quantity=1, scale_mm_per_unit=1,
                                   geometry=square, review_flags=[], review_confirmed=True))
                db.add(Drawing(id="n1", job_id=new, source_name="NEST_10MM_A.dxf", extension="dxf", status="review",
                               units="mm", scale_mm_per_unit=1, geometry=square, review_flags=[]))
                db.add(Drawing(id="n2", job_id=new, source_name="BRACKET.dxf", extension="dxf", status="review",
                               units="mm", scale_mm_per_unit=1, geometry=square, review_flags=[]))
            # n1 (10 mm from the name) gets the material confirmed for 10 mm on earlier jobs; n2 has no thickness and
            # the job has no stated material, so it gets the material confirmed most often overall.
            recommend_missing(new, session)
            with session() as db:
                n1, n2 = db.get(Drawing, "n1"), db.get(Drawing, "n2")
                self.assertEqual((n1.thickness_mm, n1.material), (10, "IS 2062 E250"))
                self.assertIn("confirmed for 10 mm plate on 3 drawings of earlier jobs", " ".join(n1.review_flags))
                self.assertEqual(n2.material, "SS 304")


    def test_old_jobs_wrong_header_scale_and_default_material(self):
        from app.recommend import recommend_all_jobs
        with tempfile.TemporaryDirectory() as directory:
            engine = create_engine(f"sqlite:///{Path(directory) / 'o.db'}")
            self.addCleanup(engine.dispose)
            Base.metadata.create_all(engine)
            session = sessionmaker(bind=engine, expire_on_commit=False)
            plate = [{"outer": [[0, 0], [1450, 0], [1450, 2000], [0, 2000], [0, 0]], "holes": []}]
            sheet = [{"outer": [[0, 0], [300, 0], [300, 200], [0, 200], [0, 0]], "holes": []}]
            job = str(uuid4())
            with session.begin() as db:
                db.add(Job(id=job, name="old.zip", status="complete"))
                # stored by the previous version: metres from the header -> 1,450 km
                db.add(Drawing(id="old", job_id=job, source_name="NEST_10MM_1SET_W2000.dxf", extension="dxf",
                               status="review", units="m", scale_mm_per_unit=1000.0, length_mm=1450000.0,
                               width_mm=2000000.0, geometry=plate, review_flags=[]))
                db.add(Drawing(id="thin", job_id=job, source_name="COVER_T2.dxf", extension="dxf", status="review",
                               units="mm", scale_mm_per_unit=1.0, geometry=sheet, review_flags=[]))
                db.add(Drawing(id="kept", job_id=job, source_name="CONFIRMED.dxf", extension="dxf", status="review",
                               units="m", scale_mm_per_unit=1000.0, geometry=plate, review_flags=[], review_confirmed=True))
            counts = recommend_all_jobs(session)
            self.assertEqual(counts["scale_header_fixed"], 1)
            with session() as db:
                old, thin, kept = (db.get(Drawing, i) for i in ("old", "thin", "kept"))
                self.assertEqual((old.scale_mm_per_unit, round(old.length_mm), round(old.width_mm)), (1.0, 1450, 2000))
                self.assertEqual((old.thickness_mm, old.quantity, old.material), (10, 1, "IS 2062 E250"))
                self.assertEqual((thin.thickness_mm, thin.material), (2, "CRCA"))
                self.assertEqual(kept.scale_mm_per_unit, 1000.0)      # confirmed by a person: untouched
            # running again changes nothing
            self.assertEqual(recommend_all_jobs(session), {})


if __name__ == "__main__":
    unittest.main()
