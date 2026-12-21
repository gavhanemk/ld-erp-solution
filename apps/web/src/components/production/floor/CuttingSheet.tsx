'use client'

import { useState } from 'react'
import { AlertTriangle, Ban, Boxes, CalendarDays, FileSpreadsheet, Layers, PackageOpen, Palette, Pencil, Printer, Ruler, Scissors, Send, Users } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { Section } from '@/components/purchase/Section'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { SheetHeader, SizeTable } from './SheetHeader'
import { NextSteps, type NextStep } from './NextSteps'
import { CutterIssueDialog } from './CutterIssueDialog'
import { CutterReceiveDialog } from './CutterReceiveDialog'
import { RollLayDialog } from './RollLayDialog'
import { MultiColourLayDialog } from './MultiColourLayDialog'
import { LayFabricDialog } from './LayFabricDialog'
import { SendOnDialog } from './SendOnDialog'
import { MoDetailsDialog } from '../MoDetailsDialog'
import { fabricName, fabricQty, fabricRecordLines, pcs, type FlowStep, type JobCardCutting, type JobCardDetail } from './types'

/**
 * The cutting sheet of one job card: what the order wants by size, what has
 * been issued to each cutting contractor and received back cut, the bundles
 * and their stickers, and — as the paper sheet had it — each day's pieces in
 * (cut) and out (sent to the next department), size by size.
 */

type Open =
  | { kind: 'issue' }
  | { kind: 'receive'; issue: JobCardCutting }
  | { kind: 'rolls'; issue: JobCardCutting }
  /** Laid together with other colours of the order on one table (docs/16 §23). */
  | { kind: 'colours'; issue: JobCardCutting }
  | { kind: 'send' }
  | { kind: 'cancel'; issue: JobCardCutting }
  /** A lay still with its contractor, its details put right: lot no., fabric given, layers… */
  | { kind: 'edit'; issue: JobCardCutting }
  /** A received lay's fabric put right: given, used, waste. */
  | { kind: 'fabric'; issue: JobCardCutting }

const openWindow = (url: string) => window.open(url, '_blank', 'noopener')
const day = (iso: string) => iso.slice(0, 10)

