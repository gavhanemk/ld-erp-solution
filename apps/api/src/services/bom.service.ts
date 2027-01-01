import type { Prisma, PrismaClient } from '@prisma/client'
import { AppError } from '../middleware/errorHandler'
import { ITEM_SHADE } from '../lib/fabric'
import { bomByColour, bomForAnyColour, linesForColour } from '../lib/bomColours'

/**
 * A BOM's arithmetic and its version guard, shared by Masters → BOMs and by a
 * sample's handover, which makes draft BOMs from the approved round inside its
 * own transaction. Moved here unchanged from master.routes (Phase 8); each
 * caller passes the database it is working in.
 */
type Db = PrismaClient | Prisma.TransactionClient

/**
 * The next free version for a style's colour: one up from the highest whole
 * version it has (1.0, 2.0 …), 1.0 when it has none.
 */
export async function nextBomVersion(db: Db, styleId: string, color: string | null) {
  const rows = await db.bOM.findMany({ where: { styleId, ...(color ? bomForAnyColour([color]) : { color: null }) }, select: { version: true } })
  return nextVersionAfter(rows.map((r) => r.version))
}
export function nextVersionAfter(versions: string[]) {
  const numbers = versions.map((v) => Number.parseFloat(v)).filter((v) => Number.isFinite(v))
  return numbers.length ? `${Math.floor(Math.max(...numbers)) + 1}.0` : '1.0'
}

/**
 * Money is rounded at every step rather than only at the end, so that a clerk
 * checking the screen against a calculator gets the same answer. Quantities
 * keep four places — cloth per garment is measured that finely.
 */
export const round = (value: number, places: number) => Number(value.toFixed(places))

export type IncomingBomLineSize = { sizeId: string; qtyPerUnit: number | string }

export type IncomingBomLine = {
  componentItemId: string
  component?: string | null
  departmentId?: string | null
  qtyPerUnit: number | string
  wastagePercent?: number
  unitCost?: number | string | null
  notes?: string | null
  sortOrder?: number
  sizes?: IncomingBomLineSize[]
  /** The BOM colours it is for; empty = every colour (shaped by lineColoursFor before pricing). */
  colors?: string[]
  /** The material on the form it belongs to (the colour lines of one material share it); none = on its own. */
  materialGroup?: string | null
  /** A colour's line on another colour's item, on purpose (a contrast). */
  contrast?: boolean
  /** The stage that uses it; none = the department's only, else last, stage (bomStageFor). */
  stageOperationId?: string | null
  /** Must be issued before work is recorded at its stage; off for what the contractor brings himself. */
  mustIssue?: boolean
}

/**
 * Wastage inflates the quantity actually consumed: cutting 1.65 m of fabric per
 * shirt at 5% wastage really draws 1.7325 m.
 *
 * No rate is filled by itself (30 Dec 2026, the owner): the rate is the one
 * typed on the line — or put there with "Use from Item" on the BOM form — and a
 * blank stays blank (null), never the item's standard rate. A line with no
 * rate (blank or 0, as the approval counts it) costs nothing and raises a
 * warning: a total that quietly leaves a component out looks exactly like a
 * total that is right, which is the worse of the two failures.
 *
 * Sizes are a sparse override: a size with no row of its own consumes what the
 * line consumes. That fallback is what keeps a BOM with no size run behaving
 * exactly as it did before sizes existed.
 */
export async function priceBomLines(db: Db, lines: IncomingBomLine[]) {
  const itemIds = [...new Set(lines.map((l) => l.componentItemId))]
  const items = await db.item.findMany({
    where: { id: { in: itemIds } },
    // Design and colour, so a warning names which of several same-name fabrics.
    select: { id: true, code: true, name: true, ...ITEM_SHADE },
  })

  const missing = itemIds.filter((id) => !items.some((i) => i.id === id))
  if (missing.length > 0) {
    throw new AppError(`Unknown component item(s): ${missing.join(', ')}`, 400, 'INVALID_ITEM')
  }

  const byId = new Map(items.map((i) => [i.id, i]))
  const warnings: Array<{
    itemId: string
    code: string
    name: string
    designNo: string | null
    color: string | null
    styleId: string | null
  }> = []

  const priced = lines.map((line, index) => {
    const item = byId.get(line.componentItemId)!
    const qty = Number(line.qtyPerUnit)
    const wastage = Number(line.wastagePercent ?? 0)
    const factor = 1 + wastage / 100

    const typed =
      line.unitCost !== null && line.unitCost !== undefined && line.unitCost !== ''
        ? Number(line.unitCost)
        : null

    if (typed === null || typed === 0) {
      warnings.push({ itemId: item.id, code: item.code, name: item.name, designNo: item.designNo, color: item.color, styleId: item.styleId })
    }

    // Stored as typed: null when blank, so the form shows an empty box and the approval asks for a rate.
    const unitCost = typed === null ? null : round(typed, 4)
    const rate = unitCost ?? 0
    const effectiveQty = round(qty * factor, 4)

    // The line's wastage, not a per-size one: size changes how much cloth a
    // garment takes, it does not change how badly the cutter wastes it.
    const sizes = (line.sizes ?? []).map((s) => {
      const sizeQty = Number(s.qtyPerUnit)
      const sizeEffective = round(sizeQty * factor, 4)
      return {
        sizeId: s.sizeId,
        qtyPerUnit: sizeQty,
        effectiveQty: sizeEffective,
        totalCost: round(sizeEffective * rate, 2),
      }
    })

    return {
      componentItemId: line.componentItemId,
      component: line.component ?? null,
      departmentId: line.departmentId || null,
      qtyPerUnit: qty,
      wastagePercent: wastage,
      effectiveQty,
      unitCost,
      // Worked out from the rounded quantity and the rounded rate, so that
      // Effective x Rate really does come to Cost on the screen.
      totalCost: round(effectiveQty * rate, 2),
      notes: line.notes ?? null,
      sortOrder: line.sortOrder ?? index,
      colors: line.colors ?? [],
      materialGroup: line.materialGroup?.trim() || null,
      contrast: line.contrast ?? false,
      stageOperationId: line.stageOperationId || null,
      mustIssue: line.mustIssue ?? true,
      sizes,
    }
  })

  const totalCost = round(
    priced.reduce((sum, l) => sum + l.totalCost, 0),
    2,
  )

  return { priced, totalCost, warnings }
}

