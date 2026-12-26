// Size jumps at stitching, end to end, inside one transaction that always
// throws (nothing is kept). Since 26 Dec 2026 (the owner: "no new bundles")
// pieces of a bundle that are another size of the order line move into a
// bundle of that size already at stitching — the one the user picks — so no
// bundle holds two sizes and no bundle or sticker is made; the cutting record
// and every sticker's cut quantity stay as cut, and the next stages, packing
// and finished goods take the pieces as the bundle they joined. The order's
// planned sizes and the sales order are never edited; a change is undone while
// both bundles are still at the stage.
//
// Covers: no change; a move into a bundle of the new size (ledger, one size a
// bundle, rows, revised sizes, the reminder); the bundle page and scan, cut
// against now; every refusal; undo; several bundles in one save; the route's
// counts after a move (sent on, into packing) and undo refused once sent on;
// a send from stitching with a change; a receive with a change into a bundle
// on the same card; the production manager's rare new bundle; a change saved
// the old way (inside its own bundle) still read and undone; packing by the
// bundle's size; and the ledger adding up for every bundle and size.
//
// Rolled back: everything happens inside one transaction that always throws,
// so nothing is kept and no number series moves. It needs the demo masters
// (FAB-COT-001, FG-SHRT-001, style LD-SH-2601 with a size run of four sizes or
// more, OP-CUT, OP-STI, OP-FIN, OP-PKG). It refuses to run against any database
// that is not on this machine. Run it from apps/api with the demo database
// named explicitly:
//
//   cd apps/api
//   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_demo?schema=ld_erp" \
//   DIRECT_URL="postgresql://postgres:demo@localhost:5433/lderp_demo?schema=ld_erp" \
//   npx tsx ../../tools/check-size-change.ts
import { prisma } from '../packages/database/src/index'
import { createSalesOrderSchema, prepareOrder } from '../apps/api/src/routes/sales.routes'
import { createMo, createMoSchema } from '../apps/api/src/routes/production.routes'
import { createFgReceipt, createSchema as fgSchema } from '../apps/api/src/routes/finishedGoods.routes'
import { createCutting, cuttingSchema, cutterIssueSchema, issueToCutter } from '../apps/api/src/services/cutting.service'
import {
  changeSizes,
  destinationsOf,
  dispatchSchema,
  dispatchWithSizes,
  receive,
  receiveSchema,
  receiveWithSizes,
  sizeChangeSchema,
  undoSizeChange,
} from '../apps/api/src/services/floor.service'
// Stickers scanned before each send, as on the floor (Step 1): this check is not about stickers.
import { dispatchScanned as dispatch, stickersScanned } from './testStickers'
import { applyRouting } from '../apps/api/src/services/route.service'
import { jobCardDetail } from '../apps/api/src/services/jobCard.service'
import { intoBundlesOf, netSizeChanges, orderSizes, sizeChangeHistory } from '../apps/api/src/services/sizeChanges.service'
import { balancesOf, postEvent } from '../apps/api/src/services/wip.service'
import { balanceOf } from '../apps/api/src/services/stock.service'
import { bundlePage } from '../apps/api/src/services/sticker/bundlePage.service'
import { findSticker } from '../apps/api/src/services/sticker/lookup'

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra = '') => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ' — ' + extra : ''}`)
}
const ROLLBACK = new Error('ROLLBACK')
const stamp = Date.now().toString(36)

/** Only ever on this machine: the .env files point at the live database. */
function refuseUnlessLocal() {
  for (const name of ['DATABASE_URL', 'DIRECT_URL'] as const) {
    const url = process.env[name]
    if (!url && name === 'DIRECT_URL') continue
    let host = ''
    try {
      host = new URL(url ?? '').hostname
    } catch {
      host = ''
    }
    if (host !== 'localhost' && host !== '127.0.0.1') {
      throw new Error(
        `Refusing to run: ${name} points at "${host || 'nothing'}", not a database on this machine. Set DATABASE_URL and DIRECT_URL to the demo database (postgresql://postgres:demo@localhost:5433/lderp_demo?schema=ld_erp) and run again.`,
      )
    }
  }
}

