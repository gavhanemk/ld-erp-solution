'use client'

import { useCallback, useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, Palette, Plus } from 'lucide-react'
import { api, apiErrorMessage, can } from '@/lib/api'

/**
 * Style colours not spelt as the Colours master spells them (2 Dec 2026):
 * the ones typed before the style form picked from Masters → Parameters →
 * Colour. A preview first — nothing changes until a button is pressed:
 *   - "Use Black": "BLACK" renamed to the master's "Black" on every style
 *     that has it, with its finished-goods items and BOMs, in one go (only a
 *     case-or-spaces difference);
 *   - "Add to Colours": the colour added to the master as it is spelt.
 */

interface Row {
  colour: string
  styles: Array<{ id: string; code: string; name: string }>
  items: number
  match: { id: string; name: string; code: string } | null
  switchedOff: boolean
}
interface Check {
  styles: number
  colours: number
  notInMaster: Row[]
}

const SHOWN_STYLES = 6

export function StyleColourCheck({ onChanged }: { onChanged: () => void }) {
  const [check, setCheck] = useState<Check | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [asking, setAsking] = useState<string | null>(null)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [parameterId, setParameterId] = useState<string | null>(null)
  const mayRename = can('masters.styles', 'edit')
  const mayAdd = can('masters.parameters', 'create')

  const load = useCallback(() => {
    api
      .get<{ data: Check }>('/masters/styles/colour-check', { fresh: true })
      .then((r) => setCheck(r.data))
      .catch(() => setCheck(null))
  }, [])
  useEffect(load, [load])

  if (!check || check.notInMaster.length === 0) return null
  const rows = check.notInMaster

  const after = (text: string) => {
    setMessage({ ok: true, text })
    load()
    onChanged()
  }
  const use = async (r: Row) => {
    if (!r.match) return
    setBusy(r.colour)
    setMessage(null)
    try {
      const res = await api.post<{ message?: string }>('/masters/styles/colour-check/use', { colour: r.colour, valueId: r.match.id })
      after(res.message ?? `"${r.colour}" is now "${r.match.name}".`)
    } catch (err) {
      setMessage({ ok: false, text: apiErrorMessage(err, 'Could not rename the colour. Is the API running?') })
    } finally {
      setBusy(null)
      setAsking(null)
    }
  }
  const addToMaster = async (r: Row) => {
    setBusy(r.colour)
    setMessage(null)
    try {
      let pid = parameterId
      if (!pid) {
        pid = (await api.get<{ data: { parameterId: string } }>('/masters/styles/colours', { fresh: true })).data.parameterId
        setParameterId(pid)
      }
      const res = await api.post<{ data: { name: string; code: string } }>('/masters/parameter-values', { parameterId: pid, name: r.colour })
      after(`${res.data.name} (${res.data.code}) added to Masters → Parameters → Colour.`)
    } catch (err) {
      setMessage({ ok: false, text: apiErrorMessage(err, `Could not add ${r.colour} to Colours. Is the API running?`) })
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="border-border bg-muted/20 mb-3 rounded-lg border p-3 text-sm" data-colour-check>
      <button type="button" className="flex w-full items-center gap-2 text-left" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        <Palette size={15} className="text-muted-foreground" />
        <span className="font-medium">Colours not in the master: {rows.length}</span>
        <span className="text-muted-foreground text-xs">
          on {new Set(rows.flatMap((r) => r.styles.map((s) => s.id))).size} of {check.styles} styles — typed before colours came from Masters → Parameters → Colour.
          Nothing changes until you press a button.
        </span>
      </button>
      {open && (
        <div className="mt-3 space-y-2">
          <div className="border-border max-h-[24rem] max-w-full overflow-auto rounded-lg border">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-card text-muted-foreground sticky top-0 text-left text-xs">
                  <th className="px-3 py-2 font-medium">Colour on the style</th>
                  <th className="px-3 py-2 font-medium">Styles using it</th>
                  <th className="px-3 py-2 text-right font-medium">FG items</th>
                  <th className="px-3 py-2 font-medium">In the master</th>
                  <th className="px-3 py-2 font-medium"></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.colour} className="border-border border-t align-top" data-colour-row={r.colour}>
                    <td className="px-3 py-2 font-medium">{r.colour}</td>
                    <td className="px-3 py-2">
                      <span className="font-mono text-xs" title={r.styles.map((s) => `${s.code} ${s.name}`).join('\n')}>
                        {r.styles
                          .slice(0, SHOWN_STYLES)
                          .map((s) => s.code)
                          .join(', ')}
                        {r.styles.length > SHOWN_STYLES ? ` and ${r.styles.length - SHOWN_STYLES} more` : ''}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{r.items}</td>
                    <td className="px-3 py-2">
                      {r.match ? (
                        <span>
                          {r.match.name} <span className="text-muted-foreground font-mono text-[10px]">{r.match.code}</span>
                        </span>
                      ) : r.switchedOff ? (
                        <span className="text-muted-foreground">Switched off — switch it on in Masters → Parameters</span>
                      ) : (
                        <span className="text-muted-foreground">Not there</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      {r.match && mayRename ? (
                        asking === r.colour ? (
                          <span className="inline-flex items-center gap-1">
                            <span className="text-xs">
                              Rename on {r.styles.length} {r.styles.length === 1 ? 'style' : 'styles'}
                              {r.items ? ` and ${r.items} ${r.items === 1 ? 'item' : 'items'}` : ''}?
                            </span>
                            <button type="button" className="btn-primary h-7 px-2.5 text-xs" disabled={busy === r.colour} onClick={() => void use(r)}>
                              {busy === r.colour ? 'Renaming…' : 'Yes, rename'}
                            </button>
                            <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onClick={() => setAsking(null)}>
                              Cancel
                            </button>
                          </span>
                        ) : (
                          <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onClick={() => setAsking(r.colour)} title={`Spell it “${r.match.name}” on its styles, their finished-goods items and BOMs`}>
                            Use {r.match.name}
                          </button>
                        )
                      ) : !r.match && !r.switchedOff && mayAdd ? (
                        <button type="button" className="btn-secondary h-7 px-2.5 text-xs" disabled={busy === r.colour} onClick={() => void addToMaster(r)}>
                          <Plus size={12} /> {busy === r.colour ? 'Adding…' : 'Add to Colours'}
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-muted-foreground text-xs">
            “Use” renames a colour only where it differs from the master by capitals or spaces; orders, quotations and other papers already made keep what they say.
          </p>
        </div>
      )}
      {message && (
        <p className={`mt-2 text-xs ${message.ok ? 'text-foreground' : 'text-red-400'}`} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </p>
      )}
    </div>
  )
}
