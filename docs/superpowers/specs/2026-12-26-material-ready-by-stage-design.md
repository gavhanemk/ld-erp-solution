# Material ready by stage — design

Owner's request, 26 Dec 2026. Design only: nothing here is built until the owner approves it (build = Step 3). The "On the way" status (the owner's point 8 of the first list) was fixed separately, commit e7571cca9.

## 1. Why

Today a stage's work can be recorded with none of its material issued. On MO0001, all 120 White pieces could be recorded as stitched with no buttons, placket patti or wash care issued, and nothing would say so. The floor's records and the store's then disagree, and nobody is told. The owner wants each stage to show how many pieces its material is ready for, to stop work recorded beyond that, and to let a production manager allow it with a reason, tracked until the material is issued.

## 2. What exists today (read on main, 26 Dec 2026)

- **Recording work** (`recordWork`, floor.service.ts) checks only pieces in hand, loss reasons and the stage's own fields. Sending (`dispatch`) has no material check either.
- **The only gate:** the stages cannot be loaded until at least one requisition line of the order is issued (any item — fabric alone is enough).
- **Material counts as used when the store issues it** (issued − returned on the requisition line). Recording work moves no stock.
- **BOM items** (`BOMLine`) carry a department ("the department that draws this material"), the colours they are for (`colors`, empty = all), per-size quantities (`BOMLineSize`), wastage (`effectiveQty` per piece) and a `customerSupplied` flag.
- **Requisitions** are raised per department per order (`MaterialRequisition.departmentId`, lines with `issuedQty`, `returnedQty`).
- **Trims given with a card** (`ProcessTransferTrim`, Step 3) come out of a requisition line: issued, used, returned, damaged, short, per card and so per contractor.
- **Job Work Out challans** (`JobWorkChallanLine`) send material from the store straight to an outside unit, by item, quantity and size, for an order; returns (`JobWorkReturnLine`) say what came back.
- **Closing an MO** (`closeMo`) closes requisitions never issued and releases their holds; it does not look at materials.

MO0001 on the test copy, as the example throughout:

| Stage | Department | BOM items (per piece) | Requisition | Issued |
|---|---|---|---|---|
| Cutting | Cutting | Dream Cotton, 1.648 m per piece (one per colour) | MR-2627-0002 | all |
| Fusing | Fusing | — | — | — |
| Stitching | Stitching | Button 18L 9 pcs · Button 14L 2 pcs · Placket patti 0.75 m · Wash care 1 pc | MR-2627-0003 (2,160 · 480 · 180 m · 240) | nothing |
| Kaj Button | Kaj Button | — | — | — |
| Washing | Washing | — | — | — |
| Finishing | Finishing | — | — | — |
| Final QC | **Packing** | — | — | — |
| Packing | **Packing** | Poly bag 1 · Supporter 1 | MR-2627-0004 (240 · 240) | nothing |

240 pcs on the order: White 120, Yellow 60, Blue 60. Only White is cut; its 120 are on the way to Stitching.

## 3. The rules (owner's, 26 Dec 2026)

1. **Each BOM item gets a stage.** If its department has one stage, it is filled in. If it has more, the user chooses. Until chosen, the department's **last** stage is used.
2. **Material ready:**
   - In-house: issued to the department − returned − given to outside contractors.
   - Outside: given to that contractor with cards or Job Work Out challans − returned.
   - Never count the same material twice.
3. **Compared with all pieces worked at that stage:** good, rejected and damaged — all of them used material.
4. **Colour and size are followed** when a BOM item is for one colour or size only.
5. **Recording work never takes material off stock again**; the store's issue already did.
6. **Cutting stays as it is**: its fabric is tracked by rolls.
7. **Each stage shows "Material ready for X of Y pcs"**; the item with the least cover decides X.
8. **Sending to a stage with material missing is allowed**, with a warning naming the missing items.
9. **Recording work above X is refused**, naming the short item: "Wash care issued for 60 pcs only."
10. **A production manager can allow it with a reason.** It is then marked "Material pending" until the material is issued.
11. **An MO cannot close while "Material pending" is open.**
12. **Each BOM item has "Must be issued before work"**, on by default; off for items the contractor brings himself.
13. **Work already recorded is not changed.** The MOs where work is ahead of the material issued are listed.

## 4. Approaches

