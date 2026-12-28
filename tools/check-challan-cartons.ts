/**
 * The sales order's delivery challan takes cartons (28 Dec 2026): whole cartons picked beside typed loose pieces on
 * one challan, the cartons' pieces added to its lines, a scan in Cartons → Dispatch keeping what was typed, the check
 * before it goes, and dispatch sending both — cartons marked dispatched, a packing list issued.
 *
 * On the production test copy lderp_restore_production only, inside one transaction that always throws, so nothing
 * is kept. Uses an open order of ours and makes its own stock and cartons. From apps/api (scratchpad
 * run-prod-check.sh tools check-challan-cartons.ts).
 */

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 700)}` : ''}`)
}
const ROLLBACK = new Error('ROLLBACK')

async function refused(fn: () => Promise<unknown>): Promise<string | null> {
  try {
    await fn()
    return null
  } catch (e) {
    return (e as { code?: string }).code ?? (e as Error).message
  }
}

async function main() {
  const { prisma } = await import('../packages/database/src/index')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_restore_production') {
    console.error(`Refusing to run: ${db} is not the production test copy.`)
    process.exitCode = 2
    return
  }
  const challans = await import('../apps/api/src/routes/challan.routes')
  const cartons = await import('../apps/api/src/services/fgCarton.service')
  const { recordMovement, balanceOf } = await import('../apps/api/src/services/stock.service')

  const user = await prisma.user.findFirstOrThrow({ where: { email: 'test.admin@ldcm.test' }, select: { id: true } })
  // Our own open order LDCM-2627-0002. Its line names the parent shirt; inside the transaction (rolled back) it is
  // pointed at the colour variant, which holds the stock.
  const so = await prisma.salesOrder.findFirstOrThrow({
    where: { soNumber: 'LDCM-2627-0002' },
    select: { id: true, soNumber: true, lines: { select: { id: true, itemId: true, color: true, item: { select: { variants: { select: { id: true, color: true } } } }, sizes: { select: { sizeId: true, size: { select: { code: true } } } } } } },
  })
  const line = so.lines.find((l) => l.itemId && l.sizes.length >= 2)
  if (!line) throw new Error('LDCM-2627-0002 has no line with two sizes')
  const variant = line.item?.variants.find((v) => v.color?.toUpperCase() === line.color?.toUpperCase()) ?? line.item?.variants[0]
  const itemId = variant?.id ?? itemId
  const [S1, S2] = line.sizes
  const other = await prisma.salesOrder.findFirstOrThrow({ where: { id: { not: so.id } }, select: { id: true } })
  const store = await prisma.warehouse.findFirstOrThrow({ where: { isActive: true, departmentId: null }, orderBy: { name: 'asc' }, select: { id: true, name: true } })
  console.log(`order ${so.soNumber}, line item ${line.itemId}, sizes ${S1.size.code}/${S2.size.code}, store ${store.name}`)

  try {
    await prisma.$transaction(
      async (tx) => {
        const stamp = Date.now()
        if (itemId !== line.itemId) await tx.salesOrderLine.update({ where: { id: line.id }, data: { itemId } })
        // Stock: 10 of each size in the store, loose.
        for (const s of [S1, S2]) {
          await recordMovement(tx, { itemId: itemId, warehouseId: store.id, sizeId: s.sizeId, grade: 'A', transactionType: 'ADJUSTMENT', direction: 'IN', qty: 10, unitRate: 100, referenceType: 'ZZTEST', referenceId: `zz-${stamp}`, brandId: null })
        }
        const before = (await balanceOf(tx, { itemId: itemId, warehouseId: store.id, sizeId: S1.sizeId, grade: 'A', brandId: null })).qty
        // Cartons: A packed for the order (S1 2 + S2 1), B for no order (S2 2), C for another order.
        const A = await cartons.packCarton(tx, { warehouseId: store.id, soId: so.id, lines: [{ itemId: itemId, sizeId: S1.sizeId, grade: 'A', qty: 2 }, { itemId: itemId, sizeId: S2.sizeId, grade: 'A', qty: 1 }] }, user.id)
        const B = await cartons.packCarton(tx, { warehouseId: store.id, soId: null, lines: [{ itemId: itemId, sizeId: S2.sizeId, grade: 'A', qty: 2 }] }, user.id)
        const C = await cartons.packCarton(tx, { warehouseId: store.id, soId: other.id, lines: [{ itemId: itemId, sizeId: S1.sizeId, grade: 'A', qty: 1 }] }, user.id).catch((e) => e as Error)
        // packCarton gives { carton, soNumber }.
        const idOf = (c: unknown) => (c as { carton: { id: string } }).carton.id

        // 1. What the challan can carry.
        const listed = await cartons.cartonsForChallan(tx, so.id, store.id, null)
        check('the order’s carton and a carton for no order are listed', listed.some((c) => c.id === idOf(A)) && listed.some((c) => c.id === idOf(B)), listed.map((c) => c.code))
        if (!(C instanceof Error)) check('a carton packed for another order is not listed', !listed.some((c) => c.id === idOf(C)))

        // 2. Saved with 2 loose S1 pieces typed and carton A: lines hold both.
        const order = await challans.loadOpenOrder(tx, so.id)
        const base = { soId: so.id, warehouseId: store.id, dcDate: new Date() }
        const typed = [{ soLineId: line.id, sizes: [{ sizeId: S1.sizeId, qty: 2 }], overNote: null }]
        const dc = await challans.writeFromWindow(tx, order, challans.challanSchema.parse({ ...base, cartonIds: [idOf(A)], lines: typed }), null, user.id)
        const linesNow = async () => {
          const d = await tx.deliveryChallan.findUniqueOrThrow({ where: { id: dc.id }, include: { lines: { include: { sizes: true } } } })
          const qty = (sizeId: string) => d.lines.flatMap((l) => l.sizes).filter((z) => z.sizeId === sizeId).reduce((t, z) => t + Number(z.qty), 0)
          return { s1: qty(S1.sizeId), s2: qty(S2.sizeId), cartons: d.cartons }
        }
        let now = await linesNow()
        check('lines = 2 typed + carton A (S1 4, S2 1)', now.s1 === 4 && now.s2 === 1, now)
        check('the challan counts 1 carton', now.cartons === 1, now)
        check('carton A is loaded on the draft', (await tx.fgCarton.findUniqueOrThrow({ where: { id: idOf(A) } })).dcId === dc.id)
        const typedPart = await cartons.typedOn(tx, dc.id)
        check('what was typed reads back as 2 loose S1', typedPart.pieces.length === 1 && typedPart.pieces[0].qty === 2 && typedPart.pieces[0].sizeId === S1.sizeId, typedPart.pieces)

        // 3. Cartons → Dispatch: carton B scanned on, then A taken off; the 2 typed stay.
        await cartons.addCartonToChallan(tx, { soId: so.id, dcId: dc.id, code: (B as { carton: { code: string } }).carton.code }, user.id)
        now = await linesNow()
        check('a scan adds carton B and keeps the typed pieces (S1 4, S2 3)', now.s1 === 4 && now.s2 === 3, now)
        await cartons.removeCartonFromChallan(tx, dc.id, idOf(A), user.id)
        now = await linesNow()
        check('taking A off keeps the typed pieces (S1 2, S2 2)', now.s1 === 2 && now.s2 === 2, now)

        // 4. The window again: A back on, B dropped.
        await challans.writeFromWindow(tx, order, challans.challanSchema.parse({ ...base, cartonIds: [idOf(A)], lines: typed }), { id: dc.id, dcNumber: dc.dcNumber }, user.id)
        now = await linesNow()
        check('the window puts A back and drops B (S1 4, S2 1)', now.s1 === 4 && now.s2 === 1, now)
        check('carton B is off the draft', (await tx.fgCarton.findUniqueOrThrow({ where: { id: idOf(B) } })).dcId === null)

        // 5. Refused: a draft with cartons changed without saying which; a carton of another order picked.
        check(
          'a save without cartonIds on a draft with cartons is refused',
          (await refused(() => challans.writeFromWindow(tx, order, challans.challanSchema.parse({ ...base, lines: typed }), { id: dc.id, dcNumber: dc.dcNumber }, user.id))) === 'HAS_CARTONS',
        )
        if (!(C instanceof Error)) {
          check('a carton of another order is refused', (await refused(() => cartons.cartonsPicked(tx, order, store.id, [idOf(C)], dc.id))) === 'OTHER_ORDER')
        }
        check('cartons only, nothing typed, is accepted by the schema', challans.challanSchema.safeParse({ ...base, cartonIds: [idOf(A)], lines: [] }).success)
        check('nothing at all is refused by the schema', !challans.challanSchema.safeParse({ ...base, cartonIds: [], lines: [] }).success)

        // 6. Dispatched: the cartons' pieces and the loose ones leave; A dispatched; a packing list issued.
        await challans.dispatchDraft(tx, dc.id, user.id)
        const after = (await balanceOf(tx, { itemId: itemId, warehouseId: store.id, sizeId: S1.sizeId, grade: 'A', brandId: null })).qty
        check('S1 stock drops by 4 (2 from the carton, 2 loose)', Math.round(before - after) === 4, { before, after })
        check('carton A is dispatched', (await tx.fgCarton.findUniqueOrThrow({ where: { id: idOf(A) } })).status === 'DISPATCHED')
        const pl = await tx.packingList.findFirst({ where: { dcId: dc.id } })
        check('a packing list is issued with the challan', !!pl, pl?.plNumber)

        // 7. More loose typed than the store has loose: dispatch is refused (whatever other stock the copy holds).
        const dc2 = await challans.writeFromWindow(
          tx,
          order,
          challans.challanSchema.parse({ ...base, cartonIds: [], lines: [{ soLineId: line.id, sizes: [{ sizeId: S2.sizeId, qty: 9999 }], overNote: 'Check: more than the store holds' }] }),
          null,
          user.id,
        )
        const why = await refused(() => challans.dispatchDraft(tx, dc2.id, user.id))
        check('typing more than is loose is refused at dispatch', why === 'PACKED_IN_CARTONS' || why === 'INSUFFICIENT_STOCK', why)
        throw ROLLBACK
      },
      { timeout: 120_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) {
      check('ran to the end', false, (e as Error).stack ?? String(e))
    }
  }
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exitCode = fail ? 1 : 0
  await prisma.$disconnect()
}

void main()
