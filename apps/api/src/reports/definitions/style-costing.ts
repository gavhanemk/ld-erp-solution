import type { Exception, Kpi, Panel, ReportDefinition, ReportFilter, ReportParams } from '../types'
import { withSections } from '../sections'
import { round2 } from './shared'
import { rupees } from './inventory-shared'
import { costingAcrossStyles, costingStyles, styleBomCosting } from '../../services/styleCosting.service'

/**
 * Style Costing (Reports → Production; 14 Dec 2026, the owner: "a detailed
 * report, in Excel and PDF, like a professional ERP's"). The Production →
 * Style Costing screen's figures as a report, for one style or every style
 * made, in three tabs:
 *
 *   - Estimated vs actual: each MO's BOM estimate against what it has cost —
 *     material issued less returns at stock cost, job workers' bills before
 *     GST, and the BOM's labour and overhead;
 *   - Material use & wastage: each MO's materials, planned against issued;
 *   - BOM costing by colour: each colour's approved BOM now.
 *
 * Every figure comes from services/styleCosting (and lib/moCost under it),
 * the screen's own, so the report and the screen never disagree.
 */

const OPEN = new Set(['DRAFT', 'RELEASED', 'CUTTING', 'STITCHING', 'FINISHING', 'QC', 'PACKING'])
const MO_STATUS: Record<string, string> = {
  DRAFT: 'Draft',
  RELEASED: 'Released',
  CUTTING: 'Cutting',
  STITCHING: 'Stitching',
  FINISHING: 'Finishing',
  QC: 'QC',
  PACKING: 'Packing',
  COMPLETED: 'Completed',
  CLOSED: 'Closed',
}
const RIGHTS: Array<[string, string]> = [
  ['production.style-costing', 'view'],
  ['masters.costing', 'view'],
]
const r3 = (n: number) => Math.round(n * 1000) / 1000

/** The screen's filters: the style and colour, then the MOs' customer, dates and number. */
const FILTERS: ReportFilter[] = [
  { key: 'style', label: 'Style', type: 'select', optionsFrom: 'styles', wide: true, emptyLabel: 'Every style made' },
  { key: 'colour', label: 'Colour', type: 'text', help: 'One colour, as the style names it' },
  { key: 'customer', label: 'Customer', type: 'select', optionsFrom: 'customers', wide: true },
  { key: 'from', label: 'MOs made from', type: 'date' },
  { key: 'to', label: 'MOs made to', type: 'date' },
  { key: 'mo', label: 'MO or SO no.', type: 'text' },
]
const filterOf = (p: ReportParams, materials: boolean) => ({
  styleId: p.style || undefined,
  colour: p.colour || undefined,
  customerId: p.customer || undefined,
  from: p.from || undefined,
  to: p.to || undefined,
  mo: p.mo || undefined,
  materials,
})
const CAVEATS = [
  'Actual = material issued to the MO less what came back from the floor, at stock cost, plus job workers’ bills before GST, plus the BOM’s labour and overhead (no actual labour is recorded yet).',
  'An MO still in production shows its cost so far; its difference is shown once it is completed.',
  'An MO that makes other styles or colours too is shared by pieces planned.',
]

// ── Tab 1: Estimated vs actual, one row per MO ─────────────────────────────

