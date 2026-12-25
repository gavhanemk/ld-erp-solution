'use client'
import { Printer } from 'lucide-react'
import type { FloorStanding } from '@ld-erp/shared'
import { formatDate } from '@/lib/utils'
import { SamplingList } from './SamplingList'
import { IN_HOUSE_LABEL, isLate, sampleHref, stateBadge } from './samplingFlow'

/**
 * The Making & QC section's tabs (11 Dec 2026): rounds on the floor, the
 * challans to outside units, and rounds due for QC. Each row opens its
 * sample on the step and round it is about.
 */

/** A round on the floor (GET /sampling/floor). */
interface FloorRow {
  requestId: string
  number: string
  title: string
  buyer: string | null
  requiredAt: string | null
  revision: number
  state: string
  standing: FloorStanding
}

const none = <span className="text-muted-foreground">—</span>
const buyerOf = (b: string | null) => b ?? <span className="text-muted-foreground">{IN_HOUSE_LABEL}</span>
const requiredOf = (requiredAt: string | null) => {
  if (!requiredAt) return none
  const late = isLate({ requiredAt, cancelledAt: null, rounds: [{}] })
  return (
    <span className={late ? 'warn-text font-medium' : undefined}>
      {formatDate(requiredAt)}
      {late ? ' · Late' : ''}
    </span>
  )
}
/** Where a round stands, in a word, with the colour it reads in. */
function floorBadge(r: FloorRow) {
  const s = r.standing
  if (r.state === 'QC_FAILED') return <span className="badge-danger">QC failed · inspect again</span>
  if (s.complete) return <span className="badge-success">Ready for QC</span>
  if (s.waitingForMaterial) return <span className="badge-warning">Waiting for material</span>
  if (!s.started) return <span className="badge-neutral">Ready to start</span>
  return <span className={stateBadge(r.state)}>Being made</span>
}
/** The step a floor row opens on: the store first, the floor, or QC. */
const floorStep = (r: FloorRow) =>
  r.state === 'QC_FAILED' || r.standing.complete ? 'Quality' : r.standing.waitingForMaterial ? 'Materials' : 'Making'

/** On the Floor, or with `qc` the rounds due for QC. */
export function FloorList({ qc = false }: { qc?: boolean }) {
  return (
    <SamplingList<FloorRow>
      title={qc ? 'QC Due' : 'On the Floor'}
      subtitle={
        qc
          ? 'Rounds whose making is complete and wait for QC, and rounds that failed QC to inspect again.'
          : 'Every released round being made: the step it is on, and where its pieces are.'
      }
      source={(q) => `/sampling/floor?q=${encodeURIComponent(q)}${qc ? '&qc=true' : ''}`}
      columns={[
        { key: 'number', label: 'Request No' },
        { key: 'title', label: 'Title', wide: true },
        { key: 'buyer', label: 'Buyer' },
        { key: 'round', label: 'Round', align: 'right' },
        { key: 'pieces', label: 'Pieces', align: 'right' },
        ...(qc
          ? []
          : [
              { key: 'steps', label: 'Steps done', align: 'right' as const },
              { key: 'current', label: 'Now at' },
              { key: 'where', label: 'Where' },
            ]),
        { key: 'required', label: 'Required By' },
        { key: 'status', label: 'Status' },
      ]}
      rowKey={(r) => r.requestId}
      openHref={(r) => sampleHref(r.number, { step: floorStep(r), round: r.revision })}
      cell={(key, r) => {
        const s = r.standing
        switch (key) {
          case 'number':
            return <span className="teal-ink font-mono text-[12.5px] font-semibold">{r.number}</span>
          case 'title':
            return <span title={r.title}>{r.title}</span>
          case 'buyer':
            return buyerOf(r.buyer)
          case 'round':
            return r.revision
          case 'pieces':
            return s.pieces
          case 'steps':
            return `${s.done} of ${s.steps}`
          case 'current':
            return s.current ?? <span className="text-muted-foreground">Making done</span>
          case 'where':
            return s.units.length ? s.units.join(', ') : 'In house'
          case 'required':
            return requiredOf(r.requiredAt)
          case 'status':
            return floorBadge(r)
          default:
            return null
        }
      }}
      searchHint="Search a request number, title, buyer or style code…"
      empty={
        qc
          ? 'Rounds appear here once every step of their making is complete.'
          : 'Rounds appear here once a sample’s specification is released, until they pass QC.'
      }
      noun={['round', 'rounds']}
    />
  )
}

