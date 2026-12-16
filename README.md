# RFQ & Quotation Approvals: Micro Tech CNC Group

Automates the path from **customer enquiry to approved quotation**: drawings and BOMs are read
automatically, material and prices are recommended, quotations are **approved online** (one click,
limits by amount) before they reach the customer, and every step is tracked on a live dashboard with
an audit trail. Users sign in with a user ID and password (first sign-in: user **Admin** with the password printed by the server on first start and saved in `data/FIRST-ADMIN-PASSWORD.txt`, or the one set in `INITIAL_ADMIN_PASSWORD`;
change it immediately). Full guide: `docs\RFQ-MODULE.md`.

**Sign-in needs the service on the server.** Copying the files to IIS alone gives the app without
sign-in. On the IIS server, install Node.js LTS plus the IIS add-ons URL Rewrite and Application Request
Routing, then **double-click `SETUP-SECURE.bat`** in the site folder (click Yes for administrator rights).

## Update 2026-12-16

- **2 MAIN is filled from each drawing's working sheet.** For every drawing row, the raw-material blocks (plate, square tube,
  rectangular tube, rod / bar: RM weight, price / kg, total cost) are formulas that read that drawing's own `03 <drawing no.>`
  sheet, per 1 assembly. The sheet has a new column W, `MAIN CATEGORY`, that says which block each BOM row belongs to. Also
  filled from the same sheet: scrap value (J), total RM weight (W), net RM cost (X), cutting (Y), welding (Z), machining (AA),
  shot blast + paint (AB), bought-out (AI), per part cost (AJ), the weld reference (AS) and a live remark (AR). A block stays
  blank until every row feeding it has a value; the remark says how many parts are still pending. Mark-ups, price and the
  "G. other process" columns are not on the sheets and stay blank. Test: `node tests/main-costs.js`.

## Update 2026-12-10

- **BOSS is a BOM part.** Parts described as BOSS / BOSSES are now treated as made-in-house BOM items (raw material,
  scrap, plasma cutting etc.) and no longer as bought-outs. Other bought-out rules are unchanged.
- **Live formulas in the exported quotation workbook.** The calculated cells on each assembly sheet are now Excel
  formulas instead of pasted numbers: drawing weight total (N), RM weight per piece (O, plate and SHS/RHS tube), RM weight
  total (P), RM rate (Q), RM cost (R), scrap weight / value (S, T), net RM cost (U), the section totals, the PART COST and
  its "pending" note. `2 MAIN` weights and the customer-quote weights now link to the assembly-sheet totals.
  A new **RATES** sheet (last tab) holds the Base Price Master values the formulas use (cutting allowance, density,
  plate / SHS / I-beam rates, vehicle, scrap, cutting, welding, blast, paint): correct a value there, or a thickness,
  size, quantity or rate on a row, and everything recalculates. Manual / master-override RM rates stay as typed values.

## Update 2026-12-05

- **Incoming inspection (IIS)** tab: inspection plan from a won quotation, IIS sheets in the F-IIS-01 (raw material) and
  F-IIS-02 (bought-out) formats with automatic OK / NOT OK, QA decision with NCR / deviation rules enforced on the
  server, Excel export and register, and an editable specification master. See `docs\RFQ-MODULE.md`, section 3D.
- **RFQ tracker · branch & year** tab: load the existing RFQ tracker workbook (all unit / year sheets), keep the
  enquiry registers up to date in the app, and export them again in the same Format F/MKT/01 layout (section 3F).
- **Last purchase price** from the SAP purchase register: locked column on every RFQ line and the basis of the
  recommended rate (+ vehicle); manual rates still win (section 3G). Manual tracker entry by branch / year with
  customer e-mail and file attachments (section 3F).
- Duplicate-RFQ warning and BOM weight check when an RFQ is saved (section 3E).
- No fixed first password any more: a new installation creates a random Admin password (see above).

## Original module: Quotation-Drawing

Upload drawing PDFs, optionally provide an Excel item list, select the required parts, and
download a consolidated quotation workbook.

The legacy single-drawing RM sheet interface has been removed. Its PDF/BOM parser remains as
a shared internal library for extracting drawing data. The quotation workflow reads files
locally in the browser; it does not send drawings to the server.

## Quotation workflows

- **PDF + Excel:** import an `.xlsx` or `.csv` list, confirm column mapping, match exact
  normalized drawing/part numbers, review conflicts, and select rows.
- **PDF only:** when no Excel list is supplied, BOM rows extracted from the drawings become a
  searchable, sortable, paginated selection list. Rows start selected; unselect anything you
  do not want included. Rows can be edited or removed.
- PDF files are hashed for duplicate detection and read sequentially. The original drawing files
  stay in the browser tab; row previews open the source PDF at the extracted page when available.
