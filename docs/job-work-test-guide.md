# Job Work — test it yourself on the test copy

This is a full copy of the ERP running on this computer, with its own test database.
**Nothing you do here reaches the live ERP or the live database.** Save, send, delete — all of it stays on this computer.

---

## 1. Open it

- Open **http://localhost:3301** in Chrome.
- If the page does not open (for example after a restart), start the test copy:
  1. Open the folder `C:\Users\User\Desktop\ld-erp-jobwork\e2e`.
  2. Right-click **start-job-work-test.ps1** → **Run with PowerShell**.
  3. Three windows open (test database, test API, test website). Leave them open.
  4. Wait about a minute, then open http://localhost:3301. The first page can take another minute.
- To stop it, close those three windows.

## 2. Sign in

- Email: **admin@ldcottonmills.com**
- Password: the demo password of the test database. Open
  `C:\Users\User\Desktop\ld-erp-jobwork\packages\database\prisma\seed-core.ts`, find the line with
  `bcrypt.hash('` — the password is the text inside the quotes. (It is not your live password.)

## 3. The test orders

Seven orders and one set of rolls are ready, each at a different point of the job work flow. They are set **HMWY4**:

| | Order | Where it stands | What to try |
|---|---|---|---|
| A | **MO-2627-MO0069** | Complete outsource to Shree Button House, 100 pcs. Nothing sent yet. | The whole flow from the start: request, approve, send, receive, QC, settle. |
| B | **MO-2627-MO0070** | Complete outsource. All sent. 95 of 100 back and passed Incoming QC. 5 still due. | Receive the last 5, leftover back, settle. |
| C | **MO-2627-MO0071** | Washing done outside at Capital Fasteners & Snaps, after Final QC. Bundle B001 (60 pcs) is with them. B002 (40 pcs) waits at Final QC. | Send B002 to the washer, then receive both back. |
| D | **MO-2627-MO0072** | Cutting done by Shree Button House. 150 m denim already sent to them. Nothing cut yet. | Lay with the job worker, then receive the cut pieces. |
| E | **MO-2627-MO0073** | Cut by Shree Button House, stitched by Capital Fasteners & Snaps. 100 pcs wait at Cutting QC. No thread given to the stitcher yet. | See the thread they are still owed when you send to the stitcher. |
| F | **MO-2627-MO0074** | Mixed material for Rajmandir Garments, complete outsource. The denim is the customer's own (2 rolls, no value on their receipt). Buttons and thread are ours. Nothing sent yet. | Send the customer's own denim on Job Work Out. |
| G | **MO-2627-MO0075** | Complete outsource to Capital Fasteners & Snaps, sent in **two lots**. Lot 1: a denim roll scanned (**JW-2627-0142**) and the buttons (**JW-2627-0143**). Lot 2: a denim roll picked by hand, "Scanner not working" (**JW-2627-0144**), and the thread (**JW-2627-0145**). 40 of 100 pcs back. | Print each challan. See how each roll went and what has come back. |
| H | — | Three rolls of our own poplin (FAB-COT-001) in the Fabric Godown: **PK-JPHMWY4-1** (30 m), **PK-JPHMWY4-2** (35 m), **PK-JPHMWY4-3** (40 m). | Send out on its own: scan a roll, or tick one with a reason. |

Denim rolls for order A, oldest first: **PK-JWHMWY4-1** (40 m), **PK-JWHMWY4-2** (50 m), **PK-JWHMWY4-3** (60 m), **PK-JWHMWY4-4** (70 m).
The customer's denim for order F: **FAB-DEN-001-2627-00111** (80 m) and **FAB-DEN-001-2627-00112** (70 m).

**Want a fresh set?** Right-click `e2e\new-job-work-test-orders.ps1` → **Run with PowerShell**. It prints the new order numbers (A to G), the challan numbers of order G and the roll codes. The newest set always holds the oldest rolls, so oldest-first works on it.

**Test values to type:** e-way bill `123456789012` (any 12 digits). Job worker challan numbers: anything, e.g. `TC-001`.

---

## 4. The tests

Each test says where to click and what you should see. Tick it off when it matches.

