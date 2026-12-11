# Book GRN (one GRN against several POs) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One goods receipt (GRN) can hold lines from several POs of one supplier, booked in a new Book GRN window. Duplicate bills, duplicate challans and double saves are refused on the server.

**Architecture:**
- `grn.poId` becomes optional and `grn.supplierId` is added. A fill-in trigger keeps old code saving.
- Every GRN line already carries its PO line, so a receipt's POs are read from its lines everywhere.
- One create route takes `poId` (Receive goods, as today) or `poIds` (Book GRN).
- Lots move to a per-PO table, `grn_po_lots`.
- Bills lock the receipts and POs they draw on. The create routes run once per `requestId`.

**Tech Stack:** Express + Prisma 5 (Postgres, schema `ld_erp`), Next.js 15 / React 19, Playwright for screen checks. Node via fnm (`/c/Users/Admin/AppData/Roaming/fnm/node-versions/v26.13.1/installation`).

**Spec:** `docs/superpowers/specs/2026-12-11-book-grn-multi-po-design.md` (approved by the owner 11 Dec 2026)

## Global Constraints

- **Branch and test environment:**
  - Work in worktree `C:\Users\Admin\Desktop\LD ERP Receiving`, branch `feat/book-grn`.
  - Test only on the private test copy: web localhost:3310, API 5108, DB `localhost:5433/lderp_register`.
  - Never `prisma migrate dev`, `migrate reset`, `db push`, `prisma format` or `prettier --write` on shared files. Migrations are hand-written SQL and applied with `migrate deploy`.
- **Live:** nothing touches live except the go-live steps at the end. Those run only after the owner writes **APPROVED FOR LIVE**: backup first, migration before merge.
- **Words on screen:**
  - plain English;
  - "Location", not "Store", in Purchase;
  - PO numbers shown as "PO-2627-0047, PO-2627-0051".
- **Screen rules:**
  - every number box is a `StepInput`;
  - Save is never silently disabled: problems are listed inline and scrolled to;
  - works at phone width (390px);
  - theme tokens only, no `dark:` classes.
- **Limits and fixed rules:**
  - a Book GRN holds at most **20** POs;
  - all its POs must have the same supplier and the same GST type (IGST, or CGST + SGST);
  - a service order is never received.
- **Lots:** one receipt lot per PO on the receipt, in today's format `P{PO}-G{GRN}-L{n}-{FY}`, with materials `-01`, `-02` under each. The format is unchanged and the L-counter is company-wide (`numberSeries` docType `LOT`).
- **Challan rule:** a new GRN is refused when its challan number (ignoring capitals and spaces) is already on another non-cancelled GRN of the same supplier. Exact message:
  `Challan {no} from this supplier is already booked on {GRN-no} ({dd-mm-yyyy}). One challan is booked on one GRN — if it covers more POs, cancel {GRN-no} (while unbilled) and book the whole challan with Book GRN.`
- **Commits:** end every commit message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Push nothing until the owner asks.
- **API checks:** `bash $S/run-check.sh check-book-grn.ts --only=<section>`.
  - `S` = `/c/Users/Admin/AppData/Local/Temp/claude/c--Users-Admin-Desktop-LD-Cotton-ERP/d441580e-03ca-4440-b6dc-5c8762589e8e/scratchpad`.
  - It refuses any DB but the test copy and removes the run's ZZTEST data afterwards.
- **Screen checks:** Playwright scripts in `$S`, the same pattern as `$S/ui-service-po-form.check.mjs`. Each ends with `cleanupTestData({ itemLike: 'ZZTEST%RUN%', apply: true })`.

## Review Focus

1. **A ticked PO changes under the user.** Another receipt completes it, or a line is short-closed, between ticking and Confirm. Expect a plain refusal naming the PO, the window reloading its POs, and nothing saved. → test in Task 2 (`create: PO completed meanwhile`).
2. **Same item on two lines of one PO** (allowed since `fix/po-same-item`), inside a multi-PO receipt. Both lines share that PO's material lot, and each line's pending quantity stays its own. → test in Task 2 (`lots: same item twice on one PO`).
3. **A correction sets every line of one PO to 0.** Expect a refusal "PO-x has nothing received", the same as create. The PO's pending is untouched. → test in Task 3 (`correct: emptying a PO refused`).
4. **A bill pulling a two-PO receipt.** It saves with header `poId` null and lines on both POs. Payments and Book Payment show both POs for that bill. → test in Task 5 (`bills: two-PO receipt billed once`).
5. **Challan near-duplicates.**
   - `" ch 1872"` vs `"CH1872"` is refused.
   - The same challan on a **cancelled** GRN is allowed.
   - A correction keeping its own challan is allowed.
   - → tests in Task 2 (`challan: …`) and Task 3 (`correct: keeps own challan`).

