# Sticker tracking: master build prompt for LD Cotton ERP

**Version 1 · 11 Dec 2026 · written against `gavhanemk/ld-erp-solution` `main` at `3f8e091`**

**How to use this prompt:**

1. Open your coding agent at the root of `ld-erp-solution` and give it this whole file.
2. It works in phases (section 15).
3. It must finish **Phase 0**, a written design note and migration plan, and **stop for the team's review before it touches the schema**. This follows `docs/03-build-rules.md` §10: "Tell the team before you touch the schema."

Design reference: the Claude Doc "LD Cotton ERP — Sticker-based inventory and production tracking" (https://claude.ai/artifact/6ZJiB6TjMJQupTz7oCCsY1). This prompt is the build version of that design. Where they differ, this prompt wins.

---

## 0. Your role and the outcome

You are a senior full-stack engineer on LD Cotton ERP. The stack is an Express + Prisma/Postgres API in `apps/api`, a Next.js web app in `apps/web`, and the schema in `packages/database`.

You are building **sticker tracking**: every roll, box, bundle, wash lot, garment and carton carries a QR sticker, and one scan shows what it is, how much is left, who holds it, where it came from and everything that happened to it. Contractors scan the same stickers on a phone to record their work.

**The outcome is one identity chain, not a set of scan screens.** At any moment, without a spreadsheet, anyone allowed must be able to answer:

1. Where is this roll, bundle or garment now, who holds it, and how much is left?
2. Where did it come from, back to the supplier's lot, and where did it go, forward to the carton and the delivery challan?
3. For an order: how much material was issued, used, returned and lost; how many pieces are at each stage; how many were damaged, rejected or short; how long each stage took.
4. For each contractor and outside unit: how much they handled, how fast, and what they lost, damaged or rejected.

Five principles hold everywhere:

- **One thing, one sticker.** A sticker is never on two things, and a thing never carries two stickers.
- **Identity travels by parent links, not by the sticker.** A roll is used up on the cutting table and washing pools bundles. Each new sticker is born with its parents recorded, so the chain never breaks.
- **Custody changes only by two scans.** The sender scans out, the receiver scans in. Until then the goods are the sender's.
- **Every figure is worked out from movements.** No balance is typed.
- **Nothing is edited.** A mistake is reversed by an opposite entry.

When something about money, GST or a contractor's pay is unclear, ask. Do not guess.

---

## 1. Read these first

**Rules.** Follow them exactly; they override your habits.

- `docs/02-design-rules.md`: colours, type, spacing, ready-made components, the four screen states, words on screen, print rules.
- `docs/03-build-rules.md`: the API contract, `AppError`, one `prisma.$transaction` per save, `nextDocumentNumber`, permissions, audit, migrations.
- `docs/04-business-rules.md`: stock never negative, moves only through documents and forward in time; raiser ≠ approver; thresholds are settings; no company assumed.
- `docs/08-inventory-handover.md` and `docs/09-production-handover.md`. Read §1 of `docs/09` twice: **only `wip.service.ts` writes to the floor ledger**, every floor write calls `lockMo` first, and pieces move, they never appear or vanish.
- Project docs in the LD COTTON ERP project: "Barcode Integration" (hardware, scanner mode, gaps 1 and 4), "Job Work Module" and "Job Work Out Master Build Prompt" (they change `JobWorkOrder` and the floor's outside-unit path; see section 3), "BOM Explosion".

**Code you will extend.** Read it before designing.

| Area | Files |
|---|---|
| Schema | `packages/database/prisma/schema.prisma`: `StockPackage`, `StockPackageMove`, `PackageStatus`, `PackageMoveType`, `PackType`, `StockRequest`, `StockLedger`, `Lot`, `GRNRoll`, `CustomerGRNRoll`, `MaterialRequisition`, `MaterialRequisitionLine`, `FloorReturn`, `FloorReturnLine`, `CuttingOrder`, `ProductionBundle`, `WipEvent`, `WipEntry`, `WipEventType`, `WipBucket`, `ProcessTransfer`, `ProcessTransferLine`, `SizeChange`, `JobWorkOrder`, `JobWorkChallanRoll`, `MOStep`, `Operation`, `Contractor`, `Garment`, `GarmentEvent`, `FgCarton`, `FgCartonLine`, `User`, `Role` |
| Packages (API) | `apps/api/src/services/package.service.ts` (`normaliseCode`, `codeCandidates`, `scannedWhere`, `scanWhere`, `lockPackage`, `packageRules`, `recordPackageMove`, `createPackages`, `splitOff`, `takeFromPackage`, `cutOffForMove`, `mergePackages`, `checkFifo`), `packageFind.service.ts`, `stickers.service.ts`, `requisition.service.ts`, `apps/api/src/routes/packages.routes.ts` (`GET /scan/:code`, `POST /:id/issue`, `onceFor` with `StockRequest`) |
| Floor (API) | `apps/api/src/services/wip.service.ts` (`postEvent`, `reverseEvent`, `lockMo`, `balancesOf`, `flowsOf`), `floor.service.ts` (`dispatch`, `receive`, `settleShort`, `recordWork`, `decide`, `reworkDone`, `vendorReturn`, `sendBack`, `packForReceipt`, `figuresFrom`), `cutting.service.ts` (`cuttingPrep`, `issueToCutter`, `createCutting`, `correctLayFabric`, `bundleSplit`, `canonicalCutter`, `contractorsFor`), `apps/api/src/routes/productionFloor.routes.ts`, `production.routes.ts` |
| Trace (API) | `apps/api/src/services/trace.service.ts` (`search`, `packageTrace`, `garmentTrace`, `orderTrace`, `materialsOf`), `fabricTrace.service.ts`, `apps/api/src/routes/trace.routes.ts` |
| Garments and cartons | `garment.service.ts` (`normaliseGarmentCode`, `isGarmentCode`), `routes/garments.routes.ts` (`GET /scan/:code`), `fgCarton.service.ts`, `routes/fgCartons.routes.ts` (`GET /scan/:code`) |
| Web | `apps/web/src/components/packages/Scanner.tsx`, `ScanIssue.tsx`, `QrCode.tsx`, `Code128.tsx`, `PackageCard.tsx`, `StickersReady.tsx`; `app/(dashboard)/inventory/scan/page.tsx`; `app/(dashboard)/inventory/trace/page.tsx` and `components/trace/*` (`PackageTrace`, `GarmentTrace`, `OrderTrace`, `Timeline`); `components/production/floor/*` (`CuttingSheet`, `CutterIssueDialog`, `CutterReceiveDialog`, `LayFabricDialog`, `CountInDialog`, `WorkDialog`, `NewTransferDialog`, `VendorReturnDialog`, `DecideDialog`, `ContractorPicker`, `BundleTable`); `app/(dashboard)/masters/processes/page.tsx` |
| Prints | `app/(print)/print/packages`, `print/bundles`, `print/cutting`, `print/fg-cartons`, `print/garments`; `apps/web/src/lib/code128.ts` |
| Checks | `tools/check-production-floor.ts`, `tools/check-packet-fifo.ts`, `tools/check-fg-cartons.ts`, `tools/check-garment-tag-transfers.ts`, `tools/check-job-work.mjs` |

---

## 2. What already exists: keep it and extend it

**Built and working.** Do not rebuild it, and keep its behaviour unless this prompt changes it.

**Store stickers (`PK-0001`).**

- One company-wide counter, never reset or reused. Made on save for GRN, CGRN, stock in, opening stock, job-work return and floor return, for categories whose sticker rule is on (`packageRules`).
- `initialQty` and `qty`; every change is a `StockPackageMove` with `balanceAfter`. Issuing 60 from a box of 100 leaves 40, and a scan shows 40 (`takeFromPackage`).
- Split (`splitOff`, `cutOffForMove`): the part that leaves gets a new child sticker, the part that stays keeps its code. Merge keeps `mergedIntoId`.
- FIFO check with a reason to skip. Rack scan. A supplier's or customer's own barcode is kept and scans to the same package.
- `normaliseCode` accepts `PK-0057`, `pk57`, `57`, old 6-digit codes and the link a phone camera hands over.
- Repeat requests are stored once (`StockRequest`, `onceFor`).

**Floor ledger.** `wip_events` and `wip_entries` count every piece of every bundle at every step and bucket. Sender and receiver counts on a transfer card are kept apart; a difference is held as short until settled. Outside units work under a `JobWorkOrder`, with returns recording passed, failed and damaged pieces.

**Cutting.** Sizes are issued to a cutting contractor; what comes back is received as a lay (`CuttingOrder`) with layers, width, GSM, ratio, cutter, lot, and typed fabric given, used and wasted. Bundles (`MO-2627-0001-B003`) are made by `bundleSplit` and printed with Code 128.

**Garments and cartons.** `G-00001234` per passed piece, linked to its bundle, with a full event history. `CT-0001` cartons. Scan routes for both.

**Track & trace.** Inventory → Trace tells the story of a package, a garment, an order, a style or a customer, as a timeline.

**Gaps to close** (verified in the code at `3f8e091`):

1. **G1. A roll vanishes at issue.** Issuing a whole package sets it `EMPTY`. Nobody can scan it on the floor.
2. **G2. An end-bit loses its identity.** A floor return labels a **new** package (`sourceType MR_RETURN`).
3. **G3. No roll to lay to bundle link.** `CuttingOrder.fabricIssued`, `fabricUsed` and `wastage` are typed totals. `fabricTrace.service.ts` says so in its header: cutting does not record pieces per roll.
4. **G4. Bundles cannot be scanned.** No API looks a bundle up by its code. `/print/bundles` prints Code 128 only, which a phone camera app will not open.
5. **G5. No contractor on floor events.** `WipEvent.personName` is free text. `MOStep.contractorId` is only the plan.
6. **G6. No process-specific fields** beyond cutting's own columns.
7. **G7. Trace stops short.** It cannot open a bundle or a lay, a package's story ends at the issue, and a garment's fabric is known only at order level (`materialsOf`).
8. **G8. No single scan entry point.** Three `/scan/:code` routes, and QR codes carry only the bare code, so a phone camera opens nothing.
9. **G9. No regrouping.** Washing pools bundles, and a plain bundle split is not built (`docs/09` §5).

---

## 3. Scope

**In scope:**

- Custody of stickers on the floor: issue, hand-over, count-in, return, loss.
- Lays recorded roll by roll, with bundles linked to their rolls.
- A generic parent-link table and lineage queries.
- One scan resolver, the sticker page at `/s/<code>`, and QR codes that carry that link.
- Bundle scanning at every floor action, on phones and handheld scanners.
- Contractor logins, scoped to what they hold.
- Process field templates per operation.
- Wash lots, regrouping and authorised bundle splits.
- Reports: roll reconciliation, consumption against BOM, stage yield, turnaround, contractor scorecard, difference log, live WIP map, scan rate.

**Out of scope for now:**

- Changes to stock ledger postings or valuation. Material is still booked out at the store issue, as today.
- Job work orders, rates, bills and inspection. These belong to the Job Work Out prompt. **If that build is in progress, coordinate:** both touch `floor.service.ts`, `JobWorkOrder` and `JobWorkChallanRoll`. Scanning only picks the bundle or roll and calls the existing services; it never duplicates their logic.
- RFID, a native app, GS1 numbers, no-dialog printing.
- Offline saving on phones (optional Phase 7).

---

## 4. Words on screen

The people using this are mill staff and contractors, often on a phone. Use these words everywhere: screens, prints, messages, reports.

| Use | Instead of | Meaning |
|---|---|---|
| Sticker | label, tag, LPN | The printed QR on a roll, box, bundle, wash lot, garment or carton |
| Scan | — | Read a sticker by camera or scanner |
| Holder | custodian, owner | Who has it now: a store, a department, a contractor, an outside unit |
| Hand over / Count in | issue / receive | The two scans that move goods between holders |
| Left | balance, remaining | What the sticker still holds |
| Lay | cutting order | One spread of fabric cut together (`CUT/0001/01`) |
| Plies | layers | How many sheets of a roll are on the lay |
| End-bit | remnant, leftover | Fabric left on a roll after laying |
| Damaged / Short / Rejected | wasted, missing | The three kinds of difference; each names a reason |
| Wash lot | wash batch | Bundles washed together (`WL-0007`) |
| Where it came from / Where it went | lineage, genealogy | The parent and child stickers |
| Sticker page | passport | What one scan opens |

**Button verbs:** Scan · Hand over · Count in · Lay these rolls · Record work · Report damage · Send back · Start wash lot · Close wash lot · Split bundle · Reprint sticker.

**Status badges** (`docs/02` §1): In store `badge-success` · On the floor `badge-info` · In transit `badge-warning` · Used up `badge-neutral` · Difference to settle `badge-danger`.

---

## 5. The model

**The identity chain.** Each arrow is a row in `trace_links`, written in the same transaction that makes the child.

```mermaid
flowchart LR
  GRN[GRN-2627-0031<br/>supplier lot L017] --> PK[PK-0812 roll<br/>120.00 m]
  PK -->|110.40 m, 12 plies| LAY[Lay CUT/0001/01]
  PK -.->|end-bit 7.80 m, same code| STORE[Back in store]
  LAY --> B4[MO-2627-0001-B004<br/>12 L, plies 1-12]
  LAY --> B5[MO-2627-0001-B005<br/>11 L]
  B4 -->|same sticker through<br/>embroidery, stitching| B4
  B4 -->|11 pcs| WL[Wash lot WL-0007]
  B5 -->|11 pcs| WL
  WL -->|21 pcs| B13[MO-2627-0001-B013]
  B13 --> G[G-00004501 … G-00004520]
  G --> CT[CT-0042] --> DC[Delivery challan]
```

**A package's states.** `ON_FLOOR` is new; the rest exist.

```mermaid
stateDiagram-v2
  [*] --> IN_STOCK: labelled on an inward
  IN_STOCK --> ON_FLOOR: handed over on an issue (category tracked on the floor)
  IN_STOCK --> EMPTY: issued (category not tracked on the floor)
  ON_FLOOR --> ON_FLOOR: counted in, laid in part, handed on
  ON_FLOOR --> IN_STOCK: end-bit returned (same code)
  ON_FLOOR --> EMPTY: all used, lost or declared waste
  IN_STOCK --> SPLIT
  IN_STOCK --> MERGED
  IN_STOCK --> VOID
```

**A hand-over.**

```mermaid
sequenceDiagram
  participant S as Sender (store)
  participant E as ERP
  participant R as Receiver (cutter)
  S->>E: scan PK-0812 onto the issue
  E-->>S: PK-0812 in transit to CON-003, 120.00 m
  R->>E: scan PK-0812, count in 119.40 m
  E-->>R: held by CON-003, 119.40 m left
  E-->>S: 0.60 m short held on the hand-over, to settle
```

---

## 6. Data model changes

Additive only. No column is dropped and no applied migration is edited. Use `Decimal` for quantities and `onDelete: Restrict` for document links. Write the exact Prisma in Phase 0; the names below are the intent.

### 6.1 Enums

- `PackageStatus` gains `ON_FLOOR`.
- `PackageMoveType` gains `HANDED_OVER`, `COUNTED_IN`, `CONSUMED` (laid on a lay), `LOSS` (damaged, short settled or declared waste), `RETURNED` (back in a store).
- New `HolderKind`: `STORE` | `DEPARTMENT` | `CONTRACTOR` | `VENDOR`.
- New `HandoverStatus`: `IN_TRANSIT` | `COUNTED` | `CANCELLED`.
- New `TraceKind`: `DOCUMENT` | `PACKAGE` | `LAY` | `BUNDLE` | `WASH_LOT` | `GARMENT` | `CARTON`.
- New `WashLotStatus`: `OPEN` | `WASHED` | `CLOSED` | `CANCELLED`.
- `WipEventType` gains `REGROUP` (pieces leave bundles into a wash lot and come out in new bundles).

### 6.2 `StockPackage`

Add:

- `holderKind HolderKind?`, `holderId String?` (warehouse, department, contractor or supplier id), `heldSince DateTime?`. For `IN_STOCK` packages the holder is the store; fill it on the way, and keep `warehouseId` as it is.
- `heldForMoId String?`: the order an `ON_FLOOR` package was issued for.
- `openHandoverId String?`: set while it is in transit.

### 6.3 New `PackageHandover`

One row per package per hand-over, so the sender's count and the receiver's count are kept apart, as `ProcessTransferLine` does for bundles.

`id`, `packageId`, `fromKind`, `fromId`, `toKind`, `toId`, `sentQty`, `receivedQty?`, `shortQty` (default 0), `excessQty` (default 0), `settledQty` (default 0), `status HandoverStatus`, `referenceType?`, `referenceId?`, `referenceNumber?` (the requisition, floor return or job-work challan), `sentAt`, `sentById`, `receivedAt?`, `receivedById?`, `receivedForContractorId?`, `scanned Boolean`, `clientKey String? @unique`.

### 6.4 New `TraceLink`

```prisma
model TraceLink {
  id         String    @id @default(cuid())
  parentKind TraceKind
  parentCode String    // GRN-2627-0031, PK-0812, CUT/0001/01, MO-2627-0001-B004, WL-0007, G-00004501, CT-0042
  childKind  TraceKind
  childCode  String
  qty        Decimal   @db.Decimal(12, 3)  // metres from the roll, plies, pieces
  uom        String    // m, kg, ply, pcs
  eventType  String    // GRN, LAY, BUNDLE, SPLIT, MERGE, WASH_IN, WASH_OUT, TAG, PACK, DISPATCH
  eventId    String?
  reversedAt DateTime? // the event was undone: kept, never deleted
  createdAt  DateTime  @default(now())

  @@unique([eventType, eventId, parentCode, childCode])
  @@index([parentCode])
  @@index([childCode])
  @@map("trace_links")
}
```

Codes, not ids, because every kind already has a unique printed code that never changes, and a code reads the same on paper, on screen and in the table. Existing typed links (`Garment.bundleId`, `StockPackage.parentId`, `ProductionBundle.parentId`) stay. New code writes both in the same transaction; a check script proves they agree.

### 6.5 New `CuttingLayRoll`

`id`, `cuttingOrderId`, `packageId`, `seq` (order laid), `plyFrom`, `plyTo` (ply numbers across the lay), `receivedQty` (what the cutter held of it when the lay began), `plies`, `usedQty` (worked out, stored at save), `endBitQty`, `damageQty`, `damageReasonId?`, `shortQty`, `notes?`. Unique on (`cuttingOrderId`, `packageId`).

`CuttingOrder` gains `markerLength Decimal?` and `rollsRecorded Boolean` (false for every lay made before this build). On a rolls-recorded lay, `fabricIssued`, `fabricUsed` and `wastage` are filled from the roll rows and are no longer typed.

### 6.6 `ProductionBundle`

Add `plyFrom Int?`, `plyTo Int?`, `washLotId String?` (made out of a wash lot), `printCount Int @default(0)`, `lastPrintedAt DateTime?`.

### 6.7 New `WashLot`

`id`, `code` (`WL-0007`, its own counter through `nextDocumentNumber`), `moId`, `stepId`, `vendorId?`, `contractorId?`, `recipe?`, `status WashLotStatus`, `startedAt`, `washedAt?`, `closedAt?`, `createdById`, `clientKey @unique`. Pieces in and out are never stored: they are the floor ledger's `REGROUP` entries.

### 6.8 `WipEvent`

Add `contractorId String?` (relation to `Contractor`), `data Json?` (process fields, section 7.6), `scanned Boolean @default(false)`, `capturedAt DateTime?` (the phone's clock), `washLotId String?`. Keep `personName` for old rows and for names not in the master.

### 6.9 Masters

- **`Operation`** gains `captureFields Json?`: the process's field template (section 7.6).
- **`User`** gains `contractorId String? @unique`. A user linked to a contractor gets the **Contractor** role. Add `pinHash String?` if Phase 0 chooses phone + PIN login (R35).
- **Item category sticker rule** (read by `packageRules`) gains `trackOnFloor Boolean`: whether a package of this category stays alive after issue (R2). Default on for fabric categories, off for the rest.
- **Loss reasons**: a small master, `LossReason` (`name`, `paidBy`: `SUPPLIER` | `CONTRACTOR` | `VENDOR` | `US`, `appliesTo`: fabric, pieces or both, `isActive`), seeded in the **demo** seed with: Weaving flaw → supplier; Shade variation → supplier; Cutting error → contractor; Stitching damage → contractor; Unit damage → vendor; Handling → us.
- Number series: `WL` goes into the core seed's numbering.

---

## 7. Business rules

Each rule is written so a test can check it. Enforce rules in the service layer, not only on screen.

### 7.1 Custody and hand-over

- **R1.** Every package has exactly one holder at a time: a store (with its rack), a department, a contractor, an outside unit, or in transit from one to another.
- **R2.** **Issue keeps tracked rolls alive.** When a requisition issue takes a package whose category has `trackOnFloor` on:
  - The stock ledger issue is written exactly as today.
  - The package does **not** go `EMPTY`. It goes `ON_FLOOR`, held for the requisition's MO, with an open `PackageHandover` to the receiving department or contractor. Its `qty` stays what physically left the store.
  - The issue screen asks **To whom** when the department has more than one contractor for the step; it defaults to the MO step's contractor.
  - Categories without `trackOnFloor` behave exactly as today.
- **R3.** Issuing part of a package works as today: the part that leaves becomes a child sticker (`cutOffForMove`), which is what goes `ON_FLOOR`; the part that stays keeps its code.
- **R4.** **Count in.** The receiver scans the package. Received defaults to the sent quantity; typing a different figure is allowed:
  - Less than sent → `shortQty` on the hand-over, never written over. The package's `qty` becomes what was counted.
  - More than sent → `excessQty`, held for a decision.
  - Differences within the count-in tolerance (a setting) are accepted without holding.
  - The package's holder becomes the receiver from this moment.
- **R5.** Until it is counted in, a package is the sender's. Nobody can lay it, hand it on or return it.
- **R6.** A short or excess on a hand-over is **settled** like a floor transfer's (`settleShort` pattern): found, supplier claim (with the loss reason), or written off. Writing off needs approval, by someone other than the raiser. A write-off is a `LOSS` move.
- **R7.** A contractor can hand a package on to another holder (another cutter, back to the store) with the same two scans.

### 7.2 Lays

- **R8.** A lay belongs to one job card (MO line) and one cutting contractor, as today. With rolls recorded, each roll on it must be:
  - held by that contractor (counted in);
  - the fabric item the order's BOM names, or an approved substitute;
  - of an owner the order may use (a customer's fabric only on that customer's job-work order, as the BOM explosion already rules).
- **R9.** The cutter scans rolls **in the order laid** and types **plies** per roll. The lay's **marker length** and **ratio** come from the job card and can be changed on the lay.
- **R10.** Per roll, worked out: **used** = plies × marker length + plies × the end allowance per ply (a setting, default 0). After cutting the cutter types **end-bit**, **damaged** (with a loss reason) and **short**.
- **R11.** **The roll must balance.** Received = used + end-bit + damaged + short, within the lay tolerance (a setting, default 0.05 m). Otherwise refuse, showing the sum, for example: "PK-0812: 110.40 used + 7.80 end-bit + 1.20 damaged = 119.40 m ✓".
- **R12.** **Pieces per size** = total plies × the ratio's count for that size. The cutter confirms the actual cut and the rejected pieces per size. Cutting more than planned needs a reason.
- **R13.** **Bundles follow plies.** Plies are numbered across the lay (roll 1 plies 1–6, roll 2 plies 7–10). `bundleSplit` makes bundles within each marker part:
  - **Setting "Bundles keep to one roll" on (default):** a bundle never spans two rolls, so each bundle's panels share one shade.
  - **Off:** a bundle may span rolls; it then links to each roll with its plies.
  - Every bundle stores `plyFrom` and `plyTo`.
- **R14.** **On save, in one transaction:**
  - a `CONSUMED` move of −used and, if any, a `LOSS` move of −damaged on each package;
  - each package's `qty` = its end-bit; it stays `ON_FLOOR` with the cutter (or `EMPTY` when nothing is left);
  - `CuttingLayRoll` rows; `fabricIssued`, `fabricUsed` and `wastage` on the lay filled from them;
  - trace links roll → lay (metres used), lay → bundle (pieces) and roll → bundle (plies);
  - the existing cutting entries through `createCutting` and `postEvent`. Do not write a second path into the floor ledger.
- **R15.** **End-bits.**
  - Returned to a store by scanning the **same** package on a floor return. It goes `IN_STOCK` with its own code and the measured quantity; the stock ledger return is written as today; a difference against the recorded end-bit is a short on that hand-over, against the cutter.
  - Kept by the cutter for another lay of the same order: it simply stays `ON_FLOOR`.
  - Below the waste threshold (a setting, default 0.5 m): may be declared waste, a `LOSS` move with the reason "End-bit waste".
- **R16.** A short found at count-in is the sender's or the supplier's, never the cutter's. A short found within a lay is the cutter's. Reports attribute them that way (R33).
- **R17.** **Undo a lay** only while none of its bundles has moved and none of its end-bits has been returned or laid again. Undo reverses the package moves, marks the trace links `reversedAt`, and calls the existing cutting cancel.
- **R18.** Lays made before this build (`rollsRecorded = false`) stay as they are, with their typed figures. Trace says "Rolls not recorded for this lay".

### 7.3 Bundles on the floor

- **R19.** Bundle stickers carry a QR with the sticker link (R27) **and** Code 128. A lost sticker is reprinted under the same code; `printCount` goes up and the reprint is audited.
- **R20.** Every floor action can start from a scanned bundle: add to a transfer card, count in, record work, decide damaged or rejected pieces, vendor return, send back, FG In. The scan only picks the bundle and step; the existing services in `floor.service.ts` post the entries.
- **R21.** A scan at the wrong place is refused with where the bundle is, for example: "B004 is at Embroidery with Ambika Embroidery, sent 3 Dec. It has not come back yet."
- **R22.** Scanning the same bundle twice in one action adds it once.
- **R23.** Every floor event records:
  - `contractorId`: the signed-in contractor's, or the one a supervisor picks (default: the MO step's contractor);
  - `scanned`: whether the bundle was scanned or picked or typed;
  - `capturedAt`: the phone's clock, with the server's `createdAt` beside it.
- **R24.** **Bundle split** without a size change (`docs/09` §5): authorised (`production:approve`), a `SPLIT` event, a new bundle code continuing the order's bundle numbers, and a trace link with the pieces.

### 7.4 Wash lots

- **R25.** **Start a wash lot** at a washing step: scan bundles in. All must be of one MO and waiting at the step before washing (or sent to the wash unit). The pieces move into the wash step under the lot (`REGROUP` entries), with trace links bundle → lot.
- **R26.** **Close a wash lot**: record pieces out **per size**, damaged, rejected (shade-off and others, with a loss reason) and short. New bundles are made from the lot, by size and the order's bundle size, with trace links lot → bundle.
  - Per size: in = out + damaged + rejected + short. Refuse otherwise.
  - Sizes do not change in a wash. A size change goes through `SizeChange` as today.
  - `postEvent` gets one exception for `REGROUP`, like `SPLIT`: entries may move pieces between bundles, but per MO line and size the event sums to zero.

### 7.5 Scanning and the sticker page

- **R27.** **One resolver**, `GET /api/scan/:code`, as a pure function `resolveCode` plus a lookup:
  - Clean the text: trim, take the last path part of a link, upper-case, drop spaces.
  - `PK-…` or bare digits → package (through `scanWhere`, so supplier barcodes and job-work roll keys still work)
  - `MO-\d{4}-\d{4}-B\d+` → bundle
  - `G-\d{8}` → garment
  - `CT-…` → carton
  - `WL-…` → wash lot
  - `CUT/…` → lay
  - 13 digits starting `200` or `890` → retail barcode (style, colour, size)
  - a document number (GRN, CGRN, MR, JW, transfer card) → that document
  - It returns: kind, id, code, title, left and unit, holder and since when, order, status, and the actions this user may take here.
- **R28.** **Every new QR carries a link**, `<sticker link address>/s/<code>`. The address is a company setting (Settings → Company → "Sticker link address"), falling back to the first entry of `FRONTEND_URL`; never a literal, and never the browser's own origin, because a label PC on `localhost` would print links no phone can open. Old stickers that carry only the code still scan. Every normaliser (`normaliseCode`, `normaliseGarmentCode`, the new bundle and wash-lot ones) accepts both forms.
- **R29.** **The sticker page** `/s/[code]`, mobile-first: header (code, kind badge, item, colour, size, lot, owner), **left** in large type, holder and since when, the order it is for, where it came from (one level, expandable), where it went (one level, expandable), its history (the existing `Timeline`), and the action buttons for this user. It needs a login; after login the user lands back on the same link. Track & trace gains the kinds bundle, lay and wash lot, and a package's story continues past the issue.
- **R30.** **Lineage** is one recursive query over `trace_links`, up or down, skipping reversed links, with a depth limit (a setting, default 12) and a guard against cycles.

### 7.6 Process fields

- **R31.** `Operation.captureFields` is a list of fields: `key`, `label`, `type` (`number` | `text` | `choice` | `date` | `yesno`), `unit?`, `options?`, `required`, `min?`, `max?`, `appliesAt` (`work` | `return` | `close`).
  - The API builds a zod schema from the template and validates `WipEvent.data` against it.
  - Each saved value is stored with the label and unit it had (`{ key, label, unit, value }`), so a later template edit never changes how an old event reads.
  - Counts (received, done, damaged, rejected, rework, short, B-grade) are **never** template fields. They are the floor ledger's buckets.
  - Process Master gets a field editor. A new process needs a template, not a table, screen or code.
- **R32.** Each stage form shows the stage's sum and will not close a bundle at a stage until it holds: received = done + damaged + rejected + rework + short + still in hand.

### 7.7 Accountability

- **R33.** Every difference row (package `LOSS`, hand-over short, floor `DAMAGED`, `REJECTED` and `SHORT`) can name: where it was found (hand-over or stage), the holder at that moment, the loss reason, and who pays (from the reason). The difference log reads them, newest first.
- **R34.** A loss reason whose `paidBy` is the contractor or a vendor puts the row on that party's scorecard and on the Job Work debit-note proposals when that module exists. This build only records it.

### 7.8 Contractors

- **R35.** **Login.** A contractor user signs in on a phone. Phase 0 chooses between phone + PIN (a new auth route, with rate limits and a lockout after the settings' number of tries) and today's email and password, and says why.
- **R36.** **Scope, enforced in the API.** A contractor user sees and acts on only:
  - stickers they hold, or that are in transit to them;
  - MO steps whose contractor is theirs, or outside work whose vendor is their supplier record.
  Anything else returns 403 with a plain message. Hiding buttons is not enough.
- **R37.** **On behalf.** A user with `production:create` can act for a contractor by picking them. The event records both the user (`createdById`) and the contractor.
- **R38.** A contractor never sees money: rates, values and costs come back as null (`userCan`).

### 7.9 Repeat saves, locks and undo

- **R39.** Every scan-driven write carries a client key and is stored once (`StockRequest` / `clientKey`), because a scanner sends Enter twice and a phone retries on a weak signal.
- **R40.** Package writes lock the package (`lockPackage`, `FOR UPDATE`); floor writes call `lockMo` first. Two cutters counting in the same roll at once: the second is refused.
- **R41.** Every undo is a reversal, and only while the goods are still where the mistake put them. Trace links are marked `reversedAt`, never deleted.

---

## 8. Screens

### 8.0 Design

- Follow `docs/02-design-rules.md` exactly: `page-header`, `glass-card`, `data-table`, `kpi-card`, `btn-*`, `form-input`, `badge-*`, `lucide-react`, light and dark themes, the four states.
- **Phone first** for everything a contractor or floor supervisor touches: one column, buttons at least 44 px tall, numbers in large type, the scan box always ready. Test at 360 px wide.
- Messages say what to do next (`docs/02` §6).

### 8.1 Scan anywhere

- The existing scan page (`/inventory/scan`) takes **any** sticker and opens its sticker page.
- A **camera** button on phones reads QR codes through the browser. Choose the library in Phase 0 (the `BarcodeDetector` API where the browser has it, a small QR reader otherwise) and keep it out of every other page's bundle.
- **Scanner mode** (Barcode plan gap 1): a per-device switch keeps the cursor in the scan box with `inputMode="none"` and listens for fast key bursts ending in Enter, so built-in and Bluetooth scanners work on touch screens. Build it in `Scanner.tsx`, once, for every scan box.

### 8.2 Sticker page — `/s/[code]`

As R29. Actions depend on kind, state, holder and the user:

| Kind | Actions |
|---|---|
| Package in a store | Issue (opens the requisition picker) · Move rack · Split · Reprint |
| Package on the floor | Count in (when in transit to me) · Lay this roll · Return to store · Hand on · Report damage |
| Bundle | Count in · Record work · Report damage · Send on · Add to wash lot · Split · Reprint |
| Wash lot | Add bundles · Close wash lot · Reprint |
| Garment, carton | As today's cards |

### 8.3 My work — `/my-work`

The contractor's home after login:

- **Coming to me**: rolls and bundles in transit to them, with **Count in** on each.
- **With me**: what they hold, by order, with days held.
- **Done today**: their events today.
- A scan box at the top.

### 8.4 Lay entry

Rework `CutterReceiveDialog` and `CuttingSheet` for rolls-recorded lays:

- **Rolls**: a scan box adds a roll row (code, shade or lot, held, plies, used worked out). Rows can be reordered until saved.
- **After cutting**, per roll: end-bit, damaged + reason, short; a live sum per roll (R11) in green or red.
- **Pieces**: per size, planned (worked out) and actual, rejected.
- **Bundles**: a preview of the bundles by ply range before save.
- **This process's fields** from the template.
- **Save and print bundle stickers**.

`LayFabricDialog` stays for old lays and becomes read-only on rolls-recorded lays.

### 8.5 Floor dialogs

`NewTransferDialog`, `CountInDialog`, `WorkDialog`, `DecideDialog`, `VendorReturnDialog` and the FG In receipt each get a scan box. A scan adds or selects the bundle row; typing stays possible and is recorded as not scanned. `WorkDialog` shows the process's template fields.

### 8.6 Wash lots

On the washing stage's sheet: **Start wash lot** (scan bundles), the open lots, and **Close wash lot** (pieces out per size, losses, preview of new bundles, print). A wash lot tag prints with its QR.

### 8.7 Masters and settings

- **Processes** (`/masters/processes`): a **Fields recorded at this process** editor (R31), with a preview of the phone form.
- **Item categories**: the sticker rule gains **Keep tracking after issue**.
- **Loss reasons**: a `MasterTable`.
- **Users**: link a user to a contractor.

### 8.8 Prints

- **Bundle sticker** (`/print/bundles`): QR with the link + Code 128, bundle code in large type, MO, style, colour, size, pieces, plies and roll, lay. Sizes: 75 × 50 mm and 50 × 25 mm, as the package stickers.
- **Package sticker**: the QR carries the link (R28); nothing else changes.
- **Wash lot tag**: code, MO, bundles in, recipe.
- Bundle tickets going outside or to the wash are printed on synthetic label stock; put that in the print settings' notes, not in code.

---

## 9. Reports

Built with the existing report registry (`apps/api/src/reports/definitions`), exportable, money hidden from those who may not see it.

| Report | Worked out from |
|---|---|
| **Roll reconciliation** (per roll, lay or MO) | Issued, counted in, used, damaged, end-bit returned, declared waste, short. **Unaccounted** = issued − all of these; must be 0 on a closed roll |
| **Consumption against BOM** | (Used + damaged at the lay) ÷ pieces cut, against the BOM's effective quantity per piece for that MO line |
| **Stage yield** | Floor ledger per stage: in, done, damaged, rejected, rework, B-grade, short. Yield = done ÷ in |
| **Turnaround** | Per bundle per stage: **work** = counted in → sent on; **transit** = sent → counted in. Per MO: first issue → last FG In. Against the job work order's due date, or the process's turnaround setting |
| **Contractor scorecard** (month) | Pieces and metres handled, on time %, damage %, rejection %, short %, rework %, fabric loss against the norm, differences they pay for |
| **Difference log** | Every difference row (R33), newest first, with place, holder, reason, who pays, status |
| **Live WIP map** | Every open sticker by holder, with days held; filter by order, stage, holder |
| **Scan rate** | Events scanned ÷ all events, by person, stage and week |

Each report must reconcile: roll reconciliation to the package moves, stage yield to `balancesOf`, the WIP map to the floor ledger and the open packages.

---

## 10. Permissions

| Action | Permission | Approval |
|---|---|---|
| Open a sticker page, scan | the kind's module `view` (`inventory`, `production`); contractors within R36 | — |
| Issue, hand over, return to store | `inventory:create` | — |
| Count in, lay, record work, wash lots | `production:create`, or a contractor within R36 | — |
| Settle a short or excess; write off; declare waste above the threshold | — | `inventory:approve` (packages) or `production:approve` (pieces), not the raiser |
| Split a bundle | `production:create` | `production:approve` |
| Undo a lay or a wash lot | `production:edit` | — |
| Process fields, loss reasons, category rule | `masters:edit` | — |
| Link users to contractors | the existing user administration permission | — |

Every route is guarded (`docs/03` §6) and every write audited (`writeAuditLog`, before and after). Use existing permission modules; add one only if Phase 0 shows a need.

---

## 11. Settings — Settings → Preferences → Stickers and floor

Nothing here is a literal in code (`docs/04` §11).

| Setting | Default |
|---|---|
| Sticker link address (Settings → Company) | First entry of `FRONTEND_URL` |
| Count-in tolerance, metres and % | 0 |
| Lay balance tolerance (m) | 0.05 |
| End allowance per ply (cm) | 0 |
| End-bit waste threshold (m) | 0.5 |
| Bundles keep to one roll | On |
| Typing a code instead of scanning needs a reason | Off (turn on per stage once scanners are in) |
| Lineage depth limit | 12 |
| Contractor PIN length; tries before lockout | 6; 5 |
| Days held before a sticker shows as old on the WIP map | 7 |

---

## 12. Edge cases

Every row needs a test (section 16).

| # | Case | Rule |
|---|---|---|
| E1 | Roll counts in 0.60 m under its label | Short on the hand-over, the supplier's or sender's, not the cutter's (R4, R16) |
| E2 | Roll counts in over its label | Excess held; `qty` = counted (R4) |
| E3 | Lay does not balance | Refused with the sum (R11) |
| E4 | Roll held by another cutter scanned on a lay | Refused, naming the holder (R8) |
| E5 | Roll still in transit scanned on a lay | Refused: "Count it in first", with the button (R5) |
| E6 | Customer's roll on our own order, or ours on a CMT order | Refused (R8) |
| E7 | Wrong fabric item on a lay | Refused unless it is an approved substitute (R8) |
| E8 | One roll laid on two lays (end-bit reused) | Allowed while it holds enough; each lay takes its share (R15) |
| E9 | End-bit returned measures less than recorded | Short on the return, against the cutter (R15) |
| E10 | End-bit under the waste threshold | May be declared waste (R15) |
| E11 | Lay of 3 rolls from 2 supplier lots | Warning on save; with "Bundles keep to one roll" on, no bundle mixes lots (R13) |
| E12 | Bundle size larger than a roll's plies, one-roll setting on | Smaller bundles for that roll (R13) |
| E13 | Undo a lay after a bundle moved | Refused (R17) |
| E14 | Undo a lay before anything moved | Package moves reversed, links marked reversed (R17) |
| E15 | Old lay with typed fabric | Shown as before; trace says rolls not recorded (R18) |
| E16 | Bundle scanned at the wrong stage | Refused, saying where it is (R21) |
| E17 | Same bundle scanned twice on one transfer card | Added once (R22) |
| E18 | Scanner sends Enter twice; phone retries | One event (R39) |
| E19 | Two people count in the same roll at once | The second is refused (R40) |
| E20 | Bundle sticker lost | Reprinted, same code, audited (R19) |
| E21 | Part of a bundle goes ahead | Authorised split (R24) |
| E22 | Wash lot with bundles of two MOs | Refused (R25) |
| E23 | Wash out exceeds in for a size | Refused (R26) |
| E24 | Shade-off after wash | Rejected with reason "Shade variation", paid by per the reason (R26, R33) |
| E25 | Size changed at stitching | `SizeChange` as today; the bundle keeps its code and links |
| E26 | Old 6-digit PK sticker, bare digits, old QR without a link | Scans (R27, R28) |
| E27 | Phone camera link for a bundle or garment | Scans (R28) |
| E28 | Contractor opens a bundle that is not theirs | 403 with a plain message (R36) |
| E29 | Supervisor records work for a contractor | Both names recorded (R37) |
| E30 | Contractor sees a value or rate | Never: null (R38) |
| E31 | Part of a roll issued (40 m of 120) | 40 m child sticker goes on the floor; the parent stays in store (R3) |
| E32 | Requisition cancelled with its roll on the floor | Refused until the roll is returned or used |
| E33 | Category not tracked on the floor (thread, buttons) | Issue as today; package goes `EMPTY` (R2) |
| E34 | Garment from a bundle that spans two rolls | Trace shows both rolls with their plies (R13, R30) |
| E35 | Rolls sent to an outside cutting unit on a job-work challan | Holder is the vendor; counted in on the unit's login or on return (R1, R36) |
| E36 | B-grade pieces at FG In | Tagged as today; in the trace |

---

## 13. API and code layout

**New logic goes in `apps/api/src/services/sticker/`:**

| File | Holds |
|---|---|
| `resolve.ts` | `resolveCode`: text → kind and normalised code. Pure, unit-tested |
| `custody.service.ts` | Hand over, count in, settle, hand on, return (R1–R7, R15) |
| `layFigures.ts` | Used, balance check, pieces per size, ply ranges, bundle plan. Pure, unit-tested |
| `lay.service.ts` | Saves a rolls-recorded lay through `createCutting` (R8–R18) |
| `traceLinks.service.ts` | Write, reverse, lineage query (R30) |
| `washLot.service.ts` | Start, close, cancel (R25–R26) |
| `captureFields.ts` | Template → zod schema; value snapshots. Pure, unit-tested |
| `scope.ts` | What a contractor user may see and do (R36) |

`wip.service.ts` keeps sole writing of the floor ledger: add `REGROUP` and the `contractorId`, `data`, `scanned`, `capturedAt`, `washLotId` fields to `postEvent`'s input, nothing more. `floor.service.ts` and `cutting.service.ts` gain those inputs and call `traceLinks.service` where they make bundles, garments or cartons.

**Endpoints** (REST, the `docs/03` §3 contract, every route guarded):

```
GET    /api/scan/:code                          resolve any sticker (R27)
GET    /api/trace/lineage/:code?dir=up|down     lineage (R30)
GET    /api/trace/bundle/:code | lay/:id | wash-lot/:code
POST   /api/packages/:id/hand-over              (R2, R7)
POST   /api/packages/handovers/:id/count-in     (R4)
POST   /api/packages/handovers/:id/settle       (R6)
POST   /api/packages/:id/return                 same-code end-bit return (R15)
POST   /api/packages/:id/declare-waste          (R15)
POST   /api/production/cutting/:moId/lays       rolls-recorded lay (R8–R14)
POST   /api/production/cutting/lays/:id/undo    (R17)
POST   /api/production/wash-lots                start (R25)
POST   /api/production/wash-lots/:id/close      (R26)
POST   /api/production/bundles/:id/split        (R24)
POST   /api/production/bundles/:id/reprint      (R19)
GET    /api/my-work                             contractor home (8.3)
CRUD   /api/masters/loss-reasons                (crudRouter)
GET    /api/reports/...                         section 9, through the registry
```

Keep `/packages/scan/:code`, `/garments/scan/:code` and `/fg-cartons/scan/:code` working; their screens can move to `/api/scan/:code` over time.

---

## 14. Migration and backfill

All changes are additive. Write each step as a migration plus a data script, and list them in the Phase 0 note.

1. **Enums and columns.**
2. **Holders.** Every `IN_STOCK` package gets `holderKind = STORE`, `holderId = warehouseId`.
3. **`trace_links` backfill** from what exists:
   - GRN and CGRN rolls → their packages;
   - package splits and merges (`parentId`, `mergedIntoId`);
   - lay → bundle (`ProductionBundle.cuttingOrderId`);
   - bundle splits before 12 Nov 2026 (`ProductionBundle.parentId`);
   - bundle → garment (`Garment.bundleId`);
   - garment → carton (`FgCartonLine`);
   - carton and garment → delivery challan.
   Report counts per link type.
4. **Contractors on old events.** Match `WipEvent.personName` and `CuttingOrder.cutterName` to `Contractor` with `canonicalCutter`. Set `contractorId` only on an exact, unambiguous match. List the rest for a person to map.
5. **Packages issued before this build** stay `EMPTY`. No custody is invented for the past.
6. **Seed.** `WL` number series in the core seed; loss reasons in the demo seed; `trackOnFloor` on for fabric categories in the demo seed.

Run on a copy of live data first, and report what changed.

---

## 15. Build phases

**One branch and one PR per phase.** Each phase leaves the app working.

**Phase 0 — Design note and plan.** No code.

- Write `docs/16-sticker-tracking.md` (`docs/15` is taken by Job Work Out). It holds:
  - the exact Prisma diff;
  - the migration and backfill plan, with the counts a dry run on a copy of live data gives;
  - how `REGROUP` fits `postEvent`'s rules;
  - the login choice for contractors (R35) and the camera library (8.1), each with its reason;
  - how this build and the Job Work Out build share `floor.service.ts` without stepping on each other;
  - answers or defaults for section 18.
- **Stop and wait for review.**

**Phase 1 — Scan anything, see its history.** `resolve.ts`, `GET /api/scan/:code`, `trace_links` with backfill, lineage, the sticker page `/s/[code]`, Track & trace for bundles, lays and wash lots, QR links on new prints, scanner mode in `Scanner.tsx`.

*Accept when:* S6 and S9 pass; every existing sticker kind opens from one scan box; the backfill check reports no link that disagrees with a typed FK.

**Phase 2 — Rolls through cutting.** `trackOnFloor`, `ON_FLOOR`, hand-overs and count-in, rolls-recorded lays, bundles by ply range, same-code end-bit returns, declare waste, settle, roll reconciliation report.

*Accept when:* S1, S2 and S3 pass, along with E1–E15, E19, E31–E33, and `tools/check-production-floor.ts` and `tools/check-packet-fifo.ts` still pass.

**Phase 3 — Contractors scan bundles.** Contractor login and scope, `/my-work`, `contractorId` on every event, scan boxes in every floor dialog, bundle stickers with QR.

*Accept when:* S5 and S7 pass, along with E16–E20, E27–E30, E35.

**Phase 4 — Process fields.** Template editor, validation, phone forms, the stage sum (R32).

*Accept when:* S8 passes; an old event reads the same after its template changes.

**Phase 5 — Wash lots and bundle split.** `REGROUP`, wash lot screens and tag, authorised split.

*Accept when:* S4 passes, along with E21–E24, E34.

**Phase 6 — Reports.** Section 9.

*Accept when:* S10 passes: every report reconciles to the ledgers it reads.

**Phase 7 (optional) — Offline saves.** A queue on the phone (IndexedDB) that sends each saved scan with its client key when the signal returns; the server re-checks every balance and returns refusals to a "Could not save" list.

---

## 16. Tests

Add `tools/check-sticker-tracking.ts`. Unit-test `resolve.ts`, `layFigures.ts` and `captureFields.ts`. Each scenario runs on test data and checks packages, moves, hand-overs, floor ledger entries, trace links and report figures.

**S1 — One roll through cutting.**

Roll `PK-0812`, white poplin, 120.00 m, lot L017, on GRN-2627-0031. MO-2627-0001, marker 9.20 m, ratio S1 M2 L2 XL1 (6 a ply), bundle size 12.

1. **Issue** to CON-003 for the MO. The package is `ON_FLOOR`, in transit, 120.00 m. The stock ledger issue is as today.
2. **Count in** 119.40 m. The hand-over holds **0.60 m short**. The package holds 119.40 m with CON-003.
3. **Lay** `CUT/0001/01`: 12 plies → used **110.40 m**; damaged **1.20 m** (Weaving flaw → supplier); end-bit **7.80 m**. 110.40 + 1.20 + 7.80 = 119.40 ✓.
4. **Pieces** S 12, M 24, L 24, XL 12 = **72**; 1 L rejected → **71** in 6 bundles: B001 S 12, B002 M 12, B003 M 12, B004 L 12, B005 L 11, B006 XL 12. Each bundle plies 1–12, linked to PK-0812.
5. **Return** the end-bit: the **same** PK-0812 is `IN_STOCK` with 7.80 m.
6. **Roll reconciliation**: 120.00 issued = 110.40 used + 1.20 damaged + 7.80 returned + 0.60 short. Unaccounted **0.00**.
7. **Consumption**: (110.40 + 1.20) ÷ 72 = **1.55 m a piece**.

**S2 — Lay refused.** In S1, end-bit typed as 6.80 m: refused with "110.40 + 6.80 + 1.20 = 118.40 m, but 119.40 m was counted in".

**S3 — Two rolls on one lay.** Roll A 60.00 m, roll B 45.20 m, both counted in. Marker 9.20 m, 6 a ply.

- A: 6 plies (plies 1–6) = 55.20 m used, 4.50 end-bit, 0.30 damaged → 60.00 ✓.
- B: 4 plies (plies 7–10) = 36.80 m used, 8.40 end-bit → 45.20 ✓.
- Pieces: 10 plies × 6 = **60**: S 10, M 20, L 20, XL 10.
- **One-roll setting on:** 12 bundles, each of 6 (from A) or 4 (from B), each linked to one roll.
- **One-roll setting off, bundle size 10:** 6 bundles of 10, each linked to A (6 plies) and B (4 plies).

**S4 — Wash lot.** B004 (11 L) and B005 (11 L) into `WL-0007`: 22 in. Close: 21 out, 1 rejected (Shade variation). New bundle `B013` of 21. Links: B004 → WL-0007 (11), B005 → WL-0007 (11), WL-0007 → B013 (21). The floor ledger for size L sums to zero over the event.

**S5 — Contractor scope.** CON-005 signs in: sees B004 in transit to them; counting in B006 (with CON-003) returns 403; values come back null.

**S6 — Trace.** From `G-00004507` (made from B013), lineage up returns B013 → WL-0007 → B004, B005 → CUT/0001/01 → PK-0812 → GRN-2627-0031. From PK-0812, lineage down returns the lay, B001–B006, WL-0007, B013 and the garments.

**S7 — Repeats and locks.** The same count-in sent twice makes one hand-over count. Two count-ins of one roll at once: one succeeds, one is refused.

**S8 — Process fields.** Washing's template: recipe (choice), load no. (text), shrinkage length % and width % (number, 0–15). A save with shrinkage 20 is refused. After the label "Load no." is renamed, the old event still reads "Load no.".

**S9 — Old stickers.** `PK-000123`, `123`, `pk 123`, a phone link to `/s/PK-0123`, a supplier barcode and a job-work roll key all resolve to the same package. `g-1234` and a link to `/s/G-00001234` resolve to the garment.

**S10 — Reports reconcile.** After S1–S4, roll reconciliation equals the package moves; stage yield equals `balancesOf`; the live WIP map lists exactly the open packages and bundles; the difference log has the 0.60 m short (supplier), 1.20 m damage (supplier), 1 rejected L at cutting and 1 shade-off at the wash.

---

## 17. Definition of done

- [ ] All rules R1–R41 are enforced in services and covered by tests. S1–S10 and E1–E36 pass.
- [ ] G1–G9 are closed, each with a test that failed before.
- [ ] `tools/check-sticker-tracking.ts`, `tools/check-production-floor.ts`, `tools/check-packet-fifo.ts`, `tools/check-fg-cartons.ts` and `tools/check-garment-tag-transfers.ts` pass. Both apps type-check.
- [ ] Every phone screen works at 360 px wide, in light and dark themes, with a scanner in scanner mode and with the camera.
- [ ] Every route is guarded, every write audited, money hidden from contractors and from anyone who may not see it.
- [ ] No literal URLs, tolerances, thresholds, reasons or company names in code.
- [ ] Stickers checked printed on the label printer at 75 × 50 mm and 50 × 25 mm, and scanned by a phone camera and a 2D scanner.
- [ ] `docs/16-sticker-tracking.md` is updated to "as built", with what is left and the open questions.
- [ ] The backfill was run on a copy of live data, with the result reported.

---

## 18. Questions to settle

Use the default until each is answered, and record the answer in `docs/16`.

| # | Question | Ask | Default until answered |
|---|---|---|---|
| Q1 | Do contractors scan on their own phones, or does our supervisor scan for them? | Production | Both: supervisor mode first, contractor logins as phones are ready |
| Q2 | Does a roll stay ours, in the cutter's custody, until it is laid? | Production, accounts | Yes; accounts unchanged |
| Q3 | Does the cutting floor bundle by ply range from one roll? | Cutting master | Yes ("Bundles keep to one roll" on) |
| Q4 | Washing: re-bundle under new stickers, or sew a washable QR label per garment at stitching? | Production, principals | Re-bundle (wash lots) |
| Q5 | Loss norms per process, and who sets them | Production manager | None until set; differences are still recorded |
| Q6 | Who may settle a difference and write it off, and up to what value? | Principals | `inventory:approve` / `production:approve`, not the raiser |
| Q7 | Which categories stay tracked after issue? | Store | Fabric only |
| Q8 | Which stages get handheld scanners, which use phones? | Production (Barcode plan) | Phones everywhere; scanners at the store and cutting |
| Q9 | Phone language for contractors | Production | English, with plain words; labels kept in one file for a later translation |
| Q10 | Label stock for bundle tickets going outside and to the wash | Production | Synthetic (PP or Tyvek) with a resin ribbon |
| Q11 | Contractor login: phone + PIN or email and password? | Team | Phase 0 decides (R35) |

Build it so that a cutter with a phone can record a lay in under a minute, and a manager can open any sticker and see where every metre and every piece went.
