'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { CheckCircle2, Loader2 } from 'lucide-react'
import { api } from '@/lib/api'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { packWord, qtyText, type PackageDetail } from './packageTypes'

export type IssueLine = PackageDetail['requisitions'][number]
type Receivers = { department: { id: string; name: string }; contractors: Array<{ id: string; label: string; onOrder: boolean }>; default: { kind: string; id: string } }

const day = (d: string) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
const r3 = (n: number) => Math.round(n * 1000) / 1000

/**
 * Issuing one scanned sticker against a requisition — the one step every way
 * in ends on (19 Dec 2026, the owner: scan or select the sticker, see what is
 * on it, enter how much, confirm). The same on a desk and on a phone: the
 * requisition it goes to, how much is on the sticker against how much is still
 * needed, the quantity (filled in with what can go), what will happen to the
 * sticker, whom it goes to when the roll stays tracked on the floor, and one
 * Confirm button. Nothing is issued until Confirm is pressed.
 */
export function IssueStep({
  pkg,
  lines,
  busy,
  onConfirm,
  autoFocus = false,
  none,
}: {
  pkg: PackageDetail
  /** The requisition lines this sticker may go to; one is chosen for you, several are offered. */
  lines: IssueLine[]
  busy: boolean
  onConfirm: (b: { line: IssueLine; qty: number; toContractorId?: string | null }) => void
  /** Straight into the quantity box: on a desk, where a scanner gun's Enter follows. */
  autoFocus?: boolean
  /** Shown when no requisition wants this item. */
  none?: ReactNode
}) {
  const only = lines.length === 1 ? lines[0] : null
  const [lineId, setLineId] = useState(only?.lineId ?? '')
  const line = lines.find((l) => l.lineId === lineId) ?? null
  const fill = (l: IssueLine) => String(r3(Math.min(l.owed, pkg.qty)))
  const [qty, setQty] = useState(only ? fill(only) : '')
  const n = Number(qty) || 0
  const boxId = `issue-qty-${pkg.id}`
  // Confirm pressed with something missing: what is missing is said under the box (never a silent refusal).
  const [tried, setTried] = useState(false)

  // A roll kept tracked on the floor goes to someone (docs/16 R2): the department, or a contractor.
  const [receivers, setReceivers] = useState<Receivers | null>(null)
  const [toWhom, setToWhom] = useState('')
  useEffect(() => {
    setReceivers(null)
    if (!pkg.keepsOnFloor || !line) return
    let live = true
    api
      .get<{ data: Receivers }>(`/packages/requisitions/${line.mrId}/receivers`)
      .then((r) => {
        if (!live) return
        setReceivers(r.data)
        setToWhom(r.data.default.kind === 'CONTRACTOR' ? r.data.default.id : '')
      })
      .catch(() => live && setReceivers(null))
    return () => {
      live = false
    }
  }, [pkg.keepsOnFloor, line?.mrId]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!lines.length) return <>{none ?? null}</>

  const unit = pkg.unit
  const kind = packWord(pkg.packType).toLowerCase()
  const toName = receivers ? (receivers.contractors.find((c) => c.id === toWhom)?.label ?? `${receivers.department.name} department`) : line?.department || line?.mrNumber || ''
  const left = r3(pkg.qty - n)
  const problem = !line
    ? 'Choose the requisition it goes to.'
    : !(n > 0)
      ? 'Enter how much to issue.'
      : n > pkg.qty + 1e-9
        ? `Only ${qtyText(pkg.qty)} ${unit} is on this sticker.`
        : n > line.owed + 1e-9
          ? `${line.mrNumber} needs only ${qtyText(line.owed)} ${unit} more.`
          : null
  // What happens to the sticker, said before Confirm, never after.
  const outcome = !line || problem
    ? null
    : pkg.keepsOnFloor
      ? left > 0.0005
        ? `The ${qtyText(n)} ${unit} issued is cut off onto a new sticker of its own, which prints when you confirm — stick it on the piece. ${qtyText(left)} ${unit} stays on ${pkg.code}.`
        : `The whole ${kind} goes with this sticker. It stays tracked on the floor and is theirs once they count it in.`
      : left > 0.0005
        ? `${qtyText(left)} ${unit} will stay on this sticker, ${pkg.code}.`
        : `${pkg.code} will be empty: all of it goes.`
  const confirm = () => {
    if (busy) return
    if (problem || !line) {
      setTried(true)
      return document.getElementById(boxId)?.focus()
    }
    onConfirm({ line, qty: n, ...(pkg.keepsOnFloor ? { toContractorId: toWhom || null } : {}) })
  }
  // The quick choice people use: all it still needs, or all the sticker has when that is less.
  const quick = line ? r3(Math.min(line.owed, pkg.qty)) : 0

  return (
    <div className="space-y-4">
      {/* The two figures the quantity is decided by: what is on the sticker shows the moment it is scanned. */}
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-lg border border-border bg-card px-3 py-2">
          <div className="text-xs text-muted-foreground">Available on this sticker</div>
          <div className="text-2xl font-bold tabular-nums text-foreground">
            {qtyText(pkg.qty)} <span className="text-sm font-semibold text-muted-foreground">{unit}</span>
          </div>
        </div>
        <div className="rounded-lg border border-border bg-card px-3 py-2">
          {line ? (
            <>
              <div className="text-xs text-muted-foreground">{line.mrNumber} still needs</div>
              <div className="text-2xl font-bold tabular-nums text-foreground">
                {qtyText(line.owed)} <span className="text-sm font-semibold text-muted-foreground">{unit}</span>
              </div>
            </>
          ) : (
            <>
              <div className="text-xs text-muted-foreground">Still needed</div>
              <div className="text-sm font-medium text-foreground">{lines.length} requisitions want it — choose which one below.</div>
            </>
          )}
        </div>
      </div>

      <div>
        <p className="form-label">Issue against</p>
        <div className="grid gap-2 md:grid-cols-2">
          {lines.map((r) => (
            <button
              key={r.lineId}
              type="button"
              onClick={() => {
                setLineId(r.lineId)
                setQty(fill(r))
              }}
              className={`min-h-[56px] rounded-lg border p-3 text-left transition-colors ${
                lineId === r.lineId ? 'border-primary bg-primary/10 ring-2 ring-primary/30' : 'border-border bg-card hover:border-primary/50'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-semibold text-foreground">{r.mrNumber}</span>
                <span className="text-sm font-semibold text-foreground">
                  needs {qtyText(r.owed)} {unit}
                </span>
              </div>
              <div className="mt-0.5 text-sm text-muted-foreground">
                {[r.department, r.moNumber, r.soNumber, r.styleNo ? `Style ${r.styleNo}` : null, r.requiredDate ? `by ${day(r.requiredDate)}` : null].filter(Boolean).join(' · ')}
              </div>
            </button>
          ))}
        </div>
      </div>

      {line && (
        <>
          <div className="space-y-2">
            <label className="form-label" htmlFor={boxId}>
              Issue quantity
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-44">
                <StepInput
                  id={boxId}
                  className="form-input h-12 pr-12 text-xl font-semibold"
                  value={qty}
                  onValueChange={setQty}
                  max={quick}
                  decimals
                  autoFocus={autoFocus}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter') return
                    e.preventDefault()
                    confirm()
                  }}
                  aria-label="Issue quantity"
                />
                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">{unit}</span>
              </div>
              {Math.abs(n - quick) > 0.0005 && (
                <button type="button" className="btn-secondary h-12" onClick={() => setQty(String(quick))}>
                  {quick + 1e-9 >= pkg.qty ? `All of it (${qtyText(quick)})` : `All it needs (${qtyText(quick)})`}
                </button>
              )}
            </div>
            {problem && (n > 0 || tried) ? <p className="text-sm font-medium text-red-500">{problem}</p> : outcome && <p className="text-sm text-muted-foreground">{outcome}</p>}
          </div>

          {pkg.keepsOnFloor && receivers && (
            <div className="max-w-md">
              <label className="form-label">Issue to</label>
              <SmartSelect className="form-input h-12" value={toWhom} onChange={(e) => setToWhom(e.target.value)}>
                <option value="">{receivers.department.name} department</option>
                {receivers.contractors.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                    {c.onOrder ? ' (on this order)' : ''}
                  </option>
                ))}
              </SmartSelect>
            </div>
          )}

          <button type="button" className="btn-primary h-12 w-full justify-center text-base sm:w-auto" onClick={confirm} disabled={busy}>
            {busy ? <Loader2 size={18} className="animate-spin" /> : <CheckCircle2 size={18} />}
            Confirm issue{n > 0 ? ` · ${qtyText(n)} ${unit}` : ''}
            {toName ? ` to ${toName}` : ''}
          </button>
        </>
      )}
    </div>
  )
}
