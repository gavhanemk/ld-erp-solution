import ExcelJS from 'exceljs'
import type { Prisma } from '@prisma/client'
import { prisma } from '@ld-erp/database'
import { garmentKey } from '@ld-erp/shared'
import { AppError } from '../middleware/errorHandler'
import { addDropdowns, addHowToSheet, addTemplateSheet, readSheetRows, type SheetColumn } from '../lib/sheet'
import { createRoutingSchema } from '../schemas/master.schemas'
import { createRouting, updateRouting } from './routing.service'
import { assertAssignable, garmentTypes } from './garmentType.service'
import { trackedRoutings } from './styleTrack.service'

/*
 * Routings and which style follows which, in and out of Excel (2–3 Dec 2026).
 *
 * A routing sheet has one row per step. Whom the routing is for is said by
 * Garment Type (a template every style of that type follows, or "Any
 * style") and/or Style Code (a routing for that one style); the rows that say
 * the same make one routing, in Step No. order. Name and code are given by
 * the system. A routing already there for the same garment type or style is
 * shown as Update, to choose Update or Skip; nothing is changed silently.
 * Saving runs every routing through the same createRouting / updateRouting
 * the form uses, in one transaction: one refusal and nothing is saved.
 */

export const MAX_ROWS = 3000
const ANY = 'Any style'

type Key = 'garment' | 'style' | 'step' | 'process' | 'doneAt' | 'unit' | 'contractor' | 'smv' | 'rate' | 'qc' | 'skip'
type Raw = Partial<Record<Key, string>>

const COLUMNS: SheetColumn<Key>[] = [
  { key: 'garment', head: 'Garment Type', width: 16, list: 'garments', note: 'For a template every style of this type follows (Shirt, Trouser…), or "Any style". With a Style Code too, it must be that style’s garment type.' },
  { key: 'style', head: 'Style Code', width: 16, list: 'styles', note: 'For a routing for this one style only. Leave empty for a garment-type template.' },
  { key: 'step', head: 'Step No.', width: 9, note: 'Optional. Empty: the steps go in the Step order set in Routing Masters → Processes (the number before each process). Fill it only for a routing that goes in a different order — then on every row of that routing.' },
  { key: 'process', head: 'Process *', width: 20, list: 'processes', note: 'Pick from the list. The number is its Step order in Routing Masters → Processes.' },
  { key: 'doneAt', head: 'Done At', width: 13, list: 'doneAt', note: "Our floor, or Outside unit (job work). Empty: the process's usual." },
  { key: 'unit', head: 'Line / Unit', width: 18, list: 'units', note: "Optional: a line or unit of the process's department." },
  { key: 'contractor', head: 'Contractor', width: 20, list: 'contractors', note: 'Optional: one who takes on this process.' },
  { key: 'smv', head: 'Minutes / Piece', width: 12, note: 'Optional: standard minutes for one piece.' },
  { key: 'rate', head: 'Rate / Piece', width: 11, note: 'Optional.' },
  { key: 'qc', head: 'QC Step', width: 9, list: 'yesNo', note: 'Yes for a quality check. Empty is No.' },
  { key: 'skip', head: 'Skipping', width: 14, list: 'skips', note: 'Never (empty), Optional, or With approval: who may leave it out of an order.' },
]

const DONE_AT: Record<string, 'IN_HOUSE' | 'OUTSOURCED'> = {
  'our floor': 'IN_HOUSE',
  'in house': 'IN_HOUSE',
  inhouse: 'IN_HOUSE',
  'in-house': 'IN_HOUSE',
  'outside unit': 'OUTSOURCED',
  outside: 'OUTSOURCED',
  'job work': 'OUTSOURCED',
  jobwork: 'OUTSOURCED',
  outsourced: 'OUTSOURCED',
}
const DONE_AT_LABEL = { IN_HOUSE: 'Our floor', OUTSOURCED: 'Outside unit' } as const
const SKIPS: Record<string, 'OPTIONAL' | 'WITH_APPROVAL' | 'NEVER'> = {
  never: 'NEVER',
  'never skipped': 'NEVER',
  optional: 'OPTIONAL',
  'with approval': 'WITH_APPROVAL',
  with_approval: 'WITH_APPROVAL',
  approval: 'WITH_APPROVAL',
}
const SKIP_LABEL = { NEVER: 'Never', OPTIONAL: 'Optional', WITH_APPROVAL: 'With approval' } as const

