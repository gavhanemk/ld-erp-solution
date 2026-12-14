/**
 * Test data for the Phase 2 screens in a browser (e2e/browser/sticker-floor.mjs),
 * on the DEMO database only: a throwaway fabric category kept tracked after
 * issue, an order with one cutting step and a lay issued to a cutter, and two
 * rolls issued to the cutting department — one counted in, one in transit.
 * Everything is named ZZTEST and stays on the demo, like the other e2e data.
 * Prints what the browser test needs, as JSON. Never VHAGAR. With FLOOR_TO_CONTRACTOR=<id>,
 * the rolls go to that contractor instead of the department (the Phase 3 contractor test).
 *
 *   npx tsx ../../tools/e2e-floor-setup.ts
 */
import { prisma } from '../packages/database/src/index'
import { createPackages, lockPackage } from '../apps/api/src/services/package.service'
import { recordMovement } from '../apps/api/src/services/stock.service'
import { storeOffers } from '../apps/api/src/services/availability.service'
import { issueRequisition } from '../apps/api/src/routes/inventory.routes'
import { createSalesOrderSchema, prepareOrder } from '../apps/api/src/routes/sales.routes'
import { createMo, createMoSchema, releaseMo } from '../apps/api/src/routes/production.routes'
import { applyRouting } from '../apps/api/src/services/route.service'
import { cutterIssueSchema, issueToCutter } from '../apps/api/src/services/cutting.service'
import { countIn, issueToFloor, receiverFor } from '../apps/api/src/services/sticker/custody.service'
import { approvedBom } from './testBom'

