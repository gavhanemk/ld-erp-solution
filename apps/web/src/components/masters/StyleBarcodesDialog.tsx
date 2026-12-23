'use client'

import { useCallback, useEffect, useState } from 'react'
import { IndianRupee, Info, Loader2, Save } from 'lucide-react'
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
  mrp: number | null
}

interface Data {
  style: { code: string; name: string; mrp: number | null }
  rows: Row[]
}

const key = (r: Row) => `${r.itemId}|${r.sizeId ?? ''}`
const th = '!text-foreground/80'
const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`

/**
 * A style's MRP by size (23 Dec 2026, the owner: the window should match how tags work now). Each finished piece
 * carries its own code, made when its tag is made on Garment Tags (LDCM-SH-2701-BL-M-000001), so what is set here is
 * the price: the style's MRP, and a size's own where it sells for more or less (a dearer 2XL). Our own codes only
 * (the owner: "we are not using gs1"): no 13-digit numbers are shown or printed. A size's MRP is kept on its row in
 * retail_barcodes as before, so saving one needs no change to the database.
 */
export function StyleBarcodesDialog({ styleId, onClose }: { styleId: string; onClose: () => void }) {
  const [data, setData] = useState<Data | null>(null)
  const [edits, setEdits] = useState<Record<string, { mrp?: string }>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ data: Data }>(`/retail/styles/${styleId}/barcodes`)
      setData(res.data)
      setEdits({})
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the sizes.')
    }
  }, [styleId])

  useEffect(() => {
    void load()
  }, [load])

  // Each colour's sizes together, in the order the colours come.
  const all = data?.rows ?? []
  const rows = [...new Set(all.map((r) => r.itemId))].flatMap((id) => all.filter((r) => r.itemId === id))
  const changed = Object.keys(edits).length
  const colours = [...new Set(rows.map((r) => r.itemId))]
  const sizes = new Set(rows.map((r) => r.size).filter(Boolean)).size
  const ownMrp = rows.filter((r) => r.mrp != null).length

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
        if (e?.mrp === undefined) continue
        await api.patch('/retail/barcodes', { itemId: r.itemId, sizeId: r.sizeId, mrp: e.mrp.trim() === '' ? null : Number(e.mrp) })
      }
      setMessage('Saved.')
      await load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save.')
    } finally {
      setBusy(false)
    }
  }

  const figures = [
    { label: 'Colours', value: String(colours.length) },
    { label: 'Sizes', value: String(sizes) },
    { label: 'Style MRP', value: data?.style.mrp != null ? rupees(data.style.mrp) : 'Not set', warn: data?.style.mrp == null },
    { label: 'Sizes with their own MRP', value: `${ownMrp} of ${rows.length}` },
  ]

  return (
    <FormFrame
      icon={IndianRupee}
      title={data ? `MRP by size · ${data.style.code}` : 'MRP by size'}
      subtitle={data ? `${data.style.name} — the price printed on each size's tag` : undefined}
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
          {/* The style at a glance: its price, and how many sizes carry their own. */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {figures.map((f) => (
              <div key={f.label} className="border-border bg-card rounded-xl border px-3.5 py-2.5">
                <p className="text-muted-foreground text-xs font-medium">{f.label}</p>
                <p className={cn('text-lg font-semibold tabular-nums', f.warn ? 'text-amber-600' : 'text-foreground')}>{f.value}</p>
              </div>
            ))}
          </div>

          <Section icon={IndianRupee} title="Colours and sizes">
            <div className="space-y-3">
              <p className="text-muted-foreground flex items-start gap-2 text-[13px]">
                <Info size={14} className="text-primary mt-0.5 shrink-0" />
                <span>
                  Each piece gets its own code when its tag is made on Garment Tags, such as{' '}
                  <b className="text-foreground font-mono">LDCM-SH-2701-BL-M-000001</b>: our brand, the product (garment, style,
                  colour and size) and a serial. Here you set a size&apos;s own MRP, for a size that sells at a different price;
                  an empty one uses the style&apos;s{data.style.mrp != null ? ` (${rupees(data.style.mrp)})` : ''}.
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
                        <th className={th}>Size</th>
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
                            <td className="text-right">
                              <StepInput
                                className="form-input ml-auto h-8 w-28 text-right"
                                value={e.mrp ?? (r.mrp != null ? String(r.mrp) : '')}
                                onValueChange={(v) => setEdits((p) => ({ ...p, [key(r)]: { mrp: v } }))}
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
              <p className="text-muted-foreground text-xs">A changed MRP shows on tags printed afterwards; tags already printed keep the old price until reprinted.</p>
            </div>
          </Section>
        </div>
      )}
    </FormFrame>
  )
}
