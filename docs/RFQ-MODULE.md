# RFQ & Quotation Approvals: Micro Tech CNC Group

## Purpose

This system automates the work from **customer enquiry (RFQ) to approved quotation**, with an online
approval step, so that:

- **Estimators** quote faster. The drawings and BOM are read automatically, child-part drawings fill in
  their BOM lines, and material and prices are suggested from the masters and each customer's history.
- **Management** controls what goes out. Every quotation is approved online, by one click and by
  amount, before it reaches a customer. A changed price needs approval again.
- **Everyone** sees the status live: dashboard, pipeline, win rate, turnaround, overdue enquiries.
- **Every step is recorded:** who costed, who approved, when and at what price (audit log).
- **Access is secure.** Each person signs in with a user ID and password and gets a role.

**Workflow:**
Enquiry received → Costing (drawings, BOM, recommendations) → Send for approval → Approved or Rejected →
Submitted to customer → Negotiation → Won / Lost.

| Screen | Purpose |
|---|---|
| Sign-in | User ID and password. Explains the system and its workflow |
| RFQ dashboard | Opens first. Workflow strip, KPIs, approvals inbox, charts, overdue list, RFQ register |
| RFQ · Main & sub drawings | One enquiry: main drawing, child-part drawings, optional main and sub-class Excel BOMs, suggested material and rates, quotation, approval |
| Masters & price list | Customer master, raw-material master (all types), BOP master, material-usage history |
| Users (admin only) | User IDs, passwords, roles and approval limits |

Open a screen directly with `index.html#rfqDashboard`, `#rfqWorkflow`, `#mastersPanel` or `#usersPanel`.

---

## 0. Sign-in, roles and online approval

### Sign-in
- **First sign-in:** user ID **Admin**, password **S1L1C0N**. A banner on the dashboard asks the
  administrator to change it. Change it at once (menu at the top right → Change password), because this
  default is written in this document.
- **Passwords** are stored only as salted scrypt hashes in `users.json`, never in plain text. They
  must have at least 6 characters.
- **Lockout:** after 5 wrong passwords a user ID is locked for 5 minutes; after 20 failures from one
  computer, that computer is locked for 15 minutes.
- **Sessions** last 10 hours of inactivity (`SESSION_HOURS`). Signing out, or deactivating a user,
  ends the session at once. A server restart signs everyone out.
- **Everything is protected:** every page, script, drawing template and data request needs a signed-in
  user; only the sign-in screen is public. This applies when the app runs through `server.js`
  (directly, or behind IIS with `web.config.shared`).
- **Forgotten password:** an administrator sets a new one under Users → Reset password.

### Roles

| Role | Can do |
|---|---|
| Administrator | Everything: users and roles, master rates, approve any amount (including their own) |
| Approver | Approve or reject quotations up to their **approval limit** (blank = no limit); change RM / BOP rates. Cannot approve their own request |
| Estimator | Create and cost RFQs, add customers, send for approval, mark approved quotations as submitted. Cannot change master rates |
| Viewer | Read-only: dashboard, register, masters |

Every rule is enforced on the server. The screen also hides what a role cannot use.

### Online approval
1. **Request.** On the RFQ screen the estimator presses **Save & send for approval** and can add a note
   for the approver. Status: *Pending approval*.
2. **Decide.** The quotation appears in the **Approvals** card on the dashboard of every approver who
   may decide it. Approve takes one click. Reject needs a reason. An amount above the approver's limit
   can only be rejected by that approver, or approved by an administrator.
3. **After approval** (status *Approved*), the estimator presses **Mark as submitted to customer**.
   *Submitted, Negotiation, Won* and *Lost* are only possible after approval.
4. **Rejected:** the estimator changes the quotation and sends it again. A pending request can be
   recalled by the requester.
5. **Price changed after approval:** saving a different lot value cancels the approval automatically,
   and the quotation must be approved again. The screen warns before this happens.
6. **Record:** each decision (who, when, amount, comment) is kept on the RFQ, shown under the approval
   box, and written to `audit.log`.

---

## 1. RFQ workflow

1. **Customer.** Type or pick the customer name. If the main drawing's title block has a
   CUSTOMER / CLIENT field, it is filled in for you. A new name can be added to the
   customer master with one click.
