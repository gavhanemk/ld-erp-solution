'use client'

import type { ReactNode } from 'react'
import {
  StoreSheet,
  Dash,
  Note,
  PartyLine,
  TotalsBox,
  WordsAndTotals,
  qty,
  money,
  longDate,
  shortDate,
  CODE,
  type SheetColumn,
  type TotalLine,
} from '@/components/print/StoreSheet'
import { Box, DocTable, SizePairs, SubLine } from '@/components/print/doc'
import { moCustomer } from '@/components/production/moCustomer'
import { QrCode } from '@/components/packages/QrCode'
import { stickerLink } from '@/lib/stickerLink'

interface Line {
  id: string
  dispatchedQty: number
  receivedQty: number
  shortQty: number
  settledQty: number
  excessQty: number
  /** The sizes its pieces were as they left (a bundle can hold two since a size change at stitching). */
  sizesNow?: Array<{ code: string; qty: number }>
  bundle: {
    id: string
    code: string
    bundleNo: number
    size: { code: string; sequence: number } | null
    moLine: { color: string; style: { code: string; name: string } }
    plyFrom?: number | null
    plyTo?: number | null
    cuttingOrder?: { lotNo: string | null } | null
  }
}
export interface ProcessTransferPrint {
  /** The own brand the order is made under, carried from start to end. */
  brand?: { name: string; type: string } | null
  company: Record<string, string | null>
  /** This system's sticker link address: the card's QR opens it in the ERP (Step 2, 24 Dec 2026). */
  linkAddress?: string | null
  /** The trims that went with it to the contractor (Step 3). */
  trims?: Array<{ code: string; name: string; unit: string | null; issued: number; hsn?: string | null; rate?: number | null; value?: number | null }>
  template: { title: string; footerNote: string | null; declaration: string | null }
  goods: Array<{ style: string; color: string; item: string | null; hsnCode: string | null; rate: number }>
  /** A rework challan: the first challan its pieces went to the unit on, which its GST year runs from. */
  gstFrom?: { challan: string; date: string } | null
  transfer: {
    transferNumber: string
    status: string
    isRework: boolean
    dispatchDate: string
    issuedBy: string | null
    receivedBy: string | null
    receivedAt: string | null
    vehicleNo: string | null
    transporter?: string | null
    lrNumber?: string | null
    lrDate?: string | null
    eWayBillNo?: string | null
    eWayBillDate?: string | null
    eWayRequired?: boolean | null
    eWayReason?: string | null
    expectedBackOn?: string | null
    /** Only some parts of each piece went (Step 2). */
    partsSent?: string | null
    notes: string | null
    cancelReason: string | null
    mo: { moNumber: string; so: { soNumber: string; customerPORef: string | null; customer: { name: string } } | null }
    fromStep: { name: string; department: { name: string } }
    toStep: { name: string; department: { name: string } }
    vendor: { name: string; gstin: string | null; address: string | null; city: string | null; state: string | null; stateCode: string | null } | null
    jobWorkOrder: { orderNumber: string; rate: string | number; rateBasis?: string; stitchesPerPiece?: number | null } | null
    jobCard: { jobCardNumber: string; orderNo: string | null; projectId: string | null; designNo: string | null; fabricQuality: string | null; lotNo: string | null } | null
    createdBy: { name: string }
    lines: Line[]
  }
}

/** `mixed`: a bundle holds more than one size, so the sizes need room for their pieces. */
const cardCols = (mixed: boolean): SheetColumn[] => [
  { key: 'sn', head: 'S.N', width: '6%', align: 'center' },
  { key: 'bundle', head: 'Bundle', width: mixed ? '17%' : '24%' },
  { key: 'line', head: 'Style · colour', width: mixed ? '20%' : '26%' },
  { key: 'size', head: 'Size', width: mixed ? '21%' : '8%', align: 'center' },
  { key: 'sent', head: 'Sent', width: '10%', align: 'right' },
  { key: 'got', head: 'Received', width: '12%', align: 'right' },
  { key: 'diff', head: 'Short / over', width: '14%', align: 'right' },
]
const CHALLAN_COLS: SheetColumn[] = [
  { key: 'sn', head: 'S.N', width: '5%', align: 'center' },
  { key: 'desc', head: 'Description of goods', width: '34%' },
  { key: 'hsn', head: 'HSN', width: '9%', align: 'center' },
  { key: 'sizes', head: 'Sizes', width: '22%' },
  { key: 'qty', head: 'Pieces', width: '9%', align: 'right' },
  { key: 'rate', head: 'Rate', width: '9%', align: 'right' },
  { key: 'value', head: 'Value (₹)', width: '12%', align: 'right' },
]
/** The copies a challan to a unit is printed in: the print page's picker. */
export const PROCESS_TRANSFER_COPIES = ['Original for job worker', 'Duplicate for transporter', 'Triplicate for us']
const yearOn = (d: string) => {
  const x = new Date(d)
  x.setFullYear(x.getFullYear() + 1)
  return x
}

