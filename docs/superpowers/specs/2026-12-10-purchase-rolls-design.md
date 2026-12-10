# Purchase rolls — roll / package detail on Receive goods (design)

Date: 10 Dec 2026 · Owner request (pasted task "bring roll/package detail up to Job Work In's level") · Branch: `feat/po-form-rate-gst` (local) in the `LD ERP Receiving` worktree.

## Why

Job Work In already records every roll of a customer's material inside its lot: a roll number, the
customer's barcode, metres, design no. and their lot no. Purchase **Receive goods** stops at the lot.
A store keeper can only give package sizes and a free note, and stickers carry a general code
(PK-0123). The mill wants purchased rolls described just as well. The main reasons are:

- the **shade (dye) lot** matters for cutting, because rolls of different shade lots must not be mixed
  in one lay, so it has to be easy to see which rolls share one;
- the **supplier's own barcode** should scan like ours;
- every roll should have a **number inside its material lot** that never changes and is never reused.

## Goals

1. Every package listed on a purchase receipt for an item whose category has **"Track by package"**
   on is a **roll** with an automatic roll number inside its material lot (01, 02…).
2. Per roll: a **quantity** (every sticker needs one; "Fill the rows" can still split evenly), and,
   all optional, **supplier barcode, design no., supplier's shade lot, note**.
3. **One sticker per roll.** The sticker keeps its **PK code** as the barcode/QR and prints
   **"Lot P015-G042-L001-01-26-27 · Roll 3 of 12"** under it, with design / shade lot in its note.
   Our sticker is printed **even when the roll has a supplier barcode**.
4. Scanning the **PK code, our roll key, or the supplier barcode** finds the roll in Stores, Issue
   and Track & Trace.
5. Editing a receipt **keeps roll numbers**. An added roll gets the next number, and a removed
   roll's number is never given again.
6. Purchase material lots become proper **`Lot`** records (`sourceType 'GRN'`), linked from GRN lines.
7. The **GRN print** and **Goods Receipt History** show the rolls with their lots and shade lots.
8. **Track & Trace** finds a roll and shows its timeline.
9. **Roll details can be filled in or changed at any time**, even after QC or issue: barcode, design
   no., shade lot and note, with who and when recorded. Quantities still change only through the
   receipt.

## Non-goals

- How purchase lot numbers are made stays exactly as it is (`lib/lotNumber.ts`), with no yearly restart.
- Old receipts are not given rolls retroactively. They keep working as they do now (see Rules).
- No roll grid for items whose category has "Track by package" off.
- Marking one particular roll as rejected at QC is not part of this. QC keeps working on quantities
  as today.
- Job Work In's behaviour does not change. One known Job Work gap is left alone: its roll notes never
  print on stickers (`packages.routes.ts` sends a note only for GRN / OPENING packages).

## Anti-goals (a failure even if it "works")

