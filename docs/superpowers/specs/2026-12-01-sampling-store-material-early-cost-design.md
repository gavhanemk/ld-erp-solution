# Sampling: material from our stores, and the final cost before sending

1 December 2026. Approved by the owner (Harshali) the same day.

## Why

The owner's sample development chart (1 Dec 2026) differs from the module in
two places:

1. **"Buy / Source Material (or use similar material if available in store)".**
   The module only takes material bought for the sample (or sent by the
   buyer). On 16 Nov the decision was "never from general stock"; the chart
   now says a merchandiser may use material already in a main store.
2. **"QC, Costing & Send to Buyer".** The module lets the cost be finalised
   only after the buyer decides, because leftover material in the Sample
   Store blocks finalising until it is closed out, and close-out waits for
   the buyer. The chart puts costing before sending, so the buyer can get a
   final (not PROVISIONAL) Sample charges statement with the sample.

Everything else in the chart already matches (see the conversation of 1 Dec).
The module's "Changes required" loop stays.

## Goals

- A material line can say **From our store**; it is issued from a main
  (general) store at that store's rate, with no purchase order.
- The cost can be finalised as soon as the sample is made, leftovers or not.

## Non-goals

- Taking a brand's earmarked share (LD Cotton / Vhagar) for a sample.
- A requisition or a store keeper's approval step for store material.
- Changing what a released specification says (the item on a line); a
  different item after release still means a new round.
- Blocking dispatch until the costs are final.

## Anti-goals (a failure even if it works)

- A sample taking stock kept aside for a production order, or stock that is
  not there.
- Store material counted in the request's purchase pool, or a purchase order
  linked to a store line.
- Brand stock rules (multi-brand, #91) bypassed.

## Approaches considered

1. **Issue straight from a main store, in Sampling (chosen).** A third
   source on the line; the Materials section issues it from a general store
   through the one stock writer (`recordMovement`), which already refuses
   stock held for others and stock that is not there, and values the issue at
   the store's running average. Smallest change; same screen the merchandiser
   already uses. Roll labels are put right afterwards in the labels window,
   as after a typed requisition issue.
2. **Through a material requisition.** The sample raises an MR; the store
   keeper issues it on the requisition screen (scanning rolls, brand rules).
   Closest to a store-controlled process, but needs a sample link on MR lines,
   changes to the requisition module and its MO rules, and the issue/return/
   cancel paths taught to update the sample line. Much more change.
3. **Transfer into the Sample Store first.** The store keeper moves stock to
   the Sample Store tagged for the request; the sample issues it as today.
   Needs a request tag on transfers and the pool taught about transfers;
   two documents for one hand-over.

The owner said "you decide"; approach 1 was proposed and approved. The owner
may still ask for "only the store keeper" (an inventory right on the issue).

## Design

### Material "From our store"

- `SAMPLE_MATERIAL_SOURCES` gains `STORE`, labelled **From our store**.
  Stock ownership OWNED. Migration widens the two CHECKs on
  `sample_materials` (`sample_material_source`, `sample_material_source_owner`)
  to allow `STORE` with OWNED. Additive; nothing renamed or dropped.
- Specification: the source picker offers the three; the merchandiser picks
  the item that is in the store (the same or a similar one). Expected rate as
  for a bought line.
- Sourcing: STORE lines are not needs and cannot be linked to a purchase
  order line (the existing link rule already refuses any non-PURCHASE line).
- Issue (`MATERIAL`, kind ISSUE) for a STORE line:
  - from a **general** store only (a Sample Store is refused for it, as a
    general store is refused for the other two sources);
  - sampling rights suffice (as for a Sample Store issue);
  - **central stock only** (`brandId` null). If the store's stock of it is
    assigned to a brand, `recordMovement` already refuses and says to move
    it back to central in Inventory → Brand Stock;
  - capped by the line's plan (what is out + this issue ≤ planned), like the
    buyer's own material; extra needs a new round;
  - when Settings → Preferences "issue by scanning only" is on and the item
    is kept in packages, only loose stock may be typed out (same rule as a
    typed requisition issue);
  - stock kept aside for requisitions and stock not there are refused by the
    stock writer, as everywhere.
- Return (kind RETURN) of a STORE line goes back to the same general store
  with sampling rights (today a return to a general store needs inventory
  rights; that stays for the old lines issued from general stores before
  sample stores).
- Pool, close-out: unchanged. STORE lines never enter the request's pool
  and leave nothing in a Sample Store to close out; what is not used is
  returned.
- Cost sheet: a STORE line is priced at its issue rate (issued value ÷
  issued quantity, the store's average at the time), basis STORE, even if
  the same item was also bought for the request. The handover's draft BOM
  prices it the same way (it already accepts basis STORE).
- Screens: the Materials section's issue window lists general stores for a
  STORE line (Sample Stores for the others), with how much central stock is
  free in each; badges and wording say "From our store".

### Final cost before sending

- `FINALISE_COST` no longer refuses for leftovers in the Sample Store
  (`LEFTOVERS`). Leftovers are not counted: the sheet already lists them as
  not costed, and the finalised snapshot keeps that list.
- The other conditions stay: the latest round made and every step of every
  made round done (or the request cancelled), and no material held.
- While the costs are final, closing a leftover out **as used** is still
  refused (`COST_FINAL`); moving it to a general store is allowed. A new
  round, or counting a leftover as used, needs **Reopen the costs** first,
  as today. The refusal says so.
- Screens: the finalise blockers drop the leftovers rule; once QC has passed
  and the costs are not final, "What to do now" suggests finalising before
  sending. Sending is not blocked.

### Checks

- New `tools/check-sample-store-material.cjs` on the local pilot database:
  spec with a STORE line; not a need; PO link refused; issue from a general
  store with sampling rights; Sample Store refused for it and general store
  refused for a bought line; plan cap; stock held for a requisition refused;
  brand-assigned stock refused; return to the same store; cost basis STORE at
  the issue rate; finalise with leftovers in the Sample Store; close-out as
  used refused while final.
- Existing checks updated where they expected `LEFTOVERS`.

## Left to the builder

- Exact wording on screens, within the plain-words rules.
- Where the "free central stock per store" figure comes from (an existing
  availability helper if one fits; otherwise `sharesOf` less holds).

## Live

One migration (`sample_materials` CHECKs widened). Apply it to the live
database with `prisma migrate deploy` before merging, as always.
