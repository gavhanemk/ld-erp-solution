# Book Bill — Payment Terms from Supplier Master

Date: 11 Dec 2026 · Status: approved by the owner ("ok", 11 Dec 2026)

## Why

The Book a Supplier Bill form started every bill on a hard-coded 45 days ("Terms (days)"). The
owner wants the bill to take the supplier's own Payment Terms from Supplier Master, and to be able
to add them from the bill when they are missing, saved back to the supplier for next time.

## Decisions (owner)

- It is Supplier Master's **Payment Terms** text field (e.g. "30 days from bill") — not Credit
  Days, which is a separate field and stays untouched.
- **One term per supplier** (the existing field). No database change.
- Keep the rest of Book Bill unchanged.

## Design

- "Terms (days)" becomes **Payment Terms**: a dropdown (SmartSelect) holding the supplier's saved
  term and **"+ Add new terms…"** (SmartSelect `onCreate`). No 45-day default anywhere.
- Picking the supplier (by the box, a ticked delivery, a PO or job work) fills the term from
  Supplier Master. With no supplier: "Pick the supplier first". A supplier with none saved: the
  box says so and offers "+ Add new terms…".
- **Due date**: when the term names a number of days ("30 days from bill", "45 days", or just "30"),
  due date = their bill date + those days, as before. A term without days ("Advance", "Against
  delivery") clears the due date for the clerk to type. A due date typed by hand still stands and
  keeps its gap if their bill date changes (as today).
- **"+ Add new terms…"** opens a small window over the bill (ReasonDialog): the term typed, saved as
  that supplier's Payment Terms in Supplier Master and chosen on this bill. When the supplier
  already has a term, the window says which one it replaces.
- Saving: `PATCH /purchase/bills/supplier-terms/:supplierId { paymentTerms }` — under the Purchase
  Bills screen's permission (create), changes only that supplier's Payment Terms, audit-logged.
- A saved bill reopens on its own due date; its box shows the supplier's current term.

## Calls made by the builder

- "Days" are read from a number followed by "day(s)", or a term that is only a number; "50%
  advance, balance 30 days" reads 30, never 50.
- A term without days clears the due date (rather than keeping a figure worked out from the
  previous term).

## Tests

- API `e2e/api/bill-terms-test.mjs`: saves a supplier's terms, refuses an empty one and an unknown
  supplier, restores the supplier at the end.
- Browser `e2e/browser/bill-terms.mjs`: label, no 45, fill from the supplier, due date from the
  days, add new terms from the bill (with the replace note), a term without days, Credit Days
  untouched.
