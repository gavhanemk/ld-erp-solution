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

## Part 2: Not needed on this order (owner: "yes", 29 Dec 2026)

**What the person sees.** On the MO's Materials table each material gets "Not needed" (and "Needed again" once marked);
in the Approve window an MO requisition's material gets the same, beside its tick. It asks for a reason (and, on the
MO, offers "Also take it off the BOM for future orders"). Marked, the MO's row shows the material crossed out with
"Not needed on this order — reason, who, when".

**What it does, in one transaction:**
- A record `mo_material_not_needed` (moId, itemId, bomDepartmentId, reason, markedById, markedAt), one per order, item
  and BOM department — the same key as the per-order process choice. Adds a table only: safe to apply before the code.
- The MO's plan: the row asks for nothing more (`toRequest` 0, `short` 0) and carries `notNeeded`; Raise requisitions
  refuses it by name.
- What is still asked on its requisitions, not yet issued, is let go: on a pending requisition the line is removed; on
  an approved one it asks for what was issued and what was held for it goes back. A requisition left with nothing to
  give is closed (nothing issued) or done (all issued), as the process change does. Refused while the line is being
  bought (indent, enquiry or PO): change it there first.
- Its stage stops waiting for it (as "must be issued" off), and open Material pending for it clears, so the order can
  be closed.
- "Also take it off the BOM" is left out (my call, 29 Dec): a draft made here would keep the old cost, as nothing
  works BOM costs out again outside the BOM form. The order's BOM summary → Change BOM does it properly.
- **Needed again** removes the record: the plan asks for it again, its stage checks it again. Lines let go are not
  brought back; they are raised again as usual.

**Who:** marking needs production or inventory approval rights (a production manager or an approver); the same to undo.
**Allowed while** the MO is released and not finished (the process change's list of statuses).

## Part 3: one requisition, a status on each material (owner, 29 Dec 2026: "make it sap like but user friendly and professional standard way")

Replaces part 1's split. Each requisition line has its own approval: Waiting (PENDING), Approved, Refused (with a
reason), plus who decided and when. The requisition: Waiting for approval (nothing approved yet), Part approved (some
approved, some waiting), Approved, Refused (every material refused). Unticked materials stay Waiting on the same
requisition; a Part approved requisition comes back in the Approve list for them. Refuse is per material too (with a
reason). The store (issue, scan, reserve, indent, sourcing, Select from indent, sticker finding) works only on approved
materials; a requisition is issued in full when every approved material is, and none waits. A refused material is not
counted as asked on the MO (it shows as still to ask for). "Waiting for approval" counts everywhere count requisitions
with a waiting material. Refuse on the whole requisition, the approvals inbox and the assistant decide every waiting
material at once. Migration: line columns approval (default PENDING), decidedById, decidedAt, refuseReason; existing
lines take their requisition's status.
