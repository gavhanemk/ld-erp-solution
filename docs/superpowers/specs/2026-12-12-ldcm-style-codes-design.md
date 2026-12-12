# LDCM style codes — design

12 Dec 2026. Approved by the owner in conversation (format and old styles chosen by them).

## Why

The owner wants every style to carry our own permanent code, separate from the
buyer's style reference, that follows the style from sampling into production,
is never edited, never duplicated and never reused.

The ERP already gives every style a server-made, locked, unique code
(`EX-SH-2701`: brand, garment, season year, number), and a sample's
development style becomes the production style at handover as the same
record. What changes is the format and how the number is taken.

## Decisions (owner)

- **Format:** `LDCM-` + garment code + season year + running number:
  `LDCM-SH-2701`, `LDCM-SH-2702`, `LDCM-TR-2701`. `LDCM` takes the brand's
  place; the brand stays a field on the style. One run per garment and year,
  across all brands.
- **Existing styles keep their codes.** Only styles made from now on start with
  `LDCM`.

## How (our call)

- **Counter:** one row per garment and year in the existing `number_series`
  table (`docType` `STYLE-<garment>`, `financialYear` = the two-digit year,
  prefix `LDCM-<garment>-`), opened on first use, seeded from the highest
  `LDCM` code already there. A new style locks its row (`SELECT … FOR UPDATE`)
  inside the transaction that saves it, takes the next number, steps past any
  code already on a style, and saves. Two saves at once wait on the lock and
  get consecutive numbers; a save that fails rolls the counter back with it.
- **Never reused:** the counter is never stepped back, so a style deleted for
  good does not give its number away. The unique index on `styles.code` stays
  as the last guard.
- **Where:** Masters → Styles → New style and Sampling → Create development
  style take a code this way. Both code previews read the counter without
  taking a number. A style imported with its own code keeps it.
- **Settings:** the style counters are left out of Settings → Documents &
  numbering, so they cannot be renamed or moved by hand.
- **No migration:** rows in an existing table; nothing to run on live first.

## Not chosen

- Keeping "highest code + 1": a style deleted for good would give its number back.
- A new counter table: needs a live migration; `number_series` already does
  this with a row lock, as purchase-order numbers do.

## Checks

`tools/check-style-codes.cjs` (local `lderp_sampling`): format; the preview
equals the code then given; two styles at once get different, consecutive
numbers; a deleted style's number is not reused; a development style in
sampling gets an `LDCM` code; a given code is kept and moves no counter; the
counters are not in Settings' number series; existing codes are untouched.
`tools/check-phase1-brands.ts` updated: new codes start with `LDCM-`.
