# Flexible Receiving Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A bill may claim more than arrived (a shortage debit note is drafted and the PO line closes), closing short is limited to four roles with a whole-PO "Close remaining" and a tick at receiving, and cancelling the document that closed a line reopens it.

**Architecture:** New service `purchaseShortfall.service.ts` holds the shortfall maths, the shortage note, and close/reopen-by-document; `syncOrderFromReceipts` and its two sums move unchanged to `purchaseOrderSync.service.ts` so the notes router can use them. Routes in `purchase.routes.ts` / `purchase-notes.routes.ts` call the service; screens gain role-gated buttons and the bill / receiving boxes.

**Tech Stack:** Express + Prisma (PostgreSQL, schema `ld_erp`), Next.js 15 / React 19, zod. Checks are `tools/check-*.ts` scripts run with `npx tsx` against a running test API.

**Spec:** `docs/superpowers/specs/2026-12-09-flexible-receiving-design.md` (read it with this plan).

## Global Constraints

- Close-short roles, exact spelling (owner confirmed 9 Dec 2026): `Super Admin`, `Admin`, `MD`, `Store Manager`. A user with `superAdmin: true` also passes.
- One additive migration. Apply only with `npx prisma migrate deploy` to the private test DB `lderp_register` (localhost:5433). Never `migrate dev`, `db push`, `migrate reset`, `prisma format`. Live only after the owner writes **APPROVED FOR LIVE**.
- Test API: throwaway JWT secrets, `DATABASE_URL=postgresql://postgres:demo@localhost:5433/lderp_register?schema=ld_erp`; never the CGRN `.env`. Node via `export PATH="$APPDATA/fnm/node-versions/v26.13.1/installation:$PATH"`.
- The check script refuses any database other than `lderp_register`. Test records are named `ZZTEST …`; never VHAGAR data.
- Screens: theme tokens only, no `dark:` variants; windows in FormFrame; Enter moves, Ctrl+S saves; plain words in every message; keep Save pressable and say what is missing.
- Error codes (exact): `CLOSE_SHORT_ROLE` (403), `UNBILLED_RECEIPT_FIRST`, `BILLED_MORE_THAN_ORDERED_AND_RECEIVED`, `NOTE_STILL_NEEDED`, `NOTE_FROM_SHORTFALL`, `NOTHING_ARRIVED` (all 409 unless said).
- Work in worktree `C:\Users\Admin\Desktop\LD ERP Receiving`, branch `feat/flexible-receiving`. Commit per task; no push until the owner asks.

## Review Focus

1. **Bill in packs** (item bought in boxes of 20, bill line `uomFactor` 20): shortfall and note quantity are in pieces, the note rate is per pack — Task 3 test "packed shortfall".
2. **QC rejects on the receipt:** 980 delivered with 30 rejected, billed 1,000 → shortfall is 20 (measured on delivered `receivedQty`, not accepted) — Task 3 test "rejects don't add to the shortfall".
3. **Rate difference and shortage on one line** with *Book the order's rate*: two notes; shortage priced at the order rate net of discount — Task 3 test "rate and shortage".
4. **Second bill finishes the order:** bill 1 covers GRN-1 exactly, bill 2 over-claims GRN-2 → line closes only after bill 2 — Task 3 test "close waits for the whole order".
5. **Close remaining with one line complete and one short:** only the short line closes; PO becomes COMPLETED — Task 2 test "close remaining, mixed lines".

---

### Task 1: Schema, migration, and the order-sync move

**Files:**
- Modify: `packages/database/prisma/schema.prisma` (model `PurchaseOrderLine` ~L2982, model `PurchaseNote` ~L7036, back-relations on `GRN` ~L3093)
- Create: `packages/database/prisma/migrations/20261209180000_flexible_receiving/migration.sql`
- Create: `apps/api/src/services/purchaseOrderSync.service.ts`
- Modify: `apps/api/src/routes/purchase.routes.ts` (remove `receivedByPoLine` ~L2992, `billedByPoLine` ~L3012, `syncOrderFromReceipts` ~L3375; import them)
- Create: `tools/check-flexible-receiving.ts`

