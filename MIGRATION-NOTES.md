# Database changes — running notes

One entry per migration that is not yet merged into `main`, so anybody pulling
knows what happened to the database and what they have to do about it.

Delete an entry once its branch is merged and everybody has pulled.

---

## 1 Jan 2027 — Job Work redesign and the delivery challan (11 migrations)

**Migrations** (after `20261229190000_issue_pick_list_result`):
`20261230120000_bom_cost_line_job_worker`, `20261230140000_mo_how_made`, `20261231090000_mo_outside_processes`,
`20261231120000_mo_job_work_scope`, `20261231150000_job_work_garments_back`, `20261231170000_so_line_job_work`,
`20261231190000_job_work_out_pick_lists`, `20261231200000_material_source`, `20261231220000_job_work_settle`,
`20261231230000_cutting_at_job_worker`, `20270101100000_job_work_challan_scan_record`.
**Branch:** `deploy/job-work-and-issue-rules` (PR #259; it holds #257 and #258).

**What it changes:** additive; no existing row changes.
- New tables `mo_outside_processes` and `job_work_pieces_lines`.
- New enums `MOMakeMode`, `MoJobWorkScope` and `MaterialSource`, and a new `WipEventType` value, `JOB_WORK_IN`.
- New columns, each optional or with a default, on: BOM cost lines, MOs and MO steps, SO lines, sales orders,
  job work orders, returns, return lines, charges and proposals, customer material returns, cutting orders,
  and job work challan rolls and lines (`scanned`, `manualReason`).
- `issue_pick_lists.mrId` is now optional: a pick list can belong to an MO's Job Work Out instead.

**On live:** applied on 1 Jan 2027, 10:40 IST, with `migrate deploy`, before the PR merged, with approval for live.
A backup of the `ld_erp` schema was taken first (10:40 IST, all 233 tables). Live API health was OK after.
Test copy `lderp_demo`: applied.

**To do after:** `git pull`, `pnpm install`, `pnpm db:generate` (stop the API first).

---

## 24 Dec 2026 — Packing lists

**Migration:** `20261224100000_packing_lists` (after `20261223180000_carton_packing`, below)
**Branch:** `feat/barcode-packing-list` (on top of `feat/barcode-cartons`)

**What it changes:** additive; no existing row changes.
- New table `packing_lists` (enum `PackingListStatus`: ISSUED, CANCELLED): one a dispatched challan with cartons,
  with its own PL number and the list as issued (a snapshot); a cancelled list keeps its number.
- `fg_cartons.loadedAt`: when a carton was loaded on its challan (its place on the list).
- A `PL` number series (PL-2627-0001…) for every company that has none.

**On live:** not applied. It goes on live with `20261223180000_carton_packing`, in the same `migrate deploy`, before
the PR is merged, only when the owner says so. Test copy `lderp_restore_thread_test`: applied.

**To do after:** nothing.

---

## 23 Dec 2026 — Cartons packed at the Packing step

**Migration:** `20261223180000_carton_packing` (after `20261223170000_buyer_barcodes_prefix_index`, below)
**Branch:** `feat/barcode-cartons` (on top of `feat/barcode-customer-barcodes`)

**What it changes:** additive; no existing row changes.
- `FgCartonStatus` gains `OPEN` (some pieces taken out) and `EMPTY` (all taken out).
- `fg_cartons`: `moId`, `fgReceiptId` (unique), `packedAtStep`, `grossKg`, `netKg`, `ownership` (default OWNED),
  `ownerCustomerId`.
- `fg_carton_lines.outQty` (default 0): pieces taken out; inside = qty − outQty.
- New table `fg_carton_moves` (enum `FgCartonMoveKind`: TAKE_OUT, MOVE).
- `garments.cartonId`: the carton a tag is sealed in.

**On live:** not applied. It goes on live with Phase 4's migration, before the PR is merged (backup, `migrate status`,
`migrate deploy`), only when the owner says so. Test copy `lderp_restore_thread_test`: applied.

**To do after:** nothing. Existing cartons keep their CT-0001 codes and scan as before; new ones get six digits.

---

## 23 Dec 2026 — Customers' barcodes found by their start

**Migration:** `20261223170000_buyer_barcodes_prefix_index` (after `20261223160000_buyer_barcodes`, below)
**Branch:** `feat/barcode-customer-barcodes`

**What it changes:** one index rebuilt; no table or row changes. `buyer_barcodes_barcode_idx` is dropped and made
again with `text_pattern_ops`, so Track & Trace's "starts with" search for a customer's barcode uses it whatever the
database's sorting. Same name, same column.

**On live:** not applied. It goes on live with `20261223160000`, in the same `migrate deploy`, only when the owner says
so. The table is new and empty on live, so it is instant. Test copy `lderp_restore_thread_test`: applied.

**To do after:** nothing.

---

## 23 Dec 2026 — Customers' own barcodes saved

**Migration:** `20261223160000_buyer_barcodes` (after `20261223130000_style_in_house_brand_product_code`, below)
**Branch:** `feat/barcode-customer-barcodes` (on top of `feat/barcode-labelling`)

**What it changes:** a new table only; no existing table or row changes.
- `buyer_barcodes` (enum `BuyerBarcodeSource`: PRINTED, SENT): a customer's barcode for one of our products — item and
  size — unique per customer and barcode. A customer's own ready-printed sticker is linked by one scan per colour and
  size (we don't print customers' stickers: owner, 23 Dec 2026; PRINTED stays in the enum, unused). Links to customers,
  items and sizes are deleted with them; the order line and the person are cleared if those go.

**On live:** not applied. It goes on live before the branch's PR is merged, after the Phase 1 migration (backup,
`migrate status`, `migrate deploy`), only when the owner says so. Safe against the running code. Test copy
`lderp_restore_thread_test`: applied.

**To do after:** nothing. A customer's stickers scan once one of each colour and size is linked in Buyer stickers →
Link their ready-printed stickers.

---

## 23 Dec 2026 — Every style gets its In House Brand and product code

**Migration:** `20261223130000_style_in_house_brand_product_code`
**Branch:** `feat/barcode-labelling`

**What it changes:** additive, but it writes the two new columns on every existing style row.
- `styles.inHouseBrandId` (nullable, link to `brands`, set null when the brand is deleted, indexed): the brand of ours
  whose code a style's pieces carry (VHA-SH-2701-BL-M-000123). Filled with the style's own brand where that is one of
  ours, else the default in-house brand (LD Cotton Mills).
- `styles.productCode` (nullable, unique): the style part of the product code (SH-2701), the style code without its
  leading LDCM or brand code, oldest style first. A later style whose short form is taken keeps its whole code
  (VH-SH-2601), then gets -2, -3.

