'use client'

import { useEffect, useState } from 'react'
import { useParams, useSearchParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { PurchaseEnquiryDocument, type PurchaseEnquiryPrintData } from '@/components/print/docs/PurchaseEnquiryDocument'

/**
 * The printed purchase requisition — what the mill sends a supplier.
 *
 * The sheet itself is PurchaseEnquiryDocument (5 Dec 2026), shared with the
 * preview the enquiry form shows before it saves. This page fetches the
 * payload, and keeps which supplier the copy is addressed to: every supplier
 * asked is offered in the bar above the sheet, and `?quote=<id>` decides only
 * which one it starts on — what the printer icon on a supplier's card does.
 */
export default function PurchaseRequisitionPrintPage() {
  const params = useParams<{ id: string }>()
  const search = useSearchParams()
  const wantedQuote = search.get('quote')

  const [data, setData] = useState<PurchaseEnquiryPrintData | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** Which supplier the To block names. */
  const [picked, setPicked] = useState<string>('')

  useEffect(() => {
    void (async () => {
      try {
        // Every supplier asked, always — the picker offers all of them, and
        // `?quote=` only decides which one it starts on.
        const res = await api.get<{ data: PurchaseEnquiryPrintData }>('/purchase/enquiries/' + params.id + '/print')
        setData(res.data)
        const start = res.data.recipients.find((r) => r.quoteId === wantedQuote) ?? res.data.recipients[0]
        setPicked(start?.quoteId ?? '')
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Could not build the sheet.')
      }
    })()
  }, [params.id, wantedQuote])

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

  return <PurchaseEnquiryDocument data={data} picked={picked} onPick={setPicked} />
}
