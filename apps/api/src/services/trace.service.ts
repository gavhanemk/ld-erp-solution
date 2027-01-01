import { normaliseBuyerBarcode } from '@ld-erp/shared'
import { prisma, type Prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { customerBarcodeSteps } from './buyerBarcodeSteps'
import { cartonSteps, movePieces, packingListSteps } from './cartonSteps'
import { cartonCodeCandidates } from './sticker/resolve'
import { normaliseGarmentCode } from './garment.service'
import { stepFigures, type FigureStep } from './floor.service'
import { netSizeChanges, sizeChangeHistory } from './sizeChanges.service'
import type { garmentDetail } from '../routes/garments.routes'
import { ITEM_SHADE, itemShadeText } from '../lib/fabric'
import { scanWhere } from './package.service'
import { rollChangesInWords, rollPlace } from './purchaseRolls.service'
import { CONTRACTOR_SELECT, contractorLabel } from './sticker/floorCapture'
import { BACK_REF, BY_COUNT_EVENT, BY_COUNT_REF, CANCELLED_REF, JOB_WORK_OUT_REF, MADE_INTO_EVENT, REOPEN_REF, REWORK_HOLD_REF, SENT_ON_BY_COUNT_REF, UNUSED_REF } from './jobWork/rollsBack.service'
import { ISSUE_REF } from './sticker/custody.service'
import { movementDocs } from './movementDocs.service'

/*
 * Track & trace: one place to look anything up — a garment by its tag, an
 * order, a style or a customer — and see its whole story, from the order
 * being booked to the piece leaving on a challan and being billed, every step
 * dated, timed and signed. It only reads; nothing here changes anything.
 */

/** Which part of the journey a step belongs to, for its colour and icon on the screen. */
export type Phase = 'order' | 'material' | 'purchase' | 'cutting' | 'production' | 'qc' | 'store' | 'tag' | 'despatch' | 'return'

export interface Step {
  at: Date
  phase: Phase
  title: string
  detail?: string | null
  ref?: string | null
  by?: string | null
  /** Undone afterwards: shown, but greyed out. */
  undone?: boolean
  /**
   * A detail rather than a step of the journey — counted in, worked on, an
   * approval, a reprint. Left out of the plain history; "Every step" shows it.
   */
  minor?: boolean
}

const byTime = (a: Step, b: Step) => a.at.getTime() - b.at.getTime()
const n = (v: unknown) => Number(v ?? 0)
/** MO-2627-0001-B003 → B003. */
const shortBundle = (code: string) => code.split('-').pop() ?? code
/** "1 pc", "20 pcs". */
const pcsOf = (v: number) => `${v} ${v === 1 ? 'pc' : 'pcs'}`
const day = (d: Date) => d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })

// ── Search ──────────────────────────────────────────────────────────────────

export interface Hit {
  kind: 'GARMENT' | 'SO' | 'MO' | 'CUSTOMER' | 'STYLE' | 'PACKAGE' | 'BUNDLE' | 'LAY' | 'ITEM'
  id: string
  title: string
  sub: string
}

/**
 * Everything a few letters could mean: a tag, an order (by our number, the
 * buyer's PO, a challan or a receipt on it), a customer or a style.
 */
