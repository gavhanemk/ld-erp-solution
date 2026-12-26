/**
 * Loss reasons on each floor row, and who did the work on a unit's return and
 * a send-back (docs/16 §4.4, §7 rule 4, R23; Phase 3). On a database on this
 * machine only, in one transaction that is rolled back: an order cut, stitched
 * on our floor and washed at an outside unit. From apps/api:
 *
 *   npx tsx ../../tools/check-floor-reasons.ts
 *
 * Checks: a count-in closed short keeps the reason named for the short; a
 * short written off needs one and carries it; Record work keeps one row per
 * reason (one bundle, two reasons, two rows) and refuses damaged pieces with no
 * reason, a reason for fabric, or one switched off; a reason on a bucket that
 * is not a loss is refused; an undo nets the same rows reason by reason; done
 * pieces found faulty need a reason, a decision on damaged ones does not; a
 * unit's return carries its reasons and who counted it, and so does the
 * send-back; FG In packs the scanned bundle first; with no reasons in the
 * master, the words say why, as before.
 */
import { prisma } from '../packages/database/src/index'
import { createSalesOrderSchema, prepareOrder } from '../apps/api/src/routes/sales.routes'
import { createMo, createMoSchema, releaseMo } from '../apps/api/src/routes/production.routes'
import { applyRouting } from '../apps/api/src/services/route.service'
import { createCutting, cuttingSchema } from '../apps/api/src/services/cutting.service'
import {
  decide,
  decideSchema,
  dispatchSchema,
  packForReceipt,
  receive,
  receiveSchema,
  recordWork,
  sendBack,
  sendBackSchema,
  settleSchema,
  settleShort,
  vendorReturn,
  vendorReturnSchema,
  workSchema,
} from '../apps/api/src/services/floor.service'
// Stickers scanned before each send, as on the floor (Step 1): this check is not about stickers.
import { dispatchScanned as dispatch } from './testStickers'
import { postEvent, reverseEvent } from '../apps/api/src/services/wip.service'
import { FLOOR_LOSS_REASONS, RETIRED_DEMO_LOSS_REASONS } from '../packages/database/prisma/lossReasons'
import { JOB_WORK_LOSS_REASONS } from '../packages/database/prisma/jobWorkLossReasons'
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
/** The code an action is refused with, or null when it went through. */
async function refusal(fn: () => Promise<unknown>): Promise<{ code: string | null; message: string }> {
  try {
    await fn()
    return { code: null, message: '' }
  } catch (e) {
    const err = e as { code?: string; message?: string }
    return { code: err.code ?? 'ERROR', message: err.message ?? String(e) }
  }
}

/** The list the owner decided (docs/16 §16.2a): the owner's seven, one payer each, no name twice with Job Work's. */
function decidedList() {
  const all = [...FLOOR_LOSS_REASONS, ...JOB_WORK_LOSS_REASONS]
  const payer = new Map<string, string>(all.map(([name, paidBy]) => [name, paidBy]))
  const owners: Array<[string, string]> = [
    ['Weaving flaw', 'SUPPLIER'],
    ['Shade variation', 'SUPPLIER'],
    ['Cutting error', 'CONTRACTOR'],
    ['Stitching damage', 'CONTRACTOR'],
    ['Damage at outside unit', 'VENDOR'],
    ['Handling', 'US'],
    ['End-bit waste', 'US'],
  ]
  check('the decided list has the owner’s seven, each with its payer', owners.every(([name, paidBy]) => payer.get(name) === paidBy), owners.filter(([n, p]) => payer.get(n) !== p))
  check(`the floor’s list and Job Work’s together name no reason twice (${all.length} reasons)`, new Set(all.map(([n]) => n.toLowerCase())).size === all.length)
  check('a retired demo reason is not on the list', RETIRED_DEMO_LOSS_REASONS.every((r) => !payer.has(r)))
  check('every reason for pieces has one for each place it can happen: our floor (contractor) and an outside unit', all.some(([, p, a]) => p === 'CONTRACTOR' && a !== 'FABRIC') && all.some(([, p, a]) => p === 'VENDOR' && a !== 'FABRIC'))
}

