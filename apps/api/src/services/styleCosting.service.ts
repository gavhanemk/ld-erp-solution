import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { bomColourless, bomColoursOf, bomCovers } from '../lib/bomColours'
import { jobWorkBilledByMo, materialIssuedByMo, materialIssuedByMoItem } from '../lib/moCost'
import { qtyPlaces } from '@ld-erp/shared'
import { ITEM_SHADE } from '../lib/fabric'
import { materialPlan } from './manufacturing.service'

/**
 * Production → Style Costing (12 Dec 2026, the owner): one style's costing in
 * one place. Read from the BOMs as they are — nothing is copied or worked out
 * twice. Step 1: the approved costing of each colour, and every version's.
 */

const num = (v: unknown) => (v == null ? null : Number(v))
const round2 = (n: number) => Math.round(n * 100) / 100
const round3 = (n: number) => Math.round(n * 1000) / 1000

/** The styles that can be costed: in production, with at least one BOM; matched by code or name. */
export async function costingStyles(q: string) {
  const words = q.trim()
  const styles = await prisma.style.findMany({
    where: {
      stage: 'PRODUCTION',
      boms: { some: {} },
      ...(words ? { OR: [{ code: { contains: words, mode: 'insensitive' } }, { name: { contains: words, mode: 'insensitive' } }] } : {}),
    },
    select: { id: true, code: true, name: true, colors: true, brand: { select: { name: true } }, _count: { select: { boms: true } } },
    orderBy: { code: 'asc' },
    take: 300,
  })
  return styles.map((s) => ({ id: s.id, code: s.code, name: s.name, colours: s.colors, brand: s.brand?.name ?? null, boms: s._count.boms }))
}

/** One style's costing: each colour's approved BOM and every version's figures, then its MOs. */
export async function styleCosting(styleId: string, colour?: string | null) {
  const boms = await styleBomCosting(styleId, colour)
  return { ...(await styleOrders(styleId, boms.style.code, colour?.trim() || null)), ...boms }
}

/** A style's BOMs: each colour's approved one now, and every version's figures. */
export async function styleBomCosting(styleId: string, colour?: string | null) {
  const style = await prisma.style.findUnique({
    where: { id: styleId },
    select: {
      id: true,
      code: true,
      name: true,
      category: true,
      colors: true,
      stage: true,
      brand: { select: { name: true } },
      sizeGroup: { select: { name: true } },
    },
  })
  if (!style) throw new AppError('Style not found', 404, 'NOT_FOUND')

  const boms = await prisma.bOM.findMany({
    where: { styleId },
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
      createdAt: true,
      approvedAt: true,
      approvedBy: { select: { name: true } },
      copiedFrom: { select: { version: true } },
      baseSize: { select: { code: true } },
      _count: { select: { lines: true } },
    },
    orderBy: [{ createdAt: 'asc' }],
  })

  const figures = (b: (typeof boms)[number]) => {
    const material = num(b.totalCost) ?? 0
    const labour = num(b.labourCost) ?? 0
    const overhead = num(b.overheadCost) ?? 0
    const cost = num(b.costPerPiece) ?? round2(material + labour + overhead)
    const price = num(b.sellingPrice)
    return { material, labour, overhead, cost, price, margin: price && price > 0 ? round2(((price - cost) / price) * 100) : null }
  }

  const wanted = colour?.trim() || null
  const shown = wanted ? boms.filter((b) => bomCovers(b, wanted) || bomColourless(b)) : boms

  // Each colour of the style, with the BOM approved for it now (else "all colours"), and any draft on the way.
  const colours = (wanted ? [wanted] : style.colors.length ? style.colors : ['']).map((c) => {
    const forColour = (b: (typeof boms)[number]) => (c ? bomCovers(b, c) : bomColourless(b))
    const approved =
      [...boms].reverse().find((b) => b.status === 'APPROVED' && forColour(b)) ??
      (c ? [...boms].reverse().find((b) => b.status === 'APPROVED' && bomColourless(b)) : undefined)
    const draft = [...boms].reverse().find((b) => b.status === 'DRAFT' && forColour(b))
    return {
      colour: c || null,
      bom: approved
        ? {
            id: approved.id,
            version: approved.version,
            forAllColours: bomColourless(approved),
            components: approved._count.lines,
            baseSize: approved.baseSize?.code ?? null,
            approvedAt: approved.approvedAt,
            approvedBy: approved.approvedBy?.name ?? null,
            ...figures(approved),
          }
        : null,
      draft: draft ? { id: draft.id, version: draft.version } : null,
    }
  })

  // Every version, oldest first, with what its cost per piece moved by from the one before for the same colours.
  const versions = shown.map((b, i) => {
    const f = figures(b)
    const cols = bomColoursOf(b)
    const before = [...shown.slice(0, i)].reverse().find((p) => (cols.length ? bomColoursOf(p).some((c) => cols.includes(c)) : bomColourless(p)))
    const prev = before ? figures(before) : null
    return {
      id: b.id,
      version: b.version,
      colours: cols,
      status: b.status,
      createdAt: b.createdAt,
      approvedAt: b.approvedAt,
      approvedBy: b.approvedBy?.name ?? null,
      copiedFrom: b.copiedFrom?.version ?? null,
      ...f,
      previousVersion: before?.version ?? null,
      costChange: prev ? round2(f.cost - prev.cost) : null,
    }
  })

  return {
    style: {
      id: style.id,
      code: style.code,
      name: style.name,
      garment: style.category,
      brand: style.brand?.name ?? null,
      sizeRun: style.sizeGroup?.name ?? null,
      colours: style.colors,
    },
    colours,
    versions,
  }
}

