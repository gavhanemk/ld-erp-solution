import type { Prisma } from '@prisma/client'
import type { Matrix, ReportColumn, ReportDefinition, ReportParams } from '../types'
import { dateRangeFilters, periodLabel, round2 } from './shared'
import {
  brandShareFilter,
  categoryFilter,
  costCentreFilter,
  itemKindFilter,
  loadCategories,
  loadCostCentres,
  loadItemKinds,
  pctOf,
  rupees,
  shareAsked,
  warehouseFilter,
} from './inventory-shared'
import { inventoryValue } from '../../services/accounts/finalAccounts.service'

/*
 * The Inventory Matrix by cost centre (30 Nov 2026).
 *
 * A store is where stock is, a brand is whose it is, and a cost centre is the
 * department that holds it or used it. The three never stand in for each
 * other, and moving stock never changes whose it is.
 *
 * A stock entry carries no department. A department reaches stock in two
 * ways only, and these are the two figures here:
 *   - held: what is on its own process floor on the day — its work in
 *     progress — each share at its own average;
 *   - consumed: what was issued to it against its requisitions in the
 *     period, less what it gave back, at the rate it went out at.
 * Stock in a store, a finished-goods store, at a job worker's, on the road,
 * rejected or in a sample store is no department's: it is listed on its own
 * line, so every rupee of stock appears once and the lines add up to the
 * company's stock — the closing stock the books carry, checked below.
 *
 * A department's figures are its own; a department with others under it
 * (Production over Cutting and Stitching) also shows them with what rolls
 * up into it, in a column that is never added into a total.
 */

const PLACE_WORDS = {
  stores: 'In stores: raw & semi-finished',
  fg: 'Finished goods stores',
  jobwork: 'At job workers',
  transit: 'In transit',
  rejected: 'Rejected, QC hold & scrap',
  sample: 'Sample stores',
} as const
type Place = keyof typeof PLACE_WORDS
const PLACES = Object.keys(PLACE_WORDS) as Place[]
const SAMPLING = 'Sampling (sample rounds)'

/** The day asked for, in India: the period's last day, or today. */
const indiaToday = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10)
const dayOf = (params: ReportParams) => params.to || params.asOn || indiaToday()
const DAY = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' })

type Cell = { held: number; issued: number; returned: number }
const zero = (): Cell => ({ held: 0, issued: 0, returned: 0 })

