'use client'

import { inPack } from '@/lib/packs'
import { printBlocks } from '@/lib/poGroups'
import { chargeSnapshot } from '@ld-erp/shared'

import type { TaxByRate as TaxByRateRow } from '@ld-erp/shared'
import {
  Band,
  Banner,
  CODE,
  Dash,
  DocTable,
  DocumentSheet,
  NUM,
  Note,
  PartyBlock,
  PartyLine,
  Signatures,
  SubLine,
  TaxByRate,
  Terms,
  TotalsBox,
  WordsAndTotals,
  money,
  pct,
  shortDate,
  type DocColumn,
} from '@/components/print/doc'

/**
 * The printed purchase order — the sheet the whole document kit was drawn
 * from (components/print/doc). Black on white since 27 Nov 2026; only the
 * company logo keeps its colours.
 *
 * Pages are the browser's: the line table's heading repeats on every page, a
 * line never splits across two, and each page's margin carries the order
 * number and "Page n of N" — so an order of any length prints whole, with
 * nothing clipped and no column running into the next.
 *
 * Drawn from the payload GET /purchase/orders/:id/print returns. Its own
 * component since 5 Dec 2026, so the order form can draw the same sheet from
 * what is on screen before it saves (PurchaseOrderDialog's preview): one
 * sheet, two places, never two versions of it.
 */

export interface PurchaseOrderPrintLine {
  id: string
  description: string | null
  /** What the buyer typed for the garment; `style` is the master it matched. */
  styleNo: string | null
  style: { code: string; name: string } | null
  hsnCode: string | null
  qty: string
  /** The pack it is ordered in (a box of 20 pcs); qty is in the item's own unit. */
  uomFactor?: string | number
  uom?: { symbol: string } | null
  unitRate: string
  discount: string
  gstRate: string
  amount: string
  /** A fabric line's note (8 Dec 2026), the same on each of its colour rows; printed under the fabric's name. */
  lineNote?: string | null
  item: {
    code: string
    name: string
    /** A colour's fabric: its rows print grouped under it as one numbered line. */
    parentItemId?: string | null
    parentItem?: { code: string; name: string } | null
    /** A fabric's design and colour, and a variant's size, from the Items master. */
    designNo?: string | null
    color?: string | null
    size?: string | null
    uom?: { symbol: string } | null
    category?: { name: string; parent?: { name: string } | null } | null
  }
}

export interface PurchaseOrderPrint {
  company: Record<string, string | null>
  template: {
    title: string
    termsText: string | null
    declaration: string | null
    footerNote: string | null
    showHsn: boolean
    showAmountInWords: boolean
    showSignature: boolean
    copies: string[]
  }
  order: {
    poNumber: string
    poDate: string
    deliveryDate?: string | null
    poType: string | null
    isService?: boolean
    enquiryNo: string | null
    enquiryDate: string | null
    reference: string | null
    supplierAddress: string | null
    /** Who at the supplier it is for: "Kind Attention" in the To block. */
    kindAttention?: string | null
    notes: string | null
    terms: string | null
    subtotal: string
    discountAmount: string
    taxableAmount: string
    cgst: string
    sgst: string
    igst: string
    roundOff: string
    otherCharges: string
    charges: { taxSnapshot?: unknown; amount: string; gstRate: string; chargeType: { name: string } }[]
    totalAmount: string
    supplier: Record<string, string | null> & { creditDays?: number | null }
    deliveryWarehouse: { name: string; address: string | null } | null
    deliveryCustomer: { name: string; code: string; gstin: string | null } | null
    deliveryAddress: string | null
    brand?: { name: string } | null
    /** The customer's brand it is bought for (Masters → Outside Brands), a reference only. */
    outsideBrand?: { name: string } | null
    createdBy: { name: string } | null
    lines: PurchaseOrderPrintLine[]
  }
  totalInWords: string
  taxMode: 'IGST' | 'CGST_SGST' | 'NONE'
  /** GST rate by rate, goods and charges together; null when it would not add up. */
  taxByRate?: TaxByRateRow[] | null
}

