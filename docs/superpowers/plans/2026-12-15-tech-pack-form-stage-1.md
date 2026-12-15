# Tech Pack Form — Stage 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A sample's tech pack is made in a form — Cover, Technical sketches, Construction, Bill of materials, Colourways, Measurement sheet — saved as a draft and made into numbered PDF versions filed in Files.

**Architecture:** One new table `sample_tech_packs` holds the request's draft (version 0) and its made versions (1, 2…). The draft is saved by its own route (no sample version change); Make PDF uploads the browser-made PDF and records it through a new sample action `MAKE_TECH_PACK`. The web side has pure helpers (`techPackForm.ts`, `techPackPages.ts`) checked in Node, a window in `components/sampling/techPack/`, and the Files block's Create tech pack part.

**Tech Stack:** Prisma + PostgreSQL, Express + zod, Next.js 15 / React 19, jsPDF + jspdf-autotable, `@ld-erp/shared`.

**Spec:** `docs/superpowers/specs/2026-12-15-tech-pack-form-design.md`

**Stage 2 (a later plan):** Artwork, Labels and packing, Fit comments and revisions, Quality; the "changed since vN" note; the letterhead logo and wash-care symbols; removing "Quick tech pack from the specification".

## Global Constraints

- Worktree `C:\Users\Admin\Desktop\LD ERP Sampling Live`, branch `feat/sample-files-tech-pack`. Commit locally only; no push, no PR.
- Migration `packages/database/prisma/migrations/20261215160000_sample_tech_packs/migration.sql`, hand-written; never `migrate dev`, `db push`, reset or `prisma format`; `migrate deploy` on local 55440, 55439, 55441 only; stop 5102/5103 before `prisma generate`.
- Section order and names (spec): 1 Cover, 2 Technical sketches, 3 Construction, 4 Bill of materials, 5 Colourways, 6 Measurement sheet (stage 1); 7 Artwork, 8 Labels and packing, 9 Fit comments and revisions, 10 Quality (stage 2).
- Materials, measurements, colours and pieces are read from the sample's specification, never typed in the tech pack.
- A tech pack covers every colour of the style: each colour from the newest round that makes it; a colour whose newest decision is DROPPED or REJECTED is left out.
- Only the latest round's tech pack is drafted or made; never on a cancelled request; allowed after handover.
- A made version's PDF does not count toward `SAMPLE_MAX_FILES` (20) and cannot be removed.
- File name: `Tech pack <sample no> R<round> v<version> <dd-Mon-yyyy>.pdf`.
- Plain English; no `dark:`; StepInput for number boxes; the window is a FormFrame; works at phone width.

## Review Focus

1. Two windows editing the same draft: the second save is refused ("changed in another window"), never overwriting silently.
2. A sketch whose picture was removed from Files: the form marks it, the PDF leaves it out with "Picture no longer in Files", nothing breaks.
3. A round with no colours, materials or measurements yet: those pages print "None yet", the PDF is still made.
4. Make PDF when the request already has 20 files, and on a round with a handover: it still works.
5. Unsaved specification changes: Make PDF waits (the existing `held` text), Save draft does not.

---

### Task 1: The table, the shared shape, and the draft routes

**Files:**
- Create: `packages/shared/src/techPack.ts` (+ `export * from './techPack'` in `packages/shared/src/index.ts`)
- Modify: `packages/database/prisma/schema.prisma` (model after `SampleCharge`), relations on `SampleRequest`, `SampleRound`, `SampleAttachment`
- Create: `packages/database/prisma/migrations/20261215160000_sample_tech_packs/migration.sql`
- Modify: `apps/api/src/schemas/sampling.schemas.ts` (`techPackContentSchema`, `techPackDraftSchema`)
- Modify: `apps/api/src/routes/sampling.routes.ts` (`GET /:id/tech-packs`, `PUT /:id/tech-packs/draft`, `GET /print-header`)
- Create: `apps/api/src/services/sampleTechPack.service.ts`
- Create: `tools/check-tech-pack.cjs` (harness as `tools/check-measurement-parameters.cjs`; makes its own request through `POST /sampling`)
- Modify: scratchpad `suite.sh` (add the set)

