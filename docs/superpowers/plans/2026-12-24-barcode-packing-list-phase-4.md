# Barcodes Phase 4: Dispatch and the Packing List — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One challan carries cartons (sealed or partly emptied) and loose tagged pieces together; dispatching it issues a numbered packing list (PL-2627-0001) that prints alone or with the challan; a draft packing list prints for an order any time; cancelling a dispatched challan cancels its packing list and puts the cartons back in the store with their contents.

**Architecture:**
- One rebuild of a draft challan from everything loaded on it: what is still inside its cartons plus its loose scanned tags (`rebuildDispatchChallan`), used by the carton and the tag paths alike, so the two can share a challan.
- The packing list is issued inside `dispatchChallan` (the one path every dispatch takes) for a challan with cartons, as a frozen snapshot on a new `packing_lists` row; the draft is the same document built live from the order's cartons.
- Cancelling a dispatched challan cancels its packing list (number kept) and restores its cartons (Packed or Open) and their tags (in the carton).

**Tech Stack:** Express + Prisma 5 (PostgreSQL, schema `ld_erp`), Next.js web, pnpm workspace, `tsx` check scripts in `tools/`, Playwright scratchpad checks.

**Spec:** `docs/superpowers/specs/2026-12-23-barcode-labelling-packing-design.md` — §9, §10 (packing list row), §13.5, §16. The lean scope sent to the owner on 23 Dec 2026, taken as agreed when the owner said "start next phase":
- the Dispatch tab's one scan box takes carton codes and tag codes;
- partly emptied cartons can be loaded and send what is inside;
- tags in a carton go with it and count as scanned;
- the draft packing list prints any time; the issued one gets its number at dispatch and prints alone or with the challan; the invoice shows its number;
- cancelling a dispatched challan cancels the list and puts the cartons back;
- left as they are: the challan form's typed "Packing list ref" (still printed when there is no issued list), store cartons of tagged pieces (no new tag scanning in the store window);
- Phase 5: the packing lists register and finding a PL number in Track & Trace search (this phase adds the order's "packing list issued" step).

## Global Constraints

- **Number:** `PL-<FY>-<nnnn>` from a new `PL` number series for every company (`nextDocumentNumber(tx, 'PL', dcDate)`), e.g. `PL-2627-0001`; a cancelled list keeps its number.
- **The stock ledger is the stock.** Loading moves nothing; dispatch moves what the challan's lines say; a challan's lines equal what is inside its cartons plus its loose tags.
- **Existing processes stay as they are** (owner, 23 Dec: "dont make existing process complex"): the challan form, the garment Dispatch screen and the Sales challan list keep their boxes and steps; new abilities go beside them.
- **Customers' goods:** no stickers made or asked for (§16).
- **Screens:** FormFrame windows; Save stays pressable and says what is missing; a preview before saving; Enter moves on; phone-friendly; plain English; no `dark:` variants. Prints in black and white.
- **Migrations:** additive only; on live only with the owner's go-ahead (backup → `migrate status` → `migrate deploy`) together with Phase 3's, before the merge.
- **Data and testing:** never write to live; checks on `lderp_restore_thread_test` (rolled back) and a throwaway copy `lderp_restore_cartons_test` for the browser check (servers 5156/3356 from the P4 worktree); never the owner's localhost (3352/5152, `lderp_restore_live`, which runs from the P3 worktree — don't switch branches there).
- **Git:** worktree `C:\Users\Admin\Desktop\LD ERP Barcodes P4`, branch `feat/barcode-packing-list`; commit locally; push only on the owner's own words; never `prisma format`.

## Review Focus

1. **A challan with cartons and loose pieces, one of them taken off:** the other stays on the challan, and the draft is cancelled only when nothing is left. Test: Task 2, `take one off`.
2. **A carton loaded after pieces were taken out:** the challan, the stock moved and the packing list all use what is inside, never what was packed. Test: Task 2, `open carton loaded` and Task 3, `issued`.
3. **Dispatch pressed twice, or a preview then a dispatch:** one packing list number, taken only by the real dispatch. Test: Task 3, `preview takes no number` and `one list a challan`.
4. **Cancelling a dispatched challan whose central carton had moved to the brand's share:** the carton comes back on the share it left from, sealed, with its tags back inside. Test: Task 3, `cancel puts back`.
5. **A tag scanned that is sealed in another carton, or a carton of another order:** refused naming it, nothing loaded. Test: Task 2, `refusals`.

