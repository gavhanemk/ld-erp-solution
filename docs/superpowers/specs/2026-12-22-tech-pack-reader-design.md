# Read a buyer's tech pack PDF into the sample (LD-550)

Date: 22 Dec 2026. Card: LD-550. Approach picked by the owner: **A, fill the typed fields and list the Masters ones**.

## Why

Buyers send their tech pack as a PDF. Today the merchandiser, who answers for the sample, reads it and types it into the ERP by hand:

- **The sample request:** buyer style ref, season and garment category (the "From the tech pack" section), plus the brief.
- **The round's specification:** the construction table, colours by size, measurements, and materials from a Masters BOM.
- **The ERP's own tech pack form:** cover description, artwork, labels and packing, quality.

Many of these PDFs have no text in them; they are pictures of pages. The sample PDF (Vhagar VH-FT26A, 5 pages) gives 5 characters to a text reader. So reading one needs an AI model that can see.

The feature saves that typing. It also catches what the buyer left out or contradicted before the sample is cut. The sample PDF calls itself "French Terry" but lists the fabric as plain knit, and it has no measurement sheet.

**Success:** the merchandiser opens the buyer's PDF in the ERP and presses **Read**. They check one list, and the fields fill in.

## Goals

1. Read a buyer's tech pack file filed on a sample request (PDF, JPG or PNG) with an AI model reached through OpenRouter.
2. Show what was read on one review screen next to the file, each value with the page it came from.
3. On **Fill**, write the ticked values into:
   - the request,
   - the latest round's specification draft,
   - the tech pack form's draft.

   This uses the same rules those screens already have.
4. List what needs a Masters record (colours, sizes, measurements, materials, buyer and brand) as a checklist for the merchandiser to do by hand.
5. Show the buyer's gaps and contradictions as warnings at the top.
6. An admin adds an OpenRouter key in Settings → Assistant. The ERP picks the best model for reading on its own and shows which one it picked. The admin can pin another.

## Non-goals (first version)

- Cutting sketches or print pictures out of the PDF. A sketch in the tech pack needs a picture file, and the ERP has no tool to turn PDF pages into pictures. Sketch notes are still read (see Mapping).
- Reading Excel or Word tech packs, or measurement sheets in Excel.
- Reading while making a new request. The file is filed on a request, so the request (title, buyer, brand) exists first.
- Moving the Assistant chat to OpenRouter. The chat keeps its own provider and key.
- Reading several files at once.

## Anti-goals (a failure even if it works)

- **AI saves nothing by itself.** Nothing changes until the merchandiser presses Fill.
- **AI never picks a Masters record.** It does not pick colours, sizes, items, buyers or brands. Those stay on the checklist.
- **No value the PDF does not give.** Every value carries its page. A value with no page, or one outside the allowed choices, is dropped, never guessed.
- **Nothing typed is overwritten without a tick.** A field that already holds a different value is shown side by side and starts unticked.
- **The buyer's file is never changed or removed.** Made tech pack versions are never changed. Only the draft (version 0) is filled.
- **The buyer's design does not go to a provider that keeps or trains on it.** See Privacy.
- **The model never quietly moves to a costlier one.** Auto-pick has a price ceiling, and the picked model and its price are always shown.

## Approaches considered

| | What it does | Trade-off |
|---|---|---|
| **A. Fill typed fields, list Masters ones (picked)** | Fills the request fields, construction rows and notes, and the tech pack form. Colours, sizes, measurements and materials go on a checklist. | Most of the typing saved, and no wrong Masters record can get in. The merchandiser still picks colours and items. |
| B. Fill everything, matching Masters by name | Also matches "Blue 072C" to a Masters colour and "plain knit" to a fabric item. | Saves more when names match. A wrong match is easy to miss and flows into the BOM and the cost. |
| C. Read-out only | A panel shows what was read; the merchandiser copies it by hand. | Quickest to build, but saves the least. |

The owner picked A on 22 Dec 2026.

## How it works

