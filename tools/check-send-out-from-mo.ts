/**
 * Send out from Inventory for an MO (owner, 2 Jan 2027, option C; docs/superpowers/specs/2027-01-02-send-out-from-mo-design.md):
 * the MO's materials go out on its Job Work Out request, never a Quick order; within the approved request anyone who
 * may send sends; beyond it an Inventory approver tops up, approves and sends in one go, anyone else is refused; a job
 * worker other than the MO's (from its BOM) needs confirming and is written on the challan; nothing goes twice.
 *
 *   MO=LDCM-2627-MO0004 npx tsx tools/check-send-out-from-mo.ts
 *
 * On a local copy only (lderp_restore_production or lderp_demo), inside one transaction that always rolls back. It
 * starts from before the MO's sends (cancelled in the transaction, goods back in the store) and sends its trim
 * (LAB-002, the customer's, in packets of 100 from the test copy's CGRN-2627-0014) packet by packet.
 */
let passed = 0
let failed = 0
const check = (what: string, ok: boolean, got?: unknown) => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${ok ? '' : `  — got ${JSON.stringify(got)}`}`)
}
const ROLLBACK = new Error('ROLLBACK')
const codeOf = (e: unknown) => (e as { code?: string })?.code ?? (e as Error)?.message
const refusal = async (p: Promise<unknown>) => {
  try {
    await p
    return 'saved'
  } catch (e) {
    if (e === ROLLBACK) throw e
    return codeOf(e)
  }
}

async function main() {
  const { prisma } = await import('../packages/database/src/index')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_restore_production' && db !== 'lderp_demo') {
    console.log(`Refusing to run on ${db}: a local copy only.`)
    process.exitCode = 2
    await prisma.$disconnect()
    return
  }
  const out = await import('../apps/api/src/services/moJobWorkOut.service')
  const { createJobWorkChallan } = await import('../apps/api/src/routes/inventory.routes')
  const { createJobWorkChallanSchema } = await import('../apps/api/src/schemas/inventory.schemas')

  const moNumber = process.env.MO || 'LDCM-2627-MO0004'
  const mo = await prisma.manufacturingOrder.findUniqueOrThrow({ where: { moNumber }, select: { id: true } })
  const plan = await out.jobWorkOutPlan(prisma, mo.id)
  const target = plan.target!
  const W = target.jobWorker!
  const line = plan.view!.lines.find((l) => l.item.code === (process.env.ITEM || 'LAB-002'))!
  const cust = line.ownerCustomer!.id
  const store = line.warehouse.id
  const N = await prisma.supplier.findFirstOrThrow({ where: { isJobWorker: true, isActive: true, id: { not: W.id } }, orderBy: { name: 'asc' }, select: { id: true, name: true } })
  const who = async (email: string, permissions: string[] | null) => {
    const u = await prisma.user.findFirstOrThrow({ where: { email }, select: { id: true, email: true, name: true, roleId: true, role: { select: { name: true } } } })
    return permissions
      ? { id: u.id, email: u.email, name: u.name, roleId: u.roleId, role: 'ZZ Store', superAdmin: false, permissions }
      : { id: u.id, email: u.email, name: u.name, roleId: u.roleId, role: u.role?.name ?? 'Super Admin', superAdmin: true, permissions: [] as string[] }
  }
  const admin = await who('test.admin@ldcm.test', null)
  const clerk = await who('test.store@ldcm.test', ['inventory:view', 'inventory:create', 'production:view'])
  const before = await out.jobWorkOutRequestState(prisma, mo.id)
  console.log(`      (${moNumber} ${target.process}: ${line.item.code} of ${line.ownerCustomer!.name}, the MO's job worker ${W.name}, another ${N.name})`)

  try {
    await prisma.$transaction(
      async (tx) => {
        // From before any send: the test copy's MO0004 has been sent for real since (2 Jan 2027). Its challans are
        // cancelled here only, goods back in the store; the transaction rolls back.
        const { cancelJobWorkChallan } = await import('../apps/api/src/routes/inventory.routes')
        for (const c of await tx.jobWorkChallan.findMany({ where: { status: { not: 'CANCELLED' }, OR: [{ moId: mo.id }, { order: { moId: mo.id } }] }, select: { id: true } })) {
          await cancelJobWorkChallan(tx, c.id, 'ZZTEST check: start from before the send', admin.id)
        }
        // The customer's packets in the store, oldest first, for a send of `qty` (whole packets of 100).
        const packets = async (qty: number) => {
          const pk = await tx.stockPackage.findMany({
            where: { itemId: line.item.id, warehouseId: store, status: 'IN_STOCK', ownership: 'CUSTOMER_OWNED', ownerCustomerId: cust },
            orderBy: [{ createdAt: 'asc' }, { code: 'asc' }],
            select: { id: true, qty: true },
          })
          const out: Array<{ packageId: string; qty: number; scanned: boolean }> = []
          for (const x of pk) if (out.reduce((t, r) => t + r.qty, 0) < qty) out.push({ packageId: x.id, qty: Number(x.qty), scanned: true })
          return out
        }
        const send = async (user: typeof admin, workerId: string, qty: number, extra: Record<string, unknown> = {}, itemId = line.item.id, owner: { ownership: string; ownerCustomerId: string | null } = { ownership: 'CUSTOMER_OWNED', ownerCustomerId: cust }) => {
          const rolls = itemId === line.item.id ? await packets(qty) : []
          const body = createJobWorkChallanSchema.parse({ jobWorkerId: workerId, operationId: target.operationId, moId: mo.id, fromWarehouseId: store, lines: [{ itemId, qty, ...owner, ...(rolls.length ? { rolls } : {}) }], ...extra })
          const r = await out.orderForMoSend(tx, body, user)
          return { r, c: await createJobWorkChallan(tx, r.data, user.id, user) }
        }
        const needOf = async (workerId: string) => (await out.moSendNeed(tx, mo.id, target.key, workerId)).lines.find((l) => l.key === line.id)!
        const quickOrders = () => tx.jobWorkOrder.count({ where: { moId: mo.id, moScope: null, status: { not: 'CANCELLED' } } })
        const q0 = await quickOrders()

        // ── 1. What can go, per job worker ──
        console.log('\nWhat can go')
        const w1 = await needOf(W.id)
        check(`${W.name}: its approved request lets all ${w1.owed} go`, w1.approved === w1.owed && w1.canGo === w1.owed && w1.owed > 0, w1)
        const n1 = await needOf(N.id)
        check(`${N.name}: nothing, it is all on ${W.name}'s request`, n1.canGo === 0 && n1.approved === 0, n1)

        // ── 2. Job worker check ──
        console.log('\nJob worker check')
        check(`to ${N.name} without confirming: refused`, (await refusal(send(admin, N.id, 100))) === 'NOT_BOM_JOB_WORKER')
        check(`…confirmed, but nothing is left for them: refused`, (await refusal(send(admin, N.id, 100, { jobWorkerOverride: true }))) === 'MORE_THAN_LEFT')

        // ── 3. Within the approved request: anyone who may send ──
        console.log('\nWithin the approved request')
        const req = (await out.moSendNeed(tx, mo.id, target.key, W.id)).request!
        const s1 = await send(clerk, W.id, 100)
        check(`the store sends 100 to ${W.name}: on ${req.orderNumber}, not a new order`, s1.c.orderId === req.id && (await quickOrders()) === q0, { orderId: s1.c.orderId, req: req.id })
        check('…the MO balance counts it', (await needOf(W.id)).approved === w1.owed - 100)

        // ── 4. Beyond the approval ──
        console.log('\nBeyond the approval')
        const view = await out.readJobWorkOutRequest(tx, mo.id, req.id)
        await out.editJobWorkOutRequest(tx, mo.id, req.id, { lines: view.lines.filter((l) => !l.stale).map((l) => ({ key: l.key, qty: l.key === line.id ? 200 : l.planned })) })
        const w2 = await needOf(W.id)
        check('request lowered to 200: 100 approved left, the rest can be asked', w2.approved === 100 && w2.toRequest === w1.owed - 200, w2)
        const plannedNow = async () => Number((await tx.jobWorkOrderLine.findFirstOrThrow({ where: { orderId: req.id, inputItemId: line.item.id, ownership: 'CUSTOMER_OWNED' }, select: { plannedQty: true } })).plannedQty)
        check('the store sends 200: refused, it needs approval', (await refusal(send(clerk, W.id, 200))) === 'NEEDS_APPROVAL')
        check('…nothing changed on the request', (await plannedNow()) === 200)
        const s2 = await send(admin, W.id, 200)
        check(`an approver sends 200: on ${req.orderNumber}, topped up to 300`, s2.c.orderId === req.id && (await plannedNow()) === 300, await plannedNow())
        const notes = (await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: req.id }, select: { notes: true } })).notes ?? ''
        check('…the order says who approved it on Send out', /Approved on Send out by/.test(notes), notes)

        // ── 5. Another job worker, confirmed ──
        console.log('\nAnother job worker')
        const n2 = await needOf(N.id)
        check(`${N.name} can now take what nobody asks: ${n2.canGo}`, n2.canGo === w1.owed - 300, n2)
        const s3 = await send(admin, N.id, 100, { jobWorkerOverride: true })
        const o3 = await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: s3.c.orderId! }, select: { vendorId: true, moScope: true, status: true } })
        check(`an approver sends 100 to ${N.name}: a request of their own, approved and sent`, o3.vendorId === N.id && o3.moScope === 'COMPLETE' && o3.status !== 'DRAFT', o3)
        check('…the challan says the job worker was changed from the BOM’s', new RegExp(`Job worker changed from ${W.name}`).test(s3.c.notes ?? ''), s3.c.notes)
        check('never a Quick order for the MO', (await quickOrders()) === q0)

        // ── 6. Only the MO's materials ──
        const planIds = new Set(plan.lines.map((l) => l.itemId))
        const other = await tx.item.findFirstOrThrow({ where: { isActive: true, id: { notIn: [...planIds] }, type: 'RAW_MATERIAL' }, select: { id: true } })
        check('an item the MO does not use: refused', (await refusal(send(admin, W.id, 1, {}, other.id, { ownership: 'OWNED', ownerCustomerId: null }))) === 'NOT_MO_MATERIAL')
        throw ROLLBACK
      },
      { timeout: 180_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) {
      failed++
      console.log('FAIL  the check stopped:', e)
    }
  }
  const afterAll = await out.jobWorkOutRequestState(prisma, mo.id)
  check('rolled back: the MO reads as it did before the check', JSON.stringify(afterAll) === JSON.stringify(before), { before, afterAll })
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exitCode = failed ? 1 : 0
  await prisma.$disconnect()
}
main()
