# Receive goods Lot Configuration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Receive goods lists each line's rolls in a "Lot Configuration" section built on Job Work In's own lot card. Lots and keys are shown before saving, and the "Enter sizes" pop-up goes.

**Architecture:** `LotLineCard` (`components/inventory/CustomerLotConfig.tsx`) gains optional props that only Receive goods passes. `ReceiveGoodsDialog` keeps one list of rows per receipt row (`Alloc.rows: LotRoll[]`), sized by its "Packed as" count. The request still sends `rolls` exactly as now, so the server does not change.

**Tech Stack:** Next 15 / React 19 (apps/web). Playwright browser checks in the session scratchpad. API checks in `tools/check-purchase-rolls.ts`.

**Spec:** `docs/superpowers/specs/2026-12-10-purchase-lot-configuration-design.md`

## Global Constraints

- Receive goods only; Job Work In renders exactly as today, except that `text-amber-600 dark:text-amber-400` becomes `warn-text`.
- The two series stay different: purchase `P015-G042-L004-01-26-27` / key `…-01-03-26-27`; Job Work `JWLOT-…`. No numbering change; no server change.
- StepInput on number boxes; Enter moves down the column; Ctrl+S saves; Save never silently disabled (show the problem in the card and scroll to it); plain words; no `dark:` variants; phone-friendly.
- Local only. No push or PR. Test data ZZTEST only.

## Review Focus

1. **One item into two stores:** the second card's rows continue the numbering (R-04, R-05) and keys (`…-01-04-…`) in the same lot. Test in Task 2.
2. **The "Packed as" count changed after quantities were typed:** typed rows stay, a higher count adds empty rows, a lower count drops rows from the end only. Test in Task 2.
3. **Received qty changed after an automatic even split:** rows nobody typed in re-split; once any row has been typed by hand, nothing re-splits and Balance shows the difference. Test in Task 2.
4. **A line with no "Packed as" count:** no rows; the card says "Stickers by the item's own rule; numbered when saved"; it saves and its rolls come from the stickers. Test in Task 2.
5. **A correction with a used (split) roll:** its row shows the reason and its Qty is read-only; the saved keys are shown. Test in Task 2.

---

### Task 1: Options on the shared lot card

**Files:**
- Modify: `apps/web/src/components/inventory/CustomerLotConfig.tsx`
- Test: scratchpad `ui-jw-lotcard.check.mjs`

**Interfaces:**
- Produces:
  - `LotRoll` gains `shadeLot?: string; note?: string; locked?: string | null`.
  - `LotLineCard` gains optional props:
    - `columns?: Array<{ field: 'designNo' | 'shadeLot' | 'note'; label: string; placeholder?: string; maxLength: number }>`
    - `keyOf?: (k: number) => string | null`
    - `firstNo?: number` (default 1)
    - `toolbar?: React.ReactNode`
  - The row mark is `${mark}-${pad2(firstNo + k)}`.
  - With `columns`, the rows are one table: Mark · Qty · …columns · Key.
  - `aria-label`s:
    - Qty: `${Cap} ${firstNo + k}, ${unit}, line ${no}` (as now, but with `firstNo`)
    - an extra column: `${label} of ${cap} ${firstNo + k}, line ${no}`
  - A row with `locked` shows the reason under its mark and its Qty is disabled.
  - The Key cell shows `r.rollKey`, else `keyOf?.(k)`, else "given on save".

- [ ] **Step 1: Write the check** `ui-jw-lotcard.check.mjs`. It opens New Job Work In, picks any non-VHAGAR ZZTEST fabric item, types Received 300 and Packages 3, and asserts:
  - the Lot Configuration card shows `R-01`, `R-02`, `R-03`;
  - its headings are `Roll · Qty (mtr) · Key`, with no Design no. column;
  - every Key reads `given on save`;
  - the Balance text colour contrast is ≥ 4.5 : 1 on the light theme.

  Screenshot `jw-lotcard.png`.
- [ ] **Step 2: Run it.** `node ui-jw-lotcard.check.mjs`. Expected: everything passes except the contrast line. This step is a baseline for "Job Work In looks the same"; only the colour fix is RED.
- [ ] **Step 3: Implement** the props. `text-amber-600 dark:text-amber-400` → `warn-text`. Remove the `dark:` halves of the emerald / amber pairs in the card.
- [ ] **Step 4: Run** the check → `all passed`. `npx tsc --noEmit -p apps/web` → exit 0.
- [ ] **Step 5: Commit** "Lot card: optional columns, key preview, numbering start and toolbar (Job Work In unchanged)".

### Task 2: Receive goods Lot Configuration

**Files:**
- Modify: `apps/web/src/components/purchase/ReceiveGoodsDialog.tsx`
- Delete: `apps/web/src/components/purchase/PackageSizesDialog.tsx`, once nothing imports it
- Test: rewrite scratchpad `ui-grn-rolls.check.mjs`

