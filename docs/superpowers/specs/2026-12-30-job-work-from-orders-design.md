# Job work from the order: BOM, MO, Job Work Out, receive with QC, shortage — design

30 Dec 2026. Owner's spec ("correct and redesign the Job Work Order flow as per standard garment manufacturing
practice"), my proposal, owner's answers ("Yes, that's correct", with six changes, 30 Dec 2026).
**Approved** by the owner on 30 Dec 2026, with one correction: Final QC stays an internal process and is never part of
Complete outsource; Incoming QC and our Final QC are separate checkpoints before Packing.

## Why

Job work today starts on its own screen (Inventory → Job Work Out), away from the order it serves. It does not read
the BOM, cannot send out fabric and get garments back (complete outsourcing), needs an internal requisition before
the floor can send anything out, and counts work done by an outside unit as one of our own finished stages. The owner
wants job work to start from the order, send exactly what the BOM says for the outsourced processes, come back against
the same challan through QC, and settle every metre: used, returned or short, with a debit note when the job worker
owes us. It must work for one process outside, several, or every production process (everything except our Final QC
and Packing).

## Words used here

- **Whose material** — ours, or the customer's own. This is the MO's existing tick box "The customer's own material
  (job work)" (`ManufacturingOrder.isJobWork`, Job Work In). Its meaning does not change.
- **How it's made** — new on the MO: *Our factory* · *Some processes outside* · *Complete outsource* (every
  production stage outside; Final QC and Packing stay ours). This is what "job work" means everywhere in this design.
- **Incoming QC** — our check on what a job worker sends back (Part 4). **Final QC** — our own floor stage before
  Packing. Two separate checkpoints; one never stands in for the other.
- **Outside process** — an MO stage done by a job worker (`MOStep.execution = OUTSOURCED`).
- **Job Work Out challan** — the existing `JobWorkChallan`, now raised from the order.
- **QC** — the existing inspection hold ("To inspect", grade Q) and inspection.

Both choices can be true at once: the customer's fabric sent to an outside stitching unit.

## Decisions (owner)

1. BOM: no material rate is filled by itself. A small **Use from Item** link under the rate box fills the Item
   Master rate. Rates are ₹ per the item's unit (₹/m); the BOM shows cost per piece (owner agreed this reading).
2. BOM: the Process on a material line is never filled by itself; it is picked by hand.
3. BOM costing: a Job Work row shows a list of job workers. Processes can be outsourced one by one, or all at once
   with **Complete outsource**: every production stage — cutting, stitching, embroidery, washing, finishing, ironing
   and the in-process QC stages between them — goes out. **Final QC stays an internal process and is never part of
   Complete outsource**; Packing stays ours. Incoming QC (at receipt) and our Final QC are separate checkpoints before
   Packing (owner, approving the design, 30 Dec 2026).
4. MO: *How it's made* sits beside *Whose material*; the two stay separate (owner: "Yes, that's correct").
5. Job work can start from a **Sales Order** or directly from an **MO** — not from the MO only.
6. No internal Material Requisition for outsourced processes: a **Job Work Out challan** is raised for the materials
   those processes need, prefilled from the BOM with stores and free stock; the user enters quantities.
7. Stickers: reuse **exactly** the requisition issue window's scanning — single sticker scan, scan all (Multiple
   scan), and the manual way by button. Only stickers made at inward; no new labels.
8. Sent material leaves our free stock and is held as ours at the job worker (needed for ITC-04 and the shortage
   check).
9. Receive against the same challan, in any applicable unit. Everything received goes through **QC**; only the
   accepted quantity becomes usable stock.
10. Shortage: track consumed, returned and short; a reason for short; a debit note against the job worker wherever
    applicable. Expected output = material sent ÷ BOM consumption per piece (3,600 m ÷ 1.42 = 2,535 pcs).
