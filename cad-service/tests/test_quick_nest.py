import io
import json
import tempfile
import unittest
import zipfile

import ezdxf
import fitz

from app import quick_nest
from app.drawing_view import dxf_svg, pdf_png
from app.nesting_details import _clean, _common_prefix, _short, generate_quick_workbook, layout_svg, quick_dxf_zip


def record(name, w, h, quantity=1, material="IS 2062 E250", thickness=10):
    outer = [[0, 0], [w, 0], [w, h], [0, h], [0, 0]]
    return {"id": name, "part_number": None, "source_name": f"{name}_{thickness}MM_{quantity}NOS.dxf", "status": "processed",
            "geometry": [{"outer": outer, "holes": []}], "scale_mm_per_unit": 1.0, "material": material,
            "thickness_mm": thickness, "quantity": quantity, "review_flags": [], "review_confirmed": False}


FAST = {"one_set_widths": [1000], "one_set_length": 3000, "full_plates": [[1000, 3000]], "job_stock": [1000, 3000],
        "free_rotation": False, "search_seconds": 1, "full_plate_seconds": 1, "max_sets": 50}


class QuickNestTests(unittest.TestCase):
    def test_short_labels_drop_file_name_tokens(self):
        names = ["TC082-001-036-005_16MM_4NOS.dxf", "TC082-001-036-001_16MM_1NOS.dxf", "TC082-001-036-004"]
        prefix = _common_prefix(names)
        self.assertEqual([_short(n, prefix) for n in names], ["005", "001", "004"])
        self.assertEqual(_clean("BRKT T12 REV A.pdf"), "BRKT")
        self.assertEqual(_clean("PLATE"), "PLATE")

    def test_option_file_names(self):
        group = {"thickness_mm": 16.0}
        self.assertEqual(quick_nest.option_file(group, {"kind": "one_set", "width": 2000}), "NEST_16MM_1SET_W2000.dxf")
        self.assertEqual(quick_nest.option_file({"thickness_mm": 10.0, "file_tag": "_SS304"},
                                                {"kind": "full_plate", "width": 2500, "length": 6300, "sets": 6}),
                         "NEST_10MM_SS304_FULLPLATE_2500x6300_6SETS.dxf")
        self.assertEqual(quick_nest.option_file(group, {"kind": "job_qty", "width": 2500, "length": 6300}, 2, 3),
                         "NEST_16MM_JOBQTY_2500x6300_S02.dxf")

    def test_run_gives_every_option_with_files_and_workbook(self):
        records = [record("P-001", 300, 200, 2), record("P-002", 150, 150, 1), record("P-003", 400, 100, 1, thickness=6),
                   {**record("P-004", 100, 100), "material": None}]
        with tempfile.TemporaryDirectory() as storage:
            quick_nest.run_quick("job1", records, [{"drawing_id": "X", "name": "x.pdf", "reason": "Reference only"}],
                                 {"P-001": ["Thickness suggested: 10 mm"]}, FAST, storage)
            result = quick_nest.read_result(storage, "job1")
            self.assertEqual(result["status"], "complete", result.get("error"))
            self.assertEqual([g["thickness_mm"] for g in result["groups"]], [10.0, 6.0])
            ten = result["groups"][0]
            self.assertEqual(ten["set_parts"], 3)
            kinds = [o["kind"] for o in ten["options"]]
            self.assertEqual(kinds, ["one_set", "full_plate", "job_qty"])
            for option in ten["options"]:
                self.assertEqual(option["placed"], option["expected"])
                self.assertTrue(0 < option["yield_used_percent"] <= 100)
                self.assertTrue(option["files"])
            full = ten["options"][1]
            self.assertGreater(full["sets"], 10)        # many small sets fit on 1000 x 3000
            self.assertEqual(full["sheets"], 1)
            self.assertEqual({x["drawing_id"] for x in result["left_out"]}, {"X", "P-004"})

            svg = layout_svg(ten["options"][0]["layouts"][0])
            self.assertIn("<svg", svg)
            self.assertIn("001#1", svg)
            with zipfile.ZipFile(quick_dxf_zip(result)) as archive:
                names = archive.namelist()
                self.assertIn("NEST_10MM_1SET_W1000.dxf", names)
                self.assertIn("NEST_6MM_1SET_W1000.dxf", names)
                doc = ezdxf.read(io.StringIO(archive.read("NEST_10MM_1SET_W1000.dxf").decode("utf-8")))
                self.assertTrue(len(doc.modelspace()))
            data = generate_quick_workbook("Job 1", result, {}, "")
            with zipfile.ZipFile(data) as book:
                sheets = book.read("xl/workbook.xml").decode("utf-8")
            for title in ("Nesting Part List", "Nest Summary", "Notes"):
                self.assertIn(title, sheets)
            json.dumps(result)

    def test_drawing_preview_svg_and_pdf(self):
        doc = ezdxf.new()
        doc.modelspace().add_lwpolyline([(0, 0), (100, 0), (100, 50), (0, 50)], close=True)
        doc.modelspace().add_circle((50, 25), 10)
        stream = io.StringIO()
        doc.write(stream)
        svg = dxf_svg(stream.getvalue().encode("utf-8")).decode("utf-8")
        self.assertIn("<svg", svg)
        self.assertIn("non-scaling-stroke", svg)
        pdf = fitz.open()
        page = pdf.new_page(width=400, height=300)
        page.draw_rect(fitz.Rect(50, 50, 350, 250))
        png = pdf_png(pdf.tobytes())
        self.assertTrue(png.startswith(b"\x89PNG"))