**Interfaces:**
- Produces: `PurchaseOrderLine.shortCloseNoteId String?` (relation `shortCloseNote PurchaseNote? @relation("PoLineClosedByNote", onDelete: SetNull)`), `PurchaseOrderLine.shortCloseGrnId String?` (relation `shortCloseGrn GRN? @relation("PoLineClosedByGrn", onDelete: SetNull)`), both `@@index`; `PurchaseNote.raisedForShortfall Boolean @default(false)`.
- Produces: `export async function receivedByPoLine(tx, poLineIds: string[]): Promise<Map<string, number>>`, `export async function billedByPoLine(tx, poLineIds: string[], excludeBillId?: string): Promise<Map<string, number>>`, `export async function syncOrderFromReceipts(tx, poId: string)` — moved verbatim, same behaviour.
- Produces (check script): helpers `call(method, path, body?)`, `loginAs(role: 'Admin'|'MD'|'Store Manager'|'Other')`, `makeOrder(lines: Array<{ qty: number; rate: number; packOf?: number }>)` → `{ poId, lineIds }`, `receive(poId, lines: Array<{ poLineId; qty; rejected?: number }>, extra?)` → `{ grnId, grnLineIds }`, `bill(supplierId, lines, extra?)` → response. Bodies follow `tools/check-grn.mjs` and `tools/check-buy-units-api.ts`. `loginAs('Other')` uses an existing role outside the four that has purchase edit; the script stops with a clear message if none exists. Role users are made once via `POST /api/settings/users` (`ZZTEST <role> <stamp>`).

- [ ] **Step 1:** Write `tools/check-flexible-receiving.ts` with the DB guard (`current_database() === 'lderp_register'`), the helpers, and section `schema`: `PO line has shortCloseNoteId, shortCloseGrnId; note has raisedForShortfall` (read one row through Prisma with `select` of the three fields).
- [ ] **Step 2:** Run it (API on 5107). Expected: FAIL — Prisma does not know the fields.
- [ ] **Step 3:** Add the schema fields and write `migration.sql` by hand: `ALTER TABLE "purchase_order_lines" ADD COLUMN "shortCloseNoteId" TEXT, ADD COLUMN "shortCloseGrnId" TEXT;` two FKs `ON DELETE SET NULL ON UPDATE CASCADE`, two indexes; `ALTER TABLE "purchase_notes" ADD COLUMN "raisedForShortfall" BOOLEAN NOT NULL DEFAULT false;`. Stop the test API, `npx prisma generate`, `npx prisma migrate deploy` (test DB env), restart the API.
- [ ] **Step 4:** Move the three functions to `purchaseOrderSync.service.ts` unchanged and import them in `purchase.routes.ts`. `npx tsc --noEmit -p apps/api` clean.
- [ ] **Step 5:** Run the script. Expected: `schema` PASS.
- [ ] **Step 6:** Commit `feat(purchase): link a closed PO line to the note or receipt that closed it`.

### Task 2: Close short by role, Close remaining, reopen

**Files:**
- Modify: `apps/api/src/lib/accessCatalog.ts` (beside `ADMIN_ROLES` ~L39)
- Modify: `apps/api/src/routes/purchase.routes.ts` (`/orders/:id/lines/:lineId/short-close` ~L1930, `/reopen` ~L2007; new route beside them)
- Test: `tools/check-flexible-receiving.ts` section `roles`

**Interfaces:**
- Produces: `export const CLOSE_SHORT_ROLES = ['Super Admin', 'Admin', 'MD', 'Store Manager'] as const`; `export function mayCloseShort(user?: { role?: string; superAdmin?: boolean } | null): boolean`.
- Produces: `PATCH /purchase/orders/:id/short-close` body `{ reason: string (min 5) }` → `{ data: PO with poInclude, message }`.
- The three routes use `requirePermission(MODULE, 'view')` and refuse `!mayCloseShort(req.user)` with 403 `CLOSE_SHORT_ROLE`: "Only Super Admin, Admin, MD or Store Manager can close a line short."
- Reopen also clears `shortCloseNoteId` and `shortCloseGrnId`; when the line was closed by a note whose status is not `CANCELLED`, the message ends "DN-… still claims N back. Once the goods are received, cancel that note."

