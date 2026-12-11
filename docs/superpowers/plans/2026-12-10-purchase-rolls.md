# Purchase Rolls Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every package listed on a purchase receipt for a "Track by package" item becomes a numbered roll inside its material lot, with qty, design no., shade lot and note. Each roll gets one sticker, can be scanned by its roll key, and shows on prints, history and Track & Trace.

**Architecture:** A new `GRNRoll` table hangs under `GRNLine`. The existing `Lot` model gets `sourceType 'GRN'` rows, one per material lot, holding `nextRollNo`. Stickers link to their roll through `StockPackage.grnRollId`. `GRNLine.packQtys` / `packNotes` keep being written, derived from the rolls, so every existing reader works unchanged. The roll logic lives in one new service, `purchaseRolls.service.ts`.

**Tech Stack:** Express + Prisma (PostgreSQL, schema `ld_erp`), Next 15 / React 19, pnpm monorepo. API checks are `tools/check-*.ts`, run with tsx against the private test copy. Browser checks are Playwright scripts in the session scratchpad.

**Spec:** `docs/superpowers/specs/2026-12-10-purchase-rolls-design.md` (approved 10 Dec 2026; no supplier barcodes).

## Global Constraints

- Worktree `C:\Users\Admin\Desktop\LD ERP Receiving`, branch `feat/po-form-rate-gst`. LOCAL ONLY: no push, PR, merge or live change until the owner says so.
- **One additive migration** for the whole feature. Apply it with `prisma migrate deploy` to the test DB `lderp_register` (localhost:5433) only. Never `migrate dev` / `reset` / `db push` / `prisma format` / `prettier --write`. Live gets it BEFORE the merge, only after the owner writes "APPROVED FOR LIVE".
- Lot numbers are made exactly as now (`nextReceiptLot`, `materialLots`). No yearly restart.
- Roll key = material lot with `-NN` before the year part: `P015-G042-L001-01-26-27`, roll 3 → `P015-G042-L001-01-03-26-27`. Three digits from 100.
- Sticker code stays `PK-NNNN`. A roll's sticker prints `Lot <material lot> · Roll N of M` under the code.
- No supplier barcodes anywhere.
- Roll numbers only go up. An edit keeps the numbers already given, and a removed roll's number is never reused.
- Old receipts (no rolls) behave exactly as now. #135 (short close, shortage notes) and #137 (Goods Receipt History) keep passing `tools/check-flexible-receiving.ts`.
- UI: StepInput on number boxes; Enter moves to the next box (down the column in the roll grid); Ctrl+S saves. Plain words. Theme tokens, no `dark:` variants. Works at phone width. Save is never silently disabled: show what is missing inline and scroll to it.
- After each task, show the owner and wait for OK (owner's rule: small steps).
- Test data: ZZTEST items only, never VHAGAR. Test APIs get throwaway JWT secrets. Check scripts refuse any DB other than `lderp_register` and any non-local API.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **An old receipt corrected for something unrelated** (vehicle no., note): no `grn_rolls` rows, `lotId` stays null, stickers untouched. Test in Task 1 (`old` section).
2. **One item split across two stores on one receipt**: one `Lot`, with rolls numbered across both lines (store A 1–3, store B 4–5), and the numbers stay put when the receipt is corrected. Test in Task 1 (`split` section).
3. **A roll removed in one correction and another added in the next**: the new roll takes `nextRollNo`, never the removed number. Test in Task 1 (`edit` section).
4. **A line ordered in packs (boxes of 20) with rolls**: roll quantities are in the unit the line is typed in, exactly as `packQtys` are, and stickers come out the size today's `packQtys` would give. Test in Task 3 (`stickers` section).
5. **A receipt with QC recorded, or one that is cancelled**: a correction is refused as today. Roll details still save on a QC'd receipt and are refused on a cancelled one (`GRN_CANCELLED`). Test in Task 5 (`details` section).

---

## File Structure

| File | Responsibility |
|---|---|
| `packages/database/prisma/schema.prisma` | `GRNRoll` model; `GRNLine.lotId/lot/rolls`; `Lot.grnLines`; `StockPackage.grnRollId/grnRoll`; `GRNRoll.packages` |
| `packages/database/prisma/migrations/20261210130000_purchase_rolls/migration.sql` | The one additive migration |
| `apps/api/src/lib/lotNumber.ts` | + `rollKeyOf` |
| `apps/api/src/services/purchaseRolls.service.ts` (new) | Lot rows for a receipt, roll numbering, roll rows, rolls made from stickers, per-roll re-stickering plan, roll details |
| `apps/api/src/schemas/grn.schemas.ts` | `rolls` on a line; roll-details body |
| `apps/api/src/routes/purchase.routes.ts` | Wire create / edit / delete / editing view / print / roll-details routes |
| `apps/api/src/services/stickers.service.ts` | GRN branch reads rolls; `rollIdsEach`; restick replaces rolls |
| `apps/api/src/services/package.service.ts` | `createPackages` takes `rollIdsEach`; `scanWhere` finds roll keys |
| `apps/api/src/routes/packages.routes.ts` | Labels carry `roll`; package detail carries its roll |
| `apps/api/src/services/purchaseHistory.service.ts` | Rolls per receipt line; "Roll details changed" activity |
| `apps/api/src/services/trace.service.ts`, `routes/trace.routes.ts` | Package / roll / lot search and a package timeline |
| `apps/web/src/components/packages/PackageRows.tsx` | Optional roll columns (prop) |
| `apps/web/src/components/purchase/PackageSizesDialog.tsx` | The roll grid |
| `apps/web/src/components/purchase/ReceiveGoodsDialog.tsx` | Sends and loads rolls; line summary |
| `apps/web/src/components/purchase/RollDetailsDialog.tsx` (new) | The "Roll details" window |
| `apps/web/src/app/(dashboard)/purchase/grn/page.tsx` | "Roll details" action |
| `apps/web/src/app/(print)/print/packages/page.tsx` | The "Lot … · Roll N of M" line |
| `apps/web/src/components/print/docs/GoodsReceiptDocument.tsx` | Lots and roll tables |
| `apps/web/src/components/purchase/GoodsReceiptHistoryDialog.tsx`, `app/(print)/print/goods-receipt-history/[id]/page.tsx` | Rolls under each delivery line |
| `apps/web/src/app/(dashboard)/inventory/trace/page.tsx` | Package / roll result and timeline |
| `tools/check-purchase-rolls.ts` (new) | API checks, sections below |

---

### Task 1: Migration, saving and numbering (owner step 1)

**Files:**
- Modify: `packages/database/prisma/schema.prisma`
- Create: `packages/database/prisma/migrations/20261210130000_purchase_rolls/migration.sql`
- Modify: `apps/api/src/lib/lotNumber.ts`
- Create: `apps/api/src/services/purchaseRolls.service.ts`
- Modify: `apps/api/src/schemas/grn.schemas.ts` (lineSchema, refineGrnFields)
- Modify: `apps/api/src/routes/purchase.routes.ts` (`prepareGrnLines` ~3261, `POST /grn` ~3760, `PATCH /grn/:id` ~4002, GRN delete path, `GET /grn/:id?view=editing`)
- Create: `tools/check-purchase-rolls.ts`

**Interfaces:**
- Produces (schema):
  - `model GRNRoll { id String @id @default(cuid()); lineId String; line GRNLine @relation(onDelete: Cascade); rollNo Int; rollKey String; qty Decimal @db.Decimal(10,3); designNo String?; shadeLot String?; note String?; sortOrder Int @default(0); createdAt DateTime @default(now()); updatedAt DateTime @updatedAt; packages StockPackage[]; @@index([lineId]); @@index([rollKey]); @@map("grn_rolls") }`
  - `GRNLine.lotId String?` → `Lot` (`onDelete: SetNull`, `@@index([lotId])`), `GRNLine.rolls GRNRoll[]`, `Lot.grnLines GRNLine[]`.
  - `StockPackage.grnRollId String?` → `GRNRoll` (`onDelete: SetNull`, `@@index([grnRollId])`).
- Produces (lib): `rollKeyOf(materialLot: string, n: number): string`
- Produces (service, `purchaseRolls.service.ts`):
  - `export type RollInput = { rollNo?: number | null; qty: number; designNo?: string | null; shadeLot?: string | null; note?: string | null }`
  - `export type LineRolls = { lineId: string; itemId: string; lotNumber: string | null; accepted: number; rolls: RollInput[] | null }`. `rolls: null` means leave this line's rolls as they are. `[]` means it has none.
  - `export async function saveGrnRolls(tx: Prisma.TransactionClient, grn: { id: string }, lines: LineRolls[], userId: string | null): Promise<{ added: string[]; removed: string[]; resized: string[] }>`. Returns roll ids; Task 4 uses them.
  - `export async function dropLooseGrnLots(tx: Prisma.TransactionClient, lotIds: string[]): Promise<void>`
  - `export function rollNote(r: { designNo?: string | null; shadeLot?: string | null; note?: string | null }): string | null`. Gives "Design D-12 · Shade 4471 · torn edge", only the parts given, or null.
- Produces (API wire): a GRN line in `POST /grn` / `PATCH /grn/:id` may carry `rolls: Array<{ rollNo?: number; qty: number; designNo?: string | null; shadeLot?: string | null; note?: string | null }>`. `GET /grn/:id?view=editing` returns `lines[].rolls: Array<{ id, rollNo, rollKey, qty, designNo, shadeLot, note, locked: string | null }>` (`locked` is filled in Task 4; null until then).

- [ ] **Step 1: Write the failing checks.** In `tools/check-purchase-rolls.ts`, copy the scaffolding of `tools/check-flexible-receiving.ts`: login, `check()`, `--only=`, refusal of non-`lderp_register` DBs and non-local APIs, and ZZTEST item / PO helpers. Sections:
  - `key`: `rollKeyOf('P015-G042-L001-01-26-27', 3) === 'P015-G042-L001-01-03-26-27'`; `rollKeyOf('P015-G042-L001-01-26-27', 100) === 'P015-G042-L001-01-100-26-27'`; `rollKeyOf('ABC', 2) === 'ABC-02'`.
  - `save`: PO for a ZZTEST fabric item (mtr, tracked), 1000 ordered. Receive 300 with `rolls: [{qty:100, designNo:'D-12', shadeLot:'4471'}, {qty:100, shadeLot:'4471'}, {qty:100, shadeLot:'4472', note:'torn edge'}]`. Assert:
    - the line has `lotId`;
    - the `lots` row has `sourceType 'GRN'`, `lotNumber` = line `batchNumber`, `qty 300`, `rollCount 3`, `nextRollNo 4`;
    - rolls 1, 2, 3 with keys `rollKeyOf(batchNumber, n)`;
    - `packQtys == [100,100,100]`, `packNotes == ['Design D-12 · Shade 4471', 'Shade 4471', 'Shade 4472 · torn edge']`.
  - `sum`: rolls adding up to 250 when 300 arrived → 400, and the message says the packages add up to 250.
  - `edit`: correct the `save` receipt. Send rolls 1 and 3 back by `rollNo` and leave out 2 (rolls `[{rollNo:1,qty:150},{rollNo:3,qty:150}]`) → 200. Rolls are 1 and 3, `nextRollNo 4`. Correct again, adding a roll with no `rollNo` (rolls `[{rollNo:1,qty:100},{rollNo:3,qty:100},{qty:100}]`) → the new roll is 4 and `nextRollNo` is 5. A `rollNo: 2` sent back is treated as new (gets 5, not 2).
  - `split`: one PO line received into two stores in one receipt: store A rolls ×3, store B rolls ×2. One `Lot`, rolls numbered 1–3 on A and 4–5 on B. Correct it with the same rolls sent back by number → numbers unchanged.
  - `old`: make a receipt, then null its `lotId` and delete its rolls in the DB (to make it look like a receipt from before this change). Correct only `vehicleNo` → it still has no rolls, `lotId` is null, and its sticker ids and `packQtys` are unchanged.
  - `untracked`: an item whose category has `trackPackages` false, received with rolls → no rolls saved, `packQtys` empty, the `Lot` row still made.
  - `delete`: delete a receipt (admin delete) → its rolls are gone and its `lots` rows are gone.
- [ ] **Step 2: Run them to verify they fail.**
  Run (from `apps/api`):
  `DATABASE_URL=<test url> E2E_EMAIL=… E2E_PASSWORD=… E2E_API=http://localhost:5108/api npx tsx ../../tools/check-purchase-rolls.ts --only=key,save`
  Expected: FAIL (`rollKeyOf` not exported / rolls missing).
- [ ] **Step 3: Schema and migration.**
  - Edit `schema.prisma` as in Interfaces, by hand. No `prisma format`.
  - Write the SQL by hand with Prisma's names (`grn_rolls_pkey`, `grn_rolls_lineId_fkey`, `grn_rolls_lineId_idx`, `grn_rolls_rollKey_idx`, `grn_lines_lotId_fkey`, `grn_lines_lotId_idx`, `stock_packages_grnRollId_fkey`, `stock_packages_grnRollId_idx`).
  - Stop the 5108 API (`stop-5108.ps1`).
  - Run `prisma migrate deploy` with `DATABASE_URL`/`DIRECT_URL` = the test URL. Guard: the URL must contain `localhost:5433/lderp_register`.
  - Run `prisma generate`.
  - Verify with `npx prisma migrate diff --from-url "$TEST_URL" --to-schema-datamodel prisma/schema.prisma`. Expected: empty diff / "No difference detected".
- [ ] **Step 4: `rollKeyOf` in `lotNumber.ts`.** Insert `-${String(n).padStart(2,'0')}` before a trailing `-\d{2}-\d{2}`. With no year tail, append it.
- [ ] **Step 5: `purchaseRolls.service.ts`.** `saveGrnRolls` does the following.
  - **Lot rows:**
    - Group the lines by `lotNumber`.
    - Find or create a `Lot` (`sourceType 'GRN'`, `sourceId grn.id`, `itemId`, `createdById userId`). Set `qty` = Σ accepted of the group.
    - Set `GRNLine.lotId` on every line whose `rolls !== null` or that is new.
    - A line with `lotNumber` null gets no lot and no rolls.
  - **Roll numbers** (the rule of `withLots`, inventory.routes.ts ~3775):
    - Walk the group's lines in order, then each line's rolls in order.
    - A sent `rollNo` is kept when it is below the lot's `nextRollNo`, belongs to a roll already on one of the group's lines, and is not used twice.
    - Any other roll gets `nextRollNo++`.
  - **Roll rows:**
    - Update kept rolls in place (same `id`, so `grnRollId` links survive).
    - Create new rolls.
    - Delete rolls no longer sent, and return their ids in `removed`.
    - A kept roll whose qty changed goes in `resized`.
    - `sortOrder` = position. `rollKey = rollKeyOf(lotNumber, rollNo)`.
    - Then set `rollCount` = live rolls of the group.
  - `dropLooseGrnLots` deletes the given `lots` rows that no `grn_lines` row points to.
- [ ] **Step 6: Wire the routes.**
  - `lineSchema` gets `rolls` (max 1000): `qty` positive ≤ 9,999,999; `designNo` / `shadeLot` trimmed, max 60; `note` trimmed, max 120 ("A roll note is 120 characters at most").
  - `refineGrnFields` checks the rolls' sum the same way as `packQtys` (same message wording, "packages").
  - In `prepareGrnLines`, for a line with `rolls`, set `packQtys = rolls.map(qty)` and `packNotes = rolls.map(rollNote ?? '')` (empty array when all blank), and keep `rolls` on the prepared row.
  - Rolls are only kept for tracked items: use `packDefaults(itemIds)` (stickers.service.ts). Untracked means `rolls: []` and `packQtys: []`.
  - A tracked line sent with `packQtys` and no `rolls` (an older client) gets `rolls` made from `packQtys` / `packNotes`.
  - `POST /grn`: after the GRN and lines are created, call `saveGrnRolls` in the same transaction.
  - `PATCH /grn/:id`: matched old line with no rolls and unchanged `packQtys` / `packNotes` → `rolls: null`. Otherwise the line's rolls as sent. Call `saveGrnRolls` after the line updates.
  - Delete paths: collect the receipt's `lotId`s first, then `dropLooseGrnLots` after the lines go.
  - `GET /grn/:id?view=editing`: include `lines.rolls` ordered by `sortOrder`, with `locked: null`.
- [ ] **Step 7: Run the checks.**
  - `--only=key,save,sum,edit,split,old,untracked,delete` → all PASS.
  - `tools/check-flexible-receiving.ts` → all PASS (72).
  - `npx tsc --noEmit -p apps/api` → exit 0.
- [ ] **Step 8: Commit.** `git add` the schema, migration, lotNumber, service, schemas, routes and check script. Message: "Purchase rolls step 1: Lot records for purchase lots, numbered rolls on receipt lines (one additive migration)".
- [ ] **Step 9: Show the owner.** Show the check output and one receipt's lot and roll keys, read from the test copy. Wait for OK.

---

### Task 2: The roll grid in "Enter sizes" (owner step 2)

**Files:**
- Modify: `apps/web/src/components/packages/PackageRows.tsx`
- Modify: `apps/web/src/components/purchase/PackageSizesDialog.tsx`
- Modify: `apps/web/src/components/purchase/ReceiveGoodsDialog.tsx` (`Alloc`, `PackedAs` ~240–400, request builder ~1968, edit load ~1465–1500)
- Test: scratchpad `ui-grn-rolls.check.mjs`

**Interfaces:**
- Consumes: the Task 1 wire shape (`rolls` on a line; `view=editing` → `lines[].rolls`).
- Produces:
  - `SizeRow` gains optional fields `{ rollNo?: number | null; designNo?: string; shadeLot?: string; locked?: string | null }`.
  - `PackageRows` gets the prop `rollColumns?: boolean`. Columns when on: Roll · Qty · Design no. · Shade lot · Note.
  - `PackageSizesDialog.onSave` rows become `Array<{ qty: number; note: string; rollNo: number | null; designNo: string; shadeLot: string }>`.
  - `Alloc` gains `rolls?: Array<{ rollNo: number | null; designNo: string; shadeLot: string; locked?: string | null }>`, lined up with `sizes` / `notes`.

- [ ] **Step 1: Write the failing browser check** `ui-grn-rolls.check.mjs` (desktop and `phone` argument, pattern of `ui-grn-location.check.mjs`).
  - PO 1000 mtr of a ZZTEST tracked item. Receive 300, Packed as 3 Roll, then "Enter sizes".
  - The grid's headers read `Roll · Qty · Design no. · Shade lot · Note`, and new rows show `new`.
  - Type shade lots 4471, 4471, 4472 → the summary reads `Shade lots: 4471 × 2 rolls · 4472 × 1 roll`.
  - "Fill the rows" with 3 of 100 keeps the typed shade lots.
  - Clear one qty and press Save → the window stays open, says `Roll 2 has no quantity` and focuses that box.
  - Enter in a Qty box moves to the Qty box below.
  - Save the window. The line reads `3 rolls · 100 mtr each · 2 shade lots`.
  - Receive. The API shows rolls 1–3 with the shade lots.
  - Reopen the receipt for correction → the window shows `01 02 03` in the Roll column.
- [ ] **Step 2: Run it to verify it fails.** Run: `node ui-grn-rolls.check.mjs`. Expected: FAIL on the headers.
- [ ] **Step 3: Implement.**
  - `PackageRows` draws the extra columns when `rollColumns` is set. Every input stays keyboard-first; Enter goes to the same column in the next row.
  - `PackageSizesDialog`:
    - pass `rollColumns`;
    - "Fill the rows" writes only `qty`;
    - "Paste a packing list" accepts a plain list of sizes as today, or tab-separated rows `size[\tdesign[\tshade lot[\tnote]]]`;
    - the summary line under the grid groups by shade lot;
    - Save is always enabled and shows the first missing quantity inline;
    - a row with `locked` shows its reason and its Qty is read-only (filled from Task 4).
  - `ReceiveGoodsDialog`:
    - keep `alloc.rolls` from the window;
    - send `rolls` for a tracked line whenever it sends `packQtys`, lined up with them (count mode gives rolls with only `qty`);
    - load `lines[].rolls` when correcting;
    - the line summary adds `N shade lots` when more than one.
- [ ] **Step 4: Run the check.** `node ui-grn-rolls.check.mjs` and `node ui-grn-rolls.check.mjs phone` → `all passed`. Re-run `ui-grn-numbers`, `ui-over-lines` and `ui-grn-location` → `all passed`. `npx tsc --noEmit -p apps/web` → exit 0.
- [ ] **Step 5: Commit.** Message: "Purchase rolls step 2: roll grid in Enter sizes (roll no., qty, design, shade lot, note)".
- [ ] **Step 6: Show the owner** a screenshot of the grid and the line summary, at localhost:3310. Wait for OK.

---

### Task 3: One sticker per roll, and the roll line on the sticker (owner step 3, part 1)

**Files:**
- Modify: `apps/api/src/services/stickers.service.ts` (`Came`, `whatCameIn` GRN branch ~257, `planStickers` target, `autoStickers` → `labelGroup`, `StickerGroup`)
- Modify: `apps/api/src/services/package.service.ts` (`createPackages` ~503)
- Modify: `apps/api/src/services/purchaseRolls.service.ts`
- Modify: `apps/api/src/routes/purchase.routes.ts` (after `autoStickers` in `POST /grn`)
- Modify: `apps/api/src/routes/packages.routes.ts` (`GET /labels` ~673)
- Modify: `apps/web/src/app/(print)/print/packages/page.tsx`
- Test: `tools/check-purchase-rolls.ts` section `stickers`; scratchpad `ui-roll-sticker.check.mjs`

**Interfaces:**
- Consumes: `GRNRoll`, `rollNote`.
- Produces:
  - `Came.rollIdsEach?: string[]`, `StickerGroup.rollIdsEach?: string[]` and `createPackages` input `rollIdsEach?: Array<string | null>`. These set `grnRollId` per package and do **not** touch `printCount`.
  - `export async function rollsFromStickers(grnId: string, userId: string | null): Promise<number>`: for each tracked line of the receipt with a `lotId` and no rolls, one roll per live root package (`status ≠ VOID`, `parentId null`, not merged), in code order, `qty = initialQty`, linked. Never throws (like `autoStickers`). Returns rolls made.
  - The `GET /labels` row gains `roll: { no: number; of: number; lot: string } | null`.

- [ ] **Step 1: Write the failing checks** (section `stickers`).
  - Receipt with 3 typed rolls → 3 packages, each with `grnRollId` = its roll in roll order, `initialQty` = roll qty, `notes` = `rollNote(roll)`, `printCount 0`. `/packages/ready` lists them.
  - Receipt with the line left on "1 sticker for all" (no `packQtys`) → after save, the line has rolls = its packages, numbered 1…n, linked.
  - `GET /packages/labels?ids=<roll 2's package>` → `roll = { no: 2, of: 3, lot: <batchNumber> }`.
  - Review Focus 4: a PO line ordered in boxes of 20, received as 2 rolls of 1 box each → the packages are the size today's `packQtys` [1,1] would make, and each is linked to its roll.
- [ ] **Step 2: Run to verify FAIL.** `--only=stickers`.
- [ ] **Step 3: Implement.**
  - The `whatCameIn` GRN branch reads `rolls` (ordered by `sortOrder`, with their live packages).
  - For a line with rolls, emit only the rolls that have **no live linked package**: `packQtys` = their qtys, `packNotes` = their `rollNote`, `rollIdsEach` = their ids.
  - `planStickers` passes `rollIdsEach` through when `packs` is used, and drops it when it falls back (as `barcodesEach` is dropped).
  - `createPackages` writes `grnRollId: input.rollIdsEach?.[i] ?? null`.
  - `POST /grn` calls `rollsFromStickers(grn.id, userId)` right after `autoStickers`.
  - `/labels` includes `grnRoll { rollNo, line { lot { lotNumber, rollCount } } }` and maps it to `roll`.
  - The print page prints `Lot {lot} · Roll {no} of {of}` under the code line when `roll` is set (otherwise the current lot line).
- [ ] **Step 4: Run** `--only=stickers,save` and `check-flexible-receiving.ts` → PASS. Write `ui-roll-sticker.check.mjs`: open `/print/packages?ids=…` for a roll's package and assert the text `Lot … · Roll 2 of 3`, plus a screenshot → `all passed`. Type-check both apps.
- [ ] **Step 5: Commit.** Message: "Purchase rolls step 3a: one sticker per roll, linked; Lot · Roll N of M on the sticker".

### Task 4: Corrections per roll, and "Change stickers" replacing rolls (owner step 3, part 2)

**Files:**
- Modify: `apps/api/src/routes/purchase.routes.ts` (`PATCH /grn/:id` repack block ~4279; `view=editing` `locked`)
- Modify: `apps/api/src/services/purchaseRolls.service.ts`
- Modify: `apps/api/src/services/stickers.service.ts` (`restickStickers` ~640–812)
- Test: `tools/check-purchase-rolls.ts` sections `correct`, `restick`

**Interfaces:**
- Consumes: `saveGrnRolls(...) → { added, removed, resized }`, `rollIdsEach`.
- Produces:
  - `export async function usedRolls(tx: Prisma.TransactionClient, rollIds: string[]): Promise<Map<string, string>>`, rollId → reason. Reasons are "issued from", "split", "moved to <store>" or "merged". A roll is used when any linked package is not `IN_STOCK`, has `qty ≠ initialQty`, has children, or is in a store other than its line's.
  - `export async function withdrawRollStickers(tx: Prisma.TransactionClient, grn: { id: string; grnNumber: string }, rollIds: string[], userId: string | null): Promise<number>`. Voids the live packages of those rolls, with a `VOIDED` move `"<GRN> corrected: roll changed, sticker made again"`.
  - `export async function replaceRollsAfterRestick(tx: Prisma.TransactionClient, grnLineId: string, newPackageIds: string[]): Promise<void>`
  - API error `400 ROLL_USED`: "Roll 2 has been issued from, so its size can't change and it can't be removed. Change its design, shade lot or note in Roll details."
  - `view=editing` rolls get `locked` = the `usedRolls` reason, or null.

- [ ] **Step 1: Write the failing checks.**
  - `correct`:
    - 3 rolls, all whole. Correct with roll 2 resized → only roll 2's package is voided and remade (roll 1 and 3 keep their PK codes), and the new package is linked to roll 2.
    - Add a roll → one new package for it.
    - Remove roll 3 → its package is voided.
    - Issue part of roll 1's package (an MR issue or a split, using an existing route), then correct with roll 1 resized → 400 `ROLL_USED`, nothing changed.
    - `view=editing` shows roll 1 with `locked` = "issued from" (or "split").
  - `restick`: "Change stickers" on all 3 of a line's stickers into 2 of 150 → rolls 1–3 are gone, rolls 4 and 5 exist and are linked to the 2 new packages, `nextRollNo 6`, and `packQtys [150,150]`.
- [ ] **Step 2: Run to verify FAIL.** `--only=correct,restick`.
- [ ] **Step 3: Implement.**
  - In `PATCH /grn/:id`, for a matched line that has rolls (before or after), skip the existing `repacked` / notes-in-code-order branch.
  - Instead:
    - before writing, refuse `ROLL_USED` when a used roll is in `resized` or `removed`;
    - after `saveGrnRolls`, call `withdrawRollStickers` for `resized ∪ removed`;
    - update the notes of the live packages of kept rolls by `grnRollId`.
  - The `autoStickers` that already runs after the correction makes stickers for rolls with no live package (Task 3's `whatCameIn`).
  - Lines without rolls keep today's path untouched.
  - `restickStickers`: when it rewrites the GRN line's `packQtys` (all of the line's stickers changed), call `replaceRollsAfterRestick`. This deletes the rolls whose packages are all void now, makes one roll per new package with the next numbers, links them, and updates `rollCount`.
- [ ] **Step 4: Run** `--only=correct,restick,stickers,edit` and `check-flexible-receiving.ts` → PASS. Re-run `ui-grn-rolls.check.mjs` → still passes. Then add a locked-row assertion to it: a used roll shows its reason and a read-only Qty.
- [ ] **Step 5: Commit.** Message: "Purchase rolls step 3b: corrections re-sticker per roll; Change stickers gives new rolls".
- [ ] **Step 6: Show the owner** (Tasks 3 + 4 together are owner step 3): a sticker print screenshot and the correction behaviour. Wait for OK.

---

### Task 5: Roll details window (owner step 4)

**Files:**
- Modify: `apps/api/src/schemas/grn.schemas.ts`
- Modify: `apps/api/src/routes/purchase.routes.ts` (new routes next to `GET /grn/:id`)
- Modify: `apps/api/src/services/purchaseRolls.service.ts`
- Modify: `apps/api/src/services/purchaseHistory.service.ts` (activity)
- Modify: `apps/api/src/routes/packages.routes.ts` (package detail carries `roll: { id, grnId, rollNo, rollKey } | null`)
- Create: `apps/web/src/components/purchase/RollDetailsDialog.tsx`
- Modify: `apps/web/src/app/(dashboard)/purchase/grn/page.tsx`, plus the package detail view in `apps/web/src/app/(dashboard)/inventory/packages/page.tsx`
- Test: `tools/check-purchase-rolls.ts` section `details`; scratchpad `ui-roll-details.check.mjs`

**Interfaces:**
- Produces:
  - `GET /purchase/grn/:id/rolls` → `{ data: { grnNumber, status, lines: Array<{ lineId, item: { code, name, uom }, lot: string | null, rolls: Array<{ id, rollNo, rollKey, qty, designNo, shadeLot, note }> }> } }`
  - `PATCH /purchase/grn/:id/rolls` with body `{ rolls: Array<{ id: string; designNo?: string | null; shadeLot?: string | null; note?: string | null }> }`. Permission `requirePermission(MODULE, 'edit')`.
    - 409 `GRN_CANCELLED` on a cancelled receipt.
    - 400 `ROLL_NOT_ON_RECEIPT` for an id from another receipt.
    - Allowed after QC and after issue.
    - Updates the rolls and the live packages' `notes` (`rollNote`).
    - Writes one `writeAuditLog` entry: `action 'UPDATE'`, `entityType 'GRNRoll'`, `entityId` = GRN id, `before` / `after` = the changed rolls' details.
  - `export async function saveRollDetails(tx, grnId: string, rolls: Array<{ id: string; designNo?: string | null; shadeLot?: string | null; note?: string | null }>): Promise<{ changed: Array<{ id: string; rollNo: number; before: object; after: object }> }>`
  - History activity entry: `what: 'Roll details changed'`, `document` = GRN number, `details` = "Roll 2: shade 4471 → 4472".

- [ ] **Step 1: Write the failing checks** (section `details`).
  - Save shade lot on roll 2 → the roll is updated, its package `notes` = new `rollNote`, and the audit row exists.
  - Record QC on the receipt (existing QC route) → `PATCH …/rolls` still 200. A correction (`PATCH /grn/:id`) is still refused as today.
  - Cancel a receipt → `PATCH …/rolls` returns 409 `GRN_CANCELLED`.
  - A roll id of another receipt → 400 `ROLL_NOT_ON_RECEIPT`.
  - `GET /purchase/orders/:poId/history` activity contains `Roll details changed`.
  - `GET /packages/scan/<PK code>` detail has `roll.rollNo`.
- [ ] **Step 2: Run to verify FAIL.** `--only=details`.
- [ ] **Step 3: Implement** the routes, `saveRollDetails` and the history activity.
  - `RollDetailsDialog` is on `FormFrame` (like the other windows). It lists lines with lot headers, and per roll: Roll · Qty (read only) · Design no. · Shade lot · Note. It has the shade-lot summary, Enter moves down, and Ctrl+S saves.
  - Entry points:
    - the GRN list row "…" menu → "Roll details", shown when the receipt has rolls;
    - the package detail "Roll 2 of 3 · Roll details" link.
- [ ] **Step 4: Run** `--only=details` → PASS. `ui-roll-details.check.mjs`: open from the GRN list, change a shade lot, save → the window says saved, and on reopen the value is kept. Desktop and phone → `all passed`. Type-check both apps.
- [ ] **Step 5: Commit.** Message: "Purchase rolls step 4: Roll details window (any time, audited)".
- [ ] **Step 6: Show the owner.** Wait for OK.

---

### Task 6: Scanning by roll key (owner step 5)

**Files:**
- Modify: `apps/api/src/services/package.service.ts` (`scanWhere` ~75; its `db` type gains `gRNRoll`)
- Test: `tools/check-purchase-rolls.ts` section `scan`

**Interfaces:**
- Produces: `scanWhere(db: Pick<Prisma.TransactionClient, 'customerGRNRoll' | 'gRNRoll'>, raw)`. A non-PK value also matches packages whose `grnRollId` is a roll with `rollKey` equal to the cleaned value, ignoring case. Callers passing `prisma` / `tx` need no change. Check that every caller's `db` argument satisfies the wider `Pick`.

- [ ] **Step 1: Write the failing checks** (section `scan`).
  - `GET /packages/scan/<rollKey of roll 2>` returns roll 2's package.
  - The same in small letters, with spaces → the same package.
  - After splitting roll 2's package, scanning the roll key returns a live package of roll 2 (its own or a piece).
  - Scanning a Job Work roll key still works (find one made by `tools/check-*` data, or skip with a note when none exists).
  - Scanning a PK code still works.
- [ ] **Step 2: Run to verify FAIL.** `--only=scan`.
- [ ] **Step 3: Implement** the extra lookup in `scanWhere`. Split children: set `grnRollId` from the parent wherever a package is split. Find the split path in `package.service.ts` and copy the field in it. Then list the screens that call `scanWhere` (grep) and confirm that Stores / Put-away / Issue use it.
- [ ] **Step 4: Run** `--only=scan,stickers` → PASS. Type-check.
- [ ] **Step 5: Commit.** Message: "Purchase rolls step 5: scanning a roll key finds its sticker".
- [ ] **Step 6: Show the owner.** Wait for OK.

---

### Task 7: GRN print and Goods Receipt History (owner step 6)

**Files:**
- Modify: `apps/api/src/routes/purchase.routes.ts` (`GET /grn/:id/print` ~3537)
- Modify: `apps/web/src/components/print/docs/GoodsReceiptDocument.tsx`
- Modify: `apps/api/src/services/purchaseHistory.service.ts` (receipt lines ~171)
- Modify: `apps/web/src/components/purchase/GoodsReceiptHistoryDialog.tsx`, `apps/web/src/app/(print)/print/goods-receipt-history/[id]/page.tsx`
- Test: `tools/check-purchase-rolls.ts` section `print`; extend scratchpad `ui-grn-history.check.mjs`

**Interfaces:**
- Produces:
  - Print payload: `grn.lotNo`; per line `lot: string | null` and `rolls: Array<{ rollNo, qty, designNo, shadeLot, note }>`.
  - History payload: `receipts[].lines[].rolls`, same shape.
  - `export function shadeLotTotals(rolls: Array<{ qty: number; shadeLot: string | null }>): Array<{ shadeLot: string | null; rolls: number; qty: number }>` in `purchaseRolls.service.ts`, used by both. Its web twin lives in the dialog file; it is small enough to repeat.

- [ ] **Step 1: Write the failing checks** (section `print`). `GET /grn/:id/print` has `lotNo` and `lines[0].rolls.length === 3` with shade lots. `GET /purchase/orders/:id/history` → `receipts[0].lines[0].rolls[1].shadeLot === '4471'`.
- [ ] **Step 2: Run to verify FAIL.**
- [ ] **Step 3: Implement.**
  - GoodsReceiptDocument:
    - "Receipt lot" in the header facts;
    - under each line with rolls, its material lot and a small table Roll · Qty · Design · Shade lot · Note, then one line per shade lot: "Shade 4471: 2 rolls, 200 mtr";
    - lines without rolls print as today.
  - History window and print: under each delivery line, the same small table.
- [ ] **Step 4: Run** the checks → PASS. Browser: GRN print page shows `Shade 4471: 2 rolls`, and the history window shows the roll table (desktop and phone) → `all passed`. `ui-grn-history.check.mjs` still passes.
- [ ] **Step 5: Commit.** Message: "Purchase rolls step 6: rolls on the GRN print and in Goods Receipt History".
- [ ] **Step 6: Show the owner.** Wait for OK.

---

### Task 8: Track & Trace finds a roll (owner step 7)

**Files:**
- Modify: `apps/api/src/services/trace.service.ts` (`search` ~56; new `packageTrace`)
- Modify: `apps/api/src/routes/trace.routes.ts`
- Modify: `apps/web/src/app/(dashboard)/inventory/trace/page.tsx`
- Test: `tools/check-purchase-rolls.ts` section `trace`; scratchpad `ui-roll-trace.check.mjs`

**Interfaces:**
- Produces:
  - `search` hits gain kind `'PACKAGE'` (`{ kind: 'PACKAGE', id: packageId, label: 'PK-0123 · <item> · Roll 2 of 3' }`) and `'LOT'` (lists its packages). Inputs: a PK code, a roll key (purchase or Job Work, through `scanWhere`), or a material lot number (`lots.lotNumber`, or `GRNLine.batchNumber` for older lots).
  - `export async function packageTrace(id: string): Promise<{ package: {...}; roll: {...} | null; steps: Step[] }>`, using the existing `Step` shape `assemble` uses.
  - Steps, oldest first:
    - Received (GRN no., date, PO, supplier, lot, roll no., shade lot), or the Job Work receipt for a customer roll;
    - Sticker made;
    - Printed (`lastPrintedAt`);
    - each `StockPackageMove` (moved, split, merged, issued, voided) with document and who;
    - Roll details changed (audit rows with `entityType 'GRNRoll'` for its GRN that mention this roll).
  - Route: `GET /trace/package/:id`.
- [ ] **Step 1: Write the failing checks** (section `trace`). `GET /trace/search?q=<rollKey>` has a `PACKAGE` hit for roll 2's package. `GET /trace/package/<id>` steps start with `Received` and include `Roll details changed` after a details save. Search by the material lot returns a `LOT` hit listing 3 packages.
- [ ] **Step 2: Run to verify FAIL.**
- [ ] **Step 3: Implement** `search` additions and `packageTrace`. The page renders a PACKAGE / LOT result and the timeline in the same style as the existing timelines.
- [ ] **Step 4: Run** the checks → PASS. Browser: type the roll key in Track & Trace → the timeline shows Received … Sticker made … (desktop and phone) → `all passed`. Type-check both apps.
- [ ] **Step 5: Commit.** Message: "Purchase rolls step 7: Track & Trace finds a roll and shows its timeline".
- [ ] **Step 6: Show the owner.** Wait for OK.

---

### Task 9: Whole-branch check and hand-over

- [ ] **Step 1:** Run `tools/check-purchase-rolls.ts` (all sections), `tools/check-flexible-receiving.ts`, `tools/check-opening-controls.ts` and `tools/check-packet-fifo.ts` against the test copy → all PASS. Note any check that needs data the test copy lacks.
- [ ] **Step 2:** Run every scratchpad browser check touched here (rolls, roll sticker, roll details, roll trace, grn-history, grn-numbers, over-lines, grn-location, po-rate-gst) → `all passed`.
- [ ] **Step 3:** Run one fresh reviewer (`superpowers:requesting-code-review`) on the branch diff from `7da63eb4`. Fix what it confirms.
- [ ] **Step 4:** Update memory (`project_po_form_rate_gst.md` or a new `project_purchase_rolls.md`). Live needs migration `20261210130000_purchase_rolls` and `20261210120000_po_ordered_by` BEFORE the merge, after "APPROVED FOR LIVE".
- [ ] **Step 5:** Tell the owner it is ready on localhost:3310. No push.
