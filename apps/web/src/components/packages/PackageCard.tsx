'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  History,
  Loader2,
  MapPin,
  MoreHorizontal,
  PackageCheck,
  PackageMinus,
  PencilLine,
  Plus,
  Printer,
  Scissors,
  ShieldAlert,
  Trash2,
} from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { itemShade } from '@/lib/items'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { QrCode } from './QrCode'
import { RollDetailsDialog } from '@/components/purchase/RollDetailsDialog'
import { RackInput } from './RackInput'
import { FifoOverride, isFifoStop } from './FifoOverride'
import { FloorPanel } from './FloorPanel'
import { PACK_TYPES, STATUS, openPrintTab, packLabel, packWord, printLabels, printOutward, qtyText, type OutwardRef, type PackageDetail } from './packageTypes'

/** What an action prints: a label for stock that went out, and the stickers that changed. */
type Prints = (d: PackageDetail) => { out?: OutwardRef | null; ids: string[] }

type Action = 'issue' | 'move' | 'split' | 'floor' | 'history' | 'more'

const MOVE_LABEL: Record<string, string> = {
  CREATED: 'Labelled',
  ISSUED: 'Issued',
  TRANSFERRED: 'Moved',
  SPLIT: 'Split',
  SPLIT_FROM: 'Cut from another package',
  EARMARKED: 'Brand share changed',
  CORRECTED: 'Quantity corrected',
  VOIDED: 'Label withdrawn',
  RACKED: 'Rack',
  PRINTED: 'Printed again',
  RELEASED: 'Taken off hold',
  MERGED_INTO: 'Put together into another package',
  MERGED_FROM: 'Made by putting packages together',
  EDITED: 'Details corrected',
  // Off the rack on the floor (docs/16 Phase 2).
  HANDED_OVER: 'Handed over',
  COUNTED_IN: 'Counted in',
  CONSUMED: 'Laid on a lay',
  LOSS: 'Lost',
  RETURNED: 'Back in a store',
}

const day = (d: string | null) =>
  d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'
const when = (d: string) =>
  new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

/**
 * One scanned package and what can be done with it.
 *
 * Nothing moves because a sticker was scanned. Each action asks for its
 * quantity, shows what will be left, and saves only when confirmed.
 */
