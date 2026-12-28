# Bulk Issue (Part 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Quantity items are issued by typing a quantity (the server takes it from their stickers oldest first and lists them), scan-each items as now, chosen per item category; a requisition's QR opens its issue window; statuses read Pending / Partially issued / Fully issued.

**Spec:** `docs/superpowers/specs/2026-12-28-bulk-issue-material-gate-design.md` (Part 1).

## Global Constraints

- One migration only: `item_categories."issueMode"` (enum IssueMode QUANTITY | SCAN, default QUANTITY); SCAN set on Fabric categories (own or parent's name contains "fabric") and on categories with `trackOnFloor`. Written by hand, never `migrate dev`; local copies only until the owner says.
- Stickers on the material stay; stock, sticker balances and the ledger move together; FIFO = oldest first (createdAt, code), never grade R/Q, only the requisition's usable brand shares.
- Plain words, few of them. Every number box a StepInput.

## Review Focus

1. A quantity bigger than the stickers hold → the rest from stock without a sticker; more than both → refused, nothing issued.
2. Two quantity lines of the same item and store in one go → their stickers never taken twice.
3. A sticker part used → keeps its code with its balance; the slip names it.
4. A Scan-each item typed → still refused with the scan reason.
5. A new sub-category under Fabric → Scan each by itself.

### Task 1: The category setting

Files: `packages/database/prisma/schema.prisma`, migration `20261228140000_category_issue_mode`, `apps/api/src/services/package.service.ts` (`PackageRule.issueMode`, `packageRules`), master create (new sub-category takes its parent's), `apps/web/src/components/masters/categoryFormFields.ts` ("Issue by", shown when stickers are on). Check `tools/check-bulk-issue.ts`: Fabric → SCAN, Trims → QUANTITY, a new sub-category under Fabric → SCAN.

### Task 2: Typed quantities take stickers oldest first

Files: `apps/api/src/services/requisitionIssue.service.ts` (`issueTyped(tx, mrId, body, user)` → `{ typed, picked: Array<{ packageId; code; qty; unit; rack; item; lineId }> }`; `stickerFacts.byQuantity`; `bySticker` = Scan-each lines only), `apps/api/src/routes/inventory.routes.ts` (SCAN_TO_ISSUE only for Scan-each; `/issue`, `/issue/preview`, `issue-all` use `issueTyped`; previews return the pick list on the slip). Check: a 25-unit quantity over stickers of 10 → 3 stickers, last part used; more than stickers + loose → refused; Scan-each typed → SCAN_TO_ISSUE.

### Task 3: The window

Files: `IssueLines.tsx`, `issueCart.ts`, `ProcessDialog.tsx`, `MaterialIssueDocument.tsx` (pick list; requisition QR). Quantity lines: tick, Issue now (filled with what is still needed and in store), Select all, footer "Issue selected (n)"; scan-each lines as now. Web tsc clean.

### Task 4: QR opens the requisition; status words

Files: `services/sticker/lookup.ts` (requisition's screen = its issue window), scan page (a requisition goes straight there), requisitions page (`?open=…&process=1` opens the window), status words (list and MO material). Web + API tsc clean.

### Task 5: Browser check on 3367, show the owner, wait

Fixture: a requisition with a quantity trim over several stickers, a fabric (scan each), a typed label. Issue selected → slip lists the stickers → Confirm → stickers' balances and the requisition "Fully issued"; scanning the requisition's number opens its window.
