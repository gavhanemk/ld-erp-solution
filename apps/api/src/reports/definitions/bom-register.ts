import type { Exception, Kpi, Panel, ReportDefinition } from '../types'
import { round2 } from './shared'
import { rupees } from './inventory-shared'
import { bomListWhere } from '../../lib/bomList'
import { bomColoursOf } from '../../lib/bomColours'

/**
 * BOM Register (12 Dec 2026, the owner: "a detailed report, in Excel and
 * PDF, like a professional ERP's"). Every BOM the Bill of Materials screen
 * lists, with every line of it — each material, and each labour and overhead
 * cost — and the BOM's own figures per piece printed once beside them.
 *
 * The BOMs are the screen's own: the same search, status and dropdowns
 * (lib/bomList), so the export of a filtered list is that list. Nothing is
 * added up across BOMs: each one's figures are per piece of its own garment.
 */

const STATUS_WORD: Record<string, string> = { APPROVED: 'Approved', DRAFT: 'Draft', OBSOLETE: 'Obsolete' }
const KIND_WORD = { MATERIAL: 'Material', LABOUR: 'Labour', OVERHEAD: 'Overhead' } as const
const num = (v: unknown) => (v == null ? null : Number(v))
const q4 = (n: number) => Math.round(n * 10000) / 10000