- **A — work it out when it is needed, from the records that exist (chosen).** Ready = issues − returns − cards − challans, read from the requisition, trim and challan rows; used = the stage's own work entries × the BOM per piece. Nothing new is stored except the stage on the BOM item, the "must be issued" tick and the "Material pending" allowances. It cannot drift from the store, and it never moves stock.
- **B — keep a running "material at stage" balance**, updated on every issue, return, card, challan and work entry. Faster to read, but it is a second record of stock that can drift from the store's, and every one of those six places must remember to update it. Against rule 5's intent.
- **C — take material off when work is recorded (backflush).** Ruled out by rule 5.

## 5. The design

### 5.1 The stage of a BOM item

- New on the BOM item: **Stage** (a process from Masters → Processes, the same list routings use), and **Must be issued before work** (on by default).
- **Filled in by itself** when the item's department does exactly one stage on the style's routing: Stitching items → Stitching.
- **Chosen** when the department does more than one: Packing items → Final QC or Packing. Until chosen, the BOM window shows "Packing (the department's last stage) — choose", and the order uses the department's last stage on its own route.
- **On an order**, the item belongs to the order's own stage for that process. If that process is not on the order's route, it falls back to the department's last stage on the route. If the department has no stage on the route at all, the item is listed under "No stage on this order's route" in Materials. It never blocks work, and the store sees it.
- Cutting's items (fabric) are left out entirely: no "ready" figure, no check (rule 6).
- An item with "Must be issued before work" off is shown with "Brought by the contractor" and is never counted or checked.

### 5.2 Material ready, per stage

For each stage except Cutting, and each item at that stage (must-issue on):

- **In-house stage:**
  - **Ready** = issued to the stage's department on this order's requisitions − returned − trims given with cards to **outside** contractors (given − returned to the store).
  - Trims given to in-house contractors stay in-house, so they are not taken off.
- **Outside stage** (sent to an outside unit): ready is counted per unit.
  - **Ready for that unit** = trims given with that unit's cards − returned + material on Job Work Out challans for this order and stage to that unit − returned on their returns.
- **Never twice:**
  - Card trims come out of the department's issue. They move from in-house to that contractor; they are never added again.
  - Challan material leaves the store directly, so it never counted in-house.
- **One pool per department and item:** two stages of the same department using the same item draw from it in route order, the earlier stage first.

**Used** = the stage's pieces worked × the BOM per piece:
- Pieces worked are taken from the stage's own work entries: good, rejected and damaged (rule 3).
- B-grade and rework set at the stage also count (my call: they were worked too).
- Pieces short (not there to work) don't count.
- A repair done later on the same pieces doesn't count again (my call: one piece is counted once per stage).
- Outside: the pieces the unit returned worked.

**Colour and size (rule 4):**
- An item for some colours only covers pieces of those colours.
- An item whose quantity differs by size uses each piece's own size.
- An item for all colours and sizes is one pool for every piece.

**X and Y:**
- **Y** = the order's pieces for that stage (MO0001: 240).
- **X** = the most pieces the material covers: pieces already worked, plus what the rest of each item covers for the pieces still to do, in the order's colour and size mix. The item with the least cover decides X (rule 7).
- X never goes above Y.

### 5.3 Sending (rule 8)

- The Send window to a stage shows a warning when that stage's material is ready for fewer pieces than the send would bring there (pieces already worked + in hand + on the way + this send).
- The warning names each short item with what is missing and its requisition.
- Sending is never stopped by it.

### 5.4 Recording work (rules 9, 10)

- On saving work at a stage, for each must-issue item: (used so far + the pieces being saved, by their own colour and size) × per piece must be ≤ ready.
- If not, the save is refused. The message names each short item and the pieces its issue covers: "Wash care issued for 60 pcs only." Save stays on, as in every floor window; the message is in red at the top.
- **Allow with a reason:** a production manager (anyone with production approval, as for Excess today) sees a reason box under the message. Saving with a reason records the work and one **Material pending** row per short item: order, stage, item, colour/size where it matters, quantity short, the reason, who allowed it and when.
- **Cleared by itself:** a pending row clears when the stage's ready figure covers its use again (the store issues, a card brings trims, a challan sends material). It is checked when any of those is saved, and again whenever the order is read, so it can never stay open by mistake.
- **Outside units:** see the question in §7.
- Paper cards, My Work and every other way of recording work go through the same save, so they get the same rule.

### 5.5 Closing (rule 11)

- **Close** (called off) and **Complete short** refuse while a Material pending row is open: "MO0001 has material pending at Stitching: Wash care, 15 pcs short. Issue it first."
- Completion by packing every piece is not stopped. The pieces are physically packed. The order keeps its "Material pending" mark until the material is issued (my call).

