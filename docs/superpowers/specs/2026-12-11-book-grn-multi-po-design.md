# Book GRN — one goods receipt against several POs

**Status:** draft for the owner's approval (11 Dec 2026)
**Owner's request:** a supplier sends goods for two or more purchase orders on one delivery challan. The store must be able to book **one GRN** against all of them, in a **Book GRN** window that works like Book Bill and Book Payment. It must be done safely, and **no duplicate bill may ever be created**.

## 1. Why

Today a GRN belongs to exactly one PO. When one challan covers PO-0045 and PO-0047, the store books two GRNs with the same challan, vehicle and gate entry, and the inward register no longer matches the challan one to one. The owner wants one GRN number per delivery, holding every PO the delivery covers.

## 2. Goals, non-goals, anti-goals

**Goals**
- A **Book GRN** button on Goods Receipt opens a separate window:
  1. supplier;
  2. that supplier's pending POs, ticked by hand;
  3. received quantity per PO line;
  4. delivery details entered once;
  5. Preview & Confirm;
  6. one GRN number.
- Each PO's received and pending quantities stay exact, line by line. Partial receipts work, and one PO can have several GRNs over time.
- Everything after receiving keeps working for a multi-PO GRN: QC, Rejected Goods, lots, rolls, stickers, Book Bill, debit notes, returns, Track & Trace, reports, the stock ledger and GRN history. Each line keeps the PO it came from.
- Duplicate prevention:
  - no bill is ever booked twice for the same receipt quantity;
  - a fully billed receipt or PO is never offered again;
  - a part-billed one offers only what is left;
  - the same supplier invoice number is refused, on the screen before saving and on the server;
  - a double press or a retry never saves twice, on the server as well as in the browser;
  - one supplier challan is booked on one GRN only.

**Non-goals**
- The current **Receive goods** window (one PO at a time) is not changed, apart from following the new shared rules below.
- Service orders are not received. They stay billed through Expenses.
- No change to how bills, payments or returns are calculated.

**Anti-goals** (failure even if it "works")
- Any existing GRN showing a different PO, supplier, lot or quantity after the change.
- A multi-PO GRN anywhere showing only one of its POs, or showing no supplier.
- Stock, pending quantity or billing for one PO picking up another PO's lines.
- Anything being picked automatically. POs and quantities are always chosen by the user.

## 3. Constraints

