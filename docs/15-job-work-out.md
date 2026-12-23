# 15 — Job Work Out: Phase 0 design note

**Status:** Phase 0 **approved on 11 Dec 2026**, with the decisions recorded in §8.1. Phase 1 has started.
**Spec:** `docs/Job Work Out Master Build Prompt.md` (written against `dbd51c9`).
**Checked against:** `main` at `c6357d3e` (#144, 10 Dec 2026). No job-work file changed between the two commits, and no open branch touches job work or `floor.service.ts`.
**Written:** 11 Dec 2026.

This note answers the six things Phase 0 asks for. It also lists what the code does differently from the spec, and the defaults I took to keep the clerk's day simple.

---

## 1. What changed against the spec

### 1.1 The spec's "what exists" (§2)

Most of §2 is right. These five points are different in the code.

| Spec says | Code does | Where |
|---|---|---|
| "Rolls are picked" | Only a **customer's** stickered rolls are picked at Send out. Our own goods go by quantity, and their stickers move later in the outward labels window. | `JobWorkDialogs.tsx:435-438`, `inventory.routes.ts:5454` |
| "A manager approves when a value is typed or missing" | A **missing** value is refused (`VALUE_MISSING`) until someone types one. Only a typed value that is new, or differs from the known value, goes to approval. Approving re-dates the challan to the approval day. | `inventory.routes.ts:5751-5763`, `:7142` |
| Onward challans "keep the original GST date" | They do when made. But **approving** a challan overwrites the GST base date on every line of ours, onward lines included. See D9. | `inventory.routes.ts:7145-7150` |
| Floor: "a transfer to a vendor takes a JW challan number" | True. But it is a `ProcessTransfer`, not a `JobWorkChallan` row. It moves no stock and carries no value. | `floor.service.ts:308` |
| Floor `JobWorkOrder` statuses OPEN / CLOSED / CANCELLED | **CANCELLED is never written.** Only OPEN (on create) and CLOSED (on close). | `floor.service.ts:362`, `:990` |

Also true, and not in the spec:

- The Receive back dialog allows **one row per challan line**.
- The **JW series is shared** by store challans, floor transfers and sampling job work (`numberSeries.ts:71`).
- `tools/check-job-work.mjs` has **29 checks**, as the spec says. They cover the challan, a partial return, two refusals, a closing return with waste, and customer material in. They do **not** cover approval, rolls, onward challans, rejected or damaged pieces, the debit note, close by hand, cancelling a receipt, a customer's goods on a challan, or the request id. The 15 job-work checks are skipped when the test store has no stock.
- `tools/check-production-floor.ts` has 11 job-work checks and 4 refusals (Order B, lines 450-509). None of them checks stock value or accounts.

### 1.2 Defects D1–D8

All eight are confirmed. Three have more to them than the spec says.

| # | Confirmed | What more I found |
|---|---|---|
| D1 | Yes. The dialog and the server both default to the sent item's rate (₹/metre) for damaged output pieces. | The receipt already works out the right value per piece (`inventory.routes.ts:6426`) but never stores it. For a customer's goods the rate is empty or 0. |
| D2 | Yes. Close by hand writes a real JWR with everything as `wastedQty`. | **That JWR can be cancelled from the page.** The challan reopens, but `closedAt`, `closedBy` and `closeReason` stay set. Listed as D10. |
| D3 | Yes. "Table 5B" lists onward challans. | **5A** is also off. A receipt has no "returned by", so every row is put under the challan's job worker. For goods that came back on an onward challan, the "original challan" column shows the onward challan. |
| D4 | Yes. Returned goods carry material value only. | — |
| D5 | Yes. "Goes to" lists every active store (up to 100). | `WarehouseKind.JOB_WORK` exists but nothing requires it. |
| D6 | Yes. Typed, trimmed to 20 characters, never checked. | The receipt has `eWayBillNo` but no date. |
| D7 | Yes. The dialog offers sales orders only. | The API already accepts `moId`; only the dialog lacks it. |
| D8 | Yes. Bills are linked to a challan only by supplier. | The server also lets a bill link to a challan still **waiting for approval**; only the screen hides it. Floor bill numbers are free text on the `WipEvent`. |

### 1.3 New defects to fix in the same work

| # | Defect | Fix, and in which phase |
|---|---|---|
| D9 | Approving a challan re-dates the GST base date of **onward** lines to the approval day. They must keep their parent's date (R11). | Approval re-dates only fresh lines of ours. **Phase 1, first commit.** |
| D10 | Cancelling a close-by-hand receipt reopens the challan but leaves it marked closed. | Cancelling a receipt that reopens a challan also clears its close fields. Later, close by hand is replaced by **Write off as lost** (Phase 4). **Phase 1, first commit.** |
| D11 | **Receive back** and the **debit note** have no double-save guard (`createOnce`). The debit note also takes no row lock. E26 needs both. | Add `createOnce` and a row lock. Phase 3 (receipts) and Phase 4 (notes). |
| D12 | **Stock in JOB_WORK and WIP stores counts as free stock.** It is offered to requisitions, reservations, issue, the MO material plan and reorder. The stock reports already leave those stores out. R18 says it must not be offered. | Add `JOB_WORK` to `NOT_OFFERED_KINDS` in `availability.service.ts`. Leave WIP alone; it belongs to the floor. **Phase 2.** |
| D13 | The Job Work Material report hard-codes the 60-day GST warning and ageing at 15/30/60 days. | Read them from settings (default 30/60/90 and 60). Phase 6. |
| D14 | Floor order numbers with a brand prefix pass 16 characters, e.g. `VHAGAR-2627-0001-JW1` is 20. | No change. The order number is an internal reference; the number GST cares about is the challan's JW number. Noted only. |

### 1.4 Where the spec meets the house rules

| Point | Decision |
|---|---|
| The spec gives Inspect to `quality:create`. **There is no `quality` module**; the 13 modules are fixed. | Inspect uses `inventory:create`. The person who received may also inspect, as in GRN QC. |
| `docs/04` §1 lists no JWO or JWQ document. | Add both series the same way JWLOT was added: in `seed-core.ts`, plus a migration that inserts them for every company that lacks them. The "one series for GST" rule (`docs/09` §3) is about challans, and challans stay on JW. |
| `docs/07`: rejected goods stay in the same store; there is no rejection store. | The inspection hold is a grade, not a store (§3). |
| `docs/08` §2: "the value of the one carries into the other". | Still true for the material. R46 adds the job worker's charge on top, which is what the goods cost. The books are periodic: the bill goes to Job Work Charges, and closing stock includes the charge, so the year's profit is right. `docs/08` gets a line when Phase 4 lands. |
| `docs/09` §5: accounts are deliberately untouched for job-work charges. | R41 keeps it so. Job worker bills are ordinary purchase bills and use the posting that exists. |

### 1.5 Data on the live copy

The local copy of live (`lderp_restore_livecopy`, last activity 8 Dec 2026) has **no job work at all**: 0 orders, 0 challans, 0 receipts, 0 job-worker bills, 0 floor vendor returns. Its stores are 6 GENERAL and 1 SAMPLE, none of them JOB_WORK.

So the backfill in §5 will most likely change nothing on live. It is still written in full, and each step runs on a fresh copy of live before it runs on live.

---

## 2. Keeping it simple for the clerk

You asked me not to make the process or the screens complicated. The spec is large, so these defaults keep a clerk's normal day short. None of them breaks a rule in the spec.

1. **Send out is the main door.** Send out first offers an **open order for the same job worker + process + MO/SO**. If there is none, **Quick order** is switched on by itself. The clerk picks job worker and process (from the master), the rate fills in, and one Save makes the order and the challan (R1). **Create order** first is only for planned work. With no rate found, the order is flagged and billing is blocked until a rate is set.
2. **Receive back shows four boxes per line:** Received · Their challan says · Process loss · Into store. Under them, the live check "Settled 600 = 590 + 10 ✓".
   - "Their challan says" starts equal to Received. The clerk changes it only when their paper differs.
   - "Unworked back" and "Damaged, not returned" appear on lines that convert (fabric → sets), and under **More** on other lines.
3. **Inspect straight after receiving.** Saving a receipt that needs inspection asks **"Inspect now?"**, the same prompt GRN QC uses today. Answering **Later** puts it on the **To inspect** tab.
   - Passed starts at the full quantity. The inspector types only the bad pieces.
   - Every checklist item starts ticked. Untick only what failed.
4. **Settle makes its own list.** Damaged, lost, excess loss and scrapped pieces appear as proposals with the rupee figure worked out. Each has two buttons: **Raise debit note** or **Dismiss** (with a reason).
5. **The rate card is optional.** With no rate card, the process's own job-work rate is used. The rate card is for when a job worker or style is paid differently.
6. **The e-way bill box decides by itself.** It shows one sentence, e.g. "Not needed — within Maharashtra, value ₹62,400 below ₹1,00,000". The clerk types a number only when one is needed.
7. **Inspection can be switched off per process.** A process like washing can go straight to stock (R24's "no inspection" path). The charge then accrues at receipt.
8. **One hub.** The existing Job Work Out page keeps its place in the menu. It gains tiles and tabs in the same compact style as Job Work In.

---

## 3. R24 — the inspection hold: a grade, not a store

**Approved on 11 Dec 2026.** Phase 3 lists every way stock can leave and adds a test that grade `Q` is refused or left out on each (§8.1, decision 4).

**Choice:** goods that need inspection come into the store the clerk picks, as **grade `Q`**, labelled **"To inspect"** on screen.

- **Passed** → `Q` out, `A` in, in the same store (or the store picked at inspection).
- **Rejected** → `Q` out, `R` in. Rejected goods sit where they are, as they do today.
- **Rework** stays `Q` until **Send back for rework**.
- **Damaged** → `Q` out, as "damaged at job worker".

**Why a grade:**

1. **It is already blocked from use.** The free-stock rule offers only grade `A` (`availability.service.ts:23-46`). So issue, reserve, requisition and the MO material plan never see grade `Q` stock. On the stock screen, `onHand` already shows every grade except A and B under "Held" (`stock.service.ts:1179`).
2. **It can't be moved by hand.** Every manual move screen offers only A, B or R (`stockGrade` in `inventory.schemas.ts:171`, and the challan, FG and garment routes). Grade `Q` stock leaves the hold only through inspection, which is exactly what R24 asks.
3. **It is the pattern the ERP already uses.** GRN QC re-grades A→R in the same store (`grn-qc.routes.ts:108-147`). Customer material (CGRN) holds goods in the same store. `docs/07` says there is no separate rejection store.
4. **It makes R46 easy.** The grade is part of the stock balance key, so grade `Q` and grade `A` of the same item in the same store have separate average rates. "Out of hold at its value, in to usable at value + charge" is two movements in one store.
5. **Nothing to set up.** A `QC_HOLD` store would need creating per site, a setting to point at it, a transfer into it and another out of it, and a second store box on the Receive back screen. The grade needs none of that.

**Why not grade `R` or `H`:** `R` already means rejected. Opening stock already maps "Hold" to `R`. A new letter keeps "waiting to be checked" apart from "checked and failed".

**What it costs:** screens that print a grade need a label for `Q` ("To inspect"). The trace screen needs it too. Year-end stock value already includes every grade (`finalAccounts.service.ts:40-49`), so held goods stay in closing stock at their value.

The §11 setting "Inspection store (or grade)" is therefore not needed.

---

## 4. R47 — how Finished Goods In values garments today

**What the code does:** `createFgReceipt` (`finishedGoods.routes.ts:248-434`) values each garment at a **standard cost**, never at actual cost. It takes, in order:

1. the approved BOM's `costPerPiece` for that colour;
2. else a colourless approved BOM;
3. else the item's `standardRate`;
4. else it refuses with `NO_RATE`.

A customer's job-work garment goes in at ₹0. The rate is written on the receipt line (`unitRate`, `rateSource`) and on the stock ledger as a PRODUCTION IN.

**What a BOM cost holds:** `costBom` (`bom.service.ts:156-194`) is material + **labour rows** + overhead. Labour rows are typed by hand, per piece, and can name a department. **So a BOM can already carry "Embroidery ₹4.50" or "Stitching ₹18" as a labour row.**

**Neither** the material actually issued **nor** the job-work charges actually paid feed into Finished Goods In. There is no MO cost sheet. The nearest thing is the WIP Reconciliation report (`wip-reconciliation.ts:107-126`), which compares material issued with FG received at the BOM rate.

**What the spec says to do:** "If it values them, add the MO's job work charges per piece. If it does not, add an MO cost sheet."

**My default:** keep Finished Goods In at the BOM cost, and add an **MO cost sheet** in Phase 5.

- The cost sheet shows, per MO and per piece: material issued + job-work charges (actual), next to the BOM cost (standard), with the difference.
- Adding actual charges on top of the BOM cost would **count the work twice** wherever the BOM already has a labour row for it.

**Decided on 11 Dec 2026:** finished goods stay at the BOM cost, and Phase 5 adds the MO cost sheet. The details are in §8.1, decision 1.

---

## 5. Migration and backfill plan

### 5.1 Rules for every migration

- Hand-written SQL in `packages/database/prisma/migrations/<timestamp>_<name>/`, applied with `prisma migrate deploy`. Never `migrate dev`, `db push` or reset. Never `prisma format`.
- Additive only. No column dropped, no applied migration edited.
- **New enum values go in a migration of their own.** Postgres refuses to use a value added in the same transaction. So "add the value" and "use the value" (defaults, data updates) are separate folders.
- Each phase's migration goes on a fresh copy of live first and then, with your OK, on live **before** its PR is merged, as we do now. Each gets an entry in `MIGRATION-NOTES.md`.
- **Right before each migration, re-count live job work** (orders, challans, receipts, close-by-hand receipts, unit stores), read-only, and report the counts.
- **Order on live (owner, 11 Dec 2026):** first `20261211120000_mo_is_job_work` (branch `feat/direct-mo-job-work`, once its PR is approved); then Job Work Out's migrations below, with a re-count of live job work right before them.
- **One deploy window (owner, 11 Dec 2026, later):** the direct-MO, Phase 1 and Phase 2 migrations go on live together, in that order, in one window after all three PRs are approved, with a single re-count of live job work right before. Data step 2 runs in the same window, after the Phase 2 migration.
- **What happened on live, 11 Dec 2026.** #148 (direct-MO and Phase 1: `20261211120000_mo_is_job_work`, `20261211130000_job_work_enums`, `20261211130100_job_work_orders`, `20261211140000_job_work_order_rules`) and #149 (sticker tracking Phase 1: `20261211120000_sticker_trace_links`) were merged before their migrations had run on live. Deploys never run migrations, so live ran the new code without them until the owner applied them on live, after the merge. From then on a PR with a migration is merged only after its migration has run on live (docs/05 §5, "Database changes going live").
- **So the window above now holds Phase 2 alone:** `20261212100000_job_work_challan_orders`, after its PR is approved and before it is merged, with a re-count of live job work right before, then data step 2.
- **Phase 2 on live:** its migration has been on live since 11 Dec 2026, 15:46 IST (docs/16 §13.6), and Phase 2 is merged as #152. Data step 2 was run read-only on live first; it is applied only after "APPROVED FOR LIVE".
- **Data step 2, read-only on live (11 Dec 2026, evening):** live has no job work yet — 0 orders, 0 challans, 0 receipts, 0 job work stores. Step 2 finds 0 open challans to give a legacy order, step 6 no store to tie, step 7 no supplier to switch on. `--apply` would change nothing; it has not been run.
- **Phase 3 on live, in one window before its PR is merged:** `20261212120000_job_work_receipts`, then the review's `20261212130000_job_work_receive_number`, `20261212140000_job_work_excess_loss`, `20261212150000_job_work_inspection_loss_reasons`, `20261212160000_job_work_excess_loss_value` and `20261212170000_job_work_receipt_damage_reasons`, in that order — **after sticker tracking Phase 2's three migrations** (`20261212110000`, `20261212110100`, `20261212110200`), which make `loss_reasons`. Enter the loss reasons inspectors need (Masters → Loss Reasons) before inspections start.
- **The one exception to "no column dropped" (owner agreed, 12 Dec 2026):** `20261212150000` drops `job_work_inspection_lines.rejectReason` and the enum `JobWorkRejectReason`. Both were added by Phase 3's own `20261212120000`, which never reached live and is not merged, and no deployed code reads them; on live the two run one after the other in the same window. Kept instead, they would be a dead column beside the loss reason. The rule stands for everything that has reached live.
- **Phase 3 and later:** each phase's migration goes on live before its PR is merged. The Render guard (#154) stops the API's build when a migration in the repository is not on the database, but it does not stop Vercel: the web app would go live against an API still on the old build.
- **The old code must keep working between the migration and the merge.** Every change below passes that test: new columns are nullable or have defaults, and the columns that drop `NOT NULL` are always filled by the old code.

### 5.2 Migrations by phase

| Phase | Migration | What it does |
|---|---|---|
| 1 | `20261211130000_job_work_enums` | Adds the enums Phase 1 uses (`JobWorkMode`, `RateBasis`, `JobWorkSource`, `MsmeCategory`); adds `DRAFT`, `RELEASED`, `IN_PROGRESS`, `COMPLETED`, `SHORT_CLOSED` to `JobWorkOrderStatus`. Nothing uses them yet. Each later phase adds its own enums. **Applied on demo, 11 Dec.** |
| 1 | `20261211130100_job_work_orders` | `JobWorkOrder`: `moId`, `stepId`, `rate` drop `NOT NULL` (the MO and step links stay ON DELETE RESTRICT); the new columns, with `source` defaulting to `FLOOR`. New tables `job_work_order_lines` and `job_work_rates`. New columns on `operations` (job work defaults, including the optional expense head), `suppliers`, `warehouses`. Inserts the `JWO` series for every company that lacks it (the JWLOT pattern). **Applied on demo, 11 Dec.** |
| 1 | `20261211140000_job_work_order_rules` | CHECK constraints on `job_work_orders`: a FLOOR order has its MO and step; a STORE order has its process. `rateByHand` (a rate set by an approved change, kept when a draft is edited). Every existing row already obeys both rules (checked on demo first). **Applied on demo, 11 Dec.** |
| 2 | `20261212100000_job_work_challan_orders` | `job_work_challans`: `orderId`, `purpose`, `reworkOfReturnId`, `eWayRequired`, `eWayReason`. `job_work_challan_lines`: `orderLineId`, `reworkRound`. `items.isToolOrDie` (R11 uses it). The enum `JobWorkChallanPurpose`. **Applied on demo, 11 Dec.** |
| 3 | `20261212120000_job_work_receipts` | **As built: `challanId` stays `NOT NULL`** (one receipt per challan, see §14). `job_work_returns`: adds `jobWorkerId` (filled from the challan), `noDocumentReason`. `job_work_return_lines`: the new quantity columns, `valuePerUnit`, `inspectionStatus` (default `NOT_REQUIRED`). New tables `job_work_inspections` and `job_work_inspection_lines`. The `JWQ` series, with its table. **Applied on demo, 11 Dec.** |
| 3 | `20261212130000_job_work_receive_number` | Review item 5: `job_work_returns.receiveNumber` + index; the `JWB` series. **Applied on demo, 11 Dec.** |
| 3 | `20261212140000_job_work_excess_loss` | Review item 2: `job_work_return_lines.excessLossQty` (default 0). **Applied on demo, 11 Dec.** |
| 3 | `20261212150000_job_work_inspection_loss_reasons` | Review item 1: inspection lines' `rejectReasonId`/`rejectPaidBy`, `damagedReasonId`/`damagedPaidBy` (FKs to `loss_reasons`); drops Phase 3's own `rejectReason` and `JobWorkRejectReason` (see §5.1). Needs sticker tracking Phase 2's migrations first. **Applied on demo, 11 Dec.** |
| 3 | `20261212160000_job_work_excess_loss_value` | Owner's answers (12 Dec): `job_work_return_lines.excessLossValue`, frozen at receipt for Phase 4's debit note. **Applied on demo, 12 Dec.** |
| 3 | `20261212170000_job_work_receipt_damage_reasons` | Owner's answers (12 Dec): receipt lines' `damagedReasonId` (FK to `loss_reasons`) and `damagedPaidBy`, for damaged-not-returned. Needs sticker tracking Phase 2's migrations first. **Applied on demo, 12 Dec.** |
| 4 | `…_job_work_note_reasons` | Adds `LOST_AT_JOB_WORKER`, `EXCESS_PROCESS_LOSS`, `REJECTED_WORKMANSHIP` to `PurchaseNoteReason`. |
| 4 | `…_job_work_charges` | New tables `job_work_charges`, `job_work_charge_billings`, `job_work_proposals`. `purchase_notes.jobWorkOrderId`. |
| 5 | `20261214120000_job_work_floor` | `JobWorkChargeSource` gains `FLOOR_RETURN`. `process_transfers`: `valuePerPiece`, `valueSource`, `valueTypedById`, `valueApprovedById`, `valueApprovedAt` (R56). `job_work_charges.wipEventId`; `job_work_proposals`: `wipEventId`, `itemId`, `sizeId` (R57). Adds only. **Applied on demo, 12 Dec.** |
| 5 | `20261214120100_job_work_order_default` | Changes the `job_work_orders.status` default from `OPEN` to `DRAFT`. Planned to go on live after the Phase 5 deploy; **as built it goes with the other one, before the merge** — the Render guard (#154) refuses to build an API whose repository holds a migration the database lacks. The window between it and the deploy must have no floor send to an outside unit (the old code writes no status and looks for `OPEN`); data step 1 turns any floor order made in it to `IN_PROGRESS` and lists a second one (§16.6). **Applied on demo, 12 Dec.** |
| 5 | `20261214120200_floor_challan_values` | Owner, 12 Dec 2026: a floor challan's value when the style has no approved BOM, typed and approved before the challan goes. A new table. **Applied on demo, 12 Dec.** |

### 5.3 Data steps (spec §14)

Each is a script under `tools/`, run on a copy of live first. Each prints what it would change and only writes when given `--apply`.

1. **Floor orders: `OPEN` → `IN_PROGRESS`, `source = FLOOR`, `operationId` from the order's `MOStep`.**
   - Runs **after** the Phase 5 deploy, not before. Today's floor code looks for `OPEN`. If the data flipped first, the next send would find no open order and quietly make a second one (`…-JW2`).
   - Phase 5's code treats `OPEN` and `IN_PROGRESS` alike and sets the status itself on every new order, so it works before and after the flip.
   - The Phase 5 default migration (`OPEN` → `DRAFT`) is applied at the same time.
   - On the 8 Dec copy: 0 orders.
2. **Open store challans with no order** (status SENT, PARTLY_BACK or PENDING_APPROVAL).
   - One order per challan, marked **Legacy**: status from the challan, one order line per challan line, rate empty (the screen says "Set rate before billing").
   - Legacy orders have `inspectionRequired = false`, so goods already out come back exactly as they would have today.
   - A store order must name its process (the database refuses one without, since `20261211140000`). An old challan's process is free text, so the script maps each to a process in Masters → Processes by name, and lists the ones it cannot match for a person to pick before it writes.
   - Runs at the Phase 2 deploy. On the 8 Dec copy: 0 challans.
3. **Closed and cancelled challans** stay without an order and read-only. Their receipts keep `challanId`.
4. **Receipts:** existing return lines get `inspectionStatus = NOT_REQUIRED` from the column default. `jobWorkerId` is filled from each receipt's challan. Phase 3.
5. **Close-by-hand receipts:** `wastedQty` → `lostQty`. The script lists them for you first; it applies only after you say so. Phase 4. On the 8 Dec copy: 0.
6. **Job worker stores:** for each store that has received a job-work challan, the script proposes the job worker from its challan history. You confirm on the Suppliers screen; only then are `jobWorkerId` and `kind = JOB_WORK` set. Phase 1. On the 8 Dec copy: none.
7. **Job worker switch:** suppliers already used on a job-work challan, a floor job-work order or a job-work workstation get **Job worker** switched on. It only adds them to the job-worker pickers. Phase 1.
8. **Seed:** `JWO` and `JWQ` in `seed-core.ts` beside `JW`. The demo seed (only) gets the Maharashtra e-way values (₹1,00,000; textile job work within 50 km exempt).

---

## 6. The exact Prisma diff

Everything not shown is unchanged. `// + new` marks an addition; `// CHANGED` marks a change to an existing field.

<details>
<summary>New enums</summary>

```prisma
/// What comes back: the same item one step on, or something else by a yield.
enum JobWorkMode {
  SAME_ITEM
  CONVERTS
}

/// How a job worker's charge is counted.
enum RateBasis {
  PER_PIECE
  PER_DOZEN
  PER_METRE
  PER_KG
  LUMP_SUM
}

/// Which path made the order: Job Work Out (store) or the Production Floor.
enum JobWorkSource {
  STORE
  FLOOR
}

enum JobWorkChallanPurpose {
  FRESH
  REWORK
}

enum InspectionStatus {
  TO_INSPECT
  INSPECTED
  NOT_REQUIRED
}

enum JobWorkChargeSource {
  INSPECTION
  FLOOR_RETURN
  ADJUSTMENT
}

enum MsmeCategory {
  MICRO
  SMALL
  MEDIUM
}

/// Why pieces were rejected at inspection. It decides who pays (R30, R34).
enum JobWorkRejectReason {
  WORKMANSHIP
  OUR_MATERIAL
  OTHER
}

/// A debit-note proposal on the Settle tab (R37).
enum JobWorkProposalKind {
  DAMAGED            // damaged at inspection, or damaged and not returned
  LOST               // written off as lost
  EXCESS_LOSS        // process loss above the norm
  SCRAP_WORKMANSHIP  // rejected for workmanship, then scrapped
}

enum JobWorkProposalStatus {
  OPEN
  RAISED
  DISMISSED
}
```
</details>

<details>
<summary>Changed enums (values added; nothing removed)</summary>

```prisma
enum JobWorkOrderStatus {
  OPEN          // kept: Postgres can't drop a value; no row uses it after data step 1
  DRAFT         // + new
  RELEASED      // + new
  IN_PROGRESS   // + new
  COMPLETED     // + new
  SHORT_CLOSED  // + new
  CLOSED
  CANCELLED
}

enum PurchaseNoteReason {
  PURCHASE_RETURN
  SHORT_QUANTITY
  DAMAGED_MATERIAL
  QUALITY_REJECTION
  WRONG_MATERIAL
  WRONG_RATE
  EXCESS_BILLING
  POST_PURCHASE_DISCOUNT
  OTHER
  LOST_AT_JOB_WORKER     // + new
  EXCESS_PROCESS_LOSS    // + new
  REJECTED_WORKMANSHIP   // + new
}
```
</details>

<details>
<summary>JobWorkOrder (changed) and JobWorkOrderLine (new)</summary>

```prisma
model JobWorkOrder {
  id            String              @id @default(cuid())
  orderNumber   String              @unique
  moId          String?             // CHANGED: was required; the service requires it when source = FLOOR
  mo            ManufacturingOrder? @relation(fields: [moId], references: [id])
  stepId        String?             // CHANGED: was required; the service requires it when source = FLOOR
  step          MOStep?             @relation(fields: [stepId], references: [id])
  vendorId      String
  vendor        Supplier            @relation("JobWorkOrderVendor", fields: [vendorId], references: [id])
  workstationId String?
  workstation   Workstation?        @relation("JobWorkOrderUnit", fields: [workstationId], references: [id])
  rate          Decimal?            @db.Decimal(10, 2)  // CHANGED: was required; empty only on a Legacy order
  plannedQty    Int?
  expectedBy    DateTime?
  status        JobWorkOrderStatus  @default(OPEN)      // default becomes DRAFT in the Phase 5 migration, after the deploy
  notes         String?
  createdById   String
  createdBy     User                @relation("JobWorkOrderCreatedBy", fields: [createdById], references: [id])
  closedAt      DateTime?
  createdAt     DateTime            @default(now())
  updatedAt     DateTime            @updatedAt

  source             JobWorkSource @default(FLOOR)       // + new; every existing row is a floor order
  operationId        String?                              // + new; the service requires it for new orders
  operation          Operation?    @relation("JobWorkOrderProcess", fields: [operationId], references: [id], onDelete: Restrict)
  mode               JobWorkMode   @default(SAME_ITEM)   // + new
  soId               String?                              // + new
  so                 SalesOrder?   @relation("JobWorkOrderSO", fields: [soId], references: [id], onDelete: Restrict)
  rateBasis          RateBasis     @default(PER_PIECE)   // + new
  rateCardId         String?                              // + new
  rateCard           JobWorkRate?  @relation(fields: [rateCardId], references: [id], onDelete: Restrict)
  rateSource         String?                              // + new; frozen words, e.g. "Rate card: Embroidery · Ambika · ₹4.50 a piece"
  lossNormPct        Decimal       @default(0) @db.Decimal(5, 2) // + new
  inspectionRequired Boolean       @default(false)       // + new; false keeps existing floor rows as they are
  isLegacy           Boolean       @default(false)       // + new; made by data step 2
  releasedAt         DateTime?                            // + new
  releasedById       String?                              // + new
  releasedBy         User?         @relation("JobWorkOrderReleasedBy", fields: [releasedById], references: [id])
  completedAt        DateTime?                            // + new
  closedById         String?                              // + new
  closedBy           User?         @relation("JobWorkOrderClosedBy", fields: [closedById], references: [id])
  closeReason        String?                              // + new
  cancelledAt        DateTime?                            // + new
  cancelledById      String?                              // + new
  cancelledBy        User?         @relation("JobWorkOrderCancelledBy", fields: [cancelledById], references: [id])
  cancelReason       String?                              // + new

  transfers  ProcessTransfer[]
  wipEvents  WipEvent[]
  lines      JobWorkOrderLine[]   // + new
  challans   JobWorkChallan[]     // + new
  charges    JobWorkCharge[]      // + new
  proposals  JobWorkProposal[]    // + new
  debitNotes PurchaseNote[]       // + new

  @@index([vendorId, status])
  @@index([moId])
  @@index([source, status])       // + new
  @@map("job_work_orders")
}

model JobWorkOrderLine {
  id                String         @id @default(cuid())
  orderId           String
  order             JobWorkOrder   @relation(fields: [orderId], references: [id], onDelete: Restrict)
  lineNo            Int
  inputItemId       String
  inputItem         Item           @relation("JobWorkOrderLineInput", fields: [inputItemId], references: [id], onDelete: Restrict)
  inputSizeId       String?
  inputSize         Size?          @relation("JobWorkOrderLineInputSize", fields: [inputSizeId], references: [id], onDelete: Restrict)
  ownership         StockOwnership @default(OWNED)
  ownerCustomerId   String?
  ownerCustomer     Customer?      @relation("JobWorkOrderLineOwner", fields: [ownerCustomerId], references: [id], onDelete: Restrict)
  plannedQty        Decimal        @db.Decimal(12, 3)  // in the input item's unit
  outputItemId      String                             // equals the input on SAME_ITEM
  outputItem        Item           @relation("JobWorkOrderLineOutput", fields: [outputItemId], references: [id], onDelete: Restrict)
  outputSizeId      String?
  outputSize        Size?          @relation("JobWorkOrderLineOutputSize", fields: [outputSizeId], references: [id], onDelete: Restrict)
  yieldPerInput     Decimal        @default(1) @db.Decimal(12, 6)  // output per 1 input unit
  expectedOutputQty Decimal        @db.Decimal(12, 3)               // planned × yield
  rateOverride      Decimal?       @db.Decimal(10, 2)
  notes             String?

  challanLines JobWorkChallanLine[]
  returnLines  JobWorkReturnLine[]
  charges      JobWorkCharge[]
  proposals    JobWorkProposal[]

  @@unique([orderId, lineNo])
  @@index([inputItemId])
  @@map("job_work_order_lines")
}
```
</details>

<details>
<summary>Challan, receipt and their lines (additions; one field becomes optional)</summary>

```prisma
model JobWorkChallan {
  // … every existing field unchanged, except that the existing relation gets a name,
  // because a second relation to JobWorkReturn is added (no database change):
  returns          JobWorkReturn[]       @relation("JobWorkChallanReturns")

  orderId          String?                                 // + new; the service requires it for new challans
  order            JobWorkOrder?         @relation(fields: [orderId], references: [id], onDelete: Restrict)
  purpose          JobWorkChallanPurpose @default(FRESH)   // + new
  reworkOfReturnId String?                                 // + new; a rework challan names the receipt it re-sends (R11)
  reworkOfReturn   JobWorkReturn?        @relation("JobWorkReworkOf", fields: [reworkOfReturnId], references: [id], onDelete: Restrict)
  eWayRequired     Boolean?                                // + new; worked out and frozen at save (R12)
  eWayReason       String?                                 // + new; e.g. "Not required: within the state, value ₹62,400, below ₹1,00,000"

  @@index([orderId])                                       // + new
}

model JobWorkChallanLine {
  // … every existing field unchanged …
  orderLineId String?                                      // + new; the service requires it for new challans
  orderLine   JobWorkOrderLine? @relation(fields: [orderLineId], references: [id], onDelete: Restrict)
  reworkRound Int               @default(0)                // + new; 0 = fresh, 1, 2 … = rework round (R33)

  @@index([orderLineId])                                   // + new
}

model JobWorkReturn {
  // … every existing field unchanged, except:
  challanId        String?                                 // CHANGED: was required. A new receipt is for one job worker
                                                           // and may settle lines of several challans (R20). Old rows keep it.
  challan          JobWorkChallan? @relation("JobWorkChallanReturns", fields: [challanId], references: [id])
  jobWorkerId      String?                                 // + new; filled from the challan for old rows; required by the service
  jobWorker        Supplier?       @relation("JobWorkReturnsFrom", fields: [jobWorkerId], references: [id], onDelete: Restrict)
  noDocumentReason String?                                 // + new; unregistered unit with no paper (R21)

  inspections  JobWorkInspection[]                         // + new
  reworkSentOn JobWorkChallan[]    @relation("JobWorkReworkOf") // + new

  @@index([jobWorkerId])                                   // + new
}

model JobWorkReturnLine {
  // … every existing field unchanged. wastedQty now means PROCESS LOSS. …
  orderLineId           String?                            // + new
  orderLine             JobWorkOrderLine? @relation(fields: [orderLineId], references: [id], onDelete: Restrict)
  theirQty              Decimal?  @db.Decimal(10, 3)       // + new; what their challan says
  unworkedQty           Decimal   @default(0) @db.Decimal(10, 3) // + new; input back as itself (CONVERTS)
  damagedNotReturnedQty Decimal   @default(0) @db.Decimal(10, 3) // + new
  lostQty               Decimal   @default(0) @db.Decimal(10, 3) // + new; Write off as lost writes here (D2)
  actualUseReason       String?                            // + new; when the clerk types actual input use (R22)
  valuePerUnit          Decimal?  @db.Decimal(14, 4)       // + new; frozen value per piece of what came back (D1, R25)
  inspectionStatus      InspectionStatus @default(NOT_REQUIRED) // + new

  inspectionLines JobWorkInspectionLine[]                  // + new
  proposals       JobWorkProposal[]                        // + new
}
```
</details>

<details>
<summary>Inspection (new, JWQ series)</summary>

```prisma
model JobWorkInspection {
  id               String        @id @default(cuid())
  inspectionNumber String        @unique
  returnId         String
  jobWorkReturn    JobWorkReturn @relation(fields: [returnId], references: [id], onDelete: Restrict)
  inspectionDate   DateTime      @default(now())
  inspectorId      String
  inspector        User          @relation("JobWorkInspector", fields: [inspectorId], references: [id])
  notes            String?
  createdAt        DateTime      @default(now())
  cancelledAt      DateTime?
  cancelledById    String?
  cancelledBy      User?         @relation("JobWorkInspectionCancelledBy", fields: [cancelledById], references: [id])
  cancelReason     String?

  lines JobWorkInspectionLine[]

  @@index([returnId])
  @@map("job_work_inspections")
}

model JobWorkInspectionLine {
  id                String               @id @default(cuid())
  inspectionId      String
  inspection        JobWorkInspection    @relation(fields: [inspectionId], references: [id], onDelete: Cascade)
  returnLineId      String
  returnLine        JobWorkReturnLine    @relation(fields: [returnLineId], references: [id], onDelete: Restrict)
  inspectedQty      Decimal              @db.Decimal(10, 3)
  passedQty         Decimal              @default(0) @db.Decimal(10, 3)
  reworkQty         Decimal              @default(0) @db.Decimal(10, 3)
  rejectedQty       Decimal              @default(0) @db.Decimal(10, 3)
  rejectReason      JobWorkRejectReason?
  rejectNote        String?
  damagedQty        Decimal              @default(0) @db.Decimal(10, 3)
  checks            Json?                // [{ check: "Colour", ok: false, qty: 6, reason: "…" }]
  passedWarehouseId String?
  passedWarehouse   Warehouse?           @relation("JobWorkPassedInto", fields: [passedWarehouseId], references: [id], onDelete: Restrict)

  charges   JobWorkCharge[]
  proposals JobWorkProposal[]

  @@index([returnLineId])
  @@map("job_work_inspection_lines")
}
```
</details>

<details>
<summary>Charges, billing link and settle proposals (new)</summary>

```prisma
model JobWorkCharge {
  id               String                 @id @default(cuid())
  orderId          String
  order            JobWorkOrder           @relation(fields: [orderId], references: [id], onDelete: Restrict)
  orderLineId      String?
  orderLine        JobWorkOrderLine?      @relation(fields: [orderLineId], references: [id], onDelete: Restrict)
  jobWorkerId      String
  jobWorker        Supplier               @relation("JobWorkCharges", fields: [jobWorkerId], references: [id], onDelete: Restrict)
  source           JobWorkChargeSource
  inspectionLineId String?
  inspectionLine   JobWorkInspectionLine? @relation(fields: [inspectionLineId], references: [id], onDelete: Restrict)
  wipEventId       String?
  wipEvent         WipEvent?              @relation("JobWorkChargeFloor", fields: [wipEventId], references: [id], onDelete: Restrict)
  chargeDate       DateTime               @default(now())
  qty              Decimal                @db.Decimal(12, 3)
  basis            RateBasis
  rate             Decimal                @db.Decimal(10, 2)
  amount           Decimal                @db.Decimal(12, 2)
  waived           Boolean                @default(false)
  waivedById       String?
  waivedBy         User?                  @relation("JobWorkChargeWaivedBy", fields: [waivedById], references: [id])
  waiveReason      String?
  createdAt        DateTime               @default(now())

  billings JobWorkChargeBilling[]

  @@index([jobWorkerId, waived])
  @@index([orderId])
  @@map("job_work_charges")
}

model JobWorkChargeBilling {
  id                String          @id @default(cuid())
  chargeId          String
  charge            JobWorkCharge   @relation(fields: [chargeId], references: [id], onDelete: Restrict)
  purchaseInvoiceId String
  purchaseInvoice   PurchaseInvoice @relation("JobWorkChargeBills", fields: [purchaseInvoiceId], references: [id], onDelete: Restrict)
  qty               Decimal         @db.Decimal(12, 3)
  rate              Decimal         @db.Decimal(10, 2)
  amount            Decimal         @db.Decimal(12, 2)

  @@index([chargeId])
  @@index([purchaseInvoiceId])
  @@map("job_work_charge_billings")
}

/// Not in the spec's §6. Added because R37's "Dismiss with a reason" needs a row
/// to keep the reason on, and a proposal must stay resolved once decided.
model JobWorkProposal {
  id               String                 @id @default(cuid())
  orderId          String
  order            JobWorkOrder           @relation(fields: [orderId], references: [id], onDelete: Restrict)
  orderLineId      String?
  orderLine        JobWorkOrderLine?      @relation(fields: [orderLineId], references: [id], onDelete: Restrict)
  kind             JobWorkProposalKind
  qty              Decimal                @db.Decimal(12, 3)
  valuePerUnit     Decimal                @db.Decimal(14, 4)  // the receipt's valuePerUnit for output pieces; the input rate for input units (D1)
  amount           Decimal                @db.Decimal(12, 2)
  returnLineId     String?
  returnLine       JobWorkReturnLine?     @relation(fields: [returnLineId], references: [id], onDelete: Restrict)
  inspectionLineId String?
  inspectionLine   JobWorkInspectionLine? @relation(fields: [inspectionLineId], references: [id], onDelete: Restrict)
  status           JobWorkProposalStatus  @default(OPEN)
  noteId           String?                // the draft PurchaseNote, once raised
  note             PurchaseNote?          @relation("JobWorkProposalNote", fields: [noteId], references: [id], onDelete: Restrict)
  dismissReason    String?
  decidedById      String?
  decidedBy        User?                  @relation("JobWorkProposalDecidedBy", fields: [decidedById], references: [id])
  decidedAt        DateTime?
  createdAt        DateTime               @default(now())

  @@index([orderId, status])
  @@map("job_work_proposals")
}
```
</details>

<details>
<summary>Rate card (new master)</summary>

```prisma
model JobWorkRate {
  id             String        @id @default(cuid())
  operationId    String
  operation      Operation     @relation("JobWorkRates", fields: [operationId], references: [id], onDelete: Restrict)
  jobWorkerId    String?       // blank = any job worker
  jobWorker      Supplier?     @relation("JobWorkRates", fields: [jobWorkerId], references: [id], onDelete: Restrict)
  styleId        String?
  style          Style?        @relation("JobWorkRates", fields: [styleId], references: [id], onDelete: Restrict)
  itemCategoryId String?
  itemCategory   ItemCategory? @relation("JobWorkRates", fields: [itemCategoryId], references: [id], onDelete: Restrict)
  basis          RateBasis
  rate           Decimal       @db.Decimal(10, 2)
  lossNormPct    Decimal?      @db.Decimal(5, 2)
  turnaroundDays Int?
  effectiveFrom  DateTime
  effectiveTo    DateTime?
  isActive       Boolean       @default(true)
  createdAt      DateTime      @default(now())
  updatedAt      DateTime      @updatedAt

  orders JobWorkOrder[]

  @@index([operationId, isActive])
  @@index([jobWorkerId])
  @@map("job_work_rates")
}
```
</details>

<details>
<summary>Masters and other models (additions only)</summary>

```prisma
model Operation {
  // … existing fields; jobWorkRate stays as the last step of the rate resolution …
  jobWorkMode        JobWorkMode @default(SAME_ITEM)  // + new
  defaultRateBasis   RateBasis   @default(PER_PIECE)  // + new
  defaultLossNormPct Decimal?    @db.Decimal(5, 2)    // + new; blank = the setting's default
  inspectionRequired Boolean     @default(true)       // + new
  inspectionChecks   String[]    @default([])         // + new; e.g. "Position", "Colour", "Thread trimming"
  jobWorkSac         String?                          // + new; blank = 9988 (R40)
  jobWorkExpenseItemId String?                        // + new; optional expense head for this process's bills; empty = "Job Work Charges" (§8.1, decision 2)
  jobWorkExpenseItem   Item?  @relation("ProcessJobWorkExpenseHead", fields: [jobWorkExpenseItemId], references: [id], onDelete: Restrict)

  jobWorkOrders JobWorkOrder[] @relation("JobWorkOrderProcess") // + new
  jobWorkRates  JobWorkRate[]  @relation("JobWorkRates")        // + new
}

model Supplier {
  // … existing fields; isMsme, msmeNumber, creditDays stay …
  isJobWorker          Boolean       @default(false) // + new
  msmeCategory         MsmeCategory?                 // + new
  msmeWrittenAgreement Boolean       @default(false) // + new

  jobWorkStores  Warehouse[]     @relation("JobWorkerStores")    // + new
  jobWorkReturns JobWorkReturn[] @relation("JobWorkReturnsFrom") // + new
  jobWorkCharges JobWorkCharge[] @relation("JobWorkCharges")     // + new
  jobWorkRates   JobWorkRate[]   @relation("JobWorkRates")       // + new
}

model Warehouse {
  // … existing fields …
  jobWorkerId String?                                 // + new; the service requires it when kind = JOB_WORK (D5)
  jobWorker   Supplier? @relation("JobWorkerStores", fields: [jobWorkerId], references: [id], onDelete: Restrict)
  distanceKm  Decimal?  @db.Decimal(7, 1)             // + new; from our factory, for the e-way exemption

  @@index([jobWorkerId])                              // + new
}

model Item {
  // … existing fields …
  isToolOrDie Boolean @default(false)                 // + new; moulds, dies, screens, frames: no s.143 deadline (R11)
}

model PurchaseNote {
  // … existing fields; jobWorkReturnId stays …
  jobWorkOrderId String?                              // + new
  jobWorkOrder   JobWorkOrder?     @relation(fields: [jobWorkOrderId], references: [id], onDelete: Restrict)
  proposals      JobWorkProposal[] @relation("JobWorkProposalNote") // + new

  @@index([jobWorkOrderId])                           // + new
}

model PurchaseInvoice {
  // … existing fields; jobWorkChallanId stays for old bills …
  jobWorkBillings JobWorkChargeBilling[] @relation("JobWorkChargeBills") // + new (relation only, no column)
}

// Back-relations only, no columns: User (released / closed / cancelled by,
// inspector, inspection cancelled by, waived by, decided by), SalesOrder
// (JobWorkOrderSO), Item (order line input / output, process expense head), Size (input / output),
// Customer (JobWorkOrderLineOwner), Style, ItemCategory, WipEvent (JobWorkChargeFloor).
```
</details>

**Notes on the diff**

- **`JobWorkProposal` is not in the spec.** Without it, a dismissed proposal would come back on the next look, and the dismiss reason would have nowhere to live.
- **`rateSource`, `isLegacy`, `reworkRound`, `reworkOfReturnId` and `actualUseReason`** are not named in §6. They hold what R2, §14 step 2, R33, R11 and R22 need.
- **R51 (scrap that comes back, or sold at the unit)** gets no field now. Scrap that comes back is received as a scrap item on the receipt. Selling it at the unit goes with Phase 7, as the spec allows.
- **Nothing about the inspection hold** is in the schema: grade `Q` is a value of the existing `grade` column (§3).

---

## 7. Screen map

| Screen | Where | New or existing | Phase |
|---|---|---|---|
| **Job Work Out hub**: 6 tiles; tabs Orders · Challans · Receipts · To inspect · To bill · Settle; filters | `/inventory/job-work` | Existing page, reworked | 1 (Orders), 2 (Challans), 3, 4 |
| **Create order** (Save draft / Save and release) | Dialog in `FormFrame` from the hub | New | 1 |
| **Order page**: header, progress strip, lines with R17 figures; tabs Challans · Receipts · Inspections · Charges and bills · Debit notes · History | `/inventory/job-work/orders/[id]` | New | 1, growing each phase |
| **Send out**, with Quick order, MO or SO, e-way box | Existing Send dialog in `JobWorkDialogs.tsx` | Reworked | 2 |
| **Receive back**, by job worker, with the live check | Existing Receive dialog in `JobWorkDialogs.tsx` | Reworked | 3 |
| **Inspect**: opens from "Inspect now?" after saving a receipt, or from the To inspect tab | Dialog | New | 3 |
| **Send back for rework** | Button inside Inspect and on the Settle tab | New | 3 |
| **Settle**: Raise debit note · Dismiss · Write off as lost · Accept as B-grade · Scrap · Waive charge | Tab on the hub and on the order page; small dialogs | New (replaces Close by hand and the debit-note dialog) | 4 |
| **Book job worker bill**: tick unbilled charges, then their invoice | Button on Purchase → Bills and on the hub's To bill tab | New dialog; saves through the existing bill service | 4 |
| **Job work rates** | Masters → Job work rates (`MasterTable`) | New | 1 |
| **Processes → Job work defaults**: mode, basis, loss norm, inspection, checks, SAC | `/masters/processes` form | Existing form, new section | 1 |
| **Suppliers**: Job worker switch, MSME category, written agreement; the job worker's store, its km, **Create store** | `/masters/suppliers` form | Existing form, new section | 1 |
| **Settings → Preferences → Job work** | `/settings/preferences` | Existing page, new group | 1–4 |
| **Production Floor** screens (Send on, Vendor return, Stage sheet) | Floor | Kept; they call the shared order and charge services | 5 |
| Floor job work in the hub, with a **Floor** badge, linking to the floor | Hub | New rows | 5 |
| **MO cost sheet** (material + job-work charges per piece vs BOM) | MO page tab or report | New (if you agree to §4) | 5 |
| **Prints**: job work order · challan (R49 fields) · receipt note · inspection report · job worker statement · debit note | `app/(print)/print/…` | Challan and debit note exist; the rest are new | 1–6 |
| **Reports** (the nine in §9 of the spec), ITC-04 re-map | Report registry | ITC-04 and Job Work Material exist; the rest are new | 6 |

The menu keeps one entry: Inventory → Job Work & Customer Goods → Job Work Out.

### Settings and how each fits the existing settings screen

The settings screen supports three kinds of value: yes/no, a pick-list and a number. Every job-work setting fits one of these.

| Setting | Kind | Default |
|---|---|---|
| Inspection required by default | yes/no | Yes (each process can switch it off) |
| Over-send tolerance % | number | 0 |
| Over-receipt (yield) tolerance % | number | 2 |
| Bill quantity tolerance % · Bill rate tolerance % | numbers | 0 · 0 |
| Default process loss norm % | number | 1 |
| Ageing alert days (first, second, third) | numbers | 30, 60, 90 |
| GST warning days before return-by | number | 60 |
| Rework rounds before reject or B-grade | number | 2 |
| B-grade charge % of rate | number | 50 |
| Lost write-off limit (₹) | number | 25,000 |
| E-way bill limit within our state (₹) | number | 1,00,000 (§8.1, decision 3) |
| E-way exemption: job work in hank, yarn, fabric and garments within (km) | number | 50 |
| Block Send out within the state when an e-way bill is missing | yes/no | No (warn only) until the CA confirms; inter-state always blocks |
| GST % on job work debit notes | number | 0 |
| MSME payment days without / with written agreement | numbers | 15 / 45 |
| ITC-04 half-yearly (last year's turnover above ₹5 crore) | yes/no | No, until accounts answer |

The spec asks for e-way limits "per state". Goods moving **within** a state only ever move within **our** state, so one limit and one exemption are enough. Inter-state movement needs an e-way bill at any value (R12). A unit store with no distance counts as more than 50 km.

---

## 8. Defaults for the spec's open questions (§18)

These are used until someone answers. Each answer is recorded here when it comes.

| # | Question | Ask | Default until answered | Needed by |
|---|---|---|---|---|
| Q1 | Pay basis per process | Production | Per piece; per metre for fabric processes (dyeing, washing of fabric) | Phase 1 (set on each process; easy to change) |
| Q2 | Process loss norm per process | Production manager | 1%; 0.5% for embroidery and printing | Phase 1 |
| Q3 | Is rework ever paid? | Production | Not paid, unless the reject reason is "our material" | Phase 3 |
| Q4 | Who may write off as lost, and up to what value? | Principals | Anyone with `inventory:approve`, not the raiser, up to ₹25,000. Above that, only Admin or Super Admin. | Phase 4 |
| Q5 | Trim kit from us, or their own thread and labels? | Production | Our trims go on the same challan as extra order lines | Phase 2 |
| Q6 | Which job workers are micro or small, and with a written agreement? | Accounts | Not MSME until marked on the supplier | Phase 4 |
| Q7 | GST rate on job work bills, by process | CA | 5% on SAC 9988 (textile job work), taken from the tax master, never from code | Phase 4 |
| Q8 | GST and ITC on goods lost at a unit; GST on debit notes | CA | Lost goods go on an "ITC to review" list; debit notes at 0% (a setting) | Phase 4 |
| Q9 | ITC-04 mapping of onward movements | CA | As R50: 5A = back from the job worker first sent to; 5B = back from another one | Phase 6 (before the first filing) |
| Q10 | Was last year's turnover above ₹5 crore? | Accounts | Ask before the first ITC-04 filing; the setting starts at "No" | Phase 6 |
| Q11 | Does a rework re-dispatch get a fresh one-year date? | CA | Yes, and its print names the receipt it came back on | Phase 3 |
| Q12 | Declaration wording on the challan | CA | The existing text | Phase 2 |

### 8.1 Decisions of 11 Dec 2026 (Phase 0 review)

1. **Finished goods stay at the BOM cost.** (Phase 5)
   - Add a **cost sheet per MO**: BOM against actual, by heading (fabric, trims, each job work process, in-house), with the difference in ₹ and %.
   - Actual = material issued at stock value + floor job work charges.
   - **Never add a Job Work Out charge again.** It is already in the stock value of what was issued (R46).
   - Flag any MO that has an actual charge for a process the BOM has no line for.
2. **One "Job Work Charges" expense head.** (Phase 4)
   - The cost centre on each bill line is the process's department (`Operation.departmentId`).
   - The process master gets an optional per-process expense head, empty by default. When it is set, it is used instead.
3. **E-way bill.** (Phase 2)
   - Inter-state: always required. **Send out is blocked** without the number.
   - Within the state: ₹1,00,000, and the 50 km job work exemption for hank, yarn, fabric and garments. **Warn instead of block** until the CA confirms.
   - A unit store with no distance counts as more than 50 km.
4. **The inspection hold is the "To inspect" grade (`Q`).** Approved. (Phase 3)
   - List every way stock can leave: issue, transfer, job work send, DC, adjustment, stock count, scan issue, availability and the material plan.
   - Add a test for each that grade `Q` is refused or left out.
5. **Auto order on Send out.** (Phase 2)
   - Offer an open order for the same job worker + process + MO/SO first.
   - The process comes from the master.
   - With no rate found, the order is flagged, and billing is blocked until a rate is set.
6. **Receive back.** (Phase 3)
   - The four boxes are Received · Their challan says · Process loss · Into store.
   - Damaged-not-returned and unworked appear on conversion lines, or behind **More**.
7. **Values, rolls, permission.**
   - Keep refusing challans with no value.
   - Phase 2 adds roll picking for our own stock, oldest first.
   - Inspect uses `inventory:create` for now.
8. **Backfill.** Keep the backfill script, and re-count live job work right before each migration.
9. **Order of the fixes.**
   - First commit of Phase 1: D9 (lines sent on from another unit keep their parent's GST date when a challan is approved) and D10 (the cancellable close-by-hand receipt), with tests.
   - Free stock at job workers (D12) goes in Phase 2.
   - Double-save protection on Receive back (D11) goes in Phase 3.

Added after the first commit (11 Dec 2026):

10. **Repair `tools/check-job-work.mjs`.** Fix its setup only: the customer's receipt gets a Lot Configuration, and the store it sends from has stock. The #111 rule is not relaxed. Both check tools are listed in the definition of done (§11).
11. **Cancelling a receipt on a challan closed by hand.**
    - Cancelling any receipt on it (the close-by-hand receipt itself, or an earlier one) needs `inventory:approve` and a reason.
    - Ordinary receipt cancels on open challans stay at `inventory:edit`.
    - The refusal names the challan and when it was closed by hand.
    - The reason goes in the audit log.
    - Checks cover both the refused and the allowed case.

---

## 9. Questions for you before the phases that need them

**A, B and C were answered on 11 Dec 2026; the answers are in §8.1 (decisions 1, 2 and 3). D, for the CA, is open.** The questions are kept below as they were asked.

You asked me to ask rather than guess on money, GST and stock. These three were open.

**A. Finished Goods In value (R47; needed by Phase 5).**
Finished Goods In values garments at the BOM cost, which can already include labour rows such as "Embroidery ₹4.50".

- **Option 1 (my default):** keep Finished Goods In at the BOM cost, and add an MO cost sheet showing actual material + actual job-work charges per piece against the BOM.
- **Option 2:** add each MO's actual job-work charges per piece on top of the BOM cost. Outside-process labour rows would then have to come out of every BOM, or they are counted twice.

**B. Which expense head job worker bills go to (needed by Phase 4).**
A bill line must name an expense head.

- **My default:** one expense head called "Job Work Charges". You pick it once in Settings, and the posting rules already put a head with "job work" in its name under Direct Expenses.
- **The other way:** one head per process (Embroidery Charges, Washing Charges, …).

The brand on each bill line comes from the order's MO or SO through the line's cost centre, which already exists. No posting rule changes.

**C. E-way bill values on live (needed by Phase 2).**
The demo will use ₹1,00,000 and "textile job work within 50 km exempt" for Maharashtra, as the spec says.

- **My default for live:** ₹50,000 with no exemption until your CA confirms the Maharashtra values. That is the stricter choice: it may ask for an e-way bill that wasn't needed, but never lets a challan go without one that was.

**G. Open item: a ledger rate to two places, and trims priced below a paisa (added 12 Dec 2026; open).**
The stock ledger keeps rates to the paisa (two places), and when a value does not divide evenly the last piece carries the remainder (owner, 12 Dec 2026: keep both). Check whether that loses or adds value on trims priced below a paisa. Worked through: 1,000 buttons for ₹125 are ₹0.125 each; the rate rounds to ₹0.13, and the last piece would need ₹0.13 − ₹5.00 (below nothing), so they come in at ₹0.13 each — ₹130, ₹5 more than was paid. The same rounding meets them on the way out (issues, job work, inspection). To settle before trims go through job work at volume: buy and hold such trims in a larger unit (a gross, a packet), or widen the ledger rate, or carry the remainder another way.

**H. For the CA: confirm the TDS catch-up on job workers' bills (added 12 Dec 2026; open).**
When a job worker's bill takes the year's total under their TDS section past the yearly limit, the ERP deducts TDS on that bill and also on the year's earlier bills that went without (the catch-up), and writes it on the bill (owner, 12 Dec 2026). A bill carries no more TDS than it comes to; any catch-up left over is carried on the supplier as **pending TDS**, which their next bill (or a payment that leaves room on its bill) takes automatically, and the TDS register's Pending tab lists until it is deducted. Confirm the catch-up and the carrying forward.

**F. For the CA: excess loss recovered from the job worker (added 12 Dec 2026; open).**
Process loss above the order's allowed % is the job worker's to pay (Phase 4 charges it on a debit note, at the value frozen at receipt). For GST, is that recovery still a **loss or waste** of our inputs (ITC-04 Table 5A, losses and wastes), or a **supply to the job worker** of the inputs they lost — a tax invoice, and ITC-04 Table 5C? **Until the CA answers, ITC-04 shows it with the losses** (so sent = received back + losses + still out holds in the return) and names it in "To check" as excess loss, for the job worker's bill.

**E. For the CA: the GST date of goods sent back for rework (added 11 Dec 2026; open).**
Goods that came back and go out again for rework (R32): does the one year of section 143 run from when they first left us, or start again on the rework challan? **Until the CA answers, a rework challan keeps the original challan's GST start and return-by dates** (the stricter reading: never later than the first send), and prints "Rework of <original challan no.>".

**D. For the CA: which goods the 50 km job work exemption covers (added 11 Dec 2026; open).**
Within Maharashtra, the e-way bill is not needed for job work in hank, yarn, fabric and garments to a unit within 50 km. How the ERP matches an item today (`services/jobWork/eway.ts`):

- **Hank, yarn:** filed under a category, or a category under one, whose name says "hank" or "yarn".
- **Thread:** filed under a Thread category. Sewing thread is counted as yarn.
- **Fabric:** filed under a Fabric category.
- **Garments:** a finished good.
- **Cut panels and other semi-finished goods: not covered.** They need an e-way bill above ₹1,00,000, the stricter rule, until the CA says they count as garments (owner, 11 Dec 2026).
- A challan with any other item on it (trims, buttons, labels) gets no exemption.

Questions for the CA:
1. Do cut panels (and printed or embroidered panels) count as "garments" for this exemption?
2. Is sewing thread "yarn" here?
3. Is the ₹1,00,000 limit for intra-state movement within Maharashtra right for job work challans?

Until then, within the state a missing e-way bill is a warning, not a stop (the setting "Stop Send out within the state without an e-way bill" is off).

To see which items fall back to the stricter rule: Reports → Job Work In & Out Reconciliation → **E-way exemption: categories**. It lists every category with items that matches none of hank, yarn, fabric or garments (cut panels shown apart), with its item count; ticked, every category with what it counts as. It uses the same rule as Send out (`exemptGoodsOf`).

**Defaults I've taken that you may want to overrule:**

- **A customer's goods sent for job work stay at ₹0.** The job worker's charge is not added to their value (R46 applies to our goods only). The charge is our cost and is billed by the unit as usual.
- **Legacy orders** (goods already out on the day this goes live) need no inspection, so they come back as they do today.

---

### For Phase 4: when the job work charge enters stock value (owner, 11 Dec 2026)

- The charge enters the stock value of what came back **when the pieces pass inspection** — or **at receipt** when the order needs no inspection — at **the order's rate** (R46). Passed goods carry material value + charge from that moment.
- The job worker's bill **only corrects the difference** between what was charged at the order's rate and what the bill says (a rate or quantity difference), never adds the charge a second time.
- **What Phase 3 leaves for it to bill:** excess loss on each receipt line (`excessLossQty`, and its value `excessLossValue`, out of stock value at receipt — the debit note charges that figure), and the loss reason with who pays on every rejected or damaged inspection line (`rejectPaidBy`, `damagedPaidBy`) and every damaged-not-returned receipt line (`damagedPaidBy`). Phase 4 charges the job worker (`VENDOR`) from these; the others are recorded only.

## 10. Build order after approval

One branch and one PR per phase, in the spec's order. Each phase ends with:

- its acceptance tests passing on the demo database;
- `tools/check-job-work.mjs` and `tools/check-production-floor.ts` still passing;
- both apps type-checking.

You then test on localhost. I push and give you the compare link when you say so. Each phase's migration goes on live with your OK before its merge.

| Phase | Branch | Accept when |
|---|---|---|
| 1 | `feat/jwo-1-masters-order` | First commit: D9 and D10, with tests. Then: rate resolution passes its tests; an order can be created, released, amended and cancelled; status sync is right. D5 is fixed. |
| 2 | `feat/jwo-2-send-out` | E16–E18 and E24 pass; a challan can't reach another unit's store. D6, D7 and D12 are fixed; roll picking for our own stock, oldest first. |
| 3 | `feat/jwo-3-receive-inspect` | S1 and S3 (up to inspection), E1–E7, E23 and E25–E27 pass. D11 (receipts) is fixed. Grade `Q` is refused or left out on every way stock can leave, each with a test. |
| 4 | `feat/jwo-4-settle-bill-value` | S1, S3 and S6 end to end; E8–E12 and E19–E22. D1, D2, D4, D8 and D11 (notes) are fixed. |
| 5 | `feat/jwo-5-floor` | S9 passes and the floor check still passes; the MO cost sheet shows BOM against actual by heading. Data step 1 runs after the deploy. The floor check gains a case that cuts a customer's fabric on a direct job-work MO (stages set up, sizes issued to a cutter): cut there, and refused on a direct MO that is not job work. |
| 6 | `feat/jwo-6-reports` | S2 shows the receipt in 5B; every report reconciles to `figures.ts`. D3 and D13 are fixed (ITC-04 after the CA confirms). |
| 7 | optional | Table 5C and scrap sale at the unit. |

---

## 11. Definition of done

Every phase is done only when all of these hold. The spec's §17 list still applies on top.

**The check tools pass, on the demo database (`lderp_demo`) only:**

| Tool | What it checks | How to run it (from `apps/api`, with a demo-only API running) |
|---|---|---|
| `tools/check-job-work.mjs` | Customer material in (Lot Configuration, QC, approval), held apart from our stock and out of its value; a requisition for it through the check's own ZZTEST customer's direct job-work MO (tools/zztest-job-work-mo.mjs; no sales order); our fabric out to a job worker and back, partly and fully, with the refusals. 31 checks. | `E2E_API=http://localhost:5114/api node ../../tools/check-job-work.mjs --write-test-data` |
| `tools/check-job-work-out.ts` | Job Work Out as it is built, phase by phase. Refuses any database but `lderp_demo`. Phase 1: D9, D10, who may cancel a receipt on a challan closed by hand, job workers and their stores (D5), process defaults, the rate card, the order from draft to cancelled (R1–R7), floor orders kept apart, and ITC-04 / Job Work Material listing store and floor job work; a direct job-work MO and one through a sales order. Phase 2: only the job worker's own store (R8), Quick order, sending on an order, over-send approval, the order following its challans, E24, E16–E18, D12, our rolls oldest first, tools with no deadline, the challan print, the e-way categories report. Phase 3: S1 and S3 up to inspection, E1–E7, E23, E25–E27, D11, inspection and its cancel, rework and its limit, grade Q refused or left out on every way out. 225 checks. | `DATABASE_URL=<demo> E2E_EMAIL=… E2E_PASSWORD=… E2E_API=http://localhost:5114/api npx tsx ../../tools/check-job-work-out.ts` |
| `tools/check-production-floor.ts` | The production floor end to end, including outside stages on job work orders. Rolled back, so nothing is kept. | `DATABASE_URL=<demo> npx tsx ../../tools/check-production-floor.ts` |
| `tools/check-job-work-rates.ts` | Which rate a new order takes from the rate card (every level, dates, ties, no rate). No database. 27 checks. | `npx tsx ../../tools/check-job-work-rates.ts` |
| `tools/check-direct-mo-job-work.ts` | A direct MO: ours issued to it; a customer's only on a released job-work MO of theirs; what it makes is theirs; linking to a sales order; edits. Demo only. 32 checks. | `DATABASE_URL=<demo> E2E_EMAIL=… E2E_PASSWORD=… E2E_API=… npx tsx ../../tools/check-direct-mo-job-work.ts` |
| `tools/check-hidden-required.ts` | Every master form box that is hidden by other choices and required when shown: the server refuses the save without it, and the form's own "hidden" payload still saves. Demo only. 18 checks. | `DATABASE_URL=<demo> E2E_EMAIL=… E2E_PASSWORD=… E2E_API=… npx tsx ../../tools/check-hidden-required.ts` |

**And:**

- Both apps type-check.
- Each defect fixed has a check that failed on the code before the fix.
- `check-job-work.mjs` was repaired on 11 Dec 2026. Only its setup changed: the customer's receipt carries its Lot Configuration and goes through QC and approval, a requisition names the customer's job-work MO, and the store it sends from is counted up when it is short. No rule was relaxed.
- Test material is the checks' own: ZZTEST job workers, stores, processes, rate lines, customer, job-work sales order and MO. Stock they need is counted in with an approved stock adjustment, never written to the ledger directly.
- The backfill (`tools/job-work-backfill.ts`) is read-only unless `--apply`; it re-counts job work every time it runs.

---

## 12. Phase 1 as built (order service and API)

### 12.1 Endpoints

All under `/api`, guarded, every write in the audit log.

| Method and path | Right | What it does |
|---|---|---|
| `GET /inventory/job-work/orders` | inventory:view | Orders, newest first. `?source=STORE` (default) \| `FLOOR` \| `ALL`, `status`, `jobWorkerId`, `operationId`, `q`, `page`, `limit` |
| `GET /inventory/job-work/orders/rate-preview` | inventory:view | What a new order starts with: rate and its source, loss norm, inspection, mode, due back |
| `GET /inventory/job-work/orders/:id` | inventory:view | One order with its lines |
| `POST /inventory/job-work/orders` | inventory:create | Save draft, or Save and release (`release: true`). A repeated `requestId` saves once |
| `PATCH /inventory/job-work/orders/:id` | inventory:edit | Edit a draft |
| `POST /inventory/job-work/orders/:id/release` | inventory:edit | Draft → released |
| `POST /inventory/job-work/orders/:id/amend` | inventory:edit (+ purchase:approve for the rate) | Quantities, due date, rate; loss norm and inspection on a draft only |
| `POST /inventory/job-work/orders/:id/cancel` | inventory:edit | With a reason; while nothing has gone out |
| `GET /inventory/job-work/orders/:id/print` | inventory:view | The printed order: company header, template `JWO` ("JOB WORK ORDER"), the order and the job worker's address |
| `GET /inventory/job-work/orders/:id/history` | inventory:view | The audit entries in words: saved as a draft, made and released, released, changed (what), cancelled (why) |
| `CRUD /masters/job-work-rates` | masters:* | The rate card. An active line overlapping another for the same process, job worker, style and category is refused (`RATE_OVERLAP`, with `data.endOn`, the day before it starts); sent again with `endPrevious: true`, the older line ends that day (`CANNOT_END_PREVIOUS` when the older one starts the same day or later) |
| `POST /masters/suppliers/:id/job-work-store` | masters:create | Create store for a job worker |
| `GET /masters/suppliers?isJobWorker=true` | masters:view | Job workers only, for the job worker pickers |
| `PATCH /masters/suppliers/:id` | masters:edit | Now also `isJobWorker`, `msmeCategory`, `msmeWrittenAgreement` |
| `PATCH /masters/operations/:id` | masters:edit | Now also the job work defaults and the optional expense head |
| `PATCH /masters/warehouses/:id` | masters:edit | Now also `jobWorkerId`, `distanceKm` (D5 rules) |

The rate and the words naming it are `null` for anyone without `purchase:view`.

### 12.2 Status changes

| From → to | What does it | Refused, with its code |
|---|---|---|
| new → DRAFT | Save draft | Not a job worker (`NOT_JOB_WORKER`), switched off (`INACTIVE`), MO/SO closed (`MO_NOT_OPEN`, `SO_NOT_OPEN`), MO and SO disagree (`WRONG_ORDER`), a customer's goods for another customer's or a non-job-work order (`WRONG_OWNER`, `NOT_JOB_WORK`, `NEEDS_ORDER`), a variant parent (`PICK_A_VARIANT`), a line twice (`DUPLICATE_LINE`), converting with no yield (`NO_YIELD`) |
| new → RELEASED | Save and release | As above |
| DRAFT → RELEASED | Release | Not a draft (`NOT_DRAFT`), no lines (`NO_LINES`), job worker or process no longer usable |
| DRAFT → CANCELLED | Cancel, with a reason | Already cancelled (`ALREADY_CANCELLED`) |
| RELEASED → CANCELLED | Cancel, with a reason | Anything on its challans, even one waiting for approval (`GOODS_SENT`) |
| RELEASED → IN_PROGRESS | The first goods leave on it (a challan sent, or approved) | — |
| IN_PROGRESS → RELEASED | Its only challans out are cancelled | — |
| → COMPLETED, SHORT_CLOSED, CLOSED | Receipts, inspection, settlement | Phases 3–4 |

A floor order is refused by every action here (`NOT_STORE_ORDER`), and the floor's own actions refuse a store order (`NOT_FLOOR`).

### 12.3 R1–R7

| Rule | Enforced where | Checks (`check-job-work-out.ts`) |
|---|---|---|
| R1 order before challan; Quick order | `createOrder` with `release: true` makes and releases in one transaction. The challan side is Phase 2 | Save and release; a double click saves once |
| R2 rate from the card, frozen | `rateFor` + `resolveRate` at creation; copied with its source words; an edited draft looks it up again when the job worker, process, MO or any line's item changes, unless it was set by hand (`rateByHand`) | Unit A's line; any-worker line; card edited later, order unchanged; no rate → flagged; a draft's item moved to another category follows the card, back again, a hand-set rate stays; `check-job-work-rates.ts` (27) |
| R3 amend | `amendOrder`: quantity not below sent; due date; rate only by purchase:approve, not the maker, with a reason | Up, down, due date; clerk refused; maker refused; no reason refused; approver changes it, words name who and why |
| R4 loss norm and inspection copied, draft-only | `prepare` copies them; `amendOrder` refuses them after release | From card and process; refused when released; changed on a draft |
| R5 expected output | `shapeLines`: same item = input; converting = typed yield, else the MO's BOM | 100 for 100; no MO → yield needed; typed 0.625; from the MO's BOM |
| R6 statuses | `releaseOrder`, `cancelOrder` as in 12.2 | Release; not twice; cancelled not released or amended |
| R7 cancel while nothing sent | `cancelOrder`, with a reason | Reason needed; released cancelled; draft cancelled; not twice |

### 12.4 Screens

| Where | What is on it |
|---|---|
| Inventory → Job Work Out → **Orders** tab (`/inventory/job-work?view=orders`) | Every store order, newest first: number and date, status, job worker, process, MO/SO or Stock, what goes out, planned quantity, rate (only with purchase:view), due back. Search and a status filter. Row menu: Open, Change and Release for a draft, Print order. Header buttons: Send out and **Create order** (Alt+N). Challans stays the tab that opens by default |
| **Create order** window (FormFrame) | Job worker (job workers only), process, For (Stock / an MO / an SO), due back. The rate is read-only and comes from the card, with its source in words; loss % and inspection start from the card or process and can be changed on a draft. Lines: item, whose (only on a job-work MO or SO), quantity in the item's unit, and for a converting process what comes back, per unit, and expected back. Save draft or Save and release; Save stays enabled and lists what is still needed |
| The order page (`/inventory/job-work/orders/:id`) | Status badge, "No rate — set it before billing" when there is none. The facts, the lines, and the history. Buttons by status: a draft is changed, released or cancelled; a released order is amended or cancelled; an order at the job worker is amended. Amend changes quantities and due back; the rate only for someone with purchase:approve, with a reason |
| Print (`/print/job-work-order/:id`) | Black and white, laid out like the store's other papers: "To," the job worker with the order's facts beside them, the work to be done, the lines, the rate, the conditions (template terms, or the order's own: quote the number, loss allowed, inspection, send back by, goods stay their owner's), and signatures. A draft or cancelled order says so across the top |
| Masters → Routing Masters → **Job work rates** | The rate card: process, job worker or any, style or category or any goods, rate and how it is paid, loss %, turnaround, from and to. Saving a line that overlaps a running one for the same thing is refused with the day to end it on; ticking "End the older line" ends it |
| Masters → Processes | A **Job work** section: what comes back, how it is paid, loss %, SAC, expense head, inspection and its checks |
| Masters → Suppliers | **Job Worker** tick, MSME category and written agreement, and **Their Store**: shows the job worker's store or makes it in one step. A purple "Job worker" badge in the list |
| Masters → Warehouses | A job work store asks for its job worker and the distance from our factory |

## 13. Phase 2 as built (send out on orders)

Branch `feat/jwo-2-send-out`, on top of Phase 1. Migration `20261212100000_job_work_challan_orders`.

### 13.1 What a challan now does

- **It goes out on an order.** `POST /inventory/job-work` takes `orderId` (and, per line, `orderLineId`). Left out, a **Quick order** is made with it, released, for the process picked (`operationId`) or named exactly as in Masters → Processes (`process`); its lines are what goes now. A process that makes something else (`CONVERTS`) has no Quick order: its order comes first, saying what comes back (`QUICK_NEEDS_ORDER`).
- **On an order:** released or in progress, a store order, the same job worker (`WRONG_JOB_WORKER`) and the same MO or sales order (`WRONG_ORDER`). Each line matches an order line by item, size and owner (`NOT_ON_ORDER`, `LINE_MISMATCH`). A draft is refused (`ORDER_NOT_RELEASED`); a finished or cancelled order too (`ORDER_NOT_OPEN`).
- **More than planned (R9):** within the allowance (setting, default 0%) it goes; beyond it the challan waits for a manager, its note saying by how much. Sent = every challan line on the order not cancelled, waiting ones included.
- **Only to the job worker's own store (R8):** a store of kind Job work tied to them. Another unit's store or an ordinary one is refused (`WRONG_UNIT_STORE`, naming theirs); with no store, `NO_UNIT_STORE` says to create it. Left out, theirs is used.
- **The e-way bill check (R12, D6)** is worked out at save and frozen on the challan (`eWayRequired`, `eWayReason`). To another state: needed at any value, Send out refused without the number (`EWAY_REQUIRED`). Within the state: needed above the limit (₹1,00,000), unless every item is hank, yarn, fabric or garments (cut panels are not, until the CA says so — §9 D) and the unit is within 50 km; a unit with no distance counts as further; a job worker with no state set counts as needed. Missing within the state is a warning in the save message, unless "Stop Send out within the state" is on. A number is 12 digits (`EWAY_NO_BAD`).
- **The order follows its challans:** released → in progress when the first goods leave; back to released when its only challans out are cancelled. An order cannot be cut below what is on its challans (`BELOW_SENT`), nor cancelled while anything is (`GOODS_SENT`).
- **A tool, mould or die** (`items.isToolOrDie`, a tick on the item form) has a GST start date and no return-by date; the print says so.
- **D12:** a job worker's store (kind Job work) is never free stock: not offered to requisitions, holds, issue, the MO material plan or reorder. Still counted and valued.
- **D7:** the MO comes with the order (or the Quick order's "For"), so a challan can go for a job-work MO as well as a sales order.
- **One order per challan — stays for now (owner, 11 Dec 2026).** A challan carries the lines of one order. Lines from two orders of the same job worker go on two challans, each with its own number; sending a line of another order on it is refused (`NOT_ON_ORDER`).
  - *Possible later change (R14):* several orders of one job worker on one challan, the print grouped by order. It needs the order on each challan line instead of on the challan, and the print and the order page reading it from there.

### 13.2 Endpoints added or changed

| Method and path | What it does |
|---|---|
| `POST /inventory/job-work` | As above: `orderId` / Quick order, `orderLineId`, `toWarehouseId` optional, e-way check |
| `GET /inventory/job-work/orders/sending?jobWorkerId=` | For Send out: the job worker's store, their open orders with each line's sent and still to send, and what they hold now (per unit) with the oldest challan's age |
| `GET /inventory/job-work/e-way-check?jobWorkerId&toWarehouseId&value&itemIds` | The e-way box before saving: needed or not, why, and whether Send out stops |
| `GET /inventory/job-work/orders/:id` | Now with `sentQty` / `toSendQty` per line and the order's challans |
| `GET /inventory/job-work/:id/print` | Now with the order (number, process, due back) and the e-way reason |
| `GET /masters/suppliers?isJobWorker=true` | Job workers only, for the pickers |

### 13.2a Report added

Reports → Job Work In & Out Reconciliation → **E-way exemption: categories** (`job-work-eway-categories`): the item categories whose items get no 50 km exemption, so need an e-way bill above the limit even close by (§9 D).

### 13.3 Settings added (Settings → Preferences → Job work)

Over-send allowed on an order % (0) · E-way bill limit within our state (₹1,00,000) · E-way exemption for hank, yarn, fabric and garments within (50 km) · Stop Send out within the state without an e-way bill (off, until the CA confirms).

### 13.4 Screens

- **Send out** (reworked): job worker; then their open order, or **Quick order** (process, For, due back) — an open order for the same job worker, process and MO/SO is offered first; Leaves from; Goes to is their store (or **Create store**). On an order, its lines with what is still to send; our own stickered rolls can be picked, oldest first; a customer's still must be. The e-way box says needed or not and why. The footer says what the job worker already holds and how long the oldest has been out.
- **Order page:** Send out on a released order; Sent and Still to send on each line; its challans with their e-way state.
- **Orders list:** Sent / planned; Send out from the row menu.
- **Challan print:** the order number, For (MO / SO), process, due back (the order's when the challan has none), the e-way bill or why it is not needed, and "No limit" for tools and dies.
- **Items:** a "Tool, mould or die" tick.

### 13.5 Data step 2

`tools/job-work-backfill.ts` now gives every open challan with no order (SENT, PARTLY_BACK, waiting for approval) a Legacy order of its own. On the demo it made 56; run again it finds none. On the 8 Dec copy of live there are no challans. **Read-only on live, 11 Dec 2026 (after Phase 2's migration): no job work at all, so nothing to change** (§5.1).

## 14. Phase 3 as built (receive back, inspection, rework)

Branch `feat/jwo-3-receive-inspect`, rebased on main after sticker tracking Phase 2 (#157). Migrations `20261212120000_job_work_receipts` and the review's three (§5.2, §14.6).

### 14.1 Receive back (R20–R26)

- **By job worker** (`POST /inventory/job-work/receipts`): each line is one of their order lines with **Received**, **Their challan says**, **Process loss** and **Into store**; on a converting line also **Unworked back** and **Damaged, not returned**; behind More, **Input actually used** (with a reason) and **Against challan**. Their challan number is required, or a reason when an unregistered unit sends no paper.
- **The figures** (`services/jobWork/figures.ts`, no database): same item — settled = received + loss + damaged-not-returned; converting — input used = received ÷ yield (or typed with a reason), settled = used + unworked + loss + damaged ÷ yield. More than is out is refused (`OVER_RETURN`). More output than the yield allows: within the setting (2%) it is taken and marked "better yield"; beyond, refused with the figures (`OVER_YIELD`). Another item or size on a same-item line is refused (`ITEM_DIFFERS`).
- **Oldest challan first** (R20): a line is spread over the challans it went out on, oldest first, unless one is picked; pieces stay whole. **One receipt is saved per challan** (each its own JWR number, the same "their challan"), so every receipt still settles one challan as reports, ITC-04 and the debit note read them. This keeps `challanId` required (§5.2 planned it optional).
- **Their count** (R23, E2): a difference from what was counted is kept on the line (`theirQty`) and said in the save message, never written over.
- **Value** (R25): what one piece is worth is frozen on the line (`valuePerUnit`) — the input consumed, at the rate it left the unit's floor (unworked and excess loss left out) ÷ (received + damaged-not-returned), **to four places** (code review, 12 Dec 2026). S3: (976 + 6) × ₹180 ÷ 610 = ₹289.7705. The stock comes in at exactly its share of that value — the ledger keeps rates to the paisa, so all but one piece at the rounded rate and the last carrying the remainder: 300 panels from ₹8,000 of fabric are ₹26.6667 each and come in as 299 at ₹26.67 + 1 at ₹25.67 = ₹8,000.00. Pieces taken out of the hold last carry that paisa remainder. Loss within the allowance is absorbed into the good pieces; excess loss takes its own value out, as damaged pieces do — it is the job worker's to pay (Phase 4).
- **Excess loss** (review item 2): the order's allowed loss % (the process's own, on the Processes master, or the order's) of the input worked on — used + lost + spoiled there, in the input's own unit, rounded down to whole pieces where it is counted whole. Loss above it is saved on the line as `excessLossQty`, flagged in the save message and shown on the order page and the receive print. **In ITC-04 it stays in the losses column** (code review, 12 Dec 2026: sent = received + losses + still out must hold), named in "To check" as excess loss, for the job worker's bill — until the CA answers §9 F.
- **Excess loss value** (owner, 12 Dec 2026): the excess quantity at the rate the input left the job worker's floor, frozen on the line (`excessLossValue`) so Phase 4's debit note charges that figure. On the receipt (save message, order page, receive print) and in the job work pending report: per challan line, a panel by job worker, and one line saying who owes how much.
- **Damaged, not returned** (owner, 12 Dec 2026): names a reason from Masters → Loss Reasons and records who pays (`damagedReasonId`, `damagedPaidBy`), exactly as inspection does — refused without one, switched off, or for the other kind (fabric / pieces, as what comes back is).
- **One receive number** (review item 5): the receipts one Receive back makes share a `JWB` number — one print (`/print/job-work-receive/<number>`, "JOB WORK GOODS RECEIVED"), one look-up (`GET /receipts/receive/<number>`, by the receive number or any of its receipts'), and cancelled together (below). Receipts made before stand alone.
- **The hold** (R24, §3): on an order that is inspected, what came back comes in as grade `Q`, "To inspect"; otherwise as usable stock, as before. Unworked input comes back as itself, usable.
- **Once only and one at a time** (D11, E26, E27): a repeated request (double click, retry) gets the same receipts back. The old receive-by-challan route has the same once-only guard.
- **One lock order** (owner, 12 Dec 2026): every path that changes what a challan holds — receive back (both routes), a receipt's cancel, sending on from a unit, a challan's cancel, close by hand, value approval and an order's amend — locks **the challans first, then their lines, each in id order**, before anything else (`services/jobWork/locks.ts`). Checked: a receive and a challan cancel at once — one finishes, the other is refused cleanly (three rounds); a receipt cancel and another receive at once — both finish and sent = settled + still out.
- **Inside one owner and one order** (R20, review item 3): oldest first only ever spreads over the challans of the same order line — never a customer's challan for our order, never another order's, even when that challan is named. More back than the order line has out is refused, not spread onto others.
- **Cancel** (R26, E23): refused once anything on the receipt has been inspected, or its rework has gone back. **Cancelling any receipt of a receive cancels all of them**, in one go and in id order; if one cannot be cancelled, none is. The challans list says which go together before asking for the reason.

### 14.2 Inspection (R27–R29, R31)

- `POST /inventory/job-work/receipts/inspections` (JWQ series): some or all of a receipt line. Every piece ends **passed** (Q → A, in its store or the one picked), **rework** (stays Q), **rejected** (Q → R), **B-grade** (Q → B) or **damaged**. They must add up (`INSPECTION_NOT_ACCOUNTED`).
- **Damaged → the scrap store** (owner, 12 Dec 2026): damaged pieces are not written off; they move to the scrap store (a store of kind Scrap — the first in use, by code) as **grade R, at the value frozen on the receipt line** for the debit note, with their loss reason and who pays. No scrap store: refused, "Create a scrap store in Masters → Warehouses first" (`NO_SCRAP_STORE`). Disposing of them, or handing them to the job worker who pays, is Phase 4's. Cancelling the inspection brings them, and their stickers, back to the hold.
- **The order they leave the hold** (owner, 12 Dec 2026): damaged, rejected, B-grade, then passed — each moving in exactly as it moved out — so the paisa remainder of the receipt's value stays with the good stock. S3: 2 damaged at ₹289.77 (₹579.54), 608 passed at ₹1,76,180.46, ₹1,76,760.00 in all, nothing left in the hold. (Damaged pieces leaving at their frozen value is the one rate `recordMovement` takes outside a transit store, besides a share put back.)
- **Why, and who pays** (review item 1): every rejected and every damaged line names a reason from **Masters → Loss Reasons** — the list sticker tracking keeps (docs/16 R33), not a second one — and records who pays (supplier, contractor, the job worker = `VENDOR`, or us), copied from the reason when saved. Only active reasons for fabric or pieces (as the item is) are offered, through a read-only picker (`GET /receipts/loss-reasons`); a reason named on an inspection can be switched off but not deleted. Recorded only: Phase 4 bills from it. The demo has the owner's list (12 Dec 2026: stitching or workmanship fault, embroidery or print wrong, damaged in washing, burn/hole/stain, lost or short at the job worker — the job worker pays; fabric fault — the supplier; wrong instructions from us, damaged in transit — us), from `packages/database/prisma/jobWorkLossReasons.ts`; live gets its reasons by hand.
- **Send back for rework, straight away** (review item 8): an inspection saved with pieces for rework asks "Send rework back now?" — Send back for rework opens the rework window for each receipt in turn; Later leaves them under Held for rework on the To inspect tab. (The rework e-way preview waits.)
- **The checklist** (R28): every check of the process answered; a failure says on how many and why.
- **Stickers follow:** held stickers are re-graded (or emptied for damaged), whole packages oldest first, a part cut off with its own sticker.
- **Cancel** (R31): only while nothing it passed has moved on and no rework from the receipt has gone back; its goods return to the hold. Charges (R30) come in Phase 4.

### 14.3 Rework (R32, R33)

- `POST /inventory/job-work/receipts/:returnId/rework`: the rework pieces go back on a challan with purpose `REWORK`, the same order line, from the hold, no new charge, rework round = the last + 1, the e-way check as for any challan. More than is held for rework is refused.
- **GST dates** (review item 4, §9 E): until the CA answers, a rework challan keeps the **first** challan's GST start and return-by dates (a rework of a rework too), and its print says **"Rework of <first challan no.>"** (subtitle and details; the note adds the receipt it came back on). Before the review it started a fresh year from the day it went and named only the receipt.
- **The limit** (setting, default 2): past it, rework is refused at inspection and on Send back — the pieces are rejected or taken as B-grade.
- Rework is not counted as sent again (the order's Sent stays at fresh goods). Cancelling a rework challan brings the goods back into the hold as grade Q.

### 14.4 Grade Q cannot leave the hold (§8.1 decision 4)

| Way stock leaves | How Q is kept out | Check |
|---|---|---|
| Every movement out (the backstop) | `recordMovement` refuses grade Q out unless the document is an inspection, its cancel, a rework challan or the receipt's own cancel (`INSPECTION_HOLD_DOCUMENTS`) | one check per kind: requisition issue, transfer, delivery challan, adjustment, stock count, sampling, customer return, cutting |
| Requisition issue, holds, the MO material plan, availability | free stock is grade A only | free stock counts no grade Q |
| Transfers, adjustments, counts | the request's grade is A, B or R only | a transfer, and an adjustment, naming Q are refused |
| Delivery challans | grade A or B only | a challan naming Q is refused |
| Job work send | only good stock goes | sending more than the good stock is refused while Q waits |
| Issue and move by scan; the labels window; job work roll picking | a sticker graded Q is refused, as R is; pick lists leave it out | scan issue and scan move of a Q sticker are refused |
| Scan stock count | Q stickers and Q stock are not counted | (by the count's query) |
| Garment tags | a tag graded Q is not moved, sent or written off | (by the tag check) |

Stickers of held goods are still counted as on the rack (the sticker sums count A, R and Q), so held goods can be stickered. The Process Stock screen shows Q as held.

**In the value, never free** (review item 6): grade Q is in closing stock (the books' `inventoryValue` counts every grade) and in the Stock Summary's value; the Stock Summary shows it in its own **To inspect** column, apart from Rejected / Held, and says under the report how much of the value waits for inspection; **Free** leaves it out.

### 14.5 Settings added

Better yield allowed % (2) · Rework rounds before reject or B-grade (2). The better-yield allowance was always this setting; 2% is only its default (review item 2). The allowed process loss % is per process on the Processes master (blank: Settings → Preferences → Job work), copied to each order.

### 14.6 Review of 11 Dec 2026

| # | Asked | As built | Commit |
|---|---|---|---|
| 1 | Loss reasons for rejects and damage, who pays | §14.2; migration `…150000` | `Inspection: rejects and damage name a loss reason…` |
| 2 | Better yield in Settings; loss % per process; excess loss | §14.1, §14.5; migration `…140000` | `Excess loss: …`, `Excess loss leaves with its own value…` |
| 3 | Oldest first inside one owner and one order, with a test | §14.1 (already so; tests added) | `Checks: oldest-first settling stays inside one owner and one order` |
| 4 | Rework keeps the GST return-by date, prints "Rework of" | §14.3 | `Rework challan keeps the first challan's GST dates…` |
| 5 | One receive number: one print, one look-up, cancelled together | §14.1; migration `…130000` | `Receive back: one receive number per receive (JWB)…` |
| 6 | Grade Q in closing stock and the valuation report, not free | §14.4 | `Stock Summary: grade Q shows as "To inspect"…` |
| 7 | Lock challan lines in id order | §14.1 | `Receive back: lock challan lines in id order…` |
| 8 | Send back for rework right after inspection | §14.2 | `Inspection: offer "Send back for rework" right after saving` |
| 9 | Tell the sticker session about the shared sticker changes | Done; Phase 2 merged first (#157), this branch rebased on it and ran both sets of checks | — |
| 10 | Phase 4: when the charge enters stock value | "For Phase 4" above §10 | docs commit |

Owner's answers, 12 Dec 2026:

| # | Answer | As built |
|---|---|---|
| 1 | Dropping the reject-reason column is fine; note the exception | §5.1 |
| 2 | Excess loss valuation agreed; show its value per job worker on the receipt and in the pending report | §14.1; migration `…160000` |
| — | Code review: excess loss stays in ITC-04's losses, with its note; sent = received + losses + still out | §14.1, §9 F |
| 3 | Damaged, not returned takes a loss reason and who pays | §14.1; migration `…170000` |
| 4 | Seed the demo with the owner's eight loss reasons | §14.2; `tools/seed-job-work-loss-reasons.ts` run on demo |
| 5 | One lock order on every challan path, with a receive-and-cancel check | §14.1 |
| — | Damaged at inspection to the scrap store as grade R at the frozen value; leave the hold damaged → rejected → B-grade → passed; ledger stays at two places (open item §9 G) | §14.2 |


---

## 15. Phase 4 design: settle, charges, bills, value (owner, 12 Dec 2026)

Branch `feat/jwo-4-settle-bill-value`, on top of the second Phase 3 PR. Accept when S1, S3 and S6 pass end to end, with E8–E12 and E19–E22, and D1, D2, D4, D8 and D11 (notes) fixed, each with a check.

### 15.1 The owner's decisions

1. **Who earns the charge.** The job worker earns it on every piece they worked on — passed, B-grade, rejected and damaged — unless the piece's loss reason says the job worker (`VENDOR`) pays. A deduction can be made on the bill, with a reason.
2. **When.** On an inspected order, at pass (inspection save); on an order with no inspection, at receipt, for the good pieces. The charge goes into the stock value of those pieces at the order's rate. A bill at a different rate changes the expense, not stock value. An order with no rate: the charge waits as **rate missing** and billing is blocked until a manager sets the rate; then the charge goes into the value of the pieces still in stock, and for pieces already used, to the expense.
3. **Pieces the job worker pays for** (damaged or rejected, `VENDOR`): when the debit note is raised they leave at their frozen value as recovered from the job worker, and stay in their store at ₹0, so the count still matches the floor. Selling them later is scrap income.
4. **Debit notes** use the receipt line's `valuePerUnit` (D1), with `createOnce` and a row lock (D11). The GST % on a job work debit note is a setting with no default: the first note is refused until it is set ("ask your CA").
5. **Close by hand** puts what is still out into a new **lost** quantity with a loss reason, never into wasted (D2). It needs `inventory:approve`, and not by the person who made the challan.
6. **Bills** come only from unbilled charges, never for more pieces than passed (D8). A higher rate needs `purchase:approve`, not by the person booking the bill. Expense head and SAC come from the process; when the process has none, a default Job Work Charges head chosen in Settings (never hard-coded, never seeded by name). The GST rate comes from the SAC in the HSN/SAC master. TDS comes from the supplier's section, with the single-bill and yearly limits.
7. **MSME due date**, worked out on the server: micro and small only; 15 days, or up to 45 with a written agreement; counted from the date the pieces passed, not the bill date.
8. **Floor vendor returns** stay as they are until Phase 5.

### 15.2 Calls made in building (open to correction)

- **Charge quantity by basis.** Per piece: the pieces. Per dozen: pieces ÷ 12. Per metre or kg: the input the pieces used (pieces ÷ the line's yield), so cutting at ₹/m charges the 976 m behind 610 sets and dyeing at ₹/m charges the metres. Lump sum: once, when the order completes, spread into the value of what is still in stock, the rest to the expense — the same as a rate set late.
- **Rate:** the order line's own rate when set, else the order's.
- **Value of a piece** that earned a charge = its frozen material value + its share of the charge, so a rejected or damaged piece we pay for also carries the charge into the scrap or reject store.
- **Rate changed after charges** (E22): only unbilled charges take the new rate; stock value already booked stays (as a bill's rate difference does). Only a rate set on a "rate missing" order adds value to stock.
- **Lower rate on a bill** is the deduction: allowed, with a reason on the line. **Higher rate:** the bill waits as a request until someone else with `purchase:approve` approves it, then it is booked (bills have no waiting state of their own, so the request is its own record, as a challan waits for approval).
- **TDS limits:** TDS is taken on this bill when it is above the section's single-bill limit, or when the year's bills with this job worker under the section, this one included, go above the yearly limit. Earlier bills of the year that went under the limit are named in the save message, for the accountant (open item for the CA: catching up TDS on them).
- **MSME:** a bill for pieces that passed on several days counts from the earliest. Micro or small without a written agreement: 15 days. With one: the supplier's credit days, at most 45 (45 when none are set). Others: bill date + the supplier's credit days.
- **Proposals** (the Settle list) are made when the thing happens: receipt (damaged and not returned, job worker pays; excess loss), inspection (rejected or damaged, job worker pays), close by hand (lost, job worker pays). The others are recorded only. One debit note can take several proposals of one job worker. Cancelling the receipt or inspection removes its open proposals, and is refused once a note is raised from one, as it is once a charge is billed.
- **Rejected pieces later:** on the Settle tab a rejected batch can be accepted as B-grade (it then earns the charge, and its proposal is dismissed) or scrapped (to the scrap store; its proposal stays). Rework stays at inspection.
- **Lost write-off value limit:** §8 Q4's default — up to ₹25,000 by anyone with `inventory:approve`; above that, Admin or Super Admin (a setting).
- **Waive a charge:** `purchase:approve`, with a reason, audit-logged.
- **Close the order:** COMPLETED + every charge billed or waived + every proposal decided → CLOSED. With pieces still out: close by hand first (lost) → SHORT_CLOSED → CLOSED.
- **Old challans with no order** have no charges: their bills are ordinary expense bills. The challan row's hand-typed "Book the job worker's bill" goes; bills are booked from charges.
- **Reports:** "Job work bill rate variance" (S6) and "Goods lost at job workers — ITC to review" (R36, Q8). Received-not-billed per job worker on the hub.

### 15.3 As built (12 Dec 2026)

**Migration** `20261213120000_job_work_settle_bill` (adds only; demo applied): `job_work_charges`, `job_work_charge_billings`, `job_work_proposals`, `job_work_bill_requests`; `job_work_return_lines.lostQty/lostReasonId/lostPaidBy`; three `PurchaseNoteReason` values. Live: before the Phase 4 merge.

**Charges** (`services/jobWork/charges.service.ts`): made in `inspect()` for every outcome the job worker earns on, and in `createJobWorkReturn` for good pieces on an order with no inspection; the IN movement carries material value + charge (`partsForValue`), so the passed panels of S1 come in at ₹42.50. A charge records where its pieces went (store, grade) and how much went into stock (`valueAdded`). Rate missing: `rate`/`amount` empty; `rerateOrder` (on the order's rate change, `POST …/orders/:id/amend`) fills it and `addLateValue` adds the value to what is still there (OUT at carried value, IN at that + share, share by share). A changed rate moves only charges no bill has touched (E22). Lump sum: one charge when nothing is out and nothing waits for inspection, spread over the order's pieces as a late rate is — the share of pieces still in stock into their value, the rest to the expense (§15.4).

**Proposals and debit notes** (`services/jobWork/settle.service.ts`): made at receipt (damaged not returned, job worker pays; excess loss), inspection (rejected or damaged, job worker pays) and close by hand (lost, job worker pays). `POST …/orders/settle/raise`: one job worker, one kind, `createOnce` + proposals locked in id order (D11), lines at the frozen amount (D1), GST from `jobWorkDebitNoteGstPct` (refused while blank). Damaged and rejected pieces still with us: OUT at the frozen value (`JOB_WORK_RECOVERY`, grade R — a new `atRate` exception in `recordMovement`), IN at ₹0, same store. Dismiss (`purchase:approve`, reason); a rejected batch to B-grade (earns the charge, proposal dismissed; `inventory:approve`) or to the scrap store (proposal stays). Waive (`purchase:approve`, reason). Close order (`inventory:approve`): nothing out, nothing to inspect, every charge billed or waived, every proposal decided → CLOSED, or SHORT_CLOSED when less went out than planned or anything was lost. The old receipt debit note (challan-line rate) and its window are gone.

**Close by hand** (D2): `lostQty` with a loss reason (one per challan, kind-checked per item), not by the challan's sender; above `jobWorkLostLimit` (a setting, ₹25,000 to start) only someone given **Write off large job work losses** by name (§15.4).

**Bills** (`services/jobWork/bill.service.ts`, `POST …/orders/bills`): lines are charges; quantity ≤ unbilled (bills not cancelled); below the charge's rate needs a reason; above it → `JobWorkBillRequest`, approved by someone else with `purchase:approve` (`…/bills/requests/:id/approve`), booked then with the keyer as creator. Expense head: the process's, else `jobWorkChargesHeadId` (a new "expense head" setting type); must be an Expenses item. SAC: the process's, else 9988; GST from that code in the HSN/SAC master (refused when missing). TDS: the supplier's section when this bill is over the single limit or the year's bills under it (this one included) go over the yearly one; the save message names earlier untaxed bills. Due: micro/small — 15 days, or the supplier's credit days up to 45 with a written agreement — from the earliest pass date; others from their bill + credit days. Booked through `bookBill`; the lines' SAC is set to the process's. A job worker's bill can't be edited (cancel and book again); a cancelled bill bills nothing.

**Screens:** Job Work Out → **Settle & bills** tab; each order's **Settle and bill** section and **Close order**; **Book job worker's bill** window; **Close by hand** window; Settings → Preferences → Job work: Job Work Charges head, GST % on a job work debit note, write-off limit. The challan row's "Book the job worker's bill" and "Charge damage" are replaced by "Settle and bill <job worker>".

**Reports** (Job Work In & Out Reconciliation): **Job work bill rates** (S6) and **Lost at job workers (ITC to review)** (R36, Q8).

**Checks** (`tools/check-job-work-out.ts`, phaseFour): S1 end to end (charges ₹2,565 + ₹54 once, passed at value + ₹4.50, proposals at the frozen value, lost, three debit notes, bill 582 × ₹4.50 + GST from the SAC, MSME 15 days from the pass, the order short-closed), S6 (refused beyond unbilled, deduction needs a reason, above waits, not by the keyer, turned down, approved, shown on the report), E8, E11, E12, E19–E22, D1, D2, D4, D8, D11, rate missing, waive, bill cancel. Its own panel and passed-goods store, so other runs do not move the panel's average.

**Open:** the CA on debit-note GST, ITC on lost goods, and catching up TDS on earlier bills under the yearly limit; §9 F and G stand.

### 15.4 Review of 12 Dec 2026 (owner)

| # | Asked | As built |
|---|---|---|
| 1 | Per-metre charge on metres used; one debit note per job worker and kind; short-closed rule | Agreed, unchanged. |
| 2 | Lump sum: spread like a late rate, not all to expense | Each receipt or inspection of a lump-sum order records its pieces and where they went (a row with nothing to bill); when nothing is out the lump is charged once and spread over them by pieces — the share of those still in stock into their value, the rest expense (`spreadLumpSum`). A lump that waits for its rate is spread when the rate is set. |
| 3 | Write-off limit a setting; above it a named permission, not "admin" | `jobWorkLostLimit` (Settings → Preferences → Job work); above it `inventory.job-work-write-off:approve`, **Write off large job work losses**, an explicit permission (an Inventory-wide grant does not include it). Checked with a role that approves stock without it (refused), then with it (allowed). |
| 4 | The ledger a recovery is credited to, chosen in Settings | `jobWorkRecoveryLedgerId` (a new "ledger" setting type). Raising a job work debit note is refused until it is set; posting a job worker's debit note credits it instead of Purchase Returns (`planPurchaseNote`). Checked by posting in a rolled-back transaction. |
| 5 | TDS catch-up | When a bill takes the year past the section's yearly limit, its TDS = this bill's + the catch-up on the year's earlier bills with none, written in the bill's notes. A bill carries no more TDS than it comes to: the rest is **pending TDS** on the supplier (owner, 12 Dec: not a note) — table `pending_tds` (+ carried, − taken; migration `20261213130000_pending_tds`). Every purchase bill booked for that supplier takes what it has room for (`bookBill`), a payment takes it from what it leaves unpaid on its bill (`recordPayment`; a payment of the whole bill leaves it for the next), each written on the document; cancelling the bill or reversing the payment puts it back (refused when what a bill carried was deducted since). TDS Register → Pending tab. CA list: §9 H. |

## 16. Phase 5: the floor joins (12 Dec 2026)

The owner's instruction (12 Dec): build Phases 5, 6 and 7 in one go, committed locally, no pull request. Phase 5 is on `feat/jwo-5-floor`, on top of Phase 4.

### 16.1 Two calls made without asking (open to correction)

1. **Built now, not after the sticker session's Phase 3.** That session's unmerged work also changes `floor.service.ts`. Phase 5 is built on today's floor code, and the clash is sorted out when either merges, whichever is second.
2. **No approved BOM (R56): a typed value, approved before Send** (owner, 12 Dec 2026, replacing my first call of approving it after the challan went). The value decides the e-way bill (₹1 lakh) and the challan's GST value, so the sender types the value of one piece as it leaves and asks for approval; someone with inventory approval who did not ask approves (or rejects) it; only then can the pieces go. Once approved it stands for every send of that MO line from that step. With neither a BOM nor an approved value the send is refused, saying which is missing.

### 16.2 Floor orders through the shared service (R55)

- `floorOrderFor` (`services/jobWork/floorOrder.service.ts`) replaces the floor's silent `jobWorkOrderFor`. The order still taking pieces for that MO step and unit is reused; otherwise a new one is made: `source FLOOR`, `IN_PROGRESS` and released as it is made (the pieces leave now), the step's process, the MO's sales order, numbered on its MO as before (`MO-2627-0001-JW1`), no inspection (the floor's own count of what comes back is its inspection).
- The unit must be marked **Job worker** (Masters → Suppliers), as for a store order. The floor's unit picker lists job workers only, every page of them.
- **The rate** (`floorTerms`): the rate card first (a line for the unit, the style, or any order of the process); else the MO step's own rate, from its routing; else the process's job-work rate. A card line by the metre or kilo is passed over (the floor counts pieces) and the order's rate source says so. Nothing found: no rate, the charges wait, and the rate is set by **Amend** under Job Work Out (purchase approval, not the order's maker) — which prices the waiting charges.
- The send window no longer takes a rate: it shows the order it joins (or the rate a new one takes, and where from), read from `GET /production/orders/:id/transfer-terms`.
- `OPEN` and `IN_PROGRESS` are read alike everywhere (`FLOOR_LIVE`, `isFloorLive`); the floor's screens still say "Open".

### 16.3 Floor challans carry a value (R56)

- Per piece, frozen on the challan (`process_transfers.valuePerPiece`, with `valueSource` in words): the BOM's material that is in the piece by the step it leaves. A BOM line counts when it names no department (fabric), a department at or before that step on the route, or a department not on the route at all (when it goes on is not known). A line of a later step's department is not in yet. At the base size, one value for the challan. Customer-supplied lines count (it is the goods' value on the challan).
- The BOM is the MO line's own once approved (it stays its BOM if made obsolete later), else the approved one of its style and colour.
- No approved BOM: the value asked for in the send window (`floor_challan_values`, one per MO line and step leaving), approved or rejected there by someone with inventory approval who did not ask (`POST /production/orders/:id/challan-values`, `POST /production/challan-values/:id/approve` and `/reject`). The challan carries the approved value with who typed it and who approved it (`valueTypedById`, `valueApprovedById`); until it is approved the send is refused.
- A rework send-back carries the value the pieces first went out at.

### 16.4 Floor returns make charges and proposals (R57)

- **Passed pieces** (the pieces charged — the accepted ones from fresh work, as before): a `JobWorkCharge`, source `FLOOR_RETURN`, tied to the return (`wipEventId`), at the order's rate (none yet: waits for it). None of it goes into stock value — the floor's pieces are not stock — so it is the MO cost sheet that carries it.
- **Damaged pieces**: a `DAMAGED` proposal on the Settle list, at the value per piece the bundle went out at, for the shirt's item (its sales order line's, else its style's finished good in that colour). Pieces that went out before challans carried a value get no proposal, and the return says so.
- **Failed pieces**: the floor's decide flow, as before.
- A return at another rate is refused: the rate is the order's, and their bill at another rate is booked under Job Work Out → Settle & bills, where a higher one needs approval. "Note their bill" on the floor notes the number; fewer pieces charged there re-make the charge while no bill has it.
- Undoing a return takes its charge and open proposals with it; refused once the charge is billed or a debit note raised.

### 16.5 The hub, and the MO cost sheet

- **Hub (R58):** the Orders tab lists store and floor orders (`?source=ALL` is the default; a filter picks one), a floor order marked **Floor**, its menu leading to the floor ("On the Production Floor"). Its order page shows no lines, challans or receipts (those are the floor's), Amend for the rate and due date, and the Settle section. Settle & bills, debit notes and bills are the shared ones; the floor's job work panel links to the order's Settle list (`?view=settle&order=…`) and shows what is billed.
- **MO cost sheet** (`GET /production/orders/:id/cost-sheet`, MO list → "Cost sheet — BOM against actual", for those who may see purchase costs), §8.1 decision 1: BOM against actual by heading — fabric, trims and other material, each process done outside, in-house work and overheads — with the difference in ₹ and %. Actual = material issued on the MO's requisitions at stock value (less returns) + the floor's job work charges; a store job work charge is never added again (R46). In-house work has no actual in the ERP and shows the BOM only. Customer-supplied BOM lines are on neither side. Flagged: a floor charge for a process the BOM has no labour line for (matched by the process's department or name), a line with no approved BOM, and charges waiting for a rate. Finished goods stay at the BOM cost.

### 16.6 Going live

1. Back up live (read-only), `migrate status`, then `migrate deploy` all three Phase 5 migrations in one window right before the merge (after Phase 4's two). **No floor send to an outside unit from the migration to the deploy.**
2. Merge; the deploy runs.
3. Data step 1, dry run, then `--apply --step-1` (`tools/job-work-backfill.ts`): floor orders `OPEN` (and any `DRAFT` made in the window) → `IN_PROGRESS`, a process for each from its MO step; two live orders for one step and unit are listed for a person. On demo (12 Dec): one floor order, `OPEN`.
4. Mark the floor's outside units **Job worker**; put the floor's rates on the rate card (or leave them on the routings).

### 16.7 Checks

- `tools/check-production-floor.ts`: 114 (was 91). New: S9 — the washer's order made by the shared rules with the rate from the card; a send refused with no BOM and no value, and while the value asked for waits; the asker refused as approver; approved by another, the challan goes carrying it; the 190 passed a ₹1,140 charge with nothing into stock; the 4 damaged a ₹600 proposal at the challan value for the shirt; a return at another rate refused; rework carries the first value and is not charged; fewer pieces on their bill re-make the charge, another rate refused; their bill booked from the charge (₹1,140); a billed return cannot be undone; once that bill is cancelled the charge is re-made (a cancelled bill's hold on a charge is dropped first — this also fixes Phase 4's undo of a receipt or inspection whose bill was cancelled); embroidery's challan valued from the BOM at ₹128 (fabric, stitching's and washing's trims, the off-route one, not embroidery's); an unbilled return undone takes its charge; the cost sheet's fabric and trims, washing's ₹1,140 flagged with no BOM line, then ₹1,000 against ₹1,140 (+14%) once it has one; a customer's fabric cut on their direct job-work MO and refused on their direct MO that is not job work.
- `tools/check-job-work-out.ts`: 342 — the orders list now shows the floor's by default (R58), marked and linked; `source=STORE` leaves them out.
- The check's two stage-sheet reads now ask for its own MO only: the shared demo holds other sessions' orders with event types this branch does not know (sticker tracking's unmerged `REGROUP`).

## 17. Phase 6: reports, alerts, ITC-04 and statements (12 Dec 2026)

On `feat/jwo-6-reports`, on top of Phase 5. No migration: the settings live in the preferences, the alerts in the existing `notifications` table.

### 17.1 Calls made without asking (open to correction)

1. **The ITC-04 re-map is built before the CA confirms it** (D3, Q9). Table 5B reads as the form does — received back from a job worker other than the one first sent to — and says on its face that the CA confirms the mapping before the first filing. Until then nothing is filed from it.
2. **5B's original challan** is found by walking the onward challans back to ours (three job workers deep; deeper is named, marked "check the original challan"). A receipt drawn from two original challans is split between them by what each sent on.
3. **ITC-04's filing frequency has no default** (owner, 12 Dec 2026): a setting, "ITC-04 is filed" — half-yearly (turnover above ₹5 crore last year) or yearly, starting at "Not set" (Q10). Until it is set, the ITC-04 report asks for it (`ITC04_FREQUENCY_NOT_SET`) and runs nothing; then its period follows it, and any period can still be picked. The working list "Sent on between job workers" still runs, by the half-year when it is not set.
4. **Alerts are worked out when asked and sent once a day by a Vercel Cron** (owner, 12 Dec 2026: the API runs on Vercel, #159–#161; no timer in the API). `apps/api/vercel.json` calls `GET /api/cron/job-work-alerts` daily at 03:00 UTC (08:30 IST); the route answers only to `Authorization: Bearer <CRON_SECRET>` (set `CRON_SECRET` on the API's Vercel project; without it the route refuses) and sends each alert once a day per person to the **Store Manager** and **Production Manager** roles. `POST /api/inventory/job-work/orders/alerts/notify` stays for sending them by hand (inventory approval). The hub shows the same alerts above its tabs, each a link to its report.
5. **Floor figures**: a Production Floor order has no lines, so its R17 figures are the order's, in pieces: sent = fresh and rework out, pending = what the unit holds on the floor's ledger, received = passed and failed back.

### 17.2 As built

- **R17** (`figures.ts` → `lineFigures`, pure): sent, settled (used + unworked + process loss + damaged-not-returned + lost + sent onward), pending, received, passed (received when there is no inspection), rework out, rejected, damaged, process loss, unworked, lost, sent onward, billable (charges not waived), billed, days out (oldest open challan), return-by (earliest open GST date). `lineFigures.service.ts` gathers the facts once: `challanLineFigures`, `orderLineFigures`, `floorOrderFigures`. `GET /api/inventory/job-work/orders/:id/figures` serves them.
- **Settings (D13)**, Settings → Preferences → Job work: ageing bands (30 / 60 / 90), GST warning days (60), ITC-04 is filed (not set until the CA says), inspection wait for an alert (3 days), unbilled days for an alert (30). `services/jobWork/thresholds.ts` reads them; `GET …/orders/thresholds` hands them to the hub. The Job Work Material report and the hub dashboard no longer hard-code 60 days or 15/30/60.
- **ITC-04 (D3, R50)**: Table 4 leaves out onward challans and gives the floor's challans their value per piece (R56; a challan from before Phase 5 is marked "value to fill"). Every table asks for the filing frequency until it is set. Table 5A is back from the job worker first sent to (store receipts on our own challans, and the floor's returns). **Table 5B is new**: receipts on onward challans, against the original challan. Losses and wastes are process loss + damaged + lost. The old 5B list is the working report **Sent on between job workers** (old links land there).
- **Reports**, as tabs of **Job Work In & Out Reconciliation** (Reports → Inventory, so Inventory keeps its nine reports): At job workers (the Job Work Material report, now with the order, lost, and the floor's value), Orders pending and overdue, GST return-by register, Deemed supply (R52, for the accountant — no tax raised), Process loss vs norm (by job worker, process, month, unit), Job worker performance (turnaround, first-pass yield, rejection, damage, loss, on time), Charges (accrued, billed, received-not-billed, paid, outstanding, waiting for a rate), MSME payments due, Sent on between job workers, Bill rates, Lost (ITC to review), beside the Job Work In tabs.
- **Alerts** (`alerts.service.ts`): due tomorrow, overdue, out past each ageing band, near (or past) the GST return-by date, inspection waiting, received and not billed, MSME payment due within 3 days.
- **Job worker statement**: lost per line and per item; the Production Floor's orders at the job worker (sent, passed, failed, damaged, still with them, value); Excel gains a Production Floor sheet.

### 17.3 Checks

`tools/check-job-work-out.ts` gains Phase 6: R17 pure cases; S2 end to end (400 to Unit A, 400 on to Unit B, 398 + 2 back — in Table 5B against Unit A's challan, not in 5A; the onward challan not in Table 4; on the Sent-on list); the figures route for both orders; Stock at job workers, Orders pending and overdue, GST register and Table 5A agreeing with R17 on the same line; Process loss, Performance, Deemed supply, Charges and MSME due running; the GST warning moved to 365 days in Settings turning the line "near" in both reports; the overdue alert, and the notifications reaching each manager once a day.

## 18. Phase 7 (optional): scrap from process loss, and ITC-04 Table 5C (12 Dec 2026)

On `feat/jwo-7-scrap-5c`, on top of Phase 6. Migration `20261214130000_job_work_scrap` (a new table and enum; nothing existing changed). Applied on demo.

### 18.1 As built

- **What became of a receipt line's process loss** (R51, section 143(5)), recorded after the receipt, on the order page → **Scrap from process loss** (`job_work_scrap`, `services/jobWork/scrap.service.ts`):
  - **Came back as scrap**: into a scrap store, as a scrap item picked by the clerk (fabric waste, say) and how much of it, **at nothing** — the loss is already counted, so it carries no value. My call: not as the goods themselves, since stock is kept at average cost and scrap at ₹0 would pull down the value of rejected stock already in the scrap store.
  - **Sold at the unit by the job worker**: only a registered one, who pays the tax on their own invoice (refused for an unregistered job worker: it goes on our invoice).
  - **Sold from the unit on our own invoice**: its number, date and taxable value — **ITC-04 Table 5C**, "supplied from the premises of the job worker".
  - Never more than the line's process loss; a customer's material is theirs, settled with them, not here. Taking an entry back moves scrap out of the scrap store again (refused once it has been used).
- **ITC-04 Table 5C** (`itc04-supplied`, the fourth tab of GST ITC-04): our sales from a job worker's premises in the period, against the original challan, with the job worker's GSTIN or state. The job worker's own sales are theirs to declare and are not in it. The CA confirms 5C before the first filing.
- Routes: `POST /api/inventory/job-work/orders/scrap`, `POST …/orders/scrap/:id/cancel`, `GET …/orders/:id/scrap`.

### 18.2 Checks

`tools/check-job-work-out.ts` gains Phase 7: 20 panels to Unit B, 17 back with 3 process loss; selling at the unit refused while Unit B is unregistered; 1 back as 0.5 of scrap into the scrap store at nothing; our sale refused without an invoice, then 1 sold on our invoice; 0.5 sold by the (registered) job worker; 1 more refused (only 0.5 left); Table 5C shows our sale with its value against the original challan, and not the job worker's; the order lists the line with three entries; taking back the scrap moves it out of the scrap store and frees the loss.

## 19. Stores made when first needed (owner, 14 Dec 2026)

Owner: "can't we work without creating stores". Nobody creates a job worker's store or the scrap store by hand any more; both are made the first time they are needed, by `services/jobWork/stores.ts`, inside the save that needs them (with an audit row saying why), so a save that fails makes no store:

- **A job worker's store**, "<their name> (job work)": made when a supplier is saved with **Job worker** ticked (supplier `afterSave`; a store that cannot be made then is made on the first send, so the supplier save never fails for it), and on their first Send out when they still have none (`unitStoreFor`; it was `NO_UNIT_STORE`). The supplier row is held first, so two sends at once make one store. **Create store** on the supplier form and in Send out stays, to set the distance first.
- **The scrap store**, "Scrap Store": made with the first damaged pieces at inspection, the first rejected batch scrapped on Settle & bills, or the first scrap back from a job worker, when no active scrap store exists (it was `NO_SCRAP_STORE`). One lock for the install, so two at once make one store.

Both are ordinary stores afterwards: renamed, or given a distance, in Masters → Warehouses. Checks: `tools/check-job-work-out.ts` sends to a job worker with no store (store made, challan goes there, audit row), ticks Job worker on a supplier (store made once; Create store then says HAS_STORE), and inspects damaged pieces with every scrap store switched off inside a rolled-back transaction ("Scrap Store" made, the 2 pieces held in it).

## 20. Job work starts with Send out (owner, 15 Dec 2026)

Owner: three ways to start job work confused users; then "remove plan order option, it's making it complicated". Now:

- **Production goods:** the Production Floor sends a stage to an outside unit, and its order is made automatically (§16, unchanged).
- **Everything else: Send out.** Its order box starts on "New order, made with this challan" (what was the Quick order, R1), so the order is made with the challan; an open order of that job worker can still be picked to send more on it.
- **No planning an order first:** the Create order / Plan an order button is gone, and the Drafts tile with it. `POST /api/inventory/job-work/orders` stays (the check tools use it); a draft made before this can still be changed and released from its order page.
- **A process that makes something else** (jobWorkMode CONVERTS, fabric into cut sets) needs what comes back, which only a planned order carried: Send out refuses it with "Send out does not handle yet. Ask your ERP administrator." Live had no such process on 15 Dec 2026.
- **Send out shows our challan number** before saving: a read-only Challan No. box (`GET /inventory/job-work/next-number`, the read-only preview Sales Orders use); the number is still given on save.
- **The Orders tab is laid out as Job Work In:** the same filter bar (search, dates and period, Status / Job worker / Process / Store or floor), three tiles (Orders, At job worker, Past due date), one row per order with Planned, Sent, Received and Still out by unit, and "What goes out" line by line when opened (R17 figures).

## 21. Job workers listed by the process they do (owner, 15 Dec 2026)

Owner's review asked for a Job Worker Master, selectable by the processes each one handles. Job workers stay suppliers with **Job worker** ticked (Masters → Suppliers); the processes they handle are already on the rate card (Masters → Job Work Rates), so no new master is made:

- `GET /api/inventory/job-work/orders/worker-processes`: one row per job worker and process with a rate card line in force today (active, from ≤ today ≤ to, the process active). A line for any job worker names nobody and is not listed. Job Work or Production view is enough (floor users read it); the rate shows only to those who see purchase money, and only when the card has one rate for the pair (`varies` when it has one per style or item category).
- **Send out:** each job worker in the list shows the processes on their card; once one is picked, the Process list shows their processes first ("<name> does", with the agreed rate), then "Other processes".
- **Production Floor, Send on to an outside unit:** job workers with a card for the next step's process come first, with their rate, then the units set up for that department, then "Other job workers".

Nothing is refused: the order is only a help, and anyone can still be picked. Checks: `tools/check-job-work-out.ts` (Unit A listed for Embroidery at its ₹4.50; the any-job-worker line lists nobody; a clerk with no purchase access sees the pair without the rate).

## 22. Settle & bills, one list at a time (owner, 15 Dec 2026)

Owner: the lists one below another read as one table; "Loss above allowance" was not understood; order and receipt numbers were in one cell. Now, on the hub and on each order's page:

- **A toggle** with each list's count and amount: **The job worker pays for** · **Received, not billed** · **Bills to approve** (hub) · **Settled** (an order's page). One list shows at a time, each with its heading, what it is for, "What to do", its own search and filters, a total of the rows shown, and 50 rows a page.
- **Plain words:** "Loss above allowance" is now **Extra wastage**; a legend under the heading says what Damaged, Rejected, Lost and Extra wastage mean. An extra-wastage row says why: "Wasted 5 pcs, allowed 1 (1%)" (`settleView` now sends each proposal's `unit` and `loss {wasted, allowed, pct}`, read-only).
- **Separate columns:** Order No and Receipt No (and Inspection No on Received, not billed); the challan is in the receipt's tooltip.
- **Ticking for a debit note:** once a row is ticked, rows of another job worker or kind are dimmed and cannot be ticked; a bar shows what is ticked and its amount. B-grade, Scrap, Dismiss, Book bill and Waive are in each row's menu.
- The hub's Challans filter bar no longer shows under Orders and Settle & bills (it is for Challans and the Dashboard).

Nothing is worked out on the screen: every amount, debit note and bill is as before.

## 23. Material balance, and one MO's material going out two ways (owner, 15 Dec 2026)

Owner's garment job-work review, steps A and F (no migration).

**A. Material balance per order line** (`figures.ts` `lineFigures`, from `lineFigures.service.ts`; on each store order's page, `MaterialBalance.tsx`, from `GET …/orders/:id/figures`). Two rows, each adding up, each with a tick:

- **Where everything sent is now**, in the unit sent: Sent (= sent first time + sent again for rework) = Used + Returned unused + Process loss + Damaged there, not returned + Lost + Sent on to another job worker + Still with job worker. *Used* is the input worked on and back: the same item counts what came back (received + rejected at receipt), a conversion what its receipt settled less the rest (unused, loss, damaged there in input units, lost).
- **What came back**, in the unit it came back in: Received = Passed + B-grade + Rework + Rejected + Damaged at inspection + To inspect.
- The two damages are kept apart: `damagedThere` (spoiled at the job worker, never came back, in input units) and `damagedAtInspection` (came back, found damaged). `damaged` (the two added) is gone; the Production Floor's damaged-or-lost on its vendor statement is `damagedThere`.
- **Short** = their challan − our count, summed over receipts; not a bucket of its own: those pieces are still with the job worker, and the note inside *Still with job worker* says how many (`short`, and `excess` the other way).
- `sentAddsUp` / `backAddsUp`: false means the line's records disagree; the screen shows "Check", never a smoothed figure. Checks: six cases by hand (inspected with part sent on; rework sent again; a conversion with unused back, damage and a short challan; closed by hand; part inspected; a receipt that does not account for what it settled — caught), and every store order line of the database (2,355 on the demo, all adding up).
- Floor orders keep their own figures (they have no lines); the balance is for store orders.

**F. One MO, two ways out.** An MO's material can be issued to its departments on a requisition or sent to a job worker on Send out; the same item going both ways is sent twice. `GET /inventory/job-work/mo-material?moId=&itemIds=` lists, per item, the requisitions that issued it to the MO and the challans (not rework challans, the same pieces again) that sent it for the MO. Send out (a new order for an MO, or an MO's order) warns of the requisitions; the requisition's issue (its window, and the bulk issue) warns of the challans. A warning only: nothing is refused. Checks: an issued requisition named, a challan named, nothing for an item that went neither way.

## 24. Step B design: the same sticker comes back (owner, 15–16 Dec 2026) — APPROVED 16 Dec 2026, BUILT 16 Dec 2026 (local, demo only)

**Today.**
- Send out keeps a roll's or box's sticker: it moves to the job worker's store, and a part sent gets a child sticker (`cutOffForMove`).
- Since 16 Dec the challan also prints the sticker that actually went, beside the roll's own barcode (fixed on its own, before B).
- Receive back loses the sticker:
  - The OUT from the job worker's store takes stickers down oldest first (`keepStickersInStep`), not the ones that came back.
  - What comes in gets new stickers (`autoStickers`).
  - Trace breaks at the job worker.
- Inspection (`shiftStickers`) also picks the oldest, and does not look at the owner, so it can regrade a customer's roll.
- `afterChallanRollsReturned` / `undoChallanRollsReturned` (custody.service) exist, but nothing calls them (only `tools/check-challan-rolls.ts`).

**The anchor.**
- The challan line is the stock: its quantity, value, GST and ITC-04.
- A sticker only says *which* of that quantity a roll is.
- Nothing here changes stock quantity or value. A receipt by sticker writes the same ledger as the same receipt by quantity. Only which sticker is where changes.

**The balance rule**, for lines sent with stickers only (others are quantity-only, B7):

> **Still with job worker = quantity on the line's stickers still at the job worker + short held with no sticker.**

- It is checked on every receipt, cancel and close.
- A difference is a fault, shown on the screen and in the check tool, never closed quietly.
- *Short held* is what a whole roll came back short by, when the clerk calls it short (B2). It stays counted as still with the job worker until it comes back, is written off, or the order is closed by hand. It is held on the existing hand-over record (`PackageHandover.shortQty`, unsettled).

### What the clerk does on Receive back

Under each line that went out on stickers, Receive back lists that line's stickers still at the job worker:
- **Sticker** · **Lot** · **Sent** · **Still there**
- **Back** (measured quantity), and **As**: *Processed* / *Unused* / *Made into*
- **Process loss** · **Damaged there** (each with a reason)

Scanning a sticker fills its row.

Below the list is **Received by count**, for what came back that cannot be scanned (B11).

The line's quantities (received, unworked, process loss, damaged there) are the sums of its rows and cannot be typed apart.

**B1. The three cases.**
- **Processed, same item:** the same sticker comes back to the store picked, at the quantity measured. It is grade **Q** when the order is inspected, else **A**, and it earns the charge as today.
- **Unused:** the same sticker comes back usable: grade A, no inspection, no job work charge. It counts as *Returned unused* in the balance.
  - This is allowed on same-item orders too. `UNWORKED_SAME_ITEM` goes, in `figures.ts` and its copy in the web's `settle.ts`: on the same item, settled = received + unworked + loss + damaged there.
  - ITC-04 already counts unworked as returned.
- **Made into another item:** what comes back gets a **new** sticker, linked straight to the roll it was made from: a `TraceLink` PACKAGE → PACKAGE, event `JOB_WORK_BACK`, with the quantity used. The used part of the roll gets a CONSUMED move.

**B2. A roll back measuring less than its sticker: "Is the whole roll back?"**
- **Yes:** the sticker comes back with the measured quantity. The clerk says what the difference is:
  - **process loss**, with its reason (the excess-loss rule applies as today);
  - or **short**, held against the job worker with no sticker, which is in the balance rule.

  Nothing is called loss or short by itself: the clerk picks.
- **No:** the part that comes back is cut off as a **child sticker** (`cutOffForMove` in the job worker's store, then moved), as one of the B1 cases. The rest stays at the job worker on the original sticker. It is still with them, not short.

**B3. `afterChallanRollsReturned` is extended, not replaced.**
- Each roll takes:
  - `{ packageId, as: PROCESSED | UNUSED | MADE_INTO, backQty, wholeRoll, shortQty, lossQty + reason, damagedQty + reason, toWarehouseId, grade }`;
  - and an option **`restStays`**.
- Without that option it keeps today's behaviour (the rest within tolerance is settled, beyond it held as short), so `tools/check-challan-rolls.ts` passes unchanged.
- **New checks:**
  - the sticker is at this job worker, on this receipt's challans (B11-3);
  - same item and same owner (ownership + owner customer + brand share) as the line;
  - the store picked is one of ours.
- It sets the grade and closes the outward hand-over for what came back. It writes a RETURNED move with reference `JOB_WORK_RETURN` (processed) or `JOB_WORK_RETURN_UNUSED` (unused). These are reference strings, not a new type.

**B4. Stock follows the picked stickers.**
- For a by-sticker line, `createJobWorkReturn` moves the ledger with `stickers: 'caller'`, both the OUT from the job worker's store and the IN to ours. The custody code moves exactly the stickers picked, or closed by count (B11), so `keepStickersInStep` takes nothing oldest first.
- New stickers (Made into, and Received by count) are made for exactly the rolls the clerk typed (B11-5). `autoStickers` is called with `InwardQuery.lines` only for quantity-only lines. So a roll that kept its own sticker is never labelled twice, and loose stock already in the store is never labelled as this receipt's.

**B5. Inspection and Send back for rework work by sticker** (also for goods received by count, on their new stickers).
- Inspection lists the receipt's Q stickers. Each row has an outcome (Passed / Rework / Rejected / Damaged / B-grade) and a quantity, whole by default. *Split* adds a second outcome for the same sticker, cut off as a child.
- The line's quantities are the sums.
- `shiftStickers` takes the **package ids** picked, and always filters by ownership, owner customer and brand share. Called without ids (quantity-only goods), it still filters by owner.
- Send back for rework lists the held stickers and sends those.

**B6. Cancelling a receipt** calls `undoChallanRollsReturned`, extended to:
- reopen every sticker the receipt returned or closed (by scan or by count);
- void a child cut on it, and put its quantity back on the original;
- put grades back;
- withdraw the stickers it made;
- release the short it held;
- reverse its moves and TraceLinks.

It still refuses when a sticker has moved since (`ROLL_MOVED_SINCE`). Cancelling an inspection puts each sticker back to Q, by id.

**B7.** Goods that went out without stickers: unchanged, quantity-only.

**B8. Database.**
- Per sticker, the package moves already hold what happened on each receipt:
  - reference = the receipt;
  - signed quantity;
  - `relatedPackageId` = the original of a child;
  - `lossReasonId`;
  - the grade on the package.
- `JobWorkChallanRoll` ties a sticker to its challan line, lot and customer receipt.
- New stickers are tied to their challan line (or lines) by `TraceLink` DOCUMENT → PACKAGE, with the quantity.
- Short held is on the existing hand-over.
- **One addition**, so *received by count* is a real figure and not a note (B11-7): two columns on `job_work_return_lines`:
  - `byCountQty` (decimal, default 0);
  - `byCountReason` (a new enum `JobWorkByCountReason`: `TORN_OR_MISSING`, `REROLLED_OR_JOINED`, `CANT_TELL`; null when nothing was by count).
- **One additive migration.** It runs on the demo only. Live only after "APPROVED FOR LIVE", and before that PR merges.
- **Check:** for every by-sticker receipt line, received = Σ its processed RETURNED moves + Σ new stickers made by count. Likewise unworked, process loss and damaged = Σ their moves.

**B9. Trace, one sticker end to end.**
- `packageTrace` words job-work moves by their reference:
  - *Sent to <job worker> on JW-…*
  - *Back from <job worker> on JWR-…* (processed, or unused)
  - *Inspected on JWQ-…: passed / rejected / B-grade*
  - *Sent again for rework on JW-…*
  - *Used at <job worker>* (CONSUMED on a job-work receipt, not "Laid on a lay")
  - *Closed by count on JWR-…* (with the reason)
- It also reads the TraceLinks, so:
  - a new sticker says *Made from PK-…* (Made into) or *Came back by count on JW-… line 1* (by count);
  - the roll says *Made into PK-…*.

### B11. When a sticker can't be read

1. **The balance rule** above holds after every case below.

2. **Received by count, roll not known.**
   - The clerk types how many rolls came back and the metres of each (B11-5). One new sticker is made per roll, linked to the challan line (DOCUMENT → PACKAGE), not to one old roll.
   - The line's open old stickers are closed for the same quantity, oldest first, **only within the same challan line, lot and customer receipt** (the lot and customer receipt are on `JobWorkChallanRoll`).
   - When the line has more than one lot, the clerk picks the lot, or **Lot not known**. Lot not known closes within the line across its lots, and the new stickers carry no lot.
   - A sticker partly closed is cut: the closed part is a child, and the rest stays open on the original.
   - When no sticker is open, by count settles short held instead.
   - **A sticker closed by count is scanned later:** it is reopened, and another open sticker of the same line (same lot and customer receipt when they are known) is closed in its place. The quantity doesn't change.
   - If none is open, the scan stops with the fault named. Nothing is closed or reopened.
   - The same applies when a code was reprinted for the wrong roll and the real roll turns up.

3. **A scan from another challan.**
   - **Same job worker:** the sticker is put on its own challan line in this receipt (Receive back already makes one receipt per challan under one JWB number), and the screen says so: *"PK-… is on JW-…, not JW-…; taken on its own challan."*
   - **Different job worker:** refused, naming the challan and the job worker.
   - **By count**, when the item is open on more than one challan of this job worker: the clerk picks the challan.

4. **Swapped stickers.**
   - The scan warns, without blocking, when the measured metres are further from the sticker's than the process's allowed loss %, or the lot or design differ.
   - After the clerk corrects it to the right sticker:
     - that sticker is reprinted;
     - the sticker scanned by mistake is flagged *"its label is on another roll — reprint when it comes back"*; it stays at the job worker, unchanged.
   - **A swap between alike rolls** (same lot, design and near the same metres) **cannot be detected**. It doesn't affect stock: quantity and value are the line's either way.

5. **Re-rolled, cut or joined at the job worker.**
   - The clerk types the metres of each new roll; they must add up to the quantity received. One sticker is made per roll. Today `autoStickers` makes them by the item's pack size or one per lot, so B makes them per roll typed, at those quantities.
   - **A roll joined from two challan lines** (or two challans of the same job worker) links to both, with its quantity split as the clerk says. Each challan's receipt takes its part.

6. **Closing leftover stickers when a line is settled.**
   - A line is settled when nothing is still with the job worker. Its stickers still open are closed with **what happened**: used, process loss, damaged there, or lost (with its reason), as the settling receipt or close by hand recorded it. They are not always closed as "used".
   - **If every roll of the line was scanned and a sticker is still open,** that is a fault. The receipt names the sticker and cannot be saved until the clerk:
     - scans it;
     - receives it by count;
     - or records it as process loss, damaged or lost.

7. **Received by count needs a reason:** *torn or missing*, *re-rolled or joined*, or *can't tell which*.
   - It is stored as real fields (B8), one reason per receipt line. When several apply, the first in this order wins: re-rolled or joined, then torn or missing, then can't tell.
   - **Report:** % received by count per job worker and per process (by-count quantity ÷ received), a tab of the Job Work In & Out Reconciliation report.

8. Inspection and rework of goods received by count use their new stickers (B5).

9. Cancelling the receipt reopens every sticker it closed, and withdraws the new ones it made (B6).

**B10. Checks** (`tools/check-job-work-out.ts`, phase B).

Each case is run on a by-sticker challan and on a twin challan received by quantity alone. After each one:
- the balance rule holds;
- stock quantity and value are the same as the twin's;
- cancelling the receipt puts every sticker back where it was.

The cases:
1. 3 rolls out, the newest back first: that sticker back, the other two still there.
2. A whole roll back short, once as process loss and once as short (held, in the balance).
3. Half a roll back: the child is back, the original is at the job worker with the rest, not short.
4. Two rolls inspected: one passed (grade A), one rejected (grade R), each on its own sticker.
5. An unused roll back on a same-item order: the same sticker, grade A, no charge.
6. A box of buttons partly used: the used part is consumed, the rest back unused on a child, the box empty.
7. A customer's roll beside ours (same item, same job worker): ours back and inspected, theirs untouched.
8. A roll closed by count, then scanned later: it is reopened and another is closed; with none open, the fault is shown.
9. A wrong reprint put right.
10. Two lots on one line: by count closes only the lot picked; *Lot not known* closes across the line.
11. A scan from another challan of the same job worker: taken on its own challan. Another job worker's: refused.
12. 5 rolls back as 3 (re-rolled): 3 new stickers at the metres typed, and the 5 old ones closed.
13. A roll joined from two challans: one sticker, linked to both, with the quantity split.
14. A line written off as lost by close by hand: its open stickers closed as lost, with the reason.
15. A line settled with every roll scanned but a sticker still open: the receipt is refused, naming it.
16. Swapped stickers: the warning fires, the correction reprints, and the other sticker is flagged.

Plus `tools/check-challan-rolls.ts` unchanged and passing, and the B8 check on every by-sticker line of the database.

**Database impact:** one additive migration, two columns on `job_work_return_lines` and one new enum. Everything else uses existing tables.

### B12. Five more points (owner, 16 Dec 2026), approved with the build

1. **Sent on to another job worker.** The balance rule is checked on onward challans, on their cancel, and on Send back for rework.
   - Today `createJobWorkChallan` fills the parent challan lines in turn (take = min(out, need)). So 60 m picked from JW-1 and 60 m from JW-2 can settle 120 m on JW-1 and none on JW-2.
   - Each parent line is now settled **by the rolls picked from it**, and the material value and GST base date follow the same split.
   - A parent line with stickers needs its rolls picked, or is sent on **by count with a reason**.
2. **Short with no sticker** stays with the job worker: it keeps its GST date, and keeps the order open. It is cleared by:
   - a later receipt (by count);
   - process loss, with a reason;
   - or **Write off as lost**.

   Clearing it never touches another roll's sticker.
3. **A torn sticker, roll known:** picked from the list and reprinted. It counts as *picked, not scanned* (the hand-over's `scanned` = false). It is **not** in the by-count %.
4. **By-count reason:** the two columns stay. The clerk picks one reason for the line; there is no fixed order (replaces B11-7's order).
5. **A receipt refused because a sticker is still open** offers three ways out:
   - *it came back too* (add it);
   - *it is still there* (correct the quantity received);
   - or *used / process loss / lost*.

Extra checks:
- rolls from two challans sent on together, then cancelled;
- a stickered line sent on with no rolls picked;
- a short cleared each of the three ways;
- a torn sticker picked from the list is not in the by-count %.

### B13. As built (16 Dec 2026)

Branch `feat/job-work-stickers-back`, stacked on `fix/job-work-out-readable` (A + F). Committed locally only: no push, no PR, nothing on live.

**Migration:** `20261216170000_job_work_by_count` — the enum `JobWorkByCountReason` and two columns on `job_work_return_lines` (`byCountQty`, `byCountReason`). Applied to the demo (`lderp_demo`) with `migrate deploy`. Live waits for "APPROVED FOR LIVE", and runs before the PR merges.

**Server.** `services/jobWork/rollsBack.service.ts` plans and carries out a receipt by sticker (B1–B12): each roll to its own challan line, the balance rule checked before and after every receipt, cancel, close by hand, onward challan and its cancel. A receipt refused with `STICKER_STILL_OPEN` sends the stickers in `data`, for the screen's three ways out. A roll picked from the list says "reprint its sticker" in the saved message.

**Screens.**
- Receive back: a line that went on stickers shows the sticker table (Sticker · Lot · Sent · Still There · Back · As · Process Loss · Damaged There · Whole Roll · Short), a scan box over all lines, Pick from the list for a torn label, By count (reason, lot, challan, rolls, a roll joined from two challans split between them, loss), Short held (process loss or write off as lost), and Made into for a process that makes something else. The swapped-sticker warning offers "Not this roll". After saving, picked rolls are offered for reprint (`/print/packages?ids=`).
- Inspection: "Say which sticker" gives each sticker its outcome; the line's figures follow.
- Send back for rework: the stickers held for rework, ticked.
- Send out from a job worker: a line with no rolls picked asks for the by-count reason once the server asks.
- Track & Trace words job-work moves by their document, greyed once cancelled; "Made from", "Made into", "Came back by count on".
- Job Work In & Out Reconciliation: a "Received by count" tab (per job worker, process and unit).

**Fixes the checks found** (all in this branch):
- a receipt cancel re-opened the new stickers it had just withdrawn, so the stock came off older stickers in the store;
- a receipt could not be cancelled once a later receipt, inspection or challan on its rolls had been cancelled;
- a rework challan cancelled put its rolls back as usable, not to inspect;
- a swapped roll going back to the job worker took the wrong grade.

**Found clicking through the screens (16 Dec), fixed:**
- a roll sent again for rework was counted as out on both the first challan and the rework challan (and its short on both); a sticker is now out on the latest challan that sent it, a short on the challan whose receipt held it;
- sent on by count from a line with a short held and no sticker left was refused by the balance rule; the short now goes on with it;
- Track & Trace's "Back from" step showed the change on the sticker, not what came back;
- Receive back now brings the scanned roll's line into view.

**Rebased on main #184** (16 Dec). The migration was renamed `20261216170000_job_work_by_count` (same timestamp as #183's `20261216130000_mo_cancel_bin`); a fresh database builds from zero with `migrate deploy`.

**Checks.** `tools/check-job-work-rolls-back.ts` (154, run on its own or as phase B of `tools/check-job-work-out.ts`, 561 in all with phases 1–7): the 16 cases of B10 and the extra checks of B12, each against a twin received by quantity alone, the balance rule and B8 after each, every receipt cancelled after; two older rolls of the same cloth in the store that no case may touch; B8 on every by-sticker line of the database. `tools/check-challan-rolls.ts` unchanged, 29 passing.

**Changed behaviour to know.** A rework challan carries the stickers held for rework, so it comes back by sticker too: Receive back refuses it by quantity alone (`STICKERS_EXPECTED`). Phase 4 of `check-job-work-out.ts` was changed to match.

**Left for later.** A process that makes something else has one case in the checks (6, a box partly made into panels); by count on such an order has none yet. The screens are type-checked and compile; the owner has not yet clicked through them (try-out on the demo: JW-2627-5011, rolls PK-7821, PK-7822, PK-7823 with ZZTEST JW Unit A).


## 25. Audit fixes (owner, 23 Dec 2026)

The owner asked for Job Work Out to be checked against how garment job work is usually run — embroidery and washing, piece-wise, with roll-wise and bundle-wise sends — and then: "fix all, but don't make the process and the UI complex". Every fix below is a rule on the server or one box that shows only when it is needed. No new screen, no new step.

**Migrations** (additive only): `20261223100000_job_work_audit_fixes` (rate basis `PER_1000_STITCHES`; `job_work_order_lines.stitchesPerPiece`; `job_work_return_lines.rejectReasonId`, `rejectPaidBy`, `weightKg`; `process_transfers` transporter, LR, e-way bill and its check, `expectedBackOn`) and `20261223100100_job_work_order_stitches` (`job_work_orders.stitchesPerPiece`).

### 25.1 Counts and money

- **Rework is held per receipt line**, matched by order line, item and size: two sizes of one style on one receipt each go back on their own (it was matched by item, so the second size read "0 held"). Rework stickers and stock rates go on the challan line of their own size.
- **Rejected on Receive back**: on an order with no inspection, a Rejected box (under More) with a loss reason. Rejected pieces come in apart (grade R); where the job worker pays, a REJECTED proposal and no charge; where we pay, they earn the charge, as at inspection. An inspected order still rejects at inspection.
- **Pieces have no loss allowance unless one is set**: with none on the rate card or the process, an order of whole-number items takes 0%, not the 1% default — a missing piece shows as excess loss and goes on the Settle list.
- **Washing by the kg**: on a per-kg order whose pieces are not counted in kg, Receive back (and the floor's return and wash-lot close) asks one Weight box; the charge is pieces × what one piece weighed.
- **Embroidery per 1,000 stitches**: a new rate basis. Send out (and the floor's send) asks one "Stitches per piece" box when the rate is per 1,000 stitches; the charge is pieces × stitches ÷ 1,000. Kept on the order (a store order line's own count wins). Rate card and process forms offer it.
- **A customer's goods** damaged, rejected, lost or lost in excess at a job worker are charged to the job worker at the value their challan carried (rule 55); their stock stays at ₹0 and a debit note never touches it. Close by hand counts that value against the write-off limit.
- **Rolls back with different damage reasons** charge each roll's damage (and each short lost) by its own reason's "who pays".
- **Cancelling or deleting a job worker's debit note** puts its proposals back on the Settle list and the value it took back into the pieces (`afterJobWorkNoteCancelled`); refused when those pieces are gone.
- **Damage not charged** (pending report, challans list) is the damage the job worker pays for that is not on a live debit note.
- **A rate change takes a "From" date** in the amend window when the order had a rate: earlier unbilled charges keep the old rate. A rate set late still prices every waiting charge. Charges are re-priced on the quantity they were charged at.
- **TDS catch-up** counts only bills of the job worker's own section (or expense bills), never their goods bills.
- **A lump sum** charged when the order completed goes when a receipt or inspection is cancelled and the order is open again (refused once billed).
- **Closing an order** also waits for pieces held for rework.

### 25.2 Checks at Send out and Receive back

- The job worker must be marked as one; the store goods leave from must be in use; the MO must not be closed, cancelled or on hold (also for an order made earlier); the due-back date is not before the challan date (the date box has a minimum).
- Every Send out makes its own order, so the order's plan never stops anything: **the MO is the ceiling** — garments (semi-finished and finished) sent for one process across all its orders, beyond the MO's pieces and the over-send allowance, wait for a manager.
- A store job work order may not send an MO's pieces for a process its route sends out from the Production Floor (counted twice otherwise); its fabric may still go from a store.
- **Challans waiting for approval hold their stock**: what is free is what is there less what they will send. A roll picked on one is checked again for grade at approval.
- A customer's fabric in stickered rolls goes out roll by roll — the server refuses it by count, as the screen did.
- Approving across a year end is refused (its number would be last year's): cancel and send again.
- **A job worker's challan is entered once per order**: the same number from the same job worker within a year, already on a receipt or floor return for the same order (or MO), is refused. One challan of theirs may still cover several orders.
- An inspection is never dated before its receipt; cancelling an inspection locks the receipt first, as inspecting does.
- The old one-challan receive keeps Receive back's rules on a challan that went out on an order: the order open, their challan or why none, our own stores, the item that went out, stickered goods by sticker, their challan once.
- A rework challan never goes out at ₹0.
- **Cancelling a challan** is refused while the job worker's bill is booked on it, and when any of its rolls has left the job worker's store (it would take another challan's stickers). An ordinary stock transfer can no longer move goods in or out of a job worker's store.
- Tools and dies have no GST return-by date anywhere (lists, alerts, reports).

### 25.3 Paper

- **Transport after saving**: "Transport & e-way bill" on a challan's row (store and floor) adds or corrects the vehicle, transporter, LR and e-way bill, in the history.
- The store challan prints a **size-wise grid** when it carries more than one size.
- The **floor challan** runs the same e-way check (inter-state refused without a number), carries transporter, LR and due back, prints a bundle annexure (bundle, size now, colour, lot, plies, pieces) and current sizes, names the pieces by stage, and a rework send-back keeps the first challan's GST date.

### 25.4 Production Floor (bundles)

- Rejected and damaged lots follow their loss reason's "who pays", as the store path does.
- Returns of bundles re-made at the unit (a mixed wash lot re-bundled, a split) settle the challans their source bundles went out on, at their value.
- What a unit holds is counted by job work order; charges shown are the recorded amounts.
- Noting their bill on a return takes the order's lock and never charges more than came back.
- **A panel recut at an outside stage** (owner's choice, 23 Dec 2026): it waits with the failed pieces at that stage, not in hand, and "Back to the unit" sends it on a challan. It goes as rework, so the unit is not paid again for it — the common case is a panel the unit itself damaged. On our own floor a recut panel is in hand, as before.

### 25.5 Kept as they are

- A receipt still cannot be dated before a later movement of the same item at that job worker (E25) — kept as designed.
- A converting process (fabric in, cut sets out) still keeps no size on what comes back; Send out does not take converting processes, so it does not arise.

**Checks.** `tools/check-job-work-out.ts` gains a phase "Audit" (rework by size, rejected on Receive back, no allowance for pieces, washing by the kg, embroidery per 1,000 stitches, their challan once per order, transport after saving, a job worker's store on a transfer, a waiting challan holding stock, inspection before its receipt); its washing receipts send a weight (1 kg a piece, so every earlier figure reads the same), and its fixed job-worker challan numbers are unique per run. `tools/check-production-floor.ts` gains five floor cases; `tools/check-paper-cards.ts` two for the recut at an outside stage.
