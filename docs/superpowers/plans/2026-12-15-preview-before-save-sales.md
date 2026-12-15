# Preview Before Save — Phase 1 (shared groundwork + Sales) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every Sales form that saves a numbered document shows the document as it will print, and only Confirm & Save writes it — the purchase forms' preview, reused.

**Architecture:** The purchase preview window (`components/print/preview`) becomes module-neutral and reads its letterhead from a new shared `GET /api/print-header/:docType`, guarded by the view right of the document's own module. Each Sales print page's layout moves into `components/print/docs/<Name>Document.tsx` taking the print payload, so the print page and the preview draw the same component; each form's Save runs its existing checks, opens the preview, and Confirm runs its existing save.

**Tech Stack:** Next 15 / React 19 web app (`apps/web`), Express + Prisma API (`apps/api`), TypeScript, Playwright browser checks run from the session scratchpad against the test stack (API :5108, web :3310, database `lderp_register`).

**Spec:** `docs/superpowers/specs/2026-12-15-preview-before-save-design.md`

## Global Constraints

- The window and its rules are the purchase ones, unchanged: title "Preview · <document name>", "Not saved yet" badge, **Back to Edit** and **Confirm & Save**, Confirm off until the sheet is drawn, Ctrl+S presses Confirm, Escape is Back to Edit, one save only (`usePreviewConfirm` lock).
- The number shows `PREVIEW_NUMBER` ("Assigned on save") on a new document; an edited document shows its own number.
- The preview draws the **same component** as the print page — no second layout.
- Save stays enabled; a form that fails its checks shows what is missing inline and does not open the preview.
- Masters, settings and quick action windows (approve, cancel, close, apply credit) are out of scope.
- No database change. No `dark:` classes (theme tokens only). Plain English in every visible word.
- LOCAL only: nothing pushed until the owner says so.

## Review Focus

1. **Refused save** (server says no: credit hold, closed period, stock) — the preview closes, the form shows the error with every field as typed, and the next Save previews again. Pinned in Task 3's browser check (force a refusal).
2. **Edit of an existing document** — the preview shows the saved number, not "Assigned on save". Pinned in Task 4's browser check.
3. **Copy picker documents** (invoice, customer return) — the preview shows the first copy's caption; the print page's picker still changes the copy. Pinned in Tasks 5 and 9.
4. **Letterhead fails to load** — only Back to Edit is offered (existing window behaviour); the new shared door returns 404 for an unknown code and 403 without the module's view right. Pinned in Task 1.
5. **Sales Order credit hold** — the release reason is asked before the preview; Confirm saves with that reason. Pinned in Task 4.

---

## File structure

- Create `apps/api/src/routes/printHeader.routes.ts` — the shared letterhead door and the code → module map.
- Modify `apps/api/src/app.ts` — mount it at `/api/print-header`.
- Modify `apps/web/src/components/print/preview/printHeader.ts`, `PreviewConfirmDialog.tsx`, `index.ts` — module-neutral names, shared door.
- Create, per Sales document, `apps/web/src/components/print/docs/{Quotation,SalesOrder,SalesInvoice,DeliveryChallan,CreditNote,PaymentReceipt,CustomerReturn}Document.tsx`.
- Modify the matching print pages under `apps/web/src/app/(print)/print/{quotation,sales-order,sales-invoice,delivery-challan,credit-note,payment-receipt,customer-return}/[id]/page.tsx` to fetch and render the document only.
- Modify the forms `apps/web/src/components/sales/{QuotationDialog,SalesOrderDialog,SalesInvoiceDialog,DeliveryChallanDialog,CreditNoteDialog,RecordReceiptDialog}.tsx` and `apps/web/src/components/inventory/CustomerReturnDialog.tsx`.
- Create `tools/check-print-header.ts` (API check, committed).
- Browser checks in the session scratchpad (not committed): `print-snapshots.mjs`, `ui-preview-sales.check.mjs`.

---

### Task 1: The shared letterhead door

**Files:**
- Create: `apps/api/src/routes/printHeader.routes.ts`
- Modify: `apps/api/src/app.ts`
- Test: `tools/check-print-header.ts`

