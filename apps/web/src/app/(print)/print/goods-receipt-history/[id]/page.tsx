'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { StoreSheet, CODE, Dash, longDate, qty, shortDate, type SheetColumn } from '@/components/print/StoreSheet'
import { HAIR, INK, LINE } from '@/components/print/doc'

/** A person as the audit trail names them. */
interface Who {
  name: string
  login: string
  code: string | null
}

interface Payload {
  header: { company: Record<string, string | null>; template: { title: string; footerNote: string | null } }
  order: { poNumber: string; poDate: string; status: string; supplier: string | null }
  totals: { unit: string | null; ordered: number; received: number; closedShort: number; stillDue: number; deliveries: number; lots: number }
  lines: Array<{
    id: string
    no: number
    item: { code: string; name: string; shade: string; uom: string }
    ordered: number
    received: number
    rejected: number
    intoStock: number
    closedShort: number
    stillDue: number
    status: string
    closedBy: Who | null
    closedAt: string | null
    closeReason: string | null
    closedVia: string | null
  }>
  receipts: Array<{
    id: string
    grnNumber: string
    grnDate: string
    status: string
    challanNo: string | null
    createdAt: string
    createdBy: Who | null
    lines: Array<{
      id: string
      lineNo: number | null
      item: { code: string; name: string; uom: string }
      lot: string | null
      store: string | null
      received: number
      intoStock: number
      extraReason: string | null
      /** Its rolls (10 Dec 2026). */
      rolls?: Array<{ rollNo: number; qty: number; designNo: string | null; shadeLot: string | null; note: string | null }>
    }>
  }>
  activity: Array<{ at: string; what: string; document: string; by: Who | null; details: string | null }>
}

const STATUS: Record<string, string> = {
  COMPLETE: 'Complete',
  PARTLY_RECEIVED: 'Partly received',
  NOT_RECEIVED: 'Not received',
  CLOSED_SHORT: 'Closed short',
  DRAFT: 'Draft',
  SENT: 'Sent',
  PARTIALLY_RECEIVED: 'Part received',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
}
const when = (v?: string | null) =>
  v ? new Date(v).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''
const who = (w: Who | null) => (w ? `${w.name} (${w.login})` : '')

