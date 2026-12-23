import type { Prisma, PrismaClient } from '@prisma/client'
import { bomColoursOf, bomFiguresFor, COLOUR_FIGURES } from './bomColours'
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
