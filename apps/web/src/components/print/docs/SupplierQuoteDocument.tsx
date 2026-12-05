'use client'

import type { EnquiryRecipient } from '@/components/print/docs/PurchaseEnquiryDocument'
import {
  Banner,
  Box,
  CODE,
  Dash,
  DocTable,
  DocumentSheet,
  LINE,
  NUM,
  Note,
  PartyBlock,
  PartyLine,
  Signatures,
  SubLine,
  TotalsBox,
  WordsAndTotals,
  money,
  pct,
  qty,
  shortDate,
  type DocColumn,
} from '@/components/print/doc'

/**
 * A supplier's quotation, as recorded against our purchase requisition (5 Dec
 * 2026) — his proforma invoice number, date and validity, and what he said
 * against each line: how much he can supply, at what rate, with what GST.
 *
 * Drawn first for the preview the Record PI form shows before it saves; no
 * print page carries it yet. Laid out like the requisition it answers
 * (PurchaseEnquiryDocument) on the same document kit, with the supplier in
 * the party block as the one it comes from.
 *
 * Every figure is the form's own: the amount on a line is what he can supply
 * at his rate, and the total is those added up, before tax — the same sum the
 * form shows under "from his rates, before tax" and the server values a quote
 * by. No GST is added on: the app never prices a quote with tax, so the sheet
 * shows each line's GST % as he quoted it and leaves the tax to the order.
 */

/** One line of the requisition, as he answered it. Quantities are in the pack it was asked in. */
export interface SupplierQuoteLine {
  key: string
  code: string
  name: string
  /** Design No. and Colour, as the Items master has them: '' for none. */
  shade: string
  description: string | null
  hsnCode: string | null
  /** What we asked for. */
  asked: number
  /** What he says he can supply: all of it unless he said less. */
  supplying: number
  unit: string
  /** Empty: he did not price this line. */
  quotedRate: number | null
  gstRate: number | null
  /** What he can supply at his rate, before tax; empty when not priced. */
  amount: number | null
  remark: string | null
}

/** Everything the sheet draws, built by the Record PI form from what is on screen. */
export interface SupplierQuotePrintData {
  company: Record<string, string | null>
  template: { footerNote: string | null; showSignature: boolean; showAmountInWords: boolean } | null
  enquiry: { enquiryNumber: string; enquiryDate: string; requiredDate: string | null; reference: string | null }
  /** Whose quotation it is, with the address the requisition was sent to. */
  supplier: EnquiryRecipient
  pi: {
    number: string
    date: string
    validUntil: string | null
    /** A revised PI: the number of the one it replaces. */
    replaces: string | null
  }
  lines: SupplierQuoteLine[]
  totals: { beforeTax: number; priced: number; lines: number }
  /** The total in words, as every printed document says its total. */
  amountInWords: string | null
  /** The buyer's note about his answer. */
  note: string | null
  recordedBy: { name: string; email: string | null } | null
}

/*
 * As the requisition lists them, by SKU, with what he answered beside each:
 * the quantity he can supply (what was asked under it when he is short), his
 * rate per the unit it was asked in, his GST %, and what that line comes to.
 */
const COLUMNS: DocColumn[] = [
  { key: 'sn', head: 'S.No', weight: 5, align: 'center' },
  { key: 'sku', head: 'SKU', weight: 13 },
  { key: 'item', head: 'Item Description', weight: 33 },
  { key: 'hsn', head: 'HSN', weight: 9 },
  { key: 'qty', head: 'Qty', weight: 12, align: 'right' },
  { key: 'unit', head: 'Unit', weight: 7, align: 'center' },
  { key: 'rate', head: 'Rate', weight: 10, align: 'right' },
  { key: 'gst', head: 'GST %', weight: 7, align: 'right' },
  { key: 'amount', head: 'Amount', weight: 12, align: 'right' },
]

/** "Coimbatore, Tamil Nadu - 641029". */
const placeOf = (p: { city?: string | null; state?: string | null; pincode?: string | null }) =>
  [[p.city, p.state].filter(Boolean).join(', '), p.pincode].filter(Boolean).join(' - ')

