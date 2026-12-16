import type { Prisma } from '@prisma/client'
import type { Exception, Kpi, Panel, ReportDefinition, ReportFilter, ReportParams } from '../types'
import { withSections } from '../sections'
import { round2 } from './shared'
import { rupees } from './inventory-shared'
import { bomListWhere } from '../../lib/bomList'
import { bomColoursOf } from '../../lib/bomColours'

/**
 * BOM Register (12 Dec 2026, the owner: "a detailed report, in Excel and
 * PDF, like a professional ERP's"; 14 Dec: "the style no., and against each
 * style its costing per piece in a proper table — not the process detail").
 *
 * Two tabs:
 *   - Costing summary: one row per BOM — the style and colour, and
 *     its material, labour, overhead, cost per piece, price and margin;
 *   - Materials: each BOM's materials — item, unit, quantity per piece, rate
 *     and amount — with the BOM's costing beside them. No process, and no
 *     labour line by line: the labour is one figure in the costing.
 *
 * The BOMs are the Bill of Materials screen's own: the same search, status
 * and dropdowns (lib/bomList), so the export of a filtered list is that list.
 * Nothing is added up across BOMs: each one's figures are per piece of its
 * own garment.
 */

const STATUS_WORD: Record<string, string> = { APPROVED: 'Approved', DRAFT: 'Draft', OBSOLETE: 'Obsolete' }
const num = (v: unknown) => (v == null ? null : Number(v))
const q4 = (n: number) => Math.round(n * 10000) / 10000
const RIGHTS: Array<[string, string]> = [
  ['masters', 'view'],
  ['masters.costing', 'view'],
]

const FILTERS: ReportFilter[] = [
  {
    key: 'status',
    label: 'Status',
    type: 'select',
    emptyLabel: 'In use and drafts',
    options: [
      { value: 'APPROVED', label: 'Approved (in use)' },
      { value: 'DRAFT', label: 'Drafts' },
      { value: 'OBSOLETE', label: 'Obsolete' },
      { value: 'all', label: 'Every BOM' },
    ],
  },
  { key: 'styles', label: 'Style', type: 'select', optionsFrom: 'styles', wide: true },
  { key: 'colours', label: 'Colour', type: 'text', help: 'One colour, as the style names it' },
  { key: 'brands', label: 'Brand', type: 'select', optionsFrom: 'brands' },
  { key: 'items', label: 'Item used', type: 'select', optionsFrom: 'items', wide: true },
  {
    key: 'priced',
    label: 'Price',
    type: 'select',
    options: [
      { value: 'yes', label: 'Priced' },
      { value: 'no', label: 'Not priced yet' },
    ],
  },
  { key: 'q', label: 'Search', type: 'text', help: 'Style code or name, colour or version' },
]

/** The BOMs the filters ask for, by style code, each with its materials. */
async function bomsFor(tx: Prisma.TransactionClient, params: ReportParams) {
  const status = params.status === 'all' ? '' : params.status || 'DRAFT,APPROVED'
  return tx.bOM.findMany({
    where: bomListWhere({ ...params, status }) as never,
    select: {
      id: true,
      version: true,
      color: true,
      colors: true,
      status: true,
      totalCost: true,
      labourCost: true,
      jobWorkCost: true,
      overheadCost: true,
      costPerPiece: true,
      sellingPrice: true,
      marginPercent: true,
      approvedAt: true,
      notes: true,
      approvedBy: { select: { name: true } },
      baseSize: { select: { code: true } },
      style: { select: { code: true, name: true, colors: true, stage: true, brand: { select: { name: true } } } },
      lines: {
        orderBy: { sortOrder: 'asc' },
        select: {
          effectiveQty: true,
          unitCost: true,
          totalCost: true,
          customerSupplied: true,
          componentItem: {
            select: {
              code: true,
              name: true,
              designNo: true,
              color: true,
              uom: { select: { symbol: true } },
              category: { select: { name: true, parent: { select: { name: true } } } },
            },
          },
        },
      },
    },
    orderBy: [{ style: { code: 'asc' } }, { createdAt: 'asc' }],
  })
}
type BomRow = Awaited<ReturnType<typeof bomsFor>>[number]

