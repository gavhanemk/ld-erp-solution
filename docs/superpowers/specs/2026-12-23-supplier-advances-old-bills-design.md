# Supplier advances and old bills in Supplier Payments — design

Date: 23 Dec 2026. Approved in conversation by the owner ("ok but dont affect existing logic and
functionality as purchase module is already live and all entries are real entries").

## Intent

Before go-live, the purchase team should handle every rupee owed to (or paid ahead to) a supplier
from **Purchase → Supplier Payments**, without going into Accounts. Two things are missing today:

1. **Advances.** A supplier is often paid before the bill arrives (for example a share of a fabric
   PO). Today every payment must name a bill. Nothing can set an advance off against a bill later.
2. **Old bills.** Bills still unpaid on the day the books started are imported in Accounts → Opening
   (the "unpaid bills" sheet). They exist only as Accounts bill references, never as purchase bills,
   so Supplier Payments never shows them. Today they can only be paid with an Accounts Payment voucher.

## The hard constraint (owner's words)

Purchase is live with real entries. **Existing logic and functionality must not change.** In practice:

- Every existing route, screen and button keeps its current behaviour. New behaviour comes in through
  **new** buttons and **new** routes only.
- Where an existing calculation must learn about set-offs, the new term is the sum of set-off rows
  for that bill. No set-off rows exist for any existing entry, so it is zero and every existing figure
  (paid, balance, status, voucher lines, report totals) stays exactly the same.
- An existing guard may gain one extra refusal that can only fire when a set-off exists (for example
  "remove the set-off before cancelling this bill").
- The migration only **adds** (a table and columns). Nothing is renamed, dropped, back-filled or
  rewritten.
- Proof before release, on a fresh local copy of live: a snapshot of every bill, payment, voucher,
  bill reference and the supplier outstanding report is taken before and after the migration and new
  code. The two must be identical (see Testing).

Facts behind this, from the local copy of live taken this morning: 1 supplier payment (against a bill),
5 unpaid bills, **0 payments without a bill**, **0 old bills imported**. So the advance and old-bill
paths do not touch any existing entry.

## Goals

- Pay an advance to any supplier, with the PO it is for (optional), from Supplier Payments.
- See how much advance is left per supplier, and set it off against one or more of that supplier's
  bills, by hand. A set-off can be undone.
- See old unpaid bills in Supplier Payments and pay them there, singly or with other bills.
- The books (Accounts) show the same story: an advance, which bills it cleared, and the old bill
  settled. Accounts → Outstanding keeps agreeing with Purchase.

## Non-goals

- No change to how a normal bill payment works, is stored, posted or reversed.
- No automatic set-off when a bill is booked (the owner did not ask; staff decide).
- Old **advances** from the opening import (Accounts-side ADVANCE references) are not set off against
  purchase bills here. They stay in Accounts as today.
- No change to Accounts vouchers, including the rule that an Accounts voucher cannot settle a bill
  raised in Purchase (BILL_FROM_DOCUMENT).
- Sales side unchanged.

## Anti-goals (a failure even if it "works")

- Any existing bill's paid amount, balance or status changes after release.
- Any existing payment's voucher is rewritten differently after release.
- An advance is counted twice: once as on-account money and again as paying a bill.
- Old bills show a different balance in Purchase than in Accounts → Outstanding.

## Approaches considered

**Advances**

1. **One allocation table for all payments (as Sales does).** A payment could cover many bills, with
   the remainder on account. Rejected: it changes how every live payment is stored and summed, which
   breaks the owner's constraint.
2. **A set-off table used only by advances (chosen).** A normal payment still names its bill exactly
   as today. An advance is a payment with no bill. A separate table records "this advance cleared ₹X
   of this bill". Existing payments have no rows there, so nothing about them changes. It mirrors the
   Sales "Apply advance" behaviour from the user's side.
3. **Leave advances to Accounts journals.** Rejected: the purchase team wants one screen, and Accounts
   vouchers deliberately cannot settle Purchase bills.

**Old bills**

a. **Pay against the old bill's number (chosen).** A Purchase payment with no purchase bill carries
   the old bill number. In the books it settles that bill number exactly as an Accounts payment would.
b. **Turn old bills into purchase bills.** Rejected: they would be bills without real lines, GST or
   ITC, duplicated against the old books.

## Design

### Database (adds only)

- New table **supplier payment set-offs**: which advance (a supplier payment with no bill), which
  purchase bill, how much, when, by whom, an optional note. One row per advance-and-bill pair; changing
  the amount updates that row.
- New optional columns on supplier payments:
  - **purchase order** the advance is for (optional, reference and suggestion only);
  - **old bill number** the payment settles (set only for old-bill payments).
- The set-off table names either a purchase bill **or** an old bill number (exactly one), so an
  advance can also clear an old bill. Only the purchase-bill case is used in Part A; Part B switches
  the old-bill case on. Built this way from the start so Part B needs no change to Part A's table.
- How much of an advance is left = its amount + TDS − its set-offs, **and never more than the books
  still show open on that advance**. Worked out each time, not stored, so it cannot drift. (Builder's
  call: today an Accounts voucher can already settle a Purchase advance's reference, for example when
  a supplier refunds it and the money is entered as an Accounts Receipt. Reading the books' figure
  means such money can never be set off a second time. Refunds stay in Accounts as today; no new
  refund screen.)

### Part A — advances

**Pay advance** (new button on Supplier Payments)

- Uses the house window style: in a FormFrame, with date, person and note at the top, and a preview
  before save.
- Fields: supplier (every active supplier, all pages, not capped at 200 and not only suppliers already
  owed), date, amount, mode, bank or cash account, location, optional PO of that supplier, optional
  TDS, note.
- Saves as a supplier payment with no bill. The books already post a payment with no bill as an
  ADVANCE reference with " on account" narration.
- TDS works as on a normal payment. The existing rule stays: TDS is taken on the bill or on the
  payment, never both. So an advance that deducted TDS cannot be set off against a bill that deducted
  TDS itself (a clear message says why).
  - Builder's call: Pay advance has its own TDS section box (default: the supplier's section), since
    there is no bill to take it from.
  - An advance cannot use TDS carried forward on the supplier: there is no bill balance to take it from.

