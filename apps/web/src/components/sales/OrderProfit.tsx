'use client'

import { useEffect, useState } from 'react'
import { TrendingUp } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { formatRupees } from '@/lib/utils'
import { Section } from '@/components/purchase/Section'

interface Profit {
  orderValue: number
  estimate: number
  expectedProfit: number | null
  invoiced: number
  actual: number
  profitSoFar: number | null
  mos: Array<{ moNumber: string; status: string; estimate: number; actual: number }>
  /** Why what its MOs cost could not be shown, when it could not. */
  costProblem?: string | null
}

const pct = (part: number, of: number) => (of > 0 ? `${((part / of) * 100).toFixed(1)}%` : '')

/**
 * What a sales order earns (16 Dec 2026, the owner: profit per order), before
 * GST: expected — its value against the BOM estimate of its MOs — and so far
 * — invoiced, less credit notes, against what its MOs have actually cost. The
 * actual cost is Production → Style Costing's, MO by MO. Shown only to those
 * who may see costs & margins.
 */
export function OrderProfit({ orderId }: { orderId: string }) {
  const [data, setData] = useState<Profit | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    setData(null)
    setProblem(null)
    api
      .get<{ data: Profit }>(`/sales/orders/${orderId}/profit`)
      .then((r) => alive && setData(r.data))
      .catch((err) => alive && setProblem(err instanceof ApiError ? err.message : 'Could not work out the profit.'))
    return () => {
      alive = false
    }
  }, [orderId])

  const row = (label: string, value: number | null, strong = false, note?: string) => (
    <div key={label} className="flex items-center justify-between gap-3">
      <dt className={strong ? 'text-foreground font-medium' : 'text-muted-foreground'}>{label}</dt>
      <dd className={`tabular-nums ${strong ? (value != null && value < 0 ? 'text-destructive font-semibold' : 'text-foreground font-semibold') : 'text-foreground'}`}>
        {value == null ? '—' : formatRupees(value)}
        {note && <span className="text-muted-foreground ml-1.5 text-xs font-normal">{note}</span>}
      </dd>
    </div>
  )

  return (
    <Section icon={TrendingUp} title="Profit">
      {problem ? (
        <p className="text-muted-foreground text-sm">{problem}</p>
      ) : !data ? (
        <div className="skeleton h-24 w-full rounded-lg" />
      ) : data.costProblem ? (
        <div className="space-y-1.5 text-sm">
          <dl className="space-y-1.5">
            {row('Order value, before GST', data.orderValue)}
            {row('Invoiced, less credit notes', data.invoiced)}
          </dl>
          <p className="warn-text text-xs">{data.costProblem}</p>
        </div>
      ) : !data.mos.length ? (
        <p className="text-muted-foreground text-sm">No manufacturing order for it yet, so there is no cost to set against it.</p>
      ) : (
        <div className="space-y-3 text-sm">
          <dl className="space-y-1.5">
            {row('Order value, before GST', data.orderValue)}
            {row('BOM estimate of its MOs', data.estimate)}
            {row('Expected profit', data.expectedProfit, true, data.expectedProfit != null ? pct(data.expectedProfit, data.orderValue) : undefined)}
          </dl>
          <dl className="border-border space-y-1.5 border-t pt-2">
            {row('Invoiced, less credit notes', data.invoiced)}
            {row('Actual cost of its MOs so far', data.actual)}
            {data.profitSoFar != null ? (
              row('Profit so far', data.profitSoFar, true, pct(data.profitSoFar, data.invoiced))
            ) : (
              <p className="text-muted-foreground text-xs">Profit so far shows once something is invoiced.</p>
            )}
          </dl>
          <ul className="border-border space-y-0.5 border-t pt-2 text-xs">
            {data.mos.map((m) => (
              <li key={m.moNumber} className="flex items-center justify-between gap-2">
                <span className="text-foreground font-mono">{m.moNumber}</span>
                <span className="text-muted-foreground">{m.status}</span>
                <span className="text-muted-foreground tabular-nums">
                  est. {formatRupees(m.estimate)} · actual {formatRupees(m.actual)}
                </span>
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground text-[11px] leading-snug">Before GST. The actual cost is the same as Production → Style Costing shows for these MOs.</p>
        </div>
      )}
    </Section>
  )
}
