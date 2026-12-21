import ExcelJS from 'exceljs'
import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { addHowToSheet, addTemplateSheet, readSheetRows, type SheetColumn } from '../lib/sheet'
import { GST_STATES } from '../lib/gstStates'
import { cleanLabel, labelKey } from '../lib/styleLists'

/**
 * Masters → Dropdown Lists: Cities and States from a spreadsheet (owner,
 * 21 Dec 2026: "give import option to import all city states"). The States
 * template comes filled with every GST state and union territory and its
 * code, so uploading it as it is brings the whole list in; the Cities one
 * with every city already listed or on a supplier, customer or agent. Checked
 * first and shown row by row, then all or nothing, as every master import is.
 *
 * A name already in the list (capitals and spaces ignored) is left as it is;
 * only a code it lacks is filled in. A GST state must carry its own code, and
 * a name with another state's code is caught as the misspelling it is. A PIN
 * code is six digits.
 */

export type LocationList = 'CITY' | 'STATE'
export const LOCATION_LISTS = ['CITY', 'STATE'] as const
export const MAX_ROWS = 2000

type Key = 'name' | 'code'
type Raw = Partial<Record<Key, string>>

const LISTS: Record<LocationList, { sheet: string; noun: string; nouns: string; codeName: string; columns: SheetColumn<Key>[] }> = {
  STATE: {
    sheet: 'States',
    noun: 'state',
    nouns: 'states',
    codeName: 'GST Code',
    columns: [
      { key: 'name', head: 'State *', width: 40 },
      { key: 'code', head: 'GST Code', width: 12, note: 'Two digits, as a GSTIN starts: 27 for Maharashtra. Empty for a GST state: its own code is used.' },
    ],
  },
  CITY: {
    sheet: 'Cities',
    noun: 'city',
    nouns: 'cities',
    codeName: 'PIN Code',
    columns: [
      { key: 'name', head: 'City *', width: 32 },
      { key: 'code', head: 'PIN Code', width: 12, note: 'Six digits, for reference. A supplier, customer or agent has its own PIN Code, typed on its form.' },
    ],
  },
}

/** A GST state's code by its name, capitals and spaces ignored. */
const GST_CODE = new Map(Object.entries(GST_STATES).map(([code, name]) => [labelKey(name), code]))
const titleCase = (s: string) =>
  cleanLabel(s)
    .toLowerCase()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase())

/** The rows a filled template starts with: what the list has, and what it is missing. */
async function startingRows(list: LocationList): Promise<Array<{ name: string; code: string }>> {
  const have = await prisma.dropdownValue.findMany({ where: { list }, select: { label: true, behavesAs: true } })
  const out = new Map<string, { name: string; code: string }>()
  const add = (name: string, code: string | null | undefined) => {
    const key = labelKey(name)
    if (!key) return
    const was = out.get(key)
    if (!was) out.set(key, { name, code: code?.trim() ?? '' })
    else if (!was.code && code?.trim()) was.code = code.trim()
  }
  if (list === 'STATE') {
    for (const [code, name] of Object.entries(GST_STATES)) add(name, code)
    for (const v of have) add(v.label, v.behavesAs)
  } else {
    for (const v of have) add(v.label, v.behavesAs)
    const [suppliers, customers, brokers] = await Promise.all([
      prisma.supplier.findMany({ where: { city: { not: null } }, select: { city: true, pincode: true } }),
      prisma.customer.findMany({ where: { billingCity: { not: null } }, select: { billingCity: true, billingPincode: true } }),
      prisma.broker.findMany({ where: { city: { not: null } }, select: { city: true } }),
    ])
    for (const s of suppliers) if (s.city) add(titleCase(s.city), s.pincode)
    for (const c of customers) if (c.billingCity) add(titleCase(c.billingCity), c.billingPincode)
    for (const b of brokers) if (b.city) add(titleCase(b.city), null)
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name))
}

export async function buildTemplate(list: LocationList, withCurrent: boolean): Promise<Buffer> {
  const { sheet: name, columns, nouns } = LISTS[list]
  const wb = new ExcelJS.Workbook()
  wb.creator = 'LD ERP'
  const sheet = addTemplateSheet(wb, name, columns)
  if (withCurrent) for (const r of await startingRows(list)) sheet.addRow(r)
  addHowToSheet(
    wb,
    list === 'STATE'
      ? [
          'One row per state. Required: State.',
          'Filled in with every GST state and union territory: upload it as it is to add every one the list is missing.',
          "A GST state's code must be its own (Maharashtra 27, Gujarat 24); left empty, its own code is used.",
          'A state outside India: its name, and 96 or 97 as its code, or none.',
          'A state already in the list (capitals and spaces ignored) is left as it is; only a code it has none of is filled in.',
          `Nothing is saved until you have seen what each row will do and pressed Import. If any row has a problem, nothing is imported.`,
        ]
      : [
          'One row per city. Required: City.',
          'Filled in with the cities already listed and every city on a supplier, customer or agent. Add more at the bottom, or paste in your own list.',
          'PIN Code: six digits, for reference. A supplier, customer or agent has its own PIN Code, typed on its form.',
          'A city already in the list (capitals and spaces ignored) is left as it is; only a PIN code it has none of is filled in.',
          `The same city twice is taken once. Up to ${MAX_ROWS} ${nouns} at a time.`,
          'Nothing is saved until you have seen what each row will do and pressed Import. If any row has a problem, nothing is imported.',
        ],
  )
  return Buffer.from(await wb.xlsx.writeBuffer())
}

