# CAD Nesting Studio

CAD Nesting Studio runs locally as a single FastAPI app. It processes drawing ZIPs in the background and stores jobs, drawing records, and layouts in the SQLite database at `storage/cad_nesting.db`. The browser interface is served by the same app.

## Start on Windows

From the project folder, use Python 3.10 or later:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Open [CAD Nesting Studio](http://127.0.0.1:8000). On later runs, use just the last command. The app creates its storage directory and database at startup. To customize the storage folder or job limits, copy `.env.example` to `.env` and edit the settings before starting the app.

Tesseract is optional for OCR of text in scanned PDFs. To enable OCR, install the Tesseract executable and make it available on `PATH`. Scanned outlines still require manual verification.

The progress display shows the files currently being processed. Up to four drawings extract in parallel by default. Adjust `DRAWING_WORKERS` in `.env` to choose the number of workers per job. Dense vector PDF pages use an approximate outline that needs review. Drawings that exceed the per-file time limit are listed as failed so the remaining drawings can continue. Adjust `DRAWING_TIMEOUT_SECONDS` in `.env` if needed.

## Use the website

1. Choose or drop a ZIP containing PDF or DXF drawings, then select **Upload and process**. Existing jobs appear under **Saved jobs**. Keep the app running during processing. If the app stops after it has listed the archive's drawings, use **Retry failed files** to resume the interrupted drawings. If it stops before the files are listed, upload the ZIP again.
2. Open a drawing from the review list to inspect its outline and download its original. Fill in material, thickness, and quantity where needed. If the scale is unknown, enter a verified scale or a known physical dimension under **Part name and dimensions**. Confirm the outline and scale against the original when review is required, then save the drawing.
3. Enter the stock dimensions, clearance, kerf, and sheet edge margin, then select **Generate production sheets**. Components of the same material and thickness share sheets. Clearance is the free material between the kerf envelopes. The planner adds the full kerf to the gap between nominal contours and half the kerf at the sheet edge. **Material and rotation options** also accepts additional angles and alternative stock sizes. Alternative sizes are compared by parts placed and total stock area. Open an excluded drawing to see what needs review.
4. Use **Fit parts** for a close-up of the layout or **Fit sheet** to see the full stock. Scrap rate is the percentage of stock area left after subtracting placed part area, with holes counted as unused area. The preview shows the selected sheet's values and expandable job totals. The table below the drawing lists each placed part's outline, part number, thickness and quantity on that sheet. You can drag parts and the app checks the resulting positions against sheet boundaries and spacing.
5. **Download Excel** creates one worksheet per nesting drawing, each with the diagram and its part table. **Download merged PDF** combines all nesting drawings and part tables in one file. Individual sheet PDFs are also available. Print the PDF at actual size for 1:1 outlines.

**Delete job** removes its uploaded archive, retry files, drawing records, and nesting results. Drawing edits require a fresh layout before downloading updated sheets.

Readable drawings with missing or open outlines appear as **Closed outline missing**. You can review their drawing details and original file. Nesting requires a corrected drawing with a closed profile. Files that cannot be read or extracted within the time limit appear as failed.

PDF title blocks and bills of materials can supply plate thickness and per-assembly quantities. Check the source shown in the review notes and enter material grades or quantities that are missing or ambiguous. A matching DXF in the same folder takes precedence over the PDF as the cut profile.

Box and tube sizes report wall thickness and are excluded from flat-sheet nesting. PDF drawings of a plate with a raised threaded boss (a stepped side view, plus either a thread note such as `THREAD M8X1-6H` or concentric circles in the front view matching the boss width) are also excluded, as are purchased fasteners, hoses and hose clamps recognised by name. Flat plates that only have a tapped hole still nest. **Preview DXF layout** uses the displayed scale for unitless profiles and the same contour-based placement as production. It uses known thickness and quantity and leaves PDF export disabled.

The optimizer tries bottom-left and contour-contact positions and checks the actual outline and holes at every accepted placement. It compares placement orders within a time budget. DXF arcs and circles and PDF vector curves are carried through as curved drawing paths. Collision checks use a bounded curve tessellation with a corresponding allowance for clearance and sheet edges. Raster-derived previews and vector curves that cannot be reproduced from the source require a usable vector drawing for production. The nominal PDF contours are printed at 1:1 and use the chosen positions. Kerf and clearance are placement allowances.

`MAX_ARCHIVE_FILES` defaults to 10,000. ZIP extraction uses parallel drawing workers, a per-drawing timeout, and archive size limits. `NESTING_TIMEOUT_SECONDS` defaults to 90 seconds per job. If the first search reaches that limit, the app returns an error instead of saving a partial layout.

## Tests

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
```

## Unreadable drawings

No drawing is ever marked failed because of its contents. A DXF is read with ezdxf's recovery mode if the normal reader rejects it, and a drawing that times out is retried once with a longer limit. Anything still unreadable is listed as "Needs review" with the reason, so you can enter its details by hand or exclude it from nesting.

## Fill missing details in bulk

Use **Set job defaults for missing details** in the sheet setup to enter a common material or verified DXF scale once. The app fills blank fields, skips excluded parts, and calculates DXF length and width from the closed outline. You can set `DEFAULT_DXF_SCALE_MM_PER_UNIT` and `DEFAULT_MATERIAL` in `.env` if they apply to future imports. For PDFs drawn 1:1 and printed at actual size, the scale is 0.352778 mm per point.

## What is read automatically from each drawing

For PDFs the app reads the title block:

- **Scale** from the `SCALE` cell (for example `1:1` or `1:2`). It is used only when the page is a standard ISO sheet (A0 to A4), and it is marked confirmed only when at least two printed dimensions (such as `85` and `30`) match the lengths of lines actually drawn on the sheet at that scale. An unconfirmed scale is still filled in but flagged for review.
- **Material** from the `MATERIAL` cell. `N/A`, `-` or an empty cell counts as not stated. Set `DEFAULT_MATERIAL` in `.env` (for example `DEFAULT_MATERIAL=Mild steel`) to apply one material to drawings that do not state one. It is blank by default, so nothing is assumed unless you choose it.
- **Thickness and quantity** from the title block stock size and the assembly bill of materials, as before.

DXFs with a single valid closed profile, known scale, material, thickness, and quantity can proceed automatically. Source notes and tiny endpoint repairs within tolerance do not require individual confirmation. Approximate PDF outlines, open boundaries, multiple separate outlines, and missing values still need attention.

A same-revision PDF in the same folder can supply a missing DXF material grade from its title block. The app can also verify a unitless DXF's scale when two perpendicular printed dimensions match the profile. PDF drawings that contain a bill of materials are shown as assembly references.

## Higher-yield nesting with free rotation (added 2026-12-12)

**Generate production sheets** now runs two searches and keeps the better layout (fewest sheets, then the
shortest plate length used), so results are never worse than before:

1. the original bottom-left search, and
2. a shape-grid search (`app/free_nesting.py`): for every part and every allowed angle the free space of the
   sheet is searched on a fine grid, so cut-outs and holes of parts already placed are used for smaller parts.
   Each position is then checked on the exact outlines and slid tight against its neighbours. Many part orders
   are tried within the search time.

Settings under the sheet fields:

- **Free rotation – parts may turn to any angle** (on by default): tries every *angle step* (default 15°) plus
  the angles that put each part's own edges square to the sheet. The allowed rotations below are always tried.
  Switch it off to use only the listed angles.
- **Search time (s)** (default 90): longer usually gives a shorter plate. The search stops earlier when it stops
  improving.

Measured on the BOA 950 (TC082-001-036) parts against a shop reference nest with 0/90/180/270° rotation,
10 mm gap and 10 mm edge margin (yield = net part area ÷ plate used):

| Plate | Reference | This app (90 s) |
|---|---|---|
| 16 mm, 1 set, W2000 | 71.1 % (895 mm) | 71.1 % (895 mm, limited by the C-flange width) |
| 10 mm, 1 set, W2500 | 67.0 % | 67.6 % |
| 10 mm, 1 set, W2000 | 64.7 % (1450 mm) | 76.8 % (1222 mm) |
| 16 mm, 7 sets, 2000×6300 | 70.7 % | 71.8 % (one plate; the old search needed two) |
| 10 mm, 5 sets, 2500×6300 | 68.5 % | 74.1 % |
| 10 mm, 4 sets, 2000×6300 | 71.0 % | 72.3 % (73.9 % with 120 s) |

**Rotate a part to any angle:** in the sheet preview click a part, type the angle (or use −90°, −5°, +5°, +90°)
and press **Rotate to this angle** (or Enter). The part turns about its centre; the change is refused with a
message if it would overlap another part or cross the cutting boundary (drag it to free space first).

The preview shows **Plate length used**, **Yield on used length** and **Off-cut left** for each sheet.

**Downloads**

- **Nesting details (Excel)** – `1 Nesting Part List` (thickness, material, source file, quantity nested, flat
  size, net area, weight, cut length, holes / slots and sizes, pierces, cut length × thickness, angles used),
  `2 Nest Summary` (per sheet: plate W × L, length used, parts, net part weight, plate weight, yield on used
  length and full plate, off-cut, layout DXF name, plus each layout drawing and part table) and
  `3 Notes & Checks`. Weights and totals are formulas from the density cell (yellow, default by material:
  steel 7.85, stainless 7.93, aluminium 2.70 g/cm³).
- **Layout DXFs (ZIP)** and a **DXF per sheet**: `NEST_Snn_<thk>MM_<W>x<L>.dxf`, mm, layers PLATE (stock
  outline), PARTS (outer contours), HOLES (inner contours), TEXT (labels such as `005#3`). Curves are polylines
  within 0.05 mm.

`NESTING_COMPANY` in `.env` sets the company line at the top of the workbook (for example
`NESTING_COMPANY=MICRO-TECH CNC PVT LTD – UNIT 2`).

## Recommended drawing details (added 2026-12-14)

After processing, every field a drawing does not state is filled with a recommendation, shown on **Review
drawings** with a yellow **suggested** mark and a note saying where it came from. Change any of them; a value
saved by hand removes its mark. Values read from the drawing text, a BOM or a matching PDF are never replaced.

| Field | Recommended from (first that applies) |
|---|---|
| Scale | DXF unit header, unless it gives an impossible size (e.g. a file saved as metres with mm values → 1,450 km); then the unit that gives a normal size: 1 mm per unit, inch, cm, m. Still needs *I verified the outline and scale*. |
| Thickness | File name: `10MM`, `10 MM`, `T10`, `THK10`, `10THK`, `PL16`, `PLT-16` |
| Material | File name (`IS2062`, `E250`, `E350`, `S355J2`, `SS304`, `SA516`, `A36`, `EN8`, `HARDOX450`, `AL5052`, `CRCA`, `MS`) → the material most used in the same job → the material people confirmed most often on earlier jobs for the same thickness → overall → `DEFAULT_MATERIAL` in `.env` → standard grade IS 2062 E250 (CRCA below 3 mm) |
| Quantity | File name (`4NOS`, `4 PCS`, `QTY-4`, `X4`); 1 for `NEST…` / `LAYOUT…` files; otherwise 1 |

**Job defaults for missing details** also replaces suggested values (but never stated or typed ones), so one
material or quantity can still be set for the whole job.

**Existing jobs** get the same recommendations when the service starts (only empty, unconfirmed fields; a scale
that an earlier version took from an impossible unit header, such as metres for mm values, is corrected too).
**Suggest missing details** (Review drawings) runs it again for the open job at any time.
`/api/health` shows the build, e.g. `{"status": "ok", "build": "2026-12-16 ..."}`: if `build` is missing, the
service is still running the old code and needs a restart.

## Quick nest (added 2026-12-14d)

The **Quick nest** panel at the top of the page runs everything from one ZIP. It uploads the ZIP, reads the drawings, fills suggested values, and nests every thickness on the plate options:

- 1 set on each width in `one_set_widths`;
- each `full_plates` size with the most sets that fit;
- the job quantity on `job_stock`.

It then writes the Nesting Details workbook and the layout DXF ZIP.

API:
- `POST /api/jobs/{id}/quick` with optional options, e.g. `{"one_set_widths":[2000,2500],"full_plates":[[2000,6300],[2500,6300]],"job_stock":[2500,6300],"spacing_mm":10,"sheet_margin_mm":10,"rotation_step":15,"search_seconds":15}` → 202.
- `GET /api/jobs/{id}/quick` returns progress and results.
- `GET /api/jobs/{id}/quick/details.xlsx` and `GET /api/jobs/{id}/quick/dxf.zip` return the files.
- `GET /api/jobs/{id}/quick/svg/{group}/{option}/{sheet}` returns a layout picture.
- `GET /api/jobs/{id}/drawings/{drawing}/view` returns a drawing preview (DXF as SVG, PDF page 1 as PNG). Previews are cached in `jobs/<id>/views`.

Results are stored in `jobs/<id>/quick/`.

## Check before nesting: part list, Rev No, DWG (added 2026-12-14e)

- **Upload:** `POST /api/jobs/files` takes several files in the field `files`. These can be PDF, DXF, DWG, XLSX, CSV, or ZIPs (which are unpacked into a folder named after the ZIP). They are packed into the job ZIP. `POST /api/jobs` (one ZIP) still works.
- **Processing:**
  1. DWG files are converted to DXF inside the job ZIP (`app/dwg.py`; ODA File Converter or LibreDWG `dwg2dxf`; `ODA_CONVERTER` in `.env`).
  2. The drawings are read.
  3. XLSX / CSV part lists are applied (`app/partlist.py`, `app/job_check.py`). Their values win over the drawing text; differences are kept as conflicts.
  4. Missing values are recommended.
  5. Title-block Rev No are read (`app/revision.py`).
  
  Results are stored in `jobs/<id>/check/` (`partlist.json`, `revs.json`, `dwg.json`, `accepted.json`).
- **Check list:**
  - `GET /api/jobs/{id}/check` returns the parts with Rev (title block, part list, file name), thickness / qty per set / material with their source, the thickness groups, the references and the issues (`level` "error" = must fix, "check" = please check).
  - `POST /api/jobs/{id}/check/accept` `{"ids": [...], "accept": true}` accepts issues.
  - Values are fixed with the usual `PATCH /api/jobs/{id}/drawings/{drawing}`.
- **Downloads:**
  - `GET /api/jobs/{id}/quick/layouts.pdf` (all plates, A3 landscape).
  - `GET /api/jobs/{id}/quick/pdf/{group}[/{option}]` and `GET /api/jobs/{id}/quick/dxf/{group}[/{option}]` for one thickness or one option.

## Plate report PDF in the shop's machine-report layout (2026-12-14f)

All PDF downloads of **Nesting from drawings** (all layouts, each thickness, each option) are now made in the layout of the plate reports from the shop's cutting machine (the attached 5mm Trx 12-1, 8mm Trx 5-5-2 and 10mm Trx 2-1 reports). There is one report per nested plate:

- **Page 1:**
  - header: company (`NESTING_COMPANY`), plate name (the layout DXF name), and date and time;
  - **Plan information:** Job, Programmer (the RFQ user who started the nesting), Customer, Machine (`NESTING_MACHINE`), Process (`NESTING_PROCESS`), Process material;
  - the nest picture: grey parts on the plate, part ID numbers, the rapid-traverse path, and the scale `1 : n`;
  - **Plate information:** Plate material, Thickness, Plate dimension (L × W), Min required plate dimension, PlateWeightXPartsWeight;
  - **Production statistics:** Production time, Cutting length, Scrap rate, Rapid traverse length, Number of piercings.
- **Page 2 onwards:** the part table, 10 rows per page, with columns ID, Picture, Item No. / Name (drawing name + `qty;<qty per set>`), Quantity on this plate, Size, Weight, cutting time, cutting length (m) and Customer.

The figures are worked out the same way as in the machine reports (checked against the three attached reports):
- **Weights:** density 7.85 (SS 7.93, Al 2.70).
- **Scrap rate** = 1 − parts weight ÷ weight of the min required plate (10 mm report: 16.1 %).
- **Cutting time** of a part = cut length ÷ cutting speed. The speeds were fitted to the reports: 5 mm 4.7, 8 mm 2.94, 10 mm 2.11 m/min; other thicknesses use the usual HPR130 chart.
- **Production time** = part times + 14.5 s per piercing (5 mm report: 1:34:57 against 1:34:49).
- **Piercings** = 1 + holes per part.
- **Rapid traverse** = nearest-next path between the pierce points.

The times are estimates. The machine's own post-processor stays the reference for real cutting times. Speeds and pierce time can be set in `cad-service\.env` (`NEST_CUT_SPEEDS=5:4.7,8:2.94,10:2.11`, `NEST_PIERCE_SECONDS=14.5`).

No logo is printed; the company name comes from `NESTING_COMPANY`.

## BOM for RFQ from the nesting (2026-12-16)

After nesting, **Nesting from drawings** has a **BOM for RFQ (Excel)** button (`GET /api/jobs/{id}/quick/bom.xlsx`, `<job>_BOM_FOR_RFQ.xlsx`). It is in the same format as the RFQ workflow's **Download BOM template**:

- **Sheet `BOM`:** Level · Parent Part No · Item · Part No · Description · Qty · Material · THK · Length · Width · Weight (kg/pc) · Type (RM/BOP) · Rate · Remarks.
  - **Nested parts:** one PLATE line each, with qty per set, material, THK, blank size (Length ≥ Width) and the net weight of the cut shape.
  - **Remarks:** Rev, cut length, holes, the recommended nest with its yield, the gross kg per piece on that nest, and the source file.
  - **Assembly:** when the upload holds exactly one assembly drawing, it is the level-1 ASSY line and the parts are level 2 under it.
  - **Part-list rows without a drawing** are added as BAR / BOP / PLATE lines, so the structure is complete.
  - **Rate** is left empty, so the RFQ suggests it from the RM master.
- **Sheet `Plate requirement`:** every plate option per thickness, with sets per plate, yield and plate kg per set. The recommended option (best full-plate yield) is marked.

To use it: in **RFQ · Main & sub drawings**, go to **BOM from Excel**, choose the file, then press **Apply Excel BOM**. Lines with the same part number are updated, and new part numbers are added. The RFQ code is unchanged; the file uses the RFQ's existing Excel BOM import. Tested: "9 BOM rows" were detected, and "Excel BOM applied: 0 updated, 9 added" with all values in place.

**Data folder (2026-12-16):** the setup scripts and `start-shared.cmd` now default to `C:\Quotation-Data` (site in `D:\Intranet WebSite\Quotation-approval`).

**Attachment and file paths (2026-12-16).** Everything is stored under the data folder:
- RFQ attachments: `attachments\<id>\`;
- BOM documents: `bom-documents\<branch>\<FY>\`;
- drawing sets: `drawsets\<job>\`;
- SharePoint settings: `sharepoint.json`;
- CAD Nesting: `cad-nesting\`.

The RFQ site stores these by id or by relative name, so they keep working when the whole folder moves. Tested: an attachment uploaded, the folder moved, the site started on the new folder, and the attachment downloaded byte for byte.

The CAD database keeps full paths (job ZIP and drawing file). The CAD service now repairs them when it starts (`app/storage_paths.py`): a path whose file is missing is pointed at the same `jobs\<id>\...` place under the current `cad-nesting` folder. So CAD jobs made in `D:\Quotation-Data` keep working after the folder is copied to `C:\Quotation-Data`.