async function main() {
  refuseUnlessLocal()

  const cust = await prisma.customer.findFirst({ where: { isActive: true, isBlacklisted: false, OR: [{ shippingStateCode: { not: null } }, { billingStateCode: { not: null } }] }, select: { id: true } })
  const brand = await prisma.brand.findFirst({ where: { isActive: true, isDefault: true } })
  const fabric = await prisma.item.findUnique({ where: { code: 'FAB-COT-001' } })
  const fgTemplate = await prisma.item.findUnique({ where: { code: 'FG-SHRT-001' } })
  const store = await prisma.warehouse.findFirst({ where: { isActive: true }, select: { id: true } })
  const user = await prisma.user.findFirst({ select: { id: true } })
  const style = await prisma.style.findUnique({ where: { code: 'LD-SH-2601' }, include: { sizeGroup: { include: { sizes: true } } } })
  const ops = new Map((await prisma.operation.findMany({ select: { id: true, code: true, kind: true, departmentId: true } })).map((o) => [o.code, o]))
  if (!cust || !brand || !fabric || !fgTemplate || !store || !user || !style?.sizeGroup) throw new Error('test data missing')
  if (!['OP-CUT', 'OP-STI', 'OP-FIN', 'OP-PKG'].every((c) => ops.has(c))) throw new Error('test data missing: OP-CUT, OP-STI, OP-FIN and OP-PKG are needed')
  const run = [...style.sizeGroup.sizes].sort((a, b) => a.sequence - b.sequence)
  if (run.length < 4) throw new Error('LD-SH-2601 needs a size run of at least four sizes')
  const [S1, S2, S3, S4] = run
  const SIZES = [S1, S2, S3]
  const op = (code: string) => ops.get(code)!
  const seriesBefore = JSON.stringify(await prisma.numberSeries.findMany({ select: { docType: true, lastNumber: true }, orderBy: { docType: 'asc' } }))

  try {
    await prisma.$transaction(
      async (tx) => {
        // A refused call runs inside a savepoint and is rolled back to it, as
        // its own request's transaction would be. One that is wrongly allowed
        // is rolled back too, so the checks after it still see the true state.
        const refuses = async (label: string, run: () => Promise<unknown>, code: string) => {
          await tx.$executeRawUnsafe('SAVEPOINT refused')
          try {
            await run()
            await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT refused')
            check(label, false, 'was allowed')
            return null
          } catch (e) {
            await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT refused')
            const err = e as { code?: string; message?: string }
            check(label, err.code === code, `${err.code}: ${err.message}`)
            return err
          }
        }

        // ── Fixtures: two colours of LD-SH-2601, an order, a route ──
        const colorA = 'ZZ Test Grey'
        const colorB = 'ZZ Test Blue'
        await tx.style.update({ where: { id: style.id }, data: { category: 'Shirt', colors: { push: [colorA, colorB] } } })
        const taxRateId = fgTemplate.taxRateId ?? (await tx.taxRate.findFirstOrThrow({ where: { rate: 5 } })).id
        const mkFg = (suffix: string, color: string) =>
          tx.item.create({
            data: { code: `ZZ-FG-${stamp}-${suffix}`, name: `Test shirt ${color}`, type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 250, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId },
          })
        const fgA = await mkFg('A', colorA)
        const fgB = await mkFg('B', colorB)
        const sizesA = [{ sizeId: S1.id, qty: 100 }, { sizeId: S2.id, qty: 100 }, { sizeId: S3.id, qty: 100 }]
        const sizesB = [{ sizeId: S1.id, qty: 10 }, { sizeId: S2.id, qty: 10 }]
        const { header, lines } = await prepareOrder(
          tx,
          createSalesOrderSchema.parse({
            customerId: cust.id,
            brandId: brand.id,
            customerPORef: 'LDCM-SJ',
            lines: [
              { itemId: fgA.id, color: colorA, totalQty: 300, unitPrice: 300, sizes: sizesA },
              { itemId: fgB.id, color: colorB, totalQty: 20, unitPrice: 300, sizes: sizesB },
            ],
          }),
        )
        const so = await tx.salesOrder.create({ data: { ...header, soNumber: `ZZ-SO-${stamp}`, status: 'CONFIRMED', createdById: user.id, lines: { create: lines } }, include: { lines: true } })
        const soLineA = so.lines.find((l) => l.itemId === fgA.id)!
        const soLineB = so.lines.find((l) => l.itemId === fgB.id)!
        const soSizes = async () =>
          JSON.stringify(await tx.salesOrderLineSize.findMany({ where: { line: { soId: so.id } }, select: { lineId: true, sizeId: true, qty: true }, orderBy: [{ lineId: 'asc' }, { sizeId: 'asc' }] }))
        const soSizes0 = await soSizes()
        const routing = await tx.routing.create({
          data: {
            code: `ZZ-RT-${stamp}`,
            name: 'Size jump test route',
            styleId: style.id,
            steps: {
              create: (['OP-CUT', 'OP-STI', 'OP-FIN', 'OP-PKG'] as const).map((c, i) => ({
                sequence: i + 1,
                operationId: op(c).id,
                departmentId: op(c).departmentId,
                execution: 'IN_HOUSE' as const,
                skip: 'WITH_APPROVAL' as const,
                isQcStep: op(c).kind === 'QC',
              })),
            },
          },
        })
        const mo = await createMo(tx, createMoSchema.parse({ soId: so.id, release: true, lines: [{ soLineId: soLineA.id, sizes: sizesA }, { soLineId: soLineB.id, sizes: sizesB }] }), user.id)
        await applyRouting(tx, mo.id, routing.id)
        const steps = await tx.mOStep.findMany({ where: { moId: mo.id }, orderBy: { sequence: 'asc' } })
        const [CUT, STI, FIN, PKG] = steps.map((s) => s.id)
        check('setup: the order has its four stages, stitching on our own floor', steps.length === 4 && steps[1].kind === 'STITCHING' && steps[1].execution === 'IN_HOUSE', steps.map((s) => s.name).join(' → '))
        const lineA = await tx.mOLine.findFirstOrThrow({ where: { moId: mo.id, soLineId: soLineA.id } })
        const lineB = await tx.mOLine.findFirstOrThrow({ where: { moId: mo.id, soLineId: soLineB.id } })
        const cardA = await tx.jobCard.findUniqueOrThrow({ where: { moLineId: lineA.id } })
        const cardB = await tx.jobCard.findUniqueOrThrow({ where: { moLineId: lineB.id } })
        const moSizes = async () =>
          JSON.stringify(await tx.mOLineSize.findMany({ where: { moLine: { moId: mo.id } }, select: { moLineId: true, sizeId: true, qty: true }, orderBy: [{ moLineId: 'asc' }, { sizeId: 'asc' }] }))
        const moSizes0 = await moSizes()

        // ── Materials issued, then cut: grey in two lays (bundles of 25), blue in one ──
        const dept = await tx.department.findFirstOrThrow({ where: { name: 'Cutting' } })
        await tx.materialRequisition.create({
          data: { mrNumber: `ZZ-MR-${stamp}`, moId: mo.id, departmentId: dept.id, status: 'APPROVED', issuedAt: new Date(), lines: { create: [{ itemId: fabric.id, requestedQty: 500, issuedQty: 500, warehouseId: store.id }] } },
        })
        const cut = async (moLineId: string, cutterName: string, lotNo: string, sizes: Array<{ sizeId: string; qty: number }>, bundleSize: number) => {
          const issue = await issueToCutter(tx, mo.id, cutterIssueSchema.parse({ moLineId, cutterName, lotNo, fabricItemId: fabric.id, planned: sizes }), user.id)
          await createCutting(tx, mo.id, cuttingSchema.parse({ fabricItemId: fabric.id, fabricUsed: 100, bundleSize, sizes }), user.id, { issueId: issue.id })
          return issue
        }
        const lay1 = await cut(lineA.id, 'Ramesh', 'LOT-1', [{ sizeId: S1.id, qty: 100 }, { sizeId: S2.id, qty: 100 }, { sizeId: S3.id, qty: 50 }], 25)
        const lay2 = await cut(lineA.id, 'Suresh', 'LOT-2', [{ sizeId: S3.id, qty: 50 }], 25)
        const layB = await cut(lineB.id, 'Ramesh', 'LOT-3', sizesB, 0)
        const cutBundles = await tx.productionBundle.findMany({ where: { moId: mo.id }, orderBy: { bundleNo: 'asc' } })
        const pick = (moLineId: string, sizeId: string, layId: string) => cutBundles.filter((b) => b.moLineId === moLineId && b.sizeId === sizeId && b.cuttingOrderId === layId)
        const [A1, A2, A3, A4] = pick(lineA.id, S1.id, lay1.id)
        const [A5, A6, A7, A8] = pick(lineA.id, S2.id, lay1.id)
        const [A9, A10] = pick(lineA.id, S3.id, lay1.id)
        const [A11, A12] = pick(lineA.id, S3.id, lay2.id)
        const [B1] = pick(lineB.id, S1.id, layB.id)
        const [B2] = pick(lineB.id, S2.id, layB.id)
        const grey = [A1, A2, A3, A4, A5, A6, A7, A8, A9, A10, A11, A12]
        check(
          'setup: 12 bundles of 25 on the grey job card from two lays, 2 on the blue',
          cutBundles.length === 14 && grey.every((b) => b?.qty === 25) && B1?.qty === 10 && B2?.qty === 10,
          `${cutBundles.length} bundles`,
        )
        const sizeOfBundle = new Map(cutBundles.map((b) => [b.id, b.sizeId!]))

        // ── Helpers ──
        const held = async (stepId: string, bundleId: string, bucket?: 'WIP' | 'DONE' | 'PACKED') =>
          (await balancesOf(tx, mo.id)).filter((r) => r.stepId === stepId && r.bundleId === bundleId && !r.vendorId && (!bucket || r.bucket === bucket)).reduce((s, r) => s + r.qty, 0)
        const readyAt = async (stepId: string, moLineId: string) => {
          const by = new Map<string, number>()
          for (const r of await balancesOf(tx, mo.id, moLineId)) {
            if (r.stepId === stepId && !r.vendorId && (r.bucket === 'WIP' || r.bucket === 'DONE')) by.set(r.bundleId, (by.get(r.bundleId) ?? 0) + r.qty)
          }
          return [...by].filter(([, q]) => q > 0).map(([bundleId, qty]) => ({ bundleId, qty }))
        }
        /** Sent on to the next step and counted in there in full. */
        const sendOn = async (fromStepId: string, rows: Array<{ bundleId: string; qty: number }>) => {
          const out = await dispatch(tx, mo.id, dispatchSchema.parse({ fromStepId, lines: rows }), user.id)
          if (!(out as { sameDepartment?: boolean }).sameDepartment) {
            const ls = await tx.processTransferLine.findMany({ where: { transferId: out.transfer.id } })
            await receive(tx, out.transfer.id, receiveSchema.parse({ lines: ls.map((l) => ({ lineId: l.id, qty: l.dispatchedQty })) }), user.id)
          }
          return out.transfer
        }
        const card = () => jobCardDetail(tx, cardA.id)
        const totalsOf = (d: Awaited<ReturnType<typeof card>>) => JSON.stringify(d.steps.map((s) => s.figures))

        // What the sizes should be: planned, plus every change not undone. A line: the bundle, the new size, how many,
        // the bundle joined (null: none named), and whether a production manager makes a new one.
        type Line = [{ id: string }, { id: string }, number, { id: string } | null, boolean?]
        const plannedA = new Map(sizesA.map((z) => [z.sizeId, z.qty]))
        const net = new Map(SIZES.map((z) => [z.id, 0]))
        const expect = (ls: Line[], sign = 1) => {
          for (const [b, z, qty] of ls) {
            const from = sizeOfBundle.get(b.id)
            if (!from || !net.has(from)) continue
            net.set(from, net.get(from)! - sign * qty)
            net.set(z.id, net.get(z.id)! + sign * qty)
          }
        }
        const revisedOf = (sizeId: string) => plannedA.get(sizeId)! + net.get(sizeId)!
        const input = (ls: Line[], reason: string, extra: { clientKey?: string; personName?: string; stepId?: string } = {}) =>
          sizeChangeSchema.parse({
            stepId: extra.stepId ?? STI,
            lines: ls.map(([b, z, qty, into, made]) => ({ bundleId: b.id, toSizeId: z.id, qty, intoBundleId: into?.id ?? null, newBundle: made || undefined })),
            reason,
            personName: extra.personName,
            clientKey: extra.clientKey,
          })
        const save = async (ls: Line[], reason: string, extra: { clientKey?: string; personName?: string } = {}) => {
          const out = await changeSizes(tx, mo.id, input(ls, reason, extra), user.id)
          if (!out.duplicate) expect(ls)
          return out
        }
        const bundleCount = () => tx.productionBundle.count({ where: { moId: mo.id } })
        const lookupSticker = (db: typeof tx, code: string) => findSticker(db, code)
        const checkRevised = async (label: string) => {
          const os = (await orderSizes(tx, mo.id)).find((l) => l.moLineId === lineA.id)!
          const [byMo, byLine] = await Promise.all([netSizeChanges(tx, { moId: mo.id }), netSizeChanges(tx, { moLineId: lineA.id })])
          const ok = SIZES.every((z) => {
            const r = os.sizes.find((s) => s.sizeId === z.id)!
            return r.planned === plannedA.get(z.id) && r.changed === net.get(z.id) && r.revised === revisedOf(z.id) && byMo(lineA.id, z.id) === net.get(z.id) && byLine(lineA.id, z.id) === net.get(z.id)
          })
          check(label, ok, os.sizes.map((s) => `${s.code}: ${s.planned} planned, ${s.revised} revised`).join('; '))
        }

        // ── Cutting → stitching: grey counted in; blue left on its card ──
        await sendOn(CUT, grey.map((b) => ({ bundleId: b.id, qty: b.qty })))
        const { transfer: toStiBlue } = await dispatch(tx, mo.id, dispatchSchema.parse({ fromStepId: CUT, lines: [B1, B2].map((b) => ({ bundleId: b.id, qty: b.qty })) }), user.id)
        const bundles0 = await bundleCount()

        // ═══ 1. No size change ═══
        const os0 = (await orderSizes(tx, mo.id)).find((l) => l.moLineId === lineA.id)!
        check('1. no size change: every size revised = planned, no history', os0.sizes.every((s) => s.changed === 0 && s.revised === s.planned) && (await sizeChangeHistory(tx, { moId: mo.id })).length === 0)
        const totals0 = totalsOf(await card())

        // ═══ 2. 5 pcs of A5 (size 2) move into A9 (size 3, same lot) ═══
        const s1 = await save([[A5, S3, 5, A9]], 'Cut in wrong size')
        const [a5, a9] = [await held(STI, A5.id), await held(STI, A9.id)]
        const bySizeA9 = await tx.wipEntry.groupBy({ by: ['sizeId'], where: { bundleId: A9.id, stepId: STI }, _sum: { qty: true } })
        const row1 = await tx.sizeChange.findFirstOrThrow({ where: { eventId: s1.eventIds[0] } })
        check('2. moved: A5 holds 20, A9 holds 30 at stitching', a5 === 20 && a9 === 30, `A5 ${a5}, A9 ${a9}`)
        check('2. A9 holds one size only, its own', bySizeA9.filter((r) => (r._sum.qty ?? 0) !== 0).length === 1 && bySizeA9.find((r) => (r._sum.qty ?? 0) !== 0)?.sizeId === S3.id)
        check('2. no bundle made, no sticker offered', (await bundleCount()) === bundles0 && s1.bundleIds.length === 0)
        check('2. the change row names A5 → size 3, made no bundle, and the ledger says A9 joined', row1.fromBundleId === A5.id && row1.toSizeId === S3.id && row1.toBundleId === null && (await intoBundlesOf(tx, s1.eventIds)).get(s1.eventIds[0])?.id === A9.id)
        check('2. the reminder names the bundle joined', s1.moves.length === 1 && s1.moves[0].into === A9.code && s1.moves[0].qty === 5)
        await checkRevised('2. revised sizes: size 2 −5, size 3 +5')
        check('2. the job card totals do not move with a size change', totalsOf(await card()) === totals0)
        check('2. the cutting record is never changed: A5 and A9 still say 25 cut', (await tx.productionBundle.findUniqueOrThrow({ where: { id: A5.id } })).qty === 25 && (await tx.productionBundle.findUniqueOrThrow({ where: { id: A9.id } })).qty === 25)
        const hist = await sizeChangeHistory(tx, { moId: mo.id })
        check('2. history: one change, A5 → A9, joined', hist.length === 1 && hist[0].moves[0].to.code === A9.code && hist[0].moves[0].joined && !hist[0].moves[0].inBundle)

        // ═══ 3. The bundle page and the scan explain cut against now ═══
        const p5 = await bundlePage(tx, A5.id)
        const p9 = await bundlePage(tx, A9.id)
        check('3. A5 page: cut 25 = 20 now + 5 moved to A9', p5.pieces.cut === 25 && p5.pieces.now === 20 && p5.pieces.out.length === 1 && p5.pieces.out[0].code === A9.code && p5.pieces.out[0].qty === 5)
        check('3. A9 page: 30 now = cut 25 + 5 from A5', p9.pieces.cut === 25 && p9.pieces.now === 30 && p9.pieces.in.length === 1 && p9.pieces.in[0].code === A5.code)
        const scan9 = await lookupSticker(tx, A9.code)
        check('3. scanning A9 shows live pieces first: "30 pcs now · cut 25"', scan9?.details[0] === '30 pcs now · cut 25', scan9?.details[0])

        // ═══ 4. Refused, each with its reason ═══
        await refuses('4. no bundle to join', () => changeSizes(tx, mo.id, input([[A1, S2, 2, null]], 'Cut in wrong size'), user.id), 'NO_BUNDLE')
        await refuses('4. joining itself', () => changeSizes(tx, mo.id, input([[A1, S2, 2, A1]], 'Cut in wrong size'), user.id), 'SAME_BUNDLE')
        await refuses('4. joining a bundle of another size', () => changeSizes(tx, mo.id, input([[A1, S3, 2, A6]], 'Cut in wrong size'), user.id), 'WRONG_SIZE')
        await refuses('4. joining a bundle of another fabric lot', () => changeSizes(tx, mo.id, input([[A1, S3, 2, A11]], 'Cut in wrong size'), user.id), 'OTHER_LOT')
        await refuses('4. joining a bundle of another work card', () => changeSizes(tx, mo.id, input([[A1, S2, 2, B2]], 'Cut in wrong size'), user.id), 'NOT_SAME_CARD')
        await refuses('4. joining a bundle already sent on', async () => {
          await sendOn(STI, [{ bundleId: A8.id, qty: 25 }])
          return changeSizes(tx, mo.id, input([[A1, S2, 2, A8]], 'Cut in wrong size'), user.id)
        }, 'NOT_HERE')
        await refuses('4. 26 of a 25-piece bundle', () => changeSizes(tx, mo.id, input([[A1, S2, 26, A6]], 'Cut in wrong size'), user.id), 'NOT_ENOUGH_PIECES')
        await refuses('4. pieces change size once: A9 has 30, but only its own 25 may move', () => changeSizes(tx, mo.id, input([[A9, S2, 26, A6]], 'Cut in wrong size'), user.id), 'NOT_ENOUGH_PIECES')
        await refuses('4. no reason', () => changeSizes(tx, mo.id, sizeChangeSchema.parse({ stepId: STI, lines: [{ bundleId: A1.id, toSizeId: S2.id, qty: 2, intoBundleId: A6.id }] }), user.id), 'NO_REASON')
        await refuses('4. not at stitching', () => changeSizes(tx, mo.id, input([[A1, S2, 2, A6]], 'Cut in wrong size', { stepId: FIN }), user.id), 'NOT_AT_STITCHING')
        await refuses('4. a new bundle without a production manager', () => changeSizes(tx, mo.id, input([[A11, S1, 2, null, true]], 'Cut in wrong size'), user.id), 'NEEDS_APPROVAL')
        await refuses('4. a new bundle while one of that size is here to join', () => changeSizes(tx, mo.id, input([[A1, S2, 2, null, true]], 'Cut in wrong size'), user.id, { mayApprove: true }), 'JOIN_ONE')
        check('4. nothing refused was kept: still one change, A5 20 and A9 30', (await tx.sizeChange.count({ where: { moId: mo.id } })) === 1 && (await held(STI, A5.id)) === 20 && (await held(STI, A9.id)) === 30)

        // ═══ 5. Undo: back where they were, both lines gone ═══
        const s2 = await save([[A2, S2, 4, A6]], 'Buyer asked')
        check('5. A2 → A6: A2 21, A6 29', (await held(STI, A2.id)) === 21 && (await held(STI, A6.id)) === 29)
        await undoSizeChange(tx, s2.eventIds[0], 'Measured again: they were right', user.id)
        expect([[A2, S2, 4, A6]], -1)
        check('5. undone: A2 25, A6 25 again, the row marked undone', (await held(STI, A2.id)) === 25 && (await held(STI, A6.id)) === 25 && !!(await tx.sizeChange.findFirstOrThrow({ where: { eventId: s2.eventIds[0] } })).undoneAt)
        await checkRevised('5. revised sizes back to the one change left')

        // ═══ 6. Several bundles together, one save: each its own change ═══
        const s3 = await save([[A3, S2, 3, A7], [A4, S2, 2, A7]], 'Changed in stitching')
        check('6. two bundles into A7 in one save: two changes, A7 30', s3.eventIds.length === 2 && (await held(STI, A7.id)) === 30 && (await held(STI, A3.id)) === 22 && (await held(STI, A4.id)) === 23)
        await checkRevised('6. revised sizes: size 1 −5, size 2 +5 more')

        // ═══ 7. Sent on: the next stage takes A9's 30 and A5's 20; no more ═══
        const dest = (await destinationsOf(tx, { id: mo.id, steps: await tx.mOStep.findMany({ where: { moId: mo.id } }) }, STI))[0]
        check('7. from stitching A9 may send 30, A5 20, A7 30, A3 22', dest.caps[A9.id] === 30 && dest.caps[A5.id] === 20 && dest.caps[A7.id] === 30 && dest.caps[A3.id] === 22, `A9 ${dest.caps[A9.id]}, A5 ${dest.caps[A5.id]}, A7 ${dest.caps[A7.id]}, A3 ${dest.caps[A3.id]}`)
        await refuses('7. A5 cannot send 21', () => dispatch(tx, mo.id, dispatchSchema.parse({ fromStepId: STI, lines: [{ bundleId: A5.id, qty: 21 }] }), user.id), 'NOT_ENOUGH_PIECES')
        await sendOn(STI, [{ bundleId: A9.id, qty: 30 }, { bundleId: A5.id, qty: 20 }])
        check('7. finishing received A9 30 and A5 20', (await held(FIN, A9.id)) === 30 && (await held(FIN, A5.id)) === 20)
        const destFin = (await destinationsOf(tx, { id: mo.id, steps: await tx.mOStep.findMany({ where: { moId: mo.id } }) }, FIN))[0]
        check('7. into packing (the last stage) A9 may go 30, A5 20', destFin.caps[A9.id] === 30 && destFin.caps[A5.id] === 20, `A9 ${destFin.caps[A9.id]}, A5 ${destFin.caps[A5.id]}`)
        await refuses('7. undo once A9 was sent on', () => undoSizeChange(tx, s1.eventIds[0], 'Too late', user.id), 'SENT_ON')

        // ═══ 8. Sending on from stitching with a size change found after stitching ═══
        await stickersScanned(tx, mo.id)
        const sent = await dispatchWithSizes(
          tx,
          mo.id,
          dispatchSchema.parse({ fromStepId: STI, lines: [{ bundleId: A10.id, qty: 27 }, { bundleId: A1.id, qty: 23 }], sizeChanges: { lines: [{ bundleId: A1.id, toSizeId: S3.id, qty: 2, intoBundleId: A10.id }], reason: 'Changed in stitching' } }),
          user.id,
        )
        expect([[A1, S3, 2, A10]])
        const sentLines = await tx.processTransferLine.findMany({ where: { transferId: sent.transfer.id } })
        check('8. send with a change: A10 goes with 27, A1 with 23', sentLines.length === 2 && sentLines.find((l) => l.bundleId === A10.id)?.dispatchedQty === 27 && sentLines.find((l) => l.bundleId === A1.id)?.dispatchedQty === 23)
        await refuses('8. a send whose change is refused sends nothing', async () => {
          await stickersScanned(tx, mo.id)
          return dispatchWithSizes(tx, mo.id, dispatchSchema.parse({ fromStepId: STI, lines: [{ bundleId: A12.id, qty: 25 }], sizeChanges: { lines: [{ bundleId: A12.id, toSizeId: S1.id, qty: 2, intoBundleId: A11.id }], reason: 'Changed in stitching' } }), user.id)
        }, 'WRONG_SIZE')
        check('8. A12 still at stitching with its 25', (await held(STI, A12.id)) === 25)

        // ═══ 9. Receiving with a change into a bundle on the same card ═══
        const lines9 = await tx.processTransferLine.findMany({ where: { transferId: toStiBlue.id } })
        const lineOf = (b: { id: string }) => lines9.find((l) => l.bundleId === b.id)!
        await refuses('9. joining a bundle on the card that is not received in this save', () =>
          receiveWithSizes(tx, toStiBlue.id, receiveSchema.parse({ lines: [{ lineId: lineOf(B1).id, qty: 10 }], sizeChanges: { lines: [{ bundleId: B1.id, toSizeId: S2.id, qty: 3, intoBundleId: B2.id }], reason: 'Cut in wrong size' } }), user.id), 'NOT_HERE')
        check('9. nothing kept of the refused receive: B1 still on its way, none received', (await held(STI, B1.id, 'WIP')) === 0 && (await tx.processTransferLine.findFirstOrThrow({ where: { transferId: toStiBlue.id, bundleId: B1.id } })).receivedQty === 0)
        await receiveWithSizes(
          tx,
          toStiBlue.id,
          receiveSchema.parse({ lines: [{ lineId: lineOf(B1).id, qty: 10 }, { lineId: lineOf(B2).id, qty: 10 }], sizeChanges: { lines: [{ bundleId: B1.id, toSizeId: S2.id, qty: 3, intoBundleId: B2.id }], reason: 'Cut in wrong size' } }),
          user.id,
        )
        const recv = await tx.processTransferLine.findMany({ where: { transferId: toStiBlue.id } })
        check('9. received 10 + 10 as counted: a size change never changes the count', recv.every((l) => l.receivedQty === 10))
        check('9. after the change: B1 7, B2 13 at stitching', (await held(STI, B1.id)) === 7 && (await held(STI, B2.id)) === 13)

        // ═══ 10. The rare new bundle, by a production manager ═══
        const s4 = await changeSizes(tx, mo.id, input([[A11, S1, 2, null, true]], 'Cut in wrong size'), user.id, { mayApprove: true })
        expect([[A11, S1, 2, null]])
        const nb = await tx.productionBundle.findUniqueOrThrow({ where: { id: s4.bundleIds[0] } })
        check('10. no size 1 bundle of LOT-2 here: a new one is made, with its sticker to print', s4.bundleIds.length === 1 && nb.sizeId === S1.id && nb.qty === 2 && nb.parentId === A11.id && (await held(STI, nb.id)) === 2 && (await held(STI, A11.id)) === 23)

        // ═══ 11. A change saved the old way (12 Nov – 26 Dec 2026, inside its own bundle) still reads and undoes ═══
        const old = await postEvent(tx, {
          moId: mo.id,
          type: 'SIZE_CHANGE',
          stepId: STI,
          reason: 'Old way',
          createdById: user.id,
          moves: [
            { stepId: STI, bundleId: A12.id, bucket: 'WIP', qty: -3, sizeId: S3.id },
            { stepId: STI, bundleId: A12.id, bucket: 'WIP', qty: 3, sizeId: S2.id },
          ],
        })
        await tx.sizeChange.create({ data: { moId: mo.id, moLineId: lineA.id, stepId: STI, eventId: old.id, fromBundleId: A12.id, fromSizeId: S3.id, toSizeId: S2.id, qty: 3, reason: 'Old way', createdById: user.id } })
        const oldHist = (await sizeChangeHistory(tx, { moId: mo.id })).find((h) => h.eventId === old.id)!
        check('11. an old change reads as inside its own bundle', !(await intoBundlesOf(tx, [old.id])).has(old.id) && oldHist.moves[0].inBundle && !oldHist.moves[0].joined && oldHist.moves[0].to.code === A12.code)
        await undoSizeChange(tx, old.id, 'Old way undone', user.id)
        check('11. and is undone as before', (await held(STI, A12.id)) === 25 && !!(await tx.sizeChange.findFirstOrThrow({ where: { eventId: old.id } })).undoneAt)

        // ═══ 12. Packed by the bundle's size: A9's 30 go into finished goods as size 3 ═══
        await sendOn(FIN, [{ bundleId: A9.id, qty: 30 }, { bundleId: A5.id, qty: 20 }])
        const before3 = (await balanceOf(tx, { itemId: fgA.id, warehouseId: store.id, sizeId: S3.id })).qty
        await createFgReceipt(tx, fgSchema.parse({ warehouseId: store.id, moId: mo.id, lines: [{ itemId: fgA.id, sizeId: S3.id, qty: 30 }, { itemId: fgA.id, sizeId: S2.id, qty: 20 }] }), user.id)
        check('12. 30 of size 3 and 20 of size 2 packed', (await balanceOf(tx, { itemId: fgA.id, warehouseId: store.id, sizeId: S3.id })).qty === before3 + 30 && (await held(PKG, A9.id, 'PACKED')) === 30 && (await held(PKG, A5.id, 'PACKED')) === 20)

        // ═══ Ledger: each bundle holds what was cut, plus what joined it, less what left it ═══
        const sums = await tx.wipEntry.groupBy({ by: ['bundleId'], where: { moId: mo.id }, _sum: { qty: true } })
        const moved = new Map<string, number>()
        for (const c of await tx.sizeChange.findMany({ where: { moId: mo.id, undoneAt: null }, select: { eventId: true, fromBundleId: true, toBundleId: true, qty: true } })) {
          const into = (await intoBundlesOf(tx, [c.eventId])).get(c.eventId)?.id ?? c.toBundleId
          if (!into) continue
          moved.set(c.fromBundleId, (moved.get(c.fromBundleId) ?? 0) - c.qty)
          if (!c.toBundleId) moved.set(into, (moved.get(into) ?? 0) + c.qty)
        }
        const all = await tx.productionBundle.findMany({ where: { moId: mo.id }, select: { id: true, code: true, qty: true } })
        const wrong = sums.filter((r) => (r._sum.qty ?? 0) !== (all.find((b) => b.id === r.bundleId)!.qty + (moved.get(r.bundleId) ?? 0)))
        check('ledger: every bundle holds cut + joined − left', wrong.length === 0, wrong.map((r) => `${all.find((b) => b.id === r.bundleId)?.code} ${r._sum.qty}`).join(', '))
        const total = sums.reduce((s, r) => s + (r._sum.qty ?? 0), 0)
        check('ledger: the order still holds every piece cut (320)', total === 320, String(total))
        const bySize = await tx.wipEntry.groupBy({ by: ['stepId', 'vendorId', 'bucket', 'bundleId', 'reworkStepId', 'sizeId'], where: { moId: mo.id }, _sum: { qty: true } })
        check('ledger: no size of any bundle at any place is below nothing', bySize.every((r) => (r._sum.qty ?? 0) >= 0))
        const twoSizes = await tx.wipEntry.groupBy({ by: ['bundleId', 'sizeId'], where: { moId: mo.id, sizeId: { not: null } }, _sum: { qty: true } })
        const sizesOf = new Map<string, number>()
        for (const r of twoSizes) if ((r._sum.qty ?? 0) !== 0) sizesOf.set(r.bundleId, (sizesOf.get(r.bundleId) ?? 0) + 1)
        check('ledger: no bundle holds two sizes', [...sizesOf.values()].every((k) => k === 1))
        check('the order and the sales order keep their planned sizes', (await moSizes()) === moSizes0 && (await soSizes()) === soSizes0)

        throw ROLLBACK
      },
      { timeout: 900_000, maxWait: 30_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  const seriesAfter = JSON.stringify(await prisma.numberSeries.findMany({ select: { docType: true, lastNumber: true }, orderBy: { docType: 'asc' } }))
  check('nothing kept: no number series touched', seriesAfter === seriesBefore)
  check(
    'nothing kept: the test order and items are gone',
    (await prisma.salesOrder.count({ where: { soNumber: `ZZ-SO-${stamp}` } })) === 0 && (await prisma.item.count({ where: { code: { startsWith: `ZZ-FG-${stamp}` } } })) === 0,
  )
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
