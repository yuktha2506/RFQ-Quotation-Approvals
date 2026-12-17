"""Shape-grid nesting with free rotation (any angle).

For every part instance and every allowed angle, the free space of each sheet is searched with an image
correlation (OpenCV matchTemplate) on a grid of the sheet, so concave outlines, cut-outs and holes of parts
already placed are used automatically (small parts drop into the C of a flange or into a large hole).
Rasters are conservative: a part's raster covers every grid cell touched by the part grown by half the
clearance, so two non-overlapping rasters can never hide a clearance violation. Each chosen position is then
checked against the exact outlines and slid left and down with exact geometry to remove the grid slack.

Several part orders and placement rules are tried within the time budget; the layout using the fewest sheets
and the shortest length of the last sheet (the off-cut stays usable) wins. The result has the same form as
nesting._pack_group: one list of (part_index, angle, x, y) per sheet.
"""
from math import atan2, ceil, degrees, sqrt
from random import Random
from time import monotonic

import cv2
import numpy as np
from shapely import affinity
from shapely.geometry import box

GRID_CELLS = 260_000          # cells of one sheet grid; sets the grid size for large sheets
MIN_CELL_MM, MAX_CELL_MM = 0.5, 12.0
SLIDE_TOLERANCE_MM = 0.05


class _Timeout(Exception):
    pass


def candidate_angles(shape, step_degrees, fixed=()):
    """Angles worth trying for one part: the fixed list, every step_degrees, and the angles that turn the
    longest edges of the convex hull (and the minimum-area rectangle) parallel to the sheet edges."""
    angles = {round(float(a) % 360, 6) for a in fixed}
    if step_degrees:
        step = max(0.5, float(step_degrees))
        angles.update(round(i * step % 360, 6) for i in range(int(ceil(360 / step))))
    hull = shape.convex_hull
    if hull.geom_type == "Polygon":
        ring = list(hull.exterior.coords)
        edges = sorted(((sqrt((x2 - x1) ** 2 + (y2 - y1) ** 2), degrees(atan2(y2 - y1, x2 - x1)))
                        for (x1, y1), (x2, y2) in zip(ring, ring[1:])), reverse=True)[:4]
        rect = shape.minimum_rotated_rectangle
        if rect.geom_type == "Polygon":
            (x1, y1), (x2, y2) = list(rect.exterior.coords)[:2]
            edges.append((0, degrees(atan2(y2 - y1, x2 - x1))))
        for _, edge in edges:
            for quarter in (0, 90, 180, 270):
                angles.add(round((quarter - edge) % 360, 6))
    merged = []
    for angle in sorted(angles):
        if not merged or angle - merged[-1] > 0.25:
            merged.append(angle)
    if len(merged) > 1 and merged[0] + 360 - merged[-1] <= 0.25:
        merged.pop()
    return merged


def distinct_profiles(shape, angles):
    """Drop angles that give the same footprint as an earlier one (e.g. 180 degrees for a symmetric part)."""
    kept, seen = [], []
    area = shape.area or 1.0
    for angle in angles:
        profile = affinity.rotate(shape, angle, origin=(0, 0), use_radians=False)
        min_x, min_y, max_x, max_y = profile.bounds
        profile = affinity.translate(profile, -min_x, -min_y)
        size = (round(max_x - min_x, 3), round(max_y - min_y, 3))
        if any(size == other_size and profile.symmetric_difference(other).area < 1e-4 * area
               for other_size, other in seen):
            continue
        seen.append((size, profile))
        kept.append(angle)
    return kept


class _Raster:
    """Grid that covers a sheet's usable area. Cell k covers [k*c - pad, (k+1)*c - pad)."""

    def __init__(self, cell, pad):
        self.cell, self.pad = cell, pad

    def fill(self, target, shape, dx_cells=0, dy_cells=0):
        polygons = [shape] if shape.geom_type == "Polygon" else [g for g in shape.geoms if g.geom_type == "Polygon"]
        scale = 16  # cv2 sub-pixel precision (shift=4)

        def points(ring):
            arr = np.asarray(ring.coords, dtype=np.float64)
            arr = (arr + self.pad) / self.cell - 0.5
            arr[:, 0] -= dx_cells
            arr[:, 1] -= dy_cells
            return np.round(arr * scale).astype(np.int32).reshape(-1, 1, 2)

        for polygon in sorted(polygons, key=lambda p: -p.area):
            cv2.fillPoly(target, [points(polygon.exterior)], 1.0, lineType=cv2.LINE_8, shift=4)
            for hole in polygon.interiors:
                cv2.fillPoly(target, [points(hole)], 0.0, lineType=cv2.LINE_8, shift=4)


