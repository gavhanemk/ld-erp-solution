import type { Prisma, PrismaClient, WipBucket } from '@prisma/client'
import { AppError } from '../middleware/errorHandler'
import { balancesOf, keyOf, sizeBalancesOf } from './wip.service'
import { isLastStep, nextStepAfter } from './route.service'
import { heldByOrder, isFloorLive } from './jobWork/floorOrders'
import { stepFigures } from './floor.service'
import { intoBundlesOf, netSizeChanges } from './sizeChanges.service'
import { CONTRACTOR_SELECT, contractorLabel, CARD_CONTRACTORS } from './sticker/floorCapture'
import { dataWords, readTemplate } from './sticker/captureFields'
import { bundleStageSums } from './sticker/stageSum'
import { washLotsOf } from './sticker/washLotView'
import { moBalance } from './sticker/moBalance.service'

/**
 * What the floor screens show, read off the production ledger: an order's
 * route with each step's figures, where every bundle is, its transfer cards
 * and job work orders, and what happened — for the whole order, or for one of
 * its job cards (one line: a style in one colour), which is what the
 * departments' sheets show.
 */

type Db = PrismaClient | Prisma.TransactionClient

/** One order's whole production picture, or one job card's. */
export async function flowSummary(db: Db, moId: string, only?: { moLineId: string; jobCardId: string }) {
  const mo = await db.manufacturingOrder.findUnique({
    where: { id: moId },
    select: {
      id: true,
      moNumber: true,
      openingRef: true,
      brand: { select: { name: true, type: true } },
      status: true,
      progress: true,
      heldAt: true,
      holdReason: true,
      heldBy: { select: { name: true } },
      routingId: true,
      routingVersion: true,
      routing: { select: { code: true, name: true, version: true } },
      totalPlannedQty: true,
      totalCutQty: true,
      totalPackedQty: true,
      so: { select: { soNumber: true, isJobWork: true, customer: { select: { name: true } } } },
      // A direct order made for a customer: who.
      customer: { select: { name: true } },
      lines: {
        select: {
          id: true,
          color: true,
          totalQty: true,
          style: { select: { code: true, name: true } },
          soLine: { select: { item: { select: { id: true, code: true, name: true } } } },
          sizes: { select: { sizeId: true, qty: true, size: { select: { code: true, sequence: true } } } },
        },
      },
      steps: {
        orderBy: { sequence: 'asc' },
        select: {
          id: true,
          sequence: true,
          name: true,
          kind: true,
          isQcStep: true,
          execution: true,
          skip: true,
          skippedAt: true,
          skipReason: true,
          skippedBy: { select: { name: true } },
          ratePerPiece: true,
          instructions: true,
          operationId: true,
          departmentId: true,
          department: { select: { id: true, name: true } },
          workstationId: true,
          workstation: { select: { id: true, name: true, type: true, supplier: { select: { id: true, name: true } } } },
          // Done outside: the job worker it normally goes to (job work design Part 2).
          jobWorkerId: true,
          jobWorker: { select: { id: true, name: true } },
          // Who normally does it, from the routing: the cutting sheet and "Done by" start with them.
          contractor: { select: { id: true, name: true } },
          // The fields recorded at this process (docs/16 R31), and whether bundles go through it in lots (R25).
          operation: { select: { captureFields: true, worksInLots: true, normalTurnaroundDays: true } },
        },
      },
    },
  })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  const moLineId = only?.moLineId
  const planned = moLineId ? mo.lines.find((l) => l.id === moLineId)?.totalQty ?? 0 : mo.totalPlannedQty
  const ofLine = moLineId ? { moLineId } : {}

  const [figures, held, bundles, transfers, jobWorkOrders, events, lastAt, changed, stageSums, lots] = await Promise.all([
    mo.steps.length ? stepFigures(db, mo.id, mo.steps, planned, moLineId) : Promise.resolve([]),
    balancesOf(db as Prisma.TransactionClient, mo.id, moLineId),
    db.productionBundle.findMany({
      where: { moId: mo.id, ...ofLine },
      orderBy: { bundleNo: 'asc' },
      select: {
        id: true,
        code: true,
        bundleNo: true,
        qty: true,
        moLineId: true,
        size: { select: { id: true, code: true, sequence: true } },
        // Made from another bundle by a size change at stitching: which, where, and whether it was undone.
        parent: { select: { id: true, code: true, size: { select: { code: true } } } },
        splitAtStepId: true,
        sizeChangeIn: { select: { undoneAt: true } },
        cuttingOrder: { select: { cutOrderNumber: true, status: true, lotNo: true } },
        confirmedAt: true,
        confirmedHow: true,
      },
    }),
    db.processTransfer.findMany({
      where: only ? { jobCardId: only.jobCardId } : { moId: mo.id },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        transferNumber: true,
        status: true,
        isRework: true,
        dispatchDate: true,
        issuedBy: true,
        receivedBy: true,
        receivedAt: true,
        notes: true,
        cancelReason: true,
        fromStep: { select: { id: true, name: true } },
        toStep: { select: { id: true, name: true } },
        vendor: { select: { id: true, name: true } },
        jobWorkOrder: { select: { id: true, orderNumber: true } },
        // Who the bundles were given to, and the contractors named when sent and received: the receive and the
        // next send start with them (28 Dec 2026).
        contractor: { select: { id: true, code: true, name: true } },
        wipEvents: CARD_CONTRACTORS,
        lines: {
          orderBy: { bundle: { bundleNo: 'asc' } },
          select: {
            id: true,
            dispatchedQty: true,
            receivedQty: true,
            shortQty: true,
            settledQty: true,
            excessQty: true,
            // parentId: made by an earlier size change, so its pieces change size no more.
            bundle: { select: { id: true, code: true, parentId: true, size: { select: { code: true } } } },
          },
        },
      },
    }),
    // The floor's own: Job Work Out's orders for this MO are not stages of it.
    db.jobWorkOrder.findMany({
      where: { moId: mo.id, source: 'FLOOR' },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        orderNumber: true,
        status: true,
        rate: true,
        expectedBy: true,
        notes: true,
        createdAt: true,
        stepId: true,
        step: { select: { name: true } },
        vendor: { select: { id: true, name: true, gstin: true } },
        wipEvents: {
          where: { type: { in: ['DISPATCH', 'VENDOR_RETURN'] } },
          orderBy: { eventDate: 'asc' },
          select: {
            id: true,
            type: true,
            eventDate: true,
            theirChallanNo: true,
            chargeQty: true,
            chargeRate: true,
            billNo: true,
            billDate: true,
            reason: true,
            reversedAt: true,
            transfer: { select: { id: true, transferNumber: true, isRework: true, jobCardId: true, valuePerPiece: true } },
            entries: { where: ofLine, select: { bucket: true, qty: true, vendorId: true } },
            // What the return charged, and how much of it a bill has taken (Phase 5).
            jobWorkCharges: { select: { qty: true, amount: true, billings: { where: { purchaseInvoice: { status: { not: 'CANCELLED' } } }, select: { qty: true } } } },
          },
        },
      },
    }),
    db.wipEvent.findMany({
      where: { moId: mo.id, ...(moLineId ? { entries: { some: { moLineId } } } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        id: true,
        type: true,
        eventDate: true,
        createdAt: true,
        personName: true,
        ...CONTRACTOR_SELECT,
        reason: true,
        notes: true,
        reversedAt: true,
        reversalOfId: true,
        stepId: true,
        step: { select: { name: true } },
        vendor: { select: { name: true } },
        transfer: { select: { transferNumber: true } },
        jobWorkOrder: { select: { orderNumber: true } },
        cuttingOrder: { select: { cutOrderNumber: true } },
        fgReceipt: { select: { fgrNumber: true } },
        washLot: { select: { code: true } },
        createdBy: { select: { name: true } },
        entries: { where: ofLine, select: { qty: true, bucket: true } },
        data: true,
      },
    }),
    db.wipEntry.groupBy({ by: ['stepId'], where: { moId: mo.id, ...ofLine }, _max: { createdAt: true } }),
    netSizeChanges(db, { moId: mo.id }),
    // Each bundle's stage sum (docs/16 R32), for the stage forms.
    bundleStageSums(db, mo.id, moLineId),
    // The order's wash lots (docs/16 R25, R26), with the bundles in each.
    washLotsOf(db, mo.id),
  ])

  const lastActivity = new Map(lastAt.map((r) => [r.stepId, r._max.createdAt]))
  const figureOf = new Map(figures.map((f) => [f.stepId, f]))
  const lineOf = new Map(mo.lines.map((l) => [l.id, l]))

  const steps = mo.steps.map(({ operation, ...s }) => {
    const next = nextStepAfter(mo.steps, s.id)
    const rework = held.filter((r) => r.bucket === 'REWORK' && r.reworkStepId === s.id && r.stepId !== s.id && !r.vendorId).reduce((t, r) => t + r.qty, 0)
    return {
      ...s,
      captureFields: readTemplate(operation?.captureFields),
      worksInLots: operation?.worksInLots ?? false,
      /** The process's normal days (Masters → Processes): a send's due date starts from them. */
      normalDays: operation?.normalTurnaroundDays ?? null,
      ratePerPiece: s.ratePerPiece == null ? null : Number(s.ratePerPiece),
      next: next ? { id: next.id, name: next.name, execution: next.execution } : null,
      last: isLastStep(mo.steps, s.id),
      lastActivity: lastActivity.get(s.id) ?? null,
      reworkForOthers: rework,
      figures: figureOf.get(s.id) ?? null,
    }
  })

  // Bundles holding pieces made as another size in them (since 12 Nov 2026): what each was made as,
  // and, where its pieces are, how many of each size — the size they were cut in is the bundle's own.
  const kept = await db.sizeChange.findMany({
    where: { moId: mo.id, toBundleId: null, undoneAt: null },
    orderBy: { createdAt: 'asc' },
    select: { eventId: true, fromBundleId: true, toSizeId: true, qty: true, toSize: { select: { code: true } } },
  })
  // Since 26 Dec 2026 the pieces move into another bundle of their new size: those bundles hold one size.
  const joined = await intoBundlesOf(db, kept.map((c) => c.eventId))
  const inBundle = kept.filter((c) => !joined.has(c.eventId))
  const madeAsOf = new Map<string, Array<{ sizeId: string; size: string; qty: number }>>()
  for (const c of inBundle) {
    const list = madeAsOf.get(c.fromBundleId) ?? []
    const had = list.find((x) => x.sizeId === c.toSizeId)
    if (had) had.qty += c.qty
    else list.push({ sizeId: c.toSizeId, size: c.toSize.code, qty: c.qty })
    madeAsOf.set(c.fromBundleId, list)
  }
  const bySize = madeAsOf.size ? await sizeBalancesOf(db as Prisma.TransactionClient, [...madeAsOf.keys()]) : null
  const placesOf = new Map<
    string,
    Array<{ stepId: string; bucket: WipBucket; vendorId: string | null; reworkStepId: string | null; qty: number; sizes?: Array<{ sizeId: string | null; qty: number }> }>
  >()
  for (const r of held) {
    const list = placesOf.get(r.bundleId) ?? []
    const sizes = madeAsOf.has(r.bundleId) ? [...(bySize?.get(keyOf(r))?.entries() ?? [])].filter(([, q]) => q > 0).map(([sizeId, qty]) => ({ sizeId, qty })) : undefined
    list.push({ stepId: r.stepId, bucket: r.bucket, vendorId: r.vendorId, reworkStepId: r.reworkStepId, qty: r.qty, ...(sizes ? { sizes } : {}) })
    placesOf.set(r.bundleId, list)
  }
  const bundleList = bundles
    .map((b) => {
      const line = lineOf.get(b.moLineId)
      return {
        id: b.id,
        code: b.code,
        bundleNo: b.bundleNo,
        qty: b.qty,
        size: b.size,
        line: line ? { id: line.id, style: line.style.code, color: line.color } : null,
        cutting: b.cuttingOrder.cutOrderNumber,
        lotNo: b.cuttingOrder.lotNo,
        cancelled: b.cuttingOrder.status === 'CANCELLED',
        /** Its sticker confirmed (Step 1): scanned, or an existing bundle; null while not confirmed. */
        confirmed: b.confirmedAt ? { at: b.confirmedAt, how: b.confirmedHow ?? 'SCANNED' } : null,
        /** Made from this bundle at this step by a size change; undone when the change was taken back. */
        parent: b.parent ? { id: b.parent.id, code: b.parent.code, size: b.parent.size?.code ?? null } : null,
        madeAtStepId: b.splitAtStepId,
        undone: !!b.sizeChangeIn?.undoneAt,
        /** Pieces of it made as another size, in it (since 12 Nov 2026): the rest are the size it was cut in. */
        madeAs: madeAsOf.get(b.id) ?? [],
        places: placesOf.get(b.id) ?? [],
        stages: stageSums.get(b.id) ?? [],
      }
    })
    .filter((b) => (!b.cancelled && !b.undone) || b.places.length)

  const heldOf = only ? new Map<string, number>() : await heldByOrder(db, jobWorkOrders.map((j) => ({ id: j.id, stepId: j.stepId, vendorId: j.vendor.id })))
  const jwos = jobWorkOrders.map((j) => {
    // On a job card, only what moved of its own bundles.
    const live = j.wipEvents.filter((e) => !e.reversedAt && e.entries.length)
    const sum = (types: string[], bucket: WipBucket, sign: 1 | -1, vendor: boolean) =>
      live
        .filter((e) => types.includes(e.type))
        .flatMap((e) => e.entries)
        .filter((x) => x.bucket === bucket && (vendor ? !!x.vendorId : !x.vendorId) && Math.sign(x.qty) === sign)
        .reduce((t, x) => t + Math.abs(x.qty), 0)
    // By the order, not by stage and unit: a closed order does not show the next one's pieces. On a job
    // card, what its own bundles' challans sent less what came back of them on this order.
    const heldNow = only
      ? Math.max(0, live.flatMap((e) => e.entries).filter((x) => !!x.vendorId).reduce((t, x) => t + x.qty, 0))
      : (heldOf.get(j.id) ?? 0)
    const returns = live
      .filter((e) => e.type === 'VENDOR_RETURN')
      .map((e) => ({
        eventId: e.id,
        date: e.eventDate,
        theirChallanNo: e.theirChallanNo,
        // Done at the outside stage, or (job work Part 6) straight into the next stage of ours.
        accepted: e.entries.filter((x) => (x.bucket === 'DONE' || (x.bucket === 'WIP' && !x.vendorId)) && x.qty > 0).reduce((t, x) => t + x.qty, 0),
        rejected: e.entries.filter((x) => x.bucket === 'REJECTED' && x.qty > 0).reduce((t, x) => t + x.qty, 0),
        damaged: e.entries.filter((x) => x.bucket === 'DAMAGED' && x.qty > 0).reduce((t, x) => t + x.qty, 0),
        chargeQty: e.chargeQty ?? 0,
        chargeRate: Number(e.chargeRate ?? 0),
        // The charge as made: by the dozen, the kg or 1,000 stitches it is not pieces × rate.
        amount: Math.round(e.jobWorkCharges.reduce((t, c) => t + Number(c.amount ?? 0), 0) * 100) / 100,
        // Billed through Job Work Out's bills since Phase 5: the share of the charge a bill has taken.
        billedAmount:
          Math.round(
            e.jobWorkCharges.reduce((t, c) => t + (Number(c.qty) > 0 ? (Number(c.amount ?? 0) * Math.min(1, c.billings.reduce((q, b) => q + Number(b.qty), 0) / Number(c.qty))) : 0), 0) * 100,
          ) / 100,
        billNo: e.billNo,
        billDate: e.billDate,
        reason: e.reason,
      }))
    return {
      id: j.id,
      orderNumber: j.orderNumber,
      // The floor's words: still taking pieces (OPEN, or IN_PROGRESS since Phase 5), closed, or cancelled.
      status: isFloorLive(j.status) ? ('OPEN' as const) : j.status === 'CANCELLED' ? ('CANCELLED' as const) : ('CLOSED' as const),
      rate: j.rate == null ? null : Number(j.rate),
      expectedBy: j.expectedBy,
      notes: j.notes,
      createdAt: j.createdAt,
      step: { id: j.stepId, name: j.step?.name ?? '' },
      vendor: j.vendor,
      sent: sum(['DISPATCH'], 'WIP', 1, true),
      sentForRework: sum(['DISPATCH'], 'REWORK', 1, true),
      accepted: returns.reduce((t, r) => t + r.accepted, 0),
      rejected: returns.reduce((t, r) => t + r.rejected, 0),
      damaged: returns.reduce((t, r) => t + r.damaged, 0),
      held: heldNow,
      charged: Math.round(returns.reduce((t, r) => t + r.amount, 0) * 100) / 100,
      billed: Math.round(returns.reduce((t, r) => t + (r.billNo ? r.amount : r.billedAmount), 0) * 100) / 100,
      challans: j.wipEvents
        .filter((e) => e.type === 'DISPATCH' && e.transfer && (!only || e.transfer.jobCardId === only.jobCardId))
        .map((e) => ({
          id: e.transfer!.id,
          number: e.transfer!.transferNumber,
          isRework: e.transfer!.isRework,
          date: e.eventDate,
          cancelled: !!e.reversedAt,
          valuePerPiece: e.transfer!.valuePerPiece == null ? null : Number(e.transfer!.valuePerPiece),
        })),
      returns,
    }
  })

  return {
    mo: {
      id: mo.id,
      moNumber: mo.moNumber,
      // The old order reference an opening gave it (spec 2026-12-15 §6), shown beside its number.
      openingRef: mo.openingRef,
      brand: mo.brand,
      status: mo.status,
      progress: mo.progress,
      held: mo.heldAt ? { at: mo.heldAt, reason: mo.holdReason, by: mo.heldBy?.name ?? null } : null,
      routing: mo.routing ? { id: mo.routingId, code: mo.routing.code, name: mo.routing.name, version: mo.routingVersion, latest: mo.routing.version } : null,
      totalPlannedQty: mo.totalPlannedQty,
      totalCutQty: mo.totalCutQty,
      totalPackedQty: mo.totalPackedQty,
      so: mo.so,
      customer: mo.customer,
    },
    lines: mo.lines
      .filter((l) => !moLineId || l.id === moLineId)
      .map((l) => ({
        id: l.id,
        style: l.style,
        color: l.color,
        totalQty: l.totalQty,
        item: l.soLine?.item ?? null,
        // Planned, and moved by size changes at stitching: the revised count is qty + changed.
        sizes: l.sizes.map((z) => ({ id: z.sizeId, code: z.size.code, sequence: z.size.sequence, qty: z.qty, changed: changed(l.id, z.sizeId) })).sort((a, b) => a.sequence - b.sequence),
      })),
    steps,
    bundles: bundleList,
    washLots: lots,
    // The whole order's balance (Step 9, G16): cut and opening against where the pieces are now.
    balance: moLineId ? null : await moBalance(db, mo.id),
    transfers,
    jobWorkOrders: jwos,
    events: events.map((e) => ({
      id: e.id,
      type: e.type,
      date: e.eventDate,
      at: e.createdAt,
      step: e.step?.name ?? null,
      stepId: e.stepId,
      person: e.personName,
      // Who did it, and "planned, not confirmed" when nobody named them (docs/16 R23).
      contractor: contractorLabel(e),
      by: e.createdBy.name,
      vendor: e.vendor?.name ?? null,
      document: e.transfer?.transferNumber ?? e.washLot?.code ?? e.jobWorkOrder?.orderNumber ?? e.cuttingOrder?.cutOrderNumber ?? e.fgReceipt?.fgrNumber ?? null,
      reason: e.reason,
      notes: e.notes,
      // The process's fields as they read when saved (docs/16 R31).
      fields: dataWords(e.data),
      undone: !!e.reversedAt,
      isUndo: !!e.reversalOfId,
      pieces: e.entries.filter((x) => x.qty > 0).reduce((t, x) => t + x.qty, 0),
    })),
  }
}
