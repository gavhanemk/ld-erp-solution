'use client'

import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  ClipboardList,
  ExternalLink,
  Gavel,
  Info,
  LayoutGrid,
  ListChecks,
  Rows3,
  PackageCheck,
  PackageOpen,
  Scale,
  Scissors,
  Send,
  Undo2,
  Wrench,
  type LucideIcon,
} from 'lucide-react'
import { api, ApiError, can, type Paginated } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { useAppSettings } from '@/lib/appSettings'
import { usePackCartons } from '@/lib/site'
import { FormFrame } from '@/components/ui/FormFrame'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { Pagination } from '@/components/tables/Pagination'
import { EASY_SIDEWAYS_BAR, ScrollableTable, TABLE_FOOT_ROOM } from '@/components/tables/ScrollableTable'
import { RowPanel } from '@/components/tables/RowPanel'
import { CountInDialog } from './CountInDialog'
import { JobCardView } from './JobCardView'
import { SettleDialog } from './SettleDialog'
import { SendOnDialog } from './SendOnDialog'
import { SheetView } from './SheetView'
import { RouteStrip, stripNote } from './RouteStrip'
import type { TransferRow } from './TransferDetailDialog'
import { useJobCard } from './useFlow'
import { fabricRecordLines, isCheck, pcs, type FabricRecord, type FlowTransfer, type JobCardDetail, type StepFigures } from './types'
import { moCustomer } from '@/components/production/moCustomer'
import { moWithRef } from '@/components/production/moRef'

/**
 * The board: every open job card with its route drawn as a line of stages —
 * how many pieces sit at each, on their way, or out at a unit — and, under it,
 * what to do next in plain words, each with the one button that does it.
 * The stages run strictly in the route's order, so the next stage is always
 * named; nobody has to work out where pieces go. A stage opens its sheet.
 *
 * The same job cards can be seen as rows instead: a table with a line each —
 * where its pieces are, the first thing to do and its button. The choice is
 * remembered on this computer. On a phone the board is always shown.
 */

interface BoardStep {
  id: string
  name: string
  kind: string
  isQcStep: boolean
  execution: 'IN_HOUSE' | 'OUTSOURCED'
  department: { id: string; name: string }
  unit: { id: string; name: string } | null
  skipped: boolean
  last: boolean
  next: { id: string; name: string; execution: string } | null
  figures: StepFigures
}

interface Passed {
  id: string
  transferNumber: string
  from: string
  to: string
  toStepId: string
  passed: string[]
  pcs: number
}

export interface BoardCard {
  id: string
  jobCardNumber: string
  designNo: string | null
  line: { id: string; color: string; totalQty: number; style: { code: string; name: string } }
  /** openingRef: the old order reference an opening gave the order, shown beside its number. */
  mo: { id: string; moNumber: string; openingRef?: string | null; brand?: { name: string; type: string } | null; held: boolean; due: string | null; so: { soNumber: string; customer: { name: string } } | null }
  state: 'NO_STAGES' | 'DONE' | 'IN_PROGRESS' | 'NOT_STARTED'
  withCutters: number
  /** Fabric given to its cutting contractors, used, wasted and left over. */
  fabric: FabricRecord[]
  cut: number
  packed: number
  steps: BoardStep[]
  toCountIn: Array<{ id: string; transferNumber: string; from: string; toStepId: string; pcs: number; dispatchDate: string; issuedBy: string | null }>
  short: Array<{ id: string; transferNumber: string; toStepId: string; pcs: number }>
  passed: Passed[]
}

type Open =
  | { kind: 'sheet'; jobCardId: string; stepId: string | null }
  /** The job card itself: its header, process forms and print (once the Job Cards page). */
  | { kind: 'card'; jobCardId: string }
  | { kind: 'send'; jobCardId: string; stepId: string }
  | { kind: 'count'; transfer: TransferRow; sizes?: Array<{ id: string; code: string }> | null }
  | { kind: 'settle'; transfer: TransferRow }
  | { kind: 'takeBack'; item: Passed }

interface Todo {
  key: string
  tone: 'act' | 'warn' | 'info'
  text: React.ReactNode
  action?: { label: string; icon: LucideIcon; run: () => void; primary?: boolean }
}

interface Handlers {
  sheet: (stepId: string | null) => void
  /** Opens the job card: header, process forms, print. */
  card: () => void
  send: (stepId: string) => void
  count: (transferId: string) => void
  settle: (transferId: string) => void
  takeBack: (item: Passed) => void
  intoGoods: () => void
  /** Pack cartons is switched on here; off (live, until its new scanning is ready), the last step goes into finished goods. */
  packCartons: boolean
}

const todayIso = () => new Date().toISOString().slice(0, 10)

