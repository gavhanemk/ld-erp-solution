'use client'

import { useRef, type KeyboardEvent } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { StepInput } from '@/components/ui/StepInput'
import { qtyText } from './packageTypes'

/**
 * One package as typed: its size, and a note when one is worth keeping. On a
 * purchase receipt it is a roll (10 Dec 2026): its number and Unique Key
 * once saved; `locked` says why a roll already used can no longer change size.
 */
export interface SizeRow {
  qty: string
  note: string
  rollNo?: number | null
  rollKey?: string
  locked?: string | null
  /** A Job Work In roll's own marks, from the customer's challan: shown, never typed here. */
  barcode?: string | null
  designNo?: string | null
  lotNo?: string | null
}

export const emptyRow = (): SizeRow => ({ qty: '', note: '' })
/** Quantities as rows, for a list that was worked out: 49.333, 49.333, 49.334. */
export const rowsOf = (qtys: number[], notes: string[] = []): SizeRow[] => qtys.map((q, i) => ({ qty: String(q), note: notes[i] ?? '' }))
/** The sizes typed, in order, leaving out empty rows. */
export const sizesOf = (rows: SizeRow[]) => rows.map((r) => Number(r.qty)).filter((q) => Number.isFinite(q) && q > 0).map((q) => Math.round(q * 1000) / 1000)
/** The notes, lined up with `sizesOf`. */
export const notesOf = (rows: SizeRow[]) => rows.filter((r) => Number(r.qty) > 0).map((r) => r.note.trim())

/** A roll's number as the grid shows it: 01, 02… */
export const rollLabel = (n: number | null | undefined) => (n ? String(n).padStart(2, '0') : 'new')

type Col = 'size' | 'note'

/**
 * The size of each package, one box each, never a comma list: what every
 * window that makes stickers of different sizes shows. Enter in a box goes to
 * the same box on the next row and adds a row at the end, so a packing list
 * is typed down the way it is read. A long list scrolls inside its own box.
 *
 * `rollColumns` (a purchase receipt's rolls) adds the roll's number and its
 * Unique Key.
 */
