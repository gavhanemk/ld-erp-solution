# Opening Work in Progress on the Production Floor — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Opening semi-finished garments go onto the Production Floor as bundles at their stage, on a production order the opening makes (a) or one made before (b). From then on they move only through the production flow, and Inventory → Process Stock becomes a read-only view of the floor.

**Architecture:**
- A new floor event, OPENING, adds pieces at a route stage. It is tied to an "opening cut" record (a cutting order flagged `isOpening`), so bundles keep their required cutting link.
- The floor's figures and the "been through" rule count an opening bundle as having passed every stage before its own.
- One service (`openingFloor.service.ts`) decides where each row goes and places it. The opening import calls it for garment rows at a process, instead of posting stock-ledger rows.

**Tech Stack:** Express + Prisma 5 + Postgres (schema `ld_erp`), Next.js 15, TypeScript. Checks are `tools/check-*.ts` run with `npx tsx` from `apps/api`; browser tests are `e2e/browser/*.mjs` (Playwright).

**Spec:** `docs/superpowers/specs/2026-12-15-opening-wip-on-floor-design.md` (approved by the owner, 15 Dec 2026, with valuation option 1).

## Global Constraints

- Commit locally only. No push, no pull request, nothing on live until the owner says so in their own words.
- Migrations are additive and sort after main's newest (`20261214151100_multi_colour_lay`):
  - `20261215120000_opening_event_type`: the enum value only, in a migration of its own;
  - `20261215120100_opening_on_floor`: the columns.
- Apply migrations with `migrate deploy` to the four local databases only: lderp_demo, lderp_clean, lderp_restore_sticker, lderp_restore_guard. Never `migrate dev`, `db push`, `reset` or `prisma format`. Stop the APIs before `prisma generate`.
- Test data: ZZTEST names, demo only. Checks on the copies of live run in one transaction that is rolled back. Never VHAGAR.
- **Value:** a garment row at a process posts **no stock-ledger row**. Its rate and value stay on the opening line only (owner, 15 Dec 2026).
- **Release rule** (owner, 12 Dec 2026): every MO line needs an approved BOM; refused with `NO_APPROVED_BOM` words.
- **Dates:** only a locked period is refused, as today. No books-start rule is added.
- **Exact user-facing words, from the spec:**
  - `"<MO> has only <n> of size <size> left to place"`
  - `"<SO> has several production orders for this colour; give the MO number"`
  - `"<Stage> is done outside: give the unit's store as Location, or enter the pieces at the stage before if they have not gone out yet."`
  - Process Stock title `Process Stock`, with the subtitle `Where every order's pieces are on the production floor now`.
- **UI:**
  - Save is never silently disabled; what is missing is said beside it.
  - Every number box is `StepInput`.
  - No `dark:` variants; theme tokens only.
  - Plain words, no internal codes on screen.

## Review Focus

1. **The same old order reference with a different brand or customer** must make a separate opening MO, not join the first. Test in Task 3: `separate MO for another brand`.
2. **A size not on the style's size run, or not on the MO line,** is refused with its reason. Test in Task 3: `size not on the line is refused`.
3. **An opening bundle placed at the cutting stage itself** is counted as cut once (not twice), and can be sent on to the next stage. Test in Task 2: `opening at cutting counts once`.
4. **Taking back one row after another row of the same entry has moved on** works for that row, and taking back the whole entry is refused, naming the moved bundle. Test in Task 5: `one row taken back while another moved on`.
5. **An MO with both ERP-cut bundles and opening bundles** shows right totals per stage in Process Stock, and in the cutting list only the real lay. Tests in Task 6 (`mixed MO totals`) and Task 7 (`cutting list hides the opening cut`).

---

## File Structure

