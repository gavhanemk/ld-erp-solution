'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { INK, MUTED } from '@/components/print/StoreSheet'
import { MaterialIssueDocument, type MaterialIssuePrint } from '@/components/print/docs/MaterialIssueDocument'

/**
 * The printed material issue slip. The sheet itself is MaterialIssueDocument (16 Dec 2026),
 * which the form also draws as its preview before saving; this page fetches
 * the saved document and hands it over.
 */
export default function PrintMaterialIssue() {
  const { id } = useParams<{ id: string }>()
  const [data, setData] = useState<MaterialIssuePrint | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api
      .get<{ data: MaterialIssuePrint }>(`/inventory/requisitions/${id}/print`)
      .then((res) => setData(res.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open that requisition.'))
  }, [id])

  if (error) return <p style={{ padding: 48, color: INK }}>{error}</p>
  if (!data) return <p style={{ padding: 48, color: MUTED }}>Opening the slip…</p>

  return <MaterialIssueDocument data={data} />
}