### Part 1 — BOM with job work
1. **Masters → Bill of Materials → New BOM.** Pick a style and colour.
2. Next to the routing, press **Edit routing**: it opens on top of the BOM. Cancel brings you back to the BOM, still filled in.
3. Add a material: its rate box starts empty. **Use from Item** fills the Item Master's rate.
4. **Save and continue** → on costing, **Add job work**: each row asks for a process and a **job worker**.
5. Press **Complete outsource**: it asks first, then keeps one Complete outsource row.
6. In the job worker box, choose **…as a new job worker**: the supplier form opens over the BOM. Save it — it is picked on the row and the BOM stays open.

### Part 2 — Sales order → MO, filled from the BOM
1. **Sales → Sales Orders → New**, pick a style whose BOM has job work (style **LD-SH-2601** has one).
2. The line shows **Job worker** and **Job work ₹/pc**, marked "from the BOM". You can change both.
3. **Save as draft** saves at once (no preview).
4. From the order, press **Job Work Out** (beside Plan production): the New MO form opens with **How it's made = Complete outsource**, the job worker and the rate already filled.

### Process-wise outsourcing
1. In the New MO form, choose **Some processes outside**.
2. Press **Outside** on Stitching and on Washing: each asks its own job worker and rate, filled from the BOM.
3. **Final QC** cannot go outside — it stays with us.

### Mixed material sourcing
1. On a sales order, **Order type** has three choices: **Our material**, **Customer's material**, **Mixed**.
2. Choose Mixed: a markup box appears ("ours billed at cost + 10%").
3. On the MO's **Materials** tab, each material says whose it is, and you can switch one material between ours and the customer's.

### Part 3 — Job Work Out from the order (order A)
1. **Production → Manufacturing Orders →** open **MO-2627-MO0069** → press step **3 Job Work Out** at the top. (On a "Some processes outside" order this step is called **Job work**.)
2. Press **Request Job Work Out**. Tick only **some** materials (e.g. denim only). Press **Request**.
3. **Inventory → Job Work Out**: the request says **Waiting for approval**. There is no Send out yet.
4. Press **Approve**. Then **Send out**.
5. Without an e-way bill, Send out stops and says why. Type `123456789012`.

### FIFO sticker scanning (oldest roll first)
1. In the Send out window, denim goes by its roll stickers. Type or scan **PK-JWHMWY4-1**: it is accepted.
2. Try **PK-JWHMWY4-3** while an older roll is still in stock: it asks **why** you are skipping the older roll, from a list.
3. **Issue now** picks the oldest rolls for you.

### Manual issue with a mandatory reason
1. For buttons or thread (no sticker), press **Add without scanning**.
2. It will not add until you pick a reason (No scanner here, Scanner not working, Sticker damaged, Urgent, Other).
3. The printed challan later shows what went without scanning, and why.
4. The same rule works in **Inventory → Material Requisitions → Bulk Issue** and the Issue window.

### Combined QR (one QR for the whole send)
1. In the Send out window, press **Send from phone**: one QR for the whole send, from the trims store.
2. On the test copy a phone cannot reach this computer, so open the link shown under the QR on this computer instead.
3. The phone page lists every box. Each must be scanned, or ticked with a reason. **Send** makes one challan.
4. Opening the same link again says **Already sent**.

### Partial dispatch and multiple challans
1. Send only part of the request (e.g. denim now, buttons later).
2. The request shows what was sent and what is **still to send**.
3. Send the rest: a **second challan** on the same request. Both are listed on it.

### Order G — one order sent in lots, each challan on its own
1. Open **MO-2627-MO0075** → step **3 Job Work Out**. It lists four challans: two for lot 1 and two for lot 2. (Denim leaves from the Fabric Godown and trims from the Trims store, so each lot makes one challan per store.)
2. Each challan keeps its own rolls, quantities and dispatch details. Lot 1 went on vehicle **MH04AB1234**, lot 2 on **MH04CD5678**.
3. **Inventory → Job Work Out**: the list shows a simple status for each challan:
   - **JW-2627-0142** and **JW-2627-0144** (denim): **Sent**. Nothing has come back yet.
   - **JW-2627-0145** (thread): **Partially received**. 4 of 10 came back.
   - **JW-2627-0143** (buttons): **Short received**. 792 came back and 8 were wasted.
   - A challan with everything back says **Received**.