**Interfaces:**
- Produces: `GET /api/print-header/:docType` → `{ success: true, data: PrintHeader }` (the same object `getPrintHeader(docType)` in `apps/api/src/lib/printData.ts` returns); 404 `NOT_FOUND` for a code not in the map; 403 when the user lacks `view` on the code's module.
- Produces: `export const PREVIEW_DOC_MODULE: Record<string, 'purchase' | 'sales' | 'inventory'>` — purchase: `ENQ PO GRN PB PRC SPAY QC` plus every `DOC_RULES[*].series`; sales: `QT SO INV DC CN RCPT`; inventory: `CMR`. Later phases add their codes here.

- [ ] **Step 1: Write the failing check** `tools/check-print-header.ts` (logs in like `tools/check-report-columns.ts`):
  - `GET /print-header/INV` → 200, `data.template.docType === 'INV'`, `data.company.name` non-empty.
  - Same for `QT`, `SO`, `DC`, `CN`, `RCPT`, `CMR`, and purchase `PO` (unchanged behaviour).
  - `GET /print-header/NOPE` → 404.
  - A user without sales view: create through Prisma a ZZTEST role with only `purchase:view` and a ZZTEST user on the test copy (refuse unless `DATABASE_URL` contains `localhost:5433/lderp_register`), log in, `GET /print-header/INV` → 403, `GET /print-header/PO` → 200; delete both afterwards.
- [ ] **Step 2: Run it** — `bash "$S/run-check.sh" check-print-header.ts`. Expected: FAIL (route not found).
- [ ] **Step 3: Implement** the router (`authMiddleware` from the mount, then `userCan(req.user, PREVIEW_DOC_MODULE[code], 'view')` from `middleware/auth.ts`, then `getPrintHeader(code)`), and mount it in `app.ts` beside `/api/purchase`. Keep `/api/purchase/print-header/:docType` as it is.
- [ ] **Step 4: Restart the test API and run the check.** Expected: PASS, every line.
- [ ] **Step 5: Commit** — `git add apps/api/src/routes/printHeader.routes.ts apps/api/src/app.ts tools/check-print-header.ts && git commit -m "Print header: one letterhead door for every module's preview"`.

### Task 2: The preview window for every module

**Files:**
- Modify: `apps/web/src/components/print/preview/printHeader.ts`, `PreviewConfirmDialog.tsx`, `index.ts`

**Interfaces:**
- Consumes: Task 1's `GET /api/print-header/:docType`.
- Produces: `export type PreviewDocType = string` and `loadPrintHeader(docType: PreviewDocType)` / `usePrintHeader(docType: PreviewDocType | null)` reading `/print-header/${code}`; `PurchaseDocType` stays exported as an alias of `PreviewDocType` so the purchase forms compile unchanged. `PreviewConfirmDialog`'s `docType` prop takes `PreviewDocType`. Comments say "a form" instead of "a purchase form".

- [ ] **Step 1: Regression baseline** — run the purchase preview checks that already exist in the scratchpad (`bash "$S/run-podrop-suite.sh"`): all pass before the change.
- [ ] **Step 2: Change the door and the names** as above; `npx tsc --noEmit -p apps/web` → exit 0.
- [ ] **Step 3: Run the purchase suite again.** Expected: same passes (the purchase previews now load their letterhead through the shared door).
- [ ] **Step 4: Commit** — "Preview window: one for every module (shared letterhead door)".

### Tasks 3–9: one per Sales document

Each task follows the same five steps; the table gives the specifics.

