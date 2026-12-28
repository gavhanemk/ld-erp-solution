'use client'

import { useEffect, useMemo, useState } from 'react'
import { Boxes, ClipboardList, Combine, Loader2, PackagePlus, Pencil, Plus, Split } from 'lucide-react'
import { api, ApiError, currentUser } from '@/lib/api'
import { cn } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { StepInput } from '@/components/ui/StepInput'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { Section } from '@/components/purchase/Section'
import { CheckPanel } from './CheckPanel'
import { sizesLine, type Carton, type StockItem } from './cartonTypes'

/*
 * Cartons stay flexible until the invoice (28 Dec 2026, the owner: "add, edit, split, merge or adjust cartons until
 * invoicing … do not enforce a fixed carton quantity or size-wise packing rule"): Edit contents, Split into a new
 * carton, Merge into another. In the store, or on a draft challan (whose lines follow). In the Take out window's look.
 */

const key = (itemId: string, sizeId: string, grade: string) => `${itemId}|${sizeId}|${grade === 'B' ? 'B' : 'A'}`
const todayText = () => new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
const num = (v: string) => Math.max(0, Math.floor(Number(v) || 0))

interface Row {
  itemId: string
  code: string
  sizeId: string
  size: string
  grade: 'A' | 'B'
  inside: number
}
/** What is inside a carton, a row a size. */
const rowsOf = (c: Carton): Row[] =>
  c.items.flatMap((it) =>
    it.sizes
      .map((z) => ({ itemId: it.itemId, code: it.code, sizeId: z.sizeId, size: z.code, grade: (it.grade === 'B' ? 'B' : 'A') as 'A' | 'B', inside: z.inside ?? z.qty }))
      .filter((r) => r.inside > 0),
  )

/** Date, who, a note: the top of every carton window. */
function Details({ note, setNote, who, label }: { note: string; setNote: (v: string) => void; who: string | null; label: string }) {
  return (
    <Section icon={ClipboardList} title="Details">
      <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-3">
        <label className="block min-w-0">
          <span className="form-label">Date</span>
          <input className="form-input" value={todayText()} readOnly tabIndex={-1} aria-label="Date" />
        </label>
        <label className="block min-w-0">
          <span className="form-label">{label}</span>
          <input className="form-input" value={who ?? '—'} readOnly tabIndex={-1} aria-label={label} />
        </label>
        <label className="block min-w-0">
          <span className="form-label">Note</span>
          <input className="form-input" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="Optional" />
        </label>
      </div>
    </Section>
  )
}

const whereLine = (c: Carton) => `${c.store.name}${c.order ? ` · ${c.order.soNumber}` : ''}${c.challan ? ` · on ${c.challan.dcNumber}` : ''}`

/**
 * A carton's contents changed: each size to how many there should be, more from the store's loose pieces, fewer
 * back to it, new sizes or items added. Any mix of sizes and any number. On a draft challan, the challan follows.
 */
