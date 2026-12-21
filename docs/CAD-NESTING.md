# CAD Nesting menus in the RFQ site (added 2026-12-12)

CAD Nesting Studio (the Python / FastAPI app from CAD.zip) is part of the RFQ site as a separate menu row
**CAD NESTING** under the existing menus:

| Menu | Shows |
|---|---|
| **Upload & jobs** | Upload a ZIP of PDF / DXF drawings, processing progress, saved jobs, retry failed files, delete job |
| **Review drawings** | Drawing list with search, outline preview, material / thickness / quantity / scale, original drawing |
| **Nesting sheets** | Stock size, clearance, kerf, edge margin, rotation options, job defaults for missing details, sheet preview (drag parts) |
| **Downloads** | Excel workbook, merged PDF, single-sheet PDFs |

The four menus show the same CAD app (loaded once), so the job chosen under *Saved jobs* stays selected
when you move between them. The status chip shows whether the CAD service is running; **Open in new tab**
opens the full CAD screen.

## How it is connected

- The CAD app runs as its own service on the IIS server, only on `127.0.0.1:8000` (not reachable from the network).
- The RFQ service passes `<site>/cad/...` to it (`server-cad.js`), **after the RFQ sign-in**. No second login, no extra IIS
  site or port. Viewers can look but not upload, edit or delete; changes are accepted only from the RFQ pages;
  every upload / change / delete is written to the RFQ `audit.log` (table `cad`).
- Nothing in the existing RFQ screens or in the CAD app code was changed. The CAD app files are in `cad-service\`
  exactly as delivered (without `.venv` and `storage`). The new menus come from `js/cad-menu.js` and `css/cad-menu.css`;
  existing files only received added lines (menu buttons and panel in `index.html`, the `/cad/` route in `server.js`,
  two hidden folders in `web.config`, two comment lines in `start-shared.cmd`).

## Setup on the IIS server (once)

1. Copy the update into the site folder (all files, including the folder `cad-service`).
2. Install **Python 3.12 or 3.13 (64-bit)** from python.org → *Customize installation* → tick **Install Python for all users**
   and **Add Python to environment variables**.
3. Run **SETUP-SECURE.bat** again (restarts the RFQ service with the new version).
4. Double-click **SETUP-CAD.bat** → *Yes*. It:
   - finds Python and creates `cad-service\.venv` with the packages from `requirements.txt` (needs internet the first time),
   - keeps CAD jobs and the database in `<data folder>\cad-nesting` (next to the RFQ data, inside its backups' drive),
   - registers the startup task **Quotation-CAD-Nesting** (runs as SYSTEM, restarts itself),
   - checks the CAD service and the link from the RFQ site.
5. In the browser press **Ctrl+F5** → the CAD NESTING menu row appears.

Options: `SETUP-CAD.bat -Port 8010` (if port 8000 is taken), `-Proxy http://proxy:8080` (internet through a proxy),
`-WheelDir D:\cad-wheels` (server without internet: on a PC with the same Python version run
`py -m pip download -r cad-service\requirements.txt -d cad-wheels` and copy that folder), `-DataDir C:\Quotation-Data`.
CAD settings such as `DRAWING_WORKERS`, `DEFAULT_MATERIAL` or `NESTING_TIMEOUT_SECONDS` go in `cad-service\.env`
(copy `.env.example`); restart the task after changing it.

## Day to day

- Log: `<data folder>\cad-nesting\cad-service.log`. Restart: Task Scheduler → Quotation-CAD-Nesting → End, then Run.
- If the menus show **CAD service not running**: run SETUP-CAD.bat again, or start the task.
- Jobs made earlier with the stand-alone CAD app on a PC (its `storage` folder) are not moved; upload those ZIPs again.

