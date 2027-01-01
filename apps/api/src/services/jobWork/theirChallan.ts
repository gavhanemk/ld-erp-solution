import type { Prisma } from '@prisma/client'
import { AppError } from '../../middleware/errorHandler'

type Tx = Prisma.TransactionClient

const tidy = (no: string) => no.trim().replace(/\s+/g, ' ')

/**
 * A job worker's own challan is entered once against an order: the same number
 * from the same job worker within the last year, already on a receipt or a floor
 * return still standing for the same job work order (or MO), is refused — two
 * clerks entering one delivery would settle it twice. One challan of theirs may
 * cover several orders (one washer's challan, two wash lots), so another order
 * may carry it.
 */
export async function assertTheirChallanNew(
  tx: Tx,
  q: {
    jobWorkerId: string
    theirChallanNo: string | null | undefined
    on: Date
    orderIds?: string[]
    moId?: string | null
    /**
     * What is being entered on it (job work Part 4): goods (material, as always) or garments back from a complete
     * outsource. One challan of theirs often carries both — the garments and the fabric left over — and each is
     * entered on its own screen, so each is checked only against receipts of its own kind.
     */
    what?: 'GOODS' | 'GARMENTS'
  },
) {
  const no = q.theirChallanNo ? tidy(q.theirChallanNo) : ''
  if (!no) return
  const since = new Date(q.on.getTime() - 365 * 24 * 3600 * 1000)
  const orderIds = [...new Set(q.orderIds ?? [])]
  const receipt = await tx.jobWorkReturn.findFirst({
    where: {
      jobWorkerId: q.jobWorkerId,
      cancelledAt: null,
      theirChallanNo: { equals: no, mode: 'insensitive' },
      returnDate: { gte: since },
      ...(orderIds.length ? { challan: { orderId: { in: orderIds } } } : {}),
      pieces: q.what === 'GARMENTS' ? { some: {} } : { none: {} },
    },
    select: { returnNumber: true, receiveNumber: true, challan: { select: { order: { select: { orderNumber: true } } } } },
  })
  if (receipt) {
    throw new AppError(
      `Their challan ${no} is already entered${receipt.challan.order ? ` for ${receipt.challan.order.orderNumber}` : ''}, on ${receipt.receiveNumber ?? receipt.returnNumber}. Check it is not the same delivery; if it is a new one, type their challan number as they wrote it.`,
      409,
      'THEIR_CHALLAN_ENTERED',
    )
  }
  const floor = await tx.wipEvent.findFirst({
    where: {
      vendorId: q.jobWorkerId,
      type: 'VENDOR_RETURN',
      reversedAt: null,
      reversalOfId: null,
      theirChallanNo: { equals: no, mode: 'insensitive' },
      eventDate: { gte: since },
      ...(orderIds.length || q.moId ? { OR: [...(orderIds.length ? [{ jobWorkOrderId: { in: orderIds } }] : []), ...(q.moId ? [{ moId: q.moId }] : [])] } : {}),
    },
    select: { mo: { select: { moNumber: true } } },
  })
  if (floor) {
    throw new AppError(`Their challan ${no} is already entered, on a floor return for ${floor.mo.moNumber}. Check it is not the same delivery; if it is a new one, type their challan number as they wrote it.`, 409, 'THEIR_CHALLAN_ENTERED')
  }
}
