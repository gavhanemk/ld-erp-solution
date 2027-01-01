import type { Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { AppError } from '../middleware/errorHandler'
import { lockRow } from '../lib/lockRow'
import { bomColoursOf } from '../lib/bomColours'
import { nextBomVersion } from './bom.service'
import { materialReady, syncMaterialPending } from './materialReady.service'
import { createRequisitionSchema } from '../schemas/inventory.schemas'
import { createRequisition } from '../routes/inventory.routes'

/*
 * An item's process changed on one order (26 Dec 2026, the owner; design §12). The order keeps its own choice — the
 * BOM is not changed unless "Also update the BOM for future orders" is ticked, which puts it into the BOM's draft.
 * Already asked of the store for the old department:
 *   not yet issued — moves to the new department's requisition; the total asked never changes;
 *   already issued — handed over to the new department, as much as was really handed over (the rest stays with the
 *                    old department, to be returned to the store), recorded with a reason and who gave and received it.
 * Refused while an outside contractor holds any of it (returned first), or while it is being bought on its line.
 * Work already recorded with it at the old stage: only a production manager changes it. No stock moves.
 */

type Db = Prisma.TransactionClient | PrismaClient
type Tx = Prisma.TransactionClient

const n = (v: unknown) => Number(v ?? 0)
const r3 = (v: number) => Math.round(v * 1000) / 1000
const EPS = 1e-6
const fmt = (v: number) => r3(v).toLocaleString('en-IN')

export const changeProcessSchema = z.object({
  itemId: z.string().min(1),
  /** The BOM line's own department: which of the item's rows this is. */
  bomDepartmentId: z.string().default(''),
  operationId: z.string().min(1, 'Pick the process'),
  /** Of what was issued to the old department, how much was really handed over (default: all of it). */
  handoverQty: z.number().min(0).optional(),
  reason: z.string().trim().max(500).optional().nullable(),
  givenById: z.string().optional().nullable(),
  receivedById: z.string().optional().nullable(),
  alsoBom: z.boolean().optional(),
})
type ChangeInput = z.infer<typeof changeProcessSchema>

/** What changing the item's process on this order would do, worked out before anything is saved. */
export async function processChangePreview(db: Db, moId: string, a: Pick<ChangeInput, 'itemId' | 'bomDepartmentId' | 'operationId'>) {
  const [mo, item, to, choice, bomDept] = await Promise.all([
    db.manufacturingOrder.findUniqueOrThrow({
      where: { id: moId },
      select: { id: true, moNumber: true, status: true, steps: { orderBy: { sequence: 'asc' }, select: { id: true, name: true, operationId: true, departmentId: true } }, lines: { select: { bomId: true } } },
    }),
    db.item.findUniqueOrThrow({ where: { id: a.itemId }, select: { id: true, code: true, name: true, uom: { select: { symbol: true } } } }),
    db.operation.findUnique({ where: { id: a.operationId }, select: { id: true, name: true, isActive: true, department: { select: { id: true, name: true } } } }),
    db.moMaterialProcess.findUnique({ where: { moId_itemId_bomDepartmentId: { moId, itemId: a.itemId, bomDepartmentId: a.bomDepartmentId ?? '' } }, select: { operationId: true } }),
    a.bomDepartmentId ? db.department.findUnique({ where: { id: a.bomDepartmentId }, select: { id: true, name: true } }) : null,
  ])
  if (!to) throw new AppError('That process no longer exists. Pick it again.', 400, 'BAD_PROCESS')
  // Drawn now by the process chosen on the order, else by the BOM's department.
  const now = choice ? await db.operation.findUnique({ where: { id: choice.operationId }, select: { department: { select: { id: true, name: true } } } }) : null
  const from = now?.department ?? bomDept ?? null
  const unit = item.uom?.symbol ?? ''
  const onRoute = mo.steps.some((s) => s.operationId === to.id)
  const base = { mo: { id: mo.id, moNumber: mo.moNumber, status: mo.status }, item: { id: item.id, code: item.code, name: item.name, unit }, from, to: { id: to.department.id, name: to.department.name, process: to.name, onRoute } }
  const same = !!from && from.id === to.department.id
  if (!from || same) return { ...base, same, available: 0, open: 0, usedAtOld: 0, heldOutside: null as string | null, onPurchase: null as string | null, needsManager: false, lines: [] as Array<{ id: string; mrId: string; mrNumber: string; open: number }> }

  const [lines, trims, challans, handed] = await Promise.all([
    db.materialRequisitionLine.findMany({
      where: { itemId: item.id, approval: { not: 'REJECTED' }, mr: { moId, departmentId: from.id, status: { not: 'REJECTED' } } },
      select: {
        id: true,
        requestedQty: true,
        issuedQty: true,
        returnedQty: true,
        fulfilment: true,
        purchaseQty: true,
        _count: { select: { poLines: true, enquiryLines: true } },
        mr: { select: { id: true, mrNumber: true, closedAt: true } },
      },
    }),
    db.processTransferTrim.findMany({
      where: { mrLine: { itemId: item.id, mr: { moId, departmentId: from.id } }, transfer: { vendorId: { not: null }, status: { not: 'CANCELLED' } } },
      select: { issuedQty: true, usedQty: true, returnedQty: true, damagedQty: true, shortQty: true, transfer: { select: { transferNumber: true, vendor: { select: { name: true } } } } },
    }),
    db.jobWorkChallanLine.findMany({
      where: { itemId: item.id, challan: { cancelledAt: null, order: { moId } } },
      select: { qty: true, challan: { select: { challanNumber: true, jobWorker: { select: { name: true } } } }, returnLines: { where: { jobWorkReturn: { cancelledAt: null } }, select: { itemId: true, receivedQty: true, consumedQty: true } } },
    }),
    db.materialHandover.findMany({ where: { moId, itemId: item.id, OR: [{ fromDepartmentId: from.id }, { toDepartmentId: from.id }] }, select: { fromDepartmentId: true, qty: true } }),
  ])

  // Held by an outside contractor: card trims not settled, or Job Work Out material not accounted for.
  const held = [
    ...trims
      .map((t) => ({ qty: n(t.issuedQty) - n(t.usedQty) - n(t.returnedQty) - n(t.damagedQty) - n(t.shortQty), who: t.transfer.vendor?.name ?? 'an outside unit', on: t.transfer.transferNumber }))
      .filter((x) => x.qty > EPS),
    ...challans
      .map((c) => ({ qty: n(c.qty) - c.returnLines.reduce((s, r) => s + (r.itemId === item.id ? n(r.receivedQty) : 0) + n(r.consumedQty), 0), who: c.challan.jobWorker.name, on: c.challan.challanNumber }))
      .filter((x) => x.qty > EPS),
  ]
  const heldOutside = held.length
    ? `${held.map((h) => `${fmt(h.qty)} ${unit} with ${h.who} on ${h.on}`.replace('  ', ' ')).join(', ')}: ${held.length === 1 ? 'it has' : 'they have'} to come back first (settle the card's trims, or the challan).`
    : null
  const buying = lines.filter((l) => l.fulfilment === 'PURCHASE' || l._count.poLines > 0 || l._count.enquiryLines > 0 || n(l.purchaseQty) > 0)
  const onPurchase = buying.length ? `${item.name} on ${[...new Set(buying.map((l) => l.mr.mrNumber))].join(', ')} is being bought: change it on the indent or purchase order first.` : null

  // What the old department holds of it: issued, less returned, given to outside units, handed on — less what it used.
  const ready = await materialReady(db, moId)
  // Its stage of the old department: where it is used now.
  const old = ready.stages
    .filter((s) => mo.steps.find((st) => st.id === s.stepId)?.departmentId === from.id)
    .flatMap((s) => s.inHouse.items.filter((i) => i.itemId === item.id).map((i) => ({ s, i })))[0]
  const issued = lines.reduce((s, l) => s + n(l.issuedQty) - n(l.returnedQty), 0)
  const givenOut = trims.reduce((s, t) => s + n(t.issuedQty) - n(t.returnedQty), 0)
  const handedNet = handed.reduce((s, h) => s + (h.fromDepartmentId === from.id ? -n(h.qty) : n(h.qty)), 0)
  const usedAtOld = old ? old.i.used : 0
  const available = r3(Math.max(0, issued - givenOut + handedNet - usedAtOld))
  const open = r3(lines.filter((l) => !l.mr.closedAt).reduce((s, l) => s + Math.max(0, n(l.requestedQty) - n(l.issuedQty)), 0))
  return {
    ...base,
    same: false,
    available,
    open,
    usedAtOld: r3(usedAtOld),
    heldOutside,
    onPurchase,
    needsManager: usedAtOld > EPS,
    lines: lines.filter((l) => !l.mr.closedAt && n(l.requestedQty) - n(l.issuedQty) > EPS).map((l) => ({ id: l.id, mrId: l.mr.id, mrNumber: l.mr.mrNumber, open: r3(n(l.requestedQty) - n(l.issuedQty)) })),
  }
}

/** Changes the item's process on the order: the choice kept, the open part moved, what was issued handed over. */
export async function changeMaterialProcess(tx: Tx, moId: string, d: ChangeInput, user: { id: string; mayApprove: boolean }) {
  const p = await processChangePreview(tx, moId, d)
  if (!['RELEASED', 'CUTTING', 'STITCHING', 'FINISHING', 'QC', 'PACKING'].includes(p.mo.status)) throw new AppError(`${p.mo.moNumber} is ${p.mo.status.toLowerCase()}: its materials no longer change.`, 409, 'NOT_OPEN')
  if (p.heldOutside) throw new AppError(`${p.item.name} cannot move to ${p.to.name}: ${p.heldOutside}`, 409, 'HELD_OUTSIDE')
  if (p.onPurchase) throw new AppError(p.onPurchase, 409, 'ON_PURCHASE')
  if (p.needsManager && !user.mayApprove) {
    throw new AppError(`Work using ${p.item.name} is already recorded at ${p.from?.name}, so only a production manager can change its process.`, 403, 'NEEDS_APPROVAL')
  }
  const handover = p.same ? 0 : r3(d.handoverQty ?? p.available)
  if (handover > p.available + EPS) throw new AppError(`Only ${fmt(p.available)} ${p.item.unit} of ${p.item.name} is with ${p.from?.name} to hand over.`, 400, 'TOO_MUCH')
  const moving = !p.same && (handover > 0 || p.open > 0)
  if (moving && (d.reason ?? '').trim().length < 3) throw new AppError('Say why the process changes.', 400, 'NO_REASON')
  if (handover > 0 && (!d.givenById || !d.receivedById)) throw new AppError(`Say who handed the ${p.item.name} over and who received it.`, 400, 'NO_PEOPLE')

  await tx.moMaterialProcess.upsert({
    where: { moId_itemId_bomDepartmentId: { moId, itemId: d.itemId, bomDepartmentId: d.bomDepartmentId ?? '' } },
    create: { moId, itemId: d.itemId, bomDepartmentId: d.bomDepartmentId ?? '', operationId: d.operationId, changedById: user.id },
    update: { operationId: d.operationId, changedById: user.id, changedAt: new Date() },
  })
  if (handover > 0) {
    await tx.materialHandover.create({
      data: { moId, itemId: d.itemId, fromDepartmentId: p.from!.id, toDepartmentId: p.to.id, qty: handover, reason: d.reason!.trim(), givenById: d.givenById, receivedById: d.receivedById, createdById: user.id },
    })
  }
  const moved = p.open > 0 && p.from ? await moveOpenPart(tx, p, d, user.id) : null
  const draft = d.alsoBom ? await bomDraftWithProcess(tx, moId, { itemId: d.itemId, fromDepartmentId: d.bomDepartmentId ?? '', toDepartmentId: p.to.id, operationId: d.operationId, userId: user.id }) : null
  await syncMaterialPending(tx, moId)
  return { preview: p, handedOver: handover, moved, draft }
}

/** The not-yet-issued part moves to the new department's requisition (an open one for the order, else a new one). */
async function moveOpenPart(tx: Tx, p: Awaited<ReturnType<typeof processChangePreview>>, d: ChangeInput, userId: string) {
  for (const mrId of new Set(p.lines.map((l) => l.mrId))) await lockRow(tx, 'requisition', mrId)
  const old = await tx.materialRequisitionLine.findMany({
    where: { id: { in: p.lines.map((l) => l.id) } },
    select: { id: true, requestedQty: true, issuedQty: true, warehouseId: true, ownership: true, ownerCustomerId: true, styleNo: true, styleId: true, approval: true, decidedById: true, decidedAt: true, mr: { select: { id: true, mrNumber: true, status: true, approvedById: true, approvedAt: true, soId: true, requiredDate: true } } },
  })
  const qty = r3(old.reduce((s, l) => s + Math.max(0, n(l.requestedQty) - n(l.issuedQty)), 0))
  if (qty <= EPS) return null
  const first = old[0]
  const purpose = `For ${p.mo.moNumber} — ${p.to.process}`
  const why = `${p.item.name} moved to ${p.to.name}: ${(d.reason ?? '').trim() || 'its process changed'}`
  // An open requisition of the new department for this order takes it; else one is raised, approved as the old one was.
  let target = await tx.materialRequisition.findFirst({
    where: { moId: p.mo.id, departmentId: p.to.id, closedAt: null, issuedAt: null, status: { not: 'REJECTED' } },
    orderBy: { createdAt: 'desc' },
    select: { id: true, mrNumber: true },
  })
  if (target) {
    await lockRow(tx, 'requisition', target.id)
    for (const l of old) {
      const open = r3(n(l.requestedQty) - n(l.issuedQty))
      if (open <= EPS) continue
      // Approved stays approved, waiting stays waiting, where it moves (29 Dec 2026: a status on each material).
      const same = await tx.materialRequisitionLine.findFirst({
        where: { mrId: target.id, itemId: d.itemId, ownership: l.ownership, ownerCustomerId: l.ownerCustomerId, warehouseId: l.warehouseId, approval: l.approval },
        select: { id: true },
      })
      if (same) await tx.materialRequisitionLine.update({ where: { id: same.id }, data: { requestedQty: { increment: open } } })
      else
        await tx.materialRequisitionLine.create({
          data: { mrId: target.id, itemId: d.itemId, requestedQty: open, warehouseId: l.warehouseId, ownership: l.ownership, ownerCustomerId: l.ownerCustomerId, styleNo: l.styleNo, styleId: l.styleId, purpose, approval: l.approval, decidedById: l.decidedById, decidedAt: l.decidedAt },
        })
      // A moved approved line makes a waiting requisition approved.
      if (l.approval === 'APPROVED') await tx.materialRequisition.updateMany({ where: { id: target.id, status: 'PENDING' }, data: { status: 'APPROVED', approvedById: l.decidedById ?? userId, approvedAt: l.decidedAt ?? new Date() } })
    }
  } else {
    const made = await createRequisition(
      tx,
      createRequisitionSchema.parse({
        departmentId: p.to.id,
        moId: p.mo.id,
        soId: first.mr.soId,
        requiredDate: first.mr.requiredDate,
        notes: `For ${p.mo.moNumber}: moved from ${[...new Set(old.map((l) => l.mr.mrNumber))].join(', ')} (${p.item.name} now for ${p.to.process})`,
        lines: old
          .filter((l) => n(l.requestedQty) - n(l.issuedQty) > EPS)
          .map((l) => ({ itemId: d.itemId, requestedQty: r3(n(l.requestedQty) - n(l.issuedQty)), warehouseId: l.warehouseId, purpose, styleNo: l.styleNo ?? null, ownership: l.ownership, ownerCustomerId: l.ownerCustomerId })),
      }),
      userId,
    )
    // The quantity was approved once, on the old requisition: it stays approved where it moves.
    if (old.every((l) => l.approval === 'APPROVED')) {
      await tx.materialRequisition.update({ where: { id: made.id }, data: { status: 'APPROVED', approvedById: first.mr.approvedById ?? userId, approvedAt: first.mr.approvedAt ?? new Date() } })
      await tx.materialRequisitionLine.updateMany({ where: { mrId: made.id }, data: { approval: 'APPROVED', decidedById: first.decidedById ?? first.mr.approvedById ?? userId, decidedAt: first.decidedAt ?? new Date() } })
    }
    target = { id: made.id, mrNumber: made.mrNumber }
  }
  // The old lines keep what was issued; what was held for their open part on the racks is let go.
  for (const l of old) {
    await tx.materialRequisitionLine.update({ where: { id: l.id }, data: { requestedQty: n(l.issuedQty) } })
    await tx.stockReservation.updateMany({ where: { mrLineId: l.id, status: 'ACTIVE' }, data: { status: 'RELEASED', qty: 0, releasedAt: new Date(), releasedById: userId, releaseReason: why } })
  }
  // An old requisition now wholly issued is done; one with nothing issued at all is closed.
  for (const mrId of new Set(old.map((l) => l.mr.id))) {
    const ls = await tx.materialRequisitionLine.findMany({ where: { mrId, approval: { not: 'REJECTED' } }, select: { requestedQty: true, issuedQty: true } })
    if (ls.every((l) => n(l.issuedQty) >= n(l.requestedQty) - EPS)) {
      const anyIssued = ls.some((l) => n(l.issuedQty) > EPS)
      await tx.materialRequisition.update({
        where: { id: mrId },
        data: anyIssued ? { issuedAt: new Date(), issuedById: userId } : { closedAt: new Date(), closedById: userId, closeReason: `Moved to ${target.mrNumber}: ${why}` },
      })
    }
  }
  return { qty, mrNumber: target.mrNumber, mrId: target.id }
}

/**
 * "Also update the BOM for future orders": the change goes into this BOM's draft if one exists (the same style and
 * colours), else into a new draft version made from it. Running orders keep their own version. The draft keeps each
 * material on its own — one material's colour lines together — never every item under one material.
 */
export async function bomDraftWithProcess(tx: Tx, moId: string, a: { itemId: string; fromDepartmentId: string; toDepartmentId: string; operationId: string; userId: string }) {
  const line = await tx.mOLine.findFirst({ where: { moId, bomId: { not: null }, bom: { lines: { some: { componentItemId: a.itemId } } } }, select: { bomId: true } })
  if (!line?.bomId) throw new AppError("This order's BOM does not have that item, so there is nothing to update on it.", 409, 'NOT_ON_BOM')
  const source = await tx.bOM.findUniqueOrThrow({
    where: { id: line.bomId },
    include: { lines: { include: { sizes: true, componentItem: { select: { parentItemId: true } } }, orderBy: { sortOrder: 'asc' } }, costLines: true, colourCosts: true },
  })
  const colours = bomColoursOf(source)
  const sameColours = (b: { color: string | null; colors: string[] }) => {
    const c = bomColoursOf(b)
    return c.length === colours.length && c.every((x) => colours.some((y) => y.trim().toLowerCase() === x.trim().toLowerCase()))
  }
  const target = (line: { componentItemId: string; departmentId: string | null }) => line.componentItemId === a.itemId && (line.departmentId ?? '') === a.fromDepartmentId
  const drafts = await tx.bOM.findMany({ where: { styleId: source.styleId, status: 'DRAFT', isActive: true, id: { not: source.id } }, select: { id: true, version: true, color: true, colors: true }, orderBy: { createdAt: 'desc' } })
  const draft = drafts.find(sameColours)
  if (draft) {
    // Its draft already exists: the change is added to it, not a second draft.
    await tx.bOMLine.updateMany({
      where: { bomId: draft.id, componentItemId: a.itemId, departmentId: a.fromDepartmentId || null },
      data: { departmentId: a.toDepartmentId, stageOperationId: a.operationId },
    })
    await tx.bOM.update({ where: { id: draft.id }, data: { updatedById: a.userId } })
    return { id: draft.id, version: draft.version, created: false }
  }
  // Each material on its own; only one material's colour lines (the same item family, process and part) together.
  const groups = new Map<string, string>()
  const groupOf = (l: (typeof source.lines)[number]) => {
    const dept = target(l) ? a.toDepartmentId : (l.departmentId ?? '')
    const key = l.colors.length ? `c:${l.componentItem.parentItemId ?? l.componentItemId}|${dept}|${(l.component ?? '').trim().toLowerCase()}` : `own:${l.id}`
    if (!groups.has(key)) groups.set(key, String(groups.size + 1))
    return groups.get(key)!
  }
  const version = await nextBomVersion(tx, source.styleId, source.color)
  const made = await tx.bOM.create({
    data: {
      styleId: source.styleId,
      color: source.color,
      colors: colours,
      version,
      routingId: source.routingId,
      baseSizeId: source.baseSizeId,
      notes: source.notes,
      isActive: true,
      status: 'DRAFT',
      copiedFromId: source.id,
      createdById: a.userId,
      updatedById: a.userId,
      totalCost: source.totalCost,
      labourCost: source.labourCost,
      jobWorkCost: source.jobWorkCost,
      overheadCost: source.overheadCost,
      costPerPiece: source.costPerPiece,
      marginPercent: source.marginPercent,
      sellingPrice: source.sellingPrice,
      ...(source.costLines.length
        ? { costLines: { create: source.costLines.map((c) => ({ kind: c.kind, name: c.name, departmentId: c.departmentId, basis: c.basis, value: c.value, amount: c.amount, sortOrder: c.sortOrder, operationId: c.operationId, supplierId: c.supplierId, completeOutsource: c.completeOutsource })) } }
        : {}),
      ...(source.colourCosts.length
        ? { colourCosts: { create: source.colourCosts.map((c) => ({ colour: c.colour, materialCost: c.materialCost, costPerPiece: c.costPerPiece, marginPercent: c.marginPercent, sellingPrice: c.sellingPrice })) } }
        : {}),
      lines: {
        create: source.lines.map((l) => ({
          componentItemId: l.componentItemId,
          component: l.component,
          departmentId: target(l) ? a.toDepartmentId : l.departmentId,
          qtyPerUnit: l.qtyPerUnit,
          wastagePercent: l.wastagePercent,
          effectiveQty: l.effectiveQty,
          unitCost: l.unitCost,
          totalCost: l.totalCost,
          notes: l.notes,
          sortOrder: l.sortOrder,
          colors: l.colors,
          materialGroup: groupOf(l),
          contrast: l.contrast,
          stageOperationId: target(l) ? a.operationId : l.stageOperationId,
          mustIssue: l.mustIssue,
          ...(l.sizes.length ? { sizes: { create: l.sizes.map((s) => ({ sizeId: s.sizeId, qtyPerUnit: s.qtyPerUnit, effectiveQty: s.effectiveQty, totalCost: s.totalCost })) } } : {}),
        })),
      },
    },
    select: { id: true, version: true },
  })
  return { id: made.id, version: made.version, created: true }
}
