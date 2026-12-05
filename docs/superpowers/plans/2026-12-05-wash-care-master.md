# Wash Care Master Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Wash Care options kept in Masters → Dropdown Lists (name + a symbol from a built-in set, or no symbol), picked on the style form with "+ New wash care", printed on the garment tags.

**Architecture:** Options are `dropdown_values` rows (`list = 'WASH_CARE'`, symbol key in `behavesAs`). The symbol set and the pure name/symbol logic live in `@ld-erp/shared`, used by API (validate, resolve print data) and web (draw, order). Styles keep option names in `styles.washCare` (text[]); a rows-only migration seeds today's 14 and converts the styles' old codes to names. Old codes are still read everywhere, so deploy and migration can run in either order.

**Tech Stack:** Express + Zod + Prisma/Postgres (apps/api), Next.js + React (apps/web), `packages/shared` (TS source, no build).

**Spec:** `docs/superpowers/specs/2026-12-05-wash-care-master-design.md` — read it first.

## Global Constraints

- Work in a separate worktree, branch `feat/wash-care-master` from `main`: `git worktree add "../ld-erp-wash-care" -b feat/wash-care-master main`. The main folder has another session's uncommitted work; never switch its branch.
- Commit as Harshali, never changing git config: `git -c user.name="Harshali" -c user.email="harshali.linkd@gmail.com" commit ...`, message ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Stage only the files a task names.
- The owner reviews after each task: stop at each task's end and report.
- Never touch the shared database. Migrations run only on the local test database (`lderp_demo`) here.
- API checks (`tools/check-wash-care.ts`) run against the demo API, as `tools/check-style-dropdowns.ts` does: from `apps/api`, `DATABASE_URL=<demo> E2E_API=<demo api>/api E2E_EMAIL=… E2E_PASSWORD=… npx tsx ../../tools/check-wash-care.ts`. The script refuses any database but `lderp_demo`, uses ZZTEST names, and removes what it made (and restores any style it changed) in `finally`.
- Copy and comments follow the house style: plain words, no jargon ("switched off", "Masters → Dropdown Lists → Wash care").
- The 14 built-in names, exactly (today's `WASH_CARE` labels): WASH_30 "Machine wash 30°", WASH_40 "Machine wash 40°", HAND_WASH "Hand wash", NO_WASH "Do not wash", NO_BLEACH "Do not bleach", TUMBLE_LOW "Tumble dry low", NO_TUMBLE "Do not tumble dry", LINE_DRY "Line dry", DRY_SHADE "Dry in shade", IRON_LOW "Iron low", IRON_MED "Iron medium", NO_IRON "Do not iron", DRY_CLEAN "Dry clean", NO_DRY_CLEAN "Do not dry clean".

## Review Focus

1. A style still holding old codes (`WASH_30`) after the deploy but before the migration: it prints its symbols and saves as names — Task 3 and Task 1 tests.
2. Two ticked options that share one symbol: the symbol prints once — Task 1 test (`printSymbols`).
3. A name typed in other capitals/extra spaces ("  do NOT wring ") on the style or in "+ New wash care": saved in the list's spelling, or refused as a duplicate (409) — Task 2 and Task 3 tests.
4. Renaming an option to a name another option has (any capitals): refused 409, no style touched — Task 4 test.
5. A style that has a switched-off option, re-saved unchanged: kept; another style adding it: refused — Task 3 test.

---

### Task 1: The symbol set and name logic (shared)

**Files:**
- Create: `packages/shared/src/washCare.ts`
- Modify: `packages/shared/src/index.ts` (add `export * from './washCare'`)
- Test: `tools/check-wash-care-symbols.ts` (no database; `npx tsx tools/check-wash-care-symbols.ts` from the repo root)

**Interfaces:**
- Produces:
  - `type WashSymbolGroup = 'Washing' | 'Bleaching' | 'Tumble drying' | 'Natural drying' | 'Ironing' | 'Dry cleaning'`
  - `const WASH_SYMBOLS: ReadonlyArray<{ key: string; label: string; group: WashSymbolGroup }>` — the 32 keys of the spec's table, in that order (that order is print order).
  - `isWashSymbol(key: unknown): key is string`
  - `const OLD_WASH_CARE: Readonly<Record<string, string>>` — the 14 old codes → their built-in names (Global Constraints).
  - `washCareName(entry: string): string` — an old code → its name; anything else trimmed, as is.
  - `washKey(s: unknown): string` — trimmed, runs of spaces one, lower case (same rule as the API's `labelKey`).
  - `type WashLine = { label: string; symbol: string | null }`
  - `washCareLines(entries: string[], options: Array<{ label: string; behavesAs: string | null }>): WashLine[]` — each entry → `washCareName`; matched to an option by `washKey` → `{ label: option.label, symbol: isWashSymbol(option.behavesAs) ? option.behavesAs : null }`; not matched and the entry was an old code → `{ label: name, symbol: <the old code> }`; else `{ label: name, symbol: null }`. Same name twice → once.
  - `printSymbols(lines: WashLine[]): string[]` — distinct symbols in `WASH_SYMBOLS` order.
  - `printWords(lines: WashLine[]): string[]` — labels of lines without a symbol, in the order given.

- [ ] **Step 1: Write the failing check** — `tools/check-wash-care-symbols.ts`, PASS/FAIL lines and exit code as in `tools/check-style-dropdowns.ts`, importing from `../packages/shared/src/washCare`:
  - `WASH_SYMBOLS.length === 32`, keys unique, `label` non-empty;
  - the 14 `OLD_WASH_CARE` keys are all in `WASH_SYMBOLS`, in the same relative order as they are listed in Global Constraints;
  - `washCareName('WASH_30') === 'Machine wash 30°'`; `washCareName('  Do not wring ') === 'Do not wring'`;
  - `isWashSymbol('NO_WRING') && !isWashSymbol('nope') && !isWashSymbol(null)`;
  - `washCareLines(['WASH_30'], [])` → `[{ label: 'Machine wash 30°', symbol: 'WASH_30' }]` (old code, empty list);
  - `washCareLines(['machine WASH 30°'], [{ label: 'Machine wash 30°', behavesAs: 'WASH_30' }])` → label in the list's spelling, symbol `WASH_30`;
  - `washCareLines(['Wash inside out'], [{ label: 'Wash inside out', behavesAs: null }])[0].symbol === null`;
  - `washCareLines(['Unknown thing'], [])` → `[{ label: 'Unknown thing', symbol: null }]`;
  - `washCareLines(['WASH_30', 'Machine wash 30°'], [{ label: 'Machine wash 30°', behavesAs: 'WASH_30' }]).length === 1`;
  - `printSymbols` of lines with symbols `NO_IRON, WASH_30, WASH_30` → `['WASH_30', 'NO_IRON']`;
  - `printWords` of `[{label:'A',symbol:null},{label:'B',symbol:'WASH_30'},{label:'C',symbol:null}]` → `['A','C']`.
- [ ] **Step 2: Run it, expect failure** (module not found).
- [ ] **Step 3: Write `washCare.ts`** with the Interfaces above. Symbol labels are plain descriptions ("Gentle wash 30°", "Non-chlorine bleach only", "Do not wring", "Dry flat", "Drip dry", "Iron high", "No steam", "Dry clean (F)", "Gentle dry clean", "Wet clean", "Do not wet clean", …); for the 14 old keys use their built-in names.
- [ ] **Step 4: Run it, expect all PASS.** Also `pnpm --filter @ld-erp/shared type-check` passes.
- [ ] **Step 5: Commit** — `packages/shared/src/washCare.ts`, `packages/shared/src/index.ts`, `tools/check-wash-care-symbols.ts`: "Wash care: the symbol set and name logic, shared".

---

### Task 2: The Wash care list in Dropdown Lists (API)

**Files:**
- Modify: `apps/api/src/schemas/master.schemas.ts:768` (`DROPDOWN_LISTS` gains `'WASH_CARE'`), `:787-…` (`worksLikeBuiltIn`: for `WASH_CARE`, a non-empty `behavesAs` must be `isWashSymbol`, else issue on `behavesAs`: "Pick one of the symbols, or No symbol.")
- Modify: `apps/api/src/lib/styleLists.ts` (`dropdownValueOnSave`: for `list === 'WASH_CARE'`, empty/blank `behavesAs` → `null`)
- Test: `tools/check-wash-care.ts` (new, section "The list")

**Interfaces:**
- Consumes: `isWashSymbol` (Task 1).
- Produces: `POST/PATCH /masters/dropdown-values` accept `{ list: 'WASH_CARE', label, behavesAs: <symbol key> | null }`.

- [ ] **Step 1: Write the failing check** — create `tools/check-wash-care.ts` with the login/`call`/`check`/demo-guard/cleanup scaffolding of `check-style-dropdowns.ts` (cleanup deletes the ZZTEST dropdown values it made, permanently, and restores styles it changed). Section "The list":
  - POST `{ list: 'WASH_CARE', label: 'ZZTEST Do not wring <run>', behavesAs: 'NO_WRING' }` → 2xx, `data.behavesAs === 'NO_WRING'`;
  - POST label `'ZZTEST Inside out <run>'`, `behavesAs: ''` → 2xx, `data.behavesAs === null`;
  - POST `behavesAs: 'NOT_A_SYMBOL'` → 400;
  - POST `'  zztest   DO NOT wring <run lower> '` → 409, `code === 'DUPLICATE'`;
  - POST `{ list: 'FIT', label: 'ZZTEST Do not wring <run>' }` → 2xx (same word, other list).
- [ ] **Step 2: Run it, expect FAIL** (`WASH_CARE` refused by the list enum).
- [ ] **Step 3: Make the schema and `dropdownValueOnSave` changes above.**
- [ ] **Step 4: Run it, expect all PASS.** `pnpm --filter api exec tsc --noEmit` clean.
- [ ] **Step 5: Commit** — the two API files and the check: "Wash care: a list in Dropdown Lists, each with a symbol or none".

---

### Task 3: Saving a style's wash care as names (API)

**Files:**
- Create: `apps/api/src/lib/washCare.ts`
- Modify: `apps/api/src/schemas/master.schemas.ts:391-407,450` — delete the `WASH_CARE` const; `washCare: z.array(z.string().trim().min(1).max(60)).max(20, 'Twenty wash care at most').default([])`
- Modify: `apps/api/src/routes/master.routes.ts:1500` — `resolveWashCare` runs first: `resolveStyleFabric(await resolveStyleLists(await resolveWashCare(coloured, before), before), before)`
- Test: `tools/check-wash-care.ts` (section "On a style")

**Interfaces:**
- Consumes: `washCareName`, `washKey` (Task 1); `listValues` (`lib/styleLists.ts`).
- Produces:
  - `washCareOptions(db?: Db): Promise<Array<{ id: string; label: string; behavesAs: string | null; isActive: boolean }>>` — `listValues('WASH_CARE', db)`.
  - `resolveWashCare(data: Record<string, unknown>, before?: Record<string, unknown>, db?: Db): Promise<Record<string, unknown>>` — untouched when `washCare` not in `data`. Each entry → `washCareName`; same `washKey` twice → once; a switched-on option → its label; else one the style had (`before.washCare`, compared after `washCareName`) → that name; else collected. Any collected → `AppError(…, 400, 'NOT_IN_WASH_CARE')`, message per name: `Wash care "X" is not in Masters → Dropdown Lists → Wash care. Add it there, or with "+ New wash care" on the style form.` (switched-off: `Wash care "X" is switched off in Masters → Dropdown Lists → Wash care. Switch it on there, or untick it.`)

- [ ] **Step 1: Write the failing check** — section "On a style" (brand as in `check-style-dropdowns.ts`; option A = `ZZTEST Do not wring <run>` from Task 2's section):
  - create a style with `washCare: ['zztest DO NOT wring <run lower>']` → 2xx, saved `washCare` equals `[A's label]`;
  - create with `washCare: ['ZZTEST Never heard of <run>']` → 400, `code === 'NOT_IN_WASH_CARE'`, message contains the name;
  - create with `[A, A in capitals]` → saved once;
  - switch A off (`PATCH isActive:false`); PATCH the first style with its own `washCare` unchanged → 2xx, still `[A]`; create a second style with `[A]` → 400; switch A back on;
  - old code: set the first style's `washCare` to `['WASH_30']` with `prisma.style.update` (demo only), then PATCH it with `washCare: ['WASH_30']` → 2xx and saved `['Machine wash 30°']` (kept as the name even if the demo list has no such option yet).
- [ ] **Step 2: Run it, expect FAIL** (the old enum refuses names).
- [ ] **Step 3: Write `lib/washCare.ts` and the schema and route changes.**
- [ ] **Step 4: Run it, expect all PASS** (Task 2's section too). API type-check clean.
- [ ] **Step 5: Commit** — `lib/washCare.ts`, the schema, the route, the check: "Wash care: a style keeps the names, checked against the list; old codes still read".

---

### Task 4: Rename, symbol change and delete on an option in use (API)

**Files:**
- Modify: `apps/api/src/lib/washCare.ts`
- Modify: `apps/api/src/routes/master.routes.ts:2164` and just above the dropdown-values `crudRouter` (`:2193`)
- Test: `tools/check-wash-care.ts` (section "Changing an option")

**Interfaces:**
- Consumes: `washKey` (Task 1), `dropdownValueOnSave`, `updateDropdownValueSchema`, `writeAuditLog`.
- Produces:
  - `stylesWithWashCare(label: string, db?: Db): Promise<Array<{ id: string; code: string; washCare: string[] }>>` — styles with an entry whose `washKey(washCareName(entry))` equals the label's.
  - `saveWashCareOption(id: string, data: Record<string, unknown>, before: { label: string; behavesAs: string | null }): Promise<{ updated: DropdownValue; renamedOn: string[]; symbolOn: string[] }>` — one transaction: update the value; if the label changed, replace the matching entry in each such style's `washCare` (order kept); `symbolOn` = those styles' codes when `behavesAs` changed.
  - Routes: in `PATCH /dropdown-values/:id`, `before.list === 'WASH_CARE'` → parse as the style-list branch does, `saveWashCareOption`, audit rows as that branch writes (Style rows under `entityId: DROPDOWN-<id>`), message: rename → `Wash care "Old" is now "New", on N styles too: codes.`; symbol change → `Symbol changed. N styles print the new one: codes.`; both → both sentences; neither → `Wash care saved.`
  - `GET /dropdown-values/:id/delete-check` and `DELETE /dropdown-values/:id`, both `requirePermission(MODULE, 'delete')`, registered before the CRUD: a `WASH_CARE` value some style has → delete-check answers `{ move: [], blank: [], refuse: ['N styles (codes)'] }`; DELETE with `permanent=true` → 409 `IN_USE`: `<Label> is on N styles (codes). Take it off them first, or switch it off instead.` Anything else → `next()` (the CRUD's own checks, Admin rule included, still apply). List at most 10 codes, then "and N more".

- [ ] **Step 1: Write the failing check** — section "Changing an option" (a style S with `[A]` from Task 3's section):
  - PATCH A `label: 'ZZTEST Never wring <run>'` → 2xx, message names S's code; S's `washCare` now `['ZZTEST Never wring <run>']`;
  - PATCH A `behavesAs: 'NO_WASH'` → message starts `Symbol changed.` and names S;
  - add option B `ZZTEST Other <run>`; PATCH A `label: 'zztest other <run lower>'` → 409, S unchanged;
  - `GET …/A/delete-check` → `refuse` has one entry naming S; `DELETE …/A?permanent=true` → 409 `IN_USE`; DELETE B `?permanent=true` (no style has it) → 2xx and gone.
- [ ] **Step 2: Run it, expect FAIL** (rename leaves S's old name; delete succeeds).
- [ ] **Step 3: Implement the lib functions and routes.**
- [ ] **Step 4: Run it, expect all PASS.** API type-check clean.
- [ ] **Step 5: Commit**: "Wash care: rename and symbol change follow onto styles; one in use cannot be deleted".

---

### Task 5: Print data sends name and symbol (API)

**Files:**
- Modify: `apps/api/src/routes/garments.routes.ts` (`GET /labels`, `:491`; `washCare` at `:595` and `:630`)
- Test: `tools/check-wash-care.ts` (section "Print data")

**Interfaces:**
- Consumes: `washCareLines` (Task 1), `washCareOptions` (Task 3).
- Produces: `GET /garments/labels?retail=1|detail=1` → `retail.washCare` and `detail.washCare` are `WashLine[]`. Options read once per request, only when `retail || detail`.

- [ ] **Step 1: Write the failing check** — section "Print data": take one garment on the demo (`prisma.garment.findFirst({ where: { item: { styleId: { not: null } } } })`, skip the section with a note if none); remember its style's `washCare`; set it with prisma to `['WASH_30', A's label, 'ZZTEST Words only <run>']` where option W `ZZTEST Words only <run>` has no symbol; GET `/garments/labels?ids=<garment id>&retail=1&detail=1` (use the query the print page sends — read it from `apps/web/src/app/(print)/print/garments/page.tsx`); expect `retail.washCare` deep-equals `[{label:'Machine wash 30°',symbol:'WASH_30'},{label:A,symbol:A's symbol},{label:W,symbol:null}]` and `detail.washCare` the same; restore the style's `washCare` in `finally`.
- [ ] **Step 2: Run it, expect FAIL** (strings, not lines).
- [ ] **Step 3: Change the route.**
- [ ] **Step 4: Run it, expect all PASS.**
- [ ] **Step 5: Commit**: "Wash care: the tag print data carries each name with its symbol".

---

### Task 6: Migration — the 14 into the list, styles' codes to names

**Files:**
- Create: `packages/database/prisma/migrations/20261205140000_wash_care_master/migration.sql`
- Modify: `MIGRATION-NOTES.md` (new entry at the top, in the format of the others)

**Interfaces:**
- Produces: on a migrated database, 14 `WASH_CARE` rows (names from Global Constraints, `behavesAs` = the old code, `sortOrder` 1–14) and no style holding an old code.

- [ ] **Step 1: Write the SQL**, rows only, safe to run twice:
  1. `INSERT INTO "dropdown_values" ("id","list","label","behavesAs","sortOrder","isActive","createdAt","updatedAt") SELECT gen_random_uuid()::text, 'WASH_CARE', v.label, v.code, v.n, true, now(), now() FROM (VALUES …14 rows…) v(code,label,n) WHERE NOT EXISTS (SELECT 1 FROM "dropdown_values" d WHERE d."list"='WASH_CARE' AND lower(d."label")=lower(v.label));`
  2. `UPDATE "styles" s SET "washCare" = (SELECT array_agg(COALESCE(m.label, e.v) ORDER BY e.i) FROM unnest(s."washCare") WITH ORDINALITY e(v,i) LEFT JOIN (VALUES …14 code/label pairs…) m(code,label) ON m.code = e.v) WHERE s."washCare" && ARRAY[…14 codes…]::text[];`
- [ ] **Step 2: Before applying, on `lderp_demo`:** record `SELECT "washCare", count(*) FROM styles WHERE cardinality("washCare")>0 GROUP BY 1`.
- [ ] **Step 3: Apply** with `pnpm --filter @ld-erp/database exec prisma migrate deploy` (DATABASE_URL / DIRECT_URL = demo).
- [ ] **Step 4: Verify:** 14 `WASH_CARE` rows; `SELECT count(*) FROM styles WHERE "washCare" && ARRAY[<14 codes>]` = 0; the Step 2 groups map one-for-one to names in the same order; applying the SQL a second time changes nothing. Then `tools/check-wash-care.ts` still all PASS.
- [ ] **Step 5: MIGRATION-NOTES entry:** what it changes (rows only, no schema), **deploy the code first, then migrate** (the running code refuses names), status "not applied to the shared database".
- [ ] **Step 6: Commit**: "Wash care: migration puts the 14 in the list and gives styles names".

---

### Task 7: Drawing the symbols, and the tags (web)

**Files:**
- Modify: `apps/web/src/components/packages/WashCare.tsx`
- Modify: `apps/web/src/app/(print)/print/garments/page.tsx` (types `:31`, `:39`; retail tag `:235-237`; detail tag `:364-368`)

**Interfaces:**
- Consumes: `WASH_SYMBOLS`, `printSymbols`, `printWords`, `WashLine` (Task 1).
- Produces:
  - `WashSymbol({ symbol, size }: { symbol: string; size: string }): JSX.Element | null` — one symbol, line SVG in today's style (`viewBox 0 0 24 24`, stroke 1.6), `aria-label` its `WASH_SYMBOLS` label. Today's 14 drawings unchanged.
  - `WashCareIcons({ lines, size }: { lines: WashLine[]; size: string })` — `printSymbols(lines)` in a row (replaces the `codes` prop).
  - Keep the `WASH_CARE` export for now (removed in Task 9).

- [ ] **Step 1: Draw the 18 new symbols** in `Icon`: gentle = one bar under the tub/circle, very gentle = two bars; temperatures as text in the tub (50, 60, 95); BLEACH_ANY empty triangle, BLEACH_NON_CHLORINE two slanted lines inside; TUMBLE_NORMAL two dots; DRIP_DRY three vertical lines in the square; DRY_FLAT one horizontal line; IRON_HIGH three dots; NO_STEAM iron with two crossed lines below; DRY_CLEAN_F "F", DRY_CLEAN_GENTLE "P" with a bar, WET_CLEAN "W", NO_WET_CLEAN "W" crossed; NO_WRING a twisted cloth crossed.
- [ ] **Step 2: Print page:** `washCare: WashLine[]` in both types; retail tag: `<WashCareIcons lines=… size="3.6mm" />` and, when `printWords(lines)` has any, one line under it in the `tiny` style, `' · '`-joined, clamped to two lines (`WebkitLineClamp: 2`); detail tag: icons only.
- [ ] **Step 3: Check:** `pnpm --filter web type-check` and `pnpm --filter web lint` clean (ignore errors in files this plan does not touch, and report them).
- [ ] **Step 4: Look at it:** with the demo API and web running, open the garment label print for a garment whose style has a symbol option and a words-only option (Task 5's data) — symbols drawn, words line under them on the retail tag, symbols only on the detail tag. Screenshot for the owner.
- [ ] **Step 5: Commit**: "Wash care: 32 symbols drawn; the tags print symbols and the words line".

---

### Task 8: The Wash care tab in Masters → Dropdown Lists (web)

**Files:**
- Create: `apps/web/src/components/masters/WashSymbolPicker.tsx`
- Create: `apps/web/src/components/masters/washCareFields.ts`
- Modify: `apps/web/src/app/(dashboard)/masters/dropdown-lists/page.tsx` (`LISTS`, `columnsFor`)

**Interfaces:**
- Consumes: `WASH_SYMBOLS` (Task 1), `WashSymbol` (Task 7).
- Produces:
  - `WashSymbolPicker({ value, onChange }: { value: unknown; onChange: (v: string) => void })` — the symbols as buttons grouped under their `group` headings, each `aria-pressed`, `title` = its label, drawn at 28px; plus a button **"No symbol — print the words"** (pressed when value is empty). Picking sets the key; "No symbol" sets `''`.
  - `washCareFields: FormField[]` — `list` (hidden, `valueForNew: 'WASH_CARE'`, `sendWhenHidden: () => true`, as `styleListFields`), `label` "Name" (required, placeholder "Do not wring", span 3), `behavesAs` "Symbol" (`type: 'custom'`, `nullWhenEmpty: true`, span 3, renders `WashSymbolPicker`, help "Printed on the retail tag. No symbol: the name prints as words"), `isActive` ("Offered on the style form").
  - `LISTS` entry: `key 'WASH_CARE'`, label "Wash care", entity "Wash care", icon `WashingMachine`, hint "Style form · retail tag", note "Ticked on the style form and printed on the retail tag. Renaming one, or changing its symbol, changes it on its styles; one a style has cannot be deleted, only switched off.", `fields: washCareFields`, no `styles` flag. `columnsFor`: for `WASH_CARE`, a "Symbol" column before the name — `WashSymbol` at 22px, or muted "No symbol — prints the words".

- [ ] **Step 1: Build the three pieces above.**
- [ ] **Step 2: Check:** web type-check and lint clean.
- [ ] **Step 3: In the browser** (`/masters/dropdown-lists`, after Task 6's migration on the demo): the Wash care tile shows 14; the table shows the symbols; New wash care shows all 32 symbols grouped and "No symbol"; add "Do not wring" with its symbol → in the table with it; edit to "No symbol" → table says so; a duplicate name shows the server's message on the form. Screenshot for the owner.
- [ ] **Step 4: Commit**: "Wash care: its tab in Dropdown Lists, with the symbol picker".

---

### Task 9: The style form's Wash Care picker with "+ New wash care" (web)

**Files:**
- Create: `apps/web/src/components/masters/WashCarePicker.tsx`
- Modify: `apps/web/src/components/masters/styleFormFields.ts:3,164-172` (field becomes `type: 'custom'` rendering `WashCarePicker`; drop the `WASH_CARE` import)
- Modify: `apps/web/src/components/packages/WashCare.tsx` (delete the `WASH_CARE` export once nothing imports it)

**Interfaces:**
- Consumes: `washCareName`, `washKey`, `WASH_SYMBOLS` (Task 1); `WashSymbol` (Task 7); `washCareFields` (Task 8); `MasterFormDialog`, `can`, `api`.
- Produces: `WashCarePicker({ value, onChange }: { value: unknown; onChange: (v: string[]) => void })`:
  - Loads `GET /masters/dropdown-values?list=WASH_CARE&limit=200` once (`fresh: true`), all of them, switched-off included.
  - Chips: each switched-on option, symbol (16px) + name, ticked ones highlighted; order: options with a symbol by `WASH_SYMBOLS` order, then the rest by name. A switched-off option shows only when ticked, marked "switched off". A ticked entry no option matches (by `washKey(washCareName(entry))`) shows ticked with its name and "not in Wash care list"; it can be unticked.
  - `onChange` always gives names (`washCareName` applied), ticked order kept, the new one last.
  - **"+ New wash care"** (only when `can('masters', 'create')`): opens `MasterFormDialog` `stacked`, `resource="dropdown-values"`, `fields={washCareFields}`, `title="Wash care"`, `columns={3}`; `onCreated(row)` adds it to the options and ticks `row.label`; closing leaves everything as it was. The fields array is module-level (stable), as `StyleFabricPicker` does.
  - Help under it: "Tick what prints on the retail tag. A wash care with no symbol prints as words."
  - Loading / error states as `StyleFabricPicker` has them.

- [ ] **Step 1: Build `WashCarePicker` and switch the field.**
- [ ] **Step 2: Check:** web type-check and lint clean; `grep -rn "WASH_CARE" apps/web/src` finds nothing.
- [ ] **Step 3: In the browser** (Masters → Styles, demo): open a style with old ticks → shown with symbols; type a name and pick a garment type, then "+ New wash care" → add "Wash inside out" with No symbol → form closes, chip ticked, the style form still has what was typed; Save → saved; reopen → still ticked; it is in Dropdown Lists → Wash care. Switch an option off in Dropdown Lists → a style with it shows it "switched off", ticked. Print the retail tag of a garment of that style → symbols plus "Wash inside out" as words. Screenshot for the owner.
- [ ] **Step 4: Run both checks once more** (`check-wash-care-symbols.ts`, `check-wash-care.ts`): all PASS.
- [ ] **Step 5: Commit**: "Wash care: picked from the master on the style form, with + New wash care".