export function readSheet(list: LocationList, file: Buffer, fileName: string) {
  const { sheet, columns } = LISTS[list]
  return readSheetRows(file, fileName, {
    columns,
    sheetName: sheet,
    mustHave: 'name',
    mustHaveLabel: list === 'STATE' ? 'State' : 'City',
    maxRows: MAX_ROWS,
  })
}

export interface LocationRowPlan {
  row: number
  name: string
  code: string | null
  /** new: added · code: already listed, its missing code filled in · existing: already listed · twice: earlier in the sheet. */
  action: 'new' | 'code' | 'existing' | 'twice' | 'none'
  skipped: boolean
  problems: string[]
}

interface Resolved {
  plan: LocationRowPlan
  /** The value already listed, for a code to fill in. */
  id?: string
}

/** Checks every row against the list and against each other. Writes nothing. */
export async function planImport(list: LocationList, rows: Array<{ row: number; raw: Raw }>): Promise<Resolved[]> {
  const { noun, codeName } = LISTS[list]
  const have = await prisma.dropdownValue.findMany({ where: { list }, select: { id: true, label: true, behavesAs: true } })
  const byName = new Map(have.map((v) => [labelKey(v.label), v]))
  const seen = new Map<string, { row: number; code: string | null }>()
  const out: Resolved[] = []

  for (const { row, raw } of rows) {
    const problems: string[] = []
    const name = cleanLabel(raw.name)
    let code = (raw.code ?? '').replace(/\s+/g, '') || null
    const plan: LocationRowPlan = { row, name, code, action: 'none', skipped: false, problems }
    const res: Resolved = { plan }
    out.push(res)

    if (!name) {
      problems.push(`${list === 'STATE' ? 'State' : 'City'} is empty.`)
      continue
    }
    if (name.length > 100) problems.push('Too long: 100 characters at most.')

    if (list === 'STATE') {
      if (code && /^\d$/.test(code)) code = `0${code}`
      const own = GST_CODE.get(labelKey(name))
      if (own) {
        // Wrong, it is shown as typed beside the problem; empty or right, the state's own.
        if (code && code !== own) problems.push(`${GST_STATES[own]}'s GST code is ${own}, not ${code}.`)
        else code = own
      } else if (code) {
        if (!/^\d{2}$/.test(code)) problems.push(`GST Code "${code}" is not two digits.`)
        else if (GST_STATES[code] && code !== '97') problems.push(`${code} is ${GST_STATES[code]}'s code. Spell it "${GST_STATES[code]}", or leave the code empty.`)
      }
    } else if (code && !/^[1-9]\d{5}$/.test(code)) {
      problems.push(`PIN Code "${code}" is not six digits.`)
    }
    plan.code = code

    const key = labelKey(name)
    const earlier = seen.get(key)
    if (earlier) {
      // The same one again is taken once, the first row's way; with another code it is a question for whoever filled it.
      if (code && earlier.code && code !== earlier.code) problems.push(`Row ${earlier.row} has the same ${noun} with ${codeName} ${earlier.code}.`)
      else {
        plan.action = 'twice'
        plan.skipped = true
      }
      continue
    }
    seen.set(key, { row, code })
    if (problems.length) continue

    const listed = byName.get(key)
    if (listed) {
      plan.name = listed.label
      if (code && !listed.behavesAs) {
        plan.action = 'code'
        res.id = listed.id
      } else {
        plan.action = 'existing'
        plan.skipped = true
      }
      continue
    }
    plan.action = 'new'
  }
  return out
}

/** Adds the new ones at the end of the list and fills in the missing codes, in one transaction. */
export async function runImport(list: LocationList, plans: Resolved[]) {
  if (plans.some((p) => p.plan.problems.length > 0)) {
    throw new AppError('Some rows have problems. Fix them and upload the sheet again.', 400, 'IMPORT_HAS_PROBLEMS')
  }
  return prisma.$transaction(
    async (tx) => {
      const now = await tx.dropdownValue.findMany({ where: { list }, select: { label: true, sortOrder: true } })
      const listed = new Set(now.map((v) => labelKey(v.label)))
      let next = now.reduce((max, v) => Math.max(max, v.sortOrder), -1) + 1
      const created: Array<{ id: string; label: string; behavesAs: string | null }> = []
      const coded: Array<{ label: string; behavesAs: string }> = []
      for (const { plan, id } of plans) {
        if (plan.action === 'new' && !listed.has(labelKey(plan.name))) {
          listed.add(labelKey(plan.name))
          created.push(
            await tx.dropdownValue.create({
              data: { list, label: plan.name, behavesAs: plan.code, sortOrder: next++, isActive: true },
              select: { id: true, label: true, behavesAs: true },
            }),
          )
        } else if (plan.action === 'code' && id && plan.code) {
          // Only while it still has none: a code given on its form since the check is kept.
          const done = await tx.dropdownValue.updateMany({ where: { id, behavesAs: null }, data: { behavesAs: plan.code } })
          if (done.count) coded.push({ label: plan.name, behavesAs: plan.code })
        }
      }
      return { created, coded }
    },
    { timeout: 120_000, maxWait: 20_000 },
  )
}

/** What an import says it did, in a sentence. */
export function importMessage(list: LocationList, made: { created: unknown[]; coded: unknown[] }) {
  const { noun, nouns, codeName } = LISTS[list]
  const parts = [
    made.created.length ? `Added ${made.created.length} ${made.created.length === 1 ? noun : nouns}` : '',
    made.coded.length ? `filled in ${made.coded.length} ${codeName}${made.coded.length === 1 ? '' : 's'}` : '',
  ].filter(Boolean)
  return parts.length ? `${parts.join(' and ')}.` : `Nothing to add: every ${noun} in the sheet is already listed.`
}
