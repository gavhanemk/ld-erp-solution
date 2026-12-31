import type { JobWorkChargeSource, JobWorkProposalKind, LossPaidBy, Prisma, RateBasis } from '@prisma/client'
import { recordMovement, balanceOf, partsForValue, sharesOf } from '../stock.service'

/**
 * What we owe a job worker, and what they owe us (docs/15 §15, Phase 4).
 *
 * Charges (R30; owner, 12 Dec 2026): the job worker earns the order's rate on
 * every piece they worked on — passed, B-grade, rejected, damaged — unless the
 * piece's loss reason says they pay. On an inspected order the charge is made at
 * inspection; on one with no inspection, at receipt, for the good pieces. It
 * goes into the stock value of those pieces (R46: OUT of the hold at its value,
 * IN at value + charge), our own goods only — a customer's stay at ₹0. An order
 * with no rate makes the charge "rate missing": no amount and no value until a
 * manager sets the rate, which then adds the value to the pieces still in stock.
 *
 * Proposals (R37): what the job worker pays for — damaged, rejected, lost, and
 * process loss above the allowance — made when it happens, at the value frozen
 * on the receipt line for pieces (D1) and the rate the input left at for input.
 */

type Tx = Prisma.TransactionClient

const round2 = (n: number) => Math.round(n * 100) / 100
const round3 = (n: number) => Math.round(n * 1000) / 1000
const round4 = (n: number) => Math.round(n * 10000) / 10000

/** The job worker earns the charge on a piece unless its loss reason says they pay. */
export const earnsCharge = (paidBy: LossPaidBy | null | undefined) => paidBy !== 'VENDOR'

/**
 * The quantity a charge is counted in (docs/15 §15.2): pieces; dozens; or, per
 * metre or kg, the input the pieces used (pieces ÷ the line's yield), so cutting
 * at ₹/m charges the 976 m behind 610 sets and dyeing at ₹/m the metres dyed.
 * Pieces washed by the kg are counted at what they weighed when they came back;
 * embroidery per 1,000 stitches at the stitches in one piece.
 */
export function chargeQty(basis: RateBasis, pieces: number, yieldPerInput: number, per?: { kgPerPiece?: number | null; stitchesPerPiece?: number | null }) {
  if (basis === 'PER_DOZEN') return round3(pieces / 12)
  if (basis === 'PER_KG' && per?.kgPerPiece && per.kgPerPiece > 0) return round3(pieces * per.kgPerPiece)
  if (basis === 'PER_METRE' || basis === 'PER_KG') return round3(yieldPerInput > 0 ? pieces / yieldPerInput : pieces)
  if (basis === 'PER_1000_STITCHES') return round3(per?.stitchesPerPiece && per.stitchesPerPiece > 0 ? (pieces * per.stitchesPerPiece) / 1000 : 0)
  return round3(pieces)
}

/** An order line's terms for charging: who, how, and at what rate (the line's own, else the order's). */
export async function chargeTerms(tx: Tx, orderLineId: string) {
  const ol = await tx.jobWorkOrderLine.findUniqueOrThrow({
    where: { id: orderLineId },
    select: {
      id: true,
      rateOverride: true,
      yieldPerInput: true,
      stitchesPerPiece: true,
      order: { select: { id: true, orderNumber: true, vendorId: true, rate: true, rateBasis: true, inspectionRequired: true, stitchesPerPiece: true } },
    },
  })
  const rate = ol.rateOverride != null ? Number(ol.rateOverride) : ol.order.rate != null ? Number(ol.order.rate) : null
  return {
    orderId: ol.order.id,
    orderNumber: ol.order.orderNumber,
    orderLineId: ol.id,
    jobWorkerId: ol.order.vendorId,
    basis: ol.order.rateBasis,
    rate,
    yieldPerInput: Number(ol.yieldPerInput),
    stitchesPerPiece: ol.stitchesPerPiece ?? ol.order.stitchesPerPiece ?? null,
    /** Washed by the kg: what one piece weighed as it came back, set by the caller from the receipt. */
    kgPerPiece: null as number | null,
  }
}

