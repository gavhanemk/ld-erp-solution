'use client'

import { StoreSheet, Eyebrow, TotalsBox, WordsAndTotals, longDate, shortDate, qty, CODE, NUM, type SheetColumn, type TotalLine } from '@/components/print/StoreSheet'
import { DocTable, SizePairs, type DocRow, type SizePair } from '@/components/print/doc'
import { Code128 } from '@/components/packages/Code128'

/*
 * The packing list (barcodes Phase 4, 24 Dec 2026): carton by carton, what is
 * inside — style, item, colour and size × pieces — then the loose pieces, and
 * the totals. Printed alone (Print packing list), and as the packing list
 * section of the delivery challan. A draft for an order before dispatch has no
 * number; the one issued at dispatch has its own (PL-2627-0001), as it was then.
 */

type Row = { style: string; itemCode: string; color: string | null; size: string; qty: number; grade?: string }

/** What GET /fg-cartons/packing-lists/:id and /fg-cartons/packing-list?soId= return as `list`, and the challan print as `packingList`. */
export interface PackingListPrint {
  id: string | null
  number: string | null
  status: 'DRAFT' | 'ISSUED' | 'CANCELLED'
  order: { soNumber: string | null; moNumber?: string | null; poRef: string | null; customer: string | null } | null
  challan: { dcNumber: string; dcDate: string } | null
  cartons: Array<{ n: number; of: number; code: string; grade: string; grossKg: number | null; netKg: number | null; rows: Row[]; pieces: number }>
  loose: Array<Row & { grade: string }>
  totals: { cartons: number; pieces: number; grossKg: number | null; netKg: number | null; bySize: Row[] }
  invoiceNumbers: string[]
  cancelReason: string | null
}

export interface PackingListPayload {
  company: Record<string, string | null>
  template: { title: string; footerNote: string | null }
  list: PackingListPrint
}

const kg = (v: number | null) => (v == null ? null : `${v.toLocaleString('en-IN', { maximumFractionDigits: 2 })} kg`)

/** Rows of one style and item together, with its sizes and their pieces. */
function byItem(rows: Array<Row & { grade?: string }>) {
  const items = new Map<string, { label: string; color: string | null; sizes: SizePair[]; pcs: number }>()
  for (const r of rows) {
    const k = `${r.style}|${r.itemCode}|${r.grade ?? 'A'}`
    const it = items.get(k) ?? { label: `${r.style ? `${r.style} · ` : ''}${r.itemCode}${r.grade === 'B' ? ' (B)' : ''}`, color: r.color, sizes: [], pcs: 0 }
    it.sizes.push({ code: r.size || '—', qty: r.qty })
    it.pcs += r.qty
    items.set(k, it)
  }
  return [...items.values()]
}

const COLUMNS: SheetColumn[] = [
  { key: 'carton', head: 'Carton', width: '19%' },
  { key: 'item', head: 'Style · Item', width: '31%' },
  { key: 'color', head: 'Colour', width: '12%' },
  { key: 'sizes', head: 'Size · Pcs', width: '30%' },
  { key: 'pcs', head: 'Pcs', width: '8%', align: 'right' },
]

/** Carton by carton, then the loose pieces: the carton's cell run down beside what is in it. */
function packingRows(list: PackingListPrint): DocRow[] {
  const group = (key: string, head: React.ReactNode, rows: Array<Row & { grade?: string }>) =>
    byItem(rows).map((it, i, all) => ({
      key: `${key}-${i}`,
      ...(i === 0 ? { spans: { carton: all.length } } : { covered: ['carton'] }),
      cells: { carton: head, item: it.label, color: it.color ?? '—', sizes: <SizePairs pairs={it.sizes} />, pcs: <span style={NUM}>{qty(it.pcs)}</span> },
    }))
  return [
    ...list.cartons.flatMap((c) =>
      group(
        c.code,
        <>
          <strong>
            Carton {c.n} of {c.of}
          </strong>
          <div style={CODE}>{c.code}</div>
          <div>
            Grade {c.grade} · {c.pieces} pcs
          </div>
          {(c.grossKg != null || c.netKg != null) && (
            <div>
              {c.grossKg != null && `Gross ${kg(c.grossKg)}`}
              {c.grossKg != null && c.netKg != null && ', '}
              {c.netKg != null && `net ${kg(c.netKg)}`}
            </div>
          )}
        </>,
        c.rows,
      ),
    ),
    ...(list.loose.length ? group('loose', <strong>Loose pieces</strong>, list.loose) : []),
  ]
}