export function PackageCard({
  pkg,
  onChange,
  onDone,
}: {
  pkg: PackageDetail
  /** The package as it stands after an action. */
  onChange: (pkg: PackageDetail) => void
  /** A short message to show after an action. */
  onDone: (message: string) => void
}) {
  const live = pkg.status === 'IN_STOCK'
  const onFloor = pkg.status === 'ON_FLOOR'
  const held = Boolean(pkg.held)
  // Held because it came back from a job worker and waits for inspection, not because it was rejected.
  const toInspect = pkg.grade === 'Q'
  // A roll on the floor opens on what can be done with it there; one with a difference to settle too.
  const floorWork = onFloor || (pkg.floor?.handovers ?? []).some((h) => h.status === 'COUNTED' && h.openQty > 0.0005)
  const [action, setAction] = useState<Action | null>(floorWork ? 'floor' : live && !held ? 'issue' : 'history')
  // Roll details (10 Dec 2026), over the sticker's details.
  const [rollsOpen, setRollsOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The rack box, open while the rack is being changed.
  const [rack, setRack] = useState<string | null>(null)
  // FIFO stopped the action: the server's words, and the same action again with the store manager's reason.
  const [fifo, setFifo] = useState<{ message: string; retry: (reason: string) => void } | null>(null)

  const st = STATUS[pkg.status] ?? { label: pkg.status, cls: 'badge-neutral' }
  const editable = can('inventory', 'edit')

  /** Saves an action. `prints` names what it prints, in a tab opened on the click. True once saved. */
  const run = async (path: string, body: unknown, prints?: Prints): Promise<boolean> => {
    setBusy(true)
    setError(null)
    setFifo(null)
    const tab = prints ? openPrintTab() : null
    try {
      // A hand-over's own actions (count in, settle) are addressed by the hand-over.
      const url = path.startsWith('handovers/') ? `/packages/${path}` : `/packages/${pkg.id}/${path}`
      const res = await api.post<{ message: string; data: PackageDetail }>(url, body)
      onChange(res.data)
      onDone(res.message)
      if (prints) {
        const p = prints(res.data)
        printOutward(p.out ?? null, p.ids, tab)
      }
      return true
    } catch (err) {
      tab?.close()
      if (err instanceof ApiError && isFifoStop(err.code)) {
        setFifo({ message: err.message, retry: (reason) => void run(path, { ...(body as object), fifoReason: reason }, prints) })
      } else setError(err instanceof ApiError ? err.message : 'Could not save. Is the API running?')
      return false
    } finally {
      setBusy(false)
    }
  }

  const saveRack = async (value: string | null) => {
    if (await run('rack', { rack: value })) setRack(null)
  }

  const tabs: Array<{ key: Action; label: string; icon: typeof History; show: boolean }> = [
    { key: 'issue', label: 'Issue', icon: PackageMinus, show: live && editable && !held },
    { key: 'move', label: 'Move', icon: ArrowLeftRight, show: live && editable && !held },
    { key: 'split', label: 'Split / Repack', icon: Scissors, show: live && editable },
    { key: 'floor', label: pkg.floor?.inTransit ? 'Count in' : 'On the floor', icon: PackageCheck, show: Boolean(pkg.floor) && floorWork },
    { key: 'history', label: 'History', icon: History, show: true },
    { key: 'more', label: 'More', icon: MoreHorizontal, show: editable && pkg.status !== 'VOID' },
  ]

  return (
    <div className="glass-card overflow-hidden p-0">
      {/* What it is, readable at arm's length. */}
      <div className="flex flex-col gap-4 border-b border-border p-4 sm:flex-row sm:items-start">
        <div className="mx-auto w-28 shrink-0 rounded-lg bg-white p-1.5 sm:mx-0">
          {/* The printed sticker's own QR, so scanning this screen opens the same as scanning the roll. */}
          <QrCode text={pkg.qr ?? pkg.code} />
        </div>
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-lg font-bold tracking-wide text-primary">{pkg.code}</span>
            <span className={`badge ${st.cls}`}>{st.label}</span>
            <span className="badge badge-neutral">{packLabel(pkg.packType)}</span>
            {pkg.ownerCustomer && <span className="badge badge-purple">Job Work In · {pkg.ownerCustomer.name}</span>}
            {held && live && (
              <span
                className="badge badge-warning"
                title={
                  toInspect
                    ? 'Back from a job worker: not issued, moved or sent until it is inspected (Job Work Out → To inspect)'
                    : 'Rejected at receipt or held: not issued or moved until an approver releases it'
                }
              >
                <ShieldAlert size={12} className="mr-1 inline" /> {toInspect ? 'To inspect' : 'Held'}
              </span>
            )}
            {live && (pkg.changedSincePrint?.length ?? 0) > 0 && (
              <span className="badge badge-warning" title={`Since its sticker was printed: ${pkg.changedSincePrint!.join(', ')}`}>
                Reprint: {pkg.changedSincePrint!.join(', ')}
              </span>
            )}
          </div>
          <h2 className="text-xl font-semibold leading-tight text-foreground">{pkg.item.name}</h2>
          {/* A fabric's design and colour (a thread's colour): what tells this roll from another of the same name. */}
          {itemShade(pkg.item) && <p className="text-sm font-medium text-foreground">{itemShade(pkg.item)}</p>}
          <p className="text-sm text-muted-foreground">
            <span className="font-mono">{pkg.item.code}</span>
            {pkg.item.category ? ` · ${pkg.item.category.name}` : ''}
            {pkg.lotNo ? ` · Lot ${pkg.lotNo}` : ''}
          </p>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1 pt-1 text-sm sm:grid-cols-3">
            <Fact label="Remaining Qty">
              <span className="text-2xl font-bold text-foreground">{qtyText(pkg.qty)}</span>{' '}
              <span className="text-muted-foreground">{pkg.unit}</span>
            </Fact>
            {pkg.reservation && (
              <Fact label="Available Qty">
                {qtyText(pkg.reservation.freeQty)} {pkg.unit}
                <span className="text-muted-foreground block text-[11px] font-normal normal-case tracking-normal">of {pkg.item.name} in {pkg.warehouse.name}</span>
              </Fact>
            )}
            {pkg.reservation && pkg.reservation.reservedQty > 0 && (
              <Fact label="Reserved Qty">
                <span className="warn-text">
                  {qtyText(pkg.reservation.reservedQty)} {pkg.unit}
                </span>
                <span className="text-muted-foreground block text-[11px] font-normal normal-case tracking-normal">for other requisitions — see Inventory → Reservations</span>
              </Fact>
            )}
            {onFloor && pkg.floor ? (
              <>
                <Fact label={pkg.floor.inTransit ? 'On its way to' : 'With'}>
                  <span className="font-semibold">{pkg.floor.inTransit ? pkg.floor.inTransit.to : (pkg.floor.holder?.name ?? '—')}</span>
                </Fact>
                {pkg.floor.mo && (
                  <Fact label="For">
                    <Link href={`/production/orders/${pkg.floor.mo.id}`} className="font-mono text-primary hover:underline">
                      {pkg.floor.mo.moNumber}
                    </Link>
                  </Fact>
                )}
                <Fact label="Came from">{pkg.warehouse.name}</Fact>
              </>
            ) : (
              <Fact label="Location">{pkg.warehouse.name}</Fact>
            )}
            <Fact label="Rack">
              {pkg.rack ? <span className="font-semibold">{pkg.rack}</span> : <span className="text-muted-foreground">Not on a rack</span>}
              {live && editable && rack === null && (
                <button type="button" className="ml-2 text-xs font-semibold text-primary hover:underline" onClick={() => setRack(pkg.rack ?? '')}>
                  {pkg.rack ? 'Change' : 'Put on a rack'}
                </button>
              )}
            </Fact>
            <Fact label="Labelled Qty">
              {qtyText(pkg.initialQty)} {pkg.unit}
            </Fact>
            {pkg.barcode && <Fact label="Barcode">{pkg.barcode}</Fact>}
            {pkg.notes && pkg.sourceType === 'GRN' && <Fact label="Receipt Note">{pkg.notes}</Fact>}
            {pkg.roll && (
              // Named for what it is (18 Dec 2026): a carton of buttons is not a roll.
              <Fact label={`${packWord(pkg.packType)} Number`}>
                <span className="font-semibold">
                  {packWord(pkg.packType)} {pkg.roll.rollNo}
                  {pkg.roll.of ? ` of ${pkg.roll.of}` : pkg.roll.inLot ? ` · ${pkg.roll.inLot} in lot` : ''}
                </span>
                <button type="button" className="text-primary ml-2 text-xs font-semibold hover:underline" onClick={() => setRollsOpen(true)}>
                  {packWord(pkg.packType)} details
                </button>
                {rollsOpen && <RollDetailsDialog grnId={pkg.roll.grnId} kind={pkg.roll.kind ?? 'PURCHASE'} onClose={() => setRollsOpen(false)} />}
              </Fact>
            )}
            {pkg.grn && (
              <Fact label="Received Date">
                {pkg.grn.grnNumber} · {day(pkg.grn.grnDate)}
                {(pkg.grn.supplier ?? pkg.grn.po?.supplier) ? ` · ${(pkg.grn.supplier ?? pkg.grn.po?.supplier)!.name}` : ''}
              </Fact>
            )}
            {pkg.parent && (
              <Fact label="Cut from">
                <Link href={`/inventory/scan?code=${pkg.parent.code}`} className="font-mono text-primary hover:underline">
                  {pkg.parent.code}
                </Link>
              </Fact>
            )}
            {(pkg.mergedFrom?.length ?? 0) > 0 && (
              <Fact label="Put together from">
                {pkg.mergedFrom!.map((m, i) => (
                  <span key={m.id}>
                    {i > 0 && ', '}
                    <Link href={`/inventory/scan?code=${m.code}`} className="font-mono text-primary hover:underline">
                      {m.code}
                    </Link>
                  </span>
                ))}
              </Fact>
            )}
          </div>
          {rack !== null && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <RackInput value={rack} onChange={setRack} racks={pkg.racks} autoFocus className="form-input h-10 w-36" onEnter={() => rack.trim() && void saveRack(rack)} />
              <button type="button" className="btn-primary h-10" disabled={busy || !rack.trim()} onClick={() => void saveRack(rack)}>
                {busy ? <Loader2 size={15} className="animate-spin" /> : <MapPin size={15} />} Save rack
              </button>
              {pkg.rack && (
                <button type="button" className="btn-ghost h-10" disabled={busy} onClick={() => void saveRack(null)}>
                  Take off rack
                </button>
              )}
              <button type="button" className="btn-ghost h-10" disabled={busy} onClick={() => setRack(null)}>
                Cancel
              </button>
            </div>
          )}
          {/* The packages claim more than the store holds: something left unscanned. */}
          {pkg.position.loose < -0.0005 && (
            <p className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-sm warn-text">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" />
              The packages of this item in {pkg.warehouse.name} add up to {qtyText(pkg.position.inPackages)} {pkg.unit}, but the store holds{' '}
              {qtyText(pkg.position.inStore)}. Some was issued without scanning. Scan each package and correct its quantity.
            </p>
          )}
        </div>
        {live && (
          <button
            type="button"
            className={`${(pkg.changedSincePrint?.length ?? 0) > 0 ? 'btn-primary' : 'btn-secondary'} shrink-0 self-start`}
            onClick={() => printLabels([pkg.id])}
          >
            <Printer size={15} /> {(pkg.changedSincePrint?.length ?? 0) > 0 ? 'Print again' : 'Print label'}
          </button>
        )}
      </div>

      {/* The actions this package allows. */}
      {/* Wraps on a phone rather than scrolling, so no action is hidden off the edge. */}
      <div className="flex flex-wrap gap-1 border-b border-border bg-secondary/40 px-2 pt-2">
        {tabs
          .filter((t) => t.show)
          .map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => {
                setAction(t.key)
                setError(null)
                setFifo(null)
              }}
              className={`flex shrink-0 items-center gap-2 rounded-t-lg px-4 py-2.5 text-sm font-semibold transition-colors ${
                action === t.key ? 'bg-card text-primary shadow-sm' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <t.icon size={16} /> {t.label}
            </button>
          ))}
      </div>

      <div className="p-4">
        {error && (
          <p className="mb-3 flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-500/5 p-3 text-sm text-red-400">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" /> {error}
          </p>
        )}
        {fifo && (
          <div className="mb-3">
            <FifoOverride message={fifo.message} busy={busy} onAllow={fifo.retry} />
          </div>
        )}
        {held && live && action !== 'history' && action !== 'more' && action !== 'split' && (
          <p className="mb-3 text-sm warn-text">
            {toInspect
              ? 'To inspect: it came back from a job worker, and cannot be issued or moved until it is inspected.'
              : 'Held: it cannot be issued or moved until an approver releases it.'}
          </p>
        )}
        {(pkg.status === 'SPLIT' || pkg.status === 'MERGED') && (
          <p className="mb-3 rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm text-foreground">
            This sticker is retired: {pkg.status === 'MERGED' ? 'its package was put together with others' : 'its roll was split'}.{' '}
            {pkg.replacedBy?.length ? (
              <>
                {pkg.status === 'MERGED' ? 'Its stock is now on' : 'What is left of it now carries'}{' '}
                {pkg.replacedBy.map((r, i) => (
                  <span key={r.code}>
                    {i > 0 && ', '}
                    <Link href={`/inventory/scan?code=${r.code}`} className="font-mono text-primary hover:underline">
                      {r.code}
                    </Link>{' '}
                    ({qtyText(r.qty)} {pkg.unit})
                  </span>
                ))}
                . Scan that sticker instead.
              </>
            ) : pkg.mergedInto ? (
              <>
                It went into{' '}
                <Link href={`/inventory/scan?code=${pkg.mergedInto.code}`} className="font-mono text-primary hover:underline">
                  {pkg.mergedInto.code}
                </Link>
                , which is no longer in stock.
              </>
            ) : (
              'Nothing of it is left in stock.'
            )}
          </p>
        )}
        {!live && !onFloor && action !== 'history' && action !== 'more' && action !== 'floor' && pkg.status !== 'SPLIT' && pkg.status !== 'MERGED' && (
          <p className="text-sm text-muted-foreground">This package has nothing in it, so it cannot be issued, moved or split.</p>
        )}
        {live && action === 'issue' && (
          <IssuePanel
            pkg={pkg}
            busy={busy}
            // A label for what goes to the floor. What stays keeps its sticker:
            // "Print label" above prints it again with the balance, if wanted.
            onIssue={(b) =>
              run('issue', b, (d) =>
                // A roll kept tracked on the floor keeps its sticker; part of one goes on a sticker of its own, to print.
                pkg.keepsOnFloor
                  ? { ids: d.newSticker ? [d.newSticker.id] : [] }
                  : { out: { type: 'MR', id: b.mrId, q: `${b.lineId}:${b.qty}:${pkg.warehouse.id}` }, ids: [] },
              )
            }
          />
        )}
        {live && action === 'move' && (
          <MovePanel
            pkg={pkg}
            busy={busy}
            // Part of it: a sticker for the new package that went. What stayed keeps this one.
            onMove={(b) => run('transfer', b, b.qty < pkg.qty - 1e-9 ? (d) => ({ ids: d.newPackage ? [d.newPackage.id] : [] }) : undefined)}
          />
        )}
        {live && action === 'split' && (
          <SplitPanel pkg={pkg} busy={busy} onSplit={(b) => run('split', b, (d) => ({ ids: (d.newPackages ?? []).map((p) => p.id) }))} />
        )}
        {action === 'floor' && <FloorPanel pkg={pkg} busy={busy} post={(path, body) => run(path, body)} />}
        {action === 'history' && <HistoryPanel pkg={pkg} />}
        {action === 'more' && (
          <MorePanel pkg={pkg} busy={busy} onCorrect={(b) => run('correct', b)} onVoid={(b) => run('void', b)} onEdit={(b) => run('edit', b)} />
        )}
      </div>
    </div>
  )
}

export function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="truncate text-foreground">{children}</div>
    </div>
  )
}

/** The quantity box with the two quick choices people actually use. */
function QtyBox({
  value,
  onChange,
  max,
  unit,
  label,
}: {
  value: string
  onChange: (v: string) => void
  max: number
  unit: string
  label: string
}) {
  const n = Number(value) || 0
  const left = Math.round((max - n) * 1000) / 1000
  return (
    <div className="space-y-2">
      <label className="form-label">{label}</label>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-44">
          <StepInput
            className="form-input h-12 pr-12 text-xl font-semibold"
            value={value}
            onValueChange={onChange}
            max={max}
            decimals
            aria-label={label}
          />
          <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">{unit}</span>
        </div>
        <button type="button" className="btn-secondary h-12" onClick={() => onChange(String(max))}>
          All of it ({qtyText(max)})
        </button>
      </div>
      <p className={`text-sm font-medium ${n > max ? 'text-red-400' : 'text-muted-foreground'}`}>
        {n > max
          ? `Only ${qtyText(max)} ${unit} in this package.`
          : n > 0
            ? left > 0
              ? `${qtyText(left)} ${unit} will be left on this sticker.`
              : 'The package will be empty.'
            : `${qtyText(max)} ${unit} in the package.`}
      </p>
    </div>
  )
}

type Receivers = { department: { id: string; name: string }; contractors: Array<{ id: string; label: string; onOrder: boolean }>; default: { kind: string; id: string } }

function IssuePanel({
  pkg,
  busy,
  onIssue,
}: {
  pkg: PackageDetail
  busy: boolean
  onIssue: (b: { mrId: string; lineId: string; qty: number; toContractorId?: string | null }) => void
}) {
  // One requisition waiting: it is chosen, with what it still wants (or all the package has).
  const only = pkg.requisitions.length === 1 ? pkg.requisitions[0] : null
  const [lineId, setLineId] = useState(only?.lineId ?? '')
  const [qty, setQty] = useState(only ? String(Math.min(only.owed, pkg.qty)) : '')
  const line = pkg.requisitions.find((r) => r.lineId === lineId)
  const n = Number(qty) || 0
  // "To whom" (docs/16 R2): a roll kept tracked on the floor goes to a contractor or the department.
  const [receivers, setReceivers] = useState<Receivers | null>(null)
  const [toWhom, setToWhom] = useState('')
  useEffect(() => {
    setReceivers(null)
    if (!pkg.keepsOnFloor || !line) return
    api
      .get<{ data: Receivers }>(`/packages/requisitions/${line.mrId}/receivers`)
      .then((r) => {
        setReceivers(r.data)
        setToWhom(r.data.default.kind === 'CONTRACTOR' ? r.data.default.id : '')
      })
      .catch(() => setReceivers(null))
  }, [pkg.keepsOnFloor, line?.mrId]) // eslint-disable-line react-hooks/exhaustive-deps
  const toName = receivers ? (receivers.contractors.find((c) => c.id === toWhom)?.label ?? receivers.department.name) : null

  if (!pkg.requisitions.length) {
    return (
      <div className="rounded-lg border border-dashed border-border p-5 text-center text-sm text-muted-foreground">
        No approved requisition is waiting for {pkg.item.name}.{' '}
        <Link href="/inventory/requisitions" className="font-semibold text-primary hover:underline">
          Material Requisitions
        </Link>{' '}
        is where one is raised and approved.
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div>
        <p className="form-label">Issue against</p>
        <div className="grid gap-2 md:grid-cols-2">
          {pkg.requisitions.map((r) => (
            <button
              key={r.lineId}
              type="button"
              onClick={() => {
                setLineId(r.lineId)
                if (!qty) setQty(String(Math.min(r.owed, pkg.qty)))
              }}
              className={`rounded-lg border p-3 text-left transition-colors ${
                lineId === r.lineId ? 'border-primary bg-primary/10 ring-2 ring-primary/30' : 'border-border hover:border-primary/50'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-semibold text-foreground">{r.mrNumber}</span>
                <span className="text-sm font-semibold text-foreground">
                  wants {qtyText(r.owed)} {pkg.unit}
                </span>
              </div>
              <div className="mt-0.5 text-sm text-muted-foreground">
                {r.department}
                {r.moNumber ? ` · ${r.moNumber}` : ''}
                {r.soNumber ? ` · ${r.soNumber}` : ''}
                {r.styleNo ? ` · Style ${r.styleNo}` : ''}
                {r.requiredDate ? ` · by ${day(r.requiredDate)}` : ''}
              </div>
            </button>
          ))}
        </div>
      </div>
      {line && (
        <>
          <QtyBox value={qty} onChange={setQty} max={pkg.qty} unit={pkg.unit} label="Issue Quantity" />
          {n > line.owed + 1e-9 && (
            <p className="text-sm text-red-400">
              {line.mrNumber} only wants {qtyText(line.owed)} {pkg.unit} more.
            </p>
          )}
          {pkg.keepsOnFloor && receivers && (
            <div className="max-w-md">
              <label className="form-label">Issue To</label>
              <SmartSelect className="form-input h-12" value={toWhom} onChange={(e) => setToWhom(e.target.value)}>
                <option value="">{receivers.department.name} department</option>
                {receivers.contractors.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                    {c.onOrder ? ' (on this order)' : ''}
                  </option>
                ))}
              </SmartSelect>
              <p className="mt-1 text-sm text-muted-foreground">
                This roll stays tracked on the floor{n > 0 && n < pkg.qty - 1e-9 ? '; the part issued gets a sticker of its own, which opens for printing' : ''}. It is theirs once they count it in.
              </p>
            </div>
          )}
          <button
            type="button"
            className="btn-primary h-12 w-full justify-center text-base sm:w-auto"
            disabled={busy || !(n > 0) || n > pkg.qty + 1e-9 || n > line.owed + 1e-9}
            onClick={() => onIssue({ mrId: line.mrId, lineId: line.lineId, qty: n, ...(pkg.keepsOnFloor ? { toContractorId: toWhom || null } : {}) })}
          >
            {busy ? <Loader2 size={18} className="animate-spin" /> : <CheckCircle2 size={18} />}
            Issue {n > 0 ? `${qtyText(n)} ${pkg.unit}` : ''} to {toName ?? (line.department || line.mrNumber)}
          </button>
        </>
      )}
    </div>
  )
}

