# A reason per over-received line — design

Date: 9 Dec 2026 · Branch: `feat/grn-history` · Owner picked option A.

## Why

Receive goods had one "Why more than ordered" box for the whole receipt. With ten lines and five of them over, one reason cannot say why each one is over.

## What

- Receive goods: the single box goes. Under the lines, a **More than ordered arrived** section lists each line this receipt takes beyond what is still due — Item (colour/shade) · Still due · Receiving · Extra · Reason (optional) — in the same style as **Less than ordered arrived**. The line's own amber note stays.
- Each line's reason is kept on its receipt line: one new optional column `grn_lines."overReceiptReason"` (migration `20261209200000_grn_line_over_reason`, additive). A line split across stores carries the same reason on each row.
- Correcting a receipt shows and saves each line's reason. Old receipts keep their receipt-level `grn.overReceiptReason` untouched (no longer asked for on new receipts).
- Shown in the Goods Receipt History window and its print, against the line ("Extra: …").

## Live

Additive column. Apply on live with `migrate status` → `migrate deploy` **before** the PR is merged, and only after the owner writes APPROVED FOR LIVE (#135 was merged before its migration and live Purchase Orders failed until it was applied).

## Tests

API checks (section `over`): per-line reasons saved, corrected, shown in history. Browser check: the section lists only the over lines with their extra, the old single box is gone, reasons save.
