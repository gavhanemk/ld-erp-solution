/**
 * Opening work in progress on the production floor (docs/superpowers/specs/
 * 2026-12-15-opening-wip-on-floor-design.md §7, §11), Task 1. On a database
 * on this machine only, in one transaction that is rolled back. From apps/api:
 *
 *   npx tsx ../../tools/check-opening-floor.ts
 *
 * Section `ledger`: the OPENING floor event — it only adds pieces at a stage,
 * is left out of Floor Performance's "how entries were made", and counts as
 * cut in WIP Reconciliation.
 *
 * Section `figures`: opening pieces count as having passed every stage before
 * their own — as cut, as received, done and sent on there, and as through
 * those stages for sending to the last one — and the order starts on the
 * opening date.
 *
 * Section `place` (Task 3): which order each opening row goes on (spec §6) and
 * how it is placed (§7), one check per rule of §6 and row of §12 — the way and
 * the "Goes to" words, or the exact refusal words — and the figures, material
 * plan, plan lock and cutting rule that follow from placing.
 */
import { prisma } from '../packages/database/src/index'
import { createSalesOrderSchema, prepareOrder } from '../apps/api/src/routes/sales.routes'
import { createMo, createMoSchema, moEditBlock, releaseMo } from '../apps/api/src/routes/production.routes'
import { applyRouting } from '../apps/api/src/services/route.service'
import { destinationsOf, figuresFrom, stepFigures, syncProgress } from '../apps/api/src/services/floor.service'
import { postEvent } from '../apps/api/src/services/wip.service'
import { planOpeningFloor, placeOpeningFloor, type OpeningFloorRow } from '../apps/api/src/services/openingFloor.service'
import { materialPlan } from '../apps/api/src/services/manufacturing.service'
import { createCutting, cuttingSchema } from '../apps/api/src/services/cutting.service'
import { boardCards } from '../apps/api/src/services/jobCard.service'
import { defaultBrand } from '../apps/api/src/lib/brandRules'
import { runningPart } from '../apps/api/src/lib/brandNumber'
import { resolveSection } from '../apps/api/src/reports/sections'
import { floorPerformance } from '../apps/api/src/reports/definitions/floor-performance'
import { wipReconciliation } from '../apps/api/src/reports/definitions/wip-reconciliation'
import { istDayEnd, istDayStart } from '../apps/api/src/reports/definitions/shared'
import { ROW_CAP } from '../apps/api/src/reports/types'
import { daysIn } from '../apps/api/src/services/sticker/floorDays'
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
  const style = await prisma.style.findFirstOrThrow({ where: { sizeGroup: { sizes: { some: {} } } }, include: { sizeGroup: { include: { sizes: true } } } })
  const sizes = [...style.sizeGroup!.sizes].sort((a, b) => a.sequence - b.sequence)
  const S = sizes[0]
  const fgTemplate = await prisma.item.findFirstOrThrow({ where: { type: 'FINISHED_GOOD', isActive: true } })
  // A database whose finished goods carry no GST rate (a copy of live): the test item takes one of its rates.
  const anyRate = fgTemplate.taxRateId ? null : await prisma.taxRate.findFirst({ orderBy: { rate: 'desc' }, select: { id: true } })
  const cust = await prisma.customer.findFirstOrThrow({ where: { isActive: true, isBlacklisted: false, NOT: { name: { contains: 'vhagar', mode: 'insensitive' } }, OR: [{ shippingStateCode: { not: null } }, { billingStateCode: { not: null } }] } })
  const brand = await prisma.brand.findFirst({ where: { isActive: true, type: 'LD_COTTON_MILLS', NOT: { name: { contains: 'vhagar', mode: 'insensitive' } } }, orderBy: { name: 'asc' } })
  const company = await prisma.company.findFirstOrThrow({ select: { id: true } })
  const user = await prisma.user.findFirstOrThrow({ where: { status: 'ACTIVE' } })
  const cutOp = await prisma.operation.findFirstOrThrow({ where: { kind: 'CUTTING', isActive: true } })
  const sewOp = await prisma.operation.findFirstOrThrow({ where: { kind: 'STITCHING', isActive: true } })
  const washDept = await prisma.department.findFirstOrThrow({ where: { isActive: true, id: { notIn: [sewOp.departmentId, cutOp.departmentId] } } })
  // Section place: a process not on the test route, a size of another size run, material to issue, a store.
  const offRouteDept = await prisma.department.findFirstOrThrow({ where: { isActive: true, id: { notIn: [sewOp.departmentId, cutOp.departmentId, washDept.id] } } })
  const foreignSize = await prisma.size.findFirst({ where: { sizeGroupId: { not: style.sizeGroupId! } } })
  const raw = await prisma.item.findFirstOrThrow({ where: { isActive: true, type: 'RAW_MATERIAL' }, orderBy: { code: 'asc' } })
  const store = await prisma.warehouse.findFirstOrThrow({ where: { isActive: true } })
  const jobWorker = await prisma.supplier.findFirst({ select: { id: true, name: true } })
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
        const washing = await tx.operation.findFirst({ where: { kind: 'FINISHING', departmentId: washDept.id, isActive: true } })
          ?? await tx.operation.create({
            data: { departmentId: washDept.id, code: `ZZOW${stamp}`.slice(0, 20), name: `ZZ Opening washing ${stamp}`, kind: 'FINISHING', smv: 0, jobWorkRate: 0 },
          })
        // Its own stitching operation, not the shared one every real order uses: its stage name
        // is unique to this run, so "no OPENING row at this stage" cannot be mistaken for "no
        // floor activity today, database-wide" on a shared, actively-used database (lderp_demo).
        const stitch = await tx.operation.create({
          data: { departmentId: sewOp.departmentId, code: `ZZOS${stamp}`.slice(0, 20), name: `ZZ Opening stitching ${stamp}`, kind: 'STITCHING', smv: 0, jobWorkRate: 0 },
        })
        const brandId = brand?.id ?? (await tx.brand.create({ data: { companyId: company.id, name: `ZZ Opening ${stamp}`, code: `ZZ${stamp.slice(-4)}`, docPrefix: `ZZ${stamp.slice(-2)}`, type: 'LD_COTTON_MILLS' } })).id
        const color = `ZZ Opening ${stamp}`
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: color } } })
        await approvedBom(tx, style.id, color)
        const fg = await tx.item.create({
          data: { code: `ZZ-FGO-${stamp}`, name: 'Opening floor test shirt', type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 250, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId ?? anyRate?.id ?? null },
        })
        const routing = await tx.routing.create({
          data: {
            code: `ZZ-RTO-${stamp}`,
            name: `ZZ-RTO-${stamp}`,
            styleId: style.id,
            steps: {
              create: [
                { sequence: 1, operationId: cutOp.id, departmentId: cutOp.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false },
                { sequence: 2, operationId: stitch.id, departmentId: stitch.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false },
                { sequence: 3, operationId: washing.id, departmentId: washing.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false },
              ],
            },
          },
        })
        // A confirmed sales order for `qty` pieces of size S, and its production order on the test route, released.
        const releasedMo = async (tag: string, qty: number, of: { itemId: string; colour: string } = { itemId: fg.id, colour: color }) => {
          const { header, lines } = await prepareOrder(tx, createSalesOrderSchema.parse({ customerId: cust.id, brandId, lines: [{ itemId: of.itemId, color: of.colour, totalQty: qty, unitPrice: 300, sizes: [{ sizeId: S.id, qty }] }] }))
          const so = await tx.salesOrder.create({ data: { ...header, soNumber: `ZZ-SO${tag}-${stamp}`, status: 'CONFIRMED', createdById: user.id, lines: { create: lines } }, include: { lines: true } })
          const draft = await createMo(tx, createMoSchema.parse({ soId: so.id, lines: [{ soLineId: so.lines[0].id, sizes: [{ sizeId: S.id, qty }] }] }), user.id)
          await applyRouting(tx, draft.id, routing.id)
          const released = await releaseMo(tx, draft.id)
          return { mo: released, steps: await tx.mOStep.findMany({ where: { moId: released.id }, orderBy: { sequence: 'asc' } }) }
        }
        const { mo, steps: [, stitching] } = await releasedMo('O', 30)
        const moLineId = mo.lines[0].id

        // ── The opening cut: a cutting order flagged isOpening, completed outright, with one bundle. ──
        const openingCut = await tx.cuttingOrder.create({
          data: { cutOrderNumber: `ZZ-OPC-${stamp}`, moId: mo.id, moLineId, plannedPieces: 10, status: 'COMPLETED', isOpening: true },
        })
        const bundle = await tx.productionBundle.create({
          data: { code: `ZZ-OPB-${stamp}`, bundleNo: 1, moId: mo.id, moLineId, cuttingOrderId: openingCut.id, sizeId: S.id, qty: 10 },
        })
        const held = async (bundleId: string, stepId: string, bucket: 'WIP' | 'DONE' | 'DAMAGED' | 'SHORT' | 'REWORK') =>
          (await tx.wipEntry.aggregate({ where: { bundleId, stepId, bucket, vendorId: null }, _sum: { qty: true } }))._sum.qty ?? 0

        // ── section ledger ──
        await postEvent(tx, {
          moId: mo.id,
          type: 'OPENING',
          stepId: stitching.id,
          createdById: user.id,
          contractorId: null,
          cuttingOrderId: openingCut.id,
          moves: [{ stepId: stitching.id, bundleId: bundle.id, bucket: 'WIP', qty: 10 }],
        })
        check('OPENING adds pieces at a stage', (await held(bundle.id, stitching.id, 'WIP')) === 10)

        const takeOut = await refused(() =>
          postEvent(tx, {
            moId: mo.id,
            type: 'OPENING',
            stepId: stitching.id,
            createdById: user.id,
            contractorId: null,
            moves: [{ stepId: stitching.id, bundleId: bundle.id, bucket: 'WIP', qty: -1 }],
          }),
        )
        check('OPENING never takes pieces out', takeOut.code === 'UNBALANCED', takeOut)

        const entries = resolveSection(floorPerformance, { section: 'entries' }).def
        const howRows = (await entries.run({ prisma, tx, params: { from: today, to: today }, rowCap: ROW_CAP })).rows
        const mine = howRows.filter((r) => r.stage === stitching.name)
        // The stage is this run's own (a fresh ZZ stitching operation), so a row here could only be
        // the OPENING event just posted. A control query without OPENING among the excluded types
        // confirms that event is there to find in range — so the report's own exclusion, not an
        // empty database, is what keeps it off "How Entries Were Made".
        const inclusive = await tx.wipEvent.count({
          where: { stepId: stitching.id, createdAt: { gte: istDayStart(today), lte: istDayEnd(today) }, reversedAt: null, type: { notIn: ['REVERSAL', 'CUT'] } },
        })
        check(
          'floor performance does not count OPENING, though an inclusive count of the same stage and day finds it',
          mine.length === 0 && inclusive === 1,
          { mine, inclusive },
        )

        const recon = (await wipReconciliation.run({ prisma, tx, params: { which: 'all' }, rowCap: ROW_CAP })).rows
        const row = recon.find((r) => r.mo === mo.moNumber)
        check('WIP reconciliation counts opening pieces as cut', row?.cut === 10, row)

        // ── section figures ──
        // An order of 16 with no cutting: B1's 10 placed at Stitching (in hand), B2's 6 at Cutting
        // (done there, ready to send on), both dated the opening date.
        const f = await releasedMo('F', 16)
        const [fCut, fStitch, fWash] = f.steps
        const fLineId = f.mo.lines[0].id
        const fOpening = await tx.cuttingOrder.create({
          data: { cutOrderNumber: `ZZ-OPF-${stamp}`, moId: f.mo.id, moLineId: fLineId, plannedPieces: 16, status: 'COMPLETED', isOpening: true },
        })
        const openingBundle = (no: number, qty: number) =>
          tx.productionBundle.create({ data: { code: `ZZ-OPF-${stamp}-B${no}`, bundleNo: no, moId: f.mo.id, moLineId: fLineId, cuttingOrderId: fOpening.id, sizeId: S.id, qty } })
        const B1 = await openingBundle(1, 10)
        const B2 = await openingBundle(2, 6)
        const openedOn = new Date('2026-04-01T00:00:00.000Z')
        const place = (stepId: string, bundleId: string, bucket: 'WIP' | 'DONE', qty: number) =>
          postEvent(tx, {
            moId: f.mo.id,
            type: 'OPENING',
            stepId,
            eventDate: openedOn,
            createdById: user.id,
            contractorId: null,
            cuttingOrderId: fOpening.id,
            moves: [{ stepId, bundleId, bucket, qty }],
          })
        await place(fStitch.id, B1.id, 'WIP', 10)
        await place(fCut.id, B2.id, 'DONE', 6)
        await syncProgress(tx, f.mo.id)

        const figs = await stepFigures(tx, f.mo.id, f.steps, f.mo.totalPlannedQty)
        const cuttingFig = figs.find((x) => x.stepId === fCut.id)!
        const stitchingFig = figs.find((x) => x.stepId === fStitch.id)!
        // A cutting stage's figures carry its cut as `received` (figuresFrom: received = cut there),
        // and its yet-to-come is the plan less that cut.
        check('opening pieces count as cut', cuttingFig.received === 16 && cuttingFig.yetToCome === 0, cuttingFig)
        check('opening at cutting counts once', cuttingFig.received === 16 && cuttingFig.completed === 16, cuttingFig)
        check('pieces placed past cutting read as sent on from it', cuttingFig.sentOn === 10 && cuttingFig.waiting === 6, cuttingFig)
        check('earlier stages read as passed', stitchingFig.received === 10 && stitchingFig.yetToCome === 6 /* B2 still to come */, stitchingFig)
        const started = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: f.mo.id }, select: { actualStartDate: true, progress: true } })
        check('the MO starts on the opening date', started.actualStartDate?.getTime() === openedOn.getTime() && started.progress !== 'NOT_STARTED', started)

        const route = { id: f.mo.id, steps: f.steps }
        const toWash = (await destinationsOf(tx, route, fStitch.id)).find((d) => d.step.id === fWash.id)
        check('an opening bundle at Stitching can be sent to the last stage', toWash?.caps[B1.id] === 10, toWash)
        const toStitch = (await destinationsOf(tx, route, fCut.id)).find((d) => d.step.id === fStitch.id)
        check('an opening bundle at Cutting goes to Stitching', toStitch?.caps[B2.id] === 6, toStitch)
        check('an opening bundle past cutting is not offered from cutting again', toStitch?.caps[B1.id] === 0, toStitch)

        // B-grade opening pieces at a stage are set aside there: later stages do not wait for them.
        const gradedHeld = [
          { stepId: fStitch.id, bucket: 'B_GRADE' as const, vendorId: null, qty: 4 },
          { stepId: fStitch.id, bucket: 'WIP' as const, vendorId: null, qty: 6 },
        ]
        const graded = figuresFrom(f.steps, 10, gradedHeld, {
          ins: [
            { stepId: fStitch.id, bucket: 'B_GRADE', eventType: 'OPENING', qty: 4 },
            { stepId: fStitch.id, bucket: 'WIP', eventType: 'OPENING', qty: 6 },
          ],
          outs: [],
        })
        const gradedAt = (id: string) => graded.find((x) => x.stepId === id)!
        check(
          'B-grade opening pieces are not expected at later stages',
          gradedAt(fStitch.id).bGrade === 4 && gradedAt(fStitch.id).received === 10 && gradedAt(fWash.id).yetToCome === 6,
          graded,
        )

        // ── section place ──
        // The test route: cutting, this run's own stitching, washing — three departments, so a row's
        // process names one stage. The style has two more colours (one with no approved BOM), a
        // finished item for each, and no brand of its own unless a check gives it one.
        if (cutOp.departmentId === sewOp.departmentId) throw new Error('test data: cutting and stitching share a department')
        const S2 = sizes[1]
        if (!S2) throw new Error('test data: the style needs two sizes')
        const [atCut, atSew, atWash] = [cutOp.departmentId, sewOp.departmentId, washDept.id]
        const routeWords = `${cutOp.name} → ${stitch.name} → ${washing.name}`
        const color2 = `ZZ Opening 2 ${stamp}`
        const color3 = `ZZ Opening 3 ${stamp}`
        const color4 = `ZZ Opening 4 ${stamp}`
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: [color2, color3, color4] }, brandId: null } })
        await approvedBom(tx, style.id, color2)
        await approvedBom(tx, style.id, color4)
        for (const [c, tag] of [[color2, '2'], [color3, '3']]) {
          await tx.item.create({
            data: { code: `ZZ-FGO${tag}-${stamp}`, name: 'Opening floor test shirt', type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color: c, standardRate: 250, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId ?? anyRate?.id ?? null },
          })
        }
        const brandB = await tx.brand.create({ data: { companyId: company.id, name: `ZZ Opening B ${stamp}`, code: `ZB${stamp.slice(-5)}`, docPrefix: `ZB${stamp.slice(-3)}`, type: 'LD_COTTON_MILLS' } })
        const entry1 = await tx.openingStock.create({ data: { number: `ZZ-OPS1-${stamp}`, createdById: user.id } })
        const entry2 = await tx.openingStock.create({ data: { number: `ZZ-OPS2-${stamp}`, createdById: user.id } })
        let rowNo = 0
        const opening = (o: Partial<OpeningFloorRow>): OpeningFloorRow => {
          rowNo += 1
          return {
            key: `r${rowNo}`, rowNo, styleId: style.id, colour: color, itemId: fg.id, sizeId: S.id, qty: 10, departmentId: atSew, unitWarehouseId: null,
            status: 'OK', orderRef: null, brandId, ownerCustomerId: null, ownership: 'OWNED', bundleRef: null, openingDate: openedOn, ...o,
          }
        }
        const plan1 = async (r: OpeningFloorRow) => (await planOpeningFloor(tx, [r])).get(r.key)!
        const words = (p: { problems: string[] }) => p.problems[0] ?? ''
        const moOf = (id: string) => tx.manufacturingOrder.findUniqueOrThrow({ where: { id }, include: { lines: { include: { sizes: true } }, steps: { orderBy: { sequence: 'asc' } } } })
        const stepNamed = (mo: Awaited<ReturnType<typeof moOf>>, name: string) => mo.steps.find((s) => s.name === name)!
        const sitting = async (bundleId: string, stepId: string, bucket: 'WIP' | 'DONE' | 'REJECTED' | 'B_GRADE') =>
          (await tx.wipEntry.aggregate({ where: { bundleId, stepId, bucket, vendorId: null }, _sum: { qty: true } }))._sum.qty ?? 0

        // §6.4: an empty reference makes a direct MO for opening.
        const rEmpty = opening({ bundleRef: 'OLD-B1' })
        const pEmpty = await plan1(rEmpty)
        check(
          'empty reference → a new opening MO',
          pEmpty.goesTo?.way === 'NEW_OPENING_MO' && pEmpty.goesTo.label === 'New production order (opening)' && pEmpty.goesTo.moId === null && pEmpty.goesTo.stepName === stitch.name && !pEmpty.problems.length,
          pEmpty,
        )
        const placedEmpty = await placeOpeningFloor(tx, [rEmpty], entry1, user.id)
        const m1 = await moOf(placedEmpty.mos[0].id)
        const b1 = placedEmpty.placed.get(rEmpty.key)!
        const b1Row = await tx.productionBundle.findUniqueOrThrow({ where: { id: b1.bundleId }, include: { cuttingOrder: true } })
        check(
          'placed: purpose STOCK, no old reference, released, made by the entry',
          placedEmpty.mos.length === 1 && placedEmpty.mos[0].made && m1.purpose === 'STOCK' && m1.openingRef === null && m1.status === 'RELEASED' && m1.openingEntryId === entry1.id && m1.brandId === brandId,
          { mos: placedEmpty.mos, purpose: m1.purpose, openingRef: m1.openingRef, status: m1.status, openingEntryId: m1.openingEntryId },
        )
        check('placed: a job card, the plan and the cut total are the pieces', (await tx.jobCard.count({ where: { moId: m1.id } })) === 1 && m1.totalCutQty === 10 && m1.totalPlannedQty === 10, m1)
        check(
          'placed: one bundle with its old reference, on an opening cut of its own number',
          b1Row.oldRef === 'OLD-B1' && b1Row.qty === 10 && b1.code === `${m1.moNumber}-B001` && b1.moId === m1.id &&
            b1Row.cuttingOrder.isOpening && b1Row.cuttingOrder.status === 'COMPLETED' && b1Row.cuttingOrder.actualPieces === 10 && b1Row.cuttingOrder.cutOrderNumber === `OPEN/${runningPart(m1.moNumber)}/01`,
          { b1, cut: b1Row.cuttingOrder },
        )
        const ev1 = await tx.wipEvent.findFirst({ where: { moId: m1.id, type: 'OPENING' } })
        check(
          'placed: OPENING at its stage, in hand, dated the opening date, with no contractor',
          (await sitting(b1.bundleId, stepNamed(m1, stitch.name).id, 'WIP')) === 10 && ev1?.stepId === stepNamed(m1, stitch.name).id && ev1.eventDate.getTime() === openedOn.getTime() && ev1.contractorId === null,
          ev1,
        )
        check('placed: no stock-ledger row for the garment', (await tx.stockLedger.count({ where: { itemId: fg.id } })) === 0)
        check(
          "placed: the bundle is linked to its opening cut, as a lay's bundles are (trace)",
          (await tx.traceLink.count({ where: { parentKind: 'LAY', parentCode: b1Row.cuttingOrder.cutOrderNumber, childKind: 'BUNDLE', childCode: b1.code, eventType: 'BUNDLE', eventId: b1.bundleId, reversedAt: null } })) === 1,
        )

        // §6.4 and §6.3: an unknown reference makes an opening MO that keeps it; the same reference
        // later (another entry, same brand and customer) grows that MO.
        const ref = `ZZORD-${stamp}`
        const rRef = opening({ orderRef: ref, qty: 6 })
        const pRef = await plan1(rRef)
        check('unknown reference → a new opening MO', pRef.goesTo?.way === 'NEW_OPENING_MO' && pRef.goesTo.label === `New production order (opening) · ref ${ref}`, pRef)
        const mRef = await moOf((await placeOpeningFloor(tx, [rRef], entry1, user.id)).mos[0].id)
        check('… which keeps the reference as its old order reference', mRef.openingRef === ref && mRef.openingEntryId === entry1.id, { openingRef: mRef.openingRef })
        const rGrowNew = opening({ orderRef: `  ${ref.toLowerCase()} `, colour: color2, qty: 4, departmentId: atWash })
        const rGrowSame = opening({ orderRef: ref, sizeId: S2.id, qty: 3 })
        const pGrow = await planOpeningFloor(tx, [rGrowNew, rGrowSame])
        const [g1, g2] = [pGrow.get(rGrowNew.key)!, pGrow.get(rGrowSame.key)!]
        check(
          'the same reference again → that opening MO grows',
          g1.goesTo?.way === 'GROW_OPENING_MO' && g1.goesTo.moId === mRef.id && g1.goesTo.label === `${mRef.moNumber} (opening, adds to it) · ${washing.name}` &&
            g2.goesTo?.way === 'GROW_OPENING_MO' && g2.goesTo.moId === mRef.id && g2.goesTo.label === `${mRef.moNumber} (opening, adds to it) · ${stitch.name}`,
          [g1, g2],
        )
        const placedGrow = await placeOpeningFloor(tx, [rGrowNew, rGrowSame], entry2, user.id)
        const mGrown = await moOf(mRef.id)
        const [line1, line2] = [mGrown.lines.find((l) => l.color === color), mGrown.lines.find((l) => l.color === color2)]
        check(
          '… a new line for a new colour, more pieces on the same colour, the plan the sum of its lines',
          placedGrow.mos.length === 1 && placedGrow.mos[0].id === mRef.id && !placedGrow.mos[0].made && mGrown.lines.length === 2 && line2?.totalQty === 4 &&
            line1?.totalQty === 9 && line1.sizes.find((z) => z.sizeId === S2.id)?.qty === 3 && mGrown.totalPlannedQty === 13 && mGrown.totalCutQty === 13,
          mGrown,
        )
        check("… a job card for the new line, and it stays the first entry's order", (await tx.jobCard.count({ where: { moId: mGrown.id } })) === 2 && mGrown.openingEntryId === entry1.id)

        // Review focus 1: the same old reference under another brand is another order.
        const rOther = opening({ orderRef: ref, brandId: brandB.id, qty: 2 })
        const pOther = await plan1(rOther)
        const placedOther = await placeOpeningFloor(tx, [rOther], entry2, user.id)
        check('separate MO for another brand', pOther.goesTo?.way === 'NEW_OPENING_MO' && placedOther.mos[0].id !== mRef.id && (await moOf(placedOther.mos[0].id)).brandId === brandB.id, pOther)

        // Ruling 15 Dec: an opening MO's own number is taken as its old reference would be — it grows,
        // under the same brand and customer rules.
        const rOwn = opening({ orderRef: m1.moNumber, qty: 5 })
        const pOwn = await plan1(rOwn)
        check("an opening MO's own number → it grows", pOwn.goesTo?.way === 'GROW_OPENING_MO' && pOwn.goesTo.moId === m1.id && pOwn.goesTo.label === `${m1.moNumber} (opening, adds to it) · ${stitch.name}`, pOwn)
        const placedOwn = await placeOpeningFloor(tx, [rOwn], entry2, user.id)
        const m1Grown = await moOf(m1.id)
        check(
          '… adding to it',
          placedOwn.mos.length === 1 && placedOwn.mos[0].id === m1.id && !placedOwn.mos[0].made && m1Grown.totalPlannedQty === 15 && m1Grown.totalCutQty === 15 &&
            m1Grown.openingEntryId === entry1.id && placedOwn.placed.get(rOwn.key)?.code === `${m1.moNumber}-B002`,
          { mos: placedOwn.mos, planned: m1Grown.totalPlannedQty, cut: m1Grown.totalCutQty },
        )
        const pOwnOther = await plan1(opening({ orderRef: mRef.moNumber, brandId: brandB.id, qty: 1 }))
        check("… under another brand it goes as its old reference would: to that brand's order", pOwnOther.goesTo?.way === 'GROW_OPENING_MO' && pOwnOther.goesTo.moId === placedOther.mos[0].id, pOwnOther)

        // §6.4 brand: the row's; empty, the style's; the style without one, the default own brand.
        await tx.style.update({ where: { id: style.id }, data: { brandId: brandB.id } })
        const placedStyleBrand = await placeOpeningFloor(tx, [opening({ orderRef: `ZZSB-${stamp}`, brandId: null, qty: 2 })], entry2, user.id)
        await tx.style.update({ where: { id: style.id }, data: { brandId: null } })
        const placedDefault = await placeOpeningFloor(tx, [opening({ orderRef: `ZZDB-${stamp}`, brandId: null, qty: 2 })], entry2, user.id)
        check("brand empty → the style's brand", (await moOf(placedStyleBrand.mos[0].id)).brandId === brandB.id)
        check('… a style without one → the default own brand', (await moOf(placedDefault.mos[0].id)).brandId === (await defaultBrand(tx)).id)

        // §6.4 purpose: a customer given makes it the customer's; their own material makes it job work.
        const mCust = await moOf((await placeOpeningFloor(tx, [opening({ orderRef: `ZZC-${stamp}`, ownerCustomerId: cust.id, qty: 2 })], entry2, user.id)).mos[0].id)
        const mJw = await moOf((await placeOpeningFloor(tx, [opening({ orderRef: `ZZJ-${stamp}`, ownerCustomerId: cust.id, ownership: 'CUSTOMER', qty: 2 })], entry2, user.id)).mos[0].id)
        check('customer given → purpose CUSTOMER', mCust.purpose === 'CUSTOMER' && mCust.customerId === cust.id && !mCust.isJobWork, { purpose: mCust.purpose, jw: mCust.isJobWork })
        check("customer's material → job work", mJw.purpose === 'CUSTOMER' && mJw.customerId === cust.id && mJw.isJobWork, { purpose: mJw.purpose, jw: mJw.isJobWork })

        // §6.1: an MO number → that MO (way b), within its room. It started cutting after go-live
        // (a later start date), so the opening date moves its start back.
        const moP = (await releasedMo('P', 30)).mo
        await tx.manufacturingOrder.update({ where: { id: moP.id }, data: { actualStartDate: new Date('2026-06-01T00:00:00.000Z') } })
        const rP = opening({ orderRef: `  ${moP.moNumber.toLowerCase()} `, qty: 18 })
        const pP = await plan1(rP)
        check('an MO number → that MO (made before)', pP.goesTo?.way === 'EXISTING_MO' && pP.goesTo.moId === moP.id && pP.goesTo.label === `${moP.moNumber} (made before) · ${stitch.name}`, pP)
        const placedP = await placeOpeningFloor(tx, [rP], entry2, user.id)
        const mP = await moOf(moP.id)
        check(
          '… placed on it: no new MO, not marked as made by the entry, the cut total up by the pieces',
          placedP.mos.length === 1 && placedP.mos[0].id === moP.id && !placedP.mos[0].made && mP.openingEntryId === null && mP.totalCutQty === 18 && mP.totalPlannedQty === 30,
          { mos: placedP.mos, openingEntryId: mP.openingEntryId, cut: mP.totalCutQty },
        )
        check('an opening dated earlier moves the start date back', mP.actualStartDate?.getTime() === openedOn.getTime(), mP.actualStartDate)
        check('no room: "only N left to place"', words(await plan1(opening({ orderRef: moP.moNumber, qty: 13 }))) === `${moP.moNumber} has only 12 of size ${S.code} left to place`)
        check('an MO with no line for the colour is refused', words(await plan1(opening({ orderRef: moP.moNumber, colour: color2 }))) === `${moP.moNumber} has no line for ${style.code} in ${color2}.`)
        check('size not on the line is refused', words(await plan1(opening({ orderRef: moP.moNumber, sizeId: S2.id }))) === `${moP.moNumber} has no size ${S2.code} on ${style.code} in ${color}.`)
        if (foreignSize) {
          check("a size not on the style's size run is refused", words(await plan1(opening({ sizeId: foreignSize.id }))) === `Size ${foreignSize.code} is not in ${style.code}'s size run.`)
        }
        check(
          "a stage not on the MO's route is refused, naming the route",
          words(await plan1(opening({ orderRef: moP.moNumber, departmentId: offRouteDept.id }))) === `${offRouteDept.name} is not on ${moP.moNumber}'s route (${routeWords}).`,
        )
        const moR = (await releasedMo('R', 10)).mo
        const onR = async () => words(await plan1(opening({ orderRef: moR.moNumber, qty: 1 })))
        await tx.manufacturingOrder.update({ where: { id: moR.id }, data: { heldAt: new Date(), holdReason: 'ZZ buyer query' } })
        check('an MO on hold is refused', (await onR()) === `${moR.moNumber} is on hold (ZZ buyer query): resume it first.`)
        await tx.manufacturingOrder.update({ where: { id: moR.id }, data: { heldAt: null, holdReason: null, status: 'CLOSED' } })
        check('a closed MO is refused', (await onR()) === `${moR.moNumber} is closed, so nothing more goes on it.`)
        await tx.manufacturingOrder.update({ where: { id: moR.id }, data: { status: 'COMPLETED' } })
        check('a completed MO is refused', (await onR()) === `${moR.moNumber} is completed, so nothing more goes on it.`)
        await tx.manufacturingOrder.update({ where: { id: moR.id }, data: { status: 'DRAFT' } })
        check('a draft MO is refused', (await onR()) === `${moR.moNumber} is still a draft: release it first.`)

        // §6.2: a sales order number.
        const soP = (await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: moP.id }, select: { so: { select: { id: true, soNumber: true, lines: { select: { id: true } } } } } })).so!
        const viaSo = await plan1(opening({ orderRef: soP.soNumber, qty: 1 }))
        check('an SO with one MO for the colour → that MO', viaSo.goesTo?.way === 'EXISTING_MO' && viaSo.goesTo.moId === moP.id, viaSo)
        await createMo(tx, createMoSchema.parse({ soId: soP.id, lines: [{ soLineId: soP.lines[0].id, sizes: [{ sizeId: S.id, qty: 5 }] }] }), user.id)
        check('an SO with two MOs for the colour is refused', words(await plan1(opening({ orderRef: soP.soNumber, qty: 1 }))) === `${soP.soNumber} has several production orders for this colour; give the MO number`)
        const soNew = await prepareOrder(
          tx,
          createSalesOrderSchema.parse({ customerId: cust.id, brandId, lines: [{ itemId: fg.id, color, totalQty: 35, unitPrice: 300, sizes: [{ sizeId: S.id, qty: 20 }, { sizeId: S2.id, qty: 15 }] }] }),
        )
        const soN = await tx.salesOrder.create({ data: { ...soNew.header, soNumber: `ZZ-SON-${stamp}`, status: 'CONFIRMED', createdById: user.id, lines: { create: soNew.lines } }, include: { lines: true } })
        check('an SO line with no room for the size is refused', words(await plan1(opening({ orderRef: soN.soNumber, qty: 21 }))) === `${soN.soNumber} has only 20 of size ${S.code} left to plan`)
        const rN = opening({ orderRef: soN.soNumber, qty: 8 })
        const pN = await plan1(rN)
        check('an SO with no MO for the colour → a new MO for it', pN.goesTo?.way === 'NEW_FROM_SO' && pN.goesTo.label === `New production order for ${soN.soNumber}` && pN.goesTo.moId === null, pN)
        const placedN = await placeOpeningFloor(tx, [rN], entry2, user.id)
        const mN = await moOf(placedN.mos[0].id)
        const nLine = mN.lines[0]
        check(
          "… linked to the SO, planned as the line's unplanned sizes, made by the entry",
          placedN.mos[0].made && mN.soId === soN.id && nLine?.soLineId === soN.lines[0].id && nLine.sizes.find((z) => z.sizeId === S.id)?.qty === 20 &&
            nLine.sizes.find((z) => z.sizeId === S2.id)?.qty === 15 && mN.totalPlannedQty === 35 && mN.totalCutQty === 8 && mN.openingEntryId === entry2.id && mN.status === 'RELEASED',
          mN,
        )
        check('… the rest of the line still to cut', words(await plan1(opening({ orderRef: mN.moNumber, qty: 13 }))) === `${mN.moNumber} has only 12 of size ${S.code} left to place`)
        const pNown = await plan1(opening({ orderRef: mN.moNumber, qty: 1 }))
        check("… and it stays the sales order's: by its number it takes pieces within its room, it does not grow", pNown.goesTo?.way === 'EXISTING_MO' && pNown.goesTo.moId === mN.id, pNown)

        // A number that is both a sales order's and a production order's (ruling, 15 Dec 2026): refused as it
        // is; "MO …" or "SO …" in front says which. A sales order numbered as MO P is made for it, and rolled
        // back after, so the checks below still find MO P by its number alone.
        await tx.$executeRawUnsafe('SAVEPOINT clash')
        const soClash = await prepareOrder(tx, createSalesOrderSchema.parse({ customerId: cust.id, brandId, lines: [{ itemId: fg.id, color, totalQty: 20, unitPrice: 300, sizes: [{ sizeId: S.id, qty: 20 }] }] }))
        const both = await tx.salesOrder.create({ data: { ...soClash.header, soNumber: moP.moNumber, status: 'CONFIRMED', createdById: user.id, lines: { create: soClash.lines } }, select: { soNumber: true } })
        check(
          'a number of both a sales order and a production order is refused, saying how to write it',
          words(await plan1(opening({ orderRef: ` ${moP.moNumber} `, qty: 1 }))) === `${moP.moNumber} is the number of both a sales order and a production order. Write it as MO ${moP.moNumber} or SO ${moP.moNumber}.`,
        )
        const asMo = await plan1(opening({ orderRef: `MO ${moP.moNumber}`, qty: 1 }))
        check('"MO <number>" → the production order', asMo.goesTo?.way === 'EXISTING_MO' && asMo.goesTo.moId === moP.id && asMo.goesTo.label === `${moP.moNumber} (made before) · ${stitch.name}`, asMo)
        const asMoTight = await plan1(opening({ orderRef: `mo${moP.moNumber.toLowerCase()}`, qty: 1 }))
        check('"mo<number>", any case, no space → the production order', asMoTight.goesTo?.way === 'EXISTING_MO' && asMoTight.goesTo.moId === moP.id, asMoTight)
        const asSo = await plan1(opening({ orderRef: `so ${moP.moNumber.toLowerCase()}`, qty: 1 }))
        check('"so <number>" → the sales order\'s way: a new MO from it', asSo.goesTo?.way === 'NEW_FROM_SO' && asSo.goesTo.label === `New production order for ${both.soNumber}`, asSo)
        await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT clash')
        const oldSo = await plan1(opening({ orderRef: `SO-OLD-${stamp}`, qty: 1 }))
        check('an old order number that begins with SO, matching no sales order, is an old reference as typed', oldSo.goesTo?.way === 'NEW_OPENING_MO' && oldSo.goesTo.label === `New production order (opening) · ref SO-OLD-${stamp}`, oldSo)
        check('a number of only one kind goes as before', (await plan1(opening({ orderRef: moP.moNumber, qty: 1 }))).goesTo?.moId === moP.id)

        // §6 release rule and §12: no approved BOM; no route; a process not on the style's route.
        check(
          'a colour without an approved BOM is refused',
          words(await plan1(opening({ orderRef: `ZZNB-${stamp}`, colour: color3 }))) === `${style.code} in ${color3} has no approved BOM. Approve one in Masters → Bill of Materials.`,
        )
        check(
          'a new opening MO needs the finished item of the style and colour',
          words(await plan1(opening({ orderRef: `ZZNF-${stamp}`, colour: color4 }))) === `${style.code} ${color4} has no finished item yet, to book its pieces in as: add it first (Masters → Items & Products).`,
        )
        await tx.$executeRawUnsafe('SAVEPOINT noroute')
        await tx.routing.updateMany({ where: { OR: [{ styleId: style.id }, { styleId: null }] }, data: { isActive: false } })
        const noRoute = await plan1(opening({ orderRef: `ZZNR-${stamp}` }))
        await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT noroute')
        check(
          'a style without a route is refused',
          words(noRoute) === `${style.code} has no route yet, so where its pieces can be is not known. Set one in Masters → Routings, then enter its semi-finished stock.`,
          noRoute,
        )
        check("a stage not on the style's route is refused, naming the route", words(await plan1(opening({ departmentId: offRouteDept.id }))) === `${offRouteDept.name} is not on ${style.code}'s route (${routeWords}).`)

        // §7 and §12: one order's pieces at several stages, sizes and statuses, in one entry.
        const mixRef = `ZZMIX-${stamp}`
        const mix = [
          opening({ orderRef: mixRef, departmentId: atCut, qty: 5 }),
          opening({ orderRef: mixRef, sizeId: S2.id, status: 'HOLD', qty: 4 }),
          opening({ orderRef: mixRef, status: 'REJECTED', qty: 3 }),
          opening({ orderRef: mixRef, departmentId: atWash, status: 'B_GRADE', qty: 2 }),
          opening({ orderRef: mixRef, departmentId: atWash, sizeId: S2.id, qty: 6 }),
        ]
        const placedMix = await placeOpeningFloor(tx, mix, entry2, user.id)
        const mMix = await moOf(placedMix.mos[0].id)
        const [mixCut, mixSew, mixWash] = mMix.steps
        const bOf = (i: number) => placedMix.placed.get(mix[i].key)!.bundleId
        check(
          'pieces of one order at several stages, sizes and statuses → one MO, one line, a bundle per row',
          placedMix.mos.length === 1 && mMix.lines.length === 1 && (await tx.productionBundle.count({ where: { moId: mMix.id } })) === 5 && mMix.totalPlannedQty === 20 && mMix.totalCutQty === 20,
          { mos: placedMix.mos, lines: mMix.lines.length },
        )
        const fromCut = (await destinationsOf(tx, { id: mMix.id, steps: mMix.steps }, mixCut.id))[0]
        check('pieces at cutting are done there, ready to send on', (await sitting(bOf(0), mixCut.id, 'DONE')) === 5 && fromCut?.caps[bOf(0)] === 5, fromCut)
        const mixEvents = await tx.wipEvent.findMany({ where: { moId: mMix.id, type: 'OPENING' }, select: { notes: true, entries: { select: { bundleId: true } } } })
        const noteOf = (i: number) => mixEvents.find((e) => e.entries.some((x) => x.bundleId === bOf(i)))?.notes ?? ''
        check(
          'Hold and Rejected wait for a decision at their stage, the status kept in the note',
          (await sitting(bOf(1), mixSew.id, 'REJECTED')) === 4 && (await sitting(bOf(2), mixSew.id, 'REJECTED')) === 3 && noteOf(1).includes('Hold') && noteOf(2).includes('Rejected'),
          mixEvents.map((e) => e.notes),
        )
        check('B-Grade is set aside as B-grade at its stage', (await sitting(bOf(3), mixWash.id, 'B_GRADE')) === 2)
        check('pieces at the last stage are in hand there', (await sitting(bOf(4), mixWash.id, 'WIP')) === 6)

        // Figures carried from Task 2's review.
        const mixFigs = await stepFigures(tx, mMix.id, mMix.steps, mMix.totalPlannedQty)
        const sewFig = mixFigs.find((x) => x.stepId === mixSew.id)!
        check('an opening at Washing reads as received, done and sent on at Stitching', sewFig.received === 7 + 8 && sewFig.completed === 8 && sewFig.sentOn === 8, sewFig)
        check("a Rejected opening lands in its stage's rejected", sewFig.rejected === 7 && sewFig.rejectedNow === 7, sewFig)
        const mRc = await moOf((await placeOpeningFloor(tx, [opening({ orderRef: `ZZRC-${stamp}`, departmentId: atCut, status: 'REJECTED', qty: 5 })], entry2, user.id)).mos[0].id)
        const rcCut = (await stepFigures(tx, mRc.id, mRc.steps, mRc.totalPlannedQty)).find((x) => x.stepId === mRc.steps[0].id)!
        const rcNeeds = await boardCards(tx, { moId: mRc.id, needs: 'cutting', page: 1, limit: 10 })
        check("a Rejected opening at cutting counts as cutting's work: the job card has no cutting to do", rcCut.completed === 5 && rcNeeds.total === 0, { rcCut, needsCutting: rcNeeds.total })
        const grownCards = await boardCards(tx, { moId: mGrown.id, show: 'all', page: 1, limit: 10 })
        const card2 = grownCards.data.find((c) => c.line.color === color2)
        const [card2Sew, card2Wash] = [card2?.steps.find((s) => s.name === stitch.name)?.figures, card2?.steps.find((s) => s.name === washing.name)?.figures]
        check(
          "the job card's own figures show the opening pieces",
          card2Wash?.received === 4 && card2Wash.inHand === 4 && card2Sew?.received === 4 && card2Sew.sentOn === 4,
          card2?.steps.map((s) => ({ name: s.name, f: s.figures })),
        )

        // §7, ruling 15 Dec: pieces at a unit are not entered as opening stock. A stage done outside with
        // no unit named, and a row whose Location is a unit's store, are refused with one message.
        const outsideWords = `${washing.name} is done outside. Pieces at a unit are not entered as opening stock: enter them at the stage after it once they are back, or at the stage before if they have not gone out yet.`
        const pWash = stepNamed(mP, washing.name)
        await tx.mOStep.update({ where: { id: pWash.id }, data: { execution: 'OUTSOURCED' } })
        check('a stage done outside with no unit named is refused', words(await plan1(opening({ orderRef: moP.moNumber, departmentId: atWash, qty: 1 }))) === outsideWords)
        await tx.mOStep.update({ where: { id: pWash.id }, data: { execution: 'IN_HOUSE' } })
        const unitStore = await tx.warehouse.create({ data: { companyId: company.id, name: `ZZ unit ${stamp}`, code: `ZZU${stamp}`, kind: 'JOB_WORK', jobWorkerId: jobWorker?.id ?? null } })
        check(
          "a row whose Location is a unit's store is refused with the same words",
          words(await plan1(opening({ orderRef: moP.moNumber, departmentId: atWash, unitWarehouseId: unitStore.id, qty: 1 }))) === outsideWords,
        )
        const atUnitNew = opening({ orderRef: `ZZUN-${stamp}`, departmentId: atWash, unitWarehouseId: unitStore.id, qty: 1 })
        const unitPlaced = await refused(() => placeOpeningFloor(tx, [atUnitNew], entry2, user.id))
        check('… for a new opening MO too, and it is never placed', words(await plan1(atUnitNew)) === outsideWords && unitPlaced.code === 'OPENING_NOT_PLACED', unitPlaced)

        // §12: an order already cut in the ERP, with more pieces from before go-live: way (b), within
        // the line's room — its real cut counts against the room, and the opening date moves its start back.
        const moK = (await releasedMo('K', 30)).mo
        await tx.materialRequisition.create({
          data: { mrNumber: `ZZ-MRK-${stamp}`, moId: moK.id, departmentId: cutOp.departmentId, status: 'APPROVED', lines: { create: [{ itemId: raw.id, requestedQty: 100, issuedQty: 100, warehouseId: store.id }] } },
        })
        await createCutting(tx, moK.id, cuttingSchema.parse({ fabricItemId: raw.id, fabricUsed: 1, sizes: [{ sizeId: S.id, qty: 10 }] }), user.id)
        const rK = opening({ orderRef: moK.moNumber, qty: 15 })
        const placedK = (await placeOpeningFloor(tx, [rK], entry2, user.id)).placed.get(rK.key)!
        const mK = await moOf(moK.id)
        const kCut = (await stepFigures(tx, mK.id, mK.steps, mK.totalPlannedQty)).find((x) => x.stepId === mK.steps[0].id)!
        check(
          'an order already cut in the ERP takes opening pieces within its room',
          mK.totalCutQty === 25 && kCut.received === 25 && placedK.code === `${mK.moNumber}-B002` && mK.actualStartDate?.getTime() === openedOn.getTime(),
          { cut: mK.totalCutQty, received: kCut.received, code: placedK.code, start: mK.actualStartDate },
        )
        check('… its real cut counts against the room', words(await plan1(opening({ orderRef: moK.moNumber, qty: 6 }))) === `${moK.moNumber} has only 5 of size ${S.code} left to place`)

        // §7 materials, ruling 15 Dec: the plan by stage. An opening piece at a stage has used the materials
        // of BOM lines whose department works before it, and of lines with no department (cutting's); pieces
        // at Cutting are cut, so they have used cutting's too. It still needs those of its stage and later.
        // A department not on the route comes after every step (fix round 1): still needed. Pieces still to
        // cut need everything.
        const required = async (moId: string) => (await materialPlan(tx, moId)).rows.reduce((t, r) => t + r.required, 0)
        check('the material plan of an opening MO asks no fabric for its opening pieces', (await required(m1.id)) === 0)
        check('… of an MO made before, fabric for the pieces still to cut only', (await required(moP.id)) === 12)
        const color5 = `ZZ Opening 5 ${stamp}`
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: color5 } } })
        await tx.bOM.create({
          data: {
            styleId: style.id, color: color5, colors: [color5], version: `ZZTEST-${stamp}-5`, status: 'APPROVED', approvedAt: new Date(),
            lines: { create: [null, atCut, atSew, atWash, offRouteDept.id].map((departmentId, i) => ({ componentItemId: raw.id, departmentId, qtyPerUnit: 1, effectiveQty: 1, unitCost: 10, totalCost: 10, sortOrder: i })) },
          },
        })
        const fg5 = await tx.item.create({
          data: { code: `ZZ-FGO5-${stamp}`, name: 'Opening floor test shirt', type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color: color5, standardRate: 250, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId ?? anyRate?.id ?? null },
        })
        const byDept = async (moId: string) => {
          const rows = (await materialPlan(tx, moId)).rows
          return (dept: string | null) => rows.filter((r) => (r.department?.id ?? null) === dept).reduce((t, r) => t + r.required, 0)
        }
        const m5Ref = `ZZM5-${stamp}`
        const m5 = (await placeOpeningFloor(tx, [opening({ orderRef: m5Ref, colour: color5, qty: 10 }), opening({ orderRef: m5Ref, colour: color5, departmentId: atCut, qty: 4 })], entry2, user.id)).mos[0]
        const plan5 = await byDept(m5.id)
        const plan5Of = [null, atCut, atSew, atWash, offRouteDept.id].map((x) => plan5(x))
        check(
          "opening pieces at Stitching and Cutting need no fabric (no department, or cutting's)",
          plan5(null) === 0 && plan5(atCut) === 0,
          plan5Of,
        )
        check(
          "… but still need their own stage's materials and later ones: stitching's, packing at Washing, and a department off the route",
          plan5(atSew) === 14 && plan5(atWash) === 14 && plan5(offRouteDept.id) === 14,
          plan5Of,
        )
        const mo5b = (await releasedMo('M', 30, { itemId: fg5.id, colour: color5 })).mo
        await placeOpeningFloor(tx, [opening({ orderRef: mo5b.moNumber, colour: color5, qty: 12 })], entry2, user.id)
        const plan5b = await byDept(mo5b.id)
        const plan5bOf = [null, atCut, atSew, atWash, offRouteDept.id].map((x) => plan5b(x))
        check(
          'a way-(b) MO: the pieces still to cut need everything; its opening pieces need their stage, later ones and a department off the route',
          plan5b(null) === 18 && plan5b(atCut) === 18 && plan5b(offRouteDept.id) === 30 && plan5b(atSew) === 30 && plan5b(atWash) === 30,
          plan5bOf,
        )
        check('an MO with opening pieces has its plan fixed', (await moEditBlock(tx, m1)) === `${m1.moNumber} has opening pieces on the floor: its plan is fixed.`)
        await tx.materialRequisition.create({
          data: { mrNumber: `ZZ-MRO-${stamp}`, moId: moP.id, departmentId: cutOp.departmentId, status: 'APPROVED', lines: { create: [{ itemId: raw.id, requestedQty: 100, issuedQty: 100, warehouseId: store.id }] } },
        })
        const cutOn = (qty: number) => refused(() => createCutting(tx, moP.id, cuttingSchema.parse({ fabricItemId: raw.id, fabricUsed: 1, sizes: [{ sizeId: S.id, qty }] }), user.id))
        const tooMany = await cutOn(13)
        check('cutting more than planned − cut − opening is refused', tooMany.code === 'MORE_THAN_PLANNED', tooMany)
        const theRest = await cutOn(12)
        check('… the rest can be cut', theRest.code === null, theRest)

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