const low = (s?: string | null) => (s ?? '').trim().toLowerCase()
const yes = (s?: string) => ['yes', 'y', 'true', '1'].includes(low(s))
const no = (s?: string) => ['no', 'n', 'false', '0'].includes(low(s))
const sorted = (values: string[]) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b))

const existingSelect = {
  id: true,
  code: true,
  name: true,
  styleId: true,
  category: true,
  isActive: true,
  isLocked: true,
  version: true,
  updatedAt: true,
  style: { select: { code: true, category: true } },
  steps: {
    orderBy: { sequence: 'asc' as const },
    select: {
      sequence: true,
      operationId: true,
      departmentId: true,
      workstationId: true,
      contractorId: true,
      smv: true,
      ratePerPiece: true,
      isQcStep: true,
      execution: true,
      skip: true,
      instructions: true,
      operation: { select: { name: true } },
      workstation: { select: { name: true } },
      contractor: { select: { name: true } },
    },
  },
} satisfies Prisma.RoutingSelect
type Existing = Prisma.RoutingGetPayload<{ select: typeof existingSelect }>

async function loadMasters() {
  const [operations, workstations, contractors, styles, routings, types] = await Promise.all([
    prisma.operation.findMany({ select: { id: true, name: true, code: true, kind: true, departmentId: true, defaultExecution: true, isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
    prisma.workstation.findMany({ select: { id: true, name: true, departmentId: true, isActive: true } }),
    prisma.contractor.findMany({ select: { id: true, name: true, operationIds: true, isActive: true } }),
    prisma.style.findMany({ select: { id: true, code: true, stage: true, isActive: true, category: true } }),
    // In use only, the one changed last first: the one each style follows (trackedRoutings).
    prisma.routing.findMany({ where: { isActive: true }, select: existingSelect, orderBy: { updatedAt: 'desc' } }),
    garmentTypes(prisma),
  ])
  // Each process's number in the Step order (Routing Masters → Processes): "1 Cutting", "2 Stitching".
  const position = new Map(operations.filter((o) => o.isActive).map((o, i) => [o.id, i + 1]))
  return { operations, workstations, contractors, styles, routings, types, position }
}

/** A process as the sheet's list shows it: its Step order number, then its name. */
const numbered = (m: { position: Map<string, number> }, op: { id: string; name: string }) => (m.position.has(op.id) ? `${m.position.get(op.id)} ${op.name}` : op.name)
type Masters = Awaited<ReturnType<typeof loadMasters>>

/** The routing in use for each garment type, style and "any style": the one changed last, as a new order takes it. */
function current(m: Masters) {
  const out = new Map<string, Existing>()
  for (const r of m.routings) {
    const k = r.styleId ? `style:${r.styleId}` : r.category?.trim() ? `type:${garmentKey(r.category)}` : 'any'
    if (!out.has(k)) out.set(k, r)
  }
  return out
}

/** A routing as sheet rows, one per step: what the export writes and the import reads back the same. */
function rowsOf(m: Masters, r: Existing): Raw[] {
  const garment = r.styleId ? (r.style?.category ?? '') : r.category?.trim() ? r.category : ANY
  return r.steps.map((s) => ({
    garment,
    style: r.style?.code ?? '',
    step: String(s.sequence),
    process: numbered(m, { id: s.operationId, name: s.operation.name }),
    doneAt: DONE_AT_LABEL[s.execution],
    unit: s.workstation?.name ?? '',
    contractor: s.contractor?.name ?? '',
    smv: s.smv == null ? '' : String(Number(s.smv)),
    rate: s.ratePerPiece == null ? '' : String(Number(s.ratePerPiece)),
    qc: s.isQcStep ? 'Yes' : '',
    skip: s.skip === 'NEVER' ? '' : SKIP_LABEL[s.skip],
  }))
}

async function workbook(m: Masters, routings: Existing[]) {
  const wb = new ExcelJS.Workbook()
  const sheet = addTemplateSheet(wb, 'Routings', COLUMNS)
  for (const r of routings) for (const row of rowsOf(m, r)) sheet.addRow(COLUMNS.map((c) => row[c.key] ?? ''))
  addDropdowns(
    wb,
    sheet,
    COLUMNS,
    {
      garments: [...m.types.map((t) => t.name), ANY],
      styles: m.styles.filter((s) => s.isActive && s.stage === 'PRODUCTION').map((s) => s.code).sort(),
      processes: m.operations.filter((o) => o.isActive).map((o) => numbered(m, o)),
      doneAt: ['Our floor', 'Outside unit'],
      units: sorted(m.workstations.filter((w) => w.isActive).map((w) => w.name)),
      contractors: sorted(m.contractors.filter((c) => c.isActive).map((c) => c.name)),
      yesNo: ['Yes', 'No'],
      skips: ['Never', 'Optional', 'With approval'],
    },
    MAX_ROWS,
    {
      garments: 'Garment types — from your styles and routings (a new one can be typed)',
      styles: 'Style codes — from Masters → Styles',
      processes: 'Processes — in their Step order (Routing Masters → Processes)',
      doneAt: 'Done at',
      units: 'Lines / units — from Masters → Workstations',
      contractors: 'Contractors — from Routing Masters',
      yesNo: 'Yes / No',
      skips: 'Skipping',
    },
  )
  addHowToSheet(wb, [
    'One row per step. The rows with the same Garment Type and Style Code make one routing.',
    'Pick the processes the garment goes through. The number before each process is its Step order, set in Routing Masters → Processes: the steps are put in that order for you, whatever order the rows are in.',
    'Step No. is optional: fill it only for a routing that goes in a different order from the Step order — and then on every row of that routing.',
    'Garment Type only (Shirt, Trouser…): a template every style of that type follows, unless the style has its own routing. "Any style": the routing for styles with nothing else.',
    'Style Code: a routing for that one style only. Garment Type may be filled too; it must then be that style’s garment type.',
    'The first step must be a cutting process, and there is only one cutting step.',
    "Done At, Line / Unit, Contractor, Minutes, Rate, QC Step and Skipping are optional. Empty Done At is the process's usual; a Line / Unit must be one of the process's department; a Contractor must take on that process.",
    'Routing name and code are given by the system (Shirt standard, RT-SHIRT). Rename it in Routings any time.',
    'A garment type or style that already has a routing is shown as Update: you choose Update or Skip for each. Nothing already there is changed without your say.',
    'Orders already planned keep the steps they were given; changing a routing makes its next version. A locked routing (orders running) is not changed: unlock it first, or Skip it.',
    'Nothing is saved until every row is right, and then all routings are saved together.',
    `Up to ${MAX_ROWS} rows per upload.`,
  ])
  return Buffer.from(await wb.xlsx.writeBuffer())
}

export async function buildTemplate() {
  return workbook(await loadMasters(), [])
}

/** The routing in use for each garment type, style and "any style" — or the ones asked for — as the import reads them. */
export async function exportRoutings(ids?: string[]) {
  const m = await loadMasters()
  const name = (r: Existing) => (r.styleId ? (r.style?.code ?? '') : r.category ?? ANY)
  const all = [...current(m).values()].sort((a, b) => Number(!!a.styleId) - Number(!!b.styleId) || name(a).localeCompare(name(b)))
  return workbook(m, ids?.length ? all.filter((r) => ids.includes(r.id)) : all)
}

type StepPlan = {
  sequence: number
  operationId: string
  departmentId: string
  workstationId: string | null
  contractorId: string | null
  smv: number | null
  ratePerPiece: number | null
  isQcStep: boolean
  execution: 'IN_HOUSE' | 'OUTSOURCED'
  skip: 'OPTIONAL' | 'WITH_APPROVAL' | 'NEVER'
  instructions: string | null
}

export type RoutingPlan = {
  key: string
  rows: number[]
  code: string | null
  name: string
  appliesTo: string
  active: boolean
  steps: string[]
  status: 'NEW' | 'UPDATE' | 'SAME' | 'ERROR'
  existing: { code: string; name: string; version: number; locked: boolean } | null
  problems: string[]
}

type Planned = RoutingPlan & {
  existingId: string | null
  body: { name: string; styleId: string | null; category: string | null; isActive: boolean; steps: StepPlan[] } | null
}

const signature = (steps: Array<{ sequence: number; operationId: string; departmentId: string; workstationId: string | null; contractorId: string | null; smv: unknown; ratePerPiece: unknown; isQcStep: boolean; execution: string; skip: string }>) =>
  JSON.stringify(
    [...steps]
      .sort((a, b) => a.sequence - b.sequence)
      .map((s) => [s.sequence, s.operationId, s.departmentId, s.workstationId ?? null, s.contractorId ?? null, s.smv == null ? null : Number(s.smv), s.ratePerPiece == null ? null : Number(s.ratePerPiece), s.isQcStep, s.execution, s.skip]),
  )

export async function readSheet(file: Buffer, fileName: string) {
  return readSheetRows(file, fileName, { columns: COLUMNS, sheetName: 'Routings', mustHave: 'process', mustHaveLabel: 'Process', maxRows: MAX_ROWS })
}

/** Every routing on the sheet, checked against the masters and the routings already there. */
export async function planImport(rows: Array<{ row: number; raw: Raw }>): Promise<Planned[]> {
  const m = await loadMasters()
  const opByName = new Map<string, (typeof m.operations)[number]>()
  for (const o of m.operations) {
    opByName.set(low(o.code), o)
    opByName.set(low(o.name), o)
    opByName.set(low(numbered(m, o)), o)
  }
  const styleByCode = new Map(m.styles.map((s) => [low(s.code), s]))
  const spelling = new Map(m.types.map((t) => [t.key, t.name]))
  const inUse = current(m)

  // Whom each row is for; the rows that say the same make one routing.
  type Target = { key: string; styleId: string | null; category: string | null; appliesTo: string; name: string; problem: string | null }
  const targetOf = (row: number, raw: Raw): Target => {
    const g = (raw.garment ?? '').trim()
    const s = (raw.style ?? '').trim()
    if (s) {
      const st = styleByCode.get(low(s))
      if (!st) return { key: `row:${row}`, styleId: null, category: null, appliesTo: `Style ${s}`, name: `${s} routing`, problem: `Row ${row}: no style "${s}" in Masters → Styles.` }
      let problem: string | null = null
      if (st.stage === 'DEVELOPMENT') problem = `Row ${row}: ${st.code} is still in sampling; it gets its route at handover.`
      else if (g && low(g) !== low(ANY) && garmentKey(g) !== garmentKey(st.category)) problem = `Row ${row}: ${st.code} is a ${st.category ?? 'style with no garment type'}, not ${g}. Correct the Garment Type, or leave it empty.`
      return { key: `style:${st.id}`, styleId: st.id, category: null, appliesTo: `Style ${st.code}`, name: `${st.code} routing`, problem }
    }
    if (!g) return { key: `row:${row}`, styleId: null, category: null, appliesTo: '—', name: '—', problem: `Row ${row}: fill Garment Type (or "Any style"), or Style Code.` }
    if (low(g) === low(ANY) || low(g) === 'any') return { key: 'any', styleId: null, category: null, appliesTo: 'Any style', name: 'Standard routing (any style)', problem: null }
    // Garment types have no numbers: a code there is a style in the wrong column.
    if (/\d/.test(g)) return { key: `row:${row}`, styleId: null, category: null, appliesTo: g, name: g, problem: `Row ${row}: "${g}" looks like a style code — put it under Style Code.` }
    const category = spelling.get(garmentKey(g)) ?? g
    return { key: `type:${garmentKey(g)}`, styleId: null, category, appliesTo: `Every ${category} style`, name: `${category} standard`, problem: null }
  }

  const groups = new Map<string, { target: Target; rows: Array<{ row: number; raw: Raw }> }>()
  for (const r of rows) {
    const t = targetOf(r.row, r.raw)
    if (!groups.has(t.key)) groups.set(t.key, { target: t, rows: [] })
    groups.get(t.key)!.rows.push(r)
  }

  const plans: Planned[] = []
  for (const [key, { target, rows: list }] of groups) {
    const problems: string[] = []
    for (const r of list) {
      const t = targetOf(r.row, r.raw)
      if (t.problem) problems.push(t.problem)
    }

    const steps: StepPlan[] = []
    const names: string[] = []
    const seen = new Set<number>()
    // Step No. on every row of the routing, or on none (then the Step order decides).
    const numberedRows = list.filter((r) => (r.raw.step ?? '').trim()).length
    const byStepNo = numberedRows === list.length
    if (numberedRows && !byStepNo) problems.push(`${target.appliesTo}: Step No. is filled on ${numberedRows} of its ${list.length} rows. Fill it on every row of this routing, or leave it empty on all of them.`)
    for (const [index, { row, raw }] of list.entries()) {
      const seq = byStepNo ? Number((raw.step ?? '').trim()) : index + 1
      if (byStepNo) {
        if (!Number.isInteger(seq) || seq < 1) {
          problems.push(`Row ${row}: Step No. is a whole number, 1 or more.`)
          continue
        }
        if (seen.has(seq)) problems.push(`Row ${row}: step ${seq} is given twice for ${target.appliesTo.toLowerCase()}.`)
        seen.add(seq)
      }
      const op = opByName.get(low(raw.process)) ?? opByName.get(low((raw.process ?? '').replace(/^\s*\d+\s*[.)-]?\s+/, '')))
      if (!op) {
        problems.push(`Row ${row}: ${raw.process?.trim() ? `no process "${raw.process.trim()}" in Masters → Processes` : 'give the Process'}.`)
        continue
      }
      if (!op.isActive) problems.push(`Row ${row}: ${op.name} is switched off in Masters → Processes.`)
      let workstationId: string | null = null
      if (raw.unit?.trim()) {
        const w = m.workstations.find((x) => low(x.name) === low(raw.unit) && x.departmentId === op.departmentId) ?? m.workstations.find((x) => low(x.name) === low(raw.unit))
        if (!w) problems.push(`Row ${row}: no line or unit "${raw.unit.trim()}".`)
        else if (w.departmentId !== op.departmentId) problems.push(`Row ${row}: ${w.name} is not a line of ${op.name}'s department.`)
        else workstationId = w.id
      }
      let contractorId: string | null = null
      if (raw.contractor?.trim()) {
        const c = m.contractors.find((x) => low(x.name) === low(raw.contractor))
        if (!c) problems.push(`Row ${row}: no contractor "${raw.contractor.trim()}" in Routing Masters.`)
        else if (!c.operationIds.includes(op.id)) problems.push(`Row ${row}: ${c.name} does not take on ${op.name}.`)
        else contractorId = c.id
      }
      const num = (text: string | undefined, label: string, max: number) => {
        if (!text?.trim()) return null
        const n = Number(text.trim())
        if (!Number.isFinite(n) || n < 0 || n > max) {
          problems.push(`Row ${row}: ${label} is a number from 0 to ${max}.`)
          return null
        }
        return n
      }
      let execution = op.defaultExecution
      if (raw.doneAt?.trim()) {
        const e = DONE_AT[low(raw.doneAt)]
        if (!e) problems.push(`Row ${row}: Done At is Our floor or Outside unit.`)
        else execution = e
      }
      let skip: StepPlan['skip'] = 'NEVER'
      if (raw.skip?.trim()) {
        const s = SKIPS[low(raw.skip)]
        if (!s) problems.push(`Row ${row}: Skipping is Never, Optional or With approval.`)
        else skip = s
      }
      if (raw.qc?.trim() && !yes(raw.qc) && !no(raw.qc)) problems.push(`Row ${row}: QC Step is Yes or No.`)
      steps.push({
        sequence: seq,
        operationId: op.id,
        departmentId: op.departmentId,
        workstationId,
        contractorId,
        smv: num(raw.smv, 'Minutes / Piece', 999),
        ratePerPiece: num(raw.rate, 'Rate / Piece', 100000),
        isQcStep: yes(raw.qc),
        execution,
        skip,
        instructions: null,
      })
      names.push(op.name)
    }
    if (byStepNo) steps.sort((a, b) => a.sequence - b.sequence)
    else {
      // The Step order of Routing Masters → Processes; the same process twice keeps its rows' order.
      const at = (s: StepPlan) => m.position.get(s.operationId) ?? Number.MAX_SAFE_INTEGER
      steps.sort((a, b) => at(a) - at(b) || a.sequence - b.sequence)
      steps.forEach((s, i) => (s.sequence = i + 1))
    }
    const opOf = new Map(m.operations.map((o) => [o.id, o]))
    if (steps.length) {
      if (opOf.get(steps[0].operationId)?.kind !== 'CUTTING') problems.push(`${target.appliesTo}: the first step must be a cutting process — that is where the pieces are made.`)
      if (steps.filter((s) => opOf.get(s.operationId)?.kind === 'CUTTING').length > 1) problems.push(`${target.appliesTo}: only one cutting step; the pieces are cut once.`)
    }

    // The routing already in use for it: kept its name, its instructions where the step stays.
    const existing = key.startsWith('row:') ? null : (inUse.get(key) ?? null)
    if (existing) {
      for (const s of steps) s.instructions = existing.steps.find((x) => x.sequence === s.sequence && x.operationId === s.operationId)?.instructions ?? null
    }
    const body = { name: existing?.name ?? target.name, styleId: target.styleId, category: target.category, isActive: existing?.isActive ?? true, steps }
    const parsed = createRoutingSchema.safeParse(body)
    if (!parsed.success && !problems.length) for (const i of parsed.error.issues) problems.push(`${target.appliesTo}: ${i.message}`)

    let status: RoutingPlan['status'] = problems.length ? 'ERROR' : existing ? 'UPDATE' : 'NEW'
    if (existing && !problems.length) {
      if (signature(existing.steps) === signature(steps)) status = 'SAME'
      else if (existing.isLocked) {
        problems.push(`${existing.code} is locked — orders are running against it. Unlock it in Routings to change its steps, or Skip it.`)
        status = 'ERROR'
      }
    }

    plans.push({
      key,
      rows: list.map((r) => r.row),
      code: existing?.code ?? null,
      name: body.name,
      appliesTo: target.appliesTo,
      active: body.isActive,
      steps: steps.map((s) => opOf.get(s.operationId)?.name ?? '?'),
      status,
      existing: existing ? { code: existing.code, name: existing.name, version: existing.version, locked: existing.isLocked } : null,
      problems,
      existingId: existing?.id ?? null,
      body: problems.length ? null : body,
    })
  }
  return plans
}

export const shown = (p: Planned): RoutingPlan => ({
  key: p.key,
  rows: p.rows,
  code: p.code,
  name: p.name,
  appliesTo: p.appliesTo,
  active: p.active,
  steps: p.steps,
  status: p.status,
  existing: p.existing,
  problems: p.problems,
})

/** Saves the routings: new ones made, those marked Update changed, the rest left. All or nothing. */
export async function runImport(plans: Planned[], decisions: Record<string, 'UPDATE' | 'SKIP'>, userId: string) {
  const bad = plans.filter((p) => p.status === 'ERROR')
  if (bad.length) throw new AppError(`${bad.length} ${bad.length === 1 ? 'routing has' : 'routings have'} something to correct. Fix the sheet and upload it again.`, 400, 'IMPORT_HAS_PROBLEMS')
  const undecided = plans.filter((p) => p.status === 'UPDATE' && !decisions[p.key])
  if (undecided.length) throw new AppError(`Choose Update or Skip for ${undecided.map((p) => p.existing!.code).join(', ')}.`, 400, 'IMPORT_UNDECIDED')

  return prisma.$transaction(
    async (tx) => {
      const made: string[] = []
      const updated: string[] = []
      const skipped: string[] = []
      for (const p of plans) {
        if (p.status === 'SAME') continue
        if (p.status === 'UPDATE' && decisions[p.key] !== 'UPDATE') {
          skipped.push(p.existing!.code)
          continue
        }
        try {
          if (p.status === 'NEW') {
            const { routing } = await createRouting(tx, createRoutingSchema.parse(p.body), userId)
            made.push(routing.code)
          } else {
            const { routing } = await updateRouting(tx, p.existingId!, p.body!, userId)
            updated.push(routing.code)
          }
        } catch (err) {
          if (err instanceof AppError) throw new AppError(`${p.name} (row ${p.rows[0]}): ${err.message} Nothing was saved.`, err.statusCode, err.code)
          throw err
        }
      }
      return { made, updated, skipped }
    },
    { timeout: 120_000 },
  )
}

// ─── Which style follows which routing ─────────────────────────

type MapKey = 'style' | 'name' | 'garment' | 'routing' | 'follows'
const MAP_COLUMNS: SheetColumn<MapKey>[] = [
  { key: 'style', head: 'Style Code *', width: 16, list: 'styles' },
  { key: 'name', head: 'Style Name', width: 28, note: 'Shown for reference; not read back.' },
  { key: 'garment', head: 'Garment Type', width: 16, note: 'Shown for reference; not read back.' },
  { key: 'routing', head: 'Routing Code', width: 18, list: 'routings', note: 'A shared routing (for a garment type, or any style) the style follows. Empty: it follows its garment type’s routing.' },
  { key: 'follows', head: 'Follows Now', width: 30, note: 'What it follows today. Shown for reference; not read back.' },
]

export async function mappingWorkbook(withCurrent: boolean) {
  const [styles, shared] = await Promise.all([
    prisma.style.findMany({
      where: { isActive: true, stage: 'PRODUCTION' },
      select: { id: true, code: true, name: true, category: true, assignedRouting: { select: { code: true } } },
      orderBy: { code: 'asc' },
    }),
    prisma.routing.findMany({ where: { styleId: null, isActive: true }, select: { code: true }, orderBy: { code: 'asc' } }),
  ])
  const wb = new ExcelJS.Workbook()
  const sheet = addTemplateSheet(wb, 'Style Routings', MAP_COLUMNS)
  if (withCurrent) {
    const follows = await trackedRoutings(prisma, styles)
    const how = { STYLE: 'its own', ASSIGNED: 'chosen for it', CATEGORY: 'its garment type’s', ANY: 'the one for any style' } as const
    for (const s of styles) {
      const f = follows.get(s.id)
      sheet.addRow([s.code, s.name, s.category ?? '', s.assignedRouting?.code ?? '', f ? `${f.routing.code} — ${how[f.applies]}` : 'No routing yet'])
    }
  }
  addDropdowns(wb, sheet, MAP_COLUMNS, { styles: styles.map((s) => s.code), routings: shared.map((r) => r.code) }, MAX_ROWS, {
    styles: 'Styles — from Masters → Styles',
    routings: 'Shared routings — for a garment type, or any style',
  })
  addHowToSheet(wb, [
    'One row per style. Routing Code is the shared routing it should follow in place of its garment type’s.',
    'Leave Routing Code empty for a style to go back to its garment type’s routing.',
    'A style with a routing made for itself keeps following that one; remove or stop using it in Routings first.',
    'Only shared routings can be chosen (for a garment type, or any style). One made for another style is copied in Routings, not shared.',
    'Nothing already chosen is changed without your say: the check lists it as Change, and you choose Update or Skip for each.',
    'Style Name, Garment Type and Follows Now are for reference and are not read back.',
  ])
  return Buffer.from(await wb.xlsx.writeBuffer())
}

export type MappingPlan = {
  row: number
  style: string
  from: string | null
  to: string | null
  status: 'NEW' | 'CHANGE' | 'CLEAR' | 'SAME' | 'ERROR'
  problems: string[]
}
type MappingPlanned = MappingPlan & { styleId: string | null; routingId: string | null }

export async function readMappingSheet(file: Buffer, fileName: string) {
  return readSheetRows(file, fileName, { columns: MAP_COLUMNS, sheetName: 'Style Routings', mustHave: 'style', mustHaveLabel: 'Style Code', maxRows: MAX_ROWS })
}

export async function planMapping(rows: Array<{ row: number; raw: Partial<Record<MapKey, string>> }>): Promise<MappingPlanned[]> {
  const [styles, routings] = await Promise.all([
    prisma.style.findMany({ select: { id: true, code: true, stage: true, isActive: true, assignedRoutingId: true, assignedRouting: { select: { code: true } } } }),
    prisma.routing.findMany({ select: { id: true, code: true, styleId: true, isActive: true, style: { select: { code: true } } } }),
  ])
  const styleBy = new Map(styles.map((s) => [low(s.code), s]))
  const routingBy = new Map(routings.map((r) => [low(r.code), r]))
  const count = new Map<string, number>()
  for (const r of rows) count.set(low(r.raw.style), (count.get(low(r.raw.style)) ?? 0) + 1)

  return rows.map(({ row, raw }) => {
    const problems: string[] = []
    const code = (raw.style ?? '').trim()
    const st = styleBy.get(low(code))
    if (!code) problems.push('Give the Style Code.')
    else if (!st) problems.push(`No style "${code}" in Masters → Styles.`)
    else if (st.stage === 'DEVELOPMENT') problems.push(`${st.code} is still in sampling; it gets its route at handover.`)
    if (code && (count.get(low(code)) ?? 0) > 1) problems.push(`${code} is on the sheet more than once: keep one row.`)
    const rText = (raw.routing ?? '').trim()
    const r = rText ? routingBy.get(low(rText)) : null
    if (rText && !r) problems.push(`No routing "${rText}" in Routings.`)
    else if (r?.styleId) problems.push(`${r.code} is ${r.style?.code ?? 'another style'}'s own routing; only a shared one can be chosen.`)
    else if (r && !r.isActive) problems.push(`${r.code} is not offered on new orders.`)
    const from = st?.assignedRouting?.code ?? null
    const to = r?.code ?? null
    const status: MappingPlan['status'] = problems.length ? 'ERROR' : from === to ? 'SAME' : !from ? 'NEW' : !to ? 'CLEAR' : 'CHANGE'
    return { row, style: st?.code ?? code, from, to, status, problems, styleId: st?.id ?? null, routingId: r?.id ?? null }
  })
}

export const shownMapping = ({ styleId: _s, routingId: _r, ...p }: MappingPlanned): MappingPlan => p

/** Saves the choices: new ones made, a change or clearing only where Update was picked. All or nothing. */
export async function runMapping(plans: MappingPlanned[], decisions: Record<string, 'UPDATE' | 'SKIP'>) {
  const bad = plans.filter((p) => p.status === 'ERROR')
  if (bad.length) throw new AppError(`${bad.length} ${bad.length === 1 ? 'row has' : 'rows have'} something to correct. Fix the sheet and upload it again.`, 400, 'IMPORT_HAS_PROBLEMS')
  const asks = plans.filter((p) => p.status === 'CHANGE' || p.status === 'CLEAR')
  const undecided = asks.filter((p) => !decisions[p.style])
  if (undecided.length) throw new AppError(`Choose Update or Skip for ${undecided.map((p) => p.style).join(', ')}.`, 400, 'IMPORT_UNDECIDED')
  const go = plans.filter((p) => p.status === 'NEW' || ((p.status === 'CHANGE' || p.status === 'CLEAR') && decisions[p.style] === 'UPDATE'))
  return prisma.$transaction(async (tx) => {
    for (const id of new Set(go.map((p) => p.routingId).filter((x): x is string => !!x))) await assertAssignable(tx, id)
    for (const p of go) await tx.style.update({ where: { id: p.styleId! }, data: { assignedRoutingId: p.routingId } })
    return { changed: go, skipped: asks.filter((p) => decisions[p.style] !== 'UPDATE').map((p) => p.style) }
  })
}
