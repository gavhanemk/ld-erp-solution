/**
 * Job Work Out backfill (docs/15 §5.3):
 *
 *   2. Open store challans with no order (Phase 2). Each challan still SENT,
 *      PARTLY_BACK or waiting for approval gets one order of its own, marked
 *      Legacy: in progress (released while it waits for approval), one order
 *      line per challan line at what went, no rate ("set the rate before
 *      billing"), and no inspection, so what is out comes back exactly as it
 *      would have. A store order must name its process, and an old challan's
 *      process is free text: each is matched to Masters → Processes by name or
 *      code. Any it cannot match are listed, and nothing of step 2 is written
 *      until each is mapped with --map="<text as on the challan>=<process code>"
 *      (several separated by ";").
 *   6. Job worker stores. Every store that has received a job work challan,
 *      with the job worker its challans went to. Only LISTED: a person ties a
 *      store to its job worker in Masters → Warehouses (or "Create store" on
 *      the supplier), never this script.
 *   7. The job worker switch. Suppliers already used as job workers — on a
 *      job work challan, a floor job work order, or a job-work workstation —
 *      get "Job worker" switched on. It only adds them to the job worker
 *      pickers.
 *
 * Read-only unless --apply. With --apply it writes steps 2 and 7, and only to
 * the demo database, or to another one named again with --confirm-db=<name>
 * (live: with the owner's OK, after a backup, as for any live change).
 * From apps/api:
 *
 *   DATABASE_URL=… npx tsx ../../tools/job-work-backfill.ts
 *   DATABASE_URL=… npx tsx ../../tools/job-work-backfill.ts --apply [--confirm-db=<name>] [--map="Dyeing navy=OP-DYE"]
 */
import { prisma } from '../packages/database/src/index'
import { nextDocumentNumber } from '../apps/api/src/lib/docNumber'

async function main() {
  const [{ current_database: db }] = await prisma.$queryRaw<{ current_database: string }[]>`select current_database()`
  const apply = process.argv.includes('--apply')
  const confirmed = process.argv.find((a) => a.startsWith('--confirm-db='))?.split('=')[1]
  if (apply && db !== 'lderp_demo' && confirmed !== db) {
    console.error(`Refusing to write to ${db}: name it again with --confirm-db=${db} once the owner has said yes.`)
    process.exitCode = 2
    return
  }
  const mapped = new Map(
    (process.argv.find((a) => a.startsWith('--map='))?.slice('--map='.length) ?? '')
      .split(';')
      .map((pair) => pair.split('=').map((x) => x.trim()))
      .filter(([text, code]) => text && code)
      .map(([text, code]) => [text.toLowerCase(), code] as const),
  )
  console.log(`Database: ${db}${apply ? ' — WRITING steps 2 and 7' : ' — read only'}\n`)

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

  // ── Step 2: open store challans with no order ──
  const open = await prisma.jobWorkChallan.findMany({
    where: { orderId: null, status: { in: ['SENT', 'PARTLY_BACK', 'PENDING_APPROVAL'] } },
    orderBy: { challanDate: 'asc' },
    select: {
      id: true, challanNumber: true, challanDate: true, status: true, process: true, jobWorkerId: true, moId: true, soId: true,
      expectedBackOn: true, sentById: true,
      lines: { select: { id: true, itemId: true, sizeId: true, ownership: true, ownerCustomerId: true, qty: true } },
    },
  })
  const processes = await prisma.operation.findMany({ select: { id: true, code: true, name: true, defaultRateBasis: true, defaultLossNormPct: true } })
  const processOf = (text: string) => {
    const t = text.trim().toLowerCase()
    const code = mapped.get(t)
    return processes.find((p) => (code ? p.code.toLowerCase() === code.toLowerCase() : p.name.toLowerCase() === t || p.code.toLowerCase() === t)) ?? null
  }
  const unmatched = [...new Set(open.filter((c) => !processOf(c.process)).map((c) => c.process))]
  console.log(`Step 2 — open store challans with no order: ${open.length}`)
  for (const c of open) {
    const p = processOf(c.process)
    console.log(`  ${c.challanNumber} (${c.status}, ${c.lines.length} ${c.lines.length === 1 ? 'line' : 'lines'}) — "${c.process}" → ${p ? `${p.name} (${p.code})` : 'NO PROCESS MATCHED'}`)
  }
  if (unmatched.length) {
    console.log(`  Not matched to a process: ${unmatched.map((t) => `"${t}"`).join(', ')}`)
    console.log('  Map each with --map="<text>=<process code>"; nothing of step 2 is written until every one is.')
  }
  if (apply && open.length && !unmatched.length) {
    const fallbackUser = await prisma.user.findFirst({ where: { role: { name: 'Super Admin' } }, orderBy: { createdAt: 'asc' }, select: { id: true } })
    let made = 0
    for (const c of open) {
      const p = processOf(c.process)!
      const by = c.sentById ?? fallbackUser?.id
      if (!by) throw new Error('No user to record the legacy orders against')
      await prisma.$transaction(async (tx) => {
        const order = await tx.jobWorkOrder.create({
          data: {
            orderNumber: await nextDocumentNumber(tx, 'JWO', c.challanDate),
            source: 'STORE',
            isLegacy: true,
            status: c.status === 'PENDING_APPROVAL' ? 'RELEASED' : 'IN_PROGRESS',
            vendorId: c.jobWorkerId,
            operationId: p.id,
            mode: 'SAME_ITEM',
            moId: c.moId,
            soId: c.soId,
            rate: null,
            rateBasis: p.defaultRateBasis,
            rateSource: null,
            lossNormPct: p.defaultLossNormPct ?? 0,
            inspectionRequired: false,
            expectedBy: c.expectedBackOn,
            notes: `Legacy: made for ${c.challanNumber}, which went out before job work orders`,
            createdById: by,
            releasedAt: c.challanDate,
            releasedById: by,
            createdAt: c.challanDate,
            lines: {
              create: c.lines.map((l, i) => ({
                lineNo: i + 1,
                inputItemId: l.itemId,
                inputSizeId: l.sizeId,
                ownership: l.ownership,
                ownerCustomerId: l.ownerCustomerId,
                plannedQty: l.qty,
                outputItemId: l.itemId,
                outputSizeId: l.sizeId,
                yieldPerInput: 1,
                expectedOutputQty: l.qty,
              })),
            },
          },
          include: { lines: { orderBy: { lineNo: 'asc' }, select: { id: true } } },
        })
        await tx.jobWorkChallan.update({ where: { id: c.id }, data: { orderId: order.id } })
        for (const [i, l] of c.lines.entries()) await tx.jobWorkChallanLine.update({ where: { id: l.id }, data: { orderLineId: order.lines[i].id } })
      })
      made++
    }
    console.log(`  legacy orders made: ${made}`)
  }

  // ── Step 6: which job worker each store has stood for ──
  const sentTo = await prisma.jobWorkChallan.groupBy({ by: ['toWarehouseId', 'jobWorkerId'], where: { status: { not: 'CANCELLED' } }, _count: true })
  const stores = await prisma.warehouse.findMany({ where: { id: { in: [...new Set(sentTo.map((s) => s.toWarehouseId))] } }, select: { id: true, name: true, kind: true, jobWorkerId: true } })
  const workers = await prisma.supplier.findMany({ where: { id: { in: [...new Set(sentTo.map((s) => s.jobWorkerId))] } }, select: { id: true, name: true } })
  const nameOf = new Map(workers.map((w) => [w.id, w.name]))
  console.log('\nStep 6 — stores that have received job work (tie each in Masters → Warehouses):')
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
