'use client'

import { useEffect, useState } from 'react'
import { api } from '@/lib/api'

/*
 * How much each value of a parameter is used, for "Used most" at the top of a picker (26 Dec 2026). Asked once per
 * parameter while the page is open; nothing when the person may not read it (the picker then shows no Used most).
 */
const asked = new Map<string, Promise<Record<string, number> | null>>()

export function useValueUsage(parameterId: string | null, enabled: boolean): Record<string, number> | null {
  const [usage, setUsage] = useState<Record<string, number> | null>(null)
  useEffect(() => {
    if (!enabled || !parameterId) return
    let live = true
    if (!asked.has(parameterId)) {
      asked.set(
        parameterId,
        api
          .get<{ data: Record<string, number> }>(`/masters/parameter-values/usage?parameterId=${encodeURIComponent(parameterId)}`)
          .then((r) => r.data)
          .catch(() => null),
      )
    }
    void asked.get(parameterId)!.then((u) => live && setUsage(u))
    return () => {
      live = false
    }
  }, [parameterId, enabled])
  return usage
}
