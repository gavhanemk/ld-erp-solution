import type { Prisma, PrismaClient } from '@prisma/client'
import { bomStageFor, bomStageOptions } from '@ld-erp/shared'
import { AppError } from '../middleware/errorHandler'
import { categoryWords, guessProcess, type ProcessOption } from './processGuess.service'
import { madeOutsideStages } from './jobWork/landing'

/*
 * Material ready by stage (26 Dec 2026, the owner; docs/superpowers/specs/2026-12-26-material-ready-by-stage-design.md).
 * Each stage after Cutting is ready for as many pieces as the material issued for it covers:
 *   in-house — issued to the stage's department on the order's requisitions, less returned, less trims given with
 *              cards to outside units;
 *   an outside unit — the trims given with its cards and the material on its Job Work Out challans, less returned.
 * The same material is never counted twice: card trims come out of the department's issue and move to the unit;
 * challan material leaves the store straight to the unit. Used = the pieces worked at the stage (good, rejected,
 * damaged, B-grade, sent to rework) × the BOM per piece for each piece's colour and size. Everything here is read
 * from records that already exist; nothing moves stock. Cutting is left out: its fabric is tracked by rolls.
 */

type Db = Prisma.TransactionClient | PrismaClient
type Tx = Prisma.TransactionClient

const n = (v: unknown) => Number(v ?? 0)
const r3 = (v: number) => Math.round(v * 1000) / 1000
const ck = (c: string | null | undefined) => (c ?? '').trim().toLowerCase()
const EPS = 1e-6
/** Pieces worked at a stage, every one of which used its material (the owner: good, rejected and damaged). */
const WORKED = ['DONE', 'REJECTED', 'DAMAGED', 'B_GRADE', 'REWORK'] as const

export interface MaterialItem {
  itemId: string
  code: string
  name: string
  unit: string | null
  /** Per piece, on average over the pieces it is for (sizes may differ). */
  perPiece: number
  /** For the pieces of this portion it is for. */
  needed: number
  issued: number
  returned: number
  /** Given with cards to outside units (in-house), or 0. */
  givenOut: number
  /** Handed over from or to another department when the item's process changed on the order (+ in, − out). */
  handedOver: number
  ready: number
  used: number
  /** Pieces the ready material covers, of those it is for. */
  covers: number
  /** Pieces worked at the stage that used it. */
  workedPieces: number
  /** The pieces of this portion the item is for (all, unless it is for some colours only). */
  forPieces: number
  mrNumbers: string[]
  mustIssue: boolean
  /** Marked not needed on this order (29 Dec 2026): not waited for. */
  notNeeded?: boolean
}

export interface MaterialPortion {
  of: number
  readyFor: number
  items: MaterialItem[]
  short: MaterialItem[]
}

export interface PendingView {
  id: string
  itemId: string
  itemName: string
  shortQty: number
  pieces: number
  reason: string
  allowedBy: string | null
  vendorId: string | null
  createdAt: Date
}

export interface StageMaterial {
  stepId: string
  name: string
  /** BY_ROLLS: Cutting, its fabric by rolls. NONE: no material on the BOM. CHECKED: counted. */
  kind: 'BY_ROLLS' | 'NONE' | 'CHECKED'
  inHouse: MaterialPortion
  units: Array<MaterialPortion & { vendorId: string; vendorName: string }>
  /** Allowed beyond the material, still not covered by what was issued since. */
  pending: PendingView[]
}

export interface MaterialReady {
  moId: string
  moNumber: string
  stages: StageMaterial[]
  /** BOM items whose department has no stage on this order's route: listed, never checked. */
  noStage: Array<{ itemId: string; code: string; name: string; department: string | null }>
  pendingOpen: number
}

// ─── What is read ──────────────────────────────────────────────

interface Use {
  stepId: string
  departmentId: string
  itemId: string
  mustIssue: boolean
  /** Per piece by order line and size: the BOM lines of this item that are for the line's colour, added up. */
  per: Map<string, number>
  /** Per piece for an order line's size, else its line figure. */
  lineFigure: Map<string, number>
  /** Marked not needed on this order. */
  notNeeded?: boolean
}

