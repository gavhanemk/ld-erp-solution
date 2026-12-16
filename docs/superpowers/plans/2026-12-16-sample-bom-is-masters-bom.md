# The Sample BOM Is the Masters BOM (part 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A sample's materials are typed once, in the Masters BOM form, as DRAFT BOMs of its development style. The sample's buying, issue, cost and tech pack work from rows built from those BOM lines. Handover hands the same BOMs to Masters for approval, without making a copy.

**Architecture:**
- **Database:** `SampleMaterial` gains `bomId` (FK to `bom`) and `sizeQty` (JSON, the per-size quantities). The round's specification lists the BOMs it is made from: `boms: [{ bomId, version, colours }]`.
- **Rows:** a pure shared function builds the round's material rows from those BOMs. The server rebuilds draft rows on every save through the existing `syncBomRows`.
- **Masters BOM rules:**
  - drafts are allowed for a style in sampling;
  - approval is refused until handover;
  - a BOM a released round was made from is a record, so changing it makes a new version.
- **The BOM form** (`BomFormDialog`) gains props to open preset to the sample's style.

**Tech Stack:** as part 1 (Express + Prisma, Next.js, zod, `.cjs` checks on scratch DB 55440).

**Spec:** `docs/superpowers/specs/2026-12-16-sampling-simplify-design.md`, sections "Part 2" and "Part 2 — decisions after reading the code".

## Global Constraints

- **Where:** worktree `C:\Users\Admin\Desktop\LD ERP Sampling Live`, branch `feat/sample-files-tech-pack`. Local commits only: no push, no PR.
- **Migrations:**
  - Never `migrate dev`, `db push`, `reset` or `prisma format`.
  - New migrations are applied to local DBs 55439, 55440 and 55441 only, with `migrate status` then `migrate deploy`.
  - Never hand-edit applied migrations.
- **Patch scripts:** write them with the Write tool, never a heredoc (heredocs lose backslashes). Grep after writing.
- **Screens and data:**
  - plain English; no `dark:` classes; `StepInput` for number boxes;
  - Save stays enabled and says what is missing;
  - every window in FormFrame;
  - no VHAGAR data.
- **Behaviour that must not change:**
  - Only APPROVED BOMs feed MOs, finished goods, job work and the MO cost sheet.
  - Production styles' BOMs behave as today.
  - A round with typed lines and no BOMs behaves as today: every existing check that sends `materials` arrays keeps passing unchanged.
- **Permissions:** writing a BOM needs Masters → BOM create/edit, as today. Saving the round's BOM list needs sampling edit.

## Review Focus

1. **A BOM edited in Masters while a draft round uses it.** The round's rows follow on the next sample save or open, with row settings kept. A released round's rows never change. Tested in Task 3.
2. **Two BOMs covering the same colour, or a made colour with no BOM.** Release is refused with plain messages naming the colours. Tested in Task 2/3.
3. **A row with a purchase order or an issue, and its BOM line removed.** This can only happen after release, which the record lock prevents. Release refuses a BOM change that would drop a row in use (`LINE_IN_USE` stays). Tested in Task 3.
4. **Handover of a colour whose BOM is still DRAFT.** Handover links that BOM. Accept waits for Masters approval. Approval is refused while the style is still in sampling, and allowed after the handover promotes it. Tested in Task 6.
5. **A user without Masters → BOM rights opens Materials.** They see the BOMs read only, with "Making or changing the BOM needs Masters → BOM rights". The "For this sample" settings are still saveable with sampling edit. Tested in Task 5 (browser).

---

### Task 1: Masters BOM rules for styles in sampling, and the link column

**Files:**
- Create: `packages/database/prisma/migrations/20261216140000_sample_material_bom/migration.sql`:
  - `ALTER TABLE "sample_materials" ADD COLUMN "bomId" TEXT, ADD COLUMN "sizeQty" JSONB;`
  - FK `sample_materials_bomId_fkey` → `"bom"("id")` `ON DELETE RESTRICT ON UPDATE CASCADE`;
  - index on `"bomId"`;
  - a header comment saying it is additive.
- Modify: `packages/database/prisma/schema.prisma`:
  - `SampleMaterial.bomId String?`, `bom BOM? @relation(fields: [bomId], references: [id], onDelete: Restrict)`, `sizeQty Json?`, `@@index([bomId])`;
  - `BOM.sampleMaterials SampleMaterial[]`.
  - Edit the text only; no `prisma format`. Then run `npx prisma generate`.
