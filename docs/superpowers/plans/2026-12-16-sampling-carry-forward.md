# Sampling: enter once, carry forward (part 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Users stop retyping what Sampling already knows: points come from the master, the routing and colours fill themselves, construction lives in one table, the tech pack reference fills itself, and the style is the only home of season and garment type.

**Architecture:**
- The round's specification (JSON on `SampleRound`) gains three fields:
  - `constructionRows`: the construction table;
  - `reason`: why the round exists, held by the server;
  - `routeFrom`: the routing the route was filled from.
- The server fills these and the colour grid when the style is made, linked or edited, and at release.
- Shared pure helpers in `packages/shared` decide what the screens show, so the screen and the server agree.
- The tech pack stops holding its own construction rows and its own buyer style ref. It reads the specification and the request.

**Tech Stack:**
- API: Express + Prisma (PostgreSQL), zod schemas.
- Web: Next.js / React, SmartSelect.
- Checks: plain Node `.cjs` files under `tools/`, run against the local scratch DB 55440.

**Spec:** `docs/superpowers/specs/2026-12-16-sampling-simplify-design.md` (part 1)

## Global Constraints

- Work only in the worktree `C:\Users\Admin\Desktop\LD ERP Sampling Live`, branch `feat/sample-files-tech-pack`. Commit locally only; no push and no PR.
- Never run `prisma migrate dev`, `db push`, `migrate reset` or `prisma format`.
- Migrations go onto LOCAL databases only (55439, 55440, 55441) with `migrate status`, then `migrate deploy`.
- Plain English in every message. No `dark:` classes. Every number box is a `StepInput` or the existing `DecimalBox`. Save stays enabled and says what is missing.
- No VHAGAR data in checks.
- Write patch scripts with the Write tool, never heredocs, because heredocs lose backslashes. CRLF files: normalise line endings before matching.
- Existing behaviour outside the items below stays as it is. In particular, a route someone already changed is never overwritten by an automatic fill.
- Dropped from the design (tell the user):
  - "Handover links the tech pack": `Style.techPackUrl` only accepts a web address (`master.schemas.ts:440`), and sample files are private storage paths.
  - "Usual route order": `routeTemplate` already orders cutting → stitching → finishing → QC. The owner's odd route came from a routing made on the style form.

## Review Focus

1. **A released round from before this change, whose spec lacks the new fields.** It must read with `constructionRows: []`, `reason: ''`, `routeFrom: null`. Its typed construction text still shows, and its release check is not newly failed. Test in Task 2.
2. **A draft whose route was changed by hand, then the style is linked or made.** The route stays as typed. Test in Task 4.
3. **A colour at 0 pieces with a material line naming it.** Release is refused by the existing "works out to no quantity" rule, never silently released with the line orphaned. Test in Task 3.
4. **Editing the request when it has a style, with the season or garment type changed.** The change is refused with a message that names the style. The same value sent back saves fine. Test in Task 5.
5. **A tech pack draft saved before this change**, whose content still has `construction` and `cover.buyerStyleRef`. It opens, the old keys are ignored, and "changed since vN" is not raised by their removal alone. Test in Task 7.

---

### Task 1: Measurement points ship with a starter list; the dropdown stops listing its hint

**Files:**
- Create: `packages/database/prisma/migrations/20261216100000_measurement_points_starter/migration.sql`
- Modify: `apps/web/src/components/sampling/spec/MeasurementsTab.tsx` (the `<option value="">Pick a point…</option>` near line 235)
- Create: `tools/check-sample-carry-forward.cjs`. Set it up like `tools/check-measurement-parameters.cjs`: express app with `/sampling` and `/masters`, Super Admin user, local `lderp_sampling` guard, `ZZ <stamp>` names, and remove its own rows at the end.
- Modify: `C:/Users/Admin/AppData/Local/Temp/claude/c--Users-Admin-Desktop-LD-Cotton-ERP/f50f6f9f-2407-45af-aba1-c6b712d7d0e8/scratchpad/suite.sh`. Add `check-sample-carry-forward` after `check-tech-pack`.

