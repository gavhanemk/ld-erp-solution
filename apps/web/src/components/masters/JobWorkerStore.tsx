'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { Loader2, Plus, Warehouse } from 'lucide-react'
import { api, apiErrorMessage, type Single } from '@/lib/api'
import { fetchEveryPage } from '@/lib/export'
import { StepInput } from '@/components/ui/StepInput'

interface Store {
  id: string
  code: string
  name: string
  jobWorkerId?: string | null
  distanceKm?: string | number | null
}

/**
 * A job worker's store, on their supplier form (docs/15, D5): the store that
 * stands for their floor, where whatever is sent to them is held until it
 * comes back. Shows the one they have; with none, makes it in one step,
 * named after them, so a job work order always has one place to send to.
 *
 * Nothing here is saved with the supplier: the store is made, or not, by its
 * own button, and is changed afterwards in Masters → Warehouses.
 */
export function JobWorkerStore({ record }: { record: Record<string, unknown> | null }) {
  const supplierId = typeof record?.id === 'string' ? record.id : null
  // As saved, not as ticked on the form now: the server checks the saved tick.
  const savedAsJobWorker = record?.isJobWorker === true
  const uid = useId()
  const [stores, setStores] = useState<Store[] | null>(null)
  const [distance, setDistance] = useState('')
  const [making, setMaking] = useState(false)
  // Set before the request, so a second click while the first is on its way makes nothing.
  const inFlight = useRef(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [made, setMade] = useState<string | null>(null)

  useEffect(() => {
    if (!supplierId) return
    let live = true
    // Stores are few, so every page is read and theirs picked out here: their store past the
    // first page must not look missing, or making one is refused as HAS_STORE (docs/16 §16.5 #7).
    fetchEveryPage<Store>((page) => `/masters/warehouses?limit=200&active=true&page=${page}`)
      .then((r) => live && setStores(r.rows.filter((w) => w.jobWorkerId === supplierId)))
      .catch((err) => live && setProblem(apiErrorMessage(err, 'Could not load the stores. Is the API running?')))
    return () => {
      live = false
    }
  }, [supplierId])

  const make = async () => {
    if (!supplierId || inFlight.current) return
    inFlight.current = true
    setMaking(true)
    setProblem(null)
    try {
      const res = await api.post<Single<Store> & { message?: string }>(`/masters/suppliers/${supplierId}/job-work-store`, {
        distanceKm: distance.trim() === '' ? null : Number(distance),
      })
      setStores((s) => [...(s ?? []), res.data])
      setMade(res.message ?? null)
    } catch (err) {
      setProblem(apiErrorMessage(err, 'Could not create the store. Try again.'))
    } finally {
      inFlight.current = false
      setMaking(false)
    }
  }

  if (!supplierId) {
    return (
      <div className="form-readout text-muted-foreground">
        <Warehouse size={15} />
        Save the supplier first, then create their store here.
      </div>
    )
  }

  if (stores === null) {
    return problem ? (
      <p className="form-help !text-red-400">{problem}</p>
    ) : (
      <div className="form-readout text-muted-foreground">
        <Loader2 size={15} className="animate-spin" />
        Loading their store…
      </div>
    )
  }

  if (stores.length) {
    return (
      <>
        <div className="form-readout flex-col gap-1.5">
          {stores.map((s) => (
            <div key={s.id} className="flex items-start gap-2.5">
              <Warehouse size={15} className="text-muted-foreground mt-0.5 shrink-0" />
              <span>
                <span className="text-foreground font-medium">{s.name}</span>
                <span className="text-muted-foreground font-mono text-xs"> · {s.code}</span>
                <span className="text-muted-foreground text-xs">
                  {' · '}
                  {s.distanceKm == null || s.distanceKm === '' ? 'distance not set' : `${Number(s.distanceKm)} km from our factory`}
                </span>
              </span>
            </div>
          ))}
        </div>
        <p className="form-help">{made ?? 'Goods sent to them go here. Change its name or distance in Masters → Warehouses.'}</p>
      </>
    )
  }

  if (!savedAsJobWorker) {
    return (
      <div className="form-readout text-muted-foreground">
        <Warehouse size={15} />
        Save the supplier with Job Worker ticked: their store is made then.
      </div>
    )
  }

  return (
    <>
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-56">
          <label className="form-label" htmlFor={`${uid}-km`}>
            Distance from our factory (km)
          </label>
          <StepInput
            id={`${uid}-km`}
            decimals
            className="form-input placeholder:text-muted-foreground/60"
            placeholder="e.g. 18"
            value={distance}
            max={5000}
            onValueChange={setDistance}
          />
        </div>
        <button type="button" className="btn-secondary" onClick={() => void make()} aria-busy={making}>
          {making ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}
          Create store
        </button>
      </div>
      {problem ? (
        <p className="form-help !text-red-400">{problem}</p>
      ) : (
        <p className="form-help">
          They have no store yet: it is made as &ldquo;{String(record?.name ?? 'their name')} (job work)&rdquo; on their first
          send, or now with Create store. The distance is for the e-way bill; blank counts as more than 50 km.
        </p>
      )}
    </>
  )
}
