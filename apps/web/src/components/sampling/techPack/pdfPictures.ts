'use client'
import { createElement } from 'react'
import { WashSymbol } from '@/components/packages/WashCare'
import type { TechPackPicture } from '../techPack'

/**
 * Pictures the tech pack's PDF draws that are not files of the sample
 * (stage 2, 15 Dec 2026): the company's logo and the care label's wash-care
 * symbols, drawn to PNG in the browser. One that cannot be drawn is left out
 * of the PDF, never in the way of making it.
 */

async function drawn(src: string, name: string, max: number): Promise<TechPackPicture> {
  const img = new Image()
  img.src = src
  await img.decode()
  const scale = Math.min(1, max / Math.max(img.naturalWidth || max, img.naturalHeight || max))
  const width = Math.max(1, Math.round((img.naturalWidth || max) * scale))
  const height = Math.max(1, Math.round((img.naturalHeight || max) * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('No canvas')
  ctx.drawImage(img, 0, 0, width, height)
  return { name, dataUrl: canvas.toDataURL('image/png'), width, height }
}

/** The logo from its address; null when there is none or the browser may not read it. */
export async function logoPicture(url: string | null | undefined): Promise<TechPackPicture | null> {
  if (!url) return null
  try {
    // A host that never answers is given up on: the PDF is made without the logo.
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) })
    if (!res.ok) return null
    const blobUrl = URL.createObjectURL(await res.blob())
    try {
      return await drawn(blobUrl, 'logo', 600)
    } finally {
      URL.revokeObjectURL(blobUrl)
    }
  } catch {
    return null
  }
}

/** Each wash-care symbol as a picture, by its key; one that cannot be drawn is left out. */
export async function washSymbolPictures(keys: string[]): Promise<Record<string, TechPackPicture>> {
  const out: Record<string, TechPackPicture> = {}
  if (!keys.length) return out
  // Loaded only when a PDF is made, not with the sample page.
  const { renderToStaticMarkup } = await import('react-dom/server')
  for (const key of keys) {
    try {
      const svg = renderToStaticMarkup(createElement(WashSymbol, { symbol: key, size: '96' })).replace(
        '<svg',
        '<svg xmlns="http://www.w3.org/2000/svg"'
      )
      if (!svg.includes('<svg')) continue
      out[key] = await drawn(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, key, 96)
    } catch {
      // Left out of the PDF; the wash care is still printed in words.
    }
  }
  return out
}
