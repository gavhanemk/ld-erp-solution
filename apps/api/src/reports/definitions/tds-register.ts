import type { Prisma } from '@prisma/client'
import type { Exception, Panel, ReportDefinition } from '../types'
import { byMonth, dateRangeFilters, dayRange, istDayEnd, istDaysBetween, periodLabel, round2, searchFilter, supplierFilter, topWithRest, billOfBrand, purchaseBrandFilter } from './shared'

/**
 * Every rupee of TDS kept back from a supplier, by section, supplier and
 * month — what accounts files the TDS return from and pays the government.
 *
 * One row per deduction. Most are on a bill (an expense bill's TDS box); a
 * few are taken at payment, when the bill carried none. Both are here, because
 * the return counts both and a register missing either is short.
 *
 * It lists what was deducted. Whether it has been paid to the government is
 * not recorded in the ERP yet, and the caveat says so rather than implying it.
 */

const SOURCE_WORDS: Record<string, string> = { BILL: 'On the bill', PAYMENT: 'At payment' }

const MONTH = new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })

/** Who holds a PAN, from its fourth letter — the deductee type the TDS return asks for (audit 14 Dec 2026). */
const PAN_HOLDER: Record<string, string> = {
  C: 'Company',
  P: 'Individual',
  H: 'HUF',
  F: 'Firm / LLP',
  A: 'Association of Persons',
  B: 'Body of Individuals',
  T: 'Trust',
  L: 'Local Authority',
  J: 'Artificial Juridical Person',
  G: 'Government',
}
export function deducteeTypeOf(pan?: string | null): string {
  const p = (pan ?? '').trim().toUpperCase()
  if (!p) return 'No PAN'
  if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(p)) return 'PAN not valid'
  return PAN_HOLDER[p[3]] ?? 'Other'
}

