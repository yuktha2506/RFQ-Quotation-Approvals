# Nesting tab (CAD Nesting Studio inside the RFQ site, added 2026-12-16)

The RFQ site has a new tab **Nesting** after *Masters & price list*. It shows CAD Nesting Studio (the code from the
`CAD_Nesting` folder) with all of its features unchanged: upload a ZIP of PDF / DXF drawings, saved jobs, review drawings,
generate production sheets, drag parts on the sheet preview, and download Excel / merged PDF / 1:1 PDF / single-sheet PDFs.
**Open in new tab** opens the same screen full size. The chip next to it shows whether the CAD service is running.

## How it is connected

- The CAD code is in `cad-service\` (from `CAD_Nesting`, without `.venv`, `storage` and the sample PDF / SVG files).
  It runs as its own Python service on this server only: `127.0.0.1:8000`.
- The RFQ service passes `<site>/cad/...` to it (`server-cad.js`) **after the RFQ sign-in**: no second login, no extra IIS
  site or port. Viewers can look and download but not upload, edit or delete. Every upload / change / delete is written
  to the RFQ `audit.log` (table `cad`).
- The only change inside the CAD code: the page and `app.js` call `api/...` and `static/...` instead of `/api/...` and
  `/static/...` (relative addresses), so they work under `<site>/cad/`. Run on its own, the CAD app behaves as before.
- Added files: `server-cad.js`, `js/nesting.js`, `css/nesting.css`, `start-cad.cmd`, `install-cad-service.ps1`, this note.
  Existing files only received added lines: the tab, panel, stylesheet and script in `index.html`; the `/cad/` route and a
  block on serving `cad-service` files in `server.js`; two hidden segments in `web.config` and `web.config.shared`.

## Setup on the IIS server (once)

1. Copy the site folder, including `cad-service`.
2. Install **Python 3.10 or later (64-bit)** from python.org, *for all users*, with *Add Python to environment variables*.
3. PowerShell as administrator, in the site folder: `.\install-cad-service.ps1`
   (same `-DataDir` as for `install-service.ps1` if you used one). It creates `cad-service\.venv`, installs
   `requirements.txt` (needs internet the first time), and registers the startup task **Quotation-CAD-Nesting**.
4. Restart the RFQ service (`.\install-service.ps1` again) so it has the new `server.js`, then press **Ctrl+F5** in the browser.

CAD jobs and the CAD database are kept in `<data folder>\cad-nesting`, next to the RFQ data. Log:
`<data folder>\cad-service.log`. Other CAD settings (`DRAWING_WORKERS`, `DEFAULT_MATERIAL`, `NESTING_TIMEOUT_SECONDS`, ...) go
in `cad-service\.env` (copy `.env.example`); restart the task after changing it. If port 8000 is taken, use
`-Port 8010` and set `CAD_PORT=8010` for the RFQ service as well.

Jobs made earlier with the stand-alone CAD app (its `storage` folder) can be kept: stop the task, copy the contents of
`CAD_Nesting\storage` into `<data folder>\cad-nesting`, start the task.

**Long nesting runs through IIS:** *Generate production sheets* waits for the result. SETUP-SECURE.bat already sets the
IIS proxy (ARR) time limit to 15 minutes, which covers the CAD nesting time limits. If IIS still answers 502, check it
(PowerShell as administrator):
`Get-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Filter system.webServer/proxy -Name timeout`

## Running on a PC for testing

`start-cad.cmd` (creates `cad-service\.venv` on first run), and `node server.js` in another window. Then open the
site → **Nesting**.

## Merge with the RFQ additions (2026-12-16b)

The CAD_Nesting code and the RFQ additions (check before nesting, part list, Rev No, DWG, plate reports, BOM for RFQ)
are merged in `cad-service\`. Copying the earlier UPDATE ZIP over CAD_Nesting had replaced `app\main.py` and
`app\static\index.html`, so the service stopped at start-up (`ImportError: cannot import name 'usage_summary'`).

- `app\main.py`: the CAD_Nesting version, with the RFQ endpoints added. Its record building (BOM series, latest revision,
  plate labels) is unchanged; it moved into `_nesting_records()` so "Nesting from drawings" uses the same rules.
  Part-list files (XLSX / CSV) are references, never parts. Parts can again be turned to a typed angle on the sheet preview.
- `app\static\index.html`, `app.js`, `styles.css`: CAD_Nesting's screen and settings (auto width, compact blocks, series
  only, main part number) plus the "Nesting from drawings" panel at the top, the "Suggest missing details" button and the
  per-sheet DXF download.
- `app\nesting.py`: the CAD_Nesting engine, used by "Generate production sheets", with `layout_usage` / `usage_summary`
  added. "Nesting from drawings" uses `app\quick_engine.py` (free-rotation search tuned for its many short nests:
  BOA 950 at the default 15 s search takes about 4 minutes, 16 mm 7 sets on 2000 x 6300, 10 mm 1 set W2000 76.8 %).
- `app\processing.py`: after reading the drawings it applies the part list, recommends missing values, reads the
  title-block Rev No; DWG files are converted first (ODA File Converter).
- `app\extraction.py`: an impossible DXF unit header (e.g. metres for a drawing in mm) is not trusted; the CAD_Nesting
  rule then reads a plausible size as 1 mm per unit (flagged).
- Tests: 147 pass (CAD_Nesting 89 + RFQ additions 58).
