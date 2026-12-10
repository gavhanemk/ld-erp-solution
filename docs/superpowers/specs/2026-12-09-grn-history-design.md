# Goods Receipt History — design

Date: 9 Dec 2026 · Branch: `feat/flexible-receiving` · Owner approved the sketch ("everything should look structured, professional and clean").

## Why

The window opened from a PO's "Goods receipt history" looked loose, showed a closed-short line as still due (it read ordered − received and ignored the close), and did not say who did what. The owner wants every detail in clean tables, lots included, and who made each entry — for audit.

## What it shows (same window frame as the other forms)

- **Header:** PO No · supplier · order date · status; a figures strip: Ordered, Received, Closed short, Still due, Deliveries, Lots (quantities only when every line has one unit). Print button.
- **1. Order lines:** # · Item (code, shade) · Ordered · Received · Rejected · Into stock · Closed short · Still due · Status (Complete / Partly received / Not received / Closed short). A closed line shows under it: by whom (name, login ID), when, the reason, and the document that closed it (DN-… / GRN-…).
- **2. Deliveries (GRNs):** one row per receipt line, receipt cells merged down its lines — GRN No · Date · Challan (no, date) · Gate entry · Vehicle · Item · Lot No · Store · Received · Rejected · Into stock · QC · Bill · Booked by (name, login ID, date-time). Cancelled receipts greyed with a "Cancelled" badge.
- **3. Activity log (newest first):** When · What · Document · Done by (name, login ID; the IP address on hover where the audit log has it) · Details / reason.

## Data

`GET /purchase/orders/:id/history` (purchase view right) returns `order`, `totals`, `lines`, `receipts`, `activity`. Built in a new `services/purchaseHistory.service.ts` from:

- the order and its lines (closed-short facts: `shortClosed*`, `shortCloseNoteId` / `shortCloseGrnId`);
- its receipts with lines, lots, stores, QC records, bills;
- the audit log (`audit_logs`) for the order, its receipts (deleted ones found by `before.poId`), their bills — diffing order snapshots for: sent, cancelled, line closed short, line reopened; receipts: received, corrected, cancelled, deleted; bills: booked, corrected, cancelled, deleted;
- debit notes on those bills (raised / cancelled, from the note's own created/closed fields — a bill's shortage note has no audit row of its own);
- a closed-short line with no matching audit "closed" event (closed by a shortage note or a receipt's "Close the rest") is listed from its own fields.

People are shown as name + login ID (email), employee code when set.

## Fix

"Still due" and "Closed short" come from the order line: a closed line is 0 still due and shows what was closed.

## Print

`/print/goods-receipt-history/[poId]` on the shared store sheet: supplier block with PO facts, the deliveries table, then order lines and the activity log.

## Tests

API checks in `tools/check-flexible-receiving.ts` (section `history`); a browser check for the window (scratchpad).
