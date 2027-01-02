# Job Work In: arrow keys like a spreadsheet, and the Purchase Order form's layout

Owner, 2 Jan 2027: "make keyboard navigation and data entry experience better; user should be able to move
through cells using up, down, left, right keys; fix the form UI, make it structured like our PO form".
Approved ("ok") as proposed. Builds on `2027-01-02-job-work-in-form-design.md` (same branch).

## Intent

The clerk types a whole receipt without the mouse, and the window reads like the Purchase Order form, so the
team does not relearn a layout between forms.

## Goals

1. **Item Details moves like a spreadsheet** (the app's `data-grid-arrows`, as on the BOM and the opening
   stock count sheet): ↑ ↓ to the same box on the line above or below (colour rows included, a line with no
   box in that column passed over), ← → along the line once the cursor is at the end of what is typed, ↓ past
   the last line adds a line. Enter still goes down a column; a closed dropdown opens on typing or Space.
2. **Lot Configuration boxes walk in order:** ↑ ↓ through a card's box quantities, B-10 ↓ going on to B-11 in
   the block beside; Enter goes to the next box, as now.
3. **One "Receipt Details" card** in the PO's four-column layout (`lg:grid-cols-[1.35fr_1fr_1fr_1fr]`), with
   the PO's icons in the boxes: Customer, Against order, Receipt No, Lot No; Customer challan no., Challan
   date, Customer bill no., Bill date; Location, Received on, Gate entry no., Gate entry date; Vehicle number,
   Transport, Notes. Receipt No and Lot No are read only: a new receipt shows the numbers it would take with
   "Allocated when you save." under them, as the PO shows its PO No.
4. **The PO's look:** the window takes the purchase forms' finish (`purchase-sheet`); section titles without
   numbers (Receipt Details, Item Details, Lot Configuration); the item table in a rounded border with the
   PO's small capital headings and column lines (`sheet-table`); "+ Add item row" under the table as on the PO,
   with "Alt+A, or ↓ past the last line" beside it; the footer buttons the PO's size (`sheet-foot`).
5. **Save buttons in the footer only:** "Hand over for QC" leaves the header.

## Non-goals

- No change to saving, checking, numbering or QC. The numbers shown are read only.
- No change to the Purchase Order or Receive goods windows.
- Fields, pickers and their logic stay as on live.

## Approaches

1. **Reuse what the PO and BOM already use (chosen):** `data-grid-arrows` from the keyboard layer, the
   `purchase-sheet` finish, `sheet-table`, the PO's icon boxes and Add item row button. Same behaviour and
   look as those forms by construction.
2. Write Job Work In its own key handling and styles. Rejected: a second way of doing what the app does
   already; the forms would drift apart.

## Left to the builder

Which icon for each box, within the PO's set; spacing inside the new card.
