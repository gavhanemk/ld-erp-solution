'use client'

import { useEffect, useState } from 'react'
import { AlertCircle, FileSpreadsheet, ListOrdered, Plus, RefreshCw, Shirt } from 'lucide-react'
import { api, apiErrorMessage, can } from '@/lib/api'
import { ActionMenu } from '@/components/tables/ActionMenu'
import { ImportRoutingsDialog } from '@/components/masters/routing/ImportRoutingsDialog'
import { cn } from '@/lib/utils'
import { RoutingFormDialog, type Routing } from '@/components/masters/RoutingFormDialog'
import { RoutingList } from '@/components/masters/routing/RoutingList'
import { RoutingsByStyle } from '@/components/masters/routing/RoutingsByStyle'

/**
 * Routings, by style first: each style as a heading with every routing that
 * serves it under it — which one a new order takes, and which manufacturing
 * orders were made with each and where they are (9 Nov 2026, laid out as the
 * BOM list is). The routings themselves, shared ones included, are on the
 * second tab, to edit, lock, stop using or delete.
 *
 * A manufacturing order still loads the stages of the routing that fits its
 * style once its materials are issued, and keeps its own copy; editing a
 * routing makes a new version for orders to come and never moves work
 * already running.
 */
export default function RoutingsPage() {
  const [tab, setTab] = useState<'styles' | 'routings'>('styles')
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  // preset: a new routing begun from a style with none, made for that style;
  // with `from`, a copy of another routing to change for that style alone.
  const [dialog, setDialog] = useState<{ open: boolean; record: Routing | null; preset?: { styleId?: string; from?: Routing | null } | null }>({ open: false, record: null })
  const [importing, setImporting] = useState<'routings' | 'styles' | null>(null)
  // Opened from a manufacturing order's stages window ("Open in Masters"): its number, to say where to go back to.
  const [forOrder, setForOrder] = useState<string | null>(null)

  // "Customise for this style" on the Style form: ?customise=<routing>&style=<style> opens a copy of that routing for the style.
  // "Open in Masters" on an order's stages window: ?open=<routing> opens that routing to change, or ?customise=… a copy for
  // its style when the routing is shared; &for=<MO number> says which order to go back to (19 Dec 2026).
  useEffect(() => {
    const p = new URLSearchParams(window.location.search)
    const from = p.get('customise')
    const styleId = p.get('style')
    const open = p.get('open')
    const order = p.get('for')
    if (!(from && styleId) && !open) return
    window.history.replaceState(null, '', window.location.pathname)
    if (order) setForOrder(order)
    if (open) {
      api
        .get<{ data: Routing }>(`/masters/routings/${open}`)
        .then((r) => setDialog({ open: true, record: r.data }))
        .catch((err) => setError(apiErrorMessage(err, 'That routing could not be opened.')))
      return
    }
    api
      .get<{ data: Routing }>(`/masters/routings/${from}`)
      .then((r) => setDialog({ open: true, record: null, preset: { styleId: styleId!, from: r.data } }))
      .catch((err) => setError(apiErrorMessage(err, 'That routing could not be opened to copy.')))
  }, [])

  const tabs = [
    { key: 'styles' as const, label: 'By style', icon: Shirt },
    { key: 'routings' as const, label: 'All routings', icon: ListOrdered },
  ]

  return (
    <div className="space-y-4">
      <div className="page-header">
        <div>
          <h1 className="page-title text-xl sm:text-2xl">Production Routing</h1>
          <p className="page-subtitle hidden sm:block">Define and manage the production process for each garment style — and see which orders were made with each routing</p>
        </div>
        <div className="flex items-center gap-2">
          <button className="btn-ghost" onClick={() => setReloadKey((k) => k + 1)} aria-label="Refresh">
            <RefreshCw size={15} />
          </button>
          <ActionMenu
            label="Excel import and export"
            items={[
              { key: 'routings', label: 'Routings — import or export (Excel)', icon: <FileSpreadsheet size={14} />, onClick: () => setImporting('routings') },
              { key: 'styles', label: 'Which style follows which — import or export (Excel)', icon: <Shirt size={14} />, onClick: () => setImporting('styles') },
            ]}
          />
          {can('masters', 'create') && (
            <button className="btn-primary" onClick={() => setDialog({ open: true, record: null })}>
              <Plus size={15} /> <span className="hidden sm:inline">New routing</span>
            </button>
          )}
        </div>
      </div>

      <div className="border-border flex gap-1 border-b" role="tablist" aria-label="Routings">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => {
              setTab(t.key)
              setError(null)
            }}
            className={cn(
              '-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition-colors',
              tab === t.key ? 'border-primary text-primary' : 'text-muted-foreground hover:text-foreground border-transparent',
            )}
          >
            <t.icon size={15} /> {t.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="border-destructive/40 bg-destructive/5 flex items-start gap-3 rounded-lg border p-3">
          <AlertCircle size={16} className="text-destructive mt-0.5 shrink-0" />
          <p className="text-destructive text-sm">{error}</p>
        </div>
      )}
      {message && (
        <div className="border-primary/40 bg-primary/5 rounded-lg border p-3">
          <p className="text-primary text-sm">{message}</p>
        </div>
      )}
      {forOrder && (
        // Where this tab came from, and that the order follows by itself: no copying anything back.
        <div className="border-border bg-card flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border p-3 text-sm">
          <span className="text-foreground">
            Opened from <span className="font-semibold">{forOrder}</span>&apos;s stages. Save the routing here, then go back to that tab: its stages update by
            themselves.
          </span>
          <button type="button" className="btn-ghost ml-auto h-8 text-xs" onClick={() => setForOrder(null)}>
            Dismiss
          </button>
        </div>
      )}

      {tab === 'styles' ? (
        <RoutingsByStyle
          reloadKey={reloadKey}
          onError={setError}
          onMessage={setMessage}
          onEdit={(record) => setDialog({ open: true, record })}
          onNew={(styleId) => setDialog({ open: true, record: null, preset: { styleId } })}
        />
      ) : (
        <RoutingList reloadKey={reloadKey} onEdit={(record) => setDialog({ open: true, record })} onMessage={setMessage} onError={setError} />
      )}

      <p className="text-muted-foreground text-xs">
        A manufacturing order takes the steps of the routing marked &quot;New orders take this&quot; once its materials are issued, and can change them for itself.
        Changing a routing makes a new version for orders to come; orders already running keep theirs. A style&apos;s page shows each step and where its orders stand.
      </p>

      {importing && <ImportRoutingsDialog kind={importing} onClose={() => setImporting(null)} onImported={() => setReloadKey((k) => k + 1)} />}

      <RoutingFormDialog
        open={dialog.open}
        record={dialog.record}
        preset={dialog.preset ?? null}
        onClose={() => setDialog({ open: false, record: null })}
        onSaved={(m) => {
          setMessage(forOrder ? `${m} Go back to ${forOrder}'s tab: its stages show the change.` : m)
          setReloadKey((k) => k + 1)
        }}
      />
    </div>
  )
}
