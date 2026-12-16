# Preview Before Save — Phase 2 (Job Work In and Out) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every Job Work In / Out form that saves a numbered document with a printout shows it exactly as it will print, and only Confirm & Save writes it — the window phase 1 put on the Sales forms.

**Architecture:** All four use the server dry run built in phase 1 (`apps/api/src/lib/dryRun.ts`): a `POST …/preview` route next to each save route runs the save's own transaction function, reads the print data with the print endpoint's own function (now taking `db`), and rolls back; the form opens `PreviewConfirmDialog` with the sheet and Confirm sends exactly the request the preview was drawn from. Each print page's layout moves into `components/print/docs/<X>Document.tsx`.

**Tech Stack:** Express + Prisma API (`apps/api`), Next 15 / React 19 web (`apps/web`), Playwright checks from the session scratchpad against the test stack (API :5108, web :3310, database `lderp_register`).

**Spec:** `docs/superpowers/specs/2026-12-15-preview-before-save-design.md` (incl. "Where the sheet's data comes from", added 16 Dec).

## Global Constraints

- The window and its rules are phase 1's, unchanged (title "Preview · <document>", "Not saved yet", Back to Edit / Confirm & Save, Ctrl+S confirms once, Esc goes back).
- A new document shows "Assigned on save" for its number **and for every number the save would take** (lot numbers, a new order's number, receipt numbers); an edited document shows its own.
- The preview draws the same component as the print page; print pages print exactly as before (text and markup snapshots identical).
- Each preview route sits beside its save route and asks for the same right (`requirePermission(MODULE, …)` resolves the screen from the path).
- The dry run calls the save's inner transaction function, never the route: no audit log, no `autoStickers`, no `createOnce`/`onceFor` request id.
- Confirm & Save sends the previewed request; Save stays pressable; checks that fail say so on the form and open no preview.
- No database change. No `dark:` classes. Plain English. LOCAL until the owner says push.

## Review Focus

1. A preview leaves nothing behind (documents, stock ledger rows, lots, number series) — `tools/check-preview-dry-run.ts`, extended per task.
2. Numbers the save would take show "Assigned on save" (CGRN + its lots; JW + a Quick order's JWO; JWB + each JWR).
3. Refusals the save would give (FIFO reason, stock, missing lots on hand-over) appear on the form before any preview.
4. Edits (draft receipt, draft order) preview their own number and the edited content.
5. Known, accepted: a Send out preview that cuts a partly sent roll uses up one sticker code (Postgres sequence) — a gap in PK codes only.

---

### Task 1: Letterhead for the four Job Work codes

**Files:** `apps/api/src/routes/printHeader.routes.ts`, `tools/check-print-header.ts`
- [ ] Add `CGRN`, `JW`, `JWO`, `JWB` to `PREVIEW_DOC_MODULE` as `'inventory'`; extend the check's code list with them. RED (404) → GREEN (200, own `template.docType`).
- [ ] Commit "Print header: Job Work codes for the preview".

### Task 2: Job Work In — customer material receipt (CGRN)

**Files:** `apps/api/src/routes/inventory.routes.ts`; `apps/web/src/app/(print)/print/customer-grn/[id]/page.tsx` → `components/print/docs/CustomerGrnDocument.tsx`; `components/inventory/CustomerMaterialDialog.tsx`; `tools/check-preview-dry-run.ts`.
- [ ] Snapshot the print page (3 newest receipts) — `print-snapshots.mjs before customer-grn`.
- [ ] Failing checks: dry-run cases (new + edit of a draft: sheet returned, number and new lot numbers null, nothing kept; hand-over with lots missing refused); browser check (`ui-preview-sales.check.mjs customer-grn`, desktop + phone): Save draft previews ("New Job Work In"/own number), Hand over asks QC now/later first then previews, Back keeps fields, Ctrl+S saves once, printout = preview apart from numbers.
- [ ] Server: `customerGrnPrintData(db, id)` (print route uses it); PATCH body moved into `editCustomerGrn(tx, id, data, user)` (route calls it, behaviour unchanged); `POST /customer-grn/preview` (`{ id?, action, ...body }`) → dryRun(create | edit) → print data with `grnNumber`, `lotNo` and lot numbers not existing before set to null.
- [ ] Web: layout → `CustomerGrnDocument`; form `attempt(action, qc?)` → preview with the body; Confirm → `save(action, qc, body)`.
- [ ] Snapshots identical; checks green; commit "Job Work In receipt: preview before save".

### Task 3: Job Work Out — Send out (JW challan)

**Files:** `inventory.routes.ts`; print `job-work/[id]` → `JobWorkChallanDocument.tsx`; `JobWorkDialogs.tsx` (`SendJobWorkDialog`); dry-run check.
- [ ] Snapshot; failing checks (dry run: sheet, numbers null incl. a Quick order's, nothing kept, FIFO refusal without a reason; browser: Send out / Save for approval previews, refusal said on the form, Ctrl+S once, printout = preview).
- [ ] Server: `jobWorkChallanPrintData(db, id)`; `POST /job-work/preview` → dryRun(`createJobWorkChallan(tx, data, userId, req.user)`) → print data, `challanNumber` null, the order number null when the request named no order.
- [ ] Web: layout move; `SendJobWorkDialog` checks → preview → Confirm sends the previewed body (with a fresh `requestId`).
- [ ] Snapshots identical; checks green; commit "Send out: preview before save".

### Task 4: Job work order — Save changes of a draft (JWO)

**Files:** `jobWorkOrders.routes.ts`, `services/jobWork/order.service.ts` (read only); print `job-work-order/[id]` → `JobWorkOrderDocument.tsx`; `JobWorkOrderDialog.tsx`; dry-run check.
- [ ] Snapshot; failing checks (dry run of an edit: own number, edited content, nothing kept; browser: Save changes previews with the order's number).
- [ ] Server: `jobWorkOrderPrintData(db, id, seesMoney)`; `POST /job-work/orders/preview` (`{ id, ...body }`, edit right) → dryRun(`editDraft`) → print data. (Create stays wired the same way if reached: `createOrder`, number null.)
- [ ] Web: layout move; form checks → preview → Confirm.
- [ ] Snapshots identical; checks green; commit "Job work order: preview before save".

### Task 5: Receive back (JWB receive note, JWR receipts)

**Files:** `jobWorkReceipts.routes.ts`, `inventory.routes.ts`; print `job-work-receive/[number]` → `JobWorkReceiveDocument.tsx`; `JobWorkDialogs.tsx` (`ReceiveJobWorkDialog`, `ReceiveChallanDialog`); dry-run check.
- [ ] Snapshot; failing checks (dry run of both: sheet, `receiveNumber` and every `returnNumber` null, nothing kept; browser: both forms preview, Confirm saves once, the "Inspect now?" step still follows).
- [ ] Server: print route keeps `receiveOf`; `POST /job-work/receipts/preview` → dryRun(`receiveBack`, 120 s) → `receiveOf(tx, number)` + letterhead; `POST /job-work/:id/returns/preview` → dryRun(`createJobWorkReturn`) → `receiveOf(tx, returnNumber)`.
- [ ] Web: layout move; both dialogs → preview → Confirm.
- [ ] Snapshots identical; checks green; commit "Receive back: preview before save".

### Task 6: Close the phase

- [ ] Type checks (api, web, shared); API build; web build (`SAMPLING_WEB_DIST=.next-sampling`, restore `next-env.d.ts`).
- [ ] All phase 2 checks desktop + phone; phase 1 suite (`phase1-all.sh`) still green.
- [ ] Fresh whole-branch review; fix pass; show the owner on localhost:3310 and wait for their word.
