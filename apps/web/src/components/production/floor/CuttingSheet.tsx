'use client'

import { useEffect, useState } from 'react'
import { AlertTriangle, BadgeCheck, Ban, Boxes, CalendarDays, FileSpreadsheet, PackageOpen, Pencil, Printer, Ruler, Scissors, Send, Users } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { ActionMenu, type RowAction } from '@/components/tables/ActionMenu'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { SheetFigures, SheetHeader, SizeTable } from './SheetHeader'
import { cardFabrics } from './workCardFacts'
import { NextSteps, type NextStep } from './NextSteps'
import { CutterIssueDialog } from './CutterIssueDialog'
import { ReceiveCutDialog } from './ReceiveCutDialog'
import { LayFabricDialog } from './LayFabricDialog'
import { SendOnDialog } from './SendOnDialog'
import { ConfirmStickersDialog } from './ConfirmStickersDialog'
import { MoDetailsDialog } from '../MoDetailsDialog'
import { fabricName, fabricQty, fabricRecordLines, pcs, type FlowStep, type JobCardCutting, type JobCardDetail, type SheetIntent } from './types'

/**
 * The cutting sheet of one job card: what the order wants by size, what has
 * been issued to each cutting contractor and received back cut, the bundles
 * and their stickers, and — as the paper sheet had it — each day's pieces in
 * (cut) and out (sent to the next department), size by size.
 *
 * Laid out like a standard ERP form (19 Dec 2026, the owner): the figures in
 * tiles, the next action, the work card's details, then the sizes, the
 * contractors' lays (a table, each lay's main button with the rest in its ⋯
 * menu) and the day-by-day register as tabs.
 */

type Open =
  | { kind: 'issue'; replace?: NonNullable<SheetIntent['replace']> }
  /** Confirm the stickers by scanning them once stuck on (Step 1, 24 Dec 2026). */
  | { kind: 'confirm' }
  /** Its one Receive cut window: by roll, in total, or with other colours cut together (ReceiveCutDialog). */
  | { kind: 'receive'; issue: JobCardCutting }
  | { kind: 'send' }
  | { kind: 'cancel'; issue: JobCardCutting }
  /** A lay still with its contractor, its details put right: lot no., fabric given, layers… */
  | { kind: 'edit'; issue: JobCardCutting }
  /** A received lay's fabric put right: given, used, waste. */
  | { kind: 'fabric'; issue: JobCardCutting }
  /** The order's dates and note, from "No due date · Set it". */
  | { kind: 'details' }

/** What the order's cutting knows of its fabric (GET /production/orders/:id/cutting), as much as this sheet needs. */
interface PrepFabric {
  itemId: string
  code: string
  name: string
  color: string | null
  uom: string | null
  fabric: boolean
  issued: number
  withCutters: number
  free: number
}
interface CutPrep {
  fabrics: PrepFabric[]
  lines: Array<{ id: string; ownFabrics: string[] | null; ownFabricCodes: string[] }>
  /** Cutting done by a job worker (job work Part 6): its Job Work Out orders, each with the fabric its challans took. */
  outside?: { jobWorker: { id: string; name: string } | null; orders: Array<{ id: string; orderNumber: string; fabrics: PrepFabric[] }> } | null
}
const colourKey = (c: string) => c.trim().toLowerCase()
const m3 = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 })

const openWindow = (url: string) => window.open(url, '_blank', 'noopener')
const day = (iso: string) => iso.slice(0, 10)

