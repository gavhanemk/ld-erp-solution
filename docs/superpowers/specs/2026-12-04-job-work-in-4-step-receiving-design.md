# Job Work In: receiving in 4 steps, a Transport master, and system lots

4 December 2026. Decided with the owner in conversation the same day.

## Why

The Job Work In window (`CustomerMaterialDialog`) asks for everything on one
long page, and the roll-by-roll list under each line asks for the customer's
own barcode, metres, design and lot, which the store does not have at the
gate. The owner wants receiving to run as four clear steps, with the
transporter picked from a master. Each colour line should get **our own lot
number**, unique across the system, so the material can be tracked by that
one number from receipt onwards. Metres per roll are measured later in the
store, not at receiving.

## Goals

1. The window runs as four steps: **1 Customer Details → 2 Inward Details →
   3 Item Details → 4 Lot Configuration**.
2. A **Transport** master under Masters. A searchable dropdown (SmartSelect)
   for Transport on step 2.
3. A system-wide **Lots** table. Each colour line of a receipt gets one lot,
   with an automatic lot number (`JWLOT-2627-00012`), a number of rolls and a
   tracking unit.
4. The customer's barcode is gone from the form. So is the roll-by-roll list.

## Non-goals

- Using the Transport master on other documents: sales invoice, delivery
  challan, job-work challan, customer return, purchase return. They keep
  their typed transporter for now.
- Issuing lots from purchase GRNs, production or opening stock. The table is
  built so they can later; only Job Work In issues lots in this round.
- Entering metres per roll at receiving. The store measures and splits later,
  as today.
- Changing the Excel import of customer receipts (its roll and barcode
  columns stay as they are). The import does get lots, because it saves
  through the same code (see "Lots" below).
- Renaming the Warehouses master. "Location" is the label on this form only.

## Anti-goals (a failure even if it works)

- Two lots with the same number, or a lot number given out twice.
- A lot number changing after it has been written on the rolls: across draft
  re-saves, hand-over, QC, approval, or "Cancel & correct".
- Old receipts losing what they recorded: barcodes, rolls, markings, typed
  transporter names.
- Stock, QC or approval behaving differently from today.

## Approaches considered (where the lot lives)

- **A. Lot fields on the receipt line.** Lot number, roll count and tracking
  unit as columns on `CustomerGRNLine`. This is the smallest change, but every
  future document that issues lots would repeat the fields.
- **B. A separate Lots table (chosen by the owner).** One record per lot:
  number, item, quantity, rolls, tracking unit, and the document that made it.
  The receipt line points to its lot. There is one place to look up any lot
  later, whichever document made it. It is more work now.

## The four sections

**One page, not a wizard (owner, 4 Dec 2026).** A step-by-step version with
Next/Back was built first and turned down the same day. The four parts are
numbered sections ("1 · Customer Details" … "4 · Lot Configuration"), all
on one page that scrolls, inside the existing window with the same header
and footer. Wherever this document says "step 1–4" below, read "section".
The stepper, Next/Back and the per-step checks are gone. Save draft and
Hand over check the whole form, as before, and the error box scrolls into
view.

| Step | Title | Fields |
|---|---|---|
| 1 | Customer Details | Customer *, Against order, Customer challan no., Challan date, Customer bill no., Bill date |
| 2 | Inward Details | Location * (the store, from the Warehouses master), Received on, Gate entry (G.E.) no., G.E. date, Vehicle number, Transport (dropdown from the Transport master), Notes |
| 3 | Item Details | Per line: Category, Sub-category, Item, then colour or parameter rows as today; Challan qty, Received qty, UOM, Short / excess, Rate on challan |
| 4 | Lot Configuration | Per colour line (per plain-item line): Item · colour, Received qty (read only), Number of rolls, Tracking unit, Lot no. (automatic, read only) |

Details:

- **"Inward Details"** replaces "Arrival". This name is the builder's call,
  chosen as the usual term in Indian ERPs. It is easy to change.
- **UOM (step 3)** shows the item's own unit from the Units of Measure
  master, read only. Stock is kept in that unit, and picking another unit
  would need a conversion.
- **Rate on challan** is entered once, on step 3. Step 4 does not repeat it.
- The **"Lot / marking"** column and its help text are removed. The owner
  dropped the customer's own lot, so our LOT number is the only lot.
- The **roll button** (ScanBarcode icon) and `CustomerRollsEditor` are no
  longer used on this form. Copy and remove stay.
- **Tracking unit** is a dropdown of the Units of Measure master. It starts
  on the unit named "Roll" when the master has one.
- **Lot no.** on step 4 reads "Issued on save" until the receipt has been
  saved once. After that it shows the number.
- **Next** checks the step being left, with the same messages the form uses
  today:
  - Step 1 needs a customer.
  - Step 2 needs a location.
  - Step 3 runs today's line checks: a colour is picked, each item appears
    once, at least one line has a quantity, and every line has a challan qty.
  - Step 4 asks for the number of rolls (a whole number, more than 0) and a
    tracking unit on every line, but only when handing over for QC.
