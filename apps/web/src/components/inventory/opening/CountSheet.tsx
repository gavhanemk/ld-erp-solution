'use client'

import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Boxes, ClipboardList, Copy, Download, FileSpreadsheet, Loader2, Lock, Plus, Search, Trash2, Upload, X } from 'lucide-react'
import { api, ApiError, tokens } from '@/lib/api'
import { cn } from '@/lib/utils'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { ColourDot } from '@/components/ui/PickPanel'
import { Section } from '@/components/purchase/Section'

/*
 * Opening Stock for raw materials as one count sheet (26 Dec 2026, the owner: "Make Opening Stock faster"):
 *
 *   1. Load items: the categories ticked (or All) come in together, a row per stock code, under its item; a search
 *      adds one item.
 *   2. Blank = not counted, not saved; 0 = counted, none found (saved as a line of nought, no stock).
 *   3. Enter and the arrows move between the boxes (the keyboard layer's grid); a column pasted from Excel fills down.
 *   4. The rate starts at the last purchase rate, marked "last bought"; each size has its own row, so its own rate.
 *   5. Copy rate to all colours, size by size.
 *   6. All / Filled / Empty / Errors, "42 of 180 entered" and the value.
 *   7–8. Download the count sheet; upload it filled: good rows come in here, error rows are listed with their reason.
 *   9. A stock code already counted in its store is locked; "Add more to it" with a reason unlocks it.
 *   11. The store is the entry's, changeable on any row; one that does not suit the item is warned about.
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
  if (row.rolls.length) return row.rolls.reduce((s, r) => s + (n(r.metres) || 0), 0)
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
  for (const r of row.rolls) {
    if (blank(r.metres) || Number.isNaN(n(r.metres)) || !(n(r.metres) > 0)) out.push(`Roll ${r.roll || r.lot || '?'}: give its metres.`)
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
        const metres = rs.map((r) => n(r.metres) || 0)
        const total = Math.round(metres.reduce((s, m) => s + m, 0) * 1000) / 1000
        value += total * (n(rate) || 0)
        lines.push({ ...base, location, category: it.category, code: it.code, uom: it.unit, qty: total, rate, lot, pack: { type: 'ROLL', qtys: metres, refs: rs.map((r) => r.roll.trim() || null) }, ...more })
        refs.push({ key: it.id, label: `${it.code}${lot ? ` lot ${lot}` : ''}` })
      }
      continue
    }
    value += q * (n(rate) || 0)
    lines.push({ ...base, location, category: it.category, code: it.code, uom: it.unit, qty: q, rate, ...more })
    refs.push({ key: it.id, label: it.code })
  }
  const entered = sheet.rows.filter((r) => rowQty(r) !== null).length
  return { lines, refs, zeros, zeroKeys, value, entered, total: sheet.rows.length }
}

/** A file from the API with the sign-in token, handed to the browser to save. */
async function download(path: string) {
  const base = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:5000/api'
  const res = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${tokens.access() ?? ''}` } })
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

type Filter = 'ALL' | 'FILLED' | 'EMPTY' | 'ERRORS'

export function CountSheet({
  sheet,
  onChange,
  storeId,
  noRates,
  problems,
}: {
  sheet: SheetState
  onChange: (next: SheetState) => void
  /** The entry's store: every row's unless the row has its own. */
  storeId: string
  /** A customer's material: no rates. */
  noRates: boolean
  /** What the Review found, by stock code (item id). */
  problems: Map<string, string[]>
}) {
  const [categories, setCategories] = useState<Category[]>([])
  const [picked, setPicked] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('ALL')
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<CountItem[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [openRolls, setOpenRolls] = useState<Set<string>>(new Set())
  const [upload, setUpload] = useState<CheckResult | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  // The latest sheet, for handlers that finish after a render (a search, an upload).
  const latest = useRef(sheet)
  latest.current = sheet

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

  // A search adds one item: its stock codes, as you type.
  useEffect(() => {
    const q = query.trim()
    if (q.length < 2) {
      setHits(null)
      return
    }
    let live = true
    setSearching(true)
    const t = setTimeout(() => {
      api
        .get<{ data: Loaded }>(`/inventory/opening-stock/count-items?q=${encodeURIComponent(q)}`)
        .then((r) => live && setHits(r.data.items))
        .catch(() => live && setHits([]))
        .finally(() => live && setSearching(false))
    }, 250)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [query])

  const byId = useMemo(() => new Map(sheet.items.map((i) => [i.id, i])), [sheet.items])
  const storeName = (id: string) => sheet.stores.find((s) => s.id === id)?.name ?? ''

  /** Items and their rows added to the sheet (each once), the rate starting at the last purchase rate. */
  const merge = (cur: SheetState, add: Loaded, fill?: (row: SheetRow, it: CountItem) => SheetRow): SheetState => {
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
    // Under each item, its colours and sizes in order; the items by category and code.
    const order = (r: SheetRow) => {
      const it = items.find((i) => i.id === r.itemId)
      return `${it?.category ?? ''}|${it?.parent?.code ?? it?.code ?? ''}|${it?.size ?? ''}|${it?.colour ?? ''}|${it?.code ?? ''}`
    }
    rows.sort((a, b) => order(a).localeCompare(order(b), undefined, { numeric: true }))
    return { ...cur, items, rows, usual: { ...cur.usual, ...add.usualStores }, stores: add.stores?.length ? add.stores : cur.stores }
  }

  const load = async (ids: string[]) => {
    setLoading(true)
    setError(null)
    try {
      const r = await api.get<{ data: Loaded }>(`/inventory/opening-stock/count-items?categoryIds=${encodeURIComponent((ids.length ? ids : categories.map((c) => c.id)).join(','))}`)
      const before = latest.current.rows.length
      const next = merge(latest.current, r.data)
      onChange(next)
      setNote(`${next.rows.length - before} stock ${next.rows.length - before === 1 ? 'code' : 'codes'} added${r.data.items.length > next.rows.length - before ? `, ${r.data.items.length - (next.rows.length - before)} already on the sheet` : ''}.`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the items.')
    } finally {
      setLoading(false)
    }
  }

  const setRow = (itemId: string, patch: Partial<SheetRow>) => onChange({ ...sheet, rows: sheet.rows.map((r) => (r.itemId === itemId ? { ...r, ...patch } : r)) })
  const removeRow = (itemId: string) => onChange({ ...sheet, rows: sheet.rows.filter((r) => r.itemId !== itemId), items: sheet.items.filter((i) => i.id !== itemId) })

  // What each row needs: its slips, and what the Review said.
  const errorsOf = (row: SheetRow) => [...rowErrors(row, byId.get(row.itemId)), ...(problems.get(row.itemId) ?? [])]
  const lockedOf = (row: SheetRow) => {
    const c = countedIn(byId.get(row.itemId), storeOf(row, storeId))
    return c && !row.adding ? c : null
  }

  /** A store that does not suit the item (11): never refused, said on the row. */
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
    // Nothing in stock yet to go by: a fabric store is for fabric.
    const fabricStore = /fabric/i.test(st.name)
    if (fabricStore && !it.fabric) return `${st.name} is for fabric: ${it.category} is usually kept in another store.`
    const other = sheet.stores.find((s) => /fabric/i.test(s.name))
    if (it.fabric && !fabricStore && other) return `Fabric is usually kept in ${other.name}.`
    return null
  }

  const counts = useMemo(() => {
    let filled = 0
    let empty = 0
    let bad = 0
    let value = 0
    for (const r of sheet.rows) {
      const q = rowQty(r)
      if (q === null) empty += 1
      else {
        filled += 1
        if (!Number.isNaN(q) && !noRates) value += q * (n(r.rate) || 0)
      }
      if (errorsOf(r).length) bad += 1
    }
    return { filled, empty, bad, value }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- errorsOf reads sheet and problems
  }, [sheet, problems, noRates])

  const shown = sheet.rows.filter((r) => {
    const q = rowQty(r)
    if (filter === 'FILLED') return q !== null
    if (filter === 'EMPTY') return q === null
    if (filter === 'ERRORS') return errorsOf(r).length > 0
    return true
  })
  // Grouped under their item (a colour or size's parent, or the item itself), in the sheet's order.
  const groups: Array<{ key: string; title: string; code: string; category: string; rows: SheetRow[] }> = []
  for (const r of shown) {
    const it = byId.get(r.itemId)
    const key = it?.parent?.id ?? it?.id ?? r.itemId
    let g = groups.find((x) => x.key === key)
    if (!g) {
      g = { key, title: it?.parent?.name ?? it?.name ?? '', code: it?.parent?.code ?? it?.code ?? '', category: it?.category ?? '', rows: [] }
      groups.push(g)
    }
    g.rows.push(r)
  }

  /** A column pasted from Excel: each value down the rows shown from this one (locked rows passed by). */
  const pasteDown = (e: React.ClipboardEvent<HTMLInputElement>, from: string, field: 'qty' | 'rate') => {
    const text = e.clipboardData.getData('text')
    if (!/[\r\n\t]/.test(text)) return
    e.preventDefault()
    const values = text.replace(/\r/g, '').split('\n').map((v) => v.split('\t')[0].trim())
    if (values.length > 1 && values[values.length - 1] === '') values.pop()
    const start = shown.findIndex((r) => r.itemId === from)
    const targets = shown.slice(start).filter((r) => !lockedOf(r) && !(field === 'qty' && r.rolls.length))
    const set = new Map(targets.slice(0, values.length).map((r, i) => [r.itemId, values[i].replace(/,/g, '')]))
    onChange({ ...sheet, rows: sheet.rows.map((r) => (set.has(r.itemId) ? { ...r, [field]: set.get(r.itemId)! } : r)) })
    setNote(`${set.size} ${field === 'qty' ? 'quantities' : 'rates'} pasted down from ${byId.get(from)?.code ?? 'here'}.`)
  }

  /** Copy rate to all colours (5): this row's rate to the item's other colours in the same size. */
  const copyRate = (row: SheetRow) => {
    const it = byId.get(row.itemId)
    if (!it) return
    const same = (x: CountItem | undefined) => !!x && (x.parent?.id ?? x.id) === (it.parent?.id ?? it.id) && (x.size ?? '') === (it.size ?? '')
    const targets = sheet.rows.filter((r) => r.itemId !== row.itemId && same(byId.get(r.itemId)))
    onChange({ ...sheet, rows: sheet.rows.map((r) => (targets.includes(r) ? { ...r, rate: row.rate } : r)) })
    setNote(`₹${row.rate || '0'} copied to ${targets.length} other ${targets.length === 1 ? 'colour' : 'colours'}${it.size ? ` in ${it.size}` : ''}.`)
  }
  /** The item's header: every size's first rate to that size's other colours. */
  const copyGroupRates = (groupKey: string) => {
    const inGroup = sheet.rows.filter((r) => {
      const it = byId.get(r.itemId)
      return (it?.parent?.id ?? it?.id) === groupKey
    })
    const firstBySize = new Map<string, string>()
    for (const r of inGroup) {
      const z = byId.get(r.itemId)?.size ?? ''
      if (!firstBySize.has(z) && !blank(r.rate)) firstBySize.set(z, r.rate)
    }
    onChange({ ...sheet, rows: sheet.rows.map((r) => (inGroup.includes(r) && firstBySize.has(byId.get(r.itemId)?.size ?? '') ? { ...r, rate: firstBySize.get(byId.get(r.itemId)?.size ?? '')! } : r)) })
    setNote(`Each size's rate copied to all its colours.`)
  }

  const takeUpload = async (file: File) => {
    setBusy('upload')
    setError(null)
    setUpload(null)
    try {
      const r = await api.post<{ data: CheckResult }>('/inventory/opening-stock/count-sheet/check', { file: await asBase64(file), fileName: file.name })
      setUpload(r.data)
      if (!r.data.savedAs && (r.data.items.length || r.data.rolls.length)) {
        // The good rows' items, as the sheet shows them; then their counts, rates, stores and rolls.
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
        onChange({ ...next, fileHash: r.data.fileHash, fileName: file.name })
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Could not read the sheet.')
    } finally {
      setBusy(null)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const tab = (key: Filter, label: string, count: number) => (
    <button
      key={key}
      type="button"
      role="tab"
      aria-selected={filter === key}
      onClick={() => setFilter(key)}
      className={cn('rounded-md px-2.5 py-1 text-xs font-medium', filter === key ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:text-foreground', key === 'ERRORS' && count > 0 && filter !== key && 'text-red-400')}
      data-count-filter={key}
    >
      {label} <span className="tabular-nums">{count}</span>
    </button>
  )
  const cell = 'px-2 py-1.5 align-middle'

  return (
    <div className="space-y-3" data-count-sheet>
      <Section icon={Boxes} title="Load items" actions={<span className="text-muted-foreground text-xs">Categories, or one item</span>}>
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Categories to load">
            <button
              type="button"
              aria-pressed={picked.length === categories.length && categories.length > 0}
              onClick={() => setPicked(picked.length === categories.length ? [] : categories.map((c) => c.id))}
              className={cn('rounded-full border px-3 py-1 text-xs font-medium', picked.length === categories.length && categories.length ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:text-foreground')}
            >
              All
            </button>
            {categories.map((c) => {
              const on = picked.includes(c.id)
              return (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setPicked(on ? picked.filter((x) => x !== c.id) : [...picked, c.id])}
                  className={cn('rounded-full border px-3 py-1 text-xs', on ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border text-foreground hover:border-primary/50')}
                  data-load-category={c.name}
                >
                  {c.name}
                </button>
              )
            })}
            <button type="button" className="btn-primary ml-1 h-8 px-3 text-xs" disabled={loading || !picked.length} onClick={() => void load(picked)} data-load-items>
              {loading ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />} Load {picked.length ? `${picked.length === categories.length ? 'all' : picked.length} ${picked.length === 1 ? 'category' : 'categories'}` : 'items'}
            </button>
          </div>
          <div className="flex flex-wrap items-start gap-3">
            <div className="relative min-w-[16rem] flex-1">
              <Search size={14} className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
              <input className="form-input pl-9" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Add one item: type its code or name…" aria-label="Add one item" data-hotkey="search" />
              {query.trim().length >= 2 && (
                <div className="bg-popover border-border absolute left-0 right-0 top-full z-40 mt-1 max-h-72 overflow-y-auto rounded-lg border p-1 shadow-xl">
                  {searching && !hits && <p className="text-muted-foreground px-2 py-2 text-xs">Looking…</p>}
                  {hits?.length === 0 && <p className="text-muted-foreground px-2 py-2 text-xs">No raw material matches “{query.trim()}”.</p>}
                  {(() => {
                    // One choice per item: its colours and sizes come in together.
                    const seen = new Map<string, CountItem[]>()
                    for (const h of hits ?? []) seen.set(h.parent?.id ?? h.id, [...(seen.get(h.parent?.id ?? h.id) ?? []), h])
                    return [...seen.values()].map((group) => {
                      const first = group[0]
                      const on = group.every((g) => sheet.rows.some((r) => r.itemId === g.id))
                      return (
                        <button
                          key={first.parent?.id ?? first.id}
                          type="button"
                          disabled={on}
                          className="hover:bg-secondary flex w-full items-center justify-between gap-3 rounded px-2 py-1.5 text-left text-sm disabled:opacity-60"
                          onClick={() => {
                            onChange(merge(latest.current, { items: group, categories: [], usualStores: {}, stores: [] }))
                            setQuery('')
                            setNote(`${first.parent?.name ?? first.name}: ${group.length} stock ${group.length === 1 ? 'code' : 'codes'} added.`)
                          }}
                        >
                          <span className="min-w-0">
                            <span className="text-foreground block truncate font-medium">{first.parent?.name ?? first.name}</span>
                            <span className="text-muted-foreground block truncate font-mono text-[11px]">
                              {first.parent?.code ?? first.code} · {first.category}
                            </span>
                          </span>
                          <span className="text-muted-foreground shrink-0 text-xs">{on ? 'On the sheet' : `${group.length} stock ${group.length === 1 ? 'code' : 'codes'}`}</span>
                        </button>
                      )
                    })
                  })()}
                </div>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="btn-secondary h-10 text-sm"
                disabled={busy === 'download'}
                title="The items loaded, with their last rates, to fill offline: an Items tab and a Fabric rolls tab"
                onClick={async () => {
                  setBusy('download')
                  setError(null)
                  try {
                    const cats = [...new Set(sheet.items.map((i) => i.categoryId))]
                    await download(`/inventory/opening-stock/count-sheet?categoryIds=${encodeURIComponent((cats.length ? cats : picked.length ? picked : categories.map((c) => c.id)).join(','))}&storeId=${encodeURIComponent(storeId)}`)
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Could not make the sheet.')
                  } finally {
                    setBusy(null)
                  }
                }}
                data-download-sheet
              >
                {busy === 'download' ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />} Download sheet
              </button>
              <button type="button" className="btn-secondary h-10 text-sm" disabled={busy === 'upload'} onClick={() => fileRef.current?.click()} data-upload-sheet>
                {busy === 'upload' ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />} Upload sheet
              </button>
              <input ref={fileRef} type="file" accept=".xlsx" className="hidden" onChange={(e) => e.target.files?.[0] && void takeUpload(e.target.files[0])} aria-label="The filled count sheet" />
            </div>
          </div>
          {error && (
            <p className="flex items-center gap-1.5 text-sm text-red-400" role="alert">
              <AlertTriangle size={14} /> {error}
            </p>
          )}
          {note && !error && <p className="text-muted-foreground text-xs" role="status">{note}</p>}
        </div>
      </Section>

      {upload && (
        <section className={cn('glass-card overflow-hidden', upload.savedAs ? 'border-red-500/40' : upload.errors.length ? 'border-amber-500/40' : 'border-emerald-500/30')} aria-label="The uploaded sheet" data-upload-result>
          <div className="border-border flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
            <p className="flex items-center gap-2 text-sm font-medium">
              <FileSpreadsheet size={15} className="text-primary" />
              {upload.savedAs ? (
                <span className="text-red-400">This sheet was already saved as {upload.savedAs}. Nothing was taken from it.</span>
              ) : (
                <span>
                  {upload.items.length + upload.rolls.length} good {upload.items.length + upload.rolls.length === 1 ? 'row' : 'rows'} put in the count sheet
                  {upload.rolls.length ? ` (${upload.rolls.length} ${upload.rolls.length === 1 ? 'roll' : 'rolls'})` : ''}
                  {upload.errors.length ? ` · ${upload.errors.length} error ${upload.errors.length === 1 ? 'row' : 'rows'} left out` : ' · no errors'}
                </span>
              )}
            </p>
            <button type="button" className="btn-ghost p-1.5" aria-label="Close" onClick={() => setUpload(null)}>
              <X size={15} />
            </button>
          </div>
          {upload.errors.length > 0 && (
            <div className="max-h-56 overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="bg-secondary/60 text-muted-foreground">
                  <tr>
                    <th className="px-4 py-1.5 text-left font-medium">Tab · row</th>
                    <th className="px-2 py-1.5 text-left font-medium">Item code</th>
                    <th className="px-2 py-1.5 text-left font-medium">Why it was left out</th>
                  </tr>
                </thead>
                <tbody>
                  {upload.errors.map((e) => (
                    <tr key={`${e.tab}-${e.row}`} className="border-border/50 border-t" data-upload-error>
                      <td className="text-muted-foreground px-4 py-1.5 whitespace-nowrap">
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
          {!upload.savedAs && <p className="text-muted-foreground px-4 py-2 text-xs">Nothing is saved yet: check the rows below, then Review stock.</p>}
        </section>
      )}

      <Section
        icon={ClipboardList}
        title="Count sheet"
        actions={
          sheet.rows.length ? (
            <span className="text-xs" data-count-summary>
              <b className="text-foreground tabular-nums">{counts.filled}</b> <span className="text-muted-foreground">of {sheet.rows.length} entered</span>
              {!noRates && (
                <>
                  <span className="text-muted-foreground"> · </span>
                  <b className="text-foreground tabular-nums">{money(counts.value)}</b>
                </>
              )}
            </span>
          ) : undefined
        }
      >
        {!sheet.rows.length ? (
          <div className="text-muted-foreground flex flex-col items-center gap-1.5 py-10 text-center text-sm">
            <Boxes size={22} className="text-primary" />
            <p className="text-foreground font-medium">No items loaded yet</p>
            <p>Tick the categories to count and Load them, or add one item. Blank means not counted; 0 means counted, none found.</p>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div role="tablist" aria-label="Show" className="border-border inline-flex rounded-lg border p-0.5">
                {tab('ALL', 'All', sheet.rows.length)}
                {tab('FILLED', 'Filled', counts.filled)}
                {tab('EMPTY', 'Empty', counts.empty)}
                {tab('ERRORS', 'Errors', counts.bad)}
              </div>
              <p className="text-muted-foreground text-[11px]">Enter and the arrow keys move between boxes · paste a column from Excel into a box to fill down · blank = not counted, 0 = none found</p>
            </div>
            <div className="border-border max-h-[70vh] overflow-auto rounded-lg border">
              <table className="w-full min-w-[860px] text-sm" data-grid data-grid-arrows data-grid-end="next">
                <thead className="bg-secondary sticky top-0 z-10">
                  <tr className="text-muted-foreground text-[11px] uppercase tracking-wide">
                    <th className={cn(cell, 'pl-3 text-left font-semibold')}>Stock code</th>
                    <th className={cn(cell, 'text-left font-semibold')}>Colour</th>
                    <th className={cn(cell, 'text-left font-semibold')}>Size</th>
                    <th className={cn(cell, 'w-48 text-left font-semibold')}>Store</th>
                    <th className={cn(cell, 'w-32 text-right font-semibold')}>Qty</th>
                    <th className={cn(cell, 'w-12 text-left font-semibold')}>Unit</th>
                    {!noRates && <th className={cn(cell, 'w-36 text-right font-semibold')}>Rate (₹)</th>}
                    {!noRates && <th className={cn(cell, 'w-28 text-right font-semibold')}>Value</th>}
                    <th className={cn(cell, 'w-16 pr-3')}>
                      <span className="sr-only">More</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {groups.length === 0 && (
                    <tr>
                      <td colSpan={9} className="text-muted-foreground px-3 py-6 text-center text-sm">
                        {filter === 'ERRORS' ? 'No errors.' : filter === 'FILLED' ? 'Nothing entered yet.' : 'Every row is entered.'}
                      </td>
                    </tr>
                  )}
                  {groups.map((g) => {
                    // The entry's store not suiting this item: said once, on the item's line.
                    const first = byId.get(g.rows.find((r) => !r.storeId)?.itemId ?? '')
                    const groupWarn = first && storeId ? storeWarning(first, storeId) : null
                    return (
                    <Fragment key={g.key}>
                      <tr className="bg-secondary/40 border-border border-t">
                        <td colSpan={9} className="px-3 py-1.5">
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span className="text-foreground text-sm font-semibold">{g.title}</span>
                            <span className="text-muted-foreground font-mono text-[11px]">{g.code}</span>
                            <span className="text-muted-foreground text-[11px]">{g.category}</span>
                            {groupWarn && (
                              <span className="warn-text flex items-center gap-1 text-[11px]" data-store-warning>
                                <AlertTriangle size={11} /> {groupWarn} Change the store on a row, or keep it here.
                              </span>
                            )}
                            {!noRates && g.rows.length > 1 && (
                              <button type="button" className="text-primary ml-auto flex items-center gap-1 text-[11px] font-medium hover:underline" onClick={() => copyGroupRates(g.key)} data-grid-skip>
                                <Copy size={11} /> Copy rate to all colours
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                      {g.rows.map((row) => {
                        const it = byId.get(row.itemId)
                        if (!it) return null
                        const sid = storeOf(row, storeId)
                        const locked = lockedOf(row)
                        const counted = countedIn(it, sid)
                        const errs = errorsOf(row)
                        const warn = sid ? storeWarning(it, sid) : null
                        // In the entry's store, the item's line says it once; a row moved elsewhere says its own.
                        const ownWarn = row.storeId ? warn : null
                        const q = rowQty(row)
                        const value = q !== null && !Number.isNaN(q) ? q * (n(row.rate) || 0) : null
                        const isLast = it.lastRate != null && !blank(row.rate) && Math.abs(n(row.rate) - it.lastRate) < 0.005
                        const isStd = !isLast && it.lastRate == null && it.standardRate != null && !blank(row.rate) && Math.abs(n(row.rate) - it.standardRate) < 0.005
                        const rollsOpen = openRolls.has(row.itemId)
                        const label = `${it.code}${it.colour ? ` ${it.colour}` : ''}${it.size ? ` ${it.size}` : ''}`
                        return (
                          <Fragment key={row.itemId}>
                            <tr className={cn('border-border/50 border-t', errs.length && 'bg-red-500/5')} data-grid-row data-count-row={it.code}>
                              <td className={cn(cell, 'pl-3')}>
                                <span className="text-foreground font-mono text-xs">{it.code}</span>
                              </td>
                              <td className={cell}>
                                {it.colour ? (
                                  <span className="flex items-center gap-1.5 text-xs">
                                    <ColourDot name={it.colour} /> {it.colour}
                                  </span>
                                ) : (
                                  <span className="text-muted-foreground text-xs">—</span>
                                )}
                              </td>
                              <td className={cn(cell, 'text-xs')}>{it.size ?? <span className="text-muted-foreground">—</span>}</td>
                              <td className={cell}>
                                <SmartSelect
                                  className={cn('form-input h-8 w-full py-1 text-xs', warn && 'border-amber-500/60')}
                                  value={row.storeId || storeId}
                                  aria-label={`${label} store`}
                                  title={warn ?? undefined}
                                  onChange={(e) => setRow(row.itemId, { storeId: e.target.value === storeId ? '' : e.target.value })}
                                >
                                  {sheet.stores.map((s) => (
                                    <option key={s.id} value={s.id}>
                                      {s.name}
                                    </option>
                                  ))}
                                </SmartSelect>
                              </td>
                              <td className={cn(cell, 'text-right')}>
                                {locked ? (
                                  <span className="text-muted-foreground inline-flex items-center gap-1 text-[11px]" title={`Already counted in ${locked.store} on ${locked.number}`}>
                                    <Lock size={11} /> Counted
                                  </span>
                                ) : row.rolls.length ? (
                                  <button type="button" className="text-foreground text-sm font-medium tabular-nums hover:underline" onClick={() => setOpenRolls((s) => new Set(s).add(row.itemId))} data-grid-skip>
                                    {qtyText(q ?? 0)}
                                  </button>
                                ) : (
                                  <StepInput
                                    decimals={it.decimals !== 0}
                                    step={1}
                                    wheel={false}
                                    className={cn('form-input h-8 w-full py-1 text-right text-sm tabular-nums', errs.length && 'border-red-500/60')}
                                    value={row.qty}
                                    placeholder="—"
                                    aria-label={`${label} quantity counted`}
                                    onValueChange={(v) => setRow(row.itemId, { qty: v })}
                                    onPaste={(e) => pasteDown(e, row.itemId, 'qty')}
                                  />
                                )}
                              </td>
                              <td className={cn(cell, 'text-muted-foreground text-xs')}>{it.unit}</td>
                              {!noRates && (
                                <td className={cn(cell, 'text-right')}>
                                  <StepInput
                                    decimals
                                    step={0.01}
                                    wheel={false}
                                    className="form-input h-8 w-full py-1 text-right text-sm tabular-nums"
                                    value={row.rate}
                                    placeholder="No rate"
                                    aria-label={`${label} rate`}
                                    disabled={!!locked}
                                    onValueChange={(v) => setRow(row.itemId, { rate: v })}
                                    onPaste={(e) => pasteDown(e, row.itemId, 'rate')}
                                  />
                                  {(isLast || isStd) && <span className="text-muted-foreground block text-[10px] leading-tight">{isLast ? 'last bought' : 'standard rate'}</span>}
                                </td>
                              )}
                              {!noRates && <td className={cn(cell, 'text-right text-xs tabular-nums')}>{value === null ? <span className="text-muted-foreground">—</span> : money(value)}</td>}
                              <td className={cn(cell, 'pr-3')} data-grid-skip>
                                <span className="flex items-center justify-end gap-0.5">
                                  {it.fabric && !locked && (
                                    <button
                                      type="button"
                                      className={cn('btn-ghost h-7 px-1.5 text-[11px]', row.rolls.length && 'text-primary')}
                                      title="Its rolls: lot, roll number and metres, each roll its own sticker"
                                      onClick={() => setOpenRolls((s) => (s.has(row.itemId) ? new Set([...s].filter((x) => x !== row.itemId)) : new Set(s).add(row.itemId)))}
                                    >
                                      Rolls{row.rolls.length ? ` ${row.rolls.length}` : ''}
                                    </button>
                                  )}
                                  {!noRates && it.size && (
                                    <button type="button" className="btn-ghost p-1.5" title={`Copy this rate to all colours in ${it.size}`} aria-label={`Copy ${label} rate to all colours in ${it.size}`} onClick={() => copyRate(row)}>
                                      <Copy size={13} />
                                    </button>
                                  )}
                                  <button type="button" className="btn-ghost text-muted-foreground p-1.5" title="Take it off the sheet" aria-label={`Take ${label} off the sheet`} onClick={() => removeRow(row.itemId)}>
                                    <Trash2 size={13} />
                                  </button>
                                </span>
                              </td>
                            </tr>
                            {(counted || ownWarn || errs.length > 0) && (
                              <tr className="border-0">
                                <td colSpan={9} className="px-3 pb-2 pt-0">
                                  <div className="space-y-1 text-[11px]">
                                    {counted && (
                                      <div className="flex flex-wrap items-center gap-2" data-count-locked>
                                        <span className="text-muted-foreground flex items-center gap-1">
                                          <Lock size={11} /> Already counted in {counted.store} on {counted.number}.
                                        </span>
                                        <label className="text-foreground flex items-center gap-1.5 font-medium">
                                          <input type="checkbox" className="h-3.5 w-3.5" checked={row.adding} onChange={(e) => setRow(row.itemId, { adding: e.target.checked, ...(e.target.checked ? {} : { addMore: '', qty: '', rolls: [] }) })} />
                                          Add more to it
                                        </label>
                                        {row.adding && (
                                          <input
                                            className="form-input h-7 max-w-md flex-1 py-0.5 text-xs"
                                            value={row.addMore}
                                            placeholder="Why: e.g. more rolls found after the first count"
                                            aria-label={`${label}: why more is added`}
                                            onChange={(e) => setRow(row.itemId, { addMore: e.target.value })}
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
                            {it.fabric && rollsOpen && !locked && (
                              <tr className="border-0">
                                <td colSpan={9} className="px-3 pb-3 pt-0">
                                  <div className="bg-secondary/30 border-border rounded-lg border p-2.5" data-rolls={it.code}>
                                    <p className="text-muted-foreground mb-2 text-[11px]">
                                      {it.code}: one line per roll. Each roll gets its own sticker; paste a column of metres to add many at once.
                                    </p>
                                    <div className="space-y-1.5">
                                      {row.rolls.map((r, i) => (
                                        <div key={r.key} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_8rem_2rem] items-center gap-2">
                                          <input
                                            className="form-input h-8 py-1 text-xs"
                                            value={r.lot}
                                            placeholder="Lot"
                                            aria-label={`${it.code} roll ${i + 1} lot`}
                                            onChange={(e) => setRow(row.itemId, { rolls: row.rolls.map((x) => (x.key === r.key ? { ...x, lot: e.target.value } : x)) })}
                                          />
                                          <input
                                            className="form-input h-8 py-1 text-xs"
                                            value={r.roll}
                                            placeholder="Roll no."
                                            aria-label={`${it.code} roll ${i + 1} number`}
                                            onChange={(e) => setRow(row.itemId, { rolls: row.rolls.map((x) => (x.key === r.key ? { ...x, roll: e.target.value } : x)) })}
                                          />
                                          <StepInput
                                            decimals
                                            step={1}
                                            wheel={false}
                                            className="form-input h-8 py-1 text-right text-xs tabular-nums"
                                            value={r.metres}
                                            placeholder={it.unit || 'mtr'}
                                            aria-label={`${it.code} roll ${i + 1} ${it.unit || 'metres'}`}
                                            onValueChange={(v) => setRow(row.itemId, { rolls: row.rolls.map((x) => (x.key === r.key ? { ...x, metres: v } : x)) })}
                                            onPaste={(e) => {
                                              const text = e.clipboardData.getData('text')
                                              if (!/[\r\n]/.test(text)) return
                                              e.preventDefault()
                                              const values = text.replace(/\r/g, '').split('\n').map((v) => v.split('\t')[0].trim().replace(/,/g, '')).filter(Boolean)
                                              const rest = row.rolls.slice(i)
                                              const filled = values.map((v, k) => (rest[k] ? { ...rest[k], metres: v } : { key: rollKey(), lot: r.lot, roll: '', metres: v }))
                                              setRow(row.itemId, { qty: '', rolls: [...row.rolls.slice(0, i), ...filled, ...rest.slice(values.length)] })
                                            }}
                                          />
                                          <button type="button" className="btn-ghost text-muted-foreground p-1" aria-label={`Remove roll ${i + 1}`} onClick={() => setRow(row.itemId, { rolls: row.rolls.filter((x) => x.key !== r.key) })}>
                                            <X size={13} />
                                          </button>
                                        </div>
                                      ))}
                                    </div>
                                    <button
                                      type="button"
                                      className="text-primary mt-2 flex items-center gap-1 text-xs font-medium hover:underline"
                                      onClick={() => setRow(row.itemId, { qty: '', rolls: [...row.rolls, { key: rollKey(), lot: row.rolls[row.rolls.length - 1]?.lot ?? '', roll: '', metres: '' }] })}
                                    >
                                      <Plus size={12} /> Add a roll
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        )
                      })}
                    </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Section>
    </div>
  )
}