export const tdsRegister: ReportDefinition = {
  id: 'tds-register',
  module: 'purchase',
  title: 'TDS Register',
  description:
    'Tax deducted at source from supplier bills and payments — by section, supplier and month, with each supplier’s PAN — the figures for the TDS return and the monthly payment to the government.',
  filters: [
    ...dateRangeFilters,
    supplierFilter,
    purchaseBrandFilter,
    {
      key: 'source',
      label: 'Deducted',
      type: 'select',
      options: Object.entries(SOURCE_WORDS).map(([value, label]) => ({ value, label })),
    },
    searchFilter,
  ],

  columns: [
    { key: 'date', label: 'Date', type: 'date', width: 13 },
    { key: 'month', label: 'Month', type: 'text', width: 10 },
    { key: 'document', label: 'Bill / Payment No.', type: 'text', width: 14 },
    // The bill itself, or the bill a payment settled.
    { key: 'billNumber', label: 'Purchase Bill No.', type: 'text', width: 15 },
    { key: 'theirBillNo', label: 'Supplier Bill No.', type: 'text', width: 16 },
    { key: 'source', label: 'Deducted', type: 'text', width: 12 },
    { key: 'supplier', label: 'Supplier', type: 'text', width: 28 },
    { key: 'pan', label: 'PAN', type: 'text', width: 13 },
    { key: 'deducteeType', label: 'Deductee Type', type: 'text', width: 14 },
    { key: 'section', label: 'Section', type: 'text', width: 9 },
    { key: 'sectionLabel', label: 'Nature of Payment', type: 'text', width: 26 },
    { key: 'amount', label: 'Amount Deducted On', type: 'money', total: 'sum' },
    { key: 'rate', label: 'Rate %', type: 'percent', total: 'none', width: 8 },
    { key: 'tds', label: 'TDS', type: 'money', total: 'sum' },
  ],

  // Every field in a column of its own (owner, 14 Dec 2026).
  register: { separateColumns: true },

  summary: {
    title: 'Biggest deductions in this period',
    columns: ['date', 'document', 'supplier', 'section', 'amount', 'tds'],
    by: 'tds',
    limit: 12,
  },

  pivot: {
    rows: ['section', 'supplier'],
    values: ['tds', 'amount'],
    slicers: ['month'],
    note: 'TDS by section, then supplier. The month slicer gives one month’s figure — what is paid to the government for that month.',
  },

  async run({ tx, params, rowCap }) {
    const range = dayRange(params)
    const q = params.q?.trim()
    const contains = (v: string) => ({ contains: v, mode: 'insensitive' as const })

    const billWhere: Prisma.PurchaseInvoiceWhereInput = {
      status: { not: 'CANCELLED' },
      tdsAmount: { gt: 0 },
      ...(params.supplierId ? { supplierId: params.supplierId } : {}),
      ...(params.brandId ? { AND: [billOfBrand(params.brandId)] } : {}),
      ...(range ? { billDate: range } : {}),
      ...(q
        ? {
            OR: [
              { billNumber: contains(q) },
              { supplierInvoiceNo: contains(q) },
              { supplier: { name: contains(q) } },
            ],
          }
        : {}),
    }
    const paymentWhere: Prisma.SupplierPaymentWhereInput = {
      status: 'POSTED',
      tdsAmount: { gt: 0 },
      ...(params.supplierId ? { supplierId: params.supplierId } : {}),
      // A payment's brand is its bill's.
      ...(params.brandId ? { invoice: billOfBrand(params.brandId) } : {}),
      ...(range ? { paymentDate: range } : {}),
      ...(q
        ? {
            OR: [
              { paymentNumber: contains(q) },
              { invoice: { supplierInvoiceNo: contains(q) } },
              // The old bill a payment settled (Part B); empty on every other payment, so it finds nothing more for them.
              { openingBillNo: contains(q) },
              { supplier: { name: contains(q) } },
            ],
          }
        : {}),
    }

    const wantBills = params.source !== 'PAYMENT'
    const wantPayments = params.source !== 'BILL'

    const [bills, payments] = await Promise.all([
      wantBills
        ? tx.purchaseInvoice.findMany({
            where: billWhere,
            take: rowCap,
            orderBy: [{ billDate: 'desc' }, { billNumber: 'desc' }],
            select: {
              id: true,
              billNumber: true,
              billDate: true,
              supplierInvoiceNo: true,
              taxableAmount: true,
              tdsSection: true,
              tdsRate: true,
              tdsAmount: true,
              tdsSectionRef: { select: { section: true, label: true } },
              supplier: { select: { name: true, pan: true } },
            },
          })
        : Promise.resolve([]),
      wantPayments
        ? tx.supplierPayment.findMany({
            where: paymentWhere,
            take: rowCap,
            orderBy: [{ paymentDate: 'desc' }, { paymentNumber: 'desc' }],
            select: {
              id: true,
              paymentNumber: true,
              paymentDate: true,
              amount: true,
              tdsAmount: true,
              invoice: { select: { billNumber: true, supplierInvoiceNo: true, taxableAmount: true, totalAmount: true } },
              // The old bill it settled, for a payment of one (Supplier Old Bills Part B, 24 Dec 2026).
              openingBillNo: true,
              // An advance has no bill: its section is its own, else the supplier's, as the books take it.
              supplier: { select: { name: true, pan: true, tdsSection: { select: { section: true, label: true } } } },
              tdsSectionRef: { select: { section: true, label: true } },
            },
          })
        : Promise.resolve([]),
    ])

    /*
     * Each row's TDS is its base × its rate (audit 14 Dec 2026). A bill's TDS can hold more than its own
     * deduction: pending TDS carried from earlier bills and taken here, and a catch-up on the year's earlier
     * bills when this one crosses the section's limit. Those are rows of their own, each with the base its
     * TDS was worked on; TDS kept back at payment is based on the bill's taxable value that payment
     * settled, not on cash plus GST.
     */
    const taken = await tx.pendingTds.findMany({
      where: {
        amount: { lt: 0 },
        OR: [{ billId: { in: bills.map((b) => b.id) } }, { paymentId: { in: payments.map((p) => p.id) } }],
      },
      select: { amount: true, billId: true, paymentId: true, tdsSection: { select: { section: true, label: true, rate: true } } },
    })
    const takenOn = (key: 'billId' | 'paymentId', id: string) => taken.filter((t) => t[key] === id)

    type Row = { date: Date; month: string; document: string; billNumber: string; theirBillNo: string; source: string; supplier: string; pan: string; deducteeType: string; section: string; sectionLabel: string; amount: number | null; rate: number | null; tds: number }
    const rows: Row[] = []
    const pendingRows = (base: Omit<Row, 'source' | 'section' | 'sectionLabel' | 'amount' | 'rate' | 'tds'>, source: string, list: typeof taken) => {
      for (const t of list) {
        const tds = round2(-Number(t.amount))
        const rate = t.tdsSection ? Number(t.tdsSection.rate) / 100 : null
        rows.push({ ...base, source, section: t.tdsSection?.section ?? '', sectionLabel: t.tdsSection?.label ?? '', amount: rate ? round2(tds / rate) : null, rate, tds })
      }
    }

    for (const b of bills) {
      const head = { date: b.billDate, month: MONTH.format(b.billDate), document: b.billNumber, billNumber: b.billNumber, theirBillNo: b.supplierInvoiceNo ?? '', supplier: b.supplier.name, pan: b.supplier.pan ?? '', deducteeType: deducteeTypeOf(b.supplier.pan) }
      const mine = takenOn('billId', b.id)
      const own = round2(Number(b.tdsAmount) + mine.reduce((s, t) => s + Number(t.amount), 0))
      const rate = b.tdsRate == null ? null : Number(b.tdsRate) / 100
      const taxable = round2(Number(b.taxableAmount))
      const section = { section: b.tdsSectionRef?.section ?? b.tdsSection ?? '', sectionLabel: b.tdsSectionRef?.label ?? '' }
      if (own > 0.005) {
        const onThis = rate ? round2(taxable * rate) : own
        if (rate && own > onThis + 0.5) {
          rows.push({ ...head, ...section, source: SOURCE_WORDS.BILL, amount: taxable, rate, tds: onThis })
          const extra = round2(own - onThis)
          rows.push({ ...head, ...section, source: 'On the bill — catch-up on earlier bills', amount: round2(extra / rate), rate, tds: extra })
        } else {
          rows.push({ ...head, ...section, source: SOURCE_WORDS.BILL, amount: taxable, rate, tds: own })
        }
      }
      pendingRows(head, 'On the bill — pending TDS taken', mine)
    }

    for (const p of payments) {
      // The bill a payment settled: its purchase bill, else the old bill it paid ("Old bill 2627/0012"); an advance has neither.
      const settled = p.invoice?.billNumber ?? (p.openingBillNo != null ? `Old bill ${p.openingBillNo}` : '')
      const head = { date: p.paymentDate, month: MONTH.format(p.paymentDate), document: p.paymentNumber, billNumber: settled, theirBillNo: p.invoice?.supplierInvoiceNo ?? '', supplier: p.supplier.name, pan: p.supplier.pan ?? '', deducteeType: deducteeTypeOf(p.supplier.pan) }
      const mine = takenOn('paymentId', p.id)
      const own = round2(Number(p.tdsAmount) + mine.reduce((s, t) => s + Number(t.amount), 0))
      if (own > 0.005) {
        // The bill's taxable value this payment settled: (cash + TDS) out of the bill total.
        const total = Number(p.invoice?.totalAmount ?? 0)
        // An advance, or a payment of an old bill (Part B), has no purchase bill
        // to take a base or section from: TDS is on the whole of it (cash +
        // TDS), under its own section, else the supplier's.
        const noPurchaseBill = !p.invoice
        const base = noPurchaseBill ? round2(Number(p.amount) + Number(p.tdsAmount)) : total > 0 ? round2(Number(p.invoice?.taxableAmount ?? 0) * ((Number(p.amount) + Number(p.tdsAmount)) / total)) : null
        const section = noPurchaseBill ? (p.tdsSectionRef ?? p.supplier.tdsSection) : null
        rows.push({ ...head, source: SOURCE_WORDS.PAYMENT, section: section?.section ?? '', sectionLabel: section?.label ?? '', amount: base, rate: base ? round2((own / base) * 10000) / 10000 : null, tds: own })
      }
      pendingRows(head, 'At payment — pending TDS taken', mine)
    }
    rows.sort((a, b) => b.date.getTime() - a.date.getTime())

    // ── The position ──────────────────────────────────────────────────────
    const totalTds = round2(rows.reduce((s, r) => s + r.tds, 0))
    const totalOn = round2(rows.reduce((s, r) => s + (r.amount ?? 0), 0))
    const suppliers = new Set(rows.map((r) => r.supplier))
    const noPan = rows.filter((r) => !r.pan.trim())
    const noPanTds = round2(noPan.reduce((s, r) => s + r.tds, 0))
    const noSection = rows.filter((r) => !r.section)

    // ── The cuts ──────────────────────────────────────────────────────────
    const bySection = new Map<string, number>()
    const bySupplier = new Map<string, number>()
    for (const r of rows) {
      const key = r.section || 'No section'
      bySection.set(key, (bySection.get(key) ?? 0) + r.tds)
      bySupplier.set(r.supplier, (bySupplier.get(r.supplier) ?? 0) + r.tds)
    }

    const panels: Panel[] = [
      {
        title: 'TDS by section',
        question: 'ranking',
        format: 'money',
        points: [...bySection]
          .map(([label, value]) => ({ label, value: round2(value) }))
          .sort((a, b) => b.value - a.value),
      },
      {
        title: 'Suppliers with the most TDS kept back',
        question: 'ranking',
        format: 'money',
        points: topWithRest(
          [...bySupplier].map(([label, value]) => ({ label, value: round2(value) })),
          8
        ),
      },
    ]

    const exceptions: Exception[] = [
      {
        label: 'Deducted with no PAN on file',
        value: noPanTds || null,
        format: 'money',
        basis: `across ${noPan.length} ${noPan.length === 1 ? 'deduction' : 'deductions'} — the return needs a PAN for each`,
        tone: 'bad',
      },
      {
        label: 'No section recorded',
        value: noSection.length || null,
        format: 'integer',
        basis: 'deductions taken at payment or on older bills — give them a section in the return',
        tone: 'warn',
      },
    ]

    const months = byMonth(rows, (r) => r.date, (r) => r.tds)
    const biggestSection = [...bySection].sort((a, b) => b[1] - a[1])[0]

    return {
      rows,
      // Only when the cap bit: then the real count, so the file says it is partial.
      totalRows:
        bills.length >= rowCap || payments.length >= rowCap
          ? (await tx.purchaseInvoice.count({ where: billWhere })) +
            (await tx.supplierPayment.count({ where: paymentWhere }))
          : undefined,
      analysis: {
        headline:
          rows.length === 0
            ? `No TDS was deducted in ${periodLabel(params).toLowerCase()}.`
            : `₹${totalTds.toLocaleString('en-IN')} of TDS kept back from ${suppliers.size} ${
                suppliers.size === 1 ? 'supplier' : 'suppliers'
              } — ${periodLabel(params).toLowerCase()}.`,
        kpis: [
          {
            label: 'TDS deducted',
            value: rows.length ? totalTds : null,
            format: 'money',
            basis: `across ${rows.length} ${rows.length === 1 ? 'deduction' : 'deductions'}`,
          },
          {
            label: 'Deducted on',
            value: rows.length ? totalOn : null,
            format: 'money',
            basis: 'value before GST',
          },
          {
            label: 'Suppliers',
            value: rows.length ? suppliers.size : null,
            format: 'integer',
            basis: 'with TDS kept back',
          },
        ],
        exceptions,
        trend: months.length
          ? { title: 'TDS deducted by month', valueLabel: 'TDS', format: 'money', points: months }
          : undefined,
        panels,
        insights: [
          ...(biggestSection
            ? [`${biggestSection[0]} is the largest section, at ₹${round2(biggestSection[1]).toLocaleString('en-IN')}.`]
            : []),
          ...(noPan.length
            ? [`${noPan.length} ${noPan.length === 1 ? 'deduction is' : 'deductions are'} for a supplier with no PAN on file. Add it in Masters → Suppliers before the return is filed.`]
            : []),
        ],
        caveats: [
          'This lists the TDS deducted. Paying it to the government, and the challan for it, are not recorded in the ERP yet — check them against your challans.',
          'Rates and limits come from Settings → Company → TDS sections, as your accountant set them up.',
        ],
      },
    }
  },
}

