import type { Prisma, PrismaClient, ProcessKind, WipBucket, WipEventType } from '@prisma/client'
import { z } from 'zod'
import { AppError } from '../middleware/errorHandler'
import { ITEM_SHADE, itemShadeText } from '../lib/fabric'
import { linesForColour } from '../lib/bomColours'
import { fabricRecord } from './fabricRecord'
import { figuresFrom, type FigureStep, type Flows } from './floor.service'
import { flowSummary } from './floorView.service'
import { sizeChangeHistory } from './sizeChanges.service'
import { isCheck, nextStepAfter, passedBy } from './route.service'
import { CONTRACTOR_SELECT, contractorLabel } from './sticker/floorCapture'
import { dataWords } from './sticker/captureFields'

/**
 * Job cards: one per line of a manufacturing order — a style in one colour or
 * design — as the floor works it. The header the department sheets print
 * (order no., project ID, fabric quality, design no., metres, average, ratio)
 * is kept here; the pieces and where they are come off the floor's entries.
 *
 * The departments' sheets are a job card seen from one stage of its route:
 * the cutting sheet, the stitching sheet, the other processes' sheets and the
 * checks. Which sheets a job card has follows from the stages loaded into its
 * order.
 */

type Db = PrismaClient | Prisma.TransactionClient
type Tx = Prisma.TransactionClient

const round3 = (n: number) => Math.round(n * 1000) / 1000

/** The department sheet a stage is worked on. */
export type Stage = 'CUTTING' | 'STITCHING' | 'OTHER' | 'QC'
export const STAGES: Stage[] = ['CUTTING', 'STITCHING', 'OTHER', 'QC']
export const stageOf = (s: { kind: ProcessKind; isQcStep: boolean }): Stage => (isCheck(s) ? 'QC' : s.kind === 'CUTTING' ? 'CUTTING' : s.kind === 'STITCHING' ? 'STITCHING' : 'OTHER')

/**
 * Makes the job cards an order lacks: one per line, numbered from the order,
 * with what the sales order and the BOM say of the line filled in. Run when
 * the order is released; harmless to run again.
 */
export async function ensureJobCards(tx: Tx, moId: string) {
  const mo = await tx.manufacturingOrder.findUniqueOrThrow({
    where: { id: moId },
    select: {
      id: true,
      moNumber: true,
      createdById: true,
      so: { select: { soNumber: true } },
      lines: {
        orderBy: { id: 'asc' },
        select: {
          id: true,
          totalQty: true,
          color: true,
          style: { select: { name: true, category: true } },
          soLine: { select: { description: true, fabric: true, printName: true } },
          bom: {
            select: {
              lines: {
                select: {
                  effectiveQty: true,
                  colors: true,
                  componentItem: { select: { name: true, ...ITEM_SHADE, category: { select: { name: true, parent: { select: { name: true } } } } } },
                },
              },
            },
          },
          jobCard: { select: { id: true } },
        },
      },
      _count: { select: { jobCards: true } },
    },
  })
  let n = mo._count.jobCards
  for (const l of mo.lines) {
    if (l.jobCard) continue
    // The main fabric on the line's BOM: its quality, and what one garment takes — its colour's own (21 Dec 2026).
    const fabric = linesForColour(l.bom?.lines ?? [], l.color).find((b) => /fabric/i.test(b.componentItem.category?.name ?? '') || /fabric/i.test(b.componentItem.category?.parent?.name ?? ''))
    const average = fabric ? Number(fabric.effectiveQty) : null
    // Its quality with its design and colour (27 Nov 2026): one fabric item per
    // design and colour, so "Cotton Twill" alone could be any of three.
    // Kept within the 200 the job card's box takes.
    const quality = fabric ? [fabric.componentItem.name, itemShadeText(fabric.componentItem)].filter(Boolean).join(' · ').slice(0, 200) : null
    n += 1
    await tx.jobCard.create({
      data: {
        jobCardNumber: `${mo.moNumber}-JC${n}`,
        moId: mo.id,
        moLineId: l.id,
        // Our own order no. (LDCM-06 on the paper sheets): the sales order, or the MO when made for stock.
        orderNo: mo.so?.soNumber ?? mo.moNumber,
        description: l.soLine?.description || l.style.category || l.style.name,
        fabricQuality: l.soLine?.fabric || quality || null,
        designNo: l.soLine?.printName ?? null,
        average,
        meters: average != null ? round3(average * l.totalQty) : null,
        createdById: mo.createdById,
      },
    })
  }
  await fillJobCardBlanks(tx, moId)
}

/** The sizes cut in their smallest whole ratio: 30, 60, 80 pieces → "38:3 40:6 42:8". */
function ratioOf(sizes: Array<{ qty: number; size: { code: string; sequence: number } }>) {
  const live = sizes.filter((z) => z.qty > 0).sort((a, b) => a.size.sequence - b.size.sequence)
  if (!live.length) return null
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)
  const g = live.reduce((t, z) => gcd(t, z.qty), 0) || 1
  return live.map((z) => `${z.size.code}:${z.qty / g}`).join(' ')
}

