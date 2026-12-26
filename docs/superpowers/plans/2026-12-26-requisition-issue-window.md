# Requisition Issue Window (Part 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The requisition window issues by "scan, then confirm once", makes stickers in place for stock that has none, and has the ERP's Purchase Order look.

**Architecture:** The body of `POST /packages/:id/issue` becomes a shared service function; a new combined issue runs every picked sticker through it and the typed lines through `issueRequisition` in one transaction, with a dry-run preview and a dry-run check per sticker. The web keeps one window (`ProcessDialog`); the Issue tab's lines and cart move into their own component and hook.

**Tech Stack:** Express + Prisma 5.22 (schema ld_erp), Next.js + React, tsx checks in `tools/`.

**Spec:** `docs/superpowers/specs/2026-12-26-requisition-issue-stickers-design.md` (Part 1).

## Global Constraints

- Plain English in every word the user sees; no internal codes in messages.
- Every number box is a `StepInput`; Save stays pressable and says what is missing (no silent disabled save).
- Never touch live; tests only against local copies (port 5433), refusing any non-local URL.
- No migrations in Part 1.
- The per-sticker route `POST /packages/:id/issue` keeps its behaviour exactly (phones and the bulk window use it).
- FIFO, held grades (R/Q), brand shares, owners, fixed assets, floor-tracked rolls: the same rules as today.

## Review Focus

1. The same sticker picked twice, or two stickers whose total passes what is owed → refused before Confirm, never half issued.
2. A sticker picked here is issued from a phone before Confirm → Confirm refuses with its reason; nothing of the go is issued.
3. An older sticker in the cart with a newer one of the same item → the newer one is not FIFO-blocked by the older one.
4. A typed line and stickers in one go where one sticker fails → the whole go is refused (one transaction).
5. A sticker item whose stock is part stickered, part loose → the window offers both Pick sticker and Make stickers for the loose part.

---

### Task 0: Test stack for this worktree

**Files:** none in the repo (scratchpad scripts only).

- [ ] Copy `lderp_sizechange_clean` to `lderp_reqissue_test` and `lderp_reqissue_clean` (copy-db.mjs); `migrate deploy` both with explicit local URLs.
- [ ] Start API 5167 and web 3367 from `C:\Users\Admin\Desktop\LD ERP Requisition Issue` (start scripts as start-sz-*.ps1, own ports, `FRONTEND_URL=http://localhost:3367`).
- [ ] Fixture script `ri-fixture.mjs` (local DB only): one approved requisition for an MO with three lines — a sticker-category item with 8 pcs loose (no sticker), an item with two stickers (older 5, newer 10), an item whose category does not track stickers with 20 in store.
- Expected: `curl http://localhost:5167/api/site` answers; the fixture prints the MR number.

### Task 1: Sticker facts on the window's data

**Files:**
- Create: `apps/api/src/services/requisitionIssue.service.ts`
- Modify: `apps/api/src/routes/inventory.routes.ts` (GET `/requisitions/:id/fulfil` adds `stickers`)
- Test: `tools/check-requisition-issue.ts`

**Interfaces:**
- Produces: `stickerFacts(tx: Prisma.TransactionClient, mrId: string): Promise<{ bySticker: string[]; loose: Array<{ lineId: string; warehouseId: string; store: string; qty: number }> }>` — `bySticker` = line ids whose item's category rule is tracked (`packageRules`) or that have IN_STOCK packages; `loose` = per line and store, `positionOf(...).loose` > 0, for lines in `bySticker`.

- [ ] Write the check: for the fixture's loose line, `bySticker` includes it and `loose` has qty 8 in its store; the untracked line is not in `bySticker`; the stickered line is in `bySticker` with no loose entry.
- [ ] Run (`cd apps/api && DATABASE_URL=… npx tsx ../../tools/check-requisition-issue.ts`) — FAIL (no function).
- [ ] Implement `stickerFacts`; add `stickers` to the fulfil reply.
- [ ] Run — PASS. Commit.

### Task 2: One sticker's issue as a shared function

**Files:**
- Modify: `apps/api/src/services/requisitionIssue.service.ts`, `apps/api/src/routes/packages.routes.ts`
- Test: `tools/check-requisition-issue.ts`

**Interfaces:**
- Produces: `issueFromPackage(tx, packageId: string, input: { mrId: string; lineId: string; qty: number; fifoReason?: string | null; toContractorId?: string | null }, user: AuthRequest['user'], opts?: { exclude?: string[] }): Promise<PackageIssued>` where `PackageIssued` is the object the route returns today (`pkgId, scannedId, code, mrId, mrNumber, left, issuedAs, newSticker, fifoReason, onFloor, message`) plus `audit: { mr: unknown; handedOver: unknown }`. `opts.exclude` goes to `checkFifo`'s exclude list.

- [ ] Checks: issuing 3 of the newer sticker without a reason → `FIFO_OLDER`; issuing 3 of the older → `left` 2; issuing a sticker against a line of another item → `WRONG_ITEM`; the newer sticker with `exclude: [older id]` → not FIFO-blocked.
- [ ] Run — FAIL. Move the route body into the function; the route keeps `onceFor`, audit and reply. Run — PASS. Commit.

### Task 3: One issue for stickers and typed lines, its preview, and a sticker check

**Files:**
- Modify: `apps/api/src/services/requisitionIssue.service.ts`, `apps/api/src/routes/inventory.routes.ts`, `apps/api/src/schemas/inventory.schemas.ts`
- Test: `tools/check-requisition-issue.ts`

