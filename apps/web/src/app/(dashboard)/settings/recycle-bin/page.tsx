'use client'

import { useCallback, useEffect, useState } from 'react'
import { AlertCircle, Factory, FileQuestion, Layers, Loader2, RefreshCw, RotateCcw, Trash2 } from 'lucide-react'
import { api, ApiError, currentUser } from '@/lib/api'
import { isAdminRole } from '@/lib/access'
import { SettingsCard } from '@/components/settings/ui'

/**
 * What has been deleted, and the way back.
 *
 * Moving a purchase order or a purchase enquiry to the bin marks it rather
 * than removing it, so everything it had — lines, charges, rates, files, its
 * number — is still there. Restoring is putting one field back, not rebuilding
 * a document from a description of it. Deleting one permanently here frees its
 * number (27 Nov 2026).
 *
 * Purchase orders, and purchase enquiries since 5 Dec 2026 — binned enquiries
 * were kept but shown nowhere. Sample requests since 11 Dec 2026, for those who
 * see Sampling. Cancelled manufacturing orders since 16 Dec 2026, for those who
 * see Manufacturing Orders. The page says plainly at the foot what arrives
 * here rather than implying that everything deleted anywhere in the ERP does.
 */
interface BinnedOrder {
  id: string
  poNumber: string
  poDate: string | null
  status: string
  totalAmount: string | number
  lineCount: number
  supplier: { id: string; name: string; code?: string | null } | null
  deletedAt: string
  deletedBy: string | null
  /** Sent to the supplier before it was binned: restore and cancel it; it cannot be destroyed. */
  wasSent?: boolean
}

interface BinnedEnquiry {
  id: string
  enquiryNumber: string
  enquiryDate: string
  status: string
  lineCount: number
  supplierCount: number
  deletedAt: string
  deletedBy: string | null
  /** Gone to a supplier: deleted for good, its number is not used again. */
  wasSent: boolean
  /** Orders raised from it, cancelled or binned since: it stays on record. */
  orders: string[]
}

/** A sample request never released, binned from the sample register (11 Dec 2026). */
interface BinnedSample {
  id: string
  number: string
  title: string
  buyer: string
  brand: string
  files: number
  deletedAt: string
  deletedBy: string | null
}

/** A cancelled manufacturing order nothing was made for, binned from the MO list (16 Dec 2026). */
interface BinnedMo {
  id: string
  number: string
  /** Its sales order and customer, or Stock / Samples / the customer of a direct order. */
  madeFor: string
  brand: string
  pieces: number
  /** Why it was cancelled. */
  reason: string | null
  deletedAt: string
  deletedBy: string | null
}

type Row =
  | { kind: 'order'; row: BinnedOrder }
  | { kind: 'enquiry'; row: BinnedEnquiry }
  | { kind: 'sample'; row: BinnedSample }
  | { kind: 'mo'; row: BinnedMo }

const numberOf = (r: Row) =>
  r.kind === 'order' ? r.row.poNumber : r.kind === 'enquiry' ? r.row.enquiryNumber : r.row.number

