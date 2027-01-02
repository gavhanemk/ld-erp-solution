'use client'

import { StoreSheet, Dash, Note, PartyLine, Terms, TotalsBox, WordsAndTotals, longDate, shortDate, CODE, type SheetColumn, type TotalLine } from '@/components/print/StoreSheet'
import { SubLine } from '@/components/print/doc'
import { BASIS_WORDS, itemLabel, qty, type JobWorkOrder } from '@/components/inventory/jobWorkOrders/orderTypes'

/**
 * What GET /inventory/job-work/orders/:id/print returns — and POST
 * /inventory/job-work/orders/:id/preview, the form's save run and rolled back,
 * for the preview before it saves (16 Dec 2026).
 */
export interface JobWorkOrderPrint {
  company: Record<string, string | null>
  template: { title: string; termsText: string | null; footerNote: string | null }
  order: JobWorkOrder
  jobWorker: {
    name: string
    code: string
    gstin: string | null
    phone: string | null
    address: string | null
    city: string | null
    state: string | null
    stateCode: string | null
    pincode: string | null
  }
}

/** A figure per unit — metres and pieces are never added together: "20 mtr · 12 pcs". */
function perUnit<T>(lines: T[], unitOf: (l: T) => string, figure: (l: T) => number): string {
  const sums = new Map<string, number>()
  for (const l of lines) sums.set(unitOf(l), (sums.get(unitOf(l)) ?? 0) + figure(l))
  return [...sums.entries()].map(([unit, n]) => `${qty(n)} ${unit}`.trim()).join(' · ') || '0'
}

/**
 * The job work order as the job worker gets it (docs/15): what they are asked
 * to do, to what, at what rate and by when. Nothing moves on this paper — the
 * goods travel on the job work challan — so it carries no values, only the
 * agreement. Laid out like the store's other papers: the job worker in the
 * "To," block with the order's facts beside it, then the lines.
 *
 * Drawn by the print page and by the order form's preview before it saves
 * (16 Dec 2026), so the preview is the printout.
 */