/** Everything waiting on one job card, stage by stage in the route's order, each with its button. */
export function todosOf(c: BoardCard, h: Handlers): Todo[] {
  const mayCreate = can('production', 'create') && !c.mo.held
  const mayEdit = can('production', 'edit') && !c.mo.held
  const out: Todo[] = []
  for (const p of c.passed) {
    out.push({
      key: `passed-${p.id}`,
      tone: 'warn',
      text: (
        <>
          <span className="font-mono text-xs">{p.transferNumber}</span> took {pcs(p.pcs)} pcs from {p.from} straight to {p.to}, past {p.passed.join(', ')}. Take it back to {p.from}, then send the pieces on in order.
        </>
      ),
      action: mayEdit ? { label: 'Take back', icon: Undo2, run: () => h.takeBack(p) } : undefined,
    })
  }
  // Pieces that reached a stage past others wait there until their card is taken back.
  const wrongPlace = new Set(c.passed.map((p) => p.toStepId))
  for (const s of c.steps) {
    if (s.skipped) continue
    const f = s.figures
    const to = s.next ? `${s.next.name}${s.next.execution === 'OUTSOURCED' ? ' (outside unit)' : ''}` : ''
    const send = (n: number, what: string) =>
      !wrongPlace.has(s.id) &&
      out.push(
        s.last
          ? { key: `fg-${s.id}`, tone: 'act', text: `Put ${pcs(n)} ${what} pcs from ${s.name} into finished goods`, action: mayCreate ? { label: h.packCartons ? 'Pack cartons' : 'Into finished goods', icon: PackageCheck, primary: true, run: h.intoGoods } : undefined }
          : { key: `send-${s.id}`, tone: 'act', text: `Send ${pcs(n)} ${what} pcs from ${s.name} to ${to}`, action: mayCreate && s.next ? { label: `Send to ${s.next.name}`, icon: Send, primary: true, run: () => h.send(s.id) } : undefined },
      )
    for (const t of c.short.filter((x) => x.toStepId === s.id)) {
      out.push({
        key: `short-${t.id}`,
        tone: 'warn',
        text: (
          <>
            {pcs(t.pcs)} pcs short on <span className="font-mono text-xs">{t.transferNumber}</span> at {s.name} — say where they went
          </>
        ),
        action: mayEdit ? { label: 'Settle short', icon: Scale, run: () => h.settle(t.id) } : undefined,
      })
    }
    for (const t of c.toCountIn.filter((x) => x.toStepId === s.id)) {
      out.push({
        key: `count-${t.id}`,
        tone: 'act',
        text: (
          <>
            Count in {pcs(t.pcs)} pcs at {s.name} — <span className="font-mono text-xs">{t.transferNumber}</span> from {t.from}
            <span className="text-muted-foreground">, sent {formatDate(t.dispatchDate)}{t.issuedBy ? ` by ${t.issuedBy}` : ''}</span>
          </>
        ),
        action: mayCreate ? { label: 'Count in', icon: ClipboardCheck, primary: true, run: () => h.count(t.id) } : undefined,
      })
    }
    if (s.kind === 'CUTTING') {
      if (c.withCutters) out.push({ key: `cutters-${s.id}`, tone: 'info', text: `${pcs(c.withCutters)} pcs with cutting contractors — receive them when cut`, action: { label: 'Cutting sheet', icon: Scissors, run: () => h.sheet(s.id) } })
      const left = Math.max(0, c.line.totalQty - c.cut - c.withCutters)
      if (left && f.state !== 'DONE') out.push({ key: `issue-${s.id}`, tone: 'info', text: `${pcs(left)} pcs still to issue for cutting`, action: { label: 'Cutting sheet', icon: Scissors, run: () => h.sheet(s.id) } })
      if (f.waiting) send(f.waiting, 'cut')
    } else if (s.execution === 'OUTSOURCED') {
      if (f.atVendor) out.push({ key: `unit-${s.id}`, tone: 'info', text: `${pcs(f.atVendor)} pcs at ${s.unit?.name ?? 'the outside unit'} for ${s.name} — record them when they come back`, action: { label: `${s.name} sheet`, icon: PackageOpen, run: () => h.sheet(s.id) } })
      if (f.waiting) send(f.waiting, 'returned')
    } else if (isCheck(s)) {
      if (f.inHand) out.push({ key: `check-${s.id}`, tone: 'act', text: `Check ${pcs(f.inHand)} pcs at ${s.name}`, action: { label: 'Record the check', icon: ClipboardList, run: () => h.sheet(s.id) } })
      if (f.waiting) send(f.waiting, 'passed')
    } else if (f.inHand + f.waiting) {
      send(f.inHand + f.waiting, 'worked')
    }
    if (f.damagedNow + f.rejectedNow) {
      out.push({ key: `decide-${s.id}`, tone: 'warn', text: `${pcs(f.damagedNow + f.rejectedNow)} pcs ${isCheck(s) ? 'failed or damaged' : 'damaged'} at ${s.name} — decide: rework, B-grade or write off`, action: { label: 'Decide', icon: Gavel, run: () => h.sheet(s.id) } })
    }
    if (f.inRework) out.push({ key: `rework-${s.id}`, tone: 'info', text: `${pcs(f.inRework)} pcs in rework at ${s.name} — mark them when put right`, action: { label: 'Rework done', icon: Wrench, run: () => h.sheet(s.id) } })
  }
  return out
}

