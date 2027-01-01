'use client'

import { bundleTail, shortBundleNo } from '@ld-erp/shared'
import { code128Bars } from '@/lib/code128'
import { moCustomer } from '@/components/production/moCustomer'
import { QrCode } from '@/components/packages/QrCode'
import { stickerLink } from '@/lib/stickerLink'

/*
 * A bundle's sticker, as printed (moved here from print/bundles on 24 Dec 2026 so the floor's windows show the
 * very sticker that is printed — the owner: "the sticker preview on the screen must match the printed one"):
 * MO0001-B001 large (shortBundleNo in @ld-erp/shared), the QR and barcode of its full code, size, pieces, style,
 * colour, the order and the cutting it came from.
 */

export interface StickerPayload {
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
    /** Bundles split from it (Step 8): B012-A, B012-B. */
    children?: Array<{ code: string }>
    moLine: { color: string; style: { code: string; name: string } }
    /** isOpening: an opening cut record — the pieces were put on the floor as opening stock, not cut in a lay. */
    cuttingOrder: { cutOrderNumber: string; cutDate: string; lotNo: string | null; isOpening?: boolean; madeOutside?: boolean }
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


export type StickerLayout = 'sheet' | 'roll'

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

/** The sticker's own box: the print page's rules, for a preview drawn outside it. */
export const STICKER_FACE_CSS = `.sticker { box-sizing: border-box; overflow: hidden; color: #000; background: #fff; font-family: Inter, system-ui, sans-serif; display: flex; flex-direction: column; justify-content: space-between; }
.roll .sticker { width: 75mm; height: 50mm; padding: 2.5mm 3.5mm; border: 0.2mm dashed #bbb; }`

export function StickerFace({ b, data, layout }: { b: StickerPayload['bundles'][number]; data: StickerPayload; layout: StickerLayout }) {
  const big = layout === 'roll'
  return (
    <div className="sticker">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '2mm' }}>
        <span style={{ fontSize: big ? '7pt' : '5.5pt', color: '#333', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{data.company}</span>
        <span style={{ fontSize: big ? '14pt' : '11pt', fontWeight: 800, letterSpacing: '.01em', whiteSpace: 'nowrap', flex: 'none' }}>{shortBundleNo(b.code)}</span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '1.5mm' }}>
        <div style={{ flex: 'none' }}>
          {/* Two squares of white round it, the box a little larger so the code itself keeps its size (28 Dec 2026). */}
          <QrCode text={stickerLink(data.linkAddress, b.code)} size={big ? '16mm' : '10.7mm'} margin={2} />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <Barcode text={b.code} height={big ? '11mm' : '7mm'} />
          <div style={{ fontSize: big ? '7.5pt' : '6pt', textAlign: 'center', fontFamily: 'ui-monospace, monospace', letterSpacing: '.04em' }}>{b.code}</div>
        </div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '2mm', marginTop: '.6mm' }}>
        <span style={{ fontSize: big ? '16pt' : '12pt', fontWeight: 800, whiteSpace: 'nowrap' }}>{b.size ? `Size ${b.size.code}` : 'No size'}</span>
        {/* What it was cut with (26 Dec 2026, the owner): "Cut: 15 pcs", which never changes, so a sticker never needs
            printing again; what it holds now is read by scanning it. A bundle made for pieces of another size: "Made". */}
        <span style={{ whiteSpace: 'nowrap', fontSize: big ? '14pt' : '11pt', fontWeight: 800 }}>
          {b.parent ? 'Made' : 'Cut'}: {b.qty} pcs
        </span>
      </div>
      {b.parent && (
        <div style={{ fontSize: big ? '8pt' : '6.5pt', fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          Made from {shortBundleNo(b.parent.code)}
          {b.parent.size ? ` (${b.parent.size.code})` : ''}
        </div>
      )}
      {(b.children?.length ?? 0) > 0 && (
        <div style={{ fontSize: big ? '8pt' : '6.5pt', fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          Split into {b.children!.map((c) => bundleTail(c.code)).join(', ')}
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
        {b.cuttingOrder.madeOutside ? `Job work ${day(b.cuttingOrder.cutDate)}` : b.cuttingOrder.isOpening ? `Opening ${day(b.cuttingOrder.cutDate)}` : `${b.cuttingOrder.cutOrderNumber.split('-').pop()} ${day(b.cuttingOrder.cutDate)}`}
        {moCustomer(data.mo) ? ` · ${moCustomer(data.mo)}` : ''}
      </div>
      {/* The fabric lot on its own line, always in full (26 Dec 2026, the owner: it was cut off). */}
      {b.cuttingOrder.lotNo && (
        <div style={{ fontSize: big ? '7pt' : '5.8pt', color: '#333', overflowWrap: 'anywhere' }} data-sticker-lot>
          Lot {b.cuttingOrder.lotNo}
        </div>
      )}
    </div>
  )
}

