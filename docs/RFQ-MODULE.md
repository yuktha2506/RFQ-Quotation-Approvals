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
- **First sign-in:** user ID **Admin**; the password is printed by the server on first start and saved in `data/FIRST-ADMIN-PASSWORD.txt` (or set it beforehand with the `INITIAL_ADMIN_PASSWORD` environment variable). Delete the file after changing the password. A banner on the dashboard asks the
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
| Estimator | Create and cost RFQs, add customers, edit Base Price parameters and existing RM and BOP master records, send for approval, mark approved quotations as submitted |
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
   update or extend the drawing BOM. The importer detects the BOM headings and shows the
   worksheet and header row for review. If the workbook contains several BOM worksheets,
   choose the worksheet you want to apply from the mapping panel.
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

For a matched plate DXF, plasma cutting uses the outside perimeter and the sum of round
hole diameters, both converted from mm to metres. Cut per piece is their sum and total cut
is cut per piece times quantity. The quotation multiplies total cut by the effective rate
in Rs/m, calculated as drawing thickness in mm times the approved `R_CUT` in Rs/m/mm.
Other contours are flagged for review. An entered or previously extracted total can still
be used when the breakdown is unavailable. Welding uses the approved `R_WELD` rate.
A missing process input leaves the corresponding cost cell
empty and is explained in the line remarks; the export does not write placeholder `N/A` text
into numeric cells. Inspection uses the `G_INSP` (100 kg and above), `G_INSP_50` (50-99 kg) and `G_INSP_0` (below 50 kg) per-set values as supplied by the Base Price
Master, chosen by the part's drawing weight in `2 MAIN`. Bend and machining lengths are shown for review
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

6. Open the site. The sign-in screen appears. Sign in as **Admin** with the password from `data/FIRST-ADMIN-PASSWORD.txt`, change the password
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
  a new random password (in `FIRST-ADMIN-PASSWORD.txt`) is created again; the other users must be added again.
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

## 3D. Incoming inspection (IIS)

Tab **Incoming inspection (IIS)**. Links the won quotation to goods receipt: what was costed is what is inspected.

**Inspection plan from a quotation.** Pick a saved RFQ (Won ones are listed first) and press *Build inspection plan*.
- Raw material is grouped by specification (grade check list) and thickness / section. The kg for the lot is the line
  weight (or BOM weight, or L x B x T x 7.85e-6) x quantity through the assembly levels x lot.
- Bought-out lines are listed with their quantity for the lot. Lines with a scope other than MTPL are left out.
- *Customer special requirements* (e.g. UT above 12 mm, E350 for all plates, MTC 3.1) is copied to each IIS.
- *Create IIS* on a row opens a pre-filled sheet; the row then shows the IIS numbers raised and their decision.
- *Export plan (Excel)* gives the plan for Stores / Purchase.

**IIS sheet.** Numbered `IIS/U2/YY-YY/NNNN` by financial year. Two formats, as in the plant's existing sheet:
- `MTC/U2/QA/F-IIS-01` raw material: visual, thickness, width, length, flatness, weight vs invoice (+/-1.5%), heat-no.
  marking, MTC 3.1 review, then the grade checks from the MTC (C, Mn, S, P, CE, yield, tensile, elongation, impact).
- `MTC/U2/QA/F-IIS-02` bought-out / machined: visual, critical dimensions, bore / thread, finish, hardness, material TC,
  marking, quantity (fastener and bush check lists have their own items).
- Header: GRPO no. / date, supplier, invoice / DC, PO, item code, description, grade, qty, heat no., MTC no., storage
  location, customer and quotation number.
- Five observation columns per check. Type a number for measured checks and OK / NOT OK for the others; each row's
  result and the overall result (OK / NOT OK / Incomplete) are worked out automatically.
- The thickness tolerance and minimum yield strength follow the nominal thickness (e.g. 10 mm plate: 9.7 to 10.8 mm;
  E250 yield 250 MPa below 20 mm, 240 MPa for 20 to 40 mm). *Rebuild check list from master* refreshes them.