/**
 * Fills the blanks of an order's job cards from what is already known, so the
 * floor never retypes it: our own order no. (the sales order, or the MO when
 * made for stock), the sales order as the project ID, the lot the fabric came
 * in (from the rolls issued to the order, else the rolls bought for it), the
 * size ratio and the order's note. Only blanks — whatever somebody typed
 * stays. Run when the cards are made, when material is issued to the order,
 * and when a card is opened or printed.
 *
 * Until 12 Nov 2026 the order no. was filled from the buyer's PO no.; the user
 * set it to our own order no., as on the paper sheets (LDCM-06). An order no.
 * that is still the buyer's PO was filled by that old rule, and is put right.
 * (What Project ID should be the user is to confirm.)
 */
export async function fillJobCardBlanks(tx: Tx, moId: string) {
  const mo = await tx.manufacturingOrder.findUnique({
    where: { id: moId },
    select: {
      moNumber: true,
      notes: true,
      so: { select: { soNumber: true, customerPORef: true } },
      materialRequisitions: { select: { id: true } },
      jobCards: {
        select: {
          id: true,
          orderNo: true,
          projectId: true,
          lotNo: true,
          ratio: true,
          notes: true,
          moLine: { select: { sizes: { select: { qty: true, size: { select: { code: true, sequence: true } } } } } },
        },
      },
    },
  })
  if (!mo?.jobCards.length) return
  const blank = (v: string | null) => !v?.trim()
  const needLot = mo.jobCards.some((c) => blank(c.lotNo))
  let lot: string | null = null
  if (needLot) {
    const fabric = {
      OR: [
        { category: { name: { contains: 'fabric', mode: 'insensitive' as const } } },
        { category: { parent: { name: { contains: 'fabric', mode: 'insensitive' as const } } } },
      ],
    }
    const mrIds = mo.materialRequisitions.map((m) => m.id)
    // The fabric rolls handed over against the order's requisitions…
    const issued = mrIds.length
      ? await tx.stockPackage.findMany({
          where: { lotNo: { not: null }, item: fabric, moves: { some: { referenceType: 'MATERIAL_REQUISITION', referenceId: { in: mrIds } } } },
          select: { lotNo: true },
          distinct: ['lotNo'],
        })
      : []
    // …or, before any is issued, the rolls received on orders bought for it.
    const bought = issued.length
      ? []
      : await tx.stockPackage.findMany({
          where: {
            lotNo: { not: null },
            item: fabric,
            grnLineId: { in: (await tx.gRNLine.findMany({ where: { poLine: { mrLine: { mr: { moId } } } }, select: { id: true } })).map((g) => g.id) },
          },
          select: { lotNo: true },
          distinct: ['lotNo'],
        })
    const lots = [...issued, ...bought].map((p) => p.lotNo!).filter(Boolean)
    lot = lots.length ? lots.slice(0, 3).join(', ').slice(0, 60) : null
  }
  for (const c of mo.jobCards) {
    const data: Record<string, string> = {}
    const ours = mo.so?.soNumber ?? mo.moNumber
    const oldRule = !!mo.so?.customerPORef?.trim() && c.orderNo?.trim() === mo.so.customerPORef.trim()
    if ((blank(c.orderNo) || oldRule) && c.orderNo !== ours) data.orderNo = ours
    if (blank(c.projectId)) data.projectId = mo.so?.soNumber ?? mo.moNumber
    if (blank(c.lotNo) && lot) data.lotNo = lot
    if (blank(c.ratio)) {
      const r = ratioOf(c.moLine.sizes)
      if (r) data.ratio = r.slice(0, 120)
    }
    if (blank(c.notes) && mo.notes?.trim()) data.notes = mo.notes.trim().slice(0, 1000)
    if (Object.keys(data).length) await tx.jobCard.update({ where: { id: c.id }, data })
  }
}

const text = (max: number) => z.string().trim().max(max).optional().nullable()

export const jobCardSchema = z.object({
  orderNo: text(60),
  projectId: text(60),
  description: text(200),
  fabricQuality: text(200),
  designNo: text(80),
  lotNo: text(60),
  meters: z.number().min(0).max(9_999_999).optional().nullable(),
  average: z.number().min(0).max(10_000).optional().nullable(),
  ratio: text(120),
  notes: text(1000),
})

export async function updateJobCard(tx: Tx, id: string, d: z.infer<typeof jobCardSchema>) {
  const card = await tx.jobCard.findUnique({ where: { id }, select: { id: true, mo: { select: { status: true, moNumber: true } } } })
  if (!card) throw new AppError('Work card not found', 404, 'NOT_FOUND')
  if (card.mo.status === 'CLOSED') throw new AppError(`${card.mo.moNumber} is closed.`, 409, 'NOT_OPEN')
  const blank = (v: string | null | undefined) => (v?.trim() ? v.trim() : null)
  return tx.jobCard.update({
    where: { id },
    data: {
      orderNo: blank(d.orderNo),
      projectId: blank(d.projectId),
      description: blank(d.description),
      fabricQuality: blank(d.fabricQuality),
      designNo: blank(d.designNo),
      lotNo: blank(d.lotNo),
      meters: d.meters ?? null,
      average: d.average ?? null,
      ratio: blank(d.ratio),
      notes: blank(d.notes),
    },
  })
}

// ─── Figures for many job cards at once ───────────────────────

type Held = { stepId: string; vendorId: string | null; bucket: WipBucket; qty: number }
type Flow = { stepId: string; bucket: WipBucket; eventType: WipEventType; qty: number }