11. Outside processes are not recorded as our own completed manufacturing stages.
12. Reuse the existing Job Work Out and requisition issue functions; do not build a second copy of either.
13. From a Sales Order, Job Work Out makes the MO in the same click; all job work is tracked on the MO (owner's
    answer, 30 Dec).
14. The job worker's allowance is the BOM's waste %: expected use = quantity per piece × (1 + waste %). No process
    loss norm on top for an order's job work (owner's answer, 30 Dec).
15. Bills follow the standard flow (owner: "do as per standard flow, Service Purchase Order is also standard"): the
    job work order is backed by a **Service Purchase Order** to the job worker, the job worker's bill is booked
    against it, and the shortage debit note goes against that bill (Part 5).

## What is there today

- **BOM** (`BomFormDialog.tsx`, `bom.service.ts`): a blank rate is saved as `Item.standardRate` (`priceBomLines`,
  bom.service.ts:100-111); picking a variant fills the last purchase rate (`rateFrom`); the Process
  (`BOMLine.departmentId`) is filled from the item / sub-category / category (`processFor`, `withProcess`). Costing has
  Job Work rows (`BOMCostLine` kind `JOB_WORK`) with a free-text name and ₹/pc, and no supplier or process id. Rates are
  ₹ per item unit; `totalCost` is per piece.
- **Job workers**: `Supplier.isJobWorker`; by process through rate cards
  (`GET /inventory/job-work/orders/worker-processes`).
- **Routing / MO stages**: `RoutingStep.execution` (IN_HOUSE / OUTSOURCED) copied to `MOStep.execution`; set per
  stage in Set up stages.
- **MO**: made from a sales order or direct (`createMo`); four tabs; no job work tab; `materialPlan`
  (`GET /production/orders/:id/materials`) already lists BOM materials with free stock per store.
- **Job Work Out** (`/inventory/job-work`): orders (`JobWorkOrder`: moId, soId, stepId, vendor, operation, mode
  SAME_ITEM / CONVERTS, inspectionRequired, lossNormPct), challans (`JobWorkChallan`, one `fromWarehouseId`, lines with
  `orderLineId`, rolls), onward challans between job workers, receive back (`receiveBack`, JWB number, the same
  sticker comes back), inspection hold (grade Q: in the value, never free, cannot be issued/moved/sold), inspection,
  rework challans, charges, proposals, debit notes (`raiseDebitNote` → `PurchaseNote` OUR_DEBIT_NOTE), job worker bills
  (`bookBill`), Close by hand, scrap, ITC-04 and statements. Send out refuses CONVERTS processes (`sendOut.ts:94`);
  the conversion arithmetic (`yieldPerInput`, `expectedOutputQty`, `settleFigures`) exists but no screen reaches it.
- **Requisition issue** (`requisitionIssue.service.ts`; `IssueSteps.tsx`, `IssueLines.tsx`, `issueCart.ts`): ways per
  item category — Quantity (stickers taken oldest first by the server), Scan sticker, Multiple scan, Add oldest first;
  dry-run check at scan time (wrong item, issued, held, brand share, owner, FIFO with override); review slip; one
  repeat-safe save. Every function is tied to an `mrId` and a requisition line.
- **Floor**: an outside stage's return puts pieces into DONE at that MO stage (`floor.service.ts:1456`) and counts in
  `totalStitchedQty`; stages cannot be loaded until a requisition has issued material (`MATERIALS_NOT_ISSUED`).
- **Units**: `UOM`; `ItemUnit` (packs with a factor, purchase only today).

## Approaches

- **A — build on what exists (chosen).** The order is the starting point. The existing job work order, challan,
  receipt, inspection, settle and debit note carry the work; the requisition issue window and its server checks are
  made to fill either a requisition line or a challan line. New: *How it's made*, the BOM changes, the MO's Job Work
  tab, the conversion path for garments, units on receive, the settle split.
- B — a new "MO job work" set of documents beside the old ones. Faster to start, but two job work systems, two
  scanners, two ITC-04 sources. Against decision 12. Not chosen.