### 1. Settings → Assistant: a "Tech pack reader" card

This is a new card under the existing Connection card. It is separate from the chat assistant's provider, key and model.

```
┌ Tech pack reader (OpenRouter) ───────────────────────────────┐
│ API key     sk-or-…a91f  [Replace the key]                   │
│ Model       (•) Auto: Gemini 3 Pro · about $0.04 a tech pack │
│                 checked 22 Dec 09:10 [Check again]           │
│             ( ) Pin:  [ pick from the reading models ▾ ]     │
│ Credit      $8.12 left on this key          [Test]           │
│ [x] Reader switched on                                       │
└──────────────────────────────────────────────────────────────┘
```

**Key**

- Stored in `appSetting` as `ai.openrouterApiKey`. It can also come from env `OPENROUTER_API_KEY`.
- It is never sent back to the screen; only `maskKey` is shown, the same as the other keys.
- The audit log records only "key changed".

**Credit and Test**

- Credit comes from `GET https://openrouter.ai/api/v1/key` (`limit_remaining`, `usage`).
- Test makes the same call: a good answer proves the key works.

**Auto-pick: "best model for reading"**

OpenRouter has no OCR ranking. "Best" here means the following.

1. `GET https://openrouter.ai/api/v1/models`, which needs no key.
2. Keep models whose `architecture.input_modalities` include `file` and `image`, and whose `supported_parameters` include `structured_outputs` (or `response_format`).
3. Drop these:
   - routers (price "-1"),
   - `:free` variants,
   - models with an `expiration_date`,
   - models whose prompt price is over the ceiling (my call: **$5 per million input tokens**, kept in code as a named constant).
4. Order by OpenRouter's intelligence ranking: `sort=intelligence-high-to-low`, or the `benchmarks.artificial_analysis` intelligence score if the list carries it. Take the first one.
5. Keep the answer in `appSetting` as `ai.techPackAutoModel` `{id, name, promptPrice, completionPrice, checkedAt}`. Check again once a day, on the first read after 24 hours, and when Check again is pressed.
6. If the model list cannot be reached, use the last kept answer. With none kept, the reader says "Could not reach OpenRouter to choose a model" and does not read.

**Pin:** `ai.techPackModel` = a model id from the same filtered list, or `auto` (the default). A pinned model that leaves OpenRouter's list falls back to Auto. The card says so.

**Switch:** `ai.techPackEnabled`. It is separate from the chat's `ai.enabled`.

Saving the card is under Settings edit, the same as the chat assistant's card.

### 2. On the sample: Read

Where it appears:

- Each PDF, JPG or PNG under the request's Files gets a **Read** action.
- It shows only when the reader is switched on and has a key, and only to people with `sampling:edit`.
- Most will be files of kind Tech pack, but any of those file types may be read.

What happens on Read:

1. The server takes the file from storage, the same storage the download link uses, and refuses a file over **20 MB** (my call).
2. It sends one chat request to OpenRouter through the existing `openai` npm package. No new package is needed:
   - `new OpenAI({ baseURL: 'https://openrouter.ai/api/v1', apiKey, defaultHeaders: { 'HTTP-Referer': <web URL>, 'X-OpenRouter-Title': 'LD ERP' } })`
   - A PDF goes as a `file` part (`data:application/pdf;base64,…`) with plugin `file-parser`, engine `native`, so the model sees the pages as pictures. A JPG or PNG goes as an `image_url` part.
   - `response_format: { type: 'json_schema', json_schema: { name: 'tech_pack', strict: true, schema } }`
   - `provider: { require_parameters: true, data_collection: 'deny' }`
   - `max_tokens` is set (my call: 8,000), and usage is asked for so the cost comes back.
   - Time limit: 150 seconds. While it runs, the screen shows "Reading… this can take up to 2 minutes".
3. The server checks the answer against the same schema with zod:
   - It drops any value without a page, and any choice outside the lists (for example a construction area not in `CONSTRUCTION_AREAS`).
   - It cuts text to the lengths the target fields allow.