async function load(db: Db, moId: string) {
  const mo = await db.manufacturingOrder.findUniqueOrThrow({
    where: { id: moId },
    select: {
      id: true,
      moNumber: true,
      totalPlannedQty: true,
      makeMode: true,
      outsourceJobWorkerId: true,
      steps: { orderBy: { sequence: 'asc' }, select: { id: true, sequence: true, name: true, kind: true, departmentId: true, operationId: true, execution: true, skippedAt: true } },
      lines: { select: { id: true, color: true, bomId: true, sizes: { select: { sizeId: true, qty: true } } } },
    },
  })
  const bomIds = [...new Set(mo.lines.map((l) => l.bomId).filter((x): x is string => !!x))]
  const [bomLines, mrLines, trims, challanLines, entries, sent, pendingRows, chosenProcesses, handovers, notNeeded] = await Promise.all([
    db.bOMLine.findMany({
      where: { bomId: { in: bomIds } },
      select: {
        bomId: true,
        componentItemId: true,
        componentItem: { select: { code: true, name: true, type: true, uom: { select: { symbol: true } }, category: { select: { name: true, parent: { select: { name: true } } } } } },
        department: { select: { id: true, name: true } },
        stageOperationId: true,
        mustIssue: true,
        colors: true,
        effectiveQty: true,
        sizes: { select: { sizeId: true, effectiveQty: true } },
      },
    }),
    db.materialRequisitionLine.findMany({
      where: { mr: { moId } },
      select: { itemId: true, issuedQty: true, returnedQty: true, mr: { select: { departmentId: true, mrNumber: true } } },
    }),
    db.processTransferTrim.findMany({
      where: { transfer: { moId, vendorId: { not: null }, status: { not: 'CANCELLED' } } },
      select: { issuedQty: true, returnedQty: true, mrLine: { select: { itemId: true, mr: { select: { departmentId: true } } } }, transfer: { select: { toStepId: true, vendorId: true } } },
    }),
    db.jobWorkChallanLine.findMany({
      where: { challan: { cancelledAt: null, order: { moId } } },
      select: {
        itemId: true,
        qty: true,
        challan: { select: { jobWorkerId: true, order: { select: { stepId: true, moScope: true, operationId: true } } } },
        returnLines: { where: { jobWorkReturn: { cancelledAt: null } }, select: { itemId: true, receivedQty: true } },
      },
    }),
    db.wipEntry.findMany({
      // A unit's accepted pieces put straight into the next stage of ours (job work Part 6) were worked at its stage.
      where: {
        moId,
        qty: { gt: 0 },
        eventType: { in: ['PROCESS', 'VENDOR_RETURN'] },
        event: { reversedAt: null },
        OR: [{ bucket: { in: [...WORKED] } }, { eventType: 'VENDOR_RETURN', bucket: 'WIP', vendorId: null }],
      },
      select: { stepId: true, moLineId: true, sizeId: true, qty: true, eventType: true, vendorId: true, event: { select: { stepId: true, vendorId: true, jobWorkOrder: { select: { vendorId: true } } } } },
    }),
    db.processTransferLine.findMany({
      where: { transfer: { moId, vendorId: { not: null }, status: { not: 'CANCELLED' } } },
      select: { dispatchedQty: true, transfer: { select: { toStepId: true, vendorId: true } } },
    }),
    db.materialPending.findMany({ where: { moId, clearedAt: null }, orderBy: { createdAt: 'asc' } }),
    // The process chosen for an item on this order (26 Dec 2026), and what was handed over when it changed.
    db.moMaterialProcess.findMany({ where: { moId }, select: { itemId: true, bomDepartmentId: true, operationId: true } }),
    db.materialHandover.findMany({ where: { moId }, select: { itemId: true, fromDepartmentId: true, toDepartmentId: true, qty: true } }),
    // Not needed on this order (29 Dec 2026): not waited for at its stage.
    db.moMaterialNotNeeded.findMany({ where: { moId }, select: { itemId: true, bomDepartmentId: true } }),
  ])

  const steps = mo.steps.map((s) => ({ ...s }))
  const stageSteps = steps.map((s) => ({ operationId: s.operationId, departmentId: s.departmentId, sequence: s.sequence, name: s.name }))
  // The order's processes, for the guess of a line naming no department (the step's name is its process's).
  const stepProcesses: ProcessOption[] = [...new Map(steps.filter((s) => s.kind !== 'QC').map((s) => [s.operationId, { id: s.operationId, name: s.name, kind: s.kind, department: { id: s.departmentId, name: '' } }])).values()]
  const stepOfOp = new Map<string, (typeof steps)[number]>()
  for (const s of steps) stepOfOp.set(s.operationId, s) // the last step of a process, if it is on the route twice

  // ── Each BOM item's stage on this order, and its per piece by order line and size.
  const uses = new Map<string, Use>()
  const items = new Map<string, { code: string; name: string; unit: string | null }>()
  const noStage = new Map<string, MaterialReady['noStage'][number]>()
  for (const ml of mo.lines) {
    for (const L of bomLines.filter((b) => b.bomId === ml.bomId)) {
      if (L.colors.length && !L.colors.some((c) => ck(c) === ck(ml.color))) continue
      items.set(L.componentItemId, { code: L.componentItem.code, name: L.componentItem.name, unit: L.componentItem.uom?.symbol ?? null })
      // This order's own choice of process for it, else the BOM's stage; a line naming neither its department nor its
      // stage is checked at the process the screen shows for it (29 Dec 2026: the guess, as on the plan).
      const chosen = chosenProcesses.find((o) => o.itemId === L.componentItemId && o.bomDepartmentId === (L.department?.id ?? ''))
      const guessed =
        !chosen && !L.department && !L.stageOperationId
          ? guessProcess({ item: { name: L.componentItem.name, type: L.componentItem.type, category: categoryWords(L.componentItem.category) }, department: null }, stepProcesses)
          : null
      const at = chosen ? { operationId: chosen.operationId } : guessed ? { operationId: guessed } : bomStageFor(bomStageOptions(stageSteps, L.department?.id), L.stageOperationId)
      const step = at.operationId ? stepOfOp.get(at.operationId) : undefined
      if (!step) {
        noStage.set(L.componentItemId, { itemId: L.componentItemId, code: L.componentItem.code, name: L.componentItem.name, department: L.department?.name ?? null })
        continue
      }
      if (step.kind === 'CUTTING') continue
      const key = `${step.id}|${L.componentItemId}`
      const u: Use = uses.get(key) ?? { stepId: step.id, departmentId: step.departmentId, itemId: L.componentItemId, mustIssue: true, per: new Map(), lineFigure: new Map() }
      // Off on any of its lines: brought by the contractor. Not needed on the order: not waited for either.
      const nn = notNeeded.some((x) => x.itemId === L.componentItemId && x.bomDepartmentId === (L.department?.id ?? ''))
      u.mustIssue = u.mustIssue && L.mustIssue && !nn
      u.notNeeded = !!u.notNeeded || nn
      u.lineFigure.set(ml.id, n(u.lineFigure.get(ml.id)) + n(L.effectiveQty))
      for (const z of ml.sizes) {
        const own = L.sizes.find((x) => x.sizeId === z.sizeId)
        const k = `${ml.id}|${z.sizeId}`
        u.per.set(k, n(u.per.get(k)) + n(own ? own.effectiveQty : L.effectiveQty))
      }
      uses.set(key, u)
    }
  }
  const perPiece = (u: Use, moLineId: string | null, sizeId: string | null) =>
    moLineId ? (sizeId != null && u.per.has(`${moLineId}|${sizeId}`) ? n(u.per.get(`${moLineId}|${sizeId}`)) : n(u.lineFigure.get(moLineId))) : 0

  // ── Pools: in-house by department and item; each outside unit by stage and item.
  const dept = new Map<string, { issued: number; returned: number; givenOut: number; handed: number; mrNumbers: Set<string> }>()
  const deptOf = (k: string) => {
    const d = dept.get(k) ?? { issued: 0, returned: 0, givenOut: 0, handed: 0, mrNumbers: new Set<string>() }
    dept.set(k, d)
    return d
  }
  for (const l of mrLines) {
    if (!l.mr.departmentId) continue
    const d = deptOf(`${l.mr.departmentId}|${l.itemId}`)
    d.issued += n(l.issuedQty)
    d.returned += n(l.returnedQty)
    d.mrNumbers.add(l.mr.mrNumber)
  }
  // Handed over between departments: out of the one, into the other — never counted twice.
  for (const h of handovers) {
    deptOf(`${h.fromDepartmentId}|${h.itemId}`).handed -= n(h.qty)
    deptOf(`${h.toDepartmentId}|${h.itemId}`).handed += n(h.qty)
  }
  const unit = new Map<string, number>()
  for (const t of trims) {
    const given = n(t.issuedQty) - n(t.returnedQty)
    if (t.mrLine.mr.departmentId) deptOf(`${t.mrLine.mr.departmentId}|${t.mrLine.itemId}`).givenOut += given
    const uk = `${t.transfer.toStepId}|${t.transfer.vendorId}|${t.mrLine.itemId}`
    unit.set(uk, n(unit.get(uk)) + given)
  }
  // A complete outsource's material (job work Part 4) went to the job worker for the whole garment: by job worker and item.
  const made = new Map<string, number>()
  for (const c of challanLines) {
    // An outside process's Job Work Out (Part 3) names its process, not a step: the stage that process is on the route.
    const o = c.challan.order
    const stepId = o?.stepId ?? (o?.moScope === 'PROCESS' && o.operationId ? stepOfOp.get(o.operationId)?.id : undefined)
    const back = c.returnLines.filter((r) => r.itemId === c.itemId).reduce((s, r) => s + n(r.receivedQty), 0)
    if (!stepId) {
      if (c.challan.order?.moScope !== 'COMPLETE') continue
      const mk = `${c.challan.jobWorkerId}|${c.itemId}`
      made.set(mk, n(made.get(mk)) + n(c.qty) - back)
      continue
    }
    const uk = `${stepId}|${c.challan.jobWorkerId}|${c.itemId}`
    unit.set(uk, n(unit.get(uk)) + n(c.qty) - back)
  }

  // ── Pieces worked, in-house and by unit; pieces sent to units.
  const worked = entries.map((e) => ({
    stepId: e.eventType === 'VENDOR_RETURN' ? (e.event.stepId ?? e.stepId) : e.stepId,
    moLineId: e.moLineId,
    sizeId: e.sizeId,
    qty: n(e.qty),
    vendorId: e.eventType === 'VENDOR_RETURN' ? (e.event.vendorId ?? e.event.jobWorkOrder?.vendorId ?? e.vendorId ?? null) : null,
  }))
  const sentTo = new Map<string, Map<string, number>>()
  for (const l of sent) {
    const m = sentTo.get(l.transfer.toStepId) ?? new Map<string, number>()
    m.set(l.transfer.vendorId!, n(m.get(l.transfer.vendorId!)) + n(l.dispatchedQty))
    sentTo.set(l.transfer.toStepId, m)
  }
  const planned = mo.lines.flatMap((ml) => ml.sizes.map((z) => ({ moLineId: ml.id, sizeId: z.sizeId, qty: n(z.qty) })))
  return { mo, steps, uses, items, noStage, perPiece, dept, unit, made, worked, sentTo, planned, pendingRows }
}
type Loaded = Awaited<ReturnType<typeof load>>

