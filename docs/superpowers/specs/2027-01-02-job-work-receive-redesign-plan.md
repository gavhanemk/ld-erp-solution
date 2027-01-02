# Job work: order first, receive what the work makes, settle once — revised plan (for approval)

Owner, 2 Jan 2027: "For a Stitching order, Receive back lists the tag, fabric and pins, each as 'comes back as
itself'. It must ask for stitched garments." Revises the job work design of 30 Dec 2026
(`2026-12-30-job-work-from-orders-design.md`). Keep the existing screens, scanner, QC and debit notes. Test database
only. Nothing is built until the owner approves this plan and the Receive mock-up.

## What is there today (kept)

- **Order before challan, for an MO's job work**: the Job Work Out request is the order; its Service PO is made with
  it and sent when it is approved; no send goes out without an approved request (2 Jan 2027).
- **Garments back by colour and size** for a complete outsource: the MO's Job work tab → Receive garments (ordered,
  back, at QC, passed, rework, rejected, due), then Incoming QC; passed garments go onto our floor at Final QC.
- **Outside stages on the Production Floor** (pieces out, the same pieces back, processed) and **cutting by a job
  worker** (fabric out, cut bundles back) — Part 6.
- **Settle** per order: used = pieces back × BOM, returned, used beyond the norm (with why), short (with a reason);
  debit notes; the job worker's bill on the Service PO.
- **Alerts**: overdue orders, and challan lines near the one-year GST date, a customer's material counted from the day
  the customer sent it.

What is wrong: the job work order's Receive back (Inventory) shows the order's **materials** as what comes back, for
every order. It should show **what the work makes**, with materials used worked out, and leftovers apart.

## Part A — The order

1. **Job work type** on every order, from the MO's routing and BOM (a hand-made order picks it):
   - **Complete garment** — fabric and trims out, garments back.
   - **Stitching** — cut bundles and trims out, stitched pieces back.
   - **Piece process** (washing, embroidery, fusing) — pieces out, the same pieces back, processed.
   - **Fabric process** (dyeing, printing) — rolls out, processed fabric back.