/** One sample job-work challan (GET /sampling/job-work). */
interface JobWorkRow {
  id: string
  number: string
  sentOn: string
  expectedBack: string | null
  unit: string
  stage: string
  requestNumber: string
  title: string
  buyer: string | null
  revision: number
  requestCancelled: boolean
  sent: number
  back: number
  out: number
  status: 'OPEN' | 'CLOSED' | 'CANCELLED'
}

const JOB_STATUS: Record<JobWorkRow['status'], { label: string; badge: string }> = {
  OPEN: { label: 'Pieces out', badge: 'badge-warning' },
  CLOSED: { label: 'All back', badge: 'badge-success' },
  CANCELLED: { label: 'Cancelled', badge: 'badge-danger' },
}

export function JobWorkList() {
  return (
    <SamplingList<JobWorkRow>
      title="Job Work Challans"
      subtitle="Every challan that sent sample pieces to an outside unit, and what has come back."
      source={(q) => `/sampling/job-work?q=${encodeURIComponent(q)}`}
      columns={[
        { key: 'number', label: 'Challan No' },
        { key: 'sentOn', label: 'Sent On' },
        { key: 'unit', label: 'Unit' },
        { key: 'stage', label: 'Step' },
        { key: 'request', label: 'Request No' },
        { key: 'title', label: 'Title', wide: true },
        { key: 'round', label: 'Round', align: 'right' },
        { key: 'sent', label: 'Sent', align: 'right' },
        { key: 'back', label: 'Back', align: 'right' },
        { key: 'out', label: 'Still out', align: 'right' },
        { key: 'expected', label: 'Expected Back' },
        { key: 'status', label: 'Status' },
      ]}
      rowKey={(j) => j.id}
      openHref={(j) => sampleHref(j.requestNumber, { step: 'Making', round: j.revision })}
      extra={(j) => (
        <a
          className="btn-ghost h-8 px-2.5 text-xs"
          href={`/print/sample-job-work/${j.id}`}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Print ${j.number}`}
        >
          <Printer size={14} /> Print
        </a>
      )}
      cell={(key, j) => {
        switch (key) {
          case 'number':
            return <span className="teal-ink font-mono text-[12.5px] font-semibold">{j.number}</span>
          case 'sentOn':
            return formatDate(j.sentOn)
          case 'unit':
            return j.unit
          case 'stage':
            return j.stage
          case 'request':
            return <span className="font-mono text-[12.5px]">{j.requestNumber}</span>
          case 'title':
            return <span title={j.title}>{j.title}</span>
          case 'round':
            return j.revision
          case 'sent':
            return j.sent
          case 'back':
            return j.back || none
          case 'out':
            return j.out ? <span className="font-semibold">{j.out}</span> : none
          case 'expected':
            return j.expectedBack ? formatDate(j.expectedBack) : none
          case 'status':
            return (
              <span className="inline-flex items-center gap-1.5">
                <span className={JOB_STATUS[j.status].badge}>{JOB_STATUS[j.status].label}</span>
                {j.requestCancelled && j.status !== 'CANCELLED' && <span className="badge-danger">Request cancelled</span>}
              </span>
            )
          default:
            return null
        }
      }}
      searchHint="Search a challan number, unit, request number, title or buyer…"
      empty="Challans appear here once sample pieces are sent to an outside unit."
      noun={['challan', 'challans']}
    />
  )
}
