'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowRightLeft, CheckCircle2, Loader2, PackageCheck, Trash2, Undo2 } from 'lucide-react'
import { api, can, currentUser } from '@/lib/api'
import { newRequestId } from '@/lib/utils'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { qtyText, type FloorHandover, type PackageDetail } from './packageTypes'

/*
 * A roll on the floor (docs/16 Phase 2): count it in when it arrives, then
 * return its end-bit to a store on the same sticker, hand it on to another
 * holder, or declare a scrap end-bit waste. Differences found on the way are
 * settled here too, by somebody other than who counted it in.
 */

type Reason = { id: string; name: string; paidBy: string; appliesTo: string; isActive: boolean }
type Option = { id: string; name: string }

const PAID_BY: Record<string, string> = { SUPPLIER: 'supplier', CONTRACTOR: 'contractor', VENDOR: 'outside unit', US: 'us' }
const when = (d: string) => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

/** Loss reasons for fabric, active ones only, for the reason boxes. */
function useFabricReasons() {
  const [reasons, setReasons] = useState<Reason[]>([])
  useEffect(() => {
    api
      .get<{ data: Reason[] }>('/masters/loss-reasons?limit=200&active=true&sort=sortOrder&order=asc')
      .then((r) => setReasons(r.data.filter((x) => x.appliesTo !== 'PIECES')))
      .catch(() => setReasons([]))
  }, [])
  return reasons
}

function ReasonSelect({ reasons, value, onChange, label = 'Loss reason' }: { reasons: Reason[]; value: string; onChange: (v: string) => void; label?: string }) {
  return (
    <div className="min-w-0">
      <label className="form-label">{label}</label>
      <SmartSelect className="form-input h-11" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Pick the reason…</option>
        {reasons.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name} — {PAID_BY[r.paidBy] ?? r.paidBy} bears it
          </option>
        ))}
      </SmartSelect>
      {!reasons.length && (
        <p className="mt-1 text-xs text-muted-foreground">
          No loss reasons yet:{' '}
          <Link href="/masters/loss-reasons" className="font-semibold text-primary hover:underline">
            add them in Masters → Loss Reasons
          </Link>
          .
        </p>
      )}
    </div>
  )
}

export function FloorPanel({
  pkg,
  busy,
  post,
}: {
  pkg: PackageDetail
  busy: boolean
  /** Saves an action: the path under /packages, its body. True once saved. */
  post: (path: string, body: unknown) => Promise<boolean>
}) {
  const floor = pkg.floor
  const reasons = useFabricReasons()
  const [mode, setMode] = useState<'return' | 'hand' | 'waste'>('return')
  const open = (floor?.handovers ?? []).filter((h) => h.status === 'COUNTED' && h.openQty > 0.0005)

  if (!floor) return null
  return (
    <div className="space-y-5">
      {floor.inTransit ? (
        <CountIn pkg={pkg} busy={busy} post={post} />
      ) : floor.onFloor ? (
        <>
          <div className="flex flex-wrap gap-2">
            {(
              [
                ['return', 'Return to a store', Undo2],
                ['hand', 'Hand on', ArrowRightLeft],
                ['waste', 'Declare waste', Trash2],
              ] as const
            ).map(([key, label, Icon]) => (
              <button key={key} type="button" className={mode === key ? 'btn-primary' : 'btn-secondary'} onClick={() => setMode(key)}>
                <Icon size={15} /> {label}
              </button>
            ))}
          </div>
          {mode === 'return' && <ReturnForm pkg={pkg} busy={busy} post={post} />}
          {mode === 'hand' && <HandOnForm pkg={pkg} busy={busy} post={post} />}
          {mode === 'waste' && <WasteForm pkg={pkg} busy={busy} post={post} reasons={reasons} threshold={floor.wasteThreshold} />}
        </>
      ) : null}
      {open.length > 0 && <SettleList pkg={pkg} busy={busy} post={post} reasons={reasons} handovers={open} />}
      <HandoverList pkg={pkg} handovers={floor.handovers} />
    </div>
  )
}

