'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { INK, MUTED } from '@/components/print/StoreSheet'
import { StockTransferDocument, type StockTransferPrint } from '@/components/print/docs/StockTransferDocument'

/**
 * The printed stock transfer note. The sheet itself is StockTransferDocument (16 Dec 2026),
 * which the form also draws as its preview before saving; this page fetches
 * the saved document and hands it over.
 */
export default function PrintStockTransfer() {
  const { id } = useParams<{ id: string }>()
  const [data, setData] = useState<StockTransferPrint | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api
      .get<{ data: StockTransferPrint }>(`/inventory/transfers/${id}/print`)
      .then((res) => setData(res.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open that transfer.'))
  }, [id])

  if (error) return <p style={{ padding: 48, color: INK }}>{error}</p>
  if (!data) return <p style={{ padding: 48, color: MUTED }}>Opening the transfer note…</p>

  return <StockTransferDocument data={data} />
}
