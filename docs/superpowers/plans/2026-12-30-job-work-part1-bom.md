# Job work Part 1 — BOM: rates, processes, job worker costing — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A BOM never fills a material rate or a process by itself, and its Job Work costing names a process and a
job worker, one by one or as one **Complete outsource** row (everything except Final QC and Packing).

**Architecture:** Build on what is there. `BOMCostLine` gains three optional columns (process, job worker, complete
flag); the existing BOM routes, cost builder and copy paths carry them through. The server's `priceBomLines` stops
falling back to the item's standard rate. The BOM form's existing rate box, process picker and Job Work table are
changed in place; one small shared helper decides which route stages a complete outsource covers.

**Tech Stack:** Express + Prisma 5.22 (Postgres, schema `ld_erp`), zod, Next.js 15 / React, `@ld-erp/shared`,
check scripts run with `npx tsx tools/check-*.ts`.

**Spec:** `docs/superpowers/specs/2026-12-30-job-work-from-orders-design.md` — Decisions 1–3 and "Part 1 — BOM"
(with the two corrections of 30 Dec 2026: the process stays optional; Approve stays refused without rates).

## Global Constraints

- Test on the local database only (`lderp_demo`, localhost:5433, API 5101, web 3301). Never the live database; never
  read from live. Every DB check refuses to run unless `SELECT current_database()` is `lderp_demo`.
- Code work happens in the worktree `C:/Users/User/Desktop/ld-erp-jobwork` (branch `feat/job-work-from-orders`). The
  main folder stays on `main`: its local servers (5000/3003) use the live database and must never load branch code.
- Existing records keep working: saved BOM rates, processes and free-text job work rows load, save and print as before.
- The migration only adds nullable columns and one boolean with a default. Safe to apply before the code.
- "No rate" means blank or 0 — the same rule the approval already uses (`BOM_NO_RATE`).
- The process on a material line stays optional (owner, 26 Dec 2026: "Both should remain optional").
- Complete outsource = every route stage except Packing and the QC stages after the last production stage; Final QC
  is the last of those. A route with none warns "This route has no Final QC stage" (owner, 30 Dec 2026).
- Commit titles carry `(LD-651)`; commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Words on screen: plain, short; "Use from Item", "No rate on the item", "Use rate card ₹X", "Complete outsource".

## Review Focus

1. Editing an **old BOM** whose job work rows are free text (no process id, no job worker): it must open, save and
   approve unchanged — Task 2 check "old row without operationId saves".
2. A job worker who is later **un-marked as job worker** (or a process later deactivated) on a saved BOM: re-saving
   that BOM must not fail — Task 2 check "supplier already on the BOM is kept".
3. **Copying** a BOM (Copy, Next version, material-process move) keeps the process, job worker and complete flag —
   Task 2 check on copy.
4. A line whose stored rate is **0** (made before this change, when the item had no rate) shows as "no rate" and is
   named in the save warning — Task 3 check and Task 4 flag.
5. The complete-outsource row next to **process rows**: never both; switching asks first — Task 2 schema check and
   Task 6 confirm.

---

### Task 0: Local workspace and test database (done 30 Dec 2026)

- [x] Main folder back on `main`; worktree `C:/Users/User/Desktop/ld-erp-jobwork` on `feat/job-work-from-orders`.
- [x] `pnpm install --frozen-lockfile`, `pnpm db:generate`; `cd e2e; PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install`.
- [x] `cd e2e; npm run db:start -- --init` (port 5433, `lderp_demo`); `prisma migrate deploy` with
  `DATABASE_URL=DIRECT_URL=postgresql://postgres:demo@localhost:5433/lderp_demo?schema=ld_erp` → 268 migrations.
- [x] Test data: `pnpm --filter @ld-erp/database seed:demo` (made-up demo masters and the seed's admin user; live
  masters are **not** copied).
- [ ] API from the worktree on 5101 with only local values in the shell (NODE_ENV=development, PORT, DATABASE_URL,
  DIRECT_URL, random JWT_SECRET / JWT_REFRESH_SECRET, FRONTEND_URL=http://localhost:3301, STORAGE_DRIVER=local and
  its three LOCAL_STORAGE_* values). Web on 3301 with NEXT_PUBLIC_API_URL=http://localhost:5101/api.

