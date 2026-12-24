# Sampling: the merchandiser's first test — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Four changes from the merchandiser's test of SMP-2627-0002: In-house vs Client/Party on the request; the tech pack uploadable in the New sample request window; a worked-out Average per piece instead of Waste; a tech pack window that can be filled from scratch.

**Architecture:** Web-first. Pure rules go in `apps/web/src/components/sampling/samplingFlow.ts` (no `@/` imports), so `tools/check-sampling-ui.cjs` can test them in Node. The API changes are small: lookups carry each brand's type, and the request's brand carries its type. There is no migration. Construction edited in the tech pack window saves through the existing `SAVE_DRAFT` partial patch, which is the same path the tech pack reader's Fill uses.

**Tech Stack:** Next.js/React (TSX), Express + Prisma API, shared TS, Node check scripts (`tools/*.cjs` via `tools/register-ts.cjs`).

**Spec:** `docs/superpowers/specs/2026-12-24-sampling-merchandiser-feedback-design.md`

## Global Constraints

- No database migration. In-house means `customerId` null.
- Plain English. Every window in `FormFrame`. Save stays enabled and says what is missing. `StepInput` on number boxes. Theme tokens only, no `dark:` classes.
- New pure helpers live in `samplingFlow.ts`, so they can be tested from `tools/check-sampling-ui.cjs`. `.tsx` files cannot be loaded by the checks, so check them by their source text, as the existing checks do (`read(path)` + `assert.match`).
- All 20 sampling check sets pass at the end. That is the 18 in `docs/sampling-developer-handover-aditya.md` §6, plus `check-tech-pack-reader-pure` and `check-tech-pack-reader`. Both `tsc --noEmit` runs (apps/api, apps/web) must be clean.
- Checks use only local `lderp_sampling` on 127.0.0.1:55439. Never the shared database.
- Commits on branch `LD-559-sampling-act-on-the-merchandiser-s-first`, made with `git -c user.name=ai.linkdprints -c user.email=ai.linkdprints@gmail.com commit`. Each message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never commit `apps/web/next-env.d.ts`.
- The words "In-house" replace "Internal development" everywhere a request with no buyer is shown.

## Review Focus

1. **A brand that no longer fits.** The merchandiser picks an outside brand, then switches to In-house. The brand is cleared, and Save says "Choose a brand for this request." The outside brand must not be sent. Test: Task 1, `brandsFor` and `keptBrand`.
2. **Pieces that don't divide.** A line whose colour is spelled differently from the made cells (case or spaces) still finds its pieces (`sameColour`). Zero pieces shows "—", never `Infinity` or `NaN`. Test: Task 3, `piecesForLine` and `averagePerPiece`.
3. **The upload fails after the request is made.** The request still opens, with "The request was made, but the tech pack did not upload: <reason>. Upload it in Files." Pressing Create twice does not make two requests: the `clientKey` is kept. Test: Task 2, a source-text check on `uploadFailed`, and a `sampleHref` check.
4. **Construction while it can't be saved.** The round is released, the specification has unsaved changes behind the window, or the user lacks `sampling:edit`. Construction is read-only, with the reason. A stale save shows the server's sentence and keeps the edits. Test: Task 4, `constructionLock`.
5. **A user who can create but not edit.** No upload box in New sample request, and no Upload picture in sketches. Their Create still works. Test: Task 2 and Task 4 source-text checks on the permission gates.

---

### Task 1: In-house or Client/Party, before Brand