// ─── Working it out ────────────────────────────────────────────

/** An item's figures for a portion of a stage: `of` pieces, with this much ready and these pieces worked. */
function itemFigures(L: Loaded, u: Use, of: number, ready: number, worked: Loaded['worked'], extra: Omit<MaterialItem, 'perPiece' | 'needed' | 'ready' | 'used' | 'covers' | 'workedPieces' | 'forPieces' | 'mustIssue'>): MaterialItem {
  const all = L.planned.reduce((s, p) => s + p.qty, 0)
  const forPlanned = L.planned.filter((p) => L.perPiece(u, p.moLineId, p.sizeId) > 0)
  const forCount = forPlanned.reduce((s, p) => s + p.qty, 0)
  const avg = forCount ? forPlanned.reduce((s, p) => s + p.qty * L.perPiece(u, p.moLineId, p.sizeId), 0) / forCount : 0
  const forPieces = all ? Math.round((of * forCount) / all) : 0
  const used = worked.reduce((s, w) => s + w.qty * L.perPiece(u, w.moLineId, w.sizeId), 0)
  const workedPieces = worked.reduce((s, w) => s + (L.perPiece(u, w.moLineId, w.sizeId) > 0 ? w.qty : 0), 0)
  const covers = avg > 0 ? Math.min(forPieces, Math.max(0, Math.floor(ready / avg + EPS))) : forPieces
  return { ...extra, perPiece: r3(avg), needed: r3(avg * forPieces), ready: r3(ready), used: r3(used), covers, workedPieces, forPieces, mustIssue: u.mustIssue, notNeeded: !!u.notNeeded }
}

