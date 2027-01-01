/**
 * Job work Part 1 — the BOM (30 Dec 2026, the owner; docs/superpowers/specs/2026-12-30-job-work-from-orders-design.md):
 * no rate or process is filled by itself, a Job Work row names its process and job worker, and Complete outsource
 * covers every stage except our Final QC and Packing.
 *
 *   npx tsx tools/check-bom-job-work.ts --pure    the rules only, no database
 *   npx tsx tools/check-bom-job-work.ts           the rules, then the local test database and its API
 *
 * The database part runs on the local demo database only (lderp_demo, port 5433) and its API (CHECK_API, default
 * http://localhost:5101/api), signed in as the demo seed's admin. It refuses any other database. It makes a
 * throwaway draft BOM and removes only the rows it made.
 */
import { completeOutsourceCover } from '../packages/shared/src/index'
import { costBom } from '../apps/api/src/services/bom.service'
import { bomCostLinesSchema } from '../apps/api/src/schemas/master.schemas'

const API = process.env.CHECK_API ?? 'http://localhost:5101/api'
const LOCAL_DATABASES = ['lderp_demo']

let passed = 0
let failed = 0
const check = (what: string, ok: boolean, got?: unknown) => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${ok ? '' : `  — got ${JSON.stringify(got)}`}`)
}
const names = (xs: Array<{ name: string }>) => xs.map((x) => x.name).join(', ')

type Stage = { name: string; sequence: number; kind: string; isQcStep?: boolean }
const route: Stage[] = [
  { name: 'Cutting', sequence: 1, kind: 'CUTTING' },
  { name: 'Stitching', sequence: 2, kind: 'STITCHING' },
  { name: 'Line QC', sequence: 3, kind: 'QC' },
  { name: 'Washing', sequence: 4, kind: 'OTHER' },
  { name: 'Finishing', sequence: 5, kind: 'FINISHING' },
  { name: 'Final QC', sequence: 6, kind: 'QC' },
  { name: 'Packing', sequence: 7, kind: 'PACKING' },
]

function coverChecks() {
  const c = completeOutsourceCover(route)
  check('complete outsource: every production stage and the QC between them go out', names(c.outside) === 'Cutting, Stitching, Line QC, Washing, Finishing', names(c.outside))
  check('… Final QC and Packing stay with us', names(c.ours) === 'Final QC, Packing', names(c.ours))
  check('… Final QC is the last QC stage after production', c.finalQc?.name === 'Final QC', c.finalQc)
  check('… four production stages counted', c.production === 4, c.production)

  const reversed = completeOutsourceCover([...route].reverse())
  check('the order the stages are given in does not matter', names(reversed.outside) === names(c.outside) && reversed.finalQc?.name === 'Final QC', names(reversed.outside))

  const noFinal = completeOutsourceCover(route.filter((s) => s.name !== 'Final QC'))
  check('a route with no QC after production has no Final QC', noFinal.finalQc === null, noFinal.finalQc)
  check('… and everything but Packing goes out', names(noFinal.outside) === 'Cutting, Stitching, Line QC, Washing, Finishing', names(noFinal.outside))

  const flagged = completeOutsourceCover([
    { name: 'Stitching', sequence: 1, kind: 'STITCHING' },
    { name: 'Audit', sequence: 2, kind: 'OTHER', isQcStep: true },
    { name: 'Packing', sequence: 3, kind: 'PACKING' },
  ])
  check('a stage marked as a QC step counts as QC', flagged.finalQc?.name === 'Audit' && names(flagged.outside) === 'Stitching', flagged)

  const none = completeOutsourceCover([
    { name: 'Final QC', sequence: 1, kind: 'QC' },
    { name: 'Packing', sequence: 2, kind: 'PACKING' },
  ])
  check('a route with no production stage sends nothing out', none.production === 0 && none.outside.length === 0, none)

  // Final QC is never sent out (30 Dec 2026, the owner), wherever the route puts other stages.
  const afterPacking = completeOutsourceCover([
    { name: 'Cutting', sequence: 1, kind: 'CUTTING' },
    { name: 'Stitching', sequence: 2, kind: 'STITCHING' },
    { name: 'Final QC', sequence: 3, kind: 'QC' },
    { name: 'Packing', sequence: 4, kind: 'PACKING' },
    { name: 'Dispatch', sequence: 5, kind: 'OTHER' },
  ])
  check('a stage after Packing stays with us, and Final QC with it', names(afterPacking.outside) === 'Cutting, Stitching' && names(afterPacking.ours) === 'Final QC, Packing, Dispatch' && afterPacking.finalQc?.name === 'Final QC', names(afterPacking.ours))

  const ironAfter = completeOutsourceCover([
    { name: 'Cutting', sequence: 1, kind: 'CUTTING' },
    { name: 'Stitching', sequence: 2, kind: 'STITCHING' },
    { name: 'Final QC', sequence: 3, kind: 'QC' },
    { name: 'Ironing', sequence: 4, kind: 'FINISHING' },
    { name: 'Packing', sequence: 5, kind: 'PACKING' },
  ])
  check('a stage after Final QC stays with us: Final QC is never sent out', names(ironAfter.outside) === 'Cutting, Stitching' && names(ironAfter.ours) === 'Final QC, Ironing, Packing' && ironAfter.finalQc?.name === 'Final QC', names(ironAfter.ours))

  const midQc = completeOutsourceCover([
    { name: 'Cutting', sequence: 1, kind: 'CUTTING' },
    { name: 'Cutting QC', sequence: 2, kind: 'QC' },
    { name: 'Stitching', sequence: 3, kind: 'STITCHING' },
    { name: 'Packing', sequence: 4, kind: 'PACKING' },
  ])
  check('a QC between production stages still goes out, and the route has no Final QC', names(midQc.outside) === 'Cutting, Cutting QC, Stitching' && midQc.finalQc === null, names(midQc.outside))
}

function costRowChecks() {
  const costing = costBom(100, [
    { kind: 'LABOUR', name: 'Stitching', departmentId: 'd-sti', basis: 'PER_PIECE', value: 20, operationId: 'op-x', supplierId: 'sup-x', completeOutsource: true },
    { kind: 'JOB_WORK', name: 'Embroidery', departmentId: 'd-emb', basis: 'PER_PIECE', value: 12, operationId: 'op-emb', supplierId: 'sup-a' },
    { kind: 'JOB_WORK', name: 'anything', departmentId: 'd-emb', basis: 'PER_PIECE', value: 150, operationId: 'op-emb', supplierId: 'sup-b', completeOutsource: true },
  ])
  const [labour, process, complete] = costing.rows
  check('a job work row keeps its process and job worker', process.operationId === 'op-emb' && process.supplierId === 'sup-a' && process.completeOutsource === false, process)
  check('a labour row never carries a process id, job worker or complete flag', labour.operationId === null && labour.supplierId === null && labour.completeOutsource === false, labour)
  check('a complete outsource row has no process or department, keeps its job worker', complete.completeOutsource && complete.operationId === null && complete.departmentId === null && complete.supplierId === 'sup-b', complete)
  check('job work still costs per piece', costing.jobWorkCost === 162, costing.jobWorkCost)

  const row = (extra: Record<string, unknown>) => ({ kind: 'JOB_WORK', name: 'Embroidery', basis: 'PER_PIECE', value: 10, ...extra })
  const refused = (rows: unknown[]) => !bomCostLinesSchema.safeParse(rows).success
  check('two Complete outsource rows are refused', refused([row({ completeOutsource: true }), row({ completeOutsource: true })]))
  check('a Complete outsource row beside a process row is refused', refused([row({ completeOutsource: true }), row({ operationId: 'op-emb' })]))
  check('a labour row cannot be a complete outsource', refused([{ ...row({ completeOutsource: true }), kind: 'LABOUR' }]))
  check('a Complete outsource row beside labour and overhead is fine', !refused([row({ completeOutsource: true }), { ...row({}), kind: 'LABOUR', name: 'Packing' }, { kind: 'OVERHEAD', name: 'Power', basis: 'PERCENT', value: 5 }]))
  check('an old job work row with only a name still passes', !refused([{ kind: 'JOB_WORK', name: 'Kaj Button', basis: 'PER_PIECE', value: 3 }]))
}

type Body = { success?: boolean; code?: string; message?: string; data?: any; error?: { code?: string; message?: string } }

/** The local test database and its API: refuses anything else. */
async function databaseChecks() {
  const { prisma } = await import('../packages/database/src/index')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (!LOCAL_DATABASES.includes(db)) {
    console.error(`Refusing to run the database part: ${db} is not the local test database.`)
    process.exitCode = 2
    await prisma.$disconnect()
    return
  }
  const { priceBomLines } = await import('../apps/api/src/services/bom.service')

  // ── The server fills no rate (Task 3): reads only.
  const rated = await prisma.item.findFirstOrThrow({ where: { isActive: true, standardRate: { gt: 0 } }, select: { id: true, standardRate: true } })
  const blank = await priceBomLines(prisma, [{ componentItemId: rated.id, qtyPerUnit: 1.42, wastagePercent: 5 }])
  check('a blank rate stays blank, though the item has a standard rate', blank.priced[0].unitCost === null, blank.priced[0])
  check('… it costs nothing', blank.priced[0].totalCost === 0 && blank.totalCost === 0, blank.priced[0])
  check('… and is named in the warning', blank.warnings.length === 1 && blank.warnings[0].itemId === rated.id, blank.warnings)
  const zero = await priceBomLines(prisma, [{ componentItemId: rated.id, qtyPerUnit: 1, unitCost: 0 }])
  check('a rate of 0 counts as no rate (as the approval counts it)', zero.warnings.length === 1, zero.warnings)
  const typed = await priceBomLines(prisma, [{ componentItemId: rated.id, qtyPerUnit: 1.42, wastagePercent: 5, unitCost: 95 }])
  check('a typed rate is kept, with no warning', typed.priced[0].unitCost === 95 && typed.priced[0].totalCost === 141.65 && typed.warnings.length === 0, typed)

  // ── Through the API.
  const email = process.env.CHECK_EMAIL
  const password = process.env.CHECK_PASSWORD
  if (!email || !password) {
    console.error('Set CHECK_EMAIL and CHECK_PASSWORD to an admin of the local test database for the API part.')
    process.exitCode = 2
    await prisma.$disconnect()
    return
  }
  const login = (await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  }).then((r) => r.json())) as { accessToken?: string; data?: { accessToken?: string } }
  const token = login.accessToken ?? login.data?.accessToken
  if (!token) throw new Error(`Could not sign in to ${API}.`)
  // The API must be on this same database: the sign-in just made is recorded here.
  const me = await prisma.user.findUniqueOrThrow({ where: { email }, select: { lastLoginAt: true } })
  if (!me.lastLoginAt || Date.now() - me.lastLoginAt.getTime() > 60_000) {
    throw new Error('The API did not record the sign-in in the local test database: it is using another database. Stopping.')
  }
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${API}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    const json = (await r.json().catch(() => ({}))) as Body
    return { status: r.status, body: json, code: json.code ?? json.error?.code, message: json.message ?? json.error?.message ?? '' }
  }

  const style = await prisma.style.findFirstOrThrow({ where: { isActive: true, stage: 'PRODUCTION', colors: { isEmpty: false } }, select: { id: true, colors: true } })
  const embroidery = await prisma.operation.findFirstOrThrow({ where: { name: 'Embroidery' }, select: { id: true, departmentId: true } })
  // The demo's own suppliers, their state set (the e-way bill reads it): not one added by hand while testing.
  const [worker, other] = await prisma.supplier.findMany({ where: { isActive: true, state: { not: null } }, orderBy: { code: 'asc' }, take: 2, select: { id: true, name: true, isJobWorker: true } })
  const wasJobWorker = new Map([[worker.id, worker.isJobWorker], [other.id, other.isJobWorker]])
  await prisma.supplier.update({ where: { id: worker.id }, data: { isJobWorker: true } })
  await prisma.supplier.update({ where: { id: other.id }, data: { isJobWorker: false } })

  const colour = `ZZCHECK-${Date.now()}`
  const made: string[] = []
  const bom = await prisma.bOM.create({
    data: {
      styleId: style.id,
      version: '1.0',
      color: colour,
      colors: [colour],
      notes: 'check-bom-job-work: throwaway, removed by the check',
      lines: { create: [{ componentItemId: rated.id, qtyPerUnit: 1.42, effectiveQty: 1.42, unitCost: 100, totalCost: 142 }] },
    },
    select: { id: true },
  })
  made.push(bom.id)
  const line = { componentItemId: rated.id, qtyPerUnit: 1.42, unitCost: 100 }
  const jobRow = (extra: Record<string, unknown>) => ({ kind: 'JOB_WORK', name: 'Embroidery', basis: 'PER_PIECE', value: 12, ...extra })
  try {
    const saved = await call('PATCH', `/masters/bom/${bom.id}`, { lines: [line], costLines: [jobRow({ operationId: embroidery.id, supplierId: worker.id })] })
    check('a job work row saves with its process and job worker', saved.status === 200, saved.body)
    const read = await call('GET', `/masters/bom/${bom.id}`)
    const row = read.body.data?.costLines?.[0]
    check('… the BOM reads back the process and the job worker by name', row?.operation?.name === 'Embroidery' && row?.supplier?.name === worker.name, row)
    check('… the row takes the process’s department', row?.departmentId === embroidery.departmentId, row)

    const notWorker = await call('PATCH', `/masters/bom/${bom.id}`, { costLines: [jobRow({ operationId: embroidery.id, supplierId: other.id })] })
    check('a supplier not marked Job worker is refused', notWorker.status === 400 && notWorker.code === 'BOM_NOT_JOB_WORKER', notWorker)

    // A job worker switched off in Masters → Suppliers is not a new pick (review, 30 Dec 2026).
    await prisma.supplier.update({ where: { id: other.id }, data: { isJobWorker: true, isActive: false } })
    const switchedOff = await call('PATCH', `/masters/bom/${bom.id}`, { costLines: [jobRow({ operationId: embroidery.id, supplierId: other.id })] })
    check('a job worker switched off in Masters is refused as a new pick', switchedOff.status === 400 && switchedOff.code === 'BOM_JOB_WORKER_INACTIVE', switchedOff)
    await prisma.supplier.update({ where: { id: other.id }, data: { isJobWorker: false, isActive: true } })

    // A route step's department, sent with the process (Fill from routing), is kept.
    const stepDept = await prisma.department.findFirst({ where: { id: { not: embroidery.departmentId ?? '' } }, select: { id: true } })
    if (stepDept) {
      await call('PATCH', `/masters/bom/${bom.id}`, { costLines: [jobRow({ operationId: embroidery.id, supplierId: worker.id, departmentId: stepDept.id })] })
      const srow = (await call('GET', `/masters/bom/${bom.id}`)).body.data?.costLines?.[0]
      check('a department sent with the process (a route step’s) is kept', srow?.departmentId === stepDept.id && srow?.operationId === embroidery.id, srow)
    }

    const twice = await call('PATCH', `/masters/bom/${bom.id}`, { costLines: [jobRow({ completeOutsource: true }), jobRow({ completeOutsource: true })] })
    check('two Complete outsource rows are refused by the API', twice.status === 400, twice)

    const complete = await call('PATCH', `/masters/bom/${bom.id}`, { costLines: [jobRow({ name: 'whatever', completeOutsource: true, supplierId: worker.id, value: 150 })] })
    const crow = (await call('GET', `/masters/bom/${bom.id}`)).body.data?.costLines?.[0]
    check('a Complete outsource row saves as one row named Complete outsource', complete.status === 200 && crow?.completeOutsource === true && crow?.name === 'Complete outsource' && crow?.operationId === null && crow?.departmentId === null, crow ?? complete)

    await prisma.supplier.update({ where: { id: worker.id }, data: { isJobWorker: false } })
    const kept = await call('PATCH', `/masters/bom/${bom.id}`, { costLines: [jobRow({ completeOutsource: true, supplierId: worker.id, value: 155 })] })
    check('a job worker already on the BOM is kept after being un-marked', kept.status === 200, kept)
    await prisma.supplier.update({ where: { id: worker.id }, data: { isJobWorker: true } })

    // To one of the style's own colours, at a version no BOM has, so nothing else changes.
    const copied = await call('POST', `/masters/bom/${bom.id}/copy`, { version: `ZZ${Date.now() % 100000}`, color: style.colors[0] })
    if (copied.body.data?.id) made.push(copied.body.data.id)
    const copyRow = copied.body.data?.id ? (await call('GET', `/masters/bom/${copied.body.data.id}`)).body.data?.costLines?.[0] : null
    check('a copy keeps the complete outsource and its job worker', copyRow?.completeOutsource === true && copyRow?.supplierId === worker.id, copyRow ?? copied)

    const old = await call('PATCH', `/masters/bom/${bom.id}`, { costLines: [{ kind: 'JOB_WORK', name: 'Kaj Button', basis: 'PER_PIECE', value: 3 }] })
    const orow = (await call('GET', `/masters/bom/${bom.id}`)).body.data?.costLines?.[0]
    check('an old-style job work row (a name, no process) still saves', old.status === 200 && orow?.name === 'Kaj Button' && orow?.operationId === null, orow ?? old)

    // ── No rate is filled on save; approval stays refused without one (Task 3).
    const rateless = await call('PATCH', `/masters/bom/${bom.id}`, { lines: [{ componentItemId: rated.id, qtyPerUnit: 1.42 }] })
    const stored = await prisma.bOMLine.findFirstOrThrow({ where: { bomId: bom.id }, select: { unitCost: true, totalCost: true } })
    check('saving a line with no rate stores no rate (not the item’s)', rateless.status === 200 && stored.unitCost === null, { stored, rateless: rateless.status })
    check('… and the save says which material has no rate', /no rate/i.test(rateless.message), rateless.message)
    const approve = await call('PATCH', `/masters/bom/${bom.id}/approve`, {})
    check('approving with a rateless material is refused', approve.status === 409 && approve.code === 'BOM_NO_RATE', approve)
    check('… and says how to give it a rate', /Use from Item/.test(approve.message), approve.message)
  } finally {
    // Only what this run made: the throwaway BOMs and their own rows; the suppliers as they were.
    for (const [id, was] of wasJobWorker) await prisma.supplier.update({ where: { id }, data: { isJobWorker: was, isActive: true } })
    await prisma.auditLog.deleteMany({ where: { entityType: 'BOM', entityId: { in: made } } })
    await prisma.bomColourCost.deleteMany({ where: { bomId: { in: made } } })
    await prisma.bOMLine.deleteMany({ where: { bomId: { in: made } } })
    await prisma.bOMCostLine.deleteMany({ where: { bomId: { in: made } } })
    await prisma.bOM.deleteMany({ where: { id: { in: made } } })
    await prisma.$disconnect()
  }
}

async function main() {
  coverChecks()
  costRowChecks()
  if (!process.argv.includes('--pure')) await databaseChecks()
  console.log(`${failed ? 'FAILED' : 'DONE'}: ${passed} passed, ${failed} failed`)
  if (failed) process.exitCode = 1
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