**Files:**
- Modify: `apps/web/src/components/sampling/samplingFlow.ts` (new helpers)
- Modify: `apps/api/src/services/sampling.service.ts:2772` (lookups brand `type`), and `:150` (request `brand` select gains `type`)
- Modify: `apps/web/src/components/sampling/types.ts:49` (`brands: BrandChoice[]`), and the request `brand` type (`type?: BrandType`)
- Modify: `apps/web/src/components/sampling/SampleRegister.tsx` (`CreateRequest`, ~729–899; register column :391)
- Modify: `apps/web/src/components/sampling/SampleRequestEditor.tsx` (`TechPackFields` 36–101, editor 102–293)
- Modify (label only): `BuyerLists.tsx:15`, `MakingLists.tsx:27`, `MaterialsLists.tsx:48,131`, `SampleWorkspace.tsx:478,751,2277`, `techPack.ts:145`, `components/purchase/SampleNeedsDialog.tsx:228`, `app/(print)/print/sample-charges/[id]/page.tsx:138`, `app/(print)/print/sample-cost/[id]/page.tsx:165`, `app/(print)/print/sample/[id]/page.tsx:272`, `apps/api/src/services/sampleBin.service.ts:138`
- Test: `tools/check-sampling-ui.cjs`, `tools/check-sampling.cjs`

**Interfaces:**
- Produces (samplingFlow.ts):
  - `export const IN_HOUSE_LABEL = 'In-house'`
  - `export type SampleFor = 'IN_HOUSE' | 'CLIENT'`
  - `export function sampleForOf(customerId: string | null | undefined): SampleFor`. A non-blank id is `'CLIENT'`.
  - `export type BrandChoice = { id: string; name: string; type?: BrandType }` (`BrandType` from `@ld-erp/shared`)
  - `export function brandsFor(brands: BrandChoice[], sampleFor: SampleFor): BrandChoice[]`. For IN_HOUSE, brands whose `type !== 'CUSTOM'`; a missing type counts as own. For CLIENT, all of them, in the order given.
  - `export function keptBrand(brandId: string, brands: BrandChoice[], sampleFor: SampleFor): string`. Returns `brandId` if it is still offered, else `''`.
  - `export function partyProblem(sampleFor: SampleFor, customerId: string): string`. Returns `'Pick the buyer, or choose In-house.'` when CLIENT and the id is blank, else `''`.
  - `export function partyFields<T extends { customerId: string | null; buyerRef: string; buyerStyleRef: string }>(sampleFor: SampleFor, fields: T): T`. For IN_HOUSE, `customerId: null, buyerRef: '', buyerStyleRef: ''`. For CLIENT, unchanged.
- Produces (API): every `lookups.brands[]` item is `{ id, name, type }`, and so is `request.brand`.
- Produces (web): `TechPackFields` gains the prop `hideBuyerStyleRef?: boolean`.

- [ ] **Step 1: Write the failing pure checks** in `tools/check-sampling-ui.cjs`.

```js
check('In-house or client: which brands, which buyer fields', () => {
  const brands = [{ id: 'own', name: 'LD', type: 'LD_COTTON_MILLS' }, { id: 'out', name: 'MILANGE', type: 'CUSTOM' }, { id: 'old', name: 'No type' }]
  assert.equal(flow.IN_HOUSE_LABEL, 'In-house')
  assert.equal(flow.sampleForOf(null), 'IN_HOUSE')
  assert.equal(flow.sampleForOf('  '), 'IN_HOUSE')
  assert.equal(flow.sampleForOf('cust-1'), 'CLIENT')
  assert.deepEqual(flow.brandsFor(brands, 'IN_HOUSE').map((b) => b.id), ['own', 'old'])
  assert.deepEqual(flow.brandsFor(brands, 'CLIENT').map((b) => b.id), ['own', 'out', 'old'])
  assert.equal(flow.keptBrand('out', brands, 'IN_HOUSE'), '')
  assert.equal(flow.keptBrand('own', brands, 'IN_HOUSE'), 'own')
  assert.equal(flow.partyProblem('CLIENT', ''), 'Pick the buyer, or choose In-house.')
  assert.equal(flow.partyProblem('IN_HOUSE', ''), '')
  assert.deepEqual(flow.partyFields('IN_HOUSE', { customerId: 'c', buyerRef: 'PO 7', buyerStyleRef: 'BY-1', title: 't' }), { customerId: null, buyerRef: '', buyerStyleRef: '', title: 't' })
  const client = { customerId: 'c', buyerRef: 'PO 7', buyerStyleRef: 'BY-1' }
  assert.deepEqual(flow.partyFields('CLIENT', client), client)
})

check('In-house: the words replace "Internal development" everywhere', () => {
  const fs = require('node:fs'), path = require('node:path')
  const hits = []
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(tsx?|ts)$/.test(e.name) && fs.readFileSync(p, 'utf8').includes('Internal development')) hits.push(p) } }
  walk(path.join(__dirname, '..', 'apps/web/src'))
  walk(path.join(__dirname, '..', 'apps/api/src'))
  assert.deepEqual(hits, [])
  const register = read('apps/web/src/components/sampling/SampleRegister.tsx')
  assert.match(register, /Sample for/)
  assert.match(register, /Client or party/)
})
```