const estimatedVsActual: ReportDefinition = {
  id: 'style-costing',
  module: 'production',
  title: 'Style Costing',
  description: 'Each MO of a style: pieces planned and made, its BOM estimate, and what it has cost — material issued, job work bills, labour and overhead — with the difference once it is completed.',
  filters: FILTERS,
  columns: [
    { key: 'sr', label: 'Sr. No.', type: 'integer', width: 7, total: 'none' },
    { key: 'mo', label: 'MO', type: 'text', width: 15, link: 'moHref' },
    { key: 'date', label: 'Date', type: 'date' },
    { key: 'status', label: 'Status', type: 'text', width: 11 },
    { key: 'styleCode', label: 'Style Code', type: 'text', width: 14 },
    { key: 'styleName', label: 'Style Name', type: 'text', width: 28 },
    { key: 'customer', label: 'For', type: 'text', width: 24 },
    { key: 'soNumber', label: 'SO No.', type: 'text', width: 15 },
    { key: 'jobWork', label: 'Job Work', type: 'text', width: 9 },
    { key: 'colours', label: 'Colours', type: 'text', width: 18 },
    { key: 'boms', label: 'BOM', type: 'text', width: 9 },
    { key: 'planned', label: 'Pieces Planned', type: 'integer', total: 'sum' },
    { key: 'made', label: 'Pieces Made', type: 'integer', total: 'sum' },
    { key: 'madeB', label: 'Of Them B-grade', type: 'integer', total: 'sum' },
    { key: 'share', label: 'Share of MO', type: 'percent', total: 'none' },
    { key: 'estimate', label: 'Estimated (BOM)', type: 'money', total: 'sum' },
    { key: 'material', label: 'Material Issued', type: 'money', total: 'sum' },
    { key: 'jobWorkBills', label: 'Job Work Bills', type: 'money', total: 'sum' },
    { key: 'labourOverhead', label: 'Labour & Overhead', type: 'money', total: 'sum' },
    { key: 'actual', label: 'Actual', type: 'money', total: 'sum' },
    { key: 'difference', label: 'Actual − Estimated', type: 'money', total: 'sum' },
    { key: 'differencePct', label: 'Difference %', type: 'percent', total: 'none' },
    { key: 'perPiece', label: 'Actual / Pc Made', type: 'money', total: 'none' },
    { key: 'note', label: 'Note', type: 'text', width: 40 },
  ],
  grids: false,
  register: {
    noun: { one: 'MO', many: 'MOs' },
    print: [
      { key: 'sr', label: 'Sr.' },
      { key: 'mo', sub: ['date', 'status'], label: 'MO', subLabel: 'Date · Status' },
      { key: 'styleCode', sub: ['styleName'], label: 'Style', wrap: true, wide: true },
      { key: 'customer', sub: ['soNumber', 'jobWork'], label: 'For', subLabel: 'SO', wrap: true, wide: true },
      { key: 'colours', sub: ['boms'], subLabel: 'BOM', wrap: true },
      { key: 'planned', sub: ['made'], label: 'Pieces', subLabel: 'Made' },
      { key: 'estimate', label: 'Estimated' },
      { key: 'material', label: 'Material' },
      { key: 'jobWorkBills', label: 'Job Work' },
      { key: 'labourOverhead', label: 'Labour & OH' },
      { key: 'actual' },
      { key: 'difference', sub: ['differencePct'], label: 'Difference', subLabel: '%' },
      { key: 'perPiece', label: 'Actual / Pc' },
    ],
    noteKey: 'note',
    monthKey: false,
  },

  async run({ params, rowCap }) {
    const styles = await costingAcrossStyles(filterOf(params, true))
    const rows: Array<Record<string, unknown>> = []
    for (const st of styles) {
      // Materials a completed MO was never issued: its actual cost leaves them out.
      const notIssued = new Map<string, number>()
      for (const m of st.materials) if (m.planned > 0 && Math.abs(m.issued) < 0.0005) notIssued.set(m.moId, (notIssued.get(m.moId) ?? 0) + 1)
      for (const o of st.orders) {
        const done = !OPEN.has(o.status)
        const madeAll = o.made + o.madeB
        const difference = done && o.estimate > 0 ? round2(o.actual - o.estimate) : null
        const missing = done ? (notIssued.get(o.id) ?? 0) : 0
        rows.push({
          mo: o.moNumber,
          moHref: `/production/orders?open=${o.id}`,
          date: o.date,
          status: MO_STATUS[o.status] ?? o.status,
          styleCode: st.style.code,
          styleName: st.style.name,
          customer: o.customer,
          soNumber: o.soNumber ?? '',
          jobWork: o.jobWork ? 'Job work' : '',
          colours: o.colours.join(', '),
          boms: o.versions.map((v) => `v${v}`).join(', ') || 'none',
          planned: o.planned,
          made: madeAll,
          madeB: o.madeB,
          share: Math.round(o.share * 10000) / 10000,
          estimate: o.estimate,
          material: o.actualMaterial,
          jobWorkBills: o.jobWorkBilled,
          labourOverhead: o.labourOverhead,
          actual: o.actual,
          difference,
          // Fractions, as report percentages are: -0.99 prints −99.0%.
          differencePct: difference != null && o.estimate > 0 ? Math.round((difference / o.estimate) * 10000) / 10000 : null,
          perPiece: madeAll > 0 ? round2(o.actual / madeAll) : null,
          note: [
            done ? '' : 'In production: cost so far.',
            missing ? `${missing} material${missing === 1 ? '' : 's'} never issued: the actual leaves ${missing === 1 ? 'it' : 'them'} out.` : '',
            o.costed ? '' : 'A line has no BOM with a cost.',
          ]
            .filter(Boolean)
            .join(' '),
          _done: done,
          _missing: missing,
        })
      }
    }
    rows.sort((a, b) => (b.date as Date).getTime() - (a.date as Date).getTime())
    rows.forEach((r, i) => (r.sr = i + 1))

    const done = rows.filter((r) => r._done)
    const sum = (rs: typeof rows, k: string) => round2(rs.reduce((t, r) => t + Number(r[k] ?? 0), 0))
    const over = done.filter((r) => Number(r.difference ?? 0) > 0)
    const gaps = done.filter((r) => Number(r._missing) > 0)
    const doneGap = sum(done, 'difference')
    const kpis: Kpi[] = [
      { label: 'MOs', value: rows.length, format: 'integer', basis: `${done.length} completed, of ${styles.length} ${styles.length === 1 ? 'style' : 'styles'}` },
      { label: 'Estimated (BOM)', value: sum(rows, 'estimate'), format: 'money', basis: `${sum(rows, 'planned').toLocaleString('en-IN')} pieces planned` },
      { label: 'Actual so far', value: sum(rows, 'actual'), format: 'money', basis: `${sum(rows, 'made').toLocaleString('en-IN')} pieces made` },
      {
        label: 'Completed: actual − estimated',
        value: done.length ? doneGap : null,
        format: 'money',
        basis: done.length ? `over ${done.length} completed ${done.length === 1 ? 'MO' : 'MOs'}` : 'no MO completed yet',
        tone: done.length ? (doneGap > 0 ? 'bad' : 'good') : undefined,
      },
    ]
    const exceptions: Exception[] = [
      ...(over.length ? [{ label: 'Completed over estimate', value: over.length, format: 'integer' as const, basis: `${rupees(sum(over, 'difference'))} over in all`, tone: 'bad' as const }] : []),
      ...(gaps.length ? [{ label: 'Completed with material never issued', value: gaps.length, format: 'integer' as const, basis: 'their actual cost leaves that material out', tone: 'warn' as const }] : []),
    ]
    const byStyle = new Map<string, { estimate: number; actual: number }>()
    for (const r of done) {
      const k = String(r.styleCode)
      const cur = byStyle.get(k) ?? { estimate: 0, actual: 0 }
      cur.estimate += Number(r.estimate)
      cur.actual += Number(r.actual)
      byStyle.set(k, cur)
    }
    const panels: Panel[] = [
      {
        title: 'MOs by stage',
        question: 'composition',
        format: 'integer',
        points: [
          { label: 'In production', value: rows.length - done.length, tone: 'warn' as const },
          { label: 'Completed', value: done.length, tone: 'good' as const },
        ].filter((p) => p.value > 0),
      },
      {
        title: 'Completed MOs: actual − estimated, by style',
        question: 'ranking',
        format: 'money',
        points: [...byStyle.entries()]
          .map(([label, v]) => ({ label, value: round2(v.actual - v.estimate), tone: (v.actual > v.estimate ? 'bad' : 'good') as 'bad' | 'good' }))
          .sort((a, b) => b.value - a.value)
          .slice(0, 10),
      },
    ].filter((p) => p.points.length > 0) as Panel[]

    return {
      rows: rows.slice(0, rowCap).map(({ _done, _missing, ...r }) => r),
      totalRows: rows.length > rowCap ? rows.length : undefined,
      analysis: {
        headline: rows.length
          ? `${rows.length} ${rows.length === 1 ? 'MO' : 'MOs'}: estimated ${rupees(sum(rows, 'estimate'))}, cost so far ${rupees(sum(rows, 'actual'))}.`
          : 'No MO matches these filters.',
        kpis,
        exceptions,
        panels,
        insights: [
          ...(done.length ? [`Completed MOs came to ${rupees(sum(done, 'actual'))} against an estimate of ${rupees(sum(done, 'estimate'))}.`] : []),
          ...(gaps.length ? [`${gaps.length} completed ${gaps.length === 1 ? 'MO was' : 'MOs were'} never issued some of their material through the store, so their actual cost is too low.`] : []),
        ],
        caveats: CAVEATS,
      },
    }
  },
}