| File | Responsibility |
|---|---|
| `packages/database/prisma/schema.prisma` | `WipEventType.OPENING`; `CuttingOrder.isOpening`; `ProductionBundle.oldRef`; `ManufacturingOrder.openingRef`, `openingEntryId`; `OpeningStockLine.moId`, `bundleId` |
| `packages/database/prisma/migrations/20261215120000_opening_event_type/`, `…120100_opening_on_floor/` | The two migrations |
| `apps/api/src/services/wip.service.ts` | OPENING may only add (beside CUT) |
| `apps/api/src/services/openingFloor.service.ts` (new) | Where each row goes (§6), placing it (§7), taking it back (§9) |
| `apps/api/src/services/floor.service.ts`, `route.service.ts` | Figures and "been through" count opening pieces as passed |
| `apps/api/src/services/manufacturing.service.ts` | Material plan leaves out opening pieces |
| `apps/api/src/services/openingStock.service.ts` | planImport asks openingFloor where garment rows go; postImport places them; readiness lists colours without an approved BOM |
| `apps/api/src/services/openingControl.service.ts` | Take-back of an entry or a row for floor lines; quantity correction refused for floor lines |
| `apps/api/src/services/processStock.service.ts` | Rewritten: read-only, from the floor ledger; `moveStock` removed |
| `apps/api/src/routes/inventory.routes.ts` | Process Stock GET returns the new shape; POST move removed |
| reports + label maps | OPENING excluded from performance and scorecard, counted as cut in WIP reconciliation, labelled |
| `apps/web/src/app/(dashboard)/inventory/process-stock/page.tsx` | Rebuilt read-only page |
| opening stock web pages | "Goes to" column; print bundle stickers after saving |
| `apps/web/src/app/(print)/print/bundles/page.tsx` | Opening cut and old reference on the sticker |
| `tools/check-opening-floor.ts` (new) | Database check, rolled back: Tasks 1–7 |
| `tools/check-opening-floor-import.ts` (new) | HTTP check on the demo: import, entry, take-back |
| `tools/move-opening-wip-to-floor.ts` (new) | One-off tool, dry run by default |
| `e2e/browser/opening-floor.mjs` (new) | Browser test |

---

### Task 1: Schema, migrations and the OPENING event

**Files:**
- Modify: `packages/database/prisma/schema.prisma`
- Create:
  - `packages/database/prisma/migrations/20261215120000_opening_event_type/migration.sql`
  - `packages/database/prisma/migrations/20261215120100_opening_on_floor/migration.sql`
- Modify:
  - `apps/api/src/services/wip.service.ts` (226–227)
  - `apps/api/src/services/sticker/stories.ts` (16)
  - `apps/web/src/components/production/floor/StageSheet.tsx` (`EVENT_LABEL` 175)
  - `apps/web/src/components/production/floor/StageReport.tsx` (`what()` 63)
  - `apps/api/src/reports/definitions/floor-performance.ts` (235)
  - `apps/api/src/reports/definitions/contractor-scorecard.ts` (69)
  - `apps/api/src/reports/definitions/wip-reconciliation.ts` (103)
- Test: `tools/check-opening-floor.ts` (new; same shape as `tools/check-paper-cards.ts`: `check()`, a `refused()` savepoint helper, one `prisma.$transaction` thrown away with ROLLBACK, local databases only)

**Interfaces:**
- Produces:
  - `WipEventType.OPENING`
  - `CuttingOrder.isOpening: boolean` (default false)
  - `ProductionBundle.oldRef: string | null`
  - `ManufacturingOrder.openingRef: string | null` and `openingEntryId: string | null` (relation to `OpeningStock`, SetNull, indexed)
  - `OpeningStockLine.moId: string | null` and `bundleId: string | null @unique`
  - postEvent accepts OPENING moves that only add.

- [ ] **Step 1:** In `check-opening-floor.ts`, write section `ledger`. Use an MO built like check-paper-cards' (style with an approved BOM via `tools/testBom.ts approvedBom`, routing Cutting → Stitching → Washing, released).
  - Create an opening cut record directly (`isOpening: true`, `status: 'COMPLETED'`) and one bundle.
  - Then assert:
    - `check('OPENING adds pieces at a stage', held(B, stitching, 'WIP') === 10)` after `postEvent({ type: 'OPENING', stepId: stitching, contractorId: null, moves: [{ bucket: 'WIP', qty: 10 }] })`;
    - `check('OPENING never takes pieces out', refused(postEvent OPENING with qty -1).code === 'UNBALANCED')`;
    - `check('floor performance does not count OPENING', …)`: run the floor-performance "entries" section for the stage and assert no OPENING row is counted;
    - `check('WIP reconciliation counts opening pieces as cut', …)`.