2. **Main drawing (PDF or CAD).** Upload a PDF, DXF, STEP/STP, or DWG main / GA / assembly
   drawing. A text PDF BOM becomes the line list (level 0). A CAD model supplies drawing metadata
   and extracted operation lengths; provide the BOM in Excel or add lines manually when the CAD
   file does not include a readable BOM table.
3. **Sub-part drawings (PDF).** Upload the child-part drawings, as many as you like, in any order.
   Each drawing **updates the same BOM line**. It does not add a new line.
4. **BOM from Excel (optional).** Use it to load a BOM when there is no main drawing, or to
   update or extend the drawing BOM.
5. **Review.** Every line shows its material and rate, with the source written under the cell.
   Edit any cell to override it.
6. **Quote.** Set the lot quantity and an optional conversion rate (Rs/kg). Then:
   - **Export RFQ quotation (Excel):** creates the `RFQ Summary` and `RFQ BOM` sheets, with live formulas.
   - **Print / PDF:** opens a print view.
   - **Save RFQ to register:** adds the RFQ to the dashboard register (status *Quoted*) and records
     the materials and rates so future suggestions use them. Saving the same RFQ number and customer
     again updates it (a revision) instead of adding a duplicate. An empty RFQ number is generated as
     `RFQ-YYYYMMDD-nnn`.
   - The form also has **Quote due date** and **Estimator**, which the dashboard uses.

### 1.1 Global drawing formats

Operation lengths are kept separately from overall part dimensions. PDF and STEP annotations
are assigned only when they explicitly label a cut, bend, weld, or machining length. Other
unit-labelled dimensions are shown as candidates for manual review and are never treated as a
process length automatically. DXF LINE, ARC, CIRCLE and polyline geometry is measured in drawing
units and assigned only when it is on a process-named layer (for example CUT, BEND, WELD, or
MACH). Extracted values appear in the line description editor and are included in quotation
working-sheet remarks. The analyzer also surfaces common machining, weld-symbol, bend, cut,
and finishing callouts as review evidence; a hole count, weld size, or bend angle is not treated
as a process length. An assembly-level measurement is not copied onto each BOM part; assign
such values per applicable part.

Cutting and welding costs use the existing approved `R_CUT` and `R_WELD` calculations when the
required measurement is present. A missing process input leaves the corresponding cost cell
empty and is explained in the line remarks; the export does not write placeholder `N/A` text
into numeric cells. Inspection uses the `G_INSP` per-set value as supplied by the Base Price
Master, without an invented weight threshold. Bend and machining lengths are shown for review
but are not priced because the Base Price Master has no approved bending rate or machining-time rule. PDF
scans remain unsupported by OCR and require a text PDF or manual entry. STEP geometry is not
interpreted as a manufacturing operation; only labelled STEP measurements are auto-assigned.
DWG files are converted on the authenticated server using ODA File Converter. Configure
`ODA_FILE_CONVERTER` to its executable path to enable DWG input; PDF, DXF and STEP do not need it.

`js/rfq-parse.js` reads drawings by meaning, not by one fixed layout:

- **BOM table:** it finds the header row by its column names. It recognises, among others,
  ITEM / POS / S.NO / FIND NO, PART NO / DRG NO / CODE, DESCRIPTION / PART NAME,
  QTY / NOS / NO OFF, MATERIAL / GRADE / MOC, SIZE, THK, WEIGHT / MASS / UNIT WT / TOTAL WT and
  REMARKS / MAKE. It reads rows in both directions:
  - header on top, rows below (typical Indian / ANSI style)
  - header at the bottom, rows above (ISO / DIN style)

  Two-line descriptions are joined. A TOTAL WT column is converted to weight per piece.
- **Title block:** it reads values by label. Recognised labels are DRG / DWG / DRAWING NO,
  TITLE / PART NAME, MATERIAL, REV, WEIGHT / MASS, THK, SIZE / BLANK SIZE and CUSTOMER / CLIENT.
  Both `LABEL: value` and a value placed to the right of or under the label are read.
- **Material grades:** IS 2062 E250/E350, IS 4923 YST, S235/S275/S355, ASTM A36 / SA516,
  SS304/316, EN8/EN19/EN24, C45, Q235/Q345, CRCA/HR/GI, aluminium grades, Hardox and more.
- **Existing format:** if the existing `CORE.parseDrawing` finds as many rows or more, its result
  is used. Drawings that already work in the old screen therefore give the same BOM.
