'use client'

import { useCallback, useEffect, useState } from 'react'
import { AlertCircle, Download, Loader2, Users } from 'lucide-react'
import { api, apiErrorMessage, masterResource } from '@/lib/api'
import { asDate, downloadRows, type ExportColumn } from '@/lib/export'
import { itemShade } from '@/lib/items'
import { SmartSelect } from '@/components/ui/SmartSelect'

/**
 * Brand Stock → Customers' material (1 Dec 2026): what customers' material is
 * in our stores now, customer by customer. Shown apart from our own brands'
 * stock: it is theirs, so it is never valued, never in our stock value and
 * never any brand's share (a customer's material can't be earmarked). Read
 * from the stock ledger's own owner, so nothing is kept twice. Quantities
 * only, each in its own item's unit.
 */

interface Holding {
  customerId: string
  customer: string
  customerCode: string
  itemId: string
  itemCode: string
  itemName: string
  designNo: string | null
  color: string | null
  size: string | null
  unit: string | null
  warehouseId: string
  warehouse: string
  sizeCode: string | null
  grade: string
  qty: number
  since: string
  lastMoved: string
}
interface CustomerChoice {
  id: string
  name: string
  code: string
  lines: number
}

const GRADE: Record<string, { label: string; cls: string }> = {
  A: { label: 'OK', cls: 'badge-success' },
  B: { label: 'B-grade', cls: 'badge-warning' },
  R: { label: 'Held / rejected', cls: 'badge-danger' },
  // Back from a job worker, waiting for inspection: not usable until it is inspected.
  Q: { label: 'To inspect', cls: 'badge-warning' },
}
const when = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const qtyOf = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 })

/**
 * What is on screen, as a spreadsheet (1 Dec 2026): one line per row shown,
 * its quantity with its own unit beside it — no total, units differ.
 */
const EXPORT_COLUMNS: ExportColumn<Holding>[] = [
  { header: 'Customer', value: (r) => r.customer },
  { header: 'Customer Code', value: (r) => r.customerCode },
  { header: 'Item Code', value: (r) => r.itemCode },
  { header: 'Item', value: (r) => r.itemName },
  { header: 'Design No.', value: (r) => r.designNo ?? '' },
  { header: 'Colour', value: (r) => r.color ?? '' },
  // A garment's size on the row, else a variant's own.
  { header: 'Size', value: (r) => r.sizeCode ?? r.size ?? '' },
  { header: 'Store', value: (r) => r.warehouse },
  { header: 'Status', value: (r) => GRADE[r.grade]?.label ?? r.grade },
  { header: 'Quantity', value: (r) => r.qty },
  { header: 'Unit', value: (r) => r.unit ?? '' },
  { header: 'Held since', value: (r) => asDate(r.since) },
  { header: 'Last moved', value: (r) => asDate(r.lastMoved) },
]

