'use client'

import { inPack } from '@/lib/packs'
import { itemShade, type ShadeFields } from '@/lib/items'
import type { EnquiryItem, EnquiryLine, EnquiryRecord } from '@/components/purchase/enquiryTypes'
import { SmartSelect } from '@/components/ui/SmartSelect'
import {
  Box,
  BoxRow,
  CODE,
  Dash,
  DocTable,
  DocumentSheet,
  LINE,
  NUM,
  PartyBlock,
  PartyLine,
  Signatures,
  SubLine,
  Terms,
  qty,
  shortDate,
  type DocColumn,
} from '@/components/print/doc'

/**
 * The printed purchase requisition — what the mill sends a supplier.
 *
 * On the document kit (components/print/doc), black on white since 27 Nov
 * 2026; only the company logo keeps its colours. It carries what the group's
 * purchase order sheet carries: the supplier with his address, bill-to and
 * ship-to, the lines by SKU, who prepared it and who to call. No rates: this
 * asks for a price. The supplier answers with a proforma invoice quoting our
 * requisition number, the PI is recorded in the app against the requisition,
 * and the order is raised against it.
 *
 * One sheet. A requisition goes to several suppliers, and the To block names
 * one of them — which one is picked in a bar above the sheet that never
 * prints. Pick a supplier, print, pick the next, print again: the same
 * template, each copy carrying its own supplier's address. `?quote=<id>`
 * opens with that supplier already picked, which is what the printer icon on
 * a supplier's card does.
 *
 * What it never carries is who else was asked or what they said.
 *
 * Its own component since 5 Dec 2026, so the enquiry form's preview draws the
 * very sheet the print page does: the page fetches the payload from
 * `GET /purchase/enquiries/:id/print`, the form builds the same payload from
 * what is on screen, and both hand it here.
 */

/**
 * What his proforma invoice should carry. A PI that comes back with a rate
 * and nothing else cannot be compared with the others: one is ex-works, one
 * delivered, one has buried the freight.
 */
const PI_MUST_SHOW = [
  'Rate per unit, for each item',
  'GST %',
  'Freight and packing, if extra',
  'Delivery time',
  'Payment terms',
  'How long the price holds',
]

/**
 * Who the supplier invoices. The group's office, not the mill — the goods
 * come to the mill (Ship to), the bill goes to Mumbai. Edited in Settings →
 * Documents since 5 Dec 2026 and sent with the letterhead; this is what the
 * sheet printed before, kept for a server that does not send one yet.
 */
const BILL_TO_BEFORE: EnquiryBillTo = {
  name: 'Linkd',
  address: [
    'Essgee Option One, 3rd Floor,',
    'Office No. 333-338, Near Tilak Bhavan,',
    'Opp. Indiabulls, Senapati Bapat Marg, Prabhadevi,',
    'Mumbai - 400013',
  ].join('\n'),
  gstin: null,
}

/** The Bill To box: a name, the address one line per printed line, a GSTIN if there is one. */
export interface EnquiryBillTo {
  name: string
  address: string
  gstin: string | null
}

/** Letters and digits only: "LD Cotton Mills" and "L.D. COTTON MILLS" compare equal. */
const plain = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')

/*
 * By SKU, as the group's sheets list them. No rate or amount — those come
 * back on his PI. Shares sized for an eight-digit HSN and a quantity like
 * 13,500.000 with its pack line under it.
 */
const COLUMNS: DocColumn[] = [
  { key: 'sn', head: 'S.No', weight: 5, align: 'center' },
  { key: 'sku', head: 'SKU', weight: 15 },
  { key: 'item', head: 'Item Description', weight: 46 },
  { key: 'hsn', head: 'HSN', weight: 10 },
  { key: 'qty', head: 'Qty', weight: 14, align: 'right' },
  { key: 'unit', head: 'Unit', weight: 10, align: 'center' },
]

/** A party's name in a Bill to / Ship to box, set like the To block's. */
const PARTY_NAME: React.CSSProperties = { fontSize: '10.5px', fontWeight: 800, textTransform: 'uppercase', lineHeight: 1.3 }

/** One supplier a copy is addressed to, with the address the print endpoint reads for him. */
export interface EnquiryRecipient {
  quoteId: string
  code: string
  name: string
  phone: string | null
  email: string | null
  gstin: string | null
  address: string | null
  city: string | null
  state: string | null
  stateCode: string | null
  pincode: string | null
}

/**
 * What the sheet reads off the enquiry. The whole enquiry the print endpoint
 * sends fits it, and so does the one the form builds before it is saved —
 * which has no status, quotes or orders yet, and is not asked to pretend it
 * has.
 */
export type PrintedEnquiry = Pick<
  EnquiryRecord,
  'enquiryNumber' | 'enquiryDate' | 'requiredDate' | 'reference' | 'notes' | 'terms'
