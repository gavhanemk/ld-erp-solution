import type { Prisma, PrismaClient, WipEventType } from '@prisma/client'
import type { Phase, Step } from '../trace.service'
import { PLACE } from '../wip.service'
import { CONTRACTOR_SELECT, contractorLabel } from './floorCapture'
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
  DISPATCH: { title: 'Sent on', phase: 'production' },
  RECEIVE: { title: 'Counted in', phase: 'production' },
  SHORT: { title: 'Short when counted in', phase: 'production' },
  EXCESS: { title: 'More than sent, when counted in', phase: 'production' },
  SETTLE: { title: 'Short settled', phase: 'production' },
  PROCESS: { title: 'Work recorded', phase: 'production' },
  DECIDE: { title: 'Decided', phase: 'qc' },
  REWORK_DONE: { title: 'Rework done', phase: 'production' },
  VENDOR_RETURN: { title: 'Back from the outside unit', phase: 'production' },
  PACK: { title: 'Into finished goods', phase: 'store' },
  SPLIT: { title: 'Split', phase: 'production' },
  SIZE_CHANGE: { title: 'Size changed', phase: 'production' },
  REVERSAL: { title: 'Undone', phase: 'production', minor: true },
}

const pcs = (n: number) => `${n} ${n === 1 ? 'pc' : 'pcs'}`

/** Every floor event that moved a piece of these bundles, as steps. */
async function floorSteps(db: Db, bundleIds: string[], oneBundle: boolean): Promise<Step[]> {
  if (!bundleIds.length) return []
  const entries = await db.wipEntry.findMany({
    where: { bundleId: { in: bundleIds } },
    select: {
      qty: true,
      bucket: true,
      bundle: { select: { code: true } },
      step: { select: { name: true } },
      event: {
        select: {
          id: true,
          type: true,
          eventDate: true,
          personName: true,
          ...CONTRACTOR_SELECT,
          reason: true,
          data: true,
          reversedAt: true,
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
  for (const e of entries) byEvent.set(e.event.id, [...(byEvent.get(e.event.id) ?? []), e])
  return [...byEvent.values()].map((list) => {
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
      detail: [oneBundle ? null : bundles.length > 1 ? `${bundles.length} bundles` : bundles[0], where || null, ev.vendor ? `with ${ev.vendor.name}` : null, ev.reason, dataWords(ev.data)].filter(Boolean).join(' · ') || null,
      ref: ev.transfer?.transferNumber ?? ev.cuttingOrder?.cutOrderNumber ?? ev.fgReceipt?.fgrNumber ?? ev.jobWorkOrder?.orderNumber ?? null,
      // The contractor ("planned, not confirmed" when nobody named them), who was there, who saved it.
      by: [contractorLabel(ev), ev.personName, ev.createdBy?.name].filter(Boolean).join(' · ') || null,
      undone: !!ev.reversedAt || ev.type === 'REVERSAL',
      minor: kind.minor ?? false,
    }
  })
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
      createdBy: { select: { name: true } },
      bundles: { select: { id: true, code: true, qty: true, size: { select: { code: true } } }, orderBy: { bundleNo: 'asc' } },
    },
  })
  const steps: Step[] = [
    {
      at: c.createdAt,
      phase: 'cutting',
      title: c.cutterName ? `Given to ${c.cutterName} to cut` : 'Cutting order made',
      detail: c.plannedPieces ? `${pcs(c.plannedPieces)} planned` : null,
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
