'use client'

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  X,
  Paperclip,
  Loader2,
  AlertCircle,
  ExternalLink,
  FileImage,
  FileSpreadsheet,
  FileText,
  File as FileIcon,
  type LucideIcon,
} from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { formatDate } from '@/lib/utils'

/** 440 KB, 2.3 MB: whole kilobytes under a megabyte, one decimal above. */
function sizeText(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** The icon and tint for a file, by its extension: a photo, a PDF, a sheet. */
function kindOf(fileName: string): { Icon: LucideIcon; tint: string; label: string } {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
  if (['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'bmp'].includes(ext))
    return { Icon: FileImage, tint: 'bg-sky-500/10 text-sky-600 dark:text-sky-400', label: 'Image' }
  if (ext === 'pdf') return { Icon: FileText, tint: 'bg-red-500/10 text-red-600 dark:text-red-400', label: 'PDF' }
  if (['xls', 'xlsx', 'csv'].includes(ext))
    return { Icon: FileSpreadsheet, tint: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400', label: 'Sheet' }
  if (['doc', 'docx', 'txt'].includes(ext))
    return { Icon: FileText, tint: 'bg-blue-500/10 text-blue-600 dark:text-blue-400', label: 'Document' }
  return { Icon: FileIcon, tint: 'bg-secondary text-muted-foreground', label: ext ? ext.toUpperCase() : 'File' }
}

interface Attachment {
  id: string
  fileName: string
  sizeBytes: number
  uploadedBy?: { id: string; name: string } | null
  createdAt: string
}

/**
 * What is attached to an order, for the orders that cannot be opened at all.
 *
 * A sent order has no edit screen — the mill's own rule is that a supplier
 * already holding the paper is not to have it change under them — so the
 * form that uploads and lists these files was never reachable once an order
 * left draft. The paperclip count on the row said a file existed and gave no
 * way to see what it was. This opens read-only, off that same count.
 */
export function OrderAttachmentsDialog({
  docId,
  docNumber,
  kind = 'order',
  onClose,
}: {
  docId: string
  docNumber: string
  /**
   * Which document's files these are.
   *
   * Orders and receipts keep their attachments in separate tables behind
   * separate routes, and both have the same problem this dialog was written
   * for: a paperclip on the row saying a file exists, with no way to see it.
   * One dialog, two callers, rather than the same component twice.
   */
  kind?: 'order' | 'receipt'
  onClose: () => void
}) {
  const listPath =
    kind === 'order'
      ? `/purchase/orders/${docId}/attachments`
      : `/purchase/grn/${docId}/attachments`
  const linkBase = kind === 'order' ? '/purchase/attachments' : '/purchase/grn-attachments'

  const [files, setFiles] = useState<Attachment[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [opening, setOpening] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const res = await api.get<{ success: boolean; data: Attachment[] }>(
          listPath
        )
        if (!cancelled) setFiles(res.data)
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof ApiError ? err.message : 'Could not load the files.')
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [listPath])

  const open = async (file: Attachment) => {
    setOpening(file.id)
    try {
      const res = await api.get<{ success: boolean; data: { url: string } }>(
        `${linkBase}/${file.id}/link`
      )
      window.open(res.data.url, '_blank', 'noopener')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not open that file.')
    } finally {
      setOpening(null)
    }
  }

  // Esc closes it, as it does the other dialogs.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const what = kind === 'order' ? 'order' : 'receipt'

  // The house dialog: a header with the icon tile and a line under it, the
  // body, and a footer with its button, as Buyer stickers and the master
  // forms are laid out. Each file a row of its own: what kind of file it is
  // at a glance, its name, its size, who attached it and when, and Open.
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm sm:left-[var(--sidebar-current-width)]"
      onClick={onClose}
    >
      <div
        className="glass-card po-form flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="order-files-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="border-border flex shrink-0 items-start gap-3 border-b px-5 py-3.5">
          <span className="bg-primary/10 text-primary flex h-10 w-10 shrink-0 items-center justify-center rounded-xl">
            <Paperclip size={18} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 id="order-files-title" className="text-foreground text-lg font-semibold">
              Files on {docNumber}
            </h2>
            <p className="text-muted-foreground text-sm">
              {loading || error
                ? `Scans and documents attached to this ${what}`
                : `${files.length} ${files.length === 1 ? 'file' : 'files'} attached to this ${what}`}
            </p>
          </div>
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground"
            onClick={onClose}
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5">
          {loading ? (
            <p className="text-muted-foreground flex items-center gap-2 text-sm">
              <Loader2 size={15} className="animate-spin" /> Loading the files…
            </p>
          ) : error ? (
            <p className="flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-500/5 p-3 text-sm text-red-600 dark:text-red-400">
              <AlertCircle size={15} className="mt-0.5 shrink-0" /> {error}
            </p>
          ) : files.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-6 text-center">
              <span className="bg-secondary text-muted-foreground flex h-11 w-11 items-center justify-center rounded-xl">
                <Paperclip size={18} />
              </span>
              <p className="text-foreground text-sm font-medium">Nothing is attached yet</p>
              <p className="text-muted-foreground text-xs">
                Files are added when the {what} is saved or edited.
              </p>
            </div>
          ) : (
            <ul className="space-y-2">
              {files.map((f) => {
                const { Icon, tint, label } = kindOf(f.fileName)
                const busy = opening === f.id
                return (
                  <li
                    key={f.id}
                    className="border-border bg-card hover:border-primary/40 flex items-center gap-3 rounded-lg border px-3 py-2.5 transition-colors"
                  >
                    <span
                      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${tint}`}
                      title={label}
                    >
                      <Icon size={19} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <button
                        type="button"
                        className="text-foreground hover:text-primary block max-w-full truncate text-left text-sm font-medium disabled:opacity-50"
                        onClick={() => void open(f)}
                        disabled={busy}
                        title={`Open ${f.fileName}`}
                      >
                        {f.fileName}
                      </button>
                      <p className="text-muted-foreground mt-0.5 truncate text-xs">
                        {label} · {sizeText(f.sizeBytes)}
                        {f.uploadedBy?.name ? ` · ${f.uploadedBy.name}` : ''}
                        {f.createdAt ? ` · ${formatDate(f.createdAt)}` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="btn-secondary h-8 shrink-0 gap-1.5 px-3 text-xs"
                      onClick={() => void open(f)}
                      disabled={busy}
                      aria-label={`Open ${f.fileName}`}
                    >
                      {busy ? <Loader2 size={13} className="animate-spin" /> : <ExternalLink size={13} />}
                      Open
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>

        <div className="border-border flex shrink-0 justify-end border-t px-5 py-3">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
