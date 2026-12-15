'use client'

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Download, ExternalLink, FileText, Loader2, X } from 'lucide-react'
import { api, apiErrorMessage } from '@/lib/api'

/**
 * A stored file shown inside the ERP (owner, 15 Dec 2026: "user should able to
 * see preview of the file what they uploaded"): a picture full size, a PDF
 * paged through, anything else offered as a download.
 *
 * The file's bytes are fetched on its short-lived link and shown from the
 * browser, so the preview works whether storage hands the file out to view
 * (live) or as a download (the local test copy).
 */

export interface PreviewFile {
  id: string
  fileName: string
  mimeType: string | null
}

const PICTURE = /\.(png|jpe?g|gif|webp|bmp)$/i
const PICTURE_TYPE: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
}
export const isPicture = (f: Pick<PreviewFile, 'fileName' | 'mimeType'>) =>
  Boolean(f.mimeType?.startsWith('image/') && f.mimeType !== 'image/svg+xml') || PICTURE.test(f.fileName)
export const isPdf = (f: Pick<PreviewFile, 'fileName' | 'mimeType'>) =>
  f.mimeType === 'application/pdf' || /\.pdf$/i.test(f.fileName)

/** The file's own type, from its name when storage said only "bytes". */
function typeOf(f: PreviewFile) {
  if (isPdf(f)) return 'application/pdf'
  const ext = f.fileName.split('.').pop()?.toLowerCase() ?? ''
  return PICTURE_TYPE[ext] ?? f.mimeType ?? 'application/octet-stream'
}

/**
 * The file's bytes as a page-local address, fetched once a page visit: the
 * list's thumbnails, the preview and the tech pack's pictures share one fetch.
 */
const held = new Map<string, Promise<string>>()
export function fileUrl(linkBasePath: string, f: PreviewFile): Promise<string> {
  const key = `${linkBasePath}/${f.id}`
  let p = held.get(key)
  if (!p) {
    p = (async () => {
      const res = await api.get<{ data: { url: string } }>(`${linkBasePath}/${f.id}/link`)
      const got = await fetch(res.data.url)
      if (!got.ok) throw new Error(`${f.fileName} could not be read. Try again.`)
      const blob = new Blob([await got.arrayBuffer()], { type: typeOf(f) })
      return URL.createObjectURL(blob)
    })()
    // A failed read is tried afresh next time.
    p.catch(() => held.delete(key))
    held.set(key, p)
  }
  return p
}

/** A picture's small likeness in a file list; nothing for any other file. */
export function FileThumb({ linkBasePath, file }: { linkBasePath: string; file: PreviewFile }) {
  const [src, setSrc] = useState<string | null>(null)
  const picture = isPicture(file)
  useEffect(() => {
    if (!picture) return
    let live = true
    fileUrl(linkBasePath, file)
      .then((u) => live && setSrc(u))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [linkBasePath, file, picture])
  if (!picture) return null
  return src ? (
    <img src={src} alt="" data-file-thumb className="border-border h-9 w-9 shrink-0 rounded border object-cover" />
  ) : (
    <span className="border-border bg-muted h-9 w-9 shrink-0 rounded border" aria-hidden />
  )
}

export function FilePreview({
  linkBasePath,
  file,
  onClose,
}: {
  linkBasePath: string
  file: PreviewFile
  onClose: () => void
}) {
  const [src, setSrc] = useState<string | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    setSrc(null)
    setError('')
    fileUrl(linkBasePath, file)
      .then((u) => live && setSrc(u))
      .catch((e) => live && setError(apiErrorMessage(e, e instanceof Error ? e.message : 'Could not open that file.')))
    return () => {
      live = false
    }
  }, [linkBasePath, file])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose])
  const picture = isPicture(file)
  const pdf = isPdf(file)
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-2 backdrop-blur-sm sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Preview of ${file.fileName}`}
        className="border-border bg-card flex max-h-full w-full max-w-5xl flex-col overflow-hidden rounded-xl border shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="border-border flex flex-wrap items-center gap-2 border-b px-4 py-2.5">
          <p className="min-w-0 flex-1 truncate font-medium" title={file.fileName}>
            {file.fileName}
          </p>
          {src && (
            <>
              <a className="btn-secondary h-8 px-3 text-xs" href={src} download={file.fileName} role="button">
                <Download size={14} /> Download
              </a>
              <button type="button" className="btn-ghost h-8 px-3 text-xs" onClick={() => window.open(src, '_blank', 'noopener')}>
                <ExternalLink size={14} /> Open in a new tab
              </button>
            </>
          )}
          <button type="button" className="btn-ghost h-8 px-3 text-xs" onClick={onClose}>
            <X size={14} /> Close
          </button>
        </div>
        <div className="bg-muted/40 flex min-h-[50vh] flex-1 items-center justify-center overflow-auto">
          {error ? (
            <p role="alert" className="warn-text p-6 text-sm">
              {error}
            </p>
          ) : !src ? (
            <p className="text-muted-foreground flex items-center gap-2 p-6 text-sm">
              <Loader2 size={15} className="animate-spin" /> Opening {file.fileName}…
            </p>
          ) : picture ? (
            <img src={src} alt={file.fileName} data-file-preview className="max-h-[78vh] max-w-full object-contain" />
          ) : pdf ? (
            <iframe src={src} title={file.fileName} data-file-preview className="h-[78vh] w-full bg-white" />
          ) : (
            <div className="space-y-2 p-8 text-center">
              <FileText size={28} className="text-muted-foreground mx-auto" />
              <p className="text-sm">There is no preview for this kind of file. Download it to open it.</p>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}

/**
 * A picture from the Files drawn to a JPEG no wider or taller than `max`
 * pixels, for the tech pack: small enough to keep the PDF light.
 */
export async function pictureForPdf(linkBasePath: string, file: PreviewFile, max = 1400) {
  const src = await fileUrl(linkBasePath, file)
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const i = new Image()
    i.onload = () => resolve(i)
    i.onerror = () => reject(new Error(`${file.fileName} could not be read as a picture.`))
    i.src = src
  })
  const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight))
  const width = Math.max(1, Math.round(img.naturalWidth * scale))
  const height = Math.max(1, Math.round(img.naturalHeight * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('This browser cannot draw pictures for the tech pack.')
  // White under a see-through picture, as it would print.
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(img, 0, 0, width, height)
  return { name: file.fileName, dataUrl: canvas.toDataURL('image/jpeg', 0.85), width, height }
}
