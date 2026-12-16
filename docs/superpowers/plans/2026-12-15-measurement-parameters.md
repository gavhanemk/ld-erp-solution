# Measurement Parameters Master Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Masters → Measurement Parameters list that a sample's Measurements part picks points from, with "Add all <garment> points", "+ New point", and the how-to note on screen and on the quick tech pack.

**Architecture:** One new table (`measurement_parameters`) served by the generic `crudRouter` under `/masters`, readable by sample makers; one sampling route to add a point from a sample; the sample lookups carry the active points. The web side adds a MasterTable page and swaps the Measurements Point box for a searchable picker driven by small pure helpers in a new `measurePoints.ts`.

**Tech Stack:** Prisma + PostgreSQL (schema `ld_erp`), Express + zod (`apps/api`), Next.js 15 / React 19 (`apps/web`), `@ld-erp/shared`.

**Spec:** `docs/superpowers/specs/2026-12-15-measurement-parameters-design.md`

## Global Constraints

- Worktree `C:\Users\Admin\Desktop\LD ERP Sampling Live`, branch `feat/sample-files-tech-pack`. Commit locally only; no push, no PR.
- Migration `packages/database/prisma/migrations/20261215140000_measurement_parameters/migration.sql`, written by hand. Never `prisma migrate dev`, `db push`, reset or `prisma format`. Apply locally with `migrate deploy` only, to 55439, 55440 and 55441. Stop the APIs on 5102/5103 before `prisma generate`.
- Name: required, 2–100 characters, runs of spaces made one, unique however it is capitalised.
- Garment types: from Dropdown Lists → Garment Type, stored as the words; empty = all garments; matched with `sameGarment` (`@ld-erp/shared`).
- Tolerance ± 0–100, at most 2 decimals, may be empty. Unit `cm` or `in`, default `cm`. How to measure: up to 300 characters, empty saved as null.
- A round still stores a point by its name only (`specification.measurements` unchanged).
- Plain English on screen. No `dark:` classes. Every number box is a `StepInput`.

## Review Focus

1. A sample whose style has no garment type: the picker and "Add all" still work, offering only the all-garment points, with no "Add all null points" wording.
2. A round near the 200-point limit (`SAMPLE_MEASURE_MAX_POINTS`): "Add all" never goes past it and says how many it left out.
3. "+ New point" typed with other capitals or spaces than a master point: the master's point is used, no second row.
4. A point typed before the master existed: still shown, marked not in the master, kept on save.
5. A view-only user on Measurements: no "+ New point", no "Add all".

---

### Task 1: The table, the Masters API and the sample's routes

**Files:**
- Modify: `packages/database/prisma/schema.prisma` (new model after `LossReason`)
- Create: `packages/database/prisma/migrations/20261215140000_measurement_parameters/migration.sql`
- Modify: `apps/api/src/schemas/master.schemas.ts` (schemas beside the Dropdown Lists ones)
- Modify: `apps/api/src/routes/master.routes.ts` (crudRouter beside `/dropdown-values`)
- Modify: `apps/api/src/lib/accessCatalog.ts` (screen after `masters.dropdowns`)
- Modify: `apps/api/src/routes/sampling.routes.ts` (`POST /measurement-points` after `POST /colours`)
- Modify: `apps/api/src/services/sampling.service.ts` (`sampleLookups` returns `measurementPoints`)
- Create: `tools/check-measurement-parameters.cjs` (harness copied from `tools/check-sample-lists.cjs`, mounting `/masters` and `/sampling`, the `x-permissions` header as in `check-sampling.cjs`)
- Modify: `scratchpad/suite.sh` (add the new set)

**Interfaces:**
- Produces: Prisma model `MeasurementParameter { id, name @unique, garmentTypes String[] @default([]), tolerance Decimal? @db.Decimal(6,2), unit String @default("cm"), howToMeasure String?, sortOrder Int @default(0), isActive Boolean @default(true), createdAt, updatedAt }`, `@@map("measurement_parameters")`.
- Produces: `createMeasurementParameterSchema`, `updateMeasurementParameterSchema` (partial), and `measurementPointName` (the name rule, reused by the sampling route) in `master.schemas.ts`.
- Produces: `GET/POST/PATCH/DELETE /masters/measurement-parameters` (crudRouter: `uniqueFields: ['name']`, `searchFields: ['name', 'howToMeasure']`, `sortableFields: ['sortOrder', 'name', 'createdAt']`, default sort `sortOrder asc`, `readableAlsoBy: SAMPLE_STYLE_MAKERS`).
- Produces: `POST /sampling/measurement-points` body `{ name, tolerance?: number | null, unit?: 'cm' | 'in', garmentType?: string | null }` → `201 { data: MeasurementPointOption }` when made, `200` with the existing row when the name is already there in any capitals. Rights: `sampling:create` or `sampling:edit`.
- Produces: `sampleLookups(...).measurementPoints: MeasurementPointOption[]` where `MeasurementPointOption = { id: string; name: string; garmentTypes: string[]; tolerance: number | null; unit: 'cm' | 'in'; howToMeasure: string | null; sortOrder: number }`, active only, ordered `sortOrder, name`. Export the type from `packages/shared/src/sampling.ts`.

