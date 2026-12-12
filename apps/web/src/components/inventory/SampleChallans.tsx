'use client'
import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Printer } from 'lucide-react'
import { api, can } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { ScrollableTable } from '@/components/tables/ScrollableTable'

/** A sample's job-work challan, as Sampling lists it (GET /sampling/job-work). */
interface SampleChallan {
  id: string
  number: string
  sentOn: string
  expectedBack: string | null
  unit: string
  stage: string
  requestNumber: string
  title: string
  revision: number
  sent: number
  back: number
  out: number
  status: 'OPEN' | 'CLOSED' | 'CANCELLED'
}

const STATUS: Record<SampleChallan['status'], { label: string; badge: string }> = {
  OPEN: { label: 'Pieces out', badge: 'badge-warning' },
  CLOSED: { label: 'All back', badge: 'badge-success' },
  CANCELLED: { label: 'Cancelled', badge: 'badge-danger' },
}

/**
 * Sample pieces out with job workers, under Job Work Out's challans (owner,
 * 12 Dec 2026: "both modules should link"). They are sent and received on the
 * sample, which keeps them colour by colour and size by size; here each opens
 * its sample and prints its challan. A sample's own "In Job Work Out" link
 * comes here (#sample-challans) with its challan marked (?jw=).
 */
export function SampleChallans({ search }: { search: string }) {
  const [rows, setRows] = useState<SampleChallan[]>([])
  const box = useRef<HTMLDivElement>(null)
  const [marked, setMarked] = useState('')
  const allowed = can('sampling', 'view')
  useEffect(() => {
    if (typeof window !== 'undefined') setMarked(new URLSearchParams(window.location.search).get('jw') ?? '')
  }, [])
  useEffect(() => {
    if (!allowed) return
    let live = true
    const t = setTimeout(() => {
      api
        .get<{ data: SampleChallan[] }>(`/sampling/job-work?q=${encodeURIComponent(search.trim())}`)
        .then((res) => live && setRows(res.data))
        // Sampling switched off, or no right to it: nothing to add.
        .catch(() => live && setRows([]))
    }, 300)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [allowed, search])
  // Come from a sample: show its challan.
  useEffect(() => {
    if (rows.length && typeof window !== 'undefined' && window.location.hash === '#sample-challans')
      box.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [rows.length])
  if (!allowed || !rows.length) return null
  const open = rows.filter((r) => r.status === 'OPEN').length
  return (
    <div id="sample-challans" ref={box} className="glass-card scroll-mt-24 p-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 pt-3">
        <h3 className="font-semibold">Sample challans</h3>
        <span className="text-muted-foreground text-xs">
          {rows.length} · {open} with pieces out · sent and received on the sample
        </span>
      </div>
      <ScrollableTable>
        <table className="data-table w-full">
          <thead>
            <tr>
              <th>Challan</th>
              <th>Job worker</th>
              <th>Work</th>
              <th>Sample</th>
              <th className="text-right">Sent</th>
              <th className="text-right">Back</th>
              <th className="text-right">Still out</th>
              <th>Due back</th>
              <th>Status</th>
              <th>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={r.number === marked ? 'bg-primary/10' : undefined}>
                <td className="whitespace-nowrap">
                  <span className="font-mono text-xs">{r.number}</span>
                  <span className="text-muted-foreground block text-xs">{formatDate(r.sentOn)}</span>
                </td>
                <td>{r.unit}</td>
                <td>{r.stage}</td>
                <td className="min-w-[12rem]">
                  <span className="badge-purple mr-1.5">Sample</span>
                  <Link
                    href={`/sampling/requests/${r.requestNumber}?step=Making&round=${r.revision}`}
                    className="text-primary font-mono text-xs hover:underline"
                  >
                    {r.requestNumber}
                  </Link>
                  <span className="text-muted-foreground block text-xs">{r.title}</span>
                </td>
                <td className="text-right tabular-nums">{r.sent} pcs</td>
                <td className="text-right tabular-nums">{r.back}</td>
                <td className="text-right font-semibold tabular-nums">{r.out}</td>
                <td className="whitespace-nowrap">{r.expectedBack ? formatDate(r.expectedBack) : '—'}</td>
                <td>
                  <span className={STATUS[r.status].badge}>{STATUS[r.status].label}</span>
                </td>
                <td>
                  <a
                    className="btn-ghost text-xs"
                    href={`/print/sample-job-work/${r.id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Print ${r.number}`}
                  >
                    <Printer size={13} /> Challan
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollableTable>
    </div>
  )
}
