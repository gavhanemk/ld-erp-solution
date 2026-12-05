# Purchase module: preview the document, then Confirm & Save

Date: 5 Dec 2026 · Branch: `fix/grn-files-dialog` (local, pushed with the rest when asked)

## Goal

No purchase form saves straight from its Save button any more. Save checks the
form as it always did, then opens a **preview of the document exactly as it
prints** — the same letterhead, layout, tables, totals, GST by rate and amount
in words — with two buttons:

- **Back to Edit** — closes the preview; the form is untouched behind it.
- **Confirm & Save** — runs the form's existing save, once. The number is given
  by the existing series at that moment.

## Approach

One shared workflow, one source of truth for each document.

1. **Each printed sheet becomes a component.** Every purchase print page is
   split into `components/print/docs/<Name>Document.tsx` (the sheet, drawn from
   a payload) and the page (fetch the payload, draw the component). Print output
   does not change.
2. **The form builds the same payload.** From what is on screen, in the shape
   the print endpoint returns: letterhead and template from
   `/purchase/print-header/:docType` (the same `getPrintHeader` the print
   endpoints use), the form's own figures from `priceDocument()` (the same
   calculation the server saves with), `amountInWords` (moved to
   `@ld-erp/shared` so both sides word it identically). A document not yet
   saved shows **"Assigned on save"** where its number goes.
3. **One window for every form.** `PreviewConfirmDialog` + `usePreviewConfirm`
   (`components/print/preview`). `DocumentSheet` draws in a `preview` mode there
   (no print toolbar, no `@page` rules); everything on the sheet is the same.

### Shared pieces (done first)

| Piece | Where |
|---|---|
| `amountInWords` in shared; API re-exports it | `packages/shared/src/amountInWords.ts`, `apps/api/src/lib/printData.ts` |
| Titles `SPAY` PAYMENT VOUCHER, `QC` QUALITY CHECK REPORT | `apps/api/src/lib/printData.ts` |
| `GET /purchase/print-header/:docType` (purchase view permission) | `apps/api/src/routes/purchase.routes.ts` |
| Sheet mode context (`print` / `preview`) | `apps/web/src/components/print/sheetMode.tsx` |
| `DocumentSheet` preview mode | `apps/web/src/components/print/doc.tsx` |
| Preview window, hook, letterhead loader | `apps/web/src/components/print/preview/*` |

### Rules of the window

- Opens over the form (z-70); form state is never touched, so Back to Edit loses nothing.
- Esc / × / Back to Edit go back. Ctrl+S presses Confirm & Save.
- **Duplicate saves are impossible from the window:** a ref lock (not state)
  around the save; Confirm, Back and Esc are dead while it runs.
- The window closes when the save returns. Saved: the form closes/resets as
  before. Refused: the form is in front with its error and every field as typed;
  the next Save previews again. It never stays open on a document that may
  already be written.
- Confirm stays off until the sheet is drawn. If the letterhead cannot load or
  the sheet fails to draw, the window says so and only Back to Edit is offered.
- A4 at real size; scaled (not reflowed) to fit a narrow screen.

## Forms in scope

| # | Form (component) | Screens | Sheet | docType |
|---|---|---|---|---|
| 1 | Purchase / Service Purchase Order (`PurchaseOrderDialog`) — draft, save & send, save & print, edit | Orders, Service Orders | purchase-order | PO |
| 2 | Goods Receipt / Receive goods (`ReceiveGoodsDialog`) — new, edit | GRN | goods-receipt | GRN |
| 3 | Purchase Bill / expense bill / cash expense (`PurchaseBillDialog`) — new, edit | Bills, Expenses, Service Orders | purchase-bill | PB |
| 4 | Purchase Enquiry (`PurchaseEnquiryDialog`), supplier's quote (`RecordQuoteDialog`) | Enquiries | purchase-enquiry (+ quote sheet) | ENQ |
| 5 | Debit / Credit notes (`PurchaseNoteDialog`) | Bills, Expenses, Debit Notes, Credit Notes | purchase-note | DN / SCN / SDN |
| 6 | Purchase Return challan (`ReturnChallanDialog`) | Bills, Returns | purchase-return | PRC |
| 7 | Supplier Payment (`RecordPaymentDialog`) | Payments, Expenses | **new** Payment Voucher sheet | SPAY |
| 8 | Quality check (`GrnQcDialog`), use rejected goods (`RejectedGoods`) | GRN, Rejected Goods | **new** Quality Check Report sheet | QC |

"Purchase Indent" lives in Inventory → Requisitions, outside the purchase
module; "Purchase Receive" is the GRN. Status buttons on a saved document —
send, cancel, close, reopen, reverse, delete, post — already ask before acting
and are not forms; they are unchanged.

## Per form (one agent each, in parallel — files do not overlap)

1. Extract the print page's sheet into `components/print/docs/<Name>Document.tsx`
   (payload types exported); the page fetches and draws it. Screenshot an
   existing document's print page before and after: identical.
2. In the form: `usePreviewConfirm<Mode>()`; every save button runs the form's
   existing checks, then `preview.open(mode)`. Render `PreviewConfirmDialog`
   with `onConfirm={(mode) => save(mode)}` and the document drawn from a
   `buildPreview(header)` that mirrors the print endpoint's payload.
3. No change to fields, calculations, validations, payloads or what is saved.

## Verification

- `tsc --noEmit` clean for api and web.
- Each print page unchanged (before/after screenshots on the local test copy).
- Each form: Save → preview matches the printed sheet of the saved document;
  Back to Edit keeps every field; Confirm & Save saves once and the number comes
  from the series; double-click / Ctrl+S twice saves once.
