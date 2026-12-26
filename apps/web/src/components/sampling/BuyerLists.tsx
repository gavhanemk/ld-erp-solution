'use client'
import { Printer } from 'lucide-react'
import { SAMPLE_COLOUR_RESULT_LABEL, SAMPLE_DISPATCH_MODE_LABEL, SAMPLE_STATE_LABEL } from '@ld-erp/shared'
import { formatDate, formatRupees } from '@/lib/utils'
import { SamplingList } from './SamplingList'
import { IN_HOUSE_LABEL, sampleHref, stateBadge } from './samplingFlow'

/**
 * The Buyer & Handover section's tabs (11 Dec 2026): challans that sent
 * samples to the buyer, the buyer's word colour by colour, cost sheets, and
 * handovers to production. Each row opens its sample where it is dealt with.
 */

const none = <span className="text-muted-foreground">—</span>
const buyerOf = (b: string | null) => b ?? <span className="text-muted-foreground">{IN_HOUSE_LABEL}</span>
const requestNo = (n: string) => <span className="teal-ink font-mono text-[12.5px] font-semibold">{n}</span>
const printLink = (href: string, label: string, aria: string) => (
  <a className="btn-ghost h-8 px-2.5 text-xs" href={href} target="_blank" rel="noopener noreferrer" aria-label={aria}>
    <Printer size={14} /> {label}
  </a>
)

/** One sample delivery challan (GET /sampling/dispatches). */
interface DispatchRow {
  id: string
  number: string
  sentOn: string
  recipient: string
  mode: string
  courier: string | null
  awb: string | null
  requestNumber: string
  title: string
  buyer: string | null
  revision: number
  colours: string[]
  pieces: number
  cancelled: boolean
  requestCancelled: boolean
}

export function DispatchList() {
  return (
    <SamplingList<DispatchRow>
      title="Delivery Challans"
      subtitle="Every Sample Delivery Challan that sent samples to a buyer: what went, how and to whom."
      source={(q) => `/sampling/dispatches?q=${encodeURIComponent(q)}`}
      columns={[
        { key: 'number', label: 'Challan No' },
        { key: 'sentOn', label: 'Sent On' },
        { key: 'request', label: 'Request No' },
        { key: 'title', label: 'Title', wide: true },
        { key: 'round', label: 'Round', align: 'right' },
        { key: 'buyer', label: 'Buyer' },
        { key: 'recipient', label: 'Sent To' },
        { key: 'colours', label: 'Colours' },
        { key: 'pieces', label: 'Pieces', align: 'right' },
        { key: 'mode', label: 'By' },
        { key: 'awb', label: 'AWB / LR' },
        { key: 'status', label: 'Status' },
      ]}
      rowKey={(d) => d.id}
      openHref={(d) => sampleHref(d.requestNumber, { step: 'Buyer review', round: d.revision })}
      extra={(d) => printLink(`/print/sample-dispatch/${d.id}`, 'Print', `Print ${d.number}`)}
      cell={(key, d) => {
        switch (key) {
          case 'number':
            return requestNo(d.number)
          case 'sentOn':
            return formatDate(d.sentOn)
          case 'request':
            return <span className="font-mono text-[12.5px]">{d.requestNumber}</span>
          case 'title':
            return <span title={d.title}>{d.title}</span>
          case 'round':
            return d.revision
          case 'buyer':
            return buyerOf(d.buyer)
          case 'recipient':
            return d.recipient
          case 'colours':
            return d.colours.join(', ') || none
          case 'pieces':
            return d.pieces
          case 'mode':
            // The courier by name; otherwise how it went (by hand, by transport).
            return d.courier || (SAMPLE_DISPATCH_MODE_LABEL[d.mode as keyof typeof SAMPLE_DISPATCH_MODE_LABEL] ?? d.mode)
          case 'awb':
            return d.awb || none
          case 'status':
            return (
              <span className="inline-flex items-center gap-1.5">
                <span className={d.cancelled ? 'badge-danger' : 'badge-success'}>{d.cancelled ? 'Cancelled' : 'Sent'}</span>
                {/* A cancelled challan says enough; a sent one on a cancelled request says both. */}
                {d.requestCancelled && !d.cancelled && <span className="badge-danger">Request cancelled</span>}
              </span>
            )
          default:
            return null
        }
      }}
      searchHint="Search a challan number, courier, AWB, request number, title or buyer…"
      empty="Challans appear here once samples are sent to a buyer."
      noun={['challan', 'challans']}
    />
  )
}

