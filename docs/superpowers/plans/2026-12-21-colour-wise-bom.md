# Colour-wise BOM — implementation plan (for review)

21 Dec 2026. Status: **proposal, not started.** No code, database or live data has been changed. Nothing here runs until this plan is approved.

## 1. What we are building

One style BOM that holds **common materials** (every colour) and **colour-specific materials** (one or more colours), so that each colour of an order gets exactly its own materials — planned, requisitioned, reserved, issued, cut and costed — using the inventory structure that already works on live.

What already exists and is reused, unchanged:

| Already on live | Used as |
|---|---|
| Colour master — Masters → Parameters → Colour (108 values, each with a code: WHITE WT, YELLOW YL, BLUE BL) | The only colour list. No new colour master. |
| Fabric (and buttons, thread, trims) as a parent item with one variant per colour — FAB-002 → FAB-002/WT, /YL, /BL; each variant linked to its Colour value (174 of 198 fabric items on live) | The colour of a material. No new or duplicate items. |
| GRN lines, stock ledger, rolls and stickers, reservations, issues — all per variant item | Colour tracking downstream. No change. |
| Style colours (WHITE/YELLOW/BLUE…) — all 5 on live match Colour-master names | The colours a BOM line can be for. |
| SO and MO lines carry their colour; each MO line is pinned to its BOM at release | Where the colour filter is applied. |

## 2. How it works today (the gap)

- A BOM belongs to one style and covers one or more colours (`bom.color`, `bom.colors`). Since 8 Dec 2026 one BOM may cover several colours.
- **A BOM line has no colour.** Every line applies to every colour on its BOM. Live's one BOM today (LDCM-SHT-2601, White/Yellow/Blue) has FAB-002/WT for all three colours, so a Yellow or Blue order is planned and requisitioned on white fabric.
- Colour-specific materials are possible only as separate BOMs per colour, repeating every common line.
- Cost and price are one figure per BOM. Cutting checks only that a fabric was issued to the order, not that it is that colour's fabric, and does not check metres given against metres available.

## 3. Database changes — additive only

Two migrations, both additive. Neither changes or deletes an existing row.

### 3.1 `20261222100000_bom_line_colours`

```sql
ALTER TABLE "bom_lines" ADD COLUMN "colors" TEXT[] NOT NULL DEFAULT '{}';
```

- `colors` = the style colours this line is for. **Empty = all colours** (common), which is what every existing line becomes — exactly today's behaviour.
- Same meaning the sample BOM already uses (a sample line's colour null = every colour), so both read alike.
- Prisma: `colors String[] @default([])` on `BOMLine`, with a doc comment.

### 3.2 `20261222100100_bom_colour_costs`

```sql
CREATE TABLE "bom_colour_costs" (
  "id"            TEXT PRIMARY KEY,
  "bomId"         TEXT NOT NULL REFERENCES "bom"("id") ON DELETE CASCADE,
  "colour"        TEXT NOT NULL,
  "materialCost"  DECIMAL(10,2),
  "costPerPiece"  DECIMAL(10,2),
  "marginPercent" DECIMAL(5,2),
  "sellingPrice"  DECIMAL(10,2),
  "pricedById"    TEXT REFERENCES "users"("id") ON DELETE SET NULL,
  "pricedAt"      TIMESTAMP(3),
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"     TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "bom_colour_costs_bomId_colour_key" ON "bom_colour_costs"("bomId", "colour");
```

- One row per colour of a BOM **only when the BOM has colour-specific lines**: that colour's material cost (common + its own lines) and cost per piece (plus the BOM's labour, job work and overhead).
- `sellingPrice` / `marginPercent` stay empty unless "Price by colour" is used; empty = the style's one price (`bom.sellingPrice`) applies. Default stays one price per style.
- No rows for existing BOMs. Every reader falls back to the BOM's own figures, as today.
- The BOM header keeps its fields. For a colour-wise BOM, `totalCost` / `costPerPiece` hold the first colour's figures, so any screen that still reads one figure shows a real one.

Nothing else changes: no change to items, variants, Colour master, GRN, stock ledger, stickers, requisition lines or reservations.

## 4. Rules

