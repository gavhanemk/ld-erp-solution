# Barcodes Phase 1: Codes — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every style carries its In House Brand and a fixed product code, and every own-brand finished piece gets its final code (`VHA-SH-2701-BL-M-000123`). Our tags can only go on own-brand orders, and GS1 is gone from the screens.

**Architecture:**
- Two new columns on `styles`: `inHouseBrandId` and `productCode`.
- Pure code rules in `packages/shared/src/pieceCode.ts`, used by the API and the web app.
- The API wraps them with database lookups in `apps/api/src/lib/productCode.ts`.
- Tagging (`garment.service.ts`) builds codes from the style's saved product code and its in-house brand's code.
- One tag rule (`ownBrandOrder`, `applyTagRule`) is used wherever:
  - an order is made;
  - its brand or job work changes;
  - its tags are switched on or made.

**Tech Stack:** Express + Prisma 5 (PostgreSQL, schema `ld_erp`), Next.js web, pnpm workspace, `tsx` check scripts in `tools/`, Playwright scratchpad checks.

**Spec:** `docs/superpowers/specs/2026-12-23-barcode-labelling-packing-design.md` (§7.1, §7.2, §7.4, §11 and §15). The later phases each get their own plan, in this order:
- 2: customer barcodes (§7.5);
- 3: cartons and Pack cartons, with the six-digit carton code (§7.3, §8);
- 4: dispatch and the packing list (§9);
- 5: reports and Track & Trace (§12).

Phases 3 and 4 go out together, because a carton of tagged pieces can be dispatched only once Phase 4 is in.

## Global Constraints

- **Codes:** only our own; no GS1 numbers of any kind.
- **Piece code:** `<brand>-<product code>-<serial>`, for example `VHA-SH-2701-BL-M-000123`.
  - The serial comes from the existing counter `garment_code_seq`: six digits, growing past 999,999, never reused. Gaps after a failed save are allowed.
  - There is no month in the code.
- **Product code:** `<garment>-<style no>-<colour>-<size>`, for example `SH-2701-BL-M`.
  - Its style part is worked out once and kept on the style as `Style.productCode`. It is unique and never changes afterwards.