export type IncomingCostLine = {
  kind: 'LABOUR' | 'JOB_WORK' | 'OVERHEAD'
  name: string
  departmentId?: string | null
  basis: 'PER_PIECE' | 'PERCENT'
  value: number
  /** Job work only (30 Dec 2026): the process sent out, the job worker, and whether it is the complete outsource. */
  operationId?: string | null
  supplierId?: string | null
  completeOutsource?: boolean
}

/**
 * The cost of one garment, built up the way a costing sheet is: material, then
 * labour, then job work (outside processes at their rate per piece, owner 14
 * Dec 2026), then overhead — which may be a percentage of the three before it,
 * as "factory overhead 10%" usually is. Rounded to the paisa at every step, so
 * the build-up on screen adds up on a calculator.
 */
export function costBom(material: number, rows: IncomingCostLine[]) {
  const perPiece = (kind: 'LABOUR' | 'JOB_WORK') => {
    const priced = rows.filter((r) => r.kind === kind).map((r) => ({ ...r, basis: 'PER_PIECE' as const, amount: round(r.value, 2) }))
    return { priced, total: round(priced.reduce((sum, r) => sum + r.amount, 0), 2) }
  }
  const { priced: labourRows, total: labourCost } = perPiece('LABOUR')
  const { priced: jobWorkRows, total: jobWorkCost } = perPiece('JOB_WORK')

  // Overhead as a percentage is of material, labour and job work: everything it takes to make the piece.
  const base = round(material + labourCost + jobWorkCost, 2)
  const overheadRows = rows
    .filter((r) => r.kind === 'OVERHEAD')
    .map((r) => ({
      ...r,
      amount: r.basis === 'PERCENT' ? round((base * r.value) / 100, 2) : round(r.value, 2),
    }))
  const overheadCost = round(
    overheadRows.reduce((sum, r) => sum + r.amount, 0),
    2,
  )

  // Kept in the order they were typed, labour first, then job work, so the
  // list reads the same way the form does.
  const priced = [...labourRows, ...jobWorkRows, ...overheadRows].map((r, index) => {
    // The process and job worker belong to job work only; a labour or overhead row never carries them.
    const jobWork = r.kind === 'JOB_WORK'
    const complete = jobWork && r.completeOutsource === true
    return {
      kind: r.kind,
      name: r.name,
      // A complete outsource is every process, so no one department.
      departmentId: complete ? null : r.departmentId || null,
      basis: r.basis,
      value: round(r.value, 2),
      amount: r.amount,
      sortOrder: index,
      operationId: jobWork && !complete ? r.operationId || null : null,
      supplierId: jobWork ? r.supplierId || null : null,
      completeOutsource: complete,
    }
  })

  return {
    rows: priced,
    labourCost,
    jobWorkCost,
    overheadCost,
    costPerPiece: round(material + labourCost + jobWorkCost + overheadCost, 2),
  }
}


export type PricedLine = Awaited<ReturnType<typeof priceBomLines>>['priced'][number]

/**
 * A BOM's material for one piece, colour by colour (21 Dec 2026): each
 * colour's common lines plus its own. A BOM whose lines are all common has
 * one figure — every line added up, as it always had — and no colour rows.
 * A colour-wise BOM keeps its first colour's figure on its header, so a
 * screen that reads one figure still shows a real one.
 */
export function materialByColour(lines: Array<{ totalCost: number; colors?: string[] | null }>, colours: string[]) {
  const every = round(lines.reduce((sum, l) => sum + l.totalCost, 0), 2)
  if (!bomByColour(lines) || !colours.length) return { header: every, byColour: [] as Array<{ colour: string; material: number }> }
  const byColour = colours.map((colour) => ({ colour, material: round(linesForColour(lines, colour).reduce((sum, l) => sum + l.totalCost, 0), 2) }))
  return { header: byColour[0].material, byColour }
}

