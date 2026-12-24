/**
 * Test data for contractors working their own bundles (docs/16 Phase 3, S5,
 * E28–E30; e2e/api/contractor-bundles-test.mjs and e2e/browser/floor-scan.mjs),
 * on the DEMO database only. Two orders, each cut and with a stitching step:
 *
 *   - the first names BUNDLE_CONTRACTOR on its stitching step: two bundles on
 *     their way there on one card, one counted in and in hand there;
 *   - the second names BUNDLE_OTHER: one bundle on its way to their step.
 *
 * Everything is named ZZTEST and stays on the demo, like the other e2e data.
 * Never VHAGAR. Prints what the tests need, as JSON.
 *
 *   BUNDLE_CONTRACTOR=<id> BUNDLE_OTHER=<id> npx tsx ../../tools/e2e-bundle-setup.ts
 */
import { prisma } from '../packages/database/src/index'
import { createSalesOrderSchema, prepareOrder } from '../apps/api/src/routes/sales.routes'
import { createMo, createMoSchema, releaseMo } from '../apps/api/src/routes/production.routes'
import { applyRouting } from '../apps/api/src/services/route.service'
import { createCutting, cuttingSchema } from '../apps/api/src/services/cutting.service'
import { dispatchSchema, receive, receiveSchema } from '../apps/api/src/services/floor.service'
// Stickers scanned before each send, as on the floor (Step 1): this is not about stickers.
import { dispatchScanned as dispatch } from './testStickers'
import { approvedBom } from './testBom'