export function EditCartonDialog({ carton, onClose, onDone }: { carton: Carton; onClose: () => void; onDone: (message: string) => void }) {
  const start = useMemo(() => rowsOf(carton), [carton])
  const [rows, setRows] = useState<Row[]>(start)
  const [typed, setTyped] = useState<Record<string, string>>(() => Object.fromEntries(start.map((r) => [key(r.itemId, r.sizeId, r.grade), String(r.inside)])))
  const [stock, setStock] = useState<StockItem[] | null>(null)
  const [addItem, setAddItem] = useState('')
  const [addSize, setAddSize] = useState('')
  const [addQty, setAddQty] = useState('')
  const [note, setNote] = useState('')
  const [preview, setPreview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const who = (currentUser() as { name?: string } | null)?.name ?? null

  // The store's loose pieces: what can go in.
  useEffect(() => {
    api
      .get<{ data: StockItem[] }>(`/fg-cartons/stock?warehouseId=${encodeURIComponent(carton.store.id)}${carton.order ? `&soId=${encodeURIComponent(carton.order.id)}` : ''}`)
      .then((r) => setStock(r.data))
      .catch(() => setStock([]))
  }, [carton.store.id, carton.order])
  const freeOf = (r: { itemId: string; sizeId: string; grade: string }) =>
    stock?.find((i) => i.id === r.itemId)?.sizes.find((z) => z.sizeId === r.sizeId && (z.grade === 'B' ? 'B' : 'A') === (r.grade === 'B' ? 'B' : 'A'))?.free ?? 0

  const now = rows.reduce((t, r) => t + r.inside, 0)
  const after = rows.reduce((t, r) => t + num(typed[key(r.itemId, r.sizeId, r.grade)] ?? ''), 0)
  const putIn = rows.reduce((t, r) => t + Math.max(0, num(typed[key(r.itemId, r.sizeId, r.grade)] ?? '') - r.inside), 0)
  const back = rows.reduce((t, r) => t + Math.max(0, r.inside - num(typed[key(r.itemId, r.sizeId, r.grade)] ?? '')), 0)
  const tooMany = rows.find((r) => num(typed[key(r.itemId, r.sizeId, r.grade)] ?? '') - r.inside > freeOf(r))

  const pickItem = stock?.find((i) => i.id === addItem) ?? null
  const add = () => {
    if (!pickItem || !addSize) return setError('Pick the item and the size to add.')
    const z = pickItem.sizes.find((s) => `${s.sizeId}|${s.grade}` === addSize)
    if (!z) return
    const k = key(pickItem.id, z.sizeId, z.grade)
    setError(null)
    if (!rows.some((r) => key(r.itemId, r.sizeId, r.grade) === k)) {
      setRows((x) => [...x, { itemId: pickItem.id, code: pickItem.code, sizeId: z.sizeId, size: z.code, grade: z.grade === 'B' ? 'B' : 'A', inside: 0 }])
    }
    setTyped((t) => ({ ...t, [k]: String(num(t[k] ?? '') + (num(addQty) || 1)) }))
    setAddSize('')
    setAddQty('')
  }

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      const lines = rows.map((r) => ({ itemId: r.itemId, sizeId: r.sizeId, grade: r.grade, qty: num(typed[key(r.itemId, r.sizeId, r.grade)] ?? '') }))
      const res = await api.post<{ message: string }>(`/fg-cartons/${carton.id}/edit`, { lines, note: note.trim() || null })
      onDone(res.message)
    } catch (err) {
      setPreview(false)
      setError(err instanceof ApiError ? err.message : 'Could not change the carton.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <FormFrame
      icon={Pencil}
      title={`Edit contents · ${carton.code}`}
      subtitle={`${now} pcs inside · ${whereLine(carton)}`}
      onClose={onClose}
      busy={busy}
      error={error}
      width="max-w-4xl"
      sheet
      primaryInHeader={false}
      primary={
        preview ? (
          <button type="button" className="btn-primary" onClick={() => void save()} disabled={busy}>
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Pencil size={15} />} Confirm: save carton
          </button>
        ) : (
          <button
            type="button"
            className="btn-primary"
            onClick={() => {
              if (!putIn && !back) setError('Change a quantity, or add a size, first.')
              else if (tooMany) setError(`Only ${freeOf(tooMany)} pcs of ${tooMany.code} size ${tooMany.size} are loose in ${carton.store.name}.`)
              else {
                setError(null)
                setPreview(true)
              }
            }}
            disabled={busy}
          >
            <Pencil size={15} /> Save carton{after !== now ? ` · ${after} pcs` : ''}
          </button>
        )
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      }
      footerNote={carton.challan ? `${carton.challan.dcNumber} follows the carton` : 'Pieces out go back to the store, loose'}
    >
      <Details note={note} setNote={setNote} who={who} label="Changed by" />
      {preview && (
        <CheckPanel
          facts={[
            ['Carton', <span key="c" className="font-mono">{carton.code}</span>],
            ['Now', `${now} pcs`],
            ['After', `${after} pcs`],
            ['Put in · back to the store', `${putIn} · ${back} pcs`],
          ]}
          onBack={() => setPreview(false)}
          busy={busy}
        >
          {after === 0 ? `Nothing is left: ${carton.code} becomes Empty${carton.challan ? ` and comes off ${carton.challan.dcNumber}` : ''}.` : `Re-print its sticker if the contents on it are shown.`}
        </CheckPanel>
      )}
      <Section icon={Boxes} title="Contents">
        <p className="text-muted-foreground mb-2 text-xs">Any sizes, any number. More come from the store&apos;s loose pieces; fewer go back to it.</p>
        <div className="border-border overflow-x-auto rounded-lg border">
          <table className="sheet-table w-full min-w-[560px] table-fixed text-sm tabular-nums">
            <colgroup>
              <col />
              <col className="w-[12%]" />
              <col className="w-[14%]" />
              <col className="w-[18%]" />
              <col className="w-[16%]" />
            </colgroup>
            <thead className="bg-secondary/60 text-muted-foreground text-[11px] uppercase tracking-wide">
              <tr>
                <th className="px-3 py-2 text-left font-semibold">Item</th>
                <th className="px-3 py-2 text-left font-semibold">Size</th>
                <th className="px-3 py-2 text-right font-semibold">Inside now</th>
                <th className="px-3 py-2 text-right font-semibold">Should be</th>
                <th className="px-3 py-2 text-right font-semibold">Loose in store</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const k = key(r.itemId, r.sizeId, r.grade)
                const v = num(typed[k] ?? '')
                const over = v - r.inside > freeOf(r)
                return (
                  <tr key={k} className="border-border border-t">
                    <td className="truncate px-3 py-2">
                      <span className="font-mono text-xs">{r.code}</span>
                      {r.grade === 'B' && <span className="badge-purple ml-1.5">B</span>}
                    </td>
                    <td className="text-foreground px-3 py-2 font-semibold">{r.size}</td>
                    <td className="px-3 py-2 text-right">{r.inside}</td>
                    <td className="px-3 py-1.5">
                      <StepInput
                        className={cn('form-input h-8 text-right', over && 'border-destructive/60', v !== r.inside && !over && 'border-primary/60')}
                        value={typed[k] ?? ''}
                        onValueChange={(x) => setTyped((t) => ({ ...t, [k]: x }))}
                        aria-label={`${r.code} size ${r.size}, should be`}
                      />
                    </td>
                    <td className={cn('px-3 py-2 text-right', over ? 'text-destructive' : 'text-muted-foreground')}>{stock ? freeOf(r) : '…'}</td>
                  </tr>
                )
              })}
            </tbody>
            <tfoot>
              <tr className="border-border bg-secondary/40 border-t">
                <td className="text-foreground px-3 py-2 font-semibold" colSpan={2}>
                  In all
                </td>
                <td className="text-foreground px-3 py-2 text-right font-semibold">{now}</td>
                <td className="text-primary px-3 py-2 text-right font-semibold">{after} pcs</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
        {/* Another size, or another item, from the store's loose pieces. */}
        <div className="mt-3 grid grid-cols-1 items-end gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_110px_auto]">
          <label className="block min-w-0">
            <span className="form-label">Add an item</span>
            <SmartSelect className="form-input" value={addItem} onChange={(e) => { setAddItem(e.target.value); setAddSize('') }} aria-label="Add an item">
              <option value="">{stock === null ? 'Loading the store…' : 'Pick an item'}</option>
              {(stock ?? []).map((i) => (
                <option key={i.id} value={i.id}>
                  {i.code} — {i.name}
                  {i.colour ? ` · ${i.colour}` : ''}
                </option>
              ))}
            </SmartSelect>
          </label>
          <label className="block min-w-0">
            <span className="form-label">Size</span>
            <SmartSelect className="form-input" value={addSize} onChange={(e) => setAddSize(e.target.value)} aria-label="Size to add">
              <option value="">Size</option>
              {(pickItem?.sizes ?? []).map((z) => (
                <option key={`${z.sizeId}|${z.grade}`} value={`${z.sizeId}|${z.grade}`}>
                  {z.code}
                  {z.grade === 'B' ? ' B' : ''} · {z.free} loose
                </option>
              ))}
            </SmartSelect>
          </label>
          <label className="block min-w-0">
            <span className="form-label">Pieces</span>
            <StepInput className="form-input text-right" value={addQty} onValueChange={setAddQty} placeholder="1" aria-label="Pieces to add" />
          </label>
          <button type="button" className="btn-secondary h-10" onClick={add}>
            <Plus size={15} /> Add
          </button>
        </div>
      </Section>
    </FormFrame>
  )
}

