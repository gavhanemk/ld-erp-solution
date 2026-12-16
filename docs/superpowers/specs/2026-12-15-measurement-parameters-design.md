# Measurement Parameters master — design

Date: 15 Dec 2026 · Owner approved: "ok" (15 Dec 2026)

## Why

The owner: "Create a Measurement Parameters Master under Masters so users can
select predefined measurement parameters instead of manually entering them
every time." Today every point on a sample's Measurements part (Chest ½,
Length, Sleeve…) is typed by hand with its tolerance and unit, on every round
of every sample. Nothing is kept for the next one.

## Goals

- A master of measurement points, kept once: name, the garment types it is
  for, default tolerance and unit, and how to measure it.
- On a sample's Measurements part, points are picked from it, and the
  garment type's whole set can be added at once.
- The how-to-measure note is seen beside the point and printed on the quick
  tech pack.

## Non-goals

- No picture or diagram per point (the owner left it for later).
- No per-size target values in the master (grading): targets stay per sample.
- No change to how QC measures or to what a round stores.

## Approaches considered

1. **A master of its own (chosen).** One new table, its Masters page, a
   picker on the sample. Holds every field the owner asked for.
2. **A new list in Masters → Dropdown Lists.** No migration, but a list value
   is only a word: no tolerance, unit or how-to note. Rejected.
3. **Masters → Parameters (item variants).** Those are coded variant values
   (Colour, Size) for stock items; measurement points mixed in would muddle
   both. Rejected.

## Decided

**Masters → Measurement Parameters** (list + form, like Loss Reasons):

- **Name**: required, up to 100 characters (the sample's point box takes
  100), one space between words, unique however it is capitalised.
- **Garment types**: picked from Masters → Dropdown Lists → Garment Type, any
  number; none = all garments.
- **Tolerance ±**: default, 0–100, two decimals; may be empty.
- **Unit**: cm or inch, default cm.
- **How to measure**: text, up to 300 characters, may be empty.
- **Order in lists** and **Active**.
- Own screen in the access matrix (`masters.measurement-parameters`); read
  also by whoever may make or edit a sample (as Dropdown Lists are).
- Deleting one is allowed: samples keep the point by name, so nothing points
  at the row.

**Sample → Specification → Measurements:**

- The Point box becomes a type-to-search dropdown of active points, the
  sample's garment type first. Picking one fills the name, tolerance and unit
  (still changeable on the sample).
- **"Add all <garment> points"**: adds every active point for the sample's
  garment type (and the all-garment ones) not already on the round, in the
  master's order, each with its default tolerance and unit.
- **"+ New point"**: a typed name not in the master is added to it from the
  sample (by whoever may make or edit a sample, as "+ New colour"), with the
  row's tolerance and unit and the sample's garment type.
- A point typed before the master existed keeps its name; it is shown as not
  in the master, and can stay.
- **How to measure** shows under the point name, read from the master by name.

**Quick tech pack:** the Measurements table prints the how-to note under each
point that has one.

**Storage:** one new table `measurement_parameters` (migration, run on live
before the release merges). A round still stores each point by its name, as
today; nothing else changes shape.

## Left to the builder

The exact column widths, the empty-state wording, and where the "Add all"
button sits beside "Add a point".
