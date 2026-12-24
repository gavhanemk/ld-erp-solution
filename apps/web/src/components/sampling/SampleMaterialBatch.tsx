'use client'
import { useEffect, useState } from 'react'
import { PackageOpen } from 'lucide-react'
import { perPieceAverage } from '@ld-erp/shared'
import { api, apiErrorMessage } from '@/lib/api'
import { itemShade } from '@/lib/items'
import { FormFrame } from '@/components/ui/FormFrame'
import { StepInput } from '@/components/ui/StepInput'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { Section } from '@/components/purchase/Section'
import { Field } from './SampleSpecEditor'
import type { Lookups, SampleMaterial, SampleRequest, SampleRound } from './types'
import {
  averageAfterUse,
  averageText,
  issueAllRows,
  issueBatch,
  issueCap,
  issueRowAt,
  lineColour,
  piecesForLine,
  usageRows,
  usageBatch,
  type IssueRow,
  type MainFree,
  type MaterialKind,
  type UseRow,
} from './samplingFlow'
import { limitDecimals, plural } from './specRules'

/** Lines for POST /sampling/:id/materials, all saved or none. */
export type BatchLine = { materialId: string; kind: MaterialKind; qty: number; warehouseId?: string }
type Save = (lines: BatchLine[], note: string) => Promise<void>

const unitOf = (m: SampleMaterial) => m.item?.uom?.symbol ?? ''
function MaterialCell({ m }: { m: SampleMaterial }) {
  return (
    <td className="min-w-[10rem]">
      {m.item?.name ?? 'Material'}
      {itemShade(m.item) && (
        <span className="text-muted-foreground block text-xs">{itemShade(m.item)}</span>
      )}
    </td>
  )
}
const ColourCell = ({ m }: { m: SampleMaterial }) => <td>{lineColour(m.colour)}</td>
/** The note box both windows open with: one note for every line, or the usual words. */
function NoteSection({ note, setNote, usual }: { note: string; setNote: (s: string) => void; usual: string }) {
  return (
    <Section icon={PackageOpen} title="Details">
      <Field label="Note">
        <input
          className="form-input"
          value={note}
          maxLength={500}
          placeholder={usual}
          onChange={(e) => setNote(e.target.value)}
        />
      </Field>
    </Section>
  )
}
function useBatchSave(save: Save) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (batch: { lines: BatchLine[]; problem: string }, note: string) => {
    if (batch.problem) return setError(batch.problem)
    setBusy(true)
    setError('')
    try {
      await save(batch.lines, note.trim())
    } catch (e) {
      setError(e instanceof Error ? e.message : apiErrorMessage(e))
      setBusy(false)
    }
  }
  return { busy, error, setError, run }
}

/**
 * Every line still to issue, in one window: each with its store and what it
 * still needs, as far as that store has it. One save issues them all.
 */
