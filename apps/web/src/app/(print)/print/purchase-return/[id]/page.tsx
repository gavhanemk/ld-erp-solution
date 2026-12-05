'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { PurchaseReturnDocument, type PurchaseReturnPrintData } from '@/components/print/docs/PurchaseReturnDocument'

/**
 * The printed return challan, for a saved one. The sheet itself is
 * PurchaseReturnDocument (5 Dec 2026), which the return challan form also
 * draws as its preview before it saves; this page fetches the payload and
 * hands it over.
 */
export default function PurchaseReturnPrintPage() {
  const params = useParams<{ id: string }>()
  const [data, setData] = useState<PurchaseReturnPrintData | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void (async () => {
      try {
        const res = await api.get<{ data: PurchaseReturnPrintData }>('/purchase/returns/' + params.id + '/print')
        setData(res.data)
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Could not build the sheet.')
      }
    })()
  }, [params.id])

  if (error) {
    return (
      <div style={{ maxWidth: '210mm', margin: '40px auto', background: '#fff', padding: '24px' }}>
        <p style={{ margin: 0 }}>{error}</p>
      </div>
    )
  }
  if (!data) {
    return <div style={{ maxWidth: '210mm', margin: '40px auto', color: '#fff', textAlign: 'center' }}>Building the sheet…</div>
  }

  return <PurchaseReturnDocument data={data} />
}
