'use client'

import Link from 'next/link'
import { MapPin, ScanLine } from 'lucide-react'
import { Timeline } from './Timeline'
import { Fact } from './TraceBits'
import type { Step, Target } from './traceTypes'

/** One sticker or roll, as Track & Trace is handed it (GET /trace/package/:id). */
export interface PackageStory {
  package: {
    id: string
    code: string
    status: string
    qty: number
    initialQty: number
    unit: string
    packType: string
    lotNo: string | null
    rack: string | null
    store: string
    item: { code: string; name: string; shade: string }
  }
  roll: {
    rollNo: number
    of: number | null
    inLot: number | null
    rollKey: string
    lot: string | null
    note: string | null
    grnId: string
  } | null
  steps: Step[]
}

const STATUS: Record<string, { label: string; cls: string }> = {
  IN_STOCK: { label: 'In store', cls: 'badge-success' },
  ON_FLOOR: { label: 'On the floor', cls: 'badge-info' },
  EMPTY: { label: 'Used up', cls: 'badge-neutral' },
  SPLIT: { label: 'Cut into pieces', cls: 'badge-info' },
  VOID: { label: 'Sticker withdrawn', cls: 'badge-neutral' },
  MERGED: { label: 'Put into another package', cls: 'badge-neutral' },
}
const qty = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })

/**
 * A sticker's story (10 Dec 2026): what it is now — its roll in its lot, the
 * supplier's shade lot, where it sits — and everything that happened to it
 * since it came in, dated, timed and signed.
 */
export function PackageTrace({ p }: { p: PackageStory; open: (t: Target) => void }) {
  const pk = p.package
  const st = STATUS[pk.status] ?? { label: pk.status, cls: 'badge-neutral' }
  return (
    <div className="space-y-4">
      <div className="glass-card p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-2xl font-bold tracking-wide text-primary">{pk.code}</span>
          <span className={`badge ${st.cls}`}>{st.label}</span>
          {p.roll && (
            <span className="badge badge-info">
              Roll {p.roll.rollNo}
              {p.roll.of ? ` of ${p.roll.of}` : p.roll.inLot ? ` · ${p.roll.inLot} in lot` : ''}
            </span>
          )}
          <Link href={`/inventory/scan?code=${encodeURIComponent(pk.code)}`} className="text-primary ml-auto inline-flex items-center gap-1 text-sm font-medium hover:underline">
            <ScanLine size={14} /> Open the sticker
          </Link>
        </div>
        <h2 className="text-foreground mt-1 text-xl font-semibold leading-tight">{pk.item.name}</h2>
        <p className="text-muted-foreground text-sm">
          <span className="font-mono">{pk.item.code}</span>
          {pk.item.shade ? ` · ${pk.item.shade}` : ''}
        </p>
        <p className="border-primary/30 bg-primary/10 text-foreground mt-2 inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-medium">
          <MapPin size={15} className="text-primary shrink-0" /> {pk.store}
          {pk.rack ? ` · rack ${pk.rack}` : ''} · {qty(pk.qty)} {pk.unit} in it of {qty(pk.initialQty)}
        </p>
        <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
          <Fact label="Lot No">{pk.lotNo ? <span className="font-mono">{pk.lotNo}</span> : '—'}</Fact>
          <Fact label="Unique Key">{p.roll ? <span className="font-mono">{p.roll.rollKey}</span> : '—'}</Fact>
          <Fact label="Roll">
            {p.roll ? (p.roll.of ? `${p.roll.rollNo} of ${p.roll.of}` : p.roll.inLot ? `${p.roll.rollNo} · ${p.roll.inLot} in lot` : p.roll.rollNo) : '—'}
          </Fact>
        </div>
        {p.roll?.note && <p className="text-muted-foreground mt-2 text-sm">Note: {p.roll.note}</p>}
      </div>

      <Timeline steps={p.steps} />
    </div>
  )
}