---

## File map

| File | Responsibility |
|---|---|
| `packages/database/prisma/migrations/20261212130000_grn_multi_po/migration.sql` | **Create.** `poId` optional; `supplierId` (backfill, NOT NULL, FK, index); fill-in trigger; `grn_po_lots` table + backfill |
| `packages/database/prisma/schema.prisma` | **Modify** `model GRN` (`poId String?`, `po … onDelete: Restrict`, `supplierId`, `supplier`, `poLots`), new `model GrnPoLot`, back-relations on `Supplier` / `PurchaseOrder` |
| `apps/api/src/lib/lockRow.ts` | **Modify:** add `purchaseOrder: 'purchase_orders'`, `supplier: 'suppliers'` |
| `apps/api/src/lib/grnOrders.ts` | **Create:** the select, `ordersOfReceipt`, `receiptOnOrder`, `poNumbersText` |
| `apps/api/src/services/grnOrders.service.ts` | **Create:** `loadReceiptOrders`, `assertChallanFree`, `syncReceiptOrders` |
| `apps/api/src/services/grnLots.service.ts` | **Create:** `lotsForReceipt` (per-PO lots on `grn_po_lots`) |
| `apps/api/src/services/billLocks.service.ts` | **Create:** `lockBillSources` |
| `apps/api/src/routes/purchase.routes.ts` | **Modify:** GRN create / correct / cancel / delete / list / detail / print / next-numbers / challan-check; Book Bill locks + requestId + invoice-check + `/bills/match`; PO reopen guard |
| `apps/api/src/schemas/grn.schemas.ts` | **Modify:** `poId` optional, `poIds` (1–20), `requestId`, exactly one of `poId` / `poIds` |
| Read-side API files from spec §8 | **Modify:** `purchase-notes.routes.ts`, `purchaseNote.service.ts`, `purchase-returns.routes.ts`, `grn-qc.routes.ts`, `reports/definitions/grn-qc.ts`, `reports/definitions/goods-receipt-register.ts`, `search.routes.ts`, `packages.routes.ts`, `packageFind.service.ts`, `trace.service.ts`, `purchaseHistory.service.ts`, `movementDocs.service.ts` |
| `apps/web/src/lib/grnOrders.ts` | **Create:** `ordersOf`, `poNumbersOf` |
| `apps/web/src/components/purchase/receiving/*` | **Create (moved, not copied)** from `ReceiveGoodsDialog.tsx`: `Alloc` type, `ReceiptLineRows`, `ReceiptLineCard`, `checkReceiptLines` |
| `apps/web/src/components/purchase/BookGrnDialog.tsx` | **Create:** the Book GRN window |
| `apps/web/src/app/(dashboard)/purchase/grn/page.tsx` | **Modify:** Book GRN button, multi-PO display, correction of a multi-PO receipt opens BookGrnDialog |
| Read-side web files from spec §8 | **Modify:** `GoodsReceiptDocument`, `QualityCheckDocument`, `PurchaseReturnDocument`, `PurchaseBillDialog`, `PurchaseNoteDialog`, `BookPaymentDialog`, `payments/page.tsx`, `GrnQcDialog`, `RejectedGoods`, `PackageCard`/`packageTypes`, `inventory/packages/page.tsx`, `print/packages/page.tsx`, `StickerSearch`, `ReturnChallanDialog`, `GoodsReceiptHistoryDialog` + its print |
| `tools/check-book-grn.ts` | **Create:** API-level check, sections `schema, create, lots, challan, correct, reads, bills, once` |
| `MIGRATION-NOTES.md` | **Modify:** entry for `20261212130000_grn_multi_po` |

---

### Task 1: Database change, schema, lockable tables

**Files:**
- Create: `packages/database/prisma/migrations/20261212130000_grn_multi_po/migration.sql`
- Modify: `packages/database/prisma/schema.prisma` (model GRN ~3170, Supplier, PurchaseOrder; new GrnPoLot)
- Modify: `apps/api/src/lib/lockRow.ts:7-25`
- Create: `tools/check-book-grn.ts` (harness + section `schema`)
- Modify: `MIGRATION-NOTES.md`

**Interfaces:**
- Produces:
  - Prisma `GRN.poId: string | null`, `GRN.po` (RESTRICT), `GRN.supplierId: string`, `GRN.supplier`, `GRN.poLots: GrnPoLot[]`.
  - `model GrnPoLot { id String @id @default(cuid()); grnId String; grn GRN @relation(onDelete: Cascade); poId String; po PurchaseOrder @relation(onDelete: Restrict); lotNo String @unique; lotSeq Int @default(0); @@unique([grnId, poId]); @@map("grn_po_lots") }`.
  - `lockRow(tx, 'purchaseOrder' | 'supplier', id)`.

