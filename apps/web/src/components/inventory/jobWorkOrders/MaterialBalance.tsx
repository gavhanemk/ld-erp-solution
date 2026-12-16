'use client'

import { useEffect, useState } from 'react'
import { AlertCircle, CheckCircle2, Scale } from 'lucide-react'
import { api, apiErrorMessage } from '@/lib/api'
import { qty } from './orderTypes'

/*
 * An order's material balance (owner, 15 Dec 2026): for each line, where
 * everything sent is now, in the unit it went out in, and what happened to what
 * came back, in the unit it came back in. Each row adds up, and says so. The
 * figures are R17's (services/jobWork/figures.ts), the same as the reports'.
 */

interface BalanceFigures {
  sent: number
  sentFirst: number
  sentRework: number
  used: number
  unworked: number
  processLoss: number
  damagedThere: number
  lost: number
  sentOnward: number
  pending: number
  short: number
  excess: number
  cameBack: number
  passed: number
  bGrade: number
  reworkOut: number
  rejected: number
  damagedAtInspection: number
  toInspect: number
  sentAddsUp: boolean
  backAddsUp: boolean
}

interface BalanceLine {
  id: string
  lineNo: number
  item: string
  unit: string
  backAs: string
  backUnit: string
  figures: BalanceFigures | null
}

const dash = <span className="text-muted-foreground">—</span>
/** A figure, or a dash for nothing. */
const n = (v: number, strong = false) => (v > 0.0005 ? <span className={strong ? 'font-semibold' : undefined}>{qty(v)}</span> : dash)

function AddsUp({ ok, what }: { ok: boolean; what: string }) {
  return ok ? (
    <CheckCircle2 size={16} className="inline text-emerald-500" aria-label={`${what} adds up`} />
  ) : (
    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-500" title={`${what} does not add up: the line's records disagree. Tell your ERP administrator.`}>
      <AlertCircle size={14} /> Check
    </span>
  )
}