If `read` is not yet defined at that point in the file, define it with the existing `read` helper pattern: `(p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8')`.

- [ ] **Step 2: Run** `node tools/check-sampling-ui.cjs`. Expected: FAIL at `flow.IN_HOUSE_LABEL` (undefined).

- [ ] **Step 3: Write the failing API check** in `tools/check-sampling.cjs`, next to the existing lookups check (~1520). Fetch `GET /lookups`, then `check('lookups: each brand carries its type', …)`. It asserts that the brand `sample-own-brand` has `type === 'LD_COTTON_MILLS'`, `sample-brand` has `type === 'CUSTOM'`, and every brand has a string `type`.

- [ ] **Step 4: Implement the helpers** in samplingFlow.ts, the API `type` selects (lookups :2772 and request brand :150), and `BrandChoice` in types.ts (`Lookups.brands: BrandChoice[]`; request `brand: { id; name; type?: BrandType }`).

- [ ] **Step 5: Change `CreateRequest`.**
  - First in "Buyer & request" comes a **Sample for** choice: two radio buttons, "In-house" and "Client or party", in `role="radiogroup"`, default `IN_HOUSE`. Then Brand (`brandsFor`), then Request title.
  - Changing Sample for runs `setBrand(keptBrand(brandId, lookups.brands, next))`.
  - CLIENT shows Buyer (required: `partyProblem` is checked on submit and its sentence shown with `setError`) and Buyer reference. IN_HOUSE hides both.
  - `TechPackFields` gets `hideBuyerStyleRef={sampleFor === 'IN_HOUSE'}`.
  - The brief label is `'Brief & design references'` for IN_HOUSE and `'Buyer brief & design references'` for CLIENT.
  - The payload goes through `partyFields(sampleFor, …)`, with `buyerStyleRef` sent as `trim() || null` after that.

- [ ] **Step 6: Change `SampleRequestEditor`.**
  - The same Sample for choice, starting from `sampleForOf(request.customerId)`. It is disabled with the Buyer select when `identityLocked`.
  - Choosing IN_HOUSE on a request that has a buyer, buyer reference or buyer style reference shows, above Save: "Saving clears the buyer, buyer reference and buyer style reference."
  - Submit applies `partyProblem` and then `partyFields`.
  - The brand list fallback carries `request.brand.type`.

- [ ] **Step 7: Replace every literal `'Internal development'`** with `IN_HOUSE_LABEL`, or with the text `'In-house'` in files that cannot import samplingFlow (print pages and the API). That covers every file listed above.

- [ ] **Step 8: Run** `node tools/check-sampling-ui.cjs` and `node tools/check-sampling.cjs`. Expected: both PASS, with the new checks listed.

- [ ] **Step 9: Commit** with the message `feat(sampling): In-house or client before the brand (LD-559)`.

---

### Task 2: The tech pack in the New sample request window

**Files:**
- Create: `apps/web/src/components/sampling/sampleUpload.ts` (may import `@/lib/api`; it is not loaded by the checks)
- Modify: `apps/web/src/components/sampling/samplingFlow.ts` (`sampleHref` :145–151)
- Modify: `apps/web/src/components/sampling/SampleRegister.tsx` (`CreateRequest`, `done`/`open` at 710–725)
- Modify: `apps/web/src/app/(dashboard)/sampling/requests/[ref]/page.tsx` (read `read` and `uploadFailed`)
- Modify: `apps/web/src/components/sampling/SampleWorkspace.tsx` (new props `initialRead`, `initialNote`; passed to SampleFiles; note shown)
- Modify: `apps/web/src/components/sampling/SampleFiles.tsx` (`FILES_NEEDED` :20; prop `initialReading?: string`)
- Modify: `apps/web/src/components/sampling/techPack/TechPackReadWindow.tsx` (prop `startNow?: boolean`)
- Test: `tools/check-sampling-ui.cjs`

