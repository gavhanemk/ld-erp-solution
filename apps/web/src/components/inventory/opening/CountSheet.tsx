'use client'

import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ArrowDown, ArrowUp, Boxes, ClipboardList, Copy, Download, FileSpreadsheet, Loader2, Lock, Plus, Redo2, Search, Table2, Trash2, Undo2, Upload, X } from 'lucide-react'
import { api, ApiError, tokens } from '@/lib/api'
import { cn } from '@/lib/utils'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { ColourDot } from '@/components/ui/PickPanel'
import { MultiFilter } from '@/components/ui/MultiFilter'
import { Section } from '@/components/purchase/Section'
import { packLabel, packWord, splitEvenly } from '@/components/packages/packageTypes'

/**
 * What this panel calls one package, for a given item (29 Dec 2026, the owner: "keep UOM flexible for
 * all items" — don't write "roll" into the panel's own words, say it through the one place that
 * decides the noun, against the item's OWN pack type (its category's "Kept as labelled packages"
 * setting, the same rule Purchase GRN and Job Work In already read) rather than a fixed word).
 */
const packOne = (type: string | null) => packWord(type).toLowerCase()
const packMany = (type: string | null) => packWord(type, true).toLowerCase()
import { CountPickerDialog } from './CountPicker'

/*
 * Opening Stock for raw materials as one count sheet (26 Dec 2026, the owner: "Make Opening Stock faster", then
 * "I don't need all … make it like data entry in a traditional Excel spreadsheet"):
 *
 *   - Choose what to count: tick categories, then only the items you have and, for an item in colours and sizes, only
 *     the colours and sizes you have (CountPicker). A search adds one item.
 *   - A spreadsheet: row numbers, gridlines, the header and the code frozen; Enter goes down (Shift+Enter up), Tab
 *     right, the arrows move cell to cell; typing over a cell replaces it; Ctrl+D fills from the cell above; a block
 *     pasted from Excel fills Qty and Rate down; Ctrl+Z / Ctrl+Y undo and redo; a column heading sorts.
 *   - Smart filters: Filled / Empty / Errors, Item, Colour, Size, Store, and checks (counted as 0, store warning,
 *     already counted, no rate, rate not last bought), a search; a status bar with the rows shown, quantities and value.
 *   - Blank = not counted, not saved; 0 = counted, none found. The rate starts at the last purchase rate.
 *   - Download the sheet of the rows picked; upload it filled: good rows come in, error rows are listed with why.
 *   - A stock code already counted in its store is locked; "Add more to it" with a reason unlocks it. The store can be
 *     changed on any row; one that does not suit the item is warned about.
 *
 * The sheet itself saves nothing: its lines go to the entry's Review and Save, checked and posted as every entry is.
 */

export interface CountItem {
  id: string
  code: string
  name: string
  parent: { id: string; code: string; name: string } | null
  colour: string | null
  size: string | null
  unit: string
  decimals: number | null
  categoryId: string
  category: string
  fabric: boolean
  /** Whether it is kept in packages at all (its category's own setting, read via /masters/item-categories —
      the same rule Purchase GRN and Job Work In already use), what it is packed in, and in what unit. */
  tracked: boolean
  packType: string | null
  packUnit: string | null
  perPack: number | null
  standardRate: number | null
  lastRate: number | null
  lastAt: string | null
  counted: Array<{ warehouseId: string; store: string; number: string }>
}
export interface Roll {
  key: string
  lot: string
  roll: string
  metres: string
}
export interface SheetRow {
  itemId: string
  /** '' = not counted; '0' = counted, none found. A fabric with rolls counts their metres instead. */
  qty: string
  rate: string
  /** '' = the entry's store. */
  storeId: string
  rolls: Roll[]
  /** "Add more to it": stock already counted in this store, more on purpose — and why. */
  adding: boolean
  addMore: string
}
export interface SheetState {
  items: CountItem[]
  rows: SheetRow[]
  /** Where each category's stock is kept now, most first. */
  usual: Record<string, Array<{ warehouseId: string; n: number }>>
  stores: Array<{ id: string; name: string; kind: string }>
  /** The uploaded sheet's fingerprint and name, when the rows came from one. */
  fileHash: string | null
  fileName: string | null
}
export const emptySheet = (): SheetState => ({ items: [], rows: [], usual: {}, stores: [], fileHash: null, fileName: null })

interface Category {
  id: string
  name: string
  fabric: boolean
}
interface Loaded {
  items: CountItem[]
  categories: Category[]
  usualStores: SheetState['usual']
  stores: SheetState['stores']
}
interface CheckResult {
  fileHash: string
  savedAs: string | null
  items: Array<{ itemId: string; code: string; qty: number; rate: number | null; storeId: string | null }>
  rolls: Array<{ itemId: string; code: string; qty: number; rate: number | null; storeId: string | null; lot: string; roll: string }>
  errors: Array<{ tab: string; row: number; code: string; problem: string }>
  checked: number
}

let rollSeq = 0
const rollKey = () => `r${Date.now().toString(36)}${(rollSeq++).toString(36)}`
const n = (s: string) => Number(s.replace(/,/g, ''))
const blank = (s: string) => s.trim() === ''
const money = (v: number) => `₹${v.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
const qtyText = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })
const KIND_WORD: Record<string, string> = { FINISHED_GOODS: 'finished goods', WIP: 'work-in-progress', QC_HOLD: 'QC hold', REJECTED: 'rejected stock', SCRAP: 'scrap', JOB_WORK: 'job work', TRANSIT: 'goods-on-the-way', SAMPLE: 'sample' }

/** A row's metres from its rolls, or its quantity as typed (null when not counted). */
export function rowQty(row: SheetRow): number | null {
  if (row.rolls.length) {
    // Every roll still blank (just added, nothing typed into any of them yet) is "not counted" — the
    // same as a blank Qty box — not a real, filled zero (29 Dec 2026, so Filled/Empty reads right).
    if (row.rolls.every((r) => blank(r.metres))) return null
    return row.rolls.reduce((s, r) => s + (n(r.metres) || 0), 0)
  }
  return blank(row.qty) ? null : n(row.qty)
}

/** The store a row is in: its own, else the entry's. */
const storeOf = (row: SheetRow, fallback: string) => row.storeId || fallback

/** A row's own slips, before the server sees it: not a number, below nought, a fraction of a whole-number item. */
export function rowErrors(row: SheetRow, it: CountItem | undefined): string[] {
  const out: string[] = []
  if (!it) return ['This item is no longer in Items & Products.']
  if (!row.rolls.length && !blank(row.qty)) {
    const q = n(row.qty)
    if (Number.isNaN(q)) out.push(`"${row.qty}" is not a number.`)
    else if (q < 0) out.push('A count cannot be below nought.')
    else if (it.decimals === 0 && !Number.isInteger(q)) out.push(`${it.code} is counted in whole ${it.unit || 'units'}.`)
  }
  // A roll just added, not yet filled in, is "not counted yet" — the same as a blank Qty box above —
  // not an error to shout the moment it exists (29 Dec 2026, the owner: added 2 rows, saw two red lines
  // before typing anything). One actually typed and wrong still says so right away, same as Qty.
  for (const r of row.rolls) {
    if (!blank(r.metres) && (Number.isNaN(n(r.metres)) || !(n(r.metres) > 0))) out.push(`A ${packOne(it.packType)} needs its ${it.unit || 'quantity'}: "${r.metres}" is not one.`)
  }
  if (!blank(row.rate) && (Number.isNaN(n(row.rate)) || n(row.rate) < 0)) out.push(`Rate "${row.rate}" is not a rate.`)
  if (row.adding && !row.addMore.trim()) out.push('Say why more is added to stock already counted.')
  return out
}

/** Whether a row's stock code is already counted in the store it is in now. */
export const countedIn = (it: CountItem | undefined, storeId: string) => it?.counted.find((c) => c.warehouseId === storeId) ?? null

/**
 * The count sheet as entry lines: counted rows (a fabric's rolls a line per lot, each roll its own sticker), and the
 * rows counted as nought apart. Blank rows are not counted and not sent.
 */
export function sheetLines(
  sheet: SheetState,
  ctx: { date: string; status: string; storeId: string; storeName: (id: string) => string; customer: string },
) {
  const lines: Array<Record<string, unknown>> = []
  const refs: Array<{ key: string; label: string }> = []
  const zeros: Array<{ code: string; location: string; date: string }> = []
  const zeroKeys: string[] = []
  // A row with at least one roll filled in, but another still blank or wrong — said plainly and the
  // whole document held back, rather than a roll with no metres going to the server to be refused in
  // its own generic words (29 Dec 2026).
  const rollProblems: string[] = []
  let value = 0
  const byId = new Map(sheet.items.map((i) => [i.id, i]))
  const base = { date: ctx.date, status: ctx.status, process: 'Store', ...(ctx.customer ? { customer: ctx.customer } : {}) }
  for (const row of sheet.rows) {
    const it = byId.get(row.itemId)
    if (!it) continue
    const q = rowQty(row)
    if (q === null || Number.isNaN(q)) continue
    const location = ctx.storeName(storeOf(row, ctx.storeId))
    const rate = ctx.customer ? '' : row.rate.trim()
    const more = row.adding && row.addMore.trim() ? { addMore: row.addMore.trim() } : {}
    if (q === 0 && !row.rolls.length) {
      zeros.push({ code: it.code, location, date: ctx.date })
      zeroKeys.push(it.id)
      continue
    }
    if (row.rolls.length) {
      // A line per lot, each roll its own sticker with its roll number.
      const lots = new Map<string, Roll[]>()
      for (const r of row.rolls) lots.set(r.lot.trim(), [...(lots.get(r.lot.trim()) ?? []), r])
      for (const [lot, rs] of lots) {
        const bad = rs.some((r) => blank(r.metres) || Number.isNaN(n(r.metres)) || !(n(r.metres) > 0))
        if (bad) {
          rollProblems.push(`${it.code}${lot ? ` (lot ${lot})` : ''}: give every ${packOne(it.packType)}'s ${it.unit || 'quantity'} before saving — one is still blank or not a number.`)
          continue
        }
        const metres = rs.map((r) => n(r.metres) || 0)
        const total = Math.round(metres.reduce((s, m) => s + m, 0) * 1000) / 1000
        value += total * (n(rate) || 0)
        lines.push({ ...base, location, category: it.category, code: it.code, uom: it.unit, qty: total, rate, lot, pack: { type: it.packType ?? 'OTHER', qtys: metres, refs: rs.map((r) => r.roll.trim() || null) }, ...more })
        refs.push({ key: it.id, label: `${it.code}${lot ? ` lot ${lot}` : ''}` })
      }
      continue
    }
    value += q * (n(rate) || 0)
    lines.push({ ...base, location, category: it.category, code: it.code, uom: it.unit, qty: q, rate, ...more })
    refs.push({ key: it.id, label: it.code })
  }
  const entered = sheet.rows.filter((r) => rowQty(r) !== null).length
  return { lines, refs, zeros, zeroKeys, value, entered, total: sheet.rows.length, rollProblems }
}