**Interfaces:**
- Produces (shared): `TECH_PACK_SECTIONS` (10 keys, in order: `cover, sketches, construction, materials, colourways, measurements, artwork, labels, revisions, quality`), `TechPackSection`, `TECH_PACK_SECTION_LABEL`, `TECH_PACK_STAGE_ONE` (first six), `SKETCH_VIEWS` (`FRONT, BACK, SIDE, DETAIL, OTHER`) with labels, `CONSTRUCTION_AREAS` (`Collar, Cuff, Placket, Pocket, Side seam, Sleeve, Hem, Yoke, Other`), `COLOURWAY_COMPONENTS` (`Body fabric, Thread, Buttons, Labels, Zip, Print`), and
  ```ts
  interface TechPackContent {
    include: Partial<Record<TechPackSection, boolean>>
    cover: { madeBy: string; buyerStyleRef: string; description: string; frontSketch: string | null; backSketch: string | null }
    sketches: Array<{ key: string; attachmentId: string; view: SketchView; title: string; callouts: string[] }>
    construction: Array<{ key: string; area: string; seam: string; spi: number | null; finish: string; notes: string }>
    materials: Array<{ lineId: string; component: string; itemId: string; colour: string | null; supplierRef: string; placement: string }>
    colourways: Array<{ key: string; component: string; cells: Record<string, string> }> // cells keyed by colourKey
  }
  ```
  `emptyTechPackContent(): TechPackContent`, `normaliseTechPackContent(raw: unknown): TechPackContent` (tolerant reader; unknown fields dropped).
