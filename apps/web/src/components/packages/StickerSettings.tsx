'use client'

import { useEffect, useState } from 'react'
import { Archive, Box, Boxes, Container, Loader2, Package, Package2, Printer, Settings2, ShoppingBag, type LucideIcon } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { Field, FieldGrid } from '@/components/settings/ui'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { PACK_TYPES } from './packageTypes'

/*
 * How each kind of package's sticker looks — one for rolls, one for boxes,
 * bundles, cartons…, anything not set following "Any package": its size, its
 * codes, what it shows, how big the writing is, the company logo or not, and
 * how many copies print. The print page starts from these; it can still be
 * changed there for one print.
 */

export interface StickerTemplate {
  size: 'sheet' | 'roll' | 'small' | 'custom'
  width?: number | null
  height?: number | null
  codes: 'both' | 'qr' | 'barcode'
  fields: string[]
  font: 'S' | 'M' | 'L'
  logo: boolean
  copies: number
}
type Templates = Record<string, StickerTemplate>

const KIND_ICON: Record<string, LucideIcon> = {
  DEFAULT: Boxes,
  BOX: Box,
  ROLL: Package2,
  CARTON: Container,
  BAG: ShoppingBag,
  BUNDLE: Archive,
  PACKET: Package,
  OTHER: Package,
}
const KINDS = [{ value: 'DEFAULT', label: 'Any package' }, ...PACK_TYPES.map((p) => ({ value: p.value, label: p.label }))]
// Quantity is always on a sticker: the rest can be left off.
const FIELDS: Array<{ key: string; label: string }> = [
  { key: 'itemCode', label: 'Item code' },
  { key: 'style', label: 'Style' },
  { key: 'contents', label: 'What is inside (pieces in a box)' },
  { key: 'lot', label: 'Lot / roll no.' },
  { key: 'rack', label: 'Rack' },
  { key: 'challan', label: 'Challan no.' },
  { key: 'document', label: 'GRN / document no. and date' },
  { key: 'po', label: 'PO no.' },
  { key: 'supplier', label: 'Supplier' },
  { key: 'store', label: 'Store' },
  { key: 'notes', label: 'Note' },
  { key: 'packNo', label: 'Package 2 of 5' },
]
const SIZES = [
  { value: 'sheet', label: 'A4 sheet, 24 a page (70 × 37 mm)' },
  { value: 'roll', label: 'Label printer, 75 × 50 mm' },
  { value: 'small', label: 'Label printer, 50 × 25 mm' },
  { value: 'custom', label: 'Label printer, another size' },
]

