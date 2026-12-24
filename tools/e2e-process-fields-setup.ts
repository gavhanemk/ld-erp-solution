/**
 * Test data for the Phase 4 screens in a browser (e2e/browser/process-fields.mjs),
 * on the DEMO database only: a washing process recording recipe, load no. and
 * shrinkage with the work and "Dried" when sent on (docs/16 R31, S8), and an
 * order cut, stitched and counted in at washing, three bundles of 10 in hand
 * there. With PROCESS_CONTRACTOR=<id>, washing is that contractor's step, so
 * the bundles show on their My Work. Everything is named ZZTEST and stays on
 * the demo, like the other e2e data. Never VHAGAR. Prints what the test needs, as JSON.
 *
 *   npx tsx ../../tools/e2e-process-fields-setup.ts
 */
import { prisma } from '../packages/database/src/index'
import { createOperationSchema } from '../apps/api/src/schemas/master.schemas'
import { createSalesOrderSchema, prepareOrder } from '../apps/api/src/routes/sales.routes'
import { createMo, createMoSchema, releaseMo } from '../apps/api/src/routes/production.routes'
import { applyRouting } from '../apps/api/src/services/route.service'
import { createCutting, cuttingSchema } from '../apps/api/src/services/cutting.service'
import { dispatchSchema, receive, receiveSchema, recordWork, workSchema } from '../apps/api/src/services/floor.service'
// Stickers scanned before each send, as on the floor (Step 1): this is not about stickers.
import { dispatchScanned as dispatch } from './testStickers'
import { approvedBom } from './testBom'

const WASHING = [
  { key: 'recipe', label: 'Recipe', type: 'choice', options: ['Enzyme', 'Stone', 'Silicone'], required: true, appliesAt: 'work' },
  { key: 'load_no', label: 'Load no.', type: 'text', required: true, appliesAt: 'work' },
  { key: 'shrink_length', label: 'Shrinkage length', type: 'number', unit: '%', min: 0, max: 15, required: false, appliesAt: 'work' },
  { key: 'shrink_width', label: 'Shrinkage width', type: 'number', unit: '%', min: 0, max: 15, required: false, appliesAt: 'work' },
  { key: 'dried', label: 'Dried', type: 'yesno', required: true, appliesAt: 'close' },
]

async function main() {
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_demo') throw new Error(`Refusing to write test data: ${db} is not lderp_demo.`)
  const contractorId = process.env.PROCESS_CONTRACTOR || null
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
  // Washing in a department of its own, so what is sent there is counted in.
  const washDept = await prisma.department.findFirstOrThrow({ where: { isActive: true, id: { notIn: [sewOp.departmentId, cutOp.departmentId] } }, orderBy: { name: 'asc' } })
  const after = (await prisma.operation.findFirst({ where: { isActive: true, kind: { in: ['FINISHING', 'PACKING', 'OTHER'] }, departmentId: { notIn: [washDept.id] } }, orderBy: { name: 'asc' } })) ?? sewOp
  const S = [...style.sizeGroup!.sizes].sort((a, b) => a.sequence - b.sequence)[0]

  const out = await prisma.$transaction(
    async (tx) => {
      const washing = await tx.operation.create({
        data: createOperationSchema.parse({ departmentId: washDept.id, code: `ZZW${stamp}`.slice(0, 20), name: `ZZTEST Washing ${stamp}`, smv: 0, jobWorkRate: 0, kind: 'FINISHING', captureFields: WASHING }) as never,
      })
      if (contractorId) {
        const c = await tx.contractor.findUniqueOrThrow({ where: { id: contractorId }, select: { operationIds: true } })
        if (!c.operationIds.includes(washing.id)) await tx.contractor.update({ where: { id: contractorId }, data: { operationIds: { push: washing.id } } })
      }
      const color = `ZZTEST Fields ${stamp}`
      await tx.style.update({ where: { id: style.id }, data: { colors: { push: color } } })
      await approvedBom(tx, style.id, color)
      const fg = await tx.item.create({
        data: { code: `ZZTEST-FGF-${stamp}`, name: 'ZZTEST fields shirt', type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 250, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId },
      })
      const plan = [{ sizeId: S.id, qty: 30 }]
      const { header, lines } = await prepareOrder(tx, createSalesOrderSchema.parse({ customerId: cust.id, brandId: brand.id, lines: [{ itemId: fg.id, color, totalQty: 30, unitPrice: 300, sizes: plan }] }))
      const so = await tx.salesOrder.create({ data: { ...header, soNumber: `ZZTEST-SOF-${stamp}`, status: 'CONFIRMED', createdById: user.id, lines: { create: lines } }, include: { lines: true } })
      const routing = await tx.routing.create({
        data: {
          code: `ZZTEST-RTF-${stamp}`,
          name: `ZZTEST-RTF-${stamp}`,
          styleId: style.id,
          steps: {
            create: [
              { sequence: 1, operationId: cutOp.id, departmentId: cutOp.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false },
              { sequence: 2, operationId: sewOp.id, departmentId: sewOp.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false },
              { sequence: 3, operationId: washing.id, departmentId: washDept.id, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false, contractorId },
              { sequence: 4, operationId: after.id, departmentId: after.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false },
            ],
          },
        },
      })
      const draft = await createMo(tx, createMoSchema.parse({ soId: so.id, lines: [{ soLineId: so.lines[0].id, sizes: plan }] }), user.id)
      await applyRouting(tx, draft.id, routing.id)
      const mo = await releaseMo(tx, draft.id)
      const [cut, sew, wash, next] = await tx.mOStep.findMany({ where: { moId: mo.id }, orderBy: { sequence: 'asc' } })
      await tx.materialRequisition.create({
        data: { mrNumber: `ZZTEST-MRF-${stamp}`, moId: mo.id, departmentId: cutOp.departmentId, status: 'APPROVED', lines: { create: [{ itemId: fabric.id, requestedQty: 50, issuedQty: 50, warehouseId: store.id }] } },
      })
      const lay = await createCutting(tx, mo.id, cuttingSchema.parse({ fabricItemId: fabric.id, fabricUsed: 15, sizes: plan, bundleSize: 10 }), user.id)
      const bundles = await tx.productionBundle.findMany({ where: { cuttingOrderId: lay.id }, orderBy: { bundleNo: 'asc' }, select: { id: true, code: true, qty: true } })
      const move = async (from: string, to: string) => {
        const sent = await dispatch(tx, mo.id, dispatchSchema.parse({ fromStepId: from, toStepId: to, lines: bundles.map((b) => ({ bundleId: b.id, qty: b.qty })) }), user.id)
        const t = await tx.processTransfer.findUniqueOrThrow({ where: { id: sent.transfer.id }, include: { lines: true } })
        if (t.status === 'DISPATCHED') await receive(tx, t.id, receiveSchema.parse({ lines: t.lines.map((l) => ({ lineId: l.id, qty: l.dispatchedQty })) }), user.id)
      }
      await move(cut.id, sew.id)
      await recordWork(tx, mo.id, sew.id, workSchema.parse({ lines: bundles.map((b) => ({ bundleId: b.id, done: b.qty })) }), user.id)
      await move(sew.id, wash.id)
      const card = await tx.jobCard.findFirst({ where: { moId: mo.id }, select: { id: true } })
      return {
        moId: mo.id,
        moNumber: mo.moNumber,
        jobCardId: card?.id ?? null,
        operationId: washing.id,
        operation: washing.name,
        washStepId: wash.id,
        washStep: wash.name,
        nextStep: next.name,
        bundles: bundles.map((b) => ({ id: b.id, code: b.code, qty: b.qty })),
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
