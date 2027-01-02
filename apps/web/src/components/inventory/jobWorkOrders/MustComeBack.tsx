'use client'

import { useState } from 'react'
import { AlertTriangle, ClipboardCheck, Pencil, Shirt } from 'lucide-react'
import { api, apiErrorMessage, can } from '@/lib/api'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { StepInput } from '@/components/ui/StepInput'
import type { JobWorkOrder, JobWorkType, OrderLine } from './orderTypes'

/*
 * Job work Part A on the order's page (owner, 2 Jan 2027): what kind of job work it is, what must come back, and each
 * material's wastage allowed — changed only by someone who may approve purchases, with why, never once settled.
 */

export const JOB_WORK_TYPE_WORDS: Record<JobWorkType, string> = {
  COMPLETE_GARMENT: 'Complete garment',
  CUTTING: 'Cutting',
  STITCHING: 'Stitching',
  PIECE_PROCESS: 'Piece process',
  FABRIC_PROCESS: 'Fabric process',
}
export const JOB_WORK_TYPE_HINTS: Record<JobWorkType, string> = {
  COMPLETE_GARMENT: 'Fabric and trims out, garments back',
  CUTTING: 'Fabric out, cut bundles back by colour and size',
  STITCHING: 'Cut bundles and trims out, stitched pieces back',
  PIECE_PROCESS: 'Pieces out, the same pieces back, processed (washing, embroidery, fusing)',
  FABRIC_PROCESS: 'Fabric rolls out, processed fabric back (dyeing, printing)',
}

const SETTLED = ['CLOSED', 'SHORT_CLOSED', 'CANCELLED']
const qty = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 })

