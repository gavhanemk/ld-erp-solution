'use client'

import { useEffect, useState } from 'react'
import { AlertCircle, History, ListChecks, Loader2, PackageCheck, Printer, Truck } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'

/** Who did something: name and login ID (and employee code when set). */
interface Who {
  name: string
  login: string
  code: string | null
}

interface HistoryLine {
  id: string
  no: number
  item: { code: string; name: string; shade: string; uom: string }
  ordered: number
  received: number
  rejected: number
  intoStock: number
  closedShort: number
  stillDue: number
  status: 'COMPLETE' | 'PARTLY_RECEIVED' | 'NOT_RECEIVED' | 'CLOSED_SHORT'
  closedBy: Who | null
  closedAt: string | null
  closeReason: string | null
  closedVia: string | null
}

interface HistoryReceipt {
  id: string
  grnNumber: string
  grnDate: string
  status: 'DRAFT' | 'QC_PENDING' | 'ACCEPTED' | 'REJECTED' | 'CANCELLED'
  challanNo: string | null
  challanDate: string | null
  gateEntryNo: string | null
  vehicleNo: string | null
  lotNo: string | null
  notes: string | null
  createdAt: string
  createdBy: Who | null
  qc: 'PENDING' | 'CHECKED' | null
  qcRejected: number
  bills: Array<{ billNumber: string; status: string }>
  lines: Array<{
    id: string
    lineNo: number | null
    item: { code: string; name: string; shade: string; uom: string }
    lot: string | null
    store: string | null
    received: number
    rejected: number
    intoStock: number
    /** Why this line brought more than the order needed, when said. */
    extraReason: string | null
    /** Its rolls (10 Dec 2026), and their totals by the supplier's shade lot. */
    rolls?: Array<{ rollNo: number; qty: number; designNo: string | null; shadeLot: string | null; note: string | null }>
    shades?: Array<{ shadeLot: string | null; rolls: number; qty: number }>
  }>
}

/** "Shade 4471: 2 rolls, 200 mtr" — which rolls can be cut together. */
const shadeText = (s: { shadeLot: string | null; rolls: number; qty: number }, unit: string) =>
  `${s.shadeLot ? `Shade ${s.shadeLot}` : 'No shade lot'}: ${s.rolls} ${s.rolls === 1 ? 'roll' : 'rolls'}, ${Number(s.qty.toFixed(3)).toLocaleString('en-IN')} ${unit}`

interface ActivityRow {
  at: string
  what: string
  document: string
  by: Who | null
  ip: string | null
  details: string | null
}

interface History {
  order: { id: string; poNumber: string; poDate: string; status: string; supplier: string | null; createdAt: string; createdBy: Who | null }
  totals: {
    unit: string | null
    ordered: number
    received: number
    rejected: number
    intoStock: number
    closedShort: number
    stillDue: number
    deliveries: number
    cancelledDeliveries: number
    lots: number
  }
  lines: HistoryLine[]
  receipts: HistoryReceipt[]
  activity: ActivityRow[]
}

const qty = (v: number) => Number(v).toLocaleString('en-IN', { maximumFractionDigits: 3 })
const day = (v?: string | null) =>
  v ? new Date(v).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'
const dayTime = (v?: string | null) =>
  v
    ? new Date(v).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
    : '—'

const LINE_STATUS: Record<HistoryLine['status'], { label: string; cls: string }> = {
  COMPLETE: { label: 'Complete', cls: 'badge-success' },
  PARTLY_RECEIVED: { label: 'Partly received', cls: 'badge-warning' },
  NOT_RECEIVED: { label: 'Not received', cls: 'badge-neutral' },
  CLOSED_SHORT: { label: 'Closed short', cls: 'badge-info' },
}
const ORDER_STATUS: Record<string, string> = {
  DRAFT: 'Draft',
  SENT: 'Sent',
  PARTIALLY_RECEIVED: 'Part received',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
}
const RECEIPT_STATUS: Record<HistoryReceipt['status'], { label: string; cls: string }> = {
  ACCEPTED: { label: 'Received', cls: 'badge-success' },
  QC_PENDING: { label: 'Waiting for checking', cls: 'badge-warning' },
  REJECTED: { label: 'Refused', cls: 'badge-danger' },
  CANCELLED: { label: 'Cancelled', cls: 'badge-neutral' },
  DRAFT: { label: 'Draft', cls: 'badge-info' },
}

