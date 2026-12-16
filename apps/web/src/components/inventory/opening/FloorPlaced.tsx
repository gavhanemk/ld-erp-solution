'use client'

import Link from 'next/link'
import { ExternalLink, Factory, Printer } from 'lucide-react'
import { stickerLinks } from './floorLinks'

/**
 * What a save put on the Production Floor (spec §5): the orders — each with
 * the opening cut records this entry's bundles on it hang off — the bundles,
 * and how many stages they are at.
 */
export interface FloorDone {
  mos?: Array<{ id: string; moNumber: string; made: boolean; cuttings?: string[] }>
  bundles?: Array<{ id: string; code: string; moId: string; cuttingId?: string }>
  stages?: number
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
const floorUrl = (moNumber: string) => `/production/floor?tab=cards&q=${encodeURIComponent(moNumber)}`
const open = (url: string) => window.open(url, '_blank', 'noopener')
/** An order's bundle stickers: the print page takes one order at a time, by its opening cut records (floorLinks). */
const printOrder = (m: { id: string; cuttings?: string[]; ids: string[] }) => {
  for (const url of stickerLinks(m, m.ids)) open(url)
}

/**
 * After saving opening stock: the semi-finished pieces that went onto the
 * Production Floor, order by order — made by this entry, or added to one
 * already there — with their bundle stickers to print and a link to each
 * order on the floor. Nothing when no pieces went there.
 */
export function FloorPlaced({ done }: { done: FloorDone }) {
  const bundles = done.bundles ?? []
  if (!bundles.length) return null
  const orders = (done.mos ?? []).map((m) => ({ ...m, ids: bundles.filter((b) => b.moId === m.id).map((b) => b.id) })).filter((m) => m.ids.length)
  const printAll = () => {
    for (const m of orders) printOrder(m)
  }
  return (
    <div className="border-border rounded-lg border" aria-label="On the production floor">
      <div className="border-border flex flex-wrap items-center justify-between gap-3 border-b px-4 py-2.5">
        <p className="text-foreground flex items-center gap-2 text-sm font-medium">
          <Factory size={15} className="text-primary shrink-0" />
          On the production floor: {plural(orders.length, 'production order', 'production orders')}, {plural(bundles.length, 'bundle', 'bundles')}
          {done.stages ? ` at ${plural(done.stages, 'stage', 'stages')}` : ''}
        </p>
        <button type="button" className="btn-primary h-8 text-xs" onClick={printAll}>
          <Printer size={13} /> Print bundle stickers ({bundles.length})
        </button>
      </div>
      <ul className="divide-border divide-y text-sm">
        {orders.map((m) => (
          <li key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
            <span className="font-mono text-xs font-semibold text-teal-400">{m.moNumber}</span>
            <span className="text-muted-foreground text-xs">
              {m.made ? 'made by this entry' : 'added to'} · {plural(m.ids.length, 'bundle', 'bundles')}
            </span>
            <span className="ml-auto flex flex-wrap items-center gap-1.5">
              {orders.length > 1 && (
                <button type="button" className="btn-ghost h-7 px-2 text-xs" onClick={() => printOrder(m)} aria-label={`Print the stickers of ${m.moNumber}`}>
                  <Printer size={12} /> Print {plural(m.ids.length, 'sticker', 'stickers')}
                </button>
              )}
              <Link href={floorUrl(m.moNumber)} target="_blank" className="btn-ghost h-7 px-2 text-xs" aria-label={`Open ${m.moNumber} on the Production Floor`}>
                <ExternalLink size={12} /> Open on the Production Floor
              </Link>
            </span>
          </li>
        ))}
      </ul>
      {orders.length > 1 && (
        <p className="text-muted-foreground border-border border-t px-4 py-2 text-[11px]">
          Each order&rsquo;s stickers open in a tab of their own. If your browser opens only one, print the others from their rows.
        </p>
      )}
    </div>
  )
}
