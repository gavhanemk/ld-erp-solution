'use client'

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { formatDate } from '@/lib/utils'
import type { GrnDraftRow } from '@/components/purchase/receiving/grnDrafts'

/*
 * The Drafts tab on Goods Receipt (owner, 14 Dec 2026): every receipt saved
 * part-way with "Save draft", the most recently saved first. Open reopens the
 * window it came from, filled in; Delete asks in the row itself first. A draft
 * changes nothing until it is booked.
 */

const savedAt = (iso: string) =>
  `${formatDate(iso)} · ${new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`
const windowOf = (d: GrnDraftRow) => (d.kind === 'BOOK' ? 'Book GRN' : 'Receive goods')
const savedBy = (d: GrnDraftRow) => d.updatedBy?.name ?? d.createdBy?.name ?? '—'

export function GrnDraftsList({
  drafts,
  onOpen,
  onDelete,
}: {
  drafts: GrnDraftRow[]
  onOpen: (draft: GrnDraftRow) => void
  onDelete: (draft: GrnDraftRow) => Promise<void>
}) {
  // The draft whose Delete was pressed (asking), and the one being deleted.
  const [asking, setAsking] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)

  if (!drafts.length) {
    return (
      <p className="text-muted-foreground px-4 py-10 text-center text-sm">
        No drafts. Press &ldquo;Save draft&rdquo; in Receive goods or Book GRN to finish a receipt later.
      </p>
    )
  }

  const actions = (d: GrnDraftRow) =>
    asking === d.id ? (
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="text-foreground text-xs font-medium">Delete this draft?</span>
        <button
          type="button"
          className="btn-secondary text-destructive h-8 px-3 text-xs"
          disabled={deleting === d.id}
          onClick={async () => {
            setDeleting(d.id)
            try {
              await onDelete(d)
            } finally {
              setDeleting(null)
              setAsking(null)
            }
          }}
        >
          {deleting === d.id && <Loader2 size={13} className="animate-spin" />} Delete
        </button>
        <button type="button" className="btn-ghost h-8 px-3 text-xs" onClick={() => setAsking(null)} disabled={deleting === d.id}>
          Keep
        </button>
      </div>
    ) : (
      <div className="flex items-center justify-end gap-2">
        <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => onOpen(d)}>
          Open
        </button>
        <button type="button" className="btn-ghost text-destructive h-8 px-3 text-xs" onClick={() => setAsking(d.id)}>
          Delete
        </button>
      </div>
    )

  return (
    <>
      {/* A card each on a phone. */}
      <div className="divide-border divide-y sm:hidden">
        {drafts.map((d) => (
          <div key={d.id} data-draft-row className="space-y-1.5 p-3 text-xs">
            <div className="flex items-start justify-between gap-2">
              <span className="text-foreground text-sm font-medium">{d.supplier.name}</span>
              <span className="badge-info shrink-0">{windowOf(d)}</span>
            </div>
            <div className="text-foreground font-mono">{d.orders.map((o) => o.poNumber).join(', ') || '—'}</div>
            <div className="text-muted-foreground">
              Challan <span className="text-foreground font-mono">{d.challanNo || '—'}</span> · saved {savedAt(d.updatedAt)} by {savedBy(d)}
            </div>
            {actions(d)}
          </div>
        ))}
      </div>

      <div className="hidden overflow-x-auto sm:block">
        <table className="data-table w-full">
          <thead>
            <tr className="bg-secondary">
              <th>Saved at</th>
              <th>Window</th>
              <th>Supplier Name</th>
              <th>PO No.</th>
              <th>Challan No.</th>
              <th>Saved by</th>
              <th style={{ textAlign: 'right' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {drafts.map((d) => (
              <tr key={d.id} data-draft-row>
                <td className="whitespace-nowrap text-xs">{savedAt(d.updatedAt)}</td>
                <td className="whitespace-nowrap text-xs">{windowOf(d)}</td>
                <td className="text-foreground font-medium">{d.supplier.name}</td>
                <td className="whitespace-nowrap font-mono text-xs">
                  {d.orders.length ? d.orders.map((o) => <span key={o.id} className="block">{o.poNumber}</span>) : <span className="text-muted-foreground">—</span>}
                </td>
                <td className="whitespace-nowrap font-mono text-xs">{d.challanNo || <span className="text-muted-foreground font-sans">—</span>}</td>
                <td className="whitespace-nowrap text-xs">{savedBy(d)}</td>
                <td className="whitespace-nowrap">{actions(d)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
