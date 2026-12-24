# Sampling — developer handover for Aditya (16 Dec 2026)

You are taking over the **Sampling** module. This file covers four things:
- what is there;
- where it lives;
- how it connects to Masters, Inventory, Production, Purchase and Material Requisition;
- the rules that keep your work from clashing with the people working on those modules.

Read §5 and §6 before your first change.

---

## 1. Where things stand

- **Live:** Sampling has been live since PR #95/#99, with later merges #150, #172, #177 and #178. It sits behind the switch `SAMPLING_ENABLED` (API) and `NEXT_PUBLIC_SAMPLING_ENABLED` (web).
- **This PR** (branch `feat/sample-files-tech-pack`, rebased on main at #185) adds:
  1. **Files:** a preview of uploaded files (pictures and PDFs only, always shown under our own type, so an uploaded HTML or SVG file can't run).
  2. **Tech pack form:** 10 sections, one page each. It has drafts and made versions (v1, v2…), each filed in Files with a "what changed" log.
  3. **Masters → Measurement Parameters:** a list of measurement points that a sample picks from, starting with 20 standard Shirt and T-shirt points.
  4. **Routing on the sample's style form:** a routing picked or made there fills the sample's route.
  5. **"Enter once, carry forward":**
     - colours fill from the style;
     - a colour at 0 pieces is not made;
     - one construction table;
     - the tech pack reference fills itself;
     - the route fills from the style's routing;
     - the style holds season and garment type;
     - the tech pack reads the sample instead of keeping its own copies.
  6. **The sample BOM is the Masters BOM.** A sample's materials are DRAFT BOMs of its development style, made in the real Masters BOM form. The sample's "For this sample" rows are built from those BOMs. Handover hands the same BOM to Masters, without making a copy.
- **Designs and plans** (read these for the why):
  - `docs/superpowers/specs/2026-12-16-sampling-simplify-design.md` (parts 1 and 2)
  - `docs/superpowers/specs/2026-12-15-tech-pack-form-design.md`
  - `docs/superpowers/specs/2026-12-15-measurement-parameters-design.md`
  - `docs/superpowers/plans/2026-12-16-*.md`, `docs/superpowers/plans/2026-12-15-*.md`
  - The original module design is `docs/10-sampling-handover.md`. §3.4's "the sample BOM lives in sampling tables until handover" is **replaced** by part 2 (see §3 below).

---

## 2. Where the code lives (Sampling owns these)

**API (`apps/api/src`)**

| File | What it does |
|---|---|
| `routes/sampling.routes.ts` | Every `/api/sampling/*` route: list, detail, actions, lookups, upload links, tech packs, materials batch, measurement points |
| `services/sampling.service.ts` | Request create, the action switch (`SAVE_DRAFT`, `RELEASE`, `NEW_ROUND`, `CREATE_STYLE`, `LINK_STYLE`, `UPDATE_STYLE`, `MAKE_SAMPLE_BOM`, `MATERIAL`, …), `syncBomRows`, `roundBoms`/`fromRoundBoms`, `refitDrafts`, `routeFromStyle`, `sampleDetail`, `sampleLookups` |
| `services/sampleSourcing.service.ts` | Buying for a sample: `sampleNeeds`, purchase-order line checks (`assertSampleLines`) |
| `services/samplePool.service.ts` | The request's own material in sample stores, worked out from documents and never stored as a counter |
| `services/sampleMaking.service.ts` | Making steps, the floor, job work for samples |
| `services/sampleReview.service.ts` | QC, buyer submission and decision |
| `services/sampleCost.service.ts` | The cost sheet: finalise and reopen |
| `services/sampleHandover.service.ts` | `HANDOVER` / `ACCEPT_HANDOVER`; `handoverBomStatus` |
| `services/sampleTechPack.service.ts` | Tech pack drafts and versions |
| `services/sampleLists.service.ts` | The menu lists (materials, floor, with buyer…) |
| `services/sampleBin.service.ts` | Recycle bin for a request |
| `schemas/sampling.schemas.ts` | zod rules for every sampling payload. The specification (`specFields`) is **strict**, so a new spec field must be added here |

**Shared (`packages/shared/src`, used by both API and web)**

| File | What it does |
|---|---|
| `sampling.ts` | Types (`SampleSpecification`, `SampleBomLine`, `SampleRoundBom`, `SampleConstructionRow`); `normaliseSpec` (reads any old round in today's shape); `sampleSpecGaps` (the release rules: the screen and server use the same list); quantity maths (`piecesFor`, `requiredQtyFor` including per-size quantities, `lineRequiredQty`); `bomCoverGaps`, `techPackRefFrom`, `withoutUnmadeColours`, `constructionLines` |
| `sampleBom.ts` | `materialsFromBoms`: the round's rows built from its BOMs |
| `sampleHandover.ts` | `handoverBomLines` (for older typed rounds), `routeMatchesRouting` |
| `sampleCost.ts`, `sampleMaking.ts`, `sampleReview.ts` | Their own maths |
| `techPack.ts` | Tech pack content shape and `normaliseTechPackContent` |
| `garment.ts` | `sameGarment` ("Shirts" = "Shirt") |

**Web (`apps/web/src`)**
- `components/sampling/*`
  - `SampleWorkspace.tsx`: the request page.
  - `SampleSpecEditor.tsx`: Specification, with parts in `spec/`: `StyleColoursTab`, `ConstructionTable`, `MeasurementsTab`, `MaterialsTab`, `SampleBoms`, `RouteTab`.
  - `specRules.ts`: the editor's draft ↔ spec conversion.
  - `techPack/*`, `techPackForm.ts`, `techPackPages.ts`: the tech pack.
  - `SampleHandover.tsx`, `SampleFiles.tsx`, `measurePoints.ts`, `samplingFlow.ts`.
- `app/(dashboard)/sampling/*` (pages) and `app/(print)/print/sample*` (prints).
- `app/(dashboard)/masters/measurement-parameters/page.tsx`: owned by Sampling.

**Checks (`tools/`)** — plain Node scripts against a **local** database. Each one refuses to run on anything but local `lderp_sampling`:
- `check-sampling.cjs` (541)
- `check-sample-sourcing.cjs`, `check-sample-pool.cjs`, `check-sample-making.cjs`, `check-sample-review.cjs`, `check-sample-cost.cjs`, `check-sample-handover.cjs`, `check-sample-store-material.cjs`, `check-sample-bin.cjs`, `check-sample-lists.cjs`
- `check-sampling-ui.cjs` (206, pure functions, no DB)
- `check-local-storage.cjs`, `check-storage-settings.cjs`, `check-style-codes.cjs`
- `check-measurement-parameters.cjs`, `check-tech-pack.cjs`, `check-sample-carry-forward.cjs`, `check-sample-bom.cjs`

All 18 sets pass on this branch (1,072 checks).

---

## 3. Data model

| Table | Owner | Notes |
|---|---|---|
| `sample_requests` | Sampling | `styleId` (the request's style), `season`/`garmentCategory` (copied from the style once there is one), cost sheet |
| `sample_rounds` | Sampling | `specification` JSON (see below); `state` DRAFT → RELEASED → …; `qc`, `decision`, `handover` JSON |
| `sample_materials` | Sampling | The round's material rows: what to arrange for this sample. Issue/return/use/waste quantities and values. **New:** `bomId` (FK → `bom`, RESTRICT) and `sizeQty` (JSON) |
| `sample_stages` | Sampling | The released route, step by step |
| `sample_attachments`, `sample_tech_packs` | Sampling | Files; tech pack draft (version 0) and made versions |
| `measurement_parameters` | Sampling | Masters → Measurement Parameters |
| `styles` | **Masters** | `stage` DEVELOPMENT (in sampling) / PRODUCTION. Sampling creates and edits DEVELOPMENT styles through its own actions (`lib/styleSave.ts`) |
| `bom`, `bom_lines`, `bom_line_sizes` | **Masters** | A sample's BOMs are DRAFT rows here (see §5) |
| `routings` | **Masters** | A sample keeps its own route in the spec. Handover makes or links a routing |
| `warehouses` | **Inventory** | Sample stores are warehouses with `purpose = SAMPLING` |
| `purchase_order_lines` | **Purchase** | `sampleMaterialId` links a PO line to a sample row |

**`specification` JSON fields** (`SampleSpecification`). They are always read through `normaliseSpec`, never raw:
- `milestone`, `styleId`
- `construction` (now "construction notes"), `constructionRows`
- `techPackRef` (filled at release), `patternRef`
- `colours` (the grid; 0 pieces = not made; dropped at release), `measurements`
- `route`, `routeFrom` (the routing the route came from)
- `materials` (a copy of the rows)
- `boms` (`[{ bomId, version, colours }]`; empty = an older round with typed lines)
- `notes`, `reason` (why the round was started; set by the server only, never accepted from the client)

---

## 4. The flow, end to end

1. **New request** (buyer brief). Round 1 starts with the usual route, the construction table rows, and no BOMs.
2. **Style:** Create development style, or Link an existing style.
   - The colour grid fills with the style's colours.
   - The route fills from the style's routing: its own, then the chosen one, its garment type's, then any style's (`routingsFor`). This happens only on round 1, and only if nobody changed the usual route.
   - The request's season and garment come from the style.
3. **Specification:**
   - pieces per colour and size;
   - construction table and notes;
   - measurement points from the master;
   - **Materials: "Make a BOM"** opens the Masters BOM form preset to the style. Saving puts the BOM in `spec.boms`, and the server rebuilds the rows from its lines. "For this sample" sets the source (buy / buyer sends / store), a quantity typed by hand with its reason, the expected rate and remarks;
   - route.
4. **Release** (sampling approve).
   - Refused until every gap in `sampleSpecGaps` is closed, including every colour made being in exactly one BOM.
   - Release freezes the rows and records the tech pack.
   - The round's BOMs become its record: Masters edits them only as a new version, while the style is in sampling.
5. **Sourcing:** PO lines link to rows, and goods arrive in a sample store.
6. **Issue and use:** the `MATERIAL` action, from the sample store.
7. **Making:** steps and job work. **QC → buyer → decision.**
8. **Further rounds:** `NEW_ROUND` copies the spec and BOMs. Editing a record BOM makes v1.1, and the round moves to it; the row settings are kept through `copiedFromId`.
9. **Cost sheet** finalised.
10. **Handover** (sampling approve):
    - the style becomes PRODUCTION;
    - each approved colour goes with its sample BOM (DRAFT, no copy) or an approved BOM;
    - a routing is linked or made.
11. **Masters approves the BOM. Production accepts the handover** (`ACCEPT_HANDOVER`, production approve).

---

## 5. Boundaries with other modules — read before changing anything shared

The rule: **Sampling reads other modules' masters and writes only through their existing rules.** If you need a change in another module's file, keep it small, add only (no rewrites), date the comment, and tell that module's owner.

### 5.1 Masters
- **Styles**
  - Never change `stage` handling outside `lib/styleStage.ts`.
  - `assertStylesInProduction` and `styleInDevelopment` are what stop orders, MOs, routings, finished goods and tags for a style in sampling.
  - Sampling edits a DEVELOPMENT style only through `CREATE_STYLE` / `UPDATE_STYLE` in `sampling.service.ts`. The Masters style screen refuses production-only things for it.
- **BOM** (`routes/master.routes.ts`, BOM section ~3800–4950). This PR changed these rules, so keep them:
  - A style in sampling **may** have DRAFT BOMs: `assertBomRefsExist` no longer refuses DEVELOPMENT.
  - **Approve is refused** while the style is DEVELOPMENT (`bomNotYetApprovable`, 409 `STYLE_IN_DEVELOPMENT`).
  - `BOM_SAMPLE_RECORD` (409): a DRAFT BOM that a released sample round was made from can't have its lines or costing changed **while the style is in sampling**, so a new version is made instead (the form does it). After handover the lock lifts.
  - `BOM_IN_SAMPLE` (409): delete or obsolete is refused while a DRAFT sample round uses the BOM.
  - Every BOM response carries `sampleRecord: boolean`; the form treats `true` like APPROVED, i.e. it revises.
  - The BOM list and the BOM Register show sample BOMs with "In sampling" / Stage.
  - Only APPROVED BOMs feed MOs (`findBom`), finished goods, job work, the MO cost sheet and sampling lookups. **Keep it that way**: the whole design depends on sample BOMs staying DRAFT until handover.
- **`BomFormDialog.tsx`** (Masters component used by Sampling, the BOM page and quotations). It has optional props for Sampling: `presetStyle`, `lockStyle`, `presetColours`, `onSavedBom`, `forSample`. Main's #185 added `forStyleId` / `forColours` for order lines, and both are kept. Don't remove either set.
- **Routing:** `StyleRoutingField` / `RoutingFormDialog` have a `forSample` prop. A style in sampling can't own a routing (`routing.service.ts`), so its route lives in the spec.
- **Measurement Parameters:** owned by Sampling (`crudRouter` in `master.routes.ts`, screen key `masters.measurement-parameters` in `lib/accessCatalog.ts`, Sidebar entry).
- **`MasterFormDialog.tsx`** chip fields now show a word the record has that the list lacks (`chipChoices.ts`). This is a shared component: test any chip field after changing it.
- **Dropdown Lists** (garment, collar, sleeve, fit, wash care): read only. Sampling lookups return `garmentTypes`.

### 5.2 Inventory
- **Sample stores:**
  - warehouses with `purpose = SAMPLING`;
  - stock in them is moved only by sampling issues, returns and GRNs (`stock.service.ts` ~478 `sampleStoreMayMove`);
  - inventory reports already handle them (`reports/definitions/inventory-*.ts`, `stock-*.ts`, `material-consumption.ts`, `reorder-status.ts`). **Don't add a stock-key dimension.** The pool is worked out from documents (`samplePool.service.ts`).
- The `MATERIAL` action posts through the normal stock writer. Change stock behaviour only in `stock.service.ts`, with the Inventory owner.
- Item variants: `lib/variants.ts` blocks variant changes while a sample line is open. A sample row can't use a variant parent (`PICK_A_VARIANT`).

### 5.3 Production
- A sample is **not** an MO. Process transfers, bundles, WIP and job-work orders all need an MO, so samples run on their own making steps (`sampleMaking.service.ts`), reusing processes, departments, contractors and job workers.
- `production.routes.ts`, `sales.routes.ts` and `finishedGoods.routes.ts` call `assertStylesInProduction`: a style in sampling can't be ordered or made in bulk. Don't loosen this.
- At handover the style becomes PRODUCTION. Only from then can Masters approve its BOM and Production use it.

### 5.4 Material Requisition
- **Sampling does not use requisitions.** Material for a sample is issued straight from the sample store with the `MATERIAL` action (`sampling.routes.ts` ~526 notes this).
- The production rule "a requisition needs a released MO" (NEEDS_MO) stays as it is. Don't route sample issues through requisitions, and don't let requisitions draw from sample stores.

### 5.5 Purchase
- **PO lines:** `purchase_order_lines.sampleMaterialId` links a PO line to a sample row. `assertSampleLines` refuses DRAFT rounds, so only released rows are bought for.
- **Purchase UI:** `PurchaseOrderDialog`, `BookGrnDialog`, `ReceiveGoodsDialog`, `receiving/*` show sample lines. `purchaseShortfall.service.ts` reads them.
- Changing PO or GRN payloads needs a check run of `check-sample-sourcing.cjs`.

### 5.6 Shared "hot" files (several people edit these — keep hunks small and additive)
- `packages/database/prisma/schema.prisma`
- `apps/api/src/lib/accessCatalog.ts`
- `apps/web/src/components/layout/Sidebar.tsx`
- `apps/api/src/routes/master.routes.ts`
- `apps/api/src/schemas/master.schemas.ts`
- `packages/shared/src/index.ts`
- `apps/web/src/lib/api.ts`
- `apps/web/src/components/masters/BomFormDialog.tsx`, `MasterFormDialog.tsx`
- `apps/web/src/components/ui/FilePreview.tsx`, `fileKinds.ts`, `purchase/AttachmentsBox.tsx`

---

## 6. Working rules (these prevent most clashes)

1. **Your own worktree.** Never switch branches in the main folder (`Desktop/LD Cotton ERP`) and never restart its servers. Other sessions use it. Work in a worktree, e.g.

   ```
   git worktree add "../LD ERP Sampling Aditya" -b feat/sampling-<topic> origin/main
   ```

2. **Before every PR, and each morning:**
   - `git fetch origin`, then rebase on `origin/main`;
   - run all 20 check sets (the 18 in the loop below, and the two tech pack reader checks in §9);
   - for every other open branch, check `git merge-tree --write-tree --name-only --no-messages <yours> <theirs>`, and name any overlap in the PR text.
3. **Migrations:**
   - Create one by writing the SQL file by hand (additive and nullable where possible). **Never** `prisma migrate dev`, `db push`, `migrate reset` or `prisma format`, and never point a shadow database at the real one.
   - Apply with `migrate status`, then `migrate deploy`: on local databases while working, and on live **before** the PR is merged. On live, take a backup first (`tools/backup-db.ts`).
   - The API build refuses to deploy when a migration is missing (`tools/check-migrations-applied.ts`).
4. **Test data never goes on live.** Checks refuse non-local databases. No VHAGAR data in tests.
5. **Screens:**
   - plain English;
   - every window in `FormFrame`;
   - Save stays enabled and says what's missing;
   - `StepInput` on number boxes;
   - no `dark:` classes (use theme tokens);
   - date, person and note at the top of process windows.
6. **Commits:** local commits only; push and PR only when the owner says so. PR text in plain business words.

### Local test stack (how this branch was tested)
- **Embedded Postgres** binary: `C:\Users\Admin\Desktop\LD ERP CGRN\e2e\node_modules\@embedded-postgres\windows-x64\native\bin\postgres.exe -D <data dir> -p <port> -h 127.0.0.1`.
- **Databases:**
  - `55439`: the owner's test copy, data in `Desktop/LD ERP Sampling/.local-sampling/data`;
  - `55440`: the scratch copy for checks;
  - `55441`: the guide copy.

  Each has a database `lderp_sampling`, schema `ld_erp`.
- **Servers:**
  - test web on 3302 (`tools/sampling-web.cjs`, dev mode, `SAMPLING_WEB_DIST=.next-sampling`);
  - test API on 5102 (`node --require tools/register-ts.cjs apps/api/src/index.ts` with local env: `STORAGE_DRIVER=local`, `SAMPLING_ENABLED=true`, throwaway JWT secrets).
- **Running the checks:**

  ```
  export DATABASE_URL='postgresql://postgres@127.0.0.1:55440/lderp_sampling?schema=ld_erp'
  for t in check-sampling check-sample-sourcing check-sample-pool check-sample-making check-sample-review \
    check-sample-cost check-sample-handover check-sample-store-material check-sample-bin check-sample-lists \
    check-sampling-ui check-local-storage check-storage-settings check-style-codes check-measurement-parameters \
    check-tech-pack check-sample-carry-forward check-sample-bom; do node tools/$t.cjs > /tmp/$t.log 2>&1; echo "$t $?"; done
  ```

- **Regenerating the Prisma client:** a running API locks the client file, so stop the local APIs first.

---

## 7. Migrations in this PR (all additive)

| Migration | What |
|---|---|
| `20261215140000_measurement_parameters` | New table `measurement_parameters` |
| `20261215160000_sample_tech_packs` | New table `sample_tech_packs` |
| `20261216100000_measurement_points_starter` | Data only: 20 standard points; keeps a point of the same name |
| `20261216140000_sample_material_bom` | `sample_materials.bomId` (FK → bom, RESTRICT) + `sizeQty` jsonb + index |

These were applied to live on 16 Dec 2026, before the PR. A backup was taken first (see the PR text).

---

## 8. Open items and known small issues

**Waiting for the owner**
- A point added from a sample with no garment type yet is saved for every garment.
- The merchandiser's own tech pack format, if they want it matched.

**Deferred small issues (safe to pick up)**

*Sample BOM* — items 1–7 fixed in LD-547 (22 Dec 2026). Each has a check in `tools/check-sample-bom.cjs`.
1. ~~Two BOMs covering the same colour fail the draft save with "Line N".~~ The draft saves; release names the colour ("White is in two BOMs"). Rows built from BOMs are left out of `repeatedBomLines`. "Make a BOM" presets only the colours with no BOM yet, so with every colour covered the colours are picked.
2. ~~A row's expected rate stops following the BOM's rate.~~ A row's expected rate is its BOM line's rate whenever the line has one (Masters saves a missing rate as 0). A typed rate stands only where the line has none. The rate box is read only for such rows, and `bomsById` lines carry `rated` (not the rate).
3. ~~Adding a second colour loses the row settings.~~ A row whose colour scope changes ("every colour" ↔ one colour) is found again and keeps its id and settings. A row it splits into keeps source and remarks, but not a quantity typed for the whole.
4. ~~`MAKE_SAMPLE_BOM` gaps.~~ It now:
   - refuses lines with no quantity, naming them;
   - prices and costs the BOM with `bom.service` (header total and cost per piece);
   - picks a version no BOM of any of its colours has, under Masters' lock;
   - writes the Masters audit rows;
   - keeps every typed setting on every row its BOMs give;
   - warns, naming them, when lines for a 0-piece colour are left out.
5. ~~A size-run change ignores draft BOMs.~~ `UPDATE_STYLE` follows the Masters rules: the run stays while a live BOM gives quantities by size (`STYLE_SIZE_RUN_IN_USE`), and a colour stays while a live BOM is for it (`STYLE_COLOUR_IN_USE`).
6. ~~Copy-then-save leaves a version behind; a BOM joins only through a draft save.~~ The BOM form saves a new version in one call: create with `copiedFromId`, which either makes it or refuses it whole. Masters' create now treats an explicit `null` routing or base size as "none". A BOM joins the round by saving the BOM list alone (`SAVE_DRAFT {boms}`), so the rest of the draft stays as typed. The BOM panel offers the style's BOMs that are on no round ("Already in Masters for this style").
7. ~~"Pick an approved BOM" for an obsolete own BOM.~~ Handover now says "White was made from v1.0, which is obsolete in Masters now…", or that it was deleted.

*Part 1*
8. Linking style B straight over style A leaves the grid empty.
9. Older drafts start with an empty construction table.
10. An old open tech pack tab shows "Validation error" on save.
11. A garment word in different capitals shows as unpicked on the request.
12. The "Construction" star shows even though notes alone are enough.

*Files and tech pack*
13. Thumbnails load the full-size picture.
14. Logo placement with a long address.
15. Accessibility labels on a few tech pack controls.

---

## 9. Tech pack reader (LD-550)

**What it does.** **Read**, beside a PDF, JPG or PNG in a request's Files, sends the file to an AI model through OpenRouter. A review window lists what the model read, each with its page. The merchandiser ticks what to keep and presses **Fill**. Read only stores the answer (`sample_tech_pack_reads`, every read kept); nothing reaches the sample until Fill.
- **Fill writes typed fields only**, in one transaction through `UPDATE_REQUEST`, `SAVE_DRAFT` and `saveTechPackDraft`, so each keeps its own checks: the request (style ref, season, garment type on an exact Dropdown Lists match, brief added to), the specification (construction rows merged by area, wash notes) and the tech pack (cover description, artwork, labels, quality notes).
- **Tick rule:** an empty field starts ticked, the same value is greyed, a different one starts unticked and is replaced only when ticked. Nothing is removed.
- **Masters values** (colours, sizes, measurements, materials, buyer, brand, a garment type not in Dropdown Lists) are only listed as a checklist, with their ticks kept on the read. They are never written.

**Where the code is**
- Shared: `techPackReading.ts` (what the model returns, the prompt, `checkReading`, `parseModelText`, `READ_LIMITS`) and `techPackFill.ts` (`planFill`, `applyFill`; the screen and the server use the same plan).
- API: `lib/aiConfig.ts` (`getReaderConfig`, `saveReaderConfig`); `services/techPackReader/` (`models.ts` the Auto pick, `read.ts` the read, `fill.ts` Fill and the checklist); `routes/settings.routes.ts` (`/settings/ai/reader`); `routes/sampling.routes.ts` (`/:id/attachments/:attachmentId/reads`, `…/reads/latest`, `/:id/tech-pack-reads/:readId/plan|fill|checklist`, and `readerOn` on `/lookups`).
- Web: `settings/TechPackReaderCard.tsx` (Settings → Assistant); `sampling/techPack/TechPackReadWindow.tsx` and `TechPackReadRows.tsx`; `SampleFiles.tsx` adds Read through a new optional `actions` prop on `purchase/AttachmentsBox.tsx` (a shared file).
- Permissions: Read, Fill and ticks need `sampling:edit`; the Settings card needs Settings view or edit.
- Built in: files up to 20 MB, `max_tokens` 8000, 150 s limit, `data_collection: 'deny'`, `maxRetries: 0` (one press, one charge). The OpenRouter key is never returned, logged or audited.

**Settings and env**
- `app_settings` keys, kept apart from the chat's so the two never mix: `ai.openrouterApiKey` (printable, no spaces, trimmed on save), `ai.techPackModel` (a model id or `auto`), `ai.techPackAutoModel` (what Auto last picked, with its time), `ai.techPackEnabled` (on by default).
- A reading model reads PDFs and pictures with strict JSON and costs no more than $5 per million input tokens; `:batch` variants (queued, so slow) and moving `~…-latest` names are never on the list.
- Auto is low cost and fast (the owner, 23 Dec 2026): of the reading models at no more than $0.50 per million input tokens, it takes the first of `AUTO_TRIED_MODELS` in `models.ts` that is listed (Gemini 3.1 Flash Lite, then Gemini 3.5 Flash Lite, then GPT-6 Luna: tried on the real Vhagar tech pack at about 3 s and $0.003 a read; the trial is written up there). With none of them listed, it keeps the faster half by OpenRouter's `throughput-high-to-low` order and takes the top-ranked of those by `intelligence-high-to-low`. Without the speed order it takes the top-ranked cheap one. It looks again after 24 hours, or at once if the kept answer is one Auto would no longer take. Pinning a model overrides it and may be any reading model, for a stronger reader: the pin is used as it is when OpenRouter's list cannot be reached, and Auto is used if the list is reached and no longer holds it.
- Env, all optional: `OPENROUTER_API_KEY` (used only when no key is saved in Settings), `OPENROUTER_BASE_URL` (default `https://openrouter.ai/api/v1`) and `TECH_PACK_READ_TIMEOUT_MS` (default 150000). The last two are read once, at load.

**Checks.** `check-tech-pack-reader-pure.cjs` (no database) and `check-tech-pack-reader.cjs` (local `lderp_sampling` plus a stub OpenRouter it starts itself, pointed at by the two env vars above). **No check calls the real OpenRouter or uses a real key.** Run both along with the 18 sets above: 20 sets in all. The reader check accepts only the database on port 55439, not the scratch copy, and puts back the reader's saved settings (a key typed into the pilot, say) when it finishes.

**Migration.** `20261223120000_sample_tech_pack_reads` is one new, empty, additive table. Apply it to live **before** the merge, backup first (§6). A local `migrate diff` also shows three older drift items in tables this PR never touched (the `grn_lines.packQtys` default and the foreign keys `purchase_order_lines.shortClosedById` and `supplier_payments.reversedById`): on live, look only at the `sample_tech_pack_reads` lines.

**Small items left for later**
1. Two presses can make two paid reads: the window disables Read while one runs, the server does not. A 20 MB file also takes about 100 MB of memory while it is sent, and concurrent reads are not capped.
2. OpenRouter's model list is fetched again on every Settings open, save and Check, and on every read with a pinned model. A short in-memory cache would do.
3. `/lookups` waits for `getReaderConfig` inside `Promise.all`; if that throws, the Sampling page returns 500. Add `.catch(() => false)`.
4. Edges in cleaning the answer: `parseModelText` fails when prose with braces comes before unfenced JSON; a nearly full brief can gain a few stray characters.

## 10. Merchandiser feedback, 24 Dec 2026 (LD-559)

The owner tested SMP-2627-0002 (MILANGE) with the merchandiser and brought back four changes. The design is `docs/superpowers/specs/2026-12-24-sampling-merchandiser-feedback-design.md` and the plan is `docs/superpowers/plans/2026-12-24-sampling-merchandiser-feedback.md`. None of them needs a migration.

**In-house or client, before the brand**
- New sample request and Edit request details ask **Sample for: In-house / Client or party** first. Both use `SampleForChoice` (in `SampleRequestEditor.tsx`).
- In-house is stored as it always was: `customerId` null. In-house hides Buyer, Buyer reference and Buyer style reference, and offers only our own brands (brand type not `CUSTOM`). A client sample needs its buyer.
- The rules are in `samplingFlow.ts`: `IN_HOUSE_LABEL`, `sampleForOf`, `brandsFor`, `keptBrand`, `partyProblem`, `partyFields`, `partyEdits`, `editBrands`, `editBrandAfter`. New sample request saves in-house with no buyer fields. In Edit request details, `partyEdits` clears the buyer, buyer reference and buyer style reference **only when a client request is switched to In-house**. A request already in-house keeps them, because the tech pack reader's Fill writes the style reference.
- `/lookups` brands and `request.brand` now carry `type`.
- Edit request details keeps the saved brand in its list when the brand cannot change (a style is set, or the request is released) or the request was already in-house, so an older in-house request with an outside brand can still be edited. The server does not refuse that combination. A client request switched to In-house while its brand can change offers only our own brands, and Save asks for one.
- Every screen, print and the sample bin say "In-house" where they said "Internal development".

**The tech pack in the New sample request window**
- An optional **Tech pack** box takes one PDF, JPG or PNG of up to 50 MB. Only users with `sampling:edit` see it. The window makes the request first, then calls `attachSampleFile` (`sampleUpload.ts`: send, then `ATTACH`).
- Uploads go through `sendRecordFile(basePath, recordId, file, body?)`, now exported from `purchase/AttachmentsBox.tsx` (a shared file: Purchase uses it too, unchanged). `sendSampleFile` is that call for `/sampling`, and the tech pack window's Make PDF uses it too.
- The new request opens at `sampleHref(number, { step: 'Brief', read, uploadFailed })`.
  - `read=<attachmentId>` opens the Read window on that file.
  - The read **starts by itself only** when the same tab's Create window left a one-time mark in sessionStorage (`markReadOnOpen` / `takeReadOnOpen`, key `sampling.readOnOpen`). A link with `?read=` alone opens the window, and someone must press Read. This stops a shared link spending on OpenRouter.
  - `uploadFailed=1` shows a note, "The request was made, but the tech pack did not upload. Upload it in Files.", which stays until a file is added.
  - The page then removes both from the address.
- The Files line now reads "Add the buyer's tech pack when you have it, or create our own. Add photos, patterns or anything else the sample needs."

**Average per piece instead of waste**
- Record what was used has no Waste box: what is not returned counts as used. Its **Average per piece** column shows the use over the line's pieces, beside the planned `qtyPerPiece`. The average is over everything the line used, earlier use included (`averageAfterUse`).
- Pieces are counted with `piecesForLine` the way the sample cost counts them: the last step's done count for the line's colour, or for the whole round on a line for every colour. Until any are made, the pieces planned are used, marked "on planned pieces".
- Other helpers: `averagePerPiece`, `averageText`, `roundHasWaste`.
- The round's materials table shows **Average**, marked "on planned pieces" until making has recorded pieces. Its Waste column shows only on a round that already has waste recorded.
- `materialActions` no longer offers WASTE, and `usageBatch` sends only USE.
- **The server still accepts a WASTE movement**, and the sample cost still counts recorded waste. Nothing on screen offers it.

**The tech pack window, from scratch**
- **Sketches:** an **Upload picture** button, shown only with the right to attach, sends the picture to Files and adds a sketch on it.
- **Construction** is editable in the tech pack window, and **Save construction** sends a `SAVE_DRAFT` partial patch (`constructionRows`, `construction`) to the latest round.
  - `onSpecSaved` then runs SampleFiles' `onFilled`, which bumps `specEpoch`, so the spec editor behind reloads.
  - `constructionLock` makes it read-only, with its reason, in three cases: without the edit right, on a released round ("Fixed for round N; start a new round to change it."), and while the specification behind has unsaved changes. The window takes the user's edit right (`canChange`) apart from "files are closed" (`canAttach`), so an editor on a cancelled or handed-over request is shown the closed reason or the released-round sentence, never a missing right.
  - Unsaved construction counts as the window's unsaved changes.
- **Bill of materials, Colourways, Measurement sheet** say where they come from. Each has an **Open Specification → …** button (`SPEC_PART_OF`).
  - The workspace's `openSpec(part)` moves to the latest round (the one the tech pack is made from) and switches to Technical.
  - When that round's specification is editable, it sets `reveal`. `SampleSpecEditor` unfolds that part and scrolls to it, then calls `onRevealed`, and the workspace clears `reveal`, so a later reload of the editor never replays it.
  - On a read-only specification, `openSpec` only shows its Technical tab.

**Checks.** New checks in `check-sampling-ui.cjs` cover the rules above, and check the screens by their source text. `check-sampling.cjs` checks that each brand carries its type.
