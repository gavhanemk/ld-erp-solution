'use client'

import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { api } from '@/lib/api'

/**
 * The code a new style will get, shown while the form is filled in: LDCM,
 * the garment type and the season's year, then the run's next number —
 * LDCM-SH-2706 is the sixth shirt for a 27 season, whatever its brand
 * (12 Dec 2026). The server takes the number when the style is saved, so it
 * is the next free one even if somebody saved a shirt in between.
 */
export function NextStyleCode({
  brandId,
  category,
  season,
  endpoint = '/masters/styles/next-code',
}: {
  brandId?: unknown
  category?: unknown
  season?: unknown
  /** Where to ask. A sample request asks its own, which needs only sampling rights. */
  endpoint?: string
}) {
  const [code, setCode] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const brand = typeof brandId === 'string' ? brandId : ''
  const type = typeof category === 'string' ? category.trim() : ''
  const year = typeof season === 'string' ? season.trim() : ''

  useEffect(() => {
    if (!brand) {
      setCode(null)
      return
    }
    let live = true
    setBusy(true)
    // Typing settles for a moment before asking.
    const t = setTimeout(() => {
      const qs = new URLSearchParams({ brandId: brand, category: type, season: year })
      api
        .get<{ data: { code: string } }>(`${endpoint}?${qs}`)
        .then((r) => live && setCode(r.data.code))
        .catch(() => live && setCode(null))
        .finally(() => live && setBusy(false))
    }, 250)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [brand, type, year, endpoint])

  if (!brand) return <span className="text-muted-foreground text-sm">Pick the brand: the code follows from it</span>
  return (
    <span className="flex items-center gap-2">
      <span className="text-foreground font-mono text-sm font-semibold tracking-wide">{code ?? '…'}</span>
      {busy && <Loader2 size={13} className="text-muted-foreground animate-spin" aria-hidden />}
    </span>
  )
}