### Task 1: Which stages a complete outsource covers (shared)

**Files:**
- Create: `packages/shared/src/outsource.ts`; export from `packages/shared/src/index.ts`
- Create: `tools/check-bom-job-work.ts` (the `--pure` part)

**Interfaces:**
- Produces: `type RouteStage = { sequence: number; kind?: string | null; isQcStep?: boolean | null }` and
  `completeOutsourceCover<T extends RouteStage>(steps: T[]): { outside: T[]; ours: T[]; finalQc: T | null; production: number }`.
  QC = `kind === 'QC' || isQcStep`; Packing = `kind === 'PACKING'`; production = neither. `ours` = Packing + every QC
  stage after the last production stage; `finalQc` = the last of those QC stages, or null; `outside` = the rest, in
  route order. Input order does not matter (sorted by sequence).

- [ ] **Step 1: Write the failing checks** (`npx tsx tools/check-bom-job-work.ts --pure`):
  - Cutting 1, Stitching 2, Line QC 3 (QC), Washing 4 (OTHER), Finishing 5, Final QC 6 (QC), Packing 7 →
    outside = Cutting, Stitching, Line QC, Washing, Finishing; ours = Final QC, Packing; finalQc = Final QC.
  - Same stages given in reverse order → same answer.
  - Cutting, Stitching, Line QC, Finishing, Packing (no QC after production) → finalQc null; outside = first four.
  - A step with `isQcStep: true` on an OTHER process counts as QC.
  - Only QC + Packing stages → production 0, outside empty.
- [ ] **Step 2:** Run; expect FAIL (module missing).
- [ ] **Step 3:** Implement `completeOutsourceCover` in `packages/shared/src/outsource.ts`.
- [ ] **Step 4:** Run; expect all PASS.
- [ ] **Step 5:** Commit `Job work: which stages a complete outsource covers (LD-651)`.

### Task 2: A job work row names its process and job worker (database + API)

**Files:**
- Modify: `packages/database/prisma/schema.prisma` (BOMCostLine, Operation, Supplier back-relations)
- Create: `packages/database/prisma/migrations/20261230120000_bom_cost_line_job_worker/migration.sql`
- Modify: `apps/api/src/schemas/master.schemas.ts` (`bomCostLineSchema`, both `costLines` arrays)
- Modify: `apps/api/src/services/bom.service.ts` (`IncomingCostLine`, `costBom`)
- Modify: `apps/api/src/routes/master.routes.ts` (BOM include, `storedCostRows`, create, edit, copy, the new check)
- Modify: `apps/api/src/services/materialProcess.service.ts:299`, `apps/api/src/services/bomHistory.service.ts:75`
- Modify: `apps/api/src/routes/jobWorkOrders.routes.ts` (`/worker-processes` readable with Masters view)
- Test: `tools/check-bom-job-work.ts`

**Interfaces:**
- Produces: `BOMCostLine.operationId String?` (→ Operation, `onDelete: SetNull`), `supplierId String?` (→ Supplier,
  `onDelete: SetNull`), `completeOutsource Boolean @default(false)`; API rows carry `operationId`, `supplierId`,
  `completeOutsource`, `operation {id,name}`, `supplier {id,code,name}`.
- `IncomingCostLine` gains `operationId?`, `supplierId?`, `completeOutsource?`; `costBom` keeps them on JOB_WORK rows
  and writes `null / null / false` on LABOUR and OVERHEAD.
- zod: `bomCostLinesSchema = z.array(bomCostLineSchema).max(50).superRefine(...)`: at most one complete row; a
  complete row and process rows never together; `completeOutsource` only on JOB_WORK. Error code from the route
  for the job worker check: `BOM_NOT_JOB_WORKER` (400); unknown process: `INVALID_OPERATION` (400).
- Server: a row with `operationId` takes the process's department; a complete row has no department or process and
  is named "Complete outsource". A job worker must be marked Job worker, unless already on this BOM's rows.

- [ ] **Step 1: Failing checks** — pure: `costBom` passes the three fields on JOB_WORK and clears them on LABOUR;
  the array rule refuses two complete rows, a complete row with a process row, a complete LABOUR row, and accepts an
  old row with no `operationId`. DB/API (local only, admin from the demo seed): create a throwaway draft BOM with a
  JOB_WORK row {Embroidery, a job worker} → GET returns `operation.name` and `supplier.name`; a supplier that is not
  a job worker → 400 `BOM_NOT_JOB_WORKER`; Copy keeps the row's process and job worker; clean up only what it made.
