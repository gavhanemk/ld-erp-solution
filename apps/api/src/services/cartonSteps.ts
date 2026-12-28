import type { Step } from './trace.service'

/** Pieces of a carton's take-out or move rows ([{ qty }, …] as saved). */
export const movePieces = (lines: unknown) => (Array.isArray(lines) ? lines.reduce((s: number, l: { qty?: number }) => s + Number(l?.qty ?? 0), 0) : 0)

/** One packing list of an order, as Track & Trace reads it (barcodes Phase 4). */
export interface PackingListStory {
  plNumber: string
  dcNumber: string
  cartons: number
  pieces: number
  issuedAt: Date
  issuedBy: string | null
  cancelledAt: Date | null
  cancelledBy: string | null
  cancelReason: string | null
}

/** An order's packing lists in its Track & Trace: each issued at dispatch, and cancelled with its challan. */
export function packingListSteps(lists: PackingListStory[]): Step[] {
  return lists.flatMap((l) => [
    { at: l.issuedAt, phase: 'despatch' as const, title: `Packing list ${l.plNumber} issued`, detail: `${l.cartons} ${l.cartons === 1 ? 'carton' : 'cartons'}, ${l.pieces} pcs on ${l.dcNumber}`, ref: l.plNumber, by: l.issuedBy },
    ...(l.cancelledAt
      ? [{ at: l.cancelledAt, phase: 'despatch' as const, title: `Packing list ${l.plNumber} cancelled`, detail: l.cancelReason ? `With ${l.dcNumber}: ${l.cancelReason}` : `With ${l.dcNumber}`, ref: l.plNumber, by: l.cancelledBy }]
      : []),
  ])
}

/** One carton of an order, with what happened to it, as Track & Trace reads it. */
export interface CartonStory {
  code: string
  createdAt: Date
  by: string | null
  pieces: number
  packedAtStep: boolean
  moves: Array<{ kind: 'TAKE_OUT' | 'MOVE' | 'PUT_IN' | 'SPLIT' | 'MERGE' | 'REPACK'; at: Date; by: string | null; pieces: number; to: string | null; note?: string | null }>
}

/**
 * An order's cartons in its Track & Trace (barcodes Phase 3, 23 Dec 2026): each carton packed, pieces taken out of
 * it (loose in which store), and the carton moved whole to another store — dated and signed. Since 28 Dec 2026 also
 * pieces put in, part split into a new carton, merged into another, and re-packed on its dispatched challan.
 */
export function cartonSteps(cartons: CartonStory[]): Step[] {
  const steps: Step[] = []
  for (const c of cartons) {
    steps.push({ at: c.createdAt, phase: 'store', title: `Carton ${c.code} packed`, detail: `${c.pieces} pcs${c.packedAtStep ? ' at the Packing step' : ' in the store'}`, ref: c.code, by: c.by })
    for (const m of c.moves) {
      // "Into CT-000017", "From CT-000012", "Re-packed on DC-…": the other carton or the challan, in words.
      const said = m.note ? m.note.replace(/^./, (x) => x.toLowerCase()) : null
      steps.push(
        m.kind === 'TAKE_OUT'
          ? { at: m.at, phase: 'store', title: `Pieces taken out of ${c.code}`, detail: `${m.pieces} pcs, loose in ${m.to ?? 'the store'}`, ref: c.code, by: m.by }
          : m.kind === 'PUT_IN'
            ? { at: m.at, phase: 'store', title: `Pieces put into ${c.code}`, detail: `${m.pieces} pcs from ${m.to ?? 'the store'}`, ref: c.code, by: m.by }
            : m.kind === 'SPLIT'
              ? { at: m.at, phase: 'store', title: `${c.code} split`, detail: `${m.pieces} pcs ${said ?? ''}`.trim(), ref: c.code, by: m.by }
              : m.kind === 'MERGE'
                ? { at: m.at, phase: 'store', title: `${c.code} merged`, detail: `${m.pieces} pcs ${said ?? ''}`.trim(), ref: c.code, by: m.by }
                : m.kind === 'REPACK'
                  ? { at: m.at, phase: 'despatch', title: `${c.code} re-packed`, detail: `${m.pieces} pcs moved${said ? ` · ${said}` : ''}`, ref: c.code, by: m.by }
                  : { at: m.at, phase: 'store', title: `${c.code} moved to ${m.to ?? 'another store'}`, detail: `${m.pieces} pcs`, ref: c.code, by: m.by },
      )
    }
  }
  return steps
}