/**
 * Step 2: the style's manufacturing orders — who each is for, its colours,
 * pieces planned and made, and its estimated cost (pieces planned × the cost
 * per piece of the BOM version each line is made to) — and the same summed
 * by customer. Made is what came into finished goods against the MO, less
 * cancelled receipts. Read as it is; nothing stored.
 */
async function styleOrders(
  styleId: string,
  styleCode: string,
  colour: string | null,
  opts: { keep?: (o: { customerId: string | null; customer: string; date: Date; moNumber: string; soNumber: string | null }) => boolean; materials?: boolean } = {},
) {
  const ck = (c: string | null | undefined) => (c ?? '').trim().toLowerCase()
  const lines = await prisma.mOLine.findMany({
    where: { styleId },
    select: {
      color: true,
      totalQty: true,
      bom: { select: { version: true, costPerPiece: true, totalCost: true, labourCost: true, overheadCost: true } },
      mo: {
        select: {
          id: true,
          moNumber: true,
          status: true,
          createdAt: true,
          purpose: true,
          isJobWork: true,
          customer: { select: { id: true, name: true } },
          so: { select: { soNumber: true, customer: { select: { id: true, name: true } } } },
        },
      },
    },
  })
  const kept = colour ? lines.filter((l) => ck(l.color) === ck(colour)) : lines
  const moIds = [...new Set(kept.map((l) => l.mo.id))]
  // Step 3: what each MO actually cost so far (lib/moCost, as the WIP report
  // counts it), and its pieces in all, to share an MO making other styles too.
  const [issued, billed, allLines] = await Promise.all([
    materialIssuedByMo(prisma as never, moIds),
    jobWorkBilledByMo(prisma as never, moIds),
    moIds.length ? prisma.mOLine.groupBy({ by: ['moId'], where: { moId: { in: moIds } }, _sum: { totalQty: true } }) : Promise.resolve([]),
  ])
  const receipts = moIds.length
    ? await prisma.finishedGoodsReceiptLine.findMany({
        where: { item: { styleId }, receipt: { moId: { in: moIds }, cancelledAt: null } },
        select: { qty: true, grade: true, item: { select: { color: true } }, receipt: { select: { moId: true } } },
      })
    : []

  type Row = {
    id: string
    moNumber: string
    status: string
    date: Date
    soNumber: string | null
    customerId: string | null
    customer: string
    jobWork: boolean
    colours: string[]
    versions: string[]
    planned: number
    made: number
    madeB: number
    estimate: number
    costed: boolean
    /** The BOM's labour and overhead for the pieces planned: no actual labour is recorded yet. */
    labourOverhead: number
    /** This style's share of the MO's pieces (1 when the MO makes only it). */
    share: number
    actualMaterial: number
    jobWorkBilled: number
    actual: number
  }
  const byMo = new Map<string, Row>()
  for (const l of kept) {
    const mo = l.mo
    const who = mo.so?.customer ?? mo.customer ?? null
    const row =
      byMo.get(mo.id) ??
      ({
        id: mo.id,
        moNumber: mo.moNumber,
        status: mo.status,
        date: mo.createdAt,
        soNumber: mo.so?.soNumber ?? null,
        customerId: who?.id ?? null,
        customer: who?.name ?? (mo.purpose === 'SAMPLE' ? 'Samples' : 'Stock'),
        jobWork: mo.isJobWork,
        colours: [],
        versions: [],
        planned: 0,
        made: 0,
        madeB: 0,
        estimate: 0,
        costed: true,
        labourOverhead: 0,
        share: 1,
        actualMaterial: 0,
        jobWorkBilled: 0,
        actual: 0,
      } satisfies Row)
    if (l.color && !row.colours.includes(l.color)) row.colours.push(l.color)
    if (l.bom && !row.versions.includes(l.bom.version)) row.versions.push(l.bom.version)
    const qty = Number(l.totalQty)
    row.planned += qty
    if (l.bom?.costPerPiece != null) row.estimate += qty * Number(l.bom.costPerPiece)
    else row.costed = false
    if (l.bom) row.labourOverhead += qty * (Number(l.bom.labourCost ?? 0) + Number(l.bom.overheadCost ?? 0))
    byMo.set(mo.id, row)
  }
  for (const r of receipts) {
    const row = r.receipt.moId ? byMo.get(r.receipt.moId) : undefined
    if (!row || (colour && ck(r.item.color) !== ck(colour))) continue
    if (r.grade === 'B') row.madeB += Number(r.qty)
    else row.made += Number(r.qty)
  }
  for (const row of byMo.values()) {
    const all = Number(allLines.find((a) => a.moId === row.id)?._sum.totalQty ?? 0)
    row.share = all > 0 ? Math.min(1, row.planned / all) : 1
    row.actualMaterial = round2(Number(issued.find((x) => x.moId === row.id)?.value ?? 0) * row.share)
    row.jobWorkBilled = round2(Number(billed.find((x) => x.moId === row.id)?.value ?? 0) * row.share)
    row.labourOverhead = round2(row.labourOverhead)
    row.actual = round2(row.actualMaterial + row.jobWorkBilled + row.labourOverhead)
  }
  const orders = [...byMo.values()]
    .map((r) => ({ ...r, estimate: round2(r.estimate) }))
    .filter((r) => !opts.keep || opts.keep(r))
    .sort((a, b) => b.date.getTime() - a.date.getTime())

  // The same, summed by customer (stock and samples as their own rows).
  const byCustomer = new Map<string, { key: string; customer: string; orders: number; planned: number; made: number; estimate: number }>()
  for (const o of orders) {
    const key = o.customerId ?? o.customer
    const c = byCustomer.get(key) ?? { key, customer: o.customer, orders: 0, planned: 0, made: 0, estimate: 0 }
    c.orders += 1
    c.planned += o.planned
    c.made += o.made + o.madeB
    c.estimate = round2(c.estimate + o.estimate)
    byCustomer.set(key, c)
  }
  return {
    orders,
    customers: [...byCustomer.values()].sort((a, b) => b.planned - a.planned),
    materials: opts.materials === false ? [] : await styleMaterials(styleCode, orders),
  }
}