/** One job card on the board: who it is for, its route, and what to do next. */
function BoardRow({ c, h }: { c: BoardCard; h: Handlers }) {
  const todos = todosOf(c, h)
  const late = !!c.mo.due && c.mo.due.slice(0, 10) < todayIso() && c.state !== 'DONE'
  const idle =
    c.state === 'DONE'
      ? 'All through: every piece has been packed or settled.'
      : c.steps.some((s) => s.figures.inTransit + s.figures.atVendor > 0)
        ? 'Nothing to do here right now — pieces are on their way to the next stage.'
        : 'Nothing waiting right now.'
  return (
    <div className="glass-card space-y-3 p-3 sm:p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-foreground font-mono text-sm font-semibold">{c.jobCardNumber}</span>
            <span className="text-foreground text-sm font-medium">
              {c.line.style.code} · {c.line.color} · {pcs(c.line.totalQty)} pcs
            </span>
            {c.mo.held && <span className="badge-warning">On hold</span>}
            {late && <span className="badge-danger">Late</span>}
            {c.state === 'DONE' && <span className="badge-success">All through</span>}
          </p>
          <p className="text-muted-foreground mt-0.5 text-xs">
            {moWithRef(c.mo)}
            {c.mo.so ? ` · ${c.mo.so.soNumber} · ${c.mo.so.customer.name}` : moCustomer(c.mo) ? ` · ${moCustomer(c.mo)}` : ''}
            {c.mo.brand ? ` · ${c.mo.brand.name}` : ''}
            {c.mo.due ? ` · due ${formatDate(c.mo.due)}` : ''} · cut {pcs(c.cut)} · packed {pcs(c.packed)} of {pcs(c.line.totalQty)}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={h.card} aria-label={`Open work card ${c.jobCardNumber}`} title="Its header, process forms and print">
            <ClipboardList size={14} /> Work card
          </button>
          <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => h.sheet(null)}>
            <ExternalLink size={14} /> Open sheets
          </button>
        </div>
      </div>

      <RouteStrip steps={c.steps} onPick={(id) => h.sheet(id)} withCutters={c.withCutters} fabric={c.fabric} label={`${c.jobCardNumber} route`} />

      <div className="border-primary/30 bg-primary/5 rounded-lg border p-2.5">
        <p className="text-primary mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide">
          <ListChecks size={13} /> Next to do
        </p>
        {c.mo.held && <p className="warn-text mb-1.5 text-sm">{c.mo.moNumber} is on hold: nothing can be recorded until it is resumed.</p>}
        {!todos.length ? (
          <p className="text-muted-foreground text-sm">{idle}</p>
        ) : (
          <ul className="space-y-1.5">
            {todos.map((t) => (
              <li key={t.key} className="flex flex-wrap items-center justify-between gap-2">
                <span className={`flex min-w-0 items-start gap-2 text-sm ${t.tone === 'warn' ? 'text-destructive' : t.tone === 'info' ? 'text-muted-foreground' : 'text-foreground'}`}>
                  <span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${t.tone === 'warn' ? 'bg-destructive' : t.tone === 'info' ? 'bg-muted-foreground/50' : 'bg-primary'}`} aria-hidden />
                  <span className="min-w-0">{t.text}</span>
                </span>
                {t.action && (
                  <button type="button" className={`${t.action.primary ? 'btn-primary' : 'btn-secondary'} h-8 px-3 text-xs`} onClick={t.action.run}>
                    <t.action.icon size={14} /> {t.action.label}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

/** A cell's first line, and the small grey line under it — the purchase lists' two. */
const main = 'text-foreground text-[13px] leading-snug'
const under = 'text-muted-foreground text-[11px] leading-tight mt-0.5'
const ACTIONS_WIDTH = 236

/**
 * The job cards as a table, laid out as the purchase lists are (24 Dec 2026, the owner: "all important fields should be
 * shown in separate columns … structured, well aligned, professional, clean and elegant, like our other modules"): one
 * fact a column, the numbers right-aligned, the first thing to do with its button pinned at the right edge, and the
 * work card's stages, fabric and everything else to do opening under its row.
 */
function RowsTable({ rows, handlers }: { rows: BoardCard[]; handlers: (c: BoardCard) => Handlers }) {
  const [open, setOpen] = useState<string | null>(null)
  const COLS = 14
  return (
    <div className="border-border overflow-hidden rounded-lg border">
      <ScrollableTable fitScreen={TABLE_FOOT_ROOM} className={EASY_SIDEWAYS_BAR}>
        <table className="data-table table-compact min-w-full">
          <thead>
            <tr className="bg-secondary">
              <th style={{ width: 44 }} />
              <th className="whitespace-nowrap">Work card</th>
              <th className="whitespace-nowrap">MO</th>
              <th>Customer</th>
              <th>Style</th>
              <th>Colour</th>
              <th className="text-right whitespace-nowrap">Qty</th>
              <th className="whitespace-nowrap">Stage now</th>
              <th>Next to do</th>
              <th className="text-right whitespace-nowrap">Cut</th>
              <th className="text-right whitespace-nowrap">Packed</th>
              <th>Fabric</th>
              <th className="whitespace-nowrap">Due</th>
              {/* Pinned to the right edge, as on Goods Receipt: a row can be acted on however far the table is scrolled. */}
              <th className="border-border bg-secondary sticky right-0 z-10 border-l" style={{ width: ACTIONS_WIDTH }} />
            </tr>
          </thead>
          <tbody>
            {rows.map((c, ri) => {
              const h = handlers(c)
              const todos = todosOf(c, h)
              const first = todos[0]
              const late = !!c.mo.due && c.mo.due.slice(0, 10) < todayIso() && c.state !== 'DONE'
              const where = c.steps
                .filter((s) => !s.skipped)
                .map((s) => ({ s, note: stripNote(s, s.kind === 'CUTTING' ? c.withCutters : 0) }))
                .filter((x) => x.note.tone === 'here' || x.note.tone === 'coming' || x.note.tone === 'warn')
              const fabric = fabricRecordLines(c.fabric)
              const customer = c.mo.so?.customer.name ?? moCustomer(c.mo)
              const expanded = open === c.id
              return (
                <Fragment key={c.id}>
                  <tr data-row tabIndex={ri === 0 ? 0 : -1}>
                    <td>
                      <button
                        type="button"
                        className="bg-primary/10 text-primary hover:bg-primary/20 flex h-7 w-7 items-center justify-center rounded-lg transition-colors"
                        onClick={() => setOpen(expanded ? null : c.id)}
                        title={expanded ? 'Hide its stages' : 'Show its stages, fabric and everything to do'}
                        aria-label={`${expanded ? 'Hide' : 'Show'} the stages of ${c.jobCardNumber}`}
                        aria-expanded={expanded}
                        data-row-open
                      >
                        {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                      </button>
                    </td>
                    <td className="whitespace-nowrap">
                      <button type="button" className="teal-ink font-mono text-[12.5px] font-semibold hover:underline" onClick={h.card} title="The work card: header, process forms, print">
                        {c.jobCardNumber}
                      </button>
                      {(c.mo.held || c.state === 'DONE') && (
                        <div className="mt-0.5">{c.mo.held ? <span className="badge-warning">On hold</span> : <span className="badge-success">All through</span>}</div>
                      )}
                    </td>
                    <td className="whitespace-nowrap">
                      <div className="text-foreground font-mono text-[12.5px]">{moWithRef(c.mo)}</div>
                      {c.mo.brand && <div className={under}>{c.mo.brand.name}</div>}
                    </td>
                    <td>
                      <div className={`${main} max-w-[12rem] truncate`} title={customer ?? undefined}>
                        {customer ?? <span className="text-muted-foreground">For stock</span>}
                      </div>
                      {c.mo.so && <div className={`${under} whitespace-nowrap font-mono`}>{c.mo.so.soNumber}</div>}
                    </td>
                    <td className="whitespace-nowrap">
                      <div className="text-foreground font-mono text-[12.5px] font-semibold">{c.line.style.code}</div>
                      <div className={`${under} max-w-[11rem] truncate`} title={c.line.style.name}>
                        {c.line.style.name}
                      </div>
                    </td>
                    <td className={`${main} whitespace-nowrap`}>{c.line.color}</td>
                    <td className="text-right tabular-nums text-[13px] font-semibold whitespace-nowrap">{pcs(c.line.totalQty)}</td>
                    <td className="whitespace-nowrap">
                      {where.length ? (
                        <>
                          <div className={`${main} font-medium`}>{where[0].s.name}</div>
                          <div className={`${under} ${where[0].note.tone === 'warn' ? '!text-amber-700' : ''}`}>
                            {where[0].note.lines.join(' · ')}
                            {where.length > 1 ? ` · +${where.length - 1} more ${where.length === 2 ? 'stage' : 'stages'}` : ''}
                          </div>
                        </>
                      ) : (
                        <span className="text-muted-foreground text-[13px]">{c.state === 'DONE' ? 'All through' : '—'}</span>
                      )}
                    </td>
                    <td className="min-w-[14rem] max-w-[22rem]">
                      {first ? (
                        <div className={`line-clamp-2 text-[13px] leading-snug ${first.tone === 'warn' ? 'text-destructive' : first.tone === 'info' ? 'text-muted-foreground' : 'text-foreground'}`}>{first.text}</div>
                      ) : (
                        <span className="text-muted-foreground text-[13px]">{c.state === 'DONE' ? 'Nothing left to do.' : 'Nothing waiting right now.'}</span>
                      )}
                      {todos.length > 1 && (
                        <button type="button" className={`${under} hover:text-foreground hover:underline`} onClick={() => setOpen(c.id)}>
                          +{todos.length - 1} more to do
                        </button>
                      )}
                    </td>
                    <td className="text-right tabular-nums text-[13px] whitespace-nowrap">{pcs(c.cut)}</td>
                    <td className="text-right tabular-nums whitespace-nowrap">
                      <div className="text-[13px] font-semibold">{pcs(c.packed)}</div>
                      <div className={under}>of {pcs(c.line.totalQty)}</div>
                    </td>
                    <td>
                      {fabric.length ? (
                        <>
                          <div className={`${main} max-w-[12rem] truncate`} title={fabric[0].fabric || undefined}>
                            {fabric[0].fabric || (fabric[0].total ? 'All fabric' : 'Fabric')}
                          </div>
                          <div className={`${under} max-w-[14rem] truncate ${fabric[0].warn ? 'warn-text' : ''}`} title={fabric.map((r) => r.text).join('\n')}>
                            {fabric[0].text}
                            {fabric.length > 1 ? ` · +${fabric.length - 1} more` : ''}
                          </div>
                        </>
                      ) : (
                        <span className="text-muted-foreground text-[13px]">—</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap">
                      <div className={main}>{c.mo.due ? formatDate(c.mo.due) : '—'}</div>
                      {late && <span className="badge-danger mt-0.5 inline-block">Late</span>}
                    </td>
                    <td className="border-border bg-card sticky right-0 z-10 border-l">
                      <span className="flex items-center justify-end gap-1">
                        {first?.action && (
                          <button type="button" className={`${first.action.primary ? 'btn-primary' : 'btn-secondary'} h-8 whitespace-nowrap px-3 text-xs`} onClick={first.action.run}>
                            <first.action.icon size={14} /> {first.action.label}
                          </button>
                        )}
                        <button type="button" className="btn-ghost h-8 px-2" onClick={h.card} title="The work card: header, process forms, print" aria-label={`Open work card ${c.jobCardNumber}`}>
                          <ClipboardList size={14} />
                        </button>
                        <button type="button" className="btn-ghost h-8 px-2" onClick={() => h.sheet(null)} title="Open the work card's sheets" aria-label={`Open ${c.jobCardNumber}`}>
                          <ExternalLink size={14} />
                        </button>
                      </span>
                    </td>
                  </tr>

                  {expanded && (
                    <tr>
                      <td colSpan={COLS - 1} className="bg-secondary/40 !px-2 !pb-2 !pt-0">
                        {/* Kept on screen: as wide as the view, not the whole table, and staying put when it scrolls. */}
                        <div className="sticky left-2 grid max-w-[64rem] gap-2 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
                          <RowPanel icon={ListChecks} title="Stages" note={`${c.steps.filter((x) => !x.skipped).length} stages · cut ${pcs(c.cut)} · packed ${pcs(c.packed)} of ${pcs(c.line.totalQty)}`}>
                            <table className="subtable w-full">
                              <thead className="sticky top-0 z-10">
                                <tr>
                                  <th>Stage</th>
                                  <th>Done by</th>
                                  <th>Pieces</th>
                                </tr>
                              </thead>
                              <tbody>
                                {c.steps.map((x) => {
                                  const note = stripNote(x, x.kind === 'CUTTING' ? c.withCutters : 0)
                                  return (
                                    <tr key={x.id}>
                                      <td>
                                        <button type="button" className="text-foreground font-medium hover:underline" onClick={() => h.sheet(x.id)}>
                                          {x.name}
                                        </button>
                                      </td>
                                      <td className="text-muted-foreground">{x.execution === 'OUTSOURCED' ? (x.unit?.name ?? 'Outside unit') : x.department.name}</td>
                                      <td className={note.tone === 'warn' ? 'warn-text' : note.tone === 'here' ? 'text-foreground font-medium' : 'text-muted-foreground'}>{note.lines.join(' · ')}</td>
                                    </tr>
                                  )
                                })}
                              </tbody>
                            </table>
                          </RowPanel>
                          <div className="space-y-2">
                            <RowPanel icon={ListChecks} title="Next to do" note={todos.length ? `${todos.length} ${todos.length === 1 ? 'thing' : 'things'}` : undefined}>
                              {!todos.length ? (
                                <p className="text-muted-foreground px-3 py-2 text-xs">{c.state === 'DONE' ? 'Nothing left to do.' : 'Nothing waiting right now.'}</p>
                              ) : (
                                <ul className="divide-border divide-y">
                                  {todos.map((t) => (
                                    <li key={t.key} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
                                      <span className={`min-w-0 text-xs ${t.tone === 'warn' ? 'text-destructive' : t.tone === 'info' ? 'text-muted-foreground' : 'text-foreground'}`}>{t.text}</span>
                                      {t.action && (
                                        <button type="button" className={`${t.action.primary ? 'btn-primary' : 'btn-secondary'} h-7 px-2.5 text-xs`} onClick={t.action.run}>
                                          <t.action.icon size={13} /> {t.action.label}
                                        </button>
                                      )}
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </RowPanel>
                            {fabric.length > 0 && (
                              <RowPanel icon={Scissors} title="Fabric">
                                <ul className="divide-border divide-y">
                                  {fabric.map((r) => (
                                    <li key={r.key} className={`px-3 py-1.5 text-xs ${r.warn ? 'warn-text' : 'text-foreground'}`}>
                                      <span className="font-medium">{r.total ? 'All fabric' : r.fabric || 'Fabric'}</span>
                                      <span className="text-muted-foreground"> · </span>
                                      {r.text}
                                    </li>
                                  ))}
                                </ul>
                              </RowPanel>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="border-border bg-card sticky right-0 z-10 border-l" />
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

const LAYOUT_KEY = 'ld.transfers.jobCardsLayout'

/** The transfer form for one stage of a job card, once the job card is loaded. */
function SendLauncher({ jobCardId, stepId, onClose, onSaved }: { jobCardId: string; stepId: string; onClose: () => void; onSaved: (message: string, transferId: string) => void }) {
  const { detail, error } = useJobCard(jobCardId)
  if (detail) return <SendOnDialog flow={detail} fromStepId={stepId} onClose={onClose} onSaved={onSaved} />
  return (
    <FormFrame
      icon={Send}
      title="Process transfer"
      primary={
        <button type="button" className="btn-primary" disabled>
          <Send size={15} /> Send
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose}>
          Cancel
        </button>
      }
      error={error}
      onClose={onClose}
      width="max-w-4xl"
    >
      <div className="skeleton h-40 w-full rounded-xl" />
    </FormFrame>
  )
}

/** A job card whose order's stages are not loaded yet (GET /job-cards?show=nostages). */
interface Unstaged {
  id: string
  jobCardNumber: string
  moLine: { color: string; totalQty: number; style: { code: string } }
  mo: { id: string; moNumber: string; heldAt: string | null; so: { soNumber: string; customer: { name: string } } | null }
}

/**
 * Job cards the board cannot show yet: their order is released but its stages
 * are not loaded, so there is no route to draw. Each opens as a job card, and
 * its order is where Set up stages is. (Until 12 Nov 2026 the Job Cards list
 * showed these as "Stages not loaded".)
 */
function WaitingForStages({ search, refreshKey, onOpen }: { search: string; refreshKey: number; onOpen: (jobCardId: string) => void }) {
  const [rows, setRows] = useState<Unstaged[]>([])
  const [total, setTotal] = useState(0)
  // Closed by default: a to-do list for whoever sets up new orders, not part
  // of the board itself — with many of them it was crowding the real board
  // out of the page entirely (the owner, 17 Dec 2026: "make it understandable").
  const [shown, setShown] = useState(false)
  useEffect(() => {
    let alive = true
    const qs = new URLSearchParams({ show: 'nostages', page: '1', limit: '20' })
    if (search) qs.set('q', search)
    api
      .get<Paginated<Unstaged>>(`/production/job-cards?${qs}`)
      .then((r) => {
        if (!alive) return
        setRows(r.data)
        setTotal(r.pagination.total)
      })
      .catch(() => {
        // The board works without this list.
      })
    return () => {
      alive = false
    }
  }, [search, refreshKey])
  if (!rows.length) return null
  return (
    <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3">
      <button type="button" className="flex w-full items-start gap-1.5 text-left" onClick={() => setShown((s) => !s)} aria-expanded={shown}>
        <AlertCircle size={15} className="mt-0.5 shrink-0 text-amber-600" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="text-foreground block text-sm font-medium">
            {total === 1 ? '1 work card is' : `${total} work cards are`} waiting for their stages — not part of the board below
          </span>
          <span className="text-muted-foreground block text-xs">They join the board once their order&apos;s stages are set up: open the order and press Set up stages.</span>
        </span>
        <span className="text-muted-foreground mt-0.5 flex shrink-0 items-center gap-1 text-xs">
          {shown ? 'Hide the list' : 'Show the list'}
          {shown ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </span>
      </button>
      {shown && (
        <ul className="mt-2 ml-5 space-y-1.5 border-t border-amber-500/30 pt-2">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              <span className="text-primary font-mono">{r.jobCardNumber}</span>
              <span>
                {r.mo.moNumber}
                {moCustomer(r.mo) ? <span className="text-muted-foreground"> · {moCustomer(r.mo)}</span> : null}
              </span>
              <span>
                <span className="font-medium">{r.moLine.style.code}</span> · {r.moLine.color} · {pcs(r.moLine.totalQty)} pcs
              </span>
              {r.mo.heldAt && <span className="badge-warning">On hold</span>}
              <span className="ml-auto flex items-center gap-1.5">
                <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onClick={() => onOpen(r.id)} aria-label={`Open work card ${r.jobCardNumber}`}>
                  <ClipboardList size={13} /> Work card
                </button>
                <a href={`/production/orders?open=${r.mo.id}`} className="btn-secondary h-7 px-2.5 text-xs">
                  <ExternalLink size={13} /> Open order
                </a>
              </span>
            </li>
          ))}
          {total > rows.length && <p className="text-muted-foreground mt-1 text-xs">and {total - rows.length} more — search to find one.</p>}
        </ul>
      )}
    </div>
  )
}

export function BoardView({
  search,
  filters,
  refreshKey,
  onSaved,
}: {
  search: string
  /** The dropdowns: stage, needs, customerId, styleId, moId, due — only those set. */
  filters: Record<string, string>
  refreshKey: number
  onSaved: (message: string) => void
}) {
  const { rowsPerPage } = useAppSettings()
  const packCartons = usePackCartons()
  const [rows, setRows] = useState<BoardCard[] | null>(null)
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [showDone, setShowDone] = useState(false)
  // Board or rows: this viewer's own choice, kept on this computer.
  const [layout, setLayout] = useState<'board' | 'rows'>('board')
  useEffect(() => {
    try {
      if (localStorage.getItem(LAYOUT_KEY) === 'rows') setLayout('rows')
    } catch {
      // Without storage the board is shown.
    }
  }, [])
  const chooseLayout = (l: 'board' | 'rows') => {
    setLayout(l)
    try {
      localStorage.setItem(LAYOUT_KEY, l)
    } catch {
      // Not kept; the choice still holds until the page is left.
    }
  }
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<Open | null>(null)
  const [busy, setBusy] = useState(false)
  const latest = useRef(0)

  const filterQuery = new URLSearchParams(filters).toString()
  const filtered = filterQuery !== ''
  useEffect(() => setPage(1), [search, showDone, filterQuery])

  const load = useCallback(async () => {
    const ticket = ++latest.current
    setLoading(true)
    try {
      const qs = new URLSearchParams({ page: String(page), limit: String(rowsPerPage), show: showDone ? 'all' : 'open', ...Object.fromEntries(new URLSearchParams(filterQuery)) })
      if (search) qs.set('q', search)
      const res = await api.get<Paginated<BoardCard>>(`/production/board?${qs}`)
      if (ticket !== latest.current) return
      setRows(res.data)
      setTotal(res.pagination.total)
      setError(null)
    } catch (err) {
      if (ticket === latest.current) setError(err instanceof ApiError ? err.message : 'Could not load the work cards.')
    } finally {
      if (ticket === latest.current) setLoading(false)
    }
  }, [page, rowsPerPage, search, showDone, filterQuery])

  useEffect(() => {
    void load()
  }, [load, refreshKey])

  const saved = (message: string) => {
    setOpen(null)
    onSaved(message)
    void load()
  }
  const withTransfer = async (id: string, kind: 'count' | 'settle') => {
    try {
      const res = await api.get<{ data: TransferRow }>(`/production/transfers/${id}`)
      // Counting in at stitching on our own floor: the job card's sizes, so pieces made as another size can go in with the count.
      const t = res.data
      const atStitching = kind === 'count' && t.toStep.kind === 'STITCHING' && !t.vendor && !!t.jobCard
      const sizes = atStitching
        ? ((await api.get<{ data: JobCardDetail }>(`/production/job-cards/${t.jobCard!.id}`).catch(() => null))?.data.line?.sizes ?? null)
        : null
      setOpen(kind === 'count' ? { kind, transfer: t, sizes } : { kind, transfer: t })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not open that transfer.')
    }
  }
  const takeBack = async (item: Passed, reason: string) => {
    setBusy(true)
    try {
      const res = await api.post<{ message?: string }>(`/production/transfers/${item.id}/cancel`, { reason })
      saved(res.message ?? 'Taken back.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not take it back.')
      setOpen(null)
    } finally {
      setBusy(false)
    }
  }

  const handlers = (c: BoardCard): Handlers => ({
    sheet: (stepId) => setOpen({ kind: 'sheet', jobCardId: c.id, stepId }),
    card: () => setOpen({ kind: 'card', jobCardId: c.id }),
    send: (stepId) => setOpen({ kind: 'send', jobCardId: c.id, stepId }),
    count: (id) => void withTransfer(id, 'count'),
    settle: (id) => void withTransfer(id, 'settle'),
    takeBack: (item) => setOpen({ kind: 'takeBack', item }),
    intoGoods: () => window.location.assign(packCartons ? `/inventory/cartons?pack=${c.mo.id}` : `/inventory/finished-goods?mo=${c.mo.id}`),
    packCartons,
  })

  return (
    <div className="space-y-3 p-3 sm:p-4">
      {error && (
        <div className="border-destructive/40 bg-destructive/5 flex items-start gap-3 rounded-lg border p-3">
          <AlertCircle size={16} className="text-destructive mt-0.5 shrink-0" />
          <p className="text-destructive text-sm">{error}</p>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground flex items-start gap-1.5 text-xs">
          <Info size={13} className="mt-px shrink-0" aria-hidden />
          Each work card&apos;s stages in the route&apos;s order. Pieces always go to the next stage; click a stage to open its sheet.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <label className="text-muted-foreground flex items-center gap-2 text-xs">
            <input type="checkbox" className="accent-primary" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />
            Show finished work cards too
          </label>
          <div className="border-border bg-secondary hidden rounded-lg border p-0.5 md:inline-flex" role="group" aria-label="Show the work cards as">
            {(
              [
                ['board', 'Board', LayoutGrid],
                ['rows', 'Rows', Rows3],
              ] as const
            ).map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                aria-pressed={layout === key}
                onClick={() => chooseLayout(key)}
                className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs ${layout === key ? 'bg-card text-foreground font-semibold shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
              >
                <Icon size={13} /> {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {!filtered && <WaitingForStages search={search} refreshKey={refreshKey} onOpen={(jobCardId) => setOpen({ kind: 'card', jobCardId })} />}

      {loading && !rows ? (
        <div className="space-y-3">
          {[0, 1].map((i) => (
            <div key={i} className="skeleton h-40 w-full rounded-xl" />
          ))}
        </div>
      ) : !rows?.length ? (
        <p className="text-muted-foreground px-4 py-10 text-center text-sm">
          {search || filtered
            ? 'No work card matches that search and these filters.'
            : 'No work card is in production. Once an order’s stages are loaded, its work cards show here with their route.'}
        </p>
      ) : layout === 'rows' ? (
        <>
          <div className="hidden md:block">
            <RowsTable rows={rows} handlers={handlers} />
          </div>
          <div className="space-y-3 md:hidden">
            {rows.map((c) => (
              <BoardRow key={c.id} c={c} h={handlers(c)} />
            ))}
          </div>
        </>
      ) : (
        rows.map((c) => <BoardRow key={c.id} c={c} h={handlers(c)} />)
      )}
      {total > rowsPerPage && <Pagination page={page} pages={Math.ceil(total / rowsPerPage) || 1} onPageChange={setPage} busy={loading} />}

      {open?.kind === 'sheet' && (
        <SheetView
          jobCardId={open.jobCardId}
          stepId={open.stepId}
          onClose={() => {
            setOpen(null)
            void load()
          }}
          onChanged={(m) => m && onSaved(m)}
        />
      )}
      {open?.kind === 'card' && (
        <JobCardView
          jobCardId={open.jobCardId}
          onClose={() => {
            setOpen(null)
            void load()
          }}
          onChanged={(m) => m && onSaved(m)}
        />
      )}
      {open?.kind === 'send' && (
        <SendLauncher
          jobCardId={open.jobCardId}
          stepId={open.stepId}
          onClose={() => setOpen(null)}
          onSaved={(m, transferId) => {
            saved(m)
            if (transferId) window.open(`/print/transfer/${transferId}`, '_blank', 'noopener')
          }}
        />
      )}
      {open?.kind === 'count' && (
        <CountInDialog transfer={open.transfer as unknown as FlowTransfer} moNumber={open.transfer.mo.moNumber} moId={open.transfer.mo.id} sizes={open.sizes ?? null} onClose={() => setOpen(null)} onSaved={saved} />
      )}
      {open?.kind === 'settle' && <SettleDialog transfer={open.transfer as unknown as FlowTransfer} onClose={() => setOpen(null)} onSaved={saved} />}
      {open?.kind === 'takeBack' && (
        <ReasonDialog
          title={`Take back ${open.item.transferNumber}?`}
          description={`The ${pcs(open.item.pcs)} pcs go back to ${open.item.from}, as if never sent. From there, send them on to the next stage in order. Refused if ${open.item.to} has already worked on them.`}
          confirmLabel="Take it back"
          danger
          busy={busy}
          onCancel={() => setOpen(null)}
          onConfirm={(reason) => void takeBack(open.item, reason)}
        />
      )}
    </div>
  )
}
