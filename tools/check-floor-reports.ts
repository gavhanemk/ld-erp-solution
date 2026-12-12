/**
 * The floor reports (docs/16 §9, S10; Phase 6), on a whole database, read
 * only: each tab runs with its own defaults and builds its workbook, and each
 * reconciles to the ledger it reads —
 *
 *   - the live WIP map's pieces are the floor ledger's open balances, and its
 *     rolls are exactly the packages on the floor;
 *   - stage yield's in hand, done-and-waiting and short agree with the
 *     balances, stage by stage;
 *   - the difference log has a row for every +DAMAGED, +REJECTED and +SHORT
 *     entry not undone;
 *   - the scorecard's confirmed and planned pieces are the work entries
 *     named to contractors that month, and nothing planned is scored;
 *   - roll reconciliation's tabs both run.
 *
 *   npx tsx ../../tools/check-floor-reports.ts        (from apps/api)
 */
import { prisma } from '../packages/database/src/index'
import { REPORTS } from '../apps/api/src/reports/registry'
import { everyTab } from '../apps/api/src/reports/sections'
import { buildWorkbook } from '../apps/api/src/reports/workbook'
import { ROW_CAP, type ReportDefinition } from '../apps/api/src/reports/types'
import { balancesOf, TERMINAL } from '../apps/api/src/services/wip.service'
import { oldAfterDays, stageTimes } from '../apps/api/src/reports/definitions/floor-shared'

let pass = 0, fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 400)}` : ''}`)
}
const FLOOR = ['roll-reconciliation', 'floor-differences', 'floor-performance', 'contractor-scorecard', 'live-wip-map']

async function run(def: ReportDefinition, params: Record<string, string> = {}) {
  return prisma.$transaction((tx) => def.run({ prisma, tx, params, rowCap: ROW_CAP }), { timeout: 600_000, maxWait: 20_000 })
}