- C — a requisition issued into the job worker's store. Reuses the requisition fully, but the owner said no
  requisition, and the GST challan and ITC-04 must come from a job work challan. Not chosen.

## The three shapes, as the clerk meets them

- **One process outside** (say Kaj Button): our floor does the rest; at Kaj Button the pieces and the buttons go out
  on a Job Work Out challan, come back against it, pass QC and go on to our next stage.
- **Several processes outside** (say Embroidery at A, Washing at B): each is an outside process with its own job
  worker; goods may go straight from A to B on the existing onward challan.
- **Complete outsource**: fabric and trims go out on one challan to one job worker; garments come back against it,
  pass Incoming QC, then go through our own Final QC stage and on to Packing at our unit.

## Part 1 — BOM

- **Rates.** No path fills a rate by itself: new line, item pick, variant pick, Apply to selected, copy-with-colour
  match, and the server's `priceBomLines`. The box starts empty, placeholder "₹ / m" (the item's unit). Under it a
  small link **Use from Item** fills `Item.standardRate`; if the item has none the link reads "No rate on the item".
  The "last bought ₹X/unit" hint stays as information (it fills nothing).
  A line with no rate costs nothing and is flagged. Save warns and names those materials, as today. **Approve stays
  refused** until every material has a rate, as today (`BOM_NO_RATE`); its message now points to the rate box and
  Use from Item. A rate of 0 counts as no rate, as the approval already counts it. (Corrected 30 Dec 2026 while
  planning Part 1: my first draft said "warn, not block", which would have undone the existing approval rule.)
  Copying a BOM keeps the rates someone typed on the source (copying is a deliberate act — my call).
  The sampling handover no longer fills a blank rate from the item; rates typed in sampling carry (tell Aditya).
  Saved BOMs keep their rates.
- **Per piece.** The rate stays ₹ per the item's unit; "Cost / pc" = qty per piece × (1 + waste %) × rate, as now.
  Labels say the unit: "Rate ₹/m", "Cost / pc".
- **Process.** Never filled by itself on any path (category, sub-category, item, variant, new item, the suggested
  fabric line). The process **stays optional**, as the owner set on 26 Dec 2026 ("Remove hard validations for
  Department and Process. Both should remain optional."); the approve review still mentions lines with none.
  (Corrected 30 Dec 2026 while planning Part 1: my first draft made it required to approve.) Choosing the stage within the process after the user has picked it stays as now. Old BOMs keep their processes and
  the downstream guess (`guessProcess`) stays for them.
- **Job work in costing.** A Job Work row is a **process** (from Masters → Processes, not free text) and a **job
  worker** (only suppliers marked Job worker who do that process; "show all job workers" when none match), and ₹ per
  piece. The rate starts empty; when the job worker's rate card has one, a link "Use rate card ₹X" (my call, same
  rule as materials).
  **Complete outsource** button: one row covering every production stage on the BOM's routing — everything except
  Final QC and Packing — one job worker, one ₹ per piece. It replaces the process rows (asks first if there are any).
  The materials of those stages (Finishing's tags and collar stays included) are the ones that go on the challan;
  Final QC's and Packing's stay with us. Final QC is the route's last QC stage after all production stages; a route
  with none gets a warning on the button ("This route has no Final QC stage").
  The BOM records its plan: none / these processes / complete — the MO's default (Part 2). The plan is read off the
  Job Work rows themselves (no rows / process rows / the complete row), so it can never disagree with them (my call). "Fill from routing" and
  the routing form's marking of outsourced steps follow the same rows.
- **Without leaving the BOM** (owner, 30 Dec 2026, after seeing Part 1). Beside *New routing*: *Edit routing* when the
  picked routing is the style's own, *Customise for this style* when it is shared (saved as a copy for the style). The
  job worker box offers *Add as a new job worker*: the supplier form opens over the BOM with Job worker ticked, and the
  saved job worker is picked on the row.

## Part 2 — How it's made, starting from an SO or an MO, and the Job Work tab

- **New MO** (both "A sales order" and "Direct"): *Whose material* (as now) and *How it's made*: Our factory · Some
  processes outside · Complete outsource. Default from the BOM's plan; for *Some processes outside* the user ticks the
  outside stages and picks a job worker per stage (default from the BOM rows); for *Complete outsource* one job worker.
  Stored on the MO header (a new field; it must not reuse `isJobWork`) and on each stage (`MOStep.execution` plus the
  default job worker). *How it's made* is changeable until something has gone out to a job worker on that MO.
- **Splits.** One outside stage may go to more than one job worker (6,000 shirts across two stitching units, or the
  rest moved when one falls behind): the stage's job worker is the default; Job Work Out asks each time; each stage
  and job worker is its own job work order (as the floor already allows); the Job Work tab and Settle run per
  process and job worker. Adding a job worker stays open after things have gone out (my call: standard practice,
  and it costs little on the existing model).
- **Words.** Where the screens now say "Job work" for the customer's material (MO list filter, MO badge, the SO's
  flag), they say "Customer's material", so "Job work" means one thing only.
