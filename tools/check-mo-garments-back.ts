/**
 * Job work Part 4 — garments back from an order's complete outsource (31 Dec 2026; docs/superpowers/specs/
 * 2026-12-30-job-work-from-orders-design.md): counted at our gate against the order's challan, held at Incoming QC,
 * then onto our floor at Final QC as bundles, through Final QC and Packing into finished goods as garments made here.
 *
 *   npx tsx tools/check-mo-garments-back.ts
 *
 * Runs on the local demo database only (lderp_demo) inside one transaction that always rolls back: nothing is kept
 * and no number series moves. It uses the demo style LD-SH-2605, its routing RT-SH-WASH and the demo store stock.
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
  // A send goes on an approved request (31 Dec 2026, the owner): asked for and approved first, as the screens do.
  const sendOut = async (...[tx, moId, body, u]: Parameters<typeof out.sendJobWorkOut>) => {
    const asked = await out.requestJobWorkOut(tx, moId, { target: body.target, jobWorkerId: body.jobWorkerId }, u).catch((e) => {
      if (codeOf(e) === 'NOTHING_OWED') return null
      throw e
    })
    if (asked?.status === 'DRAFT') await out.approveJobWorkOutRequest(tx, asked.id, u)
    return out.sendJobWorkOut(tx, moId, body, u)
  }
  const g = await import('../apps/api/src/services/moGarmentsBack.service')
  const { moJobWork } = await import('../apps/api/src/services/moJobWork.service')
  const { cancelJobWorkReturn } = await import('../apps/api/src/routes/inventory.routes')
  const { assertTheirChallanNew } = await import('../apps/api/src/services/jobWork/theirChallan')
  const { balancesOf } = await import('../apps/api/src/services/wip.service')
  const floor = await import('../apps/api/src/services/floor.service')
  const { confirmSticker } = await import('../apps/api/src/services/sticker/confirm.service')
  const { createFgReceipt, createSchema: fgSchema } = await import('../apps/api/src/routes/finishedGoods.routes')
  const { receiveOf } = await import('../apps/api/src/services/jobWork/receive.service')
  const { materialReady } = await import('../apps/api/src/services/materialReady.service')

  const style = await prisma.style.findUniqueOrThrow({ where: { code: 'LD-SH-2605' }, include: { sizeGroup: { include: { sizes: true } } } })
  const routing = await prisma.routing.findFirstOrThrow({ where: { code: 'RT-SH-WASH' }, select: { id: true } })
  const fgTemplate = await prisma.item.findUniqueOrThrow({ where: { code: 'FG-SHRT-001' } })
  const item = (code: string) => prisma.item.findUniqueOrThrow({ where: { code }, select: { id: true, name: true, categoryId: true } })
  const [denim, button, thread, polybag] = await Promise.all([item('FAB-DEN-001'), item('BTN-PLY-001'), item('THR-PC-001'), item('PKG-POLY-001')])
  const admin = await prisma.user.findFirstOrThrow({ where: { email: 'admin@ldcottonmills.com' }, select: { id: true, email: true, name: true, roleId: true, role: { select: { name: true } } } })
  const user = { id: admin.id, email: admin.email, name: admin.name, roleId: admin.roleId, role: admin.role?.name ?? 'Super Admin', superAdmin: true, permissions: [] }
  // The demo's own suppliers, their state set (the e-way bill reads it): not one added by hand while testing.
  const [w1] = await prisma.supplier.findMany({ where: { isActive: true, state: { not: null } }, orderBy: { code: 'asc' }, take: 1, select: { id: true, name: true } })
  const trimStore = await prisma.warehouse.findUniqueOrThrow({ where: { code: 'WH-TRIM' }, select: { id: true } })
  const fgStore = await prisma.warehouse.findUniqueOrThrow({ where: { code: 'WH-FG' }, select: { id: true } })
  const sizes = (style.sizeGroup?.sizes ?? []).sort((a, b) => a.sequence - b.sequence)
  const [s1, s2] = sizes
  const reason = (name: string) => prisma.lossReason.findFirstOrThrow({ where: { name }, select: { id: true } })
  const [stitchingDamage, outsideDamage, rollShort] = await Promise.all([reason('Stitching damage'), reason('Damage at outside unit'), reason('Roll short of its label')])
  const stamp = Date.now().toString(36).toUpperCase()
  const brand = await prisma.brand.findFirstOrThrow({ where: { isActive: true, type: 'LD_COTTON_MILLS' }, select: { id: true } })
  if (!s1 || !s2) throw new Error('LD-SH-2605 needs two sizes for this check')

  try {
    await prisma.$transaction(
      async (tx) => {
        await tx.supplier.update({ where: { id: w1.id }, data: { isJobWorker: true } })
        // The receive number's series (JWB), as its migration makes it for every company: the demo's company was
        // seeded after that migration ran, so it may have none (rolled back with the rest).
        const jwr = await tx.numberSeries.findFirst({ where: { docType: 'JWR' } })
        if (jwr && !(await tx.numberSeries.findFirst({ where: { docType: 'JWB', companyId: jwr.companyId } }))) {
          await tx.numberSeries.create({ data: { companyId: jwr.companyId, docType: 'JWB', prefix: 'JWB', separator: jwr.separator, financialYear: jwr.financialYear, lastNumber: 0, padding: 4, isActive: true } })
        }
        await tx.itemCategory.update({ where: { id: button.categoryId! }, data: { issueMode: 'QUANTITY' } })
        const color = `ZZ Back ${stamp}`
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: color } } })
        const fg = await tx.item.create({
          data: { code: `ZZ-FGB-${stamp}`, name: `Test ${color}`, type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 300, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId },
        })
        const comp = (componentItemId: string, qtyPerUnit: number, sortOrder: number) => ({ componentItemId, qtyPerUnit, wastagePercent: 0, effectiveQty: qtyPerUnit, unitCost: 1, sortOrder })
        await tx.bOM.create({
          data: { styleId: style.id, color, version: '1.0', status: 'APPROVED', approvedAt: new Date(), lines: { create: [comp(denim.id, 1.5, 0), comp(button.id, 8, 1), comp(thread.id, 0.1, 2), comp(polybag.id, 1, 3)] } },
        })
        const base = { brandId: style.brandId ?? brand.id, purpose: 'STOCK' as const }
        const mo = await createMo(
          tx,
          createMoSchema.parse({ ...base, makeMode: 'COMPLETE_OUTSOURCE', outsourceJobWorkerId: w1.id, outsourceRate: 120, lines: [{ styleId: style.id, color, sizes: [{ sizeId: s1.id, qty: 60 }, { sizeId: s2.id, qty: 40 }] }] }),
          admin.id,
        )
        await tx.manufacturingOrder.update({ where: { id: mo.id }, data: { status: 'RELEASED' } })
        await applyRouting(tx, mo.id, routing.id)
        const steps = await tx.mOStep.findMany({ where: { moId: mo.id }, orderBy: { sequence: 'asc' }, select: { id: true, name: true, execution: true, skippedAt: true, sequence: true } })
        const landing = g.landingStage(steps)
        check('the garments land at Final QC, the first stage of ours after the outside work', landing?.name === 'Final QC', steps.map((s) => `${s.name}:${s.execution}`))
        const FQC = landing!.id
        const PKG = steps.find((s) => s.name === 'Packing')!.id

        const p0 = await g.garmentsBackPlan(tx, mo.id)
        check('before anything goes out, nothing can come back: no job work order yet', p0.orders.length === 0 && p0.rows.length === 2 && p0.totals.due === 100, p0)
        let refused = ''
        await g.receiveGarments(tx, mo.id, g.receiveGarmentsSchema.parse({ orderId: 'nope', theirChallanNo: 'X1', lines: [{ moLineId: p0.rows[0].moLineId, sizeId: s1.id, receivedQty: 5 }] }), admin.id).catch((e) => (refused = codeOf(e)))
        check('…a receipt on no order of this one is refused', refused === 'NOT_FOUND', refused)
        // The job worker's stages show its job work, as one (Part 4): nothing sent yet.
        const figSteps = () => tx.mOStep.findMany({ where: { moId: mo.id }, select: { id: true, sequence: true, kind: true, isQcStep: true, skippedAt: true, name: true, execution: true } })
        const theirFigures = async () => {
          const ss = await figSteps()
          const figs = await floor.stepFigures(tx, mo.id, ss, 100)
          const of = (s: (typeof ss)[number]) => figs.find((f) => f.stepId === s.id)!.outside
          return { theirs: ss.filter((s) => s.execution === 'OUTSOURCED').map(of), ours: ss.filter((s) => s.execution === 'IN_HOUSE').map(of) }
        }
        const f0 = await theirFigures()
        check('the job worker’s stages, before anything goes out: not sent, none back', f0.theirs.length === 7 && f0.theirs.every((o) => o?.sent === 0 && o.back === 0 && o.pending === 0) && f0.ours.every((o) => o === null), f0)

        // The buttons go out on the order's Job Work Out challan (Part 3).
        const plan = await out.jobWorkOutPlan(tx, mo.id)
        const bLine = plan.lines.find((l) => l.itemId === button.id)!
        const sent = await sendOut(tx, mo.id, out.sendJobWorkOutSchema.parse({ target: 'complete', jobWorkerId: w1.id, eWayBillNo: EWAY, lines: [{ lineId: bLine.key, warehouseId: trimStore.id, issueQty: 800, unscannedReason: 'No sticker on this packet' }] }), user)
        const challanId = sent.challans[0].id
        // Their material is what went out on the order's Job Work Out, never a requisition of ours.
        const mr = await materialReady(tx, mo.id)
        const stageOf = (itemId: string) => mr.stages.find((s) => s.units.some((u) => u.items.some((i) => i.itemId === itemId)))
        const unitItem = (itemId: string) => stageOf(itemId)?.units[0].items.find((i) => i.itemId === itemId)
        check(
          'the job worker’s stages take their material from the challans: the 800 buttons cover all 100 pieces, nothing asked of the store',
          stageOf(button.id)?.inHouse.of === 0 && stageOf(button.id)?.units.length === 1 && stageOf(button.id)?.units[0].vendorId === w1.id && unitItem(button.id)?.covers === 100,
          stageOf(button.id),
        )
        check('…the thread not sent yet covers none of them', unitItem(thread.id)?.covers === 0 && unitItem(thread.id)?.ready === 0, unitItem(thread.id))
        const f1 = await theirFigures()
        check('…and its stages: 100 sent with the challan, none back yet, all 100 pending', f1.theirs.every((o) => o?.sent === 100 && o.back === 0 && o.pending === 100), f1.theirs[0])
        const p1 = await g.garmentsBackPlan(tx, mo.id)
        const r1 = p1.rows.find((r) => r.sizeId === s1.id)!
        const r2 = p1.rows.find((r) => r.sizeId === s2.id)!
        check('the plan: its complete outsource order, open, with the challan', p1.orders.length === 1 && p1.orders[0].id === sent.id && p1.orders[0].open && p1.orders[0].challans.length === 1, p1.orders)
        check('…by size: 60 and 40 ordered, all still due, 2% over allowed', r1.planned === 60 && r2.planned === 40 && r1.due === 60 && r1.canTake === 61 && r2.canTake === 40, p1.rows)

        const lineId = r1.moLineId
        const noPaper = g.receiveGarmentsSchema.safeParse({ orderId: sent.id, lines: [{ moLineId: lineId, sizeId: s1.id, receivedQty: 5 }] })
        check('their challan, or why there is none, is asked for', !noPaper.success, noPaper.success)
        refused = ''
        await g.receiveGarments(tx, mo.id, g.receiveGarmentsSchema.parse({ orderId: sent.id, theirChallanNo: `TC-${stamp}`, lines: [{ moLineId: lineId, sizeId: s1.id, receivedQty: 62 }] }), admin.id).catch((e) => (refused = codeOf(e)))
        check('more than the order makes, past the allowance, is refused', refused === 'MORE_THAN_ORDERED', refused)
        refused = ''
        await g.receiveGarments(tx, mo.id, g.receiveGarmentsSchema.parse({ orderId: sent.id, theirChallanNo: `TC-${stamp}`, returnDate: new Date(Date.now() + 3 * 86_400_000), lines: [{ moLineId: lineId, sizeId: s1.id, receivedQty: 5 }] }), admin.id).catch((e) => (refused = codeOf(e)))
        check('…and a date after today', refused === 'FUTURE_DATE', refused)

        const ledger0 = await tx.stockLedger.count()
        const firstCount = (shortReasonId?: string) =>
          g.receiveGarmentsSchema.parse({ orderId: sent.id, theirChallanNo: `TC-${stamp}`, vehicleNo: 'MH04AB1234', lines: [{ moLineId: lineId, sizeId: s1.id, receivedQty: 50, theirQty: 52, shortReasonId }, { moLineId: lineId, sizeId: s2.id, receivedQty: 40 }] })
        refused = ''
        await g.receiveGarments(tx, mo.id, firstCount(), admin.id).catch((e) => (refused = codeOf(e)))
        check('their challan saying more than was counted needs why it is short in transit', refused === 'SHORT_REASON', refused)
        refused = ''
        await g.receiveGarments(tx, mo.id, firstCount(rollShort.id), admin.id).catch((e) => (refused = codeOf(e)))
        check('…a reason for fabric is not one for garments', refused === 'REASON_KIND', refused)
        const got = await g.receiveGarments(tx, mo.id, firstCount(outsideDamage.id), admin.id)
        const shortLine = await tx.jobWorkPiecesLine.findFirstOrThrow({ where: { returnId: got.id, sizeId: s1.id }, select: { shortReasonId: true, theirQty: true } })
        const note = await tx.jobWorkReturn.findUniqueOrThrow({ where: { id: got.id }, select: { notes: true } })
        check('…with one, the reason is kept on the line and the receipt says it', shortLine.shortReasonId === outsideDamage.id && shortLine.theirQty === 52 && !!note.notes?.includes('Short in transit') && !!note.notes?.includes('Damage at outside unit'), { shortLine, note })
        const sheet = await receiveOf(tx, got.receiveNumber)
        const sheetLines = sheet.receipts.flatMap((r) => r.lines)
        check(
          'the receipt prints by its receive number: both sizes, in pcs, into Incoming QC, the short with its reason',
          sheetLines.length === 2 && sheetLines.every((l) => l.item.uom?.symbol === 'pcs' && l.store === 'Incoming QC' && l.inspectionStatus === 'TO_INSPECT') && sheetLines.some((l) => l.theirs === 52 && l.shortReason === 'Damage at outside unit'),
          sheetLines,
        )
        const rec = await tx.jobWorkReturn.findUniqueOrThrow({ where: { id: got.id }, select: { challanId: true, jobWorkerId: true, receiveNumber: true, theirChallanNo: true, vehicleNo: true, _count: { select: { lines: true, pieces: true } } } })
        check('90 garments in on one receipt against the challan, from the job worker', got.pieces === 90 && rec.challanId === challanId && rec.jobWorkerId === w1.id && !!rec.receiveNumber && rec._count.pieces === 2 && rec._count.lines === 0, rec)
        check('…their 52 against our 50 is said: 2 still due from them', got.short.length === 1 && got.short[0].includes('52'), got.short)
        check('…and no stock moved: garments are not stock', (await tx.stockLedger.count()) === ledger0)
        const ch = await tx.jobWorkChallan.findUniqueOrThrow({ where: { id: challanId }, select: { status: true } })
        check('…the material challan stays out (settled in Part 5)', ch.status === 'SENT', ch)

        refused = ''
        await g.receiveGarments(tx, mo.id, g.receiveGarmentsSchema.parse({ orderId: sent.id, theirChallanNo: `tc-${stamp}`, lines: [{ moLineId: lineId, sizeId: s1.id, receivedQty: 1 }] }), admin.id).catch((e) => (refused = codeOf(e)))
        check('the same challan of theirs for garments again is refused', refused === 'THEIR_CHALLAN_ENTERED', refused)
        refused = ''
        await assertTheirChallanNew(tx, { jobWorkerId: w1.id, theirChallanNo: `TC-${stamp}`, on: new Date(), orderIds: [sent.id] }).catch((e) => (refused = codeOf(e)))
        check('…but the leftover material on the same challan of theirs can still be received', refused === '', refused)

        const p2 = await g.garmentsBackPlan(tx, mo.id)
        check('the plan: 90 at Incoming QC, 10 of the first size still due', p2.totals.atQc === 90 && p2.rows.find((r) => r.sizeId === s1.id)!.due === 10 && p2.rows.find((r) => r.sizeId === s2.id)!.due === 0 && p2.toInspect.length === 1, p2.totals)
        const tab = await moJobWork(tx, mo.id)
        check('the Job Work tab sums them: 90 back, 90 at QC, 10 due', tab.garments?.received === 90 && tab.garments.atQc === 90 && tab.garments.due === 10, tab.garments)

        // A receipt keyed by mistake is cancelled while it waits for QC.
        const wrong = await g.receiveGarments(tx, mo.id, g.receiveGarmentsSchema.parse({ orderId: sent.id, noDocumentReason: 'unregistered unit, no paper', lines: [{ moLineId: lineId, sizeId: s1.id, receivedQty: 5 }] }), admin.id)
        await cancelJobWorkReturn(tx, wrong.id, 'keyed twice', { id: admin.id, canApprove: true })
        const p3 = await g.garmentsBackPlan(tx, mo.id)
        check('a garments receipt waiting for QC can be cancelled, and no longer counts', p3.totals.received === 90 && p3.toInspect.length === 1, p3.totals)

        // Incoming QC.
        const [q1, q2] = [p3.toInspect[0].lines.find((l) => l.sizeId === s1.id)!, p3.toInspect[0].lines.find((l) => l.sizeId === s2.id)!] as Array<{ id: string }>
        const qc = (lines: unknown[]) => g.inspectGarments(tx, mo.id, g.inspectGarmentsSchema.parse({ lines }), admin.id)
        refused = ''
        await qc([{ id: q1.id, passedQty: 45 }]).catch((e) => (refused = codeOf(e)))
        check('Incoming QC that does not add up to what came in is refused', refused === 'DOES_NOT_ADD_UP', refused)
        refused = ''
        await qc([{ id: q1.id, passedQty: 48, rejectedQty: 2 }]).catch((e) => (refused = codeOf(e)))
        check('…rejected pieces need a reason', refused === 'NOT_FOUND', refused)
        refused = ''
        await qc([{ id: q1.id, passedQty: 48, rejectedQty: 2, rejectReasonId: rollShort.id }]).catch((e) => (refused = codeOf(e)))
        check('…a reason for fabric is not one for pieces', refused === 'REASON_KIND', refused)

        const cut0 = (await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: mo.id }, select: { totalCutQty: true } })).totalCutQty
        const done = await qc([
          { id: q1.id, passedQty: 44, bGradeQty: 2, reworkQty: 1, rejectedQty: 2, rejectReasonId: stitchingDamage.id, damagedQty: 1, damagedReasonId: outsideDamage.id },
          { id: q2.id, passedQty: 40 },
        ])
        check('Incoming QC saved: onto the floor at Final QC as 2 bundles, 49 and 40', done.stage === 'Final QC' && done.bundles.length === 2 && done.bundles[0].qty === 49 && done.bundles[1].qty === 40, done)
        const held = (await balancesOf(tx, mo.id)).filter((b) => b.stepId === FQC)
        const at = (bucket: string) => held.filter((b) => b.bucket === bucket).reduce((t, b) => t + b.qty, 0)
        check('…at Final QC: 84 in hand, 2 B-grade, 2 rejected, 1 damaged', at('WIP') === 84 && at('B_GRADE') === 2 && at('REJECTED') === 2 && at('DAMAGED') === 1, held)
        check('…nothing anywhere else on the floor: the outside stages are not ours', (await balancesOf(tx, mo.id)).every((b) => b.stepId === FQC), await balancesOf(tx, mo.id))
        const ev = await tx.wipEvent.findMany({ where: { moId: mo.id, type: 'JOB_WORK_IN' }, select: { contractorId: true, cuttingOrderId: true } })
        const cut = await tx.cuttingOrder.findUniqueOrThrow({ where: { id: ev[0].cuttingOrderId! }, select: { cutOrderNumber: true, madeOutside: true, isOpening: true, actualPieces: true } })
        check('…one floor event a line, nobody named, off a cutting record made outside', ev.length === 2 && ev.every((e) => e.contractorId === null) && cut.madeOutside && cut.isOpening && cut.cutOrderNumber.startsWith('JW/') && cut.actualPieces === 89, { ev, cut })
        check('…the order’s cut total is not touched: nothing was cut here', (await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: mo.id }, select: { totalCutQty: true } })).totalCutQty === cut0)
        const codes = done.bundles.map((b) => b.code)
        const links = await tx.traceLink.findMany({ where: { childKind: 'BUNDLE', childCode: { in: codes }, reversedAt: null }, select: { parentKind: true, parentCode: true } })
        check('…Track & Trace links each bundle to its cutting record and to the receipt', links.filter((l) => l.parentKind === 'LAY').length === 2 && links.filter((l) => l.parentKind === 'DOCUMENT' && l.parentCode === got.returnNumber).length === 2, links)
        const lines = await tx.jobWorkPiecesLine.findMany({ where: { returnId: got.id }, select: { inspectionStatus: true, bundleId: true, reworkQty: true, rejectReasonId: true } })
        check('…the lines are inspected, each with its bundle', lines.every((l) => l.inspectionStatus === 'INSPECTED' && !!l.bundleId), lines)
        const moNow = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: mo.id }, select: { progress: true, actualStartDate: true } })
        check('…the order has started: its progress and start date follow', moNow.progress !== 'NOT_STARTED' && !!moNow.actualStartDate, moNow)

        refused = ''
        await qc([{ id: q2.id, passedQty: 40 }]).catch((e) => (refused = codeOf(e)))
        check('a line checked once is not checked again', refused === 'ALREADY_INSPECTED', refused)
        refused = ''
        await cancelJobWorkReturn(tx, got.id, 'mistake', { id: admin.id, canApprove: true }).catch((e) => (refused = codeOf(e)))
        check('…and its receipt cannot be cancelled: the garments are on the floor', refused === 'INSPECTED', refused)

        const p4 = await g.garmentsBackPlan(tx, mo.id)
        const r4 = p4.rows.find((r) => r.sizeId === s1.id)!
        check('the plan: the one for rework is still due — 11 of the first size, 12 can come in', r4.due === 11 && r4.canTake === 12 && r4.rework === 1 && p4.totals.atQc === 0, r4)
        const more = await g.receiveGarments(tx, mo.id, g.receiveGarmentsSchema.parse({ orderId: sent.id, theirChallanNo: `TC2-${stamp}`, lines: [{ moLineId: lineId, sizeId: s1.id, receivedQty: 11 }] }), admin.id)
        check('the rest comes in on a second receipt', more.pieces === 11 && (await g.garmentsBackPlan(tx, mo.id)).totals.due === 0)
        const f2 = await theirFigures()
        check(
          'the job worker’s stages: all 100 back (rework counted once it is back), 86 accepted, 2 rejected, 1 damaged, none pending',
          f2.theirs.every((o) => o?.sent === 100 && o.back === 100 && o.accepted === 86 && o.rejected === 2 && o.damaged === 1 && o.pending === 0),
          f2.theirs[0],
        )

        // Through our own Final QC and Packing, as garments made here.
        const [b1, b2] = done.bundles
        await floor.recordWork(tx, mo.id, FQC, floor.workSchema.parse({ lines: [{ bundleId: b2.id, done: 40 }] }), admin.id)
        refused = ''
        await floor.dispatch(tx, mo.id, floor.dispatchSchema.parse({ fromStepId: FQC, toStepId: PKG, lines: [{ bundleId: b2.id, qty: 40 }] }), admin.id).catch((e) => (refused = codeOf(e)))
        check('Final QC passes them; they go on only once the sticker is scanned', refused === 'STICKER_NOT_CONFIRMED', refused)
        await confirmSticker(tx, { code: b2.code, moId: mo.id }, admin.id)
        const { transfer } = await floor.dispatch(tx, mo.id, floor.dispatchSchema.parse({ fromStepId: FQC, toStepId: PKG, lines: [{ bundleId: b2.id, qty: 40 }] }), admin.id)
        await floor.receive(tx, transfer.id, floor.receiveSchema.parse({ lines: (await tx.processTransferLine.findMany({ where: { transferId: transfer.id } })).map((l) => ({ lineId: l.id, qty: l.dispatchedQty })) }), admin.id)
        await createFgReceipt(tx, fgSchema.parse({ warehouseId: fgStore.id, moId: mo.id, lines: [{ itemId: fg.id, sizeId: s2.id, qty: 40 }] }), admin.id)
        const packed = (await balancesOf(tx, mo.id)).filter((b) => b.bucket === 'PACKED').reduce((t, b) => t + b.qty, 0)
        check('Packing books 40 into finished goods, as for garments made on our floor', packed === 40, await balancesOf(tx, mo.id))
        const sums = await tx.wipEntry.groupBy({ by: ['bundleId'], where: { moId: mo.id }, _sum: { qty: true } })
        check('no piece appears or vanishes', sums.every((s) => (s._sum.qty ?? 0) === (s.bundleId === b1.id ? 49 : 40)), sums)

        // A wash at a second unit after Final QC (Part 6) is our floor's outside stage, not the job worker's.
        const pkg = (await figSteps()).find((s) => s.id === PKG)!
        await tx.mOStep.update({ where: { id: PKG }, data: { sequence: pkg.sequence + 20 } })
        const w = await tx.mOStep.findFirstOrThrow({ where: { moId: mo.id, name: 'Washing' }, select: { operationId: true, kind: true, departmentId: true } })
        const wash = await tx.mOStep.create({ data: { moId: mo.id, sequence: pkg.sequence + 10, ...w, name: 'Washing (outside)', execution: 'OUTSOURCED', jobWorkerId: w1.id } })
        check('with an outside stage after Final QC, garments still land at Final QC', g.landingStage(await figSteps())?.id === FQC, (await figSteps()).map((s) => `${s.sequence}:${s.name}:${s.execution}`))
        const washFig = (await floor.stepFigures(tx, mo.id, await figSteps(), 100)).find((f) => f.stepId === wash.id)!.outside
        check('…and that stage shows only what our floor sent it: nothing yet', washFig?.sent === 0 && washFig.back === 0, washFig)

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
