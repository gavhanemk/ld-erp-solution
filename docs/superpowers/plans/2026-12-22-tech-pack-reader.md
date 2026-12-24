# Tech Pack Reader Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A merchandiser presses **Read** on a buyer's tech pack file and an AI model (through OpenRouter) reads it. They tick what to keep on one review screen, and **Fill** writes it into the request, the round's specification draft and the tech pack form's draft. Colours, sizes, measurements and materials go on a Masters checklist.

**Architecture:**
- **Pure logic (testable without a database):** what the model must return, the check of its answer, and the fill plan. These live in `packages/shared/src/techPackReading.ts`, so the review screen and the server compute exactly the same rows.
- **Server, under `apps/api/src/services/techPackReader/`:**
  - picks the OpenRouter model;
  - reads the file from storage and calls OpenRouter through the existing `openai` package;
  - keeps every read in a new table;
  - applies a Fill in one transaction through the existing `UPDATE_REQUEST` and `SAVE_DRAFT` actions and `saveTechPackDraft`.
- **Web:** a Read action on each file row, a review window, and a "Tech pack reader" card in Settings → Assistant.

**Tech Stack:** Express + Prisma (PostgreSQL schema `ld_erp`), Next.js, zod, `openai` npm ^7.9 (already a dependency), node check scripts in `tools/` run through `tools/register-ts.cjs`.

**Spec:** `docs/superpowers/specs/2026-12-22-tech-pack-reader-design.md` (approved 22 Dec 2026). Read it before any task.

## Global Constraints

**Workspace**
- Work only in worktree `c:\Users\User\Desktop\All Projects\ld-cotton-erp\ld-erp-LD-550`, branch `LD-550-sampling-read-a-buyer-s-tech-pack-pdf-in`. LD Boards card LD-550 is claimed; write one log note per finished task.

**Databases and migrations**
- **Never** run prisma, db, seed or `pnpm db:*` against `apps/api/.env` or `packages/database/.env`: that is the shared live database.
- Checks run only against local `lderp_sampling` on `127.0.0.1:55439`. Each check script refuses any other database, as `tools/check-sample-bom.cjs` does.
- The migration is hand-written SQL. Never run `migrate dev` or `db push`, and never edit an applied migration.
- The live migration is applied only on the owner's say-so, with a backup first (Task 9).

**Dependencies, commits and pushes**
- No new npm packages. OpenRouter is called with the existing `openai` package (`baseURL`), and other calls use plain `fetch`.
- Commit steps run only after the owner has said commits on this branch are fine. The commit form is: `git -c user.name=ai.linkdprints -c user.email=ai.linkdprints@gmail.com commit`, with a message ending in `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Never commit `apps/web/next-env.d.ts`. Push and PR only on the owner's say-so.

**Keys, cost and privacy**
- The OpenRouter key is never returned by any route, never logged and never written to the audit trail; only `maskKey` and "key changed" may appear.
- Fixed values (exact):
  - auto-pick price ceiling **$5 per million input tokens**;
  - file limit **20 MB**;
  - `max_tokens` **8000**;
  - read time limit **150 seconds**;
  - auto-pick re-check after **24 hours**.
- File types that can be read: PDF, JPG, PNG only (by stored `mimeType`, falling back to the file-name extension).
- OpenRouter requests carry `provider: { require_parameters: true, data_collection: 'deny' }`.
- The SDK is created with `maxRetries: 0`, so one press is never charged twice.

**Wording on screen**
- Plain sentences, as in the spec's sketch.
- Errors name the model used:
  - 402: "The OpenRouter key is out of credit."
  - 403 or 429: "OpenRouter is limiting requests. Try again in a minute."
  - Timeout: "The model took longer than 2 minutes and was stopped."
  - An answer that does not fit: "The model's answer could not be used. Try Read again, or pin another model."

## Review Focus

1. **A long or heavy scan whose answer is cut off** (`finish_reason: 'length'`). Expect "The model's answer was cut off. Try Read again, or pin another model.", with no read row stored and no fields filled. The test is in Task 5.
2. **A provider that ignores strict mode** and wraps the JSON in ```` ```json ```` fences or adds a sentence around it. Expect the fences to be stripped and the JSON used. Prose with no JSON object gives the "could not be used" error. The tests are in Tasks 1 and 5.
3. **The sample changes between Read and Fill.** Another window saves, or the file is removed while the review window is open. Expect Fill to refuse with the existing `STALE_SAMPLE` message, or "That file is no longer on this request.", and nothing to be written. The test is in Task 7.
4. **Read values longer than their target field, or holding markup**, for example a 6,000-character description, or `<script>`. Expect them cut to the target field's zod maximum and shown as plain text, never as HTML. The test is in Task 1; React escaping covers the screen.
5. **A key pasted with spaces or a line break, or the env key used with no saved key.** Expect the key trimmed on save, Settings to say "From the server's settings (.env)", and the reader to work. The test is in Task 3.

---

### Task 0: Workspace and local database

**Files:** none changed.

- [ ] **Step 1:** In the worktree, run `pnpm install --frozen-lockfile`. Expected: it finishes with no lockfile change (`git status` is clean apart from the two docs).
- [ ] **Step 2:** Run `Get-Content .local-sampling/processes.json` in `ld-erp-LD-547`. If that file exists, the LD-547 pilot is running on port 55439. **Ask the owner** before running `tools/sampling-local.ps1 -Action Stop` there, since both worktrees' pilots use port 55439.
- [ ] **Step 3:** Run `powershell -NoProfile -ExecutionPolicy Bypass -File tools/sampling-local.ps1 -Action Prepare`. Expected: exit 0; migrations deployed to local `lderp_sampling`; fixtures loaded.
- [ ] **Step 4:** Run `node tools/check-tech-pack.cjs`. Expected: all `PASS`, as a baseline before any change.

---

### Task 1: What the model returns, and the check of its answer

**Files:**
- Create: `packages/shared/src/techPackReading.ts`
- Modify: `packages/shared/src/index.ts` (add `export * from './techPackReading'`)
- Test: `tools/check-tech-pack-reader-pure.cjs` (new; no database; `require('./register-ts.cjs')` then `require('../packages/shared/src/techPackReading.ts')`)

