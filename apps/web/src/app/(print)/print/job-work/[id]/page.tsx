'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { INK, MUTED } from '@/components/print/StoreSheet'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { JOB_WORK_CHALLAN_COPIES, JobWorkChallanDocument, type JobWorkChallanPrint } from '@/components/print/docs/JobWorkChallanDocument'



/**
 * The printed job work challan. The sheet itself is JobWorkChallanDocument (16
 * Dec 2026), which the Send out form also draws as its preview before saving;
 * this page fetches the saved challan, keeps the copy picker, and hands both
 * over with when it was printed.
 */
export default function PrintJobWorkChallan() {
  const { id } = useParams<{ id: string }>()
  const [data, setData] = useState<JobWorkChallanPrint | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copy, setCopy] = useState(JOB_WORK_CHALLAN_COPIES[0])
  // When it was printed; read in the browser.
  const [printedAt, setPrintedAt] = useState('')

  useEffect(() => {
    setPrintedAt(new Date().toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }))
    api
      .get<{ data: JobWorkChallanPrint }>(`/inventory/job-work/${id}/print`)
      .then((res) => setData(res.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open that challan.'))
  }, [id])

  if (error) return <p style={{ padding: 48, color: INK }}>{error}</p>
  if (!data) return <p style={{ padding: 48, color: MUTED }}>Opening the challan…</p>

  return (
    <JobWorkChallanDocument
      data={data}
      copy={copy}
      printedAt={printedAt}
      options={
        <label>
          Copy
          <SmartSelect value={copy} onChange={(e) => setCopy(e.target.value)}>
            {JOB_WORK_CHALLAN_COPIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </SmartSelect>
        </label>
      }
    />
  )
}