/** One colour of one round, sent to the buyer or decided (GET /sampling/decisions). */
interface DecisionRow {
  requestId: string
  number: string
  title: string
  buyer: string | null
  revision: number
  colour: string
  sentPieces: number
  status: string
  decidedAt: string | null
  buyerName: string | null
  conditions: string | null
}

const DECISION_BADGE: Record<string, string> = {
  AWAITING: 'badge-info',
  APPROVED: 'badge-success',
  CHANGES_REQUIRED: 'badge-warning',
  REJECTED: 'badge-danger',
  DROPPED: 'badge-neutral',
}

export function DecisionList() {
  return (
    <SamplingList<DecisionRow>
      title="Buyer Decisions"
      subtitle="Each colour sent to a buyer: still with the buyer, or what they decided and when."
      source={(q) => `/sampling/decisions?q=${encodeURIComponent(q)}`}
      columns={[
        { key: 'number', label: 'Request No' },
        { key: 'title', label: 'Title', wide: true },
        { key: 'buyer', label: 'Buyer' },
        { key: 'round', label: 'Round', align: 'right' },
        { key: 'colour', label: 'Colour' },
        { key: 'sent', label: 'Pieces Sent', align: 'right' },
        { key: 'status', label: 'Decision' },
        { key: 'decidedAt', label: 'Decided On' },
        { key: 'by', label: 'Decided By' },
        { key: 'conditions', label: 'Buyer’s Notes' },
      ]}
      rowKey={(d) => `${d.requestId}-${d.revision}-${d.colour}`}
      openHref={(d) => sampleHref(d.number, { step: 'Buyer review', round: d.revision })}
      cell={(key, d) => {
        switch (key) {
          case 'number':
            return requestNo(d.number)
          case 'title':
            return <span title={d.title}>{d.title}</span>
          case 'buyer':
            return buyerOf(d.buyer)
          case 'round':
            return d.revision
          case 'colour':
            return d.colour
          case 'sent':
            return d.sentPieces || none
          case 'status':
            return (
              <span className={DECISION_BADGE[d.status] ?? 'badge-neutral'}>
                {d.status === 'AWAITING'
                  ? 'With the buyer'
                  : SAMPLE_COLOUR_RESULT_LABEL[d.status as keyof typeof SAMPLE_COLOUR_RESULT_LABEL] ?? d.status}
              </span>
            )
          case 'decidedAt':
            return d.decidedAt ? formatDate(d.decidedAt) : none
          case 'by':
            return d.buyerName || none
          case 'conditions':
            return d.conditions ? (
              <span className="block max-w-[16rem] truncate" title={d.conditions}>
                {d.conditions}
              </span>
            ) : (
              none
            )
          default:
            return null
        }
      }}
      searchHint="Search a request number, title, buyer or style code…"
      empty="Colours appear here once samples are sent to a buyer."
      noun={['colour', 'colours']}
    />
  )
}

/** A request's cost sheet (GET /sampling/cost-sheets). */
interface CostSheetRow {
  requestId: string
  number: string
  title: string
  buyer: string | null
  state: string
  cancelled: boolean
  finalised: {
    at: string
    by: string | null
    material: number
    labour: number
    misc: number
    total: number
    pieces: number
    perPiece: number | null
  } | null
}

