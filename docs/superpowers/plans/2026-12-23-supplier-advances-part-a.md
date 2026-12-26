# Supplier Advances (Part A) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pay a supplier an advance from Purchase → Supplier Payments, see what is left of it, set it off against that supplier's bills, and undo a set-off — without changing any existing payment, bill or voucher.

**Architecture:** An advance is a `SupplierPayment` with no bill (the model and the books already allow it). A new table `supplier_advance_set_offs` records "this advance cleared ₹X of this bill". Every place that sums a bill's payments adds its set-offs (zero for all existing bills). The advance's own voucher is rewritten after each set-off to carry AGAINST_REF lines for the bills it cleared and ADVANCE for the rest, as Sales does for an applied receipt. New behaviour comes only through new routes and new buttons.

**Tech Stack:** Prisma 5 + PostgreSQL (schema `ld_erp`), Express + zod (`apps/api`), Next.js + React (`apps/web`), check scripts run with `npx tsx` from `apps/api`.

**Spec:** `docs/superpowers/specs/2026-12-23-supplier-advances-old-bills-design.md`

## Global Constraints

- Purchase is live with real entries: **existing logic and functionality must not change.** Existing routes, screens and buttons keep their behaviour; new behaviour only through new routes and new buttons.
- Every added term in an existing calculation is the sum of set-off rows for that bill — zero for every existing entry.
- The migration only adds (one table, three nullable columns, one CHECK). Nothing renamed, dropped, back-filled or rewritten.
- Never `prisma migrate dev`, `migrate reset`, `db push` or `prisma format`; only `migrate deploy`, and only against a local `lderp_restore_*_test` database during this plan.
- Never touch live. Never use VHAGAR data in tests. Test passwords and JWT secrets only in scratchpad files.
- Screen words are plain business English. Save stays enabled and says what is missing. Enter moves to the next box; Ctrl+S saves. Number boxes use `StepInput`. Every new window is a FormFrame-style dialog with date, person and note at the top and a preview before save (`usePreviewConfirm` / `PreviewConfirmDialog`). Mobile-friendly. Theme tokens only, no `dark:` classes.
- Commit locally only. No push, no PR until the owner says so in their own words.
- Node is not on PATH in tool shells: `export PATH="/c/Users/Admin/AppData/Roaming/fnm/node-versions/v26.13.1/installation:$PATH"`.

## Review Focus

1. **Two set-offs at once against the same bill or advance** (two clerks): the second must see the first and be refused if it would over-clear. Test in Task 6 (`two set-offs in parallel cannot over-clear`).
2. **Advance money already settled in Accounts** (a refund entered as an Accounts Receipt against the advance): it must not be set off again. Test in Task 6 (`money settled elsewhere is not set off again`).
3. **A set-off on an advance dated in a closed accounting period**: the set-off saves (only bill references change) and the books stay balanced. Test in Task 6 (`closed period: set-off still saves, voucher balances`).
4. **Paisa rounding**: setting off ₹0.01 more than is left, or amounts with three decimals, is refused cleanly. Test in Task 6 (`one paisa over is refused`) and Task 2 (`three decimals refused`).
5. **An existing bill or payment is re-saved after release** (edit, pay, debit note, reverse): its figures come out exactly as before. Test in Task 4 (snapshot compare after re-syncing every bill and re-posting every document).

---

### Task 1: Snapshot tool and the "before" snapshot

**Files:**
- Create: `tools/snapshot-supplier-payables.ts`
- Create (scratchpad, not committed): a test-DB build script copied from the session's `make-pobrand-test-db.ps1` pattern, making `lderp_restore_advances_test` from `lderp_restore_live` (backup-db.ts SELECTs only → create-db.mjs → `migrate deploy` → restore-db.ts).

**Interfaces:**
- Produces: `npx tsx ../../tools/snapshot-supplier-payables.ts take <file>` and `compare <a> <b>` (exit 1 on any difference). Refuses any database whose name does not start with `lderp_restore` or `lderp_demo`.