- Any change to old GRNs, flexible receiving (#135: short close, shortage notes), Goods Receipt
  History (#137), bills or returns.
- More typing for the store keeper. Every roll column is optional, and "10 rolls of 100" or "split
  evenly" still works and still produces numbered rolls.
- A slower Receive goods form. The line rows are memoised today and must stay so.
- A second place to describe packages. The roll grid **is** the existing "Enter sizes" window.

## Constraints

- Database change: **additive only, one migration**. Applied to test / demo DBs with `migrate deploy`
  only, never `dev` / `reset` / `db push`. Live gets it **before** the merge and only after the owner
  writes **"APPROVED FOR LIVE"**.
- Local only: no push, PR or merge until the owner asks.
- UI rules: StepInput on number boxes. Keyboard-first: Enter moves to the next box and in the roll
  grid moves down; Ctrl+S saves. Plain words. Theme tokens, no `dark:` variants. Phone-friendly.
- Work in six steps. Show each to the owner and wait for an OK.

## Approaches considered

- **A. A roll list on the receipt, in the "Enter sizes" window (chosen by the owner).** One row per
  roll in a new table under the GRN line, and a `Lot` record per material lot holding the next roll
  number. The existing "Enter sizes" window grows the extra columns. Roll numbers survive edits and
  re-stickering, the supplier barcode is indexed for scanning, and there's one familiar place to type.
- **B. More parallel lists on the GRN line plus a "Lot Configuration" section like Job Work In.** No
  new table, but barcodes in arrays can't be searched quickly, roll numbers are hard to keep through
  edits, and the store keeper gets a second place to type package details. Rejected.
- Also ruled out: roll details stored only on the stickers (`StockPackage`). Stickers are voided and
  made again when a receipt is corrected, so roll numbers would be lost. Also ruled out: sharing Job
  Work's `CustomerGRNRoll` table, which would touch a live, working module.

## Decided by the owner (10 Dec 2026)

- Sticker code: **(B)**, keep PK-0123 and print "Lot … · Roll N of M" under it. The roll key is saved
  and scans.
- Roll grid: **every item with "Track by package" on**. On the test copy that is all raw-material
  categories (fabric, thread, buttons, labels, packing material, trims), not just fabric.
- A roll with a supplier barcode **still gets our sticker printed**.
- Approach **A**.
- **Roll details any time** (owner's answer to the review question): a "Roll details" window for
  barcode / design / shade lot / note, open after QC and after issue, audited.
- Accepted consequence: a purchase lot becomes a `Lot` record, so a sticker's lot number can no longer
  be retyped by hand. This is the same as Job Work lots today (`lotLocked` in `planStickers`).

## The design

### Data (one additive migration)

- **`Lot`** (existing model, reused): rows with `sourceType = 'GRN'`, `sourceId` = the GRN id,
  `lotNumber` = the material lot (e.g. `P015-G042-L001-01-26-27`), `itemId`, `customerId` null, `qty` =
  accepted quantity of that item on the receipt, `rollCount` = live rolls, `nextRollNo` (only goes
  up). No new lot table.
- **`GRNLine.lotId`** → `Lot`, nullable, `ON DELETE SET NULL`, indexed. `batchNumber` stays as it is
  (the lot as text, read by stock ledger, reports and stickers).
- **New `GRNRoll`** (`grn_rolls`): `id`, `lineId` → `GRNLine` (cascade), `rollNo Int`,
  `rollKey String` (indexed), `barcode String?` (the supplier's; indexed, **not unique**, because two
  suppliers can use the same numbers), `qty Decimal(12,3)`, `designNo String?`, `shadeLot String?`,
  `note String?`, `sortOrder Int`, `createdAt`.
- **`StockPackage.grnRollId`** → `GRNRoll`, nullable, `ON DELETE SET NULL`, indexed. A package split
  off a roll keeps its roll (my call: it is still part of that roll).
- **Roll key** = the material lot with the two-digit roll number put before the year part:
  `P015-G042-L001-01` + `-03` + `-26-27` → `P015-G042-L001-01-03-26-27`. It is three digits past 99.
  A new helper `rollKeyOf(materialLot, n)` goes in `lib/lotNumber.ts`, next to `materialLot`, and does
  not change how lots are made.

### Roll numbers (the Job Work rules, `withLots` / `keptLotsOf` / `dropLooseLots` in inventory.routes.ts)

- **New receipt:** each material lot gets a `Lot` row. Its rolls are numbered 1…n across all of that
  item's lines on the receipt (one item split over two stores is one lot; my call), in line order then
  row order. `nextRollNo = n + 1`.
- **Edit:** a roll sent back with its `rollNo` keeps it when the number is below the lot's
  `nextRollNo` and not used twice. Anything else gets `nextRollNo++`. A removed roll's number is never
  handed out again. `rollCount` and `qty` are updated.
- **A receipt from before this change** gets a `Lot` row for its existing material lot (its
  `batchNumber`, unchanged) the first time it is saved with rolls. Numbering starts from 1.
- **Cancel / delete:** follow Job Work. Rolls stay with a cancelled receipt for its history, and a
  `Lot` that no line points to any more is removed.

### Saving (purchase.routes.ts `POST /grn`, `PATCH /grn/:id`, `prepareGrnLines`)

- Each GRN line in the request may carry `rolls: [{ rollNo?, barcode?, qty, designNo?, shadeLot?,
  note? }]` (at most 500 a line). Text is trimmed, and blank becomes null.
- **`packQtys` / `packNotes` keep being written, derived from the rolls.** Stickers, the print, the
  history and the repack logic all read those today and keep working unchanged. Rolls must add up
  under the same rule `packQtys` has now.
- Every sticker made for a tracked purchase line belongs to a numbered roll:
  - rows typed in the window become rolls;
  - a count with an even split ("10 rolls") becomes 10 rolls;
  - when nothing is listed ("1 sticker for all", or the item's own pack rule), the stickers the
    item's rule makes are the rolls, one roll each.
  The mechanism for the last case is the builder's call. Either work out the item rule's split at save
  time (watch `learnPack` in `planStickers`, which must not start "learning" a pack size the store
  keeper never typed), or make the roll rows when the stickers are made.
- **Edit, sizes unchanged, details changed** (barcode / design / shade lot / note): update the roll
  rows, and update the notes of the stickers linked by `grnRollId` (not by code order, as today).
- **Edit, sizes or count changed, on a line with rolls:** re-sticker **per roll** (my call, because
  remaking all 12 stickers when one roll changes means re-labelling 12 rolls):
  - an unchanged roll keeps its sticker;
  - a roll whose size changed gets a new sticker, and its old one is withdrawn;
  - an added roll gets a new sticker;
  - a removed roll's sticker is withdrawn.
  A roll whose sticker has already been issued from, split or moved out **cannot change size or be
  removed** in a correction. Its row is locked in the grid and says why. Its details can still be
  changed through Roll details. This rule only applies to receipts that have rolls.
- **Edit, on a line without rolls** (an old receipt): unchanged. It stays without rolls unless its
  packages are changed in the window. If they are, the line gets its `Lot` row and rolls, and its
  stickers are remade by today's path (`repackGrnStickers` then `autoStickers`). A correction of
  something unrelated (vehicle no., note) never creates rolls.
- Flexible receiving (#135), the corrections rules and number previews are untouched.

### Stickers (stickers.service.ts, package.service.ts, packages.routes.ts, print/packages page)

- `whatCameIn`, GRN branch: for a line with rolls, the sticker sizes are the rolls' quantities in roll
  order. Each sticker's note is built as "Design D-12 · Shade 4471 · torn edge", using only the parts
  given. Each sticker gets its roll's id (`grnRollId`) through `labelGroup` / `createPackages`.
- The supplier barcode is **not** put in `StockPackage.barcode`. That column is unique, and filling it
  marks a sticker as already printed (`printCount: 1`), which would hide it from "Ready to print". It
  lives on the roll and is found through the roll (below).
- Label data (`GET /packages/labels` and the sticker print page): a package with a roll prints
  **"Lot <material lot> · Roll N of M"** under its code, where M is the lot's `rollCount`. The note
  line already prints for GRN stickers.

### Roll details window (owner, 10 Dec 2026)

- A window listing a receipt's rolls (Roll · Qty, read only · Supplier barcode · Design no. · Shade
  lot · Note). It opens from the Goods Receipt list ("…" → Roll details) and from a package's details
  when the package belongs to a roll.
- It works on any receipt with rolls, **including after QC and after issue**. It never touches
  quantities, stock, bills or QC.
- Saving updates the roll rows and the notes of their live stickers (by `grnRollId`). It writes an
  audit-log entry ("Roll details changed", who, when, before/after) that shows in Goods Receipt
  History's activity log and on Track & Trace. Printed stickers are not reprinted automatically;
  "Print again" works as today.
- Permission: the same as correcting a receipt. Under Role access it is the receipt's edit right.

### Stickers changed in the store (my calls)

- **"Change stickers"** (`restickStickers`) on a receipt line with rolls replaces the line's rolls with
  the new sizes. Removed rolls retire their numbers, and the new rolls take the next numbers.
  Details are not carried over and can be filled in through Roll details. This is how fabric received
  as one piece and measured into rolls in the store gets its rolls.
- A **split** keeps its roll. The pieces print "Roll 3 of 12", being parts of roll 3.
- Stickers made **by hand from "No stickers"** for leftover quantity belong to no roll. They print
  without the roll line.

### Scanning (package.service.ts `scanWhere`)

- A scanned or typed value that is not a PK code is also looked up in `GRNRoll`, by `rollKey` or by
  `barcode` (ignoring case). It finds the packages with that `grnRollId`. Every screen that already
  uses `scanWhere` (Stores, Issue) gets this for free.
- If a supplier barcode matches rolls of more than one receipt, the screens' existing "more than one
  package" handling applies. The builder should check that each caller copes with several matches.
- A value of 1–9 digits is read as our PK code first, as now. Only when no sticker has that code is
  it looked up as a supplier barcode (my call; real supplier barcodes are usually 12–13 digits).

### The form (ReceiveGoodsDialog.tsx, PackageSizesDialog.tsx, packages/PackageRows.tsx)

- The **"Enter sizes" window becomes the roll grid** for tracked items. Columns: **Roll** (its number
  once saved, "new" before) · **Supplier barcode** · **Qty** (StepInput) · **Design no.** · **Shade
  lot** · **Note** · remove.
  - The top bar stays: How many · Of what · Each holding · Fill the rows · Paste a packing list.
  - Pasting accepts a plain list of sizes as today, or rows copied from Excel with barcode, size,
    design and shade lot columns.
  - Enter moves down the column.
  - **Fill the rows** fills only the Qty column and keeps barcodes, designs and shade lots already
    typed.
  - Save stays enabled. A row without a quantity is shown inline and scrolled to, never a silently
    disabled button (owner's rule).
  - In a correction, a roll that has already been used is shown locked, with the reason.
  - A summary line under the grid groups shade lots: "Shade lots: 4471 × 6 rolls · 4472 × 4 rolls".
- `PackageRows` is shared with InwardStickers and PackagingEditor. The new columns are switched on by
  a prop, so those two stay as they are.
- On the line, under "Packed as": "10 rolls · 100 mtr each", plus "2 shade lots" when given.
- Reopening a receipt for correction loads its rolls with their numbers.
- The phone layout gets the same window.

### GRN print and Goods Receipt History

- **GRN print** (GoodsReceiptDocument): the receipt lot in the header facts. Per line, its material
  lot and a roll table (Roll · Supplier barcode · Qty · Design · Shade lot) with subtotals per shade
  lot. Lines without rolls print as today.
- **Goods Receipt History** (window, print and `purchaseOrderHistory`): each delivery line lists its
  rolls under it with the same columns. The activity log is unchanged.

### Track & Trace (trace.service.ts, /inventory/trace)

- Search also accepts a PK code, roll key, supplier barcode or lot number. It finds the package and
  its roll.
- A roll's timeline shows:
  - received on the GRN (PO, supplier, lot, roll no., shade lot);
  - stickered and printed;
  - moved, split or merged (`StockPackageMove`);
  - issued (requisition / cutting, through the existing fabric trace where available).
- Job Work rolls are found by the same package search (my call: it is the same lookup, and nearly
  free).

## Rules that must keep holding

- **Old receipts** (no rolls, no `Lot` rows): open, correct, cancel, delete, print, stickers,
  history, bills and returns all behave exactly as now.
- **Short close, shortage notes, bills, returns:** unchanged. The existing checks
  (`tools/check-flexible-receiving.ts` and the other purchase checks) must still pass.
- Lot numbers are made exactly as now.

## Steps (show each to the owner, wait for OK)

1. Migration + saving and numbering (API only), with an API check script for the test DB.
2. The roll grid in the "Enter sizes" window, desktop and phone.
3. Stickers: one per roll, "Lot … · Roll N of M", notes, Ready to print; per-roll re-stickering on
   correction; "Change stickers" rebuilding rolls.
4. Roll details window (any time, audited).
5. Scanning: roll key and supplier barcode in Stores and Issue.
6. GRN print and Goods Receipt History.
7. Track & Trace: find a roll, and its timeline.

## Left to the builder

- How the "item rule" rolls are made (see Saving).
- Exact paste format detection (tab-separated columns vs a plain size list).
- Grid layout at phone width; whether the roll key shows in the grid.
- Names of helpers and where the roll logic lives (a `purchaseRolls.service.ts` is suggested).

### Calls I made (the owner can correct)

- One lot per item per receipt, even across two stores (as `materialLots` already does); rolls
  numbered across it.
- A split package keeps its roll.
- Supplier barcode kept on the roll, not on the sticker.
- Shade lots shown as a summary line, not colour bands (plain UI).
- Old receipts are not given rolls retroactively.
- Track & Trace's new package search also finds Job Work rolls.
- Every roll needs a quantity (a sticker needs one). "Fill the rows" splits evenly and keeps the other
  columns.
- Corrections re-sticker per roll. A roll already issued from, split or moved can't change size or be
  removed.
- An old receipt gets rolls only when its packages are changed. An unrelated correction never adds
  them.
- "Change stickers" on a line with rolls replaces its rolls, and the numbers continue. Hand-made
  stickers for leftovers have no roll.
- A short number scans as our PK code first, and as a supplier barcode only when no sticker matches.
