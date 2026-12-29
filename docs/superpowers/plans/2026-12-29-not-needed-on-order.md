# Not needed on this order — Implementation Plan (part 2)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mark a material not needed on one MO, so the order stops asking for it, its stage stops waiting for it, and the order can finish and close without it.

**Architecture:** A new table keyed like `mo_material_processes`. `services/materialNotNeeded.service.ts` marks and undoes it (letting go of open requisition lines, optional BOM draft). `materialPlan` and `materialReady` read it. MO Materials table and the Approve window offer it.

**Tech Stack:** Prisma 5.22 hand-written migration (applied with `migrate deploy` to the test copy only), Express, Next 15.

**Spec:** `docs/superpowers/specs/2026-12-29-requisition-line-approval-design.md` (Part 2)

## Global Constraints

- Migration `20261229150000_mo_material_not_needed`: adds a table only. Test copy only (`prod-db-migrate.sh deploy`); never `migrate dev`, `db push` or `prisma format`; live only when the owner says.
- Statuses allowed: RELEASED, CUTTING, STITCHING, FINISHING, QC, PACKING.
- Rights: `production:approve` or `inventory:approve`, to mark and to undo.

## Review Focus

1. A material on two plan rows (two BOM departments) — only the marked row's department is let go.
2. A line part issued — it keeps what was issued; only the rest is let go.
3. A requisition whose only line is let go — closed with the reason, not left empty.
4. Customer-owned and our own rows of the same item — both are the one material; both stop asking.
5. Undo after lines were let go — the plan asks for it again; nothing else comes back.

---

### Task 1: Table, service, plan and stage

**Files:** Create `packages/database/prisma/migrations/20261229150000_mo_material_not_needed/migration.sql`, `apps/api/src/services/materialNotNeeded.service.ts`, `tools/check-not-needed.ts`. Modify `schema.prisma` (model `MoMaterialNotNeeded` + back-relation `materialsNotNeeded` on `ManufacturingOrder`), `services/manufacturing.service.ts` (`materialPlan` rows: `notNeeded`), `services/materialReady.service.ts` (not needed ⇒ not counted; `MaterialItem.notNeeded`), `services/materialProcess.service.ts` (`bomDraftWithProcess` gains removal), `routes/production.routes.ts` (POST/DELETE `/orders/:id/material-not-needed`; Raise refuses a not-needed row with `NOT_NEEDED`).

**Interfaces:**
- `notNeededSchema = z.object({ itemId?: string; bomDepartmentId?: string; mrLineId?: string; reason: string(min 3); alsoBom?: boolean })` — by plan row, or by a requisition line (resolved to its row).
- `markNotNeeded(tx, moId, input, userId) => { item: { id, name }, released: Array<{ mrNumber: string; qty: number; closed: boolean }>, draft: { id, version, created } | null, message: string }`
- `undoNotNeeded(tx, moId, { itemId, bomDepartmentId }) => { message: string }`
- Errors: `NOT_OPEN`, `NO_REASON`, `NOT_IN_PLAN`, `ALREADY_NOT_NEEDED`, `ON_PURCHASE`, `NOT_MARKED`.

- [ ] Write `tools/check-not-needed.ts` (rolled back, on an MO of the test copy with a pending and an approved requisition of a material, fixture made inside the transaction): marked → plan row `toRequest` 0 and `notNeeded.reason`; pending line removed and its requisition closed when it was the only line; approved line asks for what was issued; reservations released; stage item `notNeeded` and not in `short`; raise refused `NOT_NEEDED`; twice `ALREADY_NOT_NEEDED`; no reason `NO_REASON`; undo → `toRequest` back to required − requested.
- [ ] Run it: fails (no service).
- [ ] Migration SQL + schema; `prisma generate`; apply to the test copy with `prod-db-migrate.sh deploy`.
- [ ] Implement the service, plan, stage, routes.
- [ ] Run the check: all PASS; `tsc` for api.
- [ ] Commit.

### Task 2: The screens

**Files:** Modify `apps/web/src/components/production/ManufacturingOrderDetailDialog.tsx` (Materials row: "Not needed" / crossed out + "Needed again"), create `apps/web/src/components/production/NotNeededDialog.tsx` (FormFrame: material, what will be let go, reason, Also take it off the BOM), modify `BulkRequisitionDialog.tsx` (an MO requisition's material: "Not needed" opens the same dialog; the line leaves the window), `apps/web/src/components/production/floor/StageMaterial.tsx` (a not-needed item says so).

- [ ] Browser check (scratchpad, writes caught and answered): the MO row offers Not needed; the dialog asks for a reason before saving; the body sent; in the Approve window the Supporter's Not needed sends `{ mrLineId, reason }`.
- [ ] Implement; `tsc` for web; screenshots desktop and phone.
- [ ] Commit.
