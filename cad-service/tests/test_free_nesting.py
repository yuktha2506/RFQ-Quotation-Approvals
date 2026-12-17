import io
import re
import unittest
import zipfile
from time import monotonic

import ezdxf
from shapely.geometry import Polygon

from app import quick_engine as nesting
from app.free_nesting import candidate_angles
from app.quick_engine import layout_usage, nest_parts, validate_layout
from app.nesting_details import generate_nesting_details, layout_dxf, layouts_dxf_zip


def record(name, outer, quantity=1, holes=()):
    return {"id": name, "part_number": name, "source_name": f"{name}.dxf", "status": "processed",
            "geometry": [{"outer": outer, "holes": [list(h) for h in holes]}], "scale_mm_per_unit": 1.0,
            "material": "Steel", "thickness_mm": 10, "quantity": quantity, "review_flags": [], "review_confirmed": True}


def rect(w, h):
    return [[0, 0], [w, 0], [w, h], [0, h], [0, 0]]


def used_length(layouts):
    return max(point[0] for part in layouts[-1]["parts"] for g in part["geometry"] for point in g["outer"])


class FreeNestingTests(unittest.TestCase):
    def test_free_rotation_places_a_bar_that_only_fits_diagonally(self):
        bar = record("BAR", rect(1000, 40))
        config = {"sheet_length_mm": 800, "sheet_width_mm": 800, "spacing_mm": 0, "rotations": [0, 90],
                  "material": "Steel", "thickness_mm": 10}
        _, excluded, summary = nest_parts([bar], config)
        self.assertEqual(summary["placed_count"], 0)       # does not fit square to the sheet
        self.assertIn("does not fit", excluded[0]["reason"])
        layouts, excluded, summary = nest_parts([bar], {**config, "free_rotation": True, "rotation_step": 5,
                                                        "search_seconds": 5})
        self.assertFalse(excluded)
        self.assertEqual(summary["placed_count"], 1)
        angle = layouts[0]["parts"][0]["rotation"] % 90
        self.assertTrue(30 <= angle <= 60, angle)
        validate_layout(layouts)

    def test_never_longer_than_the_bottom_left_search(self):
        parts = [record("L", [[0, 0], [300, 0], [300, 60], [60, 60], [60, 300], [0, 300], [0, 0]], 6),
                 record("T", [[0, 0], [240, 0], [120, 140], [0, 0]], 8),
                 record("S", rect(70, 50), 12)]
        config = {"sheet_length_mm": 3000, "sheet_width_mm": 1000, "spacing_mm": 5, "sheet_margin_mm": 5,
                  "rotations": [0, 90, 180, 270], "material": "Steel", "thickness_mm": 10}
        original = nesting._best_layout
        nesting._best_layout = lambda parts, free, c, l, w, d, s=90: nesting._pack_group(parts, c, l, w, d)
        try:
            old_layouts, _, _ = nest_parts(parts, config)
        finally:
            nesting._best_layout = original
        new_layouts, excluded, summary = nest_parts(parts, {**config, "free_rotation": True, "search_seconds": 8})
        self.assertFalse(excluded)
        self.assertEqual(summary["placed_count"], 26)
        self.assertLessEqual(len(new_layouts), len(old_layouts))
        self.assertLessEqual(used_length(new_layouts), used_length(old_layouts) + 1e-6)
        validate_layout(new_layouts, 5, 0, 5)
        self.assertIn("used_yield_percent", summary)
        self.assertGreater(summary["used_yield_percent"], summary["utilization_percent"])

    def test_fixed_angle_list_is_respected_without_free_rotation(self):
        layouts, _, _ = nest_parts([record("A", rect(50, 20), 3)], {
            "sheet_length_mm": 400, "sheet_width_mm": 200, "spacing_mm": 2, "rotations": [30],
            "material": "Steel", "thickness_mm": 10})
        self.assertEqual({part["rotation"] for part in layouts[0]["parts"]}, {30})

    def test_candidate_angles_include_edge_alignment(self):
        tilted = Polygon([(0, 0), (100, 50), (80, 90), (-20, 40)])
        angles = candidate_angles(tilted, 0, [0])
        self.assertTrue(any(abs(a - (360 - 26.565)) < .01 for a in angles), angles)

    def test_layout_usage_and_exports(self):
        ring = record("P-RING", rect(200, 200), 1, holes=[[[50, 50], [150, 50], [150, 150], [50, 150], [50, 50]]])
        small = record("P-PLUG", rect(40, 40), 2)
        layouts, _, summary = nest_parts([ring, small], {
            "sheet_length_mm": 1000, "sheet_width_mm": 300, "spacing_mm": 5, "sheet_margin_mm": 10,
            "rotations": [0, 90], "free_rotation": True, "search_seconds": 4, "material": "Steel", "thickness_mm": 10,
            "_deadline": monotonic() + 30})
        layout = layouts[0]
        self.assertEqual(summary["sheet_count"], 1)
        # the plugs go inside the ring's hole, so the used length is the ring plus the edge margin
        self.assertAlmostEqual(layout["used_length_mm"], 220, delta=0.5)
        self.assertAlmostEqual(layout["offcut_length_mm"], 780, delta=0.5)
        self.assertAlmostEqual(layout["used_yield_percent"],
                               100 * (40000 - 10000 + 2 * 1600) / (layout["used_length_mm"] * 300), delta=0.05)
        data = layout_dxf(layout).decode()
        doc = ezdxf.read(io.StringIO(data))
        layers = {(e.dxftype(), e.dxf.layer) for e in doc.modelspace()}
        self.assertTrue({("LWPOLYLINE", "PLATE"), ("LWPOLYLINE", "PARTS"), ("LWPOLYLINE", "HOLES"), ("TEXT", "TEXT")} <= layers)
        self.assertEqual({"RING#1", "PLUG#1", "PLUG#2"}, {e.dxf.text for e in doc.modelspace().query("TEXT")})
        with zipfile.ZipFile(layouts_dxf_zip(layouts)) as archive:
            self.assertEqual(archive.namelist(), ["NEST_S01_10MM_300x1000.dxf"])
        workbook = generate_nesting_details("Job", layouts, summary, {"spacing_mm": 5, "rotations": [0, 90],
                                                                      "free_rotation": True}, {})
        with zipfile.ZipFile(workbook) as book:     # read the xlsx XML directly (no extra package needed)
            names = re.findall(r'<sheet name="([^"]+)"', book.read("xl/workbook.xml").decode())
            parts = book.read("xl/worksheets/sheet1.xml").decode()
            summary_sheet = book.read("xl/worksheets/sheet2.xml").decode()
        self.assertEqual(names, ["1 Nesting Part List", "2 Nest Summary", "3 Notes &amp; Checks"])
        self.assertRegex(parts, r'<c r="C3"[^>]*><v>7.85</v>')
        self.assertIn("<f>ROUND(J7*D7*$C$3/1000000,2)</f>", parts)
        self.assertIn("<f>IF(J5&gt;0,I5/J5,0)</f>", summary_sheet)


if __name__ == "__main__":
    unittest.main()
