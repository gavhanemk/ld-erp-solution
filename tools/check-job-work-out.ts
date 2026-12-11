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
 */
import type { Prisma } from '@prisma/client'
import { prisma } from '../packages/database/src/index'
// @ts-expect-error a plain .mjs shared with check-job-work.mjs; tsx runs it as is
import { makeJobWorkMo } from './zztest-job-work-mo.mjs'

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

/** A ZZTEST job worker and the store standing for its floor, made once. */
async function unit(companyId: string, letter: 'A' | 'B') {
  const name = `ZZTEST JW Unit ${letter}`
  const supplier =
    (await prisma.supplier.findFirst({ where: { name } })) ??
    (await prisma.supplier.create({ data: { code: `ZZJW-${letter}`, name, category: 'SERVICE', state: 'Maharashtra', stateCode: '27' } }))
  const storeName = `ZZTEST JW Unit ${letter} floor`
  const store =
    (await prisma.warehouse.findFirst({ where: { name: storeName } })) ??
    (await prisma.warehouse.create({ data: { companyId, code: `ZZJW${letter}`, name: storeName, kind: 'JOB_WORK' } }))
  return { supplier, store }
}

async function main() {
  const email = process.env.E2E_EMAIL
  const password = process.env.E2E_PASSWORD
  if (!email || !password) { console.error('Set E2E_EMAIL and E2E_PASSWORD.'); process.exitCode = 2; return }
  const [{ current_database: dbName }] = await prisma.$queryRaw<{ current_database: string }[]>`select current_database()`
  if (dbName !== 'lderp_demo') { console.error('Refusing to run: not lderp_demo.'); process.exitCode = 2; return }

  const senderToken = await login(email, password)
  if (!senderToken) throw new Error('login failed')
  const call = caller(senderToken)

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
  const A = await unit(company.id, 'A')
  const B = await unit(company.id, 'B')
  const rate = Math.round(fabric.rate * 100) / 100

  const send = (body: Record<string, unknown>) =>
    call('POST', '/inventory/job-work', { process: 'ZZTEST embroidery', ...body })
  const lineOf = (challanId: string) => prisma.jobWorkChallanLine.findFirstOrThrow({ where: { challanId } })
  const challanOf = (id: string) => prisma.jobWorkChallan.findUniqueOrThrow({ where: { id } })
  const receive = (challanId: string, lineId: string, qty: number) =>
    call('POST', `/inventory/job-work/${challanId}/returns`, {
      theirChallanNo: `ZZ-${Date.now().toString().slice(-6)}`,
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

  const closeByHand = async () => {
    const r = await call('POST', `/inventory/job-work/${c4Id}/close`, { reason: 'ZZTEST unit will not return the rest' })
    const written = await prisma.jobWorkReturn.findFirst({ where: { challanId: c4Id, cancelledAt: null, notes: { startsWith: 'Closed by hand' } }, orderBy: { createdAt: 'desc' } })
    return { r, written }
  }
  const first = await closeByHand()
  const closed1 = await challanOf(c4Id)
  check('closed by hand, the rest is written off on a receipt of its own', okay(first.r) && !!first.written && closed1.status === 'CLOSED' && closed1.closedAt != null, [first.r.status, first.r.body?.message])
  if (!first.written) return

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
    theirChallanNo: `ZZ-${Date.now().toString().slice(-6)}`,
    lines: [{ challanLineId: c2LineAfter.id, consumedQty: 10, itemId: fabric.itemId, receivedQty: 10, wastedQty: 0, damagedQty: 0, rejectedQty: 0, warehouseId: fabric.warehouseId }],
  })

  await phaseOne({ call, approverCall, clerkCall, A, B, fabric, firstChallan: c1.body.data.challanNumber as string })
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
    const listed = await call('GET', `${ORD}?q=${encodeURIComponent(floor.orderNumber)}`)
    const listedAll = await call('GET', `${ORD}?source=ALL&q=${encodeURIComponent(floor.orderNumber)}`)
    check("the orders list is Job Work Out's by default; the floor's show with source=ALL", listed.body?.data?.length === 0 && listedAll.body?.data?.length === 1, [listed.body?.data?.length, listedAll.body?.data?.length])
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

main()
  .catch((e) => {
    fail++
    console.error('FAIL  the run stopped:', e?.message ?? e)
  })
  .finally(async () => {
    console.log(`\n${pass} passed, ${fail} failed`)
    if (fail) process.exitCode = 1
    await prisma.$disconnect()
  })
