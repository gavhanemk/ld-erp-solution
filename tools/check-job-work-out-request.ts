/**
 * An order's Job Work Out request (31 Dec 2026, the owner; docs/superpowers/specs/
 * 2026-12-31-material-source-and-job-work-out-request-design.md): the MO asks, the store approves, then it sends —
 * on as many challans as it takes, each send its own, with what was asked, sent and still to send kept right.
 *
 *   npx tsx tools/check-job-work-out-request.ts
 *
 * Runs on the local demo database only (lderp_demo) inside one transaction that always rolls back: nothing is kept
 * and no number series moves. It uses the demo style LD-SH-2605 and the demo store stock.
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
  const { createMo, createMoSchema } = await import('../apps/api/src/routes/production.routes')
  const out = await import('../apps/api/src/services/moJobWorkOut.service')
  const { createOrder, createJobWorkOrderSchema, loadOrder, shapeOrder, sentByLine } = await import('../apps/api/src/services/jobWork/order.service')

  const style = await prisma.style.findUniqueOrThrow({ where: { code: 'LD-SH-2605' }, include: { sizeGroup: { include: { sizes: true } } } })
  const fgTemplate = await prisma.item.findUniqueOrThrow({ where: { code: 'FG-SHRT-001' } })
  const item = (code: string) => prisma.item.findUniqueOrThrow({ where: { code }, select: { id: true, name: true, categoryId: true } })
  const [denim, button, thread] = await Promise.all([item('FAB-DEN-001'), item('BTN-PLY-001'), item('THR-PC-001')])
  const kaj = await prisma.operation.findFirstOrThrow({ where: { code: 'OP-KAJ' }, select: { id: true } })
  const admin = await prisma.user.findFirstOrThrow({ where: { email: 'admin@ldcottonmills.com' }, select: { id: true, email: true, name: true, roleId: true, role: { select: { name: true } } } })
  const user = { id: admin.id, email: admin.email, name: admin.name, roleId: admin.roleId, role: admin.role?.name ?? 'Super Admin', superAdmin: true, permissions: [] as string[] }
  // A store clerk who raises requests and may approve them (just not their own), and one who may not approve at all.
  const other = await prisma.user.findFirstOrThrow({ where: { id: { not: admin.id } }, select: { id: true, email: true, name: true, roleId: true } })
  const clerk = { id: other.id, email: other.email, name: other.name, roleId: other.roleId, role: 'ZZ Store', permissions: ['production:view', 'production:create', 'inventory:view', 'inventory:create', 'inventory:edit', 'inventory:approve'] }
  const noApprove = { ...clerk, permissions: clerk.permissions.filter((p) => p !== 'inventory:approve') }
  const [w1] = await prisma.supplier.findMany({ where: { isActive: true, state: { not: null } }, orderBy: { code: 'asc' }, take: 1, select: { id: true } })
  const fabricStore = await prisma.warehouse.findUniqueOrThrow({ where: { code: 'WH-FAB' }, select: { id: true } })
  const trimStore = await prisma.warehouse.findUniqueOrThrow({ where: { code: 'WH-TRIM' }, select: { id: true } })
  const size = style.sizeGroup?.sizes.sort((a, b) => a.sequence - b.sequence)[0]
  const stamp = Date.now().toString(36).toUpperCase()
  const brand = await prisma.brand.findFirstOrThrow({ where: { isActive: true, type: 'LD_COTTON_MILLS' }, select: { id: true } })

  try {
    await prisma.$transaction(
      async (tx) => {
        await tx.supplier.update({ where: { id: w1.id }, data: { isJobWorker: true } })
        await tx.itemCategory.update({ where: { id: denim.categoryId! }, data: { trackPackages: true, issueMode: 'SCAN' } })
        await tx.itemCategory.update({ where: { id: button.categoryId! }, data: { issueMode: 'QUANTITY' } })
        const color = `ZZ Ask ${stamp}`
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: color } } })
        await tx.item.create({
          data: { code: `ZZ-FGA-${stamp}`, name: `Test ${color}`, type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 300, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId },
        })
        const comp = (componentItemId: string, qtyPerUnit: number, sortOrder: number) => ({ componentItemId, qtyPerUnit, wastagePercent: 0, effectiveQty: qtyPerUnit, unitCost: 1, sortOrder })
        await tx.bOM.create({
          data: { styleId: style.id, color, version: '1.0', status: 'APPROVED', approvedAt: new Date(), lines: { create: [comp(denim.id, 1.5, 0), comp(button.id, 8, 1), comp(thread.id, 0.1, 2)] } },
        })
        const line = { styleId: style.id, color, ...(size ? { sizes: [{ sizeId: size.id, qty: 100 }] } : { qty: 100 }) }
        const base = { brandId: style.brandId ?? brand.id, purpose: 'STOCK' as const }
        const mo = await createMo(tx, createMoSchema.parse({ ...base, makeMode: 'COMPLETE_OUTSOURCE', outsourceJobWorkerId: w1.id, outsourceRate: 120, lines: [line] }), admin.id)

        let refused = ''
        await out.requestJobWorkOut(tx, mo.id, { target: 'complete', jobWorkerId: w1.id }, clerk).catch((e) => (refused = codeOf(e)))
        check('a draft MO asks for nothing yet', refused === 'NOT_RELEASED', refused)
        await tx.manufacturingOrder.update({ where: { id: mo.id }, data: { status: 'RELEASED' } })

        const roll = (code: string, itemId: string, warehouseId: string, qty: number, daysAgo: number) =>
          tx.stockPackage.create({ data: { code, itemId, warehouseId, initialQty: qty, qty, sourceType: 'STOCK', brandId: base.brandId, createdAt: new Date(Date.now() - daysAgo * 86_400_000) } })
        // Rolls already in the store (the demo seed leaves some unsent) are made the newest, in this rolled-back run
        // only, so first-in-first-out reads this check's own older and newer rolls as it means them.
        await tx.stockPackage.updateMany({ where: { itemId: denim.id, warehouseId: fabricStore.id, status: 'IN_STOCK' }, data: { createdAt: new Date() } })
        const n = Date.now()
        const older = await roll(`PK-${n}1`, denim.id, fabricStore.id, 60, 10)
        const newer = await roll(`PK-${n}2`, denim.id, fabricStore.id, 120, 1)
        const plan = await out.jobWorkOutPlan(tx, mo.id)
        const dLine = plan.lines.find((l) => l.itemId === denim.id)!
        const bLine = plan.lines.find((l) => l.itemId === button.id)!

        // ── Nothing goes out before it is asked for and approved ──
        refused = ''
        await out.sendJobWorkOut(tx, mo.id, out.sendJobWorkOutSchema.parse({ target: 'complete', jobWorkerId: w1.id, eWayBillNo: EWAY, lines: [{ lineId: bLine.key, warehouseId: trimStore.id, issueQty: 100 }] }), user).catch((e) => (refused = codeOf(e)))
        check('a send with no request is refused', refused === 'NOT_REQUESTED', refused)

        const asked = await out.requestJobWorkOut(tx, mo.id, { target: 'complete', jobWorkerId: w1.id }, clerk)
        check('the request is a draft job work order, new', asked.status === 'DRAFT' && asked.isNew && !!asked.orderNumber, asked)
        const o1 = await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: asked.id }, select: { moId: true, moScope: true, vendorId: true, createdById: true, rate: true, lines: { select: { inputItemId: true, plannedQty: true } } } })
        const planned = (o: typeof o1, itemId: string) => Number(o.lines.find((l) => l.inputItemId === itemId)?.plannedQty ?? 0)
        check('…for this order, the whole making, to w1 at ₹120, raised by the clerk', o1.moId === mo.id && o1.moScope === 'COMPLETE' && o1.vendorId === w1.id && Number(o1.rate) === 120 && o1.createdById === clerk.id, o1)
        check('…asking for what the order needs: 150 denim, 800 buttons, 10 thread', o1.lines.length === 3 && planned(o1, denim.id) === 150 && planned(o1, button.id) === 800 && planned(o1, thread.id) === 10, o1.lines)

        const again = await out.requestJobWorkOut(tx, mo.id, { target: 'complete', jobWorkerId: w1.id }, clerk)
        check('asked again: the same request, no second one', again.id === asked.id && !again.isNew && (await tx.jobWorkOrder.count({ where: { moId: mo.id } })) === 1, again)

        refused = ''
        await out.sendJobWorkOut(tx, mo.id, out.sendJobWorkOutSchema.parse({ target: 'complete', jobWorkerId: w1.id, eWayBillNo: EWAY, lines: [{ lineId: bLine.key, warehouseId: trimStore.id, issueQty: 100 }] }), user).catch((e) => (refused = codeOf(e)))
        check('a send before approval is refused', refused === 'NOT_APPROVED', refused)

        // ── Approval: Inventory's approve right, never one's own (except the Admin) ──
        refused = ''
        await out.approveJobWorkOutRequest(tx, asked.id, noApprove).catch((e) => (refused = codeOf(e)))
        check('approving needs Inventory’s approve right', refused === 'FORBIDDEN', refused)
        refused = ''
        await out.approveJobWorkOutRequest(tx, asked.id, clerk).catch((e) => (refused = codeOf(e)))
        check('…and nobody approves their own request', refused === 'SELF_APPROVAL', refused)
        check('…so it still waits', (await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: asked.id }, select: { status: true } })).status === 'DRAFT')
        await out.approveJobWorkOutRequest(tx, asked.id, user)
        check('the Admin approves it: released', (await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: asked.id }, select: { status: true } })).status === 'RELEASED')

        // ── Sent on as many challans as it takes ──
        const s1 = await out.sendJobWorkOut(
          tx,
          mo.id,
          out.sendJobWorkOutSchema.parse({
            target: 'complete',
            jobWorkerId: w1.id,
            eWayBillNo: EWAY,
            stickers: [{ packageId: older.id, lineId: dLine.key, qty: 60 }],
            // Buttons are kept on packets, and this stock has none: it goes with a reason (31 Dec 2026, the owner).
            lines: [{ lineId: bLine.key, warehouseId: trimStore.id, issueQty: 300, unscannedReason: 'No sticker on this packet' }],
          }),
          user,
        )
        check('first send: on the approved request, one challan per store (fabric, trims)', s1.id === asked.id && s1.challans.length === 2, s1)

        refused = ''
        await out.sendJobWorkOut(tx, mo.id, out.sendJobWorkOutSchema.parse({ target: 'complete', jobWorkerId: w1.id, eWayBillNo: EWAY, stickers: [{ packageId: newer.id, lineId: dLine.key, qty: 90, unscanned: true }] }), user).catch((e) => (refused = codeOf(e)))
        check('a scan-each roll added without scanning needs a reason', refused === 'NO_SCAN_REASON', refused)

        const s2 = await out.sendJobWorkOut(
          tx,
          mo.id,
          out.sendJobWorkOutSchema.parse({ target: 'complete', jobWorkerId: w1.id, eWayBillNo: EWAY, stickers: [{ packageId: newer.id, lineId: dLine.key, qty: 90, unscanned: true, unscannedReason: 'No scanner here' }] }),
          user,
        )
        check('second send: a challan of its own, on the same request', s2.id === asked.id && s2.challans.length === 1 && !s1.challans.some((c) => c.id === s2.challans[0].id), s2)
        const ch2 = await tx.jobWorkChallan.findUniqueOrThrow({ where: { id: s2.challans[0].id }, select: { notes: true } })
        check('…its note says the roll went without scanning, and why', (ch2.notes ?? '').includes(`Sent without scanning: ${newer.code} (No scanner here)`), ch2.notes)

        const o2 = await loadOrder(tx, asked.id)
        const shaped = shapeOrder(o2, true, await sentByLine(tx, [asked.id]))
        const row = (itemId: string) => shaped.lines.find((l) => l.inputItem.id === itemId)
        check('the order reads: denim 150 asked, 150 sent, none left', row(denim.id)?.plannedQty === 150 && row(denim.id)?.sentQty === 150 && row(denim.id)?.toSendQty === 0, row(denim.id))
        check('…buttons 800 asked, 300 sent, 500 still to send', row(button.id)?.plannedQty === 800 && row(button.id)?.sentQty === 300 && row(button.id)?.toSendQty === 500, row(button.id))
        check('…thread 10 asked, none sent yet', row(thread.id)?.sentQty === 0 && row(thread.id)?.toSendQty === 10, row(thread.id))
        check('…three challans on it in all', (await tx.jobWorkChallan.count({ where: { orderId: asked.id } })) === 3)
        const p2 = await out.jobWorkOutPlan(tx, mo.id)
        check('the MO’s window agrees: 500 buttons and 10 thread still to send', p2.lines.find((l) => l.itemId === button.id)?.owed === 500 && p2.lines.find((l) => l.itemId === thread.id)?.owed === 10, p2.lines)
        const again2 = await out.requestJobWorkOut(tx, mo.id, { target: 'complete', jobWorkerId: w1.id }, clerk)
        check('asked again while part sent: the approved request, still one', again2.id === asked.id && again2.status === 'IN_PROGRESS' && !again2.isNew, again2)

        // ── Materials picked to send (31 Dec 2026, the owner): only some, or part of one; the rest asked for later ──
        const mo2 = await createMo(tx, createMoSchema.parse({ ...base, makeMode: 'COMPLETE_OUTSOURCE', outsourceJobWorkerId: w1.id, outsourceRate: 120, lines: [line] }), admin.id)
        await tx.manufacturingOrder.update({ where: { id: mo2.id }, data: { status: 'RELEASED' } })
        const keyOf2 = (itemId: string) => plan.lines.find((l) => l.itemId === itemId)!.key
        const send2 = (lines: Array<{ lineId: string; warehouseId: string; issueQty: number; unscannedReason?: string }>) =>
          out.sendJobWorkOut(tx, mo2.id, out.sendJobWorkOutSchema.parse({ target: 'complete', jobWorkerId: w1.id, eWayBillNo: EWAY, lines }), user)
        const btn = (issueQty: number) => ({ lineId: keyOf2(button.id), warehouseId: trimStore.id, issueQty, unscannedReason: 'No sticker on this packet' })
        refused = ''
        await out.requestJobWorkOut(tx, mo2.id, { target: 'complete', jobWorkerId: w1.id, lines: [{ key: keyOf2(button.id), qty: 900 }] }, clerk).catch((e) => (refused = codeOf(e)))
        check('picked: no more than is still to send (800 buttons)', refused === 'MORE_THAN_OWED', refused)
        refused = ''
        await out.requestJobWorkOut(tx, mo2.id, { target: 'complete', jobWorkerId: w1.id, lines: [] }, clerk).catch((e) => (refused = codeOf(e)))
        check('picked: nothing picked is refused', refused === 'NOTHING_PICKED', refused)
        const r2 = await out.requestJobWorkOut(tx, mo2.id, { target: 'complete', jobWorkerId: w1.id, lines: [{ key: keyOf2(button.id), qty: 30 }] }, clerk)
        const lines2 = await tx.jobWorkOrderLine.findMany({ where: { orderId: r2.id }, select: { inputItemId: true, plannedQty: true } })
        check('picked: the request asks only for 30 buttons, nothing else', lines2.length === 1 && lines2[0].inputItemId === button.id && Number(lines2[0].plannedQty) === 30, lines2)
        await out.approveJobWorkOutRequest(tx, r2.id, user)
        refused = ''
        await send2([{ lineId: keyOf2(thread.id), warehouseId: trimStore.id, issueQty: 5 }]).catch((e) => (refused = codeOf(e)))
        check('a material not picked does not go (thread)', refused === 'MORE_THAN_REQUESTED', refused)
        await send2([btn(20)])
        refused = ''
        await send2([btn(15)]).catch((e) => (refused = codeOf(e)))
        check('part sent: no more than the request leaves (10 of 30 buttons)', refused === 'MORE_THAN_REQUESTED', refused)
        await send2([btn(10)])
        check('part by part: two challans on the one request', (await tx.jobWorkChallan.count({ where: { orderId: r2.id } })) === 2)
        const r3 = await out.requestJobWorkOut(tx, mo2.id, { target: 'complete', jobWorkerId: w1.id, lines: [{ key: keyOf2(button.id), qty: 20 }, { key: keyOf2(thread.id), qty: 10 }] }, clerk)
        const p5 = await out.jobWorkOutPlan(tx, mo2.id)
        const of5 = (itemId: string) => p5.lines.find((l) => l.itemId === itemId)!
        check('asked for the rest later: the same request, still one order', r3.id === r2.id && (await tx.jobWorkOrder.count({ where: { moId: mo2.id } })) === 1, r3)
        check('…now 20 more buttons and 10 thread may go', of5(button.id).sendable === 20 && of5(thread.id).sendable === 10 && of5(denim.id).sendable === 0, p5.lines)

        // ── The hub's own job work order keeps its old release ──
        const hub = await createOrder(tx, createJobWorkOrderSchema.parse({ jobWorkerId: w1.id, operationId: kaj.id, mode: 'SAME_ITEM', lines: [{ inputItemId: button.id, plannedQty: 50 }] }), clerk.id)
        await out.approveJobWorkOutRequest(tx, hub.id, noApprove)
        check('a job work order made in the hub is released by its maker as before', (await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: hub.id }, select: { status: true } })).status === 'RELEASED')

        throw ROLLBACK
      },
      { timeout: 120_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) {
      failed++
      console.log('FAIL  the check stopped:', e)
    }
  } finally {
    await prisma.$disconnect()
  }
  console.log(`DONE: ${passed} passed, ${failed} failed`)
  if (failed) process.exitCode = 1
}

main()
