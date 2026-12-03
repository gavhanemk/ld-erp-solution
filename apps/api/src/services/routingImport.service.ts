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
 * Routings and which style follows which, in and out of Excel (2 Dec 2026).
 *
 * A routing sheet has one row per step; the rows of one routing share its
 * code (or, for a new one, its name). Every routing is checked first and
 * shown as New, Update or No change; one already there is changed only when
 * Update is picked for it, never silently. Saving runs every routing through
 * the same createRouting / updateRouting the form uses, in one transaction:
 * one refusal and nothing is saved.
 */

export const MAX_ROWS = 3000

type Key =
  | 'code'
  | 'name'
  | 'garment'
  | 'style'
  | 'active'
  | 'step'
  | 'process'
  | 'department'
  | 'doneAt'
  | 'unit'
  | 'contractor'
  | 'smv'
  | 'rate'
  | 'qc'
  | 'skip'
  | 'instructions'
type Raw = Partial<Record<Key, string>>

const COLUMNS: SheetColumn<Key>[] = [
  { key: 'code', head: 'Routing Code', width: 16, note: 'Optional for a new routing (the ERP gives one: RT-SHIRT). Give an existing code to update that routing. Every row of one routing carries the same code or, if empty, the same name.' },
  { key: 'name', head: 'Routing Name *', width: 26, note: 'Shirt standard, Trouser with washing…' },
  { key: 'garment', head: 'Garment Type', width: 16, list: 'garments', note: 'The garment type it is the template for (Shirt, Trouser…): every style of that type follows it, unless it has its own. Leave empty with Style Code empty for a routing any style may follow.' },
  { key: 'style', head: 'Style Code', width: 16, list: 'styles', note: 'Only for a routing made for one style. Not together with Garment Type.' },
  { key: 'active', head: 'Offered on New Orders', width: 12, list: 'yesNo', note: 'Yes or No. Empty is Yes.' },
  { key: 'step', head: 'Step No. *', width: 9, note: '1, 2, 3… the order the garment moves. The first step is cutting.' },
  { key: 'process', head: 'Process *', width: 18, list: 'processes', note: 'As in Masters → Processes.' },
  { key: 'department', head: 'Department', width: 16, list: 'departments', note: "Optional: the process's own department." },
  { key: 'doneAt', head: 'Done At', width: 13, list: 'doneAt', note: "Our floor, or Outside unit (job work). Empty: the process's usual." },
  { key: 'unit', head: 'Line / Unit', width: 16, list: 'units', note: 'Optional: a line or workstation of that department.' },
  { key: 'contractor', head: 'Contractor', width: 18, list: 'contractors', note: 'Optional: one who takes on this process.' },
  { key: 'smv', head: 'Minutes / Piece', width: 11, note: 'Optional: standard minutes for one piece.' },
  { key: 'rate', head: 'Rate / Piece', width: 10, note: 'Optional.' },
  { key: 'qc', head: 'QC Step', width: 8, list: 'yesNo', note: 'Yes for a quality check. Empty is No.' },
  { key: 'skip', head: 'Skipping', width: 14, list: 'skips', note: 'Never (empty), Optional, or With approval: who may leave it out of an order.' },
  { key: 'instructions', head: 'Instructions', width: 28, note: 'Optional: for the floor.' },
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
  'with_approval': 'WITH_APPROVAL',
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
  notes: true,
  style: { select: { code: true } },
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
      department: { select: { name: true } },
      workstation: { select: { name: true } },
      contractor: { select: { name: true } },
    },
  },
} satisfies Prisma.RoutingSelect
type Existing = Prisma.RoutingGetPayload<{ select: typeof existingSelect }>

async function loadMasters() {
  const [operations, departments, workstations, contractors, styles, routings] = await Promise.all([
    prisma.operation.findMany({ select: { id: true, name: true, code: true, kind: true, departmentId: true, defaultExecution: true, isActive: true }, orderBy: { sortOrder: 'asc' } }),
    prisma.department.findMany({ select: { id: true, name: true } }),
    prisma.workstation.findMany({ select: { id: true, name: true, departmentId: true, isActive: true } }),
    prisma.contractor.findMany({ select: { id: true, name: true, operationIds: true, isActive: true } }),
    prisma.style.findMany({ select: { id: true, code: true, stage: true, isActive: true } }),
    prisma.routing.findMany({ select: existingSelect, orderBy: { code: 'asc' } }),
  ])
  return { operations, departments, workstations, contractors, styles, routings }
}
type Masters = Awaited<ReturnType<typeof loadMasters>>

