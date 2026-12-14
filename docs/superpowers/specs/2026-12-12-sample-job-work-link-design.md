# Sample job work: same form as Job Work Out, and linked lists

**Date:** 12 Dec 2026
**Asked by the owner:** "Send out for embroidery is part of the Job Work Out module, so our form should be similar to that, and both modules should link with each other."
**Approach picked by the owner:** *Same form + linked lists.*

## What this is for

A sample's outside step (embroidery, printing, washing) sends pieces to a job worker on a JW challan. Today Sampling has its own simpler windows for it, and Job Work Out (Inventory → Job Work & Customer Goods → Job Work Out) does not show these challans. The owner wants:

- one way of sending to a job worker, so a clerk learns it once;
- one place to see everything out with job workers, samples included.

## Approaches considered

| | What it means | Picked |
|---|---|---|
| **A. Same form + linked lists** | The sample's Send out and Receive back windows look and ask like Job Work Out's. Job Work Out's Challans list shows sample challans with a **Sample** badge that opens the sample, and the sample links back. The pieces stay in Sampling's own record (colour × size, not store items), so Job Work Out's rules, stock and reports are unchanged. | **Yes** |
| B. One record in Job Work Out | A sample send-out makes a real Job Work Out order and challan (a third kind beside Store and Floor); receive back, inspection, rates, charges and bills go through Job Work Out. One place for everything, but Job Work Out must learn "pieces of a sample", which needs a migration and changes to a module another session is building (Phase 4). Best done with Job Work Out's Phase 5 (Production Floor), which needs the same thing. | Later, maybe |

## Goals

- **Send out window**: same frame, sections, order of fields and words as Job Work Out's *Send out for job work*.
- **Receive back window**: same as Job Work Out's *Receive back*: sections, boxes, the live check line.
- **Job workers**: the same list as Job Work Out (suppliers ticked *Job worker*); the step's own unit from the route stays offered even if not ticked.
- **E-way box**: the same rule and words as Job Work Out (`eWayFor`), saying whether an e-way bill is needed and why.
- **Print**: the sample challan laid out like the JW challan (DELIVERY CHALLAN, "Job Work — Material Sent for Processing", party block, lines with value, declaration, signatures).
- **Links**: Job Work Out → Challans shows sample challans (Sample badge, number, unit, process, pieces sent / back / still out, due back, status; Open sample, Print). The sample's step links to its challan in Job Work Out.

## Non-goals

- No change to Job Work Out's orders, rates, stock, inspection, settle or bills.
- Sample challans do not go into Job Work Out's reports (ITC-04, material reports) in this step.
- No new screens; no change to how a sample's making is counted.

## Constraints

- Job Work Out is being built in another session (Phase 4 on its own branch). Changes to its files stay small: the hub page gets the sample rows; nothing in its services changes. The e-way rule is called, not copied.
- Transporter, LR number, LR date and the e-way bill number were not on a sample challan. The owner said yes to carrying them (12 Dec 2026): **one migration that only adds columns**, `20261212180000_sample_job_work_dispatch`, which must run on live **before** its PR merges.
- Receive back (step 2) needed the receipt's paperwork too: a **second add-columns-only migration**, `20261212180100_sample_job_return_paperwork` (their challan date, why there is no document, vehicle, LR, e-way bill), also on live before the merge.

## Built in steps, each shown on localhost before the next

1. **Send out** like Job Work Out (job worker list, process, for: the sample, due back, pieces with value per piece and line value; Dispatch: vehicle, transporter, LR number and date, the e-way box, e-way bill number and date, note; footer "N pieces · ₹value"), with the dispatch columns and the e-way rule at save (EWAY_REQUIRED, EWAY_NO_BAD) and the job worker rule (NOT_JOB_WORKER), in Job Work Out's words.
2. **Receive back** like Job Work Out (Receipt: date, received by; Their paperwork: their challan no.; What came back per colour × size: Received · Rejected, "Still out N", the live check "Settled N = a received + b rejected ✓"; their charge for those who see costs).
3. **Print** like the JW challan.
4. **Linked lists**: sample rows in Job Work Out → Challans; link back from the sample.

## Left to the builder

Exact column widths, which Job Work Out bits are extracted into shared components (the e-way box) versus repeated, and the wording of hints, following Job Work Out's own words.