async function main() {
  const tabs = everyTab(REPORTS.filter((r) => FLOOR.includes(r.id)))
  check(`the registry has the floor reports and their tabs (${tabs.length})`, FLOOR.every((id) => REPORTS.some((r) => r.id === id)) && tabs.length === 8, tabs.map((t) => t.title))
  for (const t of tabs) {
    const started = Date.now()
    try {
      const out = await run(t)
      const wb = await buildWorkbook({ def: t, result: out, params: {}, runBy: 'Check', periodLabel: 'Everything on record' }).catch((e: Error) => e)
      check(`${t.title}: runs (${out.rows.length} rows, ${Date.now() - started} ms), with caveats, and its workbook builds`, out.rows.length <= ROW_CAP && (out.analysis?.caveats.length ?? 0) > 0 && !(wb instanceof Error), wb instanceof Error ? wb.message : undefined)
    } catch (e) {
      check(`${t.title}: runs`, false, String((e as Error).message ?? e))
    }
  }

  // ── The live WIP map against the ledger and the packages ──
  const map = (await run(REPORTS.find((r) => r.id === 'live-wip-map')!)).rows as Array<Record<string, unknown>>
  const open = await prisma.wipEntry.groupBy({ by: ['bundleId', 'stepId', 'vendorId', 'bucket'], _sum: { qty: true } })
  const ledgerPieces = open.filter((b) => (b._sum.qty ?? 0) > 0 && !TERMINAL.includes(b.bucket)).reduce((s, b) => s + (b._sum.qty ?? 0), 0)
  const onFloor = await prisma.stockPackage.count({ where: { status: 'ON_FLOOR' } })
  if (map.length < ROW_CAP) {
    check('the live WIP map’s pieces are the floor ledger’s open balances', map.filter((r) => r.kind === 'BUNDLE').reduce((s, r) => s + Number(r.qty), 0) === ledgerPieces, ledgerPieces)
    check('…and its rolls are exactly the packages on the floor', map.filter((r) => r.kind === 'ROLL').length === onFloor, onFloor)
  }

  // ── Stage yield against the balances, for the open orders ──
  const yieldRows = (await run(REPORTS.find((r) => r.id === 'floor-performance')!)).rows as Array<Record<string, unknown>>
  const mos = await prisma.manufacturingOrder.findMany({
    where: { status: { notIn: ['DRAFT', 'COMPLETED', 'CLOSED'] }, steps: { some: {} } },
    take: 300,
    orderBy: { moNumber: 'asc' },
    select: { id: true, moNumber: true, steps: { select: { id: true, name: true } } },
  })
  let compared = 0
  const off: unknown[] = []
  for (const mo of mos.slice(0, 40)) {
    const held = await balancesOf(prisma as never, mo.id)
    for (const s of mo.steps) {
      const row = yieldRows.find((r) => r.mo === mo.moNumber && r.stage === s.name)
      if (!row) continue
      const at = (bucket: string, vendor: boolean) => held.filter((b) => b.stepId === s.id && b.bucket === bucket && !!b.vendorId === vendor).reduce((t, b) => t + b.qty, 0)
      compared++
      if (row.inHand !== at('WIP', false) || row.waiting !== at('DONE', false) || row.short !== at('SHORT', false)) off.push([mo.moNumber, s.name, row.inHand, at('WIP', false)])
    }
  }
  check(`stage yield agrees with the balances, stage by stage (${compared} stages of ${Math.min(40, mos.length)} open orders)`, off.length === 0, off.slice(0, 5))

  // ── Turnaround: on our floor, the process's normal turnaround, else the days-held setting; at a unit, its order's due date ──
  const times = await prisma.$transaction((tx) => stageTimes(tx, { from: new Date(0), to: new Date(), cap: ROW_CAP }), { timeout: 600_000 })
  const norm = await oldAfterDays()
  const steps = await prisma.mOStep.findMany({ where: { id: { in: [...new Set(times.map((t) => t.stepId))] } }, select: { id: true, operation: { select: { normalTurnaroundDays: true } } } })
  const own = new Map(steps.map((s) => [s.id, s.operation.normalTurnaroundDays]))
  const wrong = times.filter((t) => {
    if (t.unit) return t.dueFrom !== (t.due ? 'ORDER' : null)
    const days = own.get(t.stepId)
    const start = t.countedIn!
    return t.dueFrom !== (days != null ? 'PROCESS' : 'SETTING') || t.due!.getTime() - start.getTime() !== (days ?? norm) * 86_400_000
  })
  check(`turnaround’s due dates follow the rule on every bundle-stage (${times.length}: ${times.filter((t) => t.dueFrom === 'PROCESS').length} by a process, ${times.filter((t) => t.dueFrom === 'SETTING').length} by the setting, ${times.filter((t) => t.unit).length} at a unit)`, wrong.length === 0, wrong.slice(0, 3))

  // ── The difference log against the floor's loss rows ──
  const diffs = (await run(REPORTS.find((r) => r.id === 'floor-differences')!, { kind: 'PIECES' })).rows as Array<Record<string, unknown>>
  const lossRows = await prisma.wipEntry.count({ where: { bucket: { in: ['DAMAGED', 'REJECTED', 'SHORT'] }, qty: { gt: 0 }, eventType: { not: 'REVERSAL' }, event: { reversedAt: null } } })
  const layRejects = await prisma.cuttingOrder.findMany({ where: { status: { not: 'CANCELLED' } }, select: { rejectedBreakup: true } })
  const rejectRows = layRejects.reduce((s, l) => s + Object.values((l.rejectedBreakup ?? {}) as Record<string, number>).filter((n) => Number(n) > 0).length, 0)
  if (lossRows + rejectRows < ROW_CAP) check(`the difference log has a row for every floor loss (${lossRows}) and every lay reject by size (${rejectRows})`, diffs.length === lossRows + rejectRows, diffs.length)
  check('every floor difference says who pays, or that no reason was named', diffs.every((d) => typeof d.paidBy === 'string' && d.paidBy.length > 0))

  // ── The scorecard: confirmed and planned apart, nothing planned scored ──
  const ist = new Date(Date.now() + 5.5 * 3_600_000)
  const first = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - 5.5 * 3_600_000)
  const card = (await run(REPORTS.find((r) => r.id === 'contractor-scorecard')!)).rows as Array<Record<string, unknown>>
  const work = await prisma.wipEntry.findMany({
    where: { qty: { gt: 0 }, eventType: 'PROCESS', bucket: { in: ['DONE', 'DAMAGED', 'REJECTED', 'REWORK', 'B_GRADE', 'SHORT'] }, event: { reversedAt: null, createdAt: { gte: first }, contractorId: { not: null } } },
    select: { qty: true, event: { select: { contractorSource: true } } },
  })
  const confirmed = work.filter((w) => w.event.contractorSource === 'SIGNED_IN' || w.event.contractorSource === 'PICKED').reduce((s, w) => s + w.qty, 0)
  const planned = work.filter((w) => w.event.contractorSource === 'PLANNED').reduce((s, w) => s + w.qty, 0)
  check(
    `the scorecard scores the confirmed pieces (${confirmed}) and keeps the planned (${planned}) apart`,
    card.reduce((s, r) => s + Number(r.pieces), 0) === confirmed && card.reduce((s, r) => s + Number(r.planned), 0) === planned,
    [card.reduce((s, r) => s + Number(r.pieces), 0), card.reduce((s, r) => s + Number(r.planned), 0)],
  )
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