export function SupplierQuoteDocument({ data }: { data: SupplierQuotePrintData }) {
  const { enquiry: e, supplier: s, pi } = data
  const co = data.company
  const showSignature = data.template?.showSignature !== false
  const supplierAddress = [s.address, placeOf(s)].filter(Boolean).join(', ')

  const rows = data.lines.map((l, i) => ({
    key: l.key,
    cells: {
      sn: <span style={NUM}>{i + 1}</span>,
      sku: <span style={{ ...CODE, fontSize: '8.5px', letterSpacing: 0 }}>{l.code}</span>,
      item: (
        <>
          <div style={{ fontWeight: 700 }}>{l.name}</div>
          {l.shade && <SubLine>{l.shade}</SubLine>}
          {l.description && <SubLine>{l.description}</SubLine>}
          {l.remark && <SubLine>Note: {l.remark}</SubLine>}
        </>
      ),
      hsn: <span style={NUM}>{l.hsnCode || <Dash />}</span>,
      qty: (
        <>
          <strong style={NUM}>{qty(l.supplying)}</strong>
          {l.supplying < l.asked && <SubLine>of {qty(l.asked)} asked</SubLine>}
        </>
      ),
      unit: l.unit || <Dash />,
      rate: l.quotedRate == null ? <Dash /> : <span style={NUM}>{money(l.quotedRate)}</span>,
      gst: l.gstRate == null ? <Dash /> : <span style={NUM}>{pct(l.gstRate)}</span>,
      amount: l.amount == null ? <Dash /> : <strong style={NUM}>{money(l.amount)}</strong>,
    },
  }))

  return (
    <DocumentSheet
      company={co}
      title="Supplier Quotation"
      number={pi.number}
      hideNumber
      backHref="/purchase/enquiries"
      backLabel="Enquiries"
      copies={1}
      fileName={'Quotation ' + pi.number + ' ' + s.name}
    >
      {pi.replaces && <Banner>Revised PI — replaces {pi.replaces}</Banner>}

      {/* "From," the supplier whose quotation it is, with his PI and our requisition beside it. */}
      <PartyBlock
        heading="From,"
        name={s.name}
        meta={[
          ['PI No', pi.number, true],
          ['PI Date', shortDate(pi.date), true],
          ['Valid until', shortDate(pi.validUntil), true],
          ['Requisition No', e.enquiryNumber, true],
          ['Requisition Date', shortDate(e.enquiryDate), true],
          ['Required by', shortDate(e.requiredDate), true],
          ['Reference', e.reference || null, true],
        ]}
      >
        <PartyLine label="Address-" value={supplierAddress || null} />
        <PartyLine
          label="GST No"
          value={s.gstin ? s.gstin + (s.stateCode ? ' · State code ' + s.stateCode : '') : null}
          mono
        />
        <PartyLine label="Contact No" value={s.phone} mono />
        <PartyLine label="Email" value={s.email} />
      </PartyBlock>

      <DocTable columns={COLUMNS} rows={rows} />

      <WordsAndTotals
        words={data.template?.showAmountInWords !== false ? data.amountInWords : null}
        left={
          <Note title="Rates">
            Before GST, per the unit each line was asked in. The GST % is as he quoted it; a line with no rate is one he
            did not price.
          </Note>
        }
        totals={
          <TotalsBox
            rows={[{ label: 'Lines priced', value: `${data.totals.priced} of ${data.totals.lines}` }]}
            totalLabel="Total before tax"
            total={money(data.totals.beforeTax)}
          />
        }
      />

      {data.note && (
        <Box title="Note about his answer" style={{ marginTop: '7px' }}>
          <div style={{ whiteSpace: 'pre-line' }}>{data.note}</div>
        </Box>
      )}

      {/* Who recorded it, and who signs — kept together at the foot of the
          last page, as on the requisition. */}
      <div className="doc-push" style={{ breakInside: 'avoid' }}>
        <div style={{ width: showSignature ? '100%' : '50%' }}>
          <Signatures
            company={co.name}
            roles={[
              {
                role: 'Recorded by',
                who: data.recordedBy?.name ?? null,
                sub: data.recordedBy?.email ?? null,
              },
              ...(showSignature ? ['Authorised signatory'] : []),
            ]}
          />
        </div>

        <div style={{ marginTop: '8px', border: LINE, padding: '5px 9px', fontSize: '8.5px', lineHeight: 1.45 }}>
          This is a computer generated record of the supplier&rsquo;s proforma invoice against our requisition no.{' '}
          <strong style={CODE}>{e.enquiryNumber}</strong>. It is not a purchase order.
        </div>
      </div>
    </DocumentSheet>
  )
}