/** What the Style Costing report asks for: one style or every style made, and the MO filters. */
export interface CostingFilter {
  styleId?: string
  colour?: string
  /** A customer's id; their MOs only. */
  customerId?: string
  /** The day an MO was made between, yyyy-mm-dd, as the day reads in India. */
  from?: string
  to?: string
  /** Part of an MO or SO number. */
  mo?: string
  /** Material use too: each MO's material plan is read, so only when the tab shows it. */
  materials?: boolean
}

/** The day a moment falls on in India (IST, no daylight saving), yyyy-mm-dd. */
const istDay = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10)

/**
 * The Style Costing report (Reports → Production): the same figures as the
 * screen, for one style or for every style with an MO, filtered as the
 * screen filters its MOs. A style none of whose MOs pass is left out.
 */
export async function costingAcrossStyles(f: CostingFilter) {
  const colour = f.colour?.trim() || null
  const ids = f.styleId
    ? [f.styleId]
    : (
        await prisma.mOLine.findMany({
          where: colour ? { color: { equals: colour, mode: 'insensitive' } } : {},
          select: { styleId: true },
          distinct: ['styleId'],
        })
      ).map((l) => l.styleId)
  const styles = await prisma.style.findMany({
    where: { id: { in: ids } },
    select: { id: true, code: true, name: true, brand: { select: { name: true } } },
    orderBy: { code: 'asc' },
  })
  const words = f.mo?.trim().toLowerCase() || ''
  const keep = (o: { customerId: string | null; date: Date; moNumber: string; soNumber: string | null }) =>
    (!f.customerId || o.customerId === f.customerId) &&
    (!f.from || istDay(o.date) >= f.from) &&
    (!f.to || istDay(o.date) <= f.to) &&
    (!words || o.moNumber.toLowerCase().includes(words) || (o.soNumber ?? '').toLowerCase().includes(words))
  const out = []
  for (const st of styles) {
    const r = await styleOrders(st.id, st.code, colour, { keep, materials: f.materials })
    if (r.orders.length) out.push({ style: { id: st.id, code: st.code, name: st.name, brand: st.brand?.name ?? null }, ...r })
  }
  return out
}

