# Tech Pack Form — Stage 2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The tech pack's last four sections (Artwork, Labels and packing, Fit comments and revisions, Quality), the letterhead logo and wash-care symbols on the PDF, a "changed since vN" note, the quick tech pack removed — and the window laid out like the other modules' forms.

**Architecture:** The shared `TechPackContent` gains `artwork`, `labels`, `revision` (this version's "what changed"), `log` (one line per made version) and `quality`; the server schema validates them (JSON, no migration). Pure helpers in `techPackForm.ts` / `techPackPages.ts` cover the new facts and pages; the window becomes stacked `Section` cards (the purchase order's and style form's look) with a header strip and a section bar.

**Tech Stack:** as stage 1.

**Spec:** `docs/superpowers/specs/2026-12-15-tech-pack-form-design.md` (sections 7–10, Make PDF, Files block). Stage 1 plan: `docs/superpowers/plans/2026-12-15-tech-pack-form-stage-1.md`.

## Global Constraints

- Same worktree and branch; commit locally only; no migration in this stage.
- Owner, 15 Dec 2026: "keep ui of form similar to other modules structured and professional" — the window is a `FormFrame` whose body is stacked `Section` cards (`@/components/purchase/Section`: icon + title header, card body, `foldable`, `summary`, `actions`), fields as `form-label` / `form-input` in grids, as the purchase order and the style form are. Who, when and the note at the top (the process-window rule): Made by · Date · What changed in this version.
- Section 7 Artwork is left out of the PDF until a row is added. Country of origin defaults to "India", AQL to "2.5".
- "What changed" is required from v2 on: Make PDF stays enabled and says what is missing (no silent disabled button).
- Wash care and composition are the style's (shown, changed in the style); MRP is the style's.
- Plain English; no `dark:`; StepInput for number boxes; phone width works.

## Review Focus

1. A style with no wash care, composition or MRP: Labels says "—", the PDF is still made.
2. The logo fails to load (no logo, or the browser cannot read it): the PDF is made without it.
3. v2 with "What changed" empty: Make PDF says so and makes nothing.
4. A size ratio for sizes the round does not make: only the round's sizes are offered.
5. The "changed since" note when the sample changed only in something the tech pack does not print (a route step): no note.

---

### Task 1: Shared shape and server schema for sections 7–10

**Files:** `packages/shared/src/techPack.ts`, `apps/api/src/schemas/sampling.schemas.ts`, `apps/api/src/services/sampleTechPack.service.ts` (GET adds `lastPrinted`), `tools/check-tech-pack.cjs`

**Interfaces — Produces (shared):**
```ts
ARTWORK_TECHNIQUES = ['PRINT','EMBROIDERY','APPLIQUE','HEAT_TRANSFER','OTHER'] (+ labels Print, Embroidery, Applique, Heat transfer, Other)
TechPackContent += {
  artwork: Array<{ key; placement; technique; widthCm: number | null; heightCm: number | null; colours; attachmentId: string | null; notes }>
  labels: { countryOfOrigin; mainLabel: { placement; notes }; sizeLabel: {…}; hangtag: {…}; priceTicket: {…};
            folding; polybag; piecesPerPolybag: number | null; cartonMarking; ratio: Record<string /*sizeId*/, number> }
  revision: { changed: string }            // this version's "what changed", typed before Make PDF
  log: Array<{ version: number; date: string; revision: number; changed: string; by: string }>
  quality: { shrinkagePct: number | null; colourFastness; aql; otherTests; notes }
}
```
`emptyTechPackContent()` fills them (country "India", AQL "2.5"); `normaliseTechPackContent` reads them tolerantly. GET `/sampling/:id/tech-packs` adds `lastPrinted: Record<string, unknown> | null` (the newest version's `printed`).

- [ ] Failing checks: a draft with artwork (12 rows max, size ≤ 500 cm), labels (pieces per polybag whole 1–500, ratio values whole 0–999), log, quality (shrinkage 0–100) saves and reads back; 13 artwork rows → 400; GET has `lastPrinted` after a make.
- [ ] Implement; run `check-tech-pack.cjs` → pass; API `tsc` → 0. Commit `Tech pack: artwork, labels and packing, revisions and quality (shape)`.

### Task 2: The facts for sections 7–10

**Files:** `apps/web/src/components/sampling/techPackForm.ts`, `tools/check-sampling-ui.cjs`

**Produces:**
- `startDraft` / `freshenDraft`: a new draft has `include.artwork = false` and the other nine on; a draft from the last version starts with `revision.changed = ''` and keeps `log`; ratio keys for sizes the round no longer makes are dropped.
- `buyerComments(rounds): Array<{ revision: number; colour: string; result: string; comments: string }>` — every decision with words, newest round first.
- `withLogLine(content, line: { version; date; revision; by }): TechPackContent` — appends `{ …line, changed: content.revision.changed.trim() || (line.version === 1 ? 'First version' : '') }`.
- `makeProblem(content, nextVersion): string | null` — "Say what changed in this version (Fit comments and revisions)." when `nextVersion > 1` and `changed` is blank.
- `techPackChangedSince(printedNow, lastPrinted): boolean` — compares colours, materials and measurements only.
- `careLines(style, washOptions): { words: string[]; symbols: string[] }` — from `washCareLines`.

- [ ] Failing checks for each; implement; UI checks → pass; web `tsc` → 0. Commit `Tech pack: facts for artwork, labels, revisions and quality`.

### Task 3: Pages 7–10, the logo and the wash-care symbols

**Files:** `apps/web/src/components/sampling/techPackPages.ts`, `tools/check-sampling-ui.cjs`

**Produces:** `techPackPages` input gains `style: { composition; mrp; } | null`, `care: { words; symbols }`, `rounds` for buyer comments; pages for all ten sections in order; `TechPackPdfHead` gains `logo?: TechPackPicture | null`, `washSymbols?: Record<string, TechPackPicture>`.
- Artwork: table # · Placement · Technique · Size (W × H cm) · Colours · Notes, and the pictures.
- Labels and packing: Care label facts (Wash care words, Composition, Country of origin) and the symbols in a row; Labels table (Label · Placement · Notes, with the price ticket's MRP); Packing facts; Size ratio table.
- Fit comments and revisions: the log table, then Buyer's comments table.
- Quality: facts.
- [ ] Failing checks: ten pages in order with all ticked; artwork left out when ticked off; Labels says "—" for a style with nothing; real PDF of 10 pages contains "Labels and packing" and "page 10 of 10"; a head with `logo: null` still draws. Implement; checks → pass. Commit `Tech pack PDF: artwork, labels and packing, revisions, quality, logo`.

### Task 4: The window like the other modules, sections 7–10, and the Files block

**Files:** `apps/web/src/components/sampling/techPack/TechPackWindow.tsx`, `TechPackParts.tsx`, `apps/web/src/components/sampling/SampleFiles.tsx`, `tools/check-sampling-ui.cjs`

- [ ] Failing source checks: the window body is `Section` cards (`<Section` with `foldable`), a header strip with "Made by", "Date" and "What changed in this version"; Make PDF calls `makeProblem`; parts `ArtworkPart`, `LabelsPart`, `RevisionsPart`, `QualityPart`; Files has no "Quick tech pack from the specification" and shows "has changed since v".
- [ ] Build: header strip (Made by input, today's date shown, What changed textarea with the buyer's comments to copy from); a bar of the ten sections (jump to the card); each card numbered with its icon, an "In the PDF" tick and the unsaved dot in `actions`, folded summary ("3 sketches", "Left out of the PDF"); the four new parts; the style read from `GET /sampling/:id/style` and wash care options from `/masters/dropdown-values?list=WASH_CARE`; logo and wash-care symbols drawn to pictures in the browser (failures leave them out); Files: quick tech pack and its outdated note removed, "The sample has changed since v2: make the PDF again." when `techPackChangedSince`.
- [ ] UI checks and web `tsc` → pass. Commit `Tech pack window laid out like the other modules; sections 7–10; quick tech pack removed`.

### Task 5: End to end and review

- [ ] Extend `scratchpad/guide/check-tech-pack.mjs`: fill an artwork row, labels (country, folding, ratio), quality; v2 refuses an empty "What changed" with the inline message, then makes with it; the log page lists v1 and v2. Screenshot the window.
- [ ] Restart 5102/5103; browser checks, the full suite → pass.
- [ ] One fresh whole-branch review of stage 2; fix Critical/Important with a failing check first; update memory; tell the owner.