/** What must come back, as a list: colour and size (or the item), how many, rolls, bundles; an old order's Fill in. */
export function MustComeBackSection({ order, onFillIn }: { order: JobWorkOrder; onFillIn?: () => void }) {
  const rows = order.outputs ?? []
  const fabric = order.workType === 'FABRIC_PROCESS'
  const total = rows.reduce((t, r) => t + r.qty, 0)
  // Part F: pieces that came back the old way before it was filled in lower Still due.
  const before = rows.some((r) => (r.receivedBefore ?? 0) > 0)
  const mayFill = !!onFillIn && order.source === 'STORE' && (can('inventory', 'edit') || can('inventory', 'approve')) && !SETTLED.includes(order.status)
  return (
    <section className="border-border bg-card overflow-hidden rounded-2xl border" data-jwo-must-come-back>
      <div className="border-border flex flex-wrap items-center gap-3 border-b px-4 py-3">
        <span className="bg-primary/10 text-primary flex h-8 w-8 items-center justify-center rounded-lg">
          <Shirt size={16} />
        </span>
        <h2 className="text-foreground text-[17px] font-bold">What must come back</h2>
        {order.workType ? (
          <span className="badge-purple text-[11px]" title={JOB_WORK_TYPE_HINTS[order.workType]} data-jwo-work-type>
            {JOB_WORK_TYPE_WORDS[order.workType]}
          </span>
        ) : null}
        {rows.length > 0 && <span className="text-muted-foreground ml-auto text-sm tabular-nums">{qty(total)} {fabric ? (rows[0]?.item?.uom?.symbol ?? '') : 'pieces'} in all</span>}
        {mayFill && (order.piecesRecheckAt || (order.filledInAt && rows.length > 0)) && (
          <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={onFillIn} data-jwo-refill>
            <ClipboardCheck size={13} /> {order.piecesRecheckAt ? 'Check pieces again' : 'Fill in again'}
          </button>
        )}
      </div>
      {order.piecesRecheckAt && (
        <p className="flex items-start gap-2 border-b border-red-500/30 bg-red-500/5 px-4 py-2 text-sm" data-jwo-recheck>
          <AlertTriangle size={15} className="mt-0.5 shrink-0 text-red-500" />
          Something came back the old way after it was filled in: count the pieces received before again.
        </p>
      )}
      {!order.workType || !rows.length ? (
        <p className="warn-text flex items-start gap-2 px-4 py-3 text-sm" data-jwo-must-come-back-missing>
          <AlertTriangle size={15} className="mt-0.5 shrink-0" />
          {order.source === 'FLOOR'
            ? 'A Production Floor order: what comes back is its bundles on the floor.'
            : `Not filled in: ${!order.workType ? 'its job work type' : ''}${!order.workType && !rows.length ? ' and ' : ''}${!rows.length ? 'what must come back' : ''}. An order from before: fill it in before anything more is received on it.`}
          {mayFill && (
            <button type="button" className="btn-primary ml-auto h-8 shrink-0 px-3 text-xs" onClick={onFillIn} data-jwo-fill-open>
              <ClipboardCheck size={13} /> Fill in
            </button>
          )}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="data-table w-full">
            <thead>
              <tr>
                <th style={{ width: 36 }}>#</th>
                <th>{fabric ? 'Processed fabric' : 'Colour · style'}</th>
                <th>{fabric ? 'Roll sent' : 'Size'}</th>
                <th style={{ textAlign: 'right' }}>{fabric ? 'Metres' : 'Pieces'}</th>
                {fabric && <th style={{ textAlign: 'right' }}>Rolls</th>}
                {before && <th style={{ textAlign: 'right' }} title="Came back the old way before the order was filled in">Received before</th>}
                {before && <th style={{ textAlign: 'right' }}>Still due</th>}
                <th>Bundles</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} data-jwo-output={`${r.color ?? r.item?.code ?? ''}|${r.size?.code ?? ''}`}>
                  <td className="text-muted-foreground text-sm">{r.lineNo}</td>
                  <td className="text-sm">
                    {r.item ? (
                      <>
                        <span className="text-foreground font-semibold">{r.item.name}</span> <span className="text-muted-foreground font-mono text-[11px]">{r.item.code}</span>
                      </>
                    ) : (
                      <>
                        <span className="text-foreground font-semibold">{r.color ?? '—'}</span> <span className="text-muted-foreground font-mono text-[11px]">{r.style?.code ?? ''}</span>
                      </>
                    )}
                    {r.item && r.color ? <span className="text-muted-foreground"> · {r.color}</span> : null}
                  </td>
                  <td className="text-sm">{fabric ? (r.roll?.code ?? '—') : (r.size?.code ?? '—')}</td>
                  <td className="text-right text-sm font-semibold tabular-nums">{qty(r.qty)}</td>
                  {fabric && <td className="text-right text-sm tabular-nums">{r.rolls ?? '—'}</td>}
                  {before && <td className="text-right text-sm tabular-nums">{qty(r.receivedBefore ?? 0)}</td>}
                  {before && (
                    <td className="text-right text-sm font-semibold tabular-nums" data-jwo-still-due>
                      {qty(r.stillDue ?? r.qty)}
                    </td>
                  )}
                  <td className="text-muted-foreground text-xs">{r.bundles.length ? r.bundles.map((b) => `${b.code} (${b.pieces})`).join(', ') : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

/**
 * A material's wastage allowed, in the order's items table: the figure, a warning where neither its BOM line nor the
 * order allows any, and Change for someone who may approve purchases (with why) until the order is settled.
 */
export function WastageCell({ order, line, bomWaste, onChanged }: { order: JobWorkOrder; line: OrderLine; bomWaste: boolean; onChanged: (message: string) => void }) {
  const [open, setOpen] = useState(false)
  const [pct, setPct] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const now = line.allowedWastagePct ?? 0
  const mayChange = can('purchase', 'approve') && !SETTLED.includes(order.status) && order.source === 'STORE'
  const none = now <= 0 && !bomWaste
  const last = line.lastWastageChange
  const save = async (reason: string) => {
    setBusy(true)
    setError(null)
    try {
      const res = await api.patch<{ message: string }>(`/inventory/job-work/orders/${order.id}/lines/${line.id}/wastage`, { pct: Number(pct), reason })
      setOpen(false)
      onChanged(res.message)
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex items-center justify-end gap-1.5 whitespace-nowrap" data-jwo-wastage={line.inputItem.code}>
      {none && (
        <span title="No waste allowed: neither the BOM line nor the order allows any" className="text-amber-600" data-jwo-wastage-none>
          <AlertTriangle size={13} />
        </span>
      )}
      <span
        className="text-sm tabular-nums"
        title={
          bomWaste
            ? 'The BOM line carries its own waste, so the order allows 0% on top'
            : last
              ? `${last.oldPct}% → ${last.newPct}% by ${last.by}, ${new Date(last.at).toLocaleDateString('en-IN')}: ${last.reason}`
              : 'As copied from Settings when the order was made'
        }
      >
        {now}%{bomWaste ? <span className="text-muted-foreground text-[11px]"> + BOM</span> : null}
      </span>
      {mayChange && (
        <button type="button" className="btn-ghost text-muted-foreground p-1" onClick={() => (setPct(String(now)), setError(null), setOpen(true))} aria-label={`Change the wastage allowed on ${line.inputItem.name}`} title="Change the wastage allowed" data-jwo-wastage-edit>
          <Pencil size={12} />
        </button>
      )}
      {open && (
        <ReasonDialog
          title={`Wastage allowed — ${line.inputItem.name}`}
          description={
            <span className="block space-y-1">
              <span className="block">Now {now}%. Kept with who changed it, when and why.</span>
              {error && <span className="text-destructive block">{error}</span>}
            </span>
          }
          confirmLabel="Save wastage"
          busy={busy}
          placeholder="Why it changes: agreed with the job worker…"
          onConfirm={(reason) => void save(reason)}
          onCancel={() => setOpen(false)}
        >
          <label className="block">
            <span className="form-label">Wastage allowed, % of what the pieces use</span>
            <StepInput decimals className="form-input text-right" value={pct} step={0.1} max={100} onValueChange={setPct} aria-label="Wastage allowed %" data-jwo-wastage-pct />
          </label>
        </ReasonDialog>
      )}
    </div>
  )
}