- [ ] **Step 2:** Run `npx tsx ../../tools/check-opening-floor.ts` from `apps/api` against lderp_demo. Expected: fails to compile (`OPENING` not in `WipEventType`).
- [ ] **Step 3:** Schema and the two migrations, from `prisma migrate diff --from-schema-datamodel <old copy> --to-schema-datamodel prisma/schema.prisma --script`. The enum value goes in the first migration alone. Then:
  - stop the APIs;
  - `migrate status`, then `migrate deploy` on the four local databases;
  - `prisma generate`.
- [ ] **Step 4:** Make the code changes:
  - `postEvent` treats OPENING like CUT in the "may only add" rule.
  - `stories.ts` gets `OPENING: { title: 'Opening stock', phase: <the phase used for CUT> }`.
  - `EVENT_LABEL.OPENING = 'Opening stock'`, and `what()` returns `'Opening stock'`.
  - floor-performance excludes `'OPENING'` beside `'CUT'`; contractor-scorecard's CUT query ignores OPENING.
  - wip-reconciliation counts `eventType IN ('CUT','OPENING')` as cut.
- [ ] **Step 5:** Rerun the check (all of section `ledger` passes). Type-check the API and the web (`npx tsc --noEmit -p .`), both clean.
- [ ] **Step 6:** Commit:
  ```bash
  git add packages/database/prisma apps/api/src/services/wip.service.ts apps/api/src/services/sticker/stories.ts apps/api/src/reports apps/web/src/components/production/floor tools/check-opening-floor.ts
  git commit -m "Opening on the floor: the OPENING floor event and its schema"
  ```

### Task 2: Figures and "been through" count opening pieces as passed

**Files:**
- Modify:
  - `apps/api/src/services/floor.service.ts`: `figuresFrom` (1706), `syncProgress` (1777), `destinationsOf` (190)
  - `apps/api/src/services/route.service.ts`: `destinationsFrom` (78) stays pure
- Test: `tools/check-opening-floor.ts`, section `figures`

**Interfaces:**
- Consumes: Task 1 (OPENING, `isOpening`).
- Produces:
  - `figuresFrom(steps, planned, held, flows)` is unchanged in signature; `flows` includes OPENING by step.
  - For each step:
    - `cut` (cutting-kind step) = CUT pieces + **all** OPENING pieces of the MO line;
    - `received` and `completed` at a step with a lower sequence than an OPENING's stage include that OPENING's pieces;
    - `received` at the OPENING's own stage includes them.
  - `destinationsOf` adds, for each opening bundle, a synthetic `SentLine { bundleId, toStepId, qty }` for every step after cutting and before its opening stage. It is not stored.

- [ ] **Step 1:** Write section `figures`. Place 10 pieces of B1 at Stitching and 6 of B2 at Cutting (stage 1) by OPENING, then assert:
  - `check('opening pieces count as cut', cuttingFig.cut === 16)`;
  - `check('opening at cutting counts once', cuttingFig.received === 16 && cuttingFig.completed === 16)`;
  - `check('earlier stages read as passed', stitchingFig.yetToCome === 6 /* B2 still to come */)`;
  - `check('the MO starts on the opening date', mo.actualStartDate equals opening date && mo.progress !== 'NOT_STARTED')`;
  - `check('an opening bundle at Stitching can be sent to the last stage', destinationsOf(…, stitching).find(d => d.stepId === washing).caps[B1] === 10)`;
  - `check('an opening bundle at Cutting goes to Stitching', caps[B2] === 6)`.
- [ ] **Step 2:** Run it. Expected: FAIL on `cut === 16` (today 0).
- [ ] **Step 3:** Implement as in Interfaces. Order steps by `sequence`. An OPENING's stage comes from its entries' `stepId`.
- [ ] **Step 4:** Rerun. All pass. Also rerun the existing `tools/check-production-floor.ts` and `tools/check-sticker-tracking.ts` on the demo, unchanged results (114, 103).
- [ ] **Step 5:** Commit: "Opening on the floor: figures and routes count opening pieces as passed".

### Task 3: Where a row goes and placing it (`openingFloor.service.ts`)

