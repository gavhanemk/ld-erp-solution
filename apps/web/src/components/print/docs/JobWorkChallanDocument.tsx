'use client'

import type { CSSProperties, ReactNode } from 'react'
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
  /** How it went (1 Jan 2027): scanned, or by hand with its reason; empty on challans from before. */
  scanned?: boolean | null
  manualReason?: string | null
  /** Sent ahead of older rolls on the rack: the store manager's reason (FIFO). */
  fifoReason?: string | null
}

/** Sent, Partially received, Received, Short received: worked out from the receipts against it (1 Jan 2027). */
type TrackStatus = 'SENT' | 'PARTLY_RECEIVED' | 'RECEIVED' | 'SHORT_RECEIVED'

interface Tracking {
  status: TrackStatus
  receipts: Array<{ id: string; number: string; date: string; theirChallanNo: string | null; theirChallanDate: string | null; settlement: boolean }>
  onward: Array<{ number: string; date: string }>
  lines: Array<{ lineId: string; sent: number; received: number; short: number; sentOn: number; pending: number; status: TrackStatus }>
  stickers: Array<{ rollId: string; sent: number; received: number; short: number; pending: number; status: TrackStatus; sentOnTo: string | null; receipts: string[]; theirRefs: string[] }>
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
      /** Stock kept on stickers that went with none: why (1 Jan 2027). */
      manualReason?: string | null
      rolls: Roll[]
      /** The earlier challans this line, sent on from another job worker, settles. */
      sources?: Array<{ qty: string; parentLine: { challan: { challanNumber: string; challanDate: string } } }>
    }>
    /** What has come back against it; none while nothing has (1 Jan 2027). */
    tracking?: Tracking | null
  }
}

/*
 * Rule 55: a challan in three copies — the original travels with the goods to
 * the consignee (the job worker), the duplicate with the transporter, and the
 * triplicate stays with the consigner (us).
 */
export const JOB_WORK_CHALLAN_COPIES = ['Original for consignee (job worker)', 'Duplicate for transporter', 'Triplicate for consigner']

const STATUS_WORDS: Record<TrackStatus, string> = {
  SENT: 'Sent',
  PARTLY_RECEIVED: 'Partially received',
  RECEIVED: 'Received',
  SHORT_RECEIVED: 'Short received',
}

/** One year from a day: the deadline printed for a challan from before it was stored (29 Nov 2026). */
const yearOn = (d: string) => {
  const x = new Date(d)
  x.setFullYear(x.getFullYear() + 1)
  return x.toISOString()
}

const addressOf = (o: Owner) => [o.billingAddress, o.billingCity, o.billingState, o.billingPincode].filter(Boolean).join(', ')

/** A sticker code, a barcode, a lot: on one line, never broken in the middle (1 Jan 2027: readable at the gate). */
const CODE_CELL: CSSProperties = { ...CODE, whiteSpace: 'nowrap', fontSize: '9px' }
const code = (v: string | null | undefined) => (v ? <span style={CODE_CELL}>{v}</span> : <Dash />)

/** A small heading over a table of its own, with a line of facts after it. */
function SectionHead({ children }: { children: ReactNode }) {
  return <div style={{ fontSize: '8.5px', fontWeight: 700, letterSpacing: '.08em', textTransform: 'uppercase', marginTop: '8px' }}>{children}</div>
}

/** Label and value side by side, in a grid of three: the dispatch details. */
function Facts({ items }: { items: Array<[string, ReactNode, { mono?: boolean; wide?: boolean }?] | null | false> }) {
  const shown = items.filter(Boolean) as Array<[string, ReactNode, { mono?: boolean; wide?: boolean }?]>
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', columnGap: '14px', rowGap: '1px', marginTop: '2px' }}>
      {shown.map(([label, value, o]) => (
        <div key={label} style={{ gridColumn: o?.wide ? 'span 3' : typeof value === 'string' && label.length + value.length > 30 ? 'span 2' : undefined, minWidth: 0 }}>
          <span style={{ fontWeight: 700 }}>{label}:</span>{' '}
          <span style={o?.mono && value ? CODE : undefined}>{value || value === 0 ? value : <Dash />}</span>
        </div>
      ))}
    </div>
  )
}