**QA decision** (checked on the server, not only in the browser):
- Pending / On hold can be set by anyone who can edit. *Accepted*, *Accepted under deviation* and *Rejected* only by
  approvers and administrators.
- *Rejected* needs an NCR number; *Accepted under deviation* needs the deviation text in Remarks.
- The server stamps who decided and when, and locks the IIS. Only an administrator can change or delete a locked IIS;
  an estimator can delete only their own undecided IIS. Every change is in the audit log.

**Exports.** *Export this IIS (Excel)* gives the F-IIS-01/02 layout with live result formulas, overall result and the
Received / Inspected / Approved signature boxes. *Print* opens an A4 landscape print view. *Export register (Excel)*
gives the filtered register (tick *with IIS sheets* to add each IIS as its own sheet, up to 60).

**IIS specification master.** 13 check lists: IS 2062 E250 A / BR / C, E350 BR (used for S355), Hardox 400 / 450,
EN8, EN3B, IS 4923 YST 310 hollow sections, other raw material, fasteners, bushes / bearings, other bought-out. Each has
a match pattern on the grade / description (S275 and S235 map to E250 BR, S355 to E350 BR). The limits are typical
values from the standards and SSAB data sheets: QA must confirm them against the current standard, PO and customer
drawing. Approvers and administrators press *Save defaults as master* once, then edit limits in place.

## 3E. Checks when an RFQ is saved

- **Duplicate RFQ.** Saving a new RFQ for the same customer, main drawing and revision as an existing one asks first
  and lists the existing RFQ numbers and prices. Open the existing one from the dashboard to revise it instead.
- **BOM weight check.** Plates whose BOM weight differs from L x B x T x 7.85e-6 by more than 10% are listed under the
  RFQ screen after saving, so a wrong weight or size is corrected before the price goes out.

## 3F. RFQ tracker - branch-wise and year-wise (Format F/MKT/01)

Tab **RFQ tracker · branch & year**. Keeps the existing enquiry registers in the app and gives them back in the same Excel format.

**Load tracker (Excel).** Pick the tracker workbook (e.g. `RFQ_Tracker_FY25-26.xlsx`). Every sheet is listed:
- Sheets with an enquiry register heading (Sl. No., MTPL ENQ NO., Customer, ...) are ticked; *Remarks* is skipped;
  hidden sheets (TE CUSTOMER, the weekly status sheet) are listed but not ticked.
- **Branch** comes from the sheet name (UNIT 1 / 2 / 3 / 4, UNIT 1 & 4, Additive Manufacturing) and **financial year**
  from the name (2025-26 ...). Sheets without them get a guess marked *guessed - check*; change before loading.
  A blank year means each row takes the year of its received / RFQ date.
- In a combined sheet (UNIT 1 & 4) each row's branch comes from its UNITS column or enquiry number (-U4- = UNIT 4).
- Rows are matched by register + enquiry number, so loading the same or a newer workbook again **updates** rows and
  adds new ones; nothing is deleted unless *Replace* is ticked for that sheet.
- Each sheet's layout is stored: title rows, heading row, column order and headings, widths, styles, the formula
  column (Total value = qty x project value on the UNIT 2 lists), the *Format No.: F/MKT/01* footer and the
  summary block (TOTAL NO OF ENQUIRY, QUOTED, WON, ...).

**Working in the app.** Filter by year, branch, register, status or any text. The tiles give enquiries, quoted, quote
ratio, won, win ratio and the status counts; the *Branch x financial year* table shows the counts per unit and year
(click a number to filter). Choose a register to see its own columns. Click a row to edit it; *New enquiry*
(register selected) takes the next enquiry number of that register (e.g. MTPL/2025-26/046) and today's date.

**Export to Excel (same format).** One sheet per register, in the original sheet order and with the original sheet
names, headings, widths, styles, footer and summary block (counts recalculated, ratios as formulas). The export
follows the filters: pick a branch and / or year to get only those registers and rows. Serial numbers are
renumbered, dates are written as real dates (dd-mm-yyyy), headings are frozen and the filter row is set. Tick
*add branch-FY summary sheet* for an extra sheet with the branch x year status counts.