**Files:**
- Create: `apps/api/src/services/openingFloor.service.ts`
- Modify:
  - `apps/api/src/services/manufacturing.service.ts` (`materialPlan` 336–338)
  - `apps/api/src/routes/production.routes.ts`: `moEditBlock` 673 — its words for an opening cut: `"<MO> has opening pieces on the floor: its plan is fixed."`
- Test: `tools/check-opening-floor.ts`, section `place`

**Interfaces:**
- Consumes:
  - `createMo`, `createMoSchema` (production.routes.ts 114/601) with `release: true`
  - `applyRouting` (route.service.ts 247)
  - `trackedRoutings(db, styles)` (styleTrack.service.ts 97)
  - `ensureJobCards` (jobCard.service.ts)
  - `floorOrderFor` (jobWork/floorOrder.service.ts 63)
  - `postEvent`
  - `nextChallanNo` (challanNo.ts 28) is **not** used: opening cut numbers are `OPEN/<running part of MO>/<nn>`.
- Produces:
  ```ts
  export type OpeningFloorRow = {
    key: string; rowNo: number; styleId: string; colour: string; itemId: string; sizeId: string;
    qty: number; departmentId: string; unitWarehouseId: string | null; status: 'OK' | 'HOLD' | 'REJECTED' | 'B_GRADE';
    orderRef: string | null; brandId: string | null; ownerCustomerId: string | null; ownership: 'OWNED' | 'CUSTOMER';
    bundleRef: string | null; openingDate: Date
  }
  export type GoesTo = { way: 'EXISTING_MO' | 'NEW_FROM_SO' | 'GROW_OPENING_MO' | 'NEW_OPENING_MO'; moId: string | null; label: string; stepName: string }
  export async function planOpeningFloor(db: Db, rows: OpeningFloorRow[]): Promise<Map<string, { goesTo: GoesTo | null; problems: string[] }>>
  export async function placeOpeningFloor(tx: Tx, rows: OpeningFloorRow[], entry: { id: string; number: string }, userId: string): Promise<{ mos: Array<{ id: string; moNumber: string; made: boolean }>; placed: Map<string, { moId: string; bundleId: string; code: string }> }>
  export async function openingPiecesOf(db: Db, moId: string): Promise<Map<string /* moLineId|sizeId */, number>>
  ```
  - `GoesTo.label`: `"New production order (opening) · ref <orderRef>"`, `"<MO> (made before) · <stage>"`, `"<MO> (opening, adds to it) · <stage>"`, or `"New production order for <SO>"`.

- [ ] **Step 1:** Write section `place`, one `check` per spec §6 rule and §12 row. Each asserts `GoesTo.way` and the label, or the exact refusal words:
  - empty reference → `NEW_OPENING_MO`; placed → MO purpose STOCK, `openingRef` null, status RELEASED, a job card, `totalCutQty` = pieces, one bundle per row with `oldRef`, OPENING at the stage, no stock-ledger row for the item at the floor;
  - unknown reference `ORD-114` → `NEW_OPENING_MO`, `openingRef 'ORD-114'`; a second call with `ORD-114` → `GROW_OPENING_MO` on the same MO (new line for a new colour; more pieces on the same colour);
  - `separate MO for another brand`: `ORD-114` with another brand → a second MO;
  - brand empty → the style's brand; style without one → the default own brand;
  - customer given → purpose CUSTOMER; customer's material → `isJobWork`;
  - an MO number → `EXISTING_MO`. Refused for:
    - a draft;
    - held, closed, completed;
    - no line for the colour;
    - `size not on the line is refused`;
    - no room: `"<MO> has only 12 of size M left to place"`;
    - the stage not on the route.
  - an SO with one MO for the colour → `EXISTING_MO`; with two → `"<SO> has several production orders for this colour; give the MO number"`; with none → `NEW_FROM_SO`: MO linked to the SO, planned = the SO line's unplanned sizes, the rest still cuttable;
  - colour without an approved BOM → the `NO_APPROVED_BOM` words;
  - style without a route → refused; a stage not on the style's route → refused, naming the route;
  - HOLD and REJECTED → REJECTED bucket, status in the note; B_GRADE → B_GRADE bucket;
  - a stage done outside with no unit → the exact outside-stage words. With a unit store → placed with the unit on its floor job work order, OR, if that cannot be done safely, the refusal recorded in the spec's §15;
  - `materialPlan` of an opening MO requires nothing for the opening pieces; for a way-(b) MO it requires only the pieces still to cut;
  - `moEditBlock` returns the opening words;
  - the cut rule: cutting more than planned − cut − opening is refused (`MORE_THAN_PLANNED`).
