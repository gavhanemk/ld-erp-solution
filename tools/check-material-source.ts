/**
 * Whose material an order is made from (31 Dec 2026, the owner: "Allow three options: 1. Customer's Material 2. Our
 * Material 3. Mixed Material … Any material supplied by us should automatically be included in the customer's bill,
 * while customer-supplied materials should not be charged"). The owner's word on billing: "keep it standard practice
 * wise but flexible" — our material billed at what it cost us, plus a markup the order may carry (0 by default).
 *
 *   npx tsx tools/check-material-source.ts
 *
 * Runs on the local demo database only (lderp_demo) inside one transaction that always rolls back: nothing is kept
 * and no number series moves. It uses the demo style LD-SH-2601, its fabric FAB-COT-001 and the buttons BTN-PLY-001.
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
const r2 = (n: number) => Math.round(n * 100) / 100

async function main() {
  const { prisma } = await import('../packages/database/src/index')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_demo') {
    console.log(`Refusing to run on ${db}: the local test database lderp_demo only.`)
    process.exitCode = 2
    await prisma.$disconnect()
    return
  }
  const { prepareOrder, createSalesOrderSchema, keepMaterialSource } = await import('../apps/api/src/routes/sales.routes')
  const { createMo, createMoSchema, raiseRequisitions, setMaterialOwner } = await import('../apps/api/src/routes/production.routes')
  const { materialPlan } = await import('../apps/api/src/services/manufacturing.service')
  const { orderReconciliation } = await import('../apps/api/src/services/reconciliation.service')
  const { createJobWorkChallan } = await import('../apps/api/src/routes/inventory.routes')
  const { createJobWorkChallanSchema } = await import('../apps/api/src/schemas/inventory.schemas')
  const { createOrder, createJobWorkOrderSchema } = await import('../apps/api/src/services/jobWork/order.service')

  const admin = await prisma.user.findFirstOrThrow({ where: { email: 'admin@ldcottonmills.com' }, select: { id: true, email: true, name: true, roleId: true, role: { select: { name: true } } } })
  const user = { id: admin.id, email: admin.email, name: admin.name, roleId: admin.roleId, role: admin.role?.name ?? 'Super Admin', superAdmin: true, permissions: [] }
  // Job work is booked under the house brand (lib/brandRules defaultBrand).
  const { defaultBrand } = await import('../apps/api/src/lib/brandRules')
  const LD = await defaultBrand(prisma as never)
  // A customer who has sent us nothing yet, so only the order decides whose its materials are.
  const sentBefore = (await prisma.customerGRN.findMany({ select: { customerId: true }, distinct: ['customerId'] })).map((g) => g.customerId)
  const cust = await prisma.customer.findFirstOrThrow({
    where: { isActive: true, isBlacklisted: false, id: { notIn: sentBefore }, OR: [{ shippingStateCode: { not: null } }, { billingStateCode: { not: null } }] },
    select: { id: true, name: true },
  })
  const fgTemplate = await prisma.item.findUniqueOrThrow({ where: { code: 'FG-SHRT-001' } })
  const style = await prisma.style.findUniqueOrThrow({ where: { code: 'LD-SH-2601' }, include: { sizeGroup: { include: { sizes: true } } } })
  const [fabric, button] = await Promise.all(['FAB-COT-001', 'BTN-PLY-001'].map((code) => prisma.item.findUniqueOrThrow({ where: { code }, select: { id: true } })))
  const trimStore = await prisma.warehouse.findUniqueOrThrow({ where: { code: 'WH-TRIM' }, select: { id: true } })
  const kaj = await prisma.operation.findFirstOrThrow({ where: { code: 'OP-KAJ' }, select: { id: true } })
  const sti = await prisma.operation.findFirstOrThrow({ where: { code: 'OP-STI' }, select: { id: true } })
  const [w1] = await prisma.supplier.findMany({ where: { isActive: true, state: { not: null } }, orderBy: { code: 'asc' }, take: 1, select: { id: true } })
  const [S1] = [...style.sizeGroup!.sizes].sort((a, b) => a.sequence - b.sequence)
  const stamp = Date.now().toString(36).slice(-5).toUpperCase()

  try {
    await prisma.$transaction(
      async (tx) => {
        await tx.supplier.update({ where: { id: w1.id }, data: { isJobWorker: true } })
        const color = `ZZ MS ${stamp}`
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: color } } })
        const fg = await tx.item.create({
          data: { code: `ZZMSG${stamp}`, name: `ZZTEST MS shirt ${stamp}`, type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 250, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId },
          select: { id: true },
        })
        // 1.5 m of fabric and 8 buttons a shirt.
        await tx.bOM.create({
          data: {
            styleId: style.id,
            color,
            version: '1.0',
            status: 'APPROVED',
            approvedById: admin.id,
            approvedAt: new Date(),
            lines: { create: [{ componentItemId: fabric.id, qtyPerUnit: 1.5, effectiveQty: 1.5, sortOrder: 0 }, { componentItemId: button.id, qtyPerUnit: 8, effectiveQty: 8, sortOrder: 1 }] },
          },
        })
        const orderBody = (extra: Record<string, unknown>) =>
          createSalesOrderSchema.parse({ customerId: cust.id, brandId: LD.id, lines: [{ itemId: fg.id, color, totalQty: 100, unitPrice: 60, sizes: [{ sizeId: S1.id, qty: 100 }] }], ...extra })
        let n = 0
        const makeOrder = async (extra: Record<string, unknown>) => {
          const { header, lines } = await prepareOrder(tx, orderBody(extra))
          return tx.salesOrder.create({ data: { ...header, soNumber: `ZZ-MSSO-${stamp}-${++n}`, status: 'CONFIRMED', createdById: admin.id, lines: { create: lines } }, include: { lines: true } })
        }
        const moFor = (so: { id: string; lines: Array<{ id: string }> }) =>
          createMo(tx, createMoSchema.parse({ soId: so.id, release: true, lines: [{ soLineId: so.lines[0].id, sizes: [{ sizeId: S1.id, qty: 100 }] }] }), admin.id)
        const rowsOf = async (moId: string, itemId: string) => (await materialPlan(tx, moId)).rows.filter((r) => r.item.id === itemId)

        // ── The three choices on the sales order ──
        const mixed = await makeOrder({ materialSource: 'MIXED', isJobWork: false, ownMaterialBilling: 'IN_JOB_CHARGE', ownMaterialMarkupPct: 10 })
        check('Mixed: a job-work order, our material billed to the customer', mixed.materialSource === 'MIXED' && mixed.isJobWork && mixed.ownMaterialBilling === 'BILLED', mixed)
        check('…with its 10% markup kept', Number(mixed.ownMaterialMarkupPct) === 10, mixed.ownMaterialMarkupPct)
        const ours = await makeOrder({ materialSource: 'OURS', isJobWork: true, ownMaterialMarkupPct: 10 })
        check('Our material: our own order, nothing billed apart, no markup', ours.materialSource === 'OURS' && !ours.isJobWork && ours.ownMaterialBilling === 'IN_JOB_CHARGE' && Number(ours.ownMaterialMarkupPct) === 0, ours)
        const theirs = await makeOrder({ materialSource: 'CUSTOMER', ownMaterialBilling: 'IN_JOB_CHARGE' })
        check('Customer’s material: a job-work order, our bits in the job charge as chosen', theirs.materialSource === 'CUSTOMER' && theirs.isJobWork && theirs.ownMaterialBilling === 'IN_JOB_CHARGE', theirs)
        const old = await makeOrder({ isJobWork: true, ownMaterialBilling: 'BILLED' })
        check('an order saved as before (no choice): job work as it says, no source', old.materialSource === null && old.isJobWork && old.ownMaterialBilling === 'BILLED' && Number(old.ownMaterialMarkupPct) === 0, old)

        // ── An edit or amendment that leaves the choice out keeps it ──
        const kept: Record<string, unknown> = { isJobWork: false, ownMaterialBilling: 'IN_JOB_CHARGE' }
        keepMaterialSource(kept as never, { materialSource: 'MIXED', ownMaterialMarkupPct: 5 })
        check('a form that leaves it out keeps Mixed, its markup and billing', kept.materialSource === 'MIXED' && kept.isJobWork === true && kept.ownMaterialBilling === 'BILLED' && kept.ownMaterialMarkupPct === 5, kept)
        const changed: Record<string, unknown> = { materialSource: 'OURS', isJobWork: true }
        keepMaterialSource(changed as never, { materialSource: 'MIXED', ownMaterialMarkupPct: 5 })
        check('…one that changes it to Our material makes it our own order', changed.isJobWork === false, changed)
        const older: Record<string, unknown> = { isJobWork: true }
        keepMaterialSource(older as never, { materialSource: null, ownMaterialMarkupPct: 0 })
        check('…and an order from before stays as it was', older.materialSource === null && older.isJobWork === true, older)

        // ── The MO's plan: whose each material is ──
        const moT = await moFor(theirs)
        check('the MO takes the order’s choice', moT.materialSource === 'CUSTOMER' && moT.isJobWork, { s: moT.materialSource, j: moT.isJobWork })
        const tFab = await rowsOf(moT.id, fabric.id)
        const tBtn = await rowsOf(moT.id, button.id)
        check('Customer’s material: the fabric is theirs', tFab.length > 0 && tFab.every((r) => r.defaultOwnership === 'CUSTOMER_OWNED'), tFab.map((r) => r.defaultOwnership))
        check('…and the buttons too', tBtn.length > 0 && tBtn.every((r) => r.defaultOwnership === 'CUSTOMER_OWNED'), tBtn.map((r) => r.defaultOwnership))

        const moM = await moFor(mixed)
        check('Mixed on the MO', moM.materialSource === 'MIXED', moM.materialSource)
        const mFab = await rowsOf(moM.id, fabric.id)
        const mBtn = await rowsOf(moM.id, button.id)
        check('Mixed: the fabric is theirs by default', mFab.every((r) => r.ownership === 'CUSTOMER_OWNED'), mFab.map((r) => r.ownership))
        check('…the buttons ours', mBtn.length === 1 && mBtn[0].ownership === 'OWNED', mBtn.map((r) => r.ownership))
        const btnKey = mBtn[0].baseKey
        await setMaterialOwner(tx, moM.id, { key: btnKey, theirs: true })
        const mBtn2 = await rowsOf(moM.id, button.id)
        check('the buttons switched to the customer’s: saved, every screen reads it', mBtn2.every((r) => r.ownership === 'CUSTOMER_OWNED') && (await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: moM.id } })).materialSwaps.includes(btnKey), mBtn2.map((r) => r.ownership))
        await setMaterialOwner(tx, moM.id, { key: btnKey, theirs: false })
        const mBtn3 = await rowsOf(moM.id, button.id)
        check('…and back to ours: nothing switched is left saved', mBtn3.every((r) => r.ownership === 'OWNED') && (await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: moM.id } })).materialSwaps.length === 0, mBtn3.map((r) => r.ownership))
        const fabKey = mFab[0].baseKey
        await setMaterialOwner(tx, moM.id, { key: fabKey, theirs: false })
        check('the fabric switched to ours', (await rowsOf(moM.id, fabric.id)).every((r) => r.ownership === 'OWNED'))
        await setMaterialOwner(tx, moM.id, { key: fabKey, theirs: true })
        let refused = ''
        await setMaterialOwner(tx, moM.id, { key: 'no-such|', theirs: true }).catch((e) => (refused = codeOf(e)))
        check('a material not on the plan is refused', refused === 'NOT_IN_PLAN', refused)

        // A requisition reads the saved switch: the buttons asked for as the customer's once switched.
        await setMaterialOwner(tx, moM.id, { key: btnKey, theirs: true })
        await raiseRequisitions(tx, moM.id, { lines: [{ itemId: button.id, processId: sti.id, warehouseId: trimStore.id, qty: 100, ownership: 'CUSTOMER_OWNED', ownerCustomerId: cust.id }] }, admin.id)
        const asked = await tx.materialRequisitionLine.findFirst({ where: { itemId: button.id, mr: { moId: moM.id } }, select: { ownership: true, ownerCustomerId: true } })
        check('…a requisition then asks for the buttons as the customer’s', asked?.ownership === 'CUSTOMER_OWNED' && asked.ownerCustomerId === cust.id, asked)
        await setMaterialOwner(tx, moM.id, { key: btnKey, theirs: false })

        // An amendment to whose material it is moves its MO with it.
        await tx.salesOrder.update({ where: { id: mixed.id }, data: { materialSource: 'CUSTOMER' } })
        check('the order changed to Customer’s material: its MO’s buttons are theirs now', (await rowsOf(moM.id, button.id)).every((r) => r.ownership === 'CUSTOMER_OWNED'))
        await tx.salesOrder.update({ where: { id: mixed.id }, data: { materialSource: 'MIXED' } })

        // ── A direct MO for a customer ──
        const direct = await createMo(tx, createMoSchema.parse({ purpose: 'CUSTOMER', customerId: cust.id, brandId: LD.id, materialSource: 'MIXED', lines: [{ styleId: style.id, color, sizes: [{ sizeId: S1.id, qty: 10 }] }] }), admin.id)
        check('a direct MO for a customer, Mixed: job work', direct.materialSource === 'MIXED' && direct.isJobWork, { s: direct.materialSource, j: direct.isJobWork })
        let bad = ''
        try {
          createMoSchema.parse({ purpose: 'STOCK', brandId: LD.id, materialSource: 'CUSTOMER', lines: [{ styleId: style.id, color, sizes: [{ sizeId: S1.id, qty: 10 }] }] })
        } catch (e) {
          bad = (e as Error).message
        }
        check('…a stock MO cannot be the customer’s material', bad !== '', bad)

        // ── The bill: our material at cost, plus the markup ──
        const rec0 = (await orderReconciliation(tx, mixed.id)).ownMaterial
        check('nothing of ours used yet: nothing to bill', rec0.value === 0 && rec0.toBill === 0 && rec0.markupPct === 10 && rec0.source === 'MIXED', rec0)
        // 400 of our buttons issued on a requisition at ₹2.
        const mr = await raiseRequisitions(tx, moM.id, { lines: [{ itemId: button.id, processId: sti.id, warehouseId: trimStore.id, qty: 400 }] }, admin.id)
        const mrIds = (await tx.materialRequisition.findMany({ where: { moId: moM.id }, select: { id: true } })).map((m) => m.id)
        const ownLine = await tx.materialRequisitionLine.findFirstOrThrow({ where: { mrId: { in: mrIds }, itemId: button.id, ownership: 'OWNED' }, select: { id: true, mrId: true } })
        await tx.materialRequisitionLine.update({ where: { id: ownLine.id }, data: { issuedQty: 400 } })
        await tx.stockLedger.create({ data: { itemId: button.id, warehouseId: trimStore.id, transactionType: 'ISSUE', referenceType: 'MATERIAL_REQUISITION', referenceId: ownLine.mrId, ownership: 'OWNED', outQty: 400, closingStock: 0, unitRate: 2 } })
        void mr
        const rec1 = (await orderReconciliation(tx, mixed.id)).ownMaterial
        check('400 buttons issued at ₹2: ₹800 of ours on it', rec1.value === 800, rec1)
        check('…billed at ₹800 + 10% = ₹880, all still to bill', rec1.charge === 880 && rec1.toBill === 880, rec1)

        // Our buttons sent straight to a job worker on a Job Work Out challan.
        const hub = await createOrder(tx, createJobWorkOrderSchema.parse({ jobWorkerId: w1.id, operationId: kaj.id, moId: moM.id, mode: 'SAME_ITEM', release: true, lines: [{ inputItemId: button.id, plannedQty: 100 }] }), admin.id)
        const ch = await createJobWorkChallan(tx, createJobWorkChallanSchema.parse({ jobWorkerId: w1.id, orderId: hub.id, fromWarehouseId: trimStore.id, moId: moM.id, eWayBillNo: EWAY, lines: [{ itemId: button.id, qty: 100 }] }), admin.id, user)
        const chLine = await tx.jobWorkChallanLine.findFirstOrThrow({ where: { challanId: ch.id }, select: { id: true, unitRate: true, ownership: true } })
        const rate = Number(chLine.unitRate ?? 0)
        const rec2 = (await orderReconciliation(tx, mixed.id)).ownMaterial
        const btn2 = rec2.lines.find((l) => l.item.id === button.id)
        check('100 sent to the job worker count too, at what they were carried at', rate > 0 && chLine.ownership === 'OWNED' && btn2?.sentToJobWorker === 100 && r2(btn2.value) === r2(800 + 100 * rate), { line: btn2, rate })
        check('…and are billed with the markup', rec2.toBill === r2((800 + 100 * rate) * 1.1), rec2)
        // 30 came back unused.
        await tx.jobWorkReturn.create({
          data: { returnNumber: `ZZ-MSR-${stamp}`, challanId: ch.id, lines: { create: [{ challanLineId: chLine.id, consumedQty: 30, itemId: button.id, receivedQty: 30, warehouseId: trimStore.id }] } },
        })
        const rec3 = (await orderReconciliation(tx, mixed.id)).ownMaterial
        check('30 back unused: only 70 count', rec3.lines.find((l) => l.item.id === button.id)?.sentToJobWorker === 70, rec3.lines)
        await tx.jobWorkChallan.update({ where: { id: ch.id }, data: { status: 'PENDING_APPROVAL' } })
        check('a challan still waiting for approval (not gone) counts nothing', (await orderReconciliation(tx, mixed.id)).ownMaterial.value === 800)
        await tx.jobWorkChallan.update({ where: { id: ch.id }, data: { status: 'CANCELLED', cancelledAt: new Date() } })
        check('…nor a cancelled one', (await orderReconciliation(tx, mixed.id)).ownMaterial.value === 800)

        // The customer's own material is never billed; an order that bills ours in its job charge bills nothing apart.
        const recT = (await orderReconciliation(tx, theirs.id)).ownMaterial
        check('Customer’s material with our bits in the job charge: nothing billed apart', recT.toBill === 0 && recT.billing === 'IN_JOB_CHARGE', recT)
        const recO = (await orderReconciliation(tx, old.id)).ownMaterial
        check('an order from before: no source, at cost (no markup), as it billed before', recO.source === null && recO.markupPct === 0, recO)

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
