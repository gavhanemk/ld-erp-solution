# Opening Stock: Tick Many Items at Once, and a Direct Blank Sheet — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In the "Add items to count" picker (Opening Stock, raw materials), let someone tick every item the current category/search/"bought before" filter shows in one action, download a blank count sheet for a whole category without picking anything first, and save the wizard with Ctrl+S like every other form.

**Architecture:** Three small, independent, front-end-only changes to two existing files. No new API routes, no schema change, no change to `CountSheet.tsx`'s grid, drafts, or lock/unlock flow. The category download reuses the `GET /inventory/opening-stock/count-sheet?categoryIds=` route that already exists and already works — only a UI entry point is missing. "Tick all" is pure client state, mirroring the shape `PickPanel`'s own "Select all N matching" already uses one file over.

**Tech Stack:** Next.js 15 (apps/web), TypeScript, Tailwind. Playwright for the browser check (`e2e/browser/*.mjs`), matching this repo's existing test convention — there is no client-side unit-test runner here, so verification is a real browser run against the demo.

**Spec:** `docs/superpowers/specs/2026-12-29-opening-stock-bulk-pick-design.md`

## Global Constraints

- Work only in this worktree (`C:/Users/Admin/Desktop/LD ERP Opening Stock Speed`, branch `feat/opening-stock-speed`), against the local demo database (`lderp_demo`, localhost:5433). Never touch live.
- Commit locally only. No push, no pull request, until the owner says so in their own words.
- No `dark:` variants (theme tokens only, `html` is always `"dark"`).
- Plain English on screen, no internal codes.
- `data-hotkey="save"` goes on the button whose own label says "save" (`Confirm and save`), not on `Review stock` — `Review stock` only advances a step, it doesn't persist anything (matches the convention's own distinction, confirmed against `BomFormDialog.tsx:5312`, where the hotkey sits on the dialog's actual final-submit button regardless of its multi-step structure).
- "Tick all" ticks exactly what the category tab + search box + "Only items bought before" checkbox currently show (`shown`, `CountPicker.tsx`) — never every item in the system. It never picks colours or sizes for an item; each ticked item still shows "Pick its colours/sizes you have" until the person does, exactly as a single tick does today.
- An item already entirely on the sheet (`g.onSheet === g.codes.length`, the same `all` flag the single-item checkbox already uses) is skipped by "tick all", the same way its own checkbox is already disabled.

## Review Focus

- **Nothing shown to tick** (search matches nothing, or every shown item is already fully on the sheet): the button must not appear to do nothing, or throw — it is hidden/disabled exactly when `PickPanel`'s own "Select all" is (more than one eligible item shown).
- **Partially-ticked category, then "tick all"**: items already ticked (with colours/sizes already chosen) must keep their existing choices — "tick all" only adds the untouched ones, it never resets a row someone already filled in.
- **"Untick all" after a mixed tick** (some ticked by hand, some by a previous "tick all"): must untick only what's currently shown, leaving ticks on items hidden by the current filter alone (mirrors `PickPanel.tsx:169-171` exactly).
- **Downloading a category with nothing bought before, or an empty category**: the server's existing `countItems`/`buildCountSheet` already handle an empty item list (confirmed: the all-purpose `GET /opening-stock/count-sheet` route takes whatever `countItems` returns); the new button must not special-case this — same request shape, just fewer rows in the file.
- **Ctrl+S while the wizard is mid-"Reading the items…" or already saving**: `data-hotkey="save"` must respect the same `disabled` condition the button already has (`busy || bad > 0`) — `KeyboardLayer` only fires a disabled button's own click handler if the DOM lets it, but this must be checked, not assumed, since a disabled `<button>` ignores `.click()` natively — confirm this holds rather than wiring a raw keydown that bypasses `disabled`.

---

### Task 1: "Tick all" matching items in the picker

**Files:**
- Modify: `apps/web/src/components/inventory/opening/CountPicker.tsx`
- Test: `e2e/browser/opening-count-sheet-pick.mjs` (new)

**Interfaces:**
- Consumes: `groupItems`, `PickItem`, `Choice` (already in this file, unchanged).
- Produces: nothing consumed by another task.

- [ ] **Step 1: Write the failing browser test**

