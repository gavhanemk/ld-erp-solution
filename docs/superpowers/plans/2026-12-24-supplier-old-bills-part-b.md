# Old Bills in Supplier Payments (Part B) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show the supplier bills still unpaid from the old books (Accounts → Opening) in Purchase → Supplier Payments, pay them there (one at a time or in Book Payment), and let an advance be set off against them — without changing any existing payment, bill or voucher. Also give every field in the new Supplier Payments windows simple, professional wording.

**Architecture:** An old bill is an Accounts bill reference with no voucher line (`acc_bill_refs.lineId IS NULL`, kind `NEW_REF`) on a supplier's ledger. Its balance is read from the books exactly as Accounts reads it. A payment of an old bill is a `SupplierPayment` with no purchase bill and a new `openingBillNo`; it posts as `AGAINST_REF` on that bill number. An **advance** is now precisely a payment with no purchase bill **and** no old bill number — every Part A advance rule switches to that test. Built on branch `feat/supplier-advances` (Part A, local), as the next commits.

**Tech Stack:** Prisma 5 + PostgreSQL (schema `ld_erp`), Express + zod (`apps/api`), Next.js + React (`apps/web`), check scripts run with `npx tsx` from `apps/api`.

**Spec:** `docs/superpowers/specs/2026-12-23-supplier-advances-old-bills-design.md` (Part B sections; Part A is built).

## Global Constraints

- Purchase is live with real entries: **existing logic and functionality must not change.** New behaviour only through new routes, new fields on requests, and new buttons; existing requests and screens behave exactly as today.
- Every added term in an existing calculation must be zero for existing entries (live has no old-bill payments and no old bills imported yet).
- The migration only adds (one nullable column). Never `prisma migrate dev`, `migrate reset`, `db push` or `prisma format`; only `migrate deploy` against a local `lderp_restore_*_test` database.
- Never touch live. Never VHAGAR data in tests. Secrets only in env or scratchpad files.
- **Wording (owner, 24 Dec): every field, title, button, note and message in the new windows is simple and professional.** Rules: Title Case for window and section titles and field labels, matching the live windows (Record a Payment, Book Payment); labels of one to three words; helper text one short sentence; no codes, no ledger terms (no "AGAINST_REF", "NEW_REF", "ADVANCE ref", "on account" in labels — "advance" is fine), no casual phrasing ("if it needs saying", "money left"); amounts as ₹ with two decimals in en-IN; dates as "08 Dec 2026".
- House rules: Save stays enabled and says what is missing (live list, cleared as fields are fixed); Enter moves to the next box; Ctrl+S saves; `StepInput` for number boxes; FormFrame window with date and note at the top; preview before save; mobile-friendly at 390 px; theme tokens only, no `dark:` classes.
- Commit locally only. No push, no PR until the owner says so in their own words.
- Node: `export PATH="/c/Users/Admin/AppData/Roaming/fnm/node-versions/v26.13.1/installation:$PATH"`. Test DB `lderp_restore_advances_test`; test stack API 5171 / web 3371 (scratchpad `start-advances-api.ps1`, `start-advances-web.ps1`).

## Review Focus

1. **An old-bill payment mistaken for an advance** anywhere (advance lists, "₹X left", Set off button, set-off refusal, reverse/delete guards, print, TDS register, voucher). Test in Task 6 (`an old-bill payment is never treated as an advance`).
2. **An old bill paid partly in Accounts and partly in Purchase**: the amount owed reflects both, and over-payment is refused. Test in Task 6 (`part paid in Accounts, rest in Purchase`).
3. **Two clerks paying the same old bill at once**: the second sees the first. Test in Task 6 (`two payments of one old bill cannot over-pay`).
4. **An old bill number that matches a purchase bill's number with different case or spaces** ("inv-15" vs "INV-15 "): still treated as the same number. Test in Task 6 (`same number, different case or spaces`).
5. **Old bills brought in again in Accounts → Opening after one was paid from Purchase**: the import refuses, as it does for Accounts payments. Test in Task 6 (`re-import refused after a Purchase payment`).

---

### Task 1: Database, the advance test, and old-bill reads

**Files:**
- Modify: `packages/database/prisma/schema.prisma` (`SupplierPayment.openingBillNo String?` with a `///` comment; `@@index([supplierId, openingBillNo])`)
- Create: `packages/database/prisma/migrations/20261224160000_supplier_payment_old_bill/migration.sql` (header "adds only"; check no other local branch uses this timestamp first)
- Create: `apps/api/src/services/oldBills.service.ts`
- Modify: `apps/api/src/services/supplierAdvance.service.ts` (the advance test only)
- Test: `tools/check-old-bill-reads.ts` (rollback transaction on `lderp_restore_*_test`)

