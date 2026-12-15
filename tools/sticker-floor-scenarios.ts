/**
 * Sticker tracking Phase 2 against a database (docs/16; prompt §16): rolls
 * through cutting. Run by tools/check-sticker-tracking.ts, after its Phase 1
 * checks, and only against a database on this machine.
 *
 * Everything is made inside one transaction that is rolled back at the end:
 * throwaway categories and fabric, a one-step order, a requisition, rolls in
 * the store. Then the prompt's scenarios: S1 (one roll through cutting), S2
 * (a lay refused with the sum), S3 (two rolls on one lay), and E1–E15,
 * E31–E33. E19 (two count-ins at once) needs two real transactions: it runs
 * on its own committed rows, deleted again afterwards.
 */
import type { Item, Prisma } from '@prisma/client'
import { prisma } from '../packages/database/src/index'
import { findSticker } from '../apps/api/src/services/sticker/lookup'
import { createPackages, lockPackage, takeFromPackage } from '../apps/api/src/services/package.service'
import { recordMovement } from '../apps/api/src/services/stock.service'
import { storeOffers } from '../apps/api/src/services/availability.service'
import { issueRequisition, returnFromFloor } from '../apps/api/src/routes/inventory.routes'
import { createSalesOrderSchema, prepareOrder } from '../apps/api/src/routes/sales.routes'
import { closeMo, createMo, createMoSchema, releaseMo } from '../apps/api/src/routes/production.routes'
import { createFgReceipt, createSchema as fgSchema } from '../apps/api/src/routes/finishedGoods.routes'
import { applyRouting } from '../apps/api/src/services/route.service'
import {
  assertNoRollsOnFloor,
  countIn,
  declareWaste,
  endBitBack,
  handOn,
  issueOf,
  issueToFloor,
  onFloorRules,
  receiverFor,
  settleHandover,
} from '../apps/api/src/services/sticker/custody.service'
import { laySchema, previewLay, saveLay, undoLay, type LayInput } from '../apps/api/src/services/sticker/lay.service'
import { rollReconciliation } from '../apps/api/src/reports/definitions/roll-reconciliation'
import { approvedBom } from './testBom'
import { fabricConsumption } from '../apps/api/src/reports/definitions/fabric-consumption'
import { floorDifferences } from '../apps/api/src/reports/definitions/floor-differences'
import { liveWipMap } from '../apps/api/src/reports/definitions/live-wip-map'

type Tx = Prisma.TransactionClient
type Check = (name: string, ok: boolean, extra?: unknown) => void
type Skip = (name: string, why: string) => void

const ROLLBACK = new Error('ROLLBACK')
const r3 = (n: number) => Math.round(n * 1000) / 1000
const close = (a: unknown, b: number) => Math.abs(Number(a) - b) < 0.0005

/** Runs `fn` and says whether it was refused with `code` (and, if given, words in the message). */
async function refused(check: Check, name: string, fn: () => Promise<unknown>, code: string, words?: string) {
  try {
    await fn()
    check(name, false, 'it was not refused')
  } catch (e) {
    const err = e as { code?: string; message?: string }
    check(name, err.code === code && (!words || (err.message ?? '').includes(words)), { code: err.code, message: err.message })
  }
}

