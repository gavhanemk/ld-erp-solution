# Preview before save, in every module — design

**Owner, 15 Dec 2026:** "in purchase module we have implemented preview model … before save each form preview open … i want same preview model in sales, inventory, job work in out and everywhere we are saving form." Approved the design below on 15 Dec ("ok").

## Intent

Nothing that becomes a numbered document is saved unseen. A saved document burns its number and goes to a customer, a job worker or the books, so the person checks it as it will print before it is written — exactly as the purchase forms have done since 5 Dec 2026.

## What the person sees

Unchanged from purchase. Save (or Ctrl+S) checks the form as it does today; if it passes, a window opens over the form showing the document **as its printed sheet**, built from what is typed, with "Assigned on save" where the number goes and a title bar saying nothing is saved yet. Two buttons: **Back to Edit** (form untouched behind it) and **Confirm & Save** (runs the form's own save, once). If the letterhead cannot load or the sheet cannot be drawn, only Back to Edit is offered.

## Scope

**Gets the preview:** every form that saves a numbered document with a printed sheet.

| Module | Documents (letterhead code) |
|---|---|
| Sales | Quotation (QT), Sales Order (SO), Sales Invoice (INV), Delivery Challan (DC), Credit Note (CN), Payment Receipt (RCPT), Customer Return (CMR) |
| Job Work In | Customer material receipt (CGRN) |
| Job Work Out | Send-out challan (JW), Job Work Order (JWO), Receive / bill (JWB) |
| Inventory / production | Material issue (MR), Stock transfer (STN), cutting / lay sheet and paper cards (PTC) |
| Sampling, Accounts | Sample dispatch, sample job work, vouchers (VCH) |

**Does not (non-goals):** masters (customers, suppliers, items, BOMs, styles, routings…), settings, and quick action windows (approve, cancel, close by hand, QC decisions, apply credit). They can be edited or undone after saving; a preview there would only add a click.

**Anti-goals:** a preview that differs from the printout; a second save from a double click; losing what was typed when the save is refused.

## Approach (decided)

Considered:
1. **Reuse the purchase preview window and draw each document from its own print layout (chosen).** Each print page's layout moves into a document component that takes data, as the purchase documents already do (`components/print/docs/`); the print page and the preview both draw it, so the preview is the printout.
2. A separate on-screen summary per form — rejected: a second layout to keep in step, and the preview would not be what prints.
3. Save first, then show the print with Undo — rejected: the number is already burnt and the document may already have gone out.

## How it is built

- **One window for all modules:** `PreviewConfirmDialog` / `usePreviewConfirm` (`components/print/preview`), generalised from purchase-only naming; its letterhead comes from a shared `GET /api/print-header/:docType` that serves `getPrintHeader(docType)` for the document codes above, each behind the view permission of its own module (purchase keeps working).
- **Per document:** extract the print page's layout into `components/print/docs/<Name>Document.tsx` taking `{ header, document }`; the print page fetches as today and renders it; the form builds the same `document` shape from its fields (`buildPreview`) and its Save opens the preview, whose Confirm runs the existing save.
- **Where the sheet's data comes from (added 16 Dec 2026, after phase 1 went live as #181):**
  - *From the form* (`buildPreview` in the browser) when the form holds everything the printout shows, priced by the same shared code the server saves with — Sales Invoice, Sales Order, Quotation.
  - *From a server dry run* when the printout needs much more than the form holds (the customer's and order's details, stock, stickers, fabric trace): `POST …/preview` runs the form's own save inside a transaction, reads the print data with the print endpoint's own function, then rolls back (`apps/api/src/lib/dryRun.ts`). Nothing is kept — no document, no stock moved, no number, no entry in the books — and the number comes back empty. What the save would refuse is shown on the form before any preview, and Confirm & Save sends exactly the request the preview was drawn from. Delivery Challan, Credit Note, Payment Receipt, Customer Return.
  - A save used this way must write only through its transaction: anything else (audit log, sticker printing, files, messages) stays in the route after it. A Postgres sequence is not rolled back, so a dry run that takes one leaves a gap in that series; prefer saves that don't, or say so.
- **Order:** module by module — Sales first (7 documents), then Job Work In and Out, then Inventory / production, then Sampling and Accounts — each shown on localhost before the next.
  - Job Work In and Out (owner's "ok", 16 Dec 2026): customer material receipt (CGRN), send-out challan (JW), job work order (JWO), receive note (JWB). Approve, release, cancel, close by hand, inspect / rework, settle, scrap and the job worker's bill entry save directly.

## Constraints

- No database change.
- Save stays enabled; what is missing is still shown inline before the preview opens (existing rule).
- Keyboard: Ctrl+S on the preview presses Confirm & Save (existing behaviour of the window).
- Mobile: the sheet scales to fit, never cropped (existing behaviour of the window).

## Left to the builder

- Exact data shapes per document (taken from each print endpoint's payload).
- Which documents in Inventory / production / Sampling actually have a saving form with a printed sheet — confirmed per module before that phase, with the owner shown the list.
