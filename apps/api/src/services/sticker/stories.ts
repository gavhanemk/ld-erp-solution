import type { Prisma, PrismaClient, WipEventType } from '@prisma/client'
import { openingSteps, type Phase, type Step } from '../trace.service'
import { PLACE } from '../wip.service'
import { CONTRACTOR_SELECT, contractorLabel, manualWhy } from './floorCapture'
import { dataWords } from './captureFields'

/*
 * The history of a bundle and of a lay (docs/16 Phase 1, R29), as steps for
 * the sticker page and Track & trace. Read off the floor ledger: every event
 * that moved one of its pieces, dated and signed, an undone one greyed out.
 * Reads only. Money is never part of it.
 */

type Db = Prisma.TransactionClient | PrismaClient

const EVENT: Record<WipEventType, { title: string; phase: Phase; minor?: boolean }> = {
  CUT: { title: 'Cut', phase: 'cutting' },
  OPENING: { title: 'Opening stock', phase: 'cutting' },
  JOB_WORK_IN: { title: 'Back from the job worker, passed Incoming QC', phase: 'production' },
  DISPATCH: { title: 'Sent on', phase: 'production' },
  RECEIVE: { title: 'Received', phase: 'production' },
  SHORT: { title: 'Short when received', phase: 'production' },
  EXCESS: { title: 'More than sent, when received', phase: 'production' },
  SETTLE: { title: 'Short settled', phase: 'production' },
  PROCESS: { title: 'Work recorded', phase: 'production' },
  DECIDE: { title: 'Decided', phase: 'qc' },
  REWORK_DONE: { title: 'Rework done', phase: 'production' },
  VENDOR_RETURN: { title: 'Back from the outside unit', phase: 'production' },
  PACK: { title: 'Into finished goods', phase: 'store' },
  SPLIT: { title: 'Split', phase: 'production' },
  SIZE_CHANGE: { title: 'Size changed', phase: 'production' },
  REVERSAL: { title: 'Undone', phase: 'production', minor: true },
  REGROUP: { title: 'Re-bundled after the wash', phase: 'production' },
  RECUT: { title: 'Recut from an end-bit', phase: 'production' },
}

const pcs = (n: number) => `${n} ${n === 1 ? 'pc' : 'pcs'}`

/**
 * Every floor event that moved a piece of these bundles, as steps. Opening
 * stock put on the floor, and its take-back, read as Track & Trace's own
 * (openingSteps): "Opening: 10 at Stitching" with the opening stock entry,
 * "Opening taken back: …" with the change that took it back.
 */
/**
 * How a bundle was added to the window it was saved from (24 Dec 2026): "Scanned", "Picked by hand", "Typed" — or
 * "Added without scanning: No scanner here" (26 Dec 2026).
 */
function howWords(addedHow: unknown, bundleId: string, savedAt?: Date): string | null {
  const how = addedHow && typeof addedHow === 'object' ? (addedHow as Record<string, unknown>)[bundleId] : undefined
  const why = manualWhy(how)
  // With the time it was saved: the step's date is the day the work was done (26 Dec 2026, the owner: "reason, user,
  // date and time").
  if (why) return `Added without scanning${savedAt ? ` at ${savedAt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })}` : ''}: ${why}`
  return how === 'SCANNED' ? 'Scanned' : how === 'PICKED' ? 'Picked by hand' : how === 'TYPED' ? 'Typed' : null
}

