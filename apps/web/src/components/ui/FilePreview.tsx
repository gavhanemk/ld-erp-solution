'use client'

import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Download, ExternalLink, FileText, Loader2, X } from 'lucide-react'
import { api, apiErrorMessage } from '@/lib/api'
import { useDialogFocus } from '@/lib/keys'
import { useEscape } from '@/lib/useEscape'
import { previewKind, safeType, type StoredFileKind } from './fileKinds'

/**
 * A stored file shown inside the ERP (owner, 15 Dec 2026: "user should able to
 * see preview of the file what they uploaded"): a picture full size, a PDF
 * paged through. Any other kind opens from storage, as it always did.
 *
 * A picture or PDF is fetched on its short-lived link and shown from the
 * browser under a type of our own choosing (fileKinds), so the preview works
 * whether storage hands the file out to view (live) or as a download (the
 * local test copy), and an uploaded web page can never run inside the ERP.
 */

export interface PreviewFile extends StoredFileKind {
  id: string
}

export const isPicture = (f: StoredFileKind) => previewKind(f) === 'picture'

/** The file's short-lived storage link. */
async function storageLink(linkBasePath: string, f: PreviewFile) {
  return (await api.get<{ data: { url: string } }>(`${linkBasePath}/${f.id}/link`)).data.url
}

/** A picture or PDF's bytes as a page-local address, under its safe type; the caller frees it. */
export async function localCopy(linkBasePath: string, f: PreviewFile) {
  const got = await fetch(await storageLink(linkBasePath, f))
  if (!got.ok) throw new Error(`${f.fileName} could not be read. Try again.`)
  return URL.createObjectURL(new Blob([await got.arrayBuffer()], { type: safeType(f) }))
}

/** Opens a file from storage in a new tab, as the Files box always did. */
async function openFromStorage(linkBasePath: string, f: PreviewFile) {
  window.open(await storageLink(linkBasePath, f), '_blank', 'noopener')
}

/**
 * A picture's small likeness in a file list; nothing for any other file.
 * Fetched as the preview is, not drawn from the storage link: storage that
 * forbids its files on another site's page (the local test copy's API)
 * would leave a broken picture. Its copy is freed with it.
 */
export function FileThumb({ linkBasePath, file }: { linkBasePath: string; file: PreviewFile }) {
  const [src, setSrc] = useState<string | null>(null)
  const picture = isPicture(file)
  useEffect(() => {
    if (!picture) return
    let live = true
    let made: string | null = null
    localCopy(linkBasePath, file)
      .then((u) => {
        made = u
        if (live) setSrc(u)
        else URL.revokeObjectURL(u)
      })
      .catch(() => {})
    return () => {
      live = false
      if (made) URL.revokeObjectURL(made)
    }
    // The file's id names it; a new list object for the same file is not a new picture.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkBasePath, file.id, picture])
  if (!picture) return null
  return src ? (
    <img src={src} alt="" loading="lazy" data-file-thumb className="border-border h-9 w-9 shrink-0 rounded border object-cover" />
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
  const kind = previewKind(file)
  const [src, setSrc] = useState<string | null>(null)
  const [error, setError] = useState('')
  const box = useRef<HTMLDivElement>(null)
  // The app's own dialog keys: Escape closes this window only, and Tab stays inside it.
  useEscape(onClose)
  useDialogFocus(box)
  useEffect(() => {
    if (!kind) return
    let live = true
    let made: string | null = null
    setSrc(null)
    setError('')
    localCopy(linkBasePath, file)
      .then((u) => {
        made = u
        if (live) setSrc(u)
        else URL.revokeObjectURL(u)
      })
      .catch((e) => live && setError(apiErrorMessage(e, e instanceof Error ? e.message : 'Could not open that file.')))
    return () => {
      live = false
      // Freed with the window: nothing is kept once it is closed.
      if (made) URL.revokeObjectURL(made)
    }
  }, [linkBasePath, file, kind])
  const fromStorage = () =>
    void openFromStorage(linkBasePath, file).catch((e) => setError(apiErrorMessage(e, 'Could not open that file.')))
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-2 backdrop-blur-sm sm:p-4"
      onClick={onClose}
    >
      <div
        ref={box}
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
          {src ? (
            <>
              <a className="btn-secondary h-8 px-3 text-xs" href={src} download={file.fileName}>
                <Download size={14} /> Download
              </a>
              <button type="button" className="btn-ghost h-8 px-3 text-xs" onClick={() => window.open(src, '_blank', 'noopener')}>
                <ExternalLink size={14} /> Open in a new tab
              </button>
            </>
          ) : (
            (!kind || error) && (
              <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={fromStorage}>
                <Download size={14} /> Download
              </button>
            )
          )}
          <button type="button" className="btn-ghost h-8 px-3 text-xs" onClick={onClose}>
            <X size={14} /> Close
          </button>
        </div>
        <div className="bg-muted/40 flex min-h-[50vh] flex-1 items-center justify-center overflow-auto">
          {error ? (
            <p role="alert" className="warn-text p-6 text-sm">
              {error} Download opens it straight from storage.
            </p>
          ) : !kind ? (
            <div className="space-y-2 p-8 text-center">
              <FileText size={28} className="text-muted-foreground mx-auto" />
              <p className="text-sm">There is no preview for this kind of file. Download it to open it.</p>
            </div>
          ) : !src ? (
            <p className="text-muted-foreground flex items-center gap-2 p-6 text-sm">
              <Loader2 size={15} className="animate-spin" /> Opening {file.fileName}…
            </p>
          ) : kind === 'picture' ? (
            <img src={src} alt={file.fileName} data-file-preview className="max-h-[78vh] max-w-full object-contain" />
          ) : (
            <iframe src={src} title={file.fileName} data-file-preview className="h-[78vh] w-full bg-white" />
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}

/**
 * A picture from the Files drawn to a JPEG no wider or taller than `max`
 * pixels, for the tech pack: small enough to keep the PDF light. Its local
 * copy is freed once drawn.
 */
export async function pictureForPdf(linkBasePath: string, file: PreviewFile, max = 1400) {
  const src = await localCopy(linkBasePath, file)
  try {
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
  } finally {
    URL.revokeObjectURL(src)
  }
}
