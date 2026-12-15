# A sample's style on the Masters style form — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On a sample, Create development style / Edit style / Add colour open the Masters New Style form itself, saved through the sample, usable with Sampling rights alone, with "+ New colour" adding to Parameters → Colour.

**Architecture:** The shared form window (`MasterFormDialog`) gains a save of its own; the sample passes one that runs its CREATE_STYLE / UPDATE_STYLE actions. The Masters style save rules move from `master.routes.ts` into `lib/styleSave.ts`, called by both saves. The form's list reads accept Sampling create/edit as well as Masters view; a sampling route adds a colour through the same code Masters uses.

**Tech Stack:** Express + Prisma + zod (apps/api), Next.js 15 / React 19 (apps/web); checks are node scripts in `tools/` run against the scratch DB 55440; browser checks are Playwright scripts against the guide copy (web 3302 → API 5103).

**Spec:** `docs/superpowers/specs/2026-12-14-sample-style-masters-form-design.md`

## Global Constraints
- Same form, not a copy: the sample uses `styleFormFields` (apps/web/src/components/masters/styleFormFields.ts) with only the brand and colour fields swapped.
- Brand fixed to the request's brand; style name, garment type, season start from the request.
- One save makes/changes the style, links it, keeps it DEVELOPMENT, refits the draft — all or nothing.
- No Masters rights needed for a sample's style: list reads and "+ New colour" on a sample work with `sampling:create` or `sampling:edit`.
- The form's other "+ Add new" buttons keep their Masters rights.
- Plain English in every message; no `dark:` classes; no VHAGAR data in checks; no prettier/prisma format on shared files.
- Commit locally only; nothing pushed until the owner says so.

## Review Focus
1. Editing an older sample style whose colours were typed before the Colours master: they stay, the save is not refused.
2. A user with only `sampling:view`: the form's lists answer 403 and the sample offers no Create/Edit style.
3. A routing made on the form for a new sample style: saved with the style, or not at all if the style save fails.
4. A request with no garment category and the box left empty: refused with the existing "Name the garment…" message.
5. Adding a colour that exists in another capitalisation: refused with Masters' "Colour has … already" message, the picker then offers the existing one.

---

### Task 1: The Masters style save rules in one shared place

**Files:**
- Create: `apps/api/src/lib/styleSave.ts`
- Modify: `apps/api/src/routes/master.routes.ts` (the `/styles` crudRouter `create` and `beforeSave`, `newStyleRoutingSchema`)
- Test: `tools/check-style-codes.cjs` (unchanged; must stay green)

**Interfaces:**
- Produces:
  - `newStyleRoutingSchema` (moved here, exported)
  - `prepareStyleInput(input: Record<string, unknown>, before: Record<string, unknown> | null): Promise<Record<string, unknown>>` — the current `beforeSave` body: colours from the master, wash care, dropdown lists, fabric, routing assignable, brandType from brandId, BRAND_REQUIRED.
  - `createStyleRecord(tx: Prisma.TransactionClient, style: Record<string, unknown>, newRouting: z.infer<typeof newStyleRoutingSchema> | undefined, userId: string): Promise<{ created: Prisma.StyleGetPayload<{ include: typeof styleInclude }>; routing: { id: string } | null }>` — the current `create` body inside the transaction (code from `takeStyleCode` unless given, style, routing).
  - `styleInclude` exported from here (moved).

- [ ] **Step 1: Run the style checks before the move**
Run: `DATABASE_URL='postgresql://postgres@127.0.0.1:55440/lderp_sampling?schema=ld_erp' node tools/check-style-codes.cjs`
Expected: `8 style code checks passed`
- [ ] **Step 2: Move the rules into `lib/styleSave.ts` and have the Masters crudRouter call them** (no behaviour change; audit stays in the route).
- [ ] **Step 3: Rerun Step 1's command and the API type check** (`cd apps/api && npx tsc --noEmit -p .`). Expected: 8 passed, tsc exit 0.
- [ ] **Step 4: Commit** — "Styles: the Masters save rules in one shared place".

### Task 2: The form's lists readable with Sampling rights; a colour added from a sample

**Files:**
- Modify: `apps/api/src/middleware/auth.ts`, `apps/api/src/routes/master.routes.ts`, the crudRouter factory file, `apps/api/src/routes/sampling.routes.ts`
- Test: `tools/check-sampling.cjs`