Create `e2e/browser/opening-count-sheet-pick.mjs` following the login/setup pattern of `e2e/browser/opening-floor.mjs` (same `../lib/demo.mjs` helpers: `demoDb`, `adminLogin`, `WEB`/`API`/`exit`; same `check(name, ok, extra)` pass/fail counter; demo only). It opens the Opening Stock "Add Opening Stock — Raw Materials" wizard (navigate to `/inventory/opening-stock/new?kind=RM` or the app's actual route for a fresh RM entry — confirm the exact path from `new/page.tsx`'s own routing before writing the test), reaches step 2, opens "Add items to count", and checks:
```
check('a "Tick all" button appears beside the filters when more than one item is shown', ...)
check('clicking it ticks every item currently shown, none of their colours or sizes', ...)
check('an item ticked by hand first keeps its already-picked colours after "Tick all"', ...)
check('the button now reads "Untick all N"; clicking it unticks only what is shown', ...)
check('searching to one item hides the button when nothing else is left to tick', ...)
```
Use `page.locator('[data-count-picker] [data-tick-all]')` (the attribute Step 3 adds) and read ticked state via the existing `[data-pick-item]`/checkbox markup already in the file.

- [ ] **Step 2: Run it to verify it fails**

Run: `node e2e/browser/opening-count-sheet-pick.mjs` (with `E2E_WEB`, `E2E_API`, `E2E_EMAIL`, `E2E_PASSWORD` set to the demo, per this repo's existing convention)
Expected: FAIL on "a Tick all button appears…" (element not found) — the rest cascade-fail from there.

- [ ] **Step 3: Implement in `CountPicker.tsx`**

In `CountPickerDialog`, next to the existing `find`/`boughtOnly` filter row (around the search box), add a button that:
- Is shown only when `shown.filter((g) => g.onSheet !== g.codes.length).length > 1` (eligible-to-tick count, mirroring `PickPanel`'s `free(shown).length > 1` guard).
- Reads `` `Tick all ${eligible.length}${find.trim() ? ' matching' : ''}` `` when not every eligible item is ticked, else `` `Untick all ${eligible.length}` `` — same wording shape as `PickPanel.tsx:175-176`.
- `data-tick-all` attribute for the test.
- `onClick`: a pure helper

```ts
function toggleAllPicked(shown: PickItem[], picked: Map<string, Choice>): Map<string, Choice> {
  const eligible = shown.filter((g) => g.onSheet !== g.codes.length)
  const allOn = eligible.length > 0 && eligible.every((g) => picked.has(g.key))
  const next = new Map(picked)
  for (const g of eligible) {
    if (allOn) next.delete(g.key)
    else if (!next.has(g.key)) next.set(g.key, { colours: [], sizes: [] })
  }
  return next
}
```
called as `setPicked((m) => toggleAllPicked(shown, m))`. Export `toggleAllPicked` (named export) so a future test could import it directly if a unit-test setup is ever added — no behavioral reason, just keeps it visible.

- [ ] **Step 4: Run the test to verify it passes**

Run: `node e2e/browser/opening-count-sheet-pick.mjs`
Expected: PASS on all five checks so far.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/components/inventory/opening/CountPicker.tsx e2e/browser/opening-count-sheet-pick.mjs
git commit -m "Opening Stock: tick every item a filter shows, in one action"
```

---

### Task 2: A direct "blank sheet for this category" download

**Files:**
- Modify: `apps/web/src/components/inventory/opening/CountSheet.tsx` (export the existing `download` helper)
- Modify: `apps/web/src/components/inventory/opening/CountPicker.tsx`
- Test: `e2e/browser/opening-count-sheet-pick.mjs` (extend)

**Interfaces:**
- Consumes: `download(path: string, body?: unknown): Promise<void>` — existing function in `CountSheet.tsx`, to be exported as-is (no signature change; called with no `body` it does a `GET`, confirmed at `CountSheet.tsx` around line 191).
- Produces: nothing consumed by another task.

- [ ] **Step 1: Write the failing browser test**

Extend the same test file:
```
check('a category tab offers "Download a blank sheet" when it has more than a few items', ...)
check('clicking it downloads an xlsx without ticking anything first', ...)
```
Trigger the download the way Playwright already watches for one elsewhere in this repo's browser tests (`page.waitForEvent('download')`), and assert the suggested filename matches the existing pattern (`Opening stock count sheet <date>.xlsx`, from `inventory.routes.ts`'s `Content-Disposition` header) rather than asserting file contents.

- [ ] **Step 2: Run it to verify it fails**

Run: `node e2e/browser/opening-count-sheet-pick.mjs`
Expected: FAIL on "a category tab offers…" (element not found).

- [ ] **Step 3: Implement**

In `CountSheet.tsx`, change `async function download(` to `export async function download(` — no other change to that function.

In `CountPicker.tsx`, import `{ download } from './CountSheet'` (already imports `type { CountItem }` from the same file). Add a small "Download a blank sheet" link/button next to each category tab (or, more simply, one button in the filter row that downloads the *currently selected* category tab — `cat`, empty string meaning "All" — left to this step's own judgement which reads more naturally beside the existing tabs without crowding them; either way it must pass `categoryIds=cat` as a query string, or omit it for "All"). Wire it to:
```ts
download(`/inventory/opening-stock/count-sheet?categoryIds=${cat}&storeId=${storeId ?? ''}`)
```
(`CountPickerDialog` does not currently receive `storeId` as a prop — check the parent call site in `new/page.tsx` where `<CountPickerDialog .../>` is rendered and add it as a prop, passing the same `storeId` the sheet itself already uses, so the downloaded sheet's "Store" column matches.) `data-download-category` attribute for the test. Show it only when the selected tab (or "All") has at least one item (`countIn` already computes this).

- [ ] **Step 4: Run the test to verify it passes**

Run: `node e2e/browser/opening-count-sheet-pick.mjs`
Expected: PASS on all seven checks so far.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/components/inventory/opening/CountSheet.tsx apps/web/src/components/inventory/opening/CountPicker.tsx apps/web/src/app/\(dashboard\)/inventory/opening-stock/new/page.tsx e2e/browser/opening-count-sheet-pick.mjs
git commit -m "Opening Stock: download a blank sheet for a whole category directly"
```

---

### Task 3: Ctrl+S saves the wizard

**Files:**
- Modify: `apps/web/src/app/(dashboard)/inventory/opening-stock/new/page.tsx`
- Test: `e2e/browser/opening-count-sheet-pick.mjs` (extend)

**Interfaces:**
- Consumes: the app-wide `KeyboardLayer` convention (`data-hotkey="save"`, already wired globally — no import needed beyond the attribute itself, confirmed by the 26 existing forms that just add the attribute with no other code).
- Produces: nothing consumed by another task.

- [ ] **Step 1: Write the failing browser test**

Extend the same test file: reach the Review step with at least one valid row entered, then
```
check('Ctrl+S confirms and saves, the same as clicking "Confirm and save"', ...)
```
by pressing `Control+KeyS` (or the app's existing Mac/Windows-aware key combo helper, if `KeyboardLayer.tsx` or another browser test already has one — reuse it rather than hand-rolling a new key-press helper) and checking the wizard reaches its "Saved" step.

- [ ] **Step 2: Run it to verify it fails**

Run: `node e2e/browser/opening-count-sheet-pick.mjs`
Expected: FAIL (Ctrl+S does nothing today).

- [ ] **Step 3: Implement**

Add `data-hotkey="save"` to the `<button>` at `new/page.tsx` whose label is "Confirm and save" (currently `disabled={busy || bad > 0}`, `onClick={() => void confirm()}`) — the attribute only, no other change. Do **not** add it to "Review stock" (that button only advances a step; per Global Constraints, Ctrl+S belongs on the button whose own label says "save").

- [ ] **Step 4: Run the test to verify it passes**

Run: `node e2e/browser/opening-count-sheet-pick.mjs`
Expected: PASS on all eight checks.

- [ ] **Step 5: Commit**

```bash
git add "apps/web/src/app/(dashboard)/inventory/opening-stock/new/page.tsx" e2e/browser/opening-count-sheet-pick.mjs
git commit -m "Opening Stock: Ctrl+S confirms and saves, like every other form"
```

---

## Self-Review

1. **Spec coverage:** design doc's three goals — "tick all" (Task 1), direct category download (Task 2), Ctrl+S (Task 3) — each has its own task. Non-goals (sheet, drafts, lock/unlock, API shapes) are untouched by every task's file list. Anti-goal (never silently pick colours/sizes) is enforced in Task 1's implementation (`toggleAllPicked` only ever sets `{colours: [], sizes: []}`) and named in Global Constraints and Review Focus.
2. **Step scan:** every code step gives an exact signature or an exact attribute/line to add; `toggleAllPicked`'s body is given in full because it is the one place this plan pins an exact algorithm (the merge/preserve-existing-choices rule is a decision, not something the signature alone determines).
3. **Type consistency:** `toggleAllPicked(shown: PickItem[], picked: Map<string, Choice>): Map<string, Choice>` uses `PickItem`/`Choice`, both already defined in the same file (`CountPicker.tsx`) — no new types introduced, no mismatch possible.
4. **Review Focus:** five items above, each tied to the task/step that must handle it; none left unassigned.
5. **Proportion:** three small tasks for three small, named changes; no task invents scope the design doc didn't ask for.
