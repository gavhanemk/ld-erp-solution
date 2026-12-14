# Save draft for Receive goods and Book GRN — short design

**Asked by the owner, 12 Dec 2026:**
- "in book grn save draft option is missing".
- Chosen: the draft is saved on the server, like Job Work In, and both windows get it, so they stay the same.
- No pull request.

## Why

A delivery is often booked in pieces: lorry at the gate, challan photo, counting rolls later. Today the window
has to be finished in one sitting, or everything typed is lost. A draft keeps the work so anyone can finish it
later.

## Approaches considered

- **A. A separate drafts table (chosen).**
  - `grn_drafts` holds what was typed, as it was typed.
  - Nothing that reads receipts sees it: PO received figures, stock, lots, stickers, bills, reports, the
    challan rule.
  - Booking a draft is the normal save.
  - Costs one new table, so one migration.
- **B. Draft receipts in the GRN table (status DRAFT).**
  - Rejected. Receipts are read in more than 15 places, and every one would have to learn to skip drafts.
  - One missed place would count a draft as goods received.
- **C. Browser-only draft.**
  - The owner chose the server instead: others must be able to see and finish a draft.

## What it does

1. **"Save draft"** sits beside the main button in both windows, at the top and at the bottom.
   - Needs only the supplier and at least one PO. Nothing else is checked.
   - Saving again updates the same draft.
2. **A draft changes nothing else:**
   - no GRN number;
   - no stock, no lots, no stickers;
   - POs unchanged;
   - the challan is not held for it.
3. **Goods Receipt gets a "Drafts" tab** with Supplier, PO(s), Challan, Saved by and Saved at.
   - **Open** reopens the same window it came from (Receive goods or Book GRN), filled in.
   - **Delete** removes it.
4. **Booking a draft is the ordinary save**, with every check again (a PO may have changed since).
   - It gets its GRN number then.
   - The draft is removed once the receipt is saved.
5. **Attachments** are added when booking: the draft keeps everything else, and the window says so. Files on
   drafts can come later if wanted.
6. **Permission:** anyone who may create goods receipts may save, open, book and delete drafts.

## Data

New table `grn_drafts`:
- `id`;
- `kind` (RECEIVE | BOOK);
- `supplierId`;
- `poIds` (text[]);
- `challanNo` (for the list);
- `payload` (JSONB — the window's state);
- `createdById`, `updatedById`;
- `createdAt`, `updatedAt`.

Migration `20261212180000_grn_drafts`:
- Additive, a new table only.
- On live only after APPROVED FOR LIVE, and before the merge.

## Checks

- **API:**
  - save, update, list, open and delete a draft;
  - a draft moves nothing: no stock, PO figures unchanged, no stickers, no GRN number;
  - booking from a draft saves once and removes the draft.
- **Screen**, in both windows on desktop and phone: Save draft → Drafts tab → Open → the same boxes come back
  → Book → the draft is gone.
