/**
 * The Job Work Delivery Challan's scan record and return tracking (1 Jan 2027). Through the API, by dry runs
 * (POST /inventory/job-work/preview saves and rolls back, so nothing is kept), and by reading the prints of
 * challans already on the test copy. Checks:
 *
 *   - a roll ticked, not scanned, goes only with its reason; with one, the challan keeps and prints how each roll
 *     went (scanned, or by hand with the reason);
 *   - our stock kept on stickers, typed by quantity past what has no sticker, goes only with its reason; within
 *     what has no sticker it goes as before; the rolls lookup says how much has no sticker;
 *   - nothing a dry run does is kept;
 *   - every challan's tracking adds up (Sent = Received + Short + Sent on + Pending, line by line and sticker by
 *     sticker) and its status follows from the figures; a challan nothing has come back on, or one waiting for
 *     approval, prints no tracking;
 *   - several challans on one manufacturing order each print their own stickers only.
 *
 * Reads the local test copy only (refuses any other database). Keeps, once, the ZZTEST job worker the dry-run
 * check makes.
 *
 *   DATABASE_URL=<test copy> E2E_EMAIL=... E2E_PASSWORD=... E2E_API=http://localhost:5101/api \
 *     npx tsx ../../tools/check-challan-tracking.ts
 */
import { PrismaClient } from '@prisma/client'
import { positionOf } from '../apps/api/src/services/package.service'

const API = (process.env.E2E_API || 'http://localhost:5101/api').replace(/\/+$/, '')
if (!/localhost:5433\/lderp_(register|demo)/.test(process.env.DATABASE_URL ?? '')) {
  console.error('Refusing to run: DATABASE_URL is not a local test copy.')
  process.exit(2)
}
const prisma = new PrismaClient()
let pass = 0
let fail = 0
const check = (name: string, ok: boolean, got?: unknown) => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  — ${JSON.stringify(got).slice(0, 500)}`}`)
}
const near = (a: number, b: number) => Math.abs(a - b) < 0.002