/**
 * Balances and flows of these order lines, read in three queries and split by
 * a key of each entry (the line, or the line and size), so a list of job
 * cards does not read the ledger once per card.
 */
async function ledgerBy(db: Db, where: Prisma.WipEntryWhereInput, key: 'moLineId' | 'sizeId' | 'lineSize') {
  const live: Prisma.WipEntryWhereInput = { ...where, eventType: { not: 'REVERSAL' }, event: { reversedAt: null } }
  const [held, ins, outs] = await Promise.all([
    db.wipEntry.groupBy({ by: ['moLineId', 'sizeId', 'stepId', 'vendorId', 'bucket'], where, _sum: { qty: true } }),
    db.wipEntry.groupBy({ by: ['moLineId', 'sizeId', 'stepId', 'bucket', 'eventType'], where: { ...live, qty: { gt: 0 } }, _sum: { qty: true } }),
    db.wipEntry.groupBy({ by: ['moLineId', 'sizeId', 'stepId', 'bucket', 'eventType'], where: { ...live, qty: { lt: 0 } }, _sum: { qty: true } }),
  ])
  const keyOf = (r: { moLineId: string; sizeId: string | null }) =>
    key === 'moLineId' ? r.moLineId : key === 'lineSize' ? `${r.moLineId}|${r.sizeId ?? ''}` : (r.sizeId ?? '')
  const heldOf = new Map<string, Held[]>()
  for (const r of held) {
    const qty = r._sum.qty ?? 0
    if (!qty) continue
    const k = keyOf(r)
    heldOf.set(k, [...(heldOf.get(k) ?? []), { stepId: r.stepId, vendorId: r.vendorId, bucket: r.bucket, qty }])
  }
  const flowsOf = new Map<string, Flows>()
  const add = (rows: typeof ins, side: 'ins' | 'outs') => {
    for (const r of rows) {
      const k = keyOf(r)
      const f = flowsOf.get(k) ?? { ins: [] as Flow[], outs: [] as Flow[] }
      f[side].push({ stepId: r.stepId, bucket: r.bucket, eventType: r.eventType, qty: Math.abs(r._sum.qty ?? 0) })
      flowsOf.set(k, f)
    }
  }
  add(ins, 'ins')
  add(outs, 'outs')
  return (k: string) => ({ held: heldOf.get(k) ?? [], flows: flowsOf.get(k) ?? { ins: [], outs: [] } })
}

/**
 * One order line's figures, size by size, at every step — what its job card's
 * sheets show. A size change at stitching moves pieces from one size to
 * another: each size shows them where it happened (sizeIn, sizeOut), and from
 * the next step on it expects its revised count (planned), not its first one.
 */
function sizeFiguresOf(steps: FigureStep[], sizes: Array<{ id: string; qty: number }>, of: (sizeId: string) => { held: Held[]; flows: Flows }) {
  const sorted = [...steps].sort((a, b) => a.sequence - b.sequence)
  return Object.fromEntries(
    sizes.map((z) => {
      const { held, flows } = of(z.id)
      if (!steps.length) return [z.id, []]
      const changedAt = (side: Flows['ins'], stepId: string) => side.filter((r) => r.stepId === stepId && r.eventType === 'SIZE_CHANGE').reduce((t, r) => t + r.qty, 0)
      const plannedAt = new Map<string, number>()
      const moved = new Map<string, { sizeIn: number; sizeOut: number }>()
      let carried = 0
      for (const s of sorted) {
        plannedAt.set(s.id, z.qty + carried)
        const sizeIn = changedAt(flows.ins, s.id)
        const sizeOut = changedAt(flows.outs, s.id)
        moved.set(s.id, { sizeIn, sizeOut })
        carried += sizeIn - sizeOut
      }
      const byPlan = new Map<number, ReturnType<typeof figuresFrom>>()
      const figsFor = (planned: number) => {
        if (!byPlan.has(planned)) byPlan.set(planned, figuresFrom(steps, planned, held, flows))
        return byPlan.get(planned)!
      }
      return [
        z.id,
        figsFor(z.qty).map((f) => {
          const planned = plannedAt.get(f.stepId) ?? z.qty
          const g = planned === z.qty ? f : figsFor(planned).find((x) => x.stepId === f.stepId)!
          return { ...g, planned, ...(moved.get(f.stepId) ?? { sizeIn: 0, sizeOut: 0 }) }
        }),
      ]
    }),
  )
}

/**
 * An order's colours by size at every step, read once for all its colours —
 * the figures each colour's work card sheets show, so the order window can
 * count colour and size wise without opening each card (19 Dec 2026, the
 * owner). Reads only.
 */