/** "Stitching (Kaj Button)": a step, and its department when that says more. */
const stepName = (s: { name: string; department: { name: string } }) =>
  s.department.name && s.department.name !== s.name ? `${s.name} (${s.department.name})` : s.name

/** A line's pieces by the size they are now ("M - 3 | L - 7"), else the size it was cut in. */
const sizesOf = (l: Line) => (l.sizesNow?.length ? l.sizesNow : l.bundle.size ? [{ code: l.bundle.size.code, qty: l.dispatchedQty }] : [])
const sizeWords = (l: Line) => {
  const s = sizesOf(l)
  if (!s.length) return '—'
  return s.length === 1 ? s[0].code : <SizePairs pairs={s} />
}

const ANNEX_COLS: SheetColumn[] = [
  { key: 'sn', head: 'S.N', width: '6%', align: 'center' },
  { key: 'bundle', head: 'Bundle', width: '24%' },
  { key: 'size', head: 'Size', width: '14%', align: 'center' },
  { key: 'color', head: 'Colour', width: '18%' },
  { key: 'lot', head: 'Lot / shade', width: '14%' },
  { key: 'ply', head: 'Plies', width: '12%', align: 'center' },
  { key: 'qty', head: 'Pieces', width: '12%', align: 'right' },
]

/**
 * The transfer card that travels with the bundles from one department to the
 * next — sent, counted in, and signed by both. To an outside unit it is the
 * job-work delivery challan instead (rule 55): both parties, the goods with
 * HSN, pieces and value, and why no tax is charged.
 *
 * Both are laid out like the purchase order (27 Nov 2026): whoever receives the
 * bundles — the next process, or the job worker — in the "To," block with the
 * card's facts beside it, the process they leave in a band.
 */