/**
 * The print page's layout previews, read off its query string and stamped
 * DO NOT SEND whenever used: `lines` repeats the order's lines to that many,
 * `toCustomer` shows the direct-to-customer band, `charges` adds sample
 * charge rows.
 */
export interface PurchaseOrderLayoutSample {
  lines?: number
  toCustomer?: boolean
  charges?: boolean
}

/** "Raw Materials › Fabric" from whichever level the item was filed under. */
function categoryPath(c?: { name: string; parent?: { name: string } | null } | null): string | null {
  if (!c) return null
  return c.parent ? `${c.parent.name} › ${c.name}` : c.name
}

/*
 * Twelve columns, every one the old sheet had. Widths are shares of the row,
 * sized to what each column holds at 9.5px: an eight-digit HSN, a quantity
 * like 13,500.00 with its pack line, an amount like ₹12,84,650.00. They
 * overlapped when HSN had 5% and Qty 8% of the row.
 */
const COLUMNS: DocColumn[] = [
  { key: 'sn', head: 'S.N', weight: 4.2, align: 'center' },
  { key: 'item', head: 'Description', weight: 20.5 },
  { key: 'colour', head: 'Design / Colour / Size', weight: 9 },
  { key: 'code', head: 'Item Code', weight: 12 },
  { key: 'style', head: 'Style No.', weight: 7.5 },
  { key: 'hsn', head: 'HSN', weight: 8 },
  { key: 'qty', head: 'Qty', weight: 10.5, align: 'right' },
  { key: 'uom', head: 'UOM', weight: 5.5, align: 'center' },
  { key: 'rate', head: 'Rate', weight: 9, align: 'right' },
  { key: 'disc', head: 'Disc', weight: 5.5, align: 'right' },
  { key: 'gst', head: 'GST', weight: 5, align: 'right' },
  { key: 'amount', head: 'Amount (₹)', weight: 12.5, align: 'right' },
]

