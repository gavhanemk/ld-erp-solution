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
  NUM,
  type SheetColumn,
} from '@/components/print/StoreSheet'
import { Box, DocTable, SubLine, type DocColumn, type DocRow } from '@/components/print/doc'
import { itemShade, type ShadeFields } from '@/lib/items'

interface Owner {
  id: string
  name: string
  gstin: string | null
  pan: string | null
  phone: string | null
  billingAddress: string | null
  billingCity: string | null
  billingState: string | null
  billingStateCode: string | null
  billingPincode: string | null
}

interface Roll {
  id: string
  barcode: string
  /** Our sticker (PK-…) that went: a part sent is its cut piece. */
  packageCode: string | null
  /** The roll's own barcode: the customer's on their material, else the supplier's when it has one. */
  ownBarcode: string | null
  qty: string
  lotNo: string | null
  designNo: string | null
  grade: string
  baleNo: string | null
  partyChallanNo: string | null
  partyChallanDate: string | null
  receiptNumber: string | null
}

/**
 * What GET /inventory/job-work/:id/print returns — and POST
 * /inventory/job-work/preview, the Send out form's save run and rolled back,
 * for the preview before it saves (16 Dec 2026).
 */
export interface JobWorkChallanPrint {
  company: Record<string, string | null>
  template: { title: string; footerNote: string | null; declaration: string | null }
  challan: {
    challanNumber: string
    challanDate: string
    status: string
    process: string
    expectedBackOn: string | null
    vehicleNo: string | null
    transporter: string | null
    lrNumber: string | null
    lrDate: string | null
    eWayBillNo: string | null
    eWayBillDate: string | null
    /** Worked out and frozen when it was saved (R12): needed or not, and why. Empty on challans from before. */
    eWayRequired: boolean | null
    eWayReason: string | null
    /** The job work order it went out on (docs/15, Phase 2). */
    order: { orderNumber: string; expectedBy: string | null; operation: { name: string } | null } | null
    /** A rework challan: the first challan its goods went out on (docs/15 §9 E). */
    reworkOf?: string | null
    notes: string | null
    cancelledAt: string | null
    cancelReason: string | null
    valueApprovedAt: string | null
    closedAt: string | null
    closeReason: string | null
    jobWorker: {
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
    fromWarehouse: { name: string; address: string | null }
    /** Sent on straight from another job worker's floor. */
    fromJobWorker: {
      name: string
      gstin: string | null
      address: string | null
      city: string | null
      state: string | null
      stateCode: string | null
      pincode: string | null
    } | null
    sentBy: { name: string } | null
    cancelledBy: { name: string } | null
    valueApprovedBy: { name: string } | null
    closedBy: { name: string } | null
    so: { soNumber: string; customerPORef: string | null } | null
    mo: { moNumber: string } | null
    lines: Array<{
      id: string
      qty: string
      hsnCode: string | null
      unitRate: string | null
      declaredUnitValue: string | null
      valueSource: string | null
      gstBaseDate: string | null
      gstReturnBy: string | null
      item: { code: string; name: string; hsnCode: string | null; type?: string; uom: { symbol: string } | null } & ShadeFields
      ownership?: 'OWNED' | 'CUSTOMER_OWNED'
      ownerCustomer?: Owner | null
      size?: { code: string } | null
      rolls: Roll[]
      /** The earlier challans this line, sent on from another job worker, settles. */
      sources?: Array<{ qty: string; parentLine: { challan: { challanNumber: string; challanDate: string } } }>
    }>
  }
}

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

const ROLL_COLS: DocColumn[] = [
  { key: 'sn', head: 'S.N', width: '5%', align: 'center' },
  { key: 'sticker', head: 'Our sticker', width: '12%' },
  { key: 'barcode', head: 'Roll barcode', width: '13%' },
  { key: 'lot', head: 'Lot / batch', width: '9%' },
  { key: 'design', head: 'Design', width: '9%' },
  { key: 'grade', head: 'Grade', width: '7%', align: 'center' },
  { key: 'bale', head: 'Bale No', width: '8%', align: 'center' },
  { key: 'qty', head: 'Quantity', width: '11%', align: 'right' },
  { key: 'party', head: "Principal's challan", width: '15%' },
  { key: 'receipt', head: 'Our receipt', width: '11%' },
]

/*
 * Rule 55: a challan in three copies — the original travels with the goods to
 * the consignee (the job worker), the duplicate with the transporter, and the
 * triplicate stays with the consigner (us).
 */
export const JOB_WORK_CHALLAN_COPIES = ['Original for consignee (job worker)', 'Duplicate for transporter', 'Triplicate for consigner']

/** One year from a day: the deadline printed for a challan from before it was stored (29 Nov 2026). */
const yearOn = (d: string) => {
  const x = new Date(d)
  x.setFullYear(x.getFullYear() + 1)
  return x.toISOString()
}

const addressOf = (o: Owner) => [o.billingAddress, o.billingCity, o.billingState, o.billingPincode].filter(Boolean).join(', ')

/**
 * The delivery challan that goes with material sent to a job worker — titled
 * DELIVERY CHALLAN, as rule 55 calls it, with "Job Work — Material Sent for
 * Processing" under it so it is never taken for the sales challan (the user,
 * 29 Nov 2026).
 *
 * It names both parties with their GSTIN, the material's owner (the principal)
 * apart from both, each item with HSN, quantity and a declared value, the
 * rolls with the principal's own challan they came in on, and the section 143
 * date the material must be back by — counted from the principal's challan,
 * never reset by sending it on. The goods are not sold: no tax is charged.
 *
 * Drawn by the print page and by the Send out form's preview before it saves
 * (16 Dec 2026), so the preview is the printout.
 */
export function JobWorkChallanDocument({
  data,
  copy = JOB_WORK_CHALLAN_COPIES[0],
  options,
  printedAt = '',
}: {
  data: JobWorkChallanPrint
  /** Which copy the sheet is: the print page's picker; the first when not given. */
  copy?: string
  /** Above the sheet on the print page (the copy picker); a preview has none. */
  options?: ReactNode
  /** When it was printed, read in the browser by the print page; a preview has none. */
  printedAt?: string
}) {
  const { company, template, challan } = data
  const w = challan.jobWorker
  const interState = Boolean(company.stateCode && w.stateCode && company.stateCode !== w.stateCode)
  const workerAddress = [w.address, w.city, w.state, w.pincode].filter(Boolean).join(', ')

  // The value per unit printed: as declared when sent; a challan from before
  // 29 Nov 2026 has our own goods at what they were carried at, and a
  // customer's as not declared — never ₹0.
  const unitValue = (l: JobWorkChallanPrint['challan']['lines'][number]) =>
    l.declaredUnitValue != null
      ? Number(l.declaredUnitValue)
      : l.ownership !== 'CUSTOMER_OWNED' && l.unitRate != null && Number(l.unitRate) > 0
        ? Number(l.unitRate)
        : null
  const valueOf = (l: JobWorkChallanPrint['challan']['lines'][number]) => {
    const u = unitValue(l)
    return u == null ? null : Math.round(Number(l.qty) * u * 100) / 100
  }
  const allValued = challan.lines.every((l) => valueOf(l) != null)
  const total = challan.lines.reduce((s, l) => s + (valueOf(l) ?? 0), 0)

  // The principal: each customer whose material this is, or us.
  const owners = [...new Map(challan.lines.filter((l) => l.ownership === 'CUSTOMER_OWNED' && l.ownerCustomer).map((l) => [l.ownerCustomer!.id, l.ownerCustomer!])).values()]
  const ours = challan.lines.some((l) => l.ownership !== 'CUSTOMER_OWNED')

  // Section 143: the earliest any line must be back by, and the day it counts from.
  // A mould, die, screen or frame has a start date and no return-by (R11).
  const noDeadline = (l: JobWorkChallanPrint['challan']['lines'][number]) => !l.gstReturnBy && Boolean(l.gstBaseDate)
  const dueOf = (l: JobWorkChallanPrint['challan']['lines'][number]) => l.gstReturnBy ?? yearOn(challan.challanDate)
  const firstDue = challan.lines.filter((l) => !noDeadline(l)).map(dueOf).sort()[0] ?? null
  const tools = challan.lines.some(noDeadline)
  const capital = challan.lines.some((l) => l.item.type === 'FIXED_ASSET')

  // The principal's own challans the material came in on, each once.
  const rolls = challan.lines.flatMap((l) => l.rolls.map((r) => ({ ...r, uom: l.item.uom?.symbol ?? '' })))
  const inward = [
    ...new Map(
      rolls
        .filter((r) => r.partyChallanNo || r.receiptNumber)
        .map((r) => [`${r.partyChallanNo}|${r.receiptNumber}`, r]),
    ).values(),
  ]
  const theirBase = challan.lines
    .filter((l) => l.ownership === 'CUSTOMER_OWNED' && l.gstBaseDate)
    .map((l) => l.gstBaseDate!)
    .sort()[0]

  // Each unit on its own, never added together: "2 mtr · 80 pcs".
  const byUnit = new Map<string, number>()
  for (const l of challan.lines) byUnit.set(l.item.uom?.symbol ?? '', (byUnit.get(l.item.uom?.symbol ?? '') ?? 0) + Number(l.qty))
  const quantities = [...byUnit.entries()].map(([u, n]) => `${qty(n)}${u ? ` ${u}` : ''}`).join(' · ')

  const rows = challan.lines.map((l, i) => {
    const u = unitValue(l)
    return {
      key: l.id,
      cells: {
        sn: i + 1,
        code: <span style={CODE}>{l.item.code}</span>,
        desc: (
          <>
            <div style={{ fontWeight: 600 }}>{l.item.name}</div>
            {(itemShade(l.item) || l.size?.code) && <SubLine>{[itemShade(l.item), l.size?.code && `Size ${l.size.code}`].filter(Boolean).join(' · ')}</SubLine>}
            {l.ownership === 'CUSTOMER_OWNED' && l.ownerCustomer && <SubLine>Owner: {l.ownerCustomer.name}</SubLine>}
          </>
        ),
        hsn: <span style={{ fontSize: '9px', ...NUM }}>{l.hsnCode ?? l.item.hsnCode ?? <Dash />}</span>,
        uom: <span style={{ fontSize: '9px' }}>{l.item.uom?.symbol ?? ''}</span>,
        qty: (
          <>
            <strong>{qty(l.qty)}</strong>
            {l.rolls.length > 0 && <SubLine>{l.rolls.length} {l.rolls.length === 1 ? 'roll' : 'rolls'}</SubLine>}
          </>
        ),
        rate: u == null ? <span style={{ fontSize: '9px' }}>Not declared</span> : money(u),
        value: valueOf(l) == null ? <Dash /> : money(valueOf(l)!),
      },
    }
  })

  const rollRows: DocRow[] = rolls.map((r, i) => ({
    key: r.id,
    cells: {
      sn: i + 1,
      sticker: <span style={CODE}>{r.packageCode ?? r.barcode}</span>,
      barcode: r.ownBarcode ? <span style={CODE}>{r.ownBarcode}</span> : <Dash />,
      lot: r.lotNo ?? <Dash />,
      design: r.designNo ?? <Dash />,
      grade: r.grade === 'A' ? 'Fresh' : r.grade === 'Q' ? 'To inspect' : r.grade === 'B' ? 'B-grade' : r.grade === 'R' ? 'Rejected' : r.grade,
      bale: r.baleNo ?? <Dash />,
      qty: `${qty(r.qty)} ${r.uom}`.trim(),
      party: r.partyChallanNo ? `${r.partyChallanNo}${r.partyChallanDate ? ` · ${shortDate(r.partyChallanDate)}` : ''}` : <Dash />,
      receipt: r.receiptNumber ? <span style={{ whiteSpace: 'nowrap', ...CODE }}>{r.receiptNumber}</span> : <Dash />,
    },
  }))
  const rollMetres = rolls.reduce((t, r) => t + Number(r.qty), 0)

  // Garments in more than one size: a size grid, one row per item and colour, so the unit can count at the gate.
  const sizeCodes = [...new Set(challan.lines.filter((l) => l.size?.code).map((l) => l.size!.code))]
  const gridRows = new Map<string, { name: string; uom: string; bySize: Map<string, number> }>()
  if (sizeCodes.length > 1) {
    for (const l of challan.lines) {
      if (!l.size?.code) continue
      const key = `${l.item.code}|${l.ownership ?? ''}`
      const row = gridRows.get(key) ?? { name: [l.item.name, itemShade(l.item)].filter(Boolean).join(' · '), uom: l.item.uom?.symbol ?? '', bySize: new Map() }
      row.bySize.set(l.size.code, (row.bySize.get(l.size.code) ?? 0) + Number(l.qty))
      gridRows.set(key, row)
    }
  }
  const GRID_COLS: DocColumn[] = [
    { key: 'item', head: 'Item · colour', width: '30%' },
    ...sizeCodes.map((s) => ({ key: `s:${s}`, head: s, align: 'right' as const })),
    { key: 'total', head: 'Total', width: '10%', align: 'right' },
  ]
  const gridDocRows: DocRow[] = [...gridRows.entries()].map(([key, r]) => ({
    key,
    cells: {
      item: r.name,
      ...Object.fromEntries(sizeCodes.map((s) => [`s:${s}`, r.bySize.get(s) ? qty(r.bySize.get(s)!) : <Dash />])),
      total: <strong>{`${qty([...r.bySize.values()].reduce((t, n) => t + n, 0))} ${r.uom}`.trim()}</strong>,
    },
  }))

  // Sent on from another job worker: the unit it left, and the challans it first went out on.
  const prev = challan.fromJobWorker
  const originals = [
    ...new Map(
      challan.lines
        .flatMap((l) => l.sources ?? [])
        .map((x) => [x.parentLine.challan.challanNumber, x.parentLine.challan]),
    ).values(),
  ]
  const originalsText = originals.map((c) => `${c.challanNumber} of ${shortDate(c.challanDate)}`).join(', ')

  // The declaration, as the transaction is: our own goods sent as principal,
  // a customer's sent on by us as their job worker, or both.
  const due = longDate(firstDue)
  const theirs = owners.map((o) => `${o.name}${o.gstin ? ` (GSTIN ${o.gstin})` : ''}`).join(', ')
  const declaration =
    template.declaration ??
    [
      `Goods sent for job work (${challan.process}) to ${w.name} under section 143 of the CGST Act, 2017, read with rules 45 and 55 of the CGST Rules, 2017. This is not a supply: no GST is charged and no sale is made.`,
      prev
        ? `They are sent on straight from ${prev.name}, where they were for job work, as section 143(1)(a) and CBIC circular 38/12/2018 allow${originalsText ? `, having first gone out on our challan ${originalsText}` : ''}${owners.length ? '.' : '; the time allowed is not extended by this challan.'}`
        : '',
      owners.length
        ? `${ours ? 'Part of the goods are' : 'The goods are'} the property of ${theirs}, the principal, received by ${company.name} for job work${inward.length ? ` on their challan ${inward.map((r) => `${r.partyChallanNo ?? r.receiptNumber}${r.partyChallanDate ? ` of ${shortDate(r.partyChallanDate)}` : ''}`).join(', ')}` : ''} and sent on for processing as section 143(1)(a) allows; they remain the principal's. The time allowed runs from the principal's own challan${theirBase ? ` (${shortDate(theirBase)})` : ''} and is not extended by this challan.`
        : '',
      ours ? `${owners.length ? 'The rest are' : 'The goods are'} the property of ${company.name}, the principal.` : '',
      firstDue
        ? `They are to be returned, as processed goods or as they are, by ${due}${capital ? ' (capital goods: three years)' : ' — one year from when the principal sent them'}.`
        : '',
      tools ? 'Moulds, dies, screens and frames sent with them have no time limit for return (section 143(1), proviso).' : '',
    ]
      .filter(Boolean)
      .join(' ')

  const banner = challan.cancelledAt
    ? `CANCELLED on ${longDate(challan.cancelledAt)}${challan.cancelledBy ? ` by ${challan.cancelledBy.name}` : ''}${challan.cancelReason ? ` — ${challan.cancelReason}` : ''}. The goods did not go out on this challan.`
    : challan.status === 'PENDING_APPROVAL'
      ? 'AWAITING VALUE APPROVAL — the goods must not leave on this challan until a manager approves its value.'
      : challan.closedAt
        ? `CLOSED by hand on ${longDate(challan.closedAt)}${challan.closedBy ? ` by ${challan.closedBy.name}` : ''} — ${challan.closeReason ?? ''}. What was still out is written off as lost at ${w.name}.`
        : null

  const order = [challan.so?.soNumber, challan.mo?.moNumber].filter(Boolean).join(' · ')
  // The e-way bill: its number; without one, whether it is needed and why (R12).
  const eWay = challan.eWayBillNo
    ? `${challan.eWayBillNo}${challan.eWayBillDate ? ` · ${shortDate(challan.eWayBillDate)}` : ''}`
    : (challan.eWayReason ?? (interState ? 'Needed (inter-state)' : null))

  return (
    <StoreSheet
      company={company}
      title={template.title}
      subtitle={challan.reworkOf ? `Job Work — Rework of ${challan.reworkOf}` : 'Job Work — Material Sent for Processing'}
      number={challan.challanNumber}
      copyLabel={copy}
      dateLabel="Challan date"
      date={longDate(challan.challanDate) ?? ''}
      backHref="/inventory/job-work"
      backLabel="Job work out"
      banner={banner}
      options={options}
      party={{
        heading: 'To, the job worker (consignee)',
        name: w.name,
        lines: (
          <>
            <PartyLine label="Address-" value={workerAddress || null} />
            <PartyLine label="GST No" value={w.gstin ?? 'Unregistered'} mono={Boolean(w.gstin)} />
            <PartyLine label="Contact No" value={w.phone} mono />
            <PartyLine
              label="Place of supply"
              value={w.state ? `${w.state}${w.stateCode ? ` (${w.stateCode})` : ''}${interState ? ', inter-state' : ''}` : null}
            />
          </>
        ),
        meta: [
          ['Challan No', challan.challanNumber, true],
          ['Challan Date', shortDate(challan.challanDate), true],
          ...(challan.reworkOf ? ([['Rework of', challan.reworkOf, true]] as Array<[string, string, boolean]>) : []),
          ['Job work order', challan.order?.orderNumber ?? null, true],
          ['Purpose', order || null, true],
          ['Process', challan.order?.operation?.name ?? challan.process],
          // Operational, agreed with the job worker; apart from the GST date below.
          ['Expected back', shortDate(challan.expectedBackOn ?? challan.order?.expectedBy ?? null), true],
          // Section 143, from the principal's own challan: never moved by a later one.
          ['Return by (GST)', firstDue ? shortDate(firstDue) : 'No limit (tools, dies)', Boolean(firstDue)],
          // Rule 138: needed or not, and why, as worked out when it was saved.
          ['E-way bill', eWay, Boolean(challan.eWayBillNo)],
          ['Vehicle No', challan.vehicleNo, true],
          ['Transporter', challan.transporter],
          ['LR No', challan.lrNumber ? `${challan.lrNumber}${challan.lrDate ? ` · ${shortDate(challan.lrDate)}` : ''}` : null, true],
          ['Sent by', challan.sentBy?.name ?? null],
          ...(challan.valueApprovedBy ? ([['Value approved by', challan.valueApprovedBy.name]] as Array<[string, string]>) : []),
        ],
      }}
      bands={[
        prev
          ? {
              icon: 'truck' as const,
              label: 'Sent on from',
              body: (
                <>
                  <div>
                    <span style={{ fontSize: '11px', fontWeight: 800, textTransform: 'uppercase' }}>{prev.name}</span> — job worker · GSTIN{' '}
                    <span style={CODE}>{prev.gstin ?? 'Unregistered'}</span>
                    {prev.state ? ` · ${prev.state}${prev.stateCode ? ` (${prev.stateCode})` : ''}` : ''}
                  </div>
                  <div>
                    {[[prev.address, prev.city, prev.state, prev.pincode].filter(Boolean).join(', '), 'straight on to the next unit, not back to us', originalsText && `first sent on our challan ${originalsText}`]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </>
              ),
            }
          : {
              icon: 'truck' as const,
              label: 'Sent from',
              body: (
                <>
                  <div style={{ fontSize: '11px', fontWeight: 800, textTransform: 'uppercase' }}>{challan.fromWarehouse.name}</div>
                  {challan.fromWarehouse.address && <div style={{ marginTop: '1px' }}>{challan.fromWarehouse.address}</div>}
                </>
              ),
            },
        // The material's owner, apart from both the sender and the job worker.
        {
          label: 'Material owner',
          body: (
            <>
              {owners.map((o) => (
                <div key={o.id} style={{ marginBottom: '2px' }}>
                  <span style={{ fontSize: '11px', fontWeight: 800, textTransform: 'uppercase' }}>{o.name}</span>
                  <span>
                    {' '}
                    — principal · GSTIN <span style={CODE}>{o.gstin ?? 'Unregistered'}</span>
                    {o.billingState ? ` · ${o.billingState}${o.billingStateCode ? ` (${o.billingStateCode})` : ''}` : ''}
                  </span>
                  {addressOf(o) && <div>{addressOf(o)}</div>}
                </div>
              ))}
              {ours && (
                <div>
                  <span style={{ fontSize: '11px', fontWeight: 800, textTransform: 'uppercase' }}>{company.name}</span> — principal, our own goods
                  {company.gstin ? (
                    <>
                      {' '}
                      · GSTIN <span style={CODE}>{company.gstin}</span>
                    </>
                  ) : null}
                </div>
              )}
              {inward.length > 0 && (
                <div style={{ marginTop: '1px' }}>
                  <strong>Received from the principal on:</strong>{' '}
                  {inward
                    .map(
                      (r) =>
                        `their challan ${r.partyChallanNo ?? '—'}${r.partyChallanDate ? ` dated ${shortDate(r.partyChallanDate)}` : ''}${r.receiptNumber ? ` · our receipt ${r.receiptNumber}` : ''}`,
                    )
                    .join('; ')}
                </div>
              )}
              <div style={{ marginTop: '1px' }}>
                {owners.length
                  ? `Held by ${company.name} as job worker and sent on for processing. Not sold; ownership does not pass.`
                  : 'Sent for processing. Not sold; ownership does not pass.'}
              </div>
            </>
          ),
        },
      ]}
      columns={COLS}
      rows={rows}
      after={
        <>
          {gridDocRows.length > 0 && (
            <div style={{ marginTop: '7px' }}>
              <div style={{ fontSize: '8.5px', fontWeight: 700, letterSpacing: '.08em', textTransform: 'uppercase' }}>Size-wise</div>
              <DocTable dense columns={GRID_COLS} rows={gridDocRows} fontSize={9.5} style={{ marginTop: '2px' }} />
            </div>
          )}
          {rollRows.length > 0 && (
            <div style={{ marginTop: '7px' }}>
              <div style={{ fontSize: '8.5px', fontWeight: 700, letterSpacing: '.08em', textTransform: 'uppercase' }}>
                Rolls sent — {rolls.length} {rolls.length === 1 ? 'roll' : 'rolls'} · {qty(rollMetres)} {rolls[0]?.uom ?? ''}
              </div>
              <DocTable dense columns={ROLL_COLS} rows={rollRows} fontSize={9.5} style={{ marginTop: '2px' }} />
            </div>
          )}
          <WordsAndTotals
            left={<Note title="Note">{challan.notes || <Dash />}</Note>}
            totals={
              <TotalsBox
                rows={[
                  { label: 'Items', value: String(challan.lines.length) },
                  ...(rolls.length ? [{ label: 'Rolls', value: String(rolls.length) }] : []),
                  { label: 'Quantity', value: quantities || <Dash /> },
                ]}
                totalLabel="Declared material value"
                total={allValued ? `₹ ${money(total)}` : total > 0 ? `₹ ${money(total)} + not declared` : 'Not declared'}
              />
            }
          />
          <Box title="Declaration" style={{ marginTop: '7px' }}>
            {declaration}
          </Box>
        </>
      }
      signatures={[
        { role: `For ${company.name}`, who: challan.sentBy?.name, sub: 'Authorised signatory' },
        { role: 'Transporter', who: challan.transporter },
        { role: 'Received by job worker', who: null, sub: 'Name, signature and date' },
      ]}
      footerNote={`${template.footerNote ?? 'Delivery challan for job work under section 143 and rule 55 — not a tax invoice; no GST charged.'}${printedAt ? ` · Printed ${printedAt}` : ''}`}
    />
  )
}
