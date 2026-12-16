# Opening work in progress on the Production Floor — design

15 Dec 2026. Branch `feat/opening-wip-on-floor`, from `main` at `21e976bf`. Local only until the owner says otherwise.

## 1. Why

Today the ERP holds work in progress in two places that never meet:

- **Orders made in the ERP** are on the Production Floor: bundles at route stages, moved only by the production flow (transfer card, count-in, record work, units, QC, packing).
- **Orders half-made at go-live** come in as opening stock. Their pieces sit as plain stock at each process's floor store, and Inventory → Process Stock moves them with "Move pieces" (a stock transfer). They get no transfer card, no count-in, no contractor, no stickers, and they are missing from every floor report.

The owner (15 Dec 2026): the production module has its own detailed flow for process transfers, and a second, simpler way "will create mismatch in production process stock". On 2 Dec 2026 the owner had already decided that opening work in progress lands **on the Production Floor at a stage of its style's route**. This design finishes that decision.

Owner's instructions for this work (15 Dec 2026): keep both ways of placing opening pieces, (a) and (b) below; make it fully dynamic, cover the edge cases, keep stock right; safe, easy and understandable for users, not complicated.

## 2. Goals

1. Opening semi-finished pieces go onto the Production Floor as bundles at the stage they are at. From then on they move only through the production flow, like any order.
2. Two ways, both kept:
   - **(a)** the opening creates the production order (MO) for them, on the style's route;
   - **(b)** the opening places them on a production order made beforehand (sales order → MO).
3. Inventory → Process Stock becomes a read-only view built from the Production Floor. "Move pieces" is removed.
4. Opening work in progress already sitting at process floors (entered before this change, and moved by "Move pieces") is moved onto the Production Floor once, with totals checked before and after.
5. Every refusal says why, in plain words, and what to do. Pieces are never counted twice and never lost.

## 3. Non-goals

- Opening finished goods in a store, raw materials and fixed assets: unchanged.
- Valuing work in progress in the books: the floor carries no stock value today for any order (§8).
- Any change to how cutting, transfers or packing work for ordinary orders.

## 4. Anti-goals (a failure even if it works)

- Any second way of moving pieces between processes.
- Invented history: fake cuts at the cutting stage or fake transfer cards in the floor ledger.
- Users having to understand bundles, job cards or floor buckets to enter opening stock. The Excel sheet and hand entry keep their columns and their look.

## 5. What the user sees

**Opening Stock (Semi-Finished), Excel or by hand:** the same columns as today (style, process, colour, size, opening quantity, rate, department, location, order reference, batch/bundle reference, stock status, remarks, own brand, customer). The template's notes and the "Before you start" checklist explain the order reference in one line each:

- Order reference empty, or not known to the ERP → the opening makes a production order for these pieces.
- Order reference = a sales order or production order number in the ERP → the pieces join that order.

**The check step** shows, for every row, where its pieces will go, before anything is saved:

```
Row  Style · Colour · Size   Qty  Process     Goes to
 3   LD-SH-2601 · Navy · M    40  Stitching   New production order (opening) · ref ORD-114
 4   LD-SH-2601 · Navy · L    25  Washing     LDC-2627-0402 (made before) · Washing
 7   LD-SH-2602 · Blue · M    10  Stitching   ✗ LD-SH-2602 in Blue has no approved BOM. Approve one in Masters → Bill of Materials.
```

**After saving:** "Entered: 3 production orders, 12 bundles at 4 stages", with **Print bundle stickers (12)** and a link to each order on the Production Floor.

**"Before you start"** gains one check: styles in use whose colours have no approved BOM.

**Inventory → Process Stock** (read-only):

```
Process Stock — where every order's pieces are on the production floor now
 Cutting 1,240 · Stitching 3,900 · Washing 860 · Finishing 420 · Packed 2,100

 [Search order, style, colour, old ref]  [Stage ▾]  [Brand ▾]  [✓ Only with pieces]
 Order                     Style · Colour       Cutting  Stitching  Washing  Packed  Total
 LDC-2627-0402 · ORD-114   LD-SH-2601 · Navy        6        4                         10  ›
   opening
```

- One row per production order line (style · colour). Columns only for stages that hold pieces, in route order, then Packed. Zero is blank.
- Clicking a row opens its sizes × stages and **Open on Production Floor**.
- A line under the title says what the page shows. No "Move pieces".

