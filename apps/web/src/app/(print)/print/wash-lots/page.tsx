'use client'

import { Suspense, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { PrintToolbar } from '@/components/print/PrintSheet'
import { code128Bars } from '@/lib/code128'
import { QrCode } from '@/components/packages/QrCode'
import { stickerLink } from '@/lib/stickerLink'

interface Payload {
  company: string
  /** Where the QR points (docs/16 R28): <address>/s/<code>; empty, the bare code. */
  linkAddress: string | null
  lots: Array<{
    id: string
    code: string
    moNumber: string
    step: string
    unit: string | null
    recipe: string | null
    startedAt: string
    bundles: Array<{ code: string; in: number }>
    pieces: number
    printCount: number
  }>
}

function Barcode({ text }: { text: string }) {
  const { bars, width } = code128Bars(text)
  return (
    <svg viewBox={`0 0 ${width} 40`} preserveAspectRatio="none" style={{ width: '100%', height: '9mm', display: 'block' }} aria-label={text} role="img">
      {bars.map((b, i) => (
        <rect key={i} x={b.x} y={0} width={b.w} height={40} fill="#000" />
      ))}
    </svg>
  )
}

const day = (d: string) => new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })
/** LDC-2627-0192-B013 → B013. */
const short = (code: string) => code.split('-').pop() ?? code

/**
 * The wash lot tag (docs/16 §8.8): its code as a QR with the sticker link and
 * as bars, the order, the washing step or unit, the recipe, and the bundles
 * that went in with their pieces. One 75 × 50 mm label a lot, on synthetic
 * stock for the wash (the print settings' notes say which).
 */
function Tags() {
  const params = useSearchParams()
  const ids = params.get('ids') ?? ''
  const [data, setData] = useState<Payload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const marked = useRef(false)

  useEffect(() => {
    if (!ids) {
      setError('Open the tag from a wash lot.')
      return
    }
    api
      .get<{ data: Payload }>(`/production/wash-lots/print?ids=${encodeURIComponent(ids)}`)
      .then((res) => setData(res.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the wash lots.'))
  }, [ids])

  // Counted once, when the print box opens; a reprint keeps the code and is in the audit log.
  useEffect(() => {
    if (!data?.lots.length) return
    const mark = () => {
      if (marked.current) return
      marked.current = true
      void api.post('/production/wash-lots/printed', { ids: data.lots.map((l) => l.id) }).catch(() => {})
    }
    window.addEventListener('beforeprint', mark)
    return () => window.removeEventListener('beforeprint', mark)
  }, [data])

  if (error) return <p style={{ padding: 48, color: '#fff' }}>{error}</p>
  if (!data) return <p style={{ padding: 48, color: '#ddd' }}>Opening the wash lots…</p>

  return (
    <>
      <style>{`
        .print-toolbar { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; max-width: 210mm; margin: 0 auto 12px; padding: 8px 12px;
          background: #fff; border-radius: 6px; font: 13px Inter, system-ui, sans-serif; color: #1f2b3d; }
        .print-toolbar .tb-hint { color: #5a6880; font-size: 12px; margin-right: auto; }
        .print-toolbar .tb-btn { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border: 1px solid #aebfd6; border-radius: 6px;
          background: #fff; color: #173a6c; font-size: 13px; font-weight: 600; text-decoration: none; cursor: pointer; }
        .print-toolbar .tb-primary { background: #173a6c; border-color: #173a6c; color: #fff; }
        .tags { display: flex; flex-direction: column; align-items: center; gap: 8px; }
        .tag { box-sizing: border-box; width: 75mm; height: 50mm; padding: 2.5mm 3.5mm; border: 0.2mm dashed #bbb; overflow: hidden; color: #000; background: #fff;
          font-family: Inter, system-ui, sans-serif; display: flex; flex-direction: column; justify-content: space-between; }
        @media print {
          .no-print { display: none !important; }
          html, body { background: #fff !important; }
          .tags { gap: 0; }
          .tag { border: 0; break-after: page; }
          .tag, .tag * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        }
        @page { size: 75mm 50mm; margin: 0; }
      `}</style>
      <PrintToolbar backHref="/production/orders" backLabel="Production" copies={1} fileName={data.lots.map((l) => l.code).join(' ')} />
      <div className="tags">
        {data.lots.map((l) => (
          <div key={l.id} className="tag" data-wash-tag={l.code}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '2mm' }}>
              <span style={{ fontSize: '7.5pt', color: '#333', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{data.company}</span>
              <span style={{ fontSize: '8pt', fontWeight: 700 }}>WASH LOT</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '2mm' }}>
              <QrCode text={stickerLink(data.linkAddress, l.code)} size="15mm" />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: '14pt', fontWeight: 800, fontFamily: 'ui-monospace, monospace' }}>{l.code}</div>
                <Barcode text={l.code} />
              </div>
            </div>
            <div style={{ fontSize: '8pt', fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {l.moNumber} · {l.step}
              {l.unit ? ` · ${l.unit}` : ''} · {day(l.startedAt)}
            </div>
            {l.recipe && <div style={{ fontSize: '7.5pt', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>Recipe: {l.recipe}</div>}
            <div style={{ fontSize: '7pt', lineHeight: 1.25, maxHeight: '9mm', overflow: 'hidden' }}>
              <b>
                {l.bundles.length} bundles · {l.pieces} pcs:
              </b>{' '}
              {l.bundles.map((b) => `${short(b.code)} ${b.in}`).join(' · ')}
            </div>
          </div>
        ))}
      </div>
    </>
  )
}

export default function PrintWashLots() {
  return (
    <Suspense fallback={<p style={{ padding: 48, color: '#ddd' }}>Opening the wash lots…</p>}>
      <Tags />
    </Suspense>
  )
}