**Interfaces:**
- Consumes: Task 1's `SampleFor` and `partyFields`.
- Produces:
  - `export async function sendSampleFile(requestId: string, file: File, body?: Record<string, unknown>): Promise<{ fileName: string; storagePath: string }>` in sampleUpload.ts. It does exactly what `AttachmentsBox.uploadOne` steps 1–2 do: POST `/sampling/${id}/attachments/upload-url` with `{ fileName, sizeBytes, ...body }`, then a PUT to `uploadUrl` with the file's `Content-Type`. It throws `"<name> could not be sent. Try again."` when the PUT fails.
  - `export async function attachSampleFile(request: Pick<SampleRequest, 'id' | 'version'>, file: File): Promise<{ request: SampleRequest; attachment: SampleAttachment | undefined }>`. It calls `sendSampleFile`, then POSTs `/sampling/${id}/actions` with `{ version: request.version, action: 'ATTACH', data: { fileName, storagePath } }`, and finds the attachment by `storagePath`.
  - `sampleHref(number, opts?: { step?: SampleSection; round?: number; read?: string; uploadFailed?: boolean })`. `read` adds `read=<attachmentId>`; `uploadFailed` adds `uploadFailed=1`.
  - `TechPackReadWindow` prop `startNow?: boolean`. When true and no kept read is found on opening, it calls its own `readNow()` once.
  - `SampleFiles` prop `initialReading?: string`. When `canEdit && lookups.readerOn` and the attachment with that id is in `request.attachments` and `readableFile(...)`, it opens `TechPackReadWindow` on it once, with `startNow`.
  - `FILES_NEEDED = "Add the buyer's tech pack when you have it, or create our own. Add photos, patterns or anything else the sample needs."`

- [ ] **Step 1: Write the failing checks.**

```js
check('New request: opens on the tech pack it was given', () => {
  assert.equal(flow.sampleHref('SMP-2627-0009', { step: 'Brief', read: 'att-1' }), '/sampling/requests/SMP-2627-0009?step=Brief&read=att-1')
  assert.equal(flow.sampleHref('SMP-2627-0009', { step: 'Brief', uploadFailed: true }), '/sampling/requests/SMP-2627-0009?step=Brief&uploadFailed=1')
  const files = read('apps/web/src/components/sampling/SampleFiles.tsx')
  assert.match(files, /Add the buyer's tech pack when you have it, or create our own\./)
  assert.match(files, /initialReading/)
  const register = read('apps/web/src/components/sampling/SampleRegister.tsx')
  assert.match(register, /'Create request'/)
  assert.doesNotMatch(register, /Create & add tech pack/)
  assert.doesNotMatch(register, /The tech pack is attached in the next step/)
  assert.match(register, /Or leave them for Read to fill from the tech pack\./)
  assert.match(register, /attachSampleFile/)
  assert.match(register, /can\('sampling', 'edit'\)/) // the upload box only for people who may attach
  assert.match(read('apps/web/src/components/sampling/techPack/TechPackReadWindow.tsx'), /startNow/)
})
```

Match `sampleHref`'s real output format: read it first. If it encodes parameters in another order, assert that order and say so in the report.

- [ ] **Step 2: Run** `node tools/check-sampling-ui.cjs`. Expected: FAIL on `sampleHref` (the `read` parameter is not added).

- [ ] **Step 3: Implement `sendSampleFile`, `attachSampleFile` and `sampleHref`.** Then change `AttachmentsBox.uploadOne` and `TechPackWindow.tsx:293–308` to call `sendSampleFile` instead of repeating the same steps. Keep TechPackWindow's `forTechPack: true` through the `body` argument.

