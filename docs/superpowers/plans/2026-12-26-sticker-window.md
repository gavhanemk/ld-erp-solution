# Sticker Window (Part 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** The sticker window takes the lot the stock came in with (no Lot box), offers the usual splits as one-press choices, goes item by item with Next, and Packaging pending can tick several rows (or all) for it.

**Architecture:** One server helper splits a spot's stock-without-stickers by lot (lots register only); Packaging pending's rack rows and the requisition's sticker facts use it. The web sticker window (`InwardStickers`) keeps its props and saving, with a new body.

**Spec:** `docs/superpowers/specs/2026-12-26-requisition-issue-stickers-design.md` (Part 2), plus the owner's 26 Dec notes: "why showing lot optional — we generate lot no auto", "less data entry", "less words more impact".

## Global Constraints

- The lot on a sticker is never typed: the stock's own lot from the lots register, or none.
- Same saving as today: `POST /packages` per group, `/packages/batch` for an inward document; printing opens one tab.
- No migrations. Plain English, few words.

## Review Focus

1. Stock of one item in one store from two lots → two rows, each its own lot and quantity.
2. Stock part stickered already → only the unstickered part, newest lot first.
3. A lot not in the register → the row has no lot (never refused by the save).
4. Enter on the last item prints; Back keeps what was chosen.
5. Ticking rows across stores and owners → each its own step.

### Task 1: Stock without stickers, by lot

**Files:** Modify `apps/api/src/services/package.service.ts`, `apps/api/src/services/requisitionIssue.service.ts`, `apps/api/src/routes/packages.routes.ts`; Test `tools/check-sticker-lots.ts`.

- Produces `looseByLot(db, spot: StockSpot, loose?: number): Promise<Array<{ lotNo: string | null; qty: number }>>` — lots of in-rows on the ledger that are in the lots register for that item, newest first, each its in-quantity less the stickers ever made with that lot (root, not VOID, not merged); the spot's loose total spread over them newest first; anything left over with no lot.
- `stickerFacts` loose entries and `/packages/to-label` loose rows: one per lot, with `lotNo` (and `lotLocked: true` when there is one).
- [ ] Check: BUT-001/14L-BR → one entry, lot P013-G011-L011-01-26-27, 144; inside a rolled-back transaction after a 100-piece sticker of that lot → 44 left on that lot. FAIL first, then PASS. Commit.

### Task 2: The sticker window

**Files:** Modify `apps/web/src/components/packages/InwardStickers.tsx`.

- FormFrame `sheet`; title "Make stickers" (or "Stickers for GRN-…"); subtitle: one item — "{qty} {unit} · {store}"; several — "{n} items · step {i} of {n}".
- Several items: a strip of the items (done ✓ / skipped / current), clickable; Back / Next; Enter = Next; the last step's button "Print {n} stickers" makes them all at once.
- Each item: name, code, shade, "{qty} {unit} in {store}", the lot as a fact when there is one. Choices as buttons: "1 sticker · {all}", "{k} × {perPack}" when the item has a pack size below the total, "Custom" (How many × On each, live "= total"), with "Different sizes" inside Custom; "Skip this item".
- No Lot box.
- [ ] Web tsc clean. Commit.

### Task 3: Packaging pending — tick several, or all

**Files:** Modify `apps/web/src/app/(dashboard)/inventory/packages/page.tsx`.

- A tick box per row on "On the racks" and "Received on GRNs", Select all in the head, and "Make stickers ({n})" opening the window on the ticked rows.
- [ ] Web tsc clean. Commit.

### Task 4: The requisition's Make stickers carries the lot

**Files:** Modify `apps/web/src/components/inventory/ProcessDialog.tsx`, `IssueLines.tsx` (`LooseStock.lotNo`).

- [ ] Browser check (3367): Packaging pending tick 3 rows → three steps → Print → the stickers exist with their lots; the requisition's Make stickers makes a sticker with the stock's lot. Commit, show the owner, wait.
