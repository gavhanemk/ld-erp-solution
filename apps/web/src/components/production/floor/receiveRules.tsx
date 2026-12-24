'use client'

import { AlertTriangle } from 'lucide-react'

/*
 * What both Receive cut forms check the same way (24 Dec 2026, the owner's build prompt): the day received, fabric
 * per piece against the BOM, more than is with the cutter, and taking the user to the first thing to put right.
 * The server checks each again on save.
 */

/** A day as the date box holds it, in the user's own time: "2026-12-24". */
export function localDay(d: Date | string = new Date()): string {
  const x = typeof d === 'string' ? new Date(d) : d
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`
}

/** "23 Dec 2026". */
export const dayText = (ymd: string) => new Date(`${ymd}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })

/** Received on: not a day still to come, not before the issue's own day. */
export function dateProblem(date: string, issueDay: string): string | null {
  if (!date) return 'Enter the day the cut pieces came back.'
  if (date > localDay()) return 'Received on cannot be a future date.'
  if (date < issueDay) return `Received on cannot be before the issue date, ${dayText(issueDay)}.`
  return null
}

/** A size received beyond what is with the cutter: who may allow it, and how. */
export function overCutterText(has: number, manager: boolean): string {
  return manager
    ? `More than the ${has} with the cutter. Tick “Allow more than the order” to receive it.`
    : `More than the ${has} with the cutter. Only a production manager can receive more.`
}

/** Save pressed with something to put right: to the first of it, its box ready to type in. */
export function goToFirst(ids: string[]) {
  const el = ids.map((id) => document.getElementById(id)).find(Boolean)
  if (!el) return
  el.scrollIntoView({ block: 'center', behavior: 'smooth' })
  el.querySelector<HTMLElement>('input:not([disabled]), select, button')?.focus({ preventScroll: true })
}

const two = (v: number) => v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const upTo3 = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })

/**
 * Fabric used against the BOM: "Total used 197.76 m · 1.65 m per piece · BOM 1.55 m", per piece over every piece
 * received, rejected ones too. More than the allowed % above the BOM is warned of, never stopped.
 */
export function FabricUseLine({ used, pieces, bom, unit, overPct }: { used: number; pieces: number; bom: number | null; unit: string; overPct: number }) {
  const perPiece = pieces > 0 ? used / pieces : null
  const over = perPiece != null && bom ? ((perPiece - bom) / bom) * 100 : null
  return (
    <div className="mt-2 space-y-1.5 text-sm">
      <p className="tabular-nums">
        <span className="font-medium">Total used {two(used)} {unit}</span>
        <span className="text-muted-foreground"> · {perPiece != null ? `${two(perPiece)} ${unit} per piece` : 'per piece once pieces are entered'} · </span>
        <span className="text-muted-foreground">{bom ? `BOM ${upTo3(bom)} ${unit}` : 'BOM not set'}</span>
      </p>
      {over != null && over > overPct + 1e-9 && (
        <p className="warn-text flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2">
          <AlertTriangle size={15} className="mt-0.5 shrink-0" /> Fabric use is {over.toFixed(1)}% above the BOM. Check left over, damaged and short.
        </p>
      )}
    </div>
  )
}