---

### Task 1: The packing list tables, the PL number series and loading order

**Files:**
- Modify: `packages/database/prisma/schema.prisma` (new `PackingList`, enum `PackingListStatus`; `FgCarton.loadedAt`; back-relations on DeliveryChallan, SalesOrder, User)
- Create: `packages/database/prisma/migrations/20261224100000_packing_lists/migration.sql`
- Modify: `packages/database/prisma/seed-core.ts` (series list), `apps/api/src/routes/settings.routes.ts` (`DOC_TYPE_LABELS`: `PL: 'Packing list'`), `apps/api/src/lib/numberSeries.ts` (`SERIES_TABLES.PL = [['packingList', 'plNumber']]`)
- Create: `tools/check-packing-list.ts` (database checks on `lderp_restore_thread_test`, one transaction that always rolls back; later tasks add to it)
- Modify: `MIGRATION-NOTES.md`

**Interfaces:**
- Produces (schema):
  - `PackingList` (`packing_lists`): `id`, `plNumber String @unique`, `financialYear String`, `dcId String @unique` (→ DeliveryChallan, Restrict), `soId String?` (→ SalesOrder, SetNull), `status PackingListStatus @default(ISSUED)`, `snapshot Json` (the list as issued: see Task 3), `issuedAt DateTime @default(now())`, `issuedById String?` (→ User, SetNull, "PackingListIssuedBy"), `cancelledAt DateTime?`, `cancelledById String?` (→ User, SetNull, "PackingListCancelledBy"), `cancelReason String?`; index `[soId]`.
  - `PackingListStatus`: `ISSUED`, `CANCELLED`.
  - `FgCarton.loadedAt DateTime?`: when it was loaded on its challan (loading order); cleared when taken off.
- The migration also inserts a `PL` series (prefix `PL`, separator `-`, padding 4, `lastNumber` 0) for every company that has none, in the pattern of `20261012130000_number_series_fg_quote_receipt`.

- [ ] **Step 1: Write the failing test** — `check-packing-list.ts`: inside the rolled-back transaction, `nextDocumentNumber(tx, 'PL', new Date('2026-12-24'))` matches `/^PL-2627-\d{4}$/`; `tx.packingList.count()` works.
- [ ] **Step 2: Run it to see it fail** — Expected: `NO_NUMBER_SERIES` (and no `packingList` model).
- [ ] **Step 3: Implement** — schema as above; offline `prisma migrate diff` from the branch start's schema, plus the series INSERT, with a header saying it changes no rows; `prisma validate`, `generate` (P4 worktree; `pnpm install` there first), `migrate status` then `migrate deploy` on `lderp_restore_thread_test` only. MIGRATION-NOTES entry.
- [ ] **Step 4: Run it to see it pass**; `check-pack-cartons.ts` still passes.
- [ ] **Step 5: Commit** — `Packing lists: the table, the PL number series and loading order`

### Task 2: One challan for cartons and loose pieces

