'use client'

import { useState, type ReactNode } from 'react'
import { ArrowDownToLine, Building2, ChevronDown, ChevronRight, ChevronUp, ClipboardCheck, Factory, PackageCheck, Truck } from 'lucide-react'
import type { MakeMode } from '@ld-erp/shared'
import { formatRupees } from '@/lib/utils'

/**
 * An order's route as How it's made plans it (job work design Part 2, 31 Dec 2026, the owner: "display both in-house
 * and outsourced processes, quantities and costs"): each stage, where it is done, who does it, ₹ per piece, the
 * pieces and the cost. Shared by the MO form (where the choices are made) and the order's Job Work tab (where they
 * are read), so both show the same thing.
 *
 * A complete outsource reads the way garment factories run full-package job work: one block at the job worker —
 * cutting to finishing, with their own in-process checks — costed whole at one ₹ per piece; then our Incoming QC on
 * receipt (nothing counts as stock before it); then our own Final QC stage; then Packing, which books the garments
 * into finished goods.
 */

export interface RouteRow {
  key: string
  sequence: number
  name: string
  kind: string
  isQc: boolean
  execution: 'IN_HOUSE' | 'OUTSOURCED'
  /** COMPLETE: inside the complete outsource · FINAL_QC: our Final QC. */
  role: 'COMPLETE' | 'FINAL_QC' | null
  jobWorkerName: string | null
  /** ₹ per piece: on our floor the routing's contractor rate, outside the job work rate. */
  rate: number | null
}

export interface RouteTotals {
  ours: number
  outside: number
  oursRate: number
  outsideRate: number
  /** A stage outside has no rate yet: the job work total is not complete. */
  outsideUnpriced: number
}

export function routeTotals(rows: RouteRow[], mode: MakeMode | null, completeRate: number | null): RouteTotals {
  const outsideRows = rows.filter((r) => r.execution === 'OUTSOURCED')
  const complete = mode === 'COMPLETE_OUTSOURCE' && outsideRows.some((r) => r.role === 'COMPLETE')
  const loose = outsideRows.filter((r) => !(complete && r.role === 'COMPLETE'))
  const ourRows = rows.filter((r) => r.execution === 'IN_HOUSE')
  return {
    ours: ourRows.length,
    outside: outsideRows.length,
    oursRate: ourRows.reduce((t, r) => t + (r.rate ?? 0), 0),
    outsideRate: (complete ? (completeRate ?? 0) : 0) + loose.reduce((t, r) => t + (r.rate ?? 0), 0),
    outsideUnpriced: (complete && completeRate == null ? 1 : 0) + loose.filter((r) => r.rate == null).length,
  }
}

const pcs = (n: number) => n.toLocaleString('en-IN')
const money = (n: number) => formatRupees(Math.round(n * 100) / 100)

/**
 * The figures over the route: pieces, stages each side, and what each side costs. `note` says, in the form's own
 * words, what a missing rate is (the complete outsource's ₹ per piece not filled in yet).
 */
export function RouteSummary({ totals, pieces, seesCosts, labour, note }: { totals: RouteTotals; pieces: number; seesCosts: boolean; labour?: number | null; note?: string | null }) {
  const tiles: Array<{ label: string; value: string; sub?: string; tone?: string }> = [
    { label: 'Pieces', value: pieces ? pcs(pieces) : '—', sub: pieces ? 'on this order' : 'add pieces in What to make' },
    { label: 'On our floor', value: `${totals.ours} stage${totals.ours === 1 ? '' : 's'}`, tone: 'text-foreground' },
    { label: 'At job workers', value: `${totals.outside} stage${totals.outside === 1 ? '' : 's'}`, tone: totals.outside ? 'text-primary' : 'text-foreground' },
  ]
  if (seesCosts) {
    tiles.push({
      label: 'Job work',
      value: totals.outside ? `${money(totals.outsideRate)}/pc` : '—',
      sub: totals.outside ? (pieces ? `${money(totals.outsideRate * pieces)} for ${pcs(pieces)} pcs` : undefined) : 'nothing outside',
      tone: totals.outsideUnpriced ? 'text-amber-600 dark:text-amber-400' : undefined,
    })
    tiles.push({
      label: 'Our floor',
      value: totals.oursRate ? `${money(totals.oursRate)}/pc` : labour ? `${money(labour)}/pc` : '—',
      sub: totals.oursRate ? (pieces ? `${money(totals.oursRate * pieces)} at the routing's rates` : "at the routing's rates") : labour ? "the BOM's labour" : 'no rates on the routing',
    })
  }
  return (
    <div className={`grid grid-cols-2 gap-2 ${seesCosts ? 'sm:grid-cols-5' : 'sm:grid-cols-3'}`} data-route-summary>
      {tiles.map((t) => (
        <div key={t.label} className="border-border bg-secondary/40 rounded-lg border px-3 py-2">
          <div className="text-muted-foreground text-[11px] font-semibold uppercase tracking-wide">{t.label}</div>
          <div className={`text-base font-semibold tabular-nums ${t.tone ?? 'text-foreground'}`}>{t.value}</div>
          {t.sub && <div className="text-muted-foreground truncate text-[11px]">{t.sub}</div>}
        </div>
      ))}
      {seesCosts && totals.outsideUnpriced > 0 && (
        <p className="warn-text col-span-full text-xs">
          {note ?? `${totals.outsideUnpriced === 1 ? 'One outside process has' : `${totals.outsideUnpriced} outside processes have`} no rate yet: the job work total leaves it out.`}
        </p>
      )}
    </div>
  )
}

