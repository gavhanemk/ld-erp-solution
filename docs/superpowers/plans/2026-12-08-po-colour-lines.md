# PO: a fabric with colours is one line — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the Purchase Order form, print and PO view, a fabric bought in colours is one numbered line with a colour breakdown, while every colour is still saved as its own order row.

**Architecture:** The form keeps its existing model (a heading row with `parentItemId`/`picked`, colour rows with `groupOf`) and only renders it as one line. Grouping on reopen, print and view is derived from each row's item `parentItemId` by pure helpers in `apps/web/src/lib/poGroups.ts`. One nullable column, `purchase_order_lines."lineNote"`, holds the line note on every colour row.

**Tech Stack:** Next 15 / React 19 (apps/web), Express + Prisma (apps/api), Postgres. No unit-test runner in the repo: pure helpers are checked with a `npx tsx` assertion script; screens with Playwright scripts against the private test copy.

**Spec:** `docs/superpowers/specs/2026-12-08-po-colour-lines-design.md`

## Global Constraints

- Test copy only: DB `lderp_register` on localhost:5433, API :5107 (throwaway JWT secrets), web :3308, worktree `C:\Users\Admin\Desktop\LD ERP Register`, branch `feat/po-variant-grid`.
- Never `prisma migrate dev`, `db push`, `migrate reset`, `prisma format`. Migrations only by `migrate status` then `migrate deploy`, on the test copy. Live waits for the owner's "APPROVED FOR LIVE".
- Live is touched read-only, once (Task 7), in a `BEGIN READ ONLY` transaction.
- No change to `priceDocument`, totals, or what any row saves other than `lineNote`.
- No VHAGAR items in tests. Theme tokens only, no `dark:` classes. StepInput on every number box. Plain words in the UI.
- Commit locally after each task; push only when the owner asks.

## Review Focus

1. **Old PO with colour rows not next to each other** (RED at row 1, a button at row 2, BLUE at row 3): reopens as line 1 = fabric (RED, BLUE), line 2 = button, and saves back in that order. → Task 2 test `regroup gathers a parent's rows at its first position`, Task 3 reopen check.
2. **Reopened PO with RED-S and BLUE-M, user ticks WHITE**: only WHITE-S and WHITE-M are added; RED-M and BLUE-S are not. → Task 2 test `newCombos never refills old gaps`.
3. **Line note survives removing the colour it was read from**: note on all rows; untick the first colour, save, reopen: note still there. → Task 3 browser check.
4. **Two indent rows for the same colour**: both kept under one chip; unticking asks to confirm and names both indents. → Task 3 browser check.
5. **Tax on an old PO whose colour rows differ (5% and 12%)**: line shows "Mixed"; setting 5 writes 5 to every row; total matches the saved PO to the paisa. → Task 3 browser check.

---

### Task 1: `lineNote` column and API (test copy)

**Files:**
- Already written: `packages/database/prisma/migrations/20261208100000_po_line_note/migration.sql`, `packages/database/prisma/schema.prisma` (`lineNote String?` on `PurchaseOrderLine`)
- Modify: `apps/api/src/routes/purchase.routes.ts` — PO line zod schema (~line 92), `create` lines (~1508), update `createMany` (~1773), `poInclude.lines.include.item.select` (~300); any other place that builds PO lines from a PO payload (search `purchaseOrderLine` / `lines: { create`).

**Interfaces:**
- Produces: PO line payload accepts `lineNote?: string | null` (max 300, trimmed, empty → null). PO responses carry `lines[].lineNote` and `lines[].item.parentItemId` plus `lines[].item.parentItem: { id, code, name } | null`.

- [ ] **Step 1:** `npx prisma migrate status` with `DATABASE_URL` = test copy; confirm the target is `localhost:5433/lderp_register` and the pending list (expect `20261208100000_po_line_note`, maybe others from main). Then `npx prisma migrate deploy` on the test copy. Expected: "All migrations have been successfully applied". `npx prisma generate`; restart the test API.
- [ ] **Step 2:** Add `lineNote` to the line schema, both writes and the include. Write it as `l.lineNote?.trim() || null`.
- [ ] **Step 3:** Check by API: create a draft PO with two colour rows of one fabric, each `lineNote: "for SS-26 shirts"`, read it back. Expected: both rows `lineNote = "for SS-26 shirts"`, `item.parentItem.code = "FAB-011"`. `npx tsc --noEmit -p apps/api` clean.
- [ ] **Step 4:** Commit `PO lines: lineNote in and out; parent item on read`.

### Task 2: Grouping helpers

**Files:**
- Create: `apps/web/src/lib/poGroups.ts` (no `@/` imports; type-only imports allowed)
- Test: scratchpad `po-groups.check.ts`, run with `npx tsx`

