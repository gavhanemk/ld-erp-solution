# Sampling as a menu with tabs — design

**Date:** 11 Dec 2026 · **Owner:** the Sampling module's owner (user) · **Status:** approved shape, written for planning

## Why

Sampling is one sidebar entry today. Everything happens on one screen: the
register (four filter cards and a table), and inside a request a nine-step page
that holds material, making, QC, the buyer, costs and the handover. The owner
finds this confusing for users and wants Sampling laid out like the other
modules: a menu that opens into sub-menus, each a screen with one job. The owner
also does not want a long list of menu lines, so each sub-menu holds its related
screens as **tabs** across the top. Inventory already works this way
(`components/layout/inventorySections.ts` + `app/(dashboard)/inventory/layout.tsx`).

## Goals

- Sampling in the sidebar opens into five entries; each entry's screens are tabs.
- Each tab is one list **across all samples** (e.g. every sample waiting for
  material), so a merchandiser, the sampling room and the store each find their
  own work without opening samples one by one.
- Every row can open its sample **at the right step** (Materials, Making, QC…).
- Each sample has its own web address, so tabs, links from other modules and the
  browser's Back button land in the right place.
- It looks and behaves like Inventory's sections and the rest of the ERP
  (Section panels, ActionMenu, plain words, mobile-friendly).

## Non-goals

- No new business rules. Issuing, QC, sending, deciding, costing and handover
  are still done inside the sample's own step windows (`actOnSample` and the
  services behind it). The lists read and link; they do not act.
- No database change. Every list reads data the system already holds.
- Ordering several samples' material on one purchase order from the list is not
  in scope (Purchase → "from sample needs" already exists).
- The nine-step sample page itself is not redesigned here beyond taking an
  initial step from the address (its restyle continues separately, step by step).

## Anti-goals (a failure even if it works)

- A list that disagrees with the sample page about where a sample stands. Lists
  must use the same rules as the page (server states and the shared flow
  helpers), not a second reading of them.
- The same action reachable two ways with two sets of checks.
- More clicks to do the common job than today.
- Cost figures shown to someone who cannot see costs today.

## Constraints

- Sampling stays behind `NEXT_PUBLIC_SAMPLING_ENABLED` on the web and
  `samplingEnabled()` on the API. The sidebar filter currently matches on
  `href === '/sampling'`; it must keep hiding the whole group when off.
- Access: one access screen today (`accessCatalog.ts`: key `sampling`, path
  `/sampling`, prefix-matched). All tabs sit under `/sampling/…` and inherit it.
  Cost Sheets also needs the existing "sees costs" rule (`seesCosts`: sampling
  approve or accounts view), on the screen and on its API.
- Requests in the recycle bin never appear in any list (`deletedAt: null`).
- Build on branch `feat/sample-page-layout` (worktree `LD ERP Sampling Live`);
  nothing pushed until the owner says so. No prettier / prisma format.
- Small steps: one phase at a time, shown on localhost (3302), owner's OK before
  the next.

## Approaches considered

1. **By document, one menu line each** (Dashboard · Sample Requests · Material
   Needs · Job Work Challans · Delivery Challans · Buyer Decisions · Cost Sheets
   · Handover). Clear, matches Purchase. Rejected by the owner: eight menu
   lines, too many screens.
2. **By stage** (Requests · In Progress · With Buyer · Approved). Cheap: the
   register filtered four ways. Rejected: the sample page stays as crowded, and
   cross-sample work (what to buy, what is at the outside unit) has no home.
3. **Sections with tabs, Inventory's pattern — chosen.** Five menu lines; the
   documents and work lists of approach 1 become tabs grouped by the kind of
   work. Same addresses-per-screen model Inventory uses, so it reads like the
   rest of the ERP.

## The design

### Menu and tabs

```
Sampling
 ├ Dashboard          /sampling/dashboard
 ├ Sample Requests    [ All | In Progress | With Buyer | Approved ]
 ├ Materials          [ Material Needs | Sample Store | Leftovers ]
 ├ Making & QC        [ On the Floor | Job Work Challans | QC Due ]
 └ Buyer & Handover   [ Cost Sheets | Delivery Challans | Buyer Decisions | Handover ]
```

A `samplingSections.ts` beside `inventorySections.ts` lists the sections and
their tabs (label + href), and `app/(dashboard)/sampling/layout.tsx` draws the
tab bar for the section the current page belongs to, as Inventory's layout does.
The sidebar's Sampling entry becomes a group whose children come from that list;
the command palette lists the same entries.

