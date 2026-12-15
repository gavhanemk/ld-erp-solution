/**
 * Which stored files the ERP shows inside itself, and as what (15 Dec 2026).
 *
 * Only pictures a browser draws and PDFs, decided by the file's name or the
 * type storage recorded — and shown under a type of our own choosing, never
 * the one the uploader's browser sent: an uploaded web page or SVG drawing
 * shown from the ERP's own address could run as the person looking at it.
 * Every other file opens from storage, as it always did. No '@/' imports:
 * the sampling checks run this file in Node.
 */

const PICTURES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
}
const PICTURE_TYPES = new Set(Object.values(PICTURES))

export interface StoredFileKind {
  fileName: string
  mimeType: string | null
}

const extension = (f: StoredFileKind) => (f.fileName.includes('.') ? (f.fileName.split('.').pop() ?? '').toLowerCase() : '')

export type PreviewKind = 'picture' | 'pdf'

/** 'picture', 'pdf', or null for a file the ERP does not show inside itself. */
export function previewKind(f: StoredFileKind): PreviewKind | null {
  const ext = extension(f)
  if (ext === 'pdf') return 'pdf'
  if (ext in PICTURES) return 'picture'
  // A name with no extension at all: what storage recorded, if it is one of ours.
  if (!ext && f.mimeType === 'application/pdf') return 'pdf'
  if (!ext && f.mimeType && PICTURE_TYPES.has(f.mimeType)) return 'picture'
  return null
}

/** The type a shown file is given: a picture's own, or PDF; never the uploader's. */
export function safeType(f: StoredFileKind): string {
  const kind = previewKind(f)
  if (kind === 'pdf') return 'application/pdf'
  if (kind === 'picture') return PICTURES[extension(f)] ?? (f.mimeType && PICTURE_TYPES.has(f.mimeType) ? f.mimeType : 'image/png')
  return 'application/octet-stream'
}