/** The receiver's count (R4): what was sent, and what they find. */
function CountIn({ pkg, busy, post }: { pkg: PackageDetail; busy: boolean; post: (path: string, body: unknown) => Promise<boolean> }) {
  const t = pkg.floor!.inTransit!
  const [qty, setQty] = useState(String(t.sentQty))
  // One count-in, however often the button or the scanner's Enter is pressed (R39).
  const [requestId] = useState(newRequestId)
  const n = Number(qty)
  const diff = Math.round((n - t.sentQty) * 1000) / 1000
  const allowed = can('production.floor', 'create')
  return (
    <div className="space-y-3 rounded-lg border border-amber-500/40 bg-amber-500/5 p-4">
      <p className="text-sm text-foreground">
        On its way from <b>{t.from}</b> to <b>{t.to}</b>: {qtyText(t.sentQty)} {pkg.unit} sent {when(t.sentAt)}. It is theirs once they count it in.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-44">
          <label className="form-label">Counted in ({pkg.unit})</label>
          <StepInput className="form-input h-12 text-xl font-semibold" value={qty} onValueChange={setQty} decimals aria-label="Counted in" />
        </div>
        <button
          type="button"
          className="btn-primary h-12"
          disabled={busy || !allowed || !(n >= 0) || qty === ''}
          onClick={() => void post(`handovers/${t.handoverId}/count-in`, { receivedQty: n, scanned: false, requestId })}
        >
          {busy ? <Loader2 size={16} className="animate-spin" /> : <PackageCheck size={16} />} Count in
        </button>
      </div>
      {qty !== '' && diff !== 0 && (
        <p className={`text-sm font-medium ${diff < 0 ? 'warn-text' : 'text-foreground'}`}>
          {qtyText(Math.abs(diff))} {pkg.unit} {diff < 0 ? 'short' : 'over'} against what was sent. It is held on the hand-over to settle, against the sender — not against {t.to}.
        </p>
      )}
      {!allowed && <p className="text-sm text-muted-foreground">Counting in is for the production floor: your role does not allow it.</p>}
    </div>
  )
}

/** An end-bit back in a store on its own sticker (R15). */
function ReturnForm({ pkg, busy, post }: { pkg: PackageDetail; busy: boolean; post: (path: string, body: unknown) => Promise<boolean> }) {
  const [qty, setQty] = useState(String(pkg.qty))
  const [store, setStore] = useState(pkg.warehouse.id)
  const [rack, setRack] = useState('')
  const [requestId] = useState(newRequestId)
  const n = Number(qty)
  const diff = Math.round((n - pkg.qty) * 1000) / 1000
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Measure what comes back. It goes into the store on this same sticker, and the requisition it was issued on shows it as returned. No new sticker is made.
      </p>
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label className="form-label">Measured ({pkg.unit})</label>
          <StepInput className="form-input h-11" value={qty} onValueChange={setQty} decimals aria-label="Measured" />
        </div>
        <div>
          <label className="form-label">Into</label>
          <SmartSelect className="form-input h-11" value={store} onChange={(e) => setStore(e.target.value)}>
            {pkg.stores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </SmartSelect>
        </div>
        <div>
          <label className="form-label">Rack (if any)</label>
          <input className="form-input h-11" value={rack} onChange={(e) => setRack(e.target.value)} placeholder="B-3" />
        </div>
      </div>
      {qty !== '' && diff !== 0 && (
        <p className="text-sm warn-text">
          {qtyText(Math.abs(diff))} {pkg.unit} {diff < 0 ? 'less' : 'more'} than the sticker says ({qtyText(pkg.qty)}): held as a difference against {pkg.floor?.holder?.name ?? 'the holder'}.
        </p>
      )}
      <button type="button" className="btn-primary h-11" disabled={busy || !(n > 0) || !store} onClick={() => void post('return', { qty: n, warehouseId: store, rack: rack || null, requestId })}>
        {busy ? <Loader2 size={16} className="animate-spin" /> : <Undo2 size={16} />} Return {n > 0 ? `${qtyText(n)} ${pkg.unit}` : ''} to the store
      </button>
    </div>
  )
}