- Live is in use. The database change goes on live **before** the merge, only after the owner writes **APPROVED FOR LIVE**, and with a backup first. The Render build guard (#154) refuses a deploy whose migration is missing.
- Never `migrate dev` / `reset` / `db push`. Only `migrate deploy`.
- Test on the private test copy (localhost:3310, API 5108, `lderp_register`). Push and PR only when the owner asks.
- Owner's UI rules:
  - plain words;
  - StepInput on every number box;
  - Save is never silently disabled: missing things are listed inline and scrolled to;
  - works on a phone;
  - theme tokens only (no `dark:` classes);
  - "Location", not "Store";
  - date / person / note at the top of process windows where it applies.

## 4. Approaches considered

- **B — one form, one GRN per PO.** Saves a receipt per PO with the same challan. *Rejected by the owner:* it still gives several GRN numbers per challan.
- **A2 — one "main" PO on the GRN plus a side list of the others.** Fewer screens change, but every place showing "the PO" would quietly show only the main one, in bills, returns and reports. *Rejected:* it hides data.
- **A1 — each GRN line carries its own PO; the GRN's own PO becomes optional. Chosen.**
  - Every GRN line already points at the exact PO line it receives (`GRNLine.poLineId`), so the truth lives in one place.
  - Existing GRNs keep their single PO and look exactly as they do now.
  - A multi-PO GRN reads its POs from its lines.

## 5. Data model (one additive migration)

- `grn."poId"` becomes **optional**.
  - Filled for a single-PO receipt, as today: every existing receipt, and every new one from Receive goods.
  - Empty for a receipt against several POs.
  - The foreign key stays **ON DELETE RESTRICT**. Write it explicitly in Prisma, because an optional relation otherwise defaults to SET NULL.
- `grn."supplierId"` is **new and required**.
  - Backfilled from each receipt's PO, then made NOT NULL, with a foreign key to suppliers and an index.
  - Today a receipt has no supplier of its own, and about 40 places reach it through `grn.po.supplier`. They all switch to `grn.supplier`, which is the same for single and multi-PO receipts.
- **A fill-in trigger** (`BEFORE INSERT ON grn`): when a new receipt arrives without `supplierId` but with `poId`, it takes the supplier from that PO.
  - This is what lets the migration go on live before the merge. The code running on live until the deploy doesn't know the new column and never sends it; without the trigger, every Receive goods save would fail on NOT NULL.
  - After the deploy, the new code always sends `supplierId`, so the trigger only ever fills a gap. It stays as a harmless safety net, so no later clean-up window is needed.
  - *My call (11 Dec 2026), after the builder check.*
- No change to `grn_lines`. `poLineId` already ties each line to its PO.
- Idempotency reuses the existing `stock_requests` table (`lib/onceFor.ts`, `createOnce`). No new table.

The migration relaxes one rule, adds one backfilled column and the fill-in trigger, all in one transaction. The code on live keeps saving receipts between the migration and the merge. This is to be proven on the test copy before going live, by running the *old* API against the migrated database and saving a receipt.

## 6. Server rules

**One create route.** `POST /purchase/grn` accepts either:
- `poId` and lines, exactly as today (Receive goods); or
- `poIds` (the POs the user ticked) and lines (Book GRN).

The server checks:
- Every line's PO line belongs to one of the ticked POs.
- Every ticked PO:
  - belongs to the same supplier;
  - is a goods order (not a service order);
  - is SENT or PARTIALLY_RECEIVED (not draft, cancelled or completed);
  - has at least one line received above 0. Otherwise: "PO-x has nothing received — untick it or enter a quantity."
- All ticked POs share the same GST type (IGST, or CGST + SGST). Otherwise the receipt is refused with a plain message.
- At most 20 POs on one receipt.
- `grn.poId` is set when exactly one PO is on the receipt, and left empty otherwise.

**Locking and once-only.**
- The create, correct, cancel and delete routes lock each PO they touch (`lockRow`, sorted by id) before computing anything.
- The create route takes a `requestId` from the window and runs through `createOnce`. A double press or retry returns the first receipt instead of making a second.

**PO sync.** `syncOrderFromReceipts` runs for **every** PO on the receipt:
- after create, correct, cancel and delete;
- a correction also syncs POs whose lines were removed.

It already works per PO line, so the figures stay exact.

**Close the rest** (short-close) works per line for any PO on the receipt. Today it silently skips lines not on "the" PO.

**Lots — one lot per PO on the receipt** *(owner, 11 Dec 2026: "Own lot per PO")*.
- The format is today's, unchanged: receipt lot `P{PO}-G{GRN}-L{n}-{FY}`, and material lots `-01`, `-02` under it.
- **Each PO on a receipt gets its own receipt lot** from the company-wide LOT counter. GRN-012 covering PO-45 and PO-47 gives:
  - PO-45's goods: `P045-G012-L007-26-27`, materials `P045-G012-L007-01-26-27`, `-02`;
  - PO-47's goods: `P047-G012-L008-26-27`, materials `-01`, `-02`.
  - Every sticker still shows its own PO.
  - A single-PO receipt is exactly as today: one lot.
- **Material numbering:**
  - It restarts under each PO's lot.
  - The same fabric from two POs gets two different lots.
  - Two rows of one material on the same PO share its lot, as today.
- **Roll keys** are built from the material lot, as today (`rollKeyOf`), so they need no change.
- **Invariants the builder must keep** (how they are stored is the builder's call; a small table of a receipt's PO lots, in the same migration, is acceptable):
  1. every receipt lot is unique;
  2. a PO keeps its lot on a receipt through corrections;
  3. a material number given under a PO's lot is never given again, even if a correction removes that line;
  4. `grn.lotNo` keeps working for single-PO receipts;
  5. for a multi-PO receipt, screens and prints that show "the receipt lot" show **all** of its lots.

**Correction** of a multi-PO receipt follows today's rules: allowed until billed, with a reason. The set of POs is fixed; quantities, locations and rolls can change.

**Addresses.** The supplier address comes from the supplier, and the ship-to address from the window, as Receive goods does.

## 7. The Book GRN window

- **Opening it:** a "Book GRN" button next to "Receive goods" on the Goods Receipt screen.
- **Layout:** the same shell as Book Payment / Book Bill (`glass-card po-form`, `Section`s, pinned footer).

```
Book GRN                                                      [Preview & Confirm GRN] [x]
── Supplier & POs ────────────────────────────────────────────────────────────
 Supplier Name* [ Ambika Textiles            v ]   PO No filter [    v]
 [ ] PO-2627-0045   02-12-2026   3 lines   Still due 1,200 mtr   Location: Store
 [x] PO-2627-0047   05-12-2026   2 lines   Still due   400 mtr
 [x] PO-2627-0051   08-12-2026   1 line    Still due    50 pcs        2 of 3 ticked
── Delivery Details ──────────────────────────────────────────────────────────
 Received on* | At | Vehicle no. | Challan no.* | Challan date* | Gate entry no. | date
 Supplier bill no. | date | Packages | Driver | Ordered by | Reference | Note
── What Arrived ──────────────────────────────────────────────────────────────
 PO-2627-0047                                              [Received as ordered]
   Item              Ordered  Received till now  Still due  Received*  Location  Lot
   Cotton twill 58"   500 mtr      100 mtr        400 mtr    [ 400 ]   [Store v]  ...
 PO-2627-0051
   Buttons 18L        50 pcs        0              50 pcs    [  50 ]   [Store v]
 (Lot Configuration / rolls under each line, as in Receive goods)
── Attachments* ── (challan scan; required on a new receipt)
                                              [Cancel] [Preview & Confirm GRN]
```

**How it behaves**
- **Supplier first.** The list shows only suppliers with pending goods POs. Changing supplier while POs are ticked is refused inline, as Book Payment does.
- **Nothing is ticked automatically.** The user ticks each PO. A ticked PO adds its block to What Arrived, with every quantity box empty. "Received as ordered" per PO fills only that PO.
- **Per line:** Ordered, Received till now, Still due, Received (StepInput), Location, plus the same Lot Configuration / rolls, over-receipt reason and close-the-rest controls as Receive goods. The receiving pieces (row components, lot cards, checks) are shared with Receive goods, not copied, so the two cannot drift.
- **Problems** are listed at the top in plain words and scrolled to:
  - no supplier;
  - no PO ticked;
  - a ticked PO with nothing received;
  - challan number or date missing;
  - no attachment;
  - a quantity in the wrong decimals;
  - and the rest of today's receiving checks.
- **Preview & Confirm GRN** shows the GRN sheet (`GoodsReceiptDocument`), with every PO in the header and a PO No column per line. Confirm saves once. The window then shows the stickers-ready and QC prompts, as Receive goods does.
- **Phone:** each PO block and line becomes a card, as Receive goods does on a phone.

## 8. Everywhere a receipt shows its PO or supplier

A multi-PO receipt shows **all** its POs, e.g. "PO-2627-0047, PO-2627-0051" (each a link where links exist today). Supplier reads use `grn.supplier`. Lists, filters and searches "by PO" match a receipt if **any** of its lines is on that PO.

Places to change (from the code map of 11 Dec 2026):

- **API**
  - **GRN list, detail and filter options:** `poId` / supplier / search filters through lines and `grn.supplierId` (`purchase.routes.ts` around 2887, 3487–3522, 3628).
  - **GRN print:** POs from lines, tax type (3646–3708). **Next numbers:** lot preview per PO (3777).
  - **Editing load and correct:** all POs of the receipt (3914–3937, 4248–4618).
  - **Create, cancel, delete:** §6.
  - **PO reopen guard:** count receipts through lines (2331). **PO delete guard:** message (2416).
  - **Book Bill:**
    - supplier check uses `grn.supplierId` in `checkAgainstReceipts` (5401, 5449);
    - `/bills/match/:grnId` returns the receipt's supplier and its POs per line (5614–5670);
    - `billTrailSelect` takes the PO per line (6996).
  - **Debit notes:** `/from-grn`, `supplierFromGrn`, `adjustableOnGrn` take the supplier from the receipt and the PO per line (`purchase-notes.routes.ts` 390–427, 691–700; `purchaseNote.service.ts` 590–677).
  - **Returns:** PO per line in lists, print and `/returnable` (`purchase-returns.routes.ts` 108–117, 253–288).
  - **QC and Rejected Goods:** `grn-qc.routes.ts` 149–160, 286–287, 682–745; report `grn-qc.ts`.
  - **Goods receipt register report:** `goods-receipt-register.ts`.
  - **Global search:** `search.routes.ts` 98–104.
  - **Stickers / packages:** PO per line on labels and lists; sticker search filters (`packages.routes.ts`, `packageFind.service.ts`).
  - **Track & Trace:** the "Received on GRN" step reads the PO per line (`trace.service.ts` 266–276).
  - **GRN history per PO:** finds receipts and deleted receipts through lines (`purchaseHistory.service.ts`); a receipt row lists only that PO's lines.
  - **Stock ledger / statements party:** the raw SQL joins suppliers via `g."supplierId"` (`movementDocs.service.ts`).
- **Web**
  - **Goods Receipt page:** PO column, supplier, export, phone card, "show receipts against PO" (`purchase/grn/page.tsx`).
  - **Print:** `GoodsReceiptDocument` (header POs + PO per line), QualityCheckDocument, PurchaseReturnDocument, sticker print.
  - **Book Bill (`PurchaseBillDialog`):**
    - receipt picker by supplier;
    - PO filter matches any PO of a receipt;
    - after pulling receipts, the header PO is kept only when every pulled line is on one PO;
    - each pulled line shows its PO.
  - **Debit note window, Book Payment / Payments** (PO per bill line), **GrnQcDialog, Rejected Goods, PackageCard / packages page, StickerSearch, Return challan, GRN history** window and print.
- **Tools / e2e**
  - Keep `poId` accepted so the existing checks still run.
  - Update the few that query `?poId=` or `findFirst({ where: { poId } })`.

The rule for the builder: **after the change, nothing in the repo reads `grn.po` / `grn.poId` for anything but "the single PO, if there is one".** A grep for `grn.po` / `grn?.po` / `.grn.po` must come back clean or justified line by line.

## 9. Duplicate prevention

**Already in place** (kept, and covered by tests):
- A fully billed receipt line is refused, naming the bill (`GRN_ALREADY_BILLED`).
- Book Bill's receipt picker lists only receipts with something left to bill (`unbilled=1`). A pulled line's quantity is locked to what is left.
- The same supplier invoice number for the same supplier is refused (`DUPLICATE_SUPPLIER_INVOICE` plus the unique index).
- Billing past ordered-and-received is refused (`BILLED_MORE_THAN_ORDERED_AND_RECEIVED`), as is billing a PO before its unbilled receipt (`UNBILLED_RECEIPT_FIRST`).
- A service order cannot be billed past what is left (`BILLED_MORE_THAN_ORDERED`).

**Gaps to close**
1. **Two bills at the same moment.** `POST /bills` takes no lock today, so two bills saved at once for the same receipt, with different invoice numbers, could both pass. Fix:
   - inside `bookBill` (and the bill update path), lock every receipt (`grn` rows) and every PO the bill draws on, sorted by id, before checking what is left;
   - the second bill then sees the first and is refused or limited.
2. **A double press or retry of Save on a bill or a GRN.** Today this is only blocked in the browser. Fix:
   - the Book GRN, Receive goods and Book Bill windows send a `requestId` (`newRequestId()`, one per open window);
   - the create routes run through `createOnce`, so a repeat returns the first document.
3. **Supplier invoice number checked before saving.**
   - Book Bill checks the invoice number as soon as it is typed and the supplier is known (a small read endpoint), and lists "Invoice X is already booked as PB-…" with the other problems before Preview.
   - The server check stays the real guard.
4. **Fully billed POs.** Confirm with a test that a fully billed PO, and a receipt whose lines are all billed, appear in no billing picker. A multi-PO receipt with one PO fully billed shows only the other PO's lines as billable.
5. **One delivery challan = one GRN** *(owner, 11 Dec 2026: "we will only add multiple POs in the same GRN if the supplier sends one delivery challan against multiple POs")*.
   - A new GRN (from Receive goods or Book GRN) is refused when its supplier challan number is already on another GRN of the same supplier that is not cancelled. The match ignores capitals and spaces. Message: "Challan 1872 from this supplier is already booked on GRN-2627-0012 (11-12-2026). One challan is booked on one GRN — if it covers more POs, cancel GRN-2627-0012 (while unbilled) and book the whole challan with Book GRN."
   - Checked on the server, inside the create transaction, after locking (§6), so two saves at once cannot both pass.
   - Also checked on the screen before Preview, so the user sees it early. A correction of a GRN may keep its own challan number.
   - GRNs already on live that share a challan (booked before this rule) are left alone. The rule applies to new GRNs only.

## 10. Going live

1. Test the whole chain on the test copy:
   - a two-PO receipt → QC → stickers → Book Bill (one bill for both POs) → debit note → return → Track & Trace;
   - plus every check in §9.
2. Back up live (`tools/backup-db.ts`). Run `migrate status`.
3. With **APPROVED FOR LIVE**, apply the one migration on live **before** the merge, then confirm the backfill: every receipt has a supplier, and no receipt changed its PO.
4. The owner merges the PR. Confirm the deploy, read-only.

## 11. Testing

- API-level check (tool, test copy only, cleans up after itself):
  - a two-PO and a three-PO receipt; pending quantities per PO;
  - partial receipts plus a second receipt on the same PO; correction; cancel; delete;
  - each refusal in §6;
  - two simultaneous bills (run in parallel) — exactly one wins;
  - a repeated `requestId` — one document;
  - duplicate invoice number refused;
  - a fully billed receipt absent from the picker;
  - a second GRN with the same supplier challan refused (both windows), while a correction keeping its own challan passes;
  - lots: a two-PO receipt gets one receipt lot per PO, and a correction that removes and re-adds a material never reuses a material number.
- **Before live:** run the *old* API (current main) against the migrated test copy and save a receipt through Receive goods. This proves the fill-in trigger keeps live working between the migration and the merge.
- Browser check (desktop + phone): the Book GRN flow end to end, every problem message, Preview, the print showing all POs.
- Regression: the existing receiving, rolls (136), flexible receiving (72), Book Bill / Book Payment, returns and Track & Trace checks still pass. Every screen in §8 opened on a multi-PO receipt without errors.

## 12. Left to the builder

- Splitting the Book GRN window into components, and how much of Receive goods is moved into shared pieces (it must be shared, not copied).
- The exact wording of messages (plain words, matching today's).
- The small read endpoint for the invoice-number check.
- Order of work, as long as the migration lands first and the "no `grn.po` reads" rule holds at the end.

## 13. As built (12 Dec 2026)

Built on `feat/book-grn` as planned (`docs/superpowers/plans/2026-12-11-book-grn-multi-po.md`). Calls made during the build, beyond this design:

- **Lots.** `grn_po_lots` holds one receipt lot per PO; `grn.lotNo` mirrors it for a single-PO receipt. Lots are numbered by `services/grnLots.service.ts` and saved with the receipt.
- **Shared receiving pieces.** The rows, lot cards, lot preview, what is sent, and the "saved lines → rows" step for a correction live in `components/purchase/receiving/receiptLines.tsx`. Both Receive goods and Book GRN use them.
- **Book GRN's first build leaves out two controls:**
  - the "more than ordered" reason (over-receipt is never refused);
  - the "close the rest" ticks. The API accepts `closeRest` on any line of a multi-PO receipt; close-short on Purchase Orders covers it meanwhile.
- **Book GRN's preview** shows each row's typed packages; stickers by the item's rule are made on save, as always.
- **Bills.** `lockBillSources` locks a bill's receipts and POs before counting. `POST /bills` and `POST /grn` run once per `requestId`. `GET /bills/invoice-check` and `GET /grn/challan-check` say a duplicate early.
- **Old code against the new database:** proven. The database client from origin/main saved a receipt on the migrated test copy, and the trigger filled its supplier.
- **Checks, all passing:**
  - `tools/check-book-grn.ts`: 87 checks (schema, create, lots, challan, once, correct, reads, bills, chain);
  - `check-purchase-rolls`: 132 (4 need data the test copy lacks);
  - `check-flexible-receiving`: 72;
  - screen checks for Book GRN on desktop and phone, multi-PO reads, same item on two rows, service PO form, the waiting list and home.