### 5.6 Work already recorded (rule 13)

- Nothing recorded before this goes live is changed, and no pending rows are made for it.
- A new list, **Production → Reports → Work ahead of material**, shows every open order and stage where the pieces worked use more than was issued. Columns: order, stage, item, pieces worked, pieces the issue covers, short quantity, requisition.
- Live has no floor work yet, so it is empty there today.
- New work at such a stage is refused like any other until the material is issued or a production manager allows it.

### 5.7 Money and stock

Nothing here moves stock or posts to the books (rule 5). Ready and used are figures read from existing records.

## 6. The screens, with MO0001

### 6.1 Production Progress (the order's Stages & production step) — a new "Material" column

Before MR-2627-0003 is issued:

```
#  STAGE        DONE BY      RECEIVED  IN HAND  PASSED ON  DAMAGED  MATERIAL                          STATUS
1  Cutting      Cutting          120       0        120        0  Fabric by rolls                   In progress
2  Fusing       Fusing           120       0        120        0  No material needed                In progress
3  Stitching    Stitching          0       0          0        0  ⚠ Ready for 0 of 240 pcs          On the way
   120 on the way to it                                              4 items not issued · MR-2627-0003
4  Kaj Button   Kaj Button         0       0          0        0  No material needed                Not started
…
7  Final QC     Packing            0       0          0        0  No material needed                Not started
8  Packing      Packing            0       0          0        0  ⚠ Ready for 0 of 240 pcs          Not started
                                                                     2 items not issued · MR-2627-0004
```

The ⚠ figure opens the stage's material list:

```
Stitching — material for 240 pcs                                      MR-2627-0003
ITEM               PER PC   NEEDED      ISSUED   RETURNED  GIVEN OUT   READY    COVERS
Button 18L (WT)    9 pcs    2,160 pcs   0        0         0           0        0 pcs
Button 14L (WT)    2 pcs      480 pcs   0        0         0           0        0 pcs
Placket patti      0.75 m     180 m     0        0         0           0        0 pcs
Wash care          1 pc       240 pcs   0        0         0           0        0 pcs
Material ready for 0 of 240 pcs — the store has not issued MR-2627-0003 yet.
```

After MR-2627-0003 is issued in full:

```
3  Stitching    Stitching          0       0          0        0  ✓ Ready for 240 of 240 pcs        On the way
```

If the store issued everything but only 60 wash care:

```
3  Stitching    …                                                 ⚠ Ready for 60 of 240 pcs
                                                                     Wash care issued for 60 pcs only
```

### 6.2 Send window, Fusing → Stitching

Before the issue (the send goes through; it is a warning):

```
⚠ Stitching's material is ready for 0 of the 120 pcs going there.
  Not issued yet on MR-2627-0003: Button 18L (1,080 pcs), Button 14L (240 pcs), Placket patti (90 m), Wash care (120 pcs).
  You can still send; the work cannot be recorded until the material is issued.
```

After the issue: no warning.

### 6.3 Record work at Stitching — White, B001 (15 pcs)

Before the issue — a staff member presses Record · 15 pcs:

```
✕ Not recorded: Stitching's material is not issued for these pieces.
  Button 18L issued for 0 pcs only · Button 14L issued for 0 pcs only ·
  Placket patti issued for 0 pcs only · Wash care issued for 0 pcs only.
  Ask the store to issue MR-2627-0003, or a production manager can allow it.
```

The same, seen by a production manager:

```
✕ (the same message)
  Allow it anyway — reason  [ Store closed today, trims taken from the counter      ]
  [ Record with material pending ]
```

Saved — the stage now reads:

```
3  Stitching   …   In hand 0 · Passed on 0 …   ⚠ Material pending: 4 items, for 15 pcs        In progress
```

The order's header shows the badge "Material pending". It clears by itself once MR-2627-0003 is issued.

After the issue: Record · 15 pcs saves as today, with no message.

### 6.4 BOM window (Masters → BOM), MO0001's style

```
ITEM              DEPARTMENT   STAGE                                   PER PC   MUST BE ISSUED BEFORE WORK
Dream Cotton      Cutting      Cutting                                 1.648 m  — (fabric, by rolls)
Button 18L        Stitching    Stitching                               9 pcs    ☑
Button 14L        Stitching    Stitching                               2 pcs    ☑
Placket patti     Stitching    Stitching                               0.75 m   ☑
Wash care         Stitching    Stitching                               1 pc     ☑
Poly bag          Packing      [Packing ▾]  last of Final QC, Packing  1 pc     ☑
Supporter         Packing      [Packing ▾]  last of Final QC, Packing  1 pc     ☑
```