/** One BOM's own figures, per piece: the summary's row and every material row's costing. */
function costingOf(b: BomRow, sr: number) {
  const cols = bomColoursOf(b)
  const material = num(b.totalCost) ?? 0
  const labour = num(b.labourCost) ?? 0
  const jobWork = num(b.jobWorkCost) ?? 0
  const overhead = num(b.overheadCost) ?? 0
  const cost = num(b.costPerPiece) ?? round2(material + labour + jobWork + overhead)
  const price = num(b.sellingPrice)
  const margin = num(b.marginPercent) ?? (price && price > 0 ? ((price - cost) / price) * 100 : null)
  return {
    sr,
    // Which BOM a row is: its id, never printed — the register groups a BOM's lines by it (no version shown, 14 Dec).
    bom: b.id,
    styleCode: b.style.code,
    styleName: b.style.name,
    stage: b.style.stage === 'DEVELOPMENT' ? 'In sampling' : 'Production',
    brand: b.style.brand?.name ?? '',
    colours: cols.join(', ') || 'All colours',
    version: `v${b.version}`,
    status: b.status,
    baseSize: b.baseSize?.code ?? '',
    materials: b.lines.length,
    materialPc: round2(material),
    labourPc: round2(labour),
    jobWorkPc: round2(jobWork),
    overheadPc: round2(overhead),
    costPc: round2(cost),
    sellingPrice: price,
    // A fraction, as report percentages are: 0.3 prints 30.0%.
    marginPct: margin == null ? null : Math.round(margin * 100) / 10000,
    approvedBy: b.approvedBy?.name ?? '',
    approvedOn: b.approvedAt,
    note: b.notes?.trim() || '',
  }
}

const STATUS_COLUMN = {
  key: 'status',
  label: 'Status',
  type: 'badge' as const,
  width: 11,
  badges: STATUS_WORD,
  badgeTones: { APPROVED: 'good' as const, DRAFT: 'warn' as const, OBSOLETE: 'neutral' as const },
}
const CAVEATS = [
  'Every figure is per piece of the BOM’s own garment; nothing is added up across BOMs.',
  'Rates are the BOM’s own, set when it was costed — not today’s stock rate.',
  'Labour, job work and overhead are each one figure for the piece, as costed on the BOM.',
  'A customer’s material on job work is listed at no cost to us.',
]

// ── Tab 1: Costing summary, one row per BOM ────────────────────────────────

