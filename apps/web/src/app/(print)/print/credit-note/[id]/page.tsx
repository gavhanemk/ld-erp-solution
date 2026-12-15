'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { INK, MUTED } from '@/components/print/StoreSheet'
import { CreditNoteDocument, type CreditNotePrint } from '@/components/print/docs/CreditNoteDocument'

/**
 * The printed credit note. The sheet itself is CreditNoteDocument (15 Dec
 * 2026), which the credit note form also draws as its preview before it is
 * issued; this page fetches the saved note and hands it over.
 */
export default function PrintCreditNote() {
  const { id } = useParams<{ id: string }>()
  const [data, setData] = useState<CreditNotePrint | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    api
      .get<{ data: CreditNotePrint }>(`/sales/credit-notes/${id}/print`)
      .then((r) => setData(r.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open that credit note.'))
  }, [id])
  if (error) return <p style={{ padding: 48, color: INK }}>{error}</p>
  if (!data) return <p style={{ padding: 48, color: MUTED }}>Opening the credit note…</p>

  return <CreditNoteDocument data={data} />
}
