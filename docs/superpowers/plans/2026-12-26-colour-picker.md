# One colour picker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every colour box (and every parameter box) opens one list panel with paste-many, Enter-to-tick, Select all / Clear, Used most, columns on desktop and a full-screen sheet on phones.

**Architecture:** Pure matching helpers in `lib/pickMany.ts`; one panel component `ui/PickPanel.tsx`; the two existing boxes (`ValuePicker` in VariantMatrix.tsx, sales `ColourPicker.tsx`) render it in a popover on desktop and a sheet on phones. Usage counts come from one read-only API route.

**Tech Stack:** Next 15 / React, Radix Popover, Tailwind; Express + Prisma for the route; tsx checks; Playwright (Chrome) for the browser check.

**Spec:** `docs/superpowers/specs/2026-12-26-colour-picker-design.md`

## Global Constraints

- Nothing is ever ticked when the panel opens (never pre-tick variants).
- Every tick goes through the form's own tick (`onToggle` / `onChange`), so a form's refusals stay (a style colour with a finished-goods item stays; "made" variants stay marked).
- Theme tokens only, no `dark:` variants. Plain English on screen. Phone = under 640 px wide.
- Test copy only (lderp_restore_production via localhost:5160 / 3360); nothing saved by the browser check.

## Review Focus

1. Clear on a style whose colour has a finished-goods item: that colour stays ticked and the form's note says why — browser check, Task 4.
2. Select all with a search typed ticks only the matching colours — browser check, Task 4.
3. A pasted list with repeats and odd spacing ("Navy, NAVY , white") ticks each colour once — `check-colour-pick.ts`, Task 1.
4. Escape or Done on the phone sheet closes the sheet only; the form and what was typed stay — browser check, Task 4.
5. Many ticks in a form whose tick reads its own state (item Variants, purchase variant groups): ticking 5 at once ticks all 5, not only the last — browser check, Task 4 (New Item form).

---

### Task 1: Matching helpers

**Files:** Create `apps/web/src/lib/pickMany.ts`; Test `tools/check-colour-pick.ts` (pure, `npx tsx`, no database).

**Interfaces — Produces:**
- `normName(s: string): string` — lower case, spaces removed.
- `splitPasted(text: string): string[]` — split on commas, semicolons, tabs, new lines; trimmed, empty dropped, repeats (by `normName`) dropped.
- `hasSeparator(text: string): boolean`
- `matchPasted<T extends { name: string; code?: string | null }>(words: string[], options: T[]): { found: T[]; missing: string[] }` — a word matches an option's name or code by `normName`; each option once.
- `usedMost<T extends { id: string }>(options: T[], usage: Record<string, number> | null | undefined, n = 8, min = 12): T[]` — `[]` when `options.length <= min` or no usage; else the top `n` with count > 0, most used first.

- [ ] Step 1: write the checks: `splitPasted('Navy, NAVY ,white\n1630A;\t')` → `['Navy','white','1630A']`; `matchPasted(['navy','wt','zz'], [WHITE(WT), NAVY(NY)])` → found NAVY, WHITE; missing `['zz']`; `usedMost` of 10 options → `[]`; of 20 with counts → top 8 by count, zero counts left out.
- [ ] Step 2: run, see it fail (module missing). Step 3: write `pickMany.ts`. Step 4: run, all pass. Step 5: commit.

### Task 2: Usage counts route

**Files:** Modify `apps/api/src/routes/master.routes.ts`; Create `apps/web/src/lib/valueUsage.ts`; Test: add an HTTP section to `tools/check-colour-pick.ts` behind `--api` (read only, 5160, test copy only).

**Interfaces — Produces:** `GET /api/masters/parameter-values/usage?parameterId=<id>` → `{ success, data: Record<valueId, number> }`: items carrying each value (item_parameter_values), plus for the Colour parameter the styles whose colours list it (case- and space-insensitive). Web: `useValueUsage(parameterId: string | null, enabled: boolean): Record<string, number> | null`, cached per parameter for the page's life.

- [ ] Step 1: the `--api` check: for the Colour parameter, WHITE's count ≥ the number of styles listing WHITE (read from the database). Step 2: run, fails (404). Step 3: add the route next to the parameter-values routes, same read permission. Step 4: restart 5160, run, passes. Step 5: commit.

### Task 3: The panel

**Files:** Create `apps/web/src/components/ui/PickPanel.tsx`, `apps/web/src/lib/usePhone.ts`.

**Interfaces — Produces:**
- `usePhone(): boolean` — `matchMedia('(max-width: 639px)')`, live.
- `interface PickOption { id: string; name: string; code?: string | null; dot?: boolean; tag?: string | null; locked?: boolean }`
- `PickPanel({ word, options, isTicked, onSet, usage, mayAdd, onNew, phone, onDone })` where `onSet(ids: string[], on: boolean)` ticks or unticks several, `onNew(name)` opens the form's own New box, `onDone()` closes.
- Layout: search box ("Search or paste 110 colours…"); a row with "Select all N" (or "Select all N matching") and "Clear"; a "Not found: …" line with "+ New colour “…”" when `mayAdd`; "Used most" (from `usedMost`), then "All colours"; desktop list `grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))]`, phone one column with rows at least 44 px; footer "N picked", "+ New colour", and on phone "Done (N picked)".
- Keys: Enter with a separator in the box ticks every match; Enter without ticks the top match; both clear the box. A paste with a separator does the same at once.

- [ ] Step 1: write it. Step 2: `tsc --noEmit` for apps/web passes. Step 3: commit (exercised by Task 4's browser check).

### Task 4: The two boxes use it; browser check

**Files:** Modify `apps/web/src/components/masters/VariantMatrix.tsx` (`ValuePicker`), `apps/web/src/components/masters/StyleColourPicker.tsx`, `apps/web/src/components/sales/ColourPicker.tsx`. Test: scratchpad `check-colour-picker-browser.mjs` (Chrome, 3360, nothing saved).

**Interfaces — Consumes:** Task 1–3. **Produces:** `ValuePicker` gains `onSetMany?: (ids: string[], on: boolean) => void`; without it, several ticks are applied one after another through `onToggle`, each with the form's fresh state (a queue stepped by renders). StyleColourPicker passes `onSetMany` (one new list; colours with finished-goods items stay, with its note). The box shows every picked tag, wrapping. Desktop: the panel in the popover, at least 22rem wide. Phone: a full-screen sheet in a portal (z above the form), Escape and Done close it only.

- [ ] Step 1: write the browser check: New Style, desktop 1440×1000 — paste "white, navy, zz-none" → WHITE and NAVY tags, "Not found: zz-none"; type "1630", Enter → 1630A ticked; type "16", Select all matching → only "16…" colours added; Clear → 0 picked; the list has ≥ 2 columns. Phone 390×844 — the sheet fills the screen; Done closes it with the form still open. New Item (Raw Materials → Fabric) colour box: paste 5 colours → 5 ticked. Sales order line colour box: Select all and paste work. Closes every form without saving.
- [ ] Step 2: run against the current code, fails. Step 3: change the three files. Step 4: `tsc` passes, browser check passes. Step 5: commit.
