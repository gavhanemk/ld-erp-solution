/**
 * Rolls on job-work challans (docs/16 §7 rule 8, E35, R1; agreed with Job Work
 * Out, 11 Dec 2026). On a database on this machine only, in one transaction
 * that is rolled back. From apps/api:
 *
 *   npx tsx ../../tools/check-challan-rolls.ts
 *
 * Checks, through the two agreed functions: a tracked roll sent on a challan is
 * handed over to the job worker from the store it left, with a trace link to
 * the challan; a roll of a category not kept tracking gets nothing; a second
 * call for the same challan writes nothing more; the sticker page reads it as
 * at the outside unit; sent on to another unit, the first unit's hand-over is
 * counted and the new one is from that unit; cancelling the onward challan
 * cancels its hand-over and marks its link reversed, and the first unit's
 * count stands; the stickers a challan moved are found from its own moves; and
 * nothing is written with nobody to sign for it.
 */
import { prisma } from '../packages/database/src/index'
import { afterChallanRollsBack, afterChallanRollsSent, JOB_WORK_OUT_EVENT, onFloorRules, rollsSentOn } from '../apps/api/src/services/sticker/custody.service'
import { findSticker } from '../apps/api/src/services/sticker/lookup'

let pass = 0, fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 400)}` : ''}`)
}
const ROLLBACK = new Error('ROLLBACK')
const local = ['DATABASE_URL', 'DIRECT_URL'].every((n) => {
  const u = process.env[n]
  if (!u) return n === 'DIRECT_URL'
  try {
    return ['localhost', '127.0.0.1'].includes(new URL(u).hostname)
  } catch {
    return false
  }
})

