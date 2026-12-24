'use client'

import { modeLabel } from '@/components/sales/status'
import type { PrintHeader } from '@/components/print/preview'
import {
  Dash,
  DocTable,
  DocumentSheet,
  NUM,
  Note,
  PartyBlock,
  PartyLine,
  Signatures,
  SubLine,
  Terms,
  TotalsBox,
  WordsAndTotals,
  longDate,
  money,
  shortDate,
  type DocColumn,
  type DocRow,
  type TotalLine,
} from '@/components/print/doc'

/**
 * The payment voucher: money the mill paid a supplier (5 Dec 2026).
 *
 * First drawn for the preview the payment form shows before it saves, so
 * nothing is paid unseen. Laid out as a sibling of the purchase order and the
 * purchase bill — "Paid to," the supplier with the voucher's own facts beside
 * it, the bill it settles, the amount in words beside the figures, and three
 * signatures — on the same kit, black on white.
 *
 * The payload is what a print endpoint for a saved payment would send
 * (`GET /purchase/payments/:id/print`, not built yet): the letterhead and
 * template every print endpoint spreads in, the payment as `paymentInclude`
 * reads it plus the supplier's address, and the amount in words. A print page
 * can then draw this same component without anything here changing.
 */
export interface SupplierPaymentPayload extends PrintHeader {
  /** The amount paid, in words: `amountInWords` from @ld-erp/shared, as the server words it. */
  amountInWords: string
  payment: {
    /** The voucher's number from the SP series; "Assigned on save" before it has one. */
    paymentNumber: string
    paymentDate: string
    /** What went to the supplier. */
    amount: string | number
    /** Withheld here and paid to the government instead. It settles the bill as the cash does. */
    tdsAmount: string | number
    mode: string
    referenceNo: string | null
    chequeNo: string | null
    chequeDate: string | null
    notes: string | null
    /** A reversed payment prints with a band across it: it settles nothing. */
    status?: 'POSTED' | 'REVERSED'
    reversedAt?: string | null
    reversalReason?: string | null
    reversedBy?: { name: string } | null
    supplier: {
      name: string
      code?: string | null
      address?: string | null
      city?: string | null
      state?: string | null
      pincode?: string | null
      gstin?: string | null
      phone?: string | null
    }
    /** Where it is booked. None is head office. */
    warehouse: { name: string } | null
    /** The account the money left. None on a cash payment. */
    bankAccount: { accountName: string; bankName: string; accountNumber: string } | null
    /** The bill it settles. None for a payment on account. */
    invoice: {
      billNumber: string
      supplierInvoiceNo: string | null
      supplierInvoiceDate?: string | null
      billDate: string | null
      totalAmount: string | number | null
      /** Tax the bill itself withholds — part of why less than its total was owed. */
      tdsAmount?: string | number | null
      /** What was outstanding on the bill just before this payment. */
      balanceBefore: string | number
    } | null
    /**
     * Book Payment (10 Dec 2026): several bills paid in one run, one row each.
     * Set instead of `invoice`; `amount` is then the run's total. Each bill
     * still gets its own payment and number when saved.
     */
    bills?: Array<VoucherBill>
    /**
     * An advance set off against bills since it was paid (Supplier Advances,
     * 24 Dec 2026): which bills, how much of each, and what is still on
     * account. Sent only for an advance that has set-offs.
     */
    advance?: {
      setOffs: Array<{
        billNumber: string
        supplierInvoiceNo: string | null
        setOffDate: string
        amount: string | number
        /** Set off against an old bill (Part B): `billNumber` is then that bill's own number. */
        oldBill?: boolean
      }>
      left: number
    }
    /**
     * A payment of a bill still unpaid from the old books (Supplier Old Bills
     * Part B, 24 Dec 2026): its number and date, and what was owed on it just
     * before this payment. Set instead of `invoice`; the figures are null when
     * the old bill has since been taken out of Accounts → Opening.
     */
    oldBill?: { billNo: string; billDate: string | null; balanceBefore: number | null }
    createdBy: { name: string } | null
  }
}

/** One bill of a Book Payment run, with what this run pays on it. */
export interface VoucherBill {
  billNumber: string
  supplierInvoiceNo: string | null
  supplierInvoiceDate?: string | null
  billDate: string | null
  totalAmount: string | number | null
  balanceBefore: string | number
  amount: string | number
}

/* Shares sized for a bill number with their invoice under it, a date, and
   five figures up to 99,99,999.99. */
const COLUMNS: DocColumn[] = [
  { key: 'sn', head: '#', weight: 4.5, align: 'center' },
  { key: 'bill', head: 'Against Bill', weight: 24 },
  { key: 'date', head: 'Bill Date', weight: 10.5, align: 'center' },
  { key: 'total', head: 'Bill Amount (₹)', weight: 12.5, align: 'right' },
  { key: 'before', head: 'Outstanding (₹)', weight: 12.5, align: 'right' },
  { key: 'paid', head: 'Paid (₹)', weight: 12.5, align: 'right' },
  { key: 'tds', head: 'TDS (₹)', weight: 10.5, align: 'right' },
  { key: 'after', head: 'Still Owed (₹)', weight: 13, align: 'right' },
]