- [ ] **Step 1: Write the failing check** — `tools/check-book-grn.ts`.
  - Copy the harness from `tools/check-flexible-receiving.ts` (login, `call`, `check`, `--only`). Refuse unless `DATABASE_URL` contains `localhost:5433/lderp_register`.
  - Section `schema` asserts:
    - `every GRN has supplierId = its PO's supplierId` (raw SQL count of mismatches = 0);
    - `inserting a GRN without supplierId takes the PO's supplier` (inside `prisma.$transaction`, raw INSERT of a GRN row with `poId` and no `supplierId`, read it back, then throw to roll back);
    - `grn.poId accepts NULL` (same roll-back pattern, with `supplierId` given);
    - `every GRN with a lotNo has a grn_po_lots row with that lotNo and its poId and lotSeq`.
- [ ] **Step 2: Run it** — `bash $S/run-check.sh check-book-grn.ts --only=schema`.
  Expected: FAIL (column `supplierId` does not exist).
- [ ] **Step 3: Write the migration SQL.** One file. Prisma runs it in one transaction. Order:
  1. `ALTER TABLE ld_erp.grn ALTER COLUMN "poId" DROP NOT NULL`.
  2. `ADD COLUMN "supplierId" TEXT`, then `UPDATE … FROM purchase_orders`, then `SET NOT NULL`. Add FK `grn_supplierId_fkey` → `suppliers(id)` ON DELETE RESTRICT ON UPDATE CASCADE, and index `grn_supplierId_idx`.
  3. Trigger function `ld_erp.grn_fill_supplier()` with `BEFORE INSERT ON ld_erp.grn FOR EACH ROW`: when `NEW."supplierId" IS NULL AND NEW."poId" IS NOT NULL`, select it from `purchase_orders`.
  4. `CREATE TABLE ld_erp.grn_po_lots` per the model, with FKs (`grnId` CASCADE, `poId` RESTRICT), a unique on `lotNo`, and a unique on `(grnId, poId)`.
  5. Backfill `INSERT INTO grn_po_lots SELECT … FROM grn WHERE "lotNo" IS NOT NULL` (id = `gen_random_uuid()::text`).
  - Leave the existing `grn_poId_fkey` constraint as it is (RESTRICT).
- [ ] **Step 4: Edit `schema.prisma` by hand** to match the SQL exactly. Write `onDelete: Restrict` explicitly on `GRN.po`. Do not run `prisma format`. Add `purchaseOrder` and `supplier` to `lockRow` TABLES.
- [ ] **Step 5: Apply to the test copy and regenerate.**
  - Stop the 5108 API (`powershell -File $S/stop-5108.ps1`).
  - From `packages/database`, with `DATABASE_URL`=`DIRECT_URL`=the test copy URL from `$S/recv-api.sh`: `node ../../node_modules/prisma/build/index.js migrate deploy`. The datasource line must say `localhost:5433` / `lderp_register`.
  - Then `prisma generate`, then `bash $S/restart-5108.sh`.
  - Check that `prisma migrate diff --from-url <test copy> --to-schema-datamodel prisma/schema.prisma --script` prints no difference for `grn` / `grn_po_lots`.
- [ ] **Step 6: Run the check.** `--only=schema`. Expected: 4 PASS. Also `apps/api` and `apps/web` `tsc --noEmit` (`node ../../node_modules/typescript/bin/tsc --noEmit -p .`). Expected: errors only where code reads `grn.po` as non-null. Note them; Tasks 2–6 fix them.
- [ ] **Step 7: Commit** the migration, schema, lockRow, tool and `MIGRATION-NOTES.md` entry: `Book GRN: grn.supplierId, optional poId, per-PO lots table (migration)`.

### Task 2: Create a receipt against several POs

**Files:**
- Create: `apps/api/src/lib/grnOrders.ts`, `apps/api/src/services/grnOrders.service.ts`, `apps/api/src/services/grnLots.service.ts`
- Modify: `apps/api/src/schemas/grn.schemas.ts:232-254`; `apps/api/src/routes/purchase.routes.ts:3956-4193` (create), `:3777-3790` (next-numbers); add `GET /grn/challan-check`
- Test: `tools/check-book-grn.ts` sections `create`, `lots`, `challan`, `once`

