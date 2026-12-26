# Requisition issue window, sticker window, and stickers at every inward — design

26 Dec 2026. Owner's request, and approval of the requisition design ("go ahead"), same day.

## Why

Store staff find the material requisition window confusing. Issuing a sticker item whose stock has no
sticker fails with a generic message that sends them to another screen. The owner wants:

1. Scan and issue quickly, "like big companies", with every edge case handled.
2. When an item has no sticker, the real reason shown, and a button to make stickers right there, without
   closing the requisition.
3. The sticker window to look professional and structured, like the other windows.
4. On Stickers → Packaging pending: tick several rows (or Select all), then go item by item — how many
   stickers, how much on each, Next — until every ticked item is done.
5. Every inward to open the sticker window; "Later" saves the inward without stickers.

## What is there today (findings)

- **Why issue fails.** An item's category says "issued by sticker" (`ItemCategory.trackPackages`, default
  on). Stock that came in without stickers still gets a typed-quantity box in the window; the server then
  refuses with SCAN_TO_ISSUE (`issueRequisition`, inventory.routes.ts), and the pick list says "put stickers
  on it first in Stickers → Packaging pending" — a dead end, and its link lands on the wrong tab.
- The web decides "stickered" from packages only (`isStickered` = `packN > 0`); the server also counts the
  category rule. That mismatch is the dead end.
- "Scan or select the sticker" is said in 5–6 places; the same job starts four ways; two confirm styles (a
  scan issues at once, sticker by sticker; typed goes through a slip preview), and a third window after.
- A scanned sticker and a typed quantity both end in `issueRequisition`; the slip keeps the requisition's
  number. The per-sticker route (`POST /packages/:id/issue`) adds the sticker checks (status, grade R/Q,
  owner, item, brand share, FIFO with manager override, fixed asset, floor-tracked rolls and receivers).
- Making stickers exists: `InwardStickers` (targets or an inward document via `POST /packages/plan`),
  saving through `POST /packages` (`labelGroup`), permission `inventory.stickers:create`, printing via
  `printLabels`.
