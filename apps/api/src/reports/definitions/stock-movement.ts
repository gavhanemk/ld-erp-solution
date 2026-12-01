import { Prisma } from '@prisma/client'
import type { Panel, ReportDefinition } from '../types'
import { byMonth, dateRangeFilters, periodLabel, round2, shadeColumns, sumByItem } from './shared'
import {
  BUCKET_LABEL,
  BUCKET_TONE,
  brandShareFilter,
  bucketOf,
  categoryFilter,
  colourFilter,
  daysBetween,
  designNoFilter,
  itemKindFilter,
  loadCategories,
  loadItemKinds,
  ownershipFilter,
  ownershipsOf,
  partOf,
  rupees,
  shareAsked,
  warehouseFilter,
  type Bucket,
} from './inventory-shared'

const r3 = (n: number) => Math.round(n * 1000) / 1000

/** The movements that go out of stock: shown as positive figures in their own columns. */
const OUTWARD: Bucket[] = ['issue', 'sale']

/**
 * Opening, what came in and went out, and closing — item by item.
 *
 * The stock statement for a period. Each movement is put under what it was
 * (bought, issued, made, sent for job work, counted) so the reader sees why a
 * balance moved, not just that it did. Turnover and days of cover are worked
 * out from the same figures.
 *
 * 30 Nov 2026 (the Movement by Item tab of the Stock Movement Register): each
 * kind reads net — floor returns off Issued, sales returns off Despatched,
 * cancelled GRNs off Bought — and every row adds up: opening + opening entries
 * + bought + customer material + made + job work + transfers + reallocations
 * + adjustments + stock in − issued − despatched = closing. Made in production
 * and brand reallocations have their own columns (they were filed under job
 * work and adjustments). Fixed assets are not stock and are left out.
 *
 * 1 Dec 2026: an Owner column. With Both asked for, our stock and each
 * customer's material are rows of their own, never added into one.
 */
