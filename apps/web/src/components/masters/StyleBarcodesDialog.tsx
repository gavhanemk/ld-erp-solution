'use client'

import { useCallback, useEffect, useState } from 'react'
import { Barcode, Info, Loader2, Save } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { StepInput } from '@/components/ui/StepInput'

interface Row {
  itemId: string
  itemCode: string
  color: string
  sizeId: string | null
  size: string
  ean: string | null
  /** An internal barcode (starting 200): our own number, not one from a GS1 prefix. */
  store: boolean
  mrp: number | null
}

interface Data {
  style: { code: string; name: string; mrp: number | null }
  prefix: string | null
  rows: Row[]
}

const key = (r: Row) => `${r.itemId}|${r.sizeId ?? ''}`
const th = '!text-foreground/80'
const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`

/**
 * A style's barcodes: every colour and size, its EAN-13 and its MRP.
 * Internal barcodes (22 Dec 2026, the owner: "we dont need gs1, can we generate our own barcode no for internal
 * use for tracking"): our own EAN-13 numbers starting 200, given in one press, one per colour and size, for good.
 * They scan on our own scanners for stock, packing, dispatch and the counter. A GS1 prefix, if one is ever saved in
 * Settings → Company, is used for new numbers instead. A size whose MRP differs from the style's carries its own.
 */
export function StyleBarcodesDialog({ styleId, onClose }: { styleId: string; onClose: () => void }) {
  const [data, setData] = useState<Data | null>(null)
  const [edits, setEdits] = useState<Record<string, { ean?: string; mrp?: string }>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ data: Data }>(`/retail/styles/${styleId}/barcodes`)
      setData(res.data)
      setEdits({})
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the barcodes.')
    }
  }, [styleId])

  useEffect(() => {
    void load()
  }, [load])

  // Each colour's sizes together, in the order the colours come.
  const all = data?.rows ?? []
  const rows = [...new Set(all.map((r) => r.itemId))].flatMap((id) => all.filter((r) => r.itemId === id))
  const missing = rows.filter((r) => !r.ean).length
  const changed = Object.keys(edits).length
  const colours = [...new Set(rows.map((r) => r.itemId))]
  const sizes = new Set(rows.map((r) => r.size).filter(Boolean)).size

  const assign = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message: string }>(`/retail/styles/${styleId}/barcodes/assign`, {})
      setMessage(res.message)
      await load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not give the barcodes.')
    } finally {
      setBusy(false)
    }
  }

  const save = async () => {
    if (!data) return
    // Save stays pressable: with nothing changed it says so, rather than sitting greyed out.
    if (!changed) {
      setMessage('Nothing changed to save.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      for (const r of data.rows) {
        const e = edits[key(r)]
        if (!e) continue
        await api.patch('/retail/barcodes', {
          itemId: r.itemId,
          sizeId: r.sizeId,
          ...(e.ean !== undefined && e.ean.trim() && e.ean.trim() !== r.ean ? { ean: e.ean.trim() } : {}),
          ...(e.mrp !== undefined ? { mrp: e.mrp.trim() === '' ? null : Number(e.mrp) } : {}),
        })
      }
      setMessage('Saved.')
      await load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <FormFrame
      icon={Barcode}
      title={data ? `Barcodes · ${data.style.code}` : 'Barcodes'}
      subtitle={data ? `${data.style.name} — one barcode for every colour and size, printed on its tag` : undefined}
      onClose={onClose}
      busy={busy}
      error={error}
      width="max-w-5xl"
      sheet
      primaryInHeader={false}
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={busy}>
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} Save
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Close
        </button>
      }
      footerNote={changed ? `${changed} ${changed === 1 ? 'size' : 'sizes'} changed, not saved yet` : message}
    >
      {!data ? (
        <div className="text-muted-foreground flex items-center gap-2 py-6 text-sm">
          <Loader2 size={16} className="animate-spin" /> Loading…
        </div>
      ) : (
        <div className="space-y-4">
          {/* The style at a glance: what has a barcode, and what it sells for. */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              { label: 'Barcodes given', value: `${rows.length - missing} of ${rows.length}`, warn: missing > 0 },
              { label: 'Colours', value: String(colours.length) },
              { label: 'Sizes', value: String(sizes) },
              { label: 'Style MRP', value: data.style.mrp != null ? rupees(data.style.mrp) : 'Not set', warn: data.style.mrp == null },
            ].map((f) => (
              <div key={f.label} className="border-border bg-card rounded-xl border px-3.5 py-2.5">
                <p className="text-muted-foreground text-xs font-medium">{f.label}</p>
                <p className={cn('text-lg font-semibold tabular-nums', f.warn ? 'text-amber-600' : 'text-foreground')}>{f.value}</p>
              </div>
            ))}
          </div>

          <Section
            icon={Barcode}
            title="Colours and sizes"
            actions={
              missing > 0 ? (
                <button type="button" className="btn-primary h-8 px-3 text-xs" onClick={() => void assign()} disabled={busy}>
                  <Barcode size={14} /> Give barcodes to {missing} {missing === 1 ? 'size' : 'sizes'}
                </button>
              ) : undefined
            }
          >
            <div className="space-y-3">
              <p className="text-muted-foreground flex items-start gap-2 text-[13px]">
                <Info size={14} className="text-primary mt-0.5 shrink-0" />
                <span>
                  {data.prefix ? (
                    <>
                      New barcodes are made from your GS1 prefix <span className="text-foreground font-mono">{data.prefix}</span>. Ones marked{' '}
                      <b className="text-foreground">internal</b> are our own numbers, starting 200.
                    </>
                  ) : (
                    <>
                      Each piece gets its own readable code when its tag is made on Garment Tags, such as{' '}
                      <b className="text-foreground font-mono">LDCM-SH-2701-BL-M-2612-0001</b>: style, colour, size, month made and a running
                      number. Here you set a size&apos;s own MRP. The 13-digit numbers below are needed only to sell through outside shops,
                      and print on tags only once a GS1 prefix is saved in Settings → Company.
                    </>
                  )}
                </span>
              </p>
              {!rows.length ? (
                <p className="text-muted-foreground py-4 text-center text-sm">No finished items for this style yet. They are made from its colours.</p>
              ) : (
                <div className="border-border overflow-x-auto rounded-lg border">
                  <table className="data-table table-compact w-full">
                    <thead>
                      <tr>
                        <th className={cn(th, 'w-px whitespace-nowrap')}>Colour</th>
                        <th className={cn(th, 'w-px whitespace-nowrap')}>Item code</th>
                        <th className={cn(th, 'w-px whitespace-nowrap')}>Size</th>
                        <th className={th}>Barcode (EAN-13)</th>
                        <th className={cn(th, 'w-px whitespace-nowrap')} style={{ textAlign: 'right' }}>
                          MRP for this size (₹)
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r, i) => {
                        const e = edits[key(r)] ?? {}
                        // A colour's sizes as one block: its name and code once, on its first size.
                        const first = i === 0 || rows[i - 1].itemId !== r.itemId
                        const span = first ? rows.filter((x) => x.itemId === r.itemId).length : 0
                        return (
                          <tr key={key(r)} className={cn(first && i > 0 && 'border-border border-t-2')}>
                            {first && (
                              <>
                                <td rowSpan={span} className="whitespace-nowrap align-top font-semibold">
                                  {r.color || '—'}
                                </td>
                                <td rowSpan={span} className="text-muted-foreground whitespace-nowrap align-top font-mono text-xs">
                                  {r.itemCode}
                                </td>
                              </>
                            )}
                            <td className="whitespace-nowrap font-semibold">{r.size || '—'}</td>
                            <td>
                              <div className="flex items-center gap-2">
                                <input
                                  className="form-input h-8 w-44 font-mono text-[13px] tracking-wide"
                                  value={e.ean ?? r.ean ?? ''}
                                  placeholder="Not given yet"
                                  maxLength={13}
                                  inputMode="numeric"
                                  onChange={(ev) => setEdits((p) => ({ ...p, [key(r)]: { ...p[key(r)], ean: ev.target.value.replace(/\D/g, '') } }))}
                                  aria-label={`Barcode for ${r.color} ${r.size}`}
                                />
                                {data.prefix && r.store && <span className="badge-neutral">internal</span>}
                              </div>
                            </td>
                            <td className="text-right">
                              <StepInput
                                className="form-input ml-auto h-8 w-28 text-right"
                                value={e.mrp ?? (r.mrp != null ? String(r.mrp) : '')}
                                onValueChange={(v) => setEdits((p) => ({ ...p, [key(r)]: { ...p[key(r)], mrp: v } }))}
                                decimals
                                placeholder={data.style.mrp != null ? String(data.style.mrp) : ''}
                                aria-label={`MRP for ${r.color} ${r.size}`}
                              />
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="text-muted-foreground text-xs">
                An empty MRP uses the style&apos;s{data.style.mrp != null ? ` (${rupees(data.style.mrp)})` : ''}.
              </p>
            </div>
          </Section>
        </div>
      )}
    </FormFrame>
  )
}