- Generate one consolidated quotation in the BOM working-sheet layout shown in the
  quotation reference. Its part rows and RM/scrap calculations are built from the selected
  BOM data and default values in `0 BASE PRICE MASTER`. The exported workbook contains one
  quotation sheet and does not include the master workbook or another quotation template.
  The same quotation table can be printed or saved as PDF from the browser preview.
- `.xls` is not supported by the bundled reader; resave it as `.xlsx` or `.csv`.

## Default base-price workbook

The supplied workbook is stored in `templates\base-price-template.xlsx`; the untouched
source copy is `templates\base-price-default.xlsx`. The app reads the `0 BASE PRICE MASTER`
worksheet silently, without displaying rates in the website. To change the default pricing,
edit `templates\base-price-template.xlsx` directly in Excel and save it in place.

The workbook at `templates\base-price-template.xlsx` is used only as the internal source of
default values from `0 BASE PRICE MASTER`. The quotation layout is generated by the app from
the BOM data; it is not copied from a sheet in that workbook. The exported quotation does not
expose the master sheet or other source workbook sheets. Plate and SHS/I-beam categories are
selected from BOM text/geometry; unknown categories must be assigned before quotation generation.

This is a browser-only first implementation, not a secured multi-user upload service: there is
no server-side job queue, database, authentication, persistent file storage, OCR, or audit log.
Refreshing or closing the tab discards the batch and its selections. Do not publish this static
site for confidential or cross-customer document handling. Scanned drawings need OCR, which is
not installed; they are flagged for manual entry. A production deployment needs an authenticated
backend, per-user storage and job isolation before it can meet those requirements.

## RFQ quotation module (main drawing + sub-part drawings + masters)

New screens are added as tabs; the existing Drawing PDF quotation screen above is unchanged.

- **RFQ dashboard** (opens first) — KPIs, monthly / status / customer / cost-mix / material charts,
  overdue list and the RFQ register with status tracking and Excel export.

- **RFQ · Main & sub drawings** — upload the main/assembly drawing (any BOM/title-block layout),
  then child-part drawings: each one updates the *same* BOM line (material, thickness, size,
  weight); sub-assembly drawings add child lines. An optional Excel/CSV BOM creates or updates
  lines by part number. Material grade and rate are suggested from the drawing, the customer's
  history and the RM / BOP masters. Exports an `RFQ Summary` + `RFQ BOM` workbook.
- **Masters & price list** — customer master, raw-material master (all types), bought-out-part
  master and material-usage history, with Excel export/import.

- **Shared data (optional)** — run the data service (`install-service.ps1`) and switch to
  `web.config.shared` so all PCs share one RFQ register and masters, with Windows login,
  daily backups and an audit log. Without it, data stays in each browser as before.

- **Look & feel** — switch between Modern and Classic styles and Light / Dark / Auto mode from the
  header; remembered per PC.

Full description, sign-in, roles, approvals and IIS setup: `docs\RFQ-MODULE.md` (sections 0 and 3B).

### Large drawing ZIPs on the shared server

The RFQ drawing-set upload accepts up to 10,000 files by default. The server streams the
upload to disk and processes one drawing set at a time. ZIP extraction uses up to four
concurrent streams. Drawing analysis adjusts the number of isolated Node processes according
to the remaining drawings, drawing size and available memory. The server releases these
processes as work drains and records a per-file error if a parser exits while reading a drawing.

`DRAWSET_WORKERS` is an optional upper limit on the number of drawing parsers. The default
is eight or the number of available CPUs minus one, whichever is lower, with at least one
worker on single-CPU hosts. The service reads this setting at startup. The existing
`DRAWSET_MAX_MB` and `DRAWSET_MAX_FILES` settings control upload size and file count.

If the browser reports an incompatible drawing-set service after a deployment, check the
scheduled task's working directory on the IIS server:

```powershell
(Get-ScheduledTask -TaskName 'Quotation-RFQ-Data').Actions | Select-Object WorkingDirectory
Invoke-RestMethod 'http://127.0.0.1:8090/api/drawset?op=version'
```

Use the configured backend port if it differs. The task should point to the folder with the
updated site files, and the endpoint should return `protocol: 4` or newer. Run
`SETUP-SECURE.bat` as administrator from that folder using the site's existing data directory
and port to register the task there. Open `api/drawset?op=version` from the same IIS application
URL you use for RFQs. If the direct check works and the IIS check fails, verify that the IIS
rewrite targets the same backend port and retains `appendQueryString="true"`.

## Folder layout