// ── Tab 2: Material use & wastage, each material of each MO ────────────────

const materialUse: ReportDefinition = {
  id: 'style-costing',
  module: 'production',
  title: 'Style Costing',
  description: 'Each MO’s materials: planned from its material plan, issued less returns, the difference in quantity and %, and its value at the rate issued.',
  filters: FILTERS,
  columns: [
    { key: 'mo', label: 'MO', type: 'text', width: 15, link: 'moHref' },
    { key: 'status', label: 'MO Status', type: 'text', width: 11 },
    { key: 'styleCode', label: 'Style Code', type: 'text', width: 14 },
    { key: 'itemCode', label: 'Item Code', type: 'text', width: 14 },
    { key: 'item', label: 'Material', type: 'text', width: 32 },
    { key: 'category', label: 'Category', type: 'text', width: 22 },
    { key: 'whose', label: 'Whose', type: 'text', width: 11 },
    { key: 'planned', label: 'Planned (BOM)', type: 'qty', unitKey: 'unit', total: 'sum' },
    { key: 'extra', label: 'Extra Approved', type: 'qty', unitKey: 'unit', total: 'sum' },
    { key: 'issued', label: 'Issued less Returns', type: 'qty', unitKey: 'unit', total: 'sum' },
    { key: 'unit', label: 'Unit', type: 'text', width: 7 },
    { key: 'difference', label: 'Difference', type: 'qty', unitKey: 'unit', total: 'none' },
    { key: 'differencePct', label: 'Difference %', type: 'percent', total: 'none' },
    { key: 'issuedValue', label: 'Issued Value', type: 'money', total: 'sum' },
    { key: 'differenceValue', label: 'Difference Value', type: 'money', total: 'sum' },
    { key: 'note', label: 'Note', type: 'text', width: 30 },
  ],
  grids: false,
  register: {
    documentKey: 'mo',
    noun: { one: 'MO', many: 'MOs' },
    lineKeys: ['itemCode', 'item', 'category', 'whose', 'planned', 'extra', 'issued', 'unit', 'difference', 'differencePct', 'issuedValue', 'differenceValue', 'note'],
    print: [
      { key: 'mo', sub: ['status', 'styleCode'], label: 'MO', subLabel: 'Status · Style' },
      { key: 'item', sub: ['itemCode', 'category'], subLabel: 'Code · Category', wrap: true, wide: true },
      { key: 'whose' },
      { key: 'planned' },
      { key: 'issued', sub: ['extra'], subLabel: 'Extra approved' },
      { key: 'difference', sub: ['differencePct'], subLabel: '%' },
      { key: 'issuedValue', label: 'Issued Value' },
      { key: 'differenceValue', label: 'Difference ₹' },
      { key: 'note', wrap: true },
    ],
    monthKey: false,
  },

  async run({ params, rowCap }) {
    const styles = await costingAcrossStyles(filterOf(params, true))
    const rows: Array<Record<string, unknown>> = []
    for (const st of styles) {
      const mo = new Map(st.orders.map((o) => [o.id, o]))
      for (const m of [...st.materials].sort((a, b) => (mo.get(b.moId)?.date.getTime() ?? 0) - (mo.get(a.moId)?.date.getTime() ?? 0) || a.item.code.localeCompare(b.item.code))) {
        const o = mo.get(m.moId)
        if (!o) continue
        const done = !OPEN.has(o.status)
        const diff = Math.abs(m.issued - m.planned) < 0.0005 ? 0 : r3(m.issued - m.planned)
        const rate = m.issued > 0.0005 ? m.value / m.issued : null
        const none = m.planned > 0 && Math.abs(m.issued) < 0.0005
        rows.push({
          mo: o.moNumber,
          moHref: `/production/orders?open=${o.id}`,
          status: MO_STATUS[o.status] ?? o.status,
          styleCode: st.style.code,
          itemCode: m.item.code,
          item: [m.item.name, m.item.designNo ? `Design ${m.item.designNo}` : '', m.item.color ?? ''].filter(Boolean).join(' · '),
          category: m.item.category,
          whose: m.ownership === 'CUSTOMER_OWNED' ? 'Customer’s' : 'Ours',
          planned: m.planned,
          extra: m.extra || null,
          issued: m.issued,
          unit: m.item.uom ?? '',
          difference: diff,
          differencePct: m.planned > 0 ? Math.round((diff / m.planned) * 10000) / 10000 : null,
          issuedValue: m.value,
          differenceValue: rate == null || diff === 0 ? null : round2(diff * rate),
          note: none ? (done ? 'None issued' : 'Not issued yet') : diff > 0 ? 'Over plan' : diff < 0 ? (done ? 'Under plan' : 'Still to issue') : 'As planned',
          _done: done,
        })
      }
    }
    const done = rows.filter((r) => r._done)
    const over = round2(done.reduce((t, r) => t + Math.max(0, Number(r.differenceValue ?? 0)), 0))
    const none = done.filter((r) => r.note === 'None issued')
    const value = round2(rows.reduce((t, r) => t + Number(r.issuedValue ?? 0), 0))
    return {
      rows: rows.slice(0, rowCap).map(({ _done, ...r }) => r),
      totalRows: rows.length > rowCap ? rows.length : undefined,
      analysis: {
        headline: rows.length ? `${rows.length} material lines on ${new Set(rows.map((r) => r.mo)).size} MOs; ${rupees(value)} issued.` : 'No material planned or issued on these MOs.',
        kpis: [
          { label: 'Material issued', value, format: 'money', basis: 'less returns, at stock cost' },
          { label: 'Over plan, completed MOs', value: over, format: 'money', basis: 'issued beyond the BOM, at the rate issued', tone: over > 0 ? 'bad' : undefined },
          { label: 'Lines over plan', value: done.filter((r) => r.note === 'Over plan').length, format: 'integer', basis: `of ${done.length} on completed MOs` },
        ],
        exceptions: none.length ? [{ label: 'Never issued, completed MOs', value: none.length, format: 'integer', basis: 'materials the store never issued: the actual cost leaves them out', tone: 'warn' }] : [],
        panels: [],
        insights: [],
        caveats: [
          'Planned is each MO’s material plan — the one its requisitions are raised from: the BOM by size, after any size changes.',
          'Extra approved for an MO is in what was issued, not in the plan.',
          'A customer’s material on job work has no value to us.',
          ...CAVEATS.slice(2),
        ],
      },
    }
  },
}