### 6.5 Closing MO0001 with material pending

Here the store has issued MR-2627-0003 except the wash care, and a production manager allowed 15 pcs without it:

```
✕ LDCM-2627-MO0001 cannot be closed: material is pending at Stitching —
  Wash care, 15 pcs short (allowed by Test Admin on 26 Dec: "Store closed today…").
  Issue it on MR-2627-0003 first.
```

### 6.6 Production → Reports → Work ahead of material

The same case:

```
ORDER               STAGE       ITEM        WORKED   ISSUE COVERS   SHORT      REQUISITION
LDCM-2627-MO0001    Stitching   Wash care   15 pcs   0 pcs          15 pcs     MR-2627-0003
```

## 7. One question for the owner

**Outside units returning pieces.** For an outside stage, work is recorded when the unit returns the pieces. A refusal would leave goods that are physically back off the records. Proposal: a return is never refused. If it is above the material the unit was given, it is saved and marked "Material pending" by itself, and the production managers are told. Is that right, or should a return be refused too until a manager allows it?

## 8. Calls made in this design (the owner may change any)

- Y is the order's pieces for the stage.
- B-grade and rework set at a stage count as worked. Short pieces don't. A later repair of the same pieces is not counted again.
- Two stages of one department share the department's issue, the earlier stage first.
- Who may allow: anyone with production approval (as for Excess today).
- Completion by packing every piece is not stopped by Material pending; only Close and Complete short are.
- An item whose stage is not on the order's route never blocks work. It is listed under "No stage on this order's route".
- Pending rows clear by themselves; nobody has to tick them off.

## 9. A setup note found while designing

On MO0001's BOM the buttons belong to the Stitching department. If Kaj Button is where buttons are put on, and the Kaj Button department draws them, the BOM should say Kaj Button. Otherwise Stitching will be stopped for missing buttons it does not use. This is a BOM setting, not part of the build.

## 10. Data (adds only)

- `bom_lines`: `stageOperationId` (nullable; the process), `mustIssue` (boolean, default true).
- New table `material_pending`: order, stage, item, colour (nullable), size (nullable), short quantity, pieces, reason, allowed by, allowed at, cleared at, the work entry it came with.
- No change to stock, requisitions, cards or challans.

## 11. Left to the builder

- Where the ready figure is computed (one service, read by the order window, the Send and Record windows, the close checks and the report), and keeping it to a few queries per order.
- The exact wording of the messages, keeping the owner's: "Material ready for X of Y pcs", "Wash care issued for 60 pcs only."
- Tests: MO0001 before and after its Stitching issue; a part issue; an allowance and its clearing; an outside unit's cards and challans; a colour-only item; a size-wise item; closing refused; the report; nothing moved in stock.

## 12. Changing an item's process on one order (owner, 26 Dec 2026 — approved)

On MO → Materials required, "For process" becomes a saved choice for that order only (table `mo_material_processes`: order, item, the BOM line's department, the process). Material ready and the order's material plan follow it.

Changing it, when something was already asked:
- **Not yet issued** — the open part of the old department's requisition lines moves to the new department's requisition (an open one for the order if there is one, else a new one, approved as the old one was: my call — the quantity was approved once). The old line keeps what was issued. The total asked never changes. A line being bought (on an indent or PO) is not moved: change it there first (my call).
- **Already issued** — handed over from the old department to the new one, recorded (table `material_handovers`): quantity, reason, given by and received by (Employees), user, date and time. Before saving the window says "Move 1,080 buttons from Stitching to Kaj Button"; the quantity can be lowered; what is not moved stays with the old department, to be returned to the store. No stock moves.
- **Work already recorded at the old stage using it** — only a production manager may change it.
- **Held by an outside contractor** (card trims or Job Work Out material not settled) — refused; return it first.
- **"Also update the BOM for future orders"** (off by default) — the change goes into this BOM's draft if one exists (same style and colours), else a new draft version made from it. Running orders keep their own BOM version. The draft keeps each material on its own (one material's colour lines together), not MO0001's "all items under one material".

The status beside each material: "Waiting for store" (orange) asked and nothing issued; "Part issued: 1,080 of 2,160" (orange); "Issued" (green) only when all is issued. It opens the requisition. A process not on the order's stages is warned about: "Kaj Button is not a stage on this order: this material won't be checked at any stage."
