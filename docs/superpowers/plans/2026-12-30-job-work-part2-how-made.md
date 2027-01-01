# Job work Part 2 — How it's made, Job Work Out from the SO, the MO's Job Work tab — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An MO says how it is made (Our factory · Some processes outside · Complete outsource), each outside stage
carries its job worker, the SO window starts job work, and the MO window shows its job work on its own tab.

**Architecture:** One new header field and one new stage field, read through one shared rule (`planStages`,
`makeModeOf` in `packages/shared/src/outsource.ts`) used by the API and the Stages window alike. The MO form asks the
choice; the stages (which exist only once a routing is loaded in Set up stages) are planned from it and the BOM's job
work rows. The Job Work tab reads the existing job work orders and figures; it writes nothing.

**Tech Stack:** Prisma 5.22 (schema `ld_erp`), Express + zod, Next.js 15, `tools/check-*.ts` (tsx), Playwright `.mjs`.

**Spec:** `docs/superpowers/specs/2026-12-30-job-work-from-orders-design.md` (Part 2, Additions).

## Global Constraints

- Test on the local database `lderp_demo` only (port 5433, API 5101, web 3301). Never the live database.
- Reuse what exists: MO form, Set up stages window, job work figures services, the supplier form. No second screen.
- Existing data keeps working: orders made before this have no choice stored and read it from their stages.
- Words: "Job work" means work by an outside unit only; the customer's own material is "Customer's material".
- Plain words on screen; dates and money as the app does today. CRLF files; no `prisma format`.

## Decisions taken while planning (my calls)

1. **The stages are picked in Set up stages, not on the New MO form.** The form has no routing: an MO's stages exist
   only once a routing is loaded in Set up stages. The form asks *How it's made* (and, for Complete outsource, the job
   worker and ₹/pc); Set up stages opens with the outside stages and their job workers already filled in from that
   choice and the BOM, and the clerk changes them there. This is where stages are set today.
