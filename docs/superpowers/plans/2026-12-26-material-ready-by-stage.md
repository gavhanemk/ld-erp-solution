# Material ready by stage — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each stage shows "Material ready for X of Y pcs". Work beyond it is refused unless a production manager allows it ("Material pending"), and an order can't close while that is open.

**Architecture:** One read-only service works out each stage's ready material from records that already exist: requisition issues and returns, trims on cards, Job Work Out challans and returns, and the stage's own work entries. Recording work and closing ask that service. The only new data is the BOM item's stage and "must be issued" tick, plus a `material_pending` table for allowances. Nothing moves stock.

**Tech Stack:** Express + Prisma 5.22 (schema `ld_erp`), Next 15 web, TypeScript; checks are tsx scripts (tools/ and scratchpad), browser checks with Playwright.

**Spec:** `docs/superpowers/specs/2026-12-26-material-ready-by-stage-design.md` (owner approved 26 Dec 2026, "ok"; this also accepted §7's proposal: an outside unit's return is never refused — over the material it is saved as Material pending by itself and the production managers are told).

## Global Constraints

- Test copies only: `lderp_restore_production` (3360/5160), `lderp_demo_ac`, `lderp_picker_ac`. Never live; no push or PR until the owner says so.
- Migrations: written by hand, timestamp later than `20261226120000`. Apply only with `migrate deploy` on the test copies. Never `migrate dev`, `db push` or `prisma format`.
- Words on screen (owner's): "Material ready for X of Y pcs", "Wash care issued for 60 pcs only.", "Material pending", "Must be issued before work", "Brought by the contractor", "No material needed", "Fabric by rolls", "Work ahead of material".
- Save stays on in every window; what is missing is said in red at the box or the top (owner's rule).
- No `dark:` classes; theme tokens only. Plain English, no internal codes on screen.
- Recording work never moves stock (spec rule 5). Cutting is left out (rule 6).
- Keep edits in floor.service.ts, schema.prisma and the barcode session's files small. Don't touch BundlePicker.tsx, BundleStickerPreview.tsx or BundleQtyTable.tsx.

## Review Focus

- A BOM item whose department has no stage on the order's route: must never block work. It goes under "No stage on this order's route". Test in Task 3.
- An order with no requisition for a stage's department at all (MR never raised): ready = 0 and the stage is refused like an unissued one. The message names the item and says no requisition was raised. Test in Task 4.
- Work entered for the same bundle twice in one save (two lines with different loss reasons): pieces are counted once each, not doubled. Test in Task 4.
- A reversed work entry (undo): its pieces stop counting as used. Test in Task 3.
- An item with "Must be issued before work" off: never counted, never blocks, shown as "Brought by the contractor". Test in Task 3.

---

### Task 1: Data — BOM item stage and "must be issued", and the Material pending table

**Files:**
- Create: `packages/database/prisma/migrations/20261226130000_material_ready_by_stage/migration.sql`
- Modify: `packages/database/prisma/schema.prisma` (BOMLine: two fields; new model MaterialPending; back-relations on ManufacturingOrder, MOStep, Item, User, WipEvent, Operation)

**Interfaces:**
- Produces: `BOMLine.stageOperationId String?` (→ Operation, onDelete SetNull), `BOMLine.mustIssue Boolean @default(true)`.
- Produces: model `MaterialPending` (map `material_pending`):
  - `id`, `moId` (→ MO, Cascade), `stepId` (→ MOStep, Cascade), `itemId` (→ Item), `color String?`, `sizeId String?`;
  - `shortQty Decimal(12,3)`, `pieces Int`, `reason String`;
  - `allowedById String?` (null = made by a return), `vendorId String?`;
  - `eventId String?` (→ WipEvent, SetNull), `createdAt`, `clearedAt DateTime?`;
  - indexes `[moId, clearedAt]`, `[stepId]`.
- Adds only.

- [ ] Step 1: Write the migration SQL (ALTER TABLE bom_lines ADD COLUMN stageOperationId TEXT, mustIssue BOOLEAN NOT NULL DEFAULT true + FK; CREATE TABLE material_pending + FKs + indexes) and the matching schema lines by hand.
- [ ] Step 2: Kill 5160, `prisma generate`; `prod-db-migrate.sh deploy`, `demo-ac.sh deploy`, `picker-ac.sh deploy`. Expected: "All migrations have been successfully applied." on each.
- [ ] Step 3: `npx tsc --noEmit` in apps/api. Expected: exit 0. Commit "Material ready: the BOM item's stage, and Material pending (data only)".

### Task 2: BOM item stage — saved, copied, filled in by itself

**Files:**
- Modify: `apps/api/src/schemas/master.schemas.ts` (bomLineSchema: `stageOperationId: z.string().optional().nullable()`, `mustIssue: z.boolean().optional()`)
- Modify: `apps/api/src/routes/master.routes.ts` (every place a BOM line is written or copied: `toLineCreate`, version copy, BOM copy — carry both fields; BOM detail read returns them and `stageOptions`)
- Create: `apps/api/src/services/bomStage.ts`
- Test: `tools/check-material-ready.ts` (pure part)

**Interfaces:**
- Produces: `bomStageOptions(steps: Array<{ operationId: string; departmentId: string; sequence: number; name: string }>, departmentId: string | null): Array<{ operationId: string; name: string }>` — the department's stages on the routing, in order.
- Produces: `bomStageFor(options, chosen: string | null): { operationId: string | null; chosen: boolean; last: boolean }` — chosen if it is among the options; else the only option; else the last option (`last: true`); none → null.

- [ ] Step 1: Pure tests:
  - one Stitching stage → Stitching, not "last";
  - Packing with Final QC + Packing, none chosen → Packing, `last: true`;
  - chosen Final QC → Final QC;
  - a chosen stage not in the department → falls back to last;
  - no department → null.
  Run `npx tsx tools/check-material-ready.ts --pure`. Expected: FAIL (module missing).
- [ ] Step 2: Write `bomStage.ts`. Save `stageOperationId` as given (null when not chosen, so a routing change later still picks the last stage) and `mustIssue` (default true). Add both to every BOM line create/copy.
- [ ] Step 3: Pure tests pass. A DB test (rolled back, test copy): saving a BOM line with `mustIssue: false` and a stage keeps both; a new version copies them. Commit.

### Task 3: The ready figure — `materialReady`

**Files:**
- Create: `apps/api/src/services/materialReady.service.ts`
- Test: `tools/check-material-ready.ts` (DB part; MO0001 on the test copy, and a made-up order with colour/size/outside cases, all rolled back)

**Interfaces:**
- Produces types:
  ```ts
  export interface MaterialItem { itemId: string; code: string; name: string; unit: string | null; perPiece: number; needed: number; issued: number; returned: number; givenOut: number; ready: number; used: number; covers: number; mrNumbers: string[]; mustIssue: boolean }
  export interface MaterialPortion { of: number; readyFor: number; items: MaterialItem[]; short: MaterialItem[] }
  export interface StageMaterial { stepId: string; name: string; kind: 'BY_ROLLS' | 'NONE' | 'CHECKED'; inHouse: MaterialPortion; units: Array<MaterialPortion & { vendorId: string; vendorName: string }>; pending: Array<{ id: string; itemName: string; shortQty: number; pieces: number; reason: string; allowedBy: string | null; createdAt: Date }> }
  export interface MaterialReady { moId: string; moNumber: string; stages: StageMaterial[]; noStage: MaterialItem[]; pendingOpen: number }
  export async function materialReady(db: Db, moId: string): Promise<MaterialReady>
  export function shortWords(items: MaterialItem[]): string   // "Wash care issued for 60 pcs only." joined with " · "
  ```
- Rules, from spec §5.2:
  - **Item → stage:** `bomStageFor` on the order's own steps (operation match, else the department's last step). Cutting → `BY_ROLLS`. No items → `NONE`.
  - **In-house ready, per item:** Σ the order's requisition lines for the stage's department (issuedQty − returnedQty) − Σ card trims to outside units for that item (issuedQty − returnedQty, `transfer.vendorId` not null).
  - **One pool per department and item;** stages of one department draw in route order.
  - **Unit ready:** card trims to that unit − returned + Job Work Out challan lines (challan.order.moId = this order and order.stepId = this stage, order.vendorId = unit) for the item − return lines of the same item.
  - **Used:** work entries at the step, event type PROCESS (in-house) or VENDOR_RETURN (unit), not reversed, qty > 0, buckets DONE, REJECTED, DAMAGED, B_GRADE, REWORK. Each entry's pieces × the BOM line's per piece for that piece's size (`BOMLineSize.effectiveQty`, else `effectiveQty`), only for lines whose `colors` include the piece's colour (empty = all). Colour comes from the bundle's order line; size from the entry's `sizeId`, else the bundle's.
  - **`of`:** in-house = planned − pieces sent to outside units at the stage; unit = pieces sent to it.
  - **`covers`:** min(applicable pieces, floor(ready ÷ average per piece over the applicable planned pieces)).
  - **`readyFor`:** `of` − the largest (applicable − covers) among items.
  - **mustIssue false:** listed, never counted.

- [ ] Step 1: Tests (assertions with the spec's values):
  - MO0001 now: Stitching inHouse `{ of: 240, readyFor: 0 }`, 4 short items, Button 18L `needed 2160`, `perPiece 9`;
  - Packing `readyFor 0` with Poly bag and Supporter; Final QC `NONE`; Cutting `BY_ROLLS`; Fusing `NONE`;
  - after setting MR-2627-0003 issued in full (in the rollback): Stitching `readyFor 240`;
  - wash care issued 60, the rest in full: `readyFor 60`, `shortWords` = "Wash care issued for 60 pcs only.";
  - a made-up order: a colour-only item covers only its colour; a size-wise item counts by size; 20 trims given on an outside card leave in-house ready 20 less and the unit's ready 20 more (never twice);
  - a reversed work entry stops counting;
  - a mustIssue-off item never short;
  - an item whose department is not on the route goes to `noStage`.
  Run on the test copy. Expected: FAIL (module missing).
- [ ] Step 2: Write the service. A few queries per order, no N+1 per bundle.
- [ ] Step 3: Tests pass. Commit.

### Task 4: Recording work — refused above the material, allowed with a reason; returns marked

**Files:**
- Modify: `apps/api/src/services/floor.service.ts`:
  - `workSchema` gains `materialReason: z.string().trim().min(3).max(500).optional()`;
  - `recordWork(tx, moId, stepId, d, userId, opts: { mayApprove?: boolean } = {})` calls the check before `postEvent` and saves pending rows after it;
  - `vendorReturn` marks pending after posting.
- Modify: `apps/api/src/routes/productionFloor.routes.ts` (the work route passes `{ mayApprove: mayApprove(req) }`)
- Modify: `apps/api/src/services/materialReady.service.ts` (the check, the pending rows, clearing)
- Modify: `apps/api/src/routes/inventory.routes.ts`, one line each after the issue and the floor return: `syncMaterialPending(tx, mr.moId)` when the requisition has an order. The same after `attachTrims`/`settleTrims` and `createJobWorkChallan` for an order.

**Interfaces:**
- Produces: `checkMaterialForWork(tx, a: { moId: string; stepId: string; vendorId?: string | null; pieces: Array<{ bundleId: string; qty: number }> }): Promise<Array<{ item: MaterialItem; shortQty: number; color: string | null; sizeId: string | null }>>` — exact by each piece's colour and size; empty = enough.
- Produces: `assertMaterialForWork(tx, a & { reason?: string | null; mayApprove: boolean }): Promise<ShortDraft[]>`:
  - throws `AppError(\`Not recorded: ${stage}'s material is not issued for these pieces. ${shortWords} Ask the store to issue ${mrs}, or a production manager can allow it.\`, 409, 'MATERIAL_SHORT', { short, mayAllow: mayApprove })`;
  - with a reason from someone without approval: `409 'NEEDS_APPROVAL'`;
  - with a reason and approval: returns the drafts.
- Produces: `savePending(tx, drafts, { moId, stepId, eventId, reason, allowedById, vendorId })`, `syncMaterialPending(tx, moId): Promise<number>` (sets clearedAt where covered), `openPending(db, moId)`.
- Pieces for the check: each line's done + damaged + rejected + rework + bGrade (not short), lines for the same bundle added together.
- Vendor return: never refused. When short, pending rows with `allowedById: null` and reason "Returned by <unit> above the material it was given". Then `notifyProductionManagers(tx, { title: 'Material pending', message, href: \`/production/orders?open=${moId}\`, type: 'MATERIAL_PENDING' })`.

- [ ] Step 1: Tests (test copy, rolled back):
  - MO0001: receive B001 at Stitching, record 15 done → refused MATERIAL_SHORT; the message names all four items "issued for 0 pcs only" and MR-2627-0003; `data.mayAllow` false without approval;
  - with a reason but no approval → NEEDS_APPROVAL;
  - with a reason and approval → saved, 4 pending rows; `openPending` 4;
  - issue MR-2627-0003 (set issuedQty) + `syncMaterialPending` → all cleared;
  - after a full issue, 15 done saves with no row;
  - wash care issued 10: 15 done refused "Wash care issued for 10 pcs only.";
  - two lines for B001 in one save count once;
  - a requisition never raised for a department → refused, naming the item;
  - an outside return above the unit's material → saved, pending row with no allowedBy, a notification made;
  - stock ledger row count unchanged by any work save.
  Expected: FAIL.
- [ ] Step 2: Implement.
- [ ] Step 3: Tests pass; `tsc` clean. Commit.

### Task 5: Closing refused while Material pending is open

**Files:**
- Modify: `apps/api/src/routes/production.routes.ts` (`closeMo`, `completeShortMo`: first line `await assertNoMaterialPending(tx, before.id, before.moNumber)`)
- Modify: `apps/api/src/services/materialReady.service.ts`

**Interfaces:**
- Produces: `assertNoMaterialPending(tx, moId, moNumber)`:
  - throws `AppError(\`${moNumber} cannot be closed: material is pending at ${stage} — ${item}, ${qty} short (allowed by ${who} on ${day}: "${reason}"). Issue it on ${mr} first.\`, 409, 'MATERIAL_PENDING')`;
  - several rows are joined with " · ";
  - rows already covered don't count (it runs `syncMaterialPending` first).

- [ ] Step 1: Tests: close refused with one open row; Complete short refused the same; after the issue, close goes through. Expected: FAIL.
- [ ] Step 2: Implement. Step 3: pass. Commit.

### Task 6: The material endpoint and the "Work ahead of material" report

**Files:**
- Modify: `apps/api/src/routes/productionFloor.routes.ts` (`GET /orders/:id/material` → `materialReady`, view permission)
- Create: `apps/api/src/reports/definitions/work-ahead-of-material.ts`; register in `apps/api/src/reports/registry.ts` next to `floorDifferences`, Production group
- Test: `tools/check-material-ready.ts` (report part)

**Interfaces:**
- Produces: report rows `{ order, stage, item, worked, issueCovers, short, unit, requisition }`: every open order (not CLOSED/COMPLETED/DRAFT) and stage with `used > ready` for a must-issue item.
- The report reads `materialReady` per order with floor work; no stock reads.

- [ ] Step 1: Tests: with 15 pcs allowed on MO0001 (rolled back), the report lists Stitching / Wash care / worked 15 / covers 0 / short 15; with nothing ahead, no rows. Expected: FAIL.
- [ ] Step 2: Implement. Step 3: pass. Commit.

### Task 7: The screens

**Files:**
- Modify: `apps/web/src/components/production/floor/MoProductionPanel.tsx` (Material column, ⚠ opens the stage's material list)
- Create: `apps/web/src/components/production/floor/StageMaterial.tsx` (the material list and the line words)
- Modify: `apps/web/src/components/production/floor/SendOnDialog.tsx` (warning)
- Modify: `apps/web/src/components/production/floor/WorkDialog.tsx` (refusal with the allow box)
- Modify: `apps/web/src/components/production/ManufacturingOrderDetailDialog.tsx` (header badge "Material pending")
- Modify: `apps/web/src/components/masters/BomFormDialog.tsx`, `BomDetail.tsx` (Stage and Must be issued before work columns)
- Modify: `apps/web/src/components/production/floor/types.ts` (the types from Task 3, as the API returns them)
- Test: scratchpad `check-material-ready-browser.mjs`

**Interfaces:**
- Consumes: `GET /production/floor/orders/:id/material` (Task 6). The 409 `MATERIAL_SHORT` `data: { short, mayAllow }` (Task 4) and `materialReason` on the work POST. BOM line `stageOperationId`, `mustIssue`, `stageOptions` (Task 2).
- Words (spec §6):
  - Production Progress: "Ready for X of Y pcs" / "N items not issued · MR-…" / "No material needed" / "Fabric by rolls" / "Material pending: N items, for P pcs";
  - Send window: "⚠ Stitching's material is ready for 0 of the 120 pcs going there. Not issued yet on MR-…: … You can still send; the work cannot be recorded until the material is issued.";
  - Work window: the server's message in red; with `mayAllow`, the "Allow it anyway — reason" box and the "Record with material pending" button.
- The send warning compares the stage's `readyFor` with worked + in hand + on the way + this send. The missing quantity per item for this send = per piece × the pieces not covered.

- [ ] Step 1: Browser check (MO0001; writes stopped in the browser; the "after" states faked in the browser by editing the material response):
  - Production Progress before (Stitching "Ready for 0 of 240 pcs", "4 items not issued · MR-2627-0003"; Packing 0 of 240; Final QC "No material needed"; Cutting "Fabric by rolls") and after (Stitching "Ready for 240 of 240 pcs");
  - the material list's four rows;
  - the Send window warning before, none after;
  - the Work window refusal with the four items; the allow box shown only for an approver;
  - the header badge with a pending row;
  - the BOM window's Stage (Packing items "Packing — last of Final QC, Packing") and the Must be issued ticks;
  - desk and phone width, no sideways scroll.
  Expected: FAIL.
- [ ] Step 2: Implement. Step 3: pass; web `tsc` clean. Commit.

### Task 8: The other checks, and the record

**Files:**
- Modify: scratchpad checks that record work on MO0001 (check-step4b/5/6/8/9 and their browser checks): issue the order's requisitions inside their rollback first, or fake the material in the browser.
- Modify: `docs/after-cutting-audit.md` (a short §16) and memory.

- [ ] Step 1: Run every server check on the three test copies and every browser check. Expected: the counts reported before, all passing (check-style-tracking's line-98 stop is main's own, demo data).
- [ ] Step 2: Fix any check that recorded work with no material issued, by issuing in its rollback. Never weaken the rule.
- [ ] Step 3: Commit; report to the owner with the screens. No push.