**On live:** not applied. It goes on live before the branch's PR is merged (backup, `migrate status`, `migrate
deploy`), only when the owner says so, and the question says that it fills these two columns on every live style.
Safe against the running code. Test copy `lderp_restore_thread_test`: applied.

**To do after:** nothing. New styles get both when they are saved. A style saved without them — by the code still
running on live between this migration and the merge's deploy, or by seed data — gets both the first time its pieces
are tagged, or when it is next saved: its own Brand when that is one of ours, else the default.

---

## 23 Dec 2026 — Job Work Out audit fixes

**Migrations:** `20261223100000_job_work_audit_fixes`, then `20261223100100_job_work_order_stitches`
**Branch:** `fix/job-work-audit`

**What they change:** additive only; no existing row changes.
- Rate basis `PER_1000_STITCHES` (a new enum value), and `stitchesPerPiece` (nullable) on `job_work_order_lines` and
  `job_work_orders`: embroidery priced per 1,000 stitches.
- `job_work_return_lines` gets `weightKg` (washing by the kg), `rejectReasonId` (link to `loss_reasons`, restrict)
  and `rejectPaidBy`: pieces rejected on Receive back.
- `process_transfers` gets `transporter`, `lrNumber`, `lrDate`, `eWayBillNo`, `eWayBillDate`, `eWayRequired`,
  `eWayReason` and `expectedBackOn`: a floor challan to an outside unit, as a store challan has them.

**On live:** not applied. Both go on live before the branch's PR is merged (backup, `migrate status`, `migrate
deploy`), only when the owner says so. Safe against the running code. Demo: applied only on the test copy
`lderp_demo_jwo`, not on `lderp_demo`.

---

## 23 Dec 2026 — Piece serials start at 000001

**Migration:** `20261223100000_garment_serial_from_one` (after `20261222140000_stock_in_and_replacement_lots`, below)
**Branch:** `fix/production-progress-readable`

**What it changes:** only the counter `garment_code_seq`, and only where no piece has been tagged at all (the
`garments` table is empty): it starts again at 1. Where any piece is tagged, nothing changes. No table, column or row
changes.

**Behaviour that follows:** each finished piece's code is LDCM-<style>-<colour>-<size>-<YYMM>-<serial>, the serial
one counter for every piece of every style (LDCM-SH-2701-BL-M-2612-000001 for the first). The old G-00001234 form
is gone from the code: no piece had been tagged in it (the copy of live as at 21 Dec has none).

**To do:** `prisma migrate status`, then `prisma migrate deploy`. Applied on `lderp_restore_live` and
`lderp_restore_thread_test` (both local); NOT on live.

---

## 22 Dec 2026 — Stock In and supplier replacement goods get their own lots

**Migration:** `20261222140000_stock_in_and_replacement_lots` (after `20261222110000_opening_stock_lots`, below)
**Branch:** `fix/production-progress-readable`

**What it changes:** additive only; no existing row changes.
- `stock_adjustments` gets `lotNo` (nullable, unique) and `lotSeq` (default 0): a stock-in's own lot, given when it
  is approved, from the new SILOT series (SILOT-2627-00001); its materials' lots under it (SILOT-2627-00001-01) in `lots`.
- `purchase_notes` gets `lotNo` (nullable, unique) and `lotSeq` (default 0): a supplier's debit note that brings
  replacement goods in takes its own lot from the new RPLOT series (RPLOT-2627-00001); its materials' lots under it.
- Number series `SILOT` and `RPLOT` for every company (like JWLOT and OPLOT).

**Behaviour that follows:** every way new stock comes in (purchase, Job Work In, opening stock, stock in, a
supplier's replacement goods) gives each material its own unique lot, on its stock and its stickers. Replacement goods
get stickers when the note is posted; cancelling the note withdraws them. SILOT-… and RPLOT-… join the lot forms that
cannot be typed; a lot typed when labelling by hand is checked too (a system lot only on its own material, a GRN
line's stickers only on its own lot). Code only, no migration: the old "Opening stock" button on Inventory → Stock
and the item sheet's stock columns are retired; opening stock goes in only under Inventory → Opening Stock.

**On live:** NOT applied yet. Before the merge: backup, `migrate status` (target + both 22 Dec migrations pending),
`migrate deploy`. Local copies `lderp_restore_live` and `lderp_restore_thread_test` have it since 22 Dec 2026.

---

## 22 Dec 2026 — Opening stock lots; one register for every lot; supplier lot

**Migration:** `20261222110000_opening_stock_lots`
**Branch:** `fix/production-progress-readable`

**What it changes:**
- `opening_stocks` gets `lotNo` (nullable, indexed) and `lotSeq` (default 0): an entry's own lot from the new
  OPLOT series (OPLOT-2627-00001), its materials' lots under it (OPLOT-2627-00001-01) in `lots`.
- `opening_stock_lines` and `stock_packages` get `supplierLot` (nullable): the lot typed on opening stock (an old
  ERP's, the supplier's), kept beside the system lot. Existing typed opening lots are copied into it; nothing is
  renumbered and no stock, ledger row or sticker lot changes.
- A number series `OPLOT` for every company (like JWLOT).
- Purchase lots from before the lots register (10 Dec 2026) are added to `lots` (sourceType GRN), and their
  receipt lines linked (`grn_lines.lotId`). A lot number shared by two materials would be left out (none exists).

**Behaviour that follows:** every lot the system gives (purchase, Job Work In, opening stock) is in `lots`, whose
`lotNumber` is unique; a lot in the register is fixed on its stickers, and a lot in a system form
(P…-G…-L…, JWLOT-…, OPLOT-…) cannot be typed onto a sticker. Purchase stickers' lots, editable before when their
receipt predated the register, are now fixed too.

**On live:** NOT applied yet. Before the merge: backup, `migrate status` (target + this one pending),
`migrate deploy`. Local copies `lderp_restore_live` and `lderp_restore_thread_test` have it since 22 Dec 2026.

---

## 16 Dec 2026 — Cancelled MO: undo cancel, recycle bin

**Migration:** `20261216130000_mo_cancel_bin`
**Branch:** `feat/mo-cancel-delete`

**What it changes:** additive only; no existing row changes.
- `manufacturing_orders` gets `cancelledFromStatus` (nullable `MOStatus`): the status it had when it was cancelled,
  so Undo cancel puts it back as it was. Empty on orders cancelled before this; those come back released when they
  have job cards, else as drafts.
- `manufacturing_orders` gets `deletedAt` and `deletedById` (both nullable): a cancelled order in the recycle bin.
  Lists pass over it and its number stays reserved.

**On live:** applied on 16 Dec 2026, before the PR, after a backup (217 tables, 6,188 rows). Live is up to date
at 218 of 218; the three columns are in place and empty. Safe against the running code. Demo (`lderp_demo`) has it
since 16 Dec 2026.

---

## 16 Dec 2026 — Outside brand on a quotation

**Migration:** `20261216110000_quote_outside_brand`
**Branch:** `feat/mo-form-colour-matrix` (after `20261216100000_so_outside_brand`)

**What it changes:** additive only; no existing row changes.
- `sales_quotations` gets `outsideBrandId` (nullable), a link to `brands`: the customer's brand it is quoted for — a
  reference only, carried to the sales order made from it. The number still comes from `brandId`. `ON DELETE SET NULL`.

**On live:** not applied. Apply it with the two outside-brand migrations below, before the branch's PR is merged.
Safe against the running code. Demo (`lderp_demo`) has it since 16 Dec 2026.

---

## 16 Dec 2026 — Outside brand on a sales order

**Migration:** `20261216100000_so_outside_brand`
**Branch:** `feat/mo-form-colour-matrix` (after `20261215160000_mo_outside_brand`)

**What it changes:** additive only; no existing row changes.
- `sales_orders` gets `outsideBrandId` (nullable), a link to `brands`: the customer's brand (Masters → Outside Brands)
  the order is made for — a reference only. The order's number still comes from `brandId`, our own brand.
  `ON DELETE SET NULL`. An MO raised for the order takes it by default.
- The existing `brandId` is untouched; the schema only names its relation `SOBrand` now, which changes nothing in the
  database.

**On live:** not applied. Apply it, with `20261215160000_mo_outside_brand`, before the branch's PR is merged (backup,
`migrate status`, `migrate deploy`). Safe against the running code: the old code never reads or writes the new column.
Demo (`lderp_demo`) has it since 16 Dec 2026.

---

## 15 Dec 2026 — Outside brand on a manufacturing order

**Migration:** `20261215160000_mo_outside_brand`
**Branch:** `feat/mo-form-colour-matrix`

**What it changes:** additive only; no existing row changes.
- `manufacturing_orders` gets `outsideBrandId` (nullable), a link to `brands`: the customer's brand (Masters → Outside
  Brands, renamed from Brands) the garments are made under, when there is one. `ON DELETE SET NULL`.
- The existing `brandId` (our own brand) is untouched; the schema only names its relation `MOBrand` now, which changes
  nothing in the database.

**On live:** not applied. Apply it before the branch's PR is merged (backup, `migrate status`, `migrate deploy`). Safe
against the running code: the old code never reads or writes the new column. Demo (`lderp_demo`) has it since
15 Dec 2026.

---

## 15 Dec 2026 — Job Work as its own line of a BOM's costing

**Migration:** `20261215100000_bom_job_work`
**Branch:** `feat/bom-job-work` (on `feat/style-costing-why-different`, on `fix/style-costing-filter-row`), released as
`feat/style-costing-extras-and-report-columns`.

**What it changes:** additive only; no existing row changes.
- `BOMCostKind` gets `JOB_WORK`: an outside process (kaj button, embroidery, washing) at its rate per piece.
- `bom` gets `jobWorkCost` (nullable): the BOM's job work rows for one piece, as `labourCost` is of its labour rows.
- Existing BOMs keep what they have: an outside process entered as labour stays labour until the BOM is next revised.
  Overhead as a % is now of material + labour + job work, so a BOM that moves its outside work from labour to job
  work keeps the same overhead.

**On live:** applied 15 Dec 2026, before the merge, with a backup first
(`LD ERP Backups/live-before-bom-job-work-2026-12-15.json`, 217 tables). It was the only pending migration; after it
live has 214 of 214, `bom.jobWorkCost` and the `JOB_WORK` value, no BOM changed. Safe against the running code: the
old code never writes `JOB_WORK` and ignores the new column. Nothing to do after pulling but
`pnpm --filter @ld-erp/database exec prisma generate`.

---

## 16 Dec 2026 — Opening work in progress on the Production Floor

**Migrations**, on branch `feat/opening-wip-on-floor` (from `main` at `21e976bf`, rebased onto `main` at `73cb1459f` on 16 Dec 2026). Local only; not on live. Applied with `migrate deploy` on the four local databases (lderp_demo, lderp_clean, lderp_restore_sticker, lderp_restore_guard). Renamed on the rebase to sort after `main`'s newest, `20261216140000_sample_material_bom`.

- `20261216150000_opening_event_type` (was `20261215120000_opening_event_type` before the rebase): `WipEventType` gains `OPENING`. The enum value only, in a migration of its own, as Postgres needs.
- `20261216150100_opening_on_floor` (was `20261215120100_opening_on_floor`): the columns.
  - `cutting_orders.isOpening` (default false): the opening cut record (`OPEN/<order>/<nn>`) that gives opening bundles the cutting link every bundle needs.
  - `production_bundles.oldRef`: the row's old batch or bundle reference.
  - `manufacturing_orders.openingRef` (the old order reference) and `openingEntryId` (the opening entry that made the order; indexed).
  - `opening_stock_lines.moId` and `bundleId` (unique): the order and bundle a line was placed as.
  - Each new link is emptied, not blocked, if what it points at is deleted.

Design: `docs/superpowers/specs/2026-12-15-opening-wip-on-floor-design.md` (approved by the owner 15 Dec 2026; what was built is in its "As built" section). Plan: `docs/superpowers/plans/2026-12-15-opening-wip-on-floor.md`.

**What they change.** Additive: one enum value and six new columns, all empty or false; no existing row changes. Both are safe for the code now live, which never writes the new columns or an OPENING event.

**What changes for users once the code is live:**
- Opening semi-finished garments entered at a process, by sheet or by hand, go onto the Production Floor as bundles at their stage. They go on a production order the opening makes, or on one made before. They are no longer posted to the stock ledger.
- Inventory → Process Stock is read-only, built from the Production Floor. "Move pieces" is gone. Transfers made with it stay in history and in Track & Trace.
- A one-off tool, `tools/move-opening-wip-to-floor.ts`, moves opening work in progress already at the process floors (entered the old way, or moved by "Move pieces") onto the Production Floor once.

**Order on live** (nothing on live until the owner says so in their own words):

1. **Back up live** with `tools/backup-db.ts` (docs/16 §13.5), into `LD ERP Backups/live-before-opening-on-floor-<date>.json`, and confirm the file and its row counts.
2. **`migrate status`** (check the target, and that only these two are pending), **then `migrate deploy`**: `20261216150000_opening_event_type` and `20261216150100_opening_on_floor`. Both are additive and safe for the code now live.
3. **Merge**, and wait for the web (Vercel) and API (Render) deploys.
4. **The tool's dry run on live, only with the owner's OK.** It reads only. It lists what would move and where, and what would not move and why. Show it to the owner. From apps/api:
   ```bash
   APPROVED_FOR_LIVE=yes node --env-file=<the live settings file> ../../node_modules/tsx/dist/cli.mjs ../../tools/move-opening-wip-to-floor.ts
   ```
5. **`--apply` only on the owner's own words "APPROVED FOR LIVE"**, at a time when nobody is posting. It runs in one transaction of up to 30 minutes, and holds the order counter and the floor while it runs. Never with `--entry`. Always with `--user <email>` of an existing active user, whom the moves are recorded as:
   ```bash
   APPROVED_FOR_LIVE=yes node --env-file=<the live settings file> ../../node_modules/tsx/dist/cli.mjs ../../tools/move-opening-wip-to-floor.ts --apply --user <email>
   ```
   It checks its own totals and changes nothing if they differ. A second run must say "Nothing to move".

The plan put the tool before the merge. It goes after: until the new code is live, the old opening import and "Move pieces" could still make old-style balances after the move.

**Rolling back.**
- Before anyone enters opening stock at a process with the new code, and before the tool's `--apply`: plain `main` is safe. Leave the two migrations on; the old code ignores them.
- Once the new code has placed any opening entry on the floor (by sheet, by hand, or by the tool), `wip_events` and `wip_entries` hold `OPENING` rows. The old code's Prisma client does not know that value, so it fails wherever those rows are read: the Production Floor, job cards, Track & Trace and the floor reports. And "Move pieces" would come back beside pieces already on the floor. So do not deploy plain `main` then.
- Roll back only with a compatibility build, made the way the multi-brand release made its own (docs/11-multibrand-go-live-checklist.md §9, the "rollback build", branch `rollback/compat-schema`): `main`'s code from before this merge, on this release's `schema.prisma` and migrations, so its client knows `OPENING`. That branch itself is on an older schema: build a new one for this release, and prove it on a copy of live before it is needed. Its "Move pieces" must not be used while it runs.
- Or take the opening entries back first (Inventory → Opening Stock → Take back), then check that no `OPENING` row is left: `SELECT count(*) FROM ld_erp.wip_events WHERE type = 'OPENING'` and `SELECT count(*) FROM ld_erp.wip_entries WHERE "eventType" = 'OPENING'` must both be 0. A take-back keeps the rows, marked undone, on an order that stays (one made before in the ERP, or one closed rather than removed). Only an order the opening made, removed with its last opening pieces, takes them with it. So this works only when every opening went onto an order it made, with nothing else on it.
- Never drop the new columns or the enum value.

**Tell the owner before the tool runs:**
- **A rehearsal on a copy of live** (lderp_restore_sticker) found 0 opening entries to move: that copy has no opening stock at all. Live may have some by now, so the dry run on live is what counts.
- **Stock value.** Pieces on the production floor carry no stock value until they are packed (the owner's decision, 15 Dec 2026). So on the day the tool runs, closing stock and the semi-finished value on the home and inventory dashboards drop by the value of what it moves. Each moved row leaves the stock ledger as "Opening moved to the production floor"; no voucher is posted. If the books need a work-in-progress value for that day, set one in Accounts → Stock value.
- **The books' lock date.** A row dated on or before the day the books are locked to (Accounts → Chart of Accounts → Books) is refused, in the same words as any stock movement in a closed period, and listed "not moved"; it stays as stock where it is. So run the tool before locking the period that holds the opening dates, or reopen that period for the run.
- **Pieces at an outside unit at go-live are refused.** Enter them at the stage after the unit once they are back, or at the stage before if they have not gone out yet. The tool lists such pieces, and pieces at a store, as "not moved"; they stay as stock where they are.
- **Lines moved together.** When the tool places several lines, or pieces moved by "Move pieces", as one balance, those lines cannot be taken back one by one, and neither can their entry as a whole. "Set rate" on such a line changes only the line. Any of its pieces left in the stock ledger (refused, or at a store) stay at ₹0 if the line was waiting for its rate.

**Also, from the sticker tracking release:** Settings → Company → Time zone (Asia/Kolkata) must be set before any paper card is entered.

**What you have to do:** on your own database, `migrate deploy` only (never `migrate dev`, `db push` or `reset`). Then `pnpm --filter @ld-erp/database exec prisma generate`, with your API stopped.

**For other sessions:**
- `WipEventType` has `OPENING`. A `Record<WipEventType, …>` in your code needs it added.
- A cutting order can be an opening one (`isOpening`). A list of real lays should filter `isOpening: false`.
- `processStock.service`'s `moveStock` and `POST /inventory/process-stock/move` are gone. `GET /inventory/process-stock` returns a new shape: one row per production order line, with pieces by stage.

---

## 14 Dec 2026 — Sample job work laid out like Job Work Out

**Migrations:** `20261212180000_sample_job_work_dispatch` and `20261212180100_sample_job_return_paperwork`
**Branch:** `feat/sampling-cleanup`. Design: `docs/superpowers/specs/2026-12-12-sample-job-work-link-design.md`.

**What they change:** additive only; existing rows keep the new columns empty.
- `sample_job_works` gets 7 nullable columns for the dispatch details a Job Work Out challan carries:
  `transporter`, `lrNumber`, `lrDate`, `eWayBillNo`, `eWayBillDate`, and the e-way answer frozen when it
  went out, `eWayRequired` and `eWayReason`.
- `sample_job_returns` gets 5 nullable columns for the receipt's paperwork: `theirChallanDate`,
  `noDocumentReason` (an unregistered unit with no challan says why), `vehicleNo`, `lrNumber`, `eWayBillNo`.
- A challan's lines may now carry a value per piece inside the existing `cells` JSON; no column for it.

**On live:** applied before the branch is merged (migration guard), with a backup first
(`LD ERP Backups/live-before-sampling-cleanup-2026-12-14.json`). Nothing to do after pulling but
`pnpm --filter @ld-erp/database exec prisma generate`.

---

## 14 Dec 2026 — Save draft for Receive goods and Book GRN

**Migration:** `20261214140000_grn_drafts` (first written as `20261214120000_grn_drafts`; renamed on the rebase
onto main because main's `20261214120000_job_work_floor` has the same timestamp — it now sorts after every
Job Work migration already on live)
**Branch:** `feat/grn-drafts`, on main after #169. Design: `docs/superpowers/specs/2026-12-12-grn-drafts-design.md`.

**What it changes:** additive only; no existing row changes.
- New enum `GrnDraftKind` (`RECEIVE`, `BOOK`).
- New table `grn_drafts`: kind, supplier, PO ids, challan, the window's state as JSON, who saved it and when.
- Nothing that reads receipts ever reads it.

**On live:** applied 14 Dec 2026, just after #170 was merged, with a backup first
(`LD ERP Backups/live-before-grn-drafts-migration-2026-12-14.json`); the API was then redeployed.

**Rollback:** drop the table and the type. No receipt depends on them; open drafts are lost.

**What you have to do:** `migrate deploy`, then `prisma generate`.

---

## 12 Dec 2026 — Book GRN: one goods receipt against several POs

**Migration:** `20261212130000_grn_multi_po`
**Branch:** `feat/book-grn` (design: `docs/superpowers/specs/2026-12-11-book-grn-multi-po-design.md`)
**What it changes** (one transaction; no existing receipt changes its PO, lot or quantities):
- `grn."poId"` becomes optional. Every existing receipt keeps its PO. A Book GRN receipt
  against several POs leaves it empty, and its POs are read from its lines (`grn_lines."poLineId"`).
- `grn."supplierId"` is new and required: filled from each receipt's PO, with a foreign key
  to `suppliers` and an index.
- Trigger `grn_fill_supplier` (BEFORE INSERT on `grn`): a receipt saved without
  `supplierId` takes its PO's. This keeps the code from before this branch saving receipts
  between the migration and the merge. It stays as a safety net.
- New table `grn_po_lots`: one receipt lot per PO on a receipt (`lotNo` unique,
  `lotSeq`), filled with every existing receipt's lot.

**On live:** applied 14 Dec 2026, **after** #162 was merged — the merge came first, so the
Render migration guard stopped the API build until it ran. A backup was taken first; read-only
checks beforehand found 17 receipts, all with their PO's supplier, and no duplicate lots. The API
was redeployed afterwards. Checks for any rerun: no receipt without a supplier, none whose
supplier differs from its PO's, and `grn_po_lots` = receipts with a lot.

**What you have to do:** `migrate deploy`, then `prisma generate`. Nothing else.

**Rolling back (read before going live):**
- **Before the first Book GRN receipt against several POs is saved:** going back to the
  older code is safe. Leave the migration in place: the trigger fills `supplierId` for
  receipts the older code saves.
- **After one exists:** the older code expects every receipt to have one PO. Screens that
  list that receipt (GRN list, bills, PO history) will fail on it. Do one of two things:
  - keep this code; or
  - first delete every receipt with an empty `poId`, then roll back. A cancelled receipt
    still shows in the lists, so cancelling is not enough. Delete is refused once a bill
    is matched to the receipt, or once its stock has left the store.
- **The migration itself is not undone.** Making `poId` required again fails while such
  receipts exist. Dropping `supplierId` or `grn_po_lots` gains nothing.
- **Find those receipts with:** `SELECT "grnNumber" FROM ld_erp.grn WHERE "poId" IS NULL;`

---

## 12 Dec 2026 — Job Work Out, Phase 7: scrap from process loss, ITC-04 Table 5C

**Migration:** `20261214130000_job_work_scrap`, on branch `feat/jwo-7-scrap-5c` (on top of Phase 6, which has no migration, on Phase 5). Applied on demo. **Not on live.** It goes on live after Phase 5's three, before this branch is merged.

Design: `docs/15-job-work-out.md` §18.

**What it changes.** Adds only: the enum `JobWorkScrapDisposal` and the empty table `job_work_scrap` (what became of a receipt line's process loss).

### What you have to do

- Pull, then `pnpm --filter @ld-erp/database exec prisma generate` with your API stopped.
- On your own database: `migrate deploy` only.
- On live, before scrap is recorded: a scrap store (Masters → Warehouses) and a scrap item (fabric waste, say).

---

## 12 Dec 2026 — Job Work Out, Phase 5: the floor joins

**Migrations:** `20261214120000_job_work_floor`, `20261214120100_job_work_order_default` and `20261214120200_floor_challan_values` (a floor challan's value when there is no approved BOM, approved before it goes), on branch `feat/jwo-5-floor` (on top of Phase 4). Applied on demo. **Not on live.** They go on live together, after Phase 4's two, right before this branch is merged — with no floor send to an outside unit until the deploy is done.

Design: `docs/15-job-work-out.md` §16.

**What it changes.** Adds only, and one default.

- `JobWorkChargeSource` gains `FLOOR_RETURN`.
- `process_transfers`: `valuePerPiece`, `valueSource`, `valueTypedById`, `valueApprovedById`, `valueApprovedAt` — a floor challan's value per piece.
- `job_work_charges.wipEventId`; `job_work_proposals`: `wipEventId`, `itemId`, `sizeId` — a floor return's charges and proposals.
- New table `floor_challan_values`, empty.
- `job_work_orders.status` now defaults to `DRAFT` (was `OPEN`). The new code sets the status itself on every order.

### What you have to do

- Pull, then `pnpm --filter @ld-erp/database exec prisma generate` with your API stopped.
- On your own database: `migrate deploy` only.
- On live, after the deploy: data step 1 (`tools/job-work-backfill.ts --apply --step-1`, dry run first), then mark the floor's outside units **Job worker** in Masters → Suppliers.

---

## 12 Dec 2026 — Job Work Out, Phase 4: settle, charges, bills, value

**Migrations:** `20261213120000_job_work_settle_bill` and `20261213130000_pending_tds` (one table: TDS still to deduct from a supplier), on branch `feat/jwo-4-settle-bill-value` (on top of the second Phase 3 PR). Applied on demo. **On live since 14 Dec 2026**, applied before this branch was merged (backup first: `LD ERP Backups/live-before-jwo-phase4-migrations-2026-12-14.json`).

Design: `docs/15-job-work-out.md` §15.

**What it changes.** Adds only; nothing is dropped or rewritten.

- New tables, empty: `job_work_charges` (what we owe a job worker), `job_work_charge_billings` (how much of each a bill billed), `job_work_proposals` (what the job worker pays for, the Settle list), `job_work_bill_requests` (bills above the order's rate, waiting for approval).
- New enums: `JobWorkChargeSource`, `JobWorkProposalKind`, `JobWorkProposalStatus`, `JobWorkBillRequestStatus`.
- `PurchaseNoteReason` gains `LOST_AT_JOB_WORKER`, `EXCESS_PROCESS_LOSS`, `REJECTED_WORKMANSHIP`.
- `job_work_return_lines`: `lostQty` (default 0), `lostReasonId`, `lostPaidBy` — close by hand now writes here, not to wasted.

### What you have to do

- Pull, then `pnpm --filter @ld-erp/database exec prisma generate` with your API stopped.
- On your own database: `migrate deploy` only.
- On live, after the migration and before anyone bills a job worker (Settings → Preferences → Job work, Masters): pick the **Job Work Charges head**; set the **GST % on a job work debit note** (ask the CA — until set, no job work debit note is raised); make sure the processes' **SAC** (9988 when blank) is in Masters → HSN/SAC codes with its rate; a **scrap store**; the **loss reasons**.

---

## 14 Dec 2026 — Sticker tracking: migrations renamed (Phases 3–9)

The twelve sticker tracking migrations were renamed to sort after `main`'s newest, `20261214140000_grn_drafts`, in the same order. The SQL is unchanged. None of the old names reached `main` or live. Design: `docs/16-sticker-tracking.md` §21.

| Phase | Old name | New name |
|---|---|---|
| 3 | `20261213100000_users_email_optional` | `20261214150000_users_email_optional` |
| 3 | `20261213100100_sticker_contractor_login` | `20261214150100_sticker_contractor_login` |
| 3 | `20261213100200_floor_contractor_source` | `20261214150200_floor_contractor_source` |
| 3 | `20261213100300_wip_entry_loss_reason` | `20261214150300_wip_entry_loss_reason` |
| 4 | `20261213100400_sticker_process_fields` | `20261214150400_sticker_process_fields` |
| 5 | `20261213100500_sticker_regroup_enums` | `20261214150500_sticker_regroup_enums` |
| 5 | `20261213100600_sticker_wash_lots` | `20261214150600_sticker_wash_lots` |
| 6 | `20261213100700_process_normal_turnaround` | `20261214150700_process_normal_turnaround` |
| 8 | `20261213100800_paper_card_enums` | `20261214150800_paper_card_enums` |
| 8 | `20261213100900_paper_cards` | `20261214150900_paper_cards` |
| 8 | `20261213100950_card_contractor_time_zone` | `20261214151000_card_contractor_time_zone` |
| 9 | `20261213101000_multi_colour_lay` | `20261214151100_multi_colour_lay` |

**What you have to do:** nothing, unless a database of yours applied the old names (only the four local databases of the sticker build did, and they are renamed). For such a database, rename each row before `migrate deploy`, so nothing is applied twice:

```sql
UPDATE ld_erp."_prisma_migrations" SET migration_name = '<new name>' WHERE migration_name = '<old name>';
```

---

## 14 Dec 2026 — Sticker tracking, Phase 9: a lay of several colours

**Migration**, on branch `feat/sticker-tracking-phase-9` (stacked on Phases 3–8). Local only; not on live. It goes on live after Phase 8's two, and only after "APPROVED FOR LIVE".

- `20261214151100_multi_colour_lay`: `cutting_orders.layGroup` (text, nullable) and its index. Every colour's cut of a lay where several colours of one order were laid together carries the lay's number (its first colour's cut number).

Design: `docs/16-sticker-tracking.md` §23.

**What it changes.** Additive: one nullable column, no existing row changed. A cut with a `layGroup` is undone only with the whole lay (`IN_LAY_GROUP` from `undoLay` and the cutting cancel).

**What you have to do:** on your own database, `pnpm db:migrate`. On live, only with "APPROVED FOR LIVE", in the §13.5 order.

---

## 13 Dec 2026 — Sticker tracking, Phase 8: paper cards and office entry

**Migrations**, on branch `feat/sticker-tracking-phase-8` (stacked on Phases 3–7). Local only; not on live. They go on live after Phase 6's one, and only after "APPROVED FOR LIVE".

- `20261214150800_paper_card_enums`: `ContractorSource` gains `PAPER`; `WipEventType` gains `RECUT`; the new enums `FloorCardKind` and `CardEntryStatus`. In a migration of their own, as Postgres needs.
- `20261214150900_paper_cards`: the `floor_cards` table (each print of a work card, a version), the `card_entries` table (each paper card entered by the office), and `wip_events.cardEntryId`.
- `20261214151000_card_contractor_time_zone` (the owner's answers of 14 Dec 2026): `company.timeZone`, the time zone the floor's days are counted in, empty until set in Settings → Company; and `process_transfers.contractorId`, who the bundles were given to when sent, with its index and foreign key, empty on every transfer sent before.

Design: `docs/16-sticker-tracking.md` §22.

**What it changes.** Additive: two new tables and three nullable columns, no existing row changed. Until Settings → Company has a time zone, paper cards are not entered (`NO_TIME_ZONE`). A floor event's `contractorSource` can now read `PAPER`: code that lists the confirmed sources should take `PAPER` as confirmed (`CONFIRMED_SOURCES` in `services/sticker/floorCapture.ts`). A phone save made before a card was entered, for the same bundles at the same step, is refused (`ALREADY_ON_CARD`).

**What you have to do:** on your own database, `pnpm db:migrate`. On live, only with "APPROVED FOR LIVE", in the §13.5 order. Then set the time zone in Settings → Company and check Settings → Preferences → Paper cards.

---

## 12 Dec 2026 — Sticker tracking, Phase 6: a process's normal turnaround

**Migration**, on branch `feat/sticker-tracking-phase-6` (stacked on Phases 3–5). Local only; not on live. It goes on live after Phase 5's two, and only after "APPROVED FOR LIVE".

- `20261214150700_process_normal_turnaround`: `operations.normalTurnaroundDays` (whole days, nullable). The Turnaround report calls in-house work late after it; blank keeps the days-held setting. Work at a unit stays late against its job work order's due date.

Design: `docs/16-sticker-tracking.md` §19.5.

**What it changes.** Additive: one nullable column, no existing row changed.

**What you have to do:** on your own database, `pnpm db:migrate`. On live, only with "APPROVED FOR LIVE", in the §13.5 order. Then, if wanted, set Normal turnaround (days) on each in-house process in Masters → Processes.

---

## 12 Dec 2026 — Sticker tracking, Phase 5: wash lots

**Migrations**, on branch `feat/sticker-tracking-phase-5` (stacked on Phases 3 and 4). Local only; not on live. They go on live after Phases 3 and 4's five, and only after "APPROVED FOR LIVE".

- `20261214150500_sticker_regroup_enums`: `WipEventType` gains `REGROUP`; the new enum `WashLotStatus`. In a migration of their own, as Postgres needs.
- `20261214150600_sticker_wash_lots`:
  - the `wash_lots` table;
  - `production_bundles.washLotId` and `wip_events.washLotId` (nullable, indexed, restrict);
  - `operations.worksInLots` (default false);
  - the `WL` number series for every company that has none.

Design: `docs/16-sticker-tracking.md` §4.0, §18.

**What they change.** Additive: no existing row changes, apart from one new `number_series` row per company. Old code never writes them.

**What you have to do:**

1. On your own database: `pnpm db:migrate`.
2. On live, only with "APPROVED FOR LIVE": the docs/16 §13.5 order, after Phases 3 and 4.
3. To use wash lots, tick "Bundles go through it in lots" on the washing process in Masters → Processes.

**For other sessions:** `floor.service.ts` now exports `openMo` and `stepOf` (the `export` keyword only), and `WipEventType` has `REGROUP`. A `Record<WipEventType, …>` in your code needs it added.

---

## 12 Dec 2026 — Sticker tracking, Phase 4: process fields

**Migration**, on branch `feat/sticker-tracking-phase-4` (stacked on Phase 3). Local only; not on live. It goes on live after Phase 3's four, and only after "APPROVED FOR LIVE".

- `20261214150400_sticker_process_fields`:
  - `operations.captureFields` (JSON, nullable): the fields recorded at a process (washing's recipe, load no., shrinkage), set in Masters → Processes;
  - `wip_events.data` (JSON, nullable): the values a floor save recorded, each with the label and unit it had then.

Design: `docs/16-sticker-tracking.md` §2.7 and §17.

**What it changes.** Additive: two nullable columns, no existing row changed. Old code never writes them. A process with no fields works as before.

**What you have to do:**

1. On your own database: `pnpm db:migrate`.
2. On live, only with "APPROVED FOR LIVE": the docs/16 §13.5 order (back up, `migrate status`, `migrate deploy`), after Phase 3's four.
3. Nothing to set. The owner adds fields to a process when wanted; a required field then has to be filled in when work is recorded there.

---

## 12 Dec 2026 — For every session: `users.email` can be blank — check your code after rebasing

When sticker tracking Phase 3 is merged, **a user may have no email**. A contractor signs in by phone and PIN, and their login has none. Prisma's type becomes `string | null`, so after you rebase:

1. **Run the type check.** It finds every typed read of a user's email.
2. **Look for what it cannot see:**
   - raw SQL that reads `users.email`;
   - values cast to `any`;
   - exports and CSVs;
   - audit or notification text built from an email;
   - anything that sends email;
   - test scripts (for example `u.email.toLowerCase()` in a shared e2e helper).
3. **Show a blank email as nothing.** Not "null", not "Name ()". Sign-in by email and the email field on a person stay as they are.

On the shared demo, the test contractor logins get a stand-in `@example.com` address when the tests finish, so your tests keep working there until you rebase.

---

## 12 Dec 2026 — For the Job Work Out session: your check can fail by 1–2 paise on the shared demo

`tools/check-job-work-out.ts`, "the 2 damaged leave stock at their value, ₹38.19 each", failed on two of three runs on the shared demo (`lderp_demo`): it got ₹38.21, then ₹38.20, and passed (265/0) on the third.

Later the same day (Phase 4's run, 264/1), the same line expected ₹62.50 and got ₹61.20: the gap grows as leftovers pile up in the hold. Job Work Out's code and check are unchanged on the sticker branches.

**Why:** the inspection takes damaged goods out of the hold at the hold's average rate. Each run of the check leaves goods in that hold, and the leftovers move the average a little from run to run. The check expects the hold to hold only its own receipt. It is not a database change and not caused by sticker tracking, which writes no stock.

**What to do (your call):** have the check empty its hold first, or use a hold of its own; or compare to the paise with a tolerance. If damaged goods should leave at the line's frozen value instead of the hold's average, that is a change to the inspection, not to the check.

---

## 12 Dec 2026 — Sticker tracking, Phase 3: contractor logins, floor capture, loss reasons per row

**Migrations**, on branch `feat/sticker-tracking-phase-3`. All four are local only; none is on live. They go on live together, with the whole of Phase 3, and only after "APPROVED FOR LIVE".

- `20261214150000_users_email_optional`, in a migration of its own as approved: `users.email` stops being required, and every user keeps their address.
- `20261214150100_sticker_contractor_login`, which adds:
  - `users`: `contractorId` (unique), `pinPhone` (E.164, unique), `pinHash`, `pinFailedCount`, `pinLockedUntil`;
  - `company.phoneCountryCode`: empty, a person sets it;
  - `wip_events`: `contractorId`, `scanned`, `capturedAt`;
  - `production_bundles`: `printCount`, `lastPrintedAt`.
- `20261214150200_floor_contractor_source`: `wip_events.contractorSource`, saying how the contractor was set:
  - `SIGNED_IN`: on their own login;
  - `PICKED`: by a supervisor;
  - `PLANNED`: the step's default, with nobody named. Reports show this as "planned, not confirmed".
- `20261214150300_wip_entry_loss_reason`: `wip_entries.lossReasonId` (FK to `loss_reasons`, restrict, indexed): why pieces on a floor row are damaged, rejected or short. Only on those buckets; rows saved before it keep their event's free-text reason.

Design: `docs/16-sticker-tracking.md` §2.7, §4.4, §5.2, §15 and §16.

**What they change.** They are additive. New columns are nullable or have defaults, and no existing row is changed. Old code keeps working: it never writes the new columns, and the email column only became optional.

**Order on live:** after Job Work Out Phase 3's six migrations (`20261212120000` … `20261212170000`), which are on live (the owner, 12 Dec 2026); then these four in name order. `migrate status` first, as always.

**What you have to do:**

1. On your own database: `pnpm db:migrate`.
2. On live, only with "APPROVED FOR LIVE": the docs/16 §13.5 order (back up, `migrate status`, `migrate deploy`).
3. After the deploy, set Settings → Company → Default country code to `+91`. Contractors can be given a PIN only after that.
4. Loss reasons: once Masters → Loss Reasons has an active reason for pieces, every damaged, rejected or written-off lot on the floor must name one (docs/16 §16). With none, the floor works as before, with words. The owner adds them.

---

## 11 Dec 2026 — Sticker tracking, Phase 2: rolls through cutting

**Migrations:**

- `20261212110000_sticker_custody_enums` and `20261212110100_sticker_custody`: on `main` since #156.
- `20261212110200_sticker_lay_rejects`: on `main` since #157.

All three have been on live since 12 Dec 2026, about 09:15 IST, applied with APPROVED FOR LIVE.

Design: `docs/16-sticker-tracking.md` §2 and §14.

**What they change.** They are additive. New values are added in their own migration, every new column is nullable or has a default, the new tables are empty, and no existing row is changed.

- New enum values: `PackageStatus.ON_FLOOR`, and `PackageMoveType` gains `HANDED_OVER`, `COUNTED_IN`, `CONSUMED`, `LOSS` and `RETURNED`.
- New enums: `HolderKind`, `HandoverStatus`, `LossPaidBy`, `LossAppliesTo`.
- `stock_packages`: holder, held since, held for (an order), and the hand-over in transit.
- `stock_package_moves`: holder and loss reason.
- `item_categories.trackOnFloor`: false everywhere. A person switches it on.
- `cutting_orders`: `markerLength`, `rollsRecorded` (false for every lay so far) and `rejectedBreakup`.
- `production_bundles`: `plyFrom` and `plyTo`.
- New tables: `package_handovers`, `loss_reasons` and `cutting_lay_rolls`.

**On live:** none applied yet. Until the two on `main` are applied, the migration guard fails every Render build from `main`, and the running API stays as it is.

**What you have to do:**

1. With "APPROVED FOR LIVE", follow docs/16 §13.5 (back up, `migrate status`, `migrate deploy`). Then merge the branch.
2. There is no data step.
3. On your own database: `pnpm db:migrate`. Then add loss reasons in Masters → Loss Reasons, or run the demo seed on a demo database only.

---

## 11 Dec 2026 — Sticker tracking, Phase 1: trace links

**Migration:** `20261211120000_sticker_trace_links`
**Branch:** `feat/sticker-tracking-phase-1` (design: `docs/16-sticker-tracking.md`)
**What it changes** (additive: a new enum, a new table and an empty column; no
existing row is changed):
- New enum `TraceKind` and table `trace_links`: one row per parent → child in a
  sticker's chain (document → package, package → package, lay → bundle,
  bundle → garment, garment/carton → challan). Written by the code from now on.
- `company.stickerLinkAddress` (nullable): where new QR links point. Empty =
  QR codes carry the bare code, as before.

**On live:** the migration was applied 11 Dec 2026, after #149 was merged (docs/15
§5.1). Whether the backfill below has run on live is not recorded here.

**What you have to do:** after `migrate deploy`, fill the table once from what
is on file. Dry run first; it prints the counts and writes nothing:

```bash
cd apps/api
npx tsx ../../tools/backfill-trace-links.ts            # counts only
npx tsx ../../tools/backfill-trace-links.ts --apply    # writes; safe to run again
npx tsx ../../tools/check-sticker-tracking.ts          # read-only check
```

On a copy of live (11 Dec 12:57 IST) it writes 532 links: 393 GRN, 139 CGRN.

It shares its timestamp with `20261211120000_mo_is_job_work` (Job Work Out, on
`main`): the two touch different tables, and `prisma migrate deploy` applies any
migration not yet recorded, in name order, so it goes in after the job work
ones already on live. Nothing to do about it.

---

## 11 Dec 2026 — A manufacturing order says whether it is job work

**Migration:** `20261211120000_mo_is_job_work`
**Branch:** `feat/direct-mo-job-work`
**What it changes:**
- `manufacturing_orders.isJobWork` (boolean, default false): made from the customer's
  own material. A direct MO for a customer can now be job work, with no sales order.
- Every MO raised from a job-work sales order is set to true from it (one UPDATE), so
  every existing MO reads exactly as before.

### What you have to do
- `prisma migrate deploy` (never `migrate dev`), then `prisma generate` with the API stopped.
- On live: **applied 11 Dec 2026, after the branch was merged (#148)** — see docs/15 §5.1.
  This entry can go once everybody has pulled.

---

## 11 Dec 2026 — Job Work Out, Phase 1: the job work order, its lines, the rate card

**Migrations:** `20261211130000_job_work_enums`, `20261211130100_job_work_orders`, `20261211140000_job_work_order_rules`
**Branch:** `feat/jwo-1-masters-order` (design: `docs/15-job-work-out.md`)
**What they change** (all additive; no existing row is changed):
- New enums `JobWorkMode`, `RateBasis`, `JobWorkSource`, `MsmeCategory`, and five
  new `JobWorkOrderStatus` values (`DRAFT`, `RELEASED`, `IN_PROGRESS`, `COMPLETED`,
  `SHORT_CLOSED`). These are in a migration of their own, so nothing uses a new
  value in the same transaction.
- `job_work_orders`: `moId`, `stepId` and `rate` are no longer required (a store
  order may have no MO, step or rate yet). The floor's code always fills them, and
  the MO and step links stay ON DELETE RESTRICT. New columns `source` (default
  FLOOR, which every existing order is), `operationId`, `mode`, `soId`,
  `rateBasis`, `rateCardId`, `rateSource`, `lossNormPct`, `inspectionRequired`,
  `isLegacy`, and released / completed / closed-by / cancelled fields.
- New tables `job_work_order_lines` and `job_work_rates` (the rate card).
- `operations`: job work defaults (`jobWorkMode`, `defaultRateBasis`,
  `defaultLossNormPct`, `inspectionRequired`, `inspectionChecks`, `jobWorkSac`,
  `jobWorkExpenseItemId`).
- `suppliers`: `isJobWorker`, `msmeCategory`, `msmeWrittenAgreement`.
- `warehouses`: `jobWorkerId` (the job worker a JOB_WORK store stands for) and
  `distanceKm`.
- A `JWO` number series for every company that has none (prefix JWO, padding 4).
- `20261211140000_job_work_order_rules`: CHECK constraints — a FLOOR order has its MO and
  step, a STORE order its process (every existing row already obeys both) — and
  `rateByHand` (default false; true where the rate words say "Changed by").

Existing floor orders keep status `OPEN`. They move to `IN_PROGRESS` only when
the floor joins (Phase 5), after that deploy.

### What you have to do
- `prisma migrate deploy` (never `migrate dev`), then `prisma generate` with the API stopped.
- On live: **applied 11 Dec 2026, after the branch was merged (#148)** — see docs/15 §5.1.
  This entry can go once everybody has pulled.

---

## 11 Dec 2026 — Job Work Out, Phase 3: receive back, inspection, rework

**Migrations:** `20261212120000_job_work_receipts`, then the review's own:
`20261212130000_job_work_receive_number`, `20261212140000_job_work_excess_loss`,
`20261212150000_job_work_inspection_loss_reasons`, `20261212160000_job_work_excess_loss_value` and
`20261212170000_job_work_receipt_damage_reasons` (below)
**Branch:** `feat/jwo-3-receive-inspect` (rebased on main after #157; design: `docs/15-job-work-out.md`)
**What it changes** (all additive; no existing row is changed except one fill):
- New enums `InspectionStatus` (`TO_INSPECT`, `INSPECTED`, `NOT_REQUIRED`) and
  `JobWorkRejectReason` (`WORKMANSHIP`, `OUR_MATERIAL`, `OTHER`; dropped again by
  `20261212150000` below, in favour of Loss Reasons).
- `job_work_returns`: `jobWorkerId` (filled from each receipt's challan by one
  UPDATE) and `noDocumentReason`. `challanId` stays required: a receipt by job
  worker across several challans is saved as one receipt per challan.
- `job_work_return_lines`: `orderLineId`, `theirQty`, `unworkedQty` (default 0),
  `actualUseReason`, `valuePerUnit`, `inspectionStatus` (default `NOT_REQUIRED`, so
  every existing line reads as before).
- New tables `job_work_inspections` and `job_work_inspection_lines`.
- A `JWQ` number series for every company that has none (prefix JWQ, padding 4).
- Stock grade `Q` ("To inspect") needs no migration: the grade is text.
- `20261212130000_job_work_receive_number` (Phase 3 review, item 5): `job_work_returns.receiveNumber`
  (empty on receipts from before) with an index, and a `JWB` number series for every company
  that has none. The receipts one Receive back makes share it: one print, one look-up,
  cancelled together.
- `20261212140000_job_work_excess_loss` (Phase 3 review, item 2): `job_work_return_lines.excessLossQty`
  (default 0): of a receipt line's process loss, what is above the order's allowed loss %, for
  the job worker's bill in Phase 4. (Code review, 12 Dec: ITC-04 keeps it in losses, named as excess loss —
  the migration's own comment says otherwise and is left as applied.)
- `20261212150000_job_work_inspection_loss_reasons` (Phase 3 review, item 1): inspection lines
  name a reason from Masters → Loss Reasons for rejected and for damaged pieces
  (`rejectReasonId`, `damagedReasonId`, FKs to `loss_reasons` ON DELETE RESTRICT) and record who
  pays (`rejectPaidBy`, `damagedPaidBy`, copied from the reason). Phase 3's own fixed list goes:
  the old `rejectReason` column and the `JobWorkRejectReason` enum are dropped (rows from before
  keep who pays, and the old reason in words in the note). No reason rows are written: the owner
  enters them in Masters → Loss Reasons.
- `20261212160000_job_work_excess_loss_value` (owner's answers, 12 Dec): `job_work_return_lines.excessLossValue`
  (default 0): what a line's excess loss was worth when it came back, frozen for Phase 4's debit note.
- `20261212170000_job_work_receipt_damage_reasons` (owner's answers, 12 Dec): receipt lines' damaged-not-returned
  names a loss reason and who pays (`damagedReasonId` FK to `loss_reasons` ON DELETE RESTRICT, `damagedPaidBy`),
  as inspection does. Needs `loss_reasons` (sticker tracking Phase 2) first.

### What you have to do
- `prisma migrate deploy` (never `migrate dev`), then `prisma generate` with the API stopped.
- On live: before the branch is merged (docs/05 §5), with a re-count of live job work right
  before. All the migrations above go in the same window, in order, **after sticker tracking Phase 2's
  three (`20261212110000`, `20261212110100`, `20261212110200`)**: `loss_reasons` and `LossPaidBy`
  come from them. Before the window, enter the loss reasons inspectors will need in
  Masters → Loss Reasons.

---

## 11 Dec 2026 — Job Work Out, Phase 2: challans go out on orders

**Migration:** `20261212100000_job_work_challan_orders`
**Branch:** `feat/jwo-2-send-out` (on top of `feat/jwo-1-masters-order`; design: `docs/15-job-work-out.md`)
**What it changes** (all additive; no existing row is changed):
- New enum `JobWorkChallanPurpose` (`FRESH`, `REWORK`).
- `job_work_challans`: `orderId` (the order it goes out on; empty on challans from
  before), `purpose` (default FRESH), `reworkOfReturnId` (Phase 3), `eWayRequired`
  and `eWayReason` (the e-way bill check, frozen when it is saved).
- `job_work_challan_lines`: `orderLineId`, `reworkRound` (default 0).
- `items.isToolOrDie` (default false): moulds, dies, screens and frames have no
  section 143 return-by date.
- Foreign keys ON DELETE RESTRICT; indexes on `orderId` and `orderLineId`.

### What you have to do
- `prisma migrate deploy` (never `migrate dev`), then `prisma generate` with the API stopped.
- On live: **applied 11 Dec 2026, 15:46 IST, before the branch was merged (#152)** — docs/16 §13.6.
  Data step 2: read-only on live first; applied only after "APPROVED FOR LIVE".
- At the deploy: run data step 2 (`tools/job-work-backfill.ts`, read-only first, then
  `--apply --confirm-db=<live db>` with the owner's OK). It gives every open challan
  from before a Legacy order. Free-text processes that match no process in Masters →
  Processes are listed first and mapped with `--map="<text>=<code>"`. On the 8 Dec
  copy of live there were no challans at all.

---

## 11 Dec 2026 — Sampling: recycle bin for sample requests

**Migration:** `20261211100000_sample_request_recycle_bin`
**Branch:** `feat/sample-page-layout`
**What it changes** (additive: two empty columns and an index; no existing row
is changed): `sample_requests.deletedAt` and `sample_requests.deletedById`
(both nullable). A request never released can be moved to the recycle bin from
the sample register, restored from Settings → Recycle bin, or deleted for good.
Every existing request has a NULL `deletedAt`, meaning "not deleted".
**Status: applied to the live database on 11 Dec 2026** (after a backup; the
migration count read 176/176). Nothing more to do on live before merging.

---

## 11 Dec 2026 — Sampling: recycle bin for sample requests

**Migration:** `20261211100000_sample_request_recycle_bin`
**Branch:** `feat/sample-page-layout`
**What it changes** (additive: two empty columns and an index; no existing row
is changed): `sample_requests.deletedAt` and `sample_requests.deletedById`
(both nullable). A request never released can be moved to the recycle bin from
the sample register, restored from Settings → Recycle bin, or deleted for good.
Every existing request has a NULL `deletedAt`, meaning "not deleted".
**Status: applied to the live database on 11 Dec 2026** (after a backup; the
migration count read 176/176). Nothing more to do on live before merging.

---

## 5 Dec 2026 — Job Work In: Packed as, Transport master, lots and roll keys

**Migrations:** `20261205100000_customer_grn_line_pack_unit`,
`20261205120000_transport_master`, `20261205140000_customer_grn_lots`
**Branch:** `feat/job-work-in-receiving-lots`
**What they change** (all additive: new tables and empty columns; no existing
row is changed):
- `customer_grn_lines.packUomId` (nullable, → `uom`): what a line's material
  came packed in (Roll, Box, Packet, Set).
- New table `transporters` (the Transport master); `customer_grn.transporterId`
  (nullable). Receipts keep the typed name in `transporter` as before.
- New table `lots`: one inventory lot per material on a receipt.
  `customer_grn.lotNo` / `lotSeq`, `customer_grn_lines.lotId`,
  `customer_grn_rolls.rollNo` / `rollKey` (all nullable or default 0).
- A `JWLOT` number series for every company that has none (prefix JWLOT,
  padding 5, starting at 0). The `LOT` series purchase receipts use is left
  alone. Old Job Work receipts keep their rolls as they are, with no lot.

Two share a timestamp with migrations already on `main` and the shared
database (`20261205100000_grn_lot_no`, `20261205140000_wash_care_master`).
`prisma migrate deploy` applies them anyway, as it applies any migration not
yet recorded; the local test database took these in mixed order.
**Status: not yet applied to the shared database.** Apply with
`prisma migrate deploy` from a clean copy of the branch, before merging.
Tested on the local test database.

---

## 5 Dec 2026 — Wash care: a list in Dropdown Lists, styles keep names

**Migration:** `20261205140000_wash_care_master`
**Branch:** `feat/wash-care-master`
**What it changes:** rows only, no schema.
- The 14 wash care that were built in (Machine wash 30°, Hand wash, Do not
  iron…) added to `dropdown_values` under the list `WASH_CARE`, each with its
  old code as the symbol it prints (`behavesAs`), in the style form's old
  order. One already there under the same name (any case) is skipped.
- `styles.washCare`: each old code (`WASH_30`) becomes its name
  (`Machine wash 30°`), order kept; anything else kept; the same one twice
  kept once. Only styles still holding an old code are touched. Safe to run
  twice.
**Order: deploy the code first, then migrate straight after.** The code
before this branch refuses names in a style's wash care; this branch's code
reads the old codes as their names. Until the migration runs, the Wash care
list is empty: the style form shows only the wash care a style already has,
and a style saved then holds the names. Those still print their symbols and
the migration leaves them as they are, but run it in the same sitting so
nobody has to work with an empty list.
**Status: applied to the shared database on 5 Dec 2026, after the code was
live** (`prisma migrate deploy` from a clean copy of `main`; status after: up
to date). The 14 are in the Wash care list; no style there had wash care yet,
so no style changed. Tested first on the local test copy (`lderp_demo`): 14
rows added, styles mixing codes, names and a repeat came out as names in order
with the repeat dropped, a second run changed nothing.

---

## 5 Dec 2026 — What each process does, from its name

**Migration:** `20261205160000_process_kinds_by_name`
**Branch:** `fix/routing-cutting-first`
**What it changes:** rows only, no schema. `operations.kind` for the processes
still "Other": a name with QC, quality, inspection, audit or check becomes a
check (first, so "Cutting QC" is a check), then cutting, stitching or sewing,
finishing, ironing or pressing, and packing. A process already given a kind by
hand is not touched. The same rules as the 12 Oct migration, for a database
set up after it: there every process was "Other", Cutting too, and no routing
could be saved ("The first step is cutting.").
**Order: any.** The code does not need it: the routing form now names the
process that is not marked as cutting and offers to mark it.
**On another database,** look first at the processes still "Other" whose
name has "cutting" in it: one like "Thread cutting" (a finishing step) would
become a cutting process. Set such a one's Kind by hand in Masters → Processes
first; the migration then leaves it.
**Status: applied to the shared database on 5 Dec 2026** (the same run as wash
care). Nothing changed there: every process already had its kind (Cutting
cutting, the QC processes checks); Fusing, Embroidery, Kaj Button, Washing and
Job Work stay "Other". Tested first on the local test copy (`lderp_demo`):
Cutting became cutting, the four QC processes checks, and Stitching,
Finishing and Packing their own; the rest stayed "Other".

---

## 5 Dec 2026 — Automatic lot numbers on goods received

**Migrations:** `20261205100000_grn_lot_no`, `20261205110000_grn_lot_backfill`
**Branch:** `feat/auto-lot-numbers`
**What they change:**
- `grn.lotNo` (text, unique, nullable) and `grn.lotSeq` (int, default 0): the
  receipt's own lot, P001-G004-L004-26-27, and the last material number given
  under it.
- New table `lot_renumber_log`: every lot the backfill changed, old beside new.
- Backfill ("Replace all"): every receipt, in GRN number order from the
  first, gets lot L001, L002…; each material on it a lot under that, -01,
  -02, written on its lines (`grn_lines.batchNumber`), its stock ledger rows
  (`stock_ledger.batchNumber`, referenceType GRN…) and its stickers
  (`stock_packages.lotNo`, splits included). Labels only: no quantity, rate,
  date, balance or row count changes. The LOT number series is set to the
  number of receipts, so the next receipt carries on from there. Runs once:
  does nothing if `lot_renumber_log` already has rows.
**Status: applied to the shared database on 5 Dec 2026, before merging**
(`prisma migrate deploy` from a clean copy of the branch). Its 4 receipts got
L001–L004 (GRN-2627-0001 → P004-G001-L001-26-27 … GRN-2627-0004 →
P016-G004-L004-26-27); the 8 LONDON variants on GRN-2627-0002 are 8 items, so
8 material lots, -01 to -08. A before/after snapshot of every quantity, rate,
date and balance was identical. LOT series at 4. Tested first on the local
test database (6 receipts → L001–L006; new receipts then got L007, L008).

---

## 4 Dec 2026 — Packages from Units of Measure: four units, and items and categories

**Migrations:** `20261204120000_pack_units_in_uom_master`, `20261204130000_pack_unit_on_items`
**Branch:** `feat/pack-units-in-uom-master`
**What they change:**
- Rows only: Bundle (bdl), Carton (ctn), Bag (bag) and Packet (pkt) added to
  `uom`, whole numbers (decimalPlaces 0). One already there under the same
  name, its plural or the same symbol (any case) is skipped.
- Two nullable text columns, `items.packUnit` and `item_categories.packUnit`:
  the Sticker package / Usual package picked from Units of Measure. Filled in
  from `packType` where it is Roll, Box, Carton, Bag, Bundle or Packet; "Other"
  stays blank. Nothing else touched.
**Status: applied to the shared database on 4 Dec 2026, before merging**
(`prisma migrate deploy` from a clean copy of the branch; status after: up to
date). All four units added; `packUnit` filled in on 2 items and 5
categories. Tested first on the local test database.

---

## 4 Dec 2026 — Receive goods: the "Packed as" unit's name

**Migration:** `20261204100000_pack_unit_name`
**Branch:** `feat/pack-unit-name`
**What it changes:** two new nullable text columns, `grn_lines.packUnit` and
`stock_packages.packUnit`, holding the unit picked from Units of Measure
("Lump") so the GRN print and the stickers can print it. No default, no
index, no existing row touched (`ADD COLUMN IF NOT EXISTS`). Safe on a live
database.
**Status: applied to the shared database on 4 Dec 2026, before merging**
(`prisma migrate deploy`; status after: 158 of 158, up to date). The API
selects these columns and Render does not migrate on deploy, so this had to
come first. Tested first on the local test database.

---

## 1 Dec 2026 — Sampling: material "From our store"

**Migration:** `20261201140000_sample_material_from_store`
**Branch:** `feat/sampling-store-material`
**What it changes:** the two CHECKs on `sample_materials` are dropped and
re-added wider: `sample_material_source` allows `STORE` beside `PURCHASE` and
`BUYER_SUPPLIED`, and `sample_material_source_owner` allows `STORE` with
`OWNED`. No column, no row, nothing else. Safe on a live database: every
existing row already satisfies the wider checks.
**Status: applied to the shared database on 1 Dec 2026, before merging**
(`prisma migrate deploy`; status after: 154 of 154, up to date). Tested first
on a scratch copy of the pilot database (127.0.0.1:55440).

---

## 25 Nov 2026 — Sampling: the module's tables, and four columns elsewhere

**Migrations (eleven, in this order):**
`20261125100000_sampling_pilot`, `20261125100100_sampling_list_state`,
`20261125100200_sampling_numbering_and_guards`, `20261125100300_sampling_intake`,
`20261125100400_sampling_request_style_backfill`,
`20261125100500_sampling_spec_bom_route`, `20261125100600_sampling_sourcing`,
`20261125100700_sampling_pool`, `20261125100800_sampling_making`,
`20261125100900_sampling_review`, `20261125101000_sampling_cost`.
They were written 14–21 Nov on the local pilot and renamed to 25 Nov when
`main` was merged in, so they sort after main's newest
(`20261124160000_fg_cartons`). Their contents did not change.
**Branch:** `feat/sampling-local`
**Status: not applied to the shared database.** Apply with
`prisma migrate deploy` on the day the pull request is merged, after telling
the team. Never with `migrate dev` or `db push`.

Tried both ways on a scratch database, never the shared one: main's 114
migrations first and then these eleven (the order the shared database will
see), and all 125 from empty. Both end equal to `schema.prisma`, apart from
three differences that were there on `main` before (the
`purchase_order_lines.shortClosedById` and `supplier_payments.reversedById`
foreign keys, the `grn_lines.packQtys` default).

### What changed

New tables, all Sampling's own: `sample_requests`, `sample_rounds`,
`sample_stages`, `sample_materials`, `sample_events`, `sample_attachments`,
`sample_closeouts`, `sample_works`, `sample_transfers`, `sample_job_works`,
`sample_job_returns`, `sample_dispatches`, `sample_charges`.

Existing tables:

| Table | Change |
|---|---|
| `styles` | `stage` (new enum `StyleStage`: DEVELOPMENT, PRODUCTION), not null, **default PRODUCTION**, indexed. Every existing style is PRODUCTION, so nothing changes for them. |
| `warehouses` | `purpose` (new enum `WarehousePurpose`: GENERAL, SAMPLING), not null, **default GENERAL**. Every existing store stays GENERAL. |
| `purchase_order_lines` | `sampleMaterialId` (nullable, indexed, foreign key to `sample_materials`, on delete restrict) and `sampleOverReason` (nullable text). Empty on every existing line. |
| `permissions` | Seven rows for module `sampling` (view, create, edit, delete, approve, export, post); skipped if already there. |
| `number_series` | `SAMPLE` and `SDC` (sample delivery challan) for each company, starting at 0; skipped where a company has one. |

The other `UPDATE`s touch only the new sample tables, which are empty on the
shared database.

### What you have to do

Nothing until it is applied. After that, nothing changes for anyone:
Sampling stays off until a server sets `SAMPLING_ENABLED=true` (API) and
`NEXT_PUBLIC_SAMPLING_ENABLED=true` (web). How to switch it on is in
[the sampling handover](docs/10-sampling-handover.md#13-what-is-left-before-switching-it-on).
If your branch has its own migrations dated after 25 Nov 10:10, nothing to
do; if earlier, `prisma migrate deploy` still applies both sets.

---

## 15 Oct 2026 — routings: fabric, who made and changed each one

**Migration:** `20261020100000_routing_fabric_and_editor`. The folder is dated
20 Oct only so it sorts after main's 19 Oct migrations.
**Branch:** `feat/routing-fabric-and-edits`
**Status: applied to the shared database on 15 Oct.** Nobody needs to apply it.
Dry-run first inside a transaction that was rolled back, then applied with
`prisma migrate deploy`.

### What changed

| Table | Change |
|---|---|
| `routings` | Three new nullable columns, each with a foreign key that is set to null if the item or user goes: `fabricItemId` (→ `items`, indexed), the fabric the garment is cut from; `createdById` and `updatedById` (→ `users`), who made the routing and who saved it last |

The two people columns were filled from the audit log where it had a record:
the CREATE entry's user, and the latest entry's user. Only the two test
routings (ZZTEST-RT-01, -03) had any. The 5 seeded routings stay empty until
somebody saves them. `updatedAt` was not touched. `code` is unchanged and still
unique; the API now makes it, so it is no longer typed.

### What you have to do

Nothing, unless your branch has no copy of this folder. Then `prisma migrate
dev` will offer to drop the columns. Say no; `prisma migrate deploy` is safe.

---

## 12 Oct 2026 — routings by style: start and stop each step

**Migration:** `20261012200000_style_step_runs`
**Branch:** `feat/masters-routing-style-tracker`
**Status: applied to the shared database on 12 Oct.** Nobody needs to apply it.
Dry-run first inside a transaction that was rolled back, then applied with
`prisma migrate deploy`.

### What changed

| Table | Change |
|---|---|
| `style_step_runs` | New. One row per style per process on its routing: when the step was started and stopped, and by whom; left out, with why; a note. `occurrence` tells apart a process that appears twice on one route. The routing, its version, and the step's name and place when first touched are kept for the record |

Keyed by process rather than by routing step on purpose: saving a routing
writes its steps afresh, so a link to a step would be lost on the next edit.
Nothing existing changes, and no rows were written.

### What you have to do

Nothing, unless your branch has no copy of this folder. Then `prisma migrate
dev` will offer to drop the table. Say no; `prisma migrate deploy` is safe.

---

## 12 Oct 2026 — production: routings, the floor's ledger, job cards

**Migrations:**
`20261012120000_production_routing_flow`,
`20261012130000_number_series_fg_quote_receipt`,
`20261012150000_job_cards`,
`20261012160000_transfer_from_step_required`
**Branch:** `feat/production-routing-flow` (stacked on `feat/job-work-flow-gaps`)
**Status: applied to the shared database on 12 Oct with `prisma migrate deploy`.**
Nobody needs to apply them.

### What changed

- New enums `ProcessKind`, `StepExecution`, `StepSkip`, `WipBucket`,
  `WipEventType`, `TransferStatus`, `JobWorkOrderStatus`.
- `operations`: `kind`, `defaultExecution`, `instructions`. `routings`:
  `category`, `version` (default 1), and `styleId` now optional — a routing
  can be for a category or any style. `routing_steps`: `execution`, `skip`,
  `instructions`.
- `manufacturing_orders`: `routingId`, `routingVersion`, `progress`, `heldAt`,
  `heldById`, `holdReason`. `cutting_orders`: `moLineId`, `lotNo`, `ratio`,
  `cutterName`, `bundleSize`, `plannedBreakup`.
- New tables `mo_steps`, `production_bundles`, `wip_events`, `wip_entries`,
  `process_transfers`, `process_transfer_lines`, `job_work_orders`,
  `job_cards`. `process_transfers.jobCardId` (SET NULL).
- Number series **FGR**, **QT** and **RCPT** inserted for any company that had
  none — nothing else could create them.
- `20261012150000` made one job card for each line of every order already on
  the floor. It also made `process_transfers.fromStepId` and
  `process_transfer_lines.bundleId` optional; `20261012160000` made them
  required again — no row was ever written without them.

Nothing is dropped. On a branch without these folders, `prisma migrate dev`
will propose dropping all of it. Say no.

## 11 Oct 2026 — cutting against the fabric, floor returns, job-worker damage

**Migration:** `20261011180000_cutting_floor_return_jw_debit`
**Branch:** `feat/job-work-flow-gaps`
**Status: applied to the shared database with `prisma migrate deploy`.**
Nobody needs to apply it.

### What changed

- `material_requisition_lines.returnedQty`, default 0: what came back from the
  floor.
- `cutting_orders.createdById`, and foreign keys on its fabric, panel item and
  panel store.
- `purchase_notes.jobWorkReturnId`: a debit note on a job worker for what it
  damaged.

Nothing is dropped and no row changes.

## 11 Oct 2026 — sales quotations and credit notes

**Migration:** `20261011090000_sales_quotes_and_credit_notes`
**Branch:** `feat/sales-phase4` (stacked on `feat/production-orders`)
**Status: applied to the shared database with `prisma migrate deploy`.**
Nobody needs to apply it.

### What changed

- New `sales_quotations` and `sales_quotation_lines` (with `bomCost`, the
  BOM cost per piece when quoted). `sales_orders.quotationId` (SET NULL).
- `credit_notes`: `type` (RETURN / ADJUSTMENT, default RETURN), `warehouseId`,
  `placeOfSupplyCode`, `taxableAmount`, `onAccount`, `createdById`, cancel
  fields. `credit_note_lines`: `invoiceLineId`, `cgst`, `sgst`, `igst`. New
  `credit_note_line_sizes`.
- `sales_invoices.creditedAmount`, default 0.

Nothing is dropped and no row changes (no quotations or credit notes existed).
Quotations need a **QT** number series; credit notes use the existing **CN**.

## 10 Oct 2026 — manufacturing orders raised from sales orders

**Migration:** `20261010210000_mo_from_sales_order`
**Branch:** `feat/production-orders` (stacked on `feat/sales-dispatch`)
**Status: applied to the shared database on 10 Oct with `prisma migrate deploy`.**
Nobody needs to apply it.

### What changed

- `mo_lines.soLineId` (the sales order line it makes, SET NULL) and
  `mo_lines.bomId` (the approved BOM its materials come from, SET NULL).
- `manufacturing_orders.closedAt`, `closedById`, `closeReason`: closed with a
  reason, never deleted.
- `finished_goods_receipts.moId`: packed garments booked in against a
  manufacturing order, which is how its packed pieces are counted.

Nothing is dropped and no row changes (no manufacturing orders existed).

## 10 Oct 2026 — payments received from customers

**Migration:** `20261010180000_sales_receipts`
**Branch:** `feat/sales-dispatch`
**Status: applied to the shared database on 10 Oct with `prisma migrate deploy`.**
Nobody needs to apply it.

### What changed

- `payment_receipts`: `bankAccountId`, `chequeNo`, `clearedAt`, `tdsAmount`
  and `onAccount` (both default 0), `status` (POSTED / REVERSED, default
  POSTED), `createdById`, `reversedAt`, `reversedById`, `reversalReason`.
  The old single `invoiceId` stays, unused by new receipts.
- New `payment_receipt_allocations` (one row per invoice a receipt settles:
  cash and TDS) and `payment_receipt_attachments`.
- `sales_invoices.tdsAmount`, default 0: TDS the customer deducted, which
  settles the invoice like cash.

Nothing is dropped and no row changes (both tables were empty). Receipts need
an **RCPT** number series in Settings → Company → Document numbering.

## 10 Oct 2026 — sales invoices raised from a challan

**Migration:** `20261010150000_sales_invoice_from_challan`
**Branch:** `feat/sales-dispatch`
**Status: applied to the shared database on 10 Oct with `prisma migrate deploy`.**
Nobody needs to apply it.

### What changed

- `sales_invoices`: `dcId` (the challan it bills, foreign key, SET NULL),
  `billingAddress`, `shippingAddress`, `transporter`, `vehicleNumber`,
  `lrNumber`, `eWayBillNumber`, `eWayBillDate`, `otherCharges` (default 0),
  `terms`, `createdById`, `cancelledAt`, `cancelledById`, `cancelReason`.
- `sales_invoice_lines.soLineId`: the order line each invoice line bills.

Nothing is dropped and no row changes (the table was empty). On a branch
without this folder, `prisma migrate dev` will propose dropping these columns.
Say no.

## 10 Oct 2026 — sales order details, charges and files

**Migration:** `20261010120000_sales_order_details`
**Branch:** `feat/sales-dispatch`
**Status: applied to the shared database on 10 Oct with `prisma migrate deploy`.**
Nobody needs to apply it.

### What changed

- `sales_orders`: `billingAddress`, `reference`, `terms`, and `otherCharges`
  (default 0) — what the old ERP's order carried and ours did not.
- `sales_order_lines`: `gender`, `fabric`, `printName`, `description`, and
  `taxExempt` (default false).
- New `sales_order_charges` (transport, freight, packing — one row per charge
  type, each with its own GST, like `purchase_order_charges`) and
  `sales_order_attachments` (files, like `purchase_order_attachments`).

Nothing is dropped and no row changes. On a branch without this folder,
`prisma migrate dev` will propose dropping all of it. Say no.

## 9 Oct 2026 — finished goods by size, into stock and out on a challan

**Migration:** `20261009180000_sales_dispatch_and_fg_stock`
**Branch:** `feat/sales-dispatch` (stacked on `feat/sales-orders`)
**Status: applied to the shared database on 9 Oct with `prisma migrate deploy`.**
Nobody needs to apply it.

### What changed

- `stock_ledger.sizeId`, nullable, a size. A finished garment's stock is kept
  per size; everything else passes no size and keeps one balance per item. All
  48 balances in the database read the same through `stock.service` after it.
- New `finished_goods_receipts` and `finished_goods_receipt_lines`: packed
  garments into the finished-goods store, by size, with the rate per piece and
  where it came from (approved BOM cost, else standard rate).
- `delivery_challans`: customer, store, delivery address, cartons, packing
  note, who made / dispatched / cancelled it and when. `delivery_challan_lines`:
  the order line and item, and a note when more went than was pending. New
  `delivery_challan_line_sizes`.
- `sales_order_line_sizes.deliveredQty`, default 0.

Nothing is dropped and no row changes. A size with stock, a receipt or a
challan row against it can no longer be deleted (foreign key RESTRICT). On a
branch without this folder, `prisma migrate dev` will propose dropping all of
it. Say no.

## 9 Oct 2026 — sales orders: sent, released, cancelled, short-closed, amended

**Migration:** `20261009120000_sales_order_lifecycle`
**Branch:** `feat/sales-orders`
**Status: applied to the shared database on 9 Oct with `prisma migrate deploy`.**
Nobody needs to apply it.

### What changed

Ten nullable columns on `sales_orders`: `sentForApprovalAt`, and who / when /
why for a credit release (`creditReleasedById`, `creditReleasedAt`,
`creditReleaseReason`), a cancellation (`cancelledById`, `cancelledAt`,
`cancelReason`) and a short-close (`shortClosedById`, `shortClosedAt`,
`shortCloseReason`). The three user columns are set null if the user goes.
`sales_order_lines.hsnCode`, nullable. A new table, `sales_order_revisions`:
one row per earlier version of an amended order (`soId`, `version`, the whole
order as `snapshot`, `reason`, `changedById`, `changedAt`), unique on
`soId` + `version`.

Nothing is dropped and no row changes. On a branch without this folder,
`prisma migrate dev` will propose dropping all of it. Say no.

Only drafts with `sentForApprovalAt` set now reach Pending Approvals. No sales
order existed when this was applied, so none was left out.

## 29 Sep 2026 — an item category's department

**Migration:** `20260929140000_category_department`
**Branch:** `test/masters-inventory`
**Status: applied to the shared database on 29 Sep with `prisma migrate deploy`.**
Nobody needs to apply it.

### What changed

`item_categories.departmentId`, nullable, with a foreign key to `departments`
that sets it null if the department is deleted, and an index. The department
that normally uses what is filed under the category; a new item in it starts
with that department. On a branch without this folder, `prisma migrate dev`
will propose dropping it. Say no.

Filled in afterwards through the API (so each change is audited): every
sub-category took the department its items already use, or its main
category's where it had no items. Main categories are left empty and show
their sub-categories'.

## 29 Sep 2026 — a requisition can be cancelled, or closed part issued

**Migration:** `20260929100000_requisition_close`
**Branch:** `test/masters-inventory`
**Status: applied to the shared database on 29 Sep with `prisma migrate deploy`.**
Nobody needs to apply it.

### What changed

Three nullable columns on `material_requisitions`: `closedAt`, `closedById` (a
user, set null if the user goes) and `closeReason`. No row changes. On a branch
without this folder, `prisma migrate dev` will propose dropping them. Say no.

### Why

A requisition could be waiting, approved or refused, and nothing else. One that
was no longer wanted sat on the list for ever as "approved, not collected", and
one handed over in part could never be finished. Cancelled is a different fact
from refused (the person who raised it withdrew it, or the store closed it), so
it has its own columns rather than borrowing `REJECTED`. A requisition with part
issued and the rest closed keeps `issuedAt` empty and `closedAt` set.

## 28 Sep 2026 — an item's department

**Migration:** `20260928150000_item_department`
**Branch:** `test/masters-inventory`
**Status: applied to the shared database on 28 Sep with `prisma migrate deploy`.**
Nobody needs to apply it.

### What changed

`items.departmentId`, nullable, with a foreign key to `departments` that sets it
null if the department is deleted, and an index. The department that normally
uses the item: fabric to Cutting, thread to Stitching. On a branch without this
folder, `prisma migrate dev` will propose dropping it. Say no.

## 28 Sep 2026 — a customer's material in, and our fabric out to a job worker

**Migration:** `20260928140000_customer_material_and_job_work`
**Branch:** `feat/inventory-job-work`
**Status: already applied to the shared database.** Nobody needs to apply it.

### What changed

Six new tables, one new enum, one new enum value, two new columns. Nothing was
renamed, dropped or emptied.

| Table | Holds |
|---|---|
| `customer_grn` / `customer_grn_lines` | A customer's own material received in for us to work on |
| `job_work_challans` / `job_work_challan_lines` | Our fabric sent out to an outside unit |
| `job_work_returns` / `job_work_return_lines` | What came back, and what was wasted |

Plus `JobWorkStatus`, a `CUSTOMER_MATERIAL` value on `TransactionType`, and
`ownership` / `ownerCustomerId` on `material_requisition_lines`.

Two new number series, `CGRN` and `JWR`, added by `pnpm db:seed`, which is safe —
it only fills in what is missing. `JW` already existed and is the outward challan.

### The two columns are the important part

Without `ownership` on a requisition line, a request for a customer's fabric
would be issued out of our own balance of the same cloth: theirs would sit in the
godown unusable and ours would quietly go missing. Building the inward document
without this would have been a one-way door. They default to `OWNED`, which is
what every line written before today meant.

### Written by hand, like the two before it

The live database still carries tables and columns from unmerged branches —
purchase enquiries, purchase returns, BOM costing — that `migrate dev` wants to
drop. This file was generated by diffing `main`'s schema against the branch's, so
it holds only its own statements, and was applied with:

```bash
npx prisma db execute --file prisma/migrations/20260928140000_customer_material_and_job_work/migration.sql --schema prisma/schema.prisma
npx prisma migrate resolve --applied 20260928140000_customer_material_and_job_work
```

Checked before applying: no DROP, no DELETE, no TRUNCATE, and no existing row
touched.

---

## 28 Sep 2026 — BOM costing and pricing

**Migration:** `20260928100000_bom_costing_and_pricing`
**Branch:** `feat/masters-bom-costing`
**Status: applied to the shared database on 28 Sep.** Nobody needs to apply it.
It was dry-run first inside a transaction that was rolled back, then applied with
`prisma migrate deploy`.

### What changed

| Table | Change |
|---|---|
| `bom` | New `overheadCost`, `costPerPiece`, `marginPercent`, `sellingPrice`, `pricedById`, `pricedAt` |
| `bom_lines` | New `customerSupplied` (default false). **Unused:** the "supplied by customer" tick it was for was removed from the form on the same day, before merging. Every row is false and no code reads it. Dropping it would need another migration |
| `bom_cost_lines` | New table: a BOM's labour and overhead rows (kind, name, optional department, ₹ per piece or %, the typed value, the worked-out amount) |

Two new enums: `BOMCostKind` (LABOUR, OVERHEAD) and `BOMCostBasis` (PER_PIECE, PERCENT).

### Rows it touched

Labour used to be read off a BOM's linked routing. The migration wrote each rated
routing step as a labour row, so no BOM's labour changed. On 28 Sep that was one BOM:
LD-SH-2601 White, 9 rows, ₹70.50. It also set `costPerPiece` to material + labour
and `overheadCost` to 0 on every BOM with a cost. Nothing was dropped or renamed.

### What you have to do

Nothing, unless your branch has no copy of this folder. Then `prisma migrate dev`
will offer to drop the new table and columns. Say no; `prisma migrate deploy` is safe.

---

## 19 Sep 2026 — an item can be a style in one colour

**Migration:** `20260919120000_item_style_colour`
**Branch:** `feat/masters-item-style-colour`
**Status: already applied to the shared database.** Nobody needs to apply it.

### What changed

Two new columns on `items`:

| Column | Holds |
|---|---|
| `styleId` | Which style this item is, for a finished good |
| `color` | Which of that style's own colours |

A unique index on `(styleId, color)`, so two items can never be the same
style in the same colour, and a foreign key from `styleId` to `styles`, set
to `NULL` if the style is ever removed.

**Nothing existing was changed, renamed or deleted.** Both columns are
optional. No existing row was touched, so the migration could not have
broken anything already there.

### Why it was needed

A sales order, a manufacturing order and an invoice all need to find "this
style in this colour" as one sellable item. Until now `Item` had no link to
`Style` at all — only `BOM` did, and only through the style, not a colour.
The rule that the chosen colour must actually be one of the style's own
`colors[]` cannot live in the database — it needs a lookup — so it is
enforced in the API (`assertItemStyleColorValid` in
`apps/api/src/lib/itemStyleColor.ts`), not here.

### The four existing finished-goods items

They keep `styleId` and `color` blank, same as the four BOMs that kept a
blank colour before this. Guessing which of "Men's Formal Shirt", "Men's
Casual Check Shirt" and so on maps to which real style and colour would be
worse than leaving it for someone who knows the product line to set
deliberately. The next time one of them is opened and saved, the form will
ask for both.

### What you have to do

Nothing to the database. On your own machine, once the branch is merged:

```bash
git pull
pnpm install
pnpm db:generate     # stop the API first — Windows locks the Prisma engine file
```

### One thing worth knowing

While this migration was being written, the shared database had already
moved well ahead of `main` and even ahead of the BOM branch — 15 migrations
from `feat/purchase` and related GRN/purchase-order branches, three of them
applied that same day. None of them touch `items`, and `prisma migrate
deploy` only ever applies what is locally pending — it does not care what
else has already landed — so this went in cleanly regardless. If your
`prisma migrate status` shows migrations you don't recognise, that is very
likely this: check with the team before assuming it is drift you caused.

`feat/purchase` merged into `main` shortly after this migration was applied
(PR #13). This branch was then merged forward from `main` to pick that up —
see the entries below for everything that landed with it.

---

## 17 Sep 2026 — one bill of materials per colour, and a department on each line

**Migration:** `20260917100000_bom_colour_and_process`
**Branch:** `feat/masters-bom-colour-and-process` (stacked on `feat/masters-bom-size-routing-status`)
**Status: applied to the shared database on 17 Sep, during the migration hold.**
Nobody needs to apply it.

### Applied during the hold — deliberately

On 16 Sep the team agreed nobody runs a migration until `main` catches up with the
database. This one went in anyway, on 17 Sep, so the colour and department work
could be tested; that was a decision, not an accident. It is five statements, adds
two columns, and touches no rows. The folder is pushed on the branch above, so the
database can still be rebuilt from the repository.

What it means for everyone else: **`main` is one more migration behind the database.**
On any branch without this folder, `prisma migrate dev` will propose dropping
`bom.color` and `bom_lines.departmentId`. Say no. `prisma migrate deploy` is safe.

### What changed

| Table | Change |
|---|---|
| `bom` | New `color` column. The unique key becomes style + colour + version, so White v1.0 and Dusty Blue v1.0 of one style are two BOMs |
| `bom_lines` | New `departmentId` — the department that draws the component from the store |

The old `bom_styleId_version_key` index is dropped only so the wider one can replace
it. No rows are added, changed or removed.

### Why one BOM per colour

The production team, accounts, and the people who use the old ERP asked for it: a
white shirt and a dusty blue one take different cloth, and the old system made one
BOM per colourway. Approving a BOM now retires the previous approved one **of the
same colour only** — approving White must leave Dusty Blue alone.

### The four BOMs already in the database

All four keep a blank colour. Each belongs to a style offered in two or three
colours, so there is no single right colour to fill in, and guessing would be worse
than a blank. The screen marks them **Colour not set**. To give one its colours,
copy it to each colour, change the fabric line, approve each copy, and retire the
original.

### Why the department

A material requisition is always raised by one department. With the department on
each BOM line, an order's materials can be asked for stage by stage — Cutting takes
the fabric, Stitching the thread and labels, Packing the cartons — instead of all
at once. It is optional; the screen flags lines where it is missing.

### Written by hand, like the one before

`migrate dev` would also drop columns belonging to the unmerged `feat/purchase`
branch, which are live in the database. This migration holds only its own five
statements.

---

## 16 Sep 2026 — the bill of materials gains sizes, a routing and a status

**Migration:** `20260916104500_bom_size_routing_and_status`
**Branch:** `feat/masters-bom-size-routing-status`
**Status: already applied to the shared database.** Nobody needs to apply it.

### What changed

One new table and seven new columns. Nothing was renamed, dropped or emptied.

| Table | Change |
|---|---|
| `bom_line_sizes` | New. One row per size whose consumption differs from the line |
| `bom` | `routingId`, `baseSizeId`, `status`, `approvedById`, `approvedAt`, `copiedFromId`, `labourCost` |
| `bom_lines` | `component` — which part of the garment, "Body", "Collar" |

Plus an index on `bom.status` and the two foreign-key indexes `bom_lines` never
had, so a BOM read stops being a sequential scan.

### The backfill, and what it deliberately left alone

`status` defaults to `DRAFT`. Left at that, every BOM already being costed
against would read as a draft nobody had agreed to, so the migration promotes
the settled ones:

```sql
UPDATE "bom" b SET "status" = 'APPROVED'
WHERE b."isActive"
  AND (SELECT count(*) FROM "bom" x
       WHERE x."styleId" = b."styleId" AND x."isActive") = 1;
