# Sampling: Material From Our Stores, Final Cost Before Sending — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A sample material line can be "From our store" (issued from a general store at its rate, no PO), and a sample's costs can be finalised as soon as it is made, leftovers or not.

**Architecture:** A third value `STORE` for `sample_materials.source`, carried through the shared spec rules, the one `actOnSample` MATERIAL action (issue/return from a general store through `recordMovement`, central share only) and the shared cost sheet (basis STORE at the issue rate). `FINALISE_COST` drops its leftovers refusal. Screens follow the shared rules.

**Tech Stack:** Express + Prisma (apps/api), Next.js (apps/web), shared TS (packages/shared), check scripts in `tools/*.cjs` run with `tools/register-ts.cjs`.

**Spec:** `docs/superpowers/specs/2026-12-01-sampling-store-material-early-cost-design.md`

## Global Constraints

- Label for the new source: **From our store**. Plain words on every screen and error.
- STORE lines: general (non-SAMPLING) store only; central share only (`brandId` null); ownership OWNED; capped by the line's plan; sampling rights for issue and return.
- Never touch the shared database while building; checks run on a local `lderp_sampling` (scratch cluster 127.0.0.1:55440).
- One migration, hand-written, additive (CHECK widened). Never edit an applied migration.
- No new npm packages. Every number box stays a StepInput.

## Review Focus

- A STORE line issued from a Sample Store, or a bought line from a general store → refused in words (Task 2 test).
- Store stock kept aside for a requisition → refused with the stock writer's RESERVED_STOCK words, not a crash (Task 2 test).
- Store stock assigned to a brand only (no central) → refused, telling them to move it to central in Brand Stock (Task 2 test).
- Finalised costs, then a leftover closed out "as used" → refused with a message that names Reopen the costs (Task 3 test).
- An old spec saved before STORE existed still reads as PURCHASE/BUYER_SUPPLIED (normaliseSpec) (Task 1 test).

---

### Task 1: The STORE source in the database and the shared rules

**Files:**
- Create: `packages/database/prisma/migrations/20261201140000_sample_material_from_store/migration.sql`
- Modify: `packages/shared/src/sampling.ts` (SAMPLE_MATERIAL_SOURCES, SAMPLE_MATERIAL_SOURCE_LABEL, normaliseSpec ~509/524)
- Modify: `packages/shared/src/sampleCost.ts` (~249-290: rate basis)
- Test: `tools/check-sampling-ui.cjs`

**Interfaces:**
- Produces: `SAMPLE_MATERIAL_SOURCES = ['PURCHASE', 'BUYER_SUPPLIED', 'STORE']`, `SAMPLE_MATERIAL_SOURCE_LABEL.STORE === 'From our store'`; `sampleCostSheet` gives a STORE line `basis: 'STORE'`, `rate: round4(issuedValue / issuedQty)`.

- [ ] Step 1: Add checks to `check-sampling-ui.cjs`: `'a material can come from our store'` asserts the label; `'store material is costed at what the store issued it at'` builds a sheet with one STORE line (issuedQty 2, issuedValue 150, used 2) and a linked PO for the same item at another rate, and asserts basis `'STORE'`, rate `75`, amount `150`; `'an old spec keeps its sources'` asserts normaliseSpec maps a legacy line to PURCHASE/BUYER_SUPPLIED and keeps STORE.
- [ ] Step 2: Run `node tools/check-sampling-ui.cjs` → the new checks fail.
- [ ] Step 3: Implement the shared changes; migration drops and re-adds `sample_material_source` (`IN ('PURCHASE','BUYER_SUPPLIED','STORE')`) and `sample_material_source_owner` (adds `("source"='STORE' AND "ownership"='OWNED')`).
- [ ] Step 4: Run `node tools/check-sampling-ui.cjs` → all pass; `migrate deploy` on the scratch databases applies it.
- [ ] Step 5: Commit.

### Task 2: Issue and return a store line; free stock per store

**Files:**
- Modify: `apps/api/src/services/sampling.service.ts` (spec save ~500-530 ownership; detail mapping ~371; MATERIAL ~1286-1440)
- Modify: `apps/api/src/routes/sampling.routes.ts` (new GET)
- Create: `tools/check-sample-store-material.cjs`

**Interfaces:**
- Consumes: Task 1 values; `shareFree(tx, { itemId, warehouseId, brandId: null })` from `services/brandStock.service`; `positionOf`, `packageRule` from `services/package.service`; `getPreference('issueByScanOnly', false)`.
- Produces: `GET /sampling/:id/store-stock?itemId=…` (sampling:view) → `{ success, data: Array<{ id: string; name: string; qty: number; held: number; free: number }> }` for every active general store, ordered by name.

