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
 *
 * Section `takeback` (Task 5, spec §9): taking back a whole entry or one row
 * through the approval — bundles off the floor, the opening cut records
 * cancelled, the MOs it made with nothing else removed and the others kept
 * with the pieces taken off (cut total, plan, start date); refused naming a
 * bundle that has moved on or whose size was changed, when asked for and at
 * approval; a quantity correction refused for a floor row, a
 * rate (and Set rate) kept on the line alone, with no stock movement.
 *
 * Section `processStock` (Task 6, spec §5): Inventory → Process Stock read
 * from the floor ledger — an order with pieces cut in the ERP and opening
 * pieces shows both at their stages, packed apart, written-off pieces
 * nowhere; its sizes, sales order, job card and the stage its link opens;
 * an opening order found by its old reference; the stage, brand and "only
 * with pieces" filters; released orders only; a row per order line.
 *
 * Section `screens` (Task 7, spec §6, §7): the opening cut hidden from the
 * cutting list, the cutting sheet's lays, the order's cuttings, fabric
 * consumption and lay rejects; the MO list and "work started" words for an
 * order with only opening pieces; Floor Performance, the contractor
 * scorecard and Style-wise Costing leaving opening pieces (and a take-back)
 * out; Track & Trace's "Opening: N at <stage>" and "Opening taken back"
 * steps on the order and the bundle, and an order removed by a take-back.
 *
 * Final review: WIP Reconciliation's Cut leaves an opening taken back out; the
 * whole of a mixed entry (a fabric at a store with its sticker, and rows on the
 * floor) taken back in one approval; the opening cut refused as a lay to
 * cancel, receive or give fabric to; the sales order's fabric trace lists real
 * lays only.
 */