// ── Tab 3: BOM costing by colour ────────────────────────────────────────────

const bomByColour: ReportDefinition = {
  id: 'style-costing',
  module: 'production',
  title: 'Style Costing',
  description: 'Each colour of each style in production: the BOM approved for it now, and its material, labour, overhead, cost per piece, price and margin.',
  filters: FILTERS.filter((f) => f.key === 'style' || f.key === 'colour'),
  columns: [
    { key: 'styleCode', label: 'Style Code', type: 'text', width: 14 },
    { key: 'styleName', label: 'Style Name', type: 'text', width: 28 },
    { key: 'brand', label: 'Brand', type: 'text', width: 16 },
    { key: 'colour', label: 'Colour', type: 'text', width: 16 },
    { key: 'bom', label: 'Approved BOM', type: 'text', width: 14 },
    { key: 'material', label: 'Material / Pc', type: 'money', total: 'none' },
    { key: 'labour', label: 'Labour / Pc', type: 'money', total: 'none' },
    { key: 'overhead', label: 'Overhead / Pc', type: 'money', total: 'none' },
    { key: 'cost', label: 'Cost / Pc', type: 'money', total: 'none' },
    { key: 'price', label: 'Selling Price', type: 'money', total: 'none' },
    { key: 'margin', label: 'Margin %', type: 'percent', total: 'none' },
    { key: 'approvedOn', label: 'Approved On', type: 'date' },
    { key: 'approvedBy', label: 'Approved By', type: 'text', width: 16 },
    { key: 'draft', label: 'Draft Waiting', type: 'text', width: 12 },
  ],
  grids: false,
  register: {
    noun: { one: 'colour', many: 'colours' },
    print: [
      { key: 'styleCode', sub: ['styleName', 'brand'], label: 'Style', wrap: true, wide: true },
      { key: 'colour', wrap: true },
      { key: 'bom', sub: ['draft'], subLabel: 'Draft waiting' },
      { key: 'material' },
      { key: 'labour' },
      { key: 'overhead' },
      { key: 'cost' },
      { key: 'price', sub: ['margin'], subLabel: 'Margin' },
      { key: 'approvedOn', sub: ['approvedBy'] },
    ],
    monthKey: false,
  },

  async run({ params, rowCap }) {
    const ids = params.style ? [params.style] : (await costingStyles('')).map((s) => s.id)
    const rows: Array<Record<string, unknown>> = []
    for (const id of ids) {
      const b = await styleBomCosting(id, params.colour || null)
      for (const c of b.colours) {
        rows.push({
          styleCode: b.style.code,
          styleName: b.style.name,
          brand: b.style.brand ?? '',
          colour: c.colour ?? 'All colours',
          bom: c.bom ? `v${c.bom.version}${c.bom.forAllColours ? ' (all colours)' : ''}` : 'None approved',
          material: c.bom?.material ?? null,
          labour: c.bom?.labour ?? null,
          overhead: c.bom?.overhead ?? null,
          cost: c.bom?.cost ?? null,
          price: c.bom?.price ?? null,
          margin: c.bom?.margin == null ? null : Math.round(c.bom.margin * 100) / 10000,
          approvedOn: c.bom?.approvedAt ?? null,
          approvedBy: c.bom?.approvedBy ?? '',
          draft: c.draft ? `v${c.draft.version}` : '',
        })
      }
    }
    const without = rows.filter((r) => r.bom === 'None approved')
    const unpriced = rows.filter((r) => r.bom !== 'None approved' && r.price == null)
    const costed = rows.filter((r) => r.cost != null).sort((a, b) => Number(b.cost) - Number(a.cost))
    return {
      rows: rows.slice(0, rowCap),
      totalRows: rows.length > rowCap ? rows.length : undefined,
      analysis: {
        headline: rows.length ? `${rows.length} colours of ${new Set(rows.map((r) => r.styleCode)).size} styles; ${rows.length - without.length} with an approved BOM.` : 'No style matches these filters.',
        kpis: [
          { label: 'Colours with an approved BOM', value: rows.length - without.length, format: 'integer', basis: `of ${rows.length}`, tone: without.length ? 'warn' : 'good' },
          { label: 'Highest cost per piece', value: costed[0] ? Number(costed[0].cost) : null, format: 'money', basis: costed[0] ? `${costed[0].styleCode} ${costed[0].colour}` : 'none costed' },
        ],
        exceptions: [
          ...(without.length ? [{ label: 'No approved BOM', value: without.length, format: 'integer' as const, basis: 'MOs for these colours cannot be released', tone: 'bad' as const }] : []),
          ...(unpriced.length ? [{ label: 'Approved, not priced', value: unpriced.length, format: 'integer' as const, basis: 'quotations and orders get no price', tone: 'warn' as const }] : []),
        ],
        panels: [
          {
            title: 'Cost per piece by colour',
            question: 'ranking',
            format: 'money',
            points: costed.slice(0, 10).map((r) => ({ label: `${r.styleCode} ${r.colour}`, value: Number(r.cost) })),
          },
        ].filter((p) => p.points.length > 0) as Panel[],
        insights: [],
        caveats: ['Each colour’s BOM approved now; a colour with none uses the BOM for all colours, where there is one.', 'Every figure is per piece; nothing is added up across colours.'],
      },
    }
  },
}

export const styleCostingReport = withSections(
  {
    id: 'style-costing',
    module: 'production',
    rights: RIGHTS,
    title: 'Style Costing',
    description:
      'A style’s costing from its BOMs and MOs: each MO estimated against actual, each MO’s material planned against issued, and each colour’s approved BOM — for one style or every style made.',
  },
  [
    { key: 'mos', label: 'Estimated vs actual', report: estimatedVsActual },
    { key: 'materials', label: 'Material use & wastage', report: materialUse },
    { key: 'colours', label: 'BOM costing by colour', report: bomByColour },
  ],
)