export async function orderColourSizes(db: Db, moId: string) {
  const mo = await db.manufacturingOrder.findUnique({
    where: { id: moId },
    select: {
      id: true,
      steps: { orderBy: { sequence: 'asc' }, select: { id: true, sequence: true, kind: true, isQcStep: true, skippedAt: true, name: true, execution: true } },
      lines: {
        orderBy: { id: 'asc' },
        select: { id: true, color: true, totalQty: true, style: { select: { code: true } }, sizes: { select: { sizeId: true, qty: true, size: { select: { code: true, sequence: true } } } } },
      },
    },
  })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  const [cards, ledger] = await Promise.all([
    db.jobCard.findMany({ where: { moId }, select: { id: true, jobCardNumber: true, moLineId: true } }),
    ledgerBy(db, { moId }, 'lineSize'),
  ])
  const lines = mo.lines.map((l) => {
    const sizes = [...l.sizes].sort((a, b) => a.size.sequence - b.size.sequence).map((z) => ({ id: z.sizeId, code: z.size.code, sequence: z.size.sequence, qty: z.qty }))
    const card = cards.find((c) => c.moLineId === l.id)
    return {
      moLineId: l.id,
      color: l.color,
      style: l.style.code,
      totalQty: l.totalQty,
      jobCard: card ? { id: card.id, jobCardNumber: card.jobCardNumber } : null,
      sizes,
      figures: sizeFiguresOf(mo.steps as FigureStep[], sizes, (sizeId) => ledger(`${l.id}|${sizeId}`)),
    }
  })
  // In work card order (JC1 first), as the floor numbers them; a colour without a card last.
  lines.sort((a, b) => (a.jobCard?.jobCardNumber ?? '~').localeCompare(b.jobCard?.jobCardNumber ?? '~', undefined, { numeric: true }))
  return { moId: mo.id, lines }
}

const stepSelect = {
  id: true,
  sequence: true,
  name: true,
  kind: true,
  isQcStep: true,
  execution: true,
  skippedAt: true,
  operationId: true,
  operation: { select: { name: true, sortOrder: true } },
  department: { select: { id: true, name: true } },
  workstation: { select: { supplier: { select: { id: true, name: true } } } },
} satisfies Prisma.MOStepSelect

const cardSelect = {
  id: true,
  jobCardNumber: true,
  orderNo: true,
  projectId: true,
  description: true,
  fabricQuality: true,
  designNo: true,
  lotNo: true,
  createdAt: true,
  moLine: { select: { id: true, color: true, totalQty: true, style: { select: { code: true, name: true } } } },
  mo: {
    select: {
      id: true,
      moNumber: true,
      // The old order reference an opening gave it, shown beside its number.
      openingRef: true,
      status: true,
      heldAt: true,
      plannedEndDate: true,
      brand: { select: { name: true, type: true } },
      so: { select: { soNumber: true, customerPORef: true, customer: { select: { name: true } } } },
      // A direct order made for a customer: who.
      customer: { select: { name: true } },
      steps: { orderBy: { sequence: 'asc' }, select: stepSelect },
    },
  },
} satisfies Prisma.JobCardSelect

/** The lay's fields the fabric record reads. */
const layFabricSelect = {
  moLineId: true,
  status: true,
  cutterName: true,
  fabricIssued: true,
  fabricUsed: true,
  wastage: true,
  // The fabric itself too: the record is kept fabric by fabric, with each one's design and colour.
  fabricItem: { select: { id: true, code: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
} satisfies Prisma.CuttingOrderSelect

/** Job cards with each stage's figures for their own line, what is with cutting contractors, and the fabric record of their cutting. */
async function loadCards(db: Db, where: Prisma.JobCardWhereInput) {
  // Every card that matches, a thousand at a time (12 Dec 2026): whether a card is done is worked
  // out below, so a cap here left old open cards off the list, the board and the stage sheets.
  const cards: Array<Prisma.JobCardGetPayload<{ select: typeof cardSelect }>> = []
  for (let skip = 0; ; skip += 1000) {
    const page = await db.jobCard.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: cardSelect, take: 1000, skip })
    cards.push(...page)
    if (page.length < 1000) break
  }
  if (!cards.length) return []
  const lineIds = cards.map((c) => c.moLine.id)
  const [ledger, withCutters, lays] = await Promise.all([
    ledgerBy(db, { moLineId: { in: lineIds } }, 'moLineId'),
    db.cuttingOrder.groupBy({ by: ['moLineId'], where: { moLineId: { in: lineIds }, status: 'IN_PROGRESS' }, _sum: { plannedPieces: true }, _count: true }),
    // Real lays: an opening cut record took no fabric.
    db.cuttingOrder.findMany({ where: { moLineId: { in: lineIds }, status: { not: 'CANCELLED' }, isOpening: false }, select: layFabricSelect }),
  ])
  return cards.map((c) => {
    const { held, flows } = ledger(c.moLine.id)
    const figures = c.mo.steps.length ? figuresFrom(c.mo.steps as FigureStep[], c.moLine.totalQty, held, flows) : []
    const cutters = withCutters.find((w) => w.moLineId === c.moLine.id)
    const steps = c.mo.steps.map((s) => ({ ...s, stage: stageOf(s), figures: figures.find((f) => f.stepId === s.id)! }))
    const cutting = steps.find((s) => s.kind === 'CUTTING')
    const lastStep = [...steps].reverse().find((s) => !s.skippedAt)
    const finished = steps.length > 0 && steps.every((s) => s.figures.state === 'DONE' || s.figures.state === 'SKIPPED')
    const started = (cutting?.figures.completed ?? 0) > 0 || (cutters?._count ?? 0) > 0
    return {
      ...c,
      steps,
      withCutters: cutters?._sum.plannedPieces ?? 0,
      /** Fabric given to its cutting contractors, used, wasted and left over. */
      fabric: fabricRecord(lays.filter((l) => l.moLineId === c.moLine.id)),
      cut: cutting?.figures.completed ?? 0,
      packed: lastStep?.figures.packed ?? 0,
      /** Where its pieces are now. */
      atStages: steps
        .filter((s) => s.figures.inTransit + s.figures.inHand + s.figures.waiting + s.figures.atVendor + s.figures.inRework + s.figures.damagedNow + s.figures.rejectedNow + s.figures.short > 0)
        .map((s) => s.name),
      state: !c.mo.steps.length ? 'NO_STAGES' : finished ? 'DONE' : started ? 'IN_PROGRESS' : 'NOT_STARTED',
    }
  })
}