export function PurchaseOrderDocument({
  data,
  sample,
}: {
  data: PurchaseOrderPrint
  /** The print page's layout previews; never set by a form's preview. */
  sample?: PurchaseOrderLayoutSample
}) {
  const { company, template, taxMode } = data
  const order = data.order
  const supplier = order.supplier

  /*
   * Layout previews, stamped DO NOT SEND whenever used:
   * `?lines=n` repeats the order's lines to n, `?to=customer` shows the
   * direct-to-customer band, `?charges=1` adds sample charge rows.
   */
  const sampleCount = Number(sample?.lines)
  const sampleLines = Number.isFinite(sampleCount) && sampleCount >= 1 && sampleCount <= 200
  const sampleCustomer = Boolean(sample?.toCustomer)
  const sampleCharges = Boolean(sample?.charges)
  const layoutPreview = sampleLines || sampleCustomer || sampleCharges
  const lines: PurchaseOrderPrintLine[] =
    sampleLines && order.lines.length
      ? Array.from({ length: sampleCount }, (_, i) => {
          const src = order.lines[i % order.lines.length]
          return { ...src, id: `${src.id}-preview-${i}` }
        })
      : order.lines

  const sheetOrder: PurchaseOrderPrint['order'] = layoutPreview
    ? {
        ...order,
        enquiryNo: order.enquiryNo ?? 'SQ/2026/0187',
        enquiryDate: order.enquiryDate ?? order.poDate,
        reference: order.reference ?? 'IND-4471',
        ...(sampleCharges
          ? {
              charges: [
                { amount: '150.00', gstRate: '5', chargeType: { name: 'Transport Charges' } },
                { amount: '80.00', gstRate: '18', chargeType: { name: 'Packing Charges' } },
                { amount: '0.00', gstRate: '0', chargeType: { name: 'Loading / Unloading' } },
              ],
            }
          : {}),
        ...(sampleCustomer
          ? {
              deliveryCustomer: { name: 'Shreeji Garments', code: 'CUST-0042', gstin: null },
              deliveryWarehouse: null,
              deliveryAddress: 'Gala 7, Sai Industrial Estate, Dapoda Road, Bhiwandi, Thane, Maharashtra, 421302',
            }
          : {}),
      }
    : order

  const companyAddress = [company.address, company.city, company.state, company.pincode].filter(Boolean).join(', ')
  // The address frozen onto the order wins over the master's current one.
  const supplierAddress =
    order.supplierAddress || [supplier.address, supplier.city, supplier.state, supplier.pincode].filter(Boolean).join(', ')
  const paymentTerms = supplier.paymentTerms || (supplier.creditDays ? `${supplier.creditDays} days` : null)

  // Each charge by name, at its own rate where it carries one: "Transport Charges @5%".
  const chargeName = (c: PurchaseOrderPrint['order']['charges'][number]) => chargeSnapshot(c.taxSnapshot)?.name ?? c.chargeType.name
  const chargeLines = (sheetOrder.charges ?? []).map((c) => ({
    label: taxMode !== 'NONE' && Number(c.gstRate) > 0 ? `${chargeName(c)} @${Number(c.gstRate)}%` : chargeName(c),
    value: money(c.amount),
  }))

  // Goods at 0% still show; charges at 0% (GST inside the figure) do not.
  const gstSummary =
    taxMode !== 'NONE' && Array.isArray(data.taxByRate) && data.taxByRate.length > 0
      ? data.taxByRate
          .filter((b) => Number(b.gstRate) > 0 || b.goodsTaxable > 0)
          .map((b) => (Number(b.gstRate) > 0 ? b : { ...b, taxable: b.goodsTaxable }))
      : []

  const totalRows = [
    // The whole-order discount only; each line's own is in its Disc column.
    { label: 'Order Discount', value: money(order.discountAmount) },
    { label: 'Sub Total', value: money(order.taxableAmount) },
    ...(taxMode === 'CGST_SGST'
      ? [
          { label: 'SGST', value: money(order.sgst) },
          { label: 'CGST', value: money(order.cgst) },
        ]
      : []),
    ...(taxMode === 'IGST' ? [{ label: 'IGST', value: money(order.igst) }] : []),
    ...chargeLines,
    // Always a row, at 0.00 when there are none — unless Other Charges is one of the charges above.
    ...(Number(order.otherCharges) > 0
      ? [{ label: 'Other Charges', value: money(order.otherCharges) }]
      : (sheetOrder.charges ?? []).some((c) => chargeName(c) === 'Other Charges')
        ? []
        : [{ label: 'Other Charges', value: money(0) }]),
    ...(Number(order.roundOff) !== 0 ? [{ label: 'Rounding', value: money(order.roundOff) }] : []),
  ]

  const docTitle = order.isService ? 'Service Purchase Order' : template.title

  // Where the goods go: a customer called out, or our own premises. Ours print
  // under the company's name (27 Nov 2026: a store's short name, "LD COTTON",
  // read as another firm). A store whose name says more than that — "Fabric
  // Godown" — follows it.
  const toCustomer = Boolean(sheetOrder.deliveryCustomer)
  const plain = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
  const storeName = sheetOrder.deliveryWarehouse?.name?.trim() ?? ''
  const deliverStore =
    !toCustomer && storeName && !plain(company.name).includes(plain(storeName)) ? storeName : null
  const deliverName = sheetOrder.deliveryCustomer ? sheetOrder.deliveryCustomer.name : company.name
  const deliverAddress =
    sheetOrder.deliveryAddress || sheetOrder.deliveryWarehouse?.address || (toCustomer ? null : companyAddress)

  /** One order line's cells, as it has always printed. */
  const lineCells = (line: PurchaseOrderPrintLine, sn: React.ReactNode, inGroup: boolean) => {
    const pack = inPack(line)
    const filing = inGroup ? null : categoryPath(line.item.category)
    const sub = [filing, line.description].filter(Boolean).join(' · ')
    // Exactly as set on the item; the column's heading says what they are.
    const shade = [line.item.designNo, line.item.color, line.item.size].filter(Boolean).join(' / ')
    return {
      sn,
      item: inGroup ? (
        // A colour of the fabric above: its colour, set in under the fabric's name.
        <div style={{ paddingLeft: 10 }}>
          <div style={{ fontWeight: 600 }}>{[line.item.color, line.item.size].filter(Boolean).join(' / ') || line.item.name}</div>
          {sub && <SubLine>{sub}</SubLine>}
        </div>
      ) : (
        <>
          <div style={{ fontWeight: 700 }}>{line.item.name}</div>
          {sub && <SubLine>{sub}</SubLine>}
        </>
      ),
      colour: shade || <Dash />,
      code: <span style={{ ...CODE, fontSize: '8.5px', letterSpacing: 0 }}>{line.item.code}</span>,
      style: line.styleNo || line.style?.code || <Dash />,
      hsn: <span style={NUM}>{line.hsnCode || <Dash />}</span>,
      qty: (
        <>
          <strong>{money(pack.qty)}</strong>
          {pack.pieces && <SubLine>= {pack.pieces}</SubLine>}
        </>
      ),
      uom: pack.unit || <Dash />,
      rate: `₹${money(line.unitRate)}`,
      disc: pct(line.discount),
      gst: pct(line.gstRate),
      amount: <strong>₹{money(line.amount)}</strong>,
    }
  }

  /*
   * A fabric bought in colours prints as one numbered line (8 Dec 2026): its
   * name and the line's note, each colour under it with no number of its own,
   * then the line's subtotal. Grouped by each colour's fabric, in the order the
   * lines were saved (lib/poGroups), so the S.No. matches the order form.
   */
  const rows = printBlocks(lines).flatMap((b) => {
    if (b.kind === 'single') return [{ key: b.line.id, cells: lineCells(b.line, <span style={NUM}>{b.no}</span>, false) }]
    const first = b.rows[0]
    const note = b.rows.find((r) => r.lineNote)?.lineNote ?? null
    const packs = b.rows.map((r) => inPack(r))
    const units = new Set(packs.map((p) => p.unit))
    const qty = packs.reduce((s, p) => s + Number(p.qty || 0), 0)
    const amount = b.rows.reduce((s, r) => s + Number(r.amount || 0), 0)
    const colours = new Set(b.rows.map((r) => r.item.code)).size
    const filing = categoryPath(first.item.category)
    const empty = { colour: '', code: '', style: '', hsn: '', qty: '', uom: '', rate: '', disc: '', gst: '', amount: '' }
    return [
      {
        key: `${first.id}-head`,
        cells: {
          ...empty,
          sn: <span style={NUM}>{b.no}</span>,
          item: (
            <>
              <div style={{ fontWeight: 700 }}>{b.parent.name || first.item.name}</div>
              {(filing || note) && <SubLine>{[filing, note].filter(Boolean).join(' · ')}</SubLine>}
            </>
          ),
          code: <span style={{ ...CODE, fontSize: '8.5px', letterSpacing: 0 }}>{b.parent.code}</span>,
        },
      },
      ...b.rows.map((r) => ({ key: r.id, cells: lineCells(r, '', true) })),
      {
        key: `${first.id}-total`,
        total: true,
        cells: {
          ...empty,
          sn: '',
          item: `Line ${b.no} total · ${colours} colour${colours === 1 ? '' : 's'}`,
          qty: units.size === 1 ? <strong>{money(qty)}</strong> : '',
          uom: units.size === 1 ? [...units][0] || '' : '',
          amount: <strong>₹{money(amount)}</strong>,
        },
      },
    ]
  })

  return (
    <DocumentSheet
      company={company}
      title={docTitle}
      number={order.poNumber}
      hideNumber
      backHref="/purchase/orders"
      backLabel="Back to orders"
      copies={template.copies.length || 1}
      fileName={order.poNumber}
      footerNote={template.footerNote}
    >
      {layoutPreview && (
        <Banner>
          Layout preview —{' '}
          {[
            sampleLines ? `${sampleCount} sample lines` : null,
            'a sample enquiry number',
            sampleCharges ? 'sample charges' : null,
            sampleCustomer ? 'a sample delivery customer' : null,
          ]
            .filter(Boolean)
            .join(', ')}
          . Not this order. Do not send.
        </Banner>
      )}

      {/* "To," the supplier, with the order's own facts beside it. */}
      <PartyBlock
        name={supplier.name}
        meta={[
          ['P.O No', order.poNumber, true],
          ['P.O Date', shortDate(order.poDate), true],
          !!order.deliveryDate && ['Delivery by', shortDate(order.deliveryDate), true],
          !!sheetOrder.enquiryNo && ['Enquiry No', sheetOrder.enquiryNo, true],
          !!sheetOrder.enquiryDate && ['Enquiry Date', shortDate(sheetOrder.enquiryDate), true],
          !!sheetOrder.reference && ['Your reference', sheetOrder.reference],
          !!order.brand?.name && ['In House Brand', order.brand.name],
          !!order.outsideBrand?.name && ['Outside Brand', order.outsideBrand.name],
        ]}
      >
        <PartyLine label="Address-" value={supplierAddress || null} />
        <PartyLine label="GST No" value={supplier.gstin} mono />
        <PartyLine label="Contact No" value={supplier.phone} mono />
        <PartyLine label="Kind Attention" value={order.kindAttention || null} />
        <PartyLine label="Payment Terms" value={paymentTerms} />
      </PartyBlock>

      {(deliverName || deliverAddress) && (
        <Band icon="truck" label="Deliver to" strong={toCustomer}>
          <div style={{ fontSize: '11px', fontWeight: 800, textTransform: 'uppercase' }}>
            {deliverName}
            {sheetOrder.deliveryCustomer?.code && (
              <span style={{ fontWeight: 600, marginLeft: '6px', ...CODE }}>{sheetOrder.deliveryCustomer.code}</span>
            )}
            {deliverStore && (
              <>
                {' '}
                <span style={{ fontWeight: 600, textTransform: 'none' }}>· {deliverStore}</span>
              </>
            )}
          </div>
          {deliverAddress && <div style={{ marginTop: '1px' }}>{deliverAddress}</div>}
          {toCustomer && (
            <div style={{ fontSize: '8.5px', fontWeight: 700, letterSpacing: '.08em', textTransform: 'uppercase', marginTop: '2px' }}>
              Ship direct to this address — not to our works
            </div>
          )}
        </Band>
      )}

      <DocTable columns={COLUMNS} rows={rows} />

      <WordsAndTotals
        words={template.showAmountInWords ? data.totalInWords : null}
        left={
          <>
            <Note title="Special notes">{order.notes || <Dash />}</Note>
            {taxMode === 'NONE' && <div style={{ fontSize: '9.5px' }}>Supplier is not registered under GST, so this order carries no tax.</div>}
          </>
        }
        totals={<TotalsBox rows={totalRows} total={`₹ ${money(order.totalAmount)}`} />}
      />

      <TaxByRate rows={gstSummary} split={taxMode} />

      <Terms text={order.terms || template.termsText} />

      {template.declaration && <div style={{ fontSize: '9.5px', marginTop: '7px' }}>{template.declaration}</div>}

      {template.showSignature && (
        <Signatures company={company.name} roles={['Authorized Signature', 'Director']} signatureUrl={company.signatureUrl} />
      )}
    </DocumentSheet>
  )
}