function MovePanel({ pkg, busy, onMove }: { pkg: PackageDetail; busy: boolean; onMove: (b: { toWarehouseId: string; qty: number }) => void }) {
  const others = pkg.stores.filter((s) => s.id !== pkg.warehouse.id)
  const [to, setTo] = useState(others.length === 1 ? others[0].id : '')
  const [qty, setQty] = useState(String(pkg.qty))
  const n = Number(qty) || 0
  const whole = Math.abs(n - pkg.qty) < 1e-9
  const dest = others.find((s) => s.id === to)
  return (
    <div className="space-y-4">
      <div className="max-w-sm">
        <label className="form-label">Move to</label>
        <SmartSelect className="form-input h-12" value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="">Choose the store…</option>
          {others.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </SmartSelect>
      </div>
      <QtyBox value={qty} onChange={setQty} max={pkg.qty} unit={pkg.unit} label="How much moves" />
      {n > 0 && !whole && n < pkg.qty && (
        <p className="text-sm text-muted-foreground">
          The part that moves gets a sticker of its own, which opens for printing. What stays here keeps this sticker.
        </p>
      )}
      <button
        type="button"
        className="btn-primary h-12 w-full justify-center text-base sm:w-auto"
        disabled={busy || !to || !(n > 0) || n > pkg.qty + 1e-9}
        onClick={() => onMove({ toWarehouseId: to, qty: n })}
      >
        {busy ? <Loader2 size={18} className="animate-spin" /> : <ArrowLeftRight size={18} />}
        {whole ? `Move the package` : `Move ${n > 0 ? qtyText(n) : ''} ${pkg.unit}`} {dest ? `to ${dest.name}` : ''}
      </button>
    </div>
  )
}

function SplitPanel({ pkg, busy, onSplit }: { pkg: PackageDetail; busy: boolean; onSplit: (b: { qtys: number[] }) => void }) {
  const [rows, setRows] = useState<string[]>(['', ''])
  const qtys = rows.map((r) => Number(r) || 0)
  const total = Math.round(qtys.reduce((s, q) => s + q, 0) * 1000) / 1000
  const left = Math.round((pkg.qty - total) * 1000) / 1000
  const filled = qtys.filter((q) => q > 0)
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Each new package gets its own label, and so does whatever is not put into one. {pkg.code} is retired.
      </p>
      <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-4">
        {rows.map((r, i) => (
          <div key={i} className="relative">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-muted-foreground">#{i + 1}</span>
            <StepInput
              className="form-input h-11 pl-9 pr-12 text-lg"
              value={r}
              onValueChange={(v) => setRows((p) => p.map((x, j) => (j === i ? v : x)))}
              decimals
              aria-label={`New package ${i + 1}`}
            />
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">{pkg.unit}</span>
          </div>
        ))}
        <button type="button" className="btn-ghost h-11 justify-center border border-dashed border-border" onClick={() => setRows((p) => [...p, ''])}>
          <Plus size={15} /> Another
        </button>
      </div>
      <p className={`text-sm font-medium ${left < -1e-9 ? 'text-red-400' : 'text-muted-foreground'}`}>
        {left < -1e-9
          ? `The new packages add up to ${qtyText(total)} ${pkg.unit}, more than the ${qtyText(pkg.qty)} in ${pkg.code}.`
          : `${filled.length} new ${filled.length === 1 ? 'package' : 'packages'}, ${qtyText(total)} ${pkg.unit}. ${left > 0 ? `The ${qtyText(left)} ${pkg.unit} left gets a new sticker too.` : ''}`}
      </p>
      <button
        type="button"
        className="btn-primary h-12 w-full justify-center text-base sm:w-auto"
        disabled={busy || !filled.length || left < -1e-9}
        onClick={() => onSplit({ qtys: filled })}
      >
        {busy ? <Loader2 size={18} className="animate-spin" /> : <Scissors size={18} />}
        Split into {filled.length || ''} and print labels
      </button>
    </div>
  )
}