export function IssueAllWindow({
  request,
  round,
  lookups,
  onClose,
  save,
}: {
  request: SampleRequest
  round: SampleRound
  lookups: Lookups
  onClose: () => void
  save: Save
}) {
  const sampleStores = lookups.warehouses.filter((w) => w.purpose === 'SAMPLING')
  const [mains, setMains] = useState<Record<string, Array<{ id: string; name: string; free: number }>> | null>(null)
  const [rows, setRows] = useState<IssueRow[] | null>(null)
  // Materials whose main-store stock could not be read.
  const [unread, setUnread] = useState<Set<string>>(new Set())
  const [note, setNote] = useState('')
  const { busy, error, setError, run } = useBatchSave(save)
  // What each main store has free, for the lines from our store, as the single issue window reads it.
  useEffect(() => {
    let live = true
    const items = [
      ...new Set(round.materials.filter((m) => m.source === 'STORE' && m.itemId).map((m) => m.itemId!)),
    ]
    Promise.all(
      items.map((itemId) =>
        api
          .get<{ data: Array<{ id: string; name: string; free: number }> }>(
            `/sampling/${request.id}/store-stock?itemId=${encodeURIComponent(itemId)}`
          )
          .then((res) => [itemId, res.data] as const)
          .catch(() => [itemId, null] as const)
      )
    ).then((found) => {
      if (!live) return
      const byItem = Object.fromEntries(found.map(([id, stores]) => [id, stores ?? []]))
      setUnread(new Set(found.filter(([, stores]) => !stores).map(([id]) => id)))
      setMains(byItem)
      setRows(issueAllRows(request, round, sampleStores, byItem))
    })
    return () => {
      live = false
    }
    // Read once, as the window opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const free: MainFree = mains ?? {}
  const change = (i: number, patch: Partial<IssueRow>) => {
    setError('')
    setRows((all) => all && all.map((r, at) => (at === i ? { ...r, ...patch } : r)))
  }
  // Another store for a row: filled in from what that store has after the other rows.
  const moveTo = (i: number, storeId: string) => {
    setError('')
    setRows((all) => all && all.map((r, at) => (at === i ? issueRowAt(request, all, i, storeId, free) : r)))
  }
  const filled = (rows ?? []).filter((r) => Number(r.qty) > 0).length
  return (
    <FormFrame
      icon={PackageOpen}
      title="Issue materials"
      subtitle={rows ? `${plural(rows.length, 'line')} still to issue` : undefined}
      width="max-w-4xl"
      busy={busy}
      error={error}
      onClose={onClose}
      primary={
        <button type="submit" form="sample-issue-all" className="btn-primary" disabled={busy || !rows}>
          {busy ? 'Saving…' : filled ? `Issue ${plural(filled, 'line')}` : 'Issue'}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      }
    >
      <form
        id="sample-issue-all"
        onSubmit={(e) => {
          e.preventDefault()
          e.stopPropagation()
          if (rows) void run(issueBatch(rows), note)
        }}
      >
        <fieldset disabled={busy} className="space-y-3">
          <NoteSection note={note} setNote={setNote} usual="Issued for the sample" />
          <Section icon={PackageOpen} title="Materials">
            {!rows ? (
              <p className="text-muted-foreground text-sm">Checking the stores…</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="data-table w-full">
                  <thead>
                    <tr>
                      <th>Part</th>
                      <th>Material</th>
                      <th>Colour</th>
                      <th className="text-right">Still to issue</th>
                      <th>Store</th>
                      <th className="text-right">Issue now</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r, i) => {
                      const m = r.line
                      const unit = unitOf(m)
                      const qty = Number(r.qty)
                      const stores = m.source === 'STORE' ? (mains?.[m.itemId ?? ''] ?? []) : sampleStores
                      const notRead = m.source === 'STORE' && unread.has(m.itemId ?? '')
                      const problem =
                        qty > 0 && r.pickStore && !r.storeId
                          ? 'Pick the store'
                          : qty > r.max + 1e-9
                            ? `No more than ${r.max} ${unit} here`
                            : ''
                      return (
                        <tr key={m.id}>
                          <td>{m.component || '—'}</td>
                          <MaterialCell m={m} />
                          <ColourCell m={m} />
                          <td className="whitespace-nowrap text-right tabular-nums">
                            {r.remaining} <span className="text-muted-foreground text-xs">{unit}</span>
                          </td>
                          <td className="min-w-[12rem]">
                            {notRead ? (
                              <span className="text-destructive text-xs">
                                Couldn’t read the stores’ stock. Close and open again.
                              </span>
                            ) : r.pickStore ? (
                              <SmartSelect
                                className="form-input h-9"
                                aria-label={`Store, ${m.component || m.item?.name}`}
                                value={r.storeId}
                                onChange={(e) => moveTo(i, e.target.value)}
                              >
                                <option value="">Pick the store</option>
                                {stores.map((w) => (
                                  <option
                                    key={w.id}
                                    value={w.id}
                                    data-sub={`${
                                      m.source === 'STORE'
                                        ? (free[m.itemId ?? '']?.find((s) => s.id === w.id)?.free ?? 0)
                                        : issueCap(request, m, w.id)
                                    } ${unit} here`}
                                  >
                                    {w.name}
                                  </option>
                                ))}
                              </SmartSelect>
                            ) : (
                              (m.warehouse?.name ?? 'Its store')
                            )}
                          </td>
                          <td className="w-36">
                            <StepInput
                              className="form-input h-9 text-right"
                              aria-label={`Issue now, ${m.component || m.item?.name}`}
                              decimals
                              max={r.max > 0 ? r.max : undefined}
                              value={r.qty}
                              onValueChange={(v) => change(i, { qty: limitDecimals(v, 3) })}
                            />
                            <span className={`block text-right text-xs ${problem ? 'text-destructive' : 'text-muted-foreground'}`}>
                              {/* Said only when the row was filled in short, and why. */}
                              {problem || r.hint}
                            </span>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
        </fieldset>
      </form>
    </FormFrame>
  )
}

/**
 * What every line used, in one window: all it holds is used unless typed
 * otherwise, and what is not returned counts as used. Beside it, the average
 * per piece the use works out to (LD-559), against the plan. What is left
 * stays on the line.
 */
export function UseAllWindow({
  round,
  onClose,
  save,
}: {
  round: SampleRound
  onClose: () => void
  save: Save
}) {
  const [rows, setRows] = useState<UseRow[]>(() => usageRows(round))
  const [note, setNote] = useState('')
  const { busy, error, setError, run } = useBatchSave(save)
  const change = (i: number, patch: Partial<UseRow>) => {
    setError('')
    setRows((all) => all.map((r, at) => (at === i ? { ...r, ...patch } : r)))
  }
  return (
    <FormFrame
      icon={PackageOpen}
      title="Record what was used"
      subtitle={`${plural(rows.length, 'line')} holding material`}
      width="max-w-4xl"
      busy={busy}
      error={error}
      onClose={onClose}
      primary={
        <button type="submit" form="sample-use-all" className="btn-primary" disabled={busy}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      }
    >
      <form
        id="sample-use-all"
        onSubmit={(e) => {
          e.preventDefault()
          e.stopPropagation()
          void run(usageBatch(rows), note)
        }}
      >
        <fieldset disabled={busy} className="space-y-3">
          <NoteSection note={note} setNote={setNote} usual="Used in the sample" />
          <Section icon={PackageOpen} title="Materials">
            <div className="overflow-x-auto">
              <table className="data-table w-full">
                <thead>
                  <tr>
                    <th>Part</th>
                    <th>Material</th>
                    <th>Colour</th>
                    <th className="text-right">Holds</th>
                    <th className="text-right">Used</th>
                    <th className="text-right">Average per piece</th>
                    <th className="text-right">Left</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => {
                    const m = r.line
                    const unit = unitOf(m)
                    const used = Number(r.used) || 0
                    const left = Math.round((r.held - used) * 1000) / 1000
                    const p = piecesForLine(round, m.colour)
                    return (
                      <tr key={m.id}>
                        <td>{m.component || '—'}</td>
                        <MaterialCell m={m} />
                        <ColourCell m={m} />
                        <td className="whitespace-nowrap text-right tabular-nums">
                          {r.held} <span className="text-muted-foreground text-xs">{unit}</span>
                        </td>
                        <td className="w-32">
                          <StepInput
                            className="form-input h-9 text-right"
                            aria-label={`Used, ${m.component || m.item?.name}`}
                            decimals
                            max={r.held}
                            value={r.used}
                            onValueChange={(v) => change(i, { used: limitDecimals(v, 3) })}
                          />
                        </td>
                        <td className="whitespace-nowrap text-right tabular-nums">
                          {averageText(averageAfterUse(m, used, p.pieces), unit)}
                          {(+m.qtyPerPiece > 0 || p.planned) && (
                            <span className="text-muted-foreground block text-xs">
                              {[
                                // Planned a piece is the average, wastage included: an older line's too (LD-559).
                                +m.qtyPerPiece > 0 ? `planned ${perPieceAverage(+m.qtyPerPiece, +m.wastagePct)} ${unit}/pc` : '',
                                p.planned ? 'on planned pieces' : '',
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </span>
                          )}
                        </td>
                        <td className={`whitespace-nowrap text-right tabular-nums ${left < 0 ? 'text-destructive' : ''}`}>
                          {left < 0 ? `${-left} ${unit} too many` : left}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <p className="text-muted-foreground mt-2 text-xs">
              What is not used stays on the line, to return to the store from its own Record button.
            </p>
          </Section>
        </fieldset>
      </form>
    </FormFrame>
  )
}
