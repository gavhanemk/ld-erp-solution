'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { INK, MUTED } from '@/components/print/StoreSheet'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { CUSTOMER_GRN_COPIES, CustomerGrnDocument, type CustomerGrnPrint } from '@/components/print/docs/CustomerGrnDocument'

/**
 * The printed receipt of a customer's material. The sheet itself is
 * CustomerGrnDocument (16 Dec 2026), which the receipt form also draws as its
 * preview before saving; this page fetches the saved receipt, keeps the copy
 * picker, and hands both over.
 */
export default function PrintCustomerGrn() {
  const { id } = useParams<{ id: string }>()
  const [data, setData] = useState<CustomerGrnPrint | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copy, setCopy] = useState(CUSTOMER_GRN_COPIES[0])

  useEffect(() => {
    api
      .get<{ data: CustomerGrnPrint }>(`/inventory/customer-grn/${id}/print`)
      .then((res) => setData(res.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open that receipt.'))
  }, [id])

  if (error) return <p style={{ padding: 48, color: INK }}>{error}</p>
  if (!data) return <p style={{ padding: 48, color: MUTED }}>Opening the receipt…</p>

  return (
    <CustomerGrnDocument
      data={data}
      copy={copy}
      options={
        <label>
          Copy
          <SmartSelect value={copy} onChange={(e) => setCopy(e.target.value)}>
            {CUSTOMER_GRN_COPIES.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </SmartSelect>
        </label>
      }
    />
  )
}