- [ ] **Step 2:** Run it. Expected: FAIL (module not found).
- [ ] **Step 3:** Implement `openingFloor.service.ts`:
  - **Lookup:** squash spaces, ignore case; MO number first, then SO number, then an opening MO's `openingRef` with the same brand and customer.
  - **Grouping:** rows of one call that go to the same target share one MO, and one line per style + colour.
  - **New MOs:** through `createMo` with `release: true` and the routing from `trackedRoutings`.
  - **Growing an opening MO:** add an `MOLine` (and job card), or add sizes and pieces to a line, and keep `totalPlannedQty` = the sum of the lines.
  - **Placing pieces:**
    - one opening cut record per MO line, per entry (`isOpening`, COMPLETED, `plannedPieces` = `actualPieces` = its pieces);
    - one bundle per row, `bundleNo` from the MO's max + 1, code `<MO>-B<nnn>`;
    - one OPENING event per MO and stage, `contractorId: null`, `eventDate` = opening date;
    - `totalCutQty` incremented, then `syncProgress`.
  - Then `materialPlan` subtracts `openingPiecesOf` per line and size.
- [ ] **Step 4:** Rerun until all pass, on lderp_demo and lderp_restore_sticker.
- [ ] **Step 5:** Commit: "Opening on the floor: where each row goes, and placing it".

### Task 4: The opening import places garment rows on the floor

**Files:**
- Modify:
  - `apps/api/src/services/openingStock.service.ts`:
    - planImport 910: replace the 1546 refusal; route check 1540–1545 stays;
    - postImport 2094–2122;
    - readiness 666;
    - `OsRowPlan` gains `goesTo?: string | null`;
    - `Ready` gains `styleId`, `colour`, `onFloor: boolean`.
  - web:
    - `apps/web/src/app/(dashboard)/inventory/opening-stock/import/page.tsx` (`RowPlan` 42, `CheckRow` 797);
    - `apps/web/src/app/(dashboard)/inventory/opening-stock/new/page.tsx` (`PlanRow` 55, `ReviewPanel` 716);
    - `apps/web/src/components/inventory/opening/Readiness.tsx`.
- Test: `tools/check-opening-floor-import.ts` (new; HTTP against the demo API like `tools/check-opening-stock.ts`, ZZTEST names)

**Interfaces:**
- Consumes: `planOpeningFloor`, `placeOpeningFloor` (Task 3).
- Produces:
  - for a garment row at a process: `OsRowPlan.goesTo`;
  - `OpeningStockLine.moId` and `bundleId` set; no `ledgerId` for floor lines;
  - the post result gains `bundles: Array<{ id: string; code: string }>` and `mos: Array<{ id: string; moNumber: string; made: boolean }>`;
  - `readiness()` gains `unbomed: Array<{ style: string; colour: string }>` and `unbomedCount: number`.

- [ ] **Step 1:** Write the HTTP check:
  - an SFG sheet with rows for each way: check `rows[i].goesTo` equals the Task 3 labels, a refused row's problem words, and that nothing is saved while any row is refused;
  - after import: lines have `moId` and `bundleId`, and the floor has the bundles at their stages;
  - `GET /inventory/stock` shows nothing for these items at the process floors;
  - a fabric row at the cutting floor still posts to the stock ledger;
  - hand entry (`POST /opening-stock/entry`) does the same;
  - readiness lists a colour without an approved BOM.
- [ ] **Step 2:** Run against API 5106 (demo). Expected: FAIL on `goesTo` missing.
- [ ] **Step 3:** Implement:
  - **planImport:** collect garment rows at a process into `OpeningFloorRow`s, then call `planOpeningFloor` once and attach its `goesTo` and problems.
  - **The unit store:** a Location that is a job worker's store sets `unitWarehouseId`.
  - **postImport:** floor rows → `placeOpeningFloor` inside the same transaction; other rows → `recordMovement` as today.
  - **Web:**
    - the check tables show a "Goes to" column, with refusals in the existing problems cell;
    - after saving, a **Print bundle stickers (N)** button opens `/print/bundles?…ids=`, with links to each MO on the Production Floor;
    - Readiness shows the "Approved BOMs" check.