export function StickerSettings({ onClose, onSaved }: { onClose: () => void; onSaved: (message: string) => void }) {
  const [templates, setTemplates] = useState<Templates | null>(null)
  const [hasLogo, setHasLogo] = useState(false)
  const [kind, setKind] = useState('DEFAULT')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api
      .get<{ data: { templates: Templates; hasLogo: boolean } }>('/packages/templates')
      .then((r) => {
        setTemplates(r.data.templates)
        setHasLogo(r.data.hasLogo)
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the sticker settings.'))
  }, [])

  const t = templates?.[kind]
  const set = (patch: Partial<StickerTemplate>) => setTemplates((all) => all && { ...all, [kind]: { ...all[kind], ...patch } })
  const toggleField = (key: string, on: boolean) => t && set({ fields: on ? [...t.fields.filter((f) => f !== key), key] : t.fields.filter((f) => f !== key) })

  const save = async () => {
    if (!templates) return
    const bad = Object.entries(templates).find(([, v]) => v.size === 'custom' && !(Number(v.width) >= 20 && Number(v.height) >= 15))
    if (bad) {
      setKind(bad[0])
      return setError('A custom size needs its width (20–150 mm) and height (15–150 mm).')
    }
    setBusy(true)
    setError(null)
    try {
      const clean = Object.fromEntries(
        Object.entries(templates).map(([k, v]) => [k, { ...v, width: v.size === 'custom' ? Number(v.width) : null, height: v.size === 'custom' ? Number(v.height) : null }]),
      )
      const res = await api.patch<{ message: string }>('/packages/templates', { templates: clean })
      onSaved(res.message)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the sticker settings.')
      setBusy(false)
    }
  }

  const activeLabel = KINDS.find((k) => k.value === kind)?.label ?? kind
  const ActiveIcon = KIND_ICON[kind] ?? Package

  return (
    <FormFrame
      icon={Settings2}
      title="Sticker settings"
      subtitle="How each kind of package's sticker prints. Anything not set for a kind follows “Any package”."
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={busy || !templates}>
          {busy && <Loader2 size={15} className="animate-spin" />} Save settings
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      }
      footerNote={
        <span className="flex items-center gap-1.5">
          <Printer size={13} className="shrink-0" /> Each print can still change the size or codes for that print.
        </span>
      }
      error={error}
      onClose={onClose}
      busy={busy}
      width="max-w-4xl"
    >
      {!templates ? (
        <p className="text-muted-foreground flex items-center justify-center gap-2 py-12 text-sm">
          <Loader2 size={15} className="animate-spin" /> Loading…
        </p>
      ) : (
        <div className="grid gap-3 lg:h-[30rem] lg:grid-cols-[13rem_minmax(0,1fr)]">
          <nav aria-label="Kind of package" className="border-border bg-card no-scrollbar flex gap-1 overflow-auto rounded-xl border p-1.5 shadow-sm lg:flex-col">
            {KINDS.map((k) => {
              const Icon = KIND_ICON[k.value] ?? Package
              const on = kind === k.value
              return (
                <button
                  key={k.value}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  onClick={() => setKind(k.value)}
                  className={cn(
                    'flex shrink-0 items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors lg:shrink',
                    on ? 'bg-primary/10' : 'hover:bg-secondary',
                  )}
                >
                  <span
                    className={cn(
                      'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border',
                      on ? 'border-primary/30 bg-primary/15 text-primary' : 'border-border bg-secondary/60 text-muted-foreground',
                    )}
                  >
                    <Icon size={14} />
                  </span>
                  <span className={cn('truncate text-sm font-medium', on ? 'text-primary' : 'text-foreground')}>{k.label}</span>
                </button>
              )
            })}
          </nav>

          {t && (
            <section className="border-border bg-card flex min-h-0 flex-col overflow-hidden rounded-xl border shadow-sm">
              <header className="border-border/70 flex items-center gap-3 border-b px-4 py-3">
                <span className="bg-primary/10 border-primary/20 text-primary flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border">
                  <ActiveIcon size={16} />
                </span>
                <h3 className="text-foreground text-[15px] font-semibold">{activeLabel}</h3>
              </header>
              <div className="flex-1 space-y-5 overflow-y-auto p-4">
                <FieldGrid cols={2}>
                  <Field label="Size">
                    <SmartSelect className="form-input" value={t.size} onChange={(e) => set({ size: e.target.value as StickerTemplate['size'] })} aria-label="Sticker size">
                      {SIZES.map((s) => (
                        <option key={s.value} value={s.value}>
                          {s.label}
                        </option>
                      ))}
                    </SmartSelect>
                  </Field>
                  {t.size === 'custom' && (
                    <Field label="Width × height (mm)">
                      <div className="flex items-center gap-2">
                        <StepInput className="form-input text-right" value={t.width ? String(t.width) : ''} min={0} max={150} onValueChange={(v) => set({ width: v ? Number(v) : null })} aria-label="Width in mm" placeholder="Width" />
                        <span className="text-muted-foreground shrink-0">×</span>
                        <StepInput className="form-input text-right" value={t.height ? String(t.height) : ''} min={0} max={150} onValueChange={(v) => set({ height: v ? Number(v) : null })} aria-label="Height in mm" placeholder="Height" />
                      </div>
                    </Field>
                  )}
                  <Field label="Codes">
                    <SmartSelect className="form-input" value={t.codes} onChange={(e) => set({ codes: e.target.value as StickerTemplate['codes'] })} aria-label="Codes">
                      <option value="both">QR code and barcode</option>
                      <option value="qr">QR code only</option>
                      <option value="barcode">Barcode only</option>
                    </SmartSelect>
                  </Field>
                  <Field label="Writing">
                    <SmartSelect className="form-input" value={t.font} onChange={(e) => set({ font: e.target.value as StickerTemplate['font'] })} aria-label="Writing size">
                      <option value="S">Small</option>
                      <option value="M">Medium</option>
                      <option value="L">Large</option>
                    </SmartSelect>
                  </Field>
                  <Field label="Copies of each sticker" help="An item can ask for more in Masters → Items.">
                    <StepInput className="form-input w-24 text-right" value={String(t.copies)} min={1} max={5} onValueChange={(v) => set({ copies: Math.min(5, Math.max(1, Number(v) || 1)) })} aria-label="Copies" />
                  </Field>
                  <Field label="Company logo" help={!hasLogo ? 'None uploaded yet — Settings → Company.' : undefined}>
                    <label className="border-border bg-secondary/30 flex h-9 w-fit cursor-pointer items-center gap-2 rounded-lg border px-3 text-sm">
                      <input type="checkbox" checked={t.logo} onChange={(e) => set({ logo: e.target.checked })} />
                      <span className="text-foreground">Print it on the sticker</span>
                    </label>
                  </Field>
                </FieldGrid>

                <div className="border-border/70 border-t pt-4">
                  <h4 className="text-foreground text-sm font-semibold">
                    What it shows <span className="text-muted-foreground font-normal">(the quantity always)</span>
                  </h4>
                  <div className="mt-2.5 grid gap-x-4 gap-y-1.5 sm:grid-cols-2">
                    {FIELDS.map((f) => (
                      <label key={f.key} className="flex cursor-pointer items-center gap-2 text-sm">
                        <input type="checkbox" checked={t.fields.includes(f.key)} onChange={(e) => toggleField(f.key, e.target.checked)} />
                        <span className="text-foreground">{f.label}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>
            </section>
          )}
        </div>
      )}
    </FormFrame>
  )
}
