/**
 * A bundle's page once its pieces are packed (Step 7 of the after-cutting work, 26 Dec 2026): the carton each part
 * went into — "4 pcs packed in CT-…", B-grade said — and, all of it packed, the status "Packed in CT-…" instead of
 * "Finished on the floor". A carton undone is no longer named. Reads only; the packing itself is the barcode work's.
 *
 *   npx tsx tools/check-bundle-packed.ts --pure      the words alone, no database
 *
 * Without --pure, on a test copy only (lderp_restore_thread_test, or the throwaway lderp_picker_ac), inside one
 * transaction that always throws, so nothing is kept. From apps/api, with DATABASE_URL set to that copy.
 */
let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 700)}` : ''}`)
}

async function pure() {
  const mod = (await import('../apps/api/src/services/sticker/bundlePage.service')) as { packedWords?: (p: unknown[]) => string | null }
  const words = mod.packedWords ?? (() => 'not written yet')
  const at = new Date('2026-12-26T06:00:00Z')
  check('words: nothing packed → none', words([]) === null, words([]))
  check('words: one carton → "Packed in CT-000012"', words([{ qty: 10, grade: 'A', carton: 'CT-000012', receipt: 'FGR-2627-0001', on: at }]) === 'Packed in CT-000012', words([{ qty: 10, grade: 'A', carton: 'CT-000012', receipt: 'FGR-2627-0001', on: at }]))
  const two = words([
    { qty: 4, grade: 'A', carton: 'CT-000012', receipt: 'FGR-2627-0001', on: at },
    { qty: 6, grade: 'A', carton: 'CT-000013', receipt: 'FGR-2627-0002', on: at },
  ])
  check('words: two cartons → both named', two === 'Packed in CT-000012, CT-000013', two)
  const loose = words([{ qty: 10, grade: 'A', carton: null, receipt: 'FGR-2627-0003', on: at }])
  check('words: into stock without a carton → the receipt', loose === 'Packed into stock on FGR-2627-0003', loose)
}

const ROLLBACK = new Error('ROLLBACK')
const STYLE = 'TE-TS-2601'