- [ ] **Step 4:** Rerun the HTTP check; also `tools/check-opening-stock.ts` and its siblings (controls, customer, template, types, units, variants) on the demo: all pass. Type checks clean.
- [ ] **Step 5:** Commit: "Opening on the floor: the opening import and hand entry place garments on the floor".

### Task 5: Taking back an entry or one row

**Files:**
- Modify:
  - `apps/api/src/services/openingControl.service.ts`: requestChange 210, approveChange REVERSAL 319–360, CORRECTION 276–318
  - `apps/api/src/services/openingFloor.service.ts`: add `takeBackOpening`
  - the opening entry screen's Take back action (lines picked = one row)
- Test: `tools/check-opening-floor.ts` section `takeback`, plus `tools/check-opening-floor-import.ts`

**Interfaces:**
- Produces:
  - `export async function takeBackOpening(tx: Tx, lineIds: string[], reason: string, userId: string): Promise<{ removedMos: string[] }>`. It:
    - reverses each line's OPENING moves with `reverseEvent`, refused with `MOVED_ON` words naming the bundle and its stage when the pieces moved;
    - cancels opening cut records left with no live bundle;
    - decrements `totalCutQty` and runs `syncProgress`;
    - removes an MO made by this entry (`openingEntryId`) that has nothing else (no other bundles, transfers, receipts, requisitions).
  - `requestChange` accepts kind `'REVERSAL'` with `lines` (row take-back) for an entry with floor lines. A CORRECTION with `qty` on a floor line is refused: `"Pieces on the floor are not changed in place: take the row back and enter it again."`

- [ ] **Step 1:** Write the tests:
  - `whole entry taken back`: bundles gone from the floor, opening MO removed, lines reversed;
  - `one row taken back while another moved on`: row A's bundle sent on by a transfer; take back row B → done; take back the entry → refused naming A's bundle;
  - `quantity correction refused for floor lines` (exact words);
  - `rate correction still allowed`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement per the Interfaces block.
- [ ] **Step 4:** Rerun; also `tools/check-opening-controls.ts`: unchanged pass.
- [ ] **Step 5:** Commit: "Opening on the floor: take back an entry or one row".

### Task 6: Process Stock, read-only from the floor

**Files:**
- Modify:
  - `apps/api/src/services/processStock.service.ts`: rewrite `processStock`; delete `MoveInput` and `moveStock`;
  - `apps/api/src/routes/inventory.routes.ts`: GET 8348 kept; POST `/process-stock/move` 8354–8371 and `moveSchema` 8373 deleted.
- Rewrite: `apps/web/src/app/(dashboard)/inventory/process-stock/page.tsx`
- Test: `tools/check-opening-floor.ts` section `processStock`; `e2e/browser/opening-floor.mjs`

**Interfaces:**
- Produces: `processStock(filters: { q?: string; stageId?: string; brandId?: string; withPieces?: boolean }): Promise<{ stages: Array<{ key: string; name: string; pieces: number }>; packed: number; rows: Array<{ moId: string; moNumber: string; openingRef: string | null; soNumber: string | null; opening: boolean; style: string; colour: string; jobCardId: string; byStage: Record<string, number>; packed: number; total: number; sizes: Array<{ size: string; byStage: Record<string, number>; packed: number }> }> }>`
  - Stage keys are department ids in route order.
  - Pieces = every bucket at the step except PACKED and PACKED_B; packed = PACKED + PACKED_B.
  - Released MOs only, not closed.

- [ ] **Step 1:** Tests:
  - `mixed MO totals`: an MO with 20 cut pieces sent to Stitching, plus 10 opening at Washing → the row reads Stitching 20, Washing 10, total 30, and the stage totals include them;
  - `move route is gone`: `POST /inventory/process-stock/move` → 404;
  - browser:
    - the page title and subtitle (exact words);
    - no "Move pieces" button;
    - a row opens its sizes and an **Open on Production Floor** link to `/production/floor?card=<jobCardId>`;
    - the phone width has no sideways scroll.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement the service and the page:
  - summary chips per stage;
  - search, stage, brand and "Only with pieces";
  - one table with columns only for stages that hold pieces, blank for zero;
  - row detail; a one-line explanation under the title.
