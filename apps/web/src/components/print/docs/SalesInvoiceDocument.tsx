'use client'

import type { ChargeTaxTreatment } from '@ld-erp/shared'
import { saleChargeRow } from '@/components/print/saleChargeRow'
import { DocTable, type DocColumn, type DocRow } from '@/components/print/doc'
import {
  StoreSheet,
  Eyebrow,
  Note,
  PartyLine,
  Terms,
  TotalsBox,
  WordsAndTotals,
  CODE,
  NUM,
  qty,
  money,
  longDate,
  shortDate,
  type TotalLine,
} from '@/components/print/StoreSheet'
import { garmentTable } from '@/components/print/garmentLines'

/**
 * What GET /sales/invoices/:id/print returns, and what the invoice form builds
 * from its fields for the preview before it saves (15 Dec 2026).
 */
export interface SalesInvoicePrint {
  /** The own brand the order is made under, carried from start to end. */
  brand?: { name: string; type: string } | null
  company: Record<string, string | null>
  template: {
    title: string
    termsText: string | null
    declaration: string | null
    footerNote: string | null
    showHsn: boolean
    showAmountInWords: boolean
    showBankDetails: boolean
  }
  taxMode: 'IGST' | 'CGST_SGST' | 'NONE'
  placeOfSupplyState: string | null
  totalInWords: string
  taxInWords: string
  hsnSummary: Array<{ hsn: string; rate: number; taxable: number; cgst: number; sgst: number; igst: number }>
  invoice: {
    invoiceNumber: string
    invoiceDate: string
    dueDate: string | null
    status: string
    placeOfSupplyCode: string | null
    billingAddress: string | null
    shippingAddress: string | null
    transporter: string | null
    vehicleNumber: string | null
    lrNumber: string | null
    eWayBillNumber: string | null
    eWayBillDate: string | null
    /** Added 28 Nov 2026, as the old ERP's invoice carried them; null on earlier invoices. */
    lrDate?: string | null
    shipToName?: string | null
    shipToGstin?: string | null
    shipToState?: string | null
    shipToStateCode?: string | null
    bales?: number | null
    rolls?: number | null
    cartons?: number | null
    broker?: { name: string } | null
    subtotal: string
    discountAmount: string
    taxableAmount: string
    cgst: string
    sgst: string
    igst: string
    otherCharges: string
    roundOff: string
    totalAmount: string
    notes: string | null
    terms: string | null
    cancelledAt: string | null
    cancelReason: string | null
    customer: {
      name: string
      gstin: string | null
      phone: string | null
      billingAddress: string | null
      billingCity: string | null
      billingState: string | null
      billingStateCode: string | null
      billingPincode: string | null
      shippingGstin?: string | null
      shippingState?: string | null
      shippingStateCode?: string | null
    }
    so: { soNumber: string; orderDate: string; customerPORef: string | null; customerPODate: string | null; isJobWork: boolean } | null
    dc: {
      dcNumber: string
      dcDate: string
      cartons: number | null
      /** Its packing list (barcodes Phase 4): named on the invoice once issued. */
      packingList?: { plNumber: string; status: string } | null
      lines: Array<{ soLineId: string | null; sizes: Array<{ qty: string; size: { code: string; sequence: number } }> }>
    } | null
    lines: Array<{
      id: string
      soLineId: string | null
      description: string | null
      hsnCode: string | null
      qty: string
      /** Pieces (rolls) in a quantity in metres or kilos. */
      pcs?: string | null
      unitPrice: string
      discount: string
      taxableValue: string
      gstRate: string
      cgst: string
      sgst: string
      igst: string
      amount: string
      item: { code: string; name: string; color: string | null; uom: { symbol: string } | null }
      soLine: { styleCode: string | null; color: string | null; gender: string | null; fabric: string | null; printName: string | null } | null
    }>
    charges: Array<{ id: string; taxSnapshot?: unknown; amount: string; netAmount?: string | null; taxTreatment?: ChargeTaxTreatment | null; gstRate: string; cgst: string; sgst: string; igst: string; chargeType: { name: string } }>
    createdBy: { name: string } | null
    cancelledBy: { name: string } | null
  }
}

