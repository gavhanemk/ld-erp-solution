/**
 * Job work Part 4 — Receive back counted in a pack, and a short in transit with why (31 Dec 2026; docs/superpowers/
 * specs/2026-12-30-job-work-from-orders-design.md, "Units" and "Leftover and short in transit"): the leftover buttons
 * of a complete outsource come back counted in boxes of 100; every quantity stays in pieces, the receipt keeps the
 * box for its print, and their challan saying more than was counted can carry a reason from Masters → Loss Reasons.
 *
 *   npx tsx tools/check-job-work-receive-packs.ts
 *
 * Runs on the local demo database only (lderp_demo) inside one transaction that always rolls back: nothing is kept
 * and no number series moves. It uses the demo style LD-SH-2605, its routing RT-SH-WASH and the demo trims store.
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
  const rcv = await import('../apps/api/src/services/jobWork/receive.service')

  const style = await prisma.style.findUniqueOrThrow({ where: { code: 'LD-SH-2605' }, include: { sizeGroup: { include: { sizes: true } } } })
  const routing = await prisma.routing.findFirstOrThrow({ where: { code: 'RT-SH-WASH' }, select: { id: true } })
  const fgTemplate = await prisma.item.findUniqueOrThrow({ where: { code: 'FG-SHRT-001' } })
  const item = (code: string) => prisma.item.findUniqueOrThrow({ where: { code }, select: { id: true, name: true, categoryId: true, uomId: true } })
  const [denim, button, thread, polybag] = await Promise.all([item('FAB-DEN-001'), item('BTN-PLY-001'), item('THR-PC-001'), item('PKG-POLY-001')])
  const admin = await prisma.user.findFirstOrThrow({ where: { email: 'admin@ldcottonmills.com' }, select: { id: true, email: true, name: true, roleId: true, role: { select: { name: true } } } })
  const user = { id: admin.id, email: admin.email, name: admin.name, roleId: admin.roleId, role: admin.role?.name ?? 'Super Admin', superAdmin: true, permissions: [] }
  // The demo's own suppliers, their state set (the e-way bill reads it): not one added by hand while testing.
  const [w1] = await prisma.supplier.findMany({ where: { isActive: true, state: { not: null } }, orderBy: { code: 'asc' }, take: 1, select: { id: true, name: true } })
  const trimStore = await prisma.warehouse.findUniqueOrThrow({ where: { code: 'WH-TRIM' }, select: { id: true } })
  const sizes = (style.sizeGroup?.sizes ?? []).sort((a, b) => a.sequence - b.sequence)
  const [s1, s2] = sizes
  const reason = (name: string) => prisma.lossReason.findFirstOrThrow({ where: { name }, select: { id: true } })
  const [outsideDamage, rollShort] = await Promise.all([reason('Damage at outside unit'), reason('Roll short of its label')])
  const box = await prisma.uOM.findUniqueOrThrow({ where: { symbol: 'box' }, select: { id: true } })
  const doz = await prisma.uOM.findUniqueOrThrow({ where: { symbol: 'doz' }, select: { id: true } })
  const stamp = Date.now().toString(36).toUpperCase()
  const brand = await prisma.brand.findFirstOrThrow({ where: { isActive: true, type: 'LD_COTTON_MILLS' }, select: { id: true } })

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
        // Buttons come in boxes of 100 (Masters → Items → its units), for this run.
        await tx.itemUnit.upsert({ where: { itemId_uomId: { itemId: button.id, uomId: box.id } }, create: { itemId: button.id, uomId: box.id, factor: 100 }, update: { factor: 100 } })
        await tx.itemUnit.deleteMany({ where: { itemId: button.id, uomId: doz.id } })

        const color = `ZZ Packs ${stamp}`
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: color } } })
        await tx.item.create({
          data: { code: `ZZ-FGP-${stamp}`, name: `Test ${color}`, type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 300, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId },
        })
        const comp = (componentItemId: string, qtyPerUnit: number, sortOrder: number) => ({ componentItemId, qtyPerUnit, wastagePercent: 0, effectiveQty: qtyPerUnit, unitCost: 1, sortOrder })
        await tx.bOM.create({
          data: { styleId: style.id, color, version: '1.0', status: 'APPROVED', approvedAt: new Date(), lines: { create: [comp(denim.id, 1.5, 0), comp(button.id, 8, 1), comp(thread.id, 0.1, 2), comp(polybag.id, 1, 3)] } },
        })
        const mo = await createMo(
          tx,
          createMoSchema.parse({ brandId: style.brandId ?? brand.id, purpose: 'STOCK', makeMode: 'COMPLETE_OUTSOURCE', outsourceJobWorkerId: w1.id, outsourceRate: 120, lines: [{ styleId: style.id, color, sizes: [{ sizeId: s1.id, qty: 60 }, { sizeId: s2.id, qty: 40 }] }] }),
          admin.id,
        )
        await tx.manufacturingOrder.update({ where: { id: mo.id }, data: { status: 'RELEASED' } })
        await applyRouting(tx, mo.id, routing.id)
        const plan = await out.jobWorkOutPlan(tx, mo.id)
        const bLine = plan.lines.find((l) => l.itemId === button.id)!
        const sent = await sendOut(tx, mo.id, out.sendJobWorkOutSchema.parse({ target: 'complete', jobWorkerId: w1.id, eWayBillNo: EWAY, lines: [{ lineId: bLine.key, warehouseId: trimStore.id, issueQty: 800, unscannedReason: 'No sticker on this packet' }] }), user)
        const orderLine = await tx.jobWorkOrderLine.findFirstOrThrow({ where: { orderId: sent.id, inputItemId: button.id }, select: { id: true } })

        // Receive back offers the item's packs.
        const pending = (await rcv.pendingFor(tx, w1.id)).find((p) => p.orderLineId === orderLine.id)
        check('Receive back offers the buttons\u2019 packs: a box of 100', !!pending && pending.packs.length === 1 && pending.packs[0].uomId === box.id && pending.packs[0].factor === 100 && pending.packs[0].symbol === 'box', pending?.packs)
        check('…and the buttons are pieces, for which loss reasons apply', pending?.kind === 'PIECES', pending?.kind)

        const back = (line: Record<string, unknown>) =>
          rcv.receiveBackSchema.parse({ jobWorkerId: w1.id, theirChallanNo: `TCP-${stamp}-${Math.random().toString(36).slice(2, 7)}`, lines: [{ orderLineId: orderLine.id, warehouseId: trimStore.id, ...line }] })
        let refused = ''
        await rcv.receiveBack(tx, back({ receivedQty: 120, uomId: doz.id }), admin.id).catch((e) => (refused = codeOf(e)))
        check('a pack that is not one of the item\u2019s units is refused', refused === 'NOT_ITEM_UNIT', refused)
        refused = ''
        await rcv.receiveBack(tx, back({ receivedQty: 200, theirQty: 250, uomId: box.id, shortReasonId: rollShort.id }), admin.id).catch((e) => (refused = codeOf(e)))
        check('…a reason for fabric is not one for a short of buttons', refused === 'REASON_KIND', refused)

        // 2 boxes counted, their challan says 250: short 50, with why.
        const got = await rcv.receiveBack(tx, back({ receivedQty: 200, theirQty: 250, uomId: box.id, shortReasonId: outsideDamage.id }), admin.id)
        const line = await tx.jobWorkReturnLine.findFirstOrThrow({
          where: { returnId: got.receipts[0].id },
          select: { receivedQty: true, theirQty: true, uomId: true, uomFactor: true, shortReasonId: true, inspectionStatus: true, jobWorkReturn: { select: { notes: true } } },
        })
        check(
          'counted as 2 boxes: 200 pieces in stock terms, the box of 100 kept on the line',
          Number(line.receivedQty) === 200 && line.uomId === box.id && Number(line.uomFactor) === 100,
          line,
        )
        check('…their 250 is kept, the short\u2019s reason with it, and the receipt says it', Number(line.theirQty) === 250 && line.shortReasonId === outsideDamage.id && !!line.jobWorkReturn.notes?.includes('Short in transit') && !!line.jobWorkReturn.notes?.includes('Damage at outside unit'), line)
        check('…held at Incoming QC like every return on the order', line.inspectionStatus === 'TO_INSPECT', line.inspectionStatus)
        const sheet = await rcv.receiveOf(tx, got.receiveNumber)
        const printed = sheet.receipts[0].lines[0]
        check('the receipt prints it as 2 box, and the short with its reason', printed.pack?.count === 2 && printed.pack.symbol === 'box' && printed.received === 200 && printed.shortReason === 'Damage at outside unit', printed)

        // As before: counted in pieces, no pack and no reason; a reason with no short is not kept.
        const plain = await rcv.receiveBack(tx, back({ receivedQty: 50, theirQty: 50, shortReasonId: outsideDamage.id }), admin.id)
        const plainLine = await tx.jobWorkReturnLine.findFirstOrThrow({ where: { returnId: plain.receipts[0].id }, select: { uomId: true, uomFactor: true, shortReasonId: true } })
        check('counted in pieces as before: no pack kept, and no reason where nothing is short', plainLine.uomId === null && plainLine.uomFactor === null && plainLine.shortReasonId === null, plainLine)
        const plainSheet = await rcv.receiveOf(tx, plain.receiveNumber)
        check('…its print reads in pieces', plainSheet.receipts[0].lines[0].pack === null && plainSheet.receipts[0].lines[0].shortReason === null, plainSheet.receipts[0].lines[0])
        const shortNoWhy = await rcv.receiveBack(tx, back({ receivedQty: 30, theirQty: 40 }), admin.id)
        const shortLine = await tx.jobWorkReturnLine.findFirstOrThrow({ where: { returnId: shortNoWhy.receipts[0].id }, select: { shortReasonId: true, jobWorkReturn: { select: { notes: true } } } })
        check('…a short with no reason still saves, as before, and is noted', shortLine.shortReasonId === null && !!shortLine.jobWorkReturn.notes?.includes('Short in transit'), shortLine)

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