export function JobWorkOrderDocument({ data }: { data: JobWorkOrderPrint }) {
  const { company, template, order: o, jobWorker: jw } = data
  const converts = o.mode === 'CONVERTS'
  // An MO's complete outsource: the whole garment, not one step.
  const whole = o.moScope === 'COMPLETE'

  const banner =
    o.status === 'CANCELLED'
      ? `CANCELLED${o.cancelledAt ? ` on ${longDate(o.cancelledAt)}` : ''}${o.cancelReason ? ` — ${o.cancelReason}` : ''}. Nothing is to be sent or done on it.`
      : o.status === 'DRAFT'
        ? 'DRAFT — NOT YET RELEASED. Do not start work on this order.'
        : null

  const columns: SheetColumn[] = converts
    ? [
        { key: 'sn', head: 'S.N', width: '5%', align: 'center' },
        { key: 'code', head: 'Item Code', width: '13%' },
        { key: 'desc', head: 'Item', width: '27%' },
        { key: 'uom', head: 'UOM', width: '6%', align: 'center' },
        { key: 'planned', head: 'Qty', width: '10%', align: 'right' },
        { key: 'back', head: 'Comes back as', width: '21%' },
        { key: 'yield', head: 'Per unit', width: '8%', align: 'right' },
        { key: 'expected', head: 'Expected', width: '10%', align: 'right' },
      ]
    : [
        { key: 'sn', head: 'S.N', width: '5%', align: 'center' },
        { key: 'code', head: 'Item Code', width: '15%' },
        { key: 'desc', head: 'Item', width: '44%' },
        { key: 'uom', head: 'UOM', width: '8%', align: 'center' },
        { key: 'planned', head: 'Qty', width: '14%', align: 'right' },
        { key: 'expected', head: 'Comes back', width: '14%', align: 'right' },
      ]

  const rows = o.lines.map((l, i) => ({
    key: l.id,
    cells: {
      sn: i + 1,
      code: <span style={CODE}>{l.inputItem.code}</span>,
      desc: (
        <>
          <div style={{ fontWeight: 600 }}>{itemLabel(l.inputItem)}</div>
          {l.inputSize && <SubLine>Size {l.inputSize.code}</SubLine>}
          {l.ownership === 'CUSTOMER_OWNED' && <SubLine style={{ fontWeight: 700 }}>{l.ownerCustomer?.name ?? 'Customer'}&apos;s material — not ours</SubLine>}
          {l.notes && <SubLine>{l.notes}</SubLine>}
        </>
      ),
      uom: l.inputItem.uom?.symbol ?? '',
      planned: <strong>{qty(l.plannedQty)}</strong>,
      back: (
        <>
          <div>{itemLabel(l.outputItem)}</div>
          {l.outputSize && <SubLine>Size {l.outputSize.code}</SubLine>}
        </>
      ),
      yield: qty(l.yieldPerInput),
      expected: `${qty(l.expectedOutputQty)} ${l.outputItem.uom?.symbol ?? ''}`.trim(),
    },
  }))

  const rate = o.rate == null ? 'As agreed' : `₹${o.rate.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${BASIS_WORDS[o.rateBasis]}`
  const totals: TotalLine[] = [
    { label: 'Lines', value: o.lines.length },
    { label: 'Comes back', value: perUnit(o.lines, (l) => l.outputItem.uom?.symbol ?? '', (l) => l.expectedOutputQty) },
  ]

  // The order's own conditions, in the mill's words, when Settings → Documents has none saved.
  const terms =
    template.termsText ??
    [
      'Quote this order number on your challan and your bill.',
      `Process loss allowed: ${qty(o.lossNormPct)}% of what is sent.`,
      o.inspectionRequired ? 'What comes back is inspected before your bill is passed.' : null,
      o.expectedBy ? `Send the work back by ${longDate(o.expectedBy)}.` : null,
      'The goods sent stay the property of their owner named above while they are with you.',
    ]
      .filter(Boolean)
      .join('\n')

  return (
    <StoreSheet
      company={company}
      title={template.title}
      number={o.orderNumber}
      dateLabel="Order date"
      date={longDate(o.releasedAt ?? o.createdAt) ?? ''}
      backHref={`/inventory/job-work/orders/${o.id}`}
      backLabel="The order"
      banner={banner}
      party={{
        heading: 'To,',
        name: jw.name,
        code: jw.code,
        lines: (
          <>
            <PartyLine label="Address-" value={[jw.address, jw.city, jw.state, jw.pincode].filter(Boolean).join(', ') || null} />
            <PartyLine label="GST No" value={jw.gstin} mono />
            <PartyLine label="Contact No" value={jw.phone} />
          </>
        ),
        meta: [
          ['Order No', o.orderNumber, true],
          ['Order Date', shortDate(o.releasedAt ?? o.createdAt), true],
          // A complete outsource says so, as its page does (owner, 2 Jan 2027), not its main step.
          ['Process', whole ? 'Complete outsource' : (o.process?.name ?? null)],
          ['Due back', shortDate(o.expectedBy), true],
          ['Against MO', o.mo?.moNumber ?? null, true],
          ['Against SO', o.so ? `${o.so.soNumber}` : null, true],
        ],
      }}
      bands={[
        {
          label: 'Work to be done',
          body: (
            <div style={{ fontSize: '11px', fontWeight: 800, textTransform: 'uppercase' }}>
              {whole ? (
                'Complete outsource: the whole garment — finished garments come back'
              ) : (
                <>
                  {o.process?.name ?? <Dash />}
                  {converts ? ' — returned as another item, by the yield shown' : ' — the same item comes back, one step on'}
                </>
              )}
            </div>
          ),
        },
      ]}
      columns={columns}
      rows={rows}
      after={
        <>
          <WordsAndTotals
            words={null}
            left={
              <>
                <Note title="Rate">
                  {rate}
                  {o.needsRate && ' — to be agreed before billing'}
                </Note>
                <Note title="Note">{o.notes || <Dash />}</Note>
              </>
            }
            totals={<TotalsBox rows={totals} totalLabel="Goes out" total={perUnit(o.lines, (l) => l.inputItem.uom?.symbol ?? '', (l) => l.plannedQty)} />}
          />
          <Terms text={terms} title="Conditions" />
        </>
      }
      signatures={[
        { role: 'Prepared by', who: o.createdBy.name },
        { role: 'Authorised by', who: o.releasedBy, sub: `For ${company.name ?? ''}`.trim() },
        { role: "Job worker's acceptance", who: null },
      ]}
      footerNote={template.footerNote ?? 'An order for job work. Goods go out on the job work challan, not on this paper.'}
    />
  )
}
