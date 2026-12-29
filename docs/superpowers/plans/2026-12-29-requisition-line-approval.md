# Requisition approval, material by material — Implementation Plan (part 1)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Approve a requisition's materials one by one: approve some, approve less of one, and let the unticked ones wait in a new requisition.

**Architecture:** The approve route's work moves into `approveRequisition(tx, …)` in `services/requisition.service.ts`, which approves the ticked lines (quantities cut where typed lower) and moves the unticked lines to a new pending requisition, in one transaction with the requisition locked. The Approve window ticks lines instead of whole requisitions and sends `{ lines: [{ lineId, qty }] }`; the list row's Approve opens that window for one requisition.

**Tech Stack:** Express + Prisma 5.22 (apps/api), Next 15 (apps/web), tsx checks in `tools/`, Playwright browser check.

**Spec:** `docs/superpowers/specs/2026-12-29-requisition-line-approval-design.md`

## Global Constraints

- Test copy only: `lderp_restore_production` on localhost:5433, web 3360, API 5160. Never live. No migration (no schema change).
- An approve with no `lines` in the body behaves exactly as today (the approvals inbox, AI tools and older screens send none).
- Self-approval rule, whole-unit rule and the "still pending" conditional update stay as they are.
- The split requisition: same `moId`, `soId`, `departmentId`, `requiredDate`, `raisedById`; status PENDING; notes `Split from <mrNumber> when it was approved.` followed by the original notes on a new line when there were any.
- Approved quantity: > 0, ≤ asked, fits the item's unit (whole where its unit counts whole).
- Plain English in every message; no `dark:` variants; StepInput on number boxes; every window in FormFrame.

## Review Focus

1. Two approvers on the same requisition at once — the second gets "just approved by somebody else", and no second split is made (lock first, then the conditional update).
2. Approving less on an MO's requisition — the MO's "still to ask for" grows by the cut amount, so nothing is lost.
3. The bulk window with one requisition fully unticked — nothing is sent for it; it stays pending and unsplit.
4. A requisition with one material, unticked — nothing to approve: the button leaves it out, not a split of everything.
5. The phone cards — each material tickable and its quantity typable.

---

### Task 1: `approveRequisition` service and route

**Files:**
- Modify: `apps/api/src/services/requisition.service.ts` (add `approveRequisition`; `decidePending` gains an optional `db` parameter, default `prisma`)
- Modify: `apps/api/src/routes/inventory.routes.ts` (the approve route calls it; `approveRequisitionSchema` in `apps/api/src/schemas/inventory.schemas.ts`)
- Test: `tools/check-requisition-approve.ts`

**Interfaces:**
- Produces: `approveRequisitionSchema = z.object({ lines: z.array(z.object({ lineId: z.string().min(1), qty: z.number().positive() })).optional() })`
- Produces: `approveRequisition(tx: Prisma.TransactionClient, mrId: string, body: z.infer<typeof approveRequisitionSchema>, user: { id: string; role?: string; superAdmin?: boolean }) => Promise<{ mrId: string; mrNumber: string; split: { id: string; mrNumber: string } | null; message: string; selfApproved: boolean }>`
- Error codes: `NOT_FOUND`, `NOT_PENDING`, `SELF_APPROVAL` (as today), `NOTHING_TICKED` (lines sent but empty), `NOT_ON_REQUISITION`, `QTY_ABOVE_ASKED`, `LINE_IN_USE` (a line to move has a reservation, enquiry line, PO line, issue, return or card trim), `QTY_NOT_IN_UNIT`, `ALREADY_DECIDED`.
- Message: `MR-A approved: Poly Bag (40 of 60 pcs). Supporter waits for approval in MR-B.`; full approval stays `MR-A approved.`