- **Save draft** works from any step. It runs the same check a draft runs
  today (`problem()`: customer, location, at least one line with a quantity
  and its challan qty), and a failing check jumps to its step. A new receipt
  therefore can't be saved as a draft before step 3 is filled in. That is
  accepted. **Hand over for QC** (and "Save — waiting for QC") is available
  on step 4. It runs every step's checks, including step 4's, and a failing
  check jumps to its step.
- **Hand-over is also enforced on the server** *(builder's call)*: both
  `PATCH /customer-grn/:id` with `SUBMIT` and `POST /customer-grn/:id/submit`
  refuse a receipt where a line has no number of rolls or no tracking unit.
  The list page's "Hand over" button calls `/submit` directly, so it would
  otherwise skip step 4. It shows the server's message, which says which
  line and tells the user to open the receipt and fill step 4. The import,
  which makes receipts `INSPECTED` without a hand-over, is not affected.
- An existing receipt opens on step 1.
- The header's subtitle and the footer's hint stay as they are.

## Transport master

- Model `Transporter`: code (unique), name, GSTIN / transporter ID (used on
  e-way bills), phone, contact person, notes, active, created/updated. It
  follows the Brokers master: an API resource in `master.routes.ts` and a
  page under `masters/transporters` with list, add, edit, deactivate and
  delete (as #115 did for other masters), plus the same permission module as
  the other masters. It is added to the Masters menu.
- The receipt gets `transporterId` (optional, linked to the master). The old
  `transporter` text column stays, so old receipts keep the name typed on
  them. A new receipt saves the link, and also copies the name into
  `transporter`, so the print, the list and the Excel export keep working
  unchanged.
- On step 2, the dropdown uses SmartSelect's `onCreate`: typing a name that
  isn't in the master offers to add it there and then. This matches how
  other masters are added inline. *Builder's call; drop it if inline add is
  not used elsewhere.*
- When a draft is opened again: if it has `transporterId`, the dropdown shows
  that transporter. If it has only old text, the text is shown as the
  current choice until a transporter is picked.

## Lots

### Model

```
Lot
  id
  lotNumber      unique                    JWLOT-2627-00012
  itemId         → Item                    the colour (variant) or plain item
  qty            Decimal(10,3)             received qty of the line it came in on
  rollCount      Int?                      number of rolls / packs
  trackingUomId  → UOM, optional           e.g. Roll
  sourceType     String                    'CUSTOMER_GRN' for now
  sourceId       String                    the receipt
  customerId     → Customer, optional      whose material (job work)
  createdAt, createdById
  @@index([sourceType, sourceId]), @@index([itemId])

CustomerGRNLine.lotId  → Lot, optional, indexed (not unique)
```

`lotId` is optional only so that old receipts, which have no lot, still
load. Every line saved from now on has one. It is not unique because, after
Cancel & correct, the cancelled original's line and the corrected copy's
line both point to the same lot (see below).

### Numbering

- A new number series with docType and prefix `JWLOT`, padding 5
  (JWLOT-2627-00001). *(5 Dec 2026: docType `LOT` is already the purchase
  receipts' lot count, `P015-G042-L001-26-27`, on branch
  `feat/auto-lot-numbers`, so Job Work In lots run on a series of their own.)*
  It is added in `seed-core.ts` and, for the live company, by a migration that
  inserts the series row (as earlier docTypes were added). It shows up in
  Settings → Company → Document numbering as "Lot number (Job Work In)".
  `JWLOT` is added to `SERIES_TABLES` (`apps/api/src/lib/numberSeries.ts:44`)
  as `[['customerGRN', 'lotNo']]`, so the settings check of "next number" against
  numbers already used works for it too.
- **Receipt lot + material number (owner, 5 Dec 2026).** The receipt takes
  one number from the series on its first save, `JWLOT-2627-00001`, kept on
  `CustomerGRN.lotNo`. Each material on it is an inventory lot under that,
  numbered in the order it is first saved: `JWLOT-2627-00001-01`, `-02`
  (`Lot.lotNumber`). `CustomerGRN.lotSeq` is the last material number given,
  so a material taken off a draft never gives its number to another. The
  counter moves once per receipt. One line per item per receipt stays.
- Each roll has `rollNo` (its number in its material's lot) and `rollKey`
  (`JWLOT-2627-00001-02-03`). The lot keeps `nextRollNo`, which only goes up:
  a roll taken off never gives its key to another, one added gets the next.
- Cancel & correct: the copy carries the original's receipt lot and lotSeq,
  and its materials keep their lots and rolls their keys.
- Numbers are taken with `nextDocumentNumber(tx, 'JWLOT', receiptDate)` inside
  the same transaction that saves the receipt. **They are never stepped back
  or reused.** A lot deleted with a draft leaves a gap, and that is accepted.
  `lotNumber` is unique in the database as a backstop.

### One lot per colour per receipt (owner, 4 Dec 2026)

One item + one colour/parameter combination = one receipt line = one lot per
receipt. Today's rule that a receipt holds each item (each variant) once
stays. If one consignment brings two shades of the same colour, they go on
two receipts, or the store separates them later.

### Life of a lot

- **First save (draft or hand-over), from the form or the import:** each line
  gets a new lot. `qty` is set to the received qty, `rollCount` and
  `trackingUomId` come from step 4, and the source is this receipt.
- **Re-saving a draft, or one waiting for QC:** saving still replaces the
  receipt's lines. Lots, though, are matched by item: a receipt holds each
  item once, and the server enforces that. A line whose item had a lot keeps
  that lot, updated with the new qty, rolls and unit. A new item gets a new
  lot. The lot of an item no longer on the receipt is deleted, and its number
  is not reused.
- **Deleting a draft, or a row of it** (the existing delete routes): a lot
  is deleted only when no receipt line points to it any more. If its
  `sourceId` was the deleted receipt but a cancelled original still points
  to it, `sourceId` moves back to that original.
- **QC and approval:** no change to the lot. Stickers for a Job Work In
  receipt take their `lotNo` from the stock ledger's `batchNumber`
  (`stickers.service.ts:264-288`), which posting fills from the line
  (`customerGrn.service.ts:83`). So on posting, **the ledger's
  `batchNumber` for a line with a lot is its lot number** *(builder's
  call)*. The line's own `batchNumber` (from the import) stays on the line.
  That puts the lot on the stock ledger rows as well as on the stickers.
  Job-work challans already copy the sticker's lot, and splitting a package
  already copies `lotNo` (`package.service.ts:598`), so the lot follows the
  rolls out. A line without metres per roll keeps today's sticker behaviour
  (stickers by the item's own setting, split into rolls in the store).
- **Lot locked on stickers** *(builder's call, from the anti-goal "never
  changes")*: a package whose `lotNo` is a system lot number (it exists in
  `Lot`) can't have its lot edited in PackageCard or InwardStickers.
  Packages with any other lot stay editable, as today.
- **Cancel & correct:** the corrected copy's lines point to the original's
  lots (same numbers, `sourceId` moved to the copy), because the rolls are
  already labelled with them. The cancelled original's lines keep pointing
  to the same lots, so its print and history still show them. Cancelling
  without correcting leaves the lots pointing at the cancelled receipt.

### Old receipts

Receipts saved before this change keep their rolls, barcodes and markings,
untouched in the database. The approval path for them is unchanged:
`withCustomerRolls` still uses their roll list. They have no lot, and the
form shows "—" for their Lot no. Opening an old draft in the new form and
saving it gives it lots, and its markings are kept as they were.

**Roll lists already on a receipt.** Old receipts, imported receipts (the
import makes a roll per barcode row) and corrected copies (which copy the
rolls) can have a roll list. Saving a receipt replaces its lines and their
rolls (`inventory.routes.ts:3922-3929`), so the form keeps the roll list it
loaded and sends it back unchanged. On step 4, a line with a roll list shows
"N rolls listed · total" under it, read only. The server refuses a save
where listed metres don't add up to the received qty
(`inventory.schemas.ts:503`). So if the received qty is changed and they no
longer agree, step 4 says so and offers **"Clear the roll list"**. The user
removes it knowingly, and stickers then follow the line as for a new
receipt. *(Builder's call.)*

## Other screens touched

- **QC window (`CustomerGrnQcDialog`):** shows the lot number and the roll
  count on each line, where it showed markings (it shows markings only for
  old receipts that have no lot).
- **Job Work In list (`customer-material/page.tsx`):** the "Their Markings"
  column and its Excel column become **Lot no.** For old receipts without a
  lot, the old marking shows there instead. Search covers the lot number.
- **Receipt print (`/customer-grn/:id/print`):** shows Lot no., rolls and
  tracking unit per line. The transporter name is printed as now.
- **GET `/customer-grn/:id`:** returns each line's lot (number, rollCount,
  tracking unit) and the receipt's `transporterId`.

## Delivery: small steps, each reviewed by the owner

1. Stepper and renames on the existing fields: steps 1–3 as above, UOM
   shown, Lot / marking column and roll button removed. No database change.
2. Transport master: model, API, Masters page, and the dropdown on step 2.
3. Lots: model, LOT series, step 4, the save and re-save rules, cancel &
   correct, stickers carrying the lot.
4. QC window, list, print and Excel export showing the lot.

The owner reviews after each step before the next is started.

## Left to the builder

- Stepper look and spacing, within the app's existing design rules
  (`docs/02-design-rules.md`).
- The exact wording of check messages, in the form's existing voice.
- The Transporter master's page layout, copied from Brokers.
- Migration names and order.
