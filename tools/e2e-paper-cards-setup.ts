/**
 * Test data for the paper path in a browser (docs/16 §22, Phase 8; e2e/browser/paper-cards.mjs), on
 * the DEMO database only: a stitching contractor, an order cut into three bundles of 10 (two of one
 * size, one of another) sent to stitching on one card, its stitching step naming the contractor, and
 * a cutting issue still with the cutter, for the lay sheet. Everything is named ZZTEST and stays on
 * the demo, like the other e2e data. Never VHAGAR. Prints what the test needs, as JSON.
 *
 *   npx tsx ../../tools/e2e-paper-cards-setup.ts
 */
import { prisma } from '../packages/database/src/index'
import { createSalesOrderSchema, prepareOrder } from '../apps/api/src/routes/sales.routes'
import { createMo, createMoSchema, releaseMo } from '../apps/api/src/routes/production.routes'
import { applyRouting } from '../apps/api/src/services/route.service'
import { createCutting, cuttingSchema } from '../apps/api/src/services/cutting.service'
import { dispatchSchema } from '../apps/api/src/services/floor.service'
// Stickers scanned before each send, as on the floor (Step 1): this is not about stickers.
import { dispatchScanned as dispatch } from './testStickers'
import { approvedBom } from './testBom'

async function main() {
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_demo') throw new Error(`Refusing to write test data: ${db} is not lderp_demo.`)
  const stamp = Date.now().toString(36).toUpperCase()
  const style = (await prisma.style.findUnique({ where: { code: 'LD-SH-2601' }, include: { sizeGroup: { include: { sizes: true } } } }))!
  const fgTemplate = (await prisma.item.findUnique({ where: { code: 'FG-SHRT-001' } }))!
  const fabric = (await prisma.item.findUnique({ where: { code: 'FAB-COT-001' } }))!
  const cust = (await prisma.customer.findFirst({ where: { isActive: true, isBlacklisted: false, NOT: { name: { contains: 'vhagar', mode: 'insensitive' } }, OR: [{ shippingStateCode: { not: null } }, { billingStateCode: { not: null } }] } }))!
  const brand = (await prisma.brand.findFirst({ where: { isActive: true, type: 'LD_COTTON_MILLS', NOT: { name: { contains: 'vhagar', mode: 'insensitive' } } }, orderBy: { name: 'asc' } }))!
  const store = await prisma.warehouse.findFirstOrThrow({ where: { isActive: true, departmentId: null } })
  const user = await prisma.user.findFirstOrThrow({ where: { email: 'zztest.admin@ldcottonmills.com' } })
  const cutOp = await prisma.operation.findFirstOrThrow({ where: { kind: 'CUTTING', isActive: true } })
  const sewOp = await prisma.operation.findFirstOrThrow({ where: { kind: 'STITCHING', isActive: true } })
  const [SA, SB] = [...style.sizeGroup!.sizes].sort((a, b) => a.sequence - b.sequence)

  const out = await prisma.$transaction(
    async (tx) => {
      // The floor's days are the company's (Settings → Company): the demo's is India's, set once if empty.
      if (!(await tx.company.findFirst({ select: { timeZone: true } }))?.timeZone) await tx.company.updateMany({ data: { timeZone: 'Asia/Kolkata' } })
      const count = await tx.contractor.count()
      const contractor = await tx.contractor.create({ data: { code: `ZZP-${stamp}`.slice(0, 20), name: `ZZTEST Paper stitcher ${stamp}`, operationIds: [sewOp.id] } })
      const color = `ZZTEST Paper ${stamp}`
      await tx.style.update({ where: { id: style.id }, data: { colors: { push: color } } })
      await approvedBom(tx, style.id, color)
      const fg = await tx.item.create({
        data: { code: `ZZTEST-FGP-${stamp}`, name: 'ZZTEST paper card shirt', type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 250, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId },
      })
      const plan = [{ sizeId: SA.id, qty: 20 }, { sizeId: SB.id, qty: 10 }]
      const { header, lines } = await prepareOrder(tx, createSalesOrderSchema.parse({ customerId: cust.id, brandId: brand.id, lines: [{ itemId: fg.id, color, totalQty: 30, unitPrice: 300, sizes: plan }] }))
      const so = await tx.salesOrder.create({ data: { ...header, soNumber: `ZZTEST-SOP-${stamp}`, status: 'CONFIRMED', createdById: user.id, lines: { create: lines } }, include: { lines: true } })
      const routing = await tx.routing.create({
        data: {
          code: `ZZTEST-RTP-${stamp}`,
          name: `ZZTEST-RTP-${stamp}`,
          styleId: style.id,
          steps: {
            create: [
              { sequence: 1, operationId: cutOp.id, departmentId: cutOp.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false },
              { sequence: 2, operationId: sewOp.id, departmentId: sewOp.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false, contractorId: contractor.id },
            ],
          },
        },
      })
      const draft = await createMo(tx, createMoSchema.parse({ soId: so.id, lines: [{ soLineId: so.lines[0].id, sizes: plan }] }), user.id)
      await applyRouting(tx, draft.id, routing.id)
      const mo = await releaseMo(tx, draft.id)
      const [cut, sew] = await tx.mOStep.findMany({ where: { moId: mo.id }, orderBy: { sequence: 'asc' } })
      await tx.materialRequisition.create({
        data: { mrNumber: `ZZTEST-MRP-${stamp}`, moId: mo.id, departmentId: cutOp.departmentId, status: 'APPROVED', lines: { create: [{ itemId: fabric.id, requestedQty: 50, issuedQty: 50, warehouseId: store.id }] } },
      })
      const lay = await createCutting(tx, mo.id, cuttingSchema.parse({ fabricItemId: fabric.id, fabricUsed: 15, sizes: plan, bundleSize: 10 }), user.id)
      const bundles = await tx.productionBundle.findMany({ where: { cuttingOrderId: lay.id }, orderBy: { bundleNo: 'asc' }, select: { id: true, code: true, qty: true, sizeId: true } })
      const sent = await dispatch(tx, mo.id, dispatchSchema.parse({ fromStepId: cut.id, toStepId: sew.id, lines: bundles.map((b) => ({ bundleId: b.id, qty: b.qty })) }), user.id)
      const issue = await tx.cuttingOrder.create({
        data: { cutOrderNumber: `ZZTEST-CUTP-${stamp}`, moId: mo.id, plannedPieces: 10, status: 'IN_PROGRESS', cutterName: contractor.name, fabricItemId: fabric.id, moLineId: (await tx.mOLine.findFirstOrThrow({ where: { moId: mo.id } })).id, ratio: `${SA.code}1` },
      })
      const card = await tx.jobCard.findFirst({ where: { moId: mo.id }, select: { id: true } })
      return {
        contractors: count + 1,
        contractor: { id: contractor.id, code: contractor.code, name: contractor.name },
        moId: mo.id,
        moNumber: mo.moNumber,
        jobCardId: card?.id ?? null,
        stepId: sew.id,
        step: sew.name,
        transfer: { id: sent.transfer.id, number: sent.transfer.transferNumber },
        bundles: bundles.map((b) => ({ id: b.id, code: b.code, qty: b.qty, size: b.sizeId === SA.id ? SA.code : SB.code })),
        sizeA: { id: SA.id, code: SA.code },
        issue: { id: issue.id, number: issue.cutOrderNumber },
      }
    },
    { timeout: 120_000, maxWait: 20_000 },
  )
  console.log(JSON.stringify(out))
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