const searchOf = (q: string | undefined): Prisma.JobCardWhereInput =>
  q
    ? {
        OR: [
          { jobCardNumber: { contains: q, mode: 'insensitive' } },
          { designNo: { contains: q, mode: 'insensitive' } },
          { orderNo: { contains: q, mode: 'insensitive' } },
          { projectId: { contains: q, mode: 'insensitive' } },
          { mo: { moNumber: { contains: q, mode: 'insensitive' } } },
          { mo: { so: { soNumber: { contains: q, mode: 'insensitive' } } } },
          { mo: { so: { customer: { name: { contains: q, mode: 'insensitive' } } } } },
          { moLine: { color: { contains: q, mode: 'insensitive' } } },
          { moLine: { style: { code: { contains: q, mode: 'insensitive' } } } },
        ],
      }
    : {}

/**
 * GET /job-cards — every job card of open orders, or all, with where its pieces
 * are. show=nostages: those of released orders whose stages are not loaded yet
 * (Production Floor lists them above its board, which starts at the stages).
 */
export async function listJobCards(db: Db, q: { q?: string; show?: string; moId?: string; page: number; limit: number }) {
  const where: Prisma.JobCardWhereInput = {
    AND: [
      searchOf(q.q),
      q.moId ? { moId: q.moId } : {},
      q.show === 'all' ? {} : { mo: { status: { notIn: ['CLOSED'] } } },
      q.show === 'nostages' ? { mo: { status: { notIn: ['DRAFT', 'CLOSED'] }, steps: { none: {} } } } : {},
    ],
  }
  let rows = await loadCards(db, where)
  if (q.show === 'open' || !q.show) rows = rows.filter((r) => r.state !== 'DONE')
  const total = rows.length
  return { data: rows.slice((q.page - 1) * q.limit, q.page * q.limit), total }
}

/** A row for each job card at each stage of its route, with that stage's figures and what waits there. */
async function stageRows(db: Db, q: { q?: string }) {
  const where: Prisma.JobCardWhereInput = { AND: [searchOf(q.q), { mo: { status: { notIn: ['DRAFT', 'CLOSED'] }, steps: { some: {} } } }] }
  const cards = await loadCards(db, where)
  // Transfers sent to a stage of ours and not yet counted in there.
  const open = cards.length
    ? await db.processTransfer.groupBy({
        by: ['jobCardId', 'toStepId'],
        where: { jobCardId: { in: cards.map((c) => c.id) }, vendorId: null, status: { in: ['DISPATCHED', 'PARTLY_RECEIVED'] } },
        _count: true,
      })
    : []
  return cards.flatMap((c) =>
    c.steps.map((s) => {
      const f = s.figures
      const before = c.steps.filter((x) => nextStepAfter(c.steps, x.id)?.id === s.id)
      const next = nextStepAfter(c.steps, s.id)
      const busy = f.inTransit + f.inHand + f.waiting + f.atVendor + f.inRework + f.damagedNow + f.rejectedNow + f.short
      return {
        card: {
          id: c.id,
          jobCardNumber: c.jobCardNumber,
          orderNo: c.orderNo,
          projectId: c.projectId,
          designNo: c.designNo,
          lotNo: c.lotNo,
          line: c.moLine,
          mo: { id: c.mo.id, moNumber: c.mo.moNumber, openingRef: c.mo.openingRef, brand: c.mo.brand, customer: c.mo.customer, held: !!c.mo.heldAt, due: c.mo.plannedEndDate, so: c.mo.so },
        },
        step: {
          id: s.id,
          name: s.name,
          sequence: s.sequence,
          kind: s.kind,
          isQcStep: s.isQcStep,
          execution: s.execution,
          operationId: s.operationId,
          sortOrder: s.operation.sortOrder,
          department: s.department,
          unit: s.workstation?.supplier ?? null,
          skipped: !!s.skippedAt,
          last: !next,
        },
        stage: s.stage,
        from: before.map((b) => b.name),
        next: next ? { id: next.id, name: next.name, execution: next.execution } : null,
        figures: f,
        withCutters: s.stage === 'CUTTING' ? c.withCutters : 0,
        /** Transfers sent here and not yet counted in. */
        toCountIn: open.find((o) => o.jobCardId === c.id && o.toStepId === s.id)?._count ?? 0,
        /** Something is there, or on its way there, now. */
        active: busy > 0 || (s.stage === 'CUTTING' && (c.withCutters > 0 || (f.state !== 'DONE' && c.state !== 'DONE'))),
      }
    }),
  )
}

/**
 * GET /stage-sheets?operationId=|stage= — the sheets of one stage (a process
 * of the master, or a kind of stage): a row for each job card at that stage
 * of its route, with its figures. The list a department works from.
 */