/** The weight one piece of a receipt line came back at, for an order priced per kg of pieces. */
export const kgPerPieceOf = (l: { weightKg: Prisma.Decimal | number | null; receivedQty: Prisma.Decimal | number; rejectedQty?: Prisma.Decimal | number | null }) => {
  const pieces = Number(l.receivedQty) + Number(l.rejectedQty ?? 0)
  return l.weightKg != null && Number(l.weightKg) > 0 && pieces > 0 ? Number(l.weightKg) / pieces : null
}
/**
 * A Production Floor order's terms (Phase 5): the floor's orders have no lines —
 * their challans carry bundles — so the order's own rate, counted in pieces.
 */
export async function orderChargeTerms(tx: Tx, orderId: string) {
  const o = await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: orderId }, select: { id: true, orderNumber: true, vendorId: true, rate: true, rateBasis: true, stitchesPerPiece: true } })
  return {
    orderId: o.id,
    orderNumber: o.orderNumber,
    orderLineId: null as string | null,
    jobWorkerId: o.vendorId,
    basis: o.rateBasis,
    rate: o.rate != null ? Number(o.rate) : null,
    yieldPerInput: 1,
    stitchesPerPiece: o.stitchesPerPiece ?? null,
    kgPerPiece: null as number | null,
  }
}

export type ChargeTerms = Omit<Awaited<ReturnType<typeof chargeTerms>>, 'orderLineId'> & { orderLineId: string | null }

/**
 * What a charge on these pieces would be: its quantity in the order's basis and
 * its amount (null while the order has no rate). A lump-sum order charges once,
 * when it completes, so nothing per piece.
 */
export function chargeFor(terms: ChargeTerms, pieces: number) {
  if (!(pieces > 0)) return null
  // A lump-sum order: a row that only records the pieces and where they went (nothing to bill on its own);
  // the lump is charged once when the order is done and spread over these, as a late rate is.
  if (terms.basis === 'LUMP_SUM') return { pieces: round3(pieces), qty: 0, amount: 0 }
  const qty = chargeQty(terms.basis, pieces, terms.yieldPerInput, terms)
  // Per 1,000 stitches with no stitch count is a charge with no amount yet, as a missing rate is.
  const counted = terms.basis !== 'PER_1000_STITCHES' || qty > 0
  return { pieces: round3(pieces), qty, amount: terms.rate == null || !counted ? null : round2(qty * terms.rate) }
}

/**
 * Records a charge. `valueAdded` is what of it the caller put into stock value
 * with the pieces (our own goods with a rate); the rest is expense only.
 */
export async function recordCharge(
  tx: Tx,
  a: {
    terms: ChargeTerms
    source: JobWorkChargeSource
    pieces: number
    returnLineId?: string | null
    inspectionLineId?: string | null
    /** A Production Floor vendor return (source FLOOR_RETURN). */
    wipEventId?: string | null
    /** Garments back from a complete outsource, through Incoming QC (Part 5). */
    piecesLineId?: string | null
    warehouseId?: string | null
    grade?: string | null
    chargeDate?: Date
    valueAdded: number
  },
) {
  const c = chargeFor(a.terms, a.pieces)
  if (!c) return null
  return tx.jobWorkCharge.create({
    data: {
      orderId: a.terms.orderId,
      orderLineId: a.terms.orderLineId,
      jobWorkerId: a.terms.jobWorkerId,
      source: a.source,
      returnLineId: a.returnLineId ?? null,
      inspectionLineId: a.inspectionLineId ?? null,
      wipEventId: a.wipEventId ?? null,
      piecesLineId: a.piecesLineId ?? null,
      chargeDate: a.chargeDate ?? new Date(),
      pieces: c.pieces,
      qty: c.qty,
      basis: a.terms.basis,
      rate: a.terms.basis === 'LUMP_SUM' ? 0 : a.terms.rate,
      amount: c.amount,
      warehouseId: a.warehouseId ?? null,
      grade: a.grade ?? null,
      valueAdded: round2(a.valueAdded),
    },
    select: { id: true, amount: true },
  })
}