- [ ] **Step 1: Write the failing checks** in `tools/check-measurement-parameters.cjs` (names start `ZZ <stamp>`; delete them at the end):
  - `masters adds a point with its garment types, tolerance, unit and note`: POST `{ name: 'ZZ s  Chest ½', garmentTypes: ['Shirt'], tolerance: 1, unit: 'cm', howToMeasure: '1 cm below armhole' }` → 201; name saved `ZZ s Chest ½`.
  - `the same name in other capitals is refused`: POST `zz S chest ½` → 409.
  - `a unit, tolerance or name out of range is refused`: `unit: 'mm'` → 400; `tolerance: 101` → 400; `name: 'x'` → 400.
  - `sample makers read the master but cannot change it`: with `sampling:view,sampling:create,sampling:edit`, GET → 200, POST → 403.
  - `the sample lookups carry the active points`: `/sampling/lookups` has the point with `tolerance === 1`, `garmentTypes ['Shirt']`; a point PATCHed `isActive: false` is absent.
  - `a new point is added from a sample with its garment type`: sampler POST `/sampling/measurement-points { name: 'ZZ s Waist', tolerance: 0.5, unit: 'in', garmentType: 'Shirt' }` → 201, row has `garmentTypes ['Shirt']`.
  - `a point already in the master is returned, not added again`: sampler POST `{ name: 'zz s  WAIST' }` → 200, `data.name === 'ZZ s Waist'`, row count unchanged.
  - `only sample makers add a point from a sample`: `sampling:view` → 403.
- [ ] **Step 2: Run it and watch it fail.** `DATABASE_URL='postgresql://postgres@127.0.0.1:55440/lderp_sampling?schema=ld_erp' node tools/check-measurement-parameters.cjs` → Expected: first check fails with 404 (no route).
- [ ] **Step 3: Model + migration.** `CREATE TABLE "measurement_parameters"` in the `loss_reasons` style (`"garmentTypes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]`, `"tolerance" DECIMAL(6,2)`, `"unit" TEXT NOT NULL DEFAULT 'cm'`) plus `CREATE UNIQUE INDEX "measurement_parameters_name_key"`. A header comment saying it is additive and safe before the code. Stop 5102/5103, `migrate deploy` on 55440, 55439, 55441, `prisma generate`.
- [ ] **Step 4: Schemas, route, access screen, sampling route, lookups.** Garment types trimmed, blanks dropped, duplicates (by `sameGarment`) dropped, at most 30. The sampling route finds by `name` with `mode: 'insensitive'` inside one transaction before creating, and writes an audit row (`module: 'masters'`, `entityType: 'MeasurementParameter'`, `from: 'sample measurements'`) as `/colours` does. Lookups turn `tolerance` into a number.
- [ ] **Step 5: Run it and watch it pass**, then `npx tsc --noEmit -p .` in `apps/api` → exit 0.
- [ ] **Step 6: Commit** `Masters: Measurement Parameters (table, API, sample lookups)`.

### Task 2: The Masters page

**Files:**
- Create: `apps/web/src/app/(dashboard)/masters/measurement-parameters/page.tsx` (MasterTable, as `loss-reasons/page.tsx`)
- Modify: `apps/web/src/components/layout/Sidebar.tsx` (after `Dropdown Lists`)
- Test: `tools/check-sampling-ui.cjs`

**Interfaces:**
- Consumes: `/masters/measurement-parameters` from Task 1.
- Produces: page title `Measurement Parameters`, entity `Measurement point`.

- [ ] **Step 1: Failing check** `the Measurement Parameters page lists and edits the master` in `check-sampling-ui.cjs`: the page file has `resource="measurement-parameters"`, a `garmentTypes` field of `type: 'chips'` with `optionsFrom: { resource: 'dropdown-values', valueKey: 'label', labelKey: 'label', params: { list: 'GARMENT_TYPE', … } }`, `unit` options `cm`/`in`, `howToMeasure` textarea, and the sidebar has `href: '/masters/measurement-parameters'`. Run → fails (no file).
- [ ] **Step 2: Build the page.** Columns: Point (name), For (garment types joined, or `All garments`), Tolerance (`± 1 cm`, or `—`), How to measure (cut off with the hover slide), Order, Status. Form: Point name (placeholder `Chest ½`), For garment types (help `None ticked = every garment`), Tolerance ± (number), Unit (select, default cm), How to measure (textarea, placeholder `1 cm below the armhole, side seam to side seam`), Order in lists, Active. `allowDelete`. Empty message names Chest ½, Length and Sleeve.
- [ ] **Step 3: Run the UI checks** → pass; `npx tsc --noEmit -p .` in `apps/web` → exit 0.
- [ ] **Step 4: Commit** `Masters: Measurement Parameters page`.

### Task 3: Picking points on the sample, and the tech pack note

