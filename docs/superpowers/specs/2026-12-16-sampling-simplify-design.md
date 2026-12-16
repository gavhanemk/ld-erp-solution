# Sampling: enter once, carry forward — design (16 Dec 2026)

## Why

The owner tested SMP-2627-0009 on the test copy and asked for an end-to-end audit, on 16 Dec 2026. The finding: users type the same things again and again across Style, Specification, BOM, Routing and Tech Pack. Saved data is not carried forward. The measurement dropdown looked unbuilt because its master list was empty. The sample BOM is a separate structure from the Masters BOM.

The owner's rule:
> Data entered in one step should automatically prefill wherever required in subsequent steps. Users should only enter new or missing information. Do not change unrelated functionality or introduce duplicate forms and data structures.

The owner approved the audit's proposal ("ok", 16 Dec). It is in two parts, each tested on the test copy (localhost:3302) before the next.

## Goals

- Every fact has one home. Every later step reads it and never asks for it again.
- The sample BOM is the Masters BOM itself: the same form, fields, calculations and versions, from first sample to production.
- One routing setup, filled automatically and changeable.
- Measurement points are picked from the Measurement Parameters master, and the master starts with standard points.

## Non-goals

- No change to modules outside Sampling. The exceptions are the Masters BOM rule that refuses styles in sampling (part 2) and the request's garment list.
- No new measurement home on the production style (the tech pack PDF carries them).
- Pattern reference stays as typed today. It is new information.

## Anti-goals

- A second BOM form or a second BOM table.
- A routing copy made at handover when nothing changed.
- Any field that asks again for something already saved.

## Part 1 — prefill and carry-forward (no BOM change)

1. **Measurement points.**
   - The master ships with standard points for Shirt and T-shirt: name, tolerance, cm, and how to measure. They can be edited and switched off.
   - The dropdown no longer lists "Pick a point…" as a choice.
   - When no point fits, the list says to add points in Masters → Measurement Parameters, next to "+ Add new point".
2. **Routing fills by itself.**
   - When the sample's style is created or linked, an untouched draft route is filled from the first of these that exists:
     1. the routing picked or made on the style form;
     2. the linked style's own routing;
     3. its garment type's routing;
     4. the any-style routing;
     5. the usual route.
   - The usual route is put in the right order: cutting, stitching, finishing, QC.
   - The route remembers which routing it came from.
   - At handover:
     - if the route still matches that routing, the style uses it and no copy is made;
     - garment types match the same way as on the server ("Shirts" = "Shirt").
3. **Colours.** The grid starts with every colour of the style. A colour left at 0 pieces is simply not made in this round, so nobody has to remove rows.
4. **Construction.**
   - One construction table lives in the specification (area, seam, SPI, finish, notes).
   - The style's collar, sleeve and fit are shown above it, not typed again.
   - The table starts with Collar, Sleeve, Cuff, Placket and Pocket.
   - The tech pack's Construction page reads this table.
   - The free text becomes optional notes.
   - Release needs a construction row filled in, or notes.
5. **Tech pack reference.**
   - Shown automatically: the newest tech pack version, else the newest uploaded tech pack file. An older round's typed text still shows.
   - Not typed, and not needed to release: the tech pack is made from the specification, so requiring it first was backwards.
6. **One home for season, garment type and buyer style ref.**
   - Once the style exists, it holds season and garment type. The request shows the style's values; edit them on the style.
   - The tech pack cover reads the style for season and garment type, and the request for buyer style ref. That ref is no longer a separate editable copy.
   - The cover shows the style's fabric, GSM, collar, sleeve and fit. The description no longer asks for them.
7. **"What changed" starts from the round's reason.** When a newer round exists than the last tech pack version, its reason fills an empty "What changed". It can also be copied, like the buyer's comments.
8. **The request's garment category** offers the same Garment Type list as the style form.
9. **Handover links the tech pack.** The production style's tech pack link points to the newest tech pack PDF.

**Dropped from part 1 after reading the code (16 Dec):**
- **The usual route's order.** `routeTemplate` already orders it cutting → stitching → finishing → QC. The owner's odd route came from a routing made on the style form, and "Route 1 to fill" was its Washing step being done outside with no unit picked.
- **Handover linking the tech pack.** `Style.techPackUrl` accepts only a web address, and sample files are private storage paths. The tech pack stays in the sample's Files.

