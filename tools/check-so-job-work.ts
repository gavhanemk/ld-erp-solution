/**
 * The job worker and job work charge from the BOM to the sales order and the MO (31 Dec 2026, the owner: "If Job Work
 * Charges and Job Worker Name are entered/selected in BOM, automatically pre-fill both fields in SO and MO forms. Keep
 * both fields editable in SO and MO").
 *
 *   npx tsx tools/check-so-job-work.ts --pure    the rules only, no database
 *   npx tsx tools/check-so-job-work.ts           the rules, then the local test database and its API
 *
 * The database part runs on the local demo database only (lderp_demo, port 5433) and its API (CHECK_API, default
 * http://localhost:5101/api), signed in as E2E_EMAIL / E2E_PASSWORD. It refuses any other database. It makes a
 * throwaway approved BOM in a colour of its own and a throwaway sales order, and removes both when it finishes; the
 * suppliers it marks are put back as they were.
 */
import { readAgainstRoute, type NamedPlan } from '../apps/api/src/services/moHowMade.service'
import { jobWorkForViewer, keepHiddenJobWorkRates } from '../apps/api/src/routes/sales.routes'
import type { AuthRequest } from '../apps/api/src/middleware/auth'

const API = process.env.CHECK_API ?? 'http://localhost:5101/api'

