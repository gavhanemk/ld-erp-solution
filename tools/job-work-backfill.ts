/**
 * Job Work Out backfill, Phase 1 steps (docs/15 §5.3):
 *
 *   6. Job worker stores. Every store that has received a job work challan,
 *      with the job worker its challans went to. Only LISTED: a person ties a
 *      store to its job worker in Masters → Warehouses (or "Create store" on
 *      the supplier), never this script.
 *   7. The job worker switch. Suppliers already used as job workers — on a
 *      job work challan, a floor job work order, or a job-work workstation —
 *      get "Job worker" switched on. It only adds them to the job worker
 *      pickers.
 *
 * Read-only unless --apply. With --apply it writes step 7 only, and only to
 * the demo database, or to another one named again with --confirm-db=<name>
 * (live: with the owner's OK, after a backup, as for any live change).
 * From apps/api:
 *
 *   DATABASE_URL=… npx tsx ../../tools/job-work-backfill.ts
 *   DATABASE_URL=… npx tsx ../../tools/job-work-backfill.ts --apply [--confirm-db=<name>]
 */
import { prisma } from '../packages/database/src/index'

async function main() {
  const [{ current_database: db }] = await prisma.$queryRaw<{ current_database: string }[]>`select current_database()`
  const apply = process.argv.includes('--apply')
  const confirmed = process.argv.find((a) => a.startsWith('--confirm-db='))?.split('=')[1]
  if (apply && db !== 'lderp_demo' && confirmed !== db) {
    console.error(`Refusing to write to ${db}: name it again with --confirm-db=${db} once the owner has said yes.`)
    process.exitCode = 2
    return
  }
  console.log(`Database: ${db}${apply ? ' — WRITING step 7' : ' — read only'}\n`)

  // ── The counts the plan asks for before every migration ──
  const [orders, challans, receipts, handClosed, jobStores] = await Promise.all([
    prisma.jobWorkOrder.groupBy({ by: ['source', 'status'], _count: true }),
    prisma.jobWorkChallan.groupBy({ by: ['status'], _count: true }),
    prisma.jobWorkReturn.count({ where: { cancelledAt: null } }),
    prisma.jobWorkReturn.count({ where: { cancelledAt: null, notes: { startsWith: 'Closed by hand' } } }),
    prisma.warehouse.count({ where: { kind: 'JOB_WORK' } }),
  ])
  console.log('Job work on this database:')
  console.log(`  orders:    ${orders.map((o) => `${o.source} ${o.status} ${o._count}`).join(', ') || 'none'}`)
  console.log(`  challans:  ${challans.map((c) => `${c.status} ${c._count}`).join(', ') || 'none'}`)
  console.log(`  receipts:  ${receipts} (closed by hand: ${handClosed})`)
  console.log(`  job work stores: ${jobStores}\n`)

  // ── Step 6: which job worker each store has stood for ──
  const sentTo = await prisma.jobWorkChallan.groupBy({ by: ['toWarehouseId', 'jobWorkerId'], where: { status: { not: 'CANCELLED' } }, _count: true })
  const stores = await prisma.warehouse.findMany({ where: { id: { in: [...new Set(sentTo.map((s) => s.toWarehouseId))] } }, select: { id: true, name: true, kind: true, jobWorkerId: true } })
  const workers = await prisma.supplier.findMany({ where: { id: { in: [...new Set(sentTo.map((s) => s.jobWorkerId))] } }, select: { id: true, name: true } })
  const nameOf = new Map(workers.map((w) => [w.id, w.name]))
  console.log('Step 6 — stores that have received job work (tie each in Masters → Warehouses):')
  if (!stores.length) console.log('  none')
  for (const s of stores) {
    const to = sentTo.filter((x) => x.toWarehouseId === s.id)
    const proposal = to.length === 1 ? nameOf.get(to[0].jobWorkerId) : null
    const state = s.jobWorkerId ? `tied to ${nameOf.get(s.jobWorkerId) ?? 'a job worker'}` : proposal ? `propose: ${proposal}` : `sent to ${to.length} job workers: decide by hand`
    console.log(`  ${s.name} (${s.kind}) — ${to.map((x) => `${nameOf.get(x.jobWorkerId)} ×${x._count}`).join(', ')} — ${state}`)
  }

  // ── Step 7: suppliers already used as job workers ──
  const used = new Set<string>([
    ...(await prisma.jobWorkChallan.findMany({ distinct: ['jobWorkerId'], select: { jobWorkerId: true } })).map((c) => c.jobWorkerId),
    ...(await prisma.jobWorkOrder.findMany({ distinct: ['vendorId'], select: { vendorId: true } })).map((o) => o.vendorId),
    ...(await prisma.workstation.findMany({ where: { type: 'JOB_WORK', supplierId: { not: null } }, select: { supplierId: true } })).map((w) => w.supplierId!),
  ])
  const toSwitch = await prisma.supplier.findMany({ where: { id: { in: [...used] }, isJobWorker: false }, select: { id: true, name: true }, orderBy: { name: 'asc' } })
  console.log(`\nStep 7 — suppliers used as job workers, "Job worker" not yet on: ${toSwitch.length}`)
  for (const s of toSwitch) console.log(`  ${s.name}`)
  if (apply && toSwitch.length) {
    const { count } = await prisma.supplier.updateMany({ where: { id: { in: toSwitch.map((s) => s.id) }, isJobWorker: false }, data: { isJobWorker: true } })
    console.log(`  switched on: ${count}`)
  }
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