/** Part of a carton moved into a new carton, with its own number and sticker. */
export function SplitCartonDialog({ carton, onClose, onDone }: { carton: Carton; onClose: () => void; onDone: (message: string, madeId?: string) => void }) {
  const rows = useMemo(() => rowsOf(carton), [carton])
  const [typed, setTyped] = useState<Record<string, string>>({})
  const [note, setNote] = useState('')
  const [preview, setPreview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const who = (currentUser() as { name?: string } | null)?.name ?? null
  const inside = rows.reduce((t, r) => t + r.inside, 0)
  const moving = rows.reduce((t, r) => t + Math.min(r.inside, num(typed[key(r.itemId, r.sizeId, r.grade)] ?? '')), 0)
  const over = rows.find((r) => num(typed[key(r.itemId, r.sizeId, r.grade)] ?? '') > r.inside)

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      const lines = rows.map((r) => ({ itemId: r.itemId, sizeId: r.sizeId, grade: r.grade, qty: num(typed[key(r.itemId, r.sizeId, r.grade)] ?? '') })).filter((l) => l.qty > 0)
      const res = await api.post<{ message: string; data: { toId: string } }>(`/fg-cartons/${carton.id}/split`, { lines, note: note.trim() || null })
      onDone(res.message, res.data.toId)
    } catch (err) {
      setPreview(false)
      setError(err instanceof ApiError ? err.message : 'Could not split the carton.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <FormFrame
      icon={Split}
      title={`Split · ${carton.code}`}
      subtitle={`${inside} pcs inside · ${whereLine(carton)}`}
      onClose={onClose}
      busy={busy}
      error={error}
      width="max-w-3xl"
      sheet
      primaryInHeader={false}
      primary={
        preview ? (
          <button type="button" className="btn-primary" onClick={() => void save()} disabled={busy}>
            {busy ? <Loader2 size={15} className="animate-spin" /> : <PackagePlus size={15} />} Confirm: new carton
          </button>
        ) : (
          <button
            type="button"
            className="btn-primary"
            onClick={() => {
              if (!moving) setError('Type how many pieces of each size go into the new carton.')
              else if (over) setError(`Only ${over.inside} pcs of ${over.code} size ${over.size} are inside.`)
              else if (moving >= inside) setError(`That is everything in ${carton.code}: leave some pieces in it.`)
              else {
                setError(null)
                setPreview(true)
              }
            }}
            disabled={busy}
          >
            <Split size={15} /> Split{moving ? ` · ${moving} pcs` : ''}
          </button>
        )
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      }
      footerNote="The new carton gets its own number: print its sticker"
    >
      <Details note={note} setNote={setNote} who={who} label="Split by" />
      {preview && (
        <CheckPanel
          facts={[
            ['From', <span key="c" className="font-mono">{carton.code}</span>],
            ['Into a new carton', `${moving} pcs`],
            ['Left in it', `${inside - moving} pcs`],
            ['Store', carton.store.name],
          ]}
          onBack={() => setPreview(false)}
          busy={busy}
        >
          The new carton stays with {carton.code}: same store and order{carton.challan ? `, and on ${carton.challan.dcNumber}` : ''}.
        </CheckPanel>
      )}
      <Section icon={Boxes} title="Pieces into the new carton">
        <div className="border-border overflow-x-auto rounded-lg border">
          <table className="sheet-table w-full min-w-[480px] table-fixed text-sm tabular-nums">
            <colgroup>
              <col />
              <col className="w-[14%]" />
              <col className="w-[16%]" />
              <col className="w-[24%]" />
            </colgroup>
            <thead className="bg-secondary/60 text-muted-foreground text-[11px] uppercase tracking-wide">
              <tr>
                <th className="px-3 py-2 text-left font-semibold">Item</th>
                <th className="px-3 py-2 text-left font-semibold">Size</th>
                <th className="px-3 py-2 text-right font-semibold">Inside</th>
                <th className="px-3 py-2 text-right font-semibold">Into the new carton</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const k = key(r.itemId, r.sizeId, r.grade)
                return (
                  <tr key={k} className="border-border border-t">
                    <td className="truncate px-3 py-2">
                      <span className="font-mono text-xs">{r.code}</span>
                      {r.grade === 'B' && <span className="badge-purple ml-1.5">B</span>}
                    </td>
                    <td className="text-foreground px-3 py-2 font-semibold">{r.size}</td>
                    <td className="px-3 py-2 text-right">{r.inside}</td>
                    <td className="px-3 py-1.5">
                      <StepInput
                        className={cn('form-input h-8 text-right', num(typed[k] ?? '') > r.inside && 'border-destructive/60')}
                        value={typed[k] ?? ''}
                        onValueChange={(x) => setTyped((t) => ({ ...t, [k]: x }))}
                        aria-label={`${r.code} size ${r.size}, into the new carton`}
                      />
                    </td>
                  </tr>
                )
              })}
            </tbody>
            <tfoot>
              <tr className="border-border bg-secondary/40 border-t">
                <td className="text-foreground px-3 py-2 font-semibold" colSpan={2}>
                  In all
                </td>
                <td className="text-foreground px-3 py-2 text-right font-semibold">{inside}</td>
                <td className="text-primary px-3 py-2 text-right font-semibold">{moving} pcs</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </Section>
    </FormFrame>
  )
}

