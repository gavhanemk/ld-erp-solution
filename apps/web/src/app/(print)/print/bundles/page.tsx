'use client'

import { Suspense, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { PrintToolbar } from '@/components/print/PrintSheet'
import { StickerFace, type StickerLayout as Layout, type StickerPayload as Payload } from '@/components/production/floor/BundleStickerFace'

const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`

/** What was asked for and is not printed, in plain words; empty when everything asked for prints. */
function notPrinted(m: Payload['missing']): string[] {
  if (!m) return []
  return [
    m.bundles ? `${many(m.bundles, 'bundle', 'bundles')} asked for ${m.bundles === 1 ? 'is' : 'are'} no longer there (taking back an opening entry removes them), so not printed.` : null,
    m.cuttings ? `${many(m.cuttings, 'cutting record', 'cutting records')} asked for ${m.cuttings === 1 ? 'is' : 'are'} no longer there.` : null,
    m.takenBack ? `${many(m.takenBack, 'opening bundle was', 'opening bundles were')} taken back off the floor, so not printed.` : null,
  ].filter((x): x is string => !!x)
}

/**
 * The bundle stickers: one per bundle (or two), each with its number as a
 * barcode — scanned or typed at every desk the bundle passes — and what is in
 * it: size, pieces, style and colour, the order and the cutting it came from.
 * Pieces are what it holds now, with what was cut beside them when that has
 * changed; a bundle made at stitching as another size names the bundle and
 * size it was made from. An opening bundle says "Opening" and its date, its
 * order's old reference and its own. On an A4 sticker sheet of 24 (3 × 8,
 * 70 × 37 mm) or on a label printer, one 75 × 50 mm label a page. What was
 * asked for and is no longer there gets a plain line, never an error.
 */
function Stickers() {
  const params = useSearchParams()
  const moId = params.get('mo') ?? ''
  const cutting = params.get('cutting') ?? ''
  const ids = params.get('ids') ?? ''
  const line = params.get('line') ?? ''
  const [data, setData] = useState<Payload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [layout, setLayout] = useState<Layout>('sheet')
  const [copies, setCopies] = useState(1)
  const marked = useRef(false)

  useEffect(() => {
    if (!moId) {
      setError('Open the stickers from a manufacturing order.')
      return
    }
    const qs = new URLSearchParams()
    if (cutting) qs.set('cutting', cutting)
    if (ids) qs.set('ids', ids)
    if (line) qs.set('line', line)
    api
      .get<{ data: Payload }>(`/production/orders/${moId}/stickers?${qs}`)
      .then((res) => setData(res.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the bundles.'))
  }, [moId, cutting, ids, line])

  // Counted once, when the print box opens: that is a print, opening the page is not.
  // A sticker printed before is a reprint under the same code, kept in the audit log (R19).
  useEffect(() => {
    if (!data?.bundles.length) return
    const mark = () => {
      if (marked.current) return
      marked.current = true
      void api.post('/production/bundles/printed', { ids: data.bundles.map((b) => b.id) }).catch(() => {})
    }
    window.addEventListener('beforeprint', mark)
    return () => window.removeEventListener('beforeprint', mark)
  }, [data])

  if (error) return <p style={{ padding: 48, color: '#fff' }}>{error}</p>
  if (!data) return <p style={{ padding: 48, color: '#ddd' }}>Opening the bundles…</p>
  const gone = notPrinted(data.missing)
  if (!data.bundles.length) {
    return (
      <div style={{ padding: 48, color: '#fff' }}>
        <p>No bundles to print.</p>
        {gone.map((g) => (
          <p key={g}>{g}</p>
        ))}
      </div>
    )
  }

  const all = data.bundles.flatMap((b) => Array.from({ length: copies }, (_, i) => ({ b, key: `${b.id}-${i}` })))
  const sheets: Array<typeof all> = []
  for (let i = 0; i < all.length; i += 24) sheets.push(all.slice(i, i + 24))

  return (
    <>
      <style>{`
        .print-toolbar, .sticker-options {
          display: flex; align-items: center; gap: 14px; flex-wrap: wrap;
          max-width: 210mm; margin: 0 auto 12px; padding: 8px 12px;
          background: #fff; border-radius: 6px; font: 13px Inter, system-ui, sans-serif; color: #1f2b3d;
        }
        .print-toolbar .tb-hint { color: #5a6880; font-size: 12px; margin-right: auto; }
        .print-toolbar .tb-btn {
          display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px;
          border: 1px solid #aebfd6; border-radius: 6px; background: #fff; color: #173a6c;
          font-size: 13px; font-weight: 600; text-decoration: none; cursor: pointer;
        }
        .print-toolbar .tb-primary { background: #173a6c; border-color: #173a6c; color: #fff; }
        .sticker-options select { padding: 5px 8px; border: 1px solid #aebfd6; border-radius: 6px; font: inherit; }
        .sticker-options label { display: inline-flex; align-items: center; gap: 6px; }
        .sticker { box-sizing: border-box; overflow: hidden; color: #000; background: #fff; font-family: Inter, system-ui, sans-serif;
                   display: flex; flex-direction: column; justify-content: space-between; }
        .sheet { width: 210mm; height: 296mm; margin: 0 auto 12px; background: #fff; display: grid;
                 grid-template-columns: repeat(3, 70mm); grid-auto-rows: 37mm; }
        .sheet .sticker { padding: 2mm 3mm; border: 0.2mm dashed #bbb; }
        .roll { display: flex; flex-direction: column; align-items: center; gap: 8px; }
        .roll .sticker { width: 75mm; height: 50mm; padding: 2.5mm 3.5mm; border: 0.2mm dashed #bbb; }
        @media print {
          .no-print { display: none !important; }
          html, body { background: #fff !important; }
          .sheet { margin: 0; break-after: page; }
          .sheet .sticker { border: 0; }
          .roll { gap: 0; }
          .roll .sticker { border: 0; break-after: page; }
          .sticker, .sticker * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        }
        @page { size: ${layout === 'roll' ? '75mm 50mm' : 'A4'}; margin: 0; }
      `}</style>
      <PrintToolbar backHref="/production/orders" backLabel="Production" copies={1} fileName={`${data.mo.moNumber} bundles`} />
      <div className="no-print sticker-options">
        <label>
          Stickers on
          <select value={layout} onChange={(e) => setLayout(e.target.value as Layout)}>
            <option value="sheet">A4 sheet, 24 a page (70 × 37 mm)</option>
            <option value="roll">Label printer, 75 × 50 mm</option>
          </select>
        </label>
        <label>
          Per bundle
          <select value={copies} onChange={(e) => setCopies(Number(e.target.value))}>
            <option value={1}>One</option>
            <option value={2}>Two</option>
          </select>
        </label>
        <span style={{ color: '#5a6880', fontSize: 12 }}>
          {many(data.bundles.length, 'bundle', 'bundles')} of {data.mo.moNumber}
          {data.mo.openingRef ? ` (old ref ${data.mo.openingRef})` : ''} · {many(all.length, 'sticker', 'stickers')}
        </span>
        {gone.map((g) => (
          <span key={g} style={{ color: '#173a6c', fontSize: 12, flexBasis: '100%' }}>
            {g}
          </span>
        ))}
      </div>
      {layout === 'sheet' ? (
        sheets.map((page, i) => (
          <div key={i} className="sheet">
            {page.map(({ b, key }) => (
              <StickerFace key={key} b={b} data={data} layout={layout} />
            ))}
          </div>
        ))
      ) : (
        <div className="roll">
          {all.map(({ b, key }) => (
            <StickerFace key={key} b={b} data={data} layout={layout} />
          ))}
        </div>
      )}
    </>
  )
}

export default function PrintBundles() {
  return (
    <Suspense fallback={<p style={{ padding: 48, color: '#ddd' }}>Opening the bundles…</p>}>
      <Stickers />
    </Suspense>
  )
}
