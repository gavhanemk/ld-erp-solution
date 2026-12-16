'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { INK, MUTED } from '@/components/print/StoreSheet'
import { SalesOrderDocument, type SalesOrderPrint } from '@/components/print/docs/SalesOrderDocument'

/**
 * The printed order confirmation. The sheet itself is SalesOrderDocument (15
 * Dec 2026), which the order form also draws as its preview before saving;
 * this page fetches the saved order and hands it over.
 */
export default function PrintSalesOrder() {
  const { id } = useParams<{ id: string }>()
  const [data, setData] = useState<SalesOrderPrint | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api
      .get<{ data: SalesOrderPrint }>(`/sales/orders/${id}/print`)
      .then((res) => setData(res.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open that order.'))
  }, [id])

  if (error) return <p style={{ padding: 48, color: INK }}>{error}</p>
  if (!data) return <p style={{ padding: 48, color: MUTED }}>Opening the order…</p>

  return <SalesOrderDocument data={data} />
}
