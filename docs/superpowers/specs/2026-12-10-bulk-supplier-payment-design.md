# Book Payment — pay several supplier bills at once

Date: 10 Dec 2026 · Status: draft for the owner's approval

## Why

Supplier Payments pays one bill at a time (the **Pay** button on each bill). A supplier is
usually paid for several bills with one transfer or cheque, so the clerk repeats the same
form again and again. The owner wants one form, like Book Bill on Purchase Bills, that pays
many bills together with a different amount on each.

## Goals

- A **Book Payment** button on Supplier Payments opens one form.
- Filters at the top: Supplier Name, PO No, Receipt No (GRN), Supplier Bill No.
- The matching unpaid bills in one table; a checkbox per bill; tick by hand.
- A **Pay now** amount per ticked bill: the full outstanding = fully paid, less = partly paid.
- Payment details entered once: date, mode, bank/cash account (and what the mode needs).
- The total at the bottom.
- **Preview & Confirm Payment**: nothing is saved until the clerk confirms.
- Each bill's paid amount and balance update; each bill keeps its own payment history.

## Non-goals / anti-goals

- No change to the existing **Pay** button or its form.
- No database change, no new fields beyond what today's payment form has.
- No extra steps beyond: pick supplier → filter → tick → amounts → preview → confirm.
- Never one payment spread over several suppliers.

## Approaches

- **A — one payment per bill, saved together (picked by the owner, 10 Dec 2026).** Each
  ticked bill gets its own payment (its own SP number) with the shared date, mode, account
  and reference. Uses the existing per-bill payment logic, so bill balances, history,
  reversal, accounts entries and reports all work unchanged. Trade-off: one bank transfer
  shows as several lines in the bank account; a bounced cheque is reversed bill by bill.
- B — one payment covering several bills. Matches the single bank line, but needs a new
  table on live and rework of reversal, accounts posting and reports. Not chosen.

## Design

**Form** (same window style and layout as Book a Supplier Bill):

```
Book Payment                                                    [Preview & Confirm Payment] [x]
── Bills to pay ───────────────────────────────────────────────────────────── [x Clear filters]
 Supplier Name*        PO No             Receipt No (GRN)     Supplier Bill No
 Showing 6 of 6 bills · 3 ticked
 [ ] ALL | Bill No | Supplier Bill No | PO No | Receipt | Bill date | Due date | Bill amount | Paid so far | Outstanding | Pay now  | After
 [x]     | PB-0012 | INV-554          | PO-0213 | GRN-0128 | ...                | 11,800      | 0           | 11,800      | [11,800] | Fully paid
 [x]     | PB-0013 | INV-561          | PO-0213 | GRN-0131 | ...                | 9,440       | 0           | 9,440       | [ 5,000] | Partly paid · 4,440 left
── Payment details ─────────────────────────────────────────────────────────────
 Location   Paid On*   Mode*   Paid Through*   (Cheque no + date | Reference)   Notes
── Total ── 3 bills · ₹ 25,240.00
```

- **Supplier first.** The other filters and the table appear once a supplier is picked; the
  Supplier list offers only suppliers with unpaid bills. One payment run is one supplier.
- **Filters only filter** — they never tick a bill (same rules as the Book Bill form after
  today's fix): "All …" shows everything for the other filters; **Clear filters** resets PO
  No, Receipt No and Supplier Bill No (and the supplier while nothing is ticked); a ticked
  bill hidden by a filter stays ticked and the count line says so.
- **Select all** checkbox before the first column: ticks or unticks every bill shown.
- Bills listed oldest due first, as the outstanding list already is.
- **Pay now**: ticking a bill fills its full outstanding (the usual case); the clerk can
  change it to any amount above 0 and up to the outstanding. Unticking clears it. The row
  says "Fully paid" or "Partly paid · ₹x left". An amount over the outstanding is shown as
  an error on that row, not silently capped.
- **Payment details**: the same fields and rules as today's Pay form — Location (Head
  office default), Paid On (today, not in the future, not before any ticked bill's date),
  Mode, Paid Through (required except Cash), Cheque no + Cheque date (Cheque/PDC),
  Reference (NEFT/RTGS/UPI), Notes. Entered once; copied onto every payment.
- **Total** at the bottom: number of bills ticked and the sum of Pay now.
- **Preview & Confirm Payment** (Ctrl+S too): checks what is missing (shown inline, Save
  never silently disabled), then opens a confirm window: each bill with outstanding, paying,
  balance after and Fully/Partly paid; the payment details; the total. **Confirm** saves;
  **Back** returns to the form with everything kept.
- **Saving**: a new route `POST /purchase/payments/bulk` takes the shared details and a list
  of {bill, amount}. It runs the existing single-bill payment logic for each bill inside one
  transaction — all are saved or none is — with the same checks (amount not more than owed,
  not before the bill date, account open, bill not cancelled). Each payment gets its own SP
  number, its own accounts entry and its own audit log entry. On success the form closes,
  the message lists the payment numbers, and the lists refresh.

## Calls made by the builder (owner to check)

- Pay now starts at the full outstanding when a bill is ticked.
- TDS is not on this form. Bills whose TDS was entered on the bill are already net of it;
  a bill that needs TDS deducted at payment time is paid with its own **Pay** button.
- Files (bank advice etc.) are not on this form; they can be added to each payment
  afterwards as today.
- Supplier Bill No and Receipt No filters work from the bills' own links (bill → PO,
  bill lines → receipts); a bill with no PO or receipt simply doesn't match those filters.

## Left to the builder

Exact column widths, phone layout (rows stack as cards), wording of messages.
