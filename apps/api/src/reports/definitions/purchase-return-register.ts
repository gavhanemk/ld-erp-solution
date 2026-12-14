import type { Prisma, PurchaseNoteReason, PurchaseNoteStatus, PurchaseReturnStatus } from '@prisma/client'
import type { Exception, Panel, ReportDefinition, Tone } from '../types'
import { ITEM_SHADE } from '../../lib/fabric'
import { REASON_RULES } from '../../services/purchaseNote.service'
import { RETURN_REASONS } from '../../schemas/purchase-return.schemas'
import {
  byMonth,
  dateRangeFilters,
  dayRange,
  istDaysBetween,
  itemAndVariants,
  itemFilter,
  round2,
  searchFilter,
  shadeColumns,
  shadeOf,
  sumByItem,
  supplierFilter,
  topWithRest,
  billOfBrand,
  purchaseBrandFilter,
} from './shared'
import { NOTE_STATUS_TONES, NOTE_STATUS_WORDS, oneOrMany } from './note-shared'

const STATUS_WORDS: Record<string, string> = { DISPATCHED: 'Dispatched', CANCELLED: 'Cancelled' }
const STATUS_TONE: Record<string, Tone> = { DISPATCHED: 'good', CANCELLED: 'neutral' }

/** Where the challan's debit note has got to; NONE when no note stands (never written, or cancelled). */
const NOTE_WORDS: Record<string, string> = { ...NOTE_STATUS_WORDS, NONE: 'No debit note' }
const NOTE_TONES: Record<string, Tone> = { ...NOTE_STATUS_TONES, NONE: 'bad' }

/** The furthest a challan's standing notes have got, in workflow order. */
const NOTE_ORDER: PurchaseNoteStatus[] = ['DRAFT', 'REJECTED', 'SUBMITTED', 'APPROVED', 'POSTED']

const NOTE_STATE_WORDS: Record<string, string> = {
  WAITING: 'Debit note not yet posted',
  POSTED: 'Debit note posted',
  NONE: 'No debit note',
}

/**
 * The Purchase Return Register: every item sent back to a supplier, one row per
 * challan line, with the debit note it wrote beside it (audit 14 Dec 2026 — the
 * return challans had a screen and no register).
 *
 * The challan is the physical half — what left which godown, on which vehicle,
 * against which bill — and the debit note the money half. A return whose note
 * is not posted has gone back and is still on the supplier's bill; one whose
 * note was cancelled has gone back and claimed nothing. Those two are what this
 * register is for.
 *
 * Values are the challan's declared value: the bill's rate per piece × the
 * quantity, with the bill line's GST — what the gate pass and e-way bill carry.
 * The note can settle at another figure (round-off, an agreed rate); its own
 * total is the Debit Note Total column, once per challan.
 */
