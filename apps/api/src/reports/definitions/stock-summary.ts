import { Prisma } from '@prisma/client'
import type { Panel, ReportDefinition, ReportFilter } from '../types'
import { itemShadeText } from '../../lib/fabric'
import { itemAndVariants, round2, sumByItem, topWithRest } from './shared'
import {
  asOnEnd,
  asOnFilter,
  asOnLabel,
  brandShareFilter,
  categoryFilter,
  colourFilter,
  costCentreFilter,
  designNoFilter,
  itemKindFilter,
  loadCategories,
  loadCostCentres,
  loadItemKinds,
  ownershipFilter,
  ownershipsOf,
  partOf,
  pctOf,
  rupees,
  shareAsked,
  warehouseFilter,
} from './inventory-shared'

/**
 * What is in the stores, and what it is worth.
 *
 * One row per item per store (and per customer, for their material), as at
 * the end of a chosen day. The figure a stock statement, an insurance
 * declaration or a month-end close starts from.
 */
/*
 * 30 Nov 2026: Fabric Stock is this report's fabric (old links open it with
 * What = Fabric), with design, colour and brand filters. A department's floor
 * is work in progress whatever kind it was saved as. Free and reserved are
 * today's figures, blank for a past day; free is never on a floor, at a job
 * worker's or in a sample store. The headline figures cover every row asked
 * for, not only the rows that fit on the register.
 *
 * 1 Dec 2026: a finished good is one row per garment size, in the Size column
 * a variant's size uses; a Customer filter beside Whose stock. The figures
 * are still our own stock only.
 */

/** A variant's size (30 Nov 2026), as the Parameter Master names it, or a finished good's garment size. */
const sizeFilter: ReportFilter = { key: 'size', label: 'Size', type: 'text', help: 'Part of a size' }
/** An item, or a parent with every one of its colours and sizes. */
const variantsFilter: ReportFilter = { key: 'parentItemId', label: 'Item & its variants', emptyLabel: 'Every item', type: 'select', optionsFrom: 'items', wide: true, help: 'Pick an item; a parent brings all its variants' }
/** One customer's own material (1 Dec 2026): picking one shows their material only, whatever Whose stock says. */
const customerFilter: ReportFilter = { key: 'customerId', label: 'Customer', type: 'select', optionsFrom: 'customers', help: "Only this customer's own material" }

/** Stores whose stock is never free to use: nothing is issued from them, or it is already in work. */
const NOT_FREE = ['QC_HOLD', 'REJECTED', 'SCRAP', 'TRANSIT', 'SAMPLE', 'WIP', 'JOB_WORK']

/** A store's kind, as Masters → Warehouses says it. */
const KIND_LABEL: Record<string, string> = {
  GENERAL: 'General store',
  RAW_MATERIAL: 'Raw material',
  WIP: 'Work in progress',
  FINISHED_GOODS: 'Finished goods',
  QC_HOLD: 'Held for QC',
  REJECTED: 'Rejected',
  SCRAP: 'Scrap',
  JOB_WORK: 'At a job worker',
  TRANSIT: 'In transit',
  SAMPLE: 'Samples',
}

