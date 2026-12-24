# BOM window: Edit style (Part 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An "Edit style" button beside the BOM window's Style box opens the Masters Style form on top of the BOM; saving it refreshes the BOM's style, colours, sizes and routing without losing anything typed in the BOM.

**Architecture:** A small component `BomStyleEdit` fetches the whole style and shows the existing `MasterFormDialog` (stacked, `resource="styles"`, `styleFormFields`) over the BOM form, the same way "+ New item" opens over it. On save it reads the style again and hands it to the BOM form, which replaces that style in its `styles` list, marks colours as already defaulted (so nothing new is ticked) and bumps `routingReload`.

**Tech Stack:** Next 15 / React 19 (apps/web), Express + Prisma API (unchanged).

**Spec:** docs/superpowers/specs/2026-12-23-bom-many-colours-design.md (Part 1)

## Global Constraints

- Keep every existing BOM rule as it is; no API or database change in this part.
- Colours added to the style from the BOM window arrive **unticked** (owner: never pre-tick).
- Plain English on screen; no `dark:` classes; theme tokens only.
- Test copy only: web localhost:3310 → API 5108 → lderp_register. Never live. Clean up only what the test changed.
- Commit locally; no push or PR until the owner says so.

## Review Focus

- The Style form is cancelled: the BOM is untouched and nothing reloads.
- The style's size run is changed while a Base size is picked that the new run does not have: the Base size clears (it would otherwise point at a size the style no longer has).
- A colour ticked on the BOM is taken off the style: it stays on the BOM's chips (existing behaviour, `colourOptions`), still ticked.
- A user without `masters` edit rights: no button.
- An existing BOM being edited (Style box disabled): the button is still offered, since editing the style does not move the BOM.

---

### Task 1: Edit style from the BOM window

**Files:**
- Create: `apps/web/src/components/masters/BomStyleEdit.tsx`
- Modify: `apps/web/src/components/masters/BomFormDialog.tsx` (Style field ~line 3531; state near `addingItem`; stacked dialogs ~line 4736; per-style reload effect ~line 940)
- Test: scratchpad `check-bom-edit-style.mjs` (Playwright, test copy)

**Interfaces:**
- Produces: `export function BomStyleEdit({ styleId, onClose, onSaved }: { styleId: string; onClose: () => void; onSaved: (style: Record<string, unknown>) => void })`. It loads `GET /masters/styles/:id` (fresh), shows a loading line until then, renders `MasterFormDialog` with `open stacked resource="styles" fields={styleFormFields} record={whole} title="Style" columns={4} wide heading="Edit style" submitLabel="Save style"`. On the form's `onSaved`, it reads the style again and calls `onSaved(fresh)`.
- Consumes, in BomFormDialog: `styles`/`setStyles`, `defaultedFor` (ref), `setRoutingReload`, `styleSizes`, `baseSizeId`/`setBaseSizeId`, `can('masters', 'edit')`.

- [ ] **Step 1: Write the browser check** `check-bom-edit-style.mjs`:
  1. log in;
  2. open Masters → Bill of Materials → New BOM and pick style LD-JK-2601 (a ZZTEST style, colours: Black);
  3. assert the Black chip is ticked;
  4. add one material (an item matching "BTN", Qty / pc 2);
  5. assert an "Edit style" button shows beside Style;
  6. click it and assert a second dialog with heading "Edit style" opens while the BOM dialog stays;
  7. add the colour White in the style's Colours picker and press Save style;
  8. assert the style form closes, the BOM shows a White chip **not ticked**, Black **still ticked**, and the material line still has the BTN item with qty 2;
  9. clean-up: `PATCH /masters/styles/:id` with `colors: ['Black']`, then read it back.
  
  Also assert no page errors.
- [ ] **Step 2: Run it.** Expected: FAIL at the "Edit style" button assertion.
- [ ] **Step 3: Create `BomStyleEdit.tsx`** per the interface above.
- [ ] **Step 4: Wire it into BomFormDialog.**
  - State: `editingStyle` (boolean).
  - Beside the Style label (same row, right side), when `style` is set and `can('masters', 'edit')`: a small secondary button "Edit style" (Pencil icon).
  - Render `BomStyleEdit` next to the other stacked dialogs.
  - `onSaved(fresh)`:
    - replace the style in `styles` (map by id, keeping `StyleOption` fields);
    - set `defaultedFor.current = styleId`;
    - `setRoutingReload((n) => n + 1)`;
    - close the dialog.
  - In the per-style reload effect, after sizes load: if `baseSizeId` is not among them, clear it.
- [ ] **Step 5: Type-check and run the check.** Run: `npx tsc --noEmit -p apps/web`, then `node check-bom-edit-style.mjs`. Expected: tsc exit 0; every assertion passes; clean-up shows colours `["Black"]`.
- [ ] **Step 6: Commit** `BomStyleEdit.tsx`, `BomFormDialog.tsx` and this plan: "BOM window: edit the style without leaving the BOM".

Parts 2–4 of the spec get their own plans when reached.
