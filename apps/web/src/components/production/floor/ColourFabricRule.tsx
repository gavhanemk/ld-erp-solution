'use client'

/**
 * A colour is cut from its own fabric (colour-wise BOM, 21 Dec 2026, the
 * owner): on a line whose BOM gives each colour its own fabric, the windows
 * that give a cutter fabric or take a cut back say which fabric is the
 * colour's, and another one needs a production manager's reason, kept on the
 * lay. A line whose BOM is not colour-wise (ownFabrics null) is cut from any
 * fabric issued to the order, as before.
 */

/** A cutting line as GET /production/orders/:id/cutting gives it: its colour and its own fabrics. */
export interface CutLine {
  id: string
  color: string
  /** The colour's own fabric items; null when any fabric issued may be cut. */
  ownFabrics: string[] | null
  ownFabricCodes: string[]
}

type PickedFabric = { itemId: string; code: string } | undefined

/** Whether the fabric is not the colour's own: only on a colour-wise BOM. */
export const notOwnFabric = (line: CutLine | null | undefined, fabric: PickedFabric) => !!line?.ownFabrics && !!fabric && !line.ownFabrics.includes(fabric.itemId)

/** What still stops the save, in words: nothing when the fabric is the colour's own or a manager gave a reason. */
export function colourFabricProblem(line: CutLine | null | undefined, fabric: PickedFabric, reason: string, manager: boolean): string | null {
  if (!notOwnFabric(line, fabric)) return null
  if (!manager) return `${fabric!.code} is not ${line!.color}'s fabric: pick ${line!.ownFabricCodes.join(' or ')}.`
  return reason.trim() ? null : `Say why ${line!.color} is cut from ${fabric!.code}.`
}

/** The note itself: which fabric is the colour's, and a production manager's reason for another. */
export function ColourFabricNote({
  colour,
  own,
  fabric,
  reason,
  onReason,
  manager,
}: {
  colour: string
  own: string[]
  fabric: string
  reason: string
  onReason: (v: string) => void
  manager: boolean
}) {
  return (
    <div className="warn-text mt-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
      <p>
        <b>
          {fabric} is not {colour}&apos;s fabric.
        </b>{' '}
        {colour} is cut from {own.join(' or ')}.
        {manager ? ' To cut it from this one anyway, say why: it is kept on the lay.' : ' Only a production manager can allow another fabric.'}
      </p>
      {manager && (
        <input
          className="form-input mt-1.5 h-8 text-xs"
          value={reason}
          maxLength={300}
          placeholder="Why this fabric, e.g. the buyer agreed to it"
          aria-label="Why this fabric"
          onChange={(e) => onReason(e.target.value)}
        />
      )}
    </div>
  )
}

/** Under the fabric box: which fabric is the colour's, and a production manager's reason for another. */
export function ColourFabricRule({
  line,
  fabric,
  reason,
  onReason,
  manager,
}: {
  line: CutLine | null | undefined
  fabric: PickedFabric
  reason: string
  onReason: (v: string) => void
  manager: boolean
}) {
  if (!notOwnFabric(line, fabric)) return null
  return <ColourFabricNote colour={line!.color} own={line!.ownFabricCodes} fabric={fabric!.code} reason={reason} onReason={onReason} manager={manager} />
}

/** The colour's own fabrics first in a fabric list, then the rest. */
export const ownFirst = <F extends { itemId: string }>(list: F[], line: CutLine | null | undefined) =>
  line?.ownFabrics ? [...list.filter((f) => line.ownFabrics!.includes(f.itemId)), ...list.filter((f) => !line.ownFabrics!.includes(f.itemId))] : list