- [ ] **Step 2:** Run; expect FAIL.
- [ ] **Step 3:** Schema + migration (ALTER TABLE ADD COLUMN ×3, two FKs ON DELETE SET NULL, index on supplierId).
  Apply locally with `prisma migrate deploy`; `pnpm db:generate`.
- [ ] **Step 4:** zod, `costBom`, `storedCostRows`, include (`operation`, `supplier`), create/edit (check + fill
  department from the process), copy paths (master.routes Copy, materialProcess), bomHistory cost key, worker-processes
  permission `[['inventory.jobwork'…existing], ['production','view'], ['masters','view']]`.
- [ ] **Step 5:** `pnpm --filter api exec tsc --noEmit`; run checks; expect PASS.
- [ ] **Step 6:** Commit `BOM job work: a process and a job worker on each row (LD-651)`.

### Task 3: The server never fills a rate (API)

**Files:**
- Modify: `apps/api/src/services/bom.service.ts` (`priceBomLines`)
- Modify: `apps/api/src/routes/master.routes.ts` (approve message ~4933)
- Test: `tools/check-bom-job-work.ts`

**Interfaces:**
- `priceBomLines` returns `unitCost: number | null` per line: the typed rate rounded to 4 places, else `null`;
  `totalCost` = `round(effectiveQty × (rate ?? 0), 2)`; a warning for every line with no rate or rate 0. Item
  standard rate is no longer read.
- Approve still refuses with `BOM_NO_RATE`; message ends "Type a rate on the line, or use Use from Item, before
  approving."

- [ ] **Step 1: Failing checks** — item with a standard rate, line with no typed rate → `unitCost` null, `totalCost`
  0, one warning; typed 0 → a warning; typed 95 → 95, no warning (calls `priceBomLines` against `lderp_demo`, reads
  only). API: approve a throwaway BOM with a rateless line → 409 `BOM_NO_RATE`, message contains "Use from Item".
- [ ] **Step 2:** Run; expect FAIL.
- [ ] **Step 3:** Implement; check every reader of a BOM line's `unitCost` handles null (sizes, colour costs,
  `toLineCreate`, sampling handover).
- [ ] **Step 4:** tsc + checks PASS. Also run `tools/check-bom-optional-department.ts`'s rule by hand: a line with a
  rate and no process still approves.
- [ ] **Step 5:** Commit `BOM: no rate is filled from the item by itself (LD-651)`.

### Task 4: The form never fills a rate; "Use from Item" (web)

**Files:**
- Modify: `apps/web/src/components/masters/BomFormDialog.tsx` (`rateFrom` callers 1554/1967, copy-match 2472,
  `priceOf` 2135–2160, `rateBox` 3117–3142, reuse panel 5484, rate column labels)
- Modify: `apps/web/src/components/masters/BomReviewDialog.tsx:87-96` (rateless wording)

**Interfaces:**
- `priceOf(line)` → `rate = typed ? Number(unitCost) : 0`; `needsRate = hasItem && (!typed || Number(unitCost) === 0)`;
  `standardRate` stays in the result for the link.
- `rateBox` placeholder `₹ / <unit>`; below it a link button **Use from Item** (fills `String(standardRate)`) or the
  words "No rate on the item"; hidden when frozen or the box already holds that rate.

- [ ] **Step 1:** Variant pick and Apply-to-selected give a different item a blank rate (no `rateFrom`); keep the
  "last bought" hint as information only.
- [ ] **Step 2:** Copy with colour match keeps the source's typed rates (remove the blanking map and its note).
- [ ] **Step 3:** `priceOf`, `rateBox`, reuse panel (no standard-rate fallback), review wording.
- [ ] **Step 4:** `pnpm --filter web exec tsc --noEmit` PASS; browser: new BOM line → empty rate box, link fills the
  item's rate, save warns naming the line, Approve refused with the new wording.
- [ ] **Step 5:** Commit `BOM form: rates start empty, Use from Item fills one (LD-651)`.

### Task 5: The form never fills a process (web)

