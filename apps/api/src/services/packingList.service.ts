import type { Prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { financialYearOf, nextDocumentNumber } from '../lib/docNumber'
import { looseOnChallan } from './fgCartonHooks.service'

/*
 * The packing list (barcodes Phase 4, 24 Dec 2026; docs/superpowers/specs/2026-12-23-barcode-labelling-packing-design.md
 * §9): a draft for an order any time (its cartons not yet dispatched, numbered by their place in the order), and, when a
 * challan with cartons is dispatched, the issued list with its own number (PL-2627-0001), kept as it was then. A
 * cancelled challan's list is cancelled and keeps its number.
 */

type Db = Prisma.TransactionClient
type Row = { style: string; itemCode: string; color: string | null; size: string; qty: number; grade?: string }

export type PackingListDoc = {
  number: string | null
  status: 'DRAFT' | 'ISSUED' | 'CANCELLED'
  order: { soNumber: string | null; moNumber?: string | null; poRef: string | null; customer: string | null } | null
  challan: { dcNumber: string; dcDate: Date | string } | null
  cartons: Array<{ n: number; of: number; code: string; grade: string; grossKg: number | null; netKg: number | null; rows: Row[]; pieces: number }>
  loose: Array<Row & { grade: string }>
  totals: { cartons: number; pieces: number; grossKg: number | null; netKg: number | null; bySize: Row[] }
}

const cartonSelect = {
  id: true,
  code: true,
  createdAt: true,
  grossKg: true,
  netKg: true,
  lines: {
    select: { qty: true, outQty: true, grade: true, item: { select: { code: true, color: true, style: { select: { code: true } } } }, size: { select: { code: true, sequence: true } } },
    orderBy: [{ item: { code: 'asc' as const } }, { size: { sequence: 'asc' as const } }],
  },
} satisfies Prisma.FgCartonSelect
type CartonRow = Prisma.FgCartonGetPayload<{ select: typeof cartonSelect }>

const kg = (v: unknown) => (v == null ? null : Number(v))
// A total only when every carton's weight is known: a part sum would read as the whole.
const sumKg = (vals: Array<number | null>) => (vals.length && vals.every((v) => v != null) ? Math.round(vals.reduce((t: number, v) => t + (v ?? 0), 0) * 100) / 100 : null)

/** One carton on the list: what is still inside it, and its weight only while nothing has been taken out of it. */
function entry(c: CartonRow, n: number, of: number): PackingListDoc['cartons'][number] {
  const opened = c.lines.some((l) => l.outQty > 0)
  const rows = c.lines
    .filter((l) => l.qty > l.outQty)
    .map((l) => ({ style: l.item.style?.code ?? '', itemCode: l.item.code, color: l.item.color, size: l.size.code, qty: l.qty - l.outQty, grade: l.grade }))
  return { n, of, code: c.code, grade: c.lines[0]?.grade ?? 'A', grossKg: opened ? null : kg(c.grossKg), netKg: opened ? null : kg(c.netKg), rows, pieces: rows.reduce((t, r) => t + r.qty, 0) }
}

/** Totals by style, colour, size and grade (B is billed apart), and of cartons, pieces and weights. */
function totalsOf(cartons: PackingListDoc['cartons'], loose: PackingListDoc['loose']): PackingListDoc['totals'] {
  const by = new Map<string, Row>()
  for (const r of [...cartons.flatMap((c) => c.rows.map((x) => ({ ...x, grade: x.grade ?? c.grade }))), ...loose]) {
    const grade = r.grade ?? 'A'
    const k = `${r.style}|${r.itemCode}|${r.size}|${grade}`
    const had = by.get(k)
    by.set(k, { style: r.style, itemCode: r.itemCode, color: r.color, size: r.size, qty: (had?.qty ?? 0) + r.qty, grade })
  }
  return {
    cartons: cartons.length,
    pieces: [...by.values()].reduce((t, r) => t + r.qty, 0),
    grossKg: sumKg(cartons.map((c) => c.grossKg)),
    netKg: sumKg(cartons.map((c) => c.netKg)),
    bySize: [...by.values()],
  }
}

/** The draft for an order (by its sales order, or its MO with none): its cartons not yet dispatched. */
export async function draftPackingList(db: Db, where: { soId?: string; moId?: string }): Promise<PackingListDoc> {
  if (!where.soId && !where.moId) throw new AppError('Pick the order.', 400, 'NO_ORDER')
  const all = await db.fgCarton.findMany({
    // The order's own cartons, and store cartons (packed for no order) already loaded on its draft challan.
    where: where.soId ? { OR: [{ soId: where.soId }, { soId: null, dc: { soId: where.soId, status: 'DRAFT' } }] } : { moId: where.moId },
    orderBy: [{ createdAt: 'asc' }, { code: 'asc' }],
    select: { ...cartonSelect, status: true },
  })
  const orderSelect = { soNumber: true, customerPORef: true, customer: { select: { name: true } } } as const
  const mo = where.soId ? null : await db.manufacturingOrder.findUnique({ where: { id: where.moId }, select: { moNumber: true, so: { select: orderSelect } } })
  const so = where.soId ? await db.salesOrder.findUnique({ where: { id: where.soId }, select: orderSelect }) : (mo?.so ?? null)
  // Numbered by their place in the order: carton 3 of the order stays 3 on every print.
  const cartons = all.flatMap((c, i) => (c.status === 'PACKED' || c.status === 'OPEN' ? [entry(c, i + 1, all.length)] : [])).filter((c) => c.pieces > 0)
  return {
    number: null,
    status: 'DRAFT',
    order: so || mo ? { soNumber: so?.soNumber ?? null, moNumber: mo?.moNumber ?? null, poRef: so?.customerPORef ?? null, customer: so?.customer?.name ?? null } : null,
    challan: null,
    cartons,
    loose: [],
    totals: totalsOf(cartons, []),
  }
}

/** A challan's list as it stands: its cartons numbered 1 of n in the order they were loaded, with what is inside, and its loose pieces. Null without cartons. */
async function fromChallan(tx: Db, dcId: string): Promise<PackingListDoc | null> {
  const dc = await tx.deliveryChallan.findUniqueOrThrow({
    where: { id: dcId },
    select: { dcNumber: true, dcDate: true, soId: true, so: { select: { soNumber: true, customerPORef: true, customer: { select: { name: true } } } } },
  })
  const loaded = await tx.fgCarton.findMany({ where: { dcId }, orderBy: [{ loadedAt: { sort: 'asc', nulls: 'last' } }, { code: 'asc' }], select: cartonSelect })
  if (!loaded.length) return null
  const cartons = loaded.map((c, i) => entry(c, i + 1, loaded.length))
  const pieces = await tx.garment.findMany({
    where: looseOnChallan(dcId),
    select: { grade: true, item: { select: { code: true, color: true, style: { select: { code: true } } } }, size: { select: { code: true } } },
  })
  const looseBy = new Map<string, PackingListDoc['loose'][number]>()
  for (const g of pieces) {
    const k = `${g.item.code}|${g.size?.code ?? ''}|${g.grade ?? 'A'}`
    const was = looseBy.get(k)
    looseBy.set(k, { style: g.item.style?.code ?? '', itemCode: g.item.code, color: g.item.color, size: g.size?.code ?? '', grade: g.grade ?? 'A', qty: (was?.qty ?? 0) + 1 })
  }
  const loose = [...looseBy.values()]
  return {
    number: null,
    status: 'DRAFT',
    order: dc.so ? { soNumber: dc.so.soNumber, poRef: dc.so.customerPORef, customer: dc.so.customer?.name ?? null } : null,
    challan: { dcNumber: dc.dcNumber, dcDate: dc.dcDate },
    cartons,
    loose,
    totals: totalsOf(cartons, loose),
  }
}

/**
 * The packing list of a challan being dispatched, issued with its number and kept as it was then. Only for a
 * challan with cartons; one a challan.
 */
export async function issuePackingList(tx: Db, dcId: string, userId: string): Promise<{ plNumber: string } | null> {
  const had = await tx.packingList.findUnique({ where: { dcId }, select: { plNumber: true } })
  if (had) return had
  const draft = await fromChallan(tx, dcId)
  if (!draft) return null
  const dc = await tx.deliveryChallan.findUniqueOrThrow({ where: { id: dcId }, select: { dcDate: true, soId: true } })
  const plNumber = await nextDocumentNumber(tx, 'PL', dc.dcDate)
  // Filed in the year its number is from: the company's own year start, as the number series reads it.
  const company = await tx.company.findFirst({ select: { fyStartMonth: true } })
  const doc: PackingListDoc = { ...draft, number: plNumber, status: 'ISSUED' }
  await tx.packingList.create({
    data: { plNumber, financialYear: financialYearOf(dc.dcDate, company?.fyStartMonth ?? 4), dcId, soId: dc.soId, snapshot: doc as unknown as Prisma.InputJsonValue, issuedById: userId },
  })
  return { plNumber }
}

/**
 * A dispatched challan's cartons re-packed before its invoice (28 Dec 2026): its packing list drawn again from its
 * cartons, under the same number. Null when it has no issued list.
 */
export async function refreshPackingList(tx: Db, dcId: string): Promise<{ plNumber: string } | null> {
  const pl = await tx.packingList.findUnique({ where: { dcId }, select: { id: true, plNumber: true, status: true } })
  if (!pl || pl.status !== 'ISSUED') return null
  const draft = await fromChallan(tx, dcId)
  if (!draft) return null
  const doc: PackingListDoc = { ...draft, number: pl.plNumber, status: 'ISSUED' }
  await tx.packingList.update({ where: { id: pl.id }, data: { snapshot: doc as unknown as Prisma.InputJsonValue } })
  return { plNumber: pl.plNumber }
}

/** A dispatched challan cancelled: its packing list too, keeping its number. */
export async function cancelPackingList(tx: Db, dcId: string, reason: string, userId: string): Promise<void> {
  await tx.packingList.updateMany({ where: { dcId, status: 'ISSUED' }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledById: userId, cancelReason: reason } })
}

