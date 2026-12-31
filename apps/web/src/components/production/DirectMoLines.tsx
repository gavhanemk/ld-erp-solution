'use client'

import { Fragment, useEffect, useMemo, useState } from 'react'
import { AlertCircle, Loader2, PackagePlus, Plus, Power, Trash2 } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { MasterFormDialog } from '@/components/masters/MasterFormDialog'
import { finishedItemFormFields } from '@/components/masters/itemFormFields'
import { styleFormFields } from '@/components/masters/styleFormFields'
import { ColourPicker } from '@/components/sales/ColourPicker'
import { ColourSizeGrid } from '@/components/sales/ColourSizeGrid'
import { SizeQtyGrid } from '@/components/sales/SizeQtyGrid'
import { BomLinks, OrderBomWindow, type OrderBomAsk } from '@/components/masters/OrderBomWindow'
import { formatDate } from '@/lib/utils'

/** Where the item form's rate came from: the approved BOM's cost per piece. */
interface RateFrom {
  style: string
  version: string
  color: string | null
  costPerPiece: number
  approvedAt: string | null
}

/** The note under Standard Rate: which BOM it is, or why there is none. */
function rateNote(code: string, rateFrom: RateFrom | null, bom: { version: string; color: string | null } | null) {
  const which = (v: string, _c: string | null) => `${code} BOM v${v}`
  if (rateFrom) {
    return `From ${which(rateFrom.version, rateFrom.color)}${rateFrom.approvedAt ? `, approved ${formatDate(rateFrom.approvedAt)}` : ''}: its cost per piece, ₹${rateFrom.costPerPiece.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  }
  if (bom) return `${which(bom.version, bom.color)} has no cost per piece yet: cost it on the BOM, or type the rate`
  return `${code} has no approved BOM yet: type the rate, or leave it for later`
}

/** A style a direct order can make: switched on, out of sampling. */
export interface DirectStyle {
  id: string
  code: string
  name: string
  brandType: string
  /** The brand it is made under, by the brand itself: one of ours, or a customer's. */
  brandId?: string | null
  brand?: { name: string; type: string } | null
  colors: string[]
}

/** One style as a line needs it: its size run, and by colour the finished item and BOM. */
export interface StyleInfo {
  style: { id: string; code: string; name: string; brandType: string }
  sizes: Array<{ id: string; code: string }>
  colours: Array<{
    color: string
    item: { id: string; code: string; name: string } | null
    bom: { id: string; version: string; color: string | null } | null
    /** A BOM for the colour still waiting for approval. */
    draft?: { id: string; version: string; color: string | null } | null
    /** With no item in use: the colour's item switched off in Items & Products, and who switched it off, when known. */
    offItem?: { id: string; code: string; name: string; off: { by: string | null; at: string } | null } | null
  }>
}

/** A direct order's line as the form holds it: one style in one colour. */
export interface DirectLine {
  key: string
  styleId: string
  color: string
  sizes: Record<string, string>
  qty: string
  /** The colours of one style picked together are one row on the form: its key. */
  group?: string
}

let seq = 0
export const newDirectLine = (styleId = '', color = ''): DirectLine => ({ key: `d${++seq}`, styleId, color, sizes: {}, qty: '' })

const pcs = (n: number) => n.toLocaleString('en-IN')
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const rowKeyOf = (l: DirectLine) => l.group ?? l.key

/** A saved order's lines as rows: the colours of a style, one after another, are one row. */
export function groupDirectLines(lines: DirectLine[]): DirectLine[] {
  const out: DirectLine[] = []
  for (const l of lines) {
    const prev = out[out.length - 1]
    if (prev && l.styleId && prev.styleId === l.styleId && l.color && prev.color) {
      prev.group = prev.group ?? prev.key
      out.push({ ...l, group: prev.group })
    } else out.push({ ...l })
  }
  return out
}

/** The pieces a line makes: by size where the style has a size run, else its total. */
export function directTotal(l: DirectLine, info: StyleInfo | undefined) {
  if (info?.sizes.length) return info.sizes.reduce((t, s) => t + (Number(l.sizes[s.id]) || 0), 0)
  return Number(l.qty) || 0
}

/** Why a line cannot be saved as it is, or null. */
export function directProblem(l: DirectLine, info: StyleInfo | undefined, code: string) {
  if (!l.styleId) return 'Pick the style of each line.'
  if (!info) return null
  const colours = info.colours.filter((c) => c.color)
  if (colours.length && !l.color) return `${code}: pick the colours to make.`
  const c = info.colours.find((x) => same(x.color, l.color))
  if (c && !c.item && c.offItem && directTotal(l, info) > 0) return `${code}${l.color ? ` ${l.color}` : ''}: its item ${c.offItem.code} is switched off. Switch it on, on the line.`
  if (c && !c.item && directTotal(l, info) > 0) return `${code}${l.color ? ` ${l.color}` : ''} has no finished item yet: add it with Add item on the line.`
  return null
}

const TH = 'border-border text-muted-foreground border-b px-2 py-1.5 text-[10px] font-semibold uppercase tracking-wider'

/**
 * The lines of a direct manufacturing order, as the sales order and quotation
 * hold theirs (15 Dec 2026, the owner): a row per style, its colours picked in
 * the Colours box (one, several or all), and under the row the colours by
 * size — each colour's pieces size by size, beside the finished item its
 * pieces are booked in as and the BOM it is made to. The sizes shown are
 * chosen in "Sizes". A colour with no finished item yet is added with Add
 * item: the Items & Products form itself, over this one, started like the
 * style's other colours. A style not in the master yet is added from the Style
 * box, on the Styles form.
 */
export function DirectMoLines({
  styles,
  lines,
  infos,
  onChange,
  onInfo,
  onStyles,
  disabled,
}: {
  styles: DirectStyle[]
  lines: DirectLine[]
  /** Each style's detail, by id, as fetched. */
  infos: Record<string, StyleInfo>
  onChange: (lines: DirectLine[]) => void
  onInfo: (styleId: string, info: StyleInfo) => void
  /** The styles read again, after one is added here. */
  onStyles?: (styles: DirectStyle[]) => void
  disabled?: boolean
}) {
  // A colour's finished item being added on the Items & Products form, and what it starts at.
  /**
   * The Items & Products form over the order, for a colour with no item: a new
   * item started like the style's other colours, or (record) the style's own
   * item, opened with the colour ticked to be added to it as a variant.
   */
  const [adding, setAdding] = useState<{ styleId: string; colour: string; values?: Record<string, unknown>; note?: string; record?: Record<string, unknown> | null } | null>(null)
  const [switching, setSwitching] = useState<string | null>(null)
  const mayEditItem = can('masters.items', 'edit')
  const [opening, setOpening] = useState<string | null>(null)
  // A style being added from a row's Style box: the row, and what was typed.
  const [newStyle, setNewStyle] = useState<{ rowKey: string; typed: string } | null>(null)
  // A colour's BOM opened over the order: made, changed or approved here.
  const [bomAsk, setBomAsk] = useState<OrderBomAsk | null>(null)
  const [error, setError] = useState<string | null>(null)
  const mayAddItem = can('masters.items', 'create')

  // Each style picked: its sizes, colours, items and BOMs, once.
  useEffect(() => {
    const missing = [...new Set(lines.map((l) => l.styleId).filter((id) => id && !infos[id]))]
    for (const id of missing) {
      api
        .get<{ data: StyleInfo }>(`/production/direct/styles/${id}`)
        .then((r) => onInfo(id, r.data))
        .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the style.'))
    }
  }, [lines, infos, onInfo])

  // The rows: a style's colours together, in the order they were added.
  const rows: Array<{ key: string; lines: DirectLine[] }> = []
  for (const l of lines) {
    const k = rowKeyOf(l)
    const r = rows.find((x) => x.key === k)
    if (r) r.lines.push(l)
    else rows.push({ key: k, lines: [l] })
  }

  const setOne = (key: string, patch: Partial<DirectLine>) => onChange(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)))
  /** Puts `next` where a row's lines were. */
  const replaceRow = (rowKey: string, next: DirectLine[], list = lines) => {
    const at = list.findIndex((l) => rowKeyOf(l) === rowKey)
    const before = list.slice(0, Math.max(0, at)).filter((l) => rowKeyOf(l) !== rowKey)
    const after = list.slice(Math.max(0, at)).filter((l) => rowKeyOf(l) !== rowKey)
    onChange([...before, ...next, ...after])
  }
  /** A style picked on a row: one line again, in its only colour when it has one. */
  const pickStyle = (rowKey: string, styleId: string, list = styles) => {
    const st = list.find((x) => x.id === styleId)
    replaceRow(rowKey, [{ ...newDirectLine(styleId, st?.colors.length === 1 ? st.colors[0] : ''), key: rowKey }])
  }
  /** The colours ticked on a row: a line each, a colour kept keeping its pieces; none, one line of no colour. */
  const pickColours = (rowKey: string, row: DirectLine[], colours: string[]) => {
    const st = styles.find((x) => x.id === row[0].styleId)
    if (!st) return
    const want = st.colors.filter((c) => colours.some((x) => same(x, c)))
    if (!want.length) {
      replaceRow(rowKey, [{ ...newDirectLine(st.id, ''), key: rowKey }])
      return
    }
    replaceRow(
      rowKey,
      want.map((c, n) => {
        const kept = row.find((l) => l.color && same(l.color, c))
        if (kept) return { ...kept, group: rowKey }
        // The row's line while it had no colour becomes the first colour.
        if (n === 0 && !row.some((l) => l.color)) return { ...row[0], color: c, group: rowKey }
        return { ...newDirectLine(st.id, c), group: rowKey }
      }),
    )
  }
  const removeRow = (rowKey: string) => {
    const left = lines.filter((l) => rowKeyOf(l) !== rowKey)
    onChange(left.length ? left : [newDirectLine()])
  }

  /**
   * An item opened to take this colour as a variant: the colour ticked, and
   * Active ticked (an item switched off is being put back to use for this
   * order; untick it to leave it off), ready to save.
   */
  const withColour = (row: Record<string, unknown>, colour: string) => ({ ...row, isActive: true, ...(colour ? { variantColours: [colour] } : {}) })
  /**
   * Add item (16 Dec 2026, the owner: use the item already made). The style's
   * own item, when it has one (its colours are variants), opens with the
   * colour ticked, to add it there; else a new item, started like the style's
   * other colours with only this colour ticked — and "Use …" on it switches to
   * an item the style already has.
   */
  const addItem = async (l: DirectLine) => {
    setOpening(l.key)
    setError(null)
    try {
      if (mayEditItem && l.color) {
        const c = await api.get<{ data: { items: Array<{ id: string; parentItemId: string | null; isActive?: boolean }> } }>(
          `/masters/styles/colours?styleId=${encodeURIComponent(l.styleId)}`,
          { fresh: true },
        )
        const parents = [...new Set(c.data.items.filter((i) => i.parentItemId).map((i) => i.parentItemId as string))]
        if (parents.length === 1) {
          const item = await api.get<{ data: Record<string, unknown> }>(`/masters/items/${encodeURIComponent(parents[0])}`, { fresh: true })
          setAdding({ styleId: l.styleId, colour: l.color, record: withColour(item.data, l.color) })
          return
        }
      }
      const qs = new URLSearchParams({ styleId: l.styleId, colour: l.color })
      const r = await api.get<{ data: { values: Record<string, unknown>; rateFrom: RateFrom | null; bom: { version: string; color: string | null } | null } }>(
        `/production/direct/item-template?${qs}`
      )
      const code = styles.find((x) => x.id === l.styleId)?.code ?? 'The style'
      setAdding({
        styleId: l.styleId,
        colour: l.color,
        values: { ...r.data.values, ...(l.color ? { variantColours: [l.color] } : {}) },
        note: rateNote(code, r.data.rateFrom, r.data.bom),
      })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not open the item form.')
    } finally {
      setOpening(null)
    }
  }
  // Saved: the style's colours read again, so the line shows its new item.
  const added = async () => {
    const styleId = adding?.styleId
    setAdding(null)
    if (!styleId) return
    try {
      const r = await api.get<{ data: StyleInfo }>(`/production/direct/styles/${styleId}`)
      onInfo(styleId, r.data)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the style again.')
    }
  }
  /** A colour's item switched off in Items & Products, switched back on from the order. */
  const switchOn = async (styleId: string, item: { id: string; code: string }) => {
    setSwitching(item.id)
    setError(null)
    try {
      await api.patch(`/masters/items/${encodeURIComponent(item.id)}`, { isActive: true })
      const r = await api.get<{ data: StyleInfo }>(`/production/direct/styles/${styleId}`)
      onInfo(styleId, r.data)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Could not switch ${item.code} on.`)
    } finally {
      setSwitching(null)
    }
  }
  // The item form's fields, kept the same while it is open so what is typed is not reset: a finished garment's
  // (Finished Goods categories only, the Style always on it).
  const itemFields = useMemo(() => finishedItemFormFields.map((f) => (f.name === 'standardRate' && adding?.note ? { ...f, help: adding.note } : f)), [adding?.note])
  // A BOM made, changed or approved over the order: its style read again, so each colour shows its BOM now.
  const bomChanged = (styleId: string) => {
    api
      .get<{ data: StyleInfo }>(`/production/direct/styles/${styleId}`)
      .then((r) => onInfo(styleId, r.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the style again.'))
  }
  // A style added from a row: the list read again, and the style picked on that row.
  const styleAdded = async (row: { id: string; code: string }) => {
    const rowKey = newStyle?.rowKey
    setNewStyle(null)
    try {
      const res = await api.get<{ data: DirectStyle[] }>('/production/direct/styles')
      onStyles?.(res.data)
      if (!rowKey) return
      if (res.data.some((x) => x.id === row.id)) pickStyle(rowKey, row.id, res.data)
      else setError(`${row.code} is saved, but it is still in sampling or switched off, so nothing can be made in it yet.`)
    } catch {
      setError('The style was saved, but the list could not be read again. Close and reopen the order.')
    }
  }

  /** A colour's finished item and BOM, or what is missing and how to add it. */
  const itemCell = (l: DirectLine, info: StyleInfo | undefined) => {
    if (!info) return <Loader2 size={13} className="text-muted-foreground animate-spin" />
    const c = info.colours.find((x) => same(x.color, l.color))
    return (
      <div className="flex min-h-9 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        {c?.item ? (
          <span className="text-primary shrink-0 font-mono" title={`${c.item.code} — ${c.item.name}`}>
            {c.item.code}
          </span>
        ) : c?.offItem ? (
          // Its item is there but switched off: it still holds the colour, so it is switched on, not made again.
          <>
            <span
              className="warn-text"
              title={c.offItem.off ? `Switched off${c.offItem.off.by ? ` by ${c.offItem.off.by}` : ''} on ${formatDate(c.offItem.off.at)}` : 'Switched off in Items & Products'}
            >
              <span className="font-mono">{c.offItem.code}</span> is switched off
              {c.offItem.off ? ` (${c.offItem.off.by ? `${c.offItem.off.by}, ` : ''}${formatDate(c.offItem.off.at)})` : ''}
            </span>
            {mayEditItem ? (
              <button
                type="button"
                className="btn-secondary h-7 px-2 text-xs"
                disabled={disabled || switching === c.offItem.id}
                title={`Switch ${c.offItem.code} on in Items & Products, to make this colour`}
                onClick={() => void switchOn(l.styleId, c.offItem!)}
              >
                {switching === c.offItem.id ? <Loader2 size={12} className="animate-spin" /> : <Power size={12} />} Switch on
              </button>
            ) : (
              <span className="text-muted-foreground">Ask someone who can edit items to switch it on</span>
            )}
          </>
        ) : (
          <>
            <span className="warn-text">No finished item{l.color ? ' for this colour' : ''} yet</span>
            <button
              type="button"
              className="btn-secondary h-7 px-2 text-xs"
              disabled={disabled || opening === l.key || !mayAddItem}
              title={mayAddItem ? 'Add it on the Items & Products form, started like the style’s other colours' : 'Adding items needs the Items “Add” permission: ask for it to be added in Masters → Items & Products'}
              onClick={() => void addItem(l)}
            >
              {opening === l.key ? <Loader2 size={12} className="animate-spin" /> : <PackagePlus size={12} />} Add item
            </button>
          </>
        )}
        {c && <BomLinks bom={c.bom} draft={c.draft} styleId={l.styleId} colour={l.color || null} onAsk={setBomAsk} />}
      </div>
    )
  }

  /** The row's state in a few words, for a style in colours: what each colour still needs. */
  const rowSummary = (row: DirectLine[], info: StyleInfo | undefined) => {
    if (!info) return <Loader2 size={13} className="text-muted-foreground animate-spin" />
    const picked = row.filter((l) => l.color)
    if (!picked.length) return <span className="text-muted-foreground text-xs">Pick the colours</span>
    const of = (l: DirectLine) => info.colours.find((x) => same(x.color, l.color))
    const noItem = picked.filter((l) => !of(l)?.item).length
    const noBom = picked.filter((l) => !of(l)?.bom).length
    if (!noItem && !noBom) return <span className="text-primary text-xs">Every colour has its item and BOM</span>
    return (
      <span className="warn-text text-xs">
        {[noItem && `${noItem} without a finished item`, noBom && `${noBom} without an approved BOM`].filter(Boolean).join(' · ')} — see below
      </span>
    )
  }

  // The style picker: one group per brand, by name; a style with none last.
  const styleGroups = (() => {
    const groups = new Map<string, DirectStyle[]>()
    for (const x of styles) {
      const label = x.brand?.name ?? 'No brand'
      groups.set(label, [...(groups.get(label) ?? []), x])
    }
    return [...groups.entries()].sort(([a], [b]) => (a === 'No brand' ? 1 : b === 'No brand' ? -1 : a.localeCompare(b)))
  })()

  return (
    <div className="space-y-3">
      {error && (
        <p className="text-destructive flex items-start gap-1.5 text-xs">
          <AlertCircle size={13} className="mt-px shrink-0" />
          {error}
        </p>
      )}
      <div className="border-border overflow-x-auto rounded-lg border">
        <table className="w-full min-w-[900px] table-fixed border-collapse text-sm">
          <thead>
            <tr className="bg-secondary">
              {[
                ['', 'w-12'],
                ['Style', 'w-72'],
                ['Colours', 'w-56'],
                ['Item & BOM', ''],
                ['Pieces', 'w-24 text-right'],
              ].map(([label, cls], i) => (
                <th key={i} className={`${cls} ${TH} ${cls.includes('right') ? '' : 'text-left'}`}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody data-grid>
            {rows.map((r, i) => {
              const first = r.lines[0]
              const st = styles.find((x) => x.id === first.styleId)
              const info = first.styleId ? infos[first.styleId] : undefined
              const code = st?.code ?? info?.style.code ?? 'This style'
              const coloured = !!st && st.colors.length > 0
              const picked = r.lines.filter((l) => l.color)
              const total = r.lines.reduce((t, l) => t + directTotal(l, info), 0)
              const run = info?.sizes.length ? info.sizes.map((s) => ({ id: s.id, code: s.code, label: s.code })) : null
              const zebra = i % 2 ? 'zebra-row' : 'bg-card'
              return (
                // Keyed by its row, so ticking a colour that comes first does not redraw the row (and close its colour list).
                <Fragment key={r.key}>
                  <tr data-grid-row className={`${zebra} [&>td]:px-2 [&>td]:py-1.5 [&>td]:align-top`}>
                    <td>
                      <button
                        type="button"
                        className="btn-ghost text-muted-foreground hover:text-destructive p-1"
                        onClick={() => removeRow(r.key)}
                        disabled={disabled || (rows.length === 1 && !first.styleId)}
                        aria-label={`Remove row ${i + 1}`}
                        aria-keyshortcuts="Alt+Delete"
                        title="Remove this style"
                        data-grid-remove
                      >
                        <Trash2 size={13} />
                      </button>
                    </td>
                    <td>
                      <SmartSelect
                        className="form-input h-9 px-2 text-sm"
                        value={first.styleId}
                        disabled={disabled}
                        aria-label={`Row ${i + 1} style`}
                        onChange={(e) => pickStyle(r.key, e.target.value)}
                        onCreate={can('masters.styles', 'create') ? (typed) => setNewStyle({ rowKey: r.key, typed }) : undefined}
                        createNoun="style"
                      >
                        <option value="">Pick the style…</option>
                        {styleGroups.map(([label, list]) => (
                          <optgroup key={label} label={label}>
                            {list.map((x) => (
                              <option key={x.id} value={x.id} data-sub={x.name}>
                                {x.code}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                      </SmartSelect>
                    </td>
                    <td>
                      {coloured ? (
                        <ColourPicker
                          className="form-input h-9 px-2 text-sm"
                          label={`Row ${i + 1} colours`}
                          choices={st.colors.map((c) => {
                            const x = info?.colours.find((y) => same(y.color, c))
                            return { id: c, colour: c, code: x ? (x.item ? x.item.code : x.offItem ? `${x.offItem.code} off` : 'no item') : '' }
                          })}
                          picked={st.colors.filter((c) => picked.some((l) => same(l.color, c)))}
                          onChange={(ids) => pickColours(r.key, r.lines, ids)}
                        />
                      ) : (
                        <span className="text-muted-foreground flex h-9 items-center text-xs">{first.styleId ? 'No colours' : '—'}</span>
                      )}
                    </td>
                    <td>
                      {!first.styleId ? (
                        <span className="text-muted-foreground flex h-9 items-center text-xs">Pick the style</span>
                      ) : coloured ? (
                        <div className="flex min-h-9 items-center">{rowSummary(r.lines, info)}</div>
                      ) : (
                        itemCell(first, info)
                      )}
                    </td>
                    <td className="text-right">
                      <span className={`flex h-9 items-center justify-end text-sm font-semibold tabular-nums ${first.styleId && total <= 0 ? 'warn-text' : 'text-foreground'}`}>
                        {first.styleId ? pcs(total) : '—'}
                      </span>
                    </td>
                  </tr>
                  {/* Under the row, its pieces: the colours by size, or one line's sizes. */}
                  {info && (
                    <tr data-grid-row="sizes" className={zebra}>
                      <td />
                      <td colSpan={4} className="px-2 pb-2.5 pt-0">
                        <div className="border-border bg-secondary/40 flex flex-wrap items-end gap-x-4 gap-y-2 rounded-lg border px-3 py-2">
                          {coloured ? (
                            <div className="min-w-0 basis-full">
                              <ColourSizeGrid
                                name={`Row ${i + 1}`}
                                money={false}
                                run={run}
                                disabled={disabled}
                                empty="Pick the colours to make in the Colours box above: one, several, or Select all."
                                rows={picked.map((l) => ({
                                  key: l.key,
                                  colour: l.color,
                                  code: info.colours.find((x) => same(x.color, l.color))?.item?.code ?? '',
                                  sizes: l.sizes,
                                  qty: l.qty,
                                  pieces: directTotal(l, info),
                                  rate: '',
                                  amount: 0,
                                }))}
                                onSize={(key, sizeId, v) => onChange(lines.map((l) => (l.key === key ? { ...l, sizes: { ...l.sizes, [sizeId]: v } } : l)))}
                                onQty={(key, v) => setOne(key, { qty: v })}
                                extra={{ head: 'Item & BOM', cell: (key) => itemCell(r.lines.find((l) => l.key === key)!, info) }}
                                onRemove={(key) =>
                                  pickColours(
                                    r.key,
                                    r.lines,
                                    r.lines.filter((l) => l.color && l.key !== key).map((l) => l.color),
                                  )
                                }
                              />
                            </div>
                          ) : run ? (
                            <>
                              <SizeQtyGrid pick sizes={run} values={first.sizes} name={`Row ${i + 1}`} disabled={disabled} onChange={(sizeId, v) => setOne(first.key, { sizes: { ...first.sizes, [sizeId]: v } })} />
                              <span className={`ml-auto self-center text-xs font-semibold tabular-nums ${total <= 0 ? 'warn-text' : 'text-foreground'}`}>
                                {total > 0 ? `= ${pcs(total)} pcs` : 'Type the pieces under each size'}
                              </span>
                            </>
                          ) : (
                            <label className="block">
                              <span className="text-muted-foreground mb-1 block text-xs font-medium">Pieces</span>
                              <StepInput
                                className="form-input h-9 w-28 px-2 text-right text-sm tabular-nums"
                                value={first.qty}
                                placeholder="0"
                                disabled={disabled}
                                aria-label={`${code}, pieces to make`}
                                onValueChange={(v) => setOne(first.key, { qty: v })}
                              />
                            </label>
                          )}
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
      <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => onChange([...lines, newDirectLine()])} disabled={disabled} data-grid-add aria-keyshortcuts="Alt+A" title="Add a style (Alt+A)">
        <Plus size={13} /> Add a style
      </button>
      {adding && (
        <MasterFormDialog
          open
          stacked
          wide
          columns={4}
          title="Item"
          resource="items"
          // Standard Rate says which BOM its figure is from.
          fields={itemFields}
          record={(adding.record as ({ id: string } & Record<string, unknown>) | null | undefined) ?? null}
          initialValues={adding.record ? undefined : adding.values}
          // "Use SHI-002" on a new item: that item instead, opened with this colour ticked to add to it.
          onOpenExisting={mayEditItem ? (row) => setAdding((a) => a && { ...a, record: withColour(row, a.colour) }) : undefined}
          onClose={() => setAdding(null)}
          onSaved={() => void added()}
        />
      )}
      <OrderBomWindow ask={bomAsk} onClose={() => setBomAsk(null)} onChanged={() => bomAsk && bomChanged(bomAsk.styleId)} />
      {/* The full style form, the same as Masters → Styles, over this order.
        Saved, the style is picked on the row that asked for it. */}
      <MasterFormDialog<{ id: string; code: string }>
        open={newStyle !== null}
        onClose={() => setNewStyle(null)}
        onSaved={() => {}}
        onCreated={(row) => void styleAdded(row)}
        resource="styles"
        fields={styleFormFields}
        initialValues={{
          // The code is made by the system, so what was searched for becomes the name — unless it was a code.
          ...(newStyle?.typed && !/^[A-Za-z0-9]+(-[A-Za-z0-9]+)+$/.test(newStyle.typed.trim()) ? { name: newStyle.typed.trim() } : {}),
          isActive: true,
        }}
        title="Style"
        columns={4}
        wide
        stacked
      />
    </div>
  )
}