**Shipped with the tracker.** `templates/tracker-seed.json` holds RFQ_Tracker_FY25-26.xlsx (9 registers, 895 enquiries;
TE CUSTOMER and the weekly status sheet not included). The server loads it once, on start, when the tracker is empty;
after that the tracker is kept in the app (load a newer workbook to update it).

**Dashboards.** The tracker tab shows tiles and charts for the current filters; the RFQ dashboard has an *Enquiry
tracker · all branches* block (current financial year by default, with year / branch pickers): enquiries by month
stacked by branch, status by branch, top customers, workload by assigned person and the oldest pending enquiries
(overdue against the MTPL due date first; click to open).

**Customer-wise RFQ status · branch-wise.** One row per customer (names matched ignoring case, spaces, punctuation and
PVT / LTD / LIMITED / INDIA), with the branches it sent enquiries to, total, status counts (pending, quoted,
potential, won, hold, regret, closed, lost), quote % and win % (of quoted) and the last enquiry date. Click a customer to
see one line per branch; click a branch line to list those enquiries below. Follows the year / branch / register
filters; sort by most enquiries, most pending, most won, latest or A-Z. *Export customer status (Excel)* gives the same
table (customer total line + branch lines), and the main export adds it as the sheet CUSTOMER-BRANCH STATUS.

**Manual entry (New enquiry).** Choose the branch (UNIT 1-4, Additive) and financial year; the enquiry goes into that
branch's register for the year, with the same columns as the Excel sheet and the next enquiry number (continuing the
last number as written, e.g. MTPL/2026-27/E026, U3-RFQ-26-27-052). For a year that has no register yet (e.g. UNIT 4
2027-28) a new register is created in the same format as the branch's latest one (sheet UNIT 4 RFQ LIST_2027-28,
first number MTPL-U4-2027-28-0001); it is exported as its own sheet.

