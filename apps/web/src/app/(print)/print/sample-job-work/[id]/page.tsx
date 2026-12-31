'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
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
  INK,
  MUTED,
  type SheetColumn,
} from '@/components/print/StoreSheet'
import { Box, SizePairs, SubLine } from '@/components/print/doc'
import { SmartSelect } from '@/components/ui/SmartSelect'

interface Cell {
  colour: string
  sizeId: string
  qty: number
  /** Value per piece in rupees, as given on the line when it went out. */
  value?: number
}
interface Payload {
  company: Record<string, string | null>
  template: { title: string; footerNote: string | null; declaration: string | null }
  sizes: Array<{ id: string; code: string; sequence: number }>
  job: {
    number: string
    sentOn: string
    expectedBack: string | null
    sentBy: string
    vehicleNo: string | null
    transporter: string | null
    lrNumber: string | null
    lrDate: string | null
    eWayBillNo: string | null
    eWayBillDate: string | null
    /** Worked out and frozen when it was sent (Job Work Out's rule): needed or not, and why. */
    eWayRequired: boolean | null
    eWayReason: string | null
    declaredValue: string | null
    notes: string | null
    cancelledAt: string | null
    cancelledBy: string | null
    cancelReason: string | null
    cells: Cell[]
    vendor: {
      name: string
      code: string | null
      gstin: string | null
      phone: string | null
      address: string | null
      city: string | null
      state: string | null
      stateCode: string | null
      pincode: string | null
    }
    stage: { name: string; sequence: number }
    round: {
      revision: number
      request: {
        id: string
        number: string
        title: string
        buyerStyleRef: string | null
        customer: { name: string } | null
        style: { code: string; name: string } | null
      }
    }
    returns: Array<{
      id: string
      receivedOn: string
      theirChallanNo: string | null
      noDocumentReason: string | null
      receivedBy: string
      cells: Array<{ colour: string; sizeId: string; accepted: number; rejected: number }>
    }>
  }
}

// The Job Work Out challan's own columns (print/job-work), one row a colour.
const COLS: SheetColumn[] = [
  { key: 'sn', head: 'S.N', width: '5%', align: 'center' },
  { key: 'code', head: 'Item Code', width: '12%' },
  { key: 'desc', head: 'Description of Goods', width: '31%' },
  { key: 'hsn', head: 'HSN', width: '8%', align: 'center' },
  { key: 'uom', head: 'UOM', width: '6%', align: 'center' },
  { key: 'qty', head: 'Quantity', width: '11%', align: 'right' },
  { key: 'rate', head: 'Material Unit Value', width: '13%', align: 'right' },
  { key: 'value', head: 'Value (₹)', width: '14%', align: 'right' },
]

/*
 * Rule 55: a challan in three copies — the original travels with the goods to
 * the consignee (the job worker), the duplicate with the transporter, and the
 * triplicate stays with the consigner (us).
 */
const COPIES = ['Original for consignee (job worker)', 'Duplicate for transporter', 'Triplicate for consigner']

/** One year from a day: section 143's time for inputs and semi-finished goods to come back. */
const yearOn = (d: string) => {
  const x = new Date(d)
  x.setFullYear(x.getFullYear() + 1)
  return x.toISOString()
}

/**
 * The delivery challan that goes with sample pieces to a job worker, laid out
 * as Job Work Out's (owner, 12 Dec 2026): DELIVERY CHALLAN with "Job Work —
 * Material Sent for Processing" under it, the job worker with GSTIN and place
 * of supply, the facts (sample, process, expected back, the GST return-by
 * date, the e-way bill or why none is needed, vehicle, transporter, LR), where
 * it is sent from and whose goods they are, one row a colour with its sizes
 * and declared value, and the section 143 declaration. Not a sale: no GST.
 */
