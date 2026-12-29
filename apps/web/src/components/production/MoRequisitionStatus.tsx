'use client'

import { useEffect, useState } from 'react'
import { AlertCircle, ClipboardList, ExternalLink } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { Section } from '@/components/purchase/Section'

/**
 * Every requisition this order has raised, item by item: what each line
 * needs, what the store actually has for it, whether it's being bought, and
 * how much has been issued (17 Dec 2026, the owner: a one-line "Waiting
 * approval" said nothing about any of that). One link opens every one of
 * them together in Inventory, to approve, issue or buy — nothing is acted on
 * from here; the figures are the same ones Inventory → Requisitions itself
 * works out, just laid out item by item for this order.
 */

interface Line {
  id: string
  requestedQty: number | string
  issuedQty: number | string
  fulfilment?: 'FROM_STOCK' | 'PURCHASE'
  item: { code: string; name: string; uom: { symbol: string } }
  ownership?: 'OWNED' | 'CUSTOMER_OWNED'
  ownerCustomer?: { name: string } | null
  /** Each material approved, waiting or refused on its own (29 Dec 2026). */
  approval?: 'PENDING' | 'APPROVED' | 'REJECTED'
  refuseReason?: string | null
}
interface Detail {
  id: string
  mrNumber: string
  status: 'PENDING' | 'APPROVED' | 'REJECTED'
  requestDate: string
  rejectionReason: string | null
  approvedAt: string | null
  approvedBy: { name: string } | null
  issuedAt: string | null
  issuedBy: { name: string } | null
  closedAt: string | null
  closedBy: { name: string } | null
  closeReason: string | null
  raisedBy: { name: string } | null
  department: { name: string }
  lines: Line[]
  available: Array<{ lineId: string; available: number }>
  bought: Array<{ lineId: string; buyQty: number; orderedQty: number; receivedQty: number; poNumbers: string[] }>
}

const qty = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 })

function StatusBadge({ d }: { d: Detail }) {
  if (d.status === 'REJECTED') return <span className="badge-danger">Turned down</span>
  if (d.closedAt) return <span className="badge-neutral">Closed</span>
  const owed = (l: Line) => Math.max(0, Number(l.requestedQty) - Number(l.issuedQty))
  if (d.status === 'APPROVED' && d.lines.length > 0 && d.lines.every((l) => owed(l) <= 1e-9)) return <span className="badge-success">Fully issued</span>
  if (d.status === 'APPROVED' && d.lines.some((l) => Number(l.issuedQty) > 0)) return <span className="badge-warning">Partly issued</span>
  if (d.status === 'APPROVED') return <span className="badge-info">Approved</span>
  return <span className="badge-warning">Waiting for approval</span>
}

