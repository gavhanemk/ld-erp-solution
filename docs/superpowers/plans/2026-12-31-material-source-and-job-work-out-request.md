# Material source and Job Work Out request — implementation plan

> For agentic workers: executed natively (superpowers:executing-plans) in the job work worktree, on the demo database.

**Goal:** the two approved plans in `docs/superpowers/specs/2026-12-31-material-source-and-job-work-out-request-design.md`.

**Architecture:** the Job Work Out request is the MO's job work order in DRAFT; approval is its release under the
requisition's rule; sending reuses `MoJobWorkOutDialog` (the requisition's `IssueChoose`) from the order's page. The
phone's `IssuePickList` gains an MO mode. Material source is one field on SO and MO that keeps `isJobWork`; the plan's
owner switches are saved on the MO.

**Tech stack:** Express + Prisma 5 (schema `ld_erp`), Next.js 15, checks in `tools/check-*.ts` and `e2e/browser/*.mjs`.

## Global constraints

- Demo database only (lderp_demo on 5433, API 5101, web 3301). Never the live one.
- Do not change the Masters Item Add form. Never run prettier on existing files or `prisma format`.
- Older orders (no material source) and the hub's own job work orders behave exactly as before.
- Plain words in every message the screen shows.

## Review focus

1. Two people approving or sending the same request at once: one wins, the other is told (row locks).
2. A request asked for again after a part was sent: the order's lines rise to what is needed, never twice.
3. A phone list scanned twice, or sent from the desk too: the list is claimed once (`LIST_ISSUED`).
4. Mixed with a material switched after a requisition was raised: only later requisitions follow; billing counts what
   was actually issued as ours.
5. Markup on an order billed already in part: still-to-bill is cost × (1 + markup) less what was billed, never below 0.

---

### Task 1: Job Work Out request on the server

**Files:** `apps/api/src/services/moJobWorkOut.service.ts`, `apps/api/src/routes/production.routes.ts`,
`apps/api/src/routes/jobWorkOrders.routes.ts`, `apps/api/src/services/jobWork/order.service.ts`; check
`tools/check-job-work-out-request.ts`; existing checks that send (`check-mo-job-work-out`, `check-mo-garments-back`,
`check-job-work-receive-packs`) request and approve first.

**Produces:**
- `requestJobWorkOutSchema {target, jobWorkerId, notes?, requestId?}`; `requestJobWorkOut(tx, moId, body, user) →
  {id, orderNumber, status, isNew}`; route `POST /production/orders/:id/job-work-out/request`.
- `sendJobWorkOut` refuses with `NOT_REQUESTED` (no request) or `NOT_APPROVED` (draft), sends on the approved order.
- Stickers take `unscanned?`, `unscannedReason?`; a scan-each item needs a reason (`NO_SCAN_REASON`); reasons go on the
  challan's note.
- `POST /inventory/job-work/orders/:id/release` on an MO request: Inventory approve, not by its maker unless Admin
  (`SELF_APPROVAL`). `shapeOrder` adds `moScope`.

Check asserts: request makes a DRAFT with the owed lines; asked again → same order, no second; send before approval →
NOT_APPROVED; approval by its maker (non-admin) → SELF_APPROVAL; after approval two sends → two challans, Sent and
Still to send right; unscanned sticker of a scan-each item without reason → NO_SCAN_REASON; with reason → on the note.

### Task 2: Request and send on the screens

**Files:** `apps/web/src/components/production/MoJobWorkTab.tsx`, new
`apps/web/src/components/production/RequestJobWorkOutDialog.tsx`, `MoJobWorkOutDialog.tsx` (`orderId` /
`lockWorker`), `apps/web/src/app/(dashboard)/inventory/job-work/orders/[id]/page.tsx`,
`components/inventory/jobWorkOrders/orderTypes.ts`, `components/inventory/IssueSteps.tsx` (reason list); browser check
`e2e/browser/mo-job-work-out.mjs` reworked.

Browser asserts: Request from the MO lands on the request page (Draft, Requested quantities); Approve; Send out shows
Issue now / scan / Add without scanning with the reason list; first lot sends one material, the page shows Sent and
Still to send; second lot sends the rest.

### Task 3: One QR for all for Job Work Out

**Files:** `schema.prisma` (`IssuePickList.mrId` optional, `moId`, `jobWorkOrderId`) + migration;
`moJobWorkOut.service.ts` (save / read / claim list); `production.routes.ts`; `IssuePhoneQr.tsx` (poll by a function);
`issue-pick/page.tsx` (`?mo=` mode with vehicle and e-way bill); `MoJobWorkOutDialog.tsx` (`onAllAtOnce`, Send from
phone). Browser check: the desk makes the QR, the phone page checks and sends, the desk sees it sent, a second send of
the list is refused.

### Task 4: Material source on the server

**Files:** `schema.prisma` (`MaterialSource` enum; `SalesOrder.materialSource`, `ownMaterialMarkupPct`;
`ManufacturingOrder.materialSource`, `materialSwaps String[]`) + migration; `sales.routes.ts`; `production.routes.ts`
(create, edit, copy from SO, `PUT /orders/:id/material-owner`); `manufacturing.service.ts` (CUSTOMER: all theirs by
default; saved switches); `reconciliation.service.ts` (markup; our material on Job Work Out challans);
`invoice.routes.ts` (prepare). Check `tools/check-material-source.ts`.

### Task 5: Material source on the screens

**Files:** `SalesOrderDialog.tsx`, `SalesOrderDetailDialog.tsx`, `ManufacturingOrderDialog.tsx`,
`ManufacturingOrderDetailDialog.tsx` (switch saved), `SalesInvoiceDialog.tsx` (charge added by itself). Browser check
`e2e/browser/material-source.mjs`.

Each task: `tsc` for api and web, its checks, the job work regressions, a commit, one LD-651 note.
