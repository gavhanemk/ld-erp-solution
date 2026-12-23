/**
 * Job Work Out, checked phase by phase as it is built (docs/15-job-work-out.md),
 * against a running API and the demo database (lderp_demo) only. Refuses any
 * other database. Uses ZZTEST job workers, their unit stores and ZZTEST fabric,
 * never VHAGAR's. From apps/api:
 *
 *   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_demo?schema=ld_erp" \
 *   E2E_EMAIL=... E2E_PASSWORD=... E2E_API=http://localhost:5114/api npx tsx ../../tools/check-job-work-out.ts
 *
 * A challan's value is approved by someone other than its sender, so a second
 * person signs in: ZZTEST JW Approver, made on the demo database the first time.
 *
 * A store clerk who may edit inventory but not approve signs in too: ZZTEST JW
 * Clerk, on the ZZTEST Store Keeper role, made the first time.
 *
 * Phase 1:
 *   D9  — approving a challan re-dates our fresh goods to the day they leave, but
 *         goods sent on from another unit keep their first challan's GST dates.
 *   D10 — cancelling the receipt that closed a challan by hand (or an earlier one)
 *         opens the challan again properly: no longer marked closed.
 *   Cancelling any receipt on a challan closed by hand takes the approve right
 *   (the reason goes in the audit log); on an open challan, the edit right does.
 *
 * Phase 2 (phaseTwo): challans go out on orders — only to the job worker's own
 * store, on an order or a Quick order, over-send approval, the order following
 * its challans, E24, the e-way bill check E16–E18, D12, our rolls oldest first,
 * tools and dies with no deadline, and the challan print. The settings it flips
 * (over-send %, stop within the state) are put back at once.
 */
import type { Prisma } from '@prisma/client'
import { prisma } from '../packages/database/src/index'
import { eWayRule } from '../apps/api/src/services/jobWork/eway'
import { assertStoresOffer, offeredSql, storeOffers } from '../apps/api/src/services/availability.service'
import { lineFigures, lossAgainstNorm, settleFigures, spreadOverChallans } from '../apps/api/src/services/jobWork/figures'
import { chargeQty } from '../apps/api/src/services/jobWork/charges.service'
import { jobWorkBillRates, jobWorkLost } from '../apps/api/src/reports/definitions/job-work-settle'
import { tdsPendingRegister } from '../apps/api/src/reports/definitions/tds-register'
import { postDocument } from '../apps/api/src/services/accounts/posting.service'
import { recordMovement } from '../apps/api/src/services/stock.service'
import { inspect as inspectService, inspectSchema } from '../apps/api/src/services/jobWork/inspect.service'
import { inventoryValue } from '../apps/api/src/services/accounts/finalAccounts.service'
import { itc04Received } from '../apps/api/src/reports/definitions/itc04-received'
import { itc04Sent } from '../apps/api/src/reports/definitions/itc04-sent'
import { jobWorkPending } from '../apps/api/src/reports/definitions/job-work-pending'
import { orderLineFigures } from '../apps/api/src/services/jobWork/lineFigures.service'
// @ts-expect-error a plain .mjs shared with check-job-work.mjs; tsx runs it as is
import { makeJobWorkMo } from './zztest-job-work-mo.mjs'
import { phaseB, resultsB } from './check-job-work-rolls-back'

const API = (process.env.E2E_API || 'http://localhost:5114/api').replace(/\/+$/, '')
const APPROVER_EMAIL = 'zztest.jw.approver@ldcottonmills.com'
const APPROVER_PASSWORD = 'ZzTest@2026Jw'
const CLERK_EMAIL = 'zztest.jw.clerk@ldcottonmills.com'
const CLERK_PASSWORD = 'ZzTest@2026Jw'

let pass = 0, fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 600)}` : ''}`)
}
type Res = { status: number; body: any }
const okay = (r: Res) => r.status >= 200 && r.status < 300
const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null)
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
const round3 = (n: number) => Math.round(n * 1000) / 1000
const round2 = (n: number) => Math.round(n * 100) / 100
const round4 = (n: number) => Math.round(n * 10_000) / 10_000

async function login(email: string, password: string): Promise<string | null> {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
  const j: any = await r.json().catch(() => null)
  return j?.accessToken ?? j?.data?.accessToken ?? null
}
const caller = (token: string) => async (method: string, path: string, body?: unknown): Promise<Res> => {
  const r = await fetch(`${API}${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) })
  let j: any = null
  try { j = await r.json() } catch {}
  return { status: r.status, body: j }
}

/**
 * A ZZTEST job worker and the store standing for its floor, made once. Since
 * Phase 2 goods go only to a job worker's own store, so the unit is switched on
 * as a job worker and its store tied to it here, through the API.
 */
async function unit(companyId: string, letter: 'A' | 'B', call: Call) {
  const name = `ZZTEST JW Unit ${letter}`
  const supplier =
    (await prisma.supplier.findFirst({ where: { name } })) ??
    (await prisma.supplier.create({ data: { code: `ZZJW-${letter}`, name, category: 'SERVICE', state: 'Maharashtra', stateCode: '27' } }))
  if (!supplier.isJobWorker) await call('PATCH', `/masters/suppliers/${supplier.id}`, { isJobWorker: true })
  const own = await prisma.warehouse.findFirst({ where: { jobWorkerId: supplier.id, kind: 'JOB_WORK', isActive: true }, orderBy: { code: 'asc' } })
  if (own) return { supplier, store: own }
  const storeName = `ZZTEST JW Unit ${letter} floor`
  const store =
    (await prisma.warehouse.findFirst({ where: { name: storeName } })) ??
    (await prisma.warehouse.create({ data: { companyId, code: `ZZJW${letter}`, name: storeName, kind: 'JOB_WORK' } }))
  const tied = await call('PATCH', `/masters/warehouses/${store.id}`, { jobWorkerId: supplier.id })
  if (!okay(tied)) throw new Error(`Could not tie ${storeName} to ${name}: ${tied.status} ${tied.body?.message}`)
  return { supplier, store: await prisma.warehouse.findUniqueOrThrow({ where: { id: store.id } }) }
}

/**
 * A challan line that went on stickers comes back by them (docs/15 §24): a rework
 * challan carries the stickers held for rework (B5). Every one back whole, as
 * processed; null when the line went without stickers.
 */
async function backOnStickers(challanLineId: string) {
  const rolls = await prisma.jobWorkChallanRoll.findMany({ where: { lineId: challanLineId, packageId: { not: null } }, select: { packageId: true } })
  if (!rolls.length) return null
  const pkgs = await prisma.stockPackage.findMany({ where: { id: { in: rolls.map((r) => r.packageId!) } }, select: { id: true, qty: true } })
  const back = pkgs.map((p) => ({ packageId: p.id, as: 'PROCESSED' as const, backQty: Number(p.qty), wholeRoll: true }))
  return { receivedQty: 0, stickers: { rolls: back }, total: round3(back.reduce((t, r) => t + r.backQty, 0)) }
}
const onStickers = (b: Awaited<ReturnType<typeof backOnStickers>>) => (b ? { receivedQty: b.receivedQty, stickers: b.stickers } : {})

/**
 * Washing in these checks is priced per kg, and pieces back on a per-kg order need their weight
 * (audit, 23 Dec 2026): 1 kg a piece, so every charge reads as it did when kg were counted as pieces.
 * Ignored on any other order.
 */
const weighed = (lines: Array<Record<string, unknown>>) =>
  lines.map((l) => {
    const n = Number(l.receivedQty ?? 0) + Number(l.rejectedQty ?? 0)
    return 'weightKg' in l || !(n > 0) ? l : { ...l, weightKg: n }
  })

/** ITC-04's filing frequency as it was before the run: put back at the end, whatever happens. */
let restoreItc04: (() => Promise<unknown>) | null = null

async function main() {
  const email = process.env.E2E_EMAIL
  const password = process.env.E2E_PASSWORD
  if (!email || !password) { console.error('Set E2E_EMAIL and E2E_PASSWORD.'); process.exitCode = 2; return }
  const [{ current_database: dbName }] = await prisma.$queryRaw<{ current_database: string }[]>`select current_database()`
  if (dbName !== 'lderp_demo') { console.error('Refusing to run: not lderp_demo.'); process.exitCode = 2; return }

  const senderToken = await login(email, password)
  if (!senderToken) throw new Error('login failed')
  const call = caller(senderToken)
  // ITC-04's filing frequency has no default (owner, 12 Dec 2026): yearly for this run, put back after.
  const itc04Before = String((await call('GET', '/settings/preferences')).body?.data?.itc04Frequency ?? '')
  await call('PATCH', '/settings/preferences', { itc04Frequency: 'YEARLY' })
  restoreItc04 = () => call('PATCH', '/settings/preferences', { itc04Frequency: itc04Before })

  // ── Two more people, made on the demo the first time ──
  // The approver: a second Super Admin, so "never the sender" is satisfied.
  // The clerk: may edit inventory, may not approve it.
  const person = async (email: string, pw: string, name: string, roleName: string) => {
    let token = await login(email, pw)
    if (!token) {
      const role = await prisma.role.findFirst({ where: { name: roleName } })
      if (!role) throw new Error(`No ${roleName} role on the demo database`)
      const existing = await prisma.user.findFirst({ where: { email } })
      const made = existing
        ? await call('POST', `/settings/users/${existing.id}/reset-password`, { password: pw })
        : await call('POST', '/settings/users', { name, email, password: pw, roleId: role.id })
      if (!okay(made)) throw new Error(`Could not set up ${name}: ${made.status} ${made.body?.message}`)
      token = await login(email, pw)
    }
    if (!token) throw new Error(`${name} could not sign in`)
    return caller(token)
  }
  const approverCall = await person(APPROVER_EMAIL, APPROVER_PASSWORD, 'ZZTEST JW Approver', 'Super Admin')
  const clerkCall = await person(CLERK_EMAIL, CLERK_PASSWORD, 'ZZTEST JW Clerk', 'ZZTEST Store Keeper')

  // ── Material: ZZTEST fabric of ours, good, in a plain store, with a rate ──
  const stockOf = async (itemId: string, warehouseId: string) =>
    (
      await prisma.$queryRaw<{ qty: number; rate: number | null }[]>`
        select coalesce(sum("inQty" - "outQty"), 0)::float qty,
               (sum(("inQty" - "outQty") * coalesce("unitRate", 0)) / nullif(sum("inQty" - "outQty"), 0))::float rate
        from ld_erp.stock_ledger
        where "itemId" = ${itemId} and "warehouseId" = ${warehouseId} and ownership = 'OWNED' and grade = 'A' and "sizeId" is null and "brandId" is null`
    )[0]
  const [held] = await prisma.$queryRaw<{ itemId: string; warehouseId: string }[]>`
    select s."itemId", s."warehouseId"
    from ld_erp.stock_ledger s
    join ld_erp.items i on i.id = s."itemId"
    join ld_erp.warehouses w on w.id = s."warehouseId"
    where s.ownership = 'OWNED' and s.grade = 'A' and s."sizeId" is null and s."brandId" is null
      and w.kind::text in ('GENERAL', 'RAW_MATERIAL') and i.name ilike 'ZZTEST Pack Fabric%' and i."isActive"
      and not exists (select 1 from ld_erp.items v where v."parentItemId" = i.id)
    group by 1, 2
    having sum(s."inQty" - s."outQty") > 0
    order by sum(s."inQty" - s."outQty") desc
    limit 1`
  const pick =
    held ??
    (await (async () => {
      const item = await prisma.item.findFirst({ where: { name: { startsWith: 'ZZTEST Pack Fabric' }, isActive: true, variants: { none: {} } }, select: { id: true } })
      const store = await prisma.warehouse.findFirst({ where: { name: 'Fabric Warehouse', isActive: true }, select: { id: true } })
      return item && store ? { itemId: item.id, warehouseId: store.id } : null
    })())
  if (!pick) throw new Error('No ZZTEST Pack Fabric item, or no Fabric Warehouse, on the demo database')
  // Short of what the checks send: counted up with a stock adjustment, approved by someone else — never a ledger write.
  const before = await stockOf(pick.itemId, pick.warehouseId)
  if (before.qty < 60) {
    const count = await call('POST', '/inventory/adjustments', {
      warehouseId: pick.warehouseId,
      reason: 'ZZTEST stock for the Job Work Out checks',
      lines: [{ itemId: pick.itemId, countedQty: before.qty + 100, unitRate: 100 }],
    })
    const approved = count.body?.data?.id ? await approverCall('POST', `/inventory/adjustments/${count.body.data.id}/approve`, {}) : count
    check(`ZZTEST fabric counted up by an approved stock adjustment (${before.qty} → ${before.qty + 100})`, okay(approved), [approved.status, approved.body?.message])
  }
  const now = await stockOf(pick.itemId, pick.warehouseId)
  const fabric = { ...pick, qty: now.qty, rate: now.rate ?? 0 }
  check('ZZTEST fabric with at least 60 in stock and a rate', fabric.qty >= 60 && fabric.rate > 0, fabric)
  if (!(fabric.qty >= 60 && fabric.rate > 0)) return
  const company = await prisma.company.findFirstOrThrow()
  const A = await unit(company.id, 'A', call)
  const B = await unit(company.id, 'B', call)
  const rate = Math.round(fabric.rate * 100) / 100
  // The process the D9/D10 challans go out for (a Quick order each): from Masters → Processes.
  if (!(await prisma.operation.findUnique({ where: { code: 'ZZJWEMB' } }))) {
    const dept = await prisma.department.findFirstOrThrow()
    const made = await call('POST', '/masters/operations', { code: 'ZZJWEMB', name: 'ZZTEST Embroidery', departmentId: dept.id, jobWorkRate: 3, defaultExecution: 'OUTSOURCED', jobWorkMode: 'SAME_ITEM', isActive: true })
    if (!okay(made)) throw new Error(`Could not set up ZZTEST Embroidery: ${made.status} ${made.body?.message}`)
  }

  const send = (body: Record<string, unknown>) =>
    call('POST', '/inventory/job-work', { process: 'ZZTEST Embroidery', ...body })
  const lineOf = (challanId: string) => prisma.jobWorkChallanLine.findFirstOrThrow({ where: { challanId } })
  const challanOf = (id: string) => prisma.jobWorkChallan.findUniqueOrThrow({ where: { id } })
  const receive = (challanId: string, lineId: string, qty: number) =>
    call('POST', `/inventory/job-work/${challanId}/returns`, {
      theirChallanNo: `ZZ-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      lines: [{ challanLineId: lineId, consumedQty: qty, itemId: fabric.itemId, receivedQty: qty, wastedQty: 0, damagedQty: 0, rejectedQty: 0, warehouseId: fabric.warehouseId }],
    })

  // ── D9: approval and the GST dates ─────────────────────────────────────────
  console.log('\nD9 — approving a challan and its GST dates')

  // Our fabric to Unit A, valued from stock: goes straight out.
  const c1 = await send({ jobWorkerId: A.supplier.id, fromWarehouseId: fabric.warehouseId, toWarehouseId: A.store.id, lines: [{ itemId: fabric.itemId, qty: 10 }] })
  check('fabric goes to Unit A at its stock value, without approval', c1.status === 201 && c1.body?.data?.status === 'SENT', [c1.status, c1.body?.message])
  if (!okay(c1)) return

  // A fresh challan with a typed value waits; approved later, it counts from that day.
  const c3 = await send({ jobWorkerId: A.supplier.id, fromWarehouseId: fabric.warehouseId, toWarehouseId: A.store.id, lines: [{ itemId: fabric.itemId, qty: 10, declaredUnitValue: rate + 7 }] })
  check('a typed value makes a fresh challan wait for approval', c3.status === 201 && c3.body?.data?.status === 'PENDING_APPROVAL', [c3.status, c3.body?.message])
  if (!okay(c3)) return
  const sameSender = await call('POST', `/inventory/job-work/${c3.body.data.id}/approve`, {})
  check('the sender may not approve their own value', sameSender.status === 403 && sameSender.body?.code === 'SAME_PERSON', [sameSender.status, sameSender.body?.code])
  await pause(1200)
  const ok3 = await approverCall('POST', `/inventory/job-work/${c3.body.data.id}/approve`, {})
  check('someone else approves it', okay(ok3) && ok3.body?.data?.status === 'SENT', [ok3.status, ok3.body?.message])
  const c3Row = await challanOf(c3.body.data.id)
  const c3Line = await lineOf(c3.body.data.id)
  check(
    'a fresh line of ours counts its GST date from the day it was approved and left',
    iso(c3Line.gstBaseDate) === iso(c3Row.valueApprovedAt) && iso(c3Row.challanDate) === iso(c3Row.valueApprovedAt),
    { base: iso(c3Line.gstBaseDate), approved: iso(c3Row.valueApprovedAt) },
  )

  // Sent on from Unit A to Unit B with a typed value: waits, and must keep the first challan's dates.
  const c2 = await send({
    jobWorkerId: B.supplier.id,
    fromJobWorkerId: A.supplier.id,
    fromWarehouseId: A.store.id,
    toWarehouseId: B.store.id,
    lines: [{ itemId: fabric.itemId, qty: 10, declaredUnitValue: rate + 9 }],
  })
  check('fabric sent on from Unit A to Unit B with a typed value waits for approval', c2.status === 201 && c2.body?.data?.status === 'PENDING_APPROVAL', [c2.status, c2.body?.message])
  if (!okay(c2)) return
  const c2LineBefore = await prisma.jobWorkChallanLine.findFirstOrThrow({
    where: { challanId: c2.body.data.id },
    include: { sources: { include: { parentLine: { include: { challan: { select: { challanDate: true } } } } } } },
  })
  const parentBase = new Date(Math.min(...c2LineBefore.sources.map((s) => new Date(s.parentLine.gstBaseDate ?? s.parentLine.challan.challanDate).getTime())))
  check('the onward line names the Unit A challans it settles', c2LineBefore.sources.length > 0, c2LineBefore.sources.length)
  check('made, the onward line carries the oldest parent GST date', iso(c2LineBefore.gstBaseDate) === iso(parentBase), { line: iso(c2LineBefore.gstBaseDate), parent: iso(parentBase) })
  await pause(1200)
  const ok2 = await approverCall('POST', `/inventory/job-work/${c2.body.data.id}/approve`, {})
  check('someone else approves the onward challan', okay(ok2) && ok2.body?.data?.status === 'SENT', [ok2.status, ok2.body?.message])
  const c2Row = await challanOf(c2.body.data.id)
  const c2LineAfter = await lineOf(c2.body.data.id)
  check(
    'D9: approved, the onward line keeps its parent GST date (not the approval day)',
    iso(c2LineAfter.gstBaseDate) === iso(parentBase) && iso(c2LineAfter.gstBaseDate) !== iso(c2Row.valueApprovedAt),
    { line: iso(c2LineAfter.gstBaseDate), parent: iso(parentBase), approved: iso(c2Row.valueApprovedAt) },
  )
  check('D9: and keeps the return-by date it was made with', iso(c2LineAfter.gstReturnBy) === iso(c2LineBefore.gstReturnBy), { before: iso(c2LineBefore.gstReturnBy), after: iso(c2LineAfter.gstReturnBy) })

  // ── D10: close by hand, then cancel a receipt ───────────────────────────────
  console.log('\nD10 — cancelling a receipt on a challan closed by hand')
  const c4 = await send({ jobWorkerId: A.supplier.id, fromWarehouseId: fabric.warehouseId, toWarehouseId: A.store.id, lines: [{ itemId: fabric.itemId, qty: 10 }] })
  check('another 10 go to Unit A', c4.status === 201 && c4.body?.data?.status === 'SENT', [c4.status, c4.body?.message])
  if (!okay(c4)) return
  const c4Id: string = c4.body.data.id
  const c4Line = await lineOf(c4Id)
  const latestReceipt = async () => (await prisma.jobWorkReturn.findFirstOrThrow({ where: { challanId: c4Id, cancelledAt: null }, orderBy: { createdAt: 'desc' } })).id

  // On an open challan, a clerk who may edit (not approve) cancels a receipt: allowed, as before.
  const r0 = await receive(c4Id, c4Line.id, 4)
  check('4 come back', r0.status === 201 && (await challanOf(c4Id)).status === 'PARTLY_BACK', [r0.status, r0.body?.message])
  if (!okay(r0)) return
  const clerkUndo = await clerkCall('PATCH', `/inventory/job-work/returns/${await latestReceipt()}/cancel`, { reason: 'ZZTEST wrong count' })
  check('on an open challan, a clerk who may only edit can cancel a receipt', okay(clerkUndo) && (await challanOf(c4Id)).status === 'SENT', [clerkUndo.status, clerkUndo.body?.message])

  const r1 = await receive(c4Id, c4Line.id, 4)
  check('4 come back again', r1.status === 201 && (await challanOf(c4Id)).status === 'PARTLY_BACK', [r1.status, r1.body?.message])
  if (!okay(r1)) return
  const r1Id = await latestReceipt()

  // Close by hand writes the rest off as LOST with a loss reason (D2; owner, 12 Dec 2026): by
  // someone who approves stock other than the sender — the sender here is `call`, so `approverCall`.
  const lostInTransit = await prisma.lossReason.upsert({
    where: { name: 'ZZTEST JW Lost on the road' },
    create: { name: 'ZZTEST JW Lost on the road', paidBy: 'US', appliesTo: 'BOTH', isActive: true, sortOrder: 900 },
    update: { paidBy: 'US', appliesTo: 'BOTH', isActive: true },
  })
  const bySender = await call('POST', `/inventory/job-work/${c4Id}/close`, { reason: 'ZZTEST unit will not return the rest', lossReasonId: lostInTransit.id })
  check('D2: the person who sent the challan cannot close it by hand', bySender.status === 403 && bySender.body?.code === 'SAME_PERSON', [bySender.status, bySender.body?.code])
  const noReason = await approverCall('POST', `/inventory/job-work/${c4Id}/close`, { reason: 'ZZTEST unit will not return the rest' })
  check('D2: closing by hand needs a loss reason', noReason.status === 400 && /loss reason/.test(JSON.stringify(noReason.body ?? {})), [noReason.status, noReason.body?.message])
  const closeByHand = async () => {
    const r = await approverCall('POST', `/inventory/job-work/${c4Id}/close`, { reason: 'ZZTEST unit will not return the rest', lossReasonId: lostInTransit.id })
    const written = await prisma.jobWorkReturn.findFirst({ where: { challanId: c4Id, cancelledAt: null, notes: { startsWith: 'Closed by hand' } }, orderBy: { createdAt: 'desc' }, include: { lines: true } })
    return { r, written }
  }
  const first = await closeByHand()
  const closed1 = await challanOf(c4Id)
  check('closed by hand, the rest is written off on a receipt of its own', okay(first.r) && !!first.written && closed1.status === 'CLOSED' && closed1.closedAt != null, [first.r.status, first.r.body?.message])
  if (!first.written) return
  const lostLine = first.written.lines[0]
  check(
    'D2: what was still out (6) is LOST with its reason, not wasted',
    Number(lostLine?.lostQty) === 6 && Number(lostLine?.wastedQty) === 0 && lostLine?.lostReasonId === lostInTransit.id && lostLine?.lostPaidBy === 'US',
    lostLine && { lost: lostLine.lostQty, wasted: lostLine.wastedQty, paidBy: lostLine.lostPaidBy },
  )

  // Closed by hand: the clerk may not open it again, by either receipt.
  const refusedLast = await clerkCall('PATCH', `/inventory/job-work/returns/${first.written.id}/cancel`, { reason: 'ZZTEST trying to reopen' })
  const refusedEarlier = await clerkCall('PATCH', `/inventory/job-work/returns/${r1Id}/cancel`, { reason: 'ZZTEST trying to reopen' })
  const stillClosed = await challanOf(c4Id)
  const stillLive = await prisma.jobWorkReturn.count({ where: { id: { in: [first.written.id, r1Id] }, cancelledAt: null } })
  check(
    'closed by hand: a clerk who may only edit cannot cancel the close-by-hand receipt',
    refusedLast.status === 403 && refusedLast.body?.code === 'CLOSED_BY_HAND',
    [refusedLast.status, refusedLast.body?.code, refusedLast.body?.message],
  )
  check(
    '…nor an earlier receipt on it',
    refusedEarlier.status === 403 && refusedEarlier.body?.code === 'CLOSED_BY_HAND',
    [refusedEarlier.status, refusedEarlier.body?.code],
  )
  check(
    '…and the refusal names the challan and when it was closed by hand',
    (refusedLast.body?.message ?? '').includes(c4.body.data.challanNumber) && /closed by hand on \d{2} \w{3} \d{4}/.test(refusedLast.body?.message ?? ''),
    refusedLast.body?.message,
  )
  check('…so the challan is still closed and both receipts stand', stillClosed.status === 'CLOSED' && stillClosed.closedAt != null && stillLive === 2, { status: stillClosed.status, stillLive })

  // Someone who may approve can (the sender here is a Super Admin).
  const reason = `ZZTEST closed by mistake ${Date.now().toString().slice(-5)}`
  const undo = await call('PATCH', `/inventory/job-work/returns/${first.written.id}/cancel`, { reason })
  const open1 = await challanOf(c4Id)
  check('someone who may approve can cancel the close-by-hand receipt', okay(undo), [undo.status, undo.body?.message])
  const audit = await prisma.auditLog.findFirst({ where: { entityType: 'JobWorkChallan', entityId: c4Id }, orderBy: { createdAt: 'desc' } })
  check('the reason is in the audit log, on the challan it opened again', (audit?.after as any)?.reason === reason, audit?.after)
  check('D10: the challan is open again, with 6 back at Unit A', open1.status === 'PARTLY_BACK', open1.status)
  check('D10: and no longer marked closed by hand', open1.closedAt == null && open1.closedById == null && open1.closeReason == null, { closedAt: open1.closedAt, closeReason: open1.closeReason })
  check('D10: the message says the close is undone', /no longer closed by hand/.test(undo.body?.message ?? ''), undo.body?.message)

  const second = await closeByHand()
  check('it can be closed by hand again', okay(second.r) && (await challanOf(c4Id)).status === 'CLOSED', [second.r.status, second.r.body?.message])
  const undoEarlier = await call('PATCH', `/inventory/job-work/returns/${r1Id}/cancel`, { reason: 'ZZTEST wrong receipt' })
  const open2 = await challanOf(c4Id)
  check('cancelling the earlier receipt of 4 works', okay(undoEarlier), [undoEarlier.status, undoEarlier.body?.message])
  check('D10: the challan is open again for those 4, not marked closed', open2.status === 'PARTLY_BACK' && open2.closedAt == null && open2.closeReason == null, { status: open2.status, closedAt: open2.closedAt })

  // Tidy: close what this run left out, so the next run starts from the same place.
  const last = await closeByHand()
  check('closed by hand at the end, it is marked closed again', okay(last.r) && (await challanOf(c4Id)).closedAt != null, [last.r.status, last.r.body?.message])
  await receive(c3.body.data.id, c3Line.id, 10)
  await call('POST', `/inventory/job-work/${c2.body.data.id}/returns`, {
    theirChallanNo: `ZZ-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    lines: [{ challanLineId: c2LineAfter.id, consumedQty: 10, itemId: fabric.itemId, receivedQty: 10, wastedQty: 0, damagedQty: 0, rejectedQty: 0, warehouseId: fabric.warehouseId }],
  })

  await phaseOne({ call, approverCall, clerkCall, A, B, fabric, firstChallan: c1.body.data.challanNumber as string })
  await phaseTwo({ call, approverCall, clerkCall, A, B, fabric })
  await phaseThree({ call, approverCall, A, B, fabric })
  await phaseFour({ call, approverCall, A, fabric })
  await phaseSix({ call, approverCall, A, B, fabric })
  await phaseSeven({ call, B, fabric })
  await phaseAudit({ call, approverCall, A, fabric })
  await materialBalance()
  await moMaterialWarnings(call)
  // Step B, the same sticker comes back (docs/15 §24 B10): counted in its own file, added in at the end.
  const me = await prisma.user.findFirstOrThrow({ where: { email }, select: { id: true } })
  await phaseB({ call, approverCall, userId: me.id })
}

/**
 * One MO, two ways out (owner, 15 Dec 2026): what a requisition issued to an MO is
 * named on Send out for that MO, and what Send out sent is named on its requisitions'
 * issue — read from GET /inventory/job-work/mo-material. Warnings only.
 */
async function moMaterialWarnings(call: Call) {
  console.log('\nOne MO, two ways out — the requisition and Send out warn about each other')
  const URL = '/inventory/job-work/mo-material'
  const mr = await prisma.materialRequisitionLine.findFirst({
    where: { issuedQty: { gt: 0 }, mr: { moId: { not: null } } },
    orderBy: { id: 'desc' },
    select: { itemId: true, mr: { select: { mrNumber: true, moId: true } } },
  })
  if (mr) {
    const r = await call('GET', `${URL}?moId=${mr.mr.moId}&itemIds=${mr.itemId}`)
    const row = (r.body?.data ?? []).find((x: { itemId: string }) => x.itemId === mr.itemId)
    check(`issued to its MO on ${mr.mr.mrNumber}: named for Send out of that MO`, okay(r) && !!row?.requisitions.some((x: { number: string }) => x.number === mr.mr.mrNumber), r.body)
  } else console.log('SKIP  no requisition issued to an MO on this database')
  const jw = await prisma.jobWorkChallanLine.findFirst({
    where: { challan: { status: { not: 'CANCELLED' }, reworkOfReturnId: null, moId: { not: null } } },
    orderBy: { id: 'desc' },
    select: { itemId: true, challan: { select: { challanNumber: true, moId: true } } },
  })
  if (jw) {
    const r = await call('GET', `${URL}?moId=${jw.challan.moId}&itemIds=${jw.itemId}`)
    const row = (r.body?.data ?? []).find((x: { itemId: string }) => x.itemId === jw.itemId)
    check(`sent for its MO on ${jw.challan.challanNumber}: named on that MO's requisition issue`, okay(r) && !!row?.challans.some((x: { number: string }) => x.number === jw.challan.challanNumber), r.body)
    const none = await call('GET', `${URL}?moId=${jw.challan.moId}&itemIds=zz-no-such-item`)
    check('an item that went neither way: nothing to warn of', okay(none) && Array.isArray(none.body?.data) && none.body.data.length === 0, none.body)
  } else console.log('SKIP  no job work challan for an MO on this database')
  const rework = await prisma.jobWorkChallanLine.findFirst({
    where: { challan: { status: { not: 'CANCELLED' }, reworkOfReturnId: { not: null }, moId: { not: null } } },
    select: { itemId: true, challan: { select: { challanNumber: true, moId: true } } },
  })
  if (rework) {
    const r = await call('GET', `${URL}?moId=${rework.challan.moId}&itemIds=${rework.itemId}`)
    const row = (r.body?.data ?? []).find((x: { itemId: string }) => x.itemId === rework.itemId)
    check(`a rework challan (${rework.challan.challanNumber}) is the same pieces again: not named`, okay(r) && !row?.challans.some((x: { number: string }) => x.number === rework.challan.challanNumber), r.body)
  }
}

/**
 * The material balance (owner, 15 Dec 2026): each order line's two rows add up —
 *   Sent = Used + Returned unused + Process loss + Damaged there + Lost + Sent on + Still with job worker
 *   Received = Passed + B-grade + Rework + Rejected + Damaged at inspection + To inspect
 * — first on cases worked by hand, then on every store order line of this database.
 */
async function materialBalance() {
  console.log('\nMaterial balance — both rows add up')
  const day = new Date(Date.now() - 5 * 86_400_000)
  const ch = (qty: number, consumed: number, extra: { sentOnward?: number; rework?: boolean } = {}) => ({ qty, challanDate: day, gstReturnBy: null, consumed, sentOnward: extra.sentOnward ?? 0, rework: extra.rework })
  const rc = (r: Partial<Parameters<typeof lineFigures>[0]['receipts'][number]> & { received: number }) => ({
    rejectedAtReceipt: 0,
    processLoss: 0,
    unworked: 0,
    damagedNotReturned: 0,
    lost: 0,
    inspection: null,
    waiting: false,
    ...r,
  })
  const fig = (challans: ReturnType<typeof ch>[], receipts: ReturnType<typeof rc>[]) => lineFigures({ challans, receipts, charges: [], now: new Date() })

  // Same item, inspected, part sent on: 100 = 55 used + 2 loss + 3 damaged there + 20 sent on + 20 still out.
  const a = fig([ch(100, 60, { sentOnward: 20 })], [rc({ received: 55, processLoss: 2, damagedNotReturned: 3, consumed: 60, inspection: { passed: 50, rework: 2, rejected: 2, damaged: 1, bGrade: 0 } })])
  check(
    'sent 100 = used 55 + loss 2 + damaged there 3 + sent on 20 + still out 20; came back 55 = passed 50 + rework 2 + rejected 2 + damaged at inspection 1',
    a.used === 55 && a.damagedThere === 3 && a.damagedAtInspection === 1 && a.pending === 20 && a.sentAddsUp && a.backAddsUp,
    a,
  )
  // Rework sent again: counted apart from the first send, and both rows still add up.
  const b = fig(
    [ch(10, 10), ch(2, 2, { rework: true })],
    [rc({ received: 10, consumed: 10, inspection: { passed: 8, rework: 2, rejected: 0, damaged: 0, bGrade: 0 } }), rc({ received: 2, consumed: 2, inspection: { passed: 2, rework: 0, rejected: 0, damaged: 0, bGrade: 0 } })],
  )
  check('sent 12 = 10 first + 2 again for rework; used 12; came back 12 = passed 10 + rework 2', b.sentFirst === 10 && b.sentRework === 2 && b.used === 12 && b.passed === 10 && b.reworkOut === 2 && b.sentAddsUp && b.backAddsUp, b)
  // Made into something else: 110 m out; 54 pcs back at 0.6 a metre (90 m used), 5 m unused back, 2 m loss, 3 pcs spoiled there (5 m); their challan said 56.
  const c = fig([ch(110, 102)], [rc({ received: 54, unworked: 5, processLoss: 2, damagedNotReturned: 3, consumed: 102, yieldPerInput: 0.6, sameItem: false, theirQty: 56 })])
  check(
    'conversion: 110 m = 90 used + 5 back unused + 2 loss + 5 damaged there + 8 still out; 54 pcs passed; their challan 2 pcs more = short, inside still out',
    c.used === 90 && c.unworked === 5 && c.damagedThere === 5 && c.pending === 8 && c.passed === 54 && c.short === 2 && c.excess === 0 && c.sentAddsUp && c.backAddsUp,
    c,
  )
  // Closed by hand: what was out is lost, nothing used.
  const d = fig([ch(10, 10)], [rc({ received: 0, lost: 10, consumed: 10 })])
  check('closed by hand: 10 sent = 10 lost, nothing used, nothing still out', d.used === 0 && d.lost === 10 && d.pending === 0 && d.sentAddsUp && d.backAddsUp, d)
  // Part inspected: what is left waits as To inspect.
  const e = fig([ch(10, 10)], [rc({ received: 10, consumed: 10, waiting: true, inspection: { passed: 4, rework: 1, rejected: 0, damaged: 0, bGrade: 0 } })])
  check('part inspected: 10 came back = 4 passed + 1 rework + 5 to inspect', e.toInspect === 5 && e.passed === 4 && e.backAddsUp && e.sentAddsUp, e)
  // A record that disagrees is caught, never smoothed over.
  const f = fig([ch(10, 10)], [rc({ received: 7, consumed: 10 })])
  check('a receipt that settled 10 but accounts for only 7 does not add up', f.sentAddsUp === false, f)

  // Every store order line on this database.
  const ids = (await prisma.jobWorkOrder.findMany({ where: { source: 'STORE' }, select: { id: true } })).map((o) => o.id)
  let lines = 0
  const wrong: Array<{ line: string; sentAddsUp: boolean; backAddsUp: boolean }> = []
  for (let k = 0; k < ids.length; k += 300) {
    const byLine = await orderLineFigures(prisma, ids.slice(k, k + 300))
    for (const [line, fl] of byLine) {
      lines++
      if (!fl.sentAddsUp || !fl.backAddsUp) wrong.push({ line, sentAddsUp: fl.sentAddsUp, backAddsUp: fl.backAddsUp })
    }
  }
  check(`every store order line's two rows add up (${lines} lines on ${ids.length} orders)`, lines > 0 && wrong.length === 0, wrong.slice(0, 5))
}

