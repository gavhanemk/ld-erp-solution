import type { Prisma, PrismaClient } from '@prisma/client'
import { bomColoursOf, bomFiguresFor, COLOUR_FIGURES } from './bomColours'
import { isFabricCategory } from './fabric'
import { AppError } from '../middleware/errorHandler'
import { trackedRoutings } from '../services/styleTrack.service'

type Db = PrismaClient | Prisma.TransactionClient

/** Lowest and highest, the same when every colour or size agrees. */
export interface Range {
  min: number
  max: number
}

/**
 * What the Styles list shows of a style beyond its own fields (23 Dec 2026, the owner: the table should show what
 * matters): the sizes of its run, the BOM it is made to and how many of its colours that BOM is for, the routing it
 * follows, its MRP, and — only for those who may see costs — its cost and price for one piece, a range when its
 * colours differ.
 */
export interface StyleSummary {
  sizes: { first: string; last: string; count: number } | null
  bom: {
    id: string
    version: string
    status: string
    /** The style's other BOMs still in use (older ones made a colour each). */
    others: number
    /** Of the style's colours, how many a BOM in use is for. */
    coloursOn: number
    colours: number
    /** Left out for someone who may not see costs; null when not costed or priced yet. */
    cost?: Range | null
    price?: Range | null
  } | null
  routing: { code: string; applies: 'STYLE' | 'ASSIGNED' | 'CATEGORY' | 'ANY' } | null
  mrp: Range | null
}

const key = (s: string | null | undefined) => (s ?? '').trim().toLowerCase()

function rangeOf(values: Array<number | null | undefined>): Range | null {
  const nums = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  return nums.length ? { min: Math.min(...nums), max: Math.max(...nums) } : null
}

/** Each style row with its `summary`, read for the whole page at once. */
export async function withStyleSummary(db: Db, rows: Array<Record<string, unknown>>, seesCosts: boolean) {
  if (!rows.length) return rows
  const ids = rows.map((r) => r.id as string)
  const groupIds = [...new Set(rows.map((r) => r.sizeGroupId as string | null).filter((v): v is string => !!v))]
  const [sizes, boms, barcodes, routings] = await Promise.all([
    groupIds.length
      ? db.size.findMany({ where: { sizeGroupId: { in: groupIds } }, select: { sizeGroupId: true, code: true, label: true }, orderBy: { sequence: 'asc' } })
      : Promise.resolve([]),
    db.bOM.findMany({
      where: { styleId: { in: ids }, isActive: true, status: { not: 'OBSOLETE' } },
      select: {
        id: true,
        styleId: true,
        version: true,
        status: true,
        color: true,
        colors: true,
        totalCost: true,
        costPerPiece: true,
        sellingPrice: true,
        marginPercent: true,
        colourCosts: COLOUR_FIGURES,
        approvedAt: true,
        updatedAt: true,
      },
      orderBy: { updatedAt: 'desc' },
    }),
    db.retailBarcode.findMany({ where: { item: { styleId: { in: ids } }, mrp: { not: null } }, select: { mrp: true, item: { select: { styleId: true } } } }),
    trackedRoutings(db, rows.map((r) => ({ id: r.id as string, category: (r.category as string | null) ?? null }))),
  ])

  return rows.map((r) => {
    const id = r.id as string
    const run = sizes.filter((s) => s.sizeGroupId === r.sizeGroupId)
    const nameOf = (s: { code: string; label: string }) => s.label?.trim() || s.code
    const colours = ((r.colors as string[] | undefined) ?? []).filter((c) => key(c))

    // The approved BOMs when the style has any, else its drafts: the newest one is named, its figures and the others' are the range.
    const inUse = boms.filter((b) => b.styleId === id)
    const approved = inUse.filter((b) => b.status === 'APPROVED')
    const pool = approved.length ? approved : inUse
    const shown = [...pool].sort((a, b) => +(b.approvedAt ?? b.updatedAt) - +(a.approvedAt ?? a.updatedAt))[0]
    const coloursOn = inUse.some((b) => !bomColoursOf(b).length)
      ? colours.length
      : colours.filter((c) => inUse.some((b) => bomColoursOf(b).some((x) => key(x) === key(c)))).length
    const figures = pool.flatMap((b) => {
      const its = bomColoursOf(b)
      return (its.length ? its : [null]).map((c) => bomFiguresFor(b, c))
    })

    const ownMrps = barcodes.filter((b) => b.item.styleId === id).map((b) => Number(b.mrp))
    const styleMrp = r.mrp == null ? null : Number(r.mrp)

    const summary: StyleSummary = {
      sizes: run.length ? { first: nameOf(run[0]), last: nameOf(run[run.length - 1]), count: run.length } : null,
      bom: shown
        ? {
            id: shown.id,
            version: shown.version,
            status: shown.status,
            others: inUse.length - 1,
            coloursOn,
            colours: colours.length,
            ...(seesCosts ? { cost: rangeOf(figures.map((f) => f.cost)), price: rangeOf(figures.map((f) => f.price)) } : {}),
          }
        : null,
      routing: (() => {
        const t = routings.get(id)
        return t ? { code: t.routing.code, applies: t.applies } : null
      })(),
      mrp: rangeOf([styleMrp, ...ownMrps]),
    }
    return { ...r, summary }
  })
}