**Interfaces:**
- Consumes: Task 1 schema, `lockRow`.
- Produces:
  - `lib/grnOrders.ts`:
    - `GRN_ORDERS_SELECT` (Prisma select `lines.poLine.po {id, poNumber, poDate}`);
    - `type GrnOrderRef = { id: string; poNumber: string; poDate: Date }`;
    - `ordersOfReceipt(grn: { po?: GrnOrderRef | null; lines?: Array<{ poLine?: { po?: GrnOrderRef | null } | null }> }): GrnOrderRef[]` — unique by id, sorted by PO number numerically, falls back to `grn.po`;
    - `receiptOnOrder(poId: string): Prisma.GRNWhereInput` — `{ OR: [{ poId }, { lines: { some: { poLine: { poId } } } }] }`;
    - `poNumbersText(orders: GrnOrderRef[]): string` — `', '`-joined.
  - `services/grnOrders.service.ts`:
    - `loadReceiptOrders(tx, { poId?: string; poIds?: string[]; lines: Array<{ poLineId: string; receivedQty: number }> }): Promise<{ orders: ReceiptOrder[]; poLines: Map<string, ReceiptPoLine>; supplierId: string; singlePoId: string | null }>`.
      - Lock order: `lockRow('supplier')`, then each PO with `lockRow('purchaseOrder')`, sorted by id.
      - Error codes: `PO_MIXED_SUPPLIERS`, `PO_MIXED_GST`, `PO_TOO_MANY`, `PO_NOTHING_RECEIVED` (message `"{PO-no} has nothing received — untick it or enter a quantity."`), plus today's `PO_IS_SERVICE`, `PO_NOT_SENT`, `PO_CANCELLED`, `PO_DONE`, `LINE_NOT_ON_ORDER`, `LINE_SHORT_CLOSED`.
    - `assertChallanFree(tx, { supplierId: string; challanNo?: string | null; exceptGrnId?: string }): Promise<void>` — 409 `CHALLAN_ALREADY_BOOKED` with the Global Constraints message.
    - `syncReceiptOrders(tx, poIds: Iterable<string>): Promise<void>`.
  - `services/grnLots.service.ts`:
    - `lotsForReceipt(tx, { grn: { id: string; grnNumber: string; grnDate: Date }; rows: Array<{ itemId: string; poId: string; poNumber: string; accepted: number }> }): Promise<Array<string | null>>`.
      - One `grn_po_lots` row per PO with accepted > 0, made with `nextReceiptLot`.
      - Material number per (PO lot, item) via `materialLot`; `lotSeq` per PO lot.
      - Keeps lots already on the receipt's lines.
      - Mirrors `grn.lotNo` / `grn.lotSeq` when exactly one PO.
  - `POST /purchase/grn` body: `poId` **or** `poIds` (1–20), plus `requestId?`. Response unchanged, plus `data.orders: {id, poNumber, poDate}[]`.
  - `GET /purchase/grn/challan-check?supplierId&challanNo&exceptGrnId` → `{ data: { grnNumber: string; grnDate: string } | null }`.

- [ ] **Step 1: Write the failing checks.** Each section makes its own ZZTEST fabric + supplier POs (SENT) via the API, as `tools/check-purchase-rolls.ts` does.
  - `create`:
    - `two POs on one receipt` — POST `{poIds:[A,B], lines on both}` → 201. One GRN; `supplierId` = the supplier; `poId` null; `data.orders` = [A, B]; A and B `receivedQty` / `pendingQty` updated per line; status PARTIALLY_RECEIVED or COMPLETED as quantities say.
    - `one PO via poIds sets poId`.
    - `old payload {poId} still works`.
    - `mixed suppliers refused` (PO_MIXED_SUPPLIERS).
    - `a ticked PO with nothing received refused` (PO_NOTHING_RECEIVED, message names the PO).
    - `service order refused`.
    - `21 POs refused` (PO_TOO_MANY). Build with a zod-only check: send 21 ids and expect 400.
    - `a line not on the ticked POs refused`.
    - `PO completed meanwhile` (Review Focus 1) — complete B by a receipt, then post the two-PO receipt including B → PO_DONE naming B; nothing saved for A.
    - `close-rest works on the second PO's line`.
    - `second receipt on the same PO later` → pending falls again.
  - `lots`:
    - `two-PO receipt gets two receipt lots P{A}-G{n}-L{x} and P{B}-G{n}-L{x+1}`;
    - `materials -01,-02 restart under each`;
    - `same fabric on both POs gets two lots`;
    - `same item twice on one PO shares one lot` (Review Focus 2);
    - `single-PO receipt mirrors grn.lotNo`.
  - `challan`:
    - `same challan same supplier refused with the exact message`;
    - `" ch 1872" vs "CH1872" refused`;
    - `same challan after the first GRN is cancelled allowed`;
    - `same challan other supplier allowed`;
    - `challan-check endpoint reports the first GRN`.
  - `once`:
    - `same requestId twice → one GRN, second response has the same id`;
    - `two different receipts saved in parallel on one PO → both saved, pending exact` (`Promise.all`).
