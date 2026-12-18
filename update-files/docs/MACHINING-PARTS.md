# Machining parts tab (added 2026-12-16)

The **Machining parts** tab (after *Nesting*) keeps the drawings and 3D models of machined parts and works out what to buy
and how much material is removed.

## Use
1. **New upload:** optional name, customer and RFQ no. Choose or drop the files, several at once or one ZIP:
   - PDF drawings;
   - STEP / IGES 3D models (`.stp .step .igs .iges`);
   - DWG / DXF files.

   Press **Upload**. Files can be added to a set later with **Add files to this set**.
2. **What is read:**
   - **3D models** are read on the server: every body with its size (L × W × T, L ≥ W ≥ T), volume and surface area. This takes about 20–40 s per model, and the screen updates by itself.
   - **PDF drawings:** the part table is read (S.No / Part No / Length / Width, plus Thk / Qty / Material when present), with the tolerance note (for example ±0.02 mm). Values in brackets, such as (1698), are read too.
   - **DWG / DXF files** are kept for download and reference. Their sizes are not read.
3. **Parts table:** each 3D body is matched to its drawing row by length and width (±2 mm, or 0.2 % of length). The table shows the drawing L × W with the difference (Δ), the raw block, qty, block and part weight, the material removed (kg and %) and the surface area.
   - **Raw block** = model size + allowance per side. Length and width are rounded up to 5 mm. Thickness is rounded up to the next standard plate (… 40, 45, 50, 56, 60 …).
   - **Weights** = block / part volume × density. Set the **allowance**, **material** and **density** per set and press Save; qty can be changed per part.
4. **Checks:**
   - a file name that does not match its drawing row (e.g. *E 54inch* file = *E 60"* in the drawing table);
   - bodies with no drawing row, and drawing rows with no model;
   - unreadable files;
   - tolerance notes.
5. **3D view:** **View** shows the model in the page, with the selected body in orange. Drag to rotate, right-drag to pan and use the wheel to zoom; the Iso / Top / Front / Fit buttons set the view. **Open / Download** give the original files.
6. **Register:** search by set, file or part number. **Excel** exports one set; **Export register (Excel)** exports all the sets shown. The Excel sheet has live formulas for block / part / removed weight.

## Storage and rights
- Everything is kept in `<data folder>\machining\<set>\`: the original files, the model data and the 3D meshes, inside `C:\Quotation-Data`.
- Viewers can look and download. Estimators delete only their own sets; approvers and administrators can delete any set. Every upload, change and delete goes to `audit.log` (table `machining`).
- The STEP reader is OpenCascade (`vendor\occt`, occt-import-js 0.0.23, LGPL), running in its own Node process (`server-machining-worker.js`), one model at a time. The 3D view uses three.js 0.187 (`vendor\three`, MIT).
- Nothing is loaded from the internet, and no new Windows software is needed.

## Files
- **Added:** `server-machining.js`, `server-machining-worker.js`, `js/machining.js`, `js/machining-viewer.js`, `css/machining.css`, `vendor/occt/*`, `vendor/three/*`, this note.
- **Changed (lines added only):**
  - `index.html`: tab, panel, stylesheet, script;
  - `server.js`: the `/api/machining` route.

## Tested with the sample files
- **Inputs:** Top_Plate.pdf, Bottom_Plate.pdf and 3D_Model.zip (C 48, E 54, E 72 STEP models).
- **Reading:** all 3 models were read in 23–35 s each, with 2 bodies per model (bottom plate W 460 × T 39.1, top plate W 420 × T 35.3).
- **Matching:** all 6 bodies matched their drawing rows (Δ length 0.4–1.0 mm).
- **Check raised:** "E 54inch" is the E 60" size (1699 mm, drawing 1698).
- **Weights:** with steel 7.85 and 5 mm per side, the raw blocks total 1,886 kg, the parts 1,067 kg, and 820 kg (43.5 %) is removed.

## Update 2026-12-16d: PDF is the master, cross-checked against STEP
- Sets with the same RFQ no and customer are read together. You can upload the PDF drawings in one set and the STEP models in
  another; both sets show the same parts, and the files of the other set are listed under Files (in set ...).
- One line per part from the PDF table: L × W × T from the PDF; a size missing in the PDF is taken from the STEP model (italic).
- Every PDF row is cross-checked with one STEP body and every body is used once: PDF = STEP, PDF ≠ STEP (sizes differ:
  Check, the PDF sizes are used), no STEP (weight estimated from the box), not in PDF (body in no drawing table).
- No duplicates: the same file (name and size) uploaded twice in a set is skipped; the same file in two linked sets, and the same
  PDF row in two PDF files, are counted once. The Excel register lists each RFQ job once.
