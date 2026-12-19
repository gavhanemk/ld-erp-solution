'use client'

import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { ChevronDown, ChevronRight, ChevronUp, Combine, Loader2, Printer } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { itemShade, type ShadeFields } from '@/lib/items'
import { ScrollableTable } from '@/components/tables/ScrollableTable'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { PACK_TYPES, STATUS, openPrintTab, packCount, packLabel, printLabels, qtyText } from './packageTypes'

/** One item in one store, with how many packages of it there are. */
export interface PackageGroup extends ShadeFields {
  key: string
  itemId: string
  itemCode: string
  item: string
  category: string
  unit: string
  warehouseId: string
  store: string
  ownerCustomerId: string | null
  owner: string | null
  packages: number
  qty: number
  packTypes: string[]
  lots: string[]
  racks: string[]
  lastAt: string
  /** Its stock in that store without a sticker. */
  loose?: number
  /** Its stickers printed, then changed: to print again. */
  changed?: number
  /** A requisition still waiting on this item (same owner), with what it's asked, got and is still owed. */
  demand: Array<{ mr: string; mo: string | null; department: string; requestedQty: number; issuedQty: number; pendingQty: number }>
}

interface PackageRow {
  id: string
  code: string
  status: string
  packType: string
  qty: number
  initialQty: number
  unit: string
  lotNo: string | null
  rack: string | null
  createdAt: string
}

const day = (d: string) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' })

/**
 * Packages one line per item: "Horn Button — Store — 50 boxes — 2,500 pcs".
 * Opening a line shows its packages, to print or open one by one. Fifty
 * near-identical rows for one button told nobody anything at a glance.
 */
