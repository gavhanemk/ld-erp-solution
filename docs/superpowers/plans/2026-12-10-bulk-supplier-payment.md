# Book Payment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Book Payment form on Supplier Payments that pays several bills of one supplier at once, one payment per bill, after a preview and confirm.

**Architecture:** A new API route `POST /purchase/payments/bulk` runs the existing single-bill `recordPayment()` for each bill inside one transaction (all saved or none). A new web dialog `BookPaymentDialog` lists the supplier's unpaid bills from the existing `GET /purchase/payments/outstanding`, filters them on the screen, and sends the ticked bills with their amounts. No database change.

**Tech Stack:** Express + Prisma + zod (apps/api), Next.js + React (apps/web), Node test scripts against the demo database (e2e/), Playwright in Chrome.

**Spec:** `docs/superpowers/specs/2026-12-10-bulk-supplier-payment-design.md`

## Global Constraints

- No database change, no migration. No new payment fields beyond today's Pay form.
- The existing **Pay** button and `RecordPaymentDialog` behave exactly as before.
- One payment run = one supplier. One payment record per bill (its own SP number).
- Filters only filter; they never tick a bill. Only the checkboxes tick.
- Same validation wording/rules as today's payment (`createPaymentSchema` superRefine): no future date; Reference for NEFT/RTGS/UPI; Cheque no + Cheque date for Cheque/PDC and only for them; Paid Through for every mode except Cash.
- Plain words on screen; buttons: **Book Payment**, **Clear filters**, **Preview & Confirm Payment**, **Confirm**, **Back**.
- Save is never silently disabled: what is missing is shown inline (memory: no silent disabled Save).
- Warnings use `warn-text`; no `dark:` classes; keyboard: Enter moves to the next box, Ctrl+S = Preview & Confirm Payment (the dialog is a `<form>` and follows the app's Ctrl+S handling in `apps/web/src/lib/keys.ts`, the same way `RecordPaymentDialog` gets it).
- Tests write only to the demo database `lderp_demo` and undo their own payments (reverse them) at the end.

## Review Focus

1. A bill whose Pay now is typed above its outstanding → that row shows the error and Preview refuses, naming the bill; nothing is sent.
2. A bill ticked, then hidden by a filter → still paid on Confirm, and the count line says it is hidden but ticked.
3. Payment date earlier than one ticked bill's date → refused before preview, naming that bill (server refuses too: `PAYMENT_BEFORE_BILL`).
4. One bill in the batch fails on the server (paid elsewhere a moment ago) → nothing saved for any bill; the form stays open with the message.
5. Switching supplier with bills ticked → refused in words (same as the bill form), nothing lost.

---

### Task 1: Server — pay several bills in one go

**Files:**
- Modify: `apps/api/src/schemas/payment.schemas.ts` (move the body of `createPaymentSchema`'s superRefine into `checkPaymentDetails`; add `bulkPaymentSchema`)
- Modify: `apps/api/src/routes/purchase.routes.ts` (new route right after `router.post('/payments', …)`, ~line 7146)
- Create: `e2e/api/bulk-payment-test.mjs`
- Modify: `e2e/api/run-all.mjs` (add `['bulk-payment-test.mjs', 'Supplier payments, several bills at once']` to `SUITES`)

**Interfaces:**
- Produces: `POST /purchase/payments/bulk`, permission `requirePermission(MODULE, 'create')`.
  Body: `{ warehouseId?, bankAccountId?, paymentDate?, mode, referenceNo?, chequeNo?, chequeDate?, notes?, bills: Array<{ billId: string; amount: number }> }`.
  201: `{ success: true, data: Payment[] /* paymentInclude */, message: string }` — message `"<n> payments recorded: <SP-…>, <SP-…> — ₹<total>."` (one payment: `"<SP-…> recorded against <PB-…>."`).
  Errors: zod 400s; `MIXED_SUPPLIERS` 400 (`"These bills are from <n> suppliers. One payment run is one supplier's — pay them separately."`); every error `recordPayment` already throws (`OVERPAYMENT`, `BILL_ALREADY_PAID`, `PAYMENT_BEFORE_BILL`, `BILL_CANCELLED`, `ACCOUNT_CLOSED`, …) passes through unchanged.
- Produces: `bulkPaymentSchema` and `type BulkPaymentInput` exported from `payment.schemas.ts`.

- [ ] **Step 1: Write the failing API suite** `e2e/api/bulk-payment-test.mjs` — same shape as `e2e/api/itc04-test.mjs` (`demoDb()`, `adminLogin(db)`, `call()`, `check()`, `skipped()`). Setup reads from the demo: three UNPAID/PARTIAL bills of one supplier with `balanceAmount >= 3` (A, B, C), an active bank account, and (if any) a bill of a different supplier (X). Remember each bill's `paidAmount`/`balanceAmount`. Checks:
  - `BP1` NEFT, bank account, `referenceNo: 'ZZTEST-BULK-<stamp>'`, bills `[{A,1},{B,2}]` → 201; `data.length === 2`; two different `paymentNumber`s; both carry the reference and the same `paymentDate`; A's `paidAmount` +1 and B's +2 (read from the DB); both statuses `PARTIAL`.
  - `BP2` bills `[{C, C.balance}]` → 201; C `status === 'PAID'`, `balanceAmount == 0`.
  - `BP3` bills `[{A,1},{B, B.balanceNow + 1}]` → 400 `OVERPAYMENT`, message names B's billNumber; A's `paidAmount` unchanged from after BP1 (nothing saved).
  - `BP4` same billId twice → 400.
  - `BP5` `bills: []` → 400.
  - `BP6` NEFT without `referenceNo` → 400 (the shared rule).
  - `BP7` `paymentDate` one day before A's `billDate` → 400 `PAYMENT_BEFORE_BILL`.
  - `BP8` bills `[{A,1},{X,1}]` → 400 `MIXED_SUPPLIERS` (SKIP when no X).
  - `BP9` `GET /purchase/payments` lists each BP1 payment with its own `invoice.billNumber` (A and B).
  - Cleanup: `POST /purchase/payments/:id/reverse` with `reason: 'ZZTEST bulk payment check'` for every payment this run made; then A, B, C `balanceAmount` equal their starting values (`BP10`).

- [ ] **Step 2: Run it and see it fail**
  Run (from `e2e/`, demo API restarted on the branch): `E2E_API=http://localhost:5106/api E2E_EMAIL=… E2E_PASSWORD=… node api/bulk-payment-test.mjs`
  Expected: BP1/BP2/BP9 FAIL with 404 (route missing).

- [ ] **Step 3: Implement `checkPaymentDetails` and `bulkPaymentSchema`** in `payment.schemas.ts`.
  `checkPaymentDetails(data: { paymentDate?, mode, referenceNo?, chequeNo?, chequeDate?, bankAccountId? }, ctx: z.RefinementCtx): void` holds today's six rules unchanged; `createPaymentSchema = paymentBase.superRefine(checkPaymentDetails)`.
  `bulkPaymentSchema = paymentBase.omit({ billId: true, amount: true, tdsAmount: true }).extend({ bills: z.array(z.object({ billId: id('a bill to pay'), amount: money })).min(1, 'Tick at least one bill').max(100, 'Pay at most 100 bills at a time') }).superRefine((d, ctx) => { checkPaymentDetails(d, ctx); /* duplicate billId → issue at ['bills'] 'A bill is in the list twice' */ })`.

- [ ] **Step 4: Implement the route** `router.post('/payments/bulk', …)` in `purchase.routes.ts`.
  Parse with `bulkPaymentSchema`. `prisma.$transaction(async (tx) => { … }, { timeout: 60_000, maxWait: 10_000 })`: read the bills' `supplierId`s first (`findMany where id in`), throw `MIXED_SUPPLIERS` when more than one; then, in the order sent, `await recordPayment(tx, { ...shared, billId, amount, tdsAmount: 0 }, userId)` one at a time (sequential — each posts its own accounts entry and number). After the transaction, `writeAuditLog` once per payment (`action: 'CREATE'`, `entityType: 'SupplierPayment'`), then respond 201 with the message above.

- [ ] **Step 5: Run the suite** — Expected: `BP1`–`BP10` PASS (BP8 may SKIP), `0 failed`. Also `cd apps/api && npx tsc --noEmit -p .` clean.

- [ ] **Step 6: Commit** — `git add apps/api/src/schemas/payment.schemas.ts apps/api/src/routes/purchase.routes.ts e2e/api/bulk-payment-test.mjs e2e/api/run-all.mjs` · message `Supplier payments: POST /payments/bulk pays several bills of one supplier in one transaction`.

### Task 2: Web — the Book Payment form: choosing bills and amounts

**Files:**
- Create: `apps/web/src/components/purchase/paymentFields.ts` — move `MODES`, `accountLabel`, `todayValue`, `money`, and the `Warehouse` / `BankAccount` interfaces out of `RecordPaymentDialog.tsx` (exported as `PAYMENT_MODES`, `accountLabel`, `todayValue`, `money`, `PaymentWarehouse`, `PaymentBankAccount`); `RecordPaymentDialog.tsx` imports them — no behaviour change.
- Create: `apps/web/src/components/purchase/BookPaymentDialog.tsx`
- Modify: `apps/web/src/app/(dashboard)/purchase/payments/page.tsx` (export `OutstandingBill`/`BillTrail` types or move them into `BookPaymentDialog.tsx` and import back; add the **Book Payment** button `btn-primary` in the header after Export; `booking` state; render the dialog)
- Create: `e2e/browser/book-payment.mjs`

**Interfaces:**
- Produces: `export function BookPaymentDialog({ onSaved, onClose }: { onSaved: (message: string) => void; onClose: () => void })`.
- Consumes: `GET /purchase/payments/outstanding?supplierId=` (rows: `id, billNumber, supplierInvoiceNo, billDate, dueDate, totalAmount, tdsAmount, paidAmount, balanceAmount, status, supplier, po {id, poNumber}, lines[].grnLine.grn {id, grnNumber}`), `GET /purchase/payments/outstanding` (no supplier, for the Supplier list: distinct `supplier`s with unpaid bills).
- Inside the dialog (Task 3 uses these): state `ticked: Map<billId, string /* Pay now as typed */>`; derived `rows` (filtered), `tickedBills: OutstandingBill[]`, `total: number`, `rowProblem(billId): string | null`.

- [ ] **Step 1: Write the failing browser check** `e2e/browser/book-payment.mjs` (pattern of the scratchpad checks: demo web 3309 → API 5106, Chrome headless, sign-in via API token in localStorage, `:visible` selectors). Checks up to (not including) confirming:
  - **Book Payment** button on `/purchase/payments`; opens a dialog titled "Book Payment".
  - Before a supplier: only Supplier Name is offered; the hint asks for the supplier; the Supplier list holds only suppliers with unpaid bills.
  - Pick the supplier → table shows all its unpaid bills, oldest due first; "Showing N of N bills · 0 ticked"; no box ticked.
  - PO No / Receipt No (GRN) / Supplier Bill No each narrow the table and tick nothing; "All …" in any box shows everything the others allow; **Clear filters** resets the three (and the supplier when nothing is ticked).
  - Tick a bill → its Pay now = its outstanding, row says "Fully paid"; type less → "Partly paid · ₹x left"; type more → the row shows "More than is owed" in `warn-text`/red; untick → Pay now cleared.
  - **ALL** header box ticks every shown bill / unticks them all; part-ticked shows indeterminate.
  - A ticked bill hidden by a filter: count line says "(1 hidden by the filters — still being paid)".
  - Total at the bottom = number of ticked bills and the sum of Pay now (₹ with 2 decimals).
  - Changing the supplier with bills ticked → refused in words; ticks kept.
  - No page errors.

- [ ] **Step 2: Run it** — Expected: FAIL at "Book Payment button".

- [ ] **Step 3: Build the form** in `BookPaymentDialog.tsx`, window shell as `RecordPaymentDialog` (`createPortal`, `useEscape(onClose)`, `Section`, `SmartSelect`, header with title and the primary button on the right, `<form>`). Section "Bills to pay":
  - Filters row `grid-cols-1 sm:grid-cols-2 lg:grid-cols-4`: Supplier Name* · PO No · Receipt No (GRN) · Supplier Bill No (placeholders `All suppliers` / `All orders` / `All receipts` / `All bill numbers`), **Clear filters** (`btn-secondary h-7 px-2.5 text-xs`, X icon) on the right of the section's hint line — exactly the behaviour of the Book a Supplier Bill filters after commit `121e1278` (each box narrows the others' options; choosing "All …" never folds the list; a stale filter value not in the new list is cleared).
  - A bill's receipts = distinct `lines[].grnLine.grn`; it matches the Receipt filter when any of them is the chosen one; PO filter on `po.id`; Supplier Bill No filter on `supplierInvoiceNo`.
  - Table columns: ALL checkbox · Bill No · Supplier Bill No · PO No · Receipt (comma list) · Bill date · Due date (overdue days in `warn-text`) · Bill amount · Paid so far · Outstanding · Pay now (`StepInput`, 2 decimals, right-aligned, only enabled when ticked) · After ("Fully paid" / "Partly paid · ₹x left" / "More than is owed"). Whole row clickable to tick, checkbox stops propagation (as in the bill form). Phone: rows as stacked cards.
  - Count line above the table and the Total line at the bottom of the form (sticky footer row): `"<n> bills · ₹<total>"`.
  - Supplier change while anything is ticked → error "Untick the bills before changing the supplier." and no change.

- [ ] **Step 4: Run the check** — Expected: all PASS. `cd apps/web && npx tsc --noEmit -p .` clean. Open today's Pay form once and confirm it still opens and shows the same fields (the move to `paymentFields.ts` changed nothing).

- [ ] **Step 5: Commit** — `git add apps/web/src/components/purchase/paymentFields.ts apps/web/src/components/purchase/RecordPaymentDialog.tsx apps/web/src/components/purchase/BookPaymentDialog.tsx "apps/web/src/app/(dashboard)/purchase/payments/page.tsx" e2e/browser/book-payment.mjs` · message `Supplier Payments: Book Payment form — pick the supplier, filter, tick bills, Pay now per bill, total`.

### Task 3: Web — payment details, Preview & Confirm, save

**Files:**
- Modify: `apps/web/src/components/purchase/BookPaymentDialog.tsx`
- Modify: `apps/web/src/app/(dashboard)/purchase/payments/page.tsx` (`onSaved`: close, show the message, `load()`)
- Modify: `e2e/browser/book-payment.mjs` (add the checks below)

**Interfaces:**
- Consumes: Task 1's `POST /purchase/payments/bulk`; Task 2's `tickedBills`, `ticked`, `total`, `rowProblem`; `PAYMENT_MODES`, `accountLabel`, `todayValue` from `paymentFields.ts`; `masterResource('warehouses'|'bank-accounts').list({ limit: 100, active: true })` as in `RecordPaymentDialog`.

- [ ] **Step 1: Add the failing checks** to `e2e/browser/book-payment.mjs`:
  - Section "Payment details": Location (Head office default) · Paid On (today) · Mode (NEFT default) · Paid Through* · Cheque no + Cheque date only for Cheque/PDC · Reference only for NEFT/RTGS/UPI · Notes.
  - **Preview & Confirm Payment** with nothing ticked → inline "Tick at least one bill", scrolled to; with NEFT and no reference → the Reference box shows "Put the transaction reference in"; a row over its outstanding → that row's message and no preview; Paid On before a ticked bill's date → "<PB-…> is dated after this payment. Check the date."
  - Valid → a confirm window lists each bill (Bill No, Supplier Bill No, Outstanding, Paying, Balance after, Fully/Partly paid), the details (Paid On, Mode, Paid Through, Reference/Cheque), and the total; **Back** returns with everything kept; Ctrl+S on the form opens the same window.
  - **Confirm** (demo only, two bills at ₹1 each, reference `ZZTEST-BOOK-<stamp>`, the second one hidden by a Supplier Bill No / PO filter before pressing Preview — it must still be in the preview and still be paid) → dialog closes; the green message names both SP numbers; both bills' outstanding on the page drops by ₹1; then the script reverses those two payments through the API (`POST /purchase/payments/:id/reverse`, reason `ZZTEST book payment check`).
  - A server refusal (route the bulk POST in Playwright to return 400 `OVERPAYMENT` "…only ₹x is left on PB-…") → the confirm window closes, the form stays open with that message at the top, ticks and amounts kept.

- [ ] **Step 2: Run** — Expected: the new checks FAIL.

- [ ] **Step 3: Implement** the details section (same fields, labels, defaults and show/hide rules as `RecordPaymentDialog`, minus TDS and Files), the problem check before preview (`missing: Array<{ what: string; focus: string }>` shown at the top and the first one scrolled to — the bill form's `missing` pattern), the confirm window (a small portal dialog in the same file, `Back` / `Confirm`, Confirm shows a spinner and is disabled only while sending), and the save: `api.post('/purchase/payments/bulk', { warehouseId: warehouseId || null, bankAccountId: isCash ? null : bankAccountId, paymentDate, mode, referenceNo, chequeNo, chequeDate: isCheque ? chequeDate : null, notes, bills: tickedBills.map((b) => ({ billId: b.id, amount: Number(ticked.get(b.id)) })) })` → `onSaved(res.message)`; on `ApiError` show `err.message` at the top and keep everything.

- [ ] **Step 4: Run** `e2e/browser/book-payment.mjs` and `e2e/api/bulk-payment-test.mjs` — Expected: all PASS, `0 failed`; web and API `tsc` clean.

- [ ] **Step 5: Commit** — `git add apps/web/src/components/purchase/BookPaymentDialog.tsx "apps/web/src/app/(dashboard)/purchase/payments/page.tsx" e2e/browser/book-payment.mjs` · message `Book Payment: payment details once, Preview & Confirm, one payment per bill saved together`.
