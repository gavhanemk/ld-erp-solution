/**
 * Job work Part 3 — an order's Job Work Out (31 Dec 2026, the owner; docs/superpowers/specs/
 * 2026-12-30-job-work-from-orders-design.md): the materials of an outside process, or of a complete outsource, go to
 * the job worker on the existing Job Work Out challan, never on a requisition.
 *
 *   npx tsx tools/check-mo-job-work-out.ts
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
/** The demo's job workers are in another state, so every challan to them carries an e-way bill (made up here). */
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
  const { createMo, createMoSchema, raiseRequisitions } = await import('../apps/api/src/routes/production.routes')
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
  const { createJobWorkChallan } = await import('../apps/api/src/routes/inventory.routes')
  const { createJobWorkChallanSchema } = await import('../apps/api/src/schemas/inventory.schemas')
  const { createOrder, createJobWorkOrderSchema } = await import('../apps/api/src/services/jobWork/order.service')

  const style = await prisma.style.findUniqueOrThrow({ where: { code: 'LD-SH-2605' }, include: { sizeGroup: { include: { sizes: true } } } })
  const routing = await prisma.routing.findFirstOrThrow({ where: { code: 'RT-SH-WASH' }, select: { id: true } })
  const fgTemplate = await prisma.item.findUniqueOrThrow({ where: { code: 'FG-SHRT-001' } })
  const item = (code: string) => prisma.item.findUniqueOrThrow({ where: { code }, select: { id: true, name: true, categoryId: true } })
  const [denim, button, thread, polybag] = await Promise.all([item('FAB-DEN-001'), item('BTN-PLY-001'), item('THR-PC-001'), item('PKG-POLY-001')])
  const kaj = await prisma.operation.findFirstOrThrow({ where: { code: 'OP-KAJ' }, select: { id: true } })
  const admin = await prisma.user.findFirstOrThrow({ where: { email: 'admin@ldcottonmills.com' }, select: { id: true, email: true, name: true, roleId: true, role: { select: { name: true } } } })
  // The seed admin, as the sign-in reads them: Super Admin, every screen.
  const user = { id: admin.id, email: admin.email, name: admin.name, roleId: admin.roleId, role: admin.role?.name ?? 'Super Admin', superAdmin: true, permissions: [] }
  // Two of the demo's suppliers with their state set (the e-way bill reads it), not one added by hand while testing.
  const [w1, w2] = await prisma.supplier.findMany({ where: { isActive: true, state: { not: null } }, orderBy: { code: 'asc' }, take: 2, select: { id: true, name: true } })
  const fabricStore = await prisma.warehouse.findUniqueOrThrow({ where: { code: 'WH-FAB' }, select: { id: true } })
  const trimStore = await prisma.warehouse.findUniqueOrThrow({ where: { code: 'WH-TRIM' }, select: { id: true } })
  const size = style.sizeGroup?.sizes.sort((a, b) => a.sequence - b.sequence)[0]
  const stamp = Date.now().toString(36).toUpperCase()
  const brand = await prisma.brand.findFirstOrThrow({ where: { isActive: true, type: 'LD_COTTON_MILLS' }, select: { id: true } })

  try {
    await prisma.$transaction(
      async (tx) => {
        await tx.supplier.updateMany({ where: { id: { in: [w1.id, w2.id] } }, data: { isJobWorker: true } })
        // Denim goes roll by roll; buttons by quantity.
        await tx.itemCategory.update({ where: { id: denim.categoryId! }, data: { trackPackages: true, issueMode: 'SCAN' } })
        await tx.itemCategory.update({ where: { id: button.categoryId! }, data: { issueMode: 'QUANTITY' } })
        // A colour of its own: denim for cutting, buttons for kaj button, thread for stitching, a poly bag for packing.
        const color = `ZZ Out ${stamp}`
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: color } } })
        await tx.item.create({
          data: { code: `ZZ-FG-${stamp}`, name: `Test ${color}`, type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 300, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId },
        })
        const comp = (componentItemId: string, qtyPerUnit: number, sortOrder: number) => ({ componentItemId, qtyPerUnit, wastagePercent: 0, effectiveQty: qtyPerUnit, unitCost: 1, sortOrder })
        await tx.bOM.create({
          data: {
            styleId: style.id,
            color,
            version: '1.0',
            status: 'APPROVED',
            approvedAt: new Date(),
            lines: { create: [comp(denim.id, 1.5, 0), comp(button.id, 8, 1), comp(thread.id, 0.1, 2), comp(polybag.id, 1, 3)] },
            costLines: { create: [{ kind: 'JOB_WORK', name: 'Kaj Button', value: 4, amount: 4, operationId: kaj.id, supplierId: w2.id }] as never },
          },
        })
        const line = { styleId: style.id, color, ...(size ? { sizes: [{ sizeId: size.id, qty: 100 }] } : { qty: 100 }) }
        const base = { brandId: style.brandId ?? brand.id, purpose: 'STOCK' as const }
        const release = (id: string) => tx.manufacturingOrder.update({ where: { id }, data: { status: 'RELEASED' } })

        // ── Some processes outside: Kaj Button to w2 at ₹4 ──
        const moA = await createMo(tx, createMoSchema.parse({ ...base, makeMode: 'SOME_OUTSIDE', outsideProcesses: [{ operationId: kaj.id, jobWorkerId: w2.id, rate: 4 }], lines: [line] }), admin.id)
        await applyRouting(tx, moA.id, routing.id)
        const tA = await out.jobWorkOutTargets(tx, moA.id)
        check('some processes outside: one thing goes out, Kaj Button', tA.targets.length === 1 && tA.targets[0].key === `op:${kaj.id}` && tA.targets[0].process === 'Kaj Button', tA.targets)
        check('…to the job worker and rate the order names', tA.targets[0]?.jobWorker?.id === w2.id && tA.targets[0]?.rate === 4, tA.targets[0])
        const pA = await out.jobWorkOutPlan(tx, moA.id)
        check('…and it sends only the buttons, 8 a piece for 100 pieces', pA.lines.length === 1 && pA.lines[0].itemId === button.id && pA.lines[0].required === 800 && pA.lines[0].owed === 800, pA.lines)
        check('…buttons have no stickers here: typed by quantity', pA.view!.data.stickers.bySticker.length === 0, pA.view?.data.stickers)
        check('…with the store’s free stock offered', pA.view!.data.stock.some((s) => s.warehouseId === trimStore.id && s.qty > 800), pA.view?.data.stock)
        const offA = await out.outsideMaterials(tx, moA.id)
        check('the buttons stay off its requisitions; denim, thread and the poly bag do not', offA.size === 1 && [...offA.values()][0].process === 'Kaj Button', [...offA.keys()])

        await release(moA.id)
        let refused = ''
        await raiseRequisitions(tx, moA.id, { lines: [{ itemId: button.id, warehouseId: trimStore.id, qty: 800 }] }, admin.id).catch((e) => (refused = codeOf(e)))
        check('a requisition for the buttons is refused: they go on the Job Work Out', refused === 'GOES_ON_JOB_WORK', refused)
        refused = ''
        const stitchOp = (await tx.mOStep.findFirstOrThrow({ where: { moId: moA.id, operation: { kind: 'STITCHING' } }, select: { operationId: true } })).operationId
        await raiseRequisitions(tx, moA.id, { lines: [{ itemId: thread.id, processId: stitchOp, warehouseId: trimStore.id, qty: 10 }] }, admin.id).catch((e) => (refused = codeOf(e)))
        check('…the thread, made here, is asked for on a requisition as before', refused === '', refused)

        refused = ''
        const lineA = pA.lines[0].key
        await sendOut(tx, moA.id, out.sendJobWorkOutSchema.parse({ target: pA.target!.key, jobWorkerId: w2.id, lines: [{ lineId: lineA, warehouseId: trimStore.id, issueQty: 900 }] }), user).catch((e) => (refused = codeOf(e)))
        check('sending more than the order needs is refused', refused === 'MORE_THAN_NEEDED', refused)
        refused = ''
        await sendOut(tx, moA.id, out.sendJobWorkOutSchema.parse({ target: pA.target!.key, jobWorkerId: w2.id, lines: [] }), user).catch((e) => (refused = codeOf(e)))
        check('…and sending nothing', refused === 'NOTHING_TO_SEND', refused)

        // Buttons are kept on stickers (packets), and this stock has none: it goes only with a reason (31 Dec 2026, the owner).
        refused = ''
        await sendOut(tx, moA.id, out.sendJobWorkOutSchema.parse({ target: pA.target!.key, jobWorkerId: w2.id, eWayBillNo: EWAY, lines: [{ lineId: lineA, warehouseId: trimStore.id, issueQty: 500 }] }), user).catch((e) => (refused = codeOf(e)))
        check('buttons with no sticker, sent with no reason, are refused', refused === 'NO_SCAN_REASON', refused)
        const sentA = await sendOut(tx, moA.id, out.sendJobWorkOutSchema.parse({ target: pA.target!.key, jobWorkerId: w2.id, eWayBillNo: EWAY, lines: [{ lineId: lineA, warehouseId: trimStore.id, issueQty: 500, unscannedReason: 'No sticker on this packet' }] }), user)
        check('500 buttons sent: one challan from the trims store', sentA.challans.length === 1 && sentA.challans[0].lines === 1, sentA.challans)
        const orderA = await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: sentA.id }, select: { moId: true, vendorId: true, operationId: true, moScope: true, mode: true, inspectionRequired: true, lossNormPct: true, rate: true, rateBasis: true, plannedQty: true, status: true, source: true } })
        check('…on a job work order for this order, Kaj Button, w2', orderA.moId === moA.id && orderA.vendorId === w2.id && orderA.operationId === kaj.id && orderA.moScope === 'PROCESS', orderA)
        check('…at the order’s ₹4 a piece for its 100 pieces', Number(orderA.rate) === 4 && orderA.rateBasis === 'PER_PIECE' && Number(orderA.plannedQty) === 100, orderA)
        check('…every receipt held for QC, no loss norm on top of the BOM', orderA.inspectionRequired && Number(orderA.lossNormPct ?? 0) === 0 && orderA.mode === 'SAME_ITEM', orderA)
        const chA = await tx.jobWorkChallan.findUniqueOrThrow({ where: { id: sentA.challans[0].id }, select: { status: true, moId: true, toWarehouse: { select: { kind: true } }, lines: { select: { qty: true, itemId: true } } } })
        check('…the challan is sent, for this order, to the job worker’s own store', chA.status === 'SENT' && chA.moId === moA.id && chA.toWarehouse.kind === 'JOB_WORK' && Number(chA.lines[0].qty) === 500, chA)
        const noteA = (await tx.jobWorkChallan.findUniqueOrThrow({ where: { id: sentA.challans[0].id }, select: { notes: true } })).notes ?? ''
        check('…its note says they went without a sticker, and why', /Sent without scanning: 500 .*with no sticker \(No sticker on this packet\)/.test(noteA), noteA)
        const pA2 = await out.jobWorkOutPlan(tx, moA.id)
        check('the window now reads 500 sent, 300 still to send', pA2.lines[0].sent === 500 && pA2.lines[0].owed === 300, pA2.lines)
        check('the floor counts the order’s materials as gone out', await out.jobWorkOutSent(tx, moA.id))
        const sentA2 = await sendOut(tx, moA.id, out.sendJobWorkOutSchema.parse({ target: pA.target!.key, jobWorkerId: w2.id, eWayBillNo: EWAY, lines: [{ lineId: lineA, warehouseId: trimStore.id, issueQty: 300, unscannedReason: 'No sticker on this packet' }] }), user)
        check('the rest goes on the same job work order', sentA2.id === sentA.id && (await tx.jobWorkOrder.count({ where: { moId: moA.id } })) === 1, { a: sentA.id, b: sentA2.id })
        refused = ''
        await sendOut(tx, moA.id, out.sendJobWorkOutSchema.parse({ target: pA.target!.key, jobWorkerId: w2.id, lines: [{ lineId: lineA, warehouseId: trimStore.id, issueQty: 1 }] }), user).catch((e) => (refused = codeOf(e)))
        check('…and once all of it has gone, nothing more goes', refused === 'MORE_THAN_NEEDED', refused)

        // ── Complete outsource to w1 at ₹120, stages not loaded yet ──
        const moB = await createMo(tx, createMoSchema.parse({ ...base, makeMode: 'COMPLETE_OUTSOURCE', outsourceJobWorkerId: w1.id, outsourceRate: 120, lines: [line] }), admin.id)
        const pB0 = await out.jobWorkOutPlan(tx, moB.id)
        check('complete outsource: one thing goes out, the whole making', pB0.targets.length === 1 && pB0.target?.key === 'complete' && pB0.target.complete, pB0.targets)
        const stitching = await tx.operation.findUniqueOrThrow({ where: { id: pB0.target!.operationId }, select: { kind: true } })
        check('…its order is for stitching, the main work', stitching.kind === 'STITCHING', stitching)
        const itemsB = new Set(pB0.lines.map((l) => l.itemId))
        check('…it sends denim, buttons and thread, not the poly bag packed here', itemsB.size === 3 && itemsB.has(denim.id) && itemsB.has(button.id) && itemsB.has(thread.id) && !itemsB.has(polybag.id), pB0.lines)
        refused = ''
        await sendOut(tx, moB.id, out.sendJobWorkOutSchema.parse({ target: 'complete', jobWorkerId: w1.id, lines: [{ lineId: pB0.lines.find((l) => l.itemId === thread.id)!.key, warehouseId: trimStore.id, issueQty: 1 }] }), user).catch((e) => (refused = codeOf(e)))
        check('a draft order sends nothing', refused === 'NOT_RELEASED', refused)
        await release(moB.id)

        // Two denim rolls in the fabric godown, an older and a newer one, and a sticker of buttons.
        const roll = (code: string, itemId: string, warehouseId: string, qty: number, daysAgo: number) =>
          tx.stockPackage.create({ data: { code, itemId, warehouseId, initialQty: qty, qty, sourceType: 'STOCK', brandId: base.brandId, createdAt: new Date(Date.now() - daysAgo * 86_400_000) } })
        // Rolls already in the store (the demo seed leaves some unsent) are made the newest, in this rolled-back run
        // only, so first-in-first-out reads this check's own older and newer rolls as it means them.
        await tx.stockPackage.updateMany({ where: { itemId: denim.id, warehouseId: fabricStore.id, status: 'IN_STOCK' }, data: { createdAt: new Date() } })
        const n = Date.now()
        const older = await roll(`PK-${n}1`, denim.id, fabricStore.id, 60, 10)
        const newer = await roll(`PK-${n}2`, denim.id, fabricStore.id, 120, 1)
        const btnRoll = await roll(`PK-${n}3`, button.id, trimStore.id, 200, 5)
        const bagRoll = await roll(`PK-${n}4`, polybag.id, trimStore.id, 50, 5)
        // Older still: a roll already on another challan, waiting for approval, and a roll another brand holds.
        // Neither is this order's to take, so first-in-first-out does not make it wait for them.
        const heldRoll = await roll(`PK-${n}5`, denim.id, fabricStore.id, 30, 20)
        const jwStore = await tx.warehouse.findFirstOrThrow({ where: { kind: 'JOB_WORK', isActive: true }, select: { id: true } })
        await tx.jobWorkChallan.create({
          data: {
            challanNumber: `ZZ-HOLD-${stamp}`,
            jobWorkerId: w1.id,
            process: 'Held for approval',
            fromWarehouseId: fabricStore.id,
            toWarehouseId: jwStore.id,
            status: 'PENDING_APPROVAL',
            lines: { create: [{ itemId: denim.id, qty: 30, rolls: { create: [{ packageId: heldRoll.id, barcode: heldRoll.code, qty: 30 }] } }] },
          },
        })
        const otherBrand = await tx.brand.findFirstOrThrow({ where: { isActive: true, id: { not: base.brandId } }, select: { id: true } })
        const theirRoll = await tx.stockPackage.create({
          data: { code: `PK-${n}6`, itemId: denim.id, warehouseId: fabricStore.id, initialQty: 40, qty: 40, sourceType: 'STOCK', brandId: otherBrand.id, createdAt: new Date(Date.now() - 15 * 86_400_000) },
        })
        const pB = await out.jobWorkOutPlan(tx, moB.id)
        const dLine = pB.lines.find((l) => l.itemId === denim.id)!
        const bLine = pB.lines.find((l) => l.itemId === button.id)!
        check('denim goes by its stickers; buttons by quantity, from their stickers', pB.view!.data.stickers.bySticker.includes(dLine.key) && pB.view!.data.stickers.byQuantity.includes(bLine.key), pB.view?.data.stickers)
        const linesIn = pB.lines.map((l) => ({ id: l.key, itemId: l.itemId, ownership: l.ownership, ownerCustomerId: l.ownerCustomerId, owed: l.owed }))

        const scan = (code: string, picked: Array<{ packageId: string; lineId: string; qty: number }> = [], fifoReason?: string) =>
          out.checkSendSticker(moB.id, { code, picked, fifoReason, lines: linesIn }, user, tx)
        const sNewer = await scan(newer.code)
        check('scanning the newer roll first asks for the older one', !sNewer.ok && sNewer.problem?.code === 'FIFO_OLDER', sNewer)
        const sOlder = await scan(older.code)
        check('the older roll goes: all 60 of it (an older one on another challan, or another brand’s, is not asked for)', sOlder.ok && sOlder.qty === 60 && sOlder.lineId === dLine.key, sOlder)
        const sHeld = await scan(heldRoll.code)
        check('the roll on another challan cannot go on this one too', !sHeld.ok && sHeld.problem?.code === 'ROLL_ON_CHALLAN', sHeld)
        const sTheirs = await scan(theirRoll.code)
        check('another brand’s roll is not this order’s to send', !sTheirs.ok && sTheirs.problem?.code === 'OTHER_BRANDS_STOCK', sTheirs)
        const sTwice = await scan(older.code, [{ packageId: older.id, lineId: dLine.key, qty: 60 }])
        check('the same roll twice is refused', !sTwice.ok && sTwice.problem?.code === 'SAME_STICKER_TWICE', sTwice)
        const sNext = await scan(newer.code, [{ packageId: older.id, lineId: dLine.key, qty: 60 }])
        check('…with the older on the list, the newer goes for what is still to send (150 − 60 = 90)', sNext.ok && sNext.qty === 90, sNext)
        const sBag = await scan(bagRoll.code)
        check('a poly bag (packed here) is not on this challan', !sBag.ok && sBag.problem?.code === 'NOT_ON_CHALLAN', sBag)
        const sNone = await scan('PK-0000000')
        check('a code with no sticker says so', !sNone.ok && sNone.problem?.code === 'NOT_FOUND', sNone)
        const many = await out.checkSendStickersInOrder(moB.id, { lineId: dLine.key, qty: 150, candidates: [heldRoll.id, older.id, newer.id], picked: [], lines: linesIn }, user, tx)
        check('“pick for me”: the roll on another challan passed over, then oldest first, 60 then 90', many.length === 2 && many.every((c) => c.ok) && many[0].packageId === older.id && many[0].qty === 60 && many[1].qty === 90, many)

        refused = ''
        await sendOut(tx, moB.id, out.sendJobWorkOutSchema.parse({ target: 'complete', jobWorkerId: w1.id, lines: [{ lineId: dLine.key, warehouseId: fabricStore.id, issueQty: 150 }] }), user).catch((e) => (refused = codeOf(e)))
        check('denim typed by quantity is refused: scan its rolls', refused === 'SCAN_STICKERS', refused)

        const bodyB = {
          target: 'complete',
          jobWorkerId: w1.id,
          stickers: [
            { packageId: older.id, lineId: dLine.key, qty: 60 },
            { packageId: newer.id, lineId: dLine.key, qty: 90 },
          ],
          lines: [{ lineId: bLine.key, warehouseId: trimStore.id, issueQty: 300, unscannedReason: 'Loose buttons, no packet' }],
        }
        // A typed quantity takes only stock with no sticker, never a sticker by itself: the button packet is scanned (31 Dec 2026, the owner).
        const pvTyped = await out.previewJobWorkOut(moB.id, out.sendJobWorkOutSchema.parse(bodyB), user, tx)
        const pvTrim = pvTyped.challans.find((c) => c.warehouseId === trimStore.id)
        check('300 buttons typed take no sticker: the packet stays until it is scanned', pvTrim?.lines.length === 1 && pvTrim.lines[0].qty === 300 && pvTrim.lines[0].stickers === 0, pvTrim?.lines)
        bodyB.stickers.push({ packageId: btnRoll.id, lineId: bLine.key, qty: 200 })
        bodyB.lines = [{ lineId: bLine.key, warehouseId: trimStore.id, issueQty: 100, unscannedReason: 'Loose buttons, no packet' }]
        const pv = await out.previewJobWorkOut(moB.id, out.sendJobWorkOutSchema.parse(bodyB), user, tx)
        const pvFab = pv.challans.find((c) => c.warehouseId === fabricStore.id)
        check('Check challan: two challans shown, one a store, on the approved request', pv.challans.length === 2 && !!pvFab && !pv.order.isNew && !!pv.order.number, pv)
        check('…the denim on two stickers, 150 in all', pvFab?.lines.length === 1 && pvFab.lines[0].qty === 150 && pvFab.lines[0].stickers === 2, pvFab?.lines)
        check('…each says whether its e-way bill is needed (within the state, under ₹1 lakh: not)', pv.challans.every((c) => !c.eWay.required && /within the state/.test(c.eWay.reason) && !c.eWay.typed), pv.challans.map((c) => c.eWay))
        check('…and nothing was saved', (await tx.jobWorkChallan.count({ where: { moId: moB.id } })) === 0 && (await tx.stockPackage.findUniqueOrThrow({ where: { id: older.id }, select: { warehouseId: true } })).warehouseId === fabricStore.id)
        const sentB = await sendOut(
          tx,
          moB.id,
          out.sendJobWorkOutSchema.parse({
            target: 'complete',
            jobWorkerId: w1.id,
            stickers: [
              { packageId: older.id, lineId: dLine.key, qty: 60 },
              { packageId: newer.id, lineId: dLine.key, qty: 90 },
              { packageId: btnRoll.id, lineId: bLine.key, qty: 200 },
            ],
            lines: [{ lineId: bLine.key, warehouseId: trimStore.id, issueQty: 100, unscannedReason: 'Loose buttons, no packet' }],
            vehicleNo: 'MH04AB1234',
            eWayBillNo: EWAY,
          }),
          user,
        )
        check('complete outsource sent: one challan per store (fabric godown, trims store), the send’s own first-in-first-out agreeing', sentB.challans.length === 2, sentB.challans)
        const orderB = await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: sentB.id }, select: { moScope: true, vendorId: true, rate: true, rateBasis: true } })
        check('…on a complete outsource order to w1 at ₹120 a piece', orderB.moScope === 'COMPLETE' && orderB.vendorId === w1.id && Number(orderB.rate) === 120 && orderB.rateBasis === 'PER_PIECE', orderB)
        const rolls = await tx.jobWorkChallanRoll.findMany({ where: { line: { challanId: { in: sentB.challans.map((c) => c.id) } } }, select: { packageId: true, qty: true } })
        const rollQty = (id: string) => rolls.filter((r) => r.packageId === id).reduce((t, r) => t + Number(r.qty), 0)
        const piece = await tx.stockPackage.findFirst({ where: { parentId: newer.id }, select: { id: true, qty: true, warehouse: { select: { kind: true } } } })
        const newerNow = await tx.stockPackage.findUniqueOrThrow({ where: { id: newer.id }, select: { qty: true, warehouseId: true } })
        check('…the older roll whole (60), and 90 of the newer as a cut piece with its own sticker', rollQty(older.id) === 60 && !!piece && rollQty(piece.id) === 90 && piece.warehouse.kind === 'JOB_WORK', { rolls, piece })
        check('…the newer roll keeps its other 30 in the fabric godown', Number(newerNow.qty) === 30 && newerNow.warehouseId === fabricStore.id, newerNow)
        check('…the scanned button packet (200) on its challan, the other 100 with no sticker', rollQty(btnRoll.id) === 200, rolls)
        const olderNow = await tx.stockPackage.findUniqueOrThrow({ where: { id: older.id }, select: { warehouse: { select: { kind: true } } } })
        check('the whole roll moved to the job worker’s store with its sticker', olderNow.warehouse.kind === 'JOB_WORK', olderNow)
        const again = await out.checkSendSticker(moB.id, { code: older.code, picked: [], lines: linesIn }, user, tx)
        check('scanned again, it is at the job worker’s, not in our store', !again.ok && ['NOT_IN_OUR_STORE', 'NOTHING_OWED'].includes(again.problem?.code ?? ''), again)
        const offB = await out.outsideMaterials(tx, moB.id)
        check('the complete outsource keeps denim, buttons and thread off its requisitions', offB.size === 3, [...offB.keys()])

        // ── Asked for, and sent from the hub, while Kaj Button was still done here; then it went outside ──
        const moE = await createMo(tx, createMoSchema.parse({ ...base, makeMode: 'IN_HOUSE', lines: [line] }), admin.id)
        await applyRouting(tx, moE.id, routing.id)
        await release(moE.id)
        await raiseRequisitions(tx, moE.id, { lines: [{ itemId: button.id, processId: kaj.id, warehouseId: trimStore.id, qty: 300 }] }, admin.id)
        const hub = await createOrder(tx, createJobWorkOrderSchema.parse({ jobWorkerId: w2.id, operationId: kaj.id, moId: moE.id, mode: 'SAME_ITEM', release: true, lines: [{ inputItemId: button.id, plannedQty: 100 }] }), admin.id)
        await createJobWorkChallan(tx, createJobWorkChallanSchema.parse({ jobWorkerId: w2.id, orderId: hub.id, fromWarehouseId: trimStore.id, moId: moE.id, eWayBillNo: EWAY, lines: [{ itemId: button.id, qty: 100 }] }), admin.id, user)
        await tx.mOStep.updateMany({ where: { moId: moE.id, operationId: kaj.id }, data: { execution: 'OUTSOURCED', jobWorkerId: w2.id } })
        await tx.manufacturingOrder.update({ where: { id: moE.id }, data: { makeMode: 'SOME_OUTSIDE' } })
        const pE = await out.jobWorkOutPlan(tx, moE.id)
        const eLine = pE.lines.find((l) => l.itemId === button.id)
        check('the hub’s 100 count as sent, the requisition’s 300 as asked: 400 still to send of 800', !!eLine && eLine.sent === 100 && eLine.onRequisitions === 300 && eLine.owed === 400, pE.lines)
        check('…and the window shows 400 already gone', pE.view?.lines.find((l) => l.id === eLine?.key)?.issuedQty === 400, pE.view?.lines)
        refused = ''
        await sendOut(tx, moE.id, out.sendJobWorkOutSchema.parse({ target: pE.target!.key, jobWorkerId: w2.id, eWayBillNo: EWAY, lines: [{ lineId: eLine!.key, warehouseId: trimStore.id, issueQty: 401 }] }), user).catch((e) => (refused = codeOf(e)))
        check('…so 401 is more than the order needs', refused === 'MORE_THAN_NEEDED', refused)

        // ── One material for two processes: buttons for Kaj Button (outside) and for stitching (here) ──
        const color2 = `ZZ Mix ${stamp}`
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: color2 } } })
        await tx.item.create({
          data: { code: `ZZ-FG2-${stamp}`, name: `Test ${color2}`, type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color: color2, standardRate: 300, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId },
        })
        const [kajDept, stiDept] = await Promise.all(['OP-KAJ', 'OP-STI'].map(async (code) => (await tx.operation.findFirstOrThrow({ where: { code }, select: { departmentId: true } })).departmentId!))
        await tx.bOM.create({
          data: {
            styleId: style.id,
            color: color2,
            version: '1.0',
            status: 'APPROVED',
            approvedAt: new Date(),
            lines: { create: [comp(denim.id, 1.5, 0), { ...comp(button.id, 8, 1), departmentId: kajDept }, { ...comp(button.id, 4, 2), departmentId: stiDept }] },
          },
        })
        const line2 = { styleId: style.id, color: color2, ...(size ? { sizes: [{ sizeId: size.id, qty: 100 }] } : { qty: 100 }) }
        const moF = await createMo(tx, createMoSchema.parse({ ...base, makeMode: 'SOME_OUTSIDE', outsideProcesses: [{ operationId: kaj.id, jobWorkerId: w2.id, rate: 4 }], lines: [line2] }), admin.id)
        await applyRouting(tx, moF.id, routing.id)
        await release(moF.id)
        const stiOp = (await tx.operation.findFirstOrThrow({ where: { code: 'OP-STI' }, select: { id: true } })).id
        refused = ''
        await raiseRequisitions(tx, moF.id, { lines: [{ itemId: button.id, processId: stiOp, warehouseId: trimStore.id, qty: 500 }] }, admin.id).catch((e) => (refused = codeOf(e)))
        check('buttons for both: a requisition for more than stitching’s 400 is refused, the rest goes on the Job Work Out', refused === 'GOES_ON_JOB_WORK', refused)
        refused = ''
        await raiseRequisitions(tx, moF.id, { lines: [{ itemId: button.id, processId: stiOp, warehouseId: trimStore.id, qty: 400 }] }, admin.id).catch((e) => (refused = codeOf(e)))
        check('…stitching’s own 400 is asked for as before', refused === '', refused)
        const pF = await out.jobWorkOutPlan(tx, moF.id)
        const fLine = pF.lines.find((l) => l.itemId === button.id)
        check('…and Kaj Button’s 800 are all still to send: stitching’s requisition is not theirs', !!fLine && fLine.required === 800 && fLine.onRequisitions === 0 && fLine.owed === 800, pF.lines)

        // Our factory: nothing goes out.
        const moC = await createMo(tx, createMoSchema.parse({ ...base, makeMode: 'IN_HOUSE', lines: [line] }), admin.id)
        const pC = await out.jobWorkOutPlan(tx, moC.id)
        check('our factory: nothing to send out', pC.targets.length === 0 && pC.target === null, pC.targets)
        check('…and no material kept off its requisitions', (await out.outsideMaterials(tx, moC.id)).size === 0)
        check('…and its floor gate still waits for its requisitions', !(await out.jobWorkOutSent(tx, moC.id)))

        throw ROLLBACK
      },
      { timeout: 180_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) {
      failed++
      console.log(`FAIL  the database walk ran to the end  — ${(e as Error).stack ?? (e as Error).message}`)
    }
  } finally {
    await prisma.$disconnect()
  }
  console.log(`DONE: ${passed} passed, ${failed} failed`)
  if (failed) process.exitCode = 1
}
void main()