4. The read is kept (see Data). If one was already kept for this file, the screen opens it instead of paying again. **Read again** is a button.

**Errors** are shown as sentences:

- 402: "The OpenRouter key is out of credit."
- 403 or 429: "Rate limit; try in a minute."
- Timeout.
- An answer that does not fit the schema: "The model's answer could not be used. Try Read again, or pin another model."

Each error names the model that was used.

### 3. The review screen

It opens in a window over the sample. The file is on the left, using the existing signed download link in the browser's own PDF viewer, and the list is on the right.

```
┌ VH-FT26A tech pack.pdf ─────────┬ Read by Gemini 3 Pro · 41 s · $0.04 ──────┐
│                                 │ ⚠ Name says French Terry; fabric says     │
│   (the buyer's PDF, page 1)     │   plain knit (p.1, p.5)                   │
│                                 │ ⚠ No measurement sheet                    │
│                                 │ ⚠ Designer and technician left blank (p.1)│
│                                 │                                           │
│                                 │ REQUEST                                   │
│                                 │ [x] Buyer style ref   VH-FT26A        p.1 │
│                                 │  –  Season  not in the PDF                │
│                                 │ [x] Brief + "Oversized drop-shoulder…" p.1│
│                                 │                                           │
│                                 │ SPECIFICATION (round R1, draft)           │
│                                 │ [x] Collar · 1x1 rib, round neck      p.2 │
│                                 │ [x] Sleeve · flat-lock end finish     p.2 │
│                                 │ [x] Hem · flat-lock, straight         p.2 │
│                                 │ [x] Other · drop shoulder, oversized  p.2 │
│                                 │ [x] Notes · wash: silicon/softener    p.5 │
│                                 │                                           │
│                                 │ TECH PACK FORM (draft)                    │
│                                 │ [x] Cover description  "Oversized…"   p.1 │
│                                 │ [x] Artwork · front slogan · Print    p.3 │
│                                 │ [x] Artwork · back clock graphic      p.3 │
│                                 │ [x] Quality notes · paper print approval  │
│                                 │                                           │
│                                 │ FOR YOU TO DO IN MASTERS                  │
│                                 │ ☐ Garment type: PDF says "Oversized       │
│                                 │   T-shirt" (p.1); not in Dropdown Lists   │
│                                 │ ☐ Colours: Black 4C, Blue 072C (p.1, p.3) │
│                                 │   Two colourways, or black body + blue    │
│                                 │   print? The PDF does not say.            │
│                                 │ ☐ Fabric: plain knit (p.5) → pick item    │
│                                 │ ☐ Thread: DTM black & blue (p.5)          │
│                                 │ ☐ Sizes / measurements: not in the PDF    │
│                                 │ ☐ Brand on PDF: Vhagar; request: Vhagar ✓ │
│                                 │                                           │
│                                 │              [Close]  [Fill 11 ticked]    │
└─────────────────────────────────┴───────────────────────────────────────────┘
```

**Ticks**

- A field that is empty in the ERP starts ticked.
- A field that holds the same value is shown greyed out as "already there" and has no tick.
- A field that holds a different value shows both values and starts unticked.
- The brief is the one exception: the reader adds to the end of it, never replaces it.

**Fields that cannot be filled** show the reason in place of a tick:

- Season and garment category when the request has a style: "From style ST-0042. Change them with Edit style." This is the existing `FROM_STYLE` rule.
- Specification rows when the latest round is released: "Round R2 is released. Make a new round to change it."
- Anything when the request has a production handover, or is cancelled or in the recycle bin. In that case the whole Fill is off.

**The checklist** is for reading and ticking only. Ticking a line means "done". The ticks are kept on the read so the next person sees them. It does not create tasks.

### 4. Fill

One press writes every ticked value, all or nothing, in one transaction under the request's lock. It uses the rules that already exist:

- **Request:** goes through `UPDATE_REQUEST`. The full request is sent with the filled fields changed, plus reason "Filled from the buyer's tech pack <file name>". This records the change in the sample's activity like any edit.
- **Specification:** goes through `SAVE_DRAFT` with only `constructionRows` and `construction` (notes) in the patch. Construction rows are merged by area:
  - An **empty row** for the same area (only its area, as `startingConstruction()` makes on a new request) is filled in place. It starts ticked.
  - A **filled row** for the same area (the merchandiser's own, or carried from the last round) is shown side by side ("Now: … · PDF: …") and starts unticked. Ticking it replaces that row's seam, finish and notes.
  - An area with no row gets a new row added at the end.
  - Rows the PDF does not mention stay as they are. No row is ever removed.
  - If the PDF gives two details for one area, the first goes to that area's row and the rest go to new rows for the same area.
- **Tech pack form:** goes through `saveTechPackDraft` on the latest round, with its `base` time.
  - If no draft exists, one is started the way the tech pack window starts one (from the last made version, or empty).
  - The filled sections are merged in:
    - Artwork rows are added after the existing ones, up to `TECH_PACK_MAX_ARTWORK`.
    - Cover description and quality notes follow the tick rule above.
  - Another window's save since then is refused with the existing `STALE_TECH_PACK` message.

The builder may run these as three calls from one new server action, or as one new sample action (for example `APPLY_TECH_PACK_READ`) that calls the same functions. Either way the result must be all or nothing, and each part's existing checks must run.

## Mapping: what the model is asked for

The JSON schema the model must fill (simplified). Every leaf is `{ value, page }`; `page` is the 1-based page number.

| Read as | Goes to | Notes |
|---|---|---|
| `styleRef` | request `buyerStyleRef` | "Design" or "Style no." on the cover |
| `season` | request `season` | Only if printed. Written as read, except that when a season already used in Styles matches it ignoring case, spaces and hyphens ("SS27" and "SS-27"), the existing spelling is used. |
| `garmentCategory` | request `garmentCategory` **only on an exact match**, otherwise checklist | The field is picked from Masters → Dropdown Lists `GARMENT_TYPE`, and it feeds the first letters of a style code, which never changes. So it is filled only when it equals an active Garment Type ignoring case and spaces. Anything else goes on the checklist with the buyer's words. No near-match guessing, per approach A. |
| `description` | request `brief` (added) and tech pack `cover.description` | |
| `construction[] {area, detail}` | spec `constructionRows` (`area` from `CONSTRUCTION_AREAS`, detail split into `seam`/`finish`/`notes` as the model labels them; `spi` only if printed) | flat-sketch callouts land here |
| `washAndFinish` | spec `construction` notes | e.g. silicon/softener wash |
| `artwork[] {placement, technique, colours, widthCm, heightCm, notes}` | tech pack `artwork` (`technique` from `ARTWORK_TECHNIQUES`; sizes only if printed) | "Digital print + glow" → PRINT, notes keep "glow effect" |
| `labelsAndPacking {mainLabel, sizeLabel, hangtag, polybag, carton…}` | tech pack `labels` notes | rows that only say "-" are skipped |
| `qualityNotes`, `specialInstructions` | tech pack `quality.notes` | "Take paper print approval. Refer to the PSD file." |
| `colours[]`, `sizes[]`, `measurements[]`, `materials[]`, `buyerName`, `brandName` | checklist only | never written |
| `flags[] {text, pages}` | warnings at the top | contradictions, missing sheets, blank fields, template rows |

The prompt tells the model:

- leave a field out rather than guess;
- quote the buyer's own words;
- report a contradiction as a flag instead of choosing a side.

## Data

There is one new table, `sample_tech_pack_reads`, created by a hand-written migration. Its columns:

- `id`
- `requestId`
- `attachmentId` (indexed, **not** unique)
- `model`
- `result` (Json, the checked answer)
- `checklistDone` (Json, ticks)
- `applied` (Json, nullable: the values Fill actually wrote, each with its target and the value it replaced)
- `costUsd` (decimal, nullable)
- `seconds`
- `readById`, `readByName`
- `createdAt`
- `appliedAt`, `appliedByName` (nullable)

**Every read is kept.** Read again adds a new row, and the screen opens the newest one. A read can be filled once. After Fill it opens showing what was filled, and Read again starts a new read.

When its file is detached, its rows go too.

Why keep it:

- Opening the read again costs nothing.
- `result` next to `applied` shows what the AI said and what the person accepted. This holds for the tech pack form too, whose draft save records nothing in the sample's activity.

The migration is applied to live before merge, with a backup, as the handover rules say.

## Privacy and cost

- The buyer's PDF goes to OpenRouter and from there to the model's provider. `data_collection: 'deny'` limits it to providers that do not keep or train on it. If no allowed provider serves the picked model, the read fails with that reason; it does not fall back to one that keeps data.
- The key is only on the server, the same as the chat's keys.
- Each read shows its model, time and cost. The settings card shows the credit left. With the sample PDF, one read is expected to cost a few US cents.

## Permissions

- **Read, Fill, checklist ticks:** `sampling:edit`.
- **Tech pack reader card:** Settings view to see it, Settings edit to change it.

## Checks (tests)

These are node check scripts in `tools/` against the local sampling database, as the other sampling checks are. OpenRouter is replaced by a small local HTTP server that the check starts, so no check calls the real service or spends credit.

The checks cover:

- **Model choice:** the filters, the price ceiling, a pin falling back to Auto, and the kept answer used when the list is down.
- **The answer check:** values with no page are dropped, areas and techniques outside the lists are dropped, and text is cut to length.
- **The fill rules:**
  - empty fields fill, and different values stay unticked;
  - the brief is added to;
  - empty construction rows fill in place, filled rows show side by side, new areas are added, and no row is removed;
  - garment category fills only on an exact Garment Type match;
  - season takes an existing spelling;
  - `applied` holds exactly what was written.
- **Refusals:**
  - `FROM_STYLE`;
  - a released round;
  - a handover, cancelled or binned request;
  - `STALE_TECH_PACK`;
  - all-or-nothing when one part fails.
- **The read rows:** Read again keeps the earlier read, and all of a file's reads go when the file is detached.
- **The key:** it never appears in any answer or audit line.

One real read of the Vhagar PDF on the local pilot, with a real key the owner enters in local Settings, before the PR.

## Left to the builder

- The exact prompt wording and the JSON schema field names, within the mapping above.
- Whether Fill is one new sample action or a server action that calls the three existing paths. It must be all or nothing either way.
- Where the Read action sits in the Files list and how the review window is laid out, within the sketch above.
- The ordering: OpenRouter's `/models` offers both `sort=intelligence-high-to-low` and `benchmarks.artificial_analysis.intelligence_index` (checked 22 Dec 2026). Use the sort, and the score as a tie-break or fallback.
- The exact OpenRouter request fields marked above (`data_collection`, `require_parameters`, plugin shape). Check them against OpenRouter's docs at build time, and note in the PR any that differ.

## Calls I made (for the owner to check)

1. The reader has its own OpenRouter key, model and switch. The chat assistant is not changed.
2. Price ceiling for Auto: $5 per million input tokens.
3. File limit: 20 MB. Answer limit: 8,000 tokens. Time limit: 150 s.
4. PDF, JPG and PNG can be read; Excel and Word cannot.
5. Each read is kept in a new table, so opening it again is free and the AI's answer is on record. This needs one migration on live.
6. Sketch pictures are not cut out of the PDF in this version; sketch notes go to construction rows.
7. Only providers that do not keep data are used, even if that means a read fails.
8. Garment category is filled only when it exactly matches a Garment Type in Dropdown Lists. Otherwise it goes on the checklist, because it ends up in the style code for good. Season uses an existing spelling when one matches.
9. Construction rows: an empty row for the same area is filled in place, a row the merchandiser already filled is shown side by side and only replaced when ticked, and new areas are added.
10. Every read is kept, not just the latest, with an `applied` column showing exactly what Fill wrote.
