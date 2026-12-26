/**
 * Wash lots and bundle splits (docs/16 R24–R26, §4.0, Phase 5). On a database
 * on this machine only, in one transaction that is rolled back: an order cut
 * into three bundles (two of size A, one of size B), stitched, washed on our
 * floor and then at an outside unit. From apps/api:
 *
 *   npx tsx ../../tools/check-wash-lots.ts
 *
 * Checks: a lot is started only at a step whose process works in lots, with
 * one order's bundles in hand there, none in another open lot (E22); closed
 * bundle by bundle under their own codes (the owner's 12 Dec decision), every
 * piece accounted for, a shade-off rejected with its reason and payer (E24);
 * undone and cancelled; S4 as the mixed case: re-bundled size by size into new
 * bundles made out of the lot, every size and colour netting to nothing,
 * refused when more comes out than went in (E23) or a size changes; the
 * lineage from a new bundle back through the lot to the bundles it came from;
 * a lot at a wash unit closed through the unit's return; a bundle split by a
 * manager only (E21); a garment from a bundle spanning two rolls traced to
 * both, with their plies (E34); the wash lot's sticker and story.
 */
import { prisma } from '../packages/database/src/index'
import { createOperationSchema } from '../apps/api/src/schemas/master.schemas'
import { createSalesOrderSchema, prepareOrder } from '../apps/api/src/routes/sales.routes'
import { createMo, createMoSchema, releaseMo } from '../apps/api/src/routes/production.routes'
import { applyRouting } from '../apps/api/src/services/route.service'
import { createCutting, cuttingSchema } from '../apps/api/src/services/cutting.service'
import { dispatchSchema, receive, receiveSchema, recordWork, workSchema } from '../apps/api/src/services/floor.service'
// Stickers scanned before each send, as on the floor (Step 1): this check is not about stickers.
import { dispatchScanned as dispatch } from './testStickers'
import { postEvent } from '../apps/api/src/services/wip.service'
import { lineage, writeLinks } from '../apps/api/src/services/sticker/traceLinks.service'
import { findSticker } from '../apps/api/src/services/sticker/lookup'
import { washLotStory } from '../apps/api/src/services/sticker/stories'
import { bundleStageSums } from '../apps/api/src/services/sticker/stageSum'
import { floorDifferences } from '../apps/api/src/reports/definitions/floor-differences'
import { floorPerformance } from '../apps/api/src/reports/definitions/floor-performance'
import { liveWipMap } from '../apps/api/src/reports/definitions/live-wip-map'
import { balancesOf } from '../apps/api/src/services/wip.service'
import { stageTimes } from '../apps/api/src/reports/definitions/floor-shared'
import { updateOperationSchema } from '../apps/api/src/schemas/master.schemas'
import {
  cancelWashLot,
  closeSchema,
  closeWashLot,
  markWashed,
  splitBundle,
  splitSchema,
  startSchema,
  startWashLot,
  undoClose,
  undoSplit,
} from '../apps/api/src/services/sticker/washLot.service'
import { approvedBom } from './testBom'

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
async function refusal(fn: () => Promise<unknown>): Promise<{ code: string | null; message: string }> {
  try {
    await fn()
    return { code: null, message: '' }
  } catch (e) {
    const err = e as { code?: string; message?: string; issues?: Array<{ message: string }> }
    return { code: err.code ?? (err.issues ? 'ZOD' : 'ERROR'), message: err.issues?.[0]?.message ?? err.message ?? String(e) }
  }
}