export function PackageRows({
  rows,
  onChange,
  unit,
  withNotes = true,
  idPrefix = 'pack',
  max = 500,
  noteLabel = 'Note (optional)',
  rollColumns = false,
  fixed = false,
  bare = false,
  customerColumns = false,
  packName = 'Roll',
  previewCodes,
}: {
  rows: SizeRow[]
  onChange: (rows: SizeRow[]) => void
  unit: string
  /** A note on each package: "short width", "torn bag". */
  withNotes?: boolean
  /** Keeps the boxes' ids apart when two lists are on one page. */
  idPrefix?: string
  max?: number
  /** The heading over the notes: "Roll no. / note". */
  noteLabel?: string
  /** Each row is a roll: Roll · Unique Key · Qty · Note. */
  rollColumns?: boolean
  /**
   * The sticker code each row would be given, lined up with `rows` — read
   * before saving, from the same count saving itself takes from, so it is
   * shown as what it is: likely, not fixed (opening stock, the owner, 18 Dec
   * 2026). Ignored with `rollColumns`, which already carries its own
   * (different) Unique Key column.
   */
  previewCodes?: Array<string | null>
  /**
   * The rows are saved rolls whose details only change (Roll details): no
   * quantity typed, none added or taken off, each named by its roll number.
   */
  fixed?: boolean
  /** Without its own border and rounded corners: a parent already gives it one (Roll details, one per item). */
  bare?: boolean
  /** A Job Work In receipt's rolls: the customer's own barcode and the design and lot from their challan as well. */
  customerColumns?: boolean
  /** What each row is, with `rollColumns`: "Roll", or "Carton" for buttons that came in cartons. */
  packName?: string
}) {
  const list = useRef<HTMLDivElement>(null)
  const box = (col: Col, i: number) => list.current?.querySelector<HTMLInputElement>(`[data-row-col="${col}-${i}"]`) ?? null
  const set = (i: number, patch: Partial<SizeRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const add = (col: Col = 'size') => {
    if (fixed || rows.length >= max) return
    onChange([...rows, emptyRow()])
    setTimeout(() => box(col, rows.length)?.focus(), 0)
  }
  const onKey = (col: Col, i: number) => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    const next = box(col, i + 1)
    if (next) {
      next.focus()
      next.select()
    } else add(col)
  }
  const what = rollColumns ? packName.toLowerCase() : 'package'
  // A row's number in its labels: the roll's own when the list is fixed (rolls 1, 2, 4), else its place.
  const no = (r: SizeRow, i: number) => (fixed && r.rollNo ? r.rollNo : i + 1)
  // previewCodes is one per row with a real quantity, in that order — an
  // empty row (still being typed, or waiting to be filled) gets none.
  const previewIdx: Array<number | null> = []
  if (previewCodes) {
    let n = 0
    for (const r of rows) previewIdx.push(Number(r.qty) > 0 ? n++ : null)
  }
  const text = (col: Col, i: number, value: string, patch: (v: string) => Partial<SizeRow>, label: string, placeholder: string, maxLength: number) => (
    <input
      id={`${idPrefix}-${col}-${i}`}
      className="form-input h-9 w-full text-sm"
      value={value}
      maxLength={maxLength}
      placeholder={placeholder}
      onChange={(e) => set(i, patch(e.target.value))}
      onKeyDown={onKey(col, i)}
      data-row-col={`${col}-${i}`}
      aria-label={label}
    />
  )

  return (
    <div className="space-y-2">
      <div ref={list} className={`max-h-[22rem] overflow-auto ${bare ? '' : 'border-border rounded-xl border'}`}>
        <table className={`data-table w-full ${customerColumns ? 'min-w-[56rem]' : rollColumns ? 'min-w-[40rem]' : ''}`}>
          <thead className="sticky top-0 z-10">
            <tr className="bg-secondary">
              <th style={{ width: rollColumns ? 64 : 44 }}>{rollColumns ? packName : '#'}</th>
              {rollColumns && <th style={{ width: customerColumns ? 230 : 250 }}>Unique Key</th>}
              {previewCodes && !rollColumns && <th style={{ width: 190 }}>Unique Key</th>}
              {customerColumns && <th style={{ width: 150 }}>Customer barcode</th>}
              {customerColumns && <th style={{ width: 150 }}>Design · lot</th>}
              <th style={{ width: withNotes ? (rollColumns ? 130 : 160) : undefined, textAlign: 'right' }}>
                {rollColumns ? `Qty (${unit})` : `Size (${unit})`}
              </th>
              {withNotes && <th>{noteLabel}</th>}
              {!fixed && <th style={{ width: 44 }} />}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td className="text-muted-foreground text-xs tabular-nums">
                  {rollColumns ? rollLabel(r.rollNo) : i + 1}
                  {r.locked && <span className="warn-text block text-[10px] leading-tight">{r.locked}</span>}
                </td>
                {rollColumns && (
                  <td className="truncate font-mono text-xs" title={r.rollKey || undefined}>
                    {r.rollKey || <span className="text-muted-foreground font-sans italic">given on save</span>}
                  </td>
                )}
                {previewCodes && !rollColumns && (
                  <td className="truncate font-mono text-xs text-muted-foreground" title={previewIdx[i] != null ? (previewCodes[previewIdx[i]!] ?? undefined) : undefined}>
                    {previewIdx[i] == null ? (
                      '—'
                    ) : previewCodes[previewIdx[i]!] ? (
                      previewCodes[previewIdx[i]!]
                    ) : (
                      <span className="italic">given on save</span>
                    )}
                  </td>
                )}
                {customerColumns && (
                  <td className="truncate font-mono text-xs" title={r.barcode || undefined}>
                    {r.barcode || <span className="text-muted-foreground font-sans">—</span>}
                  </td>
                )}
                {customerColumns && (
                  <td className="truncate text-xs" title={[r.designNo && `Design ${r.designNo}`, r.lotNo && `Lot ${r.lotNo}`].filter(Boolean).join(' · ') || undefined}>
                    {[r.designNo && `Design ${r.designNo}`, r.lotNo && `Lot ${r.lotNo}`].filter(Boolean).join(' · ') || <span className="text-muted-foreground">—</span>}
                  </td>
                )}
                <td>
                  {fixed ? (
                    <span className="block text-right text-sm font-medium tabular-nums text-foreground">{qtyText(Number(r.qty) || 0)}</span>
                  ) : (
                    <StepInput
                      id={`${idPrefix}-size-${i}`}
                      decimals
                      className="form-input h-9 w-full text-right tabular-nums"
                      value={r.qty}
                      onValueChange={(v) => set(i, { qty: v })}
                      onKeyDown={onKey('size', i)}
                      disabled={!!r.locked}
                      data-size-row={i}
                      data-row-col={`size-${i}`}
                      aria-label={rollColumns ? `Qty of ${what} ${no(r, i)}` : `Size of package ${i + 1}`}
                    />
                  )}
                </td>
                {withNotes && (
                  <td>{text('note', i, r.note, (v) => ({ note: v }), `Note on ${what} ${no(r, i)}`, 'e.g. short width, torn bag', 120)}</td>
                )}
                {!fixed && (
                  <td>
                    <button
                      type="button"
                      className="btn-ghost text-muted-foreground hover:text-destructive p-1.5"
                      onClick={() => onChange(rows.length > 1 ? rows.filter((_, j) => j !== i) : [emptyRow()])}
                      disabled={!!r.locked}
                      title={r.locked ? `This roll has been ${r.locked}: it stays` : undefined}
                      aria-label={`Remove ${what} ${i + 1}`}
                    >
                      <Trash2 size={14} />
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!fixed && (
        <button type="button" className="btn-ghost border-border h-9 w-full justify-center border border-dashed text-sm" onClick={() => add()} disabled={rows.length >= max}>
          <Plus size={14} /> {`Add a ${what}`}
        </button>
      )}
    </div>
  )
}