## "502 - Web server received an invalid response" when uploading a big ZIP
IIS gave up while passing the upload to the RFQ service. Two limits cause this; this update handles both:
- **IIS proxy (ARR) timeout**: default 30 seconds, while a 466 MB ZIP takes longer over the network. SETUP-CAD.bat now raises it to 1 hour.
  By hand (PowerShell as administrator), then retry the upload:
  `Set-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Filter system.webServer/proxy -Name timeout -Value '01:00:00'`
  Check: `Get-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Filter system.webServer/proxy -Name timeout`
- **Node's 5-minute limit per request** (slow links): `server-cad.js` now allows uploads to take up to 2 hours.
Also needed: the `web.config` from this update (`requestLimits maxAllowedContentLength` = 4 GB). Without it IIS refuses uploads over about 30 MB (error 404.13).

## Higher yield, free rotation and the nesting details package (2026-12-12)
- **Nesting sheets** menu: *Free rotation – parts may turn to any angle* (on), *Angle step* (15°) and *Search time*
  (90 s). Results are never worse than the previous method: both run and the shorter plate wins.
- **Rotate by hand:** click a part in the sheet preview, type any angle → *Rotate to this angle*.
- New figures per sheet: plate length used, yield on used length, off-cut left.
- **Downloads** menu: *Nesting details (Excel)* (part list, nest summary with yield, layout pictures, notes) and
  *Layout DXFs (ZIP)* with layers PLATE / PARTS / HOLES / TEXT, plus one DXF per sheet.
- On the BOA 950 reference parts the yield is equal or higher on every plate option (e.g. 10 mm 1 set on a
  2000 wide plate: 76.8 % instead of 64.7 %; 7 sets of 16 mm fit on one 2000×6300 plate). Details in
  `cad-service\README.md`.

## Recommended drawing details (2026-12-14)
Review drawings now fills missing material, thickness, quantity and scale automatically and marks them
**suggested** (yellow) with the reason; every value can be changed. Sources: the file name (`NEST_10MM_…` → 10 mm,
`…_4NOS` → 4, `…_E250` → IS 2062 E250), the job's other drawings, materials confirmed on earlier jobs, and a size
check of the DXF unit header (files saved as metres with mm values get 1 mm per unit instead of 1000). The job
defaults form can still overwrite suggested values. Details in `cad-service\README.md`.
Existing jobs are filled when the CAD service starts; the **Suggest missing details** button on Review drawings
re-runs it for the open job. Without anything to learn from, material defaults to IS 2062 E250 (CRCA below 3 mm) or
to `DEFAULT_MATERIAL` in `cad-service\.env`. Check the running version at `<site>/cad/api/health` (shows `build`).

## Quick nest: one ZIP in, Excel + DXFs + preview out (2026-12-14d)

**CAD NESTING → Quick nest** is the first CAD tab.

1. Choose or drop the drawings ZIP (PDF / DXF, folders allowed) and press **Upload & nest**. You can also pick a job that is already uploaded.
2. Every drawing is read. Missing material, thickness, quantity and scale are filled with suggested values.
3. Each thickness (and material) is nested on all plate options. No Review step is needed.
   - **1 set** on W2000 and W2500, using minimum length (6300 stock).
   - **Full plate** 2000×6300 and 2500×6300, with as many sets as fit on one plate.
   - **Job quantity** on 2500×6300.
4. When it finishes, you get:
   - **Nesting details (Excel)**: part list, nest summary with layout pictures, and notes and checks. Type the sets to cut in the yellow cell C4.
   - **Layout DXFs (ZIP)**: one DXF per option, for example `NEST_16MM_FULLPLATE_2000x6300_7SETS.dxf`.
   - A table per thickness with yield, used length and off-cut. Click a layout picture to see it large.
   - **Drawings**: a preview of every drawing. **View** opens it in the website (zoom with the buttons or Ctrl+wheel). **Open in eDrawings** downloads the original file; it opens in eDrawings when eDrawings is the program for .dxf/.pdf on that PC. eDrawings is installed on each user's PC as normal; nothing is installed on the server.