/** What both cost-centre tabs read: every rupee held and consumed, by where and by share. */
async function costCentreFigures(tx: Prisma.TransactionClient, params: ReportParams) {
  const day = dayOf(params)
  const end = new Date(`${day}T23:59:59.999+05:30`)
  const start = params.from ? new Date(`${params.from}T00:00:00+05:30`) : null
  const store = params.warehouseId || null
  const share = shareAsked(params)
  const [centres, categories, kinds] = await Promise.all([loadCostCentres(tx), loadCategories(tx), loadItemKinds(tx)])
  const inCategory = categories.under(params.categoryId)
  const wantedCentres = params.departmentId ? new Set(centres.under(params.departmentId)) : null
  const keep = (r: { brandId: string | null; type: string; categoryId: string | null }) =>
    (share === undefined || r.brandId === share) &&
    (!inCategory || (r.categoryId !== null && inCategory.includes(r.categoryId))) &&
    kinds.wanted(params.kind, kinds.kindOf(r.type, r.categoryId))

  // Held: every balance of our own stock on the day, by store and share.
  const balances = await tx.$queryRaw<
    Array<{ brandId: string | null; departmentId: string | null; storeKind: string; purpose: string; grade: string; type: string; categoryId: string | null; value: number }>
  >`
    SELECT s."brandId", w."departmentId", w.kind::text AS "storeKind", w.purpose::text AS purpose, s.grade,
           i.type::text AS type, i."categoryId",
           SUM((s."inQty" - s."outQty") * COALESCE(s."unitRate", 0))::float8 AS value
    FROM ld_erp.stock_ledger s
    JOIN ld_erp.items i ON i.id = s."itemId"
    JOIN ld_erp.warehouses w ON w.id = s."warehouseId"
    WHERE s.ownership::text = 'OWNED' AND i.type::text <> 'FIXED_ASSET'
      AND s."transactionDate" <= ${end}
      AND (${store}::text IS NULL OR s."warehouseId" = ${store})
    GROUP BY s."brandId", w."departmentId", w.kind, w.purpose, s.grade, i.type, i."categoryId"
    HAVING ABS(SUM((s."inQty" - s."outQty") * COALESCE(s."unitRate", 0))) > 0.005`

  // Consumed: issued against requisitions, less floor returns (a cancelled return counts back), and sample rounds.
  const moves = await tx.$queryRaw<
    Array<{ brandId: string | null; departmentId: string | null; ref: string; type: string; categoryId: string | null; outValue: number; inValue: number }>
  >`
    SELECT s."brandId", mr."departmentId", s."referenceType" AS ref, i.type::text AS type, i."categoryId",
           SUM(s."outQty" * COALESCE(s."unitRate", 0))::float8 AS "outValue",
           SUM(s."inQty" * COALESCE(s."unitRate", 0))::float8 AS "inValue"
    FROM ld_erp.stock_ledger s
    JOIN ld_erp.items i ON i.id = s."itemId"
    LEFT JOIN ld_erp.material_requisitions mr ON mr.id = s."referenceId" AND s."referenceType" <> 'SAMPLING'
    WHERE s.ownership::text = 'OWNED' AND i.type::text <> 'FIXED_ASSET'
      AND s."transactionDate" <= ${end}
      AND (${start}::timestamptz IS NULL OR s."transactionDate" >= ${start})
      AND (${store}::text IS NULL OR s."warehouseId" = ${store})
      AND (s."referenceType" IN ('MATERIAL_REQUISITION', 'MR_RETURN', 'MR_RETURN_CANCELLED')
           OR (s."referenceType" = 'SAMPLING' AND s."transactionType"::text IN ('ISSUE', 'RETURN')))
    GROUP BY s."brandId", mr."departmentId", s."referenceType", i.type, i."categoryId"`

  /** Where a balance is: a department's floor, or one of the places no department holds. */
  const placeOf = (b: (typeof balances)[number]): Place => {
    if (b.storeKind === 'TRANSIT') return 'transit'
    if (b.storeKind === 'JOB_WORK') return 'jobwork'
    if (b.purpose === 'SAMPLING' || b.storeKind === 'SAMPLE') return 'sample'
    if (b.grade === 'R' || ['QC_HOLD', 'REJECTED', 'SCRAP'].includes(b.storeKind)) return 'rejected'
    if (b.storeKind === 'FINISHED_GOODS' || b.type === 'FINISHED_GOOD') return 'fg'
    return 'stores'
  }

  // line key ('d:<id>', 'p:<place>', 's:sampling') → share key ('' for central) → figures
  const cells = new Map<string, Map<string, Cell>>()
  const cell = (line: string, brandId: string | null) => {
    const byShare = cells.get(line) ?? new Map<string, Cell>()
    cells.set(line, byShare)
    const c = byShare.get(brandId ?? '') ?? zero()
    byShare.set(brandId ?? '', c)
    return c
  }
  for (const b of balances) {
    if (!keep(b)) continue
    cell(b.departmentId ? `d:${b.departmentId}` : `p:${placeOf(b)}`, b.brandId).held += Number(b.value)
  }
  for (const m of moves) {
    if (!keep(m)) continue
    const line = m.ref === 'SAMPLING' ? 's:sampling' : m.departmentId ? `d:${m.departmentId}` : null
    if (!line) continue
    const c = cell(line, m.brandId)
    if (m.ref === 'MATERIAL_REQUISITION' || m.ref === 'SAMPLING') {
      c.issued += Number(m.outValue)
      c.returned += Number(m.inValue)
    } else if (m.ref === 'MR_RETURN') c.returned += Number(m.inValue) - Number(m.outValue)
    else if (m.ref === 'MR_RETURN_CANCELLED') c.returned -= Number(m.outValue) - Number(m.inValue)
  }

  // The shares that have anything, central first, then each brand by name.
  const shareIds = new Set<string>()
  for (const byShare of cells.values()) for (const k of byShare.keys()) shareIds.add(k)
  const brands = await tx.brand.findMany({ where: { id: { in: [...shareIds].filter(Boolean) } }, select: { id: true, name: true } })
  const shareName = new Map<string, string>([['', 'Central stock'], ...brands.map((b) => [b.id, b.name] as [string, string])])
  const shares = [...shareIds].sort((a, b) => Number(a !== '') - Number(b !== '') || (shareName.get(a) ?? '').localeCompare(shareName.get(b) ?? ''))

  const sumCells = (lines: string[], shareKey?: string): Cell => {
    const t = zero()
    for (const l of lines) {
      for (const [k, c] of cells.get(l) ?? []) {
        if (shareKey !== undefined && k !== shareKey) continue
        t.held += c.held
        t.issued += c.issued
        t.returned += c.returned
      }
    }
    return t
  }
  const any = (c: Cell) => Math.abs(c.held) > 0.005 || Math.abs(c.issued) > 0.005 || Math.abs(c.returned) > 0.005

  // The lines in reading order: each department (in the tree, filtered to the one asked for), then the places, then sampling.
  type Line = { key: string; kind: 'CENTRE' | 'PLACE' | 'SAMPLING'; name: string; parent: string; depth: number; subLines: string[] }
  const lines: Line[] = []
  for (const { id, depth } of centres.ordered) {
    if (wantedCentres && !wantedCentres.has(id)) continue
    const subLines = centres.under(id).map((d) => `d:${d}`)
    if (!any(sumCells(subLines))) continue
    const parentId = centres.byId.get(id)?.parentId
    lines.push({ key: `d:${id}`, kind: 'CENTRE', name: centres.nameOf(id), parent: parentId ? centres.nameOf(parentId) : '', depth, subLines })
  }
  if (!wantedCentres) {
    for (const p of PLACES) if (any(sumCells([`p:${p}`]))) lines.push({ key: `p:${p}`, kind: 'PLACE', name: PLACE_WORDS[p], parent: '', depth: 0, subLines: [`p:${p}`] })
    if (any(sumCells(['s:sampling']))) lines.push({ key: 's:sampling', kind: 'SAMPLING', name: SAMPLING, parent: '', depth: 0, subLines: ['s:sampling'] })
  }

  // The check: every line together is the company's stock, which is what the books carry as closing stock.
  const filtered = Boolean(store || share !== undefined || params.categoryId || params.kind || params.departmentId)
  const heldAll = round2(sumCells(lines.filter((l) => l.kind !== 'SAMPLING').map((l) => l.key)).held)
  const books = filtered ? null : await inventoryValue(tx, day)

  return { day, start, lines, shares, shareName, cells, sumCells, any, heldAll, books, filtered }
}

