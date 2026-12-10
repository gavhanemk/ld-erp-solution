'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import {
  SupplierPaymentDocument,
  type SupplierPaymentPayload,
} from '@/components/print/docs/SupplierPaymentDocument'

/**
 * The printed payment voucher of a saved supplier payment, opened from
 * Payments made → Actions → View / Print (owner, 10 Dec 2026). The sheet is
 * the same SupplierPaymentDocument the payment forms preview before saving;
 * this page only fetches the saved payment's payload and hands it over.
 */
export default function SupplierPaymentPrintPage() {
  const params = useParams<{ id: string }>()
  const [data, setData] = useState<SupplierPaymentPayload | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api
      .get<{ data: SupplierPaymentPayload }>(`/purchase/payments/${params.id}/print`)
      .then((r) => setData(r.data))
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load this payment.'))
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

  return <SupplierPaymentDocument data={data} />
}
