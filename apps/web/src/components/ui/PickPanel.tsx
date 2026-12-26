'use client'

import { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Plus, Search, X } from 'lucide-react'
import { hasSeparator, matchPasted, splitPasted, usedMost } from '@/lib/pickMany'

/*
 * One list for picking colours, sizes or any parameter's values (26 Dec 2026, the owner: "make selection of colour
 * more user friendly and dynamic, in both phone and desktop"). Every colour box opens it: in a dropdown at a desk,
 * in a full-screen sheet on a phone.
 *
 *   - Type to search; Enter ticks the top match and clears the box: type, Enter, type, Enter.
 *   - Paste a list (Excel, WhatsApp: commas, new lines, tabs) and every match is ticked; what matches nothing is
 *     named, with "+ New colour" beside it where the person may add one.
 *   - Select all (only what matches, when something is typed) and Clear.
 *   - The most used at the top of a long list; at a desk the list runs in columns.
 *
 * Nothing is ticked when it opens. Every tick goes through the box's own `onSet`, so its form's rules still apply.
 */

export interface PickOption {
  id: string
  name: string
  code?: string | null
  /** A word after the name: "made" for a value with variants. */
  tag?: string | null
  /** Shown, never ticked or unticked from here. */
  locked?: boolean
}

/** A colour's dot: its own colour when the name is one (RED, navy, teal), else a plain ring. */
export function ColourDot({ name }: { name: string }) {
  const n = name.trim().toLowerCase()
  const real = typeof CSS !== 'undefined' && CSS.supports?.('color', n) ? n : null
  return <span aria-hidden className="border-border inline-block h-2.5 w-2.5 shrink-0 rounded-full border" style={real ? { backgroundColor: real } : undefined} />
}