- [ ] **Step 1:** Add tests: `Other role: close short refused 403 CLOSE_SHORT_ROLE`, same for reopen and close remaining; `MD can close short` (MD has no purchase edit); `Store Manager can close remaining`; `close remaining closes only lines with a balance` (Review Focus 5: line A received in full, line B 980/1,000 → B closed, A untouched, PO `COMPLETED`); `close remaining refused NOTHING_ARRIVED on a PO with no receipt`; `close remaining refused when no line has a balance (NOTHING_PENDING)`; `reopen clears both links`.
- [ ] **Step 2:** Run. Expected: FAIL on the role and close-remaining tests.
- [ ] **Step 3:** Implement `mayCloseShort`, the guards, and the close-remaining route (same fields as the line close, one transaction, `syncOrderFromReceipts`, audit log `UPDATE`). `NOTHING_ARRIVED` message: "Nothing has arrived on PO-… — cancel the order instead."
- [ ] **Step 4:** Run. Expected: `roles` all PASS; `schema` still PASS.
- [ ] **Step 5:** Commit `feat(purchase): close short limited to four roles; close remaining on a whole PO`.

### Task 3: Bill shortfall → shortage debit note → close

**Files:**
- Create: `apps/api/src/services/purchaseShortfall.service.ts`
- Modify: `apps/api/src/routes/purchase.routes.ts` (`checkAgainstReceipts` ~L5082, `bookBill` ~L5693, `POST /bills` message ~L5985, cash-expense caller ~L6004 unchanged)
- Test: section `bill`

**Interfaces:**
- Consumes: `billedByPoLine`, `receivedByPoLine`, `syncOrderFromReceipts` (Task 1).
- Produces:
  - `export interface BillShortfall { lineIndex: number; grnLineId: string; poLineId: string; itemId: string; qty: number /* pieces */ }`
  - `export async function findBillShortfalls(tx, lines: Array<{ grnLineId?: string | null; qty: number /* pieces */ }>, excludeBillId?: string): Promise<BillShortfall[]>` — per bill line, `qty − (delivered − billed on other live bills)` when positive. Throws `UNBILLED_RECEIPT_FIRST` when a shortfall line's PO line has another live receipt line with room left that is not on this bill ("GRN-… also brought 480 mtr of this — add it to this bill before claiming a shortfall."). Throws `BILLED_MORE_THAN_ORDERED_AND_RECEIVED` when the PO line's billed total (all live bills incl. this) exceeds `max(ordered, received)`.
  - `export async function raiseShortageNote(tx, a: { bill: { id: string; billNumber: string; poId: string | null; supplierId: string; billDate: Date }; isIntraState: boolean; userId: string; shortfalls: BillShortfall[] }): Promise<{ id: string; noteNumber: string }>` — reads the bill lines by `sortOrder`; one `DRAFT` note, `reason SHORT_QUANTITY`, `issuedBy OUR_COMPANY`, `docType OUR_DEBIT_NOTE`, `effect REDUCES_PAYABLE`, `raisedForShortfall true`, `reasonNote "Short delivery on PB-…"`; each line `billLineId` only, qty in pieces with the bill line's `uomId`/`uomFactor`, `unitPrice = bill line unitPrice × (1 − discount/100)` (per pack), the line's GST % and HSN; priced with `priceNote`.
  - `export async function closeLinesBilledInFull(tx, a: { noteId: string; noteNumber: string; billNumber: string; poLineIds: string[]; userId: string }): Promise<string[] /* poIds */>` — closes a line when billed on all live bills ≥ ordered, `pendingQty > 0`, not already closed; reason "Billed in full on PB-…; shortfall claimed on DN-…"; sets `shortCloseNoteId`. Caller syncs the returned POs.