/** A debit-note proposal: what the job worker pays for (R37), at a value per unit frozen now (D1). */
export async function propose(
  tx: Tx,
  a: {
    terms: ChargeTerms
    kind: JobWorkProposalKind
    qty: number
    valuePerUnit: number
    /** The exact amount, when it was frozen as a total (excess loss); else qty × value per unit. */
    amount?: number
    returnLineId?: string | null
    inspectionLineId?: string | null
    reasonId?: string | null
    warehouseId?: string | null
    grade?: string | null
    /** A Production Floor vendor return, and the piece it is (it has no receipt line). */
    wipEventId?: string | null
    itemId?: string | null
    sizeId?: string | null
    /** Garments back from a complete outsource, rejected or damaged at Incoming QC (Part 5). */
    piecesLineId?: string | null
  },
) {
  if (!(a.qty > 0)) return null
  return tx.jobWorkProposal.create({
    data: {
      orderId: a.terms.orderId,
      orderLineId: a.terms.orderLineId,
      jobWorkerId: a.terms.jobWorkerId,
      kind: a.kind,
      qty: round3(a.qty),
      valuePerUnit: round4(a.valuePerUnit),
      amount: round2(a.amount ?? a.qty * a.valuePerUnit),
      returnLineId: a.returnLineId ?? null,
      inspectionLineId: a.inspectionLineId ?? null,
      reasonId: a.reasonId ?? null,
      warehouseId: a.warehouseId ?? null,
      grade: a.grade ?? null,
      wipEventId: a.wipEventId ?? null,
      itemId: a.itemId ?? null,
      sizeId: a.sizeId ?? null,
      piecesLineId: a.piecesLineId ?? null,
    },
    select: { id: true, amount: true },
  })
}

/**
 * Refuses to undo a receipt or an inspection once its charges are billed or a
 * debit note has been raised from it, and otherwise removes its charges and
 * its undecided proposals (a dismissed one goes with it: the thing it was about
 * is gone).
 */
export async function undoChargesOf(tx: Tx, where: { returnLineIds?: string[]; inspectionLineIds?: string[]; wipEventIds?: string[] }, label: string) {
  const or: Prisma.JobWorkChargeWhereInput[] = []
  if (where.returnLineIds?.length) or.push({ returnLineId: { in: where.returnLineIds } })
  if (where.inspectionLineIds?.length) or.push({ inspectionLineId: { in: where.inspectionLineIds } })
  if (where.wipEventIds?.length) or.push({ wipEventId: { in: where.wipEventIds } })
  if (!or.length) return
  const billed = await tx.jobWorkChargeBilling.findFirst({
    where: { charge: { OR: or }, purchaseInvoice: { status: { not: 'CANCELLED' } } },
    select: { purchaseInvoice: { select: { billNumber: true, supplierInvoiceNo: true } } },
  })
  if (billed) {
    const { AppError } = await import('../../middleware/errorHandler')
    throw new AppError(
      `Charges from ${label} are billed on ${billed.purchaseInvoice.billNumber}${billed.purchaseInvoice.supplierInvoiceNo ? ` (their ${billed.purchaseInvoice.supplierInvoiceNo})` : ''}. Cancel that bill first.`,
      409,
      'CHARGES_BILLED',
    )
  }
  const raised = await tx.jobWorkProposal.findFirst({
    where: { status: 'RAISED', OR: or as Prisma.JobWorkProposalWhereInput[] },
    select: { note: { select: { noteNumber: true } } },
  })
  if (raised) {
    const { AppError } = await import('../../middleware/errorHandler')
    throw new AppError(`A debit note (${raised.note?.noteNumber ?? 'raised'}) charges the job worker for pieces on ${label}. Cancel that note first.`, 409, 'NOTE_RAISED')
  }
  await tx.jobWorkProposal.deleteMany({ where: { status: { not: 'RAISED' }, OR: or as Prisma.JobWorkProposalWhereInput[] } })
  await dropCharges(tx, { OR: or })
}