function portion(of: number, items: MaterialItem[]): MaterialPortion {
  const counted = items.filter((i) => i.mustIssue)
  const short = counted.filter((i) => i.covers < i.forPieces || i.used > i.ready + EPS)
  const gap = counted.reduce((g, i) => Math.max(g, i.forPieces - i.covers), 0)
  return { of, readyFor: Math.max(0, of - gap), items, short }
}

function compute(L: Loaded): MaterialReady {
  const plannedAll = L.planned.reduce((s, p) => s + p.qty, 0)
  // One pool per department and item; its stages draw in route order, the earlier one first, up to its need.
  const left = new Map<string, number>()
  for (const [k, d] of L.dept) left.set(k, d.issued - d.returned - d.givenOut + d.handed)
  const pendingByStep = new Map<string, PendingView[]>()
  // A complete outsource's stages are the job worker's (Part 4): their material is what went out on its Job Work Out,
  // never a requisition of ours; what they use of it is settled on the order (Part 5), not counted here.
  const theirs = new Set(L.mo.makeMode === 'COMPLETE_OUTSOURCE' ? madeOutsideStages(L.steps).map((s) => s.id) : [])
  const madeBy = [...new Set([...L.made.keys()].map((k) => k.split('|')[0]))]
  if (!madeBy.length && L.mo.outsourceJobWorkerId) madeBy.push(L.mo.outsourceJobWorkerId)
  const stages: StageMaterial[] = L.steps.map((s) => {
    const empty = { of: plannedAll, readyFor: plannedAll, items: [], short: [] }
    if (s.kind === 'CUTTING') return { stepId: s.id, name: s.name, kind: 'BY_ROLLS' as const, inHouse: empty, units: [], pending: [] }
    const here = [...L.uses.values()].filter((u) => u.stepId === s.id)
    if (!here.length) return { stepId: s.id, name: s.name, kind: 'NONE' as const, inHouse: empty, units: [], pending: [] }
    if (theirs.has(s.id)) {
      const units = madeBy.map((vendorId) => {
        const its = here.map((u) =>
          itemFigures(L, u, plannedAll, Math.max(0, n(L.made.get(`${vendorId}|${u.itemId}`))), [], { itemId: u.itemId, ...L.items.get(u.itemId)!, issued: 0, returned: 0, givenOut: 0, handedOver: 0, mrNumbers: [] }),
        )
        return { ...portion(plannedAll, its), vendorId, vendorName: '' }
      })
      return { stepId: s.id, name: s.name, kind: 'CHECKED' as const, inHouse: portion(0, []), units, pending: [] }
    }
    const toUnits = L.sentTo.get(s.id) ?? new Map<string, number>()
    const sentOut = [...toUnits.values()].reduce((a, b) => a + b, 0)
    const inHouseOf = Math.max(0, plannedAll - sentOut)
    const inWorked = L.worked.filter((w) => w.stepId === s.id && !w.vendorId)
    const inItems = here.map((u) => {
      const k = `${u.departmentId}|${u.itemId}`
      const d = L.dept.get(k)
      const pool = Math.max(0, n(left.get(k)))
      const fig = itemFigures(L, u, inHouseOf, pool, inWorked, {
        itemId: u.itemId,
        ...L.items.get(u.itemId)!,
        issued: r3(n(d?.issued)),
        returned: r3(n(d?.returned)),
        givenOut: r3(n(d?.givenOut)),
        handedOver: r3(n(d?.handed)),
        mrNumbers: [...(d?.mrNumbers ?? [])],
      })
      // What this stage needs in full comes off the pool first; a later stage of the department gets the rest.
      left.set(k, pool - Math.min(pool, Math.max(fig.needed, fig.used)))
      return fig
    })
    const units = [...toUnits.entries()].map(([vendorId, of]) => {
      const uw = L.worked.filter((w) => w.stepId === s.id && w.vendorId === vendorId)
      const its = here.map((u) =>
        itemFigures(L, u, of, Math.max(0, n(L.unit.get(`${s.id}|${vendorId}|${u.itemId}`))), uw, { itemId: u.itemId, ...L.items.get(u.itemId)!, issued: 0, returned: 0, givenOut: 0, handedOver: 0, mrNumbers: [] }),
      )
      return { ...portion(of, its), vendorId, vendorName: '' }
    })
    return { stepId: s.id, name: s.name, kind: 'CHECKED' as const, inHouse: portion(inHouseOf, inItems), units, pending: pendingByStep.get(s.id) ?? [] }
  })
  return { moId: L.mo.id, moNumber: L.mo.moNumber, stages, noStage: [...L.noStage.values()], pendingOpen: 0 }
}