```
D:\Quotation-Drawing
  index.html          the page
  css\app.css         styles
  js\core.js          PDF parsing, costing maths, Excel workbook builder
  js\app.js           retained legacy single-PDF interface code (not loaded by the page)
  js\bulk.js          PDF-only and PDF+Excel quotation workflows
  js\sample.js        retained legacy example data (not loaded by the page)
  js\rfq-parse.js     format-independent drawing / BOM / title-block reader (RFQ screen)
  js\rfq-masters.js   customer, RM and BOP masters, recommendations, costing
  js\rfq.js           RFQ and Masters screens
  js\rfq-dashboard.js RFQ dashboard and register
  js\theme.js         Modern / Classic style and light / dark mode switch
  docs\RFQ-MODULE.md  RFQ module documentation
  vendor\             pdf.js and ExcelJS (bundled, no internet needed)
  web.config          IIS settings
  server.js           secure server: sign-in, roles, approvals, shared data (behind IIS in secure mode)
  login.html          sign-in screen
  js\auth.js          user menu, users & roles, approval box
  web.config.shared   IIS config for secure mode (everything behind sign-in)
  start-shared.cmd    starts the data service
  install-service.ps1 installs the data service as a startup task
  package.json        lets you run  npm start
```

## Run on localhost

Open PowerShell and go to the folder:

```powershell
cd D:\Quotation-Drawing
```

Pick ONE of these:

```powershell
# A) Node.js (https://nodejs.org). No install step needed.
node server.js
#   or
npm start

# B) Python 3
py -m http.server 8080

# C) npx (downloads a server on first use)
npx http-server . -p 8080 -c-1
```

Then open  http://localhost:8080/  in Chrome or Edge.

To let other PCs on your network open it (Node option):

```powershell
$env:HOST = "0.0.0.0"; node server.js
```

Open the page through `http://`, not by double-clicking `index.html`, so the PDF reader works properly.

## Host on IIS

Run PowerShell **as Administrator**.

1. Turn on IIS (Windows 10/11):

```powershell
Enable-WindowsOptionalFeature -Online -All -FeatureName IIS-WebServerRole, IIS-WebServer, IIS-CommonHttpFeatures, IIS-StaticContent, IIS-DefaultDocument, IIS-HttpErrors, IIS-HttpCompressionStatic, IIS-RequestFiltering, IIS-ManagementConsole
```

   On Windows Server use:

```powershell
Install-WindowsFeature Web-Server, Web-Static-Content, Web-Default-Doc, Web-Http-Errors, Web-Stat-Compression, Web-Filtering, Web-Mgmt-Console
```

2. Let IIS read the folder:

```powershell
icacls "D:\Quotation-Drawing" /grant "IIS_IUSRS:(OI)(CI)RX" /T
```

3. Create the site on port 8080:

```powershell
Import-Module WebAdministration
New-Website -Name "Quotation-Drawing" -Port 8080 -PhysicalPath "D:\Quotation-Drawing" -ApplicationPool "DefaultAppPool"
Set-ItemProperty IIS:\AppPools\DefaultAppPool -Name managedRuntimeVersion -Value ""   # static site, no managed code
```

4. Open  http://localhost:8080/

If you prefer a sub-path of the existing Default Web Site instead of a new port:

```powershell
New-WebApplication -Name "Quotation-Drawing" -Site "Default Web Site" -PhysicalPath "D:\Quotation-Drawing" -ApplicationPool "DefaultAppPool"
```

then open  http://localhost/Quotation-Drawing/  (all file paths in the page are relative, so this works).

Allow other PCs through the Windows firewall (port 8080):

```powershell
New-NetFirewallRule -DisplayName "Quotation-Drawing 8080" -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow
```

### Putting it on the Internet

- Point a DNS name at the server and add a binding for it:
  `New-WebBinding -Name "Quotation-Drawing" -Protocol http -Port 80 -HostHeader "quote.yourcompany.com"`
  (remove or change the Default Web Site binding on port 80 if it conflicts).
- Add an HTTPS binding with a certificate in IIS Manager (Sites > Quotation-Drawing > Bindings > Add > https),
  then open port 443 in the firewall. A free certificate from Let's Encrypt via win-acme works well.
- There is no login on this page. If the site is public, restrict it with IIS Authentication,
  IP address restrictions, or put it behind your VPN.

## Updating

Replace the files in `D:\Quotation-Drawing`. The browser may keep old copies for up to an hour
(set in `web.config`), so press Ctrl+F5 after an update.

## Troubleshooting

| Symptom | Fix |
|---|---|
| HTTP 403.14 on IIS | The default document is missing. Check `index.html` is directly inside the site folder. |
| HTTP 500.19 on IIS | A feature used by `web.config` is not installed. Install IIS-StaticContent, IIS-DefaultDocument and IIS-RequestFiltering (step 1). |
| HTTP 401/403 on IIS | Run the `icacls` command in step 2. |
| Page loads but "PDF reader did not load" | `vendor\pdf.min.js` is missing or blocked. Check the `vendor` folder was copied. |
| "No readable text" message | The PDF is a scan. Export the drawing from CAD as a text PDF. |
| Excel file does not download | Allow downloads for the site in the browser. |
