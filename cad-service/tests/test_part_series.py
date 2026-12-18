import unittest

from app.job_metadata import ASSEMBLY_REFERENCE_FLAG
from app.part_series import detect_main_part_number, in_series, missing_bom_parts, series_exclusions


def item(drawing_id, name, part=None, flags=None):
    return {"id": drawing_id, "source_name": name, "part_number": part, "review_flags": flags or []}


JOB = [
    item("asm", "TC080-008-001-REV-2/TC080-008-001-REV-2.PDF", "TC080-008-001", [ASSEMBLY_REFERENCE_FLAG]),
    item("p1", "TC080-008-001-REV-2/TC080-008-001-001-DXF-REV-2.DXF", "TC080-008-001-001"),
    item("p2", "TC080-008-001-REV-2/TC080-008-001-002-DXF-REV-0.DXF", "TC080-008-001-002"),
    item("std", "TC080-008-001-REV-2/49-03-100-DXF-REV-0.DXF", "49-03-100"),
    item("dotted", "TC080-008-001-REV-2/10.26.0063-REV-0.pdf", "10.26.0063"),
    item("lookalike", "TC080-008-001-REV-2/TC080-008-0010-REV-0.pdf", "TC080-008-0010"),
]


BOM = "Quantity per assembly read from TC080-008-001-REV-2.PDF."

BOM_JOB = [
    item("asm", "TC080-008-001-REV-2/TC080-008-001-REV-2.PDF", "TC080-008-001", [ASSEMBLY_REFERENCE_FLAG]),
    item("p1", "TC080-008-001-REV-2/TC080-008-001-001-DXF-REV-2.DXF", "TC080-008-001-001", [BOM]),
    item("p2", "TC080-008-001-REV-2/TC080-008-001-002-DXF-REV-0.DXF", "TC080-008-001-002", [BOM]),
    item("odd", "TC080-008-001-REV-2/49-03-100-DXF-REV-0.DXF", "49-03-100", [BOM]),
    item("stray", "TC080-008-001-REV-2/77-77-700-DXF-REV-0.DXF", "77-77-700"),
]


class PartSeriesTests(unittest.TestCase):
    def test_series_membership_needs_a_separator_after_the_main_number(self):
        self.assertTrue(in_series("TC080-008-001-003", "TC080-008-001"))
        self.assertTrue(in_series("tc080-008-001", "TC080-008-001"))
        self.assertTrue(in_series("10.26.0021.5", "10.26.0021"))
        self.assertFalse(in_series("TC080-008-0010", "TC080-008-001"))
        self.assertFalse(in_series("49-03-100", "TC080-008-001"))
        self.assertFalse(in_series("", "TC080-008-001"))

    def test_main_part_number_comes_from_the_assembly_drawing(self):
        self.assertEqual(detect_main_part_number(JOB), "TC080-008-001")

    def test_main_part_number_falls_back_to_the_folder_name(self):
        plain = [dict(row, review_flags=[]) for row in JOB if row["id"] != "asm"]
        self.assertEqual(detect_main_part_number(plain), "TC080-008-001")

    def test_parts_listed_in_the_main_drawing_are_nested_whatever_their_number(self):
        main, excluded = series_exclusions(BOM_JOB)
        self.assertEqual(main, "TC080-008-001")
        self.assertEqual(set(excluded), {"stray"})
        self.assertIn("bill of materials", excluded["stray"])

    def test_series_decides_when_no_bill_of_materials_was_read(self):
        main, excluded = series_exclusions(JOB)
        self.assertEqual(main, "TC080-008-001")
        self.assertEqual(set(excluded), {"std", "dotted", "lookalike"})
        self.assertIn("TC080-008-001", excluded["std"])

    def test_an_explicit_main_part_number_selects_its_series(self):
        main, excluded = series_exclusions(BOM_JOB, "TC080-008-001")
        self.assertEqual(set(excluded), {"odd", "stray"})

    def test_part_number_falls_back_to_the_file_name(self):
        rows = [item("a", "Job/ABC-100-REV-0.pdf"), item("b", "Job/ABC-100-001-DXF-REV-0.dxf"),
                item("c", "Job/XYZ-9-REV-0.pdf")]
        self.assertEqual(series_exclusions(rows, "ABC-100")[1].keys(), {"c"})

    def test_explicit_main_part_number_overrides_detection(self):
        main, excluded = series_exclusions(JOB, " tc080-008-001-001 ")
        self.assertEqual(main, "TC080-008-001-001")
        self.assertNotIn("p1", excluded)
        self.assertIn("p2", excluded)

    def test_nothing_is_excluded_when_no_series_can_be_found(self):
        rows = [item("a", "x/ONE-REV-0.pdf", "AAA-1"), item("b", "x/two-REV-0.pdf", "BBB-2")]
        self.assertEqual(series_exclusions(rows), (None, {}))