- [ ] **Step 2: Run** `--only=create,lots,challan,once`. Expected: FAIL (poIds not accepted).
- [ ] **Step 3: Implement** the helpers and services above. Rewire POST `/grn`:
  - schema: exactly one of `poId` / `poIds`;
  - `loadReceiptOrders`;
  - `assertChallanFree`;
  - `nextDocumentNumber`;
  - `lotsForReceipt` (replaces `nextReceiptLot` + `materialLots` here);
  - `gRN.create` with `supplierId` and `poId: singlePoId`. Supplier address = `supplierAddressId` if sent, else the supplier's billing address (`supplierBillingAddress(supplierId)`, no longer the PO's). Ship-to = `shippingWarehouseId` if sent, else the first PO's delivery warehouse;
  - stock movements note `"{GRN} against {poNumbersText}"`;
  - `syncReceiptOrders(all POs)`;
  - close-rest by `poLineId` in any ticked PO;
  - wrap in `createOnce({ requestId: requestIdOf(req.body), kind: 'GRN', … })`. Stickers, audit and `rollsFromStickers` run only when `!repeat`.
  - `next-numbers` accepts `poIds` and returns one lot preview per PO.
- [ ] **Step 4: Run** `--only=create,lots,challan,once`. Expected: all PASS. Run `--only=schema` again: PASS.
- [ ] **Step 5: Regression** — `bash $S/run-check.sh check-purchase-rolls.ts` (expect 136 PASS) and `check-flexible-receiving.ts` (expect 72 PASS). Run `$S/ui-grn-waiting-order.check.mjs`.
- [ ] **Step 6: Commit** `Book GRN: one receipt against several POs — create, lots per PO, challan rule, once per request`.

### Task 3: Correct, cancel, delete a multi-PO receipt

**Files:**
- Modify: `purchase.routes.ts` `GET /grn/:id?view=editing` (3914–3937), PATCH correct (4216–4618), DELETE (4673–4740), cancel (4917–4973); `grn.schemas.ts` `updateGrnSchema` (lines of any PO on the receipt)
- Test: `tools/check-book-grn.ts` section `correct`

**Interfaces:**
- Consumes: `loadReceiptOrders`, `syncReceiptOrders`, `lotsForReceipt`, `assertChallanFree`, `receiptOnOrder`.
- Produces: `GET /purchase/grn/:id?view=editing` returns `orders: ReceiptOrder[]` (each with `lines` and `receivedElsewhere`) in place of a single `po`, and keeps `po` when single.

- [ ] **Step 1: Write the failing checks** (`correct`):
  - `editing view lists both POs and their lines`;
  - `correct quantities on both POs → both POs' pending exact`;
  - `emptying a PO refused` (Review Focus 3, PO_NOTHING_RECEIVED; pending unchanged);
  - `a line of a PO not on the receipt refused`;
  - `keeps own challan` (Review Focus 5);
  - `a re-added material never reuses a material number` (remove then re-add item → new `-0n`);
  - `cancel → both POs' pending restored, stock out`;
  - `delete (never-billed, admin) → both POs synced, GRN number released as today`;
  - `PO reopen refused while a multi-PO receipt holds its line` (`receiptOnOrder` in the 2331 guard).
- [ ] **Step 2: Run** `--only=correct`. Expected: FAIL.
- [ ] **Step 3: Implement:**
  - editing load through `loadReceiptOrders` with the receipt's own POs;
  - the correct path uses the same validations as create with the set of POs fixed;
  - `syncReceiptOrders(before ∪ after POs)` on correct, cancel and delete;
  - the PO reopen/delete guards count receipts with `receiptOnOrder`.
- [ ] **Step 4: Run** `--only=correct,create`. Expected: PASS. Run `check-purchase-rolls.ts` again (136).
- [ ] **Step 5: Commit** `Book GRN: correct, cancel and delete a receipt across its POs`.

### Task 4: Every API reader of a receipt's PO / supplier

