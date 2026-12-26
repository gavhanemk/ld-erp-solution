import type { Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { AppError } from '../../middleware/errorHandler'
import { linesForColour } from '../../lib/bomColours'
import { returnShares } from '../brandStock.service'

/*
 * Trims with the contractor (Step 3 of the after-cutting work, 24 Dec 2026; the owner's decision 9): buttons,
 * thread and labels go with the bundles to the contractor, and are accounted for by card and contractor, not by
 * bundle: issued = used + returned + damaged + short + still with the contractor.
 *
 * No second stock record. Trims leave the store when the store issues the order's requisition to the department
 * (inventory: issueRequisition), so a card gives out of what was issued to the receiving department and not yet
 * returned nor given on another card. The quantity is suggested from the BOM for the pieces sent — the receiving
 * process's own materials, not fabric — and can be changed. Returned trims go back to the store through the
 * requisition's floor return (inventory: returnFromFloor), at the rate they went out at.
 *
 * To an outside unit (24 Dec 2026, the owner: "as per standard practices"; GST rule 45) they are the job worker's
 * inputs: listed on the same job-work challan as the bundles, each at the rate it left the store at, counted in the
 * challan's value (and so its e-way bill check), and in ITC-04 — sent, then returned unused or lost when settled.
 */

type Db = Prisma.TransactionClient | PrismaClient

const n = (v: unknown) => Number(v ?? 0)
const roundUp = (v: number, places: number) => {
  const f = 10 ** places
  return Math.ceil(v * f - 1e-9) / f
}
const isFabric = (cat: { name: string; parent: { name: string } | null } | null) => /fabric/i.test(cat?.name ?? '') || /fabric/i.test(cat?.parent?.name ?? '')

export interface TrimSuggestion {
  itemId: string
  code: string
  name: string
  unit: string | null
  places: number
  /** From the BOM for the pieces going. */
  suggested: number
  /** Issued to the department for this order, less returned and less what other cards gave out. */
  available: number
  /** The requisition line it is drawn from; null when nothing was issued for it. */
  mrLineId: string | null
  mrNumber: string | null
  /** Its value a unit on a challan: the rate it left the store at; null when nothing was issued. */
  rate: number | null
}

type RateLine = { id: string; mrId: string; itemId: string; ownership: string; ownerCustomerId: string | null; mr: { mo: { brandId: string | null } | null } }
const RATE_LINE_SELECT = { id: true, mrId: true, itemId: true, ownership: true, ownerCustomerId: true, mr: { select: { mo: { select: { brandId: true } } } } } as const

/** A requisition line's value a unit: the rate its issues went out at, share by share, for the quantity going (4 places). */
async function rateOf(db: Db, line: RateLine, qty: number) {
  if (!(qty > 0)) return null
  const parts = await returnShares(db as Prisma.TransactionClient, { mrId: line.mrId, itemId: line.itemId, ownership: line.ownership, ownerCustomerId: line.ownerCustomerId, qty, brandFirst: line.ownership === 'OWNED' ? (line.mr.mo?.brandId ?? null) : null })
  const q = parts.reduce((s, p) => s + p.qty, 0)
  return q > 0 ? Math.round((parts.reduce((s, p) => s + p.qty * p.rate, 0) / q) * 10_000) / 10_000 : null
}

/** What a requisition line has left to give on a card: issued, less returned, less what cards not cancelled gave and still hold. */
async function leftOnLines(db: Db, mrLineIds: string[], exceptTransferId?: string) {
  if (!mrLineIds.length) return new Map<string, number>()
  const [lines, given] = await Promise.all([
    db.materialRequisitionLine.findMany({ where: { id: { in: mrLineIds } }, select: { id: true, issuedQty: true, returnedQty: true } }),
    db.processTransferTrim.findMany({
      where: { mrLineId: { in: mrLineIds }, transfer: { status: { not: 'CANCELLED' } }, ...(exceptTransferId ? { transferId: { not: exceptTransferId } } : {}) },
      select: { mrLineId: true, issuedQty: true, returnedQty: true },
    }),
  ])
  // A card's trims come back through the same requisition's return: what it returned is in the line's returned already.
  const out = new Map(lines.map((l) => [l.id, n(l.issuedQty) - n(l.returnedQty)]))
  for (const g of given) out.set(g.mrLineId, (out.get(g.mrLineId) ?? 0) - (n(g.issuedQty) - n(g.returnedQty)))
  for (const [k, v] of out) out.set(k, Math.max(0, Math.round(v * 1000) / 1000))
  return out
}

/** The trims a send of these pieces to this step takes, from the BOM, with what is there to give. */
export async function trimsFor(db: Db, moId: string, toStepId: string, lines: Array<{ bundleId: string; qty: number }>): Promise<TrimSuggestion[]> {
  const step = await db.mOStep.findUnique({ where: { id: toStepId }, select: { moId: true, departmentId: true } })
  if (!step || step.moId !== moId) throw new AppError('That step is not on this order.', 400, 'BAD_STEP')
  const going = lines.filter((l) => l.qty > 0)
  const bundles = await db.productionBundle.findMany({ where: { id: { in: going.map((l) => l.bundleId) }, moId }, select: { id: true, moLineId: true, sizeId: true } })
  const moLines = await db.mOLine.findMany({
    where: { id: { in: [...new Set(bundles.map((b) => b.moLineId))] } },
    select: {
      id: true,
      color: true,
      bom: {
        select: {
          lines: {
            select: {
              departmentId: true,
              effectiveQty: true,
              colors: true,
              sizes: { select: { sizeId: true, effectiveQty: true } },
              componentItem: {
                select: {
                  id: true,
                  code: true,
                  name: true,
                  decimalPlaces: true,
                  uom: { select: { symbol: true, decimalPlaces: true } },
                  category: { select: { name: true, parent: { select: { name: true } } } },
                },
              },
            },
          },
        },
      },
    },
  })
  const lineOf = new Map(moLines.map((l) => [l.id, l]))
  const wanted = new Map<string, { item: NonNullable<(typeof moLines)[number]['bom']>['lines'][number]['componentItem']; qty: number }>()
  for (const g of going) {
    const b = bundles.find((x) => x.id === g.bundleId)
    const line = b ? lineOf.get(b.moLineId) : undefined
    if (!b || !line?.bom) continue
    for (const bl of linesForColour(line.bom.lines, line.color)) {
      if (bl.departmentId !== step.departmentId || isFabric(bl.componentItem.category)) continue
      const per = n(bl.sizes.find((s) => s.sizeId === b.sizeId)?.effectiveQty ?? bl.effectiveQty)
      const had = wanted.get(bl.componentItem.id) ?? { item: bl.componentItem, qty: 0 }
      had.qty += per * g.qty
      wanted.set(bl.componentItem.id, had)
    }
  }
  if (!wanted.size) return []
  // What was issued to the receiving department for this order, item by item.
  const mrLines = await db.materialRequisitionLine.findMany({
    where: { itemId: { in: [...wanted.keys()] }, mr: { moId, departmentId: step.departmentId } },
    select: { ...RATE_LINE_SELECT, mr: { select: { mrNumber: true, mo: { select: { brandId: true } } } } },
  })
  const left = await leftOnLines(db, mrLines.map((l) => l.id))
  const out = [...wanted.values()].map(({ item, qty }) => {
    const places = item.decimalPlaces ?? item.uom?.decimalPlaces ?? 3
    const mine = mrLines.filter((l) => l.itemId === item.id).sort((a, z) => (left.get(z.id) ?? 0) - (left.get(a.id) ?? 0))
    const best = mine[0]
    return {
      itemId: item.id,
      code: item.code,
      name: item.name,
      unit: item.uom?.symbol ?? null,
      places,
      suggested: roundUp(qty, places),
      available: mine.reduce((s, l) => s + (left.get(l.id) ?? 0), 0),
      mrLineId: best && (left.get(best.id) ?? 0) > 0 ? best.id : null,
      mrNumber: best?.mr.mrNumber ?? null,
      rate: null as number | null,
      best,
      want: roundUp(qty, places),
    }
  })
  for (const o of out) if (o.best && o.mrLineId) o.rate = await rateOf(db, o.best, Math.min(o.available, o.want) || o.available)
  return out.map(({ best: _b, want: _w, ...o }) => o)
}

export const trimLinesField = z
  .array(z.object({ mrLineId: z.string().min(1), qty: z.coerce.number().min(0).max(1_000_000), suggested: z.coerce.number().min(0).max(1_000_000).nullish() }))
  .max(100)
  .optional()

/**
 * The trims a send gives, checked against what was issued for them, each with its value a unit; nothing written.
 * The send's e-way bill check counts their value before the challan is made (24 Dec 2026).
 */
export async function checkTrims(tx: Prisma.TransactionClient, t: { moId: string; toStepId: string }, trims: z.infer<typeof trimLinesField>) {
  const wanted = (trims ?? []).filter((x) => x.qty > 0)
  if (!wanted.length) return { rows: [] as Array<{ mrLineId: string; qty: number; suggested: number | null; valuePerUnit: number | null }>, value: 0 }
  const step = await tx.mOStep.findUniqueOrThrow({ where: { id: t.toStepId }, select: { departmentId: true, name: true } })
  const lines = await tx.materialRequisitionLine.findMany({
    where: { id: { in: wanted.map((x) => x.mrLineId) } },
    select: { ...RATE_LINE_SELECT, mr: { select: { moId: true, departmentId: true, mrNumber: true, mo: { select: { brandId: true } } } }, item: { select: { name: true, decimalPlaces: true, uom: { select: { symbol: true, decimalPlaces: true } } } } },
  })
  // Two sends at once draw on the same requisition lines: one waits for the other.
  await tx.$queryRaw`SELECT id FROM ld_erp.material_requisition_lines WHERE id = ANY(${lines.map((l) => l.id)}) FOR UPDATE`
  const left = await leftOnLines(tx, lines.map((l) => l.id))
  for (const w of wanted) {
    const line = lines.find((l) => l.id === w.mrLineId)
    if (!line || line.mr.moId !== t.moId || line.mr.departmentId !== step.departmentId) throw new AppError(`That trim was not issued to ${step.name} for this order.`, 400, 'BAD_TRIM')
    const places = line.item.decimalPlaces ?? line.item.uom?.decimalPlaces ?? 3
    if (Math.round(w.qty * 10 ** places) !== w.qty * 10 ** places) throw new AppError(`${line.item.name}: at most ${places} decimal places.`, 400, 'TRIM_PLACES')
    const can = left.get(line.id) ?? 0
    if (w.qty > can + 1e-9) {
      throw new AppError(
        can > 0
          ? `${line.item.name}: ${can} ${line.item.uom?.symbol ?? ''} is left issued to ${step.name} on ${line.mr.mrNumber}, and ${w.qty} is going. Issue more from the store first.`.replace(/\s+/g, ' ')
          : `${line.item.name}: nothing issued to ${step.name} on ${line.mr.mrNumber} is left to give. Issue it from the store first.`,
        409,
        'TRIMS_MORE_THAN_ISSUED',
      )
    }
    left.set(line.id, can - w.qty)
  }
  const rows = []
  for (const w of wanted) rows.push({ mrLineId: w.mrLineId, qty: w.qty, suggested: w.suggested ?? null, valuePerUnit: await rateOf(tx, lines.find((l) => l.id === w.mrLineId)!, w.qty) })
  return { rows, value: Math.round(rows.reduce((s, r) => s + r.qty * (r.valuePerUnit ?? 0), 0) * 100) / 100 }
}

/** The trims a card gives its contractor or unit, checked and valued; in the send's own transaction. */
export async function attachTrims(tx: Prisma.TransactionClient, t: { id: string; moId: string; toStepId: string; vendorId: string | null }, trims: z.infer<typeof trimLinesField>) {
  const { rows } = await checkTrims(tx, t, trims)
  if (!rows.length) return 0
  await tx.processTransferTrim.createMany({ data: rows.map((r) => ({ transferId: t.id, mrLineId: r.mrLineId, issuedQty: r.qty, suggestedQty: r.suggested, valuePerUnit: r.valuePerUnit })) })
  return rows.length
}

export const settleTrimsSchema = z.object({
  lines: z
    .array(
      z.object({
        trimId: z.string().min(1),
        used: z.coerce.number().min(0).max(1_000_000).default(0),
        returned: z.coerce.number().min(0).max(1_000_000).default(0),
        damaged: z.coerce.number().min(0).max(1_000_000).default(0),
        short: z.coerce.number().min(0).max(1_000_000).default(0),
        /** The store returned trims go back into: the requisition line's own, when not said. */
        warehouseId: z.string().min(1).nullish(),
      }),
    )
    .min(1, 'Say what became of the trims'),
  reason: z.string().trim().max(300).nullish(),
  /** From an outside unit: its own challan the trims came back on (ITC-04). */
  theirChallanNo: z.string().trim().max(60).nullish(),
  /** The day they were settled: today when not said. */
  settledOn: z.coerce.date().optional(),
})

/** A card's trims as they stand: issued, used, returned, damaged, short, and what the contractor still has. */
export async function trimsOn(db: Db, transferId: string) {
  const rows = await db.processTransferTrim.findMany({
    where: { transferId },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      suggestedQty: true,
      issuedQty: true,
      usedQty: true,
      returnedQty: true,
      damagedQty: true,
      shortQty: true,
      valuePerUnit: true,
      mrLine: { select: { id: true, warehouseId: true, mr: { select: { id: true, mrNumber: true } }, item: { select: { code: true, name: true, hsnCode: true, decimalPlaces: true, uom: { select: { symbol: true, decimalPlaces: true } } } } } },
    },
  })
  return rows.map((r) => {
    const issued = n(r.issuedQty)
    const settled = n(r.usedQty) + n(r.returnedQty) + n(r.damagedQty) + n(r.shortQty)
    return {
      id: r.id,
      code: r.mrLine.item.code,
      name: r.mrLine.item.name,
      unit: r.mrLine.item.uom?.symbol ?? null,
      places: r.mrLine.item.decimalPlaces ?? r.mrLine.item.uom?.decimalPlaces ?? 3,
      mrNumber: r.mrLine.mr.mrNumber,
      suggested: r.suggestedQty == null ? null : n(r.suggestedQty),
      issued,
      used: n(r.usedQty),
      returned: n(r.returnedQty),
      damaged: n(r.damagedQty),
      short: n(r.shortQty),
      withContractor: Math.round((issued - settled) * 1000) / 1000,
      // On a job-work challan (24 Dec 2026): its HSN, value a unit and value.
      hsn: r.mrLine.item.hsnCode ?? null,
      rate: r.valuePerUnit == null ? null : n(r.valuePerUnit),
      value: r.valuePerUnit == null ? null : Math.round(issued * n(r.valuePerUnit) * 100) / 100,
    }
  })
}