- **From a Sales Order.** The SO window gets **Job Work Out** beside Plan production. If the SO has an MO it opens that
  MO's Job Work Out; if it has none, it makes the MO first (the same Plan production step, with *How it's made*
  asked), then opens Job Work Out. All job work is tracked on the MO, so packing and dispatch work as now
  (decision 13).
- **Job Work tab** on the MO window (shown when *How it's made* is not Our factory, or any job work exists for it):
  one row per outside process — process, job worker, challans (with print links), sent (per material, in its unit),
  received, at QC, accepted, rejected, returned, pending, short, status (Not sent · Sent · Part back · Back · Settled).
  Actions: Job Work Out, Receive, QC, Settle. It reads both the store and floor job work orders for the MO.

### Part 2 additions (owner, 31 Dec 2026)

- **Rates from the BOM.** The MO form fills each outside process's job worker and ₹ per piece from the BOM's job
  work rows; with no BOM rate, the routing stage's rate, then the process's usual job work rate (Masters →
  Processes). A complete outsource takes the BOM's one rate.
- **Some processes outside on the MO form.** The route is shown stage by stage — our floor or outside, job worker,
  ₹/pc, pieces, cost — with totals for each side (our floor at the routing's rates, or the BOM's labour). The clerk
  ticks the outside stages here (Final QC and Packing stay ours). Stored on the MO (`MOOutsideProcess`, by process,
  so it holds whichever routing the stages are later loaded from); exactly those go out. An older order with none
  stored reads its BOM's rows as before. Changing stages in Set up stages updates the list.
- **Complete outsource, as garment factories run full-package job work** (my recommendation, built): one block at
  the job worker — every production stage from cutting to finishing, with the in-process checks (Cutting QC, Line
  QC) done by the job worker as their own responsibility — costed whole at one ₹ per piece and sent and received as
  one unit of work; then our **Incoming QC** on receipt against the challan (nothing becomes stock before it); then
  our own **Final QC** stage on the floor, every piece, never sent out; then **Packing**, which books the garments
  into finished goods. A routing with no Final QC is warned about. The stored stages stay one per process (so
  reports and the floor keep working); the screens show the block as one row, and Job Work Out treats the run of
  outside stages to one job worker as one send and one receipt.
- **Job Work tab**: an overview (How it's made, job worker and rate, out now, back), the orders and challans with
  ₹/pc and cost, and the whole route with the same costing as the form — planned from the routing before the stages
  are loaded.
- The Item Add form (Masters → Items) is unchanged.

## Part 3 — Job Work Out challan (in place of the requisition for outside processes)

- **Where.** On the MO's Materials tab (where Raise requisitions is) and on the Job Work tab; from the SO as above.
  Raise requisitions leaves out the materials of outside processes. Requisitions already raised stay as they are.
- **The window.** Pick the outside process (or the complete outsource) and the job worker (default: the one set on
  the MO; another may be picked, see Splits). Lines come from the MO's
  material plan: the BOM materials whose process is outside (complete outsource: all but Final QC's and Packing's), with required for
  this MO, already sent, still to send, and free stock store by store. The user enters quantities.
- **Scanning.** The requisition issue window itself, pointed at the challan: the same ways per item category
  (Quantity / Scan sticker / Multiple scan / Add oldest first), the same scan-time checks (wrong item, already gone,
  held, brand share, owner, FIFO with override), the same review slip and one repeat-safe Confirm. Only inward
  stickers; no new label. A part of a sticker may go: the sticker keeps its code and its balance in our store (reprint
  with balance, as the issue window offers) and the challan records the part against that sticker — no child sticker
  (my call; needed for "no new labels").
- **Server.** The issue core in `requisitionIssue.service.ts` is reshaped to fill *a line* — a requisition line or a
  challan line — with the same checks; only the posting differs (requisition: issue out; challan: `transferStock`
  from each line's store into the job worker's store, reference JOB_WORK_CHALLAN, FIFO, value rules as today).
- **Confirm makes:** the job work order for this MO, job worker and process (or complete outsource) if none is open —
  mode CONVERTS when what comes back is a different item (cut pieces, garments), with `yieldPerInput` from the BOM —
  with its Service Purchase Order (Part 5), and the Job Work Out challan (moId, soId, lines with their own store, the
  stickers that went). Transport, e-way bill,
  value approval and print as today.
- **The floor gate.** Material sent on a Job Work Out challan counts as issued for its outside process; the stage gate
  does not ask a requisition for outside processes.
- Customer's own material may go only for that customer's MO, as today.

## Part 4 — Receive against the challan, QC, into stock

- **Receive** from the Job Work tab (per challan) and from the hub, always against a challan; the clerk picks it,
  oldest open first.
- **What comes back:** the process's output (garments by colour and size, cut pieces, processed material), unused
  material, rejected (with reason), process loss and damaged, as today.
- **Units:** the item's own unit; any pack the item has (`ItemUnit`, factor — today purchase only); by sticker (the
  same sticker comes back, §24) or a count of rolls with their metres; weight where the order is per kg. Stock is kept
  in the item's unit; the receipt line keeps the unit and count as entered for its print.
- **QC.** Every receipt of an order's job work is held for QC, whatever the process's own setting: it comes into our
  store as "To inspect" — seen, never usable, movable or saleable. QC (passed, rework, rejected, B-grade, damaged) is
  the existing inspection; passed and B-grade become usable stock; rework goes back on a rework challan.
- **Where accepted goods go:** garments from a complete outsource or the last outside stage → our Final QC stage on
  the floor, then Packing (Incoming QC never replaces Final QC); pieces for any other later in-house stage → that
  stage (Part 6); processed material → stock in our store.
- Sent, received, at QC, accepted, returned and pending show on the receive window and the Job Work tab.

## Part 5 — Shortage: consumed, returned, short

- **Settle** per job work order (one MO, one job worker, one process or complete outsource), any time after a receipt.
  Per material sent: Sent · Used (pieces back — accepted, rejected, damaged — × BOM consumption per piece incl. waste,
  by size where the BOM has sizes) · Returned · Left to explain.
  Expected output = sent ÷ consumption per piece; with several materials, the lowest one sets it.
  Owner's example: 3,600 m sent, 1.42 m/pc → 2,535 pcs expected; 2,320 back → 3,294.4 m used, 305.6 m to explain.
- **Allowance** (decision 14): "Used" already includes the BOM's waste %; that is all the job worker is allowed. No
  process loss norm is added on top for an order's job work (hub job work keeps its norm as today).
- **The split** of what is left: *returned* (receive it), *consumed in production* (beyond the allowance, so it needs
  a reason and the existing approval), *short / lost* (a reason from a list, or typed).
- **Service Purchase Order** (decision 15): when an order's job work order is made (first Job Work Out for that MO,
  process and job worker), a Service Purchase Order to the job worker is made with it — the process as the service,
  the pieces for this MO, the rate from the MO (BOM job work row or rate card). One record pair, made together and
  linked; Purchase sees it in Service Purchase Orders like any other. Approval follows the existing purchase approval
  rules for service orders. No extra step for the clerk.