class NestingEndpointTests(unittest.TestCase):
    def _run(self, **options):
        from sqlalchemy import create_engine
        from sqlalchemy.orm import sessionmaker

        from app.db import Base
        from app.main import NestingConfig, create_nesting
        from app.models import Drawing, Job

        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        session = sessionmaker(bind=engine)
        square = [{"outer": [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], "holes": []}]
        with session.begin() as db:
            db.add(Job(id="job", name="Drawings", status="complete"))
            db.add(Drawing(id="asm", job_id="job", source_name="TC1-REV-0/TC1-REV-0.pdf", part_number="TC1",
                           extension="pdf", status="processed", review_flags=[ASSEMBLY_REFERENCE_FLAG]))
            for drawing_id, name, part in [("in", "TC1-001-DXF-REV-0.dxf", "TC1-001"),
                                           ("out", "49-03-100-DXF-REV-0.dxf", "49-03-100")]:
                db.add(Drawing(id=drawing_id, job_id="job", source_name=f"TC1-REV-0/{name}", part_number=part,
                               extension="dxf", status="processed", geometry=square, scale_mm_per_unit=1,
                               material="Steel", thickness_mm=6, quantity=1))
        with session() as db:
            config = NestingConfig(sheet_length_mm=40, sheet_width_mm=20, spacing_mm=0, spacing_by_thickness=False, all_groups=True, **options)
            return create_nesting("job", config, db)

    def test_only_series_parts_are_nested_by_default(self):
        result = self._run()
        placed = {part["drawing_id"] for layout in result["layouts"] for part in layout["parts"]}
        self.assertEqual(placed, {"in"})
        self.assertEqual(result["summary"]["main_part_number"], "TC1")
        self.assertEqual([item["drawing_id"] for item in result["summary"]["excluded"]], ["out"])

    def test_series_filter_can_be_turned_off(self):
        result = self._run(series_only=False)
        placed = {part["drawing_id"] for layout in result["layouts"] for part in layout["parts"]}
        self.assertEqual(placed, {"in", "out"})


class PdfTotalsTests(unittest.TestCase):
    def test_job_totals_line_reports_the_four_results(self):
        from app.pdf_export import _job_totals
        line = _job_totals({"sheet_count": 3, "placed_count": 136, "utilization_percent": 68.88, "scrap_percent": 31.12})
        for expected in ("3 sheets", "136 components", "68.88% material utilization", "31.12% wastage"):
            self.assertIn(expected, line)
        self.assertEqual(_job_totals({}), "")


class BillOfMaterialsFlowTests(unittest.TestCase):
    ROWS = [
        {"part": "TC080-008-001-001", "revision": "2", "quantity": 1, "thickness_mm": 6.0, "source": "TC080-008-001-REV-2.PDF"},
        {"part": "49-03-100", "revision": "0", "quantity": 9, "thickness_mm": 3.0, "source": "TC080-008-001-REV-2.PDF"},
        {"part": "TC080-008-001-028", "revision": "0", "quantity": 2, "thickness_mm": 20.0, "source": "TC080-008-001-REV-2.PDF"},
    ]
    ITEMS = [
        item("asm", "Job/TC080-008-001-REV-2.PDF", "TC080-008-001", [ASSEMBLY_REFERENCE_FLAG]),
        item("a", "Job/TC080-008-001-001-DXF-REV-2.DXF", "tc080 008-001_001"),
        item("b", "Job/49-03-100-DXF-REV-0.DXF", "49-03-100"),
        item("c", "Job/99-99-999-DXF-REV-0.DXF", "99-99-999"),
    ]

    def test_listed_parts_are_found_in_the_zip_whatever_the_spelling_and_flags(self):
        main, excluded = series_exclusions(self.ITEMS, None, self.ROWS)
        self.assertEqual(main, "TC080-008-001")
        self.assertEqual(set(excluded), {"c"})

    def test_parts_listed_but_missing_from_the_zip_are_reported(self):
        self.assertEqual(missing_bom_parts(self.ITEMS, self.ROWS, "TC080-008-001"), [("TC080-008-001-028", 2)])

    def test_bill_of_materials_round_trips_through_the_job_folder(self):
        import tempfile
        from pathlib import Path
        from app.job_metadata import load_bom, write_bom
        with tempfile.TemporaryDirectory() as folder:
            archive = str(Path(folder) / "upload.zip")
            self.assertEqual(load_bom(archive), [])
            write_bom(archive, {"49-03-100": [("Job/asm.pdf", "0", 9, (3.0, "plate"))]})
            self.assertEqual(load_bom(archive), [{"part": "49-03-100", "revision": "0", "quantity": 9,
                                                  "thickness_mm": 3.0, "source": "Job/asm.pdf"}])


class ThicknessWordingTests(unittest.TestCase):
    def sizes(self, text):
        from app.job_metadata import _stock_sizes
        return {value for value, form in _stock_sizes(text) if form == "plate"}

    def test_common_ways_of_writing_a_plate_thickness(self):
        for text, expected in (
            ("MS PLATE 20 MM", {20.0}), ("20 MM PLATE", {20.0}), ("20MM THK PLATE", {20.0}),
            ("20 THK MS PLATE", {20.0}), ("PLATE THK 15", {15.0}), ("THICKNESS: 15 MM", {15.0}),
            ("T=20", {20.0}), ("PL 20", {20.0}), ("PL-15MM", {15.0}), ("15,5 MM THK", {15.5}),
        ):
            with self.subTest(text=text):
                self.assertEqual(self.sizes(text), expected)

    def test_grades_and_bar_sizes_are_not_read_as_thickness(self):
        for text in ("IS 2062 E250 BR", "FLAT 100 X 20", "PL 100 X 20", "M20 HEX BOLT", "EN10025 S275JR"):
            with self.subTest(text=text):
                self.assertEqual(self.sizes(text), set())


