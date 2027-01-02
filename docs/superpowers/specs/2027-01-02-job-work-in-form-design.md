# Job Work In form: cleaner layout, Add item below the items, lot numbers before saving

Owner, 2 Jan 2027. Approved ("ok") as proposed in the conversation.

## Intent

The New Job Work In window (Inventory → Job Work → In, `CustomerMaterialDialog.tsx`) should look
professional, clean, well structured and aligned, so the clerk enters a customer's material quickly
and sees up front the numbers that will go on the goods.

## Goals

1. **Item Details is one aligned table.** Every figure sits under its heading. A colour or size line
   sits indented under its item, with the same columns as its item, so the quantities line up. The
   item row shows its lines' totals in the same columns. The totals row lines up under the quantity
   columns, one row per unit.
2. **Add item directly below the last item**, as a full-width row at the end of the table, above
   the totals. Alt+A still adds an item. The Add item button at the top of the section goes.
3. **Lot numbers shown before saving**, where today the screen says "given on save":
   - the receipt's lot (JWLOT-2627-000xx) at the top of Lot Configuration;
   - each material's lot (…-01, -02, one per colour or size line, in line order) in a new
     Lot No. column of Item Details and on its Lot Configuration card;
   - each box's or roll's key (…-01-01) in the package tables.
   A saved receipt shows the numbers it was given. A new material on a saved receipt shows the next
   number under the receipt's lot.
4. **Lot Configuration cards tidied:** one heading line (item and colour, lot, Received, In boxes,
   Balance, status) with "Split received evenly" beside it; narrower, right-aligned quantity boxes;
   the key beside each box.

## Non-goals

- No change to how a receipt is saved, checked, numbered or handed over for QC. The lot preview is
  read only: the numbers are still given on save.
- No change to the item pickers' logic (Category, Sub Category, Item; colour and size chips for an
  item with variants). "Keep logic and forms same as live system" (owner).
- Thread: no code change. On live, Raw Materials → Thread carries the Colour parameter, so a thread
  item comes in by colour exactly as buttons and fabric do. The test copy's demo thread THR-001 was
  made without colours; it gets colour variants on the test copy only, through the app's own
  variant step, so it shows the colour picker as live would.

## Anti-goals

- A preview that is mistaken for a promise. Like the challan number on Send out, the screen says
  the numbers are given on save: if another Job Work In is saved first, this one takes the next.
- Anything that changes the live data or the saved shape of a receipt.

## Constraints

- House rules: every number box a StepInput; Save never silently disabled; theme tokens only, no
  `dark:` variants; plain words; mobile-friendly; the window stays in its FormFrame.
- Lot formats (server, `inventory.routes.ts` `withLots`): receipt lot from the JWLOT series
  (`peekDocumentNumber(prisma, 'JWLOT', date)` reads it without taking it); material lot
  `under(receiptLot, n)`, n counting up from the receipt's `lotSeq`; roll key `under(materialLot, k)`.
  A material the receipt already has keeps its lot and its rolls keep their keys; a new roll on it
  gets the lot's next roll number.

## Approaches

1. **Preview from a read-only endpoint plus the client's own count (chosen).** A new
   `GET /inventory/customer-grns/next-lot?date=` returns the next JWLOT number (as
   `/job-work/next-number` does for challans). The window works out the material lots and keys in
   line order, as the purchase receipt window does with `lotPreviewOf`. Cheap, no writes, same
   pattern as the purchase receipt.
2. Give the lot when the window opens (reserve a number). Rejected: it takes numbers for receipts
   never saved and breaks the "numbers only go up, none wasted" rule the owner set.
3. A server endpoint that works out every line's lot and key from the draft body. Rejected: more
   code for the same result; the client already knows the line order.

## Left to the builder

Exact column widths, spacing and the look of the indented lines, within the house UI rules and the
masters' look.
