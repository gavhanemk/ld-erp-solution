# MO Job Work Out requests: no duplicates, requested bit by bit, editable until sent

Owner, 2 Jan 2027 (six points, approved "ok go ahead", with: "handle request for job work out flexibly … if we have
10 items to send but the user selected only 2 and sent them, then selected a few more for another challan, the
request button stays active while items and qty remain, but no item is sent twice").

## Rules

1. **Material is chosen, never assumed.** A direct MO for a customer starts with no material (Our / Customer's /
   Mixed); it is refused without one (inline on the form, and by the server). From a sales order: the order's.
2. **What can still be requested** = what the MO needs of a material (less what is sent, less its requisitions), less
   what its open requests still ask and have not sent. A request asks only for that: never the same quantity twice.
   Picking 2 of 10 leaves 8 to request; Request Job Work Out stays on until nothing is left.
3. **A request grows, it is not duplicated.** Asked again (same process, same job worker), the open request takes the
   new materials and quantities on top of what it asks. Each send is its own challan.
4. **Stale lines go.** A line of an open request that the MO no longer needs (its material changed from ours to the
   customer's, say) and that nothing has been sent on is removed when the request is next saved; it is never sent.
5. **Edit request until sent.** On the request's page (and the MO's Job work tab): each line with nothing sent can be
   changed or removed; a line something has gone on is locked (it cannot go below what was sent). Saved on the same
   JWO number. Adding materials is Request Job Work Out (rule 3).
6. **After sending**, the page says how to redo it: cancel its challans (the goods come back to the store), cancel the
   request, request again. A cancelled request never counts as requested.
7. **MO-wise list.** The MO's Job Work Out button opens Inventory → Job Work Out with only that MO's orders and
   challans, and a chip to clear it.

## Non-goals

No change to approval, sending, challans, stickers, values or receiving. No data changed on live.

## Later the same day (owner, 2 Jan 2027)

- **One button on an MO's request.** "Why given 2 buttons for same task, Amend, Edit request": Edit request also
  changes the due back and the rate (Amend's rules: someone who may approve purchases, never on an order they made,
  with a reason, and from which day). Amend is hidden on MO requests; it stays for the hub's own and floor orders.
- **Whoever raised a Job Work Out request may approve it** ("remove this rule, user can approve their own order").
  Inventory's approve right is still needed. Other documents' own-approval rules are unchanged.
- **Lines no longer needed go at once, or are flagged.** "In edit request 3 rows are deleted but in Items & Quantities
  all rows are there": saving the MO takes them off its open requests (unless that would empty a request). Any still
  there show "No longer needed" on the request page, out of its totals, with **Remove them**.