export function ProcessTransferDocument({
  data,
  copy = PROCESS_TRANSFER_COPIES[0],
  options,
}: {
  data: ProcessTransferPrint
  /** Which copy the challan is: the print page's picker; the first when not given. */
  copy?: string
  /** Above the sheet on the print page (the copy picker); a preview has none. */
  options?: ReactNode
}) {
  const { company, template, transfer: t, goods } = data
  const mo = t.mo
  const lines = [...t.lines].sort((a, b) => a.bundle.bundleNo - b.bundle.bundleNo)
  const sent = lines.reduce((s, l) => s + l.dispatchedQty, 0)
  const banner = t.status === 'CANCELLED' ? `CANCELLED${t.cancelReason ? ` — ${t.cancelReason}` : ''}. The bundles did not go on this card.` : null
  const order = mo.so ? `${mo.so.soNumber}${mo.so.customerPORef ? ` · PO ${mo.so.customerPORef}` : ''}` : null
  // Its QR opens it in the ERP (Step 2, 24 Dec 2026): staff scan it on a phone to count it in or acknowledge it.
  const qrBand = {
    label: 'Scan this card',
    body: (
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
        <div style={{ width: '60px', height: '60px', flex: 'none' }}>
          {/* doc-qr: drawn as filled squares (an outlined QR will not scan). */}
          <QrCode text={stickerLink(data.linkAddress, t.transferNumber)} className="doc-qr" />
        </div>
        <div>{t.vendor ? 'At handover, staff scan this to record what the unit counted and who signed.' : 'Scan to open this card in the ERP and count the bundles in.'}</div>
      </div>
    ),
  }

  if (t.vendor) {
    // One row per style and colour, its sizes and pieces, at what it is carried at.
    const groups = new Map<string, { style: string; color: string; name: string; pieces: number; sizes: Map<string, number> }>()
    for (const l of lines) {
      const key = `${l.bundle.moLine.style.code}|${l.bundle.moLine.color}`
      const g = groups.get(key) ?? { style: l.bundle.moLine.style.code, color: l.bundle.moLine.color, name: l.bundle.moLine.style.name, pieces: 0, sizes: new Map() }
      g.pieces += l.dispatchedQty
      for (const z of sizesOf(l)) g.sizes.set(z.code, (g.sizes.get(z.code) ?? 0) + z.qty)
      groups.set(key, g)
    }
    const rows = [...groups.values()].map((g, i) => {
      const good = goods.find((x) => x.style === g.style && x.color === g.color)
      const value = g.pieces * (good?.rate ?? 0)
      return {
        key: `${g.style}|${g.color}`,
        value,
        cells: {
          sn: i + 1,
          desc: (
            <>
              <div style={{ fontWeight: 600 }}>{good?.item ?? g.name}</div>
              <SubLine>
                {g.style} · {g.color} ·{' '}
                {t.isRework ? `pieces back to put right (${t.toStep.name.toLowerCase()})` : `pieces from ${t.fromStep.name.toLowerCase()}, for ${t.toStep.name.toLowerCase()}`}
              </SubLine>
            </>
          ),
          hsn: good?.hsnCode ?? '—',
          sizes: g.sizes.size ? <SizePairs pairs={[...g.sizes.entries()].map(([code, n]) => ({ code, qty: n }))} /> : '—',
          qty: <strong>{qty(g.pieces)}</strong>,
          rate: good?.rate ? money(good.rate) : '—',
          value: value ? money(value) : '—',
        },
      }
    })
    // The trims that went with the pieces (24 Dec 2026): inputs on the same challan, at the rate they left the store at.
    const trimRows = (data.trims ?? []).map((x, i) => ({
      key: `trim-${x.code}-${i}`,
      value: x.value ?? 0,
      cells: {
        sn: rows.length + i + 1,
        desc: (
          <>
            <div style={{ fontWeight: 600 }}>{x.name}</div>
            <SubLine>
              {x.code} · trims with the pieces, for {t.toStep.name.toLowerCase()}
            </SubLine>
          </>
        ),
        hsn: x.hsn ?? '—',
        sizes: '—',
        qty: (
          <strong>
            {qty(x.issued)} {x.unit ?? ''}
          </strong>
        ),
        rate: x.rate ? money(x.rate) : '—',
        value: x.value ? money(x.value) : '—',
      },
    }))
    rows.push(...trimRows)
    const total = rows.reduce((s, r) => s + r.value, 0)
    const v = t.vendor
    const totals: TotalLine[] = [
      { label: 'Bundles', value: lines.length },
      { label: 'Pieces', value: qty(sent) },
    ]
    const stitches = t.jobWorkOrder?.rateBasis === 'PER_1000_STITCHES' && t.jobWorkOrder.stitchesPerPiece ? t.jobWorkOrder.stitchesPerPiece : null
    // A rework challan's year runs from the first challan its pieces went out on, not from itself.
    const returnBy = yearOn(data.gstFrom?.date ?? t.dispatchDate)
    const eWay = t.eWayBillNo
      ? `${t.eWayBillNo}${t.eWayBillDate ? ` · ${shortDate(t.eWayBillDate)}` : ''}`
      : t.eWayRequired
        ? 'Needed — not given yet'
        : t.eWayRequired === false
          ? 'Not needed'
          : null
    const annex = lines.map((l, i) => ({
      key: l.id,
      cells: {
        sn: i + 1,
        bundle: <span style={CODE}>{l.bundle.code}</span>,
        size: sizeWords(l),
        color: l.bundle.moLine.color,
        lot: l.bundle.cuttingOrder?.lotNo || '—',
        ply: l.bundle.plyFrom != null && l.bundle.plyTo != null ? `${l.bundle.plyFrom}–${l.bundle.plyTo}` : '—',
        qty: qty(l.dispatchedQty),
      },
    }))
    return (
      <StoreSheet
        company={company}
        title={template.title}
        number={t.transferNumber}
        copyLabel={copy}
        dateLabel="Challan date"
        date={longDate(t.dispatchDate) ?? ''}
        backHref="/production/orders"
        backLabel="Production"
        banner={banner}
        options={options}
        party={{
          heading: 'To, the job worker (consignee)',
          name: v.name,
          lines: (
            <>
              <PartyLine label="Address-" value={[v.address, v.city, v.state].filter(Boolean).join(', ') || null} />
              <PartyLine label="GST No" value={v.gstin ?? 'Unregistered'} mono={Boolean(v.gstin)} />
              <PartyLine label="State" value={v.state ? `${v.state}${v.stateCode ? ` (${v.stateCode})` : ''}` : null} />
            </>
          ),
          meta: [
            ['Challan No', t.transferNumber, true],
            ['Challan Date', shortDate(t.dispatchDate), true],
            ['Process', `${t.toStep.name}${t.isRework ? ' — to put right' : ''}`],
            ['Job order', t.jobWorkOrder?.orderNumber ?? null, true],
            ['Stitches', stitches ? `${stitches.toLocaleString('en-IN')} a piece · per 1,000 stitches` : null],
            ['Due date', t.expectedBackOn ? shortDate(t.expectedBackOn) : null, true],
            ['Parts sent', t.partsSent ?? null],
            ['Mfg. order', t.jobCard ? `${mo.moNumber} · ${t.jobCard.jobCardNumber}` : mo.moNumber, true],
            ['Order', order],
            ['Brand', data.brand?.name ?? null],
            ['Print / design', t.jobCard?.designNo ?? null, true],
          ],
        }}
        bands={[
          qrBand,
          {
            icon: 'truck',
            label: 'From process',
            body: (
              <>
                <div style={{ fontSize: '11px', fontWeight: 800, textTransform: 'uppercase' }}>{stepName(t.fromStep)}</div>
                <div style={{ marginTop: '1px' }}>
                  <strong>Vehicle No</strong> <span style={CODE}>{t.vehicleNo || '—'}</span>
                  {t.transporter && (
                    <span style={{ marginLeft: '14px' }}>
                      <strong>Transporter</strong> {t.transporter}
                    </span>
                  )}
                  {t.lrNumber && (
                    <span style={{ marginLeft: '14px' }}>
                      <strong>LR</strong> <span style={CODE}>{t.lrNumber}</span>
                      {t.lrDate ? ` · ${shortDate(t.lrDate)}` : ''}
                    </span>
                  )}
                  <span style={{ marginLeft: '14px' }}>
                    <strong>Sent by</strong> {t.issuedBy ?? t.createdBy.name}
                  </span>
                </div>
                {eWay && (
                  <div style={{ marginTop: '1px' }}>
                    <strong>E-way bill</strong> <span style={CODE}>{eWay}</span>
                  </div>
                )}
              </>
            ),
          },
        ]}
        columns={CHALLAN_COLS}
        rows={rows}
        after={
          <>
            <WordsAndTotals
              words={null}
              left={<Note title="Note">{t.notes || <Dash />}</Note>}
              totals={<TotalsBox rows={totals} totalLabel="Value of goods" total={`₹ ${money(total)}`} />}
            />
            <Box title="Annexure: bundles on this challan" style={{ marginTop: '7px' }}>
              <DocTable columns={ANNEX_COLS} rows={annex} fontSize={8.5} style={{ marginTop: 0 }} />
            </Box>
            <Box title="Declaration" style={{ marginTop: '7px' }}>
              {template.declaration ??
                `Goods sent for job work (${t.toStep.name.toLowerCase()}) under section 143 of the CGST Act, 2017, and rule 55 of the CGST Rules, 2017. This is not a supply and no GST is charged. The goods remain the property of ${company.name} and are to be returned, processed, by ${longDate(returnBy)} — one year from ${data.gstFrom ? `${data.gstFrom.challan}, the first challan these pieces went out on` : 'this challan'}.`}
            </Box>
          </>
        }
        signatures={[
          { role: `For ${company.name}`, who: t.issuedBy ?? t.createdBy.name },
          { role: 'Transporter', who: null },
          { role: 'Received by job worker', who: null },
        ]}
        footerNote={template.footerNote ?? 'Delivery challan for job work. Not a tax invoice.'}
      />
    )
  }

  const rows = lines.map((l, i) => {
    const counted = l.receivedQty > 0 || l.shortQty > 0
    return {
      key: l.id,
      cells: {
        sn: i + 1,
        bundle: <span style={CODE}>{l.bundle.code}</span>,
        line: (
          <span>
            {l.bundle.moLine.style.code} · {l.bundle.moLine.color}
          </span>
        ),
        size: sizeWords(l),
        sent: <strong>{qty(l.dispatchedQty)}</strong>,
        got: l.receivedQty ? qty(l.receivedQty) : '',
        diff: l.shortQty ? `${l.shortQty} short` : l.excessQty ? `${l.excessQty} over` : counted ? '—' : '',
      },
    }
  })
  // What was counted in at the other end, once anything has been.
  const counted = lines.some((l) => l.receivedQty > 0 || l.shortQty > 0)
  const received = lines.reduce((s, l) => s + l.receivedQty, 0)
  const short = lines.reduce((s, l) => s + l.shortQty, 0)
  const over = lines.reduce((s, l) => s + l.excessQty, 0)
  const totals: TotalLine[] = [
    { label: 'Bundles', value: lines.length },
    ...(counted
      ? [
          { label: 'Received', value: qty(received) },
          ...(short ? [{ label: 'Short', value: qty(short) }] : []),
          ...(over ? [{ label: 'Over', value: qty(over) }] : []),
        ]
      : []),
  ]
  return (
    <StoreSheet
      company={company}
      title={template.title}
      number={t.transferNumber}
      dateLabel="Sent on"
      date={longDate(t.dispatchDate) ?? ''}
      backHref="/production/orders"
      backLabel="Production"
      banner={banner}
      party={{
        name: t.toStep.name,
        code: t.toStep.department.name !== t.toStep.name ? t.toStep.department.name : null,
        // A process has no address: under it, who counts the bundles in, and
        // whose order and which fabric they are.
        lines: (
          <>
            <PartyLine label="Received by" value={t.receivedBy} />
            <PartyLine label="Counted on" value={shortDate(t.receivedAt)} />
            <PartyLine
              label="Customer"
              value={mo.so ? `${mo.so.customer.name}${mo.so.customerPORef ? ` · PO ${mo.so.customerPORef}` : ''}` : moCustomer(mo)}
            />
            <PartyLine
              label="Fabric · lot"
              value={t.jobCard ? [t.jobCard.fabricQuality, t.jobCard.lotNo].filter(Boolean).join(' · ') || null : null}
            />
          </>
        ),
        meta: [
          ['Card No', t.transferNumber, true],
          ['Sent on', shortDate(t.dispatchDate), true],
          ['Work card', t.jobCard ? `${t.jobCard.jobCardNumber} · ${mo.moNumber}` : mo.moNumber, true],
          ['Ref no.', t.jobCard ? [t.jobCard.orderNo, t.jobCard.projectId, t.jobCard.designNo].filter(Boolean).join('/') || null : null, true],
          ['Due date', t.expectedBackOn ? shortDate(t.expectedBackOn) : null, true],
          ['Parts sent', t.partsSent ?? null],
        ],
      }}
      bands={[
        qrBand,
        {
          label: 'From process',
          body: (
            <>
              <div style={{ fontSize: '11px', fontWeight: 800, textTransform: 'uppercase' }}>{stepName(t.fromStep)}</div>
              <div style={{ marginTop: '1px' }}>
                <strong>Issued by</strong> {t.issuedBy || '—'}
              </div>
            </>
          ),
        },
      ]}
      columns={cardCols(lines.some((l) => sizesOf(l).length > 1))}
      rows={rows}
      after={
        <>
          {(data.trims ?? []).length > 0 && (
            <Box title="Trims with this card" style={{ marginBottom: '7px' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '9px' }}>
                <thead>
                  <tr>
                    <th style={{ textAlign: 'left', padding: '2px 4px', borderBottom: '1px solid #000' }}>Item</th>
                    <th style={{ textAlign: 'left', padding: '2px 4px', borderBottom: '1px solid #000' }}>Code</th>
                    <th style={{ textAlign: 'right', padding: '2px 4px', borderBottom: '1px solid #000' }}>Given</th>
                  </tr>
                </thead>
                <tbody>
                  {(data.trims ?? []).map((x) => (
                    <tr key={x.code}>
                      <td style={{ padding: '2px 4px' }}>{x.name}</td>
                      <td style={{ padding: '2px 4px' }}>{x.code}</td>
                      <td style={{ padding: '2px 4px', textAlign: 'right' }}>
                        {qty(x.issued)} {x.unit ?? ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Box>
          )}
          <WordsAndTotals
            words={null}
            left={<Note title="Note">{t.notes || <Dash />}</Note>}
            totals={<TotalsBox rows={totals} totalLabel="Pieces sent" total={qty(sent)} />}
          />
        </>
      }
      signatures={[
        { role: `Issued by — ${t.fromStep.department.name}`, who: t.issuedBy },
        { role: `Received by — ${t.toStep.department.name}`, who: t.receivedBy },
        { role: 'Supervisor', who: null },
      ]}
      footerNote={template.footerNote ?? 'Count the bundles in against this card on the receiving sheet. A difference is recorded, not corrected.'}
    />
  )
}
