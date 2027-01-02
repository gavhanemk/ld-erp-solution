'use client'

import { AlertTriangle, RotateCcw } from 'lucide-react'

const fmt = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })

/**
 * Materials changed by hand, then the pieces changed (owner, 2 Jan 2027, Part A point 10): they no longer match the
 * BOM for the pieces now asked. Said, with each difference, and Reset to BOM — nothing is changed without the click.
 */
export function BomMismatchNotice({ pieces, rows, onReset }: { pieces: number; rows: Array<{ key: string; name: string; unit: string; typed: number; bom: number }>; onReset: () => void }) {
  if (!rows.length) return null
  return (
    <div className="mb-3 flex flex-wrap items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2.5 text-sm" data-jwo-bom-mismatch>
      <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-500" />
      <div className="min-w-0 flex-1">
        <p className="text-foreground font-medium">
          The materials were changed by hand, and the pieces changed after: they no longer match the BOM for {fmt(pieces)} pieces.
        </p>
        <p className="text-muted-foreground mt-0.5 text-xs">
          {rows.map((r) => `${r.name}: ${fmt(r.typed)} ${r.unit} typed, the BOM needs ${fmt(r.bom)}`).join(' · ')}
        </p>
      </div>
      <button type="button" className="btn-secondary h-8 shrink-0 px-3 text-xs" onClick={onReset} data-jwo-bom-reset>
        <RotateCcw size={13} /> Reset to BOM
      </button>
    </div>
  )
}