export default function RecycleBinPage() {
  const [orders, setOrders] = useState<BinnedOrder[]>([])
  const [enquiries, setEnquiries] = useState<BinnedEnquiry[]>([])
  // Null: this person does not see Sampling (or it is off here), so its card is left out.
  const [samples, setSamples] = useState<BinnedSample[] | null>(null)
  // Null: this person does not see Manufacturing Orders.
  const [mos, setMos] = useState<BinnedMo[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [o, e, s, m] = await Promise.all([
        api.get<{ data: BinnedOrder[] }>('/purchase/recycle-bin'),
        api.get<{ data: BinnedEnquiry[] }>('/purchase/enquiries/recycle-bin'),
        api.get<{ data: BinnedSample[] }>('/sampling/recycle-bin').catch(() => null),
        api.get<{ data: BinnedMo[] }>('/production/orders/recycle-bin').catch(() => null),
      ])
      setOrders(o.data)
      setEnquiries(e.data)
      setSamples(s?.data ?? null)
      setMos(m?.data ?? null)
      setError(null)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not read the recycle bin.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const restore = async (r: Row) => {
    setBusy(r.row.id)
    setMessage(null)
    try {
      const res = await api.post<{ message?: string }>(
        r.kind === 'order'
          ? `/purchase/recycle-bin/${r.row.id}/restore`
          : r.kind === 'enquiry'
            ? `/purchase/enquiries/${r.row.id}/restore`
            : r.kind === 'mo'
              ? `/production/orders/recycle-bin/${r.row.id}/restore`
              : `/sampling/${r.row.id}/restore`,
        {}
      )
      await load()
      setMessage(res.message ?? `${numberOf(r)} restored.`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not restore it.')
    } finally {
      setBusy(null)
    }
  }

  /*
   * The only thing on this screen that cannot be undone, so the prompt says so
   * in those words rather than asking "are you sure?". Leaving a document in
   * the bin costs nothing but its number, which stays reserved while it is here.
   */
  const destroy = async (r: Row) => {
    const n = numberOf(r)
    const warning =
      r.kind === 'order'
        ? `Delete ${n} permanently? ` +
          'The order, its lines and anything attached to it are removed for good, and this cannot be undone. ' +
          (r.row.wasSent
            ? `Its number is not used again: the supplier has had ${n}.`
            : `Its number is freed: if it is the latest order, the next purchase or service order takes ${n}.`)
        : r.kind === 'enquiry'
          ? `Delete ${n} permanently? ` +
            'The enquiry, its lines, the suppliers’ rates and anything attached to it are removed for good, and this cannot be undone. ' +
            (r.row.wasSent
              ? `Its number is not used again: suppliers have had ${n}.`
              : `Its number is freed: if it is the latest enquiry, the next enquiry takes ${n}.`)
          : r.kind === 'mo'
            ? `Delete ${n} permanently? ` +
              'The manufacturing order, its lines, requisitions and work cards are removed for good, and this cannot be undone. ' +
              'Its number is freed: if it is the newest MO, the next MO takes its number.'
            : `Delete ${n} permanently? ` +
              'The sample request, its rounds, history and files are removed for good, and this cannot be undone. ' +
              `Its number is freed: if it is the latest sample request, the next one takes ${n}.`
    if (!confirm(warning)) return
    setBusy(r.row.id)
    setMessage(null)
    try {
      const res = await api.delete<{ message?: string }>(
        r.kind === 'order'
          ? `/purchase/recycle-bin/${r.row.id}`
          : r.kind === 'enquiry'
            ? `/purchase/enquiries/${r.row.id}?permanent=1`
            : r.kind === 'mo'
              ? `/production/orders/recycle-bin/${r.row.id}`
              : `/sampling/${r.row.id}?permanent=1`
      )
      await load()
      setMessage(res.message ?? `${n} deleted permanently.`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete it.')
    } finally {
      setBusy(null)
    }
  }

  const money = (v: string | number) =>
    Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  const when = (iso: string) =>
    new Date(iso).toLocaleString('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })

  const day = (iso: string | null) =>
    iso ? new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'

  const refresh = (
    <button onClick={() => void load()} className="btn-secondary h-8 text-xs" disabled={loading}>
      <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
      Refresh
    </button>
  )

  const reading = (
    <div className="text-muted-foreground flex items-center justify-center gap-2 p-10 text-sm">
      <Loader2 size={16} className="animate-spin" />
      Reading the recycle bin...
    </div>
  )

  const empty = (Icon: typeof Trash2, what: string) => (
    <div className="p-10 text-center">
      <span className="bg-secondary mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full">
        <Icon size={20} className="text-muted-foreground" />
      </span>
      <p className="text-foreground text-sm font-medium">No deleted {what}</p>
      <p className="text-muted-foreground mt-1 text-xs">
        Deleted {what} arrive here and stay until they are restored or deleted permanently.
      </p>
    </div>
  )

  const head = (cols: string[], right: string[]) => (
    <thead>
      <tr className="bg-secondary border-border border-b">
        {cols.map((h, i) => (
          <th
            key={h || i}
            className={`text-muted-foreground px-4 py-2.5 text-[10px] font-semibold uppercase tracking-wider ${
              right.includes(h) ? 'text-right' : 'text-left'
            }`}
          >
            {h}
          </th>
        ))}
      </tr>
    </thead>
  )

  /** Restore, and — unless it has to stay on record — delete permanently. */
  const actions = (r: Row, keptNote: { text: string; title: string } | null) => {
    const n = numberOf(r)
    return (
      <div className="flex items-center justify-end gap-1">
        <button
          onClick={() => void restore(r)}
          disabled={busy === r.row.id}
          className="btn-ghost hover:text-primary p-1.5"
          title={
            r.kind === 'order'
              ? 'Put this order back'
              : r.kind === 'enquiry'
                ? 'Put this enquiry back'
                : r.kind === 'mo'
                  ? 'Put this manufacturing order back in the MO list, as cancelled'
                  : 'Put this sample request back'
          }
          aria-label={`Restore ${n}`}
        >
          {busy === r.row.id ? <Loader2 size={15} className="animate-spin" /> : <RotateCcw size={15} />}
        </button>
        {keptNote ? (
          <span className="text-muted-foreground px-1.5 text-xs" title={keptNote.title}>
            {keptNote.text}
          </span>
        ) : (
          <button
            onClick={() => void destroy(r)}
            disabled={busy === r.row.id}
            className="btn-ghost text-muted-foreground p-1.5 hover:text-red-400"
            title="Delete permanently"
            aria-label={`Delete ${n} permanently`}
          >
            <Trash2 size={15} />
          </button>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-5">
      {error && (
        <div className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3">
          <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
          <p className="text-sm text-red-400">{error}</p>
        </div>
      )}

      {message && (
        <div className="border-primary/30 bg-primary/5 rounded-lg border p-3">
          <p className="text-primary text-sm">{message}</p>
        </div>
      )}

      <SettingsCard
        icon={Trash2}
        title="Deleted purchase orders"
        description="Out of every list, report and search, but nothing has been thrown away — each keeps its number reserved, and restoring one puts it back exactly as it was. Deleting one permanently frees its number."
        flush
        actions={refresh}
      >
        {loading ? (
          reading
        ) : orders.length === 0 ? (
          empty(Trash2, 'purchase orders')
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              {head(['Order', 'Supplier', 'Items', 'Total', 'Deleted', 'By', ''], ['Items', 'Total'])}
              <tbody>
                {orders.map((row) => (
                  <tr key={row.id} className="border-border/50 border-b last:border-0">
                    <td className="px-4 py-3">
                      <span className="font-mono text-xs">{row.poNumber}</span>
                      <span className="text-muted-foreground mt-0.5 block text-[10px]">{row.status}</span>
                    </td>
                    <td className="text-foreground px-4 py-3">{row.supplier?.name ?? '—'}</td>
                    <td className="text-muted-foreground px-4 py-3 text-right tabular-nums">{row.lineCount}</td>
                    <td className="px-4 py-3 text-right font-medium tabular-nums">₹{money(row.totalAmount)}</td>
                    <td className="text-muted-foreground whitespace-nowrap px-4 py-3 text-xs">{when(row.deletedAt)}</td>
                    <td className="text-muted-foreground px-4 py-3 text-xs">{row.deletedBy ?? '—'}</td>
                    <td className="px-4 py-3">
                      {/* An order the supplier had stays on record: restore and
                          cancel it. Its number is never given out again. Once
                          cancelled, an admin may delete it for good (30 Nov 2026). */}
                      {actions(
                        { kind: 'order', row },
                        row.wasSent && !(row.status === 'CANCELLED' && isAdminRole(currentUser()?.role))
                          ? {
                              text: 'Sent — restore and cancel',
                              title: 'It was sent to the supplier, so it stays on record. Restore it and cancel it.',
                            }
                          : null
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SettingsCard>

      <SettingsCard
        icon={FileQuestion}
        title="Deleted purchase enquiries"
        description="Kept whole with their lines and suppliers' rates, each with its number reserved. Restore one to put it back, or delete it permanently to free its number."
        flush
      >
        {loading ? (
          reading
        ) : enquiries.length === 0 ? (
          empty(FileQuestion, 'purchase enquiries')
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              {head(['Enquiry', 'Date', 'Items', 'Suppliers', 'Deleted', 'By', ''], ['Items', 'Suppliers'])}
              <tbody>
                {enquiries.map((row) => (
                  <tr key={row.id} className="border-border/50 border-b last:border-0">
                    <td className="px-4 py-3">
                      <span className="font-mono text-xs">{row.enquiryNumber}</span>
                      <span className="text-muted-foreground mt-0.5 block text-[10px]">{row.status}</span>
                    </td>
                    <td className="text-muted-foreground whitespace-nowrap px-4 py-3 text-xs">{day(row.enquiryDate)}</td>
                    <td className="text-muted-foreground px-4 py-3 text-right tabular-nums">{row.lineCount}</td>
                    <td className="text-muted-foreground px-4 py-3 text-right tabular-nums">{row.supplierCount}</td>
                    <td className="text-muted-foreground whitespace-nowrap px-4 py-3 text-xs">{when(row.deletedAt)}</td>
                    <td className="text-muted-foreground px-4 py-3 text-xs">{row.deletedBy ?? '—'}</td>
                    <td className="px-4 py-3">
                      {/* An order raised from it still names it: it stays on record. */}
                      {actions(
                        { kind: 'enquiry', row },
                        row.orders.length
                          ? {
                              text: 'Ordered — kept on record',
                              title: `${row.orders.join(', ')} ${row.orders.length > 1 ? 'were' : 'was'} raised from it, so it cannot be deleted permanently.`,
                            }
                          : null
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SettingsCard>

      {samples && (
        <SettingsCard
          icon={Layers}
          title="Deleted sample requests"
          description="Requests deleted before they were ever released, kept whole with their files and history, each with its number reserved. Restore one to put it back in the sample register, or delete it permanently to free its number."
          flush
        >
          {loading ? (
            reading
          ) : samples.length === 0 ? (
            empty(Layers, 'sample requests')
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                {head(['Request', 'Buyer', 'Files', 'Deleted', 'By', ''], ['Files'])}
                <tbody>
                  {samples.map((row) => (
                    <tr key={row.id} className="border-border/50 border-b last:border-0">
                      <td className="px-4 py-3">
                        <span className="font-mono text-xs">{row.number}</span>
                        <span className="text-muted-foreground mt-0.5 block text-[10px]">{row.title}</span>
                      </td>
                      <td className="text-foreground px-4 py-3">
                        {row.buyer}
                        <span className="text-muted-foreground mt-0.5 block text-[10px]">{row.brand}</span>
                      </td>
                      <td className="text-muted-foreground px-4 py-3 text-right tabular-nums">{row.files}</td>
                      <td className="text-muted-foreground whitespace-nowrap px-4 py-3 text-xs">{when(row.deletedAt)}</td>
                      <td className="text-muted-foreground px-4 py-3 text-xs">{row.deletedBy ?? '—'}</td>
                      <td className="px-4 py-3">{actions({ kind: 'sample', row }, null)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </SettingsCard>
      )}

      {mos && (
        <SettingsCard
          icon={Factory}
          title="Deleted manufacturing orders"
          description="Cancelled orders nothing was issued, cut or made for, kept whole with their lines and requisitions, each with its number reserved. Restore one to put it back in the MO list as cancelled, or delete it permanently to free its number."
          flush
        >
          {loading ? (
            reading
          ) : mos.length === 0 ? (
            empty(Factory, 'manufacturing orders')
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                {head(['Order', 'Made for', 'Pieces', 'Deleted', 'By', ''], ['Pieces'])}
                <tbody>
                  {mos.map((row) => (
                    <tr key={row.id} className="border-border/50 border-b last:border-0">
                      <td className="px-4 py-3">
                        <span className="font-mono text-xs">{row.number}</span>
                        {row.reason && <span className="text-muted-foreground mt-0.5 block max-w-[16rem] truncate text-[10px]" title={row.reason}>{row.reason}</span>}
                      </td>
                      <td className="text-foreground px-4 py-3">
                        {row.madeFor}
                        <span className="text-muted-foreground mt-0.5 block text-[10px]">{row.brand}</span>
                      </td>
                      <td className="text-muted-foreground px-4 py-3 text-right tabular-nums">{row.pieces.toLocaleString('en-IN')}</td>
                      <td className="text-muted-foreground whitespace-nowrap px-4 py-3 text-xs">{when(row.deletedAt)}</td>
                      <td className="text-muted-foreground px-4 py-3 text-xs">{row.deletedBy ?? '—'}</td>
                      <td className="px-4 py-3">{actions({ kind: 'mo', row }, null)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </SettingsCard>
      )}

      <p className="text-muted-foreground px-1 text-xs">
        {['Purchase orders', 'purchase enquiries', ...(samples ? ['sample requests'] : []), ...(mos ? ['manufacturing orders'] : [])]
          .join(', ')
          .replace(/, ([^,]+)$/, ' and $1')}{' '}
        arrive here. Deleting anything else in the ERP does not yet put it in this bin.
      </p>
    </div>
  )
}
