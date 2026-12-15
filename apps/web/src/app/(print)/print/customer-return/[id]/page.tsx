'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { INK, MUTED } from '@/components/print/StoreSheet'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { CUSTOMER_RETURN_COPIES, CustomerReturnDocument, type CustomerReturnPrint } from '@/components/print/docs/CustomerReturnDocument'

/**
 * The printed challan for a customer's material going back. The sheet itself
 * is CustomerReturnDocument (15 Dec 2026), which the return form also draws as
 * its preview before saving; this page fetches the saved return, keeps the
 * copy picker, and hands both over.
 */
export default function PrintCustomerReturn() {
  const { id } = useParams<{ id: string }>()
  const [data, setData] = useState<CustomerReturnPrint | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copy, setCopy] = useState(CUSTOMER_RETURN_COPIES[0])

  useEffect(() => {
    api
      .get<{ data: CustomerReturnPrint }>(`/inventory/customer-return/${id}/print`)
      .then((res) => setData(res.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open that return.'))
  }, [id])

  if (error) return <p style={{ padding: 48, color: INK }}>{error}</p>
  if (!data) return <p style={{ padding: 48, color: MUTED }}>Opening the challan…</p>

  return (
    <CustomerReturnDocument
      data={data}
      copy={copy}
      options={
        <label>
          Copy
          <SmartSelect value={copy} onChange={(e) => setCopy(e.target.value)}>
            {CUSTOMER_RETURN_COPIES.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </SmartSelect>
        </label>
      }
    />
  )
}