- At inward, seven kinds make stickers by themselves at save (`autoStickers`: GRN, STOCK_IN, OPENING,
  CUSTOMER_GRN, JOB_WORK_RETURN, MR_RETURN, SUPPLIER_REPLACEMENT) and then `StickersReady` offers to print.
  "Later" leaves made-but-unprinted stickers (672 on the owner's copy).

## Approaches considered (requisition window)

- **Per-sticker confirm (today):** each scan opens its confirm and issues at once. Safe; ten rolls = ten
  confirms.
- **Scan, then confirm once (chosen):** every scan or pick drops the sticker onto its line with its quantity
  (changeable); nothing is issued until one Review & Issue shows one slip for everything — scanned and typed
  — and one Confirm saves it all in one go. How warehouse systems work; fewest presses.
- Patch only the dead end (keep the window): fixes the error, not the confusion. Rejected by the request.

## Part 1 — the requisition window (build first)

**Look.** The ERP's window (FormFrame) with the Purchase Order's look (`purchase-sheet`: sheet-head,
form-section, sheet-table, sheet-foot), as the PO and the quotation now have.

**Top.**
- Head: the requisition number and status; under it, the department, its order and MO, and the customer.
- The strip of the same MO's other requisitions stays, made compact.
- One row of facts: order, MO, department, from store, raised by, approved by, needed by.
- One progress line in place of the five tiles: "3 of 5 ready · 1 needs stickers · 1 short · 0 issued".

**Tabs.** Issue / Reserve / Indent stay (separate jobs, each with its own save).

**Issue tab.**
- One scan bar at the top (scanner or camera, as today's `Scanner`), with one short help line.
- The lines table is the job. Columns: # · Item · Needed · Issued · To issue now · In store · Action.
- *To issue now* — sticker items: the stickers picked for the line, each a chip "BUT-0042 · 8 pcs" with
  its quantity changeable and an ×; non-sticker items: a quantity box.
- *Action*, one per line, by what the line needs:
  - sticker item with stickers in store → **Pick sticker** (its stickers oldest first; scanning does the
    same);
  - sticker item whose stock has no sticker → the reason in words ("8 pcs in Fabric Warehouse have no
    sticker yet") and **Make stickers**: the sticker window opens over this one, filled in (item, store,
    owner, the stock without a sticker); on Print the stickers are made, the print tab opens, and the
    sticker(s) covering what is owed go straight onto the line;
  - part stickered, part loose → both;
  - short → "Short 2 pcs" and **Buy** (the line on the Indent tab);
  - nothing in store, customer material not arrived, issued in full → said in words, no button.
- A scan or pick is checked at once by a dry run on the server (same rules as the issue): wrong item,
  already issued, withdrawn, held (R/Q), another brand's share, wrong owner, FIFO (older sticker first,
  with the store manager's override and reason, as today). Problems show on the chip / under the scan bar
  at that moment, not at Confirm.
- Quantity from a sticker defaults to what is still owed (never more than the sticker holds); the rest
  stays on the sticker (reprint with the balance after the save, as today).
- Floor-tracked rolls: a "To whom" box on the line when the roll goes on the floor.
- Footer: what will be issued, in words, and **Review & Issue** → the slip for everything → **Confirm &
  Save** → one save. The window stays open with fresh figures; part-used stickers offer "Reprint with
  balance"; cut-off stickers print.
- Issues made meanwhile from a phone still show up (today's polling), and a sticker picked here that was
  issued elsewhere is refused at Confirm with its reason.
- Phone: the same, as cards.

**Server.**
- `GET /inventory/requisitions/:id/fulfil` also says, per line, whether it is issued by sticker (category
  rule or packages present) and, per store, how much is in store without a sticker.
- One issue with stickers and typed quantities together, in one transaction: each sticker through the same
  checks as `POST /packages/:id/issue` (that body becomes a shared function), then the typed lines through
  `issueRequisition`. A preview runs the same and rolls back, returning the slip. A dry run for one sticker
  on one line (for the check at scan time). Repeat-safe with a request id, as today.
- SCAN_TO_ISSUE can no longer be reached from the window (a sticker item never offers a typed box); if the
  server still says it (stock changed), the message names the item and the window offers Make stickers.

**"Issue in stock" for several requisitions** gets the same layout after the single window is approved.

## Part 2 — the sticker window and Packaging pending

- `InwardStickers` in the ERP's window look: head with icon, title "Make stickers", what it is for; the
  item card(s) structured as a form (How many stickers × On each, Lot, Boxes of different sizes, Skip
  item); footer with the buttons.
- Several items: one item at a time — "Item 2 of 5", Back / Next; a list of the items with done / skipped /
  to do, each clickable; the last step's button "Make & print 23 stickers".
- Packaging pending (On the racks, Received on GRNs): a tick box per row, Select all, and "Make stickers
  (n)" opening the window on the ticked rows.
- My call: all the stickers are made at the end in one go (one print tab), so Back works and nothing is
  half made.

## Part 3 — stickers at every inward

- The seven inward kinds stop making stickers by themselves at save. On save the sticker window opens,
  filled in from the inward (`POST /packages/plan`: each item's quantity per sticker, rolls as listed, lots,
  customer barcodes). **Print** makes and prints them; **Later** saves the inward with no stickers, and the
  stock shows on Packaging pending.
- "Print stickers" on a document (`/packages/auto`) stays for printing later.
- Checked before building: anything that relies on the stickers existing right after save (QC by roll,
  purchase rolls, customer barcodes, job-work rolls back) still gets the same stickers, made at Print.
- The stickers already made and waiting in "Ready to print" are left as they are.
- My call: Later asks for no reason.

## Not in scope

FIFO rules, sticker formats, permissions, the Reserve and Indent jobs themselves (only their look follows).

## Order of work

Part 1 → owner tests → Part 2 → owner tests → Part 3 → owner tests. Each on the test system, nothing pushed
until the owner says so.
