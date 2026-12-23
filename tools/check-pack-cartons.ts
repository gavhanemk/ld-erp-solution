/**
 * Cartons and Pack cartons (barcodes Phase 3, 23 Dec 2026; docs/superpowers/specs/2026-12-23-barcode-labelling-
 * packing-design.md §7.3, §8, §16): six-digit carton codes, pieces sealed by what is still inside for every owner,
 * cartons closed at the Packing step (receipt, tags, carton), undone, emptied and moved.
 *
 *   npx tsx tools/check-pack-cartons.ts --pure      the codes alone, no database
 *
 * Without --pure, on the test copy lderp_restore_thread_test only, after the migration 20261223180000, inside one
 * transaction that always throws, so nothing is kept. From apps/api:
 *
 *   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_restore_thread_test?schema=ld_erp" \
 *   DIRECT_URL="$DATABASE_URL" npx tsx ../../tools/check-pack-cartons.ts
 */
import { cartonCodeCandidates } from '../apps/api/src/services/fgCarton.service'

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 700)}` : ''}`)
}

async function pure() {
  const old = cartonCodeCandidates('CT-0045')
  check("cartonCodeCandidates: CT-0045 → the six-digit form first, then the old forms", JSON.stringify(old) === JSON.stringify(['CT-000045', 'CT-0045', 'CT-45']), old)
  const big = cartonCodeCandidates('ct 1234567')
  check('cartonCodeCandidates: past six digits the number is kept whole', big[0] === 'CT-1234567', big)
}

const ROLLBACK = new Error('ROLLBACK')
const STYLE = 'TE-TS-2601'

/** The refusal's code and message, or 'not refused'. */
async function refusal(run: () => Promise<unknown>): Promise<{ code?: string; message: string }> {
  try {
    await run()
    return { message: 'not refused' }
  } catch (e) {
    return { code: (e as { code?: string }).code, message: (e as Error).message }
  }
}

