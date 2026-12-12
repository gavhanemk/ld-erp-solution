import type { ReportDefinition } from '../types'
import { exemptGoodsOf, type ExemptGoods } from '../../services/jobWork/eway'

/**
 * Item categories and the e-way bill's 50 km job work exemption (docs/15 §9 D).
 *
 * Within our state, job work in hank, yarn, fabric and garments to a unit within
 * 50 km needs no e-way bill. Which category an item is filed under decides
 * whether it counts — the same rule Send out uses (`exemptGoodsOf`). This lists
 * the categories that match none of them, so their items always take the
 * stricter rule (an e-way bill above the limit), and anything misfiled shows.
 * Ticked, it lists every category with what it counts as.
 */

const GROUP_TYPE: Record<string, string> = { FINISHED_GOODS: 'FINISHED_GOOD', SEMI_FINISHED: 'SEMI_FINISHED' }
const WORDS: Record<ExemptGoods, string> = {
  HANK_YARN: 'Hank or yarn (the name says so)',
  THREAD: 'Thread, counted as yarn',
  FABRIC: 'Fabric',
  GARMENTS: 'Garments (finished goods)',
}

export const jobWorkEWayCategories: ReportDefinition = {
  id: 'job-work-eway-categories',
  module: 'inventory',
  title: 'E-way Exemption: Item Categories',
  description:
    'Item categories whose items are not hank, yarn, fabric or garments, so job work in them needs an e-way bill above the limit even within 50 km.',
  filters: [{ key: 'all', label: 'Show every category, with what it counts as', type: 'boolean' }],
  columns: [
    { key: 'counts', label: 'Exemption', type: 'badge', width: 18,
      badges: { NONE: 'None — stricter rule', PANELS: 'None — cut panels (CA to confirm)', HANK_YARN: 'Hank or yarn', THREAD: 'Thread (as yarn)', FABRIC: 'Fabric', GARMENTS: 'Garments' },
      badgeTones: { NONE: 'warn', PANELS: 'warn', HANK_YARN: 'good', THREAD: 'good', FABRIC: 'good', GARMENTS: 'good' } },
    { key: 'group', label: 'Items & Products tab', type: 'text', width: 20 },
    { key: 'main', label: 'Main Category', type: 'text', width: 24 },
    { key: 'category', label: 'Category', type: 'text', width: 28 },
    { key: 'items', label: 'Active Items', type: 'integer', total: 'sum' },
    { key: 'why', label: 'Why', type: 'text', width: 48 },
  ],
  grids: false,

  async run({ tx, params, rowCap }) {
    const cats = await tx.itemCategory.findMany({
      // Expense heads never go out on a challan.
      where: { isActive: true, NOT: { itemGroup: 'EXPENSES' } },
      orderBy: [{ itemGroup: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        itemGroup: true,
        parent: { select: { name: true, itemGroup: true } },
        _count: { select: { items: { where: { isActive: true } } } },
      },
    })
    const groupWords: Record<string, string> = { RAW_MATERIALS: 'Raw Materials', SEMI_FINISHED: 'Semi-Finished', FINISHED_GOODS: 'Finished Goods', FIXED_ASSETS: 'Fixed Assets' }
    const all = cats.map((c) => {
      // A sub-category takes its main category's tab.
      const group = c.parent?.itemGroup ?? c.itemGroup
      const goods = exemptGoodsOf({ type: GROUP_TYPE[group] ?? 'RAW_MATERIAL', category: { name: c.name, parent: c.parent } })
      const panels = group === 'SEMI_FINISHED'
      return {
        counts: goods ?? (panels ? 'PANELS' : 'NONE'),
        group: groupWords[group] ?? group,
        main: c.parent?.name ?? c.name,
        category: c.parent ? c.name : '(main category)',
        items: c._count.items,
        why: goods
          ? WORDS[goods]
          : panels
            ? 'Semi-finished (cut panels): the stricter rule until the CA says they count as garments'
            : 'Its name, and its main category’s, say none of hank, yarn, thread or fabric',
      }
    })
    // A category with no items of its own (a main category holding sub-categories) sends nothing out.
    const none = all.filter((r) => (r.counts === 'NONE' || r.counts === 'PANELS') && r.items > 0)
    const shown = (params.all ? all : none).slice(0, rowCap)
    const itemsOut = none.reduce((t, r) => t + r.items, 0)
    return {
      rows: shown,
      totalRows: (params.all ? all : none).length > rowCap ? (params.all ? all : none).length : undefined,
      analysis: {
        headline: none.length
          ? `${none.length} ${none.length === 1 ? 'category' : 'categories'}, with ${itemsOut} active ${itemsOut === 1 ? 'item' : 'items'}, match none of hank, yarn, fabric or garments: job work in them needs an e-way bill above the limit, even within 50 km.`
          : 'Every category matches hank, yarn, fabric or garments.',
        kpis: [
          { label: 'Categories with no exemption', value: none.length, format: 'integer', basis: 'stricter rule', tone: none.length ? 'warn' : undefined },
          { label: 'Their active items', value: itemsOut, format: 'integer', basis: 'need an e-way bill above the limit' },
          { label: 'Categories that match', value: all.length - none.length, format: 'integer', basis: 'hank, yarn, thread, fabric, garments', tone: 'good' },
        ],
        exceptions: [],
        panels: [],
        insights: none.some((r) => r.counts === 'PANELS')
          ? ['Semi-finished categories (cut panels) are listed until the CA says whether they count as garments (docs/15 §9 D).']
          : [],
        caveats: [
          'An item counts by the category it is filed under: a category, or the main category above it, whose name says hank or yarn, thread, or fabric; or a finished good, as garments.',
          'A challan gets the exemption only when every item on it counts. One trim on it, and the stricter rule applies.',
          'The exemption also needs the unit within the distance in Settings → Preferences → Job work (50 km), and its distance set on its store.',
        ],
      },
    }
  },
}