export function PackageGroups({
  groups,
  filters,
  emptyText,
  changedIds,
  onChanged,
}: {
  groups: PackageGroup[]
  /** The list's own filters, applied to the packages shown under each item too. */
  filters: { q: string; status: string }
  emptyText: string
  /** Stickers printed, then changed: marked "Reprint". */
  changedIds?: Set<string>
  /** Stickers were put together: what happened, for the page to say and reload. */
  onChanged?: (message: string, ids: string[]) => void
}) {
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [rows, setRows] = useState<Record<string, PackageRow[]>>({})
  const [loadingKey, setLoadingKey] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  // Putting the picked stickers together: asked first, with what they become.
  const [merging, setMerging] = useState<{ type: string } | null>(null)
  const [busy, setBusy] = useState(false)
  // Each item's line, to bring it back into view when it is opened or closed.
  const lineRefs = useRef(new Map<string, HTMLTableRowElement>())
  // The same item's card on a phone, where the table is not shown.
  const cardRefs = useRef(new Map<string, HTMLLIElement>())
  const shown = (el: HTMLElement | undefined) => (el && el.offsetParent !== null ? el : undefined)
  const showLine = (key: string) =>
    requestAnimationFrame(() => (shown(lineRefs.current.get(key)) ?? shown(cardRefs.current.get(key)))?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }))

  /*
   * The open item's box reaches down to the bottom of the screen: as many
   * packages as fit, rather than eight and a strip of empty page below.
   * Worked out when it opens and when the window changes size — not as the
   * page scrolls, or the box would keep growing ahead of whatever is under it.
   */
  const boxRef = useRef<HTMLDivElement | null>(null)
  const [boxMax, setBoxMax] = useState(352)
  const openKey = [...open][0] ?? null
  const loaded = openKey ? Boolean(rows[openKey]) : false
  useLayoutEffect(() => {
    if (!openKey) return
    const fit = () => {
      const el = boxRef.current
      if (!el) return
      setBoxMax(Math.max(240, Math.floor(window.innerHeight - el.getBoundingClientRect().top - 20)))
    }
    // A line opened low on the screen is lifted first, so its box has room — the table's
    // row on a desk, the item's card on a phone (whichever is shown).
    const line = shown(lineRefs.current.get(openKey)) ?? shown(cardRefs.current.get(openKey))
    if (line && line.getBoundingClientRect().top > window.innerHeight * 0.45) line.scrollIntoView({ block: 'start' })
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [openKey, loaded])

  const fetchRows = useCallback(
    async (g: PackageGroup) => {
      const qs = new URLSearchParams({
        itemId: g.itemId,
        warehouseId: g.warehouseId,
        owner: g.ownerCustomerId ?? 'OWNED',
        status: filters.status,
        limit: '500',
      })
      if (filters.q.trim()) qs.set('q', filters.q.trim())
      const res = await api.get<{ data: PackageRow[] }>(`/packages?${qs}`)
      setRows((r) => ({ ...r, [g.key]: res.data }))
      return res.data
    },
    [filters.q, filters.status],
  )

  // The list was reloaded (a filter, or stickers just made): what is open is
  // fetched again so it shows the same packages as the line above it.
  useEffect(() => {
    setRows({})
    setPicked(new Set())
    for (const g of groups) if (open.has(g.key)) void fetchRows(g).catch(() => {})
    // Only when the list itself changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups])

  // One item open at a time: opening another closes the last, so the list
  // never grows into several long ones.
  const toggle = async (g: PackageGroup) => {
    if (open.has(g.key)) {
      setOpen(new Set())
      showLine(g.key)
      return
    }
    setOpen(new Set([g.key]))
    if (rows[g.key]) return
    setLoadingKey(g.key)
    setError(null)
    try {
      await fetchRows(g)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the packages.')
    } finally {
      setLoadingKey(null)
    }
  }

  const printGroup = async (g: PackageGroup) => {
    const tab = openPrintTab()
    try {
      const list = rows[g.key] ?? (await fetchRows(g))
      printLabels(list.map((p) => p.id), tab)
    } catch {
      tab?.close()
      setError('Could not load the packages to print.')
    }
  }

  const pick = (ids: string[], on: boolean) =>
    setPicked((p) => {
      const n = new Set(p)
      for (const id of ids) {
        if (on) n.add(id)
        else n.delete(id)
      }
      return n
    })

  if (!groups.length) return <div className="p-10 text-center text-muted-foreground">{emptyText}</div>

  // The picked stickers as rows, for what putting them together makes.
  const pickedRows = Object.values(rows)
    .flat()
    .filter((p, i, all) => picked.has(p.id) && all.findIndex((x) => x.id === p.id) === i)
  const pickedQty = Math.round(pickedRows.reduce((t, p) => t + p.qty, 0) * 1000) / 1000
  const merge = async (andPrint: boolean) => {
    if (!merging) return
    const tab = andPrint ? openPrintTab() : null
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message: string; data: { id: string } }>('/packages/merge', { ids: [...picked], packType: merging.type })
      if (andPrint) printLabels([res.data.id], tab)
      setMerging(null)
      setPicked(new Set())
      onChanged?.(res.message, [res.data.id])
    } catch (err) {
      tab?.close()
      setError(err instanceof ApiError ? err.message : 'Could not put them together.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      {error && <p className="px-4 pt-3 text-sm text-red-400">{error}</p>}
      {picked.size > 0 && (
        <div className="flex flex-wrap items-center gap-3 border-b border-border bg-primary/5 px-4 py-2">
          <span className="text-sm font-medium text-foreground">
            {picked.size} {picked.size === 1 ? 'package' : 'packages'} selected
          </span>
          <button className="btn-primary h-9" onClick={() => printLabels([...picked])}>
            <Printer size={15} /> Print {picked.size === 1 ? 'its sticker' : `${picked.size} stickers`}
          </button>
          {picked.size > 1 && can('inventory', 'edit') && (
            <button
              className="btn-secondary h-9"
              onClick={() => setMerging({ type: pickedRows[0]?.packType ?? 'OTHER' })}
              title="Two rolls or boxes of the same item and lot made one: one new sticker for both"
            >
              <Combine size={15} /> Put together
            </button>
          )}
          <button className="btn-ghost h-9" onClick={() => setPicked(new Set())}>
            Clear
          </button>
        </div>
      )}
      {merging && picked.size > 1 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-border bg-amber-500/5 px-4 py-2 text-sm" role="dialog" aria-label="Put together">
          <span className="text-foreground">
            Put {picked.size} stickers together: <b>{qtyText(pickedQty)} {pickedRows[0]?.unit ?? ''}</b> on one new sticker, as one
          </span>
          <SmartSelect className="form-input h-8 w-32" value={merging.type} onChange={(e) => setMerging({ type: e.target.value })} aria-label="What the new package is">
            {PACK_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </SmartSelect>
          <span className="text-muted-foreground">The old stickers are retired; scanned, they name the new one. They must be the same item, store, lot and grade.</span>
          <span className="ml-auto flex gap-2">
            <button className="btn-ghost h-8" onClick={() => setMerging(null)} disabled={busy}>
              Cancel
            </button>
            <button className="btn-secondary h-8" onClick={() => void merge(true)} disabled={busy}>
              <Printer size={14} /> Put together &amp; print
            </button>
            <button className="btn-primary h-8" onClick={() => void merge(false)} disabled={busy}>
              {busy ? <Loader2 size={14} className="animate-spin" /> : <Combine size={14} />} Put together
            </button>
          </span>
        </div>
      )}
      {/* On a phone: one card per item and store; a tap opens its stickers under it, one card each. */}
      <ul className="divide-y divide-border md:hidden">
        {groups.map((g) => {
          const isOpen = open.has(g.key)
          const list = rows[g.key]
          const allPicked = Boolean(list?.length) && list!.every((p) => picked.has(p.id))
          return (
            <li
              key={g.key}
              ref={(el) => {
                if (el) cardRefs.current.set(g.key, el)
                else cardRefs.current.delete(g.key)
              }}
              className="scroll-mt-20"
            >
              <button type="button" className={`flex w-full items-start gap-3 px-4 py-3 text-left ${isOpen ? 'bg-primary/5' : ''}`} onClick={() => void toggle(g)} aria-expanded={isOpen}>
                <span className="mt-0.5 shrink-0 text-muted-foreground">{isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}</span>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium leading-snug text-foreground">{g.item}</span>
                  {itemShade(g) && <span className="block text-xs text-muted-foreground">{itemShade(g)}</span>}
                  <span className="block text-xs text-muted-foreground">
                    <span className="font-mono">{g.itemCode}</span>
                    {g.owner ? ` · Job Work In: ${g.owner}` : ''}
                  </span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {g.store}
                    {g.racks.length ? ` · Rack ${g.racks.join(', ')}` : ''} · last {day(g.lastAt)}
                  </span>
                  {((g.loose ?? 0) > 0.0005 || (g.changed ?? 0) > 0) && (
                    <span className="mt-1 flex flex-wrap gap-1">
                      {(g.loose ?? 0) > 0.0005 && <span className="badge-warning text-[10px]">+{qtyText(g.loose!)} pending</span>}
                      {(g.changed ?? 0) > 0 && <span className="badge-warning text-[10px]">{g.changed} to reprint</span>}
                    </span>
                  )}
                  {g.demand.slice(0, 2).map((d, i) => (
                    <span key={`${d.mr}-${i}`} className="warn-text mt-1 block truncate text-xs">
                      Wanted: {d.mo ?? d.mr} · {d.department} · {qtyText(d.pendingQty)} pending
                    </span>
                  ))}
                </span>
                <span className="shrink-0 text-right">
                  <span className="block font-semibold tabular-nums text-foreground">
                    {qtyText(g.qty)} <span className="text-xs font-normal text-muted-foreground">{g.unit}</span>
                  </span>
                  <span className="block text-[11px] text-muted-foreground">{packCount(g.packages, g.packTypes[0] ?? 'OTHER')}</span>
                </span>
              </button>
              {isOpen && (
                <div className="border-t border-primary/20 bg-secondary/30">
                  <div className="flex flex-wrap items-center gap-3 px-4 py-2">
                    {list && (
                      <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-foreground">
                        <input
                          type="checkbox"
                          className="h-5 w-5"
                          aria-label={`Select every package of ${g.item}`}
                          checked={allPicked}
                          onChange={(e) => pick(list.map((p) => p.id), e.target.checked)}
                        />
                        Select all {list.length}
                      </label>
                    )}
                    <button className="btn-secondary ml-auto h-9" onClick={() => void printGroup(g)}>
                      <Printer size={14} /> Print all {g.packages}
                    </button>
                  </div>
                  {loadingKey === g.key || !list ? (
                    <p className="flex items-center gap-2 px-4 pb-4 text-sm text-muted-foreground">
                      <Loader2 size={15} className="animate-spin" /> Loading the packages…
                    </p>
                  ) : (
                    <ul className="divide-y divide-border border-t border-border bg-card">
                      {list.map((p) => {
                        const st = STATUS[p.status] ?? { label: p.status, cls: 'badge-neutral' }
                        return (
                          <li key={p.id} className="flex items-start gap-3 px-4 py-2.5">
                            <input
                              type="checkbox"
                              className="mt-0.5 h-5 w-5 shrink-0"
                              aria-label={`Select ${p.code}`}
                              checked={picked.has(p.id)}
                              onChange={(e) => pick([p.id], e.target.checked)}
                            />
                            <div className="min-w-0 flex-1">
                              <Link href={`/inventory/scan?code=${p.code}`} className="block break-all font-mono text-xs font-semibold text-primary hover:underline">
                                {p.code}
                              </Link>
                              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                                <span className={`badge ${st.cls}`}>{st.label}</span>
                                {changedIds?.has(p.id) && <span className="badge-warning">Reprint</span>}
                                <span>{packLabel(p.packType)}</span>
                                {p.lotNo && <span>Lot {p.lotNo}</span>}
                                {p.rack && <span>Rack {p.rack}</span>}
                                <span>{day(p.createdAt)}</span>
                              </div>
                            </div>
                            <div className="shrink-0 text-right tabular-nums">
                              <div className="font-semibold text-foreground">
                                {qtyText(p.qty)} <span className="text-xs font-normal text-muted-foreground">{p.unit}</span>
                              </div>
                              {p.status === 'IN_STOCK' && Math.abs(p.qty - p.initialQty) > 0.0005 && <div className="text-[11px] text-muted-foreground">of {qtyText(p.initialQty)}</div>}
                            </div>
                            <button className="btn-ghost shrink-0 p-2" title="Print this sticker" aria-label={`Print ${p.code}`} onClick={() => printLabels([p.id])}>
                              <Printer size={16} />
                            </button>
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>
      <ScrollableTable className="hidden md:block">
        <table className="data-table table-compact min-w-full">
          <thead>
            <tr className="bg-secondary">
              <th className="w-8" />
              <th>Item</th>
              <th>Location</th>
              <th style={{ textAlign: 'right' }}>Packages</th>
              <th style={{ textAlign: 'right' }}>In them</th>
              <th>Requisition Demand</th>
              <th>Lots</th>
              <th>Racks</th>
              <th>Last labelled</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {groups.map((g, i) => {
              const isOpen = open.has(g.key)
              const list = rows[g.key]
              const allPicked = Boolean(list?.length) && list!.every((p) => picked.has(p.id))
              return (
                <Fragment key={g.key}>
                  <tr
                    ref={(el) => {
                      if (el) lineRefs.current.set(g.key, el)
                      else lineRefs.current.delete(g.key)
                    }}
                    className={`cursor-pointer ${isOpen ? 'bg-primary/5' : ''}`}
                    onClick={() => void toggle(g)}
                    data-row
                    tabIndex={i === 0 ? 0 : -1}
                  >
                    <td className="text-muted-foreground">{isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}</td>
                    <td>
                      <div className="font-medium text-foreground">{g.item}</div>
                      {itemShade(g) && <div className="text-xs text-muted-foreground">{itemShade(g)}</div>}
                      <div className="text-xs text-muted-foreground">
                        <span className="font-mono">{g.itemCode}</span>
                        {g.category ? ` · ${g.category}` : ''}
                        {g.owner ? ` · Job Work In: ${g.owner}` : ''}
                      </div>
                    </td>
                    <td className="whitespace-nowrap text-sm">{g.store}</td>
                    <td className="whitespace-nowrap text-right font-semibold tabular-nums">{packCount(g.packages, g.packTypes[0] ?? 'OTHER')}</td>
                    <td className="whitespace-nowrap text-right font-semibold tabular-nums">
                      {qtyText(g.qty)} <span className="text-xs font-normal text-muted-foreground">{g.unit}</span>
                      {((g.loose ?? 0) > 0.0005 || (g.changed ?? 0) > 0) && (
                        <div className="mt-0.5 flex flex-wrap justify-end gap-1">
                          {(g.loose ?? 0) > 0.0005 && (
                            <span className="badge-warning text-[10px]" title={`${qtyText(g.loose!)} ${g.unit} of this is in the store without a sticker yet: configure it from Packaging pending`}>
                              +{qtyText(g.loose!)} pending
                            </span>
                          )}
                          {(g.changed ?? 0) > 0 && <span className="badge-warning text-[10px]">{g.changed} to reprint</span>}
                        </div>
                      )}
                    </td>
                    <td className="max-w-[180px] text-xs">
                      {g.demand.length ? (
                        g.demand.map((d, i) => {
                          const top = d.mo ?? d.mr
                          const bottom = `${d.department}: ${qtyText(d.pendingQty)} of ${qtyText(d.requestedQty)} pending`
                          return (
                            <span key={`${d.mr}-${i}`} className="block">
                              <span className="warn-text block truncate font-medium" title={top}>
                                {top}
                              </span>
                              <span className="text-muted-foreground block truncate" title={bottom}>
                                {bottom}
                              </span>
                            </span>
                          )
                        })
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="max-w-[200px] truncate text-sm" title={g.lots.join(', ')}>
                      {g.lots.length ? g.lots.join(', ') : <span className="text-muted-foreground">—</span>}
                    </td>
                    <td className="max-w-[160px] truncate text-sm" title={g.racks.join(', ')}>
                      {g.racks.length ? g.racks.join(', ') : <span className="text-muted-foreground">—</span>}
                    </td>
                    <td className="whitespace-nowrap text-sm">{day(g.lastAt)}</td>
                    <td className="whitespace-nowrap text-right" onClick={(e) => e.stopPropagation()}>
                      <button className="btn-secondary h-8" onClick={() => void printGroup(g)} title={`Print the ${g.packages} stickers of ${g.item}`}>
                        <Printer size={14} /> Print all {g.packages}
                      </button>
                    </td>
                  </tr>
                  {isOpen && (
                    <tr>
                      <td colSpan={10} className="p-0">
                        {/* Its own short box: fifty boxes open under one line must
                          not push the rest of the list, or this line, off the screen. */}
                        <div className="border-y border-primary/20 bg-secondary/30">
                          <div className="flex flex-wrap items-center gap-3 px-4 py-1">
                            {list && (
                              <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-foreground">
                                <input
                                  type="checkbox"
                                  aria-label={`Select every package of ${g.item}`}
                                  checked={allPicked}
                                  onChange={(e) => pick(list.map((p) => p.id), e.target.checked)}
                                />
                                Select all {list.length}
                              </label>
                            )}
                            <span className="text-sm text-muted-foreground">
                              {packCount(g.packages, g.packTypes[0] ?? 'OTHER')} of {g.item} in {g.store}
                            </span>
                            <button type="button" className="btn-ghost ml-auto h-7" onClick={() => void toggle(g)}>
                              <ChevronUp size={15} /> Close
                            </button>
                          </div>
                          {loadingKey === g.key || !list ? (
                            <p className="flex items-center gap-2 px-4 pb-4 text-sm text-muted-foreground">
                              <Loader2 size={15} className="animate-spin" /> Loading the packages…
                            </p>
                          ) : (
                            <div ref={boxRef} className="overflow-auto border-t border-border bg-card" style={{ maxHeight: boxMax }}>
                              {/* Tighter than the list above: these rows are read down, not across. */}
                              <table className="data-table table-compact w-full [&>tbody>tr>td]:py-1 [&>thead>tr>th]:py-1.5">
                                <thead className="sticky top-0 z-10">
                                  <tr className="bg-secondary">
                                    <th className="w-8" />
                                    <th>Code</th>
                                    <th>Type</th>
                                    <th style={{ textAlign: 'right' }}>In it</th>
                                    <th style={{ textAlign: 'right' }}>Labelled with</th>
                                    <th>Lot</th>
                                    <th>Rack</th>
                                    <th>Labelled on</th>
                                    <th>Status</th>
                                    <th />
                                  </tr>
                                </thead>
                                <tbody>
                                  {list.map((p) => {
                                    const st = STATUS[p.status] ?? { label: p.status, cls: 'badge-neutral' }
                                    return (
                                      <tr key={p.id}>
                                        <td>
                                          <input
                                            type="checkbox"
                                            aria-label={`Select ${p.code}`}
                                            checked={picked.has(p.id)}
                                            onChange={(e) => pick([p.id], e.target.checked)}
                                          />
                                        </td>
                                        <td className="whitespace-nowrap">
                                          <Link href={`/inventory/scan?code=${p.code}`} className="font-mono text-sm font-semibold text-primary hover:underline">
                                            {p.code}
                                          </Link>
                                          {changedIds?.has(p.id) && (
                                            <span className="badge-warning ml-1.5" title="Changed since its sticker was printed: print it again">
                                              Reprint
                                            </span>
                                          )}
                                        </td>
                                        <td className="whitespace-nowrap text-sm">{packLabel(p.packType)}</td>
                                        <td className="whitespace-nowrap text-right font-semibold tabular-nums">
                                          {qtyText(p.qty)} <span className="text-xs font-normal text-muted-foreground">{p.unit}</span>
                                          {p.status === 'IN_STOCK' && Math.abs(p.qty - p.initialQty) > 0.0005 && (
                                            <div className="text-[11px] font-normal text-muted-foreground">of {qtyText(p.initialQty)}</div>
                                          )}
                                        </td>
                                        <td className="whitespace-nowrap text-right text-sm tabular-nums text-muted-foreground">{qtyText(p.initialQty)}</td>
                                        <td className="whitespace-nowrap text-sm">{p.lotNo ?? <span className="text-muted-foreground">—</span>}</td>
                                        <td className="whitespace-nowrap text-sm font-medium">{p.rack ?? <span className="text-muted-foreground font-normal">—</span>}</td>
                                        <td className="whitespace-nowrap text-sm">{day(p.createdAt)}</td>
                                        <td>
                                          <span className={`badge ${st.cls}`}>{st.label}</span>
                                        </td>
                                        <td className="whitespace-nowrap text-right">
                                          <button className="btn-ghost p-1.5" title="Print this sticker" onClick={() => printLabels([p.id])}>
                                            <Printer size={15} />
                                          </button>
                                        </td>
                                      </tr>
                                    )
                                  })}
                                </tbody>
                              </table>
                            </div>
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
      </ScrollableTable>
    </div>
  )
}