export function PickPanel({
  word,
  options,
  isTicked,
  onSet,
  usage,
  dots = false,
  mayAdd = false,
  onNew,
  phone,
  onDone,
}: {
  /** One value, lower case: "colour", "size". */
  word: string
  options: PickOption[]
  isTicked: (id: string) => boolean
  /** Several ticked (on) or unticked at once. */
  onSet: (ids: string[], on: boolean) => void
  usage?: Record<string, number> | null
  /** A colour dot beside each name. */
  dots?: boolean
  mayAdd?: boolean
  /** "+ New colour": the box's own way of adding one, with the name typed. */
  onNew?: (name: string) => void
  phone: boolean
  onDone: () => void
}) {
  const [query, setQuery] = useState('')
  const [missing, setMissing] = useState<string[]>([])
  const [said, setSaid] = useState<string | null>(null)

  const q = query.trim().toLowerCase()
  const shown = useMemo(
    () => (q && !hasSeparator(query) ? options.filter((o) => o.name.toLowerCase().includes(q) || (o.code ?? '').toLowerCase().includes(q)) : options),
    [options, q, query],
  )
  const top = q ? [] : usedMost(options, usage)
  const free = (os: PickOption[]) => os.filter((o) => !o.locked)
  const picked = options.filter((o) => isTicked(o.id))
  const allOn = free(shown).length > 0 && free(shown).every((o) => isTicked(o.id))
  const canAdd = mayAdd && !!onNew

  /** A pasted or typed list: every match ticked, the rest named. */
  const takeList = (text: string) => {
    const { found, missing: none } = matchPasted(splitPasted(text), options)
    const ids = free(found)
      .filter((o) => !isTicked(o.id))
      .map((o) => o.id)
    if (ids.length) onSet(ids, true)
    setMissing(none)
    setSaid(found.length ? `${found.length} ${found.length === 1 ? word : `${word}s`} ticked.` : null)
    setQuery('')
  }

  const row = (o: PickOption) => {
    const on = isTicked(o.id)
    return (
      <li key={o.id}>
        <button
          type="button"
          role="option"
          aria-selected={on}
          data-pick={o.name}
          disabled={o.locked}
          onClick={() => onSet([o.id], !on)}
          title={o.locked ? `${o.name} stays as it is` : undefined}
          className={`hover:bg-secondary flex w-full items-center gap-2 rounded px-2 text-left text-sm ${phone ? 'min-h-[44px] py-2' : 'py-1.5'} ${o.locked ? 'cursor-default opacity-70' : ''}`}
        >
          <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${on ? 'border-primary bg-primary text-primary-foreground' : 'border-border'}`}>{on && <Check size={11} />}</span>
          {dots && <ColourDot name={o.name} />}
          <span className="text-foreground min-w-0 flex-1 truncate">{o.name}</span>
          {o.tag && <span className="text-muted-foreground text-[10px]">{o.tag}</span>}
          {o.code && <span className="text-muted-foreground font-mono text-[10px]">{o.code}</span>}
        </button>
      </li>
    )
  }
  const list = (os: PickOption[], label: string) => (
    <ul role="listbox" aria-multiselectable="true" aria-label={label} className={phone ? 'flex flex-col' : 'grid grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] gap-x-1'} data-pick-list={label}>
      {os.map(row)}
    </ul>
  )
  const plural = `${word}s`

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-pick-panel>
      <div className="border-border flex items-center gap-2 border-b px-2.5 py-2">
        <Search size={14} className="text-muted-foreground shrink-0" />
        <input
          autoFocus={!phone}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setSaid(null)
          }}
          onPaste={(e) => {
            const text = e.clipboardData.getData('text')
            if (!hasSeparator(text)) return
            e.preventDefault()
            takeList(text)
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return
            e.preventDefault()
            if (hasSeparator(query)) return takeList(query)
            const hit = free(shown)[0]
            if (hit && !isTicked(hit.id)) {
              onSet([hit.id], true)
              setSaid(`${hit.name} ticked.`)
            }
            setQuery('')
          }}
          placeholder={`Search or paste ${options.length} ${plural}…`}
          aria-label={`Search or paste ${plural}`}
          className={`text-foreground placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent focus:outline-none ${phone ? 'text-base' : 'text-sm'}`}
          data-pick-search
        />
        {query && (
          <button type="button" className="text-muted-foreground hover:text-foreground" aria-label="Clear the search" onClick={() => setQuery('')}>
            <X size={14} />
          </button>
        )}
      </div>

      <div className="border-border flex flex-wrap items-center gap-2 border-b px-2.5 py-1.5 text-xs">
        {free(shown).length > 1 && (
          <button
            type="button"
            className="btn-secondary h-7 px-2 py-0 text-xs"
            onClick={() => {
              const ids = free(shown).map((o) => o.id)
              onSet(allOn ? ids.filter((id) => isTicked(id)) : ids.filter((id) => !isTicked(id)), !allOn)
              setSaid(null)
            }}
            data-pick-all
          >
            {allOn ? 'Unselect' : 'Select'} all {free(shown).length}
            {q ? ' matching' : ''}
          </button>
        )}
        {picked.length > 0 && (
          <button
            type="button"
            className="btn-ghost h-7 px-2 py-0 text-xs"
            onClick={() => {
              onSet(free(picked).map((o) => o.id), false)
              setSaid(null)
            }}
            data-pick-clear
          >
            Clear
          </button>
        )}
        <span className="text-muted-foreground ml-auto tabular-nums" data-pick-count>
          {picked.length} picked
        </span>
      </div>

      {(said || missing.length > 0) && (
        <div className="border-border space-y-1 border-b px-2.5 py-1.5 text-xs" role="status">
          {said && <p className="text-muted-foreground">{said}</p>}
          {missing.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5" data-pick-missing>
              <span className="warn-text">Not found: {missing.join(', ')}.</span>
              {canAdd &&
                missing.slice(0, 3).map((m) => (
                  <button key={m} type="button" className="text-primary flex items-center gap-0.5 font-medium hover:underline" onClick={() => onNew!(m)}>
                    <Plus size={11} /> New {word} “{m}”
                  </button>
                ))}
            </div>
          )}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto p-1">
        {top.length > 0 && (
          <>
            <p className="text-muted-foreground px-2 pb-0.5 pt-1 text-[10px] font-medium uppercase tracking-wide">Used most</p>
            {list(top, `${plural} used most`)}
            <p className="text-muted-foreground px-2 pb-0.5 pt-2 text-[10px] font-medium uppercase tracking-wide">All {plural}</p>
          </>
        )}
        {list(shown, `All ${plural}`)}
        {shown.length === 0 && (
          <p className="text-muted-foreground px-2 py-3 text-center text-xs">
            {options.length ? `No ${word} matches “${query.trim()}”.` : `No ${plural} to pick yet.`}
          </p>
        )}
      </div>

      <div className="border-border flex items-center justify-between gap-2 border-t px-2.5 py-1.5">
        {canAdd ? (
          <button type="button" className="text-primary flex items-center gap-1 text-xs font-medium hover:underline" onClick={() => onNew!(query.trim())}>
            <Plus size={12} /> New {word}
            {query.trim() && !hasSeparator(query) ? ` “${query.trim()}”` : ''}
          </button>
        ) : (
          <span />
        )}
        {phone && (
          <button type="button" className="btn-primary min-h-[44px] px-4" onClick={onDone} data-pick-done>
            Done ({picked.length} picked)
          </button>
        )}
      </div>
    </div>
  )
}

/** A phone's full-screen sheet for the list, above the form it opens from; Done (or Escape, the box's own) closes it. */
export function PickSheet({ title, onDone, children }: { title: string; onDone: () => void; children: React.ReactNode }) {
  if (typeof document === 'undefined') return null
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={title} className="bg-background fixed inset-0 z-[1000] flex flex-col" data-pick-sheet>
      <div className="border-border flex items-center justify-between border-b px-3 py-2">
        <p className="text-foreground text-base font-semibold">{title}</p>
        <button type="button" className="btn-ghost min-h-[44px] px-3" aria-label="Close" onClick={onDone}>
          <X size={18} />
        </button>
      </div>
      {children}
    </div>,
    document.body,
  )
}