**Interfaces:**
- Produces:
  - `regroup<T>(rows: T[], parentOf: (row: T) => string | undefined, heading: (parentId: string, first: T) => T): T[]` — inserts one heading per parent before the first of its rows; gathers that parent's later rows right after it; plain rows keep their order. Rows that are already headings (`parentOf` undefined, flagged by the caller) pass through.
  - `lineNumbers(rows: Array<{ groupOf?: string }>): Array<number | null>` — 1, 2, … for headings and plain rows; `null` for colour rows.
  - `newCombos(before: Combination[], after: Combination[]): Combination[]` — `after` minus `before`, by `comboKey`.
  - `keepsRow(values: Record<string, string>, picked: Record<string, string[]>): boolean` — true when every parameter value of the row is still ticked.
  - `pickedFrom(variants: Array<{ values: Record<string, { id: string }> }>): Record<string, string[]>`
  - `printBlocks<L extends { itemId: string; item: { parentItemId?: string | null; parentItem?: { code: string; name: string } | null } }>(lines: L[]): Array<{ kind: 'single'; line: L; no: number } | { kind: 'group'; no: number; parent: { code: string; name: string }; rows: L[] }>` — same ordering rule as `regroup`.

- [ ] **Step 1: Write the checks**
  - `regroup gathers a parent's rows at its first position`: `[R(FAB/RED), B(BUT), R(FAB/BLU)]` → `[H(FAB), FAB/RED, FAB/BLU, BUT]`.
  - `lineNumbers`: `[H, c, c, plain]` → `[1, null, null, 2]`.
  - `newCombos never refills old gaps`: before = cartesian({col:[R,B]},{size:[S,M]}) with rows RED-S, BLUE-M; after adds WHITE → returns exactly `[W-S, W-M]`.
  - `keepsRow`: RED-S with sizes unticked S → false.
  - `printBlocks` numbers `[group 1, single 2]` for the same input as the regroup check.
- [ ] **Step 2:** Run `npx tsx po-groups.check.ts`. Expected: fails (module missing).
- [ ] **Step 3:** Implement the six functions.
- [ ] **Step 4:** Run again. Expected: `all checks passed`. `npx tsc --noEmit -p apps/web` clean.
- [ ] **Step 5:** Commit `PO: grouping helpers for colour lines`.

### Task 3: Form behaviour (no layout yet)

**Files:**
- Modify: `apps/web/src/components/purchase/PurchaseOrderDialog.tsx`

**Interfaces:**
- Consumes: Task 2 helpers; Task 1 `lineNote`, `item.parentItemId`.
- Produces (for Task 4): `PoLine.lineNote?: string` on headings; `setGroupTax(parentId: string, rate: string)`, `applySameRate(parentId: string, rate: string)`, `groupRows(parentId: string): number[]` (indexes), `chipRate(parentId: string, paramId: string, valueId: string): number | null`.

