'use client'

import { Suspense, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { INK, MUTED } from '@/components/print/StoreSheet'
import { PackingListDocument, type PackingListPayload } from '@/components/print/docs/PackingListDocument'

/**
 * The printed packing list (barcodes Phase 4): ?id= an issued one, as it was at
 * dispatch; ?soId= (or ?moId=) the order's draft, its cartons not yet dispatched.
 */
export default function PrintPackingListPage() {
  return (
    <Suspense fallback={null}>
      <PrintPackingList />
    </Suspense>
  )
}

function PrintPackingList() {
  const params = useSearchParams()
  const id = params.get('id')
  const soId = params.get('soId')
  const moId = params.get('moId')
  const [data, setData] = useState<PackingListPayload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [printedAt, setPrintedAt] = useState('')

  useEffect(() => {
    setPrintedAt(new Date().toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }))
    const url = id
      ? `/fg-cartons/packing-lists/${encodeURIComponent(id)}`
      : soId
        ? `/fg-cartons/packing-list?soId=${encodeURIComponent(soId)}`
        : moId
          ? `/fg-cartons/packing-list?moId=${encodeURIComponent(moId)}`
          : null
    if (!url) return setError('Choose the packing list to print.')
    api
      .get<{ data: PackingListPayload }>(url)
      .then((res) => setData(res.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open that packing list.'))
  }, [id, soId, moId])

  if (error) return <p style={{ padding: 48, color: INK }}>{error}</p>
  if (!data) return <p style={{ padding: 48, color: MUTED }}>Opening the packing list…</p>
  if (!data.list.cartons.length && !data.list.loose.length)
    return <p style={{ padding: 48, color: INK }}>Nothing packed for this order is waiting to be dispatched.</p>

  return <PackingListDocument data={data} printedAt={printedAt} />
}
