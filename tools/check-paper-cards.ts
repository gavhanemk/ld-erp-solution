/**
 * Paper cards and office entry (docs/16 §22, Phase 8), P1–P23. On a database on
 * this machine only, in one transaction that is rolled back: an order cut into
 * six bundles of 11, sent to stitching on three cards (one sent six days ago), its
 * stitching contractor printed on them. From apps/api:
 *
 *   npx tsx ../../tools/check-paper-cards.ts
 *
 * Checks: the floor's days in the company's time zone (Settings → Company); the
 * contractor the bundles were given to when sent, printed on the card; the print
 * and its versions (P8); entering a card row by row, from paper, confirmed when
 * signed; a row taking several entries over time, never the same pieces twice —
 * a second copy, a phone entry first, an offline phone save arriving later (P1,
 * P2); totals by size
 * on one card and across a contractor's open cards (P3, P4); the contractor's
 * own figure beside the office count (P5); more than sent held as excess (P6);
 * the work date's rules and a late entry waiting for approval (P7); a changed
 * contractor (P9) and a helper's name (P10); the alteration card (P11); a recut
 * from a same-shade end-bit, refused for another shade, and taken back while
 * nothing has moved on (P12); goods off the
 * premises refused (P16); the open-cards report (P17, P13) and the contractor
 * day list (P23); taking an entry back (P19); the lay sheet and a roll not on
 * it (P21); an end-bit found again by its PK number (P22); one card per step
 * (P15); how entries were made, in the report that replaced the scan rate.
 * P14 (a wrong size) is the size change as before; P18 waits for pay to be
 * worked out in the ERP; P20 is the late-entry rule.
 */