/**
 * TDS still to deduct (owner, 12 Dec 2026): a catch-up a job worker's bill
 * could not carry, pending on the supplier until their next bill or payment
 * takes it. One row a supplier with something pending.
 */
export const tdsPendingRegister: ReportDefinition = {
  id: 'tds-pending',
  module: 'purchase',
  title: 'TDS Pending',
  description: 'TDS still to deduct from suppliers — a catch-up a bill could not carry — until their next bill or payment takes it.',
  filters: [
    supplierFilter,
    { key: 'asOn', label: 'As on', type: 'date', help: 'What was still to deduct at the end of this day; blank for today' },
  ],
  columns: [
    { key: 'supplier', label: 'Supplier', type: 'text', width: 28 },
    { key: 'pan', label: 'PAN', type: 'text', width: 13 },
    { key: 'deducteeType', label: 'Deductee Type', type: 'text', width: 14 },
    // The section the next bill or payment takes it under: the latest it was carried in (tdsPending.service).
    { key: 'section', label: 'Section', type: 'text', width: 9 },
    { key: 'carried', label: 'Carried (₹)', type: 'money', total: 'sum' },
    { key: 'taken', label: 'Taken Since (₹)', type: 'money', total: 'sum' },
    { key: 'pending', label: 'Pending (₹)', type: 'money', total: 'sum' },
    { key: 'since', label: 'Pending Since', type: 'date', width: 13 },
    { key: 'days', label: 'Days Pending', type: 'integer', width: 12 },
    { key: 'arose', label: 'Arose On', type: 'text', width: 30 },
  ],
  // Every field in a column of its own (owner, 14 Dec 2026).
  register: { separateColumns: true },
  /*
   * Oldest carried, first taken (audit 14 Dec 2026). Pending Since and Arose On
   * are the carries still open: the tab used to give the first carry ever and
   * every bill that ever carried, though those were long deducted, and the
   * first section rather than the one the next deduction is made under.
   */
  async run({ tx, params, rowCap }) {
    const asOn = params.asOn ? istDayEnd(params.asOn) : undefined
    const entries = await tx.pendingTds.findMany({
      where: {
        ...(params.supplierId ? { supplierId: params.supplierId } : {}),
        ...(asOn ? { createdAt: { lte: asOn } } : {}),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { supplierId: true, amount: true, createdAt: true, supplier: { select: { name: true, pan: true } }, tdsSection: { select: { section: true } }, bill: { select: { billNumber: true } } },
    })
    type Open = { amount: number; at: Date; bill: string | null }
    const by = new Map<string, { supplier: string; pan: string; section: string; carried: number; taken: number; open: Open[] }>()
    for (const e of entries) {
      const x = by.get(e.supplierId) ?? { supplier: e.supplier.name, pan: e.supplier.pan ?? '', section: '', carried: 0, taken: 0, open: [] }
      const amt = Number(e.amount)
      if (amt > 0) {
        x.carried += amt
        x.open.push({ amount: amt, at: e.createdAt, bill: e.bill?.billNumber ?? null })
        x.section = e.tdsSection?.section ?? x.section
      } else {
        // A deduction takes the oldest carry first.
        let left = -amt
        x.taken += left
        while (left > 0.005 && x.open.length) {
          const used = Math.min(x.open[0].amount, left)
          x.open[0].amount -= used
          left -= used
          if (x.open[0].amount <= 0.005) x.open.shift()
        }
      }
      by.set(e.supplierId, x)
    }
    const out = [...by.values()]
      .map((x) => {
        const since = x.open[0]?.at ?? null
        return {
          supplier: x.supplier,
          pan: x.pan,
          deducteeType: deducteeTypeOf(x.pan),
          section: x.section,
          carried: round2(x.carried),
          taken: round2(x.taken),
          pending: round2(x.carried - x.taken),
          since,
          // In India's days (the live API runs on UTC), to the day asked for.
          days: since ? Math.max(0, istDaysBetween(since, asOn ?? new Date())) : null,
          arose: [...new Set(x.open.map((o) => o.bill).filter((b): b is string => Boolean(b)))].join(', '),
        }
      })
      .filter((x) => x.pending > 0.005)
      .sort((a, b) => b.pending - a.pending)
    return { rows: out.slice(0, rowCap), ...(out.length > rowCap ? { totalRows: out.length } : {}) }
  },
}