/** Database checks, on the test copy only, in one transaction that always throws. */
async function database() {
  const { prisma } = await import('../packages/database/src/index')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_restore_thread_test') {
    console.error(`Refusing to run: ${db} is not the test copy.`)
    process.exitCode = 2
    return
  }
  const { createMo, createMoSchema } = await import('../apps/api/src/routes/production.routes')
  const { createSalesOrderSchema, prepareOrder } = await import('../apps/api/src/routes/sales.routes')
  const { createFgReceipt, createSchema: fgSchema } = await import('../apps/api/src/routes/finishedGoods.routes')
  const cartons = await import('../apps/api/src/services/fgCarton.service')
  const { recordMovement } = await import('../apps/api/src/services/stock.service')

  const style = await prisma.style.findUnique({ where: { code: STYLE }, include: { sizeGroup: { include: { sizes: { orderBy: { sequence: 'asc' } } } } } })
  const item = await prisma.item.findFirst({
    where: { styleId: style?.id ?? '', type: 'FINISHED_GOOD', isActive: true, variants: { none: {} }, color: { not: null } },
    select: { id: true, code: true, color: true },
    orderBy: { code: 'asc' },
  })
  const brand = await prisma.brand.findFirst({ where: { isActive: true, isDefault: true }, select: { id: true } })
  const customer = await prisma.customer.findFirst({ where: { isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true } })
  const user = await prisma.user.findFirst({ where: { role: { name: { in: ['Super Admin', 'Admin'] } } }, select: { id: true } })
  const company = await prisma.warehouse.findFirst({ select: { companyId: true } })
  if (!style?.sizeGroup || style.sizeGroup.sizes.length < 2 || !item || !brand || !customer || !user || !company) throw new Error(`test data missing for ${STYLE}`)
  const [S1] = style.sizeGroup.sizes
  const before = await prisma.fgCarton.count()
  const stamp = Date.now().toString(36).slice(-5).toUpperCase()

  try {
    await prisma.$transaction(
      async (tx) => {
        const storeA = await tx.warehouse.create({ data: { name: `ZZTEST carton store A ${stamp}`, code: `ZZCA-${stamp}`, kind: 'FINISHED_GOODS', companyId: company.companyId }, select: { id: true, name: true } })
        const storeB = await tx.warehouse.create({ data: { name: `ZZTEST carton store B ${stamp}`, code: `ZZCB-${stamp}`, kind: 'FINISHED_GOODS', companyId: company.companyId }, select: { id: true, name: true } })
        void storeB

        const code = await cartons.nextCartonCode(tx)
        check(`nextCartonCode: CT- and six digits (${code})`, /^CT-\d{6,}$/.test(code), code)

        // ── Task 2: a job-work order's goods (the customer's), packed in the store ──
        const { header, lines } = await prepareOrder(
          tx,
          createSalesOrderSchema.parse({ customerId: customer.id, brandId: brand.id, isJobWork: true, customerPORef: `ZZPC-${stamp}`, lines: [{ itemId: item.id, color: item.color, totalQty: 10, unitPrice: 50, sizes: [{ sizeId: S1.id, qty: 10 }] }] }),
        )
        const jwSo = await tx.salesOrder.create({ data: { ...header, soNumber: `ZZ-PCSO-${stamp}`, status: 'CONFIRMED', createdById: user.id, lines: { create: lines } }, include: { lines: true } })
        const jwMo = await createMo(tx, createMoSchema.parse({ soId: jwSo.id, release: true, lines: [{ soLineId: jwSo.lines[0].id, sizes: [{ sizeId: S1.id, qty: 10 }] }] }), user.id)
        await createFgReceipt(tx, fgSchema.parse({ warehouseId: storeA.id, soId: jwSo.id, moId: jwMo.id, lines: [{ itemId: item.id, sizeId: S1.id, qty: 10 }] }), user.id)
        const owner = { ownership: 'CUSTOMER_OWNED' as const, ownerCustomerId: customer.id }
        const packed = await cartons
          .packCarton(tx, { warehouseId: storeA.id, soId: jwSo.id, lines: [{ itemId: item.id, sizeId: S1.id, qty: 6 }] }, user.id)
          .catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
        const jwCarton = 'carton' in packed ? await tx.fgCarton.findUnique({ where: { id: packed.carton.id }, select: { id: true, code: true, ownership: true, ownerCustomerId: true, lines: { select: { id: true } } } }) : null
        check(
          `store packing of customer goods: 6 of ${customer.name}'s ${item.code} (job work) → a carton of their goods`,
          jwCarton?.ownership === 'CUSTOMER_OWNED' && jwCarton.ownerCustomerId === customer.id,
          jwCarton ?? packed,
        )
        const out = (qty: number) =>
          recordMovement(tx, { itemId: item.id, warehouseId: storeA.id, sizeId: S1.id, grade: 'A', ...owner, transactionType: 'ADJUSTMENT', direction: 'OUT', qty, referenceType: 'ZZTEST', referenceId: `zz-${stamp}` })
        const five = await refusal(() => out(5))
        check(`customer goods sealed: taking 5 of their pieces out of the store by hand → refused PACKED_IN_CARTONS (only 4 loose)`, five.code === 'PACKED_IN_CARTONS', five)
        const four = await refusal(() => out(4))
        check('customer goods sealed: taking the 4 loose ones → goes through', four.message === 'not refused', four)
        if (jwCarton) {
          await tx.fgCartonLine.update({ where: { id: jwCarton.lines[0].id }, data: { outQty: 2 } })
          const spots = await (cartons.packedBySpot as (...a: unknown[]) => Promise<Map<string, number>>)(tx, [item.id], undefined, owner)
          const inside = spots.get(`${item.id}|${storeA.id}|${S1.id}|A`)
          check('inside only: 6 packed, 2 taken out → 4 counted as sealed', inside === 4, Object.fromEntries(spots))
          await tx.fgCartonLine.update({ where: { id: jwCarton.lines[0].id }, data: { outQty: 0 } })
        }
        throw ROLLBACK
      },
      { timeout: 180_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  const after = await prisma.fgCarton.count()
  check('Nothing kept: no carton left on the copy', after === before, { before, after })
  await prisma.$disconnect()
}

async function main() {
  await pure()
  if (!process.argv.includes('--pure')) await database()
  console.log(`\n${pass} passed, ${fail} failed`)
  if (!process.exitCode) process.exitCode = fail ? 1 : 0
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