export const bomRegister: ReportDefinition = {
  id: 'bom-register',
  module: 'production',
  // Costs and margins: the BOM screen's right and "See costs & margins" (Role access).
  rights: [
    ['masters', 'view'],
    ['masters.costing', 'view'],
  ],
  title: 'BOM Register',
  description:
    'Every BOM with its lines — each material with its process, quantity per piece (by size where set), rate and amount, and each labour and overhead cost — and the BOM’s material, labour, overhead, cost per piece, selling price and margin.',
  filters: [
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
  ],
  columns: [
    { key: 'sr', label: 'Sr. No.', type: 'integer', width: 7, total: 'none' },
    { key: 'bom', label: 'BOM', type: 'text', width: 30 },
    { key: 'styleCode', label: 'Style Code', type: 'text', width: 14 },
    { key: 'styleName', label: 'Style Name', type: 'text', width: 30 },
    { key: 'brand', label: 'Brand', type: 'text', width: 16 },
    { key: 'colours', label: 'Colours', type: 'text', width: 20 },
    { key: 'version', label: 'Version', type: 'text', width: 9 },
    {
      key: 'status',
      label: 'Status',
      type: 'badge',
      width: 11,
      badges: STATUS_WORD,
      badgeTones: { APPROVED: 'good', DRAFT: 'warn', OBSOLETE: 'neutral' },
    },
    { key: 'baseSize', label: 'Base Size', type: 'text', width: 9 },
    { key: 'routing', label: 'Routing', type: 'text', width: 22 },
    { key: 'kind', label: 'Line', type: 'text', width: 10 },
    { key: 'itemCode', label: 'Item Code', type: 'text', width: 14 },
    { key: 'item', label: 'Item / Cost', type: 'text', width: 32 },
    { key: 'category', label: 'Category', type: 'text', width: 22 },
    { key: 'process', label: 'Process', type: 'text', width: 16 },
    { key: 'whose', label: 'Whose', type: 'text', width: 11 },
    { key: 'qtyPerPc', label: 'Qty / Pc', type: 'qty', unitKey: 'unit', total: 'none' },
    { key: 'unit', label: 'Unit', type: 'text', width: 7 },
    { key: 'bySize', label: 'By Size', type: 'text', width: 30 },
    { key: 'rate', label: 'Rate', type: 'money', total: 'none' },
    { key: 'amount', label: 'Amount / Pc', type: 'money', total: 'none' },
    { key: 'materialPc', label: 'Material / Pc', type: 'money', total: 'none' },
    { key: 'labourPc', label: 'Labour / Pc', type: 'money', total: 'none' },
    { key: 'overheadPc', label: 'Overhead / Pc', type: 'money', total: 'none' },
    { key: 'costPc', label: 'Cost / Pc', type: 'money', total: 'none' },
    { key: 'sellingPrice', label: 'Selling Price', type: 'money', total: 'none' },
    { key: 'marginPct', label: 'Margin %', type: 'percent', total: 'none' },
    { key: 'approvedBy', label: 'Approved By', type: 'text', width: 16 },
    { key: 'approvedOn', label: 'Approved On', type: 'date' },
    { key: 'note', label: 'BOM Note', type: 'text', width: 40 },
  ],
  grids: false,
  register: {
    documentKey: 'bom',
    noun: { one: 'BOM', many: 'BOMs' },
    lineKeys: ['kind', 'itemCode', 'item', 'category', 'process', 'whose', 'qtyPerPc', 'unit', 'bySize', 'rate', 'amount'],
    // Landscape A4: what is read together shares a column — the style's name
    // under its BOM, the status under the version, the code and category
    // under the item, the cost's parts under the cost per piece.
    print: [
      { key: 'sr', label: 'Sr.' },
      { key: 'bom', sub: ['styleName', 'brand'], label: 'BOM', wrap: true, wide: true },
      { key: 'version', sub: ['status', 'baseSize'], label: 'Ver.', subLabel: 'Status · Base size' },
      { key: 'kind' },
      { key: 'item', sub: ['itemCode', 'category', 'bySize'], subLabel: 'Code · Category · By size', wrap: true, wide: true },
      { key: 'process', sub: ['whose'], wrap: true },
      { key: 'qtyPerPc' },
      { key: 'rate' },
      { key: 'amount' },
      { key: 'costPc', sub: ['materialPc', 'labourPc', 'overheadPc'], label: 'Cost / Pc', subLabel: 'Material · Labour · Overhead' },
      { key: 'sellingPrice', sub: ['marginPct'], label: 'Price', subLabel: 'Margin' },
      { key: 'approvedBy', sub: ['approvedOn'], label: 'Approved', wrap: true },
    ],
    noteKey: 'note',
    monthKey: false,
  },

  async run({ tx, params, rowCap }) {
    const status = params.status === 'all' ? '' : params.status || 'DRAFT,APPROVED'
    const boms = await tx.bOM.findMany({
      where: bomListWhere({ ...params, status }) as never,
      select: {
        id: true,
        version: true,
        color: true,
        colors: true,
        status: true,
        totalCost: true,
        labourCost: true,
        overheadCost: true,
        costPerPiece: true,
        sellingPrice: true,
        marginPercent: true,
        approvedAt: true,
        notes: true,
        approvedBy: { select: { name: true } },
        baseSize: { select: { code: true } },
        routing: { select: { code: true, name: true } },
        style: { select: { code: true, name: true, colors: true, stage: true, brand: { select: { name: true } } } },
        lines: {
          orderBy: { sortOrder: 'asc' },
          select: {
            effectiveQty: true,
            unitCost: true,
            totalCost: true,
            customerSupplied: true,
            department: { select: { name: true } },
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
            sizes: { select: { effectiveQty: true, size: { select: { code: true, sequence: true } } } },
          },
        },
        costLines: {
          orderBy: { sortOrder: 'asc' },
          select: { kind: true, name: true, basis: true, value: true, amount: true, department: { select: { name: true } } },
        },
      },
      orderBy: [{ style: { code: 'asc' } }, { createdAt: 'asc' }],
    })

    const rows: Array<Record<string, unknown>> = []
    for (const [n, b] of boms.entries()) {
      const cols = bomColoursOf(b)
      const material = num(b.totalCost) ?? 0
      const labour = num(b.labourCost) ?? 0
      const overhead = num(b.overheadCost) ?? 0
      const cost = num(b.costPerPiece) ?? round2(material + labour + overhead)
      const price = num(b.sellingPrice)
      const doc = {
        sr: n + 1,
        bom: `${b.style.code} · ${cols.length ? cols.join(', ') : 'All colours'} · v${b.version}`,
        styleCode: b.style.code,
        styleName: b.style.name,
        brand: b.style.brand?.name ?? '',
        colours: cols.join(', ') || 'All colours',
        version: `v${b.version}`,
        status: b.status,
        baseSize: b.baseSize?.code ?? '',
        routing: b.routing ? `${b.routing.code} — ${b.routing.name}` : '',
        materialPc: round2(material),
        labourPc: round2(labour),
        overheadPc: round2(overhead),
        costPc: round2(cost),
        sellingPrice: price,
        // A fraction, as report percentages are: 0.3 prints 30.0%.
        marginPct: (() => {
          const m = num(b.marginPercent) ?? (price && price > 0 ? ((price - cost) / price) * 100 : null)
          return m == null ? null : Math.round(m * 100) / 10000
        })(),
        approvedBy: b.approvedBy?.name ?? '',
        approvedOn: b.approvedAt,
        note: b.notes?.trim() || '',
      }
      for (const l of b.lines) {
        const it = l.componentItem
        const shade = [it.designNo ? `Design ${it.designNo}` : '', it.color ?? ''].filter(Boolean).join(' · ')
        const sizes = [...l.sizes].sort((x, y) => x.size.sequence - y.size.sequence)
        rows.push({
          ...doc,
          kind: KIND_WORD.MATERIAL,
          itemCode: it.code,
          item: shade ? `${it.name} · ${shade}` : it.name,
          category: [it.category?.parent?.name, it.category?.name].filter(Boolean).join(' › '),
          process: l.department?.name ?? '',
          whose: l.customerSupplied ? 'Customer’s' : 'Ours',
          qtyPerPc: q4(Number(l.effectiveQty)),
          unit: it.uom?.symbol ?? '',
          bySize: sizes.length ? `By size ${sizes.map((z) => `${z.size.code}: ${q4(Number(z.effectiveQty))}`).join(' · ')}` : '',
          rate: num(l.unitCost),
          amount: l.totalCost == null ? null : round2(Number(l.totalCost)),
        })
      }
      for (const c of b.costLines) {
        rows.push({
          ...doc,
          kind: KIND_WORD[c.kind],
          itemCode: '',
          item: c.basis === 'PERCENT' ? `${c.name} (${Number(c.value)}%)` : c.name,
          category: '',
          process: c.department?.name ?? '',
          whose: '',
          qtyPerPc: null,
          unit: '',
          bySize: '',
          rate: c.basis === 'PER_PIECE' ? Number(c.value) : null,
          amount: round2(Number(c.amount)),
        })
      }
      // A BOM with no lines yet still lists, so the register names every BOM.
      if (!b.lines.length && !b.costLines.length) rows.push({ ...doc, kind: '', item: 'No lines yet' })
    }

    // ── The summary ──
    const approved = boms.filter((b) => b.status === 'APPROVED')
    const drafts = boms.filter((b) => b.status === 'DRAFT')
    const obsolete = boms.filter((b) => b.status === 'OBSOLETE')
    const unpriced = approved.filter((b) => b.sellingPrice == null)
    const costOf = (b: (typeof boms)[number]) => num(b.costPerPiece) ?? (num(b.totalCost) ?? 0) + (num(b.labourCost) ?? 0) + (num(b.overheadCost) ?? 0)
    const label = (b: (typeof boms)[number]) => `${b.style.code} ${bomColoursOf(b).join(', ') || 'all colours'} v${b.version}`
    const dearest = [...approved].sort((x, y) => costOf(y) - costOf(x))
    // A style in production with a colour no approved BOM covers: its MOs cannot be released.
    const styles = new Map<string, { code: string; colours: string[]; stage: string | null; covered: Set<string>; all: boolean }>()
    for (const b of boms) {
      const s = styles.get(b.style.code) ?? { code: b.style.code, colours: b.style.colors, stage: b.style.stage, covered: new Set<string>(), all: false }
      if (b.status === 'APPROVED') {
        const cols = bomColoursOf(b)
        if (!cols.length) s.all = true
        for (const c of cols) s.covered.add(c.toLowerCase())
      }
      styles.set(b.style.code, s)
    }
    const uncovered = [...styles.values()]
      .filter((s) => s.stage === 'PRODUCTION' && !s.all)
      .flatMap((s) => s.colours.filter((c) => !s.covered.has(c.toLowerCase())).map((c) => `${s.code} ${c}`))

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
    const panels: Panel[] = [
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
        caveats: [
          'Every figure is per piece of the BOM’s own garment; nothing is added up across BOMs.',
          'Rates are the BOM’s own, set when it was costed — not today’s stock rate.',
          'A size’s own quantity is shown beside the base size’s; the amount is at the base size.',
          'A customer’s material on job work is listed at no cost to us.',
        ],
      },
    }
  },
}