2. **Two lists on every order**: *What we send* (from the BOM, as today) and *What must come back* — item, colour,
   size, quantity (from the MO's lines; for a fabric process, the processed fabric in metres).
3. Per order: rate, due date (optional), and an **allowed wastage %** per material sent (default: see Question 1).
4. **No challan without a confirmed order**, for every send. An MO's job work already works so. A send from
   Inventory with no MO: the order is made and confirmed first (its number shown), then the challan goes on it.

## Part B — One Receive screen for the four types (mock-up: Job Work Receive Mock-up)

Opened from the job work order (Inventory) and from the MO's Job work tab; the same screen.

1. **What came back** — colour × size grid: ordered (or sent, for a piece process), received before, receiving now,
   still due. Bundles: scan the sticker or type the count. Fabric process: metres and rolls. Part receipts allowed.
2. **Material used** — worked out from the BOM for the pieces received now, read only: per material, per piece, sent,
   used before, used now, used in all, still with the job worker.
3. **Leftovers returned** — optional, closed until opened. Fabric: roll stickers and roll columns. Tags, buttons,
   pins: a quantity only. Each item into its own store (its default store), not always Fabric Warehouse.
4. **Short or damaged** — their challan's count, the reason when we counted less, damaged on arrival.

A Stitching or Complete order never shows tags or pins as the thing to receive; they show only in 2 and 3.

## Part C — Stock

1. On receipt, the job worker's stock of each material goes down by **all pieces received × BOM quantity**, including
   pieces that later fail QC. Pieces back from rework use nothing again.
2. Cancelling a receipt reverses its stock entries (material used, leftovers back).
3. What came back waits in **To inspect**. Passed complete garments go to Final QC and Packing; passed part-processed
   pieces go to the next process on the route (ours or outside); processed fabric goes to stock.

## Part D — Settle, once, when the order closes

- Short = sent − used − returned. Allowed = used × wastage %. Chargeable = short − allowed, never below zero.
- The screen shows the calculation and asks for a reason before the debit note is raised.
- The job worker's bill = passed pieces × rate, less the debit note (see Question 2).

## Part E — Alerts

Overdue orders and material near one year since it went out (a customer's from the day they sent it) are there
today; they also show on the order and the MO's Job work tab.

## Part F — Old orders

A list of open orders with no *What must come back*. Nothing is guessed; the owner fills each in.

## Tests that must pass (test copy, rolled back)

1. Send 3,600 m at 1.42 m a shirt. Receive 500, then 1,820 shirts: used 3,294.4 m. Return 200 m: short 105.6 m. At
   2% allowed wastage: allowed 65.9 m, chargeable 39.7 m.
2. 20 of those shirts fail QC: material used does not change; the bill covers only passed pieces.
3. A Stitching order never shows tags or pins as the main item to receive.
4. Washing: send 500 pieces, receive 480: 20 show as still out.

## Questions for the owner (these change what is built)

1. **Does 1.42 m already include wastage?** Today the BOM's quantity includes its waste %, and that is all a job
   worker is allowed (decision of 30 Dec). If 1.42 m includes waste, a further 2% allows waste twice. Proposal: the
   order's wastage % starts at 0 when the BOM line already carries waste, and can be raised per order.
2. **B-grade and our-fault rejects.** Today the bill pays passed and B-grade pieces (B-grade billed separately), and
   rejects the job worker is not to blame for. "Passed pieces × rate" would stop paying both. Keep them paid?
3. **Settle only at close.** Today a debit note can be raised any time after a receipt. Settling once at close means
   no debit note until then. Confirm.

## Order of work

A (type, two lists, wastage, order first) → B and C together (the Receive screen and its stock) → D → F → E.
Each part: its check first (rolled back on the test copy), then the build, then the owner tests on localhost.

## Owner's answers and changes (2 Jan 2027) — plan approved with these

- **Wastage** starts at 0 when the BOM line already carries waste. Tests: 0% → 105.6 m chargeable; 2% on a BOM line
  without waste → 39.7 m.
- **Payment**: keep today's rule for B-grade and for rejects that are not the job worker's fault; never pay for rejects
  that are their fault.
- **Settle** material shortage only at close. Bills per receipt are allowed; the final bill waits until the order is
  settled. An order may close with pieces still due, with a reason.
- **Settle has three parts, nothing charged twice**: (a) material short, the formula above; (b) pieces spoiled by the
  job worker: pieces × material value; (c) pieces lost in Stitching or a Piece process: pieces × (material value + cost
  of the work already done). The customer's declared value for their material. A debit raised at QC for (b) is reused,
  and the screen says so.
- **Short against their challan** stays in Still due until found or the order closes; never charged separately.
- **Damaged on arrival** counts as received, goes to To inspect marked damaged, and counts in material used.
- **Stitching may return another size** than sent, with a note, when the total matches; the pieces move to an existing
  bundle of the new size. Never more pieces than were sent.
- **Part F is finished before Part B goes live.** Part B is not built until the corrected mock-up is approved.
- Extra tests: 20 shirts spoiled by the job worker → 28.4 m of fabric plus trims charged once; Washing closed with 20
  pieces lost → 20 pieces charged once; a customer's fabric leftovers stay the customer's stock, at their value.

## Part A, step by step

- **A1 (done, test copy only)**: migration `20270102150000_job_work_type_and_outputs` — `JobWorkType` on the order,
  `job_work_order_outputs` ("What must come back": item, or MO line colour and size, with quantity), and
  `allowedWastagePct` on each material sent. Not on live.
- **A2**: new MO requests fill the type (complete outsource → Complete garment; an outside Stitching process →
  Stitching; other outside processes → Piece process), what must come back from the MO's lines, and each material's
  wastage % (0 when the BOM line carries waste).
- **A3**: the order page shows the type and both lists; wastage % changed from Edit request.
- **A4**: a send from Inventory with no MO: the order is made and confirmed first (with its Service PO), then the challan.
