'use client'

import { Suspense, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { PrintToolbar } from '@/components/print/PrintSheet'
import { code128Bars } from '@/lib/code128'
import { moCustomer } from '@/components/production/moCustomer'
import { QrCode } from '@/components/packages/QrCode'
import { stickerLink } from '@/lib/stickerLink'

interface Payload {
  company: string
  /** Where the QR points (docs/16 R19, R28): <address>/s/<code>; empty, the bare code. */
  linkAddress: string | null
  /** openingRef: the old order reference an opening gave the order (spec 2026-12-15 §6). */
  mo: { moNumber: string; openingRef?: string | null; so: { soNumber: string; customerPORef: string | null; customer: { name: string } } | null }
  /**
   * Asked for and not printed: bundles or cut records no longer there (removed with their order by a
   * take-back), and opening bundles taken back off the floor.
   */
  missing?: { bundles: number; cuttings: number; takenBack: number }
  bundles: Array<{
    id: string
    code: string
    bundleNo: number
    /** Pieces tied into it when it was made. */
    qty: number
    /** Pieces it holds now, anywhere on the floor (not packed or written off). */
    now: number
    size: { code: string } | null
    /** Every piece of it made as one other size (since 12 Nov 2026): the size it was cut in; size is the new one. */
    cutAs?: string | null
    /** Pieces of it made as another size, in it, while the rest keep the size it was cut in. */
    madeAs?: Array<{ size: string; qty: number }>
    /** The bundle it was made from, by a size change at stitching. */
    parent: { code: string; bundleNo: number; size: { code: string } | null } | null
    moLine: { color: string; style: { code: string; name: string } }
    /** isOpening: an opening cut record — the pieces were put on the floor as opening stock, not cut in a lay. */
    cuttingOrder: { cutOrderNumber: string; cutDate: string; lotNo: string | null; isOpening?: boolean }
    /** The batch or bundle reference an opening row came with. */
    oldRef?: string | null
    /** Its plies across the lay, and the rolls they came from, on a lay recorded roll by roll (docs/16 R13). */
    plyFrom: number | null
    plyTo: number | null
    rolls: Array<{ code: string; plies: number }>
    /** Printed before: this is a reprint under the same code (R19). */
    printCount: number
  }>
}

type Layout = 'sheet' | 'roll'

/** The bundle's number as bars a scanner reads, stretched to the sticker's width. */
function Barcode({ text, height }: { text: string; height: string }) {
  const { bars, width } = code128Bars(text)
  return (
    <svg viewBox={`0 0 ${width} 40`} preserveAspectRatio="none" style={{ width: '100%', height, display: 'block' }} aria-label={text} role="img">
      {bars.map((b, i) => (
        <rect key={i} x={b.x} y={0} width={b.w} height={40} fill="#000" />
      ))}
    </svg>
  )
}

const day = (d: string) => new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })
const bNo = (n: number) => `B${String(n).padStart(3, '0')}`
/**
 * The number printed large (24 Dec 2026, the owner): the order's short number and the bundle's, MO0001-B001,
 * unique in the factory; the full code (LDCM-2627-MO0001-B001) stays small under the barcode, and the QR holds it.
 */
const bigNo = (code: string, n: number) => {
  const parts = code.split('-')
  return parts.length >= 2 ? `${parts[parts.length - 2]}-${bNo(n)}` : bNo(n)
}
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