export function CuttingSheet({ d, step, onChanged, intent }: { d: JobCardDetail; step: FlowStep; onChanged: (message: string) => void; intent?: SheetIntent }) {
  const [open, setOpen] = useState<Open | null>(intent?.replace ? { kind: 'issue', replace: intent.replace } : null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<'sizes' | 'lays' | 'days'>('sizes')
  const live =!['DRAFT', 'CLOSED'].includes(d.mo.status) && !d.mo.held
  const mayCreate = can('production', 'create') && live
  const sizes = d.line?.sizes ?? []
  const fig = (sizeId: string) => d.sizeFigures[sizeId]?.find((f) => f.stepId === step.id)
  const withCutters = (sizeId: string) => d.cuttings.filter((c) => c.status === 'IN_PROGRESS').reduce((s, c) => s + Number(c.plannedBreakup?.[sizeId] ?? 0), 0)
  const f = step.figures
  const next = step.next ? d.steps.find((s) => s.id === step.next!.id) : null

  // The order's fabric, as the store gave it: what this colour is cut from, and how much is free to give (22 Dec 2026).
  const [prep, setPrep] = useState<CutPrep | null>(null)
  useEffect(() => {
    let on = true
    api
      .get<{ data: CutPrep }>(`/production/orders/${d.mo.id}/cutting`)
      .then((r) => on && setPrep(r.data))
      .catch(() => on && setPrep(null))
    return () => {
      on = false
    }
  }, [d])
  const prepLine = prep?.lines.find((l) => l.id === d.card.moLineId)
  const colour = d.line?.color ?? ''
  // This colour's fabric, read the same way the printed sheet reads it (workCardFacts).
  const cardFabric = cardFabrics(prep, d)
  const fabricsHere = cardFabric.here
  const fabricCodes = cardFabric.codes
  const givenHere = d.cuttings.filter((c) => c.status !== 'CANCELLED').reduce((s, c) => s + Number(c.fabricIssued ?? 0), 0)
  const stillNeeded = d.card.meters != null ? Math.max(0, d.card.meters - givenHere) : null

  // The paper's grid: each day's pieces in (cut) and out (sent on), by size. Opening stock placed at cutting
  // (spec 2026-12-15 §7) came in cut, before the ERP: it is "in" on its opening date, signed "Opening stock".
  const entries = d.log.filter((e) => e.stepId === step.id)
  const inOf = entries.filter((e) => (e.type === 'CUT' || e.type === 'OPENING') && e.qty > 0)
  const opening = inOf.some((e) => e.type === 'OPENING')
  const outOf = entries.filter((e) => (e.type === 'DISPATCH' || e.type === 'EXCESS') && e.bucket === 'DONE' && e.qty < 0)
  const days = [...new Set([...inOf, ...outOf].map((e) => day(e.date)))].sort()
  const sumOf = (list: typeof entries, date: string, sizeId: string) => list.filter((e) => day(e.date) === date && e.sizeId === sizeId).reduce((s, e) => s + Math.abs(e.qty), 0)
  const signOf = (date: string) =>
    [...new Set([...inOf, ...outOf].filter((e) => day(e.date) === date).map((e) => (e.type === 'OPENING' ? 'Opening stock' : (e.contractor ?? e.person ?? e.by))))].join(', ')

  const cancel = async (issue: JobCardCutting, reason: string) => {
    setBusy(true)
    setError(null)
    try {
      // A colour laid with others is undone with the whole lay, every colour together (docs/16 §23).
      const res = issue.layGroup
        ? await api.post<{ message?: string }>('/production/cutting/lay-groups/undo', { code: issue.layGroup, reason })
        : await api.post<{ message?: string }>(`/production/cutting/${issue.id}/cancel`, { reason })
      setOpen(null)
      onChanged(res.message ?? 'Cancelled.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not cancel it.')
      setOpen(null)
    } finally {
      setBusy(false)
    }
  }

  // Bundles whose sticker is not confirmed yet (Step 1): they are scanned before they can be sent.
  const toConfirm = d.bundles.filter((b) => !b.cancelled && !b.confirmed).length
  const done = (message: string) => {
    setOpen(null)
    onChanged(message)
  }

  // What waits on the cutting sheet, each with the button that does it.
  const toMake = d.line?.totalQty ?? 0
  const out = d.cuttings.filter((c) => c.status === 'IN_PROGRESS')
  const left = Math.max(0, toMake - (f?.completed ?? 0) - out.reduce((s, c) => s + c.plannedPieces, 0))
  const steps: NextStep[] = []
  // Cut by a job worker: the fabric goes on its Job Work Out challan, not on our requisition.
  const away = prep?.outside ?? null
  const awaySent = !!away?.orders.some((o) => o.fabrics.some((x) => x.issued > 0))
  const mayIssue = away ? awaySent : d.materials.issued
  if (away) {
    steps.push({
      key: 'outside',
      tone: awaySent ? undefined : 'warn',
      text: awaySent
        ? `Cut outside by ${away.jobWorker?.name ?? 'the job worker'}: record each lay they cut against ${away.orders.map((o) => o.orderNumber).join(', ')}, then receive the cut pieces here as bundles.`
        : `Cut outside by ${away.jobWorker?.name ?? 'the job worker'}. Send the fabric on Job Work Out first (the order's Job work tab); the cut pieces are then received here.`,
    })
  } else if (!d.materials.issued) {
    steps.push({
      key: 'materials',
      tone: 'warn',
      text: `${d.mo.moNumber}'s materials have not been issued yet${
        d.materials.requisitions.length
          ? ` (${d.materials.requisitions.map((r) => `${r.mrNumber}: ${r.issued ? 'issued' : r.status === 'APPROVED' ? 'approved, not issued' : 'waiting approval'}`).join('; ')})`
          : ' — no requisition raised'
      }. Cutting starts once the store issues them.`,
    })
  }
  if (left > 0 && f?.state !== 'DONE') {
    const unit = fabricsHere[0]?.uom ?? 'm'
    const free = fabricsHere.reduce((s, x) => s + x.free, 0)
    const issuedToOrder = fabricsHere.reduce((s, x) => s + x.issued, 0)
    const others = fabricsHere.filter((x) => x.color && colour && colourKey(x.color) !== colourKey(colour))
    steps.push({
      key: 'issue',
      text: (
        <>
          {pcs(left)} pcs still to issue for cutting
          {prep && (
            <span className="text-muted-foreground mt-1 block text-[13px]">
              {fabricsHere.length ? (
                <>
                  Fabric <b className="text-foreground font-semibold">{fabricsHere.map((x) => x.code).join(', ')}</b>
                  {stillNeeded != null && (
                    <>
                      {' · '}this colour needs <b className="text-foreground font-semibold">{m3(stillNeeded)} {unit}</b>
                    </>
                  )}
                  {' · '}free to give <b className={free < (stillNeeded ?? 0) ? 'warn-text font-semibold' : 'text-foreground font-semibold'}>{m3(free)} {unit}</b> of {m3(issuedToOrder)} {unit} issued to the order
                  {free < (stillNeeded ?? 0) && <span className="warn-text block">Not enough fabric free: issue more from the store before cutting all of it.</span>}
                </>
              ) : (
                <span className="warn-text">{prepLine?.ownFabricCodes.length ? `${prepLine.ownFabricCodes.join(', ')} not issued to the order yet` : 'No fabric issued to the order yet'}: issue it from the store first.</span>
              )}
              {others.length > 0 && (
                <span className="warn-text block">
                  {others.map((x) => x.code).join(', ')} is {others[0].color}&apos;s fabric, and this is {colour}. Set the BOM&apos;s fabric by colour if this is not meant.
                </span>
              )}
            </span>
          )}
        </>
      ),
      actions: mayCreate
        ? [{ label: away ? `Lay with ${away.jobWorker?.name ?? 'the job worker'}` : 'Issue to cutting contractor', icon: Scissors, primary: true, disabled: !mayIssue, onClick: () => setOpen({ kind: 'issue' }) }]
        : [],
    })
  }
  /** The batches received against an issue so far (not those taken back). */
  const batchesOf = (issueId: string) => d.cuttings.filter((x) => x.receiptOfId === issueId && x.status === 'COMPLETED')
  for (const c of out) {
    const got = batchesOf(c.id)
    const gotPieces = got.reduce((s, x) => s + x.actualPieces, 0)
    steps.push({
      key: c.id,
      tone: 'info',
      // What the Edit beside it changes shows here too: its lot no. and the fabric given.
      text: (
        <>
          {pcs(c.plannedPieces)} pcs {got.length ? 'still ' : ''}with <span className="text-foreground font-medium">{c.cutterName ?? 'a contractor'}</span> on {c.cutOrderNumber}, issued {formatDate(c.cutDate)}
          {got.length ? (
            <>
              {' '}
              · <span className="text-foreground font-medium">{pcs(gotPieces)} received</span> so far in {got.length} {got.length === 1 ? 'batch' : 'batches'}
            </>
          ) : null}
          {c.lotNo ? (
            <>
              {' '}
              · lot <span className="text-foreground font-medium">{c.lotNo}</span>
            </>
          ) : null}
          {c.fabricIssued != null ? (
            <>
              {' '}
              · <span className="text-foreground font-medium">{fabricQty(Number(c.fabricIssued), c.fabricItem?.uom?.symbol ?? '')}</span> fabric given
            </>
          ) : null}{' '}
          — receive them when cut
        </>
      ),
      actions: [
        // One way to receive (23 Dec 2026, the owner): the window lists the rolls handed over, or asks the fabric
        // used in total when none were; several colours cut together are added from inside it.
        ...(mayCreate ? [{ label: 'Receive cut', icon: PackageOpen, primary: true, onClick: () => setOpen({ kind: 'receive', issue: c }) }] : []),
        // Until it comes back cut: a lot no. or fabric given left off at issue is added here.
        ...(can('production', 'edit') ? [{ label: 'Edit', icon: Pencil, onClick: () => setOpen({ kind: 'edit', issue: c }) }] : []),
      ],
    })
  }
  if ((f?.waiting ?? 0) > 0 && next) {
    steps.push({
      key: 'send',
      text: `${pcs(f!.waiting)} pcs cut and ready to send on to ${next.name}${next.execution === 'OUTSOURCED' ? ' (outside unit)' : ''}`,
      actions: mayCreate ? [{ label: `Send to ${next.name}`, icon: Send, primary: true, onClick: () => setOpen({ kind: 'send' }) }] : [],
    })
  }
  const idle = f?.state === 'DONE' ? `All ${pcs(toMake)} pcs cut and sent to ${next?.name ?? 'the next stage'}.` : 'Nothing waiting at cutting right now.'

  // The cutting contractors' lays, a row each: what each column says.
  const lays = d.cuttings.filter((c) => c.status !== 'CANCELLED').length
  /** Its sizes: issued, or cut of issued once received. */
  const sizeText = (c: JobCardCutting) => {
    const planned = c.plannedBreakup ?? {}
    const actual = c.sizeBreakup ?? {}
    return sizes
      .filter((z) => planned[z.id] || actual[z.id])
      .map((z) => (c.status === 'COMPLETED' ? `${z.code} ${actual[z.id] ?? 0}/${planned[z.id] ?? 0}` : `${z.code} ${planned[z.id] ?? 0}`))
      .join(' · ')
  }
  const layPieces = (c: JobCardCutting) => {
    if (c.receiptOfId) return `Batch of ${pcs(c.actualPieces)} pcs`
    const got = batchesOf(c.id).reduce((s, x) => s + x.actualPieces, 0)
    if (c.status === 'IN_PROGRESS' && got) return `${pcs(c.plannedPieces)} pcs still with cutter · ${pcs(got)} received`
    return c.status === 'COMPLETED' ? `Cut ${pcs(c.actualPieces)} of ${pcs(c.plannedPieces)} issued` : `${pcs(c.plannedPieces)} pcs issued`
  }
  /** Lot, ratio, layers, bundles, a lay with other colours. */
  const layNotes = (c: JobCardCutting) =>
    [
      c.lotNo ? `lot ${c.lotNo}` : null,
      c.ratio ? `ratio ${c.ratio}` : null,
      Number(c.noOfLayers) > 0 ? `${Number(c.noOfLayers)} layers` : null,
      c._count.bundles ? `${c._count.bundles} bundles` : null,
      c.layGroup ? `laid with other colours, lay ${c.layGroup}` : null,
      c.receiptOfId ? `received against ${d.cuttings.find((x) => x.id === c.receiptOfId)?.cutOrderNumber ?? 'its issue'}` : null,
    ]
      .filter(Boolean)
      .join(' · ')
  /** Its fabric: which, given, used and waste — and, once received, left over with the contractor or more used than given. */
  const layFabric = (c: JobCardCutting) => {
    const unit = c.fabricItem?.uom?.symbol ?? ''
    const leftOver = c.status === 'COMPLETED' && c.fabricIssued != null ? Math.round((Number(c.fabricIssued) - Number(c.fabricUsed ?? 0) - Number(c.wastage ?? 0)) * 1000) / 1000 : null
    const amounts = [
      c.fabricIssued != null ? `${fabricQty(Number(c.fabricIssued), unit)} given` : null,
      c.status === 'COMPLETED' && c.fabricUsed != null ? `${Number(c.fabricUsed)} used, ${Number(c.wastage ?? 0)} waste` : null,
    ].filter(Boolean)
    if (!c.fabricItem && !amounts.length) return <span className="text-muted-foreground">—</span>
    return (
      <>
        {c.fabricItem && (
          <div className="text-foreground max-w-[16rem] truncate font-medium" title={fabricName(c.fabricItem)}>
            {fabricName(c.fabricItem)}
          </div>
        )}
        {amounts.length > 0 && <div className="text-muted-foreground">{amounts.join(' · ')}</div>}
        {leftOver ? (
          <div className="warn-text font-semibold">{leftOver > 0 ? `${fabricQty(leftOver, unit)} left over` : `${fabricQty(-leftOver, unit)} more used than given`}</div>
        ) : leftOver === 0 ? (
          <div className="text-muted-foreground">All accounted for</div>
        ) : c.status === 'COMPLETED' && c.fabricIssued == null && Number(c.fabricUsed ?? 0) > 0 ? (
          <div className="warn-text">Fabric given not recorded</div>
        ) : null}
      </>
    )
  }
  /** Receive cut, the lay's main button while it is with its contractor; everything else in its ⋯ menu. */
  const layButtons = (c: JobCardCutting) => {
    const withThem = c.status === 'IN_PROGRESS'
    const menu: RowAction[] = [
      // Until it comes back cut: its lot no., fabric given, layers, contractor… put right.
      ...(can('production', 'edit') && withThem ? [{ key: 'edit', label: 'Edit issue details', icon: <Pencil size={14} />, onClick: () => setOpen({ kind: 'edit', issue: c }) }] : []),
      ...(can('production', 'edit') && d.mo.status !== 'CLOSED' && c.status === 'COMPLETED'
        ? [{ key: 'fabric', label: 'Fabric given, used, waste', icon: <Ruler size={14} />, onClick: () => setOpen({ kind: 'fabric', issue: c }) }]
        : []),
      // The issue's Cutting Sheet, for the cutter to fill in by hand while pieces are still to come (24 Dec 2026: one
      // standard document, the lay sheet folded in).
      ...(!c.receiptOfId && (c.status === 'PENDING' || withThem)
        ? [{ key: 'sheet', label: 'Print cutting sheet', icon: <FileSpreadsheet size={14} />, onClick: () => openWindow(`/print/sheet/${d.card.id}?step=${step.id}&issue=${c.id}`) }]
        : []),
      ...(c._count.bundles > 0 ? [{ key: 'stickers', label: 'Print bundle stickers', icon: <Boxes size={14} />, onClick: () => openWindow(`/print/bundles?mo=${d.mo.id}&cutting=${c.id}`) }] : []),
      ...(c.status === 'COMPLETED' ? [{ key: 'print', label: 'Print the lay', icon: <Printer size={14} />, onClick: () => openWindow(`/print/cutting/${c.id}`) }] : []),
      ...(can('production', 'edit') && live && c.status !== 'CANCELLED'
        ? [{ key: 'cancel', label: c.layGroup ? 'Undo the lay, every colour' : withThem && batchesOf(c.id).length ? 'Close: nothing more to come' : c.receiptOfId ? 'Take this batch back' : 'Cancel the issue', icon: <Ban size={14} />, danger: true, onClick: () => setOpen({ kind: 'cancel', issue: c }) }]
        : []),
    ]
    return (
      <>
        {mayCreate && withThem && (
          <button type="button" className="btn-secondary h-8 whitespace-nowrap px-3 text-xs" onClick={() => setOpen({ kind: 'receive', issue: c })}>
            <PackageOpen size={13} /> Receive cut
          </button>
        )}
        {menu.length > 0 && <ActionMenu label={`${c.cutOrderNumber} actions`} items={menu} />}
      </>
    )
  }

  return (
    <>
      {error && (
        <div className="border-destructive/40 bg-destructive/5 flex items-start gap-3 rounded-lg border p-3">
          <AlertTriangle size={16} className="text-destructive mt-0.5 shrink-0" />
          <p className="text-destructive text-sm">{error}</p>
        </div>
      )}
      {/* Figures, then what to do, then the work card's details, then the rest in tabs (19 Dec 2026, the owner). */}
      <SheetFigures d={d} step={step} />

      <NextSteps items={steps} idle={idle} />

      <SheetHeader d={d} step={step} fabricCodes={fabricCodes} fabricUnit={cardFabric.unit} fabricColours={cardFabric.colours} onSetDue={can('production', 'edit') && live ? () => setOpen({ kind: 'details' }) : undefined}
        onEdit={can('production', 'edit') && live ? () => setOpen({ kind: 'details' }) : undefined}
      />

      <section className="border-border bg-card rounded-xl border">
        <div className="border-border/70 flex flex-wrap items-center justify-between gap-x-3 border-b px-2">
          <div className="-mb-px flex gap-1 overflow-x-auto" role="tablist" aria-label="Cutting sheet">
            {(
              [
                // A shorter name on a phone, so the three fit across.
                ['sizes', 'Size-wise status', 'Sizes', Scissors],
                ['lays', `Cutting contractors (${lays})`, `Contractors (${lays})`, Users],
                ['days', 'Day-by-day register', 'Day by day', CalendarDays],
              ] as const
            ).map(([key, label, short, Icon]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => setTab(key)}
                aria-label={label}
                className={`flex items-center gap-1.5 whitespace-nowrap border-b-2 px-2.5 py-2.5 text-[13px] font-medium transition-colors sm:px-3 sm:text-sm ${
                  tab === key ? 'border-primary text-primary' : 'text-muted-foreground hover:text-foreground border-transparent'
                }`}
              >
                <Icon size={15} className="hidden sm:block" /> <span className="sm:hidden">{short}</span>
                <span className="hidden sm:inline">{label}</span>
              </button>
            ))}
          </div>
          {d.bundles.length > 0 && (
            <div className="flex items-center gap-1">
              <button type="button" className="btn-ghost my-1.5 h-7 px-2.5 text-xs" onClick={() => openWindow(`/print/bundles?mo=${d.mo.id}&line=${d.card.moLineId}`)}>
                <Boxes size={13} /> All {d.bundles.length} bundle stickers
              </button>
              {mayCreate && (
                <button type="button" className={`my-1.5 h-7 px-2.5 text-xs ${toConfirm ? 'btn-secondary' : 'btn-ghost'}`} onClick={() => setOpen({ kind: 'confirm' })}>
                  <BadgeCheck size={13} /> {toConfirm ? `Confirm stickers (${toConfirm} to scan)` : 'Stickers confirmed'}
                </button>
              )}
            </div>
          )}
        </div>

        <div className="p-3 sm:p-4" role="tabpanel">
          {tab === 'sizes' && (
            <SizeTable
              d={d}
              rows={[
                { label: 'Order qty', of: (id) => sizes.find((z) => z.id === id)?.qty ?? 0 },
                { label: 'With contractors', of: withCutters, tone: 'muted' },
                { label: 'Cut', of: (id) => fig(id)?.completed ?? 0, tone: 'primary' },
                { label: `Sent to ${next?.name ?? 'next'}`, of: (id) => fig(id)?.sentOn ?? 0 },
                // Cut and back from the contractor, not yet sent to the next stage. Was
                // "At cutting now", which read as "being cut" — those are With contractors.
                { label: 'Cut, waiting to send', of: (id) => fig(id)?.waiting ?? 0, tone: 'warn' },
              ]}
            />
          )}

          {tab === 'lays' &&
            (!d.cuttings.length ? (
              <p className="text-muted-foreground text-sm">Nothing issued for cutting yet. Issue sizes to a cutting contractor to start.</p>
            ) : (
              <div className="space-y-3">
                {/*
                 * The job card's fabric, all lays together: given, used, wasted, and what is left over with whom —
                 * fabric by fabric (each design and colour its own line), with the unit's total after two or more.
                 */}
                {fabricRecordLines(d.fabric).map((r) => (
                  <p
                    key={r.key}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs ${r.warn ? 'warn-text border-amber-500/40 bg-amber-500/5' : 'border-border text-muted-foreground'}`}
                  >
                    <span className="text-foreground font-semibold">{r.total ? 'All fabric: ' : 'Fabric: '}</span>
                    {r.fabric && <span className="text-foreground font-medium">{r.fabric} — </span>}
                    {r.text}
                  </p>
                ))}

                {/* A desk: one row a lay. */}
                <div className="border-border hidden overflow-x-auto rounded-lg border md:block">
                  <table className="data-table w-full">
                    <thead>
                      <tr className="bg-secondary">
                        <th>Lay no.</th>
                        <th>Contractor</th>
                        <th>Dates</th>
                        <th>Pieces</th>
                        <th>Fabric</th>
                        <th>Status</th>
                        <th aria-label="Actions" />
                      </tr>
                    </thead>
                    <tbody>
                      {d.cuttings.map((c) => (
                        <tr key={c.id} className={c.status === 'CANCELLED' ? 'opacity-60' : ''}>
                          <td className="align-top">
                            <div className="font-mono text-xs font-semibold">{c.cutOrderNumber}</div>
                            {layNotes(c) && <div className="text-muted-foreground mt-0.5 text-[11px]">{layNotes(c)}</div>}
                          </td>
                          <td className="text-foreground align-top text-sm font-medium">{c.cutterName ?? '—'}</td>
                          <td className="whitespace-nowrap align-top text-xs">
                            Issued {formatDate(c.cutDate)}
                            {c.status === 'COMPLETED' && <div className="text-muted-foreground">Received {formatDate(c.updatedAt)}</div>}
                          </td>
                          <td className="align-top text-xs">
                            <div className="text-foreground text-sm font-semibold tabular-nums">{layPieces(c)}</div>
                            {sizeText(c) && <div className="text-muted-foreground mt-0.5 tabular-nums">{sizeText(c)}</div>}
                          </td>
                          <td className="align-top text-xs">{layFabric(c)}</td>
                          <td className="align-top">
                            <LayStatus c={c} />
                          </td>
                          <td className="align-top">
                            <div className="flex items-center justify-end gap-1">{layButtons(c)}</div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* A phone: a card a lay. */}
                <ul className="space-y-2 md:hidden">
                  {d.cuttings.map((c) => (
                    <li key={c.id} className={`border-border bg-card rounded-lg border p-3 ${c.status === 'CANCELLED' ? 'opacity-60' : ''}`}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-mono text-xs font-semibold">{c.cutOrderNumber}</div>
                          <div className="text-foreground text-sm font-medium">{c.cutterName ?? '—'}</div>
                        </div>
                        <LayStatus c={c} />
                      </div>
                      <div className="mt-2 space-y-1 text-xs">
                        <div className="text-foreground font-semibold tabular-nums">{layPieces(c)}</div>
                        {sizeText(c) && <div className="text-muted-foreground tabular-nums">{sizeText(c)}</div>}
                        <div className="text-muted-foreground">
                          Issued {formatDate(c.cutDate)}
                          {c.status === 'COMPLETED' ? ` · received ${formatDate(c.updatedAt)}` : ''}
                        </div>
                        {layNotes(c) && <div className="text-muted-foreground">{layNotes(c)}</div>}
                        <div>{layFabric(c)}</div>
                      </div>
                      <div className="mt-2 flex items-center justify-end gap-1">{layButtons(c)}</div>
                    </li>
                  ))}
                </ul>
              </div>
            ))}

          {tab === 'days' && (
            <>
              <p className="text-muted-foreground mb-2 text-xs">{opening ? 'Each day: in (cut, or opening stock) and out (sent on), size by size.' : 'Each day: in (cut) and out (sent on), size by size.'}</p>
              {!days.length ? (
                <p className="text-muted-foreground text-sm">Nothing cut yet.</p>
              ) : (
                <div className="border-border overflow-x-auto rounded-lg border">
                  <table className="data-table w-full">
                    <thead>
                      <tr className="bg-secondary">
                        <th rowSpan={2}>Size</th>
                        {days.map((dt) => (
                          <th key={dt} colSpan={2} style={{ textAlign: 'center' }} className="whitespace-nowrap">
                            {formatDate(dt)}
                          </th>
                        ))}
                      </tr>
                      <tr className="bg-secondary">
                        {days.map((dt) => (
                          <th key={dt} colSpan={2} className="p-0">
                            <div className="grid grid-cols-2 text-[11px]">
                              <span className="text-center">In</span>
                              <span className="text-center">Out</span>
                            </div>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {sizes.map((z) => (
                        <tr key={z.id}>
                          <td className="text-xs font-medium">{z.code}</td>
                          {days.map((dt) => {
                            const i = sumOf(inOf, dt, z.id)
                            const o = sumOf(outOf, dt, z.id)
                            return (
                              <td key={dt} colSpan={2} className="p-0">
                                <div className="grid grid-cols-2 text-xs tabular-nums">
                                  <span className="text-center">{i ? pcs(i) : ''}</span>
                                  <span className="text-center">{o ? pcs(o) : ''}</span>
                                </div>
                              </td>
                            )
                          })}
                        </tr>
                      ))}
                      <tr className="bg-secondary">
                        <td className="text-xs font-medium">Sign</td>
                        {days.map((dt) => (
                          <td key={dt} colSpan={2} className="text-muted-foreground text-center text-[11px]">
                            {signOf(dt)}
                          </td>
                        ))}
                      </tr>
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      </section>

      {open?.kind === 'issue' && <CutterIssueDialog d={d} replaces={open.replace} onClose={() => setOpen(null)} onSaved={done} />}
      {open?.kind === 'confirm' && (
        <ConfirmStickersDialog
          moId={d.mo.id}
          title={`${d.mo.moNumber} · ${d.card.jobCardNumber}`}
          bundles={d.bundles}
          onClose={(n) => (n ? done(`${n} ${n === 1 ? 'sticker' : 'stickers'} confirmed.`) : setOpen(null))}
        />
      )}
      {open?.kind === 'edit' && <MoDetailsDialog moId={d.mo.id} issueId={open.issue.id} onClose={() => setOpen(null)} onSaved={done} />}
      {open?.kind === 'details' && <MoDetailsDialog moId={d.mo.id} onClose={() => setOpen(null)} onSaved={done} />}
      {open?.kind === 'fabric' && <LayFabricDialog lay={open.issue} onClose={() => setOpen(null)} onSaved={done} />}
      {open?.kind === 'receive' && (
        <ReceiveCutDialog
          d={d}
          issue={open.issue}
          onClose={() => setOpen(null)}
          onSaved={(message, cuttingIds) => {
            done(message)
            openWindow(`/print/bundles?mo=${d.mo.id}&cutting=${cuttingIds.join(',')}`)
          }}
        />
      )}
      {open?.kind === 'send' && (
        <SendOnDialog
          flow={d}
          fromStepId={step.id}
          onClose={() => setOpen(null)}
          onSaved={(message, transferId) => {
            done(message)
            if (transferId) openWindow(`/print/transfer/${transferId}`)
          }}
        />
      )}
      {open?.kind === 'cancel' && (
        <ReasonDialog
          title={
            open.issue.layGroup
              ? `Undo lay ${open.issue.layGroup}, every colour?`
              : open.issue.status === 'IN_PROGRESS' && batchesOf(open.issue.id).length
                ? `Close ${open.issue.cutOrderNumber}: nothing more to come?`
                : open.issue.receiptOfId
                  ? `Take back batch ${open.issue.cutOrderNumber}?`
                  : `Cancel ${open.issue.cutOrderNumber}?`
          }
          description={
            open.issue.layGroup
              ? 'It was laid with other colours of the order: every colour of it is undone together, its bundles cancelled and every roll given back what it held — refused once any has moved on.'
              : open.issue.status === 'IN_PROGRESS' && batchesOf(open.issue.id).length
                ? `The ${pcs(open.issue.plannedPieces)} pcs still with ${open.issue.cutterName ?? 'the contractor'} are not coming: they go back to be issued again, and any rolls still with them go back to the cutting department. The batches already received stay as they are.`
                : open.issue.status === 'IN_PROGRESS'
                  ? 'The pieces issued to the contractor are no longer to be cut by them.'
                  : open.issue.receiptOfId
                    ? 'Its pieces come off the cut count and its bundles go with them — refused once any has been sent on. While its issue is still open, the pieces are with the contractor again on it.'
                    : 'Its pieces come off the cut count and its bundles go with them — refused once any has been sent on.'
          }
          confirmLabel={open.issue.status === 'IN_PROGRESS' && batchesOf(open.issue.id).length ? 'Close it' : 'Cancel it'}
          danger
          busy={busy}
          onCancel={() => setOpen(null)}
          onConfirm={(reason) => void cancel(open.issue, reason)}
        />
      )}
    </>
  )
}

/** A lay's status, in words. */
function LayStatus({ c }: { c: JobCardCutting }) {
  return (
    <span className={`whitespace-nowrap ${c.status === 'IN_PROGRESS' ? 'badge-warning' : c.status === 'COMPLETED' ? 'badge-success' : 'badge-neutral'}`}>
      {c.status === 'IN_PROGRESS' ? 'With contractor' : c.status === 'COMPLETED' ? 'Received' : c.status === 'PENDING' ? 'Pending' : 'Cancelled'}
    </span>
  )
}
