/**
 * Ready-made Job Work test orders on the local demo database, for testing the whole job work flow by hand
 * (docs/superpowers/specs/2026-12-30-job-work-from-orders-design.md). Each run makes a fresh set, kept (not rolled back):
 *
 *   A  Complete outsource, start here: released, nothing sent. Request, approve, send in parts, receive, QC, settle.
 *   B  Complete outsource, garments back: all sent, 95 of 100 back and passed QC, 5 still due. Receive the rest, settle.
 *   C  Washing outside on our floor: 60 pieces with the washing unit, 40 ready at Final QC to send on to it.
 *   D  Cutting by a job worker: the denim sent to them on Job Work Out. Lay it on the cutting sheet, receive the cut.
 *   E  Cut by one job worker, stitched by another: 100 pieces at Cutting QC; the send to the stitcher shows the thread
 *      still owed to them.
 *   F  Mixed material: the customer's own denim (two rolls, on a receipt with no value per metre), our buttons and
 *      thread; complete outsource, nothing sent. Send the customer's denim on Job Work Out.
 *   G  Delivery challans in lots (1 Jan 2027): one order sent in two lots — a roll scanned with the buttons, then a
 *      roll picked by hand (with why) with the thread — and 40 of 100 pieces back. Of the trims, 4 of 10 thread came
 *      back unused (Partially received) and the buttons were settled 792 back and 8 wasted (Short received). Each
 *      challan prints its own stickers, how each went, and what has come back and what is pending.
 *   H  Rolls for Send out on its own: our own poplin on three roll stickers in WH-FAB, to scan, tick (with a reason)
 *      or type by quantity on Job Work Out → Send out.
 *
 * Denim goes by its roll stickers: each run adds new denim rolls to WH-FAB (the loose denim already there is left alone),
 * so scanning and oldest-first can be tried. Buttons and thread go typed, with a reason.
 *
 *   cd apps/api && npx tsx ../../tools/seed-job-work-demo.ts
 *
 * Runs on lderp_demo only. Prints each order's number and what to try on it.
 */