1. **A line is "All colours" or specific colours.** Specific colours must be among the BOM's own colours (no spelling-variant colours). Ticking every colour is saved as "All colours".
2. **Same material twice**: the same item, process and part may not be on two lines whose colours overlap ("FAB-002/WT is already on the BOM for WHITE").
3. **Every colour needs fabric** before the BOM can be approved: a common fabric line, or one of its own. "YELLOW has no fabric line" stops Approve (a draft can still be saved).
4. **Variants, never parents** — the existing rule ("pick one of its variants") stands.
5. **A colour's materials** = the lines for all colours + the lines for that colour. One shared helper decides this everywhere (`lineForColour(line, colour)` in `lib/bomColours.ts`, case-insensitive, the same matching as today's `bomCovers`). It is always applied with the **MO / order line's colour**.

## 5. Screens

### 5.1 BOM form (Materials step)

- New **Colours** column on each line: a chip "All colours", or the colours it is for; a small picker of the BOM's colours to change it.
- **Split by colour** on a line whose item is a variant (e.g. FAB-002/WT):
  - For each BOM colour, finds the same parent's variant whose Colour value matches the garment colour (WHITE → FAB-002/WT, YELLOW → FAB-002/YL, BLUE → FAB-002/BL), using the existing variants list (`GET /masters/items/:id/variants`) and the existing matching rule of the fabric suggestion. Each gets its own line, same quantity, process and part, at that variant's standard rate.
  - A colour with **no variant yet** shows an amber row: "FAB-002 has no YELLOW variant — add it in FAB-002's Variants", with a link that opens the item's existing **Variants** window. After adding it, **Find again** fills the row. Nothing is created from the BOM form.
  - Any split line can be changed by hand (contrast fabric, a different button).
- The footer shows **material cost per colour** when lines differ ("WHITE ₹210.40 · YELLOW ₹212.10 · BLUE ₹212.10"); one figure when they do not.

### 5.2 Costing and Pricing steps

- Costing: labour, job work and overhead stay BOM-wide, as now; a small **Cost per colour** table shows material + those = cost per piece for each colour.
- Pricing: **One price for all colours** (default, as now). A switch **Price by colour** shows a margin / price per colour. Price stays editable after approval, as now.

### 5.3 Elsewhere

| Screen | Change |
|---|---|
| BOM register (Masters → BOM) | Material/pc and Cost/pc show a range (₹210–₹212) for a colour-wise BOM; a "colour-wise" tag |
| BOM detail and BOM print | A Colours column; a cost-per-colour table under the lines (like the existing size totals) |
| BOM history | Records "Colours changed: All → WHITE" on a line |
| Create from Existing BOM / Copy to another colour | Carry each line's colours; copying to one colour keeps that colour's lines and the common ones |
| MO window → Materials | A read-only **Standard use by colour**: for each colour, pieces × BOM quantity per piece of its lines (see §6.4) |

## 6. Downstream flow

### 6.1 Planning, requisition, reservation, issue

- **Materials plan** (`materialPlan`): for each MO line, only that colour's lines are counted (filter at the BOM line loop). Rows stay merged by item / ownership / department / style, so common trims are still one row, and each colour's fabric variant is its own row.
- **Requisitions, reservations and issue need no change**: they already work per variant item (a reservation is per requisition line and item; issue by sticker refuses a roll of another item). Because each colour's fabric is its own variant, the colour mapping flows through on its own.

### 6.2 Cutting

Applies only to an MO line whose BOM has colour-specific lines (so never to existing BOMs and running MOs):

- **Issue to cutting contractor / lay / receive**: the fabric must be one of that colour's fabric lines. Otherwise: "YELLOW is cut from FAB-002/YL; FAB-002/WT is WHITE's fabric."
- **Metres**: the fabric given to a cutter may not be more than that fabric's metres issued to the order and not yet given to other lays or used ("37.0 m issued, 30.0 m with Ramesh — 7.0 m left"). The receive step already checks used + waste against what is left.
- The work card's fabric (Fabric quality, lot) shows that colour's fabric, not the order's first.
- This is also what the bulk "Issue for cutting" window (next job) uses: a colour stays "fabric not issued yet" until its own fabric is issued.

