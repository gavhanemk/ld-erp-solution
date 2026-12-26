import type { Prisma } from '@prisma/client'
import { reverseLinks, writeLinks } from './sticker/traceLinks.service'

/*
 * What happens to finished-goods cartons when the delivery challan they are
 * loaded on moves on. Kept apart from the carton service, which itself builds
 * challans, so the challan routes can call these without going round in a
 * circle.
 */

/** A challan gone: the cartons loaded on it went with it. */
export async function cartonsAfterDispatch(tx: Prisma.TransactionClient, dcId: string, userId: string | null = null) {
  // Sealed or open (barcodes Phase 4): each goes with what is still inside it.
  const going = await tx.fgCarton.findMany({ where: { dcId, status: { in: ['PACKED', 'OPEN'] } }, select: { id: true, code: true, lines: { select: { qty: true, outQty: true } } } })
  await tx.fgCarton.updateMany({ where: { dcId, status: { in: ['PACKED', 'OPEN'] } }, data: { status: 'DISPATCHED', dispatchedAt: new Date() } })
  if (!going.length) return
  // Where each carton went (docs/16 §2.2): the challan it left on, with the pieces in it.
  const dc = await tx.deliveryChallan.findUniqueOrThrow({ where: { id: dcId }, select: { dcNumber: true } })
  await writeLinks(
    tx,
    going.map((c) => ({ parentKind: 'CARTON' as const, parentCode: c.code, childKind: 'DOCUMENT' as const, childCode: dc.dcNumber, qty: c.lines.reduce((s, l) => s + l.qty - l.outQty, 0), uom: 'pcs', eventType: 'DISPATCH', eventId: dcId })),
  )
  // The tags sealed in them went too (barcodes Phase 3): dispatched on the challan, with the event on each.
  const tags = await tx.garment.findMany({ where: { cartonId: { in: going.map((c) => c.id) }, status: 'PACKED' }, select: { id: true, code: true } })
  if (!tags.length) return
  await tx.garment.updateMany({ where: { id: { in: tags.map((g) => g.id) } }, data: { status: 'DISPATCHED', dcId } })
  await tx.garmentEvent.createMany({
    data: tags.map((g) => ({ garmentId: g.id, type: 'DISPATCHED' as const, referenceType: 'DELIVERY_CHALLAN', referenceId: dcId, referenceNumber: dc.dcNumber, notes: 'In its carton', createdById: userId })),
  })
  await writeLinks(tx, tags.map((g) => ({ parentKind: 'GARMENT' as const, parentCode: g.code, childKind: 'DOCUMENT' as const, childCode: dc.dcNumber, qty: 1, uom: 'pcs', eventType: 'DISPATCH', eventId: dcId })))
}

/**
 * A challan cancelled: its cartons are back in the store, free for another. A draft's simply come off it; a
 * dispatched one's come back with their contents (barcodes Phase 4): sealed again (Open if pieces had been taken out),
 * with their tags back inside them.
 */
export async function cartonsAfterCancel(tx: Prisma.TransactionClient, dcId: string, userId: string | null = null) {
  await tx.fgCarton.updateMany({ where: { dcId, status: { in: ['PACKED', 'OPEN'] } }, data: { dcId: null, loadedAt: null } })
  const back = await tx.fgCarton.findMany({ where: { dcId, status: 'DISPATCHED' }, select: { id: true, code: true, lines: { select: { outQty: true } } } })
  if (!back.length) return
  for (const c of back) {
    await tx.fgCarton.update({ where: { id: c.id }, data: { status: c.lines.some((l) => l.outQty > 0) ? 'OPEN' : 'PACKED', dcId: null, loadedAt: null, dispatchedAt: null } })
  }
  // Their trip on the challan is undone in Track & Trace: the links are kept, marked undone.
  await reverseLinks(tx, 'DISPATCH', [dcId], { parentKind: 'CARTON' })
  // The tags came back to the store loose (afterChallanCancelled): the ones of these cartons are back inside them.
  const tags = await tx.garment.findMany({ where: { cartonId: { in: back.map((c) => c.id) }, status: 'IN_STOCK', dcId: null }, select: { id: true, cartonId: true } })
  if (!tags.length) return
  const dc = await tx.deliveryChallan.findUniqueOrThrow({ where: { id: dcId }, select: { dcNumber: true } })
  await tx.garment.updateMany({ where: { id: { in: tags.map((g) => g.id) } }, data: { status: 'PACKED' } })
  const codeOf = new Map(back.map((c) => [c.id, c.code]))
  await tx.garmentEvent.createMany({
    data: tags.map((g) => ({ garmentId: g.id, type: 'PACKED' as const, referenceType: 'FG_CARTON', referenceId: g.cartonId!, referenceNumber: codeOf.get(g.cartonId!) ?? null, notes: `Back in its carton: ${dc.dcNumber} cancelled`, createdById: userId })),
  })
}

/**
 * Pieces on a challan by their own tag, not inside a carton loaded on it: loose. A tag back from a customer still
 * names the carton it left in, so the carton is checked, not just whether one is named.
 */
export const looseOnChallan = (dcId: string) =>
  ({ dcId, OR: [{ cartonId: null }, { carton: { dcId: null } }, { carton: { dcId: { not: dcId } } }] }) satisfies Prisma.GarmentWhereInput

/** How many cartons a challan carries: its lines then come from them, not from typing. */
export async function cartonsOnChallan(tx: Prisma.TransactionClient, dcId: string) {
  return tx.fgCarton.count({ where: { dcId, status: { not: 'OPENED' } } })
}