import { prisma } from '../packages/database/src/index'
import { createSalesOrderSchema, prepareOrder } from '../apps/api/src/routes/sales.routes'
import { createMo, createMoSchema, cuttingList, moEditBlock, moInclude, moListBlocks, releaseMo } from '../apps/api/src/routes/production.routes'
import { bundleStickers } from '../apps/api/src/routes/productionFloor.routes'
import { closeSchema, closeWashLot, markWashed, splitBundle, splitSchema, startSchema, startWashLot } from '../apps/api/src/services/sticker/washLot.service'
import { applyRouting } from '../apps/api/src/services/route.service'
import { changeSizes, destinationsOf, dispatchSchema, figuresFrom, sizeChangeSchema, stepFigures, syncProgress, workFigures } from '../apps/api/src/services/floor.service'
// Stickers scanned before each send, as on the floor (Step 1): this check is not about stickers.
import { dispatchScanned as dispatch } from './testStickers'
import { approveChangeIn, requestChangeIn, setOpeningRateIn } from '../apps/api/src/services/openingControl.service'
import { postEvent, reverseEvent } from '../apps/api/src/services/wip.service'
import { closedPeriodWords, recordMovement } from '../apps/api/src/services/stock.service'
import { planOpeningFloor, placeOpeningFloor, type OpeningFloorRow } from '../apps/api/src/services/openingFloor.service'
import { materialPlan, workStarted } from '../apps/api/src/services/manufacturing.service'
import { cancelCutting, correctLayFabric, createCutting, cuttingSchema, layFabricSchema } from '../apps/api/src/services/cutting.service'
import { fabricTrace } from '../apps/api/src/services/fabricTrace.service'
import { createPackages } from '../apps/api/src/services/package.service'
import { boardCards, jobCardDetail } from '../apps/api/src/services/jobCard.service'
import { processStock } from '../apps/api/src/services/processStock.service'
import { defaultBrand } from '../apps/api/src/lib/brandRules'
import { runningPart } from '../apps/api/src/lib/brandNumber'
import { resolveSection } from '../apps/api/src/reports/sections'
import { floorPerformance } from '../apps/api/src/reports/definitions/floor-performance'
import { contractorScorecard } from '../apps/api/src/reports/definitions/contractor-scorecard'
import { fabricConsumption } from '../apps/api/src/reports/definitions/fabric-consumption'
import { floorDifferences } from '../apps/api/src/reports/definitions/floor-differences'
import { openingSteps } from '../apps/api/src/services/trace.service'
import { bundleStory } from '../apps/api/src/services/sticker/stories'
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
  // A style of the brand the order is made under (one order carries one brand): our own LD Cotton Mills brands, the first
  // by name as the brand below, oldest first so the pick does not hang on row order.
  const style = await prisma.style.findFirstOrThrow({
    // No approved BOM for every colour: this check needs a colour with none (§6 release rule).
    where: { sizeGroup: { sizes: { some: {} } }, boms: { none: { color: null, status: 'APPROVED' } }, OR: [{ brandId: null }, { brand: { is: { isActive: true, type: 'LD_COTTON_MILLS', NOT: { name: { contains: 'vhagar', mode: 'insensitive' } } } } }] },
    orderBy: [{ brand: { name: 'asc' } }, { createdAt: 'asc' }],
    include: { sizeGroup: { include: { sizes: true } } },
  })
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
        const brandB = await tx.brand.create({ data: { companyId: company.id, name: `ZZ Opening B ${stamp}`, code: `ZB${stamp.slice(-5)}`, docPrefix: `ZB${stamp.slice(-2)}`, type: 'LD_COTTON_MILLS' } })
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

        // §12: a date in a locked period is refused, as for any opening entry — the books' lock, by the India day,
        // in a stock movement's words — though floor rows move no stock; a day after the lock is not. The lock is
        // put back at once, so nothing else in this transaction meets it.
        {
          const co = await tx.company.findFirstOrThrow({ select: { id: true, booksLockedUpTo: true } })
          const lockDay = '2026-03-31'
          await tx.company.update({ where: { id: co.id }, data: { booksLockedUpTo: new Date(`${lockDay}T00:00:00+05:30`) } })
          const lockWords = closedPeriodWords(lockDay)
          const onLock = opening({ orderRef: `ZZLOCK1-${stamp}`, openingDate: new Date('2026-03-31T00:00:00.000Z') })
          const beforeLock = opening({ orderRef: `ZZLOCK2-${stamp}`, openingDate: new Date('2026-03-15T00:00:00.000Z') })
          const afterLock = opening({ orderRef: `ZZLOCK3-${stamp}`, openingDate: openedOn })
          const pLock = await planOpeningFloor(tx, [onLock, beforeLock, afterLock])
          const [pOn, pBefore, pAfter] = [pLock.get(onLock.key)!, pLock.get(beforeLock.key)!, pLock.get(afterLock.key)!]
          check(
            'a floor row dated on or before the books’ lock is refused, in the closed-period words; one after it is not',
            !pOn.goesTo && words(pOn) === lockWords && !pBefore.goesTo && words(pBefore) === lockWords && pAfter.goesTo?.way === 'NEW_OPENING_MO' && !pAfter.problems.length && /^Stock up to 31 Mar 2026 is closed/.test(lockWords),
            { pOn, pBefore, pAfter, lockWords },
          )
          const mosBefore = await tx.manufacturingOrder.count()
          const placedLocked = await refused(() => placeOpeningFloor(tx, [onLock], entry1, user.id))
          check('placing it is refused too, saying so, and nothing is made', placedLocked.code === 'OPENING_NOT_PLACED' && placedLocked.message === `Row ${onLock.rowNo}: ${lockWords}` && (await tx.manufacturingOrder.count()) === mosBefore, placedLocked)
          await tx.company.update({ where: { id: co.id }, data: { booksLockedUpTo: co.booksLockedUpTo } })
        }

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

        // ── section processStock (Task 6, spec §5): read-only, from the floor ledger ──
        // Review focus 5: an order of 30 with 20 cut in the ERP and sent on to Stitching (on the way there),
        // and 10 opening pieces placed at Washing on it.
        const psOf = (f: Parameters<typeof processStock>[0]) => processStock(f, tx)
        const moPS = (await releasedMo('PS', 30)).mo
        await tx.materialRequisition.create({
          data: { mrNumber: `ZZ-MRPS-${stamp}`, moId: moPS.id, departmentId: cutOp.departmentId, status: 'APPROVED', lines: { create: [{ itemId: raw.id, requestedQty: 100, issuedQty: 100, warehouseId: store.id }] } },
        })
        await createCutting(tx, moPS.id, cuttingSchema.parse({ fabricItemId: raw.id, fabricUsed: 1, sizes: [{ sizeId: S.id, qty: 20 }] }), user.id)
        const mPS = await moOf(moPS.id)
        const [psCut, , psWash] = mPS.steps
        const psCutBundles = await tx.productionBundle.findMany({ where: { moId: moPS.id }, select: { id: true, qty: true } })
        await dispatch(tx, moPS.id, dispatchSchema.parse({ fromStepId: psCut.id, lines: psCutBundles.map((b) => ({ bundleId: b.id, qty: b.qty })) }), user.id)
        const rPS = opening({ orderRef: moPS.moNumber, departmentId: atWash, qty: 10 })
        const psOpening = (await placeOpeningFloor(tx, [rPS], entry2, user.id)).placed.get(rPS.key)!
        const mixed = await psOf({ q: moPS.moNumber })
        const mixedRow = mixed.rows?.find((r) => r.moId === moPS.id)
        const stageIn = (ps: typeof mixed, key: string) => ps.stages?.find((s) => s.key === key)?.pieces
        check(
          'mixed MO totals',
          mixed.rows?.length === 1 && mixedRow?.byStage[atSew] === 20 && mixedRow.byStage[atWash] === 10 && !mixedRow.byStage[atCut] && mixedRow.total === 30 && mixedRow.packed === 0 &&
            stageIn(mixed, atSew) === 20 && stageIn(mixed, atWash) === 10 && stageIn(mixed, atCut) === 0 && mixed.packed === 0,
          mixed,
        )
        const psCard = await tx.jobCard.findUnique({ where: { moLineId: mPS.lines[0].id }, select: { id: true } })
        check(
          '… the row names its order, sales order, style, colour and job card, and opens at the furthest stage holding pieces',
          mixedRow?.moNumber === moPS.moNumber && mixedRow.soNumber === `ZZ-SOPS-${stamp}` && mixedRow.openingRef === null && mixedRow.opening === false &&
            mixedRow.style === style.code && mixedRow.colour === color && !!psCard && mixedRow.jobCardId === psCard.id && mixedRow.stepId === psWash.id,
          mixedRow,
        )
        check(
          '… its sizes, stage by stage',
          mixedRow?.sizes.length === 1 && mixedRow.sizes[0].size === S.code && mixedRow.sizes[0].byStage[atSew] === 20 && mixedRow.sizes[0].byStage[atWash] === 10 && mixedRow.sizes[0].packed === 0,
          mixedRow?.sizes,
        )
        // Packed pieces have left the floor: under Packed, not at their stage. Written-off pieces are nowhere.
        await postEvent(tx, {
          moId: moPS.id, type: 'PACK', stepId: psWash.id, createdById: user.id, contractorId: null,
          moves: [{ stepId: psWash.id, bundleId: psOpening.bundleId, bucket: 'WIP', qty: -4 }, { stepId: psWash.id, bundleId: psOpening.bundleId, bucket: 'PACKED', qty: 4 }],
        })
        await postEvent(tx, {
          moId: moPS.id, type: 'DECIDE', stepId: psWash.id, createdById: user.id, contractorId: null,
          moves: [{ stepId: psWash.id, bundleId: psOpening.bundleId, bucket: 'WIP', qty: -1 }, { stepId: psWash.id, bundleId: psOpening.bundleId, bucket: 'SCRAPPED', qty: 1 }],
        })
        const packedPs = await psOf({ q: moPS.moNumber })
        const packedRow = packedPs.rows?.[0]
        check(
          'packed pieces under Packed, written-off pieces nowhere',
          packedRow?.byStage[atSew] === 20 && packedRow.byStage[atWash] === 5 && packedRow.packed === 4 && packedRow.total === 29 && packedRow.sizes[0]?.packed === 4 &&
            stageIn(packedPs, atWash) === 5 && packedPs.packed === 4,
          packedRow,
        )
        const atCutOnly = await psOf({ q: moPS.moNumber, stageId: atCut })
        check(
          'the stage filter: only orders with pieces at that stage; the summary stays that of every order searched for',
          (await psOf({ q: moPS.moNumber, stageId: atWash })).rows?.length === 1 && atCutOnly.rows?.length === 0 && stageIn(atCutOnly, atSew) === 20 && atCutOnly.packed === 4,
          atCutOnly,
        )

        // An opening MO: found by its old order reference and shown with it, a row per colour, its sizes in size order.
        const byRef = await psOf({ q: ref })
        const refLine1 = byRef.rows?.find((r) => r.moId === mRef.id && r.colour === color)
        check(
          'an opening MO: found by its old reference, shown with it, marked opening',
          byRef.rows?.length === 3 && byRef.rows.every((r) => r.openingRef === ref && r.opening && r.soNumber === null) &&
            byRef.rows.filter((r) => r.moId === mRef.id).length === 2 && byRef.rows.some((r) => r.moId === placedOther.mos[0].id),
          byRef.rows,
        )
        check(
          '… its sizes in size order, and the stage totals add up its rows',
          refLine1?.sizes.map((z) => `${z.size}:${z.byStage[atSew]}`).join() === `${S.code}:6,${S2.code}:3` && refLine1.total === 9 &&
            stageIn(byRef, atSew) === 11 && stageIn(byRef, atWash) === 4,
          { refLine1, stages: byRef.stages },
        )
        const ofBrandB = await psOf({ q: ref, brandId: brandB.id })
        check('the brand filter', ofBrandB.rows?.length === 1 && ofBrandB.rows[0].moId === placedOther.mos[0].id, ofBrandB.rows)
        const byNumber = (await psOf({ q: m1.moNumber })).rows
        check('an opening MO made with no reference is marked opening too', !!byNumber?.length && byNumber.every((r) => r.moId === m1.id && r.opening && r.openingRef === null), byNumber)

        // "Only with pieces", and released orders only (not drafts, not closed).
        const moNone = (await releasedMo('PN', 5)).mo
        const noneAll = await psOf({ q: moNone.moNumber })
        check(
          'an order with nothing on the floor: listed with no pieces, opening at its first stage; left out with "only with pieces"',
          noneAll.rows?.length === 1 && noneAll.rows[0].total === 0 && Object.keys(noneAll.rows[0].byStage).length === 0 && noneAll.rows[0].stepId === (await moOf(moNone.id)).steps[0].id &&
            (await psOf({ q: moNone.moNumber, withPieces: true })).rows?.length === 0,
          noneAll.rows,
        )
        await tx.manufacturingOrder.update({ where: { id: moNone.id }, data: { status: 'DRAFT' } })
        const asDraft = (await psOf({ q: moNone.moNumber })).rows?.length
        await tx.manufacturingOrder.update({ where: { id: moNone.id }, data: { status: 'CLOSED' } })
        const asClosed = (await psOf({ q: moNone.moNumber })).rows?.length
        check('a draft or closed order is not listed', asDraft === 0 && asClosed === 0, { asDraft, asClosed })

        // ── section takeback (Task 5, spec §9) ──
        // The opening lines as the import writes them: no stock movement, the MO and bundle each became.
        const linesOf = async (entry: { id: string; number: string }, rows: OpeningFloorRow[], placed: Map<string, { moId: string; bundleId: string; code: string }>, rate = 40) => {
          const out = new Map<string, { id: string; moId: string; bundleId: string; code: string }>()
          for (const r of rows) {
            const p = placed.get(r.key)!
            const l = await tx.openingStockLine.create({
              data: {
                openingStockId: entry.id, rowNo: r.rowNo, openingDate: r.openingDate, departmentId: r.departmentId, warehouseId: store.id, itemId: r.itemId, colour: r.colour, sizeId: r.sizeId,
                orderNo: r.orderRef, qty: r.qty, unitRate: rate, value: rate * r.qty, valuationPending: rate === 0, status: r.status, grade: 'A', dedupeKey: `ZZTB|${entry.number}|${r.key}`, moId: p.moId, bundleId: p.bundleId,
              },
            })
            out.set(r.key, { id: l.id, moId: p.moId, bundleId: p.bundleId, code: p.code })
          }
          return out
        }
        const piecesOf = async (bundleId: string) => (await tx.wipEntry.aggregate({ where: { bundleId }, _sum: { qty: true } }))._sum.qty ?? 0
        const ask = (entryId: string, kind: 'CORRECTION' | 'REVERSAL', lines?: Array<{ lineId: string; qty?: number; rate?: number }>) =>
          requestChangeIn(tx, { openingStockId: entryId, kind, reason: 'ZZ take-back check', lines }, user.id)
        const approve = (id: string) => approveChangeIn(tx, id, { id: user.id, isAdmin: true }, null)
        const withdrawn = (id: string) => tx.openingStockChange.update({ where: { id }, data: { status: 'WITHDRAWN' } })
        const exists = async (id: string) => (await tx.manufacturingOrder.count({ where: { id } })) === 1

        // The whole entry: rows on a new opening MO (two stages), on an MO made before and already cut in the
        // ERP, on an opening MO made by an earlier entry (it grows), on a new MO from a sales order, and on a
        // new opening MO that gets a requisition after (something else on it).
        const moT = (await releasedMo('T', 20)).mo
        await tx.materialRequisition.create({
          data: { mrNumber: `ZZ-MRT-${stamp}`, moId: moT.id, departmentId: cutOp.departmentId, status: 'APPROVED', lines: { create: [{ itemId: raw.id, requestedQty: 100, issuedQty: 100, warehouseId: store.id }] } },
        })
        await createCutting(tx, moT.id, cuttingSchema.parse({ fabricItemId: raw.id, fabricUsed: 1, sizes: [{ sizeId: S.id, qty: 5 }] }), user.id)
        const cutT = await tx.wipEvent.findFirstOrThrow({ where: { moId: moT.id, type: 'CUT' }, select: { eventDate: true } })
        const soTNew = await prepareOrder(tx, createSalesOrderSchema.parse({ customerId: cust.id, brandId, lines: [{ itemId: fg.id, color, totalQty: 10, unitPrice: 300, sizes: [{ sizeId: S.id, qty: 10 }] }] }))
        const soT = await tx.salesOrder.create({ data: { ...soTNew.header, soNumber: `ZZ-SOTB-${stamp}`, status: 'CONFIRMED', createdById: user.id, lines: { create: soTNew.lines } } })
        const refRow = async () => {
          const m = await moOf(mRef.id)
          return { planned: m.totalPlannedQty, cut: m.totalCutQty, s: m.lines.find((l) => l.color === color)?.sizes.find((z) => z.sizeId === S.id)?.qty ?? 0 }
        }
        const refBefore = await refRow()
        const entryT = await tx.openingStock.create({ data: { number: `ZZ-OPST-${stamp}`, createdById: user.id } })
        const tbRef = `ZZTB-${stamp}`
        const tRows = [
          opening({ orderRef: tbRef, qty: 7 }),
          opening({ orderRef: tbRef, departmentId: atWash, sizeId: S2.id, qty: 3 }),
          opening({ orderRef: moT.moNumber, qty: 6 }),
          opening({ orderRef: ref, qty: 2 }),
          opening({ orderRef: soT.soNumber, qty: 4 }),
          opening({ orderRef: `ZZTBR-${stamp}`, qty: 5 }),
        ]
        const placedT = await placeOpeningFloor(tx, tRows, entryT, user.id)
        const tLines = await linesOf(entryT, tRows, placedT.placed)
        const moIdOf = (i: number) => placedT.placed.get(tRows[i].key)!.moId
        const [mNew, mSo, mKept] = [await moOf(moIdOf(0)), await moOf(moIdOf(4)), await moOf(moIdOf(5))]
        await tx.materialRequisition.create({ data: { mrNumber: `ZZ-MRR-${stamp}`, moId: mKept.id, departmentId: cutOp.departmentId, status: 'PENDING', lines: { create: [{ itemId: raw.id, requestedQty: 5, warehouseId: store.id }] } } })
        const startedT = (await moOf(moT.id)).actualStartDate
        const askedT = await ask(entryT.id, 'REVERSAL')
        const doneT = await refused(() => approve(askedT.id))
        check('whole entry taken back: approved', doneT.code === null, doneT)
        const resultT = (await tx.openingStockChange.findUniqueOrThrow({ where: { id: askedT.id }, select: { status: true } })).status
        const leftT = await Promise.all(tRows.map((r) => piecesOf(placedT.placed.get(r.key)!.bundleId)))
        check('whole entry taken back: every bundle off the floor', resultT === 'APPROVED' && leftT.every((q) => q === 0), { resultT, leftT })
        const entryAfter = await tx.openingStock.findUniqueOrThrow({ where: { id: entryT.id }, select: { reversedAt: true, lines: { select: { dedupeKey: true, ledgerId: true } } } })
        check(
          '… its lines reversed and the entry marked, with no stock movement',
          !!entryAfter.reversedAt && entryAfter.lines.length === 6 && entryAfter.lines.every((l) => l.dedupeKey.includes('|reversed:') && !l.ledgerId) &&
            (await tx.stockLedger.count({ where: { referenceId: { in: [askedT.id, entryT.id] } } })) === 0,
          entryAfter,
        )
        check('… the opening MO it made, with nothing else on it, is removed', !(await exists(mNew.id)) && (await tx.productionBundle.count({ where: { moId: mNew.id } })) === 0)
        check(
          '… the MO it made from a sales order is removed too, and the sales order is confirmed again',
          !(await exists(mSo.id)) && (await tx.salesOrder.findUniqueOrThrow({ where: { id: soT.id }, select: { status: true } })).status === 'CONFIRMED',
        )
        const tbCodes = tRows.map((r) => placedT.placed.get(r.key)!.code)
        check("… the bundles' trace links are marked undone", (await tx.traceLink.count({ where: { childKind: 'BUNDLE', childCode: { in: tbCodes }, reversedAt: null } })) === 0)
        const mT = await moOf(moT.id)
        const tOpenCut = await tx.cuttingOrder.findFirst({ where: { moId: moT.id, isOpening: true }, select: { status: true } })
        check(
          'an MO made before stays: its cut total back to its own cutting, its opening cut record cancelled, its plan as it was',
          mT.totalCutQty === 5 && mT.totalPlannedQty === 20 && tOpenCut?.status === 'CANCELLED' && mT.openingEntryId === null,
          { cut: mT.totalCutQty, planned: mT.totalPlannedQty, openCut: tOpenCut },
        )
        check(
          "… its start date from its own cutting again, not the opening that was taken back",
          startedT?.getTime() === openedOn.getTime() && mT.actualStartDate?.getTime() === cutT.eventDate.getTime(),
          { before: startedT, after: mT.actualStartDate, cut: cutT.eventDate },
        )
        check('… and its room is free again', words(await plan1(opening({ orderRef: moT.moNumber, qty: 16 }))) === `${moT.moNumber} has only 15 of size ${S.code} left to place`)
        // Final review: WIP Reconciliation's Cut column leaves an undone opening out, as the floor does — its own cutting only.
        const reconT = (await wipReconciliation.run({ prisma, tx, params: { which: 'all' }, rowCap: ROW_CAP })).rows.find((r) => r.mo === moT.moNumber)
        check("… and WIP reconciliation's Cut is its own cutting again, the opening taken back left out", reconT?.cut === 5 && reconT.onFloor === 5, reconT)
        const refAfter = await refRow()
        check(
          'an opening MO made by an earlier entry and grown by this one stays, its plan and cut back as they were',
          JSON.stringify(refAfter) === JSON.stringify(refBefore) && (await moOf(mRef.id)).openingEntryId === entry1.id && (await exists(mRef.id)),
          { refBefore, refAfter },
        )
        const kept = await moOf(mKept.id)
        check(
          'an MO it made with something else on it (a requisition) stays, with the opening pieces taken off and no start date',
          kept.status === 'RELEASED' && kept.totalCutQty === 0 && kept.totalPlannedQty === 0 && kept.actualStartDate === null && kept.progress === 'NOT_STARTED' &&
            (await tx.cuttingOrder.findFirst({ where: { moId: mKept.id, isOpening: true }, select: { status: true } }))?.status === 'CANCELLED',
          { status: kept.status, cut: kept.totalCutQty, planned: kept.totalPlannedQty, start: kept.actualStartDate, progress: kept.progress },
        )
        void tLines

        // Review focus 4: one row taken back while another of the same entry has moved on.
        const entryM = await tx.openingStock.create({ data: { number: `ZZ-OPSM-${stamp}`, createdById: user.id } })
        const mvRef = `ZZMV-${stamp}`
        const [rowA, rowB] = [opening({ orderRef: mvRef, qty: 4 }), opening({ orderRef: mvRef, qty: 6 })]
        const placedM = await placeOpeningFloor(tx, [rowA, rowB], entryM, user.id)
        const mLines = await linesOf(entryM, [rowA, rowB], placedM.placed)
        const [lA, lB] = [mLines.get(rowA.key)!, mLines.get(rowB.key)!]
        const moM = await moOf(lA.moId)
        const pendingOn = (entryId: string) => tx.openingStockChange.count({ where: { openingStockId: entryId, status: 'PENDING' } })
        // Asked while nothing had moved: accepted. Row A's bundle is then sent on, so the approval refuses it.
        const askEarly = await ask(entryM.id, 'REVERSAL')
        await dispatch(tx, moM.id, dispatchSchema.parse({ fromStepId: stepNamed(moM, stitch.name).id, lines: [{ bundleId: lA.bundleId, qty: 4 }] }), user.id)
        const early = await refused(() => approve(askEarly.id))
        check(
          'pieces moved on between the request and its approval: the approval refuses it, naming the bundle',
          early.code === 'MOVED_ON' && early.message.includes(lA.code) && (await piecesOf(lA.bundleId)) === 4 && (await piecesOf(lB.bundleId)) === 6,
          early,
        )
        await withdrawn(askEarly.id)
        const askB = await ask(entryM.id, 'REVERSAL', [{ lineId: lB.id }])
        const doneB = await refused(() => approve(askB.id))
        const mAfter = await moOf(moM.id)
        const mCut = await tx.cuttingOrder.findFirstOrThrow({ where: { moId: moM.id, isOpening: true }, select: { status: true, actualPieces: true, sizeBreakup: true } })
        check(
          'one row taken back while another moved on',
          doneB.code === null && (await piecesOf(lB.bundleId)) === 0 && (await piecesOf(lA.bundleId)) === 4 && (await exists(moM.id)) &&
            !(await tx.openingStock.findUniqueOrThrow({ where: { id: entryM.id } })).reversedAt &&
            (await tx.openingStockLine.findUniqueOrThrow({ where: { id: lB.id } })).dedupeKey.includes('|reversed:'),
          doneB,
        )
        check(
          '… the MO keeps the other row: its plan, cut total and opening cut record down to its pieces',
          mAfter.totalPlannedQty === 4 && mAfter.totalCutQty === 4 && mCut.status === 'COMPLETED' && mCut.actualPieces === 4 && JSON.stringify(mCut.sizeBreakup) === JSON.stringify({ [S.id]: 4 }),
          { planned: mAfter.totalPlannedQty, cut: mAfter.totalCutQty, mCut },
        )
        const again = await refused(() => ask(entryM.id, 'REVERSAL', [{ lineId: lB.id }]))
        check('… a row taken back is not asked for again', again.code === 'TAKEN_BACK', again)
        // Asked now, after the move: refused at the request itself, so nothing is left waiting (coordinator, 15 Dec).
        const whole = await refused(() => ask(entryM.id, 'REVERSAL'))
        check(
          '… taking back the whole entry is refused when asked for, naming the bundle that moved and where its pieces are; nothing is left waiting',
          whole.code === 'MOVED_ON' && whole.message.includes(lA.code) && whole.message.includes(washing.name) && (await piecesOf(lA.bundleId)) === 4 && (await pendingOn(entryM.id)) === 0,
          whole,
        )
        const rowAOnly = await refused(() => ask(entryM.id, 'REVERSAL', [{ lineId: lA.id }]))
        check('… and so is taking back that row alone', rowAOnly.code === 'MOVED_ON' && rowAOnly.message.includes(lA.code) && (await pendingOn(entryM.id)) === 0, rowAOnly)

        // Fix round 1: a size jump at stitching keeps the pieces where they lie but makes them another size, so
        // the count by place does not see it. Refused when asked for and at approval, naming the bundle, the size
        // it was entered in and its sizes now — not "moved on" to where it already is.
        const entryZ = await tx.openingStock.create({ data: { number: `ZZ-OPSZ-${stamp}`, createdById: user.id } })
        const zRef = `ZZSZ-${stamp}`
        const [rowZA, rowZB] = [opening({ orderRef: zRef, qty: 4 }), opening({ orderRef: zRef, sizeId: S2.id, qty: 2 })]
        const placedZ = await placeOpeningFloor(tx, [rowZA, rowZB], entryZ, user.id)
        const zLines = await linesOf(entryZ, [rowZA, rowZB], placedZ.placed)
        const [lZA, lZB] = [zLines.get(rowZA.key)!, zLines.get(rowZB.key)!]
        const moZ = await moOf(lZA.moId)
        const askZEarly = await ask(entryZ.id, 'REVERSAL', [{ lineId: lZA.id }])
        // Since 26 Dec 2026 the pieces move into a bundle of the new size there: the row's other bundle, size 2.
        await changeSizes(tx, moZ.id, sizeChangeSchema.parse({ stepId: stepNamed(moZ, stitch.name).id, lines: [{ bundleId: lZA.bundleId, toSizeId: S2.id, qty: 4, intoBundleId: lZB.bundleId }], reason: 'ZZ made as the next size' }), user.id)
        const sizeWords = `Row ${rowZA.rowNo}'s bundle ${lZA.code} had its size changed after it was entered (as 4 in size ${S.code}): 4 of its pieces moved to ${lZB.code.split('-').pop()} as size ${S2.code}. `
        const zAtApproval = await refused(() => approve(askZEarly.id))
        check(
          'a size-changed opening bundle: the approval refuses it, saying its size was changed and where its pieces went',
          zAtApproval.code === 'SIZE_CHANGED' && zAtApproval.message === `${sizeWords}Undo the size change on the Production Floor first, then take the row back; or leave the row as it is and put it right another way.` &&
            (await piecesOf(lZA.bundleId)) === 0 && (await piecesOf(lZB.bundleId)) === 6,
          zAtApproval,
        )
        await withdrawn(askZEarly.id)
        const zAsked = await refused(() => ask(entryZ.id, 'REVERSAL', [{ lineId: lZA.id }]))
        const zWhole = await refused(() => ask(entryZ.id, 'REVERSAL'))
        check(
          '… and taking it back is refused when asked for, the row or the whole entry, with nothing left waiting',
          zAsked.code === 'SIZE_CHANGED' && zAsked.message === zAtApproval.message && zWhole.code === 'SIZE_CHANGED' &&
            zWhole.message === `${sizeWords}The entry cannot be taken back whole: undo the size change on the Production Floor first, or take back its other rows on their own.` &&
            (await pendingOn(entryZ.id)) === 0,
          { zAsked, zWhole },
        )
        const zB = await refused(async () => approve((await ask(entryZ.id, 'REVERSAL', [{ lineId: lZB.id }])).id))
        // Taken back, the other row's own 2 go; the 4 that joined it stay with it.
        check("… while the entry's other row is still taken back on its own", zB.code === null && (await piecesOf(lZB.bundleId)) === 4 && (await piecesOf(lZA.bundleId)) === 0, zB)

        // Removal widened (coordinator, 15 Dec 2026): an MO made by an opening entry is removed when its last opening
        // pieces are taken back, whichever entry made it. Entry A makes an opening MO and B grows it; A is taken back
        // first (the MO stays, with B's pieces), then B — and the MO goes.
        const takeBack = async (entryId: string) => refused(async () => approve((await ask(entryId, 'REVERSAL')).id))
        const [entryGA, entryGB] = [
          await tx.openingStock.create({ data: { number: `ZZ-OPSGA-${stamp}`, createdById: user.id } }),
          await tx.openingStock.create({ data: { number: `ZZ-OPSGB-${stamp}`, createdById: user.id } }),
        ]
        const gRef = `ZZGR-${stamp}`
        const [rowGA, rowGB] = [opening({ orderRef: gRef, qty: 3 }), opening({ orderRef: gRef, sizeId: S2.id, qty: 2 })]
        const placedGA = await placeOpeningFloor(tx, [rowGA], entryGA, user.id)
        await linesOf(entryGA, [rowGA], placedGA.placed)
        const placedGB = await placeOpeningFloor(tx, [rowGB], entryGB, user.id)
        await linesOf(entryGB, [rowGB], placedGB.placed)
        const moG = placedGA.mos[0]
        const gaBack = await takeBack(entryGA.id)
        const gAfterA = await moOf(moG.id)
        check(
          'an opening MO grown by a later entry stays when the entry that made it is taken back first',
          placedGB.mos[0].id === moG.id && !placedGB.mos[0].made && gaBack.code === null && gAfterA.totalPlannedQty === 2 && gAfterA.totalCutQty === 2 &&
            (await piecesOf(placedGB.placed.get(rowGB.key)!.bundleId)) === 2,
          { gaBack, planned: gAfterA.totalPlannedQty, cut: gAfterA.totalCutQty },
        )
        const gbBack = await takeBack(entryGB.id)
        check('… and is removed when the later entry is taken back too', gbBack.code === null && !(await exists(moG.id)), gbBack)
        // The same for an MO made from a sales order by entry A, which entry B then places pieces on by its number.
        const soGNew = await prepareOrder(tx, createSalesOrderSchema.parse({ customerId: cust.id, brandId, lines: [{ itemId: fg.id, color, totalQty: 10, unitPrice: 300, sizes: [{ sizeId: S.id, qty: 10 }] }] }))
        const soG = await tx.salesOrder.create({ data: { ...soGNew.header, soNumber: `ZZ-SOGR-${stamp}`, status: 'CONFIRMED', createdById: user.id, lines: { create: soGNew.lines } } })
        const [entrySA, entrySB] = [
          await tx.openingStock.create({ data: { number: `ZZ-OPSSA-${stamp}`, createdById: user.id } }),
          await tx.openingStock.create({ data: { number: `ZZ-OPSSB-${stamp}`, createdById: user.id } }),
        ]
        const rowSA = opening({ orderRef: soG.soNumber, qty: 3 })
        const placedSA = await placeOpeningFloor(tx, [rowSA], entrySA, user.id)
        await linesOf(entrySA, [rowSA], placedSA.placed)
        const moS = placedSA.mos[0]
        const rowSB = opening({ orderRef: moS.moNumber, qty: 2 })
        const placedSB = await placeOpeningFloor(tx, [rowSB], entrySB, user.id)
        await linesOf(entrySB, [rowSB], placedSB.placed)
        const soStatus = async () => (await tx.salesOrder.findUniqueOrThrow({ where: { id: soG.id }, select: { status: true } })).status
        const saBack = await takeBack(entrySA.id)
        const sAfterA = { exists: await exists(moS.id), so: await soStatus() }
        const sbBack = await takeBack(entrySB.id)
        check(
          "… and an MO made from a sales order: kept while the later entry's pieces are on it, then removed, the sales order confirmed again",
          moS.made && placedSB.mos[0].id === moS.id && !placedSB.mos[0].made && saBack.code === null && sAfterA.exists && sAfterA.so === 'IN_PRODUCTION' &&
            sbBack.code === null && !(await exists(moS.id)) && (await soStatus()) === 'CONFIRMED',
          { saBack, sAfterA, sbBack, so: await soStatus() },
        )
        // An MO made before, in the ERP, is never removed, however empty.
        const moE = (await releasedMo('E', 10)).mo
        const entryE = await tx.openingStock.create({ data: { number: `ZZ-OPSE-${stamp}`, createdById: user.id } })
        const rowE = opening({ orderRef: moE.moNumber, qty: 4 })
        await linesOf(entryE, [rowE], (await placeOpeningFloor(tx, [rowE], entryE, user.id)).placed)
        const eBack = await takeBack(entryE.id)
        const mE = await tx.manufacturingOrder.findUnique({ where: { id: moE.id }, select: { status: true, totalCutQty: true, actualStartDate: true } })
        check(
          'an MO made before in the ERP, left with nothing, is kept',
          eBack.code === null && mE?.status === 'RELEASED' && mE.totalCutQty === 0 && mE.actualStartDate === null,
          { eBack, mE },
        )

        // Final review: the whole of a mixed entry — a fabric at a store, with its sticker, and two rows on the floor — taken back in
        // one approval. The store line's stock goes out again and its sticker is voided, as before; the floor rows come off the floor
        // with no stock movement of their own.
        const fabricMx = await tx.item.create({ data: { code: `ZZ-RMX-${stamp}`, name: 'Opening take-back test fabric', type: 'RAW_MATERIAL', categoryId: raw.categoryId, uomId: raw.uomId } })
        const entryMx = await tx.openingStock.create({ data: { number: `ZZ-OPSMX-${stamp}`, createdById: user.id } })
        const mxRows = [opening({ orderRef: `ZZMX-${stamp}`, qty: 3 }), opening({ orderRef: `ZZMX-${stamp}`, sizeId: S2.id, qty: 2 })]
        const placedMx = await placeOpeningFloor(tx, mxRows, entryMx, user.id)
        const mxLines = await linesOf(entryMx, mxRows, placedMx.placed)
        const mxIn = await recordMovement(tx, {
          brandId: null, ownership: 'OWNED', ownerCustomerId: null, itemId: fabricMx.id, warehouseId: store.id, transactionType: 'OPENING', direction: 'IN', qty: 12, unitRate: 50,
          referenceType: 'OPENING_IMPORT', referenceId: entryMx.id, notes: `${entryMx.number} row 1`, stickers: 'caller',
        })
        const mxStore = await tx.openingStockLine.create({
          data: { openingStockId: entryMx.id, rowNo: 1, openingDate: new Date(), warehouseId: store.id, itemId: fabricMx.id, qty: 12, unitRate: 50, value: 600, status: 'OK', grade: 'A', dedupeKey: `ZZTB|${entryMx.number}|store`, ledgerId: mxIn.ledgerId },
        })
        const [mxPkg] = await createPackages(tx, {
          spot: { itemId: fabricMx.id, warehouseId: store.id, ownership: 'OWNED', ownerCustomerId: null, brandId: null }, packType: 'ROLL', qtys: [12],
          sourceType: 'OPENING', sourceId: entryMx.id, sourceRef: entryMx.number, sourceLineId: mxStore.id, userId: user.id, unit: 'm', itemName: fabricMx.name,
        })
        const mxBack = await takeBack(entryMx.id)
        const mxChanges = await tx.openingStockChange.findMany({ where: { openingStockId: entryMx.id }, select: { id: true, status: true } })
        const mxPosted = await tx.stockLedger.findMany({ where: { referenceId: { in: mxChanges.map((c) => c.id) } }, select: { itemId: true, warehouseId: true, referenceType: true, inQty: true, outQty: true } })
        const mxEntry = await tx.openingStock.findUniqueOrThrow({ where: { id: entryMx.id }, select: { reversedAt: true, lines: { select: { dedupeKey: true } } } })
        const mxFloorLeft = await Promise.all([...mxLines.values()].map((l) => piecesOf(l.bundleId)))
        check(
          'a mixed entry taken back whole, in one approval: every line reversed, the entry marked',
          mxBack.code === null && mxChanges.length === 1 && mxChanges[0].status === 'APPROVED' && !!mxEntry.reversedAt && mxEntry.lines.length === 3 && mxEntry.lines.every((l) => l.dedupeKey.includes('|reversed:')),
          { mxBack, mxChanges, mxEntry },
        )
        check(
          "… the store line's stock out again and its sticker voided, as before",
          mxPosted.length === 1 && mxPosted[0].itemId === fabricMx.id && mxPosted[0].warehouseId === store.id && mxPosted[0].referenceType === 'OPENING_REVERSAL' && Number(mxPosted[0].outQty) === 12 &&
            (await tx.stockPackage.findUniqueOrThrow({ where: { id: mxPkg.id }, select: { status: true } })).status === 'VOID',
          mxPosted,
        )
        check(
          '… the floor rows off the floor, with no stock movement for them, and the opening MO they made removed',
          mxFloorLeft.every((q) => q === 0) && !mxPosted.some((r) => r.itemId === fg.id) && !(await exists(placedMx.mos[0].id)),
          { mxFloorLeft, mxPosted },
        )

        // Corrections of a floor row: the quantity is not changed in place; the rate is the line's alone.
        const entryR = await tx.openingStock.create({ data: { number: `ZZ-OPSR-${stamp}`, createdById: user.id } })
        const [rowP, rowQ] = [opening({ orderRef: `ZZRT-${stamp}`, qty: 3 }), opening({ orderRef: `ZZRT-${stamp}`, sizeId: S2.id, qty: 2 })]
        const placedR = await placeOpeningFloor(tx, [rowP, rowQ], entryR, user.id)
        const rLines = new Map([...(await linesOf(entryR, [rowP], placedR.placed, 0)), ...(await linesOf(entryR, [rowQ], placedR.placed, 40))])
        const [lP, lQ] = [rLines.get(rowP.key)!, rLines.get(rowQ.key)!]
        const qtyAsked = await refused(() => ask(entryR.id, 'CORRECTION', [{ lineId: lQ.id, qty: 1 }]))
        check('quantity correction refused for floor lines', qtyAsked.message === 'Pieces on the floor are not changed in place: take the row back and enter it again.', qtyAsked)
        const rateAsked = await ask(entryR.id, 'CORRECTION', [{ lineId: lQ.id, rate: 45 }])
        const rateDone = await refused(() => approve(rateAsked.id))
        const lQAfter = await tx.openingStockLine.findUniqueOrThrow({ where: { id: lQ.id } })
        check(
          'rate correction still allowed',
          rateDone.code === null && Number(lQAfter.unitRate) === 45 && Number(lQAfter.value) === 90 && Number(lQAfter.qty) === 2 && !lQAfter.ledgerId && (await piecesOf(lQ.bundleId)) === 2,
          { rateDone, line: { rate: lQAfter.unitRate, value: lQAfter.value } },
        )
        const valued = await refused(() => setOpeningRateIn(tx, lP.id, 55, user.id))
        const lPAfter = await tx.openingStockLine.findUniqueOrThrow({ where: { id: lP.id } })
        check(
          'Set rate on a floor line: the line valued, nothing else',
          valued.code === null && Number(lPAfter.unitRate) === 55 && Number(lPAfter.value) === 165 && !lPAfter.valuationPending && !lPAfter.ledgerId,
          { valued, line: { rate: lPAfter.unitRate, value: lPAfter.value, pending: lPAfter.valuationPending } },
        )
        check('… and no stock movement for either', (await tx.stockLedger.count({ where: { OR: [{ itemId: fg.id }, { referenceId: { in: [entryR.id, rateAsked.id] } }] } })) === 0)

        // ── section screens (Task 7, spec §6, §7) ──
        // The opening cut is hidden wherever a real lay would mislead: the cutting list, the cutting sheet's lays,
        // the order's own list of cuttings, fabric consumption and lay rejects. Review focus 5: on an order with both,
        // only the real lay shows.
        const psCuts = await tx.cuttingOrder.findMany({ where: { moId: moPS.id }, select: { id: true, cutOrderNumber: true, isOpening: true } })
        const psReal = JSON.stringify(psCuts.filter((c) => !c.isOpening).map((c) => c.id).sort())
        const psOpen = psCuts.find((c) => c.isOpening)
        const listed = await cuttingList(tx, { moId: moPS.id })
        const listedByNumber = await cuttingList(tx, { q: psOpen?.cutOrderNumber ?? '§' })
        check(
          'cutting list hides the opening cut',
          !!psOpen && psCuts.length === 2 && listed.total === 1 && JSON.stringify(listed.data.map((c) => c.id).sort()) === psReal && listedByNumber.total === 0,
          { psCuts, listed: listed.data.map((c) => c.cutOrderNumber), byNumber: listedByNumber.total },
        )
        const psSheet = await jobCardDetail(tx, psCard!.id)
        check("the cutting sheet's lays hide it too", JSON.stringify(psSheet.cuttings.map((c) => c.id).sort()) === psReal, psSheet.cuttings.map((c) => c.cutOrderNumber))
        const psDetail = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: moPS.id }, include: moInclude })
        check("… and the order's own list of cuttings", JSON.stringify(psDetail.cuttingOrders.map((c) => c.id).sort()) === psReal, psDetail.cuttingOrders.map((c) => c.cutOrderNumber))
        // Even with a fabric and lay rejects written on it, the opening cut is no lay: not in the lay reports.
        await tx.$executeRawUnsafe('SAVEPOINT screens_lay')
        await tx.cuttingOrder.update({ where: { id: psOpen!.id }, data: { fabricItemId: raw.id, fabricUsed: 3, rejectedBreakup: { [S.id]: 1 } } })
        const laysShown = (await fabricConsumption.run({ prisma, tx, params: { q: moPS.moNumber }, rowCap: ROW_CAP })).rows.map((r) => r.lay)
        check('fabric consumption ignores the opening cut', laysShown.length === 1 && !laysShown.includes(psOpen!.cutOrderNumber), laysShown)
        const layDiffs = (await floorDifferences.run({ prisma, tx, params: { q: psOpen!.cutOrderNumber, kind: 'PIECES' }, rowCap: ROW_CAP })).rows
        check("floor differences ignore the opening cut's lay rejects", !layDiffs.some((r) => r.sticker === psOpen!.cutOrderNumber), layDiffs)
        await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT screens_lay')
        // Final review: the opening cut is no lay to cancel, receive or give fabric to — refused in plain words, nothing changed
        // (POST /production/cutting/:id/cancel, /cutting/:id/receive, PATCH /cutting/:id/fabric).
        const openRecord = `${psOpen!.cutOrderNumber} is the opening stock record of ${moPS.moNumber}.`
        const cutBefore = (await moOf(moPS.id)).totalCutQty
        const cancelOpen = await refused(() => cancelCutting(tx, psOpen!.id, 'ZZ not a lay', user.id))
        const receiveOpen = await refused(() => createCutting(tx, moPS.id, cuttingSchema.parse({ fabricItemId: raw.id, fabricUsed: 1, sizes: [{ sizeId: S.id, qty: 1 }] }), user.id, { issueId: psOpen!.id }))
        const fabricOpen = await refused(() => correctLayFabric(tx, psOpen!.id, layFabricSchema.parse({ fabricGiven: 5, fabricUsed: 1, wastage: 0 })))
        const openAfter = await tx.cuttingOrder.findUniqueOrThrow({ where: { id: psOpen!.id }, select: { status: true, fabricIssued: true, fabricUsed: true } })
        check(
          'the opening cut cannot be cancelled as a lay: take the rows back instead',
          cancelOpen.code === 'OPENING_CUT' && cancelOpen.message === `${openRecord} Take the opening rows back on the Opening Stock page instead.`,
          cancelOpen,
        )
        check(
          '… nor received from a cutter or given fabric, and nothing on it changes',
          receiveOpen.code === 'OPENING_CUT' && receiveOpen.message === `${openRecord} Opening stock is not cut or given fabric.` &&
            fabricOpen.code === 'OPENING_CUT' && fabricOpen.message === receiveOpen.message &&
            openAfter.status === 'COMPLETED' && openAfter.fabricIssued === null && openAfter.fabricUsed === null && (await moOf(moPS.id)).totalCutQty === cutBefore,
          { receiveOpen, fabricOpen, openAfter },
        )
        // Final review: the sales order's fabric trace lists real lays only. An order with only opening pieces says they came in
        // as opening stock, not "not cut yet".
        const traces = await fabricTrace(tx, [mPS.lines[0].soLineId!, mN.lines[0].soLineId!])
        const psTrace = traces.get(mPS.lines[0].soLineId!)
        const nTrace = traces.get(mN.lines[0].soLineId!)
        check(
          "the sales order's fabric trace lists only the real lay, not the opening cut",
          psTrace?.cuts.length === 1 && !psTrace.cuts.some((c) => c.cutOrderNumber === psOpen!.cutOrderNumber) && !psTrace.gaps.some((g) => /not cut yet/.test(g.text)),
          psTrace,
        )
        check(
          '… and an order with only opening pieces lists no lay, saying they came in as opening stock',
          nTrace?.cuts.length === 0 && !nTrace.gaps.some((g) => /not cut yet/.test(g.text)) &&
            nTrace.gaps.some((g) => g.text === `This garment's pieces on ${mN.moNumber} came in as opening stock, cut before the ERP, so its rolls are not known.`),
          nTrace,
        )

        // The MO list and what work has started: an order with only opening pieces says so, not "cutting"; real
        // cutting keeps its words (coordinator's carried item 3).
        const moW = (await releasedMo('W', 5)).mo
        await tx.cuttingOrder.create({ data: { cutOrderNumber: `ZZ-CTW-${stamp}`, moId: moW.id, moLineId: moW.lines[0].id, plannedPieces: 5, status: 'IN_PROGRESS', cutterName: 'ZZ cutter' } })
        const listRows = await tx.manufacturingOrder.findMany({
          where: { id: { in: [m1.id, moW.id] } },
          select: { id: true, moNumber: true, status: true, so: { select: { soNumber: true, status: true, shortClosedAt: true } } },
        })
        const blocks = await moListBlocks(tx, listRows)
        check(
          'the MO list says an order with only opening pieces has opening stock on the floor; real cutting keeps its words',
          blocks.get(m1.id) === 'Opening stock is on the floor for it' && blocks.get(moW.id) === 'Cutting is recorded on it',
          Object.fromEntries(blocks),
        )
        const startedOn = await workStarted(tx, [m1.id, moW.id, moK.id])
        check(
          '… and so does what work has started on it',
          startedOn.get(m1.id) === 'opening stock placed' && startedOn.get(moW.id) === `cutting on ZZ-CTW-${stamp}` && startedOn.get(moK.id) === 'pieces cut',
          Object.fromEntries(startedOn),
        )

        // Floor performance (spec §7) leaves opening pieces out: never cut, done, rejected or B-grade, and not passed at
        // the stages before their own. Ruling, 15 Dec 2026: pieces placed in hand at a stage (not cutting) are work still
        // to do there, done after go-live, so they are "in" at that stage — placed done (at cutting), rejected or B-grade,
        // nowhere. An opening taken back leaves no trace; work done on them since counts.
        const yieldDef = resolveSection(floorPerformance, { section: 'yield' }).def
        const yieldOf = async (mo: { moNumber: string }) =>
          (await yieldDef.run({ prisma, tx, params: { q: mo.moNumber, which: 'all' }, rowCap: ROW_CAP })).rows.filter((r) => r.mo === mo.moNumber)
        /** Three stages, "in" as given by stage name (else none), and nothing done, rejected or B-grade. */
        const readsAs = (rows: Array<Record<string, unknown>>, inAt: Record<string, number> = {}) =>
          rows.length === 3 && rows.every((r) => r.received === (inAt[r.stage as string] ?? 0) && r.done === 0 && r.rejected === 0 && r.bGrade === 0)
        const quiet = (rows: Array<Record<string, unknown>>) => readsAs(rows)
        const [y1, yMix] = [await yieldOf(m1), await yieldOf(mMix)]
        check(
          'floor performance: opening pieces placed in hand count as in at their stage; none is cut, done, rejected or B-grade, and placed done, rejected or B-grade they count nowhere',
          readsAs(y1, { [stitch.name]: 15 }) && readsAs(yMix, { [washing.name]: 6 }),
          { y1, yMix },
        )
        const yM = await yieldOf(moM)
        check('… work done on them since is counted: the pieces sent on from Stitching', yM.find((r) => r.stage === stitch.name)?.done === 4 && yM.find((r) => r.stage === stitch.name)?.received === 4, yM)
        // 10 opening pieces in hand at Stitching (two rows), 6 of them done and sent on: in 10, done 6. The untouched
        // row taken back through the approval: its 4 leave "in".
        const entryY = await tx.openingStock.create({ data: { number: `ZZ-OPSY-${stamp}`, createdById: user.id } })
        const [rowY1, rowY2] = [opening({ orderRef: `ZZYL-${stamp}`, qty: 6 }), opening({ orderRef: `ZZYL-${stamp}`, sizeId: S2.id, qty: 4 })]
        const placedY = await placeOpeningFloor(tx, [rowY1, rowY2], entryY, user.id)
        const yLines = await linesOf(entryY, [rowY1, rowY2], placedY.placed)
        const moY = await moOf(placedY.mos[0].id)
        await dispatch(tx, moY.id, dispatchSchema.parse({ fromStepId: stepNamed(moY, stitch.name).id, lines: [{ bundleId: yLines.get(rowY1.key)!.bundleId, qty: 6 }] }), user.id)
        const yieldAtSew = async () => (await yieldOf(moY)).find((r) => r.stage === stitch.name)
        const ySent = await yieldAtSew()
        check(
          '10 opening pieces placed in hand at a stage, 6 done and sent on: in 10, done 6, yield within 100%',
          placedY.mos.length === 1 && ySent?.received === 10 && ySent.done === 6 && ySent.yield === 0.6,
          ySent,
        )
        const yBack = await refused(async () => approve((await ask(entryY.id, 'REVERSAL', [{ lineId: yLines.get(rowY2.key)!.id }])).id))
        const yTaken = await yieldAtSew()
        check(
          '… an untouched opening row there taken back: its pieces leave "in"',
          yBack.code === null && yTaken?.received === 6 && yTaken.done === 6 && yTaken.yield === 1,
          { yBack, yTaken },
        )
        const yT = await yieldOf(moT)
        check(
          '… and an opening taken back leaves no trace: the order made before reads as its own cutting',
          yT.find((r) => r.stage === cutOp.name)?.received === 5 && yT.filter((r) => r.stage !== cutOp.name).every((r) => r.received === 0 && r.done === 0),
          yT,
        )
        const scored = async () =>
          JSON.stringify((await contractorScorecard.run({ prisma, tx, params: { from: today, to: today }, rowCap: ROW_CAP })).rows.map((r) => [r.contractor, r.pieces, r.planned, r.metres]))
        const madeHow = async () =>
          (await entries.run({ prisma, tx, params: { from: today, to: today }, rowCap: ROW_CAP })).rows.filter((r) => r.stage === stitch.name).reduce((t, r) => t + Number(r.entries), 0)
        const [scoreBefore, howBefore] = [await scored(), await madeHow()]
        const entryS = await tx.openingStock.create({ data: { number: `ZZ-OPSS-${stamp}`, createdById: user.id } })
        const placedS = await placeOpeningFloor(tx, [opening({ orderRef: `ZZSC-${stamp}`, qty: 3 })], entryS, user.id)
        const scorePlaced = await scored()
        const evS = await tx.wipEvent.findFirstOrThrow({ where: { moId: placedS.mos[0].id, type: 'OPENING' }, select: { id: true } })
        await reverseEvent(tx, evS.id, 'ZZ taken back', user.id)
        check(
          'the contractor scorecard and "how entries were made" count neither an opening nor its take-back',
          scoreBefore === scorePlaced && scoreBefore === (await scored()) && howBefore === (await madeHow()) && quiet(await yieldOf(placedS.mos[0])),
          { scoreBefore, scorePlaced, howBefore, howAfter: await madeHow() },
        )

        // Style-wise costing reads the floor's own work (carried item 2): only pieces cut in the ERP count as cut.
        const [mo1, moKNow] = [await moOf(m1.id), await moOf(moK.id)]
        const [w1, wK, s1] = [
          await workFigures(tx, mo1.id, mo1.steps, mo1.totalPlannedQty),
          await workFigures(tx, moKNow.id, moKNow.steps, moKNow.totalPlannedQty),
          await stepFigures(tx, mo1.id, mo1.steps, mo1.totalPlannedQty),
        ]
        check(
          'style costing counts only pieces cut in the ERP as cut: none on an opening order, its own on an order cut in the ERP',
          s1[0].received === 15 && w1.figures[0].received === 0 && w1.figures.every((f) => f.completed === 0) && w1.opened === 15 && wK.figures[0].received === 10 && wK.opened === 15,
          { s1: s1[0], w1, wK: wK.figures[0] },
        )

        // Track & Trace (spec §7): "Opening: N at <stage>" with its opening stock number; the take-back too, with
        // the change that took it back (carried item 4). Row A of entry M still on the floor, row B taken back.
        const changeB = await tx.openingStockChange.findUniqueOrThrow({ where: { id: askB.id }, select: { number: true } })
        const tM = await openingSteps(tx, { moIds: [moM.id] })
        check('trace shows the opening step', tM.some((s) => s.title === `Opening: 4 at ${stitch.name}` && s.ref === entryM.number && !s.undone), tM)
        check(
          '… and the take-back, with the change that took it back',
          tM.some((s) => s.title === `Opening: 6 at ${stitch.name}` && s.ref === entryM.number && s.undone) &&
            tM.some((s) => s.title === `Opening taken back: 6 at ${stitch.name}` && s.ref === changeB.number && !s.undone),
          tM,
        )
        const storyB = await bundleStory(tx, lB.bundleId)
        check(
          "… on the bundle's own story too",
          storyB.some((s) => s.title === `Opening: 6 at ${stitch.name}` && s.ref === entryM.number) &&
            storyB.some((s) => s.title === `Opening taken back: 6 at ${stitch.name}` && s.ref === changeB.number) &&
            !storyB.some((s) => s.title === 'Opening stock' || s.title === 'Undone'),
          storyB,
        )
        const t1 = await openingSteps(tx, { moIds: [m1.id] })
        check(
          '… an opening with no line on record is named by the entry that placed it',
          t1.some((s) => s.title === `Opening: 10 at ${stitch.name}` && s.ref === entry1.number) && t1.some((s) => s.title === `Opening: 5 at ${stitch.name}` && s.ref === entry2.number),
          t1,
        )
        const goneTrace = await refused(() => openingSteps(tx, { moIds: [mNew.id], bundleIds: [placedT.placed.get(tRows[0].key)!.bundleId] }))
        check('trace survives an opening order removed by a take-back', goneTrace.code === null && !(await exists(mNew.id)), goneTrace)

        // Fix round 1: a bundle made from an opening bundle carries its opening cut but never an OPENING entry — split off
        // by a production manager (SPLIT), or made when the washer mixed the bundles (REGROUP). It prints like any other;
        // only a bundle whose OPENING was taken back does not. Through the real split and wash-lot paths: washing works in
        // lots for this check (rolled back with it).
        await tx.operation.update({ where: { id: washing.id }, data: { worksInLots: true, captureFields: [] } })
        const entryK = await tx.openingStock.create({ data: { number: `ZZ-OPSK-${stamp}`, createdById: user.id } })
        const kRef = `ZZKS-${stamp}`
        const kRows = [
          opening({ orderRef: kRef, qty: 6, bundleRef: 'OLD-K1' }),
          opening({ orderRef: kRef, sizeId: S2.id, qty: 3, bundleRef: 'OLD-K2' }),
          opening({ orderRef: kRef, departmentId: atWash, qty: 5, bundleRef: 'OLD-K3' }),
          opening({ orderRef: kRef, departmentId: atWash, qty: 4, bundleRef: 'OLD-K4' }),
        ]
        const placedKS = await placeOpeningFloor(tx, kRows, entryK, user.id)
        const kLines = await linesOf(entryK, kRows, placedKS.placed)
        const moKS = await moOf(placedKS.mos[0].id)
        const kBundle = (i: number) => kLines.get(kRows[i].key)!.bundleId
        const splitOff = await splitBundle(
          tx,
          kBundle(0),
          splitSchema.parse({ stepId: stepNamed(moKS, stitch.name).id, bucket: 'WIP', qty: 2, reason: 'ZZ two pieces go ahead' }),
          { userId: user.id, mayApprove: true },
        )
        const lotK = (await startWashLot(tx, moKS.id, startSchema.parse({ stepId: stepNamed(moKS, washing.name).id, bundleIds: [kBundle(2), kBundle(3)] }), user.id)).lot
        await markWashed(tx, lotK.id)
        const washedK = await closeWashLot(
          tx,
          lotK.id,
          closeSchema.parse({ mixed: { reason: 'ZZ the washer emptied both nets into one load', sizes: [{ moLineId: moKS.lines[0].id, sizeId: S.id, out: 9 }] } }),
          user.id,
        )
        const kBack = await refused(async () => approve((await ask(entryK.id, 'REVERSAL', [{ lineId: kLines.get(kRows[1].key)!.id }])).id))
        const children = [splitOff.bundle?.id ?? '§', ...((washedK as { madeIds?: string[] }).madeIds ?? [])]
        const byIds = await bundleStickers(tx, moKS.id, { ids: children.join(',') })
        check(
          'a bundle split off an opening bundle, and those made when the washer mixed opening bundles, print — not "taken back"',
          kBack.code === null && children.length >= 2 && byIds.bundles.length === children.length && byIds.missing.takenBack === 0 && byIds.missing.bundles === 0,
          { kBack, children, printed: byIds.bundles.map((b) => b.code), missing: byIds.missing },
        )
        const byLine = await bundleStickers(tx, moKS.id, { line: moKS.lines[0].id })
        const onLine = new Set(byLine.bundles.map((b) => b.id))
        check(
          "… by the line (the cutting sheet's print): they and the opening bundles they came from print; only the row taken back does not, counted as taken back",
          children.every((id) => onLine.has(id)) && [0, 2, 3].every((i) => onLine.has(kBundle(i))) && !onLine.has(kBundle(1)) && byLine.missing.takenBack === 1,
          { printed: byLine.bundles.map((b) => b.code), missing: byLine.missing },
        )

        // Process Stock (carried item 6b): a row per order line, keyed by its line — two lines of one style and colour
        // (two sales order lines) are two rows.
        const twoNew = await prepareOrder(
          tx,
          createSalesOrderSchema.parse({
            customerId: cust.id,
            brandId,
            lines: [
              { itemId: fg.id, color, totalQty: 4, unitPrice: 300, sizes: [{ sizeId: S.id, qty: 4 }] },
              { itemId: fg.id, color, totalQty: 6, unitPrice: 310, sizes: [{ sizeId: S.id, qty: 6 }] },
            ],
          }),
        )
        const so2 = await tx.salesOrder.create({ data: { ...twoNew.header, soNumber: `ZZ-SO2L-${stamp}`, status: 'CONFIRMED', createdById: user.id, lines: { create: twoNew.lines } }, include: { lines: true } })
        const mo2 = await createMo(tx, createMoSchema.parse({ soId: so2.id, lines: so2.lines.map((l) => ({ soLineId: l.id, sizes: [{ sizeId: S.id, qty: Number(l.totalQty) }] })) }), user.id)
        await applyRouting(tx, mo2.id, routing.id)
        await releaseMo(tx, mo2.id)
        const twoRows = (await psOf({ q: mo2.moNumber })).rows ?? []
        const twoLines = JSON.stringify((await tx.mOLine.findMany({ where: { moId: mo2.id }, select: { id: true } })).map((l) => l.id).sort())
        check(
          'Process Stock: a row per order line, keyed by the line — two lines of one style and colour are two rows',
          twoRows.length === 2 && JSON.stringify(twoRows.map((r) => r.moLineId).sort()) === twoLines,
          twoRows.map((r) => ({ moLineId: r.moLineId, style: r.style, colour: r.colour })),
        )

        // A removal that something unforeseen refers to (a table made for this check, rolled back) leaves the
        // order closed, with why, rather than failing the take-back. Last: it holds a lock on the orders table.
        const entryX = await tx.openingStock.create({ data: { number: `ZZ-OPSX-${stamp}`, createdById: user.id } })
        const rowX = opening({ orderRef: `ZZTX-${stamp}`, qty: 2 })
        const placedX = await placeOpeningFloor(tx, [rowX], entryX, user.id)
        await linesOf(entryX, [rowX], placedX.placed)
        const moX = await moOf(placedX.mos[0].id)
        const zzTable = `zz_takeback_ref_${stamp.toLowerCase()}`
        await tx.$executeRawUnsafe(`CREATE TABLE ld_erp.${zzTable} (mo text REFERENCES ld_erp.manufacturing_orders(id))`)
        await tx.$executeRawUnsafe(`INSERT INTO ld_erp.${zzTable} (mo) VALUES ($1)`, moX.id)
        const doneX = await refused(async () => approve((await ask(entryX.id, 'REVERSAL')).id))
        const moXAfter = await tx.manufacturingOrder.findUnique({ where: { id: moX.id }, select: { status: true, closeReason: true } })
        check(
          'an MO that cannot be removed is closed instead, saying why',
          doneX.code === null && moXAfter?.status === 'CLOSED' && (moXAfter.closeReason ?? '').includes(entryX.number) && (await piecesOf(placedX.placed.get(rowX.key)!.bundleId)) === 0,
          { doneX, moXAfter },
        )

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