/** An address on one line, skipping whatever is not on file. */
function addressOf(p: SupplierPaymentPayload['payment']['supplier']): string {
  const cityLine = [p.city, p.state].filter(Boolean).join(', ')
  return [p.address, [cityLine, p.pincode].filter(Boolean).join(' - ')].filter((l) => l && l.trim()).join(', ')
}

export function SupplierPaymentDocument({ data }: { data: SupplierPaymentPayload }) {
  const { company, template, payment: p } = data
  const bill = p.invoice
  const isCheque = p.mode === 'CHEQUE' || p.mode === 'PDC'
  const isCash = p.mode === 'CASH'
  const amount = Number(p.amount)
  const tds = Number(p.tdsAmount)
  /** Cash and the deduction together are what comes off the bill. */
  const settles = amount + tds
  const billTds = Number(bill?.tdsAmount ?? 0)
  const many = p.bills ?? []
  /** An advance's set-offs since it was paid; none on any other voucher. */
  const setOffs = p.advance?.setOffs ?? []
  const advanceLeft = Number(p.advance?.left ?? 0)
  /** The old bill this pays, when it pays one; never with a purchase bill. */
  const oldBill = !bill && !many.length ? p.oldBill ?? null : null
  const oldBefore = oldBill?.balanceBefore ?? null

  const rows: DocRow[] = many.length
    ? many.map((b, i) => ({
        key: `bill-${i}`,
        cells: {
          sn: <span style={NUM}>{i + 1}</span>,
          bill: (
            <>
              <div style={{ fontWeight: 700 }}>{b.billNumber}</div>
              {b.supplierInvoiceNo && (
                <SubLine>
                  Your invoice {b.supplierInvoiceNo}
                  {b.supplierInvoiceDate ? ` of ${shortDate(b.supplierInvoiceDate)}` : ''}
                </SubLine>
              )}
            </>
          ),
          date: <span style={NUM}>{shortDate(b.billDate) ?? <Dash />}</span>,
          total: b.totalAmount == null ? <Dash /> : money(b.totalAmount),
          before: money(b.balanceBefore),
          paid: <strong>{money(b.amount)}</strong>,
          tds: <Dash />,
          after: money(Math.max(0, Number(b.balanceBefore) - Number(b.amount))),
        },
      }))
    : bill
    ? [
        {
          key: 'bill',
          cells: {
            sn: <span style={NUM}>1</span>,
            bill: (
              <>
                <div style={{ fontWeight: 700 }}>{bill.billNumber}</div>
                {bill.supplierInvoiceNo && (
                  <SubLine>
                    Your invoice {bill.supplierInvoiceNo}
                    {bill.supplierInvoiceDate ? ` of ${shortDate(bill.supplierInvoiceDate)}` : ''}
                  </SubLine>
                )}
                {billTds > 0 && <SubLine>TDS {money(billTds)} withheld on the bill</SubLine>}
              </>
            ),
            date: <span style={NUM}>{shortDate(bill.billDate) ?? <Dash />}</span>,
            total: bill.totalAmount == null ? <Dash /> : money(bill.totalAmount),
            before: money(bill.balanceBefore),
            paid: <strong>{money(amount)}</strong>,
            tds: tds > 0 ? money(tds) : <Dash />,
            after: money(Math.max(0, Number(bill.balanceBefore) - settles)),
          },
        },
      ]
    : oldBill
    ? [
        {
          key: 'old-bill',
          cells: {
            sn: <span style={NUM}>1</span>,
            bill: (
              <>
                <div style={{ fontWeight: 700 }}>Old bill {oldBill.billNo}</div>
                <SubLine>From the old books</SubLine>
              </>
            ),
            date: <span style={NUM}>{shortDate(oldBill.billDate) ?? <Dash />}</span>,
            total: <Dash />,
            before: oldBefore == null ? <Dash /> : money(oldBefore),
            paid: <strong>{money(amount)}</strong>,
            tds: tds > 0 ? money(tds) : <Dash />,
            after: oldBefore == null ? <Dash /> : money(Math.max(0, oldBefore - settles)),
          },
        },
      ]
    : // Not against a bill: said in the table rather than leaving it empty.
      [
        {
          key: 'on-account',
          cells: {
            sn: <Dash />,
            // Once it has been set off against bills, the voucher says which
            // and what is still on account; until then, as it always read.
            bill: setOffs.length ? (
              <>
                <div>Paid on account, since set off against:</div>
                {setOffs.map((s, i) => (
                  <SubLine key={`set-off-${i}`}>
                    {s.oldBill ? `Old bill ${s.billNumber}` : s.billNumber}
                    {s.supplierInvoiceNo ? ` (your invoice ${s.supplierInvoiceNo})` : ''} — ₹{money(s.amount)} on{' '}
                    {shortDate(s.setOffDate)}
                  </SubLine>
                ))}
                <SubLine>
                  {advanceLeft > 0
                    ? `₹${money(advanceLeft)} still on account, to be set against bills to come.`
                    : 'Nothing is left on account.'}
                </SubLine>
              </>
            ) : (
              'Paid on account, to be set against bills to come.'
            ),
            date: <Dash />,
            total: <Dash />,
            before: <Dash />,
            paid: <strong>{money(amount)}</strong>,
            tds: tds > 0 ? money(tds) : <Dash />,
            after: <Dash />,
          },
        },
      ]

  // Read down as a calculation: what comes off the bill, less what is
  // withheld for the government, is what the supplier is paid.
  const totals: TotalLine[] = many.length
    ? [{ label: `Settled on ${many.length} ${many.length === 1 ? 'bill' : 'bills'}`, value: money(settles) }]
    : [
        {
          label: bill ? `Settled on ${bill.billNumber}` : oldBill ? `Settled on old bill ${oldBill.billNo}` : 'On account',
          value: money(settles),
        },
        ...(tds > 0 ? [{ label: 'Less TDS withheld', value: money(tds) }] : []),
      ]

  const paidThrough = p.bankAccount
    ? `${p.bankAccount.accountName} — ${p.bankAccount.bankName} ···${p.bankAccount.accountNumber.slice(-4)}`
    : isCash
      ? 'Cash in hand'
      : null

  const banner =
    p.status === 'REVERSED'
      ? `Reversed on ${longDate(p.reversedAt)}${p.reversedBy ? ` by ${p.reversedBy.name}` : ''}${p.reversalReason ? ` — ${p.reversalReason}` : ''}. This payment settles nothing.`
      : null

  return (
    <DocumentSheet
      company={company}
      title={template.title || 'Payment Voucher'}
      number={p.paymentNumber}
      hideNumber
      backHref="/purchase/payments"
      backLabel="Back to payments"
      copies={template.copies?.length || 1}
      fileName={p.paymentNumber}
      footerNote={template.footerNote}
      banner={banner}
    >
      {/* Who was paid, with the voucher's own facts and how the money left
          beside it. */}
      <PartyBlock
        heading="Paid to,"
        name={p.supplier.name}
        code={p.supplier.code}
        meta={[
          ['Voucher No', p.paymentNumber, true],
          ['Voucher Date', shortDate(p.paymentDate), true],
          ['Mode', modeLabel(p.mode)],
          ['Paid Through', paidThrough],
          isCheque && ['Cheque No', p.chequeNo, true],
          isCheque && ['Cheque Date', shortDate(p.chequeDate), true],
          !!p.referenceNo && [isCheque || isCash ? 'Reference' : 'UTR / Ref', p.referenceNo, true],
          ['Location', p.warehouse?.name ?? 'Head office'],
        ]}
      >
        <PartyLine label="Address-" value={addressOf(p.supplier) || null} />
        <PartyLine label="GST No" value={p.supplier.gstin ?? null} mono />
        <PartyLine label="Contact No" value={p.supplier.phone ?? null} mono />
      </PartyBlock>

      <DocTable columns={COLUMNS} rows={rows} minRows={3} />

      <WordsAndTotals
        words={template.showAmountInWords ? data.amountInWords : null}
        left={
          <>
            <Note title="Narration">{p.notes || <Dash />}</Note>
            {oldBill && (
              <div style={{ fontSize: '9.5px', lineHeight: 1.5 }}>
                Against old bill {oldBill.billNo}
                {oldBill.billDate ? ` dated ${shortDate(oldBill.billDate)}` : ''}.
              </div>
            )}
            {many.length > 1 && (
              <div style={{ fontSize: '9.5px', lineHeight: 1.5 }}>
                One payment per bill: each of the {many.length} bills above gets its own voucher number when saved.
              </div>
            )}
            {/* A supplier paid less than the bill comes off has to be able to
                see why from the voucher itself. */}
            {tds > 0 && (
              <div style={{ fontSize: '9.5px', lineHeight: 1.5 }}>
                ₹{money(tds)} withheld as TDS is paid to the government on the supplier&apos;s account. With the ₹
                {money(amount)} paid, it settles ₹{money(settles)} of the bill.
              </div>
            )}
          </>
        }
        totals={<TotalsBox rows={totals} totalLabel="Amount Paid" total={`₹ ${money(amount)}`} />}
      />

      <Terms text={template.termsText} />

      {template.declaration && <div style={{ fontSize: '9.5px', marginTop: '7px' }}>{template.declaration}</div>}

      {/* All three always: a voucher is filed signed by whoever made it, whoever
          passed it, and whoever took the money. The stored signature prints
          only where the template asks for it. */}
      <Signatures
        company={company.name}
        roles={[
          { role: 'Prepared by', who: p.createdBy?.name ?? null },
          { role: 'Authorised Signatory', image: template.showSignature ? company.signatureUrl : null },
          { role: "Receiver's Signature", sub: `For ${p.supplier.name}` },
        ]}
      />
    </DocumentSheet>
  )
}