- [ ] **Step 4: Change `CreateRequest`.**
  - A **Tech pack** section after "Buyer & request". Shown only when `can('sampling', 'edit')`, using the same permission hook the register already uses.
  - It holds one file input with `accept=".pdf,.jpg,.jpeg,.png"`. A file over 50 MB or of another type is refused in place with one sentence. The chosen file shows its name and a Remove button.
  - The "From the tech pack" section follows, with the hint line "Or leave them for Read to fill from the tech pack."
  - Subtitle: "Start with the brief. Add the buyer's tech pack now if you have it, or later in Files."
  - Primary button: `{busy ? 'Creating…' : 'Create request'}`.
  - After a successful create, if a file was chosen: `attachSampleFile(r, file)`. On failure, keep its message. `done(r, { readId, uploadError })`. `readId` is set only when `lookups.readerOn` and the attachment is a PDF, JPG or PNG (`readableFile`).

- [ ] **Step 5: Wire up the open.**
  - The register's `done` opens `sampleHref(r.number, { step: 'Brief', read: readId, uploadFailed: !!uploadError })`. Keep `rememberReturn()`.
  - The page reads `read` and `uploadFailed` and passes them to `SampleWorkspace` as `initialRead` and `initialNote`.
  - The workspace shows `initialNote` as its message: "The request was made, but the tech pack did not upload. Upload it in Files."
  - It passes `initialReading={initialRead}` to `SampleFiles`.

- [ ] **Step 6: Change `SampleFiles` and `TechPackReadWindow`** as in Interfaces.

- [ ] **Step 7: Run** `node tools/check-sampling-ui.cjs` and `node tools/check-tech-pack-reader.cjs`. Expected: both PASS.

- [ ] **Step 8: Commit** with the message `feat(sampling): add the tech pack while making the request (LD-559)`.

---

### Task 3: Average per piece instead of Waste

**Files:**
- Modify: `apps/web/src/components/sampling/samplingFlow.ts`:
  - `materialActions` :1230;
  - `UseRow` :1349;
  - `usageRows` :1493;
  - `usageBatch` :1506;
  - new helpers.
- Modify: `apps/web/src/components/sampling/SampleMaterialBatch.tsx` (`UseAllWindow` 269–371)
- Modify: `apps/web/src/components/sampling/SampleWorkspace.tsx` (materials table 1084–1160)
- Test: `tools/check-sampling-ui.cjs`. Update the checks at ~1752, 1764, 2422, 2426 and 2916–2933.

**Interfaces:**
- Produces (samplingFlow.ts):
  - `export type UseRow = { line: SampleMaterial; held: number; used: string }`. `waste` is gone.
  - `usageBatch(rows: UseRow[])` sends only USE lines. It refuses `used > held` with the existing sentence, and `'Fill in what was used.'` when nothing is filled.
  - `materialActions(...).kinds` never contains `'WASTE'`. A line holding material gets `'USE', 'RETURN'`.
  - `export function piecesForLine(round: MakingRoundView & { specification: Pick<SampleSpecification, 'colours'> }, colour: string | null): { pieces: number; planned: boolean }`:
    - Made pieces come from `makingOf(round).at(-1)`. For a non-blank colour, it sums `cells[].done` where `sameColour(c.colour, colour)`; otherwise it takes `total.done`.
    - When that is 0, it returns `{ pieces: piecesFor(round.specification, colour), planned: true }`.
  - `export function averagePerPiece(used: number, pieces: number): number | null`. Returns `Math.round(used / pieces * 1000) / 1000` when `pieces > 0` and `used >= 0`, else `null`.
  - `export function averageText(avg: number | null, unit: string): string`. Returns `'1.35 m/pc'`, or `'1.35 /pc'` with no unit, or `'—'` for null.
  - `export function roundHasWaste(round: Pick<SampleRound, 'materials'>): boolean`. True when any line has `+wasteQty > 0`.

