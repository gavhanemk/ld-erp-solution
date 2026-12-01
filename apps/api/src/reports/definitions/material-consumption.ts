import type { Prisma } from '@prisma/client'
import type { Panel, ReportDefinition } from '../types'
import { ITEM_SHADE, itemShadeText } from '../../lib/fabric'
import { byMonth, dateRangeFilters, itemAndVariants, itemFilter, periodLabel, round2, sumByItem, topWithRest } from './shared'
import {
  brandShareFilter,
  categoryFilter,
  costCentreFilter,
  loadCategories,
  loadCostCentres,
  pctOf,
  rupees,
  shareAsked,
  warehouseFilter,
} from './inventory-shared'

/** What a sample round's movements are filed under, where a requisition would name its department. */
const SAMPLING = 'Sampling'

/**
 * What the floor used: material issued against requisitions and to sample
 * rounds, less what came back to the stores.
 *
 * One row per movement — an issue, or a return from the floor as a minus
 * line — with the department that asked, the order and style it was for, the
 * brand share it came out of, and the value at the rate it moved at. A floor
 * return is the issue undone, so the totals read net: what each department
 * actually kept and used. They agree, to the rupee, with what the Inventory
 * Matrix's By Cost Centre tab calls Consumed for the same period and filters.
 */
export const materialConsumption: ReportDefinition = {
  id: 'material-consumption',
  module: 'inventory',
  title: 'Material Issues & Consumption',
  description:
    'Every issue of material against a requisition or to a sample, less what came back to the stores — which cost centre used it, for which order and style, from which brand share, how much and at what value — to see where material money goes.',
  filters: [
    ...dateRangeFilters,
    // A department takes in those that roll up into it, as on the Inventory Matrix.
    costCentreFilter,
    warehouseFilter,
    categoryFilter,
    itemFilter,
    // The share the material came out of: a brand's earmark, or central stock.
    brandShareFilter,
  ],
  columns: [
    { key: 'date', label: 'Date', type: 'date', width: 14 },
    {
      key: 'movement',
      label: 'Movement',
      type: 'badge',
      width: 14,
      badges: { ISSUE: 'Issued', RETURN: 'Returned', UNDO: 'Return cancelled' },
      badgeTones: { ISSUE: 'normal', RETURN: 'good', UNDO: 'warn' },
    },
    // The requisition, or the sample request for a sample's material; opens its printed copy.
    { key: 'mrNumber', label: 'Requisition / Sample', type: 'text', width: 18, link: 'docLink' },
    { key: 'department', label: 'Department', type: 'text', width: 18 },
    { key: 'customer', label: 'For Customer', type: 'text', width: 22 },
    { key: 'soNumber', label: 'Sales Order', type: 'text', width: 16 },
    { key: 'styleNo', label: 'Style No.', type: 'text', width: 14 },
    { key: 'category', label: 'Category', type: 'text', width: 18 },
    { key: 'itemCode', label: 'Item Code', type: 'text', width: 16 },
    { key: 'item', label: 'Item', type: 'text', width: 30 },
    // A fabric's design and colour (lib/fabric), and the brand share it came out
    // of — so material cost can be read brand by brand and fabric by fabric.
    { key: 'designNo', label: 'Design No.', type: 'text', width: 12 },
    { key: 'colour', label: 'Colour', type: 'text', width: 12 },
    // A variant's size, or a garment's where one size of it moved.
    { key: 'size', label: 'Size', type: 'text', width: 8 },
    { key: 'brand', label: 'Brand Share', type: 'text', width: 16 },
    { key: 'moNumber', label: 'MO', type: 'text', width: 16 },
    { key: 'store', label: 'Store', type: 'text', width: 18 },
    { key: 'uom', label: 'UOM', type: 'text', width: 8 },
    { key: 'qty', label: 'Qty', type: 'qty', total: 'sum' },
    { key: 'rate', label: 'Rate', type: 'money', total: 'none' },
    { key: 'value', label: 'Value', type: 'money', total: 'sum' },
  ],
  summary: {
    title: 'Biggest issues in this period',
    columns: ['date', 'mrNumber', 'department', 'item', 'qty', 'value'],
    by: 'value',
    limit: 12,
  },
  pivot: {
    rows: ['department', 'item'],
    values: ['qty', 'value'],
    slicers: ['category', 'brand', 'customer', 'store', 'movement'],
    note: 'Open a department to see what it used, net of what it gave back. Read quantities per item.',
  },

  // Printed as a register, its lines grouped under each requisition: the number
  // and department print once, on the first line, as the old ERP's registers
  // did. The date prints on every line — a return comes back on a later day
  // than the issue it undoes.
  register: {
    documentKey: 'mrNumber',
    noun: { one: 'requisition or sample', many: 'requisitions and samples' },
    documentColumns: ['mrNumber', 'department'],
  },

  async run({ tx, params, rowCap }) {
    // Days in India, as the Inventory Matrix reads them, so the two agree on
    // what falls inside a period whatever clock the server keeps.
    const from = params.from ? new Date(`${params.from}T00:00:00+05:30`) : undefined
    const to = params.to ? new Date(`${params.to}T23:59:59.999+05:30`) : undefined
    const cats = await loadCategories(tx)
    const catIds = cats.under(params.categoryId)
    const share = shareAsked(params)
    // A parent picked brings every one of its variants.
    const itemIds = await itemAndVariants(tx, params.itemId)

    // A cost centre is a department and every department under it. Links saved
    // before the cost centre filter carry a department name typed in part
    // ("Cutting"); that is still honoured, alongside it if both are given.
    let mrIds: string[] | undefined
    if (params.departmentId || params.department) {
      const centres = params.departmentId ? await loadCostCentres(tx) : null
      const mrs = await tx.materialRequisition.findMany({
        where: {
          ...(centres ? { departmentId: { in: centres.under(params.departmentId!) } } : {}),
          ...(params.department ? { department: { name: { contains: params.department, mode: 'insensitive' } } } : {}),
        },
        select: { id: true },
      })
      mrIds = mrs.map((m) => m.id)
    }
    // Sample rounds belong to no department: they are left out once one is asked
    // for, unless the old typed name asks for sampling itself.
    const withSamples =
      !params.departmentId && (!params.department || SAMPLING.toLowerCase().includes(params.department.trim().toLowerCase()))

    const where: Prisma.StockLedgerWhereInput = {
      OR: [
        // Issued against a requisition, back from the floor, and a return taken back.
        {
          referenceType: { in: ['MATERIAL_REQUISITION', 'MR_RETURN', 'MR_RETURN_CANCELLED'] },
          ...(mrIds ? { referenceId: { in: mrIds } } : {}),
        },
        // Issued to a sample round, and given back by it. Leftovers moved on to a
        // general store are a transfer, not a return, and are not counted.
        ...(withSamples ? [{ referenceType: 'SAMPLING', transactionType: { in: ['ISSUE' as const, 'RETURN' as const] } }] : []),
      ],
      ...(from || to ? { transactionDate: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
      ...(params.warehouseId ? { warehouseId: params.warehouseId } : {}),
      ...(itemIds ? { itemId: { in: itemIds } } : {}),
      ...(catIds ? { item: { categoryId: { in: catIds } } } : {}),
      // A share is ours: central stock or a brand's. A customer's material is in neither.
      ...(share !== undefined ? { brandId: share, ownership: 'OWNED' as const } : {}),
    }
    const totalRows = await tx.stockLedger.count({ where })
    const moves = await tx.stockLedger.findMany({
      where,
      take: rowCap,
      orderBy: [{ transactionDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: {
        itemId: true,
        referenceType: true,
        referenceId: true,
        inQty: true,
        outQty: true,
        unitRate: true,
        ownership: true,
        ownerCustomerId: true,
        brandId: true,
        brand: { select: { name: true } },
        transactionDate: true,
        // A garment's size, where what moved was one size of it.
        size: { select: { label: true } },
        item: {
          select: {
            code: true,
            name: true,
            categoryId: true,
            ...ITEM_SHADE,
            uom: { select: { symbol: true } },
          },
        },
        warehouse: { select: { name: true } },
      },
    })

    const refIds = (sample: boolean) => [
      ...new Set(
        moves
          .filter((m) => (m.referenceType === 'SAMPLING') === sample)
          .map((m) => m.referenceId)
          .filter((x): x is string => Boolean(x)),
      ),
    ]
    const [mrs, rounds] = await Promise.all([
      tx.materialRequisition.findMany({
        where: { id: { in: refIds(false) } },
        select: {
          id: true,
          mrNumber: true,
          department: { select: { name: true } },
          mo: { select: { moNumber: true } },
          so: { select: { soNumber: true, customer: { select: { name: true } } } },
          // In the order they were written, so the line a movement is read
          // against is the same one every time the report runs.
          lines: {
            orderBy: { id: 'asc' },
            select: { itemId: true, styleNo: true, ownership: true, ownerCustomerId: true, ownerCustomer: { select: { name: true } } },
          },
        },
      }),
      // A sample's movements carry its round; the request's number is what is quoted.
      tx.sampleRound.findMany({
        where: { id: { in: refIds(true) } },
        select: {
          id: true,
          request: {
            select: {
              id: true,
              number: true,
              buyerStyleRef: true,
              customer: { select: { name: true } },
              style: { select: { code: true } },
            },
          },
        },
      }),
    ])
    const mrById = new Map(mrs.map((m) => [m.id, m]))
    const roundById = new Map(rounds.map((r) => [r.id, r]))

    const rows = moves.map((m) => {
      const qty = Math.round((Number(m.outQty) - Number(m.inQty)) * 1000) / 1000
      const rate = Number(m.unitRate ?? 0)
      const ours = m.ownership === 'OWNED'
      // An issue goes out; a return comes in; a cancelled return goes out again.
      const movement = m.referenceType === 'MR_RETURN_CANCELLED' ? 'UNDO' : qty < 0 ? 'RETURN' : 'ISSUE'
      const common = {
        date: m.transactionDate,
        movement,
        category: cats.names(m.item.categoryId).category,
        itemCode: m.item.code,
        item: m.item.name,
        designNo: m.item.designNo ?? '',
        colour: m.item.color ?? '',
        size: m.size?.label ?? m.item.size ?? '',
        // The words a chart or summary line names the item with; a finished
        // good's colour is in its name already.
        itemShade: itemShadeText(m.item),
        brand: ours ? (m.brand?.name ?? 'Central stock') : 'Customer’s own',
        store: m.warehouse.name,
        uom: m.item.uom?.symbol ?? '',
        qty,
        rate,
        // A customer's own material costs the mill nothing.
        value: ours ? round2(qty * rate) : 0,
      }
      if (m.referenceType === 'SAMPLING') {
        const request = m.referenceId ? roundById.get(m.referenceId)?.request : undefined
        return {
          ...common,
          mrNumber: request?.number ?? '',
          docLink: request ? `/print/sample/${request.id}` : null,
          department: SAMPLING,
          customer: request?.customer?.name ?? '',
          soNumber: '',
          styleNo: request?.style?.code ?? request?.buyerStyleRef ?? '',
          moNumber: '',
        }
      }
      const mr = m.referenceId ? mrById.get(m.referenceId) : undefined
      // The requisition's first line for the item, preferring the one drawing the
      // same owner's material — a requisition can ask for our cloth and a
      // customer's of the same item on two lines.
      const forItem = mr?.lines.filter((l) => l.itemId === m.itemId) ?? []
      const line =
        forItem.find((l) => l.ownership === m.ownership && (l.ownerCustomerId ?? null) === (m.ownerCustomerId ?? null)) ?? forItem[0]
      return {
        ...common,
        mrNumber: mr?.mrNumber ?? '',
        docLink: mr ? `/print/material-issue/${mr.id}` : null,
        department: mr?.department?.name ?? '',
        customer: mr?.so?.customer?.name ?? line?.ownerCustomer?.name ?? '',
        soNumber: mr?.so?.soNumber ?? '',
        styleNo: line?.styleNo ?? '',
        moNumber: mr?.mo?.moNumber ?? '',
      }
    })

    // Net: what went out less what came back. A cancelled return is counted back
    // as going out again, so it sits with the issues.
    const total = round2(rows.reduce((s, r) => s + r.value, 0))
    const returned = round2(-rows.filter((r) => r.movement === 'RETURN').reduce((s, r) => s + r.value, 0))
    const issued = round2(total + returned)
    const by = (key: (r: (typeof rows)[number]) => string) => {
      const m = new Map<string, number>()
      for (const r of rows) m.set(key(r) || 'Not given', (m.get(key(r) || 'Not given') ?? 0) + r.value)
      return [...m].map(([label, value]) => ({ label, value: round2(value) })).sort((a, b) => b.value - a.value)
    }
    const byDept = by((r) => r.department)
    const byCustomer = by((r) => r.customer)
    // By item code, not name: one fabric in two designs is two items.
    const byItem = sumByItem(rows, (r) => r.value).sort((a, b) => b.value - a.value)
    const issueRows = rows.filter((r) => r.movement === 'ISSUE')
    const documents = new Set(issueRows.map((r) => r.mrNumber)).size
    const samples = new Set(issueRows.filter((r) => r.department === SAMPLING).map((r) => r.mrNumber)).size
    const requisitions = documents - samples
    const departments = new Set(issueRows.filter((r) => r.department !== SAMPLING).map((r) => r.department)).size
    const monthly = byMonth(rows, (r) => r.date, (r) => r.value)
    const forOrders = round2(rows.filter((r) => r.soNumber).reduce((s, r) => s + r.value, 0))
    const truncated = totalRows > rows.length

    const insights: string[] = []
    if (byDept.length && byDept[0].value > 0) insights.push(`${byDept[0].label} used the most: ${rupees(byDept[0].value)}, ${pctOf(byDept[0].value, total)} of all material used.`)
    if (byItem.length && byItem[0].value > 0) insights.push(`${byItem[0].label} is the biggest item used, at ${rupees(byItem[0].value)}.`)
    if (returned > 0) insights.push(`${rupees(returned)} came back to the stores from the floor, ${pctOf(returned, issued)} of the ${rupees(issued)} issued; the figures here are net of it.`)
    if (total)
      insights.push(
        forOrders >= total - 0.005
          ? 'All the material used was against a named sales order.'
          : forOrders
          ? `${pctOf(forOrders, total)} of the material used was against a named sales order; the rest was general use.`
          : 'None of the material used was against a named sales order — link requisitions to orders to see cost per order.',
      )

    return {
      rows,
      totalRows: truncated ? totalRows : undefined,
      analysis: {
        headline: rows.length
          ? `${rupees(total)} of material used on ${requisitions} requisitions${samples ? ` and ${samples} samples` : ''}, ${periodLabel(params).toLowerCase()}${returned > 0 ? `, after ${rupees(returned)} returned to the stores` : ''}.`
          : 'No material was issued in this period.',
        kpis: [
          {
            label: 'Value issued',
            value: rows.length ? total : null,
            format: 'money',
            basis: returned > 0 ? `${rupees(issued)} issued, less ${rupees(returned)} returned to the stores` : 'net of returns to the stores; none came back',
          },
          { label: 'Returned to stores', value: rows.length ? returned : null, format: 'money', basis: 'given back by the floor and by samples' },
          {
            label: 'Requisitions served',
            value: rows.length ? requisitions : null,
            format: 'integer',
            basis: `by ${departments} departments${samples ? `, and ${samples} samples besides` : ''}`,
          },
          { label: 'Items used', value: rows.length ? new Set(rows.map((r) => r.itemCode)).size : null, format: 'integer', basis: 'distinct items' },
          { label: 'Average per requisition', value: documents ? round2(total / documents) : null, format: 'money', basis: 'net value per requisition or sample' },
        ],
        trend: monthly.length > 1 ? { title: 'Value used, by month', valueLabel: 'Used', format: 'money', points: monthly } : undefined,
        panels: (
          [
            { title: 'Material used, by department', question: 'ranking', format: 'money', points: topWithRest(byDept, 8) },
            { title: 'Material used, by category', question: 'composition', format: 'money', points: topWithRest(by((r) => r.category), 4) },
            { title: 'Biggest items used', question: 'pareto', format: 'money', points: byItem.slice(0, 12) },
            { title: 'Material used, by customer order', question: 'ranking', format: 'money', points: topWithRest(byCustomer, 8) },
            { title: 'Material used, by brand share', question: 'ranking', format: 'money', points: topWithRest(by((r) => r.brand), 6) },
          ] as Panel[]
        ).filter((p) => p.points.some((x) => x.value > 0)),
        insights,
        caveats: [
          'Material issued against a requisition or to a sample, less what came back to the stores: a return is a minus line, and a return taken back counts as going out again. Material sent to job workers is in the Job Work report.',
          'The net value agrees with Consumed on the Inventory Matrix (By Cost Centre) for the same period, store, brand, category and cost centre.',
          "A customer's own material is listed by quantity at no value — it did not cost the mill anything.",
          'Value is at the rate the stock moved at: an issue at the rate it was carried at, a return at the rate it was issued at.',
          'Brand share is the share the material came out of — a brand’s earmark, or central stock — not the brand of the order it was used for.',
          'A sample’s material is listed under Sampling, with the sample request’s number; choosing a cost centre leaves samples out.',
          'Style and customer are from the requisition’s first line for the item; lines without a style show blank.',
          ...(truncated ? [`Only the first ${rows.length.toLocaleString('en-IN')} of ${totalRows.toLocaleString('en-IN')} movements are listed and counted in these figures; narrow the period to see the rest.`] : []),
        ],
      },
    }
  },
}