import { prisma } from '../packages/database/src/index'
import { createOperationSchema } from '../apps/api/src/schemas/master.schemas'
import { createSalesOrderSchema, prepareOrder } from '../apps/api/src/routes/sales.routes'
import { createMo, createMoSchema, releaseMo } from '../apps/api/src/routes/production.routes'
import { applyRouting } from '../apps/api/src/services/route.service'
import { createCutting, cuttingSchema } from '../apps/api/src/services/cutting.service'
import { dispatchSchema, receive, receiveSchema, recordWork, sendBack, sendBackSchema, vendorReturn, vendorReturnSchema, workSchema } from '../apps/api/src/services/floor.service'
// Stickers scanned before each send, as on the floor (Step 1): this check is not about stickers.
import { dispatchScanned as dispatch } from './testStickers'
import { writeLinks } from '../apps/api/src/services/sticker/traceLinks.service'
import { findSticker } from '../apps/api/src/services/sticker/lookup'
import { previewLay, laySchema } from '../apps/api/src/services/sticker/lay.service'
import { runAs } from '../apps/api/src/lib/requestContext'
import { resolveSection } from '../apps/api/src/reports/sections'
import { floorPerformance } from '../apps/api/src/reports/definitions/floor-performance'
import { floorContractorDay, floorOpenCards } from '../apps/api/src/reports/definitions/floor-cards'
import { ROW_CAP } from '../apps/api/src/reports/types'
import { plannedLinks } from './backfill-trace-links'
import { daysIn, floorDays } from '../apps/api/src/services/sticker/floorDays'
import {
  approveEntry,
  cardEntrySchema,
  cardPrintData,
  cardView,
  enterCard,
  laySheetData,
  parseCardCode,
  planEntry,
  planSummary,
  printCard,
  printCardSchema,
  recut,
  recutSchema,
  undoEntry,
  undoRecut,
} from '../apps/api/src/services/sticker/paperCards.service'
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
const DAY = 86_400_000
const daysAgo = (n: number) => new Date(Date.now() - n * DAY)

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
  const fabrics = await prisma.item.findMany({ where: { isActive: true, type: 'RAW_MATERIAL' }, take: 2, orderBy: { code: 'asc' } })
  const [fabric, otherFabric] = fabrics
  const cust = await prisma.customer.findFirstOrThrow({ where: { isActive: true, isBlacklisted: false, NOT: { name: { contains: 'vhagar', mode: 'insensitive' } }, OR: [{ shippingStateCode: { not: null } }, { billingStateCode: { not: null } }] } })
  const brand = await prisma.brand.findFirst({ where: { isActive: true, type: 'LD_COTTON_MILLS', NOT: { name: { contains: 'vhagar', mode: 'insensitive' } } }, orderBy: { name: 'asc' } })
  const company = await prisma.company.findFirstOrThrow({ select: { id: true } })
  const store = await prisma.warehouse.findFirstOrThrow({ where: { isActive: true, departmentId: null } })
  const user = await prisma.user.findFirstOrThrow({ where: { status: 'ACTIVE' } })
  const unit = await prisma.supplier.findFirstOrThrow({ where: { isActive: true, NOT: { name: { contains: 'vhagar', mode: 'insensitive' } } } })
  const cutOp = await prisma.operation.findFirstOrThrow({ where: { kind: 'CUTTING', isActive: true } })
  const sewOp = await prisma.operation.findFirstOrThrow({ where: { kind: 'STITCHING', isActive: true } })
  const manager = { userId: user.id, mayApprove: true }
  const staff = { userId: user.id, mayApprove: false }
  // The check sets the company's time zone to India's in its transaction: its days are counted there.
  const zone = daysIn('Asia/Kolkata')
  const today = zone.day(new Date())

  try {
    await prisma.$transaction(
      async (tx) => {
        const refused = async (fn: () => Promise<unknown>) => {
          await tx.$executeRawUnsafe('SAVEPOINT refusal')
          const r = await refusal(fn)
          await tx.$executeRawUnsafe(r.code ? 'ROLLBACK TO SAVEPOINT refusal' : 'RELEASE SAVEPOINT refusal')
          return r
        }
        const enter = (d: object, by = manager) => enterCard(tx, cardEntrySchema.parse(d), by)
        const rStitch = await tx.lossReason.create({ data: { name: `ZZ Stitching damage ${stamp}`, appliesTo: 'PIECES', paidBy: 'CONTRACTOR', sortOrder: 0 } })
        const C1 = await tx.contractor.create({ data: { code: `ZZC1${stamp}`.slice(0, 20), name: `ZZ Card stitcher ${stamp}`, operationIds: [sewOp.id] } })
        const C2 = await tx.contractor.create({ data: { code: `ZZC2${stamp}`.slice(0, 20), name: `ZZ Card helper ${stamp}`, operationIds: [sewOp.id] } })
        // The stitching process records a machine number with the work: printed as a blank box.
        const stitch = await tx.operation.create({
          data: createOperationSchema.parse({
            departmentId: sewOp.departmentId,
            code: `ZZP${stamp}`.slice(0, 20),
            name: `ZZ Card stitching ${stamp}`,
            smv: 0,
            jobWorkRate: 0,
            kind: 'STITCHING',
            captureFields: [{ key: 'machine', label: 'Machine no.', type: 'text', required: false, appliesAt: 'work' }],
          }) as never,
        })
        await tx.operation.update({ where: { id: cutOp.id }, data: { captureFields: [] } })
        const brandId = brand?.id ?? (await tx.brand.create({ data: { companyId: company.id, name: `ZZ Cards ${stamp}`, code: `ZZ${stamp.slice(-4)}`, docPrefix: `ZZ${stamp.slice(-2)}`, type: 'LD_COTTON_MILLS' } })).id
        const color = `ZZ Cards ${stamp}`
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: color } } })
        await approvedBom(tx, style.id, color)
        const fg = await tx.item.create({
          data: { code: `ZZ-FGP-${stamp}`, name: 'Paper card test shirt', type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 250, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId ?? anyRate?.id ?? null },
        })
        const plan = [{ sizeId: SA.id, qty: 33 }, { sizeId: SB.id, qty: 33 }]
        const { header, lines } = await prepareOrder(tx, createSalesOrderSchema.parse({ customerId: cust.id, brandId, lines: [{ itemId: fg.id, color, totalQty: 66, unitPrice: 300, sizes: plan }] }))
        const so = await tx.salesOrder.create({ data: { ...header, soNumber: `ZZ-SOP-${stamp}`, status: 'CONFIRMED', createdById: user.id, lines: { create: lines } }, include: { lines: true } })
        const routing = await tx.routing.create({
          data: {
            code: `ZZ-RTP-${stamp}`,
            name: `ZZ-RTP-${stamp}`,
            styleId: style.id,
            steps: {
              create: [
                { sequence: 1, operationId: cutOp.id, departmentId: cutOp.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false },
                { sequence: 2, operationId: stitch.id, departmentId: sewOp.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false, contractorId: C1.id, ratePerPiece: 7 },
                { sequence: 3, operationId: stitch.id, departmentId: sewOp.departmentId, execution: 'OUTSOURCED', skip: 'WITH_APPROVAL', isQcStep: false },
              ],
            },
          },
        })
        const draft = await createMo(tx, createMoSchema.parse({ soId: so.id, lines: [{ soLineId: so.lines[0].id, sizes: plan }] }), user.id)
        await applyRouting(tx, draft.id, routing.id)
        const mo = await releaseMo(tx, draft.id)
        const [cut, sew, away] = await tx.mOStep.findMany({ where: { moId: mo.id }, orderBy: { sequence: 'asc' } })
        check('the stitching step carries its contractor from the routing', sew.contractorId === C1.id, sew.contractorId)
        await tx.materialRequisition.create({
          data: { mrNumber: `ZZ-MRP-${stamp}`, moId: mo.id, departmentId: cutOp.departmentId, status: 'APPROVED', lines: { create: [{ itemId: fabric.id, requestedQty: 80, issuedQty: 80, warehouseId: store.id }] } },
        })
        // Cut eight days ago, so a card can be sent six days ago (P7).
        const lay = await createCutting(tx, mo.id, cuttingSchema.parse({ fabricItemId: fabric.id, fabricUsed: 30, sizes: plan, bundleSize: 11, cutDate: daysAgo(8) }), user.id)
        const all = await tx.productionBundle.findMany({ where: { cuttingOrderId: lay.id }, orderBy: { bundleNo: 'asc' } })
        const A = all.filter((b) => b.sizeId === SA.id)
        const B = all.filter((b) => b.sizeId === SB.id)
        check('the lay makes three bundles of 11 of each size', A.length === 3 && B.length === 3 && all.every((b) => b.qty === 11), all.map((b) => [b.code, b.qty]))
        const [A1, A2, A3] = A
        const [B1, B2, B3] = B
        const send = async (bundles: typeof all, extra: object = {}, to = sew.id, from = cut.id) =>
          (await dispatch(tx, mo.id, dispatchSchema.parse({ fromStepId: from, toStepId: to, lines: bundles.map((b) => ({ bundleId: b.id, qty: b.qty })), ...extra }), user.id)).transfer
        const T1 = await send([A1, A2, B1])
        const T2 = await send([A3, B2])
        // Sent six days ago, given to C2 rather than the routing's C1 (the owner, 14 Dec 2026).
        const T3 = await send([B3], { dispatchDate: daysAgo(6), toContractorId: C2.id })
        check('bundles sent with nobody picked are given to the step’s planned contractor (C1)', T1.contractorId === C1.id && T2.contractorId === C1.id, [T1.contractorId, T2.contractorId])
        check('… and to the contractor the office picked when sending (C2)', T3.contractorId === C2.id, T3.contractorId)
        const held = async (bundleId: string, bucket: 'WIP' | 'DONE' | 'DAMAGED' | 'SHORT' | 'REWORK', stepId = sew.id) =>
          (await tx.wipEntry.aggregate({ where: { bundleId, stepId, bucket, vendorId: null }, _sum: { qty: true } }))._sum.qty ?? 0
        const lineOf = async (transferId: string, bundleId: string) => tx.processTransferLine.findFirstOrThrow({ where: { transferId, bundleId } })

        // ── The print and its versions (P2, P8) ──
        const v1 = await printCard(tx, T1.id, printCardSchema.parse({}), user.id)
        check('a work card prints as version 1 with every bundle still out', v1.version === 1 && (v1.rows as unknown[]).length === 3)
        const again = await refused(() => printCard(tx, T1.id, printCardSchema.parse({}), user.id))
        check('P8 printing it again asks why', again.code === 'REPRINT_REASON', again)
        const v2 = await printCard(tx, T1.id, printCardSchema.parse({ reason: 'Card lost on the floor' }), user.id)
        check('P8 a reprint with a reason is version 2', v2.version === 2 && v2.reason === 'Card lost on the floor')
        const p2 = await cardPrintData(tx, T1.id, 'WORK', 2)
        check(
          'the print: the card number and version in the QR, Duplicate 2, the contractor, a row per bundle, the numbered reasons and the process’s own field',
          p2.code === `${T1.transferNumber}#V2` && p2.duplicate === 2 && p2.card.contractor?.includes(C1.name) === true && p2.rows.length === 3 && p2.reasons.some((r) => r.name === rStitch.name && r.no >= 1) && p2.fields.some((f) => f.label === 'Machine no.'),
          { code: p2.code, dup: p2.duplicate, rows: p2.rows.length, fields: p2.fields },
        )
        check('the piece rate is left off the card unless the setting says so', p2.rate === null)
        const old = await refused(() => cardView(tx, `${T1.transferNumber}#V1`))
        check('P8 the version printed before is refused, saying it was printed again and why', old.code === 'CARD_REPLACED' && old.message.includes('Card lost on the floor'), old)
        const oldPrint = await refused(() => cardPrintData(tx, T1.id, 'WORK', 1))
        check('P8 … and cannot be printed again either', oldPrint.code === 'CARD_REPLACED', oldPrint)
        check('a scanned code reads its number and version', JSON.stringify(parseCardCode(`${T1.transferNumber}#V2`)) === JSON.stringify({ number: T1.transferNumber, kind: 'WORK', version: 2 }))
        // ── The floor's days: the company's time zone, from Settings → Company, never from code ──
        await tx.company.update({ where: { id: company.id }, data: { timeZone: null } })
        const noZone = await refused(() => cardView(tx, T1.transferNumber))
        check('with no time zone in Settings → Company, a card is not entered: it asks for it', noZone.code === 'NO_TIME_ZONE' && noZone.message.includes('Settings → Company'), noZone)
        const lateEvening = new Date(Date.UTC(2026, 11, 13, 20, 0))
        await tx.company.update({ where: { id: company.id }, data: { timeZone: 'Europe/London' } })
        const inLondon = (await floorDays(tx)).day(lateEvening)
        await tx.company.update({ where: { id: company.id }, data: { timeZone: 'Asia/Kolkata' } })
        const inIndia = (await floorDays(tx)).day(lateEvening)
        check('the floor’s day is the company’s: 20:00 UTC on 13 Dec is the 13th in London, the 14th in India', inLondon === '2026-12-13' && inIndia === '2026-12-14', [inLondon, inIndia])
        const view = await cardView(tx, T1.transferNumber)
        check('the bare number opens the newest version, rows in the paper’s order, nothing entered on them yet', view.version === 2 && view.rows.map((r) => r.bundleId).join() === [A1.id, A2.id, B1.id].join() && view.rows.every((r) => !r.earlier.length))
        check('P15 a card is for one step: the stage it was sent to', view.step.id === sew.id)

        // ── The work date (P7) ──
        const tomorrow = await refused(() => enter({ card: `${T1.transferNumber}#V2`, workDate: new Date(Date.now() + 2 * DAY), rows: [{ bundleId: A1.id, received: 11 }] }))
        check('P7 a work date after today is refused', tomorrow.code === 'WORK_DATE_AHEAD', tomorrow)
        const before = await refused(() => enter({ card: `${T1.transferNumber}#V2`, workDate: daysAgo(2), rows: [{ bundleId: A1.id, received: 11 }] }))
        check('P7 a work date before the bundle’s last entry (sent today) is refused', before.code === 'WORK_DATE_BEFORE', before)

        // ── Row by row, from paper (P1 setup) ──
        const noWhy = await refused(() => enter({ card: `${T1.transferNumber}#V2`, workDate: new Date(), signed: true, rows: [{ bundleId: A1.id, received: 11, done: 7, alter: 1, damaged: 1 }] }))
        check('damaged pieces on a card need the reason number', noWhy.code === 'NO_LOSS_REASON', noWhy)
        const e1 = await enter({
          card: `${T1.transferNumber}#V2`,
          workDate: new Date(),
          signed: true,
          rows: [{ bundleId: A1.id, received: 11, done: 7, alter: 1, damaged: 1, reasonId: rStitch.id }],
          data: { machine: 'M-12' },
          notes: 'Helper: Ramesh',
        })
        const ev1 = await tx.wipEvent.findMany({ where: { cardEntryId: e1.entry.id }, orderBy: { createdAt: 'asc' } })
        check('a card row is counted in and worked: 11 in, 7 done, 1 back for alteration, 1 damaged, 2 still in hand', (await held(A1.id, 'DONE')) === 7 && (await held(A1.id, 'REWORK')) === 1 && (await held(A1.id, 'DAMAGED')) === 1 && (await held(A1.id, 'WIP')) === 2)
        check('every floor event it made names the card entry, the typist, and is from paper, confirmed when signed', ev1.length === 2 && ev1.every((e) => e.contractorSource === 'PAPER' && e.contractorId === C1.id && e.createdById === user.id), ev1.map((e) => [e.type, e.contractorSource]))
        check('the work date is the event date; the process field and the helper’s name are kept', ev1.every((e) => zone.day(e.eventDate) === today) && JSON.stringify(ev1.find((e) => e.type === 'PROCESS')?.data).includes('M-12') && ev1.every((e) => (e.notes ?? '').includes('Helper: Ramesh')), ev1.map((e) => [e.eventDate, e.notes]))
        check('P10 the helper’s name goes in a note; the work stays the card contractor’s', ev1.every((e) => e.contractorId === C1.id))
        check('the transfer line shows the 11 counted in', (await lineOf(T1.id, A1.id)).receivedQty === 11)

        // ── P1: the same work entered twice. A row takes more entries, never more than is there. ──
        const twice = await refused(() => enter({ card: `${T1.transferNumber}#V2`, workDate: new Date(), rows: [{ bundleId: A1.id, done: 7 }] }))
        check('P1 a second copy of the card: its 7 done again are more than the 2 in hand, refused naming the paper entry, who and when', twice.code === 'ALREADY_ENTERED' && twice.message.includes('paper card') && twice.message.includes(user.name) && twice.message.includes('7 done'), twice)
        const twiceIn = await refused(() => enter({ card: `${T1.transferNumber}#V2`, workDate: new Date(), rows: [{ bundleId: A1.id, received: 11 }] }))
        check('P1 … and its count-in', twiceIn.code === 'ALREADY_ENTERED', twiceIn)
        // A2 counted in at the desk, then worked on a contractor's phone.
        const a2line = await lineOf(T1.id, A2.id)
        await receive(tx, T1.id, receiveSchema.parse({ lines: [{ lineId: a2line.id, qty: 11 }], scanned: true }), user.id)
        await runAs(user.id, () => recordWork(tx, mo.id, sew.id, workSchema.parse({ lines: [{ bundleId: A2.id, done: 3 }] }), user.id), C1.id)
        const phoneIn = await refused(() => enter({ card: `${T1.transferNumber}#V2`, workDate: new Date(), rows: [{ bundleId: A2.id, received: 11 }] }))
        check('P1 counted in at the desk first: the card’s count-in is refused, naming the floor scan', phoneIn.code === 'ALREADY_ENTERED' && phoneIn.message.includes('floor scan'), phoneIn)
        const phoneWork = await refused(() => enter({ card: `${T1.transferNumber}#V2`, workDate: new Date(), rows: [{ bundleId: A2.id, done: 11 }] }))
        check('P1 worked on the phone first: the card’s 11 done, the phone’s 3 among them, are more than the 8 in hand, refused naming the phone', phoneWork.code === 'ALREADY_ENTERED' && phoneWork.message.includes('phone') && phoneWork.message.includes('3 done'), phoneWork)
        const v2view = await cardView(tx, T1.transferNumber)
        const a2row = v2view.rows.find((r) => r.bundleId === A2.id)!
        const a1row = v2view.rows.find((r) => r.bundleId === A1.id)!
        check(
          'the screen shows under each row what was entered before, how, who and when, and what it can still take',
          a2row.earlier.some((e) => e.part === 'count-in' && e.how === 'floor scan' && e.received === 11) && a2row.earlier.some((e) => e.part === 'work' && e.how === 'phone' && e.done === 3) && a2row.inHand === 8 && a2row.pending === 0 && a1row.earlier.some((e) => e.part === 'work' && e.how.startsWith('paper card') && e.done === 7) && a1row.inHand === 2,
          a2row,
        )

        // ── P5: the contractor's own figure beside the office count ──
        const e5 = await enter({ card: `${T1.transferNumber}#V2`, workDate: new Date(), signed: true, rows: [{ bundleId: B1.id, received: 11, done: 9, contractorDone: 11, reasonId: rStitch.id }] })
        const f5 = (e5.entry.figures as { lines: Array<{ bundleId: string; contractorDone: number | null; done: number; diffShort: number }> }).lines.find((l) => l.bundleId === B1.id)!
        check('P5 the contractor wrote 11 done, the office counted 9: 9 done, 2 short against the contractor', (await held(B1.id, 'DONE')) === 9 && (await held(B1.id, 'SHORT')) === 2 && (await held(B1.id, 'WIP')) === 0)
        check('P5 … and both figures are kept on the entry', f5.contractorDone === 11 && f5.done === 9 && f5.diffShort === 2, f5)

        // ── P2: the card stays open; a reprint shows only what is still out ──
        const v3 = await printCard(tx, T1.id, printCardSchema.parse({ reason: 'What is left, for tomorrow' }), user.id)
        const v3rows = v3.rows as Array<{ bundleId: string; qty: number }>
        check('P2 a reprint shows only what is still out: A1 2 in hand, A2 8 in hand, not B1', v3rows.length === 2 && v3rows.find((r) => r.bundleId === A1.id)?.qty === 2 && v3rows.find((r) => r.bundleId === A2.id)?.qty === 8, v3rows)

        // ── P6: more than sent, held as excess ──
        await printCard(tx, T2.id, printCardSchema.parse({}), user.id)
        const e6 = await enter({ card: `${T2.transferNumber}#V1`, workDate: new Date(), rows: [{ bundleId: B2.id, received: 13 }] })
        check('P6 13 counted in against 11 sent: 11 added, 2 held as excess and not added', (await held(B2.id, 'WIP')) === 11 && (await lineOf(T2.id, B2.id)).excessQty === 0 && e6.plan?.excess[0]?.qty === 2, e6.plan?.excess)

        // ── P3: totals by size on one card ──
        const preview = planSummary(await planEntry(tx, cardEntrySchema.parse({ card: `${T2.transferNumber}#V1`, workDate: new Date(), sizes: [{ sizeId: SA.id, received: 11, done: 9 }] })))
        check('P3 the split is shown before saving: size A’s 11 in and 9 done go to A3', preview.lines.length === 1 && preview.lines[0].bundleId === A3.id && preview.lines[0].received === 11 && preview.lines[0].done === 9, preview.lines)
        const tooMany = await refused(() => enter({ card: `${T2.transferNumber}#V1`, workDate: new Date(), sizes: [{ sizeId: SA.id, received: 11, done: 12 }] }))
        check('P3 more worked than is in hand of that size is refused', tooMany.code === 'MORE_THAN_IN_HAND', tooMany)
        const e3 = await enter({ card: `${T2.transferNumber}#V1`, workDate: new Date(), signed: true, sizes: [{ sizeId: SA.id, received: 11, done: 9 }] })
        check('P3 entered by size: marked so, and the pieces land on the bundle', e3.entry.bySize && (await held(A3.id, 'DONE')) === 9 && (await held(A3.id, 'WIP')) === 2)

        // ── P4: loose pieces across a contractor's open cards ──
        const e4 = await enter({ card: `${T1.transferNumber}#V3`, workDate: new Date(), acrossCards: true, signed: true, sizes: [{ sizeId: SA.id, done: 3 }] })
        const split4 = (e4.plan?.lines ?? []).map((l) => [l.code, l.done])
        check('P4 size A’s 3 done shared over the open cards, oldest bundle first: A1 2, A2 1', (await held(A1.id, 'WIP')) === 0 && (await held(A2.id, 'DONE')) === 4 && split4.length === 2, split4)

        // ── P9: the contractor changed only with a reason ──
        await printCard(tx, T3.id, printCardSchema.parse({}), user.id)
        const t3print = await cardPrintData(tx, T3.id, 'WORK', 1)
        check('the card prints the contractor the bundles were given to (C2), not the routing’s', t3print.card.contractor?.includes(C2.name) === true, t3print.card.contractor)
        check('… and the card entry starts with them', (await cardView(tx, T3.transferNumber)).contractor?.id === C2.id)
        const noReason = await refused(() => enter({ card: T3.transferNumber, workDate: daysAgo(1), contractorId: C1.id, rows: [{ bundleId: B3.id, received: 11 }] }))
        check('P9 another contractor than the card’s needs a reason', noReason.code === 'CONTRACTOR_REASON', noReason)

        // ── P7: a late card waits for approval ──
        const tooEarly = await refused(() => enter({ card: T3.transferNumber, workDate: daysAgo(7), rows: [{ bundleId: B3.id, received: 11 }] }))
        check('P7 a work date before the card was sent (six days ago) is refused', tooEarly.code === 'WORK_DATE_BEFORE', tooEarly)
        const late = await enter({ card: T3.transferNumber, workDate: daysAgo(5), contractorId: C1.id, contractorChangeReason: 'C2 was on leave that week', signed: true, rows: [{ bundleId: B3.id, received: 11, done: 6 }] }, staff)
        check('P7 entered five days after the work date by an operator: it waits for approval and records nothing yet', late.entry.status === 'PENDING' && (await held(B3.id, 'WIP')) === 0 && (await tx.wipEvent.count({ where: { cardEntryId: late.entry.id } })) === 0)
        const waitView = await cardView(tx, T3.transferNumber)
        check(
          'P1 the waiting entry shows under its row and holds back what it counts in, so it still goes in when approved',
          waitView.rows[0].earlier.some((e) => e.waiting && e.part === 'count-in' && e.received === 11) && waitView.rows[0].earlier.some((e) => e.waiting && e.part === 'work' && e.done === 6) && waitView.rows[0].pending === 0,
          waitView.rows[0],
        )
        const meanwhile = await refused(() => enter({ card: T3.transferNumber, workDate: daysAgo(1), rows: [{ bundleId: B3.id, received: 11 }] }))
        check('P1 … and the same card entered again meanwhile is refused', meanwhile.code === 'ALREADY_ENTERED', meanwhile)
        const notMgr = await refused(() => approveEntry(tx, late.entry.id, staff))
        check('P7 only a production manager approves it', notMgr.code === 'NEEDS_APPROVAL', notMgr)
        const ok = await approveEntry(tx, late.entry.id, manager)
        const evLate = await tx.wipEvent.findMany({ where: { cardEntryId: late.entry.id } })
        check('P7 approved: it counts, dated the work date, under the contractor named with its reason (P9)', ok.status === 'POSTED' && (await held(B3.id, 'DONE')) === 6 && evLate.every((e) => zone.day(e.eventDate) === zone.day(daysAgo(5)) && e.contractorId === C1.id) && ok.contractorChangeReason === 'C2 was on leave that week', evLate.map((e) => [e.eventDate, e.contractorId]))

        // ── P1: an offline phone save that arrives after the card ──
        const offline = await refused(() => runAs(user.id, () => recordWork(tx, mo.id, sew.id, workSchema.parse({ lines: [{ bundleId: A3.id, done: 1 }], capturedAt: daysAgo(0.02) }), user.id), C1.id))
        check('P1 a phone save kept with no signal, made before the card was entered, is refused naming the card', offline.code === 'ALREADY_ON_CARD' && offline.message.includes(T2.transferNumber), offline)
        const fresh = await refused(() => runAs(user.id, () => recordWork(tx, mo.id, sew.id, workSchema.parse({ lines: [{ bundleId: A3.id, done: 1 }], capturedAt: new Date(Date.now() + 60_000) }), user.id), C1.id))
        check('P1 … a phone save made after it is new work, and is taken', fresh.code === null, fresh)

        // ── P11: the alteration card ──
        const alt = await printCard(tx, T1.id, printCardSchema.parse({ kind: 'ALTERATION' }), user.id)
        const altData = await cardPrintData(tx, T1.id, 'ALTERATION', alt.version)
        check('P11 an alteration card prints the pieces back to be put right, referring to the work card', altData.code === `${T1.transferNumber}#A1` && altData.rows.length === 1 && altData.rows[0].qty === 1 && altData.original === `${T1.transferNumber}#V3`, altData)
        await enter({ card: `${T1.transferNumber}#A1`, workDate: new Date(), signed: true, rows: [{ bundleId: A1.id, done: 1 }] })
        check('P11 entered: the piece put right is done (7 + 2 + 1), with nothing left to alter', (await held(A1.id, 'REWORK')) === 0 && (await held(A1.id, 'DONE')) === 10, [await held(A1.id, 'REWORK'), await held(A1.id, 'DONE')])

        // ── P12: recut from a same-shade end-bit ──
        const pkg = (code: string, itemId: string, holder: { kind: 'DEPARTMENT' | 'CONTRACTOR'; id: string }) =>
          tx.stockPackage.create({
            data: { code, itemId, warehouseId: store.id, ownership: 'OWNED', packType: 'ROLL', initialQty: 5, qty: 5, sourceType: 'GRN', status: 'ON_FLOOR', holderKind: holder.kind, holderId: holder.id, heldForMoId: mo.id },
          })
        const ownRoll = await pkg(`PK-ZPO${stamp}`, fabric.id, { kind: 'DEPARTMENT', id: cut.departmentId })
        await writeLinks(tx, [{ parentKind: 'PACKAGE', parentCode: ownRoll.code, childKind: 'LAY', childCode: lay.cutOrderNumber, qty: 25, uom: 'm', eventType: 'LAY', eventId: lay.id }])
        const otherShade = otherFabric ? await pkg(`PK-ZPX${stamp}`, otherFabric.id, { kind: 'DEPARTMENT', id: cut.departmentId }) : null
        if (otherShade) {
          const shade = await refused(() => recut(tx, recutSchema.parse({ bundleId: A1.id, stepId: sew.id, pieces: 1, endBit: otherShade.code, metres: 0.4 }), user.id))
          check('P12 an end-bit of another shade is refused: reject the piece for shade instead', shade.code === 'NOT_SAME_SHADE' && shade.message.includes('Shade variation'), shade)
        }
        const rc = await recut(tx, recutSchema.parse({ bundleId: A1.id, stepId: sew.id, pieces: 1, endBit: ownRoll.code, metres: 0.4 }), user.id)
        const rcLink = await tx.traceLink.findFirst({ where: { eventType: 'RECUT', parentCode: ownRoll.code, childCode: A1.code } })
        check('P12 recut from its own roll: the piece is back in its bundle, in hand', !rc.duplicate && rc.sameRoll && (await held(A1.id, 'DAMAGED')) === 0 && (await held(A1.id, 'WIP')) === 1)
        check('P12 … the fabric used from that end-bit, and the trace records the recut', Number((await tx.stockPackage.findUniqueOrThrow({ where: { id: ownRoll.id } })).qty) === 4.6 && !!rcLink && Number(rcLink.qty) === 0.4)
        const planned = await plannedLinks(tx)
        check('P12 … a link the backfill also works out from the records', planned.some((l) => l.eventType === 'RECUT' && l.parentCode === ownRoll.code && l.childCode === A1.code))

        // ── A recut taken back, while nothing has moved on (the owner, 14 Dec 2026) ──
        const rollQty = async () => Number((await tx.stockPackage.findUniqueOrThrow({ where: { id: ownRoll.id } })).qty)
        // A panel of B2 torn at stitching, recut from the same end-bit: the end-bit has moved on since A1's recut.
        await recordWork(tx, mo.id, sew.id, workSchema.parse({ lines: [{ bundleId: B2.id, done: 0, damaged: 1, damagedReasonId: rStitch.id }] }), user.id)
        const rcB = await recut(tx, recutSchema.parse({ bundleId: B2.id, stepId: sew.id, pieces: 1, endBit: ownRoll.code, metres: 0.3 }), user.id)
        if (rcB.duplicate) throw new Error('a recut came back as a duplicate')
        const usedSince = await refused(() => undoRecut(tx, rc.event.id, 'Cut from the wrong end-bit', user.id))
        check('a recut whose end-bit was used since stands, naming that use', usedSince.code === 'ROLL_MOVED_ON' && usedSince.message.includes(B2.code), usedSince)
        await undoRecut(tx, rcB.event.id, 'Recut by mistake', user.id)
        check('… that later recut taken back first: B2’s piece among the damaged again, its 0.3 back on the end-bit', (await held(B2.id, 'DAMAGED')) === 1 && (await held(B2.id, 'WIP')) === 10 && (await rollQty()) === 4.6, [await held(B2.id, 'DAMAGED'), await held(B2.id, 'WIP'), await rollQty()])
        const takenBack = await undoRecut(tx, rc.event.id, 'Cut from the wrong end-bit', user.id)
        const rcLinkAfter = await tx.traceLink.findFirst({ where: { eventType: 'RECUT', eventId: rc.event.id } })
        check(
          'then A1’s recut taken back: its piece among the damaged again, the fabric back on the end-bit, the trace link undone',
          (await held(A1.id, 'DAMAGED')) === 1 && (await held(A1.id, 'WIP')) === 0 && (await rollQty()) === 5 && !!rcLinkAfter?.reversedAt && takenBack.endBit === ownRoll.code,
          [await held(A1.id, 'DAMAGED'), await held(A1.id, 'WIP'), await rollQty(), rcLinkAfter?.reversedAt],
        )
        const plannedAfter = await plannedLinks(tx)
        check('… and the backfill works it out as undone too', plannedAfter.some((l) => l.eventType === 'RECUT' && l.eventId === rc.event.id && !!l.reversedAt))
        const takenTwice = await refused(() => undoRecut(tx, rc.event.id, 'Again', user.id))
        check('… a recut taken back once is not taken back again', takenTwice.code === 'ALREADY_UNDONE', takenTwice)
        const rc2 = await recut(tx, recutSchema.parse({ bundleId: A1.id, stepId: sew.id, pieces: 1, endBit: ownRoll.code, metres: 0.4 }), user.id)
        if (rc2.duplicate) throw new Error('a recut came back as a duplicate')
        await recordWork(tx, mo.id, sew.id, workSchema.parse({ lines: [{ bundleId: A1.id, done: 1 }] }), user.id)
        const workedOn = await refused(() => undoRecut(tx, rc2.event.id, 'Too late', user.id))
        check('… once the recut piece has been worked on, the recut stands', workedOn.code === 'MOVED_ON' && (await held(A1.id, 'DONE')) === 11, workedOn)

        // ── P16: goods leaving the premises ──
        // A unit is marked a job worker (Masters → Suppliers) before bundles go to it (Job Work Out, on main).
        await tx.supplier.update({ where: { id: unit.id }, data: { isJobWorker: true } })
        const T4 = await send([{ ...A1, qty: 3 }], { vendorId: unit.id }, away.id, sew.id)
        const off = await refused(() => printCard(tx, T4.id, printCardSchema.parse({}), user.id))
        check('P16 a card to an outside unit is refused: it goes on a job-work challan', off.code === 'OFF_PREMISES' && off.message.includes('job-work challan'), off)
        const offShop = await refused(() => enter({ card: T2.transferNumber, workDate: new Date(), offPremises: true, rows: [{ bundleId: A3.id, done: 1 }] }))
        check('P16 bundles taken to a contractor’s own shop are refused on a floor card, pointing to the challan', offShop.code === 'OFF_PREMISES' && offShop.message.includes('job-work challan'), offShop)

        // ── A panel recut at an outside stage (owner, 23 Dec 2026): it waits with the failed pieces there, and
        // "Back to the unit" sends it on a challan — never "in hand" at a stage our floor does not work ──
        const awayOrder = (await tx.processTransfer.findUniqueOrThrow({ where: { id: T4.id }, select: { jobWorkOrderId: true } })).jobWorkOrderId!
        await vendorReturn(tx, awayOrder, vendorReturnSchema.parse({ lines: [{ bundleId: A1.id, accepted: 2, damaged: 1, damagedReasonId: rStitch.id }], theirChallanNo: `ZZ-RC-${stamp}` }), user.id)
        const heldAway = async (bucket: 'WIP' | 'REJECTED' | 'DAMAGED') => (await tx.wipEntry.aggregate({ where: { bundleId: A1.id, stepId: away.id, bucket, vendorId: null }, _sum: { qty: true } }))._sum.qty ?? 0
        const rcAway = await recut(tx, recutSchema.parse({ bundleId: A1.id, stepId: away.id, pieces: 1, endBit: ownRoll.code, metres: 0.4 }), user.id)
        check(
          'a panel recut at an outside stage waits with the failed pieces there, not in hand',
          !rcAway.duplicate && rcAway.outside && (await heldAway('REJECTED')) === 1 && (await heldAway('WIP')) === 0 && (await heldAway('DAMAGED')) === 0,
          [await heldAway('REJECTED'), await heldAway('WIP'), await heldAway('DAMAGED')],
        )
        const backOut = await sendBack(tx, awayOrder, sendBackSchema.parse({ from: 'REJECTED', lines: [{ bundleId: A1.id, qty: 1 }], reason: 'Recut panel, for the unit to work' }), user.id)
        check('… and "Back to the unit" sends it to the unit on a challan', !backOut.duplicate && !!backOut.transfer && (await heldAway('REJECTED')) === 0, [backOut.duplicate, await heldAway('REJECTED')])

        // ── P19: an entry taken back ──
        const u5 = await undoEntry(tx, e5.entry.id, 'Typed against the wrong bundle', user.id)
        check('P19 taken back while nothing had moved on: B1 is on its way again, its count-in undone', u5.status === 'UNDONE' && (await held(B1.id, 'DONE')) === 0 && (await held(B1.id, 'SHORT')) === 0 && (await lineOf(T1.id, B1.id)).receivedQty === 0, [await held(B1.id, 'DONE'), await held(B1.id, 'SHORT'), await held(B1.id, 'WIP'), (await lineOf(T1.id, B1.id)).receivedQty])
        const reView = await cardView(tx, `${T1.transferNumber}#V3`).catch(() => null)
        check('P19 … the undone entry is listed as taken back', !!reView?.entries.some((e) => e.id === e5.entry.id && e.status === 'UNDONE'))
        const u5b = await refused(() => undoEntry(tx, e5.entry.id, 'Again', user.id))
        check('P19 an entry taken back once cannot be taken back again', u5b.code === 'ALREADY_UNDONE', u5b)
        await recordWork(tx, mo.id, sew.id, workSchema.parse({ lines: [{ bundleId: B2.id, done: 4 }] }), user.id)
        const moved = await refused(() => undoEntry(tx, e6.entry.id, 'Wrong card', user.id))
        check('P19 once its pieces were worked on, the count-in stands', moved.code === 'MOVED_ON', moved)

        // ── Reports: open cards (P17, P13), the contractor day list (P23), how entries were made ──
        const run = (def: { run: (c: never) => Promise<{ rows: Array<Record<string, unknown>> }> }, params: Record<string, string> = {}) =>
          def.run({ prisma, tx, params, rowCap: ROW_CAP } as never)
        const open = (await run(floorOpenCards as never)).rows
        const t1Open = open.find((r) => String(r.card).startsWith(T1.transferNumber))
        const t3Open = open.find((r) => String(r.card).startsWith(T3.transferNumber))
        check('P17 the open-cards report lists a card with pieces still out, its contractor and stage', !!t1Open && t1Open.stage === sew.name && String(t1Open.contractor).includes(C1.name), t1Open)
        check('P17 … flagged when open longer than the set days (sent six days ago)', t3Open?.late === 'LATE' && t1Open?.late === 'OK', [t1Open?.late, t3Open?.late])
        check('P13 pieces in hand keep the card open (B3: 5 still in hand)', Number(t3Open?.pieces) === 5, t3Open)
        check('P17 … under the contractor the bundles were given to (C2 on T3)', String(t3Open?.contractor).includes(C2.name), t3Open?.contractor)
        const dayRows = (await run(floorContractorDay as never, { day: today })).rows
        const c1Day = dayRows.find((r) => String(r.contractor).includes(C1.name))
        check('P23 the day list: sent to the contractor, done, still out, open cards', !!c1Day && Number(c1Day.sent) >= 53 && Number(c1Day.done) > 0 && Number(c1Day.out) > 0 && Number(c1Day.cards) >= 1, c1Day)
        const entries = resolveSection(floorPerformance, { section: 'entries' }).def
        const howRows = (await run(entries as never, { from: today, to: today })).rows
        const mine = howRows.filter((r) => r.stage === sew.name)
        check('how entries were made: paper, phone and floor scan counted apart', mine.reduce((s, r) => s + Number(r.paper), 0) >= 4 && mine.reduce((s, r) => s + Number(r.phone), 0) >= 2 && mine.reduce((s, r) => s + Number(r.scan), 0) >= 1, mine)

        // ── P2: one row, several entries over time (the owner, 14 Dec 2026: 60 back today, 40 tomorrow) ──
        // B3 on T3: 11 counted in and 6 done five days ago (P7, approved); the other 5 come back four days later.
        const p2row = (await cardView(tx, T3.transferNumber)).rows.find((r) => r.bundleId === B3.id)!
        check('P2 after its first entry the row stays open, showing it: 6 done, 5 still in hand', p2row.inHand === 5 && p2row.earlier.some((e) => e.part === 'work' && e.done === 6 && !e.waiting), p2row)
        const rest = await enter({ card: T3.transferNumber, workDate: daysAgo(1), signed: true, rows: [{ bundleId: B3.id, done: 5 }] })
        check('P2 … the rest back days later: the same row of the same card takes a second entry, 5 done, under the card’s contractor', rest.entry.status === 'POSTED' && (await held(B3.id, 'DONE')) === 11 && (await held(B3.id, 'WIP')) === 0 && rest.entry.contractorId === C2.id)
        const restAgain = await refused(() => enter({ card: T3.transferNumber, workDate: new Date(), rows: [{ bundleId: B3.id, done: 5 }] }))
        check('P2 … what was entered once is not entered again: the 5 typed a second time are refused, naming both entries', restAgain.code === 'ALREADY_ENTERED' && restAgain.message.includes('6 done') && restAgain.message.includes('5 done'), restAgain)
        const p2end = (await cardView(tx, T3.transferNumber)).rows.find((r) => r.bundleId === B3.id)!
        check('P2 … and the row has nothing left to take, its two entries shown', p2end.inHand === 0 && p2end.pending === 0 && p2end.earlier.filter((e) => e.part === 'work').length === 2, p2end)

        // ── The lay sheet (P21, P22) ──
        const issue = await tx.cuttingOrder.create({
          data: { cutOrderNumber: `ZZ-CUTP-${stamp}`, moId: mo.id, plannedPieces: 20, status: 'PENDING', cutterName: C1.name, fabricItemId: fabric.id, moLineId: all[0].moLineId, ratio: 'A1 B1' },
        })
        const byCutter = await pkg(`PK-ZPC${stamp}`, fabric.id, { kind: 'CONTRACTOR', id: C1.id })
        const elsewhere = await pkg(`PK-ZPE${stamp}`, fabric.id, { kind: 'CONTRACTOR', id: C2.id })
        const sheet = await laySheetData(tx, issue.id)
        const codes = sheet.rolls.map((r) => r.code)
        check('the lay sheet lists the rolls the cutter may lay: held by the cutter or by cutting', codes.includes(byCutter.code) && codes.includes(ownRoll.code) && !codes.includes(elsewhere.code), codes)
        check('… with the order’s sizes to fill in', sheet.sizes.length >= 2 && sheet.cut.number === issue.cutOrderNumber)
        const p21 = await previewLay(tx, mo.id, laySchema.parse({ moLineId: all[0].moLineId, markerLength: 1, contractorId: C1.id, sizes: [{ sizeId: SA.id, perPly: 1 }], rolls: [{ packageId: elsewhere.id, plies: 1 }] }), { issueId: issue.id })
        check('P21 a roll laid that is not on the sheet must be held by that cutter or by cutting', p21.problems.some((m: string) => m.includes(elsewhere.code) && m.includes('held by')), p21.problems)
        const p22 = await findSticker(tx, byCutter.code)
        check('P22 an end-bit whose sticker came off is found again by its PK number, the same code', JSON.stringify(p22).includes(byCutter.code))

        throw ROLLBACK
      },
      { timeout: 600_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) {
      console.log(e)
      fail++
    }
  }
  console.log(`\n${pass} passed, ${fail} failed`)
  await prisma.$disconnect()
  process.exit(fail ? 1 : 0)
}

main()