- [ ] **Step 1: Reopen regroups.** Where `setLines(record.lines.map(...))` builds rows (~line 961), pass the result through `regroup` (parent from `l.item.parentItemId`); the heading carries `lineNote` read from any of its rows; `groupOf` set on its rows; `loadGroup(parent)` for each, then `picked = pickedFrom(variants on the PO)`.
- [ ] **Step 2: Ticking.** In `applyPicks`, replace "want = cartesian(picked)" with: remove rows where `!keepsRow`; add `newCombos(cartesian(beforePicked), cartesian(picked))` minus rows present. New rows: qty empty, rate = the line's same-rate value when the switch is on.
- [ ] **Step 3: Unticking a colour** (owner, 8 Dec):
  - **Blocked** when any of its rows has goods received (`receivedQty > 0`): the tick stays and the line says "RED has goods received against it (GRN-…) and can't be removed." (The server also refuses edits to a received order; this is the form's own guard.)
  - **Asks first** when any of its rows has a quantity above 0 or an indent link: `window.confirm` naming the colour, its quantity and any indents (`mrNumber`s). Cancel leaves the tick and the row.
  - A row with no quantity and no indent goes without asking.
- [ ] **Step 4: Line note, tax, same rate.** Save sends `lineNote` = the heading's note on every row of its group, `null` on plain rows. `setGroupTax` writes `gstRate` to all group rows (Exempt → "0"). `applySameRate` writes `unitRate` to all group rows.
  - **Mixed tax** (owner): when a line's rows carry different `gstRate`s, the line's Tax box shows "Mixed" and nothing is written to the rows until the user types in that box or ticks Exempt; saving untouched keeps every row's own rate.
  - **Same rate starts OFF** (owner) on a reopened line whose rows have different rates. *Ruling:* it also starts OFF on a new line and on a reopened line whose rates are all equal — the switch only ever writes rates when the user turns it on and presses Apply, so it never changes saved figures by itself.
- [ ] **Step 5: Indent / sample.** `addFromIndent` / `addFromSample`: a variant row whose parent is already a heading joins that group (placed after its last row, its value ticked); otherwise a new heading is made before it.
- [ ] **Step 6: The rule comment.** At the "already on another row" refusal in `pickItemFor`, add: grouping on reopen, print and view relies on one fabric per PO.
- [ ] **Step 7: Check** with a browser script on the test copy: the Review Focus items 1, 3, 4 and 5; untick blocked for a received colour; untick asks for a colour with a quantity (Cancel keeps it, OK removes it); an old PO with 5% and 12% colours shows "Mixed" and saves both rates unchanged until the box is edited; "Same rate" is OFF on that PO; and the saved `sortOrder` follows the screen. Type-check clean.
- [ ] **Step 8:** Commit `PO form: colour lines regroup on reopen; line note, tax and rate per line`.

### Task 4: Form layout

**Files:**
- Create: `apps/web/src/components/purchase/VariantChips.tsx` (replaces `VariantGroupPicker` on the PO form; Enquiry keeps `VariantGroupPicker`)
- Modify: `apps/web/src/components/purchase/PurchaseOrderDialog.tsx`

**Interfaces:**
- Consumes: Task 3 producers.
- Produces: `VariantChips({ info, picked, onChange, onValueAdded, rateOf, busy, problem })` where `rateOf(paramId, valueId) => number | null`.

- [ ] **Step 1: Chips.** One row per used parameter (Colours; Sizes only when the item has sizes; others likewise). Picked = filled chip with ✓; not picked = dashed "+ NAME" with "last ₹X" / "never ordered". Over 15 values: a search box above the chips. "+ New colour" chip at the end opens the existing `NewValueBox` inline.
- [ ] **Step 2: The fabric line.** For a heading row render one `<tr>` (one number) with: left cell spanning to before the summary column — item boxes, chips, "Colour breakdown" with the same-rate switch + box + Apply, the breakdown table (Colour tag + code | Size when used | Style no. | Description | Qty + unit | Rate + Last · View history | [Discount | Net price when item-level] | Amount), the Line total row (N colours | qty when one unit | avg rate | amount), and the line note box; right cell — summary (amount; "qty · N colours"; chip "RED 150 · BLUE 200") and Tax % + Exempt ("applies to all colours", "Mixed" when rows differ). A fabric line has Remove but no Copy button (its item may be on the PO once). Colour rows no longer render their own `<tr>`; their inputs keep `aria-label`s `Line {n} {COLOUR[ · SIZE]} quantity|rate|style number|description|discount`.
- [ ] **Step 3: Footer** under the table: "X items · Y PO lines when printed · Sub-total ₹…" (X = numbered lines, Y = saved rows, sub-total = `totals.grossTotal`).
- [ ] **Step 4: Phone.** A fabric is one card: item boxes, chips, then a small block per colour with its boxes, then line total, note, tax.
- [ ] **Step 5: Check** with a browser script on the test copy at 1600 px and 390 px: FAB-011 with RED/BLUE/WHITE, same rate 120 Apply, tax 5, plus a plain button row; screenshot; save; DB rows and total equal the form. Keyboard: Enter moves box to box, Ctrl+S saves.
- [ ] **Step 6:** Commit `PO form: a fabric with colours is one line with a colour breakdown`.

### Task 5: Printed PO grouped by fabric

**Files:**
- Modify: `apps/web/src/components/print/docs/PurchaseOrderDocument.tsx` (`PurchaseOrderPrintLine` gains `lineNote?: string | null` and `item.parentItemId?`, `item.parentItem?`; rows from `printBlocks`), and the dialog's `buildPreview` so the preview carries the same fields.

- [ ] **Step 1:** A group prints: a row with S.No., fabric name, line note under it (no figures); each colour row with no S.No., colour / size in the Colour column, its own style, qty, rate, amount; a `total: true` subtotal row (qty when one unit, amount). Plain lines print as today. S.No. counts lines.
- [ ] **Step 2: Check** the print of the Task 4 PO and of an old PO with plain lines only (unchanged). Screenshot both.
- [ ] **Step 3:** Commit `PO print: colour rows grouped under their fabric with a subtotal`.

### Task 6: PO view grouped by fabric

**Files:**
- Modify: `apps/web/src/app/(dashboard)/purchase/orders/page.tsx` — the "Item details" panel, desktop (~line 951) and phone (~1235).

- [ ] **Step 1:** Use `printBlocks`: a fabric card with its colour rows (colour, qty, rate, amount, received / pending as today) and a subtotal; plain lines as today.
- [ ] **Step 2: Check** both layouts on the Task 4 PO; screenshot.
- [ ] **Step 3:** Commit `PO view: colour rows grouped under their fabric`.

### Task 7: Live read-only check and finish

- [ ] **Step 1:** Read-only script — **no saving or editing of any live PO** (owner): one `BEGIN READ ONLY` transaction, `SELECT`s only, ended with `ROLLBACK`; no browser against live; credentials from the CGRN `.env`, outside the repo. The script asserts it is read-only by trying `SELECT txid_current_if_assigned()` is null at the end. Find one live PO whose lines include variant items (else the newest PO), load its lines with `item.parentItemId` and parent code, run `printBlocks`, print the blocks. Expected: each fabric's rows in one block, numbered in first-row order; nothing written.
- [ ] **Step 2:** Full type-check (web + api); re-run the Task 3 and Task 4 scripts.
- [ ] **Step 3:** Report to the owner: what changed, screenshots, the live check result, and that the migration waits for "APPROVED FOR LIVE".