- Modify: `apps/api/src/routes/master.routes.ts`:
  - `assertBomRefsExist` (~4034): no longer refuses DEVELOPMENT;
  - approve (~4509): refuses DEVELOPMENT;
  - PATCH (~4352): refuses a record BOM;
  - DELETE (~4861): refuses a BOM a sample uses;
  - GET `/bom`, `/bom/:id`, and the POST/PATCH responses: add `sampleRecord: boolean`.
- Modify: `apps/api/src/lib/styleStage.ts`: add `bomNotYetApprovable(code)`.
- Create: `tools/check-sample-bom.cjs`. Set it up like `check-sample-carry-forward.cjs`, but mount `/masters` and `/sampling`, with a helper `bomFor(styleId, colours, lines)` that POSTs `/masters/bom`.

**Interfaces:**
- Produces:
  - `BOM` JSON field `sampleRecord: boolean`: true when any `SampleMaterial` with this `bomId` is on a round whose state is not DRAFT.
  - Error codes:
    - `BOM_SAMPLE_RECORD` (409): "This BOM is the record of sample <number> round <n>. Save your change as a new version."
    - `BOM_IN_SAMPLE` (409, on delete): "Sample <number> is made from this BOM."
    - `STYLE_IN_DEVELOPMENT` (409, on approve): "<code> is still in sampling. Its BOM is approved after the handover."

- [ ] **Step 1: Write failing checks** in `check-sample-bom.cjs`:
  - `'a draft BOM can be made for a style in sampling'`: POST `/masters/bom` for a sample's style → 201, `status: 'DRAFT'`.
  - `'a BOM of a style still in sampling is not approved'`: PATCH `/masters/bom/:id/approve` → 409 `STYLE_IN_DEVELOPMENT`.
  - `'a production style’s BOM still approves'`: unchanged behaviour → 200.
- [ ] **Step 2: Run, watch it fail.** Run: `DATABASE_URL=…55440… node tools/check-sample-bom.cjs`. Expected: FAIL with 409 `STYLE_IN_DEVELOPMENT` on the POST.
- [ ] **Step 3: Write and apply the migration.** Apply it to 55440, 55439 and 55441 (status, then deploy). Then implement the rules above. The record and in-use checks query `tx.sampleMaterial.findFirst({ where: { bomId, round: { state: { not: 'DRAFT' } } }, select: { round: { select: { revision: true, request: { select: { number: true } } } } } })`.
- [ ] **Step 4: Add the record and delete checks.** They can be exercised only after Task 3; add them in Task 3. Run the file. Expected: PASS 3. Run `check-sampling.cjs`. Expected: PASS 541.
- [ ] **Step 5: Commit**: "Masters BOM: drafts for styles in sampling, approval after handover; sample rows can name their BOM".

---

### Task 2: Rows from BOMs, as a pure shared function

**Files:**
- Create: `packages/shared/src/sampleBom.ts`. Export it from `packages/shared/src/index.ts`.
- Modify: `packages/shared/src/sampling.ts`:
  - `SampleBomLine` gains `bomId?: string | null`, `sizeQty?: Record<string, number> | null`;
  - `SampleSpecification` gains `boms: SampleRoundBom[]` (normalised to `[]`);
  - `requiredQtyFor` uses `sizeQty`;
  - `sampleSpecGaps` adds the cover gaps when `spec.boms.length`.
- Test: `tools/check-sampling-ui.cjs`.

**Interfaces:**
- Produces, in `sampleBom.ts`:
  - `export interface SampleRoundBom { bomId: string; version: string; colours: string[] }`. `colours` is the BOM's colours, as on the BOM; empty means every colour.
  - `export interface BomForSample { id: string; version: string; colors: string[]; color: string | null; lines: Array<{ componentItemId: string; component: string | null; departmentId: string | null; qtyPerUnit: number; wastagePercent: number; unitCost: number | null; categoryName: string | null; sizes: Array<{ sizeId: string; qtyPerUnit: number }> }> }`
  - `export function bomColours(b: BomForSample): string[]`: `colors` if non-empty, else `[color]` if set, else `[]` (every colour).
  - `export function materialsFromBoms(spec: Pick<SampleSpecification, 'colours'>, boms: BomForSample[], previous: SampleBomLine[]): SampleBomLine[]`. Per BOM and per line:
    - **Colour:** when the BOM covers every colour the round makes, one row with `colour: null`. Otherwise one row per covered colour the round makes, with that colour.
    - **Fields:** `component` = `line.component || categoryName || 'Material'`; `itemId`; `departmentId`; `qtyPerPiece` = `qtyPerUnit`; `wastagePct` = `wastagePercent`; `bomId`; `sizeQty` = sizes as a map, or null; `estRate` = `unitCost`.
    - **Carried from `previous`:** a row with the same `bomId`, `itemId`, colour and component (the n-th match takes the n-th previous) keeps its `id`, `source`, `requiredOverride`, `requiredQty`, `overrideReason`, `estRate` (when not null) and `remarks`. Otherwise the defaults are `source: 'PURCHASE'` and no override.
  - `export function bomCoverGaps(spec: Pick<SampleSpecification, 'colours' | 'boms'>): string[]`. For each colour with pieces and no BOM, the message `<colour> has no BOM yet. Make one, or add <colour> to a BOM.` For each colour covered by two BOMs, `<colour> is in two BOMs (v<a>, v<b>). Keep it in one.`