## Part 2 — the sample BOM is the Masters BOM

- **The Materials part opens the Masters BOM form itself** (`BomFormDialog`) for the development style. It is preset to that style and locked to it. It saves a DRAFT BOM in Masters.
  - Masters' rule refusing styles in sampling is lifted for drafts.
  - Approval stays refused until handover.
- **Colours work as in Masters.**
  - Colours sit on the BOM header.
  - Colours that need different materials get their own BOM.
  - The round needs BOMs that cover every colour it makes.
- **A "For this sample" list sits under the BOM**, built from the BOM lines and never typed:
  - required quantity = pieces × qty/pc with wastage;
  - each line has a source (we buy it / buyer sends it / from our store);
  - the override, with a reason, stays.
  - Purchase, issue, use and waste, and the cost sheet work from these rows as today. They are the existing sample material rows, now linked to their BOM line.
- **Rounds and versions.**
  - A released round keeps the BOM version it was made with.
  - A new round that changes materials makes a new version, by Masters' copy rule.
- **Handover copies nothing.** The same BOM goes to Masters for approval.
- **Who can edit.**
  - Sampling create/edit can edit the BOM while the style is in sampling.
  - The costing and pricing steps follow Masters' "see costs" rule.
- **Old samples** keep their current rows, read as today.
- A database change (link from the sample material row to the BOM line) runs on live before the merge.

### Part 2 — decisions after reading the code (16 Dec, owner said "start part 2")

- **This reverses docs/10-sampling-handover.md §3.4.** That section kept the sample BOM out of the `bom` table so it could not feed quotations, finished-goods valuation or style-edit guards. That risk no longer applies, because every one of those reads APPROVED BOMs only:
  - MO `findBom`;
  - finished goods;
  - job work;
  - the MO cost sheet;
  - sampling lookups;
  - quotations, which list production styles only.

  A sample's BOMs stay DRAFT until handover, and approving a BOM of a style still in sampling is refused.
- **Which BOMs a round is made from.** The specification lists them: `boms: [{ bomId, version, colours }]`. Each colour the round makes needs exactly one of them.
- **The round's material rows.** These are the existing `SampleMaterial` rows, now each with `bomId`. In a DRAFT round they are rebuilt from the BOMs' lines on every save, because BOM line ids change on every BOM save.
  - Rebuilding keeps a row's id, source, override, reason, estimated rate and remarks when the same BOM, item, colour and part are found again.
  - Colours: a BOM covering every colour the round makes gives "all colours" rows; otherwise a row per colour.
  - Part: a line with no part takes the item's category name.
  - Per-size quantities: a BOM line's per-size quantities are used for the required quantity.
- **Frozen once released.** A BOM a released round was made from is kept as that round's record, so editing it in Masters makes a new version, as for an approved BOM. A new round starts on the same BOMs; the first edit makes the next version, which the new round then uses.
- **Who can make or edit the sample's BOM.** Whoever can make or edit BOMs in Masters (Masters → BOM rights). The BOM form reads the Masters lists, so someone with Sampling rights only sees the BOM read only, with a note. (Builder's call; the owner can give merchandisers Masters → BOM rights.)
- **Handover adopts the sample's BOM.** For each approved colour it hands over the BOM that colour was made from, with no copy made, and Masters approves it as usual. A round made before part 2, with typed lines, still gets "make a draft from round N".
- **Old samples.** A round with typed lines and no BOM keeps the old table. A draft round like that offers "Make the BOM from these lines".
- **Masters screens.** The BOM list, the BOM Register and "similar BOMs" also show sample BOMs, with an "In sampling" badge.

## Approaches considered (BOM)

- **A. The sample uses the Masters BOM itself** (chosen). One record from sample to production. Nothing is copied at handover. It needs the sampling block lifted and a link from the sample rows to the BOM lines.
- **B. Masters look on the sample's own rows**, copied at handover. This was the 15 Dec pick. It was rejected by the owner on 16 Dec: "Do not create a separate or simplified BOM structure."

## Left to the builder

Exact wording, the order of the standard points, and how the round stores where its route came from. Also the test names and the screens' exact layout, following the other modules.
