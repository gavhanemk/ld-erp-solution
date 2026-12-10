'use client'

import { useEffect, useState } from 'react'
import { CheckCircle2, Layers } from 'lucide-react'
import { api, apiErrorMessage } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { PackageRows, shadeLotSummary, type SizeRow } from '@/components/packages/PackageRows'

interface RollsOfReceipt {
  grnNumber: string
  status: string
  lines: Array<{
    lineId: string
    item: { code: string; name: string; uom: string }
    store: string
    lot: string | null
    rolls: Array<{ id: string; rollNo: number; rollKey: string; qty: number; designNo: string | null; shadeLot: string | null; note: string | null }>
  }>
}

type Row = SizeRow & { id: string }

/**
 * Roll details (owner, 10 Dec 2026): a receipt's rolls, lot by lot, with
 * their design no., the supplier's shade lot and a note — filled in or
 * changed at any time, after QC and after issue, as the fabric is opened and
 * measured. Quantities are not changed here: that is a correction of the
 * receipt. Each change is recorded, and the rolls' stickers take it as their
 * note.
 */
export function RollDetailsDialog({ grnId, onClose, onSaved }: { grnId: string; onClose: () => void; onSaved?: (message: string) => void }) {
  const [data, setData] = useState<RollsOfReceipt | null>(null)
  const [rows, setRows] = useState<Record<string, Row[]>>({})
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    api
      .get<{ data: RollsOfReceipt }>(`/purchase/grn/${grnId}/rolls`)
      .then((res) => {
        if (!live) return
        setData(res.data)
        setRows(
          Object.fromEntries(
            res.data.lines.map((l) => [
              l.lineId,
              l.rolls.map((r) => ({ id: r.id, rollNo: r.rollNo, qty: String(r.qty), designNo: r.designNo ?? '', shadeLot: r.shadeLot ?? '', note: r.note ?? '' })),
            ]),
          ),
        )
      })
      .catch((err) => live && setError(apiErrorMessage(err, 'The rolls of this receipt could not be loaded.')))
    return () => {
      live = false
    }
  }, [grnId])

  const cancelled = data?.status === 'CANCELLED'

  const save = async () => {
    if (!data || cancelled) return
    setSaving(true)
    setError(null)
    try {
      const res = await api.patch<{ message: string }>(`/purchase/grn/${grnId}/rolls`, {
        rolls: Object.values(rows)
          .flat()
          .map((r) => ({ id: r.id, designNo: r.designNo?.trim() || null, shadeLot: r.shadeLot?.trim() || null, note: r.note.trim() || null })),
      })
      setMessage(res.message)
      onSaved?.(res.message)
    } catch (err) {
      setError(apiErrorMessage(err, 'The roll details could not be saved.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormFrame
      icon={Layers}
      title="Roll details"
      subtitle={data ? `${data.grnNumber} · design no., shade lot and note of each roll — change them at any time` : 'Loading…'}
      onClose={onClose}
      width="max-w-5xl"
      primaryInHeader={false}
      error={error}
      primary={
        <button type="button" className="btn-primary" onClick={save} disabled={saving || !data || cancelled} aria-keyshortcuts="Control+S Meta+S">
          <CheckCircle2 size={15} /> {saving ? 'Saving…' : 'Save roll details'}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose}>
          Close
        </button>
      }
      footerNote={
        message ? (
          <span className="text-primary">{message}</span>
        ) : cancelled ? (
          <span className="warn-text">This receipt is cancelled: its rolls are no longer in stock.</span>
        ) : (
          'Quantities change only by correcting the receipt.'
        )
      }
    >
      {!data ? (
        <p className="text-muted-foreground text-sm">Loading…</p>
      ) : !data.lines.length ? (
        <p className="text-muted-foreground text-sm">This receipt has no rolls: its packages were not listed when it was received.</p>
      ) : (
        <div className="space-y-5">
          {data.lines.map((l, i) => {
            const list = rows[l.lineId] ?? []
            const shades = shadeLotSummary(list)
            return (
              <section key={l.lineId} className="space-y-2" aria-label={`Rolls of ${l.item.name}`}>
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                  <h3 className="text-foreground text-sm font-semibold">{l.item.name}</h3>
                  <span className="text-muted-foreground font-mono text-xs">{l.item.code}</span>
                  <span className="text-muted-foreground text-xs">{l.store}</span>
                  {l.lot && (
                    <span className="text-foreground ml-auto font-mono text-xs">
                      Lot {l.lot} · {list.length} {list.length === 1 ? 'roll' : 'rolls'}
                    </span>
                  )}
                </div>
                <PackageRows
                  rows={list}
                  onChange={(next) => setRows((prev) => ({ ...prev, [l.lineId]: next as Row[] }))}
                  unit={l.item.uom}
                  idPrefix={`rd-${i}`}
                  rollColumns
                  fixed
                />
                {shades && <p className="text-muted-foreground text-xs">{shades}</p>}
              </section>
            )
          })}
        </div>
      )}
    </FormFrame>
  )
}