/** A routing as sheet rows, one per step: what the export writes and what the import reads back the same. */
function rowsOf(r: Existing): Raw[] {
  return r.steps.map((s) => ({
    code: r.code,
    name: r.name,
    garment: r.category ?? '',
    style: r.style?.code ?? '',
    active: r.isActive ? 'Yes' : 'No',
    step: String(s.sequence),
    process: s.operation.name,
    department: s.department.name,
    doneAt: DONE_AT_LABEL[s.execution],
    unit: s.workstation?.name ?? '',
    contractor: s.contractor?.name ?? '',
    smv: s.smv == null ? '' : String(Number(s.smv)),
    rate: s.ratePerPiece == null ? '' : String(Number(s.ratePerPiece)),
    qc: s.isQcStep ? 'Yes' : '',
    skip: s.skip === 'NEVER' ? '' : SKIP_LABEL[s.skip],
    instructions: s.instructions ?? '',
  }))
}

async function workbook(rows: Raw[], m: Masters) {
  const wb = new ExcelJS.Workbook()
  const sheet = addTemplateSheet(wb, 'Routings', COLUMNS)
  for (const r of rows) sheet.addRow(COLUMNS.map((c) => r[c.key] ?? ''))
  const types = await garmentTypes(prisma)
  addDropdowns(
    wb,
    sheet,
    COLUMNS,
    {
      garments: types.map((t) => t.name),
      styles: m.styles.filter((s) => s.isActive && s.stage === 'PRODUCTION').map((s) => s.code).sort(),
      processes: m.operations.filter((o) => o.isActive).map((o) => o.name),
      departments: sorted(m.departments.map((d) => d.name)),
      units: sorted(m.workstations.filter((w) => w.isActive).map((w) => w.name)),
      contractors: sorted(m.contractors.filter((c) => c.isActive).map((c) => c.name)),
      doneAt: ['Our floor', 'Outside unit'],
      skips: ['Never', 'Optional', 'With approval'],
      yesNo: ['Yes', 'No'],
    },
    MAX_ROWS,
    {
      garments: types.length ? 'Garment types — from your styles and routings' : 'Garment types — none yet: type a new one',
      styles: 'Styles — from Masters → Styles',
      processes: 'Processes — from Masters → Processes',
      departments: 'Departments',
      units: 'Lines / units — from Masters → Workstations',
      contractors: 'Contractors — from Routing Masters',
      doneAt: 'Done at',
      skips: 'Skipping',
      yesNo: 'Yes / No',
    },
  )
  addHowToSheet(wb, [
    'One row per step. The rows of one routing carry the same Routing Code — or, for a new routing without a code, the same Routing Name.',
    'A garment-type routing is a template: fill Garment Type (Shirt, Trouser…) and every style of that type follows it, unless the style has a routing of its own or another one chosen for it.',
    'Leave Garment Type and Style Code both empty for a routing any style may follow. Fill Style Code only for a routing made for one style.',
    'Step No. gives the order the garment moves: 1, 2, 3… The first step must be a cutting process, and there is only one cutting step.',
    'Process must be in Masters → Processes. Department may be left empty: the process’s own. A Line / Unit must be one of that department’s; a Contractor must take on that process.',
    'Done At: Our floor, or Outside unit (job work). Empty: what the process usually is.',
    'Skipping: Never (empty), Optional (anyone recording production may leave it out, with a reason), or With approval (a production manager).',
    'Updating: give the code of a routing already in the ERP (the export shows them). Nothing already there is changed without your say: the check lists it as Update, and you choose Update or Skip for each.',
    'Changing the steps of a routing makes its next version. Orders already planned keep the steps they were given. A locked routing (orders running) is not changed: unlock it first, or Skip it.',
    'Nothing is saved until every routing is right, and then all of them are saved together.',
    `Up to ${MAX_ROWS} rows per upload.`,
  ])
  return Buffer.from(await wb.xlsx.writeBuffer())
}

export async function buildTemplate() {
  return workbook([], await loadMasters())
}

/** Every routing, or the ones asked for, as the import reads them. */
export async function exportRoutings(ids?: string[]) {
  const m = await loadMasters()
  const pick = ids?.length ? m.routings.filter((r) => ids.includes(r.id)) : m.routings
  return workbook(pick.flatMap(rowsOf), m)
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
  body: { code?: string; name: string; styleId: string | null; category: string | null; isActive: boolean; steps: StepPlan[] } | null
}

