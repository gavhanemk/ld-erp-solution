/**
 * Cartons stay flexible until the invoice (28 Dec 2026): a carton edited (pieces in from loose stock, out to it), split
 * into a new carton, merged into another — in the store and on a draft challan, whose lines follow — then, once the
 * challan is dispatched, re-packed between its cartons with each size's total unchanged and its packing list redrawn.
 *
 * On the production test copy lderp_restore_production only, inside one transaction that always throws, so nothing is
 * kept. Uses its order LDCM-2627-0002 (its line pointed at the White shirt inside the transaction) and makes its own
 * stock and cartons. From apps/api (scratchpad run-prod-check.sh tools check-carton-edit.ts).
 */

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 600)}` : ''}`)
}
const ROLLBACK = new Error('ROLLBACK')
async function codeOf(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn()
    return 'done'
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
  const edit = await import('../apps/api/src/services/fgCartonEdit.service')
  const { recordMovement } = await import('../apps/api/src/services/stock.service')

  const user = await prisma.user.findFirstOrThrow({ where: { email: 'test.admin@ldcm.test' }, select: { id: true } })
  const so = await prisma.salesOrder.findFirstOrThrow({
    where: { soNumber: 'LDCM-2627-0002' },
    select: { id: true, lines: { select: { id: true, itemId: true, color: true, item: { select: { variants: { select: { id: true, color: true } } } }, sizes: { select: { sizeId: true, size: { select: { code: true } } } } } } },
  })
  const line = so.lines.find((l) => l.sizes.length >= 2)!
  const itemId = (line.item?.variants.find((v) => v.color?.toUpperCase() === line.color?.toUpperCase()) ?? line.item?.variants[0])?.id ?? line.itemId!
  const [S1, S2] = line.sizes
  const store = await prisma.warehouse.findFirstOrThrow({ where: { isActive: true, departmentId: null }, orderBy: { name: 'asc' }, select: { id: true } })

  try {
    await prisma.$transaction(
      async (tx) => {
        if (itemId !== line.itemId) await tx.salesOrderLine.update({ where: { id: line.id }, data: { itemId } })
        for (const s of [S1, S2]) {
          await recordMovement(tx, { itemId, warehouseId: store.id, sizeId: s.sizeId, grade: 'A', transactionType: 'ADJUSTMENT', direction: 'IN', qty: 10, unitRate: 100, referenceType: 'ZZTEST', referenceId: 'zz-carton-edit', brandId: null })
        }
        const L = (sizeId: string, qty: number) => ({ itemId, sizeId, grade: 'A' as const, qty })
        const inside = async (id: string) => {
          const c = await tx.fgCarton.findUniqueOrThrow({ where: { id }, select: { status: true, dcId: true, lines: { select: { sizeId: true, qty: true, outQty: true } } } })
          const q = (sz: string) => c.lines.filter((l) => l.sizeId === sz).reduce((t, l) => t + l.qty - l.outQty, 0)
          return { s1: q(S1.sizeId), s2: q(S2.sizeId), status: c.status, dcId: c.dcId }
        }
        // A carton for the order, mixed sizes: S1 × 2, S2 × 1.
        const A = (await cartons.packCarton(tx, { warehouseId: store.id, soId: so.id, lines: [L(S1.sizeId, 2), L(S2.sizeId, 1)] }, user.id)).carton

        // Its sticker printed once.
        await tx.fgCarton.update({ where: { id: A.id }, data: { printCount: 1, lastPrintedAt: new Date() } })
        // 1. Edited in the store: S1 2 → 4 (2 in from loose), S2 1 → 0 (back to loose).
        await edit.editCarton(tx, A.id, { lines: [L(S1.sizeId, 4), L(S2.sizeId, 0)] }, user.id)
        let a = await inside(A.id)
        check('edit: S1 4, S2 0, still sealed', a.s1 === 4 && a.s2 === 0 && a.status === 'PACKED', a)
        const afterEdit = await tx.fgCarton.findUniqueOrThrow({ where: { id: A.id }, select: { printCount: true, lastPrintedAt: true, lines: { select: { qty: true, outQty: true } } } })
        check('its printed sticker is now marked for reprint', afterEdit.printCount === 0 && !!afterEdit.lastPrintedAt, afterEdit)
        check('its pieces are what is inside (the sticker reads 4, not what was first packed)', afterEdit.lines.reduce((t, l) => t + l.qty, 0) === 4 && afterEdit.lines.every((l) => l.outQty === 0), afterEdit.lines)
        const moves = await tx.fgCartonMove.findMany({ where: { cartonId: A.id }, select: { kind: true } })
        check('edit is in its history: put in and taken out', moves.some((m) => m.kind === 'PUT_IN') && moves.some((m) => m.kind === 'TAKE_OUT'), moves)
        check('putting in more than is loose is refused', (await codeOf(() => edit.editCarton(tx, A.id, { lines: [L(S1.sizeId, 999)] }, user.id))) === 'NOT_ENOUGH_FREE')
        check('nothing changed is said so', (await codeOf(() => edit.editCarton(tx, A.id, { lines: [L(S1.sizeId, 4)] }, user.id))) === 'NOTHING_CHANGED')

        // 2. Split: 2 of S1 into a new carton; 3. merged back.
        const sp = await edit.splitCarton(tx, A.id, { lines: [L(S1.sizeId, 2)] }, user.id)
        a = await inside(A.id)
        const b = await inside(sp.toId)
        check(`split: ${sp.to} made with 2, ${A.code} keeps 2`, a.s1 === 2 && b.s1 === 2 && sp.to !== A.code, { a, b })
        check('splitting everything is refused', (await codeOf(() => edit.splitCarton(tx, A.id, { lines: [L(S1.sizeId, 2)] }, user.id))) === 'ALL_OF_IT')
        await edit.mergeCartons(tx, sp.toId, A.id, {}, user.id)
        a = await inside(A.id)
        check(`merge: ${sp.to} back into ${A.code} (4), ${sp.to} empty`, a.s1 === 4 && (await inside(sp.toId)).status === 'EMPTY', { a, b: await inside(sp.toId) })

        // 4. On a draft challan: the carton plus 1 loose S2 typed beside it.
        const order = await challans.loadOpenOrder(tx, so.id)
        const base = { soId: so.id, warehouseId: store.id, dcDate: new Date() }
        const dc = await challans.writeFromWindow(tx, order, challans.challanSchema.parse({ ...base, cartonIds: [A.id], lines: [{ soLineId: line.id, sizes: [{ sizeId: S2.sizeId, qty: 1 }], overNote: null }] }), null, user.id)
        const dcLines = async () => {
          const d = await tx.deliveryChallan.findUniqueOrThrow({ where: { id: dc.id }, include: { lines: { include: { sizes: true } } } })
          const q = (sz: string) => d.lines.flatMap((l) => l.sizes).filter((z) => z.sizeId === sz).reduce((t, z) => t + Number(z.qty), 0)
          return { s1: q(S1.sizeId), s2: q(S2.sizeId), cartons: d.cartons }
        }
        await edit.editCarton(tx, A.id, { lines: [L(S1.sizeId, 3)] }, user.id)
        let d = await dcLines()
        check('editing a carton on a draft challan: its lines follow (S1 3), the loose S2 stays (1)', d.s1 === 3 && d.s2 === 1, d)
        const sp2 = await edit.splitCarton(tx, A.id, { lines: [L(S1.sizeId, 1)] }, user.id)
        d = await dcLines()
        check(`splitting on the challan: ${sp2.to} goes on it too, totals the same, 2 cartons`, d.s1 === 3 && d.s2 === 1 && d.cartons === 2 && (await inside(sp2.toId)).dcId === dc.id, d)
        const loose = (await cartons.packCarton(tx, { warehouseId: store.id, soId: so.id, lines: [L(S2.sizeId, 1)] }, user.id)).carton
        check('merging a carton on the challan with one in the store is refused', (await codeOf(() => edit.mergeCartons(tx, loose.id, A.id, {}, user.id))) === 'ON_CHALLAN')

        // 5. Dispatched: edits refused; re-pack moves pieces between the challan's cartons.
        await challans.dispatchDraft(tx, dc.id, user.id)
        check('editing a dispatched carton is refused, pointing to Re-pack', (await codeOf(() => edit.editCarton(tx, A.id, { lines: [L(S1.sizeId, 1)] }, user.id))) === 'DISPATCHED')
        const view = await edit.repackView(tx, dc.id)
        check('the re-pack window lists both cartons and the totals', view.cartons.length === 2 && view.rows.reduce((t, r) => t + r.total, 0) === 3, view)
        check(
          'a re-pack that changes a size’s total is refused',
          (await codeOf(() => edit.repackChallan(tx, dc.id, { cartons: [{ id: A.id, lines: [L(S1.sizeId, 3)] }, { id: sp2.toId, lines: [L(S1.sizeId, 1)] }] }, user.id))) === 'REPACK_TOTALS',
        )
        const out = await edit.repackChallan(
          tx,
          dc.id,
          { cartons: [{ id: A.id, lines: [L(S1.sizeId, 1)] }, { id: sp2.toId, lines: [L(S1.sizeId, 1)] }, { id: null, lines: [L(S1.sizeId, 1)] }] },
          user.id,
        )
        check(`re-pack: 1 + 1 + a new carton ${out.made[0]} with 1; 3 cartons`, out.cartons === 3 && out.made.length === 1 && (await inside(A.id)).s1 === 1, out)
        const made = await tx.fgCarton.findFirst({ where: { code: out.made[0] }, select: { status: true, dcId: true } })
        check('the new carton is on the dispatched challan, dispatched', made?.status === 'DISPATCHED' && made.dcId === dc.id, made)
        const pl = await tx.packingList.findUnique({ where: { dcId: dc.id }, select: { snapshot: true } })
        const plCartons = (pl?.snapshot as { cartons?: unknown[] } | null)?.cartons?.length ?? 0
        check('its packing list is drawn again: 3 cartons', plCartons === 3, plCartons)
        const stockBefore = await tx.stockLedger.count({ where: { referenceId: dc.id } })
        check('re-packing moved no stock', stockBefore > 0 && (await tx.stockLedger.count({ where: { referenceId: dc.id } })) === stockBefore)

        // 6. Billed: final. The invoice cancelled: re-packing is open again.
        const inv = await tx.salesInvoice.create({
          data: { invoiceNumber: `ZZ-INV-${Date.now()}`, invoiceDate: new Date(), customerId: (await tx.salesOrder.findUniqueOrThrow({ where: { id: so.id }, select: { customerId: true } })).customerId, soId: so.id, dcId: dc.id, status: 'UNPAID', subtotal: 0, totalAmount: 0, balanceAmount: 0 } as never,
          select: { id: true },
        })
        const both = { cartons: [{ id: A.id, lines: [L(S1.sizeId, 1)] }, { id: sp2.toId, lines: [L(S1.sizeId, 2)] }] }
        check('once invoiced, re-packing is refused', (await codeOf(() => edit.repackChallan(tx, dc.id, both, user.id))) === 'BILLED')
        await tx.salesInvoice.update({ where: { id: inv.id }, data: { status: 'CANCELLED' } })
        check('the invoice cancelled: re-packing works again', (await codeOf(() => edit.repackChallan(tx, dc.id, both, user.id))) === 'done')
        throw ROLLBACK
      },
      { timeout: 120_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) check('ran to the end', false, (e as Error).stack ?? String(e))
  }
  console.log(`\n${pass} passed, ${fail} failed · rolled back`)
  process.exitCode = fail ? 1 : 0
  await prisma.$disconnect()
}

void main()
