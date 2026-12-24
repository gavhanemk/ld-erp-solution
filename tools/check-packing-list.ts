/**
 * Dispatch and the packing list (barcodes Phase 4, 24 Dec 2026; docs/superpowers/specs/2026-12-23-barcode-labelling-
 * packing-design.md §9, §13.5): the PL number series, one challan for cartons and loose pieces, the packing list
 * issued at dispatch and cancelled with its challan.
 *
 * On the test copy lderp_restore_thread_test only, inside one transaction that always throws, so nothing is kept
 * (a number series' counter is put back with it). From apps/api:
 *
 *   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_restore_thread_test?schema=ld_erp" \
 *   DIRECT_URL="$DATABASE_URL" npx tsx ../../tools/check-packing-list.ts
 */

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 700)}` : ''}`)
}
const ROLLBACK = new Error('ROLLBACK')
const STYLE = 'TE-TS-2601'

async function main() {
  const { prisma } = await import('../packages/database/src/index')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_restore_thread_test') {
    console.error(`Refusing to run: ${db} is not the test copy.`)
    process.exitCode = 2
    return
  }
  const { nextDocumentNumber } = await import('../apps/api/src/lib/docNumber')
  const { createMo, createMoSchema, releaseMo } = await import('../apps/api/src/routes/production.routes')
  const { createSalesOrderSchema, prepareOrder } = await import('../apps/api/src/routes/sales.routes')
  const challans = await import('../apps/api/src/routes/challan.routes')
  const floor = await import('../apps/api/src/services/floor.service')
  const { createCutting, cuttingSchema } = await import('../apps/api/src/services/cutting.service')
  const { applyRouting } = await import('../apps/api/src/services/route.service')
  const { balancesOf } = await import('../apps/api/src/services/wip.service')
  const { balanceOf } = await import('../apps/api/src/services/stock.service')
  const cartons = await import('../apps/api/src/services/fgCarton.service')
  const moves = await import('../apps/api/src/services/garmentMove.service')
  const { closeCarton } = await import('../apps/api/src/services/fgCartonPack.service')
  const { approvedBom } = await import('./testBom')

  const style = await prisma.style.findUniqueOrThrow({ where: { code: STYLE }, include: { sizeGroup: { include: { sizes: { orderBy: { sequence: 'asc' } } } } } })
  const template = await prisma.item.findFirstOrThrow({ where: { styleId: style.id, type: 'FINISHED_GOOD', isActive: true }, select: { categoryId: true, uomId: true, hsnCode: true, taxRateId: true } })
  const brand = await prisma.brand.findFirstOrThrow({ where: { isActive: true, isDefault: true }, select: { id: true } })
  const customer = await prisma.customer.findFirstOrThrow({ where: { isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true } })
  const user = await prisma.user.findFirstOrThrow({ where: { role: { name: { in: ['Super Admin', 'Admin'] } } }, select: { id: true } })
  const company = await prisma.warehouse.findFirstOrThrow({ select: { companyId: true } })
  const S1 = style.sizeGroup!.sizes[0]
  const stamp = Date.now().toString(36).slice(-5).toUpperCase()

  try {
    await prisma.$transaction(
      async (tx) => {
        // ── Task 1: the PL series and the packing list table ──
        const pl = await nextDocumentNumber(tx, 'PL', new Date('2026-12-24T06:00:00Z')).catch((e: Error & { code?: string }) => `${e.code}: ${e.message}`)
        check(`PL number series: the next packing list number reads PL-2627-nnnn (${pl})`, /^PL-2627-\d{4}$/.test(pl), pl)
        const lists = await (tx as unknown as { packingList?: { count: () => Promise<number> } }).packingList?.count().catch(() => -1)
        check('packing lists: the table is there', typeof lists === 'number' && lists >= 0, lists)

        // ── Task 2: an own-brand order on the floor (Cut → Final QC → Packing, 20 cut), three cartons closed ──
        const refuses = async (run: () => Promise<unknown>) => {
          await tx.$executeRawUnsafe('SAVEPOINT refused')
          try {
            await run()
            await tx.$executeRawUnsafe('RELEASE SAVEPOINT refused')
            return { message: 'not refused' } as { code?: string; message: string }
          } catch (e) {
            await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT refused')
            return { code: (e as { code?: string }).code, message: (e as Error).message }
          }
        }
        const store = await tx.warehouse.create({ data: { name: `ZZTEST PL store ${stamp}`, code: `ZZPL-${stamp}`, kind: 'FINISHED_GOODS', companyId: company.companyId }, select: { id: true } })
        const ops = new Map((await tx.operation.findMany({ select: { id: true, code: true, kind: true, departmentId: true } })).map((o) => [o.code, o]))
        const op = (c: string) => ops.get(c)!
        const colour = `ZZ PL ${stamp}`
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: colour } } })
        await approvedBom(tx, style.id, colour)
        const fg = await tx.item.create({
          data: { code: `ZZ-FGL-${stamp}`, name: 'Packing list test shirt', type: 'FINISHED_GOOD', categoryId: template.categoryId, uomId: template.uomId, styleId: style.id, color: colour, standardRate: 250, hsnCode: template.hsnCode ?? '6205', taxRateId: template.taxRateId },
          select: { id: true, code: true },
        })
        const order = async (po: string, qty: number) => {
          const { header, lines } = await prepareOrder(tx, createSalesOrderSchema.parse({ customerId: customer.id, brandId: brand.id, customerPORef: po, lines: [{ itemId: fg.id, color: colour, totalQty: qty, unitPrice: 300, sizes: [{ sizeId: S1.id, qty }] }] }))
          return tx.salesOrder.create({ data: { ...header, soNumber: `ZZ-PLSO-${po}`, status: 'CONFIRMED', createdById: user.id, lines: { create: lines } }, include: { lines: true } })
        }
        const so = await order(`A${stamp}`, 20)
        const routing = await tx.routing.create({
          data: {
            code: `ZZ-RPL-${stamp}`,
            name: `ZZ-RPL-${stamp}`,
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
          data: { mrNumber: `ZZ-MRL-${stamp}`, moId: mo.id, departmentId: op('OP-CUT').departmentId!, status: 'APPROVED', lines: { create: [{ itemId: fabric.id, requestedQty: 50, issuedQty: 50, warehouseId: store.id }] } },
        })
        await createCutting(tx, mo.id, cuttingSchema.parse({ fabricItemId: fabric.id, fabricUsed: 10, sizes: [{ sizeId: S1.id, qty: 20 }], bundleSize: 10 }), user.id)
        const at = async (stepId: string, bucket: string) =>
          (await balancesOf(tx, mo.id)).filter((r) => r.stepId === stepId && r.bucket === bucket && !r.vendorId && r.qty > 0).map((r) => ({ bundleId: r.bundleId, qty: r.qty }))
        const send = async (fromStepId: string, ls: Array<{ bundleId: string; qty: number }>) => {
          const { transfer } = await floor.dispatch(tx, mo.id, floor.dispatchSchema.parse({ fromStepId, lines: ls }), user.id)
          if (transfer.status !== 'RECEIVED') {
            const tl = await tx.processTransferLine.findMany({ where: { transferId: transfer.id } })
            await floor.receive(tx, transfer.id, floor.receiveSchema.parse({ lines: tl.map((l) => ({ lineId: l.id, qty: l.dispatchedQty })) }), user.id)
          }
        }
        await send(CUT, await at(CUT, 'DONE'))
        await floor.recordWork(tx, mo.id, FQC, floor.workSchema.parse({ lines: (await at(FQC, 'WIP')).map((r) => ({ bundleId: r.bundleId, done: r.qty })) }), user.id)
        await send(FQC, await at(FQC, 'DONE'))
        const box = (qty: number) => closeCarton(tx, { moId: mo.id, warehouseId: store.id, lines: [{ itemId: fg.id, sizeId: S1.id, grade: 'A', qty }] }, user.id)
        const A = await box(6)
        const B = await box(4)
        const C = await box(2)
        const tagsOf = async (cartonId: string) => (await tx.garment.findMany({ where: { cartonId, status: 'PACKED' }, select: { id: true, code: true }, orderBy: { code: 'asc' } }))
        const takeOut = (cartons as { takeOut: (...a: unknown[]) => Promise<unknown> }).takeOut
        const looseTag = (await tagsOf(C.cartonId))[0]
        await takeOut(tx, C.cartonId, { garmentCodes: [looseTag.code] }, user.id)
        const total = async (dcId: string) => Math.round((await tx.deliveryChallanLine.findMany({ where: { dcId }, select: { qty: true } })).reduce((t, l) => t + Number(l.qty), 0))
        const load = (code: string, dcId?: string | null) => cartons.addCartonToChallan(tx, { soId: so.id, dcId: dcId ?? null, code }, user.id)
        const scan = (code: string, dcId: string) => moves.addToChallan(tx, { soId: so.id, dcId, code }, user.id)

        // mixed
        const first = await load(A.code).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
        const dc1 = 'dcId' in first ? first.dcId : ''
        const mixed = dc1 ? await refuses(() => scan(looseTag.code, dc1)) : { message: 'no challan' }
        check(`mixed: carton ${A.code} and the loose tag ${looseTag.code} on one challan → 7 pcs, 1 carton`, mixed.message === 'not refused' && (await total(dc1)) === 7, { mixed, total: dc1 && (await total(dc1)) })
        // open carton loaded
        const bTags = await tagsOf(B.cartonId)
        await takeOut(tx, B.cartonId, { garmentCodes: bTags.slice(0, 2).map((t) => t.code) }, user.id)
        const openLoad = dc1 ? await refuses(() => load(B.code, dc1)) : { message: 'no challan' }
        check(`open carton loaded: ${B.code} with 2 of its 4 taken out → it sends its 2 inside (9 pcs on the challan)`, openLoad.message === 'not refused' && (await total(dc1)) === 9, { openLoad, total: dc1 && (await total(dc1)) })
        const aId = A.cartonId
        const bId = B.cartonId
        if (dc1) {
          await cartons.removeCartonFromChallan(tx, dc1, aId, user.id).catch(() => null)
          const afterA = await tx.deliveryChallan.findUniqueOrThrow({ where: { id: dc1 }, select: { status: true } })
          check('take one off: carton A off → the challan stays a draft with B and the loose piece (3 pcs)', afterA.status === 'DRAFT' && (await total(dc1)) === 3, { afterA, total: await total(dc1) })
          await cartons.removeCartonFromChallan(tx, dc1, bId, user.id).catch(() => null)
          const afterB = await tx.deliveryChallan.findUniqueOrThrow({ where: { id: dc1 }, select: { status: true } })
          check('take one off: carton B off too → still a draft with the loose piece (1 pc)', afterB.status === 'DRAFT' && (await total(dc1)) === 1, { afterB, total: await total(dc1) })
          await moves.removeFromChallan(tx, dc1, looseTag.id, user.id).catch(() => null)
          const afterLoose = await tx.deliveryChallan.findUniqueOrThrow({ where: { id: dc1 }, select: { status: true } })
          check('take one off: the loose piece off as well → nothing left, the draft is cancelled', afterLoose.status === 'CANCELLED', afterLoose)
        }

        // refusals
        const second = await load(A.code).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
        const dc2 = 'dcId' in second ? second.dcId : ''
        const sealed = (await tagsOf(C.cartonId))[0]
        const sealedScan = dc2 ? await refuses(() => scan(sealed.code, dc2)) : { message: 'no challan' }
        check(`refusals: ${sealed.code}, still sealed in ${C.code}, scanned → refused, naming it`, /sealed in a carton/.test(sealedScan.message) && sealedScan.message.includes(sealed.code), sealedScan)
        const other = await order(`B${stamp}`, 5)
        const foreign = await tx.fgCarton.create({
          data: { code: `CT-ZZ${stamp}`, warehouseId: store.id, soId: other.id, createdById: user.id, lines: { create: [{ itemId: fg.id, sizeId: S1.id, grade: 'A', qty: 1 }] } },
          select: { code: true },
        })
        const foreignLoad = dc2 ? await refuses(() => load(foreign.code, dc2)) : { message: 'no challan' }
        check(`refusals: ${foreign.code}, packed for another order → refused OTHER_ORDER; the challan unchanged (6 pcs)`, foreignLoad.code === 'OTHER_ORDER' && (await total(dc2)) === 6, { foreignLoad, total: dc2 && (await total(dc2)) })

        // dispatch
        const before = (await balanceOf(tx, { itemId: fg.id, warehouseId: store.id, sizeId: S1.id, grade: 'A' })).qty
        if (dc2) {
          await load(B.code, dc2)
          await scan(looseTag.code, dc2)
        }
        const sent = dc2 ? await cartons.dispatchCartons(tx, dc2, { vehicleNumber: 'MH01AB1234' }, user.id).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` })) : { error: 'no challan' }
        const after = (await balanceOf(tx, { itemId: fg.id, warehouseId: store.id, sizeId: S1.id, grade: 'A' })).qty
        const gone = await tx.fgCarton.findMany({ where: { id: { in: [aId, bId] } }, select: { status: true } })
        const goneTags = await tx.garment.findMany({ where: { OR: [{ cartonId: { in: [aId, bId] } }, { id: looseTag.id }], status: 'DISPATCHED', dcId: dc2 || 'none' }, select: { id: true } })
        check(
          'dispatch: A (6), B (2 inside) and the loose piece → 9 pcs out of stock, both cartons Dispatched, their 8 tags and the loose one dispatched on the challan',
          !('error' in sent) && before - after === 9 && gone.every((c) => c.status === 'DISPATCHED') && goneTags.length === 9,
          { sent, before, after, gone, goneTags: goneTags.length },
        )
        // Tagged pieces not scanned still need their tags: a typed challan of B's 2 loose ones is refused.
        const orderNow = await challans.loadOpenOrder(tx, so.id)
        const typed = await refuses(async () => {
          const d = await challans.writeChallan(tx, orderNow, { soId: so.id, warehouseId: store.id, lines: [{ soLineId: so.lines[0].id, grade: 'A', sizes: [{ sizeId: S1.id, qty: 2 }] }] }, null, user.id)
          await challans.dispatchChallan(tx, d.id, user.id)
        })
        check("tags count as scanned: the loaded challan went without TAGS_NEEDED, while a typed challan of 2 tagged pieces nobody scanned is refused TAGS_NEEDED", typed.code === 'TAGS_NEEDED', typed)
        throw ROLLBACK
      },
      { timeout: 300_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  await prisma.$disconnect()
  console.log(`\n${pass} passed, ${fail} failed`)
  if (!process.exitCode) process.exitCode = fail ? 1 : 0
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
