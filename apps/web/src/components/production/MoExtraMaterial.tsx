'use client'

import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, Loader2, PackagePlus, Undo2, XCircle } from 'lucide-react'
import { api, ApiError, can, currentUser } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { fetchEveryPage } from '@/lib/export'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { itemShade, type ShadeFields } from '@/lib/items'

/**
 * Extra material on an MO (multi-brand phase 5): more of a material than the
 * plan allows, or one the plan does not call for, asked for with a reason
 * and approved by a production manager other than whoever asked. Only an
 * approved extra lets the store issue past the plan; an earmark of stock for
 * the brand never does.
 */

interface Extra {
  id: string
  number: string
  itemName: string
  unit: string
  qty: number
  reason: string
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN'
  requestedAt: string
  requestedBy: { id: string; name: string }
  decidedBy: { id: string; name: string } | null
  decidedAt: string | null
  rejectReason: string | null
  selfApproved: boolean
  overrideReason: string | null
}

/** With its design no., colour and a variant's size, as every picker names it. */
interface ItemHit extends ShadeFields {
  id: string
  code: string
  name: string
  type: string
  uom?: { symbol: string } | null
  category?: { id?: string; parentId?: string | null; parent?: { id: string } | null } | null
}

/** A category from Masters → Item Categories: a main one, or a sub-category of one. */
interface CategoryOption {
  id: string
  name: string
  parentId: string | null
}

/** Where an item sits: its main category and sub-category, so picking it fills both boxes. */
const placeOf = (it: ItemHit | undefined) => {
  const c = it?.category
  if (!c) return { main: '', sub: '' }
  return c.parent ? { main: c.parent.id, sub: c.id ?? '' } : { main: c.id ?? '', sub: '' }
}

const STATUS: Record<Extra['status'], string> = { PENDING: 'Waiting for approval', APPROVED: 'Approved', REJECTED: 'Turned down', WITHDRAWN: 'Withdrawn' }
const qty = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 })

