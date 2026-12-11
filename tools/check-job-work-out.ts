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
import { prisma } from '../packages/database/src/index'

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
  const [fabric] = await prisma.$queryRaw<{ itemId: string; warehouseId: string; qty: number; rate: number }[]>`
    select s."itemId", s."warehouseId", sum(s."inQty" - s."outQty")::float qty,
           (sum((s."inQty" - s."outQty") * coalesce(s."unitRate", 0)) / nullif(sum(s."inQty" - s."outQty"), 0))::float rate
    from ld_erp.stock_ledger s
    join ld_erp.items i on i.id = s."itemId"
    join ld_erp.warehouses w on w.id = s."warehouseId"
    where s.ownership = 'OWNED' and s.grade = 'A' and s."sizeId" is null and s."brandId" is null
      and w.kind::text in ('GENERAL', 'RAW_MATERIAL') and i.name ilike 'ZZTEST Pack Fabric%' and i."isActive"
      and not exists (select 1 from ld_erp.items v where v."parentItemId" = i.id)
    group by 1, 2
    having sum(s."inQty" - s."outQty") >= 40
    order by 3 desc
    limit 1`
  check('found ZZTEST fabric with at least 40 in stock and a rate', !!fabric && fabric.rate > 0, fabric)
  if (!fabric || !(fabric.rate > 0)) return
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
