/**
 * Job work Part 6 — cutting done by a job worker, our stitching next (31 Dec 2026; docs/superpowers/specs/
 * 2026-12-30-job-work-from-orders-design.md): the fabric goes to them on the order's Job Work Out challan, the sizes
 * to cut are issued to them on the cutting sheet, and the cut pieces come back through the same Receive cut as
 * bundles. Their fabric is checked against the challan, never against the fabric issued to our floor; the Settle
 * window counts the cut pieces as back.
 *
 *   npx tsx tools/check-cutting-outside.ts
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
const codeOf = (e: unknown) => (e as { code?: string })?.code ?? (e as Error)?.message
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
  const cutting = await import('../apps/api/src/services/cutting.service')
  const floor = await import('../apps/api/src/services/floor.service')
  const { balancesOf } = await import('../apps/api/src/services/wip.service')
  const ms = await import('../apps/api/src/services/jobWork/moSettle.service')

  const style = await prisma.style.findUniqueOrThrow({ where: { code: 'LD-SH-2605' }, include: { sizeGroup: { include: { sizes: true } } } })
  const routing = await prisma.routing.findFirstOrThrow({ where: { code: 'RT-SH-WASH' }, select: { id: true } })
  const fgTemplate = await prisma.item.findUniqueOrThrow({ where: { code: 'FG-SHRT-001' } })
  const denim = await prisma.item.findUniqueOrThrow({ where: { code: 'FAB-DEN-001' }, select: { id: true, name: true, categoryId: true } })
  const admin = await prisma.user.findFirstOrThrow({ where: { email: 'admin@ldcottonmills.com' }, select: { id: true, email: true, name: true, roleId: true, role: { select: { name: true } } } })
  const user = { id: admin.id, email: admin.email, name: admin.name, roleId: admin.roleId, role: admin.role?.name ?? 'Super Admin', superAdmin: true, permissions: [] }
  const [w1] = await prisma.supplier.findMany({ where: { isActive: true, state: { not: null } }, orderBy: { code: 'asc' }, take: 1, select: { id: true, name: true } })
  const fabStore = await prisma.warehouse.findUniqueOrThrow({ where: { code: 'WH-FAB' }, select: { id: true } })
  const cutOp = await prisma.operation.findFirstOrThrow({ where: { name: 'Cutting' }, select: { id: true } })
  const sizes = (style.sizeGroup?.sizes ?? []).sort((a, b) => a.sequence - b.sequence)
  const [s1, s2] = sizes
  const stamp = Date.now().toString(36).toUpperCase()
  const brand = await prisma.brand.findFirstOrThrow({ where: { isActive: true, type: 'LD_COTTON_MILLS' }, select: { id: true } })
  if (!s1 || !s2) throw new Error('LD-SH-2605 needs two sizes for this check')

  try {
    await prisma.$transaction(
      async (tx) => {
        await tx.supplier.update({ where: { id: w1.id }, data: { isJobWorker: true } })
        await tx.itemCategory.update({ where: { id: denim.categoryId! }, data: { issueMode: 'QUANTITY' } })
        const color = `ZZ CutOut ${stamp}`
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: color } } })
        await tx.item.create({
          data: { code: `ZZ-FGC-${stamp}`, name: `Test ${color}`, type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 300, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId },
        })
        await tx.bOM.create({ data: { styleId: style.id, color, version: '1.0', status: 'APPROVED', approvedAt: new Date(), lines: { create: [{ componentItemId: denim.id, qtyPerUnit: 1.5, wastagePercent: 0, effectiveQty: 1.5, unitCost: 100, totalCost: 150, sortOrder: 0 }] } } })
        const mo = await createMo(
          tx,
          createMoSchema.parse({ brandId: style.brandId ?? brand.id, purpose: 'STOCK', makeMode: 'SOME_OUTSIDE', outsideProcesses: [{ operationId: cutOp.id, jobWorkerId: w1.id, rate: 5 }], lines: [{ styleId: style.id, color, sizes: [{ sizeId: s1.id, qty: 60 }, { sizeId: s2.id, qty: 40 }] }] }),
          admin.id,
        )
        await tx.manufacturingOrder.update({ where: { id: mo.id }, data: { status: 'RELEASED' } })
        await applyRouting(tx, mo.id, routing.id)
        const steps = await tx.mOStep.findMany({ where: { moId: mo.id }, orderBy: { sequence: 'asc' }, select: { id: true, sequence: true, kind: true, isQcStep: true, skippedAt: true, name: true, execution: true, jobWorkerId: true } })
        const cutStep = steps.find((s) => s.kind === 'CUTTING')!
        check('setup: the order’s cutting is done outside, by the job worker', cutStep.execution === 'OUTSOURCED' && cutStep.jobWorkerId === w1.id, cutStep)
        const moLineId = (await tx.mOLine.findFirstOrThrow({ where: { moId: mo.id }, select: { id: true } })).id

        const p0 = await cutting.cuttingPrep(tx, mo.id)
        check('the cutting sheet knows: cutting outside, no Job Work Out order yet', !!p0.outside && p0.outside.jobWorker?.id === w1.id && p0.outside.orders.length === 0, p0.outside)
        const issue = (extra: object = {}) =>
          cutting.issueToCutter(tx, mo.id, cutting.cutterIssueSchema.parse({ moLineId, cutterName: 'Typed name', fabricItemId: denim.id, planned: [{ sizeId: s1.id, qty: 60 }, { sizeId: s2.id, qty: 40 }], ...extra }), admin.id, { mayApprove: true })
        let refused = ''
        await issue().catch((e) => (refused = codeOf(e)))
        check('…nothing can be issued to cut before the fabric goes on Job Work Out', refused === 'NO_JOB_WORK_OUT', refused)

        // The fabric goes to the job worker on the order's Job Work Out challan (Part 3).
        const plan = await out.jobWorkOutPlan(tx, mo.id)
        const dLine = plan.lines.find((l) => l.itemId === denim.id)!
        check('Job Work Out sends the denim for the cutting', plan.target?.key === `op:${cutOp.id}` && !!dLine, { target: plan.target, lines: plan.lines.map((l) => l.itemId) })
        const asked = await out.requestJobWorkOut(tx, mo.id, { target: plan.target!.key, jobWorkerId: w1.id }, user).catch((e) => {
          if (codeOf(e) === 'NOTHING_OWED') return null
          throw e
        })
        if (asked?.status === 'DRAFT') await out.approveJobWorkOutRequest(tx, asked.id, user)
        const sent = await out.sendJobWorkOut(tx, mo.id, out.sendJobWorkOutSchema.parse({ target: plan.target!.key, jobWorkerId: w1.id, eWayBillNo: EWAY, lines: [{ lineId: dLine.key, warehouseId: fabStore.id, issueQty: 150, unscannedReason: 'Rolls without stickers' }] }), user)

        const p1 = await cutting.cuttingPrep(tx, mo.id)
        const ord = p1.outside?.orders[0]
        const dOut = ord?.fabrics.find((f) => f.itemId === denim.id)
        check('the sheet lists the order and the 150 m with the job worker', ord?.id === sent.id && near(dOut?.issued, 150) && near(dOut?.left, 150), ord)
        check('…none of it as fabric issued to our floor', !p1.fabrics.some((f) => f.itemId === denim.id && f.issued > 0), p1.fabrics)

        refused = ''
        await issue({ jobWorkOrderId: 'nope' }).catch((e) => (refused = codeOf(e)))
        check('an issue on another order is refused', refused === 'NOT_THIS_ORDER', refused)
        refused = ''
        await issue({ packageIds: ['x'] }).catch((e) => (refused = codeOf(e)))
        check('…and rolls handed over from our floor: they went on the challan', refused === 'ROLLS_ON_CHALLAN', refused)
        const lay = await issue()
        check('the sizes are issued to the job worker on that order, by their name', lay.jobWorkOrderId === sent.id && lay.cutterName === w1.name && lay.plannedPieces === 100, { o: lay.jobWorkOrderId, n: lay.cutterName, p: lay.plannedPieces })

        // ── Back cut, through the same Receive cut: a batch first, then the rest ────────────────────────────
        const receive = (body: object) => cutting.createCutting(tx, mo.id, cutting.cuttingSchema.parse({ fabricItemId: denim.id, ...body }), admin.id, { mayApprove: true, issueId: lay.id })
        refused = ''
        await receive({ fabricUsed: 150, wastage: 10, sizes: [{ sizeId: s1.id, qty: 30 }] }).catch((e) => (refused = codeOf(e)))
        check('more fabric used than went to them is refused', refused === 'MORE_THAN_ISSUED', refused)
        const b1 = await receive({ fabricUsed: 74, wastage: 1, moreToCome: true, bundleSize: 10, sizes: [{ sizeId: s1.id, qty: 30 }, { sizeId: s2.id, qty: 20 }] })
        check('a first batch of 50, on the job worker’s order', b1.receiptOfId === lay.id && b1.jobWorkOrderId === sent.id && b1.actualPieces === 50, { r: b1.receiptOfId, o: b1.jobWorkOrderId, p: b1.actualPieces })
        const bundles = await tx.productionBundle.findMany({ where: { cuttingOrderId: b1.id }, select: { id: true, code: true, qty: true } })
        const doneAtCut = (await balancesOf(tx, mo.id)).filter((b) => b.stepId === cutStep.id && b.bucket === 'DONE').reduce((t, b) => t + b.qty, 0)
        check('…tied into bundles at cutting, stickers to print', bundles.length === 5 && doneAtCut === 50, { n: bundles.length, doneAtCut })
        const f1 = (await floor.stepFigures(tx, mo.id, steps, 100)).find((f) => f.stepId === cutStep.id)!
        check('the cutting stage shows its job work: 100 sent to cut, 50 back, 50 still with them', f1.outside?.sent === 100 && f1.outside.back === 50 && f1.outside.accepted === 50 && f1.outside.pending === 50, f1.outside)
        const dLeft = (await cutting.cuttingPrep(tx, mo.id)).outside!.orders[0].fabrics.find((f) => f.itemId === denim.id)!
        check('…the challan’s fabric left: 150 less 75 used and wasted', near(dLeft.left, 75), dLeft)

        const b2 = await receive({ fabricUsed: 74, wastage: 1, bundleSize: 10, sizes: [{ sizeId: s1.id, qty: 30 }, { sizeId: s2.id, qty: 20 }] })
        check('the rest comes back: the issue is completed, still on the order', b2.id === lay.id && b2.status === 'COMPLETED' && b2.jobWorkOrderId === sent.id, { id: b2.id === lay.id, s: b2.status })
        const f2 = (await floor.stepFigures(tx, mo.id, steps, 100)).find((f) => f.stepId === cutStep.id)!
        check('…100 back, nothing with them', f2.outside?.back === 100 && f2.outside.pending === 0 && f2.outside.sent === 100, f2.outside)
        const moNow = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: mo.id }, select: { totalCutQty: true } })
        check('the order’s progress counts the 100 cut', moNow.totalCutQty === 100, moNow)

        // ── Settle counts the cut pieces as back ──────────────────────────────────────────────────────────
        const v = await ms.orderSettleView(tx, sent.id)
        const mat = v.materials.find((m: { itemId: string }) => m.itemId === denim.id) as { used: number; leftToExplain: number } | undefined
        check('the Settle window: 100 pieces back, all good', v.pieces.back === 100 && v.pieces.accepted === 100, v.pieces)
        check('…denim used 150 m (100 × 1.5), nothing left to explain', near(mat?.used, 150) && near(mat?.leftToExplain, 0), mat)

        // ── Onto our floor: sent on from cutting as any cut bundles ───────────────────────────────────────
        const next = steps.find((s) => s.sequence > cutStep.sequence && s.execution !== 'OUTSOURCED' && !s.skippedAt)!
        const { confirmSticker } = await import('../apps/api/src/services/sticker/confirm.service')
        for (const b of bundles) await confirmSticker(tx, { code: b.code, moId: mo.id }, admin.id)
        const go = await floor.dispatch(tx, mo.id, floor.dispatchSchema.parse({ fromStepId: cutStep.id, toStepId: next.id, lines: bundles.map((b) => ({ bundleId: b.id, qty: b.qty })) }), admin.id).catch((e) => (refused = codeOf(e)))
        check(`the cut bundles go on to ${next.name}, our next stage`, typeof go === 'object' && !!go.transfer, refused)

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