/**
 * Phase 4: settle, charges, bills and value (docs/15 §15). S1 end to end (charges
 * into stock value, rework charged once, proposals at the frozen value, lost,
 * debit notes, the bill and its GST, MSME due date, the order closed), S6 (bill
 * matching and approval), E8–E12, E19–E22, D1, D2 (already), D4, D8, D11.
 */
async function phaseFour(ctx: { call: Call; approverCall: Call; A: Unit; fabric: { itemId: string; warehouseId: string } }) {
  const { call, approverCall, A, fabric } = ctx
  const ORD = '/inventory/job-work/orders'
  const JW = '/inventory/job-work'
  const RCV = '/inventory/job-work/receipts'
  const store = fabric.warehouseId
  const rid = () => `zz-p4-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  const money = (n: number) => Math.round(n * 100) / 100
  const valueIn = async (itemId: string, warehouseId: string, grade: string) =>
    (
      await prisma.$queryRaw<{ qty: number; value: number }[]>`
        select coalesce(sum("inQty" - "outQty"), 0)::float8 qty, coalesce(sum(("inQty" - "outQty") * coalesce("unitRate", 0)), 0)::float8 value
        from ld_erp.stock_ledger where "itemId" = ${itemId} and "warehouseId" = ${warehouseId} and ownership = 'OWNED' and grade = ${grade} and "sizeId" is null`
    )[0]
  console.log('\nPhase 4 — settle, charges, bills and value (S1, S6, E8–E12, E19–E22)')

  // ── Setup: its own panel at ₹38, a store the passed pieces go to (so the panel's average stays ₹38 for the next run) ──
  const rawCat = await prisma.itemCategory.findFirstOrThrow({ where: { isActive: true, itemGroup: 'RAW_MATERIALS', parentId: { not: null }, name: { not: { contains: 'Fabric' } } }, select: { id: true } })
  const pcs = await prisma.uOM.findFirstOrThrow({ where: { symbol: { in: ['pcs', 'PCS', 'Pcs'] } }, select: { id: true } })
  const panel =
    (await prisma.item.findFirst({ where: { name: 'ZZTEST P4 Panel' }, select: { id: true } }))?.id ??
    ((await call('POST', '/masters/items', { name: 'ZZTEST P4 Panel', categoryId: rawCat.id, uomId: pcs.id })).body?.data?.id as string)
  const have = (await valueIn(panel, store, 'A')).qty
  if (have < 700) {
    const c = await call('POST', '/inventory/adjustments', { warehouseId: store, reason: 'ZZTEST stock for the Phase 4 checks', lines: [{ itemId: panel, countedQty: have + 700, unitRate: 38 }] })
    if (c.body?.data?.id) await approverCall('POST', `/inventory/adjustments/${c.body.data.id}/approve`, {})
  }
  let passStore = await prisma.warehouse.findFirst({ where: { name: 'ZZTEST JW Passed Store' }, select: { id: true } })
  if (!passStore) {
    const made = await call('POST', '/masters/warehouses', { name: 'ZZTEST JW Passed Store', kind: 'GENERAL' })
    if (!okay(made)) throw new Error(`Could not make the passed store: ${made.status} ${made.body?.message}`)
    passStore = { id: made.body.data.id }
  }
  const reasonNamed = (name: string, paidBy: 'VENDOR' | 'US' | 'SUPPLIER', appliesTo: 'FABRIC' | 'PIECES' | 'BOTH') =>
    prisma.lossReason.upsert({ where: { name }, create: { name, paidBy, appliesTo, isActive: true, sortOrder: 900 }, update: { paidBy, appliesTo, isActive: true } })
  const workmanship = await reasonNamed('ZZTEST JW Workmanship', 'VENDOR', 'PIECES')
  const unitDamage = await reasonNamed('ZZTEST JW Unit damage', 'VENDOR', 'BOTH')
  const ourMaterial = await reasonNamed('ZZTEST JW Our material', 'US', 'BOTH')
  const lostThere = await reasonNamed('ZZTEST JW Lost at the unit', 'VENDOR', 'BOTH')
  const emb = await prisma.operation.findUniqueOrThrow({ where: { code: 'ZZJWEMB' } })
  const wash = await prisma.operation.findUniqueOrThrow({ where: { code: 'ZZJWWSH' } })
  const checksOk = [{ check: 'Position', ok: true }, { check: 'Colour', ok: true }]
  // The SAC the embroidery process names, in the HSN/SAC master (the bill's GST comes from there).
  const sac = emb.jobWorkSac?.trim() || '9988'
  const sacRow =
    (await prisma.hsnCode.findFirst({ where: { code: sac }, select: { gstRate: true, isActive: true } })) ??
    (await prisma.hsnCode.create({ data: { code: sac, description: 'ZZTEST textile job work', kind: 'SERVICES', gstRate: 5 }, select: { gstRate: true, isActive: true } }))
  if (!sacRow.isActive) await prisma.hsnCode.update({ where: { code: sac }, data: { isActive: true } })
  // 9988 too: a process with no SAC of its own bills under it (washing here).
  if (!(await prisma.hsnCode.findFirst({ where: { code: '9988' } }))) await prisma.hsnCode.create({ data: { code: '9988', description: 'ZZTEST job work on goods of others', kind: 'SERVICES', gstRate: 5 } })
  await prisma.hsnCode.update({ where: { code: '9988' }, data: { isActive: true } })
  const gstPct = Number(sacRow.gstRate)
  // Settings this section changes, put back at the end.
  const prefsBefore = (await call('GET', '/settings/preferences')).body?.data ?? {}
  const setPref = (body: Record<string, unknown>) => call('PATCH', '/settings/preferences', body)
  // Registered (an unregistered job worker charges no GST), micro, no written agreement — put back at the end.
  const supplierBefore = await prisma.supplier.findUniqueOrThrow({ where: { id: A.supplier.id }, select: { isMsme: true, msmeCategory: true, msmeWrittenAgreement: true, creditDays: true, gstin: true } })
  const company = await prisma.company.findFirstOrThrow({ select: { gstin: true } })
  const sameState = (company.gstin ?? '27').slice(0, 2)
  await prisma.supplier.update({ where: { id: A.supplier.id }, data: { isMsme: true, msmeCategory: 'MICRO', msmeWrittenAgreement: false, gstin: supplierBefore.gstin ?? `${sameState}ZZTST1234Z1Z5` } })
  // The check's own expense head (Masters → Expense Heads: an item under Expenses), made the first time.
  let head = await prisma.item.findFirst({ where: { name: 'ZZTEST JW Job Work Charges' }, select: { id: true, name: true } })
  if (!head) {
    const expCat = await prisma.itemCategory.findFirstOrThrow({ where: { isActive: true, OR: [{ parentId: null, itemGroup: 'EXPENSES' }, { parent: { itemGroup: 'EXPENSES', isActive: true } }] }, orderBy: { name: 'asc' }, select: { id: true } })
    const made = await call('POST', '/masters/items', { name: 'ZZTEST JW Job Work Charges', categoryId: expCat.id, uomId: pcs.id })
    if (!okay(made)) throw new Error(`Could not make the expense head: ${made.status} ${made.body?.message}`)
    head = { id: made.body.data.id, name: made.body.data.name }
  }
  await prisma.item.update({ where: { id: head.id }, data: { isActive: true } })

  const order = async (body: Record<string, unknown>) => {
    const r = await call('POST', ORD, { jobWorkerId: A.supplier.id, release: true, ...body })
    if (!okay(r)) throw new Error(`Could not make the order: ${r.status} ${r.body?.message}`)
    return r.body.data as { id: string; orderNumber: string; lines: Array<{ id: string }> }
  }
  const setRate = (orderId: string, rate: number) => approverCall('POST', `${ORD}/${orderId}/amend`, { rate, rateReason: 'ZZTEST Phase 4 agreed rate' })
  const send = async (orderId: string, qty: number) => {
    const r = await call('POST', JW, { jobWorkerId: A.supplier.id, orderId, fromWarehouseId: store, lines: [{ itemId: panel, qty }] })
    if (!okay(r)) throw new Error(`Could not send: ${r.status} ${r.body?.message}`)
    return r.body.data as { id: string; challanNumber: string; lines: Array<{ id: string }> }
  }
  const receive = (lines: Array<Record<string, unknown>>) => call('POST', RCV, { jobWorkerId: A.supplier.id, theirChallanNo: `ZZ-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, requestId: rid(), lines: weighed(lines) })
  const lineOfReceipt = async (receiptId: string) => prisma.jobWorkReturnLine.findFirstOrThrow({ where: { returnId: receiptId } })
  const inspect = (returnId: string, line: Record<string, unknown>) => call('POST', `${RCV}/inspections`, { returnId, requestId: rid(), lines: [{ checks: checksOk, ...line }] })
  const chargesOf = (orderId: string) => prisma.jobWorkCharge.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } })
  const proposalsOf = (orderId: string) => prisma.jobWorkProposal.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } })

  // ── S1: 600 panels at ₹38, embroidery at ₹4.50 a piece, 0.5% loss, inspected ──
  const o1 = await order({ operationId: emb.id, lossNormPct: 0.5, inspectionRequired: true, lines: [{ inputItemId: panel, plannedQty: 600 }] })
  const rate1 = await setRate(o1.id, 4.5)
  check('R3: the rate is set by someone else who approves purchases: ₹4.50 a piece', okay(rate1), [rate1.status, rate1.body?.message])
  const c1 = await send(o1.id, 600)
  const ol1 = o1.lines[0].id
  const r1 = await receive([{ orderLineId: ol1, receivedQty: 590, theirQty: 590, warehouseId: store }])
  check('S1: 590 come back, 10 still out', okay(r1), [r1.status, r1.body?.message])
  if (!okay(r1)) return
  const rec1 = r1.body.data.receipts[0].id as string
  const line1 = await lineOfReceipt(rec1)
  // What one panel is worth, frozen on the receipt: ₹38 when the store's panels average ₹38 (other runs may
  // move that average by paisa); every figure below is worked from it, as the spec's are from ₹38.
  const v1 = Number(line1.valuePerUnit)
  check(`S1: each panel is worth what it left at (₹${v1}, about ₹38), frozen on the receipt line`, Math.abs(v1 - 38) < 0.5, line1.valuePerUnit)
  check('E20: nothing is billed before inspection — no charge on the order yet', (await chargesOf(o1.id)).length === 0, (await chargesOf(o1.id)).length)
  const early = await call('POST', `${ORD}/bills`, { jobWorkerId: A.supplier.id, supplierInvoiceNo: `ZZ-E20-${Date.now()}`, supplierInvoiceDate: new Date().toISOString(), requestId: rid(), lines: [{ chargeId: 'zz-no-charge', qty: 1, rate: 4.5 }] })
  check('E20: a bill with nothing inspected is refused: "Nothing to bill"', early.status === 400 && early.body?.code === 'NOTHING_TO_BILL', [early.status, early.body?.code])

  const passedBefore = await valueIn(panel, passStore.id, 'A')
  const q1 = await inspect(rec1, { returnLineId: line1.id, inspectedQty: 590, passedQty: 570, reworkQty: 12, rejectedQty: 6, rejectReasonId: workmanship.id, damagedQty: 2, damagedReasonId: unitDamage.id, passedWarehouseId: passStore.id })
  check('S1: inspected — 570 passed, 12 rework, 6 rejected (workmanship), 2 damaged (unit)', okay(q1), [q1.status, q1.body?.message])
  if (!okay(q1)) return
  const ch1 = await chargesOf(o1.id)
  check('S1 / R30: one charge, on the 570 passed only (the 6 rejected and 2 damaged are the job worker\'s fault): 570 × ₹4.50 = ₹2,565.00', ch1.length === 1 && Number(ch1[0].pieces) === 570 && Number(ch1[0].amount) === 2565, ch1.map((c) => ({ pieces: c.pieces, amount: c.amount })))
  const passedAfter = await valueIn(panel, passStore.id, 'A')
  check(`D4 / R46: the 570 passed panels come into stock at value + charge (₹${v1} + ₹4.50; ₹42.50 at ₹38): ₹${money(570 * v1 + 2565)}`, round3(passedAfter.qty - passedBefore.qty) === 570 && Math.abs(money(passedAfter.value - passedBefore.value) - money(570 * v1 + 2565)) <= 0.01, { qty: passedAfter.qty - passedBefore.qty, value: money(passedAfter.value - passedBefore.value) })
  const pr1 = await proposalsOf(o1.id)
  const rej1 = pr1.find((p) => p.kind === 'REJECTED')
  const dmg1 = pr1.find((p) => p.kind === 'DAMAGED')
  check(`S1 / R37: the 6 rejected for workmanship are proposed at 6 × ₹${v1} = ₹${money(6 * v1)} (₹228.00 at ₹38)`, !!rej1 && Number(rej1.qty) === 6 && Number(rej1.amount) === money(6 * v1), rej1 && { qty: rej1.qty, amount: rej1.amount })
  check(`S1 / D1: the 2 damaged at 2 × ₹${v1} = ₹${money(2 * v1)} (₹76.00 at ₹38), at the frozen value`, !!dmg1 && Number(dmg1.qty) === 2 && Number(dmg1.amount) === money(2 * v1) && Number(dmg1.valuePerUnit) === v1, dmg1 && { qty: dmg1.qty, amount: dmg1.amount })

  // Rework: back, received, passed — charged once (R32).
  const rw = await call('POST', `${RCV}/${rec1}/rework`, { requestId: rid(), lines: [{ returnLineId: line1.id, qty: 12 }] })
  check('S1: the 12 go back for rework, with no new charge', okay(rw) && (await chargesOf(o1.id)).length === 1, [rw.status, rw.body?.message])
  if (!okay(rw)) return
  const rwChallan = await prisma.jobWorkChallan.findUniqueOrThrow({ where: { id: rw.body.data.id }, include: { lines: true } })
  const rwSt = await backOnStickers(rwChallan.lines[0].id)
  if (rwSt) check('S1: the 12 held for rework went back on their own stickers (docs/15 §24 B5)', rwSt.total === 12, rwSt.total)
  const rwBack = await receive([{ orderLineId: ol1, challanLineId: rwChallan.lines[0].id, receivedQty: 12, warehouseId: store, ...onStickers(rwSt) }])
  const rwRec = rwBack.body?.data?.receipts?.[0]?.id as string
  const rwLine = rwRec ? await lineOfReceipt(rwRec) : null
  const rwQ = rwLine ? await inspect(rwRec, { returnLineId: rwLine.id, inspectedQty: 12, passedQty: 12, passedWarehouseId: passStore.id }) : null
  const ch1b = await chargesOf(o1.id)
  check('S1: the 12 reworked pass and are charged once: 12 × ₹4.50 = ₹54.00 (₹2,619.00 in all)', !!rwQ && okay(rwQ) && ch1b.length === 2 && Number(ch1b[1].amount) === 54 && money(ch1b.reduce((t, c) => t + Number(c.amount), 0)) === 2619, ch1b.map((c) => c.amount))

  // The 10 never come back: written off as lost, the job worker pays (E11, D2).
  const lost = await approverCall('POST', `${JW}/${c1.id}/close`, { reason: 'ZZTEST unit says the 10 are lost', lossReasonId: lostThere.id })
  const lost1 = (await proposalsOf(o1.id)).find((p) => p.kind === 'LOST')
  check(`E11: the 10 still out are written off as lost; the job worker pays — proposed at what they left at, about ₹380.00`, okay(lost) && !!lost1 && Number(lost1.qty) === 10 && Math.abs(Number(lost1.amount) - 10 * v1) <= 0.5, [lost.status, lost.body?.message, lost1?.amount])

  // ── Debit notes (R37, D1, D11) ──
  await setPref({ jobWorkDebitNoteGstPct: '' })
  const noGst = await call('POST', `${ORD}/settle/raise`, { proposalIds: [rej1!.id], requestId: rid() })
  check('the first job work debit note is refused until its GST % is set ("ask your CA")', noGst.status === 400 && noGst.body?.code === 'DEBIT_NOTE_GST_NOT_SET', [noGst.status, noGst.body?.code])
  await setPref({ jobWorkDebitNoteGstPct: '0', jobWorkRecoveryLedgerId: '' })
  const noLedger = await call('POST', `${ORD}/settle/raise`, { proposalIds: [rej1!.id], requestId: rid() })
  check('…and until the ledger recoveries are credited to is picked in Settings (owner, 12 Dec)', noLedger.status === 400 && noLedger.body?.code === 'RECOVERY_LEDGER_NOT_SET', [noLedger.status, noLedger.body?.code])
  const recovery = await prisma.ledger.findFirstOrThrow({ where: { partyType: null, isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true } })
  await setPref({ jobWorkRecoveryLedgerId: recovery.id })
  const mixed = await call('POST', `${ORD}/settle/raise`, { proposalIds: [rej1!.id, dmg1!.id], requestId: rid() })
  check('one debit note is one kind: rejected and damaged together are refused', mixed.status === 400 && mixed.body?.code === 'MIXED_KINDS', [mixed.status, mixed.body?.code])
  const rBefore = await valueIn(panel, store, 'R')
  const once = rid()
  const dn1 = await call('POST', `${ORD}/settle/raise`, { proposalIds: [rej1!.id], requestId: once })
  const dn1Again = await call('POST', `${ORD}/settle/raise`, { proposalIds: [rej1!.id], requestId: once })
  const dn1Other = await call('POST', `${ORD}/settle/raise`, { proposalIds: [rej1!.id], requestId: rid() })
  const rAfter = await valueIn(panel, store, 'R')
  check(`S1: the rejected 6 raise a debit note of ₹${Number(rej1!.amount)} (GST 0% as set)`, okay(dn1) && Math.abs(Number(dn1.body?.data?.totalAmount) - Number(rej1!.amount)) <= 0.5, [dn1.status, dn1.body?.message, dn1.body?.data?.totalAmount])
  check('D11: the same request again makes no second note; another request is refused — already on a note', dn1Again.body?.repeat === true && dn1Again.body?.data?.id === dn1.body?.data?.id && dn1Other.status === 409 && dn1Other.body?.code === 'ALREADY_DECIDED', [dn1Again.body?.repeat, dn1Other.status, dn1Other.body?.code])
  check(`owner, 12 Dec: their value leaves stock as recovered (₹${Number(rej1!.amount)}), the 6 pieces stay where they are at ₹0`, round3(rAfter.qty - rBefore.qty) === 0 && money(rBefore.value - rAfter.value) === Number(rej1!.amount), { qty: rAfter.qty - rBefore.qty, value: money(rBefore.value - rAfter.value) })
  // Posted (in a transaction rolled back, so the demo keeps its draft): the recovery is credited to the chosen ledger.
  let credited: string[] = []
  await prisma
    .$transaction(async (tx) => {
      await tx.purchaseNote.update({ where: { id: dn1.body.data.id }, data: { status: 'POSTED', postedAt: new Date() } })
      await postDocument(tx, 'PURCHASE_NOTE', dn1.body.data.id, null)
      // The round-off of a note that is not a whole rupee goes to Round Off, as on every document; the recovery itself to the chosen ledger.
      credited = (await tx.voucherLine.findMany({ where: { voucher: { sourceType: 'PURCHASE_NOTE', sourceId: dn1.body.data.id }, credit: { gt: 0 }, ledger: { name: { not: 'Round Off' } } }, select: { ledgerId: true } })).map((l) => l.ledgerId)
      throw new Error('ROLL_BACK')
    })
    .catch((e) => (e.message === 'ROLL_BACK' ? null : (credited = [`error: ${e.message}`])))
  check(`owner, 12 Dec: posted, the note credits the ledger picked in Settings (${recovery.name}), not one named in code`, credited.length > 0 && credited.every((l) => l === recovery.id), credited)
  const dn2 = await call('POST', `${ORD}/settle/raise`, { proposalIds: [dmg1!.id], requestId: rid() })
  const dn3 = await call('POST', `${ORD}/settle/raise`, { proposalIds: [lost1!.id], requestId: rid() })
  check('S1: the damaged and the lost are raised too, at their frozen amounts', okay(dn2) && okay(dn3) && Math.abs(Number(dn2.body?.data?.totalAmount) - Number(dmg1!.amount)) <= 0.5 && Math.abs(Number(dn3.body?.data?.totalAmount) - Number(lost1!.amount)) <= 0.5, [dn2.body?.data?.totalAmount, dn3.body?.data?.totalAmount])

  // ── The bill (S1, S6, E19, E21, D8) ──
  const unbilled = ((await call('GET', `${ORD}/bills/unbilled?jobWorkerId=${A.supplier.id}`)).body?.data ?? []).filter((c: any) => c.orderId === o1.id)
  check("D8: the job worker's unbilled charges on the order: 570 and 12 pieces at ₹4.50", unbilled.length === 2 && unbilled[0].unbilled === 570 && unbilled[1].unbilled === 12, unbilled.map((c: any) => c.unbilled))
  const billNo = `ZZ-AMB-${Date.now().toString().slice(-7)}`
  const billBody = (lines: Array<Record<string, unknown>>, no = billNo) => ({ jobWorkerId: A.supplier.id, supplierInvoiceNo: no, supplierInvoiceDate: new Date().toISOString(), requestId: rid(), lines })
  const over = await call('POST', `${ORD}/bills`, billBody([{ chargeId: ch1b[0].id, qty: 588, rate: 4.5 }]))
  check('S6 / E19: billing 588 against 570 passed is refused — never more than passed', over.status === 400 && over.body?.code === 'OVER_UNBILLED', [over.status, over.body?.code])
  const cut = await call('POST', `${ORD}/bills`, billBody([{ chargeId: ch1b[0].id, qty: 570, rate: 4 }]))
  check('a lower rate is a deduction and needs its reason', cut.status === 400 && cut.body?.code === 'DEDUCTION_REASON', [cut.status, cut.body?.code])
  await setPref({ jobWorkChargesHeadId: '' })
  await call('PATCH', `/masters/operations/${emb.id}`, { jobWorkExpenseItemId: null })
  const noHead = await call('POST', `${ORD}/bills`, billBody([{ chargeId: ch1b[0].id, qty: 570, rate: 4.5 }]))
  check('no expense head on the process and none in Settings: refused, saying where to pick it', noHead.status === 400 && noHead.body?.code === 'HEAD_NOT_SET', [noHead.status, noHead.body?.code])
  await setPref({ jobWorkChargesHeadId: head.id })
  const higher = await call('POST', `${ORD}/bills`, billBody([{ chargeId: ch1b[0].id, qty: 570, rate: 5, reason: 'ZZTEST their bill says ₹5' }, { chargeId: ch1b[1].id, qty: 12, rate: 5 }]))
  check('S6: billed at ₹5.00 against ₹4.50: it waits for approval, nothing booked', higher.status === 201 && higher.body?.data?.kind === 'REQUEST', [higher.status, higher.body?.message])
  const reqId = higher.body?.data?.id as string
  const selfApprove = await call('POST', `${ORD}/bills/requests/${reqId}/approve`, {})
  check('S6: the person who keyed it cannot approve it', selfApprove.status === 403 && selfApprove.body?.code === 'SAME_PERSON', [selfApprove.status, selfApprove.body?.code])
  const turnDown = await approverCall('POST', `${ORD}/bills/requests/${reqId}/reject`, { reason: 'ZZTEST the agreed rate is ₹4.50' })
  check('…turned down by an approver: nothing booked, the charges stay unbilled', okay(turnDown) && ((await call('GET', `${ORD}/bills/unbilled?jobWorkerId=${A.supplier.id}`)).body?.data ?? []).filter((c: any) => c.orderId === o1.id).length === 2, [turnDown.status, turnDown.body?.message])
  const yearBefore = await prisma.purchaseInvoice.aggregate({ where: { supplierId: A.supplier.id, status: { not: 'CANCELLED' } }, _count: { _all: true } })
  const booked = await call('POST', `${ORD}/bills`, billBody([{ chargeId: ch1b[0].id, qty: 570, rate: 4.5 }, { chargeId: ch1b[1].id, qty: 12, rate: 4.5 }]))
  const bill = okay(booked) ? await prisma.purchaseInvoice.findUniqueOrThrow({ where: { id: booked.body.data.id }, include: { lines: true } }) : null
  const gst = bill ? money(Number(bill.cgst) + Number(bill.sgst) + Number(bill.igst)) : null
  check(`S1: the bill: 582 × ₹4.50 = ₹2,619.00 + GST ${gstPct}% (from SAC ${sac} in the master)`, !!bill && Number(bill.taxableAmount) === 2619 && gst != null && Math.abs(gst - money((2619 * gstPct) / 100)) <= 0.015, bill && { taxable: bill.taxableAmount, gst, total: bill.totalAmount, said: booked.body?.message })
  check(`R40: each line goes to the expense head (${head.name}) with the process's SAC ${sac}`, !!bill && bill.lines.every((l) => l.itemId === head.id && l.hsnCode === sac && l.departmentId === emb.departmentId), bill?.lines.map((l) => ({ item: l.itemId, sac: l.hsnCode })))
  const firstPass = ch1b[0].chargeDate
  const dueDays = bill?.dueDate ? Math.round((bill.dueDate.getTime() - firstPass.getTime()) / 86_400_000) : null
  check('MSME (micro, no written agreement): due 15 days from when the pieces passed, not from the bill', dueDays === 15, { dueDays, said: booked.body?.message })
  const dupNo = await call('POST', `${ORD}/bills`, billBody([{ chargeId: ch1b[0].id, qty: 1, rate: 4.5 }]))
  check('E21: everything on the order is billed now, and the same bill number is not booked twice', dupNo.status >= 400, [dupNo.status, dupNo.body?.code])
  const editBill = bill ? await call('PATCH', `/purchase/bills/${bill.id}`, { notes: 'ZZTEST edit' }) : null
  check("D8: a job worker's bill is not edited line by line — cancel and book again", editBill?.status === 409 && editBill.body?.code === 'JOB_WORK_BILL', [editBill?.status, editBill?.body?.code])
  void yearBefore

  // ── Close the order (R38, E12) ──
  const closed = await call('POST', `${ORD}/${o1.id}/close`, {})
  const o1After = await prisma.jobWorkOrder.findUniqueOrThrow({ where: { id: o1.id }, select: { status: true } })
  check('E12 / R38: everything billed and decided — the order closes, short-closed (10 were lost)', okay(closed) && o1After.status === 'SHORT_CLOSED', [closed.status, closed.body?.message, o1After.status])

  // ── E8, E22, rate missing, waive, cancel a bill (a small order) ──
  const o2 = await order({ operationId: emb.id, lossNormPct: 0.5, inspectionRequired: true, lines: [{ inputItemId: panel, plannedQty: 20 }] })
  await setRate(o2.id, 4.5)
  await send(o2.id, 20)
  const r2 = await receive([{ orderLineId: o2.lines[0].id, receivedQty: 20, warehouseId: store }])
  const rec2 = r2.body?.data?.receipts?.[0]?.id as string
  const line2 = rec2 ? await lineOfReceipt(rec2) : null
  const q2 = line2 ? await inspect(rec2, { returnLineId: line2.id, inspectedQty: 20, passedQty: 16, rejectedQty: 4, rejectReasonId: ourMaterial.id, passedWarehouseId: passStore.id }) : null
  const ch2 = await chargesOf(o2.id)
  check('E8: rejected for our material — the job worker still earns the charge: 16 + 4 pieces charged, no proposal', !!q2 && okay(q2) && ch2.length === 2 && money(ch2.reduce((t, c) => t + Number(c.pieces), 0)) === 20 && (await proposalsOf(o2.id)).length === 0, ch2.map((c) => ({ pieces: c.pieces, grade: c.grade })))
  const passedCharge = ch2.find((c) => c.grade === 'A')!
  const rejectCharge = ch2.find((c) => c.grade === 'R')!
  const part = await call('POST', `${ORD}/bills`, billBody([{ chargeId: passedCharge.id, qty: 10, rate: 4.5 }], `ZZ-P4B-${Date.now().toString().slice(-7)}`))
  check('a charge can be billed in part: 10 of the 16 passed', okay(part) && part.body?.data?.kind === 'BILL', [part.status, part.body?.message])
  const amend = await setRate(o2.id, 5)
  const after2 = await chargesOf(o2.id)
  check(
    'E22: the rate changes — the charge not yet billed takes ₹5.00; the one part-billed keeps ₹4.50',
    okay(amend) && Number(after2.find((c) => c.id === rejectCharge.id)!.rate) === 5 && Number(after2.find((c) => c.id === passedCharge.id)!.rate) === 4.5,
    [amend.status, amend.body?.message, after2.map((c) => c.rate)],
  )
  const unbilledNow = async (id: string) => ((await call('GET', `${ORD}/bills/unbilled?jobWorkerId=${A.supplier.id}`)).body?.data ?? []).find((c: any) => c.id === id)
  check('…6 of the 16 are still unbilled', (await unbilledNow(passedCharge.id))?.unbilled === 6, (await unbilledNow(passedCharge.id))?.unbilled)
  const cancelPart = await call('PATCH', `/purchase/bills/${part.body?.data?.id}/cancel`, { reason: 'ZZTEST booked against the wrong bill' })
  check("cancelling a job worker's bill makes its charges billable again: all 16", okay(cancelPart) && (await unbilledNow(passedCharge.id))?.unbilled === 16, [cancelPart.status, cancelPart.body?.message])
  const waive = await approverCall('POST', `${ORD}/charges/${passedCharge.id}/waive`, { reason: 'ZZTEST not billed this time' })
  check('waived: what was left unbilled of the passed charge is no longer billable', okay(waive) && !(await unbilledNow(passedCharge.id)), [waive.status, waive.body?.message])

  // S6 to the end: billed above the order's rate, approved by someone else, booked — and the difference shown.
  const aboveNo = `ZZ-P4A-${Date.now().toString().slice(-7)}`
  const above = await call('POST', `${ORD}/bills`, billBody([{ chargeId: rejectCharge.id, qty: 4, rate: 5.5, reason: 'ZZTEST extra thread' }], aboveNo))
  const approved = above.body?.data?.kind === 'REQUEST' ? await approverCall('POST', `${ORD}/bills/requests/${above.body.data.id}/approve`, {}) : null
  check('S6: above the rate, approved by someone else: booked', !!approved && okay(approved) && /booked as/.test(approved.body?.message ?? ''), [above.status, above.body?.data?.kind, approved?.status, approved?.body?.message])
  const rates = await prisma.$transaction((tx) => jobWorkBillRates.run({ prisma, tx, params: {}, rowCap: 100_000 }))
  const aboveRow = rates.rows.find((r: any) => r.theirBill === aboveNo)
  check('S6: the bill rates report shows it: 4 at ₹5.50 against ₹5.00, ₹2.00 above', !!aboveRow && aboveRow.kind === 'Above' && aboveRow.difference === 2 && aboveRow.billRate === 5.5 && aboveRow.orderRate === 5, aboveRow)
  const lostRows = await prisma.$transaction((tx) => jobWorkLost.run({ prisma, tx, params: {}, rowCap: 100_000 }))
  const s1Lost = lostRows.rows.find((r: any) => r.challan === c1.challanNumber)
  check('R36 / Q8: the 10 lost on the S1 challan are on "Lost at job workers (ITC to review)", with their value and who pays', !!s1Lost && s1Lost.qty === 10 && s1Lost.value > 0 && s1Lost.paidBy === 'Job worker', s1Lost)

  // Rate missing (owner, 12 Dec): an order with no rate — charges wait, billing is blocked, then the rate goes into stock.
  const o3 = await order({ operationId: wash.id, inspectionRequired: false, lines: [{ inputItemId: panel, plannedQty: 8 }] })
  const o3Row = await prisma.jobWorkOrder.findUniqueOrThrow({ where: { id: o3.id }, select: { rate: true, rateBasis: true } })
  if (o3Row.rate == null) {
    await send(o3.id, 8)
    const before3p = await valueIn(panel, passStore.id, 'A')
    const r3 = await receive([{ orderLineId: o3.lines[0].id, receivedQty: 8, warehouseId: passStore.id }])
    const ch3 = await chargesOf(o3.id)
    check('rate missing: the good pieces make a charge with no rate and no value in stock', okay(r3) && ch3.length === 1 && ch3[0].rate == null && Number(ch3[0].valueAdded) === 0, [r3.status, ch3.map((c) => ({ rate: c.rate, added: c.valueAdded }))])
    const blocked = await call('POST', `${ORD}/bills`, billBody([{ chargeId: ch3[0].id, qty: Number(ch3[0].qty), rate: 1 }], `ZZ-P4R-${Date.now().toString().slice(-7)}`))
    check('…billing it is blocked until a manager sets the rate', blocked.status === 409 && blocked.body?.code === 'RATE_MISSING', [blocked.status, blocked.body?.code])
    const set3 = await setRate(o3.id, 2)
    const ch3b = (await chargesOf(o3.id))[0]
    const after3 = await valueIn(panel, passStore.id, 'A')
    const expected = money(Number(ch3b.qty) * 2)
    const material3 = money(8 * Number((await lineOfReceipt(r3.body.data.receipts[0].id)).valuePerUnit))
    // TDS catch-up (owner, 12 Dec): a section whose yearly limit this bill crosses — its TDS also covers the year's earlier bills without.
    const fy = new Date().getMonth() >= 3 ? new Date(new Date().getFullYear(), 3, 1) : new Date(new Date().getFullYear() - 1, 3, 1)
    const yearBefore = Number((await prisma.purchaseInvoice.aggregate({ where: { supplierId: A.supplier.id, status: { not: 'CANCELLED' }, billDate: { gte: fy } }, _sum: { taxableAmount: true } }))._sum.taxableAmount ?? 0)
    const untaxed = Number((await prisma.purchaseInvoice.aggregate({ where: { supplierId: A.supplier.id, status: { not: 'CANCELLED' }, billDate: { gte: fy }, tdsAmount: 0 }, _sum: { taxableAmount: true } }))._sum.taxableAmount ?? 0)
    const companyId = (await prisma.company.findFirstOrThrow({ select: { id: true } })).id
    const section = await prisma.tdsSection.create({
      data: { companyId, section: '194C', label: `ZZTEST JW contractor ${Date.now().toString().slice(-6)}`, rate: 1, isActive: true, rates: { create: { effectiveFrom: fy, rate: 1, singleLimit: 10_000_000, yearlyLimit: Math.ceil(yearBefore) } } },
    })
    const tdsBefore = await prisma.supplier.findUniqueOrThrow({ where: { id: A.supplier.id }, select: { tdsSectionId: true } })
    const pendingOf = async () => Number((await prisma.pendingTds.aggregate({ where: { supplierId: A.supplier.id }, _sum: { amount: true } }))._sum.amount ?? 0)
    const pendingAtStart = await pendingOf()
    await prisma.supplier.update({ where: { id: A.supplier.id }, data: { tdsSectionId: section.id } })
    const tdsBill = await call('POST', `${ORD}/bills`, billBody([{ chargeId: ch3b.id, qty: Number(ch3b.qty), rate: 2 }], `ZZ-P4T-${Date.now().toString().slice(-7)}`))
    const tb = okay(tdsBill) ? await prisma.purchaseInvoice.findUniqueOrThrow({ where: { id: tdsBill.body.data.id }, select: { tdsAmount: true, notes: true, taxableAmount: true, cgst: true, sgst: true, igst: true } }) : null
    const own = Math.round(Number(tb?.taxableAmount ?? 0) * 0.01)
    const catchUp = Math.round(untaxed * 0.01)
    // A bill carries no more TDS than it is for (with the pending it may also take): the rest of the catch-up is pending TDS on the job worker.
    const payableTb = Math.floor(Number(tb?.taxableAmount ?? 0) + Number(tb?.cgst ?? 0) + Number(tb?.sgst ?? 0) + Number(tb?.igst ?? 0))
    const carried = Math.min(own + catchUp, payableTb)
    check(
      `TDS catch-up: the bill takes the year past the limit — TDS ₹${own} on it + catch-up on this year's earlier bills without (₹${untaxed}, ₹${catchUp}), as much as the bill can carry (₹${carried}), the rest named; shown on the bill`,
      !!tb && Number(tb.tdsAmount) === carried && catchUp > 0 && /catch-up/.test(tb.notes ?? '') && (carried === own + catchUp || /pending TDS/.test(tb.notes ?? '')),
      tb ? { tds: tb.tdsAmount, notes: tb.notes, said: tdsBill.body?.message } : [tdsBill.status, tdsBill.body?.code, tdsBill.body?.message],
    )
    const leftOver = own + catchUp - carried
    const pendingNow = await pendingOf()
    const register = await prisma.$transaction((tx) => tdsPendingRegister.run({ prisma, tx, params: {}, rowCap: 100_000 }))
    const onRegister = register.rows.find((r: any) => r.supplier === 'ZZTEST JW Unit A')
    check(
      `…what it could not carry (₹${leftOver}) is pending TDS on the job worker, listed on the TDS register's Pending tab`,
      leftOver > 0 && Math.abs(pendingNow - pendingAtStart - leftOver) <= 0.01 && !!onRegister && Math.abs(Number(onRegister.pending) - pendingNow) <= 0.01,
      { pendingAtStart, pendingNow, leftOver, onRegister },
    )
    await prisma.supplier.update({ where: { id: A.supplier.id }, data: { tdsSectionId: tdsBefore.tdsSectionId } })
    await prisma.tdsSection.update({ where: { id: section.id }, data: { isActive: false } })
    check(`…set at ₹2: the charge takes it (₹${expected}), and its value goes into the 8 still in stock`, okay(set3) && Number(ch3b.amount) === expected && Number(ch3b.valueAdded) === expected && Math.abs(money(after3.value - before3p.value - material3) - expected) <= 0.01, { amount: ch3b.amount, added: ch3b.valueAdded, stockUp: money(after3.value - before3p.value), material3 })
  } else {
    check('rate missing: (skipped — the washing process found a rate on this demo)', true, o3Row.rate)
  }

  // ── Above the write-off limit: "Write off large job work losses", by name (owner, 12 Dec) ──
  const permRow = async (module: string, action: string) => prisma.permission.upsert({ where: { module_action: { module, action } }, create: { module, action }, update: {} })
  const role = (await prisma.role.findFirst({ where: { name: 'ZZTEST JW Stock Approver' } })) ?? (await prisma.role.create({ data: { name: 'ZZTEST JW Stock Approver', description: 'ZZTEST: approves stock, no large write-offs' } }))
  for (const action of ['view', 'create', 'edit', 'approve']) {
    const perm = await permRow('inventory', action)
    await prisma.rolePermission.upsert({ where: { roleId_permissionId: { roleId: role.id, permissionId: perm.id } }, create: { roleId: role.id, permissionId: perm.id }, update: {} })
  }
  const named = await permRow('inventory.job-work-write-off', 'approve')
  await prisma.rolePermission.deleteMany({ where: { roleId: role.id, permissionId: named.id } })
  const stockLogin = { email: 'zztest.jw.stockapprover@example.com', pw: 'ZZtest#Stock1' }
  let stockToken = await (async () => {
    const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: stockLogin.email, password: stockLogin.pw }) })
    return ((await r.json().catch(() => null)) as any)?.accessToken ?? null
  })()
  if (!stockToken) {
    const existing = await prisma.user.findFirst({ where: { email: stockLogin.email } })
    if (existing) await call('POST', `/settings/users/${existing.id}/reset-password`, { password: stockLogin.pw })
    else await call('POST', '/settings/users', { name: 'ZZTEST JW Stock Approver', email: stockLogin.email, password: stockLogin.pw, roleId: role.id })
    const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: stockLogin.email, password: stockLogin.pw }) })
    stockToken = ((await r.json().catch(() => null)) as any)?.accessToken ?? null
  }
  if (stockToken) {
    const stockCall = caller(stockToken)
    await setPref({ jobWorkLostLimit: 1 })
    const o5 = await order({ operationId: emb.id, lossNormPct: 0.5, inspectionRequired: true, lines: [{ inputItemId: panel, plannedQty: 2 }] })
    await setRate(o5.id, 4.5)
    const c5 = await send(o5.id, 2)
    const refusedBig = await stockCall('POST', `${JW}/${c5.id}/close`, { reason: 'ZZTEST unit lost both', lossReasonId: ourMaterial.id })
    check('above the write-off limit, someone who approves stock without "Write off large job work losses" is refused', refusedBig.status === 403 && refusedBig.body?.code === 'LOST_LIMIT', [refusedBig.status, refusedBig.body?.code])
    await prisma.rolePermission.create({ data: { roleId: role.id, permissionId: named.id } })
    // Who may do what is read again after 30 seconds (lib/access.ts); a role edited on the Roles screen clears it at once.
    await new Promise((r) => setTimeout(r, 31_000))
    const allowedBig = await stockCall('POST', `${JW}/${c5.id}/close`, { reason: 'ZZTEST unit lost both', lossReasonId: ourMaterial.id })
    check('…given it by name, the same person may write it off', okay(allowedBig), [allowedBig.status, allowedBig.body?.message])
    await prisma.rolePermission.deleteMany({ where: { roleId: role.id, permissionId: named.id } })
    await setPref({ jobWorkLostLimit: Number(prefsBefore.jobWorkLostLimit ?? 25000) })
  } else check('above the write-off limit: (the test login could not be made)', false)

  // ── Lump sum (owner, 12 Dec): charged once when nothing is out, spread into what is still in stock ──
  const o6 = await order({ operationId: wash.id, inspectionRequired: false, lines: [{ inputItemId: panel, plannedQty: 6 }] })
  await prisma.jobWorkOrder.update({ where: { id: o6.id }, data: { rateBasis: 'LUMP_SUM' } })
  await setRate(o6.id, 100)
  await send(o6.id, 6)
  const lumpBefore = await valueIn(panel, passStore.id, 'A')
  const r6 = await receive([{ orderLineId: o6.lines[0].id, receivedQty: 6, warehouseId: passStore.id }])
  const lumpAfter = await valueIn(panel, passStore.id, 'A')
  const ch6 = await chargesOf(o6.id)
  const lump = ch6.find((c) => c.source === 'LUMP_SUM')
  const material6 = okay(r6) ? money(6 * Number((await lineOfReceipt(r6.body.data.receipts[0].id)).valuePerUnit)) : 0
  check(
    'lump sum: nothing out, so the ₹100 is charged once — and spread into the 6 pieces still in stock',
    okay(r6) && !!lump && Number(lump.amount) === 100 && Number(lump.valueAdded) === 100 && Math.abs(money(lumpAfter.value - lumpBefore.value - material6) - 100) <= 0.01,
    { lump: lump && { amount: lump.amount, added: lump.valueAdded }, stockUp: money(lumpAfter.value - lumpBefore.value), material6 },
  )
  const lumpBillable = ((await call('GET', `${ORD}/bills/unbilled?jobWorkerId=${A.supplier.id}`)).body?.data ?? []).filter((c: any) => c.orderId === o6.id)
  check('…it is billed once, as one lump (the pieces are not billed on their own)', lumpBillable.length === 1 && lumpBillable[0].unbilled === 1 && lumpBillable[0].rate === 100, lumpBillable.map((c: any) => ({ unbilled: c.unbilled, rate: c.rate })))

  // Pending TDS (owner, 12 Dec): the job worker's next bill takes it, without anyone asking; cancelled, it is pending again.
  const pendingSum = async () => Number((await prisma.pendingTds.aggregate({ where: { supplierId: A.supplier.id }, _sum: { amount: true } }))._sum.amount ?? 0)
  const pBefore = await pendingSum()
  if (pBefore > 0 && lumpBillable.length) {
    const nextBill = await call('POST', `${ORD}/bills`, billBody([{ chargeId: lumpBillable[0].id, qty: 1, rate: 100 }], `ZZ-P4N-${Date.now().toString().slice(-7)}`))
    const nb = okay(nextBill) ? await prisma.purchaseInvoice.findUniqueOrThrow({ where: { id: nextBill.body.data.id }, select: { id: true, tdsAmount: true, notes: true, totalAmount: true } }) : null
    const pAfter = await pendingSum()
    const took = Math.round((pBefore - pAfter) * 100) / 100
    check(
      `pending TDS: the job worker's next bill takes it by itself — ₹${took} of ₹${pBefore} (as much as the bill can carry), written on the bill`,
      !!nb && took > 0 && Math.abs(Number(nb.tdsAmount) - took) <= 0.01 && took <= Math.floor(Number(nb.totalAmount)) && /pending from earlier bills/.test(nb.notes ?? ''),
      nb ? { tds: nb.tdsAmount, took, pBefore, pAfter, notes: nb.notes } : [nextBill.status, nextBill.body?.message],
    )
    if (nb) {
      const undo = await call('PATCH', `/purchase/bills/${nb.id}/cancel`, { reason: 'ZZTEST pending TDS check' })
      check('…that bill cancelled, the TDS it took is pending again', okay(undo) && Math.abs((await pendingSum()) - pBefore) <= 0.01, [undo.status, undo.body?.message, await pendingSum(), pBefore])
    }
  } else check('pending TDS: (nothing pending on the job worker to take)', false, pBefore)
  // …or a payment that leaves room on its bill: ₹100 paid on the S1 bill takes it from what is still unpaid there.
  const pPay = await pendingSum()
  if (pPay > 0 && bill) {
    const pay = await call('POST', '/purchase/payments', { billId: bill.id, amount: 100, mode: 'CASH', notes: 'ZZTEST pending TDS on a payment' })
    const pr = okay(pay) ? await prisma.supplierPayment.findFirst({ where: { invoiceId: bill.id }, orderBy: { createdAt: 'desc' }, select: { id: true, tdsAmount: true } }) : null
    const takenPay = Math.round((pPay - (await pendingSum())) * 100) / 100
    check(`pending TDS: a part payment takes it too — ₹${takenPay} withheld on it`, !!pr && takenPay > 0 && Math.abs(Number(pr.tdsAmount) - takenPay) <= 0.01, pr ? { tds: pr.tdsAmount, takenPay } : [pay.status, pay.body?.message])
    if (pr) {
      const back = await call('POST', `/purchase/payments/${pr.id}/reverse`, { reason: 'ZZTEST pending TDS check' })
      check('…the payment reversed, it is pending again', okay(back) && Math.abs((await pendingSum()) - pPay) <= 0.01, [back.status, back.body?.message])
    }
  }

  // Put back what this section changed.
  await prisma.supplier.update({ where: { id: A.supplier.id }, data: supplierBefore })
  await setPref({ jobWorkDebitNoteGstPct: String(prefsBefore.jobWorkDebitNoteGstPct ?? ''), jobWorkChargesHeadId: String(prefsBefore.jobWorkChargesHeadId ?? ''), jobWorkRecoveryLedgerId: String(prefsBefore.jobWorkRecoveryLedgerId ?? '') })
}

