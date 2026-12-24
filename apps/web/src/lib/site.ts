import { useEffect, useState } from 'react'
import { api } from '@/lib/api'

/**
 * Whether the system the print pages run on is a test system (24 Dec 2026, owner: "print the word TEST on every
 * sticker made outside live"). The API decides (GET /site, services/sticker/site.ts); the print pages ask once,
 * before they draw (components/print/PrintSiteGate), and every sticker then reads it here. Until asked, and on
 * live, it is false: live prints exactly as it always has.
 */
let testSite = false

export const isTestSite = () => testSite

export function setTestSite(value: boolean) {
  testSite = value
}

type SiteInfo = { test: boolean; packCartons: boolean }
let asked: Promise<SiteInfo> | null = null

/** What the API says about this system, asked once a visit. A question that fails is taken as live's answer. */
export function siteInfo(): Promise<SiteInfo> {
  asked ??= api
    .get<{ data: SiteInfo }>('/site')
    .then((r) => ({ test: r.data.test === true, packCartons: r.data.packCartons === true }))
    .catch(() => ({ test: false, packCartons: false }))
  return asked
}

/** Whether Pack cartons is switched on here; false until the API says (live's answer, so nothing appears and goes). */
export function usePackCartons(): boolean {
  const [on, setOn] = useState(false)
  useEffect(() => {
    let gone = false
    void siteInfo().then((s) => {
      if (!gone) setOn(s.packCartons)
    })
    return () => {
      gone = true
    }
  }, [])
  return on
}