- **Brand:**
  - It is the code of the style's In House Brand, and never follows stock moves between brands.
  - Brand codes are 1–8 letters or digits (the Brands master's rule).
- **Our tags go only on own-brand orders:**
  - not job work, and no outside brand on the order;
  - own-brand pieces are tagged whether kept in stock or sold.
- **Migrations:**
  - additive only;
  - on live only with the owner's go-ahead (backup, then `migrate status`, then `migrate deploy`), before the merge;
  - this phase's backfill writes the two new columns on live style rows, and the go-ahead question must say so.
- **Data and testing:**
  - no other writes to live data;
  - tests run on the test copies only: `lderp_restore_thread_test`, or `lderp_demo` for a tool that runs only there;
  - browser checks use the test servers on 5154/3354;
  - never test on the owner's localhost (3352/5152, database `lderp_restore_live`) or on live.
- **Screens:** FormFrame windows, Save always enabled, plain English, no `dark:` style variants.
- **Git:** commit locally on `feat/barcode-labelling`. Push only when the owner says so in their own words. Never run `prisma format`.

## Review Focus

1. **A style code with no dash, spaces or odd characters** (an imported `RTAA00140`, `sh 2701/a`) must still give a clean, unique product code in capitals, using only A–Z, 0–9 and dashes. Tests: Task 1, `cleans odd style codes`.
2. **Two older styles whose codes lose their front part to the same product code** (`LDCM-ZZ-9901`, `VH-ZZ-9901`, `ZZ-9901`): the oldest gets the short form, a later one keeps its whole code, and failing that a `-2` is added. No two styles ever share a code, in the migration or in the app. Tests: Task 1, the `collision` cases (pure, the migration's own block, and new styles).
3. **The In House Brand:**
   - A style under one of our own brands carries that brand as its In House Brand, whatever was sent.
   - A style under an outside brand, with the box left empty, gets the default in-house brand.
   - An edit that doesn't send the field keeps the one the style had.
   - Tests: Task 1 `in-house brand rules`; Task 2's browser check.
4. **A scanned code shaped like a piece code that isn't one** (a customer roll's barcode `AB-SUPPLIER-123456`, or `ZZ-NOT-A-PIECE-123456` typed in) is still looked up the normal way. On the API and on the Scan and Track & Trace pages, it is never reported as "No garment". Tests: Task 3, `lookup falls back`, and its browser check.
5. **An order made customer-brand or job work after its pieces carry our tags** is refused, naming how many are tagged. This holds whether the change comes from the order's own edit or from its sales order's outside brand. Before any tag exists, the change switches its tags off by itself. Tests: Task 4, `changing an order's brand`.

---

### Task 1: In House Brand and product code on the style

**Files:**
- Modify: `packages/database/prisma/schema.prisma`
  - `model Style`: add the two columns, and name the existing brand relation.
  - `model Brand`: add both back-relations.
- Create: `packages/database/prisma/migrations/20261223130000_style_in_house_brand_product_code/migration.sql`
- Create: `packages/shared/src/pieceCode.ts`; modify `packages/shared/src/index.ts` (add `export * from './pieceCode'`)
- Create: `apps/api/src/lib/productCode.ts`
- Modify: `apps/api/src/lib/styleSave.ts` (`prepareStyleInput`, `createStyleRecord`, and `styleInclude`, which gets `inHouseBrand: { select: { id: true, name: true, code: true } }`)
- Modify: `apps/api/src/services/styleImport.service.ts` (the `tx.style.create` path near line 325)
- Modify: `apps/api/src/schemas/master.schemas.ts` (the style schema beside `brandId`, near line 419)
- Modify: `MIGRATION-NOTES.md` (a new entry at the top, in the existing format)
- Test: `tools/check-product-code.ts` (new)
  - `--pure` runs without a database.
  - Otherwise it runs inside one transaction that always throws. It refuses any database other than `lderp_restore_thread_test` or `lderp_demo`.

**Interfaces:**
- Produces, in `packages/shared/src/pieceCode.ts` (`@ld-erp/shared`; tools import it by that path):
  - `cleanCodePart(s: string | null | undefined): string`: upper case, only A–Z and 0–9.
  - `productCodeFor(styleCode: string, takeOff: readonly string[], taken: ReadonlySet<string>): string`
  - `COMPANY_STYLE_PREFIX = 'LDCM'`
- Produces, in `apps/api/src/lib/productCode.ts`, with `type Db = Prisma.TransactionClient | typeof prisma` as in `styleSave.ts`:
  - `ensureProductCode(tx: Prisma.TransactionClient, styleId: string): Promise<string>`: the saved code, or works one out, saves and returns it. It also fills styles made without one (seed data, older tools).
  - `resolveInHouseBrand(db: Db, data: { brandId?: string | null; inHouseBrandId?: string | null }, before?: { brandId?: string | null; inHouseBrandId?: string | null } | null): Promise<string>`: returns the brand id.
  - `defaultInHouseBrand(db: Db): Promise<{ id: string; code: string | null } | null>`: the brand marked default if it is in-house and active, else the oldest active in-house brand.
- Produces, in the schema:
  - `Style.inHouseBrandId String?`, with `inHouseBrand Brand? @relation("StyleInHouseBrand", fields: [inHouseBrandId], references: [id], onDelete: SetNull)` and `@@index([inHouseBrandId])`;
  - `Style.productCode String? @unique`;
  - the existing relation named `"StyleBrand"` on both sides (a Prisma name only, so no database change); `Brand.inHouseStyles Style[] @relation("StyleInHouseBrand")`.
  - The migration uses Prisma's own names: `styles_inHouseBrandId_fkey`, `styles_inHouseBrandId_idx`, `styles_productCode_key`.

**Steps:**

- [ ] **Step 1: Make the worktree runnable.** In `C:\Users\Admin\Desktop\LD ERP Barcodes` run `pnpm install --frozen-lockfile`.
  - Then, in `packages/database`, run `npx prisma generate` with `DATABASE_URL` set to the test copy.
  - Expected: "Generated Prisma Client". This folder's own `node_modules` is not the one port 5152 runs from, so no server needs stopping.

- [ ] **Step 2: Write the failing pure checks** in `tools/check-product-code.ts`, in the house style (`check(label, ok, got)`, PASS/FAIL lines, a total).
  - `productCodeFor('LDCM-SH-2701', ['LDCM'], new Set())` → `'SH-2701'`
  - `productCodeFor('LDCM-SHT-2601', ['LDCM'], new Set())` → `'SHT-2601'`
  - `productCodeFor('TE-TS-2601', ['LDCM', 'TE'], new Set())` → `'TS-2601'`
  - collision: `productCodeFor('VH-SH-2601', ['LDCM', 'VH'], new Set(['SH-2601']))` → `'VH-SH-2601'`
  - collision, both taken: `productCodeFor('VH-SH-2601', ['VH'], new Set(['SH-2601', 'VH-SH-2601']))` → `'VH-SH-2601-2'`
  - cleans odd style codes:
    - `productCodeFor('sh 2701/a', [], new Set())` → `'SH2701A'`
    - `productCodeFor('RTAA00140', ['LDCM'], new Set())` → `'RTAA00140'`
    - `productCodeFor('--LDCM--SH--2701-', ['LDCM'], new Set())` → `'SH-2701'`
  - `cleanCodePart(' 2xl ')` → `'2XL'`; `cleanCodePart(null)` → `''`

- [ ] **Step 3: Run it to see it fail.**
  - Run, from the repo root: `npx tsx tools/check-product-code.ts --pure`
  - Expected: it fails to import `productCodeFor`.

- [ ] **Step 4: Implement** the three in `packages/shared/src/pieceCode.ts`, and export them from the index. The algorithm, which the migration copies:
  1. Clean the code: upper case, spaces removed, only A–Z, 0–9 and `-`, runs of dashes made one, no dash at either end.
  2. If the code has a dash and its first part is in `takeOff` (compared in capitals), the candidate is the rest; otherwise it is the whole code.
  3. If the candidate is in `taken`, use the whole cleaned code instead.
  4. If that is taken too, add `-2`, `-3` and so on until it is free.

- [ ] **Step 5: Run it to see it pass.**
  - Run: `npx tsx tools/check-product-code.ts --pure`
  - Expected: every case passes, 0 failed.

- [ ] **Step 6: Edit the schema by hand** as set out under Interfaces. Run `npx prisma validate` with the test copy's address.
  - Expected: "The schema … is valid".

- [ ] **Step 7: Write the migration.**
  - `ALTER TABLE "styles" ADD COLUMN IF NOT EXISTS "inHouseBrandId" TEXT`, and `… "productCode" TEXT`.
  - The foreign key to `brands(id)` `ON DELETE SET NULL ON UPDATE CASCADE`.
  - The index.
  - Then the two backfills, below.
  - Then `CREATE UNIQUE INDEX "styles_productCode_key" ON "styles"("productCode")`.
  - The product-code block sits between the two marker comments, so the check in Step 9 can run it again.

```sql
-- The style's In House Brand: its own brand where that is in-house, else the default in-house brand.
UPDATE "styles" s SET "inHouseBrandId" = s."brandId"
FROM "brands" b WHERE b.id = s."brandId" AND b.type <> 'CUSTOM' AND s."inHouseBrandId" IS NULL;
UPDATE "styles" s SET "inHouseBrandId" = (
  SELECT id FROM "brands" WHERE type <> 'CUSTOM' AND "isActive" ORDER BY "isDefault" DESC, "createdAt", id LIMIT 1)
WHERE s."inHouseBrandId" IS NULL;

-- product-code-backfill:start
-- The style part of the product code, made the same way as productCodeFor (packages/shared/src/pieceCode.ts),
-- oldest style first, so the earlier style keeps the short form.
DO $$
DECLARE
  st record;
  whole text;
  cand text;
  n int;
  take_off text[] := ARRAY(SELECT 'LDCM' UNION SELECT upper(code) FROM "brands" WHERE code IS NOT NULL);
BEGIN
  FOR st IN SELECT id, code FROM "styles" WHERE "productCode" IS NULL ORDER BY "createdAt", id LOOP
    whole := trim(both '-' from regexp_replace(regexp_replace(upper(regexp_replace(st.code, '\s+', '', 'g')), '[^A-Z0-9-]', '', 'g'), '-+', '-', 'g'));
    cand := CASE WHEN position('-' in whole) > 0 AND split_part(whole, '-', 1) = ANY (take_off)
                 THEN substring(whole from position('-' in whole) + 1) ELSE whole END;
    IF EXISTS (SELECT 1 FROM "styles" WHERE "productCode" = cand) THEN cand := whole; END IF;
    n := 2;
    WHILE EXISTS (SELECT 1 FROM "styles" WHERE "productCode" = cand) LOOP
      cand := whole || '-' || n;
      n := n + 1;
    END LOOP;
    UPDATE "styles" SET "productCode" = cand WHERE id = st.id;
  END LOOP;
END $$;
-- product-code-backfill:end
```

- [ ] **Step 8: Apply it to the test copy only.**
  - In `packages/database`, with `DATABASE_URL`/`DIRECT_URL` set to `lderp_restore_thread_test`, run `npx prisma migrate status`.
  - Expected: only `20261223130000_style_in_house_brand_product_code` is pending. If anything else is, stop and report.
  - Then run `npx prisma migrate deploy`, then `npx prisma generate`.
  - Expected: "All migrations have been successfully applied".

- [ ] **Step 9: Write the failing database checks** in the same tool.
  - **After the migration:**
    - every style has `inHouseBrandId` pointing to a brand whose type is not `CUSTOM`;
    - `productCode` is non-null and unique;
    - on the test copy, `LDCM-SHT-2601` → `SHT-2601` and `TE-TS-2601` → `TS-2601`. Both are under outside brands (RAYMOND, Test), so both get the default, LD Cotton Mills.
  - **Collision, the migration's own block:**
    - create four styles with no product code, oldest first: `LDCM-ZZ-9901`, `VH-ZZ-9901`, `TE-ZZ-9901` and `ZZ-9901`;
    - run the block between the markers, read from the migration file, with `$executeRawUnsafe`;
    - expect `ZZ-9901`, `VH-ZZ-9901`, `TE-ZZ-9901` and `ZZ-9901-2`.
  - **In-house brand rules** (`resolveInHouseBrand`):
    - Brand RAYMOND (outside), nothing sent → LD Cotton Mills (the default);
    - Brand VHAGAR, nothing sent → VHAGAR;
    - Brand VHAGAR, LD Cotton Mills sent → VHAGAR (the Brand wins);
    - Brand RAYMOND, VHAGAR sent → VHAGAR;
    - Brand RAYMOND, RAYMOND sent → refused with `NOT_IN_HOUSE`;
    - an edit, before `{ brandId: RAYMOND, inHouseBrandId: VHAGAR }`: nothing sent → VHAGAR (kept); `inHouseBrandId: null` sent → LD Cotton Mills.
  - **New styles:**
    - a style made by `createStyleRecord` gets a product code at once, with its front part taken off;
    - a second style made with code `VH-` + the first one's product code keeps its whole code.
  - **Fixed for life:** calling `ensureProductCode` twice returns the same value.

- [ ] **Step 10: Run it to see the new parts fail.**
  - Run, from `apps/api`: `DATABASE_URL=…lderp_restore_thread_test… DIRECT_URL=… npx tsx ../../tools/check-product-code.ts`
  - Expected: the after-migration and migration-block checks pass; the in-house-brand and new-style checks fail.

- [ ] **Step 11: Implement.**
  - **`resolveInHouseBrand` rules, in order:**
    1. the style's Brand (`data.brandId`, else `before.brandId`) is in-house (type not `CUSTOM`) → that brand;
    2. `data.inHouseBrandId` has a value → it must be in-house, else 400 `NOT_IN_HOUSE`: "<name> is an outside brand. Pick one of our own brands." → it;
    3. `data.inHouseBrandId` not sent (`undefined`) and `before.inHouseBrandId` → keep it;
    4. else `defaultInHouseBrand`; with none, 400 `NO_IN_HOUSE_BRAND`: "Add one of our own brands in Masters → In House Brands first."
  - **`ensureProductCode`:**
    1. take `pg_advisory_xact_lock(hashtext('style-product-code'))` first, so two saves never take one code;
    2. then read the style, and return its code if it has one;
    3. else work it out with `productCodeFor`:
       - `takeOff` is `COMPANY_STYLE_PREFIX` plus every brand's code;
       - `taken` is the other styles' codes that could clash (those starting with the short form or with the whole code);
    4. save it.
  - **Callers:**
    - `prepareStyleInput` sets `inHouseBrandId` from `resolveInHouseBrand(db, data, before)` on both of its return paths;
    - `createStyleRecord` calls `ensureProductCode(tx, created.id)` after the create;
    - `styleImport.service.ts` does both for each style it creates;
    - the style schema takes `inHouseBrandId: z.string().optional().nullable()`. An empty string counts as none.

- [ ] **Step 12: Run it to see it pass, and type-check.**
  - Run the tool again. Expected: all pass, and "Nothing kept".
  - Then run `npx tsc --noEmit -p .` in `apps/api` and in `apps/web`. Expected: exit 0.

- [ ] **Step 13: Add the MIGRATION-NOTES entry, then commit.**
  - The entry: what it changes, that the backfills write `styles.inHouseBrandId` and `styles.productCode` on every existing style, "NOT on live", and the to-do.
  - Commit the schema, the migration, `packages/shared/src/pieceCode.ts`, the index, `apps/api/src/lib/productCode.ts`, `styleSave.ts`, `styleImport.service.ts`, `master.schemas.ts`, `MIGRATION-NOTES.md` and the tool:
  - `git commit -m "Styles: an In House Brand and a fixed product code on every style"`

### Task 2: In House Brand on the style form and the Styles list

**Files:**
- Modify: `apps/web/src/components/masters/styleFormFields.ts`: a new field right after `brandId`.
- Modify: `apps/web/src/app/(dashboard)/masters/styles/page.tsx`: the `Style` type and the Brand column.
- Modify: `apps/api/src/routes/master.routes.ts`: the styles list and detail include `inHouseBrand` as `styleInclude` does (find where `brand` is included for styles).
- Test: `scratchpad/style-in-house-brand-check.mjs` (browser, test servers only)

**Interfaces:**
- Consumes: Task 1's column and `resolveInHouseBrand` (the Brand wins when in-house; empty means the default).
- Produces: the style rows' `inHouseBrand { id, name, code } | null`.

**Steps:**

- [ ] **Step 1: Start the test servers from this worktree.**
  - Copy the scratchpad's `start-thread-api.ps1` and `start-test-web.ps1` to `start-barcodes-api.ps1` and `start-barcodes-web.ps1`. Change three things: the folder `LD ERP Barcodes`, the ports 5154 (API) and 3354 (web, with `FRONTEND_URL` to match), and the web's API address, which goes to port 5154.
  - The database stays `lderp_restore_thread_test`, with the same throwaway secrets from `qt-secrets.txt`.
  - Start both. Expected: `curl http://localhost:5154/api/masters/routings` gives 401, and `http://localhost:3354/login` gives 200.

- [ ] **Step 2: Write the failing browser check**, in the shape of `scratchpad/mrp-by-size-check.mjs` (signed-in session from `qt-secrets.txt`, port 3354). It cleans up only the styles it made.
  - **Outside brand:** Brand RAYMOND shows an "In House Brand" box whose options are exactly the in-house brands (LD Cotton Mills, VHAGAR).
    - Left empty and saved → stored with In House Brand LD Cotton Mills, and a product code.
    - VHAGAR picked → stored with VHAGAR.
  - **Own brand:** Brand VHAGAR shows no In House Brand box; saved → stored with VHAGAR.
  - **List:** the Styles row of the first RAYMOND style shows "In-house: LD Cotton Mills" under the brand name.
  - **Clean-up:** delete the styles this run made.

- [ ] **Step 3: Run it to see it fail.** Run: `node scratchpad/style-in-house-brand-check.mjs`. Expected: FAIL on the missing box.

- [ ] **Step 4: Implement.**
  - **The field:** `{ name: 'inHouseBrandId', label: 'In House Brand', type: 'select', section: 'Style', optionsFrom: { resource: 'brands', params: { type: 'LD_COTTON_MILLS,VHAGAR' } }, noneLabel: 'The default in-house brand', showIf: (v, rows) => rows.brandId?.find((b) => b.id === v.brandId)?.type === 'CUSTOM', help: "A style under a customer's brand still belongs to one of ours: its pieces' codes start with that brand's code (LDCM, VHA)." }`
  - **The list:** in the Brand cell, a second muted line "In-house: <name>" when `inHouseBrand` differs from `brand`. Keep the 1366 px fit: check it with `scratchpad/styles-fit-check.mjs` pointed at port 3354.

- [ ] **Step 5: Run the checks to see them pass.**
  - Run the browser check. Expected: ALL PASS, with the clean-up line.
  - Run the fit check. Expected: FITS at 1366 and at 1536.

- [ ] **Step 6: Commit.** `git commit -m "Styles: In House Brand on the style form and list"`

### Task 3: The piece code in its final form

**Files:**
- Modify: `packages/shared/src/pieceCode.ts`: add `PIECE_CODE` and `pieceCodeStem`.
- Modify: `apps/api/src/services/garment.service.ts`: `codeStem`/`readableGarmentCodes` and `READABLE_GARMENT`.
- Modify: `apps/api/src/services/sticker/resolve.ts` and `apps/api/src/services/sticker/lookup.ts` (`findSticker`).
- Modify: `apps/api/src/services/trace.service.ts`: the readable-prefix line in `search`.
- Modify: `apps/web/src/components/packages/GarmentCard.tsx`: `looksLikeGarment`.
- Modify: `apps/web/src/app/(dashboard)/inventory/scan/page.tsx`: the garment branch, near line 106.
- Modify: `apps/web/src/app/(dashboard)/inventory/trace/page.tsx`: `onCode`, near line 203.
- Test: `tools/check-product-code.ts` (pure part), `tools/check-sticker-resolve.ts`, `tools/check-readable-garment-codes.ts`, and `scratchpad/piece-code-scan-check.mjs` (browser, test servers only)

**Interfaces:**
- Consumes: `cleanCodePart`, `COMPANY_STYLE_PREFIX`, `ensureProductCode` and `defaultInHouseBrand` (Task 1); `Style.inHouseBrand` (Task 1).
- Produces:
  - `PIECE_CODE: RegExp = /^[A-Z0-9]{1,8}-[A-Z0-9][A-Z0-9-]*-\d{6,}$/`: a brand code of 1–8 letters or digits, the product code, and six or more digits at the end;
  - `pieceCodeStem(p: { brandCode: string; productCode: string; colourCode: string | null; sizeCode: string | null }): string`, which joins the non-empty parts with `-`;
  - `READABLE_GARMENT` stays exported from `garment.service.ts`, now equal to `PIECE_CODE`, for its existing importers.

**Steps:**

- [ ] **Step 1: Write the failing checks.**
  - **Pure, in `check-product-code.ts --pure`:**
    - `pieceCodeStem({ brandCode: 'VHA', productCode: 'SH-2701', colourCode: 'BL', sizeCode: 'M' })` → `'VHA-SH-2701-BL-M'`
    - with `colourCode: null` → `'VHA-SH-2701-M'`; with `sizeCode: null` → `'VHA-SH-2701-BL'`
    - `PIECE_CODE` takes `VHA-SH-2701-BL-M-000123` and `V2-SH-2701-BL-M-1234567`.
    - `PIECE_CODE` refuses each of these:
      - `CT-000045`, `PK-000123`;
      - `JWLOT-2627-00001`, `OPLOT-2627-00001-01`;
      - `LDCM-MO-2627-0001-B001`;
      - `P015-G042-L001-01-03-26-27`;
      - `LDCM-SH-2701`.
  - **In `check-sticker-resolve.ts`:**
    - shape GARMENT:
      - `VHA-SH-2701-BL-M-000123` as is;
      - `ldcm-sh-2701-bl-2xl-000012` as `LDCM-SH-2701-BL-2XL-000012`;
      - `${ADDRESS}/s/LDCM-TS-2601-WT-M-000001`, from its QR link;
    - shape CARTON: `CT-000045`;
    - shape PACKAGE: `PK-000123`;
    - shape ANY: `JWLOT-2627-00001`, `OPLOT-2627-00001-01`, `LDCM-MO-2627-0001-B001` and `LDCM-SH-2701`.
  - **In `check-readable-garment-codes.ts`,** rewrite the format checks:
    - 1b: every code reads `LDCM-TS-2601-<colour code>-<size code>-<6 digits>`, with no month in it. The test style's In House Brand is LD Cotton Mills, LDCM.
    - 1c: every code starts with `LDCM-TS-2601-`.
    - 3: a piece received in December gets the next serial on the same stem.
    - "Nothing kept": the garments count is back to what it was at the start.
  - **In `check-readable-garment-codes.ts`,** add:
    - after setting the style's `inHouseBrandId` to VHAGAR inside the transaction, new codes start `VH-TS-2601-`;
    - lookup falls back: a stock package made in the transaction with barcode `AB-SUPPLIER-123456` is found by `findSticker(tx, 'AB-SUPPLIER-123456')` as kind PACKAGE.
  - **Browser, `scratchpad/piece-code-scan-check.mjs` on 3354:**
    - Inventory → Scan, with `ZZ-NOT-A-PIECE-123456` entered: the package lookup's own not-found message is shown, not "No garment with the code".
    - Track & Trace, with the same code: the search runs and says nothing was found. No piece view opens.

- [ ] **Step 2: Run them to see them fail.**
  - Run `npx tsx tools/check-product-code.ts --pure` and `npx tsx tools/check-sticker-resolve.ts` from the repo root.
  - Run `check-readable-garment-codes.ts` from `apps/api` against the test copy, then the browser check.
  - Expected: FAILs on the new format and on the fallbacks.

- [ ] **Step 3: Implement.**
  - **Tagging** (`readableGarmentCodes`), for each item's style:
    - product code: `ensureProductCode`;
    - brand code: the style's in-house brand's `code`, else `defaultInHouseBrand`'s, else `COMPANY_STYLE_PREFIX`;
    - colour code: as today (the Colours master, then the item-code suffix, then the first three letters), through `cleanCodePart`;
    - size code: through `cleanCodePart`;
    - the code: `pieceCodeStem` plus the six-digit serial, as today.
  - **Scanner:** `resolve.ts` tests `PIECE_CODE`. `findSticker` returns `garmentOf(...)` for the GARMENT shape, falling back to the ANY chain (bundle, lay, wash lot, document, package) when no garment has the code.
  - **Search:** in `trace.service.ts` the readable test becomes `/^[A-Z0-9]{1,8}-[A-Z0-9-]{3,}$/`.
  - **Web:**
    - `looksLikeGarment` returns `PIECE_CODE.test(tidy)`.
    - On the Scan page, a 404 from `/garments/scan/:code` falls through to the package lookup, as for any other code.
    - On Track & Trace, a piece-shaped code opens the piece only when `/trace/garment/:code` finds one; otherwise it is searched like any other code.

- [ ] **Step 4: Run them to see them pass, and type-check both apps.** Expected: ALL PASS, and exit 0.

- [ ] **Step 5: Commit.** `git commit -m "Piece codes: brand from the style, its product code, and one serial"`

### Task 4: Our tags only on own-brand orders

**Files:**
- Modify: `apps/api/src/services/garment.service.ts`:
  - export `ownBrandOrder`, `setTagGarments` and `applyTagRule`;
  - `generateGarments` refuses a non-own-brand order.
- Modify: `apps/api/src/routes/garments.routes.ts`:
  - `PATCH /orders/:moId` calls `setTagGarments`;
  - the orders list and detail rows gain `ownBrand`.
- Modify: `apps/api/src/routes/production.routes.ts`:
  - `createMo` sets `tagGarments`;
  - the order edit calls `applyTagRule` after its `tx.manufacturingOrder.update`, near line 1093.
- Modify: `apps/api/src/routes/sales.routes.ts`: the sales order edit, near line 1387, where its manufacturing orders take the new outside brand.
- Modify: `apps/web/src/app/(dashboard)/inventory/garment-tags/page.tsx`: the switch is locked off for a non-own-brand order, with its reason.
- Test: `tools/check-tag-rule.ts` (new; rolled back, test copies only).
  - Also re-run `tools/check-garment-tag-transfers.ts` and `tools/check-sticker-tracking.ts` on `lderp_demo`, the only copy they run on.
  - Update those two only where they expect job-work pieces to be tagged: they now expect `NOT_OWN_BRAND`.

**Interfaces:**
- Produces:
  - `ownBrandOrder(mo: { isJobWork: boolean; outsideBrandId: string | null }): boolean`: no job work and no outside brand. `MO.isJobWork` already carries its sales order's job work (`createMo`).
  - `setTagGarments(tx: Prisma.TransactionClient, moId: string, on: boolean): Promise<{ moNumber: string; tagGarments: boolean }>`
  - `applyTagRule(tx: Prisma.TransactionClient, moId: string, wasOwn: boolean): Promise<void>`. It compares the order as it is now with `wasOwn`:
    - an order no longer own-brand, with tagged pieces → refused `ALREADY_TAGGED`;
    - one no longer own-brand, with no tags → tags off;
    - one newly own-brand → tags on.
  - Order rows on Garment Tags: `ownBrand: boolean`.
- Refusals, with these exact messages:
  - `NOT_OWN_BRAND` (400): "<MO> is made under a customer's brand or from the customer's material, so its pieces carry the customer's stickers, not our tags."
  - `ALREADY_TAGGED` (409): "<n> pieces of <MO> already carry our tags, so it cannot be made a customer-brand or job-work order." For switching tags off on a tagged order, keep today's `ALREADY_TAGGED` message.
- Garment Tags page, beside a locked switch: "Customer's brand or job work: the customer's stickers, not our tags."
- Today, switching tags on only lets tags be made. They are still made by pressing Generate on Garment Tags, so on-by-default makes nothing happen by itself. Tagging job-work pieces (`jobWorkFor` in `generateGarments`) is refused from now on.

**Steps:**

- [ ] **Step 1: Write the failing checks** in `tools/check-tag-rule.ts`, rolled back, on the test copy. Orders are made with `createMo`, and pieces as in `tools/check-readable-garment-codes.ts`:
  - a direct STOCK order → `tagGarments` true;
  - a direct CUSTOMER job-work order → false;
    - `setTagGarments(…, true)` on it → `NOT_OWN_BRAND`;
    - `generateGarments` on it → `NOT_OWN_BRAND`, refused before any receipt is read;
  - an order with an outside brand → false;
  - changing an order's brand:
    - an own-brand order with no tags, given an outside brand, then `applyTagRule(tx, id, true)` → tags off;
    - the same with one tagged piece → `ALREADY_TAGGED`, naming 1 piece;
    - an outside-brand order with the outside brand cleared, then `applyTagRule(tx, id, false)` → tags on.

- [ ] **Step 2: Run it to see it fail.** Expected: FAIL.

- [ ] **Step 3: Implement** as under Interfaces, and wire it in:
  - `createMo`: `tagGarments: ownBrandOrder({ isJobWork, outsideBrandId })`;
  - the order edit: `applyTagRule(tx, before.id, ownBrandOrder(before))`;
  - the sales order edit:
    - before its `updateMany`, list the orders it will change;
    - after it, call `applyTagRule(tx, mo.id, ownBrandOrder(mo as it was))` for each;
  - `PATCH /garments/orders/:moId`: `setTagGarments`;
  - `generateGarments`: select `outsideBrandId`, and refuse with `NOT_OWN_BRAND` right after loading the order;
  - Garment Tags: `ownBrand` on the rows, and the locked switch with its reason.

- [ ] **Step 4: Run every affected check, and type-check.**
  - Apply the Task 1 migration to `lderp_demo` the same way as Task 1 Step 8 (status first, and stop if anything else is pending).
  - Run `check-tag-rule.ts` and `check-readable-garment-codes.ts` on the test copy.
  - Run `check-garment-tag-transfers.ts` and `check-sticker-tracking.ts` on `lderp_demo`.
  - Type-check both apps.
  - Expected: ALL PASS, and exit 0.

- [ ] **Step 5: Commit.** `git commit -m "Garment tags: our tags only on own-brand orders"`

### Task 5: GS1 leaves the screens

**Files:**
- Modify: `apps/web/src/app/(dashboard)/settings/company/page.tsx`:
  - remove the `StoreBarcodes` component and where it is used;
  - remove the "GS1 company prefix" field, and `'gs1Prefix'` from the keys the form sends;
  - the Retail labels card keeps Country of origin and Customer care, with its description changed to "What a garment's shop tag prints from the company."
- Modify: `apps/web/src/components/masters/StyleBarcodesDialog.tsx`:
  - remove every `prefix`/`ean`/`store` use: the 13-digit column, "Give barcodes", the "Barcodes given" figure and the GS1 sentence;
  - size MRP stays.
- Modify: `apps/web/src/app/(print)/print/garments/page.tsx`:
  - `RetailTag` always shows the piece code with the 14 mm QR, and the `Ean13` import goes if unused;
  - `RetailGaps` reports missing MRP only;
  - the `gs1` field goes.
- Modify: `apps/api/src/routes/garments.routes.ts`: in `/labels`, size MRP is always read as it stands from `retailBarcode` rows. There is no `barcodesFor` call and no `gs1` in the response.
- Modify: `apps/api/src/routes/retail.routes.ts`:
  - `GET /styles/:styleId/barcodes` drops `prefix`, `ean` and `store`;
  - remove `POST /styles/:styleId/barcodes/assign`, `GET /store-barcodes` and `POST /store-barcodes/to-gs1`;
  - `PATCH /barcodes` saves a size's MRP only: `ean` leaves `editSchema`.
- Modify: `apps/api/src/services/barcode.service.ts`:
  - remove `storeToGs1`, and the GS1 branch of `barcodesFor`;
  - a size's row still gets its hidden store number, because the column is required;
  - update the header comment.
- Test: `scratchpad/gs1-gone-check.mjs` (browser and API, test servers only)

**Interfaces:**
- Consumes: nothing new.
- Produces: no response carries `gs1`, `prefix` or `ean` any more.

**Steps:**

- [ ] **Step 1: Write the failing check:**
  - Settings → Company has no "GS1" text;
  - MRP by size on TE-TS-2601 has no "13-digit", "EAN" or "Give barcodes";
  - `GET /api/retail/styles/<its id>/barcodes` has no `prefix`, and no row has `ean`;
  - a size's MRP saved in the window shows again after reopening;
  - `POST /api/retail/store-barcodes/to-gs1` answers 404;
  - clean-up: put back the MRP it changed.

- [ ] **Step 2: Run it to see it fail.** Expected: FAIL on the GS1 text.

- [ ] **Step 3: Implement** as listed under Files.

- [ ] **Step 4: Run it to see it pass; type-check both apps; re-run `scratchpad/mrp-by-size-check.mjs` against 3354.** Expected: ALL PASS.

- [ ] **Step 5: Commit.** `git commit -m "Barcodes: GS1 taken off the screens; our own codes only"`

### Task 6: Hand over for the owner's localhost test

**Files:**
- Modify: the Claude Doc "Finished goods codes and barcodes" (https://claude.ai/artifact/QPq1BE9w1q3vjXfNGCh27F):
  - "Reading a code" gets the new format `LDCM-SH-2701-BL-M-000123`, with brand, garment, style, colour, size and serial, and no month;
  - "How MRP works" mentions no GS1;
  - edit through the Claude Docs connector: read it first, change only those blocks.
- Scratchpad: start scripts for the owner's localhost from this worktree, the same as `start-live-copy-api.ps1` and `start-bom-web.ps1` with the folder changed.

**Steps:**

- [ ] **Step 1: Run every check of this phase once more on the test copies.**
  - `check-product-code`, `check-sticker-resolve`, `check-readable-garment-codes`, `check-tag-rule`, and the browser checks of Tasks 2, 3 and 5.
  - Expected: all pass.

- [ ] **Step 2: Ask the owner before touching their localhost.**
  - Ask: "Shall I move your localhost (3352) to the barcode work? It adds this phase's two columns to your local copy of live."
  - Nothing happens without their yes.

- [ ] **Step 3: With that yes, apply the migration to their local copy.**
  - `lderp_restore_live` (local) only: `migrate status`, which shows only this phase's migration pending, then `migrate deploy`.
  - Expected: applied.

- [ ] **Step 4: With the same yes, move the owner's localhost.**
  - Stop 5152 and 3352 by port, then start them from `LD ERP Barcodes` with the same ports and database.
  - Expected: 5152 answers 401, and 3352 answers 200 on `/login`.

- [ ] **Step 5: Update the guide doc**, and tell the owner what to try:
  - a new style under a customer's brand, with its In House Brand;
  - tagging an own-brand order's pieces, to see the new codes;
  - a job-work order's tags refused.
  - Nothing is pushed: the owner says when.

---

## Self-review notes

- **Spec coverage, this phase:**
  - §7.1 product code: Task 1, and Task 3 for colour and size;
  - §7.2 piece code and its shape check: Task 3; who gets tags and the switch: Task 4;
  - §7.4 In House Brand: Tasks 1–2;
  - §10 piece tags: the code they already print and scan (QR, plus a straight barcode where chosen) is now the new code; the shop tag's EAN area goes in Task 5;
  - §11 GS1: Task 5;
  - §15 decisions: Tasks 3–4;
  - §7.3 carton code: Phase 3. §7.5, §8, §9, §12 and the rest of §10: Phases 2–5.
- **Corrections to the spec:**
  - The shape check allows brand codes of 1–8 letters or digits, as the Brands master does. The spec said 2–6; §7.2 is updated to match.
  - A style under one of our own brands takes that brand as its In House Brand. The box shows only for outside brands, so a mismatch can't be entered.
- **Names used across tasks:**
  - shared: `cleanCodePart`, `productCodeFor`, `COMPANY_STYLE_PREFIX`, `PIECE_CODE`, `pieceCodeStem`;
  - API lib: `ensureProductCode`, `resolveInHouseBrand`, `defaultInHouseBrand`;
  - `garment.service`: `ownBrandOrder`, `setTagGarments`, `applyTagRule`.