/** Whether an allowance is still not covered: its stage's portion still uses more of the item than is ready. */
function stillShort(ready: MaterialReady, row: { stepId: string; itemId: string; vendorId: string | null }) {
  const st = ready.stages.find((s) => s.stepId === row.stepId)
  if (!st) return false
  const part = row.vendorId ? st.units.find((u) => u.vendorId === row.vendorId) : st.inHouse
  const it = part?.items.find((i) => i.itemId === row.itemId)
  return !!it && it.mustIssue && it.used > it.ready + EPS
}

async function withPending(db: Db, L: Loaded, ready: MaterialReady): Promise<MaterialReady> {
  const vendorIds = [...new Set(ready.stages.flatMap((s) => s.units.map((u) => u.vendorId)))]
  const userIds = [...new Set(L.pendingRows.map((r) => r.allowedById).filter((x): x is string => !!x))]
  const [vendors, users] = await Promise.all([
    vendorIds.length ? db.supplier.findMany({ where: { id: { in: vendorIds } }, select: { id: true, name: true } }) : [],
    userIds.length ? db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [],
  ])
  const vn = new Map(vendors.map((v) => [v.id, v.name]))
  const un = new Map(users.map((u) => [u.id, u.name]))
  for (const st of ready.stages) for (const u of st.units) u.vendorName = vn.get(u.vendorId) ?? 'an outside unit'
  const open = L.pendingRows.filter((r) => stillShort(ready, r))
  for (const st of ready.stages) {
    st.pending = open
      .filter((r) => r.stepId === st.stepId)
      .map((r) => ({
        id: r.id,
        itemId: r.itemId,
        itemName: L.items.get(r.itemId)?.name ?? 'an item',
        shortQty: n(r.shortQty),
        pieces: r.pieces,
        reason: r.reason,
        allowedBy: r.allowedById ? (un.get(r.allowedById) ?? null) : null,
        vendorId: r.vendorId,
        createdAt: r.createdAt,
      }))
  }
  return { ...ready, pendingOpen: open.length }
}

