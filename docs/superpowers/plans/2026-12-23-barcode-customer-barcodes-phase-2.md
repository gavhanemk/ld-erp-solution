# Barcodes Phase 2: Customers' Barcodes — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every customer barcode we print, and every ready-printed sticker a customer sends, is saved against our product. A barcode that would point to two products is refused. Any of them scans in the ERP and shows our product, size and order.

**Architecture:**
- The barcode builder moves from the browser to `packages/shared`, so the server builds exactly the strings the sticker sheet prints.
- A new table `buyer_barcodes` holds one row per customer and barcode, pointing at an item and size.
- One API service (`buyerBarcodes.service.ts`) registers barcodes. It is used by printing (source PRINTED) and by linking a customer's own stickers (source SENT).
- The scanner gains a `BUYER` sticker kind, which every code shape falls back to.

**Tech Stack:** Express + Prisma 5 (PostgreSQL, schema `ld_erp`), Next.js web, pnpm workspace, `tsx` check scripts in `tools/`, Playwright scratchpad checks.

**Spec:** `docs/superpowers/specs/2026-12-23-barcode-labelling-packing-design.md` §7.5 (and §15). Phase 1 (`docs/superpowers/plans/2026-12-23-barcode-codes-phase-1.md`) is built on the parent branch.

**Where:**
- Worktree `C:\Users\Admin\Desktop\LD ERP Barcodes P2`, branch `feat/barcode-customer-barcodes`, made from `feat/barcode-labelling` 65176ccea.
- The owner's localhost (3352/5152) runs from the Phase 1 folder `LD ERP Barcodes`. Nothing here may change files there while they test.

## Global Constraints

- **Data and testing:**
  - Tests run only on the test copy `lderp_restore_thread_test`. Never on the owner's localhost database `lderp_restore_live`, and never on live.
  - Browser checks use test servers on 5154/3354, started from this worktree.
  - Clean-ups delete only rows the run made.
  - No VHAGAR data in tests.
- **Migrations:**
  - additive only;
  - the SQL is made offline with `prisma migrate diff` from schema files, never `migrate dev` or `db push`;
  - on live only with the owner's go-ahead (backup, `migrate status`, `migrate deploy`), before the merge.
- **Barcodes as stored:** trimmed, capitals, no spaces. That is exactly how the scanner tidies a scan (`resolveCode` in `apps/api/src/services/sticker/resolve.ts`).
- **One rule:** unique per customer and barcode. One product may have several barcodes (a pattern with `{yy}` gives a new one each year). One barcode never stands for two products (item + size).
- **Month and year in a pattern** (`{yy}`, `{mm}`, `{yyyy}`) are India time, on both the server and the browser.
- **Screens:**
  - every window in a FormFrame;
  - Save stays enabled and shows what is missing;
  - plain English, no `dark:` variants;
  - keyboard: Enter moves to the next box.