export async function floorScenarios(check: Check, skipped: Skip) {
  const stamp = Date.now().toString(36).toUpperCase()
  const fabric =
    (await prisma.item.findUnique({ where: { code: 'FAB-COT-001' } })) ??
    (await prisma.item.findFirst({ where: { isActive: true, type: 'RAW_MATERIAL', uom: { symbol: { in: ['m', 'mtr', 'MTR', 'M'] } } } }))
  const style =
    (await prisma.style.findUnique({ where: { code: 'LD-SH-2601' }, include: { sizeGroup: { include: { sizes: true } } } })) ??
    (await prisma.style.findFirst({ where: { sizeGroup: { sizes: { some: {} } } }, include: { sizeGroup: { include: { sizes: true } } } }))
  const fgTemplate = (await prisma.item.findUnique({ where: { code: 'FG-SHRT-001' } })) ?? (await prisma.item.findFirst({ where: { type: 'FINISHED_GOOD', isActive: true } }))
  const cust = await prisma.customer.findFirst({ where: { isActive: true, isBlacklisted: false, OR: [{ shippingStateCode: { not: null } }, { billingStateCode: { not: null } }] }, select: { id: true, name: true } })
  // Never VHAGAR in a test, even one rolled back: an own brand that is not it, or one made for the test.
  const ownBrand = { isActive: true, type: 'LD_COTTON_MILLS' as const, NOT: { name: { contains: 'vhagar', mode: 'insensitive' as const } } }
  const brand = (await prisma.brand.findFirst({ where: { ...ownBrand, isDefault: true } })) ?? (await prisma.brand.findFirst({ where: ownBrand, orderBy: { name: 'asc' } }))
  const company = await prisma.company.findFirst({ select: { id: true } })
  const store = (await prisma.warehouse.findMany({ where: { isActive: true, departmentId: null } })).find((w) => storeOffers(w)) ?? null
  const users = await prisma.user.findMany({ where: { status: 'ACTIVE' }, select: { id: true }, take: 2, orderBy: { createdAt: 'asc' } })
  const cutOp = await prisma.operation.findFirst({ where: { kind: 'CUTTING', isActive: true }, select: { id: true, departmentId: true } })
  const sizes = [...(style?.sizeGroup?.sizes ?? [])].sort((a, b) => a.sequence - b.sequence).slice(0, 4)
  const missing = Object.entries({ fabric, style, fourSizes: sizes.length === 4 || null, fgTemplate, cust, company, store, user: users[0], cutOp }).filter(([, v]) => !v).map(([k]) => k)
  if (missing.length) return skipped('Phase 2: rolls through cutting', `the database has no ${missing.join(', ')} to build on`)
  const [S, M, L, XL] = sizes
  const A = users[0].id
  const B = users[1]?.id ?? null
  const admin = { id: A, superAdmin: true, permissions: [] as string[], role: 'Super Admin' } as never
  const dept = cutOp!.departmentId

  try {
    await prisma.$transaction(
      async (tx) => {
        // ── Masters made for the check ─────────────────────────────────────────
        const floorCat = await tx.itemCategory.create({ data: { name: `ZZ Floor fabric ${stamp}`, trackPackages: true, trackOnFloor: true, packType: 'ROLL' } })
        const plainCat = await tx.itemCategory.create({ data: { name: `ZZ Thread ${stamp}`, trackPackages: true, trackOnFloor: false, packType: 'OTHER' } })
        const base = { type: fabric!.type, uomId: fabric!.uomId, hsnCode: fabric!.hsnCode, taxRateId: fabric!.taxRateId }
        const FAB = await tx.item.create({ data: { ...base, code: `ZZ-FAB-${stamp}`, name: `ZZ White poplin ${stamp}`, categoryId: floorCat.id }, include: { uom: true } })
        const FAB2 = await tx.item.create({ data: { ...base, code: `ZZ-FAB2-${stamp}`, name: `ZZ Blue poplin ${stamp}`, categoryId: floorCat.id } })
        const THREAD = await tx.item.create({ data: { ...base, code: `ZZ-THR-${stamp}`, name: `ZZ Thread ${stamp}`, categoryId: plainCat.id } })
        const unit = FAB.uom.symbol
        const flaw = await tx.lossReason.create({ data: { name: `ZZ Weaving flaw ${stamp}`, paidBy: 'SUPPLIER', appliesTo: 'FABRIC' } })
        const con3 = await tx.contractor.create({ data: { code: `ZZC3${stamp}`, name: `ZZ Cutter three ${stamp}`, operationIds: [cutOp!.id] } })
        const con5 = await tx.contractor.create({ data: { code: `ZZC5${stamp}`, name: `ZZ Cutter five ${stamp}`, operationIds: [cutOp!.id] } })
        const brandId =
          brand?.id ?? (await tx.brand.create({ data: { companyId: company!.id, name: `ZZ Floor test ${stamp}`, code: `ZZ${stamp.slice(-4)}`, docPrefix: `ZZ${stamp.slice(-2)}`, type: 'LD_COTTON_MILLS' } })).id

        // ── An order: one style in one colour, S30 M60 L60 XL30, one cutting step ──
        const color = `ZZ Floor ${stamp}`
        await tx.style.update({ where: { id: style!.id }, data: { colors: { push: color } } })
        await approvedBom(tx, style!.id, color)
        const taxRateId = fgTemplate!.taxRateId ?? (await tx.taxRate.findFirstOrThrow({ where: { rate: 5 } })).id
        const fg = await tx.item.create({
          data: { code: `ZZ-FGF-${stamp}`, name: 'Floor test shirt', type: 'FINISHED_GOOD', categoryId: fgTemplate!.categoryId, uomId: fgTemplate!.uomId, styleId: style!.id, color, standardRate: 250, hsnCode: fgTemplate!.hsnCode ?? '6205', taxRateId },
        })
        const plan = [
          { sizeId: S.id, qty: 30 },
          { sizeId: M.id, qty: 60 },
          { sizeId: L.id, qty: 60 },
          { sizeId: XL.id, qty: 30 },
        ]
        const { header, lines } = await prepareOrder(tx, createSalesOrderSchema.parse({ customerId: cust!.id, brandId, lines: [{ itemId: fg.id, color, totalQty: 180, unitPrice: 300, sizes: plan }] }))
        const so = await tx.salesOrder.create({ data: { ...header, soNumber: `ZZ-SOF-${stamp}`, status: 'CONFIRMED', createdById: A, lines: { create: lines } }, include: { lines: true } })
        const routing = await tx.routing.create({
          data: { code: `ZZ-RTF-${stamp}`, name: `ZZ-RTF-${stamp}`, styleId: style!.id, steps: { create: [{ sequence: 1, operationId: cutOp!.id, departmentId: dept, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false }] } },
        })
        const draft = await createMo(tx, createMoSchema.parse({ soId: so.id, lines: [{ soLineId: so.lines[0].id, sizes: plan }] }), A)
        await applyRouting(tx, draft.id, routing.id)
        const mo = await releaseMo(tx, draft.id)
        const moLine = await tx.mOLine.findFirstOrThrow({ where: { moId: mo.id } })
        // The fabric may be issued to it: approved extra material, as a production manager allows.
        for (const [itemId, qty] of [[FAB.id, 2000], [FAB2.id, 200], [THREAD.id, 100]] as const) {
          await tx.materialExtra.create({ data: { number: `ZZX-${stamp}-${itemId.slice(-4)}`, moId: mo.id, itemId, qty, reason: 'Floor check', status: 'APPROVED', requestedById: A, decidedById: A, decidedAt: new Date() } })
        }

        // ── Rolls in the store, every metre of them on a sticker ─────────────
        const roll = async (item: { id: string; name: string }, qty: number, lot: string) => {
          const [p] = await createPackages(tx, {
            spot: { itemId: item.id, warehouseId: store!.id, ownership: 'OWNED', ownerCustomerId: null, brandId },
            packType: 'ROLL', qtys: [qty], lotNo: lot, sourceType: 'GRN', sourceRef: `ZZ-GRNF-${stamp}`, userId: A, fromPackage: true, unit, itemName: item.name,
          })
          return p
        }
        const pk0812 = await roll(FAB, 120, 'L017')
        const rollA = await roll(FAB, 60, 'L017')
        const rollB = await roll(FAB, 45.2, 'L018')
        const rollC = await roll(FAB, 50, 'L017')
        const rollD = await roll(FAB, 20, 'L017')
        const rollE = await roll(FAB, 40, 'L017')
        const rollF = await roll(FAB, 50, 'L017')
        const rollG = await roll(FAB, 120, 'L017')
        const rollT = await roll(FAB, 30, 'L017')
        const wrong = await roll(FAB2, 30, 'L020')
        const thread = await roll(THREAD, 5, 'T1')
        const fabTotal = 120 + 60 + 45.2 + 50 + 20 + 40 + 50 + 120 + 30
        for (const [itemId, qty] of [[FAB.id, fabTotal], [FAB2.id, 30], [THREAD.id, 5]] as const) {
          await recordMovement(tx, { itemId, warehouseId: store!.id, brandId, transactionType: 'ADJUSTMENT', direction: 'IN', qty, unitRate: 100, referenceType: 'ZZ_FLOOR_CHECK', referenceId: mo.id })
        }
        const mr = await tx.materialRequisition.create({
          data: {
            mrNumber: `ZZ-MRF-${stamp}`,
            moId: mo.id,
            departmentId: dept,
            status: 'APPROVED',
            lines: { create: [{ itemId: FAB.id, requestedQty: 1000, warehouseId: store!.id }, { itemId: FAB2.id, requestedQty: 30, warehouseId: store!.id }, { itemId: THREAD.id, requestedQty: 5, warehouseId: store!.id }] },
          },
          include: { lines: true },
        })
        const lineOf = (itemId: string) => mr.lines.find((l) => l.itemId === itemId)!.id

        /** What POST /packages/:id/issue does: the ledger issue, then the package (docs/16 R2). */
        const issue = async (pkgId: string, qty: number, toContractorId?: string | null) => {
          const pkg = await lockPackage(tx, pkgId)
          const issued = await issueRequisition(tx, mr.id, { lines: [{ lineId: lineOf(pkg.itemId), issueQty: qty, warehouseId: pkg.warehouseId }] }, admin, { stickers: 'caller', fromShare: pkg.brandId ?? null })
          const category = (await tx.item.findUnique({ where: { id: pkg.itemId }, select: { categoryId: true } }))?.categoryId
          if (!(await onFloorRules(tx))(category)) return { floor: null, left: await takeFromPackage(tx, pkg, qty, { referenceType: 'MATERIAL_REQUISITION', referenceId: mr.id, referenceNumber: issued.after.mrNumber, userId: A }) }
          const to = await receiverFor(tx, { moId: mo.id, departmentId: dept }, toContractorId)
          return { floor: await issueToFloor(tx, pkg, qty, { mr: { id: mr.id, mrNumber: mr.mrNumber, moId: mo.id }, to, userId: A, unit, scanned: true }), left: null }
        }
        const handoverOf = async (pkgId: string) => (await tx.stockPackage.findUniqueOrThrow({ where: { id: pkgId }, select: { openHandoverId: true } })).openHandoverId!
        const pkgNow = (id: string) => tx.stockPackage.findUniqueOrThrow({ where: { id } })
        const lay = (rolls: LayInput['rolls'], perPly: Array<[string, number, number?]>, extra: Partial<LayInput> = {}) =>
          laySchema.parse({ moLineId: moLine.id, markerLength: 9.2, bundleSize: 12, sizes: perPly.map(([sizeId, n, rejected]) => ({ sizeId, perPly: n, rejected: rejected ?? null })), rolls, ...extra })
        const RATIO: Array<[string, number, number?]> = [
          [S.id, 1],
          [M.id, 2],
          [L.id, 2],
          [XL.id, 1],
        ]

        // ── Typed issue of a tracked roll is refused (owner's default, 11 Dec 2026) ──
        await refused(
          check,
          'a typed issue of fabric kept tracked on the floor is refused: rolls are scanned',
          () => issueRequisition(tx, mr.id, { lines: [{ lineId: lineOf(FAB.id), issueQty: 10, warehouseId: store!.id }] }, admin),
          'SCAN_ROLLS',
        )

        // ── S1: one roll through cutting ─────────────────────────────────────
        const s1 = await issue(pk0812.id, 120, con3.id)
        let p = await pkgNow(pk0812.id)
        check('S1.1 the issued roll is on the floor, in transit, 120.00 m, held for the order', p.status === 'ON_FLOOR' && close(p.qty, 120) && !!p.openHandoverId && p.heldForMoId === mo.id && p.holderKind === 'STORE', p)
        check('S1.1 its hand-over is to the contractor picked, 120.00 sent', s1.floor?.to.kind === 'CONTRACTOR' && s1.floor.to.id === con3.id && !s1.floor.cutOff)
        const ledgerOut = await tx.stockLedger.aggregate({ where: { referenceType: 'MATERIAL_REQUISITION', referenceId: mr.id, itemId: FAB.id }, _sum: { outQty: true } })
        check('S1.1 the stock ledger issue is written as today (120 out)', close(ledgerOut._sum.outQty, 120), ledgerOut._sum)
        check('S1.1 the roll is linked to the requisition it went on', (await tx.traceLink.count({ where: { parentCode: pk0812.code, childCode: mr.mrNumber, eventType: 'ISSUE' } })) === 1)
        const seen = await findSticker(tx, pk0812.code)
        check('S1.1 its sticker page says in transit, on its way to the contractor, for the order', seen?.status === 'In transit' && !!seen.holder?.name.includes(con3.name) && seen.order?.number === mo.moNumber, seen)
        // E5: in transit, nobody can lay it.
        await refused(check, 'E5 a roll still in transit is refused on a lay: count it in first', () => saveLay(tx, mo.id, lay([{ packageId: pk0812.id, plies: 12, endBit: 7.8, damage: 1.2, damageReasonId: flaw.id, short: 0 }], RATIO, { contractorId: con3.id }), A), 'LAY_REFUSED', 'count it in first')

        const h1 = await handoverOf(pk0812.id)
        const counted = await countIn(tx, h1, { receivedQty: 119.4, clientKey: `ZZK-${stamp}-1` }, A)
        p = await pkgNow(pk0812.id)
        const hv = await tx.packageHandover.findUniqueOrThrow({ where: { id: h1 } })
        check('S1.2 counted in 119.40: the hand-over holds 0.60 short', close(hv.shortQty, 0.6) && close(hv.settledQty, 0) && hv.status === 'COUNTED', hv)
        check('S1.2 the roll holds 119.40 m with the contractor', close(p.qty, 119.4) && p.holderKind === 'CONTRACTOR' && p.holderId === con3.id && !p.openHandoverId, p)
        const cin = await tx.stockPackageMove.findFirst({ where: { packageId: pk0812.id, type: 'COUNTED_IN' } })
        check("E1 the 0.60 m short is the sender's (the store's), never the cutter's", close(cin?.qty, -0.6) && cin?.holderKind === 'STORE' && cin.holderId === store!.id, cin)
        const again = await countIn(tx, h1, { receivedQty: 119.4, clientKey: `ZZK-${stamp}-1` }, A)
        check('S7 the same count-in sent twice counts once', again.repeat && counted.repeat === false && (await tx.stockPackageMove.count({ where: { packageId: pk0812.id, type: 'COUNTED_IN' } })) === 1)
        await refused(check, 'E19 a second count-in of the same roll is refused', () => countIn(tx, h1, { receivedQty: 119.4, clientKey: `ZZK-${stamp}-2` }, A), 'ALREADY_COUNTED')

        // S2 / E3: the end-bit typed as 6.80 m — refused, with the sum.
        await refused(
          check,
          'S2/E3 a lay that does not balance is refused with the sum: 110.40 + 6.80 + 1.20 = 118.40 m, but 119.40 m was counted in',
          () => saveLay(tx, mo.id, lay([{ packageId: pk0812.id, plies: 12, endBit: 6.8, damage: 1.2, damageReasonId: flaw.id, short: 0 }], RATIO, { contractorId: con3.id }), A),
          'LAY_REFUSED',
          '110.40 used + 6.80 end-bit + 1.20 damaged = 118.40',
        )
        // E4: the lay's cutter is someone else.
        await refused(check, 'E4 a roll held by another cutter is refused, naming the holder', () => saveLay(tx, mo.id, lay([{ packageId: pk0812.id, plies: 12, endBit: 7.8, damage: 1.2, damageReasonId: flaw.id, short: 0 }], RATIO, { contractorId: con5.id }), A), 'LAY_REFUSED', `held by ${con3.code} ${con3.name}`)

        const s1lay = await saveLay(tx, mo.id, lay([{ packageId: pk0812.id, plies: 12, endBit: 7.8, damage: 1.2, damageReasonId: flaw.id, short: 0 }], [[S.id, 1], [M.id, 2], [L.id, 2, 1], [XL.id, 1]], { contractorId: con3.id }), A)
        const cut = s1lay.cut
        const bundles = await tx.productionBundle.findMany({ where: { cuttingOrderId: cut.id }, orderBy: { bundleNo: 'asc' }, include: { size: { select: { code: true } } } })
        check('S1.3 the lay: 12 plies used 110.40 m, 1.20 damaged, end-bit 7.80, filled from the roll', close(cut.fabricIssued, 119.4) && close(cut.fabricUsed, 110.4) && close(cut.wastage, 1.2) && cut.rollsRecorded && close(cut.markerLength, 9.2), cut)
        check(
          'S1.4 71 pieces in 6 bundles: S12 M12 M12 L12 L11 XL12',
          bundles.map((b) => `${b.size?.code}${b.qty}`).join(' ') === `${S.code}12 ${M.code}12 ${M.code}12 ${L.code}12 ${L.code}11 ${XL.code}12` && cut.actualPieces === 71,
          bundles.map((b) => `${b.size?.code}${b.qty}`),
        )
        check('S1.4 one L rejected is kept on the lay', JSON.stringify(cut.rejectedBreakup) === JSON.stringify({ [L.id]: 1 }), cut.rejectedBreakup)
        check('S1.4 every bundle plies 1–12, linked to the roll', bundles.every((b) => b.plyFrom === 1 && b.plyTo === 12) && (await tx.traceLink.count({ where: { parentCode: pk0812.code, eventType: 'PLY', childCode: { in: bundles.map((b) => b.code) } } })) === 6)
        check('S1.3 the roll is linked to the lay with the metres used', (await tx.traceLink.count({ where: { parentCode: pk0812.code, childCode: cut.cutOrderNumber, eventType: 'LAY', qty: 110.4 } })) === 1)
        p = await pkgNow(pk0812.id)
        const moves = await tx.stockPackageMove.findMany({ where: { packageId: pk0812.id, referenceId: cut.id } })
        check('S1.3 the roll: CONSUMED −110.40, LOSS −1.20 with the reason; it holds its end-bit 7.80 on the floor', moves.some((m) => m.type === 'CONSUMED' && close(m.qty, -110.4)) && moves.some((m) => m.type === 'LOSS' && close(m.qty, -1.2) && m.lossReasonId === flaw.id) && close(p.qty, 7.8) && p.status === 'ON_FLOOR', moves)
        const layPage = await findSticker(tx, cut.cutOrderNumber)
        check("the lay's page says its rolls were recorded", !!layPage?.details.includes('1 roll recorded'), layPage?.details)

        // S1.5: the end-bit back under the same code.
        const on = await issueOf(tx, { id: pk0812.id, itemId: FAB.id, ownership: 'OWNED', ownerCustomerId: null })
        const fr = await returnFromFloor(tx, on!.mrId, { reason: 'End-bit', lines: [{ lineId: on!.lineId, qty: 7.8, warehouseId: store!.id }] }, A)
        await endBitBack(tx, await lockPackage(tx, pk0812.id), { qty: 7.8, warehouseId: store!.id, floorReturn: { id: fr.returnId, returnNumber: fr.returnNumber } }, A)
        p = await pkgNow(pk0812.id)
        check('S1.5 the same sticker is back IN_STOCK with 7.80 m', p.status === 'IN_STOCK' && close(p.qty, 7.8) && p.warehouseId === store!.id && !p.holderKind, p)
        const back = await tx.stockLedger.aggregate({ where: { referenceType: 'MR_RETURN', referenceId: mr.id, itemId: FAB.id }, _sum: { inQty: true } })
        check('S1.5 the stock ledger return is written as today (7.80 in), and no new sticker is made', close(back._sum.inQty, 7.8) && (await tx.stockPackage.count({ where: { sourceType: 'MR_RETURN', sourceId: mr.id } })) === 0, back._sum)

        // S1.6 / S1.7: roll reconciliation and consumption.
        const rep = await rollReconciliation.run({ tx, params: { q: pk0812.code }, rowCap: 50 } as never)
        const row = rep.rows[0] as Record<string, number | string>
        check(
          'S1.6 roll reconciliation: 120.00 = 110.40 laid + 1.20 damaged + 7.80 returned + 0.60 short; unaccounted 0.00',
          rep.rows.length === 1 && close(row.issued, 120) && close(row.used, 110.4) && close(row.damaged, 1.2) && close(row.returned, 7.8) && close(row.countShort, 0.6) && close(row.unaccounted, 0) && row.result === 'CLEAR',
          row,
        )
        const perPiece = rep.analysis?.kpis?.find((k: { label: string }) => k.label === 'Fabric a piece')?.value
        check('S1.7 consumption (110.40 + 1.20) ÷ 72 = 1.55 m a piece', r3(Number(perPiece)) === 1.55, perPiece)
        const moved = await tx.stockPackageMove.findMany({ where: { packageId: pk0812.id, type: { in: ['COUNTED_IN', 'CONSUMED', 'LOSS'] } } })
        const viaMoves = r3(-moved.reduce((s, m) => s + Number(m.qty), 0))
        check('S10 the report reconciles to the package moves (count-in + laid + damaged)', close(viaMoves, 0.6 + 110.4 + 1.2), viaMoves)

        // R6: the short settled, never by who counted it in.
        await refused(check, 'R6 the person who counted it in cannot settle the short', () => settleHandover(tx, h1, { action: 'CLAIM', lossReasonId: flaw.id }, A), 'NOT_THE_RAISER')
        if (B) {
          await settleHandover(tx, h1, { action: 'CLAIM', lossReasonId: flaw.id }, B)
          const settled = await tx.packageHandover.findUniqueOrThrow({ where: { id: h1 } })
          check('R6 settled by another as a supplier claim: 0.60 settled, with the reason', close(settled.settledQty, 0.6) && settled.lossReasonId === flaw.id, settled)
        } else skipped('R6 a settle by another person', 'the database has one user')

        // S10 (Phase 6): the difference log, consumption against the BOM and the live WIP map, on S1.
        const diffs = (await floorDifferences.run({ tx, params: { q: pk0812.code }, rowCap: 500 } as never)).rows as Array<Record<string, unknown>>
        const shortRow = diffs.find((d) => d.difference === 'Short at count-in')
        check(
          'S10 the difference log has the 0.60 m short at count-in, the sender’s' + (B ? ', the supplier paying' : ''),
          !!shortRow && close(shortRow.qty, 0.6) && String(shortRow.holder).startsWith('Sent by') && (!B || shortRow.paidBy === 'The supplier'),
          shortRow,
        )
        const damageRow = diffs.find((d) => d.difference === 'Damaged on a lay')
        check('S10 …and the 1.20 m damaged on the lay, the supplier paying (Weaving flaw)', !!damageRow && close(damageRow.qty, 1.2) && damageRow.paidBy === 'The supplier' && damageRow.unit === 'mtr' || (!!damageRow && close(damageRow.qty, 1.2) && damageRow.paidBy === 'The supplier'), damageRow)
        const pieceDiffs = (await floorDifferences.run({ tx, params: { q: cut.cutOrderNumber }, rowCap: 500 } as never)).rows as Array<Record<string, unknown>>
        const reject = pieceDiffs.find((d) => String(d.difference).startsWith('Rejected at the lay'))
        check(`S10 …and the 1 rejected ${L.code} at cutting`, !!reject && reject.qty === 1 && String(reject.difference).endsWith(`size ${L.code}`), pieceDiffs)
        const use = (await fabricConsumption.run({ tx, params: { q: cut.cutOrderNumber }, rowCap: 50 } as never)).rows as Array<Record<string, unknown>>
        check('S10 consumption against the BOM, lay by lay: (110.40 + 1.20) ÷ 72 = 1.55 m a piece', use.length === 1 && Number(use[0].actualPerPiece) === 1.55 && use[0].pieces === 72, use[0])
        const map = (await liveWipMap.run({ tx, params: { q: mo.moNumber }, rowCap: 500 } as never)).rows as Array<Record<string, unknown>>
        const held = await tx.wipEntry.aggregate({ where: { moId: mo.id, bucket: { notIn: ['SCRAPPED', 'PACKED', 'PACKED_B'] } }, _sum: { qty: true } })
        check(
          'S10 the live WIP map lists exactly the open bundles: their pieces are the ledger’s',
          map.filter((r) => r.kind === 'BUNDLE').reduce((s, r) => s + Number(r.qty), 0) === (held._sum.qty ?? 0) && map.filter((r) => r.kind === 'BUNDLE').length > 0,
          [map.length, held._sum.qty],
        )

        // ── S3: two rolls on one lay, held by the cutting department (docs/16 §5.1) ──
        await issue(rollA.id, 60)
        await issue(rollB.id, 45.2)
        const toA = await tx.packageHandover.findUniqueOrThrow({ where: { id: await handoverOf(rollA.id) } })
        check('§5.1 with no contractor on the step or picked, the roll goes to the cutting department', toA.toKind === 'DEPARTMENT' && toA.toId === dept, toA)
        await countIn(tx, await handoverOf(rollA.id), {}, A)
        await countIn(tx, await handoverOf(rollB.id), {}, A)
        const s3in = lay(
          [
            { packageId: rollA.id, plies: 6, endBit: 4.5, damage: 0.3, damageReasonId: flaw.id, short: 0 },
            { packageId: rollB.id, plies: 4, endBit: 8.4, damage: 0, short: 0 },
          ],
          RATIO,
        )
        const pv = await previewLay(tx, mo.id, s3in)
        check('S3 A plies 1–6 = 55.20 used; B plies 7–10 = 36.80 used; both balance', close(pv.rolls[0].used, 55.2) && pv.rolls[0].plyTo === 6 && close(pv.rolls[1].used, 36.8) && pv.rolls[1].plyFrom === 7 && pv.rolls.every((r) => r.balanced) && !pv.problems.length, pv.rolls)
        check('S3 60 pieces: S10 M20 L20 XL10', pv.sizes.map((z) => z.good).join() === '10,20,20,10', pv.sizes)
        check('E11 rolls from two supplier lots: a warning before the save', pv.warnings.some((w) => w.includes('L017') && w.includes('L018')), pv.warnings)
        const s3 = await saveLay(tx, mo.id, s3in, A)
        const s3b = await tx.productionBundle.findMany({ where: { cuttingOrderId: s3.cut.id }, orderBy: { bundleNo: 'asc' } })
        const s3links = await tx.traceLink.findMany({ where: { eventType: 'PLY', childCode: { in: s3b.map((b) => b.code) } } })
        check(
          'S3 one roll on: 12 bundles, each of 6 (from A) or 4 (from B), each linked to one roll (E12: smaller bundles for a short roll)',
          s3b.length === 12 && s3b.every((b) => s3links.filter((l) => l.childCode === b.code).length === 1) && s3b.every((b) => { const l = s3links.find((x) => x.childCode === b.code)!; return (l.parentCode === rollA.code && b.qty === 6) || (l.parentCode === rollB.code && b.qty === 4) }),
          s3b.map((b) => b.qty),
        )
        check('S3 each roll holds its end-bit: A 4.50, B 8.40', close((await pkgNow(rollA.id)).qty, 4.5) && close((await pkgNow(rollB.id)).qty, 8.4))

        // E8: B's end-bit laid again on a second lay, while it holds enough.
        const e8 = await saveLay(tx, mo.id, lay([{ packageId: rollB.id, plies: 2, endBit: 0.4, damage: 0, short: 0 }], [[S.id, 1]], { markerLength: 4 }), A)
        check('E8 one roll on two lays: the second takes its share (2 × 4.00 = 8.00 of the 8.40 end-bit)', close((await pkgNow(rollB.id)).qty, 0.4) && (await tx.cuttingLayRoll.count({ where: { packageId: rollB.id } })) === 2 && e8.cut.actualPieces === 2)
        // E10: an end-bit under the waste threshold may be declared waste; above it, only by an approver.
        await refused(check, 'E10 4.50 m (over the waste threshold) needs somebody who approves stickers', () => declareWaste(tx, rollA.id, { lossReasonId: flaw.id, mayApprove: false }, A), 'NEEDS_APPROVAL')
        await declareWaste(tx, rollB.id, { lossReasonId: flaw.id, mayApprove: false }, A)
        const bNow = await pkgNow(rollB.id)
        check('E10 0.40 m under the threshold declared waste: a LOSS, the sticker used up', bNow.status === 'EMPTY' && close(bNow.qty, 0) && (await tx.stockPackageMove.count({ where: { packageId: rollB.id, type: 'LOSS', referenceType: 'DECLARED_WASTE' } })) === 1)
        // R17: a lay whose roll has moved on since cannot be undone.
        await refused(check, 'R17 a lay cannot be undone once its end-bit has moved on (laid again, declared waste)', () => undoLay(tx, e8.cut.id, 'check', A), 'ROLL_MOVED_ON')
        // E9: A's end-bit comes back 0.20 m short — against the cutting department that held it.
        const frA = await returnFromFloor(tx, mr.id, { reason: 'End-bit', lines: [{ lineId: lineOf(FAB.id), qty: 4.3, warehouseId: store!.id }] }, A)
        await endBitBack(tx, await lockPackage(tx, rollA.id), { qty: 4.3, warehouseId: store!.id, floorReturn: { id: frA.returnId, returnNumber: frA.returnNumber } }, A)
        const retA = await tx.packageHandover.findFirstOrThrow({ where: { packageId: rollA.id, referenceType: 'FLOOR_RETURN' } })
        const retMove = await tx.stockPackageMove.findFirstOrThrow({ where: { packageId: rollA.id, type: 'RETURNED' } })
        check('E9 an end-bit returned 0.20 m short: a short on that hand-over, against the holder', close(retA.shortQty, 0.2) && retA.fromKind === 'DEPARTMENT' && retMove.holderKind === 'DEPARTMENT' && close((await pkgNow(rollA.id)).qty, 4.3), retA)

        // ── E14 / E13: undo a lay ───────────────────────────────────────────
        await issue(rollC.id, 50)
        await countIn(tx, await handoverOf(rollC.id), {}, A)
        const e14 = await saveLay(tx, mo.id, lay([{ packageId: rollC.id, plies: 2, endBit: 31.6, damage: 0, short: 0 }], [[S.id, 1]]), A)
        await undoLay(tx, e14.cut.id, 'check undo', A)
        const cNow = await pkgNow(rollC.id)
        const e14links = await tx.traceLink.findMany({ where: { OR: [{ eventType: 'LAY', childCode: e14.cut.cutOrderNumber }, { eventType: 'PLY', parentCode: rollC.code }] } })
        check('E14 a lay undone before anything moved: the roll holds 50.00 again, on the floor', close(cNow.qty, 50) && cNow.status === 'ON_FLOOR' && cNow.holderKind === 'DEPARTMENT')
        check('E14 … its links are marked reversed, never deleted, and the lay is cancelled', e14links.length === 2 && e14links.every((l) => l.reversedAt) && (await tx.cuttingOrder.findUniqueOrThrow({ where: { id: e14.cut.id } })).status === 'CANCELLED', e14links)
        await issue(rollD.id, 20)
        await countIn(tx, await handoverOf(rollD.id), {}, A)
        const e13 = await saveLay(tx, mo.id, lay([{ packageId: rollD.id, plies: 1, endBit: 10.8, damage: 0, short: 0 }], [[S.id, 1]]), A)
        // Every cut S piece goes into finished goods, so E13's own bundle has certainly moved.
        const sDone = await tx.productionBundle.aggregate({ where: { moId: mo.id, sizeId: S.id, cuttingOrder: { status: { not: 'CANCELLED' } } }, _sum: { qty: true } })
        await createFgReceipt(tx, fgSchema.parse({ warehouseId: store!.id, moId: mo.id, lines: [{ itemId: fg.id, sizeId: S.id, qty: sDone._sum.qty ?? 0 }] }), A)
        await refused(check, 'E13 a lay cannot be undone once one of its bundles has moved', () => undoLay(tx, e13.cut.id, 'check', A), 'MOVED_ON')

        // ── E2: counted in over its label ─────────────────────────────────────
        await issue(rollF.id, 50)
        const hF = await handoverOf(rollF.id)
        await countIn(tx, hF, { receivedQty: 50.5 }, A)
        const fNow = await pkgNow(rollF.id)
        const hFrow = await tx.packageHandover.findUniqueOrThrow({ where: { id: hF } })
        check('E2 counted in over its label: the excess held, the roll holds what was counted', close(hFrow.excessQty, 0.5) && close(hFrow.settledQty, 0) && close(fNow.qty, 50.5), hFrow)
        if (B) {
          await settleHandover(tx, hF, { action: 'KEEP' }, B)
          check('R6 an excess kept: settled, the roll unchanged', close((await tx.packageHandover.findUniqueOrThrow({ where: { id: hF } })).settledQty, 0.5) && close((await pkgNow(rollF.id)).qty, 50.5))
        }
        // R7: handed on from the department to a contractor, theirs once they count it in.
        await handOn(tx, rollF.id, { to: { kind: 'CONTRACTOR', id: con5.id } }, A)
        const fOn = await pkgNow(rollF.id)
        check('R7 handed on: still the sender’s until the count-in', fOn.holderKind === 'DEPARTMENT' && !!fOn.openHandoverId)
        await countIn(tx, fOn.openHandoverId!, {}, A)
        check('R7 … then the receiver’s', (await pkgNow(rollF.id)).holderId === con5.id)

        // ── E4 again, and E6 / E7 ──────────────────────────────────────────
        await issue(rollE.id, 40, con3.id)
        await countIn(tx, await handoverOf(rollE.id), {}, A)
        await refused(check, 'E4 a roll held by a contractor, on a lay naming no cutter: pick them, or hand it on', () => saveLay(tx, mo.id, lay([{ packageId: rollE.id, plies: 4, endBit: 3.2, damage: 0, short: 0 }], RATIO), A), 'LAY_REFUSED', 'pick them as this lay')
        const theirs = await tx.stockPackage.update({
          where: { id: rollT.id },
          data: { ownership: 'CUSTOMER_OWNED', ownerCustomerId: cust!.id, brandId: null, status: 'ON_FLOOR', holderKind: 'DEPARTMENT', holderId: dept, heldForMoId: mo.id },
        })
        const e6 = await previewLay(tx, mo.id, lay([{ packageId: theirs.id, plies: 3, endBit: 2.4, damage: 0, short: 0 }], RATIO))
        check("E6 a customer's roll on our own order is refused", e6.problems.some((x) => x.includes(`${cust!.name}'s fabric`)), e6.problems)
        await issue(wrong.id, 30)
        await countIn(tx, await handoverOf(wrong.id), {}, A)
        await issue(rollG.id, 120)
        await countIn(tx, await handoverOf(rollG.id), {}, A)
        const e7 = await previewLay(
          tx,
          mo.id,
          lay(
            [
              { packageId: rollG.id, plies: 2, endBit: 101.6, damage: 0, short: 0 },
              { packageId: wrong.id, plies: 2, endBit: 11.6, damage: 0, short: 0 },
            ],
            RATIO,
          ),
        )
        check('E7 a second fabric on the lay is refused: a lay cuts one fabric', e7.problems.some((x) => x.includes('A lay cuts one fabric')), e7.problems)

        // ── E31: part of a roll issued ───────────────────────────────────────
        const fresh = await roll(FAB, 120, 'L017')
        await recordMovement(tx, { itemId: FAB.id, warehouseId: store!.id, brandId, transactionType: 'ADJUSTMENT', direction: 'IN', qty: 120, unitRate: 100, referenceType: 'ZZ_FLOOR_CHECK', referenceId: mo.id })
        const part = await issue(fresh.id, 40)
        const parent = await pkgNow(fresh.id)
        const child = part.floor!
        check('E31 40 m of 120: a 40 m child sticker goes on the floor; the parent stays in store with 80', child.cutOff && close(child.qty, 40) && (await pkgNow(child.id)).status === 'ON_FLOOR' && parent.status === 'IN_STOCK' && close(parent.qty, 80))
        check(
          'E31 the child is linked to the parent and to the requisition; the parent is not linked to it',
          (await tx.traceLink.count({ where: { parentCode: fresh.code, childCode: child.code, eventType: 'SPLIT' } })) === 1 &&
            (await tx.traceLink.count({ where: { parentCode: child.code, childCode: mr.mrNumber, eventType: 'ISSUE' } })) === 1 &&
            (await tx.traceLink.count({ where: { parentCode: fresh.code, childCode: mr.mrNumber } })) === 0,
        )

        // ── E32: a requisition or order with a roll on the floor ─────────────
        await refused(check, 'E32 the requisition cannot be closed while its rolls are on the floor', () => assertNoRollsOnFloor(tx, { mrId: mr.id }, mr.mrNumber), 'ROLLS_ON_FLOOR')
        await refused(check, 'E32 … nor its order', () => closeMo(tx, mo.id, A, 'check close'), 'ROLLS_ON_FLOOR')

        // ── E33: a category not kept tracked on the floor ───────────────────
        const t = await issue(thread.id, 5)
        const th = await pkgNow(thread.id)
        check('E33 thread issues as today: the package goes EMPTY, no hand-over', t.floor === null && th.status === 'EMPTY' && (await tx.packageHandover.count({ where: { packageId: thread.id } })) === 0)

        // ── The report over the whole order: every roll adds up or is still out ──
        const all = await rollReconciliation.run({ tx, params: { q: mo.moNumber }, rowCap: 100 } as never)
        const off = (all.rows as Array<Record<string, unknown>>).filter((r) => r.result === 'CHECK')
        check(`S10 every roll on ${mo.moNumber} reconciles: none unaccounted (${all.rows.length} rolls)`, all.rows.length >= 9 && off.length === 0, off)
        throw ROLLBACK
      },
      { timeout: 300_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  check('nothing Phase 2 made was kept', (await prisma.stockPackage.count({ where: { sourceRef: `ZZ-GRNF-${stamp}` } })) === 0 && (await prisma.itemCategory.count({ where: { name: { contains: stamp } } })) === 0)

  await countInRace(check, stamp, users[0].id, store!.id, fabric!, dept)
}

/**
 * E19 / R40 with two real transactions: two people count in the same roll at
 * the same moment. One succeeds; the other waits on the package's lock, then
 * finds it counted and is refused. Its own rows, deleted afterwards.
 */
async function countInRace(check: Check, stamp: string, userId: string, warehouseId: string, fabric: Pick<Item, 'uomId' | 'type' | 'hsnCode' | 'taxRateId'>, dept: string) {
  const cat = await prisma.itemCategory.create({ data: { name: `ZZ Race ${stamp}`, trackPackages: true, trackOnFloor: true, packType: 'ROLL' } })
  const item = await prisma.item.create({ data: { code: `ZZ-RACE-${stamp}`, name: `ZZ Race ${stamp}`, type: fabric.type, categoryId: cat.id, uomId: fabric.uomId, hsnCode: fabric.hsnCode, taxRateId: fabric.taxRateId } })
  const pkg = await prisma.stockPackage.create({
    data: { code: `PK-ZR${stamp}`, itemId: item.id, warehouseId, ownership: 'OWNED', packType: 'ROLL', initialQty: 10, qty: 10, sourceType: 'GRN', status: 'ON_FLOOR', holderKind: 'STORE', holderId: warehouseId },
  })
  const h = await prisma.packageHandover.create({ data: { packageId: pkg.id, fromKind: 'STORE', fromId: warehouseId, toKind: 'DEPARTMENT', toId: dept, sentQty: 10, sentById: userId } })
  await prisma.stockPackage.update({ where: { id: pkg.id }, data: { openHandoverId: h.id } })
  try {
    const go = (k: string) => prisma.$transaction((tx) => countIn(tx, h.id, { receivedQty: 10, clientKey: `ZZR-${stamp}-${k}` }, userId)).then(
      () => 'ok',
      (e: { code?: string }) => e.code ?? 'error',
    )
    const results = await Promise.all([go('a'), go('b')])
    check('E19 two count-ins of one roll at once: one succeeds, the other is refused', results.filter((r) => r === 'ok').length === 1 && results.includes('ALREADY_COUNTED'), results)
    check('E19 … and the roll is counted in once', (await prisma.stockPackageMove.count({ where: { packageId: pkg.id, type: 'COUNTED_IN' } })) === 1)
  } finally {
    await prisma.stockPackage.update({ where: { id: pkg.id }, data: { openHandoverId: null } })
    await prisma.stockPackageMove.deleteMany({ where: { packageId: pkg.id } })
    await prisma.packageHandover.deleteMany({ where: { packageId: pkg.id } })
    await prisma.stockPackage.delete({ where: { id: pkg.id } })
    await prisma.item.delete({ where: { id: item.id } })
    await prisma.itemCategory.delete({ where: { id: cat.id } })
  }
}
