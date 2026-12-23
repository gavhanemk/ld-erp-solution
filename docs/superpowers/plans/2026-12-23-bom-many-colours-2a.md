# BOM window: many colours (Part 2a) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A BOM for 61+ colours saves, its colours are picked from a searchable list instead of a wall of chips, and a colour-wise material with many colour rows can be searched and narrowed to what is still missing.

**Architecture:** Server: one constant for the most colours a BOM may have, used by every BOM colour list in the schemas and the similar-BOM check. Web (BomFormDialog): above `MANY_COLOURS` (12) the "Colours on this BOM" chips give way to a summary and a **Choose colours** panel. It edits a draft and on Apply runs batch versions of the existing tick and untick steps. Colour-wise materials above `MANY_ROWS` (8) lines get a find box, a "Show only missing" switch and a scrolling body. A collapsed colour-wise material above `MANY_COLOURS` says "N of M colours ready" instead of one chip per colour.

**Tech Stack:** Next 15 / React 19, Express + Zod.

**Spec:** docs/superpowers/specs/2026-12-23-bom-many-colours-design.md (Part 2; panels and costing tables are Part 2b)

## Global Constraints

- Keep every existing BOM rule as it is:
  - set-aside lines when a colour is unticked, and their return when ticked again;
  - a new colour's lines mapped by colour (variant lookup);
  - "A BOM keeps at least one colour";
  - approve-time split, versions, costing.
- At or below the thresholds, the screen is exactly as today.
- Colours are never pre-ticked by the new picker: it shows the BOM's current ticks.
- Test copy only (3310 → 5108 → lderp_register); clean up only what a test made. Commit locally; no push.

## Review Focus

- Apply with every colour unticked: refused with "A BOM keeps at least one colour.", nothing changes.
- Untick 58 of 61 then Apply: the 58 colours' own lines are set aside and come back when ticked again, exactly as one-by-one unticking would.
- Tick colours whose items have no colour variant yet: amber pending lines as today; no colour silently skipped.
- A filter or search active while ticking "every line": only the rows shown are ticked.
- An approved (frozen) BOM: the picker opens read-only, with Apply disabled.

---

### Task 1: Server — up to 300 colours on a BOM

**Files:** Modify `apps/api/src/schemas/master.schemas.ts` (lines ~495, 568, 580, 606) and `apps/api/src/routes/master.routes.ts` (similaritySchema ~4366).

- [ ] **Step 1:** API check `check-bom-300-colours.mjs` (test copy).
  - It posts `POST /masters/bom/similar` with 61 colours and 1 line, expecting 200 (today 400).
  - It posts a `createBomSchema`-shaped body through `POST /masters/bom` for a ZZTEST style given 61 colour names in the request only. That expects the response not to be a 400 that names `colors` as too big; it may still be refused for other reasons (style colours), which is fine.
  - Run it. Expected: FAIL (400 "too_big").
- [ ] **Step 2:** `export const BOM_COLOURS_MAX = 300` in master.schemas.ts.
  - Use it for `bomLineSchema.colors`, `createBomSchema.colors`, `updateBomSchema.colors` and `bomColourPriceSchema.byColour`.
  - In similaritySchema: colours `.max(BOM_COLOURS_MAX)`, lines `.max(2000)`.
- [ ] **Step 3:** Type-check the API, restart 5108, run the check. Expected: PASS. Commit: "BOM: up to 300 colours on one BOM".

### Task 2: Choose colours (web)

**Files:** Modify `apps/web/src/components/masters/BomFormDialog.tsx`.

**Interfaces:**
- Produces `dropColours(cs: string[]): void` and `addColours(cs: string[]): void`, the batch forms of `dropColour` / `addColour`. They do, in one pass over local copies of `lines`, `colours` and `aside`, what calling the single form once per colour in order would do. The variant lookups for the added colours run in one `busy('*')` block. One message sums it up.
- `dropColour(c)` becomes `dropColours([c])` and `addColour(c)` becomes `addColours([c])`, with the same messages as today for one colour.
- New local component `ColourChooser({ options, ticked, frozen, onApply(add: string[], drop: string[]) })`, a panel with:
  - a search box;
  - Tick shown, Untick shown;
  - a checkbox grid with colour dots;
  - Apply ("Apply: N added, M taken off") and Cancel.

- [ ] **Step 1:** Browser check `check-bom-choose-colours.mjs`.
  - Intercept in the browser only (no data written): give LD-SH-2601 30 colours in the styles list the BOM reads.
  - Open New BOM and pick LD-SH-2601.
  - Assert no chip group but "30 colours · 30 on this BOM" and a **Choose colours** button.
  - Open it, search "blue", untick the shown ones, and Apply. Assert the summary drops by that many.
  - Untick all and Apply. Assert "A BOM keeps at least one colour." and the count unchanged.
  - Run it. Expected: FAIL (chips shown).
- [ ] **Step 2:** Implement the batch functions and ColourChooser. Show the chooser instead of chips when `colourOptions.length > MANY_COLOURS`.
- [ ] **Step 3:** Run both checks: the new one, and `check-bom-edit-style.mjs` (chips path, 2 colours). Expected: all PASS. Commit: "BOM window: choose colours from a searchable list on styles with many colours".

### Task 3: Many colour rows in a material (web)

**Files:** Modify `apps/web/src/components/masters/BomFormDialog.tsx` (`colourBody`, `materialBlock` header).

- [ ] **Step 1:** Extend `check-bom-choose-colours.mjs`.
  - Make the BTN material By colour on the 30-colour BOM.
  - Assert a "Find a colour" box and "Show only missing" above its rows, and the rows in a scrolling box.
  - Search "blue": only blue rows are shown.
  - Show only missing: only rows lacking an item or quantity are shown.
  - Collapse the material: its header says "N of 30 colours ready", with no 30 chips.
  - Run it. Expected: FAIL.
- [ ] **Step 2:** In `colourBody`:
  - when `ls.length > MANY_ROWS`, show a find box and a "Show only missing" switch (missing = not `componentItemId && qtyPerUnit && (contrast || !wrongFor(l).length)`);
  - filter `ls` for the rows shown;
  - the header tick-all ticks the shown rows;
  - the table sits in a `max-h-[26rem] overflow-y-auto` box with a sticky header.

  In `materialBlock`'s collapsed header, when `colours.length > MANY_COLOURS`, show the "N of M colours ready" line, naming up to 3 colours not ready.
- [ ] **Step 3:** Run the checks. Expected: PASS. Type-check web. Commit: "BOM window: find and narrow a material's colour rows".