### Addresses

| Screen | Address |
|---|---|
| Dashboard | `/sampling/dashboard` |
| Sample Requests · All | `/sampling/requests` |
| · In Progress / With Buyer / Approved | `/sampling/in-progress`, `/sampling/with-buyer`, `/sampling/approved` |
| A sample | `/sampling/requests/SMP-2627-0001` (its number) `?step=Materials` optional |
| Material Needs / Sample Store / Leftovers | `/sampling/materials`, `/sampling/sample-store`, `/sampling/leftovers` |
| On the Floor / Job Work Challans / QC Due | `/sampling/floor`, `/sampling/job-work`, `/sampling/qc` |
| Cost Sheets / Delivery Challans / Buyer Decisions / Handover | `/sampling/costs`, `/sampling/dispatches`, `/sampling/decisions`, `/sampling/handover` |

- The three filtered request tabs are not under `/sampling/requests/` so a
  sample's address (`/sampling/requests/<number>`) highlights **All** and no
  other tab (Inventory's `onPage` matches by prefix).
- The old address `/sampling` goes to `/sampling/requests`. The link in
  `components/purchase/SampleNeedsDialog.tsx` (and any other link to
  `/sampling`) keeps working.
- The sample's address uses its number, which the owner reads and shares. The
  API's `GET /sampling/:id` accepts the number as well as the id.
- `?step=` opens the sample on that step (`Brief`, `Technical`, `Sourcing`,
  `Materials`, `Making`, `Quality`, `Buyer review`, `Costing`, `Handover`,
  `History`). Without it, the sample opens where its flow says (today's rule).
  Back from the sample returns to the list it was opened from (browser history).
- `&round=N` (optional) opens that round. Rows that belong to one round — a
  job-work challan, a delivery challan, a decision, a need line — pass it, so a
  row from round 1 of a request now on round 2 opens on round 1 with its record.
  Without it, the latest round opens, as today.
- The sample page loads its own data (the request and the sampling lookups)
  from its address, instead of being handed them by the register.

### What each tab lists

Every list: search box, newest or most urgent first, pages of 25, a row per
item with the sample's number, title and buyer, an **Open sample** button
(opening at the step named below) and an Actions menu where the row has more
(Print, and on All the existing Edit / Cancel / Delete). Empty states say what
appears there and when.

**Cancelled requests.** They stay where there is still something to see or do
about them, and leave the lists that are about moving a sample forward:

| Kept (with a "Cancelled" badge) | Left out |
|---|---|
| All, Job Work Challans, Delivery Challans, Cost Sheets, Leftovers, Sample Store | In Progress, With Buyer, Approved, Material Needs, On the Floor, QC Due, Buyer Decisions, Handover |

(The server still accepts close-outs, charges and cost finalising after a
cancellation — `AFTER_CANCEL` — so those lists must keep them.)

**Matching the sample page.** Each tab follows its own description below, read
from the server's records (round states, making records, needs, handovers). The
tabs do not re-run the page's whole next-step reasoning (`sampleFlow`); where a
tab and the page must agree on a rule, that one rule is shared (see Data). A
row's "Open sample" always opens the step the row is about, whatever the page
would suggest next.

**Sample Requests**
- **All** — today's register as it is now (with Actions), plus a "Show
  cancelled" switch (on by default, as today). Opens at the flow's own step.
- **In Progress** — rounds being made or re-made (today's "Sampling floor"
  view: `RELEASED`, `QC_FAILED`).
- **With Buyer** — ready to send or sent (`QC_PASSED`, `SUBMITTED`).
- **Approved** — approved (`APPROVED`), handed over or not.

**Materials**
- **Material Needs** — every bought line of a released round that is still to
  order, on order, to receive or to issue: item, colour, quantity needed,
  ordered, received, issued, and its status. Reads `sampleNeeds` (already used
  by Purchase's "from sample needs"). Opens at **Sourcing** (not yet received)
  or **Materials** (received, to issue).
- **Sample Store** — what each request holds in the sample stores: item, store,
  quantity held, issued to which round, free. Reads `requestPools` across open
  requests. Opens at **Materials**.
- **Leftovers** — material a request still holds once it no longer needs it,
  waiting to be closed out (used up or moved to a main store). Exactly the
  page's rule (`closeOutBlocker` / `leftovers` in `samplingFlow.ts`): the request
  is cancelled, its latest round is `APPROVED` or `REJECTED`, or a handover
  exists. Material held while the buyer has not decided is kept for the next
  round and is not a leftover. Opens at **Materials**.

**Making & QC**
- **On the Floor** — released rounds not yet through QC (`RELEASED`,
  `QC_FAILED`): colours and pieces, the step they are on (n of m), where (in
  house, or the outside unit holding them), the date required. A round whose
  making has not started says "Waiting for material" in its step column (and
  opens at **Materials**); otherwise it opens at **Making**.
- **Job Work Challans** — every sample job-work challan (JW series): number,
  date, unit, sample, pieces out and back, open / closed / cancelled. Print
  (existing `print/sample-job-work`). Opens at **Making**.
- **QC Due** — rounds whose making is complete and whose QC is not passed,
  including failed rounds to inspect again. Opens at **Quality**.

**Buyer & Handover**
- **Cost Sheets** — requests past release: provisional, or finalised on a date
  with its total (from the finalised sheet). Print the internal sheet or the
  buyer's statement (existing cost prints). Shown only to those who see costs;
  its API refuses others. Opens at **Costing**.
- **Delivery Challans** — every sample delivery challan (SDC series): number,
  date, buyer, sample, colours and pieces, courier, cancelled. Print (existing
  `print/sample-dispatch`). Opens at **Buyer review**.
- **Buyer Decisions** — colours sent and awaiting the buyer's word, and the
  decisions recorded (approved, changes, rejected, dropped) with dates. Opens
  at **Buyer review**.
- **Handover** — requests ready for handover by the page's own rule
  (`handoverReady` from `@ld-erp/shared`, across all rounds: a colour approved
  in an earlier round counts even if the latest round was rejected), or with a
  handover already: not prepared, prepared, accepted by production
  (`handoverStanding`). Candidates are narrowed in the database (not cancelled,
  some round `APPROVED` or a handover), then the rule is applied. Opens at
  **Handover**. (The **Approved** tab under Sample Requests stays a plain filter
  on the request's saved state, as today's register view is.)

**Dashboard** — numbers first, under the owner's chart rules (at most three
charts, a takeaway line, values on bars, click → list): late (required date
passed, not handed over), due this week, in making, with the buyer, waiting for
handover. "In making", "with the buyer" and "waiting for handover" open their
tabs; "late" and "due this week" open **All** with a filter in the address
(`/sampling/requests?due=late`, `?due=week`), which All also offers as a
dropdown.

### Data

- Lists read through new read-only `GET` routes on the sampling router (one per
  tab that the register's `GET /sampling` does not already serve), each built
  from the existing services: `sampleNeeds`, `requestPools`, `handoverStanding`,
  the finalised cost sheet, the job-work and dispatch tables. Where the page
  works something out in the browser today (making progress, leftovers, "QC
  due"), the rule moves to `packages/shared` (or is already there) so the page
  and the list use one copy.
- No new tables or columns. Every route passes over binned requests.

### Phases (each shown on localhost before the next)

1. Sidebar group + section tab bar; **Sample Requests** with its four tabs; the
   sample at its own address with `?step=`; `/sampling` → `/sampling/requests`.
2. **Materials** tabs.
3. **Making & QC** tabs.
4. **Buyer & Handover** tabs.
5. **Dashboard**.

### Checks

- Each new route gets checks in the existing style (`tools/check-sample-*.cjs`,
  local `lderp_sampling` only), including "a binned request never appears" and
  "Cost Sheets refuses someone who cannot see costs".
- Shared rules moved out of the page keep `tools/check-sampling-ui.cjs` passing.
- Screenshots light, dark and phone width per phase.

## Calls made by the builder (owner may change)

- Dashboard is built last; it summarises the other lists.
- Cancelled requests stay under **All** with a "Show cancelled" switch rather
  than having their own tab.
- **Leftovers** sits under Materials, not Handover.
- Each tab opens its sample at the step named above; the sample page keeps its
  own steps bar, so nothing is lost by opening there.
- Tabs follow their own descriptions rather than re-running the page's whole
  next-step logic; only rules both must agree on are shared (leftovers,
  handover-ready, making progress).
- Cancelled requests: kept in record lists and Leftovers, left out of the
  forward-moving lists (table above).
- Rows that belong to a round open that round (`&round=N`).
- The menu work and the restyle of the sample page's remaining steps are done
  one after the other on the same branch, menu phase 1 first, so the two never
  edit `SampleWorkspace.tsx` at the same time.

## Left to the builder

Exact columns and their order within the descriptions above, sort orders,
empty-state wording, how the tab bar scrolls on a phone, and the internal shape
of the new routes.
