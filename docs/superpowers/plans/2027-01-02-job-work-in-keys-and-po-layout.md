# Job Work In keys and PO layout Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Spreadsheet arrow keys in Job Work In and the Purchase Order form's layout.

**Architecture:** Switch on the keyboard layer's existing `data-grid-arrows` on the Item Details grid and on each Lot Configuration card; give the window the purchase forms' `purchase-sheet` finish and the PO's table and field markup; one read-only route gives the next receipt number and lot.

**Tech Stack:** Express + Prisma, Next 15 React, tsx checks, Playwright walk.

**Spec:** `docs/superpowers/specs/2027-01-02-job-work-in-keys-and-po-layout-design.md`

## Global Constraints

- No change to saving, checking, numbering or QC; Purchase Order and Receive goods windows unchanged.
- House rules: StepInput on number boxes; theme tokens, no `dark:`; plain words; mobile-friendly.
- Test copy only (3362 / 5162 / lderp_restore_production). Nothing pushed.

## Review Focus

1. ↑ ↓ from a colour row's box to the item row above, which has no box in that column (a total): it must go on to the next line that has one. (Task 2 walk.)
2. ↓ on the last line adds a line, the cursor in the same column. (Task 2 walk.)
3. ← → inside a typed number moves the cursor, not the box, until the end. (Task 2 walk.)
4. An open dropdown keeps its own ↑ ↓. (Covered by the layer's `aria-expanded` rule; walk opens one.)
5. An edited receipt shows its own Receipt No and Lot No, with no "Allocated when you save." (Task 3.)

---

### Task 1: Next numbers route

**Files:** Modify `apps/api/src/routes/inventory.routes.ts`; Test `tools/check-job-work-in-lots.ts` (part A)

**Interfaces:** Produces `GET /api/inventory/customer-grn/next-numbers?date=` → `{ data: { grnNumber: string | null, lotNo: string | null } }` (peekDocumentNumber `'CGRN'` and `'JWLOT'`), replacing `/customer-grn/next-lot`.

- [ ] **Step 1:** Part A gains `A5 the receipt number is read without being taken`: two `peekDocumentNumber(prisma, 'CGRN', date)` agree, match `/^CGRN-2627-\d+$/`, and the CGRN series count is unchanged. Run: fails? No — the helper exists; this pins the value the route returns. Run: `bash run-jwin-check.sh tools check-job-work-in-lots.ts` → all pass.
- [ ] **Step 2:** Replace the route; curl it twice → same `grnNumber` and `lotNo`. API tsc clean. Commit `Job Work In: next receipt number and lot in one read-only call`.

### Task 2: Arrow keys

**Files:** Modify `CustomerMaterialDialog.tsx` (Item Details `tbody data-grid` gains `data-grid-arrows`), `CustomerLotConfig.tsx` (with `compactHead`: the blocks' container `data-grid data-grid-arrows data-grid-end="next"`, each box row `data-grid-row`); Test `e2e/browser/job-work-in-form.mjs`

- [ ] **Step 1: Walk checks first:** on the five-line receipt: focus Received 1.1, ↓ → Received 1.2; ↓ → Received 2.1 (the item row 2 passed over); ↑ → Received 1.2; in Challan 1.1 with "100" and the cursor after "1", → stays in the box; with all selected, → goes to Received 1.1; on the last line's Received, ↓ adds line 6; in Lot Configuration B-01 ↓ → B-02, B-10 ↓ → B-11 (when a card has 20 boxes: give 1.1 twenty boxes).
- [ ] **Step 2: Run the walk.** Expected: the new checks FAIL (arrows step numbers today).
- [ ] **Step 3: Add the attributes.**
- [ ] **Step 4: Run the walk.** Expected: all pass. Web tsc clean. Commit `Job Work In: arrow keys move between boxes like a spreadsheet`.

### Task 3: PO layout

**Files:** Modify `CustomerMaterialDialog.tsx`; Test `e2e/browser/job-work-in-form.mjs`

- [ ] **Step 1: Walk checks first:** one "Receipt Details" card holding Customer, Receipt No (read only, `CGRN-…`, "Allocated when you save."), Lot No (read only, the receipt lot), Location and Notes; no "1 ·" titles; the header has no "Hand over for QC"; "+ Add item row" right under the item table; saved receipt's number equals the Receipt No shown. Run → FAIL.
- [ ] **Step 2: Build:** dialog `purchase-sheet`; header without `saveButton`; the merged card (PO grid, icon boxes as `<label>` + `.icon-field` wrapper so labels still focus their boxes); table wrapper `border-border bg-card overflow-x-auto rounded-lg border`, table `sheet-table` with an `uppercase` heading row; PO's Add item row button under it with the hint; footer `sheet-foot`.
- [ ] **Step 3: Run the walk** → all pass; screenshots at 1920 and 1366. Web tsc clean. Commit `Job Work In: laid out like the Purchase Order form`.

### Task 4: Proof

- [ ] Run `check-job-work-in-lots.ts` (all pass) and the walk (all pass); screenshots for the owner; API and web tsc clean.
