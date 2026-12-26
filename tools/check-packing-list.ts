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

// So many grade A pieces from the order's bundles in turn (Pack cartons packs named bundles, 24 Dec 2026).
async function bundlesFor(tx: unknown, moId: string, qty: number) {
  const { packableBundles } = await import('../apps/api/src/services/floor.service')
  const bundles: Array<{ bundleId: string; qty: number }> = []
  let need = qty
  for (const b of await packableBundles(tx as Parameters<typeof packableBundles>[0], moId)) {
    const take = Math.min(need, b.a)
    if (take <= 0) continue
    bundles.push({ bundleId: b.bundleId, qty: take })
    need -= take
  }
  return bundles
}

async function main() {
  const { prisma } = await import('../packages/database/src/index')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_restore_thread_test' && db !== 'lderp_restore_picker_test') {
    console.error(`Refusing to run: ${db} is not the test copy.`)
    process.exitCode = 2
    return
  }
  const { nextDocumentNumber } = await import('../apps/api/src/lib/docNumber')
  const { createMo, createMoSchema, releaseMo } = await import('../apps/api/src/routes/production.routes')
  const { createSalesOrderSchema, prepareOrder } = await import('../apps/api/src/routes/sales.routes')
  const challans = await import('../apps/api/src/routes/challan.routes')
  const floor = await import('../apps/api/src/services/floor.service')
  // Stickers scanned before each send, as on the floor (Step 1 of the after-cutting work): this check is not about stickers.
  const { dispatchScanned } = await import('./testStickers')
  const { createCutting, cuttingSchema } = await import('../apps/api/src/services/cutting.service')
  const { applyRouting } = await import('../apps/api/src/services/route.service')
  const { balancesOf } = await import('../apps/api/src/services/wip.service')
  const { balanceOf, recordMovement: recordMovementFn } = await import('../apps/api/src/services/stock.service')
  const cartons = await import('../apps/api/src/services/fgCarton.service')
  const moves = await import('../apps/api/src/services/garmentMove.service')
  const { closeCarton, undoCarton } = await import('../apps/api/src/services/fgCartonPack.service')
  const { readFileSync } = await import('node:fs')
  const { approvedBom } = await import('./testBom')
  // Loaded here, so the checks that need it fail one by one while it is missing.
  const pl = await import('../apps/api/src/services/packingList.service').catch((e: Error) => {
    console.log(`(packingList.service not loaded: ${e.message.split('\n')[0]})`)
    return null
  })
  const missing = async (..._args: unknown[]): Promise<never> => {
    throw Object.assign(new Error('not written yet'), { code: 'MISSING' })
  }
  const steps = await import('../apps/api/src/services/cartonSteps')
  const { SALES_REPORTS } = await import('../apps/api/src/reports/definitions/sales')
  const { registerTotals } = await import('../apps/api/src/reports/register')
  const cartonRoutes = await import('../apps/api/src/routes/fgCartons.routes')
  const { findSticker } = await import('../apps/api/src/services/sticker/lookup')

  const style = await prisma.style.findUniqueOrThrow({ where: { code: STYLE }, include: { sizeGroup: { include: { sizes: { orderBy: { sequence: 'asc' } } } } } })
  const template = await prisma.item.findFirstOrThrow({ where: { styleId: style.id, type: 'FINISHED_GOOD', isActive: true }, select: { categoryId: true, uomId: true, hsnCode: true, taxRateId: true } })
  const brand = await prisma.brand.findFirstOrThrow({ where: { isActive: true, isDefault: true }, select: { id: true } })
  const customer = await prisma.customer.findFirstOrThrow({ where: { isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true } })
  const user = await prisma.user.findFirstOrThrow({ where: { role: { name: { in: ['Super Admin', 'Admin'] } } }, select: { id: true } })
  const company = await prisma.warehouse.findFirstOrThrow({ select: { companyId: true } })
  const S1 = style.sizeGroup!.sizes[0]
  const stamp = Date.now().toString(36).slice(-5).toUpperCase()

  // Track & Trace: a packing list issued, then cancelled.
  const plSteps = (steps as { packingListSteps?: (l: unknown[]) => Array<{ phase: string; title: string; detail?: string | null }> }).packingListSteps
  const made = plSteps?.([{ plNumber: 'PL-2627-0001', dcNumber: 'DC-2627-0009', cartons: 2, pieces: 9, issuedAt: new Date('2026-12-24T06:00:00Z'), issuedBy: 'Asha', cancelledAt: new Date('2026-12-24T09:00:00Z'), cancelledBy: 'Ravi', cancelReason: 'wrong truck' }]) ?? []
  check(
    'trace: a packing list issued then cancelled → "Packing list PL-2627-0001 issued" (2 cartons, 9 pcs on DC-2627-0009) and "… cancelled", on the despatch part',
    made.length === 2 && made.every((x) => x.phase === 'despatch') && made[0].title === 'Packing list PL-2627-0001 issued' && /2 cartons, 9 pcs on DC-2627-0009/.test(made[0].detail ?? '') && made[1].title === 'Packing list PL-2627-0001 cancelled',
    made,
  )

  const wipeSrc = readFileSync(new URL('../packages/database/prisma/seed-demo.ts', import.meta.url), 'utf8')
  const at = (needle: string) => wipeSrc.indexOf(needle)
  check(
    'demo reset: packing lists go before challans, and finished-goods cartons (moves, lines, cartons) before orders and challans',
    at('packingList.deleteMany') > -1 && at('packingList.deleteMany') < at('deliveryChallan.deleteMany') &&
      at('fgCartonMove.deleteMany') > -1 && at('fgCartonLine.deleteMany') > -1 && at('fgCarton.deleteMany') > -1 &&
      at('fgCarton.deleteMany') < at('manufacturingOrder.deleteMany') && at('fgCarton.deleteMany') < at('deliveryChallan.deleteMany'),
    { packingList: at('packingList.deleteMany'), fgCarton: at('fgCarton.deleteMany'), mo: at('manufacturingOrder.deleteMany'), dc: at('deliveryChallan.deleteMany') },
  )

  try {
    await prisma.$transaction(
      async (tx) => {
        // ── Task 1: the PL series and the packing list table ──
        const plNo = await nextDocumentNumber(tx, 'PL', new Date('2026-12-24T06:00:00Z')).catch((e: Error & { code?: string }) => `${e.code}: ${e.message}`)
        check(`PL number series: the next packing list number reads PL-2627-nnnn (${plNo})`, /^PL-2627-\d{4}$/.test(plNo), plNo)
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
          const { transfer } = await dispatchScanned(tx, mo.id, floor.dispatchSchema.parse({ fromStepId, lines: ls }), user.id)
          if (transfer.status !== 'RECEIVED') {
            const tl = await tx.processTransferLine.findMany({ where: { transferId: transfer.id } })
            await floor.receive(tx, transfer.id, floor.receiveSchema.parse({ lines: tl.map((l) => ({ lineId: l.id, qty: l.dispatchedQty })) }), user.id)
          }
        }
        await send(CUT, await at(CUT, 'DONE'))
        await floor.recordWork(tx, mo.id, FQC, floor.workSchema.parse({ lines: (await at(FQC, 'WIP')).map((r) => ({ bundleId: r.bundleId, done: r.qty })) }), user.id)
        await send(FQC, await at(FQC, 'DONE'))
        const box = async (qty: number) => closeCarton(tx, { moId: mo.id, warehouseId: store.id, grade: 'A', bundles: await bundlesFor(tx, mo.id, qty) }, user.id)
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
          const countB = await tx.deliveryChallan.findUniqueOrThrow({ where: { id: dc1 }, select: { cartons: true } })
          check('carton count: with the last carton off, the challan no longer says it carries cartons (blank, not 2)', countB.cartons === null, countB)
          await moves.removeFromChallan(tx, dc1, looseTag.id, user.id).catch(() => null)
          const afterLoose = await tx.deliveryChallan.findUniqueOrThrow({ where: { id: dc1 }, select: { status: true } })
          check('take one off: the loose piece off as well → nothing left, the draft is cancelled', afterLoose.status === 'CANCELLED', afterLoose)
        }

        // refusals
        const second = await load(A.code).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
        const dc2 = 'dcId' in second ? second.dcId : ''
        const sealed = (await tagsOf(C.cartonId))[0]
        const sealedScan = dc2 ? await refuses(() => scan(sealed.code, dc2)) : { message: 'no challan' }
        check(`refusals: ${sealed.code}, still sealed in ${C.code}, scanned → refused, naming the tag and its carton`, /sealed in carton/.test(sealedScan.message) && sealedScan.message.includes(sealed.code) && sealedScan.message.includes(C.code), sealedScan)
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
        await tx.fgCarton.update({ where: { id: A.cartonId }, data: { grossKg: 7.5, netKg: 7 } })
        await tx.fgCarton.update({ where: { id: B.cartonId }, data: { grossKg: 5, netKg: 4.6 } })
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

        // ── Task 3: the packing list issued at dispatch, and cancelled with its challan ──
        type Doc = { number: string | null; status: string; cartons: Array<{ n: number; of: number; code: string; pieces: number }>; loose: Array<{ qty: number }>; totals: { cartons: number; pieces: number } }
        const issue = ((pl as { issuePackingList?: unknown } | null)?.issuePackingList ?? missing) as (tx: unknown, dcId: string, userId: string) => Promise<{ plNumber: string } | null>
        const docOf = ((pl as { packingListDoc?: unknown } | null)?.packingListDoc ?? missing) as (db: unknown, id: string) => Promise<Doc & { invoiceNumbers: string[] }>
        const draftOf = ((pl as { draftPackingList?: unknown } | null)?.draftPackingList ?? missing) as (db: unknown, where: { soId?: string }) => Promise<Doc>
        const list = dc2 ? await tx.packingList.findUnique({ where: { dcId: dc2 } }) : null
        const doc = list ? await docOf(tx, list.id).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` })) : { error: 'no list' }
        check(
          `issued: dispatching it issued ${list?.plNumber ?? 'a packing list'} — carton 1 of 2 = ${A.code} (6, loaded first), 2 of 2 = ${B.code} (2 inside), 1 loose piece, 9 pcs`,
          !!list && /^PL-2627-\d{4}$/.test(list.plNumber) && list.status === 'ISSUED' && 'cartons' in doc &&
            doc.cartons.length === 2 && doc.cartons[0].code === A.code && doc.cartons[0].n === 1 && doc.cartons[0].of === 2 && doc.cartons[0].pieces === 6 &&
            doc.cartons[1].code === B.code && doc.cartons[1].pieces === 2 && doc.loose.reduce((t, l) => t + l.qty, 0) === 1 && doc.totals.pieces === 9 && doc.totals.cartons === 2,
          { list, doc },
        )
        const kgs = 'cartons' in doc ? (doc as unknown as { cartons: Array<{ grossKg: number | null; netKg: number | null }>; totals: { grossKg: number | null; netKg: number | null } }) : null
        check(
          `weights: ${A.code} (sealed) keeps its 7.5 / 7 kg; ${B.code} (pieces taken out) prints no weight, and the totals none (not every carton's weight is known)`,
          !!kgs && kgs.cartons[0].grossKg === 7.5 && kgs.cartons[0].netKg === 7 && kgs.cartons[1].grossKg === null && kgs.cartons[1].netKg === null && kgs.totals.grossKg === null && kgs.totals.netKg === null,
          kgs && { cartons: kgs.cartons.map((c) => [c.grossKg, c.netKg]), totals: kgs.totals },
        )
        const again = dc2 ? await issue(tx, dc2, user.id).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` })) : null
        check('one list a challan: issuing again gives the same number', !!list && !!again && 'plNumber' in again && again.plNumber === list.plNumber, again)

        // ── Task 4: what the prints read ──
        check(
          `print: the issued list reads ${list?.plNumber ?? 'its number'}, "1 of 2" and "2 of 2", the loose piece, and no invoice yet`,
          'cartons' in doc && doc.number === list?.plNumber && doc.cartons.map((c) => `${c.n} of ${c.of}`).join(',') === '1 of 2,2 of 2' &&
            doc.loose.length === 1 && Array.isArray(doc.invoiceNumbers) && doc.invoiceNumbers.length === 0,
          doc,
        )
        const sheet = dc2 ? ((await challans.challanPrintData(tx, dc2)) as { packingList?: { number: string | null; cartons: unknown[] } | null } | null) : null
        check(
          `challan print: the dispatched challan's sheet carries its packing list ${list?.plNumber ?? ''} with its 2 cartons`,
          !!sheet && sheet.packingList?.number === list?.plNumber && sheet.packingList?.cartons.length === 2,
          sheet?.packingList,
        )
        // A preview runs the dispatch and rolls it back: no number is used.
        const series = async () => (await tx.numberSeries.findFirst({ where: { docType: 'PL' }, orderBy: { financialYear: 'desc' }, select: { lastNumber: true } }))?.lastNumber ?? -1
        const third = await load(C.code).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
        const dc3 = 'dcId' in third ? third.dcId : ''
        const n0 = await series()
        if (dc3) {
          await tx.$executeRawUnsafe('SAVEPOINT preview')
          await cartons.dispatchCartons(tx, dc3, {}, user.id).catch(() => null)
          await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT preview')
        }
        check('preview takes no number: a dispatch rolled back (as the preview does) leaves the PL counter as it was', !!dc3 && (await series()) === n0, { n0, now: await series() })
        // A challan of loose pieces only gets no packing list.
        const looseB = (await tx.garment.findMany({ where: { id: { in: bTags.slice(0, 2).map((t) => t.id) } }, select: { id: true, code: true } }))
        const lb = await moves.addToChallan(tx, { soId: so.id, code: looseB[0].code }, user.id).catch(() => null)
        if (lb) {
          await moves.addToChallan(tx, { soId: so.id, dcId: lb.dcId, code: looseB[1].code }, user.id)
          await moves.dispatchScanned(tx, lb.dcId, {}, user.id).catch((e: Error) => console.log(`  (loose dispatch: ${e.message})`))
        }
        check('no cartons, no list: a challan of 2 scanned loose pieces dispatched → no packing list', !!lb && !(await tx.packingList.findUnique({ where: { dcId: lb.dcId } })))
        // The draft, for an inspector: the order's cartons not yet dispatched, numbered by their place in the order.
        const draftDoc = await draftOf(tx, { soId: so.id }).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
        check(
          `draft: the order's cartons not dispatched — ${C.code}, carton 3 of the order, 1 inside`,
          'cartons' in draftDoc && draftDoc.status === 'DRAFT' && draftDoc.number === null && draftDoc.cartons.length === 1 && draftDoc.cartons[0].code === C.code && draftDoc.cartons[0].n === 3 && draftDoc.cartons[0].pieces === 1,
          draftDoc,
        )
        // Cancelling the dispatched challan.
        const shares = await tx.fgCarton.findMany({ where: { id: { in: [aId, bId] } }, select: { id: true, brandId: true } })
        const stockBefore = (await balanceOf(tx, { itemId: fg.id, warehouseId: store.id, sizeId: S1.id, grade: 'A' })).qty
        const cancelled = dc2 ? await challans.cancelChallan(tx, dc2, user.id, 'wrong truck').catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` })) : { error: 'no challan' }
        const listNow = dc2 ? await tx.packingList.findUnique({ where: { dcId: dc2 } }) : null
        const back = await tx.fgCarton.findMany({ where: { id: { in: [aId, bId] } }, select: { id: true, status: true, dcId: true, brandId: true }, orderBy: { code: 'asc' } })
        const backTags = await tx.garment.count({ where: { cartonId: { in: [aId, bId] }, status: 'PACKED', dcId: null } })
        const looseBack = await tx.garment.findUniqueOrThrow({ where: { id: looseTag.id }, select: { status: true, dcId: true } })
        const stockAfter = (await balanceOf(tx, { itemId: fg.id, warehouseId: store.id, sizeId: S1.id, grade: 'A' })).qty
        const sealedOut = await refuses(() =>
          recordMovementFn(tx, { itemId: fg.id, warehouseId: store.id, sizeId: S1.id, grade: 'A', transactionType: 'ADJUSTMENT', direction: 'OUT', qty: stockAfter, referenceType: 'ZZTEST', referenceId: `zz-${stamp}`, brandId: shares[0]?.brandId ?? null }),
        )
        check(
          `cancel puts back: ${list?.plNumber ?? 'its list'} cancelled with its number kept; A Packed and B Open off the challan on their shares; their 8 tags back inside; the loose tag back in store; 9 back in stock; the cartons sealed again`,
          !('error' in cancelled) && listNow?.status === 'CANCELLED' && listNow.plNumber === list?.plNumber &&
            back.find((c) => c.id === aId)?.status === 'PACKED' && back.find((c) => c.id === bId)?.status === 'OPEN' && back.every((c) => c.dcId === null) &&
            back.every((c) => c.brandId === shares.find((x) => x.id === c.id)?.brandId) && backTags === 8 && looseBack.status === 'IN_STOCK' && looseBack.dcId === null &&
            stockAfter - stockBefore === 9 && sealedOut.code === 'PACKED_IN_CARTONS',
          { cancelled, listNow, back, backTags, looseBack, stockBefore, stockAfter, sealedOut },
        )

        // ── Final review fixes ──
        // Track & Trace: the cartons' trip on the cancelled challan is undone, and their tags are back inside them.
        const openLinks = dc2 ? await tx.traceLink.count({ where: { parentKind: 'CARTON', eventType: 'DISPATCH', eventId: dc2, reversedAt: null } }) : -1
        const backEvents = await tx.garmentEvent.count({ where: { type: 'PACKED', referenceType: 'FG_CARTON', notes: { contains: 'Back in its carton' }, garment: { cartonId: { in: [aId, bId] } } } })
        check(`trace after cancel: ${A.code} and ${B.code} no longer show as sent on the challan, and their 8 tags read "Back in its carton"`, openLinks === 0 && backEvents === 8, { openLinks, backEvents })
        // Tried, and always put back: a carton undone is gone for good.
        const tries = async (run: () => Promise<unknown>) => {
          await tx.$executeRawUnsafe('SAVEPOINT tries')
          try {
            await run()
            return { message: 'not refused' } as { code?: string; message: string }
          } catch (e) {
            return { code: (e as { code?: string }).code, message: (e as Error).message }
          } finally {
            await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT tries')
          }
        }
        const undoA = await tries(() => undoCarton(tx, aId, 'packed wrong', user.id))
        check(`undo: ${A.code} went out on a challan since cancelled (its packing list names it) → it can't be undone, WAS_DISPATCHED`, undoA.code === 'WAS_DISPATCHED', undoA)

        // Loose has one meaning: a tag back from the customer still names its carton, and scanned loose onto a challan with a carton it is on the list.
        const plMod = pl as unknown as { challanPackingList?: (db: unknown, dcId: string) => Promise<Doc | null> } | null
        const reA = await load(A.code).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
        const dc5 = 'dcId' in reA ? reA.dcId : ''
        if (dc5) await cartons.dispatchCartons(tx, dc5, {}, user.id)
        const T = await tx.garment.findFirstOrThrow({ where: { cartonId: aId, status: 'DISPATCHED' }, orderBy: { code: 'asc' }, select: { id: true, code: true, brandId: true } })
        // As a credit note brings it back (returnGarments): in the store again, its carton still named on it.
        await tx.garment.update({ where: { id: T.id }, data: { status: 'IN_STOCK', dcId: null, warehouseId: store.id } })
        await recordMovementFn(tx, { itemId: fg.id, warehouseId: store.id, sizeId: S1.id, grade: 'A', transactionType: 'ADJUSTMENT', direction: 'IN', qty: 1, unitRate: 250, referenceType: 'ZZTEST', referenceId: `zz-ret-${stamp}`, brandId: T.brandId })
        const onDc3 = dc3 ? await refuses(() => scan(T.code, dc3)) : { message: 'no challan' }
        const draft3 = dc3 && plMod?.challanPackingList ? await plMod.challanPackingList(tx, dc3) : null
        const lines3 = dc3 ? await total(dc3) : -1
        check(
          `loose, one meaning: ${T.code} (back from the customer, still naming ${A.code}) scanned onto the challan with ${C.code} → on its packing list as loose; the list counts what the challan carries (${lines3} pcs)`,
          onDc3.message === 'not refused' && !!draft3 && draft3.loose.reduce((t, l) => t + l.qty, 0) === 1 && draft3.totals.pieces === lines3 && lines3 === 2,
          { onDc3, draft3: draft3 && { loose: draft3.loose, totals: draft3.totals }, lines3 },
        )
        // The garment Dispatch screen sends pieces: a challan with cartons goes from Cartons → Dispatch.
        const viaGarments = dc3 ? await refuses(() => moves.dispatchScanned(tx, dc3, {}, user.id)) : { message: 'no challan' }
        check('garment Dispatch screen: a challan with cartons on it is refused HAS_CARTONS, pointing to Cartons → Dispatch', viaGarments.code === 'HAS_CARTONS' && /Cartons/.test(viaGarments.message), viaGarments)
        if (dc3) await cartons.dispatchCartons(tx, dc3, {}, user.id).catch((e: Error) => console.log(`  (dispatch ${dc3}: ${e.message})`))
        const list3 = dc3 ? await tx.packingList.findUnique({ where: { dcId: dc3 } }) : null
        const doc3 = list3 ? await docOf(tx, list3.id) : null
        check(
          `issued, one meaning: ${list3?.plNumber ?? 'its list'} lists ${T.code} loose; its total is the challan's (2 pcs)`,
          !!doc3 && doc3.loose.reduce((t, l) => t + l.qty, 0) === 1 && doc3.totals.pieces === 2,
          doc3 && { loose: doc3.loose, totals: doc3.totals },
        )

        // The Sales list's Dispatch, on a challan loaded with cartons, works as before this branch, with the count check.
        const dispatchDraft = ((challans as { dispatchDraft?: unknown }).dispatchDraft ?? missing) as (tx: unknown, id: string, userId: string) => Promise<unknown>
        const reB = await load(B.code).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
        const dc7 = 'dcId' in reB ? reB.dcId : ''
        const tampered = dc7
          ? await refuses(async () => {
              await tx.deliveryChallanLine.updateMany({ where: { dcId: dc7 }, data: { qty: 3 } })
              await dispatchDraft(tx, dc7, user.id)
            })
          : { message: 'no challan' }
        check("Sales list Dispatch of a carton challan: lines that no longer match what is loaded are refused COUNT_MISMATCH", tampered.code === 'COUNT_MISMATCH', tampered)
        const viaSales = dc7 ? await refuses(() => dispatchDraft(tx, dc7, user.id)) : { message: 'no challan' }
        const bSent = await tx.fgCarton.findUniqueOrThrow({ where: { id: bId }, select: { status: true } })
        const list7 = dc7 ? await tx.packingList.findUnique({ where: { dcId: dc7 } }) : null
        check(`Sales list Dispatch of a carton challan works as before: ${B.code} dispatched, its packing list ${list7?.plNumber ?? ''} issued`, viaSales.message === 'not refused' && bSent.status === 'DISPATCHED' && !!list7, { viaSales, bSent, list7 })

        // A central carton (no brand) of tagged pieces, on an order of our own brand: moved to the brand at dispatch, and back on cancel.
        // The other order's test carton has no stock behind it: gone first, so it holds no central stock back.
        await tx.fgCartonLine.deleteMany({ where: { carton: { code: foreign.code } } })
        await tx.fgCarton.delete({ where: { code: foreign.code } })
        const D = await box(3)
        const dShare = (await tx.fgCarton.findUniqueOrThrow({ where: { id: D.cartonId }, select: { brandId: true } })).brandId
        await tx.fgCarton.update({ where: { id: D.cartonId }, data: { brandId: null } })
        await tx.garment.updateMany({ where: { cartonId: D.cartonId }, data: { brandId: null } })
        await recordMovementFn(tx, { itemId: fg.id, warehouseId: store.id, sizeId: S1.id, grade: 'A', transactionType: 'ADJUSTMENT', direction: 'OUT', qty: 3, referenceType: 'ZZTEST', referenceId: `zz-cen-${stamp}`, brandId: dShare })
        await recordMovementFn(tx, { itemId: fg.id, warehouseId: store.id, sizeId: S1.id, grade: 'A', transactionType: 'ADJUSTMENT', direction: 'IN', qty: 3, unitRate: 250, referenceType: 'ZZTEST', referenceId: `zz-cen-${stamp}`, brandId: null })
        const reD = await load(D.code).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
        const dcD = 'dcId' in reD ? reD.dcId : ''
        const sentD = dcD ? await refuses(() => cartons.dispatchCartons(tx, dcD, {}, user.id)) : { message: 'no challan' }
        const realloc = dcD ? await tx.stockReallocation.findFirst({ where: { dcId: dcD }, select: { number: true } }) : null
        const dOut = await tx.fgCarton.findUniqueOrThrow({ where: { id: D.cartonId }, select: { status: true, brandId: true } })
        const dTagsOut = await tx.garment.count({ where: { cartonId: D.cartonId, brandId: dShare ?? 'none' } })
        check(
          `central carton ${D.code} of 3 tagged pieces, on an order of our own brand: dispatched, moved to the brand${realloc ? ` (${realloc.number})` : ''}`,
          !!dShare && sentD.message === 'not refused' && !!realloc && dOut.status === 'DISPATCHED' && dOut.brandId === dShare,
          { dShare, sentD, realloc, dOut },
        )
        const cancelD = dcD && dOut.status === 'DISPATCHED' ? await refuses(() => challans.cancelChallan(tx, dcD, user.id, 'wrong truck')) : { message: 'not dispatched' }
        const dBack = await tx.fgCarton.findUniqueOrThrow({ where: { id: D.cartonId }, select: { status: true, brandId: true, dcId: true } })
        const dTags = await tx.garment.count({ where: { cartonId: D.cartonId, status: 'PACKED', dcId: null } })
        check(`…and cancelled: ${D.code} back on central stock, sealed, its 3 tags back inside`, cancelD.message === 'not refused' && dBack.status === 'PACKED' && dBack.brandId === null && dBack.dcId === null && dTags === 3, { cancelD, dBack, dTags })
        check(`…its 3 tags went with it: on the brand while dispatched, back on central stock after the cancel`, dTagsOut === 3 && (await tx.garment.count({ where: { cartonId: D.cartonId, brandId: null } })) === 3, { dTagsOut })

        // ── The owner's "fix all" (24 Dec): the review's small items ──
        const scanOnto = ((moves as { scanOntoChallan?: unknown }).scanOntoChallan ?? missing) as (tx: unknown, d: { soId: string; dcId?: string | null; code: string }, userId: string) => Promise<{ dcId: string; code: string }>
        // 3. A mistyped carton code gets the carton message.
        const typo = await refuses(() => scanOnto(tx, { soId: so.id, dcId: null, code: 'CT-999999' }, user.id))
        check('scan box: a mistyped carton code CT-999999 → "No carton with the code CT-999999. Check the sticker."', typo.code === 'NOT_FOUND' && /No carton with the code CT-999999/.test(typo.message), typo)
        // 4. The pick list offers only cartons of the order's side: ours for our order.
        await recordMovementFn(tx, { itemId: fg.id, warehouseId: store.id, sizeId: S1.id, grade: 'A', transactionType: 'ADJUSTMENT', direction: 'IN', qty: 1, unitRate: 250, referenceType: 'ZZTEST', referenceId: `zz-own-${stamp}`, brandId: dShare })
        const ours = await tx.fgCarton.create({ data: { code: `CT-ZO${stamp}`, warehouseId: store.id, ownership: 'OWNED', brandId: dShare, createdById: user.id, lines: { create: [{ itemId: fg.id, sizeId: S1.id, grade: 'A', qty: 1 }] } }, select: { id: true, code: true } })
        const theirs = await tx.fgCarton.create({
          data: { code: `CT-ZC${stamp}`, warehouseId: store.id, ownership: 'CUSTOMER_OWNED', ownerCustomerId: customer.id, createdById: user.id, lines: { create: [{ itemId: fg.id, sizeId: S1.id, grade: 'A', qty: 1 }] } },
          select: { code: true },
        })
        const freeFor = ((cartons as { cartonsFreeFor?: unknown }).cartonsFreeFor ?? missing) as (db: unknown, soId: string) => Promise<Array<{ code: string }>>
        const free = await freeFor(tx, so.id).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
        check(
          `pick list: our order is offered our store carton ${ours.code}, not the customer's ${theirs.code}`,
          Array.isArray(free) && free.some((c) => c.code === ours.code) && !free.some((c) => c.code === theirs.code),
          Array.isArray(free) ? free.map((c) => c.code) : free,
        )
        // 5. The draft packing list has store cartons loaded on the order's draft challan. 2. Its totals keep grades apart.
        await tx.fgCarton.create({ data: { code: `CT-ZB${stamp}`, warehouseId: store.id, soId: so.id, ownership: 'OWNED', createdById: user.id, lines: { create: [{ itemId: fg.id, sizeId: S1.id, grade: 'B', qty: 1 }] } } })
        const onO = await scanOnto(tx, { soId: so.id, dcId: null, code: ours.code }, user.id).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
        const dcO = 'dcId' in onO ? onO.dcId : ''
        const draftO = (await draftOf(tx, { soId: so.id })) as Doc & { totals: { bySize: Array<{ itemCode: string; size: string; qty: number; grade?: string }> } }
        check(`draft packing list: the store carton ${ours.code}, loaded on the order's draft challan, is on it`, !!dcO && draftO.cartons.some((c) => c.code === ours.code), { onO, cartons: draftO.cartons.map((c) => c.code) })
        const rowsOf = draftO.totals.bySize.filter((r) => r.itemCode === fg.code && r.size === S1.code)
        check('totals by size keep grade B apart: one row for grade A, one for grade B (1 pc)', rowsOf.length === 2 && rowsOf.some((r) => r.grade === 'B' && r.qty === 1), rowsOf)
        // 8. The list's financial year is the company's own, as its number's.
        if (dcO) await cartons.dispatchCartons(tx, dcO, {}, user.id)
        const fy = dcO
          ? await tries(async () => {
              await tx.packingList.deleteMany({ where: { dcId: dcO } })
              await tx.company.updateMany({ data: { fyStartMonth: 1 } })
              await tx.deliveryChallan.update({ where: { id: dcO }, data: { dcDate: new Date('2027-02-10T06:00:00Z') } })
              await issue(tx, dcO, user.id)
              const row = await tx.packingList.findUniqueOrThrow({ where: { dcId: dcO }, select: { plNumber: true, financialYear: true } })
              throw Object.assign(new Error(`${row.plNumber} filed in ${row.financialYear}`), { code: row.financialYear === '2728' && row.plNumber.includes('-2728-') ? 'SAME_YEAR' : 'OTHER_YEAR' })
            })
          : { message: 'no challan' }
        check("financial year: with the company's year starting in January, a February 2027 list is numbered and filed in 2728", fy.code === 'SAME_YEAR', fy)
        // 1. A loose-only challan dispatched from Cartons → Dispatch says no cartons (blank, not 0).
        const lo = await scanOnto(tx, { soId: so.id, dcId: null, code: looseTag.code }, user.id).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
        const loDc = 'dcId' in lo ? lo.dcId : ''
        if (loDc) await cartons.dispatchCartons(tx, loDc, {}, user.id).catch((e: Error) => console.log(`  (loose dispatch: ${e.message})`))
        const loNow = loDc ? await tx.deliveryChallan.findUniqueOrThrow({ where: { id: loDc }, select: { status: true, cartons: true } }) : null
        check('carton count: a challan of one loose piece dispatched from Cartons → Dispatch says no cartons (blank, not 0)', loNow?.status === 'DISPATCHED' && loNow.cartons === null, { lo, loNow })
        // A customer's sealed carton in the same store is their goods: it does not hold back our central stock.
        const againD = await scanOnto(tx, { soId: so.id, dcId: null, code: D.code }, user.id).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
        const sentAgain = 'dcId' in againD ? await refuses(() => cartons.dispatchCartons(tx, againD.dcId, {}, user.id)) : { message: againD.error }
        check(`our central stock: ${D.code} (central, 3) dispatched although the customer's ${theirs.code} is sealed in the same store`, sentAgain.message === 'not refused', sentAgain)

        // ── Phase 5, Task 1: the Packing Lists Register ──
        type RegRow = { plNumber: string; dcNumber: string; cartons: number | null; pieces: number | null; status: string; cancelReason: string; printLink: string }
        const reg = SALES_REPORTS.find((r) => r.id === 'sales-packing-list-register')
        const runReg = async (params: Record<string, string>) =>
          reg ? ((await reg.run({ tx, prisma, params, rowCap: 500 })) as unknown as { rows: RegRow[]; analysis: { headline: string } }) : null
        const mine = await tx.packingList.findMany({ where: { soId: so.id }, select: { id: true, plNumber: true, status: true, snapshot: true, dc: { select: { dcNumber: true } } } })
        const totalsOfList = (m: (typeof mine)[number]) => (m.snapshot as { totals: { cartons: number; pieces: number } }).totals
        const all = await runReg({ q: so.soNumber })
        check(
          `register: one row per list — the order's ${mine.length} packing lists, each with its challan and print; cartons and pieces on the standing ones, blank on the cancelled`,
          !!all && all.rows.length === mine.length &&
            mine.every((m) =>
              all.rows.some(
                (r) =>
                  r.plNumber === m.plNumber && r.dcNumber === m.dc.dcNumber && r.printLink === `/print/packing-list?id=${m.id}` && r.status === m.status &&
                  (m.status === 'CANCELLED' ? r.cartons === null && r.pieces === null : r.cartons === totalsOfList(m).cartons && r.pieces === totalsOfList(m).pieces),
              ),
            ),
          all?.rows ?? 'no report',
        )
        const cancelledRow = all?.rows.find((r) => r.plNumber === list?.plNumber)
        check(`register: cancelled stays — ${list?.plNumber ?? ''} is listed Cancelled, its reason "wrong truck" in a column of its own`, !!cancelledRow && cancelledRow.status === 'CANCELLED' && cancelledRow.cancelReason === 'wrong truck', cancelledRow)
        const byNumber = list ? await runReg({ q: list.plNumber }) : null
        const byChallan = list ? await runReg({ q: mine.find((m) => m.id === list.id)!.dc.dcNumber }) : null
        check(
          'register: search by list or challan — its number finds it, and so does its challan',
          byNumber?.rows.length === 1 && byNumber.rows[0].plNumber === list?.plNumber && !!byChallan?.rows.some((r) => r.plNumber === list?.plNumber),
          { byNumber: byNumber?.rows, byChallan: byChallan?.rows },
        )
        const late = mine.find((m) => m.status === 'ISSUED')
        if (late) await tx.packingList.update({ where: { id: late.id }, data: { issuedAt: new Date('2026-12-24T19:00:00Z') } })
        const on25 = late ? await runReg({ from: '2026-12-25', to: '2026-12-25', q: late.plNumber }) : null
        const on24 = late ? await runReg({ to: '2026-12-24', q: late.plNumber }) : null
        check(`register: IST day — ${late?.plNumber ?? 'a list'} issued at 00:30 on 25 Dec (India time) is in 25 Dec, not 24 Dec`, on25?.rows.length === 1 && on24?.rows.length === 0, { on25: on25?.rows.length, on24: on24?.rows.length })
        const cancelledCount = mine.filter((m) => m.status === 'CANCELLED').length
        check(
          `register: headline — "${mine.length - cancelledCount} packing lists · … cartons · … pieces · ${cancelledCount} cancelled" (the cancelled ones counted apart, as the cartons and pieces are)`,
          !!all && new RegExp(`^${mine.length - cancelledCount} packing lists · [\\d,]+ cartons · [\\d,]+ pieces · ${cancelledCount} cancelled`).test(all.analysis.headline),
          all?.analysis.headline,
        )
        // The Register tab's foot, the Excel and the PDF add up the rows: the cancelled ones count apart, as in the headline.
        const foot = all && reg ? registerTotals(reg, all.rows as unknown as Array<Record<string, unknown>>).grand : null
        const standingRows = all?.rows.filter((r) => r.status === 'ISSUED') ?? []
        check(
          `register: totals agree with the headline — the foot reads "${mine.length - cancelledCount} packing lists · ${cancelledCount} cancelled" and adds only the standing lists' cartons and pieces`,
          !!foot && foot.documents === mine.length - cancelledCount && foot.voided === cancelledCount &&
            foot.sums.cartons === standingRows.reduce((t, r) => t + (r.cartons ?? 0), 0) && foot.sums.pieces === standingRows.reduce((t, r) => t + (r.pieces ?? 0), 0) &&
            /packing lists · \d+ cancelled/.test(foot.count),
          foot,
        )

        // ── Phase 5, Task 2: a packing list in Scan; the carton names its list ──
        const list5 = dc5 ? await tx.packingList.findUnique({ where: { dcId: dc5 }, select: { id: true, plNumber: true, dc: { select: { dcNumber: true } } } }) : null
        const card5 = list5 ? await findSticker(tx, list5.plNumber) : null
        check(
          `scan: issued list — ${list5?.plNumber ?? 'its number'} shows a "Packing list" card: Issued, ${list5?.dc.dcNumber ?? 'its challan'}, cartons and pieces, Open prints it, the order's story`,
          !!list5 && card5?.kind === 'DOCUMENT' && card5.title === 'Packing list' && card5.code === list5.plNumber && card5.status === 'Issued' &&
            card5.details.some((d) => d.includes(list5.dc.dcNumber)) && card5.details.some((d) => /^\d+ cartons?, \d+ pcs$/.test(d)) &&
            card5.screen === `/print/packing-list?id=${list5.id}` && card5.order?.id === so.id && card5.trace === `so=${so.id}`,
          card5,
        )
        const cardCancelled = list ? await findSticker(tx, list.plNumber) : null
        check(`scan: cancelled list — ${list?.plNumber ?? 'its number'} reads Cancelled`, cardCancelled?.title === 'Packing list' && cardCancelled.status === 'Cancelled' && cardCancelled.tone === 'neutral', cardCancelled)
        const anyCase = list5 ? await findSticker(tx, ` ${list5.plNumber.toLowerCase()} `) : null
        check('scan: any case — typed in lower case with spaces, the same card', !!list5 && anyCase?.title === 'Packing list' && anyCase.code === list5.plNumber, anyCase)
        const cardA = await findSticker(tx, A.code)
        check(
          `carton card: names its list — ${A.code} reads "Sent out on ${list5?.dc.dcNumber ?? '…'} · packing list ${list5?.plNumber ?? '…'}"`,
          !!list5 && cardA?.status === `Sent out on ${list5.dc.dcNumber} · packing list ${list5.plNumber}`,
          cardA?.status,
        )
        check(`carton card: current list — ${A.code} went out on ${list?.plNumber ?? 'a list'} (cancelled) before: only the list it is on now is named`, !!list && !!cardA && !cardA.status.includes(list.plNumber), cardA?.status)

        // ── Phase 5, Task 3: the Cartons search reaches customer, brand, store and packing list ──
        const listWhere = ((cartons as { cartonListWhere?: unknown }).cartonListWhere ?? missing) as (db: unknown, f: { status: string; q: string }) => Promise<object>
        const found = async (status: string, q: string): Promise<Array<{ id: string; code: string }>> => {
          try {
            return await tx.fgCarton.findMany({ where: (await listWhere(tx, { status, q })) as never, select: { id: true, code: true } })
          } catch (e) {
            return [{ id: 'error', code: `${(e as { code?: string }).code}: ${(e as Error).message}` }]
          }
        }
        const codesOf = (rows: Array<{ code: string }>) => rows.map((r) => r.code).sort()
        const onList5 = list5 ? await found('ALL', list5.plNumber.toLowerCase()) : []
        check(`search: by packing list — ${list5?.plNumber.toLowerCase() ?? 'its number'} finds exactly the cartons on it (${A.code})`, codesOf(onList5).join(',') === A.code, codesOf(onList5))
        const orderCartons = await tx.fgCarton.findMany({ where: { soId: so.id }, select: { code: true } })
        const customerName = (await tx.customer.findUniqueOrThrow({ where: { id: customer.id }, select: { name: true } })).name
        const byCustomer = await found('ALL', customerName)
        check(`search: by customer — "${customerName}" finds the order's ${orderCartons.length} cartons`, orderCartons.every((c) => byCustomer.some((r) => r.code === c.code)), { want: codesOf(orderCartons), got: codesOf(byCustomer) })
        const brandRow = dShare ? await tx.brand.findUnique({ where: { id: dShare }, select: { name: true } }) : null
        const brandCartons = dShare ? await tx.fgCarton.findMany({ where: { brandId: dShare }, select: { code: true } }) : []
        const byBrand = brandRow ? await found('ALL', brandRow.name) : []
        check(`search: by brand — "${brandRow?.name ?? 'the brand'}" finds its ${brandCartons.length} cartons`, brandCartons.length > 0 && brandCartons.every((c) => byBrand.some((r) => r.code === c.code)), { want: codesOf(brandCartons), got: codesOf(byBrand) })
        const storeName = (await tx.warehouse.findUniqueOrThrow({ where: { id: store.id }, select: { name: true } })).name
        const storeCartons = await tx.fgCarton.findMany({ where: { warehouseId: store.id }, select: { code: true } })
        const byStore = await found('ALL', storeName)
        check(`search: by store — "${storeName}" finds its ${storeCartons.length} cartons`, codesOf(byStore).join(',') === codesOf(storeCartons).join(','), { want: codesOf(storeCartons), got: codesOf(byStore) })
        const both = await found('ALL', stamp)
        check(`search: store and item together — "${stamp}" (in the store's name and the item's code) finds each carton once`, new Set(both.map((r) => r.id)).size === both.length && codesOf(both).join(',') === codesOf(storeCartons).join(','), { want: codesOf(storeCartons), got: codesOf(both) })
        const inStore = list ? await found('PACKED', list.plNumber) : [{ id: 'x', code: 'no list' }]
        const anyStatus = list ? await found('ALL', list.plNumber) : []
        check(`search: status still applies — ${list?.plNumber ?? 'the list'}'s 2 cartons are both out again: none "In store", both under All`, inStore.length === 0 && anyStatus.length === 2, { inStore: codesOf(inStore), anyStatus: codesOf(anyStatus) })

        // ── Final review fixes ──
        // The counts beside "In store", "Dispatched"… follow the search, so a search that finds nothing here says where its cartons are.
        const countsFor = ((cartons as { cartonCounts?: unknown }).cartonCounts ?? missing) as (db: unknown, f: { q: string }) => Promise<Record<string, number>>
        const counted = list5 ? await countsFor(tx, { q: list5.plNumber.toLowerCase() }).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` })) : { error: 'no list' }
        check(
          `search counts: ${list5?.plNumber.toLowerCase() ?? 'its number'} → 0 In store, 1 Dispatched (the count beside each status follows the search)`,
          !('error' in counted) && (counted.PACKED ?? 0) === 0 && counted.DISPATCHED === 1,
          counted,
        )
        // A packing list is read where cartons are: its card is Inventory's, and its print opens for Inventory or Sales.
        check("scan: a packing list's card is Inventory's (a store or gate person scanning it may open it)", card5?.module === 'inventory', card5?.module)
        const readers = (cartonRoutes as { packingListReaders?: (req: unknown, res: unknown, next: () => void) => unknown }).packingListReaders
        const lets = (permissions: string[]) => {
          let passed = false
          let refused = 0
          const res = { status: (c: number) => ((refused = c), res), json: () => res }
          readers?.({ user: { id: 'zz', permissions }, baseUrl: '/api/fg-cartons', path: '/packing-lists/x' }, res, () => (passed = true))
          return passed ? 'let in' : `refused ${refused}`
        }
        check(
          'packing list print: open to Sales (the register links to it) and to Inventory, not to others',
          !!readers && lets(['sales:view']) === 'let in' && lets(['inventory:view']) === 'let in' && lets(['purchase:view']) === 'refused 403',
          readers ? { sales: lets(['sales:view']), inventory: lets(['inventory:view']), purchase: lets(['purchase:view']) } : 'packingListReaders not written yet',
        )

        // ── The owner's "fix all" (24 Dec): the review's small items ──
        const listO = dcO ? await tx.packingList.findUnique({ where: { dcId: dcO }, select: { plNumber: true } }) : null
        const cardO = listO ? await findSticker(tx, listO.plNumber) : null
        check(`scan: one piece reads "1 carton, 1 pc" (${listO?.plNumber ?? 'its list'})`, !!cardO && cardO.details.includes('1 carton, 1 pc'), cardO?.details)
        const cartonCol = reg?.columns.find((c) => c.key === 'cartons')
        check('register: the Cartons column is a count, not a quantity', cartonCol?.type === 'integer', cartonCol)
        const otherCustomer = await tx.customer.findFirst({ where: { id: { not: customer.id }, isActive: true }, select: { id: true } })
        const byCust = await runReg({ customerId: customer.id, q: so.soNumber })
        const byOther = otherCustomer ? await runReg({ customerId: otherCustomer.id, q: so.soNumber }) : null
        check(`register: customer filter — the order's customer finds its ${mine.length} lists; another customer none`, byCust?.rows.length === mine.length && byOther?.rows.length === 0, { byCust: byCust?.rows.length, byOther: byOther?.rows.length })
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