export const purchaseReturnRegister: ReportDefinition = {
  id: 'purchase-return-register',
  module: 'purchase',
  title: 'Purchase Return Register',
  description:
    'Every item sent back to a supplier — from which godown, against which bill, at the bill’s rate with GST — and whether the debit note for it has come off the bill.',
  filters: [
    ...dateRangeFilters,
    supplierFilter,
    itemFilter,
    purchaseBrandFilter,
    {
      key: 'status',
      label: 'Challan',
      type: 'select',
      options: Object.entries(STATUS_WORDS).map(([value, label]) => ({ value, label })),
    },
    {
      key: 'noteState',
      label: 'Debit note',
      type: 'select',
      options: Object.entries(NOTE_STATE_WORDS).map(([value, label]) => ({ value, label })),
    },
    {
      key: 'reason',
      label: 'Why',
      emptyLabel: 'All reasons',
      type: 'select',
      options: RETURN_REASONS.map((value) => ({ value, label: REASON_RULES[value].label })),
    },
    {
      key: 'warehouseId',
      label: 'Godown',
      type: 'select',
      optionsFrom: 'warehouses',
      help: 'Only goods that left this godown',
    },
    { ...searchFilter, help: 'Return challan, bill, their bill, debit note, vehicle or supplier' },
  ],

  columns: [
    { key: 'returnDate', label: 'Return Date', type: 'date', width: 13 },
    { key: 'returnNumber', label: 'Return Challan No.', type: 'text', width: 17 },
    { key: 'supplier', label: 'Supplier', type: 'text', width: 28 },
    { key: 'gstin', label: 'Supplier GSTIN', type: 'text', width: 17 },
    { key: 'billNumber', label: 'Purchase Bill No.', type: 'text', width: 16 },
    { key: 'supplierInvoiceNo', label: 'Supplier Bill No.', type: 'text', width: 17 },
    { key: 'poNumber', label: 'PO No.', type: 'text', width: 14 },
    { key: 'grnNumber', label: 'GRN No.', type: 'text', width: 15 },
    { key: 'itemCode', label: 'Item Code', type: 'text', width: 16 },
    { key: 'item', label: 'Item', type: 'text', width: 30 },
    ...shadeColumns,
    { key: 'hsn', label: 'HSN', type: 'text', width: 9 },
    { key: 'uom', label: 'UOM', type: 'text', width: 8 },
    { key: 'qty', label: 'Qty Returned', type: 'qty', total: 'sum' },
    { key: 'rate', label: 'Rate', type: 'money', total: 'none' },
    { key: 'taxable', label: 'Taxable', type: 'money', total: 'sum' },
    { key: 'gstRate', label: 'GST %', type: 'percent', width: 7 },
    // Split as the bill line was taxed: CGST + SGST within the state, IGST across (14 Dec 2026).
    { key: 'cgst', label: 'CGST', type: 'money', total: 'sum' },
    { key: 'sgst', label: 'SGST', type: 'money', total: 'sum' },
    { key: 'igst', label: 'IGST', type: 'money', total: 'sum' },
    { key: 'gst', label: 'Total GST', type: 'money', total: 'sum' },
    { key: 'total', label: 'Value', type: 'money', total: 'sum' },
    { key: 'reason', label: 'Why', type: 'text', width: 22 },
    { key: 'godown', label: 'From Godown', type: 'text', width: 20 },
    { key: 'vehicleNo', label: 'Vehicle No.', type: 'text', width: 13 },
    { key: 'transporter', label: 'Transporter', type: 'text', width: 18 },
    { key: 'lrNumber', label: 'LR No.', type: 'text', width: 12 },
    { key: 'ewayBillNo', label: 'E-way Bill No.', type: 'text', width: 15 },
    { key: 'debitNote', label: 'Debit Note No.', type: 'text', width: 16 },
    {
      key: 'noteStatus',
      label: 'Debit Note',
      type: 'badge',
      badges: NOTE_WORDS,
      badgeTones: NOTE_TONES,
      width: 16,
    },
    // The note's own total, once per challan: it may differ from Value by round-off or an agreed rate.
    { key: 'noteTotal', label: 'Debit Note Total', type: 'money', total: 'sum' },
    {
      key: 'status',
      label: 'Challan',
      type: 'badge',
      badges: STATUS_WORDS,
      badgeTones: STATUS_TONE,
      width: 11,
    },
    { key: 'daysWaiting', label: 'Days Waiting', type: 'integer', width: 12 },
    { key: 'raisedBy', label: 'Raised By', type: 'text', width: 18 },
  ],

  summary: {
    title: 'Biggest returns in this period',
    columns: ['returnDate', 'returnNumber', 'supplier', 'item', 'qty', 'total', 'noteStatus'],
    by: 'total',
    limit: 12,
  },

  pivot: {
    rows: ['supplier', 'reason'],
    values: ['total', 'taxable', 'qty'],
    slicers: ['status', 'noteStatus', 'godown', 'uom'],
    note: 'What went back, by supplier and then by why. Quantities in different units share a column: pick a UOM before reading one.',
  },

  // Printed as a register, each challan's lines under it: the challan's own fields print once, on its first line.
  register: {
    documentKey: 'returnNumber',
    noun: { one: 'return challan', many: 'return challans' },
    documentColumns: [
      'returnDate',
      'returnNumber',
      'supplier',
      'gstin',
      'billNumber',
      'supplierInvoiceNo',
      'vehicleNo',
      'transporter',
      'lrNumber',
      'ewayBillNo',
      'debitNote',
      'noteStatus',
      'noteTotal',
      'status',
      'daysWaiting',
      'raisedBy',
    ],
    // Listed so the numbering has no gap, counted nowhere: a cancelled challan put the goods back.
    void: { key: 'status', value: 'CANCELLED', word: 'cancelled' },
    // Every field in a column of its own (owner, 14 Dec 2026).
    separateColumns: true,
  },

  async run({ tx, params, rowCap }) {
    // One value or a comma list each, an unknown one refused in words (400) — never a filter quietly dropped.
    const statuses = oneOrMany<PurchaseReturnStatus>(params.status, Object.keys(STATUS_WORDS), 'challan status')
    const noteStates = oneOrMany<string>(params.noteState, Object.keys(NOTE_STATE_WORDS), 'debit note state')
    const pickedReasons = oneOrMany<PurchaseNoteReason>(params.reason, RETURN_REASONS, 'reason')
    const range = dayRange(params)
    // A parent picked brings every one of its variants.
    const itemIds = await itemAndVariants(tx, params.itemId)
    const q = params.q?.trim()

    /** A line matches the line filters: the item, the godown, and the row's own reason (the challan's where it has none). */
    const lineMatches = (l: { itemId: string; warehouseId: string; reason: PurchaseNoteReason | null }, challanReason: PurchaseNoteReason) =>
      (!itemIds || itemIds.includes(l.itemId)) &&
      (!params.warehouseId || l.warehouseId === params.warehouseId) &&
      (!pickedReasons || pickedReasons.includes(l.reason ?? challanReason))

    const where: Prisma.PurchaseReturnWhereInput = {
      ...(statuses ? { status: { in: statuses } } : {}),
      ...(params.supplierId ? { supplierId: params.supplierId } : {}),
      // For a brand: the bill the goods go back against has something bought for it.
      ...(params.brandId ? { bill: billOfBrand(params.brandId) } : {}),
      ...(range ? { returnDate: range } : {}),
      ...(itemIds || params.warehouseId
        ? {
            lines: {
              some: {
                ...(itemIds ? { itemId: { in: itemIds } } : {}),
                ...(params.warehouseId ? { warehouseId: params.warehouseId } : {}),
              },
            },
          }
        : {}),
      // The row's own reason, or the challan's for a row that has none.
      ...(pickedReasons ? { OR: [{ lines: { some: { reason: { in: pickedReasons } } } }, { reason: { in: pickedReasons }, lines: { some: { reason: null } } }] } : {}),
      // The same clauses the Purchase Returns screen searches, so its Export gives the rows it shows.
      ...(q
        ? {
            AND: [
              {
                OR: [
                  { returnNumber: { contains: q, mode: 'insensitive' as const } },
                  { vehicleNo: { contains: q, mode: 'insensitive' as const } },
                  { bill: { billNumber: { contains: q, mode: 'insensitive' as const } } },
                  { bill: { supplierInvoiceNo: { contains: q, mode: 'insensitive' as const } } },
                  { supplier: { name: { contains: q, mode: 'insensitive' as const } } },
                  { debitNotes: { some: { noteNumber: { contains: q, mode: 'insensitive' as const } } } },
                ],
              },
            ],
          }
        : {}),
    }

    // The cap counts challans, since that is what is fetched; the rows are their lines.
    const totalRows = await tx.purchaseReturn.count({ where })
    const challans = await tx.purchaseReturn.findMany({
      where,
      take: rowCap,
      orderBy: [{ returnDate: 'asc' }, { returnNumber: 'asc' }],
      select: {
        returnNumber: true,
        returnDate: true,
        status: true,
        reason: true,
        vehicleNo: true,
        transporterName: true,
        lrNumber: true,
        ewayBillNo: true,
        supplier: { select: { name: true, gstin: true } },
        bill: { select: { billNumber: true, supplierInvoiceNo: true, po: { select: { poNumber: true } } } },
        createdBy: { select: { name: true } },
        debitNotes: {
          where: { status: { not: 'CANCELLED' } },
          orderBy: { noteDate: 'asc' },
          select: { noteNumber: true, status: true, totalAmount: true },
        },
        lines: {
          orderBy: { sortOrder: 'asc' },
          select: {
            itemId: true,
            warehouseId: true,
            qty: true,
            unitPrice: true,
            uomFactor: true,
            gstRate: true,
            reason: true,
            reasonLabel: true,
            item: { select: { code: true, name: true, hsnCode: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
            warehouse: { select: { name: true } },
            billLine: { select: { hsnCode: true, igst: true, grnLine: { select: { grn: { select: { grnNumber: true } }, poLine: { select: { po: { select: { poNumber: true } } } } } } } },
          },
        },
      },
    })

    const all = challans.flatMap((c) => {
      const cancelled = c.status === 'CANCELLED'
      const notes = c.debitNotes
      const furthest = notes.reduce<PurchaseNoteStatus | null>(
        (m, n) => (m === null || NOTE_ORDER.indexOf(n.status) > NOTE_ORDER.indexOf(m) ? n.status : m),
        null,
      )
      const noteStatus = cancelled ? '' : (furthest ?? 'NONE')
      const posted = noteStatus === 'POSTED'
      return c.lines
        .filter((l) => lineMatches(l, c.reason))
        .map((l, i) => {
          // qty is in the item's own unit; the bill's price is per its pack (uomFactor pieces).
          const rate = Number(l.unitPrice) / (Number(l.uomFactor) || 1)
          const qty = Number(l.qty)
          const taxable = round2(qty * rate)
          const gst = round2((taxable * Number(l.gstRate)) / 100)
          // Across states when the bill line was charged IGST; within the state the GST halves into CGST and SGST.
          const interState = Number(l.billLine.igst) > 0
          const cgst = interState ? 0 : round2(gst / 2)
          const sgst = interState ? 0 : round2(gst - cgst)
          return {
            returnDate: c.returnDate,
            returnNumber: c.returnNumber,
            supplier: c.supplier.name,
            gstin: c.supplier.gstin ?? '',
            billNumber: c.bill.billNumber,
            supplierInvoiceNo: c.bill.supplierInvoiceNo ?? '',
            poNumber: l.billLine.grnLine?.poLine?.po.poNumber ?? c.bill.po?.poNumber ?? '',
            grnNumber: l.billLine.grnLine?.grn.grnNumber ?? '',
            itemCode: l.item.code,
            item: l.item.name,
            ...shadeOf(l.item),
            hsn: l.billLine.hsnCode ?? l.item.hsnCode ?? '',
            uom: l.item.uom?.symbol ?? '',
            // A cancelled challan is listed and carries no figures (it put the goods back).
            qty: cancelled ? null : qty,
            rate: round2(rate),
            taxable: cancelled ? null : taxable,
            gstRate: Number(l.gstRate) / 100,
            cgst: cancelled ? null : cgst,
            sgst: cancelled ? null : sgst,
            igst: cancelled ? null : interState ? gst : 0,
            gst: cancelled ? null : gst,
            total: cancelled ? null : round2(taxable + gst),
            reason: l.reasonLabel ?? REASON_RULES[l.reason ?? c.reason].label,
            godown: l.warehouse.name,
            vehicleNo: c.vehicleNo ?? '',
            transporter: c.transporterName ?? '',
            lrNumber: c.lrNumber ?? '',
            ewayBillNo: c.ewayBillNo ?? '',
            debitNote: notes.map((n) => n.noteNumber).join(', '),
            noteStatus,
            // Once per challan, so the column adds up to the notes' own totals.
            noteTotal: cancelled || i > 0 || !notes.length ? null : round2(notes.reduce((s, n) => s + Number(n.totalAmount), 0)),
            status: c.status,
            // In India's days (the live API runs on UTC): blank once the note is posted or the challan cancelled.
            daysWaiting: cancelled || posted ? null : Math.max(0, istDaysBetween(c.returnDate)),
            raisedBy: c.createdBy?.name ?? '',
          }
        })
    })
    /** POSTED, NONE, or WAITING for any note written and not posted; blank (a cancelled challan) is none of them. */
    const stateOf = (noteStatus: string) => (noteStatus === 'POSTED' || noteStatus === 'NONE' ? noteStatus : noteStatus ? 'WAITING' : '')
    const rows = noteStates ? all.filter((r) => noteStates.includes(stateOf(r.noteStatus))) : all

    // ── The position ──────────────────────────────────────────────────────
    const live = rows.filter((r) => r.status !== 'CANCELLED')
    const value = (rs: typeof rows) => round2(rs.reduce((s, r) => s + (r.total ?? 0), 0))
    const challanCount = (rs: typeof rows) => new Set(rs.map((r) => r.returnNumber)).size
    const sentBack = value(live)
    const postedRows = live.filter((r) => r.noteStatus === 'POSTED')
    const waitingRows = live.filter((r) => r.noteStatus !== 'POSTED' && r.noteStatus !== 'NONE')
    const unclaimedRows = live.filter((r) => r.noteStatus === 'NONE')
    const offBills = value(postedRows)
    const waiting = value(waitingRows)
    const unclaimed = value(unclaimedRows)
    const longest = live.reduce((m, r) => Math.max(m, r.daysWaiting ?? 0), 0)
    const challansLive = challanCount(live)
    const cancelledCount = challanCount(rows) - challansLive

    // ── The cuts ──────────────────────────────────────────────────────────
    const sumBy = (key: (r: (typeof rows)[number]) => string) => {
      const m = new Map<string, number>()
      for (const r of live) m.set(key(r), (m.get(key(r)) ?? 0) + (r.total ?? 0))
      return [...m].map(([label, v]) => ({ label, value: round2(v) })).sort((a, b) => b.value - a.value)
    }
    const suppliers = sumBy((r) => r.supplier)
    const reasons = sumBy((r) => r.reason)
    const items = sumByItem(live, (r) => r.total ?? 0)
      .map(({ label, value }) => ({ label, value }))
      .sort((a, b) => b.value - a.value)
    const months = byMonth(live, (r) => r.returnDate, (r) => r.total ?? 0)

    const exceptions: Exception[] = [
      {
        label: 'Sent back, nothing claimed',
        value: unclaimed || null,
        format: 'money',
        basis: `${challanCount(unclaimedRows)} ${challanCount(unclaimedRows) === 1 ? 'challan has' : 'challans have'} no debit note standing — the goods went back and the bill was never reduced`,
        tone: 'bad',
      },
      {
        label: 'Not yet off the bill',
        value: waiting || null,
        format: 'money',
        basis: `${challanCount(waitingRows)} ${challanCount(waitingRows) === 1 ? 'debit note is' : 'debit notes are'} written and not posted`,
        tone: 'warn',
      },
      {
        label: 'Longest wait',
        value: longest || null,
        format: 'days',
        basis: 'since the oldest return whose debit note is not posted',
        tone: longest > 30 ? 'bad' : 'warn',
      },
    ]

    const insights: string[] = []
    if (unclaimed > 0) {
      insights.push(
        `₹${unclaimed.toLocaleString('en-IN')} of goods went back with no debit note standing. The supplier is still owed the full bill for them.`,
      )
    }
    if (waiting > 0) {
      insights.push(`₹${waiting.toLocaleString('en-IN')} is on debit notes not yet posted — until they are, the supplier is shown the full bill.`)
    }
    if (reasons[0] && sentBack > 0) {
      insights.push(`${reasons[0].label} accounts for ₹${reasons[0].value.toLocaleString('en-IN')} — ${Math.round((reasons[0].value / sentBack) * 100)}% of what went back.`)
    }
    if (suppliers.length > 1) {
      insights.push(`Most of it went back to ${suppliers[0].label} — ₹${suppliers[0].value.toLocaleString('en-IN')}.`)
    }
    if (rows.length === 0) insights.push('Nothing was sent back in this period.')

    return {
      rows,
      totalRows: challans.length >= rowCap ? totalRows : undefined,
      analysis: {
        headline:
          live.length === 0
            ? 'Nothing sent back in this period.'
            : `₹${sentBack.toLocaleString('en-IN')} of goods sent back on ${challansLive} ${challansLive === 1 ? 'challan' : 'challans'}; ₹${offBills.toLocaleString('en-IN')} of it is off the bills, ₹${round2(waiting + unclaimed).toLocaleString('en-IN')} is not.`,
        exceptions,
        kpis: [
          {
            label: 'Sent back',
            value: live.length ? sentBack : null,
            format: 'money',
            basis: `${challansLive} ${challansLive === 1 ? 'challan' : 'challans'}, ${live.length} ${live.length === 1 ? 'line' : 'lines'}, with GST`,
          },
          {
            label: 'Off the bills',
            value: live.length ? offBills : null,
            format: 'money',
            basis: `${challanCount(postedRows)} of ${challansLive} with the debit note posted`,
            tone: offBills >= sentBack ? 'good' : 'warn',
          },
          {
            label: 'Not yet off the bill',
            value: live.length ? waiting : null,
            format: 'money',
            basis: 'debit note written, not posted',
            ...(waiting > 0 ? { tone: 'warn' as const } : {}),
          },
          {
            label: 'Challans',
            value: live.length ? challansLive : null,
            format: 'integer',
            basis: `${live.length} ${live.length === 1 ? 'line' : 'lines'} to ${suppliers.length} ${suppliers.length === 1 ? 'supplier' : 'suppliers'}`,
          },
        ],
        trend:
          months.length > 1
            ? { title: 'Sent back, month by month', valueLabel: 'Value', format: 'money', points: months }
            : undefined,
        panels: (
          [
            { title: 'Why it went back', question: 'ranking', format: 'money', points: reasons },
            { title: 'Which suppliers', question: 'ranking', format: 'money', points: topWithRest(suppliers, 8) },
            { title: 'Which items', question: 'ranking', format: 'money', points: topWithRest(items, 8) },
            {
              title: 'Has the money followed the goods?',
              question: 'composition',
              format: 'money',
              points: [
                { label: 'Off the bills', value: offBills, tone: 'good' },
                { label: 'Not yet posted', value: waiting, tone: 'warn' },
                { label: 'Nothing claimed', value: unclaimed, tone: 'bad' },
              ].filter((p) => p.value > 0),
            },
          ] as Panel[]
        ).filter((p) => p.points.length > 0),
        insights,
        caveats: [
          'Value is what the challan declares: quantity × the bill’s rate per piece, with the bill line’s GST. The debit note can settle at another figure (round-off, an agreed rate); its own total is Debit Note Total, once per challan.',
          'A cancelled challan is listed so the numbering has no gap and carries no figures — cancelling put the goods back.',
          '"No debit note" should never appear: a challan cannot lose its note while it stands. It is shown, not hidden, should an older record have one — the goods went back and the bill was not reduced.',
          ...(cancelledCount ? [`${cancelledCount} cancelled ${cancelledCount === 1 ? 'challan is' : 'challans are'} listed and counted nowhere.`] : []),
          ...(itemIds || params.warehouseId || pickedReasons ? ['With an item, godown or reason picked, only those lines of each challan are listed; Debit Note Total stays the whole note’s.'] : []),
        ],
      },
    }
  },
}