export function MaterialBalance({ orderId, version }: { orderId: string; version: number }) {
  const [lines, setLines] = useState<BalanceLine[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    api
      .get<{ data: { lines: BalanceLine[] } }>(`/inventory/job-work/orders/${orderId}/figures`, { fresh: true })
      .then((r) => alive && (setLines(r.data.lines), setError(null)))
      .catch((err) => alive && setError(apiErrorMessage(err, 'Could not work out the material balance.')))
    return () => {
      alive = false
    }
  }, [orderId, version])

  const rows = (lines ?? []).filter((l): l is BalanceLine & { figures: BalanceFigures } => !!l.figures)
  const th = (label: string, tip: string, right = true) => (
    <th className="whitespace-nowrap" style={right ? { textAlign: 'right' } : undefined} title={tip}>
      {label}
    </th>
  )

  return (
    <div className="glass-card overflow-hidden p-0">
      <div className="border-b border-border px-4 py-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <Scale size={15} className="text-primary" /> Material balance
        </h2>
        <p className="mt-0.5 text-xs text-muted-foreground">Where everything sent is now, and what happened to what came back. Each row adds up; the tick shows it does.</p>
      </div>
      {error ? (
        <p className="px-4 py-4 text-sm text-red-500">{error}</p>
      ) : !lines ? (
        <p className="px-4 py-4 text-sm text-muted-foreground">Working it out…</p>
      ) : rows.length === 0 ? (
        <p className="px-4 py-4 text-sm text-muted-foreground">Nothing has gone out on this order yet.</p>
      ) : (
        <>
          <div className="px-4 pb-1 pt-3 text-xs font-semibold text-foreground">Where everything sent is now · in the unit sent</div>
          <div className="overflow-x-auto">
            <table className="data-table table-compact min-w-full">
              <thead>
                <tr className="bg-secondary">
                  <th style={{ width: 28 }}>#</th>
                  {th('Item', 'What went out', false)}
                  {th('Sent', 'Everything sent: the first time, and again for rework')}
                  {th('Used', 'Worked on and back: as itself, or made into what came back')}
                  {th('Returned Unused', 'Came back as it went, not worked on')}
                  {th('Process Loss', 'Lost in the process, as the job worker declared it')}
                  {th('Damaged There', 'Spoiled at the job worker and not returned')}
                  {th('Lost', 'Written off as lost when the order was closed by hand')}
                  {th('Sent On', 'Sent on from them to another job worker')}
                  {th('Still With Job Worker', 'Not yet accounted for: still with them')}
                  <th className="text-center" style={{ width: 70 }} title="Sent = Used + Returned unused + Process loss + Damaged there + Lost + Sent on + Still with job worker">
                    Adds Up
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((l) => {
                  const f = l.figures
                  return (
                    <tr key={l.id}>
                      <td className="text-xs text-muted-foreground">{l.lineNo}</td>
                      <td className="min-w-[160px] text-sm">
                        {l.item} <span className="text-xs text-muted-foreground">{l.unit}</span>
                      </td>
                      <td className="whitespace-nowrap text-right tabular-nums">
                        {n(f.sent, true)}
                        {f.sentRework > 0.0005 && (
                          <div className="text-[11px] text-muted-foreground">
                            {qty(f.sentFirst)} first · {qty(f.sentRework)} again for rework
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap text-right tabular-nums">{n(f.used)}</td>
                      <td className="whitespace-nowrap text-right tabular-nums">{n(f.unworked)}</td>
                      <td className="whitespace-nowrap text-right tabular-nums">{n(f.processLoss)}</td>
                      <td className="whitespace-nowrap text-right tabular-nums">{n(f.damagedThere)}</td>
                      <td className="whitespace-nowrap text-right tabular-nums">{f.lost > 0.0005 ? <span className="text-red-500">{qty(f.lost)}</span> : dash}</td>
                      <td className="whitespace-nowrap text-right tabular-nums">{n(f.sentOnward)}</td>
                      <td className="whitespace-nowrap text-right tabular-nums">
                        {n(f.pending, true)}
                        {f.short > 0.0005 && (
                          <div className="text-[11px] text-amber-600" title="Their challans said more came back than we counted: those pieces are still counted as with the job worker">
                            {qty(f.short)} {l.backUnit} short on their challan
                          </div>
                        )}
                      </td>
                      <td className="text-center">
                        <AddsUp ok={f.sentAddsUp} what="What was sent" />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          <div className="border-t border-border px-4 pb-1 pt-3 text-xs font-semibold text-foreground">What came back · in the unit it came back in</div>
          <div className="overflow-x-auto">
            <table className="data-table table-compact min-w-full">
              <thead>
                <tr className="bg-secondary">
                  <th style={{ width: 28 }}>#</th>
                  {th('Came Back As', 'What came back', false)}
                  {th('Received', 'Everything counted in on receipts')}
                  {th('Passed', 'Good, passed into stock')}
                  {th('B-grade', 'Kept as second quality')}
                  {th('Rework', 'Sent back to be put right')}
                  {th('Rejected', 'Not good enough, at receipt or inspection')}
                  {th('Damaged At Inspection', 'Came back, found damaged at our inspection')}
                  {th('To Inspect', 'Received, waiting for inspection')}
                  <th className="text-center" style={{ width: 70 }} title="Received = Passed + B-grade + Rework + Rejected + Damaged at inspection + To inspect">
                    Adds Up
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((l) => {
                  const f = l.figures
                  return (
                    <tr key={l.id}>
                      <td className="text-xs text-muted-foreground">{l.lineNo}</td>
                      <td className="min-w-[160px] text-sm">
                        {l.backAs} <span className="text-xs text-muted-foreground">{l.backUnit}</span>
                      </td>
                      <td className="whitespace-nowrap text-right tabular-nums">{n(f.cameBack, true)}</td>
                      <td className="whitespace-nowrap text-right tabular-nums">{n(f.passed)}</td>
                      <td className="whitespace-nowrap text-right tabular-nums">{n(f.bGrade)}</td>
                      <td className="whitespace-nowrap text-right tabular-nums">{n(f.reworkOut)}</td>
                      <td className="whitespace-nowrap text-right tabular-nums">{n(f.rejected)}</td>
                      <td className="whitespace-nowrap text-right tabular-nums">{n(f.damagedAtInspection)}</td>
                      <td className="whitespace-nowrap text-right tabular-nums">{f.toInspect > 0.0005 ? <span className="font-semibold text-amber-600">{qty(f.toInspect)}</span> : dash}</td>
                      <td className="text-center">
                        <AddsUp ok={f.backAddsUp} what="What came back" />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}
