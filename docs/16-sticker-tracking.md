# 16 — Sticker tracking: Phase 0 design note

**Status:** Phase 0 **approved on 11 Dec 2026** (#146), with the review's changes made in this revision: loss reasons per floor entry (§2.7, §4.4), custody before contractors are in the master (§5.1), sign-in phones in E.164 (§5.2), and the answers in §11. Phase 1 is built on `feat/sticker-tracking-phase-1` (§13); it is not on live. This note itself changes no schema, migration, seed or app code.
**Spec:** [`docs/16a-sticker-tracking-prompt.md`](16a-sticker-tracking-prompt.md), the master build prompt, version 1, written against `3f8e091` and kept beside this note. Where this note departs from it, it says so and why.
**Checked against:** `main` at `3f8e091` (#145, 11 Dec 2026). Main has not moved since the prompt was written.
**Data:** a copy of live taken 11 Dec 2026 at 12:57 IST, restored into a local scratch database (§3.1). Nothing was run on live.
**Written:** 11 Dec 2026.

The build adds one identity chain (roll → lay → bundle → wash lot → garment) on top of the stickers and the floor ledger that exist. It keeps the stock ledger and the floor ledger exactly as they post today. The backfill is small on live: live has no production yet, so it writes 532 links (Phase 1) and 532 holders (Phase 2) and nothing else.

Seven points depart from the prompt, each explained below:

1. The scan resolver looks codes up in their tables instead of matching prefixes, because bundle and document numbers carry brand prefixes (§1.2, F1–F3).
2. `REGROUP` happens only when a wash lot is closed, not when it is started (§4).
3. Each damaged, rejected or short row of the floor ledger, and each package loss, names its loss reason, which R33 needs and §6 of the prompt leaves out (F8). The reason is per row, not per event, because one save can carry pieces with different reasons.
4. There is no garment → carton link: cartons hold counts, not garments. The chain ends at the garment (F4).
5. Contractors sign in with phone + PIN, the phone kept in E.164, and `users.email` becomes optional (§5.2).
6. Until a cutter is in the Contractors master, rolls issued to cutting are held by the Cutting department, and a lay accepts them (§5.1).
7. The sticker link has no fallback to `FRONTEND_URL`. Until the company's own domain is set, new QR codes carry the bare code (§9).

---

## 1. The prompt against today's code

### 1.1 Section 1's code table

Every file, model, function and route named in section 1 exists on `main` at `3f8e091`, under the name given. The checks ran against the code, not the prompt's summary of it. These differ in detail from what the prompt says:

| The prompt says | Today's code | What it changes |
|---|---|---|
| `onceFor` with `StockRequest` in `packages.routes.ts` | Defined in `apps/api/src/lib/onceFor.ts`; `packages.routes.ts` uses it | Nothing |
| `requisition.service.ts` | 42 lines, no issue logic. Packages are issued against a requisition in three places: `POST /packages/:id/issue` (one sticker), `POST /packages/outward/apply` (stickers scanned onto an issue, transfer or DC), and the automatic oldest-first follow in `stock.service.ts` when stock leaves by quantity. `customerGrn.service.ts` and `transitTransfer.service.ts` also take from packages, but those are not requisition issues | R2 hooks into the first three, only when the outward is a requisition issue for an MO |
| Floor returns (G2, R15) | Made in `routes/inventory.routes.ts`; their stickers come from `autoStickers` with `sourceType MR_RETURN` | R15 changes that route and `autoStickers` (§3.2, Phase 2) |
| "Undo a lay … calls the existing cutting cancel" (R17) | `cancelCutting`, behind `POST /production/cutting/:id/cancel`. It sets `CANCELLED` and deletes nothing | `onDelete: Restrict` on the new lay rows is safe |
| Floor dialogs: `NewTransferDialog`, `CountInDialog`, `WorkDialog`, … | The bundle rows of most dialogs come from one shared component, `BundleQtyTable.tsx`. There are also `SendOnDialog`, `SendBackDialog`, `ReworkDoneDialog`, `SettleDialog` and `SizeChangeDialog` | The bundle scan box goes into `BundleQtyTable` once (Barcode plan gap 4), so every dialog gets it |
| Permissions `inventory:create`, `production:approve` (§10) | Per screen since #79. `requirePermission(module, action)` checks the screen that owns the address in `accessCatalog.ts` | Mapped to screen keys in §8 |
| "Choose the camera library in Phase 0" (§8.1) | `Scanner.tsx` already reads codes by camera with `@zxing/browser`, imported only when the camera opens | §6 |
| Contractor login with "rate limits and a lockout" (R35) | `POST /auth/login` allows 10 failed tries per account and 100 per address in 15 minutes (`express-rate-limit`). No lockout counter is stored | PIN login adds a stored lockout (§5.2) |
| Project docs "Barcode Integration", "Job Work Module", "BOM Explosion" | Not in the repo. The Barcode Integration Plan (Claude Doc) was read for gaps 1 and 4. The Job Work Out design is `docs/15-job-work-out.md` on branch `docs/job-work-out-phase0` | §7 |

### 1.2 Facts that change the design

- **F1. Bundle codes do not all start with `MO-`.** A bundle's code is its MO number plus `-B001` (`cutting.service.ts`), and MO numbers carry the brand prefix since brand-wise numbering: `LDC-2627-0192-B001`. On the demo, 26 of 64 bundles do not match the prompt's `MO-\d{4}-\d{4}-B\d+`.
- **F2. Lay numbers** come from `nextChallanNo` and read `CUT/2627-0001/01`, not `CUT/0001/01`.
- **F3. Document number prefixes are editable** (Settings → Numbering) and brand-wise. So the resolver uses fixed patterns only for the code counters that never change form: `PK-` (`stock_package_code_seq`), `G-` (`garment_code_seq`) and `CT-` (`fg_carton_code_seq`). Every other code (bundle, lay, wash lot, document) is found by an exact lookup in its table, in a fixed order. Old 6-digit package codes, bare digits, supplier barcodes and job-work roll keys keep working through `scanWhere`.
- **F4. There is no garment → carton link.** `FgCartonLine` holds item × size × grade × quantity, not garments, and `Garment` has no carton field. The backfill step "garment → carton (`FgCartonLine`)" has nothing to read. **Decided 11 Dec 2026:** packers do not scan tags into cartons for now, so the chain ends at the garment. S6 stops at `G-…`, and a carton is linked to its challan and order only.
- **F5. Rolls → packages.** `StockPackage.grnRollId` exists only since #143 (merged this morning); live's 393 GRN packages have none. `CustomerGRNRoll` has no package link at all; its packages match by roll key or barcode (139 of 139 on live). The backfill links the document to the package (by `sourceRef`), and the roll's lot stays on the package.
- **F6. The Contractors master is empty**, on live (0) and on the demo (0). Floor events and lays carry contractor names as free text. On the demo, 9 distinct names are typed on 84 of its 98 floor events and on its 31 lays; none matches the master. A lay needs its rolls held by the cutter, so until cutters are in the master, rolls issued to cutting are held by the Cutting department (§5.1).
- **F7. Live has no production yet:** 0 MOs, 0 lays, 0 bundles, 0 floor events, 0 garments, 0 cartons, 0 delivery challans. If Phase 2 is live before the first live cutting, no live lay will ever be "rolls not recorded" (R18 only applies to the demo).
- **F8. No loss reason in the floor ledger or on package moves.** `WipEvent.reason` is one free-text line for the whole save, and `StockPackageMove` has none. R33 needs every difference to name a reason and who pays. One save can carry damaged and rejected pieces with different reasons, so the reason goes on each row: `WipEntry.lossReasonId` on the `DAMAGED`, `REJECTED` and `SHORT` rows (§2.7, §4.4), and `StockPackageMove.lossReasonId` on package losses. The prompt's §6.8 lists neither.
- **F9. `TraceLink.eventId` must be required.** With `eventId String?`, the unique key `(eventType, eventId, parentCode, childCode)` lets duplicates in, because Postgres treats two NULLs as different. Every link has a source row (the backfill uses the source row's id), so `eventId` is required.
- **F10. `users.email` is required and unique.** Contractors rarely have one. **Decided 11 Dec 2026:** it becomes optional (§5.2).

---

## 2. The exact Prisma diff

Conventions followed: `Decimal(10, 3)` for package quantities (as `StockPackage.qty`), `Decimal(12, 3)` for trace quantities (as the prompt), `onDelete: Restrict` for links to documents and masters, `///` comments in the schema's own voice, snake_case `@@map`. Each line says the phase whose migration adds it. Lines marked `// + new` are added; everything else in a changed model stays as it is.

### 2.1 Enums

```prisma
enum PackageStatus {
  IN_STOCK
  EMPTY
  SPLIT
  VOID
  MERGED
  ON_FLOOR    // + new (Phase 2): issued to the floor and still tracked (R2)
}

enum PackageMoveType {
  // EARMARKED … EDITED unchanged
  HANDED_OVER // + new (Phase 2): sent to another holder; qty 0, the package still holds what it held
  COUNTED_IN  // + new (Phase 2): the receiver's count; qty = counted − sent (0 when they agree)
  CONSUMED    // + new (Phase 2): laid on a lay, −used
  LOSS        // + new (Phase 2): damaged, short written off, or declared waste
  RETURNED    // + new (Phase 2): back in a store under the same code
}

enum WipEventType {
  // CUT … REVERSAL unchanged
  REGROUP     // + new (Phase 5): a wash lot's pieces relabelled into new bundles (§4)
}

/// + new (Phase 1)
enum TraceKind {
  DOCUMENT
  PACKAGE
  LAY
  BUNDLE
  WASH_LOT
  GARMENT
  CARTON
}

/// + new (Phase 2)
enum HolderKind {
  STORE
  DEPARTMENT
  CONTRACTOR
  VENDOR
}

/// + new (Phase 2)
enum HandoverStatus {
  IN_TRANSIT
  COUNTED
  CANCELLED
}

/// + new (Phase 2): who bears a loss with this reason (R33, R34)
enum LossPaidBy {
  SUPPLIER
  CONTRACTOR
  VENDOR
  US
}

/// + new (Phase 2)
enum LossAppliesTo {
  FABRIC
  PIECES
  BOTH
}

/// + new (Phase 5)
enum WashLotStatus {
  OPEN
  WASHED
  CLOSED
  CANCELLED
}
```

### 2.2 `TraceLink` (Phase 1)

```prisma
/// One step of the identity chain: a parent sticker or document and a child
/// made from it (R30). Written in the same transaction that makes the child.
/// Never deleted: an undo sets reversedAt. Typed links that already exist
/// (Garment.bundleId, StockPackage.parentId, ProductionBundle.parentId) stay;
/// new code writes both, and a check script proves they agree.
model TraceLink {
  id         String    @id @default(cuid())
  parentKind TraceKind
  /// GRN-2627-0031, PK-0812, CUT/2627-0001/01, LDC-2627-0192-B004, WL-2627-0007, G-00004501, CT-0042
  parentCode String
  childKind  TraceKind
  childCode  String
  /// Metres from a roll, plies, pieces.
  qty        Decimal   @db.Decimal(12, 3)
  /// The unit's code as in Units of Measure: m, kg, ply, pcs.
  uom        String
  /// GRN, CGRN, STOCK_IN, OPENING, JW_RETURN, FLOOR_RETURN, SPLIT, MERGE, LAY, BUNDLE, BUNDLE_SPLIT, WASH_IN, WASH_OUT, TAG, PACK, DISPATCH
  eventType  String
  /// The row that made the link (a package, cutting order, bundle, event…). Required so the unique key holds (F9).
  eventId    String
  reversedAt DateTime?
  createdAt  DateTime  @default(now())

  @@unique([eventType, eventId, parentCode, childCode])
  @@index([parentKind, parentCode])
  @@index([childKind, childCode])
  @@map("trace_links")
}
```

The lineage walks `(kind, code)` pairs, not codes alone. Today no code is shared between packages, bundles, garments and cartons (0 clashes on live and on the demo). But document prefixes are editable (F3), so two kinds could one day print the same text.

### 2.3 `StockPackage`, `StockPackageMove`, `ItemCategory` (Phase 2)

```prisma
model StockPackage {
  // … every existing field unchanged …
  /// Who has it now (R1). IN_STOCK: STORE + its warehouseId (warehouseId itself is kept as it is).
  holderKind     HolderKind?                                   // + new
  /// A warehouse, department, contractor or supplier id, by holderKind. No foreign key: it points at four tables.
  holderId       String?                                       // + new
  heldSince      DateTime?                                     // + new
  /// The order an ON_FLOOR package was issued for.
  heldForMoId    String?                                       // + new
  heldForMo      ManufacturingOrder? @relation("PackagesHeldFor", fields: [heldForMoId], references: [id], onDelete: Restrict) // + new
  /// Set while it is in transit: the hand-over waiting for its count-in.
  openHandoverId String?            @unique                    // + new
  openHandover   PackageHandover?   @relation("PackageOpenHandover", fields: [openHandoverId], references: [id], onDelete: SetNull) // + new
  handovers      PackageHandover[]  @relation("PackageHandovers") // + new
  layRolls       CuttingLayRoll[]                              // + new

  @@index([holderKind, holderId, status])                      // + new
  @@index([heldForMoId])                                       // + new
}

model StockPackageMove {
  // … every existing field unchanged …
  /// Who held the package when this happened: "where it was found" for a difference (R33).
  holderKind   HolderKind?                                     // + new
  holderId     String?                                         // + new
  /// The reason for a LOSS, or for a short settled on a hand-over (F8).
  lossReasonId String?                                         // + new
  lossReason   LossReason? @relation(fields: [lossReasonId], references: [id], onDelete: Restrict) // + new
}

model ItemCategory {
  // … every existing field unchanged …
  /// "Keep tracking after issue": a package of these items stays alive on the
  /// floor after a requisition issue (R2). Read through packageRules, up the
  /// parent chain, the same way trackPackages is.
  trackOnFloor Boolean @default(false)                         // + new
}
```

### 2.4 `PackageHandover` (Phase 2)

```prisma
/// One package handed from one holder to another. The sender's count and the
/// receiver's are kept apart, as ProcessTransferLine does for bundles, and a
/// difference is held until settled (R4–R7). A settlement is a package move
/// (LOSS, or CORRECTED for "found") pointing here, so the history stays in moves.
model PackageHandover {
  id                      String         @id @default(cuid())
  packageId               String
  package                 StockPackage   @relation("PackageHandovers", fields: [packageId], references: [id], onDelete: Restrict)
  fromKind                HolderKind
  fromId                  String
  toKind                  HolderKind
  toId                    String
  /// The order it was issued for, when there is one.
  moId                    String?
  mo                      ManufacturingOrder? @relation("PackageHandoversFor", fields: [moId], references: [id], onDelete: Restrict)
  sentQty                 Decimal        @db.Decimal(10, 3)
  receivedQty             Decimal?       @db.Decimal(10, 3)
  shortQty                Decimal        @default(0) @db.Decimal(10, 3)
  excessQty               Decimal        @default(0) @db.Decimal(10, 3)
  settledQty              Decimal        @default(0) @db.Decimal(10, 3)
  /// Why it was short, once settled as a claim or a write-off.
  lossReasonId            String?
  lossReason              LossReason?    @relation(fields: [lossReasonId], references: [id], onDelete: Restrict)
  status                  HandoverStatus @default(IN_TRANSIT)
  /// The requisition, floor return or job-work challan it went on.
  referenceType           String?
  referenceId             String?
  referenceNumber         String?
  sentAt                  DateTime       @default(now())
  sentById                String
  sentBy                  User           @relation("HandoversSent", fields: [sentById], references: [id], onDelete: Restrict)
  receivedAt              DateTime?
  receivedById            String?
  receivedBy              User?          @relation("HandoversReceived", fields: [receivedById], references: [id], onDelete: Restrict)
  /// The contractor it was counted in for, when a supervisor counted for them (R37).
  receivedForContractorId String?
  receivedForContractor   Contractor?    @relation("HandoversReceivedFor", fields: [receivedForContractorId], references: [id], onDelete: Restrict)
  scanned                 Boolean        @default(false)
  clientKey               String?        @unique
  createdAt               DateTime       @default(now())
  updatedAt               DateTime       @updatedAt

  openOn StockPackage? @relation("PackageOpenHandover")

  @@index([packageId, sentAt])
  @@index([toKind, toId, status])
  @@index([referenceType, referenceId])
  @@map("package_handovers")
}
```

### 2.5 `LossReason` (Phase 2)

```prisma
/// Why something was lost, damaged, rejected or short, and who bears it
/// (R33, R34). Recorded only: no money moves from it in this build.
model LossReason {
  id        String        @id @default(cuid())
  name      String        @unique
  paidBy    LossPaidBy
  appliesTo LossAppliesTo @default(BOTH)
  sortOrder Int           @default(0)
  isActive  Boolean       @default(true)
  createdAt DateTime      @default(now())
  updatedAt DateTime      @updatedAt

  packageMoves StockPackageMove[]
  handovers    PackageHandover[]
  layRolls     CuttingLayRoll[]
  wipEntries   WipEntry[]

  @@map("loss_reasons")
}
```

The prompt's R15 names an "End-bit waste" reason in code, and its definition of done forbids reasons written into code. So the reason used when an end-bit is declared waste is a setting: the user picks it from the loss reasons (§9).

### 2.6 Cutting: `CuttingLayRoll`, `CuttingOrder`, `ProductionBundle` (Phase 2, Phase 3, Phase 5)

```prisma
/// One roll laid on a rolls-recorded lay (R8–R14). The roll must balance:
/// receivedQty = usedQty + endBitQty + damageQty + shortQty, within the lay tolerance.
model CuttingLayRoll {
  id             String       @id @default(cuid())
  cuttingOrderId String
  cuttingOrder   CuttingOrder @relation(fields: [cuttingOrderId], references: [id], onDelete: Restrict)
  packageId      String
  package        StockPackage @relation(fields: [packageId], references: [id], onDelete: Restrict)
  /// The order it was laid in: 1, 2, 3…
  seq            Int
  /// Ply numbers across the lay: roll 1 plies 1–6, roll 2 plies 7–10.
  plyFrom        Int
  plyTo          Int
  plies          Int
  /// What the cutter held of it when the lay began.
  receivedQty    Decimal      @db.Decimal(10, 3)
  /// Worked out and stored at save: plies × marker length + plies × end allowance.
  usedQty        Decimal      @db.Decimal(10, 3)
  endBitQty      Decimal      @default(0) @db.Decimal(10, 3)
  damageQty      Decimal      @default(0) @db.Decimal(10, 3)
  damageReasonId String?
  damageReason   LossReason?  @relation(fields: [damageReasonId], references: [id], onDelete: Restrict)
  shortQty       Decimal      @default(0) @db.Decimal(10, 3)
  notes          String?
  createdAt      DateTime     @default(now())

  @@unique([cuttingOrderId, packageId])
  @@unique([cuttingOrderId, seq])
  @@index([packageId])
  @@map("cutting_lay_rolls")
}

model CuttingOrder {
  // … every existing field unchanged …
  /// Metres per ply, from the job card; can be changed on the lay.
  markerLength  Decimal?         @db.Decimal(8, 3)             // + new (Phase 2)
  /// False for every lay made before this build: their fabric figures stay typed (R18).
  rollsRecorded Boolean          @default(false)               // + new (Phase 2)
  layRolls      CuttingLayRoll[]                               // + new (Phase 2)
}

model ProductionBundle {
  // … every existing field unchanged …
  /// Plies across the lay this bundle was cut from (R13).
  plyFrom       Int?                                           // + new (Phase 2)
  plyTo         Int?                                           // + new (Phase 2)
  /// How often its sticker has been printed. A reprint keeps the code (R19).
  printCount    Int       @default(0)                          // + new (Phase 3)
  lastPrintedAt DateTime?                                      // + new (Phase 3)
  /// The wash lot it was made out of (R26).
  washLotId     String?                                        // + new (Phase 5)
  washLot       WashLot?  @relation(fields: [washLotId], references: [id], onDelete: Restrict) // + new (Phase 5)

  @@index([washLotId])                                         // + new (Phase 5)
}
```

### 2.7 Floor events, processes, users, contractors (Phase 3, Phase 4, Phase 5)

```prisma
model WipEvent {
  // … every existing field unchanged; personName stays for old rows and for names not in the master …
  /// Who did the work: the signed-in contractor, or the one a supervisor picked (R23, R37).
  contractorId String?                                         // + new (Phase 3)
  contractor   Contractor? @relation("WipEventContractor", fields: [contractorId], references: [id], onDelete: Restrict) // + new (Phase 3)
  /// Whether the bundle was scanned, rather than picked or typed.
  scanned      Boolean     @default(false)                     // + new (Phase 3)
  /// The phone's clock when it was recorded; createdAt is the server's.
  capturedAt   DateTime?                                       // + new (Phase 3)
  /// The process's own fields, each saved with the label and unit it had: [{ key, label, unit, value }] (R31).
  data         Json?                                           // + new (Phase 4)
  washLotId    String?                                         // + new (Phase 5)
  washLot      WashLot?    @relation(fields: [washLotId], references: [id], onDelete: Restrict) // + new (Phase 5)

  @@index([contractorId, eventDate])                           // + new (Phase 3)
  @@index([washLotId])                                         // + new (Phase 5)
}

model WipEntry {
  // … every existing field unchanged …
  /// Why these pieces are damaged, rejected or short, and so who bears them (F8, R33).
  /// Only on DAMAGED, REJECTED and SHORT rows: postEvent refuses it on any other bucket (§4.4).
  lossReasonId String?                                         // + new (Phase 3)
  lossReason   LossReason? @relation(fields: [lossReasonId], references: [id], onDelete: Restrict) // + new (Phase 3)

  @@index([lossReasonId])                                      // + new (Phase 3)
}

model Operation {
  // … every existing field unchanged (Job Work Out adds its own fields here too, §7) …
  /// The fields recorded at this process (R31): [{ key, label, type, unit?, options?, required, min?, max?, appliesAt }].
  captureFields Json?                                          // + new (Phase 4)
}

model User {
  // … every existing field unchanged …
  /// Was String @unique. Optional so a contractor's login needs no email address (§5.2, approved 11 Dec 2026). Office users still sign in by email.
  email          String?     @unique                           // changed (Phase 3)
  /// A contractor's own login: the user sees only that contractor's work (R35, R36).
  contractorId   String?     @unique                           // + new (Phase 3)
  contractor     Contractor? @relation("ContractorLogin", fields: [contractorId], references: [id], onDelete: Restrict) // + new (Phase 3)
  /// The sign-in phone in E.164 (+919876543210), set with the PIN; empty for everyone else (§5.2).
  /// `phone` stays as typed, for showing and printing.
  pinPhone       String?     @unique                           // + new (Phase 3)
  /// Phone + PIN sign-in (§5.2). Hashed like passwords.
  pinHash        String?                                       // + new (Phase 3)
  pinFailedCount Int         @default(0)                       // + new (Phase 3)
  pinLockedUntil DateTime?                                     // + new (Phase 3)
  handoversSent     PackageHandover[] @relation("HandoversSent")     // + new (Phase 2)
  handoversReceived PackageHandover[] @relation("HandoversReceived") // + new (Phase 2)
  washLotsCreated   WashLot[]         @relation("WashLotsCreated")   // + new (Phase 5)
}

model Contractor {
  // … every existing field unchanged …
  login          User?             @relation("ContractorLogin")      // + new (Phase 3)
  wipEvents      WipEvent[]        @relation("WipEventContractor")   // + new (Phase 3)
  handoversFor   PackageHandover[] @relation("HandoversReceivedFor") // + new (Phase 2)
  washLots       WashLot[]         @relation("WashLotContractor")    // + new (Phase 5)
}

model ManufacturingOrder {
  // … every existing field unchanged …
  packagesHeldFor  StockPackage[]    @relation("PackagesHeldFor")     // + new (Phase 2)
  packageHandovers PackageHandover[] @relation("PackageHandoversFor") // + new (Phase 2)
  washLots         WashLot[]         @relation("WashLots")            // + new (Phase 5)
}

model MOStep {
  // … every existing field unchanged …
  washLots WashLot[] @relation("WashLotStep")                         // + new (Phase 5)
}

model Supplier {
  // … every existing field unchanged …
  washLots WashLot[] @relation("WashLotVendor")                       // + new (Phase 5)
}
```

### 2.8 `WashLot` (Phase 5)

```prisma
/// Bundles of one order washed together (R25, R26). Its code comes from the
/// WL number series (nextDocumentNumber), so it reads like the order's other
/// documents. Pieces in and out are never stored: they are the floor ledger's
/// REGROUP entries and the work recorded on the new bundles (§4).
model WashLot {
  id            String             @id @default(cuid())
  code          String             @unique
  moId          String
  mo            ManufacturingOrder @relation("WashLots", fields: [moId], references: [id], onDelete: Restrict)
  /// The washing step on the order's route.
  stepId        String
  step          MOStep             @relation("WashLotStep", fields: [stepId], references: [id], onDelete: Restrict)
  vendorId      String?
  vendor        Supplier?          @relation("WashLotVendor", fields: [vendorId], references: [id], onDelete: Restrict)
  contractorId  String?
  contractor    Contractor?        @relation("WashLotContractor", fields: [contractorId], references: [id], onDelete: Restrict)
  recipe        String?
  status        WashLotStatus      @default(OPEN)
  startedAt     DateTime           @default(now())
  washedAt      DateTime?
  closedAt      DateTime?
  notes         String?
  printCount    Int                @default(0)
  lastPrintedAt DateTime?
  createdById   String
  createdBy     User               @relation("WashLotsCreated", fields: [createdById], references: [id], onDelete: Restrict)
  clientKey     String?            @unique
  createdAt     DateTime           @default(now())
  updatedAt     DateTime           @updatedAt

  bundles   ProductionBundle[]
  wipEvents WipEvent[]

  @@index([moId, status])
  @@map("wash_lots")
}
```

### 2.9 Outside the Prisma file

These go into the migration SQL only. (The PIN phone needs no raw SQL: `pinPhone` holds the normalised value, and its ordinary unique index is in the Prisma file. Postgres lets many rows leave it empty.)

- **The `WL` number series** (Phase 5): in `seed-core.ts` beside the other series, plus a migration that inserts it for every company that lacks it (the JWLOT pattern). Live has one company and no `WL` row.
- **The Contractor role** (Phase 3): in `seed-core.ts` (any install needs it), plus a migration that inserts it with `production.floor` view and create. `sticker/scope.ts` narrows that to the contractor's own work (R36).

---

## 3. Migration and backfill plan

### 3.1 The copy of live, and how the counts were taken

1. **The copy.** `tools/backup-db.ts` read live at 12:57 IST on 11 Dec 2026, taken by the sampling session before its migration: `LD ERP Backups/live-before-sample-recycle-bin-2026-12-11.json`. It is read-only by design: SELECTs in one repeatable-read transaction, with the sticker counters.
2. **A scratch database**, `lderp_restore_sticker` on the local Postgres (port 5433), brought to `main`'s migrations with `prisma migrate deploy`.
3. **The restore**, with `tools/restore-db.ts`, which refuses any host but `localhost` and any database not named `lderp_restore…`. Result: 196 tables, 5,161 rows, every table holding the backup's rows. Counters: `stock_package_code_seq` 706, `garment_code_seq` 120, `fg_carton_code_seq` unused.
4. **The dry run.** Read-only queries, inside a `READ ONLY` transaction, counted what each step below would write. Nothing was written to the copy beyond the restore, and nothing was run on live.
5. **The same queries on the demo** (`lderp_demo`, read-only). Live has no production, so the demo's counts prove the link types live does not have yet.

The backfill script itself is written in Phase 1 (`tools/backfill-trace-links.ts`). It prints what it would write and writes only with `--apply`. Before Phase 1's live migration it runs again on a fresh copy of live, and its counts are reported with the request for approval.

### 3.2 Migrations by phase

Rules, the same as Job Work Out's (`docs/15` §5.1):

- Hand-written SQL in `packages/database/prisma/migrations/<timestamp>_<name>/`, applied with `prisma migrate deploy` only. Never `migrate dev`, `db push`, reset or `prisma format`.
- Additive. The one relaxation is `users.email` dropping `NOT NULL` (approved 11 Dec 2026). Old code always fills it, so old code keeps working between the migration and the merge.
- New enum values go in a migration of their own: Postgres refuses a value used in the same transaction that adds it.
- Each phase's migration runs on a fresh copy of live first. Then, with "APPROVED FOR LIVE", it runs on live **before** its PR is merged, with a backup first. Each gets an entry in `MIGRATION-NOTES.md`.

| Phase | Migration | What it does |
|---|---|---|
| 1 | `…_sticker_trace_kind` | The `TraceKind` enum |
| 1 | `…_sticker_trace_links` | The `trace_links` table and its indexes |
| 2 | `…_sticker_custody_enums` | `ON_FLOOR`; the five new package move types; `HolderKind`, `HandoverStatus`, `LossPaidBy`, `LossAppliesTo` |
| 2 | `…_sticker_custody` | `stock_packages` holder fields; `stock_package_moves` holder and loss reason; `item_categories.trackOnFloor`; `cutting_orders.markerLength`, `rollsRecorded`; `production_bundles.plyFrom`, `plyTo`; tables `package_handovers`, `cutting_lay_rolls`, `loss_reasons` |
| 3 | `…_sticker_contractors` | `users.email` optional; `users.contractorId`, `pinPhone` (unique), `pinHash`, `pinFailedCount`, `pinLockedUntil`; `wip_events.contractorId`, `scanned`, `capturedAt`; `wip_entries.lossReasonId`; `production_bundles.printCount`, `lastPrintedAt`; the Contractor role |
| 4 | `…_sticker_process_fields` | `operations.captureFields`, `wip_events.data` |
| 5 | `…_sticker_regroup_enums` | `REGROUP`; `WashLotStatus` |
| 5 | `…_sticker_wash_lots` | The `wash_lots` table; `production_bundles.washLotId`; `wip_events.washLotId`; the `WL` series for every company |
| 6 | none expected | Reports read what exists. Any index a report needs comes with its own migration |

The prompt's §14 step 1 puts every enum and column in one migration. They are split by phase here so that each PR carries only its own migration (one branch and one PR per phase).

### 3.3 Data steps, with the dry-run counts

| Step (§14) | What it writes | Live copy, 11 Dec 12:57 | Demo (proof only) |
|---|---|---|---|
| 2. Holders | `holderKind = STORE`, `holderId = warehouseId`, `heldSince = createdAt` on every `IN_STOCK` package (Phase 2) | **532** packages, in 2 stores | 2,344 in 82 stores |
| 3. Document → package, GRN | `DOCUMENT GRN-… → PACKAGE`, qty = `initialQty`, by `sourceRef` (Phase 1) | **393** | 221 |
| 3. Document → package, CGRN | The same, from customer GRNs | **139** (all 139 also match their CGRN roll) | 1,074 (14 match a roll) |
| 3. Document → package, other inwards | `STOCK_IN`, `OPENING`, `JOB_WORK_RETURN`, `MR_RETURN` | 0 | 239, 1,501, 37, 42 |
| 3. Packages with no document | Old demo rows with `sourceType STOCK` and no `sourceRef`: no parent link, listed | 0 | 45 |
| 3. Package splits | `PACKAGE → PACKAGE` (`parentId`), event `SPLIT` | 0 | 324 |
| 3. Package merges | `PACKAGE → PACKAGE` (`mergedIntoId`), event `MERGE` | 0 | 90 |
| 3. Lay → bundle | `LAY → BUNDLE` (`ProductionBundle.cuttingOrderId`), qty = pieces | 0 | 64 |
| 3. Bundle splits before 12 Nov 2026 | `BUNDLE → BUNDLE` (`ProductionBundle.parentId`) | 0 | 0 |
| 3. Bundle → garment | `BUNDLE → GARMENT` (`Garment.bundleId`) | 0 | 0 (4 garments, none from a bundle) |
| 3. Garment → carton | No source (F4) | — | — |
| 3. Carton → challan | `CARTON → DOCUMENT DC-…` (`FgCarton.dcId`) | 0 | 61 |
| 3. Garment → challan | `GARMENT → DOCUMENT DC-…` (`Garment.dcId`) | 0 | 0 |
| 3. Package → requisition issue (added) | `PACKAGE → DOCUMENT MR-…` from `ISSUED` moves, so a package's story continues past the issue (G7). Not in §14; proposed | 0 | 844 moves on 715 packages; 72 have no document number and get none |
| 4. Contractors on old events | `contractorId` where `personName` / `cutterName` matches exactly one contractor (case and spacing ignored, as `canonicalCutter`) (Phase 3) | 0 events, 0 contractors | 9 names on 115 rows, 0 matched (the master is empty): all 9 listed for a person to map |
| 5. Packages issued before this build | Stay `EMPTY`. Nothing written | 0 | 634 |
| 6. Seed | `WL` in the core seed; loss reasons and `trackOnFloor` on fabric categories in the demo seed | `WL` free. 9 fabric categories, 175 packages in stock | `WL` free. 35 fabric categories |
| Check: code clashes across kinds | None may exist (§2.2) | 0 | 0 |

**On live the Phase 1 backfill writes 532 links: 393 GRN and 139 CGRN.** Phase 2 then writes 532 holders. Phases 3–5 find nothing to backfill on live today.

`trackOnFloor` on live is not switched on by a migration. The column defaults to off. The Phase 2 data script lists the 9 fabric categories (a category or its parent named "fabric", as `lib/fabric.ts` decides), and the store switches them on in Item Categories (question 5 in §11).

---

## 4. How `REGROUP` fits `postEvent`'s rules

### 4.0 Decision, 12 Dec 2026: a bundle keeps its sticker through washing

The owner's decision for Phase 5. It changes what §4.2 and §4.3 assumed:

- **One sticker from cutting to the end.** The bundle sticker made at cutting stays the same through every step to final production, washing included.
- **Each bundle washes in its own net bag**, with its sticker on a synthetic label that survives the wash (§10, Q10).
- **A wash lot only groups bundles.** It says which bundles went into one wash. They are counted out under their own codes, bundle by bundle, with what was done, damaged, rejected or short on each.
- **Re-bundling (`REGROUP`) happens only when the washer has mixed bundles**, and it needs a reason. It is then as §4.2 describes: the pieces leave the mixed bundles and go into new ones at the same place, and every place, line and size nets to zero.
- **Garment tags (`G-`) stay optional, per order**, as today (`tagGarments` on the order).

So §4.3's "Close wash lot" changes. By default it writes no `REGROUP`. It records each bundle's own result through the existing services, and a loss stays on the bundle it happened to, because each bundle is known. A `REGROUP` and new bundle codes come only from the "the washer mixed them" path, with its reason. S4 becomes the mixed case; the default case is tested as each bundle washed and counted out under its own code.

### 4.1 What `postEvent` enforces today

- **Always:** whole pieces; every bundle on the event's MO; nothing taken from a place that does not hold it, checked before anything is written; bundles holding two sizes counted size by size.
- **`CUT`:** only adds pieces.
- **`SIZE_CHANGE`:** every move names its size, and every place nets to zero.
- **`SPLIT`:** every place (step, unit, bucket, rework step) nets to zero; one colour line; pieces go only to brand-new bundles whose `parentId` is a giving bundle.
- **`REVERSAL`:** exempt, because it is an event's exact opposite.
- **Every other type:** each bundle nets to zero.

### 4.2 The `REGROUP` rule

`REGROUP` relabels pieces. It takes them out of the wash lot's bundles and puts them into new bundles, at the same place, in the same bucket and size. It works, sends or loses nothing. In `postEvent` it is a fifth branch, about 25 lines, next to `SPLIT`:

1. The event must name its wash lot (`washLotId`).
2. **Every place nets to zero.** This is the same check as `SPLIT`.
3. **Every MO line and size nets to zero at each place.** Sizes do not change in a wash (R26); a size change still goes through `SizeChange`. The check runs on the per-size parts `postEvent` already works out, so a bundle holding two sizes after a size change is handled.
4. **Giving bundles** each have an unreversed trace link to this wash lot. **Taking bundles** are brand new (no floor entries yet) and made from this lot (`washLotId`). No bundle both gives and takes.
5. All bundles are on one MO (already checked). Several colour lines of that MO may share a lot; rule 3 keeps each line's count.

**Undo** uses `reverseEvent` unchanged. Its `REVERSAL` moves the pieces back to the old bundles, but only while they are still in the new bundles where the regroup put them. The links get `reversedAt`. The new bundles stay on file, empty, and their sticker page reads "Undone".

### 4.3 How a wash lot uses it

This departs from R25's wording, "the pieces move into the wash step under the lot (`REGROUP` entries)". Every floor entry needs a bundle, and when a lot starts there is no new bundle yet to hold the pooled pieces. The pieces' move into the wash step already exists, too: the transfer card, with the sender's and receiver's counts kept apart.

- **Start wash lot.** Bundles reach the wash step the way they do today: a transfer card in-house (`dispatch`, then count in), or a job-work send to a wash unit (Job Work Out's path). Start scans bundles in hand at the wash step (`WIP`, or held by the unit). It writes the `WashLot` row and the bundle → lot links, with their pieces. A scanned bundle still `DONE` at the step before is sent with the existing `dispatch`, in the same transaction.
- **Close wash lot**, in one transaction:
  1. One `REGROUP` event at the wash place. Pieces leave each lot bundle's `WIP` and go into the new bundles' `WIP`, size by size. New bundles are made by size and the order's bundle size, their codes continuing the order's bundle numbers (`LDC-2627-0192-B013`).
  2. Work and losses on the new bundles through the existing services: `recordWork` in-house (done, damaged, rejected, each loss with a reason), `vendorReturn` for an outside wash unit. A size's losses sit on the last new bundle of that size, as a reject at any step stays on its bundle today. This invents no attribution to an old bundle: after pooling, nobody knows which bundle a shade-off came from.
  3. Before anything is written, size by size: in = out + damaged + rejected + short (R26).
- **Short in-house.** `recordWork` has no short today. R26 and R32 need one, so Phase 4 adds `short` to `recordWork` as `WIP → SHORT` at the step, settled as a transfer short is. Phase 5 uses it.

**S4 under this design.** `REGROUP`: B004 −11 L, B005 −11 L, B013 +22 L, so size L nets to zero. Then on B013: 21 done, 1 rejected (Shade variation, paid by the supplier). B013's sticker prints 21, the pieces that travel on, and its ledger shows 21 done and 1 rejected waiting for a decision. Agreed on 11 Dec 2026: rejects stay on the new bundle of their size, and an in-house wash short is a short at the step.

### 4.4 Loss reasons per row

One save can carry pieces with different reasons. On one Record work, a bundle might have 2 damaged (Stitching damage) and 1 rejected (Shade variation). So the reason lives on each floor ledger row, `WipEntry.lossReasonId`, not on the event.

**Floor ledger (`wip.service.ts`):**

- `Move` gains `lossReasonId?`. `postEvent` copies it onto the entries it writes.
- It is allowed only on moves into or out of `DAMAGED`, `REJECTED` or `SHORT`. On any other bucket, `postEvent` refuses it.
- `merge()` keys moves by place, size **and reason**, so two lots of one bundle's pieces with different reasons stay two rows. Balances are still kept by place only; the reason never splits a balance.
- `reverseEvent` copies each entry's reason onto its opposite, so an undo nets the same rows.

**Record work (`recordWork`).** Each line gains `damagedReasonId` and `rejectedReasonId`, and `shortReasonId` once Phase 4 adds `short` (§4.3).

- A line with damaged, rejected or short pieces must name the reason for each, from the active loss reasons for pieces. Refused otherwise: "B004: say why the 2 damaged pieces are damaged."
- The same bundle may appear on two lines with different reasons. `byBundle` combines lines only when the bundle and all its reasons match.
- The `+DAMAGED`, `+REJECTED` and `+SHORT` moves carry their line's reason. The event's free-text `reason` stays, as an optional note.

**Decide (`decide`).** Each line gains `lossReasonId`.

- It is required when pieces are found faulty after all (`DONE` → `DAMAGED` or `REJECTED`) and goes on the `+DAMAGED` or `+REJECTED` move.
- Deciding what happens to damaged or rejected pieces (rework, B-grade, write-off, pass) needs no new reason. The pieces keep the reason of the row that put them there.

**Transfer shorts.**

- At count-in (`receive`), each line may name a reason for its short; it is often unknown then.
- When a short is settled as lost (`settleShort`, outcome `LOST`), the reason is required, and it goes on the settle's `−SHORT` row.

**Outside units.** `vendorReturn` takes a reason per line for failed and damaged pieces in the same way. It is added after Job Work Out's changes to `vendorReturn` are on `main` (§7, rule 4).

**Difference log (R33).** One row per `+DAMAGED`, `+REJECTED` and `+SHORT` entry of an event that was not undone, with:

- the reason, and who pays (from the reason);
- where it was found (the step, and the unit when `vendorId` is set);
- who held the pieces (the event's contractor);
- its status: waiting, reworked, B-grade, written off or found.

A transfer short with no reason at count-in takes its reason from the write-off that settled it. Rows saved before Phase 3 show their free-text reason and "Reason not recorded".

---

## 5. Contractors: custody and login

### 5.1 Custody until cutters are in the master (Phase 2)

A lay needs its rolls held by its cutter (R8), but the Contractors master is empty on live (F6). Until a cutter is in the master, the Cutting department holds the rolls:

- **Issue.** A roll issued for cutting goes to a contractor only when the order's cutting step names one from the master (`MOStep.contractorId`), or one is picked under "To whom". Otherwise it goes to the **Cutting department**: `holderKind DEPARTMENT`, `holderId` = the cutting step's department (`MOStep.departmentId`). The hand-over and count-in are the same either way.
- **Lay.** A lay accepts rolls held by its cutter **or by that department**. A roll held by another contractor is still refused (E4), and so is a roll still in transit (E5).
- **Who answers for a difference.** A short or damage found within a lay is put against the holder: the department, while it holds the roll (R16, R33). The lay still keeps the cutter's name as typed (`cutterName`), so the reports can show it beside the department.
- **When the cutter is added.** Rolls already with the department stay there until they are laid, returned or handed on with the usual two scans. No custody is rewritten.

This needs no schema of its own: `HolderKind` already has `DEPARTMENT`. Question 6 (who fills the master) is now a Phase 2 question, but Phase 2 does not wait for it.

### 5.2 Login (R35)

**Decision: phone + PIN for contractor users. Office users keep email and password.**

Why:

- Contractors record work on a phone, on the floor, and many have no email address. The Contractor master already holds a phone number.
- A 6-digit PIN is typed in two seconds on a number pad. A password on a phone keyboard is slow, and it gets written down on the wall.
- A short PIN is the weaker secret, and the design contains that:
  - The contractor sees only what they hold or are owed (R36) and never a rupee (R38).
  - After the settings' number of wrong tries (default 5), the user is locked for a quarter of an hour (`pinFailedCount`, `pinLockedUntil`). This is on top of the per-account rate limiter that exists.
  - The PIN is hashed like a password, and an administrator resets it from Settings → People.

What it needs:

- A route, `POST /api/auth/pin-login { phone, pin }`, that returns the same tokens as `/login`.
- **Phones in E.164.** When a PIN is set, the phone typed (filled in from the contractor's master record) is normalised to E.164 (`+919876543210`) and stored in `users.pinPhone`, which is unique. Sign-in normalises what is typed the same way and looks up `pinPhone`. `users.phone` stays as typed.
  - **The normaliser** is one pure function, `toE164(raw, defaultCode)` in `apps/api/src/lib/phone.ts`, unit-tested. It keeps the digits. A leading `+` or `00` means the number already carries its country code. Otherwise it drops one leading trunk `0` and puts the default country code in front. The result must be `+` and 8 to 15 digits (E.164's limit), or it is refused: "That phone number is not complete."
  - **The default country code** is a company setting (Settings → Company), with no default in code. Until it is set, setting a PIN is refused with a message that says where to set it. For live it is set to `+91` as part of the Phase 3 release.
- `users.email` optional. A handful of places read a user's email (sign-in, Settings → People, the account menu); Phase 3 makes each one handle a blank one, and the type check finds them all. The alternative, a made-up address on each contractor's login, was rejected: a fake address in a real field ends up on a print or an email one day.

The supervisor mode of Q1 needs none of this and comes first. Live has 0 contractors in the master and 3 of its 11 users have a phone. So contractors, with their phones, must be entered before anyone can sign in this way.

## 6. Camera library (§8.1)

**Decision: keep `@zxing/browser` (0.2.1), already in the web app.** Phase 3 adds scanner mode and the sticker-link handling to `Scanner.tsx`, and no new library.

Why:

- It is already built and in use. `Scanner.tsx` opens the camera and imports ZXing only when the camera button is pressed. So it is its own chunk, kept out of every other page's bundle, as §8.1 asks.
- It reads all three symbologies the mill uses: QR (new stickers), Code 128 (bundle stickers printed today, and document barcodes) and EAN-13 (shirt barcodes).
- It works on iPhone Safari, which has no `BarcodeDetector`. Chrome on Android has `BarcodeDetector`, but a second reading path would need testing twice to help one kind of phone.
- If the Phase 3 pilot shows reads slower than a second on the floor's phones, `BarcodeDetector` can be added in front of ZXing inside `Scanner.tsx` alone.
- The camera works only over https. Live is https; on the local network, a phone needs the https address.

**Scanner mode** (Barcode plan gap 1) goes into `Scanner.tsx` once, for every scan box. It is a per-device switch, kept in the browser. When on, the box keeps the cursor with `inputMode="none"`, and a page listener catches a fast burst of keys ending in Enter. Built-in and Bluetooth scanners then work on touch screens.

---

## 7. Sharing `floor.service.ts` with Job Work Out

**Where Job Work Out stands.** Its Phase 0 (`docs/15`, branch `docs/job-work-out-phase0`) was approved on 11 Dec 2026, and its Phase 1 has started. It changes the floor's outside-unit path:

- the send to a unit (`floor.service.ts` around lines 308–362);
- closing a floor job-work order (around line 990);
- `vendorReturn` and `sendBack`;
- the bills.

It also adds fields to `Operation`, `Supplier`, `Warehouse` and `Item`, and new job-work tables.

**What this build touches in `floor.service.ts`, by phase:**

| Phase | Touches `floor.service.ts`? |
|---|---|
| 1 | No: resolver, trace, sticker page, prints |
| 2 | No: packages, requisition issue, `cutting.service.ts`, floor returns in `inventory.routes.ts` |
| 3 | Yes: two lines in each floor function for contractor, scanned, phone time |
| 4 | Yes: `data` and `short` on `recordWork`; as built (§17.2) also the fields on `dispatch` and `vendorReturn` (two lines each), `SHORT` on `decide`, and a guard on `undoEvent` |
| 5 | As built (§18): `openMo` and `stepOf` exported; `washLot.service.ts` calls `recordWork`, `vendorReturn` and `syncChallans`; `REGROUP` lives in `wip.service.ts` |

**Rules, so neither build overwrites the other:**

1. **One shared fragment.** `services/sticker/floorCapture.ts` exports a zod object (`contractorId`, `scanned`, `capturedAt`) and `captureOf(d)`. Each floor schema spreads the fragment, and each `postEvent` call spreads `captureOf(d)`: two lines per function, nothing else.
2. **No moving, renaming or reformatting** in `floor.service.ts`, and no formatter run over it.
3. **Scanning and scope live outside the service.** A route resolves the scanned bundle and step and checks `sticker/scope.ts` (R36) first. Then it calls the existing floor function, which posts the entries. The scan never posts entries itself.
4. **Job Work Out owns the outside-unit logic.** This build adds only the capture fields and the per-line loss reasons (§4.4) to `vendorReturn` and `sendBack`, after Job Work Out's changes to them are on `main`.
5. **Order.** Sticker Phase 3 branches from a `main` that has Job Work Out's Phases 2 and 3, or rebases onto them. Whichever PR merges second rebases, keeps both sides, and re-runs `tools/check-production-floor.ts` and `tools/check-job-work.mjs` before asking for review.
6. **Schema.** Both builds add different fields to `Operation`, and back-relations to `WipEvent` and `Supplier`. Each migration touches only its own columns, with its own timestamp. A text conflict in `schema.prisma` is resolved by keeping both blocks.
7. **Reuse, not duplicate.**
   - The contractor scorecard's "fabric loss against the norm" reads Job Work Out's `Operation.defaultLossNormPct`; there is no second norm field.
   - Job Work Out's debit-note proposals can read `LossReason.paidBy` for who bears a loss (R34).
8. **Rolls on job-work challans.** Job Work Out's Phase 2 adds roll picking on challans. When a tracked roll goes out on one (E35), this build opens a hand-over to the `VENDOR` from that same transaction, through one call that their code makes.

   **Agreed with the Job Work Out session, 11 Dec 2026:**

   - **Phase 2 (this build): no call from Job Work Out's code.**
     - Their send-out picks `IN_STOCK` rolls only, checked in three places, so a roll on the floor never goes on a challan.
     - A sticker in a `JOB_WORK` store reads as held by that store's `warehouses.jobWorkerId`.
     - Grade `Q` (back from a job worker, waiting for its inspection) shows as **To inspect** on the sticker page.
   - **Phase 3 (contractors scan bundles): two functions in `services/sticker/custody.service.ts`, written by this build.**
     - `afterChallanRollsSent(tx, { challanId, challanNumber, jobWorkerId, packageIds, userId })`. Job Work Out calls it at the end of `dispatchJobWorkChallan` (next to `markOrderSent`) and at the end of `sendForRework`.
     - `afterChallanRollsBack(tx, { challanId, userId })`, called in the challan cancel route.
     - Both write hand-overs and trace links only, never stock.
     - Job Work Out adds the two calls once the functions are on `main`, with the owner's OK. (In the event, this build wired them, in Phase 3: §16.)
   - **Phase 3, a third function: rolls back from an outside unit (the owner's decision, 12 Dec 2026).** Written by this build in `custody.service.ts`; Job Work Out calls it from Receive back.
     - `afterChallanRollsReturned(tx, { returnId, returnNumber, challanId, jobWorkerId, userId, rolls })`, once per receipt (a Receive back writes one receipt per challan), at the end, after its own stock moves, in the same transaction. Each roll: `{ packageId, usedQty, losses: [{ qty, lossReasonId }], backQty, warehouseId, rack?, scanned? }`.
     - **Used** is a `CONSUMED` move on the roll.
     - **Each loss** (process loss, damaged not returned) is a `LOSS` move with its reason from Masters → Loss Reasons, checked as Job Work's own reasons are (active, for fabric or pieces as the item is). Refused without one.
     - **Unworked back** returns the **same** sticker to the store named, holding the measured quantity. A difference from what should have been left (held − used − lost) is held against the unit on the hand-over back, as for an end-bit (R15, E9), unless it is within the count-in tolerance.
     - **Nothing back:** the sticker is used up, and all of it must be accounted for (used + lost = held, within the count-in tolerance), as on a lay (R11). Otherwise refused with the figures.
     - **The hand-over to the unit closes** (counted: they had all of it). Rolls that went out without one (their category is not kept tracking, decision 3) still come back under their code, with no hand-overs.
     - A trace link goes from the roll to the receipt, for what was used.
     - A roll that did not go out on that challan, or is no longer at the unit, is refused. Stock is never written.
   - **And its undo: `undoChallanRollsReturned(tx, { returnId, returnNumber, userId })`**, called by Job Work Out's receipt cancel, once per receipt cancelled, in the same transaction. Each roll goes back to the unit as it was; the hand-over to the unit opens again; the hand-over back is cancelled; the receipt's links are marked reversed (R41). Refused once a roll has moved since it came back.
   - **What Job Work Out adds on its side:**
     1. **Receive back, per roll.** On a line whose challan line carried rolls (`job_work_challan_rolls` with a sticker), list those rolls; for each, scan or pick the sticker and enter used, unworked back (measured) with the store and rack, and each loss with its reason. The line's own figures are the sums over its rolls (input used, unworked back, process loss, damaged not returned); refused when they differ.
     2. **Process loss names a reason** on a roll (today the line's process loss has none), from the agreed loss list.
     3. **The unworked rolls' stock** moves with `stickers: 'caller'`, so the stock ledger does not move or relabel the stickers itself.
     4. **The calls:** `afterChallanRollsReturned` at the end of `receiveBack` (and of the older receive-by-challan route), and `undoChallanRollsReturned` in the receipt cancel. A refusal from either stops their save.
     5. **Its check:** a roll out on a challan, back partly used with a process loss, the same sticker in store with the measured metres; the receipt cancelled and the roll back at the unit.
   - **Loss reasons are one list** (the owner's instruction, 11 Dec 2026). Job Work Out's inspection rejects and damage use `loss_reasons`, recording the reason and its `paidBy` on each line. `paidBy` means:
     - `VENDOR`: the outside unit (the job worker).
     - `CONTRACTOR`: a person from the Contractors master working on our floor.
     - `SUPPLIER`: the material's supplier.
     - `US`: we bear it.

     No reasons are written into a migration: a person adds them in Masters → Loss Reasons. Job Work Out adds its inspection relations to the loss-reasons master's refusal to delete a reason in use.

---

## 8. Permissions, as screen keys

| Action | Prompt (§10) | Screen and action checked |
|---|---|---|
| Scan, open a sticker page, lineage | the kind's module `view` | `view` on the kind's module (`inventory` or `production`), as every list today; contractors through `scope.ts` |
| Issue, hand over, return to store | `inventory:create` | `inventory.requisitions` `edit`, as the issue route today; `inventory.stickers` `edit` for hand-over and return |
| Count in, lay, record work, wash lots | `production:create` | `production.floor` `create`; contractors through `scope.ts` |
| Settle, write off, waste above the threshold | `inventory:approve` / `production:approve` | `inventory.stickers` `approve` (packages) or `production.floor` `approve` (pieces); never the raiser |
| Split a bundle | `production:create` + approve | `production.floor` `create`, then `approve` |
| Undo a lay or a wash lot | `production:edit` | `production.floor` `edit` (the lay cancel today uses `production` `edit`) |
| Process fields; category rule | `masters:edit` | `masters.routing` `edit` (Processes); `masters.item-categories` `edit` |
| Loss reasons | `masters:edit` | A new screen key, `masters.loss-reasons` |
| Contractor home `/my-work` | — | A new screen key, `production.my-work`, given to the Contractor role |
| Link users to contractors | user administration | Settings → People, as today |

No new module. Two new screen keys, both in `accessCatalog.ts`.

## 9. Settings

Kept in `app_settings` and read through `getPreferences()`, like the other preferences. They are shown under Settings → Preferences → Stickers and floor.

- **Sticker link address**, under Settings → Company: the company's own domain, `https://cotton.linkdprints.com` (§11, answer 1). It is entered there, not in code or a seed. **No fallback to `FRONTEND_URL`.** That departs from R28: the first entry there is the hosting address, and a sticker lasts for years. Until the address is set, new QR codes carry the bare code, as today, and Settings shows that it is missing.
- **Default country code**, under Settings → Company, for sign-in phones (§5.2). No default in code.
- **Count-in tolerance**, in metres and %.
- **Lay balance tolerance.**
- **End allowance per ply.**
- **End-bit waste threshold.**
- **Reason used for declared end-bit waste**, picked from Loss reasons (§2.5).
- **Bundles keep to one roll.**
- **Typing instead of scanning needs a reason**, switched per stage.
- **Lineage depth limit.**
- **PIN length; tries before lockout; lockout minutes.**
- **Days held before a sticker shows as old.**

Defaults are as in the prompt's §11, plus 15 lockout minutes (the rate limiter's window today).

---

## 10. The prompt's questions (§18): answers and defaults

None has been answered by the business yet. The default holds until it is, and the answer goes here.

| # | Question | Answer or default | Note |
|---|---|---|---|
| Q1 | Contractor's own phone, or supervisor scans for them? | **Both: supervisor mode first**, contractor logins as phones are ready | Live has 0 contractors in the master, so supervisor mode is the only possible start, and rolls are held by the Cutting department meanwhile (§5.1) |
| Q2 | Does a roll stay ours, in the cutter's custody, until laid? | **Yes; accounts unchanged** | The stock ledger still books the roll out at the store issue |
| Q3 | Bundle by ply range from one roll? | **Yes** ("Bundles keep to one roll" on) | |
| Q4 | Washing: re-bundle, or a washable QR per garment? | **Neither, by default: each bundle keeps its sticker, washed in its own net bag with a synthetic label** (owner, 12 Dec 2026). Re-bundle only when the washer mixed bundles, with a reason | §4.0 |
| Q5 | Loss norms per process, and who sets them | **None until set**; differences are still recorded | Uses Job Work Out's `Operation.defaultLossNormPct` (§7 rule 7) |
| Q6 | Who may settle and write off, up to what value? | **`inventory.stickers` / `production.floor` approve, never the raiser**; no value limit | A value limit needs a rupee figure on fabric, which is a money question: ask before adding one |
| Q7 | Which categories stay tracked after issue? | **Fabric only** | 9 fabric categories on live, 175 packages in stock (§3.3) |
| Q8 | Scanners or phones, by stage | **Phones everywhere; 2D scanners at the store and cutting** | The Barcode plan says buy 2D imagers (a 1D laser cannot read QR) |
| Q9 | Phone language | **English, plain words**; screen labels for contractors kept in one file | |
| Q10 | Label stock for bundle tickets going out and to the wash | **Synthetic (PP or Tyvek) with a resin ribbon** | Written in the print settings' notes, not in code |
| Q11 | Contractor login | **Phone + PIN**, phones in E.164 | §5.2 |

---

## 11. Questions, and the answers of 11 Dec 2026

The numbers stay as they were asked, so references to them hold.

**Answered on 11 Dec 2026:**

1. **The sticker link address: the company's own domain**, `https://<domain>`, not `ld-erp.vercel.app`.
   - The `/s/<code>` path is fixed for good: the sticker page route never moves or changes name. Phase 1 adds a check that `/s/<code>` opens the sticker page.
   - The address is **`https://cotton.linkdprints.com`** (named 11 Dec 2026). It is never written into code. An administrator enters it in Settings → Company once Phase 1 is live; until then, new QR codes carry the bare code, as today (§9).
2. **Garment → carton: no, for now.** The chain ends at the garment (F4).
3. **Fabric issued by quantity only, for a tracked category: refused.** The issue asks for the rolls to be scanned or picked. Categories not tracked on the floor issue as today (E33).
7. **`users.email` becomes optional** (§5.2).
8. **Wash short in-house: agreed.** A short at the step, settled like a transfer short (§4.3).
9. **Wash rejects stay on the new bundle of their size: agreed** (§4.3).

**Still open with the business.** The defaults hold until they are answered.

- **Before Phase 2:**
  4. **When will cutting start on live?** If Phase 2 is live before then, no live lay is ever "rolls not recorded" (F7). Default: none; Phase 2 is built as planned.
  5. **The 9 fabric categories on live.** Switch all 9 to "Keep tracking after issue", or only some? (Q7) Default: all 9, switched on by the store in Item Categories after Phase 2 is live.
  6. **The Contractors master is empty on live.** Who enters the contractors and their phones? Default: rolls issued to cutting are held by the Cutting department until a cutter is in the master (§5.1), so Phase 2 does not wait for this.

**Money:** "who pays" on a loss reason is only recorded in this build (R34); no debit, credit or GST entry comes from it. Job Work Out's debit notes may read it later.

---

## 12. After approval

One branch and one PR per phase, `feat/sticker-tracking-phase-1` onwards, each from the latest `main`. Each PR goes up only when:

- the phase's acceptance checks from the prompt's §15 pass;
- `tools/check-production-floor.ts`, `tools/check-packet-fifo.ts`, `tools/check-fg-cartons.ts` and `tools/check-garment-tag-transfers.ts` still pass, and `tools/check-job-work.mjs` from Phase 3 on;
- both apps type-check.

Each phase's migration goes on a fresh copy of live first, then on live with "APPROVED FOR LIVE", before its merge. Then work stops for review before the next phase.

---

## 13. Phase 1 as built (11 Dec 2026)

Branch `feat/sticker-tracking-phase-1`. Not on live: the migration, the backfill and the address setting wait for "APPROVED FOR LIVE" (§13.5).

### 13.1 What is built

- **The chain.** Table `trace_links` (§2.2), written by `services/sticker/traceLinks.service.ts` only. Links are written where children are made:

  | Link | Where it is written | Undone when |
  |---|---|---|
  | Inward document → sticker | `createPackages` (GRN, CGRN, stock in, opening, job-work return, floor return) | — (a withdrawn sticker keeps its link and shows as withdrawn) |
  | Sticker → piece cut from it | `createPackages` with a parent | — |
  | Sticker → sticker it was merged into | `mergePackages` | — |
  | Sticker → document it was issued on | `recordPackageMove`, every ISSUED move with a document number | — |
  | Lay → bundle | `createCutting` | the cutting is cancelled |
  | Bundle → garment | `generateGarments` | — |
  | Garment, carton → delivery challan | the challan's dispatch | the challan is cancelled (garments only: cartons stay on it, as before) |

- **One scan.** `services/sticker/resolve.ts` (pure) and `lookup.ts`. Routes under `/api/scan`:
  - `GET /api/scan/:code`: what the code is, with one step back and one step on.
  - `GET /api/scan/:code/lineage?dir=up|down`: every step, as deep as the preference "How far back and forward a sticker's history reaches" (default 12).
  - `GET /api/scan/:code/story`: a bundle's or a lay's history from the floor ledger.
- **The sticker page** `/s/[code]`: what it is, how much is left, where it is and since when, its order, where it came from and where it went, and its history. A signed-out person goes to sign-in and comes back to the same page.
- **The scan page** opens any sticker. A store sticker keeps its card with its actions; anything else opens its sticker page.
- **Track & trace** opens bundles (`?b=`) and lays (`?l=`), and its search finds them.
- **QR links.** Package, carton and garment tracking stickers carry `<address>/s/<code>` once Settings → Company → Sticker link address is set.
- **Scanner mode** in `Scanner.tsx` (Barcode plan gap 1), for every scan box.

### 13.2 How each kind is guarded

Every `/api/scan` request is signed in. What the code turns out to be decides the module needed (`view`), as the older scans do:

| Kind | Module |
|---|---|
| Store sticker, garment, carton, shop barcode; Job Work In receipt, requisition, floor return, finished goods in, job-work challan or return, stock adjustment, opening stock | Inventory |
| Bundle, lay, transfer card, manufacturing order | Production |
| Goods receipt, purchase order | Purchase |
| Delivery challan, sales order | Sales |

In a history, an end the person may not open shows its kind and code only: no item, supplier, customer or quantity (`services/sticker/view.ts`). No answer carries money. A document's module comes from the link it is on.

### 13.3 Where it departs from this note or the prompt

1. **One migration, not two** (`20261211120000_sticker_trace_links`). Creating a new enum and using it in the same migration is allowed; only adding a value to an existing enum is not.
2. **The sticker link address is a company column** (`company.stickerLinkAddress`), shown under Settings → Company → Sticker links. Preferences hold only yes/no, choices and numbers.
   - It must be an https address with nothing after it; it is kept as its origin.
   - Changing or clearing a saved one asks first (the server refuses with `CONFIRM_STICKER_LINK` until confirmed) and writes its own audit entry, `StickerLinkAddress`.
   - Empty, QR codes carry the bare code. There is no fallback to `FRONTEND_URL` (R28).
3. **History routes sit under `/api/scan`**, not `/api/trace/lineage`. The Track & trace routes all need Inventory, and a production user must be able to follow a bundle.
4. **Retail and detail tags keep their short QR code.** They go to shops and shoppers, and a link would open the ERP's sign-in page; this matches the retail label decision. Bundle stickers get their QR in Phase 3 (§8.8). Outward document labels are unchanged.
5. **A sticker → document link for every issue on a document** (§3.3, "added"). A sticker's story now carries on past the issue (G7).
6. **A bug fixed in the older code cleaners.** `normaliseCode`, `normaliseGarmentCode` and `cartonCodeCandidates` cut any text with a slash down to its last part. So a lay number, `CUT/2627-0001/01`, read as `01` and opened PK-0001 in the store scan. Now only a link is cut down (`linkTail`), and carton codes read from a phone link too.
7. **The roll → lay link** is written by `tools/check-sticker-tracking.ts` in its own rolled-back chain, to prove the walk. Phase 2's lays write it for real.
8. **Scanner mode's timing** (keys under 60 ms apart, at least 3 characters) is in `Scanner.tsx`. It tells a scanner from a person; it is not a business threshold.

### 13.4 Checks

| Check | Result |
|---|---|
| `tools/check-sticker-resolve.ts` | 43 passed |
| `tools/check-sticker-tracking.ts`, demo (chain made and rolled back) | 44 passed, 0 skipped |
| `tools/check-sticker-tracking.ts`, copy of live | 40 passed, 0 skipped |
| `e2e/api/sticker-scan-test.mjs`: who opens what, locked history ends, address rules | 36 passed |
| `e2e/browser/sticker-pages.mjs`: dark and light, 360 px and desktop, the four states, scan box, scanner mode, Track & trace, address field, sign-in back to the sticker | 26 passed |
| `check-production-floor`, `check-packet-fifo`, `check-fg-cartons`, `check-garment-tag-transfers` | all pass |
| Both apps type-check | yes |

On the shared demo database, other sessions' APIs run code from before this build. The stickers they make have no links until the backfill runs again: 16 stickers, 17 links on 11 Dec. `check-sticker-tracking` reports those as "not written". That is the check doing its job. Re-running the backfill, which only fills gaps, put them right. On live, every path that makes a sticker is this build's.

The prompt's Phase 1 acceptance:

- **S6:** a garment's history walks up through its bundle and lay to the roll and its receipt, and the roll's walks down to every garment.
- **S9:** old six-digit codes, bare numbers, typed codes, phone links, supplier barcodes and roll keys all open the same sticker.
- **Every existing sticker kind opens from one scan box:** store sticker, garment, carton, bundle, lay, shop barcode, document.
- **The backfill:** no link disagrees with a typed field.

### 13.5 On live, after "APPROVED FOR LIVE"

The order for this phase and every later one:

1. **Back up live** with `tools/backup-db.ts`, and confirm the file and its row counts.
2. **Apply the migration** with `prisma migrate deploy`, after `prisma migrate status` shows what is pending.
3. **Backfill:** `tools/backfill-trace-links.ts` as a dry run, then again with `--apply`.
4. **Run the sticker check**, `tools/check-sticker-tracking.ts`. On live only its on-file part runs, read-only; the rolled-back chain refuses off this machine.
5. **Merge the PR**, and wait for the web (Vercel) and API (Render) deploys.
6. **Run the backfill again**, which picks up anything made by the old code in between, and the check again.
7. **The sticker link address** goes into Settings → Company → Sticker links only after `https://cotton.linkdprints.com/s/PK-0001` opens on a phone. (`PK-0001` is not on live: test with any live sticker, PK-0175 for example.)

### 13.6 What happened on 11 Dec 2026

The order above was not followed for Phase 1, and live was without its columns for about 20 minutes.

- **15:15 IST:** Job Work Out's #148 was merged before its migrations. Render deployed its API at 15:18.
- **15:22 IST:** #149 (this phase) was merged before its migration. Render deployed its API at 15:25.
- **15:34–15:46 IST:** 34 database errors on live: screens asked for columns that were not there yet. These were `suppliers.msmeCategory`, `operations.jobWorkMode` and `warehouses.jobWorkerId` (Job Work Out), and `company.stickerLinkAddress` (this phase).
- **15:46 IST:** another session (the Purchase work) applied every pending migration with `prisma migrate deploy`:
  - Job Work Out's four, and this phase's `20261211120000_sticker_trace_links`;
  - Job Work Out's Phase 2 migration, `20261212100000_job_work_challan_orders`, ahead of its merge.

  26 seconds later the same session ran this phase's backfill: 532 links (393 GRN, 139 CGRN). There have been no database errors since.
- **15:50 IST, with "APPROVED FOR LIVE":**
  - Backup: `LD ERP Backups/live-before-jwo1-sticker1-2026-12-11.json`, 200 tables, 5,877 rows. It was taken four minutes after the migrations, so it is the first backup after them; the last one before them is `live-before-sample-recycle-bin-2026-12-11.json` (12:57 IST).
  - `migrate status`: up to date. Live's `_prisma_migrations` has every migration in main's folder, with checksums matching main's files. It also has two not on main yet: the sampling branch's `20261211100000_sample_request_recycle_bin` and Job Work Out's `20261212100000_job_work_challan_orders`.
  - Read-only reads, as the screens make them: Settings → Company, a supplier, a purchase order, the manufacturing order list, processes and stores, a sticker print, and the scan of PK-0175. All work.
  - Backfill dry run: 0 to write. With `--apply`: 0 written.
  - Sticker check, read-only: 13 passed.
  - The sticker link address was left empty.
- **The migration name stays** `20261211120000_sticker_trace_links`. It shares a timestamp with `20261211120000_mo_is_job_work`, and both are applied.

---

## 14. Phase 2 as built (11 Dec 2026)

Branch `feat/sticker-tracking-phase-2`. The schema went to `main` as #156; the code, screens and checks are this branch.

### 14.1 What is built

**Rolls on the floor** (`services/sticker/custody.service.ts`):

- **Issue (R2, R3).** A roll of a category with **Keep tracking after issue** goes `ON_FLOOR`, in transit to the receiver, on the scanned issue (`POST /api/packages/:id/issue`). The stock ledger issue is written as before, by `issueRequisition`. Part of a roll goes as a child sticker, which is printed; the rest stays on the rack under its own code.
- **To whom.** The receiver is the contractor picked on the issue. Otherwise it is the one contractor the order's steps name in the requisition's department. Otherwise it is that department (§5.1). `GET /api/packages/requisitions/:mrId/receivers` lists the choices.
- **Count in (R4, R5).** `POST /api/packages/handovers/:id/count-in`. A difference within the count-in tolerance is accepted. A bigger one is held on the hand-over, and the move records the sender as the holder (R16). The package lock refuses a second count-in (R40), and the request key counts a repeat once (R39).
- **Settle (R6).** `POST /api/packages/handovers/:id/settle`, with `inventory.stickers` approve, never by the person who counted it in.
  - A short is found, claimed or written off, with the loss reason.
  - An excess is kept, or written off when it was counted over by mistake.
- **Hand on (R7).** `POST /api/packages/:id/hand-over`: the same two scans as an issue.
- **End-bit back (R15).** `POST /api/packages/:id/return` writes the floor return (`returnFromFloor`) for what was measured, against the requisition the roll was issued on. The same code goes back `IN_STOCK`, and no new sticker is made. A difference from the sticker is held on that hand-over, against the holder (E9). Cancelling the floor return puts the roll back on the floor (R41).
- **Declare waste (R15).** `POST /api/packages/:id/declare-waste`. Whoever holds the roll may declare it up to the threshold; above it, somebody who approves stickers.
- **Typed issues are refused** for these categories while stickered metres are in the store (`SCAN_ROLLS`). Metres without a sticker can still be typed.
- **Closing is refused while a roll is on the floor (E32).** This covers closing a requisition, closing an order, and the sales-order cancel and short-close that close its orders.

**Lays with their rolls** (`services/sticker/layFigures.ts`, which is pure, and `lay.service.ts`):

- **Endpoints.** `POST /api/production/cutting/:moId/lays/preview` and `…/lays` (R8–R14), and `POST /api/production/cutting/lays/:id/undo` (R17). The existing cancel route on a lay recorded roll by roll undoes it the same way.
- **Through `createCutting`.** The lay is saved through `createCutting`, which now takes a bundle plan by ply range. `postEvent` is still the only path into the floor ledger.
- **Each roll on a save:**
  - a `CONSUMED` move, and `LOSS` moves for damaged metres and lay shorts;
  - a `CORRECTED` move for whatever the lay tolerance let pass;
  - the roll then holds exactly its end-bit;
  - a `CuttingLayRoll` row;
  - links roll → lay (metres) and roll → bundle (plies).
- **Old lays.** "Correct fabric" refuses a lay recorded roll by roll. A lay's page says "N rolls recorded", or "Rolls not recorded for this lay" (R18).

**Screens:**

- Masters → **Loss Reasons**, a new screen key: `masters.loss-reasons`.
- **Keep tracking after issue** on item categories.
- The scanned package card gets:
  - an **On the floor** tab: count in, return, hand on, declare waste, settle, and the hand-over list;
  - **To whom** on an issue.
- The sticker page has a button for the roll's next step.
- The cutting sheet has **With rolls**: rolls scanned in the order laid, a live sum per roll, pieces by size with rejects, and the bundles before saving.
- **Roll Reconciliation** report (Production).
- Settings → Preferences → Stickers and floor:
  - count-in tolerance, in metres and in %;
  - lay tolerance;
  - end allowance per ply;
  - waste threshold;
  - bundles keep to one roll.

### 14.2 Where it departs from this note or the prompt

- **Holders.** A sticker in a store keeps its store in `warehouseId`, as before. `holderKind`/`holderId` are filled only while it is on the floor, and in transit they still name the sender. So there is no holders backfill (§3.3 step 2 is not needed).
- **Rejected pieces at the lay** are kept on the lay: `cutting_orders.rejectedBreakup`, one more migration, `20261212110200_sticker_lay_rejects`. They are not in any bundle and do not count as cut for the order, so the planner can cut them again. Consumption counts them: (laid + damaged) ÷ (good + rejected).
- **The reason for declared waste** is picked in the Declare waste window from Loss Reasons, not set in Settings (§9). There is still no reason written in code.
- **Waste above the threshold** needs `inventory.stickers` approve in one step. There is no separate request and approval.
- **The migration diff** from `prisma migrate diff` also carried five statements of older drift that are not this build's: two foreign keys dropped and added again, and a column default. They were left out.
- **#156 was merged before its migrations were on live.** The guard stops Render deploying `main` until they are applied (§13.5 step 2).

### 14.3 Checks

- `tools/check-lay-figures.ts`: 28 checks on the arithmetic alone.
- `tools/check-sticker-tracking.ts` runs, after its Phase 1 checks, `tools/sticker-floor-scenarios.ts`:
  - S1, S2, S3, E1–E15, E19 and E31–E33, R6, R7 and R17, and the report reconciling to the moves;
  - all in one transaction that is rolled back;
  - E19 with two real transactions on rows of its own, deleted afterwards.
- The backfill now plans Phase 2's links too (issue hand-overs, roll → lay, roll → bundle), so its on-file check stays exact.

### 14.4 On live, after "APPROVED FOR LIVE"

The seven steps of §13.5, with these three migrations:

- `20261212110000_sticker_custody_enums`
- `20261212110100_sticker_custody`
- `20261212110200_sticker_lay_rejects`

No data step: nothing changes for a roll until a person switches on **Keep tracking after issue**.

Live has nine fabric categories (read-only, 11 Dec 2026):

- **Fabric**, under Raw Materials: active, tracked by package, 198 items, 175 rolls in stock.
- Its eight sub-categories, all switched off and with no items: Cotton, Denim, Linen, Other Fabric, Poly Cotton, Silk Blend, Viscose, Yarn Dyed.

Switching it on for **Fabric** covers them all, because the setting is read up the parent chain. Loss reasons are added in Masters → Loss Reasons before the first lay with rolls.

---

## 15. Phase 3, first part (12 Dec 2026)

Branch `feat/sticker-tracking-phase-3`, from `main` after Phase 2 (#157). Commits are local only, with no push and no pull request until the owner says "create PR". This part leaves out the floor dialogs' scan boxes until Job Work Out Phase 3 is merged (§15.4).

### 15.1 What is built

**Contractors sign in by phone and PIN (§5.2, R35).**
- `POST /api/auth/pin-login { phone, pin }` returns the same tokens as `/login`. The phone is read in any form ("098765 43210", "+91 98765 43210") through `lib/phone.ts` `toE164`, with the company's default country code (Settings → Company, empty until set; no default in code).
- After the set number of wrong PINs in a row (Settings → Preferences, default 5), the login is locked for the set minutes (default 15). A wrong PIN says "Wrong phone number or PIN." and never which part was wrong.
- A per-phone limit on failed sign-ins sits on top, beside the existing per-address one.
- The sign-in page has "Contractor? Sign in with your phone and PIN", remembered per device. A contractor lands on My Work.

**Contractor logins (Settings → People).**
- "Contractor login" gives a contractor from the master a login, or a new phone or PIN: the user is named after the contractor, has no email, has a password nobody knows, and has the Contractor role.
- The PIN must be exactly the set length (default 6), with no repeated or running numbers.
- A new PIN unlocks a locked login, and so does "Unlock".
- The Contractor role is made the first time it is needed, with My Work only (`production.my-work`, a new screen key).

**`users.email` is optional**, in a migration of its own. The places that read a user's email handle a blank one: purchase history and the People search. The type check found no others.

**Scope, enforced in the API (R36–R38).**
- A contractor's login reaches only an allow-list of addresses (`services/sticker/scope.ts`), checked in `authMiddleware` before any route: its own account, My Work, the scan of its own stickers, the count-in of its own rolls, and its notifications. Everything else answers 403 with "This is for the office…".
- On a scan, it opens only:
  - a roll it holds or that is on its way to it;
  - a bundle with pieces at, or on their way to, a step it is named on.
- It counts in only a hand-over addressed to it.
- No address it reaches returns a rate, a value or a cost (R38).
- On screen, its menu is My Work only. Any other page sends it back there, and a sticker page offers only the way back to My Work.

**My Work (`/my-work`, §8.3).**
- Coming to me: rolls, with Count in on each, and bundles.
- With me: rolls and bundles, with the days held. Those held longer than the set days (default 7) are marked old.
- Done today, and a scan box.
- On the production floor's own login it shows any contractor's work, picked from a list (R37).

**Floor events record who, how and when (R23).**
- `WipEvent` gains `contractorId`, `scanned` and `capturedAt`.
- `services/sticker/floorCapture.ts` holds the fragment. Each floor schema spreads it, and each `postEvent` call spreads `captureOf(d)`: two lines per function, as §7 rule 1 says. That covers send, count in, settle, work, decide, rework done, size change and the cut.
- With nobody named, `postEvent` records the step's own contractor. A picked one (R37) and the saving user are both kept.
- **Not yet in `vendorReturn` and `sendBack`**, which Job Work Out Phase 3 changes (§7 rule 4).

**Bundle stickers (R19, E20).**
- A QR with the sticker link sits beside the existing Code 128. The sticker also shows its plies and roll.
- Opening the print box counts a print (`printCount`, `lastPrintedAt`). A reprint keeps the same code and goes in the audit log.

### 15.2 Migrations (local only)

- `20261214150000_users_email_optional`: on its own, as approved.
- `20261214150100_sticker_contractor_login`:
  - the user's contractor link, sign-in phone, PIN and lockout;
  - the company's country code;
  - the three capture fields on floor events;
  - the bundle's print count.

Both are additive, checked against the schema with `migrate diff` (only the old drift is left, §14.2), and applied to the demo, clean and live-copy databases. For live, after "APPROVED FOR LIVE", use the §13.5 order. Then set Settings → Company → Default country code to `+91`.

### 15.3 Checks

| Check | Result |
|---|---|
| `tools/check-phone.ts` (new): the phone normaliser | 17 / 0 |
| `tools/check-floor-capture.ts` (new): contractor, scanned and phone time on cut, send and count-in; the step's contractor by default | 6 / 0 |
| `e2e/api/contractor-login-test.mjs` (new): PIN rules, sign-in, lockout and unlock, scope, own rolls, no money, the supervisor's lay for a contractor, bundle print count and audited reprint | 43 / 0 |
| `e2e/browser/contractor-screens.mjs` (new): phone sign-in, My Work, count in, sticker page, office page refused; People and Company, dark and light, 360 px | 17 / 0 |
| Every earlier check: sticker resolve 43, lay figures 28, sticker tracking (demo 103, copy of live 99), production floor 91, packet FIFO 30, cartons 28, garment tags 17, Job Work Out 162, job work 31, API scan 36, browser sticker pages 26, browser floor 14 | all passed |
| Type checks, API and web | clean |

The test contractor logins get a stand-in demo address when the tests end, because other sessions' tests and screens on the shared demo expect every user to have an email.

### 15.4 Left for after Job Work Out Phase 3 is merged

All of it is built: see §16.

- **Scan boxes** in `NewTransferDialog`, `CountInDialog`, `WorkDialog`, `DecideDialog`, `VendorReturnDialog` and FG In (R20, R22), each with the **contractor pick** (R37) and **scanned** set from the scan.
- **Refusing a scan at the wrong place**, with where the bundle is (R21, E16), and adding a bundle scanned twice only once (E17).
- **Capture fields on `vendorReturn` and `sendBack`** (§7 rule 4), and the **per-row loss reasons** on `WipEntry` (§4.4).
- **A contractor working its own bundles from its login:**
  - count in a bundle on a transfer to its step;
  - record work.

  The routes are then added to the contractor allow-list, each checked against the step's contractor (S5's bundle count-in, E28 for bundles).
- **Rolls on job-work challans** (E35): `afterChallanRollsSent` and `afterChallanRollsBack`, as agreed in §7.
- **Camera button** on phones (§6).

### 15.5 Changes asked for on 12 Dec 2026

**How the contractor was set (`wip_events.contractorSource`, migration `20261214150200`).**

| Value | Set when |
|---|---|
| `SIGNED_IN` | The contractor's own login recorded the event. The request context carries the login, so `postEvent` records that contractor and nobody else, whatever the request names. |
| `PICKED` | A supervisor named the contractor (R37). |
| `PLANNED` | Nobody was named, so the step's planned contractor is recorded. Nobody confirmed it. |

- `contractorLabel()` in `services/sticker/floorCapture.ts` gives the name, plus "(planned, not confirmed)" for `PLANNED`.
- These use it:
  - the job card log and the stage sheets' sign column;
  - the stage report's "by";
  - Track & trace;
  - the garment trace;
  - a bundle's story;
  - My Work's "Done today".
- **Rule for the contractor scorecard (Phase 6):** it counts `SIGNED_IN` and `PICKED` work as the contractor's. `PLANNED` work is shown apart as "planned, not confirmed" and is never added into their figures as confirmed.

**A blank email, beyond the type check.** Searched for:
- raw SQL reading `users.email`;
- `any` casts;
- exports and CSVs;
- audit and notification text;
- code that sends email;
- the screens;
- tools and test scripts.

Found, and each now handles a blank email:

| Where | What it did with a blank email | Now |
|---|---|---|
| Purchase history: who did what, by login (`services/purchaseHistory.service.ts`) | typed as always present | the login reads blank |
| Goods-receipt history print (`print/goods-receipt-history/[id]`) | "Name ()" | the name alone |
| Settings → People, search box | crashed on the blank | searches it as empty, and also by sign-in phone and contractor code |
| Settings → People, the person line | blank | "Signs in on +91…", and a "Contractor login" badge |
| Reset-password window title | "Name · null" | the name alone |
| Activity log type (`ActivityEntry.user.email`) | typed as always present | typed as possibly blank (the screen shows the name only) |
| Shared e2e helper `staffLogins` (`e2e/lib/demo.mjs`) | `u.email.toLowerCase()` crashed | handles the blank |

Checked and fine as they were:
- The audit writer stores no email.
- No notification text uses one.
- No code sends email: `nodemailer` is a dependency, but nothing uses it.
- No `any` cast touches a user.
- The only raw SQL on users' emails is in the e2e helpers (`lower(email) = lower($1)`), which handle a blank.

`e2e/api/email-optional-test.mjs` opens, with an active email-less contractor login present that has done something:
- the user list and its searches, and the person's records;
- the activity log and its filter by that person;
- system status, and both people's notifications;
- the roll's card and its Track & trace story;
- an order's history and a purchase order's history.

It passes 16/0.

**Daily rebase.** Each working day starts with a fetch of `main`, a rebase if it has moved, and the checks again. On 12 Dec 2026 `main` had not moved since #157, so there was nothing to rebase.

## 16. Phase 3, the rest (12 Dec 2026)

Built after Job Work Out Phase 3 (#158) was merged. The branch was rebased onto `main` at `a0aa0224` with **no conflicts**; Job Work Out's six migrations were applied to the local copies, and every check was run again before anything new (all passed; Job Work Out's own check had 265 then).

### 16.1 What is built

**A scan box in every floor window (R20–R22).** Count in, Record work, Decide, Back from a unit, the transfer card (and New transfer), and Finished Goods In.
- It is `BundleScanBox`, put in once in the shared bundle table (`BundleQtyTable`'s `scan`), so each window adds two lines.
- A bundle that is in the window's rows is added: all it has goes in the window's main column (unless something is already typed for it), the cursor goes to its box, and the row is marked "Scanned".
- Scanned again, it is added once, and the box says so: "B004 is already on this card: added once." (R22, E17)
- One that is not there is refused with where it is, from `GET /production/bundles/scan` (`services/sticker/bundleScan.ts`): "B004 is at Embroidery with Ambika Embroidery, sent 3 Dec. It has not come back yet." Another order's bundle is named as such. (R21, E16)
- **New transfer** takes a scanned bundle: its job card and the department where it is ready are picked, and the card opens with it on.
- **FG In** books by item and size, not by bundle, so a scanned bundle adds what it has ready at the last step to its item's line, size by size, and picks the order. Its bundles go with the save (`bundleIds`), and `packForReceipt` packs them first, so the pieces booked are the ones scanned.
- The save says `scanned` when every bundle on it was scanned (FG In: when any was), and sends the phone's clock (`capturedAt`).

**The contractor pick (R37)** in each of those windows (`ContractorField`), from the Contractors master for the step's process. It starts at "Not said (routing: …, not confirmed)": left there, the routing's contractor is recorded as `PLANNED`; picked, the work is recorded as theirs (`PICKED`). It never preselects the routing's contractor, so nothing reads as confirmed that nobody looked at. `GET /production/contractors` takes `stepId` as well as `operationId`, and then also returns the routing's own.

**Capture fields on `vendorReturn` and `sendBack`** (§7 rule 4): two lines each, as for the other floor functions.

**Loss reasons on each floor row (§4.4)**, migration `20261214150300_wip_entry_loss_reason`.
- `WipEntry.lossReasonId`; `postEvent` writes it, refuses it on any bucket but damaged, rejected and short, keeps one row per reason, and checks a place's balance against all its rows together. An undo copies each row's reason.
- Record work and Back from a unit: a reason per line for damaged and for rejected (failed) pieces; one bundle may be on two lines with two reasons.
- Decide: a reason when done pieces are found faulty after all. Deciding on damaged or rejected pieces needs none.
- Count in: a reason for a short when it is known (optional), and for pieces that arrived damaged.
- Settle: written off needs a reason, on the `−SHORT` row.
- Reasons come from Masters → Loss Reasons, through Job Work Out's own helpers (`lossReasonsFor`, `namedReasons`): active, for pieces or both. The master refuses to delete a reason a floor row names.
- The windows show a "Why" pick beside each damaged or failed lot; the words box stays, as an optional note.

**Contractors work their own bundles (S5, E28).**
- My Work lists each bundle on its way to their step with its card and Count in, and each bundle in hand there with Record work (done and damaged, or passed and failed at a check, with the reason).
- Its scan box (with the camera on a phone) opens a scanned bundle's count-in or Record work there; any other sticker opens its page, which refuses one that is not theirs.
- The API lets a contractor's login count in a transfer (`POST /production/transfers/:id/receive`) and record work (`POST /production/orders/:id/steps/:stepId/work`) only at a step the order names them on (403 otherwise), and read the loss reasons. A count-in answers with the words only.
- On the floor's own login, My Work acts for the contractor picked (R37).

**Rolls on job-work challans (E35)**, through the two functions agreed with Job Work Out (§7 rule 8), in `custody.service.ts`:
- `afterChallanRollsSent`, called at the end of `dispatchJobWorkChallan` and of `sendForRework`, with the stickers the challan moved (read from its own package moves, `rollsSentOn`). Each roll of a category kept tracking after issue gets a hand-over to the job worker, in transit, from the store it left, and a trace link to the challan. Sent on from one unit to another, the first unit's hand-over is counted as sent (they had it) and the new one is from them. A second call for the same challan writes nothing.
- `afterChallanRollsBack`, called in the challan cancel route: hand-overs still in transit are cancelled and their links marked reversed.
- Neither writes stock. The sticker page reads such a roll as "At an outside unit", held by the job worker, sent on the challan.

**The camera button on phones (§6).** `Scanner.tsx` has a compact form for windows and My Work: one row, the camera button on a touch screen, the camera through ZXing as decided. The camera no longer restarts when the page draws again.

**A fix to Phase 3's first part.** A send is filed under the step it goes to, so with nobody named it took the receiving step's contractor. It now takes the sending step's (`plannedStepId`).

### 16.2 Where it departs from this note or the prompt

- **Reasons are required once the master has any.** §4.4 says a damaged, rejected or short line must name its reason. It does, as soon as Masters → Loss Reasons has an active reason for pieces. With none (as live may be until the owner adds them), the floor works as before: the words say why. Otherwise the floor would stop on the day of the deploy.
- **"Counted in on return" (E35): a third function.** Job Work Out's Receive back does not move roll stickers today. The owner decided (12 Dec 2026) on a third function, called from Receive back, with its undo for the receipt cancel: §7 rule 8. This build's side is written and checked; the calls are Job Work Out's to add. Until they are, a roll's hand-over to a unit stays in transit until it is sent on or its challan is cancelled.
- **Only rolls kept tracking after issue** get a hand-over at a unit, as at a requisition issue (R2). With "Keep tracking after issue" off everywhere (live today), nothing is written.
- **`scanned` is all-or-nothing per save**, as the event holds one flag.

**The owner's decisions on these (12 Dec 2026), Phase 3 accepted:**
1. Loss reasons required only once an active reason for pieces exists: agreed.
2. Rolls back from an outside unit: a third function with the Job Work Out session, called from their Receive back. Unworked back returns the same sticker to the store with the measured quantity; what the unit used is `CONSUMED`; process loss is a `LOSS` with a reason; the hand-over closes. Built on this side (§7 rule 8), with its undo for the receipt cancel.
3. Only tracked categories hand over to a unit: agreed.
4. An unnamed transfer goes to the sending step's contractor: agreed.

**Lists read only to their first page.** New transfer took a job card missing from its first 200 to be closed. The same pattern was looked for across the code and fixed where it is this build's or the floor's: §16.5.

### 16.2a Loss reasons: the list (decided by the owner, 12 Dec 2026)

One list in Masters → Loss Reasons, shared by Job Work and the floor. Each reason has one payer, copied onto every row that names it. It is in the demo seed only: `packages/database/prisma/lossReasons.ts` for the floor and rolls, beside Job Work's own `jobWorkLossReasons.ts`, which only the Job Work Out session changes. **Live gets it by hand, from the owner, never from a seed.** The owner's seven are in bold.

| Reason | Who pays | For | Where it is used |
|---|---|---|---|
| **Weaving flaw** | Supplier | Both | Lay damage, a flaw found on cut pieces |
| **Shade variation** | Supplier | Both | Lay, Record work, the wash, inspection |
| Roll short of its label | Supplier | Fabric | A roll counted in short, claimed |
| Fabric fault (Job Work's) | Supplier | Both | Job Work inspection |
| **Cutting error** | Contractor | Both | Lay damage, Record work |
| **Stitching damage** | Contractor | Pieces | Record work, Decide |
| Burn, hole or stain on our floor | Contractor | Both | Record work, Decide |
| Lost on our floor | Contractor | Both | Shorts written off on the floor |
| **Damage at outside unit** | Outside unit | Both | A unit's return, a wash lot at a unit |
| Workmanship fault at outside unit (Job Work's; was "Stitching or workmanship fault") | Outside unit | Pieces | Job Work inspection |
| Embroidery or print wrong or misplaced (Job Work's) | Outside unit | Pieces | Job Work inspection |
| Damaged in washing (Job Work's) | Outside unit | Both | Job Work, a unit's return |
| Burn, hole or stain at job worker (Job Work's) | Outside unit | Both | Job Work |
| Lost or short at job worker (Job Work's) | Outside unit | Both | Job Work receive, a unit's return |
| **Handling** | Us | Both | Anywhere |
| Damaged in transit (Job Work's) | Us | Both | Anywhere |
| Wrong instructions from us (Job Work's) | Us | Both | Anywhere |
| **End-bit waste** | Us | Fabric | Declare waste on a roll (R15) |
| Counting or recording mistake | Us | Both | A short settled as never there |

19 reasons: 11 in the floor's list, 8 in Job Work's. `tools/check-floor-reasons.ts` checks the owner's seven are there with their payers, no name twice, and none of the retired ones.

**The three questions, with the answers the owner confirmed:**

1. **One reason for each place, or one reason with the payer worked out from where it was found?** One for each place, each with one payer, as the master and both builds work today. No code change: "Stitching damage" (our floor, the contractor) and "Damage at outside unit" or Job Work's "Workmanship fault at outside unit" (the unit) are separate reasons.
2. **Rename Job Work's "Stitching or workmanship fault" to say where it happened?** Yes (the owner, 12 Dec 2026, replacing the first answer "not now"). It becomes **"Workmanship fault at outside unit"**, so nobody picks it for work on our own floor, where "Stitching damage" is the reason. The Job Work Out session makes the change in its own file, `jobWorkLossReasons.ts`; this build does not touch that file. A row already in a database is renamed in place, not added again, so the rows that name it keep it.
3. **Switch off my older demo reasons?** Five of the seven are on the owner's list and stay. The demo seed switches off the other two: "Unit damage", now "Damage at outside unit", and "Workmanship", now Job Work's "Workmanship fault at outside unit". It never deletes them, since rows may name them.

Nothing was run on the shared demo database. The seed brings a demo to this list the next time it is seeded.

**Decided, 12 Dec 2026:** the owner confirmed the list above and its answers, with one change to answer 2: Job Work's workmanship reason is renamed "Workmanship fault at outside unit", by the Job Work Out session. Nothing changes in this build's code. On live the reasons are entered by hand in Masters → Loss Reasons once Phase 3 is live (§21), never from a seed. The first active reason for pieces makes reasons required on the floor.

### 16.3 Migrations (local only)

Phase 3 now has four, all local, none on live: `20261214150000_users_email_optional`, `20261214150100_sticker_contractor_login`, `20261214150200_floor_contractor_source` and `20261214150300_wip_entry_loss_reason`. The new one is additive (one nullable column with its index and key), checked with `migrate diff` (only the old drift left) and applied to the demo, clean and both live-copy databases. On live: after "APPROVED FOR LIVE", in the §13.5 order.

### 16.4 Checks

| Check | Result |
|---|---|
| `tools/check-floor-reasons.ts` (new): reasons on count-in, settle, Record work, Decide, a unit's return; one row per reason; refusals (none, fabric-only, switched off, not a loss bucket); undo nets by reason; capture on return and send-back; FG In packs the scanned bundle first; with no reasons, the words as before | 23 / 0 |
| `tools/check-challan-rolls.ts` (new): E35 through the functions — hand-over, link, tracked only, once only, sticker page, sent on, cancelled, moves read back, nobody to sign; back from the unit — refusals (not on the challan, a loss with no reason, more than held, not accounted for), the same sticker back with the measured metres, used and lost, the hand-over closed, a short held against the unit, the receipt link, the receipt cancelled and refused once the roll moved, an untracked roll used up | 29 / 0 |
| `e2e/api/contractor-bundles-test.mjs` (new): My Work bundles; S5 count-in own and refused for another's; E28; reasons on own work; another's step refused; Decide and the bundle scan stay the office's; E18; E29; E30; the bundle scan's sentence, a phone link (E27) and a code that is no bundle | 23 / 0 |
| `e2e/browser/floor-scan.mjs` (new): count-in scan refuses another order's bundle and adds one once; Record work refuses one on its way and fills one in hand, asks why; the contractor pick; New transfer from a scan; on a phone, the camera button, a scanned bundle counted in and worked on from My Work; dark and light, 360 px | 24 / 0 |
| `tools/check-floor-capture.ts`: + a send with nobody named takes the sending step's contractor | 9 / 0 |
| `tools/check-production-floor.ts`: runs with the reasons switched off in its own rolled-back transaction, so it keeps checking the floor as before (the reasons are the new check's) | 91 / 0 |
| Every earlier check: phone 17, sticker resolve 43, lay figures 28, sticker tracking (demo 103, copy of live 99), packet FIFO 30, cartons 28, garment tags 17, job work 31, API scan 36, browser sticker pages 26, browser floor 14, contractor login 43, contractor screens 17, email optional 16 | all passed |
| `tools/check-job-work-out.ts` (Job Work Out's) | 265 / 0 on the last run. Twice before it was 264 / 1: "the 2 damaged leave stock at their value" expected ₹38.19 and got ₹38.21, then ₹38.20. The inspection takes damaged goods out of the hold at the hold's average rate, and each run of the check leaves goods in the hold on the shared demo, so the average moves from run to run. This build writes no stock. For the Job Work Out session. |
| Type checks, API and web | clean |

### 16.5 Lists read only to their first page (owner, 12 Dec 2026)

New transfer took a scanned bundle's job card, missing from its list of open cards, to be closed. Its list was the first 200; and a scan before the list had loaded at all did the same. Both now open the card (`f690245f`). The same pattern was looked for across the code: a list read to its first page (a `limit`, or a `take` with no paging), and a record not in it then treated as closed, missing or not allowed.

One fact sits behind several: the masters' list address returns at most 200 rows whatever `limit` asks for (`apps/api/src/lib/crud.ts`, `MAX_PAGE_SIZE = 200`), sorted by name or code, so the records past it are those that sort late.

**Fixed here** (this build's code, or the floor's):

| Where | What went wrong past the cap | Now |
|---|---|---|
| `services/jobCard.service.ts` `loadCards` | It read the newest 1,000 cards of orders not closed, then dropped the done ones: an older open card left the job-card list, the board, the stage sheets and the stage tabs' counts. (The demo has 285 such cards, so it was not yet reached.) | Reads every matching card, a thousand at a time. |
| `production/floor/SendOnDialog.tsx` | The route's own outside unit, past the first 200 suppliers, showed as "Pick the unit…" (it was still saved). | The route's unit is always offered. |
| `inventory/FinishedGoodsDialog.tsx` | An order past the open orders listed (300): FG In did not know it was job work, so it priced the customer's pieces at our rate and could refuse the save for want of a BOM cost. | The order is read on its own and joins the list. |
| `settings/ContractorLoginDialog.tsx` | Contractors past the first 200 could not be given a login, and one past it showed blank on its own login. | Every contractor is read. |

**For other sessions** (their code: found by reading it, not run; the two most serious were checked by eye). Each is "a list's first page, then not-in-the-list taken as closed, missing or not allowed":

| # | Area | Where | Past the cap | How serious |
|---|---|---|---|---|
| 1 | Job work | `inventory/jobWorkOrders/JobWorkOrderDialog.tsx`: MOs `limit=200`, sales orders `options` (300) | Editing a draft whose MO or SO is past the cap: "whose" is lost, and the save forces every line to `OWNED` — the customer's material saved as ours. | High |
| 2 | Purchase | `purchase/PurchaseBillDialog.tsx`: suppliers `limit: 500` (gets 200) | The supplier is not found: no payment terms (no due date), tax mode null so CGST+SGST is shown and priced for an unregistered or other-state supplier, TDS default and the PAN check skipped. | Medium-high |
| 3 | Purchase, masters | PO and bill dialogs: HSN/SAC `limit: 500` (gets 200; SAC 99… sort last); `MasterFormDialog` 200 for suggestions | A charge type's default SAC taken as switched off: the charge falls to manual and its GST is lost. Item and category forms say a code "is not in Masters → HSN / SAC Codes yet". | Medium |
| 4 | Job work | `routes/jobWorkOrders.routes.ts` (100 open orders per job worker) and `JobWorkDialogs.tsx` | Send out from an order's page: the order is silently unpicked and cannot be picked again. | Medium-low |
| 5 | Purchase | `purchase/PurchaseOrderDialog.tsx`: styles `limit: 500` (gets 200), suppliers (200) | Lines from a requisition lose their style link ("Not in master") and are saved unlinked; the supplier's tax mode, bill-to and "Kind attention" are lost. | Medium |
| 6 | Job work | `routes/inventory.routes.ts` (the 500 oldest rolls) and `JobWorkDialogs.tsx` roll scan | A real roll scanned is refused: "not one of these rolls in this store". | Low-medium |
| 7 | Masters, job work | `masters/JobWorkerStore.tsx`: warehouses `limit=200` | Says a job worker has no store when it has one; creating one is then refused (`HAS_STORE`). | Low |
| 8 | Job work | `JobWorkDialogs.tsx` receive, `jobWorkOrders/InspectDialog.tsx`: stores capped at 100 | The store goods left from is not found: they are set to come back into another store. | Low |
| 9 | Inventory | `inventory/CustomerMaterialDialog.tsx`: customers 300 (gets 200), sales orders 300 | Reopening a receipt shows a blank customer and order; the QC hand-over summary prints no customer. | Low |
| 10 | Purchase | `purchase/PurchaseNoteDialog.tsx`: suppliers | The print preview loses the supplier's state code. | Low |

Near it, not the same pattern (the record is simply not offered): `/production/plannable` takes 300 orders before filtering; the credit note lists 200 invoices; suppliers and customers past 200 cannot be picked in a new PO, bill or customer receipt; "print group" prints at most 500 stickers.

---

## 17. Phase 4 as built: process fields (12 Dec 2026)

Branch `feat/sticker-tracking-phase-4`, stacked on `feat/sticker-tracking-phase-3` (it builds on Phase 3's Record work). Local only: not pushed, no pull request, nothing on live.

### 17.1 What is built

**Each process keeps the fields recorded at it (R31).** `Operation.captureFields`, a list of `{ key, label, type, unit, options, required, min, max, appliesAt }`:
- `type` is `number`, `text`, `choice` (pick from a list), `date` or `yesno`;
- `appliesAt` says when it is asked: `work` (with Record work), `return` (when goods come back from an outside unit) or `close` (when the pieces are sent on from the step).

Process Master's save checks the template (`services/sticker/captureFields.ts`, `templateSchema`):
- keys unique, lower-case, and kept when the field is renamed;
- names unique;
- a count is never a field: a name or key like done, damaged, rejected, rework, short, B-grade, received, pieces or qty is refused, saying the floor keeps it already;
- a choice needs two options;
- the lowest is not above the highest;
- at most 20 fields.

It also tidies the template: a unit, lowest and highest only on a number, options only on a choice.

**The editor (Masters → Processes).** A section "Fields recorded at this process" (`ProcessFieldsEditor`):
- one card per field: name, kind, when asked, required, and by kind the unit, lowest and highest, or the options;
- move up or down, remove, add (up to 20);
- what is wrong with a field shows under it as it is typed;
- beside the list, the form as a phone shows it, point by point, and it can be filled in to try it;
- a new field's key follows its name until it is saved, then stays.

The Processes list has a "Fields recorded" column.

**A save checks its values and keeps them as they read (R31).** `WipEvent.data` holds `[{ key, label, unit, value }]`:
- The values are checked against the step's process for the point the save is at (`services/sticker/processData.ts`). Any other key is refused, including a field asked at another point.
- Each value is kept in its own form: a number as a number, text trimmed (at most 200 characters), a choice as the option's own spelling, a date as `YYYY-MM-DD`, yes or no as true or false.
- Each value is kept with the field's label and unit as they are at the save, so renaming or removing a field later never changes how an old entry reads (S8).
- A refusal names the step and says what is wrong: "Washing: Shrinkage length is 0 to 15 %, not 20."

Where values are asked:
- **Record work** (`work`). Required fields are asked when pieces were done. A save of damaged, failed or short pieces alone is not asked for them.
- **Back from a unit** (`return`). Required fields are asked when pieces were accepted.
- **Send on** (`close`), from the sending step's process, checked before anything is written. They are kept on the send's event, which is filed under the step the pieces go to, as sends are.

The floor (`flowSummary`) gives each step its process's fields, and My Work gives each bundle in hand the fields of its step.

**The forms.** `ProcessFieldsForm` puts one box per field, in the template's order, sized for a phone:
- a number box (`StepInput`, never capped, so a figure above the highest is said to be out of range rather than quietly lowered);
- a text box;
- a pick from the options;
- a date;
- Yes and No buttons.

It appears in Record work, Back from a unit, Send on, and My Work's Record work on the phone. The screen says what is missing or wrong in the server's own words (`lib/processFields.ts`) before saving, and the server checks again.

**Where saved fields are read.** In their own words, as saved ("Recipe: Stone · Load no.: L-17 · Shrinkage length: 3 %"):
- the job card's day-by-day log (beside the document);
- a bundle's line on the stage;
- the sticker page's story;
- the order's event list.

**Short at the step (§4.3).**
- Record work has a **Short** column, with a reason per line as for damaged (`shortReasonId`), required once the master has reasons for pieces. The pieces go `WIP → SHORT` at the step, with the reason on the row.
- **Decide** settles them, as a transfer's short is settled:
  - **found**: back in hand, by anyone who may decide;
  - **written off**: by a production manager, keeping the reason the short was recorded with.
- A transfer's short at the same step stays the transfer's. Decide takes only what was recorded short at the step (`houseShort`: short held there, less what is open on transfers counted in there) and says so when asked for more.
- An undo of Record work is refused once the short it recorded has been found or written off, so it can never take a transfer's short instead.
- The stage shows "N pcs short when counted here — found, or written off", whose Decide opens on the short.
- Decide now offers the pieces waiting for a decision first: damaged, failed, short, and then done found faulty after all.

**The stage sum (R32).** Record work has a "Stage sum" column, live per bundle as numbers are typed: "Received 10 = 6 done + 1 short + 3 in hand".
- It is read off the floor ledger (`services/sticker/stageSum.ts`, `bundleStageSums`):
  - received: counted in, an excess, a short found on its transfer, or straight into a unit's hands;
  - against it, what work and a unit's return made of it: done, damaged, rejected, rework, B-grade, short;
  - plus what went on or was packed straight from hand.
- Pieces put back in hand to be worked again (rework done at a check, a short found) show as "+ N back again" beside received, so nothing is counted twice.
- When more is typed than is in hand, the sum shows in the warning tone and the save is refused, so a bundle closes at a step only when the sum holds.

### 17.2 Where it departs from the prompt or this note

- **Required fields are asked when pieces were worked**, not on every save: a save of losses alone is not asked the recipe. Otherwise a damaged piece found before any washing could not be recorded.
- **`close` is "when sent on".** There is no other moment a bundle closes at a step. The values go on the send's event. At the last step the pieces go into finished goods instead, which asks no fields, so "when sent on" fields of a last step's process are not asked.
- **The stage sum shows on Record work**, the stage's own form. Count in, Back from a unit and Send on keep their own totals. R32's "will not close a bundle until it holds" is the ledger's rule already: nothing leaves hand that is not there.
- **B-grade is in the sum.** R32's list leaves it out, but B-grade pieces are an outcome at the step in this ERP.
- **`floor.service.ts`** (§7): `recordWork` has `data`, `short` and `shortReasonId`, as §7 planned. Beyond that:
  - two lines each in `dispatch` and `vendorReturn` for the fields (the schema spread and the `postEvent` spread, as §7 rule 1);
  - `decide` takes `SHORT`, with `houseShort`;
  - `undoEvent` has the short guard.
  
  Job Work Out's follow-up PR may touch `dispatch` and `vendorReturn`, so these are small and in the same shape as Phase 3's.

### 17.3 Migration (local only)

`20261214150400_sticker_process_fields`: `operations.captureFields` and `wip_events.data`, both nullable JSON. Additive: no existing row changes, and old code never writes them. Applied with `migrate deploy` to the demo, clean and both live-copy databases. `migrate diff` shows only the old drift. On live: after Phase 3's four, with "APPROVED FOR LIVE", in the §13.5 order.

### 17.4 Checks

| Check | Result |
|---|---|
| `tools/check-process-fields.ts` (new). Without a database: the template rules (keys, names, counts refused by name or key, choices, ranges, 20 fields); values (shrinkage 20 refused with the range, required only when work was done, a stray key or one from another point refused, choice in its option's case, numbers from text, yes or no, dates); how a saved entry reads; Process Master's schema. On the demo, rolled back: S8 at washing, refused and saved; the rename leaves the old entry reading "Load no."; a short with no reason refused, then saved with it; a decision cannot take a transfer's short; found, and written off by a manager only; an undo refused once its short was settled; the transfer's own short still settled on the transfer; Send on asks "Dried"; Back from a unit asks the unit's lot no. and refuses a work field; the floor's steps carry their fields | 56 / 0 |
| `e2e/browser/process-fields.mjs` (new), data from `tools/e2e-process-fields-setup.ts` (ZZTEST, demo only). Process Master: list column, editor, phone preview, a count refused. Record work: fields asked, the live stage sum, a short asks why, the recipe asked, shrinkage 20 refused and Record waiting, saved with labels and units; the API refuses 20 too. The rename saved with its key; the log still reads "Load no.". The short decided as found. Send on asks "Dried". A contractor's phone: My Work asks the fields, records them as theirs under the new name. Dark and light, 360 px, nothing spills sideways | 33 / 0 |
| Every earlier check: phone 17, floor capture 9, floor reasons 23, challan rolls 29, lay figures 28, sticker resolve 43, production floor 91, packet FIFO 30, cartons 28, garment tags 17, sticker tracking (demo 103, copy of live 99), job work 31, API scan 36, browser sticker pages 26, contractor login 43, contractor screens 17, browser floor 14, email optional 16, contractor bundles 23, floor scan 24 | all passed |
| Browser sticker pages, in the full run | 18 / 1 once: the scanner-mode burst (C5) timed out waiting for the page to open. Run again on its own: 26 / 0. Nothing it covers was changed in Phase 4. |
| `tools/check-job-work-out.ts` (Job Work Out's) | 264 / 1: "the 2 damaged leave stock at their value" expected ₹62.50, got ₹61.20. The shared demo's hold-average drift noted in MIGRATION-NOTES, now larger as leftovers pile up. Job Work Out's code and check are unchanged here. |
| Type checks, API and web | clean |
| `migrate diff` against the clean copy | only the five old drift lines |


---

## 18. Phase 5 as built: wash lots and bundle split (12 Dec 2026)

Branch `feat/sticker-tracking-phase-5`, stacked on Phase 4. Local only: not pushed, no pull request, nothing on live. Before it, Phases 3 and 4 were rebased onto `main` (#159 moved the API's app out of `index.ts` into `app.ts`): the one conflict, `index.ts`, was resolved by keeping main's file and putting Phase 3's three additions (the My Work routes, the PIN rate limit, `/api/my-work`) into `app.ts`. Type check clean; contractor login 43 / 0 after it.

### 18.1 What is built

**Built to the owner's decision of 12 Dec 2026 (§4.0): a bundle keeps its sticker through the wash.**

**A process says whether bundles go through it in lots.** Masters → Processes has "Bundles go through it in lots (wash lots)" (`Operation.worksInLots`). Its stage then shows a **Wash lots** panel.

**Start wash lot (R25).** Scan or tick the bundles in hand at the washing step (`StartWashLotDialog`):
- all of one order (E22: another order's bundle is refused, naming it);
- each whole;
- none already in a lot not yet closed;
- all on our floor, or all with one wash unit.

A bundle not there is refused with where it is, in the scan box's own sentence. The lot gets its code from the new `WL` series (WL-2627-0001), a link from each bundle with its pieces, the step's contractor or the one picked, the recipe and a note. Nothing moves on the floor. Its tag opens to print.

**Washed**: the lot is out of the machine and waits to be counted out.

**Count out (R26), the usual way: bundle by bundle, under their own stickers.**
- Every piece of each bundle comes out, or is damaged, rejected (a shade-off) or short, each loss with its reason. Refused otherwise, naming the bundle: "B002: 11 pieces in the wash, but 10 accounted for (10 out)".
- On our floor it is one Record work; at a wash unit, the unit's return on its open job work order. A piece lost at the unit is damaged at the unit (chargeable to it), on a line of its own with its reason.
- The process's fields are asked as Phase 4 set: with the work on our floor, when goods come back at a unit.
- The event carries the lot's id.

**When the washer mixed the bundles** (a box on the same window, with how they were mixed, required): counted out size by size instead.
- Per size: in = out + damaged + rejected + short. More out than in is refused (E23), as is a size not in the lot.
- One `REGROUP` event moves every piece in the lot into new bundles made out of the lot, numbered on from the order's last (`ProductionBundle.washLotId`).
  - The new bundles are made by what comes out, in the cutting's bundle size, and a size's losses go on its last new bundle.
  - A new bundle's own count (its sticker) is the pieces that come out in it.
- The work is then recorded on the new bundles, with links from the lot to each. Their stickers open to print; the window shows them before the save.

**The ledger's rule for `REGROUP` (§4.2)**, in `postEvent`:
- it names its lot;
- every place, colour line and size nets to nothing;
- pieces come only from bundles linked into the lot and go only into brand-new bundles made out of it, never a bundle that does both.

**Undo count-out** (production edit) takes back the work and then the re-bundling, while the pieces are still where they were put. New bundles stay on file, empty, their links undone. The lot is washed again.

**Cancel** (a lot not counted out): its links are undone and its bundles are free for another lot.

**Bundle split (R24, E21).** "Split a bundle" on the stage's bundles tab, for a production manager (`SplitBundleDialog`):
- It splits a bundle where its pieces lie, in hand or done at the step, on our floor or with a unit.
- The pieces going ahead get a new bundle numbered on from the order's last, made from it (`parentId`, `splitAtStepId`, its plies). The `SPLIT` event and a link carry them.
- Both stickers open to print.
- Refused for a bundle holding pieces made as another size, and for all of it ("send it on whole"). Undone while the pieces are still where they were put.

**Where it shows:**
- **The wash lot's sticker page** (`/s/WL-…`): what it is, where it stands (In the wash, Washed, Counted out, Cancelled), its bundles and pieces, the unit or contractor, the order, and its history (into the wash, washed, and every floor event on its bundles and on bundles made out of it from then on).
- **The tag** (`/print/wash-lots`, 75 × 50 mm): its code as a QR with the sticker link and as bars, the order, the step and unit, the recipe, the bundles that went in with their pieces. A reprint keeps the code and is audited.
- **The stage's day-by-day log and the order's events** name the lot. Pieces handed on by a split or a re-bundling count once in the stage sum (R32): received by the new bundle, not by the one that gave them.

### 18.2 Where it departs from this note or the prompt

- **Start takes bundles already in hand at the washing step.** §4.3 had a bundle still done at the step before sent with the lot, in the same transaction. That would leave it on its way, not countable. It is refused instead, saying where it is, so the transfer card stays the record of the move.
- **`Operation.worksInLots`** is new (not in §2's diff). Nothing in code may name washing, so a process says it works in lots.
- **New bundles in a re-bundling follow what comes out**, in the cutting's bundle size, the losses on the last of each size. With S4's figures, a bundle size of 21 or more gives one bundle of 21 out and 1 rejected; the check uses a bundle size of 11, so 22 in becomes 11 + 11.
- **At a wash unit there is no "short"**: a unit's return has none. Pieces lost there are damaged at the unit, chargeable to it, each with its reason.
- **Contractors on their own phones** do not start or count out lots yet: the office or a supervisor does (Q1's default: supervisor mode first). Their logins are refused by the existing scope.
- **Track & trace** opens a wash lot through its sticker page; its own search reaches it through the order.

### 18.3 Migrations (local only)

- `20261214150500_sticker_regroup_enums`: `REGROUP` and `WashLotStatus`, alone, as Postgres needs.
- `20261214150600_sticker_wash_lots`: the `wash_lots` table; `washLotId` on bundles and floor events; `operations.worksInLots` (default off); the `WL` series for every company. Also in `seed-core.ts` and Settings' series labels.

Both are additive. They were applied with `migrate deploy` to the demo, clean and both live-copy databases, and `migrate diff` shows only the old drift. On live they go after Phases 3 and 4's five, with "APPROVED FOR LIVE".

### 18.4 Checks

| Check | Result |
|---|---|
| `tools/check-wash-lots.ts` (new), rolled back. Start: only where the process works in lots; a bundle not there, with where it is; E22; a bundle in another open lot; the WL code and links. Count out: unaccounted and too many refused, a shade-off with no reason refused; bundle by bundle under their own codes; E24 shade-off on its own bundle with its reason and payer; the short; undo; cancel. S4 (mixed): E23, a size not in the lot, new bundles numbered on (11 + 10, 10), nets to nothing size by size, the reject on the last new bundle, links, the lineage up through the lot to the bundles and the lay, the stage sum for a new bundle and the giver; the ledger's own refusals; undo leaves the new bundles empty. A wash unit's lot through its return, a lost piece damaged at the unit with its reason. E21 split: manager only, not all of it, numbered on from where it lay, its link, undo. E34: a garment from a bundle on two rolls traces to both with their plies. The lot's sticker and story | 40 / 0 |
| `e2e/browser/wash-lots.mjs` (new), data from `tools/e2e-wash-lots-setup.ts` (ZZTEST, demo only). Process Master's box; start by scan and "All of them", the tag printed; washed; counted out bundle by bundle with a reject's reason; undo; mixed, by size, with the preview and how, the new stickers printed; the lot on its sticker page with its history; a manager's split with both stickers printed; the panel on a 360 px phone, dark and light | 24 / 0 |
| Floor checks after the server part: production floor 91, floor reasons 23, process fields 56, floor capture 9, sticker tracking 102, lay figures 28, sticker resolve 43 | all passed |
| Type checks, API and web | clean |


---

## 19. Phase 6 as built: reports (12 Dec 2026)

Branch `feat/sticker-tracking-phase-6`, stacked on Phase 5. Local only: not pushed, no pull request, nothing on live. The reports read what is there; one migration came with the owner's turnaround decision (§19.5).

### 19.1 What is built

The §9 reports, through the report registry like every other: each has its filters, analysis, caveats, Excel (Summary + Data, a Pivot where it helps), CSV and print. They sit under Reports → Production. Following the owner's rule of fewer reports with tabs, the eight subjects are four new reports and a second tab on Roll Reconciliation.

| Report (tab) | What it reads | Reconciles to |
|---|---|---|
| **Roll Reconciliation — Rolls** (Phase 2) | Hand-overs, lays' roll rows, declared waste | The package moves |
| **Roll Reconciliation — Consumption against BOM** (new tab) | Lay by lay: (laid + damaged at the lay) ÷ pieces cut, rejects included; a typed lay's used + wasted. Against the order line's BOM for that fabric, size by size where the BOM gives a size its own quantity, with its wastage. Over / under in the fabric's unit, and % | S1: 1.55 m a piece |
| **Floor Differences** (R33) | Every difference, newest first: fabric short (or over) at count-in, damaged or short on a lay, declared waste; pieces rejected at a lay (by size); pieces damaged, rejected or short at a stage, including in the wash. Each row: where found, who held it (the sender for a count-in short), the reason, who pays (from the reason), where it stands. For a piece: waiting, or what was decided (reworked, B-grade, written off, passed, checked again, found, never sent). For a short: waiting to be settled, or settled. Totals by unit: metres and pieces never added | One row per +DAMAGED, +REJECTED and +SHORT entry not undone, and per lay reject by size |
| **Floor Performance — Stage yield** | Order by order and stage by stage: in, done, damaged, rejected, rework, B-grade, short now, in hand, at a unit, done to send on; yield = done ÷ in. Through the same figures the stage sheets show | `balancesOf`: in hand, waiting, short |
| **Floor Performance — Turnaround** | Bundle by bundle at each stage: days on the way (sent → counted in) and at work (counted in → sent on; at a unit, sent → back). Late at an outside unit against its job work order's due date; on our floor against the process's normal turnaround, or the days-held setting where it names none (§19.5). On time, late, still there (late), no due date; and what each due date came from | — |
| **Floor Performance — Scan rate** | Week by week, stage by stage and person by person: entries whose bundles were all scanned, out of all | — |
| **Contractor Scorecard** | A month (this month when blank). Each contractor's confirmed work: pieces handled, fabric laid, on time, damaged, rejected, short and rework rates, fabric lost on their lays against the cutting norm, pieces and metres they pay for. **Planned, not confirmed is a column of its own and is scored nowhere** (owner, 12 Dec 2026) | The work entries named to contractors that month, confirmed and planned apart |
| **Live WIP Map** | Every open sticker and who holds it: each bundle place by place (in hand, done and waiting, on its way, damaged, at a unit…) and each roll on the floor, with days held and those held too long (the days-held setting) | The open balances; the packages on the floor |

### 19.2 Where it departs from this note or the prompt

- **Five report entries, not eight**: Consumption against BOM is Roll Reconciliation's second tab (both are fabric on the floor), and Stage yield, Turnaround and Scan rate are the tabs of Floor Performance.
- **The time norm** (owner, 12 Dec 2026, §19.5): at a unit, the job work order's due date; on our floor, a new "Normal turnaround (days)" on the process, falling back to the days-held setting.
- **The scorecard's fabric loss norm** is the cutting process's own loss norm, else the default process loss norm (Settings → Preferences), as job work uses.
- **A lay's reject has no reason field** (R12 kept it by size), so its row reads "Reason not recorded".
- **Shares are fractions to the engine** (0.2 prints 20%), as every other report.

### 19.3 Fixes to Phase 5 found here

Running the trace-link backfill check on the demo after the browser tests showed:
- A manager's split wrote its link as `SPLIT` keyed by the event. The backfill writes `BUNDLE_SPLIT` keyed by the bundle made, so the two disagreed.
- The backfill did not know bundles made out of a wash lot.

Both are fixed on the Phase 5 branch (its fourth commit): the split writes the backfill's form, the backfill plans lot → bundle links and an undone split, and a bundle's link into a lot (the lot's own record) is not called stray. Two split links my own browser test had written in the old form on the shared demo (ZZTEST, today) were marked undone, and the backfill wrote them again.

### 19.4 Checks

| Check | Result |
|---|---|
| `tools/check-floor-reports.ts` (new), read only, on the demo: every tab runs with its defaults and builds its workbook; the live WIP map's pieces are the ledger's open balances and its rolls the packages on the floor; stage yield agrees with the balances on 68 stages of 40 open orders; the difference log has a row for every floor loss and lay reject; every row says who pays; the scorecard scores the confirmed pieces (160) and keeps the planned (63) apart | 15 / 0 |
| S10 in `check-sticker-tracking.ts` (S1's scenario, rolled back): the difference log has the 0.60 m short at count-in (the sender's, the supplier paying), the 1.20 m damaged on the lay (Weaving flaw, the supplier), the 1 rejected size at cutting; consumption 1.55 m a piece; the WIP map's pieces are the ledger's | 107 / 0 (5 new) |
| S10 in `check-wash-lots.ts`: the shade-off at the wash ("Shade variation", the supplier, waiting a decision); stage yield at the wash against the balances; the WIP map with the new bundles | 43 / 0 (3 new) |
| `e2e/browser/floor-reports.mjs` (new): Reports → Production lists them; each opens, every tab too; each downloads as Excel; a report fits a 360 px phone, dark and light | 25 / 0 |
| Type checks, API and web | clean |

### 19.5 Turnaround against each process's own norm (owner, 12 Dec 2026)

- **Work at an outside unit** is late against its job work order's due date. One whose order names no due date is never late; it is listed apart as "No due date", with an exception on the report saying how many.
- **Work on our floor** is late against the process's **Normal turnaround (days)**, a new box in Masters → Processes (whole days, 0–365). Left blank, the days-held setting decides, as before.
- The Turnaround tab has a **Due by** column: the job work order, the process, or the days-held setting. The Contractor Scorecard's "On time" follows the same rule.
- **Migration** `20261214150700_process_normal_turnaround`: `operations.normalTurnaroundDays`, nullable. Additive. Applied with `migrate deploy` to the demo, clean and both live-copy databases; `migrate diff` shows only the old drift.

| Check | Result |
|---|---|
| `tools/check-wash-lots.ts`, rolled back. On our floor: 0 days, late by the process; 5 days, due 5 days after the count-in, not late yet; blank, the setting decides; whole days only. At a unit due yesterday: late by the order, its process's own norm unused. No due date: "No due date", never late | 49 / 0 (6 new) |
| `tools/check-floor-reports.ts`, read only: every bundle-stage on the demo has its due date by the rule (181: 177 by the setting, 4 at a unit; no process on the demo names one yet) | 16 / 0 |
| `e2e/browser/floor-reports.mjs`: Process Master has the box; the Turnaround tab shows Due by | 27 / 0 |
| `e2e/browser/process-fields.mjs` (Process Master's form) | 33 / 0 |

---

## 20. Phase 7 as built: saves kept on the phone with no signal (12 Dec 2026)

Branch `feat/sticker-tracking-phase-7`, stacked on Phase 6. Optional in the prompt; built at the owner's word ("complete remaining phases"). Local only: not pushed, no pull request, nothing on live. **No migration**, and no change on the server.

### 20.1 What is built

- **A queue in the phone's browser** (`lib/offlineSaves.ts`, IndexedDB). A save that cannot reach the server waits there with its client key, what it was in words, when it was saved and who saved it:
  - "cannot reach" means no answer (no signal), or 502, 503 or 504 (the server waking);
  - a refusal is an answer: it is shown as before and never kept.
- **My Work** (the contractor's phone) sends its three saves through it: a bundle's count-in, a roll's count-in, and Record work. Kept, the card says "Saved on this phone: waiting for the signal" and its button stops, so it is not saved twice.
- **Sending them** (`KeptSavesPanel`):
  - how many wait, in words, with **Send now**;
  - they go by themselves when the signal returns (`online`), when My Work opens, and every half minute while any wait;
  - one sent clears; one the server refuses moves to **Could not save**, with the server's reason, until the person taps **Read**.
- **The server is unchanged.** It checks every save again when it arrives (the pieces, the holder, the order, the contractor's scope) and stores it once by its key. A save that did reach the server before the signal dropped comes back as "already saved" and clears. The phone's clock (`capturedAt`) is when it was saved on the phone; the server's (`createdAt`) is when it arrived.
- **Only the person who saved them** sees and sends their kept saves. Another person signing in on the same phone never sends them as theirs: they wait for the one who made them.

### 20.2 Where it departs from the prompt

- **Only My Work keeps saves.** The office's windows are on a desk on a wire; a save there that fails says so, as before.
- **"Each saved scan"**: every My Work save is kept, scanned or typed; `scanned` stays what it was when saved.
- **Without a browser database** (a private window, a locked-down phone) nothing is kept: the save fails as it always did.

### 20.3 Checks

| Check | Result |
|---|---|
| `e2e/browser/offline-saves.mjs` (new), bundles from `tools/e2e-bundle-setup.ts` (ZZTEST, demo only), a contractor's phone at 360 px. With no signal: a count-in and Record work are kept, the phone lists 2 waiting, nothing reaches the server, the page fits. Meanwhile the office records 4 done on the bundle. The signal returns: one sent and one refused, said in words. The count-in is saved once, signed in, with the phone's clock from when it was counted. The work, more than is now in hand, is under "Could not save" with the server's reason until read; nothing is left waiting | 13 / 0 |
| Type check, web | clean |


---

## 21. Shipping, phase by phase (12 Dec 2026)

For the owner, who ships them one at a time, in order. Each branch is stacked on the one before; the stack sits on `main` at `6b07dada` (#173, 14 Dec 2026) and is rebased onto `main` at the start of each working day. Pull requests here are squash-merged, so after each merge I rebase the next branch onto `main`, which drops the commits already merged, and run its checks again before it goes up. Each phase's migrations run on live **before** its pull request is merged (docs/05; `MIGRATION-NOTES.md`): back up, `migrate status`, `migrate deploy`, as §13.5. Nothing below is on live yet.

| Phase | Branch | Migrations, in order | After it is live, a person sets up |
|---|---|---|---|
| 3 — contractors scan bundles | `feat/sticker-tracking-phase-3` | `20261214150000_users_email_optional`; `20261214150100_sticker_contractor_login`; `20261214150200_floor_contractor_source`; `20261214150300_wip_entry_loss_reason` | 1. Settings → Company → Default country code: `+91`. No contractor can be given a PIN before it. 2. Settings → People: a phone + PIN login for each contractor who scans. 3. The loss-reason list of §16.2a (decided by the owner, 12 Dec 2026), entered by hand in Masters → Loss Reasons (never from a seed): all 19, leaving out any of Job Work's eight already there. Job Work's workmanship reason is "Workmanship fault at outside unit"; if live still has it as "Stitching or workmanship fault", it is renamed in place, not added again. The first active reason for pieces makes reasons required on the floor. 4. The Job Work Out session adds its two calls for rolls coming back from a unit (§7 rule 8). Until then a roll's hand-over to a unit stays in transit. 5. Still from Phase 2: "Keep tracking after issue" on the fabric categories, and the sticker link address in Settings → Company. |
| 4 — process fields | `feat/sticker-tracking-phase-4` | `20261214150400_sticker_process_fields` | Nothing required. Masters → Processes: add the fields each process records (washing's recipe, load no., shrinkage). A required field then has to be filled in when work is recorded there. |
| 5 — wash lots and bundle split | `feat/sticker-tracking-phase-5` | `20261214150500_sticker_regroup_enums`; `20261214150600_sticker_wash_lots` (it also adds the `WL` number series) | Masters → Processes: tick "Bundles go through it in lots" on the washing process(es). Settings → Number series: check the WL series reads as wanted. The print settings' notes: bundle and wash-lot tags on synthetic label stock for the wash. |
| 6 — reports | `feat/sticker-tracking-phase-6` | `20261214150700_process_normal_turnaround` | Optional: Masters → Processes → Normal turnaround (days) for each in-house process. Where blank, the days-held setting (Settings → Preferences, 7 days) decides. Job work orders need their due dates for work at a unit to be judged. |
| 7 — saves kept on the phone | `feat/sticker-tracking-phase-7` | none | Nothing. Contractors' phones need an ordinary browser window (not private browsing) for saves to be kept with no signal. |
| 8 — paper cards and office entry | `feat/sticker-tracking-phase-8` | `20261214150800_paper_card_enums`; `20261214150900_paper_cards`; `20261214151000_card_contractor_time_zone` | Settings → Company: set the time zone; the floor's days are counted in it, and cards cannot be entered until it is set. Settings → Preferences → Paper cards: check the five settings (§22.6); the defaults are the owner's. For the photo of a card, file storage must be set up, as for other attachments. Print the work cards from a transfer's window and the lay sheets from a cutting issue. |
| 9 — a lay of several colours | `feat/sticker-tracking-phase-9` | `20261214151100_multi_colour_lay` | Nothing. The cutting sheet's "With other colours" is there for any colour issued to a cutter. |

**On live, after Phase 8 goes live and before any card is entered** (the owner, 14 Dec 2026): set Settings → Company → Time zone (for us, Asia/Kolkata). Nothing fills it in by itself. Until it is set, Enter from card refuses every card and the Contractor Day List does not open, both saying where to set it.

**Checks, 14 Dec 2026, after the rebase and the renames** (one full run on `feat/sticker-tracking-phase-9`, `main` at `6b07dada`): everything passes on the demo, the Job Work Out check (391) included. On a copy of live every check that can run there passes, the paper-card (80) and lay-group (28) checks included. The floor checks of Phases 3–5 give their test item a GST rate when the database's finished goods have none, so they run there too. The production-floor, packet FIFO, carton and garment-tag checks run on the demo only, by design. The Job Work Out check needs its API, which runs on the demo. Backfill dry runs: nothing left to write (demo 6,804 links, copy of live 532). Type checks for the API, the web and the database package are clean. Every API and browser test passes on the demo. The floor-scan browser test first lost its connection to the test API: it reused a connection the API had closed while the test's setup ran. It now tries such a request once more, and passes. Each branch's checks are run again after it is rebased, before it goes up.

**Order with Job Work Out Phase 5** (the owner, 12 Dec 2026). Job Work Out Phase 5 also changes `floor.service.ts`: send to a unit, floor challans and a unit's return. Sticker Phase 3 goes first, and Job Work Out Phase 5 is rebased onto it afterwards. Phase 4 changes the same file in the same places: `dispatch` (fields asked when sent on), `vendorReturn` (fields asked on a unit's return), `recordWork` and `decide`. Whichever of sticker Phase 4 and Job Work Out Phase 5 goes up second is rebased onto the other and its checks run again; if Job Work Out goes first, I rebase Phases 4–7 onto it. Phase 5 changes one line there (`floorOrderHead`); Phases 6 and 7 do not touch it.

**No pull request that conflicts** (the owner, 12 Dec 2026). Before any of these branches goes up, and at the start of each working day:

1. Fetch `main` and rebase the branch onto it, resolving every conflict on this side, so the pull request merges into `main` with none.
2. Test it against every other session's open branch with `git merge-tree` (it changes no branch and no files). An open branch is one that `main` does not already hold and that merges into `main` cleanly. A branch that conflicts with `main` itself is out of date and is left out: its own session rebases it first.
3. For each overlap, the pull request names the other branch, the file and who rebases. Under the agreed order, the branch that goes second rebases.
4. Run every check again (the table above) on the rebased branch.

Overlaps found on 12 Dec 2026 (`main` at `16869a0d`). Each is one or two places where both sides added lines at the same spot, and both are kept:

| Other branch (session) | With | Files (places) |
|---|---|---|
| `feat/jwo-3-receive-inspect`, with `fix/grn-store-past-cap`, `fix/capped-lists-money-stock`, `feat/jwo-4-settle-bill-value` stacked on it (Job Work Out) | Phase 3 | `inspect.service.ts`: one import line each (1) |
| the same chain | Phase 5 | `tools/backfill-trace-links.ts` (1) and `tools/check-sticker-tracking.ts` (1): Job Work Out tidied these two sticker tools; Phase 5 adds splits and wash lots to them |
| `feat/jwo-5-floor` (Job Work Out) | Phase 3 | `productionFloor.routes.ts` (1), `SendOnDialog.tsx` (2), `MIGRATION-NOTES.md` (1), and the chain's `inspect.service.ts` line |
| `feat/bom-fixes-costing` (BOM) | Phase 3 | `accessCatalog.ts` (1) and `Sidebar.tsx` (1): My Work and Style Costing added at the same place |
| `feat/bom-fixes-costing` (BOM; found 14 Dec 2026) | Phase 6 | `reports/registry.ts` (1): BOM Register and Style Costing added just above the roll report whose comment Phase 6 changed |
| `feat/book-grn` (purchase; out of date with `main`, so it rebases first anyway) | Phase 3 | `lockRow.ts` (1), `MIGRATION-NOTES.md` (1) |

**Rebased 14 Dec 2026 onto `main` at `41e88a3b`**, and again onto `6b07dada` (#173, job worker stores; no conflict), after #162 (Book GRN), #163, #165 and #169 (Job Work Out), #170 (GRN drafts), #171 (BOM fixes and Style Costing) and #172 (Sampling). Every branch in the table above is now on `main`, and each overlap was resolved on this side:

- Both kept: `accessCatalog.ts`, `Sidebar.tsx`, `reports/registry.ts`, `inspect.service.ts`, a user's relations in `schema.prisma`, and `MIGRATION-NOTES.md` (`main`'s entries first).
- `productionFloor.routes.ts`: Job Work Out's imports and the sticker ones together.
- `SendOnDialog.tsx`: `main`'s send to a unit, with its rate from the rate card and the challan's value from the BOM (the rate box is gone); the sticker build's unit fix, process fields and "Given to" on top.
- `floor.service.ts`: `main` took the rate off the send; Phase 8 adds only who the bundles are given to.
- `tools/backfill-trace-links.ts`: `main`'s database handle; Phase 5's splits and wash lots read through it.
- `tools/check-sticker-tracking.ts`: `main` now checks the links of the chain it makes, not every link on file; Phase 5's wash-lot exception is kept there.

Three changes on `main` needed changes here:

- An MO is released only with an approved BOM for every line (#171), and a challan to a unit takes its value per piece from the BOM's lines (#165). Each check now makes an approved BOM for its own test colour (`tools/testBom.ts`, one line at ₹100), in the phase whose checks need it (3, 4, 5, 8 and 9).
- Bundles go to a unit only once it is marked a job worker: the checks mark their test unit, inside their own transaction.
- A floor job work order now opens as in progress, and in progress and open both count as live (`FLOOR_LIVE`). A wash lot at a unit looked for an open one only, so its return was refused. Phase 5 now looks for either (a code fix, not only a check).

**Migrations renamed, 14 Dec 2026** (the owner). After the rebase the sticker migrations sorted before `main`'s newer ones, already on live. They are renamed to sort after `main`'s newest, `20261214140000_grn_drafts`, in the same order; the SQL is unchanged. Each phase renames its own, so every branch carries only the new names:

| Phase | Old name | New name |
|---|---|---|
| 3 | `20261213100000_users_email_optional` | `20261214150000_users_email_optional` |
| 3 | `20261213100100_sticker_contractor_login` | `20261214150100_sticker_contractor_login` |
| 3 | `20261213100200_floor_contractor_source` | `20261214150200_floor_contractor_source` |
| 3 | `20261213100300_wip_entry_loss_reason` | `20261214150300_wip_entry_loss_reason` |
| 4 | `20261213100400_sticker_process_fields` | `20261214150400_sticker_process_fields` |
| 5 | `20261213100500_sticker_regroup_enums` | `20261214150500_sticker_regroup_enums` |
| 5 | `20261213100600_sticker_wash_lots` | `20261214150600_sticker_wash_lots` |
| 6 | `20261213100700_process_normal_turnaround` | `20261214150700_process_normal_turnaround` |
| 8 | `20261213100800_paper_card_enums` | `20261214150800_paper_card_enums` |
| 8 | `20261213100900_paper_cards` | `20261214150900_paper_cards` |
| 8 | `20261213100950_card_contractor_time_zone` | `20261214151000_card_contractor_time_zone` |
| 9 | `20261213101000_multi_colour_lay` | `20261214151100_multi_colour_lay` |

The four local databases' `_prisma_migrations` rows were renamed to match, so none is applied twice: `migrate status` says each is up to date. None of the old names ever reached `main` or live.

**A fresh database builds** (14 Dec 2026): an empty scratch database on this machine, `migrate deploy` from zero with `main` (`6b07dada`) and the whole stack: all 213 migrations applied, no error, the sticker ones last and in order; `migrate status` up to date; no difference from `schema.prisma` in any table the stack touches. Seeded with the demo seed, the sticker checks pass on it: phone 17, floor capture 9, floor reasons 27, process fields 56, wash lots 48, floor reports 16, lay figures 28, sticker resolve 43, paper cards 80, lay groups 28, and sticker tracking 101 with 2 skipped (no roll or goods receipt on file). The roll-challan check skips by design (it needs stickered rolls). Sticker tracking needs a "floor return" (`FR`) number series, which the demo seed does not make; with one added it passes. The scratch database was dropped after.

Found on the way, not sticker code: a database built from `main`'s migrations alone differs from `schema.prisma` in three places in purchase tables (the delete rule of `purchase_order_lines.shortClosedById` and `supplier_payments.reversedById`, and the default of `grn_lines.packQtys`), and the demo seed makes no `FR` number series. Both are for the sessions that own them.

Open branches after the rebase (14 Dec 2026): `feat/auto-job-work-stores`, `fix/purchase-reports-audit`, `fix/style-costing-filter-row` and `fix/jw-in-stickers-scroll`. None overlaps any phase.

Earlier, on 12 Dec 2026: no overlap with `feat/sampling-cleanup`, `feat/sampling-materials-tabs`, `feat/ldcm-style-code`, `fix/po-same-item` or `fix/jw-in-stickers-scroll`. `fix/first-page-lookups` overlaps no open branch. Checked again on 14 Dec 2026 with Phase 8: the same branches, in the same places. Phase 8 also changes `tools/backfill-trace-links.ts` where Job Work Out did (the planner reads a given database handle); it uses Job Work Out's own words there, so that spot merges cleanly.

Other branches waiting for "create PR", not part of this chain: `fix/first-page-lookups`. It was rebased onto `main` at `16869a0d` (12 Dec 2026), has no migration and nothing to set up, and its tests passed then: FIFO 31, first-page lookups 16, bill terms 18 and 6. On 14 Dec 2026 it still merges into `main` at `41e88a3b` with no conflict; it is rebased and tested again before it goes up. It touches no sticker code.

**A local safety copy** of every sticker branch and `fix/first-page-lookups` is in `Desktop/LD ERP Backups/ld-erp-sticker-branches-2026-12-12.bundle` (a git bundle: `git clone <file>` or `git fetch <file> <branch>` brings any branch back). It is never pushed anywhere.

---

## 22. Phase 8 as built: paper cards and office entry (13–14 Dec 2026)

Branch `feat/sticker-tracking-phase-8`, stacked on Phase 7. Built from the owner's note of 13 Dec 2026 and the design doc's section "Paper cards and office entry: every step works without a phone". Many contractors have no phone and cannot read, so paper is a full path, not a fallback. Local only: not pushed, no pull request, nothing on live.

Every floor step can now be recorded three ways, and all three write the same floor-ledger entry:

| Way | Who types | Recorded as |
|---|---|---|
| Contractor's phone | The contractor | Signed in |
| Floor scan | A supervisor or the office, on the floor, picking the contractor | Picked |
| Paper card | The office, from the card the contractor filled | Paper (new) |

### 22.1 What is built

- **Entry source `PAPER`**, beside signed in, picked and planned. A floor event made from a card names its card entry (`wip_events.cardEntryId`). The entry holds:
  - the card and its version;
  - the work date written on the card (the event's date; the day it was typed is kept apart);
  - who typed it.

  A card the contractor signed or thumbed is `PAPER` and counts as confirmed in reports. An unsigned card stays "planned, not confirmed", as an entry with nobody named does today.
- **How it is done.** The card's saves go through the floor's own functions: count-in (`receive`), Record work (`recordWork`) and rework done (`reworkDone`). They run as the card's entry through the request context (`asPaperEntry`), so `floor.service.ts` is not changed.
- **The work card print** (`/print/work-card/<transfer>`). It is the transfer card laid out for filling in by hand, A4 across, black and white:
  - a QR with the card's number and version (`CUT/2627-0630/02#V2`);
  - a row per bundle with the pieces sent and blank boxes: received, done, alter, damaged, short, reason no., date back;
  - a totals row;
  - the numbered reason key (reasons for pieces, in Masters → Loss Reasons order);
  - the process's own fields as blank boxes (Process Master, §17);
  - boxes for the contractor's signature or thumb and the supervisor's.

  Each print is a new version (`floor_cards`). A reprint asks why, reads "Duplicate n", and shows only what is still out (P2). From then on the version before it is refused, on screen and in print (P8).
- **The alteration card**: the same card for pieces back to the same contractor to be put right. It refers to the work card (`#A1`) and carries no new pay (P11).
- **The lay sheet** (`/print/lay-sheet/<cutting issue>`) for a cutting issue still with the cutter. It lists the rolls the cutter may lay — this order's fabric on the floor, held by that cutter or by cutting — with blank plies, end-bit, damage and reason no. for each, spare rows, and the order's sizes with boxes for the pieces cut. The office enters the lay from it on the lay entry screen, as before.
- **Enter from card** (`/production/cards`, Production Floor → Enter from card). It is keyboard-first and follows the paper's order:
  - the card (scan its QR or type its number), the work date and a note at the top;
  - the contractor printed on the card — the one the bundles were given to — changeable only with a reason (P9);
  - "Signed or thumbed by the contractor";
  - then the rows, each checking itself as it is typed: received = done + alter + damaged + short + still in hand;
  - or totals by size, with the split shown before it is saved (P3), on this card or across every open card at the step (P4);
  - the process's own fields and an optional photo of the card;
  - **Save card** (Ctrl+S) is never greyed out: what is missing is said under it.

  A card is entered in parts, and one row takes several entries over time, each one new pieces (P2). What a phone, a floor scan or an earlier card entered shows under the row, with how, by whom and when; the same pieces typed again are more than is there, and the floor ledger refuses them (P1). Below the form are cards waiting for approval (Approve, for a production manager), cards entered lately (Take back), and a recut panel (P12) with Take back for a recut.
- **Recut** (P12): a damaged panel cut again from a scanned end-bit and put back in hand in its bundle. The fabric comes off the end-bit, and the trace records the end-bit → bundle link. The backfill works the link out too. A recut is taken back while nothing has moved on: the piece goes back among the damaged, the fabric back on the end-bit, and the link is undone.
- **Who the bundles are given to.** Send on asks for it at the next stage, the step's planned contractor to start with (the owner, 14 Dec 2026). The transfer keeps it (`process_transfers.contractorId`), its window shows "Given to", and the work card prints it. A transfer sent before this was asked prints the step's planned contractor, as before.
- **The floor's days** are counted in the company's time zone, set in Settings → Company (`company.timeZone`), never one from code: a card's work date, late entries, the contractor day list. Until it is set, a card is not entered, and the screen says where to set it.
- **The card's second-language words** are in one file, `apps/web/src/lib/card-words.json`, each beside what it means, to be corrected there without a change of code.
- **Reports**:
  - Floor Performance's "Scan rate" is replaced by **How entries were made**: phone, floor scan, paper, typed, week by week, stage by stage and person by person.
  - New: **Open Work Cards** (P17, P13) and the **Contractor Day List** (P23).
  - Turnaround and the stage times read the work date, not the day it was typed.
- **Settings → Preferences → Paper cards** (§22.6), with the owner's defaults.
- **The floor screens**:
  - "Work card" and "Alteration card" in a transfer's window, and "Work card" beside each card on a stage sheet;
  - "Lay sheet" on a cutting issue;
  - "Enter from card" on the Production Floor.

### 22.2 The edge cases

| # | Case | What the ERP does | Tested |
|---|---|---|---|
| P1 | Same work entered twice: phone then paper, two copies of a card, an offline phone save arriving later | A row takes several entries, each new pieces, and what was entered shows under it: how, who and when. The same pieces typed again are more than is in hand, and the floor ledger refuses them, naming the entries before ("entered before: 7 done — paper card …, by … on …"); a count-in when all that was sent is counted in is refused the same way. An entry waiting for approval holds back what it counts in, so it still goes in when approved. A phone save kept with no signal that was made before the card was entered is refused, naming the card; one made after it is new work | check P1 ×8, browser |
| P2 | Partial return | One row takes several entries over time (the owner: 60 back today, 40 tomorrow). Tested as 6 back five days ago and 5 four days later, on the same row of the same card; the 5 typed a second time are refused, and the row then has nothing left to take. A reprint still shows only what is still out | check ×5, browser ×2 |
| P3 | Tickets lost; pieces back loose by size | Totals by size, shared over the card's bundles of that size, oldest first; the split shown before saving; the entry marked "by size" | check ×3, browser |
| P4 | Loose pieces across two cards of the same contractor and step | Totals by size across every open card at the step | check |
| P5 | Contractor writes 100, office counts 98 | Both kept on the entry; the office count goes in the ledger; the 2 are short against the contractor until a supervisor settles them (Decide, as any short at a step) | check ×2 |
| P6 | More back than sent | Held as excess on the entry, not added to the ledger; the save says so | check |
| P7 | Card back days late | The work date is required; never after today, never before the bundles' last entry, counted in the company's time zone (Settings → Company). Older than the set days, an operator's entry waits for a production manager; nothing counts until it is approved. A manager's own entry goes straight in | check ×6, the time zone ×2 |
| P8 | Card lost | Reprinted as a duplicate; the one before is refused if it turns up | check ×3, browser |
| P9 | A different contractor did the work | The card names the contractor the bundles were given to, picked when they were sent (the step's planned one unless changed); the entry starts with them. Changed on the screen only with a reason, kept on the entry | check ×6, browser ×2 |
| P10 | Contractor's helper | Recorded under the card's contractor; the helper's name goes in the note | check |
| P11 | Alteration | The Alter column; the alteration card prints, refers to the work card and pays nothing new; entered, the pieces are put right | check ×2 |
| P12 | A panel damaged at stitching can be recut | The end-bit is scanned: the bundle's own roll, or another of the same fabric and lot. The piece goes back in hand in its bundle, the fabric comes off the end-bit, the trace records the recut. Another shade is refused, pointing to rejecting the piece for shade. Take back, while nothing has moved on: the piece back among the damaged, the fabric back on the end-bit, the link undone; refused once the piece was worked on, or the end-bit used since (a later recut taken back first frees it) | check ×10 |
| P13 | A piece missing a part | It stays in hand, keeping the card open on the open-cards report | check |
| P14 | Wrong size found | Size change, as before | existing checks |
| P15 | One contractor, two steps | One card per step: a card is for the step its transfer went to | check |
| P16 | Bundles taken to the contractor's own shop | Goods leaving our premises go on a job-work challan (GST): a work card for a transfer to an outside unit is refused, and so is a card entry marked as taken off the premises, both pointing to the challan | check ×2 |
| P17 | Card open for days | Open Work Cards: by days, contractor and stage, flagged after the set days | check ×2, browser |
| P18 | Piece-rate pay | Not built: the ERP works out no contractor pay today. When it is built, the pay-period lock is built with it (§22.4) | — |
| P19 | Typed into the wrong card or bundle | Take back, while nothing it recorded has moved on: its work undone, then its count-in; audited. Once its pieces were worked on, it stands | check ×4, browser |
| P20 | Network down at the office | Paper carries on; entered later under the late-entry rule (P7) | through P7 |
| P21 | Cutter lays a roll not on the lay sheet | Added on the lay entry by scanning its sticker; it must be held by that cutter or by cutting (the lay entry's own rule) | check ×3 |
| P22 | End-bit's sticker torn off | Found again by its PK number, the same code, and reprinted | check |
| P23 | End of day | Contractor Day List: sent, done, damaged or short, still out, open cards, cards not entered | check, browser |

### 22.3 Decisions, as the owner answered them (14 Dec 2026)

Put to the owner on 13 Dec 2026; answered on 14 Dec 2026, and built as answered.

1. **A row takes several entries over time** (answer: agreed, if partial returns still work). One row can take an entry today and another tomorrow (P2: 60 back today, 40 tomorrow), each one new pieces. What is entered once is not entered again: those pieces have left "in hand", so the same figures typed again are more than is there and are refused, naming the entries before. The screen shows a row's earlier entries under it instead of locking it. P2 passes under this rule (§22.2; `tools/check-paper-cards.ts`, "P2 …").
2. **An offline phone save against a card** (agreed): refused when it was made before the card was entered (the same work), taken when made after (new work). The floor ledger's balance stays the final guard against double counting.
3. **The contractor's figure (P5)** (agreed): a difference needs the row's reason number once Masters → Loss Reasons has reasons for pieces, as any short does.
4. **Late entries (P7)** (agreed, with a change): counted in days from the work date, in the time zone set in Settings → Company, not one from code. They are approved by a production manager (production "approve"); one entered by a manager goes straight in.
5. **The contractor printed on a card** (changed): the contractor the bundles were given to, picked by the office when sending them, with the step's planned contractor to start with. Entering the work for another contractor (P9) stays the exception, with a reason.
6. **Same shade for a recut (P12)** (agreed): the bundle's own roll, else a roll of the same fabric and lot number. A recut can be taken back while nothing has moved on, tested.
7. **The open-card alert (P17)** (agreed for now): a flag on the report, not a message to anybody.
8. **The second language** (agreed): it covers the card's own words — column heads, signature boxes, totals; reason names print as they are in Masters → Loss Reasons. The setting stays at None until a native speaker has checked each language. The words are in one file, `apps/web/src/lib/card-words.json`, to be corrected there without a change of code; each language there has a `checkedBy` for the name of whoever checked it.

### 22.4 Piece-rate pay (P18)

No contractor pay is worked out anywhere in the ERP today. Rates are kept on the Contractor master, on a routing step and on the process. Only an outside unit's job work order uses a rate, for its bill. HR & Payroll answers "not built". So nothing locks entries in a closed pay period; P18 waits until pay is worked out in the ERP.

**When contractor pay is built, the pay-period lock must be built with it** (the owner, 14 Dec 2026): once a pay period is closed and paid, no floor entry, card entry, Take back or recut dated in it may be made, changed or undone, as the books' lock does for vouchers.

### 22.5 Migrations (local only)

Applied with `migrate deploy` to the demo, the clean copy and both copies of live, never to live:

- `20261214150800_paper_card_enums`: `ContractorSource` gains `PAPER`, `WipEventType` gains `RECUT`, and the new enums `FloorCardKind` and `CardEntryStatus`. In a migration of their own, as Postgres needs.
- `20261214150900_paper_cards`: the `floor_cards` table (one row a print), the `card_entries` table (one row a card entered), and `wip_events.cardEntryId`.
- `20261214151000_card_contractor_time_zone` (the owner's answers, 14 Dec 2026): `company.timeZone` (empty until set in Settings → Company), and `process_transfers.contractorId` with its index and key (empty on every transfer sent before).

Additive only: two new tables and three nullable columns; no existing row changes.

### 22.6 Settings (Settings → Preferences → Paper cards)

| Setting | Default (the owner's) |
|---|---|
| Second language on work cards | None (Hindi, Marathi or Gujarati). Stays None until a native speaker has checked the language's words in `card-words.json` |
| Show the piece rate on work cards | No |
| Days before a card entry needs approval | 3 |
| Photo required when a card shows a difference | Off |
| Days before an open card is flagged | 3 |

### 22.7 Checks

| Check | Result |
|---|---|
| `tools/check-paper-cards.ts` (new), in one transaction rolled back: P1–P23 as §22.2; with the owner's answers (14 Dec 2026), the time zone from Settings → Company, the contractor given to when sent, a row taking several entries (P2), and a recut taken back | demo 80 / 0, copy of live 80 / 0 |
| `e2e/browser/paper-cards.mjs` (new), data from `tools/e2e-paper-cards-setup.ts` (ZZTEST, demo only): the work card and its duplicate from a transfer's window, which says who the bundles were given to; Enter from card (old version refused, what is missing said, a row from paper shown under it and confirmed in the ledger, the rest of the row entered later (P2), totals by size with the split, taken back); the lay sheet; the three reports; the settings, and the time zone in Settings → Company; the screen on a phone | 26 / 0 |
| `e2e/browser/process-fields.mjs`: Send on also asks who the bundles are given to at the next stage | 34 / 0 |
| Type checks, API and web | clean |

---

## 23. Phase 9 as built: a lay of several colours (14 Dec 2026)

Branch `feat/sticker-tracking-phase-9`, stacked on Phase 8. The owner asked to keep the option of several colours laid together on one marker, as many factories do for small colour quantities. The owner's answers (14 Dec 2026): only **one order's colours** share a lay; **each colour keeps its own ratio**; built as Phase 9 on the sticker stack. Local only: not pushed, no pull request, nothing on live.

### 23.1 How it works

- **Each colour stays its own.** Every colour on the lay is received against its own issue to the cutter, through the same save as a lay of one colour (`saveLay`). So each colour has its own:
  - cut number (its issue's);
  - job card, bundles and stickers;
  - roll moves, end-bits and links;
  - fabric used, wasted and left over.

  Bundles are tied colour by colour and size by size. They never mix.
- **The lay as a whole** is shown under one number: its first colour's cut number (`cutting_orders.layGroup` on every colour's cut). The cutting sheet says "laid with other colours, lay …" on each colour's cut.
- **Each colour's own ratio**: how many of each size one ply of that colour gives. It has its own marker length too, when it differs; otherwise it takes the lay's.
- **A colour added starts with the first colour's ratio and marker length** (the owner, 14 Dec 2026). If its ratio or its marker length is then changed from the first colour's, the window says beside it **"Different marker: only possible as a step lay on a longer table"**, and that colour keeps its own figures. The preview says the same for each colour (`differentMarker`, with the same words).
- **One save** for the whole lay, in one transaction: every colour is saved, or none. The same lay sent twice is saved once.
- **Refused**:
  - one colour alone (that is an ordinary lay);
  - a colour on the lay twice;
  - two styles;
  - a roll on two colours;
  - a roll of another colour's fabric (when the issue names its fabric);
  - and everything a lay of one colour refuses, colour by colour, with the colour named.
- **Undo**: a colour of such a lay is undone only with the whole lay. Every colour's bundles are cancelled and every roll gets back what it held, while nothing of it has moved on. The cutting sheet's Cancel on such a cut undoes the whole lay.
- **On screen**: the cutting sheet's **With other colours** (beside With rolls) opens **Lay of several colours**:
  - at the top, the lay's date, cutter (the issue's own picked to start with), marker length and pieces to a bundle;
  - the order's other colours with the cutter, ticked to join;
  - for each colour, its ratio, its own marker length if it differs, and its rolls scanned with plies, end-bit, damage and short;
  - the server's figures colour by colour, and what stops the save;
  - after the save, every colour's stickers open in one print.
- **The lay sheet** (`/print/lay-sheet/<first issue>?with=<others>`, from the window's "Lay sheet, all colours") prints every colour in its own box: its fabric, its rolls with blank plies, end-bit and damage, "a ply gives" and the pieces cut by size, and a line for its own marker.

### 23.2 Migration (local only)

- `20261214151100_multi_colour_lay`: `cutting_orders.layGroup` (nullable) and its index. Additive; no existing row changes. Applied with `migrate deploy` to the demo, the clean copy and both copies of live, never to live.

### 23.3 Checks

| Check | Result |
|---|---|
| `tools/check-lay-groups.ts` (new), in one transaction rolled back: an order of one style in two colours, each issued to one cutter from its own fabric. The colours offered; the lay sheet of both; the preview, each colour by its own ratio and marker; the refusals (one colour, a colour twice, a roll on two colours, a roll of the other colour's cloth, and a refused save writes nothing); the save (both cuts under the lay's number, pieces, bundles on each colour's own line, end-bits, links); the same lay sent twice; one colour not undone alone; the whole lay undone, every roll back; the same marker (the first colour's ratio, with or without the lay's marker length stated again) and a different one (another ratio, another marker length), each colour keeping its own figures | demo 28 / 0, copy of live 28 / 0 |
| `e2e/browser/lay-groups.mjs` (new), data from `tools/e2e-lay-group-setup.ts` (ZZTEST, demo only): With other colours, a second colour ticked, the lay sheet of both, each colour's ratio and roll, a roll under the wrong colour refused, the figures, the save with both colours' stickers, the cut saying it was laid with others; a colour added starting with the first colour's ratio and marker and no note (the same), and the note beside it for another ratio or another marker length alone (different), never beside the first colour | 18 / 0 |
| Type checks, API and web | clean |