const WORDS = { CENTRE: 'Cost centre', PLACE: 'No cost centre', SAMPLING: 'Sampling' }
const TONES = { CENTRE: 'normal', PLACE: 'neutral', SAMPLING: 'info' } as const
const money = (key: string, label: string, total: 'sum' | 'none' = 'sum'): ReportColumn => ({ key, label, type: 'money', total })
const r2 = (n: number) => round2(n)
const orNull = (n: number) => (Math.abs(n) < 0.005 ? null : r2(n))
const label = (params: ReportParams, start: Date | null) =>
  start ? periodLabel(params) : `Everything up to ${DAY.format(new Date(`${dayOf(params)}T12:00:00+05:30`))}`
const asOnWords = (day: string) => DAY.format(new Date(`${day}T12:00:00+05:30`))

const RULES = [
  'Held is the stock on a department’s own process floor at the end of the day — its work in progress — each brand’s share at its own average. Stock in a store, a finished-goods store, at a job worker’s, on the road, rejected or in a sample store is no department’s until it is issued; it has its own line.',
  'Consumed is what was issued to a department against its requisitions in the period, less what it returned to the stores, at the rate it went out at. Sample rounds are their own line.',
  'Moving stock between stores or floors never changes whose it is: a brand’s share stays that brand’s.',
  'A department’s own figures add up to the total; the “with what rolls up” column also counts the departments under it, so it is never added in.',
  'Our own stock only: a customer’s material carries no value of ours (Job Work & Customer Material). Fixed assets are not stock.',
]

