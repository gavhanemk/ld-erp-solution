'use client'

import { useEffect, useState } from 'react'
import { History } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { Section } from '@/components/purchase/Section'

/**
 * The whole order's story in one list, oldest first: the quotation it may
 * have started as, the sales order it was won on, every material
 * requisition raised for it, and this manufacturing order itself (17 Dec
 * 2026, the owner: "the travel of that order from Quotation, SO, MO till
 * production completion"; "mention all steps material requisition happened
 * and approved"). Each entry on a different document says so, in one plain
 * sentence — "Sales order LDC-2627-0002 confirmed" — rather than a label
 * stuck on the front of it; an entry on this MO itself needs no such prefix,
 * since that's what this whole screen already is.
 */

interface Entry {
  id: string
  at: string
  by: string | null
  /** One document, or several raised/decided together in the one action — "Raise requisitions" makes one per process in a single go. */
  docs: string[]
  docKind: 'Quotation' | 'Sales order' | 'Material requisition' | 'Manufacturing order'
  what: string
  changes: string[]
}

/**
 * "Sales order LDC-2627-0002 confirmed" — the document named, then what
 * happened to it, as one sentence; "3 requisitions raised — MR-1, MR-2,
 * MR-3" when one action covered several (17 Dec 2026, the owner: raised for
 * the whole order in one go, so it should read as one thing that happened,
 * not three).
 */
const headline = (h: Entry) => {
  if (h.docKind === 'Manufacturing order' || h.docs.length === 0) return h.what
  const tail = `${h.what.charAt(0).toLowerCase()}${h.what.slice(1)}`
  if (h.docs.length > 1) return `${h.docs.length} requisitions ${tail} — ${h.docs.join(', ')}`
  const label = h.docKind === 'Material requisition' ? `Requisition ${h.docs[0]}` : `${h.docKind} ${h.docs[0]}`
  return `${label} ${tail}`
}

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })

/**
 * A change line's own label, bold, ahead of its detail: "LD-SH-2602 Navy ·
 * BOM v1.0 → v1.1" reads as a line about Navy with a detail after it, not one
 * flat sentence — the same split a list of several lines under one headline
 * needs most, since that is where "structured" was missing.
 */
const splitChange = (c: string) => {
  const at = [c.indexOf(': '), c.indexOf(' · ')].filter((n) => n >= 0)
  if (!at.length) return { lead: null, rest: c }
  const i = Math.min(...at)
  return { lead: c.slice(0, i), rest: c.slice(i) }
}

export function MoJourney({ moId }: { moId: string }) {
  const [entries, setEntries] = useState<Entry[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    setEntries(null)
    setError(null)
    api
      .get<{ data: Entry[] }>(`/production/orders/${moId}/journey`)
      .then((r) => alive && setEntries(r.data))
      .catch((err) => alive && setError(err instanceof ApiError ? err.message : 'Could not load its history.'))
    return () => {
      alive = false
    }
  }, [moId])

  return (
    <Section icon={History} title="Order history">
      <p className="text-muted-foreground mb-3 text-xs">
        From quotation, to sales order, to its material requisitions, to this manufacturing order — oldest first, the way it actually happened.
      </p>
      {error ? (
        <p className="text-destructive text-sm">{error}</p>
      ) : entries === null ? (
        <div className="space-y-2">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="skeleton h-9 w-full rounded-lg" />
          ))}
        </div>
      ) : entries.length === 0 ? (
        <p className="text-muted-foreground text-sm">Nothing recorded for it yet.</p>
      ) : (
        <ol className="border-border relative space-y-3 border-l pl-4">
          {entries.map((h, i) => (
            <li key={h.id} className="relative">
              <span
                className={`absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-card ${i === entries.length - 1 ? 'bg-primary' : 'bg-muted-foreground/50'}`}
                aria-hidden
              />
              <p className="text-sm">
                <span className="text-foreground font-semibold">{headline(h)}</span>
                <span className="text-muted-foreground">
                  {' '}
                  · {h.by ?? 'Someone'} · {when(h.at)}
                </span>
              </p>
              {h.changes.length > 0 && (
                <ul className="text-muted-foreground mt-1 space-y-1 text-xs">
                  {h.changes.map((c, j) => {
                    const { lead, rest } = splitChange(c)
                    return (
                      <li key={j} className="flex items-start gap-1.5">
                        <span className="bg-muted-foreground/40 mt-[5px] h-1 w-1 shrink-0 rounded-full" aria-hidden />
                        <span>
                          {lead && <span className="text-foreground font-medium">{lead}</span>}
                          {rest}
                        </span>
                      </li>
                    )
                  })}
                </ul>
              )}
            </li>
          ))}
        </ol>
      )}
    </Section>
  )
}