const costingSummary: ReportDefinition = {
  id: 'bom-register',
  module: 'production',
  title: 'BOM Register',
  description: 'One row per BOM: the style no. and colour, and its material, labour, overhead, cost per piece, selling price and margin.',
  filters: FILTERS,
  columns: [
    { key: 'sr', label: 'Sr. No.', type: 'integer', width: 7, total: 'none' },
    { key: 'styleCode', label: 'Style No.', type: 'text', width: 14 },
    { key: 'styleName', label: 'Style Name', type: 'text', width: 30 },
    { key: 'stage', label: 'Stage', type: 'text', width: 12 },
    { key: 'brand', label: 'Brand', type: 'text', width: 16 },
    { key: 'colours', label: 'Colour', type: 'text', width: 18 },
    STATUS_COLUMN,
    { key: 'baseSize', label: 'Base Size', type: 'text', width: 9 },
    { key: 'materials', label: 'Materials', type: 'integer', total: 'none' },
    { key: 'materialPc', label: 'Material / Pc', type: 'money', total: 'none' },
    { key: 'labourPc', label: 'Labour / Pc', type: 'money', total: 'none' },
    { key: 'jobWorkPc', label: 'Job Work / Pc', type: 'money', total: 'none' },
    { key: 'overheadPc', label: 'Overhead / Pc', type: 'money', total: 'none' },
    { key: 'costPc', label: 'Cost / Pc', type: 'money', total: 'none' },
    { key: 'sellingPrice', label: 'Selling Price', type: 'money', total: 'none' },
    { key: 'marginPct', label: 'Margin %', type: 'percent', total: 'none' },
    { key: 'approvedBy', label: 'Approved By', type: 'text', width: 16 },
    { key: 'approvedOn', label: 'Approved On', type: 'date' },
  ],
  grids: false,
  register: {
    noun: { one: 'BOM', many: 'BOMs' },
    print: [
      { key: 'sr', label: 'Sr.' },
      { key: 'styleCode', label: 'Style No.' },
      { key: 'styleName', wrap: true, wide: true },
      { key: 'colours', label: 'Colour', wrap: true },
      { key: 'status' },
      { key: 'materialPc', label: 'Material' },
      { key: 'labourPc', label: 'Labour' },
      { key: 'jobWorkPc', label: 'Job Work' },
      { key: 'overheadPc', label: 'Overhead' },
      { key: 'costPc', label: 'Cost / Pc' },
      { key: 'sellingPrice', label: 'Price' },
      { key: 'marginPct', label: 'Margin' },
      // Each in its own column (15 Dec 2026), not the name under the date.
      { key: 'approvedOn', label: 'Approved On' },
      { key: 'approvedBy', label: 'Approved By', wrap: true },
    ],
    monthKey: false,
  },

  async run({ tx, params, rowCap }) {
    const boms = await bomsFor(tx, params)
    const rows = boms.map((b, i) => costingOf(b, i + 1))

    const approved = boms.filter((b) => b.status === 'APPROVED')
    const drafts = boms.filter((b) => b.status === 'DRAFT')
    const obsolete = boms.filter((b) => b.status === 'OBSOLETE')
    const unpriced = approved.filter((b) => b.sellingPrice == null)
    const costOf = (b: BomRow) => num(b.costPerPiece) ?? (num(b.totalCost) ?? 0) + (num(b.labourCost) ?? 0) + (num(b.jobWorkCost) ?? 0) + (num(b.overheadCost) ?? 0)
    const label = (b: BomRow) => `${b.style.code} ${bomColoursOf(b).join(', ') || 'all colours'}`
    const dearest = [...approved].sort((x, y) => costOf(y) - costOf(x))
    // A style in production with a colour no approved BOM covers: its MOs cannot be released.
    const styles = new Map<string, { colours: string[]; stage: string | null; covered: Set<string>; all: boolean }>()
    for (const b of boms) {
      const s = styles.get(b.style.code) ?? { colours: b.style.colors, stage: b.style.stage, covered: new Set<string>(), all: false }
      if (b.status === 'APPROVED') {
        const cols = bomColoursOf(b)
        if (!cols.length) s.all = true
        for (const c of cols) s.covered.add(c.toLowerCase())
      }
      styles.set(b.style.code, s)
    }
    const uncovered = [...styles.entries()]
      .filter(([, s]) => s.stage === 'PRODUCTION' && !s.all)
      .flatMap(([code, s]) => s.colours.filter((c) => !s.covered.has(c.toLowerCase())).map((c) => `${code} ${c}`))

    const kpis: Kpi[] = [
      { label: 'BOMs listed', value: boms.length, format: 'integer', basis: `of ${styles.size} ${styles.size === 1 ? 'style' : 'styles'}` },
      { label: 'Approved', value: approved.length, format: 'integer', basis: 'in use: orders and MOs take these', tone: 'good' },
      { label: 'Drafts', value: drafts.length, format: 'integer', basis: 'to check and approve', tone: drafts.length ? 'warn' : undefined },
      {
        label: 'Highest cost per piece',
        value: dearest[0] ? round2(costOf(dearest[0])) : null,
        format: 'money',
        basis: dearest[0] ? `${label(dearest[0])}, approved` : 'no approved BOM listed',
      },
    ]
    const exceptions: Exception[] = [
      ...(unpriced.length ? [{ label: 'Approved, not priced', value: unpriced.length, format: 'integer' as const, basis: 'quotations and orders get no price from these', tone: 'warn' as const }] : []),
      ...(uncovered.length
        ? [{ label: 'Colours with no approved BOM', value: uncovered.length, format: 'integer' as const, basis: `MOs for them cannot be released: ${uncovered.slice(0, 4).join(', ')}${uncovered.length > 4 ? '…' : ''}`, tone: 'bad' as const }]
        : []),
    ]
    const panels = [
      {
        title: 'BOMs by status',
        question: 'composition',
        format: 'integer',
        points: [
          { label: 'Approved', value: approved.length, tone: 'good' as const },
          { label: 'Draft', value: drafts.length, tone: 'warn' as const },
          { label: 'Obsolete', value: obsolete.length, tone: 'neutral' as const },
        ].filter((p) => p.value > 0),
      },
      {
        title: 'Cost per piece, approved BOMs',
        question: 'ranking',
        format: 'money',
        points: dearest.slice(0, 10).map((b) => ({ label: label(b), value: round2(costOf(b)) })),
        note: 'Each BOM’s own cost for one piece of its garment.',
      },
    ].filter((p) => p.points.length > 0) as Panel[]
    const lowMargin = approved.filter((b) => b.marginPercent != null && Number(b.marginPercent) < 20)

    return {
      rows: rows.slice(0, rowCap),
      totalRows: rows.length > rowCap ? rows.length : undefined,
      analysis: {
        headline: boms.length
          ? `${boms.length} ${boms.length === 1 ? 'BOM' : 'BOMs'}: ${approved.length} approved, ${drafts.length} ${drafts.length === 1 ? 'draft' : 'drafts'}${obsolete.length ? `, ${obsolete.length} obsolete` : ''}.`
          : 'No BOM matches these filters.',
        kpis,
        exceptions,
        panels,
        insights: [
          ...(dearest.length > 1 ? [`Of the approved BOMs, ${label(dearest[0])} costs the most a piece (${rupees(costOf(dearest[0]))}) and ${label(dearest[dearest.length - 1])} the least (${rupees(costOf(dearest[dearest.length - 1]))}).`] : []),
          ...(lowMargin.length ? [`${lowMargin.length} approved ${lowMargin.length === 1 ? 'BOM is' : 'BOMs are'} priced at under a 20% margin.`] : []),
        ],
        caveats: CAVEATS,
      },
    }
  },
}