const FILTERS = [...dateRangeFilters, costCentreFilter, brandShareFilter, warehouseFilter, categoryFilter, itemKindFilter]

export const stockByCostCentre: ReportDefinition = {
  id: 'inventory-matrix-cost-centres',
  module: 'inventory',
  title: 'Inventory by Cost Centre',
  description:
    'Which department holds stock on its floor at the end of the period, and what each consumed in it — issued against its requisitions, less returns — with the stock no department holds on its own lines, adding up to the company’s stock.',
  filters: FILTERS,
  columns: [
    { key: 'line', label: 'Line', type: 'badge', badges: WORDS, badgeTones: TONES, width: 14 },
    { key: 'costCentre', label: 'Cost Centre', type: 'text', width: 28 },
    { key: 'rollsUpInto', label: 'Rolls Up Into', type: 'text', width: 20 },
    money('held', 'Held on Its Floor'),
    money('issued', 'Issued to It'),
    money('returned', 'Returned by It'),
    money('consumed', 'Consumed (Net)'),
    money('heldWithSubs', 'Held, With What Rolls Up', 'none'),
    money('consumedWithSubs', 'Consumed, With What Rolls Up', 'none'),
  ],
  grids: false,
  register: { monthKey: false },

  async run({ tx, params }) {
    const f = await costCentreFigures(tx, params)
    const rows = f.lines.map((l) => {
      const own = f.sumCells([l.key])
      const all = f.sumCells(l.subLines)
      const hasSubs = l.subLines.length > 1
      return {
        line: l.kind,
        costCentre: l.name,
        rollsUpInto: l.parent,
        held: orNull(own.held),
        issued: l.kind === 'PLACE' ? null : orNull(own.issued),
        returned: l.kind === 'PLACE' ? null : orNull(own.returned),
        consumed: l.kind === 'PLACE' ? null : orNull(own.issued - own.returned),
        heldWithSubs: hasSubs ? orNull(all.held) : null,
        consumedWithSubs: hasSubs ? orNull(all.issued - all.returned) : null,
      }
    })
    const centres = f.lines.filter((l) => l.kind === 'CENTRE')
    const heldCentres = r2(f.sumCells(centres.map((l) => l.key)).held)
    const heldPlaces = r2(f.sumCells(f.lines.filter((l) => l.kind === 'PLACE').map((l) => l.key)).held)
    const used = f.sumCells(f.lines.filter((l) => l.kind !== 'PLACE').map((l) => l.key))
    const consumed = r2(used.issued - used.returned)
    const top = f.lines.filter((l) => l.kind === 'CENTRE' && l.depth === 0)
    const grid: Matrix = {
      title: 'Cost centres with what rolls up into them, ₹',
      rowLabel: 'Cost centre',
      columns: ['Held on floors', 'Consumed in the period'],
      format: 'money',
      rows: [
        ...top.map((l) => {
          const c = f.sumCells(l.subLines)
          return { label: l.name, values: [orNull(c.held), orNull(c.issued - c.returned)] }
        }),
        ...f.lines.filter((l) => l.kind !== 'CENTRE').map((l) => {
          const c = f.sumCells([l.key])
          return { label: l.name, values: [l.kind === 'SAMPLING' ? null : orNull(c.held), l.kind === 'PLACE' ? null : orNull(c.issued - c.returned)] }
        }),
        { label: f.filtered ? 'Total for these filters' : 'Company', values: [orNull(f.heldAll), orNull(consumed)] },
      ],
    }
    const agrees = f.books === null || Math.abs(f.heldAll - f.books) < 0.5
    const biggest = centres
      .map((l) => ({ name: l.name, v: f.sumCells([l.key]).issued - f.sumCells([l.key]).returned }))
      .sort((a, b) => b.v - a.v)[0]
    const insights: string[] = []
    if (f.books !== null) {
      insights.push(
        agrees
          ? `Checked: the cost centres’ floors (${rupees(heldCentres)}) and the stock no department holds (${rupees(heldPlaces)}) make ${rupees(f.heldAll)} — the closing stock the books carry on ${asOnWords(f.day)}.`
          : `These lines make ${rupees(f.heldAll)} but the books carry ${rupees(f.books)} as closing stock on ${asOnWords(f.day)}: run Stock Audit & Reconciliation.`,
      )
    } else insights.push('Filtered, so not checked against the books’ closing stock: clear the filters to check the whole company.')
    if (f.heldAll > 0) insights.push(`${pctOf(heldCentres, f.heldAll)} of the stock is on departments’ floors; the rest is in stores, at job workers or on the road.`)
    if (biggest && biggest.v > 0) insights.push(`${biggest.name} consumed the most: ${rupees(biggest.v)}${consumed > 0 ? `, ${pctOf(biggest.v, consumed)} of all` : ''}.`)

    return {
      rows,
      analysis: {
        headline: f.lines.length
          ? `As on ${asOnWords(f.day)}: ${rupees(heldCentres)} on departments’ floors and ${rupees(heldPlaces)} no department holds; ${rupees(consumed)} consumed ${f.start ? 'in the period' : 'up to that day'}.`
          : 'Nothing held or consumed for these filters.',
        kpis: [
          { label: 'Stock value', value: f.lines.length ? f.heldAll : null, format: 'money', basis: f.filtered ? 'for these filters' : `the company’s, as on ${asOnWords(f.day)}` },
          { label: 'On departments’ floors', value: f.lines.length ? heldCentres : null, format: 'money', basis: `${centres.filter((l) => Math.abs(f.sumCells([l.key]).held) > 0.005).length} cost centres holding stock` },
          { label: 'No department’s', value: f.lines.length ? heldPlaces : null, format: 'money', basis: 'stores, finished goods, job workers, transit, rejected' },
          { label: 'Consumed', value: f.lines.length ? consumed : null, format: 'money', basis: `${f.start ? periodLabel(params) : `everything up to ${asOnWords(f.day)}`}, less returns` },
          { label: 'Returned to stores', value: f.lines.length ? r2(used.returned) : null, format: 'money', basis: 'given back by departments' },
        ],
        exceptions: agrees ? [] : [{ label: 'Does not agree with the books', value: r2(f.heldAll - (f.books ?? 0)), format: 'money', basis: 'run Stock Audit & Reconciliation', tone: 'bad' }],
        matrix: grid.rows.length > 1 ? grid : undefined,
        panels: [],
        insights,
        caveats: RULES,
      },
    }
  },
}