type Call = ReturnType<typeof caller>
type Unit = Awaited<ReturnType<typeof unit>>

/** Phase 1: job workers and their stores, the processes, the rate card, and the order from draft to cancelled. */
async function phaseOne(ctx: { call: Call; approverCall: Call; clerkCall: Call; A: Unit; B: Unit; fabric: { itemId: string; warehouseId: string }; firstChallan: string }) {
  const { call, approverCall, clerkCall, A, B, fabric } = ctx
  const stamp = Date.now().toString().slice(-6)

  // ── Masters ───────────────────────────────────────────────────────────────
  console.log('\nMasters — job workers, their stores (D5), the processes')
  for (const u of [A, B]) {
    const r = await call('PATCH', `/masters/suppliers/${u.supplier.id}`, { isJobWorker: true })
    check(`${u.supplier.name} is switched on as a job worker`, okay(r) && r.body?.data?.isJobWorker === true, [r.status, r.body?.message])
  }
  const plain =
    (await prisma.supplier.findFirst({ where: { name: 'ZZTEST Plain Supplier' } })) ??
    (await prisma.supplier.create({ data: { code: 'ZZPLAIN', name: 'ZZTEST Plain Supplier', category: 'OTHER', state: 'Maharashtra', stateCode: '27' } }))
  if (plain.isJobWorker) await call('PATCH', `/masters/suppliers/${plain.id}`, { isJobWorker: false })

  const bindA = await call('PATCH', `/masters/warehouses/${A.store.id}`, { jobWorkerId: A.supplier.id })
  check("D5: Unit A's floor store is tied to Unit A", okay(bindA) && bindA.body?.data?.jobWorkerId === A.supplier.id && bindA.body?.data?.kind === 'JOB_WORK', [bindA.status, bindA.body?.message])
  const unbound = await call('POST', '/masters/warehouses', { name: `ZZTEST Unbound ${stamp}`, kind: 'JOB_WORK' })
  check('D5: a job work store has to name its job worker', unbound.status === 400 && unbound.body?.code === 'JOB_WORKER_REQUIRED', [unbound.status, unbound.body?.code])
  const generalTied = await call('POST', '/masters/warehouses', { name: `ZZTEST General ${stamp}`, kind: 'GENERAL', jobWorkerId: A.supplier.id })
  check('D5: only a job work store names a job worker', generalTied.status === 400 && generalTied.body?.code === 'NOT_JOB_WORK_STORE', [generalTied.status, generalTied.body?.code])
  const plainStore = await call('POST', '/masters/warehouses', { name: `ZZTEST Plain ${stamp}`, kind: 'JOB_WORK', jobWorkerId: plain.id })
  check('D5: a store cannot stand for a supplier who is not a job worker', plainStore.status === 400 && plainStore.body?.code === 'NOT_JOB_WORKER', [plainStore.status, plainStore.body?.code])
  const hadStore = await prisma.warehouse.count({ where: { jobWorkerId: B.supplier.id, isActive: true } })
  const makeB = await call('POST', `/masters/suppliers/${B.supplier.id}/job-work-store`, { distanceKm: 12 })
  if (!hadStore) {
    check('Create store for Unit B: a job work store tied to it, with its distance', makeB.status === 201 && makeB.body?.data?.kind === 'JOB_WORK' && makeB.body?.data?.jobWorkerId === B.supplier.id && Number(makeB.body?.data?.distanceKm) === 12, [makeB.status, makeB.body?.message])
  }
  const againB = await call('POST', `/masters/suppliers/${B.supplier.id}/job-work-store`, {})
  check('…and not a second one', againB.status === 409 && againB.body?.code === 'HAS_STORE', [againB.status, againB.body?.code])
  const plainMake = await call('POST', `/masters/suppliers/${plain.id}/job-work-store`, {})
  check('…nor one for a supplier who is not a job worker', plainMake.status === 400 && plainMake.body?.code === 'NOT_JOB_WORKER', [plainMake.status, plainMake.body?.code])

  const dept = (await prisma.department.findFirst({ where: { name: { contains: 'Embroider', mode: 'insensitive' } } })) ?? (await prisma.department.findFirstOrThrow())
  const process = async (code: string, body: Record<string, unknown>) => {
    const existing = await prisma.operation.findUnique({ where: { code } })
    const r = existing ? await call('PATCH', `/masters/operations/${existing.id}`, body) : await call('POST', '/masters/operations', { code, departmentId: dept.id, ...body })
    if (!okay(r)) throw new Error(`Could not set up the process ${code}: ${r.status} ${r.body?.message}`)
    return r.body.data as { id: string; [k: string]: any }
  }
  const emb = await process('ZZJWEMB', {
    name: 'ZZTEST Embroidery', jobWorkRate: 3, defaultExecution: 'OUTSOURCED', jobWorkMode: 'SAME_ITEM', defaultRateBasis: 'PER_PIECE',
    defaultLossNormPct: null, inspectionRequired: true, inspectionChecks: ['Position', 'Colour'], jobWorkSac: '998821', isActive: true,
  })
  check('a process keeps its job work defaults (basis, inspection and its checks, SAC)', emb.inspectionRequired === true && emb.inspectionChecks?.join() === 'Position,Colour' && emb.jobWorkSac === '998821' && emb.defaultRateBasis === 'PER_PIECE', emb)
  const wash = await process('ZZJWWSH', { name: 'ZZTEST Washing', jobWorkRate: null, defaultRateBasis: 'PER_KG', defaultLossNormPct: null, inspectionRequired: false, jobWorkMode: 'SAME_ITEM', isActive: true })
  const cut = await process('ZZJWCUT', { name: 'ZZTEST Cutting Out', jobWorkRate: 2, defaultRateBasis: 'PER_PIECE', jobWorkMode: 'CONVERTS', inspectionRequired: true, isActive: true })
  const badHead = await call('PATCH', `/masters/operations/${emb.id}`, { jobWorkExpenseItemId: fabric.itemId })
  check("a process's own expense head must be an expense head", badHead.status === 400 && badHead.body?.code === 'NOT_EXPENSE_HEAD', [badHead.status, badHead.body?.code])

  // ── The rate card ─────────────────────────────────────────────────────────
  console.log('\nThe rate card')
  // Earlier runs' lines are switched off (through the API), so this run's are the only ones in force.
  for (const old of await prisma.jobWorkRate.findMany({ where: { operationId: { in: [emb.id, wash.id, cut.id] }, isActive: true }, select: { id: true } })) {
    await call('DELETE', `/masters/job-work-rates/${old.id}`)
  }
  const from = '2026-04-01'
  const anyLine = await call('POST', '/masters/job-work-rates', { operationId: emb.id, basis: 'PER_PIECE', rate: 4, effectiveFrom: from })
  const aLine = await call('POST', '/masters/job-work-rates', { operationId: emb.id, jobWorkerId: A.supplier.id, basis: 'PER_PIECE', rate: 4.5, lossNormPct: 0.5, turnaroundDays: 7, effectiveFrom: from })
  check('rate card lines made: any job worker ₹4.00, Unit A ₹4.50 (0.5% loss, 7 days)', anyLine.status === 201 && aLine.status === 201, [anyLine.status, anyLine.body?.message, aLine.status, aLine.body?.message])
  const overlap = await call('POST', '/masters/job-work-rates', { operationId: emb.id, jobWorkerId: A.supplier.id, basis: 'PER_PIECE', rate: 6, effectiveFrom: '2026-06-01' })
  check('a second Unit A line in force on the same days is refused', overlap.status === 409 && overlap.body?.code === 'RATE_OVERLAP', [overlap.status, overlap.body?.message])
  const both = await call('POST', '/masters/job-work-rates', { operationId: emb.id, styleId: 'zz-style', itemCategoryId: 'zz-category', basis: 'PER_PIECE', rate: 4, effectiveFrom: from })
  check('a line is for a style or a category, not both', both.status === 400, [both.status, both.body?.message])
  const plainRate = await call('POST', '/masters/job-work-rates', { operationId: emb.id, jobWorkerId: plain.id, basis: 'PER_PIECE', rate: 4, effectiveFrom: from })
  check('a rate for a supplier who is not a job worker is refused', plainRate.status === 400 && plainRate.body?.code === 'NOT_JOB_WORKER', [plainRate.status, plainRate.body?.code])

  // Who does which process: the pickers on Send out and the floor's Send on list these first.
  const pairs = await call('GET', '/inventory/job-work/orders/worker-processes')
  const embPairs = ((pairs.body?.data ?? []) as Array<{ jobWorkerId: string; operationId: string; rate: number | null; basis: string | null; varies: boolean }>).filter((p) => p.operationId === emb.id)
  const aPair = embPairs.find((p) => p.jobWorkerId === A.supplier.id)
  check("who does which process: Unit A does ZZTEST Embroidery, at its card's ₹4.50 a piece", okay(pairs) && aPair?.rate === 4.5 && aPair?.basis === 'PER_PIECE' && aPair?.varies === false, [pairs.status, aPair])
  check('…the line for any job worker names nobody, so Unit B is not listed for it', embPairs.length === 1 && !embPairs.some((p) => p.jobWorkerId === B.supplier.id), embPairs)
  const clerkPairs = await clerkCall('GET', '/inventory/job-work/orders/worker-processes')
  const clerkA = (clerkPairs.body?.data ?? []).find((p: { jobWorkerId: string; operationId: string }) => p.jobWorkerId === A.supplier.id && p.operationId === emb.id)
  check('…a clerk with no purchase access sees who does it, but no rate', okay(clerkPairs) && !!clerkA && clerkA.rate === null, [clerkPairs.status, clerkA])

  // ── The order ─────────────────────────────────────────────────────────────
  console.log('\nJob work orders — R1 to R7')
  const ORD = '/inventory/job-work/orders'
  const line = (over: Record<string, unknown> = {}) => ({ inputItemId: fabric.itemId, plannedQty: 100, ...over })

  const o1 = await call('POST', ORD, { jobWorkerId: A.supplier.id, operationId: emb.id, lines: [line()] })
  const d1 = o1.body?.data
  check('Save draft: a draft with its own JWO number', o1.status === 201 && d1?.status === 'DRAFT' && /^JWO-\d{4}-\d{4}$/.test(d1?.orderNumber ?? ''), [o1.status, o1.body?.message])
  if (!d1) return
  check("R2: the rate comes from the rate card (Unit A's line), with where it came from", d1.rate === 4.5 && d1.rateBasis === 'PER_PIECE' && d1.rateSource === 'Rate card: ZZTEST Embroidery · ZZTEST JW Unit A · ₹4.50 a piece', [d1.rate, d1.rateSource])
  check('R4: the loss norm comes from the rate card, inspection from the process', d1.lossNormPct === 0.5 && d1.inspectionRequired === true, [d1.lossNormPct, d1.inspectionRequired])
  const dueIn = d1.expectedBy ? new Date(d1.expectedBy).getTime() - Date.now() : 0
  check("due back = today + the rate card's 7 days", Math.abs(dueIn - 7 * 86_400_000) < 3_600_000, d1.expectedBy)
  check('R5: on the same item, what comes back is what goes out: 100 for 100', d1.mode === 'SAME_ITEM' && d1.lines?.[0]?.outputItem?.id === fabric.itemId && d1.lines?.[0]?.expectedOutputQty === 100, d1.lines?.[0])

  const cardEdit = await call('PATCH', `/masters/job-work-rates/${aLine.body?.data?.id}`, { rate: 5 })
  const d1Again = (await call('GET', `${ORD}/${d1.id}`)).body?.data
  check('R2: editing the rate card later never changes an order already made', okay(cardEdit) && d1Again?.rate === 4.5, [cardEdit.status, cardEdit.body?.message, d1Again?.rate])
  const o2 = await call('POST', ORD, { jobWorkerId: B.supplier.id, operationId: emb.id, lines: [line()] })
  check('R2: Unit B has no line of its own, so it takes the line for any job worker', o2.status === 201 && o2.body?.data?.rate === 4 && o2.body?.data?.rateSource === 'Rate card: ZZTEST Embroidery · ₹4.00 a piece', [o2.status, o2.body?.data?.rate, o2.body?.data?.rateSource])
  const notWorker = await call('POST', ORD, { jobWorkerId: plain.id, operationId: emb.id, lines: [line()] })
  check('an order goes only to a job worker', notWorker.status === 400 && notWorker.body?.code === 'NOT_JOB_WORKER', [notWorker.status, notWorker.body?.code])
  const o4 = await call('POST', ORD, { jobWorkerId: A.supplier.id, operationId: wash.id, lines: [line()] })
  check('no rate anywhere: the order is made and flagged "set the rate before billing"', o4.status === 201 && o4.body?.data?.rate === null && o4.body?.data?.needsRate === true && /No rate was found/.test(o4.body?.message ?? ''), [o4.status, o4.body?.message])
  check("…with the setting's 1% loss norm and no inspection, as its process says", o4.body?.data?.lossNormPct === 1 && o4.body?.data?.inspectionRequired === false, [o4.body?.data?.lossNormPct, o4.body?.data?.inspectionRequired])

  const rel = await call('POST', `${ORD}/${d1.id}/release`, {})
  check('R6: Release — draft → released', okay(rel) && rel.body?.data?.status === 'RELEASED' && !!rel.body?.data?.releasedAt, [rel.status, rel.body?.message])
  const relAgain = await call('POST', `${ORD}/${d1.id}/release`, {})
  check('…not twice', relAgain.status === 409 && relAgain.body?.code === 'NOT_DRAFT', [relAgain.status, relAgain.body?.code])
  const editReleased = await call('PATCH', `${ORD}/${d1.id}`, { jobWorkerId: A.supplier.id, operationId: emb.id, lines: [line({ plannedQty: 90 })] })
  check('a released order is amended, not edited as a draft', editReleased.status === 409 && editReleased.body?.code === 'NOT_DRAFT', [editReleased.status, editReleased.body?.code])

  const up = await call('POST', `${ORD}/${d1.id}/amend`, { lines: [{ id: d1.lines[0].id, plannedQty: 120 }], expectedBy: '2027-01-15' })
  check('R3: amended — the quantity goes up and the due date moves', okay(up) && up.body?.data?.lines?.[0]?.plannedQty === 120 && up.body?.data?.lines?.[0]?.expectedOutputQty === 120 && String(up.body?.data?.expectedBy).startsWith('2027-01-15'), [up.status, up.body?.message])
  const down = await call('POST', `${ORD}/${d1.id}/amend`, { lines: [{ id: d1.lines[0].id, plannedQty: 80 }] })
  check('R3: …and down, while nothing has gone out on it', okay(down) && down.body?.data?.lines?.[0]?.plannedQty === 80, [down.status, down.body?.message])
  const fixedNorm = await call('POST', `${ORD}/${d1.id}/amend`, { lossNormPct: 2 })
  check('R4: the loss norm is fixed once released', fixedNorm.status === 409 && fixedNorm.body?.code === 'FIXED_ON_RELEASE', [fixedNorm.status, fixedNorm.body?.code])
  const draftNorm = await call('POST', `${ORD}/${o2.body?.data?.id}/amend`, { lossNormPct: 2, inspectionRequired: false })
  check('R4: …and can be changed on a draft', okay(draftNorm) && draftNorm.body?.data?.lossNormPct === 2 && draftNorm.body?.data?.inspectionRequired === false, [draftNorm.status, draftNorm.body?.message])

  const clerkRate = await clerkCall('POST', `${ORD}/${d1.id}/amend`, { rate: 5.25, rateReason: 'ZZTEST new agreement' })
  check('R3: a clerk cannot change the rate', clerkRate.status === 403 && clerkRate.body?.code === 'RATE_NEEDS_APPROVAL', [clerkRate.status, clerkRate.body?.code])
  const ownRate = await call('POST', `${ORD}/${d1.id}/amend`, { rate: 5.25, rateReason: 'ZZTEST new agreement' })
  check('R3: nor the person who made the order, even one who may approve', ownRate.status === 403 && ownRate.body?.code === 'SAME_PERSON', [ownRate.status, ownRate.body?.code])
  const noReason = await approverCall('POST', `${ORD}/${d1.id}/amend`, { rate: 5.25 })
  check('R3: a rate change needs a reason', noReason.status === 400 && noReason.body?.code === 'REASON_REQUIRED', [noReason.status, noReason.body?.code])
  const newRate = await approverCall('POST', `${ORD}/${d1.id}/amend`, { rate: 5.25, rateReason: 'ZZTEST new agreement' })
  check(
    'R3: someone else who may approve purchases changes it; the order says who, when, from what and why',
    okay(newRate) && newRate.body?.data?.rate === 5.25 && /^Changed by ZZTEST JW Approver on .+: ₹5\.25 a piece \(was ₹4\.50 a piece\)\. ZZTEST new agreement$/.test(newRate.body?.data?.rateSource ?? ''),
    [newRate.status, newRate.body?.message, newRate.body?.data?.rateSource],
  )
  const clerkSees = await clerkCall('GET', `${ORD}/${d1.id}`)
  check('money: a clerk with no purchase access gets no rate (null, never zero)', okay(clerkSees) && clerkSees.body?.data?.rate === null && clerkSees.body?.data?.rateSource === null && clerkSees.body?.data?.needsRate === false, clerkSees.body?.data && [clerkSees.body.data.rate, clerkSees.body.data.rateSource])

  const noWhy = await call('POST', `${ORD}/${d1.id}/cancel`, {})
  check('R7: cancelling needs a reason', noWhy.status === 400, noWhy.status)
  const cancel1 = await call('POST', `${ORD}/${d1.id}/cancel`, { reason: 'ZZTEST not needed after all' })
  check('R7: a released order nothing has gone out on is cancelled, with its reason', okay(cancel1) && cancel1.body?.data?.status === 'CANCELLED' && cancel1.body?.data?.cancelReason === 'ZZTEST not needed after all', [cancel1.status, cancel1.body?.message])
  const cancelTwice = await call('POST', `${ORD}/${d1.id}/cancel`, { reason: 'ZZTEST again' })
  check('…not twice', cancelTwice.status === 409 && cancelTwice.body?.code === 'ALREADY_CANCELLED', [cancelTwice.status, cancelTwice.body?.code])
  const amendCancelled = await call('POST', `${ORD}/${d1.id}/amend`, { expectedBy: '2027-02-01' })
  check('…and a cancelled order is not amended', amendCancelled.status === 409 && amendCancelled.body?.code === 'NOT_AMENDABLE', [amendCancelled.status, amendCancelled.body?.code])
  const releaseCancelled = await call('POST', `${ORD}/${d1.id}/release`, {})
  check('…nor released', releaseCancelled.status === 409 && releaseCancelled.body?.code === 'NOT_DRAFT', [releaseCancelled.status, releaseCancelled.body?.code])
  const cancelDraft = await call('POST', `${ORD}/${o2.body?.data?.id}/cancel`, { reason: 'ZZTEST draft not needed' })
  check('R7: a draft is cancelled the same way', okay(cancelDraft) && cancelDraft.body?.data?.status === 'CANCELLED', [cancelDraft.status, cancelDraft.body?.message])
  const audited = await prisma.auditLog.count({ where: { entityType: 'JobWorkOrder', entityId: d1.id } })
  check('every change to the order is in the audit log (made, released, amended ×3, cancelled)', audited >= 6, audited)

  const requestId = `zz-jwo-${stamp}-${Math.random().toString(36).slice(2, 10)}`
  const quickBody = { jobWorkerId: A.supplier.id, operationId: emb.id, release: true, requestId, lines: [line({ plannedQty: 40 })] }
  const quick = await call('POST', ORD, quickBody)
  check("R1: Save and release makes the order and releases it in one step (Quick order's first half)", quick.status === 201 && quick.body?.data?.status === 'RELEASED' && quick.body?.data?.releasedBy != null, [quick.status, quick.body?.message])
  const repeat = await call('POST', ORD, quickBody)
  check('a double click saves it once: the same order back', repeat.status === 200 && repeat.body?.repeat === true && repeat.body?.data?.id === quick.body?.data?.id, [repeat.status, repeat.body?.repeat])
  await call('POST', `${ORD}/${quick.body?.data?.id}/cancel`, { reason: 'ZZTEST tidy' })

  // ── A draft looks its rate up again when what it was looked up by changes ──
  // Its own process (ZZTEST Printing), so these card lines touch no other check.
  console.log('\nA draft looks its rate up again when what it was looked up by changes')
  const RATES = '/masters/job-work-rates'
  const prt = await process('ZZJWPRT', { name: 'ZZTEST Printing', jobWorkRate: null, defaultRateBasis: 'PER_PIECE', jobWorkMode: 'SAME_ITEM', inspectionRequired: false, isActive: true })
  for (const old of await prisma.jobWorkRate.findMany({ where: { operationId: prt.id, isActive: true }, select: { id: true } })) await call('DELETE', `${RATES}/${old.id}`)
  const fabricCat = await prisma.item.findUniqueOrThrow({ where: { id: fabric.itemId }, select: { categoryId: true, category: { select: { name: true } } } })
  const otherCatItem = await prisma.item.findFirst({
    where: { name: { startsWith: 'ZZTEST' }, isActive: true, variants: { none: {} }, categoryId: { not: fabricCat.categoryId }, category: { parentId: { not: fabricCat.categoryId } } },
    select: { id: true, name: true },
  })
  if (!otherCatItem) throw new Error('A ZZTEST item in another category is needed')
  const catLine = await call('POST', RATES, { operationId: prt.id, itemCategoryId: fabricCat.categoryId, basis: 'PER_PIECE', rate: 7.25, effectiveFrom: from })
  const anyPrt = await call('POST', RATES, { operationId: prt.id, basis: 'PER_PIECE', rate: 7, effectiveFrom: from })
  check(`card for printing: ${fabricCat.category.name} ₹7.25, any goods ₹7.00`, catLine.status === 201 && anyPrt.status === 201, [catLine.status, catLine.body?.message, anyPrt.status, anyPrt.body?.message])
  const draftBody = (itemId: string, over: Record<string, unknown> = {}) => ({ jobWorkerId: B.supplier.id, operationId: prt.id, lines: [{ inputItemId: itemId, plannedQty: 100 }], ...over })
  const pd = await call('POST', ORD, draftBody(fabric.itemId))
  const pdId: string = pd.body?.data?.id
  check(`a draft for the fabric takes its category's line (₹7.25)`, pd.status === 201 && pd.body?.data?.rate === 7.25 && pd.body?.data?.rateSource === `Rate card: ZZTEST Printing · ${fabricCat.category.name} · ₹7.25 a piece`, [pd.status, pd.body?.data?.rateSource])
  await call('PATCH', `${RATES}/${catLine.body?.data?.id}`, { rate: 7.5 })
  const notesOnly = await call('PATCH', `${ORD}/${pdId}`, draftBody(fabric.itemId, { notes: 'ZZTEST notes only' }))
  check('R2: edited without touching what its rate was looked up by, it keeps ₹7.25 though the card now says ₹7.50', okay(notesOnly) && notesOnly.body?.data?.rate === 7.25, [notesOnly.status, notesOnly.body?.data?.rate])
  const toOther = await call('PATCH', `${ORD}/${pdId}`, draftBody(otherCatItem.id))
  check(
    `its item changed to ${otherCatItem.name} (another category): the rate follows the card — the line for any goods, ₹7.00`,
    okay(toOther) && toOther.body?.data?.rate === 7 && toOther.body?.data?.rateSource === 'Rate card: ZZTEST Printing · ₹7.00 a piece' && toOther.body?.data?.rateByHand === false,
    [toOther.status, toOther.body?.message, toOther.body?.data?.rateSource],
  )
  const backToFabric = await call('PATCH', `${ORD}/${pdId}`, draftBody(fabric.itemId))
  check('…and back to the fabric: its category line again, at what the card says now (₹7.50)', okay(backToFabric) && backToFabric.body?.data?.rate === 7.5, [backToFabric.status, backToFabric.body?.data?.rate])
  const byHand = await approverCall('POST', `${ORD}/${pdId}/amend`, { rate: 9, rateReason: 'ZZTEST agreed by hand' })
  const handKept = await call('PATCH', `${ORD}/${pdId}`, draftBody(otherCatItem.id))
  check('a rate set by hand stays when the item changes', okay(byHand) && okay(handKept) && handKept.body?.data?.rate === 9 && handKept.body?.data?.rateByHand === true, [byHand.status, handKept.status, handKept.body?.data?.rate])
  const handOtherWorker = await call('PATCH', `${ORD}/${pdId}`, { ...draftBody(otherCatItem.id), jobWorkerId: A.supplier.id })
  check('…and when the job worker changes', okay(handOtherWorker) && handOtherWorker.body?.data?.rate === 9, [handOtherWorker.status, handOtherWorker.body?.data?.rate])
  await call('POST', `${ORD}/${pdId}/cancel`, { reason: 'ZZTEST tidy' })

  // ── The rate card: one line in force at a time ──
  console.log('\nThe rate card: one line in force at a time, for the same process, job worker, style and category')
  const dayKey = (d: Date | string | null | undefined) => (d ? new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : null)
  const aRate = (over: Record<string, unknown>) => call('POST', RATES, { operationId: prt.id, jobWorkerId: A.supplier.id, basis: 'PER_PIECE', ...over })
  const a1 = await aRate({ rate: 8, effectiveFrom: '2026-04-01' })
  const clash = await aRate({ rate: 8.5, effectiveFrom: '2026-07-01' })
  check(
    "a second Unit A line in force on the same days is refused, offering to end the older one on 30 Jun 2026",
    a1.status === 201 && clash.status === 409 && clash.body?.code === 'RATE_OVERLAP' && dayKey(clash.body?.data?.endOn) === '2026-06-30' && clash.body?.data?.clashIds?.includes(a1.body?.data?.id) && /End it on 30 Jun 2026/.test(clash.body?.message ?? ''),
    [a1.status, clash.status, clash.body?.message, clash.body?.data],
  )
  const ended = await aRate({ rate: 8.5, effectiveFrom: '2026-07-01', endPrevious: true })
  const a1After = await prisma.jobWorkRate.findUnique({ where: { id: a1.body?.data?.id }, select: { effectiveTo: true, isActive: true } })
  check('asked to, it ends the older line on 30 Jun 2026 and saves the new one', ended.status === 201 && dayKey(a1After?.effectiveTo) === '2026-06-30' && a1After?.isActive === true, [ended.status, ended.body?.message, a1After])
  const sameDay = await aRate({ rate: 9, effectiveFrom: '2026-07-01', endPrevious: true })
  check('a line starting the same day cannot be ended the day before: refused', sameDay.status === 409 && sameDay.body?.code === 'CANNOT_END_PREVIOUS', [sameDay.status, sameDay.body?.code])
  const before31 = await aRate({ rate: 9, effectiveFrom: '2026-05-01', effectiveTo: '2026-06-15' })
  check('a line inside an older one is refused too', before31.status === 409 && before31.body?.code === 'RATE_OVERLAP', [before31.status, before31.body?.code])
  await call('DELETE', `${RATES}/${a1.body?.data?.id}`)
  const reopen = await call('PATCH', `${RATES}/${a1.body?.data?.id}`, { isActive: true, effectiveTo: null })
  check('an old line switched back on over a newer one is refused', reopen.status === 409 && reopen.body?.code === 'RATE_OVERLAP', [reopen.status, reopen.body?.code])
  const b1 = await call('POST', RATES, { operationId: prt.id, jobWorkerId: B.supplier.id, basis: 'PER_PIECE', rate: 6, effectiveFrom: '2026-04-01', effectiveTo: '2026-05-31' })
  const b2 = await call('POST', RATES, { operationId: prt.id, jobWorkerId: B.supplier.id, basis: 'PER_PIECE', rate: 6.5, effectiveFrom: '2026-06-01' })
  check('a line starting the day after another ends is fine', b1.status === 201 && b2.status === 201, [b1.status, b2.status, b2.body?.message])
  const moved = await call('PATCH', `${RATES}/${b2.body?.data?.id}`, { effectiveFrom: '2026-05-15' })
  check("…but moving its start into the other's days is refused", moved.status === 409 && moved.body?.code === 'RATE_OVERLAP', [moved.status, moved.body?.code])

  // ── The database keeps the order rules itself ──
  console.log('\nThe database keeps the order rules itself')
  const me = await prisma.user.findFirstOrThrow({ where: { email: globalThis.process.env.E2E_EMAIL }, select: { id: true } })
  const refusedBy = async (data: Prisma.JobWorkOrderUncheckedCreateInput) => {
    try {
      const made = await prisma.jobWorkOrder.create({ data, select: { id: true } })
      await prisma.jobWorkOrder.delete({ where: { id: made.id } })
      return null
    } catch (e: any) {
      return String(e?.message ?? e)
    }
  }
  const noProcess = await refusedBy({ orderNumber: `ZZCHK-S-${stamp}`, source: 'STORE', vendorId: A.supplier.id, createdById: me.id })
  check('a store order with no process is refused by the database', /job_work_orders_store_has_process/.test(noProcess ?? ''), noProcess?.slice(0, 200))
  const noMoStep = await refusedBy({ orderNumber: `ZZCHK-F-${stamp}`, source: 'FLOOR', vendorId: A.supplier.id, createdById: me.id, operationId: emb.id })
  check('a floor order with no MO or step is refused by the database', /job_work_orders_floor_has_mo_and_step/.test(noMoStep ?? ''), noMoStep?.slice(0, 200))

  // ── Converting: fabric in, something else back ──
  const other = await prisma.item.findFirst({ where: { name: { startsWith: 'ZZTEST Pack Fabric' }, isActive: true, id: { not: fabric.itemId }, variants: { none: {} } }, select: { id: true } })
  if (!other) throw new Error('A second ZZTEST Pack Fabric item is needed for the converting checks')
  const noYield = await call('POST', ORD, { jobWorkerId: A.supplier.id, operationId: cut.id, lines: [line({ outputItemId: other.id })] })
  check('R5: converting with no MO, the yield has to be typed', noYield.status === 400 && noYield.body?.code === 'NO_YIELD', [noYield.status, noYield.body?.code])
  const typed = await call('POST', ORD, { jobWorkerId: A.supplier.id, operationId: cut.id, lines: [line({ outputItemId: other.id, yieldPerInput: 0.625 })] })
  check('R5: typed — 100 in at 0.625 is 62.5 expected back', typed.status === 201 && typed.body?.data?.mode === 'CONVERTS' && typed.body?.data?.lines?.[0]?.expectedOutputQty === 62.5 && typed.body?.data?.lines?.[0]?.outputItem?.id === other.id, [typed.status, typed.body?.message])
  if (typed.body?.data?.id) await call('POST', `${ORD}/${typed.body.data.id}/cancel`, { reason: 'ZZTEST tidy' })

  // For the check's own ZZTEST customer's direct job-work MO (no sales order):
  // the yield from its BOM, their fabric only.
  const own = await makeJobWorkMo(call)
  // The fabric its BOM uses: the MO line's own BOM, else the style's approved one — as the order reads it.
  const bomLines = { lines: { where: { componentItem: { type: 'RAW_MATERIAL', uom: { symbol: { in: ['mtr', 'm', 'MTR', 'Mtr'] } } }, effectiveQty: { gt: 0 } }, orderBy: { effectiveQty: 'desc' }, select: { componentItemId: true, effectiveQty: true } } } as const
  const moLine = await prisma.mOLine.findFirst({ where: { moId: own.mo.id }, select: { styleId: true, color: true, bom: { select: bomLines } } })
  const bom = moLine?.bom ?? (moLine ? await prisma.bOM.findFirst({ where: { styleId: moLine.styleId, status: 'APPROVED', OR: [{ color: moLine.color }, { colors: { has: moLine.color } }, { color: null }] }, select: bomLines }) : null)
  const fabCot = bom?.lines?.[0] ? { id: bom.lines[0].componentItemId } : null
  const perPiece = Number(bom?.lines?.[0]?.effectiveQty ?? 0)
  if (fabCot && perPiece > 0) {
    const fromBom = await call('POST', ORD, {
      jobWorkerId: A.supplier.id,
      operationId: cut.id,
      moId: own.mo.id,
      lines: [{ inputItemId: fabCot.id, ownership: 'CUSTOMER_OWNED', ownerCustomerId: own.customer.id, plannedQty: 32, outputItemId: other.id }],
    })
    const yieldWanted = Math.round((1 / perPiece) * 1e6) / 1e6
    check(
      `R5: for the direct job-work MO ${own.mo.moNumber}, the customer's fabric goes out and the yield comes from its BOM (${perPiece} a piece → ${yieldWanted} pieces a unit)`,
      fromBom.status === 201 && fromBom.body?.data?.lines?.[0]?.yieldPerInput === yieldWanted && fromBom.body?.data?.lines?.[0]?.expectedOutputQty === Math.round(32 * yieldWanted * 1000) / 1000 && fromBom.body?.data?.mo?.moNumber === own.mo.moNumber && fromBom.body?.data?.so === null,
      [fromBom.status, fromBom.body?.message, fromBom.body?.data?.lines?.[0]],
    )
    // The sales-order path still works: a job-work sales order and the MO raised from it.
    const viaSo = await makeJobWorkMo(call, { via: 'SALES_ORDER' })
    const soOrder = await call('POST', ORD, {
      jobWorkerId: A.supplier.id,
      operationId: cut.id,
      moId: viaSo.mo.id,
      lines: [{ inputItemId: fabCot.id, ownership: 'CUSTOMER_OWNED', ownerCustomerId: viaSo.customer.id, plannedQty: 32, outputItemId: other.id, yieldPerInput: 0.5 }],
    })
    check(
      `…and through a job-work sales order (${viaSo.mo.so?.soNumber} → ${viaSo.mo.moNumber}) the same way, the order naming both`,
      soOrder.status === 201 && soOrder.body?.data?.so?.soNumber === viaSo.mo.so?.soNumber && soOrder.body?.data?.mo?.moNumber === viaSo.mo.moNumber,
      [soOrder.status, soOrder.body?.message],
    )
    if (soOrder.body?.data?.id) await call('POST', `${ORD}/${soOrder.body.data.id}/cancel`, { reason: 'ZZTEST tidy' })
    const stranger = await prisma.customer.findFirst({ where: { id: { not: own.customer.id }, name: { startsWith: 'ZZTEST' } }, select: { id: true } })
    if (stranger) {
      const wrongOwner = await call('POST', ORD, {
        jobWorkerId: A.supplier.id,
        operationId: cut.id,
        moId: own.mo.id,
        lines: [{ inputItemId: fabCot.id, ownership: 'CUSTOMER_OWNED', ownerCustomerId: stranger.id, plannedQty: 32, outputItemId: other.id, yieldPerInput: 0.5 }],
      })
      check("another customer's material cannot go out for this customer's order", wrongOwner.status === 400 && wrongOwner.body?.code === 'WRONG_OWNER', [wrongOwner.status, wrongOwner.body?.code])
    }
    if (fromBom.body?.data?.id) await call('POST', `${ORD}/${fromBom.body.data.id}/cancel`, { reason: 'ZZTEST tidy' })
  } else {
    check(`the BOM behind ${own.mo.moNumber} names a fabric, for the BOM yield check`, false, { fabric: !!fabCot, perPiece })
  }

  // ── The floor's orders stay the floor's ──
  console.log("\nThe floor's orders and Job Work Out's stay apart")
  const floor = await prisma.jobWorkOrder.findFirst({ where: { source: 'FLOOR' }, select: { id: true, orderNumber: true } })
  if (floor) {
    const floorCancel = await call('POST', `${ORD}/${floor.id}/cancel`, { reason: 'ZZTEST should be refused' })
    check('a floor order is not changed from Job Work Out', floorCancel.status === 409 && floorCancel.body?.code === 'NOT_STORE_ORDER', [floorCancel.status, floorCancel.body?.code])
    // Since Phase 5 (R58) the list shows both by default, the floor's marked as theirs, with a link to the floor.
    const listed = await call('GET', `${ORD}?q=${encodeURIComponent(floor.orderNumber)}`)
    const storeOnly = await call('GET', `${ORD}?source=STORE&q=${encodeURIComponent(floor.orderNumber)}`)
    const row = listed.body?.data?.[0]
    check("the orders list shows the floor's beside Job Work Out's by default, marked and linked to the floor; source=STORE leaves them out", listed.body?.data?.length === 1 && row?.source === 'FLOOR' && String(row?.floorLink ?? '').startsWith('/production/floor') && storeOnly.body?.data?.length === 0, [listed.body?.data?.length, row?.source, row?.floorLink, storeOnly.body?.data?.length])
  }
  const floorClose = await call('POST', `/production/job-work-orders/${o4.body?.data?.id}/close`, {})
  check("the floor's own close refuses a Job Work Out order", floorClose.status === 409 && floorClose.body?.code === 'NOT_FLOOR', [floorClose.status, floorClose.body?.code])
  if (o4.body?.data?.id) await call('POST', `${ORD}/${o4.body.data.id}/cancel`, { reason: 'ZZTEST tidy' })

  // ── Reports list both kinds of job work ──
  console.log('\nITC-04 and the Job Work Material report list store and floor job work side by side')
  const floorSent = await prisma.processTransfer.findFirst({ where: { vendorId: { not: null }, cancelledAt: null }, orderBy: { dispatchDate: 'desc' }, select: { dispatchDate: true } })
  if (!floorSent) {
    check('the demo database has floor job work to report on', false)
    return
  }
  // The financial year holding the latest floor challan: ITC-04 reads by period.
  const d = new Date(floorSent.dispatchDate.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }))
  const period = `${d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1}-FY`
  const report = async (id: string, query: string, storeWord: string) => {
    const r = await call('GET', `/reports/${id}/run?${query}`)
    const rows: Array<{ source?: string; challanNumber?: string }> = r.body?.data?.rows ?? []
    return { ok: okay(r), store: rows.filter((x) => x.source === storeWord).length, floor: rows.filter((x) => x.source === 'Production').length, rows }
  }
  const t4 = await report('itc04-sent', `period=${period}`, 'Store challan')
  check(`ITC-04 Table 4 (${period}) lists store challans (${t4.store}) and floor job work (${t4.floor})`, t4.ok && t4.store > 0 && t4.floor > 0, { store: t4.store, floor: t4.floor })
  const t5 = await report('itc04-received', `period=${period}`, 'Store challan')
  check(`ITC-04 Table 5A (${period}) lists store receipts (${t5.store}) and floor returns (${t5.floor})`, t5.ok && t5.store > 0 && t5.floor > 0, { store: t5.store, floor: t5.floor })
  const jwm = await report('job-work-pending', 'all=true', 'Store')
  check(`the Job Work Material report lists store challans (${jwm.store}) and floor job work (${jwm.floor})`, jwm.ok && jwm.store > 0 && jwm.floor > 0, { store: jwm.store, floor: jwm.floor })
  check(`…including this run's own challan ${ctx.firstChallan}`, jwm.rows.some((x) => x.challanNumber === ctx.firstChallan), ctx.firstChallan)
}

