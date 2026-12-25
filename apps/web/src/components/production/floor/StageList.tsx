'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertCircle, ExternalLink, Search } from 'lucide-react'
import { api, ApiError, type Paginated } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { useAppSettings } from '@/lib/appSettings'
import { Pagination } from '@/components/tables/Pagination'
import { EASY_SIDEWAYS_BAR, ScrollableTable, TABLE_FOOT_ROOM } from '@/components/tables/ScrollableTable'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { pcs, type Stage, type StepFigures } from './types'
import { moCustomer } from '@/components/production/moCustomer'
import { moWithRef } from '@/components/production/moRef'

/**
 * One stage's work: a table row for each job card at that stage — its order,
 * its figures in columns, and in plain words what is waiting there (pieces to
 * count in, to work on, to send on, to decide on). A row opens the job card's
 * sheet for the stage, where the work is recorded. On a phone, a card each.
 */

export interface StageRow {
  card: {
    id: string
    jobCardNumber: string
    designNo: string | null
    line: { id: string; color: string; totalQty: number; style: { code: string; name: string } }
    mo: { id: string; moNumber: string; openingRef?: string | null; held: boolean; due: string | null; so: { soNumber: string; customer: { name: string } } | null }
  }
  step: { id: string; name: string; kind: string; isQcStep: boolean; execution: string; department: { name: string }; unit: { name: string } | null; skipped: boolean; last: boolean }
  stage: Stage
  from: string[]
  next: { id: string; name: string; execution: string } | null
  figures: StepFigures
  withCutters: number
  toCountIn: number
  active: boolean
}

type Tone = 'act' | 'warn' | 'info' | 'done' | 'muted'
/** A cell's first line, and the small grey line under it — the purchase lists' two. */
const main = 'text-foreground text-[13px] leading-snug'
const under = 'text-muted-foreground text-[11px] leading-tight mt-0.5'
const TONE_TEXT: Record<Tone, string> = { act: 'text-foreground font-medium', warn: 'text-destructive', info: 'text-muted-foreground', done: 'text-muted-foreground', muted: 'text-muted-foreground' }
const todayIso = () => new Date().toISOString().slice(0, 10)
const DOT: Record<Tone, string> = { act: 'bg-primary', warn: 'bg-destructive', info: 'bg-foreground/50', done: 'bg-primary/50', muted: 'bg-muted-foreground/40' }

/** What is waiting at this stage for this job card, in words, most urgent first. */
export function whatWaits(r: StageRow): Array<{ text: string; tone: Tone }> {
  const f = r.figures
  const out: Array<{ text: string; tone: Tone }> = []
  const check = r.stage === 'QC'
  if (r.toCountIn) out.push({ text: `${r.toCountIn} ${r.toCountIn === 1 ? 'transfer' : 'transfers'} from ${r.from.join(' / ') || 'the stage before'} to count in (${pcs(f.inTransit)} pcs)`, tone: 'act' })
  if (r.stage === 'CUTTING') {
    const left = Math.max(0, r.card.line.totalQty - f.completed - r.withCutters)
    if (r.withCutters) out.push({ text: `${pcs(r.withCutters)} pcs with cutting contractors — receive them when cut`, tone: 'info' })
    if (f.waiting) out.push({ text: `${pcs(f.waiting)} pcs cut, ready to send on${r.next ? ` to ${r.next.name}` : ''}`, tone: 'act' })
    if (left && f.state !== 'DONE') out.push({ text: `${pcs(left)} pcs still to issue for cutting`, tone: 'info' })
  } else {
    if (f.atVendor) out.push({ text: `${pcs(f.atVendor)} pcs with ${r.step.unit?.name ?? 'the outside unit'} — record them when they come back`, tone: 'info' })
    if (f.inHand && r.step.execution !== 'OUTSOURCED') {
      out.push({ text: check ? `${pcs(f.inHand)} pcs to check` : `${pcs(f.inHand)} pcs here to work on, then send to ${r.next?.name ?? 'finished goods'}`, tone: 'act' })
    }
    if (f.waiting) out.push({ text: `${pcs(f.waiting)} pcs ${check ? 'passed' : 'done'}, ready to ${r.step.last ? 'go into finished goods' : `send on to ${r.next?.name ?? 'the next stage'}`}`, tone: 'act' })
    if (f.damagedNow + f.rejectedNow) out.push({ text: `${pcs(f.damagedNow + f.rejectedNow)} pcs ${check ? 'failed or damaged' : 'damaged'} — decide what happens to them`, tone: 'warn' })
    if (f.inRework) out.push({ text: `${pcs(f.inRework)} pcs in rework`, tone: 'warn' })
    if (f.short) out.push({ text: `${pcs(f.short)} pcs short on a transfer — settle it`, tone: 'warn' })
  }
  if (!out.length) {
    if (f.state === 'DONE') out.push({ text: 'All done here', tone: 'done' })
    else if (r.step.skipped) out.push({ text: 'Left out of this order', tone: 'muted' })
    else if (!f.received && !f.completed) out.push({ text: `Nothing here yet — waiting for ${r.from.join(' / ') || 'cutting'}`, tone: 'muted' })
    else out.push({ text: 'Nothing waiting here now', tone: 'muted' })
  }
  return out
}