## 6. Which order the pieces go on

The row's Order reference is looked up, case and spaces ignored:

1. **An MO number** → way (b), that MO. It must be released and not held, closed or completed; have a route; have a line for the style and colour; have the size on that line; have the row's process on its route; and have room: for that line and size, planned − cut − opening already placed ≥ the row's pieces. Each failure is refused with its reason (e.g. "LDC-2627-0402 has only 12 of size M left to place").
2. **A sales order number:**
   - exactly one open MO of it has a line for the style and colour → way (b) on that MO, with the checks above;
   - more than one → refused: "SO-… has several production orders for this colour; give the MO number";
   - none → way (a): a new MO made from that sales order line, linked to it. Its planned sizes are the sales order line's sizes not yet planned on another MO. The row's pieces must fit (refused otherwise). The rest of the line stays to be cut in the ERP as usual.
3. **The old order reference of an opening MO made earlier** (by an earlier entry, for the same brand and customer) → that MO grows by these pieces: a new line for a new colour, more pieces on a line for the same colour. An opening MO's plan is exactly its opening pieces, so it grows only through opening entries. *(Builder's call, 15 Dec: hand entry saves one entry per save, so one old order often comes in over several entries; it stays one order.)*
4. **Empty, or matching nothing** → way (a): a new direct MO for opening.
   - One per order reference, own brand and customer; one line per style and colour; sizes = the opening pieces.
   - Purpose CUSTOMER when a customer is given (job work when the stock is the customer's material), else STOCK.
   - **Brand:** the row's own brand; when empty, the style's brand; when the style has none, the company's default own brand, as a person making a direct MO would pick. Packed pieces then go into that brand's share, as for any MO. *(Builder's call.)*
   - The old order reference is kept on the MO and shown beside the MO number on the MO list and detail, the Production Floor's order and job card headers, Process Stock, the bundle sticker and Track & Trace. Other places show the MO number only. *(Builder's call.)*
   - Nothing is left to cut. Pieces of the same order still to be cut in the ERP need way (b): make the order first.

**Only garments go onto the floor.** A row at a process with a style (a garment, semi-finished or finished item of that style) goes onto the floor as above. A row at a process that is not a style's garment, e.g. fabric lying at the cutting floor, stays as stock at that floor's store as today and shows in Inventory → Stock. *(Builder's call.)*

All rows of one entry that go to the same order share that MO. Every new MO uses the style's route (the same route lookup as today's check), is released, and gets its job cards.

**Release rules apply** (owner, 12 Dec 2026): every line needs an approved BOM for its style and colour, and a direct MO needs the finished item for the style and colour (the hand-entry "make it" action and the sheet's item creation already cover the item). Rows that fail are refused with the reason; nothing of the entry is saved until every row is right, as today.

## 7. How the pieces are placed

- **One opening cut record per MO line**: a cutting order flagged as opening (status completed, its own number series, e.g. `OPEN/2627-0001/01`). It gives the bundles the cutting link they need, so stickers, scans and every screen keep working. It is hidden from cutting lists, the cutting sheet's lays, fabric consumption and roll reports.
- **One bundle per row and size**, with the row's pieces; bundle code as usual (`<MO>-B<nnn>`). The row's batch/bundle reference is kept on the bundle as its old reference and printed small on the sticker.
- **A new floor event, OPENING**, at the row's process stage, dated the opening date, with no contractor. It only adds pieces:
  - status OK → in hand at that stage;
  - Hold or Rejected → waiting for a decision at that stage (as rejected pieces are now), with the status kept in the note;
  - B-Grade → B-grade at that stage.
- **Pieces at an outside unit** (Location = a job worker's store) are placed at that stage with the unit, on the unit's floor job work order, made the way a send to a unit makes it. If the builder finds this cannot be done safely, such rows are refused with a message instead (§12).
- **A stage done outside, with no unit named** is refused: "Washing is done outside: give the unit's store as Location, or enter the pieces at the stage before if they have not gone out yet." *(Builder's call: in-hand pieces at an outside stage with no unit would read as in-house work.)*
- **Figures:** opening pieces count as having passed every stage before the one they are at, because they did, before go-live:
  - they count as cut; the MO's start date is the opening date; progress, job cards and stage figures read right;
  - the "has it been through every stage" rule for sending to the last stage counts them as through the earlier stages;
  - the MO's cut total includes them, so its stage shows "in production" and cutting cannot exceed the plan.
- **Materials:** the MO's material plan leaves out opening pieces (their materials were used before go-live). For way (b) it covers only the pieces still to cut.
- **The MO's plan is locked** once it has opening pieces, as it is once cutting is recorded.
- **Reports:**
  - floor performance, contractor scorecard and any piece-rate counts skip OPENING;
  - WIP reconciliation counts opening pieces as cut before go-live;
  - Live WIP Map, Open Work Cards, Process Stock and Track & Trace include them.
  - Track & Trace shows "Opening: N at <stage> (OPS-…)" on the bundle and the order.

## 8. Stock and value

- Pieces on the Production Floor carry no stock value, as for every order today. Opening work in progress is therefore **no longer posted to the stock ledger** at a process floor.
- Its rate and value stay on the opening line: shown in the opening stock lists, kept for the record, and settable later as today.
- When pieces are packed, the finished-goods receipt values them at the BOM cost or standard rate, as for any order.
- So closing stock (from the stock ledger) holds no work in progress, the same as for every order made in the ERP. Where the books need a work-in-progress value at a period end, Accounts → Stock value already lets it be set for the day.
- **Owner's decision (15 Dec 2026): no value until packed, as for every other order.** Today, opening work in progress at a process floor adds its value to closing stock and to the semi-finished value on the home and inventory dashboards. After this change it does not, which is consistent with all other work in progress. A work-in-progress value for the books is set for a day in Accounts → Stock value when needed.

## 9. Corrections and taking back

- **Rate:** set or corrected as today, on the line only.
- **Quantity of a floor row:** not changed in place. The entry is taken back and entered again.
- **Taking back an entry** (today's reversal, with its approval): reverses each OPENING event while its pieces have not moved on. Otherwise it is refused, naming the bundle and where its pieces went. The opening cut records are cancelled and the MO's figures re-synced. A production order made by that entry, with nothing else on it, is removed. One that has anything else on it stays, with the opening pieces taken off.
- **Taking back one row** (new, same approval): the same, for one row's bundles only, while they have not moved on, so a wrong row can be fixed even after other rows of the entry have moved on. *(Builder's call.)*

## 10. Opening work in progress already at process floors

A one-off tool:

- **Dry run (read-only):** lists every balance at a process floor (item, order reference, size, status, floor, pieces), where each would go under §6, and anything refused.
- **Apply:** places the balances on the Production Floor as one opening entry ("moved from Process Stock", dated each line's opening date). It then takes those balances out of the stock ledger, with a reference showing why. It compares the totals before and after, and stops with nothing changed if they differ.
- Pieces moved by "Move pieces" are placed at the floor where they are now, not where they were entered.
- **The original opening lines stay** as the record, keeping their value and date; each is pointed at the MO and bundles it became. No second opening entry is made, so nothing shows twice. *(Builder's call.)*
- **A balance made of several lines** (or of "Move pieces") is placed by item, order reference, size, status, brand and customer, dated with the earliest opening date of its lines; a single line's bundle reference is kept. *(Builder's call.)*
- **Pieces not at a process floor** (sent by "Move pieces" to a store or a unit, or entered at a job worker's store) are listed by the dry run as "not moved", with where they are, for a person to deal with. They stay as stock there, visible in Inventory → Stock. *(Builder's call.)*
- Run on the demo. On live: the dry run only with the owner's OK; apply only with "APPROVED FOR LIVE", after a backup.

## 11. Database

Additive only:

- floor event type OPENING, in a migration of its own (Postgres enums);
- cutting order: an opening flag;
- bundle: an old reference;
- MO: the old order reference, and which opening entry made it;
- opening stock line: the MO and bundle it was placed as.

## 12. Edge cases

| Case | What happens |
|---|---|
| Style has no route | Refused, as today |
| Process not on the style's or the MO's route | Refused, naming the route |
| Colour has no approved BOM | Refused (release rule); listed in "Before you start" |
| No finished item for style + colour (way (a)) | "Make it" by hand, or created by the sheet, as today |
| MO is a draft | Refused: release it first |
| MO is held, closed or completed | Refused, saying which |
| MO has no line for the colour, or no such size | Refused |
| More pieces than room on the MO line and size | Refused: "only N left to place" |
| SO has several MOs for the colour | Refused: give the MO number |
| SO line has no room left for the size | Refused |
| The same row twice in one entry, or entered again | Refused, as today's duplicate check |
| Pieces at stage 1 (cutting) | Placed at cutting, done, ready to send on |
| Pieces at the last stage | Placed in hand there; ready to finish and pack |
| Pieces of one order at several stages, sizes, statuses | One MO line; one bundle per row and size; each at its own stage |
| Hold / Rejected / B-Grade | Placed as in §7 |
| Customer's material (job work in) | MO for the customer, as job work |
| At an outside unit | §7, or refused if not safe |
| Valuation pending on the row | Allowed; the rate is set later on the line |
| Take back after pieces moved on | Refused, naming the bundle |
| An order already cut in the ERP, with more pieces from before go-live | Way (b), within the line's room |
| Date in a locked period | Refused, as for any opening entry today (no books-start rule is added) |

## 13. Approaches considered

**How a bundle is placed without a real cutting:**

1. *An opening cut record per MO line* (chosen). Every existing link and screen keeps working. The record is hidden where a real lay would mislead.
2. *Make the cutting link optional on bundles.* Cleaner data, but about 15 places in the floor, stickers, scans, garments and trace read it unguarded, so it carries a high risk of breaking live screens.
3. *Post a cut at the cutting stage plus automatic transfer cards up to the stage.* Every figure would work as is, but it invents history the factory never had: transfer cards nobody signed, counted in on days nothing happened. Rejected.

**Value:**

1. *No stock value on the floor, as for every order* (chosen). One rule for all work in progress.
2. *Keep a value copy in the stock ledger that follows the pieces automatically.* That is two stocks again, the very mismatch this work removes. Rejected.

**Process Stock:** read-only from the floor (chosen). Keeping "Move pieces" for opening orders only would keep the second flow the owner rejected.

## 14. Checks

- A database check, run in one transaction and rolled back, covering every row of §12. For each case it checks the order chosen, the bundles, stages and buckets, the figures (cut, start date, stage figures, job cards), the dispatch to the last stage from an opening bundle, the material plan, take-back (allowed, and refused after a move), and the stock ledger untouched for floor rows.
- The one-off tool: dry run and apply on the demo, totals equal; run twice, the second run does nothing.
- Browser: a semi-finished entry by hand and by sheet, the check step's "Goes to" column, the save with stickers, Process Stock read-only with its summary, row detail and link, no Move pieces; the opened bundle sent on through a transfer card to the last stage and packed.
- Every existing check and browser test again, on the demo and the copy of live.

## 15. Left to the builder

- Number series and wording of the opening cut records; the exact lookup and refusal words.
- Whether the outside-unit case is done (§7) or refused.
- Decisions marked *(Builder's call)* above can be changed by the owner while reading.
- Where the "Goes to" column sits in the existing check table; the layout of the Process Stock detail.
- How the figures code counts opening pieces as passed (per bundle, from its OPENING event's stage).
- How the old "Move pieces" route and page code are removed. Existing transfer records stay in history and in Track & Trace.

## 16. As built (16 Dec 2026)

What the build changed or settled against the text above, from the rulings made while it was built (plan: `docs/superpowers/plans/2026-12-15-opening-wip-on-floor.md`). Where this section and the text above differ, this section is what the code does. The live order is in `MIGRATION-NOTES.md` (16 Dec 2026).

**Which order the pieces go on (§6)**
- A reference that is the number of both a sales order and a production order (the two share one pattern) is refused: "<ref> is the number of both a sales order and a production order. Write it as MO <ref> or SO <ref>." Writing "MO " or "SO " before a number, in any case, chooses which.
- The number of an opening production order grows that order, as its old reference does. An order the opening made from a sales order is not grown this way: it stays limited to the sales order line's room.
- Room on an order also takes off the pieces out with cutting contractors (lays issued and not yet received), so those lays can still be received.
- An order made by an opening records the entry that made it. An order made before never does.

**How the pieces are placed (§7)**
- One floor event per row, so one row can be taken back on its own.
- OK pieces placed at cutting are done, ready to send on. At any other stage they are in hand.
- **Pieces at an outside unit are refused**, not placed with the unit (§15 left this open). A stage done outside gets one message, whether a unit is named or not: "<Stage> is done outside. Pieces at a unit are not entered as opening stock: enter them at the stage after it once they are back, or at the stage before if they have not gone out yet." This replaces the words in §7.
- **Counted as passed:**
  - the earlier stages show opening pieces as received and sent on, up to and including the stage they are placed at;
  - there is no new "cut" figure: the cutting stage's received count and the order's cut total carry them;
  - an opening bundle past cutting is not offered from cutting;
  - rejected and B-grade opening pieces count at their own stage.
- The order's start date is the earliest opening date on it. After a take-back it is worked out again from what is left.
- **Materials are planned by stage**, rather than leaving opening pieces out:
  - an opening piece at a stage still needs the materials of BOM lines whose process comes at that stage or later (labels, packing);
  - lines with no process, or with a process before that stage, count as used;
  - a line whose process is not on the route is still needed;
  - pieces placed at cutting count as having used cutting's materials and fabric.
- A row dated on or before the books' stock lock is refused, in the same words as any stock movement in a closed period (§12). This holds for the import and the one-off tool alike.
- A general store named as Location for a garment at a process is replaced by that process's floor.
- Floor rows are not held back by the "stock already moving here" rule. The same row entered twice is still refused.
- Bundle stickers print by the opening cut records, so one short link covers any number of bundles.

**Reports (§7)**
- **Floor Performance:**
  - opening pieces placed in hand at a stage count as "in" there, because the floor does that work after go-live;
  - they never count as cut, done, rejected, B-grade or loss there;
  - the "passed" counts at the earlier stages are left out.
- **Style-wise Costing** counts only the floor's own work. Opening pieces are not counted as cut there, and their work before go-live is not costed: their value stays on the opening line's rate. An order with only opening pieces still reads "In Production".
- **The opening cut is also hidden from:**
  - the order window's list of cuttings;
  - the job card board's fabric record;
  - Style-wise Costing's fallback cut count;
  - Track & Trace's lay search.

**Stock and value (§8):** as written. A floor row posts no stock-ledger row. "Set rate" on a floor line changes the line's rate and value only.

**Corrections and taking back (§9)**
- A take-back never posts stock out at the floor for a floor line.
- An order made by any opening entry is removed when the last opening pieces on it are taken back and nothing else is on it, whichever entry is taken back.
- An order that stays:
  - keeps an emptied colour line at 0 planned, with its job card;
  - has its opening cut records trimmed to what is still placed.
- Pieces that have moved on are refused when the take-back is asked for, not only at approval. So is a bundle whose size has been changed since, with words saying so.
- A bundle counts as taken back only when its opening was undone and none still stands. Bundles split from an opening bundle, or regrouped out of one in a wash lot, print as usual.

**Process Stock (§5)**
- One row per order line: two sales order lines of the same style and colour make two rows.
- Pieces at a unit or in transit count at their stage. Scrapped pieces are left out, as on the Production Floor.
- Total = on the floor + packed.
- "Open on Production Floor" lands on that order's job card, at the furthest stage holding its pieces.
- Parts with no style at a process floor show only in Inventory → Stock.

**The one-off tool (§10)**
- No new opening entry is made: the original lines are the record.
- A line whose pieces are all still at its floor goes as its own row, with its own date, references, status, brand and owner. It carries its MO and bundle, so it can be taken back on its own.
- What is left at a floor goes as a balance: pieces brought by "Move pieces", and lines partly moved away.
  - A balance is placed by item, order reference, size, status, brand and owner.
  - It is dated with its earliest line, and placed under that line's entry.
  - Its lines carry the MO only. They cannot be taken back one by one, and neither can their entry as a whole.
- Each placed row leaves the stock ledger as "Opening moved to the production floor", at the value the ledger carries. No voucher is posted.
- **How it runs:**
  - everything is in one transaction, all or nothing, with its totals checked; a second run moves nothing;
  - it is a dry run by default;
  - `--rehearse` makes the move and rolls it back;
  - `--apply` needs `--user`;
  - a database not on this machine is refused unless `APPROVED_FOR_LIVE=yes`.
- **Not moved, and listed with where they are and why:**
  - rows the floor refuses;
  - pieces at a store or a unit;
  - items that are not a style's garment;
  - garments at a floor that are not plainly opening pieces.
- On live it runs after the merge, not before. Until the new code is live, the old import and "Move pieces" could still make old-style balances.
