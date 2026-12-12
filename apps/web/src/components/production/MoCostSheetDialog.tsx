'use client'

import { useEffect, useState } from 'react'
import { AlertTriangle, Calculator, Loader2 } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'

/**
 * An MO's cost sheet (docs/15 §8.1 decision 1): the BOM against what it
 * actually cost, by heading — fabric, trims, each process done outside,
 * in-house work — with the difference in rupees and per cent. Actual is the
 * material issued at its stock value and the Production Floor's job work
 * charges; finished goods stay at the BOM cost.
 */

interface CostRow {
  key: string
  heading: string
  kind: 'FABRIC' | 'TRIMS' | 'JOB_WORK' | 'IN_HOUSE'
  bom: number
  actual: number | null
  difference: number | null
  differencePct: number | null
  waitingForRate?: number
}
interface CostSheet {
  mo: { id: string; moNumber: string; isJobWork: boolean }
  pieces: number
  rows: CostRow[]
  totals: { bom: number; bomMeasured: number; actual: number; difference: number; differencePct: number | null; bomPerPiece: number | null; actualPerPiece: number | null }
  flags: string[]
}

const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
/** Over the BOM reads as a warning; under it, plainly. */
const diffText = (d: number | null, pct: number | null) =>
  d == null ? <span className="text-muted-foreground">—</span> : <span className={d > 0 ? 'warn-text' : ''}>{`${d > 0 ? '+' : ''}${rupees(d)}${pct != null ? ` (${pct > 0 ? '+' : ''}${pct}%)` : ''}`}</span>

export function MoCostSheetDialog({ moId, moNumber, onClose }: { moId: string; moNumber: string; onClose: () => void }) {
  const [sheet, setSheet] = useState<CostSheet | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    api
      .get<{ data: CostSheet }>(`/production/orders/${moId}/cost-sheet`, { fresh: true })
      .then((r) => alive && setSheet(r.data))
      .catch((e) => alive && setError(e instanceof ApiError ? e.message : 'Could not load the cost sheet.'))
    return () => {
      alive = false
    }
  }, [moId])

  return (
    <FormFrame
      icon={Calculator}
      title={`Cost sheet — ${moNumber}`}
      subtitle={sheet ? `${sheet.pieces.toLocaleString('en-IN')} pieces planned · BOM against actual, by heading` : 'BOM against actual, by heading'}
      width="max-w-4xl"
      primary={
        <button type="button" className="btn-primary" onClick={onClose}>
          Close
        </button>
      }
      primaryInHeader={false}
      error={error}
      onClose={onClose}
    >
      {!sheet && !error && (
        <p className="text-muted-foreground flex items-center gap-2 text-sm">
          <Loader2 size={14} className="animate-spin" /> Working it out…
        </p>
      )}
      {sheet && (
        <>
          <Section icon={Calculator} title="By heading">
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Heading</th>
                    <th style={{ textAlign: 'right' }}>BOM</th>
                    <th style={{ textAlign: 'right' }}>Actual</th>
                    <th style={{ textAlign: 'right' }}>Difference</th>
                  </tr>
                </thead>
                <tbody>
                  {sheet.rows.map((r) => (
                    <tr key={r.key}>
                      <td className="text-sm">
                        {r.heading}
                        {r.waitingForRate ? <span className="badge-warning ml-1.5 text-[10px]">{r.waitingForRate} waiting for a rate</span> : null}
                      </td>
                      <td className="text-right text-sm tabular-nums">{rupees(r.bom)}</td>
                      <td className="text-right text-sm tabular-nums">{r.actual == null ? <span className="text-muted-foreground text-xs">Not recorded in the ERP</span> : rupees(r.actual)}</td>
                      <td className="text-right text-sm tabular-nums">{diffText(r.difference, r.differencePct)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td className="text-sm font-semibold">Material and job work</td>
                    <td className="text-right text-sm font-semibold tabular-nums">{rupees(sheet.totals.bomMeasured)}</td>
                    <td className="text-right text-sm font-semibold tabular-nums">{rupees(sheet.totals.actual)}</td>
                    <td className="text-right text-sm font-semibold tabular-nums">{diffText(sheet.totals.difference, sheet.totals.differencePct)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
            <p className="text-muted-foreground mt-2 text-xs">
              BOM in all, with in-house work and overheads: {rupees(sheet.totals.bom)}
              {sheet.totals.bomPerPiece != null ? ` — ${rupees(sheet.totals.bomPerPiece)} a piece` : ''}. Actual material and job work
              {sheet.totals.actualPerPiece != null ? `: ${rupees(sheet.totals.actualPerPiece)} a piece` : ''}. Actual is the material issued at its stock value and the Production
              Floor&apos;s job work charges; a store job work charge is already in the value of what was issued, so it is not added again. Finished goods stay at the BOM cost.
              {sheet.mo.isJobWork ? ' This is a job-work MO: the customer’s own material is on neither side.' : ''}
            </p>
          </Section>
          {sheet.flags.length > 0 && (
            <Section icon={AlertTriangle} title="To look at">
              <ul className="list-disc space-y-1 pl-5 text-sm">
                {sheet.flags.map((f) => (
                  <li key={f} className="warn-text">
                    {f}
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </>
      )}
    </FormFrame>
  )
}