**Files:**
- Modify: `apps/api/src/services/fgCarton.service.ts` (new `rebuildDispatchChallan`, `assertLoadedMatches`; `addCartonToChallan`, `removeCartonFromChallan`, `dispatchCartons`; `linesOf` takes inside quantities)
- Modify: `apps/api/src/services/garmentMove.service.ts` (`addToChallan`, `removeFromChallan`, `dispatchScanned` use the shared rebuild and count; the MIXED refusal goes)
- Modify: `apps/api/src/services/fgCartonHooks.service.ts` (`cartonsAfterDispatch`: Packed or Open cartons; links carry what is inside)
- Modify: `apps/api/src/services/brandStock.service.ts` (`loadedByShare`, `sealedElsewhere`, `tagsAt`: Packed or Open cartons, inside quantities, tags in loaded cartons counted as scanned)
- Modify: `apps/api/src/routes/fgCartons.routes.ts` (`GET /dispatch/available` lists Packed or Open cartons with something inside; `POST /dispatch/scan` takes a carton code or a tag code; `loading()` lists the challan's cartons in loading order and its loose pieces)
- Modify: `apps/api/src/routes/challan.routes.ts` (`POST /:id/dispatch` refuses `HAS_CARTONS` like PATCH and preview: "…is loaded with cartons: dispatch it from Finished Goods → Cartons → Dispatch.")
- Test: `tools/check-packing-list.ts`

**Interfaces:**
- Produces: `rebuildDispatchChallan(tx, dcId: string, userId: string): Promise<{ cartons: number; loose: number }>` — writes the draft's lines from what is inside its Packed/Open cartons plus its IN_STOCK tags on it; with nothing left on it, cancels the draft ("Everything was taken off").
- Produces: `assertLoadedMatches(tx, dcId: string): Promise<void>` — the challan's line total equals cartons' inside plus loose tags, else `COUNT_MISMATCH`.
- Produces: `POST /fg-cartons/dispatch/scan` body `{ soId, dcId?, code }` → a carton code loads the carton, any other code adds that tagged piece (`addToChallan`); answer `{ dcId, added: 'CARTON' | 'PIECE', code }`.
- `addCartonToChallan`: loads a Packed or Open carton with pieces inside (`EMPTY_CARTON`, "…has nothing inside" for an empty or opened one); sets `loadedAt`; a job-work order takes only that customer's cartons, an own order only ours (`WRONG_OWNER`).

- [ ] **Step 1: Write the failing tests** (`check-packing-list.ts`; fixture: an own-brand order on the floor as in `tools/pack-cartons-fixture.ts`, three cartons closed with `closeCarton` — A of 6 tagged, B of 4 tagged, C of 2 tagged — and one tag taken out of C as a loose piece):
  - `mixed`: load A, then scan the loose tag onto the same challan → lines total 7, cartons 1;
  - `open carton loaded`: take 2 out of B (Open, 2 inside), load B → lines total 9;
  - `take one off`: take A off → challan still a draft with B and the loose tag (total 3); take B off and the loose piece off → draft cancelled;
  - `refusals`: a tag still sealed in carton C scanned → refused, naming it; a carton of another order → `OTHER_ORDER`; nothing new on the challan;
  - `dispatch`: reload A and B and the loose tag, dispatch → stock out 9, A and B Dispatched, their 8 tags inside and the loose tag Dispatched on the challan;
  - `tags count as scanned`: the same with a typed challan of 9 refused `TAGS_NEEDED` (their tags weren't scanned) while the loaded challan went through.
- [ ] **Step 2: Run to see them fail** (MIXED, NOT_PACKED for B, whole-qty lines).
- [ ] **Step 3: Implement** as above; the two old rebuilds become calls to `rebuildDispatchChallan`.
- [ ] **Step 4: Run to see them pass**; `check-pack-cartons.ts`, `check-sticker-resolve.ts` still pass.
- [ ] **Step 5: Commit** — `Dispatch: cartons and loose pieces on one challan; partly emptied cartons send what is inside`

### Task 3: The packing list issued at dispatch, and cancelling a dispatched challan

**Files:**
- Create: `apps/api/src/services/packingList.service.ts`
- Modify: `apps/api/src/routes/challan.routes.ts` (`dispatchChallan` calls `issuePackingList`; `cancelChallan` calls `cancelPackingList` and the carton restore)
- Modify: `apps/api/src/services/fgCartonHooks.service.ts` (`cartonsAfterCancel` restores dispatched cartons and their tags)
- Modify: `apps/api/src/services/brandStock.service.ts` (`reverseChallanMoves` resets the share of the challan's cartons whatever their status)
- Modify: `apps/api/src/services/trace.service.ts` (order steps "Packing list PL-… issued" / "… cancelled", phase `despatch`)
- Test: `tools/check-packing-list.ts`

**Interfaces:**
- Produces: `type PackingListDoc = { number: string | null; status: 'DRAFT' | 'ISSUED' | 'CANCELLED'; order: { soNumber; poRef; customer } | null; challan: { dcNumber; dcDate } | null; cartons: Array<{ n: number; of: number; code: string; grade: string; grossKg: number | null; netKg: number | null; rows: Array<{ style; itemCode; color; size; qty }>; pieces: number }>; loose: Array<{ style; itemCode; color; size; grade; qty }>; totals: { cartons: number; pieces: number; grossKg: number | null; netKg: number | null; bySize: Array<{ style; itemCode; color; size; qty }> } }`
- Produces: `draftPackingList(db, { soId?: string; moId?: string }): Promise<PackingListDoc>` — the order's cartons not dispatched, numbered by `positionInOrder`, with what is inside.
- Produces: `issuePackingList(tx, dcId: string, userId: string): Promise<{ plNumber: string } | null>` — only for a challan with cartons; cartons numbered 1 of n by `loadedAt` (then code); snapshot saved; one list a challan (`dcId` unique — a second call returns the first).
- Produces: `cancelPackingList(tx, dcId: string, reason: string, userId: string): Promise<void>` — status CANCELLED, number kept.
- Produces: `packingListDoc(db, id: string): Promise<PackingListDoc & { invoiceNumbers: string[] }>` — the issued snapshot plus the challan's invoice numbers read now.
- `cartonsAfterCancel(tx, dcId)`: a draft's cartons come off (dcId, loadedAt cleared); a dispatched challan's cartons come back Packed (or Open if pieces were taken out), dcId cleared, and their tags back PACKED in them.

- [ ] **Step 1: Write the failing tests:**
  - `issued`: Task 2's dispatch → a list `PL-2627-nnnn`, status ISSUED; cartons in loading order (B loaded before A → B is 1 of 2) with what was inside (B 2, A 6); loose 1; totals 9 pieces, 2 cartons;
  - `one list a challan`: `issuePackingList` again → the same number;
  - `preview takes no number`: the challan route's preview path (dispatch inside a rolled-back savepoint) leaves the PL series' `lastNumber` unchanged;
  - `no cartons, no list`: a typed challan dispatched → no packing list;
  - `draft`: before dispatch, `draftPackingList({ soId })` lists the order's cartons numbered by their place in the order, with inside quantities;
  - `cancel puts back`: `cancelChallan` on the dispatched challan → its list CANCELLED with the same number; A Packed and B Open, both off the challan, in the store, each on the brand share it had before dispatch; their tags PACKED in them; the loose tag back in store; the stock back; the cartons sealed again (a typed OUT of A's pieces refused `PACKED_IN_CARTONS`);
  - `trace`: the order's Track & Trace has "Packing list PL-… issued" and "… cancelled".
- [ ] **Step 2: Run to see them fail.**
- [ ] **Step 3: Implement** as above; in `cancelChallan` the order is: stock back, tags back (`afterChallanCancelled`), shares back (`reverseChallanMoves`), cartons back (`cartonsAfterCancel`), list cancelled.
- [ ] **Step 4: Run to see them pass**; Task 2 checks and `check-pack-cartons.ts` still pass.
- [ ] **Step 5: Commit** — `Packing list: issued at dispatch with its own number, cancelled with its challan`

### Task 4: Printing the packing list

**Files:**
- Modify: `apps/api/src/routes/fgCartons.routes.ts` (`GET /packing-list?soId=|moId=` draft; `GET /packing-lists/:id` issued) — inventory/view
- Create: `apps/web/src/app/(print)/print/packing-list/page.tsx`, `apps/web/src/components/print/docs/PackingListDocument.tsx`
- Modify: `apps/api/src/routes/challan.routes.ts` (`challanPrintData`: the challan's packing list — issued, else a draft from its cartons — and its number)
- Modify: `apps/web/src/components/print/docs/DeliveryChallanDocument.tsx` (the carton table becomes the packing list section; the PL number in the header; the typed "Packing list ref" only when there is no issued list)
- Modify: `apps/api/src/routes/invoice.routes.ts` (`invoiceInclude.dc` brings its packing list number) and `apps/web/src/components/print/docs/SalesInvoiceDocument.tsx` (a "Packing list" line)
- Test: `tools/check-packing-list.ts` (data), the browser check in Task 5 (the pages)

**What it prints (A4, black and white):** company, "PACKING LIST" with its number and a Code128 barcode of it (or "DRAFT — not yet dispatched"), buyer, order and PO, challan and date, invoice number(s); a section per carton ("Carton 1 of 2 · CT-000045 · grade A · gross 12.4 kg, net 11.8 kg") with style, item, colour and size × pcs; loose pieces; totals by style, colour and size; total cartons, pieces and weights.

- [ ] **Step 1: Write the failing tests:** `packingListDoc(tx, id)` for the issued list returns its number, 2 cartons with "1 of 2" / "2 of 2", the loose piece, and the challan's invoice numbers (none yet); `challanPrintData` for the dispatched challan carries `packingList.number`.
- [ ] **Step 2: Run to see them fail.**
- [ ] **Step 3: Implement** the routes, the shared document component (used by the print page and the challan print), and the invoice line.
- [ ] **Step 4: Run to see them pass**; `apps/web` and `apps/api` typecheck clean.
- [ ] **Step 5: Commit** — `Packing list: printed alone, with the challan, and named on the invoice`

### Task 5: The Dispatch tab

**Files:**
- Modify: `apps/web/src/app/(dashboard)/inventory/cartons/page.tsx` (`DispatchCartons`)
- Modify: `apps/web/src/components/inventory/cartons/PackAtStepDialog.tsx` (a "Print packing list" link for the order)
- Create: scratchpad `packing-list-check.mjs`; `tools/pack-cartons-fixture.ts` gains a `--cartons` option that also closes the three cartons of Task 2's fixture
- Test: the browser check

**What the person sees:** the Dispatch tab as today, plus:
- the scan box (and "Or pick from the cartons for it") takes a carton code or a tag code; the right side lists the cartons in loading order (1, 2, …) with what is inside, and the loose pieces, each with ×;
- **Print packing list** (the draft, for an inspector) once an order is picked;
- after Dispatch: "Print challan" and **Print packing list PL-…**.

- [ ] **Step 1: Write the failing browser check** (throwaway copy, servers 5156/3356, fixture with three cartons and one loose tag):
  - pick the order → Print packing list opens the draft with "DRAFT" and 3 cartons;
  - scan carton B (after taking 2 out on the Cartons tab), carton A, and the loose tag → the right side shows carton 1 = B (2 pcs), carton 2 = A (6 pcs) and 1 loose piece; total 9;
  - × on the loose piece → total 8; scan it again → 9;
  - Dispatch → "Print packing list PL-2627-…" shown; the packing list page shows the number, "Carton 1 of 2", the loose piece and 9 pcs; the challan print shows the packing list section and its number;
  - Sales → Delivery Challans → cancel that challan (with a reason) → its packing list page shows CANCELLED with the same number; on the Cartons tab A is In store and B Open;
  - no page errors.
- [ ] **Step 2: Run it to see it fail.**
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4: Run it to see it pass**; typecheck clean.
- [ ] **Step 5: Commit** — `Dispatch tab: cartons and loose pieces together, and the packing list`

## Final checks (before the review package)

- Every check this branch touches on `lderp_restore_thread_test`: `check-sticker-resolve`, `check-product-code`, `check-readable-garment-codes`, `check-tag-rule`, `check-buyer-barcodes`, `check-pack-cartons`, `check-packing-list`, `check-floor-reasons`. Expected: all PASS.
- Browser checks `packing-list-check.mjs` and `pack-cartons-check.mjs` (on the throwaway copy). Expected: ALL PASS.
- `apps/api` and `apps/web`: `npx tsc --noEmit -p .`. Expected: exit 0. Restore `apps/web/next-env.d.ts`; stop 5156/3356; drop the throwaway copy.
