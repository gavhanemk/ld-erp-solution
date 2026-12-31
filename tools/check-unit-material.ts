/**
 * Job work Part 6 — their material for a stage done outside (31 Dec 2026; docs/superpowers/specs/
 * 2026-12-30-job-work-from-orders-design.md): the floor's Send on window for an outside unit shows the BOM's
 * material for that stage, what the unit has been given (on Job Work Out for the stage, or with earlier sends),
 * and what is still owed. Read only: nothing here changes what a send saves.
 *
 *   npx tsx tools/check-unit-material.ts
 *
 * Runs on the local demo database only (lderp_demo) inside one transaction that always rolls back.
 */
let passed = 0
let failed = 0
const check = (what: string, ok: boolean, got?: unknown) => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${ok ? '' : `  — got ${JSON.stringify(got)}`}`)
}
const ROLLBACK = new Error('ROLLBACK')
const EWAY = '123456789012'
const near = (a: number | null | undefined, b: number) => a != null && Math.abs(a - b) < 0.001

async function main() {
  const { prisma } = await import('../packages/database/src/index')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_demo') {
    console.log(`Refusing to run on ${db}: the local test database lderp_demo only.`)
    process.exitCode = 2
    await prisma.$disconnect()
    return
  }
  const { createMo, createMoSchema } = await import('../apps/api/src/routes/production.routes')
  const { applyRouting } = await import('../apps/api/src/services/route.service')
  const out = await import('../apps/api/src/services/moJobWorkOut.service')
  const { unitMaterial } = await import('../apps/api/src/services/materialReady.service')

  const style = await prisma.style.findUniqueOrThrow({ where: { code: 'LD-SH-2605' }, include: { sizeGroup: { include: { sizes: true } } } })
  const routing = await prisma.routing.findFirstOrThrow({ where: { code: 'RT-SH-WASH' }, select: { id: true } })
  const fgTemplate = await prisma.item.findUniqueOrThrow({ where: { code: 'FG-SHRT-001' } })
  const item = (code: string) => prisma.item.findUniqueOrThrow({ where: { code }, select: { id: true } })
  const [denim, thread] = await Promise.all([item('FAB-DEN-001'), item('THR-PC-001')])
  const admin = await prisma.user.findFirstOrThrow({ where: { email: 'admin@ldcottonmills.com' }, select: { id: true, email: true, name: true, roleId: true, role: { select: { name: true } } } })
  const user = { id: admin.id, email: admin.email, name: admin.name, roleId: admin.roleId, role: admin.role?.name ?? 'Super Admin', superAdmin: true, permissions: [] as string[] }
  const [w1, w2] = await prisma.supplier.findMany({ where: { isActive: true, state: { not: null } }, orderBy: { code: 'asc' }, take: 2, select: { id: true, name: true } })
  const trimStore = await prisma.warehouse.findUniqueOrThrow({ where: { code: 'WH-TRIM' }, select: { id: true } })
  const stitchOp = await prisma.operation.findFirstOrThrow({ where: { name: 'Stitching' }, select: { id: true } })
  const brand = await prisma.brand.findFirstOrThrow({ where: { isActive: true, type: 'LD_COTTON_MILLS' }, select: { id: true } })
  const [s1, s2] = (style.sizeGroup?.sizes ?? []).sort((a, b) => a.sequence - b.sequence)
  const stamp = Date.now().toString(36).toUpperCase().slice(-5)

  try {
    await prisma.$transaction(
      async (tx) => {
        await tx.supplier.update({ where: { id: w2.id }, data: { isJobWorker: true } })
        const color = `ZZ UnitMat ${stamp}`
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: color } } })
        await tx.item.create({
          data: { code: `ZZ-FGU-${stamp}`, name: `Test ${color}`, type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 300, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId },
        })
        const comp = (componentItemId: string, qtyPerUnit: number, sortOrder: number) => ({ componentItemId, qtyPerUnit, wastagePercent: 0, effectiveQty: qtyPerUnit, unitCost: 10, totalCost: qtyPerUnit * 10, sortOrder })
        await tx.bOM.create({ data: { styleId: style.id, color, version: '1.0', status: 'APPROVED', approvedAt: new Date(), lines: { create: [comp(denim.id, 1.5, 0), comp(thread.id, 0.1, 1)] } } })
        const mo = await createMo(
          tx,
          createMoSchema.parse({ brandId: style.brandId ?? brand.id, purpose: 'STOCK', makeMode: 'SOME_OUTSIDE', outsideProcesses: [{ operationId: stitchOp.id, jobWorkerId: w2.id, rate: 30 }], lines: [{ styleId: style.id, color, sizes: [{ sizeId: s1.id, qty: 60 }, { sizeId: s2.id, qty: 40 }] }] }),
          admin.id,
        )
        await tx.manufacturingOrder.update({ where: { id: mo.id }, data: { status: 'RELEASED' } })
        await applyRouting(tx, mo.id, routing.id)
        const steps = await tx.mOStep.findMany({ where: { moId: mo.id }, orderBy: { sequence: 'asc' }, select: { id: true, name: true, kind: true, execution: true, jobWorkerId: true } })
        const stitch = steps.find((s) => s.kind === 'STITCHING')!
        const cut = steps.find((s) => s.kind === 'CUTTING')!
        check('setup: the stitching is done outside, by the job worker', stitch.execution === 'OUTSOURCED' && stitch.jobWorkerId === w2.id, stitch)

        const m0 = await unitMaterial(tx, mo.id, stitch.id, w2.id)
        const t0 = m0.items.find((i) => i.itemId === thread.id)
        check('the stitcher’s material: the thread at 0.1 a piece, none given yet', near(t0?.perPiece, 0.1) && near(t0?.given, 0), m0.items)
        check('…not the denim: that is cutting’s', !m0.items.some((i) => i.itemId === denim.id), m0.items.map((i) => i.code))
        check('…no pieces sent to them yet', m0.piecesSent === 0, m0.piecesSent)
        const cutM = await unitMaterial(tx, mo.id, cut.id, w2.id)
        check('a cutting stage lists nothing: it goes by its rolls', cutM.items.length === 0, cutM.items)

        const targets = (await out.jobWorkOutTargets(tx, mo.id)).targets
        check('Job Work Out offers the stitching: the hint points there', targets.some((t) => t.key === `op:${stitchOp.id}`), targets.map((t) => t.key))

        // The thread goes to the stitcher on the order's Job Work Out for the stitching.
        const target = `op:${stitchOp.id}`
        const plan = await out.jobWorkOutPlan(tx, mo.id, target)
        const tLine = plan.lines.find((l) => l.itemId === thread.id)
        check('…the thread is on it, 10 owed (100 × 0.1)', !!tLine && near(tLine.owed, 10), plan.lines.map((l) => ({ i: l.itemId === thread.id, o: l.owed })))
        const asked = await out.requestJobWorkOut(tx, mo.id, { target, jobWorkerId: w2.id }, user)
        if (asked.status === 'DRAFT') await out.approveJobWorkOutRequest(tx, asked.id, user)
        await out.sendJobWorkOut(
          tx,
          mo.id,
          out.sendJobWorkOutSchema.parse({ target, jobWorkerId: w2.id, eWayBillNo: EWAY, lines: [{ lineId: tLine!.key, warehouseId: trimStore.id, issueQty: 6, unscannedReason: 'No sticker on this stock' }] }),
          user,
        )
        const m1 = await unitMaterial(tx, mo.id, stitch.id, w2.id)
        check('after 6 sent on Job Work Out: 6 given to the stitcher', near(m1.items.find((i) => i.itemId === thread.id)?.given, 6), m1.items)
        const other = await unitMaterial(tx, mo.id, stitch.id, w1.id)
        check('…and none to another unit', near(other.items.find((i) => i.itemId === thread.id)?.given, 0), other.items)

        throw ROLLBACK
      },
      { timeout: 600_000, maxWait: 30_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) {
      failed++
      console.log('FAIL  the walk stopped:', e)
    }
  }
  console.log(`\nDONE: ${passed} passed, ${failed} failed`)
  process.exitCode = failed ? 1 : 0
  await prisma.$disconnect()
}

main()