**Files:** the API files in the File map's "Read-side API" row, plus `purchase.routes.ts`:
- `grnInclude` (2887);
- list filters `poId` / `supplierId` / search (3487–3522);
- `/grn/filter-options` (3628);
- print (3646–3708, tax type from the receipt's POs, all the same by Task 2);
- `billTrailSelect` (6996).

Test: `tools/check-book-grn.ts` section `reads`.

**Interfaces:**
- Consumes: `GRN_ORDERS_SELECT`, `ordersOfReceipt`, `receiptOnOrder`, `poNumbersText`.
- Produces: **every API payload that carries a receipt also carries `orders: {id, poNumber, poDate}[]` and `supplier {id, code, name}` from `grn.supplier`.** This covers:
  - GRN list/detail/print;
  - QC detail and Rejected rows;
  - notes `/from-grn`;
  - returns;
  - packages / sticker search `came.orders`;
  - Track & Trace step;
  - GRN history;
  - search;
  - report rows (`poNumber` column = `poNumbersText`).

  `po` stays on payloads for single-PO receipts.

- [ ] **Step 1: Write the failing checks** (`reads`). Make one two-PO receipt (A, B), then assert for each:
  - `GET /purchase/grn?poId=A` and `?poId=B` both list it;
  - `?supplierId=` lists it; `?q={B poNumber}` finds it;
  - filter-options includes the supplier;
  - print payload has both POs and a PO per line;
  - QC create + `/grn-qc/grn/:id` shows both POs and the supplier; Rejected list row shows both;
  - `/purchase-notes/from-grn/:id` returns the supplier and lines with their PO;
  - goods-receipt-register report row has "PO-A, PO-B" and the supplier filter finds it; grn-qc report likewise;
  - global search finds it by B's number;
  - package detail / sticker search show the PO of each sticker's line;
  - Track & Trace for a sticker of B's line shows "PO {B}";
  - GRN history of A lists the receipt with only A's lines; history of B likewise;
  - stock ledger rows of the receipt show the supplier as party.
- [ ] **Step 2: Run** `--only=reads`. Expected: FAIL.
- [ ] **Step 3: Implement** each reader by the rule: supplier from `grn.supplier`, POs from `ordersOfReceipt`, per-line PO from `line.poLine.po`, PO queries via `receiptOnOrder`. The `movementDocs.service.ts` raw SQL joins `suppliers s ON s.id = g."supplierId"`.
- [ ] **Step 4: Grep rule** — `grep -rnE "grn\??\.po\b|grn\??\.poId|\.grn\.po\b|grn\.po\?" apps/api/src`. Every remaining hit gets a `// single PO only:` comment saying why it is right. Expected: none uncommented.
- [ ] **Step 5: Run** `--only=reads,create,correct` → PASS. Run `apps/api` tsc → 0 errors.
- [ ] **Step 6: Commit** `Book GRN: every receipt reader shows all its POs and its own supplier`.

### Task 5: Bills — no duplicates, multi-PO receipts

**Files:**
- Create: `apps/api/src/services/billLocks.service.ts`
- Modify: `purchase.routes.ts`:
  - `bookBill` (5987ff) and the bill update path;
  - `checkAgainstReceipts` (5382–5500, supplier via `grn.supplierId`);
  - `/bills/match/:grnId` (5614–5708);
  - `POST /bills` (6283) with `createOnce` kind `'PURCHASE_BILL'`;
  - new `GET /purchase/bills/invoice-check`.
- Test: `tools/check-book-grn.ts` section `bills`

**Interfaces:**
- Produces:
  - `lockBillSources(tx, { grnLineIds: string[]; poLineIds: string[] }): Promise<void>` — locks their GRNs, then their POs, each sorted by id, before any claim is counted;
  - `GET /purchase/bills/invoice-check?supplierId&invoiceNo&exceptBillId` → `{ data: { billNumber: string } | null }`;
  - `/bills/match/:grnId` returns `supplier` (from the receipt), `orders`, and `poNumber` per line.

- [ ] **Step 1: Write the failing checks** (`bills`):
  - `two bills for the same receipt in parallel (different invoice nos) → exactly one saved, the other GRN_ALREADY_BILLED` (`Promise.all`, run 3 times);
  - `same requestId twice → one bill`;
  - `same supplier invoice refused (DUPLICATE_SUPPLIER_INVOICE)` and `invoice-check reports the bill`;
  - `two-PO receipt billed once` (Review Focus 4): bill pulls both POs' lines, saves with `poId` null; `/payments/outstanding` trail shows both POs;
  - `fully billed receipt absent from /grn?unbilled=1`;
  - `receipt with one PO fully billed offers only the other PO's lines`;
  - `service PO cannot be billed past what is left` (BILLED_MORE_THAN_ORDERED).
- [ ] **Step 2: Run** `--only=bills`. Expected: the parallel and requestId checks FAIL.
- [ ] **Step 3: Implement:**
  - call `lockBillSources` at the top of `bookBill` and the update path;
  - `createOnce` on `POST /bills`;
  - invoice-check;
  - `/bills/match` and `checkAgainstReceipts` on `grn.supplierId`.
- [ ] **Step 4: Run** `--only=bills` (all PASS), `check-flexible-receiving.ts` (72), and `e2e`-free API regression: `check-grn.mjs` via its documented command.
- [ ] **Step 5: Commit** `Bills: locked against two saves at once, saved once per request, invoice number checked early`.

### Task 6: Web — every screen shows a receipt's POs; shared receiving pieces

**Files:**
- Create: `apps/web/src/lib/grnOrders.ts`; `apps/web/src/components/purchase/receiving/` (moved pieces)
- Modify: `ReceiveGoodsDialog.tsx` (import the moved pieces; send `requestId`) and the read-side web files in the File map
- Test: `$S/ui-multi-po-reads.check.mjs`

**Interfaces:**
- Consumes: Task 4 payloads (`orders`, `supplier`).
- Produces:
  - `lib/grnOrders.ts`:
    - `type PoRef = { id: string; poNumber: string; poDate?: string }`;
    - `ordersOf(grn: { po?: PoRef | null; orders?: PoRef[] | null }): PoRef[]`;
    - `poNumbersOf(grn): string`.
  - `components/purchase/receiving/`:
    - `export type Alloc`;
    - `export function ReceiptLineRows(props)`;
    - `export function ReceiptLineCard(props)`;
    - `export function checkReceiptLines(lines: ReceivingLine[], entries: Record<string, Alloc[]>, opts): string | null`.
    - These are the exact current props and behaviour, moved.

- [ ] **Step 1: Write the failing screen check** `$S/ui-multi-po-reads.check.mjs`. Make a two-PO receipt via the API, then assert, without any page error (`page.on('pageerror')` count 0):
  - Goods Receipt list row + phone card show "PO-A, PO-B" and the supplier;
  - the export has both;
  - "show receipts against PO" for B finds it;
  - print page shows both POs and a PO per line;
  - Book Bill picker lists the receipt under its supplier with both POs, and pulled lines show their PO;
  - Debit note from the receipt opens with the supplier;
  - QC window and Rejected Goods show both POs;
  - sticker card / packages page / sticker search show the supplier and the line's PO;
  - Track & Trace shows the line's PO;
  - GRN history of A shows only A's lines.
- [ ] **Step 2: Run** `node $S/ui-multi-po-reads.check.mjs`. Expected: FAIL (crash at `grn.po.supplier`).
- [ ] **Step 3: Implement** with `ordersOf` / `poNumbersOf` and `supplier`. Move the receiving pieces out of `ReceiveGoodsDialog.tsx` with **no behaviour change**. `ReceiveGoodsDialog` sends `requestId: newRequestId()` (one per open window, from `lib/utils.ts`).
- [ ] **Step 4: Run** the new check (PASS), `$S/ui-grn-location.check.mjs` and the receiving screen checks (`ui-flexible-receiving`, `ui-grn-attach`, `ui-after-save`, `ui-pin-receive`) — all PASS. `apps/web` tsc → 0 errors.
- [ ] **Step 5: Grep rule (web)** — `grep -rnE "\.po\.supplier|grn\??\.po\b|\.grn\.po\b" apps/web/src` → every hit is single-PO-safe or gone.
- [ ] **Step 6: Commit** `Book GRN: every screen shows all of a receipt's POs; receiving pieces shared`.

### Task 7: The Book GRN window

**Files:**
- Create: `apps/web/src/components/purchase/BookGrnDialog.tsx`
- Modify: `apps/web/src/app/(dashboard)/purchase/grn/page.tsx` (button, state, correction of a multi-PO receipt opens BookGrnDialog); `PurchaseBillDialog.tsx` (send `requestId`; invoice check before Preview)
- Test: `$S/ui-book-grn.check.mjs` (desktop + `phone`)

**Interfaces:**
- Consumes:
  - `POST /purchase/grn {poIds, requestId}`;
  - `GET /purchase/grn/challan-check`;
  - `GET /purchase/grn/next-numbers?poIds`;
  - `GET /purchase/orders?supplierId&status=SENT|PARTIALLY_RECEIVED`;
  - `GET /purchase/orders/:id?view=receiving`;
  - `GET /purchase/grn/:id?view=editing` (Task 3);
  - the moved receiving pieces (Task 6);
  - `PreviewConfirmDialog` / `usePreviewConfirm` / `GoodsReceiptDocument`.
- Produces: `BookGrnDialog({ onClose, onSaved, grnId? })`. `onSaved(message, stickers?: InwardRef, receipt?: { id; grnNumber })` is the same shape as ReceiveGoodsDialog's, so the page shows `StickersReady` → `QcNowPrompt` as today. Page button: `aria-label="Book GRN"`, label "Book GRN", next to "Receive goods".

- [ ] **Step 1: Write the failing screen check** `$S/ui-book-grn.check.mjs [phone]`. Uses two ZZTEST POs (A, B) of one supplier and one PO (C) of another, all SENT via API.
  - "Book GRN" button opens the window; no PO is ticked and every quantity box is empty.
  - Supplier list shows only suppliers with pending goods POs; picking A's supplier lists A and B, not C.
  - Changing supplier while ticked is refused inline.
  - Ticking A and B adds two "What Arrived" blocks.
  - "Received as ordered" on A fills only A.
  - Preview with nothing entered lists: challan number/date, attachment, "{B} has nothing received". The first problem is scrolled into view.
  - A challan already booked for this supplier shows the challan message before Preview.
  - Fill B, attach a file, Preview: the sheet shows both POs. Confirm saves one GRN; Stickers ready / QC prompt appear.
  - The list row shows "PO-A, PO-B".
  - Correct from the row's menu opens Book GRN with both POs fixed.
  - Book Bill: typing an already-booked invoice number shows "Invoice X is already booked as PB-…" before Preview.
  - `phone`: the same flow at 390px, cards not tables, no horizontal page scroll.
- [ ] **Step 2: Run** `node $S/ui-book-grn.check.mjs`. Expected: FAIL (no Book GRN button).
- [ ] **Step 3: Implement BookGrnDialog** to the spec §7 layout.
  - Sections: Supplier & POs, Delivery Details, What Arrived (one block per ticked PO, the shared receiving pieces), Attachments (required on new).
  - Shell: same as Book Payment (`glass-card po-form`, `Section`, pinned footer "Preview & Confirm GRN").
  - Problems list + `tried` + `jumpTo`, as Book Payment does.
  - `requestId` per open window.
  - On a server refusal (PO_DONE, CHALLAN_ALREADY_BOOKED, …): show it, and reload the POs.
- [ ] **Step 4: Run** `node $S/ui-book-grn.check.mjs` and `… phone`. Expected: all PASS. Re-run `ui-multi-po-reads`, `ui-service-po`, `ui-grn-waiting-order` → PASS.
- [ ] **Step 5: Commit** `Book GRN window: one challan, several POs, one GRN`.

### Task 8: Whole-chain check and go-live readiness

**Files:** Modify `docs/superpowers/specs/2026-12-11-book-grn-multi-po-design.md` (an "As built" note); `MIGRATION-NOTES.md`.

- [ ] **Step 1: Full chain on the test copy**, in one script section `chain` of `tools/check-book-grn.ts`: two-PO GRN → QC with a reject → stickers → one bill for both POs → debit note on the reject → return challan → Track & Trace of a sticker from each PO → GRN history of each PO. Every step asserts both POs and exact quantities. Run `--only=chain` → PASS.
- [ ] **Step 2: Old code against the new database.**
  - Check out `origin/main` into a temporary worktree (`git worktree add $S/old-main origin/main`; reuse this worktree's `node_modules` via a junction).
  - Start its API on port 5109 against the migrated test copy.
  - Save a receipt through `POST /purchase/grn {poId}`.
  - Expected: 201, and the row has `supplierId` filled by the trigger.
  - Stop it and remove the temporary worktree.
- [ ] **Step 3: Full regression** — all `tools/check-book-grn.ts` sections; `check-purchase-rolls.ts` (136); `check-flexible-receiving.ts` (72); `check-grn.mjs`; screen checks `ui-book-grn` (desktop + phone), `ui-multi-po-reads`, `ui-po-same-item`, `ui-same-item-receive`, `ui-service-po-form`, `ui-grn-waiting-order`, `ui-home-smoke`; web + API tsc. Every run cleans its data (`node $S/local-zztest-count.mjs` → items 0).
- [ ] **Step 4: Commit** `Book GRN: whole-chain check, as-built notes`. Show the owner on localhost:3310, and stop for their test.

## Go-live (only after the owner writes "APPROVED FOR LIVE" — not part of the build)

1. `git fetch`, rebase on origin/main, re-run Task 8 step 3.
2. Back up live: `tools/backup-db.ts` → `Desktop/LD ERP Backups/live-before-book-grn-<date>.json`.
3. `migrate status` against live (target must read `aws-0-ap-southeast-1.pooler.supabase.com`, schema `ld_erp`). Re-read `_prisma_migrations` right before applying.
4. `migrate deploy` (this one migration). Read-only check: 0 receipts without `supplierId`, 0 whose `supplierId` differs from their PO's, `grn_po_lots` count = receipts with a lot.
5. Push the branch and open the PR via a compare link. The owner merges. Confirm the deploy read-only (API `/health`, web loads).
