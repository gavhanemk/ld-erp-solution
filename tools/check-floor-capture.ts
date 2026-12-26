/**
 * Floor events say who did the work, whether the bundle was scanned, and the
 * phone's clock (docs/16 R23, Phase 3). On a database on this machine only, in
 * one transaction that is rolled back: an order with two steps, cutting and a
 * stitching step, each with a contractor from the master. From apps/api:
 *
 *   npx tsx ../../tools/check-floor-capture.ts
 *
 * Checks: a cut with nobody named records the cutting step's contractor; one
 * with a contractor picked records that one, scanned, with the phone's time; a
 * send records the contractor picked; a count-in with nobody named records the
 * receiving step's contractor; the user who saved it is kept beside (R37).
 */
import { prisma } from '../packages/database/src/index'
import { createSalesOrderSchema, prepareOrder } from '../apps/api/src/routes/sales.routes'
import { createMo, createMoSchema, releaseMo } from '../apps/api/src/routes/production.routes'
import { applyRouting } from '../apps/api/src/services/route.service'
import { createCutting, cuttingSchema } from '../apps/api/src/services/cutting.service'
import { dispatchSchema, receive, receiveSchema } from '../apps/api/src/services/floor.service'
// Stickers scanned before each send, as on the floor (Step 1): this check is not about stickers.
import { dispatchScanned as dispatch } from './testStickers'
import { contractorLabel } from '../apps/api/src/services/sticker/floorCapture'
import { runAs } from '../apps/api/src/lib/requestContext'
import { approvedBom } from './testBom'

let pass = 0, fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 300)}` : ''}`)
}
const ROLLBACK = new Error('ROLLBACK')
const local = ['DATABASE_URL', 'DIRECT_URL'].every((n) => {
  const u = process.env[n]
  if (!u) return n === 'DIRECT_URL'
  try {
    return ['localhost', '127.0.0.1'].includes(new URL(u).hostname)
  } catch {
    return false
  }
})