/** Each stage's material: ready for how many pieces, item by item, and what is pending. Reads only. */
export async function materialReady(db: Db, moId: string): Promise<MaterialReady> {
  const L = await load(db, moId)
  return withPending(db, L, compute(L))
}

/** An outside unit's material for one stage of ours done outside (job work Part 6): the floor's Send on note. */
export interface UnitMaterial {
  /** Pieces already sent to the unit for this stage, not cancelled. */
  piecesSent: number
  items: Array<{ itemId: string; code: string; name: string; unit: string | null; perPiece: number; given: number; mustIssue: boolean }>
}

/**
 * What the BOM asks of an outside unit at a stage of the order, item by item, and what it has been given for it:
 * the material on the order's Job Work Out challans for that stage and the trims given with its cards, less what came
 * back — the same figures the stage's material check reads. Per piece is the order's average over its colours and
 * sizes. Nothing at cutting (its fabric goes by rolls). Reads only.
 */
export async function unitMaterial(db: Db, moId: string, stepId: string, vendorId: string): Promise<UnitMaterial> {
  const L = await load(db, moId)
  const step = L.steps.find((s) => s.id === stepId)
  if (!step || step.kind === 'CUTTING') return { piecesSent: 0, items: [] }
  const items = [...L.uses.values()]
    .filter((u) => u.stepId === stepId && !u.notNeeded)
    .map((u) => {
      const f = itemFigures(L, u, 0, 0, [], { itemId: u.itemId, ...L.items.get(u.itemId)!, issued: 0, returned: 0, givenOut: 0, handedOver: 0, mrNumbers: [] })
      return { itemId: u.itemId, code: f.code, name: f.name, unit: f.unit, perPiece: f.perPiece, given: r3(Math.max(0, n(L.unit.get(`${stepId}|${vendorId}|${u.itemId}`)))), mustIssue: u.mustIssue }
    })
    .filter((i) => i.perPiece > 0)
  return { piecesSent: n(L.sentTo.get(stepId)?.get(vendorId)), items }
}