**Interfaces:**
- Produces:
  - `export const advanceWhere = { invoiceId: null, openingBillNo: null } satisfies Prisma.SupplierPaymentWhereInput` and `isAdvance(p: { invoiceId: string | null; openingBillNo: string | null }): boolean` in `supplierAdvance.service.ts`. Every Part A place that treats "no bill" as "advance" switches to these (service: `advanceLeft` NOT_AN_ADVANCE, `openAdvances`, `writeSetOffs`; routes in Task 3).
  - `type OldBill = { supplierId: string; supplierName: string; ledgerId: string; billNo: string; billDate: string; dueDate: string | null; billAmount: number; owed: number; sameAsBill: { id: string; billNumber: string } | null }` (dates are India days 'YYYY-MM-DD').
  - `openOldBills(tx, supplierId?: string): Promise<OldBill[]>` — for each supplier ledger, the bill numbers whose raising ref is an old one (`lineId: null`, `kind: 'NEW_REF'`), with `owed = −(Σ amount of every ref on that ledger and bill number, old refs plus refs on POSTED vouchers)`, only `owed ≥ 0.005`, oldest first. Batched: a fixed number of queries whatever the count. `sameAsBill`: a non-cancelled purchase bill of the same supplier whose `supplierInvoiceNo?.trim() || billNumber` equals the old bill number ignoring case and surrounding spaces.
  - `oldBillOwed(tx, supplierId: string, billNo: string): Promise<OldBill>` — the one bill; 404 `OLD_BILL_NOT_FOUND` "There is no old bill {billNo} for {supplier}." when none.

- [ ] **Step 1: Write the failing check** `tools/check-old-bill-reads.ts`: inside a transaction that always throws, give a non-VHAGAR test supplier a ledger opening of two old bills (`billRef` rows with `lineId: null`, `NEW_REF`, amounts −5000 and −1200, the way `opening.service.ts runBills` writes them) and assert: `openOldBills` lists both with owed 5000 / 1200 and `billDate` strings; a posted voucher with an AGAINST_REF +2000 on the first leaves owed 3000; a fully settled one drops out; a purchase bill of that supplier with supplier number " inv-15 " marks an old bill "INV-15" `sameAsBill`; `oldBillOwed` on an unknown number gives `OLD_BILL_NOT_FOUND`; `isAdvance` true only when both fields are null.
- [ ] **Step 2: Run** `cd apps/api && npx tsx ../../tools/check-old-bill-reads.ts` (DATABASE_URL/DIRECT_URL = the test DB). Expected: FAIL (module missing).
- [ ] **Step 3:** Schema, migration, `oldBills.service.ts`, the advance test in `supplierAdvance.service.ts`.
- [ ] **Step 4:** `prisma generate` (test API stopped), `migrate deploy` to the test DB, `migrate status` up to date; run the check. Expected: all PASS.
- [ ] **Step 5:** Re-run `tools/check-advances-no-change.ts` (2 passed) and the snapshot compare against `<scratchpad>/t9-before.json` (Part A's fresh-copy BEFORE file; 0 differences). Later tasks compare against the same file.
- [ ] **Step 6:** `npx tsc --noEmit` in `apps/api`. Commit.

### Task 2: Books — post old-bill payments and set-offs against old bills

**Files:**
- Modify: `apps/api/src/services/accounts/posting.service.ts` (`planSupplierPayment`)
- Modify: `apps/api/src/reports/definitions/tds-register.ts` (old-bill payment rows)
- Test: extend `tools/check-old-bill-reads.ts` with posting cases

**Interfaces:**
- Consumes: `isAdvance`, `oldBillOwed` (Task 1).
- Rules:
  - Payment with a purchase bill: unchanged.
  - Payment with `openingBillNo`: one AGAINST_REF on `openingBillNo`, `billDate` = the old bill's date (its `lineId: null` NEW_REF on the supplier's ledger), amount `amount + tds`; TDS section `tdsSectionRef ?? supplier.tdsSection ?? null`; narration "Paid to {supplier} against old bill {billNo}".
  - Advance: as Part A, but set-offs with `openingBillNo` now become AGAINST_REF on that number with the old bill's date (today they are dropped — Part A deferred minor). Narration lists purchase bills and old bills by number.
  - TDS register: an old-bill payment with TDS takes base `amount + tdsAmount` and its own section, like an advance row; its document column reads "Old bill {billNo}".