/** A column only when something in it: no column of dashes (1 Jan 2027). */
const some = (v: unknown) => v != null && v !== '' && v !== false

/** A code column's share of the row, from its longest value: wide enough to stay on one line. */
const codeWeight = (values: Array<string | null | undefined>, min: number) => Math.max(min, ...values.map((v) => (v ?? '').length * 0.82 + 1.5))

/**
 * The delivery challan that goes with material sent to a job worker — titled
 * DELIVERY CHALLAN, as rule 55 calls it, with "Job Work — Material Sent for
 * Processing" under it so it is never taken for the sales challan (the user,
 * 29 Nov 2026).
 *
 * It names both parties with their GSTIN, the material's owner (the principal)
 * apart from both, each item with HSN, quantity and a declared value, the
 * stickers that went — each as scanned or sent by hand with its reason — and
 * the section 143 date the material must be back by, counted from the
 * principal's challan, never reset by sending it on. The goods are not sold:
 * no tax is charged.
 *
 * Laid out again on 1 Jan 2027, the same sheet made easier to read: the number
 * and date beside the title, the job work facts beside the job worker, the
 * dispatch details together in one band, whose material it is said first,
 * sticker codes on one line with no empty columns, and — once anything has come
 * back — what is received, short and still pending, line by line and sticker by
 * sticker, with the receipts it came back on. The declaration reads as points;
 * its wording is the same.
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
  const track = challan.tracking ?? null
  const interState = Boolean(company.stateCode && w.stateCode && company.stateCode !== w.stateCode)
  const workerAddress = [w.address, w.city, w.state, w.pincode].filter(Boolean).join(', ')
  type Line = JobWorkChallanPrint['challan']['lines'][number]

  // The value per unit printed: as declared when sent; a challan from before
  // 29 Nov 2026 has our own goods at what they were carried at, and a
  // customer's as not declared — never ₹0.
  const unitValue = (l: Line) =>
    l.declaredUnitValue != null
      ? Number(l.declaredUnitValue)
      : l.ownership !== 'CUSTOMER_OWNED' && l.unitRate != null && Number(l.unitRate) > 0
        ? Number(l.unitRate)
        : null
  const valueOf = (l: Line) => {
    const u = unitValue(l)
    return u == null ? null : Math.round(Number(l.qty) * u * 100) / 100
  }
  const allValued = challan.lines.every((l) => valueOf(l) != null)
  const total = challan.lines.reduce((s, l) => s + (valueOf(l) ?? 0), 0)

  // The principal: each customer whose material this is, or us — or both.
  const owners = [...new Map(challan.lines.filter((l) => l.ownership === 'CUSTOMER_OWNED' && l.ownerCustomer).map((l) => [l.ownerCustomer!.id, l.ownerCustomer!])).values()]
  const ours = challan.lines.some((l) => l.ownership !== 'CUSTOMER_OWNED')
  const whose = owners.length && ours ? "Mixed — the customer's and our own" : owners.length ? "Customer's material" : 'Our own material'

  // Section 143: the earliest any line must be back by, and the day it counts from.
  // A mould, die, screen or frame has a start date and no return-by (R11).
  const noDeadline = (l: Line) => !l.gstReturnBy && Boolean(l.gstBaseDate)
  const dueOf = (l: Line) => l.gstReturnBy ?? yearOn(challan.challanDate)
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

  // How each line went: its stickers scanned or by hand (the reason is with each sticker below), and stock on
  // stickers sent with none, with its reason.
  const issuedOf = (l: Line) => {
    const scanned = l.rolls.filter((r) => r.scanned === true).length
    const byHand = l.rolls.filter((r) => r.scanned === false).length
    const unit = (n: number) => `${n} ${n === 1 ? 'roll' : 'rolls'}`
    return [
      scanned ? `Scanned: ${unit(scanned)}` : null,
      byHand ? `By hand: ${unit(byHand)}` : null,
      l.manualReason ? `Without scanning — ${l.manualReason}` : null,
    ]
      .filter(Boolean)
      .join(' · ')
  }

  const COLS: SheetColumn[] = [
    { key: 'sn', head: 'S.N', width: '4%', align: 'center' },
    { key: 'code', head: 'Item Code', width: '13%' },
    { key: 'desc', head: 'Description of Goods', width: '33%' },
    { key: 'hsn', head: 'HSN', width: '7%', align: 'center' },
    { key: 'uom', head: 'UOM', width: '6%', align: 'center' },
    { key: 'qty', head: 'Quantity', width: '11%', align: 'right' },
    { key: 'rate', head: 'Unit Value (₹)', width: '12%', align: 'right' },
    { key: 'value', head: 'Total Value (₹)', width: '14%', align: 'right' },
  ]
  const rows = challan.lines.map((l, i) => {
    const u = unitValue(l)
    const issued = issuedOf(l)
    return {
      key: l.id,
      cells: {
        sn: i + 1,
        code: <span style={{ ...CODE, overflowWrap: 'normal', wordBreak: 'normal' }}>{l.item.code}</span>,
        desc: (
          <>
            <div style={{ fontWeight: 600 }}>{l.item.name}</div>
            {(itemShade(l.item) || l.size?.code) && <SubLine>{[itemShade(l.item), l.size?.code && `Size ${l.size.code}`].filter(Boolean).join(' · ')}</SubLine>}
            {l.ownership === 'CUSTOMER_OWNED' && l.ownerCustomer && <SubLine>Owner: {l.ownerCustomer.name}</SubLine>}
            {issued && <SubLine>{issued}</SubLine>}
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

  // The stickers that went, with only the columns that say something. The principal's challan and our receipt
  // are in the ownership band when every roll came in on the same one; here only when they differ.
  const stickerOf = (r: Roll) => r.packageCode ?? r.barcode
  const barcodeOf = (r: Roll) => (r.ownBarcode && r.ownBarcode !== stickerOf(r) ? r.ownBarcode : null)
  const mixedInward = inward.length > 1
  const showRoll = {
    barcode: rolls.some((r) => barcodeOf(r)),
    lot: rolls.some((r) => some(r.lotNo)),
    design: rolls.some((r) => some(r.designNo)),
    bale: rolls.some((r) => some(r.baleNo)),
    issued: rolls.some((r) => r.scanned != null || some(r.fifoReason)),
    party: mixedInward && rolls.some((r) => some(r.partyChallanNo)),
    receipt: mixedInward && rolls.some((r) => some(r.receiptNumber)),
  }
  const gradeWords = (g: string) => (g === 'A' ? 'Fresh' : g === 'Q' ? 'To inspect' : g === 'B' ? 'B-grade' : g === 'R' ? 'Rejected' : g)
  const ROLL_COLS: DocColumn[] = [
    { key: 'sn', head: 'S.N', width: '4%', align: 'center' },
    { key: 'sticker', head: 'Sticker code', weight: codeWeight(rolls.map(stickerOf), 12) },
    showRoll.barcode && { key: 'barcode', head: 'Barcode', weight: codeWeight(rolls.map(barcodeOf), 10) },
    showRoll.lot && { key: 'lot', head: 'Lot / Batch', weight: codeWeight(rolls.map((r) => r.lotNo), 8) },
    showRoll.design && { key: 'design', head: 'Design', weight: 8 },
    { key: 'grade', head: 'Grade', weight: 6.5, align: 'center' },
    showRoll.bale && { key: 'bale', head: 'Bale No', weight: 6.5, align: 'center' },
    { key: 'qty', head: 'Quantity', weight: 9, align: 'right' },
    showRoll.issued && { key: 'issued', head: 'Issued', weight: 13 },
    showRoll.party && { key: 'party', head: "Principal's challan", weight: 13 },
    showRoll.receipt && { key: 'receipt', head: 'Our receipt', weight: codeWeight(rolls.map((r) => r.receiptNumber), 9) },
  ].filter(Boolean) as DocColumn[]
  const rollRows: DocRow[] = rolls.map((r, i) => ({
    key: r.id,
    cells: {
      sn: i + 1,
      sticker: <span style={{ ...CODE_CELL, fontWeight: 700 }}>{stickerOf(r)}</span>,
      barcode: code(barcodeOf(r)),
      lot: code(r.lotNo),
      design: r.designNo ?? <Dash />,
      grade: gradeWords(r.grade),
      bale: r.baleNo ?? <Dash />,
      qty: <span style={{ whiteSpace: 'nowrap' }}>{`${qty(r.qty)} ${r.uom}`.trim()}</span>,
      issued: (
        <>
          {r.scanned != null ? <div>{r.scanned ? 'Scanned' : 'By hand'}</div> : !r.fifoReason && <Dash />}
          {r.scanned === false && r.manualReason && <SubLine>{r.manualReason}</SubLine>}
          {r.fifoReason && <SubLine style={r.scanned == null ? { marginTop: 0 } : undefined}>Ahead of older rolls: {r.fifoReason}</SubLine>}
        </>
      ),
      party: r.partyChallanNo ? `${r.partyChallanNo}${r.partyChallanDate ? ` · ${shortDate(r.partyChallanDate)}` : ''}` : <Dash />,
      receipt: code(r.receiptNumber),
    },
  }))
  const rollQty = [...new Set(rolls.map((r) => r.uom))].map((u) => `${qty(rolls.filter((r) => r.uom === u).reduce((t, r) => t + Number(r.qty), 0))}${u ? ` ${u}` : ''}`).join(' · ')
  const scannedCount = rolls.filter((r) => r.scanned === true).length
  const byHandCount = rolls.filter((r) => r.scanned === false).length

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

  // What has come back: line by line, then sticker by sticker, with the receipts it came back on.
  const lineById = new Map(challan.lines.map((l) => [l.id, l]))
  const anySentOn = Boolean(track?.lines.some((t) => t.sentOn > 0))
  const TRACK_COLS: DocColumn[] = [
    { key: 'sn', head: 'S.N', width: '4%', align: 'center' },
    { key: 'item', head: 'Item', weight: 27 },
    { key: 'uom', head: 'UOM', weight: 5, align: 'center' },
    { key: 'sent', head: 'Sent', weight: 9, align: 'right' },
    { key: 'received', head: 'Received', weight: 9, align: 'right' },
    { key: 'short', head: 'Short received', weight: 9, align: 'right' },
    anySentOn && { key: 'sentOn', head: 'Sent on', weight: 8, align: 'right' },
    { key: 'pending', head: 'Pending', weight: 9, align: 'right' },
    { key: 'status', head: 'Status', weight: 13 },
  ].filter(Boolean) as DocColumn[]
  const nought = (n: number) => (n > 0.0005 ? qty(n) : <Dash />)
  const trackRows: DocRow[] = (track?.lines ?? []).map((t, i) => {
    const l = lineById.get(t.lineId)
    return {
      key: t.lineId,
      cells: {
        sn: i + 1,
        item: (
          <>
            <div style={{ fontWeight: 600 }}>{l?.item.name ?? ''}</div>
            <SubLine>
              <span style={CODE}>{l?.item.code}</span>
              {l && itemShade(l.item) ? ` · ${itemShade(l.item)}` : ''}
              {l?.size?.code ? ` · Size ${l.size.code}` : ''}
            </SubLine>
          </>
        ),
        uom: <span style={{ fontSize: '9px' }}>{l?.item.uom?.symbol ?? ''}</span>,
        sent: qty(t.sent),
        received: nought(t.received),
        short: nought(t.short),
        sentOn: nought(t.sentOn),
        pending: <strong>{nought(t.pending)}</strong>,
        status: STATUS_WORDS[t.status],
      },
    }
  })
  const rollById = new Map(rolls.map((r) => [r.id, r]))
  const stickerTrack = (track?.stickers ?? []).filter((s) => rollById.has(s.rollId))
  const STICKER_TRACK_COLS: DocColumn[] = [
    { key: 'sn', head: 'S.N', width: '4%', align: 'center' },
    { key: 'sticker', head: 'Sticker code', weight: codeWeight(rolls.map(stickerOf), 12) },
    { key: 'sent', head: 'Sent', weight: 8, align: 'right' },
    { key: 'received', head: 'Received', weight: 8, align: 'right' },
    { key: 'short', head: 'Short', weight: 7, align: 'right' },
    { key: 'pending', head: 'Pending', weight: 8, align: 'right' },
    { key: 'status', head: 'Status', weight: 12 },
    { key: 'receipt', head: 'Return receipt', weight: codeWeight(stickerTrack.flatMap((s) => s.receipts), 11) },
    { key: 'their', head: 'Job worker ref', weight: 11 },
  ]
  const stickerTrackRows: DocRow[] = stickerTrack.map((s, i) => {
    const r = rollById.get(s.rollId)!
    return {
      key: s.rollId,
      cells: {
        sn: i + 1,
        sticker: <span style={{ ...CODE_CELL, fontWeight: 700 }}>{stickerOf(r)}</span>,
        sent: <span style={{ whiteSpace: 'nowrap' }}>{`${qty(s.sent)} ${r.uom}`.trim()}</span>,
        received: nought(s.received),
        short: nought(s.short),
        pending: <strong>{nought(s.pending)}</strong>,
        status: s.sentOnTo ? `Sent on — ${s.sentOnTo}` : STATUS_WORDS[s.status],
        receipt: s.receipts.length ? (
          <div style={{ display: 'grid', gap: '1px' }}>
            {s.receipts.map((n) => (
              <span key={n} style={CODE_CELL}>
                {n}
              </span>
            ))}
          </div>
        ) : (
          <Dash />
        ),
        their: s.theirRefs.length ? s.theirRefs.join(', ') : <Dash />,
      },
    }
  })
  const receiptsText = (track?.receipts ?? [])
    .map((r) => `${r.number} of ${shortDate(r.date)}${r.settlement ? ' (settlement)' : ''}${r.theirChallanNo ? ` — their challan ${r.theirChallanNo}${r.theirChallanDate ? ` of ${shortDate(r.theirChallanDate)}` : ''}` : ''}`)
    .join('; ')
  const onwardText = (track?.onward ?? []).map((o) => `${o.number} of ${shortDate(o.date)}`).join(', ')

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
  // a customer's sent on by us as their job worker, or both. The same wording
  // as before, one point to a line (1 Jan 2027). A wording set in Settings
  // prints as it was written.
  const due = longDate(firstDue)
  const theirs = owners.map((o) => `${o.name}${o.gstin ? ` (GSTIN ${o.gstin})` : ''}`).join(', ')
  const points = [
    `Goods sent for job work (${challan.process}) to ${w.name} under section 143 of the CGST Act, 2017, read with rules 45 and 55 of the CGST Rules, 2017.`,
    'This is not a supply: no GST is charged and no sale is made.',
    prev
      ? `They are sent on straight from ${prev.name}, where they were for job work, as section 143(1)(a) and CBIC circular 38/12/2018 allow${originalsText ? `, having first gone out on our challan ${originalsText}` : ''}${owners.length ? '.' : '; the time allowed is not extended by this challan.'}`
      : '',
    owners.length
      ? `${ours ? 'Part of the goods are' : 'The goods are'} the property of ${theirs}, the principal, received by ${company.name} for job work${inward.length ? ` on their challan ${inward.map((r) => `${r.partyChallanNo ?? r.receiptNumber}${r.partyChallanDate ? ` of ${shortDate(r.partyChallanDate)}` : ''}`).join(', ')}` : ''} and sent on for processing as section 143(1)(a) allows; they remain the principal's. The time allowed runs from the principal's own challan${theirBase ? ` (${shortDate(theirBase)})` : ''} and is not extended by this challan.`
      : '',
    ours ? `${owners.length ? 'The rest are' : 'The goods are'} the property of ${company.name}, the principal.` : '',
    firstDue ? `They are to be returned, as processed goods or as they are, by ${due}${capital ? ' (capital goods: three years)' : ' — one year from when the principal sent them'}.` : '',
    tools ? 'Moulds, dies, screens and frames sent with them have no time limit for return (section 143(1), proviso).' : '',
  ].filter(Boolean)

  const banner = challan.cancelledAt
    ? `CANCELLED on ${longDate(challan.cancelledAt)}${challan.cancelledBy ? ` by ${challan.cancelledBy.name}` : ''}${challan.cancelReason ? ` — ${challan.cancelReason}` : ''}. The goods did not go out on this challan.`
    : challan.status === 'PENDING_APPROVAL'
      ? 'AWAITING VALUE APPROVAL — the goods must not leave on this challan until a manager approves its value.'
      : challan.closedAt
        ? `CLOSED by hand on ${longDate(challan.closedAt)}${challan.closedBy ? ` by ${challan.closedBy.name}` : ''} — ${challan.closeReason ?? ''}. What was still out is written off as lost at ${w.name}.`
        : null

  const order = [challan.mo?.moNumber, challan.so?.soNumber].filter(Boolean).join(' · ')
  // The e-way bill: its number; without one, whether it is needed and why (R12).
  const eWay = challan.eWayBillNo
    ? `${challan.eWayBillNo}${challan.eWayBillDate ? ` · ${shortDate(challan.eWayBillDate)}` : ''}`
    : (challan.eWayReason ?? (interState ? 'Needed (inter-state)' : null))
  const status = challan.cancelledAt
    ? 'Cancelled'
    : challan.status === 'PENDING_APPROVAL'
      ? 'Awaiting value approval'
      : STATUS_WORDS[track?.status ?? 'SENT']

  const bold: CSSProperties = { fontSize: '11px', fontWeight: 800, textTransform: 'uppercase' }

  return (
    <StoreSheet
      company={company}
      title={template.title}
      subtitle={challan.reworkOf ? `Job Work — Rework of ${challan.reworkOf}` : 'Job Work — Material Sent for Processing'}
      number={challan.challanNumber}
      numberInTitle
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
        // The job work itself beside the job worker; how it travels is in the Dispatch band below.
        meta: [
          ...(challan.reworkOf ? ([['Rework of', challan.reworkOf, true]] as Array<[string, string, boolean]>) : []),
          ['Job work order', challan.order?.orderNumber ?? null, true],
          ['Against', order || null, true],
          ['Process', challan.order?.operation?.name ?? challan.process],
          // Operational, agreed with the job worker; apart from the GST date below.
          ['Expected back', shortDate(challan.expectedBackOn ?? challan.order?.expectedBy ?? null), true],
          // Section 143, from the principal's own challan: never moved by a later one.
          ['Return by (GST)', firstDue ? shortDate(firstDue) : 'No limit (tools, dies)', Boolean(firstDue)],
          ['Status', status],
        ],
      }}
      bands={[
        {
          label: prev ? 'Dispatch — sent on' : 'Dispatch',
          body: (
            <>
              {prev ? (
                <>
                  <div>
                    <span style={bold}>{prev.name}</span> — job worker · GSTIN <span style={CODE}>{prev.gstin ?? 'Unregistered'}</span>
                    {prev.state ? ` · ${prev.state}${prev.stateCode ? ` (${prev.stateCode})` : ''}` : ''}
                  </div>
                  <div>
                    {[[prev.address, prev.city, prev.state, prev.pincode].filter(Boolean).join(', '), 'straight on to the next unit, not back to us', originalsText && `first sent on our challan ${originalsText}`]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </>
              ) : (
                <div>
                  <span style={{ fontWeight: 700 }}>From:</span> <span style={bold}>{challan.fromWarehouse.name}</span>
                  {challan.fromWarehouse.address ? ` — ${challan.fromWarehouse.address}` : ''}
                </div>
              )}
              <Facts
                items={[
                  ['Vehicle No', challan.vehicleNo, { mono: true }],
                  ['Transporter', challan.transporter],
                  ['LR No', challan.lrNumber ? `${challan.lrNumber}${challan.lrDate ? ` · ${shortDate(challan.lrDate)}` : ''}` : null, { mono: true }],
                  // Rule 138: needed or not, and why, as worked out when it was saved.
                  ['E-way bill', eWay, { mono: Boolean(challan.eWayBillNo), wide: !challan.eWayBillNo && (eWay ?? '').length > 34 }],
                  ['Sent by', challan.sentBy?.name ?? null],
                  challan.valueApprovedBy ? ['Value approved by', challan.valueApprovedBy.name] : null,
                ]}
              />
            </>
          ),
        },
        // Whose material it is, said first, apart from both the sender and the job worker.
        {
          label: 'Material owner',
          body: (
            <>
              <div style={{ fontWeight: 700 }}>{whose}</div>
              {owners.map((o) => (
                <div key={o.id} style={{ marginTop: '1px' }}>
                  <span style={bold}>{o.name}</span>
                  <span>
                    {' '}
                    — principal · GSTIN <span style={CODE}>{o.gstin ?? 'Unregistered'}</span>
                    {o.billingState ? ` · ${o.billingState}${o.billingStateCode ? ` (${o.billingStateCode})` : ''}` : ''}
                  </span>
                  {addressOf(o) && <div>{addressOf(o)}</div>}
                </div>
              ))}
              {ours && (
                <div style={{ marginTop: '1px' }}>
                  <span style={bold}>{company.name}</span> — principal, our own goods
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
                  : 'Sent for processing only. Not sold; ownership does not pass.'}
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
            <>
              <SectionHead>Size-wise</SectionHead>
              <DocTable dense columns={GRID_COLS} rows={gridDocRows} fontSize={9.5} style={{ marginTop: '2px' }} />
            </>
          )}
          {rollRows.length > 0 && (
            <>
              <SectionHead>
                Stickers sent — {rolls.length} {rolls.length === 1 ? 'roll' : 'rolls'} · {rollQty}
                {scannedCount || byHandCount ? ` · ${[scannedCount && `${scannedCount} scanned`, byHandCount && `${byHandCount} by hand`].filter(Boolean).join(', ')}` : ''}
              </SectionHead>
              <DocTable dense columns={ROLL_COLS} rows={rollRows} fontSize={9.5} style={{ marginTop: '2px' }} />
            </>
          )}
          {track && trackRows.length > 0 && (
            <div style={{ breakInside: 'avoid' }}>
              <SectionHead>Return status — {STATUS_WORDS[track.status]}</SectionHead>
              <DocTable dense columns={TRACK_COLS} rows={trackRows} fontSize={9.5} style={{ marginTop: '2px' }} />
              <div style={{ fontSize: '9px', lineHeight: 1.5, marginTop: '2px' }}>
                {receiptsText && (
                  <div>
                    <strong>Return receipts:</strong> {receiptsText}
                  </div>
                )}
                {onwardText && (
                  <div>
                    <strong>Sent on to another job worker on:</strong> {onwardText}
                  </div>
                )}
                <div>
                  Received is what came back as itself or was used in the goods that came back. Short received is process loss, damage or loss at the job
                  worker, and what came back less than it went. Pending is still with them.
                </div>
              </div>
            </div>
          )}
          {track && stickerTrackRows.length > 0 && (
            <>
              <SectionHead>Sticker-wise return</SectionHead>
              <DocTable dense columns={STICKER_TRACK_COLS} rows={stickerTrackRows} fontSize={9.5} style={{ marginTop: '2px' }} />
            </>
          )}
          <WordsAndTotals
            left={<Note title="Note">{challan.notes || <Dash />}</Note>}
            totals={
              <TotalsBox
                rows={[
                  { label: 'Total items', value: String(challan.lines.length) },
                  ...(rolls.length ? [{ label: 'Total rolls / stickers', value: String(rolls.length) }] : []),
                  { label: 'Total quantity', value: quantities || <Dash /> },
                ]}
                totalLabel="Declared material value"
                total={allValued ? `₹ ${money(total)}` : total > 0 ? `₹ ${money(total)} + not declared` : 'Not declared'}
              />
            }
          />
        </>
      }
      beforeSignatures={
        <Box title="Declaration" style={{ marginTop: '7px' }}>
          {template.declaration ? (
            template.declaration
          ) : (
            <ol style={{ margin: 0, paddingLeft: '15px', listStyle: 'decimal', display: 'grid', gap: '1px' }}>
              {points.map((p) => (
                <li key={p} style={{ paddingLeft: '2px' }}>
                  {p}
                </li>
              ))}
            </ol>
          )}
        </Box>
      }
      signatures={[
        // The same room over each rule, with space for the job worker's stamp; their name and date to fill in.
        { role: `For ${company.name}`, who: challan.sentBy?.name, sub: 'Authorised signatory', space: 44 },
        { role: 'Transporter', who: challan.transporter, sub: challan.vehicleNo ? `Vehicle ${challan.vehicleNo} · name and signature` : 'Name and signature', space: 44 },
        { role: 'Received by job worker', who: null, sub: 'Signature and stamp', space: 44, fields: ['Name', 'Date'] },
      ]}
      footerNote={`${template.footerNote ?? 'Delivery challan for job work under section 143 and rule 55 — not a tax invoice; no GST charged.'}${printedAt ? ` · Printed ${printedAt}` : ''}`}
    />
  )
}
