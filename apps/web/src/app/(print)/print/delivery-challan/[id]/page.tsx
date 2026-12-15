'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { INK, MUTED } from '@/components/print/StoreSheet'
import { DeliveryChallanDocument, type DeliveryChallanPrint } from '@/components/print/docs/DeliveryChallanDocument'

/**
 * The printed delivery challan. The sheet itself is DeliveryChallanDocument
 * (15 Dec 2026), which the challan form also draws as its preview before
 * saving; this page fetches the saved challan and hands it over, with when it
 * was printed.
 */
export default function PrintDeliveryChallan() {
  const { id } = useParams<{ id: string }>()
  const [data, setData] = useState<DeliveryChallanPrint | null>(null)
  const [error, setError] = useState<string | null>(null)
  // When it was printed, as the old ERP put it on every challan; read in the browser.
  const [printedAt, setPrintedAt] = useState('')

  useEffect(() => {
    setPrintedAt(new Date().toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }))
    api
      .get<{ data: DeliveryChallanPrint }>(`/sales/challans/${id}/print`)
      .then((res) => setData(res.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open that challan.'))
  }, [id])

  if (error) return <p style={{ padding: 48, color: INK }}>{error}</p>
  if (!data) return <p style={{ padding: 48, color: MUTED }}>Opening the challan…</p>

  return <DeliveryChallanDocument data={data} printedAt={printedAt} />
}
