import type { Prisma } from '@prisma/client'

/**
 * Something came back the old way on an order already filled in (Part F, owner 2 Jan 2027): until the new Receive
 * screen (Part B) is live, it goes back on the Orders tab's list as "Check pieces again", so its pieces received
 * before are counted once more. Settle's own bookings (no goods arrived) never mark it.
 */
export async function markReceivedOldWay(tx: Prisma.TransactionClient, challanId: string) {
  const c = await tx.jobWorkChallan.findUnique({ where: { id: challanId }, select: { orderId: true } })
  if (!c?.orderId) return
  await tx.jobWorkOrder.updateMany({ where: { id: c.orderId, filledInAt: { not: null } }, data: { piecesRecheckAt: new Date() } })
}