class _Sheet:
    def __init__(self, nx, ny):
        self.grid = np.zeros((ny, nx), dtype=np.float32)
        self.shapes = []      # exact placed outlines (sheet coordinates)
        self.bounds = []
        self.placements = []
        self.used_length = 0.0
        self.used_width = 0.0
        self.area = 0.0


class FreePacker:
    def __init__(self, parts, clearance, length, width, deadline, angles_by_part, separated):
        """parts: nesting tuples (name, record, base_shape, quantity, profiles, footprints);
        angles_by_part[i]: angles to try for part i (profiles must contain them);
        separated(a, b, clearance): exact spacing test from nesting.py."""
        self.parts, self.clearance = parts, clearance
        self.length, self.width, self.deadline = length, width, deadline
        self.separated = separated
        cell = sqrt(length * width / GRID_CELLS)
        small = min(min(p[2].bounds[2] - p[2].bounds[0], p[2].bounds[3] - p[2].bounds[1]) for p in parts)
        cell = min(cell, max(small / 3, MIN_CELL_MM))
        self.cell = max(MIN_CELL_MM, min(MAX_CELL_MM, cell))
        self.halo = clearance / 2 + self.cell * 0.7072      # grown so any touched cell is marked
        self.pad = ceil(self.halo / self.cell) * self.cell
        self.raster = _Raster(self.cell, self.pad)
        self.nx = int(ceil((length + 2 * self.pad) / self.cell)) + 3
        self.ny = int(ceil((width + 2 * self.pad) / self.cell)) + 3
        self.masks = {}
        self.angles = {}
        for index, part in enumerate(parts):
            profiles = part[4]
            usable = [a for a in angles_by_part[index] if a in profiles
                      and profiles[a].bounds[2] <= length + 1e-7 and profiles[a].bounds[3] <= width + 1e-7]
            self.angles[index] = usable

    # ---- rasters -------------------------------------------------------------------------------
    def _mask(self, index, angle):
        key = (index, angle)
        mask = self.masks.get(key)
        if mask is None:
            profile = self.parts[index][4][angle]
            grown = profile.buffer(self.halo, resolution=8, join_style=2, mitre_limit=1.5) \
                if self.halo > 0 else profile
            # grown outline can stick out up to `pad` on the low side: the raster frame starts at -pad
            w = int(ceil((profile.bounds[2] + 2 * self.pad) / self.cell)) + 2
            h = int(ceil((profile.bounds[3] + 2 * self.pad) / self.cell)) + 2
            mask = np.zeros((h, w), dtype=np.float32)
            self.raster.fill(mask, grown)
            self.masks[key] = mask
        return mask

    def _stamp(self, sheet, shape):
        grown = shape.buffer(self.halo, resolution=8, join_style=2, mitre_limit=1.5) if self.halo > 0 else shape
        self.raster.fill(sheet.grid, grown)

    # ---- exact checks ----------------------------------------------------------------------------
    def _exact_ok(self, sheet, shape, skip=None):
        min_x, min_y, max_x, max_y = shape.bounds
        if min_x < -1e-7 or min_y < -1e-7 or max_x > self.length + 1e-7 or max_y > self.width + 1e-7:
            return False
        c = self.clearance
        for i, (bx0, by0, bx1, by1) in enumerate(sheet.bounds):
            if i == skip or bx0 > max_x + c or bx1 < min_x - c or by0 > max_y + c or by1 < min_y - c:
                continue
            if not self.separated(shape, sheet.shapes[i], c):
                return False
        return True

    def _slide(self, sheet, profile, x, y):
        """Move the placed profile left, then down, then left again while it stays valid (exact geometry)."""
        def ok(px, py):
            return self._exact_ok(sheet, affinity.translate(profile, px, py))

        for axis in (0, 1, 0):
            step = self.cell * 2
            while step >= SLIDE_TOLERANCE_MM:
                nx, ny = (x - step, y) if axis == 0 else (x, y - step)
                if nx >= -1e-9 and ny >= -1e-9 and ok(max(nx, 0.0), max(ny, 0.0)):
                    x, y = max(nx, 0.0), max(ny, 0.0)
                else:
                    step /= 2
        return x, y

    # ---- search ----------------------------------------------------------------------------------
    def _best_on_sheet(self, sheet, index, rule, angles):
        best = None
        for angle in angles:
            if monotonic() >= self.deadline:
                raise _Timeout()
            profile = self.parts[index][4][angle]
            pw, ph = profile.bounds[2], profile.bounds[3]
            mask = self._mask(index, angle)
            umax = int((self.length - pw) // self.cell)
            vmax = int((self.width - ph) // self.cell)
            # nothing beyond the used length needs searching: the first free place there is right after it
            umax = min(umax, int(ceil((sheet.used_length + self.clearance + self.pad) / self.cell)) + 2)
            if umax < 0 or vmax < 0:
                continue
            region = sheet.grid[:vmax + mask.shape[0], :umax + mask.shape[1]]
            if region.shape[0] < mask.shape[0] or region.shape[1] < mask.shape[1]:
                continue
            overlap = cv2.matchTemplate(region, mask, cv2.TM_CCORR)[:vmax + 1, :umax + 1]
            free = overlap < 0.5
            if not free.any():
                continue
            found = None
            for _attempt in range(4):
                columns = np.flatnonzero(free.any(axis=0))
                if not len(columns):
                    break
                if rule == "bottom":
                    rows = np.flatnonzero(free.any(axis=1))
                    v = int(rows[0]); u = int(np.flatnonzero(free[v])[0])
                else:
                    u = int(columns[0]); v = int(np.flatnonzero(free[:, u])[0])
                if self._exact_ok(sheet, affinity.translate(profile, u * self.cell, v * self.cell)):
                    found = (u * self.cell, v * self.cell)
                    break
                free[v, u] = False
            if found is None:
                continue
            x, y = found
            right, top = x + pw, y + ph
            if rule == "length":       # keep the used length short, then stay low
                score = (max(right, sheet.used_length), right, y)
            elif rule == "gravity":    # no longer than needed, then as close to the bottom-left as possible
                score = (max(right, sheet.used_length), x + pw / 2 + 0.3 * (y + ph / 2))
            elif rule == "bottom":
                score = (top, x)
            else:                      # leftmost, then lowest
                score = (x, y, right)
            if best is None or score < best[0]:
                best = (score, angle, profile, x, y)
        return best

    def _commit(self, sheet, index, angle, profile, x, y, slide=True):
        if slide:
            x, y = self._slide(sheet, profile, x, y)
        shape = affinity.translate(profile, x, y)
        sheet.shapes.append(shape)
        sheet.bounds.append(shape.bounds)
        sheet.placements.append((index, angle, x, y))
        sheet.used_length = max(sheet.used_length, shape.bounds[2])
        sheet.used_width = max(sheet.used_width, shape.bounds[3])
        sheet.area += self.parts[index][2].area
        self._stamp(sheet, shape)

    def _rebuilt(self, placements):
        sheet = _Sheet(self.nx, self.ny)
        for index, angle, x, y in placements:
            self._commit(sheet, index, angle, self.parts[index][4][angle], x, y, slide=False)
        return sheet

    def _repair(self, sheets, budget_end):
        """Lift the parts that set the used length of the last sheet and place them again with the
        'shortest length' rule; keep the change only when the sheet gets shorter."""
        rounds = 0
        while monotonic() < budget_end and rounds < 12:
            rounds += 1
            last = sheets[-1]
            if len(last.placements) < 2:
                return sheets
            rights = sorted(((b[2], i) for i, b in enumerate(last.bounds)), reverse=True)
            # parts ending in the last quarter of the used length (at least the two outermost)
            limit = last.used_length - max(0.25 * last.used_length, 1.0)
            lift = {i for r, i in rights if r >= limit} | {i for _, i in rights[:2]}
            if len(lift) >= len(last.placements):
                lift = {i for _, i in rights[: max(1, len(rights) // 2)]}
            keep = [p for i, p in enumerate(last.placements) if i not in lift]
            again = sorted((last.placements[i][0] for i in lift), key=lambda idx: -self.parts[idx][2].area)
            trial = self._rebuilt(keep)
            ok = True
            for index in again:
                found = self._best_on_sheet(trial, index, "length", self.angles[index])
                if not found:
                    ok = False
                    break
                _, angle, profile, x, y = found
                self._commit(trial, index, angle, profile, x, y)
            if not ok or trial.used_length >= last.used_length - 0.5:
                return sheets
            sheets = sheets[:-1] + [trial]
        return sheets

    def _layout(self, order, rule, angle_limit=None):
        """order: sequence of part indices, one entry per instance to place."""
        sheets = []
        copies, used = {}, {}
        for index in order:
            angles = self.angles[index]
            if not angles:
                continue
            copy = copies.get(index, 0)
            copies[index] = copy + 1
            used_angles = used.setdefault(index, {})
            trial_angles = angles
            if angle_limit and copy >= 3 and used_angles:
                favourite = sorted(used_angles, key=lambda a: -used_angles[a])[:angle_limit]
                trial_angles = favourite + [a for a in angles[:: max(1, len(angles) // angle_limit)]
                                            if a not in favourite]
            placed = None
            for sheet in sheets:
                if sheet.area + self.parts[index][2].area > self.length * self.width:
                    continue
                found = self._best_on_sheet(sheet, index, rule, trial_angles)
                if found:
                    placed = (sheet, found)
                    break
            if placed is None:
                sheet = _Sheet(self.nx, self.ny)
                found = self._best_on_sheet(sheet, index, rule, angles)
                if not found:
                    return None    # does not fit an empty sheet at any angle (filtered before)
                sheets.append(sheet)
                placed = (sheet, found)
            sheet, (_, angle, profile, x, y) = placed
            self._commit(sheet, index, angle, profile, x, y)
            used_angles[angle] = used_angles.get(angle, 0) + 1
        return sheets

    @staticmethod
    def score(sheets):
        last = sheets[-1]
        return (len(sheets), round(last.used_length, 3), round(sum(s.used_length * s.used_width for s in sheets), 3))

    def pack(self, trial_share=1.0):
        """Best layout found before the deadline (None if not even one layout finished)."""
        indices = [i for i in range(len(self.parts)) if self.angles[i]]
        if not indices:
            return None
        count = sum(self.parts[i][3] for i in indices)
        angle_limit = 4 if count > 24 else None
        area = lambda i: -self.parts[i][2].area
        envelope = lambda i: -self.parts[i][2].envelope.area
        longest = lambda i: -max(self.parts[i][2].bounds[2] - self.parts[i][2].bounds[0],
                                 self.parts[i][2].bounds[3] - self.parts[i][2].bounds[1])
        def expand(types):
            return [i for i in types for _ in range(self.parts[i][3])]

        def alternate(types):
            # big parts first, but the smaller kinds woven in (pairs of similar parts end up side by side)
            pools = [[i] * self.parts[i][3] for i in types]
            out = []
            while any(pools):
                for pool in pools:
                    if pool:
                        out.append(pool.pop())
            return out

        orders, seen = [], set()
        for key in (envelope, area, longest):
            types = tuple(sorted(indices, key=key))
            if types not in seen:
                seen.add(types)
                orders.append(expand(types))
        orders.append(alternate(sorted(indices, key=envelope)))
        trials = [(order, rule) for order in orders for rule in ("length", "gravity", "left", "bottom")]
        rng = Random(7)
        best = None
        started = monotonic()
        budget_end = started + max(0.0, (self.deadline - started) * trial_share)
        trial = 0
        last_gain = 0          # trial number of the last improvement
        while monotonic() < budget_end:
            if trial < len(trials):
                order, rule = trials[trial]
            else:              # small random change to the best sequence found so far (hill climb)
                base = list(best[1]) if best else list(orders[0])
                move = rng.random()
                i, j = sorted(rng.sample(range(len(base)), 2)) if len(base) > 1 else (0, 0)
                if move < .4:
                    base[i], base[j] = base[j], base[i]
                elif move < .75:
                    base.insert(j, base.pop(i))
                else:
                    base[i:j + 1] = reversed(base[i:j + 1])
                rule = best[2] if best and rng.random() < .7 else rng.choice(("length", "gravity"))
                order = base
            trial += 1
            try:
                sheets = self._layout(order, rule, angle_limit)
                if sheets:
                    sheets = self._repair(sheets, budget_end)
            except _Timeout:
                break
            if sheets and (best is None or self.score(sheets) < best[0]):
                best = (self.score(sheets), order, rule, sheets)
                last_gain = trial
            if trial >= len(trials) and count < 2:
                break
            # stop when the search has stopped finding shorter layouts
            if trial >= len(trials) and trial - last_gain >= max(40, 3 * count):
                break
            if trial > len(trials) + 600:
                break
        return None if best is None else best[3]