const Where = ({ out, label }: { out: boolean; label?: string }) => (
  <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ${out ? 'bg-primary/10 text-primary' : 'bg-secondary text-muted-foreground'}`}>
    {out ? <Truck size={11} /> : <Factory size={11} />}
    {label ?? (out ? 'Job worker' : 'Our floor')}
  </span>
)

/**
 * The route, stage by stage. `cells` lets the form put its controls in place of the plain figures: where a stage is
 * done, its job worker and its rate. A complete outsource takes `completeHead`, the job worker and rate of the
 * whole block.
 */
export function RouteTable({
  rows,
  pieces,
  mode,
  seesCosts,
  completeWorkerName,
  completeRate,
  completeHead,
  cells,
}: {
  rows: RouteRow[]
  pieces: number
  mode: MakeMode | null
  seesCosts: boolean
  completeWorkerName: string | null
  completeRate: number | null
  /** The form's job worker and rate boxes for the complete outsource, in its block's head. */
  completeHead?: ReactNode
  cells?: {
    doneAt?: (r: RouteRow) => ReactNode
    worker?: (r: RouteRow) => ReactNode
    rate?: (r: RouteRow) => ReactNode
  }
}) {
  const complete = mode === 'COMPLETE_OUTSOURCE'
  const block = complete ? rows.filter((r) => r.role === 'COMPLETE') : []
  /*
   * The job worker's stages, folded under their block (31 Dec 2026, the owner: a clearer form): they are all done at
   * the one job worker, at the block's one rate, so seven rows saying "in the block" told nothing the block's head
   * does not. Its head names them in order; "Show the stages" opens them.
   */
  const [blockOpen, setBlockOpen] = useState(false)
  const lastOfBlock = block.length ? block[block.length - 1].key : null
  const cost = (rate: number | null) => (rate == null || !pieces ? '—' : money(rate * pieces))
  const cols = seesCosts ? 7 : 5
  const head = ['#', 'Process', 'Done at', 'Job worker', ...(seesCosts ? ['₹ / pc'] : []), 'Pieces', ...(seesCosts ? ['Cost'] : [])]

  const stageRow = (r: RouteRow) => {
    const out = r.execution === 'OUTSOURCED'
    const inBlock = complete && r.role === 'COMPLETE'
    return (
      <tr key={r.key} hidden={inBlock && !blockOpen} className={`border-border border-t ${inBlock ? 'bg-primary/[0.03]' : ''}`} data-stage={r.name} data-where={out ? 'outside' : 'ours'}>
        <td className="text-muted-foreground px-3 py-2 text-xs tabular-nums">{r.sequence}</td>
        <td className={`px-3 py-2 ${inBlock ? 'pl-6' : ''}`}>
          <div className="text-foreground font-medium">{r.name}</div>
          <div className="text-muted-foreground text-[11px]">
            {inBlock
              ? r.isQc
                ? "The job worker's own check"
                : 'At the job worker'
              : r.role === 'FINAL_QC'
                ? 'Our Final QC: every piece checked before packing'
                : r.kind === 'PACKING'
                  ? 'Ours · books the garments into finished goods'
                  : out
                    ? 'Comes back through Incoming QC'
                    : r.isQc
                      ? 'Our check'
                      : ''}
          </div>
        </td>
        <td className="px-3 py-2">{inBlock ? <Where out label="In the block" /> : cells?.doneAt ? cells.doneAt(r) : <Where out={out} />}</td>
        <td className="px-3 py-2 text-sm">{inBlock ? null : out ? (cells?.worker ? cells.worker(r) : (r.jobWorkerName ?? <span className="warn-text text-xs">Not chosen yet</span>)) : <span className="text-muted-foreground">—</span>}</td>
        {seesCosts && <td className="px-3 py-2 text-right tabular-nums">{inBlock ? null : out && cells?.rate ? cells.rate(r) : r.rate != null ? money(r.rate) : '—'}</td>}
        <td className="text-muted-foreground px-3 py-2 text-right tabular-nums">{inBlock ? null : pieces ? pcs(pieces) : '—'}</td>
        {seesCosts && <td className="px-3 py-2 text-right font-medium tabular-nums">{inBlock ? '' : cost(r.rate)}</td>}
      </tr>
    )
  }

  const body: ReactNode[] = []
  for (const r of rows) {
    if (complete && r.key === block[0]?.key) {
      body.push(
        <tr key="complete-head" className="border-border bg-primary/[0.06] border-t" data-complete-block>
          <td className="text-primary px-3 py-2.5">
            <Building2 size={14} />
          </td>
          <td className="px-3 py-2.5" colSpan={2}>
            <div className="text-foreground font-semibold">Production at the job worker</div>
            <div className="text-muted-foreground text-[11px]">
              {block.length} stage{block.length === 1 ? '' : 's'}, with their own in-process checks: {block.map((b) => b.name).join(' → ')}
            </div>
            <button
              type="button"
              className="text-primary mt-0.5 inline-flex items-center gap-1 text-[11px] font-medium hover:underline"
              aria-expanded={blockOpen}
              onClick={() => setBlockOpen((v) => !v)}
            >
              {blockOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              {blockOpen ? 'Hide the stages' : `Show the ${block.length} stage${block.length === 1 ? '' : 's'}`}
            </button>
          </td>
          <td className="px-3 py-2.5" colSpan={completeHead ? (seesCosts ? 2 : 1) : 1}>
            {completeHead ?? (completeWorkerName ?? <span className="warn-text text-xs">Not chosen yet</span>)}
          </td>
          {!completeHead && seesCosts && <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{completeRate != null ? money(completeRate) : '—'}</td>}
          <td className="px-3 py-2.5 text-right tabular-nums">{pieces ? pcs(pieces) : '—'}</td>
          {seesCosts && <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{cost(completeRate)}</td>}
        </tr>,
      )
    }
    body.push(stageRow(r))
    if (complete && r.key === lastOfBlock) {
      body.push(
        <tr key="incoming-qc" className="border-border border-t" data-incoming-qc>
          <td className="text-muted-foreground px-3 py-2">
            <ArrowDownToLine size={13} />
          </td>
          <td className="px-3 py-2">
            <div className="text-foreground font-medium">Incoming QC</div>
            <div className="text-muted-foreground text-[11px]">On receipt, against the challan: only passed pieces go on</div>
          </td>
          <td className="px-3 py-2">
            <Where out={false} label="Our store" />
          </td>
          <td className="text-muted-foreground px-3 py-2">—</td>
          {seesCosts && <td className="px-3 py-2" />}
          <td className="px-3 py-2" />
          {seesCosts && <td className="px-3 py-2" />}
        </tr>,
      )
    }
  }

  return (
    <div className="border-border overflow-x-auto rounded-lg border">
      <table className="w-full min-w-[760px] border-collapse text-sm" data-route-table>
        <thead>
          <tr className="bg-secondary">
            {head.map((h, i) => (
              <th key={h} className={`text-muted-foreground px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide ${i >= head.length - (seesCosts ? 3 : 1) ? 'text-right' : ''} ${i === 0 ? 'w-10' : ''}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body}
          {!rows.length && (
            <tr>
              <td colSpan={cols} className="text-muted-foreground px-3 py-6 text-center text-sm">
                No stages to show yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}

/** The four steps of a complete outsource, said plainly in one line: what the job worker does, and what stays ours. */
export function CompleteOutsourceSteps({ workerName }: { workerName: string | null }) {
  const steps = [
    { icon: Building2, title: 'At the job worker', text: `${workerName ?? 'The job worker'} cuts, stitches and finishes, with their own checks` },
    { icon: ArrowDownToLine, title: 'Incoming QC', text: 'We check what comes back against the challan' },
    { icon: ClipboardCheck, title: 'Our Final QC', text: 'Every piece, on our floor, before packing' },
    { icon: PackageCheck, title: 'Packing', text: 'Ours: the garments go into finished goods' },
  ]
  return (
    <ol className="grid items-stretch gap-1.5 sm:grid-cols-[1fr_auto_1fr_auto_1fr_auto_1fr]" data-complete-steps>
      {steps.map((s, i) => [
        <li key={s.title} className="border-border bg-card flex min-w-0 items-start gap-2 rounded-lg border px-2.5 py-1.5">
          <span className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${i === 0 ? 'bg-primary text-primary-foreground' : 'bg-secondary text-foreground'}`}>{i + 1}</span>
          <span className="min-w-0">
            <span className="text-foreground flex items-center gap-1 text-[13px] font-semibold">
              <s.icon size={12} className="text-muted-foreground shrink-0" />
              {s.title}
            </span>
            <span className="text-muted-foreground block text-[11px] leading-snug">{s.text}</span>
          </span>
        </li>,
        i < steps.length - 1 ? (
          <li key={`${s.title}-then`} aria-hidden className="text-muted-foreground hidden items-center sm:flex">
            <ChevronRight size={14} />
          </li>
        ) : null,
      ])}
    </ol>
  )
}