const signature = (steps: Array<Omit<StepPlan, 'smv' | 'ratePerPiece'> & { smv: unknown; ratePerPiece: unknown }>) =>
  JSON.stringify(
    [...steps]
      .sort((a, b) => a.sequence - b.sequence)
      .map((s) => [s.sequence, s.operationId, s.departmentId, s.workstationId ?? null, s.contractorId ?? null, s.smv == null ? null : Number(s.smv), s.ratePerPiece == null ? null : Number(s.ratePerPiece), s.isQcStep, s.execution, s.skip, s.instructions ?? null]),
  )

export async function readSheet(file: Buffer, fileName: string) {
  return readSheetRows(file, fileName, { columns: COLUMNS, sheetName: 'Routings', mustHave: 'name', mustHaveLabel: 'Routing Name', maxRows: MAX_ROWS })
}

/** Every routing on the sheet, checked against the masters and the routings already there. */
export async function planImport(rows: Array<{ row: number; raw: Raw }>): Promise<Planned[]> {
  const m = await loadMasters()
  const opByName = new Map<string, (typeof m.operations)[number]>()
  for (const o of m.operations) {
    opByName.set(low(o.name), o)
    opByName.set(low(o.code), o)
  }
  const deptByName = new Map(m.departments.map((d) => [low(d.name), d]))
  const deptName = new Map(m.departments.map((d) => [d.id, d.name]))
  const styleByCode = new Map(m.styles.map((s) => [low(s.code), s]))
  const byCode = new Map(m.routings.map((r) => [low(r.code), r]))
  // Each garment type in the spelling already used ("Shirts" → "Shirt"), as saving will store it.
  const spelling = new Map((await garmentTypes(prisma)).map((t) => [t.key, t.name]))

  // Group the rows: by code, else by name.
  const groups = new Map<string, Array<{ row: number; raw: Raw }>>()
  for (const r of rows) {
    const key = r.raw.code?.trim() ? `code:${low(r.raw.code)}` : `name:${low(r.raw.name)}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(r)
  }

  const plans: Planned[] = []
  for (const [key, list] of groups) {
    const problems: string[] = []
    const first = list[0].raw
    const name = (first.name ?? '').trim()
    const code = first.code?.trim() ? first.code.trim().toUpperCase() : null
    const rowNos = list.map((r) => r.row)
    // One routing, one name and one target: a row that says otherwise is a slip.
    for (const r of list.slice(1)) {
      for (const k of ['name', 'garment', 'style', 'active'] as const) {
        if (low(r.raw[k]) !== low(first[k])) problems.push(`Row ${r.row}: ${COLUMNS.find((c) => c.key === k)!.head.replace(' *', '')} is "${r.raw[k] ?? ''}", but row ${list[0].row} of the same routing says "${first[k] ?? ''}".`)
      }
    }
    if (!name) problems.push(`Row ${list[0].row}: give the Routing Name.`)

    // Whom it is for.
    const garment = (first.garment ?? '').trim()
    const styleText = (first.style ?? '').trim()
    let styleId: string | null = null
    if (garment && styleText) problems.push(`Row ${list[0].row}: a routing is for a garment type or for one style, not both.`)
    if (styleText) {
      const st = styleByCode.get(low(styleText))
      if (!st) problems.push(`Row ${list[0].row}: no style "${styleText}" in Masters → Styles.`)
      else if (st.stage === 'DEVELOPMENT') problems.push(`Row ${list[0].row}: ${st.code} is still in sampling; it gets its route at handover.`)
      else styleId = st.id
    }
    const category = styleText ? null : garment ? (spelling.get(garmentKey(garment)) ?? garment) : null
    const appliesTo = styleText ? `Style ${styleText}` : category ? `Every ${category} style` : 'Any style'
    if (first.active && !yes(first.active) && !no(first.active)) problems.push(`Row ${list[0].row}: Offered on New Orders is Yes or No.`)
    const active = !no(first.active)

    // The steps.
    const steps: StepPlan[] = []
    const seen = new Set<number>()
    for (const { row, raw } of list) {
      const seq = Number((raw.step ?? '').trim())
      if (!Number.isInteger(seq) || seq < 1) {
        problems.push(`Row ${row}: Step No. is a whole number, 1 or more.`)
        continue
      }
      if (seen.has(seq)) problems.push(`Row ${row}: step ${seq} is given twice.`)
      seen.add(seq)
      const op = opByName.get(low(raw.process))
      if (!op) {
        problems.push(`Row ${row}: ${raw.process?.trim() ? `no process "${raw.process.trim()}" in Masters → Processes` : 'give the Process'}.`)
        continue
      }
      if (!op.isActive) problems.push(`Row ${row}: ${op.name} is switched off in Masters → Processes.`)
      let departmentId = op.departmentId
      if (raw.department?.trim()) {
        const d = deptByName.get(low(raw.department))
        if (!d) problems.push(`Row ${row}: no department "${raw.department.trim()}".`)
        else if (d.id !== op.departmentId) problems.push(`Row ${row}: ${op.name} is a ${deptName.get(op.departmentId) ?? 'different'} process, not ${d.name}. Leave Department empty, or pick the process's own.`)
        else departmentId = d.id
      }
      let workstationId: string | null = null
      if (raw.unit?.trim()) {
        const w = m.workstations.find((x) => low(x.name) === low(raw.unit) && x.departmentId === departmentId) ?? m.workstations.find((x) => low(x.name) === low(raw.unit))
        if (!w) problems.push(`Row ${row}: no line or unit "${raw.unit.trim()}".`)
        else if (w.departmentId !== departmentId) problems.push(`Row ${row}: ${w.name} is not a ${deptName.get(departmentId)} line.`)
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
      const smv = num(raw.smv, 'Minutes / Piece', 999)
      const rate = num(raw.rate, 'Rate / Piece', 100000)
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
        departmentId,
        workstationId,
        contractorId,
        smv,
        ratePerPiece: rate,
        isQcStep: yes(raw.qc),
        execution,
        skip,
        instructions: raw.instructions?.trim() || null,
      })
    }
    steps.sort((a, b) => a.sequence - b.sequence)
    const opOf = new Map(m.operations.map((o) => [o.id, o]))
    if (steps.length) {
      if (opOf.get(steps[0].operationId)?.kind !== 'CUTTING') problems.push(`${name || 'This routing'}: the first step must be a cutting process — that is where the pieces are made.`)
      if (steps.filter((s) => opOf.get(s.operationId)?.kind === 'CUTTING').length > 1) problems.push(`${name || 'This routing'}: only one cutting step; the pieces are cut once.`)
    }

    // Already there? By code; a new one without a code, by its name and whom it is for.
    let existing: Existing | null = code ? (byCode.get(low(code)) ?? null) : null
    if (!existing && !code) {
      existing =
        m.routings.find(
          (r) => low(r.name) === low(name) && (r.styleId ?? null) === styleId && garmentKey(r.category) === garmentKey(category),
        ) ?? null
    }
    if (!existing && code) {
      const sameName = m.routings.find((r) => low(r.name) === low(name) && (r.styleId ?? null) === styleId && garmentKey(r.category) === garmentKey(category))
      if (sameName) problems.push(`${name}: ${sameName.code} already has this name for ${appliesTo.toLowerCase()}. Put its code (${sameName.code}) to update it, or give this one another name.`)
    }

    const body = { ...(code && !existing ? { code } : {}), name, styleId, category, isActive: active, steps }
    // The same checks the form's save makes, in its words.
    const parsed = createRoutingSchema.safeParse(body)
    if (!parsed.success) for (const i of parsed.error.issues) problems.push(`${name || 'This routing'}: ${i.message}`)

    let status: RoutingPlan['status'] = problems.length ? 'ERROR' : existing ? 'UPDATE' : 'NEW'
    if (existing && !problems.length) {
      const same =
        existing.name === name &&
        (existing.styleId ?? null) === styleId &&
        (existing.category ?? null) === category &&
        existing.isActive === active &&
        signature(existing.steps) === signature(steps)
      if (same) status = 'SAME'
      else if (existing.isLocked && signature(existing.steps) !== signature(steps)) {
        problems.push(`${existing.code} is locked: orders are running against it. Unlock it in Routings to change its steps, or choose Skip.`)
        status = 'ERROR'
      }
    }

    plans.push({
      key,
      rows: rowNos,
      code: existing?.code ?? code,
      name,
      appliesTo,
      active,
      steps: steps.map((s) => opOf.get(s.operationId)?.name ?? '?'),
      status,
      existing: existing ? { code: existing.code, name: existing.name, version: existing.version, locked: existing.isLocked } : null,
      problems,
      existingId: existing?.id ?? null,
      body: problems.length ? null : body,
    })
  }

  // Two routings on the sheet that land on the same one in the ERP.
  const hits = new Map<string, Planned[]>()
  for (const p of plans) if (p.existingId) hits.set(p.existingId, [...(hits.get(p.existingId) ?? []), p])
  for (const list of hits.values()) {
    if (list.length < 2) continue
    for (const p of list) {
      p.problems.push(`Rows ${list.map((x) => x.rows[0]).join(' and ')} are both ${p.existing!.code}: keep one.`)
      p.status = 'ERROR'
      p.body = null
    }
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
