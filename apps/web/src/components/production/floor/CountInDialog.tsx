'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeftRight, Boxes, ClipboardCheck, Loader2 } from 'lucide-react'
import { bundleTail } from '@ld-erp/shared'
import { api, ApiError, can } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { allScanned, BundleQtyTable, capturedNow, type BundleRow, type ExtraColumn, type QtyValues } from './BundleQtyTable'
import { ContractorField, ReasonPick, useLossReasons } from './FloorPicks'
import { EmployeeField } from './EmployeeField'
import { useAddedHow, type UnavailableBundle } from './BundlePicker'
import { joinFor, moveFigures, SizeChangePanel, SizeMoveLines, SizeTable, useSizeMoves, type JoinOpt, type MoveFrom, type SizeMove } from './SizeMoves'
import { newClientKey, pcs, type FlowTransfer } from './types'

/**
 * Receiving a transfer card at the receiving desk. What was sent is kept as
 * the sender wrote it; what is received is recorded beside it. More than was
 * sent needs a production manager, with a reason. Closing says nothing more is
 * coming: what has not been received is held as short until somebody settles
 * it — found, never sent, or written off.
 *
 * The main form only counts (26 Dec 2026, the owner's "Simple Receive at
 * Stitching"): the shared bundle picker, one row per bundle — Received is the
 * good pieces that came in that bundle, Damaged those that came damaged.
 * Receiving at stitching on our own floor (the caller passes the job card's
 * sizes), "Change size" on a received bundle opens a small panel under it: how
 * many pieces, the new size, the bundle of that size here they join, and why.
 * The pieces show under both bundles and every size heading counts them where
 * they are now; nothing is saved until Receive, which saves the count and the
 * changes in one go. No bundle or sticker is made.
 */

/** A bundle at this stage that pieces may join (GET …/joinable). */
interface Joinable {
  id: string
  code: string
  sizeId: string | null
  size: string | null
  lot: string | null
  here: number
  movedIn: number
  holder: { id: string; name: string } | null
}