export type PackingListPrint = PackingListDoc & { id: string | null; invoiceNumbers: string[]; cancelReason: string | null }

const issuedSelect = {
  id: true,
  plNumber: true,
  status: true,
  snapshot: true,
  cancelReason: true,
  dc: { select: { invoices: { where: { status: { not: 'CANCELLED' as const } }, select: { invoiceNumber: true } } } },
} satisfies Prisma.PackingListSelect
function issuedDoc(pl: Prisma.PackingListGetPayload<{ select: typeof issuedSelect }>): PackingListPrint {
  const doc = pl.snapshot as unknown as PackingListDoc
  return { ...doc, id: pl.id, number: pl.plNumber, status: pl.status, invoiceNumbers: pl.dc.invoices.map((i) => i.invoiceNumber), cancelReason: pl.cancelReason }
}

/** An issued packing list to print: as it was issued, its status now, and the challan's invoice numbers. */
export async function packingListDoc(db: Db, id: string): Promise<PackingListPrint> {
  const pl = await db.packingList.findUnique({ where: { id }, select: issuedSelect })
  if (!pl) throw new AppError('That packing list does not exist.', 404, 'NOT_FOUND')
  return issuedDoc(pl)
}

/** A challan's packing list for its print: the issued one, else (a draft being loaded) drawn from its cartons; null without cartons. */
export async function challanPackingList(db: Db, dcId: string): Promise<PackingListPrint | null> {
  const pl = await db.packingList.findUnique({ where: { dcId }, select: issuedSelect })
  if (pl) return issuedDoc(pl)
  const draft = await fromChallan(db, dcId)
  return draft ? { ...draft, id: null, invoiceNumbers: [], cancelReason: null } : null
}