/** The three copies, picked above the printed sheet; a form's preview shows the first. */
export const SALES_INVOICE_COPIES = ['Original for recipient', 'Duplicate for transporter', 'Triplicate for supplier']
/** A unit that is itself a count of pieces: its quantity is the pieces. */
const countsPieces = (symbol: string | null | undefined) =>
  /^(pcs?|nos?|pieces?|units?|set|sets|pair|pairs)$/i.test((symbol ?? '').trim())
/** A measured quantity (metres, kilos) to two places: 264.10, not 264.1. */
const measured = (v: string | number) =>
  Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 })
const DECLARATION =
  'We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.'

/**
 * The tax invoice, as GST asks for it — our GSTIN and the buyer's, the place of supply, each line with its HSN code,
 * rate and taxable value, the tax split CGST + SGST or IGST, an HSN-wise summary and the total in words — laid out
 * like the sales order (28 Dec 2026, the owner: "make sizes like we have structured sales order … clean structured
 * professional and elegant"): the bill-to block with the invoice's facts beside it, the consignee and transport as
 * bands, the lines with every size and its pieces down their own column, then words beside the totals, the HSN
 * summary, terms and signatures. Three copies, picked above the sheet. No IRN: LD is below the e-invoice limit.
 *
 * Drawn by the print page and by the invoice form's preview before it saves (15 Dec 2026), so the preview is the
 * printout.
 */
