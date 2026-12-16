'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { INK, MUTED } from '@/components/print/StoreSheet'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { PROCESS_TRANSFER_COPIES, ProcessTransferDocument, type ProcessTransferPrint } from '@/components/print/docs/ProcessTransferDocument'

/**
 * The printed process transfer card (to an outside unit, the job-work challan). The sheet itself is ProcessTransferDocument (16 Dec 2026),
 * which the form also draws as its preview before saving; this page fetches
 * the saved document, keeps the copy picker, and hands both over.
 */
export default function PrintTransfer() {
  const { id } = useParams<{ id: string }>()
  const [data, setData] = useState<ProcessTransferPrint | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copy, setCopy] = useState(PROCESS_TRANSFER_COPIES[0])

  useEffect(() => {
    api
      .get<{ data: ProcessTransferPrint }>(`/production/transfers/${id}/print`)
      .then((res) => setData(res.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open that card.'))
  }, [id])

  if (error) return <p style={{ padding: 48, color: INK }}>{error}</p>
  if (!data) return <p style={{ padding: 48, color: MUTED }}>Opening the card…</p>

  return (
    <ProcessTransferDocument
      data={data}
      copy={copy}
      options={
        <label>
          Copy
          <SmartSelect value={copy} onChange={(e) => setCopy(e.target.value)}>
            {PROCESS_TRANSFER_COPIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </SmartSelect>
        </label>
      }
    />
  )
}