- `checkAgainstReceipts` stops throwing `BILLED_MORE_THAN_RECEIVED`; `GRN_ALREADY_BILLED` and the supplier / cancelled checks stay. `bookBill` calls `findBillShortfalls` on `stockLines` after it, raises the note after the rate note, closes, syncs, and returns `{ bill, debitNoteRaised, shortageNote: { noteNumber } | null }`. `POST /bills` message adds "DN-… is waiting in draft for the N short." (both notes may be named in one message).

- [ ] **Step 1:** Add tests: `bill 1,000 on 980 received books; note SHORT_QUANTITY DRAFT raisedForShortfall, qty 20, rate = bill rate`; `PO line closed short, linked to the note, PO COMPLETED`; `GRN_ALREADY_BILLED still refused`; `two lorries, one on the bill → UNBILLED_RECEIPT_FIRST`; `both lorries on the bill → shortfall 20`; `1,100 billed on 1,000 ordered / 980 received → BILLED_MORE_THAN_ORDERED_AND_RECEIVED`; `1,522 received billed 1,522 → no note`; `billed 990 of 1,000 with 980 received → note 10, line stays open`; Review Focus 1 `packed shortfall` (box of 20: note qty in pcs, unitPrice per box); 2 `rejects don't add to the shortfall` (980 delivered, 30 rejected, billed 1,000 → 20); 3 `rate and shortage` (DEBIT_NOTE choice → WRONG_RATE note + SHORT_QUANTITY note priced at order rate net of a 5% line discount); 4 `close waits for the whole order` (bill 1 = GRN-1 exact → open; bill 2 over GRN-2 → closed).
- [ ] **Step 2:** Run. Expected: FAIL (`BILLED_MORE_THAN_RECEIVED` today).
- [ ] **Step 3:** Implement the service and the `bookBill` / `checkAgainstReceipts` changes.
- [ ] **Step 4:** Run. Expected: `bill` PASS; earlier sections PASS; `tools/check-purchase-pricing.ts` still passes.
- [ ] **Step 5:** Commit `feat(purchase): book a bill as invoiced; short quantity goes on a draft debit note`.

### Task 4: The shortage note lives and dies with its bill

**Files:**
- Modify: `apps/api/src/services/purchaseShortfall.service.ts`
- Modify: `apps/api/src/routes/purchase.routes.ts` (`refuseIfNoted` ~L2868, `PATCH /bills/:id` ~L6047, bill cancel ~L6300, `DELETE /bills/:id` ~L6443)
- Modify: `apps/api/src/routes/purchase-notes.routes.ts` (`PATCH /:id` ~L714, `POST /:id/cancel` ~L1103, `DELETE /:id` ~L1191)
- Test: section `note`

**Interfaces:**
- Produces:
  - `export async function reopenLinesClosedBy(tx, by: { noteId: string } | { grnId: string }): Promise<Array<{ poNumber: string; itemName: string; skipped?: string }>>` — reopens lines still `shortClosed` with that link, clears both links, runs `assertSampleReopen` (services/sampleSourcing.service.ts) per line and on refusal leaves that line closed with `skipped` = its message; syncs each PO.
  - `export async function shortfallStillNeeded(tx, noteId: string): Promise<{ billNumber: string; qty: number } | null>` — for a `raisedForShortfall` note: recomputes the bill's shortfalls (`findBillShortfalls` with the bill's own lines, `excludeBillId` = that bill); non-null when any remain.
  - `export async function cancelOwnShortageNote(tx, billId: string, userId: string, reason: string): Promise<string | null /* noteNumber */>` — cancels the bill's `raisedForShortfall` note (reversing stock/posting the way the note-cancel route does: `syncBillAdjustments`, `postWithin`), then `reopenLinesClosedBy({ noteId })`.