async function main() {
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_demo') throw new Error(`Refusing to write test data: ${db} is not lderp_demo.`)
  const stamp = Date.now().toString(36).toUpperCase()
  const fabric = (await prisma.item.findUnique({ where: { code: 'FAB-COT-001' } }))!
  const style = (await prisma.style.findUnique({ where: { code: 'LD-SH-2601' }, include: { sizeGroup: { include: { sizes: true } } } }))!
  const fgTemplate = (await prisma.item.findUnique({ where: { code: 'FG-SHRT-001' } }))!
  const cust = (await prisma.customer.findFirst({ where: { isActive: true, isBlacklisted: false, NOT: { name: { contains: 'vhagar', mode: 'insensitive' } }, OR: [{ shippingStateCode: { not: null } }, { billingStateCode: { not: null } }] } }))!
  const brand = (await prisma.brand.findFirst({ where: { isActive: true, type: 'LD_COTTON_MILLS', NOT: { name: { contains: 'vhagar', mode: 'insensitive' } } }, orderBy: { name: 'asc' } }))!
  const store = (await prisma.warehouse.findMany({ where: { isActive: true, departmentId: null } })).find((w) => storeOffers(w))!
  const user = (await prisma.user.findFirstOrThrow({ where: { email: 'zztest.admin@ldcottonmills.com' } }))
  const cutOp = (await prisma.operation.findFirstOrThrow({ where: { kind: 'CUTTING', isActive: true } }))
  const S = [...style.sizeGroup!.sizes].sort((a, b) => a.sequence - b.sequence)[0]
  const admin = { id: user.id, superAdmin: true, permissions: [] as string[] } as never

  const out = await prisma.$transaction(
    async (tx) => {
      const cat = await tx.itemCategory.create({ data: { name: `ZZTEST Floor fabric ${stamp}`, trackPackages: true, trackOnFloor: true, packType: 'ROLL' } })
      const FAB = await tx.item.create({ data: { code: `ZZTEST-FAB-${stamp}`, name: `ZZTEST Poplin ${stamp}`, type: fabric.type, categoryId: cat.id, uomId: fabric.uomId, hsnCode: fabric.hsnCode, taxRateId: fabric.taxRateId }, include: { uom: true } })
      if (!(await tx.lossReason.findUnique({ where: { name: 'ZZTEST Weaving flaw' } }))) {
        await tx.lossReason.create({ data: { name: 'ZZTEST Weaving flaw', paidBy: 'SUPPLIER', appliesTo: 'FABRIC', sortOrder: 990 } })
      }
      const color = `ZZTEST Floor ${stamp}`
      await tx.style.update({ where: { id: style.id }, data: { colors: { push: color } } })
      await approvedBom(tx, style.id, color)
      const fg = await tx.item.create({
        data: { code: `ZZTEST-FGF-${stamp}`, name: 'ZZTEST floor shirt', type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 250, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId },
      })
      const plan = [{ sizeId: S.id, qty: 20 }]
      const { header, lines } = await prepareOrder(tx, createSalesOrderSchema.parse({ customerId: cust.id, brandId: brand.id, lines: [{ itemId: fg.id, color, totalQty: 20, unitPrice: 300, sizes: plan }] }))
      const so = await tx.salesOrder.create({ data: { ...header, soNumber: `ZZTEST-SO-${stamp}`, status: 'CONFIRMED', createdById: user.id, lines: { create: lines } }, include: { lines: true } })
      const routing = await tx.routing.create({
        data: { code: `ZZTEST-RT-${stamp}`, name: `ZZTEST-RT-${stamp}`, styleId: style.id, steps: { create: [{ sequence: 1, operationId: cutOp.id, departmentId: cutOp.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false }] } },
      })
      const draft = await createMo(tx, createMoSchema.parse({ soId: so.id, lines: [{ soLineId: so.lines[0].id, sizes: plan }] }), user.id)
      await applyRouting(tx, draft.id, routing.id)
      const mo = await releaseMo(tx, draft.id)
      const moLine = await tx.mOLine.findFirstOrThrow({ where: { moId: mo.id } })
      await tx.materialExtra.create({ data: { number: `ZZTEST-X-${stamp}`, moId: mo.id, itemId: FAB.id, qty: 500, reason: 'ZZTEST floor screens', status: 'APPROVED', requestedById: user.id, decidedById: user.id, decidedAt: new Date() } })
      const rolls = []
      for (const qty of [60, 45.2]) {
        const [p] = await createPackages(tx, {
          spot: { itemId: FAB.id, warehouseId: store.id, ownership: 'OWNED', ownerCustomerId: null, brandId: brand.id },
          packType: 'ROLL', qtys: [qty], lotNo: 'ZZ-L017', sourceType: 'GRN', sourceRef: `ZZTEST-GRN-${stamp}`, userId: user.id, fromPackage: true, unit: FAB.uom.symbol, itemName: FAB.name,
        })
        rolls.push(p)
      }
      await recordMovement(tx, { itemId: FAB.id, warehouseId: store.id, brandId: brand.id, transactionType: 'ADJUSTMENT', direction: 'IN', qty: 105.2, unitRate: 100, referenceType: 'ZZTEST_FLOOR', referenceId: mo.id })
      const mr = await tx.materialRequisition.create({
        data: { mrNumber: `ZZTEST-MR-${stamp}`, moId: mo.id, departmentId: cutOp.departmentId, status: 'APPROVED', lines: { create: [{ itemId: FAB.id, requestedQty: 200, warehouseId: store.id }] } },
        include: { lines: true },
      })
      for (const p of rolls) {
        const pkg = await lockPackage(tx, p.id)
        await issueRequisition(tx, mr.id, { lines: [{ lineId: mr.lines[0].id, issueQty: Number(pkg.qty), warehouseId: store.id }] }, admin, { stickers: 'caller', fromShare: pkg.brandId ?? null })
        const to = await receiverFor(tx, { moId: mo.id, departmentId: cutOp.departmentId }, process.env.FLOOR_TO_CONTRACTOR || null)
        await issueToFloor(tx, pkg, Number(pkg.qty), { mr: { id: mr.id, mrNumber: mr.mrNumber, moId: mo.id }, to, userId: user.id, unit: FAB.uom.symbol, scanned: true })
      }
      // The first is counted in; the second stays in transit. Given to a contractor, both wait for them.
      const held = await tx.stockPackage.findUniqueOrThrow({ where: { id: rolls[0].id } })
      if (!process.env.FLOOR_TO_CONTRACTOR) await countIn(tx, held.openHandoverId!, {}, user.id)
      const issue = await issueToCutter(tx, mo.id, cutterIssueSchema.parse({ moLineId: moLine.id, cutterName: 'ZZTEST Cutter', fabricItemId: FAB.id, ratio: `${S.code}1`, planned: [{ sizeId: S.id, qty: 10 }] }), user.id)
      const card = await tx.jobCard.findFirstOrThrow({ where: { moLineId: moLine.id } })
      const step = await tx.mOStep.findFirstOrThrow({ where: { moId: mo.id, kind: 'CUTTING' } })
      return { held: rolls[0].code, heldId: rolls[0].id, transit: rolls[1].code, transitId: rolls[1].id, moId: mo.id, moNumber: mo.moNumber, jobCardId: card.id, stepId: step.id, layId: issue.id, size: S.code }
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