export async function stageSheets(db: Db, q: { stage?: Stage; q?: string; show?: string; operationId?: string; page: number; limit: number }) {
  let rows = (await stageRows(db, q)).filter((r) => (!q.stage || r.stage === q.stage) && (!q.operationId || r.step.operationId === q.operationId))
  if (q.show === 'done') rows = rows.filter((r) => r.figures.state === 'DONE')
  else if (q.show === 'waiting') rows = rows.filter((r) => r.figures.state === 'NOT_STARTED' && !r.active)
  else if (q.show !== 'all') rows = rows.filter((r) => r.active)
  // Work to count in first, then the rest by order.
  rows.sort((a, b) => b.toCountIn - a.toCountIn || a.card.mo.moNumber.localeCompare(b.card.mo.moNumber) || a.card.jobCardNumber.localeCompare(b.card.jobCardNumber))
  const total = rows.length
  return { data: rows.slice((q.page - 1) * q.limit, q.page * q.limit), total }
}

/** What a job card on the board needs done — what the "needs" filter picks by. */
export const BOARD_NEEDS = ['count', 'send', 'check', 'outside', 'decide', 'short', 'cutting', 'goods', 'putRight', 'none'] as const
export type BoardNeed = (typeof BOARD_NEEDS)[number]

export interface BoardFilters {
  q?: string
  show?: string
  /** A process: job cards with pieces at that stage now — there, coming, out at a unit, or to sort out. */
  stage?: string
  needs?: string
  customerId?: string
  styleId?: string
  moId?: string
  /** late | week | month */
  due?: string
  page: number
  limit: number
}

/**
 * GET /board — every open job card with its route and, stage by stage, where
 * its pieces are: what the process transfers screen opens on. Each card also
 * carries the transfers waiting to be counted in, those short, and any sent
 * past a stage before the route's order was kept, so the screen can say what
 * to do next and offer the button for it. Cards with a transfer to deal with
 * come first, then the order due soonest. Filters: stage, what it needs,
 * customer, style, order and when it is due.
 */