**Customer e-mail & files.** Each enquiry can carry the customer's RFQ e-mail and documents: drag the mail from Outlook
(saved as .msg) or drop .eml, PDF, Office, image, CAD (.dwg, .dxf, .step, .igs) or zip files - max 25 MB each. A .eml
e-mail fills empty Project (subject), Customer representative (sender) and the RFQ / received dates. Files are stored
on the server in `data\attachments\<id>\` (back this folder up with the data folder) and are downloaded only by
signed-in users; estimators can remove only their own files, approvers / administrators any. A 📎 count shows in the
enquiry list. Attachments are not written into the Excel export (the export keeps the register format).

Data notes from the first load (05-12-2026): Additive sheet row 138 (MTPL-U1-FY25-3D115) has RFQ date 27-06-2028,
which puts it in FY 2028-29: correct the date in the app.

## 3G. Last purchase price (LPP) from SAP

**Source.** The SAP purchase / goods-receipt register exported to Excel (columns *Item No., Item/Service Description,
Quantity, Inventory UoM, Price, Posting Date, Customer/Vendor Name, BRANCH, Goods Receipt PO No, Group Name, Canceled*).
Masters & price list → *Last purchase price · SAP purchase register* → **Load SAP register (Excel)** (approvers and
administrators). All sheets of the workbook are read; only RAW MATERIALS and BOUGHT OUT PARTS rows of purchase orders /
goods receipts, not cancelled, in INR, with a price are used; duplicate rows across sheets are counted once.
This build ships `templates/lpp-seed.json` from u2_cost_details.xlsx (3,464 purchase lines, 488 items: 279 raw
material, 209 bought-out), loaded once when the server starts with no LPP data.

**Locked.** Last purchase prices cannot be typed or edited - not in the screen and not through the server (edits are
refused with a note). To update, load a newer SAP register; the table shows last price, date, vendor, branch,
previous price (with % change), 12-month weighted average and min-max, number of purchases; hover a row for the last
8 purchases.

**On the RFQ screen** every line shows a locked *Last purchase 🔒* column (price, date, vendor, branch, SAP item code,
previous price) when a purchase fits the line:
- plates / sheets: same thickness and grade family (E250 incl. S275 / S235, E350 incl. S355, Hardox, SS, EN8 ...),
  exact grade (e.g. E250BR) preferred; latest purchase wins;
- tubes, sections, bars: same shape (SHS, RHS, pipe, angle, channel, beam, flat, round) and size;
- bought-out: same SAP item code, or description match >= 50 % with the same thread size (M12 ...).
With *Recommend from last purchase price* ticked (default) the recommended rate = last purchase price + vehicle
(raw material, Rs 1.50/kg from the RM master) and the note shows the master rate for comparison; purchases older
than 6 months are marked *check*. A rate typed by the estimator (or from Excel) always wins and is marked *entered*.
Untick to go back to master / history rates.

## 3H. BOM in our format (2A RAW MATERIAL)

Below the RFQ lines the screen shows the generated BOM in the company format used for the Hailstone / Propel quotes:
No | MAIN PART (L1) | CHILD PART (L2) | SUB-CHILD (L3) | SUB-SUB-CHILD (L4+) | Description | Plate / Tube / I-beam / Rod /
Section | SIZE | THK / SEC | QTY (per set) | DRG KG / PC | RM KG / PC | RM KG TOTAL | RATE | RM COST | SCRAP (-) | NET RM |
REMARK.
- Numbering 1 / 1.1 / 1.1.1 from the BOM structure; when the drawing has no assembly line, the main drawing number and
  title (e.g. HT45-BEAK-ASSY-1 · HT45-BEAK ASSEMBLY RH) become the L1 row.
- Shaded assembly rows carry the drawing kg, RM kg, RM cost, scrap and net RM of their parts; a yellow TOTAL row closes.
- RATE comes from the RFQ line (entered, last purchase + vehicle, or master); REMARK states grade and rate basis and
  flags drawing weights that differ by more than 10 % from the size.
- *Export BOM (Excel, our format)* writes sheet "2A RAW MATERIAL" with live formulas (RM KG TOTAL = RM KG/PC x QTY,
  RM COST = RM KG TOTAL x RATE, NET = RM COST - SCRAP, assembly rows SUBTOTAL), header block (customer, drawing,
  part name, RFQ no., date, lot) and filters. The BOM follows any change made in the RFQ lines.
- **Edit in place.** Every white box can be changed: part no., description, type (plate / tube / section / rod /
  bought-out / assembly / other), size (plates as L x B), THK, QTY per set (stored as qty per assembly), drawing kg,
  rate (yellow = entered) and your remark. The main assembly number / name (L1) can be changed too.
- **Lines not on the drawing.** *+ Add line (not in drawing)* adds a part under the main assembly; *+ part* on any
  assembly row adds a part under that assembly. Added lines are marked *added*; the system suggests grade and rate
  (last purchase / master) as for drawing lines. *×* deletes a line (with its parts).
- **Save** stores the RFQ (status In costing) with all edits and added lines; reopen it from the RFQ dashboard.
- **BOM report:** *Download PDF* opens the report (A4 landscape, header block, totals, Prepared / Checked / Approved)
  ready to print or save as PDF. *Download Excel* gives one row per main drawing on **2 MAIN** and a separate worksheet for each drawing, using the 2A RAW MATERIAL layout with formulas.

## 3I. Quotation amendments (R00, R01 ...)

- Every quotation carries an **amendment number**, starting at **R00**. It appears in the quotation details, in the
  preview title, in the Excel quotation (Quotation No. "RFQ-... / R01"; from R01 an *Amendment* line with the reason
  and "supersedes R00") and in the file name (Quotation_<customer>_<number>_R01.xlsx).
- Downloading a quotation **issues** that amendment: date, user, price per set, lot total and reason are recorded in
  the RFQ's amendment history (shown at the top of the preview) and the RFQ is saved.
- **Regenerate (same amendment)** refreshes the preview with the current lines and Base Price Master values.
- **Regenerate as amendment R0n** asks for the reason (required), moves to the next number and re-runs the same
  checks; download to issue it. If an issued amendment's price no longer matches, the preview warns and points to
  this button.
- The RFQ dashboard register shows the current amendment (e.g. R01) next to the RFQ number. A price change after
  approval still needs approval again (server rule).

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

The server seeds the 47 Base Price parameters once from `templates/base-price-master-defaults.json`. Parameters added to that file later (G_BEND, G_ROLL, G_INSP_50, G_INSP_0, R_ROD, R_CA6, R_CA25, R_CA26, R_PRIMER) are inserted once into an existing database, without changing saved rates. This also happens on the next Base Price read, so a service that was not restarted still serves them. Administrators, estimators, and users granted `base_price_master_edit` can edit the shared values from **Masters & price list**. Enter a reason and select **Save changes**. The server records each change with the user, timestamp, reason and version.

**Add price / cost parameter** (below the table) adds a new parameter: code (A-Z, 0-9, _), description, category, value, unit and remarks, using the same reason field. Added parameters are listed on the RATES sheet of every new quotation workbook, under the fixed rates, so a formula can refer to them. Only parameters added this way can be removed; the defaults cannot.

**Values found in the supplied quotation workbooks** is stored on the server (`rateEvidence` in `rfq-data.json`, seeded from `templates/workbook-rate-evidence.json`). **Edit table** lets a pricing editor change each row's value type, observed values, sources and finding. The **Rate used in calculations** column holds the Base Price parameters a row is linked to (the template's `links`). Saving changes those master rates in the same version: R_RM sets both R_PL_T and R_PL_K, R_TUBE sets R_SHS, and G_BEND, G_ROLL, M1_R, R_ROD, R_PRIMER, the R_CA tiers and the inspection tiers set their own parameter. R_ROD, R_PRIMER and R_CA6 / R_CA25 / R_CA26 are listed on RATES but are not yet used by any formula.

RFQ snapshots record the Base Price version and values used when saving. Each quotation download retrieves the latest saved values from the server, including when the RFQ was opened before a pricing change. Material-specific master overrides and manually entered quotation line rates take precedence over the Base Price defaults. Yellow workbook inputs remain for manual entry.

## Customer quotation workbook output

The **Generate Quotation** workflow collects customer, enquiry, validity, project and commercial terms, saves them with the RFQ snapshot, and offers a review preview. The layout asset at `templates/quotation-output-reference.xlsx` supplies the formatting for `1 CUSTOMER QUOTE`, `2 MAIN`, and the assembly working sheet. Both summary sheets list each main drawing on its own row, and each drawing has a `03` working sheet. A parent working sheet identifies any separately listed sub-assembly and gives its BOM quantity. The summary counts that sub-assembly on its own row using its full quantity in the set. Company name, address, GSTIN and signatory are configured in `js/company-config.js`.

Final download uses the existing RFQ costing formula and the saved values from the Base Price Master (47 default rows plus any added in the app). It does not require extra names found only in the HAILSTONE reference workbook, nor import those rates. It does not add separate cutting, welding, machining, primer, bending, rolling or fixture calculations that the current RFQ workflow does not support. The quotation preview and `2 MAIN` remarks identify that scope; the existing RFQ engine continues to block lines that lack a usable rate or weight.

Values shown only in the reference workbook remain excluded from the Base Price Master and quotation calculations. Matching Base Price Master parameters are used exactly as saved.

## Drawing sets: 1,000+ drawings from a ZIP or a SharePoint link (2026-12-09)

**Why it changed.** The earlier ZIP upload unpacked and read every PDF inside the browser (twice), then uploaded each PDF separately, and redrew the child list after every file. Around 600 drawings the browser ran out of memory/time, and IIS also refused requests over about 30 MB.

**How it works now (shared server).**
1. *Upload all drawings as one ZIP* sends the ZIP in segments of up to 8 MB. Interrupted requests resume from the last saved byte. If automatic retries are exhausted, **Resume upload** continues the transfer while the page is open. The server queues the ZIP after receiving the advertised file size, then unpacks it and analyses the drawings in separate processes. The server adjusts concurrency based on the remaining drawings, file sizes and available memory, then releases the workers when analysis finishes.
2. Or paste a **SharePoint / OneDrive link** (folder incl. sub-folders, sharing link, or a link to a ZIP) and press **Analyse link**. The server lists the folder through Microsoft Graph, downloads the files (6 at a time, with retry when Microsoft throttles) and analyses them the same way.
3. For a ZIP with several assemblies, put the main PDFs in **Main Drawing** or in part-number subfolders inside it. For example, `Main Drawing/ASM-100/ASM-100-REV-1.pdf` identifies one main drawing. The workflow lists each main PDF and builds its BOM. A main drawing referenced by another assembly stays nested under its parent BOM quantity. Put shared child files in **Sub Drawing**. Assembly-folder copies take priority for their own BOM. The child PDF register shows all uploaded child PDFs and identifies alternate copies when the BOM uses a different file. A ZIP without an explicit main folder continues to use BOM-based master detection.
4. The child PDF list, DXF list and BOM tables show 100 rows per page. The child PDF list supports search and status filters. Open **Assign** or **Change** to choose a BOM line for a child drawing.
   For plate BOM lines, an exact part and revision match can supply length and breadth from a verified closed DXF profile. The BOM dimension inputs show the source. Thickness comes from the PDF, BOM or an explicit DXF thickness annotation. A flat profile by itself cannot establish thickness. Conflicting thicknesses and unverified profiles are shown for review. Opening a previously analysed set after the update refreshes its DXF measurements from the stored files.
5. Uploading the same ZIP or link again shows *already uploaded*: **Edit** opens the saved lines, **Proceed** reuses the server's analysis (nothing is read again).
6. *Drawing sets on the server* lists recent sets (Open, Cancel, Try again; Delete for administrators). A set keeps analysing if the page is closed; reopen the page to see it.

Measured on the test server (2 CPU cores): 1,372-file ZIP (1,201 PDF, 150 DXF, master with a 1,200-row BOM on 30 pages) → analysed in about 4 s on the server, BOM fully built and matched in the browser in about 17 s. A SharePoint folder of 1,201 PDFs: about 18 s.

**Files.** `server-drawset.js` (jobs, ZIP, SharePoint, API `/api/drawset`), `server-drawset-worker.js` (drawing reader process), `js/drawset-admin.js` (SharePoint settings). Data: `DATA_DIR\drawsets\<id>\` (original files for View, results, saved lines) and `DATA_DIR\sharepoint.json` (connection; readable by the service account only). Without the shared server (page opened from a folder) the in-browser ZIP reader is used.

**IT setup (once).**
- Copy the new `web.config` (it adds `requestLimits maxAllowedContentLength` = 4 GB and hides the new server files) and run `setup-secure.ps1` again (it sets the ARR proxy timeout to 15 minutes). Restart the service.
- SharePoint: in Microsoft Entra ID → App registrations → New registration. API permissions → Microsoft Graph → **Application** permission **Sites.Read.All** (or **Sites.Selected** and grant the app read access to the engineering sites) → *Grant admin consent*. Certificates & secrets → New client secret. In the RFQ site: Users → *SharePoint connection*: enter tenant ID, client ID and the secret value, then *Test connection*.
- The server must reach `login.microsoftonline.com`, `graph.microsoft.com` and `*.sharepoint.com` over HTTPS. Behind a proxy: un-comment `HTTPS_PROXY` and `NODE_USE_ENV_PROXY=1` in `start-shared.cmd`.
- Optional settings in `start-shared.cmd`: `DRAWSET_WORKERS` (upper limit on parallel drawing readers), `DRAWSET_MAX_MB` (ZIP size limit, default 4096), `DRAWSET_MAX_FILES` (default 10000).
- Disk: each set keeps its drawings (about the size of the ZIP, unpacked). Administrators can delete old sets from the list.

### SharePoint settings from the front end
On the RFQ screen, next to **Analyse link**, the status shows *SharePoint connected / not connected* and **⚙ SharePoint settings** opens the settings window (also under Users). Administrators paste the tenant ID, client ID and client secret value, optionally a folder link to test, then **Save & test**: the server signs in to Microsoft and, with a test link, opens that folder and counts its PDF / DXF files. Common mistakes are caught (wrong ID format, Secret ID pasted instead of the secret value). **Remove connection** clears it. Other users see the status only. The window includes the IT steps for creating the app registration.
