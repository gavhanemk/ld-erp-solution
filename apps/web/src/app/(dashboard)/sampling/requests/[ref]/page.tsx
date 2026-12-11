'use client'

import { Suspense, useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'
import { api, apiErrorMessage } from '@/lib/api'
import { SampleWorkspace } from '@/components/sampling/SampleWorkspace'
import { SAMPLE_RETURN_KEY } from '@/components/sampling/SampleRegister'
import { backTarget, parseStep } from '@/components/sampling/samplingFlow'
import { mergeItems } from '@/components/sampling/specRules'
import { sampleLookups } from '@/components/sampling/sampleLookups'
import type { Lookups, SampleRequest } from '@/components/sampling/types'

/**
 * One sample at its own address (11 Dec 2026): /sampling/requests/SMP-2627-0001,
 * with `?step=` and `&round=` to open it where a list row points. The page
 * loads the request and the sampling lists itself, so a link from anywhere
 * (another tab, another module, a bookmark) opens it.
 */
/** The list this sample was opened from, if the register remembered one. */
function storedReturn() {
  try {
    return sessionStorage.getItem(SAMPLE_RETURN_KEY)
  } catch {
    return null
  }
}

function SamplePage() {
  const router = useRouter()
  const { ref } = useParams<{ ref: string }>()
  const search = useSearchParams()
  const number = decodeURIComponent(ref)
  const [request, setRequest] = useState<SampleRequest | null>(null),
    // The lists already held open the sample at once; fresh ones follow when these are old.
    [lookups, setLookups] = useState<Lookups | null>(() => sampleLookups.held()),
    [error, setError] = useState('')
  useEffect(() => {
    let live = true
    setError('')
    api
      .get<{ data: SampleRequest }>(`/sampling/${encodeURIComponent(number)}`)
      .then((r) => live && setRequest(r.data))
      .catch((e) => live && setError(apiErrorMessage(e, `Could not open ${number}.`)))
    sampleLookups
      .get()
      .then((l) => live && setLookups(l))
      // Lists held from before are still good to work with; with none, the page cannot open.
      .catch((e) => live && !sampleLookups.held() && setError(apiErrorMessage(e, `Could not open ${number}.`)))
    return () => {
      live = false
    }
  }, [number])

  if (error)
    return (
      <div className="glass-card space-y-3 p-5">
        <p role="alert" className="warn-text">
          {error}
        </p>
        <Link href="/sampling/requests" className="btn-secondary w-fit">
          <ArrowLeft size={15} /> Back to Sample Requests
        </Link>
      </div>
    )
  if (!request || !lookups)
    return <p className="text-muted-foreground p-5 text-sm">Loading {number}…</p>
  return (
    <SampleWorkspace
      key={request.id}
      initial={request}
      lookups={lookups}
      initialStep={parseStep(search.get('step'))}
      initialRound={Number(search.get('round')) || null}
      // Back to the list it was opened from, as it was left; to Sample Requests
      // when opened by a link. Never out of the ERP.
      back={() => router.push(backTarget(storedReturn()))}
      // Kept with the page's lists, so a material found or added from one
      // line stays offered after another round or a style change.
      onItemsFound={(found) => {
        const add = (l: Lookups) => ({ ...l, items: mergeItems(l.items, found) })
        sampleLookups.update(add)
        setLookups((l) => (l ? add(l) : l))
      }}
    />
  )
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <SamplePage />
    </Suspense>
  )
}