- `refuseIfNoted` ignores the bill's own `raisedForShortfall` note. Bill cancel and bill delete call `cancelOwnShortageNote` first. Bill edit: own note `DRAFT` → cancel it, rerun the Task 3 path (new note, new close); own note `POSTED` → 409 `BILL_HAS_NOTES` "Cancel PB-… and book it again — DN-… is cancelled with it."
- Note cancel and delete: `shortfallStillNeeded` non-null → 409 `NOTE_STILL_NEEDED` "PB-… still bills N more than arrived. Cancel the bill, or correct the receipt if the goods did arrive."; otherwise proceed and `reopenLinesClosedBy({ noteId })`; the message names reopened lines ("PO-… · item is pending again").
- Note edit on a `raisedForShortfall` note: items, quantities, bill and bill lines must equal the saved ones, else 409 `NOTE_FROM_SHORTFALL` "DN-… claims what PB-… billed beyond what arrived, so its items and quantities stay as they are. Change the rate, GST or remarks here."

- [ ] **Step 1:** Add tests: `note cancel refused NOTE_STILL_NEEDED while the bill over-claims`; `draft note delete refused the same`; `note edit of qty refused NOTE_FROM_SHORTFALL; remarks edit allowed`; `bill cancel cancels its note and reopens the line (pending 20)`; `unpaid bill edit with draft note remakes the note (new number) and the close`; `posted note: bill edit refused BILL_HAS_NOTES`; `bill delete (admin) cancels the note and reopens`; `another note on the bill still blocks cancel (BILL_HAS_NOTES)`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: `note` PASS; earlier sections PASS.
- [ ] **Step 5:** Commit `feat(purchase): a shortage note goes with its bill; cancelling it reopens the PO line`.

### Task 5: Receiving — close the rest, receipt cancel/delete, corrections, live claims

**Files:**
- Modify: `apps/api/src/schemas/grn.schemas.ts` (`createGrnSchema` ~L213)
- Modify: `apps/api/src/routes/purchase.routes.ts` (`POST /grn` ~L3757, `prepareGrnLines` ~L3205 + `BookablePoLine`, `PATCH /grn/:id` ~L3973 incl. `GRN_BELOW_BILLED` ~L4216, `DELETE /grn/:id` ~L4378, `/grn/:id/cancel` ~L4613, `GET /orders/:id?view=receiving` ~L1158)
- Modify: `apps/api/src/services/purchaseShortfall.service.ts`
- Test: section `receiving`

**Interfaces:**
- Produces: create body `closeRest?: string[]` (PO line ids), `closeRestReason?: string` (min 5 when `closeRest` non-empty; zod message "Say why the rest is not coming — one line is enough"). Non-empty `closeRest` from a user who fails `mayCloseShort` → 403 `CLOSE_SHORT_ROLE`.
- Produces: `export async function liveShortfallByBillLine(tx, billLineIds: string[]): Promise<Map<string, number>>` (qty on non-cancelled `raisedForShortfall` notes) and `export async function liveShortClaimsByPoLine(tx, poLineIds: string[]): Promise<Map<string, Array<{ noteNumber: string; qty: number }>>>`.
- Receiving view: each PO line gains `shortClaims: Array<{ noteNumber: string; qty: number }>`.
- `prepareGrnLines(poLines, already, lines, overReason, selfGrnId?: string)`: a line closed short with `shortCloseGrnId === selfGrnId` is allowed.
- `GRN_BELOW_BILLED` compares received with billed − `liveShortfallByBillLine`. A correction that raises received on a line with a live shortage claim saves, and its message adds "DN-… claims N of this — cancel it if these are those goods."
- `POST /grn`: after booking, close `closeRest` lines that still have a balance (skip others silently), `shortCloseGrnId` = the new GRN, reason = `closeRestReason`, then sync. GRN cancel and delete call `reopenLinesClosedBy({ grnId })` (delete: before the row goes).

- [ ] **Step 1:** Add tests: `Store Manager receives 980 with closeRest → line closed, linked, PO COMPLETED`; `Other role with closeRest → 403`; `closeRest without reason → 400`; `closeRest on a line received in full → skipped, no error`; `cancel that GRN → line reopens, pending 1,000`; `delete that GRN → line reopens`; `correcting a GRN on a line it closed itself is allowed`; `980 received, 1,000 billed with live note: vehicle number correction allowed`; `correction up to 1,000 saves and names the note`; `receiving view shows shortClaims for a line with a live note`; `late goods: reopen a note-closed line, receive 20, note cancel now allowed`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the whole script. Expected: all sections PASS. `node tools/check-grn.mjs` (as documented in its header) still passes.
- [ ] **Step 5:** Commit `feat(purchase): close the rest at receiving; cancelling a receipt reopens what it closed`.