async function floorSteps(db: Db, bundleIds: string[], oneBundle: boolean): Promise<Step[]> {
  if (!bundleIds.length) return []
  const entries = await db.wipEntry.findMany({
    where: { bundleId: { in: bundleIds } },
    select: {
      qty: true,
      bucket: true,
      bundleId: true,
      bundle: { select: { code: true } },
      step: { select: { name: true } },
      event: {
        select: {
          id: true,
          type: true,
          eventDate: true,
          createdAt: true,
          personName: true,
          ...CONTRACTOR_SELECT,
          reason: true,
          data: true,
          addedHow: true,
          reversedAt: true,
          reversalOf: { select: { type: true } },
          createdBy: { select: { name: true } },
          transfer: { select: { transferNumber: true } },
          cuttingOrder: { select: { cutOrderNumber: true } },
          fgReceipt: { select: { fgrNumber: true } },
          jobWorkOrder: { select: { orderNumber: true } },
          vendor: { select: { name: true } },
        },
      },
    },
    orderBy: { createdAt: 'asc' },
  })
  const byEvent = new Map<string, typeof entries>()
  for (const e of entries) {
    if (e.event.type === 'OPENING' || (e.event.type === 'REVERSAL' && e.event.reversalOf?.type === 'OPENING')) continue
    byEvent.set(e.event.id, [...(byEvent.get(e.event.id) ?? []), e])
  }
  const opening = await openingSteps(db, { bundleIds })
  return [...opening, ...[...byEvent.values()].map((list) => {
    const ev = list[0].event
    const kind = EVENT[ev.type]
    // Where the pieces went in this event: the places they arrived at.
    const arrived = new Map<string, number>()
    for (const x of list.filter((y) => y.qty > 0)) {
      const k = `${PLACE[x.bucket]} ${x.step.name}`
      arrived.set(k, (arrived.get(k) ?? 0) + x.qty)
    }
    const where = [...arrived].map(([k, n]) => `${pcs(n)} ${k}`).join('; ')
    const bundles = [...new Set(list.map((x) => x.bundle.code))]
    return {
      at: ev.eventDate,
      phase: kind.phase,
      title: kind.title,
      detail: [oneBundle ? null : bundles.length > 1 ? `${bundles.length} bundles` : bundles[0], where || null, ev.vendor ? `with ${ev.vendor.name}` : null, ev.reason, dataWords(ev.data), oneBundle ? howWords(ev.addedHow, list[0].bundleId, ev.createdAt) : null].filter(Boolean).join(' · ') || null,
      ref: ev.transfer?.transferNumber ?? ev.cuttingOrder?.cutOrderNumber ?? ev.fgReceipt?.fgrNumber ?? ev.jobWorkOrder?.orderNumber ?? null,
      // The contractor ("planned, not confirmed" when nobody named them), who was there, who saved it.
      by: [contractorLabel(ev), ev.personName, ev.createdBy?.name].filter(Boolean).join(' · ') || null,
      undone: !!ev.reversedAt || ev.type === 'REVERSAL',
      minor: kind.minor ?? false,
    }
  })]
}

/** A bundle's history: its cutting, every step on the floor, and the tags made from it. */
export async function bundleStory(db: Db, bundleId: string): Promise<Step[]> {
  const b = await db.productionBundle.findUniqueOrThrow({ where: { id: bundleId }, select: { id: true, code: true } })
  const steps = await floorSteps(db, [b.id], true)
  const tags = await db.garment.findMany({ where: { bundleId: b.id }, select: { code: true, createdAt: true }, orderBy: { code: 'asc' } })
  if (tags.length) {
    steps.push({
      at: tags[0].createdAt,
      phase: 'tag',
      title: 'Garments tagged',
      detail: tags.length === 1 ? tags[0].code : `${tags.length} tags, ${tags[0].code} to ${tags[tags.length - 1].code}`,
      ref: null,
      by: null,
    })
  }
  return steps.sort((a, b) => a.at.getTime() - b.at.getTime())
}