async function main() {
  if (!local) {
    console.log('SKIP  it writes (and rolls back), so it runs only against a database on this machine')
    return
  }
  const stamp = Date.now().toString(36).toUpperCase()
  const user = await prisma.user.findFirstOrThrow({ where: { status: 'ACTIVE' } })
  const [unitA, unitB] = await prisma.supplier.findMany({ where: { isActive: true, NOT: { name: { contains: 'vhagar', mode: 'insensitive' } } }, orderBy: { name: 'asc' }, take: 2 })
  const [store, unitStore] = await prisma.warehouse.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, take: 2 })
  // Two rolls in a store: one to be of a category kept tracking after issue, one of a category that is not.
  const rolls = await prisma.stockPackage.findMany({
    where: { status: 'IN_STOCK', NOT: { item: { name: { contains: 'vhagar', mode: 'insensitive' } } } },
    select: { id: true, code: true, item: { select: { categoryId: true } } },
    take: 200,
  })
  const tracked = rolls[0]
  const plain = rolls.find((r) => r.item.categoryId !== tracked?.item.categoryId)
  if (!tracked || !plain || !unitA || !unitB || !store || !unitStore) {
    console.log('SKIP  needs two stickered rolls of two categories, two suppliers and two stores')
    return
  }

  try {
    await prisma.$transaction(
      async (tx) => {
        // The first roll's category is kept tracking after issue; the other's (and its parents') is not.
        await tx.itemCategory.update({ where: { id: tracked.item.categoryId! }, data: { trackOnFloor: true } })
        const isTracked = await onFloorRules(tx)
        if (isTracked(plain.item.categoryId)) {
          let c = await tx.itemCategory.findUnique({ where: { id: plain.item.categoryId! }, select: { id: true, parentId: true } })
          while (c) {
            await tx.itemCategory.update({ where: { id: c.id }, data: { trackOnFloor: false } })
            c = c.parentId ? await tx.itemCategory.findUnique({ where: { id: c.parentId }, select: { id: true, parentId: true } }) : null
          }
        }
        const challan = (n: string, data: { jobWorkerId: string; fromJobWorkerId?: string; sentById?: string | null }) =>
          tx.jobWorkChallan.create({
            data: { challanNumber: `ZZ-JW-${n}-${stamp}`, process: 'ZZ test', fromWarehouseId: store.id, toWarehouseId: unitStore.id, sentById: data.sentById === undefined ? user.id : data.sentById, jobWorkerId: data.jobWorkerId, fromJobWorkerId: data.fromJobWorkerId ?? null },
          })

        // ── Sent: the tracked roll is the job worker's from the challan ──
        const c1 = await challan('A', { jobWorkerId: unitA.id })
        await tx.stockPackage.updateMany({ where: { id: { in: [tracked.id, plain.id] } }, data: { warehouseId: unitStore.id } })
        const made = await afterChallanRollsSent(tx, { challanId: c1.id, challanNumber: c1.challanNumber, jobWorkerId: unitA.id, packageIds: [tracked.id, plain.id], userId: user.id })
        const h1 = await tx.packageHandover.findMany({ where: { referenceId: c1.id } })
        check(
          'a tracked roll on a challan is handed over to the job worker, from the store it left, in transit',
          made.length === 1 && h1.length === 1 && h1[0].packageId === tracked.id && h1[0].fromKind === 'STORE' && h1[0].fromId === store.id && h1[0].toKind === 'VENDOR' && h1[0].toId === unitA.id && h1[0].status === 'IN_TRANSIT' && h1[0].referenceType === 'JOB_WORK_CHALLAN' && h1[0].referenceNumber === c1.challanNumber,
          h1,
        )
        check('a roll of a category not kept tracking gets no hand-over', !h1.some((h) => h.packageId === plain.id))
        const link1 = await tx.traceLink.findFirst({ where: { parentKind: 'PACKAGE', parentCode: tracked.code, childKind: 'DOCUMENT', childCode: c1.challanNumber, eventType: JOB_WORK_OUT_EVENT } })
        check("the roll's story goes on to the challan (trace link)", !!link1 && link1.reversedAt === null, link1)
        const again = await afterChallanRollsSent(tx, { challanId: c1.id, challanNumber: c1.challanNumber, jobWorkerId: unitA.id, packageIds: [tracked.id], userId: user.id })
        check('a second call for the same challan writes nothing more', again.length === 0 && (await tx.packageHandover.count({ where: { packageId: tracked.id } })) === 1)
        const page = await findSticker(tx, tracked.code)
        check('the sticker page reads it as at the outside unit, sent on the challan (E35)', page?.status === 'At an outside unit' && !!page.holder?.name.includes(unitA.name) && !!page.holder?.name.includes(c1.challanNumber), page)

        // ── Sent on to another unit: the first unit had it ──
        const c2 = await challan('B', { jobWorkerId: unitB.id, fromJobWorkerId: unitA.id })
        await afterChallanRollsSent(tx, { challanId: c2.id, challanNumber: c2.challanNumber, jobWorkerId: unitB.id, packageIds: [tracked.id], userId: user.id })
        const first = await tx.packageHandover.findUniqueOrThrow({ where: { id: h1[0].id } })
        const second = await tx.packageHandover.findFirstOrThrow({ where: { referenceId: c2.id } })
        check("sent on, the first unit's hand-over is counted as sent (they had it to send on)", first.status === 'COUNTED' && Number(first.receivedQty) === Number(first.sentQty) && first.receivedById === user.id, first)
        check('…and the new one is from that unit to the next', second.fromKind === 'VENDOR' && second.fromId === unitA.id && second.toKind === 'VENDOR' && second.toId === unitB.id && second.status === 'IN_TRANSIT', second)

        // ── Back: the onward challan cancelled ──
        const cancelled = await afterChallanRollsBack(tx, { challanId: c2.id, userId: user.id })
        const after2 = await tx.packageHandover.findUniqueOrThrow({ where: { id: second.id } })
        const link2 = await tx.traceLink.findFirst({ where: { parentCode: tracked.code, childCode: c2.challanNumber, eventType: JOB_WORK_OUT_EVENT } })
        check('a challan cancelled cancels its hand-over still in transit', cancelled === 1 && after2.status === 'CANCELLED', after2)
        check('…and marks its trace link reversed, never deleted', !!link2 && link2.reversedAt !== null, link2)
        check("…while the first unit's count stands", (await tx.packageHandover.findUniqueOrThrow({ where: { id: first.id } })).status === 'COUNTED')
        check('a challan with nothing in transit cancels nothing', (await afterChallanRollsBack(tx, { challanId: c1.id, userId: user.id })) === 0)

        // ── The stickers a challan moved, from its own moves ──
        await tx.stockPackageMove.create({
          data: { packageId: plain.id, type: 'TRANSFERRED', qty: 1, balanceAfter: 1, warehouseId: store.id, toWarehouseId: unitStore.id, referenceType: 'JOB_WORK_CHALLAN', referenceId: c1.id, referenceNumber: c1.challanNumber, createdById: user.id },
        })
        check("the stickers a challan moved are read from its own moves", (await rollsSentOn(tx, c1.id)).includes(plain.id))

        // ── Nobody to sign for it ──
        const c3 = await challan('C', { jobWorkerId: unitA.id, sentById: null })
        const none = await afterChallanRollsSent(tx, { challanId: c3.id, challanNumber: c3.challanNumber, jobWorkerId: unitA.id, packageIds: [tracked.id], userId: null })
        check('with nobody to sign for it, nothing is written', none.length === 0 && (await tx.packageHandover.count({ where: { referenceId: c3.id } })) === 0)
        throw ROLLBACK
      },
      { timeout: 120_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  check('nothing the check made was kept', (await prisma.jobWorkChallan.count({ where: { challanNumber: { contains: stamp } } })) === 0)
}

main()
  .catch((e) => {
    console.error(String((e as Error).stack ?? e).replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'))
    fail++
  })
  .finally(async () => {
    console.log(`\n${pass} passed, ${fail} failed`)
    await prisma.$disconnect()
    process.exit(fail ? 1 : 0)
  })
