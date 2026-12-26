# Opening Stock count sheet — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Raw-material opening stock entered on one count sheet (load by category, row per stock code), with server drafts and an Excel count sheet, saved through the existing entry check and posting.

**Architecture:** A new API service `openingCountSheet.service.ts` (items to load with last rate, already-counted and usual stores; the Excel download and upload check; drafts) and small additions to the existing entry route and `runImport`/`postImport` (lines of nought, "add more" reasons, the file's fingerprint, the already-counted refusal). A new web component `CountSheet.tsx` replaces the raw-material workspace on /inventory/opening-stock/new; its lines go to the same `/opening-stock/entry`.

**Tech Stack:** Express + Prisma 5.22 (schema ld_erp), ExcelJS (already used by the import), Next 15 / React, KeyboardLayer grid marks, StepInput.

**Spec:** `docs/superpowers/specs/2026-12-26-opening-stock-count-sheet-design.md`

## Global Constraints

- Saving goes through the existing entry check and `postImport`: StockLedger OPENING, OPLOT lots, stickers, opening lines — unchanged for lines with stock.
- No item is ever made from the count sheet or its Excel (no `makeItems`).
- Migration adds only; applied to the test copy (prod-db-migrate.sh); live only on the owner's word before merge.
- Finished goods, semi-finished and fixed-asset entry unchanged; the existing Import from Excel unchanged.
- Plain English; theme tokens, no `dark:`; StepInput on every number box.

## Review Focus

1. A line of nought is saved with no StockLedger row and no sticker, and an entry of only noughts still saves — `check-opening-count-sheet.ts`, Task 2.
2. A stock code already counted in that store is refused unless "add more" with a reason is given; another store is fine — Task 2.
3. The same Excel file saved twice is refused the second time, naming the entry — Task 3.
4. An upload with an unknown code, a parent item (holds no stock) or a bad number lists error rows and makes no item — Task 3.
5. Two people on one draft: a save over a newer version is refused, not silently overwritten — Task 4.

---

### Task 1: Database addition
- Migration `20261226150000_opening_count_sheet`: `opening_stocks.fileHash` (+ index), `opening_stock_lines.addMoreReason`, table `opening_stock_drafts` (id, kind, data JSONB, version, createdById, updatedById, createdAt, updatedAt, closedAt, openingStockId). schema.prisma to match (no relations: keeps the shared file's edit small).
- [ ] Apply on lderp_restore_production via prod-db-migrate.sh; `prisma generate`.

### Task 2: Entry: noughts, add more, already counted
- `POST /opening-stock/entry` body gains `zeros: [{code, location, date}]`, per line `addMore: reason`, and `fileHash`.
- `runImport(resolved, opts + { zeros, addMore: Map<row, reason>, fileHash })`: zeros written as opening lines of qty 0 (dedupeKey `zero:<entry>:<row>`, remarks "Counted: none found", no ledger, no package); an entry of zeros only saves.
- Raw materials: a resolved line whose item already has non-reversed opening stock (qty > 0) in its store gets the problem "Already has opening stock in <store> (<OPS no.>). Tick Add more to it and say why, or leave it out." unless its addMore reason is given.
- `tools/check-opening-count-sheet.ts` (rolled back on the test copy): nought line, zeros-only entry, already-counted refused / allowed with reason / other store fine.

### Task 3: Items to load and the Excel count sheet
- `GET /opening-stock/count-items?categoryIds=…|all=1`: stock codes (not parents) of raw-material categories — id, code, name, parent, colour, size, unit, decimals, category, fabric?, last rate (newest PO line with a rate, as the BOM guide reads it) and date, already counted [{warehouseId, number}]; plus each category's usual stores (where its stock is now).
- `GET /opening-stock/count-sheet?categoryIds=…&storeId=` → xlsx (Items, Fabric rolls, How to fill).
- `POST /opening-stock/count-sheet/check {file, fileName}` → `{fileHash, savedAs?, rows, errors}`; rolls grouped by code + lot.
- Checks in `check-opening-count-sheet.ts`: download → fill → check round trip; unknown code / parent / bad number are error rows; same file after a save is refused on save.

### Task 4: Drafts on the server
- `GET /opening-stock/drafts?kind=RM`, `POST`, `GET/PUT/DELETE /opening-stock/drafts/:id` (PUT with version; older version → 409 DRAFT_CHANGED). Saving an entry with `draftId` closes the draft.
- Check: create, update, stale update refused, close on save.

### Task 5: The count sheet screen
- `apps/web/src/components/inventory/opening/CountSheet.tsx`: Load items, search to add one, grouped rows, Store per row with warning, Qty (blank / 0 / number), Unit, Rate with "last bought", Value, fabric Rolls, Copy rate to all colours, filters and counts, paste down, `data-grid data-grid-arrows`.
- /new page: raw materials use CountSheet and the server draft; Download sheet / Upload sheet with the error rows panel; Review and Save as today (with zeros, addMore, fileHash, draftId).
- Browser check (scratchpad, nothing saved): load two categories, type / 0 / blank, paste a column, filters and counts, copy rate, store warning, already-counted lock, Review lists noughts.