> & {
  lines: Array<
    Pick<EnquiryLine, 'id' | 'description' | 'hsnCode' | 'qty' | 'uomFactor' | 'uom'> & {
      item: Pick<EnquiryItem, 'code' | 'name' | 'uom'> & ShadeFields
    }
  >
}

/** `GET /purchase/enquiries/:id/print`: the letterhead, the enquiry, and who each copy goes to. */
export interface PurchaseEnquiryPrintData {
  company: Record<string, string | null>
  template: { title: string; footerNote: string | null; showSignature: boolean } | null
  enquiry: PrintedEnquiry
  recipients: EnquiryRecipient[]
  /** The Location picked on the enquiry (Masters → Warehouses); none means Head office. */
  shipTo: { name: string; address: string | null } | null
  /** From Settings → Documents. */
  billTo?: EnquiryBillTo | null
  preparedBy: { name: string; phone: string | null; email: string | null } | null
}

/** "Coimbatore, Tamil Nadu - 641029". */
const placeOf = (p: { city?: string | null; state?: string | null; pincode?: string | null }) =>
  [[p.city, p.state].filter(Boolean).join(', '), p.pincode].filter(Boolean).join(' - ')

export function PurchaseEnquiryDocument({
  data,
  picked,
  onPick,
}: {
  data: PurchaseEnquiryPrintData
  /** Which supplier the To block names, by quote id. The first one asked when not given. */
  picked?: string
  /** The print page's supplier picker, in the bar above the sheet that never prints. */
  onPick?: (quoteId: string) => void
}) {
  const e = data.enquiry
  const co = data.company
  const to =
    picked === undefined ? (data.recipients[0] ?? null) : (data.recipients.find((r) => r.quoteId === picked) ?? null)
  const prep = data.preparedBy
  const showSignature = data.template?.showSignature !== false

  const companyPlace = placeOf(co)
  const companyTax = co.gstin ? 'GSTIN ' + co.gstin + (co.stateCode ? ' · State code ' + co.stateCode : '') : null
  const supplierAddress = to ? [to.address, placeOf(to)].filter(Boolean).join(', ') : null

  const billTo = data.billTo ?? BILL_TO_BEFORE
  const billToLines = billTo.address
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)

  // Ship to: the Location picked on the enquiry, at its address in Masters →
  // Warehouses (the user, 5 Dec 2026). Still the company's goods, so the
  // company's name heads it; the store's name follows only when it says more
  // than the company's ("Fabric Godown"), as on the purchase order. A store
  // with no address typed, or Head office, prints the company's.
  const companyName = co.legalName || co.name
  const storeName = data.shipTo?.name?.trim() ?? ''
  const shipStore = storeName && !plain(co.name).includes(plain(storeName)) ? storeName : null
  const shipAddress = data.shipTo?.address?.trim() || null

  const rows = e.lines.map((l, i) => {
    // Asked in the pack it is bought in: 2 box (= 40 pcs).
    const pack = inPack(l)
    // A fabric's Design No. and Colour (a thread's Colour), exactly as set in
    // the Items master — the supplier quotes for that design, not the name.
    const shade = itemShade(l.item)
    return {
      key: l.id,
      cells: {
        sn: <span style={NUM}>{i + 1}</span>,
        sku: <span style={{ ...CODE, fontSize: '8.5px', letterSpacing: 0 }}>{l.item.code}</span>,
        item: (
          <>
            <div style={{ fontWeight: 700 }}>{l.item.name}</div>
            {shade && <SubLine>{shade}</SubLine>}
            {l.description && <SubLine>{l.description}</SubLine>}
          </>
        ),
        hsn: <span style={NUM}>{l.hsnCode || <Dash />}</span>,
        qty: (
          <>
            <strong>{qty(pack.qty)}</strong>
            {pack.pieces && <SubLine>= {pack.pieces}</SubLine>}
          </>
        ),
        unit: pack.unit || <Dash />,
      },
    }
  })

  return (
    <DocumentSheet
      company={co}
      title="Purchase Requisition"
      number={e.enquiryNumber}
      hideNumber
      backHref="/purchase/enquiries"
      backLabel="Enquiries"
      copies={1}
      fileName={'Requisition ' + e.enquiryNumber + (to ? ' ' + to.name : '')}
      options={
        // The only thing that changes between copies, chosen here and never
        // printed. One supplier: nothing to choose, so it just says whose
        // copy this is.
        data.recipients.length > 0 ? (
          <>
            <span style={{ fontWeight: 600 }}>Vendor on this sheet</span>
            {data.recipients.length > 1 ? (
              <SmartSelect
                value={picked ?? to?.quoteId ?? ''}
                onChange={(ev) => onPick?.(ev.target.value)}
                aria-label="Supplier this copy is addressed to"
                style={{ minWidth: 240 }}
              >
                {data.recipients.map((r) => (
                  <option key={r.quoteId} value={r.quoteId}>
                    {r.name}
                  </option>
                ))}
              </SmartSelect>
            ) : (
              <strong>{to?.name}</strong>
            )}
            <span style={{ fontSize: '12px' }}>
              {data.recipients.length > 1
                ? `Asked ${data.recipients.length} suppliers — pick one, print, then pick the next. Each copy carries its own supplier's address.`
                : 'The To block carries this supplier’s address.'}
            </span>
          </>
        ) : undefined
      }
    >
      {/* "To," the supplier this copy is for, with the requisition's own facts beside it. */}
      <PartyBlock
        name={to ? to.name : <Dash />}
        meta={[
          ['Requisition No', e.enquiryNumber, true],
          ['Date', shortDate(e.enquiryDate), true],
          ['Required by', shortDate(e.requiredDate), true],
          ['Reference', e.reference || null, true],
        ]}
      >
        {to ? (
          <>
            <PartyLine label="Address-" value={supplierAddress || null} />
            <PartyLine
              label="GST No"
              value={to.gstin ? to.gstin + (to.stateCode ? ' · State code ' + to.stateCode : '') : null}
              mono
            />
            <PartyLine label="Contact No" value={to.phone} mono />
            <PartyLine label="Email" value={to.email} />
          </>
        ) : (
          <div style={{ fontSize: '9.5px', marginTop: '2px' }}>No supplier has been added to this requisition yet.</div>
        )}
      </PartyBlock>

      <BoxRow>
        <Box title="Bill to">
          <div style={PARTY_NAME}>{billTo.name}</div>
          {billToLines.map((line, i) => (
            <div key={i}>{line}</div>
          ))}
          {billTo.gstin && <div style={{ marginTop: '1px', ...CODE }}>GSTIN {billTo.gstin}</div>}
        </Box>
        <Box title="Ship to">
          <div style={PARTY_NAME}>
            {companyName}
            {shipStore && <span style={{ fontWeight: 600, textTransform: 'none' }}> · {shipStore}</span>}
          </div>
          {shipAddress ? (
            shipAddress.split('\n').map((line, i) => <div key={i}>{line}</div>)
          ) : (
            <>
              {co.address && <div>{co.address}</div>}
              {companyPlace && <div>{companyPlace}</div>}
            </>
          )}
          {companyTax && <div style={{ marginTop: '1px', ...CODE }}>{companyTax}</div>}
        </Box>
      </BoxRow>

      <DocTable columns={COLUMNS} rows={rows} />

      {/* What we need back. */}
      <Box title="Please send your proforma invoice (PI)" style={{ marginTop: '7px' }}>
        <div>
          Please send your proforma invoice for the items above, quoting our requisition no.{' '}
          <strong style={CODE}>{e.enquiryNumber}</strong>. Your PI should show:
        </div>
        <ul
          style={{
            margin: '3px 0 0',
            padding: '0 0 0 16px',
            listStyleType: 'disc',
            display: 'grid',
            gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
            gap: '1px 20px',
          }}
        >
          {PI_MUST_SHOW.map((q) => (
            <li key={q}>{q}</li>
          ))}
        </ul>
      </Box>

      {e.notes && (
        <Box title="Notes" style={{ marginTop: '7px' }}>
          <div style={{ whiteSpace: 'pre-line' }}>{e.notes}</div>
        </Box>
      )}

      <Terms text={e.terms} />

      {/* Who prepared it, who signs, and who to call — kept together at the
          foot of the last page. "Prepared by" prints whether or not the
          template wants a signature; on its own it keeps to half the width. */}
      <div className="doc-push" style={{ breakInside: 'avoid' }}>
        <div style={{ width: showSignature ? '100%' : '50%' }}>
          <Signatures
            company={co.name}
            roles={[
              {
                role: 'Prepared by',
                who: prep?.name ?? null,
                sub: prep ? [prep.phone, prep.email].filter(Boolean).join(' | ') || null : null,
              },
              ...(showSignature ? ['Authorised signatory'] : []),
            ]}
          />
        </div>

        <div
          style={{
            marginTop: '8px',
            border: LINE,
            padding: '5px 9px',
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
            gap: '18px',
            fontSize: '8.5px',
            lineHeight: 1.45,
          }}
        >
          <span>
            This is a computer generated document and does not require a physical signature. It is a requisition, not
            a purchase order.
          </span>
          <span style={{ overflowWrap: 'anywhere' }}>
            For queries contact: <strong>{prep?.name ?? co.name}</strong>
            {[prep?.phone || co.phone, prep?.email || co.email]
              .filter(Boolean)
              .map((x) => ' | ' + x)
              .join('')}
          </span>
        </div>
      </div>
    </DocumentSheet>
  )
}