- [ ] **Step 1: Failing checks** (in the same check file): an old-bill payment posts one AGAINST_REF of `amount + tds` on the bill number with the old bill's date and the right narration, and `openOldBills` then shows it owed less; an advance with one set-off against a purchase bill and one against an old bill posts both AGAINST_REF lines and the ADVANCE remainder; reversing the old-bill payment (status REVERSED, re-post) restores the owed figure.
- [ ] **Step 2: Run.** Expected: FAIL on the new cases.
- [ ] **Step 3:** Make the changes.
- [ ] **Step 4: Run** the check (all PASS), `check-advances-no-change.ts` (2 passed), `check-accounts-posting.ts` (same count as before), snapshot compare (0 differences).
- [ ] **Step 5:** `npx tsc --noEmit`. Commit.

### Task 3: Routes

**Files:**
- Modify: `apps/api/src/schemas/payment.schemas.ts` (add `oldBillPaymentSchema`; extend `bulkPaymentSchema` and `setOffSchema` with optional `oldBills`)
- Modify: `apps/api/src/routes/purchase.routes.ts`
- Modify: `apps/api/src/services/supplierAdvance.service.ts` (`writeSetOffs` accepts old bills)
- Modify: `apps/api/src/reports/definitions/supplier-outstanding.ts` (its "old bills are in Accounts → Outstanding" note → "Old bills from the old books are listed under Purchase → Supplier Payments.")

**Interfaces:**
- `oldBillPaymentSchema` = `paymentBase.omit({ billId: true }).extend({ supplierId: id('the supplier'), billNo: z.string().trim().min(1, 'Pick the old bill').max(60), tdsSectionId: z.string().optional().nullable() }).superRefine(checkPaymentDetails)`.
- `bulkPaymentSchema`: `bills` may be empty when `oldBills` has rows; new optional `supplierId` (required when `bills` is empty) and `oldBills: [{ billNo, amount: money }]` (0–100, no number twice). A request without `oldBills` validates and behaves exactly as today. "Tick at least one bill" when both lists are empty.
- `setOffSchema`: optional `oldBills: [{ billNo, amount: money }]`; at least one row across `bills` and `oldBills`.
- Routes (permissions as their neighbours):
  - `POST /purchase/payments/old-bill` (create) → 201 `{ data, message: "SP-…: ₹X paid against old bill {billNo} of {supplier}." }`. In one transaction: `lockRowNoKey(tx, 'supplier', supplierId)` first; books start must be set (`BOOKS_NOT_STARTED` "Set the books start date in Accounts first.") and the date on or after it (`BEFORE_BOOKS_START`); `oldBillOwed`; `SAME_NUMBER_AS_BILL` "{billNo} is also the number of purchase bill {PB-…}. Pay this old bill from Accounts → Payment."; date not before the old bill (`PAYMENT_BEFORE_BILL`); amount + TDS ≤ owed (`OVERPAYMENT`, the same wording style as `recordPayment`); location/account checks as `recordPayment`; TDS needs a section (`TDS_SECTION_NEEDED`); no carried-forward pending TDS. Saves `invoiceId: null`, `openingBillNo`; `postWithin`.
  - `POST /purchase/payments/bulk`: after the existing bill payments, each `oldBills` row is paid by the same function as the route above, in the same transaction, same supplier (`MIXED_SUPPLIERS` otherwise), with the shared details. Existing requests: unchanged.
  - `GET /purchase/payments/outstanding` gains `oldBills: OldBill[]` (filtered by `supplierId`); `data`, `summary` and `advances` unchanged.
  - `GET /purchase/payments`: rows with `openingBillNo` carry it; `advanceLeft` only on advances (`isAdvance`).
  - Set-offs: `writeSetOffs` takes `oldBills`; per row: lock the supplier after the bills (order: advance → bills → supplier), `oldBillOwed`, refuse `SAME_NUMBER_AS_BILL`, `SET_OFF_BEFORE_BILL`, `OVER_BILL`; upsert on `(paymentId, openingBillNo)`; total checked against `MORE_THAN_LEFT` with the purchase bills.
  - Reverse/delete: old-bill payments take the ordinary path; message "SP-… reversed. Old bill {billNo} is owed again."; the advance-only guards (`HAS_SET_OFFS`, `SETTLED_IN_ACCOUNTS`) use `isAdvance`.
  - Payment print: an old-bill payment shows "Old bill {billNo}" with its date and the balance before (owed + this payment, for a posted payment).