- [ ] **Step 1: Write the failing checks, and update the old ones.**
  - In the four `kinds` asserts, drop `'WASTE'`: `['ISSUE','USE','RETURN']` and `['USE','RETURN']`.
  - The Record-use check becomes:
    - `rows.map(r => [r.line.id, r.held, r.used])` deep-equals `[['b', 4, '4']]`;
    - `flow.usageBatch([{ line: held, held: 4, used: '3.5' }])` deep-equals `{ lines: [{ materialId: 'b', kind: 'USE', qty: 3.5 }], problem: '' }`, using the existing fixture's id;
    - over-held is refused with the existing sentence.
  - New check:

```js
check('Average per piece: what was used over the pieces made, else planned', () => {
  const spec = { colours: [{ colour: 'Navy', sizes: [{ sizeId: 'M', qty: 2 }] }, { colour: 'White', sizes: [{ sizeId: 'M', qty: 3 }] }] }
  // Build a round with nothing made yet from the existing fixtures (releasedSet / bulkOpen style):
  const fresh = { ...releasedSetLike(spec) } // use the file's own fixture builder for a released round with no work
  assert.deepEqual(flow.piecesForLine(fresh, 'navy '), { pieces: 2, planned: true })
  assert.deepEqual(flow.piecesForLine(fresh, null), { pieces: 5, planned: true })
  // A round whose last step recorded 2 Navy pieces done (wholeStep doneQty as the cost check builds it, ~1366):
  // assert piecesForLine(made, 'Navy') → { pieces: 2, planned: false }
  assert.equal(flow.averagePerPiece(2.7, 2), 1.35)
  assert.equal(flow.averagePerPiece(1, 3), 0.333)
  assert.equal(flow.averagePerPiece(2, 0), null)
  assert.equal(flow.averageText(1.35, 'm'), '1.35 m/pc')
  assert.equal(flow.averageText(null, 'm'), '—')
  assert.equal(flow.roundHasWaste({ materials: [{ wasteQty: '0' }, { wasteQty: '0.5' }] }), true)
  assert.equal(flow.roundHasWaste({ materials: [{ wasteQty: '0' }] }), false)
})
```

  - Replace `releasedSetLike` and the "made" round with the file's real fixture builders. For "made", use stages with `wholeStep: true, doneQty`, as the cost check does near line 1366, or whatever `makingLedger` counts as done on the last step for a colour. The asserted values stay as written.

- [ ] **Step 2: Run** `node tools/check-sampling-ui.cjs`. Expected: FAIL on the new average check and the changed kinds.

- [ ] **Step 3: Implement the helpers, and change `materialActions`, `UseRow`, `usageRows` and `usageBatch`.** Leave `MATERIAL_KIND_LABEL.WASTE` in place; it is used when old movements are shown.

- [ ] **Step 4: Change `UseAllWindow`.**
  - Columns: Part, Material, Colour, Holds, Used, **Average per piece**, Left.
  - Average is `averageText(averagePerPiece(Number(r.used) || 0, p.pieces), unit)`, where `p = piecesForLine(round, m.colour)`.
  - Under it, smaller: `planned {+m.qtyPerPiece} {unit}/pc` when `+m.qtyPerPiece > 0`, plus `· on planned pieces` when `p.planned`.
  - Left is `held − used`.
  - The comment and the help line no longer mention waste: "What is not used stays on the line, to return to the store from its own Record button."

- [ ] **Step 5: Change the round's materials table.**
  - An **Average** column after Used, showing `averageText(averagePerPiece(+m.usedQty, piecesForLine(round, m.colour).pieces), m.item?.uom?.symbol ?? '')`.
  - The Waste header and cells show only when `roundHasWaste(round)`.

- [ ] **Step 6: Run** `node tools/check-sampling-ui.cjs`, `node tools/check-sample-cost.cjs`, `node tools/check-sample-handover.cjs` and `node tools/check-sample-store-material.cjs`. Expected: all PASS. WASTE through the API is still accepted.

- [ ] **Step 7: Commit** with the message `feat(sampling): average per piece instead of waste (LD-559)`.

---

### Task 4: The tech pack window, from scratch