/**
 * Phase 2: challans go out on orders (docs/15 §10). A challan reaches only its
 * job worker's own store (R8); it goes on an order, or a Quick order made with
 * it (R1); more than planned waits for approval (R9); the order follows its
 * challans (R6, R7, E24); the e-way bill check (R12, E16–E18); a job worker's
 * store is never free stock (D12); our own rolls are listed oldest first; a
 * tool or die has no GST deadline (R11); the challan print names its order and
 * the e-way bill line (R49).
 */
async function phaseTwo(ctx: { call: Call; approverCall: Call; clerkCall: Call; A: Unit; B: Unit; fabric: { itemId: string; warehouseId: string } }) {
  const { call, approverCall, clerkCall, A, B, fabric } = ctx
  const ORD = '/inventory/job-work/orders'
  const JW = '/inventory/job-work'
  const company = await prisma.company.findFirstOrThrow()
  const setPref = (body: Record<string, unknown>) => call('PATCH', '/settings/preferences', body)

  // ── Setup: enough of our fabric, the units' distances, a unit with no store, one in Gujarat ──
  const stockNow = async () =>
    Number(
      (
        await prisma.$queryRaw<{ qty: number }[]>`
          select coalesce(sum("inQty" - "outQty"), 0)::float qty from ld_erp.stock_ledger
          where "itemId" = ${fabric.itemId} and "warehouseId" = ${fabric.warehouseId} and ownership = 'OWNED' and grade = 'A' and "sizeId" is null and "brandId" is null`
      )[0].qty,
    )
  const have = await stockNow()
  if (have < 60) {
    const count = await call('POST', '/inventory/adjustments', { warehouseId: fabric.warehouseId, reason: 'ZZTEST stock for the Phase 2 checks', lines: [{ itemId: fabric.itemId, countedQty: have + 100, unitRate: 100 }] })
    if (count.body?.data?.id) await approverCall('POST', `/inventory/adjustments/${count.body.data.id}/approve`, {})
  }
  await call('PATCH', `/masters/warehouses/${A.store.id}`, { distanceKm: 80 })
  await call('PATCH', `/masters/warehouses/${B.store.id}`, { distanceKm: 12 })
  const jobWorker = async (letter: string, state: string, stateCode: string) => {
    const name = `ZZTEST JW Unit ${letter}`
    const s = (await prisma.supplier.findFirst({ where: { name } })) ?? (await prisma.supplier.create({ data: { code: `ZZJW-${letter}`, name, category: 'SERVICE', state, stateCode } }))
    if (!s.isJobWorker) await call('PATCH', `/masters/suppliers/${s.id}`, { isJobWorker: true })
    return s
  }
  const D = await jobWorker('D', 'Gujarat', '24')
  if (!(await prisma.warehouse.count({ where: { jobWorkerId: D.id, isActive: true } }))) await call('POST', `/masters/suppliers/${D.id}/job-work-store`, { distanceKm: 300 })
  const emb = await prisma.operation.findUniqueOrThrow({ where: { code: 'ZZJWEMB' } })
  const cut = await prisma.operation.findUniqueOrThrow({ where: { code: 'ZZJWCUT' } })
  const other = await prisma.item.findFirst({ where: { name: { startsWith: 'ZZTEST Pack Fabric' }, isActive: true, id: { not: fabric.itemId }, variants: { none: {} } }, select: { id: true } })
  const plainStore = await prisma.warehouse.findFirst({ where: { kind: 'GENERAL', isActive: true, id: { not: fabric.warehouseId }, purpose: 'GENERAL' }, select: { id: true } })
  const out = (body: Record<string, unknown>) => call('POST', JW, { fromWarehouseId: fabric.warehouseId, ...body })
  const line = (qty: number, extra: Record<string, unknown> = {}) => [{ itemId: fabric.itemId, qty, ...extra }]
  const cancelChallan = (id: string) => call('PATCH', `${JW}/${id}/cancel`, { reason: 'ZZTEST tidy after the check' })

  // ── R8: only to the job worker's own store ──
  console.log("\nPhase 2 — a challan reaches only its job worker's own store (R8)")
  const toB = await out({ jobWorkerId: A.supplier.id, operationId: emb.id, toWarehouseId: B.store.id, lines: line(1) })
  check("goods for Unit A cannot go to Unit B's store", toB.status === 400 && toB.body?.code === 'WRONG_UNIT_STORE', [toB.status, toB.body?.code, toB.body?.message])
  check("…and the refusal names Unit A's own store", (toB.body?.message ?? '').includes(A.store.name), toB.body?.message)
  if (plainStore) {
    const toPlain = await out({ jobWorkerId: A.supplier.id, operationId: emb.id, toWarehouseId: plainStore.id, lines: line(1) })
    check('nor to an ordinary store of ours', toPlain.status === 400 && toPlain.body?.code === 'WRONG_UNIT_STORE', [toPlain.status, toPlain.body?.code])
  }
  // A job worker with no store yet: theirs is made as the goods go (owner, 14 Dec 2026). Each run
  // uses job workers of its own, switched off at the end, so the demo's own are never touched.
  const stamp = Date.now().toString(36)
  const fresh = await prisma.supplier.create({ data: { code: `ZZJW-N${stamp}`, name: `ZZTEST JW New ${stamp}`, category: 'SERVICE', state: 'Maharashtra', stateCode: '27', isJobWorker: true } })
  const ticked = await prisma.supplier.create({ data: { code: `ZZJW-T${stamp}`, name: `ZZTEST JW Ticked ${stamp}`, category: 'SERVICE', state: 'Gujarat', stateCode: '24' } })
  try {
    const firstSend = await out({ jobWorkerId: fresh.id, operationId: emb.id, lines: line(1) })
    const madeStore = await prisma.warehouse.findFirst({ where: { jobWorkerId: fresh.id, kind: 'JOB_WORK', isActive: true }, select: { id: true, name: true } })
    check('a job worker with no store yet: the goods go, and their store is made with the send', firstSend.status === 201 && madeStore?.name === `${fresh.name} (job work)`, [firstSend.status, firstSend.body?.code, firstSend.body?.message, madeStore?.name])
    const sentTo = okay(firstSend) ? await prisma.jobWorkChallan.findUnique({ where: { id: firstSend.body.data.id }, select: { toWarehouseId: true } }) : null
    check('…and the challan goes to that store', !!madeStore && sentTo?.toWarehouseId === madeStore.id, [sentTo?.toWarehouseId, madeStore?.id])
    const madeAudit = madeStore ? await prisma.auditLog.findFirst({ where: { entityType: 'Warehouse', entityId: madeStore.id, action: 'CREATE' } }) : null
    check('…with an audit row saying why it was made', /first send/.test(JSON.stringify(madeAudit?.after ?? '')), madeAudit?.after)
    if (okay(firstSend)) await cancelChallan(firstSend.body.data.id)
    // Ticked as a job worker on the supplier form: their store is made on the save, once.
    const tick = await call('PATCH', `/masters/suppliers/${ticked.id}`, { isJobWorker: true })
    const tickedStore = await prisma.warehouse.findFirst({ where: { jobWorkerId: ticked.id, kind: 'JOB_WORK', isActive: true }, select: { name: true } })
    check('a supplier saved with Job worker ticked gets their store on the save', okay(tick) && tickedStore?.name === `${ticked.name} (job work)`, [tick.status, tick.body?.message, tickedStore?.name])
    const again = await call('PATCH', `/masters/suppliers/${ticked.id}`, { isJobWorker: true })
    const storesNow = await prisma.warehouse.count({ where: { jobWorkerId: ticked.id } })
    check('…and saving them again makes no second store', okay(again) && storesNow === 1, [again.status, storesNow])
    const button = await call('POST', `/masters/suppliers/${ticked.id}/job-work-store`, {})
    check('Create store on their form now says they already have one', button.status === 409 && button.body?.code === 'HAS_STORE', [button.status, button.body?.code])
  } finally {
    await prisma.warehouse.updateMany({ where: { jobWorkerId: { in: [fresh.id, ticked.id] } }, data: { isActive: false } })
    await prisma.supplier.updateMany({ where: { id: { in: [fresh.id, ticked.id] } }, data: { isActive: false } })
  }

  // ── R1: a Quick order made with the challan ──
  console.log('\nQuick order (R1)')
  const quick = await out({ jobWorkerId: A.supplier.id, process: 'ZZTEST Embroidery', lines: line(5), vehicleNo: 'mh 04 zz 0001' })
  check('sent with no order: it goes, on a Quick order made with it', quick.status === 201 && quick.body?.data?.status === 'SENT' && !!quick.body?.data?.order?.orderNumber, [quick.status, quick.body?.message])
  if (!okay(quick)) return
  // Its vehicle kept against the job worker, offered next time on Send out (owner, 15 Dec 2026).
  const vehicles = await call('GET', `/inventory/job-work/vehicles/${A.supplier.id}`)
  check(
    "the challan's vehicle is kept against the job worker and listed for their next Send out",
    okay(vehicles) && (vehicles.body?.data ?? []).some((v: { vehicleNo: string }) => v.vehicleNo.toUpperCase().replace(/[^A-Z0-9]/g, '') === 'MH04ZZ0001'),
    vehicles.body?.data,
  )
  const qRow = await prisma.jobWorkChallan.findUniqueOrThrow({ where: { id: quick.body.data.id }, include: { lines: true, order: { include: { lines: true } } } })
  check("…to Unit A's own store, picked for it", qRow.toWarehouseId === A.store.id, { to: qRow.toWarehouseId, store: A.store.id })
  check('…the order made with the challan is a store order for that process, planned at what went, now in progress', !!qRow.order && qRow.order.source === 'STORE' && qRow.order.operationId === emb.id && qRow.order.status === 'IN_PROGRESS' && Number(qRow.order.lines[0]?.plannedQty) === 5 && /Made with its challan/.test(qRow.order.notes ?? ''), qRow.order && { status: qRow.order.status, planned: qRow.order.lines[0]?.plannedQty })
  check('…and the challan line names its order line', qRow.lines[0]?.orderLineId === qRow.order?.lines[0]?.id, qRow.lines[0]?.orderLineId)
  check("…the challan's process is the order's", qRow.process === 'ZZTEST Embroidery', qRow.process)
  check('the message names the order', (quick.body?.message ?? '').includes(qRow.order?.orderNumber ?? '~'), quick.body?.message)
  const quickCut = await out({ jobWorkerId: A.supplier.id, operationId: cut.id, lines: line(1) })
  check('no Quick order for a process that makes something else: its order comes first', quickCut.status === 400 && quickCut.body?.code === 'QUICK_NEEDS_ORDER', [quickCut.status, quickCut.body?.code])
  const quickTypo = await out({ jobWorkerId: A.supplier.id, process: 'ZZTEST no such work', lines: line(1) })
  check('a process that is not in Masters → Processes is refused', quickTypo.status === 400 && quickTypo.body?.code === 'PICK_A_PROCESS', [quickTypo.status, quickTypo.body?.code])

  // ── On an order: what is still to send, more than planned, and the order following its challans ──
  console.log('\nOn an order (R6, R7, R9, E24)')
  const draft = await call('POST', ORD, { jobWorkerId: A.supplier.id, operationId: emb.id, lines: [{ inputItemId: fabric.itemId, plannedQty: 20 }] })
  const o1: string = draft.body?.data?.id
  const onDraft = await out({ jobWorkerId: A.supplier.id, orderId: o1, lines: line(2) })
  check('nothing goes out on a draft order', onDraft.status === 409 && onDraft.body?.code === 'ORDER_NOT_RELEASED', [onDraft.status, onDraft.body?.code])
  await call('POST', `${ORD}/${o1}/release`, {})
  const s1 = await out({ jobWorkerId: A.supplier.id, orderId: o1, lines: line(8) })
  check('8 of 20 go out on the released order', s1.status === 201 && s1.body?.data?.status === 'SENT' && s1.body?.data?.order?.id === o1, [s1.status, s1.body?.message])
  if (!okay(s1)) return
  let o1Now = (await call('GET', `${ORD}/${o1}`)).body?.data
  check('the order is in progress, with 8 sent and 12 still to send', o1Now?.status === 'IN_PROGRESS' && o1Now?.lines?.[0]?.sentQty === 8 && o1Now?.lines?.[0]?.toSendQty === 12, { status: o1Now?.status, line: o1Now?.lines?.[0] && { sent: o1Now.lines[0].sentQty, toSend: o1Now.lines[0].toSendQty } })
  check("the order's page lists the challan", (o1Now?.challans ?? []).some((c: any) => c.id === s1.body.data.id), o1Now?.challans?.length)
  const wrongWorker = await out({ jobWorkerId: B.supplier.id, orderId: o1, lines: line(1) })
  check("a challan goes to the job worker its order names, not another", wrongWorker.status === 400 && wrongWorker.body?.code === 'WRONG_JOB_WORKER', [wrongWorker.status, wrongWorker.body?.code])
  if (other) {
    const notOn = await out({ jobWorkerId: A.supplier.id, orderId: o1, lines: [{ itemId: other.id, qty: 1 }] })
    check('an item that is not on the order is refused', notOn.status === 400 && notOn.body?.code === 'NOT_ON_ORDER', [notOn.status, notOn.body?.code])
  }
  const over = await out({ jobWorkerId: A.supplier.id, orderId: o1, lines: line(15) })
  check('15 more (23 against 20 planned) waits for a manager', over.status === 201 && over.body?.data?.status === 'PENDING_APPROVAL', [over.status, over.body?.message])
  check('…and says it is more than the order plans', /more than the order plans/.test(over.body?.message ?? '') && /^Over the order/.test(over.body?.data?.notes ?? ''), [over.body?.message, over.body?.data?.notes])
  if (okay(over)) await cancelChallan(over.body.data.id)
  await setPref({ jobWorkOverSendPct: 10 })
  const within = await out({ jobWorkerId: A.supplier.id, orderId: o1, lines: line(14) })
  check('with a 10% allowance, 22 against 20 goes without approval', within.status === 201 && within.body?.data?.status === 'SENT', [within.status, within.body?.message])
  await setPref({ jobWorkOverSendPct: 0 })
  const cutBelow = await call('POST', `${ORD}/${o1}/amend`, { lines: [{ id: o1Now.lines[0].id, plannedQty: 5 }] })
  check('the order cannot be cut below what has gone out (R3)', cutBelow.status === 400 && cutBelow.body?.code === 'BELOW_SENT', [cutBelow.status, cutBelow.body?.code])
  const cancelO1 = await call('POST', `${ORD}/${o1}/cancel`, { reason: 'ZZTEST should be refused' })
  check('an order with goods out cannot be cancelled (R7)', cancelO1.status === 409 && cancelO1.body?.code === 'GOODS_SENT', [cancelO1.status, cancelO1.body?.code])
  const s1Line = await prisma.jobWorkChallanLine.findFirstOrThrow({ where: { challanId: s1.body.data.id } })
  await call('POST', `${JW}/${s1.body.data.id}/returns`, {
    theirChallanNo: `ZZ-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    lines: [{ challanLineId: s1Line.id, consumedQty: 3, itemId: fabric.itemId, receivedQty: 3, wastedQty: 0, damagedQty: 0, rejectedQty: 0, warehouseId: fabric.warehouseId }],
  })
  const e24 = await cancelChallan(s1.body.data.id)
  check('E24: a challan with anything back cannot be cancelled', e24.status === 400 && e24.body?.code === 'ALREADY_PARTLY_BACK', [e24.status, e24.body?.code])

  const o2 = (await call('POST', ORD, { jobWorkerId: A.supplier.id, operationId: emb.id, release: true, lines: [{ inputItemId: fabric.itemId, plannedQty: 4 }] })).body?.data?.id
  const s2 = await out({ jobWorkerId: A.supplier.id, orderId: o2, lines: line(4) })
  const o2Sent = (await call('GET', `${ORD}/${o2}`)).body?.data?.status
  const undo2 = okay(s2) ? await cancelChallan(s2.body.data.id) : s2
  const o2After = (await call('GET', `${ORD}/${o2}`)).body?.data?.status
  check('an order goes in progress with its first challan, and back to released when that is cancelled', o2Sent === 'IN_PROGRESS' && okay(undo2) && o2After === 'RELEASED', { sent: o2Sent, after: o2After })
  const cancelO2 = await call('POST', `${ORD}/${o2}/cancel`, { reason: 'ZZTEST nothing went out after all' })
  check('…and with nothing out on it, it can be cancelled', okay(cancelO2) && cancelO2.body?.data?.status === 'CANCELLED', [cancelO2.status, cancelO2.body?.message])

  const sending = (await call('GET', `${ORD}/sending?jobWorkerId=${A.supplier.id}`)).body?.data
  check("Send out's list for Unit A: its store, its open orders, and what it already holds", sending?.stores?.some((s: any) => s.id === A.store.id) && sending?.orders?.some((o: any) => o.id === o1) && (sending?.pending?.perUnit ?? []).length > 0, sending && { stores: sending.stores?.length, orders: sending.orders?.length, pending: sending.pending })

  // ── R12: the e-way bill check ──
  console.log('\nE-way bill (R12, E16–E18)')
  const base = { ourState: '27', theirState: '27', distanceKm: null as number | null, allTextile: true, limit: 100000, exemptKm: 50, blockWithinState: false }
  const e16 = eWayRule({ ...base, theirState: '24', value: 20000 })
  check('E16: to another state, ₹20,000 — needed, and Send out stops without it', e16.required && e16.blocks, e16)
  const e17 = eWayRule({ ...base, value: 250000, distanceKm: 12 })
  check('E17: within the state, 12 km, ₹2,50,000 of fabric — not needed (exemption)', !e17.required && /within 50 km/.test(e17.reason), e17)
  const e18 = eWayRule({ ...base, value: 120000, distanceKm: 80 })
  check('E18: within the state, 80 km, ₹1,20,000 — needed, a warning until the CA confirms', e18.required && !e18.blocks, e18)
  check('E18 with "stop within the state" on — Send out stops', eWayRule({ ...base, value: 120000, distanceKm: 80, blockWithinState: true }).blocks)
  const small = eWayRule({ ...base, value: 62400 })
  check('within the state at ₹62,400 — not needed, and says why', !small.required && small.reason === 'Not needed: within the state, value ₹62,400, not above ₹1,00,000', small.reason)
  check('a unit with no distance counts as beyond 50 km', eWayRule({ ...base, value: 250000 }).required)
  check('trims (not hank, yarn, fabric or garments) get no exemption', eWayRule({ ...base, value: 250000, distanceKm: 12, allTextile: false }).required)
  check("the job worker's state unknown — counted as needed, never exempt", eWayRule({ ...base, theirState: null, value: 1000, distanceKm: 5 }).required)

  const preview = (await call('GET', `${JW}/e-way-check?jobWorkerId=${B.supplier.id}&toWarehouseId=${B.store.id}&value=250000&itemIds=${fabric.itemId}`)).body?.data
  const fabricCat = await prisma.item.findUniqueOrThrow({ where: { id: fabric.itemId }, select: { category: { select: { name: true, parent: { select: { name: true } } } } } })
  check(`the Send out box for Unit B (12 km), ₹2,50,000 of ${fabricCat.category?.name ?? 'fabric'}: not needed`, preview && preview.required === false, preview)

  // Which goods the 50 km exemption covers: hank, yarn, thread or fabric by category, and finished garments.
  // Cut panels (semi-finished) take the stricter rule until the CA says otherwise (docs/15 §9).
  const boxFor = async (itemId: string) => (await call('GET', `${JW}/e-way-check?jobWorkerId=${B.supplier.id}&toWarehouseId=${B.store.id}&value=250000&itemIds=${itemId}`)).body?.data
  const notVhagar = { NOT: { name: { contains: 'VHAGAR', mode: 'insensitive' as const } } }
  // Hank: a ZZTEST item under a category named for it, made once through the API.
  let hankCat = await prisma.itemCategory.findFirst({ where: { name: 'ZZTEST Hank Yarn' }, select: { id: true } })
  const rawMain = await prisma.itemCategory.findFirst({ where: { parentId: null, itemGroup: 'RAW_MATERIALS', isActive: true }, select: { id: true } })
  if (!hankCat && rawMain) hankCat = (await call('POST', '/masters/item-categories', { name: 'ZZTEST Hank Yarn', parentId: rawMain.id })).body?.data ?? null
  const kg = await prisma.uOM.findFirst({ where: { symbol: { in: ['kg', 'KG', 'Kg'] } }, select: { id: true } })
  let hank = await prisma.item.findFirst({ where: { name: 'ZZTEST Cotton Hank' }, select: { id: true, name: true } })
  if (!hank && hankCat && kg) hank = (await call('POST', '/masters/items', { name: 'ZZTEST Cotton Hank', categoryId: hankCat.id, uomId: kg.id })).body?.data ?? null
  if (hank) {
    const y = await boxFor(hank.id)
    check('hank (ZZTEST Cotton Hank, filed under "ZZTEST Hank Yarn"), 12 km, ₹2,50,000: not needed', y?.required === false && /hank, yarn, fabric or garments/.test(y?.reason ?? ''), y)
  } else check('a ZZTEST hank item to try the exemption on', false, { hankCat, kg })

  // The report of categories the exemption leaves out (Reports → Job Work In & Out → E-way exemption).
  const left = await call('GET', '/reports/job-work-eway-categories/run')
  const leftRows: Array<{ category: string; main: string; counts: string }> = left.body?.data?.rows ?? []
  const named = (r: { category: string; main: string }) => (r.category === '(main category)' ? r.main : r.category)
  check('the e-way categories report lists categories that match none (stricter rule), and not the hank one', okay(left) && leftRows.length > 0 && leftRows.every((r) => r.counts === 'NONE' || r.counts === 'PANELS') && !leftRows.some((r) => named(r) === 'ZZTEST Hank Yarn'), [left.status, leftRows.length, left.body?.message])
  const every = (await call('GET', '/reports/job-work-eway-categories/run?all=true')).body?.data?.rows ?? []
  check('…and, asked for every category, shows the hank one as hank or yarn', every.some((r: any) => named(r) === 'ZZTEST Hank Yarn' && r.counts === 'HANK_YARN'), every.length)
  const garment = await prisma.item.findFirst({ where: { type: 'FINISHED_GOOD', isActive: true, ...notVhagar }, select: { id: true, name: true } })
  if (garment) {
    const g = await boxFor(garment.id)
    check(`a finished garment (${garment.name}), 12 km, ₹2,50,000: not needed`, g?.required === false, g)
  }
  const panel = await prisma.item.findFirst({ where: { type: 'SEMI_FINISHED', isActive: true, ...notVhagar }, select: { id: true, name: true } })
  if (panel) {
    const c = await boxFor(panel.id)
    check(`cut panels (${panel.name}), 12 km, ₹2,50,000: needed — the stricter rule until the CA says otherwise`, c?.required === true, c)
  } else console.log('SKIP  no semi-finished item on the demo (not counted)')

  const dStore = await prisma.warehouse.findFirstOrThrow({ where: { jobWorkerId: D.id, kind: 'JOB_WORK', isActive: true } })
  const toD = await out({ jobWorkerId: D.id, operationId: emb.id, lines: line(2) })
  check('E16 at save: to a unit in Gujarat with no e-way bill — refused, saying why', toD.status === 400 && toD.body?.code === 'EWAY_REQUIRED' && /another state/.test(toD.body?.message ?? ''), [toD.status, toD.body?.code, toD.body?.message])
  const badNo = await out({ jobWorkerId: D.id, operationId: emb.id, eWayBillNo: '12345', lines: line(2) })
  check('an e-way bill number that is not 12 digits is refused', badNo.status === 400 && badNo.body?.code === 'EWAY_NO_BAD', [badNo.status, badNo.body?.code])
  const withNo = await out({ jobWorkerId: D.id, operationId: emb.id, eWayBillNo: '1234 5678 9012', lines: line(2) })
  check('with its number it goes, and the check is kept on the challan', withNo.status === 201 && withNo.body?.data?.eWayRequired === true && withNo.body?.data?.eWayBillNo === '123456789012' && withNo.body?.data?.toWarehouse?.id === dStore.id, [withNo.status, withNo.body?.message, withNo.body?.data?.eWayBillNo])
  if (okay(withNo)) await cancelChallan(withNo.body.data.id)

  const toB17 = await out({ jobWorkerId: B.supplier.id, operationId: emb.id, lines: line(10, { declaredUnitValue: 25000 }) })
  check('E17 at save: ₹2,50,000 of fabric to Unit B, 12 km — no e-way bill needed, and the challan says why', toB17.status === 201 && toB17.body?.data?.eWayRequired === false && /within 50 km/.test(toB17.body?.data?.eWayReason ?? ''), [toB17.status, toB17.body?.data?.eWayReason, toB17.body?.message])
  if (okay(toB17)) await cancelChallan(toB17.body.data.id)
  const toA18 = await out({ jobWorkerId: A.supplier.id, operationId: emb.id, lines: line(10, { declaredUnitValue: 12000 }) })
  check('E18 at save: ₹1,20,000 to Unit A, 80 km — saved with the e-way bill marked needed, and a warning', toA18.status === 201 && toA18.body?.data?.eWayRequired === true && /E-way bill needed/.test(toA18.body?.message ?? ''), [toA18.status, toA18.body?.message])
  if (okay(toA18)) await cancelChallan(toA18.body.data.id)
  await setPref({ jobWorkEWayBlockWithinState: true })
  try {
    const blocked = await out({ jobWorkerId: A.supplier.id, operationId: emb.id, lines: line(10, { declaredUnitValue: 12000 }) })
    check('E18 with "stop within the state" on: refused without the number', blocked.status === 400 && blocked.body?.code === 'EWAY_REQUIRED', [blocked.status, blocked.body?.code])
  } finally {
    await setPref({ jobWorkEWayBlockWithinState: false })
  }

  // ── D12: a job worker's store is never free stock ──
  console.log("\nD12 — a job worker's store is counted, never offered")
  check('a store of kind Job work does not offer its stock', !storeOffers({ kind: 'JOB_WORK', purpose: 'GENERAL' }) && storeOffers({ kind: 'GENERAL', purpose: 'GENERAL' }))
  const refusedHold = await prisma
    .$transaction((tx) => assertStoresOffer(tx, [A.store.id], 'Issue from a main store.'))
    .then(() => null, (e: any) => e)
  check("nothing is issued or held from Unit A's store", refusedHold?.code === 'STORE_NOT_OFFERED' && /job worker's store/.test(refusedHold?.message ?? ''), refusedHold?.message)
  const [free] = await prisma.$queryRaw<{ at: number }[]>`
    select count(*)::int at from ld_erp.stock_ledger s join ld_erp.warehouses w on w.id = s."warehouseId"
    where s."warehouseId" = ${A.store.id} and ${offeredSql()}`
  check("free stock leaves Unit A's store out entirely", free.at === 0, free)

  // ── Our own rolls, oldest first ──
  const rollsAt = await prisma.$queryRaw<{ itemId: string; warehouseId: string }[]>`
    select p."itemId", p."warehouseId" from ld_erp.stock_packages p join ld_erp.items i on i.id = p."itemId"
    join ld_erp.warehouses w on w.id = p."warehouseId"
    where p.ownership = 'OWNED' and p.status::text = 'IN_STOCK' and p.grade <> 'R' and i.name not ilike '%vhagar%'
      and w.kind::text in ('GENERAL', 'RAW_MATERIAL')
    group by 1, 2 having count(*) >= 2 limit 1`
  if (rollsAt[0]) {
    const r = (await call('GET', `${JW}/rolls?warehouseId=${rollsAt[0].warehouseId}&itemId=${rollsAt[0].itemId}&ownership=OWNED`)).body?.data?.rolls ?? []
    const times = r.map((x: any) => new Date(x.receivedOn).getTime())
    check(`our own stickered rolls are offered for picking, oldest first (${r.length})`, r.length >= 2 && times.every((t: number, i: number) => i === 0 || times[i - 1] <= t), r.slice(0, 3))
  } else {
    console.log('SKIP  no stickered stock of ours on the demo to list (not counted)')
  }

  // Our ZZTEST fabric by the roll (§8.1 decision 7): picked oldest first, whole rolls keep their
  // stickers; a newer roll ahead of older ones needs a reason and the store manager.
  console.log('\nOur own rolls on a challan, oldest first')
  const ours = (await call('GET', `${JW}/rolls?warehouseId=${fabric.warehouseId}&itemId=${fabric.itemId}&ownership=OWNED`)).body?.data?.rolls ?? []
  const oldest = ours[0]
  const newer = ours.find((r: any) => oldest && r.receipt !== oldest.receipt)
  if (!oldest || !newer) {
    console.log('SKIP  the ZZTEST fabric has no stickered rolls of two receipts on the demo (not counted)')
  } else {
    const rollOut = await out({ jobWorkerId: A.supplier.id, operationId: emb.id, lines: line(oldest.qty, { rolls: [{ packageId: oldest.id, qty: oldest.qty }] }) })
    const moved = await prisma.stockPackage.findUnique({ where: { id: oldest.id }, select: { warehouseId: true, status: true } })
    const onChallan = okay(rollOut) ? await prisma.jobWorkChallanRoll.findFirst({ where: { line: { challanId: rollOut.body.data.id } }, select: { packageId: true } }) : null
    check(`our oldest roll ${oldest.barcode} goes out whole, its sticker with it to Unit A's store`, okay(rollOut) && moved?.warehouseId === A.store.id && onChallan?.packageId === oldest.id, [rollOut.status, rollOut.body?.message, moved])
    if (okay(rollOut)) {
      await cancelChallan(rollOut.body.data.id)
      const back = await prisma.stockPackage.findUnique({ where: { id: oldest.id }, select: { warehouseId: true } })
      check('…and cancelled, it comes back to the store as itself', back?.warehouseId === fabric.warehouseId, back)
    }
    // Part of a roll: the challan names the piece that went, by its own number, and prints it (owner, 16 Dec 2026).
    const half = Math.floor(Number(oldest.qty) / 2)
    if (half >= 1) {
      const partOut = await out({ jobWorkerId: A.supplier.id, operationId: emb.id, lines: line(half, { rolls: [{ packageId: oldest.id, qty: half }] }) })
      const onIt = okay(partOut) ? await prisma.jobWorkChallanRoll.findFirst({ where: { line: { challanId: partOut.body.data.id } }, select: { packageId: true, barcode: true } }) : null
      const piece = onIt?.packageId ? await prisma.stockPackage.findUnique({ where: { id: onIt.packageId }, select: { code: true, parentId: true } }) : null
      const printed = okay(partOut) ? (await call('GET', `${JW}/${partOut.body.data.id}/print`)).body?.data?.challan?.lines?.[0]?.rolls?.[0] : null
      check(
        `part of ${oldest.barcode} sent: the challan names the cut piece ${piece?.code ?? ''} (not the roll it came from), and prints our sticker as it`,
        okay(partOut) && !!piece && piece.parentId === oldest.id && onIt?.barcode === piece.code && printed?.packageCode === piece.code,
        [partOut.status, partOut.body?.message, onIt, piece, printed && { packageCode: printed.packageCode, barcode: printed.barcode, ownBarcode: printed.ownBarcode }],
      )
      if (okay(partOut)) await cancelChallan(partOut.body.data.id)
    }
    const skipBody = { jobWorkerId: A.supplier.id, operationId: emb.id, lines: line(newer.qty, { rolls: [{ packageId: newer.id, qty: newer.qty }] }) }
    const noReason = await out(skipBody)
    check(`a newer roll (${newer.barcode}) ahead of the older ones is refused, naming the older roll`, noReason.status === 409 && noReason.body?.code === 'FIFO_OLDER' && (noReason.body?.message ?? '').includes('first'), [noReason.status, noReason.body?.code, noReason.body?.message])
    const clerkSkip = await clerkCall('POST', JW, { fromWarehouseId: fabric.warehouseId, fifoReason: 'ZZTEST matching shade lot for cutting', ...skipBody })
    check('…a clerk with a reason still cannot: only the store manager may', clerkSkip.status === 403 && clerkSkip.body?.code === 'FIFO_NEEDS_MANAGER', [clerkSkip.status, clerkSkip.body?.code])
    const managerSkip = await out({ ...skipBody, fifoReason: 'ZZTEST matching shade lot for cutting' })
    check('…the store manager can, with the reason (a shade lot for cutting)', okay(managerSkip) && managerSkip.body?.data?.status === 'SENT', [managerSkip.status, managerSkip.body?.message])
    if (okay(managerSkip)) await cancelChallan(managerSkip.body.data.id)
  }

  // ── R11: a tool or die has no deadline ──
  console.log('\nR11 — tools and dies')
  const rawCat = await prisma.itemCategory.findFirst({ where: { isActive: true, itemGroup: 'RAW_MATERIALS', name: { not: { contains: 'Fabric' } } }, select: { id: true } })
  const pcs = await prisma.uOM.findFirst({ where: { symbol: { in: ['pcs', 'PCS', 'Pcs'] } }, select: { id: true } })
  let screen = await prisma.item.findFirst({ where: { name: 'ZZTEST Printing Screen' }, select: { id: true, isToolOrDie: true } })
  if (!screen && rawCat && pcs) {
    const made = await call('POST', '/masters/items', { name: 'ZZTEST Printing Screen', categoryId: rawCat.id, uomId: pcs.id, isToolOrDie: true })
    screen = made.body?.data ? { id: made.body.data.id, isToolOrDie: made.body.data.isToolOrDie } : null
  }
  check('an item can be marked a tool, mould or die', screen?.isToolOrDie === true, screen)
  if (screen) {
    const held = Number((await prisma.$queryRaw<{ qty: number }[]>`select coalesce(sum("inQty" - "outQty"), 0)::float qty from ld_erp.stock_ledger where "itemId" = ${screen.id} and "warehouseId" = ${fabric.warehouseId} and ownership = 'OWNED' and grade = 'A'`)[0].qty)
    if (held < 1) {
      const count = await call('POST', '/inventory/adjustments', { warehouseId: fabric.warehouseId, reason: 'ZZTEST screens for the Phase 2 checks', lines: [{ itemId: screen.id, countedQty: held + 3, unitRate: 500 }] })
      if (count.body?.data?.id) await approverCall('POST', `/inventory/adjustments/${count.body.data.id}/approve`, {})
    }
    const tool = await out({ jobWorkerId: A.supplier.id, operationId: emb.id, lines: [{ itemId: screen.id, qty: 1 }] })
    const toolLine = okay(tool) ? await prisma.jobWorkChallanLine.findFirst({ where: { challanId: tool.body.data.id } }) : null
    check('a printing screen sent out has a start date and no return-by date', okay(tool) && !!toolLine?.gstBaseDate && toolLine?.gstReturnBy == null, [tool.status, tool.body?.message, toolLine?.gstReturnBy])
    if (okay(tool)) await cancelChallan(tool.body.data.id)
  }

  // ── R49: the print ──
  const printed = (await call('GET', `${JW}/${quick.body.data.id}/print`)).body?.data?.challan
  check('the challan print carries its order, process, due back and the e-way bill line', printed?.order?.orderNumber === qRow.order?.orderNumber && printed?.order?.operation?.name === 'ZZTEST Embroidery' && typeof printed?.eWayReason === 'string', printed && { order: printed.order, eWay: printed.eWayReason })

  // ── The Challans list shows each item's GST %, from the item master, and charges none (owner, 12 Dec 2026) ──
  const listed = ((await call('GET', `${JW}/lines`)).body?.data ?? []) as Array<{ challanNumber: string; itemId: string; gstRate: number | null }>
  const rateOf = new Map(
    (await prisma.item.findMany({ where: { id: { in: [...new Set(listed.map((l) => l.itemId))] } }, select: { id: true, taxRate: { select: { rate: true } } } })).map((i) => [
      i.id,
      i.taxRate ? Number(i.taxRate.rate) : null,
    ]),
  )
  const wrongRate = listed.filter((l) => l.gstRate !== rateOf.get(l.itemId))
  check(
    `the Challans list's GST % is each item's own rate, or none when the item has none (${listed.filter((l) => l.gstRate != null).length} of ${listed.length} lines carry one)`,
    listed.length > 0 && wrongRate.length === 0,
    wrongRate.slice(0, 3).map((l) => ({ challan: l.challanNumber, listed: l.gstRate, item: rateOf.get(l.itemId) })),
  )
}

/**
 * Phase 3: receive back, inspection and rework (docs/15 §10). S1 (same item,
 * inspected, rework) and S3 (converting, value per set) up to inspection;
 * E1–E7, E23, E25–E27; D11 on both receive routes; grade Q ("To inspect")
 * refused or left out on every way stock can leave.
 */
async function phaseThree(ctx: { call: Call; approverCall: Call; A: Unit; B: Unit; fabric: { itemId: string; warehouseId: string } }) {
  const { call, approverCall, A, B, fabric } = ctx
  const ORD = '/inventory/job-work/orders'
  const JW = '/inventory/job-work'
  const RCV = '/inventory/job-work/receipts'
  const store = fabric.warehouseId
  const rid = () => `zz-p3-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  const setPref = (body: Record<string, unknown>) => call('PATCH', '/settings/preferences', body)
  const bal = async (itemId: string, warehouseId: string, grade: string) =>
    Number(
      (
        await prisma.$queryRaw<{ qty: number }[]>`
          select coalesce(sum("inQty" - "outQty"), 0)::float qty from ld_erp.stock_ledger
          where "itemId" = ${itemId} and "warehouseId" = ${warehouseId} and ownership = 'OWNED' and grade = ${grade} and "sizeId" is null`
      )[0].qty,
    )

  // ── Setup: a panel item at ₹38 and a cutting fabric at ₹180, each counted up by an approved adjustment ──
  const rawCat = await prisma.itemCategory.findFirst({ where: { isActive: true, itemGroup: 'RAW_MATERIALS', parentId: { not: null }, name: { not: { contains: 'Fabric' } } }, select: { id: true } })
  const fabricCat = await prisma.itemCategory.findFirst({ where: { isActive: true, name: { contains: 'Fabric' }, parentId: { not: null } }, select: { id: true } })
  const pcs = await prisma.uOM.findFirstOrThrow({ where: { symbol: { in: ['pcs', 'PCS', 'Pcs'] } }, select: { id: true } })
  const mtr = await prisma.uOM.findFirstOrThrow({ where: { symbol: { in: ['mtr', 'MTR', 'm'] } }, select: { id: true } })
  const itemNamed = async (name: string, categoryId: string, uomId: string) => {
    const had = await prisma.item.findFirst({ where: { name }, select: { id: true } })
    if (had) return had.id
    const made = await call('POST', '/masters/items', { name, categoryId, uomId })
    if (!okay(made)) throw new Error(`Could not make ${name}: ${made.status} ${made.body?.message}`)
    return made.body.data.id as string
  }
  if (!rawCat || !fabricCat) throw new Error('A raw-material and a fabric sub-category are needed')
  const panel = await itemNamed('ZZTEST Front Panel', rawCat.id, pcs.id)
  const cloth = await itemNamed('ZZTEST Cutting Fabric', fabricCat.id, mtr.id)
  const cutSet = await itemNamed('ZZTEST Cut Set', rawCat.id, pcs.id)
  // The review's example: 40 m at ₹200 (₹8,000) cut into 300 panels. Its own fabric, so ₹200 stays ₹200.
  const panelFabric = await itemNamed('ZZTEST Panel Fabric', fabricCat.id, mtr.id)
  // The loss check's own item: a loss puts the value of what was lost on what came back (R25),
  // which would move the front panel's average rate that S1 sends at.
  const washPanel = await itemNamed('ZZTEST Wash Panel', rawCat.id, pcs.id)
  const countUp = async (itemId: string, need: number, rate: number) => {
    const have = await bal(itemId, store, 'A')
    if (have >= need) return
    const c = await call('POST', '/inventory/adjustments', { warehouseId: store, reason: 'ZZTEST stock for the Phase 3 checks', lines: [{ itemId, countedQty: have + need, unitRate: rate }] })
    if (c.body?.data?.id) await approverCall('POST', `/inventory/adjustments/${c.body.data.id}/approve`, {})
  }
  await countUp(panel, 700, 38)
  await countUp(cloth, 1100, 180)
  await countUp(panelFabric, 40, 200)
  // The check's own loss reasons (Masters → Loss Reasons, shared with sticker tracking): made on the
  // demo by name, switched off again when the run ends. One fabric-only and one switched off, to be refused.
  const reasonNamed = (name: string, paidBy: 'SUPPLIER' | 'CONTRACTOR' | 'VENDOR' | 'US', appliesTo: 'FABRIC' | 'PIECES' | 'BOTH', isActive = true) =>
    prisma.lossReason.upsert({ where: { name }, create: { name, paidBy, appliesTo, isActive, sortOrder: 900 }, update: { paidBy, appliesTo, isActive } })
  const workmanship = await reasonNamed('ZZTEST JW Workmanship', 'VENDOR', 'PIECES')
  const unitDamage = await reasonNamed('ZZTEST JW Unit damage', 'VENDOR', 'BOTH')
  const fabricOnly = await reasonNamed('ZZTEST JW Weaving flaw', 'SUPPLIER', 'FABRIC')
  const switchedOff = await reasonNamed('ZZTEST JW Old reason', 'US', 'BOTH', false)
  await countUp(washPanel, 100, 38)
  const emb = await prisma.operation.findUniqueOrThrow({ where: { code: 'ZZJWEMB' } })
  const cut = await prisma.operation.findUniqueOrThrow({ where: { code: 'ZZJWCUT' } })
  const wash = await prisma.operation.findUniqueOrThrow({ where: { code: 'ZZJWWSH' } })
  // The embroidery checklist, as the process master holds it.
  await call('PATCH', `/masters/operations/${emb.id}`, { inspectionRequired: true, inspectionChecks: ['Position', 'Colour'] })
  const order = async (body: Record<string, unknown>) => {
    const r = await call('POST', ORD, { jobWorkerId: A.supplier.id, release: true, ...body })
    if (!okay(r)) throw new Error(`Could not make the order: ${r.status} ${r.body?.message}`)
    return r.body.data as { id: string; orderNumber: string; lines: Array<{ id: string }> }
  }
  const send = async (orderId: string, itemId: string, qty: number) => {
    const r = await call('POST', JW, { jobWorkerId: A.supplier.id, orderId, fromWarehouseId: store, lines: [{ itemId, qty }] })
    if (!okay(r)) throw new Error(`Could not send: ${r.status} ${r.body?.message}`)
    return r.body.data as { id: string; challanNumber: string; lines: Array<{ id: string }> }
  }
  const receive = (lines: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) =>
    call('POST', RCV, { jobWorkerId: A.supplier.id, theirChallanNo: `ZZ-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, requestId: rid(), lines: weighed(lines), ...extra })
  const pendingOf = async (orderLineId: string) => ((await call('GET', `${RCV}/pending?jobWorkerId=${A.supplier.id}`)).body?.data ?? []).find((x: any) => x.orderLineId === orderLineId)

  // ── Pure: the settle arithmetic (R22, R23) ──
  console.log('\nPhase 3 — receiving in figures (R22, R23)')
  const s3 = settleFigures({ mode: 'CONVERTS', yieldPerInput: 0.625, pending: 1000, received: 610, unworked: 18, processLoss: 6, damagedNotReturned: 0, overReceiptPct: 2 })
  check('S3: 610 sets at 1.6 m a set use 976 m; + 18 unworked + 6 loss settle exactly 1,000', s3.problem === null && s3.inputUsed === 976 && s3.settled === 1000, s3)
  const within = settleFigures({ mode: 'CONVERTS', yieldPerInput: 0.625, pending: 1000, received: 615, unworked: 18, processLoss: 6, damagedNotReturned: 0, overReceiptPct: 2 })
  check('E3: 5 more sets than the yield allows, within 2%: taken, marked better yield', within.problem === null && within.betterYield && within.settled === 1000, within)
  const beyond = settleFigures({ mode: 'CONVERTS', yieldPerInput: 0.625, pending: 1000, received: 640, unworked: 18, processLoss: 6, damagedNotReturned: 0, overReceiptPct: 2 })
  check('E3: 30 more, beyond 2%: refused, with the figures', beyond.problem?.code === 'OVER_YIELD' && /610/.test(beyond.problem.message), beyond.problem)
  const same = settleFigures({ mode: 'SAME_ITEM', yieldPerInput: 1, pending: 600, received: 590, unworked: 0, processLoss: 10, damagedNotReturned: 0, overReceiptPct: 2 })
  check('same item: 590 received + 10 loss settle 600', same.problem === null && same.settled === 600, same)
  const parts = spreadOverChallans([{ id: 'c1', out: 5 }, { id: 'c2', out: 5 }], { inputUsed: 7, unworked: 0, processLoss: 0, damagedInput: 0, received: 7, damagedNotReturned: 0 }, true)
  check('E1: 7 back on two challans of 5 settle the oldest first: 5, then 2', parts.length === 2 && parts[0].settled === 5 && parts[1].settled === 2 && parts[1].received === 2, parts)
  const s3Loss = lossAgainstNorm({ processLoss: 6, processed: 982, normPct: 1, places: 3 })
  check('loss allowed: S3 lost 6 m of 982 m worked, 1% allows 9.82 m — all within, no excess', s3Loss.allowed === 9.82 && s3Loss.excess === 0 && s3Loss.within === 6, s3Loss)
  const pcsLoss = lossAgainstNorm({ processLoss: 5, processed: 100, normPct: 1, places: 0 })
  check('5 pieces lost of 100 worked, 1% allows 1: 4 pieces are excess loss', pcsLoss.allowed === 1 && pcsLoss.excess === 4 && pcsLoss.within === 1, pcsLoss)
  const roundDown = lossAgainstNorm({ processLoss: 2, processed: 150, normPct: 1, places: 0 })
  check('…in whole pieces: 1% of 150 allows 1 piece, not 1.5', roundDown.allowed === 1 && roundDown.excess === 1, roundDown)

  // ── S1: embroidery, same item, inspected ──
  console.log('\nS1 — embroidery on front panels, inspected (receive, inspect, rework)')
  const o1 = await order({ operationId: emb.id, lossNormPct: 0.5, lines: [{ inputItemId: panel, plannedQty: 600 }] })
  const c1 = await send(o1.id, panel, 600)
  const ol1 = o1.lines[0].id
  const qBefore = await bal(panel, store, 'Q')
  const noPaper = await call('POST', RCV, { jobWorkerId: A.supplier.id, requestId: rid(), lines: [{ orderLineId: ol1, receivedQty: 590, warehouseId: store }] })
  check('their challan number is asked for (or why there is none)', noPaper.status === 400, [noPaper.status, noPaper.body?.message])
  const yesterday = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10)
  const backDated = await receive([{ orderLineId: ol1, receivedQty: 10, warehouseId: store }], { returnDate: yesterday })
  check('E25: a receipt dated before the last movement of that item there is refused', backDated.status === 400 && backDated.body?.code === 'BEFORE_LAST_MOVEMENT', [backDated.status, backDated.body?.code])
  const other = await call('POST', RCV, { jobWorkerId: B.supplier.id, theirChallanNo: `ZZ-B-${Date.now()}`, requestId: rid(), lines: [{ orderLineId: ol1, receivedQty: 10, warehouseId: store }] })
  check("E5: a receipt from Unit B cannot settle Unit A's order", other.status === 400 && other.body?.code === 'WRONG_JOB_WORKER', [other.status, other.body?.code])
  const wrongItem = await receive([{ orderLineId: ol1, cameBackItemId: cloth, receivedQty: 10, warehouseId: store }])
  check('E4: another item or size back on a same-item line is refused', wrongItem.status === 400 && wrongItem.body?.code === 'ITEM_DIFFERS', [wrongItem.status, wrongItem.body?.code])
  // Each line's store is checked on the server (code review): in use, ours, not a job worker's, not transit.
  const intoUnit = await receive([{ orderLineId: ol1, receivedQty: 10, warehouseId: A.store.id }])
  check("goods back cannot come into a job worker's store", intoUnit.status === 400 && intoUnit.body?.code === 'BAD_WAREHOUSE', [intoUnit.status, intoUnit.body?.code])
  const transitStore = await prisma.warehouse.findFirst({ where: { kind: 'TRANSIT', isActive: true }, select: { id: true, name: true } })
  if (transitStore) {
    const intoTransit = await receive([{ orderLineId: ol1, receivedQty: 10, warehouseId: transitStore.id }])
    check(`…nor into a transit store (${transitStore.name})`, intoTransit.status === 400 && intoTransit.body?.code === 'BAD_WAREHOUSE', [intoTransit.status, intoTransit.body?.code])
  } else console.log('SKIP  no transit store on the demo (not counted)')
  const unusedStore = await prisma.warehouse.findFirst({ where: { isActive: false, kind: { notIn: ['JOB_WORK', 'TRANSIT'] }, jobWorkerId: null }, select: { id: true, name: true } })
  if (unusedStore) {
    const intoUnused = await receive([{ orderLineId: ol1, receivedQty: 10, warehouseId: unusedStore.id }])
    check(`…nor into a store no longer in use (${unusedStore.name})`, intoUnused.status === 400 && intoUnused.body?.code === 'BAD_WAREHOUSE', [intoUnused.status, intoUnused.body?.code])
  } else console.log('SKIP  no store switched off on the demo (not counted)')
  const tooMuch = await receive([{ orderLineId: ol1, receivedQty: 595, processLossQty: 10, warehouseId: store }])
  check('settling more than is out (605 of 600) is refused', tooMuch.status === 400 && tooMuch.body?.code === 'OVER_RETURN', [tooMuch.status, tooMuch.body?.code])
  const twiceId = rid()
  const r1 = await receive([{ orderLineId: ol1, receivedQty: 590, theirQty: 590, warehouseId: store }], { requestId: twiceId })
  const r1again = await receive([{ orderLineId: ol1, receivedQty: 590, theirQty: 590, warehouseId: store }], { requestId: twiceId })
  check('S1: 590 received, their challan 590', r1.status === 201 && r1.body?.data?.receipts?.length === 1, [r1.status, r1.body?.message])
  if (!okay(r1)) return
  check('E26: the same request again saves nothing more, and gets the same receipt', r1again.status === 200 && r1again.body?.repeat === true && r1again.body?.data?.receipts?.[0]?.returnNumber === r1.body.data.receipts[0].returnNumber, [r1again.status, r1again.body?.repeat])
  const ret1 = r1.body.data.receipts[0].id as string
  const line1 = await prisma.jobWorkReturnLine.findFirstOrThrow({ where: { returnId: ret1 } })
  check('it waits for inspection: 590 in the hold as grade Q, not usable', (await bal(panel, store, 'Q')) - qBefore === 590 && line1.inspectionStatus === 'TO_INSPECT', { q: (await bal(panel, store, 'Q')) - qBefore, status: line1.inspectionStatus })
  // What the input left the unit's floor at (the running average there), from every part of the movement out.
  const usedAt = async (returnId: string) => {
    const rows = await prisma.stockLedger.findMany({ where: { referenceType: 'JOB_WORK_RETURN', referenceId: returnId, warehouseId: A.store.id, outQty: { gt: 0 } }, select: { outQty: true, unitRate: true } })
    const qty = rows.reduce((t, r) => t + Number(r.outQty), 0)
    return qty > 0 ? rows.reduce((t, r) => t + Number(r.outQty) * Number(r.unitRate), 0) / qty : 0
  }
  // Nothing lost: each of the 590 carries what was used for it, to four places.
  const sentAt = round4(round2(590 * (await usedAt(ret1))) / 590)
  check(`R25: its value per piece is frozen at what was used for it (₹${sentAt})`, sentAt > 0 && Number(line1.valuePerUnit) === sentAt, [line1.valuePerUnit, sentAt])
  check('10 are still out on the order line', (await pendingOf(ol1))?.pending === 10, (await pendingOf(ol1))?.pending)
  check('the message says it waits to be inspected', /inspected/.test(r1.body?.message ?? ''), r1.body?.message)

  // Grade Q leaves only by inspection (§8.1 decision 4): every way out, while 590 wait.
  console.log('\nGrade Q ("To inspect") cannot leave the hold')
  const viaTransfer = await call('POST', '/inventory/transfers', { fromWarehouseId: store, toWarehouseId: A.store.id, lines: [{ itemId: panel, qty: 1, grade: 'Q' }] })
  check('a transfer cannot name grade Q', viaTransfer.status === 400, [viaTransfer.status, viaTransfer.body?.code])
  const viaCount = await call('POST', '/inventory/adjustments', { warehouseId: store, reason: 'ZZTEST should be refused', lines: [{ itemId: panel, countedQty: 0, grade: 'Q' }] })
  check('a stock count or adjustment cannot name grade Q', viaCount.status === 400, [viaCount.status, viaCount.body?.code])
  const viaDc = await call('POST', '/sales/challans', { lines: [{ itemId: panel, qty: 1, grade: 'Q' }] })
  check('a delivery challan cannot name grade Q', viaDc.status === 400 && JSON.stringify(viaDc.body?.errors ?? '').includes('grade'), [viaDc.status, viaDc.body?.code])
  const aHere = await bal(panel, store, 'A')
  const viaSend = await call('POST', JW, { jobWorkerId: A.supplier.id, operationId: wash.id, fromWarehouseId: store, lines: [{ itemId: panel, qty: aHere + 5 }] })
  check('job work cannot send it: only good stock goes, so more than the good stock is refused', viaSend.status >= 400 && (await bal(panel, store, 'Q')) - qBefore === 590, [viaSend.status, viaSend.body?.code])
  const [free] = await prisma.$queryRaw<{ n: number }[]>`select count(*)::int n from ld_erp.stock_ledger s join ld_erp.warehouses w on w.id = s."warehouseId" where s.grade = 'Q' and ${offeredSql()}`
  check('free stock (requisitions, holds, issue, the MO material plan) never counts grade Q', free.n === 0, free)

  // Grade Q in the value (§8.1 decision 4): in closing stock, and "To inspect" in the Stock Summary.
  const day = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10)
  const [qValue] = await prisma.$queryRaw<{ v: number }[]>`
    select coalesce(sum((s."inQty" - s."outQty") * coalesce(s."unitRate", 0)), 0)::float8 v from ld_erp.stock_ledger s join ld_erp.items i on i.id = s."itemId"
    where s.ownership = 'OWNED' and s.grade = 'Q' and i.type::text <> 'FIXED_ASSET'`
  const [notQ] = await prisma.$queryRaw<{ v: number }[]>`
    select coalesce(sum((s."inQty" - s."outQty") * coalesce(s."unitRate", 0)), 0)::float8 v from ld_erp.stock_ledger s join ld_erp.items i on i.id = s."itemId"
    where s.ownership = 'OWNED' and s.grade <> 'Q' and i.type::text <> 'FIXED_ASSET'`
  const books = await inventoryValue(prisma, day)
  check(`closing stock in the books counts what waits for inspection (₹${round2(qValue.v)} of it)`, qValue.v > 0 && Math.abs(books - round2(notQ.v + qValue.v)) < 0.02, { books, withoutQ: round2(notQ.v), q: round2(qValue.v) })
  const summary = (await call('GET', `/reports/stock-summary/run?warehouseId=${store}&parentItemId=${panel}`)).body?.data
  const panelRow = (summary?.rows ?? []).find((r: any) => r.owner === 'Ours' && r.brand === 'Central' && r.size === '')
  const qHere = await bal(panel, store, 'Q')
  check(
    `Stock Summary: the panels waiting show as "To inspect" (${qHere}), apart from rejected, and are not free`,
    summary?.columns?.some((c: any) => c.key === 'toInspect' && c.label === 'To inspect') && panelRow?.toInspect === qHere && panelRow?.held === (await bal(panel, store, 'R')) && panelRow?.free === round3(Math.max(0, panelRow.good - (panelRow.reserved ?? 0))),
    panelRow && { toInspect: panelRow.toInspect, held: panelRow.held, good: panelRow.good, free: panelRow.free },
  )
  const [rowValue] = await prisma.$queryRaw<{ all: number; q: number }[]>`
    select coalesce(sum((s."inQty" - s."outQty") * coalesce(s."unitRate", 0)), 0)::float8 "all",
           coalesce(sum((s."inQty" - s."outQty") * coalesce(s."unitRate", 0)) filter (where s.grade = 'Q'), 0)::float8 q
    from ld_erp.stock_ledger s
    where s."itemId" = ${panel} and s."warehouseId" = ${store} and s.ownership = 'OWNED' and s."sizeId" is null and s."brandId" is null`
  check(
    `…their value (₹${round2(rowValue.q)}) is in the row's value, and the report says so`,
    panelRow != null && rowValue.q > 0 && Math.abs(panelRow.value - round2(rowValue.all)) < 0.01 && (summary?.analysis?.insights ?? []).some((s: string) => /waiting to be inspected \("To inspect"\): it is in the stock value/.test(s)),
    { row: panelRow?.value, ledger: round2(rowValue.all), q: round2(rowValue.q), insights: summary?.analysis?.insights },
  )
  for (const doc of ['MATERIAL_REQUISITION', 'STOCK_TRANSFER', 'DELIVERY_CHALLAN', 'STOCK_ADJUSTMENT', 'STOCK_COUNT', 'SAMPLING', 'CUSTOMER_RETURN', 'CUTTING']) {
    const refused = await prisma
      .$transaction(async (tx) => {
        await recordMovement(tx, { itemId: panel, warehouseId: store, transactionType: 'ADJUSTMENT', direction: 'OUT', qty: 1, grade: 'Q', referenceType: doc, referenceId: 'zz-check' })
        throw new Error('ROLLBACK_EXPECTED_NOT_REACHED')
      })
      .then(() => null, (e: any) => e?.code ?? e?.message)
    check(`any stock leaving as grade Q on a ${doc.toLowerCase().replace(/_/g, ' ')} is refused`, refused === 'TO_INSPECT', refused)
  }
  const qPkg = await prisma.stockPackage.findFirst({ where: { grade: 'Q', status: 'IN_STOCK' }, select: { id: true, warehouseId: true } })
  if (qPkg) {
    const scanIssue = await call('POST', `/packages/${qPkg.id}/issue`, { mrId: 'zz', lineId: 'zz', qty: 0.001 })
    check('a sticker waiting for inspection cannot be issued by scan', scanIssue.status === 409 && scanIssue.body?.code === 'TO_INSPECT', [scanIssue.status, scanIssue.body?.code])
    const scanMove = await call('POST', `/packages/${qPkg.id}/transfer`, { toWarehouseId: A.store.id, qty: 0.001 })
    check('…nor moved by scan', scanMove.status === 409 && scanMove.body?.code === 'TO_INSPECT', [scanMove.status, scanMove.body?.code])
  } else console.log('SKIP  no sticker graded Q on the demo to scan (not counted)')

  // Inspect (R27–R29).
  console.log('\nInspection (R27–R29)')
  const inspect = (lines: Array<Record<string, unknown>>, requestId = rid()) => call('POST', `${RCV}/inspections`, { returnId: ret1, requestId, lines })
  const checksOk = [{ check: 'Position', ok: true }, { check: 'Colour', ok: true }]
  const missing = await inspect([{ returnLineId: line1.id, inspectedQty: 590, passedQty: 590 }])
  check("R28: the process's checklist has to be answered", missing.status === 400 && missing.body?.code === 'CHECKS_MISSING', [missing.status, missing.body?.code])
  const badFail = await inspect([{ returnLineId: line1.id, inspectedQty: 590, passedQty: 590, checks: [{ check: 'Position', ok: false }, { check: 'Colour', ok: true }] }])
  check('…and a failed check says on how many, and why', badFail.status === 400 && badFail.body?.code === 'CHECK_FAILURE_REASON', [badFail.status, badFail.body?.code])
  const notAdding = await inspect([{ returnLineId: line1.id, inspectedQty: 590, passedQty: 570, checks: checksOk }])
  check('R27: every piece inspected ends in one place', notAdding.status === 400 && notAdding.body?.code === 'INSPECTION_NOT_ACCOUNTED', [notAdding.status, notAdding.body?.code])
  const noReason = await inspect([{ returnLineId: line1.id, inspectedQty: 590, passedQty: 584, rejectedQty: 6, checks: checksOk }])
  check('rejected pieces need a loss reason', noReason.status === 400 && noReason.body?.code === 'REJECT_REASON', [noReason.status, noReason.body?.code])
  const noDamageReason = await inspect([{ returnLineId: line1.id, inspectedQty: 590, passedQty: 588, damagedQty: 2, checks: checksOk }])
  check('…and so do damaged pieces', noDamageReason.status === 400 && noDamageReason.body?.code === 'DAMAGE_REASON', [noDamageReason.status, noDamageReason.body?.code])
  const wrongKind = await inspect([{ returnLineId: line1.id, inspectedQty: 590, passedQty: 584, rejectedQty: 6, rejectReasonId: fabricOnly.id, checks: checksOk }])
  check('a reason for fabric only cannot be picked for pieces', wrongKind.status === 400 && wrongKind.body?.code === 'REASON_KIND', [wrongKind.status, wrongKind.body?.code])
  const offReason = await inspect([{ returnLineId: line1.id, inspectedQty: 590, passedQty: 588, damagedQty: 2, damagedReasonId: switchedOff.id, checks: checksOk }])
  check('a reason switched off in the master cannot be picked', offReason.status === 400 && offReason.body?.code === 'REASON_OFF', [offReason.status, offReason.body?.code])
  const passedIntoUnit = await inspect([{ returnLineId: line1.id, inspectedQty: 590, passedQty: 590, passedWarehouseId: A.store.id, checks: checksOk }])
  check("passed goods cannot go into a job worker's store either", passedIntoUnit.status === 400 && passedIntoUnit.body?.code === 'BAD_WAREHOUSE', [passedIntoUnit.status, passedIntoUnit.body?.code])
  if (transitStore) {
    const passedIntoTransit = await inspect([{ returnLineId: line1.id, inspectedQty: 590, passedQty: 590, passedWarehouseId: transitStore.id, checks: checksOk }])
    check('…nor into a transit store', passedIntoTransit.status === 400 && passedIntoTransit.body?.code === 'BAD_WAREHOUSE', [passedIntoTransit.status, passedIntoTransit.body?.code])
  }
  const offered = (await call('GET', `${RCV}/loss-reasons?kind=PIECES`)).body?.data ?? []
  check(
    'the picker offers active reasons for pieces (and both), never fabric-only or switched-off ones',
    offered.some((x: any) => x.id === workmanship.id && x.paidBy === 'VENDOR') && offered.some((x: any) => x.id === unitDamage.id) && !offered.some((x: any) => x.id === fabricOnly.id || x.id === switchedOff.id),
    offered.map((x: any) => x.name),
  )
  // Damaged pieces go to a scrap store (owner, 12 Dec 2026), made with the first of them when there is
  // none (14 Dec 2026). Tried in a transaction rolled back at the end: no store on the shared demo changes.
  const me = await prisma.user.findFirstOrThrow({ where: { email: globalThis.process.env.E2E_EMAIL }, select: { id: true } })
  const noScrap = await prisma
    .$transaction(async (tx) => {
      await tx.warehouse.updateMany({ where: { kind: 'SCRAP', isActive: true, jobWorkerId: null }, data: { isActive: false } })
      const data = inspectSchema.parse({ returnId: ret1, requestId: rid(), lines: [{ returnLineId: line1.id, inspectedQty: 590, passedQty: 588, damagedQty: 2, damagedReasonId: unitDamage.id, checks: checksOk }] })
      await inspectService(tx, data, me.id)
      const made = await tx.warehouse.findFirst({ where: { kind: 'SCRAP', isActive: true, jobWorkerId: null }, select: { id: true, name: true } })
      const held = made ? await tx.stockLedger.aggregate({ where: { warehouseId: made.id }, _sum: { inQty: true, outQty: true } }) : null
      throw Object.assign(new Error('ROLLBACK'), { result: { made, held: held ? Number(held._sum.inQty ?? 0) - Number(held._sum.outQty ?? 0) : null } })
    }, { timeout: 60_000, maxWait: 20_000 })
    .then(() => null, (e: any) => e?.result ?? { error: e?.code ?? e?.message })
  check('with no scrap store, damaged pieces are not refused: "Scrap Store" is made with them', /^Scrap Store( \d+)?$/.test(noScrap?.made?.name ?? ''), noScrap)
  check('…and the 2 damaged pieces are held in it', noScrap?.held === 2, noScrap)
  let scrapStore = await prisma.warehouse.findFirst({ where: { kind: 'SCRAP', isActive: true, jobWorkerId: null }, orderBy: { code: 'asc' }, select: { id: true, name: true } })
  if (!scrapStore) {
    const made = await call('POST', '/masters/warehouses', { name: 'ZZTEST Scrap Store', kind: 'SCRAP' })
    if (!okay(made)) throw new Error(`Could not make the ZZTEST scrap store: ${made.status} ${made.body?.message}`)
    scrapStore = { id: made.body.data.id as string, name: made.body.data.name as string }
  }
  const aBefore = await bal(panel, store, 'A')
  const rBefore = await bal(panel, store, 'R')
  const scrapBefore = await bal(panel, scrapStore.id, 'R')
  const qMid = await bal(panel, store, 'Q')
  const q1 = await inspect([
    {
      returnLineId: line1.id,
      inspectedQty: 590,
      passedQty: 570,
      reworkQty: 12,
      rejectedQty: 6,
      rejectReasonId: workmanship.id,
      damagedQty: 2,
      damagedReasonId: unitDamage.id,
      checks: [{ check: 'Position', ok: false, qty: 6, reason: 'Logo off centre' }, { check: 'Colour', ok: true }],
    },
  ])
  check('S1: 590 inspected — 570 passed, 12 rework, 6 rejected (workmanship), 2 damaged', q1.status === 201, [q1.status, q1.body?.message])
  if (!okay(q1)) return
  const q1Line = await prisma.jobWorkInspectionLine.findFirstOrThrow({ where: { inspectionId: q1.body.data.id }, select: { rejectReasonId: true, rejectPaidBy: true, damagedReasonId: true, damagedPaidBy: true } })
  check(
    'each rejected and damaged line records its loss reason and who pays: the job worker (VENDOR) for both',
    q1Line.rejectReasonId === workmanship.id && q1Line.rejectPaidBy === 'VENDOR' && q1Line.damagedReasonId === unitDamage.id && q1Line.damagedPaidBy === 'VENDOR',
    q1Line,
  )
  const delReason = await call('DELETE', `/masters/loss-reasons/${workmanship.id}?permanent=true`)
  check('a loss reason named on an inspection cannot be deleted for good: switch it off instead', delReason.status >= 400 && (await prisma.lossReason.count({ where: { id: workmanship.id } })) === 1, [delReason.status, delReason.body?.message])
  check(
    `R29: 570 into usable stock (grade A), 6 held as rejected (R), 12 stay in the hold, 2 to ${scrapStore.name} as rejected (R)`,
    (await bal(panel, store, 'A')) - aBefore === 570 && (await bal(panel, store, 'R')) - rBefore === 6 && qMid - (await bal(panel, store, 'Q')) === 578 && (await bal(panel, scrapStore.id, 'R')) - scrapBefore === 2,
    {
      a: (await bal(panel, store, 'A')) - aBefore,
      r: (await bal(panel, store, 'R')) - rBefore,
      q: qMid - (await bal(panel, store, 'Q')),
      scrap: (await bal(panel, scrapStore.id, 'R')) - scrapBefore,
    },
  )
  const damagedRow = await prisma.stockLedger.findFirst({ where: { referenceType: 'JOB_WORK_INSPECTION', referenceId: q1.body.data.id, itemId: panel, warehouseId: scrapStore.id, inQty: { gt: 0 } } })
  check(
    `the 2 damaged go to the scrap store at the value frozen for the debit note, ₹${round2(sentAt)} each, held as rejected`,
    damagedRow != null && Number(damagedRow.inQty) === 2 && damagedRow.grade === 'R' && Number(damagedRow.unitRate) === round2(Number(line1.valuePerUnit)),
    damagedRow && { qty: damagedRow.inQty, grade: damagedRow.grade, rate: damagedRow.unitRate, frozen: line1.valuePerUnit },
  )
  check('the save message says where the damaged went', new RegExp(`2 damaged, to ${scrapStore.name}`).test(q1.body?.message ?? ''), q1.body?.message)
  check('the receipt line is inspected', (await prisma.jobWorkReturnLine.findUniqueOrThrow({ where: { id: line1.id } })).inspectionStatus === 'INSPECTED')
  const e23 = await call('PATCH', `${JW}/returns/${ret1}/cancel`, { reason: 'ZZTEST should be refused' })
  check('E23: a receipt that has been inspected cannot be cancelled', e23.status === 409 && e23.body?.code === 'INSPECTED', [e23.status, e23.body?.code])
  const overInspect = await inspect([{ returnLineId: line1.id, inspectedQty: 1, passedQty: 1, checks: checksOk }])
  check('nothing more to inspect on it', overInspect.status === 409 && overInspect.body?.code === 'NOT_TO_INSPECT', [overInspect.status, overInspect.body?.code])

  // Rework (R32, R33, E6, E7).
  console.log('\nRework (R32, R33)')
  const held = ((await call('GET', `${RCV}/to-inspect?jobWorkerId=${A.supplier.id}`)).body?.data?.rework ?? []).find((x: any) => x.returnLineId === line1.id)
  check('the 12 are listed as held for rework, for round 1', held?.held === 12 && held?.nextRound === 1, held)
  const overRework = await call('POST', `${RCV}/${ret1}/rework`, { requestId: rid(), lines: [{ returnLineId: line1.id, qty: 13 }] })
  check('more than is held for rework is refused', overRework.status === 400 && overRework.body?.code === 'OVER_REWORK', [overRework.status, overRework.body?.code])
  const atUnitBefore = await bal(panel, A.store.id, 'A')
  const rw = await call('POST', `${RCV}/${ret1}/rework`, { requestId: rid(), lines: [{ returnLineId: line1.id, qty: 12 }] })
  check('E6: Send back for rework makes a rework challan', rw.status === 201, [rw.status, rw.body?.message])
  if (!okay(rw)) return
  const rwChallan = await prisma.jobWorkChallan.findUniqueOrThrow({ where: { id: rw.body.data.id }, include: { lines: true } })
  check('…on the same order line, round 1, naming the receipt, from the hold to Unit A', rwChallan.purpose === 'REWORK' && rwChallan.reworkOfReturnId === ret1 && rwChallan.lines[0].reworkRound === 1 && rwChallan.lines[0].orderLineId === ol1 && (await bal(panel, A.store.id, 'A')) - atUnitBefore === 12, { purpose: rwChallan.purpose, round: rwChallan.lines[0].reworkRound })
  // Until the CA answers (docs/15 §9 E): the first challan's GST dates, and named after it.
  const firstLine = await prisma.jobWorkChallanLine.findUniqueOrThrow({ where: { id: c1.lines[0].id }, select: { gstBaseDate: true, gstReturnBy: true } })
  const sameDates = (l: { gstBaseDate: Date | null; gstReturnBy: Date | null }) => l.gstBaseDate?.getTime() === firstLine.gstBaseDate?.getTime() && l.gstReturnBy?.getTime() === firstLine.gstReturnBy?.getTime()
  check(`the rework challan keeps ${c1.challanNumber}'s GST dates (return by ${firstLine.gstReturnBy?.toISOString().slice(0, 10)})`, firstLine.gstReturnBy != null && sameDates(rwChallan.lines[0]), { first: firstLine, rework: { base: rwChallan.lines[0].gstBaseDate, by: rwChallan.lines[0].gstReturnBy } })
  const rwPrint = (await call('GET', `${JW}/${rwChallan.id}/print`)).body?.data?.challan
  check(`…and prints "Rework of ${c1.challanNumber}"`, rwPrint?.reworkOf === c1.challanNumber && (rwChallan.notes ?? '').startsWith(`Rework of ${c1.challanNumber}`), [rwPrint?.reworkOf, rwChallan.notes])
  const o1Now = (await call('GET', `${ORD}/${o1.id}`)).body?.data
  check('rework is not counted as sent again: the order still shows 600 sent', o1Now?.lines?.[0]?.sentQty === 600, o1Now?.lines?.[0]?.sentQty)
  const cancelQ1 = await call('PATCH', `${RCV}/inspections/${q1.body.data.id}/cancel`, { reason: 'ZZTEST should be refused' })
  check('R31: the inspection cannot be cancelled once its rework went back', cancelQ1.status === 409 && cancelQ1.body?.code === 'REWORK_SENT', [cancelQ1.status, cancelQ1.body?.code])
  // The 12 reworked come back before the original's last 10: rework and first-time goods are kept apart (R32).
  const firstOut = async () => (await pendingOf(ol1))?.challanLines?.find((c: any) => c.id === c1.lines[0].id)?.out ?? 0
  const outBefore = await firstOut()
  const unnamed = await receive([{ orderLineId: ol1, receivedQty: 12, warehouseId: store }])
  // The rework went on its stickers (B5): a receive by quantity alone is refused for that first, else for not naming the challan.
  check(
    `with ${outBefore} of ${c1.challanNumber} still out beside the rework challan, a receive that does not say which is refused`,
    outBefore === 10 && unnamed.status === 400 && (unnamed.body?.code === 'NAME_CHALLAN' || unnamed.body?.code === 'STICKERS_EXPECTED'),
    [outBefore, unnamed.status, unnamed.body?.code, unnamed.body?.message],
  )
  const back = await receive([{ orderLineId: ol1, challanLineId: rwChallan.lines[0].id, receivedQty: 12, warehouseId: store, ...onStickers(await backOnStickers(rwChallan.lines[0].id)) }])
  check(
    `the 12 come back on the rework challan, into the hold again, and ${c1.challanNumber} still has its 10 out`,
    back.status === 201 && back.body?.data?.receipts?.[0]?.challanNumber === rwChallan.challanNumber && (await firstOut()) === 10,
    [back.status, back.body?.message, await firstOut()],
  )
  const backLine = okay(back) ? await prisma.jobWorkReturnLine.findFirstOrThrow({ where: { returnId: back.body.data.receipts[0].id } }) : null
  await setPref({ jobWorkReworkRounds: 1 })
  try {
    const limited = okay(back) ? await call('POST', `${RCV}/inspections`, { returnId: back.body.data.receipts[0].id, requestId: rid(), lines: [{ returnLineId: backLine!.id, inspectedQty: 12, passedQty: 10, reworkQty: 2, checks: checksOk }] }) : back
    check('E7: with one rework round allowed, round-1 pieces cannot go for rework again: reject or B-grade', limited.status === 400 && limited.body?.code === 'REWORK_LIMIT', [limited.status, limited.body?.code])
  } finally {
    await setPref({ jobWorkReworkRounds: 2 })
  }
  const passed = okay(back) ? await call('POST', `${RCV}/inspections`, { returnId: back.body.data.receipts[0].id, requestId: rid(), lines: [{ returnLineId: backLine!.id, inspectedQty: 12, passedQty: 11, reworkQty: 1, checks: checksOk }] }) : back
  check('S1 step 4: on their second inspection 11 pass, 1 goes for rework again', passed.status === 201, [passed.status, passed.body?.message])
  if (okay(passed)) {
    const rw2 = await call('POST', `${RCV}/${back.body.data.receipts[0].id}/rework`, { requestId: rid(), lines: [{ returnLineId: backLine!.id, qty: 1 }] })
    const rw2Challan = okay(rw2) ? await prisma.jobWorkChallan.findUniqueOrThrow({ where: { id: rw2.body.data.id }, include: { lines: true } }) : null
    const rw2Print = rw2Challan ? (await call('GET', `${JW}/${rw2Challan.id}/print`)).body?.data?.challan : null
    check(
      `round 2 is still a rework of ${c1.challanNumber}, with its GST dates`,
      rw2Challan?.lines[0]?.reworkRound === 2 && sameDates(rw2Challan.lines[0]) && rw2Print?.reworkOf === c1.challanNumber,
      [rw2.status, rw2.body?.message, rw2Challan?.lines[0]?.reworkRound, rw2Print?.reworkOf],
    )
    // Tidy: the 1 comes back and passes.
    if (rw2Challan) {
      const back2 = await receive([{ orderLineId: ol1, challanLineId: rw2Challan.lines[0].id, receivedQty: 1, warehouseId: store, ...onStickers(await backOnStickers(rw2Challan.lines[0].id)) }])
      const back2Line = okay(back2) ? await prisma.jobWorkReturnLine.findFirstOrThrow({ where: { returnId: back2.body.data.receipts[0].id } }) : null
      if (back2Line) {
        // Back from round 2 (rework limit 2): a third rework of the same piece is refused.
        const third = await call('POST', `${RCV}/inspections`, { returnId: back2.body.data.receipts[0].id, requestId: rid(), lines: [{ returnLineId: back2Line.id, inspectedQty: 1, passedQty: 0, reworkQty: 1, checks: checksOk }] })
        check('a third rework of the same piece is still refused: reject it or take it as B-grade', third.status === 400 && third.body?.code === 'REWORK_LIMIT', [third.status, third.body?.code])
        await call('POST', `${RCV}/inspections`, { returnId: back2.body.data.receipts[0].id, requestId: rid(), lines: [{ returnLineId: back2Line.id, inspectedQty: 1, passedQty: 1, checks: checksOk }] })
      }
    }
  }

  // ── Phase 4: what a charge is counted in (docs/15 §15.2) ──
  check(
    'Phase 4: a charge counts pieces; dozens; or, per metre or kg, the input the pieces used (610 sets at 0.625 a metre = 976 m)',
    chargeQty('PER_PIECE', 570, 1) === 570 && chargeQty('PER_DOZEN', 600, 1) === 50 && chargeQty('PER_METRE', 610, 0.625) === 976 && chargeQty('PER_KG', 40, 1) === 40,
    [chargeQty('PER_PIECE', 570, 1), chargeQty('PER_DOZEN', 600, 1), chargeQty('PER_METRE', 610, 0.625), chargeQty('PER_KG', 40, 1)],
  )

  // ── S3: cutting, converting ──
  console.log('\nS3 — cutting 1,000 m into sets (converting)')
  const o3 = await order({ operationId: cut.id, lossNormPct: 1, lines: [{ inputItemId: cloth, plannedQty: 1000, outputItemId: cutSet, yieldPerInput: 0.625 }] })
  await send(o3.id, cloth, 1000)
  const ol3 = o3.lines[0].id
  const overYield = await receive([{ orderLineId: ol3, receivedQty: 640, unworkedQty: 18, processLossQty: 6, warehouseId: store }])
  check('E3 at save: 640 sets from what is out is more than the yield allows — refused', overYield.status === 400 && overYield.body?.code === 'OVER_YIELD', [overYield.status, overYield.body?.code])
  const clothBefore = await bal(cloth, store, 'A')
  const r3 = await receive([{ orderLineId: ol3, receivedQty: 610, unworkedQty: 18, processLossQty: 6, warehouseId: store }])
  check('S3: 610 sets + 18 m unworked + 6 m loss settle all 1,000 m', r3.status === 201 && r3.body?.data?.receipts?.[0]?.challanStatus === 'CLOSED', [r3.status, r3.body?.message])
  if (!okay(r3)) return
  const line3 = await prisma.jobWorkReturnLine.findFirstOrThrow({ where: { returnId: r3.body.data.receipts[0].id } })
  check('S3: each set is worth (976 + 6) × ₹180 ÷ 610 = ₹289.7705 (four places)', Number(line3.valuePerUnit) === 289.7705, line3.valuePerUnit)
  const in3 = await prisma.stockLedger.findMany({ where: { referenceType: 'JOB_WORK_RETURN', referenceId: r3.body.data.receipts[0].id, itemId: cutSet, inQty: { gt: 0 } }, select: { inQty: true, unitRate: true } })
  const in3Value = round2(in3.reduce((t, r) => t + Number(r.inQty) * Number(r.unitRate), 0))
  check('…and the 610 sets come into stock at exactly (976 + 6) × ₹180 = ₹1,76,760.00', in3Value === 176760, { in3Value, rows: in3.map((r) => `${r.inQty} @ ${r.unitRate}`) })
  check('…the 18 m unworked are back in the store as fabric', round3((await bal(cloth, store, 'A')) - clothBefore) === 18, round3((await bal(cloth, store, 'A')) - clothBefore))
  const inspect3 = (requestId = rid()) => call('POST', `${RCV}/inspections`, { returnId: r3.body.data.receipts[0].id, requestId, lines: [{ returnLineId: line3.id, inspectedQty: 610, passedQty: 608, damagedQty: 2, damagedReasonId: unitDamage.id }] })
  const q3 = await inspect3()
  check('S3: inspected — 608 passed, 2 damaged', q3.status === 201, [q3.status, q3.body?.message])
  if (okay(q3)) {
    const dmg = await prisma.stockLedger.findFirst({ where: { referenceType: 'JOB_WORK_INSPECTION', referenceId: q3.body.data.id, warehouseId: scrapStore.id, inQty: { gt: 0 } } })
    // Damaged leave the hold first, at the value frozen for the debit note; passed leave last and take the remainder.
    check(
      'D1: the 2 damaged sets go to the scrap store at ₹289.77 each (₹579.54, the frozen ₹289.7705), not at the ₹180 metre rate',
      dmg != null && Number(dmg.inQty) === 2 && Number(dmg.unitRate) === 289.77 && round2(Number(dmg.inQty) * Number(dmg.unitRate)) === 579.54,
      dmg && { rate: dmg.unitRate },
    )
    const [hold3] = await prisma.$queryRaw<{ qty: number; value: number }[]>`
      select coalesce(sum(s."inQty" - s."outQty"), 0)::float8 qty, coalesce(sum((s."inQty" - s."outQty") * coalesce(s."unitRate", 0)), 0)::float8 value
      from ld_erp.stock_ledger s where s."itemId" = ${cutSet} and s."warehouseId" = ${store} and s.ownership = 'OWNED' and s.grade = 'Q'`
    const passed3 = await prisma.stockLedger.findMany({ where: { referenceType: 'JOB_WORK_INSPECTION', referenceId: q3.body.data.id, warehouseId: store, grade: 'A', inQty: { gt: 0 } }, select: { inQty: true, unitRate: true } })
    const passed3Value = round2(passed3.reduce((t, r) => t + Number(r.inQty) * Number(r.unitRate), 0))
    // Phase 4 (R30, R46): the 608 passed sets earn the cutting charge — per set, or per metre on the input they
    // used (608 ÷ 0.625 = 972.8 m) — and carry it into their stock value; the 2 damaged, the job worker's fault, earn none.
    const o3Terms = await prisma.jobWorkOrder.findUniqueOrThrow({ where: { id: o3.id }, select: { rate: true, rateBasis: true } })
    const o3Rate = Number(o3Terms.rate ?? 0)
    const o3Qty = o3Terms.rateBasis === 'PER_METRE' ? 972.8 : 608
    const charges3 = await prisma.jobWorkCharge.findMany({ where: { inspectionLine: { inspectionId: q3.body.data.id } } })
    const charge3 = round2(o3Qty * o3Rate)
    check(
      `Phase 4: one charge, on the 608 passed only: ${o3Qty} ${o3Terms.rateBasis === 'PER_METRE' ? 'm' : 'sets'} × ₹${o3Rate} = ₹${charge3}, all of it into stock value`,
      o3Rate > 0 && charges3.length === 1 && Number(charges3[0].pieces) === 608 && Number(charges3[0].qty) === o3Qty && Number(charges3[0].amount) === charge3 && Number(charges3[0].valueAdded) === charge3 && charges3[0].grade === 'A',
      charges3.map((c) => ({ pieces: c.pieces, qty: c.qty, amount: c.amount, added: c.valueAdded, grade: c.grade })),
    )
    check(
      `…the 608 passed leave last with the paisa remainder, plus the charge: ₹${passed3Value} = ₹1,76,760.00 − ₹579.54 + ₹${charge3}, and nothing is left in the hold`,
      round2(passed3Value + 579.54 - charge3) === 176760 && Math.abs(hold3.qty) < 0.0005 && Math.abs(hold3.value) < 0.005,
      { passed3Value, hold3 },
    )
    const dmg3 = await prisma.jobWorkProposal.findMany({ where: { inspectionLine: { inspectionId: q3.body.data.id } } })
    check(
      'D1: the 2 damaged sets the job worker pays for are proposed for a debit note at 2 × ₹289.7705 = ₹579.54, not 2 × ₹180',
      dmg3.length === 1 && dmg3[0].kind === 'DAMAGED' && Number(dmg3[0].qty) === 2 && Number(dmg3[0].valuePerUnit) === 289.7705 && Number(dmg3[0].amount) === 579.54 && dmg3[0].warehouseId === scrapStore.id,
      dmg3.map((p) => ({ kind: p.kind, qty: p.qty, value: p.valuePerUnit, amount: p.amount })),
    )
    const undo = await call('PATCH', `${RCV}/inspections/${q3.body.data.id}/cancel`, { reason: 'ZZTEST counted wrong' })
    check('R31: an inspection whose goods have not moved on can be cancelled: back in the hold', okay(undo) && (await prisma.jobWorkReturnLine.findUniqueOrThrow({ where: { id: line3.id } })).inspectionStatus === 'TO_INSPECT', [undo.status, undo.body?.message])
    const left3 = {
      charges: await prisma.jobWorkCharge.count({ where: { inspectionLine: { inspectionId: q3.body.data.id } } }),
      proposals: await prisma.jobWorkProposal.count({ where: { inspectionLine: { inspectionId: q3.body.data.id } } }),
    }
    check('…and its charge and its debit-note proposal go with it', left3.charges === 0 && left3.proposals === 0, left3)
    const again = await inspect3()
    check('…and inspected again', again.status === 201, [again.status, again.body?.message])
  }

  // ── The review's example: 300 panels from ₹8,000 of fabric add up to ₹8,000 ──
  const o300 = await order({ operationId: cut.id, lossNormPct: 1, lines: [{ inputItemId: panelFabric, plannedQty: 40, outputItemId: cutSet, yieldPerInput: 7.5 }] })
  await send(o300.id, panelFabric, 40)
  const r300 = await receive([{ orderLineId: o300.lines[0].id, receivedQty: 300, warehouseId: store }])
  if (okay(r300)) {
    const l300 = await prisma.jobWorkReturnLine.findFirstOrThrow({ where: { returnId: r300.body.data.receipts[0].id }, select: { id: true, valuePerUnit: true } })
    const in300 = await prisma.stockLedger.findMany({ where: { referenceType: 'JOB_WORK_RETURN', referenceId: r300.body.data.receipts[0].id, itemId: cutSet, inQty: { gt: 0 } }, select: { inQty: true, unitRate: true } })
    const value300 = round2(in300.reduce((t, r) => t + Number(r.inQty) * Number(r.unitRate), 0))
    check(
      `300 panels from 40 m at ₹200: ₹26.6667 each (four places), and in stock at ₹8,000.00 exactly (${in300.map((r) => `${Number(r.inQty)} at ₹${Number(r.unitRate)}`).join(' + ')})`,
      Number(l300.valuePerUnit) === 26.6667 && value300 === 8000,
      { each: l300.valuePerUnit, value300 },
    )
    // Tidy: they pass.
    await call('POST', `${RCV}/inspections`, { returnId: r300.body.data.receipts[0].id, requestId: rid(), lines: [{ returnLineId: l300.id, inspectedQty: 300, passedQty: 300 }] })
  } else check('300 panels back from 40 m', false, [r300.status, r300.body?.message])

  // ── E1, E2, E27: several challans, oldest first; their count; two clerks at once ──
  console.log('\nSeveral challans, their count, and two receipts at once (E1, E2, E27)')
  const o4 = await order({ operationId: wash.id, lines: [{ inputItemId: panel, plannedQty: 10 }] })
  const ca = await send(o4.id, panel, 5)
  const cb = await send(o4.id, panel, 5)
  const ol4 = o4.lines[0].id
  const r4 = await receive([{ orderLineId: ol4, receivedQty: 7, theirQty: 8, warehouseId: store }])
  const parts4 = okay(r4) ? r4.body.data.receipts : []
  check('E1: 7 back settle the oldest challan (5) and 2 of the next: one receipt each', parts4.length === 2 && parts4[0].challanNumber === ca.challanNumber && parts4[0].challanStatus === 'CLOSED' && parts4[1].challanNumber === cb.challanNumber, parts4)
  check('E2: their challan says 8, 7 counted — said, and held against the job worker', /Short in transit: their challan says 8/.test(r4.body?.message ?? '') && round3((await prisma.jobWorkReturnLine.aggregate({ where: { orderLineId: ol4 }, _sum: { theirQty: true } }))._sum.theirQty as any) === 8, r4.body?.message)
  check('no inspection on this process: received counts as usable straight away', parts4.length > 0 && (await prisma.jobWorkReturnLine.count({ where: { orderLineId: ol4, inspectionStatus: 'TO_INSPECT' } })) === 0)
  const [x, y] = await Promise.all([receive([{ orderLineId: ol4, receivedQty: 3, warehouseId: store }]), receive([{ orderLineId: ol4, receivedQty: 3, warehouseId: store }])])
  check('E27: two receipts at once for the last 3: one goes, the other is refused', [x.status, y.status].sort().join() === '201,400', [x.status, x.body?.code, y.status, y.body?.code])

  // ── Oldest first stays inside one owner and one order (R20) ──
  // The same item out with Unit A three ways, the customer's and another order's sent first:
  // a receipt for our order settles only our order's challan.
  console.log('\nOldest first stays inside one owner and one order (R20)')
  const own = await makeJobWorkMo(call)
  const theirs = { ownership: 'CUSTOMER_OWNED', ownerCustomerId: own.customer.id }
  const units = (await call('GET', '/masters/uoms?limit=100&active=true')).body?.data ?? []
  const box = units.find((u: any) => /box|packet|bundle/i.test(u.name ?? ''))
  const cg = await call('POST', '/inventory/customer-grn', {
    customerId: own.customer.id,
    warehouseId: store,
    challanNumber: `ZZ-CG-${Date.now().toString().slice(-6)}`,
    notes: 'ZZTEST customer panels for the Phase 3 checks',
    action: 'SUBMIT',
    lines: [{ itemId: panel, challanQty: 4, receivedQty: 4, declaredUnitValue: 38, packUomId: box?.id, rolls: [{ meters: 4 }] }],
  })
  const cgQc = cg.body?.data?.id ? await call('POST', `/inventory/customer-grn/${cg.body.data.id}/inspect`, { lines: (cg.body.data.lines ?? []).map((l: any) => ({ lineId: l.id, rejectedQty: 0 })), inspectionNotes: 'ZZTEST', approve: true }) : cg
  check(`${own.customer.name}'s 4 front panels come in (Job Work In)`, cgQc.status === 200 && cgQc.body?.data?.status === 'POSTED', [cg.status, cg.body?.message, cgQc.status, cgQc.body?.message])
  const oTheirs = await order({ operationId: wash.id, moId: own.mo.id, lines: [{ inputItemId: panel, plannedQty: 4, ...theirs }] })
  // The customer's panels came in on a sticker: they go out on it, as Send out asks (audit, 23 Dec 2026).
  const theirRolls = cg.body?.data?.id ? await prisma.stockPackage.findMany({ where: { sourceType: 'CUSTOMER_GRN', sourceId: cg.body.data.id, status: 'IN_STOCK' }, select: { id: true, qty: true } }) : []
  // Earlier runs left older panels of the customer's on the rack: this run's own go first, with the store manager's reason.
  const sentTheirs = await call('POST', JW, { jobWorkerId: A.supplier.id, orderId: oTheirs.id, fromWarehouseId: store, fifoReason: "ZZTEST: this run's own panels", lines: [{ itemId: panel, qty: 4, ...theirs, ...(theirRolls.length ? { rolls: theirRolls.map((p) => ({ packageId: p.id, qty: Number(p.qty) })) } : {}) }] })
  check("…and go out to Unit A on the customer's order", sentTheirs.status === 201, [sentTheirs.status, sentTheirs.body?.message])
  const cTheirs = sentTheirs.body?.data as { id: string; challanNumber: string; lines: Array<{ id: string }> }
  const oOther = await order({ operationId: wash.id, lines: [{ inputItemId: panel, plannedQty: 3 }] })
  const cOther = await send(oOther.id, panel, 3)
  const oMine = await order({ operationId: wash.id, lines: [{ inputItemId: panel, plannedQty: 3 }] })
  const cMine = await send(oMine.id, panel, 3)
  const [olTheirs, olOther, olMine] = [oTheirs.lines[0].id, oOther.lines[0].id, oMine.lines[0].id]
  if (cTheirs?.lines?.length) {
    const onTheirs = await receive([{ orderLineId: olMine, challanLineId: cTheirs.lines[0].id, receivedQty: 1, warehouseId: store }])
    check("a receipt for our order cannot settle the customer's challan, even when named", onTheirs.status === 400 && onTheirs.body?.code === 'NOT_ON_ORDER', [onTheirs.status, onTheirs.body?.code])
  }
  const onOther = await receive([{ orderLineId: olMine, challanLineId: cOther.lines[0].id, receivedQty: 1, warehouseId: store }])
  check("…nor another order's challan", onOther.status === 400 && onOther.body?.code === 'NOT_ON_ORDER', [onOther.status, onOther.body?.code])
  const spill = await receive([{ orderLineId: olMine, receivedQty: 5, warehouseId: store }])
  check('5 back on our order of 3 is refused, not spread onto the older challans of others', spill.status === 400 && spill.body?.code === 'OVER_RETURN', [spill.status, spill.body?.code])
  const mine = await receive([{ orderLineId: olMine, receivedQty: 3, warehouseId: store }])
  check(
    'oldest first: 3 back on our order settle our own challan, though the other two went first',
    mine.status === 201 && mine.body?.data?.receipts?.length === 1 && mine.body.data.receipts[0].challanNumber === cMine.challanNumber,
    [mine.status, mine.body?.message, mine.body?.data?.receipts],
  )
  check("…and the customer's 4 and the other order's 3 are still out", (await pendingOf(olTheirs))?.pending === 4 && (await pendingOf(olOther))?.pending === 3, {
    theirs: (await pendingOf(olTheirs))?.pending,
    other: (await pendingOf(olOther))?.pending,
  })
  // Tidy: the other two come back, the customer's as theirs.
  await receive([{ orderLineId: olOther, receivedQty: 3, warehouseId: store }])
  const theirsBack = await receive([{ orderLineId: olTheirs, receivedQty: 4, warehouseId: store, ...(cTheirs?.lines?.length ? onStickers(await backOnStickers(cTheirs.lines[0].id)) : {}) }])
  const theirsRow = okay(theirsBack) ? await prisma.stockLedger.findFirst({ where: { referenceType: 'JOB_WORK_RETURN', referenceId: theirsBack.body.data.receipts[0].id, inQty: { gt: 0 } }, select: { ownership: true, ownerCustomerId: true } }) : null
  check("the customer's 4 come back as the customer's stock", theirsRow?.ownership === 'CUSTOMER_OWNED' && theirsRow?.ownerCustomerId === own.customer.id, [theirsBack.status, theirsBack.body?.message, theirsRow])

  // ── Excess loss: above the order's allowed loss % (the process's own), in what went out ──
  console.log('\nExcess loss: above the allowed process loss, for Phase 4; ITC-04 keeps it in losses')
  const o8 = await order({ operationId: wash.id, lossNormPct: 1, lines: [{ inputItemId: washPanel, plannedQty: 100 }] })
  const c8 = await send(o8.id, washPanel, 100)
  const r8 = await receive([{ orderLineId: o8.lines[0].id, receivedQty: 95, processLossQty: 5, warehouseId: store }])
  const line8 = okay(r8) ? await prisma.jobWorkReturnLine.findFirstOrThrow({ where: { returnId: r8.body.data.receipts[0].id } }) : null
  check(
    '95 back and 5 lost of 100 at 1% allowed: 1 within, 4 marked excess loss, and the receipt says so',
    line8 != null && Number(line8.wastedQty) === 5 && Number(line8.excessLossQty) === 4 && /Excess loss on ZZTEST Wash Panel .*: 4 above the 1% allowed \(1\)/.test(r8.body?.message ?? ''),
    [r8.status, r8.body?.message, line8 && { wasted: line8.wastedQty, excess: line8.excessLossQty }],
  )
  if (line8) {
    const rate8 = await usedAt(line8.returnId)
    const each8 = round4(round2(96 * rate8) / 95)
    check(`…each of the 95 carries the 1 lost within the allowance, not the 4 excess: 96 × ₹${round2(rate8)} ÷ 95 = ₹${each8}`, Number(line8.valuePerUnit) === each8, [line8.valuePerUnit, each8])
    // Its value, frozen on the receipt for Phase 4's debit note, and per job worker in the pending report.
    const excess8 = round2(4 * rate8)
    check(`the 4 excess are worth ₹${excess8} (at the rate they left the unit's floor), frozen on the receipt and said when it was saved`, Number(line8.excessLossValue) === excess8 && /Excess loss worth ₹/.test(r8.body?.message ?? ''), [line8.excessLossValue, excess8, r8.body?.message])
    const pend = await prisma.$transaction((tx) => jobWorkPending.run({ prisma, tx, params: { jobWorkerId: A.supplier.id, all: true }, rowCap: 1_000_000 }), { timeout: 120_000 })
    const pendRow = (pend.rows as any[]).find((r) => r.challanNumber === c8.challanNumber)
    const panel = (pend.analysis?.panels ?? []).find((x: any) => /Excess loss value by job worker/.test(x.title))
    const unitA = panel?.points?.find((x: any) => x.label === A.supplier.name)?.value ?? 0
    check(
      `the pending report shows it on the challan line (4, ₹${excess8}) and adds it up per job worker`,
      pendRow?.excessLoss === 4 && pendRow?.excessLossValue === excess8 && unitA >= excess8 && (pend.analysis?.insights ?? []).some((s: string) => /above the allowed % — the job workers' to pay/.test(s)),
      [pendRow && { excess: pendRow.excessLoss, value: pendRow.excessLossValue }, unitA],
    )
  }
  const itc = await prisma.$transaction((tx) => itc04Received.run({ prisma, tx, params: {}, rowCap: 1_000_000 }), { timeout: 120_000 })
  const itcRows = (itc.rows as any[]).filter((r) => r.originalChallan === c8.challanNumber)
  const itcRow = itcRows.find((r) => r.ourReceipt === r8.body?.data?.receipts?.[0]?.returnNumber)
  check('ITC-04 Table 5A keeps all 5 lost in losses, and says 4 of them are excess loss, for the job worker\'s bill', itcRow?.lossQty === 5 && /Of the losses, 4 pcs is excess loss, for the job worker's bill/.test(itcRow?.check ?? ''), itcRow && { loss: itcRow.lossQty, check: itcRow.check })
  const itcSent = await prisma.$transaction((tx) => itc04Sent.run({ prisma, tx, params: {}, rowCap: 1_000_000 }), { timeout: 120_000 })
  const sent8 = (itcSent.rows as any[]).filter((r) => r.challanNumber === c8.challanNumber).reduce((s, r) => s + Number(r.qty), 0)
  const back8 = itcRows.reduce((s, r) => s + Number(r.qty), 0)
  const lost8 = itcRows.reduce((s, r) => s + Number(r.lossQty), 0)
  const out8 = (await pendingOf(o8.lines[0].id))?.pending ?? 0
  check(`ITC-04 adds up: sent ${sent8} (Table 4) = received ${back8} + losses ${lost8} (Table 5A) + still out ${out8}`, sent8 === 100 && round3(back8 + lost8 + out8) === sent8, { sent8, back8, lost8, out8 })

  // ── Damaged there and not returned names its loss reason, and who pays (owner, 12 Dec 2026) ──
  console.log('\nDamaged, not returned: a loss reason and who pays, as at inspection')
  const oD = await order({ operationId: wash.id, lines: [{ inputItemId: panel, plannedQty: 10 }] })
  await send(oD.id, panel, 10)
  const olD = oD.lines[0].id
  const dNoReason = await receive([{ orderLineId: olD, receivedQty: 8, damagedNotReturnedQty: 2, warehouseId: store }])
  check('2 damaged and not returned with no reason is refused', dNoReason.status === 400 && dNoReason.body?.code === 'DAMAGE_REASON', [dNoReason.status, dNoReason.body?.code])
  const dWrongKind = await receive([{ orderLineId: olD, receivedQty: 8, damagedNotReturnedQty: 2, damagedReasonId: fabricOnly.id, warehouseId: store }])
  check('…and a fabric-only reason for pieces is refused', dWrongKind.status === 400 && dWrongKind.body?.code === 'REASON_KIND', [dWrongKind.status, dWrongKind.body?.code])
  const dOk = await receive([{ orderLineId: olD, receivedQty: 8, damagedNotReturnedQty: 2, damagedReasonId: unitDamage.id, warehouseId: store }])
  const dLine = okay(dOk) ? await prisma.jobWorkReturnLine.findFirst({ where: { returnId: dOk.body.data.receipts[0].id }, select: { damagedQty: true, damagedReasonId: true, damagedPaidBy: true } }) : null
  check(
    '8 back and 2 damaged there for "Unit damage": the receipt line records the reason and that the job worker pays',
    dLine != null && Number(dLine.damagedQty) === 2 && dLine.damagedReasonId === unitDamage.id && dLine.damagedPaidBy === 'VENDOR',
    [dOk.status, dOk.body?.message, dLine],
  )

  // ── One Receive back, one receive number: one print, one look-up, cancelled together ──
  console.log('\nOne Receive back, one receive number (one print, one look-up, cancelled together)')
  const n4 = r4.body?.data?.receiveNumber as string | undefined
  check(`E1's two receipts share one receive number (${n4})`, /^JWB-/.test(n4 ?? '') && (await prisma.jobWorkReturn.count({ where: { receiveNumber: n4 } })) === 2 && (r4.body?.message ?? '').startsWith(`${n4} saved`), [n4, r4.body?.message])
  const o6 = await order({ operationId: wash.id, lines: [{ inputItemId: panel, plannedQty: 4 }] })
  await send(o6.id, panel, 2)
  await send(o6.id, panel, 2)
  const ol6 = o6.lines[0].id
  const r6 = await receive([{ orderLineId: ol6, receivedQty: 3, warehouseId: store }])
  const n6 = r6.body?.data?.receiveNumber as string
  const [a6, b6] = (r6.body?.data?.receipts ?? []) as Array<{ id: string; returnNumber: string }>
  const byNumber = (await call('GET', `${RCV}/receive/${n6}`)).body?.data
  const byReceipt = b6 ? (await call('GET', `${RCV}/receive/${b6.returnNumber}`)).body?.data : null
  check(
    `look-up: ${n6}, or either receipt's number, finds both receipts`,
    byNumber?.receipts?.length === 2 && byReceipt?.receiveNumber === n6 && byReceipt?.receipts?.map((x: any) => x.returnNumber).join() === [a6?.returnNumber, b6?.returnNumber].sort().join(),
    [byNumber?.receipts?.length, byReceipt?.receiveNumber],
  )
  const printed = (await call('GET', `${RCV}/receive/${n6}/print`)).body?.data
  check('one print: both receipts on one sheet, "JOB WORK GOODS RECEIVED"', printed?.template?.title === 'JOB WORK GOODS RECEIVED' && printed?.receive?.receipts?.length === 2, [printed?.template?.title, printed?.receive?.receipts?.length])
  const cancel6 = b6 ? await call('PATCH', `${JW}/returns/${b6.id}/cancel`, { reason: 'ZZTEST counted on the wrong order' }) : null
  const left6 = await prisma.jobWorkReturn.count({ where: { receiveNumber: n6, cancelledAt: null } })
  check(
    `cancelling one receipt cancels the whole receive: ${a6?.returnNumber} and ${b6?.returnNumber} both, and all 4 are out again`,
    cancel6 != null && okay(cancel6) && left6 === 0 && (await pendingOf(ol6))?.pending === 4 && (cancel6.body?.message ?? '').startsWith(`${n6} cancelled`),
    [cancel6?.status, cancel6?.body?.message, left6, (await pendingOf(ol6))?.pending],
  )
  // All or nothing: one receipt of the receive inspected, so neither is cancelled.
  const o7 = await order({ operationId: emb.id, lines: [{ inputItemId: panel, plannedQty: 4 }] })
  await send(o7.id, panel, 2)
  await send(o7.id, panel, 2)
  const r7 = await receive([{ orderLineId: o7.lines[0].id, receivedQty: 4, warehouseId: store }])
  const [a7, b7] = (r7.body?.data?.receipts ?? []) as Array<{ id: string; returnNumber: string }>
  if (a7 && b7) {
    const lineA7 = await prisma.jobWorkReturnLine.findFirstOrThrow({ where: { returnId: a7.id } })
    await call('POST', `${RCV}/inspections`, { returnId: a7.id, requestId: rid(), lines: [{ returnLineId: lineA7.id, inspectedQty: 2, passedQty: 2, checks: checksOk }] })
    const refused = await call('PATCH', `${JW}/returns/${b7.id}/cancel`, { reason: 'ZZTEST should be refused' })
    const stillB = await prisma.jobWorkReturn.findUniqueOrThrow({ where: { id: b7.id }, select: { cancelledAt: true } })
    check(`…all or nothing: ${a7.returnNumber} is inspected, so cancelling ${b7.returnNumber} is refused and neither is cancelled`, refused.status === 409 && refused.body?.code === 'INSPECTED' && stillB.cancelledAt === null, [refused.status, refused.body?.code, stillB])
    // Tidy: the other receipt passes too.
    const lineB7 = await prisma.jobWorkReturnLine.findFirstOrThrow({ where: { returnId: b7.id } })
    await call('POST', `${RCV}/inspections`, { returnId: b7.id, requestId: rid(), lines: [{ returnLineId: lineB7.id, inspectedQty: 2, passedQty: 2, checks: checksOk }] })
  } else check('a receive across two challans of an inspected order makes two receipts', false, [r7.status, r7.body?.message])

  // D11 on the old receive-by-challan route.
  const o5 = await order({ operationId: wash.id, lines: [{ inputItemId: panel, plannedQty: 2 }] })
  const c5 = await send(o5.id, panel, 2)
  const reqId = rid()
  const oldBody = { requestId: reqId, theirChallanNo: `ZZ-OLD-${Date.now()}`, lines: [{ challanLineId: c5.lines[0].id, consumedQty: 2, itemId: panel, receivedQty: 2, warehouseId: store }] }
  const old1 = await call('POST', `${JW}/${c5.id}/returns`, oldBody)
  const old2 = await call('POST', `${JW}/${c5.id}/returns`, oldBody)
  const oldCount = await prisma.jobWorkReturn.count({ where: { challanId: c5.id, cancelledAt: null } })
  check('D11: receive by challan, sent twice with one request id, makes one receipt', old1.status === 201 && okay(old2) && oldCount === 1, [old1.status, old2.status, oldCount])

  // ── One lock order (owner, 12 Dec 2026): challans first, then their lines, in id order, on
  // every path. A receive and a cancel on the same challan at once: both finish, or one is refused
  // cleanly — never a deadlock or a server error, and what is out always adds up.
  console.log('\nA receive and a cancel on the same challan at once (one lock order)')
  const clean = (r: { status: number }) => r.status < 500
  for (let round = 1; round <= 3; round++) {
    const oR = await order({ operationId: wash.id, lines: [{ inputItemId: panel, plannedQty: 4 }] })
    const cR = await send(oR.id, panel, 4)
    const [rcv, cnl] = await Promise.all([
      receive([{ orderLineId: oR.lines[0].id, receivedQty: 2, warehouseId: store }]),
      call('PATCH', `${JW}/${cR.id}/cancel`, { reason: 'ZZTEST cancelled while a receive comes in' }),
    ])
    const after = await prisma.jobWorkChallan.findUniqueOrThrow({ where: { id: cR.id }, select: { status: true } })
    const liveReceipts = await prisma.jobWorkReturn.count({ where: { challanId: cR.id, cancelledAt: null } })
    const receiveWon = okay(rcv) && cnl.status === 400 && cnl.body?.code === 'ALREADY_PARTLY_BACK' && after.status !== 'CANCELLED' && liveReceipts === 1
    const cancelWon = okay(cnl) && rcv.status >= 400 && rcv.status < 500 && after.status === 'CANCELLED' && liveReceipts === 0
    check(
      `round ${round}: receive and challan cancel at once — ${receiveWon ? 'the receive finished, the cancel was refused' : cancelWon ? 'the cancel finished, the receive was refused' : 'neither cleanly'}`,
      clean(rcv) && clean(cnl) && (receiveWon || cancelWon),
      [rcv.status, rcv.body?.code, cnl.status, cnl.body?.code, after.status, liveReceipts],
    )
    if (receiveWon) await receive([{ orderLineId: oR.lines[0].id, receivedQty: 2, warehouseId: store }])
  }
  const oC = await order({ operationId: wash.id, lines: [{ inputItemId: panel, plannedQty: 4 }] })
  const cC = await send(oC.id, panel, 4)
  const firstIn = await receive([{ orderLineId: oC.lines[0].id, receivedQty: 2, warehouseId: store }])
  const firstId = firstIn.body?.data?.receipts?.[0]?.id as string | undefined
  if (firstId) {
    const [undo, more] = await Promise.all([
      call('PATCH', `${JW}/returns/${firstId}/cancel`, { reason: 'ZZTEST cancelled while another receive comes in' }),
      receive([{ orderLineId: oC.lines[0].id, receivedQty: 2, warehouseId: store }]),
    ])
    const settled = Number((await prisma.jobWorkReturnLine.aggregate({ where: { challanLine: { challanId: cC.id }, jobWorkReturn: { cancelledAt: null } }, _sum: { consumedQty: true } }))._sum.consumedQty ?? 0)
    const stillOutNow = (await pendingOf(oC.lines[0].id))?.pending ?? 0
    check(
      'a receipt cancel and another receive on the same challan at once both finish, and what is out adds up (4 sent = settled + still out)',
      clean(undo) && clean(more) && okay(undo) && okay(more) && round3(settled + stillOutNow) === 4,
      [undo.status, undo.body?.code, more.status, more.body?.code, { settled, stillOutNow }],
    )
  } else check('a first receipt to cancel', false, [firstIn.status, firstIn.body?.message])
}

main()
  .catch((e) => {
    fail++
    console.error('FAIL  the run stopped:', e?.message ?? e)
  })
  .finally(async () => {
    await restoreItc04?.().catch(() => undefined)
    await prisma.lossReason.updateMany({ where: { name: { startsWith: 'ZZTEST JW ' } }, data: { isActive: false } }).catch(() => undefined)
    const b = resultsB()
    pass += b.pass
    fail += b.fail
    console.log(`\n${pass} passed, ${fail} failed`)
    if (fail) process.exitCode = 1
    await prisma.$disconnect()
  })

/**
 * Phase 6: reports, alerts and ITC-04 (docs/15 §17). R17's figures, pure and
 * through the route; S2 (goods sent on from Unit A to Unit B come back in
 * Table 5B, not 5A, and the onward challan is not in Table 4); every report
 * agreeing with R17 on the same lines; the GST warning and ageing from
 * Settings (D13); the alerts and their once-a-day notifications.
 */
async function phaseSix(ctx: { call: Call; approverCall: Call; A: Unit; B: Unit; fabric: { itemId: string; warehouseId: string } }) {
  const { call, approverCall, A, B } = ctx
  const ORD = '/inventory/job-work/orders'
  const JW = '/inventory/job-work'
  const RCV = '/inventory/job-work/receipts'
  const store = ctx.fabric.warehouseId
  const rid = () => `zz-p6-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  console.log('\nPhase 6 — reports, alerts and ITC-04 (R17, S2, D3, D13)')

  // ── Pure: R17's figures ──
  const sentOn = new Date(Date.now() - 10 * 86_400_000)
  const f = lineFigures({
    challans: [{ qty: 100, challanDate: sentOn, gstReturnBy: null, consumed: 60, sentOnward: 20 }],
    receipts: [{ received: 55, rejectedAtReceipt: 0, processLoss: 2, unworked: 0, damagedNotReturned: 3, lost: 0, inspection: { passed: 50, rework: 2, rejected: 2, damaged: 1, bGrade: 0 }, waiting: false }],
    charges: [{ qty: 52, billed: 30, waived: false }, { qty: 5, billed: 0, waived: true }],
    now: new Date(),
  })
  const yearOn = new Date(sentOn)
  yearOn.setFullYear(yearOn.getFullYear() + 1)
  check(
    'R17: sent 100, settled 80 (used, loss, damaged + 20 sent on), pending 20; received 55, passed 50, rework out 2, rejected 2, damaged 3 there + 1 at inspection (kept apart)',
    f.sent === 100 && f.settled === 80 && f.pending === 20 && f.received === 55 && f.passed === 50 && f.reworkOut === 2 && f.rejected === 2 && f.damagedThere === 3 && f.damagedAtInspection === 1 && f.sentOnward === 20,
    f,
  )
  check('R17: billable 52 (the waived charge left out), billed 30; 10 days out; return-by a year from sending', f.billable === 52 && f.billed === 30 && f.daysOut === 10 && iso(f.returnBy) === iso(yearOn), { billable: f.billable, billed: f.billed, daysOut: f.daysOut, returnBy: f.returnBy })
  const waiting = lineFigures({ challans: [{ qty: 10, challanDate: sentOn, gstReturnBy: null, consumed: 10, sentOnward: 0 }], receipts: [{ received: 10, rejectedAtReceipt: 0, processLoss: 0, unworked: 0, damagedNotReturned: 0, lost: 0, inspection: null, waiting: true }], charges: [], now: new Date() })
  check('R17: waiting for inspection counts as received, not passed; nothing out — no days out, no return-by', waiting.received === 10 && waiting.passed === 0 && waiting.daysOut === null && waiting.returnBy === null, waiting)

  // ── Setup: a panel of Phase 6's own, so its goods never move Phase 4's panel average or leave pieces at Unit A ──
  const rawCat = await prisma.itemCategory.findFirstOrThrow({ where: { isActive: true, itemGroup: 'RAW_MATERIALS', parentId: { not: null }, name: { not: { contains: 'Fabric' } } }, select: { id: true } })
  const pcsUom = await prisma.uOM.findFirstOrThrow({ where: { symbol: { in: ['pcs', 'PCS', 'Pcs'] } }, select: { id: true } })
  const panel =
    (await prisma.item.findFirst({ where: { name: 'ZZTEST P6 Panel' }, select: { id: true } }))?.id ??
    ((await call('POST', '/masters/items', { name: 'ZZTEST P6 Panel', categoryId: rawCat.id, uomId: pcsUom.id })).body?.data?.id as string)
  const have = (
    await prisma.$queryRaw<{ qty: number }[]>`select coalesce(sum("inQty" - "outQty"), 0)::float8 qty from ld_erp.stock_ledger where "itemId" = ${panel} and "warehouseId" = ${store} and ownership = 'OWNED' and grade = 'A' and "sizeId" is null`
  )[0].qty
  if (have < 500) {
    const c = await call('POST', '/inventory/adjustments', { warehouseId: store, reason: 'ZZTEST stock for the Phase 6 checks', lines: [{ itemId: panel, countedQty: have + 500, unitRate: 38 }] })
    if (c.body?.data?.id) await approverCall('POST', `/inventory/adjustments/${c.body.data.id}/approve`, {})
  }
  const emb = await prisma.operation.findUniqueOrThrow({ where: { code: 'ZZJWEMB' } })
  const order = async (body: Record<string, unknown>) => {
    const r = await call('POST', ORD, { release: true, ...body })
    if (!okay(r)) throw new Error(`Could not make the order: ${r.status} ${r.body?.message}`)
    return r.body.data as { id: string; orderNumber: string; lines: Array<{ id: string }> }
  }

  // ── S2: 400 panels to Unit A; all 400 on to Unit B; B returns 398 + 2 process loss ──
  const oA = await order({ jobWorkerId: A.supplier.id, operationId: emb.id, inspectionRequired: false, lines: [{ inputItemId: panel, plannedQty: 400 }] })
  const toA = await call('POST', JW, { jobWorkerId: A.supplier.id, orderId: oA.id, fromWarehouseId: store, lines: [{ itemId: panel, qty: 400 }] })
  check('S2: 400 panels go to Unit A (embroidery)', okay(toA) && toA.body?.data?.status === 'SENT', [toA.status, toA.body?.message])
  if (!okay(toA)) return
  const onward = await call('POST', JW, { process: 'ZZTEST Embroidery', jobWorkerId: B.supplier.id, fromJobWorkerId: A.supplier.id, fromWarehouseId: A.store.id, toWarehouseId: B.store.id, lines: [{ itemId: panel, qty: 400 }] })
  check('S2: all 400 go on from Unit A to Unit B on an onward challan', okay(onward) && ['SENT', 'PENDING_APPROVAL'].includes(onward.body?.data?.status), [onward.status, onward.body?.message])
  if (!okay(onward)) return
  if (onward.body.data.status === 'PENDING_APPROVAL') await approverCall('POST', `${JW}/${onward.body.data.id}/approve`, {})
  const onLine = await prisma.jobWorkChallanLine.findFirstOrThrow({
    where: { challanId: onward.body.data.id },
    include: { sources: { include: { parentLine: { include: { challan: { select: { challanNumber: true, challanDate: true, fromJobWorkerId: true } } } } } } },
  })
  const parents = [...new Set(onLine.sources.map((x) => x.parentLine.challan.challanNumber))]
  check('S2: the onward line keeps the base GST date of what it settles', !!onLine.gstReturnBy && onLine.sources.length > 0, { returnBy: onLine.gstReturnBy, parents })
  const back = await call('POST', RCV, {
    jobWorkerId: B.supplier.id,
    theirChallanNo: `ZZ-S2-${Date.now()}`,
    requestId: rid(),
    lines: weighed([{ orderLineId: onLine.orderLineId, challanLineId: onLine.id, receivedQty: 398, processLossQty: 2, warehouseId: store }]),
  })
  check('S2: Unit B returns 398, with 2 process loss', okay(back), [back.status, back.body?.message])
  if (!okay(back)) return
  const receipt = await prisma.jobWorkReturn.findUniqueOrThrow({ where: { id: back.body.data.receipts[0].id }, select: { returnNumber: true } })
  // Unit B's order may ask for inspection: the 398 are passed, so nothing of this run waits in the hold.
  const s2Line = await prisma.jobWorkReturnLine.findFirstOrThrow({ where: { returnId: back.body.data.receipts[0].id }, select: { id: true, inspectionStatus: true } })
  if (s2Line.inspectionStatus === 'TO_INSPECT') {
    const passStore = await prisma.warehouse.findFirstOrThrow({ where: { name: 'ZZTEST JW Passed Store' }, select: { id: true } })
    const passed = await call('POST', `${RCV}/inspections`, { returnId: back.body.data.receipts[0].id, requestId: rid(), lines: [{ returnLineId: s2Line.id, inspectedQty: 398, passedQty: 398, passedWarehouseId: passStore.id, checks: [{ check: 'Position', ok: true }, { check: 'Colour', ok: true }] }] })
    check('S2: Unit B’s 398 pass inspection', okay(passed), [passed.status, passed.body?.message])
  }
  const run = async (id: string, query = '') => {
    const r = await call('GET', `/reports/${id}/run?${query}`)
    return { ok: okay(r), rows: (r.body?.data?.rows ?? []) as Array<Record<string, unknown>>, status: r.status, message: r.body?.message as string | undefined }
  }
  const t5b = await run('itc04-received-other')
  const mine5b = t5b.rows.filter((x) => x.ourReceipt === receipt.returnNumber)
  check(
    `S2 / D3: ITC-04 Table 5B shows the receipt from Unit B against the original challan to Unit A (${parents.join(', ')}): 398 back, 2 lost`,
    t5b.ok && mine5b.length > 0 && Math.abs(mine5b.reduce((t, x) => t + Number(x.qty), 0) - 398) < 0.001 && Math.abs(mine5b.reduce((t, x) => t + Number(x.lossQty), 0) - 2) < 0.001 && mine5b.every((x) => x.jobWorker === B.supplier.name && parents.includes(String(x.originalChallan))),
    { status: t5b.status, message: t5b.message, rows: mine5b.map((x) => ({ jw: x.jobWorker, orig: x.originalChallan, qty: x.qty, loss: x.lossQty })) },
  )
  const t5a = await run('itc04-received')
  check('S2 / D3: …and not in Table 5A', t5a.ok && !t5a.rows.some((x) => x.ourReceipt === receipt.returnNumber), t5a.rows.filter((x) => x.ourReceipt === receipt.returnNumber).length)
  const t4 = await run('itc04-sent')
  check('D3: the onward challan is not in Table 4 (it is not ours being sent); the challan to Unit A is', t4.ok && !t4.rows.some((x) => x.challanNumber === onward.body.data.challanNumber) && t4.rows.some((x) => x.challanNumber === toA.body.data.challanNumber), {
    onward: onward.body.data.challanNumber,
    toA: toA.body.data.challanNumber,
  })
  const sentOnList = await run('itc04-onward')
  check('the onward challan is on the working list "Sent on between job workers"', sentOnList.ok && sentOnList.rows.some((x) => x.onwardChallan === onward.body.data.challanNumber), sentOnList.rows.length)

  // ── R17 through the route, and every report agreeing with it ──
  const figA = await call('GET', `${ORD}/${oA.id}/figures`)
  const fa = figA.body?.data?.lines?.[0]?.figures
  check('R17 route: Unit A’s line — 400 sent, all settled by sending on, nothing pending', okay(figA) && fa?.sent === 400 && fa?.settled === 400 && fa?.pending === 0 && fa?.sentOnward === 400, fa)
  const oB = await prisma.jobWorkChallan.findUniqueOrThrow({ where: { id: onward.body.data.id }, select: { orderId: true } })
  const figB = oB.orderId ? await call('GET', `${ORD}/${oB.orderId}/figures`) : null
  const fb = figB?.body?.data?.lines?.[0]?.figures
  check('R17 route: Unit B’s line — 400 sent, 398 received, 2 process loss, nothing pending', !!fb && fb.sent === 400 && fb.received === 398 && fb.processLoss === 2 && fb.pending === 0, fb)

  // A second order with something still out: 30 to Unit B, 20 back (Unit B: what it keeps out never meets the next run's S2 at Unit A).
  const o2 = await order({ jobWorkerId: B.supplier.id, operationId: emb.id, inspectionRequired: false, expectedBy: new Date(Date.now() - 2 * 86_400_000).toISOString(), lines: [{ inputItemId: panel, plannedQty: 30 }] })
  const c2 = await call('POST', JW, { jobWorkerId: B.supplier.id, orderId: o2.id, fromWarehouseId: store, lines: [{ itemId: panel, qty: 30 }] })
  const r2 = await call('POST', RCV, { jobWorkerId: B.supplier.id, theirChallanNo: `ZZ-P6-${Date.now()}`, requestId: rid(), lines: weighed([{ orderLineId: o2.lines[0].id, receivedQty: 20, warehouseId: store }]) })
  check('an order with 10 still out: 30 sent, 20 back', okay(c2) && okay(r2), [c2.status, c2.body?.message, r2.status, r2.body?.message])
  if (!okay(c2) || !okay(r2)) return
  const fig2 = (await call('GET', `${ORD}/${o2.id}/figures`)).body?.data?.lines?.[0]?.figures
  check('R17 route: 30 sent, 20 settled, 10 pending, 20 received and passed (no inspection)', fig2?.sent === 30 && fig2?.settled === 20 && fig2?.pending === 10 && fig2?.received === 20 && fig2?.passed === 20, fig2)
  const c2No = c2.body.data.challanNumber as string
  const stock = await run('job-work-pending', `jobWorkerId=${B.supplier.id}&all=true`)
  const sRow = stock.rows.find((x) => x.challanNumber === c2No)
  check('Stock at job workers agrees with R17: 30 sent, 20 accounted for, 10 still with them, on its order', !!sRow && sRow.sent === fig2?.sent && sRow.settled === fig2?.settled && sRow.pending === fig2?.pending && sRow.orderNumber === o2.orderNumber, sRow && { sent: sRow.sent, settled: sRow.settled, pending: sRow.pending, order: sRow.orderNumber })
  const due = await run('job-work-orders-due', `jobWorkerId=${B.supplier.id}`)
  const dRow = due.rows.find((x) => x.orderNumber === o2.orderNumber)
  check('Orders pending and overdue agrees with R17, and has it overdue', !!dRow && dRow.pending === fig2?.pending && dRow.sent === fig2?.sent && dRow.status === 'OVERDUE' && Number(dRow.daysLate) >= 2, dRow)
  const dueA = await run('job-work-orders-due', `jobWorkerId=${A.supplier.id}`)
  check('…and leaves out Unit A’s S2 order, settled in full', dueA.ok && !dueA.rows.some((x) => x.orderNumber === oA.orderNumber), dueA.rows.filter((x) => x.orderNumber === oA.orderNumber).length)
  const gst = await run('job-work-gst-register', `jobWorkerId=${B.supplier.id}`)
  const gRow = gst.rows.find((x) => x.challanNumber === c2No)
  check('GST return-by register agrees with R17: 10 still out, return-by a year from sending, in time', !!gRow && gRow.pending === fig2?.pending && iso(gRow.returnBy as string) === iso(fig2?.returnBy) && gRow.gst === 'OK', gRow)
  const r2No = (await prisma.jobWorkReturn.findUniqueOrThrow({ where: { id: r2.body.data.receipts[0].id }, select: { returnNumber: true } })).returnNumber
  const a5 = t5a.ok ? (await run('itc04-received')).rows.filter((x) => x.ourReceipt === r2No) : []
  check('ITC-04 Table 5A agrees with R17: the 20 received back from Unit B (sent to it first)', a5.length === 1 && a5[0].qty === fig2?.received && a5[0].jobWorker === B.supplier.name, a5)
  const loss = await run('job-work-process-loss', `jobWorkerId=${B.supplier.id}`)
  check('Process loss vs norm shows Unit B’s 2 of 400', loss.ok && loss.rows.some((x) => Number(x.processLoss) >= 2 && Number(x.processed) >= 400), loss.rows.slice(0, 3))
  const perf = await run('job-work-performance', `jobWorkerId=${B.supplier.id}`)
  check('Job worker performance lists Unit B', perf.ok && perf.rows.some((x) => x.jobWorker === B.supplier.name && Number(x.receipts) >= 1), perf.rows)
  const deemed = await run('job-work-deemed-supply', `jobWorkerId=${B.supplier.id}`)
  check('Deemed supply: nothing of this run is past its GST date', deemed.ok && !deemed.rows.some((x) => x.challanNumber === c2No), deemed.rows.length)
  for (const id of ['job-work-charges', 'job-work-msme-due']) {
    const r = await run(id)
    check(`${id} runs`, r.ok, [r.status, r.message])
  }

  // ── ITC-04 asks how often it is filed until that is set: no default (owner, 12 Dec 2026) ──
  await call('PATCH', '/settings/preferences', { itc04Frequency: '' })
  const asks = await call('GET', '/reports/itc04-sent/run')
  const asksWorking = await call('GET', '/reports/itc04-onward/run')
  check('ITC-04 with no filing frequency set asks for it, and runs nothing', asks.status === 400 && asks.body?.code === 'ITC04_FREQUENCY_NOT_SET', [asks.status, asks.body?.code, asks.body?.message])
  check('…while "Sent on between job workers", a working list, still runs', okay(asksWorking), [asksWorking.status, asksWorking.body?.message])
  await call('PATCH', '/settings/preferences', { itc04Frequency: 'YEARLY' })

  // ── D13: the GST warning and ageing from Settings ──
  const before = (await call('GET', '/settings/preferences')).body?.data ?? {}
  await call('PATCH', '/settings/preferences', { jobWorkGstWarnDays: 365 })
  await pause(31_000) // preferences are cached for 30 s
  const near = (await run('job-work-gst-register', `jobWorkerId=${B.supplier.id}`)).rows.find((x) => x.challanNumber === c2No)
  const nearStock = (await run('job-work-pending', `jobWorkerId=${B.supplier.id}`)).rows.find((x) => x.challanNumber === c2No)
  check('D13: warned 365 days ahead (a setting, its most), the same line is near its GST date — in the register and in Stock at job workers', near?.gst === 'NEAR' && nearStock?.gst === 'NEAR', { register: near?.gst, stock: nearStock?.gst })
  const thr = await call('GET', `${ORD}/thresholds`)
  check('the hub reads the same settings: 365 days, ageing 30 / 60 / 90 by default', okay(thr) && thr.body?.data?.gstWarnDays === 365 && thr.body?.data?.ageing?.length === 3, thr.body?.data)
  await call('PATCH', '/settings/preferences', { jobWorkGstWarnDays: before.jobWorkGstWarnDays ?? 60 })

  // ── Alerts ──
  const alerts = await call('GET', `${ORD}/alerts`)
  const keys: string[] = (alerts.body?.data ?? []).map((a: { key: string }) => a.key)
  check('alerts: the overdue order is among today’s', okay(alerts) && keys.includes('overdue'), keys)
  const notify1 = await approverCall('POST', `${ORD}/alerts/notify`, {})
  const notify2 = await approverCall('POST', `${ORD}/alerts/notify`, {})
  const managers = await prisma.user.count({ where: { role: { name: { in: ['Store Manager', 'Production Manager'] } }, status: 'ACTIVE' } })
  const today = new Date(`${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })}T00:00:00+05:30`)
  const bells = await prisma.notification.count({ where: { type: 'JOB_WORK_ALERT', createdAt: { gte: today }, user: { role: { name: { in: ['Store Manager', 'Production Manager'] } } } } })
  check('alerts reach the store and production managers’ bells, each once a day', okay(notify1) && okay(notify2) && notify2.body?.data?.sent === 0 && (managers === 0 || bells >= managers), { first: notify1.body?.data, second: notify2.body?.data, managers, bells })
}

/**
 * Phase 7: what became of process loss (docs/15 §18; R51, section 143(5)) —
 * back as scrap into a scrap store at nothing, sold at the unit by a registered
 * job worker, or sold from the unit on our own invoice (ITC-04 Table 5C).
 */
async function phaseSeven(ctx: { call: Call; B: Unit; fabric: { itemId: string; warehouseId: string } }) {
  const { call, B } = ctx
  const ORD = '/inventory/job-work/orders'
  const store = ctx.fabric.warehouseId
  const rid = () => `zz-p7-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  console.log('\nPhase 7 — scrap from process loss, and ITC-04 Table 5C')

  const panel = (await prisma.item.findFirstOrThrow({ where: { name: 'ZZTEST P6 Panel' }, select: { id: true } })).id
  const emb = await prisma.operation.findUniqueOrThrow({ where: { code: 'ZZJWEMB' } })
  const rawCat = await prisma.itemCategory.findFirstOrThrow({ where: { isActive: true, itemGroup: 'RAW_MATERIALS', parentId: { not: null }, name: { not: { contains: 'Fabric' } } }, select: { id: true } })
  const pcsUom = await prisma.uOM.findFirstOrThrow({ where: { symbol: { in: ['pcs', 'PCS', 'Pcs'] } }, select: { id: true } })
  const scrapItem =
    (await prisma.item.findFirst({ where: { name: 'ZZTEST JW Scrap' }, select: { id: true } }))?.id ??
    ((await call('POST', '/masters/items', { name: 'ZZTEST JW Scrap', categoryId: rawCat.id, uomId: pcsUom.id })).body?.data?.id as string)
  const scrapStore = await prisma.warehouse.findFirst({ where: { kind: 'SCRAP', isActive: true, jobWorkerId: null }, orderBy: { code: 'asc' }, select: { id: true, name: true } })
  if (!scrapStore) {
    check('a scrap store exists on the demo', false)
    return
  }
  const inScrap = async () =>
    (await prisma.$queryRaw<{ qty: number; value: number }[]>`select coalesce(sum("inQty" - "outQty"), 0)::float8 qty, coalesce(sum(("inQty" - "outQty") * coalesce("unitRate", 0)), 0)::float8 value from ld_erp.stock_ledger where "itemId" = ${scrapItem} and "warehouseId" = ${scrapStore.id}`)[0]

  // 20 panels to Unit B; 17 back, 3 lost in the process.
  const o = await call('POST', ORD, { jobWorkerId: B.supplier.id, operationId: emb.id, inspectionRequired: false, release: true, lines: [{ inputItemId: panel, plannedQty: 20 }] })
  const sent = okay(o) ? await call('POST', '/inventory/job-work', { jobWorkerId: B.supplier.id, orderId: o.body.data.id, fromWarehouseId: store, lines: [{ itemId: panel, qty: 20 }] }) : o
  const back = okay(sent)
    ? await call('POST', '/inventory/job-work/receipts', { jobWorkerId: B.supplier.id, theirChallanNo: `ZZ-P7-${Date.now()}`, requestId: rid(), lines: weighed([{ orderLineId: o.body.data.lines[0].id, receivedQty: 17, processLossQty: 3, warehouseId: store }]) })
    : sent
  check('20 panels to Unit B, 17 back with 3 process loss', okay(back), [back.status, back.body?.message])
  if (!okay(back)) return
  const line = await prisma.jobWorkReturnLine.findFirstOrThrow({ where: { returnId: back.body.data.receipts[0].id }, select: { id: true } })
  const record = (body: Record<string, unknown>) => call('POST', `${ORD}/scrap`, { returnLineId: line.id, ...body })

  // An unregistered job worker cannot sell it at the unit.
  const before = await prisma.supplier.findUniqueOrThrow({ where: { id: B.supplier.id }, select: { gstin: true } })
  await prisma.supplier.update({ where: { id: B.supplier.id }, data: { gstin: null } })
  const unreg = await record({ disposal: 'SOLD_BY_JOB_WORKER', qty: 1 })
  check('R51: an unregistered job worker cannot sell it at the unit — it goes on our own invoice', unreg.status === 400 && unreg.body?.code === 'NOT_REGISTERED', [unreg.status, unreg.body?.code])
  await prisma.supplier.update({ where: { id: B.supplier.id }, data: { gstin: before.gstin ?? '27ZZTSB1234Z1Z5' } })

  const scrapBefore = await inScrap()
  const back1 = await record({ disposal: 'SCRAP_BACK', qty: 1, scrapItemId: scrapItem, scrapQty: 0.5 })
  const scrapAfter = await inScrap()
  check(`1 of the loss comes back as 0.5 of scrap into ${scrapStore.name}, at nothing`, okay(back1) && Math.abs(scrapAfter.qty - scrapBefore.qty - 0.5) < 0.0005 && Math.abs(scrapAfter.value - scrapBefore.value) < 0.005, { r: [back1.status, back1.body?.message], qty: scrapAfter.qty - scrapBefore.qty, value: scrapAfter.value - scrapBefore.value })
  const invoice = `ZZ-INV-${Date.now().toString().slice(-6)}`
  const noInvoice = await record({ disposal: 'SOLD_BY_US', qty: 1 })
  check('sold on our invoice needs its number, date and value', noInvoice.status === 400, [noInvoice.status, noInvoice.body?.message])
  const sold = await record({ disposal: 'SOLD_BY_US', qty: 1, invoiceNo: invoice, invoiceDate: new Date().toISOString(), value: 50 })
  check('1 is sold from the unit on our invoice', okay(sold), [sold.status, sold.body?.message])
  const theirs = await record({ disposal: 'SOLD_BY_JOB_WORKER', qty: 0.5, invoiceNo: 'THEIRS-1' })
  check('0.5 is sold at the unit by the registered job worker, on their invoice', okay(theirs), [theirs.status, theirs.body?.message])
  const over = await record({ disposal: 'SCRAP_BACK', qty: 1, scrapItemId: scrapItem, scrapQty: 1 })
  check('never more than the process loss: 0.5 is left, 1 is refused', over.status === 400 && over.body?.code === 'OVER_LOSS', [over.status, over.body?.code, over.body?.message])

  const t5c = await call('GET', '/reports/itc04-supplied/run')
  const row = (t5c.body?.data?.rows ?? []).find((x: Record<string, unknown>) => x.invoiceNo === invoice)
  check('ITC-04 Table 5C shows the sale on our invoice, against the original challan, with its value', okay(t5c) && !!row && row.qty === 1 && row.value === 50 && row.jobWorker === B.supplier.name && row.originalChallan === sent.body.data.challanNumber, row ?? [t5c.status, t5c.body?.message])
  check('…and not what the job worker sold on their own invoice', okay(t5c) && !(t5c.body?.data?.rows ?? []).some((x: Record<string, unknown>) => x.invoiceNo === 'THEIRS-1'))

  const view = await call('GET', `${ORD}/${o.body.data.id}/scrap`)
  const vline = (view.body?.data ?? []).find((x: { returnLineId: string }) => x.returnLineId === line.id)
  check('the order lists the line: 3 process loss, 0.5 left, three entries', okay(view) && vline?.processLoss === 3 && Math.abs(vline?.left - 0.5) < 0.0005 && vline?.entries?.length === 3, vline)
  const undo = await call('POST', `${ORD}/scrap/${back1.body.data.id}/cancel`, { reason: 'ZZTEST weighed wrong' })
  const scrapUndone = await inScrap()
  check('taken back, the scrap leaves the scrap store again and its loss is free again', okay(undo) && Math.abs(scrapUndone.qty - scrapBefore.qty) < 0.0005 && Math.abs(((await call('GET', `${ORD}/${o.body.data.id}/scrap`)).body?.data ?? []).find((x: { returnLineId: string }) => x.returnLineId === line.id)?.left - 1.5) < 0.0005, { qty: scrapUndone.qty - scrapBefore.qty, r: [undo.status, undo.body?.message] })
  await prisma.supplier.update({ where: { id: B.supplier.id }, data: { gstin: before.gstin } })
}

