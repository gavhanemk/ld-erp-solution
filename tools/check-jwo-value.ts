/**
 * Job work Part 3 — the customer's own material on the order's Job Work Out, with no value known (31 Dec 2026;
 * docs/superpowers/specs/2026-12-30-job-work-from-orders-design.md): their receipt gave no value per unit, so the send
 * asks for one, says which material, and a value typed in the window goes on the challan, which then waits for a
 * manager's approval (the challan's own rule). A send from the store phone carries the desk's typed value.
 *
 *   npx tsx tools/check-jwo-value.ts
 *
 * Runs on the local demo database only (lderp_demo) inside one transaction that always rolls back.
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
  const { createCustomerGrn } = await import('../apps/api/src/routes/inventory.routes')
  const { createCustomerGrnSchema } = await import('../apps/api/src/schemas/inventory.schemas')
  const out = await import('../apps/api/src/services/moJobWorkOut.service')

  const style = await prisma.style.findUniqueOrThrow({ where: { code: 'LD-SH-2605' }, include: { sizeGroup: { include: { sizes: true } } } })
  const fgTemplate = await prisma.item.findUniqueOrThrow({ where: { code: 'FG-SHRT-001' } })
  const denim = await prisma.item.findUniqueOrThrow({ where: { code: 'FAB-DEN-001' }, select: { id: true } })
  const admin = await prisma.user.findFirstOrThrow({ where: { email: 'admin@ldcottonmills.com' }, select: { id: true, email: true, name: true, roleId: true, role: { select: { name: true } } } })
  const user = { id: admin.id, email: admin.email, name: admin.name, roleId: admin.roleId, role: admin.role?.name ?? 'Super Admin', superAdmin: true, permissions: [] as string[] }
  const [w1] = await prisma.supplier.findMany({ where: { isActive: true, state: { not: null } }, orderBy: { code: 'asc' }, take: 1, select: { id: true } })
  const fabStore = await prisma.warehouse.findUniqueOrThrow({ where: { code: 'WH-FAB' }, select: { id: true } })
  const brand = await prisma.brand.findFirstOrThrow({ where: { isActive: true, type: 'LD_COTTON_MILLS' }, select: { id: true } })
  const customer = await prisma.customer.findFirstOrThrow({ where: { isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true } })
  const [s1] = (style.sizeGroup?.sizes ?? []).sort((a, b) => a.sequence - b.sequence)
  const stamp = Date.now().toString(36).toUpperCase().slice(-5)

  try {
    await prisma.$transaction(
      async (tx) => {
        await tx.supplier.update({ where: { id: w1.id }, data: { isJobWorker: true } })
        const color = `ZZ JwoValue ${stamp}`
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: color } } })
        await tx.item.create({
          data: { code: `ZZ-FGV-${stamp}`, name: `Test ${color}`, type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 300, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId },
        })
        await tx.bOM.create({ data: { styleId: style.id, color, version: '1.0', status: 'APPROVED', approvedAt: new Date(), lines: { create: [{ componentItemId: denim.id, qtyPerUnit: 1.5, wastagePercent: 0, effectiveQty: 1.5, unitCost: 100, totalCost: 150, sortOrder: 0 }] } } })
        const mo = await createMo(
          tx,
          createMoSchema.parse({ purpose: 'CUSTOMER', customerId: customer.id, brandId: style.brandId ?? brand.id, materialSource: 'MIXED', makeMode: 'COMPLETE_OUTSOURCE', outsourceJobWorkerId: w1.id, outsourceRate: 120, lines: [{ styleId: style.id, color, sizes: [{ sizeId: s1.id, qty: 10 }] }] }),
          admin.id,
        )
        await tx.manufacturingOrder.update({ where: { id: mo.id }, data: { status: 'RELEASED' } })
        // Their denim, in on a receipt that gives no value per unit (no stickers made: it goes by quantity).
        await createCustomerGrn(tx, createCustomerGrnSchema.parse({ customerId: customer.id, warehouseId: fabStore.id, challanNumber: `TC-V-${stamp}`, lines: [{ itemId: denim.id, challanQty: 15, receivedQty: 15 }] }), admin.id, 'POSTED')

        const plan = await out.jobWorkOutPlan(tx, mo.id, 'complete')
        const line = plan.lines.find((l) => l.itemId === denim.id && l.ownership === 'CUSTOMER_OWNED')
        check('setup: the denim is the customer’s, 15 to send', !!line && line.owed === 15, plan.lines)
        const asked = await out.requestJobWorkOut(tx, mo.id, { target: 'complete', jobWorkerId: w1.id }, user)
        if (asked.status === 'DRAFT') await out.approveJobWorkOutRequest(tx, asked.id, user)
        const body = (extra: object = {}) => out.sendJobWorkOutSchema.parse({ target: 'complete', jobWorkerId: w1.id, eWayBillNo: EWAY, lines: [{ lineId: line!.key, warehouseId: fabStore.id, issueQty: 15, unscannedReason: 'No sticker on this stock' }], ...extra })

        let err: { code?: string; data?: { itemId?: string; theirs?: boolean } } = {}
        await tx.$executeRawUnsafe('SAVEPOINT v1')
        await out.sendJobWorkOut(tx, mo.id, body(), user).catch((e) => (err = e))
        await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT v1')
        check('no value known: the send asks for one', err.code === 'VALUE_MISSING', err.code)
        check('…and says which material, and that it is the customer’s', err.data?.itemId === denim.id && err.data?.theirs === true, err.data)

        const sent = await out.sendJobWorkOut(tx, mo.id, body({ values: [{ lineId: line!.key, unitValue: 250 }] }), user)
        const ch = await tx.jobWorkChallan.findUniqueOrThrow({ where: { id: sent.challans[0].id }, select: { status: true, lines: { select: { ownership: true, ownerCustomerId: true, declaredUnitValue: true, qty: true } } } })
        check('a typed ₹250 goes on the challan, the customer’s denim', ch.lines.length === 1 && Number(ch.lines[0].declaredUnitValue) === 250 && ch.lines[0].ownership === 'CUSTOMER_OWNED' && ch.lines[0].ownerCustomerId === customer.id && Number(ch.lines[0].qty) === 15, ch.lines)
        check('…and the challan waits for a manager’s approval', ch.status === 'PENDING_APPROVAL', ch.status)

        // The store phone: the desk's list keeps the typed value, and the phone's send carries it.
        const kept = { kind: 'JOB_WORK_OUT', target: 'complete', jobWorkerId: w1.id, stickers: [], lines: [{ lineId: line!.key, warehouseId: fabStore.id, issueQty: 15, unscannedReason: 'No sticker on this stock' }], values: [{ lineId: line!.key, unitValue: 250 }], dispatch: {} }
        const list = await tx.issuePickList.create({ data: { moId: mo.id, body: kept, createdById: admin.id }, select: { id: true } })
        const claimed = await out.claimSendList(tx, mo.id, list.id, body())
        check('a phone send of the desk’s list carries the value typed at the desk', claimed.values.length === 1 && claimed.values[0].unitValue === 250, claimed)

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