- `requiredQtyFor(line, spec)`: with `sizeQty`, the sum over the row colour's (or every colour's) sizes of `pieces(colour, size) × round4((sizeQty[size] ?? qtyPerPiece) × (1 + wastage/100))`, rounded with `round3`.

- [ ] **Step 1: Write failing checks:**
  - `'a BOM for every colour gives all-colour rows'`
  - `'a BOM for some colours gives a row per colour'`
  - `'per-size quantities count each size at its own quantity'`: M 2 pieces at 1.5, L 1 piece at 1.8, 0% wastage → 4.8.
  - `'a row found again keeps its source, override and remarks'`
  - `'a line with no part takes its category'`
  - `'cover gaps name the colour with no BOM and the colour in two'`
  - `'an old spec reads with no BOMs'`: `normaliseSpec({}).boms` deep-equals `[]`.
- [ ] **Step 2: Run, watch it fail.** Run: `node tools/check-sampling-ui.cjs`. Expected: FAIL (`materialsFromBoms` is not a function).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS, everything (195 + 7).
- [ ] **Step 5: Commit**: "Sample BOM: the round's rows built from its BOMs (colours, per-size quantities, settings kept)".

---

### Task 3: The round keeps its BOMs; rows rebuilt on save, frozen at release

**Files:**
- Modify: `apps/api/src/schemas/sampling.schemas.ts`:
  - `specFields.boms`: `z.array(z.object({ bomId: id, version: z.string().max(20), colours: z.array(z.string().max(60)).max(30) }).strict()).max(30)`;
  - the full schema defaults it to `[]`.
- Modify: `apps/api/src/services/sampling.service.ts`:
  - a new `roundBoms(tx, styleId, boms)` that loads and checks them;
  - SAVE_DRAFT, `completeSpec`, NEW_ROUND;
  - `sampleDetail` adds `bomsById`;
  - `syncBomRows` writes `bomId` and `sizeQty`.
- Test: `tools/check-sample-bom.cjs`.