- **Scanned PDFs** have no text layer. They are reported as needing OCR or manual entry.

### 1.2 How a sub drawing finds its line

The sub drawing is matched to a BOM line in this order, and the strongest match wins:

1. Drawing number in the title block = part number on the line
2. File name = part number
3. File name contains the part number
4. Drawing number contains the part number
5. Drawing title = line description

What happens next:

- **Matched:** the line takes the material, thickness, length/width and weight per piece
  from the sub drawing. These cells turn green, and the line shows a `Sub drg: <no> r<rev>` tag.
- **Sub-assembly drawing** (it has its own BOM): its rows become child lines under that line.
  The parent becomes `ASSY`, and its cost is the sum of its children. If a drawing for one of
  those children is uploaded later, it is matched to the child line in the same way.
- **Not matched or ambiguous:** the drawing is listed with an **Assign to line…** dropdown.
  Re-assigning or unlinking undoes the changes on the previous line.
- **Detail sheets inside the main PDF** (page 2, 3, … with their own drawing number) are
  applied in the same way.
- Values you typed yourself (material, weight, rate) are never overwritten by a sub drawing.

### 1.3 Excel BOM

Download **BOM template** for the column layout. Columns are detected automatically and can be
changed before applying. The recognised columns are: Level, Parent Part No, Item, Part No,
Description, Qty, Material, THK, Length, Width, Size, Weight (kg/pc), Type (RM / BOP / PLATE /
TUBE / ASSY …), Rate and Remarks.

- If a row's part number already exists, that **same line is updated**.
- If it is a new part number, a line is added. It is nested under its parent when a
  `Parent Part No` or `Level` column is given; dotted item numbers such as `1.2.1` also work.
- Without a main drawing, the Excel file creates the whole BOM.
- `.xls` must be resaved as `.xlsx` or `.csv`.

### 1.4 Part types

Each line is classified as PLATE, TUBE, SECTION, BAR, BOP, ASSY or OTHER:

- **BOP** (bought-out part): fasteners (bolt, screw, nut, washer, Mxx thread), bearings, seals,
  motors, valves, hoses, castors, pads and DIN/ISO standard parts, or a part number containing
  `STD` / `BOP`.
- **PLATE:** a thickness plus a size, for example `LUG 16 THK X 120 X 150`, even when the word
  PLATE is missing.
- **BAR:** DIA / ROUND / ROD / SHAFT / PIN with a diameter.

The Kind dropdown overrides the automatic choice.

### 1.5 Weight per piece

The weight is taken from the first source that has it:

1. What you typed
2. The sub drawing or Excel
3. The drawing BOM
4. An estimate:
   - plate: L × B × THK × 7.85
   - bar: π/4 × d² × L
   - SHS/RHS, pipe, flat or angle: kg/m from the section size × length

The source is shown under the cell.

---

## 2. Recommendations

### 2.1 Material grade (raw-material lines)

| Source | Weight |
|---|---|
| Grade on the drawing / sub drawing / Excel | always used as is |
| Same customer used a grade for this same part number before | very strong |
| Same customer's grades for this part type (same thickness scores higher) | strong, grows with each use |
| Customer master *Default material* | medium |
| Main drawing title-block material | medium |
| Other customers' usage for this part type | weak |
| RM master grades for this type | weak |

A suggested value is shown in *orange italics*, together with the reason and the alternatives.
It counts as a suggestion until you confirm it or type over it.

### 2.2 Rate

- **Raw material:** the best RM-master row for the same type is chosen. Its score improves when:
  - the grade matches (same grade, or the same family such as E250 / E250A)
  - the thickness is within THK min–max
  - a spec keyword appears in the description (for example `SHS 80X80X5`, `ISMB 250`)

  Newer rate dates win ties. The rate used is **basic + vehicle**. RM cost uses the cutting
  allowance (R_CA) and the scrap credit (R_SCRAP × R_SCRAPREC) from `0 BASE PRICE MASTER`,
  the same way as the existing quotation.
- **BOP:** the BOP master is searched by code, then by size tokens (`M16X60`, `M10`) and
  description words. When the sizes differ, the match is rejected. If nothing fits, the last
  quoted rate for this part number is used: this customer's first, then any customer's.
- The last quoted rate is always shown as a reference under the rate.

### 2.3 Quotation totals per set