**Interfaces:**
- Produces:
  - `requireAnyPermission(pairs: Array<[module: string, action: string]>)` middleware (403 message as `requirePermission`'s, naming the first pair).
  - crudRouter option `readableAlsoBy?: Array<[string, string]>` — list and single GET also pass for any pair.
  - `addParameterValue(db: Db, parameterId: string, name: string): Promise<{ id: string; name: string; code: string }>` in `apps/api/src/lib/parameterValues.ts`, the name clash + `nextValueCode` + sortOrder logic of `/parameter-values` create, which then uses it.
  - `POST /sampling/colours` `{ name: string(1..50) }` → `{ data: { id, name, code } }`, allowed with `sampling:create` or `sampling:edit`, audited; adds to the parameter whose code is `COLOUR`.
- Reads opened (`[['masters','view'],['sampling','create'],['sampling','edit']]`): `GET /masters/styles/colours`, `/styles/fabric-items`, `/styles/routing-choices`, `/size-groups` (list), `/dropdown-values` (list). `GET /masters/styles/next-code`: `[['masters','create'],['sampling','create'],['sampling','edit']]`.

- [ ] **Step 1: Write the failing checks** in `check-sampling.cjs`, with `perms = 'sampling:view,sampling:create,sampling:edit'` and a masters-path caller:
```js
check('a sampler can read the style form’s lists without Masters rights', () => {
  for (const r of [colours, sizeRuns, garments, nextCode, fabrics, routingChoices]) assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(viewOnlyColours.status, 403) // perms 'sampling:view'
})
check('a colour added from a sample joins Parameters → Colour, spelt once', () => {
  assert.equal(added.status, 201)
  assert.ok(coloursAfter.body.data.values.some((v) => v.name === 'ZZ Sea Green'))
  assert.equal(twice.status, 400)
  assert.match(twice.body.message, /has ZZ Sea Green \(/)
})
```
- [ ] **Step 2: Run** `node tools/check-sampling.cjs` (55440). Expected: FAIL — 403 on the first read.
- [ ] **Step 3: Implement** the middleware, the crudRouter option, `addParameterValue`, the route, and open the reads listed above.
- [ ] **Step 4: Rerun.** Expected: all check-sampling checks pass (previous count + 2).
- [ ] **Step 5: Commit** — "Sampling: the style form's lists and new colours with Sampling rights".

### Task 3: The sample's style actions take the Masters fields

**Files:**
- Modify: `apps/api/src/schemas/sampling.schemas.ts`, `apps/api/src/services/sampling.service.ts` (CREATE_STYLE, UPDATE_STYLE, `createDevelopmentStyle`), `tools/sampling-fixtures.cjs`
- Test: `tools/check-sampling.cjs`

**Interfaces:**
- Consumes: `prepareStyleInput`, `createStyleRecord`, `newStyleRoutingSchema` (Task 1).
- Produces:
  - `sampleCreateStyleSchema` = `createStyleSchema` without `code`, `brandId`, `brandType`, with `name: text(200)`, `sizeGroupId: id`, `newRouting: newStyleRoutingSchema.optional()`, `.strict()`.
  - `sampleUpdateStyleSchema` = the same fields, all optional, no `newRouting`, keeping its "Change at least one detail" refine.
  - CREATE_STYLE: `prepareStyleInput({ ...d, brandId: request.brandId, category, season }, null)` then `createStyleRecord(tx, { ...prepared, stage: 'DEVELOPMENT' }, d.newRouting, actor.id)`; link, refit, audit as now (and a Routing audit when one was made).
  - UPDATE_STYLE: `prepareStyleInput(d, style)` before its existing colour rules and update.

- [ ] **Step 1: Seed the Colours master** in `sampling-fixtures.cjs` with every colour name the sampling checks send to CREATE_STYLE / UPDATE_STYLE (grep `colors:` in `tools/check-sample*.cjs`).
- [ ] **Step 2: Write the failing checks** in `check-sampling.cjs`:
```js
check('a sample style takes the Masters form’s fields and stays in development', () => {
  assert.equal(made.status, 200, JSON.stringify(made.body))
  const s = made.body.data.style
  assert.deepEqual([s.stage, s.brandId, s.gsm, s.composition, Number(s.mrp)], ['DEVELOPMENT', request.brandId, 120, '100% Cotton', 1499])
})
check('a sampler without Masters rights makes the style', () => assert.equal(madeBySampler.status, 200))
check('a colour not in the Colours master is refused, in Masters’ words', () => {
  assert.equal(unknownColour.status, 400)
})
check('an older sample style keeps a colour typed before the Colours master', () => assert.equal(editOld.status, 200))
check('a routing made on the form is saved with the sample style', () => assert.ok(withRouting.body.data.style.assignedRoutingId || routingRow))
```
- [ ] **Step 3: Run** the check. Expected: FAIL — `Unrecognized key(s) in object: 'gsm'…`.
- [ ] **Step 4: Implement** the schemas and both actions.
- [ ] **Step 5: Run all 14 sampling check sets** (`scratchpad/suite.sh`). Expected: every set exit 0.
- [ ] **Step 6: Commit** — "Sampling: a sample's style saved with the Masters rules and fields".

### Task 4: The Masters form on the sample

**Files:**
- Modify: `apps/web/src/components/masters/MasterFormDialog.tsx`, `apps/web/src/components/masters/StyleColourPicker.tsx`, `apps/web/src/components/masters/VariantMatrix.tsx` (`ValuePicker`), `apps/web/src/components/sampling/SampleStyleCard.tsx`
- Create: `apps/web/src/components/sampling/sampleStyleFields.ts`
- Test: `tools/check-sampling-ui.cjs`; browser check `scratchpad/guide/check-style-form.mjs`

**Interfaces:**
- Consumes: CREATE_STYLE / UPDATE_STYLE payloads (Task 3), `POST /sampling/colours` (Task 2).
- Produces:
  - `MasterFormDialog` props `save?: (payload: Record<string, unknown>) => Promise<{ notice?: string } | void>` (used in place of the resource client) and `submitLabel?: string`.
  - `StyleColourPicker` props `mayAdd?: boolean`, `addColour?: (name: string) => Promise<Value>`; `ValuePicker` prop `addValue?: (name: string) => Promise<Value>`.
  - `sampleStyleFields(opts: { brandName: string }): FormField[]` — `styleFormFields` in the same order, `brandId` as a readout of `brandName` (not sent), `colors` rendering `StyleColourPicker` with `mayAdd: can('sampling','create') || can('sampling','edit')` and `addColour` posting to `/sampling/colours`.
  - SampleStyleCard: Create development style / Edit style / Add colour open `MasterFormDialog` with `sampleStyleFields`, titles as today, `submitLabel` "Create development style" or "Save style", `initialValues` `{ brandId, name: request.buyerStyleRef || request.title, category: request.garmentCategory, season: request.season }`, `record` = the linked style when editing; `save` strips `code`, `codePreview`, `brandId` and runs CREATE_STYLE or UPDATE_STYLE.

- [ ] **Step 1: Write the failing UI check:**
```js
check('a sample’s style form is the Masters style form', () => {
  const masters = require('../apps/web/src/components/masters/styleFormFields.ts').styleFormFields
  const sample = require('../apps/web/src/components/sampling/sampleStyleFields.ts').sampleStyleFields({ brandName: 'Example Studio' })
  assert.deepEqual(sample.map((f) => [f.name, f.section]), masters.map((f) => [f.name, f.section]))
  assert.equal(sample.find((f) => f.name === 'brandId').type, 'readout')
})
```
- [ ] **Step 2: Run** `node tools/check-sampling-ui.cjs`. Expected: FAIL — cannot find `sampleStyleFields.ts`.
- [ ] **Step 3: Implement** the props, `sampleStyleFields`, and the SampleStyleCard swap (remove the old `StyleWindow` and `ColourChips` once unused). Check each other "+ Add new" in the form (size run, fabric, wash care, dropdown lists, routing edits) shows only with its Masters right (`can('masters…','create')`); add the check where a picker lacks it.
- [ ] **Step 4: Run** the UI check and `cd apps/web && npx tsc --noEmit -p .`. Expected: pass, exit 0.
- [ ] **Step 5: Browser check** `check-style-form.mjs` (guide copy): on a new draft sample, Create development style shows sections Style, Construction, Size & Colour, Retail Label, Routing; Brand reads "Example Studio"; "+ New colour" adds "ZZ Sea Green" and ticks it; save → the sample shows `LDCM-…` and the list's Style No shows it. Expected: `PASS`.
- [ ] **Step 6: Commit** — "Sampling: a sample's style made on the Masters style form"; restart the test API; show the owner on localhost:3302 and wait for their OK.

### Task 5: Release checks
- [ ] Run the 14 sets, both type checks and `next build`; update the picture guide's style shots if the owner asks; update memory. Commit; no push until the owner says.