async function main() {
  decidedList()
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
  const washOp = (await prisma.operation.findFirst({ where: { isActive: true, kind: { notIn: ['CUTTING', 'STITCHING', 'QC'] }, departmentId: { not: sewOp.departmentId } } })) ?? sewOp
  const S = [...style.sizeGroup!.sizes].sort((a, b) => a.sequence - b.sequence)[0]

  try {
    await prisma.$transaction(
      async (tx) => {
        // Reasons from the master: for pieces, for both, for fabric only, and one switched off.
        const reason = (name: string, appliesTo: 'PIECES' | 'BOTH' | 'FABRIC', paidBy: 'CONTRACTOR' | 'VENDOR' | 'SUPPLIER' | 'US', isActive = true) =>
          tx.lossReason.create({ data: { name: `ZZ ${name} ${stamp}`, appliesTo, paidBy, isActive } })
        const rFault = await reason('Stitch fault', 'PIECES', 'CONTRACTOR')
        const rShade = await reason('Shade', 'BOTH', 'VENDOR')
        const rWeave = await reason('Weave', 'FABRIC', 'SUPPLIER')
        const rOff = await reason('Old', 'PIECES', 'US', false)

        const conCut = await tx.contractor.create({ data: { code: `ZZK${stamp}`, name: `ZZ Cut ${stamp}`, operationIds: [cutOp.id] } })
        const conSew = await tx.contractor.create({ data: { code: `ZZS${stamp}`, name: `ZZ Sew ${stamp}`, operationIds: [sewOp.id] } })
        const conPick = await tx.contractor.create({ data: { code: `ZZP${stamp}`, name: `ZZ Picked ${stamp}`, operationIds: [sewOp.id, washOp.id] } })
        const brandId = brand?.id ?? (await tx.brand.create({ data: { companyId: company.id, name: `ZZ Reasons ${stamp}`, code: `ZZ${stamp.slice(-4)}`, docPrefix: `ZZ${stamp.slice(-2)}`, type: 'LD_COTTON_MILLS' } })).id
        const color = `ZZ Reasons ${stamp}`
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: color } } })
        await approvedBom(tx, style.id, color)
        const fg = await tx.item.create({
          data: { code: `ZZ-FGR-${stamp}`, name: 'Reasons test shirt', type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 250, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId ?? anyRate?.id ?? null },
        })
        const { header, lines } = await prepareOrder(tx, createSalesOrderSchema.parse({ customerId: cust.id, brandId, lines: [{ itemId: fg.id, color, totalQty: 30, unitPrice: 300, sizes: [{ sizeId: S.id, qty: 30 }] }] }))
        const so = await tx.salesOrder.create({ data: { ...header, soNumber: `ZZ-SOR-${stamp}`, status: 'CONFIRMED', createdById: user.id, lines: { create: lines } }, include: { lines: true } })
        const routing = await tx.routing.create({
          data: {
            code: `ZZ-RTR-${stamp}`,
            name: `ZZ-RTR-${stamp}`,
            styleId: style.id,
            steps: {
              create: [
                { sequence: 1, operationId: cutOp.id, departmentId: cutOp.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false, contractorId: conCut.id },
                { sequence: 2, operationId: sewOp.id, departmentId: sewOp.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false, contractorId: conSew.id },
                { sequence: 3, operationId: washOp.id, departmentId: washOp.departmentId, execution: 'OUTSOURCED', skip: 'WITH_APPROVAL', isQcStep: false },
              ],
            },
          },
        })
        const draft = await createMo(tx, createMoSchema.parse({ soId: so.id, lines: [{ soLineId: so.lines[0].id, sizes: [{ sizeId: S.id, qty: 30 }] }] }), user.id)
        await applyRouting(tx, draft.id, routing.id)
        const mo = await releaseMo(tx, draft.id)
        const [cut, sew, wash] = await tx.mOStep.findMany({ where: { moId: mo.id }, orderBy: { sequence: 'asc' } })
        await tx.materialRequisition.create({
          data: { mrNumber: `ZZ-MRR-${stamp}`, moId: mo.id, departmentId: cutOp.departmentId, status: 'APPROVED', lines: { create: [{ itemId: fabric.id, requestedQty: 50, issuedQty: 50, warehouseId: store.id }] } },
        })
        const lay = await createCutting(tx, mo.id, cuttingSchema.parse({ fabricItemId: fabric.id, fabricUsed: 15, sizes: [{ sizeId: S.id, qty: 30 }], bundleSize: 10 }), user.id)
        const [B1, B2, B3] = await tx.productionBundle.findMany({ where: { cuttingOrderId: lay.id }, orderBy: { bundleNo: 'asc' } })
        const rowsOf = (where: object) => tx.wipEntry.findMany({ where: { moId: mo.id, ...where }, select: { bundleId: true, bucket: true, qty: true, lossReasonId: true, eventType: true } })
        const send = async (bundles: Array<{ id: string; qty: number }>, from = cut.id, to = sew.id, extra: object = {}) => {
          await dispatch(tx, mo.id, dispatchSchema.parse({ fromStepId: from, toStepId: to, lines: bundles.map((b) => ({ bundleId: b.id, qty: b.qty })), ...extra }), user.id)
          return tx.processTransfer.findFirstOrThrow({ where: { moId: mo.id }, orderBy: { createdAt: 'desc' }, include: { lines: true } })
        }

        // ── Count-in: B1, B2 in full; B3 closed short, the reason for the short named ──
        const t1 = await send([{ id: B1.id, qty: 10 }, { id: B2.id, qty: 10 }])
        await receive(tx, t1.id, receiveSchema.parse({ lines: t1.lines.map((l) => ({ lineId: l.id, qty: l.dispatchedQty })) }), user.id)
        const t2 = await send([{ id: B3.id, qty: 10 }])
        await receive(tx, t2.id, receiveSchema.parse({ lines: [{ lineId: t2.lines[0].id, qty: 7, shortReasonId: rShade.id }], close: true }), user.id)
        const shortRow = (await rowsOf({ bundleId: B3.id, bucket: 'SHORT', qty: { gt: 0 } }))[0]
        check('a count-in closed short keeps the reason named for the short on its row', shortRow?.qty === 3 && shortRow.lossReasonId === rShade.id, shortRow)

        // ── Settle: written off needs a reason, which goes on the −SHORT row ──
        const noWhy = await refusal(() => settleShort(tx, t2.id, settleSchema.parse({ lines: [{ lineId: t2.lines[0].id, qty: 3, outcome: 'LOST' }], reason: 'Not found anywhere' }), { userId: user.id, mayApprove: true }))
        check('a short written off with no reason is refused', noWhy.code === 'NO_LOSS_REASON' && /say why the 3 pieces are written off/.test(noWhy.message), noWhy)
        await settleShort(tx, t2.id, settleSchema.parse({ lines: [{ lineId: t2.lines[0].id, qty: 3, outcome: 'LOST', lossReasonId: rFault.id }], reason: 'Not found anywhere' }), { userId: user.id, mayApprove: true })
        const settled = await rowsOf({ bundleId: B3.id, eventType: 'SETTLE' })
        check('a short written off carries its reason on the −SHORT row, not on the write-off', settled.some((r) => r.bucket === 'SHORT' && r.qty === -3 && r.lossReasonId === rFault.id) && settled.some((r) => r.bucket === 'SCRAPPED' && r.lossReasonId === null), settled)

        // ── Record work: one bundle, two reasons, two rows ──
        const work = workSchema.parse({
          lines: [
            { bundleId: B1.id, done: 6, damaged: 2, damagedReasonId: rFault.id },
            { bundleId: B1.id, damaged: 1, damagedReasonId: rShade.id },
            { bundleId: B2.id, done: 10 },
          ],
        })
        const w1 = await recordWork(tx, mo.id, sew.id, work, user.id)
        const dmg = (await rowsOf({ bundleId: B1.id, bucket: 'DAMAGED', eventType: 'PROCESS' })).filter((r) => r.qty > 0)
        check(
          'Record work keeps one row per reason: B1 2 damaged for one reason and 1 for another',
          dmg.length === 2 && dmg.some((r) => r.qty === 2 && r.lossReasonId === rFault.id) && dmg.some((r) => r.qty === 1 && r.lossReasonId === rShade.id),
          dmg,
        )
        const inHand = await tx.wipEntry.aggregate({ where: { bundleId: B1.id, stepId: sew.id, bucket: 'WIP' }, _sum: { qty: true } })
        check('the two lines take from what B1 has in hand once: 10 − 9 = 1 left', inHand._sum.qty === 1, inHand._sum)
        const one = await refusal(() => recordWork(tx, mo.id, sew.id, workSchema.parse({ lines: [{ bundleId: B3.id, damaged: 1 }] }), user.id))
        check('damaged pieces with no reason are refused, naming the bundle', one.code === 'NO_LOSS_REASON' && one.message.startsWith(`${B3.code}: say why the 1 piece is damaged.`), one)
        const fabricOnly = await refusal(() => recordWork(tx, mo.id, sew.id, workSchema.parse({ lines: [{ bundleId: B3.id, damaged: 1, damagedReasonId: rWeave.id }] }), user.id))
        check('a reason for fabric is refused for pieces', fabricOnly.code === 'REASON_KIND', fabricOnly)
        const off = await refusal(() => recordWork(tx, mo.id, sew.id, workSchema.parse({ lines: [{ bundleId: B3.id, damaged: 1, damagedReasonId: rOff.id }] }), user.id))
        check('a reason switched off is refused', off.code === 'REASON_OFF', off)
        const notLoss = await refusal(() =>
          postEvent(tx, {
            moId: mo.id,
            type: 'PROCESS',
            stepId: sew.id,
            createdById: user.id,
            moves: [
              { stepId: sew.id, bundleId: B3.id, bucket: 'WIP', qty: -1 },
              { stepId: sew.id, bundleId: B3.id, bucket: 'DONE', qty: 1, lossReasonId: rFault.id },
            ],
          }),
        )
        check('the ledger refuses a reason on a bucket that is not a loss', notLoss.code === 'REASON_NOT_A_LOSS', notLoss)

        // ── An undo nets the same rows, reason by reason ──
        await reverseEvent(tx, (w1 as { event: { id: string } }).event.id, 'Counted on the wrong bundle', user.id)
        const net = await tx.wipEntry.groupBy({ by: ['bucket', 'lossReasonId'], where: { bundleId: B1.id, stepId: sew.id, bucket: 'DAMAGED' }, _sum: { qty: true } })
        check('undoing Record work nets each reason’s damaged row to nothing', net.length === 2 && net.every((r) => r._sum.qty === 0), net)
        await recordWork(tx, mo.id, sew.id, work, user.id)

        // ── Decide: done found faulty needs a reason; damaged sent for rework keeps theirs ──
        const faulty = await refusal(() => decide(tx, mo.id, sew.id, decideSchema.parse({ from: 'DONE', to: 'DAMAGED', lines: [{ bundleId: B2.id, qty: 2 }], reason: 'Found torn at folding' }), { userId: user.id, mayApprove: true }))
        check('done pieces found damaged after all need a reason', faulty.code === 'NO_LOSS_REASON', faulty)
        const d1 = await decide(tx, mo.id, sew.id, decideSchema.parse({ from: 'DONE', to: 'DAMAGED', lines: [{ bundleId: B2.id, qty: 2, lossReasonId: rFault.id }], reason: 'Found torn at folding' }), { userId: user.id, mayApprove: true })
        const d1rows = await tx.wipEntry.findMany({ where: { eventId: (d1 as { event: { id: string } }).event.id } })
        check('…and carry it on the +DAMAGED row; the −DONE row has none', d1rows.some((r) => r.bucket === 'DAMAGED' && r.qty === 2 && r.lossReasonId === rFault.id) && d1rows.some((r) => r.bucket === 'DONE' && r.lossReasonId === null), d1rows)
        const d2 = await decide(tx, mo.id, sew.id, decideSchema.parse({ from: 'DAMAGED', to: 'REWORK', lines: [{ bundleId: B1.id, qty: 1 }], reason: 'Can be re-stitched' }), { userId: user.id, mayApprove: true })
        const d2rows = await tx.wipEntry.findMany({ where: { eventId: (d2 as { event: { id: string } }).event.id } })
        check('a decision on damaged pieces needs no new reason (they keep the one that put them there)', d2rows.length > 0 && d2rows.every((r) => r.lossReasonId === null), d2rows)

        // ── An outside unit: its return carries reasons and who counted; the send-back who sent ──
        // A unit is marked a job worker (Masters → Suppliers) before bundles go to it (Job Work Out, on main).
        await tx.supplier.update({ where: { id: unit.id }, data: { isJobWorker: true } })
        await send([{ id: B2.id, qty: 8 }], sew.id, wash.id, { vendorId: unit.id, rate: 5 })
        const jwo = await tx.jobWorkOrder.findFirstOrThrow({ where: { moId: mo.id, stepId: wash.id } })
        const bareReturn = await refusal(() => vendorReturn(tx, jwo.id, vendorReturnSchema.parse({ lines: [{ bundleId: B2.id, accepted: 5, rejected: 2, damaged: 1 }], reason: 'Uneven wash' }), user.id))
        check("a unit's return with failed and damaged pieces and no reasons is refused", bareReturn.code === 'NO_LOSS_REASON', bareReturn)
        const phone = new Date(Date.now() - 60_000)
        const back = await vendorReturn(
          tx,
          jwo.id,
          vendorReturnSchema.parse({
            lines: [{ bundleId: B2.id, accepted: 5, rejected: 2, rejectedReasonId: rShade.id, damaged: 1, damagedReasonId: rShade.id }],
            contractorId: conPick.id,
            scanned: true,
            capturedAt: phone.toISOString(),
          }),
          user.id,
        )
        const backEv = await tx.wipEvent.findUniqueOrThrow({ where: { id: (back as { event: { id: string } }).event.id }, include: { entries: true } })
        check(
          "a unit's return records who counted it (picked), scanned, with the phone's clock",
          backEv.contractorId === conPick.id && backEv.contractorSource === 'PICKED' && backEv.scanned && backEv.capturedAt?.getTime() === phone.getTime(),
          backEv,
        )
        check(
          "…and its failed and damaged rows carry their reasons",
          backEv.entries.some((r) => r.bucket === 'REJECTED' && r.qty === 2 && r.lossReasonId === rShade.id) && backEv.entries.some((r) => r.bucket === 'DAMAGED' && r.qty === 1 && r.lossReasonId === rShade.id),
          backEv.entries,
        )
        const sb = await sendBack(tx, jwo.id, sendBackSchema.parse({ from: 'REJECTED', lines: [{ bundleId: B2.id, qty: 2 }], reason: 'Wash again, evenly', contractorId: conPick.id, scanned: true }), user.id)
        const sbEv = await tx.wipEvent.findFirstOrThrow({ where: { transferId: sb.transfer.id, type: 'DISPATCH' } })
        check('a send-back records who sent it (picked), scanned', sbEv.contractorId === conPick.id && sbEv.contractorSource === 'PICKED' && sbEv.scanned, sbEv)

        // ── FG In: the scanned bundle is packed first ──
        await send([{ id: B1.id, qty: 6 }], sew.id, wash.id, { vendorId: unit.id })
        await vendorReturn(tx, jwo.id, vendorReturnSchema.parse({ lines: [{ bundleId: B1.id, accepted: 6 }] }), user.id)
        const fgr = await tx.finishedGoodsReceipt.create({ data: { fgrNumber: `ZZ-FGR-${stamp}`, warehouseId: store.id, moId: mo.id, createdById: user.id } })
        const packed = await packForReceipt(tx, {
          moId: mo.id,
          fgReceiptId: fgr.id,
          lines: [{ itemId: fg.id, sizeId: S.id, qty: 3, grade: 'A' }],
          userId: user.id,
          date: new Date(),
          capture: { contractorId: conPick.id, scanned: true, capturedAt: null },
          bundleIds: [B2.id],
        })
        const packRows = packed ? await tx.wipEntry.findMany({ where: { eventId: packed.id, qty: { lt: 0 } } }) : []
        check('FG In packs the scanned bundle first (B2), not the lowest-numbered (B1)', packRows.length > 0 && packRows.every((r) => r.bundleId === B2.id), packRows)
        check('…recording who packed (picked) and that it was scanned', packed?.contractorId === conPick.id && packed?.contractorSource === 'PICKED' && packed?.scanned === true, packed)

        // ── The master's refusal to delete a reason in use counts the floor's rows ──
        const used = await tx.lossReason.findUniqueOrThrow({ where: { id: rFault.id }, select: { _count: { select: { wipEntries: true } } } })
        check('a reason named on the floor counts its rows (so the master switches it off, not deletes it)', used._count.wipEntries > 0, used)

        // ── With no reasons in the master: the words say why, as before ──
        await tx.lossReason.updateMany({ data: { isActive: false } })
        const worded = await refusal(() => recordWork(tx, mo.id, sew.id, workSchema.parse({ lines: [{ bundleId: B3.id, damaged: 1 }], reason: 'Torn at the side seam' }), user.id))
        check('with no reasons in the master, damaged pieces with words saying why are saved', worded.code === null, worded)
        const unworded = await refusal(() => recordWork(tx, mo.id, sew.id, workSchema.parse({ lines: [{ bundleId: B3.id, damaged: 1 }] }), user.id))
        check('…and with no words either, refused as before', unworded.code === 'NO_REASON', unworded)
        throw ROLLBACK
      },
      { timeout: 180_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  check('nothing the check made was kept', (await prisma.lossReason.count({ where: { name: { contains: stamp } } })) === 0 && (await prisma.contractor.count({ where: { code: { contains: stamp } } })) === 0)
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