- **Git:** commit locally on `feat/barcode-customer-barcodes`. Push only on the owner's own word. Never `prisma format`.
- **Out of scope** (later phases, or the owner's call):
  - counting pieces into cartons or onto challans by scanning a customer's sticker (Phases 3–4);
  - buyer stickers for a direct job-work order with no sales order. Today it has no customer path, and that stays.

## Review Focus

1. **Two products given the same printed barcode.** This happens when the pattern has no `{colour}` and the lines' colour codes are left empty, or when a size has moved in the size run so `{size}` now means another size. The print is refused, naming both products, and nothing is saved. Tests: Task 2, `clash on print`.
2. **The same stickers printed twice**, from the window and again from the print page, or a reprint weeks later. No new rows and no refusal. Tests: Task 2, `printing again`.
3. **A customer barcode scanned in any shape:**
   - 13 digits (an EAN), 1–9 digits, piece-shaped (`AB-RAY-123456`), or free text;
   - typed in small letters or with spaces.
   - Each is still found as the customer's barcode, and our own stickers still win when the code is ours. Tests: Task 3, `scans in every shape`.
4. **Server and sticker sheet disagree on the string:**
   - a receipt dated late on the last day of a month, in India time;
   - an unknown token like `{foo}`.
   - Both sides use one shared function with the same result. Tests: Task 1, pure checks.
5. **A ready-printed sticker linked to the wrong colour or size, then linked again to the right one.** The second link is refused, naming where it already points, and nothing changes silently. Tests: Task 2, `link`.

---

### Task 1: One barcode builder, shared by the server and the sticker sheet

**Files:**
- Create: `packages/shared/src/buyerBarcode.ts`; modify `packages/shared/src/index.ts` (`export * from './buyerBarcode'`)
- Modify: `apps/web/src/components/inventory/buyerLabels.ts`: `buyerBarcode` re-exported from `@ld-erp/shared` (its callers stay unchanged)
- Test: `tools/check-buyer-barcodes.ts` (new; `--pure` needs no database)

**Interfaces:**
- Produces:
  - `buyerBarcode(pattern: string, p: { position: number; code: string; article: string; colour: string; mfd: Date }): string`. The same tokens as today (`{size}` padded to 2, `{sizecode}`, `{article}`, `{colour}`/`{color}`, `{yy}`, `{yyyy}`, `{mm}`); unknown tokens are left as typed. Year and month come from `mfd` in India time (UTC+5:30).
  - `normaliseBuyerBarcode(s: string): string`: trimmed, upper case, all whitespace removed.

**Steps:**

- [ ] **Step 0: Make the worktree runnable.** In `C:\Users\Admin\Desktop\LD ERP Barcodes P2` run `pnpm install --frozen-lockfile`, then `npx prisma generate` in `packages/database` with `DATABASE_URL` set to the test copy. Expected: "Generated Prisma Client".
- [ ] **Step 1: Write the failing pure checks** in `tools/check-buyer-barcodes.ts` (house style: `check(label, ok, got)`, totals, exit code):
  - `buyerBarcode('X{size}{article}-{colour}{yy}100', { position: 2, code: 'M', article: 'SH01', colour: 'BL', mfd: new Date('2026-12-10T06:00:00Z') })` → `'X02SH01-BL26100'`
  - the same with `mfd: new Date('2026-12-31T20:00:00Z')` (1 Jan 2027, 01:30 in India) → `'X02SH01-BL27100'`
  - `buyerBarcode('{sizecode}/{mm}/{yyyy}-{foo}', { position: 1, code: 'XL', article: '', colour: '', mfd: new Date('2026-12-10T06:00:00Z') })` → `'XL/12/2026-{foo}'`
  - `normaliseBuyerBarcode(' x02sh01-bl 26100 ')` → `'X02SH01-BL26100'`
- [ ] **Step 2: Run it to see it fail.** Run: `npx tsx tools/check-buyer-barcodes.ts --pure` from the repo root. Expected: import fails.
- [ ] **Step 3: Implement** both functions in `packages/shared/src/buyerBarcode.ts`, export them from the index, and re-export `buyerBarcode` from the web's `buyerLabels.ts` (remove its own copy).
- [ ] **Step 4: Run it to see it pass, and type-check `apps/web`.** Expected: all pass; `tsc` exit 0.
- [ ] **Step 5: Commit.** `git commit -m "Buyer stickers: one barcode builder for the server and the sticker sheet"`

### Task 2: The `buyer_barcodes` table, printing and linking

**Files:**
- Modify: `packages/database/prisma/schema.prisma`:
  - new enum `BuyerBarcodeSource { PRINTED SENT }`;
  - new model `BuyerBarcode` (below);
  - back-relations on `Customer`, `Item`, `Size`, `SalesOrderLine` and `User`.
- Create: `packages/database/prisma/migrations/20261223160000_buyer_barcodes/migration.sql`. It is made with `npx prisma migrate diff --from-schema-datamodel <the schema at 65176ccea, saved to the scratchpad> --to-schema-datamodel prisma/schema.prisma --script`, with a header comment added.
- Create: `apps/api/src/services/buyerBarcodes.service.ts`
- Modify: `apps/api/src/services/buyerLabels.service.ts`:
  - `orderOf` and `buyerLabelsOf` take `db: Prisma.TransactionClient | typeof prisma = prisma`;
  - each line gains `itemId`, and each size gains `barcodes: string[]`, the barcodes saved for this customer, item and size.
- Modify: `apps/api/src/routes/garments.routes.ts`: `POST /buyer-labels/:moId/print` (view permission, as printing is today) and `POST /buyer-labels/:moId/link` (edit permission).
- Modify: `MIGRATION-NOTES.md`
- Test: `tools/check-buyer-barcodes.ts` (database part: one transaction that always throws; test copy only)

**Interfaces:**
- Model:
  ```prisma
  model BuyerBarcode {
    id          String             @id @default(cuid())
    customerId  String
    customer    Customer           @relation(fields: [customerId], references: [id], onDelete: Cascade)
    /// As the scanner reads it: trimmed, capitals, no spaces.
    barcode     String
    itemId      String
    item        Item               @relation(fields: [itemId], references: [id], onDelete: Cascade)
    sizeId      String?
    size        Size?              @relation(fields: [sizeId], references: [id], onDelete: Cascade)
    source      BuyerBarcodeSource
    /// The order line it first came with.
    soLineId    String?
    soLine      SalesOrderLine?    @relation(fields: [soLineId], references: [id], onDelete: SetNull)
    createdById String?
    createdBy   User?              @relation("BuyerBarcodeCreatedBy", fields: [createdById], references: [id], onDelete: SetNull)
    createdAt   DateTime           @default(now())

    @@unique([customerId, barcode])
    @@index([barcode])
    @@index([itemId, sizeId])
    @@map("buyer_barcodes")
  }
  ```
- `registerBuyerBarcodes(tx: Prisma.TransactionClient, customerId: string, entries: Array<{ barcode: string; itemId: string; sizeId: string | null; soLineId: string | null }>, source: 'PRINTED' | 'SENT', userId: string | null): Promise<{ made: number; kept: number }>`
  - Barcodes are normalised first. A barcode already saved for the same item and size is kept; a new one gets a row.
  - Refused with 400 `BARCODE_CLASH`, saving nothing, when a barcode (already saved, or twice in this batch) would stand for a different item or size.
  - The message names both products, e.g. "X02SH01-26100 is already RAYMOND's barcode for SHI-002/BL size M; it can't also be SHI-002/WT size M."
  - For PRINTED, the message adds: "Add {colour} or {size} to the customer's barcode pattern, or give each line its colour code."
- `printBuyerBarcodes(tx, moId: string, counts: Array<{ soLineId: string; sizeId: string; n: number }>, userId: string | null): Promise<{ made: number; kept: number; barcodes: Array<{ soLineId: string; sizeId: string; barcode: string }> }>`
  - It builds each counted size's barcode from the saved sticker details: `buyerLabelsOf(moId, tx)` plus the shared `buyerBarcode`, with the same position, article, colour and mfd the sheet uses.
  - It registers them as PRINTED.
  - A line or size that isn't on the order is refused (`WRONG_LINE`).
- `linkBuyerBarcodes(tx, moId: string, links: Array<{ soLineId: string; sizeId: string | null; barcode: string }>, userId: string | null): Promise<{ made: number; kept: number }>`
  - It checks each line and size are the order's, then registers SENT.
  - An empty barcode is refused (`NO_BARCODE`).

**Steps:**

- [ ] **Step 1: Schema, then the migration from the offline diff.**
  - Run `npx prisma validate` (test copy address). Expected: valid.
  - The migration has only `CREATE TYPE`, `CREATE TABLE`, `CREATE INDEX` and `ADD CONSTRAINT` statements.
- [ ] **Step 2: Apply it to the test copy only** (`migrate status` shows only this migration pending, then `migrate deploy` and `prisma generate`). If anything else is pending, stop.
- [ ] **Step 3: Write the failing database checks** in the same tool. Inside the rolled-back transaction:
  - **Setup:**
    - an existing customer gets a label profile with pattern `X{size}{article}-{colour}{yy}100`;
    - a confirmed sales order (`prepareOrder`, as in `tools/check-tag-rule.ts`) has two lines of style TE-TS-2601, colours A and B, sizes S1 and S2, with line colour codes `A1` and `B1` saved in `labelInfo`;
    - an MO is made from it (`createMo` with `soId`).
  - **print:** counts for both lines and both sizes → `made` 4, and the four barcodes equal those built by hand from the pattern. Rows have source PRINTED and point at the right item and size.
  - **printing again:** the same counts → `made` 0, `kept` 4.
  - **clash on print:**
    - change the pattern to `X{size}{article}{yy}100` (no colour) → printing both lines is refused with `BARCODE_CLASH`;
    - the message names both items;
    - no rows are added.
  - **link:**
    - `RAY-889012345678` linked to line A, size S1 → a SENT row;
    - the same barcode linked to line B, size S1 → refused with `BARCODE_CLASH`, naming line A's item;
    - linked to line A, size S1 again → `made` 0.
  - **labels show saved barcodes:** `buyerLabelsOf(moId, tx)` lists `RAY-889012345678` under line A, size S1.
  - **Nothing kept:** the `buyer_barcodes` count is back to its start.
- [ ] **Step 4: Run it to see the new parts fail.** Run from `apps/api` with the test copy's address. Expected: FAILs, because the service is missing.
- [ ] **Step 5: Implement** the service, the `buyerLabelsOf` additions and the two routes (`z` bodies; audit-log both writes as the PATCH does).
- [ ] **Step 6: Run it to see it pass, and type-check `apps/api`.** Expected: all pass, exit 0.
- [ ] **Step 7: Add the MIGRATION-NOTES entry** ("NOT on live"; new table only, no existing row changes), then commit: `git commit -m "Buyer stickers: every customer barcode saved against our product, clashes refused"`

### Task 3: Scanning a customer's barcode

**Files:**
- Modify: `apps/api/src/services/sticker/lookup.ts`: add `'BUYER'` to `StickerKind`, a `buyerOf(db, r)`, and the fall-backs in `findSticker`/`anyOf`.
- Modify: `apps/api/src/routes/scan.routes.ts`: `KIND_WORDS.BUYER = 'Customer barcode'`.
- Modify: `apps/web/src/components/sticker/stickerTypes.ts`: `BUYER` in `StickerKind` and `KIND_WORD`.
- Modify: `apps/api/src/services/trace.service.ts`: `search()` also finds buyer barcodes.
- Test: `tools/check-buyer-barcodes.ts`

**Interfaces:**
- `buyerOf(db: Db, r: Resolved): Promise<Sticker | null>`
  - It looks up `normaliseBuyerBarcode(r.raw || r.code)` across customers, oldest first.
  - It returns `{ kind: 'BUYER', code: <barcode>, title: "<customer>'s barcode", status: 'Customer barcode', order: <its first order line's SO> }`.
  - Details: our item code and name, colour, size, how it came ("Printed by us" / "Their own sticker"), and "Also saved for n other customers" when there are others.
- The routing in `findSticker`; our own stickers are always asked first:
  - PACKAGE: `packageOf ?? buyerOf`;
  - RETAIL: `retailOf ?? buyerOf ?? anyOf`;
  - GARMENT: `garmentOf ?? anyOf`;
  - `anyOf` ends with `?? buyerOf`.
- `search()`: a query of 4+ characters also returns up to 5 buyer barcodes starting with it, as hits of kind `ITEM` (`id` = itemId, `title` = `<barcode> · <customer>`, `sub` = `<item code> · size <size>`). The web's existing ITEM target opens them.

**Steps:**

- [ ] **Step 1: Write the failing checks (scans in every shape).** In the rolled-back transaction, link these to line A, size S1:
  - `8901234567890` (13 digits);
  - `123456789` (9 digits);
  - `AB-RAY-123456` (piece-shaped);
  - `RAYMOND SH 01` (free text, saved as `RAYMONDSH01`).

  Then `findSticker(tx, x)` returns kind `BUYER` with line A's item code in its details, for each of:
  - each code as saved;
  - `ab-ray-123456` in small letters;
  - `raymond sh 01` with spaces.

  Plus two guards:
  - a package code `PK-0001` that exists still returns `PACKAGE`;
  - an unknown 13-digit code returns null.
- [ ] **Step 2: Run them to see them fail.** Expected: FAIL, because there is no BUYER kind yet.
- [ ] **Step 3: Implement** as under Interfaces.
- [ ] **Step 4: Run them to see them pass; re-run `tools/check-sticker-resolve.ts` and `tools/check-readable-garment-codes.ts`; type-check both apps.** Expected: all pass.
- [ ] **Step 5: Commit.** `git commit -m "Scanning: a customer's own barcode finds our product, in any shape"`

### Task 4: The screens: print checks, saved barcodes, and linking their stickers

**Files:**
- Modify: `apps/web/src/components/inventory/BuyerLabelsDialog.tsx`:
  - before the print tab opens, `POST /garments/buyer-labels/:moId/print` with the counts;
  - a refusal shows in the window, the tab closes, and nothing prints;
  - each size shows its saved barcodes;
  - a "Link their ready-printed stickers" button opens the new window.
- Modify: `apps/web/src/app/(print)/print/buyer-labels/page.tsx`: after loading, it posts the same counts. A refusal shows its message in place of the sheet, so a printed sheet is always a saved one.
- Modify: `apps/web/src/components/inventory/buyerLabels.ts`: `itemId` on lines, and `barcodes: string[]` on sizes.
- Create: `apps/web/src/components/inventory/LinkBuyerStickersDialog.tsx`:
  - FormFrame "Link their stickers · <MO>", with date, person and note at the top (house rule);
  - one row per line colour × size of the order, each with a "Scan one sticker" box (Enter moves to the next row);
  - its saved barcodes shown beside it;
  - Save sends the filled rows to `POST /garments/buyer-labels/:moId/link`. A refusal names the row.
- Test:
  - `tools/buyer-sticker-fixture.ts` (new; `make` / `remove`, test copy only). `make` creates a confirmed sales order for an existing customer, with one TE-TS-2601 colour line and two sizes, and a draft MO made from it. It writes the ids to a file; `remove` deletes exactly those rows and their buyer barcodes, and checks none are left.
  - `scratchpad/buyer-barcodes-check.mjs` (browser, 3354/5154).

**Steps:**

- [ ] **Step 1: Start test servers from this worktree** (copies of the Phase 1 test scripts with the folder changed to `LD ERP Barcodes P2`, ports 5154/3354, database `lderp_restore_thread_test`). Then run `tools/buyer-sticker-fixture.ts make`.
- [ ] **Step 2: Write the failing browser check.** On Garment Tags, the fixture's order → Buyer stickers:
  - **Print:** set the colour code, one sticker for each size, Print → the two barcodes are in `buyer_barcodes` (PRINTED), the print tab shows them, and the window lists them under their sizes;
  - **Clash:** set the pattern to one without `{size}` and print both sizes → the window shows the `BARCODE_CLASH` message, and no tab opens;
  - **Link:** Link their ready-printed stickers → scan `RAY-TEST-0001` into the first row → Save → a SENT row, shown in the window;
  - **Scan:** Inventory → Scan `ray-test-0001` → the customer-barcode card with the item and size;
  - **Track & Trace:** typing `RAY-TEST` lists it;
  - **Clean-up:** `tools/buyer-sticker-fixture.ts remove`.
- [ ] **Step 3: Run it to see it fail.** Expected: FAIL at Print, because nothing is saved.
- [ ] **Step 4: Implement** as listed under Files.
- [ ] **Step 5: Run it to see it pass; type-check both apps.** Expected: ALL PASS, and the fixture is removed.
- [ ] **Step 6: Commit.** `git commit -m "Buyer stickers: printing saves their barcodes; their ready-printed stickers linked by one scan"`

### Task 5: Hand-over

**Steps:**

- [ ] **Step 1: Run every check of this phase** (`check-buyer-barcodes`, `check-sticker-resolve`, `check-readable-garment-codes`, `check-tag-rule`, the browser check) on the test copy. Expected: all pass. Then stop the test servers.
- [ ] **Step 2: Ask the owner** whether to move their localhost to Phase 2:
  - it runs Phase 1 and Phase 2 together;
  - it adds the `buyer_barcodes` table to their local copy of live;
  - only with their yes: `migrate status`, then `migrate deploy` on `lderp_restore_live`, then restart 3352/5152 from this worktree.
- [ ] **Step 3: Tell the owner what to try.** Nothing is pushed until they say so; Phase 1 and Phase 2 can go out together.

---

## Self-review notes

- **Spec §7.5 coverage:**
  - a buyer barcode stands for a product: Task 2's unique rule and clash refusal;
  - printed ones saved: Tasks 2 and 4;
  - sent ones linked by one scan per colour and size: Tasks 2 and 4;
  - scanning shows our product, item, size and order: Task 3;
  - customer-owned goods are treated the same: the rows hang on the customer and the order line, whoever owns the stock.
- **Phase 3 hooks:** "Link customer stickers" inside Pack cartons (§8.2) reuses `linkBuyerBarcodes` and the new window. Counting by customer sticker belongs to cartons and challans (Phases 3–4).
- **Calls I made** (the owner can correct):
  - printing records its barcodes under view permission, as printing is allowed today;
  - linking needs edit;
  - the link window lives in the Buyer stickers window, not a new screen (house rule: one box shown only when needed);
  - a sticker sheet that can't be saved doesn't print.
- **Names used across tasks:**
  - shared: `buyerBarcode`, `normaliseBuyerBarcode`;
  - API: `registerBuyerBarcodes`, `printBuyerBarcodes`, `linkBuyerBarcodes`, `buyerOf`;
  - web: `LinkBuyerStickersDialog`.