export default function PrintSampleJobWork() {
  const { id } = useParams<{ id: string }>()
  const [data, setData] = useState<Payload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copy, setCopy] = useState(COPIES[0])
  // When it was printed; read in the browser.
  const [printedAt, setPrintedAt] = useState('')

  useEffect(() => {
    setPrintedAt(
      new Date().toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
    )
    api
      .get<{ data: Payload }>(`/sampling/job-work/${id}/print`)
      .then((res) => setData(res.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open that challan.'))
  }, [id])

  if (error) return <p style={{ padding: 48, color: INK }}>{error}</p>
  if (!data) return <p style={{ padding: 48, color: MUTED }}>Opening the challan…</p>

  const { company, template, job, sizes } = data
  const v = job.vendor
  const req = job.round.request
  const sizeOf = (sid: string) => sizes.find((z) => z.id === sid)
  const interState = Boolean(company.stateCode && v.stateCode && company.stateCode !== v.stateCode)
  const total = job.cells.reduce((s, c) => s + c.qty, 0)
  const declared = job.declaredValue === null ? null : Number(job.declaredValue)
  // Lines keep their own value per piece; a challan from before kept one value, each piece worth its share.
  const lined = job.cells.some((c) => c.value !== undefined)
  const perPiece = lined || declared === null || !total ? null : Math.round((declared / total) * 100) / 100

  // One row per colour: its sizes and pieces, sizes in the run's order.
  const colours = [...new Set(job.cells.map((c) => c.colour))]
  const rows = colours.map((colour, i) => {
    const cells = job.cells
      .filter((c) => c.colour === colour && c.qty > 0)
      .sort((a, b) => (sizeOf(a.sizeId)?.sequence ?? 0) - (sizeOf(b.sizeId)?.sequence ?? 0))
    const pieces = cells.reduce((s, c) => s + c.qty, 0)
    // One value per piece across the colour's sizes, or "By size" with each size's value in its line.
    const rates = [...new Set(cells.map((c) => c.value ?? 0))]
    const oneRate = rates.length === 1 ? rates[0] : null
    const colourValue = Math.round(cells.reduce((s, c) => s + c.qty * (c.value ?? 0), 0) * 100) / 100
    const sizePair = (c: Cell) => ({
      code: sizeOf(c.sizeId)?.code ?? '?',
      qty: c.qty,
      note: lined && oneRate === null ? `@ ${money(c.value ?? 0)}` : undefined,
    })
    return {
      key: colour,
      cells: {
        sn: i + 1,
        code: req.style ? <span style={CODE}>{req.style.code}</span> : <Dash />,
        desc: (
          <>
            <div style={{ fontWeight: 600 }}>
              Sample garments{req.style ? ` · ${req.style.name}` : ''} · {colour}
            </div>
            <SubLine>
              <SizePairs pairs={cells.map(sizePair)} />
            </SubLine>
            <SubLine>
              For {job.stage.name.toLowerCase()} · {req.number} round {job.round.revision}
            </SubLine>
          </>
        ),
        hsn: <Dash />,
        uom: <span style={{ fontSize: '9px' }}>pcs</span>,
        qty: <strong>{qty(pieces)}</strong>,
        rate: lined ? (
          oneRate === null ? (
            <span style={{ fontSize: '9px' }}>By size</span>
          ) : (
            money(oneRate)
          )
        ) : perPiece === null ? (
          <span style={{ fontSize: '9px' }}>No commercial value</span>
        ) : (
          money(perPiece)
        ),
        value: lined ? money(colourValue) : perPiece === null ? <Dash /> : money(Math.round(perPiece * pieces * 100) / 100),
      },
    }
  })

  // Accounted for: back accepted, or rejected (spoilt or not returned).
  const settled = job.returns.flatMap((r) => r.cells).reduce((s, c) => s + c.accepted + c.rejected, 0)
  // Section 143: samples are semi-finished goods, to be back within a year of going out.
  const returnBy = yearOn(job.sentOn)
  // The e-way bill: its number; without one, whether it is needed and why.
  const eWay = job.eWayBillNo
    ? `${job.eWayBillNo}${job.eWayBillDate ? ` · ${shortDate(job.eWayBillDate)}` : ''}`
    : (job.eWayReason ?? (interState ? 'Needed (inter-state)' : null))
  const declaration =
    template.declaration ??
    [
      `Goods sent for job work (${job.stage.name.toLowerCase()}) to ${v.name} under section 143 of the CGST Act, 2017, read with rules 45 and 55 of the CGST Rules, 2017. This is not a supply: no GST is charged and no sale is made.`,
      `They are sample garments for ${req.number}, the property of ${company.name}, the principal.`,
      `They are to be returned, as processed goods or as they are, by ${longDate(returnBy)} — one year from when the principal sent them.`,
    ].join(' ')

  return (
    <StoreSheet
      company={company}
      title={template.title}
      subtitle="Job Work — Material Sent for Processing"
      number={job.number}
      copyLabel={copy}
      dateLabel="Challan date"
      date={longDate(job.sentOn) ?? ''}
      backHref={`/sampling/requests/${req.number}?step=Making`}
      backLabel={req.number}
      banner={
        job.cancelledAt
          ? `CANCELLED on ${longDate(job.cancelledAt)}${job.cancelledBy ? ` by ${job.cancelledBy}` : ''}${job.cancelReason ? ` — ${job.cancelReason}` : ''}. The pieces did not go out on this challan.`
          : null
      }
      options={
        <label>
          Copy
          <SmartSelect value={copy} onChange={(e) => setCopy(e.target.value)}>
            {COPIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </SmartSelect>
        </label>
      }
      party={{
        heading: 'To, the job worker (consignee)',
        name: v.name,
        lines: (
          <>
            <PartyLine label="Address-" value={[v.address, v.city, v.state, v.pincode].filter(Boolean).join(', ') || null} />
            <PartyLine label="GST No" value={v.gstin ?? 'Unregistered'} mono={Boolean(v.gstin)} />
            <PartyLine label="Contact No" value={v.phone} mono />
            <PartyLine
              label="Place of supply"
              value={v.state ? `${v.state}${v.stateCode ? ` (${v.stateCode})` : ''}${interState ? ', inter-state' : ''}` : null}
            />
          </>
        ),
        meta: [
          ['Challan No', job.number, true],
          ['Challan Date', shortDate(job.sentOn), true],
          ['For sample', `${req.number} · round ${job.round.revision}`, true],
          ...(req.customer?.name ? ([['Buyer', req.customer.name]] as Array<[string, string]>) : []),
          ...(req.buyerStyleRef ? ([['Buyer style', req.buyerStyleRef]] as Array<[string, string]>) : []),
          ['Process', job.stage.name],
          // Operational, agreed with the job worker; apart from the GST date below.
          ['Expected back', shortDate(job.expectedBack), true],
          // Section 143: within a year of going out.
          ['Return by (GST)', shortDate(returnBy), true],
          ['E-way bill', eWay, Boolean(job.eWayBillNo)],
          ['Vehicle No', job.vehicleNo, true],
          ['Transporter', job.transporter],
          ['LR No', job.lrNumber ? `${job.lrNumber}${job.lrDate ? ` · ${shortDate(job.lrDate)}` : ''}` : null, true],
          ['Sent by', job.sentBy],
        ],
      }}
      bands={[
        {
          icon: 'truck' as const,
          label: 'Sent from',
          body: (
            <>
              <div style={{ fontSize: '11px', fontWeight: 800, textTransform: 'uppercase' }}>Sampling room</div>
              {company.address && <div style={{ marginTop: '1px' }}>{company.address}</div>}
            </>
          ),
        },
        {
          label: 'Material owner',
          body: (
            <>
              <div>
                <span style={{ fontSize: '11px', fontWeight: 800, textTransform: 'uppercase' }}>{company.name}</span> — principal, our own goods
                {company.gstin ? (
                  <>
                    {' '}
                    · GSTIN <span style={CODE}>{company.gstin}</span>
                  </>
                ) : null}
              </div>
              <div style={{ marginTop: '1px' }}>Sample garments sent for processing. Not sold; ownership does not pass.</div>
            </>
          ),
        },
      ]}
      columns={COLS}
      rows={rows}
      after={
        <>
          <WordsAndTotals
            left={
              <>
                <Note title="Note">{job.notes || <Dash />}</Note>
                {job.returns.length > 0 && (
                  <Note title="Back from the job worker">
                    {job.returns.map((r) => {
                      const ok = r.cells.reduce((s, c) => s + c.accepted, 0)
                      const bad = r.cells.reduce((s, c) => s + c.rejected, 0)
                      return (
                        <div key={r.id}>
                          Back {longDate(r.receivedOn)}: {ok} received{bad ? `, ${bad} rejected` : ''}
                          {r.theirChallanNo
                            ? ` · their challan ${r.theirChallanNo}`
                            : r.noDocumentReason
                              ? ` · no document: ${r.noDocumentReason}`
                              : ''}{' '}
                          · {r.receivedBy}
                        </div>
                      )
                    })}
                  </Note>
                )}
              </>
            }
            totals={
              <TotalsBox
                rows={[
                  { label: 'Items', value: String(colours.length) },
                  { label: 'Quantity', value: `${qty(total)} pcs` },
                  ...(settled ? [{ label: 'Accounted for', value: `${qty(settled)} pcs` }] : []),
                ]}
                totalLabel="Declared material value"
                total={declared === null ? 'No commercial value' : `₹ ${money(declared)}`}
              />
            }
          />
          <Box title="Declaration" style={{ marginTop: '7px' }}>
            {declaration}
          </Box>
        </>
      }
      signatures={[
        { role: `For ${company.name}`, who: job.sentBy, sub: 'Authorised signatory' },
        { role: 'Transporter', who: job.transporter },
        { role: 'Received by job worker', who: null, sub: 'Name, signature and date' },
      ]}
      footerNote={`${template.footerNote ?? 'Delivery challan for job work under section 143 and rule 55 — not a tax invoice; no GST charged.'}${printedAt ? ` · Printed ${printedAt}` : ''}`}
    />
  )
}