export async function search(raw: string): Promise<Hit[]> {
  const q = raw.trim()
  if (q.length < 2) return []
  const like = { contains: q, mode: 'insensitive' as const }
  const digits = q.replace(/^0+/, '')
  // A piece's code, whole or its start (LDCM-SH-2701-BL-M finds that product's pieces); digits find a serial.
  const tidy = normaliseGarmentCode(q)
  const readable = /^[A-Z0-9]{1,8}-[A-Z0-9-]{3,}$/.test(tidy) ? tidy : ''

  const [garments, sos, mos, challans, lists, cartonHits, receipts, customers, styles, items, packages, bundles, lays, buyers, jwChallans, jwReceipts] = await Promise.all([
    readable || /^\d{3,}$/.test(digits)
      ? prisma.garment.findMany({
          where: readable ? { code: { startsWith: readable } } : { code: { endsWith: digits } },
          select: { code: true, status: true, size: { select: { code: true } }, item: { select: { name: true, color: true } } },
          orderBy: { code: 'asc' },
          take: 5,
        })
      : [],
    prisma.salesOrder.findMany({
      where: { OR: [{ soNumber: like }, { customerPORef: like }] },
      select: { id: true, soNumber: true, customerPORef: true, status: true, customer: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: 5,
    }),
    prisma.manufacturingOrder.findMany({
      // An opening order by the old order reference it came in with, too.
      where: { OR: [{ moNumber: like }, { openingRef: like }], deletedAt: null },
      select: { id: true, moNumber: true, openingRef: true, status: true, so: { select: { customer: { select: { name: true } } } }, lines: { select: { style: { select: { code: true } }, color: true }, take: 2 } },
      orderBy: { createdAt: 'desc' },
      take: 5,
    }),
    prisma.deliveryChallan.findMany({
      where: { dcNumber: like },
      select: { dcNumber: true, soId: true, so: { select: { soNumber: true, customer: { select: { name: true } } } } },
      take: 3,
    }),
    // A packing list or a carton by its number (barcodes Phase 5): each opens its order, where its steps are.
    q.length >= 3
      ? prisma.packingList.findMany({
          where: { plNumber: like, soId: { not: null } },
          select: { plNumber: true, status: true, soId: true, dc: { select: { dcNumber: true } }, so: { select: { soNumber: true, customer: { select: { name: true } } } } },
          orderBy: { plNumber: 'desc' },
          take: 3,
        })
      : [],
    q.length >= 3
      ? prisma.fgCarton.findMany({
          where: { code: { in: cartonCodeCandidates(q) }, soId: { not: null } },
          select: { code: true, soId: true, so: { select: { soNumber: true, customer: { select: { name: true } } } } },
          take: 3,
        })
      : [],
    prisma.finishedGoodsReceipt.findMany({
      where: { fgrNumber: like, moId: { not: null } },
      select: { fgrNumber: true, moId: true, mo: { select: { moNumber: true } } },
      take: 3,
    }),
    prisma.customer.findMany({
      where: { OR: [{ name: like }, { code: like }], salesOrders: { some: {} } },
      select: { id: true, name: true, code: true, billingCity: true },
      take: 5,
    }),
    prisma.style.findMany({
      where: { OR: [{ code: like }, { name: like }] },
      select: { id: true, code: true, name: true },
      take: 5,
    }),
    // An item by its code (its SKU) or name — raw material, semi-finished or finished.
    prisma.item.findMany({
      where: { OR: [{ code: like }, { name: like }] },
      select: { id: true, code: true, name: true, color: true, size: true, category: { select: { name: true } } },
      orderBy: { code: 'asc' },
      take: 5,
    }),
    // A sticker or roll (10 Dec 2026): by its PK code, a roll's key, or every one of a lot.
    packageHits(q),
    // A bundle or a lay by its code (docs/16 Phase 1): opens its floor story.
    q.length >= 3
      ? prisma.productionBundle.findMany({
          where: { code: { contains: q, mode: 'insensitive' } },
          select: { code: true, qty: true, size: { select: { code: true } }, moLine: { select: { color: true, style: { select: { code: true } } } } },
          orderBy: { code: 'asc' },
          take: 5,
        })
      : [],
    q.length >= 3
      ? prisma.cuttingOrder.findMany({
          // A lay: an opening cut record is none (its bundles' opening steps tell the story).
          where: { cutOrderNumber: { contains: q, mode: 'insensitive' }, isOpening: false },
          select: { cutOrderNumber: true, cutterName: true, mo: { select: { moNumber: true } } },
          orderBy: { cutOrderNumber: 'asc' },
          take: 5,
        })
      : [],
    // A customer's own barcode (buyer_barcodes, 23 Dec 2026), whole or its start: it opens our item.
    q.length >= 4
      ? prisma.buyerBarcode.findMany({
          where: { barcode: { startsWith: normaliseBuyerBarcode(q) } },
          select: { itemId: true, barcode: true, customer: { select: { name: true } }, item: { select: { code: true } }, size: { select: { code: true } } },
          orderBy: { barcode: 'asc' },
          take: 5,
        })
      : [],
    // A Job Work Out challan, or a receipt against one, by its number (job work Parts 3–4): it opens
    // the order it was made for, whose Job Work tab holds it. One made for no order has no story here.
    q.length >= 3
      ? prisma.jobWorkChallan.findMany({
          where: { challanNumber: like, OR: [{ moId: { not: null } }, { soId: { not: null } }] },
          select: { challanNumber: true, status: true, moId: true, soId: true, process: true, jobWorker: { select: { name: true } }, mo: { select: { moNumber: true } }, so: { select: { soNumber: true } } },
          orderBy: { challanNumber: 'desc' },
          take: 5,
        })
      : [],
    q.length >= 3
      ? prisma.jobWorkReturn.findMany({
          where: { OR: [{ returnNumber: like }, { receiveNumber: like }], challan: { OR: [{ moId: { not: null } }, { soId: { not: null } }] } },
          select: {
            returnNumber: true,
            receiveNumber: true,
            cancelledAt: true,
            _count: { select: { pieces: true } },
            challan: { select: { challanNumber: true, moId: true, soId: true, jobWorker: { select: { name: true } }, mo: { select: { moNumber: true } }, so: { select: { soNumber: true } } } },
          },
          orderBy: { returnNumber: 'desc' },
          take: 5,
        })
      : [],
  ])

  return [
    ...garments.map((g) => ({
      kind: 'GARMENT' as const,
      id: g.code,
      title: g.code,
      sub: `${g.item.name}${g.item.color ? ` · ${g.item.color}` : ''}${g.size ? ` · size ${g.size.code}` : ''}`,
    })),
    ...sos.map((s) => ({ kind: 'SO' as const, id: s.id, title: s.soNumber, sub: [s.customer.name, s.customerPORef ? `PO ${s.customerPORef}` : null].filter(Boolean).join(' · ') })),
    ...challans.map((c) => ({ kind: 'SO' as const, id: c.soId, title: c.dcNumber, sub: `Challan on ${c.so.soNumber} · ${c.so.customer.name}` })),
    ...lists.map((l) => ({
      kind: 'SO' as const,
      id: l.soId!,
      title: l.plNumber,
      sub: `Packing list on ${l.dc.dcNumber} · ${l.so?.soNumber ?? ''} · ${l.so?.customer.name ?? ''}${l.status === 'CANCELLED' ? ' · cancelled' : ''}`,
    })),
    ...cartonHits.map((c) => ({ kind: 'SO' as const, id: c.soId!, title: c.code, sub: `Carton on ${c.so?.soNumber ?? ''} · ${c.so?.customer.name ?? ''}` })),
    ...mos.map((m) => ({
      kind: 'MO' as const,
      id: m.id,
      title: m.moNumber,
      sub: [m.openingRef ? `old ref ${m.openingRef}` : null, m.so?.customer.name ?? 'For stock', ...m.lines.map((l) => `${l.style.code} ${l.color}`)].filter(Boolean).join(' · '),
    })),
    ...receipts.map((r) => ({ kind: 'MO' as const, id: r.moId!, title: r.fgrNumber, sub: `Finished goods in for ${r.mo?.moNumber ?? 'an order'}` })),
    ...jwChallans.map((c) => ({
      kind: c.moId ? ('MO' as const) : ('SO' as const),
      id: (c.moId ?? c.soId)!,
      title: c.challanNumber,
      sub: [`Job Work Out to ${c.jobWorker.name}`, c.process, `on ${c.mo?.moNumber ?? c.so?.soNumber ?? ''}`, c.status === 'CANCELLED' ? 'cancelled' : null].filter(Boolean).join(' · '),
    })),
    // One receive makes one receipt per challan it settles, all under one receive number: each shows once.
    ...jwReceipts
      .filter((r, i, all) => !r.receiveNumber || !r.receiveNumber.toLowerCase().includes(q.toLowerCase()) || all.findIndex((x) => x.receiveNumber === r.receiveNumber) === i)
      .map((r) => {
        const byReceive = !!r.receiveNumber && r.receiveNumber.toLowerCase().includes(q.toLowerCase()) && !r.returnNumber.toLowerCase().includes(q.toLowerCase())
        return {
          kind: r.challan.moId ? ('MO' as const) : ('SO' as const),
          id: (r.challan.moId ?? r.challan.soId)!,
          title: byReceive ? r.receiveNumber! : r.returnNumber,
          sub: [
            `${r._count.pieces > 0 ? 'Garments back' : 'Back'} from ${r.challan.jobWorker.name}`,
            `against ${r.challan.challanNumber}`,
            `on ${r.challan.mo?.moNumber ?? r.challan.so?.soNumber ?? ''}`,
            r.cancelledAt ? 'cancelled' : null,
          ]
            .filter(Boolean)
            .join(' · '),
        }
      }),
    ...customers.map((c) => ({ kind: 'CUSTOMER' as const, id: c.id, title: c.name, sub: [c.code, c.billingCity].filter(Boolean).join(' · ') })),
    ...styles.map((s) => ({ kind: 'STYLE' as const, id: s.id, title: s.code, sub: s.name })),
    ...items.map((i) => ({
      kind: 'ITEM' as const,
      id: i.id,
      title: i.code,
      sub: [i.name, i.color, i.size ? `size ${i.size}` : null, i.category.name].filter(Boolean).join(' · '),
    })),
    ...buyers.map((b) => ({
      kind: 'ITEM' as const,
      id: b.itemId,
      title: `${b.barcode} · ${b.customer.name}`,
      sub: [`Customer barcode for ${b.item.code}`, b.size ? `size ${b.size.code}` : null].filter(Boolean).join(' · '),
    })),
    ...packages,
    ...bundles.map((b) => ({ kind: 'BUNDLE' as const, id: b.code, title: b.code, sub: [b.moLine.style.code, b.moLine.color, b.size ? `size ${b.size.code}` : null, pcsOf(b.qty)].filter(Boolean).join(' · ') })),
    ...lays.map((c) => ({ kind: 'LAY' as const, id: c.cutOrderNumber, title: c.cutOrderNumber, sub: [`Lay on ${c.mo.moNumber}`, c.cutterName].filter(Boolean).join(' · ') })),
  ]
}

/** Stickers a search names: its PK code or a roll's key (as scanning reads them), or every sticker of a lot. */
async function packageHits(q: string): Promise<Hit[]> {
  const select = {
    id: true,
    code: true,
    status: true,
    lotNo: true,
    item: { select: { name: true } },
    grnRoll: { select: { rollNo: true, line: { select: { lot: { select: { rollCount: true, nextRollNo: true } } } } } },
  } as const
  const [scanned, ofLot] = await Promise.all([
    prisma.stockPackage.findMany({ where: await scanWhere(prisma, q), select, take: 5 }),
    q.length >= 6 ? prisma.stockPackage.findMany({ where: { lotNo: { equals: q, mode: 'insensitive' }, status: { not: 'VOID' } }, select, orderBy: { code: 'asc' }, take: 60 }) : [],
  ])
  const seen = new Set<string>()
  return [...scanned, ...ofLot]
    .filter((p) => !seen.has(p.id) && seen.add(p.id))
    .map((p) => ({
      kind: 'PACKAGE' as const,
      id: p.id,
      title: p.code,
      sub: [
        p.item.name,
        p.grnRoll ? rollWords(rollPlace(p.grnRoll.rollNo, p.grnRoll.line.lot)) : null,
        p.lotNo ? `Lot ${p.lotNo}` : null,
        p.status !== 'IN_STOCK' ? (PACKAGE_STATUS[p.status] ?? p.status) : null,
      ]
        .filter(Boolean)
        .join(' · '),
    }))
}

/** "Roll 2 of 3", or "Roll 6 · 5 in lot" once a number has been retired. */
const rollWords = (r: { no: number; of: number | null; inLot: number | null }) =>
  r.of ? `Roll ${r.no} of ${r.of}` : r.inLot ? `Roll ${r.no} · ${r.inLot} in lot` : `Roll ${r.no}`

export const PACKAGE_STATUS: Record<string, string> = {
  IN_STOCK: 'In store',
  ON_FLOOR: 'On the floor',
  EMPTY: 'Used up',
  SPLIT: 'Cut into pieces',
  VOID: 'Sticker withdrawn',
  MERGED: 'Put into another package',
}

/** Each kind of package move, as a step of its story. */
const PACKAGE_MOVE: Record<string, { phase: Phase; title: string; minor?: boolean }> = {
  CREATED: { phase: 'tag', title: 'Sticker made' },
  ISSUED: { phase: 'material', title: 'Issued' },
  TRANSFERRED: { phase: 'store', title: 'Moved to another store' },
  SPLIT: { phase: 'store', title: 'Cut into pieces' },
  SPLIT_FROM: { phase: 'store', title: 'Cut from another sticker' },
  CORRECTED: { phase: 'store', title: 'Quantity corrected' },
  VOIDED: { phase: 'tag', title: 'Sticker withdrawn' },
  RACKED: { phase: 'store', title: 'Put on a rack', minor: true },
  PRINTED: { phase: 'tag', title: 'Printed again', minor: true },
  RELEASED: { phase: 'qc', title: 'Released from hold' },
  MERGED_INTO: { phase: 'store', title: 'Put into another package' },
  MERGED_FROM: { phase: 'store', title: 'Made from other packages' },
  EARMARKED: { phase: 'store', title: 'Brand share changed', minor: true },
  EDITED: { phase: 'tag', title: 'Details corrected', minor: true },
  // Off the rack on the floor (docs/16 Phase 2).
  HANDED_OVER: { phase: 'material', title: 'Handed over' },
  COUNTED_IN: { phase: 'material', title: 'Counted in' },
  CONSUMED: { phase: 'cutting', title: 'Laid on a lay' },
  LOSS: { phase: 'cutting', title: 'Lost' },
  RETURNED: { phase: 'return', title: 'Back in a store' },
}

type PackageMoveRow = { type: string; qty: unknown; notes: string | null; referenceType: string | null; referenceId: string | null; referenceNumber: string | null }
type JobWorkDocs = {
  challans: Map<string, { number: string; worker: string; onward: boolean; rework: boolean; cancelled: boolean }>
  receipts: Map<string, { number: string; worker: string; cancelled: boolean }>
  inspections: Map<string, { number: string; cancelled: boolean }>
}

/** The job-work documents a sticker's moves name: challans, receipts, inspections — with who and whether since cancelled. */
async function jobWorkDocsOf(moves: PackageMoveRow[]): Promise<JobWorkDocs> {
  const ids = (refs: string[]) => [...new Set(moves.filter((m) => m.referenceId && refs.includes(m.referenceType ?? '')).map((m) => m.referenceId!))]
  const challanIds = ids([JOB_WORK_OUT_REF, 'JOB_WORK_CHALLAN_CANCELLED', SENT_ON_BY_COUNT_REF, CANCELLED_REF])
  const receiptIds = ids([BACK_REF, UNUSED_REF, BY_COUNT_REF, REOPEN_REF, CANCELLED_REF])
  const inspectionIds = ids(['JOB_WORK_INSPECTION', 'JOB_WORK_INSPECTION_CANCELLED', REWORK_HOLD_REF])
  const [challans, receipts, inspections] = await Promise.all([
    challanIds.length
      ? prisma.jobWorkChallan.findMany({ where: { id: { in: challanIds } }, select: { id: true, challanNumber: true, status: true, purpose: true, fromJobWorkerId: true, jobWorker: { select: { name: true } } } })
      : [],
    receiptIds.length
      ? prisma.jobWorkReturn.findMany({ where: { id: { in: receiptIds } }, select: { id: true, returnNumber: true, cancelledAt: true, challan: { select: { jobWorker: { select: { name: true } } } } } })
      : [],
    inspectionIds.length ? prisma.jobWorkInspection.findMany({ where: { id: { in: inspectionIds } }, select: { id: true, inspectionNumber: true, cancelledAt: true } }) : [],
  ])
  return {
    challans: new Map(challans.map((c) => [c.id, { number: c.challanNumber, worker: c.jobWorker.name, onward: !!c.fromJobWorkerId, rework: c.purpose === 'REWORK', cancelled: c.status === 'CANCELLED' }])),
    receipts: new Map(receipts.map((r) => [r.id, { number: r.returnNumber, worker: r.challan.jobWorker.name, cancelled: !!r.cancelledAt }])),
    inspections: new Map(inspections.map((q) => [q.id, { number: q.inspectionNumber, cancelled: !!q.cancelledAt }])),
  }
}

/**
 * A job-work move in words, by the document behind it (docs/15 §24 B9): sent,
 * back, inspected, held for rework, used or lost at the job worker, closed by
 * count — greyed once that document was cancelled. Null: worded as any move.
 */
function jobWorkWords(m: PackageMoveRow, docs: JobWorkDocs): { phase: Phase; title: string; undone?: boolean } | null {
  const id = m.referenceId
  if (!id) return null
  const ch = docs.challans.get(id)
  const rc = docs.receipts.get(id)
  const q = docs.inspections.get(id)
  const after = (m.notes ?? '').split(': ').slice(1).join(': ')
  switch (m.referenceType) {
    case JOB_WORK_OUT_REF:
      if (!ch || m.type !== 'TRANSFERRED' || Number(m.qty) <= 0) return null
      return { phase: 'material', title: `${ch.rework ? 'Sent again for rework to' : ch.onward ? 'Sent on to' : 'Sent to'} ${ch.worker} on ${ch.number}`, undone: ch.cancelled }
    case 'JOB_WORK_CHALLAN_CANCELLED':
      return ch ? { phase: 'store', title: `${ch.number} cancelled: back from ${ch.worker}` } : null
    case BACK_REF:
    case UNUSED_REF:
      if (!rc) return null
      if (m.type === 'RETURNED') return { phase: 'return', title: `Back${m.referenceType === UNUSED_REF ? ' unused' : ''} from ${rc.worker} on ${rc.number}`, undone: rc.cancelled }
      // Part of the roll back (cut off as a new sticker), the rest still there on this one.
      if (m.type === 'TRANSFERRED' && Number(m.qty) < 0) return { phase: 'return', title: `Part back${m.referenceType === UNUSED_REF ? ' unused' : ''} from ${rc.worker} on ${rc.number}`, undone: rc.cancelled }
      if (m.type === 'CONSUMED') return { phase: 'production', title: `Used at ${rc.worker}`, undone: rc.cancelled }
      if (m.type === 'LOSS') return { phase: 'production', title: `Lost at ${rc.worker}`, undone: rc.cancelled }
      if (m.type === 'VOIDED') return { phase: 'tag', title: `Withdrawn: ${rc.number} cancelled` }
      if (m.type === 'EDITED' && /label is on another roll/.test(m.notes ?? '')) return { phase: 'tag', title: 'Its label is on another roll: reprint when it comes back', undone: rc.cancelled }
      return null
    case BY_COUNT_REF:
      return rc ? { phase: 'return', title: `Closed by count on ${rc.number}`, undone: rc.cancelled } : null
    case SENT_ON_BY_COUNT_REF:
      return ch ? { phase: 'material', title: `Closed by count: sent on to ${ch.worker} on ${ch.number}`, undone: ch.cancelled } : null
    case REOPEN_REF:
      return rc ? { phase: 'return', title: `Found after all on ${rc.number}: open again`, undone: rc.cancelled } : null
    case CANCELLED_REF: {
      const doc = rc?.number ?? ch?.number
      if (!doc) return null
      return { phase: 'store', title: m.type === 'ISSUED' ? `Taken out: ${doc} cancelled` : `${doc} cancelled: back as it was` }
    }
    case 'JOB_WORK_INSPECTION':
      return q ? { phase: 'qc', title: `Inspected on ${q.number}${after ? `: ${after}` : ''}`, undone: q.cancelled } : null
    case REWORK_HOLD_REF:
      return q ? { phase: 'qc', title: `Held for rework on ${q.number}`, undone: q.cancelled } : null
    case 'JOB_WORK_INSPECTION_CANCELLED':
      return q ? { phase: 'qc', title: `${q.number} cancelled: back to inspect` } : null
    default:
      return null
  }
}

/**
 * One sticker's whole story (10 Dec 2026): where it came in — a purchase
 * receipt with its lot, roll and shade lot, or wherever else — then every move
 * of the package, its printing, and changes to its roll's details.
 */
export async function packageTrace(id: string) {
  const pkg = await prisma.stockPackage.findUnique({
    where: { id },
    select: {
      id: true,
      code: true,
      status: true,
      qty: true,
      initialQty: true,
      lotNo: true,
      rack: true,
      packType: true,
      printCount: true,
      lastPrintedAt: true,
      sourceType: true,
      sourceRef: true,
      grnLineId: true,
      createdAt: true,
      item: { select: { code: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
      warehouse: { select: { name: true } },
      parent: { select: { id: true, code: true } },
      grnRoll: {
        select: {
          rollNo: true,
          rollKey: true,
          note: true,
          id: true,
          line: { select: { grnId: true, lot: { select: { lotNumber: true, rollCount: true, nextRollNo: true } } } },
        },
      },
      moves: { orderBy: { createdAt: 'asc' }, include: { createdBy: { select: { name: true } } } },
    },
  })
  if (!pkg) throw new AppError('That sticker does not exist', 404, 'NOT_FOUND')
  const unit = pkg.item.uom?.symbol ?? ''
  const place = pkg.grnRoll ? rollPlace(pkg.grnRoll.rollNo, pkg.grnRoll.line.lot) : null
  const roll = pkg.grnRoll
    ? {
        id: pkg.grnRoll.id,
        rollNo: pkg.grnRoll.rollNo,
        of: place?.of ?? null,
        inLot: place?.inLot ?? null,
        rollKey: pkg.grnRoll.rollKey,
        lot: pkg.grnRoll.line.lot?.lotNumber ?? pkg.lotNo,
        note: pkg.grnRoll.note,
        grnId: pkg.grnRoll.line.grnId,
      }
    : null
  const steps: Step[] = []

  // Where it came in.
  const line = pkg.grnLineId
    ? await prisma.gRNLine.findUnique({
        where: { id: pkg.grnLineId },
        // The receipt's own supplier, and the PO this line came on (a Book GRN receipt has several, 11 Dec 2026).
        select: {
          poLine: { select: { po: { select: { poNumber: true } } } },
          grn: { select: { id: true, grnNumber: true, createdAt: true, createdBy: { select: { name: true } }, po: { select: { poNumber: true } }, supplier: { select: { name: true } } } },
        },
      })
    : null
  if (line) {
    steps.push({
      at: line.grn.createdAt,
      phase: 'purchase',
      title: `Received on ${line.grn.grnNumber}`,
      detail: [
        line.grn.supplier?.name,
        // single PO only: the line's own PO first; the receipt's only for a line that names none
        (line.poLine?.po ?? line.grn.po) ? `PO ${(line.poLine?.po ?? line.grn.po)!.poNumber}` : null,
        pkg.lotNo ? `Lot ${pkg.lotNo}` : null,
        roll ? rollWords({ no: roll.rollNo, of: roll.of, inLot: roll.inLot }) : null,
      ]
        .filter(Boolean)
        .join(' · '),
      ref: line.grn.grnNumber,
      by: line.grn.createdBy?.name ?? null,
    })
  } else {
    steps.push({
      at: pkg.createdAt,
      phase: pkg.sourceType === 'CUSTOMER_GRN' ? 'material' : 'store',
      title: pkg.parent ? `Cut from ${pkg.parent.code}` : `Came in on ${pkg.sourceRef ?? pkg.sourceType.replace(/_/g, ' ').toLowerCase()}`,
      detail: pkg.lotNo ? `Lot ${pkg.lotNo}` : null,
      ref: pkg.sourceRef,
    })
  }

  // Every move of the package; job work worded by its document (docs/15 §24 B9).
  const jw = await jobWorkDocsOf(pkg.moves)
  for (const m of pkg.moves) {
    const kind = PACKAGE_MOVE[m.type] ?? { phase: 'store' as Phase, title: m.type }
    const words = jobWorkWords(m, jw)
    // Back from a job worker: what came back on it (the sticker's new balance), not the change.
    const qty = words && m.type === 'RETURNED' && m.balanceAfter != null ? Math.abs(Number(m.balanceAfter)) : Math.abs(Number(m.qty))
    steps.push({
      at: m.createdAt,
      phase: words?.phase ?? kind.phase,
      title: words?.title ?? kind.title,
      detail: [qty ? `${qty.toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${unit}` : null, m.notes].filter(Boolean).join(' · ') || null,
      ref: m.referenceNumber,
      by: m.createdBy?.name ?? null,
      minor: words ? false : kind.minor,
      undone: words?.undone || undefined,
    })
  }
  // What came back from job work: made from a roll, or by count on a challan line; and a roll made into another.
  const links = await prisma.traceLink.findMany({
    where: { eventType: { in: [BY_COUNT_EVENT, MADE_INTO_EVENT] }, OR: [{ childKind: 'PACKAGE', childCode: pkg.code }, { parentKind: 'PACKAGE', parentCode: pkg.code }] },
    select: { parentKind: true, parentCode: true, childCode: true, qty: true, uom: true, eventType: true, reversedAt: true, createdAt: true },
  })
  for (const l of links) {
    const many = `${Number(l.qty).toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${l.uom}`
    const title =
      l.childCode === pkg.code ? (l.eventType === BY_COUNT_EVENT ? `Came back by count on ${l.parentCode}` : `Made from ${l.parentCode}`) : `Made into ${l.childCode}`
    steps.push({ at: l.createdAt, phase: 'return', title, detail: many, ref: l.childCode === pkg.code ? l.parentCode : l.childCode, undone: !!l.reversedAt || undefined })
  }
  // Its first print (later ones are moves of their own).
  if (pkg.lastPrintedAt && !pkg.moves.some((m) => m.type === 'PRINTED')) {
    steps.push({ at: pkg.lastPrintedAt, phase: 'tag', title: 'Sticker printed', ref: pkg.code })
  }

  // Its roll's details, changed in Roll details.
  if (roll) {
    const logs = await prisma.auditLog.findMany({
      where: { entityType: 'GRNRoll', entityId: roll.grnId },
      select: { before: true, after: true, createdAt: true, user: { select: { name: true } } },
      orderBy: { createdAt: 'asc' },
    })
    type Snap = { rolls?: Array<{ id?: string; rollNo: number; note?: string | null }> }
    // This roll by its id: another item on the same receipt has a roll of the same number.
    const mine = (r: { id?: string; rollNo: number }) => (r.id ? r.id === roll.id : r.rollNo === roll.rollNo)
    for (const log of logs) {
      const now = ((log.after as Snap | null)?.rolls ?? []).find(mine)
      if (!now) continue
      const was = ((log.before as Snap | null)?.rolls ?? []).find(mine) ?? { note: null }
      const words = rollChangesInWords([{ rollNo: roll.rollNo, before: was, after: now }])
      // A change before 10 Dec to a design no. or shade lot alone: those are no longer shown.
      if (!words) continue
      steps.push({
        at: log.createdAt,
        phase: 'purchase',
        title: 'Roll details changed',
        detail: words,
        by: log.user?.name ?? null,
      })
    }
  }

  return {
    package: {
      id: pkg.id,
      code: pkg.code,
      status: pkg.status,
      qty: Number(pkg.qty),
      initialQty: Number(pkg.initialQty),
      unit,
      packType: pkg.packType,
      lotNo: pkg.lotNo,
      rack: pkg.rack,
      store: pkg.warehouse.name,
      item: { code: pkg.item.code, name: pkg.item.name, shade: itemShadeText(pkg.item) },
    },
    roll,
    steps: steps.sort(byTime),
  }
}

// ── One garment ─────────────────────────────────────────────────────────────

/** Tag events that are bookkeeping rather than a step of the piece's journey. */
const MINOR_TAG_EVENTS = new Set(['UNPACKED', 'ON_CHALLAN', 'OFF_CHALLAN', 'SCRAP_REFUSED'])

const TAG_EVENT: Record<string, { phase: Phase; title: string }> = {
  TAGGED: { phase: 'tag', title: 'Tag made for this piece' },
  PACKED: { phase: 'store', title: 'Packed into a carton' },
  UNPACKED: { phase: 'store', title: 'Taken out of its carton' },
  ON_CHALLAN: { phase: 'despatch', title: 'Put on a delivery challan' },
  OFF_CHALLAN: { phase: 'despatch', title: 'Taken off the challan' },
  DISPATCHED: { phase: 'despatch', title: 'Despatched' },
  RETURNED: { phase: 'return', title: 'Came back from the customer' },
  TRANSFERRED: { phase: 'store', title: 'Moved to another store' },
  EARMARKED: { phase: 'store', title: 'Brand share changed: earmarked, moved between brands or released' },
  SCRAP_REQUESTED: { phase: 'return', title: 'Write-off asked for' },
  SCRAP_REFUSED: { phase: 'return', title: 'Write-off refused' },
  SCRAPPED: { phase: 'return', title: 'Written off' },
  VOIDED: { phase: 'tag', title: 'Tag withdrawn' },
}

/** A garment's whole life, from its order being booked to today. */
export async function garmentTrace(id: string, moId: string, soId: string | null, dcId: string | null, detailOf: typeof garmentDetail) {
  const [detail, g, materials, dc] = await Promise.all([detailOf(id), garmentBase(id), materialsOf([moId], soId), challanOf(dcId)])
  if (!g) throw new AppError('That garment does not exist', 404, 'NOT_FOUND')
  return assemble(detail, g, materials, dc)
}

const garmentBase = (id: string) =>
  prisma.garment.findUnique({
    where: { id },
    select: {
      moId: true,
      dcId: true,
      mo: {
        select: {
          moNumber: true,
          status: true,
          createdAt: true,
          actualStartDate: true,
          actualEndDate: true,
          createdBy: { select: { name: true } },
          so: {
            select: {
              id: true,
              soNumber: true,
              brand: { select: { name: true, type: true } },
              orderDate: true,
              deliveryDate: true,
              customerPORef: true,
              createdAt: true,
              approvedAt: true,
              createdBy: { select: { name: true } },
              approvedBy: { select: { name: true } },
              customer: { select: { id: true, name: true } },
            },
          },
        },
      },
      item: { select: { style: { select: { id: true, imageUrl: true, mrp: true } } } },
      fgReceipt: { select: { createdBy: { select: { name: true } }, warehouse: { select: { name: true } } } },
    },
  })

/** The challan a piece went on: still on the piece once despatched. */
const challanOf = (dcId: string | null) =>
  dcId
      ? prisma.deliveryChallan.findUnique({
          where: { id: dcId },
          select: {
            dcNumber: true,
            dcDate: true,
            status: true,
            dispatchedAt: true,
            deliveredAt: true,
            vehicleNumber: true,
            transporter: true,
            lrNumber: true,
            customer: { select: { name: true } },
            dispatchedBy: { select: { name: true } },
            invoices: { where: { status: { not: 'CANCELLED' } }, select: { invoiceNumber: true, invoiceDate: true, createdBy: { select: { name: true } } } },
          },
        })
      : Promise.resolve(null)

function assemble(
  detail: Awaited<ReturnType<typeof garmentDetail>>,
  g: NonNullable<Awaited<ReturnType<typeof garmentBase>>>,
  materials: Awaited<ReturnType<typeof materialsOf>>,
  dc: Awaited<ReturnType<typeof challanOf>>,
) {
  const so = g.mo.so
  const steps: Step[] = []
  if (so) {
    steps.push({
      at: so.createdAt,
      phase: 'order',
      title: `Order ${so.soNumber} booked`,
      detail: [so.customer.name, so.customerPORef ? `their PO ${so.customerPORef}` : null, so.deliveryDate ? `wanted by ${day(so.deliveryDate)}` : null].filter(Boolean).join(' · '),
      ref: so.soNumber,
      by: so.createdBy?.name,
    })
    if (so.approvedAt) steps.push({ at: so.approvedAt, phase: 'order', title: 'Order approved', ref: so.soNumber, by: so.approvedBy?.name, minor: true })
  }
  steps.push({ at: g.mo.createdAt, phase: 'order', title: `Manufacturing order ${g.mo.moNumber} raised`, ref: g.mo.moNumber, by: g.mo.createdBy?.name })
  steps.push(...materials.steps)
  // The bundle it was sewn in, through the floor. Read as a chain of
  // handovers — cut, sent from cutting to fusing, from fusing to stitching —
  // with anything that went wrong on the way. Counting in and working on a
  // bundle are kept as details, for "Every step". A piece of a bundle made by
  // a size change shows the bundle it came from up to then, named as such.
  const own = detail.bundle?.code ?? null
  for (const e of detail.production) {
    const at = new Date(e.date)
    const base = { at, ref: e.ref, by: e.by, undone: e.reversed, minor: e.reversed }
    const pcs = `${e.qty} ${e.qty === 1 ? 'pc' : 'pcs'}`
    const bundle = e.bundle ?? own
    const inBundle = bundle ? ` · bundle ${bundle}` : ''
    // Only said where it is not the piece's own bundle: the one it was made from.
    const earlier = e.bundle && e.bundle !== own ? ` · bundle ${e.bundle}` : ''
    switch (e.kind) {
      case 'CUT':
        steps.push({ ...base, phase: 'cutting', title: 'Cut', detail: bundle ? `${pcs} in bundle ${bundle}` : pcs })
        break
      case 'DISPATCH': {
        // Work given to an outside unit names the unit: that is where the pieces are.
        const to = e.vendor ? `${e.vendor} (${e.step})` : e.step
        steps.push({
          ...base,
          by: e.person,
          phase: 'production',
          title: e.from && e.from !== e.step ? `Sent from ${e.from} to ${to}` : `Sent to ${to}`,
          detail: `${pcs}${earlier}`,
        })
        break
      }
      case 'VENDOR_RETURN':
        steps.push({ ...base, by: e.person, phase: 'production', title: `Back from ${e.vendor ?? 'the outside unit'}`, detail: `${pcs} into ${e.step}${earlier}` })
        break
      case 'SIZE_CHANGE': {
        // Pieces made as another size at stitching: the piece's own bundle
        // was made from another (a step of its journey), or gave some of its
        // pieces to a new bundle (a detail).
        const sc = e.sizeChange
        if (!sc) {
          steps.push({ ...base, by: e.person, phase: 'production', title: `Size changed at ${e.step}`, detail: e.changes.join(', '), minor: true })
          break
        }
        // Into another bundle of the new size since 26 Dec 2026: said of the bundle, which took them in or gave them.
        if (sc.joined && sc.words) {
          steps.push({ ...base, by: e.person, phase: 'production', title: `${sc.words} at ${e.step}`, detail: sc.reason || null, ref: null, minor: e.reversed })
          break
        }
        // Inside its own bundle 12 Nov – 26 Dec 2026 ("in B006"); into a new bundle before ("B006 → B042").
        const bundles = sc.moves.map((m) => (m.from === m.to ? `in ${shortBundle(m.from)}` : `${shortBundle(m.from)} → ${shortBundle(m.to)}`)).join(', ')
        const m = sc.moves[0]
        steps.push({
          ...base,
          by: e.person,
          phase: 'production',
          title: sc.made
            ? `Made as ${m.toSize} instead of ${m.fromSize} at ${e.step} (${bundles})`
            : `${pcs} of this bundle made as ${[...new Set(sc.moves.map((x) => x.toSize))].join(', ')} at ${e.step} (${bundles})`,
          detail: sc.reason || null,
          ref: null,
          minor: e.reversed || !sc.made,
        })
        break
      }
      case 'PACK':
        steps.push({ ...base, phase: 'store', title: 'Packed into finished goods', detail: `${pcs}${inBundle}`, minor: true })
        break
      case 'SHORT':
      case 'EXCESS':
      case 'SETTLE':
        steps.push({ ...base, phase: 'production', title: `${e.type} at ${e.step}`, detail: `${e.changes.join(', ')}${earlier}` })
        break
      case 'PROCESS':
      case 'DECIDE':
      case 'REWORK_DONE': {
        // A check that found something always shows; one that passed it all
        // is told by the next "sent", so it is a detail.
        const trouble = e.problems.length > 0
        steps.push({
          ...base,
          phase: e.check ? 'qc' : 'production',
          title: e.check ? (trouble ? `Problem found at ${e.step}` : `Passed ${e.step}`) : e.kind === 'REWORK_DONE' ? `Rework done at ${e.step}` : `Worked at ${e.step}`,
          // At a check, "done" means passed.
          detail: `${(e.check ? e.changes.map((c) => c.replace(/ done$/, ' passed')) : e.changes).join(', ')}${earlier}`,
          minor: e.reversed || !trouble,
        })
        break
      }
      case 'RECEIVE':
        steps.push({ ...base, phase: 'production', title: `Counted in at ${e.step}`, detail: `${pcs}${inBundle}`, minor: true })
        break
      default:
        steps.push({ ...base, phase: 'production', title: `${e.type} · ${e.step}`, detail: `${e.changes.join(', ')}${inBundle}`, minor: true })
    }
  }
  steps.push({
    at: new Date(detail.receipt.receiptDate),
    phase: 'store',
    title: 'Received into finished goods',
    detail: g.fgReceipt.warehouse.name,
    ref: detail.receipt.fgrNumber,
    by: g.fgReceipt.createdBy?.name,
    undone: Boolean(detail.receipt.cancelledAt),
  })
  for (const e of detail.events) {
    const t = TAG_EVENT[e.type] ?? { phase: 'store' as Phase, title: e.type }
    steps.push({ at: new Date(e.at), phase: t.phase, title: t.title, detail: e.notes, ref: e.referenceNumber, by: e.by, minor: MINOR_TAG_EVENTS.has(e.type) })
  }
  if (detail.lastPrintedAt) {
    steps.push({
      at: new Date(detail.lastPrintedAt),
      phase: 'tag',
      title: detail.printCount > 1 ? `Label printed (${detail.printCount} times, last here)` : 'Label printed',
      ref: detail.code,
      minor: true,
    })
  }
  if (dc) {
    for (const inv of dc.invoices) {
      steps.push({ at: inv.invoiceDate, phase: 'despatch', title: 'Invoiced', detail: dc.customer?.name ?? null, ref: inv.invoiceNumber, by: inv.createdBy?.name })
    }
    if (dc.deliveredAt) steps.push({ at: dc.deliveredAt, phase: 'despatch', title: 'Delivered to the customer', ref: dc.dcNumber })
  }
  steps.sort(byTime)

  // The milestones across the top: when each was first reached, or not yet.
  const firstAt = (pred: (s: Step) => boolean) => steps.find((s) => pred(s) && !s.undone)?.at ?? null
  const lastAt = (pred: (s: Step) => boolean) => [...steps].reverse().find((s) => pred(s) && !s.undone)?.at ?? null
  const despatched = detail.events.find((e) => e.type === 'DISPATCHED')
  const returned = detail.events.find((e) => e.type === 'RETURNED')
  const milestones = [
    { key: 'order', label: 'Ordered', at: so?.createdAt ?? g.mo.createdAt },
    { key: 'cut', label: 'Cut', at: (detail.bundle?.cutDate ? new Date(detail.bundle.cutDate) : null) ?? firstAt((s) => s.phase === 'cutting') },
    { key: 'sewn', label: 'Through production', at: lastAt((s) => s.phase === 'production') },
    { key: 'qc', label: 'Checked', at: lastAt((s) => s.phase === 'qc') },
    { key: 'fg', label: 'Finished goods', at: new Date(detail.receipt.receiptDate) },
    { key: 'tag', label: 'Labelled', at: detail.lastPrintedAt ? new Date(detail.lastPrintedAt) : null },
    { key: 'despatch', label: 'Despatched', at: despatched ? new Date(despatched.at) : (dc?.dispatchedAt ?? null) },
    { key: 'invoice', label: 'Invoiced', at: dc?.invoices[0]?.invoiceDate ?? null },
    ...(returned ? [{ key: 'return', label: 'Returned', at: new Date(returned.at) }] : []),
  ]

  // Where it is now, in a sentence.
  const where =
    detail.status === 'DISPATCHED'
      ? `Despatched to ${dc?.customer?.name ?? detail.buyer ?? 'the customer'}${dc ? ` on ${dc.dcNumber}` : ''}${dc?.dispatchedAt ? `, ${day(dc.dispatchedAt)}` : ''}`
      : detail.status === 'PACKED'
        ? `Packed in a carton in ${detail.store}`
        : detail.status === 'IN_STOCK'
          ? `In the finished-goods store: ${detail.store}${dc ? `, on challan ${dc.dcNumber} to go` : ''}`
          : detail.status === 'SCRAPPED'
            ? 'Written off as damaged'
            : detail.status === 'VOID'
              ? 'Tag withdrawn'
              : detail.status

  return {
    ...detail,
    where,
    soId: so?.id ?? null,
    customerId: so?.customer.id ?? null,
    styleId: g.item.style?.id ?? null,
    imageUrl: g.item.style?.imageUrl ?? null,
    mrp: g.item.style?.mrp == null ? null : n(g.item.style.mrp),
    moStatus: g.mo.status,
    orderDate: so?.orderDate ?? null,
    deliveryDate: so?.deliveryDate ?? null,
    challan: dc
      ? {
          dcNumber: dc.dcNumber,
          dcDate: dc.dcDate,
          status: dc.status,
          dispatchedAt: dc.dispatchedAt,
          deliveredAt: dc.deliveredAt,
          vehicle: dc.vehicleNumber,
          transporter: dc.transporter,
          lr: dc.lrNumber,
          invoice: dc.invoices[0]?.invoiceNumber ?? null,
        }
      : null,
    milestones,
    materials: materials.lines,
    timeline: steps,
  }
}

// ── Pieces, counted ─────────────────────────────────────────────────────────

const GARMENT_STATES = ['IN_STOCK', 'PACKED', 'DISPATCHED', 'SCRAPPED', 'VOID'] as const

/** Tagged pieces by colour, size and where they are, for a set of orders. */
async function piecesOf(where: { moId?: { in: string[] }; item?: { styleId: string } }) {
  const [grouped, notPrinted, list] = await Promise.all([
    prisma.garment.groupBy({ by: ['itemId', 'sizeId', 'status'], where, _count: { _all: true } }),
    prisma.garment.count({ where: { ...where, status: { not: 'VOID' }, printCount: 0 } }),
    prisma.garment.findMany({
      where,
      select: {
        id: true,
        code: true,
        status: true,
        grade: true,
        printCount: true,
        size: { select: { code: true } },
        item: { select: { color: true, style: { select: { code: true } } } },
        warehouse: { select: { name: true } },
        dc: { select: { dcNumber: true } },
        mo: { select: { moNumber: true } },
      },
      orderBy: { code: 'asc' },
      take: 1000,
    }),
  ])
  const [items, sizes] = await Promise.all([
    prisma.item.findMany({ where: { id: { in: [...new Set(grouped.map((r) => r.itemId))] } }, select: { id: true, color: true, style: { select: { code: true } } } }),
    prisma.size.findMany({ where: { id: { in: grouped.map((r) => r.sizeId).filter((x): x is string => !!x) } }, select: { id: true, code: true, sequence: true } }),
  ])
  const itemOf = new Map(items.map((i) => [i.id, i]))
  const sizeOf = new Map(sizes.map((s) => [s.id, s]))
  const rows = new Map<string, { style: string; color: string; size: string; seq: number; counts: Record<string, number>; total: number }>()
  const totals: Record<string, number> = Object.fromEntries(GARMENT_STATES.map((s) => [s, 0]))
  for (const r of grouped) {
    const it = itemOf.get(r.itemId)
    const sz = r.sizeId ? sizeOf.get(r.sizeId) : null
    const key = `${r.itemId}|${r.sizeId ?? ''}`
    const row = rows.get(key) ?? { style: it?.style?.code ?? '', color: it?.color ?? '', size: sz?.code ?? '—', seq: sz?.sequence ?? 0, counts: {}, total: 0 }
    row.counts[r.status] = (row.counts[r.status] ?? 0) + r._count._all
    if (r.status !== 'VOID') row.total += r._count._all
    totals[r.status] = (totals[r.status] ?? 0) + r._count._all
    rows.set(key, row)
  }
  return {
    totals,
    tagged: GARMENT_STATES.filter((s) => s !== 'VOID').reduce((t, s) => t + (totals[s] ?? 0), 0),
    notPrinted,
    bySize: [...rows.values()].sort((a, b) => a.style.localeCompare(b.style) || a.color.localeCompare(b.color) || a.seq - b.seq),
    list: list.map((g) => ({
      id: g.id,
      code: g.code,
      status: g.status,
      grade: g.grade,
      printed: g.printCount > 0,
      style: g.item.style?.code ?? '',
      color: g.item.color ?? '',
      size: g.size?.code ?? '',
      store: g.warehouse.name,
      dcNumber: g.dc?.dcNumber ?? null,
      moNumber: g.mo.moNumber,
    })),
  }
}

// ── An order ────────────────────────────────────────────────────────────────

const moSelect = {
  id: true,
  moNumber: true,
  // The old order reference an opening gave it (spec 2026-12-15 §6), shown beside its number.
  openingRef: true,
  purpose: true,
  brand: { select: { name: true, type: true } },
  customer: { select: { id: true, name: true } },
  status: true,
  createdAt: true,
  actualStartDate: true,
  actualEndDate: true,
  closedAt: true,
  totalPlannedQty: true,
  totalCutQty: true,
  totalPackedQty: true,
  createdBy: { select: { name: true } },
  lines: { select: { id: true, color: true, totalQty: true, style: { select: { id: true, code: true, name: true } } } },
  steps: { orderBy: { sequence: 'asc' as const }, select: { id: true, sequence: true, kind: true, isQcStep: true, skippedAt: true, name: true, execution: true } },
} as const

/**
 * The order item by item: each line of each manufacturing order — one style
 * in one colour — with how far it has got (ordered, cut, into finished goods,
 * in the store, despatched), where its pieces are on the floor now, and the
 * same size by size. The whole-order figures add these up. Size by size, a
 * size change at stitching moves pieces from one size of the line to another:
 * each size shows what it gained or gave and the revised count, which is what
 * finished goods follow (the sales order keeps the buyer's sizes).
 */
async function itemsOf(mos: Array<{ id: string; moNumber: string; steps: FigureStep[] }>) {
  const moIds = mos.map((m) => m.id)
  if (!moIds.length) return []
  const [lines, cuts, garments, fg, changedBy] = await Promise.all([
    prisma.mOLine.findMany({
      where: { moId: { in: moIds } },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        moId: true,
        color: true,
        totalQty: true,
        style: { select: { id: true, code: true, name: true } },
        soLine: { select: { description: true } },
        sizes: { select: { qty: true, size: { select: { id: true, code: true, sequence: true } } } },
      },
    }),
    prisma.cuttingOrder.findMany({ where: { moId: { in: moIds }, status: { not: 'CANCELLED' } }, select: { moId: true, moLineId: true, actualPieces: true, sizeBreakup: true } }),
    prisma.garment.groupBy({ by: ['moLineId', 'sizeId', 'status'], where: { moId: { in: moIds } }, _count: { _all: true } }),
    prisma.finishedGoodsReceiptLine.findMany({
      where: { receipt: { moId: { in: moIds }, cancelledAt: null } },
      select: { itemId: true, sizeId: true, qty: true, receipt: { select: { moId: true } } },
    }),
    Promise.all(moIds.map(async (moId) => [moId, await netSizeChanges(prisma, { moId })] as const)),
  ])
  const changedOf = new Map(changedBy)
  // The finished-goods item each line makes: its style in its colour.
  const items = lines.length
    ? await prisma.item.findMany({
        where: { OR: lines.map((l) => ({ styleId: l.style.id, color: { equals: l.color, mode: 'insensitive' as const } })) },
        select: { id: true, styleId: true, color: true },
      })
    : []
  const linesOf = (moId: string) => lines.filter((l) => l.moId === moId)

  return Promise.all(
    lines.map(async (l) => {
      const mo = mos.find((m) => m.id === l.moId)!
      const only = linesOf(l.moId).length === 1
      const mine = <T extends { moLineId?: string | null; moId?: string }>(r: T) => r.moLineId === l.id || (!r.moLineId && only && r.moId === l.moId)
      const myCuts = cuts.filter(mine)
      const cutBy = new Map<string, number>()
      for (const c of myCuts) {
        const b = c.sizeBreakup && typeof c.sizeBreakup === 'object' ? (c.sizeBreakup as Record<string, number>) : {}
        for (const [sizeId, q] of Object.entries(b)) cutBy.set(sizeId, (cutBy.get(sizeId) ?? 0) + Number(q))
      }
      const itemIds = new Set(items.filter((i) => i.styleId === l.style.id && (i.color ?? '').toLowerCase() === l.color.toLowerCase()).map((i) => i.id))
      const myFg = fg.filter((r) => r.receipt.moId === l.moId && (itemIds.has(r.itemId) || (only && !itemIds.size)))
      const g = (status?: string, sizeId?: string) =>
        garments
          .filter((x) => (x.moLineId === l.id || (!x.moLineId && only)) && (!status || x.status === status) && (sizeId === undefined || x.sizeId === sizeId))
          .reduce((t, x) => t + x._count._all, 0)
      // Where its pieces are on the floor now, step by step.
      const nowAt = mo.steps.length
        ? (await stepFigures(prisma, l.moId, mo.steps, l.totalQty, l.id))
            .map((f) => ({ step: mo.steps.find((x) => x.id === f.stepId)?.name ?? '', qty: f.inHand + f.inTransit + f.atVendor + f.waiting + f.inRework, outside: f.atVendor > 0 }))
            .filter((x) => x.qty > 0)
        : []
      return {
        key: l.id,
        moId: l.moId,
        moNumber: mo.moNumber,
        styleId: l.style.id,
        style: l.style.code,
        name: l.style.name,
        color: l.color,
        description: l.soLine?.description ?? null,
        ordered: l.totalQty,
        cut: myCuts.reduce((t, c) => t + c.actualPieces, 0),
        intoFg: myFg.reduce((t, r) => t + n(r.qty), 0),
        tagged: g() - g('VOID'),
        inStore: g('IN_STOCK') + g('PACKED'),
        despatched: g('DISPATCHED'),
        scrapped: g('SCRAPPED'),
        nowAt,
        sizes: [...l.sizes]
          .sort((a, b) => a.size.sequence - b.size.sequence)
          .map((z) => {
            // Made as this size (+) or as another (−) at stitching, changes not undone.
            const changed = changedOf.get(l.moId)?.(l.id, z.size.id) ?? 0
            return {
              code: z.size.code,
              ordered: z.qty,
              cut: cutBy.get(z.size.id) ?? 0,
              changed,
              revised: Math.max(0, z.qty + changed),
              intoFg: myFg.filter((r) => r.sizeId === z.size.id).reduce((t, r) => t + n(r.qty), 0),
              inStore: g('IN_STOCK', z.size.id) + g('PACKED', z.size.id),
              despatched: g('DISPATCHED', z.size.id),
            }
          }),
      }
    }),
  )
}

/**
 * An order's whole story: a sales order with every manufacturing order on it,
 * or one manufacturing order — what was asked for, how far each step has got,
 * where every tagged piece is, and everything that happened, in order.
 */
export async function orderTrace(kind: 'SO' | 'MO', id: string) {
  const soSelect = {
    id: true,
    soNumber: true,
    brand: { select: { name: true, type: true } },
    status: true,
    orderDate: true,
    deliveryDate: true,
    customerPORef: true,
    createdAt: true,
    approvedAt: true,
    createdBy: { select: { name: true } },
    approvedBy: { select: { name: true } },
    customer: { select: { id: true, name: true, billingCity: true } },
    lines: { select: { totalQty: true, deliveredQty: true, styleCode: true, color: true } },
  } as const
  let so: Awaited<ReturnType<typeof loadSo>> | null = null
  async function loadSo(soId: string) {
    return prisma.salesOrder.findUnique({ where: { id: soId }, select: soSelect })
  }
  let mos
  if (kind === 'SO') {
    so = await loadSo(id)
    if (!so) throw new AppError('That order does not exist', 404, 'NOT_FOUND')
    mos = await prisma.manufacturingOrder.findMany({ where: { soId: id, deletedAt: null }, select: moSelect, orderBy: { createdAt: 'asc' } })
  } else {
    const mo = await prisma.manufacturingOrder.findUnique({ where: { id }, select: { ...moSelect, soId: true } })
    if (!mo) throw new AppError('That manufacturing order does not exist', 404, 'NOT_FOUND')
    mos = [mo]
    if (mo.soId) so = await loadSo(mo.soId)
  }
  const moIds = mos.map((m) => m.id)

  const [stages, pieces, materials, cuts, transfers, qcEvents, receipts, challans, items, sizeChanges, stockSteps, openings] = await Promise.all([
    Promise.all(
      mos.map(async (m) => ({
        moId: m.id,
        moNumber: m.moNumber,
        planned: m.totalPlannedQty,
        steps: m.steps.length
          ? (await stepFigures(prisma, m.id, m.steps, m.totalPlannedQty)).map((f) => {
              const s = m.steps.find((x) => x.id === f.stepId)!
              return {
                name: s.name,
                kind: s.kind,
                check: s.isQcStep || s.kind === 'QC',
                state: f.state,
                received: f.received,
                completed: f.completed,
                inHand: f.inHand + f.inTransit,
                atVendor: f.atVendor,
                rework: f.inRework,
                waiting: f.waiting,
                damaged: f.damagedNow + f.rejectedNow,
              }
            })
          : [],
      })),
    ),
    piecesOf({ moId: { in: moIds } }),
    materialsOf(moIds, so?.id ?? null),
    // Its lays. An opening cut record is no cutting: its pieces show as their opening steps.
    prisma.cuttingOrder.findMany({
      where: { moId: { in: moIds }, status: { not: 'CANCELLED' }, isOpening: false },
      select: { cutOrderNumber: true, cutDate: true, createdAt: true, actualPieces: true, plannedPieces: true, lotNo: true, cutterName: true, createdBy: { select: { name: true } }, moLine: { select: { color: true, style: { select: { code: true } } } } },
    }),
    prisma.processTransfer.findMany({
      where: { moId: { in: moIds } },
      select: {
        transferNumber: true,
        dispatchDate: true,
        receivedAt: true,
        cancelledAt: true,
        isRework: true,
        issuedBy: true,
        receivedBy: true,
        createdBy: { select: { name: true } },
        fromStep: { select: { name: true } },
        toStep: { select: { name: true } },
        vendor: { select: { name: true } },
        lines: { select: { dispatchedQty: true, receivedQty: true } },
      },
    }),
    // Checks: each decision at a QC step, with what passed and what did not.
    prisma.wipEvent.findMany({
      where: { moId: { in: moIds }, type: { in: ['PROCESS', 'DECIDE', 'REWORK_DONE'] }, OR: [{ step: { isQcStep: true } }, { step: { kind: 'QC' } }] },
      select: { eventDate: true, type: true, reversedAt: true, personName: true, ...CONTRACTOR_SELECT, createdBy: { select: { name: true } }, step: { select: { name: true } }, entries: { select: { bucket: true, qty: true } } },
      orderBy: { eventDate: 'asc' },
      take: 300,
    }),
    prisma.finishedGoodsReceipt.findMany({
      where: { moId: { in: moIds } },
      select: { fgrNumber: true, receiptDate: true, cancelledAt: true, cancelReason: true, createdBy: { select: { name: true } }, warehouse: { select: { name: true } }, lines: { select: { qty: true } } },
    }),
    so
      ? prisma.deliveryChallan.findMany({
          where: { soId: so.id },
          select: {
            dcNumber: true,
            dcDate: true,
            createdAt: true,
            status: true,
            dispatchedAt: true,
            deliveredAt: true,
            cancelledAt: true,
            createdBy: { select: { name: true } },
            dispatchedBy: { select: { name: true } },
            lines: { select: { qty: true } },
            invoices: { where: { status: { not: 'CANCELLED' } }, select: { invoiceNumber: true, invoiceDate: true, totalAmount: true, createdBy: { select: { name: true } } } },
            _count: { select: { garments: true } },
          },
        })
      : Promise.resolve([]),
    itemsOf(mos),
    // Size jumps at stitching: pieces of a bundle made as another size of the line.
    Promise.all(mos.map(async (m) => ({ mo: m, history: await sizeChangeHistory(prisma, { moId: m.id }) }))),
    // Opening stock against the order, and pieces moved process to process.
    processStockSteps([so?.soNumber, so?.customerPORef, ...mos.map((m) => m.moNumber)]),
    // Opening stock put on the production floor for it, and taken back.
    openingSteps(prisma, { moIds }),
  ])

  const steps: Step[] = []
  if (so) {
    steps.push({ at: so.createdAt, phase: 'order', title: `Order ${so.soNumber} booked`, detail: [so.customer.name, so.customerPORef ? `their PO ${so.customerPORef}` : null].filter(Boolean).join(' · '), ref: so.soNumber, by: so.createdBy?.name })
    if (so.approvedAt) steps.push({ at: so.approvedAt, phase: 'order', title: 'Order approved', ref: so.soNumber, by: so.approvedBy?.name, minor: true })
  }
  for (const m of mos) {
    const what = m.lines.map((l) => `${l.style.code} ${l.color} ${l.totalQty} pcs`).join(', ')
    steps.push({ at: m.createdAt, phase: 'order', title: `Manufacturing order ${m.moNumber} raised`, detail: what, ref: m.moNumber, by: m.createdBy?.name })
    if (m.actualStartDate) steps.push({ at: m.actualStartDate, phase: 'production', title: 'Production started', ref: m.moNumber })
    if (m.actualEndDate) steps.push({ at: m.actualEndDate, phase: 'production', title: 'Production completed', ref: m.moNumber })
    if (m.closedAt) steps.push({ at: m.closedAt, phase: 'order', title: 'Manufacturing order closed', ref: m.moNumber })
  }
  steps.push(...materials.steps)
  for (const c of cuts) {
    steps.push({
      at: c.cutDate,
      phase: 'cutting',
      title: `Cut ${c.actualPieces || c.plannedPieces} pieces`,
      detail: [c.moLine ? `${c.moLine.style.code} ${c.moLine.color}` : null, c.lotNo ? `lot ${c.lotNo}` : null, c.cutterName ? `cutter ${c.cutterName}` : null].filter(Boolean).join(' · '),
      ref: c.cutOrderNumber,
      by: c.createdBy?.name,
    })
  }
  for (const t of transfers) {
    const sent = t.lines.reduce((s, l) => s + n(l.dispatchedQty), 0)
    const got = t.lines.reduce((s, l) => s + n(l.receivedQty), 0)
    // Work given to an outside unit names the unit: that is where the pieces are.
    const to = t.vendor ? `${t.vendor.name} (${t.toStep.name})` : t.toStep.name
    steps.push({
      at: t.dispatchDate,
      phase: 'production',
      title: `${sent} pcs sent ${t.fromStep.name === t.toStep.name ? '' : `from ${t.fromStep.name} `}to ${to}${t.isRework ? ' for rework' : ''}`,
      detail: null,
      ref: t.transferNumber,
      by: t.issuedBy ?? t.createdBy?.name,
      undone: Boolean(t.cancelledAt),
    })
    if (t.receivedAt && got > 0) {
      // Counted in where it went: a detail, unless fewer arrived than were sent.
      const short = got < sent - 0.0005
      steps.push({
        at: t.receivedAt,
        phase: 'production',
        title: short ? `Only ${got} of ${sent} pcs arrived at ${t.toStep.name}` : `${got} pcs received at ${t.toStep.name}`,
        detail: t.vendor ? `From ${t.vendor.name}` : null,
        ref: t.transferNumber,
        by: t.receivedBy,
        minor: !short,
      })
    }
  }
  for (const e of qcEvents) {
    const by = new Map<string, number>()
    for (const x of e.entries) if (x.qty > 0) by.set(x.bucket, (by.get(x.bucket) ?? 0) + x.qty)
    const said = [
      by.get('DONE') ? `${by.get('DONE')} passed` : null,
      by.get('REWORK') ? `${by.get('REWORK')} for rework` : null,
      by.get('REJECTED') ? `${by.get('REJECTED')} rejected` : null,
      by.get('DAMAGED') ? `${by.get('DAMAGED')} damaged` : null,
      by.get('B_GRADE') ? `${by.get('B_GRADE')} B-grade` : null,
    ].filter(Boolean)
    if (!said.length) continue
    // All passed is told by the next "sent"; a check that found something always shows.
    const trouble = said.length > (by.get('DONE') ? 1 : 0)
    steps.push({
      at: e.eventDate,
      phase: 'qc',
      title: trouble ? `Problem found at ${e.step?.name ?? 'QC'}` : `Passed ${e.step?.name ?? 'QC'}`,
      detail: said.join(', '),
      by: contractorLabel(e) ?? e.personName ?? e.createdBy?.name,
      undone: Boolean(e.reversedAt),
      minor: !trouble || Boolean(e.reversedAt),
    })
  }
  // Size changes at stitching: "20 pcs made as L instead of M at Stitching",
  // why, and the bundles; greyed once undone, with the undo as a detail. The
  // sales order keeps its sizes; finished goods come in as the pieces were made.
  const manyLines = mos.reduce((t, m) => t + m.lines.length, 0) > 1
  for (const { mo: m, history } of sizeChanges) {
    for (const h of history) {
      const groups = new Map<string, { from: string; to: string; qty: number }>()
      for (const x of h.moves) {
        const k = `${x.from.size}|${x.to.size}`
        const gr = groups.get(k) ?? { from: x.from.size, to: x.to.size, qty: 0 }
        gr.qty += x.qty
        groups.set(k, gr)
      }
      const list = [...groups.values()]
      const total = list.reduce((t, x) => t + x.qty, 0)
      const one = list.length === 1 ? list[0] : null
      const line = manyLines ? m.lines.find((l) => l.id === h.moLineId) : null
      const where = [mos.length > 1 ? m.moNumber : null, line ? `${line.style.code} ${line.color}` : null]
      const bundles = h.moves.map((x) => (x.from.code === x.to.code ? `in ${shortBundle(x.from.code)}` : `${shortBundle(x.from.code)} → ${shortBundle(x.to.code)}`)).join(', ')
      // Since 26 Dec 2026 the pieces move into a bundle of their new size: "5 pcs moved from size 38 to size 40".
      const joined = h.moves.every((x) => x.joined)
      steps.push({
        at: h.date,
        phase: 'production',
        title: one
          ? joined
            ? `${pcsOf(one.qty)} moved from size ${one.from} to size ${one.to} at ${h.step.name}`
            : `${pcsOf(one.qty)} made as ${one.to} instead of ${one.from} at ${h.step.name}`
          : `${pcsOf(total)} made as other sizes at ${h.step.name}: ${list.map((x) => `${x.qty} ${x.from} → ${x.to}`).join(', ')}`,
        detail: [...where, h.reason].filter(Boolean).join(' · '),
        ref: bundles,
        by: h.personName ?? h.by,
        undone: Boolean(h.undone),
      })
      if (h.undone) {
        steps.push({
          at: h.undone.at,
          phase: 'production',
          title: one ? `Size change undone: ${pcsOf(one.qty)} back to ${one.from} at ${h.step.name}` : `Size change undone at ${h.step.name}: ${pcsOf(total)} back to the sizes they were cut as`,
          detail: [...where, h.undone.reason].filter(Boolean).join(' · ') || null,
          ref: bundles,
          by: h.undone.by,
          minor: true,
        })
      }
    }
  }
  for (const r of receipts) {
    const pcs = r.lines.reduce((s, l) => s + n(l.qty), 0)
    steps.push({ at: r.receiptDate, phase: 'store', title: `${pcs} pcs into finished goods`, detail: r.cancelledAt ? `Cancelled: ${r.cancelReason ?? ''}` : r.warehouse.name, ref: r.fgrNumber, by: r.createdBy?.name, undone: Boolean(r.cancelledAt) })
  }
  for (const c of challans) {
    const pcs = c._count.garments || c.lines.reduce((s, l) => s + n(l.qty), 0)
    steps.push({ at: c.createdAt, phase: 'despatch', title: 'Delivery challan made', detail: `${pcs} pcs`, ref: c.dcNumber, by: c.createdBy?.name, undone: Boolean(c.cancelledAt), minor: true })
    if (c.dispatchedAt) steps.push({ at: c.dispatchedAt, phase: 'despatch', title: `${pcs} pcs despatched`, ref: c.dcNumber, by: c.dispatchedBy?.name, undone: Boolean(c.cancelledAt) })
    if (c.deliveredAt) steps.push({ at: c.deliveredAt, phase: 'despatch', title: 'Delivered to the customer', ref: c.dcNumber })
    for (const inv of c.invoices) {
      steps.push({ at: inv.invoiceDate, phase: 'despatch', title: 'Invoiced', detail: `₹${n(inv.totalAmount).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`, ref: inv.invoiceNumber, by: inv.createdBy?.name })
    }
  }
  steps.push(...stockSteps, ...openings)
  // Its cartons (barcodes Phase 3): packed, pieces taken out, moved whole.
  const orderCartons = await prisma.fgCarton.findMany({
    where: { OR: [...(so ? [{ soId: so.id }] : []), { moId: { in: moIds } }] },
    orderBy: { createdAt: 'asc' },
    take: 500,
    select: {
      code: true,
      createdAt: true,
      packedAtStep: true,
      createdBy: { select: { name: true } },
      lines: { select: { qty: true } },
      moves: { orderBy: { createdAt: 'asc' }, select: { kind: true, createdAt: true, lines: true, note: true, createdBy: { select: { name: true } }, fromWarehouse: { select: { name: true } }, toWarehouse: { select: { name: true } } } },
    },
  })
  steps.push(
    ...cartonSteps(
      orderCartons.map((c) => ({
        code: c.code,
        createdAt: c.createdAt,
        by: c.createdBy?.name ?? null,
        pieces: c.lines.reduce((s, l) => s + l.qty, 0),
        packedAtStep: c.packedAtStep,
        moves: c.moves.map((m) => ({
          kind: m.kind,
          at: m.createdAt,
          by: m.createdBy?.name ?? null,
          // A re-pack saves pieces in as + and out as −: the pieces it moved are the ones put in.
          pieces: m.kind === 'REPACK' && Array.isArray(m.lines) ? (m.lines as Array<{ qty?: number }>).reduce((s, l) => s + Math.max(0, Number(l?.qty ?? 0)), 0) : movePieces(m.lines),
          to: m.kind === 'MOVE' || m.kind === 'PUT_IN' ? (m.toWarehouse?.name ?? null) : (m.fromWarehouse?.name ?? null),
          note: m.note,
        })),
      })),
    ),
  )
  // Its packing lists (barcodes Phase 4): issued at dispatch, cancelled with their challan.
  if (so) {
    const lists = await prisma.packingList.findMany({
      where: { soId: so.id },
      orderBy: { issuedAt: 'asc' },
      select: { plNumber: true, snapshot: true, issuedAt: true, cancelledAt: true, cancelReason: true, issuedBy: { select: { name: true } }, cancelledBy: { select: { name: true } }, dc: { select: { dcNumber: true } } },
    })
    steps.push(
      ...packingListSteps(
        lists.map((l) => {
          const t = (l.snapshot as { totals?: { cartons?: number; pieces?: number } } | null)?.totals
          return { plNumber: l.plNumber, dcNumber: l.dc.dcNumber, cartons: t?.cartons ?? 0, pieces: t?.pieces ?? 0, issuedAt: l.issuedAt, issuedBy: l.issuedBy?.name ?? null, cancelledAt: l.cancelledAt, cancelledBy: l.cancelledBy?.name ?? null, cancelReason: l.cancelReason }
        }),
      ),
    )
  }
  // Customers' own barcodes for the order (23 Dec 2026): their stickers printed by us, or theirs linked.
  if (so) {
    const saved = await prisma.buyerBarcode.findMany({
      where: { soLine: { soId: so.id } },
      select: { barcode: true, source: true, createdAt: true, createdBy: { select: { name: true } }, item: { select: { code: true } }, size: { select: { code: true } } },
      orderBy: { createdAt: 'asc' },
      take: 2000,
    })
    steps.push(...customerBarcodeSteps(saved.map((b) => ({ barcode: b.barcode, source: b.source, createdAt: b.createdAt, by: b.createdBy?.name ?? null, item: b.item.code, size: b.size?.code ?? null }))))
  }
  steps.sort(byTime)

  const ordered = so ? so.lines.reduce((s, l) => s + n(l.totalQty), 0) : mos.reduce((s, m) => s + m.totalPlannedQty, 0)
  const sent = challans.filter((c) => c.dispatchedAt && !c.cancelledAt).reduce((s, c) => s + c.lines.reduce((t, l) => t + n(l.qty), 0), 0)
  const intoFg = receipts.filter((r) => !r.cancelledAt).reduce((s, r) => s + r.lines.reduce((t, l) => t + n(l.qty), 0), 0)
  return {
    kind,
    so: so && {
      id: so.id,
      soNumber: so.soNumber,
      brand: so.brand,
      status: so.status,
      orderDate: so.orderDate,
      deliveryDate: so.deliveryDate,
      poRef: so.customerPORef,
      customer: so.customer,
    },
    mos: mos.map((m) => ({
      id: m.id,
      moNumber: m.moNumber,
      openingRef: m.openingRef,
      // A direct order (no sales order): what it is for, and its own brand.
      purpose: m.purpose,
      brand: m.brand,
      customer: m.customer,
      status: m.status,
      planned: m.totalPlannedQty,
      cut: m.totalCutQty,
      packed: m.totalPackedQty,
      styles: m.lines.map((l) => ({ styleId: l.style.id, style: l.style.code, name: l.style.name, color: l.color, qty: l.totalQty })),
    })),
    figures: {
      ordered,
      cut: mos.reduce((s, m) => s + m.totalCutQty, 0),
      intoFg,
      tagged: pieces.tagged,
      inStore: (pieces.totals.IN_STOCK ?? 0) + (pieces.totals.PACKED ?? 0),
      despatched: so ? sent : (pieces.totals.DISPATCHED ?? 0),
      scrapped: pieces.totals.SCRAPPED ?? 0,
      delivered: so ? so.lines.reduce((s, l) => s + n(l.deliveredQty), 0) : null,
    },
    stages,
    items,
    pieces,
    materials: materials.lines,
    timeline: steps.slice(-400),
  }
}

/** An opening line taken back keeps "|reversed:<the change that took it back>" on its key. */
const REVERSED = /\|reversed:([^|]+)/
const takenBack = (l: { dedupeKey: string }) => REVERSED.test(l.dedupeKey)
/** "Opening stock OPS-2627-0001 · Hold": the entry an OPENING event was placed by, as its note says. */
const OPENING_NOTE = /^Opening stock (\S+)/

/**
 * Opening stock put on the production floor (docs/superpowers/specs/
 * 2026-12-15-opening-wip-on-floor-design.md §7), as Track & Trace steps:
 * "Opening: 10 at Stitching" with the opening stock entry that placed it,
 * on the day it was opening stock; and, once taken back, the opening greyed
 * and "Opening taken back: 10 at Stitching" with the change that took it back.
 * For orders (`moIds`) one step per entry and stage; for bundles (`bundleIds`,
 * the floor stories) one per row. An order the take-back removed has nothing
 * left to read — never an error.
 */
export async function openingSteps(db: Prisma.TransactionClient | typeof prisma, scope: { moIds?: string[]; bundleIds?: string[] }): Promise<Step[]> {
  const moIds = scope.moIds ?? []
  const bundleIds = scope.bundleIds ?? []
  if (!moIds.length && !bundleIds.length) return []
  const events = await db.wipEvent.findMany({
    where: {
      AND: [
        { OR: [...(moIds.length ? [{ moId: { in: moIds } }] : []), ...(bundleIds.length ? [{ entries: { some: { bundleId: { in: bundleIds } } } }] : [])] },
        { OR: [{ type: 'OPENING' }, { type: 'REVERSAL', reversalOf: { is: { type: 'OPENING' } } }] },
      ],
    },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      type: true,
      eventDate: true,
      notes: true,
      reason: true,
      reversedAt: true,
      createdBy: { select: { name: true } },
      step: { select: { name: true } },
      reversalOf: { select: { notes: true } },
      entries: { select: { bundleId: true, qty: true, bundle: { select: { code: true } } } },
    },
  })
  if (!events.length) return []
  const lines = await db.openingStockLine.findMany({
    where: { bundleId: { in: [...new Set(events.flatMap((e) => e.entries.map((x) => x.bundleId)))] } },
    select: { bundleId: true, dedupeKey: true, openingStock: { select: { number: true } } },
  })
  const lineOf = new Map(lines.map((l) => [l.bundleId, l]))
  const changeIds = [...new Set(lines.map((l) => REVERSED.exec(l.dedupeKey)?.[1]).filter((c): c is string => !!c))]
  const changeNo = new Map((changeIds.length ? await db.openingStockChange.findMany({ where: { id: { in: changeIds } }, select: { id: true, number: true } }) : []).map((c) => [c.id, c.number]))
  const perRow = !moIds.length
  const oneBundle = perRow && bundleIds.length === 1
  const out = new Map<string, Step & { pieces: number; bundles: Set<string>; back: boolean; stage: string }>()
  for (const e of events) {
    const back = e.type === 'REVERSAL'
    const own = e.entries.filter((x) => (back ? x.qty < 0 : x.qty > 0))
    if (!own.length) continue
    const line = lineOf.get(own[0].bundleId)
    // The entry by the event's own note (the entry that placed it); else by its line.
    const entry = OPENING_NOTE.exec((back ? e.reversalOf?.notes : e.notes) ?? '')?.[1] ?? line?.openingStock.number ?? null
    const change = line ? changeNo.get(REVERSED.exec(line.dedupeKey)?.[1] ?? '') : undefined
    const ref = back ? (change ?? entry) : entry
    const stage = e.step?.name ?? 'its stage'
    const undone = !back && !!e.reversedAt
    // The row's status (on hold, rejected, B-grade), as its note keeps it; a take-back's reason as given.
    const detail = back ? (e.reason ?? '').replace(/^.*? taken back: /, '') : (e.notes ?? '').split(' · ').slice(1).join(' · ')
    const key = perRow ? e.id : `${back}|${ref}|${stage}|${undone}|${back ? '' : detail}`
    const step = out.get(key) ?? {
      // An opening is stock as on its day: the start of that day in India, not 5:30 am. A take-back, when it was done.
      at: back ? e.eventDate : new Date(e.eventDate.getTime() - 330 * 60 * 1000),
      phase: 'production' as Phase,
      title: '',
      detail: detail || null,
      ref,
      by: e.createdBy?.name ?? null,
      undone,
      pieces: 0,
      bundles: new Set<string>(),
      back,
      stage,
    }
    step.pieces += own.reduce((t, x) => t + Math.abs(x.qty), 0)
    for (const x of own) step.bundles.add(x.bundle.code)
    out.set(key, step)
  }
  return [...out.values()].map(({ pieces, bundles, back, stage, ...s }) => ({
    ...s,
    title: `${back ? 'Opening taken back' : 'Opening'}: ${pieces} at ${stage}`,
    detail: [oneBundle ? null : bundles.size === 1 ? [...bundles][0] : `${bundles.size} bundles`, s.detail].filter(Boolean).join(' · ') || null,
  }))
}

/**
 * Stock brought in on an opening-stock sheet against the order, and pieces
 * moved from one process to the next on Process Stock — found by the order's
 * own numbers (ours, its MOs', the buyer's PO), as the sheet and the moves
 * carry them. One step per sheet, place and unit; one per move. A line put on
 * the production floor is told by its opening steps (openingSteps), not here;
 * a line taken back shows greyed, as taken back — the only trace left of a
 * floor line whose order the take-back removed.
 */
async function processStockSteps(refs: Array<string | null | undefined>): Promise<Step[]> {
  const wanted = [...new Set(refs.map((r) => r?.trim()).filter((r): r is string => Boolean(r)))]
  if (!wanted.length) return []
  const byOrder = { OR: wanted.map((r) => ({ orderNo: { equals: r, mode: 'insensitive' as const } })) }
  const [openings, moves] = await Promise.all([
    prisma.openingStockLine.findMany({
      where: byOrder,
      select: {
        openingDate: true,
        qty: true,
        status: true,
        moId: true,
        bundleId: true,
        dedupeKey: true,
        item: { select: { code: true, type: true, uom: { select: { symbol: true } } } },
        size: { select: { code: true, sequence: true } },
        warehouse: { select: { name: true, departmentId: true } },
        openingStock: { select: { number: true, createdBy: { select: { name: true } } } },
      },
    }),
    prisma.stockTransfer.findMany({
      where: { lines: { some: byOrder } },
      select: {
        transferNumber: true,
        transferDate: true,
        cancelledAt: true,
        notes: true,
        mode: true,
        movedBy: { select: { name: true } },
        fromWarehouse: { select: { name: true } },
        toWarehouse: { select: { name: true } },
        transitWarehouse: { select: { name: true } },
        lines: { select: { id: true, qty: true, lotNo: true, bundleNo: true, size: { select: { code: true, sequence: true } } } },
        receipts: {
          orderBy: { createdAt: 'asc' },
          select: { kind: true, receivedAt: true, notes: true, by: { select: { name: true } }, lines: { select: { transferLineId: true, qty: true, damagedQty: true } } },
        },
      },
    }),
  ])
  const sizesSaid = (list: Array<{ size: { code: string; sequence: number } | null; qty: number }>) => {
    const by = new Map<string, { seq: number; qty: number }>()
    for (const l of list) if (l.size) by.set(l.size.code, { seq: l.size.sequence, qty: (by.get(l.size.code)?.qty ?? 0) + l.qty })
    return [...by.entries()].sort((a, b) => a[1].seq - b[1].seq).map(([code, v]) => `${code} ${v.qty}`).join(' · ')
  }
  const steps: Step[] = []
  const groups = new Map<string, typeof openings>()
  for (const l of openings) {
    // On the production floor: its own steps tell it.
    if (l.moId || l.bundleId) continue
    const k = `${l.openingStock.number}|${l.warehouse.name}|${l.item.uom?.symbol ?? ''}|${takenBack(l)}`
    groups.set(k, [...(groups.get(k) ?? []), l])
  }
  for (const list of groups.values()) {
    const first = list[0]
    const back = takenBack(first)
    const unit = first.item.uom?.symbol ?? 'pcs'
    const qty = list.reduce((t, l) => t + n(l.qty), 0)
    const notOk = ['HOLD', 'REJECTED', 'B_GRADE']
      .map((s) => ({ s, q: list.filter((l) => l.status === s).reduce((t, l) => t + n(l.qty), 0) }))
      .filter((x) => x.q > 0)
      .map((x) => `${x.q} ${x.s === 'B_GRADE' ? 'B-grade' : x.s === 'HOLD' ? 'on hold' : 'rejected'}`)
    const items = [...new Set(list.map((l) => l.item.code))]
    steps.push({
      // Stock as on a day: the start of that day in India, not 5:30 am.
      at: new Date(first.openingDate.getTime() - 330 * 60 * 1000),
      phase: first.warehouse.departmentId ? 'production' : first.item.type === 'SEMI_FINISHED' || first.item.type === 'FINISHED_GOOD' ? 'store' : 'material',
      title: `Opening stock${back ? ' taken back' : ''}: ${qty.toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${unit} at ${first.warehouse.name}`,
      detail: [items.join(', '), sizesSaid(list.map((l) => ({ size: l.size, qty: n(l.qty) }))), ...notOk].filter(Boolean).join(' · ') || null,
      ref: first.openingStock.number,
      by: first.openingStock.createdBy?.name,
      undone: back,
    })
  }
  for (const t of moves) {
    const qty = t.lines.reduce((s, l) => s + n(l.qty), 0)
    const marks = [...new Set(t.lines.flatMap((l) => [l.lotNo && `lot ${l.lotNo}`, l.bundleNo && `bundle ${l.bundleNo}`]).filter(Boolean))]
    const onTheRoad = t.mode === 'IN_TRANSIT'
    steps.push({
      at: t.transferDate,
      phase: 'production',
      title: onTheRoad
        ? `${pcsOf(qty)} sent from ${t.fromWarehouse.name} to ${t.toWarehouse.name}, on the road through ${t.transitWarehouse?.name ?? 'transit'}`
        : `${pcsOf(qty)} moved from ${t.fromWarehouse.name} to ${t.toWarehouse.name}`,
      detail: [sizesSaid(t.lines.map((l) => ({ size: l.size, qty: n(l.qty) }))), ...marks, t.notes].filter(Boolean).join(' · ') || null,
      ref: t.transferNumber,
      by: t.movedBy?.name,
      undone: Boolean(t.cancelledAt),
    })
    // Each step of goods on the road: what arrived (and damaged), what went back, what was lost.
    const sizeOf = new Map(t.lines.map((l) => [l.id, l.size]))
    for (const r of t.receipts) {
      const good = r.lines.reduce((s, l) => s + n(l.qty), 0)
      const damaged = r.lines.reduce((s, l) => s + n(l.damagedQty), 0)
      steps.push({
        at: r.receivedAt,
        phase: 'production',
        title:
          r.kind === 'RECEIVED'
            ? `${pcsOf(good + damaged)} received at ${t.toWarehouse.name}${damaged > 0 ? `, ${pcsOf(damaged)} of it damaged` : ''}`
            : r.kind === 'RETURNED'
              ? `${pcsOf(good)} sent back to ${t.fromWarehouse.name}`
              : `${pcsOf(good)} written off as lost on the way`,
        detail: [sizesSaid(r.lines.map((l) => ({ size: sizeOf.get(l.transferLineId) ?? null, qty: n(l.qty) + n(l.damagedQty) }))), r.notes].filter(Boolean).join(' · ') || null,
        ref: t.transferNumber,
        by: r.by?.name,
      })
    }
  }
  return steps
}

// ── A customer, a style ─────────────────────────────────────────────────────

/** Orders as rows: what each asked for, how far it has got. */
async function orderRows(soIds: string[]) {
  if (!soIds.length) return []
  const [sos, garments] = await Promise.all([
    prisma.salesOrder.findMany({
      where: { id: { in: soIds } },
      select: {
        id: true,
        soNumber: true,
        brand: { select: { name: true, type: true } },
        status: true,
        orderDate: true,
        deliveryDate: true,
        customerPORef: true,
        customer: { select: { id: true, name: true } },
        lines: { select: { totalQty: true, deliveredQty: true, styleCode: true, color: true } },
        manufacturingOrders: { where: { deletedAt: null }, select: { id: true, moNumber: true, totalCutQty: true, totalPackedQty: true, status: true } },
        deliveryChallans: { where: { dispatchedAt: { not: null }, cancelledAt: null }, select: { lines: { select: { qty: true } } } },
      },
      orderBy: { orderDate: 'desc' },
    }),
    prisma.garment.groupBy({ by: ['soId', 'status'], where: { soId: { in: soIds } }, _count: { _all: true } }),
  ])
  const count = (soId: string, status: string) => garments.find((g) => g.soId === soId && g.status === status)?._count._all ?? 0
  return sos.map((s) => ({
    id: s.id,
    soNumber: s.soNumber,
    status: s.status,
    orderDate: s.orderDate,
    deliveryDate: s.deliveryDate,
    poRef: s.customerPORef,
    customer: s.customer,
    styles: [...new Set(s.lines.map((l) => [l.styleCode, l.color].filter(Boolean).join(' ')).filter(Boolean))],
    mos: s.manufacturingOrders.map((m) => ({ id: m.id, moNumber: m.moNumber, status: m.status })),
    ordered: s.lines.reduce((t, l) => t + n(l.totalQty), 0),
    cut: s.manufacturingOrders.reduce((t, m) => t + m.totalCutQty, 0),
    packed: s.manufacturingOrders.reduce((t, m) => t + m.totalPackedQty, 0),
    inStore: count(s.id, 'IN_STOCK') + count(s.id, 'PACKED'),
    despatched: Math.max(count(s.id, 'DISPATCHED'), s.deliveryChallans.reduce((t, c) => t + c.lines.reduce((u, l) => u + n(l.qty), 0), 0)),
    delivered: s.lines.reduce((t, l) => t + n(l.deliveredQty), 0),
  }))
}

const sumOf = (rows: Awaited<ReturnType<typeof orderRows>>, k: 'ordered' | 'cut' | 'packed' | 'inStore' | 'despatched' | 'delivered') => rows.reduce((t, r) => t + r[k], 0)

/** A customer: every order they have placed, and how far each has got. */
export async function customerTrace(id: string) {
  const c = await prisma.customer.findUnique({
    where: { id },
    select: { id: true, code: true, name: true, billingCity: true, billingState: true, phone: true, email: true, gstin: true, salesOrders: { where: { status: { not: 'CANCELLED' } }, select: { id: true } } },
  })
  if (!c) throw new AppError('That customer does not exist', 404, 'NOT_FOUND')
  const orders = await orderRows(c.salesOrders.map((s) => s.id))
  return {
    customer: { id: c.id, code: c.code, name: c.name, city: [c.billingCity, c.billingState].filter(Boolean).join(', '), phone: c.phone, email: c.email, gstin: c.gstin },
    figures: { orders: orders.length, ordered: sumOf(orders, 'ordered'), cut: sumOf(orders, 'cut'), packed: sumOf(orders, 'packed'), inStore: sumOf(orders, 'inStore'), despatched: sumOf(orders, 'despatched') },
    orders,
  }
}

/** A style: every order it was made on, and where its pieces are. */
export async function styleTrace(id: string) {
  const s = await prisma.style.findUnique({
    where: { id },
    select: { id: true, code: true, name: true, imageUrl: true, mrp: true, composition: true, fabricType: true, fabricItem: { select: { name: true } }, category: true, season: true, colors: true },
  })
  if (!s) throw new AppError('That style does not exist', 404, 'NOT_FOUND')
  const lines = await prisma.mOLine.findMany({
    where: { styleId: id },
    select: { color: true, totalQty: true, mo: { select: { id: true, moNumber: true, status: true, soId: true, totalCutQty: true, totalPackedQty: true, createdAt: true, so: { select: { soNumber: true, customer: { select: { id: true, name: true } } } } } } },
    orderBy: { mo: { createdAt: 'desc' } },
  })
  const pieces = await piecesOf({ item: { styleId: id } })
  const byMo = new Map<string, { id: string; moNumber: string; status: string; soId: string | null; soNumber: string | null; customer: { id: string; name: string } | null; colors: string[]; qty: number; cut: number; packed: number; createdAt: Date }>()
  for (const l of lines) {
    const row = byMo.get(l.mo.id) ?? {
      id: l.mo.id,
      moNumber: l.mo.moNumber,
      status: l.mo.status,
      soId: l.mo.soId,
      soNumber: l.mo.so?.soNumber ?? null,
      customer: l.mo.so?.customer ?? null,
      colors: [],
      qty: 0,
      cut: l.mo.totalCutQty,
      packed: l.mo.totalPackedQty,
      createdAt: l.mo.createdAt,
    }
    row.colors.push(l.color)
    row.qty += l.totalQty
    byMo.set(l.mo.id, row)
  }
  const orders = [...byMo.values()]
  return {
    // The linked fabric item's name over a typed one (2 Dec 2026).
    style: { ...s, fabricType: s.fabricItem?.name ?? s.fabricType, mrp: s.mrp == null ? null : n(s.mrp) },
    figures: {
      orders: orders.length,
      planned: orders.reduce((t, o) => t + o.qty, 0),
      tagged: pieces.tagged,
      inStore: (pieces.totals.IN_STOCK ?? 0) + (pieces.totals.PACKED ?? 0),
      despatched: pieces.totals.DISPATCHED ?? 0,
    },
    orders,
    pieces,
  }
}

/** Every store movement's phase and plain title, by the ledger's own transaction type and which way it moved. */
const LEDGER_MOVE: Record<string, { phase: Phase; in: string; out: string }> = {
  PURCHASE: { phase: 'purchase', in: 'Received', out: 'Purchase return' },
  SALE: { phase: 'despatch', in: 'Sales return', out: 'Despatched' },
  TRANSFER: { phase: 'store', in: 'Transferred in', out: 'Transferred out' },
  ADJUSTMENT: { phase: 'store', in: 'Stock count — added', out: 'Stock count — removed' },
  RETURN: { phase: 'return', in: 'Returned to store', out: 'Returned from store' },
  OPENING: { phase: 'store', in: 'Opening stock', out: 'Opening stock reversed' },
  ISSUE: { phase: 'material', in: 'Issue reversed', out: 'Issued' },
  PRODUCTION: { phase: 'production', in: 'Finished goods received', out: 'Consumed in production' },
  CUSTOMER_MATERIAL: { phase: 'material', in: "Customer's material received", out: "Returned to the customer" },
  REALLOCATION: { phase: 'store', in: 'Brand share moved in', out: 'Brand share moved out' },
}

/**
 * One item (a SKU): every time it moved in or out of a store, and — for raw
 * material issued to a manufacturing order — what became of that order
 * afterwards (cut, finished goods received), so its story does not go dark
 * the moment it leaves the store. Fixed-asset tags and a garment's own trace
 * cover what happens to a piece once it is a finished good; this is the
 * item's side of the same story.
 *
 * Opening work-in-progress placed straight onto the production floor names
 * no item at all when it is entered, so it cannot appear here — only a
 * change to that entry screen could close that, and is not done by this.
 */
export async function itemTrace(id: string) {
  const item = await prisma.item.findUnique({
    where: { id },
    select: {
      id: true,
      code: true,
      name: true,
      type: true,
      color: true,
      size: true,
      isToolOrDie: true,
      uom: { select: { symbol: true } },
      category: { select: { id: true, name: true, parent: { select: { id: true, name: true } } } },
      style: { select: { code: true, name: true } },
    },
  })
  if (!item) throw new AppError('That item does not exist', 404, 'NOT_FOUND')
  const unit = item.uom.symbol

  const moves = await prisma.stockLedger.findMany({
    where: { itemId: id },
    orderBy: { transactionDate: 'desc' },
    take: 500,
    select: {
      id: true,
      transactionType: true,
      transactionDate: true,
      inQty: true,
      outQty: true,
      unitRate: true,
      notes: true,
      referenceType: true,
      referenceId: true,
      warehouse: { select: { name: true } },
      size: { select: { code: true } },
      createdBy: { select: { name: true } },
    },
  })
  const docs = await movementDocs(moves.map((m) => m.id))
  // Oldest first, as Timeline expects — moves above was fetched newest-first so `take` keeps the latest 500, not the earliest.
  const ledger: Step[] = [...moves].reverse().map((m) => {
    const inQty = n(m.inQty)
    const outQty = n(m.outQty)
    const moving = inQty > 0 ? inQty : outQty
    const kind = LEDGER_MOVE[m.transactionType] ?? { phase: 'store' as Phase, in: m.transactionType, out: m.transactionType }
    const d = docs.get(m.id)
    return {
      at: m.transactionDate,
      phase: kind.phase,
      title: inQty > 0 ? kind.in : kind.out,
      detail:
        [
          moving ? `${moving.toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${unit}` : null,
          m.warehouse?.name ?? null,
          m.size ? `size ${m.size.code}` : null,
          d?.partyName ?? null,
          m.notes,
        ]
          .filter(Boolean)
          .join(' · ') || null,
      ref: d?.doc ?? null,
      by: m.createdBy?.name ?? null,
    }
  })

  // Issued to a requisition that named a manufacturing order: which order, how
  // much, and — the order's own cutting and finished-goods receipts — what
  // happened to it afterwards.
  const issues = moves.filter((m) => m.transactionType === 'ISSUE' && m.referenceType === ISSUE_REF && m.referenceId)
  const mrIds = [...new Set(issues.map((m) => m.referenceId!))]
  const mrs = mrIds.length
    ? await prisma.materialRequisition.findMany({ where: { id: { in: mrIds } }, select: { id: true, mrNumber: true, moId: true } })
    : []
  const mrById = new Map(mrs.map((r) => [r.id, r]))
  const moIds = [...new Set(mrs.map((r) => r.moId).filter((x): x is string => !!x))]

  const [mos, cuts, receipts] = await Promise.all([
    moIds.length
      ? prisma.manufacturingOrder.findMany({
          where: { id: { in: moIds } },
          select: {
            id: true,
            moNumber: true,
            status: true,
            so: { select: { soNumber: true, customer: { select: { name: true } } } },
            lines: { select: { style: { select: { code: true } }, color: true }, take: 3 },
          },
        })
      : [],
    moIds.length
      ? prisma.cuttingOrder.findMany({
          where: { moId: { in: moIds }, fabricItemId: id, status: { not: 'CANCELLED' } },
          select: { moId: true, cutDate: true, actualPieces: true, fabricUsed: true },
          orderBy: { cutDate: 'asc' },
        })
      : [],
    moIds.length
      ? prisma.finishedGoodsReceipt.findMany({
          where: { moId: { in: moIds }, cancelledAt: null },
          select: { moId: true, receiptDate: true, lines: { select: { qty: true } } },
          orderBy: { receiptDate: 'asc' },
        })
      : [],
  ])
  const moById = new Map(mos.map((m) => [m.id, m]))
  const issuedByMo = new Map<string, number>()
  for (const m of issues) {
    const mr = mrById.get(m.referenceId!)
    if (!mr?.moId) continue
    issuedByMo.set(mr.moId, (issuedByMo.get(mr.moId) ?? 0) + n(m.outQty))
  }
  const cutsByMo = new Map<string, { qty: number; pieces: number; at: Date }[]>()
  for (const c of cuts) cutsByMo.set(c.moId, [...(cutsByMo.get(c.moId) ?? []), { qty: n(c.fabricUsed), pieces: c.actualPieces, at: c.cutDate }])
  const fgByMo = new Map<string, { qty: number; at: Date }[]>()
  for (const r of receipts) {
    const qty = r.lines.reduce((t, l) => t + n(l.qty), 0)
    fgByMo.set(r.moId!, [...(fgByMo.get(r.moId!) ?? []), { qty, at: r.receiptDate }])
  }
  const orders = [...issuedByMo.entries()]
    .map(([moId, issuedQty]) => {
      const mo = moById.get(moId)
      if (!mo) return null
      const cutRows = cutsByMo.get(moId) ?? []
      const fgRows = fgByMo.get(moId) ?? []
      return {
        moId,
        moNumber: mo.moNumber,
        status: mo.status,
        soNumber: mo.so?.soNumber ?? null,
        customer: mo.so?.customer.name ?? null,
        styles: mo.lines.map((l) => `${l.style.code}${l.color ? ` ${l.color}` : ''}`),
        issuedQty,
        // Only set for the fabric actually cut on this order's own lays.
        cut: cutRows.length ? { qty: cutRows.reduce((t, c) => t + c.qty, 0), pieces: cutRows.reduce((t, c) => t + c.pieces, 0), at: cutRows[cutRows.length - 1].at } : null,
        fgReceived: fgRows.length ? { qty: fgRows.reduce((t, r) => t + r.qty, 0), at: fgRows[fgRows.length - 1].at } : null,
      }
    })
    .filter((o): o is NonNullable<typeof o> => o !== null)
    .sort((a, b) => b.issuedQty - a.issuedQty)

  return {
    item: {
      ...item,
      category: item.category.parent?.name ?? item.category.name,
      unit,
    },
    figures: {
      orders: orders.length,
      issued: orders.reduce((t, o) => t + o.issuedQty, 0),
    },
    orders,
    ledger,
  }
}

// ── Advanced search: pieces by customer, style, order, colour, size, status, date ──

/**
 * What the filters can offer, with the links between them — an order's
 * customer, an MO's order and styles — so picking a customer can narrow the
 * order list to theirs.
 *
 * Customers, orders, MOs and styles come from every manufacturing order, tagged
 * or not: each has a whole story to open even before a garment tag is made.
 * Colours and sizes only narrow the tagged pieces, so they come from those.
 */
export async function filterOptions() {
  const [byItem, bySize] = await Promise.all([
    prisma.garment.groupBy({ by: ['itemId'], _count: { _all: true } }),
    prisma.garment.groupBy({ by: ['sizeId'], _count: { _all: true } }),
  ])
  const [mos, items, sizes] = await Promise.all([
    prisma.manufacturingOrder.findMany({
      select: {
        id: true,
        moNumber: true,
        soId: true,
        so: { select: { soNumber: true, customerPORef: true, customer: { select: { id: true, name: true } } } },
        lines: { select: { styleId: true, style: { select: { id: true, code: true, name: true } } } },
      },
      orderBy: { createdAt: 'desc' },
      take: 2000,
    }),
    prisma.item.findMany({ where: { id: { in: byItem.map((r) => r.itemId) } }, select: { color: true, style: { select: { id: true, code: true, name: true } } } }),
    prisma.size.findMany({ where: { id: { in: bySize.map((r) => r.sizeId).filter((x): x is string => !!x) } }, select: { id: true, code: true, sequence: true }, orderBy: { sequence: 'asc' } }),
  ])
  const customers = new Map<string, { id: string; name: string }>()
  const sos = new Map<string, { id: string; soNumber: string; poRef: string | null; customerId: string; customer: string }>()
  for (const m of mos) {
    if (!m.so || !m.soId) continue
    customers.set(m.so.customer.id, m.so.customer)
    sos.set(m.soId, { id: m.soId, soNumber: m.so.soNumber, poRef: m.so.customerPORef, customerId: m.so.customer.id, customer: m.so.customer.name })
  }
  const styles = new Map<string, { id: string; code: string; name: string }>()
  for (const m of mos) for (const l of m.lines) styles.set(l.style.id, l.style)
  for (const i of items) if (i.style) styles.set(i.style.id, i.style)
  return {
    customers: [...customers.values()].sort((a, b) => a.name.localeCompare(b.name)),
    sos: [...sos.values()],
    mos: mos.map((m) => ({ id: m.id, moNumber: m.moNumber, soId: m.soId, customerId: m.so?.customer.id ?? null, styleIds: [...new Set(m.lines.map((l) => l.styleId))] })),
    styles: [...styles.values()].sort((a, b) => a.code.localeCompare(b.code)),
    colors: [...new Set(items.map((i) => i.color).filter((c): c is string => !!c))].sort(),
    sizes: sizes.map((s) => ({ id: s.id, code: s.code })),
  }
}

export interface PieceFilter {
  q?: string
  customerId?: string
  styleId?: string
  soId?: string
  moId?: string
  color?: string
  sizeId?: string
  status?: string
  from?: string
  to?: string
  page?: number
}

/**
 * The pieces every filter given and what was typed pick out: `base` in any
 * state, `where` narrowed to the state chosen. Label printing uses it too, so
 * a filtered list prints exactly the pieces it shows.
 */
export function piecesWhere(f: PieceFilter) {
  const and: Prisma.GarmentWhereInput[] = []
  if (f.customerId) and.push({ mo: { so: { customerId: f.customerId } } })
  if (f.soId) and.push({ mo: { soId: f.soId } })
  if (f.moId) and.push({ moId: f.moId })
  if (f.styleId) and.push({ item: { styleId: f.styleId } })
  if (f.color) and.push({ item: { color: { equals: f.color, mode: 'insensitive' } } })
  if (f.sizeId) and.push({ sizeId: f.sizeId })
  if (f.from || f.to) {
    and.push({ fgReceipt: { receiptDate: { ...(f.from ? { gte: new Date(f.from) } : {}), ...(f.to ? { lte: new Date(`${f.to}T23:59:59.999Z`) } : {}) } } })
  }
  const q = f.q?.trim()
  if (q && q.length >= 2) {
    const like = { contains: q, mode: 'insensitive' as const }
    const digits = q.replace(/^g-?/i, '').replace(/^0+/, '')
    and.push({
      OR: [
        ...(/^\d+$/.test(digits) ? [{ code: { contains: digits } }] : []),
        { code: like },
        { item: { style: { code: like } } },
        { item: { color: like } },
        { mo: { moNumber: like } },
        { mo: { so: { soNumber: like } } },
        { mo: { so: { customerPORef: like } } },
        { mo: { so: { customer: { name: like } } } },
        { dc: { dcNumber: like } },
        { fgReceipt: { fgrNumber: like } },
        { bundle: { code: like } },
        { bundle: { cuttingOrder: { lotNo: like } } },
      ],
    })
  }
  const base: Prisma.GarmentWhereInput = and.length ? { AND: and } : {}
  const where: Prisma.GarmentWhereInput = f.status ? { ...base, status: f.status as Prisma.GarmentWhereInput['status'] } : { ...base, status: { not: 'VOID' } }
  return { base, where }
}

/** Tagged pieces matching every filter given, and what was typed — 50 a page, with the count in each state. */
export async function findPieces(f: PieceFilter) {
  const { base, where } = piecesWhere(f)
  const page = Math.max(1, f.page ?? 1)
  const [total, notPrinted, counts, rows] = await Promise.all([
    prisma.garment.count({ where }),
    prisma.garment.count({ where: { AND: [where, { printCount: 0 }] } }),
    prisma.garment.groupBy({ by: ['status'], where: base, _count: { _all: true } }),
    prisma.garment.findMany({
      where,
      select: {
        id: true,
        code: true,
        status: true,
        grade: true,
        printCount: true,
        size: { select: { code: true } },
        item: { select: { color: true, style: { select: { code: true } } } },
        warehouse: { select: { name: true } },
        dc: { select: { dcNumber: true } },
        mo: { select: { moNumber: true, so: { select: { soNumber: true, customer: { select: { name: true } } } } } },
        fgReceipt: { select: { receiptDate: true } },
        bundle: { select: { cuttingOrder: { select: { lotNo: true } } } },
      },
      orderBy: { code: 'asc' },
      skip: (page - 1) * 50,
      take: 50,
    }),
  ])
  return {
    total,
    notPrinted,
    page,
    pages: Math.max(1, Math.ceil(total / 50)),
    counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])),
    rows: rows.map((g) => ({
      id: g.id,
      code: g.code,
      status: g.status,
      grade: g.grade,
      printed: g.printCount > 0,
      style: g.item.style?.code ?? '',
      color: g.item.color ?? '',
      size: g.size?.code ?? '',
      customer: g.mo.so?.customer.name ?? null,
      soNumber: g.mo.so?.soNumber ?? null,
      moNumber: g.mo.moNumber,
      store: g.warehouse.name,
      dcNumber: g.dc?.dcNumber ?? null,
      receivedOn: g.fgReceipt.receiptDate,
      lot: g.bundle?.cuttingOrder?.lotNo ?? null,
    })),
  }
}