**Interfaces:**
- Consumes: Task 1's `LotLineCard` props and `resizeRolls`, `splitEvenly`, `lotSummary`, `emptyRoll` from `CustomerLotConfig.tsx`.
- Produces:
  - `Alloc.rows?: LotRoll[]` and `Alloc.handTyped?: boolean`. These replace `exact`, `sizes`, `notes` and `rolls` on `Alloc`.
  - `packQtysOf(a)` returns the rows' quantities when there are rows.
  - `rollKeyOf(materialLot: string, n: number): string` sits beside `materialLotOf`, with the same rule as `apps/api/src/lib/lotNumber.ts`.
  - The request is unchanged: `rolls: [{ rollNo?, qty, designNo, shadeLot, note }]`, `packQtys`, `packNotes`.

- [ ] **Step 1: Rewrite the failing check** `ui-grn-rolls.check.mjs` (desktop and `phone`). PO 1000 mtr of a ZZTEST tracked fabric. Receive 300 and Packed as 3 Roll, then assert:
  - no "Enter sizes" button anywhere;
  - a region `Lot Configuration` whose heading shows `Receipt lot` with "confirmed when you save";
  - its card shows the material lot, `Received 300 mtr`, `Matches`, rows `R-01..R-03` of 100 each (split evenly), and keys `rollKeyOf(lot, 1..3)`.

  Then it carries on:
  - **Focus 3:** change Received to 330 → rows 110 each. Type 120 in R-01 → change Received to 340 → rows stay 120, 110, 110 and Balance shows 0 → then 10.
  - **Focus 2:** set the count to 4 → R-04 is empty and R-01 still holds 120. Set the count to 3 → R-04 goes.
  - Shade lots 4471, 4471, 4472 → the summary reads `Shade lots: 4471 × 2 rolls · 4472 × 1 roll`.
  - Enter in Qty R-01 moves to Qty R-02.
  - Save with Balance 10 → stays open, the card says the rolls add up to 330 of 340, and it scrolls into view. Fix Received back to 330 and receive.
  - The API rolls are 1..3 with the shade lots.
  - **Focus 1:** a second receipt line of the same item into another store, count 2 → its card shows `R-04`, `R-05` and keys `…-04-…`, `…-05-…`.
  - **Focus 4:** a line with no count → its card text reads `Stickers by the item's own rule; numbered when saved`, and it saves.
  - **Focus 5:** correct the first receipt after splitting roll 1 in the store → keys show the saved keys, R-01 shows `split` with Qty read-only, and new rows show `given on save`.
- [ ] **Step 2: Run** `node ui-grn-rolls.check.mjs`. Expected: FAIL on "no Enter sizes button".
- [ ] **Step 3: Implement.**
  - `PackedAs` becomes the count and unit only, with a one-line hint "3 rolls · see Lot Configuration".
  - A count change calls `resizeRolls`. While `!handTyped`, the rows are re-split evenly whenever Received or the count changes.
  - Typing any Qty sets `handTyped`.
  - The `Lot Configuration` section (`Section`, `role="region"`, `aria-label="Lot Configuration"`) sits under the What Arrived table, with one `LotLineCard` per receipt row that has received > 0 and a tracked item:
    - `columns` = Design no. (60), Shade lot (60), Note (120);
    - `keyOf` from the previewed material lot (new receipt only);
    - `firstNo` = 1 + the rows of the earlier receipt rows of the same item;
    - `toolbar` = "Paste a packing list", the same parse as before: a size list, or tab-separated size / design / shade lot / note;
    - the shade summary under each card.
  - Correction load: `rows` come from `lines[].rolls` (rollKey, rollNo, locked).
  - `checkReceipt`: a row whose rows don't add up, or has an empty Qty, returns a message naming the line, and scrolls its card into view.
  - Remove `PackageSizesDialog`.
- [ ] **Step 4: Run** `ui-grn-rolls.check.mjs` and `ui-grn-rolls.check.mjs phone` → `all passed`. Also run:
  - `ui-grn-numbers`, `ui-over-lines`, `ui-grn-location`, `ui-roll-details`, `ui-roll-print`, `ui-jw-lotcard` → `all passed`;
  - `check-purchase-rolls.ts` (with `QUERY_LOG`) → 128 passed;
  - `check-flexible-receiving.ts` → 72 passed;
  - both type-checks → exit 0.
- [ ] **Step 5: Commit** "Receive goods: Lot Configuration like Job Work In (lot card shared; Enter sizes pop-up removed)".
- [ ] **Step 6:** One fresh reviewer on the diff of Tasks 1–2. Fix Critical / Important with a failing check first. Then show the owner screenshots and the localhost link.
