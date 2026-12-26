'use client'

import { useRef, useState } from 'react'
import { ClipboardList, Link2, Loader2, Save, X } from 'lucide-react'
import { api, ApiError, currentUser } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import type { BuyerLabelData } from './buyerLabels'

/** The longest scan saved: longer is refused with a message, never cut off. */
const MAX_SCAN = 200

/**
 * A customer's ready-printed stickers linked to our product (23 Dec 2026, §7.5): one sticker of each colour and size
 * scanned once, so every sticker like it scans in the ERP from then on. A scanner's Enter moves to the next row.
 */
export function LinkBuyerStickersDialog({
  data,
  onClose,
  onLinked,
  onRemoved,
}: {
  data: BuyerLabelData
  onClose: () => void
  onLinked: (message: string) => void
  /** A saved barcode taken off: the window stays open, with fresh rows. */
  onRemoved: (message: string) => void
}) {
  const rows = data.lines.flatMap((l) => l.sizes.map((z) => ({ key: `${l.soLineId}~${z.sizeId}`, line: l, size: z })))
  const [typed, setTyped] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const boxes = useRef<Array<HTMLInputElement | null>>([])
  const user = (currentUser() as { name?: string } | null)?.name ?? null
  const filled = rows.filter((r) => (typed[r.key] ?? '').trim())

  const takeOff = async (b: { id: string; barcode: string; source: 'PRINTED' | 'SENT' }, what: string) => {
    const warn =
      b.source === 'PRINTED'
        ? `Take ${b.barcode} off ${what}? Stickers already printed with it stop scanning until it is saved again.`
        : `Take ${b.barcode} off ${what}? Their stickers with it stop scanning as ${what} until linked again.`
    if (!window.confirm(warn)) return
    setBusy(true)
    setError(null)
    try {
      const res = await api.delete<{ message: string }>(`/garments/buyer-labels/${data.mo.id}/barcodes/${b.id}`)
      onRemoved(res.message)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not take the barcode off.')
    } finally {
      setBusy(false)
    }
  }

  const save = async () => {
    // Save stays pressable: with nothing scanned it says so.
    if (!filled.length) {
      setError('Scan one of their stickers into the row of its colour and size first.')
      return
    }
    const long = filled.find((r) => typed[r.key].trim().length > MAX_SCAN)
    if (long) {
      setError(`The scan for ${long.line.itemCode} size ${long.size.code} is longer than ${MAX_SCAN} characters: clear the box and scan it again.`)
      boxes.current[rows.indexOf(long)]?.focus()
      return
    }
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message: string }>(`/garments/buyer-labels/${data.mo.id}/link`, {
        links: filled.map((r) => ({ soLineId: r.line.soLineId, sizeId: r.size.sizeId, barcode: typed[r.key].trim() })),
      })
      setTyped({})
      onLinked(res.message)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not link the stickers.')
    } finally {
      setBusy(false)
    }
  }

  // In the purchase windows' look (owner, 24 Dec 2026).
  return (
    <FormFrame
      icon={Link2}
      title={`Link their stickers · ${data.mo.moNumber}`}
      subtitle={`${data.customer.name}'s own ready-printed stickers: scan one of each colour and size`}
      onClose={onClose}
      busy={busy}
      error={error}
      width="max-w-4xl"
      layer="z-[60]"
      sheet
      primaryInHeader={false}
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={busy}>
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} Save{filled.length ? ` · ${filled.length} ${filled.length === 1 ? 'sticker' : 'stickers'}` : ''}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      }
      footerNote="Each sticker scanned stands for its colour and size from then on"
    >
      <Section icon={ClipboardList} title="Details">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-3">
          <label className="block min-w-0">
            <span className="form-label">Date</span>
            <input className="form-input" value={new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })} readOnly tabIndex={-1} aria-label="Date" />
          </label>
          <label className="block min-w-0">
            <span className="form-label">Linked by</span>
            <input className="form-input" value={user ?? '—'} readOnly tabIndex={-1} aria-label="Linked by" />
          </label>
          <label className="block min-w-0">
            <span className="form-label">Customer</span>
            <input className="form-input" value={data.customer.name} readOnly tabIndex={-1} aria-label="Customer" />
          </label>
        </div>
      </Section>
      <Section icon={Link2} title="Their stickers" actions={<span className="text-muted-foreground text-[13px]">A scanner&apos;s Enter moves to the next row</span>}>
        <div className="border-border overflow-x-auto rounded-lg border">
          <table className="sheet-table w-full min-w-[640px] table-fixed text-sm">
            <colgroup>
              <col className="w-[20%]" />
              <col className="w-[20%]" />
              <col className="w-[9%]" />
              <col className="w-[24%]" />
              <col />
            </colgroup>
            <thead className="bg-secondary/60 text-muted-foreground text-[11px] uppercase tracking-wide">
              <tr>
                <th className="px-3 py-2 text-left font-semibold">Colour</th>
                <th className="px-3 py-2 text-left font-semibold">Item</th>
                <th className="px-3 py-2 text-left font-semibold">Size</th>
                <th className="px-3 py-2 text-left font-semibold">Already saved</th>
                <th className="px-3 py-2 text-left font-semibold">Scan one sticker</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.key} className="border-border border-t">
                  <td className="text-foreground truncate px-3 py-2">{r.line.color}</td>
                  <td className="truncate px-3 py-2 font-mono text-xs">{r.line.itemCode}</td>
                  <td className="text-foreground px-3 py-2 font-semibold">{r.size.code}</td>
                  <td className="px-3 py-2 font-mono text-[12px]">
                    {r.size.saved?.length ? (
                      <span className="flex flex-wrap gap-1">
                        {r.size.saved.map((b) => (
                          <span key={b.id} className="bg-secondary inline-flex items-center gap-1 rounded px-1.5 py-0.5" title={b.source === 'PRINTED' ? 'Printed by us' : 'Their own sticker'}>
                            {b.barcode}
                            <button
                              type="button"
                              className="text-muted-foreground hover:text-red-500"
                              onClick={() => void takeOff(b, `${r.line.itemCode} size ${r.size.code}`)}
                              disabled={busy}
                              aria-label={`Remove ${b.barcode}`}
                            >
                              <X size={11} />
                            </button>
                          </span>
                        ))}
                      </span>
                    ) : (
                      <span className="text-muted-foreground font-sans">—</span>
                    )}
                  </td>
                  <td className="px-3 py-1.5">
                    <input
                      ref={(el) => {
                        boxes.current[i] = el
                      }}
                      className="form-input h-8 font-mono"
                      value={typed[r.key] ?? ''}
                      placeholder="Scan their barcode"
                      autoFocus={i === 0}
                      autoComplete="off"
                      onChange={(e) => setTyped((t) => ({ ...t, [r.key]: e.target.value }))}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter') return
                        e.preventDefault()
                        boxes.current[i + 1]?.focus()
                      }}
                      aria-label={`Their sticker for ${r.line.itemCode} size ${r.size.code}`}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    </FormFrame>
  )
}