// ── Materials: what the order asked for, was given, and what was bought for it ──

/** Pieces of material as text: "120 mtr Cotton Oxford". */
const amount = (q: number, unit: string | null | undefined, item: string) => `${Number(q.toFixed(3)).toLocaleString('en-IN')} ${unit ?? ''} ${item}`.replace(/\s+/g, ' ').trim()

/**
 * A material by name, with a fabric's design and colour (a thread's colour)
 * after it: "Cotton Twill (Design No: 1164 · Colour: Navy)", so same-name
 * fabrics read apart in the history.
 */
const named = (i: { name: string; designNo?: string | null; color?: string | null; styleId?: string | null }) => {
  const shade = itemShadeText(i)
  return shade ? `${i.name} (${shade})` : i.name
}

/**
 * An order's materials, start to finish: each requisition line — what was
 * asked for, what the store gave, what had to be bought — and, for what was
 * bought, the purchase orders raised and the goods received on them; with
 * each of those as dated steps for the history.
 */
export async function materialsOf(moIds: string[], soId: string | null, db: Prisma.TransactionClient = prisma) {
  const mrs = await db.materialRequisition.findMany({
    where: { OR: [{ moId: { in: moIds } }, ...(soId ? [{ soId, moId: null }] : [])] },
    select: {
      id: true,
      mrNumber: true,
      status: true,
      createdAt: true,
      approvedAt: true,
      closedAt: true,
      department: { select: { name: true } },
      raisedBy: { select: { name: true } },
      approvedBy: { select: { name: true } },
      issuedBy: { select: { name: true } },
      lines: {
        select: {
          id: true,
          requestedQty: true,
          issuedQty: true,
          returnedQty: true,
          purchaseQty: true,
          item: { select: { code: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
          // Orders in the bin or called off were never bought; a cancelled receipt never came.
          poLines: {
            where: { po: { deletedAt: null, status: { not: 'CANCELLED' } } },
            select: {
              qty: true,
              po: { select: { id: true, poNumber: true, poDate: true, createdAt: true, status: true, supplier: { select: { name: true } }, createdBy: { select: { name: true } } } },
              grnLines: { where: { grn: { status: { not: 'CANCELLED' } } }, orderBy: { grn: { grnDate: 'asc' } }, select: { acceptedQty: true, grn: { select: { id: true, grnNumber: true, grnDate: true, status: true, createdBy: { select: { name: true } } } } } },
            },
          },
        },
      },
    },
    orderBy: { createdAt: 'asc' },
  })
  const moved = mrs.length
    ? await db.stockLedger.findMany({
        where: { referenceType: { in: ['MATERIAL_REQUISITION', 'MR_RETURN', 'MR_RETURN_CANCELLED'] }, referenceId: { in: mrs.map((m) => m.id) } },
        select: { referenceId: true, referenceType: true, transactionDate: true, createdAt: true, inQty: true, outQty: true, item: { select: { name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } } },
        orderBy: { createdAt: 'asc' },
      })
    : []

  const steps: Step[] = []
  for (const r of mrs) {
    // Asked for: a detail once the store has handed it over, a step while it waits.
    const handedOver = moved.some((m) => m.referenceId === r.id && m.referenceType === 'MATERIAL_REQUISITION')
    steps.push({ at: r.createdAt, phase: 'material', title: 'Materials asked for', detail: `${r.lines.length} ${r.lines.length === 1 ? 'item' : 'items'} for ${r.department.name}`, ref: r.mrNumber, by: r.raisedBy?.name, minor: handedOver })
    if (r.approvedAt) steps.push({ at: r.approvedAt, phase: 'material', title: 'Material request approved', ref: r.mrNumber, by: r.approvedBy?.name, minor: true })
    // What the store handed over, as it happened — a requisition is often issued in parts.
    const mine = moved.filter((m) => m.referenceId === r.id)
    const batches = new Map<string, typeof mine>()
    for (const m of mine) {
      const key = `${m.referenceType}|${m.createdAt.toISOString().slice(0, 16)}`
      batches.set(key, [...(batches.get(key) ?? []), m])
    }
    for (const list of batches.values()) {
      const back = list[0].referenceType === 'MR_RETURN'
      // A floor return entered by mistake and taken back.
      const undone = list[0].referenceType === 'MR_RETURN_CANCELLED'
      const what = list.map((m) => amount(Number(back ? m.inQty : m.outQty), m.item.uom?.symbol, named(m.item))).join(', ')
      steps.push({
        at: list[0].createdAt,
        phase: 'material',
        title: back ? 'Materials returned to the store' : undone ? 'Floor return cancelled' : 'Materials issued',
        detail: back || undone ? what : `${what} to ${r.department.name}`,
        ref: r.mrNumber,
        by: back || undone ? null : r.issuedBy?.name,
      })
    }
  }
  // Purchase orders and goods receipts for what had to be bought, each once.
  const seenPo = new Set<string>()
  const seenGrn = new Set<string>()
  for (const r of mrs) {
    for (const l of r.lines) {
      for (const pl of l.poLines) {
        const po = pl.po
        if (!seenPo.has(po.id)) {
          seenPo.add(po.id)
          const forThis = r.lines.flatMap((x) => x.poLines.filter((y) => y.po.id === po.id).map((y) => amount(Number(y.qty), x.item.uom?.symbol, named(x.item))))
          steps.push({ at: po.createdAt, phase: 'purchase', title: `Purchase order raised with ${po.supplier.name}`, detail: forThis.join(', '), ref: po.poNumber, by: po.createdBy?.name })
        }
        for (const gl of pl.grnLines) {
          const g = gl.grn
          if (seenGrn.has(g.id)) continue
          seenGrn.add(g.id)
          steps.push({ at: g.grnDate, phase: 'purchase', title: 'Goods received from the supplier', detail: `${amount(Number(gl.acceptedQty), l.item.uom?.symbol, named(l.item))} · ${po.supplier.name}`, ref: g.grnNumber, by: g.createdBy?.name })
        }
      }
    }
  }

  const lines = mrs.flatMap((r) =>
    r.lines.map((l) => ({
      mrNumber: r.mrNumber,
      department: r.department.name,
      status: r.closedAt ? 'CLOSED' : r.status,
      item: l.item.name,
      code: l.item.code,
      designNo: l.item.designNo,
      color: l.item.color,
      styleId: l.item.styleId,
      unit: l.item.uom?.symbol ?? '',
      asked: n(l.requestedQty),
      issued: n(l.issuedQty),
      returned: n(l.returnedQty),
      toBuy: l.purchaseQty == null ? 0 : n(l.purchaseQty),
      ordered: l.poLines.reduce((s, x) => s + n(x.qty), 0),
      received: l.poLines.reduce((s, x) => s + x.grnLines.reduce((t, g) => t + n(g.acceptedQty), 0), 0),
      purchases: l.poLines.map((x) => ({
        poNumber: x.po.poNumber,
        supplier: x.po.supplier.name,
        date: x.po.poDate,
        qty: n(x.qty),
        receipts: x.grnLines.map((g) => ({ grnNumber: g.grn.grnNumber, date: g.grn.grnDate, qty: n(g.acceptedQty) })),
      })),
    })),
  )
  return { lines, steps }
}