/** A wash lot's history (docs/16 R25, R26): started, washed, counted out, and every floor event on its bundles while in it. */
export async function washLotStory(db: Db, lotId: string): Promise<{ steps: Step[]; bundles: Array<{ code: string; size: string | null; qty: number }> }> {
  const l = await db.washLot.findUniqueOrThrow({
    where: { id: lotId },
    select: { code: true, status: true, startedAt: true, washedAt: true, closedAt: true, updatedAt: true, recipe: true, regroupReason: true, notes: true, createdBy: { select: { name: true } }, vendor: { select: { name: true } } },
  })
  const links = await db.traceLink.findMany({ where: { childKind: 'WASH_LOT', childCode: l.code, reversedAt: null }, select: { parentCode: true, qty: true } })
  const bundles = await db.productionBundle.findMany({ where: { code: { in: links.map((x) => x.parentCode) } }, select: { id: true, code: true, size: { select: { code: true } } }, orderBy: { bundleNo: 'asc' } })
  const inOf = new Map(links.map((x) => [x.parentCode, Number(x.qty)]))
  // Bundles made out of it, when the washer mixed them.
  const made = await db.productionBundle.findMany({ where: { washLotId: lotId }, select: { id: true } })
  const steps: Step[] = [
    {
      at: l.startedAt,
      phase: 'production',
      title: l.vendor ? `Into the wash at ${l.vendor.name}` : 'Into the wash',
      detail: [`${bundles.length} ${bundles.length === 1 ? 'bundle' : 'bundles'}`, l.recipe ? `recipe ${l.recipe}` : null].filter(Boolean).join(' · '),
      ref: l.code,
      by: l.createdBy?.name ?? null,
    },
    ...(l.washedAt && l.status !== 'CANCELLED' ? [{ at: l.washedAt, phase: 'production' as Phase, title: 'Washed', detail: null, ref: l.code, by: null }] : []),
    // What happened to its bundles from the wash on, and to any made out of it.
    ...(await floorSteps(db, [...bundles.map((b) => b.id), ...made.map((b) => b.id)], false)).filter((s) => s.at >= l.startedAt),
  ]
  if (l.status === 'CANCELLED') steps.push({ at: l.updatedAt, phase: 'production', title: 'Wash lot cancelled', detail: l.notes, ref: l.code, by: null })
  return {
    steps: steps.sort((a, b) => a.at.getTime() - b.at.getTime()),
    bundles: bundles.map((b) => ({ code: b.code, size: b.size?.code ?? null, qty: inOf.get(b.code) ?? 0 })),
  }
}

/** A lay's history: issued to the cutter, cut into bundles, and what became of them. */
export async function layStory(db: Db, cuttingOrderId: string): Promise<{ steps: Step[]; bundles: Array<{ code: string; size: string | null; qty: number }> }> {
  const c = await db.cuttingOrder.findUniqueOrThrow({
    where: { id: cuttingOrderId },
    select: {
      cutOrderNumber: true,
      status: true,
      createdAt: true,
      updatedAt: true,
      cutterName: true,
      plannedPieces: true,
      isOpening: true,
      madeOutside: true,
      createdBy: { select: { name: true } },
      bundles: { select: { id: true, code: true, qty: true, size: { select: { code: true } } }, orderBy: { bundleNo: 'asc' } },
    },
  })
  const steps: Step[] = [
    {
      at: c.createdAt,
      phase: 'cutting',
      // An opening cut record: no lay was made — opening stock was put on the floor (spec 2026-12-15 §7).
      // Made outside (job work Part 4): the job worker's garments, put on the floor as they passed Incoming QC.
      title: c.madeOutside ? 'Made by the job worker, put on the floor after Incoming QC' : c.isOpening ? 'Opening stock put on the floor' : c.cutterName ? `Given to ${c.cutterName} to cut` : 'Cutting order made',
      detail: c.plannedPieces ? `${pcs(c.plannedPieces)} ${c.isOpening ? 'placed' : 'planned'}` : null,
      ref: c.cutOrderNumber,
      by: c.createdBy?.name ?? null,
    },
    ...(await floorSteps(db, c.bundles.map((b) => b.id), false)),
  ]
  if (c.status === 'CANCELLED') steps.push({ at: c.updatedAt, phase: 'cutting', title: 'Cutting cancelled', detail: null, ref: c.cutOrderNumber, by: null })
  return {
    steps: steps.sort((a, b) => a.at.getTime() - b.at.getTime()),
    bundles: c.bundles.map((b) => ({ code: b.code, size: b.size?.code ?? null, qty: b.qty })),
  }
}
