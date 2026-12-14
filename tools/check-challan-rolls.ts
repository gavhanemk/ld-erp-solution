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
import {
  afterChallanRollsBack,
  afterChallanRollsReturned,
  afterChallanRollsSent,
  JOB_WORK_OUT_EVENT,
  onFloorRules,
  rollsSentOn,
  undoChallanRollsReturned,
} from '../apps/api/src/services/sticker/custody.service'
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

        // ── Back from the unit on a receipt (the third function, agreed 12 Dec 2026) ──
        // A refused call runs in a savepoint, as its own request would be rolled back.
        const refusal = async (run: () => Promise<unknown>) => {
          await tx.$executeRawUnsafe('SAVEPOINT refused')
          try {
            await run()
            await tx.$executeRawUnsafe('RELEASE SAVEPOINT refused')
            return null
          } catch (e) {
            await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT refused')
            return (e as { code?: string }).code ?? 'ERROR'
          }
        }
        const why = await tx.lossReason.create({ data: { name: `ZZ Process loss ${stamp}`, paidBy: 'VENDOR', appliesTo: 'BOTH' } })
        await tx.stockPackage.update({ where: { id: tracked.id }, data: { qty: 40, status: 'IN_STOCK', warehouseId: unitStore.id } })
        const c4 = await challan('D', { jobWorkerId: unitA.id })
        await tx.stockPackageMove.create({
          data: { packageId: tracked.id, type: 'TRANSFERRED', qty: 40, balanceAfter: 40, warehouseId: store.id, toWarehouseId: unitStore.id, referenceType: 'JOB_WORK_CHALLAN', referenceId: c4.id, referenceNumber: c4.challanNumber, createdById: user.id },
        })
        await afterChallanRollsSent(tx, { challanId: c4.id, challanNumber: c4.challanNumber, jobWorkerId: unitA.id, packageIds: [tracked.id], userId: user.id })
        const back = (n: string, rolls: Parameters<typeof afterChallanRollsReturned>[1]['rolls'], challanId = c4.id) =>
          afterChallanRollsReturned(tx, { returnId: `zz-ret-${n}-${stamp}`, returnNumber: `ZZ-JWR-${n}-${stamp}`, challanId, jobWorkerId: unitA.id, userId: user.id, rolls })
        check('a roll that did not go out on the challan is refused', (await refusal(() => back('X', [{ packageId: plain.id, usedQty: 1, backQty: 0 }]))) === 'NOT_ON_CHALLAN')
        check('a loss with no reason is refused', (await refusal(() => back('X', [{ packageId: tracked.id, usedQty: 30, losses: [{ qty: 1.2, lossReasonId: '' }], backQty: 8.8, warehouseId: store.id }]))) === 'NO_LOSS_REASON')
        check('used and lost more than the roll held is refused', (await refusal(() => back('X', [{ packageId: tracked.id, usedQty: 41, backQty: 0 }]))) === 'OVER_ROLL')
        check('nothing back with metres not accounted for is refused, as on a lay', (await refusal(() => back('X', [{ packageId: tracked.id, usedQty: 30, losses: [{ qty: 1.2, lossReasonId: why.id }], backQty: 0 }]))) === 'ROLL_NOT_ACCOUNTED')

        // 40 out: 30 used, 1.2 lost (process loss), 8.5 back measured where 8.8 should be left.
        const r1 = `zz-ret-R1-${stamp}`
        await back('R1', [{ packageId: tracked.id, usedQty: 30, losses: [{ qty: 1.2, lossReasonId: why.id }], backQty: 8.5, warehouseId: store.id, rack: 'B2' }])
        const pkgBack = await tx.stockPackage.findUniqueOrThrow({ where: { id: tracked.id } })
        check('unworked back: the SAME sticker returns to the store with the measured 8.5', pkgBack.status === 'IN_STOCK' && pkgBack.warehouseId === store.id && Number(pkgBack.qty) === 8.5 && pkgBack.rack === 'B2', pkgBack)
        const backMoves = await tx.stockPackageMove.findMany({ where: { packageId: tracked.id, referenceId: r1 } })
        check(
          'what the unit used is CONSUMED (30), the process loss a LOSS with its reason (1.2)',
          backMoves.some((m) => m.type === 'CONSUMED' && Number(m.qty) === -30) && backMoves.some((m) => m.type === 'LOSS' && Number(m.qty) === -1.2 && m.lossReasonId === why.id),
          backMoves,
        )
        const out4 = await tx.packageHandover.findFirstOrThrow({ where: { packageId: tracked.id, referenceId: c4.id } })
        check('the hand-over to the unit closes: they had all 40', out4.status === 'COUNTED' && Number(out4.receivedQty) === 40, out4)
        const way = await tx.packageHandover.findFirstOrThrow({ where: { packageId: tracked.id, referenceType: 'JOB_WORK_RETURN', referenceId: r1 } })
        check('the 0.3 short on what came back is held against the unit on the hand-over back', way.fromKind === 'VENDOR' && way.fromId === unitA.id && Number(way.sentQty) === 8.8 && Number(way.receivedQty) === 8.5 && Number(way.shortQty) === 0.3, way)
        const usedLink = await tx.traceLink.findFirst({ where: { parentCode: tracked.code, childCode: `ZZ-JWR-R1-${stamp}`, reversedAt: null } })
        check("the roll's story goes on to the receipt, for the 30 used", Number(usedLink?.qty) === 30, usedLink)
        check('the sticker page reads it as in store again, not at the unit', (await findSticker(tx, tracked.code))?.status !== 'At an outside unit')

        // The receipt cancelled: back at the unit as it was.
        await undoChallanRollsReturned(tx, { returnId: r1, returnNumber: `ZZ-JWR-R1-${stamp}`, userId: user.id })
        const undone = await tx.stockPackage.findUniqueOrThrow({ where: { id: tracked.id } })
        check('a receipt cancelled puts the roll back at the unit with its 40', undone.status === 'IN_STOCK' && undone.warehouseId === unitStore.id && Number(undone.qty) === 40, undone)
        check(
          '…opens the hand-over to the unit again and cancels the one back',
          (await tx.packageHandover.findUniqueOrThrow({ where: { id: out4.id } })).status === 'IN_TRANSIT' && (await tx.packageHandover.findUniqueOrThrow({ where: { id: way.id } })).status === 'CANCELLED',
        )
        check("…and marks the receipt's trace link reversed", (await tx.traceLink.findFirst({ where: { parentCode: tracked.code, childCode: `ZZ-JWR-R1-${stamp}` } }))?.reversedAt != null)

        // Back again, then moved on: the receipt can no longer be cancelled.
        const r2 = `zz-ret-R2-${stamp}`
        await back('R2', [{ packageId: tracked.id, usedQty: 30, losses: [{ qty: 1.2, lossReasonId: why.id }], backQty: 8.8, warehouseId: store.id }])
        await tx.stockPackageMove.create({ data: { packageId: tracked.id, type: 'RACKED', qty: 0, balanceAfter: 8.8, warehouseId: store.id, notes: 'ZZ moved on', createdById: user.id, createdAt: new Date(Date.now() + 60_000) } })
        check('once the roll has moved since, the receipt cannot be cancelled', (await refusal(() => undoChallanRollsReturned(tx, { returnId: r2, userId: user.id }))) === 'ROLL_MOVED_SINCE')

        // A roll of a category not kept tracking, used up at the unit: its sticker is used up, no hand-overs.
        await tx.stockPackage.update({ where: { id: plain.id }, data: { qty: 10, status: 'IN_STOCK', warehouseId: unitStore.id } })
        await back('R3', [{ packageId: plain.id, usedQty: 9.5, losses: [{ qty: 0.5, lossReasonId: why.id }], backQty: 0 }], c1.id)
        const usedUp = await tx.stockPackage.findUniqueOrThrow({ where: { id: plain.id } })
        check('a roll used up at the unit is used up on its sticker; untracked, it has no hand-overs', usedUp.status === 'EMPTY' && Number(usedUp.qty) === 0 && (await tx.packageHandover.count({ where: { packageId: plain.id } })) === 0, usedUp)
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