**Interfaces:**
- Consumes: Task 2 `materialsFromBoms`, `bomCoverGaps`; Task 1 `sampleRecord`.
- Produces:
  - **`roundBoms`:** `async function roundBoms(tx: Tx, styleId: string, refs: SampleRoundBom[]): Promise<BomForSample[]>`. It refuses with `BOM_NOT_STYLE` (not this style's), `BOM_OBSOLETE` (OBSOLETE or inactive), and `BOM_TWICE`. The version and colours in each ref are refreshed from the BOM.
  - **Saving a draft:** SAVE_DRAFT and `completeSpec` with `spec.boms.length > 0` ignore the client's `materials` apart from per-row settings matched by `id`. They call `materialsFromBoms(spec, await roundBoms(...), mergedPrevious)`, then `syncBomRows`.
  - **`sampleDetail`:** `bomsById: Record<string, { id, version, status, colors, color, sampleRecord, lines: [{ componentItemId, itemName, component, qtyPerUnit, wastagePercent, sizes }] }>`. It holds every BOM named by any round of the request, read with sampling view.
  - **NEW_ROUND:** keeps `spec.boms` as it is.

- [ ] **Step 1: Write failing checks:**
  - `'a draft round takes its rows from its BOMs'`: SAVE_DRAFT `{ boms: [{ bomId, version: '1.0', colours: [] }] }` → the rows equal the BOM lines (item, qty), with `bomId` set.
  - `'a BOM changed in Masters is followed on the next save, row settings kept'`: set a row's `source: 'STORE'`, PATCH the BOM with a new qty, SAVE_DRAFT `{}` → new qty, still STORE, same row id.
  - `'release needs every colour in exactly one BOM'`
  - `'a released round’s BOM is its record: changing it is refused, a new version is not'`:
    - PATCH → 409 `BOM_SAMPLE_RECORD`;
    - POST `/masters/bom/:id/copy` → 201, version 1.1;
    - the released round's rows are unchanged.
  - `'a BOM a sample is made from is not deleted'`: 409 `BOM_IN_SAMPLE`.
  - `'a new round starts on the same BOMs, and saving it with the new version moves it'`
  - `'a BOM of another style is refused'`: `BOM_NOT_STYLE`.
- [ ] **Step 2: Run, watch it fail.** Expected: FAIL (the `boms` key is refused by the strict schema).
- [ ] **Step 3: Implement as listed.**
- [ ] **Step 4: Run.** Run `check-sample-bom.cjs`, `check-sampling.cjs`, `check-sample-sourcing.cjs`, `check-sample-making.cjs`, `check-sample-cost.cjs` and `check-sample-carry-forward.cjs`. Expected: all PASS; the old checks are unchanged.
- [ ] **Step 5: Commit**: "Sample round made from its BOMs: rows rebuilt on save, the BOMs kept as the record once released".

---

### Task 4: The BOM form opens preset to the sample's style

**Files:**
- Modify: `apps/web/src/components/masters/BomFormDialog.tsx`, with these new optional props:
  - `presetStyle?: { id: string; code: string; name: string; colors: string[]; sizeGroupId: string | null; brand?: { name: string } | null }`
  - `lockStyle?: boolean`
  - `presetColours?: string[]`
  - `onSavedBom?: (bom: Bom) => void`
  - `forSample?: boolean`
- Test: `tools/check-sampling-ui.cjs`, a source check in the existing `read()` + regex style; the behaviour is covered by Task 5's browser check.

**Interfaces:**
- Produces:
  - `presetStyle` is merged into the style list. The initial `styleId` is `record?.styleId ?? presetStyle?.id`.
  - `lockStyle` disables the picker.
  - `presetColours` ticks those colours on a new BOM.
  - `onSavedBom` is called with `res.data` after every successful save, including the new version made by revising.
  - `forSample`:
    - hides "New routing" and "Review and approve now";
    - the footnote says "Approved in Masters after the sample is handed over";
    - `revising` is also true when `record.sampleRecord`.

- [ ] **Step 1:** A failing source check: `BomFormDialog.tsx` declares the five props, and `revising` reads `sampleRecord`. Run it and watch it fail.
- [ ] **Step 2:** Implement. Run the UI checks and `tsc` (web). Expected: PASS, exit 0.
- [ ] **Step 3: Commit**: "BOM form: open preset to a sample's style; a sample's record BOM is revised as a new version".

---

### Task 5: Materials part: the round's BOMs, then "For this sample"

**Files:**
- Modify: `apps/web/src/components/sampling/spec/MaterialsTab.tsx`. The old table stays as `TypedMaterials` for a round with no BOMs.
- Create: `apps/web/src/components/sampling/spec/SampleBoms.tsx`
- Modify:
  - `specRules.ts`: `SpecDraft.boms`, plus `fromSpec`/`toSpec`/`changedTabs`;
  - `SampleSpecEditor.tsx`: pass the request's `bomsById` and style;
  - `types.ts`.
- Create: `scratchpad/guide/check-sample-bom.mjs` (browser, guide copy).

**Interfaces:**
- Consumes:
  - Task 3: `bomsById`, SAVE_DRAFT `boms`, and the rows' `bomId`;
  - Task 4: the props.
- Produces:
  - **`SampleBoms({ draft, update, request, style, canBom })`:**
    - a card listing the round's BOMs: version, colours, line count, status badge, and Edit/View;
    - "Make a BOM" opens `BomFormDialog` with `presetStyle`, `lockStyle`, `forSample`, `presetColours` = made colours with no BOM, and `onSavedBom` adding or replacing that BOM in `draft.boms`, then saving the draft;
    - a line naming made colours with no BOM;
    - when `!can('masters','create')`, the note `Making or changing the BOM needs Masters → BOM rights.`
  - **The "For this sample" table** (rows from the server), with these columns:
    - Part, Material and Colour (read only);
    - Qty/pc from the BOM (read only);
    - Required (worked out; Override with reason);
    - Source; Est. rate; Remarks.
  - **On a draft round with typed lines and no BOMs:** the button "Make the BOM from these lines", using the server action from Task 6.

- [ ] **Step 1:** A failing UI check: `toSpec(fromSpec(spec with boms))` keeps `boms`.
- [ ] **Step 2:** Implement. Run the UI checks and `tsc`.
- [ ] **Step 3:** Browser check `check-sample-bom.mjs`, 6 assertions:
  1. Materials shows "Make a BOM".
  2. The BOM form opens with the style locked and the made colours ticked.
  3. Saving adds the BOM card (v1.0, DRAFT).
  4. The "For this sample" rows match the BOM lines.
  5. Changing a row's Source to "From our store" and saving keeps it.
  6. A user without Masters → BOM rights sees the note and no Make button.

  Expected: PASS all 6. Restart the guide API first.
- [ ] **Step 4: Commit**: "Materials: the sample's BOMs from the Masters BOM form, and what to arrange for this sample".

---

### Task 6: Handover adopts the sample's BOM; old typed lines can become a BOM

**Files:**
- Modify: `apps/api/src/services/sampleHandover.service.ts`:
  - HANDOVER (~146-433): a `bomId` that is the approving round's own BOM for that colour may be DRAFT; no new BOM is made for it;
  - `handoverBomStatus` is unchanged.
- Modify: `apps/web/src/components/sampling/SampleHandover.tsx`:
  - each colour's default choice is "Its sample BOM v<x> (approved in Masters after handover)" when the round has one;
  - the plan line reads the same.
- Modify: `apps/api/src/services/sampling.service.ts`: a new action `MAKE_SAMPLE_BOM` on a draft round with typed lines and no BOMs:
  - typed lines that all apply to every colour give one BOM covering all colours;
  - otherwise one BOM per made colour, with the all-colour lines and that colour's lines;
  - it uses `bomVersionFor`/the POST rules, sets `spec.boms` and rebuilds the rows.
- Test: `tools/check-sample-bom.cjs`, `tools/check-sample-handover.cjs` (unchanged; it must still pass for the old path).

- [ ] **Step 1: Write failing checks:**
  - `'handover links the sample’s own BOM and makes no copy'`: the BOM count of the style is unchanged; the handover record `boms[0].bomId` equals the round's BOM.
  - `'accept waits for that BOM, which approves once the style is in production'`:
    - ACCEPT → `BOM_NOT_APPROVED`;
    - approve → 200;
    - ACCEPT → 200.
  - `'old typed lines become a BOM in one step'`
  - `'per-colour typed lines become a BOM per colour'`
- [ ] **Step 2: Run, watch it fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Run `check-sample-bom.cjs` and `check-sample-handover.cjs`. Expected: PASS both.
- [ ] **Step 5: Commit**: "Handover hands the sample's own BOM to Masters; old typed lines become a BOM in one step".

---

### Task 7: Masters screens say which BOMs are a sample's

**Files:**
- Modify: `apps/web/src/app/(dashboard)/masters/bom/page.tsx`: a badge `In sampling` when `style.stage === 'DEVELOPMENT'`.
- Modify: `apps/api/src/lib/bomList.ts`: include `style.stage` in the list row if missing.
- Modify: `apps/api/src/reports/definitions/bom-register.ts`: a `Stage` column, "In sampling" / "Production".

- [ ] **Step 1:** A failing check in `check-sample-bom.cjs`: GET `/masters/bom?q=<style code>` row carries `style.stage === 'DEVELOPMENT'`. Run it and watch it fail if the field is missing. If it is already present, ledger it and go on.
- [ ] **Step 2:** Implement the badge and the register column. Run `tsc` and the check.
- [ ] **Step 3: Commit**: "Masters → BOM and the BOM Register mark a sample's BOMs".

---

### Task 8: Whole suite, build, test copy

- [ ] **Step 1:** Run `bash scratchpad/suite.sh`, with `check-sample-bom` added after `check-sample-carry-forward`. Expected: every set `exit 0`.
- [ ] **Step 2:** Run `tsc` in `apps/api` and `apps/web`. Expected: exit 0.
- [ ] **Step 3:** Run `next build`. Expected: exit 0.
- [ ] **Step 4:** Run the browser checks `check-sample-bom.mjs`, `check-carry-forward.mjs` and `check-tech-pack.mjs`. Expected: all PASS.
- [ ] **Step 5:** Restart the test API (5102). The migration was applied to 55439 in Task 1.
- [ ] **Step 6:** Final whole-branch review, one fix pass, then report. The report gives the user:
  - what changed;
  - what to try on 3302;
  - four live migrations to run before merge: 20261215140000, 20261215160000, 20261216100000 and 20261216140000.