/** Handed on to another holder (R7): theirs once they count it in. */
function HandOnForm({ pkg, busy, post }: { pkg: PackageDetail; busy: boolean; post: (path: string, body: unknown) => Promise<boolean> }) {
  const [departments, setDepartments] = useState<Option[]>([])
  const [contractors, setContractors] = useState<Array<{ id: string; code: string; name: string }>>([])
  const [to, setTo] = useState('')
  const [requestId] = useState(newRequestId)
  useEffect(() => {
    api
      .get<{ data: Option[] }>('/masters/departments?limit=200&active=true&sort=name&order=asc')
      .then((r) => setDepartments(r.data))
      .catch(() => setDepartments([]))
    api
      .get<{ data: Array<{ id: string; code: string; name: string }> }>('/masters/contractors?limit=200&active=true&sort=name&order=asc')
      .then((r) => setContractors(r.data))
      .catch(() => setContractors([]))
  }, [])
  const holder = pkg.floor?.holder
  const [kind, id] = to.split(':')
  return (
    <div className="space-y-3">
      <div className="max-w-md">
        <label className="form-label">Hand on to</label>
        <SmartSelect className="form-input h-11" value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="">Choose who takes it…</option>
          {contractors.length > 0 && (
            <optgroup label="Contractors">
              {contractors
                .filter((c) => !(holder?.kind === 'CONTRACTOR' && holder.id === c.id))
                .map((c) => (
                  <option key={c.id} value={`CONTRACTOR:${c.id}`}>
                    {c.code} {c.name}
                  </option>
                ))}
            </optgroup>
          )}
          <optgroup label="Departments">
            {departments
              .filter((d) => !(holder?.kind === 'DEPARTMENT' && holder.id === d.id))
              .map((d) => (
                <option key={d.id} value={`DEPARTMENT:${d.id}`}>
                  {d.name}
                </option>
              ))}
          </optgroup>
        </SmartSelect>
      </div>
      <p className="text-sm text-muted-foreground">It stays with {holder?.name ?? 'its holder'} until whoever takes it counts it in.</p>
      <button type="button" className="btn-primary h-11" disabled={busy || !to} onClick={() => void post('hand-over', { to: { kind, id }, scanned: false, requestId })}>
        {busy ? <Loader2 size={16} className="animate-spin" /> : <ArrowRightLeft size={16} />} Hand on
      </button>
    </div>
  )
}

/** A scrap end-bit declared waste (R15): above the threshold, by somebody who approves stickers. */
function WasteForm({ pkg, busy, post, reasons, threshold }: { pkg: PackageDetail; busy: boolean; post: (path: string, body: unknown) => Promise<boolean>; reasons: Reason[]; threshold: number }) {
  const [reason, setReason] = useState('')
  const [requestId] = useState(newRequestId)
  const over = pkg.qty > threshold + 1e-9
  const mayApprove = can('inventory.stickers', 'approve')
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        All {qtyText(pkg.qty)} {pkg.unit} on this sticker is written off, and the sticker is used up.{' '}
        {over
          ? `It is more than the ${qtyText(threshold)} ${pkg.unit} an end-bit may be declared waste at, so it needs somebody who approves stickers.`
          : `Up to ${qtyText(threshold)} ${pkg.unit}, whoever holds it may declare it.`}
      </p>
      <div className="max-w-md">
        <ReasonSelect reasons={reasons} value={reason} onChange={setReason} />
      </div>
      <button type="button" className="btn-danger h-11" disabled={busy || !reason || (over && !mayApprove)} onClick={() => void post('declare-waste', { lossReasonId: reason, requestId })}>
        {busy ? <Loader2 size={16} className="animate-spin" /> : <Trash2 size={16} />} Declare {qtyText(pkg.qty)} {pkg.unit} waste
      </button>
      {over && !mayApprove && <p className="text-sm warn-text">Your role cannot approve this: return it to the store, or ask somebody who approves stickers.</p>}
    </div>
  )
}

/** Shorts and excesses still open on its hand-overs (R6): never settled by who counted it in. */
function SettleList({ pkg, busy, post, reasons, handovers }: { pkg: PackageDetail; busy: boolean; post: (path: string, body: unknown) => Promise<boolean>; reasons: Reason[]; handovers: FloorHandover[] }) {
  const me = (currentUser() as { id?: string } | null)?.id ?? null
  const mayApprove = can('inventory.stickers', 'approve')
  return (
    <div className="space-y-3 rounded-lg border border-border p-4">
      <p className="text-sm font-semibold text-foreground">Differences to settle</p>
      {handovers.map((h) => (
        <SettleRow key={h.id} pkg={pkg} busy={busy} post={post} reasons={reasons} h={h} blocked={!mayApprove ? 'Settling is for somebody who approves stickers.' : h.receivedById === me ? 'You counted it in, so somebody else settles it.' : null} />
      ))}
    </div>
  )
}

