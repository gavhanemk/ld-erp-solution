'use client'

import { useCallback, useEffect, useState } from 'react'
import { ArrowRight, ArrowRightLeft, BookOpen, FileText, History, Package, ShieldAlert } from 'lucide-react'
import { api, apiErrorMessage, can, currentUser } from '@/lib/api'
import { itemShade, type ShadeFields } from '@/lib/items'
import { FormFrame } from '@/components/ui/FormFrame'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { Section } from '@/components/purchase/Section'

export interface Reallocation {
  id: string
  number: string
  kind: 'EARMARK' | 'MOVE' | 'RELEASE' | 'AUTO'
  kindWords: string
  status: 'PENDING' | 'POSTED' | 'REJECTED' | 'CANCELLED' | 'REVERSED'
  from: string
  to: string
  reason: string
  value: number
  createdAt: string
  postedAt: string | null
  selfApproved: boolean
  overrideReason: string | null
  rejectReason: string | null
  reverseReason: string | null
  warehouse: { id: string; name: string }
  mo: { id: string; moNumber: string } | null
  mr: { id: string; mrNumber: string } | null
  /** The challan an automatic one was made for, when a dispatch made it. */
  dc: { id: string; dcNumber: string } | null
  fromBrand: { id: string; name: string } | null
  toBrand: { id: string; name: string } | null
  requestedBy: { id: string; name: string }
  approvedBy: { name: string } | null
  rejectedBy: { name: string } | null
  reversedBy: { name: string } | null
  lines: Array<{
    id: string
    qty: string
    unitRate: string | null
    packageCodes: string[]
    garmentCodes: string[]
    grade: string
    item: ShadeFields & { code: string; name: string; uom: { symbol: string } | null }
    size: { code: string } | null
  }>
}
interface Detail extends Reallocation {
  rows: Array<{ id: string; share: string; inQty: number; outQty: number; unitRate: number; transactionDate: string; notes: string | null }>
}

export const REALLOCATION_STATUS: Record<Reallocation['status'], { label: string; badge: string }> = {
  PENDING: { label: 'Waiting for approval', badge: 'badge-warning' },
  POSTED: { label: 'Posted', badge: 'badge-success' },
  REJECTED: { label: 'Refused', badge: 'badge-danger' },
  CANCELLED: { label: 'Withdrawn', badge: 'badge-neutral' },
  REVERSED: { label: 'Reversed', badge: 'badge-neutral' },
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '')
const money = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const qtyOf = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 })

/** A labelled fact, as the bill and order windows show theirs. */
function Field({ label, value, wide = false }: { label: string; value: React.ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? 'col-span-2 sm:col-span-4' : undefined}>
      <dt className="text-muted-foreground text-[11px]">{label}</dt>
      <dd className="text-foreground mt-0.5 text-sm">{value}</dd>
    </div>
  )
}

/** A share as a chip: a brand in blue, central stock (the company's) in grey. */
function ShareChip({ name }: { name: string }) {
  return <span className={name === 'Central stock' ? 'badge-neutral whitespace-nowrap' : 'badge-info whitespace-nowrap'}>{name}</span>
}

/**
 * One reallocation: what moved from which share to which, and the step left
 * for whoever may take it. Its maker cannot approve it; an Admin may, only as
 * an override with a reason that is kept on it and in the audit trail.
 */
