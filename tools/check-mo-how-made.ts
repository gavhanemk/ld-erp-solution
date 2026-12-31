/**
 * Job work Part 2 — how an order is made (30 Dec 2026, the owner; docs/superpowers/specs/
 * 2026-12-30-job-work-from-orders-design.md): our factory, some processes outside, or a complete outsource; the job
 * worker each outside stage goes to; the order's Job Work tab.
 *
 *   npx tsx tools/check-mo-how-made.ts --pure    the shared rule only, no database
 *   npx tsx tools/check-mo-how-made.ts           the rule, then the local test database
 *
 * The database part runs on the local demo database only (lderp_demo) inside one transaction that always rolls back:
 * nothing is kept and no number series moves. It uses the demo style LD-SH-2605 and its routing RT-SH-WASH.
 */
import { makeModeOf, planStages, type JobWorkPlan } from '../packages/shared/src/index'

let passed = 0
let failed = 0
const check = (what: string, ok: boolean, got?: unknown) => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${ok ? '' : `  — got ${JSON.stringify(got)}`}`)
}

type Stage = { name: string; sequence: number; kind: string; isQcStep?: boolean; operationId: string; execution: 'IN_HOUSE' | 'OUTSOURCED'; jobWorkerId?: string | null; ratePerPiece?: number | null }
const st = (sequence: number, name: string, kind: string, execution: 'IN_HOUSE' | 'OUTSOURCED' = 'IN_HOUSE'): Stage => ({ sequence, name, kind, operationId: `op-${name}`, execution, ratePerPiece: 1 })
// The demo's washed denim shirt (RT-SH-WASH), with Washing done outside as its routing has it.
const route: Stage[] = [
  st(1, 'Cutting', 'CUTTING'),
  st(2, 'Cutting QC', 'QC'),
  st(3, 'Stitching', 'STITCHING'),
  st(4, 'Washing', 'OTHER', 'OUTSOURCED'),
  st(5, 'Line QC', 'QC'),
  st(6, 'Kaj Button', 'OTHER'),
  st(7, 'Finishing', 'FINISHING'),
  st(8, 'Final QC', 'QC'),
  st(9, 'Packing', 'PACKING'),
]
const outNames = (steps: Stage[], planned: ReturnType<typeof planStages>) => steps.filter((_, i) => planned[i].execution === 'OUTSOURCED').map((s) => s.name).join(', ')
const plan = (p: Partial<JobWorkPlan>): JobWorkPlan => ({ mode: null, jobWorkerId: null, rate: null, rows: [], ...p })

function pureChecks() {
  const none = planStages(route, plan({}))
  check('no choice stored: the stages stay as the routing has them', outNames(route, none) === 'Washing', outNames(route, none))
  const ours = planStages(route, plan({ mode: 'IN_HOUSE' }))
  check('Our factory: no stage goes out, not even the routing’s own', !ours.some((p) => p.execution === 'OUTSOURCED' || p.jobWorkerId), ours)
  const complete = planStages(route, plan({ mode: 'COMPLETE_OUTSOURCE', jobWorkerId: 'W1' }))
  check('Complete outsource: cutting to finishing go out', outNames(route, complete) === 'Cutting, Cutting QC, Stitching, Washing, Line QC, Kaj Button, Finishing', outNames(route, complete))
  check('…all to the one job worker', complete.filter((p) => p.execution === 'OUTSOURCED').every((p) => p.jobWorkerId === 'W1'), complete)
  check('…Final QC and Packing stay ours, with no job worker', complete[7].execution === 'IN_HOUSE' && complete[8].execution === 'IN_HOUSE' && !complete[7].jobWorkerId, complete.slice(7))
  const some = planStages(route, plan({ mode: 'SOME_OUTSIDE', rows: [{ operationId: 'op-Kaj Button', jobWorkerId: 'W2', rate: 4 }] }))
  check('Some processes outside: the BOM’s Kaj Button goes out, and the routing’s Washing stays out', outNames(route, some) === 'Washing, Kaj Button', outNames(route, some))
  check('…Kaj Button with its row’s job worker and rate', some[5].jobWorkerId === 'W2' && some[5].ratePerPiece === 4, some[5])
  const noRate = planStages(route, plan({ mode: 'SOME_OUTSIDE', rows: [{ operationId: 'op-Kaj Button', jobWorkerId: null, rate: null }] }))
  check('…a row with no rate keeps the stage’s own', noRate[5].ratePerPiece === 1 && noRate[5].execution === 'OUTSOURCED', noRate[5])

  const applied = (planned: ReturnType<typeof planStages>) => route.map((s, i) => ({ ...s, ...planned[i] }))
  check('the exact complete outsource with one job worker stays Complete', makeModeOf(applied(complete), 'COMPLETE_OUTSOURCE') === 'COMPLETE_OUTSOURCE')
  const oneIn = applied(complete).map((s) => (s.name === 'Kaj Button' ? { ...s, execution: 'IN_HOUSE' as const, jobWorkerId: null } : s))
  check('one stage brought in: Some processes outside', makeModeOf(oneIn, 'COMPLETE_OUTSOURCE') === 'SOME_OUTSIDE')
  const twoWorkers = applied(complete).map((s) => (s.name === 'Washing' ? { ...s, jobWorkerId: 'W9' } : s))
  check('two job workers: Some processes outside', makeModeOf(twoWorkers, 'COMPLETE_OUTSOURCE') === 'SOME_OUTSIDE')
  check('none outside: Our factory', makeModeOf(applied(ours), 'SOME_OUTSIDE') === 'IN_HOUSE')
  check('never taken up to Complete by itself', makeModeOf(applied(complete), 'SOME_OUTSIDE') === 'SOME_OUTSIDE')
  // The order's own choice (31 Dec 2026): exactly its processes go out; the routing's own Washing comes in.
  const exact = planStages(route, plan({ mode: 'SOME_OUTSIDE', rows: [{ operationId: 'op-Kaj Button', jobWorkerId: 'W2', rate: 5 }], exact: true }))
  check('the order’s own processes: only Kaj Button goes out, Washing comes in', outNames(route, exact) === 'Kaj Button', outNames(route, exact))
}

const ROLLBACK = new Error('ROLLBACK')

async function databaseChecks() {
  const { prisma } = await import('../packages/database/src/index')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_demo') {
    console.log(`Refusing to run on ${db}: the local test database lderp_demo only.`)
    process.exitCode = 2
    await prisma.$disconnect()
    return
  }
  const { createMo, createMoSchema, editMo } = await import('../apps/api/src/routes/production.routes')
  const { applyRouting, editRoute, routeFromRouting } = await import('../apps/api/src/services/route.service')
  const { bomJobWorkPlan, howMadeBlock, unitStillFits } = await import('../apps/api/src/services/moHowMade.service')

  // A stage's unit is kept only while it still fits.
  check('a unit kept when the stage is done where it was', unitStillFits({ execution: 'OUTSOURCED', unitSupplierId: 'W1' }, { execution: 'OUTSOURCED', jobWorkerId: 'W1' }))
  check('…cleared when the stage moves between ours and outside', !unitStillFits({ execution: 'IN_HOUSE', unitSupplierId: null }, { execution: 'OUTSOURCED', jobWorkerId: 'W1' }))
  check('…cleared when it is another job worker’s unit', !unitStillFits({ execution: 'OUTSOURCED', unitSupplierId: 'W2' }, { execution: 'OUTSOURCED', jobWorkerId: 'W1' }))
  const { moJobWork } = await import('../apps/api/src/services/moJobWork.service')

  const style = await prisma.style.findUniqueOrThrow({ where: { code: 'LD-SH-2605' }, include: { sizeGroup: { include: { sizes: true } } } })
  const routing = await prisma.routing.findFirstOrThrow({ where: { code: 'RT-SH-WASH' }, select: { id: true } })
  const fgTemplate = await prisma.item.findUniqueOrThrow({ where: { code: 'FG-SHRT-001' } })
  const fabric = await prisma.item.findUniqueOrThrow({ where: { code: 'FAB-DEN-001' } })
  const kaj = await prisma.operation.findFirstOrThrow({ where: { code: 'OP-KAJ' }, select: { id: true } })
  const user = await prisma.user.findFirstOrThrow({ where: { email: 'admin@ldcottonmills.com' }, select: { id: true } })
  // The demo's own suppliers, their state set (the e-way bill reads it): not one added by hand while testing.
  const [w1, w2] = await prisma.supplier.findMany({ where: { isActive: true, state: { not: null } }, orderBy: { code: 'asc' }, take: 2, select: { id: true, name: true } })
  const size = style.sizeGroup?.sizes.sort((a, b) => a.sequence - b.sequence)[0]
  const stamp = Date.now().toString(36).toUpperCase()
  const brand = await prisma.brand.findFirstOrThrow({ where: { isActive: true, type: 'LD_COTTON_MILLS' }, select: { id: true } })

  try {
    await prisma.$transaction(
      async (tx) => {
        await tx.supplier.updateMany({ where: { id: { in: [w1.id, w2.id] } }, data: { isJobWorker: true } })
        // Two colours of their own, each with a finished item and an approved BOM: one costed as a complete
        // outsource, one with Kaj Button sent out.
        const colourOf = async (color: string, costLines: Array<Record<string, unknown>>) => {
          await tx.style.update({ where: { id: style.id }, data: { colors: { push: color } } })
          await tx.item.create({
            data: { code: `ZZ-FG-${stamp}-${color.length}`, name: `Test ${color}`, type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 300, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId },
          })
          return tx.bOM.create({
            data: {
              styleId: style.id,
              color,
              version: '1.0',
              status: 'APPROVED',
              approvedAt: new Date(),
              lines: { create: [{ componentItemId: fabric.id, qtyPerUnit: 1.42, wastagePercent: 0, effectiveQty: 1.42, unitCost: 210, sortOrder: 0 }] },
              costLines: { create: costLines as never },
            },
          })
        }
        const whole = `ZZ Whole ${stamp}`
        const kajOnly = `ZZ Kaj ${stamp}`
        const bomWhole = await colourOf(whole, [{ kind: 'JOB_WORK', name: 'Complete outsource', value: 120, amount: 120, completeOutsource: true, supplierId: w1.id }])
        const bomKaj = await colourOf(kajOnly, [{ kind: 'JOB_WORK', name: 'Kaj Button', value: 4, amount: 4, operationId: kaj.id, supplierId: w2.id }])
        const line = (color: string) => ({ styleId: style.id, color, ...(size ? { sizes: [{ sizeId: size.id, qty: 100 }] } : { qty: 100 }) })
        const base = { brandId: style.brandId ?? brand.id, purpose: 'STOCK' as const }

        const planWhole = await bomJobWorkPlan(tx, bomWhole.id)
        check('the BOM’s plan: a complete outsource to its job worker at its rate', planWhole.mode === 'COMPLETE_OUTSOURCE' && planWhole.jobWorkerId === w1.id && planWhole.rate === 120, planWhole)
        const planKaj = await bomJobWorkPlan(tx, bomKaj.id)
        check('…or its process rows', planKaj.mode === 'SOME_OUTSIDE' && planKaj.rows.length === 1 && planKaj.rows[0].operationId === kaj.id && planKaj.rows[0].jobWorkerId === w2.id, planKaj)

        // Complete outsource.
        const mo1 = await createMo(tx, createMoSchema.parse({ ...base, makeMode: 'COMPLETE_OUTSOURCE', outsourceJobWorkerId: w1.id, outsourceRate: 120, lines: [line(whole)] }), user.id)
        check('a new order keeps How it’s made', mo1.makeMode === 'COMPLETE_OUTSOURCE' && mo1.outsourceJobWorker?.id === w1.id && Number(mo1.outsourceRate) === 120, { m: mo1.makeMode, r: mo1.outsourceRate })
        await applyRouting(tx, mo1.id, routing.id)
        const steps1 = await tx.mOStep.findMany({ where: { moId: mo1.id }, orderBy: { sequence: 'asc' }, select: { id: true, name: true, operationId: true, departmentId: true, execution: true, jobWorkerId: true, workstationId: true, isQcStep: true, skip: true } })
        const out1 = steps1.filter((s) => s.execution === 'OUTSOURCED')
        check('its stages loaded: cutting to finishing outside', out1.map((s) => s.name).join(', ') === 'Cutting, Cutting QC, Stitching, Washing, Line QC, Kaj Button, Finishing', out1.map((s) => s.name))
        check('…each with the order’s job worker, and no unit of ours', out1.every((s) => s.jobWorkerId === w1.id && !s.workstationId), out1)
        const ours1 = steps1.filter((s) => s.execution === 'IN_HOUSE')
        check('…Final QC and Packing ours, with no job worker', ours1.map((s) => s.name).join(', ') === 'Final QC, Packing' && ours1.every((s) => !s.jobWorkerId), ours1.map((s) => s.name))
        const tab1 = await moJobWork(tx, mo1.id)
        check('the Job Work tab: one Complete outsource row, not sent yet', tab1.rows.length === 1 && tab1.rows[0].process === 'Complete outsource' && tab1.rows[0].jobWorker?.id === w1.id && tab1.rows[0].status === 'NOT_SENT', tab1.rows)

        // Kaj Button brought in on Set up stages: the order is now Some processes outside.
        const asSent = steps1.map((s) => ({ id: s.id, operationId: s.operationId, departmentId: s.departmentId, execution: s.execution, jobWorkerId: s.jobWorkerId, workstationId: s.workstationId, isQcStep: s.isQcStep, skip: s.skip }))
        await editRoute(tx, mo1.id, { reason: 'Kaj button done here', steps: asSent.map((s) => (s.operationId === kaj.id ? { ...s, execution: 'IN_HOUSE' as const, jobWorkerId: null } : s)) })
        const after1 = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: mo1.id }, select: { makeMode: true, outsourceJobWorkerId: true, outsourceRate: true } })
        check('one stage brought in: the order reads Some processes outside', after1.makeMode === 'SOME_OUTSIDE', after1)
        check('…and keeps the agreed job worker and rate', after1.outsourceJobWorkerId === w1.id && Number(after1.outsourceRate) === 120, after1)
        const tab1b = await moJobWork(tx, mo1.id)
        check('…and its Job Work tab shows each outside stage', tab1b.rows.length === 6 && !tab1b.rows.some((r) => r.process === 'Kaj Button'), tab1b.rows.map((r) => r.process))

        // A unit of another job worker's on a stage sent to w1 would send the work to the wrong place.
        const washing1 = (await tx.mOStep.findFirstOrThrow({ where: { moId: mo1.id, name: 'Washing' }, select: { departmentId: true } })).departmentId
        const w2Unit = await tx.workstation.create({ data: { code: `ZZ-WS-${stamp}`, name: `ZZ unit ${stamp}`, departmentId: washing1, type: 'JOB_WORK', supplierId: w2.id } })
        const nowU = await tx.mOStep.findMany({ where: { moId: mo1.id }, orderBy: { sequence: 'asc' }, select: { id: true, name: true, operationId: true, departmentId: true, execution: true, jobWorkerId: true, workstationId: true, isQcStep: true, skip: true } })
        let refusedU = ''
        await editRoute(tx, mo1.id, { reason: 'Washing at their unit', steps: nowU.map((s) => (s.name === 'Washing' ? { ...s, workstationId: w2Unit.id } : s)) }).catch((e) => (refusedU = e.code))
        check('another job worker’s unit on a stage going to w1 is refused', refusedU === 'STEP_UNIT_WORKER', refusedU)

        // A job worker newly picked on a stage must be in use.
        await tx.supplier.update({ where: { id: w2.id }, data: { isActive: false } })
        let refused = ''
        // The stages as they now are (a save writes the stages after the pieces afresh).
        const now1 = await tx.mOStep.findMany({ where: { moId: mo1.id }, orderBy: { sequence: 'asc' }, select: { id: true, name: true, operationId: true, departmentId: true, execution: true, jobWorkerId: true, workstationId: true, isQcStep: true, skip: true } })
        await editRoute(tx, mo1.id, { reason: 'Washing elsewhere', steps: now1.map((s) => (s.name === 'Washing' ? { ...s, jobWorkerId: w2.id } : s)) }).catch((e) => (refused = e.code))
        check('a switched-off job worker picked on a stage is refused', refused === 'MO_JOB_WORKER_INACTIVE', refused)
        refused = ''
        await createMo(tx, createMoSchema.parse({ ...base, makeMode: 'COMPLETE_OUTSOURCE', outsourceJobWorkerId: w2.id, lines: [line(whole)] }), user.id).catch((e) => (refused = e.code))
        check('…and on a new order', refused === 'MO_JOB_WORKER_INACTIVE', refused)
        await tx.supplier.update({ where: { id: w2.id }, data: { isActive: true } })

        // Some processes outside, from the BOM's Kaj Button row.
        const mo2 = await createMo(tx, createMoSchema.parse({ ...base, makeMode: 'SOME_OUTSIDE', lines: [line(kajOnly)] }), user.id)
        await applyRouting(tx, mo2.id, routing.id)
        const steps2 = await tx.mOStep.findMany({ where: { moId: mo2.id }, orderBy: { sequence: 'asc' }, select: { id: true, name: true, operationId: true, execution: true, jobWorkerId: true, ratePerPiece: true } })
        const kaj2 = steps2.find((s) => s.operationId === kaj.id)!
        check('Some processes outside: the BOM’s Kaj Button goes out with its job worker and rate', kaj2.execution === 'OUTSOURCED' && kaj2.jobWorkerId === w2.id && Number(kaj2.ratePerPiece) === 4, kaj2)

        // No choice sent (another path, an old order): the routing's own stages.
        const mo3 = await createMo(tx, createMoSchema.parse({ ...base, lines: [line(kajOnly)] }), user.id)
        await applyRouting(tx, mo3.id, routing.id)
        const routingOut = (await tx.routingStep.findMany({ where: { routingId: routing.id }, orderBy: { sequence: 'asc' }, select: { execution: true } })).map((s) => s.execution).join(',')
        const steps3 = (await tx.mOStep.findMany({ where: { moId: mo3.id }, orderBy: { sequence: 'asc' }, select: { execution: true } })).map((s) => s.execution).join(',')
        check('no choice stored: the stages are the routing’s own', mo3.makeMode === null && steps3 === routingOut, { steps3, routingOut })

        // Our factory: nothing outside, even what the routing sends out.
        const mo4 = await createMo(tx, createMoSchema.parse({ ...base, makeMode: 'IN_HOUSE', lines: [line(kajOnly)] }), user.id)
        await applyRouting(tx, mo4.id, routing.id)
        const out4 = await tx.mOStep.count({ where: { moId: mo4.id, execution: 'OUTSOURCED' } })
        check('Our factory: no stage outside', out4 === 0, out4)

        // A complete outsource with no rate typed (a user who cannot see costs): the BOM's rate.
        const mo5 = await createMo(tx, createMoSchema.parse({ ...base, makeMode: 'COMPLETE_OUTSOURCE', outsourceJobWorkerId: w1.id, lines: [line(whole)] }), user.id)
        const rate5 = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: mo5.id }, select: { outsourceRate: true } })
        check('no rate typed: the order takes the BOM’s rate', Number(rate5.outsourceRate) === 120, rate5)
        // Stages read again from the routing still go where How it's made sends them.
        await applyRouting(tx, mo5.id, routing.id)
        await routeFromRouting(tx, mo5.id, { reason: 'Read the routing again' })
        const steps5 = await tx.mOStep.findMany({ where: { moId: mo5.id, execution: 'OUTSOURCED' }, orderBy: { sequence: 'asc' }, select: { name: true, jobWorkerId: true } })
        const mode5 = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: mo5.id }, select: { makeMode: true } })
        check('routing read again: cutting to finishing still go to the job worker', steps5.map((s) => s.name).join(', ') === 'Cutting, Cutting QC, Stitching, Washing, Line QC, Kaj Button, Finishing' && steps5.every((s) => s.jobWorkerId === w1.id), steps5)
        check('…and the order is still a complete outsource', mode5.makeMode === 'COMPLETE_OUTSOURCE', mode5)

        // Some processes outside, ticked on the order (31 Dec 2026): exactly those go out.
        const mo6 = await createMo(tx, createMoSchema.parse({ ...base, makeMode: 'SOME_OUTSIDE', outsideProcesses: [{ operationId: kaj.id, jobWorkerId: w1.id, rate: 5 }], lines: [line(kajOnly)] }), user.id)
        await applyRouting(tx, mo6.id, routing.id)
        const steps6 = await tx.mOStep.findMany({ where: { moId: mo6.id, execution: 'OUTSOURCED' }, select: { name: true, jobWorkerId: true, ratePerPiece: true } })
        check('ticked on the order: only Kaj Button goes out, with the job worker and rate typed', steps6.length === 1 && steps6[0].name === 'Kaj Button' && steps6[0].jobWorkerId === w1.id && Number(steps6[0].ratePerPiece) === 5, steps6)
        // A rate left out (someone who may not see costs): the BOM's.
        const mo7 = await createMo(tx, createMoSchema.parse({ ...base, makeMode: 'SOME_OUTSIDE', outsideProcesses: [{ operationId: kaj.id, jobWorkerId: w2.id }], lines: [line(kajOnly)] }), user.id)
        const own7 = await tx.mOOutsideProcess.findMany({ where: { moId: mo7.id }, select: { rate: true, jobWorkerId: true } })
        check('a process with no rate typed takes the BOM’s job work rate', own7.length === 1 && Number(own7[0].rate) === 4 && own7[0].jobWorkerId === w2.id, own7)
        refused = ''
        await createMo(tx, createMoSchema.parse({ ...base, makeMode: 'SOME_OUTSIDE', outsideProcesses: [], lines: [line(kajOnly)] }), user.id).catch((e) => (refused = e.code))
        check('some processes outside with none ticked is refused', refused === 'OUTSIDE_NONE', refused)
        // A stage changed in Set up stages: the order's own list follows.
        const now6 = await tx.mOStep.findMany({ where: { moId: mo6.id }, orderBy: { sequence: 'asc' }, select: { id: true, name: true, operationId: true, departmentId: true, execution: true, jobWorkerId: true, workstationId: true, isQcStep: true, skip: true } })
        await editRoute(tx, mo6.id, { reason: 'Washing out too', steps: now6.map((s) => (s.name === 'Washing' ? { ...s, execution: 'OUTSOURCED' as const, jobWorkerId: w2.id, workstationId: null } : s)) })
        const own6 = await tx.mOOutsideProcess.findMany({ where: { moId: mo6.id }, orderBy: { sortOrder: 'asc' }, select: { operation: { select: { name: true } }, jobWorkerId: true } })
        check('…and Washing sent out in Set up stages joins it', own6.map((r) => r.operation.name).join(', ') === 'Washing, Kaj Button' && own6[0].jobWorkerId === w2.id, own6)
        // The edit form changing them: the stages follow.
        await editMo(tx, mo6.id, { ...base, makeMode: 'SOME_OUTSIDE', outsideProcesses: [{ operationId: kaj.id, jobWorkerId: w2.id, rate: 6 }], lines: [line(kajOnly)] } as never)
        const after6 = await tx.mOStep.findMany({ where: { moId: mo6.id, execution: 'OUTSOURCED' }, select: { name: true, jobWorkerId: true, ratePerPiece: true } })
        check('the MO form changing them moves the stages', after6.length === 1 && after6[0].name === 'Kaj Button' && after6[0].jobWorkerId === w2.id && Number(after6[0].ratePerPiece) === 6, after6)

        // The Job Work tab's route: before the stages are loaded, planned from the routing.
        const mo8 = await createMo(tx, createMoSchema.parse({ ...base, makeMode: 'COMPLETE_OUTSOURCE', outsourceJobWorkerId: w1.id, outsourceRate: 120, lines: [line(whole)] }), user.id)
        const tab8 = await moJobWork(tx, mo8.id)
        const inBlock = tab8.route.filter((s) => s.role === 'COMPLETE').map((s) => s.name).join(', ')
        check('the tab’s route, before stages are loaded: cutting to finishing in the job worker’s block', inBlock === 'Cutting, Cutting QC, Stitching, Washing, Line QC, Kaj Button, Finishing', tab8.route)
        check('…Final QC ours and marked, Packing ours', tab8.route.find((s) => s.role === 'FINAL_QC')?.name === 'Final QC' && tab8.route.find((s) => s.kind === 'PACKING')?.execution === 'IN_HOUSE', tab8.route)
        check('…the complete outsource row at ₹120 for the order’s 100 pieces', tab8.rows[0]?.rate === 120 && tab8.pieces === 100, { rate: tab8.rows[0]?.rate, pieces: tab8.pieces })
        const mo9 = await createMo(tx, createMoSchema.parse({ ...base, makeMode: 'SOME_OUTSIDE', outsideProcesses: [{ operationId: kaj.id, jobWorkerId: w2.id, rate: 4 }], lines: [line(kajOnly)] }), user.id)
        const tab9 = await moJobWork(tx, mo9.id)
        check('some processes outside, before stages: the tab lists Kaj Button with its job worker and rate, the rest ours', tab9.rows.length === 1 && tab9.rows[0].process === 'Kaj Button' && tab9.rows[0].jobWorker?.id === w2.id && tab9.rows[0].rate === 4 && tab9.route.filter((s) => s.execution === 'OUTSOURCED').length === 1, { rows: tab9.rows, out: tab9.route.filter((s) => s.execution === 'OUTSOURCED') })

        // Something gone out: the choice stays.
        const fresh = await howMadeBlock(tx, mo2.id)
        check('nothing gone out: How it’s made may change', fresh === null, fresh)
        const order = await tx.jobWorkOrder.create({ data: { orderNumber: `ZZ-JW-${stamp}`, moId: mo2.id, stepId: kaj2.id, vendorId: w2.id, operationId: kaj.id, status: 'RELEASED', source: 'FLOOR', createdById: user.id } })
        refused = ''
        await editMo(tx, mo2.id, { ...base, makeMode: 'IN_HOUSE', lines: [line(kajOnly)] } as never).catch((e) => (refused = e.code))
        check('work given to a job worker: changing How it’s made is refused', refused === 'HOW_MADE_FIXED', refused)
        const tab2 = await moJobWork(tx, mo2.id)
        const kajRow = tab2.rows.find((r) => r.process === 'Kaj Button')
        // Once work has gone out, a stage changed one by one does not change How it's made.
        const steps4 = await tx.mOStep.findMany({ where: { moId: mo4.id }, orderBy: { sequence: 'asc' }, select: { id: true, name: true, operationId: true, departmentId: true, execution: true, jobWorkerId: true, workstationId: true, isQcStep: true, skip: true } })
        const kaj4 = steps4.find((s) => s.operationId === kaj.id)!
        await tx.jobWorkOrder.create({ data: { orderNumber: `ZZ-JW4-${stamp}`, moId: mo4.id, stepId: kaj4.id, vendorId: w2.id, operationId: kaj.id, status: 'RELEASED', source: 'FLOOR', createdById: user.id } })
        await editRoute(tx, mo4.id, { reason: 'Washing outside', steps: steps4.map((s) => (s.name === 'Washing' ? { ...s, execution: 'OUTSOURCED' as const, jobWorkerId: w1.id, workstationId: null } : s)) })
        const mode4 = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: mo4.id }, select: { makeMode: true } })
        check('work gone out: a stage sent out later leaves How it’s made as it was', mode4.makeMode === 'IN_HOUSE', mode4)
        check('the Job Work tab puts the floor order on its stage, with its job worker', !!kajRow && kajRow.orders.some((o) => o.id === order.id) && kajRow.jobWorker?.id === w2.id, tab2.rows)

        throw ROLLBACK
      },
      { timeout: 120_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) {
      failed++
      console.log(`FAIL  the database walk ran to the end  — ${(e as Error).message}`)
    }
  } finally {
    await prisma.$disconnect()
  }
}

async function main() {
  pureChecks()
  if (!process.argv.includes('--pure')) await databaseChecks()
  console.log(`DONE: ${passed} passed, ${failed} failed`)
  if (failed) process.exitCode = 1
}
void main()
