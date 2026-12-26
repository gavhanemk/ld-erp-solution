import type { Prisma } from '@prisma/client'
import type { z } from 'zod'
import { AppError } from '../../middleware/errorHandler'
import { returnFromFloor } from '../../routes/inventory.routes'
import type { settleTrimsSchema } from './challanTrims.service'

/**
 * What became of a card's trims with its contractor (Step 3 of the after-cutting work, 24 Dec 2026): used,
 * returned, damaged, short. Returned ones go back into the store on the requisition's floor return, at the rate
 * they went out at; the rest were out of stock already. Never more than the contractor still has.
 */
export async function settleTrims(tx: Prisma.TransactionClient, transferId: string, d: z.infer<typeof settleTrimsSchema>, userId: string) {
  const t = await tx.processTransfer.findUnique({ where: { id: transferId }, select: { id: true, transferNumber: true, status: true, contractor: { select: { name: true } }, vendor: { select: { name: true } } } })
  if (!t) throw new AppError('Transfer not found', 404, 'NOT_FOUND')
  if (t.status === 'CANCELLED') throw new AppError(`${t.transferNumber} was cancelled: its trims did not go.`, 409, 'CANCELLED')
  await tx.$queryRaw`SELECT id FROM ld_erp.process_transfer_trims WHERE "transferId" = ${t.id} FOR UPDATE`
  const rows = await tx.processTransferTrim.findMany({
    where: { transferId: t.id },
    select: { id: true, issuedQty: true, usedQty: true, returnedQty: true, damagedQty: true, shortQty: true, mrLine: { select: { id: true, mrId: true, warehouseId: true, item: { select: { name: true, decimalPlaces: true, uom: { select: { symbol: true, decimalPlaces: true } } } } } } },
  })
  const who = t.vendor?.name ?? t.contractor?.name ?? 'the contractor'
  const on = d.settledOn ?? new Date()
  const backs: string[] = []
  let settled = 0
  for (const l of d.lines) {
    const r = rows.find((x) => x.id === l.trimId)
    if (!r) throw new AppError(`That trim is not on ${t.transferNumber}.`, 400, 'BAD_TRIM')
    const add = l.used + l.returned + l.damaged + l.short
    if (add <= 0) continue
    const places = r.mrLine.item.decimalPlaces ?? r.mrLine.item.uom?.decimalPlaces ?? 3
    for (const v of [l.used, l.returned, l.damaged, l.short]) {
      if (Math.round(v * 10 ** places) !== Math.round(v * 10 ** places * 1e6) / 1e6) throw new AppError(`${r.mrLine.item.name}: at most ${places} decimal places.`, 400, 'TRIM_PLACES')
    }
    const left = Number(r.issuedQty) - Number(r.usedQty) - Number(r.returnedQty) - Number(r.damagedQty) - Number(r.shortQty)
    if (add > left + 1e-9) {
      throw new AppError(`${r.mrLine.item.name}: ${Math.round(left * 1000) / 1000} ${r.mrLine.item.uom?.symbol ?? ''} is still with ${who}, and ${add} is being settled.`.replace(/\s+/g, ' '), 409, 'TRIMS_MORE_THAN_GIVEN')
    }
    if (l.returned > 0) {
      const back = await returnFromFloor(
        tx,
        r.mrLine.mrId,
        { lines: [{ lineId: r.mrLine.id, qty: l.returned, warehouseId: l.warehouseId ?? r.mrLine.warehouseId }], reason: `Back from ${who} on ${t.transferNumber}${d.reason ? `: ${d.reason}` : ''}` },
        userId,
      )
      backs.push(back.returnNumber)
    }
    // Kept, dated (ITC-04 Table 5A reads these for an outside unit's challans).
    await tx.processTransferTrimSettle.create({
      data: { trimId: r.id, usedQty: l.used, returnedQty: l.returned, damagedQty: l.damaged, shortQty: l.short, theirChallanNo: d.theirChallanNo?.trim() || null, settledOn: on, floorReturnNo: l.returned > 0 ? backs[backs.length - 1] : null, createdById: userId },
    })
    await tx.processTransferTrim.update({
      where: { id: r.id },
      data: { usedQty: { increment: l.used }, returnedQty: { increment: l.returned }, damagedQty: { increment: l.damaged }, shortQty: { increment: l.short } },
    })
    settled++
  }
  if (!settled) throw new AppError('Enter what became of the trims.', 400, 'NOTHING_SETTLED')
  return { transferNumber: t.transferNumber, backs, who }
}