/** A small ruled table under the deliveries: the order lines, then the activity log. */
function MiniTable({ title, head, rows }: { title: string; head: Array<[string, 'left' | 'right']>; rows: React.ReactNode[][] }) {
  const cell = (align: 'left' | 'right'): React.CSSProperties => ({ border: HAIR, padding: '3pt 4pt', textAlign: align, verticalAlign: 'top' })
  return (
    <div style={{ marginTop: '10pt', breakInside: 'avoid' }}>
      <div style={{ fontWeight: 700, fontSize: '9pt', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '3pt', color: INK }}>{title}</div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '8pt', color: INK, border: LINE }}>
        <thead>
          <tr>
            {head.map(([h, a]) => (
              <th key={h} style={{ ...cell(a), fontWeight: 700 }}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j} style={cell(head[j][1])}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/**
 * Goods receipt history, printed (owner, 9 Dec 2026): the deliveries against a
 * purchase order with their lots and who booked them, the order line by line
 * (a closed-short line says who closed it and why), and the activity log.
 */
export default function GoodsReceiptHistoryPrint() {
  const { id } = useParams<{ id: string }>()
  const [data, setData] = useState<Payload | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api
      .get<{ data: Payload }>(`/purchase/orders/${id}/history?print=1`)
      .then((res) => setData(res.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not read this order’s history.'))
  }, [id])

  if (error) return <p style={{ padding: 24 }}>{error}</p>
  if (!data) return <p style={{ padding: 24 }}>Loading…</p>

  const u = data.totals.unit ? ` ${data.totals.unit}` : ''
  const columns: SheetColumn[] = [
    { key: 'grn', head: 'GRN No', width: '14%' },
    { key: 'date', head: 'Date', width: '10%' },
    { key: 'challan', head: 'Challan', width: '9%' },
    { key: 'no', head: '#', width: '3%', align: 'center' },
    { key: 'item', head: 'Item', width: '14%' },
    { key: 'lot', head: 'Lot No', width: '16%' },
    { key: 'store', head: 'Store', width: '7%' },
    { key: 'received', head: 'Received', width: '8%', align: 'right' },
    { key: 'stock', head: 'Into stock', width: '6%', align: 'right' },
    { key: 'by', head: 'Booked by', width: '13%' },
  ]
  const rows = data.receipts.flatMap((r) =>
    r.lines.map((l, i) => ({
      key: l.id,
      muted: r.status === 'CANCELLED',
      spans: i === 0 ? { grn: r.lines.length, date: r.lines.length, challan: r.lines.length, by: r.lines.length } : undefined,
      covered: i === 0 ? undefined : ['grn', 'date', 'challan', 'by'],
      cells: {
        grn: (
          <>
            <span style={{ ...CODE, whiteSpace: 'nowrap' }}>{r.grnNumber}</span>
            {r.status === 'CANCELLED' ? ' (cancelled)' : ''}
          </>
        ),
        date: <span style={{ whiteSpace: 'nowrap' }}>{shortDate(r.grnDate)}</span>,
        challan: r.challanNo ?? <Dash />,
        no: l.lineNo ?? '',
        item: (
          <>
            {l.item.name}
            {l.extraReason ? (
              <>
                <br />
                <span style={{ fontSize: '7pt' }}>Extra: {l.extraReason}</span>
              </>
            ) : null}
          </>
        ),
        lot: l.lot ? <span style={CODE}>{l.lot}</span> : <Dash />,
        store: l.store ?? <Dash />,
        received: `${qty(l.received)} ${l.item.uom}`,
        stock: qty(l.intoStock),
        by: (
          <>
            {r.createdBy?.name ?? ''}
            <br />
            <span style={{ fontSize: '7pt' }}>{r.createdBy?.login ?? ''}</span>
          </>
        ),
      },
    }))
  )

  return (
    <StoreSheet
      company={data.header.company}
      title="GOODS RECEIPT HISTORY"
      number={data.order.poNumber}
      dateLabel="Printed"
      date={longDate(new Date()) ?? ''}
      backHref="/purchase/orders"
      backLabel="Purchase Orders"
      party={{
        heading: 'Supplier',
        name: data.order.supplier ?? '',
        meta: [
          ['PO No', data.order.poNumber, true],
          ['PO date', shortDate(data.order.poDate)],
          ['Status', STATUS[data.order.status] ?? data.order.status],
          ['Ordered', `${qty(data.totals.ordered)}${u}`],
          ['Received', `${qty(data.totals.received)}${u}`],
          ['Closed short', data.totals.closedShort ? `${qty(data.totals.closedShort)}${u}` : '—'],
          ['Still due', data.totals.stillDue ? `${qty(data.totals.stillDue)}${u}` : '—'],
          ['Deliveries · lots', `${data.totals.deliveries} · ${data.totals.lots}`],
        ],
      }}
      columns={columns}
      rows={rows}
      after={
        <>
          <MiniTable
            title="Order lines"
            head={[
              ['#', 'left'],
              ['Item', 'left'],
              ['Ordered', 'right'],
              ['Received', 'right'],
              ['Closed short', 'right'],
              ['Still due', 'right'],
              ['Status', 'left'],
            ]}
            rows={data.lines.map((l) => [
              l.no,
              `${l.item.name} · ${l.item.code}`,
              `${qty(l.ordered)} ${l.item.uom}`,
              qty(l.received),
              l.closedShort ? qty(l.closedShort) : '—',
              l.stillDue ? qty(l.stillDue) : '—',
              l.status === 'CLOSED_SHORT' ? (
                <>
                  Closed short by {who(l.closedBy)}, {when(l.closedAt)}
                  {l.closedVia ? ` (${l.closedVia})` : ''}
                  {l.closeReason ? ` — “${l.closeReason}”` : ''}
                </>
              ) : (
                (STATUS[l.status] ?? l.status)
              ),
            ])}
          />
          {data.receipts.some((r) => r.lines.some((l) => l.rolls?.length)) && (
            <MiniTable
              title="Rolls received"
              head={[
                ['GRN No', 'left'],
                ['Item', 'left'],
                ['Lot No', 'left'],
                ['Roll', 'left'],
                ['Qty', 'right'],
                ['Design no.', 'left'],
                ['Shade lot', 'left'],
                ['Note', 'left'],
              ]}
              rows={data.receipts.flatMap((r) =>
                r.lines.flatMap((l) =>
                  (l.rolls ?? []).map((ro) => [
                    r.grnNumber,
                    l.item.name,
                    l.lot ?? '',
                    String(ro.rollNo).padStart(2, '0'),
                    `${qty(ro.qty)} ${l.item.uom}`,
                    ro.designNo ?? '',
                    ro.shadeLot ?? '',
                    ro.note ?? '',
                  ]),
                ),
              )}
            />
          )}
          <MiniTable
            title="Activity log"
            head={[
              ['When', 'left'],
              ['What', 'left'],
              ['Document', 'left'],
              ['Done by (login ID)', 'left'],
              ['Details / reason', 'left'],
            ]}
            rows={data.activity.map((a) => [when(a.at), a.what, a.document, who(a.by), a.details ?? ''])}
          />
        </>
      }
      signatures={[{ role: 'Prepared by' }, { role: 'Checked by' }]}
      footerNote={data.header.template.footerNote ?? 'Goods receipt history of the purchase order, with who did what and when.'}
    />
  )
}