### The printed delivery challan
1. **Inventory → Job Work Out** → a challan's row → **View / print**. Try **JW-2627-0142**, **0143**, **0144** and **0145**.
2. Check it from top to bottom:
   - **Top:** the company name, address and GSTIN, lined up with the logo if one is set. Then **DELIVERY CHALLAN**, with "Job Work — Material Sent for Processing" under it.
   - **Dispatch and job worker:** vehicle, transporter and e-way bill; the job worker's name, address and GSTIN.
   - **Material owner:** ours, the customer's, or both. The challan says the goods go for processing and stay the owner's property.
   - **Goods table:** Item code, Description, HSN, UOM, Quantity, Unit value, Total value.
   - **Stickers sent:** each roll's code, lot and quantity, and how it went. **Scanned** on JW-2627-0142. **By hand** with the reason "Scanner not working" on JW-2627-0144.
   - **Return status:** on JW-2627-0145 it says **Partially received**, and on JW-2627-0143 **Short received**. Each shows Sent, Received, Short received and Pending. Under it, **Return receipts** gives our return receipt number and date, and the job worker's challan number (e.g. TC-G3-…). A challan with nothing back yet, like 0142, has no return table.
   - **Totals:** Total items, Total rolls / stickers, Total quantity, Declared material value.
   - **Declaration:** in short numbered points.
   - **Signatures:** three blocks. Authorised signatory, Transporter, and Received by job worker (Name, Date, Signature and stamp). The declaration and the signatures stay together on one page.
3. Print **JW-2627-0047** (an older test challan). It has a **Sticker-wise return** table: which rolls are back and which are still pending.
4. The page is black and white, with no coloured boxes.

### Send out on its own — scan, or tick with a reason (set H)
1. **Inventory → Job Work Out** → **Send out**.
2. Job worker **Shree Button House**, process **Washing**, leaves from **Fabric Godown**, item **FAB-COT-001** (poplin). The line shows **Rolls going out**.
3. Type a quantity bigger than the poplin that has no sticker. An amber box asks **why** it goes without scanning.
4. Clear the quantity. **Tick** roll **PK-JPHMWY4-1**. The roll says **Ticked**, and the amber box asks why.
5. Press **Send out** without a reason. It stops and says "ticked, not scanned. Scan it, or pick why".
6. **Scan** (or type in the scan box) **PK-JPHMWY4-2**. That roll says **Scanned**. (Scanning a ticked roll also turns it to Scanned.)
7. Pick the reason **Scanner not working**. Press **Send out**. The preview shows PK-JPHMWY4-2 as **Scanned**, and PK-JPHMWY4-1 as **By hand** with the reason.
8. **Confirm & Save**. The list says **Sent**. **View / print** shows the same Scanned / By hand lines.

### Part 4 — Garments back and Incoming QC (orders A or B)
1. MO → step **Back & QC** at the top → **Receive garments**.
2. Without their challan number it will not save, and says why.
3. Receive part only (e.g. 60 of 100). If their challan says more than you count, it asks why it is short.
4. Saved: the pieces wait at **Incoming QC**. The tab shows what is still due.
5. Press **Inspect**: rejected pieces need a reason; **Passed** fills itself.
6. Saved: the good pieces are on our floor at **Final QC** as bundles, with stickers to print.

### Part 6 — Leftover back and settle
1. Job work tab → **Leftover back**: count the leftover material back into the store.
2. **Settle**: material used, returned and short, per order. Short material is proposed as a **debit note** to the job worker.
3. Check the bill side: **Purchase → Service Purchase Orders** and **Purchase → Debit Notes**.

### Part 5 — Stages show the job worker's work
1. MO → **Stages** tab, on order B: the job worker's stages show **Sent 100 · Back 95 · Accepted 95 · Pending 5**, "With the job worker".
2. Final QC and Packing stay in our factory.
3. On any floor sheet of order B, the stage line at the top says **95 back** and **5 with the job worker** under their stages.