- Raw material (net of scrap) + BOP + sub-assemblies priced per piece + conversion
  (Rs/kg × weight) = **cost**.
- **Price per set** = cost × (1 + ICC + credit + overheads + profit + packing). The mark-up
  percentages are taken from `0 BASE PRICE MASTER`.
- Lines that still miss a weight or a rate are left out of the price and counted under **Need input**.
- Process costs (cutting, welding, machining, painting) are not broken down in this RFQ quotation.

---

## 3. Masters & price list

| Master | Key fields | Used for |
|---|---|---|
| Customer master | name, code, other names on drawings, default material, currency, contact | customer name list, matching names read from drawings, default grade |
| Raw material master (all types) | code, type (PLATE/SHEET/TUBE/SECTION/BAR/OTHER), grade, size/spec keywords, THK min/max, basic Rs/kg, vehicle Rs/kg, supplier, rate date | RM rate suggestion |
| BOP master | code / part no, description, match keywords, make, unit, rate, supplier, rate date | BOP rate suggestion |
| Material usage | customer, part type, grade, part no, thickness, date, RFQ | material suggestion per customer |
| Price history | customer, part no, kind, rate, cost per piece, date, RFQ | last-quoted reference and BOP fallback |

- **First run:** the RM master (R_PL_T, R_PL_K, R_IB, R_SHS + vehicle) and the BOP master
  (BO_*) are filled from `templates/base-price-template.xlsx`. **Reload rates from base-price
  template** refreshes those rows and keeps everything else.
- **Storage:** in shared mode, masters are on the server for everyone (see 3B). Without the
  service, they are stored in this browser only. **Export masters (Excel)** and
  **Import masters (Excel)** work in both modes. Import updates existing customers, RM and BOP rows by name or
  code, and adds history rows.
- Editing a rate stamps today's date on that row.

---

## 3A. RFQ dashboard

One standard layout for every customer and estimator:

1. **Filter row:** period (This month · 3 months · This FY (April–March) · 12 months · All),
   customer, status, estimator and a search box. Every tile, chart and the register follow these filters.
2. **KPI tiles:**
   - *Quoted value:* price per set × lot.
   - *Open pipeline:* Received, In costing, Quoted, Submitted, Negotiation and On hold.
   - *Win rate:* Won ÷ (Won + Lost + Regretted).
   - *Turnaround:* average days from RFQ date to the first quote.
   - *Overdue / due within 7 days:* RFQs not yet submitted.
   - *Average Rs/kg.*

   Values are shown in Indian format (L = lakh, Cr = crore).
3. **Charts** (plain SVG, no internet needed). Hover any bar for exact figures.
   - Quoted value by month
   - Pipeline by status (count and value)
   - Top customers (the 7 largest plus "Other")
   - Where the price goes: raw material / bought-out / conversion / mark-ups, as % of price
   - Material grades quoted, by kg
4. **Needs attention:** open RFQs that are overdue, due within 7 days, or have unpriced lines.
5. **RFQ register:** a sortable table showing RFQ no, customer, dates, estimator, main drawing,
   lines (unpriced lines in brackets), weight, price per set, lot, lot value, turnaround and status.
   - Change the status directly in the table. Submitted and closed dates are stamped automatically.
   - **Open** reloads the saved lines into the RFQ screen.
   - **×** removes the RFQ from the register; its history is kept.
   - **Export register (Excel)** exports the filtered list.

**Statuses:** Received → In costing → Quoted → Submitted → Negotiation → Won / Lost / Regretted
(or On hold).

**Chart colours:** blue, orange, aqua and amber, each with its own dark-mode step. The palette was
checked for colour-blind separation in both themes. Status is always written as text, never shown by
colour alone.

---

## 3B. Secure shared mode (server)

The Node service `server.js` serves the app behind sign-in and keeps **one** RFQ register and
**one** set of masters for every user. The header shows **Online · shared**. If the network drops it
shows **Offline · changes kept here**, and the changes are sent automatically when the network is back.

**How data is saved**
- Only changed records are sent. Two people editing *different* records never overwrite each other;
  for the *same* record, the later save wins. Other users' changes appear within 20 seconds.
- Every record is stamped with who changed it and when. The register shows this in **Last change**.
- Data saved in browsers before shared mode is uploaded once, the first time each PC signs in.

**Files** (in `DATA_DIR`; `D:\Quotation-Data` when installed as below):

