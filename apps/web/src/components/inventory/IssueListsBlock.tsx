'use client'

import { useState } from 'react'
import { CheckCircle2, ChevronDown, Smartphone } from 'lucide-react'

/*
 * The phone's issue lists of a requisition, kept in detail (29 Dec 2026, the owner: "we should have track of this
 * sticker (one sticker for all) also in detail so we can keep track of all issued stickers"): each list's reference,
 * who made it and when, whether it was issued, by whom and when, and — opened — every sticker on it: how much went,
 * what is left on it, or the sticker made for the part that went onto the floor. Each of those stickers' own history
 * names the list too.
 */

export interface IssueListSticker {
  code: string
  item: string
  unit: string
  qty: number
  /** What is left on it after the issue; null for a list not issued yet. */
  left: number | null
  /** The sticker made for the part that went, when it was cut off a roll. */
  issuedAs: string | null
}

export interface IssueListInfo {
  id: string
  ref: string
  createdAt: string
  createdBy: string | null
  issuedAt: string | null
  issuedBy: string | null
  stickers: IssueListSticker[]
  loose: Array<{ item: string; unit: string; qty: number }>
}

const fmt = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })
const when = (d: string) => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
const own = (code: string) => code.match(/\d{4}-\d{5}$/)?.[0] ?? code
/** "4,320 pcs · 600 mtr": a figure per unit, never added across units. */
const totals = (xs: Array<{ qty: number; unit: string }>) => {
  const m = new Map<string, number>()
  for (const x of xs) m.set(x.unit, (m.get(x.unit) ?? 0) + x.qty)
  return [...m.entries()].map(([u, q]) => `${fmt(q)} ${u}`).join(' · ')
}

export function IssueListsBlock({ lists }: { lists: IssueListInfo[] }) {
  const [open, setOpen] = useState<string | null>(lists.find((l) => l.issuedAt)?.id ?? null)
  if (!lists.length) return <p className="text-muted-foreground text-sm">None yet. Issue from phone makes one: one QR for the whole list.</p>
  return (
    <ul className="space-y-2" data-issue-lists>
      {lists.map((l) => {
        const on = open === l.id
        const all = [...l.stickers, ...l.loose]
        return (
          <li key={l.id} className="border-border overflow-hidden rounded-lg border" data-issue-list={l.ref}>
            <button type="button" className="hover:bg-secondary/40 flex w-full items-start gap-2.5 px-3 py-2.5 text-left" onClick={() => setOpen(on ? null : l.id)} aria-expanded={on}>
              <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${l.issuedAt ? 'bg-emerald-500/15 text-emerald-600' : 'bg-secondary text-muted-foreground'}`}>
                {l.issuedAt ? <CheckCircle2 size={15} /> : <Smartphone size={15} />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="text-foreground font-mono text-sm font-semibold">{l.ref}</span>
                  <span className={`badge ${l.issuedAt ? 'badge-success' : 'badge-neutral'}`}>{l.issuedAt ? 'Issued' : 'Not issued'}</span>
                </span>
                <span className="text-muted-foreground block text-xs">
                  {all.length} {all.length === 1 ? 'box' : 'boxes'} · {totals(all)}
                </span>
                <span className="text-muted-foreground block text-xs">
                  Made {l.createdBy ? `by ${l.createdBy} ` : ''}· {when(l.createdAt)}
                </span>
                {l.issuedAt && (
                  <span className="block text-xs text-emerald-600">
                    Issued on the phone{l.issuedBy ? ` by ${l.issuedBy}` : ''} · {when(l.issuedAt)}
                  </span>
                )}
              </span>
              <ChevronDown size={15} className={`text-muted-foreground mt-1 shrink-0 transition-transform ${on ? 'rotate-180' : ''}`} />
            </button>
            {on && (
              <div className="border-border border-t">
                <table className="w-full text-xs tabular-nums" data-issue-list-stickers>
                  <thead className="bg-secondary/50 text-muted-foreground text-[10px] uppercase tracking-wide">
                    <tr>
                      <th className="px-3 py-1.5 text-left font-semibold">Sticker</th>
                      <th className="px-2 py-1.5 text-right font-semibold">Went</th>
                      <th className="px-3 py-1.5 text-left font-semibold">{l.issuedAt ? 'After' : 'Item'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {l.stickers.map((s) => (
                      <tr key={s.code} className="border-border border-t">
                        <td className="text-foreground whitespace-nowrap px-3 py-1.5 font-mono font-semibold" title={s.code}>
                          {own(s.code)}
                        </td>
                        <td className="text-foreground whitespace-nowrap px-2 py-1.5 text-right">
                          {fmt(s.qty)} <span className="text-muted-foreground">{s.unit}</span>
                        </td>
                        <td className="text-muted-foreground px-3 py-1.5">
                          {!l.issuedAt
                            ? s.item
                            : s.issuedAs
                              ? `as ${own(s.issuedAs)} on the floor${s.left ? ` · ${fmt(s.left)} ${s.unit} left` : ''}`
                              : s.left
                                ? `${fmt(s.left)} ${s.unit} left`
                                : 'all of it went'}
                        </td>
                      </tr>
                    ))}
                    {l.loose.map((s, i) => (
                      <tr key={`loose-${i}`} className="border-border border-t">
                        <td className="text-muted-foreground px-3 py-1.5">No sticker</td>
                        <td className="text-foreground whitespace-nowrap px-2 py-1.5 text-right">
                          {fmt(s.qty)} <span className="text-muted-foreground">{s.unit}</span>
                        </td>
                        <td className="text-muted-foreground px-3 py-1.5">{s.item}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}
