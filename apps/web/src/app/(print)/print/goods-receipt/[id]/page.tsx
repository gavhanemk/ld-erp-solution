'use client'

import { useCallback, useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { GoodsReceiptDocument, type GoodsReceiptPayload } from '@/components/print/docs/GoodsReceiptDocument'

/**
 * The printed goods receipt note, for a receipt on the books.
 *
 * The sheet itself is GoodsReceiptDocument (components/print/docs), shared
 * with the preview Receive goods shows before it saves (5 Dec 2026); this page
 * only fetches the payload and draws it.
 */
export default function PrintGoodsReceipt() {
  const { id } = useParams<{ id: string }>()
  const [data, setData] = useState<GoodsReceiptPayload | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ data: GoodsReceiptPayload }>(`/purchase/grn/${id}/print`)
      setData(res.data)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not open that goods receipt.')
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
    return <div style={{ maxWidth: '210mm', margin: '40px auto', color: '#fff', textAlign: 'center' }}>Opening the receipt…</div>
  }

  return <GoodsReceiptDocument data={data} />
}
