/**
 * Test data for a lay of several colours in a browser (docs/16 §23, Phase 9; e2e/browser/lay-groups.mjs),
 * on the DEMO database only: a cutting contractor, an order of one style in two colours, each colour
 * issued to that cutter from its own fabric, and one 30 m roll of each fabric with the cutter. Everything
 * is named ZZTEST and stays on the demo, like the other e2e data. Never VHAGAR. Prints what the test needs.
 *
 *   npx tsx ../../tools/e2e-lay-group-setup.ts
 */
import { prisma } from '../packages/database/src/index'
import { createSalesOrderSchema, prepareOrder } from '../apps/api/src/routes/sales.routes'
import { createMo, createMoSchema, releaseMo } from '../apps/api/src/routes/production.routes'
import { applyRouting } from '../apps/api/src/services/route.service'
import { approvedBom } from './testBom'

async function main() {
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_demo') throw new Error(`Refusing to write test data: ${db} is not lderp_demo.`)
  const stamp = Date.now().toString(36).toUpperCase()
  const style = (await prisma.style.findUnique({ where: { code: 'LD-SH-2601' }, include: { sizeGroup: { include: { sizes: true } } } }))!
  const fgTemplate = (await prisma.item.findUnique({ where: { code: 'FG-SHRT-001' } }))!
  const fabA = (await prisma.item.findUnique({ where: { code: 'FAB-COT-001' } }))!
  const fabB = await prisma.item.findFirstOrThrow({ where: { isActive: true, type: 'RAW_MATERIAL', id: { not: fabA.id }, uomId: fabA.uomId }, orderBy: { code: 'asc' } })
  const cust = (await prisma.customer.findFirst({ where: { isActive: true, isBlacklisted: false, NOT: { name: { contains: 'vhagar', mode: 'insensitive' } }, OR: [{ shippingStateCode: { not: null } }, { billingStateCode: { not: null } }] } }))!
  const brand = (await prisma.brand.findFirst({ where: { isActive: true, type: 'LD_COTTON_MILLS', NOT: { name: { contains: 'vhagar', mode: 'insensitive' } } }, orderBy: { name: 'asc' } }))!
  const store = await prisma.warehouse.findFirstOrThrow({ where: { isActive: true, departmentId: null } })
  const user = await prisma.user.findFirstOrThrow({ where: { email: 'zztest.admin@ldcottonmills.com' } })
  const cutOp = await prisma.operation.findFirstOrThrow({ where: { kind: 'CUTTING', isActive: true } })
  const sewOp = await prisma.operation.findFirstOrThrow({ where: { kind: 'STITCHING', isActive: true } })
  const [SA, SB] = [...style.sizeGroup!.sizes].sort((a, b) => a.sequence - b.sequence)

  const out = await prisma.$transaction(
    async (tx) => {
      const cutter = await tx.contractor.create({ data: { code: `ZZL-${stamp}`.slice(0, 20), name: `ZZTEST Lay cutter ${stamp}`, operationIds: [cutOp.id] } })
      const colours = [`ZZTEST White ${stamp}`, `ZZTEST Blue ${stamp}`]
      await tx.style.update({ where: { id: style.id }, data: { colors: { push: colours } } })
      await approvedBom(tx, style.id, colours)
      const fgs = []
      for (const [k, color] of colours.entries()) {
        fgs.push(
          await tx.item.create({
            data: { code: `ZZTEST-FGL${k}-${stamp}`, name: `ZZTEST lay shirt ${k}`, type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 250, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId },
          }),
        )
      }
      const plan = [{ sizeId: SA.id, qty: 10 }, { sizeId: SB.id, qty: 10 }]
      const { header, lines } = await prepareOrder(tx, createSalesOrderSchema.parse({ customerId: cust.id, brandId: brand.id, lines: fgs.map((fg, k) => ({ itemId: fg.id, color: colours[k], totalQty: 20, unitPrice: 300, sizes: plan })) }))
      const so = await tx.salesOrder.create({ data: { ...header, soNumber: `ZZTEST-SOL-${stamp}`, status: 'CONFIRMED', createdById: user.id, lines: { create: lines } }, include: { lines: true } })
      const routing = await tx.routing.create({
        data: {
          code: `ZZTEST-RTL-${stamp}`,
          name: `ZZTEST-RTL-${stamp}`,
          styleId: style.id,
          steps: {
            create: [
              { sequence: 1, operationId: cutOp.id, departmentId: cutOp.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false },
              { sequence: 2, operationId: sewOp.id, departmentId: sewOp.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false },
            ],
          },
        },
      })
      const draft = await createMo(tx, createMoSchema.parse({ soId: so.id, lines: so.lines.map((l) => ({ soLineId: l.id, sizes: plan })) }), user.id)
      await applyRouting(tx, draft.id, routing.id)
      const mo = await releaseMo(tx, draft.id)
      const [cut] = await tx.mOStep.findMany({ where: { moId: mo.id }, orderBy: { sequence: 'asc' } })
      await tx.materialRequisition.create({
        data: { mrNumber: `ZZTEST-MRL-${stamp}`, moId: mo.id, departmentId: cutOp.departmentId, status: 'APPROVED', lines: { create: [fabA, fabB].map((f) => ({ itemId: f.id, requestedQty: 100, issuedQty: 100, warehouseId: store.id })) } },
      })
      const moLines = await tx.mOLine.findMany({ where: { moId: mo.id }, include: { jobCard: { select: { id: true } } } })
      const lineOf = (c: string) => moLines.find((l) => l.color === c)!
      const issues = []
      for (const [k, c] of colours.entries()) {
        issues.push(
          await tx.cuttingOrder.create({
            data: { cutOrderNumber: `ZZTEST-CUTL-${stamp}-${k + 1}`, moId: mo.id, moLineId: lineOf(c).id, plannedPieces: 20, status: 'IN_PROGRESS', cutterName: cutter.name, fabricItemId: k ? fabB.id : fabA.id, plannedBreakup: { [SA.id]: 10, [SB.id]: 10 }, bundleSize: 5 },
          }),
        )
      }
      const roll = (code: string, itemId: string) =>
        tx.stockPackage.create({
          data: { code, itemId, warehouseId: store.id, ownership: 'OWNED', packType: 'ROLL', initialQty: 30, qty: 30, lotNo: 'ZZL1', sourceType: 'GRN', status: 'ON_FLOOR', holderKind: 'CONTRACTOR', holderId: cutter.id, heldForMoId: mo.id },
        })
      const rollA = await roll(`PK-ZLA${stamp}`, fabA.id)
      const rollB = await roll(`PK-ZLB${stamp}`, fabB.id)
      return {
        moId: mo.id,
        moNumber: mo.moNumber,
        cutStepId: cut.id,
        jobCardId: lineOf(colours[0]).jobCard?.id ?? null,
        cutter: { id: cutter.id, code: cutter.code, name: cutter.name },
        colours,
        sizes: [SA.code, SB.code],
        issues: issues.map((i) => ({ id: i.id, number: i.cutOrderNumber })),
        rolls: [rollA.code, rollB.code],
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