function SettleRow({ pkg, busy, post, reasons, h, blocked }: { pkg: PackageDetail; busy: boolean; post: (path: string, body: unknown) => Promise<boolean>; reasons: Reason[]; h: FloorHandover; blocked: string | null }) {
  const short = h.shortQty > 0
  const actions = useMemo(
    () =>
      short
        ? [
            ['FOUND', 'Found: back on the roll'],
            ['CLAIM', 'Claim from the supplier'],
            ['WRITE_OFF', 'Write off'],
          ]
        : [
            ['KEEP', 'Keep: the roll held more than its sticker'],
            ['WRITE_OFF', 'Write off: counted over by mistake'],
          ],
    [short],
  )
  const [action, setAction] = useState('')
  const [reason, setReason] = useState('')
  const needsReason = action === 'CLAIM' || (short && action === 'WRITE_OFF')
  return (
    <div className="space-y-2 border-t border-border pt-3 first:border-t-0 first:pt-0">
      <p className="text-sm text-foreground">
        {qtyText(h.openQty)} {pkg.unit} {short ? 'short' : 'over'} from {h.from} to {h.to}
        {h.reference ? ` (${h.reference})` : ''}: {qtyText(h.sentQty)} sent, {qtyText(h.receivedQty ?? 0)} counted by {h.receivedBy ?? 'the receiver'}.
      </p>
      {blocked ? (
        <p className="text-xs text-muted-foreground">{blocked}</p>
      ) : (
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-56">
            <label className="form-label">Settle as</label>
            <SmartSelect className="form-input h-11" value={action} onChange={(e) => setAction(e.target.value)}>
              <option value="">Choose…</option>
              {actions.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </SmartSelect>
          </div>
          {needsReason && (
            <div className="min-w-64">
              <ReasonSelect reasons={reasons} value={reason} onChange={setReason} />
            </div>
          )}
          <button
            type="button"
            className="btn-primary h-11"
            disabled={busy || !action || (needsReason && !reason)}
            onClick={() => void post(`handovers/${h.id}/settle`, { action, lossReasonId: reason || null })}
          >
            {busy ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle2 size={16} />} Settle
          </button>
        </div>
      )}
    </div>
  )
}

/** Every hand-over of the roll, newest first: who sent, who counted, and any difference. */
function HandoverList({ pkg, handovers }: { pkg: PackageDetail; handovers: FloorHandover[] }) {
  if (!handovers.length) return null
  return (
    <div>
      <p className="mb-2 text-sm font-semibold text-foreground">Hand-overs</p>
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-sm">
          <thead className="bg-secondary/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-3 py-2">From → to</th>
              <th className="px-3 py-2">On</th>
              <th className="px-3 py-2 text-right">Sent</th>
              <th className="px-3 py-2 text-right">Counted</th>
              <th className="px-3 py-2">Difference</th>
            </tr>
          </thead>
          <tbody>
            {handovers.map((h) => (
              <tr key={h.id} className="border-t border-border">
                <td className="px-3 py-2">
                  {h.from} → {h.to}
                  {h.reference && <span className="ml-1 font-mono text-xs text-muted-foreground">{h.reference}</span>}
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">{when(h.sentAt)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{qtyText(h.sentQty)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{h.status === 'IN_TRANSIT' ? <span className="text-muted-foreground">In transit</span> : h.status === 'CANCELLED' ? <span className="text-muted-foreground">Cancelled</span> : qtyText(h.receivedQty ?? 0)}</td>
                <td className="px-3 py-2">
                  {h.shortQty > 0 || h.excessQty > 0 ? (
                    <span className={h.openQty > 0.0005 ? 'warn-text' : 'text-muted-foreground'}>
                      {qtyText(h.shortQty || h.excessQty)} {pkg.unit} {h.shortQty > 0 ? 'short' : 'over'}
                      {h.openQty > 0.0005 ? ', to settle' : ', settled'}
                      {h.reason ? ` · ${h.reason.name}` : ''}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