/** "Wash care issued for 60 pcs only." — the owner's words — for each short item; joined with " · ". */
export function shortWords(items: Array<Pick<MaterialItem, 'name' | 'covers' | 'mrNumbers'> & { code?: string }>) {
  // Two items of one name (two buttons) are told apart by their code.
  const named = (i: (typeof items)[number]) => (i.code && items.filter((x) => x.name === i.name).length > 1 ? `${i.name} ${i.code}` : i.name)
  return items.map((i) => (i.mrNumbers.length ? `${named(i)} issued for ${i.covers} pcs only.` : `${named(i)}: not asked for on any requisition yet.`)).join(' · ')
}

// ─── Recording work ────────────────────────────────────────────

export interface ShortDraft {
  item: MaterialItem
  shortQty: number
  pieces: number
}

/**
 * The items these pieces, worked at the stage, would use beyond what is ready: exact, by each piece's own colour and
 * size. In-house, or for the outside unit given. Empty: there is enough. Cutting: never checked.
 */
export async function checkMaterialForWork(tx: Tx, a: { moId: string; stepId: string; vendorId?: string | null; pieces: Array<{ bundleId: string; qty: number }> }): Promise<ShortDraft[]> {
  const pieces = a.pieces.filter((p) => p.qty > 0)
  if (!pieces.length) return []
  const L = await load(tx, a.moId)
  const step = L.steps.find((s) => s.id === a.stepId)
  if (!step || step.kind === 'CUTTING') return []
  const ready = compute(L)
  const st = ready.stages.find((s) => s.stepId === a.stepId)
  if (!st || st.kind !== 'CHECKED') return []
  const part = a.vendorId ? st.units.find((u) => u.vendorId === a.vendorId) : st.inHouse
  if (!part) return []
  const bundles = await tx.productionBundle.findMany({ where: { id: { in: pieces.map((p) => p.bundleId) } }, select: { id: true, moLineId: true, sizeId: true } })
  const byId = new Map(bundles.map((b) => [b.id, b]))
  const out: ShortDraft[] = []
  for (const it of part.items) {
    if (!it.mustIssue) continue
    const u = L.uses.get(`${a.stepId}|${it.itemId}`)!
    let extra = 0
    let count = 0
    for (const p of pieces) {
      const b = byId.get(p.bundleId)
      const per = L.perPiece(u, b?.moLineId ?? null, b?.sizeId ?? null)
      if (per > 0) {
        extra += p.qty * per
        count += p.qty
      }
    }
    const over = it.used + extra - it.ready
    if (count && over > EPS) out.push({ item: it, shortQty: r3(Math.min(over, extra)), pieces: count })
  }
  return out
}

/**
 * Refuses work beyond the material, naming each short item (the owner: "Wash care issued for 60 pcs only."). A
 * production manager may allow it with a reason: then the items short are returned, to be kept as Material pending.
 */
