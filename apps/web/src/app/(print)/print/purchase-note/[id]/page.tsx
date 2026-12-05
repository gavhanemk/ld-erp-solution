'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { PurchaseNoteDocument, type PurchaseNotePrintData } from '@/components/print/docs/PurchaseNoteDocument'

/**
 * The printed debit note, supplier's credit or debit note, or purchase
 * adjustment. The sheet itself is PurchaseNoteDocument, which the note form's
 * preview also draws (5 Dec 2026); this page only fetches the saved note's
 * payload and hands it over.
 */
export default function PurchaseNotePrintPage() {
  const params = useParams<{ id: string }>()
  const [data, setData] = useState<PurchaseNotePrintData | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api
      .get<{ data: PurchaseNotePrintData }>(`/purchase/notes/${params.id}/print`)
      .then((r) => setData(r.data))
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load this note.'))
  }, [params.id])

  if (error) {
    return (
      <div style={{ maxWidth: '210mm', margin: '40px auto', background: '#fff', padding: '24px' }}>
        <p style={{ margin: 0 }}>{error}</p>
      </div>
    )
  }

  if (!data) {
    return <div style={{ maxWidth: '210mm', margin: '40px auto', color: '#fff', textAlign: 'center' }}>Loading...</div>
  }

  return <PurchaseNoteDocument data={data} />
}
