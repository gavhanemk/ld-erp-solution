/**
 * The stage a BOM item is used at (26 Dec 2026, the owner): one of its department's stages on the routing. A
 * department with one stage there: that one, filled in. With more: the one chosen, and until one is chosen the
 * department's last stage on the routing. Used by the BOM window and by the floor's material check alike.
 */

export interface StageStep {
  operationId: string
  departmentId: string
  sequence: number
  name: string
}

/** The department's stages on a routing (or an order's route), in route order. */
export function bomStageOptions(steps: StageStep[], departmentId: string | null | undefined): Array<{ operationId: string; name: string }> {
  if (!departmentId) return []
  const seen = new Set<string>()
  return [...steps]
    .filter((s) => s.departmentId === departmentId)
    .sort((a, b) => a.sequence - b.sequence)
    .filter((s) => (seen.has(s.operationId) ? false : (seen.add(s.operationId), true)))
    .map((s) => ({ operationId: s.operationId, name: s.name }))
}

/** The item's stage among those options: the chosen one if it is one of them, the only one, else the last. */
export function bomStageFor(
  options: Array<{ operationId: string; name: string }>,
  chosen: string | null | undefined,
): { operationId: string | null; name: string | null; chosen: boolean; last: boolean } {
  if (!options.length) return { operationId: null, name: null, chosen: false, last: false }
  const picked = chosen ? options.find((o) => o.operationId === chosen) : undefined
  if (picked) return { operationId: picked.operationId, name: picked.name, chosen: true, last: false }
  const end = options[options.length - 1]
  return { operationId: end.operationId, name: end.name, chosen: false, last: options.length > 1 }
}