/** The carton table alone, as the delivery challan prints it. */
export function PackingListTable({ list, fontSize = 9 }: { list: PackingListPrint; fontSize?: number }) {
  return <DocTable columns={COLUMNS} rows={packingRows(list)} fontSize={fontSize} style={{ marginTop: '3px' }} />
}

/** "2 cartons, 1 loose piece": how much is on the list, in words. */
export function packingListSize(list: PackingListPrint) {
  const loose = list.loose.reduce((t, l) => t + l.qty, 0)
  return `${list.cartons.length} carton${list.cartons.length === 1 ? '' : 's'}${loose ? `, ${loose} loose piece${loose === 1 ? '' : 's'}` : ''}`
}

export function PackingListDocument({ data, printedAt }: { data: PackingListPayload; printedAt?: string }) {
  const { company, template, list } = data
  const order = list.order
  const banner =
    list.status === 'CANCELLED'
      ? `CANCELLED with challan ${list.challan?.dcNumber ?? ''}${list.cancelReason ? ` — ${list.cancelReason}` : ''}. These goods did not travel on it.`
      : list.status === 'DRAFT'
        ? 'DRAFT — not yet dispatched. The number is given when the challan is dispatched.'
        : null
  const totalRows: DocRow[] = byItem(list.totals.bySize).map((it, i) => ({
    key: `t-${i}`,
    cells: { item: it.label, color: it.color ?? '—', sizes: <SizePairs pairs={it.sizes} />, pcs: <span style={NUM}>{qty(it.pcs)}</span> },
  }))
  const totals: TotalLine[] = [
    { label: 'Cartons', value: String(list.totals.cartons) },
    ...(list.totals.grossKg != null ? [{ label: 'Gross weight', value: kg(list.totals.grossKg)! }] : []),
    ...(list.totals.netKg != null ? [{ label: 'Net weight', value: kg(list.totals.netKg)! }] : []),
  ]

  return (
    <StoreSheet
      company={company}
      title={template.title || 'PACKING LIST'}
      number={list.number ?? 'DRAFT'}
      dateLabel="Challan date"
      date={list.challan ? (longDate(list.challan.dcDate) ?? '') : ''}
      backHref="/inventory/cartons?tab=dispatch"
      backLabel="Cartons"
      banner={banner}
      party={{
        heading: 'Buyer',
        name: order?.customer ?? '—',
        meta: [
          ['Packing list', list.number ?? 'Draft', true],
          !!order?.soNumber && ['Our order', order.soNumber, true],
          !!order?.moNumber && ['MO', order.moNumber, true],
          !!order?.poRef && ['Your PO', order.poRef],
          !!list.challan && ['Challan No', list.challan.dcNumber, true],
          !!list.challan && ['Challan date', shortDate(list.challan.dcDate), true],
          list.invoiceNumbers.length > 0 && ['Invoice No', list.invoiceNumbers.join(', '), true],
        ],
      }}
      bands={[
        !!list.number && {
          label: 'Packing list',
          body: (
            <div style={{ height: '11mm', width: '70mm' }}>
              <Code128 text={list.number} />
            </div>
          ),
        },
      ]}
      columns={COLUMNS}
      rows={packingRows(list)}
      after={
        <>
          <Eyebrow style={{ marginTop: '9px' }}>Totals by style, colour and size</Eyebrow>
          <DocTable columns={COLUMNS.filter((c) => c.key !== 'carton')} rows={totalRows} fontSize={9} style={{ marginTop: '3px' }} />
          <WordsAndTotals totals={<TotalsBox rows={totals} totalLabel="Pieces" total={qty(list.totals.pieces)} />} />
        </>
      }
      signatures={[
        { role: `For ${company.name ?? ''}`, who: null },
        { role: 'Checked by', who: null },
      ]}
      footerNote={`${template.footerNote ?? 'Packing list. Travels with the delivery challan.'}${printedAt ? ` · Printed ${printedAt}` : ''}`}
    />
  )
}
