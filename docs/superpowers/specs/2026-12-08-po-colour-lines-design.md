# Purchase Order: a fabric with colours is one line

8 December 2026. Asked for by the owner with a mockup and a written spec the
same day; the open points were settled in conversation (marked *owner*), the
rest are Claude's calls (marked *Claude's call*).

## Why

Today a fabric bought in colours shows on the PO form as a heading row plus
one numbered row per colour (1 heading, 2 RED, 3 BLUE, 4 WHITE). The owner
wants it to read the way the order is thought about: **line 1 is the fabric**,
its colours are a breakdown inside line 1, and the next item is line 2. The
printed PO and the PO view should read the same way.

## Goals

- A fabric (any item made in colours / sizes) is **one numbered line**. Its
  colours sit inside it with no numbers of their own.
- Inside the line:
  - **Colour chips**: the colours this item is made in. Picked ones are
    filled chips; the rest are dashed "+ COLOUR" chips showing the last rate
    paid for that colour ("last ₹122.00" / "never ordered"). After 15 colours
    a search box filters the chips. "+ New colour" stays at the end and still
    adds to Masters → Parameters and the item first (*owner*, 7 and 8 Dec).
  - A **Colour breakdown** table: Colour (tag + variant code) | Size (only
    when the item has sizes, *owner*) | Style no. | Description (optional,
    per colour, *owner*) | Qty (+ unit) | Rate (+ "Last X · View history") |
    Amount. When the order type is "With discount at item level", Discount
    and Net price columns join it, as on plain rows today (*Claude's call*).
  - A **Line total** row: colour count, total qty (only when every colour is
    in the same unit), average rate (total amount ÷ total qty), total amount.
  - **"Same rate for all colours"**: a switch, one rate box and Apply. Apply
    writes that rate into every colour row; each stays editable afterwards.
  - **Tax % and Exempt once per line**, applied to every colour row of it.
  - A **line note** (the line description), printed under the fabric name
    (*owner*).
  - A **summary** in the line's right column: total amount, "total qty ·
    N colours", and a chip "RED 150 · BLUE 200 · WHITE 100".
- Items without colours stay a single row, unchanged.
- Under the table: **"X items · Y PO lines when printed · Sub-total ₹…"**.
- The **printed PO** and the **PO view** group colour rows under their
  fabric: fabric name (and line note), its colour rows, then a subtotal.
- Keep the existing look: colours, inputs, borders, spacing.

## Layout (from the owner's mockup, 8 Dec)

A fabric line spans the table in two parts. On the left: Category / Sub and
Item code / Item name (as on a plain row), then the chips, then the "Colour
breakdown" heading with the same-rate switch at its right, the breakdown
table with its Line total row, and the line-note box under it. On the right,
in a narrow column: the summary (total amount; "qty · N colours"; the colour
chip), and under it Tax % with Exempt ("applies to all colours"). A plain
item keeps its one row: Item boxes, then Style no. / description, Qty, Rate,
Amount and Tax % with Exempt, as today.

## Settled after the builder check (*Claude's call* unless marked)

- **Sizes and other parameters.** One chip row per parameter the item is
  made in: "Colours", and "Sizes" only when it has sizes (*owner*); a
  size-only item shows only size chips; a third parameter (Width) gets its
  own chip row too. Each breakdown row is one variant, as today.
- **Ticking never refills old gaps.** Ticking a colour adds that colour with
  each size already ticked; ticking a size adds it with each colour already
  ticked. Reopening a PO only shows what it holds: a PO with RED-S and
  BLUE-M stays exactly those two rows until something is ticked, and then
  only the new combinations are added.
- **Last rate on a chip** is the most recent rate paid for any variant with
  that value (any RED, whatever its size); "never ordered" when none.
- **Same colour twice** (two indents for FAB-011/RED): both rows stay, each
  with its indent number, because each answers its own indent. The chip
  counts one colour. Unticking it removes both, after a confirm that names
  the indents.
- **Numbering on paper** matches the form: the fabric line has the S.No.;
  its colour rows have none. "Y PO lines when printed" counts saved rows
  (each colour one), e.g. "2 items · 4 PO lines when printed".
- **API, read side.** A PO's lines come back with their item's
  `parentItemId` and the parent's code and name, so the PO view and the print
  can group them. Saving changes only by `lineNote`.
- **Receipts.** No per-colour guard is needed: an order with any goods
  received cannot be edited at all today (`PO_HAS_RECEIPTS`).
- **PO view** is the "Item details" panel on the order list (desktop and
  phone).

## Non-goals

- No change to how anything is priced, taxed, saved, received or stocked.
  Every colour is still its own saved order line on its own variant item
  (FAB-011/RED…), so GRN, stock, last-rate lookups and bills see exactly
  what they see today.
- Purchase Enquiry keeps its current layout (it can follow later if wanted).
- The phone layout keeps its cards; a fabric becomes one card with its
  colour rows inside (*Claude's call*), nothing more.

## Anti-goals

- A total that differs from what is saved, by even a paisa.
- Losing a line note or a colour's figures when colours are added or removed.
- Line numbers that change when a PO is reopened, edited or added to.

## Data

**Grouping is derived, not stored** (*owner*). A colour row belongs to the
line of its item's parent (`items.parentItemId`). This works only because
**one PO cannot carry the same fabric twice**, a rule the form already
enforces; the place it is enforced gets a comment saying grouping depends
on it (*owner*).

**Order and line numbers** (*owner*): lines are ordered by the position of
each group's first row. On reopening, rows are read in `sortOrder`; a colour
row joins its fabric's group, which sits where the first of its rows was.
A colour row that arrives later (from an indent, or a colour added) is placed
with its group, not at the bottom. On save, each group's rows are written
together, so `sortOrder` keeps the order shown.

**One new column**: `purchase_order_lines."lineNote"` (nullable `TEXT`).
Named in the camelCase every other column of this table uses (*Claude's
call*; the owner wrote `line_note`). The same note is saved on **every**
colour row of the line, so removing any colour cannot lose it; it is read
from any row of the group (*owner*). A plain item's row leaves it empty; its
own Description is unchanged. The migration only adds the column: nothing
existing is changed, and nothing else reads it.

```sql
ALTER TABLE "purchase_order_lines" ADD COLUMN "lineNote" TEXT;
```

The API accepts `lineNote` on each line of a PO create / update and returns
it, and returns each line's item `parentItemId` with the parent's code and
name (read only). Nothing else in the API changes.

## Behaviour

- **Picking a fabric** makes the row a line with its chips; nothing is
  ticked yet, so it has no colour rows.
- **Ticking a chip** adds that colour's row: qty 0, and the line's rate when
  "Same rate for all colours" is on (otherwise empty, as rates are typed on
  this form). A colour the item is not made in yet is made on the item first,
  as today.
- **Unticking a chip** removes that colour's row(s). An order with goods
  received cannot be edited at all, so there is nothing received to lose.
- **Tax % / Exempt** on the line set `gstRate` on all its rows. An old PO
  whose colour rows have different rates shows "Mixed" until a rate is set.
- **Removing the line** removes all its colour rows.
- **Copying a line** copies a plain row as today; a fabric line is not copied
  (its item may be on the PO once).
- **Select from indent / sample**: a colour row for a fabric already on the
  PO joins that line; otherwise it starts a new line with that colour ticked.
- **Old saved POs** regroup on their own when opened, viewed or printed:
  nothing is migrated. Checked against one existing live PO, read-only,
  before the work is called finished (*owner*).
- **Keyboard**: every box keeps Enter-to-next and Ctrl+S; Alt+A adds a line,
  Alt+Delete removes the line the focus is in.

## Approaches considered

1. **Derive the grouping from the parent item** (chosen, *owner*): no
   schema change for grouping, nothing for GRN / stock to learn, works on
   every PO already saved. Depends on "one fabric once per PO".
2. **Store `group_id` and `line_no` on each row** (the owner's first
   wording): explicit, but a live migration, a back-fill of every saved PO,
   and two columns that must be kept in step with what the parent item
   already says.
3. **A parent row in `purchase_order_lines`** for the fabric: would give the
   line note a natural home, but GRN, stock, bills and every report would
   have to learn to skip a row with no stock. Rejected.

The line note needed a home either way: one nullable column (*owner*, over
dropping the per-colour description).

## Build order

1. Migration + API (`lineNote` in and out), on the test copy only.
2. The form: one numbered line per fabric, chips, breakdown table, line
   total, same-rate switch, tax once per line, summary, footer; reopening
   regroups.
3. The printed PO and the PO view grouped by fabric with subtotals and the
   line note.
4. Read-only check on one live PO; then the owner reviews before
   "APPROVED FOR LIVE" for the migration.

## Left to the builder

- Exact widths, chip styling, and where the switch sits, within the mockup.
- How last rates for un-picked colours are fetched (one call per colour is
  acceptable up to the search threshold).
