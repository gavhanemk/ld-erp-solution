'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { INK } from '@/components/print/doc'
import { SALES_INVOICE_COPIES, SalesInvoiceDocument, type SalesInvoicePrint } from '@/components/print/docs/SalesInvoiceDocument'

/**
 * The printed tax invoice. The sheet itself is SalesInvoiceDocument (15 Dec
 * 2026), which the invoice form also draws as its preview before saving; this
 * page fetches the saved invoice, keeps the copy picker, and hands both over.
 */
export default function PrintSalesInvoice() {
  const { id } = useParams<{ id: string }>()
  const [data, setData] = useState<SalesInvoicePrint | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copy, setCopy] = useState(SALES_INVOICE_COPIES[0])

  useEffect(() => {
    api
      .get<{ data: SalesInvoicePrint }>(`/sales/invoices/${id}/print`)
      .then((res) => setData(res.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open that invoice.'))
  }, [id])

  if (error) return <p style={{ padding: 48, color: INK }}>{error}</p>
  if (!data) return <p style={{ padding: 48, color: INK }}>Opening the invoice…</p>

  return (
    <SalesInvoiceDocument
      data={data}
      copy={copy}
      options={
        <label>
          Copy
          <SmartSelect value={copy} onChange={(e) => setCopy(e.target.value)}>
            {SALES_INVOICE_COPIES.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </SmartSelect>
        </label>
      }
    />
  )
}