export function ReallocationView({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: (message: string) => void }) {
  const [doc, setDoc] = useState<Detail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState<'reject' | 'reverse' | 'override' | null>(null)
  const me = currentUser() as { id?: string; role?: string; superAdmin?: boolean } | null
  const admin = !!me && (me.superAdmin || me.role === 'Super Admin' || me.role === 'Admin')

  const load = useCallback(async () => {
    try {
      setDoc((await api.get<{ data: Detail }>(`/inventory/reallocations/${id}`)).data)
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not open it.'))
    }
  }, [id])
  useEffect(() => {
    void load()
  }, [load])

  const act = async (path: string, body: Record<string, unknown> = {}) => {
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message: string }>(`/inventory/reallocations/${id}/${path}`, body)
      setAsking(null)
      onChanged(res.message)
      await load()
    } catch (err) {
      setAsking(null)
      setError(apiErrorMessage(err, 'That could not be done.'))
    } finally {
      setBusy(false)
    }
  }

  const mine = !!doc && !!me?.id && doc.requestedBy.id === me.id
  const may = (a: string) => can('inventory.brand-stock', a)
  const primary = (() => {
    if (!doc) return null
    if (doc.status === 'PENDING' && may('approve') && !mine)
      return (
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void act('approve')}>
          Approve and post
        </button>
      )
    if (doc.status === 'PENDING' && may('approve') && mine && admin)
      return (
        <button type="button" className="btn-ghost" disabled={busy} onClick={() => setAsking('override')}>
          <ShieldAlert size={14} /> Approve my own (override)
        </button>
      )
    if (doc.status === 'POSTED' && doc.kind !== 'AUTO' && may('approve'))
      return (
        <button type="button" className="btn-ghost" disabled={busy} onClick={() => setAsking('reverse')}>
          Reverse
        </button>
      )
    return (
      <button type="button" className="btn-ghost" onClick={onClose}>
        Close
      </button>
    )
  })()

  return (
    <>
      <FormFrame
        icon={ArrowRightLeft}
        title={doc ? doc.number : 'Reallocation'}
        subtitle={doc ? (
          <span className="flex flex-wrap items-center gap-2">
            <span>Reallocation · {doc.kindWords}</span>
            <span className={REALLOCATION_STATUS[doc.status].badge}>{REALLOCATION_STATUS[doc.status].label}</span>
          </span>
        ) : undefined}
        width="max-w-4xl"
        busy={busy}
        error={error}
        onClose={onClose}
        primary={primary}
        primaryInHeader={false}
        footer={
          doc?.status === 'PENDING' ? (
            <>
              {mine && (
                <button type="button" className="btn-ghost" disabled={busy} onClick={() => void act('cancel')}>
                  Withdraw
                </button>
              )}
              {!mine && may('approve') && (
                <button type="button" className="btn-ghost text-destructive" disabled={busy} onClick={() => setAsking('reject')}>
                  Refuse
                </button>
              )}
            </>
          ) : undefined
        }
        footerNote={
          doc?.status === 'PENDING'
            ? mine
              ? admin
                ? 'You raised it: someone else approves it, or you as an Admin override with a reason.'
                : 'You raised it: someone else approves it.'
              : 'Approving posts it at once: out of one share and into the other, at the giving share’s average.'
            : undefined
        }
      >
        {!doc && !error && <div className="skeleton h-40 w-full rounded-xl" />}
        {doc && (
          <div className="space-y-4">
            <Section icon={FileText} title="Details">
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
                <Field label="Number" value={<span className="font-mono text-teal-400">{doc.number}</span>} />
                <Field label="Type" value={doc.kindWords} />
                <Field label="Store" value={doc.warehouse.name} />
                <Field label="Status" value={<span className={REALLOCATION_STATUS[doc.status].badge}>{REALLOCATION_STATUS[doc.status].label}</span>} />
                <Field
                  label="Whose stock"
                  wide
                  value={
                    <span className="flex flex-wrap items-center gap-2">
                      <ShareChip name={doc.from} />
                      <ArrowRight size={14} className="text-muted-foreground" />
                      <ShareChip name={doc.to} />
                      <span className="text-muted-foreground text-xs">only whose stock it is changes, never where it is</span>
                    </span>
                  }
                />
                {(doc.mo || doc.mr || doc.dc) && (
                  <Field
                    label="Made for"
                    wide
                    value={[doc.mo ? doc.mo.moNumber : '', doc.mr ? doc.mr.mrNumber : '', doc.dc ? `Challan ${doc.dc.dcNumber}` : ''].filter(Boolean).join(' · ')}
                  />
                )}
                <Field label="Reason" wide value={doc.reason} />
              </dl>
              {doc.selfApproved && (
                <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
                  <ShieldAlert size={15} className="mt-0.5 shrink-0 text-amber-600" />
                  <p className="text-foreground">Approved by its own maker as an Admin override: {doc.overrideReason}</p>
                </div>
              )}
            </Section>

            <Section icon={Package} title="Items">
              <div className="border-border -mx-1 overflow-x-auto rounded-lg border">
                <table className="data-table table-compact table-totals w-full min-w-[640px]">
                  <thead>
                    <tr className="bg-secondary">
                      <th className="w-10">#</th>
                      <th>Item</th>
                      <th className="whitespace-nowrap text-right">Quantity</th>
                      <th className="whitespace-nowrap text-right">Rate (₹)</th>
                      <th className="whitespace-nowrap text-right">Value (₹)</th>
                      <th className="whitespace-nowrap">Stickers / tags</th>
                    </tr>
                  </thead>
                  <tbody>
                    {doc.lines.map((l, i) => {
                      const rate = l.unitRate ? Number(l.unitRate) : null
                      const sub = [itemShade(l.item), l.size ? `size ${l.size.code}` : '', l.grade === 'Q' ? 'to inspect' : l.grade !== 'A' ? `grade ${l.grade}` : ''].filter(Boolean).join(' · ')
                      const codes = [...l.packageCodes, ...l.garmentCodes]
                      return (
                        <tr key={l.id}>
                          <td className="text-muted-foreground tabular-nums">{i + 1}</td>
                          <td>
                            <span className="text-foreground">{l.item.name}</span>
                            <span className="text-muted-foreground block text-[11px]">
                              <span className="font-mono">{l.item.code}</span>
                              {sub ? ` · ${sub}` : ''}
                            </span>
                          </td>
                          <td className="whitespace-nowrap text-right tabular-nums">
                            {qtyOf(Number(l.qty))} <span className="text-muted-foreground text-[11px]">{l.item.uom?.symbol ?? ''}</span>
                          </td>
                          <td className="text-right tabular-nums">{rate !== null ? money(rate) : <span className="text-muted-foreground">—</span>}</td>
                          <td className="text-right tabular-nums">{rate !== null ? money(Number(l.qty) * rate) : <span className="text-muted-foreground">—</span>}</td>
                          <td className="font-mono text-[11px]">{codes.length ? codes.join(' · ') : <span className="text-muted-foreground font-sans">{doc.status === 'PENDING' ? '—' : 'Loose, no sticker'}</span>}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                  {doc.status !== 'PENDING' && (
                    <tfoot>
                      <tr className="bg-secondary/60 font-semibold">
                        <td />
                        <td colSpan={3}>Total value</td>
                        <td className="text-right tabular-nums">{money(doc.value)}</td>
                        <td />
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
              {doc.status === 'PENDING' && (
                <p className="text-muted-foreground mt-2 text-[11px]">Rate and value are set when it is approved: the giving share&rsquo;s average on that day.</p>
              )}
            </Section>

            {doc.rows.length > 0 && (
              <Section icon={BookOpen} title="Stock ledger">
                <div className="border-border -mx-1 overflow-x-auto rounded-lg border">
                  <table className="data-table table-compact w-full min-w-[560px]">
                    <thead>
                      <tr className="bg-secondary">
                        <th>Date</th>
                        <th>Share</th>
                        <th className="whitespace-nowrap text-right">In / out</th>
                        <th className="whitespace-nowrap text-right">Rate (₹)</th>
                        <th>Note</th>
                      </tr>
                    </thead>
                    <tbody>
                      {doc.rows.map((r) => (
                        <tr key={r.id}>
                          <td className="whitespace-nowrap">{when(r.transactionDate)}</td>
                          <td>
                            <ShareChip name={r.share} />
                          </td>
                          <td className={`text-right tabular-nums ${r.inQty > 0 ? 'text-emerald-500' : 'text-destructive'}`}>
                            {r.inQty > 0 ? `+${qtyOf(r.inQty)}` : `−${qtyOf(r.outQty)}`}
                          </td>
                          <td className="text-right tabular-nums">{money(r.unitRate)}</td>
                          <td className="text-muted-foreground text-xs">{r.notes}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Section>
            )}

            <Section icon={History} title="History">
              <ol className="space-y-2.5">
                {[
                  { at: doc.createdAt, text: `Raised by ${doc.requestedBy.name}`, tone: 'bg-primary' },
                  doc.approvedBy ? { at: doc.postedAt, text: `Approved and posted by ${doc.approvedBy.name}`, tone: 'bg-emerald-500' } : null,
                  !doc.approvedBy && doc.kind === 'AUTO' && doc.postedAt ? { at: doc.postedAt, text: 'Posted by the material issue itself', tone: 'bg-emerald-500' } : null,
                  doc.rejectedBy ? { at: null, text: `Refused by ${doc.rejectedBy.name}: ${doc.rejectReason}`, tone: 'bg-destructive' } : null,
                  doc.status === 'CANCELLED' ? { at: null, text: 'Withdrawn by its maker', tone: 'bg-muted-foreground' } : null,
                  doc.reversedBy ? { at: null, text: `Reversed by ${doc.reversedBy.name}: ${doc.reverseReason}`, tone: 'bg-muted-foreground' } : null,
                  doc.status === 'PENDING' ? { at: null, text: 'Waiting for someone else to approve it', tone: 'bg-amber-500' } : null,
                ]
                  .filter((e): e is { at: string | null; text: string; tone: string } => !!e)
                  .map((e, i) => (
                    <li key={i} className="flex items-start gap-3 text-sm">
                      <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${e.tone}`} />
                      <span className="text-foreground">{e.text}</span>
                      {e.at && <span className="text-muted-foreground ml-auto whitespace-nowrap text-xs">{when(e.at)}</span>}
                    </li>
                  ))}
              </ol>
            </Section>
          </div>
        )}
      </FormFrame>
      {asking && doc && (
        <ReasonDialog
          title={asking === 'reject' ? `Refuse ${doc.number}?` : asking === 'reverse' ? `Reverse ${doc.number}?` : `Approve your own ${doc.number}?`}
          description={
            asking === 'reject'
              ? 'Nothing moves. Say why, so its maker can put it right.'
              : asking === 'reverse'
                ? 'The same stock goes back to the share it came from, with its stickers and tags. Refused if some of it has been used since.'
                : 'You raised it, so this is an Admin override. Say why it cannot wait for someone else: the reason stays on the document and in the audit trail.'
          }
          confirmLabel={asking === 'reject' ? 'Refuse it' : asking === 'reverse' ? 'Reverse it' : 'Approve as an override'}
          danger={asking !== 'override'}
          minLength={asking === 'override' ? 10 : 5}
          busy={busy}
          onConfirm={(reason) => void (asking === 'override' ? act('approve', { overrideReason: reason }) : act(asking, { reason }))}
          onCancel={() => setAsking(null)}
        />
      )}
    </>
  )
}
