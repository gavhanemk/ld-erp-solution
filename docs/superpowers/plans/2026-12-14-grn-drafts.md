# Save draft for Receive goods and Book GRN — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Both receipt windows can save what is typed as a server-side draft that changes nothing (no GRN number, stock, lots, stickers or PO figures). Goods Receipt lists the drafts, reopens them, books them, or deletes them.

**Architecture:**
- A new table `grn_drafts` holds each draft's window state as JSON, beside its supplier, POs and challan, so no reader of `grn` ever sees a draft.
- A small router at `/api/purchase/grn-drafts` saves, lists, opens and deletes drafts.
- `POST /purchase/grn` takes an optional `draftId`, locks that draft, and deletes it in the same transaction as the receipt it books.
- The web side:
  - a "Save draft" button in the shared `ReceiptWindow`;
  - save and restore code in each dialog;
  - a Drafts tab on the GRN page.

**Tech Stack:** Express + Prisma 5 (schema `ld_erp`); Next 15 / React 19; checks in `tools/check-book-grn.ts` (API) and Playwright scratchpad checks (screen).

**Spec:** `docs/superpowers/specs/2026-12-12-grn-drafts-design.md` (owner approved 14 Dec 2026).

## Global Constraints

- Branch `feat/grn-drafts`, made from `feat/book-grn` (f8e093c7). **Do not commit to `feat/book-grn`**: its PR is open.
- LOCAL ONLY. No push or PR until the owner says so. The migration goes on live only after "APPROVED FOR LIVE", and before the merge.
- Migrations: never `migrate dev`, `reset` or `db push`; never `prisma format`. Write the SQL by hand and apply it with `migrate deploy` on the test copy `lderp_register` only.
- **"Save draft" needs only the supplier and at least one PO.** Nothing else is checked.
- **A draft changes nothing else:**
  - no GRN number;
  - no stock, lots or stickers;
  - POs unchanged;
  - the challan is not held for it.
- **Goods Receipt gets a "Drafts" tab:**
  - columns: Supplier, PO(s), Challan, Saved by, Saved at;
  - **Open** reopens the same window it came from, filled in;
  - **Delete** removes it.
- **Booking a draft** is the ordinary save, with every check run again. It gets its GRN number then, and the draft is removed once the receipt is saved.
- **Attachments** are added when booking. The draft keeps everything else, and the window says so.
- **Permission:** anyone who may create goods receipts (`purchase.grn` create) may save, open, book and delete drafts. The list needs view.
- **Owner's UI rules:**
  - plain words;
  - Save never silently disabled;
  - phone-friendly;
  - theme tokens, never `dark:`;
  - "Location", not "Store".

## Review Focus

1. **Two people book the same draft at once.** Exactly one receipt is saved; the other is refused with "already booked or deleted". The draft row is locked FOR UPDATE inside the save. Test: Task 3, `two bookings of one draft: one receipt`.
2. **A PO in a Book GRN draft is no longer waiting** (received in full or closed) when the draft is opened. That PO is left unticked and the window names it; the rest still open. Test: Task 5 screen check, `a PO no longer waiting is left out, said by name`.
3. **A draft whose PO has since lost a line, or whose payload is from an older shape.** Rows for lines no longer on the PO are dropped quietly; every other line comes back. Covered by `restoreEntries` (Task 4) and the Task 5 restore check.
4. **A huge payload** (thousands of roll rows) is refused with a plain message, not a crash. Test: Task 2, `a draft over 1 MB is refused`.
5. **A user who may only view Goods Receipt** cannot save or delete a draft (403). Test: Task 2, `a view-only user cannot save a draft`.

---

### Task 1: Table, migration, client

