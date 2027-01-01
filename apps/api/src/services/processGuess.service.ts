import type { Prisma, PrismaClient } from '@prisma/client'

type Db = PrismaClient | Prisma.TransactionClient
/*
 * Which process a material is for when its BOM line names no department (moved out of the production routes, 29 Dec
 * 2026, so the order's plan, the stage check and the Materials screen all use the one rule): the process of the BOM
 * line's department where it names one; else fabric to cutting, interlining to fusing, buttons to kaj-button, packing
 * material to packing, and everything else sewn on — thread, labels, trims — to stitching.
 */

export type ProcessOption = { id: string; name: string; kind: string; department: { id: string; name: string } }

export function guessProcess(
  r: { item: { name: string; type: string; category: string }; department: { id: string } | null },
  processes: ProcessOption[],
): string | null {
  if (r.department) {
    const own = processes.find((p) => p.department.id === r.department!.id)
    if (own) return own.id
  }
  const what = `${r.item.category} ${r.item.name}`
  const byKind = (kind: string) => processes.find((p) => p.kind === kind)?.id ?? null
  const byName = (re: RegExp) => processes.find((p) => re.test(p.name))?.id ?? null
  if (r.item.type === 'PACKING_MATERIAL' || /pack|poly ?bag|carton|tissue|collar clip|price tag|hang ?tag|barcode/i.test(what)) return byKind('PACKING')
  if (/interlining|fusing/i.test(what)) return byName(/fusing/i) ?? byKind('CUTTING')
  if (/button/i.test(what)) return byName(/kaj|button/i) ?? byKind('STITCHING')
  if (/fabric|cloth|poplin|twill|denim|shirting|suiting/i.test(what)) return byKind('CUTTING')
  return byKind('STITCHING')
}

/** An item's category in words, as the plan writes it: "Trims › Buttons". */
export const categoryWords = (c: { name: string; parent?: { name: string } | null } | null | undefined) => [c?.parent?.name, c?.name].filter(Boolean).join(' › ')

/**
 * The processes a material on an order can be for (the Materials tab's Process list): its stages' own once loaded,
 * else its routing's first, then every other process. QC processes use no material and are left out.
 */
export async function processesForMo(db: Db, moId: string): Promise<ProcessOption[]> {
  const sel = { id: true, name: true, kind: true, department: { select: { id: true, name: true } } } as const
  const mo = await db.manufacturingOrder.findUnique({
    where: { id: moId },
    select: {
      routingId: true,
      steps: { orderBy: { sequence: 'asc' }, select: { operation: { select: sel } } },
      lines: { select: { styleId: true } },
    },
  })
  const workSteps = (ops: Array<{ id: string; name: string; kind: string; department: { id: string; name: string } }>) =>
    [...new Map(ops.filter((o) => o.kind !== 'QC').map((o) => [o.id, o])).values()]
  if (mo?.steps.length) return workSteps(mo.steps.map((s) => s.operation))
  const styleIds = [...new Set((mo?.lines ?? []).map((l) => l.styleId).filter((x): x is string => !!x))]
  const routing = await db.routing.findFirst({
    where: { isActive: true, OR: [...(mo?.routingId ? [{ id: mo.routingId }] : []), ...(styleIds.length ? [{ styleId: { in: styleIds } }] : [])] },
    orderBy: { version: 'desc' },
    select: { steps: { orderBy: { sequence: 'asc' }, select: { operation: { select: sel } } } },
  })
  const all = await db.operation.findMany({ where: { isActive: true }, select: sel, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] })
  // The routing's steps first, then any other process, should a material be for one off the route.
  const first = workSteps((routing?.steps ?? []).map((s) => s.operation))
  return workSteps([...first, ...all])
}