export function MoExtraMaterial({
  moId,
  moNumber,
  live,
  materials,
  onChanged,
}: {
  moId: string
  moNumber: string
  /** Released and not finished: extra can still be asked for. */
  live: boolean
  /** The plan's own materials, offered first. */
  materials: Array<{ id: string; code: string; name: string; unit: string | null; shade: string }>
  onChanged: () => void
}) {
  const [rows, setRows] = useState<Extra[] | null>(null)
  const [mayApprove, setMayApprove] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  const [itemId, setItemId] = useState('')
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [search, setSearch] = useState('')
  const [hits, setHits] = useState<ItemHit[]>([])
  const [categories, setCategories] = useState<CategoryOption[]>([])
  const [categoryId, setCategoryId] = useState('')
  const [subCategoryId, setSubCategoryId] = useState('')
  const [shown, setShown] = useState<string | null>(null)
  const [deciding, setDeciding] = useState<{ row: Extra; kind: 'approve' | 'override' | 'reject' } | null>(null)
  const me = currentUser()

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ data: Extra[]; mayApprove: boolean }>(`/production/orders/${moId}/extras`)
      setRows(res.data)
      setMayApprove(res.mayApprove)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the extra material.')
    }
  }, [moId])
  useEffect(() => {
    void load()
  }, [load])

  // The category tree, loaded once: a small list, so the whole thing at once.
  // Raw materials and semi-finished goods only — a finished garment is never
  // "extra material", nor is a fixed asset or an expense head.
  useEffect(() => {
    void fetchEveryPage<CategoryOption>((page) => `/masters/item-categories?limit=200&active=true&itemGroup=RAW_MATERIALS,SEMI_FINISHED&page=${page}`)
      .then((r) => setCategories(r.rows))
      .catch(() => setCategories([]))
  }, [])
  const mainCategories = categories.filter((c) => !c.parentId).sort((a, b) => a.name.localeCompare(b.name))
  const subCategoriesOf = (mainId: string) => categories.filter((c) => c.parentId === mainId).sort((a, b) => a.name.localeCompare(b.name))

  // Any other material: narrowed by category and sub-category, by typing, or both — never a finished garment.
  useEffect(() => {
    const term = search.trim()
    if (term.length < 2 && !categoryId) return setHits([])
    let live = true
    const t = setTimeout(() => {
      const qs = new URLSearchParams({ limit: '50', sort: 'name', order: 'asc', active: 'true', stockable: 'true' })
      if (term) qs.set('q', term)
      if (categoryId) qs.set('categoryId', categoryId)
      if (subCategoryId) qs.set('subCategoryId', subCategoryId)
      api
        // Stockable only: an item with colour/size variants is issued as one of them.
        .get<{ data: ItemHit[] }>(`/masters/items?${qs}`)
        .then((r) => live && setHits(r.data.filter((i) => i.type !== 'FINISHED_GOOD' && i.type !== 'FIXED_ASSET')))
        .catch(() => live && setHits([]))
    }, 250)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [search, categoryId, subCategoryId])

  const options = [
    ...materials.map((m) => ({ id: m.id, label: `${m.code} — ${m.name}${m.shade ? ` (${m.shade})` : ''}`, group: 'On the plan' })),
    ...hits.filter((h) => !materials.some((m) => m.id === h.id)).map((h) => ({ id: h.id, label: `${h.code} — ${h.name}${itemShade(h) ? ` (${itemShade(h)})` : ''}`, group: 'Not on the plan' })),
  ]

  const missing = [!itemId && 'the material', !(Number(amount) > 0) && 'how much', reason.trim().length < 5 && 'why it is needed'].filter(Boolean) as string[]
  const ask = async () => {
    setShown(missing.length ? `Say ${missing.join(', ')}.` : null)
    if (missing.length) return
    setBusy('ask')
    setError(null)
    try {
      const res = await api.post<{ message?: string }>(`/production/orders/${moId}/extras`, { itemId, qty: Number(amount), reason: reason.trim() })
      setMessage(res.message ?? 'Asked for.')
      setAsking(false)
      setItemId('')
      setAmount('')
      setReason('')
      setCategoryId('')
      setSubCategoryId('')
      setSearch('')
      await load()
      onChanged()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not ask for it.')
    } finally {
      setBusy(null)
    }
  }

  const act = async (row: Extra, path: 'approve' | 'reject' | 'withdraw', body: Record<string, unknown> = {}) => {
    setBusy(row.id)
    setError(null)
    try {
      const res = await api.post<{ message?: string }>(`/production/orders/extras/${row.id}/${path}`, body)
      setMessage(res.message ?? 'Done.')
      setDeciding(null)
      await load()
      onChanged()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not do that.')
    } finally {
      setBusy(null)
    }
  }

  const mayAsk = can('production', 'create')
  return (
    <Section
      icon={PackagePlus}
      title="Extra material"
      actions={
        live && mayAsk && !asking ? (
          <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => setAsking(true)}>
            <PackagePlus size={13} /> Ask for extra
          </button>
        ) : undefined
      }
    >
      <p className="text-muted-foreground mb-2 text-xs">
        More than the plan allows, or a material it does not call for, is issued only once a production manager other than whoever asked approves it here. Assigning
        stock to the brand does not allow it. Ask for it any time the order is on the floor — cutting, stitching, right through packing — whenever something extra comes up.
      </p>
      {error && <p className="text-destructive mb-2 text-xs">{error}</p>}
      {message && <p className="text-muted-foreground mb-2 text-xs">{message}</p>}
      {asking && (
        <div className="border-border mb-3 space-y-3 rounded-lg border p-3">
          <div>
            <label className="form-label">Narrow it down by category, or find it by name</label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <SmartSelect
                aria-label="Category"
                className="form-input w-full"
                value={categoryId}
                onChange={(e) => {
                  setCategoryId(e.target.value)
                  setSubCategoryId('')
                  setItemId('')
                }}
              >
                <option value="">All categories</option>
                {mainCategories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </SmartSelect>
              <SmartSelect
                aria-label="Sub-category"
                className="form-input w-full"
                value={subCategoryId}
                disabled={!categoryId || subCategoriesOf(categoryId).length === 0}
                onChange={(e) => {
                  setSubCategoryId(e.target.value)
                  setItemId('')
                }}
              >
                <option value="">{!categoryId ? 'Pick a category first' : subCategoriesOf(categoryId).length ? 'All sub-categories' : 'None under it'}</option>
                {subCategoriesOf(categoryId).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </SmartSelect>
              <input className="form-input w-full" placeholder="Find it by name or code…" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1.4fr_1.4fr_8rem]">
            <div>
              <label className="form-label" htmlFor="extra-item">
                Material
              </label>
              <SmartSelect
                id="extra-item"
                aria-label="Material for the extra"
                className="form-input w-full"
                value={itemId}
                onChange={(e) => {
                  setItemId(e.target.value)
                  const hit = hits.find((h) => h.id === e.target.value)
                  if (hit) {
                    const at = placeOf(hit)
                    if (at.main) {
                      setCategoryId(at.main)
                      setSubCategoryId(at.sub)
                    }
                  }
                }}
              >
                <option value="">Select item...</option>
                {['On the plan', 'Not on the plan'].map((g) => {
                  const list = options.filter((o) => o.group === g)
                  return list.length ? (
                    <optgroup key={g} label={g}>
                      {list.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.label}
                        </option>
                      ))}
                    </optgroup>
                  ) : null
                })}
              </SmartSelect>
            </div>
            <div>
              <label className="form-label" htmlFor="extra-reason">
                Why it is needed
              </label>
              <input id="extra-reason" className="form-input w-full" maxLength={500} placeholder="Re-cutting 12 pieces after a shade fault" value={reason} onChange={(e) => setReason(e.target.value)} />
            </div>
            <div>
              <label className="form-label" htmlFor="extra-qty">
                How much more
              </label>
              <StepInput id="extra-qty" decimals className="form-input w-full text-right tabular-nums" value={amount} onValueChange={setAmount} />
            </div>
          </div>
          <div className="flex items-center justify-end gap-2">
            {shown && <p className="warn-text mr-auto text-xs">{shown}</p>}
            <button
              type="button"
              className="btn-ghost h-8 px-3 text-xs"
              onClick={() => {
                setAsking(false)
                setItemId('')
                setAmount('')
                setReason('')
                setCategoryId('')
                setSubCategoryId('')
                setSearch('')
              }}
              disabled={busy === 'ask'}
            >
              Cancel
            </button>
            <button type="button" className="btn-primary h-8 px-3 text-xs" onClick={() => void ask()} disabled={busy === 'ask'}>
              {busy === 'ask' ? <Loader2 size={13} className="animate-spin" /> : <PackagePlus size={13} />} Ask for approval
            </button>
          </div>
        </div>
      )}
      {rows === null ? (
        <div className="skeleton h-10 w-full rounded-lg" />
      ) : rows.length === 0 ? (
        <p className="text-muted-foreground text-sm">None asked for.</p>
      ) : (
        <div className="divide-border divide-y text-sm">
          {rows.map((r) => {
            const mine = r.requestedBy.id === me?.id
            return (
              <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <span className="font-mono text-xs">{r.number}</span>{' '}
                  <span className="text-foreground font-medium">
                    +{qty(r.qty)} {r.unit} {r.itemName}
                  </span>
                  <p className="text-muted-foreground text-xs">
                    {r.reason} · asked by {r.requestedBy.name} on {formatDate(r.requestedAt)}
                    {r.decidedBy && ` · ${r.status === 'REJECTED' ? 'turned down' : 'approved'} by ${r.decidedBy.name}`}
                    {r.selfApproved && r.overrideReason && ` · Admin override: ${r.overrideReason}`}
                    {r.rejectReason && ` · ${r.rejectReason}`}
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className={`text-xs ${r.status === 'APPROVED' ? 'text-foreground font-medium' : 'text-muted-foreground'}`}>{STATUS[r.status]}</span>
                  {r.status === 'PENDING' && mayApprove && !mine && (
                    <>
                      <button type="button" className="btn-secondary h-7 px-2 text-xs" onClick={() => void act(r, 'approve')} disabled={busy === r.id}>
                        <CheckCircle2 size={12} /> Approve
                      </button>
                      <button type="button" className="btn-ghost h-7 px-2 text-xs" onClick={() => setDeciding({ row: r, kind: 'reject' })} disabled={busy === r.id}>
                        <XCircle size={12} /> Turn down
                      </button>
                    </>
                  )}
                  {r.status === 'PENDING' && mine && mayApprove && (me?.superAdmin || me?.role === 'Super Admin' || me?.role === 'Admin') && (
                    <button type="button" className="btn-ghost h-7 px-2 text-xs" onClick={() => setDeciding({ row: r, kind: 'override' })} disabled={busy === r.id}>
                      <CheckCircle2 size={12} /> Approve my own (override)
                    </button>
                  )}
                  {(r.status === 'PENDING' || r.status === 'APPROVED') && mine && (
                    <button type="button" className="btn-ghost h-7 px-2 text-xs" onClick={() => void act(r, 'withdraw')} disabled={busy === r.id}>
                      <Undo2 size={12} /> Withdraw
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
      {deciding && (
        <ReasonDialog
          title={deciding.kind === 'reject' ? `Turn down ${deciding.row.number}?` : `Approve your own ${deciding.row.number}?`}
          description={
            deciding.kind === 'reject'
              ? `${moNumber} will not be issued the extra ${qty(deciding.row.qty)} ${deciding.row.unit}. Say why.`
              : 'You asked for this one. An Admin may approve their own only as an override: say why, in a sentence. It is kept on the request and in the audit trail.'
          }
          confirmLabel={deciding.kind === 'reject' ? 'Turn it down' : 'Approve as an override'}
          requireReason
          busy={busy === deciding.row.id}
          onConfirm={(why) => void act(deciding.row, deciding.kind === 'reject' ? 'reject' : 'approve', deciding.kind === 'reject' ? { reason: why } : { overrideReason: why })}
          onCancel={() => setDeciding(null)}
        />
      )}
    </Section>
  )
}
