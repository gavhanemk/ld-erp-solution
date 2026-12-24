'use client'

import { useEffect, useState } from 'react'
import { api } from '@/lib/api'
import { setTestSite } from '@/lib/site'

/**
 * Asks the API, once, whether this is a test system, before any print page draws (24 Dec 2026): then every sticker
 * says TEST on a test system and nothing changes on live. A page whose question fails (not signed in, say) draws as
 * live would, with no TEST: its links still come from the API, which never hands a test system live's address.
 */
export function PrintSiteGate({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let gone = false
    api
      .get<{ data: { test: boolean } }>('/site')
      .then((r) => setTestSite(r.data.test === true))
      .catch(() => setTestSite(false))
      .finally(() => {
        if (!gone) setReady(true)
      })
    return () => {
      gone = true
    }
  }, [])
  if (!ready) return <p style={{ padding: 48, color: '#ddd', fontFamily: 'system-ui, sans-serif' }}>Opening…</p>
  return <>{children}</>
}