let token = ''
async function call(method: string, path: string, body?: unknown) {
  const r = await fetch(`${API}${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: r.status, body: (await r.json().catch(() => null)) as any }
}

async function zzJobWorker() {
  const name = 'ZZTEST Preview Job Worker'
  return (
    (await prisma.supplier.findFirst({ where: { name }, select: { id: true } })) ??
    prisma.supplier.create({ data: { code: 'ZZTEST-PJW', name, category: 'FABRIC', isJobWorker: true, state: 'Maharashtra', stateCode: '27' }, select: { id: true } })
  )
}

async function main() {
  const login = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) })
  token = ((await login.json()) as { accessToken?: string }).accessToken ?? ''
  if (!token) throw new Error('Could not sign in: set E2E_EMAIL and E2E_PASSWORD')

  // ── Sent: how each roll went ──
  const [worker, wash] = await Promise.all([zzJobWorker(), prisma.operation.findFirst({ where: { code: 'OP-WSH' }, select: { id: true } })])
  if (!wash) throw new Error('Test copy is missing the Washing process (OP-WSH)')
  // Our own item with two whole rolls free in one store, not on any challan yet.
  const onChallans = new Set((await prisma.jobWorkChallanRoll.findMany({ where: { packageId: { not: null }, line: { challan: { status: { in: ['PENDING_APPROVAL'] } } } }, select: { packageId: true } })).map((r) => r.packageId!))
  const free = (await prisma.stockPackage.findMany({
    // In one of our own stores: rolls already at a job worker's store are theirs to send on, not ours to send.
    where: { status: 'IN_STOCK', ownership: 'OWNED', brandId: null, grade: 'A', item: { code: 'FAB-COT-001' }, warehouse: { kind: { not: 'JOB_WORK' } } },
    orderBy: { createdAt: 'asc' },
    select: { id: true, qty: true, warehouseId: true, itemId: true, barcode: true, code: true },
    take: 50,
  })).filter((p) => !onChallans.has(p.id))
  const store = free[0]?.warehouseId
  const two = free.filter((p) => p.warehouseId === store).slice(0, 2)
  if (two.length < 2 || !store) throw new Error('Test copy needs two rolls of FAB-COT-001 in one store: run tools/seed-job-work-demo.ts (set H)')
  const itemId = two[0].itemId
  const jwState = async () =>
    JSON.stringify({
      challans: await prisma.jobWorkChallan.count(),
      orders: await prisma.jobWorkOrder.count(),
      movements: await prisma.stockLedger.count({ where: { itemId } }),
      rolls: await prisma.stockPackage.findMany({ where: { id: { in: two.map((p) => p.id) } }, select: { status: true, qty: true, warehouseId: true } }),
      series: await prisma.numberSeries.findMany({ where: { docType: { in: ['JW', 'JWO'] } }, select: { id: true, lastNumber: true } }),
    })
  const before = await jwState()
  const base = { jobWorkerId: worker.id, operationId: wash.id, fromWarehouseId: store, notes: 'ZZTEST challan tracking' }
  const roll = (p: (typeof two)[number], extra: object) => ({ packageId: p.id, qty: Number(p.qty), ...extra })
  const bothQty = two.reduce((t, p) => t + Number(p.qty), 0)

  const noWhy = await call('POST', '/inventory/job-work/preview', { ...base, lines: [{ itemId, qty: bothQty, rolls: [roll(two[0], { scanned: true }), roll(two[1], { scanned: false })] }] })
  check('a roll ticked, not scanned, with no reason is refused', noWhy.status === 400 && /why a roll goes without scanning/i.test(JSON.stringify(noWhy.body)), { status: noWhy.status, msg: noWhy.body?.message })

  const withWhy = await call('POST', '/inventory/job-work/preview', {
    ...base,
    lines: [{ itemId, qty: bothQty, rolls: [roll(two[0], { scanned: true, manualReason: 'should be dropped' }), roll(two[1], { scanned: false, manualReason: 'Scanner not working' })] }],
  })
  const printed = withWhy.body?.data?.challan?.lines?.[0]?.rolls ?? []
  const r0 = printed.find((r: any) => r.packageId === two[0].id)
  const r1 = printed.find((r: any) => r.packageId === two[1].id)
  check('…with its reason it goes, and the challan keeps how each roll went', withWhy.status === 200 && r0?.scanned === true && r1?.scanned === false, { status: withWhy.status, msg: withWhy.body?.message, r0, r1 })
  check('…the reason is kept for the roll by hand only, not for the scanned one', r1?.manualReason === 'Scanner not working' && r0?.manualReason == null, { r0: r0?.manualReason, r1: r1?.manualReason })
  check('…and a send-out preview prints no return tracking', withWhy.body?.data?.challan?.tracking == null, withWhy.body?.data?.challan?.tracking)

  const oldWay = await call('POST', '/inventory/job-work/preview', { ...base, lines: [{ itemId, qty: Number(two[0].qty), rolls: [roll(two[0], {})] }] })
  check('a roll sent as before (no scan flag: the MO screen and older forms) still goes', oldWay.status === 200, { status: oldWay.status, msg: oldWay.body?.message })

  // ── Typed by quantity ──
  const info = (await call('GET', `/inventory/job-work/rolls?${new URLSearchParams({ warehouseId: store, itemId })}`)).body?.data
  const loose = Number(info?.loose)
  check('the rolls lookup says how much here has no sticker', typeof info?.loose === 'number' && loose >= 0, info?.loose)
  const onHand = (await positionOf(prisma as never, { itemId, warehouseId: store, ownership: 'OWNED', ownerCustomerId: null })).inStore
  const past = Math.min(onHand, Math.round((loose + Number(two[0].qty)) * 1000) / 1000)
  if (past > loose + 0.001) {
    const typedNoWhy = await call('POST', '/inventory/job-work/preview', { ...base, lines: [{ itemId, qty: past }] })
    check('our stock on stickers typed past what has no sticker, with no reason, is refused', typedNoWhy.status === 400 && typedNoWhy.body?.code === 'NO_SCAN_REASON', { status: typedNoWhy.status, code: typedNoWhy.body?.code, msg: typedNoWhy.body?.message })
    const typedWhy = await call('POST', '/inventory/job-work/preview', { ...base, lines: [{ itemId, qty: past, manualReason: 'Urgent' }] })
    check('…with its reason it goes, and the line keeps the reason', typedWhy.status === 200 && typedWhy.body?.data?.challan?.lines?.[0]?.manualReason === 'Urgent', { status: typedWhy.status, msg: typedWhy.body?.message, why: typedWhy.body?.data?.challan?.lines?.[0]?.manualReason })
  } else console.log('SKIP  typed past what has no sticker: the store holds no more than that')
  if (loose >= 1) {
    const within = await call('POST', '/inventory/job-work/preview', { ...base, lines: [{ itemId, qty: Math.min(1, loose) }] })
    check('typed within what has no sticker, it goes with no reason, as before', within.status === 200, { status: within.status, msg: within.body?.message })
  } else console.log('SKIP  typed within what has no sticker: none here without a sticker')
  check('nothing the dry runs did is kept: no challan, no order, no stock or roll moved, no number taken', (await jwState()) === before, { before, after: await jwState() })

  // ── Return tracking, on the challans already on the test copy ──
  const challans = await prisma.jobWorkChallan.findMany({
    where: { status: { in: ['SENT', 'PARTLY_BACK', 'CLOSED'] } },
    orderBy: { createdAt: 'desc' },
    select: { id: true, challanNumber: true, status: true, _count: { select: { returns: { where: { cancelledAt: null } } } } },
    take: 60,
  })
  let read = 0
  let addsUp = true
  let statusRight = true
  let stickersAddUp = true
  let noneWithout = true
  const bad: unknown[] = []
  for (const c of challans) {
    const p = await call('GET', `/inventory/job-work/${c.id}/print`)
    if (p.status !== 200) {
      bad.push({ c: c.challanNumber, status: p.status, msg: p.body?.message })
      continue
    }
    read++
    const t = p.body?.data?.challan?.tracking
    const onward = await prisma.jobWorkChallanSource.count({ where: { parentLine: { challanId: c.id }, line: { challan: { status: { not: 'CANCELLED' } } } } })
    if (!c._count.returns && !onward) {
      if (t != null) (noneWithout = false), bad.push({ c: c.challanNumber, why: 'tracking with nothing back' })
      continue
    }
    if (!t) {
      bad.push({ c: c.challanNumber, why: 'no tracking with receipts against it' })
      addsUp = false
      continue
    }
    for (const l of t.lines) {
      if (!near(l.sent, l.received + l.short + l.sentOn + l.pending)) (addsUp = false), bad.push({ c: c.challanNumber, l })
      const want = l.pending >= l.sent - 0.0005 ? 'SENT' : l.pending > 0.0005 ? 'PARTLY_RECEIVED' : l.short > 0.0005 ? 'SHORT_RECEIVED' : 'RECEIVED'
      if (l.status !== want) (statusRight = false), bad.push({ c: c.challanNumber, l, want })
    }
    for (const s of t.stickers) if (!s.sentOnTo && !near(s.sent, s.received + s.short + s.pending)) (stickersAddUp = false), bad.push({ c: c.challanNumber, s })
    if (c.status === 'CLOSED' && t.lines.some((l: any) => l.pending > 0.0005)) (statusRight = false), bad.push({ c: c.challanNumber, why: 'closed with some pending' })
  }
  check(`the prints read (${read} of ${challans.length} challans)`, read === challans.length, bad.slice(0, 3))
  check('every line adds up: Sent = Received + Short received + Sent on + Pending', addsUp, bad.slice(0, 3))
  check('…and its status follows from the figures; a closed challan has nothing pending', statusRight, bad.slice(0, 3))
  check('every sticker adds up: Sent = Received + Short + Pending', stickersAddUp, bad.slice(0, 3))
  check('a challan nothing has come back on, or gone on from, prints no tracking', noneWithout, bad.slice(0, 3))
  const waiting = await prisma.jobWorkChallan.findFirst({ where: { status: 'PENDING_APPROVAL' }, select: { id: true } })
  if (waiting) {
    const w = await call('GET', `/inventory/job-work/${waiting.id}/print`)
    check('a challan waiting for approval prints no tracking', w.status === 200 && w.body?.data?.challan?.tracking == null, { status: w.status, t: w.body?.data?.challan?.tracking })
  }
  // A partly received challan with stickers: the one the guide walks through, if there.
  const part = await prisma.jobWorkChallan.findFirst({ where: { status: 'PARTLY_BACK', lines: { some: { rolls: { some: {} } } } }, select: { id: true, challanNumber: true } })
  if (part) {
    const t = (await call('GET', `/inventory/job-work/${part.id}/print`)).body?.data?.challan?.tracking
    check(`${part.challanNumber}: partly back reads Partially received, with a pending figure and its receipts`, t?.status === 'PARTLY_RECEIVED' && t.lines.some((l: any) => l.pending > 0) && t.receipts.length > 0, t && { status: t.status, lines: t.lines, receipts: t.receipts.length })
    check('…and every sticker names the receipt that brought it back, or is still pending', t?.stickers.every((s: any) => s.receipts.length > 0 || s.pending > 0 || s.sentOnTo), t?.stickers)
  }

  // ── Several challans on one manufacturing order: each its own stickers ──
  const mos = await prisma.jobWorkChallan.groupBy({ by: ['orderId'], where: { status: { not: 'CANCELLED' }, fromJobWorkerId: null, orderId: { not: null }, order: { moId: { not: null } } }, _count: true })
  const several = mos.filter((m) => m._count > 1).map((m) => m.orderId!)
  const moOf = several.length ? await prisma.jobWorkOrder.findMany({ where: { id: { in: several } }, select: { moId: true } }) : []
  const moId = moOf[0]?.moId
  if (moId) {
    const ones = await prisma.jobWorkChallan.findMany({ where: { order: { moId }, status: { not: 'CANCELLED' }, fromJobWorkerId: null }, select: { id: true, challanNumber: true, lines: { select: { rolls: { select: { packageId: true } } } } } })
    const seen = new Map<string, string>()
    let twice: unknown = null
    for (const c of ones) {
      const p = (await call('GET', `/inventory/job-work/${c.id}/print`)).body?.data?.challan
      const printedIds = (p?.lines ?? []).flatMap((l: any) => l.rolls.map((r: any) => r.packageId)).filter(Boolean).sort()
      const ownIds = c.lines.flatMap((l) => l.rolls.map((r) => r.packageId)).filter(Boolean).sort()
      if (JSON.stringify(printedIds) !== JSON.stringify(ownIds)) twice = { c: c.challanNumber, printedIds, ownIds }
      for (const id of ownIds) {
        if (seen.has(id!) && !twice) twice = { id, on: [seen.get(id!), c.challanNumber] }
        seen.set(id!, c.challanNumber)
      }
    }
    check(`several challans on one MO (${ones.length}) each print their own stickers, none on two`, ones.length > 1 && twice === null, twice)
  } else console.log('SKIP  no manufacturing order with two challans on the test copy')

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
