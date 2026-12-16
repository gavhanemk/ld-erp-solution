'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { INK, MUTED } from '@/components/print/StoreSheet'
import { QuotationDocument, type QuotationPrint } from '@/components/print/docs/QuotationDocument'

/**
 * The printed quotation. The sheet itself is QuotationDocument (15 Dec 2026),
 * which the quotation form also draws as its preview before saving; this page
 * fetches the saved quotation and hands it over.
 */
export default function PrintQuotation() {
  const { id } = useParams<{ id: string }>()
  const [data, setData] = useState<QuotationPrint | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    api
      .get<{ data: QuotationPrint }>(`/sales/quotations/${id}/print`)
      .then((r) => setData(r.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open that quotation.'))
  }, [id])
  if (error) return <p style={{ padding: 48, color: INK }}>{error}</p>
  if (!data) return <p style={{ padding: 48, color: MUTED }}>Opening the quotation…</p>

  return <QuotationDocument data={data} />
}