- [ ] **Step 1:** Implement.
- [ ] **Step 2:** `npx tsc --noEmit`; re-run `check-advances-no-change.ts`, the snapshot compare (0 differences) and `check-supplier-advances.ts` with the API up (108 passed — existing advance behaviour intact).
- [ ] **Step 3:** Commit.

### Task 4: Screens for old bills

**Files:**
- Create: `apps/web/src/components/purchase/PayOldBillDialog.tsx`
- Modify: `apps/web/src/app/(dashboard)/purchase/payments/page.tsx`
- Modify: `apps/web/src/components/purchase/BookPaymentDialog.tsx`
- Modify: `apps/web/src/components/purchase/SetOffAdvanceDialog.tsx`, `apps/web/src/components/print/docs/SupplierPaymentDocument.tsx`

**Interfaces:**
- Consumes: Task 3 routes and fields.
- Produces: `export function PayOldBillDialog({ bill, onSaved, onClose }: { bill: OldBill; onSaved: (message: string) => void; onClose: () => void })` — same sections and order as Pay Advance (date and note at the top; amount defaults to what is owed; How the Money Left; TDS with section; Notes & Papers); title "Pay Old Bill", subtitle "{supplier} · Old bill {billNo} · {date}".
- Screens:
  - **Outstanding tab:** old bills appear in the same table with an "Old Bill" tag, PO/GRN columns "—", owed, ageing from the due date (or bill date), and **Pay** (opens PayOldBillDialog). An old bill with the same number as a purchase bill shows "Same number as {PB-…} — pay from Accounts" and no Pay button. The existing four tiles keep their meaning (purchase bills); one more tile **Old Bills** shows the count and amount, only when there are old bills.
  - **Book Payment:** suppliers with only old bills can be picked; old bills are listed with the supplier's bills, tagged "Old Bill", tickable; the request sends `oldBills`. With no old bills the window is unchanged.
  - **Set Off Advance:** old bills of the supplier are listed after the purchase bills, tagged "Old Bill" (same-number ones shown but not selectable, with the reason).
  - **Payments made:** an old-bill payment reads "Old bill {billNo}" under Against Bill; never "Advance".
  - **Print:** an old-bill payment prints "Against old bill {billNo} dated {date}".
- With no old bills imported (live today), every screen looks exactly as now.

- [ ] **Step 1:** Implement.
- [ ] **Step 2:** `cd apps/web && npx tsc --noEmit`.
- [ ] **Step 3:** On the test stack, with two old bills set up for a test supplier (create them the way Task 6 does), screenshot at 1600 and 390 px: Outstanding with old bills and the tile, Pay Old Bill (empty, missing list, filled, preview), Book Payment with a purchase bill and an old bill ticked, Set Off Advance with an old bill, Payments made rows, the print; and the Outstanding/Book Payment views for a supplier with no old bills (unchanged). Clean up only your own rows; snapshot compare 0 differences.
- [ ] **Step 4:** Commit.

### Task 5: Wording pass over every new Supplier Payments window

**Files:**
- Modify: `apps/web/src/components/purchase/PayAdvanceDialog.tsx`, `SetOffAdvanceDialog.tsx`, `AdvanceSetOffs.tsx`, `PayOldBillDialog.tsx`, the advance/old-bill parts of `apps/web/src/app/(dashboard)/purchase/payments/page.tsx` and `RecordPaymentDialog.tsx` (only its added "Set off instead" line), and the new messages in `apps/api/src/routes/purchase.routes.ts` / `supplierAdvance.service.ts` / `oldBills.service.ts`.

**Interfaces:**
- Consumes: the Wording rule in Global Constraints. Do not change any wording that exists on main (live screens and messages).
- Required changes (at least): window titles "Pay Advance", "Set Off Advance", "Pay Old Bill"; section "Papers" → "Notes & Papers" (as the live Pay window); "Set-off Details" → "Set-Off Details"; field "Set off on" / "Set Off On" → "Set-Off Date"; "Left after" → "Balance After"; "Total set off" → "Total Set Off"; "No advance with money left" → "No advance balance with this supplier"; placeholders "Why these bills, if it needs saying" → "Optional note", "What this advance is for" → "Purpose of the advance"; subtitle "Money paid to a supplier before the bill" → "Payment made before the supplier's bill"; "money already paid, set against their bills" → "Use an advance to clear this supplier's bills"; "Advance · ₹X left" → "Advance · Balance ₹X"; "Advance with supplier ₹X" → "Advance balance ₹X"; "₹X advance with this supplier — Set off instead" → "Advance balance ₹X — Set Off Instead"; "₹0.00 still left" → no balance line when fully used; error messages: name the document and the figures, one or two short sentences, no "money left".

