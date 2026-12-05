# Job Work In, delivery step 1: the 4-step stepper and renames — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run the Job Work In window as four steps, rename its fields, show the item's UOM, and take off the Lot / marking column and the barcode roll list. Nothing changes in the database or the API.

**Architecture:** Everything stays in `CustomerMaterialDialog.tsx`: a `step` state (0–3) shows one section at a time inside the existing window. The existing `Stepper` from `inventory/opening/Frame.tsx` gets an optional click handler. `problem()` also says which step a problem belongs to, so Next checks one step and saving jumps to the step at fault.

**Tech Stack:** Next.js / React, Tailwind classes from `globals.css`, lucide icons.

**Spec:** `docs/superpowers/specs/2026-12-04-job-work-in-4-step-receiving-design.md` (delivery step 1)

## Global Constraints

- Step titles, exactly: `Customer Details`, `Inward Details`, `Item Details`, `Lot Configuration`.
- Field labels: `Customer challan no.`, `Challan date`, `Customer bill no.`, `Bill date`, `Location`, `Notes`, `Rate on challan`, `UOM`.
- No database, schema or API change. Lines and rolls that are not shown are still sent back unchanged when saved (markings, batch number, an existing roll list).
- Colours, fonts and sizes only from the existing classes (`docs/02-design-rules.md`).

## Review Focus

- Opening an old receipt with a roll list and changing its received qty: the save must not fail with no way to fix it. Step 4 shows the roll list's total and "Clear the roll list".
- Enter pressed in a box on steps 1–3 must go to the next step, not hand the receipt over.
- Save draft from step 1 of a new receipt: the message must take the user to the step at fault (Item Details).
- A receipt already waiting for QC: "Save — waiting for QC" must still work from step 4.
- Old markings and batch numbers on a line must survive a re-save even though they aren't shown.

There is no web unit-test setup in this repo (`apps/web` has no test runner). Each task is checked with `pnpm --filter web type-check` and by hand at http://localhost:3000/inventory/customer-material.

---

### Task 1: Clickable steps on the shared Stepper

**Files:**
- Modify: `apps/web/src/components/inventory/opening/Frame.tsx:33-61`

**Interfaces:**
- Produces: `Stepper({ steps, current, reached?, onPick? }: { steps: string[]; current: number; reached?: number; onPick?: (i: number) => void })`. A step `i` with `i <= reached`, `i !== current` and `onPick` set is a button calling `onPick(i)`. Without `onPick`, it renders exactly as today (Opening Stock unchanged).

- [ ] Add the two optional props; render the circle and label of a pickable step inside a `<button type="button">`.
- [ ] Run `pnpm --filter web type-check`. Expected: exit 0.

### Task 2: Four steps in the Job Work In window

**Files:**
- Modify: `apps/web/src/components/inventory/CustomerMaterialDialog.tsx`

**Interfaces:**
- Consumes: `Stepper` from Task 1.
- `problem(): { step: number; message: string } | null`. Step 0 customer, step 1 location, step 2 the line checks, step 3 the roll-list checks.

- [ ] State `step` (0–3) and `reached` (0 for a new receipt, 3 for one opened again). Stepper strip under the header.
- [ ] Step 0 `Customer Details` (renamed labels), step 1 `Inward Details` (`Location`, `Notes`), step 2 `Item Details`, step 3 `Lot Configuration`. One shown at a time.
- [ ] Items table: add a `UOM` column after Received qty (the item's unit, read only). Drop the unit inside the two qty boxes. Rename the heading to `Rate on challan`. Remove the `Lot / marking` column, its help, the roll (ScanBarcode) button and the roll editor row.
- [ ] Step 3 lists the lines (number, item · colour, received with unit). It notes that rolls, tracking unit and the lot number come in the next update. A line with an existing roll list shows "N rolls listed · total". When the metres don't match the received qty, it also shows a warning and a `Clear the roll list` button (`rolls: []`).
- [ ] Footer: `Back` (steps 1–3), `Next` (steps 0–2), and `Save draft` on every step. The primary hand-over / "Save — waiting for QC" button appears in the header and footer on step 3 only. The form's submit (Enter) runs Next on steps 0–2.
- [ ] Next runs `problem()` and stops only if the problem's step is the current one. Save and hand-over run `problem()` and, on a problem, `setStep(p.step)` and show the message.
- [ ] Run `pnpm --filter web type-check`. Expected: exit 0.
- [ ] Check by hand: new receipt through all 4 steps; Save draft from step 1 jumps to Item Details; an existing draft opens on step 1 with all steps clickable.