export function CountInDialog({
  transfer,
  moNumber,
  moId,
  sizes,
  onClose,
  onSaved,
}: {
  transfer: FlowTransfer
  moNumber: string
  /** The card's order: a bundle of another order scanned here is refused as such. */
  moId?: string
  /** The job card's sizes (with the order's planned pieces), when this is a receive at stitching on our own floor; null otherwise. */
  sizes?: Array<{ id: string; code: string; qty?: number }> | null
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const rows = useMemo(
    () =>
      transfer.lines
        .map((l) => ({
          id: l.id,
          code: l.bundle.code,
          size: l.bundle.size?.code ?? null,
          line: null,
          available: l.dispatchedQty + l.excessQty - l.receivedQty - l.shortQty,
          note: l.receivedQty ? `${l.receivedQty} of ${l.dispatchedQty} already received` : null,
        }))
        .filter((r) => r.available > 0),
    [transfer],
  )
  const lineOf = useMemo(() => new Map(transfer.lines.map((l) => [l.id, l])), [transfer])
  // Nothing counted until a bundle is added — scanned, tapped or typed — and then all it had sent (24 Dec 2026, the
  // owner's bundle picker: "when receiving, Good starts at the pending quantity"). Pick all counts every bundle.
  const [values, setValues] = useState<QtyValues>({})
  // The card's bundles already received: listed as not available.
  const unavailable = useMemo<UnavailableBundle[]>(
    () =>
      transfer.lines
        .filter((l) => l.dispatchedQty + l.excessQty - l.receivedQty - l.shortQty <= 0)
        .map((l) => ({ id: l.id, code: l.bundle.code, size: l.bundle.size?.code ?? null, reason: 'Already received' })),
    [transfer],
  )
  const [close, setClose] = useState(false)
  // Who received them, from Masters → Employees (24 Dec 2026).
  const [receivedById, setReceivedById] = useState('')
  // More received than was sent (24 Dec 2026, the owner): only a production manager accepts it, with a reason.
  const manager = can('production', 'approve')
  const [acceptOver, setAcceptOver] = useState(false)
  const [overReason, setOverReason] = useState('')
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10))
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [clientKey] = useState(newClientKey)
  // What was wrong with the pieces that arrived damaged (13 Nov 2026): asked once any are entered.
  const [hurtWhy, setHurtWhy] = useState('')
  const hurtRef = useRef<HTMLInputElement>(null)
  /** Save was pressed with something missing: marked from then on. */
  const [tried, setTried] = useState(false)
  const offerSizes = !!sizes && sizes.length > 1 && !transfer.vendor
  // Who received for the step (R37), the bundles scanned (R20–R23), and why pieces are damaged or short (§4.4).
  // On our floor it starts with the contractor the bundles were given to, else the one at the stage they came from;
  // changed here if somebody else took them (28 Dec 2026, the owner).
  const [contractorId, setContractorId] = useState(transfer.vendor ? '' : (transfer.contractor?.id ?? transfer.wipEvents?.find((e) => e.type === 'DISPATCH')?.contractor?.id ?? ''))
  const [scanned, setScanned] = useState<Set<string>>(new Set())
  // How each bundle was added — scanned, picked on the screen, typed — saved with it (24 Dec 2026).
  const added = useAddedHow()
  const loss = useLossReasons()
  const [hurtReason, setHurtReason] = useState<Record<string, string>>({})
  const [shortWhy, setShortWhy] = useState<Record<string, string>>({})

  // A bundle's count: its good pieces (Received) and those that arrived damaged.
  const goodOf = (lineId: string) => Number(values[lineId]?.qty) || 0
  const damagedOf = (lineId: string) => Number(values[lineId]?.damaged) || 0
  const countOf = (lineId: string) => goodOf(lineId) + damagedOf(lineId)
  const counted = rows.map((r) => ({ lineId: r.id, qty: countOf(r.id) }))
  const total = counted.reduce((s, l) => s + l.qty, 0)
  const pending = rows.reduce((s, r) => s + r.available, 0)
  const shortBy = rows.reduce((s, r) => s + Math.max(0, r.available - countOf(r.id)), 0)
  const overBy = rows.reduce((s, r) => s + Math.max(0, countOf(r.id) - r.available), 0)

  // ─── Size changes (stitching on our own floor) ───
  const sz = useSizeMoves()
  const [seeSizes, setSeeSizes] = useState(false)
  // The bundles of this work card at the stage (and coming in on this card), with their lots and holders.
  const [here, setHere] = useState<Joinable[]>([])
  const firstBundle = transfer.lines[0]?.bundle.id
  useEffect(() => {
    if (!offerSizes || !moId || !firstBundle) return
    let alive = true
    api
      .get<{ data: Joinable[] }>(`/production/orders/${moId}/steps/${transfer.toStep.id}/joinable?bundleId=${firstBundle}`)
      .then((r) => alive && setHere(r.data))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [offerSizes, moId, firstBundle, transfer.toStep.id])
  const hereOf = useMemo(() => new Map(here.map((h) => [h.id, h])), [here])
  const sizeIdOf = (code: string | null) => sizes?.find((z) => z.code === code)?.id ?? null
  const bundleIdOf = (lineId: string) => lineOf.get(lineId)!.bundle.id
  const rowsOfSize = (size: string) => rows.filter((r) => r.size === size).map((r) => r.id)
  // The changes as they stand, and (while one is being edited) without it, for the panel's figures.
  const editing = sz.open?.editing ?? null
  const fig = moveFigures(sz.moves, goodOf, rowsOfSize)
  const others = editing ? sz.moves.filter((m) => m.key !== editing.key) : sz.moves
  const figOthers = moveFigures(others, goodOf, rowsOfSize)
  // A bundle made by an earlier size change (before 12 Nov 2026) holds pieces already changed: they change size once.
  const mayChange = (r: BundleRow) => offerSizes && !!r.size && !lineOf.get(r.id)?.bundle.parentId
  const moveFrom = (r: BundleRow): MoveFrom => ({
    rowId: r.id,
    bundleId: bundleIdOf(r.id),
    code: r.code,
    size: r.size ?? '',
    sizeId: sizeIdOf(r.size),
    lot: hereOf.get(bundleIdOf(r.id))?.lot ?? null,
    holderId: contractorId || null,
    // Its own pieces received less what other changes take; pieces it took in do not change again.
    max: Math.max(0, goodOf(r.id) - figOthers.out(r.id)),
    pieces: figOthers.now(r.id),
  })
  // Bundles the pieces may join: received on this card now, or at the stage already.
  const joinOptions = (toSizeId: string, from: MoveFrom[]): JoinOpt[] => {
    const onCard: JoinOpt[] = rows
      .filter((r) => goodOf(r.id) > 0 && sizeIdOf(r.size) === toSizeId)
      .map((r) => ({ bundleId: bundleIdOf(r.id), code: r.code, sizeId: toSizeId, lot: hereOf.get(bundleIdOf(r.id))?.lot ?? null, holderId: contractorId || null, holder: null, rowId: r.id, pieces: figOthers.now(r.id) }))
    const cardIds = new Set(rows.map((r) => bundleIdOf(r.id)))
    const atStage: JoinOpt[] = here
      .filter((h) => h.here > 0 && h.sizeId === toSizeId && !cardIds.has(h.id))
      .map((h) => ({
        bundleId: h.id,
        code: h.code,
        sizeId: h.sizeId,
        lot: h.lot,
        holderId: h.holder?.id ?? null,
        holder: h.holder?.name ?? null,
        rowId: null,
        pieces: h.here + others.reduce((s, m) => s + (m.intoBundleId === h.id ? m.qty : 0), 0),
      }))
    return joinFor(from, toSizeId, [...onCard, ...atStage])
  }
  /** Fewer received than moved out: said on the row, and Receive waits. */
  const rowError = (r: BundleRow) => (fig.out(r.id) > goodOf(r.id) ? `${bundleTail(r.code)}: ${pcs(fig.out(r.id))} pcs change size, but only ${pcs(goodOf(r.id))} received. Change the received pieces or the size change.` : null)
  const sizeProblem = rows.map(rowError).find(Boolean) ?? null
  const canRemove = (r: BundleRow) => {
    const came = sz.moves.find((m) => m.intoRowId === r.id)
    if (came) return `${bundleTail(r.code)} has ${pcs(came.qty)} pcs from ${bundleTail(came.fromCode)}: undo that size change first.`
    if (sz.moves.some((m) => m.fromRowId === r.id)) return `${bundleTail(r.code)} has a size change: undo it first.`
    return null
  }
  const panelFor = (from: MoveFrom[]) => (
    <SizeChangePanel
      from={from}
      sizes={sizes ?? []}
      join={(toSizeId) => joinOptions(toSizeId, from)}
      editing={editing}
      mayMake={manager}
      onSave={sz.save}
      onCancel={() => sz.setOpen(null)}
    />
  )
  const rowBelow = (r: BundleRow) => {
    const openHere = sz.open && (sz.open.rowId === r.id || sz.open.editing?.fromRowId === r.id)
    const lines = (
      <SizeMoveLines
        rowId={r.id}
        size={r.size}
        moves={sz.moves}
        now={fig.now(r.id)}
        error={rowError(r)}
        onEdit={(m: SizeMove) => sz.setOpen({ editing: m })}
        onUndo={sz.undo}
        onAnother={sz.open ? undefined : () => sz.setOpen({ rowId: r.id })}
      />
    )
    if (!openHere) return lines
    return (
      <>
        {lines}
        {panelFor([moveFrom(r)])}
      </>
    )
  }
  const rowAction = (r: BundleRow) =>
    mayChange(r) && goodOf(r.id) > 0 && !sz.moves.some((m) => m.fromRowId === r.id) && !sz.open ? (
      <button type="button" className="text-primary inline-flex items-center gap-1 whitespace-nowrap text-xs font-medium hover:underline" onClick={() => sz.setOpen({ rowId: r.id })}>
        <ArrowLeftRight size={12} /> Change size
      </button>
    ) : null
  // Several bundles of a size together: from the size heading.
  const receivedOfSize = (list: BundleRow[]) => list.filter((r) => mayChange(r) && goodOf(r.id) > 0)
  const groupAction = (size: string, list: BundleRow[]) =>
    receivedOfSize(list).length > 1 && !sz.open ? (
      <button
        type="button"
        className="text-primary hover:bg-primary/10 ml-0.5 inline-flex h-6 w-6 items-center justify-center rounded-md"
        onClick={() => sz.setOpen({ size })}
        aria-label={`Change size of size ${size} bundles`}
        title={`Change size of several size ${size} bundles together`}
      >
        <ArrowLeftRight size={13} />
      </button>
    ) : null
  const groupBelow = (size: string, list: BundleRow[]) => (sz.open?.size === size ? panelFor(receivedOfSize(list).map(moveFrom).filter((f) => f.max > 0)) : null)
  const sizeTableRows = (sizes ?? [])
    .map((z) => ({ code: z.code, cut: rows.filter((r) => r.size === z.code).reduce((s, r) => s + goodOf(r.id), 0), now: fig.sizeNow(z.code), order: z.qty ?? null }))
    .filter((z) => z.cut || z.now || z.order)

  const damagedTotal = rows.reduce((s, r) => s + damagedOf(r.id), 0)
  // With reasons in the master, each damaged lot names one and the words are a note; until then, the words say why.
  const hurtMissing = damagedTotal > 0 && !loss.required && hurtWhy.trim().length < 3
  const hurtUnexplained = loss.required ? rows.find((r) => damagedOf(r.id) > 0 && !hurtReason[r.id]) : undefined
  const blocker = !total && !close
    ? 'Enter what was received, or close it as short.'
    : (sizeProblem ??
      (sz.open
        ? 'Save or cancel the size change first.'
        : hurtUnexplained
          ? `${hurtUnexplained.code}: say why the ${damagedOf(hurtUnexplained.id)} ${damagedOf(hurtUnexplained.id) === 1 ? 'piece is' : 'pieces are'} damaged.`
          : hurtMissing
            ? 'Say what was wrong with the damaged pieces.'
            : overBy > 0
              ? !manager
                ? `${pcs(overBy)} more than was sent: only a production manager can accept it.`
                : !acceptOver
                  ? `${pcs(overBy)} more than was sent: tick “Accept more than was sent” and say why.`
                  : overReason.trim().length < 5
                    ? 'Say why more came than was sent.'
                    : null
              : null))

  const save = async () => {
    if (blocker) {
      setTried(true)
      if (sizeProblem) {
        document.querySelector<HTMLElement>('[data-size-lines] [role="alert"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      } else if (sz.open) {
        document.querySelector<HTMLElement>('[data-size-panel]')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      } else if (hurtMissing) {
        hurtRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
        hurtRef.current?.focus({ preventScroll: true })
      }
      return
    }
    setSaving(true)
    setError(null)
    try {
      const saved = counted.filter((l) => l.qty > 0 || (close && shortWhy[l.lineId]))
      const res = await api.post<{ message?: string }>(`/production/transfers/${transfer.id}/receive`, {
        // Each bundle's whole count; closing, why it is short when known.
        lines: saved.map((l) => ({ ...l, shortReasonId: close ? shortWhy[l.lineId] || null : null })),
        close,
        receivedById: receivedById || null,
        ...(overBy > 0 && acceptOver && manager ? { excess: { reason: overReason.trim() } } : {}),
        receivedAt: date,
        notes: notes.trim() || null,
        clientKey,
        contractorId: contractorId || undefined,
        scanned: allScanned(
          saved.map((l) => ({ bundleId: l.lineId })),
          scanned,
        ),
        // How each bundle was added, by its bundle (the rows here are the card's lines).
        addedHow: Object.fromEntries(saved.filter((l) => added.how[l.lineId]).map((l) => [lineOf.get(l.lineId)!.bundle.id, added.how[l.lineId]])),
        capturedAt: capturedNow(),
        // The size changes, each into the bundle it joins: saved with the receive, in the same go.
        ...(sz.moves.length
          ? {
              sizeChanges: {
                lines: sz.moves.map((m) => ({ bundleId: m.fromBundleId, toSizeId: m.toSizeId, qty: m.qty, intoBundleId: m.intoBundleId, newBundle: m.newBundle || undefined, reason: m.reason })),
              },
            }
          : {}),
        // Received, then put among the damaged here, waiting for rework, B-grade or write-off.
        ...(damagedTotal > 0
          ? {
              damaged: {
                lines: rows.filter((r) => damagedOf(r.id) > 0).map((r) => ({ bundleId: lineOf.get(r.id)!.bundle.id, qty: damagedOf(r.id), lossReasonId: hurtReason[r.id] || null })),
                reason: hurtWhy.trim() || null,
              },
            }
          : {}),
      })
      onSaved(res.message ?? 'Received.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not receive it.')
    } finally {
      setSaving(false)
    }
  }

  // Why: a damaged lot's reason, and — closing short — why each bundle is short, when it is known.
  const whyColumns: ExtraColumn[] = loss.reasons.length && (damagedTotal > 0 || (close && shortBy > 0))
    ? [
        {
          key: 'why',
          label: 'Why',
          width: 'w-44',
          cell: (r) => {
            const dmg = damagedOf(r.id)
            const short = close ? Math.max(0, r.available - countOf(r.id)) : 0
            if (!dmg && !short) return <span className="text-muted-foreground text-xs">—</span>
            return (
              <div className="space-y-1">
                {dmg > 0 && (
                  <ReasonPick
                    reasons={loss.reasons}
                    value={hurtReason[r.id] ?? ''}
                    onChange={(id) => setHurtReason((x) => ({ ...x, [r.id]: id }))}
                    label={`${r.code} damaged: why`}
                    missing={loss.required && !hurtReason[r.id]}
                  />
                )}
                {short > 0 && (
                  <ReasonPick reasons={loss.reasons} value={shortWhy[r.id] ?? ''} onChange={(id) => setShortWhy((x) => ({ ...x, [r.id]: id }))} label={`${r.code} short: why, if known`} />
                )}
              </div>
            )
          },
        },
      ]
    : []

  const countNote = overBy ? (
    <span className="text-primary">{pcs(overBy)} more than was sent — taken off {transfer.fromStep.name}&apos;s count.</span>
  ) : shortBy ? (
    close ? (
      <span className="warn-text">{pcs(shortBy)} short — held until settled.</span>
    ) : (
      `${pcs(shortBy)} still to come.`
    )
  ) : (
    `All ${pcs(pending)} received.`
  )

  return (
    <FormFrame
      // The main button once, in the footer (24 Dec 2026, the owner).
      primaryInHeader={false}
      icon={ClipboardCheck}
      // Named for where the pieces are received. The card's number begins with the department that
      // sent it (FUS/… from Fusing), so on its own it read as if the count were at the sending end.
      title={`Receive at ${transfer.toStep.name}`}
      subtitle={`Card ${transfer.transferNumber} from ${transfer.fromStep.name} · ${moNumber} · sent ${formatDate(transfer.dispatchDate)}${transfer.issuedBy ? ` by ${transfer.issuedBy}` : ''}`}
      width={offerSizes ? 'max-w-4xl' : 'max-w-3xl'}
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving} title={blocker ?? undefined}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <ClipboardCheck size={15} />} Receive{total ? ` · ${pcs(total)} pcs` : ''}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={
        blocker ? (
          <span className="warn-text">{blocker}</span>
        ) : (
          <>
            {countNote}
            {damagedTotal > 0 && (
              <span className="warn-text">
                {' '}
                {pcs(damagedTotal)} damaged — to decide at {transfer.toStep.name}.
              </span>
            )}
          </>
        )
      }
      error={error}
      onClose={onClose}
      busy={saving}
    >
      {/* Who received, when, and whether more is coming — first, as the sending window has its own. */}
      <Section icon={ClipboardCheck} title={`Receiving at ${transfer.toStep.name}`}>
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block">
            <span className="form-label">Received on</span>
            <input type="date" className="form-input" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <EmployeeField label="Received by" value={receivedById} onChange={setReceivedById} placeholder="Select" />
          <ContractorField stepId={transfer.toStep.id} value={contractorId} onChange={setContractorId} />
          <label className="block">
            <span className="form-label">Note</span>
            <input className="form-input" value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} />
          </label>
        </div>
        <label className="mt-3 flex items-start gap-2 text-xs">
          <input type="checkbox" className="accent-primary mt-0.5" checked={close} onChange={(e) => setClose(e.target.checked)} />
          <span>
            No more pieces are coming. Mark the rest as short.
            {close && shortBy > 0 && (
              <span className="warn-text block font-medium" data-short-note>
                {pcs(shortBy)} pcs will be marked short. The manager will be told.
              </span>
            )}
          </span>
        </label>
      </Section>
      <Section icon={Boxes} title="Bundles received">
        <BundleQtyTable
          rows={rows}
          columns={[
            { key: 'qty', label: 'Received pcs' },
            { key: 'damaged', label: 'Damaged', bad: true },
          ]}
          values={values}
          onChange={(row, col, v) =>
            setValues((x) => {
              const cur = x[row] ?? {}
              if (col !== 'damaged') return { ...x, [row]: { ...cur, [col]: v } }
              // Damaged pieces come out of the good ones: the bundle's count stays as it arrived.
              const moved = (Number(v) || 0) - (Number(cur.damaged) || 0)
              return { ...x, [row]: { ...cur, damaged: v, qty: String(Math.max(0, (Number(cur.qty) || 0) - moved)) } }
            })
          }
          availableLabel="Pending pcs"
          fill={{ label: 'Pick all', column: 'qty' }}
          allowOver
          empty="Everything on this card has been received."
          extraColumns={whyColumns}
          // Each bundle checked off as it is scanned (R20–R22): it starts at what was sent, so a scan only marks it.
          scan={{
            moId,
            scanned,
            onScanned: (id) => setScanned((s) => new Set(s).add(id)),
            what: 'this card',
            unavailable,
            onAdded: added.onAdded,
            onRemoved: (id) => {
              added.onRemoved(id)
              setScanned((s) => {
                const next = new Set(s)
                next.delete(id)
                return next
              })
            },
            stepName: transfer.toStep.name,
            extras: offerSizes
              ? {
                  rowBelow,
                  rowAction,
                  groupWords: (size: string) => `${pcs(fig.sizeNow(size))} pcs`,
                  groupAction,
                  groupBelow,
                  canRemove,
                  saveWord: 'Receive',
                }
              : { saveWord: 'Receive' },
          }}
        />
        {/* One line for the size changes, the size table behind it, closed until asked for. */}
        {sz.moves.length > 0 && (
          <div className="mt-2 space-y-2" data-size-summary>
            <p className="text-foreground text-sm">
              {sz.moves.length} {sz.moves.length === 1 ? 'size change' : 'size changes'} · {pcs(fig.moved)} pcs ·{' '}
              <button type="button" className="text-primary font-medium hover:underline" onClick={() => setSeeSizes((v) => !v)} aria-expanded={seeSizes}>
                {seeSizes ? 'Hide sizes' : 'See sizes'}
              </button>
            </p>
            {seeSizes && <SizeTable rows={sizeTableRows} />}
          </div>
        )}
        {overBy > 0 && (
          <div className="mt-3 space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm" id="count-over">
            <p className="warn-text font-medium">
              {pcs(overBy)} more received than was sent. {manager ? 'Accept it only if more really came, and say why.' : 'Only a production manager can accept more than was sent: count again, or ask the production manager.'}
            </p>
            {manager && (
              <>
                <label className="flex items-center gap-2">
                  <input type="checkbox" className="accent-primary h-4 w-4" checked={acceptOver} onChange={(e) => setAcceptOver(e.target.checked)} />
                  Accept more than was sent (production manager)
                </label>
                {acceptOver && (
                  <input
                    className={`form-input ${tried && overReason.trim().length < 5 ? 'border-destructive' : ''}`}
                    value={overReason}
                    maxLength={500}
                    placeholder="Why did more come than was sent?"
                    onChange={(e) => setOverReason(e.target.value)}
                    aria-label="Why more than was sent"
                  />
                )}
              </>
            )}
          </div>
        )}
        {damagedTotal > 0 && (
          <label className="mt-3 block sm:max-w-lg">
            <span className="form-label">
              {loss.required ? (
                `A note on the ${pcs(damagedTotal)} damaged (optional)`
              ) : (
                <>
                  What was wrong with the {pcs(damagedTotal)} damaged? <span className="text-destructive">*</span>
                </>
              )}
            </span>
            <input
              ref={hurtRef}
              className={`form-input ${tried && hurtMissing ? 'border-destructive' : ''}`}
              value={hurtWhy}
              maxLength={500}
              placeholder="e.g. Arrived torn; stained in transit"
              onChange={(e) => setHurtWhy(e.target.value)}
              aria-invalid={tried && hurtMissing}
            />
            {tried && hurtMissing ? (
              <span className="text-destructive mt-1 block text-[11px] font-medium">Say what was wrong, in a few words.</span>
            ) : (
              <span className="text-muted-foreground mt-1 block text-[11px]">
                They are received and put among the damaged at {transfer.toStep.name}: decide there — rework, B-grade or write off.
              </span>
            )}
          </label>
        )}
      </Section>
    </FormFrame>
  )
}
