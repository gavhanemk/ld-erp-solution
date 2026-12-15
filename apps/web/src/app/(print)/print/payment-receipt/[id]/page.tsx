'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { INK, MUTED } from '@/components/print/StoreSheet'
import { PaymentReceiptDocument, type PaymentReceiptPrint } from '@/components/print/docs/PaymentReceiptDocument'

/**
 * The printed payment receipt. The sheet itself is PaymentReceiptDocument (15
 * Dec 2026), which the receipt form also draws as its preview before it is
 * recorded; this page fetches the saved receipt and hands it over.
 */
export default function PrintPaymentReceipt() {
  const { id } = useParams<{ id: string }>()
  const [data, setData] = useState<PaymentReceiptPrint | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api
      .get<{ data: PaymentReceiptPrint }>(`/sales/receipts/${id}/print`)
      .then((res) => setData(res.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open that receipt.'))
  }, [id])

  if (error) return <p style={{ padding: 48, color: INK }}>{error}</p>
  if (!data) return <p style={{ padding: 48, color: MUTED }}>Opening the receipt…</p>

  return <PaymentReceiptDocument data={data} />
}
