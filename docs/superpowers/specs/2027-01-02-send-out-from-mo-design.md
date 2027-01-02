# Send out from Inventory fills from the MO, under the MO's approval

Owner, 2 Jan 2027. Inventory → Job Work Out → Send out: picking an MO (or an SO) fills its materials from the BOM;
a job worker other than the BOM's asks first; BOM, routing, MO and job work read one balance. Owner chose option C:
"Always auto-fill materials from the MO's BOM. Users with Inventory approval rights can approve and send directly.
Other users can only raise a request, which must follow the existing approval workflow. No material can be dispatched
without the required approval. All dispatches must update the same MO-wise material balance to prevent duplicate or
excess sending. Maintain job worker validation and authorised override tracking."

## Approaches

- **A. Fill here, send as a Quick order** (what the window does today with an MO picked, plus the fill). Rejected:
  it skips the MO's request and approval.
- **B. Send only against an approved request.** Safe, but an approver still has to go to the MO and back.
- **C. Fill here; approvers approve and send in one go, others raise the request.** Chosen by the owner.

## Rules

1. **One balance.** What can go for an MO's outside process (or its complete outsource) is the MO's Job Work Out
   list: needed per the BOM, less what has gone, less what the MO's requisitions ask, less what other job workers'
   open requests ask. Every send of those materials goes on the MO's request for that job worker, never a Quick order,
   so the MO's Job work tab, its requests and this window all read the same figures.
2. **Fill.** Send out with an MO picked (or an SO with its MO): the Process box lists the MO's outside processes
   (one is picked by itself); Items fill with every material of that process: item, ours or the customer's, and the
   quantity that can go (no more than the store holds). Lines can be lowered or taken off, never raised above what can
   go; no other item is added for the MO. An SO with no MO keeps the window as it is, with a note to raise its MO.
3. **Approval.** Within what this job worker's approved request still has to send: anyone who may send sends it.
   More than that (or the request still waits): someone with Inventory's approve right sends it, and the request is
   topped up and approved with the challan, in their name, noted on the order ("Approved on Send out by …"); anyone
   else presses **Request approval**, which raises or tops up the request and sends nothing. The server refuses a send
   of an MO's materials without approval whichever screen it comes from.
4. **Job worker check.** Picked job worker ≠ the one the MO names for that process (from its BOM): a popup shows both,
   **Use <BOM's>** or **Continue with <picked>**. Continuing is sent with the challan (or request) and written on it:
   "Job worker changed from X (the MO's, from its BOM) to Y by <user>". The server refuses a different job worker
   without that confirmation.
5. **Point 3 scope.** The shared balance above. A BOM changed after an MO is made is not rewritten into that MO here.

## Build

- Server: `moSendNeed` (per job worker: can go, approved, to request) + GET
  `/production/orders/:id/job-work-out/for-send?target=&jobWorkerId=`; `orderForMoSend` run by POST `/inventory/job-work`
  and its preview before the challan is made (resolves the request, tops up and approves for approvers, refuses
  otherwise, job worker override note); schema `jobWorkerOverride`.
- Web: SendJobWorkDialog MO mode (process from the MO, filled lines, caps, Request approval / Approve & send out,
  job worker popup); SO → its MO.
- Checks: `tools/check-send-out-from-mo.ts` (rolled back, test copy), browser walk with writes blocked.

No migration. No data changed on live.