/**
 * Removes charges nothing live has billed. What a cancelled bill had taken of
 * them goes first: it holds the charge in place, and the cancelled bill keeps
 * its own lines.
 */
export async function dropCharges(tx: Tx, where: Prisma.JobWorkChargeWhereInput) {
  await tx.jobWorkChargeBilling.deleteMany({ where: { charge: where, purchaseInvoice: { status: 'CANCELLED' } } })
  await tx.jobWorkCharge.deleteMany({ where })
}

/**
 * A rate set late, or a lump sum at completion: the charge's value goes into
 * the pieces still in stock where they went (OUT at their carried value, IN at
 * that + their share), the rest of it to the expense only (owner, 12 Dec 2026).
 * Our own goods only. Returns what went into stock.
 */
export async function addLateValue(tx: Tx, chargeId: string, userNote: string) {
  const c = await tx.jobWorkCharge.findUniqueOrThrow({
    where: { id: chargeId },
    select: {
      id: true,
      pieces: true,
      amount: true,
      valueAdded: true,
      warehouseId: true,
      grade: true,
      returnLine: { select: { itemId: true, challanLine: { select: { itemId: true, sizeId: true, ownership: true } } } },
    },
  })
  const due = round2(Number(c.amount ?? 0) - Number(c.valueAdded))
  if (!(due > 0) || !c.warehouseId || !c.returnLine || c.returnLine.challanLine.ownership !== 'OWNED') return 0
  const key = {
    itemId: c.returnLine.itemId,
    warehouseId: c.warehouseId,
    ownership: 'OWNED' as const,
    sizeId: c.returnLine.itemId === c.returnLine.challanLine.itemId ? c.returnLine.challanLine.sizeId : null,
    grade: c.grade ?? 'A',
  }
  // Every share the pieces may sit in (central, or a brand's), until the charge's pieces are covered.
  const here = await balanceOf(tx, key)
  const q = round3(Math.min(Number(c.pieces), here.qty))
  if (!(q > 0)) return 0
  const add = round2((due * q) / Number(c.pieces))
  const ref = { referenceType: 'JOB_WORK_CHARGE_VALUE', referenceId: c.id }
  let left = q
  let added = 0
  const shares = (await sharesOf(tx, key)).filter((s) => s.qty > 0)
  for (const [k, sh] of shares.entries()) {
    if (!(left > 0.0005)) break
    const take = round3(Math.min(left, sh.qty))
    const part = k === shares.length - 1 || take >= left - 0.0005 ? round2(add - added) : round2((add * take) / q)
    const out = await recordMovement(tx, { ...key, brandId: sh.brandId, transactionType: 'ADJUSTMENT', direction: 'OUT', qty: take, ...ref, notes: userNote, stickers: 'caller', ignoreReservations: true, earlierDate: 'move-up' })
    const value = out.parts.reduce((s, p) => s + p.qty * p.unitRate, 0)
    await recordMovement(tx, { ...key, brandId: sh.brandId, transactionType: 'ADJUSTMENT', direction: 'IN', qty: take, parts: partsForValue(take, value + part), ...ref, notes: userNote, earlierDate: 'move-up' })
    left = round3(left - take)
    added = round2(added + part)
  }
  await tx.jobWorkCharge.update({ where: { id: c.id }, data: { valueAdded: round2(Number(c.valueAdded) + added) } })
  return added
}