async function main() {
  if (!local) {
    console.log('SKIP  it writes (and rolls back), so it runs only against a database on this machine')
    return
  }
  const stamp = Date.now().toString(36).toUpperCase()
  // A style of the brand the order is made under (one order carries one brand): our own LD Cotton Mills brands, the first
  // by name as the brand below, oldest first so the pick does not hang on row order.
  const style = await prisma.style.findFirstOrThrow({
    where: { sizeGroup: { sizes: { some: {} } }, OR: [{ brandId: null }, { brand: { is: { isActive: true, type: 'LD_COTTON_MILLS', NOT: { name: { contains: 'vhagar', mode: 'insensitive' } } } } }] },
    orderBy: [{ brand: { name: 'asc' } }, { createdAt: 'asc' }],
    include: { sizeGroup: { include: { sizes: true } } },
  })
  const sizes = [...style.sizeGroup!.sizes].sort((a, b) => a.sequence - b.sequence)
  if (sizes.length < 2) throw new Error('This check needs a style with two sizes.')
  const [SA, SB] = sizes
  const fgTemplate = await prisma.item.findFirstOrThrow({ where: { type: 'FINISHED_GOOD', isActive: true } })
  // A database whose finished goods carry no GST rate (a copy of live): the test item takes one of its rates.
  const anyRate = fgTemplate.taxRateId ? null : await prisma.taxRate.findFirst({ orderBy: { rate: 'desc' }, select: { id: true } })
  const fabric = await prisma.item.findFirstOrThrow({ where: { isActive: true, type: 'RAW_MATERIAL' } })
  const cust = await prisma.customer.findFirstOrThrow({ where: { isActive: true, isBlacklisted: false, NOT: { name: { contains: 'vhagar', mode: 'insensitive' } }, OR: [{ shippingStateCode: { not: null } }, { billingStateCode: { not: null } }] } })
  const brand = await prisma.brand.findFirst({ where: { isActive: true, type: 'LD_COTTON_MILLS', NOT: { name: { contains: 'vhagar', mode: 'insensitive' } } }, orderBy: { name: 'asc' } })
  const company = await prisma.company.findFirstOrThrow({ select: { id: true } })
  const store = await prisma.warehouse.findFirstOrThrow({ where: { isActive: true, departmentId: null } })
  const user = await prisma.user.findFirstOrThrow({ where: { status: 'ACTIVE' } })
  const unit = await prisma.supplier.findFirstOrThrow({ where: { isActive: true, NOT: { name: { contains: 'vhagar', mode: 'insensitive' } } } })
  const cutOp = await prisma.operation.findFirstOrThrow({ where: { kind: 'CUTTING', isActive: true } })
  const sewOp = await prisma.operation.findFirstOrThrow({ where: { kind: 'STITCHING', isActive: true } })
  const washDept = await prisma.department.findFirstOrThrow({ where: { isActive: true, id: { notIn: [sewOp.departmentId, cutOp.departmentId] } }, orderBy: { name: 'asc' } })
  const otherBundle = await prisma.productionBundle.findFirst({ select: { id: true, code: true, moId: true } })
  const manager = { userId: user.id, mayApprove: true }
  const staff = { userId: user.id, mayApprove: false }

  try {
    await prisma.$transaction(
      async (tx) => {
        const refused = async (fn: () => Promise<unknown>) => {
          await tx.$executeRawUnsafe('SAVEPOINT refusal')
          const r = await refusal(fn)
          await tx.$executeRawUnsafe(r.code ? 'ROLLBACK TO SAVEPOINT refusal' : 'RELEASE SAVEPOINT refusal')
          return r
        }
        const rShade = await tx.lossReason.create({ data: { name: `ZZ Shade variation ${stamp}`, appliesTo: 'PIECES', paidBy: 'SUPPLIER' } })
        const rMissing = await tx.lossReason.create({ data: { name: `ZZ Missing ${stamp}`, appliesTo: 'PIECES', paidBy: 'VENDOR' } })
        await tx.operation.updateMany({ where: { id: { in: [cutOp.id, sewOp.id] } }, data: { captureFields: [], worksInLots: false, normalTurnaroundDays: null } })
        const washing = await tx.operation.create({
          data: createOperationSchema.parse({ departmentId: washDept.id, code: `ZZL${stamp}`.slice(0, 20), name: `ZZ Lot washing ${stamp}`, smv: 0, jobWorkRate: 0, kind: 'FINISHING', worksInLots: true }) as never,
        })
        const brandId = brand?.id ?? (await tx.brand.create({ data: { companyId: company.id, name: `ZZ Lots ${stamp}`, code: `ZZ${stamp.slice(-4)}`, docPrefix: `ZZ${stamp.slice(-2)}`, type: 'LD_COTTON_MILLS' } })).id
        const color = `ZZ Lots ${stamp}`
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: color } } })
        await approvedBom(tx, style.id, color)
        const fg = await tx.item.create({
          data: { code: `ZZ-FGL-${stamp}`, name: 'Lots test shirt', type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 250, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId ?? anyRate?.id ?? null },
        })
        const plan = [{ sizeId: SA.id, qty: 22 }, { sizeId: SB.id, qty: 10 }]
        const { header, lines } = await prepareOrder(tx, createSalesOrderSchema.parse({ customerId: cust.id, brandId, lines: [{ itemId: fg.id, color, totalQty: 32, unitPrice: 300, sizes: plan }] }))
        const so = await tx.salesOrder.create({ data: { ...header, soNumber: `ZZ-SOL-${stamp}`, status: 'CONFIRMED', createdById: user.id, lines: { create: lines } }, include: { lines: true } })
        const routing = await tx.routing.create({
          data: {
            code: `ZZ-RTL-${stamp}`,
            name: `ZZ-RTL-${stamp}`,
            styleId: style.id,
            steps: {
              create: [
                { sequence: 1, operationId: cutOp.id, departmentId: cutOp.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false },
                { sequence: 2, operationId: sewOp.id, departmentId: sewOp.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false },
                { sequence: 3, operationId: washing.id, departmentId: washDept.id, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false },
                { sequence: 4, operationId: washing.id, departmentId: washDept.id, execution: 'OUTSOURCED', skip: 'WITH_APPROVAL', isQcStep: false },
              ],
            },
          },
        })
        const draft = await createMo(tx, createMoSchema.parse({ soId: so.id, lines: [{ soLineId: so.lines[0].id, sizes: plan }] }), user.id)
        await applyRouting(tx, draft.id, routing.id)
        const mo = await releaseMo(tx, draft.id)
        const [cut, sew, wash, unitWash] = await tx.mOStep.findMany({ where: { moId: mo.id }, orderBy: { sequence: 'asc' } })
        await tx.materialRequisition.create({
          data: { mrNumber: `ZZ-MRL-${stamp}`, moId: mo.id, departmentId: cutOp.departmentId, status: 'APPROVED', lines: { create: [{ itemId: fabric.id, requestedQty: 50, issuedQty: 50, warehouseId: store.id }] } },
        })
        const lay = await createCutting(tx, mo.id, cuttingSchema.parse({ fabricItemId: fabric.id, fabricUsed: 16, sizes: plan, bundleSize: 11 }), user.id)
        const all = await tx.productionBundle.findMany({ where: { cuttingOrderId: lay.id }, orderBy: { bundleNo: 'asc' } })
        const B1 = all.find((b) => b.sizeId === SA.id && b.qty === 11)!
        const B2 = all.filter((b) => b.sizeId === SA.id)[1]
        const B3 = all.find((b) => b.sizeId === SB.id)!
        check('the lay makes 11 + 11 of size A and 10 of size B', all.length === 3 && !!B1 && B2?.qty === 11 && B3?.qty === 10, all.map((b) => [b.code, b.qty]))
        const move = async (ids: string[], from: string, to: string, extra: object = {}) => {
          const out = await dispatch(tx, mo.id, dispatchSchema.parse({ fromStepId: from, toStepId: to, lines: all.filter((b) => ids.includes(b.id)).map((b) => ({ bundleId: b.id, qty: b.qty })), ...extra }), user.id)
          const t = await tx.processTransfer.findUniqueOrThrow({ where: { id: out.transfer.id }, include: { lines: true } })
          if (t.status === 'DISPATCHED' && !t.vendorId) await receive(tx, t.id, receiveSchema.parse({ lines: t.lines.map((l) => ({ lineId: l.id, qty: l.dispatchedQty })) }), user.id)
        }
        const held = async (bundleId: string, stepId: string, bucket: 'WIP' | 'DONE' | 'REJECTED' | 'SHORT' | 'DAMAGED', vendor = false) =>
          (await tx.wipEntry.aggregate({ where: { bundleId, stepId, bucket, vendorId: vendor ? { not: null } : null }, _sum: { qty: true } }))._sum.qty ?? 0
        const ids3 = [B1.id, B2.id, B3.id]
        await move(ids3, cut.id, sew.id)
        await recordWork(tx, mo.id, sew.id, workSchema.parse({ lines: all.map((b) => ({ bundleId: b.id, done: b.qty })) }), user.id)

        // ── Start: only at a step that works in lots, with one order's bundles in hand there ──
        const notLot = await refused(() => startWashLot(tx, mo.id, startSchema.parse({ stepId: sew.id, bundleIds: [B1.id] }), user.id))
        check('a lot is started only at a step whose process works in lots, saying how to switch it on', notLot.code === 'NOT_A_LOT_STEP' && /Masters → Processes/.test(notLot.message), notLot)
        const notHere = await refused(() => startWashLot(tx, mo.id, startSchema.parse({ stepId: wash.id, bundleIds: [B1.id] }), user.id))
        check('a bundle not yet at the washing step is refused, saying where it is', notHere.code === 'NOT_HERE' && notHere.message.startsWith(`${B1.code} is done at`), notHere)
        await move(ids3, sew.id, wash.id)
        if (otherBundle && otherBundle.moId !== mo.id) {
          const two = await refused(() => startWashLot(tx, mo.id, startSchema.parse({ stepId: wash.id, bundleIds: [B1.id, otherBundle.id] }), user.id))
          check('E22: a lot with bundles of two orders is refused', two.code === 'OTHER_ORDER' && two.message.includes(otherBundle.code), two)
        }
        const l1 = (await startWashLot(tx, mo.id, startSchema.parse({ stepId: wash.id, bundleIds: ids3, recipe: 'Enzyme 40°' }), user.id)).lot
        const in1 = await tx.traceLink.findMany({ where: { childKind: 'WASH_LOT', childCode: l1.code } })
        check('a lot is started: its code from the WL series, a link from each bundle with its pieces, nothing moved', /^WL-/.test(l1.code) && in1.length === 3 && in1.reduce((s, x) => s + Number(x.qty), 0) === 32 && (await held(B1.id, wash.id, 'WIP')) === 11, [l1.code, in1.length])
        const twice = await refused(() => startWashLot(tx, mo.id, startSchema.parse({ stepId: wash.id, bundleIds: [B1.id] }), user.id))
        check('a bundle already in an open lot is refused, naming it', twice.code === 'IN_ANOTHER_LOT' && twice.message.includes(l1.code), twice)
        await markWashed(tx, l1.id)
        check('the lot is marked washed', (await tx.washLot.findUniqueOrThrow({ where: { id: l1.id } })).status === 'WASHED')

        // ── Close, bundle by bundle (§4.0): every piece accounted for ──
        const closeBy = (lines: object[]) => closeSchema.parse({ lines })
        const less = await refused(() => closeWashLot(tx, l1.id, closeBy([{ bundleId: B1.id, out: 11 }, { bundleId: B2.id, out: 10 }, { bundleId: B3.id, out: 10 }]), user.id))
        check('a close that leaves a piece unaccounted for is refused, naming the bundle', less.code === 'NOT_ACCOUNTED' && less.message.startsWith(`${B2.code}: 11 pieces in the wash, but 10 accounted for`), less)
        const more = await refused(() => closeWashLot(tx, l1.id, closeBy([{ bundleId: B1.id, out: 12 }, { bundleId: B2.id, out: 11 }, { bundleId: B3.id, out: 10 }]), user.id))
        check('more out of a bundle than went in is refused', more.code === 'MORE_THAN_IN', more)
        const noWhy = await refused(() => closeWashLot(tx, l1.id, closeBy([{ bundleId: B1.id, out: 11 }, { bundleId: B2.id, out: 10, rejected: 1 }, { bundleId: B3.id, out: 10 }]), user.id))
        check('a shade-off with no reason is refused (reasons in the master)', noWhy.code === 'NO_LOSS_REASON', noWhy)
        const c1 = await closeWashLot(
          tx,
          l1.id,
          closeBy([
            { bundleId: B1.id, out: 11 },
            { bundleId: B2.id, out: 10, rejected: 1, rejectedReasonId: rShade.id },
            { bundleId: B3.id, out: 9, short: 1, shortReasonId: rMissing.id },
          ]),
          user.id,
        )
        const ev1 = await tx.wipEvent.findFirstOrThrow({ where: { washLotId: l1.id, type: 'PROCESS' }, include: { entries: true } })
        check('closed bundle by bundle: one Record work naming the lot, no new bundles', c1.lot.status === 'CLOSED' && !c1.made.length && !!ev1, c1.made)
        check('each bundle keeps its own code: B1 11 done, B2 10 done, B3 9 done', (await held(B1.id, wash.id, 'DONE')) === 11 && (await held(B2.id, wash.id, 'DONE')) === 10 && (await held(B3.id, wash.id, 'DONE')) === 9)
        const shadeRow = ev1.entries.find((e) => e.bucket === 'REJECTED' && e.bundleId === B2.id)
        check('E24: the shade-off is rejected on its own bundle with "Shade variation", paid by the supplier', shadeRow?.qty === 1 && shadeRow.lossReasonId === rShade.id && (await tx.lossReason.findUniqueOrThrow({ where: { id: rShade.id } })).paidBy === 'SUPPLIER', shadeRow)
        check('the short is short at the step on B3, with its reason', (await held(B3.id, wash.id, 'SHORT')) === 1)

        // ── Undo the close; cancel the lot ──
        await undoClose(tx, l1.id, 'Counted out on the wrong lot', user.id)
        check('the close undone: pieces back in hand, the lot washed again', (await tx.washLot.findUniqueOrThrow({ where: { id: l1.id } })).status === 'WASHED' && (await held(B2.id, wash.id, 'WIP')) === 11 && (await held(B3.id, wash.id, 'SHORT')) === 0)
        await cancelWashLot(tx, l1.id, 'Started by mistake')
        check('the lot cancelled: its links undone, its bundles free', (await tx.traceLink.count({ where: { childCode: l1.code, reversedAt: null } })) === 0)

        // ── S4, the mixed case: re-bundled size by size into new bundles made out of the lot ──
        const l2 = (await startWashLot(tx, mo.id, startSchema.parse({ stepId: wash.id, bundleIds: ids3 }), user.id)).lot
        const mixed = (sz: object[]) => closeSchema.parse({ mixed: { reason: 'The washer emptied both nets into one load', sizes: sz } })
        const line = B1.moLineId
        const e23 = await refused(() => closeWashLot(tx, l2.id, mixed([{ moLineId: line, sizeId: SA.id, out: 23 }, { moLineId: line, sizeId: SB.id, out: 10 }]), user.id))
        check('E23: more out of a size than went in is refused', e23.code === 'MORE_THAN_IN' && e23.message.includes(`Size ${SA.code}: 22 pieces went into the wash, but 23`), e23)
        const newSize = sizes[2] ?? null
        if (newSize) {
          const changed = await refused(() => closeWashLot(tx, l2.id, mixed([{ moLineId: line, sizeId: SA.id, out: 22 }, { moLineId: line, sizeId: newSize.id, out: 10 }]), user.id))
          check('a size not in the lot is refused: sizes do not change in a wash', changed.code === 'SIZE_NOT_IN_LOT', changed)
        }
        const c2 = await closeWashLot(
          tx,
          l2.id,
          mixed([
            { moLineId: line, sizeId: SA.id, out: 21, rejected: 1, rejectedReasonId: rShade.id },
            { moLineId: line, sizeId: SB.id, out: 10 },
          ]),
          user.id,
        )
        const made = await tx.productionBundle.findMany({ where: { washLotId: l2.id }, orderBy: { bundleNo: 'asc' } })
        const madeA = made.filter((b) => b.sizeId === SA.id)
        const madeB = made.filter((b) => b.sizeId === SB.id)
        check(
          'S4: re-bundled into new bundles made out of the lot, numbered on: size A 11 + 10 (the order’s bundle size), size B 10',
          c2.made.length === 3 && madeA.map((b) => b.qty).join() === '11,10' && madeB.map((b) => b.qty).join() === '10' && made.every((b) => b.bundleNo > B3.bundleNo),
          made.map((b) => [b.code, b.qty]),
        )
        const rg = await tx.wipEvent.findFirstOrThrow({ where: { washLotId: l2.id, type: 'REGROUP' }, include: { entries: true } })
        const net = new Map<string, number>()
        for (const e of rg.entries) net.set(`${e.stepId}|${e.bucket}|${e.sizeId}`, (net.get(`${e.stepId}|${e.bucket}|${e.sizeId}`) ?? 0) + e.qty)
        check('S4: the re-bundling nets to nothing size by size, at the wash place', [...net.values()].every((q) => q === 0) && rg.entries.some((e) => e.bundleId === B1.id && e.qty === -11), [...net.entries()])
        check('S4: the old bundles hold nothing in the wash now', (await held(B1.id, wash.id, 'WIP')) + (await held(B2.id, wash.id, 'WIP')) + (await held(B3.id, wash.id, 'WIP')) === 0)
        check('S4: size A — 21 done and 1 rejected (shade), the reject on the last new bundle of the size', (await held(madeA[0].id, wash.id, 'DONE')) === 11 && (await held(madeA[1].id, wash.id, 'DONE')) === 10 && (await held(madeA[1].id, wash.id, 'REJECTED')) === 1)
        const out2 = await tx.traceLink.findMany({ where: { parentKind: 'WASH_LOT', parentCode: l2.code, reversedAt: null } })
        check('S4: a link from the lot to each new bundle, with the pieces put in it', out2.length === 3 && out2.reduce((s, x) => s + Number(x.qty), 0) === 32, out2.map((x) => [x.childCode, Number(x.qty)]))
        const up = await lineage(tx, { kind: 'BUNDLE', code: madeA[0].code }, 'up', 12)
        const upCodes = up.map((s) => s.parentCode)
        check('S6 (wash part): a new bundle traces up through the lot to the bundles that went in, and their lay', upCodes.includes(l2.code) && upCodes.includes(B1.code) && upCodes.includes(B2.code) && upCodes.includes(lay.cutOrderNumber), upCodes)
        const sums = await bundleStageSums(tx, mo.id)
        const sA = sums.get(madeA[1].id)?.find((x) => x.stepId === wash.id)
        check('R32 for a new bundle: received 11 at the wash = 10 done + 1 rejected', sA?.received === 11 && sA.done === 10 && sA.rejected === 1, sA)
        const sB1 = sums.get(B1.id)?.find((x) => x.stepId === wash.id)
        check('…and the bundle that gave its pieces is not counted as having them', (sB1?.received ?? 0) === 0, sB1)

        // S10 (Phase 6): the shade-off at the wash in the difference log; stage yield and the WIP map against the ledger.
        const diffs = (await floorDifferences.run({ tx, params: { q: mo.moNumber }, rowCap: 500 } as never)).rows as Array<Record<string, unknown>>
        const shade = diffs.find((d) => d.difference === 'Rejected in the wash')
        check('S10 the difference log has the shade-off at the wash: "Shade variation", the supplier paying, waiting a decision', !!shade && shade.qty === 1 && shade.reason === rShade.name && shade.paidBy === 'The supplier' && String(shade.status).startsWith('Waiting'), shade)
        const yieldRows = (await floorPerformance.run({ tx, params: { q: mo.moNumber, which: 'all' }, rowCap: 500 } as never)).rows as Array<Record<string, unknown>>
        const balances = await balancesOf(tx, mo.id)
        const at = (stepId: string, bucket: string, vendor: boolean) => balances.filter((b) => b.stepId === stepId && b.bucket === bucket && !!b.vendorId === vendor).reduce((s, b) => s + b.qty, 0)
        const washRow = yieldRows.find((r) => r.stage === wash.name)
        check(
          'S10 stage yield at the wash agrees with the balances: in hand, done to send on, short',
          !!washRow && washRow.inHand === at(wash.id, 'WIP', false) && washRow.waiting === at(wash.id, 'DONE', false) && washRow.short === at(wash.id, 'SHORT', false) && washRow.received === 32,
          [washRow, at(wash.id, 'DONE', false)],
        )
        const map = (await liveWipMap.run({ tx, params: { q: mo.moNumber }, rowCap: 500 } as never)).rows as Array<Record<string, unknown>>
        // Turnaround (owner, 24 Dec 2026, decision 8): on our floor, against the due date on its own card — filled from the
        // process's normal days in the Send window — and with none, never late, only its days.
        const timesAt = async (stepId: string) => (await stageTimes(tx, { from: new Date(0), to: new Date(), q: mo.moNumber, cap: 1000 })).filter((t) => t.stepId === stepId)
        const setTurnaround = (days: number | null) => tx.operation.update({ where: { id: washing.id }, data: updateOperationSchema.parse({ normalTurnaroundDays: days }) as never })
        const cardDue = (d: Date | null) => tx.processTransfer.updateMany({ where: { moId: mo.id, toStepId: wash.id }, data: { expectedBackOn: d } })
        const none = (await timesAt(wash.id)).find((t) => t.bundleId === B1.id)
        check('Turnaround: sent with no due date, a bundle at the wash is never late, its days shown', none?.status === 'NO_DUE' && none.dueFrom === null && none.workDays != null, none)
        await setTurnaround(0)
        const zero = (await timesAt(wash.id)).find((t) => t.bundleId === B1.id)
        check('…the process’s normal days changed afterwards change nothing (they only fill the Send window)', zero?.status === 'NO_DUE', zero)
        await cardDue(new Date(Date.now() - 86_400_000))
        const pastDue = (await timesAt(wash.id)).find((t) => t.bundleId === B1.id)
        check('…its card due yesterday: late, by its card', pastDue?.status === 'OPEN_LATE' && pastDue.dueFrom === 'SEND', pastDue)
        await cardDue(new Date(Date.now() + 5 * 86_400_000))
        const five = (await timesAt(wash.id)).find((t) => t.bundleId === B1.id)
        check('…due in 5 days: not late yet', five?.status === 'OPEN' && five.dueFrom === 'SEND', five)
        await cardDue(null)
        await setTurnaround(null)
        const badTurnaround = updateOperationSchema.safeParse({ normalTurnaroundDays: 1.5 })
        check('Process Master takes whole days only', !badTurnaround.success)

        check('S10 the live WIP map lists the new bundles where they are, with the ledger’s pieces', map.filter((r) => r.kind === 'BUNDLE').reduce((s, r) => s + Number(r.qty), 0) === balances.filter((b) => !['SCRAPPED', 'PACKED', 'PACKED_B'].includes(b.bucket)).reduce((s, b) => s + b.qty, 0) && map.some((r) => r.sticker === madeA[0].code), map.length)

        // The ledger's own rule for a re-bundling (§4.2).
        const sizeSwap = await refused(() =>
          postEvent(tx, {
            moId: mo.id,
            type: 'REGROUP',
            stepId: wash.id,
            washLotId: l2.id,
            createdById: user.id,
            moves: [
              { stepId: wash.id, bundleId: madeB[0].id, bucket: 'DONE', qty: -1, sizeId: SB.id },
              { stepId: wash.id, bundleId: madeA[0].id, bucket: 'DONE', qty: 1, sizeId: SA.id },
            ],
          }),
        )
        check('the ledger refuses a re-bundling that would take pieces from a bundle not in the lot', sizeSwap.code === 'UNBALANCED', sizeSwap)
        const noLot = await refused(() => postEvent(tx, { moId: mo.id, type: 'REGROUP', stepId: wash.id, createdById: user.id, moves: [{ stepId: wash.id, bundleId: B1.id, bucket: 'DONE', qty: 0 }] }))
        check('…and one that names no lot', noLot.code === 'UNBALANCED' || noLot.code === 'NOTHING_TO_RECORD', noLot)

        // ── Undo the mixed close: the new bundles stay on file, empty ──
        await undoClose(tx, l2.id, 'Re-bundled by mistake', user.id)
        check(
          'the mixed close undone: pieces back in the old bundles, the new ones empty, their links undone',
          (await held(B1.id, wash.id, 'WIP')) === 11 && (await held(madeA[0].id, wash.id, 'WIP')) === 0 && (await tx.traceLink.count({ where: { parentCode: l2.code, reversedAt: null } })) === 0,
        )
        await closeWashLot(tx, l2.id, closeBy([{ bundleId: B1.id, out: 11 }, { bundleId: B2.id, out: 11 }, { bundleId: B3.id, out: 10 }]), user.id)

        // ── A lot at a wash unit: closed through the unit's return ──
        // A unit is marked a job worker (Masters → Suppliers) before bundles go to it (Job Work Out, on main).
        await tx.supplier.update({ where: { id: unit.id }, data: { isJobWorker: true } })
        // Sent two days ago, due yesterday (a due date is never before the sent date, Step 2): anything back from the unit
        // today is late against its job work order.
        await move(ids3, wash.id, unitWash.id, { vendorId: unit.id, rate: 4, dispatchDate: new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10), expectedBy: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10) })
        const l3 = (await startWashLot(tx, mo.id, startSchema.parse({ stepId: unitWash.id, bundleIds: ids3 }), user.id)).lot
        check('a lot at a wash unit names the unit', l3.vendorId === unit.id)
        await closeWashLot(
          tx,
          l3.id,
          closeSchema.parse({ lines: [{ bundleId: B1.id, out: 11 }, { bundleId: B2.id, out: 10, short: 1, shortReasonId: rMissing.id }, { bundleId: B3.id, out: 10 }], theirChallanNo: 'WU-77' }),
          user.id,
        )
        const vr = await tx.wipEvent.findFirstOrThrow({ where: { washLotId: l3.id, type: 'VENDOR_RETURN' }, include: { entries: true } })
        check(
          'closed through the unit’s return, naming the lot; a piece lost there is damaged at the unit, with its reason',
          vr.theirChallanNo === 'WU-77' && vr.entries.some((e) => e.bundleId === B2.id && e.bucket === 'DAMAGED' && e.qty === 1 && e.lossReasonId === rMissing.id) && (await held(B1.id, unitWash.id, 'DONE')) === 11,
          vr.entries.map((e) => [e.bucket, e.qty]),
        )
        const atUnit = (await timesAt(unitWash.id)).find((t) => t.bundleId === B1.id)
        check('Turnaround: at an outside unit, late against the due date on its own challan (decision 8, G12)', atUnit?.status === 'LATE' && atUnit.dueFrom === 'SEND' && atUnit.unit === unit.name, atUnit)
        // With no due date on its challan, its order's is used; with neither, it is never late.
        await tx.processTransfer.updateMany({ where: { moId: mo.id, toStepId: unitWash.id }, data: { expectedBackOn: null } })
        const byOrder = (await timesAt(unitWash.id)).find((t) => t.bundleId === B1.id)
        check('…none on its challan: late against its job work order’s', byOrder?.status === 'LATE' && byOrder.dueFrom === 'ORDER', byOrder)
        await tx.jobWorkOrder.updateMany({ where: { moId: mo.id, stepId: unitWash.id }, data: { expectedBy: null } })
        const noDue = (await timesAt(unitWash.id)).find((t) => t.bundleId === B1.id)
        check('…and with no due date on either, it says so and is never late', noDue?.status === 'NO_DUE' && noDue.dueFrom === null, noDue)

        // ── Bundle split (R24, E21) ──
        const split = (qty: number) => splitSchema.parse({ stepId: unitWash.id, bucket: 'DONE', qty, reason: 'Four go ahead for the sample' })
        const notMgr = await refused(() => splitBundle(tx, B1.id, split(4), staff))
        check('E21: splitting a bundle needs a production manager', notMgr.code === 'NEEDS_APPROVAL', notMgr)
        const whole = await refused(() => splitBundle(tx, B1.id, split(11), manager))
        check('…all of it is not a split', whole.code === 'WHOLE_BUNDLE' || whole.code === 'NOT_ENOUGH_PIECES', whole)
        const sp = await splitBundle(tx, B1.id, split(4), manager)
        const child = await tx.productionBundle.findUniqueOrThrow({ where: { id: sp.bundle!.id } })
        check(
          'E21: 4 go ahead as a new bundle numbered on, made from B1, where they lay',
          child.parentId === B1.id && child.qty === 4 && child.splitAtStepId === unitWash.id && (await held(B1.id, unitWash.id, 'DONE')) === 7 && (await held(child.id, unitWash.id, 'DONE')) === 4,
          child,
        )
        check('…with a link carrying the 4 pieces', (await tx.traceLink.count({ where: { parentCode: B1.code, childCode: child.code, eventType: 'BUNDLE_SPLIT', eventId: child.id, qty: 4, reversedAt: null } })) === 1)
        await undoSplit(tx, sp.eventId!, 'Not needed after all', user.id)
        check('a split undone: the pieces back in B1, the link undone', (await held(B1.id, unitWash.id, 'DONE')) === 11 && (await tx.traceLink.count({ where: { childCode: child.code, reversedAt: null } })) === 0)

        // ── E34: a garment from a bundle that spans two rolls traces to both, with their plies ──
        const rollA = `ZZPKA${stamp}`, rollB = `ZZPKB${stamp}`, tag = `ZZG${stamp}`
        await writeLinks(tx, [
          { parentKind: 'PACKAGE', parentCode: rollA, childKind: 'BUNDLE', childCode: B3.code, qty: 6, uom: 'ply', eventType: 'PLY', eventId: `zz-${stamp}-a` },
          { parentKind: 'PACKAGE', parentCode: rollB, childKind: 'BUNDLE', childCode: B3.code, qty: 4, uom: 'ply', eventType: 'PLY', eventId: `zz-${stamp}-b` },
          { parentKind: 'BUNDLE', parentCode: B3.code, childKind: 'GARMENT', childCode: tag, qty: 1, uom: 'pcs', eventType: 'TAG', eventId: `zz-${stamp}-g` },
        ])
        const g = await lineage(tx, { kind: 'GARMENT', code: tag }, 'up', 12)
        const rolls = g.filter((s) => s.parentKind === 'PACKAGE')
        check(
          'E34: the garment traces to both rolls, 6 plies and 4',
          rolls.length === 2 && rolls.some((s) => s.parentCode === rollA && Number(s.qty) === 6 && s.uom === 'ply') && rolls.some((s) => s.parentCode === rollB && Number(s.qty) === 4),
          g.map((s) => [s.parentKind, s.parentCode, Number(s.qty)]),
        )

        // ── The wash lot's sticker and story ──
        const st = await findSticker(tx, l2.code.toLowerCase())
        check('a wash lot opens from its code on the sticker page', st?.kind === 'WASH_LOT' && st.code === l2.code && st.status === 'Counted out' && st.order?.number === mo.moNumber, st)
        const story = await washLotStory(tx, l2.id)
        check('its story: into the wash, the re-bundling and its undoing, the count out', story.steps[0]?.title === 'Into the wash' && story.steps.some((s) => s.title === 'Re-bundled after the wash') && story.bundles.length === 3, story.steps.map((s) => s.title))
        throw ROLLBACK
      },
      { timeout: 180_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  check('nothing the check made was kept', (await prisma.operation.count({ where: { name: { contains: stamp } } })) === 0 && (await prisma.washLot.count({ where: { moId: { in: [] } } })) === 0)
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
