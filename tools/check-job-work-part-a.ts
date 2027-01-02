/**
 * Job work Part A (owner, 2 Jan 2027; docs/superpowers/specs/2027-01-02-job-work-receive-redesign-plan.md): every order
 * says its type and what must come back; an MO split between job workers lists only each one's pieces, and more than
 * the MO makes warns; each material's wastage starts from the BOM and Settings, and only a purchase approver changes
 * it, with the old figure, who, when and why kept, never once settled; an order with no MO is confirmed only with its
 * type and what must come back; no challan without a confirmed order.
 *
 *   npx tsx tools/check-job-work-part-a.ts
 *
 * On a local copy only (lderp_restore_production or lderp_demo), inside one transaction that always rolls back. It
 * makes its own MO of 1,000 pieces from the test copy's LDCM-2627-MO0004 style, routing and brand.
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
  const { createMo, createMoSchema } = await import('../apps/api/src/routes/production.routes')
  const out = await import('../apps/api/src/services/moJobWorkOut.service')
  const ord = await import('../apps/api/src/services/jobWork/order.service')
  const { createJobWorkChallan } = await import('../apps/api/src/routes/inventory.routes')
  const { createJobWorkChallanSchema } = await import('../apps/api/src/schemas/inventory.schemas')

  const base = await prisma.manufacturingOrder.findUniqueOrThrow({
    where: { moNumber: process.env.MO || 'LDCM-2627-MO0004' },
    select: { brandId: true, routingId: true, lines: { take: 1, select: { styleId: true, color: true, style: { select: { sizeGroup: { select: { sizes: { orderBy: { sequence: 'asc' }, take: 2, select: { id: true, code: true } } } } } } } } },
  })
  const line = base.lines[0]
  const [s1, s2] = line.style.sizeGroup!.sizes
  const workers = await prisma.supplier.findMany({ where: { isJobWorker: true, isActive: true }, orderBy: { name: 'asc' }, take: 2, select: { id: true, name: true } })
  const [W1, W2] = workers
  const who = async (email: string, permissions: string[] | null) => {
    const u = await prisma.user.findFirstOrThrow({ where: { email }, select: { id: true, email: true, name: true, roleId: true, role: { select: { name: true } } } })
    return permissions
      ? { id: u.id, email: u.email, name: u.name, roleId: u.roleId, role: 'ZZ Store', superAdmin: false, permissions }
      : { id: u.id, email: u.email, name: u.name, roleId: u.roleId, role: u.role?.name ?? 'Super Admin', superAdmin: true, permissions: [] as string[] }
  }
  const admin = await who('test.admin@ldcm.test', null)
  const clerk = await who('test.store@ldcm.test', ['inventory:view', 'inventory:create', 'inventory:edit', 'production:view', 'production:create'])

  try {
    await prisma.$transaction(
      async (tx) => {
        // ── An MO of 1,000 pieces, made whole by job workers ──
        const mo = await createMo(
          tx,
          createMoSchema.parse({
            purpose: 'STOCK',
            brandId: base.brandId,
            routingId: base.routingId,
            makeMode: 'COMPLETE_OUTSOURCE',
            outsourceJobWorkerId: W1.id,
            outsourceRate: 85,
            notes: 'ZZTEST job work Part A',
            lines: [{ styleId: line.styleId, color: line.color, sizes: [{ sizeId: s1.id, qty: 500 }, { sizeId: s2.id, qty: 500 }] }],
          }),
          admin.id,
        )
        await tx.manufacturingOrder.update({ where: { id: mo.id }, data: { status: 'RELEASED' } })
        const moLine = (await tx.mOLine.findFirstOrThrow({ where: { moId: mo.id }, select: { id: true } })).id
        const plan = await out.jobWorkOutPlan(tx, mo.id, 'complete')
        console.log(`      (${mo.moNumber}: 1,000 pieces, ${s1.code} 500 + ${s2.code} 500; ${plan.lines.length} materials; ${W1.name} and ${W2.name})`)

        // ── 1. Split 600 + 400 ──
        console.log('\nAn MO split between two job workers')
        const r1 = await out.requestJobWorkOut(
          tx,
          mo.id,
          {
            target: 'complete',
            jobWorkerId: W1.id,
            lines: plan.lines.filter((l) => l.toRequest > 0).map((l) => ({ key: l.key, qty: Math.round(l.toRequest * 0.6 * 1000) / 1000 })),
            outputs: [{ moLineId: moLine, sizeId: s1.id, qty: 500 }, { moLineId: moLine, sizeId: s2.id, qty: 100 }],
          },
          admin,
        )
        const o1 = await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: r1.id }, select: { workType: true, outputs: { select: { qty: true, sizeId: true } } } })
        const total = (o: { outputs: Array<{ qty: unknown }> }) => o.outputs.reduce((t, x) => t + Number(x.qty), 0)
        check(`${W1.name}'s order: a complete garment, 600 pieces to come back`, o1.workType === 'COMPLETE_GARMENT' && total(o1) === 600, o1)
        check('…no warning', r1.warning === null, r1.warning)
        const r2 = await out.requestJobWorkOut(tx, mo.id, { target: 'complete', jobWorkerId: W2.id }, admin)
        const o2 = await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: r2.id }, select: { outputs: { select: { qty: true, sizeId: true } } } })
        check(`${W2.name}'s order lists only what is left: 400`, total(o2) === 400 && o2.outputs.every((x) => x.sizeId === s2.id), o2)
        check('…1,000 in all, no warning', r2.warning === null, r2.warning)
        const view2 = await out.readJobWorkOutRequest(tx, mo.id, r2.id)
        const p2 = view2.pieces.find((p) => p.sizeId === s2.id)!
        check(`the Edit window shows ${s2.code}: 400 asked here, 100 on the other order`, p2.asked === 400 && p2.others === 100, p2)
        const e2 = await out.editJobWorkOutRequest(tx, mo.id, r2.id, { lines: view2.lines.map((l) => ({ key: l.key, qty: l.planned })), outputs: [{ moLineId: moLine, sizeId: s2.id, qty: 500 }] })
        check('raised to 500: saved, with a warning of 1,100 against 1,000', /1,100/.test(e2.warning ?? '') && /1,000/.test(e2.warning ?? ''), e2.warning)

        // ── 2. Wastage ──
        console.log('\nWastage allowed')
        const withWaste = await out.bomWasteItems(tx, mo.id)
        const lines1 = await tx.jobWorkOrderLine.findMany({ where: { orderId: r1.id }, select: { id: true, inputItemId: true, allowedWastagePct: true } })
        const expected = await Promise.all(lines1.map((l) => out.wastageFor(tx, { moId: mo.id, itemId: l.inputItemId, workType: 'COMPLETE_GARMENT' })))
        check(
          `each material starts as the BOM and Settings say (${withWaste.size} of ${lines1.length} carry their own waste: 0%)`,
          lines1.every((l, i) => Number(l.allowedWastagePct) === expected[i] && (!withWaste.has(l.inputItemId) || Number(l.allowedWastagePct) === 0)),
          lines1.map((l, i) => [Number(l.allowedWastagePct), expected[i]]),
        )
        const l0 = lines1[0]
        check('changed by someone who cannot approve purchases: refused', (await refusal(ord.changeWastage(tx, r1.id, l0.id, { pct: 2, reason: 'ZZTEST agreed 2%' }, { id: clerk.id, mayApprove: false }))) === 'WASTAGE_NEEDS_APPROVER')
        await ord.changeWastage(tx, r1.id, l0.id, { pct: 2, reason: 'ZZTEST agreed 2%' }, { id: admin.id, mayApprove: true })
        const hist = await tx.jobWorkWastageChange.findFirstOrThrow({ where: { orderLineId: l0.id }, select: { oldPct: true, newPct: true, reason: true, changedById: true, changedAt: true } })
        const now = await tx.jobWorkOrderLine.findUniqueOrThrow({ where: { id: l0.id }, select: { allowedWastagePct: true } })
        check('an approver changes it to 2%: kept with the old figure, who, when and why', Number(now.allowedWastagePct) === 2 && Number(hist.oldPct) === Number(l0.allowedWastagePct) && Number(hist.newPct) === 2 && hist.changedById === admin.id && hist.reason === 'ZZTEST agreed 2%' && !!hist.changedAt, hist)
        await tx.jobWorkOrder.update({ where: { id: r1.id }, data: { status: 'CLOSED', closedAt: new Date() } })
        check('once the order is settled: refused', (await refusal(ord.changeWastage(tx, r1.id, l0.id, { pct: 3, reason: 'ZZTEST later' }, { id: admin.id, mayApprove: true }))) === 'SETTLED')

        // ── 3. An order with no MO ──
        console.log('\nAn order with no MO')
        const item = await tx.item.findFirstOrThrow({ where: { code: 'LAB-002' }, select: { id: true } })
        const head = { jobWorkerId: W1.id, operationId: plan.target!.operationId, lines: [{ inputItemId: item.id, plannedQty: 100 }], release: true }
        check('confirmed with no type: refused', (await refusal(ord.createOrder(tx, ord.createJobWorkOrderSchema.parse(head), admin.id))) === 'NEEDS_WORK_TYPE')
        check('…with a type but nothing to come back: refused', (await refusal(ord.createOrder(tx, ord.createJobWorkOrderSchema.parse({ ...head, workType: 'PIECE_PROCESS' }), admin.id))) === 'NEEDS_OUTPUTS')
        const ok = await ord.createOrder(tx, ord.createJobWorkOrderSchema.parse({ ...head, workType: 'PIECE_PROCESS', outputs: [{ itemId: item.id, qty: 100 }] }), admin.id)
        check('…with both: confirmed', ok.status === 'RELEASED' && ok.workType === 'PIECE_PROCESS' && ok.outputs.length === 1, { status: ok.status, workType: ok.workType, outputs: ok.outputs.length })
        const draft = await ord.createOrder(tx, ord.createJobWorkOrderSchema.parse({ ...head, release: false, workType: 'FABRIC_PROCESS' }), admin.id)
        check('a draft without what must come back cannot be released', (await refusal(ord.releaseOrder(tx, draft.id, admin.id))) === 'NEEDS_OUTPUTS')
        const store = (await tx.warehouse.findFirstOrThrow({ where: { name: 'Fabric Warehouse' }, select: { id: true } })).id
        const send = createJobWorkChallanSchema.parse({ jobWorkerId: W1.id, operationId: plan.target!.operationId, fromWarehouseId: store, lines: [{ itemId: item.id, qty: 1, ownership: 'OWNED' }] })
        check('a challan with no confirmed order: refused', (await refusal(createJobWorkChallan(tx, send, admin.id, admin))) === 'ORDER_FIRST')

        // ── 4. What must come back links to bundles and to rolls ──
        console.log('\nWhat must come back: bundles and rolls')
        const bundle = await tx.productionBundle.findFirst({ select: { id: true } })
        const roll = await tx.stockPackage.findFirst({ select: { id: true } })
        const row = await tx.jobWorkOrderOutput.findFirstOrThrow({ where: { orderId: ok.id }, select: { id: true } })
        if (bundle) await tx.jobWorkOutputBundle.create({ data: { outputId: row.id, bundleId: bundle.id, pieces: 40 } })
        if (roll) await tx.jobWorkOrderOutput.update({ where: { id: row.id }, data: { packageId: roll.id, rolls: 1 } })
        const linked = await tx.jobWorkOrderOutput.findUniqueOrThrow({ where: { id: row.id }, select: { packageId: true, rolls: true, bundles: { select: { pieces: true } } } })
        check('a row holds its bundles (with pieces) and its roll (with metres and rolls)', (!bundle || linked.bundles[0]?.pieces === 40) && (!roll || (linked.packageId === roll.id && linked.rolls === 1)), linked)
        throw ROLLBACK
      },
      { timeout: 240_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) {
      failed++
      console.log('FAIL  the check stopped:', e)
    }
  }
  const left = await prisma.manufacturingOrder.count({ where: { notes: 'ZZTEST job work Part A' } })
  check('rolled back: nothing of the check is left', left === 0, left)
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exitCode = failed ? 1 : 0
  await prisma.$disconnect()
}
main()
