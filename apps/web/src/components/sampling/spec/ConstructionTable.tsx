'use client'
import { Plus, Trash2 } from 'lucide-react'
import { CONSTRUCTION_AREAS, SAMPLE_CONSTRUCTION_MAX_ROWS } from '@ld-erp/shared'
import { cn } from '@/lib/utils'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import type { ConstructionEditRow } from '../specRules'
import { CELL, TH } from './parts'

let seq = 0
const newRowKey = () => `ct${++seq}`

/**
 * How the sample is made, row by row (owner, 16 Dec 2026): the one
 * construction table. Typed in the specification; the tech pack shows the same
 * rows, read only, and prints them. Without `onChange` it only shows them.
 */
export function ConstructionTable({
  rows,
  onChange,
  readOnly = false,
}: {
  rows: ConstructionEditRow[]
  onChange?: (rows: ConstructionEditRow[]) => void
  readOnly?: boolean
}) {
  const locked = readOnly || !onChange
  const row = (key: string, patch: Partial<ConstructionEditRow>) =>
    onChange?.(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)))
  return (
    <div className="space-y-2">
      <div className="border-border overflow-x-auto rounded-lg border">
        <table className="w-full min-w-max text-sm">
          <thead className="bg-secondary/60">
            <tr className="border-border border-b">
              <th className={cn(TH, 'w-40 pl-3')}>Area</th>
              <th className={cn(TH, 'w-48')}>Seam / stitch</th>
              <th className={cn(TH, 'w-28 text-right')}>Stitches per inch</th>
              <th className={cn(TH, 'w-56')}>Finish</th>
              <th className={cn(TH, 'w-56')}>Notes</th>
              {!locked && (
                <th className={cn(TH, 'w-12 pr-3')}>
                  <span className="sr-only">Remove</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.key} className="border-border/50 border-b">
                <td className="py-1.5 pl-3 pr-1.5">
                  <SmartSelect
                    className={cn(CELL, 'w-full')}
                    value={r.area}
                    disabled={locked}
                    onChange={(e) => row(r.key, { area: e.target.value })}
                    onCreate={locked ? undefined : (typed) => row(r.key, { area: typed.trim().slice(0, 60) })}
                    createNoun="area"
                    aria-label={`Construction row ${i + 1} area`}
                  >
                    {r.area && !(CONSTRUCTION_AREAS as readonly string[]).includes(r.area) && (
                      <option value={r.area}>{r.area}</option>
                    )}
                    {CONSTRUCTION_AREAS.map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  </SmartSelect>
                </td>
                <td className="px-1.5 py-1.5">
                  <input
                    className={cn(CELL, 'w-full')}
                    value={r.seam}
                    disabled={locked}
                    maxLength={200}
                    placeholder="e.g. 301 lockstitch"
                    onChange={(e) => row(r.key, { seam: e.target.value })}
                    aria-label={`Construction row ${i + 1} seam`}
                  />
                </td>
                <td className="px-1.5 py-1.5">
                  <StepInput
                    className={cn(CELL, 'w-full text-right tabular-nums')}
                    min={1}
                    max={30}
                    value={r.spi == null ? '' : String(r.spi)}
                    disabled={locked}
                    placeholder="—"
                    onValueChange={(v) =>
                      row(r.key, { spi: v.trim() ? Math.min(30, Math.max(1, Math.round(Number(v)) || 1)) : null })
                    }
                    aria-label={`Construction row ${i + 1} stitches per inch`}
                  />
                </td>
                <td className="px-1.5 py-1.5">
                  <input
                    className={cn(CELL, 'w-full')}
                    value={r.finish}
                    disabled={locked}
                    maxLength={200}
                    placeholder="e.g. Top-stitch 1/16 in"
                    onChange={(e) => row(r.key, { finish: e.target.value })}
                    aria-label={`Construction row ${i + 1} finish`}
                  />
                </td>
                <td className="px-1.5 py-1.5">
                  <input
                    className={cn(CELL, 'w-full')}
                    value={r.notes}
                    disabled={locked}
                    maxLength={500}
                    onChange={(e) => row(r.key, { notes: e.target.value })}
                    aria-label={`Construction row ${i + 1} notes`}
                  />
                </td>
                {!locked && (
                  <td className="py-1.5 pl-1 pr-3">
                    <button
                      type="button"
                      className="btn-ghost h-8 px-2"
                      title="Take this row off"
                      onClick={() => onChange?.(rows.filter((x) => x.key !== r.key))}
                    >
                      <Trash2 size={14} />
                    </button>
                  </td>
                )}
              </tr>
            ))}
            {!rows.length && (
              <tr>
                <td colSpan={locked ? 5 : 6} className="text-muted-foreground px-3 py-4 text-center">
                  No construction rows yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {!locked && (
        <button
          type="button"
          className="btn-secondary h-9 px-3 text-sm"
          disabled={rows.length >= SAMPLE_CONSTRUCTION_MAX_ROWS}
          onClick={() =>
            onChange?.([...rows, { key: newRowKey(), area: '', seam: '', spi: null, finish: '', notes: '' }])
          }
        >
          <Plus size={14} /> Add a row
        </button>
      )}
    </div>
  )
}
