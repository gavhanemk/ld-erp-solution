/**
 * Job work Part 6 — an outside process on the production floor (31 Dec 2026; docs/superpowers/specs/
 * 2026-12-30-job-work-from-orders-design.md): pieces go out from a stage of ours to an outside unit, come back against
 * the floor's job work order, and the accepted ones go straight into the hands of the next stage of ours. The outside
 * stage shows its job work (sent, back, accepted, pending), never as our done; nothing of it counts in our production.
 *
 *   npx tsx tools/check-floor-outside.ts
 *
 * Runs on the local demo database only (lderp_demo) inside one transaction that always rolls back. It puts garments on
 * the floor at Final QC the way an order's complete outsource does (Part 4), adds an outside stage after Final QC, and
 * sends them through it.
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
  const g = await import('../apps/api/src/services/moGarmentsBack.service')
  const floor = await import('../apps/api/src/services/floor.service')
  const { balancesOf } = await import('../apps/api/src/services/wip.service')
  const { confirmSticker } = await import('../apps/api/src/services/sticker/confirm.service')
  const { createFgReceipt, createSchema: fgSchema } = await import('../apps/api/src/routes/finishedGoods.routes')
  const { floorOrderFigures } = await import('../apps/api/src/services/jobWork/lineFigures.service')
  const { stageReport } = await import('../apps/api/src/services/stageReport.service')
  const { bundleStageSums } = await import('../apps/api/src/services/sticker/stageSum')
  const ms = await import('../apps/api/src/services/jobWork/moSettle.service')

  const style = await prisma.style.findUniqueOrThrow({ where: { code: 'LD-SH-2605' }, include: { sizeGroup: { include: { sizes: true } } } })
  const routing = await prisma.routing.findFirstOrThrow({ where: { code: 'RT-SH-WASH' }, select: { id: true } })
  const fgTemplate = await prisma.item.findUniqueOrThrow({ where: { code: 'FG-SHRT-001' } })
  const button = await prisma.item.findUniqueOrThrow({ where: { code: 'BTN-PLY-001' }, select: { id: true, categoryId: true } })
  const admin = await prisma.user.findFirstOrThrow({ where: { email: 'admin@ldcottonmills.com' }, select: { id: true, email: true, name: true, roleId: true, role: { select: { name: true } } } })
  const user = { id: admin.id, email: admin.email, name: admin.name, roleId: admin.roleId, role: admin.role?.name ?? 'Super Admin', superAdmin: true, permissions: [] }
  const [w1, w2] = await prisma.supplier.findMany({ where: { isActive: true, state: { not: null } }, orderBy: { code: 'asc' }, take: 2, select: { id: true, name: true } })
  const trimStore = await prisma.warehouse.findUniqueOrThrow({ where: { code: 'WH-TRIM' }, select: { id: true } })
  const fgStore = await prisma.warehouse.findUniqueOrThrow({ where: { code: 'WH-FG' }, select: { id: true } })
  const washing = await prisma.operation.findFirstOrThrow({ where: { name: 'Washing' }, select: { id: true, name: true, kind: true, departmentId: true } })
  const sizes = (style.sizeGroup?.sizes ?? []).sort((a, b) => a.sequence - b.sequence)
  const [s1, s2] = sizes
  const reason = (name: string) => prisma.lossReason.findFirstOrThrow({ where: { name }, select: { id: true } })
  const [workmanship, handling] = await Promise.all([reason('Workmanship fault at outside unit'), reason('Handling')])
  const stamp = Date.now().toString(36).toUpperCase()
  const brand = await prisma.brand.findFirstOrThrow({ where: { isActive: true, type: 'LD_COTTON_MILLS' }, select: { id: true } })
  if (!s1 || !s2 || !w2) throw new Error('LD-SH-2605 needs two sizes, and the demo two suppliers, for this check')

  try {
    await prisma.$transaction(
      async (tx) => {
        await tx.supplier.updateMany({ where: { id: { in: [w1.id, w2.id] } }, data: { isJobWorker: true } })
        const jwr = await tx.numberSeries.findFirst({ where: { docType: 'JWR' } })
        if (jwr && !(await tx.numberSeries.findFirst({ where: { docType: 'JWB', companyId: jwr.companyId } }))) {
          await tx.numberSeries.create({ data: { companyId: jwr.companyId, docType: 'JWB', prefix: 'JWB', separator: jwr.separator, financialYear: jwr.financialYear, lastNumber: 0, padding: 4, isActive: true } })
        }
        await tx.itemCategory.update({ where: { id: button.categoryId! }, data: { issueMode: 'QUANTITY' } })
        const color = `ZZ Outside ${stamp}`
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: color } } })
        const fg = await tx.item.create({
          data: { code: `ZZ-FGO-${stamp}`, name: `Test ${color}`, type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 300, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId },
        })
        await tx.bOM.create({ data: { styleId: style.id, color, version: '1.0', status: 'APPROVED', approvedAt: new Date(), lines: { create: [{ componentItemId: button.id, qtyPerUnit: 8, wastagePercent: 0, effectiveQty: 8, unitCost: 1, totalCost: 8, sortOrder: 0 }] } } })
        const mo = await createMo(
          tx,
          createMoSchema.parse({ brandId: style.brandId ?? brand.id, purpose: 'STOCK', makeMode: 'COMPLETE_OUTSOURCE', outsourceJobWorkerId: w1.id, outsourceRate: 120, lines: [{ styleId: style.id, color, sizes: [{ sizeId: s1.id, qty: 60 }, { sizeId: s2.id, qty: 40 }] }] }),
          admin.id,
        )
        await tx.manufacturingOrder.update({ where: { id: mo.id }, data: { status: 'RELEASED' } })
        await applyRouting(tx, mo.id, routing.id)
        const steps0 = await tx.mOStep.findMany({ where: { moId: mo.id }, orderBy: { sequence: 'asc' }, select: { id: true, name: true, sequence: true } })
        const fqc = steps0.find((s) => s.name === 'Final QC')!
        const pkg = steps0.find((s) => s.name === 'Packing')!

        // Garments onto the floor at Final QC, as Part 4 brings them.
        const plan = await out.jobWorkOutPlan(tx, mo.id)
        const bLine = plan.lines.find((l) => l.itemId === button.id)!
        const asked = await out.requestJobWorkOut(tx, mo.id, { target: 'complete', jobWorkerId: w1.id }, user).catch((e) => {
          if (codeOf(e) === 'NOTHING_OWED') return null
          throw e
        })
        if (asked?.status === 'DRAFT') await out.approveJobWorkOutRequest(tx, asked.id, user)
        const sent = await out.sendJobWorkOut(tx, mo.id, out.sendJobWorkOutSchema.parse({ target: 'complete', jobWorkerId: w1.id, eWayBillNo: EWAY, lines: [{ lineId: bLine.key, warehouseId: trimStore.id, issueQty: 800, unscannedReason: 'No sticker on this packet' }] }), user)
        const p0 = await g.garmentsBackPlan(tx, mo.id)
        const lineId = p0.rows[0].moLineId
        await g.receiveGarments(tx, mo.id, g.receiveGarmentsSchema.parse({ orderId: sent.id, theirChallanNo: `TC-${stamp}`, lines: [{ moLineId: lineId, sizeId: s1.id, receivedQty: 60 }, { moLineId: lineId, sizeId: s2.id, receivedQty: 40 }] }), admin.id)
        const qcLines = (await g.garmentsBackPlan(tx, mo.id)).toInspect[0].lines
        const done = await g.inspectGarments(tx, mo.id, g.inspectGarmentsSchema.parse({ lines: qcLines.map((l) => ({ id: l.id, passedQty: l.received })) }), admin.id)
        const [b1, b2] = done.bundles
        check('setup: 60 and 40 on the floor at Final QC', done.stage === 'Final QC' && b1.qty === 60 && b2.qty === 40, done)
        // The floor adds an outside wash after Final QC, before Packing.
        await tx.mOStep.update({ where: { id: pkg.id }, data: { sequence: pkg.sequence + 20 } })
        const wash = await tx.mOStep.create({ data: { moId: mo.id, sequence: pkg.sequence + 10, operationId: washing.id, name: `${washing.name} (outside)`, kind: washing.kind, departmentId: washing.departmentId, execution: 'OUTSOURCED', jobWorkerId: w2.id } })
        await floor.recordWork(tx, mo.id, fqc.id, floor.workSchema.parse({ lines: [{ bundleId: b1.id, done: 60 }, { bundleId: b2.id, done: 40 }] }), admin.id)
        await confirmSticker(tx, { code: b1.code, moId: mo.id }, admin.id)
        await confirmSticker(tx, { code: b2.code, moId: mo.id }, admin.id)
        const stitched0 = (await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: mo.id }, select: { totalStitchedQty: true } })).totalStitchedQty

        // ── Out to the unit, from the stage of ours before it ──────────────────────────────────────────────
        const { transfer } = await floor.dispatch(tx, mo.id, floor.dispatchSchema.parse({ fromStepId: fqc.id, toStepId: wash.id, vendorId: w2.id, eWayBillNo: EWAY, lines: [{ bundleId: b1.id, qty: 60 }] }), admin.id)
        const jwoId = (await tx.processTransfer.findUniqueOrThrow({ where: { id: transfer.id }, select: { jobWorkOrderId: true } })).jobWorkOrderId!
        const jwo = await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: jwoId }, select: { source: true, moId: true, vendorId: true } })
        check('the send to the unit is the order’s job work: a floor job work order for the unit', jwo.source === 'FLOOR' && jwo.moId === mo.id && jwo.vendorId === w2.id, jwo)
        const at = async (stepId: string, bucket: string, vendor = false) =>
          (await balancesOf(tx, mo.id)).filter((b) => b.stepId === stepId && b.bucket === bucket && (vendor ? !!b.vendorId : !b.vendorId)).reduce((t, b) => t + b.qty, 0)
        check('…the 60 are with the unit', (await at(wash.id, 'WIP', true)) === 60)

        // ── Back: 55 good, 3 rejected for their workmanship, 2 damaged in handling ──────────────────────────
        const back = await floor.vendorReturn(
          tx,
          jwoId,
          floor.vendorReturnSchema.parse({ theirChallanNo: `W-${stamp}`, lines: [{ bundleId: b1.id, accepted: 55, rejected: 3, rejectedReasonId: workmanship.id, damaged: 2, damagedReasonId: handling.id }] }),
          admin.id,
        )
        check('back from the unit: the good pieces go to Packing, the next stage of ours', 'into' in back && back.into?.id === pkg.id, back)
        check('…55 in hand at Packing, none done at the outside stage', (await at(pkg.id, 'WIP')) === 55 && (await at(wash.id, 'DONE')) === 0 && (await at(wash.id, 'WIP')) === 0, await balancesOf(tx, mo.id))
        check('…the rejected and damaged wait at the outside stage for a decision', (await at(wash.id, 'REJECTED')) === 3 && (await at(wash.id, 'DAMAGED')) === 2)
        const steps = await tx.mOStep.findMany({ where: { moId: mo.id }, select: { id: true, sequence: true, kind: true, isQcStep: true, skippedAt: true, name: true, execution: true } })
        const figs = await floor.stepFigures(tx, mo.id, steps, 100)
        const fw = figs.find((f) => f.stepId === wash.id)!
        const fp = figs.find((f) => f.stepId === pkg.id)!
        check('the outside stage shows its job work: 60 sent, 60 back, 55 accepted, 3 rejected, 2 damaged, none pending', !!fw.outside && fw.outside.sent === 60 && fw.outside.back === 60 && fw.outside.accepted === 55 && fw.outside.rejected === 3 && fw.outside.damaged === 2 && fw.outside.pending === 0, fw.outside)
        check('…never as our done', fw.completed === 0, fw.completed)
        check('…a stage of ours has no outside figures', figs.filter((f) => steps.find((s) => s.id === f.stepId)?.execution !== 'OUTSOURCED').every((f) => f.outside === null))
        check('Packing has received the 55', fp.received === 55 && fp.inHand === 55, { received: fp.received, inHand: fp.inHand })
        const moNow = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: mo.id }, select: { totalStitchedQty: true } })
        check('nothing outside counts as stitched on our floor', moNow.totalStitchedQty === stitched0, moNow)
        const sums = (await bundleStageSums(tx, mo.id)).get(b1.id) ?? []
        check('the bundle’s own stage sums: received at Packing', sums.find((s) => s.stepId === pkg.id)?.received === 55, sums)
        const report = await stageReport(tx, { operationId: (await tx.mOStep.findUniqueOrThrow({ where: { id: pkg.id }, select: { operationId: true } })).operationId, moId: mo.id })
        check('Packing’s stage report: the 55 came in on the unit’s return', report.rows.some((r) => r.type === 'VENDOR_RETURN' && r.received === 55), report.rows.map((r) => ({ t: r.type, rec: r.received })))
        const lf = (await floorOrderFigures(tx, { id: jwoId })).get(jwoId)
        check('the floor job work order: 55 passed, 3 rejected, 2 damaged, nothing pending', lf?.passed === 55 && lf.rejected === 3 && lf.damagedThere === 2 && lf.pending === 0, lf)
        const sv = await ms.orderSettleView(tx, jwoId)
        check('its Settle window counts the pieces back: 60 (55 accepted, 3 rejected, 2 damaged)', sv.pieces.back === 60 && sv.pieces.accepted === 55 && sv.pieces.rejected === 3 && sv.pieces.damaged === 2, sv.pieces)

        // ── The second bundle: back, then the return taken back ───────────────────────────────────────────
        await floor.dispatch(tx, mo.id, floor.dispatchSchema.parse({ fromStepId: fqc.id, toStepId: wash.id, vendorId: w2.id, eWayBillNo: EWAY, lines: [{ bundleId: b2.id, qty: 40 }] }), admin.id)
        const back2 = await floor.vendorReturn(tx, jwoId, floor.vendorReturnSchema.parse({ theirChallanNo: `W2-${stamp}`, lines: [{ bundleId: b2.id, accepted: 40 }] }), admin.id)
        check('the second bundle back: 95 in hand at Packing', (await at(pkg.id, 'WIP')) === 95)
        await floor.undoEvent(tx, (back2 as { event: { id: string } }).event.id, 'Keyed against the wrong challan', admin.id)
        check('…its return taken back: the 40 are with the unit again, 55 at Packing', (await at(pkg.id, 'WIP')) === 55 && (await at(wash.id, 'WIP', true)) === 40, await balancesOf(tx, mo.id))
        await floor.vendorReturn(tx, jwoId, floor.vendorReturnSchema.parse({ theirChallanNo: `W3-${stamp}`, lines: [{ bundleId: b2.id, accepted: 40 }] }), admin.id)

        // ── Packing packs them, as any pieces of ours ─────────────────────────────────────────────────────
        await createFgReceipt(tx, fgSchema.parse({ warehouseId: fgStore.id, moId: mo.id, lines: [{ itemId: fg.id, sizeId: s1.id, qty: 55 }, { itemId: fg.id, sizeId: s2.id, qty: 40 }] }), admin.id)
        const packed = (await balancesOf(tx, mo.id)).filter((b) => b.bucket === 'PACKED').reduce((t, b) => t + b.qty, 0)
        check('Packing books the 95 into finished goods', packed === 95, await balancesOf(tx, mo.id))
        const sumsAll = await tx.wipEntry.groupBy({ by: ['bundleId'], where: { moId: mo.id }, _sum: { qty: true } })
        check('no piece appears or vanishes', sumsAll.every((s) => (s._sum.qty ?? 0) === (s.bundleId === b1.id ? 60 : 40)), sumsAll)

        // ── The next stage outside too: the pieces wait done at the first ─────────────────────────────────
        const fwd = await floor.stepFigures(tx, mo.id, steps, 100)
        check('the outside stage stays out of our done after everything', fwd.find((f) => f.stepId === wash.id)!.completed === 0)
        let refused = ''
        await floor.dispatch(tx, mo.id, floor.dispatchSchema.parse({ fromStepId: wash.id, toStepId: pkg.id, lines: [{ bundleId: b1.id, qty: 1 }] }), admin.id).catch((e) => (refused = codeOf(e)))
        check('nothing waits at the outside stage to be sent on by hand', refused !== '', refused)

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
