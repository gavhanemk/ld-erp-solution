# Requisition approval, material by material — design

Owner, 29 Dec 2026: "what if user wants to approve only few items under requisition … ex approve only 001 for now …
and 002 is not necessary for production and we want to complete production without that item … make our system
dynamic and flexible". Owner picked option A (the rest waits in a new requisition) and left the rest to me.

## Why

An MO raises one requisition per department, each with several materials. Today a requisition is approved, refused or
closed only as a whole: the approver cannot let the Poly Bag go now and hold the Supporter, nor cut a quantity. So they
either hold everything or approve everything.

## How it works today (what this builds on)

- `PATCH /inventory/requisitions/:id/approve` approves the whole requisition (`decidePending`, status PENDING → APPROVED).
- A pending requisition cannot be reserved, sourced or put on the indent: all of those need APPROVED. So a pending
  line has no reservations, enquiries, PO lines, issues, returns or card trims hanging off it.
- The MO's material plan counts an open requisition's `requestedQty` as asked for; a closed one only what was issued;
  a refused one nothing (`materialPlan`, `toRequest`).
- The list's row "Approve" button approves the whole requisition at once, with no preview.

## Goals (part 1, this build)

1. In the Approve window each material has its own tick. The requisition's tick ticks all its materials.
2. **Approve less**: a ticked material's quantity can be typed down (never above what was asked, more than 0, whole
   numbers where its unit counts whole).
3. **Wait**: an unticked material moves to a new requisition, still waiting for approval, numbered from the same
   series, same MO, sales order, department, required date and raiser, its note starting "Split from MR-…".
4. The row's "Approve" button on the list opens the same Approve window for that one requisition (preview before
   save), instead of approving straight away.

## Rules

- Nothing ticked on a requisition: it is left as it is (not approved, not split).
- All ticked at full quantity: exactly today's approval; nothing is split.
- Approve less: the line's asked quantity becomes what was approved. The rest is not owed on this requisition; on an
  MO's requisition it shows again on the MO as still to ask for, so it is never lost. (My call: an approver cutting a
  quantity means "this much is enough", not "the rest waits" — the rest waiting is what unticking is for.)
- The self-approval rule, the whole-unit check and the "still pending" check are unchanged, and run in one transaction
  with the split, the requisition locked first.
- A line that somehow has anything hanging off it (reservation, enquiry, PO line, issue) is refused rather than moved.
- The approvals inbox and the AI tools keep approving whole requisitions as today.
- The server answers in words: "MR-2627-0007 approved: Poly Bag. Supporter waits for approval in MR-2627-0008."
- Both requisitions get an audit log entry.

## Not in part 1

- **Not needed on this order** (part 2, needs a new table and so a live migration first): drop a material from the
  requisition with a reason, noted on the MO, so the MO stops asking for it and its stage stops waiting for it; undo by
  a manager; optional "also take it off the BOM for future orders".
- Using another item instead (substitution).

## Approaches considered

- **A. Split the waiting materials into a new requisition (picked by the owner).** Every screen that reads a
  requisition's status keeps working; costs one more number.
- B. A status on each line ("waiting") with the requisition "part approved". One number, but issue, indent, reserve,
  the MO plan and the lists all have to learn to skip waiting lines.
