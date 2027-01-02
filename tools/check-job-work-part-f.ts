/**
 * Job work Part F (owner, 2 Jan 2027; docs/superpowers/specs/2027-01-02-job-work-receive-redesign-plan.md): the orders
 * from before Part A, filled in by hand before the new Receive screen goes live.
 *
 *   - 500 due, 200 received before: Still due is 300; no stock comes in.
 *   - The material the earlier pieces used is shown, confirmed, then taken off the job worker's stock — saving the
 *     same fill-in twice does not take it twice.
 *   - Wastage % only by a purchase approver, for every material.
 *   - A filled-in order received the old way goes back on the list ("Check pieces again").
 *   - An old order closed with a reason: what is still with the job worker is listed, nothing is written off.
 *   - Someone who cannot confirm orders is refused.
 *   - Part A point 9: cancelling an order gives its pieces back to the MO.
 *
 *   npx tsx tools/check-job-work-part-f.ts
 *
 * On a local copy only (lderp_restore_production or lderp_demo), inside one transaction that always rolls back. It uses
 * the test copy's old order JWO-2627-0001 (LDCM-2627-MO0004's complete outsource, sent, nothing back).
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
const r3 = (n: number) => Math.round(n * 1000) / 1000

async function main() {
  const { prisma } = await import('../packages/database/src/index')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_restore_production' && db !== 'lderp_demo') {
    console.log(`Refusing to run on ${db}: a local copy only.`)
    process.exitCode = 2
    await prisma.$disconnect()
    return
  }
  const f = await import('../apps/api/src/services/jobWork/oldOrders.service')
  const ord = await import('../apps/api/src/services/jobWork/order.service')
  const out = await import('../apps/api/src/services/moJobWorkOut.service')
  const { receiveGarments, receiveGarmentsSchema } = await import('../apps/api/src/services/moGarmentsBack.service')
  const { createMo, createMoSchema } = await import('../apps/api/src/routes/production.routes')

  const who = async (email: string, permissions: string[] | null) => {
    const u = await prisma.user.findFirstOrThrow({ where: { email }, select: { id: true, email: true, name: true, roleId: true, role: { select: { name: true } } } })
    return permissions
      ? { id: u.id, email: u.email, name: u.name, roleId: u.roleId, role: 'ZZ Store', superAdmin: false, permissions }
      : { id: u.id, email: u.email, name: u.name, roleId: u.roleId, role: u.role?.name ?? 'Super Admin', superAdmin: true, permissions: [] as string[] }
  }
  const admin = await who('test.admin@ldcm.test', null)
  const clerk = await who('test.store@ldcm.test', ['inventory:view', 'inventory:create', 'inventory:edit', 'production:view', 'production:create'])
  const viewer = await who('test.store@ldcm.test', ['inventory:view', 'production:view'])

  try {
    await prisma.$transaction(
      async (tx) => {
        const o1 = await tx.jobWorkOrder.findUniqueOrThrow({ where: { orderNumber: process.env.JWO || 'JWO-2627-0001' }, select: { id: true, orderNumber: true, moId: true, vendor: { select: { name: true } } } })
        const stillOutOf = async () => new Map((await f.fillInView(tx, o1.id, admin)).materials.map((m) => [m.lineId, m.stillOut]))

        // ── The list ──
        console.log('The list of old orders')
        const list0 = await f.oldOrdersList(tx)
        const row0 = list0.rows.find((r) => r.id === o1.id)
        check(`${o1.orderNumber} is on it, not filled in, with the day it went out`, row0?.state === 'NOT_FILLED' && !!row0.sentOn, row0)
        check(`the count of orders left: ${list0.count}`, list0.count >= 1 && list0.count === list0.rows.length, list0.count)

        // ── Who may ──
        console.log('\nWho may fill in and close')
        const slots = await out.moPieces(tx, o1.moId!)
        const s = slots[0]
        const rows = [{ moLineId: s.moLineId, sizeId: s.sizeId, qty: 500, receivedBefore: 200 }]
        check('someone who cannot confirm orders: figures refused', (await refusal(f.fillInFigures(tx, o1.id, rows, viewer))) === 'NEEDS_CONFIRMER')
        check('…fill in refused', (await refusal(f.fillInOrder(tx, o1.id, f.fillInSchema.parse({ workType: 'COMPLETE_GARMENT', outputs: rows }), viewer))) === 'NEEDS_CONFIRMER')
        check('…close refused', (await refusal(f.closeOldOrder(tx, o1.id, 'ZZTEST really finished', viewer))) === 'NEEDS_CONFIRMER')
        const view = await f.fillInView(tx, o1.id, clerk)
        check('the window starts empty: no row of what must come back, no wastage %', view.slots.every((x) => x.mustComeBack === null) && view.materials.every((m) => m.wastagePct === null), { slots: view.slots.map((x) => x.mustComeBack), wastage: view.materials.map((m) => m.wastagePct) })
        const wastageAll = view.materials.map((m) => ({ lineId: m.lineId, pct: 2 }))
        check('wastage % by someone who cannot approve purchases: refused', (await refusal(f.fillInOrder(tx, o1.id, f.fillInSchema.parse({ workType: 'COMPLETE_GARMENT', outputs: rows, wastage: wastageAll }), clerk))) === 'WASTAGE_NEEDS_APPROVER')
        if (wastageAll.length > 1) check('…by an approver, but not for every material: refused', (await refusal(f.fillInOrder(tx, o1.id, f.fillInSchema.parse({ workType: 'COMPLETE_GARMENT', outputs: rows, wastage: wastageAll.slice(1) }), admin))) === 'WASTAGE_EVERY_LINE')

        // ── 500 due, 200 received before ──
        console.log(`\n500 due, 200 received before (${s.style} ${s.color} ${s.size ?? ''})`)
        const figs = await f.fillInFigures(tx, o1.id, rows, clerk)
        for (const m of figs) console.log(`      ${m.item.name}: used ${m.used} ${m.item.uom}, already off ${m.alreadyOff}, to take ${m.toTake}, still out ${m.stillOut}${m.over ? `, over ${m.over}` : ''}${m.notWorkedOut ? ' (not worked out)' : ''}`)
        const takeOff = figs.filter((m) => m.toTake > 0).map((m) => ({ lineId: m.lineId, qty: m.toTake }))
        check('the earlier pieces used some of what went out', takeOff.length > 0, figs)
        check('saved without confirming what is taken off: refused', (await refusal(f.fillInOrder(tx, o1.id, f.fillInSchema.parse({ workType: 'COMPLETE_GARMENT', outputs: rows }), clerk))) === 'TAKE_OFF_TO_CONFIRM')
        const before = await stillOutOf()
        const t0 = new Date()
        const body = f.fillInSchema.parse({ workType: 'COMPLETE_GARMENT', outputs: rows, takeOff, note: 'ZZTEST counted with the job worker' })
        const a = await f.fillInOrder(tx, o1.id, body, clerk)
        const shaped = ord.shapeOrder(await ord.loadOrder(tx, o1.id), true)
        const o = shaped.outputs[0]
        check('Still due is 300', shaped.outputs.length === 1 && o.qty === 500 && o.receivedBefore === 200 && o.stillDue === 300, o)
        const stockIn = await tx.stockLedger.count({ where: { createdAt: { gte: t0 }, inQty: { gt: 0 } } })
        const wipIn = await tx.wipEntry.count({ where: { event: { createdAt: { gte: t0 } } } })
        check('no stock came in: no finished goods, nothing onto the floor', stockIn === 0 && wipIn === 0, { stockIn, wipIn })
        const after1 = await stillOutOf()
        check(
          `taken off ${o1.vendor.name}'s stock as confirmed: ${a.taken.map((t) => `${t.name} ${t.qty} ${t.uom}`).join(', ')}`,
          takeOff.every((t) => r3(before.get(t.lineId)! - after1.get(t.lineId)!) === t.qty),
          takeOff.map((t) => [before.get(t.lineId), after1.get(t.lineId), t.qty]),
        )
        const list1 = await f.oldOrdersList(tx)
        check('still on the list: its wastage % is to be set', list1.rows.find((r) => r.id === o1.id)?.state === 'WASTAGE', list1.rows.find((r) => r.id === o1.id))

        // ── Saved twice ──
        console.log('\nThe same fill-in saved again')
        const b = await f.fillInOrder(tx, o1.id, body, clerk)
        const after2 = await stillOutOf()
        check('nothing taken a second time', b.taken.length === 0 && [...after1].every(([k, v]) => after2.get(k) === v), { taken: b.taken, after1: [...after1], after2: [...after2] })
        const again = await f.fillInFigures(tx, o1.id, rows, clerk)
        check('the window shows it as already taken off', again.every((m) => m.toTake === 0) && again.some((m) => m.alreadyOff > 0), again.map((m) => [m.alreadyOff, m.toTake]))
        await f.fillInOrder(tx, o1.id, f.fillInSchema.parse({ ...body, wastage: wastageAll }), admin)
        const w = await tx.jobWorkWastageChange.count({ where: { orderLine: { orderId: o1.id }, newPct: 2 } })
        const list2 = await f.oldOrdersList(tx)
        check('an approver sets every wastage %: kept in its history, off the list', w === wastageAll.length && !list2.rows.some((r) => r.id === o1.id) && list2.count === list1.count - 1, { w, count: list2.count })

        // ── Received the old way, counted again, closed ──
        // The test copy's challan carries only enough for a few dozen pieces, so 200 used it all: the bookings above are
        // cancelled (as Cancel receipt does) and the order starts again at 20 pieces.
        const { cancelJobWorkReturn } = await import('../apps/api/src/routes/inventory.routes')
        for (const r of await tx.jobWorkReturn.findMany({ where: { settlement: true, cancelledAt: null, challan: { orderId: o1.id }, createdAt: { gte: t0 } }, select: { id: true } })) {
          await cancelJobWorkReturn(tx, r.id, 'ZZTEST start the check again', { id: admin.id, canApprove: true })
        }
        await tx.jobWorkOrder.update({ where: { id: o1.id }, data: { filledInAt: null, wastageSetAt: null, workType: null } })
        await tx.jobWorkOrderOutput.deleteMany({ where: { orderId: o1.id } })
        check('started again: everything sent is out again', [...(await stillOutOf())].every(([k, v]) => v === before.get(k)))
        const rows20 = [{ ...rows[0], receivedBefore: 20 }]
        const figs20 = await f.fillInFigures(tx, o1.id, rows20, clerk)
        const per = new Map(figs20.map((m) => [m.lineId, m.used / 20]))
        const take20 = figs20.filter((m) => m.toTake > 0).map((m) => ({ lineId: m.lineId, qty: m.toTake }))
        await f.fillInOrder(tx, o1.id, f.fillInSchema.parse({ ...body, outputs: rows20, takeOff: take20, wastage: wastageAll }), admin)
        check(`20 earlier pieces: ${figs20.map((m) => `${m.item.name} ${m.toTake} ${m.item.uom}`).join(', ')} taken, nothing over`, take20.length > 0 && figs20.every((m) => m.over === 0), figs20)
        check('filled in, wastage set: it cannot be closed from here', (await refusal(f.closeOldOrder(tx, o1.id, 'ZZTEST really finished', clerk))) === 'NOT_OLD')

        console.log('\nReceived the old way after it was filled in')
        const recv = (n: number) =>
          receiveGarments(tx, o1.moId!, receiveGarmentsSchema.parse({ orderId: o1.id, noDocumentReason: 'ZZTEST no paper from them', lines: [{ moLineId: s.moLineId, sizeId: s.sizeId, receivedQty: n }] }), admin.id)
        await recv(5)
        const list3 = await f.oldOrdersList(tx)
        check('back on the list: "Check pieces again"', list3.rows.find((r) => r.id === o1.id)?.state === 'RECHECK', list3.rows.find((r) => r.id === o1.id))
        const rows25 = [{ ...rows[0], receivedBefore: 25 }]
        const figs25 = await f.fillInFigures(tx, o1.id, rows25, clerk)
        const more = figs25.filter((m) => m.toTake > 0)
        check('counted again at 25: only the 5 more pieces’ material is to take', more.length === take20.length && more.every((m) => Math.abs(m.toTake - r3(per.get(m.lineId)! * 5)) < 0.002), figs25.map((m) => [m.item.name, m.toTake, r3(per.get(m.lineId)! * 5)]))
        await f.fillInOrder(tx, o1.id, f.fillInSchema.parse({ ...body, outputs: rows25, takeOff: more.map((m) => ({ lineId: m.lineId, qty: m.toTake })), wastage: wastageAll }), admin)
        check('…saved: off the list again', !(await f.oldOrdersList(tx)).rows.some((r) => r.id === o1.id))

        console.log('\nAn old order closed as finished')
        await recv(3)
        check('received the old way again: back on the list', (await f.oldOrdersList(tx)).rows.find((r) => r.id === o1.id)?.state === 'RECHECK')
        check('something waits for inspection: inspect first', (await refusal(f.closeOldOrder(tx, o1.id, 'ZZTEST really finished', clerk))) === 'TO_INSPECT')
        await tx.jobWorkPiecesLine.updateMany({ where: { jobWorkReturn: { challan: { orderId: o1.id } }, inspectionStatus: 'TO_INSPECT' }, data: { inspectionStatus: 'INSPECTED', passedQty: { set: 0 } } })
        const held = await stillOutOf()
        const c = await f.closeOldOrder(tx, o1.id, 'ZZTEST really finished, the rest settles later', clerk)
        const closed = await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: o1.id }, select: { status: true, closeReason: true, closedById: true } })
        check(
          `closed with its reason, short-closed, what is still with the job worker listed: ${c.stillOut.map((x) => `${x.name} ${x.qty} ${x.uom}`).join(', ')}`,
          c.status === 'SHORT_CLOSED' && closed.status === 'SHORT_CLOSED' && closed.closeReason === 'ZZTEST really finished, the rest settles later' && closed.closedById === clerk.id && c.stillOut.length === held.size,
          { closed, c },
        )
        check('nothing was written off by closing', [...(await stillOutOf())].every(([k, v]) => v === held.get(k)) && [...held.values()].some((v) => v > 0))
        check('off the list once closed', !(await f.oldOrdersList(tx)).rows.some((r) => r.id === o1.id))

        // ── Part A point 9: cancelled, its pieces are free again ──
        console.log('\nCancelling an order gives its pieces back to the MO')
        const base = await tx.manufacturingOrder.findUniqueOrThrow({
          where: { id: o1.moId! },
          select: { brandId: true, routingId: true, lines: { take: 1, select: { styleId: true, color: true, style: { select: { sizeGroup: { select: { sizes: { orderBy: { sequence: 'asc' }, take: 1, select: { id: true } } } } } } } } },
        })
        const W = await tx.supplier.findMany({ where: { isJobWorker: true, isActive: true }, orderBy: { name: 'asc' }, take: 2, select: { id: true, name: true } })
        const mo = await createMo(
          tx,
          createMoSchema.parse({
            purpose: 'STOCK',
            brandId: base.brandId,
            routingId: base.routingId,
            makeMode: 'COMPLETE_OUTSOURCE',
            outsourceJobWorkerId: W[0].id,
            outsourceRate: 85,
            notes: 'ZZTEST job work Part F',
            lines: [{ styleId: base.lines[0].styleId, color: base.lines[0].color, sizes: [{ sizeId: base.lines[0].style.sizeGroup!.sizes[0].id, qty: 1000 }] }],
          }),
          admin.id,
        )
        await tx.manufacturingOrder.update({ where: { id: mo.id }, data: { status: 'RELEASED' } })
        const target = (await out.jobWorkOutTargets(tx, mo.id)).targets.find((t) => t.complete)!
        const req1 = await out.requestJobWorkOut(tx, mo.id, { target: 'complete', jobWorkerId: W[0].id }, admin)
        const asked = (await out.piecesOnOrders(tx, mo.id, target)).reduce((t, p) => t + p.onOrders, 0)
        await ord.cancelOrder(tx, req1.id, 'ZZTEST the job worker said no', admin.id)
        const freed = (await out.piecesOnOrders(tx, mo.id, target)).reduce((t, p) => t + p.onOrders, 0)
        const req2 = await out.requestJobWorkOut(tx, mo.id, { target: 'complete', jobWorkerId: W[1].id }, admin)
        const got2 = (await tx.jobWorkOrderOutput.findMany({ where: { orderId: req2.id }, select: { qty: true } })).reduce((t, x) => t + Number(x.qty), 0)
        check(`1,000 on ${W[0].name}'s order; cancelled, none are on orders; ${W[1].name}'s new order takes all 1,000`, asked === 1000 && freed === 0 && got2 === 1000 && req2.warning === null, { asked, freed, got2, warning: req2.warning })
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
  const o = await prisma.jobWorkOrder.findUnique({ where: { orderNumber: process.env.JWO || 'JWO-2627-0001' }, select: { filledInAt: true, status: true, _count: { select: { outputs: true } } } })
  const left = await prisma.manufacturingOrder.count({ where: { notes: 'ZZTEST job work Part F' } })
  check('rolled back: nothing of the check is left', left === 0 && !o?.filledInAt && o?._count.outputs === 0, { left, o })
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exitCode = failed ? 1 : 0
  await prisma.$disconnect()
}
main()