let passed = 0
let failed = 0
const check = (what: string, ok: boolean, got?: unknown) => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${ok ? '' : `  — got ${JSON.stringify(got)}`}`)
}

const pair = { jobWorkerId: 'w1', jobWorkerName: 'Asha Garments', rate: 80 }
const plan = (mode: NamedPlan['mode'], operationIds: string[]): NamedPlan =>
  ({
    mode,
    jobWorkerId: null,
    jobWorkerName: null,
    rate: null,
    rows: operationIds.map((operationId) => ({ operationId, process: 'Job Work', jobWorkerId: 'w1', jobWorkerName: 'Asha Garments', rate: 80 })),
    pair,
  }) as unknown as NamedPlan

function pureChecks() {
  // ── The BOM's job work read against the routing.
  const off = readAgainstRoute(plan('SOME_OUTSIDE', ['op-jw']), ['op-cut', 'op-stitch'])
  check('job work on a process that is no stage of the routing is the whole garment at the job worker', off.mode === 'COMPLETE_OUTSOURCE' && off.whole === true, off)
  check('… with the BOM’s job worker and charge', off.jobWorkerId === 'w1' && off.jobWorkerName === 'Asha Garments' && off.rate === 80, off)
  const on = readAgainstRoute(plan('SOME_OUTSIDE', ['op-stitch']), ['op-cut', 'op-stitch'])
  check('job work on a stage of the routing stays that stage at the job worker', on.mode === 'SOME_OUTSIDE' && !on.whole, on)
  const noRoute = readAgainstRoute(plan('SOME_OUTSIDE', ['op-jw']), [])
  check('no routing yet: read as the BOM has it', noRoute.mode === 'SOME_OUTSIDE' && !noRoute.whole, noRoute)
  const complete = { ...plan('COMPLETE_OUTSOURCE', []), jobWorkerId: 'w1', rate: 150 } as NamedPlan
  check('a Complete outsource BOM is left as it is', readAgainstRoute(complete, ['op-cut']) === complete)

  // ── The charge is a cost: hidden from, and never set by, one who may not see costs.
  const costs = { user: { id: 'u', role: 'Admin', permissions: ['masters.costing:view', 'sales:edit'] } } as unknown as AuthRequest
  const plain = { user: { id: 'u', role: 'Sales', permissions: ['sales:view', 'sales:edit'] } } as unknown as AuthRequest
  const dec = (n: number) => ({ toString: () => String(n), valueOf: () => n }) as never
  const before = [
    { id: 'l1', itemId: 'shirt', jobWorkRate: dec(80) },
    { id: 'l2', itemId: 'trouser', jobWorkRate: null },
  ]
  const typed = [{ id: 'l1', itemId: 'shirt', jobWorkRate: 999 }]
  keepHiddenJobWorkRates(costs, typed, before)
  check('one who sees costs sets the charge', typed[0].jobWorkRate === 999, typed)
  const amended: Array<{ id?: string; itemId: string; jobWorkRate?: number | null }> = [{ id: 'l1', itemId: 'shirt', jobWorkRate: 5 }, { itemId: 'new', jobWorkRate: 7 }]
  keepHiddenJobWorkRates(plain, amended, before)
  check('one who may not see costs keeps the line’s charge as it was (same line)', amended[0].jobWorkRate === 80, amended)
  check('… and a new line of theirs starts with none', amended[1].jobWorkRate === null, amended)
  const draft: Array<{ id?: string; itemId: string; jobWorkRate?: number | null }> = [{ itemId: 'shirt' }]
  keepHiddenJobWorkRates(plain, draft, before)
  check('… on a draft, the same garment keeps its charge', draft[0].jobWorkRate === 80, draft)
  const order = { lines: [{ jobWorkRate: 80, jobWorkerId: 'w1' }] }
  check('the saved order goes back with the charge to one who sees costs', jobWorkForViewer(costs, order).lines[0].jobWorkRate === 80)
  const hidden = jobWorkForViewer(plain, order).lines[0]
  check('… and blank, the job worker still named, to one who may not', hidden.jobWorkRate === null && hidden.jobWorkerId === 'w1', hidden)
}

type Body = { success?: boolean; data?: any; code?: string; message?: string; error?: { code?: string; message?: string } }

async function databaseChecks() {
  const { prisma } = await import('../packages/database/src/index')
  const { checksCustomer } = await import('./test-orders')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_demo') {
    console.error(`Refusing to run the database part: ${db} is not the local test database.`)
    process.exitCode = 2
    await prisma.$disconnect()
    return
  }
  const email = process.env.E2E_EMAIL ?? process.env.CHECK_EMAIL
  const password = process.env.E2E_PASSWORD ?? process.env.CHECK_PASSWORD
  if (!email || !password) {
    console.error('Set E2E_EMAIL and E2E_PASSWORD to an admin of the local test database for the API part.')
    process.exitCode = 2
    await prisma.$disconnect()
    return
  }
  const login = (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) }).then((r) =>
    r.json(),
  )) as { accessToken?: string; data?: { accessToken?: string } }
  const token = login.accessToken ?? login.data?.accessToken
  if (!token) throw new Error(`Could not sign in to ${API}.`)
  const me = await prisma.user.findUniqueOrThrow({ where: { email }, select: { lastLoginAt: true } })
  if (!me.lastLoginAt || Date.now() - me.lastLoginAt.getTime() > 60_000) throw new Error('The API is not on the local test database. Stopping.')
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${API}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    const json = (await r.json().catch(() => ({}))) as Body
    return { status: r.status, body: json, code: json.code ?? json.error?.code, message: json.message ?? json.error?.message ?? '' }
  }

  const item = await prisma.item.findFirstOrThrow({
    where: { type: 'FINISHED_GOOD', isActive: true, style: { isActive: true, stage: 'PRODUCTION', sizeGroupId: { not: null } } },
    orderBy: { code: 'asc' },
    select: { id: true, hsnCode: true, styleId: true, style: { select: { sizeGroupId: true } } },
  })
  const sizes = await prisma.size.findMany({ where: { sizeGroupId: item.style!.sizeGroupId! }, orderBy: { sequence: 'asc' }, take: 2, select: { id: true } })
  // The demo's own suppliers (their state set), not one added by hand while testing. Put back at the end.
  const [a, b, c] = await prisma.supplier.findMany({ where: { isActive: true, state: { not: null } }, orderBy: { code: 'asc' }, take: 3, select: { id: true, name: true, isJobWorker: true } })
  const was = new Map([a, b, c].map((s) => [s.id, s.isJobWorker]))
  await prisma.supplier.updateMany({ where: { id: { in: [a.id, b.id] } }, data: { isJobWorker: true } })
  await prisma.supplier.update({ where: { id: c.id }, data: { isJobWorker: false } })
  const hsnWas = item.hsnCode
  if (!item.hsnCode) await prisma.item.update({ where: { id: item.id }, data: { hsnCode: '6205' } })

  const colour = `ZZCHECK-${Date.now()}`
  const rated = await prisma.item.findFirstOrThrow({ where: { isActive: true, standardRate: { gt: 0 }, type: { not: 'FINISHED_GOOD' } }, select: { id: true } })
  const bom = await prisma.bOM.create({
    data: {
      styleId: item.styleId!,
      version: 'ZZ1.0',
      color: colour,
      colors: [colour],
      status: 'APPROVED',
      approvedAt: new Date(),
      notes: 'check-so-job-work: throwaway, removed by the check',
      lines: { create: [{ componentItemId: rated.id, qtyPerUnit: 1, effectiveQty: 1, unitCost: 100, totalCost: 100 }] },
    },
    select: { id: true },
  })
  const costRow = (extra: Record<string, unknown>) => ({ bomId: bom.id, kind: 'JOB_WORK' as const, basis: 'PER_PIECE' as const, name: 'Job Work', value: 0, amount: 0, ...extra })
  const setRows = async (rows: Array<Record<string, unknown>>) => {
    await prisma.bOMCostLine.deleteMany({ where: { bomId: bom.id } })
    for (const [i, r] of rows.entries()) await prisma.bOMCostLine.create({ data: { ...costRow(r), sortOrder: i } as never })
  }
  let soId: string | undefined
  try {
    // ── The BOM's pair, as the SO form reads it.
    await setRows([{ name: 'Complete outsource', completeOutsource: true, supplierId: a.id, value: 150, amount: 150 }])
    const price = await call('GET', `/sales/quotations/bom-price?itemId=${item.id}&color=${encodeURIComponent(colour)}`)
    check('the SO form reads the BOM’s job worker and charge (Complete outsource row)', price.body.jobWork?.jobWorkerId === a.id && price.body.jobWork?.jobWorkerName === a.name && price.body.jobWork?.rate === 150, price.body.jobWork ?? price.body)

    const first = await call('GET', `/production/orders/job-work-plan?bomId=${bom.id}`)
    const stageOps: string[] = (first.body.data?.route?.stages ?? []).map((s: { operationId: string }) => s.operationId)
    check('the MO form reads the same BOM as the whole garment at the job worker', first.body.data?.mode === 'COMPLETE_OUTSOURCE' && first.body.data?.jobWorkerId === a.id && first.body.data?.rate === 150, first.body.data ?? first.body)

    const offRoute = await prisma.operation.findFirst({ where: { isActive: true, id: { notIn: stageOps } }, select: { id: true, name: true } })
    if (offRoute && stageOps.length) {
      await setRows([
        { name: offRoute.name, operationId: offRoute.id, supplierId: a.id, value: 50, amount: 50 },
        { name: offRoute.name, operationId: offRoute.id, supplierId: a.id, value: 30, amount: 30 },
      ])
      const p = (await call('GET', `/production/orders/job-work-plan?bomId=${bom.id}`)).body.data
      check('job work on a process that is no stage of the routing: the whole garment at that job worker', p?.mode === 'COMPLETE_OUTSOURCE' && p?.whole === true, p)
      check('… at the sum of the rows (₹80/pc)', p?.jobWorkerId === a.id && p?.rate === 80, p)
      const pr = (await call('GET', `/sales/quotations/bom-price?itemId=${item.id}&color=${encodeURIComponent(colour)}`)).body.jobWork
      check('… and the SO form reads the same pair', pr?.jobWorkerId === a.id && pr?.rate === 80, pr)

      await setRows([{ name: 'On a stage', operationId: stageOps[0], supplierId: a.id, value: 12, amount: 12 }])
      const s = (await call('GET', `/production/orders/job-work-plan?bomId=${bom.id}`)).body.data
      check('job work on a stage of the routing stays that stage at the job worker', s?.mode === 'SOME_OUTSIDE' && !s?.whole, s)

      await setRows([
        { name: offRoute.name, operationId: offRoute.id, supplierId: a.id, value: 10, amount: 10 },
        { name: 'On a stage', operationId: stageOps[0], supplierId: b.id, value: 5, amount: 5 },
      ])
      const two = (await call('GET', `/sales/quotations/bom-price?itemId=${item.id}&color=${encodeURIComponent(colour)}`)).body.jobWork
      check('two job workers on the BOM: no one job worker to fill in, the charge still the sum', two?.jobWorkerId === null && two?.rate === 15, two)
    } else check('setup: a process off the routing to test with', false, { offRoute, stageOps })

    // ── The sales order line keeps its own job worker and charge.
    const customer = await checksCustomer(prisma, call)
    const line = (extra: Record<string, unknown>) => ({ itemId: item.id, totalQty: 3, unitPrice: 400, sizes: [{ sizeId: sizes[0].id, qty: 2 }, { sizeId: sizes[1].id, qty: 1 }], ...extra })
    const order = (lines: unknown[], extra: Record<string, unknown> = {}) => ({ customerId: customer.id, isJobWork: false, customerPORef: `ZZ-JW-${colour.slice(-6)}`, lines, ...extra })
    const made = await call('POST', '/sales/orders', order([line({ jobWorkerId: a.id, jobWorkRate: 150 })]))
    soId = made.body.data?.id
    const stored = soId ? await prisma.salesOrderLine.findFirst({ where: { soId }, select: { jobWorkerId: true, jobWorkRate: true } }) : null
    check('a draft saves the line’s job worker and charge', made.status === 201 && stored?.jobWorkerId === a.id && Number(stored?.jobWorkRate) === 150, stored ?? made.body)
    const read = (await call('GET', `/sales/orders/${soId}`)).body.data
    check('… and reads them back, the job worker by name', read?.lines?.[0]?.jobWorker?.name === a.name && Number(read?.lines?.[0]?.jobWorkRate) === 150, read?.lines?.[0])

    const changed = await call('PATCH', `/sales/orders/${soId}`, order([line({ jobWorkerId: b.id, jobWorkRate: 90 })]))
    const after = await prisma.salesOrderLine.findFirst({ where: { soId }, select: { jobWorkerId: true, jobWorkRate: true } })
    check('both can be changed on the order', changed.status === 200 && after?.jobWorkerId === b.id && Number(after?.jobWorkRate) === 90, after ?? changed.body)

    const notWorker = await call('PATCH', `/sales/orders/${soId}`, order([line({ jobWorkerId: c.id, jobWorkRate: 90 })]))
    check('a supplier not marked Job worker is refused', notWorker.status === 400 && notWorker.code === 'BAD_JOB_WORKER', notWorker)
    await prisma.supplier.update({ where: { id: b.id }, data: { isJobWorker: false } })
    const kept = await call('PATCH', `/sales/orders/${soId}`, order([line({ jobWorkerId: b.id, jobWorkRate: 90 })]))
    check('a job worker already on the order is kept after being un-marked', kept.status === 200, kept)
    await prisma.supplier.update({ where: { id: b.id }, data: { isJobWorker: true } })
    const negative = await call('PATCH', `/sales/orders/${soId}`, order([line({ jobWorkerId: b.id, jobWorkRate: -1 })]))
    check('a negative charge is refused', negative.status === 400, negative)

    const cleared = await call('PATCH', `/sales/orders/${soId}`, order([line({ jobWorkerId: null, jobWorkRate: null })]))
    const none = await prisma.salesOrderLine.findFirst({ where: { soId }, select: { jobWorkerId: true, jobWorkRate: true } })
    check('both can be cleared', cleared.status === 200 && none?.jobWorkerId === null && none?.jobWorkRate === null, none ?? cleared.body)

    const old = await call('PATCH', `/sales/orders/${soId}`, order([line({})]))
    check('an order saved with no job work fields (an older form) still saves', old.status === 200, old)

    // ── Confirmed, the MO made from it starts from the line's job worker and charge.
    const confirmed = await call('PATCH', `/sales/orders/${soId}`, order([line({ jobWorkerId: a.id, jobWorkRate: 120 })], { confirm: true, creditReleaseReason: 'Demo test order' }))
    check('setup: the order confirmed', confirmed.status === 200, confirmed.body.message ?? confirmed.body)
    const planned = (await call('GET', `/production/plan?soId=${soId}`)).body.data
    const pl = planned?.lines?.[0]?.jobWork
    check('the MO form reads the order line’s job worker and charge', pl?.jobWorkerId === a.id && pl?.jobWorkerName === a.name && pl?.rate === 120, planned?.lines?.[0] ?? planned)
    check('… and the order it reads carries no charge on its lines', planned?.order?.lines?.every((l: Record<string, unknown>) => !('jobWorkRate' in l)), planned?.order?.lines)

    const saved = (await call('GET', `/sales/orders/${soId}`)).body.data
    const amendLine = (extra: Record<string, unknown>) => ({
      id: saved.lines[0].id,
      itemId: item.id,
      totalQty: 3,
      unitPrice: 400,
      sizes: saved.lines[0].sizes.map((z: { sizeId: string; qty: unknown }) => ({ sizeId: z.sizeId, qty: Number(z.qty) })),
      ...extra,
    })
    const amend = await call('POST', `/sales/orders/${soId}/amend`, { ...order([amendLine({ jobWorkerId: b.id, jobWorkRate: 95 })]), reason: 'Test: another job worker' })
    const am = await prisma.salesOrderLine.findFirst({ where: { soId }, select: { jobWorkerId: true, jobWorkRate: true } })
    check('an amendment changes the job worker and charge', amend.status === 200 && am?.jobWorkerId === b.id && Number(am?.jobWorkRate) === 95, am ?? amend.body)
    const amend2 = await call('POST', `/sales/orders/${soId}/amend`, { ...order([amendLine({ jobWorkerId: null, jobWorkRate: null })]), reason: 'Test: no job worker' })
    const am2 = await prisma.salesOrderLine.findFirst({ where: { soId }, select: { jobWorkerId: true, jobWorkRate: true } })
    check('… and can clear them', amend2.status === 200 && am2?.jobWorkerId === null && am2?.jobWorkRate === null, am2 ?? amend2.body)
  } finally {
    if (soId) {
      await prisma.auditLog.deleteMany({ where: { entityId: soId } })
      await prisma.salesOrder.delete({ where: { id: soId } }).catch(async (e) => {
        const { closeTestOrder } = await import('./test-orders')
        console.log(`(the test order could not be removed: ${String(e).slice(0, 120)}; ${await closeTestOrder(call, soId)})`)
      })
    }
    for (const [id, v] of was) await prisma.supplier.update({ where: { id }, data: { isJobWorker: v, isActive: true } })
    if (!hsnWas) await prisma.item.update({ where: { id: item.id }, data: { hsnCode: hsnWas } })
    await prisma.auditLog.deleteMany({ where: { entityType: 'BOM', entityId: bom.id } })
    await prisma.bOMCostLine.deleteMany({ where: { bomId: bom.id } })
    await prisma.bOMLine.deleteMany({ where: { bomId: bom.id } })
    await prisma.bomColourCost.deleteMany({ where: { bomId: bom.id } })
    await prisma.bOM.delete({ where: { id: bom.id } })
    await prisma.$disconnect()
  }
}

async function main() {
  pureChecks()
  if (!process.argv.includes('--pure')) await databaseChecks()
  console.log(`${failed ? 'FAILED' : 'DONE'}: ${passed} passed, ${failed} failed`)
  if (failed) process.exitCode = 1
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
