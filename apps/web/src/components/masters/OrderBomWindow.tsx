'use client'

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Loader2 } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { BomFormDialog, type Bom } from './BomFormDialog'

/**
 * What an order line asks of its BOM: open one (an approved BOM to change, or
 * a draft to finish and approve), or make the first one for its style and
 * colour.
 */
export interface OrderBomAsk {
  /** The BOM to open; none to make a new one. */
  bomId?: string | null
  styleId: string
  colour?: string | null
  /** The step to open on: Pricing for a rate (people who may cost), else Materials. */
  step?: 1 | 2 | 3
}

/** Who may do what with a BOM from an order, as in Masters → Bill of Materials. */
export const bomRights = () => ({
  make: can('masters.bom', 'create'),
  change: can('masters.bom', 'edit'),
  approve: can('masters.bom', 'approve'),
})

interface BomRef {
  id: string
  version: string
  color?: string | null
}

/**
 * A line's BOM in a few words, with what can be done about it from the order:
 * the approved one (Edit), a draft waiting (open it to approve), or none yet
 * (Make BOM). Only what the person may do is offered.
 */
export function BomLinks({
  bom,
  draft,
  styleId,
  colour,
  onAsk,
  noBomText = 'no approved BOM',
  actionsOnly = false,
  onView,
}: {
  bom: BomRef | null | undefined
  draft?: BomRef | null
  styleId: string
  colour?: string | null
  onAsk: (ask: OrderBomAsk) => void
  noBomText?: string
  /** Under a rate, where the BOM is already named: the approved one's label left off, its link "Edit BOM". */
  actionsOnly?: boolean
  /** Opens the approved BOM's summary (29 Dec 2026, the owner): its label then a link. */
  onView?: () => void
}) {
  const r = bomRights()
  const link = 'text-primary whitespace-nowrap font-medium hover:underline'
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5">
      {bom ? (
        !actionsOnly &&
        (onView ? (
          <button type="button" className={`${link} underline decoration-dotted underline-offset-2`} onClick={onView} title="See what this BOM uses, and how much this order needs" data-bom-view>
            BOM v{bom.version}
          </button>
        ) : (
          <span className="text-primary whitespace-nowrap" title="The approved BOM this colour is made from">
            BOM v{bom.version}
          </span>
        ))
      ) : (
        <span className="warn-text whitespace-nowrap">{noBomText}</span>
      )}
      {draft && (r.change || r.approve) ? (
        <button type="button" className={`${link} warn-text`} onClick={() => onAsk({ bomId: draft.id, styleId, colour })} title="A BOM still waiting for approval: open it, then Review and approve">
          Draft v{draft.version} — open{r.approve ? ' to approve' : ''}
        </button>
      ) : bom ? (
        r.change && (
          <button type="button" className={link} onClick={() => onAsk({ bomId: bom.id, styleId, colour })} title="Change it: an approved BOM is changed as its next version, in use once approved">
            {actionsOnly ? 'Edit BOM' : 'Edit'}
          </button>
        )
      ) : (
        r.make && (
          <button type="button" className={link} onClick={() => onAsk({ styleId, colour })} title="Make this colour's BOM here, then approve it">
            Make BOM
          </button>
        )
      )}
    </span>
  )
}

/**
 * The BOM over an order form (16 Dec 2026, the owner: make, change and
 * approve a BOM without closing the sales order or MO). The same form as
 * Masters → Bill of Materials: saved, it is in the master; a draft is approved
 * from its "Review and approve now". Closed, the order reads its line again.
 */
export function OrderBomWindow({ ask, onClose, onChanged }: { ask: OrderBomAsk | null; onClose: () => void; onChanged: () => void }) {
  const [record, setRecord] = useState<Bom | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  // Opening one: the BOM as the master has it now, every line.
  useEffect(() => {
    setRecord(null)
    setProblem(null)
    if (!ask?.bomId) return
    let alive = true
    api
      .get<{ data: Bom }>(`/masters/bom/${ask.bomId}`)
      .then((r) => alive && setRecord(r.data))
      .catch((err) => alive && setProblem(err instanceof ApiError ? err.message : 'Could not open the BOM.'))
    return () => {
      alive = false
    }
  }, [ask])

  if (!ask) return null
  if (ask.bomId && !record) {
    return createPortal(
      <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40" onClick={problem ? onClose : undefined}>
        <p className={`bg-card flex items-center gap-2 rounded-lg px-4 py-3 text-sm ${problem ? 'text-destructive' : 'text-muted-foreground'}`}>
          {problem ?? (
            <>
              <Loader2 size={14} className="animate-spin" /> Opening the BOM…
            </>
          )}
        </p>
      </div>,
      document.body,
    )
  }
  return createPortal(
    <BomFormDialog
      open
      stacked
      record={record}
      forStyleId={ask.styleId}
      startStep={ask.step ?? 1}
      onSaved={() => onChanged()}
      onClose={() => {
        onChanged()
        onClose()
      }}
    />,
    document.body,
  )
}
