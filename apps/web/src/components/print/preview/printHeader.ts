'use client'

import { useEffect, useState } from 'react'
import { api, ApiError } from '@/lib/api'

/**
 * The letterhead and template wording a document prints with — what every
 * print endpoint spreads into its payload (`...header`), served on its own at
 * /print-header/:docType for the preview a form shows before it saves (every
 * module's, 15 Dec 2026). Same row, same defaults, so the preview's company
 * block, title, terms and footer are the printed sheet's.
 */
export interface PrintHeader {
  company: Record<string, string | null>
  template: {
    docType: string
    title: string
    termsText: string | null
    declaration: string | null
    footerNote: string | null
    showHsn: boolean
    showAmountInWords: boolean
    showBankDetails: boolean
    showSignature: boolean
    copies: string[]
  }
  /** The purchase enquiry's Bill To, from Settings → Documents. Sent for ENQ only. */
  billTo?: { name: string; address: string; gstin: string | null }
}

/**
 * Which letterhead a document reads — the code of the series it prints under:
 * 'PO', 'GRN', 'INV', 'SO'… The server serves only the codes it knows, each to
 * somebody who may view its module (PREVIEW_DOC_MODULE in printHeader.routes).
 */
export type PreviewDocType = string

/** The purchase documents' codes, as the purchase forms name them (5 Dec 2026). */
export type PurchaseDocType = PreviewDocType

/**
 * What a document not yet saved shows where its number goes. The number is
 * given by the existing series when Confirm & Save writes it, never before:
 * two people previewing at once would otherwise be shown the same one.
 */
export const PREVIEW_NUMBER = 'Assigned on save'

// One request a letterhead a session: it changes only in Settings, and a
// second preview of the same form should open at once.
const cache = new Map<string, Promise<PrintHeader>>()

export function loadPrintHeader(docType: PreviewDocType): Promise<PrintHeader> {
  const key = String(docType).toUpperCase()
  let p = cache.get(key)
  if (!p) {
    p = api
      .get<{ success: boolean; data: PrintHeader }>(`/print-header/${encodeURIComponent(key)}`)
      .then((res) => res.data)
    // A failure is not kept, so Retry asks again.
    p.catch(() => cache.delete(key))
    cache.set(key, p)
  }
  return p
}

/** The letterhead for `docType`, loading; `retry` after an error. */
export function usePrintHeader(docType: PreviewDocType | null) {
  const [header, setHeader] = useState<PrintHeader | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!docType) return
    let live = true
    setError(null)
    loadPrintHeader(docType)
      .then((h) => {
        if (live) setHeader(h)
      })
      .catch((err) => {
        if (live) setError(err instanceof ApiError ? err.message : 'Could not load the letterhead for the preview.')
      })
    return () => {
      live = false
    }
  }, [docType, attempt])

  return { header, error, retry: () => setAttempt((n) => n + 1) }
}
