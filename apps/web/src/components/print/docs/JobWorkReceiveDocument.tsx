'use client'

import { PAID_BY } from '@/components/inventory/jobWorkOrders/orderTypes'
import { previewNumbers } from '@ld-erp/shared'
import { StoreSheet, Dash, Note, PartyLine, TotalsBox, WordsAndTotals, qty, money, longDate, shortDate, CODE, NUM, type SheetColumn } from '@/components/print/StoreSheet'

interface Party {
  id: string
  name: string
  gstin: string | null
  phone: string | null
  address: string | null
  city: string | null
  state: string | null
  stateCode: string | null
  pincode: string | null
}

interface Line {
  id: string
  item: { code: string; name: string; hsnCode: string | null; uom: { symbol: string } | null }
  store: string
  received: number
  theirs: number | null
  unworked: number
  processLoss: number
  excessLoss: number
  excessLossValue: number
  damaged: number
  damagedReason: string | null
  damagedPaidBy: 'SUPPLIER' | 'CONTRACTOR' | 'VENDOR' | 'US' | null
  inspectionStatus: 'TO_INSPECT' | 'INSPECTED' | 'NOT_REQUIRED'
  /** Counted in a pack (job work Part 4): 2 box of 20. Absent on older receipts and in the item's own unit. */
  pack?: { symbol: string; factor: number; count: number } | null
  /** Their challan said more than was counted: why (Part 4). */
  shortReason?: string | null
}

/**
 * What GET /inventory/job-work/receipts/receive/:number/print returns — and
 * the receive forms' preview routes, their save run and rolled back, for the
 * preview before it saves (16 Dec 2026).
 */
export interface JobWorkReceivePrint {
  company: Record<string, string | null>
  template: { title: string; footerNote: string | null }
  receive: {
    receiveNumber: string | null
    returnDate: string
    jobWorker: Party
    theirChallanNo: string | null
    theirChallanDate: string | null
    noDocumentReason: string | null
    vehicleNo: string | null
    lrNumber: string | null
    eWayBillNo: string | null
    receivedBy: string | null
    cancelled: boolean
    receipts: Array<{
      id: string
      returnNumber: string
      notes: string | null
      cancelledAt: string | null
      cancelReason: string | null
      challan: { challanNumber: string; challanDate: string; purpose: string; order: { orderNumber: string; operation: { name: string } | null } | null }
      lines: Line[]
    }>
  }
}

const COLS: SheetColumn[] = [
  { key: 'n', head: '#', width: '4%', align: 'center' },
  { key: 'challan', head: 'Our challan', width: '13%' },
  { key: 'receipt', head: 'Receipt', width: '11%' },
  { key: 'item', head: 'Item', width: '20%' },
  { key: 'received', head: 'Received', width: '9%', align: 'right' },
  { key: 'theirs', head: 'Their challan', width: '8%', align: 'right' },
  { key: 'loss', head: 'Process loss', width: '8%', align: 'right' },
  { key: 'damaged', head: 'Damaged there', width: '8%', align: 'right' },
  { key: 'unworked', head: 'Unworked', width: '9%', align: 'right' },
  { key: 'state', head: 'Inspection', width: '10%' },
]

const INSPECTION: Record<Line['inspectionStatus'], string> = { TO_INSPECT: 'To inspect', INSPECTED: 'Inspected', NOT_REQUIRED: 'Not needed' }

/**
 * One Receive back on one sheet (docs/15 Phase 3): what came back from a job
 * worker, receipt by receipt — one for each of our challans it settled — under
 * the receive number they share. Their challan, the vehicle, and for each line
 * what was counted against what their paper said, with the process loss,
 * pieces spoiled there and input back unworked.
 *
 * Drawn by the print page and by the receive forms' preview before they save
 * (16 Dec 2026), so the preview is the printout.
 */