async function main() {
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_demo') throw new Error(`Refusing to write test data: ${db} is not lderp_demo.`)
  const mine = process.env.BUNDLE_CONTRACTOR
  const other = process.env.BUNDLE_OTHER
  if (!mine || !other) throw new Error('Say BUNDLE_CONTRACTOR and BUNDLE_OTHER (two contractor ids).')
  const stamp = Date.now().toString(36).toUpperCase()
  const style = (await prisma.style.findUnique({ where: { code: 'LD-SH-2601' }, include: { sizeGroup: { include: { sizes: true } } } }))!
  const fgTemplate = (await prisma.item.findUnique({ where: { code: 'FG-SHRT-001' } }))!
  const fabric = (await prisma.item.findUnique({ where: { code: 'FAB-COT-001' } }))!
  const cust = (await prisma.customer.findFirst({ where: { isActive: true, isBlacklisted: false, NOT: { name: { contains: 'vhagar', mode: 'insensitive' } }, OR: [{ shippingStateCode: { not: null } }, { billingStateCode: { not: null } }] } }))!
  const brand = (await prisma.brand.findFirst({ where: { isActive: true, type: 'LD_COTTON_MILLS', NOT: { name: { contains: 'vhagar', mode: 'insensitive' } } }, orderBy: { name: 'asc' } }))!
  const store = (await prisma.warehouse.findFirstOrThrow({ where: { isActive: true, departmentId: null } }))
  const user = await prisma.user.findFirstOrThrow({ where: { email: 'zztest.admin@ldcottonmills.com' } })
  const cutOp = await prisma.operation.findFirstOrThrow({ where: { kind: 'CUTTING', isActive: true } })
  const sewOp = await prisma.operation.findFirstOrThrow({ where: { kind: 'STITCHING', isActive: true } })
  // A step after stitching on our own floor, so a bundle in hand at stitching can be sent on.
  const nextOp = await prisma.operation.findFirst({ where: { isActive: true, kind: { notIn: ['CUTTING', 'STITCHING', 'QC'] }, departmentId: { not: sewOp.departmentId } }, orderBy: { name: 'asc' } })
  const S = [...style.sizeGroup!.sizes].sort((a, b) => a.sequence - b.sequence)[0]

  const out = await prisma.$transaction(
    async (tx) => {
      // The contractors take on stitching, so the floor's pick lists offer them.
      for (const id of [mine, other]) {
        const c = await tx.contractor.findUniqueOrThrow({ where: { id }, select: { operationIds: true } })
        if (!c.operationIds.includes(sewOp.id)) await tx.contractor.update({ where: { id }, data: { operationIds: { push: sewOp.id } } })
      }
      const order = async (n: string, qty: number, contractorId: string) => {
        const color = `ZZTEST Bundles ${n} ${stamp}`
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: color } } })
        await approvedBom(tx, style.id, color)
        const fg = await tx.item.create({
          data: { code: `ZZTEST-FGB${n}-${stamp}`, name: `ZZTEST bundle shirt ${n}`, type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 250, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId },
        })
        const plan = [{ sizeId: S.id, qty }]
        const { header, lines } = await prepareOrder(tx, createSalesOrderSchema.parse({ customerId: cust.id, brandId: brand.id, lines: [{ itemId: fg.id, color, totalQty: qty, unitPrice: 300, sizes: plan }] }))
        const so = await tx.salesOrder.create({ data: { ...header, soNumber: `ZZTEST-SOB${n}-${stamp}`, status: 'CONFIRMED', createdById: user.id, lines: { create: lines } }, include: { lines: true } })
        const routing = await tx.routing.create({
          data: {
            code: `ZZTEST-RTB${n}-${stamp}`,
            name: `ZZTEST-RTB${n}-${stamp}`,
            styleId: style.id,
            steps: {
              create: [
                { sequence: 1, operationId: cutOp.id, departmentId: cutOp.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false },
                { sequence: 2, operationId: sewOp.id, departmentId: sewOp.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false, contractorId },
                ...(nextOp ? [{ sequence: 3, operationId: nextOp.id, departmentId: nextOp.departmentId, execution: 'IN_HOUSE' as const, skip: 'WITH_APPROVAL' as const, isQcStep: false }] : []),
              ],
            },
          },
        })
        const draft = await createMo(tx, createMoSchema.parse({ soId: so.id, lines: [{ soLineId: so.lines[0].id, sizes: plan }] }), user.id)
        await applyRouting(tx, draft.id, routing.id)
        const mo = await releaseMo(tx, draft.id)
        const [cut, sew] = await tx.mOStep.findMany({ where: { moId: mo.id }, orderBy: { sequence: 'asc' } })
        await tx.materialRequisition.create({
          data: { mrNumber: `ZZTEST-MRB${n}-${stamp}`, moId: mo.id, departmentId: cutOp.departmentId, status: 'APPROVED', lines: { create: [{ itemId: fabric.id, requestedQty: 50, issuedQty: 50, warehouseId: store.id }] } },
        })
        const lay = await createCutting(tx, mo.id, cuttingSchema.parse({ fabricItemId: fabric.id, fabricUsed: qty / 2, sizes: [{ sizeId: S.id, qty }], bundleSize: 10 }), user.id)
        const bundles = await tx.productionBundle.findMany({ where: { cuttingOrderId: lay.id }, orderBy: { bundleNo: 'asc' }, select: { id: true, code: true, qty: true } })
        const send = async (list: typeof bundles) => {
          await dispatch(tx, mo.id, dispatchSchema.parse({ fromStepId: cut.id, toStepId: sew.id, lines: list.map((b) => ({ bundleId: b.id, qty: b.qty })) }), user.id)
          return tx.processTransfer.findFirstOrThrow({ where: { moId: mo.id }, orderBy: { createdAt: 'desc' }, include: { lines: { include: { bundle: { select: { code: true } } } } } })
        }
        return { mo, sew, bundles, send }
      }

      // Theirs: B1 and B2 on their way on one card; B3 counted in and in hand.
      const a = await order('A', 30, mine)
      const coming = await a.send(a.bundles.slice(0, 2))
      const inHand = await a.send([a.bundles[2]])
      await receive(tx, inHand.id, receiveSchema.parse({ lines: inHand.lines.map((l) => ({ lineId: l.id, qty: l.dispatchedQty })) }), user.id)
      // Another contractor's: one bundle on its way to their step.
      const b = await order('B', 10, other)
      const others = await b.send(b.bundles)
      const card = await tx.jobCard.findFirst({ where: { moId: a.mo.id }, select: { id: true } })
      return {
        moId: a.mo.id,
        moNumber: a.mo.moNumber,
        jobCardId: card?.id ?? null,
        sendsOn: !!nextOp,
        stepId: a.sew.id,
        step: a.sew.name,
        transfer: { id: coming.id, number: coming.transferNumber, lines: coming.lines.map((l) => ({ id: l.id, bundleId: l.bundleId, code: l.bundle.code, qty: l.dispatchedQty })) },
        held: { bundleId: a.bundles[2].id, code: a.bundles[2].code, qty: a.bundles[2].qty },
        other: { moId: b.mo.id, stepId: b.sew.id, transferId: others.id, lineId: others.lines[0].id, bundleId: others.lines[0].bundleId, code: others.lines[0].bundle.code },
      }
    },
    { timeout: 120_000, maxWait: 20_000 },
  )
  console.log(JSON.stringify(out))
}

main()
  .catch((e) => {
    console.error(String((e as Error).stack ?? e).replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'))
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