/** A person as the audit trail names them: name, then login ID underneath. */
function Person({ who, ip }: { who: Who | null; ip?: string | null }) {
  if (!who) return <span className="text-muted-foreground">—</span>
  return (
    <span className="block min-w-0" title={ip ? `From ${ip}` : undefined}>
      <span className="text-foreground block">{who.name}</span>
      <span className="text-muted-foreground block break-all font-mono text-[10.5px]">
        {who.login}
        {who.code ? ` · ${who.code}` : ''}
      </span>
    </span>
  )
}

/** A table that scrolls sideways inside its card, never the page. */
function Table({ children }: { children: React.ReactNode }) {
  return (
    <div className="border-border overflow-x-auto rounded-lg border">
      <table className="subtable w-full text-sm [&_td]:align-top">{children}</table>
    </div>
  )
}

/**
 * Everything that has happened on one purchase order's receiving side, for
 * the office and for audit (owner, 9 Dec 2026): the order line by line, every
 * delivery with its lots, stores, check and bills, and who did what and when.
 * Read from GET /purchase/orders/:id/history; a line closed short is shown as
 * closed — with who, when and why — not as still due.
 */
export function GoodsReceiptHistoryDialog({
  poId,
  poNumber,
  supplierName,
  onClose,
}: {
  poId: string
  poNumber: string
  supplierName?: string | null
  onClose: () => void
}) {
  const [data, setData] = useState<History | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let gone = false
    api
      .get<{ data: History }>(`/purchase/orders/${poId}/history`)
      .then((res) => !gone && setData(res.data))
      .catch((err) => !gone && setError(err instanceof ApiError ? err.message : 'Could not read this order’s history.'))
    return () => {
      gone = true
    }
  }, [poId])

  const t = data?.totals
  const unit = t?.unit ? ` ${t.unit}` : ''
  const figure = (v: number | undefined, withUnit = true) => (!v ? '—' : `${qty(v)}${withUnit ? unit : ''}`)
  const printHref = `/print/goods-receipt-history/${poId}`

  return (
    <FormFrame
      icon={PackageCheck}
      title="Goods Receipt History"
      subtitle={
        <>
          <span className="text-foreground font-mono">{poNumber}</span>
          {(data?.order.supplier ?? supplierName) ? ` · ${data?.order.supplier ?? supplierName}` : ''}
          {data ? ` · ordered ${day(data.order.poDate)} · ${ORDER_STATUS[data.order.status] ?? data.order.status}` : ''}
        </>
      }
      width="max-w-7xl"
      onClose={onClose}
      error={error}
      primary={
        <a href={printHref} target="_blank" rel="noreferrer" className="btn-primary flex items-center gap-2">
          <Printer size={15} /> Print
        </a>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose}>
          Close
        </button>
      }
    >
      {!data && !error && (
        <p className="text-muted-foreground flex items-center gap-2 px-1 py-6 text-sm">
          <Loader2 size={14} className="animate-spin" /> Loading the order’s history…
        </p>
      )}

      {data && t && (
        <>
          {/* ── Figures ─────────────────────────────────────────────── */}
          <div role="region" aria-label="Order figures" className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {(
              [
                ['Ordered', figure(t.ordered), ''],
                ['Received', figure(t.received), ''],
                ['Closed short', figure(t.closedShort), t.closedShort ? 'teal-ink' : ''],
                ['Still due', figure(t.stillDue), t.stillDue ? 'warn-text' : ''],
                ['Deliveries', String(t.deliveries), ''],
                ['Lots', String(t.lots), ''],
              ] as Array<[string, string, string]>
            ).map(([label, value, tone]) => (
              <div key={label} className="border-border bg-card rounded-xl border px-3.5 py-2.5">
                <p className="text-muted-foreground text-[11px] font-semibold uppercase tracking-wider">{label}</p>
                <p className={`text-foreground mt-0.5 text-lg font-semibold tabular-nums ${tone}`}>{value}</p>
              </div>
            ))}
          </div>
          {t.cancelledDeliveries > 0 && (
            <p className="text-muted-foreground -mt-1 px-1 text-xs">
              {t.cancelledDeliveries} cancelled {t.cancelledDeliveries === 1 ? 'delivery is' : 'deliveries are'} listed below but not counted.
            </p>
          )}

          {/* ── 1. Order lines ─────────────────────────────────────── */}
          <div role="region" aria-label="Order lines">
            <Section icon={ListChecks} title="1. Order lines">
              <Table>
                <thead>
                  <tr>
                    <th className="w-10 text-center">#</th>
                    <th>Item</th>
                    <th className="text-right">Ordered</th>
                    <th className="text-right">Received</th>
                    <th className="text-right">Rejected</th>
                    <th className="text-right">Into stock</th>
                    <th className="text-right">Closed short</th>
                    <th className="text-right">Still due</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {data.lines.map((l) => {
                    const s = LINE_STATUS[l.status]
                    return (
                      <tr key={l.id}>
                        <td className="text-muted-foreground text-center tabular-nums">{l.no}</td>
                        <td className="min-w-[14rem]">
                          <span className="text-foreground block">{l.item.name}</span>
                          <span className="text-muted-foreground block font-mono text-[10.5px]">
                            {l.item.code}
                            {l.item.shade ? ` · ${l.item.shade}` : ''}
                          </span>
                        </td>
                        <td className="text-right tabular-nums">{qty(l.ordered)} {l.item.uom}</td>
                        <td className="text-right tabular-nums">{qty(l.received)}</td>
                        <td className="text-right tabular-nums">{l.rejected ? qty(l.rejected) : <span className="text-muted-foreground">—</span>}</td>
                        <td className="text-right tabular-nums">{qty(l.intoStock)}</td>
                        <td className="text-right tabular-nums">{l.closedShort ? qty(l.closedShort) : <span className="text-muted-foreground">—</span>}</td>
                        <td className="text-right tabular-nums">{l.stillDue ? <span className="warn-text font-medium">{qty(l.stillDue)}</span> : <span className="text-muted-foreground">—</span>}</td>
                        <td className="min-w-[16rem]">
                          <span className={s.cls}>{s.label}</span>
                          {l.status === 'CLOSED_SHORT' && (
                            <div className="text-muted-foreground mt-1.5 space-y-0.5 text-xs">
                              <Person who={l.closedBy} />
                              <span className="block">
                                {dayTime(l.closedAt)}
                                {l.closedVia ? ` · ${l.closedVia}` : ''}
                              </span>
                              {l.closeReason && <span className="text-foreground block">“{l.closeReason}”</span>}
                            </div>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </Table>
            </Section>
          </div>

          {/* ── 2. Deliveries ──────────────────────────────────────── */}
          <div role="region" aria-label="Deliveries">
            <Section icon={Truck} title="2. Deliveries (GRNs)">
              {data.receipts.length === 0 ? (
                <p className="text-muted-foreground py-4 text-center text-sm">Nothing has arrived against {poNumber} yet.</p>
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <th>GRN</th>
                      <th>Paperwork</th>
                      <th className="w-10 text-center">#</th>
                      <th>Item</th>
                      <th>Lot No</th>
                      <th>Store</th>
                      <th className="text-right">Received</th>
                      <th className="text-right">Rejected</th>
                      <th className="text-right">Into stock</th>
                      <th>QC</th>
                      <th>Bill</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.receipts.map((r) => {
                      const s = RECEIPT_STATUS[r.status]
                      const off = r.status === 'CANCELLED'
                      const span = Math.max(1, r.lines.length)
                      const head = (
                        <>
                          {/* The receipt: its number, the day it came in, where it stands, who booked it. */}
                          <td rowSpan={span} className="min-w-[14.5rem]">
                            <a
                              href={`/print/goods-receipt/${r.id}`}
                              target="_blank"
                              rel="noreferrer"
                              className="teal-ink font-mono text-xs hover:underline"
                              title={`Open ${r.grnNumber}`}
                            >
                              {r.grnNumber}
                            </a>
                            <span className="text-muted-foreground block text-[11px]">Received on {day(r.grnDate)}</span>
                            <span className={`${s.cls} mt-1 block w-max`}>{s.label}</span>
                            <span className="border-border/70 mt-2 block border-t pt-1.5 text-xs">
                              <span className="text-muted-foreground block text-[10.5px] font-semibold uppercase tracking-wider">Booked by</span>
                              <Person who={r.createdBy} />
                              <span className="text-muted-foreground block text-[11px]">{dayTime(r.createdAt)}</span>
                            </span>
                          </td>
                          {/* The paper that came with the lorry. */}
                          <td rowSpan={span} className="whitespace-nowrap text-xs">
                            <span className="block">
                              <span className="text-muted-foreground">Challan </span>
                              {r.challanNo ? <span className="font-mono">{r.challanNo}</span> : '—'}
                            </span>
                            {r.challanDate && <span className="text-muted-foreground block">dated {day(r.challanDate)}</span>}
                            <span className="block">
                              <span className="text-muted-foreground">Gate </span>
                              {r.gateEntryNo || '—'}
                            </span>
                            <span className="block">
                              <span className="text-muted-foreground">Vehicle </span>
                              {r.vehicleNo || '—'}
                            </span>
                          </td>
                        </>
                      )
                      const tail = (
                        <>
                          <td rowSpan={span} className="whitespace-nowrap">
                            {r.qc === 'CHECKED' ? (
                              <span className="badge-success">Checked{r.qcRejected ? ` · ${qty(r.qcRejected)} rejected` : ''}</span>
                            ) : r.qc === 'PENDING' ? (
                              <span className="badge-warning">Pending</span>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                          <td rowSpan={span} className="whitespace-nowrap">
                            {r.bills.length ? (
                              r.bills.map((b) => (
                                <span key={b.billNumber} className={`block font-mono text-xs ${b.status === 'CANCELLED' ? 'text-muted-foreground line-through' : ''}`}>
                                  {b.billNumber}
                                </span>
                              ))
                            ) : (
                              <span className="text-muted-foreground">{off ? '—' : 'Not billed'}</span>
                            )}
                          </td>
                        </>
                      )
                      return r.lines.map((l, i) => (
                        <tr key={l.id} className={off ? 'opacity-60' : ''}>
                          {i === 0 && head}
                          <td className="text-muted-foreground text-center tabular-nums">{l.lineNo ?? '—'}</td>
                          <td className="min-w-[9rem]">
                            <span className="text-foreground block">{l.item.name}</span>
                            <span className="text-muted-foreground block font-mono text-[10.5px]">
                              {l.item.code}
                              {l.item.shade ? ` · ${l.item.shade}` : ''}
                            </span>
                            {l.extraReason && <span className="warn-text mt-0.5 block text-[11px]">Extra: {l.extraReason}</span>}
                            {l.shades?.map((sh) => (
                              <span key={sh.shadeLot ?? '-'} className="text-muted-foreground mt-0.5 block text-[11px]">
                                {shadeText(sh, l.item.uom)}
                              </span>
                            ))}
                          </td>
                          <td className="whitespace-nowrap font-mono text-[11px]">{l.lot || <span className="text-muted-foreground">—</span>}</td>
                          <td className="whitespace-nowrap">{l.store ?? '—'}</td>
                          <td className="text-right tabular-nums">{qty(l.received)} {l.item.uom}</td>
                          <td className="text-right tabular-nums">{l.rejected ? qty(l.rejected) : <span className="text-muted-foreground">—</span>}</td>
                          <td className="text-right tabular-nums">{qty(l.intoStock)}</td>
                          {i === 0 && tail}
                        </tr>
                      ))
                    })}
                  </tbody>
                </Table>
              )}
              {/* Each delivery line's rolls (10 Dec 2026): number in its lot, size, design, shade lot. */}
              {data.receipts.some((r) => r.lines.some((l) => l.rolls?.length)) && (
                <div className="mt-4 space-y-3" role="region" aria-label="Rolls received">
                  <h4 className="text-foreground text-sm font-semibold">Rolls received</h4>
                  {data.receipts.flatMap((r) =>
                    r.lines
                      .filter((l) => l.rolls?.length)
                      .map((l) => (
                        <div key={l.id} className={r.status === 'CANCELLED' ? 'opacity-60' : ''}>
                          <p className="text-muted-foreground mb-1 text-xs">
                            <span className="text-foreground font-mono">{r.grnNumber}</span> · {l.item.name}
                            {l.lot ? (
                              <>
                                {' · Lot '}
                                <span className="text-foreground font-mono">{l.lot}</span>
                              </>
                            ) : null}
                            {` · ${l.rolls!.length} ${l.rolls!.length === 1 ? 'roll' : 'rolls'}`}
                          </p>
                          <Table>
                            <thead>
                              <tr>
                                <th className="w-14">Roll</th>
                                <th className="text-right">Qty</th>
                                <th>Design no.</th>
                                <th>Shade lot</th>
                                <th>Note</th>
                              </tr>
                            </thead>
                            <tbody>
                              {l.rolls!.map((ro) => (
                                <tr key={ro.rollNo}>
                                  <td className="font-mono tabular-nums">{String(ro.rollNo).padStart(2, '0')}</td>
                                  <td className="text-right tabular-nums">
                                    {qty(ro.qty)} {l.item.uom}
                                  </td>
                                  <td>{ro.designNo || <span className="text-muted-foreground">—</span>}</td>
                                  <td className="font-semibold">{ro.shadeLot || <span className="text-muted-foreground font-normal">—</span>}</td>
                                  <td className="text-muted-foreground">{ro.note || '—'}</td>
                                </tr>
                              ))}
                            </tbody>
                          </Table>
                          {l.shades?.length ? <p className="text-muted-foreground mt-1 text-xs">{l.shades.map((sh) => shadeText(sh, l.item.uom)).join(' · ')}</p> : null}
                        </div>
                      )),
                  )}
                </div>
              )}
            </Section>
          </div>

          {/* ── 3. Activity log ────────────────────────────────────── */}
          <div role="region" aria-label="Activity log">
            <Section icon={History} title="3. Activity log">
              <p className="text-muted-foreground -mt-1 mb-2 text-xs">
                Who did what, newest first. Point at a name to see the computer’s network address where it was recorded.
              </p>
              <Table>
                <thead>
                  <tr>
                    <th>When</th>
                    <th>What</th>
                    <th>Document</th>
                    <th>Done by</th>
                    <th>Details / reason</th>
                  </tr>
                </thead>
                <tbody>
                  {data.activity.map((a, i) => (
                    <tr key={`${a.at}-${i}`}>
                      <td className="whitespace-nowrap tabular-nums">{dayTime(a.at)}</td>
                      <td className="text-foreground min-w-[12rem]">{a.what}</td>
                      <td className="whitespace-nowrap font-mono text-xs">{a.document}</td>
                      <td className="min-w-[12rem]">
                        <Person who={a.by} ip={a.ip} />
                      </td>
                      <td className="text-muted-foreground min-w-[14rem]">{a.details || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </Section>
          </div>
        </>
      )}

      {error && !data && (
        <p className="flex items-center gap-2 text-sm text-red-400">
          <AlertCircle size={14} /> {error}
        </p>
      )}
    </FormFrame>
  )
}
