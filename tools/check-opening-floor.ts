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
 */
import { prisma } from '../packages/database/src/index'
import { createSalesOrderSchema, prepareOrder } from '../apps/api/src/routes/sales.routes'
import { createMo, createMoSchema, releaseMo } from '../apps/api/src/routes/production.routes'
import { applyRouting } from '../apps/api/src/services/route.service'
import { destinationsOf, figuresFrom, stepFigures, syncProgress } from '../apps/api/src/services/floor.service'
import { postEvent } from '../apps/api/src/services/wip.service'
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
        const releasedMo = async (tag: string, qty: number) => {
          const { header, lines } = await prepareOrder(tx, createSalesOrderSchema.parse({ customerId: cust.id, brandId, lines: [{ itemId: fg.id, color, totalQty: qty, unitPrice: 300, sizes: [{ sizeId: S.id, qty }] }] }))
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