- [ ] **Step 1: Write the failing check** `tools/check-requisition-approve.ts`, in the style of `tools/check-requisition-issue.ts` (refuses a non-local DB; everything in one transaction rolled back by throwing `Rollback`; each case inside a SAVEPOINT). Fixture made inside the transaction with `createRequisition(tx, …, storeUserId)`: one requisition, two lines of `pcs` items (60 and 20), raised by test.store; approved as test.admin. Cases and assertions:
  - no `lines` → status APPROVED, 2 lines, `split === null`, message `"<mr> approved."`
  - `lines: [{lineA, 60}]` → original APPROVED with only lineA; split PENDING holding lineB (same line id), same department/MO/SO/raisedBy/requiredDate, notes start `Split from <mr>`, different number; message contains `waits for approval in <split>`
  - `lines: [{lineA, 40}, {lineB, 20}]` → lineA requestedQty 40, no split, message contains `(40 of 60 pcs)`
  - `lines: [{lineA, 61}]` → `QTY_ABOVE_ASKED`; `lines: [{lineA, 2.5}]` → `QTY_NOT_IN_UNIT`; `lines: []` → `NOTHING_TICKED`; `lines: [{'nope', 1}]` → `NOT_ON_REQUISITION`
  - approve twice → second `NOT_PENDING`
  - raised and approved by test.store (not admin) → `SELF_APPROVAL`

- [ ] **Step 2: Run it, expect it to fail** — `bash run-prod-check.sh tools check-requisition-approve.ts` → fails to import `approveRequisition`.

- [ ] **Step 3: Implement `approveRequisition`.** Order: `lockRequisition` (move the `FOR UPDATE` helper into the service and export it), read with lines and their reservations/enquiryLines/poLines/floorReturnLines/transferTrims counts, status and self-approval checks, validate sent lines, `assertQtyFitsUnits(tx, …, what: 'Approved')`, update cut quantities, create the split (`nextDocumentNumber(tx, 'MR')`) and `updateMany` the unticked lines' `mrId`, `decidePending(…, tx)`, `assertRequisitionFitsUnits(tx, mrId)`. The route wraps it in `prisma.$transaction` and writes the audit log for the requisition and, when made, the split (action `CREATE`, note "split at approval").

- [ ] **Step 4: Run it, expect all PASS**; then `npx tsc --noEmit -p apps/api`.

- [ ] **Step 5: Commit** the service, route, schema and check.

### Task 2: The Approve window, material by material

**Files:**
- Modify: `apps/web/src/components/inventory/BulkRequisitionDialog.tsx`
- Modify: `apps/web/src/app/(dashboard)/inventory/requisitions/page.tsx` (row Approve opens the window for that requisition)
- Test: scratchpad `jw/check-approve-lines.mjs` (Playwright, writes intercepted and answered, nothing saved)

**Interfaces:**
- Consumes: the approve route's body `{ lines: [{ lineId, qty }] }` and its `message`.
- State in the dialog: `lineTicked: Record<lineId, boolean>` (approvable lines start ticked), `approveQty: Record<lineId, string>` (starts at the asked quantity).

- [ ] **Step 1: Write the browser check**: opens Approve 3 on the test copy; unticks MR-2627-0007's Supporter, types 40 for MR-2627-0006's first button line; presses Approve; asserts the intercepted PATCH bodies: 0007 `lines` has only Poly Bag at 60, 0006 has its 4 lines with the first at 40, 0005 has its one line; asserts the requisition row tick is indeterminate after unticking one; asserts the note "1 material waits in a new requisition" shows; asserts a requisition with every material unticked is not sent. Also: the list row's Approve opens the window with one requisition.
- [ ] **Step 2: Run it, expect FAIL** (no line ticks yet).
- [ ] **Step 3: Implement.** Material rows get a checkbox and a StepInput (max the asked quantity, disabled when unticked, "of 60" beside it when cut); the requisition tick sets all its lines and shows indeterminate; the button reads `Approve N materials`; the footer note adds, when any is unticked, `N unticked materials wait for approval in a new requisition.`; requisitions with no ticked line are not sent; the body is sent only when something differs from "all at full", else `{}`. Phone cards the same. Row Approve: `setApproveOne(mr)` → `<BulkRequisitionDialog action="approve" mrs={[approveOne]} …/>`.
- [ ] **Step 4: Run it, expect ALL PASSED**; `npx tsc --noEmit -p apps/web`; screenshots desktop and phone.
- [ ] **Step 5: Commit.**
