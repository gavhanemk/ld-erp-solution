/**
 * Job work Part 5 — settle an order's job work (31 Dec 2026; docs/superpowers/specs/2026-12-30-job-work-from-orders-design.md):
 * the Service Purchase Order made with the request, the material sent · used · returned · left to explain, the split of
 * what is left (returned, consumed beyond the allowance, short), the bill against the Service Purchase Order, the debit
 * notes, and the customer return's order.
 *
 *   npx tsx tools/check-mo-settle.ts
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
const near = (a: number | null | undefined, b: number) => a != null && Math.abs(a - b) < 0.0011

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
  const ms = await import('../apps/api/src/services/jobWork/moSettle.service')
  const { moJobWork } = await import('../apps/api/src/services/moJobWork.service')
  const { unbilledCharges, bookJobWorkBill, jobWorkBillSchema } = await import('../apps/api/src/services/jobWork/bill.service')
  const { raiseDebitNote, raiseSchema } = await import('../apps/api/src/services/jobWork/settle.service')
  const { moCustomerMaterial } = await import('../apps/api/src/services/jobWork/moCustomerMaterial.service')
  const { bookBill } = await import('../apps/api/src/routes/purchase.routes')
  const { createBillSchema } = await import('../apps/api/src/schemas/bill.schemas')
  const { createCustomerReturn } = await import('../apps/api/src/routes/inventory.routes')
  const { createCustomerReturnSchema } = await import('../apps/api/src/schemas/inventory.schemas')
  const { getPreferences } = await import('../apps/api/src/lib/preferences')

  const style = await prisma.style.findUniqueOrThrow({ where: { code: 'LD-SH-2605' }, include: { sizeGroup: { include: { sizes: true } } } })
  const routing = await prisma.routing.findFirstOrThrow({ where: { code: 'RT-SH-WASH' }, select: { id: true } })
  const fgTemplate = await prisma.item.findUniqueOrThrow({ where: { code: 'FG-SHRT-001' } })
  const item = (code: string) => prisma.item.findUniqueOrThrow({ where: { code }, select: { id: true, name: true, categoryId: true } })
  const [denim, button] = await Promise.all([item('FAB-DEN-001'), item('BTN-PLY-001')])
  const person = (email: string) => prisma.user.findFirstOrThrow({ where: { email }, select: { id: true, email: true, name: true, roleId: true, role: { select: { name: true } } } })
  const admin = await person('admin@ldcottonmills.com')
  const asUser = (u: typeof admin) => ({ id: u.id, email: u.email, name: u.name, roleId: u.roleId, role: u.role?.name ?? 'Super Admin', superAdmin: true, permissions: [] })
  const user = asUser(admin)
  // Someone else who approves stock: the challan's sender may not write off what is on it.
  const other = await prisma.user.findFirstOrThrow({ where: { id: { not: admin.id }, role: { name: 'Super Admin' } }, select: { id: true, email: true, name: true, roleId: true, role: { select: { name: true } } } })
  const approver = asUser(other)
  const clerk = { ...user, id: other.id, role: 'Store clerk', superAdmin: false }
  const [w1] = await prisma.supplier.findMany({ where: { isActive: true, state: { not: null } }, orderBy: { code: 'asc' }, take: 1, select: { id: true, name: true } })
  const fabStore = await prisma.warehouse.findUniqueOrThrow({ where: { code: 'WH-FAB' }, select: { id: true } })
  const trimStore = await prisma.warehouse.findUniqueOrThrow({ where: { code: 'WH-TRIM' }, select: { id: true } })
  const sizes = (style.sizeGroup?.sizes ?? []).sort((a, b) => a.sequence - b.sequence)
  const [s1, s2] = sizes
  const reason = (name: string) => prisma.lossReason.findFirstOrThrow({ where: { name }, select: { id: true } })
  const [workmanship, handling, shortThere, outsideDamage] = await Promise.all([reason('Workmanship fault at outside unit'), reason('Handling'), reason('Lost or short at job worker'), reason('Damage at outside unit')])
  const ledger = await prisma.ledger.findFirstOrThrow({ where: { isActive: true }, select: { id: true } })
  const dept = await prisma.department.findFirstOrThrow({ where: { isActive: true }, select: { id: true } })
  const customer = await prisma.customer.findFirstOrThrow({ select: { id: true } })
  const stamp = Date.now().toString(36).toUpperCase()
  const brand = await prisma.brand.findFirstOrThrow({ where: { isActive: true, type: 'LD_COTTON_MILLS' }, select: { id: true } })
  if (!s1 || !s2) throw new Error('LD-SH-2605 needs two sizes for this check')

  try {
    await prisma.$transaction(
      async (tx) => {
        await tx.supplier.update({ where: { id: w1.id }, data: { isJobWorker: true } })
        const jwr = await tx.numberSeries.findFirst({ where: { docType: 'JWR' } })
        if (jwr && !(await tx.numberSeries.findFirst({ where: { docType: 'JWB', companyId: jwr.companyId } }))) {
          await tx.numberSeries.create({ data: { companyId: jwr.companyId, docType: 'JWB', prefix: 'JWB', separator: jwr.separator, financialYear: jwr.financialYear, lastNumber: 0, padding: 4, isActive: true } })
        }
        await tx.itemCategory.update({ where: { id: button.categoryId! }, data: { issueMode: 'QUANTITY' } })
        await tx.itemCategory.update({ where: { id: denim.categoryId! }, data: { issueMode: 'QUANTITY' } })
        // The Job Work Charges head (an expense head) and the job work SAC, as Settings and Masters would have them.
        const expCat = await tx.itemCategory.create({ data: { name: `ZZ Expenses ${stamp}`, itemGroup: 'EXPENSES' } })
        const head = await tx.item.create({ data: { code: `ZZ-JWC-${stamp}`, name: `Job work charges ${stamp}`, type: 'CONSUMABLE', categoryId: expCat.id, uomId: fgTemplate.uomId } })
        if (!(await tx.hsnCode.findFirst({ where: { code: '9988', isActive: true } }))) {
          await tx.hsnCode.upsert({ where: { code: '9988' }, update: { isActive: true }, create: { code: '9988', description: 'Manufacturing services on physical inputs owned by others', kind: 'SERVICES', gstRate: 5 } })
        }
        // Settings are read through their own cache, outside this transaction: set there for the length of the walk.
        const prefs = async () => {
          const p = await getPreferences()
          p.jobWorkChargesHeadId = head.id
          p.jobWorkDebitNoteGstPct = '5'
          p.jobWorkRecoveryLedgerId = ledger.id
        }

        const color = `ZZ Settle ${stamp}`
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: color } } })
        const fg = await tx.item.create({
          data: { code: `ZZ-FGS-${stamp}`, name: `Test ${color}`, type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 300, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId },
        })
        // Denim 1.42 m a piece; buttons 8 a piece, 9 on the bigger size.
        await tx.bOM.create({
          data: {
            styleId: style.id,
            color,
            version: '1.0',
            status: 'APPROVED',
            approvedAt: new Date(),
            lines: {
              create: [
                { componentItemId: denim.id, qtyPerUnit: 1.42, wastagePercent: 0, effectiveQty: 1.42, unitCost: 1, sortOrder: 0 },
                { componentItemId: button.id, qtyPerUnit: 8, wastagePercent: 0, effectiveQty: 8, unitCost: 1, sortOrder: 1, sizes: { create: [{ sizeId: s2.id, qtyPerUnit: 9, effectiveQty: 9 }] } },
              ],
            },
          },
        })
        const mo = await createMo(
          tx,
          createMoSchema.parse({ brandId: style.brandId ?? brand.id, purpose: 'STOCK', makeMode: 'COMPLETE_OUTSOURCE', outsourceJobWorkerId: w1.id, outsourceRate: 120, lines: [{ styleId: style.id, color, sizes: [{ sizeId: s1.id, qty: 660 }, { sizeId: s2.id, qty: 440 }] }] }),
          admin.id,
        )
        await tx.manufacturingOrder.update({ where: { id: mo.id }, data: { status: 'RELEASED' } })
        await applyRouting(tx, mo.id, routing.id)

        // ── The Service Purchase Order, made with the request ──────────────────────────────────────────────
        await prefs()
        const asked = await out.requestJobWorkOut(tx, mo.id, { target: 'complete', jobWorkerId: w1.id }, user)
        const order0 = await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: asked.id }, select: { servicePoId: true } })
        const spoId = order0.servicePoId
        const spo0 = spoId ? await tx.purchaseOrder.findUniqueOrThrow({ where: { id: spoId }, select: { status: true, isService: true, supplierId: true, lines: { select: { id: true, itemId: true, qty: true, unitRate: true, hsnCode: true } } } }) : null
        check('the request makes its Service Purchase Order: a draft service order to the job worker', !!spo0 && spo0.status === 'DRAFT' && spo0.isService && spo0.supplierId === w1.id, spo0)
        check('…one line: the Job Work Charges head, the order’s 1,100 pieces at its ₹120, SAC 9988', spo0?.lines.length === 1 && spo0.lines[0].itemId === head.id && Number(spo0.lines[0].qty) === 1100 && Number(spo0.lines[0].unitRate) === 120 && spo0.lines[0].hsnCode === '9988', spo0?.lines)
        await out.approveJobWorkOutRequest(tx, asked.id, user)
        const spo1 = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: spoId! }, select: { status: true } })
        check('…approved, it goes out as sent', spo1.status === 'SENT', spo1)
        const spoLineId = spo0!.lines[0].id

        let refused = ''
        await bookBill(
          tx,
          createBillSchema.parse({ supplierId: w1.id, supplierInvoiceNo: `EXP-${stamp}`, supplierInvoiceDate: new Date(), lines: [{ itemId: head.id, description: 'Stitching', qty: 10, unitPrice: 120, gstRate: 5, departmentId: dept.id, poLineId: spoLineId }] }),
          admin.id,
        ).catch((e) => (refused = codeOf(e)))
        check('Expenses cannot book a second bill on the job work’s Service Purchase Order', refused === 'JOB_WORK_SERVICE_PO', refused)

        // ── Material out: 1,420 m denim and the buttons, by quantity ───────────────────────────────────────
        const plan = await out.jobWorkOutPlan(tx, mo.id, 'complete')
        const dLine = plan.lines.find((l) => l.itemId === denim.id)!
        const bLine = plan.lines.find((l) => l.itemId === button.id)!
        const bSent = bLine.owed
        check('the plan owes 1,562 m denim and 9,240 buttons (8 and 9 a piece by size)', near(dLine.owed, 1562) && near(bSent, 9240), { d: dLine.owed, b: bSent })
        const sent = await out.sendJobWorkOut(
          tx,
          mo.id,
          out.sendJobWorkOutSchema.parse({
            target: 'complete',
            jobWorkerId: w1.id,
            eWayBillNo: EWAY,
            lines: [
              { lineId: dLine.key, warehouseId: fabStore.id, issueQty: 1420, unscannedReason: 'Rolls without stickers' },
              { lineId: bLine.key, warehouseId: trimStore.id, issueQty: bSent, unscannedReason: 'No sticker on this packet' },
            ],
          }),
          user,
        )
        const orderId = sent.id
        const challans = await tx.jobWorkChallan.findMany({ where: { orderId }, select: { id: true, challanNumber: true, toWarehouseId: true, status: true, sentById: true } })
        check('the material goes out on the order’s challans, sent by the admin', challans.length >= 1 && challans.every((c) => c.sentById === admin.id), challans)
        const jwStore = challans[0].toWarehouseId
        const stockOf = async (itemId: string, warehouseId: string) => {
          const a = await tx.stockLedger.aggregate({ where: { itemId, warehouseId }, _sum: { inQty: true, outQty: true } })
          return Number(a._sum.inQty ?? 0) - Number(a._sum.outQty ?? 0)
        }
        // What the job worker held before this order's challans (other orders' material, kept on the demo): left alone.
        const held0 = { d: (await stockOf(denim.id, jwStore)) - 1420, b: (await stockOf(button.id, jwStore)) - bSent }

        let v = await ms.orderSettleView(tx, orderId)
        const mat = (vv: typeof v, itemId: string) => vv.materials.find((m) => m.itemId === itemId)!
        check('Settle before anything is back: all still out, nothing used, expected 1,000 by denim', v.pieces.back === 0 && v.pieces.expected === 1000 && v.pieces.expectedBy === denim.name && near(mat(v, denim.id).leftToExplain, 1420), { pieces: v.pieces, d: mat(v, denim.id) })
        check('…the window names the order’s Service Purchase Order', v.servicePo?.id === spoId, v.servicePo)
        refused = ''
        await ms.settleOrder(tx, orderId, ms.settleSchema.parse({ lines: [] }), user).catch((e) => (refused = codeOf(e)))
        check('…nothing back and nothing said: nothing to settle', refused === 'NOTHING_TO_SETTLE', refused)

        // ── 920 garments back: 560 and 360 ─────────────────────────────────────────────────────────────────
        const p0 = await g.garmentsBackPlan(tx, mo.id)
        const lineId = p0.rows[0].moLineId
        const got = await g.receiveGarments(tx, mo.id, g.receiveGarmentsSchema.parse({ orderId, theirChallanNo: `TC-${stamp}`, lines: [{ moLineId: lineId, sizeId: s1.id, receivedQty: 560 }, { moLineId: lineId, sizeId: s2.id, receivedQty: 360 }] }), admin.id)
        v = await ms.orderSettleView(tx, orderId)
        const d1 = mat(v, denim.id)
        const b1 = mat(v, button.id)
        check('920 back: denim used 1,306.4 m (920 × 1.42), 113.6 m left to explain', near(d1.used, 1306.4) && near(d1.toBook, 1306.4) && near(d1.leftToExplain, 113.6) && near(d1.perPiece, 1.42), d1)
        check('…buttons used by size: 560 × 8 + 360 × 9 = 7,720', near(b1.used, 7720) && near(b1.leftToExplain, bSent - 7720), b1)
        check('…pieces: 920 back, all at Incoming QC, 80 still to come of the 1,000 expected', v.pieces.back === 920 && v.pieces.atQc === 920 && v.pieces.stillToCome === 80, v.pieces)

        // ── Incoming QC of the first size ──────────────────────────────────────────────────────────────────
        const q1 = p0 && (await g.garmentsBackPlan(tx, mo.id)).toInspect[0].lines.find((l) => l.sizeId === s1.id)!
        await g.inspectGarments(
          tx,
          mo.id,
          g.inspectGarmentsSchema.parse({ lines: [{ id: q1.id, passedQty: 540, bGradeQty: 5, reworkQty: 5, rejectedQty: 6, rejectReasonId: workmanship.id, damagedQty: 4, damagedReasonId: handling.id }] }),
          admin.id,
        )
        const pl1 = await tx.jobWorkPiecesLine.findFirstOrThrow({ where: { returnId: got.id, sizeId: s1.id }, select: { id: true } })
        const charges = await tx.jobWorkCharge.findMany({ where: { piecesLineId: pl1.id }, select: { source: true, pieces: true, grade: true, rate: true } })
        const byGrade = (gr: string) => charges.filter((c) => c.grade === gr).reduce((t, c) => t + Number(c.pieces), 0)
        check('Incoming QC charges the pieces made: 540 A, 5 B, and the 4 damaged here (we pay), at ₹120', charges.every((c) => c.source === 'INSPECTION' && Number(c.rate) === 120) && byGrade('A') === 540 && byGrade('B') === 5 && byGrade('R') === 4, charges)
        const rate = (vv: typeof v, itemId: string) => mat(vv, itemId).rate
        const pieceValue = Math.round((1.42 * rate(v, denim.id) + 8 * rate(v, button.id)) * 100) / 100
        const rejProp = await tx.jobWorkProposal.findFirst({ where: { piecesLineId: pl1.id, kind: 'REJECTED' }, select: { id: true, qty: true, valuePerUnit: true, status: true } })
        check('…the 6 rejected for their workmanship are proposed to them at the garment’s material value', !!rejProp && Number(rejProp.qty) === 6 && near(Number(rejProp.valuePerUnit), pieceValue) && rejProp.status === 'OPEN', { rejProp, pieceValue })
        check('…the 4 damaged in handling (ours) are not', (await tx.jobWorkProposal.count({ where: { piecesLineId: pl1.id, kind: 'DAMAGED' } })) === 0)
        v = await ms.orderSettleView(tx, orderId)
        check('…5 sent back for rework do not count yet: 915 back, denim used 1,299.3, 120.7 left', v.pieces.back === 915 && near(mat(v, denim.id).used, 1299.3) && near(mat(v, denim.id).leftToExplain, 120.7), { pieces: v.pieces, d: mat(v, denim.id) })
        check('…buttons left: 1,560 (555 × 8 + 360 × 9 used)', near(mat(v, button.id).leftToExplain, bSent - 7680), mat(v, button.id))

        // ── Settle: what a clerk may and may not say ───────────────────────────────────────────────────────
        const dKey = mat(v, denim.id).key
        const bKey = mat(v, button.id).key
        const settle = (lines: unknown[], who: typeof user = user) => ms.settleOrder(tx, orderId, ms.settleSchema.parse({ lines }), who)
        const refusal = async (lines: unknown[], who: typeof user = user) => {
          let r = ''
          await settle(lines, who).catch((e) => (r = codeOf(e)))
          return r
        }
        check('more than is left to explain is refused', (await refusal([{ key: dKey, returnedQty: 200, warehouseId: fabStore.id }])) === 'OVER_SETTLE')
        check('…returned needs the store it came back into', (await refusal([{ key: dKey, returnedQty: 10 }])) === 'STORE_NEEDED')
        check('…and a store of ours, not the job worker’s', (await refusal([{ key: dKey, returnedQty: 10, warehouseId: jwStore }])) === 'NOT_OUR_STORE')
        check('…consumed beyond the allowance needs why', (await refusal([{ key: dKey, consumedQty: 10, consumedReason: 'x' }])) === 'CONSUMED_REASON')
        check('…short needs why: a reason, or one typed', (await refusal([{ key: dKey, lostQty: 10, lostReason: 'ab' }])) === 'SHORT_REASON')
        check('…a material that did not go out here is refused', (await refusal([{ key: 'nope|OWNED|', returnedQty: 1, warehouseId: fabStore.id }])) === 'NOT_SENT_HERE')
        check('…writing off needs someone who approves stock', (await refusal([{ key: dKey, consumedQty: 10, consumedReason: 'Shade cut-outs' }], clerk)) === 'NEEDS_APPROVAL')
        check('…and not the person who sent the challan', (await refusal([{ key: dKey, consumedQty: 10, consumedReason: 'Shade cut-outs' }])) === 'SAME_PERSON')

        // The used part alone: anyone may book it.
        const first = await settle([], clerk)
        check('settled with nothing said: what the pieces back used is booked, one receipt a challan', first.written.length === challans.length && first.used.some((u) => u.name === denim.name && near(u.qty, 1299.3)) && !first.lost.length, first)
        const marks = await tx.jobWorkReturn.findMany({ where: { challanId: { in: challans.map((c) => c.id) }, settlement: true }, select: { settlement: true, lines: { select: { usedQty: true, consumedQty: true } } } })
        check('…flagged as settlements, the used kept apart on the line', marks.length === challans.length && marks.every((r) => r.settlement && r.lines.every((l) => Number(l.usedQty) > 0 && near(Number(l.consumedQty), Number(l.usedQty)))), marks)
        v = await ms.orderSettleView(tx, orderId)
        check('…now nothing more to book as used: 120.7 m denim and 1,560 buttons left to explain', near(mat(v, denim.id).toBook, 0) && near(mat(v, denim.id).usedBooked, 1299.3) && near(mat(v, denim.id).leftToExplain, 120.7) && near(mat(v, button.id).leftToExplain, bSent - 7680), mat(v, denim.id))
        check('…the settlement shows on the window', v.settlements.length === challans.length, v.settlements)
        refused = ''
        await settle([], clerk).catch((e) => (refused = codeOf(e)))
        check('…settled again with nothing said: refused, something is left to say', refused === 'NOTHING_TO_SETTLE', refused)

        // The rest, by someone else who approves stock.
        const [fab0, trim0] = [await stockOf(denim.id, fabStore.id), await stockOf(button.id, trimStore.id)]
        const rest = await settle(
          [
            { key: dKey, returnedQty: 50, warehouseId: fabStore.id, consumedQty: 20.7, consumedReason: 'Shade cut-outs at the unit', lostQty: 50, lostReasonId: shortThere.id },
            { key: bKey, returnedQty: bSent - 7680, warehouseId: trimStore.id },
          ],
          approver,
        )
        check('the rest settled: 50 m back, 20.7 m consumed, 50 m short that they pay for, the buttons back', near(rest.returned.find((x) => x.name === denim.name)?.qty, 50) && near(rest.consumed[0]?.qty, 20.7) && near(rest.lost[0]?.qty, 50) && rest.theyPay && rest.reasons.includes('Lost or short at job worker'), rest)
        const ch2 = await tx.jobWorkChallan.findMany({ where: { orderId }, select: { status: true } })
        check('…the challans close: nothing left out', ch2.every((c) => c.status === 'CLOSED'), ch2)
        check('…50 m denim and the buttons are back in our stores', near((await stockOf(denim.id, fabStore.id)) - fab0, 50) && near((await stockOf(button.id, trimStore.id)) - trim0, bSent - 7680))
        check('…nothing of it is left at the job worker', near((await stockOf(denim.id, jwStore)) - held0.d, 0) && near((await stockOf(button.id, jwStore)) - held0.b, 0), { d: await stockOf(denim.id, jwStore), b: await stockOf(button.id, jwStore), held0 })
        const lostProp = await tx.jobWorkProposal.findFirst({ where: { orderId, kind: 'LOST', status: 'OPEN' }, select: { id: true, qty: true, valuePerUnit: true } })
        // At what it left the job worker's floor (the hub's rule); with nothing else of theirs there, what it went out at.
        const restIds = (await tx.jobWorkReturn.findMany({ where: { returnNumber: { in: rest.written.map((w) => w.returnNumber) } }, select: { id: true } })).map((r) => r.id)
        const leftAt = await tx.stockLedger.findMany({ where: { referenceId: { in: restIds }, itemId: denim.id, warehouseId: jwStore, outQty: { gt: 0 } }, select: { outQty: true, unitRate: true } })
        const leftRate = leftAt.reduce((t, r) => t + Number(r.outQty) * Number(r.unitRate ?? 0), 0) / Math.max(1e-9, leftAt.reduce((t, r) => t + Number(r.outQty), 0))
        check(
          '…the short is proposed to them at what the denim left their floor at (what it went out at, when they hold nothing else)',
          !!lostProp && near(Number(lostProp.qty), 50) && Math.abs(Number(lostProp.valuePerUnit) - leftRate) < 0.01 && (Math.abs(held0.d) > 0.0005 || near(Number(lostProp.valuePerUnit), rate(v, denim.id))),
          { lostProp, leftRate, wentOutAt: rate(v, denim.id), held0 },
        )
        const consumedLine = await tx.jobWorkReturnLine.findFirst({ where: { jobWorkReturn: { settlement: true, challan: { orderId } }, wastedQty: { gt: 0 } }, select: { wastedQty: true, actualUseReason: true } })
        check('…the consumed carries its reason on the line', !!consumedLine && near(Number(consumedLine.wastedQty), 20.7) && consumedLine.actualUseReason === 'Shade cut-outs at the unit', consumedLine)
        v = await ms.orderSettleView(tx, orderId)
        check('the window now: everything accounted for', v.materials.every((m) => near(m.leftToExplain, 0) && near(m.stillOut, 0)), v.materials)
        const tab = await moJobWork(tx, mo.id)
        const row = tab.rows.find((r) => r.settleOrderId === orderId)
        check('the MO’s Job Work tab: Settle on the order’s row, with its Service Purchase Order', !!row && row.servicePo?.id === spoId, tab.rows.map((r) => ({ s: r.settleOrderId, po: r.servicePo })))

        // ── The bill, against the Service Purchase Order ──────────────────────────────────────────────────
        await prefs()
        const unbilled = (await unbilledCharges(tx, w1.id)).filter((c) => c.orderId === orderId)
        check('Book bill lists the 549 garments charged, by garment', unbilled.reduce((t, c) => t + c.unbilled, 0) === 549 && unbilled.every((c) => c.item?.uom?.symbol === 'pcs'), unbilled)
        const billed = await bookJobWorkBill(tx, jobWorkBillSchema.parse({ jobWorkerId: w1.id, supplierInvoiceNo: `JWB-${stamp}`, supplierInvoiceDate: new Date(), lines: unbilled.map((c) => ({ chargeId: c.id, qty: c.unbilled, rate: 120 })) }), user)
        const billLines = billed.kind === 'BILL' ? await tx.purchaseInvoiceLine.findMany({ where: { billId: billed.bill.id }, select: { poLineId: true, qty: true } }) : []
        check('…the bill is booked on the Service Purchase Order’s line', billed.kind === 'BILL' && billLines.length === unbilled.length && billLines.every((l) => l.poLineId === spoLineId), billLines)
        const spo2 = await tx.purchaseOrderLine.findUniqueOrThrow({ where: { id: spoLineId }, select: { qty: true, pendingQty: true } })
        check('…which shows 549 of its 1,100 billed', Number(spo2.qty) === 1100 && near(Number(spo2.pendingQty), 551), spo2)

        // ── Debit notes ───────────────────────────────────────────────────────────────────────────────────
        await prefs()
        const lostNote = await raiseDebitNote(tx, raiseSchema.parse({ proposalIds: [lostProp!.id] }), other.id)
        const ln = await tx.purchaseNote.findUniqueOrThrow({ where: { id: lostNote.id }, select: { poId: true, supplierId: true, lines: { select: { itemId: true, qty: true } } } })
        check('the short raised as a debit note: the denim, filed against the Service Purchase Order', ln.poId === spoId && ln.supplierId === w1.id && ln.lines.length === 1 && ln.lines[0].itemId === denim.id && near(Number(ln.lines[0].qty), 50), ln)
        await prefs()
        const rejNote = await raiseDebitNote(tx, raiseSchema.parse({ proposalIds: [rejProp!.id] }), other.id)
        const rn = await tx.purchaseNote.findUniqueOrThrow({ where: { id: rejNote.id }, select: { poId: true, lines: { select: { itemId: true, qty: true, unitPrice: true } } } })
        check('the rejected garments raised: charged as the garment, at its material value', rn.poId === spoId && rn.lines.length === 1 && rn.lines[0].itemId === fg.id && Number(rn.lines[0].qty) === 6 && near(Number(rn.lines[0].unitPrice), pieceValue), rn)

        // ── The customer's material ───────────────────────────────────────────────────────────────────────
        refused = ''
        await createCustomerReturn(tx, createCustomerReturnSchema.parse({ customerId: customer.id, moId: mo.id, warehouseId: fabStore.id, reason: 'OTHER', notes: 'test', lines: [{ itemId: denim.id, qty: 1 }] }), admin.id).catch((e) => (refused = codeOf(e)))
        check('a customer return naming an order that is not theirs is refused', refused === 'MO_NOT_THEIRS', refused)
        const cm = await moCustomerMaterial(tx, mo.id)
        check('an order for stock has no customer’s material to reconcile', cm.customer === null && cm.rows.length === 0, cm)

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