export const stockSummary: ReportDefinition = {
  id: 'stock-summary',
  module: 'inventory',
  title: 'Stock Summary',
  description:
    'Stock on hand item by item and store by store, on any date — good, B-grade, to inspect and rejected apart, what is reserved, what is free, average rate and value.',
  filters: [asOnFilter, warehouseFilter, categoryFilter, itemKindFilter, variantsFilter, brandShareFilter, designNoFilter, colourFilter, sizeFilter, costCentreFilter, ownershipFilter, customerFilter],
  columns: [
    { key: 'category', label: 'Category', type: 'text', width: 18 },
    { key: 'subCategory', label: 'Sub-category', type: 'text', width: 18 },
    { key: 'itemCode', label: 'Item Code', type: 'text', width: 16 },
    { key: 'item', label: 'Item', type: 'text', width: 30 },
    // A fabric's design and colour, or a finished good's colour, from the item.
    { key: 'designNo', label: 'Design No.', type: 'text', width: 12 },
    { key: 'colour', label: 'Colour', type: 'text', width: 12 },
    // A variant's size (Parameter Master); its code is the variant's own, parent/colour-size.
    // A finished good's garment size (1 Dec 2026): one row per size it is stocked in.
    { key: 'size', label: 'Size', type: 'text', width: 8 },
    { key: 'store', label: 'Store', type: 'text', width: 18 },
    // Whose share (multi-brand phase 5): a brand's earmark, or Central. The rows of one item and store add up to its stock.
    { key: 'brand', label: 'Brand Share', type: 'text', width: 14 },
    { key: 'owner', label: 'Owner', type: 'text', width: 20 },
    { key: 'uom', label: 'UOM', type: 'text', width: 8 },
    { key: 'storeKind', label: 'Store Kind', type: 'text', width: 14 },
    { key: 'qty', label: 'On Hand', type: 'qty', total: 'sum' },
    { key: 'good', label: 'Good', type: 'qty', total: 'sum' },
    { key: 'bGrade', label: 'B-grade', type: 'qty', total: 'sum' },
    // Back from job work and waiting for inspection (grade Q): in the value, never free (docs/15 §3).
    { key: 'toInspect', label: 'To inspect', type: 'qty', total: 'sum' },
    { key: 'held', label: 'Rejected / Held', type: 'qty', total: 'sum' },
    { key: 'reserved', label: 'Reserved', type: 'qty', total: 'sum' },
    { key: 'free', label: 'Free', type: 'qty', total: 'sum' },
    { key: 'rate', label: 'Avg Rate', type: 'money', total: 'none' },
    { key: 'value', label: 'Value', type: 'money', total: 'sum' },
    { key: 'lastMoved', label: 'Last Movement', type: 'date', width: 14 },
  ],
  summary: {
    title: 'Biggest stock holdings by value',
    columns: ['item', 'store', 'qty', 'uom', 'rate', 'value'],
    by: 'value',
    limit: 12,
  },
  pivot: {
    rows: ['category', 'item'],
    values: ['qty', 'value'],
    slicers: ['store', 'owner'],
    note: 'Open a category to see its items. Read quantity totals per item — units differ between items.',
  },

  async run({ tx, params, rowCap }) {
    const end = asOnEnd(params)
    // A customer picked is their material alone, never ours beside it.
    const customer = params.customerId || null
    const owners = customer ? (['CUSTOMER_OWNED'] as const) : ownershipsOf(params)
    const [cats, kinds, centres] = await Promise.all([loadCategories(tx), loadItemKinds(tx), loadCostCentres(tx)])
    const catIds = cats.under(params.categoryId)
    // Free and reserved are today's: what was held on a past day is not kept.
    const today = !params.asOn || params.asOn >= new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10)
    const share = shareAsked(params)
    const design = partOf(params.designNo)
    const colour = partOf(params.colour)
    const size = partOf(params.size)
    // The item picked, and every variant when it is a parent (the one rule every item filter keeps).
    const itemIds = await itemAndVariants(tx, params.parentItemId)
    // A cost centre's stock is what is on its floor and on the floors of the departments under it.
    const centreIds = params.departmentId ? centres.under(params.departmentId) : null

    const found = await tx.$queryRaw<
      Array<{
        itemId: string
        itemCode: string
        itemName: string
        designNo: string | null
        colour: string | null
        size: string | null
        styleId: string | null
        categoryId: string
        type: string
        uom: string
        warehouseId: string
        store: string
        ownership: string
        owner: string | null
        brandId: string | null
        brand: string | null
        garmentSize: string | null
        qty: number
        good: number
        bGrade: number
        toInspect: number
        held: number
        inspectValue: number
        storeKind: string
        storePurpose: string
        value: number
        lastMoved: Date
      }>
    >`
      SELECT i.id AS "itemId", i.code AS "itemCode", i.name AS "itemName", i."categoryId", i.type::text AS type,
             i."designNo", i.color AS colour, i.size, i."styleId",
             u.symbol AS uom, w.id AS "warehouseId", w.name AS store,
             s.ownership::text AS ownership, cust.name AS owner, s."brandId", b.name AS brand,
             -- A finished good is stocked size by size: one row for each.
             COALESCE(z.label, z.code) AS "garmentSize",
             SUM(s."inQty" - s."outQty")::float8 AS qty,
             COALESCE(SUM(s."inQty" - s."outQty") FILTER (WHERE s.grade = 'A'), 0)::float8 AS good,
             COALESCE(SUM(s."inQty" - s."outQty") FILTER (WHERE s.grade = 'B'), 0)::float8 AS "bGrade",
             COALESCE(SUM(s."inQty" - s."outQty") FILTER (WHERE s.grade = 'Q'), 0)::float8 AS "toInspect",
             COALESCE(SUM(s."inQty" - s."outQty") FILTER (WHERE s.grade NOT IN ('A', 'B', 'Q')), 0)::float8 AS held,
             COALESCE(SUM((s."inQty" - s."outQty") * COALESCE(s."unitRate", 0)) FILTER (WHERE s.grade = 'Q'), 0)::float8 AS "inspectValue",
             CASE WHEN w."departmentId" IS NOT NULL THEN 'WIP' ELSE w.kind::text END AS "storeKind", w.purpose::text AS "storePurpose",
             SUM((s."inQty" - s."outQty") * COALESCE(s."unitRate", 0))::float8 AS value,
             MAX(s."transactionDate") AS "lastMoved"
      FROM ld_erp.stock_ledger s
      JOIN ld_erp.items i ON i.id = s."itemId"
      JOIN ld_erp.uom u ON u.id = i."uomId"
      JOIN ld_erp.warehouses w ON w.id = s."warehouseId"
      LEFT JOIN ld_erp.customers cust ON cust.id = s."ownerCustomerId"
      LEFT JOIN ld_erp.brands b ON b.id = s."brandId"
      LEFT JOIN ld_erp.sizes z ON z.id = s."sizeId"
      WHERE s."transactionDate" <= ${end}
        AND s.ownership::text IN (${Prisma.join([...owners])})
        AND (${customer}::text IS NULL OR s."ownerCustomerId" = ${customer})
        AND i.type::text <> 'FIXED_ASSET'
        AND (${params.warehouseId ?? null}::text IS NULL OR s."warehouseId" = ${params.warehouseId ?? null})
        AND (${catIds}::text[] IS NULL OR i."categoryId" = ANY(${catIds}::text[]))
        AND (${share === undefined} OR s."brandId" IS NOT DISTINCT FROM ${share ?? null}::text)
        AND (${design}::text IS NULL OR i."designNo" ILIKE ${design})
        AND (${colour}::text IS NULL OR i.color ILIKE ${colour})
        AND (${size}::text IS NULL OR i.size ILIKE ${size} OR COALESCE(z.label, z.code) ILIKE ${size})
        AND (${itemIds}::text[] IS NULL OR i.id = ANY(${itemIds}::text[]))
        AND (${centreIds}::text[] IS NULL OR w."departmentId" = ANY(${centreIds}::text[]))
      GROUP BY i.id, i.code, i.name, i."categoryId", i.type, i."designNo", i.color, i.size, i."styleId", u.symbol, w.id, w.name, w.kind, w.purpose, w."departmentId", s.ownership, cust.name, s."brandId", b.name,
               s."sizeId", z.label, z.code, z.sequence
      HAVING ABS(SUM(s."inQty" - s."outQty")) > 0.0005
      ORDER BY i.name, i.code, w.name, cust.name NULLS FIRST, b.name NULLS FIRST, z.sequence NULLS FIRST, z.code
    `

    // Held for orders now. Only meaningful for today, and only on our stock.
    // A hold is on one share: the brand's it was made for, or central.
    const reservations = await tx.stockReservation.groupBy({
      by: ['itemId', 'warehouseId', 'brandId'],
      where: { status: 'ACTIVE' },
      _sum: { qty: true },
    })
    // What is still to be set against a row: a hold is not by garment size, so
    // it is taken from one size row after the next and never counted twice.
    const held = new Map(reservations.map((r) => [`${r.itemId}|${r.warehouseId}|${r.brandId ?? ''}`, Number(r._sum.qty ?? 0)]))

    // Fabric, thread and the rest by the item's category line, before anything is counted.
    const wanted = found.filter((r) => kinds.wanted(params.kind, kinds.kindOf(r.type, r.categoryId)))
    const all = wanted.map((r) => {
      const own = r.ownership === 'OWNED'
      // Free: good stock in a store goods are issued from, less what is held — today only.
      const good = Math.round(r.good * 1000) / 1000
      const offers = r.storePurpose !== 'SAMPLING' && !NOT_FREE.includes(r.storeKind)
      const holdKey = `${r.itemId}|${r.warehouseId}|${r.brandId ?? ''}`
      const reserved = own && today ? Math.min(Math.max(good, 0), held.get(holdKey) ?? 0) : 0
      if (reserved) held.set(holdKey, (held.get(holdKey) ?? 0) - reserved)
      const { category, subCategory } = cats.names(r.categoryId)
      return {
        category,
        subCategory,
        itemCode: r.itemCode,
        item: r.itemName,
        designNo: r.designNo ?? '',
        colour: r.colour ?? '',
        // The stock row's garment size, else the variant's own.
        size: r.garmentSize ?? r.size ?? '',
        // The words a chart or summary line names the item with. A finished
        // good's colour is in its name already, so it is left out here.
        itemShade: itemShadeText({ designNo: r.designNo, color: r.colour, size: r.size, styleId: r.styleId }),
        store: r.store,
        brand: own ? (r.brand ?? 'Central') : '',
        owner: own ? 'Ours' : (r.owner ?? 'Customer'),
        uom: r.uom,
        storeKind: KIND_LABEL[r.storeKind] ?? r.storeKind,
        qty: Math.round(r.qty * 1000) / 1000,
        good,
        bGrade: Math.round(r.bGrade * 1000) / 1000,
        toInspect: Math.round(r.toInspect * 1000) / 1000,
        held: Math.round(r.held * 1000) / 1000,
        reserved: today ? reserved : null,
        free: !today ? null : offers ? Math.round(Math.max(0, good - reserved) * 1000) / 1000 : 0,
        rate: r.qty > 0 ? round2(r.value / r.qty) : 0,
        value: round2(r.value),
        lastMoved: r.lastMoved,
        // Not a column: what of the value waits for inspection, for the line below.
        inspectValue: own ? r.inspectValue : 0,
      }
    })

    const rows = all.slice(0, rowCap)
    // The figures cover everything asked for, not only the rows that fit on the register.
    const ours = all.filter((r) => r.owner === 'Ours')
    const value = round2(ours.reduce((s, r) => s + r.value, 0))
    const items = new Set(all.map((r) => r.itemCode)).size
    const negatives = all.filter((r) => r.qty < 0)
    const reservedValue = round2(ours.reduce((s, r) => s + (r.reserved ?? 0) * r.rate, 0))

    const sumBy = (key: (r: (typeof rows)[number]) => string) => {
      const m = new Map<string, number>()
      for (const r of ours) m.set(key(r), (m.get(key(r)) ?? 0) + r.value)
      return [...m].map(([label, v]) => ({ label, value: round2(v) }))
    }
    // By item code, not name: one fabric in two designs is two holdings.
    const byItem = sumByItem(ours, (r) => r.value).sort((a, b) => b.value - a.value)
    const top10 = byItem.slice(0, 10).reduce((s, e) => s + e.value, 0)

    const insights: string[] = []
    if (byItem.length) {
      insights.push(
        `${byItem[0].label} is the biggest holding at ${rupees(byItem[0].value)}, ${pctOf(byItem[0].value, value)} of the stock value.`,
      )
    }
    if (byItem.length > 10) {
      insights.push(`The top 10 items hold ${pctOf(top10, value)} of the value; the other ${byItem.length - 10} hold the rest.`)
    }
    if (reservedValue > 0) {
      insights.push(`${rupees(reservedValue)} of stock is reserved for customer orders and cannot be issued to anyone else.`)
    }
    const inspectValue = round2(ours.reduce((s, r) => s + r.inspectValue, 0))
    if (inspectValue > 0) {
      insights.push(`${rupees(inspectValue)} is back from job work and waiting to be inspected ("To inspect"): it is in the stock value, but not free to use until it passes.`)
    }
    const customerLines = all.length - ours.length
    if (customerLines) insights.push(`${customerLines} lines are customers' own material, kept out of the value.`)

    return {
      rows,
      totalRows: all.length > rowCap ? all.length : undefined,
      analysis: {
        headline: all.length
          ? `${items} items in stock as on ${asOnLabel(params)}, worth ${rupees(value)}.`
          : `Nothing in stock as on ${asOnLabel(params)} for these filters.`,
        kpis: [
          { label: 'Stock value', value: all.length ? value : null, format: 'money', basis: 'our own stock, at average rate' },
          { label: 'Items in stock', value: all.length ? items : null, format: 'integer', basis: `across ${new Set(all.map((r) => r.store)).size} stores` },
          { label: 'Reserved for orders', value: today ? reservedValue : null, format: 'money', basis: today ? 'held against requisitions' : 'only shown for today' },
          { label: 'Average per item', value: items ? round2(value / items) : null, format: 'money', basis: 'stock value per item held' },
        ],
        exceptions: negatives.length
          ? [
              {
                label: 'Negative balances',
                value: negatives.length,
                format: 'integer',
                basis: 'more issued than received — a receipt is missing or an issue was wrong',
                tone: 'bad',
              },
            ]
          : [],
        panels: (
          [
            { title: 'Stock value by store', question: 'comparison', format: 'money', points: sumBy((r) => r.store).sort((a, b) => b.value - a.value) },
            { title: 'Stock value by category', question: 'composition', format: 'money', points: topWithRest(sumBy((r) => r.category || 'No category'), 4) },
            { title: 'Biggest items by value', question: 'pareto', format: 'money', points: byItem.slice(0, 12) },
          ] as Panel[]
        ).filter((p) => p.points.some((x) => x.value > 0)),
        insights,
        caveats: [
          customer || params.ownership === 'CUSTOMER_OWNED' || params.ownership === 'ALL'
            ? "Customers' material is listed by quantity; it is not the mill's and is left out of every value."
            : "Our own stock only. Customers' material is in the Job Work In Stock report.",
          'A finished good is listed size by size; its sizes together are its stock in that store.',
          'Value is at the average rate each item was received at, the same figure the Inventory dashboard shows.',
          today
            ? 'Reserved is what is held for open requisitions right now. Free is good stock in a store goods are issued from, less what is held: never stock on a process floor, at a job worker’s or in a sample store.'
            : 'Reserved and free quantities are only worked out for today, so they are blank for a past date.',
          'A department’s process floor shows as Work in progress. What each cost centre holds and consumed is in the Inventory Matrix, By cost centre.',
          'Stock sent out to job workers is counted in the store it was sent to. Fixed assets are not stock and are left out, as the books leave them out of closing stock.',
        ],
      },
    }
  },
}