**Files:**
- Modify: `apps/web/src/components/sampling/samplingFlow.ts` (new `constructionLock`, `SPEC_PART_OF`)
- Modify: `apps/web/src/components/sampling/techPack/TechPackParts.tsx`:
  - `FromSpec` :50;
  - `SketchesPart` :146–278;
  - `ConstructionPart` :283–297;
  - `MaterialsPart` :299–370;
  - `ColourwaysPart`;
  - `MeasurementsPart` :480–487.
- Modify: `apps/web/src/components/sampling/techPack/TechPackWindow.tsx`:
  - new props `canAttach`, `onSpecSaved`, `onOpenSpec`;
  - `part(s)` switch :355–379;
  - dirty and Close :316–324.
- Modify: `apps/web/src/components/sampling/SampleFiles.tsx`. Pass `canAttach={open}`, `onSpecSaved={onFilled}`, and the new prop `onOpenSpec`.
- Modify: `apps/web/src/components/sampling/SampleSpecEditor.tsx`. New prop `reveal?: { key: SpecTab; n: number } | null`.
- Modify: `apps/web/src/components/sampling/SampleWorkspace.tsx`. New `openSpec(part)`; pass `onOpenSpec` to SampleFiles and `reveal` to SampleSpecEditor.
- Test: `tools/check-sampling-ui.cjs`

**Interfaces:**
- Consumes: Task 2's `sendSampleFile(requestId, file, body?)`.
- Produces (samplingFlow.ts):
  - `export function constructionLock(o: { canEdit: boolean; roundState: string; revision: number; specHeld: boolean }): string | null`. It returns, in this order:
    - `'Changing construction needs the right to edit samples.'` when `!canEdit`;
    - `` `Fixed for round ${revision}; start a new round to change it.` `` when the round is not DRAFT;
    - `'Save or discard the specification first.'` when `specHeld`;
    - otherwise `null`, meaning editable.
  - `export const SPEC_PART_OF: Record<'construction' | 'materials' | 'colourways' | 'measurements', SpecTab> = { construction: 'style', materials: 'materials', colourways: 'style', measurements: 'measurements' }`
- Produces (components):
  - `TechPackWindow` props `canAttach: boolean`, `onSpecSaved: (r: SampleRequest) => void`, `onOpenSpec?: (part: SpecTab) => void`.
  - `SampleSpecEditor` prop `reveal`. When `reveal.n` changes, it unfolds `reveal.key` and scrolls `partRefs.current[key]` into view, as `tryRelease` does at 178–184.
  - Workspace `openSpec(part: SpecTab)`:
    - runs `setTab('Technical')` and `setReveal({ key: part, n: Date.now() })`;
    - when the round's specification is shown read-only (`SpecView`), it only switches the tab.

- [ ] **Step 1: Write the failing checks.**

```js
check('Tech pack construction: editable only where it can be saved', () => {
  assert.equal(flow.constructionLock({ canEdit: false, roundState: 'DRAFT', revision: 1, specHeld: false }), 'Changing construction needs the right to edit samples.')
  assert.equal(flow.constructionLock({ canEdit: true, roundState: 'RELEASED', revision: 2, specHeld: false }), 'Fixed for round 2; start a new round to change it.')
  assert.equal(flow.constructionLock({ canEdit: true, roundState: 'DRAFT', revision: 1, specHeld: true }), 'Save or discard the specification first.')
  assert.equal(flow.constructionLock({ canEdit: true, roundState: 'DRAFT', revision: 1, specHeld: false }), null)
  assert.deepEqual(flow.SPEC_PART_OF, { construction: 'style', materials: 'materials', colourways: 'style', measurements: 'measurements' })
  const parts = read('apps/web/src/components/sampling/techPack/TechPackParts.tsx')
  assert.match(parts, /Upload picture/)
  assert.match(parts, /Save construction/)
  assert.match(parts, /Open Specification → /)
  assert.match(parts, /The bill of materials is the sample’s BOM/)
  const win = read('apps/web/src/components/sampling/techPack/TechPackWindow.tsx')
  assert.match(win, /canAttach/) // Upload picture only for people who may attach
  assert.match(win, /'SAVE_DRAFT'/)
  assert.match(win, /onSpecSaved/)
  assert.match(read('apps/web/src/components/sampling/SampleSpecEditor.tsx'), /reveal/)
})
```