/** One requisition, with every one of its items and where each stands. */
function OneRequisition({ d }: { d: Detail }) {
  const availableOf = (lineId: string) => d.available.find((a) => a.lineId === lineId)?.available ?? 0
  const boughtOf = (lineId: string) => d.bought.find((b) => b.lineId === lineId)
  const owed = (l: Line) => Math.max(0, Number(l.requestedQty) - Number(l.issuedQty))

  return (
    <Section icon={ClipboardList} title={`${d.mrNumber} · ${d.department.name}`} actions={<StatusBadge d={d} />}>
      <p className="text-muted-foreground mb-2 text-xs">
        Raised {formatDate(d.requestDate)}
        {d.raisedBy && ` by ${d.raisedBy.name}`}
        {d.status === 'APPROVED' && d.approvedAt && ` · approved ${formatDate(d.approvedAt)}${d.approvedBy ? ` by ${d.approvedBy.name}` : ''}`}
        {d.status === 'REJECTED' && ` · ${d.rejectionReason || 'no reason given'}`}
        {d.issuedAt && ` · issued ${formatDate(d.issuedAt)}${d.issuedBy ? ` by ${d.issuedBy.name}` : ''}`}
        {d.closedAt && ` · closed ${formatDate(d.closedAt)}${d.closedBy ? ` by ${d.closedBy.name}` : ''}${d.closeReason ? `: ${d.closeReason}` : ''}`}
      </p>
      <div className="border-border overflow-x-auto rounded-lg border">
        <table className="data-table table-compact w-full min-w-[720px]">
          <thead>
            <tr className="bg-secondary">
              <th>Item</th>
              <th style={{ textAlign: 'right' }}>Needed</th>
              <th style={{ textAlign: 'right' }}>In stock</th>
              <th style={{ textAlign: 'right' }}>Short</th>
              <th>Buying</th>
              <th style={{ textAlign: 'right' }}>Issued</th>
            </tr>
          </thead>
          <tbody>
            {d.lines.map((l) => {
              const ow = owed(l)
              const avail = availableOf(l.id)
              const short = Math.max(0, ow - avail)
              const b = boughtOf(l.id)
              const buying = l.fulfilment === 'PURCHASE' || (b?.buyQty ?? 0) > 0
              return (
                <tr key={l.id}>
                  <td className="text-xs">
                    <span className="font-mono text-primary">{l.item.code}</span> — {l.item.name}
                    {d.status === 'APPROVED' && l.approval === 'PENDING' && <div className="warn-text mt-0.5 text-[11px] font-medium">Waiting for approval</div>}
                    {l.approval === 'REJECTED' && d.status !== 'REJECTED' && (
                      <div className="mt-0.5 text-[11px] font-medium text-red-500">Refused{l.refuseReason ? `: ${l.refuseReason}` : ''}</div>
                    )}
                    {l.ownership === 'CUSTOMER_OWNED' && (
                      <div className="mt-1">
                        <span className="badge-purple">{l.ownerCustomer?.name ?? 'Customer'}&apos;s material</span>
                      </div>
                    )}
                  </td>
                  <td className="text-right text-xs tabular-nums">
                    {qty(Number(l.requestedQty))} {l.item.uom.symbol}
                  </td>
                  <td className="text-right text-xs tabular-nums">{d.status === 'APPROVED' ? qty(avail) : '—'}</td>
                  <td className={`text-right text-xs tabular-nums ${d.status === 'APPROVED' && short > 1e-9 ? 'text-destructive font-medium' : 'text-muted-foreground'}`}>
                    {d.status !== 'APPROVED' ? '—' : short > 1e-9 ? qty(short) : 'None'}
                  </td>
                  <td className="text-xs">
                    {!buying ? (
                      <span className="text-muted-foreground">—</span>
                    ) : b && b.poNumbers.length > 0 ? (
                      <span>
                        {b.poNumbers.join(', ')} · {qty(b.receivedQty)} of {qty(b.orderedQty)} received
                      </span>
                    ) : (
                      <span className="text-muted-foreground">To buy, not yet ordered</span>
                    )}
                  </td>
                  <td className="text-right text-xs tabular-nums">{Number(l.issuedQty) > 0 ? qty(Number(l.issuedQty)) : '—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </Section>
  )
}

export function MoRequisitionStatus({ moNumber, requisitions }: { moNumber: string; requisitions: Array<{ id: string; mrNumber: string }> }) {
  const [details, setDetails] = useState<Record<string, Detail | 'error'>>({})
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let alive = true
    setLoading(true)
    Promise.all(
      requisitions.map((r) =>
        api
          .get<{ data: Detail }>(`/inventory/requisitions/${r.id}`)
          .then((res) => [r.id, res.data] as const)
          .catch(() => [r.id, 'error' as const] as const),
      ),
    ).then((pairs) => {
      if (!alive) return
      setDetails(Object.fromEntries(pairs.map(([id, d]) => [id, d])))
      setLoading(false)
    })
    return () => {
      alive = false
    }
    // Re-fetched whenever the set of requisitions on the order changes (a new one raised, say).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requisitions.map((r) => r.id).join(',')])

  if (!requisitions.length) {
    return (
      <Section icon={ClipboardList} title="Requisition status">
        <p className="text-muted-foreground text-sm">None raised yet — see Materials required to ask the store for what this order needs.</p>
      </Section>
    )
  }
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-muted-foreground text-xs">
          {requisitions.length} {requisitions.length === 1 ? 'requisition' : 'requisitions'} raised for this order. To approve, issue or buy, open them together:
        </p>
        <a href={`/inventory/requisitions?q=${encodeURIComponent(moNumber)}`} className="btn-secondary h-8 shrink-0 px-3 text-xs" title="Every requisition of this order, in Inventory">
          <ExternalLink size={13} /> Open all in Inventory
        </a>
      </div>
      {loading
        ? requisitions.map((r) => <div key={r.id} className="skeleton h-40 w-full rounded-xl" />)
        : requisitions.map((r) => {
            const d = details[r.id]
            if (!d || d === 'error') {
              return (
                <Section key={r.id} icon={ClipboardList} title={r.mrNumber}>
                  <p className="text-destructive flex items-center gap-1.5 text-sm">
                    <AlertCircle size={14} /> Could not load its status.
                  </p>
                </Section>
              )
            }
            return <OneRequisition key={r.id} d={d} />
          })}
    </div>
  )
}
