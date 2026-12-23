# BOM window: separate BOM for some colours (Part 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** It is visible which colours are already on another BOM, and a separate BOM for some colours of a BOM is one action that starts a draft copied from it, for only those colours.

**Architecture:**
- **Task 1:** The BOM window reads `GET /masters/styles/:id/colours` (built for the Styles table) to know which BOM each colour is on, and tags colours on another BOM with its version, both on chips and in the Choose colours list.
- **Task 2:** A small `BomSeparateDialog` picks colours of a saved BOM. The BOM list and the BOM window open it. The list then opens a new BOM window with `forStyleId`, `presetColours` and a new `copyFromId`, which opens the existing copy window (BomReusePanel → BomCopyDialog) already on that BOM. The existing copy plan matches lines to the picked colours. No new copy logic and no server change.

**Tech Stack:** Next 15 / React 19.

**Spec:** docs/superpowers/specs/2026-12-23-bom-many-colours-design.md (Part 3)

## Global Constraints

- Keep every existing BOM rule as it is: versions per colour series, approve-time split (approving the new BOM moves its colours off the older approved one), which BOM an order takes, the copy plan.
- The new BOM is a draft: orders keep using the old BOM until it is approved — the screen says so.
- Unsaved changes in the BOM window are never dropped silently: starting a separate BOM from it asks first.
- Test copy only; a test removes only the BOM it made, and approves nothing (approving would change the existing BOM).

## Review Focus

- A colour on two BOMs in use (a draft and an approved): the tag names the BOM orders use (approved first).
- The BOM window opened on the BOM that covers the colour: no tag for that colour.
- All colours picked for a separate BOM: refused ("Leave at least one colour on v1.0; to change all of them, edit this BOM") — a "separate" BOM of every colour is just a new version.
- Starting from a window with unsaved changes: confirm first; Cancel keeps everything.
- The copy window's Copy is pressed: the new BOM's lines are only the picked colours' (and the common ones).

---

### Task 1: Which BOM a colour is on

**Files:** Modify `apps/web/src/components/masters/BomFormDialog.tsx`, `apps/web/src/components/masters/BomColourChooser.tsx`.

**Interfaces:**
- BomFormDialog: `colourBoms: Record<string /* colourKey */, { id: string; version: string; status: string }>`, read from `/masters/styles/${styleId}/colours` (rows' `bom`) when the style is picked.
  - `otherBom(c)` returns the entry when its `id !== current?.id`.
- BomColourChooser: a new prop `onOther?: Record<string /* colourKey */, string /* "v1.0" */>`.

- [ ] **Step 1:** Browser check `check-bom-colour-tags.mjs` (reads only).
  - New BOM for LD-SH-2601: chips White, Sky Blue and Lavender each show "v1.0" with a title naming the BOM.
  - Close; open LD-SH-2601's BOM made for every colour (12 lines): White shows "v1.0" (it is on its own BOM); Sky Blue and Lavender show none.
  - Run. Expected: FAIL (no tags).
- [ ] **Step 2:** Implement. Chip: a small muted "v1.0" after the name, with the title "Also on BOM v1.0 (approved). Approving this BOM moves it off that one." Chooser: the same tag in its list, and "N on other BOMs" in its summary.
- [ ] **Step 3:** Run the check and the earlier four BOM checks. Expected: PASS. Commit "BOM window: show which other BOM a colour is on".

### Task 2: Make a separate BOM for some colours

**Files:** Create `apps/web/src/components/masters/BomSeparateDialog.tsx`. Modify `BomFormDialog.tsx`, `BomReusePanel.tsx` and `apps/web/src/app/(dashboard)/masters/bom/page.tsx`.

**Interfaces:**
- `BomSeparateDialog({ bom: { id; version; status; style?: { code } }, colours: string[], onPick(colours: string[]), onClose })`. It shows:
  - search, and checkboxes for the BOM's colours;
  - the note "A new draft BOM for these colours, copied from v1.0. Orders keep using v1.0 for them until you approve it; approving moves them off v1.0.";
  - the button "Start a separate BOM for N colours". Every colour picked: refused with the sentence above.
- BomFormDialog props:
  - `copyFromId?: string`: passed to BomReusePanel as `openOn`. Also sets the similarity check as reviewed, because the user chose to make a separate BOM. The notice says "A separate BOM for {colours}, from v{version}…".
  - `onSeparate?: (from: Bom, colours: string[]) => void`. When given and the BOM is saved with 2+ colours, a "Make a separate BOM for some colours…" link shows under its colours. If the window has unsaved materials or notes (baseline check), it confirms "This BOM has changes not saved. Leave them and start the separate BOM?".
- BomReusePanel: prop `openOn?: string | null`, which opens its copy window on that BOM once, on mount.
- BOM list page:
  - a row menu item "Make a separate BOM for some colours…" (BOMs not obsolete, 2+ colours, `can('masters','create')`) opens BomSeparateDialog;
  - on pick, it opens the BOM window new with `forStyleId={bom.styleId} presetColours={picked} copyFromId={bom.id}`;
  - the window's `onSeparate` closes it and does the same.

- [ ] **Step 1:** Browser check `check-bom-separate.mjs` (test copy; makes one draft BOM, deletes it for good after).
  - On the BOM list, LD-SH-2601's every-colour BOM → ⋯ → "Make a separate BOM for some colours…".
  - Pick Lavender, then Start.
  - The new window shows LD-SH-2601 with only Lavender ticked, and the copy window open on that BOM.
  - Press Copy, then Save as draft.
  - Read it back through the API: a draft for [Lavender] whose lines are all common or Lavender's.
  - The old BOM is unchanged: still approved, still for every colour.
  - Delete the new BOM for good.
  - Also: pick every colour → refused.
  - Run. Expected: FAIL (no menu item).
- [ ] **Step 2:** Implement per the interfaces.
- [ ] **Step 3:** Run the check and the earlier BOM checks. Type-check web. Commit "BOM: make a separate BOM for some colours of a BOM".