5. A yellow note lists drawings that used suggested values. Check them under **Review drawings**, then press **Run again**.

**Plate options** (under the upload box) change the widths, plates, spacing, edge margin, rotation step and search time for the next run.

A full run takes about 2–5 minutes for 10–20 drawings, depending on the search time. You can leave the page; the result is kept with the job.

## Nesting from drawings: check before nesting (2026-12-14e)

The first CAD tab is now **Nesting from drawings** (it replaces "Quick nest"). It has four steps.

1. **Upload.** Choose or drop the drawings: PDF, DXF and DWG files, plus the part list (XLSX / CSV). They can be loose files or one ZIP. Folders inside a ZIP are fine.
2. **Check.** Every drawing is read, and the screen shows a table per thickness with these columns: Part, **Rev**, Thk, **Qty / set**, Material and size. Under each value it shows where the value came from: *part list*, *drawing*, *file name*, *assumed* or *typed*. Above the table is the list **Before nesting**:
   - **Must fix** (nesting waits for these):
     - Rev mismatch: the title block Rev differs from the part list or the file name.
     - Two drawings of one part.
     - A part-list row with no drawing.
     - A drawing value that differs from the part list.
     - A DWG that could not be converted.
     - Missing thickness, qty or material.
     - Qty not stated anywhere.
     - Drawing units not stated.
     - A drawing that cannot be read.
   - **Please check** (does not block):
     - Thickness or qty taken from the file name.
     - Material suggested.
     - No Rev in the title block.
     - A drawing that is not in the part list.
     - A part-list row marked "not nested".
   - Fix a value by typing it into the table. **Leave out** removes a drawing from nesting. **Accept** confirms an item as it is. **Re-check** reads the list again.
3. **Nesting.** It starts by itself when nothing is left under Must fix. Otherwise press **Generate nesting** (or **Generate nesting anyway**). Every thickness is nested on all the plate options.
4. **Result and download.** Per thickness, you get a parts table (Rev, qty per set, and qty in each option) and the options with yield, layout pictures and downloads:
   - for each option: **PDF** and **DXF**;
   - for each thickness: **PDF** and **DXF ZIP**;
   - for everything: **Nesting details (Excel)** (now with a Rev column), **All layouts (PDF)** and **All layouts (DXF ZIP)**.
   - **Check list** opens the check again; **Run again** nests again with the current values.

**Part list (XLSX / CSV).** The header row is found automatically. Columns are matched by name:
- Part No / Drawing No / Child part no;
- Rev / Revision;
- Thk / Thickness (or "16 THK" in the description);
- Qty / Set (preferred over Qty / Total qty);
- Material / Grade;
- Description.

Rows are matched to drawings by part number, ignoring `-DXF`, `-REV-1`, `_16MM_4NOS` and the extension. Part-list values win over the drawing text; any difference is listed as Must fix.

**Rev No** is read from the drawing title block:
- PDF: the `REV` / `REV NO` label with its value, or the last row of a revision table.
- DXF: a `REV` attribute in the title block, or `REV` text with its value.

The title-block Rev of a part's PDF also applies to its DXF. PDFs in a `PDF/` folder and DXFs in a `DXF/` folder are paired by part number. Before this change, such a PDF could be nested as an extra part.

**DWG** files are converted to DXF on the server with the free **ODA File Converter**. Install it on the IIS server; it is found under `C:\Program Files\ODA` automatically, or set `ODA_CONVERTER` in `cad-service\.env`. Then restart the task `Quotation-CAD-Nesting`. SETUP-CAD.bat reports whether it was found. Without it, DWG files are listed as Must fix ("send as DXF"). LibreDWG's `dwg2dxf` also works.

**Not changed:** the other CAD tabs (Upload & jobs, Review drawings, Nesting sheets, Downloads) and the RFQ menus. Excel formulas are unchanged; the Rev column was added at the end of the part list.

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