export async function boardCards(db: Db, q: BoardFilters) {
  const where: Prisma.JobCardWhereInput = {
    AND: [
      searchOf(q.q),
      { mo: { status: { notIn: ['DRAFT', 'CLOSED'] }, steps: { some: {} } } },
      q.customerId ? { mo: { so: { customerId: q.customerId } } } : {},
      q.styleId ? { moLine: { styleId: q.styleId } } : {},
      q.moId ? { moId: q.moId } : {},
    ],
  }
  const cards = (await loadCards(db, where)).filter((c) => q.show === 'all' || c.state !== 'DONE')
  const transfers = cards.length
    ? await db.processTransfer.findMany({
        where: { jobCardId: { in: cards.map((c) => c.id) }, isRework: false, status: { not: 'CANCELLED' } },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          transferNumber: true,
          jobCardId: true,
          fromStepId: true,
          toStepId: true,
          status: true,
          vendorId: true,
          dispatchDate: true,
          issuedBy: true,
          lines: { select: { dispatchedQty: true, receivedQty: true, shortQty: true, settledQty: true } },
        },
      })
    : []
  const sum = (t: (typeof transfers)[number], f: (l: (typeof t.lines)[number]) => number) => t.lines.reduce((s, l) => s + f(l), 0)

  const rows = cards.map((c) => {
    const stepName = (id: string) => c.steps.find((s) => s.id === id)?.name ?? ''
    const mine = transfers.filter((t) => t.jobCardId === c.id)
    const toCountIn = mine
      .filter((t) => !t.vendorId && (t.status === 'DISPATCHED' || t.status === 'PARTLY_RECEIVED'))
      .map((t) => ({ id: t.id, transferNumber: t.transferNumber, from: stepName(t.fromStepId), toStepId: t.toStepId, pcs: sum(t, (l) => l.dispatchedQty - l.receivedQty), dispatchDate: t.dispatchDate, issuedBy: t.issuedBy }))
    const short = mine
      .filter((t) => t.status === 'DISCREPANCY')
      .map((t) => ({ id: t.id, transferNumber: t.transferNumber, toStepId: t.toStepId, pcs: sum(t, (l) => l.shortQty - l.settledQty) }))
    const passed = mine
      .map((t) => ({ t, by: passedBy(c.steps, t.fromStepId, t.toStepId) }))
      .filter((x) => x.by.length)
      .map(({ t, by }) => ({ id: t.id, transferNumber: t.transferNumber, from: stepName(t.fromStepId), to: stepName(t.toStepId), toStepId: t.toStepId, passed: by.map((s) => s.name), pcs: sum(t, (l) => l.dispatchedQty) }))
    return {
      id: c.id,
      jobCardNumber: c.jobCardNumber,
      designNo: c.designNo,
      line: c.moLine,
      mo: { id: c.mo.id, moNumber: c.mo.moNumber, openingRef: c.mo.openingRef, brand: c.mo.brand, customer: c.mo.customer, held: !!c.mo.heldAt, due: c.mo.plannedEndDate, so: c.mo.so },
      state: c.state,
      withCutters: c.withCutters,
      fabric: c.fabric,
      cut: c.cut,
      packed: c.packed,
      steps: c.steps.map((s) => {
        const next = nextStepAfter(c.steps, s.id)
        return {
          id: s.id,
          name: s.name,
          kind: s.kind,
          operationId: s.operationId,
          isQcStep: s.isQcStep,
          execution: s.execution,
          department: s.department,
          unit: s.workstation?.supplier ?? null,
          skipped: !!s.skippedAt,
          last: !next && !s.skippedAt,
          next: next ? { id: next.id, name: next.name, execution: next.execution } : null,
          figures: s.figures,
        }
      }),
      toCountIn,
      short,
      passed,
    }
  })
  // What each card needs done, stage by stage — the same reading the screen's "next to do" makes.
  const needsOf = (r: (typeof rows)[number]) => {
    const out = new Set<BoardNeed>()
    if (r.toCountIn.length) out.add('count')
    if (r.short.length) out.add('short')
    if (r.passed.length) out.add('putRight')
    const wrong = new Set(r.passed.map((p) => p.toStepId))
    for (const s of r.steps) {
      if (s.skipped) continue
      const f = s.figures
      const sendable = (n: number) => n > 0 && !wrong.has(s.id) && out.add(s.last ? 'goods' : 'send')
      if (s.kind === 'CUTTING') {
        if (r.withCutters || (Math.max(0, r.line.totalQty - r.cut - r.withCutters) && f.state !== 'DONE')) out.add('cutting')
        sendable(f.waiting)
      } else if (s.execution === 'OUTSOURCED') {
        if (f.atVendor) out.add('outside')
        sendable(f.waiting)
      } else if (isCheck(s)) {
        if (f.inHand) out.add('check')
        sendable(f.waiting)
      } else sendable(f.inHand + f.waiting)
      if (f.damagedNow + f.rejectedNow + f.inRework) out.add('decide')
    }
    if (!out.size) out.add('none')
    return out
  }
  const atStage = (r: (typeof rows)[number], operationId: string) =>
    r.steps.some((s) => {
      if (s.operationId !== operationId || s.skipped) return false
      const f = s.figures
      return f.inTransit + f.inHand + f.waiting + f.atVendor + f.inRework + f.damagedNow + f.rejectedNow + f.short > 0 || (s.kind === 'CUTTING' && r.withCutters > 0)
    })
  const today = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }))
  today.setHours(0, 0, 0, 0)
  const days = (n: number) => today.getTime() + n * 86_400_000
  const dueIn = (r: (typeof rows)[number]) => {
    if (!q.due) return true
    if (!r.mo.due) return false
    const t = new Date(r.mo.due).getTime()
    if (q.due === 'late') return t < today.getTime() && r.state !== 'DONE'
    if (q.due === 'week') return t >= today.getTime() && t < days(8)
    if (q.due === 'month') return t >= today.getTime() && t < days(31)
    return true
  }
  const shown = rows.filter(
    (r) => (!q.stage || atStage(r, q.stage)) && (!q.needs || needsOf(r).has(q.needs as BoardNeed)) && dueIn(r),
  )
  rows.length = 0
  rows.push(...shown)

  const urgent = (r: (typeof rows)[number]) => r.toCountIn.length + r.short.length + r.passed.length
  const due = (r: (typeof rows)[number]) => (r.mo.due ? new Date(r.mo.due).getTime() : Number.MAX_SAFE_INTEGER)
  rows.sort((a, b) => Number(urgent(b) > 0) - Number(urgent(a) > 0) || due(a) - due(b) || a.jobCardNumber.localeCompare(b.jobCardNumber))
  const total = rows.length
  return { data: rows.slice((q.page - 1) * q.limit, q.page * q.limit), total }
}

/**
 * GET /stage-tabs — the stages on the routes of open orders, cutting first
 * and then in the process master's order, each with how many job cards have
 * work there now and how many transfers wait to be counted in: the tabs of
 * the production stages screen.
 */
export async function stageTabs(db: Db) {
  const rows = await stageRows(db, {})
  const tabs = new Map<string, { operationId: string; name: string; stage: Stage; sortOrder: number; sequence: number; sheets: number; active: number; toCountIn: number }>()
  for (const r of rows) {
    const t = tabs.get(r.step.operationId) ?? { operationId: r.step.operationId, name: r.step.name, stage: r.stage, sortOrder: r.step.sortOrder, sequence: r.step.sequence, sheets: 0, active: 0, toCountIn: 0 }
    t.sheets += 1
    if (r.active) t.active += 1
    t.toCountIn += r.toCountIn
    t.sequence = Math.min(t.sequence, r.step.sequence)
    tabs.set(r.step.operationId, t)
  }
  return [...tabs.values()].sort(
    (a, b) => Number(b.stage === 'CUTTING') - Number(a.stage === 'CUTTING') || a.sortOrder - b.sortOrder || a.sequence - b.sequence || a.name.localeCompare(b.name),
  )
}

// ─── One job card, for its sheets ─────────────────────────────

/**
 * Everything a job card's sheets show: its header, its order's stages with
 * the card's own figures (in all, and size by size), its bundles and where
 * they are, its transfers, its cutting contractors' issues, outside work, the
 * entries line by line for the sheets' logs, and whether the order's
 * materials have been issued — cutting waits for that.
 */