/**
 * Step 4: each MO's material, item by item. Planned is the MO's material plan
 * — the one its requisitions are raised from: the BOM by size, after any size
 * jumps — and issued is what the store handed over less what came back from
 * the floor, with its value at stock cost (lib/moCost, as Estimated vs actual
 * counts it). An MO that makes other styles or colours too is shared by
 * pieces planned, as its cost is.
 */
async function styleMaterials(styleCode: string, mos: Array<{ id: string; share: number }>) {
  const ids = mos.map((m) => m.id)
  if (!ids.length) return []
  const issued = await materialIssuedByMoItem(prisma as never, ids)
  // A few orders at a time: each plan reads the BOMs, requisitions and stock.
  const plans: Array<Awaited<ReturnType<typeof materialPlan>>> = []
  for (let i = 0; i < ids.length; i += 5) plans.push(...(await Promise.all(ids.slice(i, i + 5).map((id) => materialPlan(prisma, id)))))

  type Item = { id: string; code: string; name: string; designNo: string | null; color: string | null; uom: string | null; places: number; category: string }
  type Mat = { moId: string; item: Item; ownership: string; planned: number; extra: number; issued: number; value: number; mine: boolean }
  const out = new Map<string, Mat>()
  for (const [i, plan] of plans.entries()) {
    for (const r of plan.rows) {
      const k = `${ids[i]}|${r.item.id}|${r.ownership}`
      const m = out.get(k) ?? { moId: ids[i], item: r.item, ownership: r.ownership, planned: 0, extra: 0, issued: 0, value: 0, mine: false }
      m.planned += r.required
      m.extra += r.extra
      // This style's material, or extra approved for the MO; a material only another style on it uses is left out.
      if (r.styles.includes(styleCode) || r.extraOnly) m.mine = true
      out.set(k, m)
    }
  }
  // What was issued that the plan never called for: its item as it is now.
  const unplanned = issued.filter((x) => !out.has(`${x.moId}|${x.itemId}|${x.ownership}`))
  const items = unplanned.length
    ? await prisma.item.findMany({
        where: { id: { in: [...new Set(unplanned.map((x) => x.itemId))] } },
        select: { id: true, code: true, name: true, ...ITEM_SHADE, decimalPlaces: true, uom: { select: { symbol: true, decimalPlaces: true } }, category: { select: { name: true, parent: { select: { name: true } } } } },
      })
    : []
  for (const x of issued) {
    const k = `${x.moId}|${x.itemId}|${x.ownership}`
    let m = out.get(k)
    if (!m) {
      const it = items.find((i) => i.id === x.itemId)
      if (!it) continue
      m = {
        moId: x.moId,
        item: {
          id: it.id,
          code: it.code,
          name: it.name,
          designNo: it.designNo,
          color: it.color,
          uom: it.uom?.symbol ?? null,
          places: qtyPlaces(it),
          category: [it.category?.parent?.name, it.category?.name].filter(Boolean).join(' › '),
        },
        ownership: x.ownership,
        planned: 0,
        extra: 0,
        issued: 0,
        value: 0,
        mine: true,
      }
      out.set(k, m)
    }
    m.issued += Number(x.qty)
    m.value += Number(x.value)
  }

  const shareOf = new Map(mos.map((m) => [m.id, m.share]))
  return [...out.values()]
    .filter((m) => m.mine && (m.planned > 0 || m.extra > 0 || Math.abs(m.issued) > 0.0005))
    .map((m) => {
      const share = shareOf.get(m.moId) ?? 1
      return {
        moId: m.moId,
        item: m.item,
        ownership: m.ownership,
        planned: round3(m.planned * share),
        extra: round3(m.extra * share),
        issued: round3(m.issued * share),
        value: round2(m.value * share),
      }
    })
}
