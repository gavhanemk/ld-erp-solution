# Receive goods: Lot Configuration like Job Work In (design)

Date: 10 Dec 2026 · Owner request, after trying the roll grid (step 2 of purchase rolls) · Branch `feat/po-form-rate-gst` (local).

## Why

The "Enter sizes" pop-up was confusing. It showed rolls marked "new", with no lot and no keys in sight, and it sat away from the form. Job Work In already works the way the mill thinks:

1. type what was received and how many packages it came in;
2. a **Lot Configuration** section shows each material's lot (buttons …-L004-**01**, thread …-L004-**02**);
3. under each lot there is one row per roll or box, each with its own unique key.

Receive goods should work the same way and look the same: plain and SAB-like.

## Decided by the owner (10 Dec 2026)

- **Receive goods only.** Job Work In stays as it is.
- **Reuse Job Work In's own lot card** (`LotLineCard` in `components/inventory/CustomerLotConfig.tsx`), not a lookalike.
- **The two series stay different.** Purchase lots and keys keep `P015-G042-L004-01-26-27` / `…-01-03-26-27`. Job Work keeps `JWLOT-…`. No numbering changes.

## Approaches

- **A. Reuse `LotLineCard` with options only Receive goods passes (chosen).** Same card, same look, and one fix serves both screens.
- **B. A lookalike card for purchase.** Rejected: two copies drift apart.

## The design

**The shared card** (`LotLineCard`) gains optional props. Job Work In passes none of them, so it renders exactly as today.
- `columns`: extra text columns between Qty and Key. Purchase passes Design no., Shade lot and Note. With extra columns the rows are one full-width table instead of blocks of ten side by side.
- `keyOf(k)`: the key shown for a row that has none yet. On a new receipt that is the previewed key, labelled "confirmed when you save" in the section heading. Without it the card shows "given on save" as now.
- `firstNo`: the number of the first row's mark. An item received into two stores numbers across both: R-01 to R-03 in Store, then R-04 and R-05 in Godown, all in the one lot.
- `toolbar`: a slot next to "Split received evenly", where purchase puts a small "Paste a packing list" link.

**Receive goods** (`ReceiveGoodsDialog.tsx`):
- **What Arrived:** Received qty, then **Packed as**, which is the count plus its unit (Roll / Box…), as today. The count sets how many rows the line's card has. Changing it keeps what was typed; new rows start empty. While nothing has been typed by hand, the rows split what arrived evenly.
- **Lot Configuration section** below What Arrived. Its heading shows the receipt lot, "Receipt lot P015-G042-L004-26-27 · confirmed when you save". Under it there is one card per line with packages, showing:
  - the material lot, Received, In N rolls, Balance, and Matches / Pending;
  - rows R-01…, each with Qty · Design no. · Shade lot · Note · Key;
  - "Split received evenly" and "Paste a packing list";
  - the shade-lot summary underneath.
- **A line with no packages** shows "Stickers by the item's own rule; numbered when saved". This is today's behaviour; the rolls come from the stickers.
- **The "Enter sizes" pop-up, "Edit sizes" and "All the same" go.** `PackageSizesDialog.tsx` is no longer used, so it is removed.
- **Save stays pressable.** A line whose rows don't add up to what was received, or have an empty quantity, is shown in its card and scrolled to (owner's rule).
- **Correcting a receipt** loads the saved rolls with their keys. A used roll's Qty is locked with its reason, as now. New rows show "given on save".
- **The phone layout** gets the same section, and its table scrolls sideways inside the card.

**Unchanged:** the server, the saving rules, roll numbering, stickers, Roll details, scanning, prints, history and Track & Trace. The request still sends `rolls` per line exactly as now.

## Calls I made (owner can correct)

- Mark = row position across the lot (R-01…); the Key carries the real roll number. This is the same as Job Work In.
- In the shared card, `text-amber-600 dark:text-amber-400` becomes the theme's `warn-text` (the html is always "dark", so `dark:` colours leak into the light theme). This makes Job Work In's Balance text readable too, with no other change there.
- "Paste a packing list" is kept for 50-roll deliveries.

## Done when

A store keeper can:
- type the received qty and "3" rolls;
- see Lot …-01 with R-01…R-03, their keys, and Matches;
- type shade lots and save without any pop-up.

A correction shows the saved keys. The browser checks for receiving, rolls, location, numbers and over lines pass, and so do the 128 roll checks and the 72 receiving checks. Job Work In looks the same as before.

## Change, 10 Dec 2026 (owner, after trying it)

- **Design no. and Shade lot are removed everywhere**: the Lot Configuration card, the Roll details window (Note only), the GRN print, Goods Receipt History (window and print) and Track & Trace. The database columns stay; they are simply no longer used.
- **Each box's number shows as "Lot No", right after Box**: Box · Lot No · Qty · Note (P1417-G1359-L1398-01-03-26-27). It is the same number as before, renamed and moved forward. The GRN print, the history and Roll details show it too.
- Job Work In is unchanged; its card still reads Roll · Qty · Key.
