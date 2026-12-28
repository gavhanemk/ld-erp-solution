'use client'

import { useMemo } from 'react'
import QRCode from 'qrcode'
import { isTestSite } from '@/lib/site'

/**
 * A QR code as crisp squares, drawn at whatever size its box is.
 *
 * Built from the module grid rather than an image, so it prints sharp on a
 * thermal label and an inkjet sheet alike, and never waits on a canvas.
 * Error correction M survives a scuffed or slightly creased sticker.
 */
export function QrCode({
  text,
  size = '100%',
  className,
  margin = 1,
}: {
  text: string
  size?: string
  className?: string
  /** The white border, in squares of the code: 1 for a small label, more where there is room (a reader finds it sooner). */
  margin?: number
}) {
  // A sticker made outside live says TEST across the middle of its QR (24 Dec 2026); error correction H scans through it.
  const test = isTestSite()
  const path = useMemo(() => {
    const qr = QRCode.create(text, { errorCorrectionLevel: test ? 'H' : 'M' })
    const n = qr.modules.size
    let d = ''
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (qr.modules.get(x, y)) d += `M${x} ${y}h1v1h-1z`
      }
    }
    return { d, n }
  }, [text, test])
  const pill = { w: path.n * 0.5, h: path.n * 0.2 }

  // A quiet border on every side: one module by default, enough for a scanner, little enough for a 25 mm label.
  const m = margin
  return (
    <svg
      viewBox={`${-m} ${-m} ${path.n + 2 * m} ${path.n + 2 * m}`}
      style={{ width: size, height: size, display: 'block' }}
      className={className}
      shapeRendering="crispEdges"
      role="img"
      aria-label={text}
      data-qr=""
    >
      <rect x={-m} y={-m} width={path.n + 2 * m} height={path.n + 2 * m} fill="#fff" />
      <path d={path.d} fill="#000" />
      {test && (
        <g data-test-mark="">
          <rect x={(path.n - pill.w) / 2} y={(path.n - pill.h) / 2} width={pill.w} height={pill.h} rx={pill.h / 4} fill="#000" stroke="#fff" strokeWidth={0.6} />
          <text
            x={path.n / 2}
            y={path.n / 2}
            textAnchor="middle"
            dominantBaseline="central"
            fill="#fff"
            fontSize={pill.h * 0.72}
            fontWeight={800}
            fontFamily="Arial, Helvetica, sans-serif"
            letterSpacing={pill.h * 0.06}
          >
            TEST
          </text>
        </g>
      )}
    </svg>
  )
}
