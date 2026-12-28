# Bulk material issue, issued vs consumed, and the completion & dispatch gate — design

28 Dec 2026. Owner's spec ("review and fix the Production MR and Material Issue workflow"), my proposal, owner's
answers: the existing stickers stay on the material; issue setting per item category ("A").

## Why

800 buttons in 80 stickers of 10 means 80 scans. Material issued is not material consumed. MO-00002 was completed
and dispatched with Stitching's material short. The owner wants issuing fast and flexible, with physical traceability
kept where it matters, and no completion or dispatch while mandatory material is short — unless a Production Manager
allows it, with a reason.

## Decisions (owner)

- One QR per requisition (on its printed slip and in the window); scanning it opens the requisition.
- Bulk issue by quantity for consumables; individual scanning for fabric rolls and serial-tagged items.
- A setting on each item category: **Issue by — Quantity / Scan each** (option A). Fabric (and categories whose rolls
  stay tracked on the floor) start as Scan each; everything else as Quantity.
- Stickers already on the material stay. Issuing by quantity takes the quantity from the item's stickers by itself,
  oldest first: used-up stickers show "Issued on MR-… to …", a part-used one keeps its code with its balance. The issue
  slip lists exactly which stickers went (code, quantity, rack) so the store hands over those boxes.
- Statuses: Pending / Partially issued / Fully issued.
- Issued and consumed kept apart: Consumed = pieces made at the material's stage × BOM per piece; On the floor =
  issued − consumed − returned.
- Completion and dispatch check that issued material covers the pieces made or being sent, in proportion; a
  Production Manager may allow it with a reason (recorded, shown on the order); an override never marks material issued.

## Approaches (issue mode)

- **A — category setting (chosen):** one small migration (`item_categories.issueMode`, QUANTITY | SCAN), a new
  sub-category takes its parent's; flexible for a specially tagged trim.
- B — fixed rule (rolls and fixed assets scanned): no migration, no flexibility. Not chosen.

## Parts (each shown to the owner before the next)

1. **Bulk issue:** the category setting; quantity lines in the requisition window (tick, Issue now, Select all, Issue
   selected) with stickers taken oldest first by the server and a pick list on the slip; scan-each lines as now; the
   requisition QR on the slip, and scanning it opens the requisition's issue window; status words.
   The several-requisitions window ("Issue in stock") issues quantity items the same way.
2. **Issued vs consumed:** Required · Issued · Consumed · On the floor · Still to issue on the order's material table
   and the requisition window.
3. **Completion & dispatch gate:** proportional check at Complete and at the delivery challan, Production Manager
   override with reason, "Outstanding material" on the order. Built on the material-ready checks of #240/#247.

## Not changed

FIFO rule, sticker codes, roll tracking on the floor, stock and ledger, existing records.
