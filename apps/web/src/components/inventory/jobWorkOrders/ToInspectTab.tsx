'use client'

import { Fragment, useMemo, useState } from 'react'
import Link from 'next/link'
import { ClipboardCheck, Loader2, RotateCcw } from 'lucide-react'
import { can } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { ScrollableTable } from '@/components/tables/ScrollableTable'
import { InspectDialog, ReworkDialog } from './InspectDialog'
import { qty, type ReworkHeld, type ToInspect, type ToInspectLine } from './orderTypes'

/*
 * The To inspect tab of Job Work Out (docs/15 §8.2, Phase 3): receipt lines
 * waiting for inspection, a receipt to a group with its Inspect button; and
 * the pieces an inspection held for rework, waiting to go back to the job
 * worker. The hub reads the list (it also counts it on the tab); this shows it
 * and opens the windows.
 */

export function ToInspectTab({
  data,
  loading,
  error,
  onSaved,
}: {
  data: ToInspect | null
  loading: boolean
  error: string | null
  /** A save went through: the message for the page, and the list read again. */
  onSaved: (message: string) => void
}) {
  const [inspecting, setInspecting] = useState<string | null>(null)
  const [reworking, setReworking] = useState<ReworkHeld[] | null>(null)
  const mayAct = can('inventory', 'create')

  // A receipt to a group, oldest first, as the server lists them.
  const receipts = useMemo(() => {
    const m = new Map<string, ToInspectLine[]>()
    for (const l of data?.lines ?? []) m.set(l.returnId, [...(m.get(l.returnId) ?? []), l])
    return [...m.entries()].map(([returnId, lines]) => ({ returnId, lines }))
  }, [data])

  // Rework goes back one store at a time: a receipt and a store to a row.
  const held = useMemo(() => {
    const m = new Map<string, ReworkHeld[]>()
    for (const r of data?.rework ?? []) {
      const k = `${r.returnId}|${r.store.id}`
      m.set(k, [...(m.get(k) ?? []), r])
    }
    return [...m.entries()].map(([key, lines]) => ({ key, lines }))
  }, [data])

  if (error && !data) return <div className="glass-card p-4 text-sm text-red-400">{error}</div>
  if (!data) return <p className="text-muted-foreground glass-card p-4 text-sm">{loading ? 'Loading...' : 'Nothing to show.'}</p>

  return (
    <div className={`space-y-4 transition-opacity ${loading ? 'opacity-60' : ''}`}>
      <div className="glass-card overflow-hidden p-0">
        <div className="flex items-center gap-2 px-4 pt-4">
          <ClipboardCheck size={16} className="text-primary" />
          <h2 className="text-sm font-semibold">To inspect</h2>
          {loading && <Loader2 size={14} className="text-muted-foreground animate-spin" />}
        </div>
        {receipts.length === 0 ? (
          <p className="text-muted-foreground px-4 py-8 text-center text-sm">
            Nothing waits for inspection. What comes back on an order that is inspected waits here, as To inspect, until it is checked.
          </p>
        ) : (
          <ScrollableTable className="mt-2">
            <table className="data-table table-compact min-w-full">
              <thead>
                <tr className="bg-secondary">
                  <th className="whitespace-nowrap">Item</th>
                  <th className="whitespace-nowrap">Store</th>
                  <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>
                    Received
                  </th>
                  <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>
                    Inspected
                  </th>
                  <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>
                    To inspect
                  </th>
                  <th className="whitespace-nowrap">Rework round</th>
                </tr>
              </thead>
              <tbody>
                {receipts.map((g) => {
                  const head = g.lines[0]
                  return (
                    <Fragment key={g.returnId}>
                      <tr className="bg-secondary/40">
                        <td colSpan={6}>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs">
                              <span className="font-mono font-semibold text-teal-400">{head.returnNumber}</span>
                              <span className="text-muted-foreground">{formatDate(head.returnDate)}</span>
                              <span className="text-sm font-medium text-foreground">{head.jobWorker.name}</span>
                              <span className="text-muted-foreground">
                                their challan {head.theirChallanNo ?? 'none'} · on {head.challanNumber}
                              </span>
                              {head.order && (
                                <Link href={`/inventory/job-work/orders/${head.order.id}`} className="font-mono text-teal-400 hover:underline">
                                  {head.order.orderNumber}
                                </Link>
                              )}
                              {head.process && <span className="text-foreground">{head.process}</span>}
                            </div>
                            {mayAct && (
                              <button type="button" className="btn-primary h-7 px-2.5 text-xs" onClick={() => setInspecting(g.returnId)} aria-label={`Inspect ${head.returnNumber}`}>
                                <ClipboardCheck size={13} /> Inspect
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                      {g.lines.map((l) => (
                        <tr key={l.returnLineId}>
                          <td className="min-w-[200px] text-sm">
                            <span className="font-medium text-foreground">{l.item.name}</span>
                            <span className="text-muted-foreground block font-mono text-[11px]">{l.item.code}</span>
                          </td>
                          <td className="whitespace-nowrap text-sm">{l.store.name}</td>
                          <td className="whitespace-nowrap text-right text-sm tabular-nums">
                            {qty(l.received)} <span className="text-muted-foreground text-xs">{l.item.uom?.symbol}</span>
                          </td>
                          <td className="whitespace-nowrap text-right text-sm tabular-nums">{l.inspected ? qty(l.inspected) : <span className="text-muted-foreground">—</span>}</td>
                          <td className="whitespace-nowrap text-right text-sm font-semibold tabular-nums">
                            {qty(l.toInspect)} <span className="text-muted-foreground text-xs font-normal">{l.item.uom?.symbol}</span>
                          </td>
                          <td className="whitespace-nowrap text-xs">
                            {l.reworkRound > 0 ? `Back from round ${l.reworkRound}` : <span className="text-muted-foreground">First time</span>}
                            {!l.reworkAllowed && <span className="badge-warning ml-1.5">No more rework</span>}
                          </td>
                        </tr>
                      ))}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </ScrollableTable>
        )}
      </div>

      <div className="glass-card overflow-hidden p-0">
        <div className="flex items-center gap-2 px-4 pt-4">
          <RotateCcw size={16} className="text-primary" />
          <h2 className="text-sm font-semibold">Held for rework</h2>
        </div>
        {held.length === 0 ? (
          <p className="text-muted-foreground px-4 py-8 text-center text-sm">Nothing is held for rework. Pieces an inspection sends to rework wait here until they go back to the job worker.</p>
        ) : (
          <ScrollableTable className="mt-2">
            <table className="data-table table-compact min-w-full">
              <thead>
                <tr className="bg-secondary">
                  <th className="whitespace-nowrap">Receipt</th>
                  <th className="whitespace-nowrap">Job worker</th>
                  <th className="whitespace-nowrap">Order</th>
                  <th className="whitespace-nowrap">Held</th>
                  <th className="whitespace-nowrap">Store</th>
                  <th className="whitespace-nowrap">Goes back as</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {held.map((h) => {
                  const head = h.lines[0]
                  return (
                    <tr key={h.key}>
                      <td className="whitespace-nowrap font-mono text-xs font-semibold text-teal-400">{head.returnNumber}</td>
                      <td className="whitespace-nowrap text-sm">{head.jobWorker.name}</td>
                      <td className="whitespace-nowrap text-xs">
                        {head.order ? (
                          <Link href={`/inventory/job-work/orders/${head.order.id}`} className="font-mono text-teal-400 hover:underline">
                            {head.order.orderNumber}
                          </Link>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="min-w-[200px] text-sm">
                        {h.lines.map((l) => (
                          <div key={l.returnLineId}>
                            <span className="tabular-nums">
                              {qty(l.held)} {l.item.uom?.symbol}
                            </span>{' '}
                            {l.item.name}
                          </div>
                        ))}
                      </td>
                      <td className="whitespace-nowrap text-sm">{head.store.name}</td>
                      <td className="whitespace-nowrap text-xs">Rework round {Math.max(...h.lines.map((l) => l.nextRound))}</td>
                      <td className="whitespace-nowrap text-right">
                        {mayAct && (
                          <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onClick={() => setReworking(h.lines)}>
                            <RotateCcw size={13} /> Send back for rework
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </ScrollableTable>
        )}
      </div>

      {inspecting && (
        <InspectDialog
          returnIds={[inspecting]}
          lines={data.lines}
          onClose={() => setInspecting(null)}
          onSaved={(m) => {
            setInspecting(null)
            onSaved(m)
          }}
        />
      )}
      {reworking && (
        <ReworkDialog
          lines={reworking}
          onClose={() => setReworking(null)}
          onSaved={(m) => {
            setReworking(null)
            onSaved(m)
          }}
        />
      )}
    </div>
  )
}
