# Barcodes Phase 3: Cartons and Pack cartons — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** At the Packing step, pieces are packed carton by carton: closing a carton books its pieces into finished goods, tags them (own-brand orders), seals the carton and prints its label. In the store, a carton can have pieces taken out or be moved whole, and scanning it shows packed, taken out and inside.

**Architecture:**
- Cartons stay `FgCarton` / `FgCartonLine` (store cartons already exist). New: six-digit codes, Open and Empty statuses, a taken-out count per line, carton moves, customer ownership, weights, and a link from each carton made at the Packing step to its finished-goods receipt and MO.
- "Close carton" is one server call: `createFgReceipt` (today's receipt and floor-pack logic) → the carton → tags for exactly that receipt → links. One receipt per carton, so "Undo carton" is a receipt cancel.
- The stock ledger stays the stock. A carton only says where pieces are: taking pieces out moves no stock; moving a carton is a store transfer of what is still inside.
- Customers' stickers are never made or asked for (spec §16).

**Tech Stack:** Express + Prisma 5 (PostgreSQL, schema `ld_erp`), Next.js web, pnpm workspace, `tsx` check scripts in `tools/`, Playwright scratchpad checks.

**Spec:** `docs/superpowers/specs/2026-12-23-barcode-labelling-packing-design.md` — §5, §7.3, §8, §10 (carton label), §13.3–13.4, §16. The owner approved a lean scope on 23 Dec 2026 ("ok"):
- left out: "Check carton" (§8.3); carton packing on the receipt page for orders without a route (§8.1, second bullet) — they keep today's receipt page and pack from the Cartons tab;
- the old "Into finished goods" stays only as a small "Put into stock without a carton" link inside Pack cartons;
- taking pieces out goes to the store loose; out to a challan or another carton is Phase 4;
- tags scanned in when packing tagged pieces in the store (§8.4) come with Phase 4's challan tag check; store cartons stay quantity-only here.

Phases 3 and 4 go live together (a carton of tagged pieces can be dispatched only once Phase 4 is in).

## Global Constraints

- **Codes:** carton `CT-` + six digits from `fg_carton_code_seq` (`CT-000045`); older `CT-0001` codes still scan; never reused. No GS1.
- **Customer goods:** no stickers made, printed, linked or asked for when packing (spec §16). Scanning their stickers stays optional elsewhere.
- **Tags:** only on own-brand orders with "Tag garments" on (`ownBrandOrder`, `mo.tagGarments`); grade B tagged and marked B.
- **A carton never mixes grades**, and never mixes owners (ours vs one customer's).
- **Stock:** the ledger is the stock; cartons never move stock by themselves. Pieces sealed in a carton (Packed or Open, inside = qty − taken out) are not free, for owned and customer-owned stock alike.
- **Screens:** FormFrame windows; date, person and note at the top of a process window; Save stays enabled and says what is missing; a preview before saving; Enter moves to the next box; works on a phone; plain English; no `dark:` variants.
- **Migrations:** additive only; on live only with the owner's go-ahead (backup → `migrate status` → `migrate deploy`), before the merge; this phase writes no existing rows.
- **Data and testing:** never write to live; tests on `lderp_restore_thread_test` only; browser checks on test servers 5155/3355 run from the P3 worktree (never 3352/5152, the owner's localhost, nor live).
- **Git:** worktree `C:\Users\Admin\Desktop\LD ERP Barcodes P3`, branch `feat/barcode-cartons` (on top of `feat/barcode-customer-barcodes`). Commit locally; push only on the owner's own words. Never `prisma format`.

## Review Focus

1. **Close carton pressed twice** (double click, slow network): one carton and one receipt, not two. Test: Task 6 browser check, `double click`.
2. **A carton closed for more than is ready**, or with sizes from two grades: refused before anything is written, naming the item and size. Test: Task 3, `more than ready` and `mixed grades`.
3. **Customer-owned pieces sealed in a carton** leave only with the carton: a typed transfer or challan of them is refused like ours. Test: Task 2, `customer goods sealed`.
4. **Undo after the carton moved on** (pieces taken out, moved, on a challan), or undo of a store carton with no receipt: refused, saying what to do instead. Test: Task 4, `undo refused`.
5. **Moving a carton that is partly emptied** moves only what is inside; loose pieces and their tags stay. Test: Task 4, `move partly emptied`.

---

### Task 1: Six-digit carton codes and the carton database changes

**Files:**
- Modify: `packages/database/prisma/schema.prisma` (FgCarton, FgCartonLine, FgCartonStatus, Garment; new FgCartonMove, FgCartonMoveKind; back-relations on ManufacturingOrder, FinishedGoodsReceipt, Customer, Warehouse, User)
- Create: `packages/database/prisma/migrations/20261223180000_carton_packing/migration.sql`
- Modify: `apps/api/src/services/fgCarton.service.ts` (`nextCartonCode`, `cartonCodeCandidates`)
- Modify: `apps/api/src/services/sticker/resolve.ts` (CARTON shape)
- Modify: `tools/check-sticker-resolve.ts`
- Create: `tools/check-pack-cartons.ts` (pure part now; database parts in Tasks 2–5)
- Modify: `MIGRATION-NOTES.md`

**Interfaces:**
- Produces: `nextCartonCode(tx): Promise<string>` → `CT-000045`; `cartonCodeCandidates(raw: string): string[]` → six-digit, four-digit and bare forms, six-digit first.
- Produces (schema):
  - `FgCartonStatus`: add `OPEN` (pieces taken out, some inside) and `EMPTY` (nothing inside). `OPENED` stays for old rows.
  - `FgCarton`: `moId String?` (→ ManufacturingOrder, SetNull, relation "FgCartonMo", indexed), `fgReceiptId String? @unique` (→ FinishedGoodsReceipt, SetNull, "FgCartonReceipt"), `packedAtStep Boolean @default(false)`, `grossKg Decimal? @db.Decimal(10, 2)`, `netKg Decimal? @db.Decimal(10, 2)`, `ownership StockOwnership @default(OWNED)`, `ownerCustomerId String?` (→ Customer, SetNull, "FgCartonOwner", indexed), `moves FgCartonMove[]`, `garments Garment[]`.
  - `FgCartonLine`: `outQty Int @default(0)`.
  - `FgCartonMove` (`fg_carton_moves`): `id`, `cartonId` (Cascade, indexed), `kind FgCartonMoveKind` (`TAKE_OUT`, `MOVE`), `lines Json?` (`[{itemId, sizeId, grade, qty}]`), `garmentCodes String[]`, `fromWarehouseId String?` / `toWarehouseId String?` (→ Warehouse, Restrict, relations "FgCartonMoveFrom" / "FgCartonMoveTo"), `note String?`, `createdById String?` (→ User, SetNull, "FgCartonMoveBy"), `createdAt`.
  - `Garment`: `cartonId String?` (→ FgCarton, SetNull, relation "GarmentCarton", indexed).

- [ ] **Step 1: Write the failing tests**
  - `tools/check-sticker-resolve.ts`: change the carton cases to `CT-000045`, `ct45`, `CT 45`, `CT-0045` → shape CARTON, code `CT-000045`.
  - `tools/check-pack-cartons.ts`, `--pure` (header and runner like `tools/check-buyer-barcodes.ts`; database parts refuse anything but `lderp_restore_thread_test`):
    - `cartonCodeCandidates('CT-0045')` equals `['CT-000045', 'CT-0045', 'CT-45']`;
    - `cartonCodeCandidates('ct 1234567')` starts with `'CT-1234567'` (past six digits, not cut).
- [ ] **Step 2: Run them to see them fail**
  Run: `npx tsx tools/check-sticker-resolve.ts` and `npx tsx tools/check-pack-cartons.ts --pure`
  Expected: the carton cases and both candidate checks FAIL (codes come back four-digit).
- [ ] **Step 3: Implement**
  - `nextCartonCode` pads to 6; `cartonCodeCandidates` returns `[pad6, pad4, bare]` without duplicates; `resolveCode` normalises a carton to `CT-` + pad 6.
  - `pnpm install` in the P3 worktree first (its own node_modules), and scratchpad start scripts for its test servers on 5155/3355 (database `lderp_restore_thread_test`).
  - Schema as above. Make the migration offline: `prisma migrate diff --from-schema-datamodel <copy of the schema at the branch start> --to-schema-datamodel prisma/schema.prisma --script`, with a header comment saying what it adds and that it changes no rows.
  - `prisma validate`, `prisma generate` in the P3 worktree; `migrate status` then `migrate deploy` on `lderp_restore_thread_test` only.
  - MIGRATION-NOTES entry: what it adds, not on live, test copy applied, goes on live with Phase 4's.
- [ ] **Step 4: Run them to see them pass**
  Expected: `check-sticker-resolve` all PASS; `check-pack-cartons --pure` all PASS; `prisma migrate status` on the test copy: up to date.
- [ ] **Step 5: Commit** — `Cartons: six-digit carton codes and the carton packing tables`

### Task 2: Sealed pieces counted by what is inside, for every owner; store packing of customer goods

**Files:**
- Modify: `apps/api/src/services/fgCarton.service.ts` (`packedBySpot`, `packCarton`)
- Modify: `apps/api/src/services/stock.service.ts` (the PACKED_IN_CARTONS guard in `recordMovement`; `Movement.movingCarton`; `transferStock` passes it on)
- Modify: `apps/api/src/routes/challan.routes.ts` (`sealedInCartons`)
- Modify: `apps/api/src/routes/fgCartons.routes.ts` (`GET /stock`)
- Modify: `tools/stock-reconciliation.ts` (the CARTONS check)
- Test: `tools/check-pack-cartons.ts`

**Interfaces:**
- Produces: `packedBySpot(tx, itemIds, exceptDcId?, owner: { ownership: StockOwnership; ownerCustomerId: string | null } = { ownership: 'OWNED', ownerCustomerId: null })` — sums `qty − outQty` of cartons in PACKED or OPEN, of that owner only. Keys unchanged.
- Produces: `Movement.movingCarton?: string` — that carton's own pieces are not counted as sealed (a carton being moved).
- Produces: `packCarton` input unchanged; ownership comes from the order: a job-work order (SO `isJobWork`, or a direct job-work MO) packs that customer's goods (`CUSTOMER_OWNED`, `ownerCustomerId`), anything else ours. Refuses `MIXED_GRADES` when lines carry two grades.

- [ ] **Step 1: Write the failing tests** (database part of `check-pack-cartons.ts`, one transaction that always rolls back; a job-work SO for the oldest customer with a style TE-TS-2601 item, its MO released without a route, `createFgReceipt` 10 pcs of size S1 into a finished-goods store, which books them CUSTOMER_OWNED):
  - `store packing of customer goods`: `packCarton` for that order, 6 pcs → carton `ownership` CUSTOMER_OWNED and `ownerCustomerId` the customer;
  - `customer goods sealed`: a `recordMovement` OUT of 5 of that customer's pieces from the store → refused `PACKED_IN_CARTONS` (only 4 loose); OUT of 4 → goes through;
  - `inside only`: after setting the carton line's `outQty` to 2 in the test, `packedBySpot(…, owner)` counts 4;
  - `mixed grades`: `packCarton` with an A line and a B line → refused `MIXED_GRADES`, message "A carton holds one grade: pack the B-grade pieces in a carton of their own."
- [ ] **Step 2: Run to see them fail** — Expected: ownership OWNED, the OUT of 5 goes through, 6 counted, mixed grades packed.
- [ ] **Step 3: Implement** — the guard runs for both ownerships, matching `c.ownership` and `c."ownerCustomerId"`, statuses PACKED and OPEN, `qty − outQty`, and `c.id <> movingCarton`; its message ends "…or take the pieces out of the carton first." `sealedInCartons`, `GET /stock` (customer goods listed under the customer's name) and the reconciliation check count the same way.
- [ ] **Step 4: Run to see them pass**, and `tools/check-sticker-tracking.ts` (it rolls back) against `lderp_restore_thread_test`. Expected: all PASS.
- [ ] **Step 5: Commit** — `Cartons: sealed pieces counted by what is inside, for our goods and customers' goods`

### Task 3: Close carton at the Packing step, and Undo carton (server)

**Files:**
- Modify: `apps/api/src/services/floor.service.ts` (new `readyToPack`; the source rule shared with `packForReceipt`)
- Modify: `apps/api/src/routes/finishedGoods.routes.ts` (extract `cancelFgReceipt`; the route calls it)
- Modify: `apps/api/src/services/garment.service.ts` (`generateGarments` filter gains `receiptId`)
- Create: `apps/api/src/services/fgCartonPack.service.ts`
- Modify: `apps/api/src/routes/fgCartons.routes.ts` (`GET /ready/:moId`, `POST /close`, `POST /:id/undo`)
- Modify: `apps/api/src/routes/garments.routes.ts` (`labelWhere` takes `cartonId`)
- Test: `tools/check-pack-cartons.ts`

**Interfaces:**
- Produces: `readyToPack(db, moId): Promise<Array<{ moLineId: string; itemId: string | null; itemCode: string | null; color: string; style: string; sizes: Array<{ sizeId: string; code: string; a: number; b: number }> }>>` — a: DONE at a last step plus WIP in hand at a last step that `sendsFromHand`; b: B_GRADE at any step (exactly what `packForReceipt` may take). Item: the line's SO item, else the style's finished-good item of that colour.
- Produces: `cancelFgReceipt(tx, id: string, reason: string, userId: string)` — today's cancel, unchanged in what it does.
- Produces: `closeCarton(tx, input: CloseCarton, userId: string): Promise<{ cartonId: string; code: string; fgrNumber: string; tagIds: string[]; position: number }>` where `CloseCarton = { moId; warehouseId; receiptDate?; notes?; grossKg?: number | null; netKg?: number | null; lines: Array<{ itemId; sizeId; grade: 'A' | 'B'; qty: number }>; bundleIds?: string[] | null } & captureFields`. `position` = this carton's place among the order's cartons (carton 3 of the order).
- Produces: `undoCarton(tx, cartonId: string, reason: string, userId: string): Promise<{ code: string; fgrNumber: string }>`.
- Produces: `positionInOrder(db, cartonId: string): Promise<number>` — 1 + the cartons of the same SO (or MO when there is no SO) made before it; used by `closeCarton` and the carton label.
- Consumes: `createFgReceipt`, `generateGarments`, `ownBrandOrder`, `writeLinks`/`reverseLinks`, `nextCartonCode`.

`closeCarton`, in order:
1. Lock the MO; refuse `MIXED_GRADES`; whole quantities over zero.
2. Against `readyToPack`: any size over what is ready → `NOT_READY`, "Only 4 pcs of SHI-001/BL size M are ready to pack (grade A); 6 can't go in this carton." Nothing written yet.
3. `createFgReceipt` with the MO's SO, the lines, date, notes, capture fields and bundles.
4. The carton: next code, the store, SO, MO, receipt, `packedAtStep: true`, the receipt's brand share, the receipt ledger rows' ownership, weights, lines.
5. Own-brand order with tags on: `generateGarments(tx, moId, { receiptId }, userId)`; those garments get `cartonId`, status PACKED and a `GarmentEvent` PACKED (`referenceType 'FG_CARTON'`, the carton code).
6. Links, eventType `'PACK'`, eventId the carton id: GARMENT→CARTON per tag; BUNDLE→CARTON per bundle from the receipt's PACK entries.

`undoCarton`: refuse `NOT_FROM_STEP` (no receipt: "…was packed in the store; take its pieces out instead."), `ON_CHALLAN`, and `CARTON_MOVED_ON` (any take-out or move: "Pieces of CT-000045 have been taken out or moved, so it can't be undone."). Then: its garments back to IN_STOCK with no carton; `reverseLinks('PACK', [id])`; delete the carton; `cancelFgReceipt(tx, receiptId, 'Carton CT-000045 undone: <reason>', userId)`.

Routes: `GET /ready/:moId` (inventory/view) returns the MO (number, order, customer or brand, own brand or not, tags on or not), `readyToPack`, and the cartons packed for it so far; `POST /close` (inventory/create) through `createOnce({ kind: 'FG_CARTON_CLOSE', requestId })`, audit-logged; `POST /:id/undo` (inventory/edit, reason at least 3 characters), audit-logged.

- [ ] **Step 1: Write the failing tests.** Fixture: an own-brand SO and MO of a TE-TS-2601 item, routed CUT → FQC (QC step) → PACK, released, cut 20 pcs of size S1 in two bundles, passed to PACK and worked there (`dispatch`, `receive`, `recordWork`, `decide` as in `tools/check-production-floor.ts` and `tools/check-floor-reasons.ts`), with 2 pieces set aside as B-grade at FQC — so 18 A and 2 B are ready.
  - `ready`: `readyToPack` → S1 a 18, b 2;
  - `close`: 6 A → carton code `/^CT-\d{6}$/`, `packedAtStep`, receipt made, 6 tags with `cartonId` and status PACKED, `position` 1; ready a 12;
  - `more than ready`: 13 A → refused `NOT_READY`, no new carton or receipt;
  - `mixed grades`: 1 A + 1 B → refused `MIXED_GRADES`;
  - `grade B carton`: 2 B → carton line grade B, 2 tags grade B;
  - `customer-brand order`: the same MO given an outside brand (`outsideBrandId` set, `tagGarments` false, as `applyTagRule` leaves it) → a carton closes with no tags and nothing asked;
  - `tags off`: the MO back to own brand with "Tag garments" off → a carton closes with no tags;
  - `undo`: the first carton → its 6 tags VOID, its receipt cancelled, carton gone, ready a back up by 6.
- [ ] **Step 2: Run to see them fail** — Expected: `readyToPack`, `closeCarton`, `undoCarton` missing (each check fails on its own, as in `check-buyer-barcodes.ts`).
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4: Run to see them pass** — Expected: all PASS; `check-tag-rule.ts` and `check-readable-garment-codes.ts` still PASS.
- [ ] **Step 5: Commit** — `Pack cartons: close a carton at the Packing step, and undo it`

### Task 4: Take pieces out, and move a carton (server)

**Files:**
- Modify: `apps/api/src/services/fgCarton.service.ts` (new `takeOut`, `moveCarton`; `openCarton` becomes "take everything out")
- Modify: `apps/api/src/routes/fgCartons.routes.ts` (`POST /:id/take-out`, `POST /:id/move`)
- Test: `tools/check-pack-cartons.ts`

**Interfaces:**
- Produces: `takeOut(tx, cartonId, input: { garmentCodes?: string[]; lines?: Array<{ itemId; sizeId; grade: 'A' | 'B'; qty: number }>; note?: string | null }, userId): Promise<{ code: string; out: number; inside: number; status: 'OPEN' | 'EMPTY' }>`
  - Only PACKED or OPEN cartons (`NOT_PACKED`), not on a challan (`ON_CHALLAN`).
  - A carton with tags takes pieces out only by their tags: typed lines → `SCAN_TAGS` ("CT-000045 holds tagged pieces: scan the tags of the pieces you take out."). A tag not in this carton → `NOT_IN_CARTON`, naming it.
  - More than inside → `NOT_INSIDE`, naming item and size.
  - Writes: `outQty` up, a `FgCartonMove` TAKE_OUT (lines and tag codes), tags back to IN_STOCK with no carton and a `GarmentEvent` UNPACKED, status OPEN (or EMPTY when nothing is inside), `openedAt` on the first take-out. No stock moves.
- Produces: `moveCarton(tx, cartonId, input: { toWarehouseId: string; note?: string | null }, userId): Promise<{ code: string; from: string; to: string; pieces: number }>`
  - Only PACKED or OPEN with something inside (`EMPTY_CARTON`); not on a challan; to an active finished-goods store (`NOT_A_STORE`), not the same one (`SAME_STORE`).
  - For each line with pieces inside: `transferStock` of the inside quantity, the carton's owner and brand share, `referenceType 'FG_CARTON_MOVE'`, `movingCarton` the carton. Its tags in it move store with it. The carton's store changes; a `FgCartonMove` MOVE is written.
- `openCarton(tx, id, reason)` keeps its route and now takes everything inside out (tags and lines) with the reason as the note.

- [ ] **Step 1: Write the failing tests** (on Task 3's fixture: a 6-tag carton, and a customer-goods carton from Task 2):
  - `take out by tag`: 2 of its tags → out 2, inside 4, status OPEN, the 2 tags IN_STOCK with no carton; `packedBySpot` counts 4;
  - `typed on a tagged carton`: lines → refused `SCAN_TAGS`;
  - `tag from elsewhere`: a tag of another carton → refused `NOT_IN_CARTON`;
  - `take out by quantity`: customer-goods carton, 2 of 6 → OPEN, inside 4;
  - `move partly emptied`: that carton to a second store → 4 pcs moved (balance at the new store 4, the old store keeps the 2 loose), carton's store changed, a MOVE row; a typed OUT of those 4 at the new store → `PACKED_IN_CARTONS`;
  - `move refused`: to the same store → `SAME_STORE`;
  - `empty`: take out the last 4 → EMPTY; moving it → `EMPTY_CARTON`;
  - `undo refused`: `undoCarton` on the opened step carton → `CARTON_MOVED_ON`; on a store carton → `NOT_FROM_STEP`.
- [ ] **Step 2: Run to see them fail.**
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4: Run to see them pass**, and Task 2–3 checks still PASS.
- [ ] **Step 5: Commit** — `Cartons: take pieces out and move a carton whole`

### Task 5: A carton on scan, and in Track & Trace

**Files:**
- Modify: `apps/api/src/services/fgCarton.service.ts` (new `cartonContents`)
- Modify: `apps/api/src/routes/fgCartons.routes.ts` (`GET /scan/:code` returns the contents)
- Modify: `apps/api/src/services/sticker/lookup.ts` (`cartonOf`)
- Create: `apps/api/src/services/cartonSteps.ts` (pure, like `buyerBarcodeSteps.ts`)
- Modify: `apps/api/src/services/trace.service.ts` (`orderTrace` adds carton steps)
- Test: `tools/check-pack-cartons.ts`

**Interfaces:**
- Produces: `cartonContents(db, cartonId): Promise<{ rows: Array<{ style: string; itemCode: string; color: string | null; size: string; grade: string; packed: number; out: number; inside: number }>; totals: { packed: number; out: number; inside: number }; moves: Array<{ kind: 'TAKE_OUT' | 'MOVE'; at: Date; by: string | null; pieces: number; to: string | null }> }>`
- Produces: `cartonSteps(cartons: Array<{ code; createdAt; by; pieces; packedAtStep: boolean; moves: Array<{ kind; at; by; pieces; to: string | null }> }>): Step[]` — phase `'store'`: "Carton CT-000045 packed" (detail "24 pcs"), "Pieces taken out of CT-000045" (detail "2 pcs, loose in <store>"), "CT-000045 moved to <store>".
- `cartonOf`: status words "Packed, in store" / "Open, pieces taken out" / "Empty" (plus today's); `left` = pieces inside; details add the weights when typed.

- [ ] **Step 1: Write the failing tests:**
  - pure: `cartonSteps` for one carton packed, then 2 taken out, then moved → three steps with those titles, phase `store`;
  - database: after Task 4's take-out, `cartonContents` → packed 6, out 2, inside 4; `findSticker(tx, code)` → status "Open, pieces taken out", `left` 4; the six-digit code and its four-digit form both find it.
- [ ] **Step 2: Run to see them fail.**
- [ ] **Step 3: Implement**; `orderTrace` reads the cartons of the SO or its MOs with their moves and adds `cartonSteps`.
- [ ] **Step 4: Run to see them pass.**
- [ ] **Step 5: Commit** — `Cartons: contents on scan, and packed, taken out and moved in Track & Trace`

### Task 6: The Pack cartons window

**Files:**
- Create: `apps/web/src/components/inventory/cartons/PackAtStepDialog.tsx`
- Create: `apps/web/src/components/inventory/packablePieces.ts` (moved out of `FinishedGoodsDialog.addScanned`, used by both windows)
- Modify: `apps/web/src/components/inventory/FinishedGoodsDialog.tsx` (uses `packablePieces`)
- Modify: `apps/web/src/components/production/floor/StageSheet.tsx`, `BoardView.tsx` (buttons)
- Modify: `apps/web/src/app/(dashboard)/inventory/cartons/page.tsx` (`?pack=<moId>` opens the window)
- Modify: `apps/web/src/app/(print)/print/garments/page.tsx` only if `cartonId` must be passed through to `/garments/labels`
- Test: scratchpad `pack-cartons-check.mjs` (test servers 5155/3355)

**What the person sees:**
- **Buttons:** on the Packing step sheet and the board, "Into finished goods" becomes **Pack cartons** (shown with create permission), opening `/inventory/cartons?pack=<moId>`.
- **Window:** FormFrame "Pack cartons · LDCM-2627-MO0012".
  - **Top:** Date (today), Packed by (`ContractorField`, as on the receipt window), Store (finished-goods stores; the only one picked by itself), Note.
  - **Left, "Ready to pack":** each colour line × size, grade A and B counts.
  - **Right, "This carton":**
    - Grade A / B toggle (one grade a carton).
    - A size grid per colour (`StepInput`, Enter to the next box).
    - "Scan bundles" (`BundleScanBox` → `packablePieces`).
    - Gross and net weight (optional).
    - The carton type shown, not chosen: Solid (one product), Ratio (one colour, several sizes), Mixed (several colours or styles).
  - **Below:** cartons already packed for this order (code, pieces, grade), each with **Undo** (asks for a reason).
  - **Footer:** "Put into stock without a carton" (link to `/inventory/finished-goods?mo=<moId>`), Close, **Close carton (n pcs)** — always pressable; with nothing typed it says so.
- **Close carton:** a preview first ("Carton 3 of the order · 24 pcs · grade A · tags: 24" or "no tags: customer goods"), then the save.
- **After closing:** **Print label**, **Print tags (24)** (own-brand only), **Next carton** (clears the right side; the ready counts reload).

- [ ] **Step 1: Write the failing browser check** (fixture from Task 3 made by a tool `tools/pack-cartons-fixture.ts make|remove`, like `buyer-sticker-fixture.ts`):
  - the step sheet's button reads "Pack cartons" and opens the window;
  - Ready shows S1 A 18, B 2;
  - 6 in S1 → preview → Close carton → a `CT-` six-digit code shown, Print label and Print tags (6) shown; Ready now 12;
  - `double click`: 1 in S1, Close carton clicked twice fast → one new carton and one receipt (the window sends one `requestId` per carton);
  - Next carton → B toggle → 2 → closed as grade B;
  - Undo on the first carton (reason) → it leaves the list; Ready back to 18;
  - a customer-brand fixture order → closes with no Print tags button and no sticker question;
  - no page errors; the fixture removed, nothing left behind.
- [ ] **Step 2: Run it to see it fail** (button still "Into finished goods").
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4: Run it to see it pass**; `apps/web` and `apps/api` typecheck clean.
- [ ] **Step 5: Commit** — `Pack cartons: one window at the Packing step`

### Task 7: The Cartons tab — take out, move, statuses and the label

**Files:**
- Modify: `apps/web/src/app/(dashboard)/inventory/cartons/page.tsx` (status filter Open and Empty; Packed / Out / Inside columns; row actions **Take out** and **Move**; the inline open strip replaced)
- Create: `apps/web/src/components/inventory/cartons/TakeOutDialog.tsx`, `MoveCartonDialog.tsx`
- Modify: `apps/web/src/components/inventory/cartons/PackCartonDialog.tsx` (date and person line at the top; "<Customer>'s goods (job work)" when the order is job work; the mixed-grades refusal shown inline)
- Modify: `apps/web/src/components/inventory/cartons/CartonCard.tsx` (contents table: packed, taken out, inside; weights; packed by and when)
- Modify: `apps/web/src/app/(print)/print/fg-cartons/page.tsx` and `GET /fg-cartons/labels` (six-digit code, "Carton 3 of the order", **GRADE B** flag, weights when typed)
- Test: scratchpad `pack-cartons-check.mjs` (continued)

**What the person sees:**
- **Take out** (FormFrame "Take pieces out · CT-000045"):
  - top: today's date, who, note;
  - a carton with tags: a scan box (Enter adds; each tag listed, × to drop);
  - customer goods: the inside count per size with a `StepInput` each;
  - a "Take everything out" button; preview, then Save.
- **Move** (FormFrame "Move carton · CT-000045"): top date, who, note; "To store"; a preview ("24 pcs move from Finished Goods to Dispatch Bay"), then Save.

- [ ] **Step 1: Extend the failing browser check:**
  - on the Cartons tab the closed carton shows Packed 6, Out 0, Inside 6;
  - Take out → scan 2 of its tags → Save → Out 2, Inside 4, status Open;
  - Move → a second store → Save → the store column changes;
  - its label shows "Carton 1 of the order" and the six-digit code; the B carton's label shows GRADE B;
  - scanning the carton on Inventory → Scan shows the contents table (6 / 2 / 4).
- [ ] **Step 2: Run it to see it fail.**
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4: Run it to see it pass**; typecheck clean.
- [ ] **Step 5: Commit** — `Cartons tab: take pieces out, move a carton, and the carton label`

## Final checks (before the review package)

- Run every check this branch touches on `lderp_restore_thread_test`: `check-sticker-resolve`, `check-product-code`, `check-readable-garment-codes`, `check-tag-rule`, `check-buyer-barcodes`, `check-pack-cartons`; Expected: all PASS.
- Browser checks `pack-cartons-check.mjs` and `buyer-barcodes-check.mjs` (pointed at 5155/3355); Expected: ALL PASS.
- `apps/api` and `apps/web`: `npx tsc --noEmit -p .`; Expected: exit 0. Restore `apps/web/next-env.d.ts`.
- Stop the 5155/3355 servers; the owner's localhost (3352/5152) untouched.