| Task | Document (docName) | Code | Print page | Form | Payload type (from the page's local `Payload`) |
|---|---|---|---|---|---|
| 3 | Sales Invoice | INV | `sales-invoice` | `SalesInvoiceDialog` (`save()`) | `SalesInvoicePrint` |
| 4 | Sales Order | SO | `sales-order` | `SalesOrderDialog` (`save(confirm, creditReleaseReason?)`) | `SalesOrderPrint` |
| 5 | Quotation | QT | `quotation` | `QuotationDialog` (`save(send)`) | `QuotationPrint` |
| 6 | Delivery Challan | DC | `delivery-challan` | `DeliveryChallanDialog` (`save(dispatch)`) | `DeliveryChallanPrint` |
| 7 | Credit Note | CN | `credit-note` | `CreditNoteDialog` (`save()`) | `CreditNotePrint` |
| 8 | Payment Receipt | RCPT | `payment-receipt` | `RecordReceiptDialog` (`save()`) | `PaymentReceiptPrint` |
| 9 | Customer Return | CMR | `customer-return` | `CustomerReturnDialog` (`save()`) | `CustomerReturnPrint` |

**Interfaces (each):**
- Produces: `export interface <X>Print` (the print endpoint's payload, moved from the page) and `export function <X>Document({ data, copy }: { data: <X>Print; copy?: string }): JSX.Element` in `components/print/docs/<X>Document.tsx`. `copy` exists only where the page has a copy picker (invoice, customer return); the page keeps the picker and passes it; the preview passes nothing and the document defaults to the first copy.
- Consumes: Task 2's `PreviewConfirmDialog`, `usePreviewConfirm`, `PREVIEW_NUMBER`, `PrintHeader`.

- [ ] **Step 1: Snapshot the printout before** — `node "$S/print-snapshots.mjs" before <page>`: opens `/print/<page>/<id>` for the three newest saved documents of that kind on the test copy (for Customer Return, create one through the form first if none exists) and saves each sheet's text to `print-snap-<page>.json`.
- [ ] **Step 2: Write the failing browser check** `ui-preview-sales.check.mjs <page>` (desktop; `phone` as second argument for 390 px), asserting:
  - pressing the form's Save with a required field empty shows the inline message and **no** dialog named "Preview · <docName>";
  - filled in, Save opens that dialog, with "Not saved yet", "Assigned on save" and the customer's name inside the sheet; no row was added to the list;
  - Back to Edit closes it with every field as typed; Save again, then Confirm & Save closes it and the list shows exactly one new document;
  - Ctrl+S inside the preview saves (one document, not two).
  - Task 3 also forces a refusal: a Playwright `page.route` answers the form's save request with 409 `{ success: false, message: 'ZZTEST refused' }`; after Confirm & Save the preview closes, the form shows "ZZTEST refused" with every field as typed, and the next Save opens the preview again.
  - Task 4 also: editing a saved draft shows its own number, not "Assigned on save"; a customer over the credit limit asks the release reason first, and Confirm saves with it (the saved order carries the reason).
  - Tasks 3 and 9 also: the preview's sheet shows the first copy's caption.
  Run it. Expected: FAIL (Save saves straight away).
- [ ] **Step 3: Move the layout** out of the print page into `<X>Document` (everything that draws the sheet, including the invoice's page-fill measurement), leaving the page to fetch, show loading / error, keep its copy picker, and render `<X>Document data={data} copy={copy} />`. Then `node "$S/print-snapshots.mjs" after <page>` → every sheet's text identical to Step 1.
- [ ] **Step 4: Wire the form** — `const preview = usePreviewConfirm<Args>()` where `Args` is what `save` takes; the Save buttons call `attempt(args)`: run the checks `save` runs today and stop with the inline message if one fails, else `preview.open(args)`. Render `<PreviewConfirmDialog preview={preview} docName="…" docType="<code>" number={savedNumber} onConfirm={(args) => save(args)}>{(header) => <XDocument data={buildPreview(header)} />}</PreviewConfirmDialog>`, where `buildPreview(header: PrintHeader): XPrint` spreads `header` and fills the document from the form's fields exactly as the print endpoint fills it from the saved record, with `PREVIEW_NUMBER` as the number when new. The Sales Order's credit-release question stays before the preview: its Confirm opens the preview with `{ confirm: true, reason }`. Run the browser check (desktop and phone). Expected: PASS.
- [ ] **Step 5: Commit** — `git add` the document, the page and the form; message "<Document>: preview before save".

### Task 10: Close the phase

- [ ] **Step 1:** `npx tsc --noEmit` in `apps/api` and `apps/web` → exit 0; `node scripts/build.cjs` in `apps/api` and `SAMPLING_WEB_DIST=.next-sampling npx next build` in `apps/web` → exit 0 (restore `apps/web/next-env.d.ts` after).
- [ ] **Step 2:** All seven `ui-preview-sales` checks, desktop and phone; `check-print-header.ts`; the purchase preview suite (`run-podrop-suite.sh`) and `check-purchase-reports.ts` → all pass.
- [ ] **Step 3:** Show the owner on http://localhost:3310 (each Sales form's Save → preview), then wait for their word before Phase 2 (Job Work In and Out).
