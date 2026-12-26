# Opening Stock: one count sheet for raw materials — design

Owner, 26 Dec 2026: "Make Opening Stock faster" (12 points), "keep UI structured, professional, elegant, clean and materials should get added properly in inventory". Design approved with "ok", including point 9 as proposed (blocked by default; "Add more to it" with a reason allowed).

## Why

Opening stock for raw materials is entered one material at a time, blank and 0 both vanish, there is no last rate, 14L and 18L share one rate, keys and paste do not work in the boxes, and the draft lives only on one computer. With a few hundred stock codes to count before go-live, that is slow and easy to lose.

## What exists and stays

- **Import from Excel** (blank templates per kind, checked rows with reasons, new items only after approval) stays as it is.
- **Saving** stays exactly as it is: the same entry check and the same posting (stock ledger OPENING rows, OPLOT lots, stickers, opening lines). Stock lands in inventory the way it does today.
- **Saved entries** are never changed; corrections and reversals stay with the existing correction request.
- **Finished goods, semi-finished and fixed assets** keep their own entry screens.

## The count sheet (raw materials, "Enter the stock")

```
Load items: [✓ Buttons & Fasteners] [✓ Thread] [ Fabric ] [ All ]    🔍 Add one item…
All 180 · Filled 42 · Empty 138 · Errors 2          42 of 180 entered · ₹1,24,560
Code              Colour  Size  Store        Qty    Unit  Rate             Value
BUTTON BUT-001                                                   Copy rate to all colours
BUT-001/14L-WT    WHITE   14L   Store ▾     6,912   pcs   0.29 last bought  2,004
BUT-001/18L-WT    WHITE   18L   Store ▾       0     pcs   0.31 last bought     0
BUT-001/14L-NY    NAVY    14L   Store ▾       —     pcs   0.32 last bought     —
```

1. **Load items.** Tick one or more categories, or All: every stock code in them comes in, one row each, grouped under its item. A search box adds one item.
2. **Blank and 0.** Blank = not counted, not saved. 0 = counted, none found: saved on the entry as a line of nought (no stock movement, no sticker).
3. **Keys and paste.** Enter and the arrow keys move between boxes, like a spreadsheet. A column pasted from Excel fills down from the box it is pasted in.
4. **Rate.** Filled from the last purchase and marked "last bought"; each size has its own rate; it can be changed.
5. **Copy rate to all colours** of an item, size by size.
6. **Filters** All / Filled / Empty / Errors, "42 of 180 entered" and the total value.
7. **Download sheet** of the items loaded: an Items tab (code, name, colour, size, unit, store, last rate, quantity, rate) and a Fabric rolls tab, one row per roll (code, colour, lot, roll number, metres, rate).
8. **Upload** shows the good rows and the error rows with their reason; the good rows come into the count sheet, and are saved only after Review. A code that is not in Items & Products is an error row: no item is ever made from the sheet.
9. **Already counted.** A stock code that already has opening stock in that store is marked and locked ("Already in Store on OPS-2627-0002"). "Add more to it" with a reason unlocks it (rolls found later); the reason is kept on the line.
10. **Draft on the server.** Kept as it is typed; anyone who may enter opening stock can continue it. The same file cannot be saved twice (its contents are recognised).
11. **Store per row.** The store is chosen for the whole entry and can be changed on any row. A store that does not suit the item is warned about (buttons in Fabric Warehouse; a raw material in a finished-goods store), never refused.
12. **Saved opening stock is not changed.**

Fabric: a fabric row's quantity is its rolls' metres; "Rolls" opens the row's rolls (lot, roll number, metres), each roll its own sticker, as a roll entered today.

## Approaches

1. **One count sheet, a row per stock code (chosen).** Every size has its own rate; filters, counts, keys and paste work across all rows.
2. A colour × size box per item, loaded many at once. More compact for buttons, but filters and pasting across 180 rows are awkward, and a rate per size needs a second grid.
3. Excel only. Fast for some, but the screen stays slow and offers no checking as you type.

## Constraints

- Test copy only until the owner says; live never touched by tests.
- The database addition (draft table, a file's fingerprint on an entry, the "add more" reason on a line) adds only; it is applied to live before release with status → backup → deploy, on the owner's word.
- Plain English on screen; theme tokens, no `dark:`; StepInput on every number box; mobile-friendly.

## Left to the builder

Column widths, the exact warning wording, how many rows show before the table scrolls, and the draft's save interval (about a second after typing stops).
