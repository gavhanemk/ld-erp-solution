'use client'

import { useEffect, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { ArrowRight, CheckCircle2, Circle, ClipboardCheck, Loader2, XCircle } from 'lucide-react'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Panel } from './Frame'

interface ReadinessData {
  styles: number
  routed: number
  unrouted: string[]
  unroutedCount: number
  incomplete: string[]
  incompleteCount: number
  brands: string[]
  /** Colours of styles in production with no approved BOM (the first few), and how many in all. */
  unbomed?: Array<{ style: string; colour: string }>
  unbomedCount?: number
}

type State = 'done' | 'todo' | 'optional' | 'warn'

const list = (codes: string[], count: number) => `${codes.join(', ')}${count > codes.length ? ` and ${count - codes.length} more` : ''}`

/**
 * "Before you start" for semi-finished and finished goods: the styles, their
 * routes, approved BOMs for their colours (semi-finished pieces go on a
 * production order) and our own brands, each with what is there now and
 * where to set it up. Shown above the template and the hand entry, so nobody fills a sheet
 * whose every row would be refused for a master that is not there yet.
 */
export function Readiness({ kind, other }: { kind: 'FG' | 'SFG'; other?: { href: string; label: string } }) {
  const [data, setData] = useState<ReadinessData | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let off = false
    api
      .get<{ data: ReadinessData }>('/inventory/opening-stock/readiness')
      .then((r) => !off && setData(r.data))
      .catch(() => !off && setFailed(true))
    return () => {
      off = true
    }
  }, [])

  if (failed) return null

  const steps: Array<{ state: State; title: string; text: ReactNode; href: string; action: string }> = []
  if (data) {
    steps.push({
      state: data.styles === 0 ? 'todo' : data.incompleteCount > 0 ? 'warn' : 'done',
      title: 'Styles',
      text:
        data.styles === 0
          ? 'No styles yet. Make each style first, with its colours and size run — the sheet and the hand entry pick from them.'
          : data.incompleteCount > 0
            ? `${data.styles} ${data.styles === 1 ? 'style' : 'styles'}. ${list(data.incomplete, data.incompleteCount)} still ${data.incompleteCount === 1 ? 'needs its' : 'need their'} colours or size run.`
            : `${data.styles} ${data.styles === 1 ? 'style' : 'styles'}, with colours and sizes.`,
      href: '/masters/styles',
      action: data.styles === 0 ? 'Create styles' : 'Open Styles',
    })
    if (kind === 'SFG') {
      steps.push({
        state: data.styles > 0 && data.unroutedCount === 0 ? 'done' : data.routed > 0 ? 'warn' : 'todo',
        title: 'Routes',
        text:
          data.styles === 0
            ? 'After the styles: give each style its route — the processes it goes through (Cutting → Stitching → Finishing…). Pieces can only be entered at a process on that route.'
            : data.unroutedCount === 0
              ? `Every style has a route, so the ERP knows which processes its pieces can be at.`
              : `${data.routed} of ${data.styles} styles are ready. ${list(data.unrouted, data.unroutedCount)} ${data.unroutedCount === 1 ? 'has' : 'have'} no route yet: their pieces cannot be entered until one is set.`,
        href: '/masters/routings',
        action: 'Open Routings',
      })
      // The pieces go on a production order, and an order is made only from an approved BOM (owner, 12 Dec 2026).
      const unbomed = data.unbomedCount ?? 0
      const named = (data.unbomed ?? []).map((u) => `${u.style} in ${u.colour}`)
      steps.push({
        state: data.styles === 0 ? 'todo' : unbomed === 0 ? 'done' : 'warn',
        title: 'Approved BOMs',
        text:
          data.styles === 0
            ? 'After the routes: approve a BOM for each colour. The pieces go on a production order, and an order is made only from an approved BOM.'
            : unbomed === 0
              ? 'Every colour of every style has an approved BOM, so its pieces can go on a production order.'
              : `${unbomed} ${unbomed === 1 ? 'colour has' : 'colours have'} no approved BOM yet: ${list(named, unbomed)}. Rows for ${unbomed === 1 ? 'it' : 'them'} are refused until one is approved.`,
        href: '/masters/bom',
        action: 'Open Bill of Materials',
      })
    }
    steps.push({
      state: data.brands.length ? 'done' : 'optional',
      title: 'Own brands (optional)',
      text: data.brands.length
        ? `${data.brands.join(', ')}. Fill Own Brand only when stock already belongs to one of them; leave it empty for ordinary stock.`
        : 'None yet, and not needed: leave Own Brand empty for ordinary stock. It lists only our own brands from In House Brands, never customer brands.',
      href: '/masters/in-house-brands',
      action: 'Open In House Brands',
    })
  }
  const ready = steps.length > 0 && steps.every((s) => s.state !== 'todo')
  const partly = ready && steps.some((s) => s.state === 'warn')

  return (
    <Panel
      icon={ClipboardCheck}
      title="Before you start"
      description={
        !data
          ? 'Checking your masters…'
          : partly
            ? 'You can start. Some styles still need a step below; rows for them are refused until it is done.'
            : ready
              ? 'Everything this stock needs is in place.'
              : 'Do the steps marked below first. Rows for a style without them are refused.'
      }
      label="Before you start"
      actions={
        data && (
          <span className={cn('rounded-full px-2.5 py-0.5 text-[11px] font-semibold', ready && !partly ? 'badge-success' : 'badge-warning')}>
            {partly ? 'Partly ready' : ready ? 'Ready' : 'Not ready yet'}
          </span>
        )
      }
      bodyClassName="p-0"
    >
      {!data ? (
        <p className="text-muted-foreground flex items-center gap-2 px-5 py-4 text-sm">
          <Loader2 size={15} className="animate-spin" /> Checking…
        </p>
      ) : (
        <ol className="divide-border divide-y">
          {steps.map((s, i) => (
            <li key={s.title} className="flex flex-wrap items-start gap-3 px-5 py-3.5">
              <StepIcon state={s.state} n={i + 1} />
              <div className="min-w-0 flex-1 basis-64">
                <p className="text-foreground text-sm font-semibold">{s.title}</p>
                <p className={cn('mt-0.5 text-xs', s.state === 'todo' || s.state === 'warn' ? 'warn-text' : 'text-muted-foreground')}>{s.text}</p>
              </div>
              <Link href={s.href} target="_blank" className={cn('h-8 shrink-0 text-xs', s.state === 'todo' ? 'btn-primary' : 'btn-secondary')}>
                {s.action} <ArrowRight size={13} />
              </Link>
            </li>
          ))}
        </ol>
      )}
      {kind === 'SFG' && (
        <div className="border-border text-muted-foreground space-y-1 border-t px-5 py-3 text-xs" aria-label="Order reference">
          <p className="text-foreground font-semibold">The pieces go onto the Production Floor, on a production order</p>
          <p>Order reference empty, or an old order number the ERP does not know: the opening makes a production order for these pieces.</p>
          <p>Order reference a sales order or production order number in the ERP: the pieces join that order.</p>
        </div>
      )}
      {other && (
        <div className="border-border text-muted-foreground border-t px-5 py-3 text-xs">
          <Link href={other.href} className="text-primary font-semibold hover:underline">
            {other.label}
          </Link>
        </div>
      )}
    </Panel>
  )
}

function StepIcon({ state, n }: { state: State; n: number }) {
  if (state === 'done') return <CheckCircle2 size={20} className="mt-0.5 shrink-0 text-emerald-500" aria-label={`Step ${n}: done`} />
  if (state === 'todo') return <XCircle size={20} className="warn-text mt-0.5 shrink-0" aria-label={`Step ${n}: to do`} />
  if (state === 'warn') return <CheckCircle2 size={20} className="warn-text mt-0.5 shrink-0" aria-label={`Step ${n}: check`} />
  return <Circle size={20} className="text-muted-foreground mt-0.5 shrink-0" aria-label={`Step ${n}: optional`} />
}