### Order C — a stage done outside on our floor
1. **Production → Production Floor** → open **MO-2627-MO0071** → **Final QC** sheet.
2. Press **Send to Washing (outside)**. The **Unit** is already **Capital Fasteners & Snaps** (the job worker the order names for this stage).
3. Add bundle B002: scan it, or **Add without scanning** with a reason.
4. Pick the **Contractor at Final QC** (this test copy has only test names in that list). Type the e-way bill (the washer is in another state).
5. **Send out → Confirm & Save**: a job work challan for 40 pcs.
6. Open the **Washing (outside)** sheet → **Back from them**. Type their challan number, count both bundles good, press **Receive**.
7. You should see: **"The good pieces are now in hand at Packing. Charged: 100 pcs, ₹1,200."**

### Order D — cutting by a job worker
1. **Production Floor** → **MO-2627-MO0072** → **Cutting** sheet.
2. Press **Lay with Shree Button House**. It shows their Job Work Out order and the 150 m denim with them.
3. Type **Fabric given** 150 and **Layers** 20. Press **Issue 100 pcs**.
4. Press **Receive cut**. The **Fabric** box shows **Denim 10 oz — Indigo**. Type **Pieces per bundle** (e.g. 50). Press **Receive 100 pcs**.
5. You should see: **"100 pieces received from Shree Button House, tied into 3 bundles"**, and **Send to Cutting QC**.

### Order E — the material an outside unit is still owed
1. **Production Floor** → **MO-2627-MO0073** → **Cutting QC** sheet → **Send to Stitching**.
2. The **Unit** is already **Capital Fasteners & Snaps**.
3. Add bundles B001 and B002 (scan, or **Add without scanning** with a reason).
4. A new box shows: **Their material for Stitching**. Poly Cotton Thread: **Needed 10 roll, Given 0, Still owed 10 roll**, and where to send it: Request Job Work Out on the order.
5. It is information only. Press **Cancel** if you do not want to send now.
6. To see it change: on the order, press **Request Job Work Out** for Stitching, approve and send the thread. Open the same send again: **Given to them** now shows what went.

### Order F — the customer's own material on Job Work Out
1. Open **MO-2627-MO0074** → **Materials**: the denim says **Rajmandir Garments'**; buttons and thread say **Ours**.
2. Press **Request Job Work Out** on the denim row → **Request**. The request lists the denim as the customer's.
3. **Approve**, then **Send out**. The denim shows **Customer's own · Rajmandir Garments**.
4. Scan one of OUR rolls, e.g. **PK-JWHMWY4-1**: it is refused — "our own stock; this order sends the customer's own".
5. Scan **FAB-DEN-001-2627-00111** and **FAB-DEN-001-2627-00112**: both go on the list.
6. Press **Check challan**. Their receipt had no value per metre, so it asks for one: a box opens under **What goes out**. Pressing Check challan with the box empty is refused.
7. Type a value, e.g. **250**. Check challan again: one challan, the customer's own denim, value shown, "waits for a manager to approve it".
8. **Send out**. A different person must approve it: sign in as the test approver (its email and password are at the top of `tools\check-job-work-out.ts`, lines with `APPROVER_EMAIL` and `APPROVER_PASSWORD`) → **Inventory → Job Work Out** → the challan's row → **Approve value — send it**. The two rolls then sit at **Shree Button House (job work)**.

### Issue material window — same size on every screen
1. **Inventory → Material Requisitions** → open an approved requisition (e.g. **MR-2627-0007**) → **Issue**.
2. Switch between **Issue from store**, **Reserve stock** and **Raise indent**.
3. The window keeps the same size and place. The buttons at the top do not move.

### Existing work still the same
Spot-check that nothing else changed:
- **Masters → Items & Products → Add**: the Item Add form looks and works exactly as on live.
- A normal MO made in our own factory: request material, issue, cut, stitch, pack — as before.
- **Purchase → Goods Receipt (GRN)**, packing and cartons, accounts entries: as before.
- **Inventory → Job Work In** (customer's material): as before.

---

## 5. If something looks wrong

Write down the **order number**, the **screen**, and what you expected. Take a screenshot. Send it to Claude — it will be fixed on the test copy first.