**Interfaces:**
- Consumes: `CONSTRUCTION_AREAS`, `ARTWORK_TECHNIQUES`, `TECH_PACK_LABELS`, `TECH_PACK_MAX_ARTWORK` from `packages/shared/src/techPack.ts`.
- Produces:

```ts
export interface ReadValue { value: string; page: number }
export interface ReadConstruction { area: (typeof CONSTRUCTION_AREAS)[number]; seam: string; finish: string; notes: string; spi: number | null; page: number }
export interface ReadArtwork { placement: string; technique: ArtworkTechnique; colours: string; widthCm: number | null; heightCm: number | null; notes: string; page: number }
export interface ReadLabelNote { placement: string; notes: string; page: number }
export interface ReadFlag { text: string; pages: number[] }
export interface TechPackReading {
  styleRef: ReadValue | null; season: ReadValue | null; garmentCategory: ReadValue | null; description: ReadValue | null
  construction: ReadConstruction[]; washAndFinish: ReadValue | null
  artwork: ReadArtwork[]
  labels: Partial<Record<TechPackLabelKey, ReadLabelNote>> & { folding?: ReadValue; polybag?: ReadValue; cartonMarking?: ReadValue }
  qualityNotes: ReadValue | null; specialInstructions: ReadValue | null
  masters: { colours: ReadValue[]; sizes: ReadValue[]; measurements: ReadValue[]; materials: ReadValue[]; buyerName: ReadValue | null; brandName: ReadValue | null }
  flags: ReadFlag[]
}
export const TECH_PACK_READING_JSON_SCHEMA: Record<string, unknown> // strict JSON Schema of TechPackReading for response_format
export const TECH_PACK_READING_PROMPT: string // the instructions sent with the file
export function checkReading(raw: unknown): TechPackReading // throws ReadingUnusable
export class ReadingUnusable extends Error {}
export function parseModelText(text: string): unknown // strips ```json fences / surrounding prose, JSON.parse; throws ReadingUnusable
```

- [ ] **Step 1: Write the failing checks** in `tools/check-tech-pack-reader-pure.cjs`. Use the `check(label, fn)` helper and `node:assert/strict`, as in `tools/check-sample-bom.cjs`:
  - `reading: a value with no page is dropped`:
    - given `{ styleRef: { value: 'VH-FT26A' } }`, `checkReading(...).styleRef === null`;
    - given `{ styleRef: { value: 'VH-FT26A', page: 1 } }`, the result keeps `{ value: 'VH-FT26A', page: 1 }`.
  - `reading: page must be a whole number from 1`: `page: 0`, `page: 1.5` and `page: '2'` are each dropped.
  - `reading: construction area outside CONSTRUCTION_AREAS is dropped`: `area: 'Neckline'` is dropped, and `area: 'Collar'` is kept.
  - `reading: artwork technique outside ARTWORK_TECHNIQUES is dropped`, and `artwork` is cut to `TECH_PACK_MAX_ARTWORK` (12).
  - `reading: text is cut to the target field's maximum`:
    - a 6,000-character `description.value` comes back at 4,000 (the request `brief` limit, `text(4000)` in `apps/api/src/schemas/sampling.schemas.ts`);
    - a `<script>x</script>` value is kept as plain text (no stripping; React escapes it).
  - `reading: missing lists become empty lists`: `checkReading({})` gives `construction: []`, `artwork: []`, `flags: []`, and every `masters` list is `[]`.
  - `reading: not an object is unusable`: `checkReading('hello')` throws `ReadingUnusable`.
  - `model text: fences and prose are stripped`:
    - ```` 'Here it is:\n```json\n{"flags":[]}\n```' ```` parses to `{ flags: [] }`;
    - `'no json here'` throws `ReadingUnusable`.
  - `schema: strict and complete`: `TECH_PACK_READING_JSON_SCHEMA.additionalProperties === false`, and its `required` lists every top-level key of `TechPackReading`.
- [ ] **Step 2: Run it** with `node tools/check-tech-pack-reader-pure.cjs`. Expected: FAIL, because the module `techPackReading.ts` does not exist.
- [ ] **Step 3: Implement `techPackReading.ts`.**
  - Cut lengths: take each target's maximum from the zod field it fills:
    - request fields from `createSampleSchema`;
    - construction from `specFields.constructionRows`;
    - tech pack fields from `techPackContentSchema`.

    Copy the numbers into a `READ_LIMITS` const with a comment naming each source field; shared must not import the API.
  - The prompt must say, in plain words:
    - read only what the pages show;
    - leave a field out rather than guess;
    - quote the buyer's words;
    - give the page number for every value;
    - report a contradiction or a missing sheet as a flag instead of choosing a side;
    - put colours, sizes, measurements, materials, buyer and brand under `masters`;
    - skip trim rows that only say "-".
- [ ] **Step 4: Run it again.** Expected: all `PASS`.
- [ ] **Step 5: Commit.** Message: `feat(sampling): tech pack reading shape and answer check (LD-550)`.

---

### Task 2: Reader settings and the model choice

