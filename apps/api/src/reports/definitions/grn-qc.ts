import type { Prisma } from '@prisma/client'
import type { Panel, ReportContext, ReportDefinition, Tone } from '../types'
import { ITEM_SHADE } from '../../lib/fabric'
import {
  byMonth,
  dateRangeFilters,
  dayRange,
  istDaysBetween,
  itemAndVariants,
  itemFilter,
  ratio,
  round2,
  searchFilter,
  shadeColumns,
  shadeOf,
  supplierFilter,
  topWithRest,
  grnLineOfBrand,
  purchaseBrandFilter,
} from './shared'
import { heldOf, readQc, QC_RESULT_WORDS } from '../../services/grnQc.service'
import { REASON_RULES } from '../../services/purchaseNote.service'
import { GRN_ORDER_SELECT, ordersOfReceipt, poNumbersText } from '../../lib/grnOrders'

const RESULT_TONE: Record<string, Tone> = {
  PASS: 'good',
  CONDITIONAL_PASS: 'warn',
  FAIL: 'bad',
  CANCELLED: 'neutral',
}

const RESULT_WORDS: Record<string, string> = { ...QC_RESULT_WORDS, CANCELLED: 'Cancelled' }


/**
 * Every line of every quality check in the period, with what came back from
 * the reject godown since.
 *
 * Shared by the two QC reports: the register reads every row, the rejection
 * report only the ones with something rejected on a check that still stands.
 * "Sent back" is counted off return challans against the bill line the
 * receipt line was billed on — the only way rejected goods leave the mill.
 */