async function database() {
  const { prisma } = await import('../packages/database/src/index')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_restore_thread_test' && db !== 'lderp_picker_ac') {
    console.error(`Refusing to run: ${db} is not a test copy.`)
    process.exitCode = 2
    return
  }
  const { createMo, createMoSchema, releaseMo } = await import('../apps/api/src/routes/production.routes')
  const { createSalesOrderSchema, prepareOrder } = await import('../apps/api/src/routes/sales.routes')
  const floor = await import('../apps/api/src/services/floor.service')
  const { dispatchScanned } = await import('./testStickers')
  const { createCutting, cuttingSchema } = await import('../apps/api/src/services/cutting.service')
  const { applyRouting } = await import('../apps/api/src/services/route.service')
  const { balancesOf } = await import('../apps/api/src/services/wip.service')
  const { approvedBom } = await import('./testBom')
  const { closeCarton, undoCarton } = await import('../apps/api/src/services/fgCartonPack.service')
  const { bundlePage } = await import('../apps/api/src/services/sticker/bundlePage.service')
  const { findSticker } = await import('../apps/api/src/services/sticker/lookup')

  const style = await prisma.style.findUnique({ where: { code: STYLE }, include: { sizeGroup: { include: { sizes: { orderBy: { sequence: 'asc' } } } } } })
  const item = await prisma.item.findFirst({ where: { styleId: style?.id ?? '', type: 'FINISHED_GOOD', isActive: true, variants: { none: {} }, color: { not: null } }, select: { id: true }, orderBy: { code: 'asc' } })
  const brand = await prisma.brand.findFirst({ where: { isActive: true, isDefault: true }, select: { id: true } })
  const customer = await prisma.customer.findFirst({ where: { isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true } })
  const user = await prisma.user.findFirst({ where: { role: { name: { in: ['Super Admin', 'Admin'] } } }, select: { id: true } })
  const company = await prisma.warehouse.findFirst({ select: { companyId: true } })
  if (!style?.sizeGroup?.sizes.length || !item || !brand || !customer || !user || !company) throw new Error(`test data missing for ${STYLE}`)
  const [S1] = style.sizeGroup.sizes
  const stamp = Date.now().toString(36).slice(-5).toUpperCase()

  try {
    await prisma.$transaction(
      async (tx) => {
        // An own order on the floor, Cut → Final QC → Packing: 20 cut in two bundles of 10, 2 set aside as B-grade.
        const store = await tx.warehouse.create({ data: { name: `ZZTEST packed store ${stamp}`, code: `ZZBP-${stamp}`, kind: 'FINISHED_GOODS', companyId: company.companyId }, select: { id: true } })
        await tx.lossReason.updateMany({ data: { isActive: false } })
        const ops = new Map((await tx.operation.findMany({ select: { id: true, code: true, kind: true, departmentId: true } })).map((o) => [o.code, o]))
        const op = (c: string) => ops.get(c)!
        const template = await tx.item.findUniqueOrThrow({ where: { id: item.id }, select: { categoryId: true, uomId: true, hsnCode: true, taxRateId: true } })
        const colour = `ZZ Packed ${stamp}`
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: colour } } })
        await approvedBom(tx, style.id, colour)
        const fg = await tx.item.create({
          data: { code: `ZZ-FGBP-${stamp}`, name: 'Packed bundle test shirt', type: 'FINISHED_GOOD', categoryId: template.categoryId, uomId: template.uomId, styleId: style.id, color: colour, standardRate: 250, hsnCode: template.hsnCode ?? '6205', taxRateId: template.taxRateId },
          select: { id: true },
        })
        const own = await prepareOrder(tx, createSalesOrderSchema.parse({ customerId: customer.id, brandId: brand.id, customerPORef: `ZZBP-${stamp}`, lines: [{ itemId: fg.id, color: colour, totalQty: 20, unitPrice: 300, sizes: [{ sizeId: S1.id, qty: 20 }] }] }))
        const so = await tx.salesOrder.create({ data: { ...own.header, soNumber: `ZZ-BPSO-${stamp}`, status: 'CONFIRMED', createdById: user.id, lines: { create: own.lines } }, include: { lines: true } })
        const routing = await tx.routing.create({
          data: {
            code: `ZZ-RBP-${stamp}`,
            name: `ZZ-RBP-${stamp}`,
            styleId: style.id,
            steps: { create: ['OP-CUT', 'OP-FINQC', 'OP-PKG'].map((c, i) => ({ sequence: i + 1, operationId: op(c).id, departmentId: op(c).departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: op(c).kind === 'QC' })) },
          },
        })
        const draft = await createMo(tx, createMoSchema.parse({ soId: so.id, lines: [{ soLineId: so.lines[0].id, sizes: [{ sizeId: S1.id, qty: 20 }] }] }), user.id)
        await applyRouting(tx, draft.id, routing.id)
        const mo = await releaseMo(tx, draft.id)
        const [CUT, FQC] = (await tx.mOStep.findMany({ where: { moId: mo.id }, orderBy: { sequence: 'asc' } })).map((x) => x.id)
        const fabric = await tx.item.findFirstOrThrow({ where: { isActive: true, type: 'RAW_MATERIAL' }, orderBy: { code: 'asc' }, select: { id: true } })
        await tx.materialRequisition.create({
          data: { mrNumber: `ZZ-MRBP-${stamp}`, moId: mo.id, departmentId: op('OP-CUT').departmentId!, status: 'APPROVED', lines: { create: [{ itemId: fabric.id, requestedQty: 50, issuedQty: 50, warehouseId: store.id }] } },
        })
        await createCutting(tx, mo.id, cuttingSchema.parse({ fabricItemId: fabric.id, fabricUsed: 10, sizes: [{ sizeId: S1.id, qty: 20 }], bundleSize: 10 }), user.id)
        const at = async (stepId: string, bucket: string) =>
          (await balancesOf(tx, mo.id)).filter((r) => r.stepId === stepId && r.bucket === bucket && !r.vendorId && r.qty > 0).map((r) => ({ bundleId: r.bundleId, qty: r.qty }))
        const send = async (fromStepId: string, lines: Array<{ bundleId: string; qty: number }>) => {
          const { transfer } = await dispatchScanned(tx, mo.id, floor.dispatchSchema.parse({ fromStepId, lines }), user.id)
          if (transfer.status !== 'RECEIVED') {
            const tl = await tx.processTransferLine.findMany({ where: { transferId: transfer.id } })
            await floor.receive(tx, transfer.id, floor.receiveSchema.parse({ lines: tl.map((l) => ({ lineId: l.id, qty: l.dispatchedQty })) }), user.id)
          }
        }
        await send(CUT, await at(CUT, 'DONE'))
        const fqcIn = await at(FQC, 'WIP')
        await floor.recordWork(tx, mo.id, FQC, floor.workSchema.parse({ lines: fqcIn.map((r, i) => ({ bundleId: r.bundleId, done: r.qty - (i === 0 ? 2 : 0), rejected: i === 0 ? 2 : 0 })), reason: 'shade' }), user.id)
        await floor.decide(tx, mo.id, FQC, floor.decideSchema.parse({ from: 'REJECTED', to: 'B_GRADE', lines: [{ bundleId: fqcIn[0].bundleId, qty: 2 }], reason: 'shade, sell as seconds' }), { userId: user.id, mayApprove: true })
        await send(FQC, await at(FQC, 'DONE'))

        const all = (await floor.packableBundles(tx, mo.id)).sort((x, y) => x.bundleNo - y.bundleNo)
        const B1 = all.find((b) => b.b > 0)!
        const B2 = all.find((b) => b !== B1)!
        check(`set up: ${B1?.code} 8 A + 2 B, ${B2?.code} 10 A, ready at Packing`, all.length === 2 && B1?.a === 8 && B1.b === 2 && B2?.a === 10, all)
        const pageOf = (id: string) => bundlePage(tx, id)
        const statusOf = async (code: string) => (await findSticker(tx, code))?.status ?? null

        const before = await pageOf(B2.bundleId)
        check(`before packing: ${B2.code} names no carton`, Array.isArray(before.packed) && before.packed.length === 0, before.packed)

        // 4 of B2 in one carton: 6 still at Packing, the page names both.
        const first = await closeCarton(tx, { moId: mo.id, warehouseId: store.id, grade: 'A', bundles: [{ bundleId: B2.bundleId, qty: 4 }] }, user.id)
        const p1 = await pageOf(B2.bundleId)
        check(`4 of ${B2.code} packed: "4 pcs packed in ${first.code}", grade A, its receipt`, p1.packed?.length === 1 && p1.packed[0].qty === 4 && p1.packed[0].carton === first.code && p1.packed[0].grade === 'A' && p1.packed[0].receipt === first.fgrNumber, p1.packed)
        check(`… and its 6 still at Packing among its places`, p1.places.some((x) => x.qty === 6 && /Packing/.test(x.place)), p1.places)
        check(`… its status still says where the 6 are, not packed`, /6 pcs .*Packing/.test((await statusOf(B2.code)) ?? ''), await statusOf(B2.code))

        // The other 6 in a second carton: all of it packed, the status names both cartons.
        const second = await closeCarton(tx, { moId: mo.id, warehouseId: store.id, grade: 'A', bundles: [{ bundleId: B2.bundleId, qty: 6 }] }, user.id)
        const p2 = await pageOf(B2.bundleId)
        check(`the other 6 packed: two cartons named, 4 + 6, none left on the floor`, p2.packed?.map((x) => `${x.qty}@${x.carton}`).join(',') === `4@${first.code},6@${second.code}` && p2.places.length === 0, { packed: p2.packed, places: p2.places })
        const s2 = await statusOf(B2.code)
        check(`its status: "Packed in ${first.code}, ${second.code}", not "Finished on the floor"`, s2 === `Packed in ${first.code}, ${second.code}`, s2)

        // B1's 2 B-grade pieces in a B carton: said as B-grade.
        const bCarton = await closeCarton(tx, { moId: mo.id, warehouseId: store.id, grade: 'B', bundles: [{ bundleId: B1.bundleId, qty: 2 }] }, user.id)
        const pb = await pageOf(B1.bundleId)
        check(`${B1.code}'s 2 B-grade packed: grade B, in ${bCarton.code}; its 8 A still at Packing`, pb.packed?.length === 1 && pb.packed[0].grade === 'B' && pb.packed[0].carton === bCarton.code && pb.packed[0].qty === 2 && pb.places.some((x) => x.qty === 8), pb)

        // A carton undone: its pieces back at Packing, the carton no longer named.
        await undoCarton(tx, first.cartonId, 'bundle page check', user.id)
        const p3 = await pageOf(B2.bundleId)
        check(`${first.code} undone: only ${second.code} named; 4 back at Packing`, p3.packed?.map((x) => x.carton).join(',') === second.code && p3.places.some((x) => x.qty === 4), { packed: p3.packed, places: p3.places })

        throw ROLLBACK
      },
      { timeout: 300_000, maxWait: 30_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  console.log('(rolled back: nothing kept)')
  await prisma.$disconnect()
}

async function main() {
  await pure()
  if (!process.argv.includes('--pure')) await database()
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}
main().catch((e) => {
  console.error(e)
  process.exit(1)
})