- **The job worker's bill** is booked against that Service Purchase Order — the existing Book bill on Job Work Out,
  its lines tied to the order's lines, accepted pieces × rate. The Expenses screen does not book a second bill on a
  job work Service Purchase Order (it points to Book bill), so the same work is never billed twice.
- **Debit note:** for short (and the existing damage and reject proposals), **Raise debit note** against the job
  worker (existing `raiseDebitNote`: OUR_DEBIT_NOTE at the stock value × quantity, GST and recovery ledger from
  settings), against that bill when it is booked; raised before the bill, it stands alone and is set against the bill
  when the bill is booked.
- The existing proposals, Close by hand and scrap are what this screen drives; the order closes when nothing is left.

## Part 6 — Outside processes on the production floor

- An outside stage is not one of our floor stages. On the MO's stage list it shows as "Outside · job worker" with its
  figures from the job work (sent, back, at QC, accepted, pending), never as our completed stage.
- Pieces go out from the previous in-house stage on a Job Work Out challan (bundle stickers scanned the same way),
  with any BOM materials that process needs; they come back against it, pass QC, and the accepted pieces go to the
  next in-house stage's input. The floor's Send on → Outside unit and its floor challan are reshaped into this; not a
  second path.
- Nothing for an outside stage counts in our production: floor output, My Work, contractor pay, efficiency, or the
  stage-done figures that `syncProgress` writes. The MO's progress still counts pieces by how far they have got.