/** The figure columns: what was made and moved at cutting, what came and went anywhere else. */
function columnsOf(stage: Stage): Array<{ label: string; of: (r: StageRow) => number; warn?: boolean }> {
  if (stage === 'CUTTING') {
    return [
      { label: 'To make', of: (r) => r.card.line.totalQty },
      { label: 'With cutters', of: (r) => r.withCutters },
      { label: 'Cut', of: (r) => r.figures.completed },
      { label: 'Sent on', of: (r) => r.figures.sentOn },
    ]
  }
  return [
    { label: 'Received', of: (r) => r.figures.received },
    { label: stage === 'QC' ? 'Passed' : 'Processed', of: (r) => r.figures.completed },
    { label: 'Sent on', of: (r) => r.figures.sentOn + r.figures.packed },
    { label: 'Damaged', of: (r) => r.figures.damaged + r.figures.rejected, warn: true },
    { label: 'Here now', of: (r) => (r.step.execution === 'OUTSOURCED' ? r.figures.atVendor : r.figures.inHand + r.figures.waiting) },
  ]
}

function Waits({ r }: { r: StageRow }) {
  return (
    <ul className="space-y-0.5">
      {whatWaits(r).map((w) => (
        <li key={w.text} className={`flex items-start gap-2 text-xs ${w.tone === 'act' ? 'text-foreground font-medium' : w.tone === 'warn' ? 'text-destructive' : 'text-muted-foreground'}`}>
          <span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${DOT[w.tone]}`} aria-hidden />
          {w.text}
        </li>
      ))}
    </ul>
  )
}

export function StageList({ operationId, stage, onOpen, refreshKey }: { operationId: string; stage: Stage; onOpen: (row: StageRow) => void; refreshKey: number }) {
  const { rowsPerPage } = useAppSettings()
  const [rows, setRows] = useState<StageRow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [show, setShow] = useState('active')
  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const latest = useRef(0)

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 350)
    return () => clearTimeout(t)
  }, [search])
  useEffect(() => setPage(1), [debounced, show, operationId])

  const load = useCallback(async () => {
    const ticket = ++latest.current
    setLoading(true)
    setError(null)
    try {
      const qs = new URLSearchParams({ operationId, page: String(page), limit: String(rowsPerPage), show })
      if (debounced) qs.set('q', debounced)
      const res = await api.get<Paginated<StageRow>>(`/production/stage-sheets?${qs}`)
      if (ticket !== latest.current) return
      setRows(res.data)
      setTotal(res.pagination.total)
    } catch (err) {
      if (ticket === latest.current) setError(err instanceof ApiError ? err.message : 'Could not load this stage.')
    } finally {
      if (ticket === latest.current) setLoading(false)
    }
  }, [operationId, page, rowsPerPage, show, debounced])

  useEffect(() => {
    void load()
  }, [load, refreshKey])

  const cutting = stage === 'CUTTING'
  const columns = columnsOf(stage)
  return (
    <div className="glass-card overflow-hidden p-0">
      <div className="border-border flex flex-wrap items-center gap-2 border-b px-4 py-3">
        <div className="bg-field border-field-edge flex min-w-[200px] max-w-sm flex-1 items-center gap-2 rounded-lg border px-3 py-1.5">
          <Search size={14} className="text-muted-foreground" />
          <input
            className="text-foreground placeholder:text-muted-foreground flex-1 border-0 bg-transparent text-sm outline-none"
            placeholder="Work card, order, design, colour, customer…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search"
            data-hotkey="search"
          />
        </div>
        <SmartSelect className="form-input h-8 w-48 py-0 text-xs" value={show} onChange={(e) => setShow(e.target.value)} aria-label="Show">
          <option value="active">Work here now</option>
          <option value="waiting">Not reached here yet</option>
          <option value="done">Finished here</option>
          <option value="all">Everything</option>
        </SmartSelect>
        <span className="text-muted-foreground ml-auto text-xs">
          {total} {total === 1 ? 'work card' : 'work cards'}
        </span>
      </div>

      {error && (
        <div className="border-destructive/40 bg-destructive/5 m-4 flex items-start gap-3 rounded-lg border p-3">
          <AlertCircle size={16} className="text-destructive mt-0.5 shrink-0" />
          <p className="text-destructive text-sm">{error}</p>
        </div>
      )}

      {loading && !rows.length ? (
        <div className="space-y-2 p-4">
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton h-20 w-full rounded-lg" />
          ))}
        </div>
      ) : !rows.length ? (
        <p className="text-muted-foreground px-4 py-10 text-center text-sm">
          {show === 'active'
            ? cutting
              ? 'Nothing to cut right now. A work card shows here once its order’s materials are issued and its stages are loaded.'
              : 'No work here right now. Work cards show here when pieces are transferred to this stage.'
            : 'Nothing to show.'}
        </p>
      ) : (
        <>
          {/* Wide screens: a table laid out as the purchase lists are (24 Dec 2026, the owner: "all important fields in
              separate columns … like our other modules"), its column names kept in view while it scrolls. */}
          <ScrollableTable fitScreen={TABLE_FOOT_ROOM} className={`hidden md:block ${EASY_SIDEWAYS_BAR}`}>
            <table className="data-table table-compact min-w-full">
              <thead className="sticky top-0 z-20 [&_th]:whitespace-nowrap [&_th]:bg-secondary">
                <tr>
                  <th>Work card</th>
                  <th>MO</th>
                  <th>Customer</th>
                  <th>Style</th>
                  <th>Colour</th>
                  <th className="text-right">Qty</th>
                  <th>Due</th>
                  <th style={{ minWidth: 240 }}>What to do now</th>
                  {columns.map((c) => (
                    <th key={c.label} className="text-right">
                      {c.label}
                    </th>
                  ))}
                  {!cutting && <th>From</th>}
                  <th>Goes next</th>
                  <th className="border-border sticky right-0 z-10 border-l" style={{ width: 120 }} />
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const waits = whatWaits(r)
                  const late = !!r.card.mo.due && r.card.mo.due.slice(0, 10) < todayIso() && r.figures.state !== 'DONE'
                  const customer = r.card.mo.so?.customer.name ?? moCustomer(r.card.mo)
                  return (
                    <tr key={`${r.card.id}|${r.step.id}`} className="cursor-pointer" onClick={() => onOpen(r)} title={`Open ${r.card.jobCardNumber} at ${r.step.name}`} data-row tabIndex={i === 0 ? 0 : -1}>
                      <td className="whitespace-nowrap">
                        <span className="teal-ink font-mono text-[12.5px] font-semibold">{r.card.jobCardNumber}</span>
                        {r.card.designNo && <div className={under}>Design {r.card.designNo}</div>}
                        {r.card.mo.held && <span className="badge-warning mt-0.5 inline-block">On hold</span>}
                      </td>
                      <td className="text-foreground whitespace-nowrap font-mono text-[12.5px]">{moWithRef(r.card.mo)}</td>
                      <td>
                        <div className={`${main} max-w-[12rem] truncate`} title={customer ?? undefined}>
                          {customer ?? <span className="text-muted-foreground">For stock</span>}
                        </div>
                        {r.card.mo.so && <div className={`${under} whitespace-nowrap font-mono`}>{r.card.mo.so.soNumber}</div>}
                      </td>
                      <td className="whitespace-nowrap">
                        <div className="text-foreground font-mono text-[12.5px] font-semibold">{r.card.line.style.code}</div>
                        <div className={`${under} max-w-[11rem] truncate`} title={r.card.line.style.name}>
                          {r.card.line.style.name}
                        </div>
                      </td>
                      <td className={`${main} whitespace-nowrap`}>{r.card.line.color}</td>
                      <td className="text-right tabular-nums text-[13px] font-semibold whitespace-nowrap">{pcs(r.card.line.totalQty)}</td>
                      <td className="whitespace-nowrap">
                        <div className={main}>{r.card.mo.due ? formatDate(r.card.mo.due) : '—'}</div>
                        {late && <span className="badge-danger mt-0.5 inline-block">Late</span>}
                      </td>
                      <td className="max-w-[22rem]">
                        <div className={`line-clamp-2 text-[13px] leading-snug ${TONE_TEXT[waits[0].tone]}`}>{waits[0].text}</div>
                        {waits.length > 1 && (
                          <div className={under} title={waits.slice(1).map((w) => w.text).join('\n')}>
                            +{waits.length - 1} more
                          </div>
                        )}
                      </td>
                      {columns.map((c) => {
                        const n = c.of(r)
                        return (
                          <td key={c.label} className="text-right tabular-nums text-[13px] whitespace-nowrap">
                            {n ? <span className={c.warn ? 'text-destructive font-semibold' : 'text-foreground'}>{pcs(n)}</span> : <span className="text-muted-foreground">—</span>}
                          </td>
                        )
                      })}
                      {!cutting && <td className={`${main} whitespace-nowrap`}>{r.from.length ? r.from.join(' / ') : <span className="text-muted-foreground">Start</span>}</td>}
                      <td className={`${main} whitespace-nowrap`}>
                        {r.next?.name ?? 'Finished goods'}
                        {r.next?.execution === 'OUTSOURCED' && <div className={under}>Outside unit</div>}
                      </td>
                      <td className="border-border bg-card sticky right-0 z-10 border-l text-right" onClick={(e) => e.stopPropagation()}>
                        <button type="button" className="btn-secondary h-8 whitespace-nowrap px-3 text-xs" onClick={() => onOpen(r)} aria-label={`Open ${r.card.jobCardNumber} at ${r.step.name}`}>
                          <ExternalLink size={14} /> Open sheet
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </ScrollableTable>

          {/* Phones: a card each. */}
          <div className="divide-border/60 divide-y md:hidden">
            {rows.map((r) => (
              <button key={`${r.card.id}|${r.step.id}`} type="button" onClick={() => onOpen(r)} className="hover:bg-secondary/60 block w-full space-y-1.5 px-4 py-3 text-left">
                <p className="text-foreground text-sm">
                  <span className="text-primary font-mono text-xs">{r.card.jobCardNumber}</span>{' '}
                  <span className="font-semibold">
                    {r.card.line.style.code} · {r.card.line.color}
                  </span>
                  {r.card.mo.held && <span className="badge-warning ml-2">On hold</span>}
                </p>
                <p className="text-muted-foreground text-xs">
                  {moWithRef(r.card.mo)}
                  {moCustomer(r.card.mo) ? ` · ${moCustomer(r.card.mo)}` : ''} · {pcs(r.card.line.totalQty)} pcs
                  {r.card.mo.due ? ` · due ${formatDate(r.card.mo.due)}` : ''}
                </p>
                <dl className="grid grid-cols-4 gap-2">
                  {columns.slice(0, 4).map((c) => (
                    <div key={c.label}>
                      <dt className="text-muted-foreground text-[10px]">{c.label}</dt>
                      <dd className="text-foreground text-sm font-semibold tabular-nums">{c.of(r) ? pcs(c.of(r)) : '—'}</dd>
                    </div>
                  ))}
                </dl>
                <Waits r={r} />
              </button>
            ))}
          </div>
        </>
      )}
      <Pagination page={page} pages={Math.ceil(total / rowsPerPage) || 1} onPageChange={setPage} busy={loading} />
    </div>
  )
}