/** Everything in this carton moved into another of the same store, owner and order. */
export function MergeCartonDialog({ carton, onClose, onDone }: { carton: Carton; onClose: () => void; onDone: (message: string) => void }) {
  const [others, setOthers] = useState<Carton[] | null>(null)
  const [into, setInto] = useState('')
  const [note, setNote] = useState('')
  const [preview, setPreview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const who = (currentUser() as { name?: string } | null)?.name ?? null
  const inside = carton.inside ?? carton.pieces

  // The cartons it can go into: same store, in the store or on the same draft challan, the same order or none.
  useEffect(() => {
    api
      .get<{ data: Carton[] }>(`/fg-cartons?status=PACKED&warehouseId=${encodeURIComponent(carton.store.id)}`)
      .then((r) =>
        setOthers(
          r.data.filter(
            (c) =>
              c.id !== carton.id &&
              (c.status === 'PACKED' || c.status === 'OPEN') &&
              (c.challan?.id ?? null) === (carton.challan?.id ?? null) &&
              (!c.order || !carton.order || c.order.id === carton.order.id),
          ),
        ),
      )
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not list the cartons.'))
  }, [carton])
  const target = others?.find((c) => c.id === into) ?? null

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message: string }>(`/fg-cartons/${carton.id}/merge`, { intoId: into, note: note.trim() || null })
      onDone(res.message)
    } catch (err) {
      setPreview(false)
      setError(err instanceof ApiError ? err.message : 'Could not merge the cartons.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <FormFrame
      icon={Combine}
      title={`Merge · ${carton.code}`}
      subtitle={`${inside} pcs inside · ${whereLine(carton)}`}
      onClose={onClose}
      busy={busy}
      error={error}
      width="max-w-3xl"
      sheet
      primaryInHeader={false}
      primary={
        preview ? (
          <button type="button" className="btn-primary" onClick={() => void save()} disabled={busy}>
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Combine size={15} />} Confirm: merge
          </button>
        ) : (
          <button
            type="button"
            className="btn-primary"
            onClick={() => {
              if (!target) setError('Pick the carton it goes into.')
              else {
                setError(null)
                setPreview(true)
              }
            }}
            disabled={busy}
          >
            <Combine size={15} /> Merge{target ? ` into ${target.code}` : ''}
          </button>
        )
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      }
      footerNote={`${carton.code} becomes Empty`}
    >
      <Details note={note} setNote={setNote} who={who} label="Merged by" />
      {preview && target && (
        <CheckPanel
          facts={[
            ['From', <span key="f" className="font-mono">{carton.code}</span>],
            ['Into', <span key="t" className="font-mono">{target.code}</span>],
            ['Moving', `${inside} pcs`],
            [`${target.code} after`, `${(target.inside ?? target.pieces) + inside} pcs`],
          ]}
          onBack={() => setPreview(false)}
          busy={busy}
        >
          Re-print {target.code}&apos;s sticker if the contents on it are shown.
        </CheckPanel>
      )}
      <Section icon={Boxes} title="Into which carton">
        <p className="text-muted-foreground mb-2 text-xs">
          Same store{carton.order ? `, ${carton.order.soNumber} or no order` : ''}
          {carton.challan ? `, on ${carton.challan.dcNumber}` : ', in the store'}.
        </p>
        {others === null ? (
          <p className="text-muted-foreground flex items-center gap-2 text-sm">
            <Loader2 size={14} className="animate-spin" /> Looking…
          </p>
        ) : !others.length ? (
          <p className="text-muted-foreground text-sm">No other carton here it can go into.</p>
        ) : (
          <ul className="border-border divide-border divide-y rounded-lg border">
            {others.map((c) => (
              <li key={c.id}>
                <label className={cn('flex cursor-pointer items-center gap-3 px-3 py-2.5 text-sm', into === c.id && 'bg-primary/5')}>
                  <input type="radio" name="merge-into" className="accent-primary" checked={into === c.id} onChange={() => setInto(c.id)} aria-label={`Into ${c.code}`} />
                  <span className="text-foreground w-24 shrink-0 font-mono text-xs font-semibold">{c.code}</span>
                  <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">
                    {c.items.map((it) => `${it.code} ${sizesLine(it.sizes.map((z) => ({ code: z.code, qty: z.inside ?? z.qty })).filter((z) => z.qty > 0))}`).join(' · ')}
                  </span>
                  <span className="text-foreground tabular-nums">{c.inside ?? c.pieces} pcs</span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </FormFrame>
  )
}

/** The three as row actions' windows on a list (cartons page, challan window). */
export type CartonChange = { kind: 'edit' | 'split' | 'merge'; carton: Carton }
export function CartonChangeWindow({ change, onClose, onDone }: { change: CartonChange; onClose: () => void; onDone: (message: string, madeId?: string) => void }) {
  if (change.kind === 'edit') return <EditCartonDialog carton={change.carton} onClose={onClose} onDone={onDone} />
  if (change.kind === 'split') return <SplitCartonDialog carton={change.carton} onClose={onClose} onDone={onDone} />
  return <MergeCartonDialog carton={change.carton} onClose={onClose} onDone={onDone} />
}