function Sticker({ b, data, layout }: { b: Payload['bundles'][number]; data: Payload; layout: Layout }) {
  const big = layout === 'roll'
  return (
    <div className="sticker">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '2mm' }}>
        <span style={{ fontSize: big ? '7pt' : '5.5pt', color: '#333', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{data.company}</span>
        <span style={{ fontSize: big ? '14pt' : '11pt', fontWeight: 800, letterSpacing: '.01em', whiteSpace: 'nowrap', flex: 'none' }}>{bigNo(b.code, b.bundleNo)}</span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '1.5mm' }}>
        <div style={{ flex: 'none' }}>
          <QrCode text={stickerLink(data.linkAddress, b.code)} size={big ? '15mm' : '10mm'} />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <Barcode text={b.code} height={big ? '11mm' : '7mm'} />
          <div style={{ fontSize: big ? '7.5pt' : '6pt', textAlign: 'center', fontFamily: 'ui-monospace, monospace', letterSpacing: '.04em' }}>{b.code}</div>
        </div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '2mm', marginTop: '.6mm' }}>
        <span style={{ fontSize: big ? '16pt' : '12pt', fontWeight: 800, whiteSpace: 'nowrap' }}>{b.size ? `Size ${b.size.code}` : 'No size'}</span>
        {/* What it holds now; beside it what was cut (or moved into it), when that is different. */}
        <span style={{ whiteSpace: 'nowrap' }}>
          <span style={{ fontSize: big ? '14pt' : '11pt', fontWeight: 800 }}>{b.now} pcs</span>
          {b.now !== b.qty && (
            <span style={{ fontSize: big ? '8pt' : '6.5pt', fontWeight: 600 }}>
              {' '}
              now · {b.qty} {b.parent ? 'made' : 'cut'}
            </span>
          )}
        </span>
      </div>
      {b.parent && (
        <div style={{ fontSize: big ? '8pt' : '6.5pt', fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          Made from {bigNo(b.code, b.parent.bundleNo)}
          {b.parent.size ? ` (${b.parent.size.code})` : ''}
        </div>
      )}
      {/* Its pieces made as another size in it: wholly (the size above is the new one), or some of them. */}
      {(b.cutAs || (b.madeAs?.length ?? 0) > 0) && (
        <div style={{ fontSize: big ? '8pt' : '6.5pt', fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {b.cutAs ? `Cut as ${b.cutAs}` : b.madeAs!.map((m) => `${m.qty} made as ${m.size}`).join(' · ')}
        </div>
      )}
      <div style={{ fontSize: big ? '8pt' : '6.5pt', fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {b.moLine.style.code} · {b.moLine.color}
      </div>
      {/* An opening bundle's own old reference, as its row came with it: small. */}
      {b.oldRef && (
        <div style={{ fontSize: big ? '7pt' : '5.8pt', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>Old ref {b.oldRef}</div>
      )}
      {/* Its plies and the roll they came from (docs/16 R13): one shade per roll. */}
      {b.plyFrom != null && (
        <div style={{ fontSize: big ? '7pt' : '5.8pt', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          Plies {b.plyFrom}–{b.plyTo}
          {b.rolls.length ? ` · ${b.rolls.map((r) => (b.rolls.length > 1 ? `${r.code} (${r.plies})` : r.code)).join(', ')}` : ''}
        </div>
      )}
      <div style={{ fontSize: big ? '7pt' : '5.8pt', color: '#333', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {data.mo.moNumber}
        {data.mo.openingRef ? ` · ${data.mo.openingRef}` : ''} ·{' '}
        {/* Opening stock was put on the floor, not cut in a lay: "Opening" and its date. */}
        {b.cuttingOrder.isOpening ? `Opening ${day(b.cuttingOrder.cutDate)}` : `${b.cuttingOrder.cutOrderNumber.split('-').pop()} ${day(b.cuttingOrder.cutDate)}`}
        {b.cuttingOrder.lotNo ? ` · lot ${b.cuttingOrder.lotNo}` : ''}
        {moCustomer(data.mo) ? ` · ${moCustomer(data.mo)}` : ''}
      </div>
    </div>
  )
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
              <Sticker key={key} b={b} data={data} layout={layout} />
            ))}
          </div>
        ))
      ) : (
        <div className="roll">
          {all.map(({ b, key }) => (
            <Sticker key={key} b={b} data={data} layout={layout} />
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
