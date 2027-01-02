/**
 * An MO's Job Work Out requests (owner, 2 Jan 2027; docs/superpowers/specs/2027-01-02-mo-job-work-requests-design.md):
 * each item asked once, asked bit by bit while anything is left, stale lines removed, the request edited until sent,
 * and a direct MO for a customer saved only once whose material it is has been picked.
 *
 *   MO=LDCM-2627-MO0004 npx tsx tools/check-mo-jwo-requests.ts
 *
 * On a local copy only (lderp_restore_production or lderp_demo), inside one transaction that always rolls back:
 * nothing is kept, no number series moves. The MO is a released one with an open request (by default the test copy's
 * LDCM-2627-MO0004, whose JWO-2627-0001 still carries three lines of our own material from before it was switched to
 * the customer's).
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

  const moNumber = process.env.MO || 'LDCM-2627-MO0004'
  const mo = await prisma.manufacturingOrder.findUniqueOrThrow({
    where: { moNumber },
    select: { id: true, brandId: true, customerId: true, lines: { select: { styleId: true, color: true, sizes: { select: { sizeId: true, qty: true } } }, take: 1 } },
  })
  const admin = await prisma.user.findFirstOrThrow({ where: { email: process.env.CHECK_USER || 'test.admin@ldcm.test' }, select: { id: true, email: true, name: true, roleId: true, role: { select: { name: true } } } })
  const user = { id: admin.id, email: admin.email, name: admin.name, roleId: admin.roleId, role: admin.role?.name ?? 'Super Admin', superAdmin: true, permissions: [] as string[] }
  const before = await out.jobWorkOutRequestState(prisma, mo.id)

  try {
    await prisma.$transaction(
      async (tx) => {
        // From before any send: the test copy's MO0004 has been sent for real since (2 Jan 2027). Its challans are
        // cancelled here only, goods back in the store; the transaction rolls back.
        const { cancelJobWorkChallan } = await import('../apps/api/src/routes/inventory.routes')
        for (const c of await tx.jobWorkChallan.findMany({ where: { status: { not: 'CANCELLED' }, OR: [{ moId: mo.id }, { order: { moId: mo.id } }] }, select: { id: true } })) {
          await cancelJobWorkChallan(tx, c.id, 'ZZTEST check: start from before the send', admin.id)
        }
        // ── 1. Material chosen, never assumed ──
        console.log('\nWhose material, on a direct MO for a customer')
        const direct = {
          purpose: 'CUSTOMER' as const,
          customerId: mo.customerId!,
          brandId: mo.brandId,
          lines: mo.lines.map((l) => ({ styleId: l.styleId, color: l.color, sizes: l.sizes.map((s) => ({ sizeId: s.sizeId, qty: Number(s.qty) })) })),
        }
        check('none picked: refused', (await refusal(createMo(tx, createMoSchema.parse(direct), admin.id))) === 'NO_MATERIAL_SOURCE')
        const ours = await createMo(tx, createMoSchema.parse({ ...direct, materialSource: 'OURS' }), admin.id)
        check('ours picked: saved, not job work', ours.materialSource === 'OURS' && !ours.isJobWork, { s: ours.materialSource, j: ours.isJobWork })

        // ── 2. Everything requested: the button is off, asking again is refused ──
        console.log(`\n${moNumber}: nothing asked twice`)
        const state0 = await out.jobWorkOutRequestState(tx, mo.id)
        const t = state0.find((s) => s.requests.length)
        if (!t) return check(`${moNumber} has an open Job Work Out request`, false, state0)
        const reqId = t.requests[0].id
        const workerOf = async () => (await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: reqId }, select: { vendorId: true } })).vendorId
        const jobWorkerId = await workerOf()
        const orders = () => tx.jobWorkOrder.count({ where: { moId: mo.id, status: { not: 'CANCELLED' } } })
        const n0 = await orders()
        const plan = async () => (await out.jobWorkOutPlan(tx, mo.id, t.target)).lines
        const lines0 = await plan()
        const everything = lines0.every((l) => l.toRequest <= 0.0005)
        check('everything still to send is on the request: nothing left to request', t.toRequest === 0 && everything, { toRequest: t.toRequest })
        check('…asked again for all of it: refused, nothing added', (await refusal(out.requestJobWorkOut(tx, mo.id, { target: t.target, jobWorkerId }, user))) === 'ALREADY_REQUESTED' && (await orders()) === n0)
        const first = lines0.find((l) => l.owed > 0)!
        check('…asked again for one material: refused', (await refusal(out.requestJobWorkOut(tx, mo.id, { target: t.target, jobWorkerId, lines: [{ key: first.key, qty: 1 }] }, user))) === 'ALREADY_REQUESTED')

        // ── 3. Edit until sent: stale lines go, a lowered line frees what it no longer asks ──
        console.log('\nEdit request')
        const view0 = await out.readJobWorkOutRequest(tx, mo.id, reqId)
        const stale = view0.lines.filter((l) => l.stale)
        console.log(`      (${view0.order.orderNumber}: ${view0.lines.length} lines, ${stale.length} no longer needed)`)
        const flagged = await out.staleRequestLines(tx, mo.id, reqId)
        check(`its page flags the ${stale.length} lines no longer needed`, flagged.length === stale.length, flagged)
        if (stale.length) {
          await out.dropStaleRequestLinesOfMo(tx, mo.id)
          const afterMoSave = await out.readJobWorkOutRequest(tx, mo.id, reqId)
          check('the MO saved: they come off at once, the rest stays', afterMoSave.lines.every((l) => !l.stale) && afterMoSave.lines.length === view0.lines.length - stale.length, afterMoSave.lines.map((l) => [l.item.code, l.ownership]))
          check('…and the page has nothing left to flag', (await out.staleRequestLines(tx, mo.id, reqId)).length === 0)
        } else console.log('      (none to take off: they were removed on the test copy already)')
        const live = view0.lines.filter((l) => !l.stale)
        const a = live.find((l) => l.key === first.key)!
        const half = Math.floor(a.planned / 2)
        const keep = (over: Record<string, number> = {}) => live.map((l) => ({ key: l.key, qty: over[l.key] ?? l.planned }))
        await out.editJobWorkOutRequest(tx, mo.id, reqId, { lines: keep({ [a.key]: a.planned - half }) })
        const view1 = await out.readJobWorkOutRequest(tx, mo.id, reqId)
        check(`lowered ${a.item.code} to ${a.planned - half}: saved on the same number`, view1.order.orderNumber === view0.order.orderNumber && view1.lines.find((l) => l.key === a.key)?.planned === a.planned - half, view1.lines)
        check('…the lines no longer needed are gone', view1.lines.every((l) => !l.stale) && view1.lines.length === live.length, view1.lines.map((l) => [l.item.code, l.ownership, l.stale]))
        const freed = (await plan()).find((l) => l.key === a.key)!
        check(`…${half} of it is free to request again`, Math.abs(freed.toRequest - half) < 1e-6, freed)
        const state1 = await out.jobWorkOutRequestState(tx, mo.id)
        check('…so Request Job Work Out is on again (1 material left)', state1.find((s) => s.target === t.target)?.toRequest === 1, state1)

        // ── 4. Requested bit by bit, never more than is left, never a second line or order ──
        console.log('\nRequested bit by bit')
        const part = Math.max(1, Math.floor(half / 2))
        await out.requestJobWorkOut(tx, mo.id, { target: t.target, jobWorkerId, lines: [{ key: a.key, qty: part }] }, user)
        const afterPart = (await plan()).find((l) => l.key === a.key)!
        check(`asked ${part} of the ${half}: ${half - part} left, on the same request`, Math.abs(afterPart.toRequest - (half - part)) < 1e-6 && (await orders()) === n0, afterPart)
        const rows = await tx.jobWorkOrderLine.findMany({ where: { orderId: reqId }, select: { inputItemId: true, ownership: true, ownerCustomerId: true, plannedQty: true } })
        const keys = rows.map((r) => `${r.inputItemId}|${r.ownership}|${r.ownerCustomerId}`)
        check('…one line per material on it, never two', new Set(keys).size === keys.length, keys)
        check('…that line asks what it asked, plus the new bit', Math.abs(Number(rows.find((r) => `${r.inputItemId}|${r.ownership}|${r.ownerCustomerId}` === a.key)!.plannedQty) - (a.planned - half + part)) < 1e-6)
        check('more than is left: refused', (await refusal(out.requestJobWorkOut(tx, mo.id, { target: t.target, jobWorkerId, lines: [{ key: a.key, qty: half - part + 1 }] }, user))) === 'MORE_THAN_OWED')
        if (half - part > 0) await out.requestJobWorkOut(tx, mo.id, { target: t.target, jobWorkerId, lines: [{ key: a.key, qty: half - part }] }, user)
        check('the rest asked: nothing left, Request Job Work Out off again', (await out.jobWorkOutRequestState(tx, mo.id)).find((s) => s.target === t.target)?.toRequest === 0)

        // ── 5. Edit's own rules ──
        console.log("\nEdit's rules")
        const view2 = await out.readJobWorkOutRequest(tx, mo.id, reqId)
        const a2 = view2.lines.find((l) => l.key === a.key)!
        check('more than the order needs: refused', (await refusal(out.editJobWorkOutRequest(tx, mo.id, reqId, { lines: view2.lines.map((l) => ({ key: l.key, qty: l.key === a.key ? a2.max + 1 : l.planned })) }))) === 'MORE_THAN_OWED')
        check('every line taken off: refused (cancel it instead)', (await refusal(out.editJobWorkOutRequest(tx, mo.id, reqId, { lines: [] }))) === 'NOTHING_LEFT')
        const b = view2.lines.find((l) => l.key !== a.key)
        if (b) {
          await out.editJobWorkOutRequest(tx, mo.id, reqId, { lines: view2.lines.filter((l) => l.key !== b.key).map((l) => ({ key: l.key, qty: l.planned })) })
          const view3 = await out.readJobWorkOutRequest(tx, mo.id, reqId)
          check(`${b.item.code} taken off: its line is gone`, !view3.lines.some((l) => l.key === b.key), view3.lines.map((l) => l.item.code))
          check(`…and all of it is free to request again`, Math.abs(((await plan()).find((l) => l.key === b.key)?.toRequest ?? 0) - b.planned) < 1e-6)

          // ── 6. One button (owner, 2 Jan 2027): due back and rate on Edit request; whoever raised a request approves it ──
          console.log("\nDue back, rate, approving one's own")
          const { amendOrder } = await import('../apps/api/src/services/jobWork/order.service')
          const due = new Date('2027-01-20T00:00:00+05:30')
          await amendOrder(tx, reqId, { expectedBy: due, rate: 90, rateReason: 'ZZTEST check rate' }, { id: admin.id, name: admin.name, mayApproveRates: true })
          const o6 = await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: reqId }, select: { expectedBy: true, rate: true } })
          check('its due back and rate are saved by Amend’s rules', o6.expectedBy?.toISOString() === due.toISOString() && Number(o6.rate) === 90, o6)
          const other = await tx.supplier.findFirstOrThrow({ where: { isJobWorker: true, isActive: true, id: { not: jobWorkerId } }, select: { id: true } })
          const clerkRow = await tx.user.findFirstOrThrow({ where: { email: 'test.store@ldcm.test' }, select: { id: true, email: true, name: true, roleId: true } })
          const clerk = { ...clerkRow, role: 'ZZ Store', superAdmin: false, permissions: ['production:view', 'production:create', 'inventory:view', 'inventory:create', 'inventory:approve'] }
          const own = await out.requestJobWorkOut(tx, mo.id, { target: t.target, jobWorkerId: other.id, lines: [{ key: b.key, qty: 1 }] }, clerk)
          await out.approveJobWorkOutRequest(tx, own.id, clerk)
          const o7 = await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: own.id }, select: { status: true, createdById: true } })
          check('the store user who raised a request approves it: released', o7.status === 'RELEASED' && o7.createdById === clerk.id, o7)
        }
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