export async function jobCardDetail(db: Db, id: string) {
  const card = await db.jobCard.findUnique({
    where: { id },
    select: {
      id: true,
      jobCardNumber: true,
      moId: true,
      moLineId: true,
      orderNo: true,
      projectId: true,
      description: true,
      fabricQuality: true,
      designNo: true,
      lotNo: true,
      meters: true,
      average: true,
      ratio: true,
      notes: true,
      createdAt: true,
      updatedAt: true,
      mo: { select: { plannedEndDate: true, so: { select: { soNumber: true, customerPORef: true, reference: true, customer: { select: { name: true } } } } } },
    },
  })
  if (!card) throw new AppError('Work card not found', 404, 'NOT_FOUND')

  const [flow, cuttings, bySize, log, requisitions, sizeChanges] = await Promise.all([
    flowSummary(db, card.moId, { moLineId: card.moLineId, jobCardId: card.id }),
    // The cutting sheet's lays: not an opening cut record, which only ties opening pieces to the order.
    db.cuttingOrder.findMany({
      where: { moLineId: card.moLineId, isOpening: false },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        cutOrderNumber: true,
        // Laid with other colours of the order (docs/16 §23): the lay's number.
        layGroup: true,
        rollsRecorded: true,
        // A batch received against an issue to a cutting contractor: the issue (23 Dec 2026).
        receiptOfId: true,
        cutDate: true,
        updatedAt: true,
        status: true,
        cutterName: true,
        lotNo: true,
        ratio: true,
        noOfLayers: true,
        fabricIssued: true,
        fabricUsed: true,
        wastage: true,
        bundleSize: true,
        plannedPieces: true,
        actualPieces: true,
        plannedBreakup: true,
        sizeBreakup: true,
        notes: true,
        fabricItem: { select: { id: true, code: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
        createdBy: { select: { name: true } },
        _count: { select: { bundles: { where: { parentId: null } } } },
      },
    }),
    ledgerBy(db, { moLineId: card.moLineId }, 'sizeId'),
    db.wipEntry.findMany({
      where: { moLineId: card.moLineId, eventType: { not: 'REVERSAL' }, event: { reversedAt: null } },
      orderBy: { createdAt: 'asc' },
      select: {
        stepId: true,
        bundleId: true,
        sizeId: true,
        bucket: true,
        qty: true,
        vendorId: true,
        eventType: true,
        event: {
          select: {
            id: true,
            eventDate: true,
            personName: true,
            ...CONTRACTOR_SELECT,
            reason: true,
            data: true,
            washLot: { select: { code: true } },
            transfer: { select: { transferNumber: true } },
            cuttingOrder: { select: { cutOrderNumber: true } },
            jobWorkOrder: { select: { orderNumber: true } },
            fgReceipt: { select: { fgrNumber: true } },
            createdBy: { select: { name: true } },
          },
        },
      },
    }),
    db.materialRequisition.findMany({
      where: { moId: card.moId },
      orderBy: { createdAt: 'asc' },
      select: { id: true, mrNumber: true, status: true, issuedAt: true, closedAt: true, department: { select: { name: true } }, lines: { select: { issuedQty: true } } },
    }),
    sizeChangeHistory(db, { moLineId: card.moLineId }),
  ])

  const line = flow.lines[0]
  const sizeFigures = sizeFiguresOf(flow.steps as FigureStep[], line?.sizes ?? [], bySize)
  const issued = requisitions.some((r) => r.lines.some((l) => Number(l.issuedQty) > 0))
  // Cut the old way, from the order's own Cutting, before it had stages: the order carries on without them.
  const cutWithoutStages = flow.steps.length
    ? []
    : (await db.cuttingOrder.findMany({ where: { moId: card.moId, status: { not: 'CANCELLED' }, bundles: { none: {} } }, select: { cutOrderNumber: true }, orderBy: { createdAt: 'asc' } })).map((c) => c.cutOrderNumber)

  return {
    ...flow,
    cutWithoutStages,
    /** Size changes made on this card at stitching, newest first. */
    sizeChanges,
    card: {
      ...card,
      meters: card.meters == null ? null : Number(card.meters),
      average: card.average == null ? null : Number(card.average),
      so: card.mo.so,
      due: card.mo.plannedEndDate,
    },
    line,
    sizeFigures,
    cuttings,
    /** Fabric given to its cutting contractors, used, wasted and left over. */
    fabric: fabricRecord(cuttings),
    log: log.map((e) => ({
      eventId: e.event.id,
      type: e.eventType,
      date: e.event.eventDate,
      person: e.event.personName,
      // The contractor, "planned, not confirmed" when nobody named them (docs/16 R23).
      contractor: contractorLabel(e.event),
      by: e.event.createdBy.name,
      reason: e.event.reason,
      // The process's fields as they read when saved (docs/16 R31).
      fields: dataWords(e.event.data),
      document: e.event.transfer?.transferNumber ?? e.event.washLot?.code ?? e.event.cuttingOrder?.cutOrderNumber ?? e.event.jobWorkOrder?.orderNumber ?? e.event.fgReceipt?.fgrNumber ?? null,
      stepId: e.stepId,
      bundleId: e.bundleId,
      sizeId: e.sizeId,
      bucket: e.bucket,
      qty: e.qty,
      vendorId: e.vendorId,
    })),
    materials: {
      issued,
      requisitions: requisitions.map((r) => ({
        id: r.id,
        mrNumber: r.mrNumber,
        status: r.status,
        department: r.department.name,
        issued: r.lines.some((l) => Number(l.issuedQty) > 0),
        closed: !!r.closedAt,
      })),
    },
  }
}