**Files:**
- Create: `apps/web/src/components/sampling/measurePoints.ts`
- Modify: `apps/web/src/components/sampling/types.ts` (`Lookups.measurementPoints`)
- Modify: `apps/web/src/components/sampling/spec/MeasurementsTab.tsx`
- Modify: `apps/web/src/components/sampling/SampleSpecEditor.tsx` (pass `garment={requestStyle?.category ?? null}` and `canAdd`)
- Modify: `apps/web/src/components/sampling/techPack.ts` (Measurements point cell)
- Test: `tools/check-sampling-ui.cjs`

**Interfaces:**
- Consumes: `MeasurementPointOption`, `Lookups.measurementPoints`, `POST /sampling/measurement-points`.
- Produces, in `measurePoints.ts`:
  - `pointChoices(master: MeasurementPointOption[], garment: string | null): MeasurementPointOption[]` — the garment's and the all-garment points first, then the rest; each group by `sortOrder`, then name.
  - `pointsToAdd(points: MeasurePoint[], master: MeasurementPointOption[], garment: string | null): { add: MeasurePoint[]; leftOut: number }` — the garment's and all-garment points not already on the round (same name, any capitals), in master order, capped at `SAMPLE_MEASURE_MAX_POINTS - points.length`.
  - `fromMaster(p: MeasurementPointOption): Pick<MeasurePoint, 'name' | 'tolerance' | 'unit'>` — tolerance as the box shows it (`''` when null).
  - `howToOf(name: string, master: MeasurementPointOption[]): string | null`.
  - `addAllLabel(garment: string | null): string` — `Add all Shirt points`, or `Add the points for any garment` without one.

- [ ] **Step 1: Failing checks** in `check-sampling-ui.cjs`, with a master of Chest ½ (Shirt, order 1, ±1 cm, note), Length (all garments, order 2), Waist (Trouser, order 1), Sleeve (Shirt, inactive is not in lookups so not listed):
  - `pointChoices` for `Shirt` → `['Chest ½', 'Length', 'Waist']`; for `null` → `['Length', 'Chest ½', 'Waist']`.
  - `pointsToAdd` for Shirt on a round with `chest ½` → adds only `Length`, `leftOut 0`; on a round with 199 points → adds 1, `leftOut 1`.
  - `fromMaster(Chest ½)` → `{ name: 'Chest ½', tolerance: '1', unit: 'cm' }`.
  - `howToOf('CHEST ½', master)` → the note; unknown name → `null`.
  - `addAllLabel('Shirt')`, `addAllLabel(null)` → the two strings above.
  - tech pack: a round with Chest ½ and lookups carrying its note → the Measurements row's first cell is `'Chest ½\n1 cm below armhole'`; a point with no note → the name alone.
  - `a view-only user is offered neither + New point nor Add all`: `MeasurementsTab.tsx` passes `onCreate` only under `canAdd` and renders the Add all button only under `canAdd`.
  Run → fails (module not found).
- [ ] **Step 2: `measurePoints.ts`** and the tech pack cell; run the UI checks → the new ones pass.
- [ ] **Step 3: MeasurementsTab.** Point box = `SmartSelect` over `pointChoices` (value = name; a name not in the master stays as an option marked `not in the master`); picking fills `fromMaster`; `onCreate` (only when `canAdd`) posts `/sampling/measurement-points` with the row's tolerance, unit and the garment, then fills the row and keeps the new point in the tab's own list; the how-to note under the box in muted small text; header button `addAllLabel(garment)` (only when `canAdd` and `pointsToAdd` has something) adds the points and notes `leftOut` when above 0. `canAdd = can('sampling', 'create') || can('sampling', 'edit')`.
- [ ] **Step 4: Run** `check-sampling-ui.cjs` → all pass; web `tsc` → exit 0.
- [ ] **Step 5: Commit** `Sampling: pick measurement points from the master; how-to on the tech pack`.

### Task 4: End to end on the test copy

**Files:**
- Create: `scratchpad/guide/check-measure-points.mjs` (pattern of `check-style-routing.mjs`; guide copy, web 3302 → API 5103)

- [ ] **Step 1: Browser check**:
  - Masters page: add `ZZ Chest ½` for Shirt, ±1 cm, with a note. It shows in the list.
  - New Shirt sample: in Measurements, **Add all Shirt points** adds it with tolerance 1 and the note visible.
  - Picking a point from the dropdown fills the tolerance.
  - Typing `ZZ Hem` and choosing **+ New point** adds it to the master (checked through the API).
  - A point saved through the API as `ZZ Typed before` (not in the master) shows marked `not in the master` and is still there after Save.
- [ ] **Step 2: Restart** 5102 and 5103 (WMI, `restart-test-api.ps1`, `guide-api.ps1`). Run the browser check → all PASS.
- [ ] **Step 3: Full suite** `scratchpad/suite.sh` → every set exit 0; earlier browser checks `check-style-routing.mjs`, `check-files-preview.mjs` → all PASS.
- [ ] **Step 4: Fresh whole-branch review** of Tasks 1–3 (one reviewer, most capable model); fix Critical/Important with a failing check first.
- [ ] **Step 5: Commit** any fixes; update memory; tell the owner the localhost steps and that the live migration must run before this merges.