/** One material of a colour on the BOM: "FAB-005/WH · 1.45 m". */
export interface ColourMaterial {
  code: string
  name: string
  qty: number
  unit: string | null
}

/** A row of the colour table under a style on the Styles list. */
export interface StyleColourRow {
  colour: string
  /** The BOM in use that is for this colour, approved ones first, and the colours it was made for (none: every colour). */
  bom: { id: string; version: string; status: string; for: string[] } | null
  /** Its fabric: the colour's own fabric lines, else the fabric every colour shares (`common`). */
  fabric: ColourMaterial[]
  fabricCommon: boolean
  /** The colour's own lines that are not fabric: thread, buttons in its shade. */
  others: ColourMaterial[]
  /** Left out for someone who may not see costs; null when not costed or priced yet. */
  cost?: number | null
  price?: number | null
  /** Its finished item; null when none is made for the colour yet. */
  item: { id: string; code: string } | null
  /** Sizes it is made in (one SKU each), and how many of them have a barcode. */
  skus: number
  barcodes: number
}

/**
 * Every colour of a style with what its BOM gives it (23 Dec 2026, the owner: a style can have more than fifty
 * colours, so they open in a table of their own under it). One BOM is made for the style, its common materials for
 * every colour and fabric and thread added colour by colour; so a colour shows its own materials, its cost and price
 * from that BOM, its finished item, its sizes and how many carry a barcode.
 */
export async function styleColourRows(db: Db, styleId: string, seesCosts: boolean) {
  const style = await db.style.findUnique({
    where: { id: styleId },
    select: { id: true, code: true, colors: true, sizeGroup: { select: { _count: { select: { sizes: true } } } } },
  })
  if (!style) throw new AppError('That style does not exist', 404, 'NOT_FOUND')
  const [boms, items] = await Promise.all([
    db.bOM.findMany({
      where: { styleId, isActive: true, status: { not: 'OBSOLETE' } },
      select: {
        id: true,
        version: true,
        status: true,
        color: true,
        colors: true,
        totalCost: true,
        costPerPiece: true,
        sellingPrice: true,
        marginPercent: true,
        colourCosts: COLOUR_FIGURES,
        approvedAt: true,
        updatedAt: true,
        lines: {
          select: {
            colors: true,
            qtyPerUnit: true,
            componentItem: {
              select: { code: true, name: true, uom: { select: { symbol: true } }, category: { select: { name: true, parent: { select: { name: true } } } } },
            },
          },
          orderBy: { sortOrder: 'asc' },
        },
      },
    }),
    // A colour's finished item, as the barcode window finds it: the style's item in that colour with no variants under it.
    db.item.findMany({
      where: { styleId, type: 'FINISHED_GOOD', isActive: true, variants: { none: {} } },
      select: { id: true, code: true, color: true, _count: { select: { barcodes: true } } },
      orderBy: { code: 'asc' },
    }),
  ])
  // Approved first, then the newest: the BOM a colour is made to when more than one is for it.
  const ranked = [...boms].sort(
    (a, b) => Number(b.status === 'APPROVED') - Number(a.status === 'APPROVED') || +(b.approvedAt ?? b.updatedAt) - +(a.approvedAt ?? a.updatedAt),
  )
  const sizes = style.sizeGroup?._count.sizes ?? 0
  const material = (l: (typeof boms)[number]['lines'][number]): ColourMaterial => ({
    code: l.componentItem.code,
    name: l.componentItem.name,
    qty: Number(l.qtyPerUnit),
    unit: l.componentItem.uom?.symbol ?? null,
  })

  const colours = style.colors.filter((c) => key(c))
  const rows: StyleColourRow[] = colours.map((colour) => {
    // One made for the colour before one made before colours were recorded (for every colour).
    const bom =
      ranked.find((b) => bomColoursOf(b).some((x) => key(x) === key(colour))) ?? ranked.find((b) => !bomColoursOf(b).length)
    const own = bom ? bom.lines.filter((l) => l.colors.some((c) => key(c) === key(colour))) : []
    const common = bom ? bom.lines.filter((l) => !l.colors.some((c) => key(c))) : []
    const isFabric = (l: (typeof own)[number]) => isFabricCategory(l.componentItem.category)
    const ownFabric = own.filter(isFabric)
    const item = items.find((i) => key(i.color) === key(colour)) ?? null
    const figures = bom ? bomFiguresFor(bom, bomColoursOf(bom).length ? colour : null) : null
    return {
      colour,
      bom: bom ? { id: bom.id, version: bom.version, status: bom.status, for: bomColoursOf(bom) } : null,
      fabric: (ownFabric.length ? ownFabric : common.filter(isFabric)).map(material),
      fabricCommon: !ownFabric.length,
      others: own.filter((l) => !isFabric(l)).map(material),
      ...(seesCosts ? { cost: figures?.cost ?? null, price: figures?.price ?? null } : {}),
      item: item ? { id: item.id, code: item.code } : null,
      skus: item ? Math.max(sizes, 1) : 0,
      barcodes: item ? item._count.barcodes : 0,
    }
  })
  return { style: { id: style.id, code: style.code }, sizes, seesCosts, rows }
}