**Interfaces:**
- Produces: `tools/check-sample-carry-forward.cjs`, with the helpers `call(method, path, body, perms)`, `act(requestId, action, data)` (reads the request's version and newest round, like `check-tech-pack.mjs`) and `newRequest(fields)`. Later tasks add their checks to this file.

- [ ] **Step 1: Write the failing check**

In `check-sample-carry-forward.cjs`:

```js
check('the master starts with the standard shirt and T-shirt points', () => {
  const byName = new Map(points.map((p) => [p.name, p]))
  for (const n of ['Chest ½', 'Bottom ½', 'Front length from HPS', 'Across shoulder', 'Sleeve length', 'Armhole (straight)'])
    assert.deepEqual([...byName.get(n).garmentTypes].sort(), ['Shirt', 'T-Shirt'], n)
  for (const n of ['Waist ½', 'Back length (centre back)', 'Collar length (neckband)', 'Cuff length (buttoned)'])
    assert.deepEqual(byName.get(n).garmentTypes, ['Shirt'], n)
  for (const n of ['Neck width', 'Front neck drop', 'Sleeve opening ½'])
    assert.deepEqual(byName.get(n).garmentTypes, ['T-Shirt'], n)
  assert.equal(Number(byName.get('Chest ½').tolerance), 1)
  assert.equal(byName.get('Chest ½').unit, 'cm')
  assert.ok(byName.get('Chest ½').howToMeasure.length > 10)
})
```

Here `points` = `(await call('GET', '/sampling/lookups')).data.measurementPoints`.

- [ ] **Step 2: Run it and watch it fail**

Run: `cd "/c/Users/Admin/Desktop/LD ERP Sampling Live" && DATABASE_URL='postgresql://postgres@127.0.0.1:55440/lderp_sampling?schema=ld_erp' node tools/check-sample-carry-forward.cjs`

Expected: FAIL. `byName.get('Chest ½')` is undefined, because the master is empty.

- [ ] **Step 3: Write the migration**

The header comment says it is data only, safe before the code, and keeps a point the company already named the same (`ON CONFLICT ("name") DO NOTHING`).

One `INSERT INTO "measurement_parameters" ("id","name","garmentTypes","tolerance","unit","howToMeasure","sortOrder","isActive","createdAt","updatedAt")` with fixed ids `mp-std-01` … `mp-std-20`, `unit` `'cm'`, `isActive` true, and both timestamps `CURRENT_TIMESTAMP`. The rows, in order (sortOrder 10, 20, … 200):

| # | name | garmentTypes | tol | how to measure |
|---|---|---|---|---|
| 1 | Chest ½ | Shirt, T-Shirt | 1 | Flat, 2.5 cm below the armhole, side seam to side seam. |
| 2 | Waist ½ | Shirt | 1 | Flat, at the narrowest point of the body, side to side. |
| 3 | Bottom ½ | Shirt, T-Shirt | 1 | Flat, along the hem, side seam to side seam. |
| 4 | Front length from HPS | Shirt, T-Shirt | 1 | From the high point of the shoulder straight down to the hem. |
| 5 | Back length (centre back) | Shirt | 1 | At centre back, from the collar seam down to the hem. |
| 6 | Across shoulder | Shirt, T-Shirt | 0.5 | From shoulder point to shoulder point, across the back. |
| 7 | Across back | Shirt | 0.5 | 12 cm below the collar seam, armhole seam to armhole seam. |
| 8 | Sleeve length | Shirt, T-Shirt | 0.5 | From the shoulder point along the sleeve to the cuff edge or sleeve hem. |
| 9 | Armhole (straight) | Shirt, T-Shirt | 0.5 | Straight, from the shoulder point to the underarm point. |
| 10 | Biceps ½ | Shirt, T-Shirt | 0.5 | Flat, 2.5 cm below the armhole, across the sleeve. |
| 11 | Cuff length (buttoned) | Shirt | 0.5 | Cuff buttoned and laid flat, edge to edge. |
| 12 | Cuff height | Shirt | 0.3 | At the middle of the cuff, from the sleeve seam to the edge. |
| 13 | Collar length (neckband) | Shirt | 0.5 | Neckband opened flat, from button centre to the far end of the buttonhole. |
| 14 | Collar point length | Shirt | 0.3 | From the collar seam to the tip of the collar point. |
| 15 | Collar band height (centre back) | Shirt | 0.3 | At centre back, the height of the neckband. |
| 16 | Sleeve opening ½ | T-Shirt | 0.5 | Flat, along the sleeve hem, edge to edge. |
| 17 | Neck width | T-Shirt | 0.5 | Seam to seam, between the two high points of the shoulder. |
| 18 | Front neck drop | T-Shirt | 0.3 | From the line between the high points down to the neck seam at centre front. |
| 19 | Back neck drop | T-Shirt | 0.3 | From the line between the high points down to the neck seam at centre back. |
| 20 | Neck rib width | T-Shirt | 0.2 | The width of the neck rib, at centre back. |

- [ ] **Step 4: Apply it to the three local databases**

For each of `55440`, `55439` and `55441`:

`cd "/c/Users/Admin/Desktop/LD ERP Sampling Live/packages/database" && DATABASE_URL='postgresql://postgres@127.0.0.1:<port>/lderp_sampling?schema=ld_erp' DIRECT_URL="$DATABASE_URL" npx prisma migrate status`, then the same with `migrate deploy`.

Expected: status lists `20261216100000_measurement_points_starter` as not yet applied. Deploy applies only that one.

- [ ] **Step 5: Run the check again.** Expected: PASS.

- [ ] **Step 6: Tidy the dropdown in `MeasurementsTab.tsx`**
- Make the empty option `<option value="" hidden>Pick a point…</option>`. SmartSelect keeps a hidden `''` option as the closed box's hint but leaves it out of the list (`SmartSelect.tsx:161-166`).
- When `master` has no active points, add `<option value="-none-" disabled>No points yet: add them in Masters → Measurement Parameters</option>`.

- [ ] **Step 7: Type-check and commit**

Run: `cd "/c/Users/Admin/Desktop/LD ERP Sampling Live/apps/web" && npx tsc --noEmit -p .`. Expected: no errors.

```bash
git add packages/database/prisma/migrations/20261216100000_measurement_points_starter tools/check-sample-carry-forward.cjs apps/web/src/components/sampling/spec/MeasurementsTab.tsx
git commit -m "Measurement Parameters start with standard shirt and T-shirt points; the point list no longer offers its hint as a choice"
```

---

### Task 2: The specification's new fields, and the release rules that change with them

**Files:**
- Modify: `packages/shared/src/sampling.ts`:
  - `SampleSpecification` (line 126);
  - `normaliseSpec` (line 476);
  - `sampleSpecGaps` (line 325).
- Modify: `apps/api/src/schemas/sampling.schemas.ts`:
  - `specFields` (line 144);
  - `sampleSpecificationSchema` (line 168).
- Modify: `apps/api/src/services/sampling.service.ts`:
  - create request (line 308): round 1 spec;
  - `NEW_ROUND` (line 1786): `reason` into the next round's spec;
  - the SAVE_DRAFT / SAVE_SPEC merge: keep the stored `reason`.
- Test: `tools/check-sample-carry-forward.cjs`, `tools/check-sampling.cjs`.

**Interfaces:**
- Produces, in `packages/shared/src/sampling.ts`:
  - `export interface SampleConstructionRow { area: string; seam: string; spi: number | null; finish: string; notes: string }`
  - `SampleSpecification` gains:
    - `constructionRows: SampleConstructionRow[]`
    - `reason: string`: why the round was started; '' for round 1. Set only by the server.
    - `routeFrom: string | null`: the routing the route was filled from.
  - `export const STARTING_CONSTRUCTION_AREAS = ['Collar', 'Sleeve', 'Cuff', 'Placket', 'Pocket'] as const`
  - `export function startingConstruction(): SampleConstructionRow[]`: one empty row per starting area.
  - `export function constructionFilled(row: SampleConstructionRow): boolean`: true when seam, finish or notes is non-blank, or spi > 0.
  - `export const SAMPLE_CONSTRUCTION_MAX_ROWS = 60`

- [ ] **Step 1: Write the failing checks**

In `check-sample-carry-forward.cjs`:
- `'a new request’s round 1 starts with the construction table'`: the new request's `rounds[0].specification.constructionRows.map(r => r.area)` deep-equals `['Collar','Sleeve','Cuff','Placket','Pocket']`. Its `reason` is `''` and its `routeFrom` is `null`.
- `'release needs a construction row or notes, not the old instructions text'`. Take a fully filled draft (build it as `check-tech-pack.mjs` does: style, colours, measurement, material) and set:
  - `construction: ''`;
  - every row empty;
  - `techPackRef: ''`.

  Then check both of these:
  - `RELEASE` is refused with a message containing `Fill in how the sample is made: a construction row, or notes.`, and no message mentions `tech pack reference`;
  - after `SAVE_DRAFT { constructionRows: [{ area: 'Collar', seam: '301 lockstitch', spi: 12, finish: '', notes: '' }] }`, the refusal no longer lists the construction message.
- `'a new round keeps why it was started'`. `NEW_ROUND` with the data `'Sleeve shortened 1 cm'` gives a new round whose `specification.reason === 'Sleeve shortened 1 cm'`. Then `SAVE_DRAFT { notes: 'x' }` leaves it as it is.
- `'an old saved spec reads with the new fields empty'`:

  ```js
  assert.deepEqual(
    [normaliseSpec({ construction: 'Old text' }).constructionRows, normaliseSpec({}).reason, normaliseSpec({}).routeFrom],
    [[], '', null]
  )
  ```

  `normaliseSpec` is required from `../packages/shared/src/sampling.ts`.

- [ ] **Step 2: Run and watch them fail.** Run the check file as in Task 1. Expected: FAIL on `constructionRows` undefined.

- [ ] **Step 3: Implement**
- **Shared types:** the new type, constants and helpers, with `normaliseSpec` defaults:
  - `constructionRows`: rows with text fields, and `spi` a whole number from 0 to 30, else null;
  - `reason`: text;
  - `routeFrom`: string or null.
- **`sampleSpecGaps`:**
  - Replace `Describe how the sample is made.` with `Fill in how the sample is made: a construction row, or notes.`. It is raised when `!spec.constructionRows.some(constructionFilled) && !spec.construction.trim()`.
  - Delete the `Give the tech pack reference.` gap.
- **Schemas:**
  - `specFields` gains:
    - `constructionRows: z.array(z.object({ area: draftText(60), seam: draftText(200), spi: z.number().int().min(0).max(30).nullable(), finish: draftText(200), notes: draftText(500) }).strict()).max(SAMPLE_CONSTRUCTION_MAX_ROWS)`
    - `routeFrom: z.string().max(100).nullable()`
  - `sampleSpecificationSchema` takes `construction: draftText(4000).default('')` and `techPackRef: draftText(1000).default('')`. `constructionRows` and `routeFrom` get defaults of `[]` and `null`.
  - `reason` is not accepted from the client (the schema stays `.strict()`).
- **Service:**
  - Round 1 starts with `constructionRows: startingConstruction(), reason: '', routeFrom: null`.
  - `NEW_ROUND` sets `reason` on `nextSpec`.
  - Wherever a draft is saved from the client's fields, `reason` is copied from the stored spec.

- [ ] **Step 4: Run the new checks and the existing sampling checks**

Run the carry-forward file, then `DATABASE_URL=… node tools/check-sampling.cjs`.

Expected:
- the new checks PASS;
- `check-sampling.cjs` fails only where it expects `Describe how the sample is made.` or `Give the tech pack reference.`. Change those expectations to the new wording, or to their absence, with a one-line comment `// 16 Dec 2026: construction table; tech pack reference fills itself`. Re-run until PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/sampling.ts apps/api/src/schemas/sampling.schemas.ts apps/api/src/services/sampling.service.ts tools/check-sample-carry-forward.cjs tools/check-sampling.cjs
git commit -m "Sample specification: construction table, the round's reason and where its route came from; tech pack reference no longer typed to release"
```

---

### Task 3: Colours fill themselves; a colour at 0 pieces is simply not made; the tech pack reference fills at release

**Files:**
- Modify: `apps/api/src/services/sampling.service.ts`:
  - `refitDrafts` (line 1067) and its three callers (CREATE_STYLE 2052, LINK_STYLE 2109, UPDATE_STYLE 2190);
  - `RELEASE` (line 1374).
- Modify: `packages/shared/src/sampling.ts`: colour gaps (lines 335-355), plus two helpers.
- Test: `tools/check-sample-carry-forward.cjs`, `tools/check-sampling.cjs`.

**Interfaces:**
- Consumes: `SampleSpecification` from Task 2.
- Produces, in `packages/shared/src/sampling.ts`:
  - `export function withoutUnmadeColours(spec: SampleSpecification): SampleSpecification`: drops colour rows with no pieces (`piecesFor({ colours: [row] }, null) <= 0`).
  - `export function techPackRefFrom(attachments: Array<{ fileName: string; kind: string; createdAt: string | Date; techPack?: { version: number } | null }>, typed: string): string`. It returns, in this order:
    1. the file name of the highest `techPack.version`;
    2. the newest `kind === 'TECH_PACK'` file's name;
    3. `typed.trim()`.
- `refitDrafts(tx, rounds, style, customerId, addColours: string[] = [])`: each colour in `addColours` that is not already a row is appended to every draft as `{ colour, sizes: [] }`.

- [ ] **Step 1: Write the failing checks**
- `'a new style’s colours are all in the grid, with no pieces'`. After `CREATE_STYLE` with `colors: ['White','Navy','Teal']`, the draft's `colours.map(r => r.colour)` deep-equals `['White','Navy','Teal']`, and every row has `sizes: []`.
- `'a colour added to the style joins the draft’s grid'`. `UPDATE_STYLE { colors: ['White','Navy','Teal','Sky'] }` adds a `Sky` row. A row the user already removed is not added back by an edit that does not add that colour.
- `'linking a style fills an empty grid with its colours'`. `LINK_STYLE` to a production style with colours fills an empty grid. It does not touch a grid that already has rows.
- `'0 pieces means not made: the gap asks for pieces of at least one colour'`:
  - all rows at 0 → gaps include `Enter the pieces of at least one colour.`;
  - no gap contains `has no pieces`.
- `'release keeps only the colours with pieces'`. White 2 pieces, Navy 0, Teal 0, with materials for all colours. RELEASE succeeds, and the released round's `specification.colours.map(r => r.colour)` deep-equals `['White']`.
- `'a material for a colour left at 0 still stops release'`. A material line with `colour: 'Navy'` while Navy is 0 → RELEASE is refused with a message containing `works out to no quantity`.
- `'release records the newest tech pack'`:
  - with tech pack version 1 made (use `makeVersion` from `tools/check-tech-pack.cjs`'s pattern), the released round's `techPackRef` equals that version's file name;
  - with no tech pack and an attachment of kind `TECH_PACK` named `buyer-pack.pdf`, it is `buyer-pack.pdf`;
  - with neither, it is the typed text.

- [ ] **Step 2: Run and watch them fail.** Expected: FAIL on the first check (the grid is empty after CREATE_STYLE).

- [ ] **Step 3: Implement**
- **`refitDrafts` callers:**
  - CREATE_STYLE passes `style.colors`.
  - LINK_STYLE passes `style.colors` only to drafts whose grid is empty. Do this inside `refitDrafts`: when `addColours` is the full list and the draft has no rows. Keep it simple: a flag `{ onlyWhenEmpty: true }`.
  - UPDATE_STYLE passes the colours in `updated.colors` that were not in `style.colors`, compared case-insensitively.
- **`sampleSpecGaps`:**
  - The "no colour" gap becomes `Enter the pieces of at least one colour.` (raised when `named.every(row => piecesFor({ colours: [row] }, null) <= 0)`).
  - The per-row `has no pieces` gap is deleted.
- **`RELEASE`:**
  - the spec it saves is `withoutUnmadeColours(spec)`, applied after the gaps check;
  - `techPackRef` is `techPackRefFrom(request attachments with techPack version, spec.techPackRef)`.
  - `sampleSpecificationSchema`'s `colours.min(1, …)` stays; the shared gap covers the all-zero case first.

- [ ] **Step 4: Run.** Run carry-forward and `check-sampling.cjs`. Expected:
- the new checks PASS;
- update `check-sampling.cjs` expectations that relied on `has no pieces` or `Add at least one colour to make.` (same comment rule as Task 2);
- re-run until PASS.

- [ ] **Step 5: Commit**

```bash
git commit -am "Sample colours fill from the style; a colour at 0 pieces is not made; release records the newest tech pack"
```

---

### Task 4: The route fills from the routing the style already has; handover reuses an unchanged one

**Files:**
- Modify: `apps/api/src/services/sampling.service.ts`:
  - `routeFromStyleForm` (line 751);
  - CREATE_STYLE and LINK_STYLE;
  - `sampleLookups` routings (line 2388): add steps.
- Modify: `packages/shared/src/sampleHandover.ts`: add `routeMatchesRouting`.
- Modify: `apps/web/src/components/sampling/SampleHandover.tsx` (lines 202-210).
- Modify: `apps/web/src/components/sampling/spec/RouteTab.tsx`: "Start from a routing" sets `routeFrom`; "Use the usual route" sets it to null.
- Modify: `apps/web/src/components/masters/StyleRoutingField.tsx` (line 279): the `forSample` helper text.
- Modify: `packages/shared/src/sampling.ts`: the lookups type for routings gains `steps`.
- Test: `tools/check-sample-carry-forward.cjs`, `tools/check-sampling-ui.cjs`.

**Interfaces:**
- Consumes: `SampleSpecification.routeFrom` (Task 2); `routingsFor(db, styleIds)` from `apps/api/src/services/route.service.ts:199`, which is already sorted best first and carries `problem`.
- Produces:
  - In `packages/shared/src/sampleHandover.ts`: `export function routeMatchesRouting(route: Array<{ operationId: string; execution: string }>, steps: Array<{ operationId: string | null; execution: string }>): boolean`. True when both have the same length, and the same `operationId` and `execution` in each position.
  - In `sampling.service.ts`: `async function routeFromStyle(tx: Tx, requestId: string, styleId: string): Promise<'filled' | null>`. It fills the newest DRAFT round's route from the first routing in `routingsFor(tx, [styleId])` with no `problem`, but only when that draft's route is untouched: empty, or `routeMatchesRouting(route, await routeTemplate(tx))`. It sets `routeFrom` to that routing's id.
  - `routeFromStyleForm` also sets `routeFrom`: to the picked id, or `null` for a routing made on the form.
  - Lookups `routings[]` gain `steps: Array<{ operationId: string | null; execution: string }>`, ordered by sequence.

- [ ] **Step 1: Write the failing checks**

Server:
- `'a new style with no routing picked takes its garment type’s routing'`. First create a routing through `/masters` for category `ZZ <stamp> Shirt`, with steps cutting → stitching → finishing. Then `CREATE_STYLE` with `category` set to that word and no `assignedRoutingId`. Expected:
  - the draft's `route.map(s => s.operationId)` equals that routing's step operations in order;
  - `routeFrom` equals its id.
- `'a route already changed is not replaced'`. `SAVE_DRAFT` a hand route (cutting, stitching) before `CREATE_STYLE`. After create, the route is unchanged and `routeFrom` stays `null`.
- `'linking a production style takes its own routing'`. `LINK_STYLE` to a production style that has a style-only routing. The route equals that routing's steps.
- `'lookups carry each routing’s steps'`. `lookups.routings.find(r => r.id === id).steps.length === 3`.

UI, in `tools/check-sampling-ui.cjs`:
- `routeMatchesRouting([{operationId:'a',execution:'IN_HOUSE'}],[{operationId:'a',execution:'IN_HOUSE'}]) === true`;
- `false` when the execution differs, when the order differs, and when the lengths differ.

- [ ] **Step 2: Run and watch them fail.** Expected: FAIL. The route is still the usual route after CREATE_STYLE.

- [ ] **Step 3: Implement**
- **CREATE_STYLE:** when `routeFromStyleForm` returns null, call `routeFromStyle`.
- **LINK_STYLE:** call `routeFromStyle` when a style is linked.
- **`SampleHandover.tsx`:**
  - The `category` filter uses `sameGarment` from `packages/shared/src/garment.ts`.
  - The default `routingId` is the latest made round's `spec.routeFrom`, when that routing is in `routings` and `routeMatchesRouting(round route, routing.steps)`. Otherwise it stays as it is today.
- **`RouteTab.tsx`:** "Start from a routing" stores `routeFrom: <id>`. "Use the usual route" stores `routeFrom: null`. The draft carries `routeFrom` through `fromSpec`/`toSpec` in `specRules.ts`.
- **`StyleRoutingField` `forSample` helper:** `Left as it is, the sample’s route follows this routing, unless the route was already changed.`

- [ ] **Step 4: Run.** Run carry-forward, `check-sampling-ui.cjs`, `check-sample-handover.cjs` and `check-sampling.cjs`. Expected: all PASS. Expectations that asserted the usual route stays after CREATE_STYLE when a category routing exists change, with the dated comment.

- [ ] **Step 5: Commit**

```bash
git commit -am "Sample route fills from the style's routing (its own, its garment type's, any style's) unless already changed; handover reuses it when unchanged"
```

---

### Task 5: The style is the one home for season and garment type; the request picks garment types from the same list

**Files:**
- Modify: `apps/api/src/services/sampling.service.ts`:
  - CREATE_STYLE, LINK_STYLE and UPDATE_STYLE: write `season` and `garmentCategory` onto the request;
  - `UPDATE_REQUEST` (line 1283): refuse a different value while a style is linked;
  - `sampleStyleSelect` (line 93): add `collarType`, `sleeveType`, `fit`, `gsm`, and `fabricItem: { select: { name: true } }`;
  - `sampleLookups`: add `garmentTypes`.
- Modify: `packages/shared/src/sampling.ts`:
  - `SampleRequestStyle` gains `collarType: string | null; sleeveType: string | null; fit: string | null; gsm: number | null; fabricItem: { name: string } | null`;
  - the lookups type gains `garmentTypes: string[]`.
- Modify: `apps/web/src/components/sampling/SampleRequestEditor.tsx` `TechPackFields`:
  - the garment category becomes a SmartSelect over `lookups.garmentTypes`, plus the current word if it is not in the list (labelled `<word> (not in Dropdown Lists)`);
  - with a new prop `fromStyle?: { code: string; season: string | null; category: string | null } | null`, season and garment show read-only with the hint `From style <code>. Change them with Edit style.`
- Test: `tools/check-sample-carry-forward.cjs`.

**Interfaces:**
- Produces: `lookups.garmentTypes: string[]` (active `GARMENT_TYPE` labels, A–Z), and the wider `SampleRequestStyle`. Task 6 and Task 7 read both.

- [ ] **Step 1: Write the failing checks**
- `'the request follows its style’s season and garment type'`:
  - after `CREATE_STYLE { season: 'SS-27', category: <garment> }`, the request's `season === 'SS-27'` and `garmentCategory === <garment>`;
  - after `UPDATE_STYLE { season: 'AW-27' }`, the request's season is `'AW-27'`.
- `'editing the request cannot change what the style holds'`:
  - `UPDATE_REQUEST` with `season: 'XX-99'` while linked → refused, with a message containing the style code and `Edit style`;
  - the same request edit sending the style's own season saves.
- `'lookups offer the garment types of Dropdown Lists'`. `lookups.garmentTypes` includes an active GARMENT_TYPE label made in the check (`ZZ <stamp> Kurta`), and leaves out an inactive one.
- `'the request’s style carries its construction facts'`. `request.style.collarType`, `.sleeveType`, `.fit`, `.gsm` and `.fabricItem?.name` equal what `CREATE_STYLE` was given.

- [ ] **Step 2: Run and watch them fail.** Expected: FAIL. The request keeps its own season.

- [ ] **Step 3: Implement as listed under Files.** The refusal message: `Season and garment type come from style <code>. Change them with Edit style.`

- [ ] **Step 4: Run.** Carry-forward and `check-sampling.cjs`: PASS. Web: `npx tsc --noEmit -p .`: no errors.

- [ ] **Step 5: Commit**

```bash
git commit -am "Sample request: season and garment type follow the style; garment types from Dropdown Lists"
```

---

### Task 6: The specification screen: construction table, the tech pack reference shown, colours ready

**Files:**
- Create: `apps/web/src/components/sampling/spec/ConstructionTable.tsx`
- Modify: `apps/web/src/components/sampling/spec/StyleColoursTab.tsx` (lines 142-189)
- Modify: `apps/web/src/components/sampling/specRules.ts`: `SpecDraft` gains `constructionRows: Array<SampleConstructionRow & { key: string }>`; `fromSpec`/`toSpec` carry it (keys made with `nextKey('c')`, dropped on save).
- Test: `tools/check-sampling-ui.cjs`, plus the browser check `scratchpad/guide/check-carry-forward.mjs`, written in the style of `check-tech-pack.mjs`.

**Interfaces:**
- Consumes: `techPackRefFrom` and `constructionFilled` (Tasks 2–3); `request.style` facts (Task 5).
- Produces: `export function ConstructionTable(props: { rows: Array<SampleConstructionRow & { key: string }>; onChange?: (rows: Array<SampleConstructionRow & { key: string }>) => void; readOnly?: boolean }): JSX.Element`. It has columns Area (free text with suggestions from `CONSTRUCTION_AREAS`), Seam, SPI (`StepInput`, whole number 0–30), Finish and Notes, plus Add row and Take off. It is read-only when `onChange` is missing or `readOnly` is set. Task 7 uses it read-only.

- [ ] **Step 1: Write the failing UI checks**

In `check-sampling-ui.cjs`:
- `toSpec(fromSpec(spec with two constructionRows))` returns the same two rows, without `key`.
- `techPackRefFrom` returns:
  - v2's name over v1's;
  - an uploaded `TECH_PACK` file when nothing is made;
  - the typed text when neither exists.

- [ ] **Step 2: Run and watch them fail.** Run: `node tools/check-sampling-ui.cjs`. Expected: FAIL (`constructionRows` is not carried).

- [ ] **Step 3: Implement the screen**
- **Round details:**
  - Milestone and Pattern reference stay as inputs.
  - **Tech pack reference** becomes a read-only line showing `techPackRefFrom(request.attachments, draft.techPackRef)`, or `None yet: make or upload one in Files` when it is empty.
  - Under the heading **Construction**:
    1. a read-only line of the style's facts: `Collar <x> · Sleeve <y> · Fit <z> · Fabric <name> · GSM <n>`, leaving out the empty ones;
    2. the `ConstructionTable` (editable);
    3. the old textarea, renamed **Construction notes**, not required, with the placeholder `Anything the table does not say`.
- **Colours grid:**
  - Rows arrive from the server, so nothing changes in the add-colour picker.
  - The small helper under the grid reads `A colour left at 0 is not made in this round.`

- [ ] **Step 4: Run.**
- `node tools/check-sampling-ui.cjs`: PASS.
- Web `tsc`: no errors.
- Browser check `scratchpad/guide/check-carry-forward.mjs` on the guide copy (web 3302 routed to API 5103), 6 assertions:
  1. a new style's three colours are rows in the grid;
  2. the construction table shows Collar, Sleeve, Cuff, Placket and Pocket;
  3. the style facts line shows the collar picked on the style;
  4. the tech pack reference reads `None yet…`;
  5. the measurement list shows `Chest ½` and an `Add all Shirt points` button;
  6. the list has no `Pick a point…` option.

  Expected: `PASS all 6`. Restart the guide API (`guide-api.ps1`) first, so it runs today's code.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/components/sampling/spec/ConstructionTable.tsx
git commit -am "Specification: one construction table with the style's facts above it; tech pack reference shown, not typed"
```

---

### Task 7: The tech pack reads construction, the buyer's style ref and the style's facts; "What changed" starts from the round's reason

**Files:**
- Modify: `packages/shared/src/techPack.ts`:
  - drop `construction` and `cover.buyerStyleRef` from `TechPackContent`, `emptyTechPackContent` and `normaliseTechPackContent`, which ignores them in old content;
  - `construction` stays in `TECH_PACK_SECTIONS` (the section is still printed).
- Modify: `apps/web/src/components/sampling/techPackForm.ts`:
  - `startDraft` (line 158);
  - `coverFacts` (line 254), which now takes the style's season and category first, falling back to the request's;
  - a new `roundReasonSince`.
- Modify: `apps/web/src/components/sampling/techPackPages.ts`:
  - the cover's buyer style ref comes from the request;
  - the construction page (line 104) reads `spec.constructionRows.filter(constructionFilled)`;
  - `techPackPrinted` includes `constructionRows`.
- Modify: `apps/web/src/components/sampling/techPack/TechPackParts.tsx`:
  - `CoverPart`: no buyer-style-ref input, and the description placeholder becomes `What the garment is, in a line`;
  - `ConstructionPart`: `ConstructionTable` read-only, plus the line `Change it in Specification → Style & colours.`
- Modify: `apps/web/src/components/sampling/techPack/TechPackWindow.tsx`:
  - `ownFields` (lines 88-90) lose the dropped keys;
  - start a new version with `roundReasonSince`;
  - a **Copy** chip for the round's reason, beside the buyer comments (line 485).
- Test: `tools/check-sampling-ui.cjs`, `tools/check-tech-pack.cjs`, `scratchpad/guide/check-tech-pack.mjs`.

**Interfaces:**
- Consumes: `SampleSpecification.constructionRows` and `.reason` (Task 2); `SampleRequestStyle` facts (Task 5); `ConstructionTable` (Task 6).
- Produces:
  - `export function roundReasonSince(rounds: Array<{ revision: number; specification: unknown }>, lastRevision: number | null): string`: the reason of the newest round whose revision is above `lastRevision` and whose `normaliseSpec(spec).reason` is non-blank, else `''`.
  - `coverFacts` rows gain `['Fabric', …]`, `['GSM', …]`, `['Collar', …]`, `['Sleeve', …]` and `['Fit', …]`, from `request.style`.

- [ ] **Step 1: Write the failing UI checks**
- `roundReasonSince([{revision:1,specification:{}},{revision:2,specification:{reason:'Sleeve shortened'}}], 1) === 'Sleeve shortened'`. With `lastRevision` 2 it returns `''`.
- `coverFacts(...)` with a style carrying `season 'AW-27'` and `category 'Shirt'`, on a request whose `season` is `'SS-27'`:
  - the row `Season` is `AW-27`;
  - the rows `Collar` and `Fabric` show the style's values.
- `normaliseTechPackContent({ construction: [{ area: 'Collar' }], cover: { buyerStyleRef: 'X', description: 'D' } })` has no `construction` key, and `cover.buyerStyleRef === undefined`.
- `techPackPages` for a spec with one filled construction row and one empty row prints a construction table with exactly one row.
- `techPackChangedSince`: content saved with the old keys, compared against the same content without them, is not "changed" (Review Focus 5).

- [ ] **Step 2: Run and watch them fail.** Run: `node tools/check-sampling-ui.cjs`. Expected: FAIL (`roundReasonSince` is not a function).

- [ ] **Step 3: Implement as listed under Files**
- `startDraft(request, userName, last, reason = '')`: a new version starts with `revision: { changed: reason }`.
- The window passes `roundReasonSince(request.rounds, versions[0]?.revision ?? null)`.

- [ ] **Step 4: Run**
- `check-sampling-ui.cjs` and `check-tech-pack.cjs`: PASS. Update the tech-pack checks that typed `cover.buyerStyleRef` or construction rows into content, with the dated comment.
- The browser check `scratchpad/guide/check-tech-pack.mjs`: drop its `Row 1 seam` step and add a check that the Construction section shows the spec's row. Expected: `PASS all`.

- [ ] **Step 5: Commit**

```bash
git commit -am "Tech pack reads construction, buyer style ref and style facts from the sample; What changed starts from the round's reason"
```

---

### Task 8: Whole suite, build, test copy

**Files:** none new.

- [ ] **Step 1: Run the whole suite.** Run: `bash scratchpad/suite.sh`. Expected: every set `exit 0`, including `check-sample-carry-forward`.
- [ ] **Step 2: Type-check both apps.** Run `npx tsc --noEmit -p .` in `apps/api` and in `apps/web`. Expected: no errors.
- [ ] **Step 3: Production build of the web app.** Run: `cd apps/web && npx next build > scratchpad/next-build.log 2>&1; tail -5 scratchpad/next-build.log`. Expected: build completes, no type or lint error.
- [ ] **Step 4: Bring the owner's test copy up to date.**
  - The migration was applied in Task 1.
  - Restart the test API (`restart-test-api.ps1`) and web (`restart-test-web.ps1`).
  - Expected: `/health` 200; `/sampling/requests/SMP-2627-0009` 200.
- [ ] **Step 5: Final review, then report.** The whole-branch review covers this plan's range. Report to the user:
  - what changed, in plain words;
  - what to try on http://localhost:3302;
  - the two items dropped from the design and why;
  - that the starter-points migration joins the two earlier ones, all to run on live before merge.