**Files:**
- Modify: `packages/database/prisma/schema.prisma`: add `GrnDraftKind`, `GrnDraft`, and back-relations on `Supplier` and `User`.
- Create: `packages/database/prisma/migrations/20261214120000_grn_drafts/migration.sql` (renamed `20261214140000_grn_drafts` on the rebase onto main: main's `20261214120000_job_work_floor` has the same timestamp)
- Modify: `MIGRATION-NOTES.md`: a new top entry, with the rollback note ("drop table; no receipt depends on it").

**Interfaces:**
- Produces the Prisma model `grnDraft`, shaped as below. Index on `supplierId`. Map: `grn_drafts`.

```prisma
enum GrnDraftKind { RECEIVE BOOK }
model GrnDraft {
  id String @id @default(cuid())
  kind GrnDraftKind
  supplierId String
  supplier Supplier @relation("GrnDraftSupplier", fields: [supplierId], references: [id], onDelete: Cascade)
  poIds String[]
  challanNo String?
  payload Json
  createdById String
  createdBy User @relation("GrnDraftCreatedBy", fields: [createdById], references: [id])
  updatedById String
  updatedBy User @relation("GrnDraftUpdatedBy", fields: [updatedById], references: [id])
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
}
```

- [ ] **Step 1:** Create branch `feat/grn-drafts` from `feat/book-grn`.
- [ ] **Step 2:** Write the schema block and the hand-written SQL (enum, table, the two user FKs, the supplier FK `ON DELETE CASCADE`, and the index).
- [ ] **Step 3: Verify.**
  - `migrate deploy` on the test copy (check that the URL is `localhost:5433/lderp_register` first).
  - Then `prisma migrate diff --from-url <test copy> --to-schema-datamodel prisma/schema.prisma --exit-code`. Expected: exit 0, no difference.
  - Then `prisma generate`, with the test API stopped first.
- [ ] **Step 4:** API and web `tsc --noEmit`. Expected: 0 errors. Commit.

### Task 2: Drafts API

**Files:**
- Create: `apps/api/src/routes/grn-drafts.routes.ts`
- Modify: `apps/api/src/app.ts`: `app.use('/api/purchase/grn-drafts', authMiddleware, grnDraftRoutes)`.
- Modify: `apps/api/src/lib/accessCatalog.ts`: add `/api/purchase/grn-drafts` to the `purchase.grn` screen's API prefixes.
- Test: `tools/check-book-grn.ts`, new section `drafts`.

**Interfaces:**

| Route | Permission | Body | Returns |
|---|---|---|---|
| `GET /` | `purchase` view | — | `{ data: GrnDraftRow[] }`, newest `updatedAt` first |
| `GET /:id` | `purchase` create | — | `{ data: GrnDraftRow & { payload } }`, or 404 `DRAFT_NOT_FOUND` |
| `POST /` | `purchase` create | `{ kind, supplierId, poIds, challanNo?, payload }` | 201 `{ data: { id } }` |
| `PUT /:id` | `purchase` create | the same body | 200 `{ data: { id } }` |
| `DELETE /:id` | `purchase` create | — | 200 |

- `GrnDraftRow` is `{ id, kind, supplier: {id,name}, orders: {id,poNumber}[], challanNo, createdBy: {name}, updatedBy: {name}, createdAt, updatedAt }`.
- **Validation:** zod, then the database.
  - `poIds` is 1–20 ids.
  - `RECEIVE` needs exactly one: `DRAFT_ONE_PO`.
  - Every PO must exist (`DRAFT_PO_NOT_FOUND`), be the supplier's (`DRAFT_PO_OTHER_SUPPLIER`), not be a service PO (`DRAFT_PO_SERVICE`), and be `SENT` or `PARTIALLY_RECEIVED` (`DRAFT_PO_NOT_OPEN`).
  - `JSON.stringify(payload).length` ≤ 1,000,000, else 400 `DRAFT_TOO_BIG` ("This draft is too big to save — book it, or split it into two receipts.").
- **Audit:** `writeAuditLog` on create, update and delete, entity type `GrnDraft`.

- [ ] **Step 1: Write the failing checks** in the `drafts` section:
  - `save a Book GRN draft (2 POs): 201 with an id`;
  - `the list shows it: supplier, both POs, the challan, who saved it`;
  - `opening it gives the payload back as saved`;
  - `a draft moves nothing: PO figures, receipts, packages unchanged`. Compare `orderNow()`, the GRN count for the supplier, and the stockPackage count, before and after.
  - `saving again updates the same draft`: the id is the same, the challan changes, and `updatedAt` advances.
  - `refusals`: RECEIVE with 2 POs → `DRAFT_ONE_PO`; another supplier's PO → `DRAFT_PO_OTHER_SUPPLIER`; a service PO → `DRAFT_PO_SERVICE`.
  - `a draft over 1 MB is refused` → `DRAFT_TOO_BIG`.
  - `a view-only user cannot save a draft` → 403. Make a ZZTEST role with `purchase.grn:view` only and a user in it, and delete the user afterwards.
  - `delete: gone (404 after)`.
- [ ] **Step 2:** `run-check.sh check-book-grn.ts --only=drafts`. Expected: fails with 404 or route not found.
- [ ] **Step 3:** Implement the router, mount it, and add the catalogue prefix.
- [ ] **Step 4:** Restart the test API and re-run. Expected: all pass. Commit.

### Task 3: Booking removes its draft, once

**Files:**
- Modify: `apps/api/src/schemas/grn.schemas.ts`: add `draftId: z.string().min(1).optional()` to `createGrnSchema`.
- Modify: `apps/api/src/routes/purchase.routes.ts`, in the `POST /grn` save transaction (`createOnce` `make`). Before anything else, when `draftId` is given:
  1. `SELECT id FROM ld_erp.grn_drafts WHERE id=$1 FOR UPDATE`.
  2. If it is not found, throw 409 `DRAFT_GONE`: "This draft was already booked or deleted — check Goods Receipt before saving again."
  3. After the receipt is created, delete the draft.
- Test: `tools/check-book-grn.ts`, section `drafts`.

- [ ] **Step 1: Failing checks:**
  - `booking with the draft's id saves the receipt and removes the draft`;
  - `a booking refused (challan taken) keeps the draft`;
  - `two bookings of one draft: one receipt`. Two parallel `POST /grn` calls with the same `draftId`, different `requestId`s and different challans: exactly one 201 and one 409 `DRAFT_GONE`, and the PO figures counted once.
- [ ] **Step 2:** Run. Expected: fail (the draft remains, and two receipts are saved).
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `--only=drafts`, then the whole `check-book-grn.ts`, `check-purchase-rolls.ts` and `check-flexible-receiving.ts`. Expected: all pass. Commit.

### Task 4: Shared web pieces

**Files:**
- Create: `apps/web/src/components/purchase/receiving/grnDrafts.ts`
- Modify: `apps/web/src/components/purchase/receiving/ReceiptSections.tsx`

**Interfaces** (produced in `grnDrafts.ts`):
- `type GrnDraftKind = 'RECEIVE' | 'BOOK'`.
- `interface GrnDraftPayload`, with fields `v: 1`, `entries: Record<string, Alloc[]>`, `vehicleNo`, `grnDate`, `grnTime`, `notes`, `delivery: Delivery`, `packagesTyped: boolean`, `supplierAddressId`, `shippingWarehouseId`, `overReasons: Record<string,string>`, `closeRest: string[]`, `closeRestReason`.
- `interface GrnDraftRow`: as the API.
- `saveGrnDraft(input: { id?: string; kind: GrnDraftKind; supplierId: string; poIds: string[]; challanNo: string; payload: GrnDraftPayload }): Promise<{ id: string }>`. It does a PUT when `id` is given, otherwise a POST.
- `loadGrnDraft(id: string): Promise<GrnDraftRow & { payload: GrnDraftPayload }>`.
- `restoreEntries(saved: Record<string, Alloc[]>, lineIds: Set<string>, makeKey: () => string): Record<string, Alloc[]>`. It keeps only known lines and gives every row a fresh `key`.
- `const DRAFT_SAVED_MESSAGE = 'Draft saved — find it under Goods Receipt → Drafts. Files are not kept on a draft: attach them when you book.'`

**Changes in `ReceiptSections.tsx`:**
- `ReceiptWindow` gets an optional `draftAction?: ReactNode`, drawn before the main button in the header (md and up) and in the footer.
- `useSupplierAddresses(supplierId, snapshot, preferId?)`: when `preferId` is in the loaded list, it wins.
- `NoteAndAttachments` gets an optional `fileNote?: string`, shown under the Attachments label.

- [ ] **Step 1:** Write them. `tsc` (web) gives 0 errors, and `ui-uniform` still passes (4/4). Commit.

### Task 5: Book GRN: Save draft, reopen, Drafts tab

**Files:**
- Modify: `apps/web/src/components/purchase/BookGrnDialog.tsx`:
  - props `draftId?: string` and `onDraftSaved: (message: string) => void`;
  - a "Save draft" button (`btn-secondary`) through `draftAction`, hidden when correcting;
  - its own `draftSaving` state;
  - without a supplier or a ticked PO, it says "Pick the supplier and tick at least one PO to save a draft." in the error box.
- Modify: `apps/web/src/app/(dashboard)/purchase/grn/page.tsx`:
  - tab `'drafts'` with its count, loaded from `GET /purchase/grn-drafts` on page load and after each save or delete;
  - the table: Saved at, Window (Receive goods / Book GRN), Supplier Name, PO No., Challan No., Saved by, Actions;
  - **Open** sets `booking({ draftId })`;
  - **Delete** asks in the row itself ("Delete this draft?" Delete / Keep) and calls `DELETE`;
  - `onDraftSaved` sets the message, reloads the drafts and closes the window.
- Test: `scratchpad/ui-grn-drafts.check.mjs`, Book GRN part, desktop and phone.

**Restore order:**
1. Load the lists.
2. `loadGrnDraft`.
3. `setSupplierId`.
4. `setEntries(restoreEntries(…, all lines once the POs load))`. Because `loadOrder` keeps rows already present, set the draft's rows first and then tick and load each PO.
5. For POs no longer in `waiting`: leave them unticked, and set `error` to "PO-… is no longer waiting for goods — left out of this draft."
6. Set the other fields. `shippingWarehouseId` is set before the PO loads (`loadOrder` keeps a set value). `preferId` is the draft's `supplierAddressId`.
7. Show the `fileNote` "Files are not kept on a draft — attach them now."
8. Booking sends `draftId`.

- [ ] **Step 1: Failing screen checks:**
  - `Save draft with supplier and 2 POs closes the window and says where the draft is`;
  - `Drafts tab lists it (supplier, both POs, challan)`;
  - `Open brings back the ticks, quantities and challan`;
  - `Book from it: one GRN, and the draft is gone`;
  - `a PO no longer waiting is left out, said by name`. Set-up: save a draft via the API, then receive one of its POs in full via the API.
  - `Delete asks, then removes it`.
- [ ] **Step 2:** Run. Expected: fail (no Save draft button).
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run desktop and phone. Expected: pass. Also `ui-book-grn` desktop and phone, `ui-minors`, `ui-lot-by-po`. Commit.

### Task 6: Receive goods: Save draft, reopen

**Files:**
- Modify: `apps/web/src/components/purchase/ReceiveGoodsDialog.tsx`:
  - props `draftId?: string` and `onDraftSaved`;
  - the PO box is locked when `draftId` is given;
  - "Save draft" without a PO says "Pick the purchase order to save a draft."
  - Restore: hold the loaded payload in a ref and set `poId` from `draft.poIds[0]`. When the order-load effect for that PO has built its default rows, it applies the payload: `restoreEntries` over the default rows, then the other fields, then clears the ref. `overReasons`, `closeRest` and `closeRestReason` are set after that effect's resets.
- Modify: `apps/web/src/app/(dashboard)/purchase/grn/page.tsx`: **Open** on a RECEIVE draft renders `ReceiveGoodsDialog` with `draftId`.
- Test: `scratchpad/ui-grn-drafts.check.mjs`, Receive goods part.

- [ ] **Step 1: Failing screen checks:**
  - `Receive goods: Save draft, Open brings back the quantity, vehicle and challan`;
  - `Book it: receipt saved, draft gone`.
- [ ] **Step 2:** Run. Expected: fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: pass. Also `ui-grn-rolls`, `ui-flexible-receiving`, `ui-grn-location`, `ui-grn-attach`, `ui-after-save`. Commit.

### Task 7: Whole branch

- [ ] **Step 1:** Run the full release suite (`scratchpad/run-release-suite.sh`, plus `ui-grn-drafts` desktop and phone) and API/web `tsc`. Expected: 0 failures.
- [ ] **Step 2:** Do the final whole-branch review and fix anything Critical or Important.
- [ ] **Step 3:** Update the memory note (`project_book_grn.md`, plus a new `project_grn_drafts.md`). Tell the owner it is ready to test at `localhost:3310/purchase/grn`. Do not push.