export const brandByCostCentre: ReportDefinition = {
  id: 'inventory-matrix-brand-cost-centres',
  module: 'inventory',
  title: 'Brand × Cost Centre',
  description:
    'How much of what each department holds and consumed belongs to each brand — central stock and every brand’s share, at its own average — with the stock no department holds on its own lines.',
  filters: FILTERS,
  columns: [
    { key: 'costCentre', label: 'Cost Centre', type: 'text', width: 28 },
    { key: 'rollsUpInto', label: 'Rolls Up Into', type: 'text', width: 20 },
    { key: 'share', label: 'Brand Share', type: 'text', width: 18 },
    money('held', 'Held on Its Floor'),
    money('issued', 'Issued to It'),
    money('returned', 'Returned by It'),
    money('consumed', 'Consumed (Net)'),
  ],
  grids: false,
  register: {
    documentKey: 'costCentre',
    documentColumns: ['costCentre', 'rollsUpInto'],
    noun: { one: 'cost centre', many: 'cost centres' },
    monthKey: false,
  },

  async run({ tx, params }) {
    const f = await costCentreFigures(tx, params)
    const rows: Array<Record<string, unknown>> = []
    for (const l of f.lines) {
      for (const s of f.shares) {
        const c = f.sumCells([l.key], s)
        if (!f.any(c)) continue
        rows.push({
          costCentre: l.name,
          rollsUpInto: l.kind === 'CENTRE' ? l.parent : l.kind === 'PLACE' ? 'No cost centre' : '',
          share: f.shareName.get(s) ?? 'A brand',
          held: orNull(c.held),
          issued: l.kind === 'PLACE' ? null : orNull(c.issued),
          returned: l.kind === 'PLACE' ? null : orNull(c.returned),
          consumed: l.kind === 'PLACE' ? null : orNull(c.issued - c.returned),
        })
      }
    }
    const columns = [...f.shares.map((s) => f.shareName.get(s) ?? 'A brand'), f.filtered ? 'Total' : 'Company']
    const gridOf = (title: string, lines: typeof f.lines, value: (c: { held: number; issued: number; returned: number }) => number): Matrix => ({
      title,
      rowLabel: 'Cost centre',
      columns,
      format: 'money',
      rows: [
        ...lines.map((l) => ({ label: l.name, values: [...f.shares.map((s) => orNull(value(f.sumCells([l.key], s)))), orNull(value(f.sumCells([l.key])))] })),
        {
          label: f.filtered ? 'Total for these filters' : 'Company',
          values: [...f.shares.map((s) => orNull(value(f.sumCells(lines.map((l) => l.key), s)))), orNull(value(f.sumCells(lines.map((l) => l.key))))],
        },
      ],
    })
    const holding = f.lines.filter((l) => l.kind !== 'SAMPLING' && Math.abs(f.sumCells([l.key]).held) > 0.005)
    const using = f.lines.filter((l) => l.kind !== 'PLACE' && f.any({ held: 0, issued: f.sumCells([l.key]).issued, returned: f.sumCells([l.key]).returned }))
    const held = gridOf('Held, by brand, ₹', holding, (c) => c.held)
    const consumedGrid = gridOf(`Consumed ${f.start ? 'in the period' : 'up to that day'}, by brand, ₹`, using, (c) => c.issued - c.returned)

    const centralHeld = f.sumCells(f.lines.map((l) => l.key), '').held
    const used = f.sumCells(using.map((l) => l.key))
    const topBrand = f.shares
      .filter((s) => s !== '')
      .map((s) => ({ name: f.shareName.get(s) ?? 'A brand', v: f.sumCells(using.map((l) => l.key), s) }))
      .map((b) => ({ name: b.name, v: b.v.issued - b.v.returned }))
      .sort((a, b) => b.v - a.v)[0]
    const insights: string[] = []
    if (f.heldAll > 0) insights.push(`${pctOf(centralHeld, f.heldAll)} of the stock is central, for any brand; the rest is earmarked for a brand.`)
    if (topBrand && topBrand.v > 0) insights.push(`${topBrand.name}’s orders consumed the most of a brand’s stock: ${rupees(topBrand.v)}.`)
    if (f.books !== null && Math.abs(f.heldAll - f.books) >= 0.5) insights.push(`The lines make ${rupees(f.heldAll)} but the books carry ${rupees(f.books)}: run Stock Audit & Reconciliation.`)

    return {
      rows,
      analysis: {
        headline: rows.length
          ? `As on ${asOnWords(f.day)}: ${rupees(f.heldAll)} of stock across ${f.shares.length} ${f.shares.length === 1 ? 'share' : 'shares'}; ${rupees(used.issued - used.returned)} consumed ${f.start ? 'in the period' : 'up to that day'}.`
          : 'Nothing held or consumed for these filters.',
        kpis: [
          { label: 'Stock value', value: rows.length ? f.heldAll : null, format: 'money', basis: f.filtered ? 'for these filters' : 'the company’s' },
          { label: 'Central stock', value: rows.length ? r2(centralHeld) : null, format: 'money', basis: 'for any brand' },
          { label: 'Earmarked for brands', value: rows.length ? r2(f.heldAll - centralHeld) : null, format: 'money', basis: 'the brands’ shares together' },
          { label: 'Consumed', value: rows.length ? r2(used.issued - used.returned) : null, format: 'money', basis: 'issued less returns, every share' },
        ],
        matrix: held.rows.length > 1 ? held : undefined,
        matrices: consumedGrid.rows.length > 1 ? [consumedGrid] : [],
        panels: [],
        insights,
        caveats: RULES,
      },
    }
  },
}