**Files:**
- Modify: `apps/web/src/components/masters/BomFormDialog.tsx` (`processFor`, `withProcess` and callers 1552, 2891,
  2925, 3018; suggested fabric line 1277–1279; `putNewItem` 1874–1882)

- [ ] **Step 1:** Remove `processFor` / `withProcess`; each caller applies its patch as is; the suggested fabric line
  and a new item keep the line's own process (blank on a new line).
- [ ] **Step 2:** tsc PASS; browser: pick category, sub-category, item and variant on a new line → Process stays
  "Not set"; picking a process by hand still offers its stages.
- [ ] **Step 3:** Commit `BOM form: the process is picked by hand only (LD-651)`.

### Task 6: Job Work costing: process, job worker, Complete outsource (web)

**Files:**
- Modify: `apps/web/src/components/masters/BomFormDialog.tsx` (`EditCostRow`, `emptyCostRow`, `costingKey`, start
  rows 947, `fillFromRouting`, save payloads 2391/2620/2636–2665, a `jobWorkTable()` in place of `costTable('JOB_WORK')`)
- Modify: `apps/web/src/components/masters/RoutingFormDialog.tsx` (`bomStepsOf` 145–164)

**Interfaces:**
- Consumes: `completeOutsourceCover` (Task 1); `GET /inventory/job-work/orders/worker-processes`
  (`{jobWorkerId, operationId, process, rate, basis, varies}`); `GET /masters/suppliers?active=true&isJobWorker=true`.
- `EditCostRow` gains `operationId: string`, `supplierId: string`, `completeOutsource: boolean`; `costingKey` includes
  them; payloads send them.

- [ ] **Step 1:** Job Work table columns: Process (Masters → Processes; sets `operationId`, `name`, `departmentId`;
  an old free-text name shows marked "not in Routing Masters") · Job worker (those with a rate card for that process
  first; "show all job workers" when none match, amber note) · Rate / pc (+ "Use rate card ₹X" for a PER_PIECE card,
  ₹X/12 for PER_DOZEN) · Actions.
- [ ] **Step 2:** **Complete outsource** button: confirm before replacing process rows; one row (no process, a job
  worker, ₹/pc); under it "Goes out: … · Stays with us: Final QC, Packing" from the BOM's route (else the picked
  route), the warning "This route has no Final QC stage" when `finalQc` is null, or "Pick the BOM's route to see the
  stages" with no route. "Add job work" is hidden while the complete row is there; removing it brings it back.
- [ ] **Step 3:** `fillFromRouting` carries `operationId` on job work rows; routing form `bomStepsOf` matches a row
  by `operationId` first (department for old rows) and, for a complete row, marks the `outside` stages Outside.
- [ ] **Step 4:** tsc PASS; browser: add Embroidery with a job worker; switch to Complete outsource (asked first);
  save; reopen shows the same; copy keeps it.
- [ ] **Step 5:** Commit `BOM costing: job worker per process, and Complete outsource (LD-651)`.

### Task 7: Detail, print and review show it (web)

**Files:**
- Modify: `apps/web/src/components/masters/BomDetail.tsx` (cost lines ~504–550; line rate 451 shows "—" for null)
- Modify: `apps/web/src/app/(print)/print/bom/[id]/page.tsx` (cost lines ~142–152)

- [ ] **Step 1:** Job work rows read "Embroidery · A-1 Embroiders" / "Complete outsource · <job worker>"; a material
  with no rate shows "—" (detail and print).
- [ ] **Step 2:** tsc PASS; browser: detail and print of the test BOM.
- [ ] **Step 3:** Commit `BOM detail and print: the job worker on job work rows (LD-651)`.

### Task 8: Verify everything

- [ ] `pnpm --filter @ld-erp/shared exec tsc --noEmit`, `pnpm --filter api exec tsc --noEmit`,
  `pnpm --filter web exec tsc --noEmit` — all clean.
- [ ] `npx tsx tools/check-bom-job-work.ts --pure` and full run against the local API — all PASS.
- [ ] Browser walk on http://localhost:3301 (local data): new BOM, old BOM edit, copy, approve refused / approved,
  detail, print.
- [ ] Final review of the whole branch by a fresh reviewer; fix what is real.
- [ ] One LD Boards note on LD-651; tell Aditya: the sampling handover no longer fills blank rates from the item.
