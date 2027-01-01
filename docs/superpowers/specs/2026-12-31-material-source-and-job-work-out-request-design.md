# Material source (customer's / ours / mixed) and the Job Work Out request — design

Approved by the owner on 31 Dec 2026 ("yes build plans 1 and 3 as written above"), with one addition: Job Work Out
sends use the Material Requisition issue logic exactly (typed quantity → oldest stickers first, scan each, One QR for
all, add without scanning with a reason). Billing price: "keep it standard practice wise but flexible".

## Why

- Orders are made from the customer's material, ours, or both. Today an MO has one tick, "The customer's own
  material", and our trims on such an order are billed only if someone sets the sales order to bill them.
- An MO's Job Work Out sends straight from the MO. The owner wants it to work like a requisition: the MO asks, the
  store reviews and approves in Inventory → Job Work Out, then sends in as many lots (challans) as it likes.

## Plan 1 — material source

- **One choice on the SO and on the MO:** Customer's material, Our material, Mixed.
  - Customer's: the customer sends every material. Every material on the plan is the customer's by default; nothing of
    ours is billed unless some has to be bought for a shortfall (as today's "Our trims" setting says).
  - Our material: a normal order. The garment price covers the material.
  - Mixed: the customer sends some, we give the rest. The default split is today's rule (fabric, BOM lines marked
    customer-supplied and what the customer has sent before are theirs; the rest ours). Each material can be switched
    on the MO's Materials tab, and the switch is now saved on the MO. Our material is billed automatically.
- **Stored as:** `materialSource` on SalesOrder and ManufacturingOrder (`CUSTOMER` | `OURS` | `MIXED`, empty on older
  orders). It keeps `isJobWork` true for CUSTOMER and MIXED and false for OURS, so every existing rule (requisitions,
  cutting, finished goods, tags, ITC-04, accounts) works unchanged. MIXED sets the SO's own-material billing to
  BILLED. An MO made from an SO copies the SO's choice, as it copies `isJobWork` today.
- **Saved switches:** `ManufacturingOrder.materialSwaps` (the plan's item-and-department keys turned the other way).
  The material plan reads them by default, so requisitions, Job Work Out and the cost sheet all agree.
- **Billing (standard practice, flexible):** at our cost — the stock value when issued — plus an optional markup %
  on the sales order (default 0). Our material sent to a job worker on a Job Work Out challan counts too (a gap today).
  The sales invoice adds the own-material charge by itself when there is something to bill; the amount stays
  editable and the charge can be taken off.
- **Older orders** (no `materialSource`) behave exactly as today.

## Plan 3 — Job Work Out request

1. On the MO's Job work tab, **Request Job Work Out** (per outside process or the complete outsource) makes the
   request: the MO's job work order for that process and job worker, as a draft, its lines the materials to send.
   Asking again brings the open request up to date; it is never made twice.
2. The person is taken to the request, under **Inventory → Job Work Out**.
3. **Approve** (the requisition's rule): needs Inventory approve; nobody approves their own request except the Admin.
4. **Send out** opens the requisition issue window's picking, worded as sending: Issue now (oldest stickers first),
   scan each (on screen or the printed sticker), One QR for all (the store phone collects and sends), Add without
   scanning with a reason picked from a list. Each send is one challan per store; the request stays open for the next
   lot. Requested / Sent / Still to send per material until all has gone.
5. A send needs an approved request. The MO's old direct Send material goes; the hub's own hand-made job work orders
   keep their Send out as they are.
- Reasons for sending without scanning are kept on the challan's note. The reason list (No scanner here, Scanner not
  working, Sticker damaged or missing, Urgent, Other…) replaces the free-text box in the shared issue window, for
  requisitions too.
- The phone's issue list (`IssuePickList`) is widened to an MO's Job Work Out: its own page mode, the same one-time
  claim, the challans as its result.

## Approaches considered

- A request table of its own vs. the job work order as the request: the order already has lines, Planned / Sent /
  Still to send, release and challans. Chosen: the order, in DRAFT until approved.
- A new phone page vs. the issue QR page in a second mode: chosen the same page, so both stay alike.
- Per-material owner on the MO form vs. on the Materials tab: the tab already has the switch. Chosen: the tab.

## Left out

- A direct customer MO with no SO still cannot be invoiced (as today): billing goes through a linked SO.
- The self-issue rule (whoever raised or approved a requisition may not issue it) is not copied: the store both
  approves and sends job work today.