2. **Empty means "not chosen".** `makeMode` is nullable. Orders made before this, and by other paths (opening stock),
   have none and read *Our factory* / *Some processes outside* from their stages (the design's "Existing data" rule)
   without a data migration. Loading a routing on such an order keeps the routing's own outside stages, as today.
3. **After the stages are saved, the choice follows them.** Complete outsource stays only while the outside stages
   are exactly the complete-outsource cover with one job worker; otherwise Some processes outside, or Our factory when
   none is outside. Never promoted to Complete by itself.
4. **Fixed once anything has gone out:** *How it's made* cannot change on the MO form once a Job Work Out challan or a
   floor job work order exists for the MO (`HOW_MADE_FIXED`). Stage by stage, Set up stages keeps its own rule (stages
   reached stay as they are); a stage's job worker may still change (a default for the next send).
5. **The MO's BOM for the plan** is the BOM of its first line that has one.
6. **Job Work Out from the SO** opens the MO's Job Work tab (one MO), a short pick list (several), or the New MO form
   with *How it's made* preset from the BOM, or *Some processes outside* when the BOM has no job work (none). The
   tab's own Job Work Out window comes in Part 3; until then the tab links to the existing Job Work Out hub.

## Review Focus

- A routing with outside stages loaded on an old order (no choice stored): stages stay as the routing has them.
- Complete outsource whose route has no Final QC: the stages before Packing go out, the form and the window warn.
- A job worker switched off or no longer marked Job worker after being picked: saving refuses, naming them.
- An SO with two MOs, one called off: Job Work Out lists only the open one and opens it directly.
- An MO on the floor whose outside stage was already sent: changing *How it's made* is refused with the reason.

---

### Task 1: Schema, migration, shared rule

**Files:**
- Modify: `packages/database/prisma/schema.prisma` (enum `MOMakeMode`; `ManufacturingOrder.makeMode`,
  `outsourceJobWorkerId`, `outsourceRate`; `MOStep.jobWorkerId`; back-relations on `Supplier`)
- Create: `packages/database/prisma/migrations/20261230120000_mo_how_made/migration.sql`
- Modify: `packages/shared/src/outsource.ts`
- Test: `tools/check-mo-how-made.ts` (pure part)

**Interfaces — Produces:**
- `type MakeMode = 'IN_HOUSE' | 'SOME_OUTSIDE' | 'COMPLETE_OUTSOURCE'`
- `interface JobWorkPlan { mode: MakeMode | null; jobWorkerId: string | null; rate: number | null; rows: Array<{ operationId: string; jobWorkerId: string | null; rate: number | null }> }`
- `planStages<T extends RouteStage & { operationId: string; execution: 'IN_HOUSE' | 'OUTSOURCED'; jobWorkerId?: string | null; ratePerPiece?: number | null }>(steps: T[], plan: JobWorkPlan): Array<{ execution; jobWorkerId: string | null; ratePerPiece: number | null }>` — same order as `steps`. `mode` null: unchanged. IN_HOUSE: all in our factory, no job worker. COMPLETE: `completeOutsourceCover(steps).outside` go out with `plan.jobWorkerId`, the rest ours. SOME: a stage whose process has a row goes out with the row's job worker and rate (rate kept when the row has none); a stage the routing already sends out stays out; the rest ours.
- `makeModeOf(steps, current: MakeMode | null): MakeMode` — rule 3 above.

- [ ] Step 1: pure checks — Our factory clears every outside stage; Complete sends Cutting…Kaj Button/Finishing out
  and keeps Final QC and Packing (the demo route RT-SH-WASH); Some sends Kaj Button with its row's worker and rate
  and keeps a routing-outside Washing; null leaves steps as given; makeModeOf keeps Complete on the exact cover with
  one worker, drops to Some when one stage changes or two workers, Our factory when none outside, never promotes.
- [ ] Step 2: run `npx tsx tools/check-mo-how-made.ts --pure` → FAIL (not defined).
- [ ] Step 3: implement; schema + migration (enum, 3 MO columns, 1 step column, two FKs `ON DELETE SET NULL`).
- [ ] Step 4: `--pure` PASS; `prisma migrate deploy` + `generate` on the local DB.
- [ ] Step 5: commit.

### Task 2: API — the choice on the MO, the plan on its stages

**Files:**
- Modify: `apps/api/src/routes/production.routes.ts` (`moBodySchema`, `createMo`, `editMo`, `moInclude`, `GET /orders/:id`; new `GET /orders/job-work-plan?bomId=`, `GET /orders/:id/job-work-plan`)
- Modify: `apps/api/src/services/route.service.ts` (`applyRouting`, `routeStepSchema`, `editRoute`, `routeFromRouting`)
- Create: `apps/api/src/services/moHowMade.service.ts`
- Test: `tools/check-mo-how-made.ts` (API part)

**Interfaces — Produces:**
- Body fields (create and edit): `makeMode?: MakeMode`, `outsourceJobWorkerId?: string | null`, `outsourceRate?: number | null`. Left out on edit: unchanged.
- `bomJobWorkPlan(db, bomId): Promise<JobWorkPlan & { jobWorkerName; rows[].process; rows[].jobWorkerName }>` — from the BOM's JOB_WORK cost rows: the complete row → COMPLETE; process rows → SOME; none → IN_HOUSE. A switched-off or non-job-worker supplier reads as none.
- `moJobWorkPlan(db, moId)`: the MO's stored choice, falling back to its BOM's plan for rows and rates.
- `applyMakePlan(tx, moId)`: planStages over the MO's steps with `moJobWorkPlan`; no-op when `makeMode` is null. Called at the end of `applyRouting` and `routeFromRouting`, and by `editMo` when the choice changed.
- `syncMakeMode(tx, moId)`: writes `makeModeOf(steps, makeMode)` when `makeMode` is not null. Called at the end of `editRoute`.
- `assertHowMadeOpen(tx, moId)` → `HOW_MADE_FIXED` (409) when a JobWorkChallan (not cancelled) or a JobWorkOrder (not DRAFT/CANCELLED) exists for the MO.
- `assertJobWorkers(tx, ids)` → `MO_JOB_WORKER_INACTIVE` (400) naming the supplier when one is switched off or not a job worker.
- `routeStepSchema.jobWorkerId?: string | null`; `editRoute` writes it on every stage (fixed ones too), null on an in-house stage.
- `moInclude.steps` adds `operationId, jobWorkerId, jobWorker {id,name}, workstationId, ratePerPiece`; the MO adds `outsourceJobWorker {id,code,name}`; `GET /orders/:id` adds `jobWorkOrderCount`.

- [ ] Step 1: API checks — a direct MO saved Complete with a job worker, routing RT-SH-WASH loaded → the cover's
  stages OUTSOURCED with that worker, Final QC and Packing in-house; Some + a BOM Kaj Button row → only Kaj Button out
  with its worker and rate; no choice sent → the routing's own stages; PATCH /route moving one stage in → the MO reads
  Some; a switched-off job worker refused; a floor job work order on the MO → changing the choice refused; the
  BOM plan endpoint returns the BOM's rows.
- [ ] Step 2: run → FAIL. Step 3: implement. Step 4: run → PASS; existing `check-mo-stages.ts`,
  `check-production-floor.ts`, `check-direct-mo.ts`, `check-preview-dry-run.ts`, `check-bom-job-work.ts` still pass.
- [ ] Step 5: commit.

### Task 3: Web — How it's made on the MO form, job workers in Set up stages

**Files:**
- Modify: `apps/web/src/components/production/ManufacturingOrderDialog.tsx`
- Modify: `apps/web/src/components/production/StagesDialog.tsx`, `apps/web/src/components/production/floor/types.ts`
- Modify: the API's flow steps select, wherever `Flow.steps` is served (adds `jobWorkerId`)

- MO form, Basic Details, beside *Whose material*: a three-way choice *Our factory · Some processes outside · Complete
  outsource*, preset from `GET /production/orders/job-work-plan?bomId=` for the first line's BOM (new orders only),
  with a line saying where the preset came from. Complete: job worker (SmartSelect of active job workers, with *Add as a
  new job worker* as in the BOM) and ₹/pc; a note when the route has no Final QC is left to Set up stages. Some: "Pick
  the outside stages and their job workers in Set up stages." Fixed (`HOW_MADE_FIXED` known from the MO) → read-only.
- Set up stages: on loading a routing for an MO with a choice, rows are planned with `planStages` and
  `GET /orders/:id/job-work-plan`; an outside row shows a *Job worker* select (default from the plan) beside the unit;
  the footer summary says the MO's choice. Rows send `jobWorkerId`.
- [ ] Browser check (Task 6) covers both. tsc clean. Commit.

### Task 4: API + Web — the MO's Job Work tab

**Files:**
- Create: `apps/api/src/services/moJobWork.service.ts` (`moJobWork(db, moId)`), route `GET /production/orders/:id/job-work`
- Create: `apps/web/src/components/production/MoJobWorkTab.tsx`
- Modify: `MoFlowStrip.tsx` (`MoTab` adds `'jobwork'`, shown between Materials and Stages when `facts.jobWork`),
  `ManufacturingOrderDetailDialog.tsx` (panel, facts, `?tab=jobwork`), `app/(dashboard)/production/orders/page.tsx`

**Interfaces — Produces:** `moJobWork` returns `{ mode, rows: Array<{ key, process, stages: string[], jobWorker: {id,name}|null, orders: Array<{ id, orderNumber, source, status }>, challans: Array<{ id, number, date }>, sent: Array<{ unit, qty }>, received, toInspect, accepted, rejected, returned, pending, short (each Array<{unit, qty}>), status: 'NOT_SENT'|'SENT'|'PART_BACK'|'BACK'|'SETTLED' }> }`.
Rows: one per outside stage (Complete: one row for the cover) and per job worker its orders went to (splits); store
orders match a stage by process, floor orders by stage; orders matching no stage get their own row. Figures from the
existing `orderLineFigures` / `floorOrderFigures`.

- [ ] Step 1: API check — an MO with Complete + worker and no orders → one row NOT_SENT; with a floor order on Kaj
  Button → that row's order and figures. Step 2–4 red/green. Browser: the tab shows and lists the row. Commit.

### Task 5: Job Work Out from the SO; "Customer's material"

**Files:**
- Modify: `apps/web/src/components/sales/SalesOrderDetailDialog.tsx` (button beside Plan production)
- Modify: `app/(dashboard)/production/orders/page.tsx` (`?make=<soId>&jobWork=1` → form preset; after save, open the MO on its Job Work tab)
- Modify (words only): `production/orders/page.tsx:544`, `ManufacturingOrderDialog.tsx:880,893`,
  `ManufacturingOrderDetailDialog.tsx:704`, `MoSummaryCard.tsx:98`, `print/docs/ManufacturingOrderDocument.tsx:106`,
  `sales/orders/page.tsx:540,765,854,977`, `SalesOrderDialog.tsx:2461`, `SalesOrderDetailDialog.tsx:481`,
  `SalesOrderDocument.tsx:245`
- [ ] Browser check covers the button for an SO with one MO and with none. Commit.

### Task 6: Browser check and finish

**Files:** Create `e2e/browser/mo-how-made.mjs` (local DB guard as `bom-job-work.mjs`; makes its own BOM job work row
and direct MO, cleans up).
- [ ] New MO → Complete outsource preset from the BOM, job worker shown → save → Set up stages shows Cutting…Finishing
  Outside with that job worker, Final QC and Packing Our factory → load → the MO window shows the Job Work tab with one
  Not sent row → an SO's Job Work Out opens the MO's tab. No page errors.
- [ ] Run all checks; reviewer pass on the branch; fix; LD Boards note; report to the owner.