```

Only where a style has **exactly one** active BOM. Where two are active there is
no way to tell which one the floor is working to, and those stay `DRAFT` for a
person to decide — guessing would be the very ambiguity the column exists to
end. All four BOMs on the database were unambiguous and are now `APPROVED`.

### Why this migration was written by hand

`prisma migrate dev` could not be used. The live database carries leftovers that
no branch defines any more — `purchase_order_attachments`, and
`enquiryNo` / `enquiryDate` / `reference` / `remark` / `deliveryCustomerId` on
`purchase_orders`, plus `grnLineId` on `purchase_invoice_lines` and a couple of
`createdById` columns. They date from the init migration that went in through
the Supabase connector. Prisma wants to drop all of them.

**They are all empty** — checked before this went in — so clearing them up is
safe whenever somebody wants to. It just is not a bill-of-materials job, and
burying it inside this migration would have been a nasty surprise in the pull
request. Until then, expect `migrate dev` to keep proposing those drops. Say no.

### One thing that nearly went wrong

Before this, `main` did not have the stock-documents models, but the database
did. Running `migrate dev` from `main` would have dropped `stock_transfers` and
`stock_adjustments` with their lines — real rows, and 61 `stock_ledger` entries
beside them. `feat/inventory-stock-documents` has now been merged into `main`,
which is what closed that gap. Worth remembering that `prisma migrate status`
says "up to date" in exactly that situation: it checks which migrations ran, not
whether the schema still matches.

---

## 23 Sep 2026 — a separate right to post

**Migration:** none. This is a seed change.
**Branch:** `fix/purchase`
**Status: already applied to the shared database.** Nobody needs to apply it.

### What changed

`post` was added to the permission matrix, so it now runs seven actions across
thirteen modules — 91 rows rather than 78. Only one route guards on it:
posting a purchase note.

| Role | `purchase:post` |
|---|---|
| Admin | yes (and short-circuits everything anyway) |
| MD | yes |
| Accounts Manager | **yes — this is the point of the change** |
| Store Manager | yes, via its existing `full('purchase')` |

### Why not just use `approve`

The accounts desk has to put a debit or credit note through the books. Under
the old matrix that meant granting them `purchase:approve` — which would also
have let them approve purchase orders, because permissions are per module and
not per document. A purchase manager agreeing that the mill is owed money and
accounts deciding when it comes off the payable are two different decisions by
two different desks, and docs/04-business-rules.md keeps them apart.

Verified over HTTP with a throwaway Accounts user, since none is seeded with a
known password:

```
approve -> 403  purchase:approve
create  -> 403  purchase:create
post    -> 200  "ZZTEST-P1 posted. PB-2627-0001 now stands at ₹19,300."
```

The user, its audit row and the fixture note were removed afterwards.

### How it was applied

`seedCore` is upserts throughout, so from `packages/database`:

```bash
npx tsx prisma/seed.ts
```

It rewrites no data — it adds the thirteen new permission rows and the grants.

## 23 Sep 2026 — debit and credit notes against a supplier

**Migration:** `20260923090000_purchase_debit_credit_notes`
**Branch:** `fix/purchase`
**Status: already applied to the shared database.** Nobody needs to apply it.

### What changed

Purely additive. Three new tables, four new enums, one new column. **Nothing
was renamed and nothing was dropped**, which was a deliberate choice — see
below.

| Table | Holds |
|---|---|
| `purchase_notes` | One row per debit or credit note against a supplier |
| `purchase_note_lines` | What is coming off, each pointing at the bill line it adjusts |
| `purchase_note_attachments` | The evidence — rejection report, photo, their note |

| Column | Holds |
|---|---|
| `purchase_invoices.noteAdjustment` | Net effect of POSTED notes. `NOT NULL DEFAULT 0` |

New enums: `PurchaseNoteType`, `PurchaseNoteReason`, `PurchaseNoteEffect`,
`PurchaseNoteStatus`.

The migration also inserts an `SCN` numbering series for every company that has
none, taking the financial year from `company.currentFY`. Its own series rather
than the existing `CN`, which belongs to the sales credit note — that is an
outward document whose numbering has to be unbroken under Rule 46, and sharing
it would punch holes in it from the purchase office.

### Why `debit_notes` is still there

`PurchaseNote` replaces `DebitNote` entirely. Nothing in the application reads
or writes the old two tables any more. They were **not** dropped, and the models
are still in `schema.prisma` under an `AWAITING REMOVAL` banner, because the API
deployed on Render runs from `main` — and `main`'s `billInclude` joins
`debit_notes` on **every read of a purchase bill**. Dropping or renaming that
table would have broken the live bill list and every bill detail on the deployed
site, days before the branch that replaced it merges.

Both old tables were empty when this ran, so nothing had to be migrated across.

**When this branch merges and Render redeploys:** delete `DebitNote`,
`DebitNoteLine` and their three relation fields — `Supplier.debitNotes`,
`Item.debitLines`, `PurchaseInvoice.debitNotes` — and let the next migration
drop the tables.

### The one behaviour change outside the new tables

`syncBillFromPayments` in `purchase.routes.ts` now subtracts `noteAdjustment`
alongside TDS when working out what is left to settle:

```
settleable = totalAmount − tdsAmount − noteAdjustment
```

`syncBillAdjustments` in `purchaseNote.service.ts` computes the same figure from
the other end. **The two must agree.** If they ever diverge the balance will
flip every time a note or a payment is touched.

### How it was applied

From `packages/database`, on 23 Sep 2026:

```bash
PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK=true npx prisma migrate deploy
```

The environment variable is needed because the advisory lock Prisma takes does
not survive Supabase's connection pooler — without it the deploy times out
after ten seconds on `pg_advisory_lock`.

### A note on the shared database's drift

Unrelated to this change, and found while generating the migration:
`prisma migrate diff --from-schema-datasource` reports that the live database
still has `bom.approvedById`, `bom.status`, `bom.color`, `items.styleId`,
`items.color` and the `bom_line_sizes` table, none of which `schema.prisma`
declares any more. `prisma migrate status` says "up to date" because it only
compares migration *names*.

This migration was generated by diffing schema against schema, so it carries
none of that. But the next person who runs `prisma migrate dev` will be offered
a migration that **drops those columns and that table**. Worth settling before
somebody accepts it without reading.

---

## 22 Sep 2026 — a record may not outlive what it describes

**Migration:** `20260922160000_purchase_integrity_and_payment_reversal`
**Branch:** `fix/purchase`
**Status: already applied to the shared database.** Nobody needs to apply it.

### What changed

Three foreign keys moved from `ON DELETE SET NULL` to `ON DELETE RESTRICT`, and a
supplier payment gained a status so it can be reversed rather than deleted.

| Key | Was | Now |
|---|---|---|
| `purchase_invoice_lines.grnLineId` | SET NULL | RESTRICT |
| `grn_lines.poLineId` | SET NULL | RESTRICT |
| `supplier_payments.invoiceId` | SET NULL | RESTRICT |

| Column | Holds |
|---|---|
| `supplier_payments.status` | `POSTED` or `REVERSED`. `NOT NULL DEFAULT 'POSTED'` |
| `reversedAt`, `reversedById`, `reversalReason` | Who reversed it, when, and why |

Plus a check constraint, `supplier_payments_reversal_is_explained`: a row marked
REVERSED must carry all three. A reversal with no reason is unauditable, and
the database is the only place that can insist on it.

### Why the three keys

Every one of them had a guard in the API that could never fire.

The goods receipt delete route catches Postgres error P2003 and answers
"that receipt has a bill matched against it — remove it from that bill
first." P2003 was impossible: the database nulled the bill line instead. So
the receipt went, its stock came back out, and the bill kept a line pointing
at nothing — never three-way matched again, with nothing on it to say why.

That was proved in a rolled-back transaction before the change, and the same
script proves it shut after:

```
DELETE receipt  -> REFUSED by the database (P2003). Hole shut.
DELETE PO line  -> REFUSED by the database (P2003). Hole shut.
REVERSED with no reason -> REFUSED by the check constraint.
```

### The one thing that had to change with it

Correcting a goods receipt used to delete every line and write fresh ones,
which gave each a new id. Under the restrict key that would have refused any
edit to a receipt that had been billed — including correcting its vehicle
number. So the receipt patch now diffs: a line still on the receipt keeps its
identity and is updated in place, only a line genuinely gone is deleted, and a
line a bill is holding cannot go at all.

It also now refuses to correct a line *down* below what a bill already claims:

> Collar Clip is billed at 650 on PB-2627-0001, so this receipt cannot be
> corrected down to 400. Correct the bill first.

That check never existed. `checkAgainstReceipts` asks whether a bill is running
ahead of its receipts; nothing asked whether a receipt was being corrected
back behind its bills.

### How it was applied

From `packages/database`, on 22 Sep 2026:

```bash
npx prisma db execute --file prisma/migrations/20260922160000_purchase_integrity_and_payment_reversal/migration.sql --schema prisma/schema.prisma
npx prisma migrate resolve --applied 20260922160000_purchase_integrity_and_payment_reversal
```

Changing a referential action is a DROP and re-ADD of the constraint. No row
is read or written by it; the re-ADD validates that existing values still
point at rows that exist, which was checked first and found clean — 0 of 2
bill lines and 0 of 2 receipt lines were already orphaned.

Row counts before and after — **identical on every table**: purchase_orders 4,
purchase_order_lines 6, grn 2, grn_lines 2, purchase_invoices 1,
purchase_invoice_lines 2, supplier_payments 0, debit_notes 0, suppliers 17,
items 43, stock_ledger 93, users 5, bom 5, bom_lines 42.

### What you have to do

Nothing to the database.

```bash
git pull
pnpm install
pnpm db:generate     # stop the API first — Windows locks the Prisma engine file
```

Without `db:generate` your Prisma client does not know `supplier_payments.status`
exists and every read of a payment fails.

---

## 22 Sep 2026 — a supplier payment records what the mill's own voucher records

**Migration:** `20260922060000_supplier_payment_voucher_details`
**Branch:** `fix/purchase`
**Status: already applied to the shared database.** Nobody needs to apply it.

### What changes

Four nullable-or-defaulted columns on `supplier_payments`, two foreign keys,
and one new table. Additive only: nothing renamed, nothing dropped, no existing
row rewritten. There are **no payments on the system at all**, so nothing can
be affected either way.

| Column | Holds |
|---|---|
| `warehouseId` | Where the payment is booked — the old ERP's "Location". Empty is head office |
| `bankAccountId` | The account the money left — the old ERP's "Paid Through" |
| `chequeNo` | As written on the cheque |
| `tdsAmount` | Tax withheld from this payment. `DECIMAL(12,2) NOT NULL DEFAULT 0` |

| Table | Holds |
|---|---|
| `supplier_payment_attachments` | The bank advice, the counterfoil, the UTR screenshot |

### Why

Surveyed against the mill's Absolute ERP payment voucher. Its form has ten
boxes; ours had five, and the five that were missing are the ones an accounts
query actually turns on — which account the money left, which cheque it was,
and the papers that prove it. A payment nobody can tie to a line on a bank
statement is a payment nobody can defend.

`chequeNo` is the odd one out: we were already asking for a cheque number and
writing it into `referenceNo`, which sat beside a `chequeDate` that had
nothing to pair with. It has its own column now, and `referenceNo` goes back to
meaning the UTR or transaction reference.

### The two decisions worth knowing

**Both foreign keys are `ON DELETE RESTRICT`, not `SET NULL`.** A payment
that has forgotten which account it came out of cannot be reconciled, and that
is the single thing the record exists to support. Retiring an account or a
store is what their `isActive` flags are for. (This is the same trap that
makes `purchase_invoice_lines.grnLineId` orphan a bill line when a billed
receipt is deleted — worth not repeating.)

**Tax is deducted once.** A bill already carries `tdsSection`, `tdsRate` and
`tdsAmount`, and `syncBillFromPayments` already settles the bill net of it.
The new column is for the other case — the deduction decided at payment time,
which previously had nowhere to go and left the bill sitting part-paid for
ever. The API refuses a payment-level deduction on a bill that already carries
one, and the dialog does not offer the tick there at all.

Both now count toward settling: `balance = (total − bill TDS) − paid −
withheld at payment`.

### Why it is hand-written

Same reason as every entry below. `prisma migrate diff` against the live
database on 22 Sep still wants to:

```sql
DROP TABLE "bom_line_sizes";
DROP COLUMN "styleId";          -- items
DROP COLUMN "approvedById";     -- bom, and seven more
DROP TYPE "BOMStatus";
```

That is the other team's applied work. **The answer is still no.** The SQL in
the migration folder is the four columns, the two keys, the table and its
indexes, and nothing else.

### How it was applied

From `packages/database`, on 22 Sep 2026:

```bash
npx prisma db execute --file prisma/migrations/20260922060000_supplier_payment_voucher_details/migration.sql --schema prisma/schema.prisma
npx prisma migrate resolve --applied 20260922060000_supplier_payment_voucher_details
```

`db execute` runs the file and never diffs the schema, so it cannot offer to
reset anything. `migrate resolve` then records it as applied. Every statement
is guarded with `IF NOT EXISTS`, so running it twice is safe.

Then, with the API stopped — Windows locks the Prisma engine file:

```bash
pnpm db:generate
```

Row counts taken immediately before and again immediately after — **identical
on every table**:

| Table | Before | After |
|---|---|---|
| `purchase_orders` | 4 | 4 |
| `purchase_order_lines` | 6 | 6 |
| `grn` | 2 | 2 |
| `grn_lines` | 2 | 2 |
| `purchase_invoices` | 1 | 1 |
| `supplier_payments` | 0 | 0 |
| `suppliers` | 17 | 17 |
| `items` | 43 | 43 |
| `stock_ledger` | 93 | 93 |
| `users` | 5 | 5 |
| `bom` | 5 | 5 |
| `bom_lines` | 42 | 42 |
| `bank_accounts` | 3 | 3 |
| `warehouses` | 5 | 5 |

The BOM tables the generated diff wanted to drop were checked afterwards and
are all still there: `bom` (5), `bom_lines` (42), `bom_line_sizes` and `items.styleId`
both intact.

The route's own query was then run against the migrated database — the full
`paymentInclude`, and the aggregate the bill-settling math depends on. Both
returned cleanly.

### What you have to do

Nothing to the database.

```bash
git pull
pnpm install
pnpm db:generate     # stop the API first — Windows locks the Prisma engine file
```

Without `db:generate` your Prisma client does not know the four columns exist
and every read of `supplier_payments` fails with `The column
supplier_payments.warehouseId does not exist` — which is exactly what the
Supplier Payments screen showed between the code landing and the SQL running.
Orders, receipts, bills, stock and the masters are unaffected.

---

## 18 Sep 2026 — a goods receipt records the delivery it came from

**Migration:** `20260918064500_grn_delivery_details`
**Branch:** `feat/purchase`
**Status: already applied to the shared database.** Nobody needs to apply it.

### What changes

Fourteen nullable columns on `grn`, and one foreign key. Additive only:
nothing renamed, nothing dropped, no existing row rewritten. There are no
receipts on the system yet, so nothing can even be affected.

| Column | Holds |
|---|---|
| `gateEntryNo`, `gateEntryDate` | The security gate's own record, written before the goods reach the store |
| `challanNo`, `challanDate` | The supplier's delivery challan — the paper that travels with the goods |
| `supplierBillNo` | The bill number as handed over at the gate |
| `supplierInvoiceNo`, `supplierInvoiceDate` | The supplier's invoice, caught on arrival |
| `packageCount` | Bales, cartons or rolls off the vehicle |
| `driverName` | |
| `formNo`, `clientName`, `orderedBy`, `referenceNo` | Reference numbers from other people's systems |
| `createdById` | Who recorded it. Prints as "Prepared By" |

`createdById` is `ON DELETE SET NULL`, not cascade: somebody leaving the mill
must not take the goods receipts they recorded with them.

### Why

Surveyed off the mill's live Absolute ERP on 18 Sep 2026. Every one of these
had a box on its GRN form, and they are what settles a query about a supplier's
bill months later — the gate entry is our own independent trace that a lorry
came, and the challan is what physically travelled with the goods. A receipt
that cannot be tied back to a physical delivery is one nobody can defend.

All of them are optional. The person typing is at the gate with a lorry
waiting, and a receipt refused because the driver's name was blank would put
the stock figure behind the goods.

### Why it is hand-written

`prisma migrate dev` cannot be used. The generated diff for this change was
read first, and alongside the fourteen `ADD COLUMN`s it contained:

```sql
DROP TABLE "bom_line_sizes";
DROP COLUMN "departmentId";
DROP TYPE "BOMStatus";
```

That is the other team's BOM work, which is applied to the shared database and
is still not in this repo's schema. Prisma reads it as drift and offers to
"fix" it by deleting it. **The answer is still no.** The SQL in the migration
folder is the fourteen columns and the key, and nothing else.

### How it was applied

```bash
cd packages/database
npx prisma db execute --file prisma/migrations/20260918064500_grn_delivery_details/migration.sql --schema prisma/schema.prisma
npx prisma migrate resolve --applied 20260918064500_grn_delivery_details
```

`db execute` runs the file and never diffs the schema, so it cannot offer to
reset anything. `migrate resolve` then records it as applied so the next person
is not told it is pending.

Row counts taken immediately before and again immediately after — **identical
on every table**:

| Table | Before | After |
|---|---|---|
| `purchase_orders` | 1 | 1 |
| `purchase_order_lines` | 1 | 1 |
| `purchase_order_charges` | 1 | 1 |
| `grn` | 0 | 0 |
| `grn_lines` | 0 | 0 |
| `purchase_invoices` | 0 | 0 |
| `suppliers` | 17 | 17 |
| `items` | 43 | 43 |
| `stock_ledger` | 61 | 61 |
| `users` | 5 | 5 |

The BOM tables the generated migration wanted to drop were checked afterwards
and are all still there, columns intact: `bom` (16), `bom_lines` (12),
`bom_line_sizes` (6).

### What you have to do

Nothing to the database.

```bash
git pull
pnpm install
pnpm db:generate     # stop the API first — Windows locks the Prisma engine file
```

Without `db:generate` your Prisma client does not know the fourteen columns
exist and every read of `grn` fails with `The column grn.gateEntryNo does not
exist`. Orders, bills, stock and the masters are unaffected.

---

## 8 Sep 2026 — stock transfers and stock adjustments become documents

**Migration:** `20260908102141_add_stock_transfer_and_adjustment_documents`
**Branch:** `feat/inventory-stock-documents`
**Status: already applied to the shared database.** Nobody needs to apply it.

### Read this first

We have **one** database. Everybody's `apps/api/.env` points at the same
Supabase project, so a migration run on one machine is a migration run for
everyone. This one went in on 8 September.

That means the four new tables already exist for you. What you are missing is
only the **code** that uses them, which is on the branch above.

### What changed

Four new tables:

| Table | Holds |
|---|---|
| `stock_transfers` | Moving stock from one of our stores to another |
| `stock_transfer_lines` | What moved, and what it was carried at |
| `stock_adjustments` | A correction after somebody counted the rack |
| `stock_adjustment_lines` | What the book said against what was counted |

Two new numbering series, `STN` for the transfer note and `ADJ` for the
adjustment. They are added by `pnpm db:seed`, which is safe — it only fills in
what is missing.

**Nothing existing was changed, renamed or deleted.** The migration only
creates. No existing table was altered and no data was touched. That is worth
knowing because it means the change could not have broken anything already
there.

### Why it was needed

A stock transfer and a stock adjustment used to leave nothing behind but ledger
rows tagged with the clock:

```
reference: ADJ-1788857668962
```

That points at nothing. There was no way to list what had been corrected this
month, see who did it or why, or reprint the slip that goes with moved goods.
Compare a goods receipt row, which points at a real record you can open as
GRN-2627-0002. The new tables give transfers and adjustments the same footing.

### What you have to do

Nothing to the database. On your own machine, once the branch is merged (or if
you check it out to try it):

```bash
git pull
pnpm install
pnpm db:generate     # stop the API first — Windows locks the Prisma engine file
```

`db:generate` is the one that matters. Without it your Prisma client has no idea
those tables exist and the API will not compile.

### The one thing that could go wrong

**Do not run `pnpm db:migrate` while you are on a branch that does not have this
migration** — `main`, or a branch cut before 8 September.

Prisma compares the database against your local migrations folder. It will find
a migration in the database that is not on your disk, decide the two have drifted
apart, and offer to **reset the database to fix it**. Resetting means dropping
everything: every order, every stock movement, every user.

If you ever see a prompt asking to reset the database, the answer is **no**.
Then pull, or check out the branch that has the missing migration, and try again.

This is exactly why the handbook says to merge a schema change the same day
rather than sit on it. The gap is open until `feat/inventory-stock-documents`
lands.

To check where you stand, read the entries in this file and make sure your
branch has every migration they list:

```bash
ls packages/database/prisma/migrations
```

If one of them is missing from that folder, the database is ahead of you. Get
the missing branch first. Do not migrate.

> **Do not use `prisma migrate status` for this.** It was recommended here and
> it does not work. Run on `main` on 15 Sep 2026, with the database three
> migrations ahead, it printed "Database schema is up to date!" and exited 0.
> It reports migrations you have and the database does not — the opposite of
> the direction that puts the data at risk.
>
> What does show it is a diff against the live database:
>
> ```bash
> cd packages/database
> npx prisma migrate diff --from-schema-datasource prisma/schema.prisma \
>   --to-schema-datamodel prisma/schema.prisma --script
> ```
>
> On a branch that is level this prints "This is an empty migration." If it
> prints `DROP TABLE` for tables somebody else added, you are behind and
> migrating would offer to delete them.

### When the API goes live

Migrations do not run by themselves on the server. After merging a schema
change, somebody has to run:

```bash
pnpm --filter @ld-erp/database migrate:prod
```

That runs `prisma migrate deploy`, which only applies what is pending. It never
resets, which is why it is the right command against anything real.

(This said `migrate:deploy`, which is not a script that exists — the command
would have failed at the moment somebody needed it to work.)

---

## 15 Sep 2026 — a purchase bill points at the goods receipt it settles

**Migration:** `20260915122040_purchase_bill_receipt_match`
**Branch:** `feat/purchase-bills`
**Status: already applied to the shared database.** Nobody needs to apply it.

### What changed

Four additions to tables that were empty, and nothing renamed or dropped:

| Table | Change |
|---|---|
| `purchase_invoice_lines` | `grnLineId` — the receipt line this bill line settles |
| `purchase_invoices` | `createdById` — who booked it |
| `supplier_payments` | `createdById` — who paid it |
| `purchase_invoices` | unique on `(supplierId, supplierInvoiceNo)` |

### Why it was needed

A bill could be booked for more than was ever received, and nothing would
notice. The receipt link makes the three-way match possible — ordered, received
and billed have to agree one row at a time. It sits on the line rather than on
the bill because a supplier routinely bills several deliveries together, and
because a bill line for something never received is exactly the case the match
has to catch.

The unique index stops the same supplier invoice being booked twice, which would
claim the input credit twice. Neither a bill nor a payment recorded who entered
it, so the audit trail could not answer the question it exists for.

### What you have to do

Nothing to the database. On your machine, once the branch is merged:

```bash
git pull
pnpm install
pnpm db:generate     # stop the API first — Windows locks the Prisma engine file
```

---

## 15 Sep 2026 — a purchase order remembers the quotation it answers

**Migration:** `20260915151556_purchase_order_enquiry_and_reference`
**Branch:** `feat/purchase-order-form`
**Status: already applied to the shared database.** Nobody needs to apply it.

### What changed

Four optional columns on `purchase_orders`. Nothing renamed, nothing dropped,
no existing data touched — every order already on the system predates them and
simply has them empty.

| Column | Holds |
|---|---|
| `enquiryNo` | The supplier's quotation number this order answers |
| `enquiryDate` | The date on that quotation |
| `reference` | Whatever the mill needs to quote back — a job number, an indent slip |
| `remark` | An internal note. Not printed on the supplier's copy, unlike `notes` |

### Why it was needed

The first question asked when a price is queried months later is which quote it
came from, and that answer lived only in somebody's email.

### What you have to do

Nothing to the database. Same three commands as the entry above.

---

## 16 Sep 2026 — a supplier can deliver straight to a customer

**Migration:** `20260916102317_purchase_order_deliver_to_customer`
**Branch:** `feat/purchase`
**Status: already applied to the shared database.** Nobody needs to apply it.

### What changed

Two optional columns on `purchase_orders`, and a foreign key.

| Column | Holds |
|---|---|
| `deliveryCustomerId` | The customer the supplier ships to, instead of us |
| `deliveryAddress` | That address as it read the day the order was raised |

Nothing renamed, nothing dropped. Every order already on the system goes to one
of our own warehouses and simply has both empty.

### Why it was needed

It is not only a delivery note — it changes the tax. Goods are taxed where they
are delivered, so a supplier in our own state billing us for goods sent to a
customer in another state raises IGST, not CGST/SGST. The old form had nowhere
to say that, so the split came out wrong on exactly the orders where it mattered.

The address is copied rather than looked up each time, because a customer moves
and an order already sitting with a supplier must not change under it.

### What you have to do

Nothing to the database.

```bash
git pull
pnpm install
pnpm db:generate     # stop the API first — Windows locks the Prisma engine file
```

---

## 16 Sep 2026 — files kept against a purchase order

**Migration:** `20260916103224_purchase_order_attachments`
**Branch:** `feat/purchase`
**Status: already applied to the shared database.** Nobody needs to apply it.

### What changed

One new table, `purchase_order_attachments`. No existing table was touched.

The file itself does **not** live in the database. The row records where the
file sits in object storage, what the person originally called it, its size and
type, and who uploaded it. A blob in a row would slow down every query that
touches the order.

`storagePath` is unique, so two rows can never claim the same file. Deleting an
order takes its attachment rows with it (`ON DELETE CASCADE`); deleting the
*file* is the API's job, not the database's.

### There is also a storage bucket

This migration is only half of it. The files need a private Supabase bucket
named `ld-erp-documents`, limit 50MB, which **already exists** on our project —
it is not created by any migration, so a fresh project would need it made by
hand. The API reads its name from `SUPABASE_BUCKET`, falling back to that.

The bucket must be **private**. A purchase order carries prices and terms, and a
public bucket URL is one that can be guessed, shared and indexed. Every download
goes through a link the API signs, which dies after five minutes.

Two API environment variables are required, and the API returns a plain 501 with
an explanation if they are missing rather than failing oddly:

```
SUPABASE_URL=...
SUPABASE_SERVICE_ROLE_KEY=...
```

The service role key never leaves the server.

### What you have to do

Nothing to the database. Same three commands as the entry above, plus the two
environment variables in `apps/api/.env` if you want uploads working locally.

---

## 16 Sep 2026 — charges, a style number, and the order type on a purchase order

**Migration:** `20260916152235_purchase_order_charges_and_style`
**Branch:** `feat/purchase`
**Status: already applied to the shared database.** Nobody needs to apply it.

### What changed

| Change | Where |
|---|---|
| New table `purchase_order_charges` | transport, freight and dyeing on an order |
| `otherCharges` | `purchase_orders` — a catch-all that carries no GST |
| `styleId` | `purchase_order_lines` — the garment style the material is bought for |

Additive only: two `ADD COLUMN`, one `CREATE TABLE`, and their keys. Nothing
renamed, nothing dropped. Every order already on the system keeps its figures
and simply has no charges and no style.

`poType` was **not** part of this migration. That column has existed since the
first migration; nothing had ever set it, so every order carried the default.
The form writes it now — no schema change was needed.

### Why a table rather than six columns

The old ERP had five fixed charge rows — transport at 5%, freight at 12% and
18%, dyeing at 18% and 5%. Six named columns would have been quicker and would
have baked today's GST rates into column names; the mill has re-rated these
before. `PurchaseOrderCharge` is deliberately the same shape as
`PurchaseInvoiceCharge`, so a charge agreed on the order and the charge that
turns up on the bill can be compared row for row by the three-way match.

The rows on the form are the rows in **Masters → Charges** where "apply on
purchase" is ticked. Add one there and a row appears on the order; change its
GST rate there and the order follows. Two charge types were added to make up
the old form's five: *Freight / Courier (Transporter)* at 12% and *Dyeing
Charges (Processing)* at 18%. Rename them there if the mill words them
differently — nothing in the code matches on the name.

A charge's GST rate is **copied onto the order row** when it is raised, not
read live. A rate corrected in the master next week must not silently change
what an order already sent to a supplier was taxed at.

### How this one was applied, and why it matters

Not with `pnpm db:migrate`. The shared database still had a migration this repo
does not (`20260916104500_bom_size_routing_and_status`), so `prisma migrate
dev` would have compared our schema to the database, found the BOM tables
unexplained, and offered to drop them — 4 BOMs, 39 BOM lines, 5 routings and 46
routing steps of real data.

Instead the SQL was hand-written, checked for destructive statements, applied
with `prisma db execute` — which runs the file and never diffs the schema — and
then recorded with `prisma migrate resolve --applied`. Row counts were taken
before and after and every existing table was unchanged.

**The same warning still stands: do not run `pnpm db:migrate`** until the BOM
migration is in this repo. It sits on `origin/feat/masters-bom-size-routing-status`.

### What you have to do

Nothing to the database.

```bash
git pull
pnpm install
pnpm db:generate     # stop the API first — Windows locks the Prisma engine file
```

---

## 16 Sep 2026 — the style number as the buyer types it

**Migration:** `20260916163807_purchase_order_line_style_no`
**Branch:** `feat/purchase`
**Status: already applied to the shared database.** Nobody needs to apply it.

### What changed

One nullable column, `styleNo`, on `purchase_order_lines`. Additive: nothing
renamed, nothing dropped. Existing lines keep their `styleId` and have no text.

### Why both a text column and the relation

The line already had `styleId`, a relation to the style master, and the form
offered a dropdown. That was the wrong shape for a purchase order: **material
is often bought before the style is set up**, so a dropdown of existing styles
cannot hold what the buyer needs to write.

Free text alone is no better — "SH-1042" and "SH1042" would sit side by side
and stop reconciling against production, which is why the relation was chosen
in the first place.

So both. `styleNo` is whatever was typed and is never dropped. `styleId` is set
only when that text matches a style's code exactly, and is cleared the moment
it stops matching — a stale link would quietly reconcile material against the
wrong garment. The style master's codes are offered in the cell as suggestions,
so the common case still produces a linked line.

Checked both ways on a real order: `LD-SH-2601` kept its text and linked to the
master; `NEW-STYLE-9099` kept its text with no link.

### What you have to do

Nothing to the database.

```bash
git pull
pnpm install
pnpm db:generate     # stop the API first — Windows locks the Prisma engine file
```

---

## 17 Sep 2026 — charges that are a percentage of the order

**Migration:** `20260917051240_charge_type_percent_of_value`
**Branch:** `feat/purchase`
**Status: already applied to the shared database.** Nobody needs to apply it.

### What changed

One column, `percentOfValue`, on `charge_types`. `DECIMAL(5,2)`, `NOT NULL
DEFAULT 0`. Additive: nothing renamed, nothing dropped, and every charge type
already on the system reads 0, which means "typed in by hand" — exactly what
they all did before.

### Why it is not the existing rate

`defaultGstRate` is the **tax charged on** a charge: 5% on dyeing, 18% on
freight. It is not how big the charge is, though the totals box printed it as
"Dyeing Charges @5%" and that reads like a share of the order.

Used as a share it is badly wrong. On a ₹500 order the five purchase charges
would have come to ₹290 — 58% of the order — because freight's 18% GST would
have been read as 18% of the goods. So the size of a charge needed a column of
its own.

### How it behaves

The charge box on a purchase order fills itself in at `percentOfValue` of the
gross total, and the buyer can type over it. Once typed, that box is left alone
for the rest of the order: a supplier quotes what a supplier quotes, and a
figure that snapped back every time a line changed would be unusable. A saved
order's charges are never recalculated — those figures are what was agreed.

Zero means the charge is always typed, which is right for anything quoted per
trip or per kilo rather than against the value of the goods. **Every charge
type is at 0 after this migration**, so nothing changes until the mill sets its
own percentages under Masters → Extra Charges.

### Reversed, same day — the column is now unused

The mill checked its old system: **only CGST and SGST are worked out there.**
Every charge — transport, freight, dyeing — is typed in by hand on each order,
and that is the behaviour it wants.

So the percentage is gone from the form and from Masters → Extra Charges, and
nothing reads `percentOfValue` any more. Every row is 0.

**The column is left in the database.** Dropping it would mean another
migration against the shared database to remove a column that holds nothing
and breaks nothing, and the schema comment says plainly that it is unused. Say
the word if you would rather it went.

### What you have to do

Nothing to the database.

```bash
git pull
pnpm install
pnpm db:generate     # stop the API first — Windows locks the Prisma engine file
```

---

## 17 Sep 2026 — a recycle bin for purchase orders

**Migration:** `20260917053005_purchase_order_recycle_bin`
**Branch:** `feat/purchase`
**Status: already applied to the shared database.** Nobody needs to apply it.

### What changed

Two nullable columns on `purchase_orders`, `deletedAt` and `deletedById`,
plus an index on `deletedAt`. Additive: nothing renamed, nothing dropped. Every
order already on the system has a NULL `deletedAt`, which means "not deleted".

### Why

Deleting a purchase order used to remove the row. Two real orders were lost
that way before this existed. Deleting now marks the row instead, and Settings
→ Recycle Bin lists what is marked, with Restore and Destroy beside each.

Restoring is one field going back to NULL. The lines, the charges and the
attachment files never went anywhere, so nothing has to be rebuilt from a
description of it — which is the whole reason for marking rather than copying
the order somewhere else first.

### The part that needed care

A soft delete is only as good as the filtering. A marked order that still turns
up in a report is worse than no bin at all, so every read was gone through:

- nine list-style reads (`findMany`, `count`, `findFirst`) across the orders
  list, the dashboard and the assistant now filter `deletedAt: null`
- eleven by-id lookups — open, print, edit, send, cancel, approve, reject,
  attachments, and both goods-receipt paths — treat a marked order as not found
- the bin's own route is the only one that reads the other way

Two of those lookups used `select` and did not fetch `deletedAt` at all; the
typecheck caught both.

Destroying from the bin is the only route left that really removes an order,
and it re-checks for goods receipts and bills first — an order can sit in the
bin while somebody who never opened it writes a receipt against the order.

### What you have to do

Nothing to the database.

```bash
git pull
pnpm install
pnpm db:generate     # stop the API first — Windows locks the Prisma engine file
```

---

## 17 Sep 2026 — a supplier can bill from more than one place

**Migration:** `20260917063658_supplier_addresses`
**Branch:** `feat/purchase`
**Status: already applied to the shared database.** Nobody needs to apply it.

### What changed

One new table, `supplier_addresses`, and one nullable column,
`purchase_orders.supplierAddress`. Additive: nothing renamed, nothing
dropped, no existing row rewritten.

Every supplier's existing address was then copied in as their default by a
separate script, so all **17 suppliers** have one and the Change list is never
empty. That was done in Node rather than in the SQL because ids here are cuids,
which Postgres cannot generate, and inventing a second id shape for these rows
alone would be a wart for as long as the table lasts.

### Why

The supplier master held exactly one address, so a supplier with a head office
and a works had the second one typed into a remark where nothing reconciled
against it. The purchase order form now has Change and Add new address, as the
mill's old system did, and an address added there is saved **on the supplier** —
so the next order to them offers it too.

### The two decisions worth knowing

**`stateCode` and `gstin` sit on the address, not only on the supplier.** A
business registers per place of business, and the state code decides the tax
split — so an order billed from another state changes what the supplier may
charge.

**The order stores the address as text, not as a link.** Correcting a typo in
the master, or retiring an address, must not change what an order already sent
to a supplier says. The printed sheet reads the order's own copy and falls back
to the master only for orders raised before this existed.

The default address is also mirrored onto the supplier's flat `address`,
`city`, `state`, `stateCode` and `pincode` columns. Those are read all over
the ERP — the printed order, the bill, the supplier list — and rewriting every
one of them to join an address table is a far larger change than this.

### What you have to do

Nothing to the database.

```bash
git pull
pnpm install
pnpm db:generate     # stop the API first — Windows locks the Prisma engine file
```
