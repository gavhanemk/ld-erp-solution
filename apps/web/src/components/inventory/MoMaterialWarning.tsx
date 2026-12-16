'use client'

import { useEffect, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { api } from '@/lib/api'
import { formatDate } from '@/lib/utils'

/*
 * An MO's material can leave two ways: issued to its departments on a
 * requisition, or sent to a job worker on Send out. Either screen warns when the
 * other has already sent the same item for the same MO (owner, 15 Dec 2026) —
 * the same fabric going out both ways is sent twice. A warning only.
 */

export interface MoMaterialOut {
  itemId: string
  name: string
  unit: string
  requisitions: Array<{ number: string; qty: number; on: string }>
  challans: Array<{ number: string; qty: number; on: string; jobWorker: string }>
}

const fmt = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 })

/** What of an MO's material already went out, for these items (GET /inventory/job-work/mo-material). */
export function useMoMaterialOut(moId: string | null | undefined, itemIds: string[]) {
  const ids = [...new Set(itemIds.filter(Boolean))].sort().join(',')
  const key = moId && ids ? `${moId}|${ids}` : ''
  const [data, setData] = useState<MoMaterialOut[]>([])
  useEffect(() => {
    if (!key) {
      setData([])
      return
    }
    let alive = true
    const [mo, items] = key.split('|')
    api
      .get<{ data: MoMaterialOut[] }>(`/inventory/job-work/mo-material?moId=${encodeURIComponent(mo)}&itemIds=${encodeURIComponent(items)}`, { fresh: true })
      .then((r) => alive && setData(r.data))
      .catch(() => alive && setData([]))
    return () => {
      alive = false
    }
  }, [key])
  return data
}

/** One item's other way out, in words: "120 m on MR-2627-0034 (12 Dec 2026)". */
export function otherWayOut(x: MoMaterialOut, about: 'requisition' | 'jobWork') {
  const parts =
    about === 'requisition'
      ? x.requisitions.map((r) => `${fmt(r.qty)} ${x.unit} on ${r.number} (${formatDate(r.on)})`)
      : x.challans.map((c) => `${fmt(c.qty)} ${x.unit} to ${c.jobWorker} on ${c.number} (${formatDate(c.on)})`)
  return parts.length > 3 ? `${parts.slice(0, 3).join(', ')} and ${parts.length - 3} more` : parts.join(', ')
}

/**
 * The warning. `about`: what to warn of — on Send out, what went on a
 * requisition; on a requisition's issue, what went to a job worker.
 */
export function MoMaterialWarning({ moNumber, out, about }: { moNumber: string; out: MoMaterialOut[]; about: 'requisition' | 'jobWork' }) {
  const rows = out.filter((x) => (about === 'requisition' ? x.requisitions.length : x.challans.length))
  if (!rows.length) return null
  return (
    <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm" role="alert">
      <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-600" />
      <div className="min-w-0">
        <p className="font-medium text-foreground">
          {about === 'requisition' ? `Already issued to ${moNumber} on a requisition` : `Already sent to a job worker for ${moNumber}`}
        </p>
        <ul className="mt-0.5 space-y-0.5 text-xs text-foreground">
          {rows.map((x) => (
            <li key={x.itemId}>
              <span className="font-medium">{x.name}</span>: {otherWayOut(x, about)}
            </li>
          ))}
        </ul>
        <p className="mt-1 text-xs text-muted-foreground">
          {about === 'requisition'
            ? 'Sending it out as well may send the same material twice. Check with the store before sending.'
            : 'Issuing it as well may send the same material twice. Check before issuing.'}
        </p>
      </div>
    </div>
  )
}