**Where advances show**

- *Payments made* tab: an advance row says "Advance" and "₹X left", with a **Set off** action while
  something is left.
- *Outstanding* tab: for a supplier with advance left, "Advance with supplier ₹X" next to that
  supplier's bills.
- In the Pay window of a bill (the existing one), when the supplier has advance left: a line
  "₹X advance with this supplier — Set off instead", which opens the set-off window for this bill.
  The existing payment part of that window is unchanged.

**Set off advance** (new window)

- Opens from an advance (choose bills) or from a bill (choose advance).
- Lists the supplier's unpaid and part-paid bills. The bill(s) of the advance's PO come first and are
  marked. Enter how much of each to clear.
- Refused: more than the advance has left; more than a bill still owes; a cancelled bill; another
  supplier's bill; a set-off dated before the advance or before the bill; the TDS clash above.
- On save: the bill's paid / balance / status are worked out again, now counting set-offs; the
  advance's voucher is rewritten to show the bills it cleared (AGAINST_REF lines) and the rest as
  ADVANCE. This follows how Sales rewrites a receipt when an advance is applied.
  - Builder's call, following Sales: no separate journal per set-off. The rewritten voucher keeps the
    advance's date; in a closed month only its bill references change, which posting already allows.
    A set-off cannot be dated before its bill.
  - Known side effect, the same as Sales has today: Accounts → Outstanding "as on" a date between the
    advance and the bill shows the split differently from Purchase's report. The supplier's total is
    the same in both.

**Undo**

- A set-off can be removed, with a reason. The bill and the voucher go back.
- Reversing or deleting an advance that still has set-offs is refused until they are removed.
- Bill edit and cancel already refuse a bill with anything paid. Once set-offs count as paid, these
  existing guards refuse it too; only their wording should mention set-offs.
- **Deleting** a bill today removes its payments with it and has no blocker. It gets one new refusal
  that fires only when a set-off exists: "remove the set-off first".

**Everything that sums a bill's payments** also adds its set-offs. That means:
- the bill's balance update;
- the debit-note balance update;
- the overpayment check when paying a bill;
- the payment print's "balance before";
- the supplier outstanding report's "as on" mode, which the Outstanding tab's Export also uses.

The added amount is zero for all existing bills.

### Part B — old bills

- Old bills are the supplier's opening bill references imported in Accounts → Opening (no document
  behind them). Their balance left is read the same way Accounts reads it (bill amount less every
  settlement against that bill number, from Purchase or from Accounts vouchers). So both screens
  always agree.
- *Outstanding* tab: old bills show with the supplier's bills, marked **Old bill**, with a **Pay**
  button. They appear only after old bills are imported; until then nothing changes on screen.
- *Book Payment* (pay several bills at once): old bills can be ticked alongside purchase bills.
- Paying one saves a supplier payment with no purchase bill and the old bill number. The books post
  it as AGAINST_REF on that bill number (instead of ADVANCE).
- Refused: more than the old bill's balance; no books start date set, or a date before it (such a
  payment would not reach the books, so the old bill would never go down).
- **Same bill number twice.** The books match bills by number per supplier. A supplier who restarts
  numbering each year could have old bill "15" and a new purchase bill "15". The books would then see
  them as one bill. Builder's call, to keep the owner's rule:
  - No new rule is added to booking a purchase bill (a live screen).
  - Purchase marks such an old bill "Same number as bill PB-…" and refuses to pay it from Purchase,
    pointing to Accounts. An advance cannot be set off against it either.
- An advance can be set off against an old bill here too (the set-off names the old bill number).
- Reports that today say "old bills are in Accounts → Outstanding" stay correct; their wording may be
  updated to say old bills can now be paid from Supplier Payments.

### House rules that apply

Plain business words on screen; Save stays enabled and says what is missing; keyboard Enter moves to
the next box and Ctrl+S saves; new number boxes use StepInput; every new window in FormFrame;
mobile-friendly; new kinds of record appear in Track & Trace where it lists payments.

## Testing (proof of "no change")

1. Build a fresh throwaway copy of live data on localhost (never test on live).
2. Before the migration: snapshot every purchase bill (paid, note adjustment, balance, status), every
   supplier payment, every Accounts voucher line and bill reference, and the supplier outstanding report.
3. Apply the migration and start the new code. Snapshot again with no new actions. **Must be identical.**
4. Run the existing purchase payment and accounts check scripts: all must pass unchanged.
5. New checks: an advance with and without TDS; set-off against one and several bills; PO bill first;
   every refusal above; undo; reverse refused while set off; bill cancel refused while set off; voucher
   lines after set-off and after undo; an old bill paid from Purchase then shown paid in Accounts →
   Outstanding; Book Payment mixing old and new bills.
6. The owner tests on localhost before anything is pushed.

## Release

Two steps, each tested by the owner on localhost before the next: **Part A (advances)**, then
**Part B (old bills)**. Each migration is applied on live before its PR is merged. Nothing is pushed
until the owner says so.

## Left to the builder

- Exact names of the new table, columns and routes.
- The set-off date default (today) and whether a set-off has its own number (not needed by the owner).
- How the new windows reuse the existing Pay window and Book Payment pieces.
- Exact wording of messages, in plain words.
