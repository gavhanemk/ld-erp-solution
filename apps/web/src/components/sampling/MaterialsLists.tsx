'use client'
import type { SampleNeed } from '@ld-erp/shared'
import { SAMPLE_STATE_LABEL } from '@ld-erp/shared'
import { SamplingList } from './SamplingList'
import { IN_HOUSE_LABEL, needStatus, sampleHref, stateBadge } from './samplingFlow'

/**
 * The Materials section's tabs (11 Dec 2026): what samples still need, what
 * each request holds in the sample stores, and the leftovers to close out.
 * Each row opens its sample where the work is done (Sourcing or Materials).
 */

const qty = (v: number, uom?: string | null) =>
  `${v.toLocaleString('en-IN', { maximumFractionDigits: 3 })}${uom ? ` ${uom}` : ''}`
const none = <span className="text-muted-foreground">—</span>

export function MaterialNeedsList() {
  return (
    <SamplingList<SampleNeed>
      title="Material Needs"
      subtitle="Every material a sample being made still has to buy, wait for or issue."
      source={(q) => `/sampling/material-needs?q=${encodeURIComponent(q)}`}
      columns={[
        { key: 'number', label: 'Request No' },
        { key: 'round', label: 'Round', align: 'right' },
        { key: 'buyer', label: 'Buyer' },
        { key: 'component', label: 'Component' },
        { key: 'item', label: 'Item', wide: true },
        { key: 'colour', label: 'Colour' },
        { key: 'required', label: 'Required', align: 'right' },
        { key: 'ordered', label: 'Ordered', align: 'right' },
        { key: 'received', label: 'Received', align: 'right' },
        { key: 'toIssue', label: 'Still to issue', align: 'right' },
        { key: 'status', label: 'Status' },
      ]}
      rowKey={(n) => n.sampleMaterialId}
      openHref={(n) =>
        sampleHref(n.requestNumber, { step: needStatus(n.cover)?.step ?? 'Materials', round: n.revision })
      }
      cell={(key, n) => {
        const uom = n.item.uom?.symbol
        switch (key) {
          case 'number':
            return <span className="teal-ink font-mono text-[12.5px] font-semibold">{n.requestNumber}</span>
          case 'round':
            return n.revision
          case 'buyer':
            return n.customerName ?? <span className="text-muted-foreground">{IN_HOUSE_LABEL}</span>
          case 'component':
            return n.component || none
          case 'item':
            return (
              <span title={`${n.item.code} · ${n.item.name}`}>
                <span className="font-mono text-[12.5px]">{n.item.code}</span> · {n.item.name}
              </span>
            )
          case 'colour':
            return n.colour ?? <span className="text-muted-foreground">All colours</span>
          case 'required':
            return qty(n.requiredQty, uom)
          case 'ordered':
            return n.orderedQty ? qty(n.orderedQty, uom) : none
          case 'received':
            return n.receivedQty ? qty(n.receivedQty, uom) : none
          case 'toIssue':
            return qty(n.cover?.remaining ?? 0, uom)
          case 'status': {
            const s = needStatus(n.cover)
            return s ? <span className={s.badge}>{s.label}</span> : none
          }
          default:
            return null
        }
      }}
      searchHint="Search a request number, title, item, colour or buyer…"
      empty="Material appears here once a sample’s round is released, until it is issued."
      noun={['line', 'lines']}
    />
  )
}

/** One item a request holds in one sample store (GET /sampling/holdings). */
interface Holding {
  requestId: string
  number: string
  title: string
  buyer: string | null
  cancelled: boolean
  state: string
  settled: boolean
  item: { id: string; code: string; name: string; uom: string | null }
  store: { id: string; name: string }
  received: number
  issued: number
  closed: number
  available: number
}

/** Sample Store, or with `leftovers` only what the requests no longer need. */
export function HoldingsList({ leftovers = false }: { leftovers?: boolean }) {
  return (
    <SamplingList<Holding>
      title={leftovers ? 'Leftovers' : 'Sample Store'}
      subtitle={
        leftovers
          ? 'Material requests no longer need — the buyer decided, or they were handed over or cancelled. Close it out: used in the sample, or moved to a general store.'
          : 'What each sample request holds in the sample stores now, item by store.'
      }
      source={(q) => `/sampling/holdings?q=${encodeURIComponent(q)}${leftovers ? '&leftovers=true' : ''}`}
      columns={[
        { key: 'number', label: 'Request No' },
        { key: 'title', label: 'Title', wide: true },
        { key: 'buyer', label: 'Buyer' },
        { key: 'item', label: 'Item' },
        { key: 'store', label: 'Store' },
        { key: 'received', label: 'Received', align: 'right' },
        { key: 'issued', label: 'Issued', align: 'right' },
        { key: 'closed', label: 'Closed out', align: 'right' },
        { key: 'held', label: 'Held now', align: 'right' },
        { key: 'status', label: 'Status' },
      ]}
      rowKey={(h) => `${h.requestId}-${h.item.id}-${h.store.id}`}
      openHref={(h) => sampleHref(h.number, { step: 'Materials' })}
      cell={(key, h) => {
        switch (key) {
          case 'number':
            return <span className="teal-ink font-mono text-[12.5px] font-semibold">{h.number}</span>
          case 'title':
            return <span title={h.title}>{h.title}</span>
          case 'buyer':
            return h.buyer ?? <span className="text-muted-foreground">{IN_HOUSE_LABEL}</span>
          case 'item':
            return (
              <span title={h.item.name}>
                <span className="font-mono text-[12.5px]">{h.item.code}</span> · {h.item.name}
              </span>
            )
          case 'store':
            return h.store.name
          case 'received':
            return qty(h.received, h.item.uom)
          case 'issued':
            return h.issued ? qty(h.issued, h.item.uom) : none
          case 'closed':
            return h.closed ? qty(h.closed, h.item.uom) : none
          case 'held':
            return <span className="font-semibold">{qty(h.available, h.item.uom)}</span>
          case 'status':
            return (
              <span className="inline-flex items-center gap-1.5">
                <span className={stateBadge(h.state, h.cancelled)}>
                  {h.cancelled ? 'Cancelled' : SAMPLE_STATE_LABEL[h.state] ?? h.state}
                </span>
                {h.settled && !leftovers && <span className="badge-warning">Leftover</span>}
              </span>
            )
          default:
            return null
        }
      }}
      searchHint="Search a request number, title, buyer or style code…"
      empty={
        leftovers
          ? 'Nothing left over: material appears here once its request is decided, handed over or cancelled.'
          : 'Nothing held: material appears here once it is received into a sample store for a request.'
      }
      noun={leftovers ? ['leftover', 'leftovers'] : ['item', 'items']}
    />
  )
}