export function CuttingSheet({ d, step, onChanged }: { d: JobCardDetail; step: FlowStep; onChanged: (message: string) => void }) {
  const [open, setOpen] = useState<Open | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const live = !['DRAFT', 'CLOSED'].includes(d.mo.status) && !d.mo.held
  const mayCreate = can('production', 'create') && live
  const sizes = d.line?.sizes ?? []
  const fig = (sizeId: string) => d.sizeFigures[sizeId]?.find((f) => f.stepId === step.id)
  const withCutters = (sizeId: string) => d.cuttings.filter((c) => c.status === 'IN_PROGRESS').reduce((s, c) => s + Number(c.plannedBreakup?.[sizeId] ?? 0), 0)
  const f = step.figures
  const next = step.next ? d.steps.find((s) => s.id === step.next!.id) : null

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

  const done = (message: string) => {
    setOpen(null)
    onChanged(message)
  }

  // What waits on the cutting sheet, each with the button that does it.
  const toMake = d.line?.totalQty ?? 0
  const out = d.cuttings.filter((c) => c.status === 'IN_PROGRESS')
  const left = Math.max(0, toMake - (f?.completed ?? 0) - out.reduce((s, c) => s + c.plannedPieces, 0))
  const steps: NextStep[] = []
  if (!d.materials.issued) {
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
    steps.push({
      key: 'issue',
      text: `${pcs(left)} pcs still to issue for cutting`,
      actions: mayCreate ? [{ label: 'Issue to cutting contractor', icon: Scissors, primary: true, disabled: !d.materials.issued, onClick: () => setOpen({ kind: 'issue' }) }] : [],
    })
  }
  for (const c of out) {
    steps.push({
      key: c.id,
      tone: 'info',
      // What the Edit beside it changes shows here too: its lot no. and the fabric given.
      text: (
        <>
          {pcs(c.plannedPieces)} pcs with <span className="text-foreground font-medium">{c.cutterName ?? 'a contractor'}</span> on {c.cutOrderNumber}, issued {formatDate(c.cutDate)}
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
          {/* Two ways to receive one lay: said, so nobody wonders which is right. */}
          {mayCreate && (
            <span className="text-muted-foreground mt-0.5 block text-xs">
              Use one: <b className="text-foreground font-medium">Receive cut</b> to type the fabric used in total, or <b className="text-foreground font-medium">Receive with rolls</b> to scan each roll and its layers.
            </span>
          )}
        </>
      ),
      actions: [
        ...(mayCreate ? [{ label: 'Receive cut', icon: PackageOpen, primary: true, onClick: () => setOpen({ kind: 'receive', issue: c }) }] : []),
        // Roll by roll (docs/16 Phase 2): rolls scanned in the order laid, bundles by ply range.
        ...(mayCreate ? [{ label: 'Receive with rolls', icon: Layers, onClick: () => setOpen({ kind: 'rolls', issue: c }) }] : []),
        // Several colours of the order laid together on one table (docs/16 §23).
        ...(mayCreate ? [{ label: 'With other colours', icon: Palette, onClick: () => setOpen({ kind: 'colours', issue: c }) }] : []),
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

  return (
    <>
      {error && (
        <div className="border-destructive/40 bg-destructive/5 flex items-start gap-3 rounded-lg border p-3">
          <AlertTriangle size={16} className="text-destructive mt-0.5 shrink-0" />
          <p className="text-destructive text-sm">{error}</p>
        </div>
      )}
      <SheetHeader d={d} step={step} />

      <NextSteps items={steps} idle={idle} />

      <Section icon={Scissors} title="Size details">
        <SizeTable
          d={d}
          rows={[
            { label: 'Count (order)', of: (id) => sizes.find((z) => z.id === id)?.qty ?? 0 },
            { label: 'With contractors', of: withCutters, tone: 'muted' },
            { label: 'Actual cutting', of: (id) => fig(id)?.completed ?? 0, tone: 'primary' },
            { label: `Sent to ${next?.name ?? 'next'}`, of: (id) => fig(id)?.sentOn ?? 0 },
            // Cut and back from the contractor, not yet sent to the next stage. Was
            // "At cutting now", which read as "being cut" — those are With contractors.
            { label: 'Cut, waiting to send', of: (id) => fig(id)?.waiting ?? 0, tone: 'warn' },
          ]}
        />
      </Section>

      <Section
        icon={Users}
        title={`Cutting contractors (${d.cuttings.filter((c) => c.status !== 'CANCELLED').length})`}
        actions={
          d.bundles.length > 0 ? (
            <button type="button" className="btn-ghost h-7 px-2.5 text-xs" onClick={() => openWindow(`/print/bundles?mo=${d.mo.id}&line=${d.card.moLineId}`)}>
              <Boxes size={13} /> All {d.bundles.length} bundle stickers
            </button>
          ) : undefined
        }
      >
        {!d.cuttings.length ? (
          <p className="text-muted-foreground text-sm">Nothing issued for cutting yet. Issue sizes to a cutting contractor to start.</p>
        ) : (
          <div className="space-y-2">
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
            {d.cuttings.map((c) => {
              const planned = c.plannedBreakup ?? {}
              const actual = c.sizeBreakup ?? {}
              const sizeText = sizes
                .filter((z) => planned[z.id] || actual[z.id])
                .map((z) => (c.status === 'COMPLETED' ? `${z.code} ${actual[z.id] ?? 0}/${planned[z.id] ?? 0}` : `${z.code} ${planned[z.id] ?? 0}`))
                .join(' · ')
              // A received lay's fabric: given, less used and waste — left over with the contractor, or more used than given.
              const unit = c.fabricItem?.uom?.symbol ?? ''
              const leftOver =
                c.status === 'COMPLETED' && c.fabricIssued != null ? Math.round((Number(c.fabricIssued) - Number(c.fabricUsed ?? 0) - Number(c.wastage ?? 0)) * 1000) / 1000 : null
              return (
                <div key={c.id} className={`border-border bg-card rounded-lg border p-2.5 text-sm ${c.status === 'CANCELLED' ? 'opacity-60' : ''}`}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p>
                        <span className="font-mono text-xs">{c.cutOrderNumber}</span> <span className="text-foreground font-medium">{c.cutterName ?? '—'}</span>{' '}
                        <span className={c.status === 'IN_PROGRESS' ? 'badge-warning' : c.status === 'COMPLETED' ? 'badge-success' : 'badge-neutral'}>
                          {c.status === 'IN_PROGRESS' ? 'With contractor' : c.status === 'COMPLETED' ? 'Received' : 'Cancelled'}
                        </span>
                      </p>
                      <p className="text-muted-foreground mt-0.5 text-xs">
                        Issued {formatDate(c.cutDate)}
                        {c.status === 'COMPLETED' ? ` · received ${formatDate(c.updatedAt)}` : ''}
                        {c.lotNo ? ` · lot ${c.lotNo}` : ''}
                        {c.ratio ? ` · ratio ${c.ratio}` : ''}
                        {Number(c.noOfLayers) > 0 ? ` · ${Number(c.noOfLayers)} layers` : ''}
                        {c.fabricItem ? ` · ${fabricName(c.fabricItem)}` : ''}
                        {c.fabricIssued != null ? ` · ${fabricQty(Number(c.fabricIssued), unit)} given` : ''}
                        {c.status === 'COMPLETED' && c.fabricUsed != null ? ` · ${Number(c.fabricUsed)} used, ${Number(c.wastage ?? 0)} waste` : ''}
                        {leftOver ? (
                          <span className="warn-text font-semibold">{leftOver > 0 ? ` · ${fabricQty(leftOver, unit)} left over` : ` · ${fabricQty(-leftOver, unit)} more used than given`}</span>
                        ) : leftOver === 0 ? (
                          ' · all accounted for'
                        ) : c.status === 'COMPLETED' && c.fabricIssued == null && Number(c.fabricUsed ?? 0) > 0 ? (
                          <span className="warn-text"> · fabric given not recorded</span>
                        ) : null}
                      </p>
                      <p className="text-xs tabular-nums">
                        {c.status === 'COMPLETED' ? `Cut ${pcs(c.actualPieces)} of ${pcs(c.plannedPieces)} issued` : `${pcs(c.plannedPieces)} pcs issued`}
                        {sizeText ? <span className="text-muted-foreground"> — {sizeText}</span> : null}
                        {c._count.bundles ? <span className="text-muted-foreground"> · {c._count.bundles} bundles</span> : null}
                        {c.layGroup ? <span className="text-muted-foreground"> · laid with other colours, lay {c.layGroup}</span> : null}
                      </p>
                    </div>
                    <span className="flex items-center gap-1">
                      {mayCreate && c.status === 'IN_PROGRESS' && (
                        <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onClick={() => setOpen({ kind: 'receive', issue: c })}>
                          <PackageOpen size={13} /> Receive cut
                        </button>
                      )}
                      {mayCreate && c.status === 'IN_PROGRESS' && (
                        <button type="button" className="btn-ghost h-7 px-2.5 text-xs" title="Scan the rolls laid, with their plies: bundles are tied by ply range" onClick={() => setOpen({ kind: 'rolls', issue: c })}>
                          <Layers size={13} /> With rolls
                        </button>
                      )}
                      {mayCreate && c.status === 'IN_PROGRESS' && (
                        <button type="button" className="btn-ghost h-7 px-2.5 text-xs" title="Lay this colour together with other colours of the order on one table" onClick={() => setOpen({ kind: 'colours', issue: c })}>
                          <Palette size={13} /> With other colours
                        </button>
                      )}
                      {can('production', 'edit') && c.status === 'IN_PROGRESS' && (
                        <button
                          type="button"
                          className="btn-ghost h-7 px-2 text-xs"
                          title="Change this lay's lot no., fabric given, layers, contractor… until it comes back cut"
                          aria-label={`Edit ${c.cutOrderNumber}`}
                          onClick={() => setOpen({ kind: 'edit', issue: c })}
                        >
                          <Pencil size={13} /> Edit
                        </button>
                      )}
                      {can('production', 'edit') && d.mo.status !== 'CLOSED' && c.status === 'COMPLETED' && (
                        <button
                          type="button"
                          className="btn-ghost h-7 px-2 text-xs"
                          title="Put right the fabric given, used and wasted on this lay"
                          aria-label={`Fabric on ${c.cutOrderNumber}`}
                          onClick={() => setOpen({ kind: 'fabric', issue: c })}
                        >
                          <Ruler size={13} /> Fabric
                        </button>
                      )}
                      {/* The lay sheet, for the cutter to fill in by hand (docs/16 §22): while the lay is still to come. */}
                      {(c.status === 'PENDING' || c.status === 'IN_PROGRESS') && (
                        <button type="button" className="btn-ghost h-7 px-2 text-xs" title="The lay sheet, for the cutter to fill in" onClick={() => openWindow(`/print/lay-sheet/${c.id}`)}>
                          <FileSpreadsheet size={13} /> Lay sheet
                        </button>
                      )}
                      {c._count.bundles > 0 && (
                        <button type="button" className="btn-ghost h-7 px-2 text-xs" title="Print the bundle stickers" onClick={() => openWindow(`/print/bundles?mo=${d.mo.id}&cutting=${c.id}`)}>
                          <Boxes size={13} /> Stickers
                        </button>
                      )}
                      {c.status === 'COMPLETED' && (
                        <button type="button" className="btn-ghost p-1" title="Print the lay" aria-label={`Print ${c.cutOrderNumber}`} onClick={() => openWindow(`/print/cutting/${c.id}`)}>
                          <Printer size={13} />
                        </button>
                      )}
                      {can('production', 'edit') && live && c.status !== 'CANCELLED' && (
                        <button type="button" className="btn-ghost text-muted-foreground hover:text-destructive p-1" aria-label={`Cancel ${c.cutOrderNumber}`} onClick={() => setOpen({ kind: 'cancel', issue: c })}>
                          <Ban size={13} />
                        </button>
                      )}
                    </span>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </Section>

      <Section icon={CalendarDays} title={opening ? 'Day by day: in (cut, or opening stock) and out (sent on)' : 'Day by day: in (cut) and out (sent on)'}>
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
      </Section>

      {open?.kind === 'issue' && <CutterIssueDialog d={d} onClose={() => setOpen(null)} onSaved={done} />}
      {open?.kind === 'edit' && <MoDetailsDialog moId={d.mo.id} issueId={open.issue.id} onClose={() => setOpen(null)} onSaved={done} />}
      {open?.kind === 'fabric' && <LayFabricDialog lay={open.issue} onClose={() => setOpen(null)} onSaved={done} />}
      {open?.kind === 'receive' && (
        <CutterReceiveDialog
          d={d}
          issue={open.issue}
          onClose={() => setOpen(null)}
          onSaved={(message, cuttingId) => {
            done(message)
            openWindow(`/print/bundles?mo=${d.mo.id}&cutting=${cuttingId}`)
          }}
        />
      )}
      {open?.kind === 'rolls' && (
        <RollLayDialog
          d={d}
          issue={open.issue}
          onClose={() => setOpen(null)}
          onSaved={(message, cuttingId) => {
            done(message)
            openWindow(`/print/bundles?mo=${d.mo.id}&cutting=${cuttingId}`)
          }}
        />
      )}
      {open?.kind === 'colours' && (
        <MultiColourLayDialog
          moId={d.mo.id}
          startIssueId={open.issue.id}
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
          title={open.issue.layGroup ? `Undo lay ${open.issue.layGroup}, every colour?` : `Cancel ${open.issue.cutOrderNumber}?`}
          description={
            open.issue.layGroup
              ? 'It was laid with other colours of the order: every colour of it is undone together, its bundles cancelled and every roll given back what it held — refused once any has moved on.'
              : open.issue.status === 'IN_PROGRESS'
                ? 'The pieces issued to the contractor are no longer to be cut by them.'
                : 'Its pieces come off the cut count and its bundles go with them — refused once any has been sent on.'
          }
          confirmLabel="Cancel it"
          danger
          busy={busy}
          onCancel={() => setOpen(null)}
          onConfirm={(reason) => void cancel(open.issue, reason)}
        />
      )}
    </>
  )
}