export function JobWorkReceiveDocument({
  data,
  printedAt = '',
}: {
  data: JobWorkReceivePrint
  /** When it was printed, read in the browser by the print page; a preview has none. */
  printedAt?: string
}) {
  const { company, template, receive } = data
  const w = receive.jobWorker
  const workerAddress = [w.address, w.city, w.state, w.pincode].filter(Boolean).join(', ')
  const first = receive.receipts[0]
  const orders = [...new Set(receive.receipts.map((r) => r.challan.order?.orderNumber).filter(Boolean))]

  let n = 0
  const rows = receive.receipts.flatMap((r) =>
    r.lines.map((l) => {
      const uom = l.item.uom?.symbol ?? ''
      const cell = (v: number) => (v > 0 ? `${qty(v)} ${uom}` : <Dash />)
      n += 1
      return {
        key: l.id,
        muted: r.cancelledAt != null,
        cells: {
          n: String(n),
          challan: (
            <>
              <span style={CODE}>{r.challan.challanNumber}</span>
              <div style={{ fontSize: '8.5px' }}>
                {shortDate(r.challan.challanDate)}
                {r.challan.purpose === 'REWORK' ? ' · rework' : ''}
                {r.challan.order ? ` · ${r.challan.order.orderNumber}` : ''}
              </div>
            </>
          ),
          receipt: (
            <>
              <span style={CODE}>{r.returnNumber}</span>
              {r.cancelledAt && <div style={{ fontSize: '8.5px' }}>Cancelled</div>}
            </>
          ),
          item: (
            <>
              <div style={{ fontWeight: 700 }}>{l.item.name}</div>
              <div style={{ fontSize: '8.5px' }}>
                <span style={CODE}>{l.item.code}</span>
                {l.item.hsnCode ? ` · HSN ${l.item.hsnCode}` : ''} · into {l.store}
              </div>
            </>
          ),
          received: (
            <span style={NUM}>
              {l.pack && l.received > 0 ? `${qty(l.pack.count)} ${l.pack.symbol}` : cell(l.received)}
              {l.pack && l.received > 0 && <div style={{ fontSize: '8.5px' }}>= {cell(l.received)}</div>}
            </span>
          ),
          theirs: (
            <span style={NUM}>
              {l.theirs == null ? <Dash /> : `${qty(l.theirs)}`}
              {l.theirs != null && l.shortReason && <div style={{ fontSize: '8.5px' }}>Short · {l.shortReason}</div>}
            </span>
          ),
          loss: (
            <span style={NUM}>
              {cell(l.processLoss)}
              {l.excessLoss > 0 && (
                <div style={{ fontSize: '8.5px' }}>
                  {qty(l.excessLoss)} excess{l.excessLossValue > 0 ? ` · ₹ ${money(l.excessLossValue)}` : ''}
                </div>
              )}
            </span>
          ),
          damaged: (
            <span style={NUM}>
              {cell(l.damaged)}
              {l.damaged > 0 && l.damagedReason && (
                <div style={{ fontSize: '8.5px' }}>
                  {l.damagedReason}
                  {l.damagedPaidBy ? ` · ${PAID_BY[l.damagedPaidBy].toLowerCase()}` : ''}
                </div>
              )}
            </span>
          ),
          unworked: <span style={NUM}>{cell(l.unworked)}</span>,
          state: INSPECTION[l.inspectionStatus],
        },
      }
    }),
  )

  // Received, added up unit by unit: never one total over different units.
  const byUnit = new Map<string, number>()
  for (const r of receive.receipts.filter((x) => !x.cancelledAt)) for (const l of r.lines) byUnit.set(l.item.uom?.symbol ?? '', (byUnit.get(l.item.uom?.symbol ?? '') ?? 0) + l.received)
  const quantities = [...byUnit.entries()].map(([u, v]) => `${qty(v)}${u ? ` ${u}` : ''}`).join(' · ')
  // Excess loss is the job worker's to pay (Phase 4's debit note): its value, said once on the sheet.
  const excessValue = receive.receipts.filter((x) => !x.cancelledAt).flatMap((r) => r.lines).reduce((s, l) => s + l.excessLossValue, 0)

  const cancelled = receive.receipts.filter((r) => r.cancelledAt)
  const banner = receive.cancelled
    ? `CANCELLED${first.cancelledAt ? ` on ${longDate(first.cancelledAt)}` : ''}${first.cancelReason ? ` — ${first.cancelReason}` : ''}. What came in on it went out of the store again.`
    : cancelled.length
      ? `${cancelled.map((r) => r.returnNumber).join(', ')} cancelled.`
      : null
  const theirPaper = receive.theirChallanNo
    ? `${receive.theirChallanNo}${receive.theirChallanDate ? ` · ${shortDate(receive.theirChallanDate)}` : ''}`
    : receive.noDocumentReason
      ? `None — ${receive.noDocumentReason}`
      : null
  const notes = [...new Set(receive.receipts.map((r) => r.notes).filter(Boolean))].join(' · ')

  return (
    <StoreSheet
      company={company}
      title={template.title}
      subtitle="Job Work — Goods Received Back"
      number={receive.receiveNumber ?? first.returnNumber}
      dateLabel="Received on"
      date={longDate(receive.returnDate) ?? ''}
      backHref="/inventory/job-work"
      backLabel="Job work out"
      banner={banner}
      party={{
        heading: 'From, the job worker',
        name: w.name,
        lines: (
          <>
            <PartyLine label="Address-" value={workerAddress || null} />
            <PartyLine label="GST No" value={w.gstin ?? 'Unregistered'} mono={Boolean(w.gstin)} />
            <PartyLine label="Contact No" value={w.phone} mono />
          </>
        ),
        meta: [
          ['Receive No', receive.receiveNumber ?? first.returnNumber, true],
          ['Received on', shortDate(receive.returnDate), true],
          ['Receipts', previewNumbers(receive.receipts.map((r) => r.returnNumber), 'receipts'), true],
          ['Their challan', theirPaper, Boolean(receive.theirChallanNo)],
          ...(orders.length ? ([['Job work order', orders.join(', '), true]] as Array<[string, string, boolean]>) : []),
          ['Vehicle No', receive.vehicleNo, true],
          ['LR No', receive.lrNumber, true],
          ['E-way bill', receive.eWayBillNo, true],
          ['Received by', receive.receivedBy],
        ],
      }}
      columns={COLS}
      rows={rows}
      after={
        <WordsAndTotals
          left={<Note title="Note">{notes || <Dash />}</Note>}
          totals={
            <TotalsBox
              rows={[
                { label: 'Receipts', value: String(receive.receipts.length - cancelled.length) },
                { label: 'Lines', value: String(rows.filter((r) => !r.muted).length) },
                ...(excessValue > 0 ? [{ label: "Excess loss (job worker's)", value: `₹ ${money(excessValue)}` }] : []),
              ]}
              totalLabel="Received"
              total={quantities || <Dash />}
            />
          }
        />
      }
      signatures={[
        { role: 'Delivered by job worker', who: null, sub: 'Name, signature and date' },
        { role: 'Counted by', who: receive.receivedBy, sub: 'Stores' },
        { role: `For ${company.name}`, who: null, sub: 'Authorised signatory' },
      ]}
      footerNote={`${template.footerNote ?? 'Goods received back from job work — one receipt for each of our challans it settles. Not a tax invoice.'}${printedAt ? ` · Printed ${printedAt}` : ''}`}
    />
  )
}
