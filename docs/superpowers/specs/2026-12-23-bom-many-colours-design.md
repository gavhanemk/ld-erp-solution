# BOM window: edit the style, many colours, separate colour BOMs — design

Owner's request, 23 Dec 2026; owner approved this design ("ok") the same day.

## Why

The BOM window has to work for styles with 50–60+ colours, and making one colour different must not be a hidden
trick. Today:

- the style cannot be edited from the BOM without closing it;
- a BOM with more than 60 colours does not save (server limit);
- every colour-wise material lists a row per colour, with no search or filter, so a 60-colour BOM is very long;
- separate BOMs per colour work (tick only those colours; approving one moves its colours off the older approved
  BOM, so two approved BOMs never cover the same colour; orders pick each colour's BOM), but nothing on the screen
  shows a colour is already on another BOM, and there is no clear way to start one.

## Industry practice (answer to the owner)

One style BOM: common materials for every colour, and colour-wise materials (fabric, thread, buttons, labels) for
each colour. That is what the ERP does. A separate BOM is the exception, for colours made differently (a printed or
embroidered colourway with other steps or trims).

## Goals

1. Edit the style from the BOM window without losing the BOM's progress.
2. A BOM for 61+ colours saves, and the screen stays usable at that size.
3. A colour's separate BOM is visible and easy to start.
4. Base size explained on the screen.

## Non-goals and constraints

- Keep every existing rule as it is: approve-time colour split, which BOM an order line takes, versions, costing,
  price by colour, quantities by size, copy windows.
- No change to live data. No migration expected for parts 1, 2 and 4. Part 3 is expected to need none either: it
  reads existing BOMs.
- Colours added to the style from the BOM window arrive **unticked**: the user picks (owner's rule: never pre-tick).

## Approaches considered

- **A. Keep one BOM, make it scale, and make separate BOMs visible (chosen).** Builds on what works: the data model
  already supports both ways.
- B. A colour × material matrix screen (colours as columns). Common in big PLM systems, but a new screen, and it
  breaks down at 60 columns on a laptop. Not chosen.
- C. Force one BOM per colour. Goes against the owner's working way (one BOM per style) and multiplies work for
  60-colour styles. Not chosen.

## Design, in four parts (built and shown one at a time)

1. **Edit style.** A button beside the Style box opens the Style form on top of the BOM (the same stacked-form way
   "+ New item" works). On save the BOM reloads its style, colours and sizes. The BOM's ticked colours, materials
   and costing stay as they were. New colours show unticked.
2. **Many colours.**
   - Lift the 60-colour limit.
   - Above a handful of colours, the colours read "61 colours · 61 on this BOM" with a **Choose colours** picker
     (search, select all, clear) instead of 61 chips.
   - A colour-wise material gets **Find a colour**, **Show only missing** and a scrolling box.
   - The Material per piece panel and the costing and pricing tables show a range plus **Show all**.
3. **Separate BOM for a colour.**
   - Colour chips, and the Styles list's colour table, say "on v1.0" when a colour is on another BOM.
   - **Make a separate BOM for these colours** starts a new BOM copied from this one, for only the colours picked
     (the existing copy logic).
   - The approve-time split stays as it is.
4. **Base size.** Clearer help under the box: "Quantities below are for this size; set other sizes with *Quantities
   by size* on a line." No logic change.

## Left to the builder

Exact thresholds ("a handful" of colours), wording of buttons, and where the new controls sit, matching the BOM
window's existing look.
