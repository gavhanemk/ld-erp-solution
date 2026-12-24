'use client'

import { useEffect, useMemo, useState } from 'react'
import { Barcode, CheckCircle2, Link2, Loader2, Save, Shirt } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { LinkBuyerStickersDialog } from './LinkBuyerStickersDialog'
import {
  PATTERN_PARTS,
  buyerBarcode,
  mfdText,
  type BuyerLabelData,
  type LabelLineInfo,
  type LabelProfile,
} from './buyerLabels'

const key = (lineId: string, sizeId: string) => `${lineId}~${sizeId}`

/**
 * One order's buyer stickers — the barcode sticker the buyer's brand wants on each
 * garment or pack (SleepZ for Raymond). We don't print them (owner, 23 Dec 2026):
 * the customer sends theirs ready-printed, linked here by one scan per colour and
 * size so the scanner knows them. The sticker details are kept: the customer's part
 * for every order, each line's part on the order.
 */
export function BuyerLabelsDialog({ moId, onClose, onSaved }: { moId: string; onClose: () => void; onSaved: (message: string) => void }) {
  const [data, setData] = useState<BuyerLabelData | null>(null)
  const [profile, setProfile] = useState<LabelProfile | null>(null)
  const [infos, setInfos] = useState<Record<string, LabelLineInfo>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [linking, setLinking] = useState(false)
  const editor = can('inventory', 'edit')

  const take = (d: BuyerLabelData) => {
    setData(d)
    setProfile(d.profile)
    setInfos(Object.fromEntries(d.lines.map((l) => [l.soLineId, l.info])))
  }
  useEffect(() => {
    api
      .get<{ data: BuyerLabelData }>(`/garments/buyer-labels/${moId}`)
      .then((r) => take(r.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open the buyer stickers.'))
  }, [moId])
  // Fresh saved barcodes after linking, keeping what is typed on the screen.
  const reloadBarcodes = () =>
    api
      .get<{ data: BuyerLabelData }>(`/garments/buyer-labels/${moId}`)
      .then((r) => setData(r.data))
      .catch(() => {})

  const mfd = useMemo(() => (data ? new Date(data.mfd) : new Date()), [data])
  const setP = (patch: Partial<LabelProfile>) => setProfile((p) => (p ? { ...p, ...patch } : p))
  const setInfo = (lineId: string, patch: Partial<LabelLineInfo>) => setInfos((x) => ({ ...x, [lineId]: { ...x[lineId], ...patch } }))
  const setSize = (sizeId: string, patch: Partial<{ text: string; ref: string }>) =>
    setProfile((p) => (p ? { ...p, sizes: { ...p.sizes, [sizeId]: { text: p.sizes[sizeId]?.text ?? '', ref: p.sizes[sizeId]?.ref ?? '', ...patch } } } : p))

  const sample = data?.lines[0]
  const sampleSize = sample?.sizes[0]
  const preview =
    profile && sample && sampleSize
      ? buyerBarcode(profile.barcodePattern, { position: sampleSize.position, code: sampleSize.code, article: infos[sample.soLineId]?.article ?? '', colour: infos[sample.soLineId]?.colour ?? '', mfd })
      : ''

  const save = async () => {
    if (!data || !profile) return
    setBusy(true)
    setError(null)
    try {
      // Every size's wording goes with the customer, filled from the screen.
      const sizes = { ...profile.sizes }
      for (const l of data.lines) for (const z of l.sizes) sizes[z.sizeId] = { text: profile.sizes[z.sizeId]?.text ?? z.text, ref: profile.sizes[z.sizeId]?.ref ?? z.ref }
      const res = await api.patch<{ message: string; data: BuyerLabelData }>(`/garments/buyer-labels/${moId}`, {
        profile: { ...profile, sizes },
        lines: data.lines.map((l) => ({ soLineId: l.soLineId, info: { ...infos[l.soLineId], mrp: infos[l.soLineId].mrp == null ? null : Number(infos[l.soLineId].mrp) } })),
      })
      onSaved(res.message)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the sticker details.')
    } finally {
      setBusy(false)
    }
  }

  const field = (label: string, el: React.ReactNode, wide = false) => (
    <label className={`block min-w-0 ${wide ? 'sm:col-span-2' : ''}`}>
      <span className="form-label">{label}</span>
      {el}
    </label>
  )

  // In the purchase windows' look (owner, 24 Dec 2026). Escape closes only the window on top (the link window over this one).
  return (
    <FormFrame
      icon={Barcode}
      title={`Buyer stickers${data ? ` · ${data.mo.moNumber}` : ''}`}
      subtitle={
        data
          ? `${data.customer.name} · ${data.so.soNumber}${data.so.poRef ? ` · PO ${data.so.poRef}` : ''} · made ${mfdText(mfd)}`
          : 'The barcode sticker the buyer’s brand wants on each garment or pack'
      }
      onClose={onClose}
      busy={busy}
      error={error}
      width="max-w-5xl"
      sheet
      primaryInHeader={false}
      primary={
        editor ? (
          <button type="button" className="btn-primary" onClick={() => void save()} disabled={!data || busy}>
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} Save
          </button>
        ) : null
      }
      footer={
        <>
          {editor && (
            <button type="button" className="btn-secondary" onClick={() => setLinking(true)} disabled={!data || busy} title="Stickers the customer sends ready-printed: scan one of each colour and size">
              <Link2 size={15} /> Link their ready-printed stickers
            </button>
          )}
          <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
            {editor ? 'Cancel' : 'Close'}
          </button>
        </>
      }
      footerNote="Their stickers scan once one of each colour and size is linked"
    >
      {notice && !error && (
        <div className="flex items-start gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/5 px-4 py-3 text-sm text-emerald-700" role="status">
          <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
          <p>{notice}</p>
        </div>
      )}
      {!data || !profile ? (
        !error && (
          <p className="text-muted-foreground flex items-center gap-2 text-sm">
            <Loader2 size={15} className="animate-spin" /> Opening the order…
          </p>
        )
      ) : (
        <>
          <Section icon={Barcode} title={`${data.customer.name}'s sticker`} actions={<span className="text-muted-foreground text-[13px]">Kept with the customer, for every order of theirs</span>}>
            <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
              {field('Brand on the sticker', <input className="form-input" value={profile.brand} maxLength={60} placeholder="e.g. SleepZ" onChange={(e) => setP({ brand: e.target.value })} />)}
              {field(
                'Number at the bottom right',
                <div className="flex gap-2">
                  <SmartSelect className="form-input" value={profile.refSource} onChange={(e) => setP({ refSource: e.target.value as LabelProfile['refSource'] })} aria-label="Number at the bottom right">
                    <option value="PO" data-sub={data.so.poRef ? `On this order: ${data.so.poRef}` : 'Not on this order yet'}>
                      Buyer&apos;s PO number
                    </option>
                    <option value="FIXED">A number I type</option>
                    <option value="NONE">Nothing</option>
                  </SmartSelect>
                  {profile.refSource === 'FIXED' && (
                    <input className="form-input" value={profile.refValue} maxLength={40} placeholder="e.g. 4700048205" onChange={(e) => setP({ refValue: e.target.value })} aria-label="The number" />
                  )}
                </div>,
              )}
              {field(
                'Marketed by — name and address',
                <textarea className="form-input min-h-[72px]" value={profile.marketedBy} maxLength={400} placeholder={'RAYMOND LIFESTYLE LIMITED\nPlot No. G-35 & 36, MIDC Waluj…'} onChange={(e) => setP({ marketedBy: e.target.value })} />,
              )}
              {field(
                'For consumer complaints',
                <textarea className="form-input min-h-[72px]" value={profile.complaints} maxLength={600} placeholder="Raymond Lifestyle Limited, Consumer Care Cell Manager, …" onChange={(e) => setP({ complaints: e.target.value })} />,
              )}
              <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:col-span-2 sm:grid-cols-3">
                {field('Toll free no.', <input className="form-input" value={profile.tollFree} maxLength={60} placeholder="1800222001" onChange={(e) => setP({ tollFree: e.target.value })} />)}
                {field('E-mail', <input className="form-input" value={profile.email} maxLength={120} onChange={(e) => setP({ email: e.target.value })} />)}
                {field('Website', <input className="form-input" value={profile.website} maxLength={120} placeholder="www.raymondlifestyle.com" onChange={(e) => setP({ website: e.target.value })} />)}
              </div>
              {field(
                'Barcode pattern',
                <>
                  <input className="form-input font-mono" value={profile.barcodePattern} maxLength={80} onChange={(e) => setP({ barcodePattern: e.target.value })} />
                  <span className="text-muted-foreground mt-1 block text-[11px]">
                    {PATTERN_PARTS.map((p) => `${p.token} ${p.means}`).join(' · ')}. Anything else prints as typed.
                  </span>
                  {preview && (
                    <span className="text-foreground mt-1 block text-xs">
                      First size reads <span className="bg-secondary rounded px-1.5 py-0.5 font-mono font-semibold">{preview}</span>
                    </span>
                  )}
                </>,
                true,
              )}
            </div>
          </Section>

          {data.lines.map((l) => {
            const info = infos[l.soLineId]
            return (
              <Section
                key={l.soLineId}
                icon={Shirt}
                title={`${l.itemCode} — ${l.itemName}`}
                actions={
                  <span className="text-muted-foreground text-[13px]">
                    {l.style} · {l.color}
                    {l.sizeGroup ? ` · ${l.sizeGroup}` : ''}
                  </span>
                }
              >
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-5">
                    {field('Article code', <input className="form-input font-mono" value={info.article} maxLength={40} placeholder="AEAA00014" onChange={(e) => setInfo(l.soLineId, { article: e.target.value })} />)}
                    {field('Colour code', <input className="form-input font-mono" value={info.colour} maxLength={20} placeholder="M8" onChange={(e) => setInfo(l.soLineId, { colour: e.target.value })} />)}
                    {field('Product', <input className="form-input" value={info.product} maxLength={60} placeholder="Kurta" onChange={(e) => setInfo(l.soLineId, { product: e.target.value })} />)}
                    {field(
                      'MRP ₹',
                      <StepInput className="form-input text-right" value={info.mrp == null ? '' : String(info.mrp)} decimals onValueChange={(v) => setInfo(l.soLineId, { mrp: v === '' ? null : Number(v) })} aria-label={`MRP of ${l.itemCode}`} />,
                    )}
                    {field(
                      'Pieces to a sticker',
                      <StepInput className="form-input text-right" value={String(info.packQty)} onValueChange={(v) => setInfo(l.soLineId, { packQty: Math.max(1, Math.floor(Number(v) || 1)) })} aria-label={`Pieces to a sticker for ${l.itemCode}`} />,
                    )}
                  </div>
                  <p className="text-muted-foreground text-[12px]">
                    {info.packQty > 1 ? `One sticker on each pack of ${info.packQty} — Net Qty ${info.packQty} N.` : 'One sticker on each garment — Net Qty 1 N.'}
                  </p>
                  <div className="border-border overflow-x-auto rounded-lg border">
                    <table className="sheet-table w-full min-w-[560px] table-fixed text-sm">
                      <colgroup>
                        <col className="w-[12%]" />
                        <col className="w-[30%]" />
                        <col className="w-[16%]" />
                        <col />
                      </colgroup>
                      <thead className="bg-secondary/60 text-muted-foreground text-[11px] uppercase tracking-wide">
                        <tr>
                          <th className="px-3 py-2 text-left font-semibold">Size</th>
                          <th className="px-3 py-2 text-left font-semibold">Printed as</th>
                          <th className="px-3 py-2 text-left font-semibold">Brand ref.</th>
                          <th className="px-3 py-2 text-left font-semibold">Their barcodes</th>
                        </tr>
                      </thead>
                      <tbody>
                        {l.sizes.map((z) => (
                          <tr key={z.sizeId} className="border-border border-t">
                            <td className="text-foreground px-3 py-2 font-semibold">{z.code}</td>
                            <td className="px-3 py-1.5">
                              <input className="form-input h-8" value={profile.sizes[z.sizeId]?.text ?? z.text} maxLength={40} placeholder="42 cm (CHEST)" onChange={(e) => setSize(z.sizeId, { text: e.target.value })} aria-label={`Size ${z.code} printed as`} />
                            </td>
                            <td className="px-3 py-1.5">
                              <input className="form-input h-8" value={profile.sizes[z.sizeId]?.ref ?? z.ref} maxLength={20} placeholder="L" onChange={(e) => setSize(z.sizeId, { ref: e.target.value })} aria-label={`Size ${z.code} brand ref`} />
                            </td>
                            <td className="truncate px-3 py-2 font-mono text-[12px]" title="Linked for this size: scanning any of these finds it">
                              {z.barcodes?.length ? z.barcodes.join(', ') : <span className="text-muted-foreground font-sans">Not linked yet</span>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </Section>
            )
          })}
        </>
      )}
      {linking && data && (
        <LinkBuyerStickersDialog
          data={data}
          onClose={() => setLinking(false)}
          onLinked={(message) => {
            setLinking(false)
            setNotice(message)
            void reloadBarcodes()
          }}
          onRemoved={(message) => {
            setNotice(message)
            void reloadBarcodes()
          }}
        />
      )}
    </FormFrame>
  )
}