/** A file from the API with the sign-in token, handed to the browser to save. */
export async function download(path: string, body?: unknown) {
  const base = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:5000/api'
  let res: Response
  try {
    res = await fetch(`${base}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${tokens.access() ?? ''}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw new Error('Could not reach the server to make the sheet. Check the connection and try again.')
  }
  if (!res.ok) {
    let message = `The sheet could not be made (${res.status}).`
    try {
      message = ((await res.json()) as { message?: string }).message ?? message
    } catch {
      // Not JSON: the status says it.
    }
    throw new Error(message)
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'opening-stock-count-sheet.xlsx'
  const url = URL.createObjectURL(await res.blob())
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
const asBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).replace(/^data:.*?;base64,/, ''))
    reader.onerror = () => reject(new Error('The file could not be read.'))
    reader.readAsDataURL(file)
  })

type Status = 'ALL' | 'FILLED' | 'EMPTY' | 'ERRORS'
type Check = 'ZERO' | 'WARN' | 'COUNTED' | 'NORATE' | 'NOTLAST'
type SortCol = 'item' | 'code' | 'colour' | 'size' | 'store' | 'qty' | 'value'
const CHECK_WORD: Record<Check, string> = {
  ZERO: 'Counted as 0',
  WARN: 'Store warning',
  COUNTED: 'Already counted',
  NORATE: 'No rate',
  NOTLAST: 'Rate not last bought',
}
type Col = 'store' | 'qty' | 'rate'

export function CountSheet({
  sheet,
  onChange,
  storeId,
  noRates,
  problems,
  date,
}: {
  sheet: SheetState
  onChange: (next: SheetState) => void
  /** The entry's store: every row's unless the row has its own. */
  storeId: string
  /** A customer's material: no rates. */
  noRates: boolean
  /** What the Review found, by stock code (item id). */
  problems: Map<string, string[]>
  /** The entry's opening date, for the lot numbers a fabric roll would be given (preview only). */
  date: string
}) {
  const [categories, setCategories] = useState<Category[]>([])
  // The Add items window, and every raw-material stock code it offers (read once, when first opened).
  const [adding, setAdding] = useState(false)
  const [allItems, setAllItems] = useState<CountItem[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [openRolls, setOpenRolls] = useState<Set<string>>(new Set())
  /** "Into how many rolls", by item — a transient box beside "Split equally", never saved. */
  const [splitCount, setSplitCount] = useState<Record<string, string>>({})
  /** What stopped the last "Split equally" click, by item — said inline, next to the button. */
  const [splitMsg, setSplitMsg] = useState<Record<string, string>>({})
  const [upload, setUpload] = useState<CheckResult | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  // The smart filters, and the sort.
  const [status, setStatus] = useState<Status>('ALL')
  const [find, setFind] = useState('')
  const [fItem, setFItem] = useState<string[]>([])
  const [fColour, setFColour] = useState<string[]>([])
  const [fSize, setFSize] = useState<string[]>([])
  const [fStore, setFStore] = useState<string[]>([])
  const [fCheck, setFCheck] = useState<string[]>([])
  const [sort, setSort] = useState<{ col: SortCol; dir: 1 | -1 }>({ col: 'item', dir: 1 })
  const fileRef = useRef<HTMLInputElement>(null)
  const gridRef = useRef<HTMLTableElement>(null)
  // The latest sheet, for handlers that finish after a render (a search, an upload, undo).
  const latest = useRef(sheet)
  latest.current = sheet

  // ── Undo and redo: every change remembered; typing in one box is one step. ──
  const past = useRef<SheetState[]>([])
  const future = useRef<SheetState[]>([])
  const lastStep = useRef<{ at: number; tag: string }>({ at: 0, tag: '' })
  const [, setTick] = useState(0)
  const change = (next: SheetState, tag = '') => {
    const now = Date.now()
    if (!(tag && tag === lastStep.current.tag && now - lastStep.current.at < 1500)) {
      past.current.push(latest.current)
      if (past.current.length > 150) past.current.shift()
    }
    lastStep.current = { at: now, tag }
    future.current = []
    onChange(next)
    setTick((t) => t + 1)
  }
  const undo = () => {
    const prev = past.current.pop()
    if (!prev) return
    future.current.push(latest.current)
    lastStep.current = { at: 0, tag: '' }
    onChange(prev)
    setTick((t) => t + 1)
  }
  const redo = () => {
    const next = future.current.pop()
    if (!next) return
    past.current.push(latest.current)
    lastStep.current = { at: 0, tag: '' }
    onChange(next)
    setTick((t) => t + 1)
  }

  // The categories to tick, and the stores, once.
  useEffect(() => {
    let live = true
    api
      .get<{ data: Loaded }>('/inventory/opening-stock/count-items?categoryIds=none')
      .then((r) => {
        if (!live) return
        setCategories(r.data.categories)
        if (!latest.current.stores.length) onChange({ ...latest.current, stores: r.data.stores })
      })
      .catch((err) => live && setError(err instanceof ApiError ? err.message : 'Could not load the categories. Is the API running?'))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once
  }, [])

  const byId = useMemo(() => new Map(sheet.items.map((i) => [i.id, i])), [sheet.items])
  const onSheet = useMemo(() => new Set(sheet.rows.map((r) => r.itemId)), [sheet.rows])

  /*
   * What a roll's lot number WILL be if the entry is saved right now (29 Dec 2026, the owner: write the
   * real number on the roll while counting, not after) — a preview only; the real one is given on save,
   * and a draft saved from another tab in between takes it first. Every counted item feeds the same
   * sequence a save would (lotsForInward dedupes by item, blank rows take no number), so the order here
   * has to match: every row with something entered, in the sheet's own order, blanks left out.
   */
  const countedItemIds = useMemo(() => sheet.rows.filter((r) => rowQty(r) !== null).map((r) => r.itemId), [sheet.rows])
  const [lotPreview, setLotPreview] = useState<{ entryLot: string | null; lotOf: Record<string, string> }>({ entryLot: null, lotOf: {} })
  useEffect(() => {
    if (!countedItemIds.some((id) => byId.get(id)?.tracked)) return
    const timer = setTimeout(() => {
      api
        .get<{ data: { entryLot: string | null; lotOf: Record<string, string> } }>(
          `/inventory/opening-stock/preview-lots?date=${encodeURIComponent(date)}&itemIds=${countedItemIds.join(',')}`,
        )
        .then((r) => setLotPreview(r.data))
        .catch(() => {
          // A preview only: shown when it can be, left as it was when it cannot.
        })
    }, 500)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- countedItemIds already reduces sheet.rows to what matters
  }, [countedItemIds.join(','), date])

  /** Stock codes added as rows (each once), the rate starting at the last purchase rate, else the standard rate. */
  const merge = (cur: SheetState, add: Partial<Loaded> & { items: CountItem[] }, fill?: (row: SheetRow, it: CountItem) => SheetRow): SheetState => {
    const have = new Set(cur.items.map((i) => i.id))
    const items = [...cur.items, ...add.items.filter((i) => !have.has(i.id))]
    const rows = [...cur.rows]
    for (const it of add.items) {
      let at = rows.findIndex((r) => r.itemId === it.id)
      if (at < 0) {
        const start = it.lastRate ?? it.standardRate
        rows.push({ itemId: it.id, qty: '', rate: !noRates && start != null ? String(start) : '', storeId: '', rolls: [], adding: false, addMore: '' })
        at = rows.length - 1
      }
      if (fill) rows[at] = fill(rows[at], it)
    }
    const order = (r: SheetRow) => {
      const it = items.find((i) => i.id === r.itemId)
      return `${it?.category ?? ''}|${it?.parent?.name ?? it?.name ?? ''}|${it?.size ?? ''}|${it?.colour ?? ''}|${it?.code ?? ''}`
    }
    rows.sort((a, b) => order(a).localeCompare(order(b), undefined, { numeric: true }))
    return { ...cur, items, rows, usual: { ...cur.usual, ...(add.usualStores ?? {}) }, stores: add.stores?.length ? add.stores : cur.stores }
  }

  /** Add items: the window opens at once; every raw material is read the first time (then kept). */
  const openPicker = async () => {
    setAdding(true)
    setError(null)
    if (allItems) return
    try {
      const r = await api.get<{ data: Loaded }>('/inventory/opening-stock/count-items')
      setAllItems(r.data.items)
      // Where each category is kept, for the store warning.
      onChange({ ...latest.current, usual: { ...latest.current.usual, ...r.data.usualStores }, stores: r.data.stores?.length ? r.data.stores : latest.current.stores })
    } catch (err) {
      setAdding(false)
      setError(err instanceof ApiError ? err.message : 'Could not load the items.')
    }
  }
  const downloadSheet = async () => {
    if (!sheet.rows.length) return setNote('Add items first: the sheet lists the rows on the count sheet, with their last rates.')
    setBusy('download')
    setError(null)
    try {
      await download('/inventory/opening-stock/count-sheet', { ids: sheet.rows.map((r) => r.itemId), storeId: storeId || undefined })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not make the sheet.')
    } finally {
      setBusy(null)
    }
  }

  const setRow = (itemId: string, patch: Partial<SheetRow>, tag = '') => change({ ...sheet, rows: sheet.rows.map((r) => (r.itemId === itemId ? { ...r, ...patch } : r)) }, tag)
  const removeRow = (itemId: string) => change({ ...sheet, rows: sheet.rows.filter((r) => r.itemId !== itemId), items: sheet.items.filter((i) => i.id !== itemId) })

  /**
   * "Split equally" (29 Dec 2026, the owner: splitting a fabric's metres into rolls should be as easy as
   * typing how many, not adding each one by hand and doing the arithmetic) — the same even split every
   * packaging screen in the app already offers (components/packages/packageTypes.ts), on the row's
   * current total (whatever is counted so far, rolls or the plain quantity box).
   *
   * Never silently does nothing (the owner's rule for every Save button, the same here): a button left
   * enabled with the reason said inline on the click that cannot go through, not a button greyed out
   * with no explanation (29 Dec 2026, the owner: typed "2" with no quantity yet, clicked it, nothing
   * happened, no idea why).
   */
  const splitRollsEqually = (row: SheetRow, it: CountItem, count: number): string | null => {
    if (!(count >= 1)) return 'Say how many rolls first.'
    const total = rowQty(row)
    if (total === null || !(total > 0)) return 'Enter the quantity first — Split equally divides it, it does not add blank rolls.'
    const qtys = splitEvenly(total, count, it.decimals ?? 2)
    if (!qtys.length) return null
    setRow(row.itemId, { qty: '', rolls: qtys.map((q) => ({ key: rollKey(), lot: '', roll: '', metres: String(q) })) })
    return null
  }

  /**
   * "Add N rows" (29 Dec 2026, the owner: "2 rows not get added, I don't want to split evenly") — the
   * manual side of the same count box: N blank rolls, ready to type each one's own metres, the same as
   * clicking "+ Add a roll" that many times. Kept as its own action, never folded into Split equally,
   * which the owner explicitly does not always want.
   */
  const addBlankRolls = (row: SheetRow, count: number): string | null => {
    if (!(count >= 1)) return 'Say how many rolls first.'
    if (count > 200) return 'At most 200 rolls at a time.'
    setRow(row.itemId, { qty: '', rolls: [...row.rolls, ...Array.from({ length: count }, () => ({ key: rollKey(), lot: '', roll: '', metres: '' }))] })
    return null
  }

  const errorsOf = (row: SheetRow) => [...rowErrors(row, byId.get(row.itemId)), ...(problems.get(row.itemId) ?? [])]
  const lockedOf = (row: SheetRow) => {
    const c = countedIn(byId.get(row.itemId), storeOf(row, storeId))
    return c && !row.adding ? c : null
  }

  /** A store that does not suit the item: never refused, said on the item's line (or the row's own). */
  const storeWarning = (it: CountItem, sid: string): string | null => {
    const st = sheet.stores.find((s) => s.id === sid)
    if (!st) return null
    if (st.kind && !['GENERAL', 'RAW_MATERIAL'].includes(st.kind)) return `${st.name} is a ${KIND_WORD[st.kind] ?? st.kind.toLowerCase()} store: raw materials are not usually kept there.`
    const usual = sheet.usual[it.categoryId] ?? []
    if (usual.length) {
      if (usual.some((u) => u.warehouseId === sid)) return null
      const top = sheet.stores.find((s) => s.id === usual[0].warehouseId)
      return top ? `${it.category} is usually kept in ${top.name}.` : null
    }
    const fabricStore = /fabric/i.test(st.name)
    if (fabricStore && !it.fabric) return `${st.name} is for fabric: ${it.category} is usually kept in another store.`
    const other = sheet.stores.find((s) => /fabric/i.test(s.name))
    if (it.fabric && !fabricStore && other) return `Fabric is usually kept in ${other.name}.`
    return null
  }
  const isLastRate = (row: SheetRow, it: CountItem) => it.lastRate != null && !blank(row.rate) && Math.abs(n(row.rate) - it.lastRate) < 0.005
  const checksOf = (row: SheetRow, it: CountItem): Check[] => {
    const out: Check[] = []
    const q = rowQty(row)
    if (q === 0) out.push('ZERO')
    if (storeWarning(it, storeOf(row, storeId))) out.push('WARN')
    if (countedIn(it, storeOf(row, storeId))) out.push('COUNTED')
    if (!noRates && blank(row.rate)) out.push('NORATE')
    if (!noRates && !blank(row.rate) && !isLastRate(row, it)) out.push('NOTLAST')
    return out
  }

  // ── The rows shown: every filter, then the sort ──
  const parentKey = (it: CountItem | undefined) => it?.parent?.id ?? it?.id ?? ''
  const shown = useMemo(() => {
    const q = find.trim().toLowerCase()
    const out = sheet.rows.filter((r) => {
      const it = byId.get(r.itemId)
      if (!it) return false
      const qty = rowQty(r)
      if (status === 'FILLED' && qty === null) return false
      if (status === 'EMPTY' && qty !== null) return false
      if (status === 'ERRORS' && !errorsOf(r).length) return false
      if (fItem.length && !fItem.includes(parentKey(it))) return false
      if (fColour.length && !fColour.includes(it.colour ?? '')) return false
      if (fSize.length && !fSize.includes(it.size ?? '')) return false
      if (fStore.length && !fStore.includes(storeOf(r, storeId))) return false
      if (fCheck.length && !checksOf(r, it).some((c) => fCheck.includes(c))) return false
      if (q && ![it.code, it.name, it.parent?.name, it.colour, it.size].some((x) => (x ?? '').toLowerCase().includes(q))) return false
      return true
    })
    if (sort.col === 'item' && sort.dir === 1) return out
    const valueOf = (r: SheetRow) => {
      const it = byId.get(r.itemId)!
      const q = rowQty(r)
      switch (sort.col) {
        case 'code':
          return it.code
        case 'colour':
          return it.colour ?? ''
        case 'size':
          return it.size ?? ''
        case 'store':
          return sheet.stores.find((s) => s.id === storeOf(r, storeId))?.name ?? ''
        case 'qty':
          return q ?? -1
        case 'value':
          return q === null ? -1 : q * (n(r.rate) || 0)
        default:
          return `${it.parent?.name ?? it.name}|${it.code}`
      }
    }
    return [...out].sort((a, b) => {
      const x = valueOf(a)
      const y = valueOf(b)
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * sort.dir
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- errorsOf / checksOf read sheet, problems and storeId
  }, [sheet, byId, status, find, fItem, fColour, fSize, fStore, fCheck, sort, problems, storeId, noRates])
  const grouped = sort.col === 'item' && sort.dir === 1

  const counts = useMemo(() => {
    let filled = 0
    let bad = 0
    for (const r of sheet.rows) {
      if (rowQty(r) !== null) filled += 1
      if (errorsOf(r).length) bad += 1
    }
    return { filled, empty: sheet.rows.length - filled, bad }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- errorsOf reads sheet and problems
  }, [sheet, problems])
  // The status bar: what the rows shown come to.
  const bar = useMemo(() => {
    const byUnit = new Map<string, number>()
    let value = 0
    let filled = 0
    for (const r of shown) {
      const q = rowQty(r)
      if (q === null || Number.isNaN(q)) continue
      filled += 1
      const it = byId.get(r.itemId)
      byUnit.set(it?.unit || '—', (byUnit.get(it?.unit || '—') ?? 0) + q)
      if (!noRates) value += q * (n(r.rate) || 0)
    }
    return { byUnit: [...byUnit.entries()], value, filled }
  }, [shown, byId, noRates])

  // Filter choices, each with how many rows have it.
  const tally = <T extends string>(f: (r: SheetRow, it: CountItem) => T[] | T) => {
    const m = new Map<string, number>()
    for (const r of sheet.rows) {
      const it = byId.get(r.itemId)
      if (!it) continue
      for (const v of ([] as T[]).concat(f(r, it))) m.set(v, (m.get(v) ?? 0) + 1)
    }
    return m
  }
  const itemOpts = [...tally((_r, it) => parentKey(it)).entries()].map(([v, c]) => {
    const it = sheet.items.find((i) => parentKey(i) === v)
    return { value: v, label: it?.parent?.name ?? it?.name ?? v, sub: it?.parent?.code ?? it?.code, lines: c }
  })
  const colourOpts = [...tally((_r, it) => it.colour ?? '').entries()].filter(([v]) => v).map(([v, c]) => ({ value: v, label: v, lines: c }))
  const sizeOpts = [...tally((_r, it) => it.size ?? '').entries()]
    .filter(([v]) => v)
    .sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))
    .map(([v, c]) => ({ value: v, label: v, lines: c }))
  const storeOpts = [...tally((r) => storeOf(r, storeId)).entries()].map(([v, c]) => ({ value: v, label: sheet.stores.find((s) => s.id === v)?.name ?? '—', lines: c }))
  const checkOpts = [...tally((r, it) => checksOf(r, it)).entries()].map(([v, c]) => ({ value: v, label: CHECK_WORD[v as Check], lines: c }))
  const filtering = status !== 'ALL' || !!find.trim() || fItem.length + fColour.length + fSize.length + fStore.length + fCheck.length > 0
  const clearFilters = () => {
    setStatus('ALL')
    setFind('')
    setFItem([])
    setFColour([])
    setFSize([])
    setFStore([])
    setFCheck([])
  }

  // ── Moving like a spreadsheet ──
  const cols: Col[] = noRates ? ['store', 'qty'] : ['store', 'qty', 'rate']
  /** A cell's own box: the input itself, or the button of a dropdown cell. */
  const cellBox = (ri: number, col: Col) => {
    const el = gridRef.current?.querySelector<HTMLElement>(`[data-cell="${ri}:${col}"]`)
    if (!el) return null
    return el.matches('input, button') ? el : el.querySelector<HTMLElement>('input, button')
  }
  /** To a cell: a row with no box there (locked, or counted by its rolls) is passed by, in the direction of travel. */
  const focusCell = (ri: number, ci: number, dir: 1 | -1 = 1) => {
    const c = Math.max(0, Math.min(cols.length - 1, ci))
    for (let k = Math.max(0, Math.min(shown.length - 1, ri)); k >= 0 && k < shown.length; k += dir) {
      const box = cellBox(k, cols[c])
      if (box && !(box as HTMLInputElement).disabled) {
        box.focus()
        if (box instanceof HTMLInputElement) box.select()
        box.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        return
      }
    }
  }
  const onGridKey = (e: React.KeyboardEvent<HTMLTableElement>) => {
    const target = e.target as HTMLElement
    const cell = target.closest<HTMLElement>('[data-cell]')?.getAttribute('data-cell')
    const ctrl = e.ctrlKey || e.metaKey
    if (ctrl && (e.key === 'z' || e.key === 'Z') && !e.shiftKey) {
      e.preventDefault()
      return undo()
    }
    if (ctrl && (e.key === 'y' || e.key === 'Y' || ((e.key === 'z' || e.key === 'Z') && e.shiftKey))) {
      e.preventDefault()
      return redo()
    }
    if (!cell) return
    const [rs, col] = cell.split(':') as [string, Col]
    const ri = Number(rs)
    const ci = cols.indexOf(col)
    const input = target instanceof HTMLInputElement ? target : null
    const all = input ? input.selectionStart === 0 && input.selectionEnd === input.value.length : true
    const go = (dr: number, dc: number) => {
      e.preventDefault()
      e.stopPropagation()
      focusCell(ri + dr, ci + dc, dr < 0 ? -1 : 1)
    }
    if (e.key === 'Enter' && !e.altKey && !ctrl) return go(e.shiftKey ? -1 : 1, 0)
    if (e.key === 'ArrowDown' && !e.altKey) return go(1, 0)
    if (e.key === 'ArrowUp' && !e.altKey) return go(-1, 0)
    if (e.key === 'ArrowLeft' && (all || (input && input.selectionStart === 0 && input.selectionEnd === 0))) return go(0, -1)
    if (e.key === 'ArrowRight' && (all || (input && input.selectionStart === input.value.length))) return go(0, 1)
    // Ctrl+D: the cell above, filled down into this one.
    if (ctrl && (e.key === 'd' || e.key === 'D') && (col === 'qty' || col === 'rate')) {
      e.preventDefault()
      const above = shown[ri - 1]
      const here = shown[ri]
      if (above && here && !lockedOf(here)) setRow(here.itemId, { [col]: above[col] } as Partial<SheetRow>)
    }
  }

  /** A block pasted from Excel: each line down the rows shown from this one; Qty then Rate across (locked rows passed by). */
  const pasteDown = (e: React.ClipboardEvent<HTMLInputElement>, from: string, field: 'qty' | 'rate') => {
    const text = e.clipboardData.getData('text')
    if (!/[\r\n\t]/.test(text)) return
    e.preventDefault()
    const lines = text.replace(/\r/g, '').split('\n')
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
    const cells = lines.map((l) => l.split('\t').map((v) => v.trim().replace(/,/g, '')))
    const start = shown.findIndex((r) => r.itemId === from)
    const targets = shown.slice(start).filter((r) => !lockedOf(r))
    const set = new Map<string, Partial<SheetRow>>()
    targets.slice(0, cells.length).forEach((r, i) => {
      const [a, b] = cells[i]
      const patch: Partial<SheetRow> = {}
      if (field === 'qty') {
        if (!r.rolls.length) patch.qty = a ?? ''
        if (b !== undefined && !noRates) patch.rate = b
      } else patch.rate = a ?? ''
      set.set(r.itemId, patch)
    })
    change({ ...sheet, rows: sheet.rows.map((r) => (set.has(r.itemId) ? { ...r, ...set.get(r.itemId) } : r)) })
    setNote(`${set.size} ${set.size === 1 ? 'row' : 'rows'} pasted from ${byId.get(from)?.code ?? 'here'}${cells[0]?.length > 1 && field === 'qty' ? ', Qty and Rate' : ''}. Ctrl+Z undoes it.`)
  }

  /** Copy rate to all colours: this row's rate to the item's other colours in the same size. */
  const copyRate = (row: SheetRow) => {
    const it = byId.get(row.itemId)
    if (!it) return
    const same = (x: CountItem | undefined) => !!x && parentKey(x) === parentKey(it) && (x.size ?? '') === (it.size ?? '')
    const targets = sheet.rows.filter((r) => r.itemId !== row.itemId && same(byId.get(r.itemId)))
    change({ ...sheet, rows: sheet.rows.map((r) => (targets.includes(r) ? { ...r, rate: row.rate } : r)) })
    setNote(`₹${row.rate || '0'} copied to ${targets.length} other ${targets.length === 1 ? 'colour' : 'colours'}${it.size ? ` in ${it.size}` : ''}. Ctrl+Z undoes it.`)
  }
  const copyGroupRates = (groupKey: string) => {
    const inGroup = sheet.rows.filter((r) => parentKey(byId.get(r.itemId)) === groupKey)
    const firstBySize = new Map<string, string>()
    for (const r of inGroup) {
      const z = byId.get(r.itemId)?.size ?? ''
      if (!firstBySize.has(z) && !blank(r.rate)) firstBySize.set(z, r.rate)
    }
    change({ ...sheet, rows: sheet.rows.map((r) => (inGroup.includes(r) && firstBySize.has(byId.get(r.itemId)?.size ?? '') ? { ...r, rate: firstBySize.get(byId.get(r.itemId)?.size ?? '')! } : r)) })
    setNote(`Each size's first rate copied to all its colours. Ctrl+Z undoes it.`)
  }

  const takeUpload = async (file: File) => {
    setBusy('upload')
    setError(null)
    setUpload(null)
    try {
      const r = await api.post<{ data: CheckResult }>('/inventory/opening-stock/count-sheet/check', { file: await asBase64(file), fileName: file.name })
      setUpload(r.data)
      if (!r.data.savedAs && (r.data.items.length || r.data.rolls.length)) {
        const ids = [...new Set([...r.data.items, ...r.data.rolls].map((x) => x.itemId))]
        const got = await api.get<{ data: Loaded }>(`/inventory/opening-stock/count-items?ids=${encodeURIComponent(ids.join(','))}`)
        const qtyOf = new Map(r.data.items.map((x) => [x.itemId, x]))
        const rollsOf = new Map<string, CheckResult['rolls']>()
        for (const x of r.data.rolls) rollsOf.set(x.itemId, [...(rollsOf.get(x.itemId) ?? []), x])
        const next = merge(latest.current, got.data, (row, it) => {
          const q = qtyOf.get(it.id)
          const rs = rollsOf.get(it.id)
          const rate = q?.rate ?? rs?.find((x) => x.rate != null)?.rate ?? null
          return {
            ...row,
            ...(q ? { qty: String(q.qty) } : {}),
            ...(rs ? { rolls: rs.map((x) => ({ key: rollKey(), lot: x.lot, roll: x.roll, metres: String(x.qty) })), qty: '' } : {}),
            ...(rate != null && !noRates ? { rate: String(rate) } : {}),
            ...((q?.storeId ?? rs?.[0]?.storeId) ? { storeId: (q?.storeId ?? rs?.[0]?.storeId)! } : {}),
          }
        })
        change({ ...next, fileHash: r.data.fileHash, fileName: file.name })
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Could not read the sheet.')
    } finally {
      setBusy(null)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  // A line under every row, not between every column too (29 Dec 2026, the owner: all those vertical
  // rules made it read as a dense spreadsheet, not a clean list) — the one line that still matters is
  // where the frozen columns end, added on the Stock code header/cell alone.
  const head = (col: SortCol | null, label: string, cls = '') => (
    <th className={cn('border-border/70 text-muted-foreground border-b px-2 py-1.5 text-[11px] font-semibold uppercase tracking-wide', cls)}>
      {col ? (
        <button
          type="button"
          className="hover:text-foreground inline-flex items-center gap-1 uppercase"
          onClick={() => setSort((s) => (s.col === col ? (s.dir === 1 ? { col, dir: -1 } : { col: 'item', dir: 1 }) : { col, dir: 1 }))}
          title={`Sort by ${label.toLowerCase()}`}
          data-sort={col}
        >
          {label}
          {sort.col === col && !(col === 'item' && sort.dir === 1) && (sort.dir === 1 ? <ArrowUp size={10} /> : <ArrowDown size={10} />)}
        </button>
      ) : (
        label
      )}
    </th>
  )
  const td = 'border-border/50 border-b px-1.5 py-1 align-middle'
  // A faint box even when empty and unfocused (29 Dec 2026, the owner: couldn't tell an editable cell
  // from a locked one) — Colour/Size/Unit stay plain text; only what you can type into gets a box.
  const cellInput =
    'h-7 w-full rounded border border-border/50 bg-card/60 px-1.5 text-right text-sm tabular-nums outline-none ring-inset focus:bg-card focus:ring-2 focus:ring-primary/70 disabled:border-transparent disabled:bg-transparent'
  const colCount = noRates ? 9 : 11

  return (
    <div className="space-y-3" data-count-sheet>
      {adding && (
        <CountPickerDialog
          items={allItems}
          categories={categories}
          onSheet={onSheet}
          storeId={storeId}
          onClose={() => setAdding(false)}
          onAdd={(codes) => {
            const before = latest.current.rows.length
            const next = merge(latest.current, { items: codes })
            change(next)
            setAdding(false)
            setNote(`${next.rows.length - before} ${next.rows.length - before === 1 ? 'row' : 'rows'} added. Ctrl+Z undoes it.`)
          }}
        />
      )}
      <input ref={fileRef} type="file" accept=".xlsx" className="hidden" onChange={(e) => e.target.files?.[0] && void takeUpload(e.target.files[0])} aria-label="The filled count sheet" />
      <Section
        icon={ClipboardList}
        title="Count sheet"
        actions={
          sheet.rows.length ? (
            <span className="text-xs" data-count-summary>
              <b className="text-foreground tabular-nums">{counts.filled}</b> <span className="text-muted-foreground">of {sheet.rows.length} entered</span>
            </span>
          ) : (
            <span className="text-muted-foreground text-xs">Add the items you have, or upload a filled sheet</span>
          )
        }
      >
        <div className="space-y-2">
          {/* The toolbar, as a spreadsheet's: what to count and the Excel sheet both ways; then find, filter, undo. */}
          <div className="flex flex-wrap items-center gap-2" data-count-toolbar>
            <button type="button" className="btn-primary h-8 px-3 text-xs" onClick={() => void openPicker()} data-add-items>
              <Plus size={14} /> Add items
            </button>
            <button type="button" className="btn-secondary h-8 px-3 text-xs" disabled={busy === 'upload'} onClick={() => fileRef.current?.click()} data-upload-sheet>
              {busy === 'upload' ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />} Upload sheet
            </button>
            <button
              type="button"
              className="btn-secondary h-8 px-3 text-xs"
              disabled={busy === 'download'}
              title="The rows on the count sheet, with their last rates, to fill offline: an Items tab and a Fabric rolls tab"
              onClick={() => void downloadSheet()}
              data-download-sheet
            >
              {busy === 'download' ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} Download sheet
            </button>
            {sheet.rows.length > 0 && (
              <>
                <span className="bg-border mx-1 hidden h-5 w-px sm:block" aria-hidden />
                <div className="relative">
                  <Search size={12} className="text-muted-foreground pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input className="form-input h-8 w-44 pl-7 text-xs" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search the sheet" aria-label="Search the sheet" data-count-find />
                </div>
                <MultiFilter label="Item" options={itemOpts} selected={fItem} onChange={setFItem} />
                {colourOpts.length > 0 && <MultiFilter label="Colour" options={colourOpts} selected={fColour} onChange={setFColour} />}
                {sizeOpts.length > 0 && <MultiFilter label="Size" options={sizeOpts} selected={fSize} onChange={setFSize} />}
                <MultiFilter label="Store" options={storeOpts} selected={fStore} onChange={setFStore} />
                {checkOpts.length > 0 && <MultiFilter label="Checks" options={checkOpts} selected={fCheck} onChange={setFCheck} />}
                {filtering && (
                  <button type="button" className="text-primary text-xs font-medium hover:underline" onClick={clearFilters}>
                    Clear filters
                  </button>
                )}
                <span className="ml-auto flex items-center gap-0.5">
                  <button type="button" className="btn-ghost p-1.5" onClick={undo} disabled={!past.current.length} title="Undo (Ctrl+Z)" aria-label="Undo">
                    <Undo2 size={14} />
                  </button>
                  <button type="button" className="btn-ghost p-1.5" onClick={redo} disabled={!future.current.length} title="Redo (Ctrl+Y)" aria-label="Redo">
                    <Redo2 size={14} />
                  </button>
                </span>
              </>
            )}
          </div>
          {error && (
            <p className="flex items-center gap-1.5 text-sm text-red-400" role="alert">
              <AlertTriangle size={14} /> {error}
            </p>
          )}
          {note && !error && (
            <p className="text-muted-foreground text-xs" role="status">
              {note}
            </p>
          )}
          {upload && (
            <div className={cn('overflow-hidden rounded-lg border', upload.savedAs ? 'border-red-500/40' : upload.errors.length ? 'border-amber-500/40' : 'border-emerald-500/30')} data-upload-result>
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <p className="flex items-center gap-2 text-sm">
                  <FileSpreadsheet size={14} className="text-primary" />
                  {upload.savedAs ? (
                    <span className="text-red-400">This sheet was already saved as {upload.savedAs}. Nothing was taken from it.</span>
                  ) : (
                    <span>
                      {upload.items.length + upload.rolls.length} good {upload.items.length + upload.rolls.length === 1 ? 'row' : 'rows'} put in the count sheet
                      {upload.rolls.length ? ` (${upload.rolls.length} ${upload.rolls.length === 1 ? 'roll' : 'rolls'})` : ''}
                      {upload.errors.length ? ` · ${upload.errors.length} error ${upload.errors.length === 1 ? 'row' : 'rows'} left out` : ' · no errors'}
                      <span className="text-muted-foreground"> · nothing is saved yet: check the rows, then Review stock.</span>
                    </span>
                  )}
                </p>
                <button type="button" className="btn-ghost p-1" aria-label="Close" onClick={() => setUpload(null)}>
                  <X size={14} />
                </button>
              </div>
              {upload.errors.length > 0 && (
                <div className="border-border max-h-48 overflow-y-auto border-t">
                  <table className="w-full text-xs">
                    <thead className="bg-secondary/60 text-muted-foreground">
                      <tr>
                        <th className="px-3 py-1.5 text-left font-medium">Tab · row</th>
                        <th className="px-2 py-1.5 text-left font-medium">Item code</th>
                        <th className="px-2 py-1.5 text-left font-medium">Why it was left out</th>
                      </tr>
                    </thead>
                    <tbody>
                      {upload.errors.map((e) => (
                        <tr key={`${e.tab}-${e.row}`} className="border-border/50 border-t" data-upload-error>
                          <td className="text-muted-foreground whitespace-nowrap px-3 py-1.5">
                            {e.tab} · {e.row}
                          </td>
                          <td className="px-2 py-1.5 font-mono">{e.code || '—'}</td>
                          <td className="px-2 py-1.5 text-red-400">{e.problem}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        {!sheet.rows.length ? (
          <div className="border-border flex flex-col items-center gap-2 rounded-lg border border-dashed py-12 text-center text-sm" data-count-empty>
            <Table2 size={24} className="text-primary" />
            <p className="text-foreground font-medium">Nothing to count yet</p>
            <p className="text-muted-foreground max-w-xl">Add only the items you have — with their colours and sizes — or upload a count sheet filled in Excel. Blank means not counted; 0 means counted, none found.</p>
            <div className="mt-1 flex flex-wrap justify-center gap-2">
              <button type="button" className="btn-primary h-9 text-sm" onClick={() => void openPicker()}>
                <Plus size={15} /> Add items
              </button>
              <button type="button" className="btn-secondary h-9 text-sm" onClick={() => fileRef.current?.click()}>
                <Upload size={15} /> Upload sheet
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div role="tablist" aria-label="Show" className="border-border inline-flex rounded-lg border p-0.5">
                {(
                  [
                    ['ALL', 'All', sheet.rows.length],
                    ['FILLED', 'Filled', counts.filled],
                    ['EMPTY', 'Empty', counts.empty],
                    ['ERRORS', 'Errors', counts.bad],
                  ] as Array<[Status, string, number]>
                ).map(([k, label, c]) => (
                  <button
                    key={k}
                    type="button"
                    role="tab"
                    aria-selected={status === k}
                    onClick={() => setStatus(k)}
                    className={cn('rounded-md px-2.5 py-1 text-xs font-medium', status === k ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:text-foreground', k === 'ERRORS' && c > 0 && status !== k && 'text-red-400')}
                    data-count-filter={k}
                  >
                    {label} <span className="tabular-nums">{c}</span>
                  </button>
                ))}
              </div>
              <p className="text-muted-foreground text-[11px]">Blank = not counted · 0 = counted, none found</p>
            </div>
            <div className="border-border max-h-[70vh] overflow-auto rounded-lg border" data-count-grid>
              <table ref={gridRef} className="w-full min-w-[980px] border-separate border-spacing-0 text-sm" data-grid-arrows onKeyDown={onGridKey}>
                <thead className="bg-secondary sticky top-0 z-20">
                  <tr>
                    <th className="border-border/70 bg-secondary text-muted-foreground sticky left-0 z-30 w-10 border-b px-1 py-1.5 text-center text-[10px] font-semibold">#</th>
                    {head('code', 'Stock code', 'sticky left-10 z-30 bg-secondary text-left border-r border-border/70')}
                    {head('item', 'Item', 'text-left')}
                    {head('colour', 'Colour', 'text-left')}
                    {head('size', 'Size', 'text-left')}
                    {head('store', 'Store', 'w-44 text-left')}
                    {head('qty', 'Qty', 'w-28 text-right')}
                    {head(null, 'Unit', 'w-12 text-left')}
                    {!noRates && head(null, 'Rate (₹)', 'w-32 text-right')}
                    {!noRates && head('value', 'Value', 'w-28 text-right')}
                    <th className="border-border/70 border-b px-1 py-1.5">
                      <span className="sr-only">More</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shown.length === 0 && (
                    <tr>
                      <td colSpan={colCount} className="text-muted-foreground px-3 py-6 text-center text-sm">
                        No row matches these filters.{' '}
                        <button type="button" className="text-primary font-medium hover:underline" onClick={clearFilters}>
                          Clear filters
                        </button>
                      </td>
                    </tr>
                  )}
                  {shown.map((row, ri) => {
                    const it = byId.get(row.itemId)
                    if (!it) return null
                    const prev = ri > 0 ? byId.get(shown[ri - 1].itemId) : undefined
                    const newGroup = grouped && parentKey(prev) !== parentKey(it)
                    const gKey = parentKey(it)
                    const groupRows = newGroup ? shown.filter((r) => parentKey(byId.get(r.itemId)) === gKey) : []
                    const firstInEntryStore = newGroup ? byId.get(groupRows.find((r) => !r.storeId)?.itemId ?? '') : undefined
                    const groupWarn = firstInEntryStore && storeId ? storeWarning(firstInEntryStore, storeId) : null
                    const sid = storeOf(row, storeId)
                    const locked = lockedOf(row)
                    const counted = countedIn(it, sid)
                    const errs = errorsOf(row)
                    const ownWarn = row.storeId ? storeWarning(it, sid) : null
                    const q = rowQty(row)
                    const value = q !== null && !Number.isNaN(q) ? q * (n(row.rate) || 0) : null
                    const isLast = isLastRate(row, it)
                    const isStd = !isLast && it.lastRate == null && it.standardRate != null && !blank(row.rate) && Math.abs(n(row.rate) - it.standardRate) < 0.005
                    const rollsOpen = openRolls.has(row.itemId)
                    const label = `${it.code}${it.colour ? ` ${it.colour}` : ''}${it.size ? ` ${it.size}` : ''}`
                    return (
                      <Fragment key={row.itemId}>
                        {newGroup && (
                          <tr>
                            <td colSpan={colCount} className="border-border/70 bg-secondary/50 border-b px-3 py-1">
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                                <span className="text-foreground text-[13px] font-semibold">{it.parent?.name ?? it.name}</span>
                                <span className="text-muted-foreground font-mono text-[11px]">{it.parent?.code ?? it.code}</span>
                                <span className="text-muted-foreground text-[11px]">{it.category}</span>
                                {groupWarn && (
                                  <span className="warn-text flex items-center gap-1 text-[11px]" data-store-warning>
                                    <AlertTriangle size={11} /> {groupWarn} Change the store on a row, or keep it here.
                                  </span>
                                )}
                                {!noRates && groupRows.length > 1 && (
                                  <button type="button" className="text-primary ml-auto flex items-center gap-1 text-[11px] font-medium hover:underline" onClick={() => copyGroupRates(gKey)}>
                                    <Copy size={11} /> Copy rate to all colours
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                        <tr className={cn('group', errs.length ? 'bg-red-500/5' : 'hover:bg-secondary/30')} data-count-row={it.code}>
                          <td className="border-border/50 bg-card text-muted-foreground sticky left-0 z-10 border-b px-1 text-center text-[10px] tabular-nums">{ri + 1}</td>
                          <td className={cn(td, 'bg-card sticky left-10 z-10 border-r border-border/70')}>
                            <span className="text-foreground font-mono text-xs">{it.code}</span>
                          </td>
                          <td className={cn(td, 'text-muted-foreground max-w-[12rem] truncate text-xs')} title={it.parent?.name ?? it.name}>
                            {it.parent?.name ?? it.name}
                          </td>
                          <td className={td}>
                            {it.colour ? (
                              <span className="flex items-center gap-1.5 text-xs">
                                <ColourDot name={it.colour} /> {it.colour}
                              </span>
                            ) : (
                              <span className="text-muted-foreground text-xs">—</span>
                            )}
                          </td>
                          <td className={cn(td, 'text-xs')}>{it.size ?? <span className="text-muted-foreground">—</span>}</td>
                          <td className={cn(td, 'p-0')}>
                            <span data-cell={`${ri}:store`} className="block">
                              <SmartSelect
                                className={cn('h-7 w-full rounded-none border-0 bg-transparent px-1.5 py-0 text-xs focus:ring-2 focus:ring-primary/70', (ownWarn || (groupWarn && !row.storeId)) && 'text-amber-600')}
                                value={row.storeId || storeId}
                                aria-label={`${label} store`}
                                title={ownWarn ?? undefined}
                                onChange={(e) => setRow(row.itemId, { storeId: e.target.value === storeId ? '' : e.target.value })}
                              >
                                {sheet.stores.map((s) => (
                                  <option key={s.id} value={s.id}>
                                    {s.name}
                                  </option>
                                ))}
                              </SmartSelect>
                            </span>
                          </td>
                          <td className={cn(td, 'p-0 text-right')}>
                            {locked ? (
                              <span className="text-muted-foreground inline-flex items-center gap-1 px-1.5 text-[11px]" title={`Already counted in ${locked.store} on ${locked.number}`}>
                                <Lock size={11} /> Counted
                              </span>
                            ) : row.rolls.length ? (
                              <button type="button" className="text-foreground px-1.5 text-sm font-medium tabular-nums hover:underline" onClick={() => setOpenRolls((s) => new Set(s).add(row.itemId))}>
                                {qtyText(q ?? 0)}
                              </button>
                            ) : (
                              <StepInput
                                decimals={it.decimals !== 0}
                                step={1}
                                wheel={false}
                                className={cn(cellInput, errs.length && 'text-red-400')}
                                value={row.qty}
                                placeholder="—"
                                aria-label={`${label} quantity counted`}
                                data-cell={`${ri}:qty`}
                                onFocus={(e) => e.currentTarget.select()}
                                onValueChange={(v) => setRow(row.itemId, { qty: v }, `${row.itemId}:qty`)}
                                onPaste={(e) => pasteDown(e, row.itemId, 'qty')}
                              />
                            )}
                          </td>
                          <td className={cn(td, 'text-muted-foreground text-xs')}>{it.unit}</td>
                          {!noRates && (
                            <td className={cn(td, 'p-0 text-right')}>
                              <StepInput
                                decimals
                                step={0.01}
                                wheel={false}
                                className={cellInput}
                                value={row.rate}
                                placeholder="No rate"
                                aria-label={`${label} rate`}
                                data-cell={`${ri}:rate`}
                                disabled={!!locked}
                                onFocus={(e) => e.currentTarget.select()}
                                onValueChange={(v) => setRow(row.itemId, { rate: v }, `${row.itemId}:rate`)}
                                onPaste={(e) => pasteDown(e, row.itemId, 'rate')}
                              />
                              {(isLast || isStd) && <span className="text-muted-foreground block px-1.5 pb-0.5 text-[10px] leading-tight">{isLast ? 'last bought' : 'standard rate'}</span>}
                            </td>
                          )}
                          {!noRates && <td className={cn(td, 'text-right text-xs tabular-nums')}>{value === null ? <span className="text-muted-foreground">—</span> : money(value)}</td>}
                          <td className="border-border/50 border-b px-1 py-0.5">
                            <span className="flex items-center justify-end gap-0.5">
                              {/* Full opacity always, not just on hover (29 Dec 2026, the owner: "I didn't see anything" —
                                this is how a packaged row is counted at all, not a housekeeping icon to fade out).
                                Gated on the item's own "kept in packages" setting (its category's rule, the same
                                one Purchase GRN and Job Work In read), not a fabric-only flag. */}
                              {it.tracked && !locked && (
                                <button
                                  type="button"
                                  tabIndex={-1}
                                  className="btn-secondary mr-1 h-6 gap-1 px-2 text-[11px]"
                                  title={`Its ${packMany(it.packType)}: lot, number and ${it.unit || 'quantity'}, each its own sticker`}
                                  onClick={() => setOpenRolls((s) => (s.has(row.itemId) ? new Set([...s].filter((x) => x !== row.itemId)) : new Set(s).add(row.itemId)))}
                                  data-open-rolls={it.code}
                                >
                                  <Boxes size={12} /> {packWord(it.packType, true)}
                                  {row.rolls.length ? ` ${row.rolls.length}` : ''}
                                </button>
                              )}
                              <span className="flex items-center gap-0.5 opacity-60 group-hover:opacity-100">
                              {!noRates && it.size && (
                                <button type="button" tabIndex={-1} className="btn-ghost p-1" title={`Copy this rate to all colours in ${it.size}`} aria-label={`Copy ${label} rate to all colours in ${it.size}`} onClick={() => copyRate(row)}>
                                  <Copy size={12} />
                                </button>
                              )}
                              <button type="button" tabIndex={-1} className="btn-ghost text-muted-foreground p-1" title="Take it off the sheet" aria-label={`Take ${label} off the sheet`} onClick={() => removeRow(row.itemId)}>
                                <Trash2 size={12} />
                              </button>
                              </span>
                            </span>
                          </td>
                        </tr>
                        {(counted || ownWarn || errs.length > 0) && (
                          <tr>
                            <td colSpan={colCount} className="border-border/50 border-b px-3 py-1">
                              <div className="space-y-1 pl-12 text-[11px]">
                                {counted && (
                                  <div className="flex flex-wrap items-center gap-2" data-count-locked>
                                    <span className="text-muted-foreground flex items-center gap-1">
                                      <Lock size={11} /> Already counted in {counted.store} on {counted.number}.
                                    </span>
                                    <label className="text-foreground flex items-center gap-1.5 font-medium">
                                      <input
                                        type="checkbox"
                                        className="h-3.5 w-3.5"
                                        checked={row.adding}
                                        onChange={(e) => setRow(row.itemId, { adding: e.target.checked, ...(e.target.checked ? {} : { addMore: '', qty: '', rolls: [] }) })}
                                      />
                                      Add more to it
                                    </label>
                                    {row.adding && (
                                      <input
                                        className="form-input h-7 max-w-md flex-1 py-0.5 text-xs"
                                        value={row.addMore}
                                        placeholder="Why: e.g. more rolls found after the first count"
                                        aria-label={`${label}: why more is added`}
                                        onChange={(e) => setRow(row.itemId, { addMore: e.target.value }, `${row.itemId}:why`)}
                                      />
                                    )}
                                  </div>
                                )}
                                {ownWarn && (
                                  <p className="warn-text flex items-center gap-1" data-store-warning>
                                    <AlertTriangle size={11} /> {ownWarn} You can still keep it here.
                                  </p>
                                )}
                                {errs.map((e) => (
                                  <p key={e} className="text-red-400">
                                    {e}
                                  </p>
                                ))}
                              </div>
                            </td>
                          </tr>
                        )}
                        {it.tracked && rollsOpen && !locked && (
                          <tr>
                            <td colSpan={colCount} className="border-border/50 border-b px-3 pb-3 pt-1">
                              {(() => {
                                const total = rowQty(row)
                                const filledSum = row.rolls.reduce((s, r) => s + (n(r.metres) || 0), 0)
                                const filledCount = row.rolls.filter((r) => !blank(r.metres) && n(r.metres) > 0).length
                                const balance = total !== null ? total - filledSum : null
                                const complete = total !== null && row.rolls.length > 0 && Math.abs(balance ?? 0) < 0.0005
                                const count = Number(splitCount[row.itemId] ?? '')
                                const figure = (label: string, value: string, tone = 'text-foreground') => (
                                  <span className="whitespace-nowrap">
                                    <span className="text-muted-foreground">{label}</span> <span className={cn('font-semibold tabular-nums', tone)}>{value}</span>
                                  </span>
                                )
                                return (
                                  <div className="border-border ml-12 overflow-hidden rounded-lg border" data-rolls={it.code}>
                                    <div className="border-border bg-secondary/40 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b px-3.5 py-2 text-xs">
                                      <Boxes size={13} className="text-muted-foreground shrink-0" aria-hidden />
                                      <span className="text-foreground font-semibold">{packLabel(it.packType ?? 'OTHER')}-wise</span>
                                      {total !== null && figure('Total', `${qtyText(total)} ${it.unit || ''}`)}
                                      {row.rolls.length > 0 && figure(packMany(it.packType), String(row.rolls.length))}
                                      {row.rolls.length > 0 && figure('Filled', `${filledCount} of ${row.rolls.length}`)}
                                      {total !== null &&
                                        row.rolls.length > 0 &&
                                        figure('Balance', `${qtyText(balance ?? 0)} ${it.unit || ''}`, Math.abs(balance ?? 0) < 0.0005 ? 'text-foreground' : 'warn-text')}
                                      {total !== null && row.rolls.length > 0 && <span className={complete ? 'badge-success' : 'badge-neutral'}>{complete ? 'Matches' : 'Pending'}</span>}
                                    </div>
                                    <div className="space-y-2.5 p-3">
                                      <p className="text-muted-foreground text-[11px]">
                                        One line per {packOne(it.packType)}. Each {packOne(it.packType)} gets its own sticker; paste a column of {it.unit || 'quantities'} to add many at once.
                                      </p>
                                      {lotPreview.lotOf[it.id] && (
                                        <p className="text-primary/80 text-[11px]" data-lot-preview>
                                          Will be counted as <span className="font-mono font-semibold">{lotPreview.lotOf[it.id]}</span> if saved now — write it on the {packOne(it.packType)}.
                                        </p>
                                      )}
                                      <div>
                                        <div className="flex flex-wrap items-center gap-2 text-xs">
                                          <label className="text-muted-foreground flex items-center gap-1.5" htmlFor={`${it.code}-split-count`}>
                                            Into how many {packMany(it.packType)}
                                            <StepInput
                                              id={`${it.code}-split-count`}
                                              className="form-input h-7 w-14 py-0 text-right text-xs"
                                              value={splitCount[row.itemId] ?? ''}
                                              onValueChange={(v) => {
                                                setSplitCount((s) => ({ ...s, [row.itemId]: v }))
                                                setSplitMsg((s) => ({ ...s, [row.itemId]: '' }))
                                              }}
                                              min={0}
                                              max={1000}
                                              aria-label={`${it.code}: into how many ${packMany(it.packType)}`}
                                            />
                                          </label>
                                          <button
                                            type="button"
                                            className="btn-secondary h-7 px-2 py-0 text-xs"
                                            onClick={() => setSplitMsg((s) => ({ ...s, [row.itemId]: addBlankRolls(row, Math.floor(count)) ?? '' }))}
                                            data-add-blank-rolls={it.code}
                                          >
                                            Add rows
                                          </button>
                                          <button
                                            type="button"
                                            className="btn-secondary h-7 px-2 py-0 text-xs"
                                            title={`Divides the total above evenly into this many ${packMany(it.packType)}`}
                                            onClick={() => setSplitMsg((s) => ({ ...s, [row.itemId]: splitRollsEqually(row, it, Math.floor(count)) ?? '' }))}
                                            data-split-equally={it.code}
                                          >
                                            Split equally
                                          </button>
                                        </div>
                                        {splitMsg[row.itemId] && (
                                          <p className="warn-text mt-1 text-[11px]" role="alert" data-split-error={it.code}>
                                            {splitMsg[row.itemId]}
                                          </p>
                                        )}
                                      </div>
                                      <div className="border-border max-h-64 overflow-y-auto rounded-lg border">
                                  <table className="subtable w-full">
                                    <thead className="bg-secondary sticky top-0">
                                      <tr>
                                        <th className="w-10 text-center">#</th>
                                        <th>Lot No</th>
                                        <th>{packLabel(it.packType ?? 'OTHER')} No</th>
                                        <th className="text-right">Qty ({it.unit || 'quantity'})</th>
                                        <th className="w-8" />
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {row.rolls.map((r, i) => {
                                        // Our own number, read before saving (29 Dec 2026, the owner: "we don't have our
                                        // own separate lot no to add manually" — shown, not typed, so it can be written
                                        // on the package straight away). The lot is one for the whole item; its own
                                        // number under it, the same shape as Job Work In's (OPLOT-2627-00021-01-02).
                                        const lotNo = lotPreview.lotOf[it.id] ?? ''
                                        const rollNo = lotNo ? `${lotNo}-${String(i + 1).padStart(2, '0')}` : ''
                                        return (
                                          <tr key={r.key}>
                                            <td className="text-muted-foreground text-center tabular-nums" title={`${packWord(it.packType)} ${i + 1} of this item`}>
                                              {i + 1}
                                            </td>
                                            <td
                                              className="text-muted-foreground max-w-0 truncate font-mono"
                                              title={lotNo ? `${lotNo} — given automatically when saved; select and copy to write it on the ${packOne(it.packType)} now` : 'Given automatically when saved'}
                                            >
                                              {lotNo || <span className="italic">given on save</span>}
                                            </td>
                                            <td
                                              className="text-muted-foreground max-w-0 truncate font-mono"
                                              title={rollNo ? `${rollNo} — given automatically when saved; select and copy to write it on the ${packOne(it.packType)} now` : 'Given automatically when saved'}
                                            >
                                              {rollNo || <span className="italic">given on save</span>}
                                            </td>
                                            <td className="p-0">
                                              <StepInput
                                                decimals
                                                step={1}
                                                wheel={false}
                                                className="form-input h-8 w-full rounded-none border-0 bg-transparent py-1 text-right text-xs tabular-nums"
                                                value={r.metres}
                                                placeholder={it.unit || 'mtr'}
                                                aria-label={`${it.code} ${packOne(it.packType)} ${i + 1} ${it.unit || 'quantity'}`}
                                                onValueChange={(v) => setRow(row.itemId, { rolls: row.rolls.map((x) => (x.key === r.key ? { ...x, metres: v } : x)) }, `${r.key}:m`)}
                                                onPaste={(e) => {
                                                  const text = e.clipboardData.getData('text')
                                                  if (!/[\r\n]/.test(text)) return
                                                  e.preventDefault()
                                                  const values = text
                                                    .replace(/\r/g, '')
                                                    .split('\n')
                                                    .map((v) => v.split('\t')[0].trim().replace(/,/g, ''))
                                                    .filter(Boolean)
                                                  const rest = row.rolls.slice(i)
                                                  const filled = values.map((v, k) => (rest[k] ? { ...rest[k], metres: v } : { key: rollKey(), lot: '', roll: '', metres: v }))
                                                  setRow(row.itemId, { qty: '', rolls: [...row.rolls.slice(0, i), ...filled, ...rest.slice(values.length)] })
                                                }}
                                              />
                                            </td>
                                            <td className="p-0 text-center">
                                              <button type="button" className="btn-ghost text-muted-foreground p-1" aria-label={`Remove ${packOne(it.packType)} ${i + 1}`} onClick={() => setRow(row.itemId, { rolls: row.rolls.filter((x) => x.key !== r.key) })}>
                                                <X size={13} />
                                              </button>
                                            </td>
                                          </tr>
                                        )
                                      })}
                                    </tbody>
                                  </table>
                                </div>
                                <button
                                  type="button"
                                  className="text-primary mt-2 flex items-center gap-1 text-xs font-medium hover:underline"
                                  onClick={() => setRow(row.itemId, { qty: '', rolls: [...row.rolls, { key: rollKey(), lot: '', roll: '', metres: '' }] })}
                                >
                                        <Plus size={12} /> Add a {packOne(it.packType)}
                                      </button>
                                    </div>
                                  </div>
                                )
                              })()}
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {/* The status bar, as a spreadsheet's: what the rows shown come to. */}
            <div className="border-border bg-secondary/40 text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border px-3 py-1.5 text-[11px]" data-count-status>
              <span>
                Showing <b className="text-foreground tabular-nums">{shown.length}</b> of {sheet.rows.length} rows
              </span>
              <span>
                <b className="text-foreground tabular-nums">{bar.filled}</b> counted
                {bar.byUnit.map(([u, v]) => (
                  <span key={u}>
                    {' · '}
                    <b className="text-foreground tabular-nums">{qtyText(v)}</b> {u}
                  </span>
                ))}
              </span>
              {!noRates && (
                <span>
                  Value <b className="text-foreground tabular-nums">{money(bar.value)}</b>
                </span>
              )}
              <span className="ml-auto hidden lg:inline">Enter ↓ · Shift+Enter ↑ · Tab → · Ctrl+D fill down · paste a block from Excel · Ctrl+Z undo · Ctrl+Y redo</span>
            </div>
          </div>
        )}
        </div>
      </Section>
    </div>
  )
}