- [ ] **Step 2: Run** `node tools/check-sampling-ui.cjs`. Expected: FAIL (`flow.constructionLock` is not a function).

- [ ] **Step 3: Implement `constructionLock` and `SPEC_PART_OF`.**

- [ ] **Step 4: Sketches.**
  - `SketchesPart` gains `onUpload?: (file: File) => Promise<void>`. When given and the part is not `readOnly`, it shows an **Upload picture** button beside Add sketch: a hidden `<input type="file" accept="image/*">`.
  - The help line becomes "…Add a picture here or in Files to use it."
  - In TechPackWindow, `onUpload` is given only when `canAttach`. It runs `sendSampleFile(request.id, file)` then `post('ATTACH', { fileName, storagePath })`.
  - After that, a new sketch is added on the new picture, unless the sketch limit is reached.
  - Errors go to the window's error line.

- [ ] **Step 5: Construction.**
  - `ConstructionPart` gains `{ lock: string | null; onSave?: (rows: SampleConstructionRow[], notes: string) => Promise<void> }`.
  - When `lock === null` and `onSave` is given, it shows an editable `ConstructionTable` (`onChange`) and the construction notes textarea, both held locally, with a **Save construction** button that is enabled while they differ from the saved ones. Otherwise it is read-only, with `lock` as a muted line.
  - TechPackWindow passes `lock = constructionLock({ canEdit: canAttach, roundState: round.state, revision: round.revision, specHeld: !!held })`.
  - `onSave` calls `post('SAVE_DRAFT', { constructionRows, construction }, round.id)`, then `onSpecSaved(updated)`. SampleFiles' `onFilled` already bumps the spec editor's epoch.
  - On a refusal, show the server's sentence and keep the edits.
  - Unsaved construction counts toward the window's `dirty`, so Close asks first.

- [ ] **Step 6: The fed-from-elsewhere sections.**
  - `FromSpec` gains `onOpen?: () => void`. When given, a small `btn-secondary` reads `Open Specification → {part}`.
  - `MaterialsPart` with no rows shows "None yet. The bill of materials is the sample’s BOM: add or make it in Specification → Materials.", and the button.
  - Colourways and Measurement sheet pass `onOpen` the same way.
  - TechPackWindow's `onOpen` for a section runs `go = () => { onClose(); onOpenSpec?.(SPEC_PART_OF[section]) }`. If `dirty`, it first uses the same `ask({ title: 'Close without saving?', … })` as Close.

- [ ] **Step 7: Open a part from outside.**
  - Add `reveal` to SampleSpecEditor and `openSpec` to the workspace.
  - SampleFiles passes `onOpenSpec` from its new prop to TechPackWindow.
  - Also pass `canAttach={open}` and `onSpecSaved={(u) => onFilled(u)}`.

- [ ] **Step 8: Run** `node tools/check-sampling-ui.cjs` and `node tools/check-tech-pack.cjs`. Expected: both PASS.

- [ ] **Step 9: Commit** with the message `feat(sampling): fill a tech pack from scratch (LD-559)`.

---

### Task 5: Handover doc and the whole check run

**Files:**
- Modify: `docs/sampling-developer-handover-aditya.md`. Add a short "Merchandiser feedback, 24 Dec 2026 (LD-559)" section covering: In-house vs client; the tech pack in the New request window (and `?read=`); Average per piece, with WASTE kept on the server only; tech pack construction saved through `SAVE_DRAFT`; `reveal`.

- [ ] **Step 1: Write the doc section** (facts only, as the rest of the doc).
- [ ] **Step 2: Run all 20 check sets**, using the §6 loop plus the two reader checks, and both `tsc --noEmit` runs. Expected: every set exits 0, and both type-checks exit 0.
- [ ] **Step 3: Commit** with the message `docs(sampling): handover notes for the merchandiser's first test (LD-559)`.