// ── Tab 2: Materials, each BOM's materials with its costing ────────────────

const materialLines: ReportDefinition = {
  id: 'bom-register',
  module: 'production',
  title: 'BOM Register',
  description: 'Each BOM’s materials — item, unit, quantity per piece, rate and amount — with the BOM’s cost per piece beside them.',
  filters: FILTERS,
  columns: [
    { key: 'styleCode', label: 'Style No.', type: 'text', width: 14 },
    { key: 'styleName', label: 'Style Name', type: 'text', width: 30 },
    { key: 'colours', label: 'Colour', type: 'text', width: 18 },
    STATUS_COLUMN,
    { key: 'line', label: 'Line', type: 'integer', width: 6, total: 'none' },
    { key: 'itemCode', label: 'Item Code', type: 'text', width: 14 },
    { key: 'item', label: 'Item', type: 'text', width: 32 },
    { key: 'category', label: 'Category', type: 'text', width: 22 },
    { key: 'whose', label: 'Whose', type: 'text', width: 11 },
    { key: 'unit', label: 'Unit', type: 'text', width: 7 },
    { key: 'qtyPerPc', label: 'Qty / Pc', type: 'qty', unitKey: 'unit', total: 'none' },
    { key: 'rate', label: 'Rate', type: 'money', total: 'none' },
    { key: 'amount', label: 'Amount / Pc', type: 'money', total: 'none' },
    { key: 'materialPc', label: 'Material / Pc', type: 'money', total: 'none' },
    { key: 'labourPc', label: 'Labour / Pc', type: 'money', total: 'none' },
    { key: 'jobWorkPc', label: 'Job Work / Pc', type: 'money', total: 'none' },
    { key: 'overheadPc', label: 'Overhead / Pc', type: 'money', total: 'none' },
    { key: 'costPc', label: 'Cost / Pc', type: 'money', total: 'none' },
  ],
  grids: false,
  register: {
    documentKey: 'bom',
    noun: { one: 'BOM', many: 'BOMs' },
    lineKeys: ['line', 'itemCode', 'item', 'category', 'whose', 'unit', 'qtyPerPc', 'rate', 'amount'],
    print: [
      { key: 'styleCode', label: 'Style No.' },
      { key: 'colours', label: 'Colour', wrap: true },
      { key: 'status' },
      { key: 'line', label: 'Sr.' },
      { key: 'itemCode' },
      { key: 'item', wrap: true, wide: true },
      { key: 'qtyPerPc' },
      { key: 'rate' },
      { key: 'amount' },
      { key: 'materialPc', label: 'Material' },
      { key: 'labourPc', label: 'Labour' },
      { key: 'jobWorkPc', label: 'Job Work' },
      { key: 'costPc', label: 'Cost / Pc' },
    ],
    monthKey: false,
  },

  async run({ tx, params, rowCap }) {
    const boms = await bomsFor(tx, params)
    const rows: Array<Record<string, unknown>> = []
    for (const [n, b] of boms.entries()) {
      const doc = costingOf(b, n + 1)
      for (const [i, l] of b.lines.entries()) {
        const it = l.componentItem
        const shade = [it.designNo ? `Design ${it.designNo}` : '', it.color ?? ''].filter(Boolean).join(' · ')
        rows.push({
          ...doc,
          line: i + 1,
          itemCode: it.code,
          item: shade ? `${it.name} · ${shade}` : it.name,
          category: [it.category?.parent?.name, it.category?.name].filter(Boolean).join(' › '),
          whose: l.customerSupplied ? 'Customer’s' : 'Ours',
          unit: it.uom?.symbol ?? '',
          qtyPerPc: q4(Number(l.effectiveQty)),
          rate: num(l.unitCost),
          amount: l.totalCost == null ? null : round2(Number(l.totalCost)),
        })
      }
      // A BOM with no materials yet still lists, so the register names every BOM.
      if (!b.lines.length) rows.push({ ...doc, item: 'No materials yet' })
    }
    return {
      rows: rows.slice(0, rowCap),
      totalRows: rows.length > rowCap ? rows.length : undefined,
      analysis: {
        headline: boms.length ? `${rows.length} material lines on ${boms.length} ${boms.length === 1 ? 'BOM' : 'BOMs'}.` : 'No BOM matches these filters.',
        kpis: [{ label: 'BOMs', value: boms.length, format: 'integer', basis: `${rows.length} material lines` }],
        panels: [],
        insights: [],
        caveats: CAVEATS,
      },
    }
  },
}

export const bomRegister = withSections(
  {
    id: 'bom-register',
    module: 'production',
    rights: RIGHTS,
    workbookAllTabs: true,
    title: 'BOM Register',
    description:
      'Every BOM: its costing per piece — material, labour, overhead, cost, price and margin — and its materials with quantity per piece, rate and amount.',
  },
  [
    { key: 'summary', label: 'Costing summary', report: costingSummary },
    { key: 'materials', label: 'Materials', report: materialLines },
  ],
)