class AssemblyDemandTests(unittest.TestCase):
    def setUp(self):
        self.rows = [
            dict(source="Main Drawing/A-100/A-100-REV-1.pdf", part="SUB-10", quantity=2),
            dict(source="Main Drawing/B-100/B-100.pdf", part="P-001", quantity=3),
            dict(source="Main Drawing/A-100/SUB-10.pdf", part="P-001", quantity=4, thickness_mm=20),
            dict(source="Sub Drawing/SUB-10.pdf", part="P-001", quantity=4, thickness_mm=20),
            dict(source="Sub Drawing/OTHER.pdf", part="P-002", quantity=10),
        ]

    def test_main_assemblies_expand_once_and_match_filename_over_title(self):
        from app.part_series import resolve_bom
        label, demand = resolve_bom(self.rows)
        self.assertEqual(label, "A-100, B-100")
        self.assertEqual(demand["P001"]["quantity"], 11)
        files = [item("one", "Parts/P_001.DXF.Rev.2.dxf", "WRONG"),
                 item("two", "Parts/P-002-REV-0.pdf"), item("three", "Parts/P-0010.pdf")]
        self.assertEqual(set(series_exclusions(files, None, self.rows)[1]), {"two", "three"})
        self.assertEqual(missing_bom_parts(files, self.rows, label), [("SUB-10", 2)])
        self.assertEqual(resolve_bom(self.rows, "a_100")[1]["P001"]["quantity"], 8)
        self.assertEqual(series_exclusions(files, "A-100", self.rows)[0], "A-100")

    def test_cycle_is_reported(self):
        from app.part_series import resolve_bom
        with self.assertRaisesRegex(ValueError, "Circular"):
            resolve_bom(self.rows + [dict(source="Main Drawing/A-100/SUB-10.pdf",
                                          part="A-100", quantity=1)], "A-100")

    def test_saved_job_recovers_split_part_from_pdf_and_matches_dxf(self):
        import tempfile
        import zipfile
        from pathlib import Path
        import pymupdf
        from app.job_metadata import load_bom
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "upload.zip"
            with pymupdf.open() as pdf, zipfile.ZipFile(path, "w") as archive:
                page = pdf.new_page()
                for x, header, value in [(20, "INDEX", "1"), (90, "PART NO", "AB 123 456"),
                                         (210, "DESCRIPTION", "PLATE"), (330, "MATERIAL", "20MM_PLT"),
                                         (430, "QTY", "3")]:
                    page.insert_text((x, 50), header)
                    page.insert_text((x, 70), value)
                    page.insert_text((x, 90), "2" if header == "INDEX" else value)
                archive.writestr("ASM.pdf", pdf.tobytes())
                with pymupdf.open() as part:
                    part.new_page()
                    archive.writestr("parts/AB-123-456-REV-0.pdf", part.tobytes())
            rows = load_bom(path)
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]["thickness_mm"], 20)
            self.assertEqual(rows[0]["quantity"], 6)
            self.assertEqual(series_exclusions([item("p", "AB_123_456-DXF-REV-0.dxf")], None, rows)[1], {})
            self.assertEqual(load_bom(path), rows)

    def test_endpoint_nests_aggregated_quantity_once_across_folders(self):
        from unittest.mock import patch
        from sqlalchemy import create_engine
        from sqlalchemy.orm import sessionmaker
        from app.db import Base
        from app.main import NestingConfig, create_nesting
        from app.models import Drawing, Job
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        square = [{"outer": [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], "holes": []}]
        with sessionmaker(bind=engine)() as db, patch("app.main.load_bom", return_value=self.rows):
            db.add(Job(id="job", name="Drawings", status="complete", archive_path="upload.zip"))
            for index, name in enumerate(["Main Drawing/A-100/P-001.dxf", "Sub Drawing/P_001.dxf", "Parts/P.001.pdf"]):
                db.add(Drawing(id=str(index), job_id="job", source_name=name, part_number="WRONG",
                               extension=name[-3:], status="processed", geometry=square, scale_mm_per_unit=1,
                               material="Steel", quantity=4, review_flags=["Quantity per assembly read from SUB-10.pdf."]))
            db.commit()
            config = NestingConfig(sheet_length_mm=120, sheet_width_mm=20, spacing_mm=0, spacing_by_thickness=False, all_groups=True)
            result = create_nesting("job", config, db)
            self.assertEqual(result["summary"]["placed_count"], 11)
            self.assertEqual(result["layouts"][0]["thickness_mm"], 20)
            self.assertEqual({part["drawing_id"] for layout in result["layouts"] for part in layout["parts"]}, {"0"})
            self.assertEqual(db.get(Drawing, "0").quantity, 4)