export function CostSheetList() {
  const money = (v: number | undefined | null) => (v === undefined || v === null ? none : formatRupees(v))
  return (
    <SamplingList<CostSheetRow>
      title="Cost Sheets"
      subtitle="What each sample cost: finalised sheets at the figures they stand at; the rest still provisional."
      source={(q) => `/sampling/cost-sheets?q=${encodeURIComponent(q)}`}
      columns={[
        { key: 'number', label: 'Request No' },
        { key: 'title', label: 'Title', wide: true },
        { key: 'buyer', label: 'Buyer' },
        { key: 'sheet', label: 'Sheet' },
        { key: 'at', label: 'Finalised On' },
        { key: 'material', label: 'Material', align: 'right' },
        { key: 'labour', label: 'Labour', align: 'right' },
        { key: 'misc', label: 'Charges', align: 'right' },
        { key: 'total', label: 'Total', align: 'right' },
        { key: 'pieces', label: 'Pieces', align: 'right' },
        { key: 'perPiece', label: 'Per Piece', align: 'right' },
        { key: 'status', label: 'Status' },
      ]}
      rowKey={(c) => c.requestId}
      openHref={(c) => sampleHref(c.number, { step: 'Costing' })}
      actionsWidth={250}
      extra={(c) => (
        <>
          {printLink(`/print/sample-cost/${c.requestId}`, 'Sheet', `Print the cost sheet of ${c.number}`)}
          {printLink(`/print/sample-charges/${c.requestId}`, 'Statement', `Print the buyer’s statement of ${c.number}`)}
        </>
      )}
      cell={(key, c) => {
        const f = c.finalised
        switch (key) {
          case 'number':
            return requestNo(c.number)
          case 'title':
            return <span title={c.title}>{c.title}</span>
          case 'buyer':
            return buyerOf(c.buyer)
          case 'sheet':
            return f ? <span className="badge-success">Finalised</span> : <span className="badge-neutral">Provisional</span>
          case 'at':
            return f ? formatDate(f.at) : none
          case 'material':
            return money(f?.material)
          case 'labour':
            return money(f?.labour)
          case 'misc':
            return money(f?.misc)
          case 'total':
            return f ? <span className="font-semibold">{formatRupees(f.total)}</span> : none
          case 'pieces':
            return f ? f.pieces : none
          case 'perPiece':
            return money(f?.perPiece)
          case 'status':
            return (
              <span className={stateBadge(c.state, c.cancelled)}>
                {c.cancelled ? 'Cancelled' : SAMPLE_STATE_LABEL[c.state] ?? c.state}
              </span>
            )
          default:
            return null
        }
      }}
      searchHint="Search a request number, title, buyer or style code…"
      empty="Requests appear here once a round is released. Their figures show once the costs are finalised."
      noun={['sheet', 'sheets']}
    />
  )
}

/** A request ready to hand over, or handed over (GET /sampling/handovers). */
interface HandoverRow {
  requestId: string
  number: string
  title: string
  buyer: string | null
  approved: string[]
  handover: { preparedBy?: string; preparedAt?: string; acceptedBy?: string; acceptedAt?: string } | null
  status: 'TO_PREPARE' | 'PREPARED' | 'ACCEPTED'
}

const HANDOVER_STATUS: Record<HandoverRow['status'], { label: string; badge: string }> = {
  TO_PREPARE: { label: 'To prepare', badge: 'badge-warning' },
  PREPARED: { label: 'Waiting for production', badge: 'badge-info' },
  ACCEPTED: { label: 'Accepted', badge: 'badge-success' },
}

export function HandoverList() {
  return (
    <SamplingList<HandoverRow>
      title="Handover"
      subtitle="Samples the buyer approved: handovers to prepare, waiting for production, and accepted."
      source={(q) => `/sampling/handovers?q=${encodeURIComponent(q)}`}
      columns={[
        { key: 'number', label: 'Request No' },
        { key: 'title', label: 'Title', wide: true },
        { key: 'buyer', label: 'Buyer' },
        { key: 'approved', label: 'Approved Colours' },
        { key: 'prepared', label: 'Prepared' },
        { key: 'accepted', label: 'Accepted by Production' },
        { key: 'status', label: 'Status' },
      ]}
      rowKey={(h) => h.requestId}
      openHref={(h) => sampleHref(h.number, { step: 'Handover' })}
      cell={(key, h) => {
        switch (key) {
          case 'number':
            return requestNo(h.number)
          case 'title':
            return <span title={h.title}>{h.title}</span>
          case 'buyer':
            return buyerOf(h.buyer)
          case 'approved':
            return h.approved.join(', ') || none
          case 'prepared':
            return h.handover?.preparedAt
              ? `${formatDate(h.handover.preparedAt)}${h.handover.preparedBy ? ` · ${h.handover.preparedBy}` : ''}`
              : none
          case 'accepted':
            return h.handover?.acceptedAt
              ? `${formatDate(h.handover.acceptedAt)}${h.handover.acceptedBy ? ` · ${h.handover.acceptedBy}` : ''}`
              : none
          case 'status':
            return <span className={HANDOVER_STATUS[h.status].badge}>{HANDOVER_STATUS[h.status].label}</span>
          default:
            return null
        }
      }}
      searchHint="Search a request number, title, buyer or style code…"
      empty="Requests appear here once the buyer has decided every colour and approved at least one."
      noun={['request', 'requests']}
    />
  )
}