async function qcRows({ tx, params, rowCap }: ReportContext) {
  const range = dayRange(params)
  const contains = (v: string) => ({ contains: v, mode: 'insensitive' as const })
  // A parent picked brings every one of its variants.
  const itemIds = await itemAndVariants(tx, params.itemId)
  // Supplier and item both narrow the receipt, so they share one clause —
  // two `grn` keys spread side by side would leave only the second.
  const grnWhere: Prisma.GRNWhereInput = {
    // The receipt's own supplier, the same for one PO or several (Book GRN, 11 Dec 2026).
    ...(params.supplierId ? { supplierId: params.supplierId } : {}),
    ...(itemIds || params.brandId
      ? { lines: { some: { ...(itemIds ? { itemId: { in: itemIds } } : {}), ...(params.brandId ? grnLineOfBrand(params.brandId) : {}) } } }
      : {}),
  }
  const where: Prisma.InwardQCWhereInput = {
    ...(range ? { inspectionDate: range } : {}),
    ...(Object.keys(grnWhere).length ? { grn: grnWhere } : {}),
    ...(params.q
      ? {
          OR: [
            { grn: { grnNumber: contains(params.q) } },
            { grn: { challanNo: contains(params.q) } },
            { grn: { lines: { some: { poLine: { po: { poNumber: contains(params.q) } } } } } },
            { grn: { supplier: { name: contains(params.q) } } },
          ],
        }
      : {}),
  }

  const totalRows = await tx.inwardQC.count({ where })
  const checks = await tx.inwardQC.findMany({
    where,
    take: rowCap,
    orderBy: [{ inspectionDate: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      inspectionDate: true,
      inspectedBy: true,
      result: true,
      checklistData: true,
      grn: {
        select: {
          grnNumber: true,
          grnDate: true,
          challanNo: true,
          po: { select: { ...GRN_ORDER_SELECT, brandId: true } },
          supplier: { select: { name: true } },
          lines: {
            select: {
              id: true,
              // The PO each line came on: a Book GRN receipt has several.
              poLine: { select: { po: { select: { ...GRN_ORDER_SELECT, brandId: true } } } },
              unitRate: true,
              uomFactor: true,
              item: { select: { code: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
              warehouse: { select: { name: true } },
              // The bills the receipt line is on, for a debit note against the rejection.
              billLines: { where: { bill: { status: { not: 'CANCELLED' } } }, select: { bill: { select: { billNumber: true } } } },
            },
          },
        },
      },
    },
  })

  const rejectGodowns = new Map(
    (await tx.warehouse.findMany({ select: { id: true, name: true } })).map((w) => [w.id, w.name])
  )

  // What has gone back on a return challan, per receipt line.
  const grnLineIds = checks.flatMap((c) => c.grn.lines.map((l) => l.id))
  const returned = new Map<string, { qty: number; numbers: Set<string> }>()
  if (grnLineIds.length) {
    const back = await tx.purchaseReturnLine.findMany({
      where: {
        billLine: { grnLineId: { in: grnLineIds } },
        purchaseReturn: { status: { not: 'CANCELLED' } },
      },
      select: {
        qty: true,
        billLine: { select: { grnLineId: true } },
        purchaseReturn: { select: { returnNumber: true } },
      },
    })
    for (const b of back) {
      const id = b.billLine.grnLineId
      if (!id) continue
      const e = returned.get(id) ?? { qty: 0, numbers: new Set<string>() }
      e.qty += Number(b.qty)
      e.numbers.add(b.purchaseReturn.returnNumber)
      returned.set(id, e)
    }
  }

  const rows = checks.flatMap((c) => {
    const d = readQc(c.checklistData)
    if (!d) return []
    const lineInfo = new Map(c.grn.lines.map((l) => [l.id, l]))
    const status = d.cancelled ? 'CANCELLED' : c.result
    // Rejected goods held (in their store as grade R, or moved to a reject godown) keep their own
    // tally of what was used after all and sent back — the Rejected Goods screen reads the same.
    const tracked = d.hold === 'SAME_STORE' || !!d.rejectWarehouseId
    return d.lines
      .map((l) => {
        const info = lineInfo.get(l.grnLineId)
        const back = returned.get(l.grnLineId)
        // Per piece: QC counts pieces, a receipt line is priced per pack (audit 14 Dec 2026: a box of 144 at
        // ₹432 valued 288 rejected pieces at ₹1,24,416 instead of ₹864).
        const rate = Number(info?.unitRate ?? 0) / (Number(info?.uomFactor ?? 1) || 1)
        // Held goods: what is left of them (rejected − used after all − sent back), as the Rejected Goods
        // screen says. Older checks, only noted: a return challan can also carry goods that were never
        // rejected, so what counts against the rejection is capped at it, and what was used is not owed back.
        const sentBack = d.cancelled ? 0 : tracked ? round2(l.returnedQty ?? 0) : round2(Math.min(l.rejectedQty, back?.qty ?? 0))
        const toReturn = d.cancelled ? 0 : tracked ? round2(Math.max(0, heldOf(l))) : round2(Math.max(0, l.rejectedQty - (l.usedQty ?? 0) - sentBack))
        return {
          qcDate: c.inspectionDate,
          grnNumber: c.grn.grnNumber,
          grnDate: c.grn.grnDate,
          poNumber: info?.poLine?.po?.poNumber ?? poNumbersText(ordersOfReceipt(c.grn)),
          billNumbers: [...new Set(info?.billLines.map((b) => b.bill.billNumber) ?? [])].join(', '),
          supplier: c.grn.supplier?.name ?? '',
          challanNo: c.grn.challanNo ?? '',
          itemCode: info?.item.code ?? '',
          item: info?.item.name ?? '',
          ...shadeOf(info?.item),
          itemId: l.itemId,
          // The brand the line was bought for: its PO's, or the receipt's for a line with none.
          brandId: (info?.poLine ? info.poLine.po?.brandId : c.grn.po?.brandId) ?? null,
          uom: info?.item.uom?.symbol ?? '',
          received: l.receivedQty,
          approved: l.approvedQty,
          rejected: l.rejectedQty,
          rejectRate: l.receivedQty > 0 ? l.rejectedQty / l.receivedQty : 0,
          rejectedValue: round2(l.rejectedQty * rate),
          // What the check looked at, in ₹: the reject rate is read on value, never metres + pieces.
          receivedValue: round2(l.receivedQty * rate),
          // The reason picked; for a check recorded before there was a list,
          // the checker's words stand in for it.
          reasonType:
            l.reasonName ??
            (l.reasonCode && l.reasonCode in REASON_RULES
              ? REASON_RULES[l.reasonCode as keyof typeof REASON_RULES].label
              : null) ??
            l.reason ??
            '',
          reason: l.reason ?? '',
          godown: info?.warehouse.name ?? '',
          rejectGodown:
            l.rejectedQty > 0 && d.rejectWarehouseId
              ? (rejectGodowns.get(d.rejectWarehouseId) ?? '')
              : '',
          sentBack,
          toReturn,
          toReturnValue: round2(toReturn * rate),
          returnNumbers: back ? [...back.numbers].join(', ') : '',
          // In India's days (the live API runs on UTC).
          daysWaiting: toReturn > 0 ? Math.max(0, istDaysBetween(c.inspectionDate)) : 0,
          inspectedBy: c.inspectedBy ?? '',
          status,
        }
      })
      .filter((r) => !itemIds || itemIds.includes(r.itemId))
      .filter((r) => !params.brandId || r.brandId === params.brandId)
  })

  return { rows, totalRows }
}

const common = {
  module: 'purchase' as const,
  filters: [
    ...dateRangeFilters,
    supplierFilter,
    itemFilter,
    purchaseBrandFilter,
    { ...searchFilter, help: 'GRN, challan or order number, or supplier name' },
  ],
}

/**
 * Every quality check, line by line — the old system's "Done GRN QC Report",
 * and its "Reject Quantity on QC" too: the rejected lines, and how much of
 * them has gone back on a return challan, are a "Show" choice on the same
 * rows rather than a second report reading them again.
 */
export const grnQcRegister: ReportDefinition = {
  id: 'grn-qc-register',
  ...common,
  filters: [
    ...common.filters,
    {
      key: 'show',
      label: 'Show',
      type: 'select',
      options: [
        { value: 'REJECTED', label: 'Only rejected' },
        { value: 'TO_RETURN', label: 'Still to send back' },
      ],
    },
  ],
  title: 'GRN QC Register',
  description:
    'Every quality check on a goods receipt — per item, what passed and what was rejected, why, who checked it, and how much has gone back to the supplier.',
  columns: [
    { key: 'qcDate', label: 'QC Date', type: 'date', width: 13 },
    { key: 'grnNumber', label: 'GRN No.', type: 'text', width: 14 },
    { key: 'grnDate', label: 'GRN Date', type: 'date', width: 13 },
    { key: 'poNumber', label: 'PO No.', type: 'text', width: 14 },
    { key: 'billNumbers', label: 'Purchase Bill No(s).', type: 'text', width: 18 },
    { key: 'supplier', label: 'Supplier', type: 'text', width: 28 },
    { key: 'itemCode', label: 'Item Code', type: 'text', width: 16 },
    { key: 'item', label: 'Item', type: 'text', width: 30 },
    ...shadeColumns,
    { key: 'uom', label: 'UOM', type: 'text', width: 8 },
    { key: 'received', label: 'Received', type: 'qty', total: 'sum' },
    { key: 'approved', label: 'Approved', type: 'qty', total: 'sum' },
    { key: 'rejected', label: 'Rejected', type: 'qty', total: 'sum' },
    { key: 'rejectRate', label: 'Reject %', type: 'percent', total: 'none' },
    { key: 'reasonType', label: 'Rejection Reason', type: 'text', width: 22 },
    { key: 'reason', label: 'QC Note', type: 'text', width: 30 },
    { key: 'sentBack', label: 'Sent Back', type: 'qty', total: 'sum' },
    { key: 'toReturn', label: 'Still to Send Back', type: 'qty', total: 'sum' },
    { key: 'toReturnValue', label: 'Value Still Here', type: 'money', total: 'sum' },
    { key: 'returnNumbers', label: 'Return Challan(s)', type: 'text', width: 18 },
    { key: 'daysWaiting', label: 'Days Waiting', type: 'integer', width: 12 },
    { key: 'godown', label: 'Received Into', type: 'text', width: 20 },
    { key: 'inspectedBy', label: 'Checked By', type: 'text', width: 18 },
    {
      key: 'status',
      label: 'Result',
      type: 'badge',
      badges: RESULT_WORDS,
      badgeTones: RESULT_TONE,
      width: 14,
    },
  ],
  summary: {
    title: 'Worst rejections in this period',
    columns: ['qcDate', 'grnNumber', 'supplier', 'item', 'received', 'rejected', 'reasonType'],
    by: 'rejected',
    limit: 12,
  },
  pivot: {
    rows: ['supplier', 'item'],
    values: ['received', 'approved', 'rejected'],
    slicers: ['status', 'uom'],
    note: 'Open a supplier to see which items were rejected. Pick a UOM before reading a quantity total.',
  },

  // Printed as a register, its lines grouped under each receipt: the GRN number
  // and date, order and supplier print once, on the first line, as the old ERP's
  // registers did.
  register: {
    documentKey: 'grnNumber',
    noun: { one: 'GRN', many: 'GRNs' },
    documentColumns: ['grnNumber', 'grnDate', 'supplier'],
    void: { key: 'status', value: 'CANCELLED', word: 'cancelled' },
    // Every field in a column of its own (owner, 14 Dec 2026).
    separateColumns: true,
  },

  async run(ctx) {
    const { rows: all, totalRows } = await qcRows(ctx)
    const rows =
      ctx.params.show === 'REJECTED'
        ? all.filter((r) => r.status !== 'CANCELLED' && r.rejected > 0)
        : ctx.params.show === 'TO_RETURN'
          ? all.filter((r) => r.toReturn > 0)
          : all
    const live = rows.filter((r) => r.status !== 'CANCELLED')
    // Rejected goods still at the mill, and the ones kept there too long.
    const waiting = live.filter((r) => r.toReturn > 0)
    const waitingValue = round2(waiting.reduce((s, r) => s + r.toReturnValue, 0))
    const old = waiting.filter((r) => r.daysWaiting > 15)
    const oldValue = round2(old.reduce((s, r) => s + r.toReturnValue, 0))
    const cancelledChecks = new Set(
      rows.filter((r) => r.status === 'CANCELLED').map((r) => r.grnNumber + r.qcDate.toISOString())
    ).size
    const checks = new Set(live.map((r) => r.grnNumber)).size
    // In ₹: the lines are in different units (audit 14 Dec 2026: the rate was worked across metres and pieces).
    const received = round2(live.reduce((s, r) => s + r.receivedValue, 0))
    const rejected = round2(live.reduce((s, r) => s + r.rejected, 0))
    const rejectedValue = round2(live.reduce((s, r) => s + r.rejectedValue, 0))
    const failedLines = live.filter((r) => r.rejected > 0).length

    const bySupplier = new Map<string, number>()
    for (const r of live)
      if (r.rejected > 0)
        bySupplier.set(r.supplier, (bySupplier.get(r.supplier) ?? 0) + r.rejectedValue)
    const byReason = new Map<string, number>()
    for (const r of live)
      if (r.rejected > 0)
        byReason.set(
          r.reasonType || 'No reason given',
          (byReason.get(r.reasonType || 'No reason given') ?? 0) + r.rejectedValue
        )

    const monthly = byMonth(
      live,
      (r) => r.qcDate,
      (r) => r.rejectedValue
    )
    const rate = ratio(rejectedValue, received)

    const insights: string[] = []
    if (live.length) {
      insights.push(
        `${checks} receipt${checks === 1 ? '' : 's'} checked; ${failedLines} of ${live.length} item lines had something rejected.`
      )
      const worst = [...bySupplier].sort((a, b) => b[1] - a[1])[0]
      if (worst)
        insights.push(
          `Most rejected by value: ${worst[0]} — ₹${round2(worst[1]).toLocaleString('en-IN')}.`
        )
      if (rejected > 0)
        insights.push(
          waiting.length
            ? `₹${waitingValue.toLocaleString('en-IN')} of rejected goods is still at the mill, on ${waiting.length} line${waiting.length === 1 ? '' : 's'} — send it back on a return challan.`
            : 'Everything rejected has gone back to the supplier.'
        )
    }

    // A cancelled check prints its lines with no figures, so nothing can add it (audit 14 Dec 2026).
    const BLANK_WHEN_CANCELLED = ['received', 'approved', 'rejected', 'rejectRate', 'rejectedValue', 'receivedValue', 'sentBack', 'toReturn', 'toReturnValue', 'daysWaiting'] as const
    const printed = rows.map((r) => (r.status === 'CANCELLED' ? { ...r, ...Object.fromEntries(BLANK_WHEN_CANCELLED.map((k) => [k, null])) } : r))

    return {
      rows: printed,
      totalRows,
      analysis: {
        headline:
          live.length === 0
            ? 'No quality checks were recorded in this period.'
            : `${checks} receipts checked, ₹${rejectedValue.toLocaleString('en-IN')} of goods rejected.`,
        exceptions: [
          {
            label: 'Reject rate above 2%',
            value: rate != null && rate > 0.02 ? rate : null,
            format: 'percent',
            basis: `₹${rejectedValue.toLocaleString('en-IN')} of ₹${received.toLocaleString('en-IN')} checked, by value`,
            tone: 'bad',
          },
          {
            label: 'Rejected, waiting over 15 days',
            value: oldValue || null,
            format: 'money',
            basis: `${old.length} line${old.length === 1 ? '' : 's'} not yet sent back — raise a return challan`,
            tone: 'bad',
          },
        ],
        kpis: [
          {
            label: 'Receipts checked',
            value: live.length ? checks : null,
            format: 'integer',
            basis: `${live.length} item lines`,
          },
          {
            label: 'Lines with rejects',
            value: live.length ? failedLines : null,
            format: 'integer',
            basis: `of ${live.length}`,
            tone: failedLines ? 'warn' : 'good',
          },
          {
            label: 'Reject rate',
            value: rate,
            format: 'percent',
            basis: 'by quantity, across items',
            tone: rate && rate > 0.02 ? 'bad' : undefined,
          },
          {
            label: 'Rejected value',
            value: live.length ? rejectedValue : null,
            format: 'money',
            basis: 'at the receipt rate, before tax',
          },
        ],
        trend:
          monthly.length > 1
            ? {
                title: 'Value rejected on QC, by month',
                valueLabel: 'Rejected',
                format: 'money',
                points: monthly,
              }
            : undefined,
        panels: (
          [
            {
              title: 'Results of the checks',
              question: 'composition',
              format: 'integer',
              points: (['PASS', 'CONDITIONAL_PASS', 'FAIL'] as const).map((s) => ({
                label: RESULT_WORDS[s],
                value: new Set(live.filter((r) => r.status === s).map((r) => r.grnNumber)).size,
                tone: RESULT_TONE[s],
              })),
              note: 'Counted in receipts checked.',
            },
            {
              title: 'Rejected value by supplier',
              question: 'ranking',
              format: 'money',
              points: topWithRest(
                [...bySupplier].map(([label, value]) => ({ label, value: round2(value) })),
                8
              ),
            },
            {
              title: 'Why goods were rejected',
              question: 'ranking',
              format: 'money',
              points: topWithRest(
                [...byReason].map(([label, value]) => ({ label, value: round2(value) })),
                8
              ),
            },
          ] as Panel[]
        ).filter((p) => p.points.some((x) => x.value > 0)),
        insights,
        caveats: [
          cancelledChecks > 0
            ? `${cancelledChecks} cancelled check${cancelledChecks === 1 ? '' : 's'} appear on the Data sheet as Cancelled and are counted nowhere on this Dashboard.`
            : 'No cancelled checks fell in this period.',
          'QC is optional — receipts nobody checked are not listed. See the Goods Receipt Register for every delivery.',
          'Quantities are in each item’s own unit. Values are at the receipt rate before tax.',
        ],
      },
    }
  },
}