if __name__ == "__main__":
    unittest.main()


class PlateReportTests(unittest.TestCase):
    def test_figures_and_pages(self):
        import fitz
        from app.plate_report import cut_speed, hms, plate_facts, quick_plate_reports
        self.assertAlmostEqual(cut_speed(10), 2.11)
        self.assertAlmostEqual(cut_speed(9), (2.94 + 2.11) / 2)
        self.assertEqual(hms(3725), "01:02:05")
        records = [record(f"P-{i:03d}", 100 + i * 10, 80, 1) for i in range(12)]   # 12 parts -> 2 table pages
        with tempfile.TemporaryDirectory() as storage:
            quick_nest.run_quick("job2", records, [], {}, {**FAST, "full_plates": [], "one_set_widths": [1000]}, storage)
            result = quick_nest.read_result(storage, "job2")
        layout = result["groups"][0]["options"][0]["layouts"][0]
        facts = plate_facts(layout, 10.0, 7.85)
        self.assertEqual(len(facts["items"]), 12)
        self.assertEqual(facts["pierces"], 12)                                   # rectangles: one pierce each
        part_kg = sum((100 + i * 10) * 80 for i in range(12)) * 10 * 7.85 / 1e6
        self.assertAlmostEqual(facts["parts_kg"], part_kg, places=3)
        need = facts["need_length"] * facts["need_width"] * 10 * 7.85 / 1e6
        self.assertAlmostEqual(facts["scrap"], (1 - part_kg / need) * 100, places=3)
        self.assertAlmostEqual(facts["cut_m"], sum(2 * (100 + i * 10 + 80) for i in range(12)) / 1000, places=3)
        data = quick_plate_reports(result, "Job 2", {}, 0, 0, programmer="Admin").getvalue()
        document = fitz.open(stream=data, filetype="pdf")
        self.assertEqual(document.page_count, 3)                                 # plan page + 2 part pages
        first = document[0].get_text()
        for text in ("Plan information", "Plate information", "Production statistics", "PlateWeightXPartsWeight",
                     "Number of piercings", "Admin", "10.0 mm", "3000 × 1000 mm"):
            self.assertIn(text, first)
        self.assertIn("Item No. / Name", document[1].get_text())
        self.assertIn("3/3", document[2].get_text())


class BomExportTests(unittest.TestCase):
    def test_bom_in_rfq_template_format(self):
        from app.bom_export import BOM_HEADERS, build_bom, generate_bom_workbook, recommended_option
        records = [record("P-001", 300, 200, 2), record("P-002", 150, 150, 1)]
        with tempfile.TemporaryDirectory() as storage:
            quick_nest.run_quick("job3", records, [], {}, FAST, storage)
            result = quick_nest.read_result(storage, "job3")
        group = result["groups"][0]
        self.assertEqual(recommended_option(group)["kind"], "full_plate")
        drawings = {"P-001": {"part": "P-001", "component_name": "BASE", "quantity": 2, "rev": "1",
                              "length_mm": 200, "width_mm": 300, "source_name": "P-001_10MM_2NOS.dxf"},
                    "P-002": {"part": "P-002", "quantity": 1, "source_name": "P-002.dxf"}}
        lines = build_bom(result, drawings, [{"part": "ASSY-1", "description": "FRAME"}],
                          [{"part": "BOLT-M16", "description": "HEX BOLT M16X60", "qty": 8}])
        self.assertEqual([(l["level"], l["parent"], l["part"], l["type"]) for l in lines],
                         [(1, "", "ASSY-1", "ASSY"), (2, "ASSY-1", "P-001", "PLATE"), (2, "ASSY-1", "P-002", "PLATE"),
                          (2, "ASSY-1", "BOLT-M16", "BOP")])
        base = lines[1]
        self.assertEqual((base["qty"], base["thk"], base["length"], base["width"], base["desc"]), (2, 10.0, 300, 200, "BASE"))
        self.assertAlmostEqual(base["weight"], 300 * 200 * 10 * 7.85 / 1e6, places=3)
        self.assertIn("Rev 1", base["remarks"])
        self.assertIn("gross", base["remarks"])
        data = generate_bom_workbook("Job 3", result, drawings).getvalue()
        with zipfile.ZipFile(io.BytesIO(data)) as book:
            self.assertIn('name="BOM"', book.read("xl/workbook.xml").decode())
            strings = book.read("xl/sharedStrings.xml").decode()
        for heading in BOM_HEADERS:
            self.assertIn(heading.replace("(", "(").split(" (")[0], strings)