- Produces (DB): `SampleTechPack { id, requestId, roundId, version Int (0 = draft), content Json, printed Json?, attachmentId String? @unique, madeById String?, madeByName String?, updatedByName String, madeAt DateTime?, createdAt, updatedAt }`, `@@unique([requestId, version])`, `@@index([roundId])`, `@@map("sample_tech_packs")`. FKs: request RESTRICT, round RESTRICT, attachment RESTRICT.
- Produces (API): `GET /sampling/:id/tech-packs` (sampling view) → `{ draft: { roundId, content, updatedAt, updatedByName } | null, versions: Array<{ id, version, roundId, revision, attachmentId, fileName, madeAt, madeByName }>, lastContent: TechPackContent | null }` (versions newest first; `lastContent` is the newest version's content, for a new draft to start from). `PUT /sampling/:id/tech-packs/draft` (sampling create or edit) body `{ roundId, content, base: string | null }` → `{ draft }`. `GET /sampling/print-header` (sampling view) → `getPrintHeader('STP')`.

- [ ] **Step 1: Failing checks** in `tools/check-tech-pack.cjs`:
  - `a new sample has no tech pack yet`: GET → `{ draft: null, versions: [] }`.
  - `a draft is saved and read back without changing the sample’s version`: PUT `{ roundId, content: { ...cover madeBy 'Priya', construction [{ area:'Collar', seam:'301 lockstitch', spi:12 }] }, base: null }` → 200; GET returns it; request `version` unchanged.
  - `a second window’s save is refused`: PUT with `base: null` again → 409 `STALE_TECH_PACK`; PUT with the returned `updatedAt` → 200.
  - `only the latest round’s tech pack is saved`: PUT with a `roundId` that is not the request's latest round (a round id of another request) → 409 `SAMPLE_RULE`.
  - `a cancelled sample’s tech pack is not saved`: after `CANCEL` → 409 `SAMPLE_RULE` "This request is cancelled.".
  - `the form’s limits are kept`: 13 sketches → 400; a callout of 201 characters → 400; `spi: 31` → 400.
  - `viewers read the tech pack but do not save it`: `sampling:view` GET → 200, PUT → 403.
  - `the print header is read with Sampling rights`: `sampling:view` GET `/sampling/print-header` → 200 with `company.name`.
  Run on 55440 → fails (404).
- [ ] **Step 2: Shared shape, model, migration** (FK and index style of `20261125101000_sampling_cost`); `migrate status` then `deploy` on 55440, 55439, 55441; `prisma generate`.
- [ ] **Step 3: Schemas, service, routes.** Limits: sketches ≤ 12, callouts ≤ 20 of ≤ 200 characters, construction ≤ 60 rows, `spi` whole 1–30 or null, colourway rows ≤ 40, materials notes ≤ 300, text fields ≤ 500 (`description` ≤ 1000). The draft save locks the request row (`SELECT … FOR UPDATE`, as `actOnSample`), refuses binned (404), cancelled, and a `roundId` other than the latest round (409 `SAMPLE_RULE`: "Only the latest sample round’s tech pack can be changed."), and compares `base` with the stored draft's `updatedAt` (409 `STALE_TECH_PACK`: "This tech pack was changed in another window. Open it again before saving."). A draft saved on an older round moves to the latest round on its next save.
- [ ] **Step 4: Run** → all pass; API `tsc` → exit 0.
- [ ] **Step 5: Commit** `Sampling: tech pack drafts (table, shared shape, routes)`.

### Task 2: Making a version

**Files:**
- Modify: `apps/api/src/schemas/sampling.schemas.ts` (`MAKE_TECH_PACK` in `sampleActionSchema`; `makeTechPackSchema`; `forTechPack` on `sampleUploadUrlSchema`)
- Modify: `apps/api/src/services/sampling.service.ts` (case `MAKE_TECH_PACK`; `fileLimitProblem` and `attachmentLock` know tech pack files; the ATTACH file checks moved into `storedFileFor(tx, requestId, storagePath, fileName)` and used by both)
- Modify: `apps/api/src/routes/sampling.routes.ts` (upload-url: `forTechPack: true` skips the handover and file-count refusals, still refuses a cancelled request)
- Modify: `apps/api/src/services/sampleBin.service.ts` (`sampleTechPack.deleteMany` before attachments)
- Test: `tools/check-tech-pack.cjs`

**Interfaces:**
- Consumes: Task 1's model and `normaliseTechPackContent`.
- Produces: action `MAKE_TECH_PACK` on the latest round, data `{ storagePath, fileName, content: TechPackContent, printed: Record<string, unknown> }` → files a `TECH_PACK` attachment on the round, creates version `max(version) + 1`, deletes the draft, event detail `{ version, fileName }`. The sample detail's attachments carry `lockedReason: 'Kept with tech pack v<N>.'` for these files.

- [ ] **Step 1: Failing checks**:
  - `Make PDF files the PDF and numbers the version`: upload-url with `forTechPack: true`, write the bytes as the local driver does in `check-sampling.cjs`, action `MAKE_TECH_PACK` → 200; GET tech-packs → `draft: null`, `versions[0].version === 1`, file kind `TECH_PACK`; a second make → `version 2`.
  - `a tech pack PDF is kept and does not count toward the 20 files`: its attachment's `removable === false`, `DETACH` → 409 `FILE_KEPT`; with 20 ordinary files (`db.sampleAttachment.createMany` of `ZZ` rows on the request) a third make still works and an ordinary upload-url → 409 `TOO_MANY_FILES`.
  - `a tech pack is made after the handover`: set `handover` on the latest round in the DB → make → 200; ordinary upload-url → 409.
  - `a stale make is refused`: `staleRefused('MAKE_TECH_PACK', …)` → nothing filed.
  - `a sample in the bin is deleted for good with its tech packs`: bin + delete for good → no `sample_tech_packs` rows left.
  Run → fail.
- [ ] **Step 2: Implement.** Make refuses a path or name that fails `storedFileFor` (same codes as ATTACH) and a `fileName` not starting `Tech pack ` (400 `WRONG_DOCUMENT`).
- [ ] **Step 3: Run** `check-tech-pack.cjs` and `check-sampling.cjs` → pass; API `tsc` → 0.
- [ ] **Step 4: Commit** `Sampling: make a tech pack version (kept file, past the file limit and the handover)`.

### Task 3: The form's facts — colours of the style, materials, colourways, starting a draft

**Files:**
- Create: `apps/web/src/components/sampling/techPackForm.ts`
- Test: `tools/check-sampling-ui.cjs`

**Interfaces:**
- Consumes: shared `TechPackContent`, `normaliseSpec`, `normaliseDecision`, `colourKey`; web `SampleRequest`, `Lookups`.
- Produces:
  - `styleColours(rounds: SampleRound[]): Array<{ colour: string; key: string; roundId: string; revision: number; sizes: Array<{ sizeId: string; qty: number }> }>` — rounds newest first; each colour from the newest round whose specification has it; left out when that round's decision for it is DROPPED or REJECTED; in the newest round's colour order, older colours after.
  - `techPackMaterials(rounds, colours): Array<{ revision: number; line: SampleBomLine; colour: string | null }>` — for each colour, its round's lines for that colour; the "all colours" lines from the newest round once.
  - `rematchMaterialNotes(notes: TechPackContent['materials'], rows): TechPackContent['materials']` — by `lineId`, else by same part, item and colour.
  - `colourwayGrid(content, rows, colours, items): Array<{ key: string; component: string; typed: boolean; cells: Record<string, { text: string; fromMaterials: boolean }> }>` — one row per distinct material part (cells from the material lines: item name, and its colour/design no. when it has one), then the typed rows.
  - `startDraft(request, lookups, userName: string, last: TechPackContent | null): TechPackContent` — from the last version (material notes re-matched, sketches whose file is gone dropped) or from the facts: `madeBy` = userName, `buyerStyleRef` = request's, construction rows from `CONSTRUCTION_AREAS`' first four with empty fields, colourway typed rows none, `include` all six stage-one sections on.
  - `coverFacts(request, round, colours): Array<[string, string]>` — Style No, Style name, Buyer, Brand, Season, Garment type, Sample No, Round, Milestone, Colours.

- [ ] **Step 1: Failing checks** (fixtures built like `packInput()` with two rounds): White approved in R1, Navy changes required in R1 and made in R2 → `styleColours` = Navy (R2), White (R1); Black DROPPED in R1 only → left out; materials: White's R1 line, Navy's R2 line, one all-colours line from R2; `rematchMaterialNotes` keeps a note whose line id changed but part/item/colour match; `colourwayGrid` cell for part "Body fabric" × Navy = the material's name + colour, `fromMaterials: true`, typed "Print" row cell stays typed; `startDraft` from a last version drops a sketch whose `attachmentId` is not in the request's files; `coverFacts` contains `['Round', '2']`.
- [ ] **Step 2: Implement; run → pass; web `tsc` → 0.**
- [ ] **Step 3: Commit** `Sampling: tech pack facts — every colour of the style, materials, colourways`.

### Task 4: The PDF — one section per page

**Files:**
- Create: `apps/web/src/components/sampling/techPackPages.ts`
- Test: `tools/check-sampling-ui.cjs`

**Interfaces:**
- Consumes: Task 3's helpers; `pdfText`, `measureMatrix` (samplingFlow), `howToOf`.
- Produces:
  - `techPackPages(input: { request; round; lookups; content: TechPackContent; colours; materials; pictures: Record<string, TechPackPicture | null>; version: number; madeOn: Date }): Array<{ section: TechPackSection; title: string; facts?: Array<[string, string]>; tables: TechPackTable[]; pictures?: Array<{ picture: TechPackPicture | null; caption: string; notes: string[] }> }>` — included stage-one sections in order; empty sections say "None yet."; a missing picture has `picture: null` and caption "Picture no longer in Files".
  - `techPackPrinted(input): Record<string, unknown>` — the colours, materials and measurements as printed (for `printed`).
  - `techPackVersionFileName(number: string, revision: number, version: number, on: Date): string`.
  - `buildTechPackFormPdf(pages, head: { company: string; address: string; sampleNo: string; styleNo: string; revision: number; version: number; madeOn: Date }): Promise<ArrayBuffer>` — A4; each page starts a new PDF page; header band (company, "TECH PACK", style no., sample no., round, version, date), footer "page x of y"; autoTable heads repeat; pictures two per row.

- [ ] **Step 1: Failing checks**: pages for the two-round fixture are `['cover','sketches','construction','materials','colourways','measurements']` with `include` all on, and drop `construction` when it is ticked off; materials page has a Round column; an empty measurements spec prints "None yet."; a sketch with no picture gives the "Picture no longer in Files" caption; file name `Tech pack SMP-2627-0009 R2 v3 15-Dec-2026.pdf`; a real PDF made in Node (as the existing real-PDF check) has 6 pages and contains "TECH PACK", "Bill of materials" and "page 6 of 6".
- [ ] **Step 2: Implement; run → pass; web `tsc` → 0.**
- [ ] **Step 3: Commit** `Sampling: tech pack PDF, one section per page`.

### Task 5: The window and the Files block

**Files:**
- Create: `apps/web/src/components/sampling/techPack/TechPackWindow.tsx`, `CoverPart.tsx`, `SketchesPart.tsx`, `ConstructionPart.tsx`, `MaterialsPart.tsx`, `ColourwaysPart.tsx`, `MeasurementsPart.tsx`
- Modify: `apps/web/src/components/sampling/SampleFiles.tsx` (Create tech pack block), `SampleWorkspace.tsx` (pass `post`, `held`, user)
- Test: `tools/check-sampling-ui.cjs` (source checks), browser check in Task 6

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces: `TechPackWindow({ request, lookups, round, canEdit, held, post, onClose })`.

- [ ] **Step 1: Failing source checks**: the window is a `FormFrame` titled `Tech pack — ` with `Save draft` and `Make PDF`; Make PDF is disabled with `held`; uploads with `forTechPack: true`; `SampleFiles` shows `Create tech pack` / `Continue tech pack (draft)` and lists versions; "Quick tech pack from the specification" is still there (stage 2 removes it).
- [ ] **Step 2: Build.**
  - Left: the six sections, each with a tick (include) and a dot for unsaved changes; on a phone, a dropdown above the part.
  - Cover: the facts read-only; Made by, Buyer’s style ref, Description typed; Front/Back sketch picked from the sketches.
  - Sketches: "Add sketch" picks a picture from the sample's Files (image kinds only, `previewKind`), view, title, callouts (add/remove, numbered); a sketch whose file is gone is marked.
  - Construction: rows of area (SmartSelect over `CONSTRUCTION_AREAS`, other words allowed), seam/stitch, stitches per inch (StepInput, whole), finish, notes; the specification's construction instructions shown above.
  - Bill of materials: the rows, read-only, with Supplier/article no. and Placement typed per row; "Change in Specification → Materials".
  - Colourways: the grid; material cells read-only; typed rows added from `COLOURWAY_COMPONENTS` or typed; the colour × size pieces shown under it.
  - Measurement sheet: read-only table with how-to notes; "Change in Specification → Measurements".
  - Save draft (Ctrl+S) PUTs with `base`; a 409 `STALE_TECH_PACK` says so and offers "Open it again". Closing with unsaved changes asks first.
  - Make PDF: saves, loads pictures (`pictureForPdf`), builds the PDF, upload-url (`forTechPack: true`), PUT, then `post('MAKE_TECH_PACK', …)`; says "v3 made and filed in Files".
- [ ] **Step 3: Run UI checks → pass; web `tsc` → 0.**
- [ ] **Step 4: Commit** `Sampling: tech pack window and Files block`.

### Task 6: End to end and review

- [ ] **Step 1: Browser check** `scratchpad/guide/check-tech-pack.mjs` (guide copy 3302 → 5103): a two-colour sample with materials and measurements and a picture in Files; Create tech pack → Cover typed, a sketch added with two callouts, a construction row, a colourway Print row; Save draft; close and reopen → kept; Make PDF → "v1 made", the Files list has `Tech pack SMP-… R1 v1 ….pdf`; Continue → Make again → v2.
- [ ] **Step 2: Restart 5102/5103; run the browser check, the full suite, and the earlier browser checks** → all pass.
- [ ] **Step 3: One fresh whole-branch review; fix Critical/Important with a failing check first; commit; update memory; give the owner localhost steps and the live migration note.**