export function CustomersMaterial() {
  const [customerId, setCustomerId] = useState('')
  const [warehouseId, setWarehouseId] = useState('')
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<Holding[]>([])
  const [customers, setCustomers] = useState<CustomerChoice[]>([])
  const [stores, setStores] = useState<Array<{ id: string; name: string }>>([])
  const [loading, setLoading] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Every store, for the Store filter, as the Stock screen lists them.
  useEffect(() => {
    void masterResource<{ id: string; name: string }>('warehouses')
      .list({ limit: 100, active: true })
      .then((r) => setStores(r.data))
      .catch(() => undefined)
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const qs = new URLSearchParams()
      if (customerId) qs.set('customerId', customerId)
      if (warehouseId) qs.set('warehouseId', warehouseId)
      if (q.trim()) qs.set('q', q.trim())
      const res = await api.get<{ data: Holding[]; customers: CustomerChoice[] }>(`/inventory/reallocations/customer-material?${qs}`)
      setRows(res.data)
      setCustomers(res.customers)
    } catch (err) {
      setError(apiErrorMessage(err, "Could not load customers' material."))
    } finally {
      setLoading(false)
    }
  }, [customerId, warehouseId, q])

  useEffect(() => {
    const t = setTimeout(() => void load(), q ? 300 : 0)
    return () => clearTimeout(t)
  }, [load, q])

  const exportRows = async () => {
    setExporting(true)
    try {
      await downloadRows({ rows, columns: EXPORT_COLUMNS, name: 'customers-material', sheet: "Customers' material", format: 'xlsx' })
    } catch {
      setError('The export could not be made.')
    } finally {
      setExporting(false)
    }
  }

  // Customer by customer, each customer's rows together.
  const groups = rows.reduce<Array<{ id: string; name: string; code: string; rows: Holding[] }>>((out, r) => {
    const last = out[out.length - 1]
    if (last && last.id === r.customerId) last.rows.push(r)
    else out.push({ id: r.customerId, name: r.customer, code: r.customerCode, rows: [r] })
    return out
  }, [])

  return (
    <div className="space-y-3">
      <div className="border-primary/30 bg-primary/5 flex items-start gap-3 rounded-lg border p-3">
        <Users size={16} className="text-primary mt-0.5 shrink-0" />
        <p className="text-sm">
          <span className="text-foreground font-medium">Not our stock.</span> <span className="text-muted-foreground">Customers&rsquo; material kept in our stores for job work: in no brand&rsquo;s share, never valued, never in our stock value. Each customer&rsquo;s is kept apart from ours and from every other customer&rsquo;s.</span>
        </p>
      </div>

      <div className="glass-card flex flex-wrap items-center gap-2 p-3">
        <span className="text-muted-foreground text-xs font-medium">Customer</span>
        <SmartSelect className="form-input h-8 w-64 text-xs" value={customerId} onChange={(e) => setCustomerId(e.target.value)} aria-label="Customer">
          <option value="">Every customer</option>
          {customers.map((c) => (
            <option key={c.id} value={c.id} data-sub={`${c.code} · ${c.lines} ${c.lines === 1 ? 'line' : 'lines'} held`}>
              {c.name}
            </option>
          ))}
        </SmartSelect>
        <span className="text-muted-foreground text-xs font-medium">Store</span>
        <SmartSelect className="form-input h-8 w-52 text-xs" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} aria-label="Store">
          <option value="">Every store</option>
          {stores.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </SmartSelect>
        <input className="form-input ml-auto h-8 w-60 text-xs" placeholder="Item, code or customer…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search customers' material" />
        <button
          type="button"
          className="btn-secondary h-8 text-xs"
          onClick={() => void exportRows()}
          disabled={exporting || rows.length === 0}
          title="Export the rows shown"
        >
          {exporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} Export
        </button>
      </div>

      {error && (
        <div className="border-destructive/40 bg-destructive/5 flex items-start gap-3 rounded-lg border p-3">
          <AlertCircle size={16} className="text-destructive mt-0.5 shrink-0" />
          <p className="text-destructive text-sm">{error}</p>
        </div>
      )}

      <div className="glass-card overflow-hidden p-0">
        {rows.length === 0 ? (
          <p className="text-muted-foreground px-4 py-3 text-sm">{loading ? 'Loading…' : customerId || warehouseId || q ? 'Nothing matches.' : "No customer's material is in our stores now."}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table table-compact w-full min-w-[860px]" aria-label="Customers' material">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Item</th>
                  <th>Store</th>
                  <th>Status</th>
                  <th className="text-right">Quantity</th>
                  <th>Held since</th>
                  <th>Last moved</th>
                </tr>
              </thead>
              <tbody>
                {groups.flatMap((g) =>
                  g.rows.map((r, i) => {
                    const shade = itemShade({ designNo: r.designNo, color: r.color, size: r.size })
                    const grade = GRADE[r.grade] ?? { label: r.grade, cls: 'badge-neutral' }
                    return (
                      <tr key={`${r.customerId}|${r.itemId}|${r.warehouseId}|${r.sizeCode ?? ''}|${r.grade}`}>
                        <td className="text-xs">
                          {i === 0 ? (
                            <>
                              <span className="text-foreground font-medium">{g.name}</span>
                              <span className="text-muted-foreground block font-mono text-[11px]">{g.code}</span>
                            </>
                          ) : null}
                        </td>
                        <td className="text-xs">
                          <span className="font-mono text-teal-400">{r.itemCode}</span> <span className="text-foreground">{r.itemName}</span>
                          {(shade || r.sizeCode) && <span className="text-muted-foreground block">{[shade, r.sizeCode ? `Size ${r.sizeCode}` : ''].filter(Boolean).join(' · ')}</span>}
                        </td>
                        <td className="text-xs">{r.warehouse}</td>
                        <td>
                          <span className={grade.cls}>{grade.label}</span>
                        </td>
                        <td className="text-right tabular-nums">
                          <span className="text-foreground font-semibold">{qtyOf(r.qty)}</span> <span className="text-muted-foreground text-xs">{r.unit ?? ''}</span>
                        </td>
                        <td className="whitespace-nowrap text-xs">{when(r.since)}</td>
                        <td className="whitespace-nowrap text-xs">{when(r.lastMoved)}</td>
                      </tr>
                    )
                  }),
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <p className="text-muted-foreground text-xs">
        Quantities only: a customer&rsquo;s material has no rate or value with us. It comes in on a customer&rsquo;s receipt or as opening stock, goes out to their job work or back to them, and is never earmarked for one of our brands.
      </p>
    </div>
  )
}
