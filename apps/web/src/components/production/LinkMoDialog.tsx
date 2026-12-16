'use client'

import { useEffect, useState } from 'react'
import { ClipboardList, Link2, Loader2, Plus } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'

/** A sales order a direct manufacturing order can be made for: it has every style and colour the MO makes. */
interface Linkable {
  id: string
  soNumber: string
  customer: string
  deliveryDate: string | null
  brand: string
}

/**
 * A direct manufacturing order (stock or samples) taken over by a sales
 * order: pick the order, and each of its lines goes on the order's line of
 * the same finished item. Only orders with every style and colour it makes
 * are offered.
 */
export function LinkMoDialog({
  moId,
  moNumber,
  onCancel,
  onLinked,
  onNewOrder,
}: {
  moId: string
  moNumber: string
  onCancel: () => void
  onLinked: (message: string) => void
  /** No order fits yet: opens the Sales Order form filled in with what this MO makes. */
  onNewOrder: () => void
}) {
  const [orders, setOrders] = useState<Linkable[] | null>(null)
  const [soId, setSoId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    api
      .get<{ data: Linkable[] }>(`/production/orders/${moId}/linkable`)
      .then((r) => setOrders(r.data))
      .catch((err) => {
        setOrders([])
        setError(err instanceof ApiError ? err.message : 'Could not load the sales orders.')
      })
  }, [moId])

  const link = async () => {
    if (!soId) return
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message?: string }>(`/production/orders/${moId}/link`, { soId })
      onLinked(res.message ?? `${moNumber} linked.`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not link it.')
      setBusy(false)
    }
  }

  const picked = orders?.find((o) => o.id === soId)
  // The frame and section every form wears (3 Dec 2026), the New Item form's.
  // Opened over the MO's own window, so a layer above it.
  return (
    <FormFrame
      layer="z-[60]"
      icon={Link2}
      title="Link to a sales order"
      subtitle={`Make ${moNumber} for a sales order`}
      width="max-w-2xl"
      error={error}
      busy={busy}
      onClose={onCancel}
      footer={
        <button type="button" className="btn-secondary" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      }
      primary={
        <button type="button" className="btn-primary" onClick={() => void link()} disabled={!soId || busy}>
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Link2 size={15} />} Make it for this order
        </button>
      }
    >
      <Section icon={ClipboardList} title="Sales order">
        <p className="text-muted-foreground mb-3 text-sm">
          Its lines go on the order&apos;s lines of the same items, it takes the order&apos;s brand, and pieces already tagged are kept for the order. Anything made beyond what the order still needs goes to stock.
        </p>
        <label className="form-label" htmlFor="link-mo-so">
          Sales order
        </label>
        {orders === null ? (
          <div className="skeleton h-10 w-full rounded-lg" />
        ) : orders.length ? (
          <SmartSelect id="link-mo-so" className="form-input" value={soId} onChange={(e) => setSoId(e.target.value)}>
            <option value="">Pick the order…</option>
            {orders.map((o) => (
              <option key={o.id} value={o.id} data-sub={`${o.customer} · ${o.brand}${o.deliveryDate ? ` · due ${formatDate(o.deliveryDate)}` : ''}`}>
                {o.soNumber}
              </option>
            ))}
          </SmartSelect>
        ) : (
          <p className="text-muted-foreground text-sm">No open sales order has every style and colour {moNumber} makes.</p>
        )}
        {picked && <p className="form-help">From then on it shows {picked.customer}, under {picked.brand}.</p>}
        <div className="border-border mt-4 flex flex-wrap items-center justify-between gap-2 border-t pt-3">
          <p className="text-muted-foreground text-xs">
            {orders && orders.length ? "Not one of these? Make a new order for it." : 'Make one instead, filled in with what it makes.'}
          </p>
          <button type="button" className="btn-secondary shrink-0" onClick={onNewOrder} disabled={busy}>
            <Plus size={15} /> New sales order for this MO
          </button>
        </div>
      </Section>
    </FormFrame>
  )
}