const EWAY = '123456789012'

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
  const { ensureJobCards } = await import('../apps/api/src/services/jobCard.service')
  const { recordMovement } = await import('../apps/api/src/services/stock.service')
  const out = await import('../apps/api/src/services/moJobWorkOut.service')
  const g = await import('../apps/api/src/services/moGarmentsBack.service')
  const floor = await import('../apps/api/src/services/floor.service')
  const { confirmSticker } = await import('../apps/api/src/services/sticker/confirm.service')
  const cutting = await import('../apps/api/src/services/cutting.service')
  const { createCustomerGrn, createJobWorkReturn } = await import('../apps/api/src/routes/inventory.routes')
  const { createCustomerGrnSchema, createJobWorkReturnSchema } = await import('../apps/api/src/schemas/inventory.schemas')
  const { autoStickers } = await import('../apps/api/src/services/stickers.service')

  const style = await prisma.style.findUniqueOrThrow({ where: { code: 'LD-SH-2605' }, include: { sizeGroup: { include: { sizes: true } } } })
  const routing = await prisma.routing.findFirstOrThrow({ where: { code: 'RT-SH-WASH' }, select: { id: true } })
  const fgTemplate = await prisma.item.findUniqueOrThrow({ where: { code: 'FG-SHRT-001' } })
  const item = (code: string) => prisma.item.findUniqueOrThrow({ where: { code }, select: { id: true, categoryId: true } })
  const [denim, button, thread, poplin] = await Promise.all([item('FAB-DEN-001'), item('BTN-PLY-001'), item('THR-PC-001'), item('FAB-COT-001')])
  const admin = await prisma.user.findFirstOrThrow({ where: { email: 'admin@ldcottonmills.com' }, select: { id: true, email: true, name: true, roleId: true, role: { select: { name: true } } } })
  const user = { id: admin.id, email: admin.email, name: admin.name, roleId: admin.roleId, role: admin.role?.name ?? 'Super Admin', superAdmin: true, permissions: [] as string[] }
  const [w1, w2] = await prisma.supplier.findMany({ where: { isActive: true, state: { not: null } }, orderBy: { code: 'asc' }, take: 2, select: { id: true, name: true } })
  const fabStore = await prisma.warehouse.findUniqueOrThrow({ where: { code: 'WH-FAB' }, select: { id: true } })
  const trimStore = await prisma.warehouse.findUniqueOrThrow({ where: { code: 'WH-TRIM' }, select: { id: true } })
  const washing = await prisma.operation.findFirstOrThrow({ where: { name: 'Washing' }, select: { id: true, name: true, kind: true, departmentId: true } })
  const cutOp = await prisma.operation.findFirstOrThrow({ where: { name: 'Cutting' }, select: { id: true } })
  const stitchOp = await prisma.operation.findFirstOrThrow({ where: { name: 'Stitching' }, select: { id: true } })
  const brand = await prisma.brand.findFirstOrThrow({ where: { isActive: true, type: 'LD_COTTON_MILLS' }, select: { id: true } })
  const [s1, s2] = (style.sizeGroup?.sizes ?? []).sort((a, b) => a.sequence - b.sequence)
  if (!s1 || !s2 || !w2) throw new Error('The demo needs LD-SH-2605 with two sizes, and two suppliers')
  const stamp = Date.now().toString(36).toUpperCase().slice(-5)
  const brandId = style.brandId ?? brand.id
  const report: string[] = []

  await prisma.supplier.updateMany({ where: { id: { in: [w1.id, w2.id] } }, data: { isJobWorker: true } })
  // The floor's job work receipts need their number series.
  const jwr = await prisma.numberSeries.findFirst({ where: { docType: 'JWR' } })
  if (jwr && !(await prisma.numberSeries.findFirst({ where: { docType: 'JWB', companyId: jwr.companyId } }))) {
    await prisma.numberSeries.create({ data: { companyId: jwr.companyId, docType: 'JWB', prefix: 'JWB', separator: jwr.separator, financialYear: jwr.financialYear, lastNumber: 0, padding: 4, isActive: true } })
  }

  /** A colour of LD-SH-2605 of its own, with its finished item and an approved BOM: denim, buttons, thread. */
  const colourFor = async (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], label: string) => {
    const color = `JW ${label} ${stamp}`
    await tx.style.update({ where: { id: style.id }, data: { colors: { push: color } } })
    await tx.item.create({
      data: { code: `JW-FG-${label}-${stamp}`, name: `Test shirt ${color}`, type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 300, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId },
    })
    const comp = (componentItemId: string, qtyPerUnit: number, unitCost: number, sortOrder: number) => ({ componentItemId, qtyPerUnit, wastagePercent: 0, effectiveQty: qtyPerUnit, unitCost, totalCost: qtyPerUnit * unitCost, sortOrder })
    await tx.bOM.create({ data: { styleId: style.id, color, version: '1.0', status: 'APPROVED', approvedAt: new Date(), lines: { create: [comp(denim.id, 1.5, 100, 0), comp(button.id, 8, 1, 1), comp(thread.id, 0.1, 50, 2)] } } })
    return color
  }
  const lines = (color: string) => [{ styleId: style.id, color, sizes: [{ sizeId: s1.id, qty: 60 }, { sizeId: s2.id, qty: 40 }] }]
  /** New denim rolls with stickers in WH-FAB, oldest first in the order given: the loose denim the checks use is left alone. */
  let rollNo = 0
  // This set's rolls are the store's oldest, so oldest-first points at them, not at an earlier set's unsent rolls.
  const firstRoll = await prisma.stockPackage.findFirst({ where: { itemId: denim.id, warehouseId: fabStore.id, status: 'IN_STOCK' }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } })
  const before = Math.min(Date.now(), firstRoll?.createdAt.getTime() ?? Date.now()) - 60 * 60_000
  const rolls = async (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], qtys: number[]) => {
    const made = []
    for (const qty of qtys) {
      rollNo++
      await recordMovement(tx, { itemId: denim.id, warehouseId: fabStore.id, transactionType: 'OPENING', direction: 'IN', qty, unitRate: 100, referenceType: 'ZZTEST_OPENING', referenceId: `jw-demo-${stamp}-${rollNo}`, notes: 'Job work test roll' })
      made.push(
        await tx.stockPackage.create({
          data: { code: `PK-JW${stamp}-${rollNo}`, itemId: denim.id, warehouseId: fabStore.id, initialQty: qty, qty, sourceType: 'STOCK', brandId, createdAt: new Date(before - (100 - rollNo) * 60_000) },
          select: { id: true, code: true, qty: true },
        }),
      )
    }
    return made
  }
  /** Everything the order needs out to the job worker: requested, approved and sent, denim by its rolls. */
  const sendAll = async (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], moId: string, target: string, jobWorkerId: string, denimRolls: Array<{ id: string; qty: unknown }>) => {
    const plan = await out.jobWorkOutPlan(tx, moId, target)
    const asked = await out.requestJobWorkOut(tx, moId, { target, jobWorkerId }, user)
    if (asked.status === 'DRAFT') await out.approveJobWorkOutRequest(tx, asked.id, user)
    const key = (itemId: string) => plan.lines.find((l) => l.itemId === itemId)?.key
    const typed = [button.id, thread.id].filter((id) => key(id) && (plan.lines.find((l) => l.itemId === id)?.owed ?? 0) > 0)
    return out.sendJobWorkOut(
      tx,
      moId,
      out.sendJobWorkOutSchema.parse({
        target,
        jobWorkerId,
        eWayBillNo: EWAY,
        stickers: key(denim.id) ? denimRolls.map((r) => ({ packageId: r.id, lineId: key(denim.id)!, qty: Number(r.qty), fifoReason: 'Test scenario set-up' })) : [],
        lines: typed.map((id) => ({ lineId: key(id)!, warehouseId: trimStore.id, issueQty: plan.lines.find((l) => l.itemId === id)!.owed, unscannedReason: 'No sticker on this stock' })),
      }),
      user,
    )
  }
  const opts = { timeout: 600_000, maxWait: 30_000 }
  /** Released as the MO window releases it: on the floor, with a work card per colour for the floor's sheets. */
  const release = async (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], moId: string) => {
    await tx.manufacturingOrder.update({ where: { id: moId }, data: { status: 'RELEASED' } })
    await ensureJobCards(tx, moId)
  }

  // ── A: complete outsource, nothing sent yet ──
  await prisma.$transaction(async (tx) => {
    const color = await colourFor(tx, 'A')
    const mo = await createMo(tx, createMoSchema.parse({ brandId, purpose: 'STOCK', makeMode: 'COMPLETE_OUTSOURCE', outsourceJobWorkerId: w1.id, outsourceRate: 120, lines: lines(color) }), admin.id)
    await release(tx, mo.id)
    // Rolls for the denim, oldest first, a fifth over what the order needs: scan them in the send window.
    const made = await rolls(tx, [40, 50, 60, 70])
    report.push(`A  ${mo.moNumber}  Complete outsource to ${w1.name}, 100 pcs, nothing sent yet. Denim rolls in WH-FAB: ${made.map((r) => `${r.code} (${Number(r.qty)} m)`).join(', ')}.`)
  }, opts)

  // ── B: complete outsource, 95 of 100 back and passed, 5 still due ──
  await prisma.$transaction(async (tx) => {
    const color = await colourFor(tx, 'B')
    const mo = await createMo(tx, createMoSchema.parse({ brandId, purpose: 'STOCK', makeMode: 'COMPLETE_OUTSOURCE', outsourceJobWorkerId: w1.id, outsourceRate: 120, lines: lines(color) }), admin.id)
    await release(tx, mo.id)
    await applyRouting(tx, mo.id, routing.id)
    const sent = await sendAll(tx, mo.id, 'complete', w1.id, await rolls(tx, [75, 75]))
    const lineId = (await g.garmentsBackPlan(tx, mo.id)).rows[0].moLineId
    await g.receiveGarments(tx, mo.id, g.receiveGarmentsSchema.parse({ orderId: sent.id, theirChallanNo: `TC-B-${stamp}`, lines: [{ moLineId: lineId, sizeId: s1.id, receivedQty: 60 }, { moLineId: lineId, sizeId: s2.id, receivedQty: 35 }] }), admin.id)
    const qc = (await g.garmentsBackPlan(tx, mo.id)).toInspect[0].lines
    await g.inspectGarments(tx, mo.id, g.inspectGarmentsSchema.parse({ lines: qc.map((l) => ({ id: l.id, passedQty: l.received })) }), admin.id)
    report.push(`B  ${mo.moNumber}  Complete outsource to ${w1.name}: everything sent; 95 of 100 back and passed Incoming QC, 5 still due.`)
  }, opts)

  // ── C: washing outside on our floor ──
  await prisma.$transaction(async (tx) => {
    const color = await colourFor(tx, 'C')
    const mo = await createMo(tx, createMoSchema.parse({ brandId, purpose: 'STOCK', makeMode: 'COMPLETE_OUTSOURCE', outsourceJobWorkerId: w1.id, outsourceRate: 120, lines: lines(color) }), admin.id)
    await release(tx, mo.id)
    await applyRouting(tx, mo.id, routing.id)
    const steps = await tx.mOStep.findMany({ where: { moId: mo.id }, orderBy: { sequence: 'asc' }, select: { id: true, name: true, sequence: true } })
    const fqc = steps.find((s) => s.name === 'Final QC')!
    const pkg = steps.find((s) => s.name === 'Packing')!
    const sent = await sendAll(tx, mo.id, 'complete', w1.id, await rolls(tx, [150]))
    const lineId = (await g.garmentsBackPlan(tx, mo.id)).rows[0].moLineId
    await g.receiveGarments(tx, mo.id, g.receiveGarmentsSchema.parse({ orderId: sent.id, theirChallanNo: `TC-C-${stamp}`, lines: [{ moLineId: lineId, sizeId: s1.id, receivedQty: 60 }, { moLineId: lineId, sizeId: s2.id, receivedQty: 40 }] }), admin.id)
    const qc = (await g.garmentsBackPlan(tx, mo.id)).toInspect[0].lines
    const done = await g.inspectGarments(tx, mo.id, g.inspectGarmentsSchema.parse({ lines: qc.map((l) => ({ id: l.id, passedQty: l.received })) }), admin.id)
    const [b1, b2] = done.bundles
    // A wash at a second unit after Final QC, before Packing: outside, on our floor's route.
    await tx.mOStep.update({ where: { id: pkg.id }, data: { sequence: pkg.sequence + 20 } })
    const wash = await tx.mOStep.create({ data: { moId: mo.id, sequence: pkg.sequence + 10, operationId: washing.id, name: `${washing.name} (outside)`, kind: washing.kind, departmentId: washing.departmentId, execution: 'OUTSOURCED', jobWorkerId: w2.id } })
    await floor.recordWork(tx, mo.id, fqc.id, floor.workSchema.parse({ lines: [{ bundleId: b1.id, done: b1.qty }, { bundleId: b2.id, done: b2.qty }] }), admin.id)
    await confirmSticker(tx, { code: b1.code, moId: mo.id }, admin.id)
    await confirmSticker(tx, { code: b2.code, moId: mo.id }, admin.id)
    await floor.dispatch(tx, mo.id, floor.dispatchSchema.parse({ fromStepId: fqc.id, toStepId: wash.id, vendorId: w2.id, eWayBillNo: EWAY, lines: [{ bundleId: b1.id, qty: b1.qty }] }), admin.id)
    report.push(`C  ${mo.moNumber}  Washing outside at ${w2.name}: bundle ${b1.code} (${b1.qty} pcs) is with them; bundle ${b2.code} (${b2.qty} pcs) waits at Final QC to send on.`)
  }, opts)

  // ── D: cutting by a job worker, the denim sent ──
  await prisma.$transaction(async (tx) => {
    const color = await colourFor(tx, 'D')
    const mo = await createMo(
      tx,
      createMoSchema.parse({ brandId, purpose: 'STOCK', makeMode: 'SOME_OUTSIDE', outsideProcesses: [{ operationId: cutOp.id, jobWorkerId: w1.id, rate: 5 }], lines: lines(color) }),
      admin.id,
    )
    await release(tx, mo.id)
    await applyRouting(tx, mo.id, routing.id)
    const plan = await out.jobWorkOutPlan(tx, mo.id)
    await sendAll(tx, mo.id, plan.target!.key, w1.id, await rolls(tx, [80, 70]))
    report.push(`D  ${mo.moNumber}  Cutting by ${w1.name}: 150 m denim sent to them on Job Work Out; nothing laid or cut yet.`)
  }, opts)

  // ── E: cut by one job worker, stitched by another: the thread for the stitching still owed ──
  await prisma.$transaction(async (tx) => {
    const color = await colourFor(tx, 'E')
    const mo = await createMo(
      tx,
      createMoSchema.parse({
        brandId,
        purpose: 'STOCK',
        makeMode: 'SOME_OUTSIDE',
        outsideProcesses: [
          { operationId: cutOp.id, jobWorkerId: w1.id, rate: 5 },
          { operationId: stitchOp.id, jobWorkerId: w2.id, rate: 30 },
        ],
        lines: lines(color),
      }),
      admin.id,
    )
    await release(tx, mo.id)
    await applyRouting(tx, mo.id, routing.id)
    const steps = await tx.mOStep.findMany({ where: { moId: mo.id }, orderBy: { sequence: 'asc' }, select: { id: true, name: true, kind: true } })
    const cutStep = steps.find((s) => s.kind === 'CUTTING')!
    const cutQc = steps.find((s) => s.name === 'Cutting QC')!
    // The denim to the cutter on Job Work Out, laid and cut back: 100 pieces in two bundles.
    const sent = await sendAll(tx, mo.id, `op:${cutOp.id}`, w1.id, await rolls(tx, [150]))
    const moLineId = (await tx.mOLine.findFirstOrThrow({ where: { moId: mo.id }, select: { id: true } })).id
    const planned = [{ sizeId: s1.id, qty: 60 }, { sizeId: s2.id, qty: 40 }]
    const lay = await cutting.issueToCutter(tx, mo.id, cutting.cutterIssueSchema.parse({ moLineId, cutterName: w1.name, fabricItemId: denim.id, jobWorkOrderId: sent.id, planned }), admin.id, { mayApprove: true })
    await cutting.createCutting(tx, mo.id, cutting.cuttingSchema.parse({ fabricItemId: denim.id, fabricUsed: 150, wastage: 0, bundleSize: 60, sizes: planned }), admin.id, { mayApprove: true, issueId: lay.id })
    const bundles = await tx.productionBundle.findMany({ where: { moId: mo.id }, orderBy: { code: 'asc' }, select: { id: true, code: true, qty: true } })
    for (const b of bundles) await confirmSticker(tx, { code: b.code, moId: mo.id }, admin.id)
    // Through Cutting QC on our floor: it now waits there to go to the stitcher.
    const { transfer } = await floor.dispatch(tx, mo.id, floor.dispatchSchema.parse({ fromStepId: cutStep.id, toStepId: cutQc.id, lines: bundles.map((b) => ({ bundleId: b.id, qty: b.qty })) }), admin.id)
    if (transfer.status !== 'RECEIVED') {
      const tl = await tx.processTransferLine.findMany({ where: { transferId: transfer.id } })
      await floor.receive(tx, transfer.id, floor.receiveSchema.parse({ lines: tl.map((l) => ({ lineId: l.id, qty: l.dispatchedQty })) }), admin.id, { mayApprove: true })
    }
    await floor.recordWork(tx, mo.id, cutQc.id, floor.workSchema.parse({ lines: bundles.map((b) => ({ bundleId: b.id, done: b.qty })) }), admin.id)
    report.push(`E  ${mo.moNumber}  Cut by ${w1.name}, stitched by ${w2.name}: ${bundles.length} bundles (${bundles.reduce((t, b) => t + b.qty, 0)} pcs) wait at Cutting QC to send to Stitching (outside); no thread given to ${w2.name} yet.`)
  }, opts)

  // ── F: Mixed material: the customer's own denim, our buttons and thread; complete outsource, nothing sent yet ──
  const customer = await prisma.customer.findFirstOrThrow({ where: { isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true } })
  const theirDenim = await prisma.$transaction(async (tx) => {
    const color = await colourFor(tx, 'F')
    const mo = await createMo(
      tx,
      createMoSchema.parse({ purpose: 'CUSTOMER', customerId: customer.id, brandId, materialSource: 'MIXED', makeMode: 'COMPLETE_OUTSOURCE', outsourceJobWorkerId: w1.id, outsourceRate: 120, lines: lines(color) }),
      admin.id,
    )
    await release(tx, mo.id)
    // Their denim as it comes in on Job Work In: received, and approved into stock as theirs, two rolls.
    const grn = await createCustomerGrn(
      tx,
      createCustomerGrnSchema.parse({ customerId: customer.id, warehouseId: fabStore.id, challanNumber: `TC-F-${stamp}`, lines: [{ itemId: denim.id, challanQty: 150, receivedQty: 150, rolls: [{ meters: 80 }, { meters: 70 }] }] }),
      admin.id,
      'POSTED',
    )
    return { mo, grn }
  }, opts)
  await autoStickers({ sourceType: 'CUSTOMER_GRN', sourceId: theirDenim.grn.id }, admin.id)
  const theirRolls = await prisma.stockPackage.findMany({ where: { sourceType: 'CUSTOMER_GRN', sourceId: theirDenim.grn.id, status: 'IN_STOCK' }, orderBy: { code: 'asc' }, select: { code: true, qty: true } })
  const theirs = customer.name.endsWith('s') ? `${customer.name}'` : `${customer.name}'s`
  report.push(
    `F  ${theirDenim.mo.moNumber}  Mixed material for ${customer.name}, complete outsource to ${w1.name}, nothing sent yet: the denim is ${theirs} (receipt ${theirDenim.grn.grnNumber}, no value per metre on it${theirRolls.length ? `; rolls ${theirRolls.map((r) => `${r.code} (${Number(r.qty)} m)`).join(', ')}` : ''}), the buttons and thread ours.`,
  )

  // ── G: Delivery challans in lots: one order, two challans, some back ──
  await prisma.$transaction(async (tx) => {
    const color = await colourFor(tx, 'G')
    const mo = await createMo(tx, createMoSchema.parse({ brandId, purpose: 'STOCK', makeMode: 'COMPLETE_OUTSOURCE', outsourceJobWorkerId: w2.id, outsourceRate: 120, lines: lines(color) }), admin.id)
    await release(tx, mo.id)
    await applyRouting(tx, mo.id, routing.id)
    const [r1, r2] = await rolls(tx, [80, 70])
    const plan = await out.jobWorkOutPlan(tx, mo.id, 'complete')
    const asked = await out.requestJobWorkOut(tx, mo.id, { target: 'complete', jobWorkerId: w2.id }, user)
    if (asked.status === 'DRAFT') await out.approveJobWorkOutRequest(tx, asked.id, user)
    const lineOf = (itemId: string) => plan.lines.find((l) => l.itemId === itemId)!
    const send = (stickers: unknown[], typed: string[], vehicleNo: string) =>
      out.sendJobWorkOut(
        tx,
        mo.id,
        out.sendJobWorkOutSchema.parse({
          target: 'complete',
          jobWorkerId: w2.id,
          eWayBillNo: EWAY,
          vehicleNo,
          transporter: 'Test Roadways',
          stickers,
          lines: typed.map((id) => ({ lineId: lineOf(id).key, warehouseId: trimStore.id, issueQty: lineOf(id).owed, unscannedReason: 'No sticker on this stock' })),
        }),
        user,
      )
    // Lot 1: one roll scanned, the buttons typed. Lot 2: the other roll picked by hand, with why, and the thread.
    // Each store the goods leave gives its own challan: the denim from WH-FAB, the trims from WH-TRIM.
    const numbers = async () => (await tx.jobWorkChallan.findMany({ where: { order: { moId: mo.id } }, orderBy: { createdAt: 'asc' }, select: { challanNumber: true } })).map((c) => c.challanNumber)
    const sent = await send([{ packageId: r1.id, lineId: lineOf(denim.id).key, qty: 80, fifoReason: 'Test scenario set-up' }], [button.id], 'MH04AB1234')
    const lot1 = await numbers()
    await send([{ packageId: r2.id, lineId: lineOf(denim.id).key, qty: 70, fifoReason: 'Test scenario set-up', unscanned: true, unscannedReason: 'Scanner not working' }], [thread.id], 'MH04CD5678')
    const lot2 = (await numbers()).filter((n) => !lot1.includes(n))
    const lineId = (await g.garmentsBackPlan(tx, mo.id)).rows[0].moLineId
    await g.receiveGarments(tx, mo.id, g.receiveGarmentsSchema.parse({ orderId: sent.id, theirChallanNo: `TC-G-${stamp}`, lines: [{ moLineId: lineId, sizeId: s1.id, receivedQty: 40 }] }), admin.id)
    // Passed at Incoming QC: the material in them is settled off the challans, so they read partly received.
    const qcG = (await g.garmentsBackPlan(tx, mo.id)).toInspect[0].lines
    await g.inspectGarments(tx, mo.id, g.inspectGarmentsSchema.parse({ lines: qcG.map((l) => ({ id: l.id, passedQty: l.received })) }), admin.id)
    // Trims back on their own challans: 4 of the 10 thread unused (partly back); the 800 buttons 792 back, 8 wasted (short).
    const trims = await tx.jobWorkChallan.findMany({ where: { order: { moId: mo.id }, fromWarehouseId: trimStore.id }, select: { id: true, lines: { select: { id: true, itemId: true, qty: true } } } })
    for (const c of trims) {
      const l = c.lines[0]
      const isThread = l.itemId === thread.id
      const back = isThread ? { consumedQty: 4, receivedQty: 4 } : { consumedQty: Number(l.qty), receivedQty: Number(l.qty) - 8, wastedQty: 8 }
      await createJobWorkReturn(
        tx,
        createJobWorkReturnSchema.parse({ challanId: c.id, theirChallanNo: `TC-G${isThread ? 3 : 2}-${stamp}`, lines: [{ challanLineId: l.id, itemId: l.itemId, warehouseId: trimStore.id, ...back }] }),
        admin.id,
      )
    }
    report.push(
      `G  ${mo.moNumber}  Sent to ${w2.name} in two lots, a challan per store it left: lot 1 ${lot1.join(' + ')} (denim roll ${r1.code} scanned; the buttons), lot 2 ${lot2.join(' + ')} (denim roll ${r2.code} picked by hand, "Scanner not working"; the thread). 40 of 100 pcs back and passed QC; 4 of 10 thread back unused (Partially received); buttons 792 back, 8 wasted (Short received).`,
    )
  }, opts)

  // ── H: our own poplin on roll stickers in WH-FAB, for Send out on its own ──
  const poplinRolls = await prisma.$transaction(async (tx) => {
    const made = []
    for (const [n, qty] of [30, 35, 40].entries()) {
      await recordMovement(tx, { itemId: poplin.id, warehouseId: fabStore.id, transactionType: 'OPENING', direction: 'IN', qty, unitRate: 85, referenceType: 'ZZTEST_OPENING', referenceId: `jw-demo-${stamp}-pop-${n + 1}`, notes: 'Job work test roll' })
      made.push(await tx.stockPackage.create({ data: { code: `PK-JP${stamp}-${n + 1}`, itemId: poplin.id, warehouseId: fabStore.id, initialQty: qty, qty, sourceType: 'STOCK', createdAt: new Date(Date.now() - (3 - n) * 60_000) }, select: { code: true, qty: true } }))
    }
    return made
  }, opts)
  report.push(`H  Rolls of our own Cotton Poplin 40s in WH-FAB for Job Work Out → Send out: ${poplinRolls.map((r) => `${r.code} (${Number(r.qty)} m)`).join(', ')}.`)

  console.log(`\nJob work test orders made (set ${stamp}):\n${report.map((r) => `  ${r}`).join('\n')}\n`)
  await prisma.$disconnect()
}

main().catch(async (e) => {
  console.error('Stopped:', e)
  process.exitCode = 1
})
