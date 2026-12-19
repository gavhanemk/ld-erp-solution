'use client'

import { use, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { AlertTriangle, CheckCircle2, ClipboardList, Loader2 } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { mobileToken } from '@/lib/mobileIssueToken'
import { itemShade, type ShadeFields } from '@/lib/items'
import { ScanIssue } from '@/components/packages/ScanIssue'
import { PickList } from '@/components/packages/PickList'
import { qtyText } from '@/components/packages/packageTypes'

interface Line {
  id: string
  requestedQty: number | string
  issuedQty: number | string
  item: ShadeFields & { id: string; code: string; name: string; uom: { symbol: string } }
  warehouse: { id: string; name: string }
  ownership: 'OWNED' | 'CUSTOMER_OWNED'
  ownerCustomer: { id: string; name: string } | null
}
interface Mr {
  mrNumber: string
  department: { name: string }
  mo: { moNumber: string } | null
  so: { soNumber: string; customer: { name: string } } | null
  closedAt: string | null
  lines: Line[]
}

const owedOf = (l: Line) => Math.max(0, Math.round((Number(l.requestedQty) - Number(l.issuedQty)) * 1000) / 1000)

/**
 * "Scan using Mobile" (18 Dec 2026): the page a phone lands on from the QR on
 * the Material Requisition window. No sidebar, no login form — the link
 * itself is the sign-in, for the one requisition it was made for
 * (middleware/auth.ts `mobileIssueMrId`, checked on every call this page
 * makes). Scanning and issuing is the exact `ScanIssue` the desk uses: the
 * same FIFO, stock and ownership checks, the same stock ledger, just reached
 * from a phone's own camera instead of typing at a desk with none.
 */
export default function MobileIssuePage({ params }: { params: Promise<{ mrId: string }> }) {
  const { mrId } = use(params)
  const search = useSearchParams()
  const code = search.get('s')
  const [ready, setReady] = useState(false)
  const [mr, setMr] = useState<Mr | null>(null)
  const [error, setError] = useState<string | null>(null)
  // The last issue's words, kept for when it was the one that finished the requisition.
  const [notice, setNotice] = useState<string | null>(null)
  // A packet picked from the list under "Sticker won't scan?": read as if scanned.
  const [pick, setPick] = useState<{ code: string; n: number } | null>(null)
  // Bumped after each issue, so the list shows what is left in each packet.
  const [refresh, setRefresh] = useState(0)

  // The QR's short code, traded for the real session token — this one call needs none itself.
  // The code is spent the moment it is redeemed, so a reload of this same tab
  // (the phone locking, the browser backgrounding it) must not send it again;
  // the token already kept from the first exchange is reused instead.
  useEffect(() => {
    if (!code || mobileToken.get()) {
      setReady(true)
      return
    }
    api
      .get<{ data: { token: string } }>(`/mobile-session/${mrId}/${encodeURIComponent(code)}`)
      .then((r) => mobileToken.set(r.data.token))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'This phone session has expired. Go back to the desk and press Scan using Mobile again.'))
      .finally(() => setReady(true))
  }, [code, mrId])

  const read = () =>
    api
      .get<{ data: Mr }>(`/inventory/requisitions/${mrId}`, { fresh: true, token: mobileToken.get() })
      .then((r) => setMr(r.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'This link could not be opened. Ask at the desk for a new QR.'))

  useEffect(() => {
    if (!ready || error) return
    if (!mobileToken.get()) {
      setError('This link is missing its sign-in — scan the QR on the Material Requisition window again.')
      return
    }
    void read()
    // Only once the code (if any) has been traded for a token.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, mrId])

  if (!ready || (!error && !mr)) {
    return (
      <p className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
        <Loader2 size={16} className="animate-spin" /> Opening the requisition…
      </p>
    )
  }

  if (error && !mr) {
    return (
      <div className="flex items-start gap-2.5 rounded-lg border border-red-500/30 bg-red-500/10 px-3.5 py-3 text-sm text-foreground">
        <AlertTriangle size={17} className="mt-0.5 shrink-0 text-red-500" />
        {error}
      </div>
    )
  }

  const owed = mr!.lines.filter((l) => owedOf(l) > 0)
  const done = mr!.closedAt || owed.length === 0

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2.5 rounded-xl border border-border bg-card px-3.5 py-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-primary/20 bg-primary/10">
          <ClipboardList size={18} className="text-primary" />
        </span>
        <div className="min-w-0">
          <p className="truncate text-base font-bold text-foreground">{mr!.mrNumber}</p>
          <p className="truncate text-xs text-muted-foreground">
            {mr!.department.name}
            {mr!.mo ? ` · ${mr!.mo.moNumber}` : ''}
            {mr!.so ? ` · ${mr!.so.customer.name}` : ''}
          </p>
        </div>
      </div>

      {done ? (
        <div className="flex items-start gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4">
          <CheckCircle2 size={28} className="mt-0.5 shrink-0 text-emerald-600" />
          <div className="min-w-0">
            <p className="text-lg font-bold text-foreground">{mr!.closedAt ? `${mr!.mrNumber} is closed` : 'All issued'}</p>
            {!mr!.closedAt && <p className="text-sm text-foreground">Everything on {mr!.mrNumber} has been handed over.</p>}
            {notice && <p className="mt-1 text-xs text-muted-foreground">{notice}</p>}
          </div>
        </div>
      ) : (
        <>
          <div className="rounded-lg border border-primary/30 bg-primary/5 px-3 py-2.5">
            <p className="text-xs font-semibold uppercase tracking-wide text-primary">Still to give</p>
            <ul className="mt-1 space-y-1">
              {owed.map((l) => (
                <li key={l.id} className="flex flex-wrap items-baseline gap-x-1.5 text-sm">
                  <span className="font-mono text-[11px] text-muted-foreground">{l.item.code}</span>
                  <span className="font-semibold text-foreground">{l.item.name}</span>
                  {itemShade(l.item) && <span className="text-xs text-muted-foreground">{itemShade(l.item)}</span>}
                  <span className="text-muted-foreground">
                    · {qtyText(owedOf(l))} {l.item.uom.symbol}
                    {l.ownership === 'CUSTOMER_OWNED' && l.ownerCustomer ? ` · ${l.ownerCustomer.name}'s material` : ''}
                  </span>
                </li>
              ))}
            </ul>
          </div>
          {/* One big button to scan; everything else waits under "Sticker won't scan?" (the owner, 19 Dec 2026). */}
          <div className="rounded-xl border border-border bg-card p-3">
            <ScanIssue
              bare
              mrId={mrId}
              mrNumber={mr!.mrNumber}
              itemIds={mr!.lines.map((l) => l.item.id)}
              token={mobileToken.get()}
              pick={pick}
              onIssued={(message) => {
                setNotice(message)
                setRefresh((r) => r + 1)
                void read()
              }}
              fallback={
                <div className="space-y-2">
                  <p className="text-sm font-semibold text-foreground">Or pick the sticker from the list</p>
                  {owed.map((l) => (
                    <PickList
                      key={l.id}
                      item={l.item.name}
                      code={l.item.code}
                      shade={itemShade(l.item) || undefined}
                      itemId={l.item.id}
                      warehouseId={l.warehouse.id}
                      store={l.warehouse.name}
                      ownership={l.ownership}
                      ownerCustomerId={l.ownerCustomer?.id ?? null}
                      owner={l.ownerCustomer?.name ?? null}
                      unit={l.item.uom.symbol}
                      owed={owedOf(l)}
                      refreshKey={refresh}
                      onPick={(c) => setPick({ code: c, n: Date.now() })}
                      token={mobileToken.get()}
                    />
                  ))}
                </div>
              }
            />
          </div>
        </>
      )}
    </div>
  )
}
