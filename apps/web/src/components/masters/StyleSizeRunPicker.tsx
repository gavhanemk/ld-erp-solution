'use client'

import { useEffect, useState } from 'react'
import { api, apiErrorMessage, can } from '@/lib/api'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { SizeRunDialog, sizeOrder, type SizeRun } from '@/components/masters/SizeRunDialog'

/**
 * The Style form's Size Run (8 Dec 2026, the owner: add one without leaving
 * the style, as the other fields do): the Size Runs master, searchable, with
 * "+ Add new size run" opening that master's own window over the style form.
 * The run saved there goes into Masters → Size Runs and is picked here;
 * nothing typed on the style is lost.
 */
export function StyleSizeRunPicker({ value, onChange }: { value: unknown; onChange: (v: string) => void }) {
  const current = typeof value === 'string' ? value : ''
  const [runs, setRuns] = useState<SizeRun[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [adding, setAdding] = useState<string | null>(null)
  const mayAdd = can('masters', 'create')

  useEffect(() => {
    let live = true
    api
      .get<{ data: SizeRun[] }>('/masters/size-groups?limit=500&sort=name&order=asc', { fresh: true })
      .then((r) => live && setRuns(r.data))
      .catch((err) => live && setProblem(apiErrorMessage(err, 'Could not load the size runs. Is the API running?')))
    return () => {
      live = false
    }
  }, [])

  // The runs in use, and the style's own even if it was switched off since.
  const shown = (runs ?? []).filter((r) => r.isActive || r.id === current)
  const sizesOf = (r: SizeRun) =>
    [...(r.sizes ?? [])]
      .sort((a, b) => a.sequence - b.sequence || sizeOrder(a.code, b.code))
      .map((s) => s.code)
      .join(' · ')

  return (
    <>
      <SmartSelect
        className="form-input"
        value={current}
        onChange={(e) => onChange(e.target.value)}
        onCreate={mayAdd ? (typed) => setAdding(typed) : undefined}
        createNoun="size run"
        aria-label="Size Run"
      >
        <option value="">{runs || problem ? 'Select...' : 'Loading...'}</option>
        {shown.map((r) => (
          <option key={r.id} value={r.id} data-sub={sizesOf(r) || undefined}>
            {r.name}
            {r.isActive ? '' : ' (switched off)'}
          </option>
        ))}
      </SmartSelect>
      {problem && <p className="form-help !text-red-400">{problem}</p>}

      {adding !== null && (
        <SizeRunDialog
          record={null}
          initialName={adding}
          layer="z-[60]"
          onClose={() => setAdding(null)}
          onSaved={(_message, saved) => {
            setAdding(null)
            if (!saved) return
            setRuns((rs) => [...(rs ?? []).filter((r) => r.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name)))
            onChange(saved.id)
          }}
        />
      )}
    </>
  )
}