**Files:**
- Modify: `apps/api/src/lib/aiConfig.ts` (new keys and functions; the chat's config is unchanged)
- Create: `apps/api/src/services/techPackReader/models.ts`
- Test: `tools/check-tech-pack-reader-pure.cjs` (the pure model filter), and `tools/check-tech-pack-reader.cjs` (new; local DB plus a stub OpenRouter server; setup as in `tools/check-storage-settings.cjs`, which upserts a company)

**Interfaces:**
- Produces, in `aiConfig.ts`:

```ts
// KEYS add: openrouterApiKey 'ai.openrouterApiKey', techPackModel 'ai.techPackModel',
//           techPackAutoModel 'ai.techPackAutoModel', techPackEnabled 'ai.techPackEnabled'
export interface ReaderModel { id: string; name: string; promptPrice: number; completionPrice: number } // USD per token, as OpenRouter gives
export interface ReaderConfig {
  apiKey: string | null; source: 'settings' | 'environment' | 'none'
  pinned: string | null            // null = Auto
  auto: (ReaderModel & { checkedAt: string }) | null
  enabled: boolean                 // default true once a key exists
}
export async function getReaderConfig(force?: boolean): Promise<ReaderConfig> // env: OPENROUTER_API_KEY, via realKey()
export async function saveReaderConfig(companyId: string, patch: { apiKey?: string | null; pinned?: string | null; auto?: ReaderConfig['auto']; enabled?: boolean }): Promise<void>
```

- Produces, in `models.ts`:

```ts
export const OPENROUTER_BASE = process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1'
export const READER_MAX_PROMPT_USD_PER_M = 5
export const READER_RECHECK_MS = 24 * 60 * 60 * 1000
export interface OpenRouterModel { id: string; name: string; pricing: { prompt: string; completion: string }; architecture: { input_modalities: string[] }; supported_parameters: string[]; expiration_date?: string | null; benchmarks?: { artificial_analysis?: { intelligence_index?: number } } }
export function readingModels(list: OpenRouterModel[]): ReaderModel[] // filtered, best first
export async function fetchReadingModels(): Promise<ReaderModel[]>   // GET {OPENROUTER_BASE}/models?sort=intelligence-high-to-low, then readingModels()
export async function resolveReaderModel(opts?: { recheck?: boolean }): Promise<{ model: ReaderModel; how: 'pinned' | 'auto' | 'kept'; note: string | null }>
```

- [ ] **Step 1: Write the failing pure checks** in `tools/check-tech-pack-reader-pure.cjs`:
  - `models: kept only with file and image input and structured outputs`. Of 6 fixture models, the result is exactly the ids that have both `file` and `image` in `input_modalities` and `structured_outputs` or `response_format` in `supported_parameters`.
  - `models: routers, :free, expiring and over-ceiling models are dropped`. Each of these is excluded:
    - `pricing.prompt === '-1'`;
    - an id ending `:free`;
    - a non-null `expiration_date`;
    - `pricing.prompt === '0.000006'` ($6 per M).

    `'0.000005'` ($5 per M) is kept.
  - `models: order is the list's order, score as tie-break`. With the API order kept, two models in input order A, B where B has the higher `intelligence_index` and A has none come out A, B. Given a list where neither has an order signal, they are sorted by `intelligence_index` descending.
- [ ] **Step 2: Write the failing DB checks** in `tools/check-tech-pack-reader.cjs`. Start a stub with `http.createServer` on port 0 and set `process.env.OPENROUTER_BASE_URL` to it before requiring any API module. The stub answers `/models`, `/key` and `/chat/completions` from per-test handlers, and records each request.
  - `reader config: env key used when none saved`: with `OPENROUTER_API_KEY=sk-or-env`, `getReaderConfig(true)` gives `{ apiKey: 'sk-or-env', source: 'environment' }`.
  - `model choice: auto picks the first reading model and keeps it`. After `resolveReaderModel()`:
    - `how === 'auto'`;
    - the `appSetting` `ai.techPackAutoModel` row holds that id with a `checkedAt`;
    - the stub saw exactly one `/models` call.
  - `model choice: kept answer used within 24 h`: a second `resolveReaderModel()` makes no new `/models` call.
  - `model choice: re-check after 24 h`: with `checkedAt` set 25 h ago, one `/models` call is made.
  - `model choice: list down uses the kept answer`. When the stub answers `/models` with 500:
    - `how === 'kept'`;
    - with nothing kept, it throws an `AppError` reading "Could not reach OpenRouter to choose a model".
  - `model choice: a pin not in the list falls back to Auto`:
    - `pinned = 'gone/model'` gives `how === 'auto'` and a `note` naming `gone/model`;
    - a pin that is in the list gives `how === 'pinned'`.
- [ ] **Step 3: Run both checks.** Run `node tools/check-tech-pack-reader-pure.cjs` and `node tools/check-tech-pack-reader.cjs`. Expected: FAIL, because the functions are missing.
- [ ] **Step 4: Implement it.**
  - `getReaderConfig` uses its own 20 s cache, cleared by `saveReaderConfig`.
  - `saveReaderConfig` trims the key; an empty string saves `null`.
  - The model ordering keeps the `/models` response order, which the `sort` parameter decides, and uses `benchmarks.artificial_analysis.intelligence_index` only to break ties or when the response is unordered.
- [ ] **Step 5: Run both checks again.** Expected: all `PASS`.
- [ ] **Step 6: Commit.** Message: `feat(settings): OpenRouter reader settings and model choice (LD-550)`.

---

### Task 3: Settings routes and the "Tech pack reader" card

**Files:**
- Modify: `apps/api/src/routes/settings.routes.ts` (new block under ASSISTANT)
- Modify: `apps/web/src/lib/settingsApi.ts` (add `ai.reader`)
- Modify: `apps/web/src/app/(dashboard)/settings/assistant/page.tsx` (new `SettingsCard` below "Connection", as the spec's sketch)
- Test: `tools/check-tech-pack-reader.cjs` (mount `settings.routes.ts` at `/settings` with the same fake user as `check-storage-settings.cjs`)

**Interfaces:**
- Consumes: `getReaderConfig`, `saveReaderConfig`, `fetchReadingModels`, `resolveReaderModel` (Task 2); `maskKey`, `writeAuditLog`.
- Produces these routes:
  - `GET /settings/ai/reader`: Settings view.
  - `PATCH /settings/ai/reader`: Settings edit. Body `{ apiKey?: string (max 200), pinned?: string | null, enabled?: boolean }`, strict.
  - `POST /settings/ai/reader/check`: Settings edit. Re-picks Auto now.
  - `POST /settings/ai/reader/test`: Settings edit. Calls `GET {OPENROUTER_BASE}/key`.

  `GET` and `PATCH` answer `{ success: true, data: ReaderSettingsView }`, where:

```ts
interface ReaderSettingsView { configured: boolean; keyHint: string | null; source: 'settings'|'environment'|'none'; enabled: boolean
  pinned: string | null; auto: { id: string; name: string; perTechPackUsd: number; checkedAt: string } | null
  pinNote: string | null           // resolveReaderModel's note, e.g. "gone/model is no longer on OpenRouter, so Auto is used."
  models: Array<{ id: string; name: string; perTechPackUsd: number }> } // models: readingModels for the Pin list; [] if OpenRouter is down
```

  `perTechPackUsd` = `promptPrice * 20000 + completionPrice * 4000`. This is my estimate for one 5-page tech pack; put it in a named constant `TECH_PACK_TOKENS = { prompt: 20000, completion: 4000 }`.

  `test` answers `{ success: boolean; message: string; creditUsd: number | null }`, where `creditUsd` is `limit_remaining`.

- [ ] **Step 1: Write the failing checks:**
  - `reader settings: key is trimmed, masked, never returned`. After `PATCH { apiKey: '  sk-or-v1-abcd1234\n' }`:
    - the stored value is `'sk-or-v1-abcd1234'`;
    - the response `keyHint` is `'••••••••1234'`;
    - `JSON.stringify(response)` does not contain `abcd1234`.
  - `reader settings: audit never holds the key`. The newest `auditLog` row with `entityType: 'TechPackReaderSettings'` has `after.apiKeyChanged === true`, and its JSON does not contain `abcd1234`.
  - `reader settings: pin must be a reading model`. `PATCH { pinned: 'not/a-model' }` gives 400 with code `INVALID_MODEL`; a listed id saves.
  - `reader settings: a pin that left OpenRouter says so`. If a saved pin is missing from the stub's `/models`, GET gives a `pinNote` naming it.
  - `reader settings: env key shows its source`. With no saved key and `OPENROUTER_API_KEY` set, GET gives `source: 'environment'` and `configured: true`.
  - `reader settings: test reports credit`. The stub `/key` returns `{ data: { limit_remaining: 8.12 } }`, so `creditUsd === 8.12`. When the stub returns 401, the answer is `success: false` with a sentence and no key in it.
  - `reader settings: needs Settings edit to change`. A user with only `settings:view` gets 403 on PATCH.
- [ ] **Step 2: Run** `node tools/check-tech-pack-reader.cjs`. Expected: the new checks FAIL with 404.
- [ ] **Step 3: Implement the routes** next to the `/ai` routes. Use the same `requirePermission(SETTINGS, …)`, and audit `entityType: 'TechPackReaderSettings'` with `{ apiKeyChanged, pinned, enabled }`.
- [ ] **Step 4: Add the web card.**
  - It has the fields in the spec's sketch: key (Replace / Remove), Model (Auto with name, price and "checked …", plus a Check again button; or Pin with a select of `models`), Credit with a Test button, and a "Reader switched on" toggle.
  - It lives in the existing page's file, unless that grows past ~450 lines; then use `apps/web/src/components/settings/TechPackReaderCard.tsx`.
- [ ] **Step 5: Run the check and both type-checks.** Run `node tools/check-tech-pack-reader.cjs`, `pnpm --filter api type-check` and `pnpm --filter web exec tsc --noEmit`. Expected: all `PASS`, and no type errors.
- [ ] **Step 6: Commit.** Message: `feat(settings): Tech pack reader card (LD-550)`.

---

### Task 4: The reads table

**Files:**
- Modify: `packages/database/prisma/schema.prisma`:
  - new model after `SampleTechPack`;
  - back-relations on `SampleRequest` (`techPackReads SampleTechPackRead[]`) and `SampleAttachment` (`reads SampleTechPackRead[]`).
- Create: `packages/database/prisma/migrations/20261222120000_sample_tech_pack_reads/migration.sql`
- Test: `tools/check-tech-pack-reader.cjs`

**Interfaces:**
- Produces this model:

```prisma
model SampleTechPackRead {
  id            String           @id @default(cuid())
  requestId     String
  request       SampleRequest    @relation(fields: [requestId], references: [id], onDelete: Cascade)
  attachmentId  String
  attachment    SampleAttachment @relation(fields: [attachmentId], references: [id], onDelete: Cascade)
  model         String
  result        Json
  checklistDone Json             @default("[]")
  applied       Json?
  costUsd       Decimal?         @db.Decimal(10, 6)
  seconds       Int
  readById      String
  readByName    String
  createdAt     DateTime         @default(now())
  appliedAt     DateTime?
  appliedByName String?
  @@index([requestId])
  @@index([attachmentId, createdAt])
  @@map("sample_tech_pack_reads")
}
```

- [ ] **Step 1: Write the failing check.** `reads: every read kept, all go when the file is detached`:
  1. Make a sample as `check-tech-pack.cjs` does (`customerId: 'sample-buyer'`, `brandId: 'sample-brand'`).
  2. ATTACH a local PDF.
  3. Insert two `sampleTechPackRead` rows for it, and check that `count === 2`.
  4. DETACH it through `POST /sampling/:id/actions`, and check that `count === 0`.
- [ ] **Step 2: Run** `node tools/check-tech-pack-reader.cjs`. Expected: FAIL, because `db.sampleTechPackRead` is undefined.
- [ ] **Step 3: Write the migration.** Hand-written SQL:
  - `CREATE TABLE "ld_erp"."sample_tech_pack_reads"` with the columns above;
  - two indexes;
  - two foreign keys `ON DELETE CASCADE`;
  - a header comment saying it is additive only.

  Match the quoting style of `20261222100300_bom_line_contrast/migration.sql`.
- [ ] **Step 4: Apply it locally.**
  1. Set `$env:DATABASE_URL='postgresql://postgres@127.0.0.1:55439/lderp_sampling?schema=ld_erp'`, and `$env:DIRECT_URL` to the same.
  2. Run `node node_modules/prisma/build/index.js migrate deploy --schema packages/database/prisma/schema.prisma`, then `generate`.

  Expected: "1 migration applied". Never run this without the local URL set in the same command.
- [ ] **Step 5: Run the check again.** Expected: `PASS`.
- [ ] **Step 6: Commit.** Message: `feat(db): sample_tech_pack_reads (LD-550)`.

---

### Task 5: Read a file

**Files:**
- Modify: `apps/api/src/lib/storage.ts`, adding `readObjectBytes`.
- Create: `apps/api/src/services/techPackReader/read.ts`
- Modify: `apps/api/src/routes/sampling.routes.ts`, adding routes next to `/:id/tech-packs`.
- Test: `tools/check-tech-pack-reader.cjs`

**Interfaces:**
- Consumes: `checkReading`, `parseModelText`, `TECH_PACK_READING_JSON_SCHEMA`, `TECH_PACK_READING_PROMPT` (Task 1); `getReaderConfig`, `resolveReaderModel`, `OPENROUTER_BASE` (Task 2); `SampleTechPackRead` (Task 4).
- Produces:

```ts
// storage.ts
export async function readObjectBytes(path: string): Promise<{ bytes: Buffer; mimeType: string | null }> // local: openLocalObject + collect; Supabase: GET /object/{BUCKET}/{objectKey(path)} with the service key
// read.ts
export const READ_MAX_BYTES = 20 * 1024 * 1024
export const READ_MAX_TOKENS = 8000
export const READ_TIMEOUT_MS = Number(process.env.TECH_PACK_READ_TIMEOUT_MS) || 150_000
export interface ReadView { id: string; attachmentId: string; model: string; reading: TechPackReading; checklistDone: string[]; applied: unknown | null; costUsd: number | null; seconds: number; readByName: string; createdAt: string; appliedAt: string | null; appliedByName: string | null }
export async function readTechPack(requestId: string, attachmentId: string, actor: Actor): Promise<ReadView>
export async function latestRead(requestId: string, attachmentId: string): Promise<ReadView | null>
```

- New routes:
  - `POST /sampling/:id/attachments/:attachmentId/reads`, needing `sampling:edit`. This is Read and Read again.
  - `GET /sampling/:id/attachments/:attachmentId/reads/latest`, needing `sampling:view`. It answers `{ data: ReadView | null }`.

**How `readTechPack` works:**
1. Check the request: not binned (`SAMPLE_BINNED`), not cancelled, and the attachment is on this request (404 "That file is no longer on this request.").
2. Check the reader: switched on, with a key. Otherwise 409 `READER_OFF`, "The tech pack reader is not set up. An admin adds an OpenRouter key in Settings → Assistant."
3. Check the file type is PDF, JPG or PNG, otherwise 400 `NOT_READABLE`. Check the size is at most `READ_MAX_BYTES`, otherwise 400 `FILE_TOO_BIG`, "Files over 20 MB cannot be read."
4. Call OpenRouter **outside any database transaction**:
   - `new OpenAI({ baseURL: OPENROUTER_BASE, apiKey, maxRetries: 0, timeout: READ_TIMEOUT_MS, defaultHeaders: { 'HTTP-Referer': process.env.FRONTEND_URL ?? '', 'X-OpenRouter-Title': 'LD ERP' } })`
   - `chat.completions.create` takes `{ model, max_tokens: READ_MAX_TOKENS, messages, response_format: { type: 'json_schema', json_schema: { name: 'tech_pack', strict: true, schema } }, provider: { require_parameters: true, data_collection: 'deny' }, plugins, usage: { include: true } }`. The OpenRouter-only fields go through the SDK's extra body.
   - A PDF goes as `{ type: 'file', file: { filename, file_data: 'data:application/pdf;base64,…' } }` with `plugins: [{ id: 'file-parser', pdf: { engine: 'native' } }]`.
   - An image goes as `{ type: 'image_url', image_url: { url: 'data:image/…;base64,…' } }`, with no plugins.
5. If `finish_reason === 'length'`, throw "The model's answer was cut off. Try Read again, or pin another model." Then `parseModelText` and `checkReading`.
6. Insert the row with the cost from `usage.cost` and the whole seconds taken. Return `ReadView`.

**Errors:**
- 402, 403, 429, a timeout, `ReadingUnusable`, and the cut-off answer each become an `AppError` with the Global Constraints wording, plus " (model: <id>)".
- OpenRouter's "no endpoints" answer for the data policy (404, or 400 whose message mentions endpoints or data policy) becomes "No provider of <model> promises not to keep the file, so it was not sent. Pin another model in Settings → Assistant." It never retries with data collection allowed.
- No row is stored on any error.

- [ ] **Step 1: Write the failing checks.** The stub `/chat/completions` returns a canned answer per test.
  - `read: request sent as the spec says`. For a PDF, the recorded body has:
    - `max_tokens === 8000`;
    - `response_format.json_schema.strict === true`;
    - `provider.data_collection === 'deny'` and `provider.require_parameters === true`;
    - `plugins[0].pdf.engine === 'native'`;
    - one content part with `type === 'file'` and `file_data` starting `data:application/pdf;base64,`;
    - the stub's `Authorization` header is `Bearer <saved key>`.
  - `read: a JPG goes as an image`: one `image_url` part, and no `plugins`.
  - `read: stored with model, cost and time`: `costUsd === 0.0412` from `usage.cost`, `model` is the resolved id, and `readByName === 'Test manager'`.
  - `read: Read again keeps the earlier read`: after two reads, there are 2 rows, and `latestRead` returns the newer one.
  - `read: refusals`:
    - a 21 MB file gives `FILE_TOO_BIG`;
    - a `.docx` gives `NOT_READABLE`;
    - the reader switched off gives `READER_OFF`;
    - a cancelled request gives 409.

    No stub call is made and no rows are added in any of these cases.
  - `read: provider errors become sentences`:
    - stub 402 gives a message starting "The OpenRouter key is out of credit." and containing the model id;
    - 429 gives the limit sentence;
    - with `TECH_PACK_READ_TIMEOUT_MS=300` and a stub that waits 1 s, the message is the timeout sentence;
    - stub 404 `{ error: { message: 'No endpoints found matching your data policy' } }` gives the "No provider … promises not to keep the file" sentence, and the stub saw exactly one chat call;
    - no rows are added.
  - `read: cut-off and unusable answers` (Review Focus 1 and 2):
    - `finish_reason: 'length'` gives the cut-off sentence;
    - content `'Sorry, I cannot.'` gives the "could not be used" sentence;
    - content wrapped in ```` ```json ```` fences is stored;
    - no rows are added for the first two.
  - `read: needs sampling edit`: `x-permissions: sampling:view` gives 403 on POST, and 200 on GET latest.
- [ ] **Step 2: Run** `node tools/check-tech-pack-reader.cjs`. Expected: the new checks FAIL with 404.
- [ ] **Step 3: Implement** `readObjectBytes`, `read.ts` and the routes.
- [ ] **Step 4: Run the check and the API type-check.** Run `node tools/check-tech-pack-reader.cjs` and `pnpm --filter api type-check`. Expected: all `PASS`, and no type errors.
- [ ] **Step 5: Commit.** Message: `feat(sampling): read a tech pack file through OpenRouter (LD-550)`.

---

### Task 6: The fill plan (pure)

**Files:**
- Modify: `packages/shared/src/techPackReading.ts`
- Test: `tools/check-tech-pack-reader-pure.cjs`

**Interfaces:**
- Consumes: `TechPackReading` (Task 1); `SampleConstructionRow`, `constructionFilled` from `packages/shared/src/sampling.ts`; `TechPackContent`, `TECH_PACK_MAX_ARTWORK`.
- Produces:

```ts
export interface FillContext {
  request: { buyerStyleRef: string | null; season: string | null; garmentCategory: string | null; brief: string; styleCode: string | null }
  /** Why nothing can be filled (handover, cancelled, binned), or null. */
  frozen: string | null
  round: { revision: number; state: string; constructionRows: SampleConstructionRow[]; construction: string }
  techPack: TechPackContent          // the draft, or the start content the browser built (startDraft)
  garmentTypes: string[]             // active GARMENT_TYPE dropdown labels
  seasons: string[]                  // seasons used in Styles
}
export type FillSection = 'REQUEST' | 'SPECIFICATION' | 'TECH_PACK'
export interface FillRow { key: string; section: FillSection; label: string; now: string | null; read: string; page: number; ticked: boolean; same: boolean; blocked: string | null }
export interface ChecklistItem { key: string; text: string; pages: number[] }
export interface FillPlan { rows: FillRow[]; checklist: ChecklistItem[]; flags: ReadFlag[]; frozen: string | null }
export interface FillResult {
  request: Partial<Pick<FillContext['request'], 'buyerStyleRef' | 'season' | 'garmentCategory' | 'brief'>> | null
  spec: { constructionRows: SampleConstructionRow[]; construction: string } | null
  techPack: TechPackContent | null
  applied: Array<{ key: string; target: string; was: string | null; now: string }>
}
export function planFill(reading: TechPackReading, ctx: FillContext): FillPlan
export function applyFill(reading: TechPackReading, ctx: FillContext, ticked: string[]): FillResult // throws Error naming the first ticked key that is blocked or unknown
```

**Keys** are deterministic:
- `request.buyerStyleRef`, `request.season`, `request.garmentCategory`, `request.brief`
- `spec.row.<index in reading.construction>`, `spec.notes`
- `pack.cover.description`, `pack.artwork.<i>`, `pack.labels.<labelKey>`, `pack.quality.notes`
- checklist keys: `masters.<list>.<i>` and `masters.garmentType`

- [ ] **Step 1: Write the failing checks.** The fixture reading is the Vhagar example in the spec's sketch.
  - `fill: empty fields start ticked, same values are greyed, different values start unticked`:
    - a `buyerStyleRef` of `null` gives `ticked: true`;
    - `'VH-FT26A'` gives `same: true, ticked: false`;
    - `'VH-OLD'` gives `ticked: false`, with `now: 'VH-OLD'`.
  - `fill: brief is added to, never replaced`. With `brief: 'Buyer wants it soft.'`:
    - the result's `brief` is `'Buyer wants it soft.\n\nFrom the buyer’s tech pack: Oversized drop-shoulder crew neck T-shirt…'`;
    - the row starts ticked;
    - it is cut to 4,000 characters.
  - `fill: garment category only on an exact Garment Type match`:
    - with `garmentTypes: ['T-Shirt']` and a read of `'t-shirt'`, the row fills `'T-Shirt'` (the list's spelling);
    - with a read of `'Oversized T-shirt'` there is no row, and the checklist has `masters.garmentType`, whose text contains `Oversized T-shirt`.
  - `fill: season takes the existing spelling`: with `seasons: ['SS-27']` and a read of `'ss27'`, the row's `read` is `'SS-27'`; with a read of `'AW28'`, the row's `read` is `'AW28'`.
  - `fill: season and garment category blocked by the style`: with `styleCode: 'ST-0042'`, both rows have `blocked: 'From style ST-0042. Change them with Edit style.'`, `ticked: false`.
  - `fill: construction rows merge by area`. The round has the five empty rows of `startingConstruction()`, plus a filled `Hem` row with `finish: 'Double needle'`. The read has `Collar` (1x1 rib), `Sleeve` (flat-lock), `Hem` (flat-lock, straight) and two `Other` rows.
    - Collar and Sleeve fill in place and start ticked.
    - Hem shows `now: 'Double needle'` and starts unticked.
    - Other is added at the end, as 2 new rows.
    - After `applyFill` with all keys ticked, the result has 5 + 1 + 2 = 8 rows, no row is removed, and Hem's finish is the read one.
  - `fill: released round blocks specification rows`: with `state: 'RELEASED'`, revision 2, every `SPECIFICATION` row has `blocked: 'Round R2 is released. Make a new round to change it.'`
  - `fill: frozen blocks everything`: with `frozen: 'This request has a production handover. Its details are now frozen.'`, `plan.frozen` is set, every row is blocked, and `applyFill` throws.
  - `fill: artwork added after existing rows, up to 12`: 11 existing rows plus 2 read rows gives 12 rows; the second read row is blocked with "Only 12 artwork rows fit."
  - `fill: applied lists exactly what was written`: `applied` has one entry per ticked key, with `was` and `now`.
  - `fill: an unknown or blocked ticked key is refused`: `applyFill(..., ['spec.row.99'])` throws a message naming `spec.row.99`.
- [ ] **Step 2: Run** `node tools/check-tech-pack-reader-pure.cjs`. Expected: FAIL, because `planFill` is not defined.
- [ ] **Step 3: Implement `planFill` and `applyFill`.** `applyFill` calls `planFill` and uses only its rows, so the screen and the server agree.
  - Read construction details map to `seam`, `finish` and `notes` as read. `spi` is taken only when it is a positive whole number.
  - Matching for garment type and season: lowercase, remove spaces and hyphens, then compare.
  - A new artwork row gets a fresh `key` (`crypto.randomUUID()` is fine in shared code on Node 20 and in browsers) and `attachmentId: null`.
  - Label rows write `{ placement, notes }`; the folding, polybag and carton strings are written directly.
  - Quality: `qualityNotes` and `specialInstructions` are joined with a blank line into `quality.notes`, under the tick rule.
- [ ] **Step 4: Run it again.** Expected: all `PASS`.
- [ ] **Step 5: Commit.** Message: `feat(sampling): tech pack fill plan (LD-550)`.

---

### Task 7: Fill and checklist ticks (server)

**Files:**
- Create: `apps/api/src/services/techPackReader/fill.ts`
- Modify: `apps/api/src/routes/sampling.routes.ts`
- Modify: `apps/api/src/schemas/sampling.schemas.ts` (two schemas)
- Test: `tools/check-tech-pack-reader.cjs`

**Interfaces:**
- Consumes: `planFill`, `applyFill` (Task 6); `actOnSample`, `sampleDetail` and `SampleAfterCommit` from `sampling.service.ts`; `saveTechPackDraft` from `sampleTechPack.service.ts`; `techPackContentSchema`; the `GARMENT_TYPE` dropdown query used at `sampling.service.ts` around line 2795. `Actor` is not exported there, so declare `type Actor = NonNullable<AuthRequest['user']>` in `fill.ts` and `read.ts`, as `sampling.service.ts:88` does.
- Produces:

```ts
// schemas
export const techPackFillSchema = z.object({ version: z.number().int().min(0), ticked: z.array(z.string().max(80)).max(200),
  techPackBase: z.string().datetime().nullable(), techPackStart: techPackContentSchema.nullable() }).strict()
export const techPackChecklistSchema = z.object({ done: z.array(z.string().max(80)).max(200) }).strict()
// fill.ts
export async function fillContext(tx: Tx, requestId: string, techPackStart: TechPackContent | null): Promise<FillContext>
export const techPackPlanSchema = z.object({ techPackStart: techPackContentSchema.nullable() }).strict()
export async function fillFromRead(tx: Tx, requestId: string, readId: string, d: z.infer<typeof techPackFillSchema>, actor: Actor, after: SampleAfterCommit): Promise<{ request: Awaited<ReturnType<typeof actOnSample>>; read: ReadView }>
```

- New routes:
  - `POST /sampling/:id/tech-pack-reads/:readId/plan`, needing `sampling:view`. Body `techPackPlanSchema`. It answers `{ data: FillPlan }`, built from the database, with the existing draft, or `techPackStart` when there is none. This is the list the review screen shows, so the screen and Fill always agree.
  - `POST /sampling/:id/tech-pack-reads/:readId/fill`, needing `sampling:edit`. Body `techPackFillSchema`. It runs in one `prisma.$transaction(…, T)` and audits like `/:id/actions`.
  - `PUT /sampling/:id/tech-pack-reads/:readId/checklist`, needing `sampling:edit`. Body `techPackChecklistSchema`.

**How `fillFromRead` works**, all in the caller's transaction:
1. Lock the request row with `FOR UPDATE`, as `actOnSample` does.
2. Check that the read belongs to this request and its attachment still exists ("That file is no longer on this request."), and that `appliedAt` is null ("This read was already filled. Read again to fill once more.").
3. Build the context from the database:
   - `techPack` is the existing draft's content;
   - with no draft, it is `techPackStart`, which is then required;
   - `frozen` uses the same handover, cancelled and binned wording as `UPDATE_REQUEST` and `saveTechPackDraft`.
4. Call `applyFill`.
5. If `result.request` is set: call `actOnSample(…, 'UPDATE_REQUEST')`.
   - The data is the current request's full update fields (title, customerId, brandId, buyerRef, owner, brief, requiredAt, buyerStyleRef, season, garmentCategory), with the result applied.
   - The reason is `Filled from the buyer’s tech pack <fileName>`.
   - The version is `d.version`.
6. If `result.spec` is set: call `actOnSample(…, 'SAVE_DRAFT', roundId: latest)` with data `{ constructionRows, construction }`. The version is the one the previous call returned.
7. If `result.techPack` is set: call `saveTechPackDraft(tx, requestId, { roundId: latest, content: result.techPack, base: d.techPackBase }, actor)`.
8. Update the read with `applied = result.applied`, `appliedAt = now`, `appliedByName = actor.name`.

Any refusal throws, and the transaction rolls back everything.

- [ ] **Step 1: Write the failing checks** (Review Focus 3 is here):
  - `fill: writes request, specification and tech pack in one go`. On a fresh sample with a stored read (the Vhagar fixture), Fill with every row the `POST …/plan` answer marks `ticked`, then check:
    - `buyerStyleRef === 'VH-FT26A'`;
    - the brief ends with the description;
    - the round's `constructionRows` has Collar filled in place;
    - the tech pack draft's `cover.description` is set and `artwork.length === 2`;
    - the read has `appliedAt` set and `applied.length` equal to the ticked count;
    - the sample's activity has an `UPDATE_REQUEST` event with the reason naming the file.
  - `fill: all or nothing`:
    - Fill with a stale `techPackBase` gives 409 `STALE_TECH_PACK`.
    - Afterwards, the request's `buyerStyleRef`, the round's rows and the read's `appliedAt` are unchanged, and the request `version` has not moved.
  - `fill: stale sample refused`: an old `version` gives 409 `STALE_SAMPLE`, and nothing is written.
  - `fill: file removed meanwhile`: after DETACH, Fill gives 404 "That file is no longer on this request." (the read rows have gone by cascade).
  - `fill: style-owned fields`: on a sample with a style, ticking `request.season` is refused naming `request.season`, and nothing is written.
  - `fill: released round`: after RELEASE, ticking `spec.row.0` is refused, and nothing is written.
  - `fill: handover, cancelled, binned`: each is refused with its existing wording.
  - `fill: once per read`: a second Fill of the same read gives 409 "This read was already filled. Read again to fill once more."
  - `checklist: ticks kept`: PUT `{ done: ['masters.colours.0'] }`, then `latestRead` gives `checklistDone` equal to `['masters.colours.0']`. An unknown key gives 400.
  - `fill: needs sampling edit`: `sampling:view` gives 403.
- [ ] **Step 2: Run** `node tools/check-tech-pack-reader.cjs`. Expected: the new checks FAIL with 404.
- [ ] **Step 3: Implement** `fill.ts`, the schemas and the routes.
- [ ] **Step 4: Run the checks and the API type-check.**
  - Run `node tools/check-tech-pack-reader.cjs`, `node tools/check-tech-pack.cjs`, `node tools/check-sample-bom.cjs` and `pnpm --filter api type-check`.
  - Expected: all `PASS`. The existing tech pack and BOM checks are unchanged.
- [ ] **Step 5: Commit.** Message: `feat(sampling): fill a sample from a tech pack read (LD-550)`.

---

### Task 8: Read action and review window (web)

**Files:**
- Modify: `apps/web/src/components/purchase/AttachmentsBox.tsx`. Add an optional `actions?: (file: Attachment) => React.ReactNode`, rendered just before the lock or remove button. Other users of the box are unchanged.
- Modify: `apps/web/src/components/sampling/SampleFiles.tsx`. Pass `actions`: a "Read" button (or "Open read", when a read exists) on PDF, JPG and PNG rows, shown when `canEdit` and the reader is on. Open the window.
- Create: `apps/web/src/components/sampling/techpack/TechPackReadWindow.tsx`
- Modify: `apps/web/src/components/sampling/types.ts` (re-export `FillPlan`, `ReadView` types)
- Test: `pnpm --filter web exec tsc --noEmit`, plus the localhost click-through.

**Interfaces:**
- Consumes the routes of Tasks 5 and 7; the rows come from `POST …/plan`, never from computing locally. It also uses `startDraft`, `freshenDraft` and `roundReasonSince` from `apps/web/src/components/sampling/techPackForm.ts`, to build `techPackStart` exactly as `TechPackWindow.tsx` does (lines 165–175) when there is no draft. `GET /sampling/:id/tech-packs` gives the draft, and its `updatedAt` is `techPackBase`.
- Whether the reader is on: add `readerOn: boolean` to the `GET /sampling/lookups` answer (reader enabled and a key present). This is the one API change in this task, and it needs one assertion added to `check-tech-pack-reader.cjs`: `lookups: readerOn true once a key is saved`.

**The window**
- It follows the spec's sketch:
  - on the left, the file in an `<iframe>` from `/sampling/attachments/:id/link`;
  - on the right: the header line ("Read by <model> · <s> s · $<cost>"), the flags, the three sections with ticks, and the checklist with its own ticks (saved on change).
  - Buttons: Close, **Fill N ticked**, **Read again**.
- While reading it shows "Reading… this can take up to 2 minutes", and errors show as the server's sentence.
- After Fill it shows what was filled (from `applied`), read-only, and reloads the sample through the same callback `SampleFiles` uses after ATTACH.
- If the window grows past ~350 lines, split the rows list into `TechPackReadRows.tsx`.

- [ ] **Step 1:** Add the `readerOn` assertion to `tools/check-tech-pack-reader.cjs`. Run it. Expected: FAIL.
- [ ] **Step 2:** Add `readerOn` to the lookups. Run the check again. Expected: `PASS`.
- [ ] **Step 3:** Build the `actions` prop, the Read button and `TechPackReadWindow.tsx`.
- [ ] **Step 4:** Run `pnpm --filter web exec tsc --noEmit` and `pnpm --filter web lint`. Expected: no errors.
- [ ] **Step 5: Localhost click-through.**
  1. Run `tools/sampling-local.ps1 -Action Start` and sign in at http://localhost:3302 as `sampler@example.com`.
  2. In Settings → Assistant, check that the card shows "No key", and that no Read button shows on Files.
  3. Ask the owner to type their OpenRouter key into the local card. Never ask them to paste it into chat.
  4. Check that Auto shows a model and price, and that Test shows the credit.
  5. On a new sample, attach `C:\Users\User\.claude-vscode\uploads\ae3f336c-1d01-4a4a-9f24-c5c8960c61ae\4b85282e-T-SHIRT-TIME WAITS FOR NO ONE.pdf`, then press Read.
  6. Expected results:
     - The flags include the French Terry / plain knit contradiction and the missing measurement sheet.
     - `VH-FT26A` is ticked.
     - Collar and Sleeve fill the empty rows.
     - The colours are on the checklist.
  7. Press Fill, then check that the request, the round's construction table and the tech pack window all show the values. Press Read again and check that the first read is still there in the database.
- [ ] **Step 6: Commit.** Message: `feat(sampling): Read button and tech pack review window (LD-550)`.

---

### Task 9: Whole-branch checks, handover note, and the live migration

**Files:**
- Modify: `docs/sampling-developer-handover-aditya.md`. Add a short "Tech pack reader (LD-550)" section with:
  - where the code is;
  - the settings keys;
  - the env vars `OPENROUTER_API_KEY`, `OPENROUTER_BASE_URL` and `TECH_PACK_READ_TIMEOUT_MS`;
  - that the checks never call the real OpenRouter.

- [ ] **Step 1: Run every sampling check and both type-checks.**
  - Run `node tools/<name>.cjs` for each of:
    - `check-tech-pack-reader-pure`, `check-tech-pack-reader`, `check-tech-pack`, `check-sampling`, `check-sampling-ui`;
    - `check-sample-bin`, `-bom`, `-carry-forward`, `-cost`, `-handover`, `-lists`, `-making`, `-pool`, `-review`, `-sourcing`, `-store-material`;
    - `check-storage-settings`, `check-local-storage`.
  - Then run `pnpm --filter api type-check` and `pnpm --filter web exec tsc --noEmit`.
  - Expected: every `PASS`, and no type errors. Report any failure by name, even if it is not caused by this branch.
- [ ] **Step 2:** Write the handover note. Commit with message `docs(sampling): tech pack reader handover note (LD-550)`.
- [ ] **Step 3: Live migration.** **Stop and ask the owner.** Only on their yes:
  1. take a backup with `tools/backup-db.ts`;
  2. apply `20261222120000_sample_tech_pack_reads` to live with the project's migration-guard route (`tools/check-migration-guard.ts` / `check-migrations-applied.ts`), dry-run first;
  3. confirm it applied.

  It is additive only.
- [ ] **Step 4: PR, only on the owner's say-so.** The PR body:
  - names the shared files touched: `AttachmentsBox.tsx`, `settings.routes.ts`, `aiConfig.ts`, the lookups;
  - includes a `git merge-tree` overlap check against `origin/main`;
  - ends with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.
- [ ] **Step 5: Render env.** Tell the owner the optional `OPENROUTER_API_KEY` on Render (`ld-erp-api`) is not needed if the key is saved in Settings. Nothing else changes on Render or Vercel.
