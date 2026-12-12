import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { bomColourless, bomColoursOf, bomCovers } from '../lib/bomColours'

/**
 * Production → Style Costing (12 Dec 2026, the owner): one style's costing in
 * one place. Read from the BOMs as they are — nothing is copied or worked out
 * twice. Step 1: the approved costing of each colour, and every version's.
 */

const num = (v: unknown) => (v == null ? null : Number(v))
const round2 = (n: number) => Math.round(n * 100) / 100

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

/** One style's costing: each colour's approved BOM, and every version's figures. */
export async function styleCosting(styleId: string, colour?: string | null) {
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