export function SalesInvoiceDocument({
  data,
  copy = SALES_INVOICE_COPIES[0],
  options,
}: {
  data: SalesInvoicePrint
  /** Which copy the sheet is: the print page's picker; the first when not given. */
  copy?: string
  /** Above the sheet on the print page (the copy picker); a preview has none. */
  options?: React.ReactNode
}) {
  const { company, template, invoice: inv, taxMode } = data
  const c = inv.customer
  const billing = inv.billingAddress || [c.billingAddress, c.billingCity, c.billingState, c.billingPincode].filter(Boolean).join(', ')
  const showHsn = template.showHsn !== false
  const sizesOf = (soLineId: string | null) => inv.dc?.lines.find((l) => l.soLineId === soLineId)?.sizes ?? []

  // The lines as the sales order prints them: code (HSN under it), name and style, colour and the rest where any
  // line has them, every size with its pieces and the total, UOM, rate, GST and the taxable value.
  const { columns: baseColumns, rows } = garmentTable(
    inv.lines.map((l) => {
      const unit = l.item.uom?.symbol
      const extra = [
        l.pcs != null && unit && !countsPieces(unit) ? `${qty(l.pcs)} pcs` : null,
        Number(l.discount) > 0 ? `Less ${Number(l.discount)}% discount` : null,
        l.description,
      ].filter(Boolean)
      return {
        id: l.id,
        item: { code: l.item.code, name: l.item.name, color: l.item.color, uom: l.item.uom, hsnCode: l.hsnCode },
        styleCode: l.soLine?.styleCode ?? null,
        color: l.soLine?.color || l.item.color,
        gender: l.soLine?.gender ?? null,
        fabric: l.soLine?.fabric ?? null,
        printName: l.soLine?.printName ?? null,
        description: extra.length ? extra.join(' · ') : null,
        hsnCode: l.hsnCode,
        qty: unit && !countsPieces(unit) ? measured(l.qty) : l.qty,
        unitPrice: l.unitPrice,
        gstRate: l.gstRate,
        amount: l.taxableValue,
        sizes: sizesOf(l.soLineId),
      }
    }),
    { showHsn, rateHead: inv.so?.isJobWork ? 'Job charge' : 'Rate' },
  )
  // An invoice's line figure is its taxable value; the GST is in the totals and the HSN summary.
  const columns = baseColumns.map((col) => (col.key === 'amount' ? { ...col, head: 'Taxable (₹)' } : col))

  // Pieces: a line in pieces counts its quantity; one in metres or kilos its PCS.
  const pieces = inv.lines.reduce((s, l) => s + (l.pcs != null ? Number(l.pcs) : countsPieces(l.item.uom?.symbol) ? Number(l.qty) : 0), 0)
  // Quantity in each unit that is not pieces — never added across units.
  const byUnit = new Map<string, number>()
  for (const l of inv.lines) {
    const unit = l.item.uom?.symbol ?? ''
    if (!countsPieces(unit) && unit) byUnit.set(unit, (byUnit.get(unit) ?? 0) + Number(l.qty))
  }
  const cartons = inv.cartons ?? inv.dc?.cartons ?? null
  const packages = (
    [
      ['Bales', inv.bales ?? 0],
      ['Rolls', inv.rolls ?? 0],
      ['Cartons', cartons ?? 0],
    ] as Array<[string, number]>
  ).filter(([, v]) => v > 0)
  const packing = [
    ...packages.map(([label, v]) => `${label} ${qty(v)}`),
    ...(packages.length > 1 ? [`Total packages ${qty(packages.reduce((t, [, v]) => t + v, 0))}`] : []),
    ...(pieces > 0 ? [`Total pieces ${qty(pieces)}`] : []),
    ...[...byUnit.entries()].map(([unit, v]) => `${measured(v)} ${unit}`),
  ]

  const banner =
    inv.status === 'CANCELLED'
      ? `CANCELLED on ${longDate(inv.cancelledAt)}${inv.cancelledBy ? ` by ${inv.cancelledBy.name}` : ''}${inv.cancelReason ? ` — ${inv.cancelReason}` : ''}. This invoice is not payable.`
      : null

  const discounted = Number(inv.discountAmount) > 0
  const totals: TotalLine[] = [
    ...(pieces > 0 ? [{ label: 'Pieces', value: qty(pieces) }] : []),
    ...(discounted
      ? [
          { label: 'Value of goods', value: money(inv.subtotal) },
          { label: 'Discount', value: `− ${money(inv.discountAmount)}` },
        ]
      : []),
    { label: inv.charges.length ? 'Taxable value of the goods' : 'Taxable value', value: money(inv.taxableAmount) },
    // Each charge at its value without GST; its GST is in the CGST/SGST or IGST rows.
    ...inv.charges.map(saleChargeRow).map(([label, value]) => ({ label, value })),
    ...(taxMode === 'CGST_SGST'
      ? [
          { label: 'CGST', value: money(inv.cgst) },
          { label: 'SGST', value: money(inv.sgst) },
        ]
      : taxMode === 'IGST'
        ? [{ label: 'IGST', value: money(inv.igst) }]
        : []),
    ...(Number(inv.otherCharges) > 0 ? [{ label: 'Other charges', value: money(inv.otherCharges) }] : []),
    // Always, with its sign, as the old invoice printed it.
    { label: 'Round off', value: `${Number(inv.roundOff) > 0 ? '+' : Number(inv.roundOff) < 0 ? '−' : ''}${money(Math.abs(Number(inv.roundOff)))}` },
  ]

  // The HSN-wise summary GST asks for: goods by code and rate, then each charge at a rate of its own.
  const hsnColumns: DocColumn[] = [
    { key: 'hsn', head: 'HSN / SAC', weight: 20 },
    { key: 'taxable', head: 'Taxable value (₹)', weight: 22, align: 'right' },
    { key: 'rate', head: 'Rate', weight: 9, align: 'center' },
    ...(taxMode === 'IGST'
      ? [{ key: 'igst', head: 'IGST (₹)', weight: 19, align: 'right' as const }]
      : [
          { key: 'cgst', head: 'CGST (₹)', weight: 16, align: 'right' as const },
          { key: 'sgst', head: 'SGST (₹)', weight: 16, align: 'right' as const },
        ]),
    { key: 'tax', head: 'Total tax (₹)', weight: 17, align: 'right' },
  ]
  const hsnTotal = data.hsnSummary.reduce(
    (t, r) => ({ taxable: t.taxable + r.taxable, cgst: t.cgst + r.cgst, sgst: t.sgst + r.sgst, igst: t.igst + r.igst }),
    { taxable: 0, cgst: 0, sgst: 0, igst: 0 },
  )
  const hsnRows: DocRow[] = data.hsnSummary.map((r, i) => ({
    key: `${r.hsn}-${r.rate}-${i}`,
    cells: {
      hsn: <span style={NUM}>{r.hsn}</span>,
      taxable: money(r.taxable),
      rate: `${r.rate}%`,
      igst: money(r.igst),
      cgst: money(r.cgst),
      sgst: money(r.sgst),
      tax: money(r.cgst + r.sgst + r.igst),
    },
  }))
  if (data.hsnSummary.length > 1) {
    hsnRows.push({
      key: 'total',
      total: true,
      cells: {
        hsn: 'Total',
        taxable: money(hsnTotal.taxable),
        rate: '',
        igst: money(hsnTotal.igst),
        cgst: money(hsnTotal.cgst),
        sgst: money(hsnTotal.sgst),
        tax: money(hsnTotal.cgst + hsnTotal.sgst + hsnTotal.igst),
      },
    })
  }

  // The consignee, kept apart from the buyer: the invoice's own, else (before 28 Nov 2026) the customer's shipping details.
  const shipName = inv.shipToName || c.name
  const shipGstin = inv.shipToGstin || c.shippingGstin || c.gstin
  const shipState = inv.shipToState || c.shippingState || c.billingState
  const shipCode = inv.shipToStateCode || c.shippingStateCode || c.billingStateCode
  const stateText = (state: string | null | undefined, code: string | null | undefined) =>
    state ? `${state}${code ? ` (${code})` : ''}` : code ? `Code ${code}` : null
  const transport = [
    inv.transporter && `Transporter ${inv.transporter}`,
    inv.vehicleNumber && `Vehicle ${inv.vehicleNumber}`,
    inv.lrNumber && `LR ${inv.lrNumber}${inv.lrDate ? `, ${shortDate(inv.lrDate)}` : ''}`,
    inv.eWayBillNumber && `E-way bill ${inv.eWayBillNumber}${inv.eWayBillDate ? `, ${shortDate(inv.eWayBillDate)}` : ''}`,
  ].filter(Boolean) as string[]

  const bank = [company.bankName, company.bankBranch].filter(Boolean).join(', ')
  const showBank = template.showBankDetails !== false && Boolean(company.bankAccount || company.upiId)
  const words = template.showAmountInWords !== false

  return (
    <StoreSheet
      company={company}
      title={template.title}
      number={inv.invoiceNumber}
      dateLabel="Invoice date"
      date={longDate(inv.invoiceDate) ?? ''}
      backHref="/sales/invoices?tab=invoices"
      backLabel="Invoices"
      banner={banner}
      options={options}
      copyLabel={copy}
      tagline={company.manufacturerOf ? `Manufacturer of ${company.manufacturerOf}` : null}
      party={{
        heading: 'Bill to,',
        name: c.name,
        lines: (
          <>
            <PartyLine label="Address-" value={billing || null} />
            <PartyLine label="GST No" value={c.gstin ?? 'Unregistered'} mono={Boolean(c.gstin)} />
            <PartyLine label="State" value={stateText(c.billingState, c.billingStateCode)} />
            <PartyLine label="Contact No" value={c.phone} mono />
            <PartyLine
              label="Place of supply"
              value={inv.placeOfSupplyCode ? `${data.placeOfSupplyState ?? ''} (${inv.placeOfSupplyCode})${taxMode === 'IGST' ? ', inter-state' : ''}` : null}
            />
            <PartyLine label="Agent" value={inv.broker?.name ?? 'Self'} />
          </>
        ),
        meta: [
          ['Invoice No', inv.invoiceNumber, true],
          ['Invoice Date', shortDate(inv.invoiceDate), true],
          !!inv.so && ['Order No', `${inv.so.soNumber}, ${shortDate(inv.so.orderDate)}`, true],
          !!inv.so?.customerPORef && ['Your PO', `${inv.so.customerPORef}${inv.so.customerPODate ? `, ${shortDate(inv.so.customerPODate)}` : ''}`],
          !!inv.dc && ['Challan No', `${inv.dc.dcNumber}, ${shortDate(inv.dc.dcDate)}`, true],
          inv.dc?.packingList?.status === 'ISSUED' && ['Packing list', inv.dc.packingList.plNumber, true],
          !!inv.dueDate && ['Due date', shortDate(inv.dueDate), true],
          ['Reverse charge', 'No'],
          !!data.brand?.name && ['Brand', data.brand.name],
        ],
      }}
      bands={[
        {
          icon: 'truck',
          label: 'Ship to (consignee)',
          body: (
            <>
              <div style={{ fontSize: '11px', fontWeight: 800, textTransform: 'uppercase' }}>{shipName}</div>
              <div style={{ marginTop: '1px' }}>{inv.shippingAddress || billing || '—'}</div>
              <div style={{ marginTop: '1px' }}>
                GSTIN <span style={{ fontWeight: 700, ...CODE }}>{shipGstin || 'Unregistered'}</span>
                {stateText(shipState, shipCode) && <> · State {stateText(shipState, shipCode)}</>}
              </div>
            </>
          ),
        },
        transport.length > 0 && { icon: 'truck', label: 'Transport', body: <div style={NUM}>{transport.join(' · ')}</div> },
      ]}
      columns={columns}
      rows={rows}
      after={
        <>
          <WordsAndTotals
            words={words ? data.totalInWords : null}
            left={
              <>
                {words && data.taxInWords && <Note title="Tax in words">{data.taxInWords}</Note>}
                {showBank && (
                  <Note title="Bank details">
                    {bank && (
                      <>
                        Bank <strong>{bank}</strong>
                        {' · '}
                      </>
                    )}
                    {company.bankAccount && (
                      <>
                        A/c No. <strong style={CODE}>{company.bankAccount}</strong>
                      </>
                    )}
                    {company.bankIFSC && (
                      <>
                        {' · '}IFSC <strong style={CODE}>{company.bankIFSC}</strong>
                      </>
                    )}
                    {company.upiId && (
                      <>
                        {' · '}UPI <strong style={CODE}>{company.upiId}</strong>
                      </>
                    )}
                  </Note>
                )}
                {packing.length > 0 && <Note title="Packing">{packing.join(' · ')}</Note>}
                {inv.notes && <Note title="Notes">{inv.notes}</Note>}
              </>
            }
            totals={<TotalsBox rows={totals} totalLabel="Invoice total" total={`₹ ${money(inv.totalAmount)}`} />}
          />
          {hsnRows.length > 0 && (
            <div style={{ marginTop: '6px', breakInside: 'avoid' }}>
              <Eyebrow style={{ marginBottom: '3px' }}>HSN-wise tax summary</Eyebrow>
              <DocTable dense columns={hsnColumns} rows={hsnRows} fontSize={9.5} style={{ marginTop: 0 }} />
            </div>
          )}
          <Terms text={inv.terms || template.termsText} />
          <div style={{ fontSize: '9.5px', lineHeight: 1.45, marginTop: '7px' }}>
            <strong>Declaration: </strong>
            {template.declaration || DECLARATION}
          </div>
        </>
      }
      signatures={[
        { role: 'Prepared by', who: inv.createdBy?.name ?? null },
        { role: 'Checked by', who: null },
        { role: "Receiver's signature", who: null },
        // "For LD Cotton Mills" over the line, as the old invoice signed it; the four lines level.
        { role: 'Authorised signatory', who: `For ${company.name}`, image: company.signatureUrl ?? null },
      ]}
      footerNote={template.footerNote ?? 'This is a computer-generated invoice.'}
    />
  )
}
