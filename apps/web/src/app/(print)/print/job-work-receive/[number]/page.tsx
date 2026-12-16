'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { INK, MUTED } from '@/components/print/StoreSheet'
import { JobWorkReceiveDocument, type JobWorkReceivePrint } from '@/components/print/docs/JobWorkReceiveDocument'

/**
 * The printed receive note. The sheet itself is JobWorkReceiveDocument (16
 * Dec 2026), which the receive forms also draw as their preview before
 * saving; this page fetches the saved receive and hands it over with when it
 * was printed.
 */
export default function PrintJobWorkReceive() {
  const { number } = useParams<{ number: string }>()
  const [data, setData] = useState<JobWorkReceivePrint | null>(null)
  const [error, setError] = useState<string | null>(null)
  // When it was printed; read in the browser.
  const [printedAt, setPrintedAt] = useState('')

  useEffect(() => {
    setPrintedAt(new Date().toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }))
    api
      .get<{ data: JobWorkReceivePrint }>(`/inventory/job-work/receipts/receive/${encodeURIComponent(number)}/print`)
      .then((res) => setData(res.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open that receive.'))
  }, [number])

  if (error) return <p style={{ padding: 48, color: INK }}>{error}</p>
  if (!data) return <p style={{ padding: 48, color: MUTED }}>Opening the receive…</p>

  return <JobWorkReceiveDocument data={data} printedAt={printedAt} />
}