export async function assertMaterialForWork(
  tx: Tx,
  a: { moId: string; stepId: string; pieces: Array<{ bundleId: string; qty: number }>; reason?: string | null; mayApprove: boolean },
): Promise<ShortDraft[]> {
  const short = await checkMaterialForWork(tx, a)
  if (!short.length) return []
  const step = await tx.mOStep.findUniqueOrThrow({ where: { id: a.stepId }, select: { name: true } })
  const mrs = [...new Set(short.flatMap((s) => s.item.mrNumbers))]
  const data = {
    short: short.map((s) => ({ itemId: s.item.itemId, name: s.item.name, unit: s.item.unit, covers: s.item.covers, shortQty: s.shortQty, mrNumbers: s.item.mrNumbers })),
    mayAllow: a.mayApprove,
  }
  if (a.reason?.trim()) {
    if (!a.mayApprove) throw new AppError('Only a production manager can allow work beyond the material issued.', 403, 'NEEDS_APPROVAL', data)
    return short
  }
  throw new AppError(
    `Not recorded: ${step.name}'s material is not issued for these pieces. ${shortWords(short.map((s) => s.item))} ${
      mrs.length ? `Ask the store to issue ${mrs.join(', ')}` : 'Ask the store to raise and issue its requisition'
    }, or a production manager can allow it.`,
    409,
    'MATERIAL_SHORT',
    data,
  )
}

/** Keeps the items allowed beyond the material as Material pending, until the stage's material covers them. */
export async function savePending(
  tx: Tx,
  drafts: ShortDraft[],
  at: { moId: string; stepId: string; eventId: string | null; reason: string; allowedById: string | null; vendorId?: string | null },
) {
  if (!drafts.length) return 0
  await tx.materialPending.createMany({
    data: drafts.map((d) => ({
      moId: at.moId,
      stepId: at.stepId,
      itemId: d.item.itemId,
      shortQty: d.shortQty,
      pieces: d.pieces,
      reason: at.reason,
      allowedById: at.allowedById,
      vendorId: at.vendorId ?? null,
      eventId: at.eventId,
    })),
  })
  return drafts.length
}

/** Clears the allowances the material now covers (an issue, a card's trims, a challan). Returns how many cleared. */
export async function syncMaterialPending(tx: Tx, moId: string | null | undefined): Promise<number> {
  if (!moId) return 0
  const open = await tx.materialPending.findMany({ where: { moId, clearedAt: null }, select: { id: true, stepId: true, itemId: true, vendorId: true } })
  if (!open.length) return 0
  const ready = compute(await load(tx, moId))
  const done = open.filter((r) => !stillShort(ready, r)).map((r) => r.id)
  if (done.length) await tx.materialPending.updateMany({ where: { id: { in: done } }, data: { clearedAt: new Date() } })
  return done.length
}

/**
 * An order cannot be closed, nor completed short, while Material pending is open (26 Dec 2026, the owner): each
 * allowance named with its stage, item, how much is short, who allowed it and why, and the requisition to issue.
 */
export async function assertNoMaterialPending(tx: Tx, moId: string, moNumber: string, doing: 'closed' | 'completed short' = 'closed') {
  await syncMaterialPending(tx, moId)
  const ready = await materialReady(tx, moId)
  if (!ready.pendingOpen) return
  const day = (d: Date) => d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
  const parts = ready.stages.flatMap((s) =>
    s.pending.map((p) => {
      const it = [s.inHouse, ...s.units].flatMap((x) => x.items).find((i) => i.itemId === p.itemId)
      const unit = it?.unit ? ` ${it.unit}` : ''
      const mrs = it?.mrNumbers.length ? ` Issue it on ${it.mrNumbers.join(', ')} first.` : ' Raise and issue its requisition first.'
      const who = p.allowedBy ? `allowed by ${p.allowedBy} on ${day(p.createdAt)}: "${p.reason}"` : `${p.reason}, on ${day(p.createdAt)}`
      return `${s.name} — ${p.itemName}, ${r3(p.shortQty)}${unit} short (${who}).${mrs}`
    }),
  )
  throw new AppError(`${moNumber} cannot be ${doing}: material is pending at ${parts.join(' · ')}`, 409, 'MATERIAL_PENDING')
}

/** The allowances still open on an order, as its stages show them. */
export async function openPending(db: Db, moId: string) {
  return (await materialReady(db, moId)).stages.flatMap((s) => s.pending.map((p) => ({ ...p, stage: s.name })))
}