**Interfaces:**
- Produces `issueAllSchema`: `{ stickers: Array<{ packageId; lineId; qty>0; fifoReason?; toContractorId? }> (max 200), lines: issueRequisitionSchema lines (may be empty), requestId? }`, refused when both are empty ("Nothing to issue").
- Produces `issueAll(tx, mrId, body, user): Promise<{ mrNumber: string; stickers: PackageIssued[]; handedOver: string[]; stillOwed: number }>` — stickers in the order given, each with `exclude` = the go's other package ids; the same package twice → `SAME_STICKER_TWICE`; then the typed lines via `issueRequisition` (typed rules, so SCAN_TO_ISSUE still guards them).
- Produces routes: `POST /inventory/requisitions/:id/issue-all/preview` → `{ data: MaterialIssuePrint }` via `dryRun(issueAll + requisitionPrintData)`; `POST /inventory/requisitions/:id/issue-all` → `onceFor(requestId, 'MR_ISSUE_ALL')`, audit per sticker and for the requisition, reply `{ message, data: { mrNumber, issued: PackageIssued[] (no audit), stillOwed } }`; `POST /inventory/requisitions/:id/check-sticker` body `{ code: string; picked: Array<{ packageId; lineId; qty }>; fifoReason? }` → `{ data: StickerCheck }`, where `StickerCheck = { ok: true; packageId; code; lineId; qty; max; unit } | { ok: false; packageId: string | null; code: string; lineId: string | null; problem: { code: string; message: string } }`. Line chosen: the requisition line of the sticker's item and owner with the most still owed after `picked`; qty = min(sticker qty, owed − picked on that line). Permission: the requisition `edit`, as the issue.

- [ ] Checks: one go with the older sticker (5), the newer (3) and the untracked line (20) → line issued 8 and 20, older empty, newer 7 left; the same package twice → refused, nothing issued; a go whose second sticker is held → refused, the first not issued either; `check-sticker` on the newer sticker with nothing picked → `ok:false`, `FIFO_OLDER`; with the older already picked → `ok:true`, qty capped at what is owed.
- [ ] Run — FAIL. Implement. Run — PASS. API type-check (`tsc --noEmit -p apps/api`) clean. Commit.

### Task 4: The Issue tab — cart hook and lines

**Files:**
- Create: `apps/web/src/components/inventory/issueCart.ts` (hook), `apps/web/src/components/inventory/IssueLines.tsx` (scan bar + table + phone cards)
- Modify: `apps/web/src/components/inventory/processPlan.ts` (`FulfilData.stickers`)

**Interfaces:**
- Produces `useIssueCart(mrId: string, rows: Row[])` → `{ picks: Pick[]; typed: Record<lineId, string>; scan(code): Promise<void>; add(check: StickerCheck); setPickQty(packageId, v); removePick(packageId); setTyped(lineId, v); setFifoReason(packageId, reason); setReceiver(packageId, contractorId); body(): IssueAllBody; summary: string /* "8 pcs Test button, 20 pcs Thread" */; problem: { text: string; lineId?: string } | null; message: string | null; reset() }`. `Pick = { packageId; code; lineId; qty: string; max; unit; problem?: { code; message } }`.
- Produces `IssueLines({ rows, cart, stickers, onMakeStickers(lineId, warehouseId), onBuy(lineId) })`.
- Table columns: # · Item · Needed · Issued · To issue now · In store · Action. Action per line as the spec lists it (Pick sticker / Make stickers with the reason in words / both / quantity box / Short · Buy / nothing to do, in words).
- Pick sticker opens the line's stickers (from `GET /packages/pick`, oldest first) and runs `scan(code)` for the one chosen. FIFO_OLDER on a pick shows the reasons box (`FifoOverride`) on the chip; with a reason it is checked again.

- [ ] Web type-check clean. Commit.

### Task 5: The window — look, top, footer, Make stickers

**Files:**
- Modify: `apps/web/src/components/inventory/ProcessDialog.tsx`

- [ ] FormFrame with `purchase-sheet` and the sheet-head / form-section / sheet-foot hooks; the switcher strip compact; one row of facts; one progress line ("3 of 5 ready · 1 needs stickers · 1 short · 0 issued").
- [ ] Issue tab renders `IssueLines` with `useIssueCart`; footer says `cart.summary` and has Review & Issue → `issue-all/preview` → the existing `PreviewConfirmDialog` + `MaterialIssueDocument` → Confirm & Save → `issue-all` → message, `reset()`, read again, part-used stickers offered "Reprint with balance".
- [ ] Make stickers: `InwardStickers` with one `LabelTarget` (item, store, owner, `max` = loose qty, `packType` and `perPack` from the item); on done, each new sticker code runs `cart.scan(code)` until the line is covered.
- [ ] A refusal at preview or Confirm names the item and why; SCAN_TO_ISSUE (stock changed since the window read it) shows "has no sticker yet" with Make stickers on that line.
- [ ] Today's polling for issues made from a phone stays (paused while the sticker window is open).
- [ ] Reserve and Indent tabs keep their table and save, in the new look. `ScanIssue`, `StickerToUse` and `ScanIssueModal` leave this window (the bulk window keeps them).
- [ ] Web type-check clean. Commit.

### Task 6: Browser check on 3367

- [ ] Script (scratchpad): open the fixture MR; the loose line says it has no sticker and offers Make stickers; make 1 sticker of 8 → it lands on the line; Pick sticker on the stickered line picks the older; scanning the newer while the older is picked is taken; type 20 on the untracked line; Review & Issue shows one slip with all three; Confirm → the requisition is issued in full; no page errors; screenshots at 1440 and on a phone width.
- [ ] Reset the test copy, commit, show the owner, wait.