- [ ] **Step 1:** List every visible string in those files (titles, labels, placeholders, helper text, buttons, table heads, banners, messages) in a before → after table in the report; apply the rule and the required changes.
- [ ] **Step 2:** `npx tsc --noEmit` in both apps; re-run `check-supplier-advances.ts` (update any message assertions it makes to the new wording — and only those).
- [ ] **Step 3:** Screenshot each window once at 1600 px; check the words on screen against the table.
- [ ] **Step 4:** Commit.

### Task 6: Checks for old bills

**Files:**
- Create: `tools/check-old-bills.ts` (API on 5171; JWT from `JWT_SECRET` or `JWT_SECRET_FILE`; DB guard `lderp_restore_*_test`; removes only its own rows in `finally`; prints a left-over count of 0; restores anything it changed, including the books start date)

**Interfaces:**
- Consumes: Task 3 routes. Old bills are set up for a non-VHAGAR test supplier the way `opening.service.ts runBills` stores them (`billRef` rows with `lineId: null`, plus the ledger's `openingBalance`), and removed afterwards.

- [ ] **Step 1: Write the checks:**
  - Outstanding lists the old bills with owed figures and dates; the Old Bills tile figures match;
  - pay one old bill in part, then the rest; owed goes 5000 → 2000 → gone; voucher has AGAINST_REF on the bill number;
  - refusals: `OVERPAYMENT` (incl. one paisa over), `OLD_BILL_NOT_FOUND`, `PAYMENT_BEFORE_BILL`, `BEFORE_BOOKS_START`, `BOOKS_NOT_STARTED` (books start cleared, then restored), `SAME_NUMBER_AS_BILL`, `same number, different case or spaces`, `TDS_SECTION_NEEDED`;
  - `part paid in Accounts, rest in Purchase` (a posted Accounts Payment voucher with `sourceType` NULL and an AGAINST_REF on the old bill; Purchase then allows only the rest);
  - `two payments of one old bill cannot over-pay` (Promise.all, exactly one succeeds);
  - Book Payment with one purchase bill and one old bill in one request: two payments, both settled; with only old bills (`bills: []`, `supplierId`); a request without `oldBills` behaves as before;
  - an advance set off against an old bill and a purchase bill together: both settled, voucher refs correct, `MORE_THAN_LEFT` across both;
  - reverse an old-bill payment: owed again; delete (admin): owed again;
  - `an old-bill payment is never treated as an advance`: not in `GET /payments/advances`, no `advanceLeft`, set-off on it → `NOT_AN_ADVANCE`, reverse not blocked by advance guards;
  - TDS register row for an old-bill payment with TDS (base = amount + TDS, its section);
  - payment print shows the old bill;
  - Accounts → Outstanding for the supplier equals Purchase's figure (purchase bills + old bills − advance balance) after each step;
  - `re-import refused after a Purchase payment` (Accounts → Opening bills import for that supplier is refused while a Purchase payment settles one of its old bills);
  - re-run assertions: `GET /payments/outstanding` `data` and `summary` for suppliers without old bills are unchanged in shape.
- [ ] **Step 2: Run** with the API up. Expected: all PASS, left over 0.
- [ ] **Step 3:** Run `check-supplier-advances.ts` (all pass), `check-advances-no-change.ts`, `check-accounts-posting.ts`, the snapshot compare (0 differences).
- [ ] **Step 4:** Commit.

### Task 7: Final proof

- [ ] **Step 1:** Fresh `lderp_restore_advances_test` from the owner's local live copy (scratch copy of the prisma folder plus whatever migrations `lderp_restore_live` carries; never foreign migrations in the worktree); BEFORE snapshot at main's level; deploy this branch's two migrations; start this branch's API; AFTER snapshot with no actions; compare → 0 differences.
- [ ] **Step 2:** Run every check (Part A and Part B). Expected: all pass.
- [ ] **Step 3:** Rebase on origin/main; `prisma generate`; tsc in both apps; re-run the quick checks; `git merge-tree` against every open branch; report overlaps.
- [ ] **Step 4:** Stop every server started. Do not push.