function HistoryPanel({ pkg }: { pkg: PackageDetail }) {
  return (
    <div className="space-y-3">
      {pkg.children.length > 0 && (
        <div className="text-sm">
          <span className="font-semibold text-foreground">Packages cut from this one: </span>
          {pkg.children.map((c, i) => (
            <span key={c.id}>
              {i > 0 && ', '}
              <Link href={`/inventory/scan?code=${c.code}`} className="font-mono text-primary hover:underline">
                {c.code}
              </Link>{' '}
              <span className="text-muted-foreground">({qtyText(Number(c.qty))})</span>
            </span>
          ))}
        </div>
      )}
      <ol className="space-y-2">
        {pkg.moves.map((m) => (
          <li key={m.id} className="flex gap-3 rounded-lg border border-border p-3 text-sm">
            <span className={`mt-0.5 w-20 shrink-0 text-right font-semibold tabular-nums ${m.qty < 0 ? 'text-red-400' : m.qty > 0 ? 'text-emerald-500' : 'text-muted-foreground'}`}>
              {m.qty > 0 ? '+' : ''}
              {m.qty ? qtyText(m.qty) : '—'}
            </span>
            <div className="min-w-0 flex-1">
              <div className="font-semibold text-foreground">
                {MOVE_LABEL[m.type] ?? m.type}
                {m.referenceNumber ? ` · ${m.referenceNumber}` : ''}
                {m.toStore ? ` → ${m.toStore}` : ''}
              </div>
              <div className="text-muted-foreground">
                {when(m.createdAt)}
                {m.by ? ` · ${m.by}` : ''} · {qtyText(m.balanceAfter)} {pkg.unit} after
                {m.notes ? ` · ${m.notes}` : ''}
              </div>
            </div>
          </li>
        ))}
      </ol>
    </div>
  )
}