export const stockMovement: ReportDefinition = {
  id: 'stock-movement',
  module: 'inventory',
  title: 'Stock Movement Summary',
  description:
    'For each item and store: opening stock, what was bought, made, issued, despatched, sent for job work, moved and counted in the period, and closing stock — with values, turnover and days of cover.',
  filters: [...dateRangeFilters, warehouseFilter, categoryFilter, itemKindFilter, brandShareFilter, designNoFilter, colourFilter, ownershipFilter],
  columns: [
    { key: 'category', label: 'Category', type: 'text', width: 18 },
    { key: 'itemCode', label: 'Item Code', type: 'text', width: 16 },
    { key: 'item', label: 'Item', type: 'text', width: 30 },
    ...shadeColumns,
    { key: 'store', label: 'Store', type: 'text', width: 18 },
    // Whose stock (1 Dec 2026): ours, or the customer's own material, never one row of both.
    { key: 'owner', label: 'Owner', type: 'text', width: 20 },
    { key: 'uom', label: 'UOM', type: 'text', width: 8 },
    { key: 'opening', label: 'Opening', type: 'qty', total: 'sum' },
    { key: 'openingEntry', label: 'Opening Entry', type: 'qty', total: 'sum' },
    { key: 'purchase', label: 'Bought (Net)', type: 'qty', total: 'sum' },
    { key: 'customer', label: 'Customer Material', type: 'qty', total: 'sum' },
    { key: 'production', label: 'Made in Production', type: 'qty', total: 'sum' },
    { key: 'issue', label: 'Issued (Net)', type: 'qty', total: 'sum' },
    { key: 'sale', label: 'Despatched (Net)', type: 'qty', total: 'sum' },
    { key: 'jobwork', label: 'Job Work (Net)', type: 'qty', total: 'sum' },
    { key: 'transfer', label: 'Transfers (Net)', type: 'qty', total: 'sum' },
    { key: 'reallocation', label: 'Brand Reallocation', type: 'qty', total: 'sum' },
    { key: 'adjustment', label: 'Adjusted', type: 'qty', total: 'sum' },
    { key: 'stockin', label: 'Stock in (no PO)', type: 'qty', total: 'sum' },
    { key: 'closing', label: 'Closing', type: 'qty', total: 'sum' },
    { key: 'openingValue', label: 'Opening Value', type: 'money', total: 'sum' },
    { key: 'inValue', label: 'Value In', type: 'money', total: 'sum' },
    { key: 'outValue', label: 'Value Out', type: 'money', total: 'sum' },
    { key: 'closingValue', label: 'Closing Value', type: 'money', total: 'sum' },
  ],
  summary: {
    title: 'Items that moved the most value',
    columns: ['item', 'store', 'opening', 'issue', 'closing', 'outValue'],
    by: 'outValue',
    limit: 12,
  },
  pivot: {
    rows: ['category', 'item'],
    values: ['openingValue', 'inValue', 'outValue', 'closingValue'],
    slicers: ['store', 'owner'],
    note: 'Values add up across items; quantities only within one item.',
  },

  async run({ tx, params, rowCap }) {
    const from = params.from ? new Date(`${params.from}T00:00:00`) : new Date(0)
    const to = params.to ? new Date(`${params.to}T23:59:59.999`) : new Date()
    const owners = ownershipsOf(params)
    const [cats, kinds] = await Promise.all([loadCategories(tx), loadItemKinds(tx)])
    const catIds = cats.under(params.categoryId)
    // A brand share is our own stock: central is ours with no brand, never a customer's.
    const share = shareAsked(params)
    const design = partOf(params.designNo)
    const colour = partOf(params.colour)
    const shareSql = share === undefined ? Prisma.sql`TRUE` : Prisma.sql`s.ownership::text = 'OWNED' AND s."brandId" IS NOT DISTINCT FROM ${share}::text`
    const filters = Prisma.sql`
        s.ownership::text IN (${Prisma.join(owners)})
        AND i.type::text <> 'FIXED_ASSET'
        AND (${params.warehouseId ?? null}::text IS NULL OR s."warehouseId" = ${params.warehouseId ?? null})
        AND (${catIds}::text[] IS NULL OR i."categoryId" = ANY(${catIds}::text[]))
        AND (${design}::text IS NULL OR i."designNo" ILIKE ${design})
        AND (${colour}::text IS NULL OR i.color ILIKE ${colour})
        AND ${shareSql}`

    const found = await tx.$queryRaw<
      Array<{
        itemId: string
        itemCode: string
        itemName: string
        categoryId: string
        itemType: string
        designNo: string | null
        colour: string | null
        size: string | null
        uom: string
        warehouseId: string
        store: string
        ownership: string
        ownerCustomerId: string | null
        owner: string | null
        type: string
        ref: string | null
        before: boolean
        qty: number
        value: number
        inValue: number
        outValue: number
      }>
    >`
      SELECT i.id AS "itemId", i.code AS "itemCode", i.name AS "itemName", i."categoryId", i.type::text AS "itemType",
             i."designNo", CASE WHEN i."styleId" IS NULL THEN i.color END AS colour, i.size,
             u.symbol AS uom, w.id AS "warehouseId", w.name AS store,
             s.ownership::text AS ownership, s."ownerCustomerId", cust.name AS owner,
             s."transactionType"::text AS type, s."referenceType" AS ref,
             (s."transactionDate" < ${from}) AS before,
             SUM(s."inQty" - s."outQty")::float8 AS qty,
             SUM((s."inQty" - s."outQty") * COALESCE(s."unitRate", 0))::float8 AS value,
             SUM(s."inQty" * COALESCE(s."unitRate", 0))::float8 AS "inValue",
             SUM(s."outQty" * COALESCE(s."unitRate", 0))::float8 AS "outValue"
      FROM ld_erp.stock_ledger s
      JOIN ld_erp.items i ON i.id = s."itemId"
      JOIN ld_erp.uom u ON u.id = i."uomId"
      JOIN ld_erp.warehouses w ON w.id = s."warehouseId"
      LEFT JOIN ld_erp.customers cust ON cust.id = s."ownerCustomerId"
      WHERE s."transactionDate" <= ${to} AND ${filters}
      -- By position: the "before" column is a parameter, and Postgres will not
      -- match a second copy of it in GROUP BY to the one in SELECT.
      GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17
    `

    type Row = {
      category: string
      itemCode: string
      item: string
      designNo: string
      colour: string
      size: string
      store: string
      owner: string
      uom: string
      opening: number
      openingEntry: number
      openingValue: number
      closing: number
      closingValue: number
      inValue: number
      outValue: number
    } & Record<Exclude<Bucket, 'opening'>, number>
    const byKey = new Map<string, Row>()
    // Value moved by kind across the period, for the KPIs and the panel.
    const valueByBucket = new Map<Bucket, number>()
    for (const f of found) {
      // Fabric, thread and the rest by the item's category line.
      if (!kinds.wanted(params.kind, kinds.kindOf(f.itemType, f.categoryId))) continue
      // Ours and each customer's apart: a customer's material is never added into our row.
      const key = `${f.itemId}|${f.warehouseId}|${f.ownership}|${f.ownerCustomerId ?? ''}`
      let r = byKey.get(key)
      if (!r) {
        r = {
          category: cats.names(f.categoryId).category,
          itemCode: f.itemCode,
          item: f.itemName,
          designNo: f.designNo ?? '',
          colour: f.colour ?? '',
          size: f.size ?? '',
          store: f.store,
          owner: f.ownership === 'OWNED' ? 'Ours' : (f.owner ?? 'Customer'),
          uom: f.uom,
          opening: 0,
          openingValue: 0,
          closing: 0,
          closingValue: 0,
          inValue: 0,
          outValue: 0,
          openingEntry: 0,
          purchase: 0,
          customer: 0,
          issue: 0,
          production: 0,
          jobwork: 0,
          transfer: 0,
          reallocation: 0,
          adjustment: 0,
          stockin: 0,
          sale: 0,
        }
        byKey.set(key, r)
      }
      r.closing += f.qty
      r.closingValue += f.value
      if (f.before) {
        r.opening += f.qty
        r.openingValue += f.value
        continue
      }
      const b = bucketOf(f.type, f.ref)
      if (b === 'opening') r.openingEntry += f.qty
      // What went out reads as a positive figure, less what came back.
      else if (OUTWARD.includes(b)) r[b as 'issue' | 'sale'] += -f.qty
      else r[b] += f.qty
      r.inValue += f.inValue
      r.outValue += f.outValue
      // Moves inside the mill (between stores, to the job work godown) are
      // not value gained or lost, so the panel shows the net per kind.
      valueByBucket.set(b, (valueByBucket.get(b) ?? 0) + f.value)
    }

    const all = [...byKey.values()]
      .map((r) => ({
        ...r,
        opening: r3(r.opening),
        openingEntry: r3(r.openingEntry),
        purchase: r3(r.purchase),
        customer: r3(r.customer),
        production: r3(r.production),
        issue: r3(r.issue),
        sale: r3(r.sale),
        jobwork: r3(r.jobwork),
        transfer: r3(r.transfer),
        reallocation: r3(r.reallocation),
        adjustment: r3(r.adjustment),
        stockin: r3(r.stockin),
        closing: r3(r.closing),
        openingValue: round2(r.openingValue),
        closingValue: round2(r.closingValue),
        inValue: round2(r.inValue),
        outValue: round2(r.outValue),
      }))
      .filter((r) => r.opening || r.closing || r.inValue || r.outValue)
      .sort(
        (a, b) =>
          a.item.localeCompare(b.item) ||
          a.itemCode.localeCompare(b.itemCode) ||
          a.store.localeCompare(b.store) ||
          // Ours first, then each customer's.
          Number(a.owner !== 'Ours') - Number(b.owner !== 'Ours') ||
          a.owner.localeCompare(b.owner),
      )
    const rows = all.slice(0, rowCap)

    const openingValue = round2(all.reduce((s, r) => s + r.openingValue, 0))
    const closingValue = round2(all.reduce((s, r) => s + r.closingValue, 0))
    const issuedValue = round2(-(valueByBucket.get('issue') ?? 0))
    const despatchedValue = round2(-(valueByBucket.get('sale') ?? 0))
    // What left stock for use: issued to production and despatched, each net of returns.
    const usedValue = round2(issuedValue + despatchedValue)
    const boughtValue = round2(valueByBucket.get('purchase') ?? 0)
    const days = Math.max(1, daysBetween(params.from ? from : (await firstMovement(tx)) ?? to, to))
    const avgStock = (openingValue + closingValue) / 2
    const turnover = avgStock > 0 ? usedValue / avgStock : null
    const cover = usedValue > 0 ? Math.round(closingValue / (usedValue / days)) : null

    // Issued to production by month, net of floor returns — the same figure as the Issued KPI.
    const monthlyRows = await tx.$queryRaw<Array<{ day: Date; itemType: string; categoryId: string; value: number }>>`
      SELECT s."transactionDate" AS day, i.type::text AS "itemType", i."categoryId",
             ((s."outQty" - s."inQty") * COALESCE(s."unitRate", 0))::float8 AS value
      FROM ld_erp.stock_ledger s
      JOIN ld_erp.items i ON i.id = s."itemId"
      WHERE s."transactionDate" BETWEEN ${from} AND ${to} AND ${filters}
        AND (s."transactionType"::text = 'ISSUE'
             OR (s."transactionType"::text = 'RETURN' AND s."referenceType" IN ('MR_RETURN', 'MR_RETURN_CANCELLED', 'SAMPLING')))`
    const monthly = byMonth(
      monthlyRows.filter((m) => kinds.wanted(params.kind, kinds.kindOf(m.itemType, m.categoryId))),
      (m) => m.day,
      (m) => Number(m.value),
    )

    // By item code: one name in two designs is two items.
    const movers = sumByItem(all, (r) => r.outValue)
    const idle = all.filter((r) => r.closing > 0 && r.inValue === 0 && r.outValue === 0)
    const idleValue = round2(idle.reduce((s, r) => s + r.closingValue, 0))

    const insights: string[] = []
    if (turnover !== null)
      insights.push(
        turnover >= 0.1
          ? `Stock turned ${turnover.toFixed(1)} times in ${days} days: ${rupees(usedValue)} issued and despatched against ${rupees(avgStock)} held on average.`
          : `Stock barely turned: ${rupees(usedValue)} issued and despatched in ${days} days against ${rupees(avgStock)} held on average.`,
      )
    if (cover !== null)
      insights.push(
        cover <= 730
          ? `Closing stock covers about ${cover} days of use at the rate of this period.`
          : 'At the rate material was used in this period, closing stock would last more than two years.',
      )
    if (idle.length) insights.push(`${idle.length} item-store lines worth ${rupees(idleValue)} did not move at all in the period.`)
    const adj = round2(valueByBucket.get('adjustment') ?? 0)
    if (adj) insights.push(`Stock adjustments (counts and manual corrections) ${adj < 0 ? 'wrote off' : 'added'} ${rupees(Math.abs(adj))} in the period.`)

    return {
      rows,
      totalRows: all.length > rowCap ? all.length : undefined,
      analysis: {
        headline: all.length
          ? `${periodLabel(params)}: stock went from ${rupees(openingValue)} to ${rupees(closingValue)}.`
          : 'No stock moved in this period.',
        kpis: [
          { label: 'Opening value', value: all.length ? openingValue : null, format: 'money', basis: 'at the start of the period' },
          { label: 'Bought (net of returns)', value: all.length ? boughtValue : null, format: 'money', basis: 'received on GRNs less returns' },
          { label: 'Issued to production', value: all.length ? issuedValue : null, format: 'money', basis: 'against requisitions and samples, less floor returns' },
          { label: 'Despatched', value: all.length ? despatchedValue : null, format: 'money', basis: 'on challans, less sales returns' },
          { label: 'Closing value', value: all.length ? closingValue : null, format: 'money', basis: 'at the end of the period' },
          {
            label: 'Days of cover',
            value: cover !== null && cover <= 730 ? cover : null,
            format: 'days',
            basis: cover !== null && cover > 730 ? 'over two years at this rate of use' : 'closing stock ÷ daily issues and despatches',
          },
        ],
        trend:
          monthly.length > 1
            ? { title: 'Value issued to production, by month', valueLabel: 'Issued', format: 'money', points: monthly }
            : undefined,
        panels: (
          [
            {
              title: 'Net value moved, by kind',
              question: 'comparison',
              format: 'money',
              points: (['purchase', 'stockin', 'customer', 'production', 'issue', 'sale', 'jobwork', 'transfer', 'reallocation', 'adjustment', 'opening'] as Bucket[])
                .map((b) => ({ label: BUCKET_LABEL[b], value: round2(Math.abs(valueByBucket.get(b) ?? 0)), tone: BUCKET_TONE[b] }))
                .filter((p) => p.value > 0),
            },
            {
              title: 'Most value issued, by item',
              question: 'ranking',
              format: 'money',
              points: movers.sort((a, b) => b.value - a.value).slice(0, 10),
            },
          ] as Panel[]
        ).filter((p) => p.points.some((x) => x.value > 0)),
        insights,
        caveats: [
          params.ownership && params.ownership !== 'OWNED'
            ? "Customers' material has no value, so it only moves the quantity columns. Each customer's material is a row of its own, apart from ours — read quantities owner by owner."
            : "Our own stock only. Customers' material is in Job Work & Customer Material.",
          'Each kind reads net: Bought less goods returned to suppliers, Issued less what the floor returned, Despatched less what customers returned. Opening + everything that came in − Issued − Despatched = Closing.',
          'Transfers, job work and brand reallocations move stock inside the mill; across all stores and brands they net to nought, except material lost or converted at the job worker.',
          'A cancelled document is reversed in the ledger, so it nets to nought here rather than being left out. Fixed assets are not stock and are left out.',
        ],
      },
    }
  },
}

async function firstMovement(tx: Prisma.TransactionClient): Promise<Date | null> {
  const r = await tx.stockLedger.findFirst({ orderBy: { transactionDate: 'asc' }, select: { transactionDate: true } })
  return r?.transactionDate ?? null
}