### Task 6: Screens — PO page, GRN page, bill form, Receive goods

**Files:**
- Modify: `apps/web/src/lib/access.ts` (beside `ADMIN_ROLES` ~L28)
- Modify: `apps/web/src/app/(dashboard)/purchase/orders/page.tsx` (`rowActions` ~L559, line close/reopen buttons ~L1389–1430, confirm ~L1565)
- Modify: `apps/web/src/app/(dashboard)/purchase/grn/page.tsx` (close/reopen buttons ~L2058–2110)
- Modify: `apps/web/src/components/purchase/PurchaseBillDialog.tsx` (`overBilled` ~L2292, amber box ~L2888)
- Modify: `apps/web/src/components/purchase/ReceiveGoodsDialog.tsx` (line rows, submit body ~L1783, validation ~L1580)
- Test: Playwright script `scratchpad/ui-flexible-receiving.check.mjs` (not committed)

**Interfaces:**
- Produces: `export const CLOSE_SHORT_ROLES` (same four) and `export const canCloseShort = (role?: string | null) => boolean` (true for `SUPER_ROLE` too).
- PO page: Close short / Reopen buttons render only when `canCloseShort(currentUser()?.role)`. Row action `close-remaining` "Close remaining" (icon `Scissors`) when the PO is `SENT`/`PARTIALLY_RECEIVED`, a line has `pendingQty > 0` and is not closed, and the role passes. Its confirm (existing ConfirmDialog pattern, `requireReason`) lists each line: "test fabric 1 · ZZN2PY7 — 20 mtr".
- GRN page: the same role gate on Close short / Reopen.
- Bill form: a line with billed > room left shows, in place of "Saving this will be refused": "Billed 1,000 mtr · received 980 mtr · short 20 mtr — a debit note for 20 mtr plus tax is raised in draft." The save success shows the server message.
- Receive goods: for `canCloseShort` users, a line this receipt leaves short shows an unticked checkbox "Close the rest — N mtr not coming"; any ticked shows a required "Why the rest is not coming" box (validated like "Why more than ordered"); body sends `closeRest`, `closeRestReason`. A line with `shortClaims` shows amber "DN-… claims N mtr of this back — if these are those goods, cancel that note after saving." Not shown while editing a GRN.

- [ ] **Step 1:** Write the Playwright check: as Store Manager — PO with a 20 m balance shows "Close remaining", confirm lists the line, closing works; receive 980 with the tick + reason → PO completed; as Other role — no Close short / Close remaining / tick; bill form with 1,000 on 980 shows the short box and saves with a DN message; a line with a live claim shows the amber note; phone width (390px) has no sideways scroll in the bill box and the tick row.
- [ ] **Step 2:** Run against web 3308 (`NEXT_PUBLIC_API_URL=http://localhost:5107/api`). Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS. `npx tsc --noEmit -p apps/web` and `-p apps/api` clean.
- [ ] **Step 5:** Commit `feat(purchase): close remaining, close-the-rest tick and bill shortage box on screen`.

### Task 7: Whole-branch check

- [ ] **Step 1:** Run every section of `tools/check-flexible-receiving.ts`, `tools/check-purchase-pricing.ts`, `tools/check-purchase-summary.ts`, `tools/check-grn.mjs`, both type-checks, and the Playwright check. All PASS.
- [ ] **Step 2:** One fresh reviewer (most capable model) reads the spec, this plan and `git diff origin/main...HEAD`; fix what it confirms; re-run Step 1.
- [ ] **Step 3:** Update memory (`project_flexible_receiving.md` + index line): branch, migration name, "live needs APPROVED FOR LIVE".