- [ ] Step 1: Write `check-sample-store-material.cjs` (pattern of `check-sample-cost.cjs`: in-process routes, local DB guard, Super Admin stand-in). Put stock in Example Store with `recordMovement` (IN, central). Checks:
  - `'a spec line can say From our store'`: SAVE_SPEC + RELEASE with a STORE line; the row has source STORE, ownership OWNED.
  - `'a store line is not something to buy'`: GET `/needs` leaves it out; linking a PO line to it is refused.
  - `'free stock per store'`: GET `/store-stock` lists Example Store with qty, held 0, free.
  - `'issued from a general store, not a sample store'`: ISSUE from the Sample Store → 409 `NOT_GENERAL_STORE`; a bought line from Example Store → 409 `NOT_SAMPLE_STORE`; the STORE line from Example Store with sampling-only permissions → 200, issuedValue = qty × store average.
  - `'no more than the line plans'` → 409 `STORE_PLAN`.
  - `'stock kept aside is not taken'`: a reservation on the rest → 400 `RESERVED_STOCK`.
  - `'a brand's share is not taken'`: stock only assigned to an own brand → 400 with "central".
  - `'returned to the same store with sampling rights'` → 200, store balance back up.
  - `'store material on the cost sheet'`: USE recorded; GET `/:id/cost` shows basis STORE.
- [ ] Step 2: Run it on 55440 → fails.
- [ ] Step 3: Implement. MATERIAL for `source === 'STORE'`: picking store must be `purpose !== 'SAMPLING'` (else `NOT_GENERAL_STORE`: "<store> is a sample store. Material from our store is issued from a main store."); keep `NOT_SAMPLE_STORE` for the other sources; cap `out + qty ≤ plannedQty` (`STORE_PLAN`); when `issueByScanOnly` and the item's category keeps packages, cap at `positionOf(...).loose` (`NOT_ENOUGH_LOOSE`); `recordMovement` with `brandId: null`; RETURN to a general store needs inventory rights only when the line is not STORE. Spec save: STORE → OWNED. Route `store-stock` uses `shareFree` per general store.
- [ ] Step 4: Run the new check, then `check-sampling`, `check-sample-sourcing`, `check-sample-pool` → all pass.
- [ ] Step 5: Commit.

### Task 3: Finalise the costs before sending

**Files:**
- Modify: `apps/api/src/services/sampleCost.service.ts` (FINALISE_COST: drop LEFTOVERS; COST_FINAL wording for a close-out as used)
- Test: `tools/check-sample-cost.cjs` (~215-275)

- [ ] Step 1: Change the check: finalising with 1 mtr of Example Cotton left in the Sample Store → 200, snapshot lists it under notCosted; then CLOSE_MATERIAL as USED → 409 `COST_FINAL` whose message matches `/Reopen the costs/`; CLOSE_MATERIAL as MOVE → 200.
- [ ] Step 2: Run → fails (LEFTOVERS).
- [ ] Step 3: Remove the leftovers refusal; make the COST_FINAL refusal for a close-out as used say "…counted as used changes the cost: move it to a main store, or Reopen the costs first."
- [ ] Step 4: Run `check-sample-cost`, `check-sampling`, `check-sample-handover` → pass.
- [ ] Step 5: Commit.

### Task 4: Screens

**Files:**
- Modify: `apps/web/src/components/sampling/spec/MaterialsTab.tsx` (source picker), `specRules.ts` (estRate rules treat STORE like PURCHASE)
- Modify: `apps/web/src/components/sampling/SampleWorkspace.tsx` (badges; issue window: general stores with free figure from `/store-stock` for a STORE line)
- Modify: `apps/web/src/components/sampling/samplingFlow.ts` (issueCap for STORE = plan − out; finalise blocker drops leftovers; "What to do now" after QC passed and costs not final suggests finalising before sending)
- Modify: `apps/web/src/components/sampling/types.ts` if the source type is spelled there
- Test: `tools/check-sampling-ui.cjs`

- [ ] Step 1: Checks: `'a store line is capped by its plan'` (issueCap); `'costs can be finalised with leftovers in the sample store'` (finalise blocker text empty when only leftovers); `'after QC the next step suggests finalising the costs'`.
- [ ] Step 2: Run → fails.
- [ ] Step 3: Implement the screens.
- [ ] Step 4: `check-sampling-ui` passes; web `tsc --noEmit` clean.
- [ ] Step 5: Commit.

### Task 5: Docs, full run, test copy

**Files:** `docs/10-sampling-handover.md` (3.1 decision row, steps 3, 4, 7, rule 8), `MIGRATION-NOTES.md` (entry for 20261201140000).

- [ ] Step 1: Update the docs.
- [ ] Step 2: All sampling checks on 55440, `check-storage-settings`, API + web `tsc`, `next build`, API production boot.
- [ ] Step 3: Commit; run the test copy on this branch for the owner to try.