| File | Holds |
|---|---|
| `rfq-data.json` | All RFQs, masters and history |
| `users.json` | Users with hashed passwords |
| `audit.log` | One line per sign-in, failed sign-in, change, approval and user change |
| `backups\` | One copy of the data per day; the last 60 days are kept |
| `server.log` | Service messages |

None of these files can be downloaded through the website.

### Secure shared mode on IIS: one-time setup (PowerShell as Administrator)

1. Install **Node.js LTS** from nodejs.org.
2. Install the IIS modules **URL Rewrite 2.1** and **Application Request Routing 3.0**.
3. Turn on ARR proxying:

```powershell
Import-Module WebAdministration
Set-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Filter system.webServer/proxy -Name enabled -Value True
```

4. Install and start the service. It starts with Windows and restarts itself if it stops:

```powershell
cd D:\Quotation-approval
.\install-service.ps1 -DataDir "D:\Quotation-Data"
```

5. Switch the site to secure mode:

```powershell
Rename-Item web.config web.config.static
Rename-Item web.config.shared web.config
iisreset
```

6. Open the site. The sign-in screen appears. Sign in as **Admin / S1L1C0N**, change the password
   (menu at the top right), then add users under **Users**.

Use HTTPS (an IIS binding with a certificate) if the site is reached from outside your office network,
so that passwords are encrypted on the way. The session cookie is marked Secure automatically on
HTTPS.

### Day-to-day operations
- **Updating the program:** copy the new site files over `D:\Quotation-approval` but keep your current
  `web.config`. Then restart the service with `Stop-ScheduledTask Quotation-RFQ-Data` followed by
  `Start-ScheduledTask Quotation-RFQ-Data`. Users have to sign in again.
- **Restoring a backup:** stop the task, copy `backups\rfq-data-<date>.json` over `rfq-data.json`,
  then start the task.
- **Administrator password lost:** stop the task and rename `users.json`. On the next start, Admin /
  S1L1C0N is created again; the other users must be added again.
- **One PC without IIS:** run `node server.js` and open http://localhost:8080. Sign-in works the same way.
- **Without the service** (plain static IIS with the original `web.config`), the app opens without
  sign-in and keeps data per browser. Approvals need the service. Use this mode only for a quick look,
  not for live work.

---

## 3C. Look & feel: Modern / Classic, Light / Dark

Two switches at the top of every screen. The choice is remembered on each PC.

| Switch | Options |
|---|---|
| Style | **Modern**: graphite header, orange accent, open layout. **Classic**: traditional ERP look with a navy title bar, folder tabs, grey panel headers, fully gridded tables with zebra rows, square corners and the Tahoma font. |
| Mode | **Light**, **Dark**, or **Auto** (follows the Windows light/dark setting). |

All four combinations cover every screen: the sign-in screen (it has its own Modern / Classic and
light / dark buttons), dashboard, both quotation screens, approvals, users, masters and the charts.
The choice made on the sign-in screen carries into the app, and the reverse.
Printed quotations and exported Excel files are not affected.

**After an update:** every CSS and script link in `index.html` and `login.html` carries a version
number (`?v=2026.12.03-4`), so browsers load the new files straight away instead of an old cached copy.
When you change a CSS or JS file yourself, raise that number in both HTML files.

---

## 4. Files

| File | Role |
|---|---|
| `js/rfq-parse.js` | Format-independent BOM / title-block reader, sub-drawing detail, line matching (pure, testable in Node) |
| `js/rfq-masters.js` | Masters storage, classification, weight estimates, material and rate recommendation, costing, Excel import/export |
| `js/rfq.js` | RFQ and Masters screens, tab switching, save / open RFQ |
| `server.js` | Secure server: sign-in, sessions, users, roles, approvals, shared data API, backups, audit log |
| `login.html`, `css/login.css`, `js/login.js`, `css/logo.png` | Sign-in screen |
| `js/auth.js` | User menu, change password, Users & roles screen, approval box on the RFQ screen |
| `web.config.shared` | IIS config for secure mode (all requests go to the sign-in-protected service) |
| `start-shared.cmd`, `install-service.ps1` | Start / install the data service on the IIS server |
| `js/theme.js` | Style and light/dark switch (loaded first, so the page never flashes the wrong theme) |
| `js/rfq-dashboard.js` | RFQ dashboard: KPIs, SVG charts, attention list, register, register export |
| `index.html` | Screen tabs and the two new sections (existing section unchanged) |
| `css/app.css` | Styles appended at the end |

## 5. Limits

- Shared mode keeps all data in a single JSON file, which suits a team of tens of users and some
  thousands of RFQs. For hundreds of concurrent users, move it to SQL Server; the tables are the
  same as the masters export workbook.
- Simultaneous edits of the *same* record: the later save wins. Both are in `audit.log`.
- Approvals are single-level, with an amount limit per approver. The approval is recorded with user,
  time and amount; there is no PDF digital signature yet.
- Sessions are held in memory, so a service restart signs users out.
- Reading drawings depends on the PDF text layer. Drawings exported from CAD work; scanned
  drawings need OCR.
- The layout reader expects one text item per cell (which is normal for CAD PDFs). A BOM saved as
  one long text string per row falls back to the existing parser or to manual or Excel entry.
- Weights read from a sub drawing are taken as **per piece**.
- Imperial (inch / lb) drawings are not converted.

## Base Price Master

The secure server initializes `data.basePrice` once from `templates/base-price-master-defaults.json`, whose 38 entries were taken only from the `0 BASE PRICE MASTER` worksheet. The shared JSON database is the operational source after that first seed; application startup does not replace saved values. Administrators and users granted `base_price_master_edit` can edit rates from **Masters & price list**. Every change requires a reason and is stored in `data.basePriceHistory` with user, timestamp and version. Ordinary `/api/sync` writes cannot modify the Base Price Master.

New RFQs capture a Base Price version and values. Saved RFQ snapshots retain them; opening an older draft does not adopt new values automatically. Use **Re-apply suggestions** to explicitly recalculate a draft with the latest Base Price Master. The existing formula currently consumes raw material basic rates plus vehicle, cutting allowance, scrap rate/recovery, ICC, credit, overhead, profit, packing and exchange rate. Other source parameters remain available in the master but are not automatically charged because the current RFQ engine does not define formulas for them.

## Customer quotation workbook output

The new **Generate Quotation** workflow collects per-quotation customer, enquiry, validity, project and commercial-term fields, saves them with the RFQ snapshot, and offers a review preview. The layout asset at `templates/quotation-output-reference.xlsx` is sanitized and retains only the formatting for `1 CUSTOMER QUOTE`, `2 MAIN`, and `03 HE17000009647`. The other sample worksheets, customer/item data, source filename, named ranges, formulas, and rate tables are removed from the asset. Generated workbooks are configured to contain exactly those three sheets; the assembly sheet name is derived from the current drawing/part number. Formula results are written as values, and the removed rate-table rows are deleted. Company name, address, GSTIN and signatory are configured once in `js/company-config.js` from the existing company letterhead in the reference workbook; update those values there if company details change.

Final download uses the existing RFQ costing formula and the saved values from the 38-row Base Price Master. It does not require extra names found only in the HAILSTONE reference workbook, nor import those rates. It does not add separate cutting, welding, machining, primer, bending, rolling or fixture calculations that the current RFQ workflow does not support. The quotation preview and `2 MAIN` remarks identify that scope; the existing RFQ engine continues to block lines that lack a usable rate or weight.

Values shown only in the reference workbook remain excluded from the Base Price Master and quotation calculations. Matching Base Price Master parameters are used exactly as saved.

---

## Drawing number, description and grade in the customer quotation

- **Drawing No.** is the part's own drawing: the matched child drawing's number, otherwise the BOM part number. It is
  never the number of the main / parent drawing the BOM was read from.
- **Description** comes from the same document as the drawing number: the BOM line (or what you or the customer's Excel
  entered). The child drawing's title is used when the BOM line has no description, or when the child drawing was
  matched under a different number.
- **Grade** is the part's own MATERIAL / GRADE cell. A part without one inherits the sheet's title-block material only if it
  is a fabricated part; bolts, washers and other hardware and sub-assemblies stay blank. "AS PER BOM" is never taken as a
  grade. A grade you type, or one from the customer's Excel, is what the quotation prints. A grade only *suggested* from
  past quotations is not printed.
- The terms block and totals move down with the item rows, so quotations with more than 7 parts keep every description.
- Checks: `node tests/regress.js` and `node tests/build-check.js` (Node 16+, no install needed).