/**
 * The audit of 23 Dec 2026: rework held by size, rejected on Receive back, pieces with no loss
 * allowance, washing by the kg, embroidery per 1,000 stitches, a job worker's challan entered once,
 * transport added after saving, a job worker's store never on a transfer, a challan waiting for
 * approval holding its stock, and no inspection dated before its receipt. ZZTEST data only.
 */
async function phaseAudit(ctx: { call: Call; approverCall: Call; A: Unit; fabric: { itemId: string; warehouseId: string } }) {
  const { call, approverCall, A, fabric } = ctx
  const ORD = '/inventory/job-work/orders'
  const JW = '/inventory/job-work'
  const RCV = '/inventory/job-work/receipts'
  const store = fabric.warehouseId
  const rid = () => `zz-au-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  const theirNo = () => `ZZ-AU-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  console.log('\nAudit — the fixes of 23 Dec 2026')

  const rawCat = await prisma.itemCategory.findFirstOrThrow({ where: { isActive: true, itemGroup: 'RAW_MATERIALS', parentId: { not: null }, name: { not: { contains: 'Fabric' } } }, select: { id: true } })
  const pcs = await prisma.uOM.findFirstOrThrow({ where: { symbol: { in: ['pcs', 'PCS', 'Pcs'] } }, select: { id: true } })
  const dept = await prisma.department.findFirstOrThrow()
  const itemNamed = async (name: string) => {
    const had = await prisma.item.findFirst({ where: { name }, select: { id: true } })
    if (had) return had.id
    const made = await call('POST', '/masters/items', { name, categoryId: rawCat.id, uomId: pcs.id })
    if (!okay(made)) throw new Error(`Could not make ${name}: ${made.status} ${made.body?.message}`)
    return made.body.data.id as string
  }
  const process = async (code: string, body: Record<string, unknown>) => {
    const existing = await prisma.operation.findUnique({ where: { code } })
    const r = existing ? await call('PATCH', `/masters/operations/${existing.id}`, body) : await call('POST', '/masters/operations', { code, departmentId: dept.id, ...body })
    if (!okay(r)) throw new Error(`Could not set up the process ${code}: ${r.status} ${r.body?.message}`)
    return r.body.data as { id: string }
  }
  const bal = async (itemId: string, sizeId: string | null = null) =>
    Number(
      (
        await prisma.$queryRaw<{ qty: number }[]>`
          select coalesce(sum("inQty" - "outQty"), 0)::float qty from ld_erp.stock_ledger
          where "itemId" = ${itemId} and "warehouseId" = ${store} and ownership = 'OWNED' and grade = 'A' and "sizeId" is not distinct from ${sizeId}`
      )[0].qty,
    )
  const countUp = async (itemId: string, need: number, sizeId: string | null = null) => {
    const have = await bal(itemId, sizeId)
    if (have >= need) return
    const c = await call('POST', '/inventory/adjustments', { warehouseId: store, reason: 'ZZTEST stock for the audit checks', lines: [{ itemId, countedQty: have + need, unitRate: 40, ...(sizeId ? { sizeId } : {}) }] })
    if (c.body?.data?.id) await approverCall('POST', `/inventory/adjustments/${c.body.data.id}/approve`, {})
  }
  const order = async (body: Record<string, unknown>) => {
    const r = await call('POST', ORD, { jobWorkerId: A.supplier.id, release: true, ...body })
    if (!okay(r)) throw new Error(`Could not make the order: ${r.status} ${r.body?.message}`)
    return r.body.data as { id: string; orderNumber: string; lossNormPct: string | number; lines: Array<{ id: string }> }
  }
  const send = async (orderId: string, lines: Array<Record<string, unknown>>) => {
    const r = await call('POST', JW, { jobWorkerId: A.supplier.id, orderId, fromWarehouseId: store, lines })
    if (!okay(r)) throw new Error(`Could not send: ${r.status} ${r.body?.message}`)
    return r.body.data as { id: string; challanNumber: string; lines: Array<{ id: string }> }
  }
  const receive = (lines: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) =>
    call('POST', RCV, { jobWorkerId: A.supplier.id, theirChallanNo: theirNo(), requestId: rid(), lines, ...extra })
  const vendorPays = await prisma.lossReason.upsert({ where: { name: 'ZZTEST JW Workmanship' }, create: { name: 'ZZTEST JW Workmanship', paidBy: 'VENDOR', appliesTo: 'PIECES', sortOrder: 900 }, update: { isActive: true } })

  const piece = await itemNamed('ZZTEST Audit Piece')
  await countUp(piece, 200)
  const print = await process('ZZJWAUP', { name: 'ZZTEST Audit Print', jobWorkRate: 5, defaultRateBasis: 'PER_PIECE', defaultLossNormPct: null, inspectionRequired: false, jobWorkMode: 'SAME_ITEM', defaultExecution: 'OUTSOURCED', isActive: true })
  const wash = await process('ZZJWAUW', { name: 'ZZTEST Audit Wash', jobWorkRate: 40, defaultRateBasis: 'PER_KG', defaultLossNormPct: null, inspectionRequired: false, jobWorkMode: 'SAME_ITEM', defaultExecution: 'OUTSOURCED', isActive: true })
  const embroider = await process('ZZJWAUE', { name: 'ZZTEST Audit Embroidery', jobWorkRate: 2, defaultRateBasis: 'PER_1000_STITCHES', defaultLossNormPct: null, inspectionRequired: false, jobWorkMode: 'SAME_ITEM', defaultExecution: 'OUTSOURCED', isActive: true })
  const inspected = await process('ZZJWAUI', { name: 'ZZTEST Audit Inspected', jobWorkRate: 3, defaultRateBasis: 'PER_PIECE', defaultLossNormPct: null, inspectionRequired: true, inspectionChecks: [], jobWorkMode: 'SAME_ITEM', defaultExecution: 'OUTSOURCED', isActive: true })

  // 1. Pieces come back one for one: no allowance assumed.
  const oP = await order({ operationId: print.id, lines: [{ inputItemId: piece, plannedQty: 12 }] })
  check('pieces with no loss allowance on the rate card or the process take 0%, not the 1% default', Number(oP.lossNormPct) === 0, oP.lossNormPct)

  // 2. Rejected on Receive back, where no inspection follows.
  const cP = await send(oP.id, [{ itemId: piece, qty: 10 }])
  const noReason = await receive([{ orderLineId: oP.lines[0].id, receivedQty: 7, rejectedQty: 3, warehouseId: store }])
  check('rejected pieces on Receive back need a loss reason', noReason.status === 400 && noReason.body?.code === 'REJECT_REASON', [noReason.status, noReason.body?.code])
  const sameNo = theirNo()
  const rej = await receive([{ orderLineId: oP.lines[0].id, receivedQty: 7, rejectedQty: 3, rejectedReasonId: vendorPays.id, warehouseId: store }], { theirChallanNo: sameNo })
  const rejLine = okay(rej) ? await prisma.jobWorkReturnLine.findFirst({ where: { challanLineId: cP.lines[0].id, jobWorkReturn: { cancelledAt: null } }, include: { proposals: true, charges: true } }) : null
  check(
    '7 good + 3 rejected for workmanship: the line keeps 3 rejected, the job worker pays (a debit-note proposal for 3), and only the 7 good earn the charge',
    okay(rej) && Number(rejLine?.rejectedQty) === 3 && rejLine?.rejectPaidBy === 'VENDOR' && rejLine.proposals.some((p) => p.kind === 'REJECTED' && Number(p.qty) === 3) && rejLine.charges.reduce((t, c) => t + Number(c.pieces), 0) === 7,
    [rej.status, rej.body?.message, rejLine && { rejected: rejLine.rejectedQty, paidBy: rejLine.rejectPaidBy, proposals: rejLine.proposals.length, charged: rejLine.charges.map((c) => c.pieces) }],
  )

  // 3. Their challan entered once against an order; another order may carry it.
  const cP2 = await send(oP.id, [{ itemId: piece, qty: 2 }])
  const again = await receive([{ orderLineId: oP.lines[0].id, challanLineId: cP2.lines[0].id, receivedQty: 2, warehouseId: store }], { theirChallanNo: sameNo })
  check('the same challan of theirs on the same order again is refused', again.status === 409 && again.body?.code === 'THEIR_CHALLAN_ENTERED', [again.status, again.body?.code])
  const oP3 = await order({ operationId: print.id, lines: [{ inputItemId: piece, plannedQty: 2 }] })
  await send(oP3.id, [{ itemId: piece, qty: 2 }])
  const otherOrder = await receive([{ orderLineId: oP3.lines[0].id, receivedQty: 2, warehouseId: store }], { theirChallanNo: sameNo })
  check('…on another order it is taken: one challan of theirs may cover two orders', okay(otherOrder), [otherOrder.status, otherOrder.body?.message])
  await receive([{ orderLineId: oP.lines[0].id, challanLineId: cP2.lines[0].id, receivedQty: 2, warehouseId: store }])

  // 4. Rejecting on an inspected order is for inspection; an inspection is never dated before its receipt.
  const oI = await order({ operationId: inspected.id, lines: [{ inputItemId: piece, plannedQty: 4 }] })
  await send(oI.id, [{ itemId: piece, qty: 4 }])
  const rejInspected = await receive([{ orderLineId: oI.lines[0].id, receivedQty: 3, rejectedQty: 1, rejectedReasonId: vendorPays.id, warehouseId: store }])
  check('an inspected order rejects at inspection, not on Receive back', rejInspected.status === 400 && rejInspected.body?.code === 'REJECT_AT_INSPECTION', [rejInspected.status, rejInspected.body?.code])
  const inHold = await receive([{ orderLineId: oI.lines[0].id, receivedQty: 4, warehouseId: store }])
  const holdLine = okay(inHold) ? await prisma.jobWorkReturnLine.findFirst({ where: { orderLineId: oI.lines[0].id, jobWorkReturn: { cancelledAt: null } }, select: { id: true, returnId: true } }) : null
  if (holdLine) {
    const early = await call('POST', `${RCV}/inspections`, { returnId: holdLine.returnId, requestId: rid(), inspectionDate: new Date(Date.now() - 3 * 86_400_000).toISOString(), lines: [{ returnLineId: holdLine.id, inspectedQty: 4, passedQty: 4 }] })
    check('an inspection cannot be dated before its receipt', early.status === 400 && early.body?.code === 'BEFORE_RECEIPT', [early.status, early.body?.code])
    await call('POST', `${RCV}/inspections`, { returnId: holdLine.returnId, requestId: rid(), lines: [{ returnLineId: holdLine.id, inspectedQty: 4, passedQty: 4 }] })
  } else check('an inspected receipt to inspect', false, [inHold.status, inHold.body?.message])

  // 5. Washing by the kg: charged at what the pieces weighed.
  const oW = await order({ operationId: wash.id, lines: [{ inputItemId: piece, plannedQty: 10 }] })
  await send(oW.id, [{ itemId: piece, qty: 10 }])
  const noWeight = await receive([{ orderLineId: oW.lines[0].id, receivedQty: 10, warehouseId: store }])
  check('pieces back on a per-kg order need their weight', noWeight.status === 400 && noWeight.body?.code === 'WEIGHT_NEEDED', [noWeight.status, noWeight.body?.code])
  const withWeight = await receive([{ orderLineId: oW.lines[0].id, receivedQty: 10, weightKg: 4, warehouseId: store }])
  const washCharge = okay(withWeight) ? await prisma.jobWorkCharge.findFirst({ where: { orderId: oW.id }, select: { qty: true, amount: true } }) : null
  check('10 pieces weighing 4 kg at ₹40 a kg: charged 4 kg, ₹160 — not 10 kg', Number(washCharge?.qty) === 4 && Number(washCharge?.amount) === 160, [withWeight.status, withWeight.body?.message, washCharge])

  // 6. Embroidery per 1,000 stitches: the stitches in a piece are asked on Send out.
  const quick = (body: Record<string, unknown>) => call('POST', JW, { jobWorkerId: A.supplier.id, operationId: embroider.id, fromWarehouseId: store, lines: [{ itemId: piece, qty: 10 }], ...body })
  const noStitches = await quick({})
  check('Send out on an order priced per 1,000 stitches asks the stitches in one piece', noStitches.status === 400 && noStitches.body?.code === 'STITCHES_NEEDED', [noStitches.status, noStitches.body?.code])
  const withStitches = await quick({ stitchesPerPiece: 8000 })
  const eOrderId: string | undefined = withStitches.body?.data?.orderId ?? withStitches.body?.data?.order?.id
  const eOrder = okay(withStitches) && eOrderId ? await prisma.jobWorkOrder.findUnique({ where: { id: eOrderId }, select: { id: true, stitchesPerPiece: true, lines: { select: { id: true } } } }) : null
  check('…and keeps 8,000 on its order', eOrder?.stitchesPerPiece === 8000, [withStitches.status, withStitches.body?.message, eOrder])
  if (eOrder) {
    const back = await receive([{ orderLineId: eOrder.lines[0].id, receivedQty: 10, warehouseId: store }])
    const eCharge = okay(back) ? await prisma.jobWorkCharge.findFirst({ where: { orderId: eOrder.id }, select: { qty: true, amount: true } }) : null
    check('10 pieces of 8,000 stitches at ₹2 per 1,000: 80 thousand stitches, ₹160', Number(eCharge?.qty) === 80 && Number(eCharge?.amount) === 160, [back.status, back.body?.message, eCharge])
  }

  // 7. Transport and the e-way bill added after saving.
  const badNo = await call('PATCH', `${JW}/${cP.id}/transport`, { eWayBillNo: '123' })
  check('an e-way bill number that is not 12 digits is refused', badNo.status === 400 && badNo.body?.code === 'EWAY_NO_BAD', [badNo.status, badNo.body?.code])
  const goodNo = await call('PATCH', `${JW}/${cP.id}/transport`, { eWayBillNo: '123456789012', vehicleNo: 'MH12ZZ0001', transporter: 'ZZTEST Lorry' })
  const afterNo = await prisma.jobWorkChallan.findUnique({ where: { id: cP.id }, select: { eWayBillNo: true, vehicleNo: true, transporter: true } })
  check('…a 12-digit one is saved on the challan after it went out, with the vehicle and transporter', okay(goodNo) && afterNo?.eWayBillNo === '123456789012' && afterNo.vehicleNo === 'MH12ZZ0001', [goodNo.status, goodNo.body?.message, afterNo])

  // 8. A job worker's store is never on a stock transfer.
  const transfer = await call('POST', '/inventory/transfers', { fromWarehouseId: store, toWarehouseId: A.store.id, lines: [{ itemId: piece, qty: 1 }] })
  check("a stock transfer into a job worker's store is refused", transfer.status === 400 && transfer.body?.code === 'JOB_WORK_STORE', [transfer.status, transfer.body?.code, transfer.body?.message])

  // 9. A challan waiting for approval holds what it will send.
  const holdItem = await itemNamed('ZZTEST Audit Hold')
  await countUp(holdItem, 5)
  const all = await bal(holdItem)
  const oH = await order({ operationId: print.id, lines: [{ inputItemId: holdItem, plannedQty: all + 1 }] })
  const waiting = await call('POST', JW, { jobWorkerId: A.supplier.id, orderId: oH.id, fromWarehouseId: store, lines: [{ itemId: holdItem, qty: all, declaredUnitValue: 41 }] })
  const second = okay(waiting) ? await call('POST', JW, { jobWorkerId: A.supplier.id, orderId: oH.id, fromWarehouseId: store, lines: [{ itemId: holdItem, qty: 1 }] }) : null
  check(
    'all of it on a challan waiting for approval: another challan for 1 more is refused, the stock is spoken for',
    okay(waiting) && waiting.body?.data?.status === 'PENDING_APPROVAL' && second?.status === 400 && second.body?.code === 'INSUFFICIENT_STOCK',
    [waiting.status, waiting.body?.data?.status, second?.status, second?.body?.message],
  )
  if (okay(waiting)) await call('PATCH', `${JW}/${waiting.body.data.id}/cancel`, { reason: 'ZZTEST audit check done' })

  // 10. Rework held by size: S and M of one item on one receipt, each sent back on its own.
  const sizes = await prisma.size.findMany({ take: 2, orderBy: { code: 'asc' }, select: { id: true, code: true } })
  if (sizes.length < 2) {
    check('two sizes on the demo database for the rework-by-size check', false, sizes)
    return
  }
  const sized = await itemNamed('ZZTEST Audit Sized Piece')
  for (const s of sizes) await countUp(sized, 4, s.id)
  const emb = await prisma.operation.findUniqueOrThrow({ where: { code: 'ZZJWEMB' } })
  const oS = await order({ operationId: emb.id, inspectionRequired: true, lines: sizes.map((s) => ({ inputItemId: sized, inputSizeId: s.id, plannedQty: 4 })) })
  await send(oS.id, sizes.map((s) => ({ itemId: sized, sizeId: s.id, qty: 4 })))
  const backS = await receive(oS.lines.map((l) => ({ orderLineId: l.id, receivedQty: 4, warehouseId: store })))
  const rLines = okay(backS) ? await prisma.jobWorkReturnLine.findMany({ where: { orderLineId: { in: oS.lines.map((l) => l.id) }, jobWorkReturn: { cancelledAt: null } }, select: { id: true, returnId: true } }) : []
  const checksOk = [{ check: 'Position', ok: true }, { check: 'Colour', ok: true }]
  const insp =
    rLines.length === 2 && new Set(rLines.map((l) => l.returnId)).size === 1
      ? await call('POST', `${RCV}/inspections`, { returnId: rLines[0].returnId, requestId: rid(), lines: rLines.map((l) => ({ returnLineId: l.id, inspectedQty: 4, passedQty: 2, reworkQty: 2, checks: checksOk })) })
      : null
  const sendS = insp && okay(insp) ? await call('POST', `${RCV}/${rLines[0].returnId}/rework`, { requestId: rid(), lines: [{ returnLineId: rLines[0].id, qty: 2 }] }) : null
  const sendM = sendS && okay(sendS) ? await call('POST', `${RCV}/${rLines[0].returnId}/rework`, { requestId: rid(), lines: [{ returnLineId: rLines[1].id, qty: 2 }] }) : null
  check(
    `rework held by size: 2 of ${sizes[0].code} sent back, then 2 of ${sizes[1].code} from the same receipt go too (not "0 held")`,
    !!sendM && okay(sendM),
    [backS.status, backS.body?.message, insp?.status, insp?.body?.message, sendS?.status, sendS?.body?.message, sendM?.status, sendM?.body?.message],
  )
}