- [ ] **Step 4:** Rerun; type checks clean.
- [ ] **Step 5:** Commit: "Process Stock: read-only, from the production floor".

### Task 7: Opening cut and old references on screens, stickers and reports

**Files:**
- Modify:
  - `apps/web/src/app/(print)/print/bundles/page.tsx`: 113 shows `Opening <date>` for an opening cut, and the bundle's `oldRef`;
  - the cutting list `production.routes.ts` 1745;
  - `jobCard.service.ts` 698 (the CuttingSheet's lays);
  - `reports/definitions/fabric-consumption.ts` 43;
  - `roll-reconciliation.ts` 99;
  - `floor-differences.ts` 216;
  - all of these filter `isOpening: false`;
  - the MO list and detail, the Production Floor's order and job card header, and `trace.service.ts` show `openingRef` beside the MO number;
  - `trace.service.ts` labels OPENING steps `Opening: N at <stage> (OPS-…)`.
- Test: `tools/check-opening-floor.ts` section `screens`; `e2e/browser/opening-floor.mjs`

- [ ] **Step 1:** Tests:
  - `cutting list hides the opening cut`;
  - `fabric consumption ignores the opening cut`;
  - `trace shows the opening step`;
  - browser:
    - the bundle sticker of an opening bundle prints (no crash), with "Opening" and the old reference;
    - the MO header shows its old order reference.
- [ ] **Step 2–4:** Run (FAIL), implement, rerun (PASS).
- [ ] **Step 5:** Commit: "Opening on the floor: stickers, references and reports".

### Task 8: One-off move of opening work in progress already at process floors

**Files:**
- Create: `tools/move-opening-wip-to-floor.ts`
- Test: run on the demo

**Interfaces:**
- Consumes: `planOpeningFloor`, `placeOpeningFloor`.
- Produces:
  - **CLI:** `npx tsx ../../tools/move-opening-wip-to-floor.ts` prints a dry run. `--apply` applies.
  - **Database guard:** it refuses any database other than a local one unless `APPROVED_FOR_LIVE=yes` is set by the owner's instruction.
  - **Placing:** floor balances of garment items (grouped by item, order, size, grade, brand, customer, floor) are placed as rows dated with the earliest opening date. Each balance is then taken out of the stock ledger with `referenceType: 'OPENING_TO_FLOOR'`.
  - **The original opening lines** get `moId` and `bundleId`.
  - **Left in place:** balances at a store or unit, and non-garment items, are listed as "not moved".

- [ ] **Step 1:** Run the dry run on the demo: it lists the ZZTEST floor balances and where each goes.
- [ ] **Step 2:** `--apply` on the demo:
  - the floor-balance total before equals the pieces placed;
  - the stock ledger at floors for those items is 0 afterwards;
  - a second `--apply` moves nothing.
- [ ] **Step 3:** Run the same on lderp_restore_sticker (a copy of live) as a dry run only; record the result.
- [ ] **Step 4:** Commit: "Opening on the floor: one-off move of opening work in progress at process floors".

### Task 9: Docs, migration notes and the full run

**Files:**
- Modify:
  - `MIGRATION-NOTES.md`: a new top entry for the two migrations, what changes, and the live order:
    - back up;
    - `migrate status`, then `migrate deploy`;
    - dry run of the tool with the owner's OK, then `--apply` only with APPROVED FOR LIVE;
    - merge.
  - the spec: add an "as built" note.
- Test: every check and browser test

- [ ] **Step 1:** Run the full set:
  - the scratchpad `run-final.sh`, with `check-opening-floor.ts` added to its tools and `browser/opening-floor.mjs` to its browser tests;
  - `tools/check-opening-floor-import.ts`, and every `check-opening-*.ts`, on the demo.
  
  Expected: all pass; copy-of-live lines refused by design stay refused.
- [ ] **Step 2:** Commit the notes: "Opening on the floor: migration notes and the full run".