### 6.3 Costs that read a BOM

All of these take the colour's own figures (common + its lines, or `bom_colour_costs`) instead of the BOM-wide one, falling back to the BOM's figures when it has no colour-specific lines:

- MO cost sheet and profit per order; quotation / SO rate guide (cost and price for the line's colour);
- Finished Goods In valuation rates; job-work challan values and the challan print rate;
- Style Costing's estimate (Sales → profit per order) and its colour rows (#209).

### 6.4 Colour-wise consumption

- **Fabric**: actual per colour, as today, from each colour's lays (used, waste, end-bits), now checked against that colour's own BOM fabric.
- **Trims**: standard per colour = BOM quantity per piece × that colour's pieces (cut, then packed). Shown on the MO window (Standard use by colour) and available to Style Costing.
- Style Costing (actual cost only): issued trims are shared between colours in proportion to standard use instead of by order quantity alone — a fairer share. **Needs your OK** (it changes how #209's colour rows split shared costs).

### 6.5 Sampling

- Sample → Masters BOM keeps working (one BOM per approved colour, all lines common). The sample screens that read a Masters BOM skip lines that are not for the sample's colour.
- Later and optional: the sample handover could write one style BOM with per-line colours instead of one BOM per colour.

## 7. Backward compatibility

| Concern | Why it is safe |
|---|---|
| Existing BOMs | Every existing line gets `colors = {}` = all colours. Plans, costs, prices and cutting read exactly as today. |
| Approved BOMs and history | Not rewritten. No backfill. Editing an approved BOM still makes a new version (a copy), which carries the new field. |
| Running MOs | Pinned by reference to their BOM version at release (`lockBoms`). Those BOMs' lines are all-colours, so plans, requisitions and cutting are unchanged. The new cutting checks apply only to BOMs with colour-specific lines. |
| Per-BOM separate colour BOMs (the pre-8 Dec way) | Keep working; their lines are simply all common. |
| Old code with the new database (between migration and deploy) | Old code never reads the new column; new rows get the default. The new table is unused by old code. Migrate first, then deploy, as docs/05 requires. |
| Rolling back the code after colour-wise BOMs exist | Old code would read their lines as all colours and over-plan. If a rollback is ever needed, hold requisitions on colour-wise BOMs until it is undone. The database columns can stay; they harm nothing. |
| Inventory, GRN, ledger, variants | Not touched. |

**Proof before release**: a check run on a copy of live data that the materials plan, cost sheet, quotation guide, FG rates and job-work values of **every existing MO and BOM** are identical before and after the change.

## 8. Existing defects found on the way (fixed in the same work, each small)

1. **Fabric reconciliation** counts only the first BOM line of an item, so a fabric used twice (body + collar) is under-counted. It should add the lines up.
2. **Copying a BOM** copies its stored totals without working them out again.
3. **BOM history** keys a line by item + part, so two lines of one item (WHITE and YELLOW) would be mixed up; it needs the colour in its key.
4. The **variant-parent check** is skipped on BOMs made from a sample handover.

## 9. Affected code (mapped on the current code; line numbers move after rebasing on main)

API: `schemas/master.schemas.ts` (line colours) · `services/bom.service.ts` (lines, cost per colour) · `routes/master.routes.ts` (create, update, copy, price, similar) · `services/bomHistory.service.ts` · `lib/bomColours.ts` (the shared rule) · `services/manufacturing.service.ts` (plan) · `services/moCostSheet.service.ts` · `services/styleCosting.service.ts` · `routes/quotation.routes.ts` · `routes/finishedGoods.routes.ts` · `routes/productionFloor.routes.ts` (challan rate) · `services/jobWork/floorOrder.service.ts`, `order.service.ts` · `services/reconciliation.service.ts` · `reports/definitions/fabric-consumption.ts` · `services/routing.service.ts` (fabrics per colour) · `services/cutting.service.ts`, `sticker/lay.service.ts`, `jobCard.service.ts` (cutting rules, work card fabric) · `services/sampling.service.ts`, `sampleHandover.service.ts`, `packages/shared/src/sampleBom.ts`.

Web: `components/masters/BomFormDialog.tsx` (Colours column, Split by colour, per-colour totals, Pricing switch) · `BomDetail.tsx` · `app/(print)/print/bom/[id]` · `app/(dashboard)/masters/bom/page.tsx` · `BomReusePanel.tsx` · `production/ManufacturingOrderDetailDialog.tsx` (Standard use by colour) · sampling readers.

Not touched: items, variants, Colour master, GRN, stock ledger, stickers, requisition lines, reservations, issue.

## 10. Phases and release

Built on a **new branch from the latest main** (`feat/colour-wise-bom`) in its own working copy, apart from the unpushed production-screen work.

| Phase | Contents | Migration |
|---|---|---|
| 1 — BOM | Line colours, Split by colour, rules §4, per-colour cost on the form, register, detail, print, history, copy | 3.1 + 3.2 |
| 2 — Planning and costs | Plan filter, cost sheet, quotation guide, FG rates, job work, Style Costing estimate, Price by colour | — |
| 3 — Cutting and consumption | Colour's fabric only, metres check, work card fabric, Standard use by colour, reconciliation | — |

- Each phase tested on the local copy; you test on localhost; then one release (or one per phase, your choice).
- Migrations: `migrate status` on live, a backup, then `migrate deploy` — **only when you say so**, before the release is merged. Deploys never migrate.
- Before the pull request: rebase on main and check every open branch for overlaps.

## 11. Decisions needed

1. **A substitute fabric at cutting**: always refused, or allowed by a production manager with a reason (recorded)? *Recommended: manager with a reason.*
2. **Approve blocked when a colour has no fabric line?** *Recommended: yes.*
3. **Style Costing**: share issued trims between colours by standard use rather than by order quantity? *Recommended: yes.*
4. **Release**: one release for all three phases, or one per phase?

My own calls, open to change: ticking every colour saves as "All colours"; a colour-wise BOM's header figures hold its first colour's; labour, job work and overhead stay BOM-wide (the same for every colour).

## 12. The Materials step as a style BOM (owner's design, approved 21 Dec 2026)

The owner asked for the Materials step to become a dynamic style BOM screen, and approved the clickable mockup "exact like" it, with the three recommendations below. Materials → Costing → Pricing stay as they are.

**What the screen does**
- **Colours on this BOM** as chips. Ticking a colour gives every colour-wise material a line for it, its variant found by colour. Unticking one sets its lines aside (kept until the form closes, never saved); ticking it again brings them back.
- **Materials**, one row each: name (the item's, or the parent fabric's for a colour-wise one), category · process, a **Common | Colour-wise** switch, which colours are covered (amber where one still needs something), quantity, and cost (a range when colour-wise). A row opens into its lines.
- **Common**: one line for every colour. **Colour-wise**: a line for each colour or group of colours, each marked Auto-mapped (its colour's variant), Chosen (picked by hand, or one item for several colours) or No variant.
- **Actions**: Split by colour; Make common; Copy to colours (each colour takes the item's variant in its own colour where there is one); Bulk assign (one item for the lines ticked, made one line for their colours); Apply to selected colours (quantity and/or rate); One line for each of its colours; Add the missing colours; Duplicate and Remove material.
- **Material per piece** beside the list: each colour's material, the style's range and average. **To finish**: what is left, each a link to its material; the ones that stop the save are shaded (a waiting variant, a half-filled line, a colour no longer on the BOM). A colour with no line in a colour-wise material, a missing rate or process are listed but save (a contrast trim on some colours only is allowed).

**Decisions (the owner's yes to the recommendations)**
1. A small saved field per line, `bom_lines.materialGroup`, so one material's colour lines stay together on screen. Additive and nullable; nothing else reads it. Lines saved before it each open as a material of their own (a colour line from a test BOM joins its fabric's other colour lines).
2. A draft's colours can change (`PATCH /bom/:id` takes `colors`): each must be on the style, at least one stays, none may clash with another BOM of the same version. An approved BOM's colours change on a new version, as everything else on it does. The change log names colours added and taken off.
3. The style's material shows as a range and an average; Costing and Pricing keep each colour's own figures.

Migration: `20261222100200_bom_line_material_group` (with 3.1 and 3.2, live before merge).
