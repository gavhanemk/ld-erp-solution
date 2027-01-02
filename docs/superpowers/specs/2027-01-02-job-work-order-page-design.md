# Job Work Order page: structured like the owner's reference

Owner, 2 Jan 2027: redesign Inventory → Job Work Out → an order's page (`inventory/job-work/orders/[id]`) as in
the reference image, in the system's own colours, like the other windows. Approved ("ok") as proposed.

## Design

- **Header:** breadcrumb Job Work › Job Work Order; the order number (large) with its status badge; job worker ·
  process under it. The action buttons are exactly today's, per status and right: Print order, Cancel, Amend,
  Close order, Receive back (once something went out), Send out / Approve / Release as primary; Refresh moves into
  a "…" menu.
- **Order Details card:** icon, "Order Details" and "Key information for this job work order" on the left; the
  facts in four columns with dividers (Job worker, Process, Purpose (MO) linked to the MO, Due back; Rate, What comes
  back, Process loss allowed, Inspection); then Created, Released, Cancelled, Note with small icons.
- **Tabs:** Orders & Quantities · Material Balance · Dispatches (the challans) · Receipts (with the process-loss
  scrap) · History · Settle & bill (shown as today: purchase view, not a draft or cancelled order). A Production
  Floor order has Orders (its note), History and Settle & bill, as today.
- **Orders & Quantities:** four summary cards: Total items; Total requested, Total sent, Still to send, each per unit
  ("50 mtr · 500 doz · 500 pcs", never one mixed-unit total, the house rule); the Items & Quantities table with an
  item count, a search box, a "Still to send" filter and a CSV download; "Ours" / the customer's as a pill; the Still
  to send column tinted. A Material Balance card under it, "View balance →" opening that tab.

## Non-goals

No change to what any button does or who may use it; no change to the dialogs, the Settle tab, the material
balance or the scrap section themselves. The table keeps its columns and data-jwo-* markers (the job work browser
walks read them).

## Approaches

1. Restyle the one page, reusing Section, the badges and the existing sections inside tabs (chosen).
2. A new page component set. Rejected: more code for the same screen.
