# Job Work In form tidy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A cleaner, aligned New Job Work In window with Add item under the last item and every lot number and key shown before saving.

**Architecture:** A read-only API route returns the next JWLOT number; a pure web helper works out each material's lot and each package's key from it in save order (as the server's `withLots` does); the Item Details table and the Lot Configuration cards show them. No change to saving.

**Tech Stack:** Express + Prisma (apps/api), Next 15 React (apps/web), tsx check scripts (tools/), Playwright browser walks (e2e/browser).

**Spec:** `docs/superpowers/specs/2027-01-02-job-work-in-form-design.md`

## Global Constraints

- No change to how a receipt is saved, checked, numbered or handed over; the preview is read only.
- Keep the item pickers' logic (Category, Sub Category, Item; colour/size chips) as on live.
- Every number box a StepInput; Save never silently disabled; theme tokens only, no `dark:` variants; plain words.
- The purchase Receive goods window, which shares `LotLineCard`, must look exactly as before.
- Test copy only (lderp_restore_production on 5433; this folder's API 5162, web 3362). Nothing on live. No push until the owner says.

## Review Focus

1. Another Job Work In saved between the preview and Save: the window must say the numbers are given on save, and the saved receipt shows the numbers it really got. (Copy in Task 3; saved-vs-preview check in Task 5.)
2. A line with no received quantity is not saved, so it must not take a lot number in the preview. (Task 2 case 3, Task 5.)
3. A reopened draft: kept lots and keys show as saved; a colour added later shows the next number under the receipt's lot. (Task 2 case 2.)
4. A row whose colour is changed loses its lot (`unkeyed`) and must preview a new number. (Task 2 case 4.)
5. A receipt dated in the last financial year previews that year's JWLOT series. (Task 1.)

---

### Task 1: Next-lot route and each lot's next roll number

**Files:**
- Modify: `apps/api/src/routes/inventory.routes.ts` (new route above `router.get('/customer-grn/:id'`; `customerGrnInclude.lines.include.lot.select` adds `nextRollNo: true`)
- Test: `tools/check-job-work-in-lots.ts` (part A)

**Interfaces:**
- Produces: `GET /api/inventory/customer-grn/next-lot?date=YYYY-MM-DD` → `{ success: true, data: { lotNo: string | null } }`, `requirePermission(MODULE, 'view')`, using `peekDocumentNumber(prisma, 'JWLOT', date)`; a saved receipt's `lines[].lot` now carries `nextRollNo: number`.

- [ ] **Step 1: Write part A of the check:** `peek twice gives the same number and takes nothing` — two `peekDocumentNumber(prisma, 'JWLOT', new Date('2027-01-02'))` calls equal each other and match `/^JWLOT-2627-\d{5}$/`; the JWLOT series row's `lastNumber` is unchanged after; `peekDocumentNumber(prisma, 'JWLOT', new Date('2026-03-15'))` matches `/^JWLOT-2526-\d{5}$/`. Read only, no transaction needed.
- [ ] **Step 2: Run it:** `bash run-prod-check.sh tools tools/check-job-work-in-lots.ts` (guarded to the test copy). Expected: PASS for part A (the helper exists already); this pins the route's behaviour before the route is added.
- [ ] **Step 3: Add the route and `nextRollNo`.** Bad or missing `date` → today, as `/job-work/next-number` does.
- [ ] **Step 4: Verify:** `npx tsc --noEmit -p apps/api`; restart API 5162; `curl` the route with a test.admin token. Expected: `{"success":true,"data":{"lotNo":"JWLOT-2627-000NN"}}`, and a second call gives the same.
- [ ] **Step 5: Commit** `Job Work In: read-only next lot number, and each lot's next roll number`.

### Task 2: Lot preview helper

**Files:**
- Create: `apps/web/src/components/inventory/jobWorkInLots.ts` (no `@/` imports, so tsx can load it)
- Test: `tools/check-job-work-in-lots.ts` (part B)

**Interfaces:**
- Produces:
  ```ts
  export type PreviewLine = { key: string; lotNumber: string; nextRollNo?: number; rolls: Array<{ rollNo: number | null; rollKey: string }> }
  export type LotPreview = { receiptLot: string | null; given: boolean; lotOf: Record<string, string>; keysOf: Record<string, string[]> }
  export function lotsPreview(lines: PreviewLine[], receipt: { lotNo: string | null; lotSeq: number }, nextLot: string | null): LotPreview
  ```
  `lines` are the saved lines only, in save order. `given` is true when the receipt lot is the saved one. Numbers: `${parent}-${String(n).padStart(2, '0')}`.

- [ ] **Step 1: Write part B cases** with exact values:
  1. New receipt, nextLot `JWLOT-2627-00012`, lines A (2 rolls), B (0), C (3) → `lotOf` A `JWLOT-2627-00012-01`, B `-02`, C `-03`; `keysOf.A` = [`JWLOT-2627-00012-01-01`, `JWLOT-2627-00012-01-02`]; `keysOf.C[2]` = `JWLOT-2627-00012-03-03`; `given` false.
  2. Saved receipt `{ lotNo: 'JWLOT-2627-00007', lotSeq: 2 }`; line A kept (`lotNumber 'JWLOT-2627-00007-01'`, `nextRollNo 4`, rolls [{rollNo 1, rollKey 'JWLOT-2627-00007-01-01'}, {rollNo null, rollKey ''}]); new line D (1 roll) → `keysOf.A` = [`…-00007-01-01`, `…-00007-01-04`]; `lotOf.D` = `JWLOT-2627-00007-03`; `keysOf.D` = [`JWLOT-2627-00007-03-01`]; `given` true.
  3. Only the lines passed take numbers: lines [A, C] → C is `-02`.
  4. A line with `lotNumber ''` on a saved receipt (colour changed) takes the next number: `{ lotNo: 'JWLOT-2627-00007', lotSeq: 2 }`, line E `lotNumber ''` → `JWLOT-2627-00007-03`.
  5. No saved lot and `nextLot` null → `receiptLot` null, `lotOf` and `keysOf` empty.
- [ ] **Step 2: Run:** `bash run-prod-check.sh tools tools/check-job-work-in-lots.ts`. Expected: FAIL, cannot find `jobWorkInLots`.
- [ ] **Step 3: Implement `lotsPreview`** to mirror `withLots`: kept lot → its number, rolls keep a valid `rollNo` < `nextRollNo` once, others get `nextRollNo`, +1…; new lot → `lotSeq + 1`….
- [ ] **Step 4: Run again.** Expected: all part A and part B checks pass.
- [ ] **Step 5: Commit** `Job Work In: work out each lot and key before saving`.

### Task 3: Item Details table

**Files:**
- Modify: `apps/web/src/components/inventory/CustomerMaterialDialog.tsx`

**Interfaces:**
- Consumes: Task 1 route, Task 2 `lotsPreview`; `saved.lotSeq` (add to the saved receipt's type; the API already returns it).

- [ ] **Step 1: Fetch the preview** on open and when the receipt date changes (`/inventory/customer-grn/next-lot?date=`), only while the receipt has no lot; compute `preview = lotsPreview(filled lines, saved lot, nextLot)` with `useMemo`.
- [ ] **Step 2: Table:** new **Lot No.** column after Item (width 196): plain item row and colour rows show their lot (saved: foreground mono; preview: muted mono); an item with colours shows "N lots"; no lot yet → "—". Column heading title: "Given on save. If another Job Work In is saved first, this one takes the next number." Widen `min-w` to fit.
- [ ] **Step 3: Add item:** remove the section's top button; add a last `tbody` row, full width, dashed `btn-secondary`, `<Plus/> Add item`, `data-grid-add`, `aria-keyshortcuts="Alt+A"`, title "Add item (Alt+A)".
- [ ] **Step 4: Alignment:** the item row's totals, the colour rows' boxes and the footer totals in the same columns and heights (h-9), the category boxes narrower (w-32) so the item box gets the room.
- [ ] **Step 5: Verify:** `npx tsc --noEmit -p apps/web`. Expected: clean. Commit `Job Work In: Lot No. column, Add item under the last item, aligned table`.

### Task 4: Lot Configuration cards

**Files:**
- Modify: `apps/web/src/components/inventory/CustomerLotConfig.tsx` (`LotLineCard` new optional props), `CustomerMaterialDialog.tsx` (pass them; section 4 heading)

**Interfaces:**
- Produces: `LotLineCard` props `lotPreview?: string` (shown after "Lot" when `lot.lotNumber` is empty, muted) and `compactHead?: boolean` (Split received evenly and the "N without a quantity" note in the heading line; quantity boxes `w-28` right aligned). Both default off, so Receive goods is unchanged.

- [ ] **Step 1: Section 4 heading:** saved → "Receipt lot JWLOT-…" as now; preview → "Receipt lot JWLOT-… · given on save"; neither → "Receipt lot given on save".
- [ ] **Step 2: Cards:** pass `lotPreview={preview.lotOf[l.key]}`, `keyOf={(k) => preview.keysOf[l.key]?.[k] ?? null}`, `compactHead`.
- [ ] **Step 3: Verify:** `npx tsc --noEmit -p apps/web`; open Receive goods on 3362 and compare with 3360: same look. Commit `Job Work In: lot and keys on each Lot Configuration card, tidier heading`.

### Task 5: Test copy data and the browser walk

**Files:**
- Create: `e2e/browser/job-work-in-form.mjs`

- [ ] **Step 1: Thread in colours on the test copy only**, through the API as the Item master does: `GET /api/masters/items/:id/parent-check` for THR-001; if it can take colours, `POST /api/masters/items/:id/variants` with Colour values BLACK, NAVY, WHITE; if not (it has stock of its own), make a new demo thread item under Raw Materials → Thread with those colours.
- [ ] **Step 2: Write the walk** (test.admin on 3362): New Job Work In, a customer, the buttons item with two colours, fabric with one colour, thread with two colours; a blank fourth line. Assert: Lot No. cells read `JWLOT-2627-000NN-01` … `-05` in screen order, the blank line shows "—"; the Add item button is in the table's last row and not in the section heading; Alt+A adds a line under the last one; each box key reads `…-01-01`, none says "given on save"; Save draft, reopen: every lot and key equals what the preview showed. Then delete that draft (its own row only).
- [ ] **Step 3: Run:** `node e2e/browser/job-work-in-form.mjs`. Expected: all pass; screenshots saved for the owner.
- [ ] **Step 4: Commit** `Job Work In: browser walk for the tidy form and the lot preview`.