- Cutting outside with our stitching next: accepted cut pieces come onto the floor through the existing Receive cut
  window as bundles (bundle labels for pieces, not material labels).
- This part sits on harshalilinkd's newest floor work (bundles, #235, #247); build it last, with them.

## Additions (owner, 30 Dec 2026, after the production team's feedback)

The production team reported that issue, garment receipt and leftover return for the customer's fabric and trims at job
workers are not connected. The owner approved these on top of Parts 2–5, with my calls below:

- **Kit.** One Job Work Out challan carries the fabric and the trims together; one receipt of garments counts against
  every material on that challan (each material's Used = pieces × its own consumption per piece). Parts 3–5.
- **Into finished goods.** Garments that pass Incoming QC go to our Final QC stage and Packing. Packing books them into
  finished-goods stock and the MO's packed count, as for garments made on our floor. Incoming QC passes pieces on; it
  never books garments into finished goods itself, so nothing is counted twice. Part 4.
- **Customer's material reconciliation** per MO as well as per SO: issued (to our floor and to job workers), used,
  returned to the customer, and the job worker's short with its reason. A direct MO (no SO) gets it too. Part 5.
- **The customer return is linked**: returning leftover customer material records the MO and, when it came back from a
  job worker, the challan. Part 5.
- **Track & Trace** finds Job Work Out challans and receipts, by number and by sticker. Parts 3–4.
- **Leftover and short in transit**: at receipt the clerk can record leftover material coming back and a quantity
  short in transit, each with a reason from the list. Part 4.
- Calls (mine, approved): on the customer's material the job worker's debit note is at the customer's declared value
  (the challan line's declared value, as today); the customer sees the short and its reason on their reconciliation,
  with no automatic note to the customer. Incoming QC and Final QC stay two checks. Part 6 stays last, with harshalilinkd.
- Setup on live before Part 5 is used: Settings → the GST % for job work debit notes, and the recovery ledger.

## Rules that hold everywhere

- Every stock movement goes through the existing stock services and carries its document (challan, receipt,
  inspection, debit note), so any metre can be traced from inward sticker to challan to receipt to QC to settle.
- ITC-04, job work statements and reconciliation keep working; anything that reads a challan's single store reads the
  line's store.
- FIFO, brand shares, reserved stock and customer ownership are checked exactly as the issue window checks them.
- Existing permissions (job work, inspection, purchase notes), the audit trail, repeat-safe saves, money and date rules
  (docs/03, docs/04). Reasons and norms are settings, not code.
- This PC's `.env` points at the live database: build and test on a local database, never live.

## Existing data

Saved BOM rates and processes stay. Existing MOs get *How it's made* = Our factory, or Some processes outside where a
stage is already outside. Existing job work orders, challans and receipts stay as they are and keep working in the hub.

## Not in scope

Job Work In (the customer's material coming in) — unchanged. The hub's own Send out keeps its roll picker (it can move
to the issue window later). Sales, dispatch, the phone app. Anti-goals: outside work counted as our production; stock
usable before QC; a second job work system or a second scanner.

## Left to the builder

Field and table names; how the issue core is split; how the floor ledger hands pieces to and from an outside stage
without a stage-done entry (check every reader of DONE and VENDOR_RETURN); whether the store phone QR comes along with
the issue window (welcome if it costs little); the reason list's home in settings.

## Order of work

Each part on its own branch and PR, shown to the owner before the next: 1 BOM → 2 How it's made, SO start and Job Work
tab → 3 Job Work Out challan (with the Service Purchase Order made alongside) → 4 Receive and QC → 5 Settle, bill and
debit note → 6 Floor, with harshalilinkd. Card: LD Boards, "LD Cotton ERP System".

## As built: Parts 5 and 6, and the 31 Dec changes

Calls made while building, for the owner to check:

- **Service PO.** Made with the request (draft), sent when the store approves it. Store and floor orders for one job share
  one SPO. Debit notes carry the SPO.
- **Settle.** Per job work order, from the MO's Job work tab: used, returned (into a store), used beyond the norm (with
  why) and short (with a reason, and whether the job worker pays). Booked oldest challan first, the customer's material
  first. Garment charges are made at Incoming QC.
- **Outside stages on the floor.** Shown as "Outside · job worker" with sent, back, accepted, rejected, pending. Accepted
  pieces go straight into the next stage of ours. Outside stages are left out of floor output, floor performance, My Work,
  contractor pay and the stitched totals; the MO's progress still counts pieces by how far they have got.
- **Cutting by a job worker.** Uses the cutting sheet's own issue and Receive cut, on the MO's Job Work Out order, against
  the fabric its challans took. Cut pieces come back as bundles.
- **Picking materials (31 Dec).** Request Job Work Out takes all or some materials, and how much of each. A send goes no
  further than the approved request; the rest is asked for later on the same request. Several sends make several challans.
- **MO steps (31 Dec).** Job work is the third step. A complete outsource reads Order → Materials → Job Work Out → At job
  worker → Back & QC → Final QC & packing → Packed & dispatch. Only what goes out and comes back is tracked, not the job
  worker's own production. Stages still need setting up before the garments come back, for our Final QC and Packing.
- **Their material on the floor (31 Dec).** The floor's Send on window to an outside unit lists the BOM's materials
  for that stage: needed for the pieces with them and these, given to them (on the order's Job Work Out for that
  process, or with earlier sends), and still owed, with where to send what is owed. Read only: a send saves as before.
  A process's Job Work Out now counts as given to that stage's unit everywhere the floor checks material.
- **No value known (31 Dec).** When the customer's receipt gave no value per unit (or ours is carried at nothing), the
  order's Job Work Out asks for one at Check challan and names the material. A typed value goes on the challan, which
  then waits for a manager's approval, as on the hub. A send from the store phone carries the value typed at the desk.
