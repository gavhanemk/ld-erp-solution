# Flexible receiving and PO closing — design

Date: 9 Dec 2026 · Branch: `feat/flexible-receiving` (from main 884ef7e7, after #133)

## Why

Suppliers rarely deliver exactly what was ordered. Of five lines on one PO,
three may arrive right, one short and one over. The owner wants the ERP to
take whatever actually arrived, keep a PO open across several receipts (as it
does now), let a few senior roles close a leftover that is not coming (980 of
1,000 m arrived → close the last 20 m), and settle every money difference
through the bill and debit notes, "as per standard ERP flow and accounting
logic" (their benchmark is the SAB ERP they used before).

## What already exists (main, live)

- **Receiving takes any quantity.** `prepareGrnLines` (apps/api/src/routes/purchase.routes.ts)
  never refuses short or over. More than 10% over the order (`OVER_RECEIPT_ALLOWANCE`)
  only asks for a reason ("Why more than ordered"). A short receipt leaves the
  PO `PARTIALLY_RECEIVED`; further GRNs book against it.
- **Close short, one line at a time.** `PATCH /purchase/orders/:id/lines/:lineId/short-close`
  (reason ≥ 5 chars) and `/reopen`. Fields on `purchase_order_lines`:
  `shortClosed`, `shortCloseReason`, `shortClosedAt`, `shortClosedById`.
  `syncOrderFromReceipts` recomputes the PO status. Buttons on the PO page and
  the GRN page (`shortCloseVerb` → "Cancel" when nothing was ever received).
  Today it needs `purchase:edit`.
- **Bill rate ≠ PO rate** is already handled at booking: per line, *Accept* (with
  a reason when higher) or *Book the order's rate* → a `WRONG_RATE` debit note is
  drafted automatically (`findRateVariances` / `resolveRateVariances` in `bookBill`;
  the choice is `rateAction` on each bill line; UI in `PurchaseBillDialog.tsx`).
- **Bill quantity is capped at what was received.** `checkAgainstReceipts` refuses
  `BILLED_MORE_THAN_RECEIVED` and `GRN_ALREADY_BILLED`. The bill form warns
  "Saving this will be refused."
- Debit/credit notes: one table (`purchase_notes`), reason `SHORT_QUANTITY`
  exists (`movesGoods: false`, `consumesQty: true`, usually `OUR_DEBIT_NOTE`).
  Statuses DRAFT → POSTED, either → CANCELLED (`POST /purchase/notes/:id/cancel`);
  a draft can also be deleted (`DELETE /purchase/notes/:id`). A bill cannot be
  edited or cancelled while a non-cancelled note stands against it (`refuseIfNoted`).

## Goals

1. **A bill may claim more than was received.** When the supplier's invoice says
   1,000 m and 980 m arrived, the bill is booked exactly as the invoice (so it
   matches their invoice and GSTR-2B), and a **Short quantity** debit note for the
   20 m is drafted automatically — the same pattern as rate differences.
2. **Closing short is limited to four roles, fixed in the code:** Super Admin,
   Admin, MD, Store Manager. This covers Close short per line, Reopen, and the
   new whole-PO close.
3. **"Close remaining" on a PO** — closes every line that still has a balance, in
   one go, with one reason.
4. **Offer to close at receiving.** In the Receive goods window, a line this
   receipt leaves short shows an **unticked** "Close the rest" tick — only to the
   four roles. No size limit (owner: "don't set limit").
5. **Cancelling a document undoes what it did** (owner: standard ERP logic). A
   line closed by a debit note or by a receipt reopens when that note or receipt
   is cancelled (or the draft note deleted).

## Non-goals

- No limit on how short or how far over a delivery may be. The existing
  over-10% reason stays exactly as it is.
- No change to how excess is handled: 1,522 m received may be billed as 1,522 m;
  unwanted excess goes back through the existing Purchase Return.
- No PO approval stage (owner decision, 15 Oct 2026).
- No automatic closing by tolerance. Closing is always a person's decision,
  except the close that follows a shortage debit note (Goal 1).
- Service orders keep their own rule (`BILLED_MORE_THAN_ORDERED`); unchanged.
- No change to stock: the shortage note moves no goods.

## Anti-goals (would make this a failure even if it works)

- The same goods paid for twice: `GRN_ALREADY_BILLED` (a second bill on a
  receipt line that is fully billed) must still be refused.
- A bill that silently disagrees with the supplier's invoice, or a shortage that
  is paid without a note recording the claim.
- A PO line that stays closed after the document that closed it was cancelled,
  quietly hiding goods the supplier still owes.
- Anyone outside the four roles able to close or reopen a line, by any route.

## Constraints

- Shared live database: one additive migration only (below); it goes on live
  only after the owner writes **APPROVED FOR LIVE**. Never `migrate dev`,
  `db push`, reset or `prisma format`.
- Keep the existing screens and their look (theme tokens, no `dark:` variants,
  FormFrame windows, Enter moves / Ctrl+S saves). Plain words in every message.
- Role names on live must be confirmed by the owner before release (an automated
  read of live was not permitted). Code uses: `Super Admin`, `Admin`, `MD`,
  `Store Manager`.
- Tests on a private copy of the demo database only, never VHAGAR data.

## Approaches considered

- **A — link the close to the document that made it (chosen).** Two optional
  columns on `purchase_order_lines` record which debit note or which receipt
  closed the line. Cancelling (or deleting) that document reopens the line.
  Follows the owner's "standard ERP" rule; costs one additive migration.
- **B — reason text only, no migration.** The close writes "Short on bill PB-…,
  debit note DN-…" in its reason; cancelling the note leaves the line closed and
  the cancel message asks a senior user to reopen it by hand. Rejected: someone
  misses the reminder and the PO stops waiting for goods still owed.
- **C — automatic close by tolerance (SAP-style under-delivery %).** Rejected by
  the owner: no limit, and closing stays a person's decision.

## The design

### Database (one migration, additive)

`purchase_order_lines`:
- `shortCloseNoteId String?` → FK `purchase_notes.id`, `ON DELETE SET NULL`.
- `shortCloseGrnId  String?` → FK `grn.id` (model `GRN`), `ON DELETE SET NULL`.

Both null for every existing row and for every manual close. Index each.

`purchase_notes`:
- `raisedForShortfall Boolean @default(false)` — marks the shortage note a bill
  raised by itself, so it can go with its bill and be locked; a shortage note a
  person raises by hand stays `false` and behaves as today.

### Roles (server and screen)

- One constant, `CLOSE_SHORT_ROLES = ['Super Admin', 'Admin', 'MD', 'Store Manager']`,
  in `apps/api/src/lib/accessCatalog.ts` (beside `ADMIN_ROLES`) and mirrored in
  `apps/web/src/lib/access.ts` with `canCloseShort(role)`. `superAdmin: true`
  also passes.
- The short-close, reopen and new close-remaining routes check the role and
  refuse others with 403 `CLOSE_SHORT_ROLE` ("Only Super Admin, Admin, MD or
  Store Manager can close a line short."). They keep `requirePermission(MODULE,
  'view')` instead of `'edit'`, because MD has no purchase edit right but is
  allowed to close.
- Screens hide Close short / Reopen / Close remaining / the receiving tick for
  everyone else.

### 1. Bill: quantity more than received → shortage debit note

- `checkAgainstReceipts` keeps refusing `GRN_ALREADY_BILLED` (receipt line
  already fully billed by another bill) and a GRN from another supplier or a
  cancelled GRN.
- **The shortfall is measured on the whole order line, not one receipt.**
  `shortfall = (billed on this PO line by all live bills, this one included) −
  (received on this PO line by all live receipts)`, floored at 0. It is put on
  the bill line(s) of that PO line.
- **Every unbilled receipt of that PO line must be on the bill first.** If
  another live receipt of the same PO line still has quantity left to bill and
  is not on this bill, the save is refused (`UNBILLED_RECEIPT_FIRST`): "GRN-… also
  brought 480 mtr of this — add it to this bill before claiming a shortfall."
  This keeps the old guard against billing one lorry for the whole invoice.
- **A bill above both the order and what arrived is refused**
  (`BILLED_MORE_THAN_ORDERED_AND_RECEIVED`): billing 1,100 m on a 1,000 m order
  with 980 m received is almost always a slipped digit. Billing up to the larger
  of ordered and received stays allowed (1,522 m received may be billed as 1,522;
  1,000 ordered with 980 received may be billed as 1,000).
- On the bill form, the existing amber "Saving this will be refused" text
  becomes a box per line, in the same style as the rate-difference box:
  "Billed 1,000 mtr · received 980 mtr · short 20 mtr — a debit note for 20 mtr
  plus tax is raised in draft." No choice to make; it is informational (the
  owner chose: book as invoiced, claim the rest).
- In `bookBill`, after the bill is created, one `SHORT_QUANTITY` note is drafted
  for all shortfall lines of that bill: `issuedBy OUR_COMPANY`,
  `docType OUR_DEBIT_NOTE`, `effect REDUCES_PAYABLE`, status `DRAFT`, linked to
  the bill and its PO; each note line = the shortfall qty × the rate the bill
  line was **booked** at (after any rate decision, net of the line's own
  discount %), the line's GST %, HSN, and `billLineId` only (not `grnLineId` —
  `adjustableOn` would count it twice). Goods only: bill-level charges such as
  freight are not claimed. Separate from any `WRONG_RATE` note on the same bill.
  (Rate note covers the rate gap on the whole billed qty; shortage note covers the
  missing metres at the booked rate; together they claim back exactly
  invoiced − what arrived at the order rate.)
- The note records that it was raised by its bill (`reasonNote` "Short delivery
  on PB-…"); its items and quantities are **locked** while it is a draft (date,
  remarks and the supplier's own document details stay editable), like a note
  raised from a return challan.
- The API response says a shortage note was raised, with its number; the form's
  success message says so.
- **The PO line closes with the note** when the supplier's bills on that PO line
  now cover the whole order: `billed on all live bills ≥ ordered qty` and the line
  still has a balance. It is closed short with reason
  "Billed in full on PB-…; shortfall claimed on DN-…", `shortCloseNoteId` = the
  note. If the bills do not yet cover the whole order (supplier billed 990 of a
  1,000 order with 980 received), the line stays open. This close follows the
  note, not a person, so it does not need the four roles.
- **The shortage note lives and dies with its bill.**
  - Cancelling the bill cancels its shortage note in the same step (a posted one
    is reversed the way a note cancel reverses it today) and so reopens the line.
    `refuseIfNoted` ignores the bill's own shortage note; other notes still block.
  - Editing an unpaid bill whose shortage note is still a draft keeps that note
    (and whatever accounts settled on it) when the corrected bill claims the same
    shortfall on the same receipt lines at the same price; otherwise the draft is
    removed and made again, and the answer names both notes. If the shortage note
    is posted, the edit is refused: "Cancel PB-… and book it again — DN-… is
    cancelled with it." (Changed after the whole-branch review, 9 Dec 2026.)
  - After any bill is booked, corrected, cancelled or deleted, an order line its
    bills now cover in full is closed against the newest live shortage note on
    it, and a line a note closed whose bills no longer cover the order reopens.
    Shortfalls are netted against other bills' live notes, and the ceiling
    (billed ≤ larger of ordered and received) is checked on every order line a
    bill touches, so goods a cancelled note covered cannot be billed twice.
  - The note cannot be cancelled or deleted on its own while its bill still claims
    more than arrived (`NOTE_STILL_NEEDED`): "PB-… still bills 20 mtr more than
    arrived. Cancel the bill, or correct the receipt if the goods did arrive."
    Once receipts cover the bill (a late delivery, or a corrected receipt), it can
    be cancelled, which reopens nothing that is already open.

### Late goods and receipt corrections

- **Reopen of a line closed by a shortage note** is allowed (four roles). It
  clears the link and warns: "DN-… still claims 20 mtr back. Once the goods are
  received, cancel that note."
- **Receiving against a line with a live shortage claim** shows an amber note on
  that line in Receive goods: "DN-… claims 20 mtr of this back — if these are
  those goods, cancel that note after saving." Nothing is blocked.
- **Correcting a receipt** (`PATCH /grn/:id`):
  - `GRN_BELOW_BILLED` compares received with billed **minus live shortage
    claims** on that line, so 980 received against 1,000 billed with a 20 m claim
    can still have its vehicle number fixed.
  - A receipt may correct a line it closed itself (`shortCloseGrnId` = this
    receipt); other closed lines stay refused as today.
  - If a correction brings in goods that a live shortage note claims, the save
    succeeds and its message names the note to cancel. Nothing is undone
    automatically.

### 2. Close remaining (whole PO)

- `PATCH /purchase/orders/:id/short-close` `{ reason }` — role-checked; PO must be
  `SENT` or `PARTIALLY_RECEIVED`; closes every line with `pendingQty > 0` and not
  already closed, same fields as the line close, one transaction, then
  `syncOrderFromReceipts`. Refused if no line has a balance, and refused when
  nothing at all has been received on the PO ("Nothing has arrived on PO-… —
  cancel the order instead").
- PO page: "Close remaining" in the PO's action menu (and its view window) for
  the four roles, when at least one line has a balance. The confirm window lists
  each line and what is being closed ("test fabric 1 · ZZN2PY7 — 20 mtr"), with a
  required reason.

### 3. Close the rest while receiving

- Receive goods window: for the four roles only, every line where this receipt
  leaves a balance (received so far + this receipt < ordered) shows an unticked
  "Close the rest — N unit not coming" tick under the quantity. Ticking any shows
  one required reason box "Why the rest is not coming".
- The GRN create body gains `closeRest: string[]` (PO line ids) and
  `closeRestReason`. The server checks the role, then, inside the GRN's own
  transaction after the receipt is booked, closes those lines with
  `shortCloseGrnId` = the new GRN, then `syncOrderFromReceipts`. A line with no
  balance left is skipped silently.
- New receipts only; correcting an existing GRN does not offer the tick (use the
  PO page).

### 4. Cancelling undoes the close

- Note cancelled (`POST /notes/:id/cancel`) or a draft deleted
  (`DELETE /notes/:id`): every PO line with `shortClosed` and
  `shortCloseNoteId = that note` is reopened (fields cleared), and its PO's status
  recomputed, in the same transaction. The cancel message adds "PO-… line … is
  pending again."
- GRN cancelled or deleted: the same for lines with `shortCloseGrnId = that GRN`
  (handled before a delete, since the link is `SET NULL`).
- Manual Reopen clears both link columns. A manual close sets neither.
- A sample-material line keeps its existing reopen check (`assertSampleReopen`);
  if it refuses, the automatic reopen is skipped for that line and the message
  says it stays closed.

### Where it shows

- PO page and GRN page: closed lines keep today's "Closed short" / "Cancelled"
  label with the reason on hover; when closed by a note or a receipt, the reason
  names it.
- Purchase Order Status report and the home dashboard already treat short-closed
  lines as settled — no change.

## Calls I made (owner can correct)

- The receiving tick is inside the Receive goods window and saved with the
  receipt, not a popup after saving (there are already two popups after a save:
  stickers, then QC).
- A line closes with the shortage note only when the bills cover the whole order.
- The shortfall is counted on the whole order line; every unbilled receipt of
  that line must be on the bill first.
- A bill above both the order and what arrived is refused (slipped digit).
- The shortage note is priced at the rate the bill line was booked at, net of
  its discount; freight and other charges are not claimed.
- Shortage and rate-difference claims are two separate notes.
- The shortage note goes with its bill (cancel the bill → note cancelled; edit
  an unpaid bill → draft note remade). It can't be cancelled alone while the bill
  still over-claims. Its items and quantities are locked.
- Late goods: reopening is allowed with a warning; receiving shows the live
  claim; cancelling the note is a person's step, never automatic.
- "Close remaining" is refused on a PO where nothing arrived (cancel it instead).
- The over-10% "Why more than ordered" reason stays.

## Left to the builder

- Exact component split, test names, wording of minor messages.
- Whether the web reads the role from `currentUser()` or the access state.
- Audit log entries: one per close / reopen action, like today.

## Testing

Private copy of the demo database (no VHAGAR): API checks for each rule above
(bill shortfall + note + close, partial billing leaves open, duplicate bill still
refused, unbilled receipt first, above both order and receipt refused, role
refusals for each route, close remaining incl. nothing-arrived refusal, receiving
tick, bill cancel cancels note and reopens, unpaid bill edit remakes the note,
note can't be cancelled alone while over-claimed, locked note lines, GRN cancel /
delete reopen, receipt correction with a live claim, late goods after reopen),
both type-checks, and browser checks of the bill form box, the PO "Close
remaining", and the receiving tick.