- [ ] **Step 1:** Write the tool. `take` writes JSON with, sorted by id:
  - every `purchase_invoices` row: `id, billNumber, status, totalAmount, tdsAmount, noteAdjustment, paidAmount, balanceAmount`;
  - every `supplier_payments` row: all columns except `updatedAt`;
  - every voucher (`acc_vouchers`) whose `sourceType` is `PURCHASE_BILL`, `SUPPLIER_PAYMENT` or `PURCHASE_NOTE`: `voucherNo, date, status, narration, amount`, with its lines (`ledgerId, debit, credit`) and each line's bill refs (`kind, billNo, billDate, amount`);
  - every opening bill reference (`acc_bill_refs` with no line).
  `compare` prints each differing key and exits 1 if any.
- [ ] **Step 2:** Build `lderp_restore_advances_test` on origin/main's migrations (before this plan's migration exists).
- [ ] **Step 3:** Run `take` against it → `scratchpad/advances-before.json`. Expected: file written, counts printed (bills, payments, vouchers).
- [ ] **Step 4:** Run `compare` of the file with itself. Expected: `0 differences`, exit 0.
- [ ] **Step 5:** Commit `tools/snapshot-supplier-payables.ts`.

### Task 2: Database and pure rules

**Files:**
- Modify: `packages/database/prisma/schema.prisma`
- Create: `packages/database/prisma/migrations/20261224143000_supplier_advance_set_offs/migration.sql` (planned as 20261223170000, renamed so no other branch's migration shares its timestamp)
- Create: `apps/api/src/services/supplierAdvanceMath.ts` (no imports from services — used by posting and by the advance service)
- Modify: `apps/api/src/schemas/payment.schemas.ts` (add exports only; existing exports untouched)
- Test: `tools/check-supplier-advance-rules.ts` (no database, like `tools/check-payment-rules.ts`)

**Interfaces:**
- Produces (schema):
  - `model SupplierAdvanceSetOff` → `@@map("supplier_advance_set_offs")`: `id`, `paymentId` (→ SupplierPayment, relation `"AdvanceSetOffs"`, onDelete Restrict), `invoiceId String?` (→ PurchaseInvoice, relation `"BillAdvanceSetOffs"`, onDelete Restrict), `openingBillNo String?` (Part B), `amount Decimal(12,2)`, `setOffDate DateTime`, `note String?`, `createdById` (→ User, relation `"AdvanceSetOffsMade"`), `createdAt`. `@@unique([paymentId, invoiceId])`, `@@unique([paymentId, openingBillNo])`, `@@index([invoiceId])`.
  - On `SupplierPayment`: `purchaseOrderId String?` (→ PurchaseOrder, relation `"AdvancePO"`, onDelete Restrict), `tdsSectionId String?` (→ TdsSection, relation `"PaymentTdsSection"`, onDelete SetNull), back-relation `advanceSetOffs SupplierAdvanceSetOff[] @relation("AdvanceSetOffs")`.
  - Back-relations only (no SQL) on `PurchaseInvoice.advanceSetOffs`, `PurchaseOrder.advancePayments`, `TdsSection.advancePayments`, `User.advanceSetOffsMade`.
  - Migration SQL: `CREATE TABLE`, the two `ADD COLUMN`s, foreign keys, indexes, and `CHECK ((("invoiceId" IS NOT NULL)::int + ("openingBillNo" IS NOT NULL)::int) = 1)` plus `CHECK ("amount" > 0)`. Header comment says "adds only".
- Produces (`supplierAdvanceMath.ts`):
  - `type AdvanceRef = { kind: 'AGAINST_REF' | 'ADVANCE'; billNo: string; billDate: Date; dueDate: null; amount: number }` (same shape as posting's `PlanRef`).
  - `advanceRefs(a: { paymentNumber: string; date: Date; gross: number }, setOffs: Array<{ billNo: string; billDate: Date; amount: number }>): AdvanceRef[]` — one AGAINST_REF per set-off (amount positive, the supplier side is a debit), then one ADVANCE for `gross − Σ set-offs` when it is ≥ 0.005.
  - `leftOnAdvance(gross: number, setOffTotal: number, settledElsewhere: number): number` — `round2(gross − setOffTotal − settledElsewhere)`, never below 0.
- Produces (`payment.schemas.ts`):
  - `advancePaymentSchema` = `paymentBase.omit({ billId: true }).extend({ supplierId: id('the supplier'), purchaseOrderId: z.string().optional().nullable(), tdsSectionId: z.string().optional().nullable() }).superRefine(checkPaymentDetails)`.
  - `setOffSchema` = `{ setOffDate?: Date (not after today in India), bills: [{ billId, amount: money }] 1..100 with no bill twice, note?: string ≤ 500 }`.
  - `removeSetOffSchema` = `{ reason: string trimmed, 3..500 }`.

- [ ] **Step 1: Write the failing checks** in `tools/check-supplier-advance-rules.ts`:
  - `advanceRefs` with no set-offs → `[{ kind: 'ADVANCE', billNo: 'SP-2627-0007', amount: 10000 }]`;
  - with set-offs 4000 (bill "INV-15") and 6000 (bill "INV-16") on gross 10000 → two AGAINST_REF rows (4000, 6000) and **no** ADVANCE row;
  - with set-off 2500 on gross 10000 → AGAINST_REF 2500 then ADVANCE 7500;
  - `leftOnAdvance(10000, 2500, 0)` = 7500; `leftOnAdvance(10000, 2500, 1000)` = 6500; `leftOnAdvance(100, 100.004, 0)` = 0;
  - `advancePaymentSchema` accepts `{ supplierId: 's', amount: 5000, mode: 'CASH' }`; refuses missing supplier ("Pick the supplier"); refuses 1.005 (three decimals);
  - `setOffSchema` refuses an empty list, the same bill twice, and a date tomorrow.
- [ ] **Step 2: Run** `cd apps/api && npx tsx ../../tools/check-supplier-advance-rules.ts`. Expected: fails (module not found).
- [ ] **Step 3:** Write `supplierAdvanceMath.ts`, the three schemas, the schema.prisma changes and the migration SQL.
- [ ] **Step 4: Run** the check again. Expected: all PASS, exit 0.
- [ ] **Step 5:** `npx prisma generate` (stop any API of this worktree first — it holds the engine file), apply with `migrate deploy` to `lderp_restore_advances_test` only, and confirm `migrate status` says up to date.
- [ ] **Step 6:** Commit schema, migration, math file, schemas, check.

### Task 3: Advance service (database reads and the set-off write)

**Files:**
- Create: `apps/api/src/services/supplierAdvance.service.ts`
- Modify: `apps/api/src/lib/lockRow.ts` (add `supplierPayment: 'supplier_payments'` to `TABLES` only)

**Interfaces:**
- Consumes: `leftOnAdvance` (Task 2), `lockRow`, `round2`, `AppError`.
- Produces:
  - `billSetOffTotal(tx, billId: string, asOfEnd?: Date): Promise<number>` — Σ `amount` of the bill's set-offs (only those with `setOffDate ≤ asOfEnd` when given).
  - `settledElsewhere(tx, p: { id: string; supplierId: string; paymentNumber: string }): Promise<number>` — finds the supplier's ledger with `tx.ledger.findUnique({ where: { supplierId } })` (never creates one; 0 when none), then `−Σ billRef.amount` for refs `kind AGAINST_REF, billNo = paymentNumber, ledgerId`, on POSTED vouchers that are not this payment's own voucher (`sourceType 'SUPPLIER_PAYMENT', sourceId p.id`).
  - `advanceLeft(tx, paymentId: string): Promise<{ gross: number; setOff: number; elsewhere: number; left: number }>` — refuses `NOT_AN_ADVANCE` (payment has `invoiceId`) .
  - `openAdvances(tx, supplierId?: string): Promise<Array<{ id; paymentNumber; paymentDate; supplier: { id; name }; purchaseOrder: { id; poNumber } | null; amount; tdsAmount; setOff; elsewhere; left }>>` — POSTED payments with no bill, `left > 0`, oldest first.
  - `type SetOffInput = z.infer<typeof setOffSchema>` (from `payment.schemas.ts`).
  - `writeSetOffs(tx, advanceId: string, input: SetOffInput, userId: string): Promise<{ billIds: string[] }>` — does every check and writes rows; does **not** sync bills or post (the route does, see Task 5). Checks, in order, with these codes:
    1. `lockRow(tx, 'supplierPayment', advanceId)`, then each bill id sorted with `lockRow(tx, 'purchaseBill', …)`;
    2. `NOT_FOUND`; `NOT_AN_ADVANCE`; `REVERSED`;
    3. per bill: `NOT_FOUND`; `OTHER_SUPPLIER`; `BILL_CANCELLED`; `SET_OFF_BEFORE_BILL` (set-off day before bill day); `TDS_ALREADY_ON_BILL` when the advance's `tdsAmount > 0` and the bill's `tdsAmount > 0`; `OVER_BILL` when the amount is more than the bill still owes (owed = `totalAmount − tdsAmount − noteAdjustment − Σ posted payments (amount + tds) − billSetOffTotal`);
    4. `SET_OFF_BEFORE_ADVANCE`; `MORE_THAN_LEFT` when Σ amounts > `advanceLeft().left`;
    5. upsert on `(paymentId, invoiceId)`: an existing pair has its amount increased.
  - `deleteSetOff(tx, advanceId: string, setOffId: string): Promise<{ billId: string | null; amount: number }>` — `NOT_FOUND` unless the row belongs to that advance.
  - `hasSetOffs(tx, paymentId: string): Promise<boolean>`.
  Messages name the bill and the figures in plain words, e.g. "Only ₹7,500.00 of SP-2627-0007 is left to set off; ₹8,000.00 was asked for."

- [ ] **Step 1:** Write the service and the `TABLES` entry.
- [ ] **Step 2:** `cd apps/api && npx tsc --noEmit`. Expected: exit 0.
- [ ] **Step 3:** Commit.

(Its behaviour is checked through the routes in Task 6.)

### Task 4: Teach existing sums about set-offs (zero change for existing entries)

**Files:**
- Modify: `apps/api/src/routes/purchase.routes.ts` — `syncBillFromPayments` (~7324), `recordPayment` owed (~7658), payment print `balanceBefore` (~7533), `billDeleteImpact` blockers (~7022), the wording of the `BILL_PAID` refusals on bill edit (~6631) and cancel (~6924), and `export` on `syncBillFromPayments`.
- Modify: `apps/api/src/services/purchaseNote.service.ts` — `syncBillAdjustments` paid (~889).
- Modify: `apps/api/src/reports/definitions/supplier-outstanding.ts` — "as on" paid (~166–181): also select `advanceSetOffs { amount, setOffDate }` and add those dated on or before the day to `paid`.
- Modify: `apps/api/src/services/accounts/posting.service.ts` — `planSupplierPayment` (~580).
- Modify: `apps/api/src/reports/definitions/tds-register.ts` — a payment row with no bill takes its base as `amount + tdsAmount` and its section from the payment's `tdsSection` (today's code assumes a bill).
- Test: `tools/check-advances-no-change.ts` (rollback transaction, like `tools/check-accounts-posting.ts`).

**Interfaces:**
- Consumes: `billSetOffTotal`, `hasSetOffs` (Task 3); `advanceRefs` (Task 2).
- Rules:
  - `syncBillFromPayments` and `syncBillAdjustments`: `paidAmount = Σ payment.amount + billSetOffTotal(bill)`; withheld and the status rule unchanged.
  - `recordPayment`: `alreadyPaid` also adds `billSetOffTotal`.
  - `balanceBefore` on the print also subtracts set-offs dated before the payment was created.
  - `billDeleteImpact`: one blocker per set-off, "SP-… (an advance) is set off against it — remove that set-off first".
  - Edit/cancel `BILL_PAID` messages add "or an advance set off against it" — code and condition unchanged.
  - `planSupplierPayment`: include `tdsSection` and `advanceSetOffs` (with each bill's number and dates). With a bill: plan exactly as today. With no bill: refs = `advanceRefs({ paymentNumber, date, gross: amount + tds }, setOffs mapped to { billNo: supplierBillNo(bill), billDate: istDay(supplierInvoiceDate ?? billDate), amount })`. TDS ledger section: `invoice?.tdsSectionRef ?? tdsSection ?? supplier.tdsSection ?? null`. Narration with set-offs: "Paid to {supplier} on account, set off against bill {A}, {B}"; without: unchanged.

- [ ] **Step 1: Write the failing check** `tools/check-advances-no-change.ts`. Inside one transaction that always throws at the end, for every purchase bill call `syncBillFromPayments` and compare paid/balance/status with what was stored; for every bill, payment and posted purchase note call `postDocument` and require "no change", judged the same way `tools/check-accounts-posting.ts` judges "posting again changes nothing". Expected labels: `every bill re-syncs to the same figures (N bills)`, `every document re-posts with no change (N documents)`. It fails now only because `syncBillFromPayments` is not exported.
- [ ] **Step 2: Run** `cd apps/api && DATABASE_URL=…lderp_restore_advances_test… npx tsx ../../tools/check-advances-no-change.ts`. Expected: FAIL (import).
- [ ] **Step 3:** Make the changes listed above.
- [ ] **Step 4: Run** the check. Expected: both PASS.
- [ ] **Step 5:** Run `snapshot-supplier-payables.ts take scratchpad/advances-after-code.json` and `compare scratchpad/advances-before.json scratchpad/advances-after-code.json`. Expected: `0 differences`.
- [ ] **Step 6:** Run `tools/check-accounts-posting.ts`, `tools/check-payment-rules.ts` and `tools/check-accounts.ts` against the test DB. Expected: same pass counts as on origin/main (run them on main's code first and note the counts).
- [ ] **Step 7:** `npx tsc --noEmit` in `apps/api`. Commit.

### Task 5: Routes

**Files:**
- Modify: `apps/api/src/routes/purchase.routes.ts` — new routes next to the payment routes; `paymentInclude` gains `purchaseOrder { id, poNumber }`, `tdsSection { id, section }` and `advanceSetOffs { id, amount, setOffDate, note, invoice { id, billNumber, supplierInvoiceNo } }` (added fields only); guards on reverse (~7833) and delete (~7131).

**Interfaces:**
- Consumes: Task 2 schemas, Task 3 service, `syncBillFromPayments`, `postWithin`, `nextDocumentNumber(tx, 'SP', when)`, `writeAuditLog`.
- Produces (all under `requirePermission(MODULE, …)` like their neighbours; register `/payments/advances` **before** `/payments/:id`):
  - `POST /purchase/payments/advance` (create) → 201 `{ data: payment, message: "SP-…: ₹5,000.00 paid to {supplier} as an advance." }`. Checks: supplier exists and is active (`BAD_SUPPLIER`); PO, if given, is this supplier's and not cancelled (`BAD_PO`); location and account as `recordPayment` does (`BAD_LOCATION`, `BAD_ACCOUNT`, `ACCOUNT_CLOSED`); TDS above zero needs a section from the body or the supplier (`TDS_SECTION_NEEDED`). Saves `invoiceId: null`, no carried-forward TDS. Then `postWithin(tx, 'SUPPLIER_PAYMENT', id)`.
  - `GET /purchase/payments/advances?supplierId=` (view) → `{ data: openAdvances(...) }`.
  - `POST /purchase/payments/:id/set-offs` (create) → `writeSetOffs`, then `syncBillFromPayments` for each bill, then `postWithin` for the advance, in one transaction (timeout 30 s). Message: "SP-… set off against PB-…, PB-…. ₹X still left." Audit log `UPDATE` on the payment.
  - `DELETE /purchase/payments/:id/set-offs/:setOffId` (delete) with `removeSetOffSchema` → `deleteSetOff`, sync that bill, `postWithin`. Audit log with the reason. Message: "Set-off removed: PB-… is owed ₹X again."
  - `GET /purchase/payments` rows with no bill gain `advanceLeft: number` (from `openAdvances`, 0 when used up).
  - `GET /purchase/payments/outstanding` gains `advances: Array<{ supplierId, supplierName, left }>` (added field only).
  - Reverse and delete of a payment that `hasSetOffs` → 409 `HAS_SET_OFFS` "Remove the set-offs of SP-… first (PB-…, PB-…)."

- [ ] **Step 1:** Add the routes, the include fields and the two guards.
- [ ] **Step 2:** `npx tsc --noEmit` in `apps/api`. Expected: exit 0.
- [ ] **Step 3:** Re-run Task 4's no-change check and snapshot compare. Expected: still `0 differences`.
- [ ] **Step 4:** Commit.

### Task 6: API checks for advances

**Files:**
- Create: `tools/check-supplier-advances.ts` — talks to a running test API (`API_URL`, default `http://localhost:5171/api`) with a JWT signed from `JWT_SECRET` for an active Super Admin; reads the DB with Prisma; refuses any DB not named `lderp_restore_*_test`; deletes only the rows it made (payments, set-offs, bills, vouchers it created) at the end, even on failure.
- Create (scratchpad): start scripts for this worktree's API on 5171 (throwaway secrets) and web on 3371, pointed at `lderp_restore_advances_test`.

**Interfaces:**
- Consumes: Task 5 routes. Makes its own test bills through the existing bill routes for a non-VHAGAR supplier, or uses the copy's open bills only if it restores them afterwards (prefer making its own).

- [ ] **Step 1: Write the checks** (each a PASS/FAIL line):
  - advance without TDS saves, `invoiceId` null, voucher has one ADVANCE ref for the gross, narration "on account";
  - advance with TDS 100 on 10,000 under 194C saves; TDS ledger credited 100;
  - `TDS_SECTION_NEEDED` when TDS is given and neither the body nor the supplier has a section;
  - `BAD_PO` for another supplier's PO;
  - set-off 4,000 against bill A → A's paid +4,000, balance −4,000, status PARTIAL; advance left 6,000 (`GET /payments/advances`); voucher refs = AGAINST_REF A 4,000 + ADVANCE 6,000, still balanced;
  - set-off of the rest across bills B and C in one call; ADVANCE ref gone; advance no longer listed;
  - refusals: `MORE_THAN_LEFT`, `one paisa over is refused`, `OVER_BILL`, `OTHER_SUPPLIER`, `BILL_CANCELLED`, `SET_OFF_BEFORE_BILL`, `SET_OFF_BEFORE_ADVANCE`, `TDS_ALREADY_ON_BILL` (advance with TDS against a bill with TDS), `NOT_AN_ADVANCE` (a normal payment's id);
  - `two set-offs in parallel cannot over-clear` (two requests with `Promise.all`, each for the whole amount left: exactly one succeeds);
  - `money settled elsewhere is not set off again` (insert, inside the test, a posted Accounts Receipt voucher with an AGAINST_REF on the advance's number for 1,000; left drops by 1,000; setting off the old full amount is refused);
  - `closed period: set-off still saves, voucher balances` (close the advance's month in the test, set off, reopen);
  - remove a set-off → bill owed again, voucher back to ADVANCE for that amount;
  - reverse and delete of an advance with set-offs → `HAS_SET_OFFS`; after removing them, reverse works;
  - bill delete with a set-off → refused with the set-off named; bill edit/cancel → `BILL_PAID` with the new wording;
  - Accounts → Outstanding for the supplier equals Purchase's figure (bills less advance left) after each step;
  - paying a normal bill still works exactly as before and its voucher is unchanged in shape.
- [ ] **Step 2: Run** with the test API up. Expected: all PASS; final line `N passed, 0 failed`; test rows removed (count check at the end prints 0 left).
- [ ] **Step 3:** Re-run the snapshot compare against the "before" file. Expected: `0 differences` (the checks cleaned up after themselves).
- [ ] **Step 4:** Commit the check.

### Task 7: Pay advance window

**Files:**
- Create: `apps/web/src/components/purchase/PayAdvanceDialog.tsx`
- Modify: `apps/web/src/app/(dashboard)/purchase/payments/page.tsx` — a **Pay advance** button beside Book Payment (secondary style), opening the dialog; on save show its message and reload.

**Interfaces:**
- Consumes: `POST /purchase/payments/advance`; `PAYMENT_MODES`, `accountLabel`, `money`, `todayValue` from `paymentFields.ts`; `fetchEveryPage` from `@/lib/export` for suppliers (`/masters/suppliers?active=true`, every page — not capped at 200); `/purchase/orders?supplierId=` for that supplier's open POs; TDS sections from Masters; `PreviewConfirmDialog` + `SupplierPaymentDocument` with `invoice: null`.
- Produces: `export function PayAdvanceDialog({ supplierId, onSaved, onClose }: { supplierId?: string; onSaved: (message: string) => void; onClose: () => void })`.

- [ ] **Step 1:** Build it in the same sections and order as `RecordPaymentDialog` (Payment Details with date, supplier, optional PO, amount; How the Money Left; Tax Deducted at Source with a section select defaulting to the supplier's; Notes & Papers). Title "Pay advance", subtitle "Money paid to a supplier before the bill". Missing fields are shown inline; Save stays enabled.
- [ ] **Step 2:** `cd apps/web && npx tsc --noEmit`. Expected: exit 0.
- [ ] **Step 3:** On the test stack, pay an advance through the window; screenshot the window and its preview; check the payment appears under Payments made as "Advance".
- [ ] **Step 4:** Commit.

### Task 8: Set off window and where advances show

**Files:**
- Create: `apps/web/src/components/purchase/SetOffAdvanceDialog.tsx`
- Modify: `apps/web/src/app/(dashboard)/purchase/payments/page.tsx` — Payments made: a no-bill row shows "Advance" and "₹X left" (from `advanceLeft`), a **Set off** action while X > 0, its set-offs listed in the row's detail with a **Remove** action (asks for a reason); Outstanding: "Advance with supplier ₹X" beside that supplier's bills (from `advances`), with a **Set off** link.
- Modify: `apps/web/src/components/purchase/RecordPaymentDialog.tsx` — when `GET /purchase/payments/advances?supplierId=` returns anything for the bill's supplier, one line under the amount: "₹X advance with this supplier — Set off instead", which closes this window and opens the set-off window for this bill. Nothing else in the window changes.

**Interfaces:**
- Consumes: `GET /purchase/payments/advances`, `GET /purchase/payments/outstanding`, `POST /purchase/payments/:id/set-offs`, `DELETE /purchase/payments/:id/set-offs/:setOffId`.
- Produces: `export function SetOffAdvanceDialog({ advanceId, billId, supplierId, onSaved, onClose }: { advanceId?: string; billId?: string; supplierId: string; onSaved: (message: string) => void; onClose: () => void })`. With `advanceId`: pick bills. With `billId`: pick the advance (when the supplier has one, it is chosen).

- [ ] **Step 1:** Build the window: date (default today), the advance with "₹X left", the supplier's unpaid and part-paid bills (bills of the advance's PO first, marked "This advance's PO") each with a `StepInput` amount capped at what is owed, a running "Setting off ₹Y of ₹X", note, preview, Confirm.
- [ ] **Step 2:** Wire the page and the one line in `RecordPaymentDialog`.
- [ ] **Step 2b:** Track & Trace (`/inventory/trace`): if it lists supplier payments today, an advance shows as "Advance" and each set-off as "Advance set off against PB-…"; if it does not list payments, leave it.
- [ ] **Step 3:** `cd apps/web && npx tsc --noEmit`. Expected: exit 0.
- [ ] **Step 4:** On the test stack: set off from the advance, from the bill's Pay window and from Outstanding; remove one set-off; screenshot each.
- [ ] **Step 5:** Confirm with an existing bill of a supplier with **no** advance that the Pay window looks exactly as before (screenshot before/after).
- [ ] **Step 6:** Commit.

### Task 9: Final proof and hand-over to the owner

- [ ] **Step 1:** Fresh `lderp_restore_advances_test` from the owner's local live copy at main's level; `take` before; `migrate deploy` with this branch; start this branch's API; `take` after with no new actions; `compare`. Expected: `0 differences`.
- [ ] **Step 2:** Run every check from Tasks 2, 4 and 6 plus `check-accounts-posting.ts`. Expected: all pass.
- [ ] **Step 3:** Rebase on origin/main; `git merge-tree` against every other open branch; note overlaps.
- [ ] **Step 4:** Leave the test stack running (web 3371 → API 5171 → `lderp_restore_advances_test`) for the owner and tell them what to try. Do not push.