async function main() {
  if (!local) {
    console.log('SKIP  it writes (and rolls back), so it runs only against a database on this machine')
    return
  }
  const stamp = Date.now().toString(36).toUpperCase()
  // A style of the brand the order is made under (one order carries one brand): our own LD Cotton Mills brands, the first
  // by name as the brand below, oldest first so the pick does not hang on row order.
  const style = await prisma.style.findFirstOrThrow({
    where: { sizeGroup: { sizes: { some: {} } }, OR: [{ brandId: null }, { brand: { is: { isActive: true, type: 'LD_COTTON_MILLS', NOT: { name: { contains: 'vhagar', mode: 'insensitive' } } } } }] },
    orderBy: [{ brand: { name: 'asc' } }, { createdAt: 'asc' }],
    include: { sizeGroup: { include: { sizes: true } } },
  })
  const fgTemplate = await prisma.item.findFirstOrThrow({ where: { type: 'FINISHED_GOOD', isActive: true } })
  // A database whose finished goods carry no GST rate (a copy of live): the test item takes one of its rates.
  const anyRate = fgTemplate.taxRateId ? null : await prisma.taxRate.findFirst({ orderBy: { rate: 'desc' }, select: { id: true } })
  const fabric = await prisma.item.findFirstOrThrow({ where: { isActive: true, type: 'RAW_MATERIAL' } })
  const cust = await prisma.customer.findFirstOrThrow({ where: { isActive: true, isBlacklisted: false, NOT: { name: { contains: 'vhagar', mode: 'insensitive' } }, OR: [{ shippingStateCode: { not: null } }, { billingStateCode: { not: null } }] } })
  const brand = await prisma.brand.findFirst({ where: { isActive: true, type: 'LD_COTTON_MILLS', NOT: { name: { contains: 'vhagar', mode: 'insensitive' } } }, orderBy: { name: 'asc' } })
  const company = await prisma.company.findFirstOrThrow({ select: { id: true } })
  const store = await prisma.warehouse.findFirstOrThrow({ where: { isActive: true, departmentId: null } })
  const user = await prisma.user.findFirstOrThrow({ where: { status: 'ACTIVE' } })
  const cutOp = await prisma.operation.findFirstOrThrow({ where: { kind: 'CUTTING', isActive: true } })
  const sewOp = await prisma.operation.findFirstOrThrow({ where: { kind: 'STITCHING', isActive: true } })
  const S = [...style.sizeGroup!.sizes].sort((a, b) => a.sequence - b.sequence)[0]

  try {
    await prisma.$transaction(
      async (tx) => {
        const conCut = await tx.contractor.create({ data: { code: `ZZK${stamp}`, name: `ZZ Cut ${stamp}`, operationIds: [cutOp.id] } })
        const conPick = await tx.contractor.create({ data: { code: `ZZP${stamp}`, name: `ZZ Picked ${stamp}`, operationIds: [cutOp.id] } })
        const conSew = await tx.contractor.create({ data: { code: `ZZS${stamp}`, name: `ZZ Sew ${stamp}`, operationIds: [sewOp.id] } })
        const brandId = brand?.id ?? (await tx.brand.create({ data: { companyId: company.id, name: `ZZ Capture ${stamp}`, code: `ZZ${stamp.slice(-4)}`, docPrefix: `ZZ${stamp.slice(-2)}`, type: 'LD_COTTON_MILLS' } })).id
        const color = `ZZ Capture ${stamp}`
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: color } } })
        await approvedBom(tx, style.id, color)
        const fg = await tx.item.create({
          data: { code: `ZZ-FGC-${stamp}`, name: 'Capture test shirt', type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 250, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId ?? anyRate?.id ?? null },
        })
        const { header, lines } = await prepareOrder(tx, createSalesOrderSchema.parse({ customerId: cust.id, brandId, lines: [{ itemId: fg.id, color, totalQty: 30, unitPrice: 300, sizes: [{ sizeId: S.id, qty: 30 }] }] }))
        const so = await tx.salesOrder.create({ data: { ...header, soNumber: `ZZ-SOC-${stamp}`, status: 'CONFIRMED', createdById: user.id, lines: { create: lines } }, include: { lines: true } })
        const routing = await tx.routing.create({
          data: {
            code: `ZZ-RTC-${stamp}`,
            name: `ZZ-RTC-${stamp}`,
            styleId: style.id,
            steps: {
              create: [
                { sequence: 1, operationId: cutOp.id, departmentId: cutOp.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false, contractorId: conCut.id },
                { sequence: 2, operationId: sewOp.id, departmentId: sewOp.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false, contractorId: conSew.id },
              ],
            },
          },
        })
        const draft = await createMo(tx, createMoSchema.parse({ soId: so.id, lines: [{ soLineId: so.lines[0].id, sizes: [{ sizeId: S.id, qty: 30 }] }] }), user.id)
        await applyRouting(tx, draft.id, routing.id)
        const mo = await releaseMo(tx, draft.id)
        const steps = await tx.mOStep.findMany({ where: { moId: mo.id }, orderBy: { sequence: 'asc' } })
        check('the order copies each step’s contractor from the routing', steps[0].contractorId === conCut.id && steps[1].contractorId === conSew.id, steps.map((x) => x.contractorId))
        await tx.materialRequisition.create({
          data: { mrNumber: `ZZ-MRC-${stamp}`, moId: mo.id, departmentId: cutOp.departmentId, status: 'APPROVED', lines: { create: [{ itemId: fabric.id, requestedQty: 50, issuedQty: 50, warehouseId: store.id }] } },
        })

        // A cut with nobody named: the cutting step's contractor (R23's default).
        const cut1 = await createCutting(tx, mo.id, cuttingSchema.parse({ fabricItemId: fabric.id, fabricUsed: 5, sizes: [{ sizeId: S.id, qty: 10 }], bundleSize: 10 }), user.id)
        const e1 = await tx.wipEvent.findFirstOrThrow({ where: { cuttingOrderId: cut1.id, type: 'CUT' } })
        check("a cut with nobody named records the cutting step's contractor, and who saved it", e1.contractorId === conCut.id && e1.contractorSource === 'PLANNED' && e1.createdById === user.id && e1.scanned === false && e1.capturedAt === null, e1)
        // A cut with a contractor picked, scanned, with the phone's clock.
        const phoneTime = new Date(Date.now() - 90_000)
        const cut2 = await createCutting(
          tx,
          mo.id,
          cuttingSchema.parse({ fabricItemId: fabric.id, fabricUsed: 5, sizes: [{ sizeId: S.id, qty: 10 }], bundleSize: 10, contractorId: conPick.id, scanned: true, capturedAt: phoneTime.toISOString() }),
          user.id,
        )
        const e2 = await tx.wipEvent.findFirstOrThrow({ where: { cuttingOrderId: cut2.id, type: 'CUT' } })
        check('a cut with a contractor picked records that one, scanned, with the phone’s clock (R37)', e2.contractorId === conPick.id && e2.contractorSource === 'PICKED' && e2.scanned && e2.capturedAt?.getTime() === phoneTime.getTime() && e2.createdById === user.id, e2)

        // A send with a contractor picked; the count-in at stitching with nobody named.
        const bundle = await tx.productionBundle.findFirstOrThrow({ where: { cuttingOrderId: cut1.id } })
        const sent = await dispatch(tx, mo.id, dispatchSchema.parse({ fromStepId: steps[0].id, toStepId: steps[1].id, lines: [{ bundleId: bundle.id, qty: bundle.qty }], contractorId: conPick.id, scanned: true }), user.id)
        const transferId = (sent as { id?: string }).id ?? (await tx.processTransfer.findFirstOrThrow({ where: { moId: mo.id }, orderBy: { createdAt: 'desc' } })).id
        const e3 = await tx.wipEvent.findFirstOrThrow({ where: { transferId, type: 'DISPATCH' } })
        check('a send records the contractor picked, scanned', e3.contractorId === conPick.id && e3.contractorSource === 'PICKED' && e3.scanned, e3)
        // A send with nobody named is the sending step's work, though it is filed under the step it goes to.
        const other = await tx.productionBundle.findFirstOrThrow({ where: { cuttingOrderId: cut2.id } })
        const sent2 = await dispatch(tx, mo.id, dispatchSchema.parse({ fromStepId: steps[0].id, toStepId: steps[1].id, lines: [{ bundleId: other.id, qty: other.qty }] }), user.id)
        const t2 = (sent2 as { transfer?: { id: string } }).transfer?.id ?? (await tx.processTransfer.findFirstOrThrow({ where: { moId: mo.id }, orderBy: { createdAt: 'desc' } })).id
        const e3b = await tx.wipEvent.findFirstOrThrow({ where: { transferId: t2, type: 'DISPATCH' } })
        check("a send with nobody named records the sending step's contractor, not the receiving one's", e3b.contractorId === conCut.id && e3b.contractorSource === 'PLANNED', e3b)
        const line = await tx.processTransferLine.findFirstOrThrow({ where: { transferId } })
        await receive(tx, transferId, receiveSchema.parse({ lines: [{ lineId: line.id, qty: line.dispatchedQty }] }), user.id)
        const e4 = await tx.wipEvent.findFirstOrThrow({ where: { transferId, type: 'RECEIVE' } })
        check("a count-in with nobody named records the receiving step's contractor", e4.contractorId === conSew.id && e4.contractorSource === 'PLANNED' && e4.scanned === false, e4)
        // Reports tell the planned contractor apart (owner, 12 Dec 2026).
        const named = { contractor: { code: conCut.code, name: conCut.name } }
        check('a planned contractor reads "planned, not confirmed"; a picked or signed-in one reads as the name', contractorLabel({ ...named, contractorSource: 'PLANNED' }) === `${conCut.code} ${conCut.name} (planned, not confirmed)` && contractorLabel({ ...named, contractorSource: 'PICKED' }) === `${conCut.code} ${conCut.name}` && contractorLabel({ ...named, contractorSource: 'SIGNED_IN' }) === `${conCut.code} ${conCut.name}`)
        // A contractor's own login records itself, whatever the request names (SIGNED_IN).
        const cut3 = await runAs(
          user.id,
          () => createCutting(tx, mo.id, cuttingSchema.parse({ fabricItemId: fabric.id, fabricUsed: 5, sizes: [{ sizeId: S.id, qty: 10 }], bundleSize: 10, contractorId: conPick.id }), user.id),
          conCut.id,
        )
        const e5 = await tx.wipEvent.findFirstOrThrow({ where: { cuttingOrderId: cut3.id, type: 'CUT' } })
        check("on a contractor's own login the event is theirs, signed in, even when the request names another", e5.contractorId === conCut.id && e5.contractorSource === 'SIGNED_IN', e5)
        throw ROLLBACK
      },
      { timeout: 120_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  check('nothing the check made was kept', (await prisma.contractor.count({ where: { code: { contains: stamp } } })) === 0)
}

main()
  .catch((e) => {
    console.error(String((e as Error).stack ?? e).replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'))
    fail++
  })
  .finally(async () => {
    console.log(`\n${pass} passed, ${fail} failed`)
    await prisma.$disconnect()
    process.exit(fail ? 1 : 0)
  })
