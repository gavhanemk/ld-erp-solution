'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { PurchaseBillDocument, type PurchaseBillPrintData } from '@/components/print/docs/PurchaseBillDocument'

/**
 * The printed purchase bill (and expense bill, and cash expense). The sheet
 * itself is PurchaseBillDocument since 5 Dec 2026, so the bill form can draw
 * the very same sheet as a preview before it saves; this page only fetches the
 * saved bill's payload and hands it over.
 */
export default function PurchaseBillPrintPage() {
  const params = useParams<{ id: string }>()
  const [data, setData] = useState<PurchaseBillPrintData | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api
      .get<{ data: PurchaseBillPrintData }>(`/purchase/bills/${params.id}/print`)
      .then((r) => setData(r.data))
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load this bill.'))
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

  return <PurchaseBillDocument data={data} />
}