/**
 * Each colour's cost rows for a colour-wise BOM: its material and its cost per
 * piece with the BOM's labour, job work and overhead (a percentage overhead is
 * of that colour's own material). A colour priced on its own keeps its margin,
 * and its price follows the new cost the way the BOM's own price does.
 */
export function colourCostRows(
  byColour: Array<{ colour: string; material: number }>,
  costRows: IncomingCostLine[],
  kept: Array<{ colour: string; marginPercent: unknown; sellingPrice: unknown; pricedById?: string | null; pricedAt?: Date | null }> = [],
) {
  return byColour.map(({ colour, material }) => {
    const costPerPiece = costBom(material, costRows).costPerPiece
    const was = kept.find((k) => k.colour.trim().toLowerCase() === colour.trim().toLowerCase())
    const margin = was?.marginPercent != null ? Number(was.marginPercent) : null
    return {
      colour,
      materialCost: material,
      costPerPiece,
      marginPercent: margin,
      sellingPrice: margin != null && costPerPiece > 0 ? priceFromMargin(costPerPiece, margin) : was?.sellingPrice != null ? Number(was.sellingPrice) : null,
      pricedById: was?.pricedById ?? null,
      pricedAt: was?.pricedAt ?? null,
    }
  })
}

/**
 * Margin is a share of the selling price: at 20%, a ₹473.53 shirt sells for
 * 473.53 ÷ 0.80. Rounded to the paisa first, so a price that divides exactly is
 * not pushed up a rupee by floating-point dust, then up to the next rupee.
 * (Moved here from master.routes, 21 Dec 2026, so a colour's price follows the same rule.)
 */
export const priceFromMargin = (cost: number, marginPercent: number) => Math.ceil(round(cost / (1 - marginPercent / 100), 2))


/** Nests the size rows under their line so both are written in one statement. */
export function toLineCreate(line: PricedLine) {
  const { sizes, ...rest } = line
  return { ...rest, ...(sizes.length > 0 ? { sizes: { create: sizes } } : {}) }
}


/** "LD-SH-2601 in Dusty Blue", or just the code for a BOM with no colour. */
export const bomName = (styleCode: string, color: string | null | undefined) =>
  color ? `${styleCode} in ${color}` : styleCode

/** A BOM by its style and every colour it is for: "LDCM-SHT-2601 in WHITE, YELLOW, BLUE" (22 Dec 2026). */
export const bomColoursName = (styleCode: string, bom: { color?: string | null; colors?: string[] | null }) => {
  const colours = [...new Set([bom.color ?? '', ...(bom.colors ?? [])].map((c) => c.trim()).filter(Boolean))]
  return colours.length ? `${styleCode} in ${colours.join(', ')}` : styleCode
}

/**
 * `typed` is false when no version was sent and 1.0 was assumed. The BOM form
 * no longer asks for a version, so "give this one a different version" would be
 * advice with nowhere to act on it — and a second BOM for one colour is meant
 * to start as a copy anyway.
 */
export const versionClash = (
  styleCode: string,
  color: string | null | undefined,
  version: string,
  typed = true,
) =>
  new AppError(
    typed
      ? `${bomName(styleCode, color)} already has a BOM at version ${version}. Give this one a different version, or copy the existing one.`
      : `${bomName(styleCode, color)} already has a BOM. To start a new version, copy that one from the BOM list.`,
    409,
    'BOM_VERSION_EXISTS',
  )

/**
 * Prisma's own message for a repeated version is "styleId,color,version already
 * exists", which is the database talking to itself. This says what to do.
 */
export function rethrowVersionClash(
  err: unknown,
  styleCode: string,
  color: string | null | undefined,
  version: string,
  typed = true,
): never {
  const code = (err as { code?: string }).code
  const target = (err as { meta?: { target?: unknown } }).meta?.target
  const hitVersion = Array.isArray(target)
    ? target.includes('version')
    : String(target ?? '').includes('version')

  if (code === 'P2002' && hitVersion) throw versionClash(styleCode, color, version, typed)
  throw err
}

/**
 * The unique constraint catches a repeated colour and version, but Postgres
 * counts two blank colours as different, so two colourless BOMs at one version
 * would both save. Checking first closes that gap, and gives the plain message
 * every time rather than only when the database happens to be the one to catch it.
 */
export async function assertVersionFree(
  db: Db,
  styleId: string,
  /** Its colour, or every colour of a BOM that covers several (8 Dec 2026). */
  colour: string | string[] | null | undefined,
  version: string,
  styleCode: string,
  excludeId?: string,
  typed = true,
): Promise<void> {
  const colours = (Array.isArray(colour) ? colour : [colour]).filter((c): c is string => Boolean(c?.trim()))
  const color = colours[0] ?? null
  const clash = await db.bOM.findFirst({
    where: {
      styleId,
      ...(colours.length ? bomForAnyColour(colours) : { color: null }),
      version,
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: { id: true },
  })
  if (clash) throw versionClash(styleCode, color, version, typed)
}