function MorePanel({
  pkg,
  busy,
  onCorrect,
  onVoid,
  onEdit,
}: {
  pkg: PackageDetail
  busy: boolean
  onCorrect: (b: { qty: number; reason: string }) => void
  onVoid: (b: { reason: string }) => void
  onEdit: (b: { lotNo: string | null; packType: string; notes: string | null }) => void
}) {
  const [qty, setQty] = useState(String(pkg.qty))
  const [reason, setReason] = useState('')
  const [why, setWhy] = useState('')
  const [lot, setLot] = useState(pkg.lotNo ?? '')
  const [type, setType] = useState(pkg.packType)
  const [note, setNote] = useState(pkg.notes ?? '')
  const edited = lot.trim() !== (pkg.lotNo ?? '') || type !== pkg.packType || note.trim() !== (pkg.notes ?? '')
  if (pkg.status !== 'IN_STOCK') {
    return <p className="text-sm text-muted-foreground">This sticker is no longer in stock: nothing on it can be changed.</p>
  }
  return (
    <div className="grid gap-6 md:grid-cols-2">
      <div className="space-y-3 md:col-span-2">
        <h3 className="flex items-center gap-2 font-semibold text-foreground">
          <PencilLine size={16} /> Edit details
        </h3>
        <p className="text-sm text-muted-foreground">A wrong lot, package type or note. The quantity and the stock do not change; the history keeps what it was.</p>
        <div className="flex flex-wrap items-end gap-2">
          <label className="space-y-1 text-sm">
            <span className="form-label">Lot / roll no.</span>
            <input
              className={`form-input ${pkg.lotLocked ? 'w-56 bg-muted font-mono text-xs' : 'w-40'}`}
              value={lot}
              maxLength={60}
              onChange={(e) => setLot(e.target.value)}
              readOnly={pkg.lotLocked}
              title={pkg.lotLocked ? 'Given when it was received. It does not change.' : undefined}
              aria-label="Lot"
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="form-label">Package</span>
            <SmartSelect className="form-input w-32" value={type} onChange={(e) => setType(e.target.value)} aria-label="Package type">
              {PACK_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </SmartSelect>
          </label>
          <label className="min-w-48 flex-1 space-y-1 text-sm">
            <span className="form-label">Note</span>
            <input className="form-input" value={note} maxLength={120} onChange={(e) => setNote(e.target.value)} placeholder="e.g. short width" aria-label="Note" />
          </label>
          <button
            type="button"
            className="btn-secondary"
            disabled={busy || !edited}
            onClick={() => onEdit({ lotNo: lot.trim() || null, packType: type, notes: note.trim() || null })}
          >
            Save details
          </button>
        </div>
      </div>
      <div className="space-y-3">
        <h3 className="font-semibold text-foreground">Correct the quantity</h3>
        <p className="text-sm text-muted-foreground">
          When what is in the package is not what the label says. The store's stock is not changed — for that, record a stock count.
        </p>
        <div className="relative w-44">
          <StepInput className="form-input h-11 pr-12 text-lg" value={qty} onValueChange={setQty} decimals aria-label="Quantity in the package" />
          <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">{pkg.unit}</span>
        </div>
        <input className="form-input" placeholder="Why, e.g. counted 6 in the box" value={reason} onChange={(e) => setReason(e.target.value)} />
        <button
          type="button"
          className="btn-secondary"
          disabled={busy || reason.trim().length < 3 || qty === '' || Number(qty) === pkg.qty}
          onClick={() => onCorrect({ qty: Number(qty) || 0, reason: reason.trim() })}
        >
          Save the correct quantity
        </button>
      </div>
      <div className="space-y-3">
        <h3 className="font-semibold text-foreground">Withdraw this label</h3>
        <p className="text-sm text-muted-foreground">
          For a label printed by mistake, or a package that is not on the rack. Its stock stays in the store, unlabelled.
        </p>
        <input className="form-input" placeholder="Why, e.g. printed twice" value={why} onChange={(e) => setWhy(e.target.value)} />
        <button type="button" className="btn-secondary text-red-400" disabled={busy || why.trim().length < 3} onClick={() => onVoid({ reason: why.trim() })}>
          <Trash2 size={15} /> Withdraw {pkg.code}
        </button>
      </div>
    </div>
  )
}
