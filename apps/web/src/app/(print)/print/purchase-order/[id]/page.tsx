'use client'

import { useCallback, useEffect, useState } from 'react'
import { useParams, useSearchParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { PurchaseOrderDocument, type PurchaseOrderPrint } from '@/components/print/docs/PurchaseOrderDocument'

/**
 * The printed purchase order. The sheet itself is PurchaseOrderDocument (5 Dec
 * 2026), which the order form also draws as its preview before saving; this
 * page fetches the saved order and hands it over.
 */
export default function PrintPurchaseOrder() {
  const { id } = useParams<{ id: string }>()
  const params = useSearchParams()
  const [data, setData] = useState<PurchaseOrderPrint | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ success: boolean; data: PurchaseOrderPrint }>(`/purchase/orders/${id}/print`)
      setData(res.data)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load this order.')
    }
  }, [id])

  useEffect(() => {
    void load()
  }, [load])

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

  /*
   * Layout previews, stamped DO NOT SEND whenever used:
   * `?lines=n` repeats the order's lines to n, `?to=customer` shows the
   * direct-to-customer band, `?charges=1` adds sample charge rows.
   */
  return (
    <PurchaseOrderDocument
      data={data}
      sample={{
        lines: Number(params.get('lines')),
        toCustomer: params.get('to') === 'customer',
        charges: params.get('charges') === '1',
      }}
    />
  )
}
