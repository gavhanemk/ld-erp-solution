'use client'

import { useEffect, useState } from 'react'
import { Palette } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'

/**
 * Which parameters a category's items come in (30 Nov 2026): Buttons &
 * Fasteners in Colour and Size, Fabric in Colour. An item filed here can then
 * have its variants made from the Parameter Master's values. A parameter its
 * items' variants already use cannot be taken off (the server says so).
 */
export function CategoryParametersDialog({
  category,
  onClose,
  onSaved,
}: {
  category: { id: string; name: string; parentId?: string | null }
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const [all, setAll] = useState<Array<{ id: string; name: string; code: string; isActive: boolean; values: Array<{ isActive: boolean }> }>>([])
  const [picked, setPicked] = useState<string[]>([])
  const [inherited, setInherited] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void (async () => {
      try {
        const [params, mine] = await Promise.all([
          api.get<{ data: typeof all }>('/masters/parameters'),
          api.get<{ data: { own: string[]; effective: Array<{ id: string }> } }>(`/masters/item-categories/${category.id}/parameters`),
        ])
        setAll(params.data.filter((p) => p.isActive))
        setPicked(mine.data.own)
        // With none of its own, it takes its main category's.
        if (!mine.data.own.length) setInherited(mine.data.effective.map((p) => p.id))
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Could not load the parameters.')
      }
    })()
  }, [category.id])

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      const r = await api.patch<{ message: string }>(`/masters/item-categories/${category.id}/parameters`, { parameterIds: picked })
      onSaved(r.message)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'That could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <FormFrame
      icon={Palette}
      title={`Colours & sizes — ${category.name}`}
      subtitle="What its items' variants are made by"
      width="max-w-lg"
      busy={busy}
      error={error}
      onClose={onClose}
      primary={
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void save()}>
          Save
        </button>
      }
      footer={
        <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      }
      footerNote="Values are kept in Masters → Parameters"
    >
      <div className="space-y-3 p-5">
        <p className="text-muted-foreground text-sm">
          Tick what items in {category.name} come in. Each item then gets its variants from these, one per combination: 2 colours × 3 sizes make 6.
          {!category.parentId && <> Every subcategory under it takes these too, unless it has its own.</>}
        </p>
        {all.map((p) => {
          const on = picked.includes(p.id)
          return (
            <label key={p.id} className="border-border hover:bg-secondary/50 flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5">
              <input
                type="checkbox"
                className="accent-primary h-4 w-4"
                checked={on}
                onChange={() => setPicked(on ? picked.filter((x) => x !== p.id) : [...picked, p.id])}
              />
              <span className="text-foreground font-medium">{p.name}</span>
              <span className="text-muted-foreground ml-auto text-xs">{p.values.filter((v) => v.isActive).length} in the master</span>
            </label>
          )
        })}
        {!picked.length && inherited.length > 0 && (
          <p className="text-muted-foreground text-xs">
            None ticked: it takes its main category&rsquo;s ({all.filter((p) => inherited.includes(p.id)).map((p) => p.name).join(' and ')}).
          </p>
        )}
      </div>
    </FormFrame>
  )
}
