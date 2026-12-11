import type { Prisma, PrismaClient, TraceKind } from '@prisma/client'
import type { LineageStep } from './traceLinks.service'

/*
 * A sticker's history as one person may see it (docs/16 §8). Each end of each
 * step is opened only when the person may open that kind: a store sticker or
 * a garment needs Inventory, a lay or a bundle Production, a goods receipt
 * Purchase, a challan Sales. A step's end they may not open shows its kind and
 * code and nothing else — no item, no supplier, no customer, no quantity.
 * Nothing here carries money.
 */

type Db = Prisma.TransactionClient | PrismaClient
export type Module = 'inventory' | 'production' | 'purchase' | 'sales'

/** The module of each kind; a document's comes from the link that names it. */
const KIND_MODULE: Record<TraceKind, Module | null> = {
  PACKAGE: 'inventory',
  GARMENT: 'inventory',
  CARTON: 'inventory',
  LAY: 'production',
  BUNDLE: 'production',
  WASH_LOT: 'production',
  DOCUMENT: null,
}

/** What a document is, and whose module it is, by the link it is on. */
const DOCUMENT_BY_EVENT: Record<string, { title: string; module: Module }> = {
  GRN: { title: 'Goods receipt', module: 'purchase' },
  CGRN: { title: 'Job Work In receipt', module: 'inventory' },
  STOCK_IN: { title: 'Stock in', module: 'inventory' },
  OPENING: { title: 'Opening stock', module: 'inventory' },
  JW_RETURN: { title: 'Job-work return', module: 'inventory' },
  FLOOR_RETURN: { title: 'Returned from the floor on', module: 'inventory' },
  ISSUE: { title: 'Issued on', module: 'inventory' },
  DISPATCH: { title: 'Delivery challan', module: 'sales' },
}

export interface NodeView {
  kind: TraceKind
  code: string
  /** The person may not open it: only its kind and code are shown. */
  locked: boolean
  title: string | null
}

export interface StepView {
  parent: NodeView
  child: NodeView
  /** Left out when either end is locked. */
  qty: number | null
  uom: string | null
  eventType: string
  depth: number
}

const moduleOf = (kind: TraceKind, eventType: string): Module => KIND_MODULE[kind] ?? DOCUMENT_BY_EVENT[eventType]?.module ?? 'inventory'

/** Each step with its two ends described, or locked, for the person asking. */
export async function viewSteps(db: Db, steps: LineageStep[], may: (module: Module) => boolean): Promise<StepView[]> {
  // The codes the person may open, by kind, to describe in one query a kind.
  const open = new Map<TraceKind, Set<string>>()
  const ends = steps.flatMap((s) => [
    { kind: s.parentKind, code: s.parentCode, eventType: s.eventType },
    { kind: s.childKind, code: s.childCode, eventType: s.eventType },
  ])
  for (const e of ends) {
    if (e.kind === 'DOCUMENT' || !may(moduleOf(e.kind, e.eventType))) continue
    const set = open.get(e.kind) ?? new Set<string>()
    set.add(e.code)
    open.set(e.kind, set)
  }
  const list = (kind: TraceKind) => [...(open.get(kind) ?? [])]
  const [packages, bundles, garments, lays] = await Promise.all([
    list('PACKAGE').length ? db.stockPackage.findMany({ where: { code: { in: list('PACKAGE') } }, select: { code: true, item: { select: { name: true } } } }) : [],
    list('BUNDLE').length
      ? db.productionBundle.findMany({ where: { code: { in: list('BUNDLE') } }, select: { code: true, qty: true, size: { select: { code: true } }, moLine: { select: { color: true, style: { select: { code: true } } } } } })
      : [],
    list('GARMENT').length ? db.garment.findMany({ where: { code: { in: list('GARMENT') } }, select: { code: true, item: { select: { name: true } }, size: { select: { code: true } } } }) : [],
    list('LAY').length ? db.cuttingOrder.findMany({ where: { cutOrderNumber: { in: list('LAY') } }, select: { cutOrderNumber: true, mo: { select: { moNumber: true } } } }) : [],
  ])
  const titles = new Map<string, string>([
    ...packages.map((p) => [`PACKAGE|${p.code}`, p.item.name] as [string, string]),
    ...bundles.map((b) => [`BUNDLE|${b.code}`, [b.moLine.style.code, b.moLine.color, b.size ? `size ${b.size.code}` : null].filter(Boolean).join(' · ')] as [string, string]),
    ...garments.map((g) => [`GARMENT|${g.code}`, [g.item.name, g.size ? `size ${g.size.code}` : null].filter(Boolean).join(' · ')] as [string, string]),
    ...lays.map((c) => [`LAY|${c.cutOrderNumber}`, `Lay on ${c.mo.moNumber}`] as [string, string]),
  ])
  const node = (kind: TraceKind, code: string, eventType: string): NodeView => {
    const locked = !may(moduleOf(kind, eventType))
    if (locked) return { kind, code, locked, title: null }
    const title = kind === 'DOCUMENT' ? (DOCUMENT_BY_EVENT[eventType]?.title ?? 'Document') : kind === 'CARTON' ? 'Carton' : (titles.get(`${kind}|${code}`) ?? null)
    return { kind, code, locked, title }
  }
  return steps.map((s) => {
    const parent = node(s.parentKind, s.parentCode, s.eventType)
    const child = node(s.childKind, s.childCode, s.eventType)
    const shown = !parent.locked && !child.locked
    return { parent, child, qty: shown ? s.qty : null, uom: shown ? s.uom : null, eventType: s.eventType, depth: s.depth }
  })
}
