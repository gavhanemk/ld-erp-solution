'use client'

import { useMemo, useState } from 'react'
import { CheckCircle2, ClipboardPaste, Package, Wand2 } from 'lucide-react'
import { FormFrame } from '@/components/ui/FormFrame'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { parseSizes, splitEvenly } from '@/components/packages/packageTypes'
import { PackageRows, emptyRow, type SizeRow } from '@/components/packages/PackageRows'

export type PackageRow = SizeRow

/** One package as the window gives it back: its size and note, and as a roll its number, design and shade lot. */
export interface SavedRow {
  qty: number
  note: string
  rollNo: number | null
  designNo: string
  shadeLot: string
}

const round3 = (n: number) => Math.round(n * 1000) / 1000
const fmt = (n: number) => round3(n).toLocaleString('en-IN', { maximumFractionDigits: 3 })
const num = (s: string) => {
  const n = Number(s)
  return Number.isFinite(n) ? n : 0
}
/** "roll" 2 → "rolls", "box" 2 → "boxes". */
const plural = (word: string, n: number) => (n === 1 ? word : /(s|x|ch|sh)$/.test(word) ? `${word}es` : `${word}s`)

/**
 * A packing list pasted in: one size a line as before, or rows copied from a
 * sheet with tabs between size, design no., shade lot and note.
 */
function parsePasted(text: string): Array<{ qty: number; designNo: string; shadeLot: string; note: string }> {
  if (!text.includes('\t')) return parseSizes(text).map((qty) => ({ qty, designNo: '', shadeLot: '', note: '' }))
  return text
    .split(/\r?\n/)
    .map((line) => line.split('\t').map((c) => c.trim()))
    .map(([size, designNo = '', shadeLot = '', note = '']) => ({ qty: round3(num((size ?? '').replace(/,/g, ''))), designNo, shadeLot, note }))
    .filter((r) => r.qty > 0)
}

/**
 * The size of every package a receipt line came in, one row each, with a note
 * where one is worth keeping: "short width", "torn bag". One sticker is made
 * for each row, with its own quantity and note.
 *
 * Opened over the receipt from its "Packed as" cell. Many parcels are entered
 * the way a storekeeper reads a packing list: a quick fill for the standard
 * pack ("10 packets of 50"), a box to paste the supplier's list, then rows to
 * correct one by one. The total is checked against what arrived as it is
 * typed; when the parcels add up to something else, what arrived can be set
 * to their total from here.
 *
 * `rollColumns` (10 Dec 2026): each package is a roll, numbered when the
 * receipt is saved, with its design no. and the supplier's shade lot, and a
 * line under the grid saying which rolls share a shade lot.
 */
export function PackageSizesDialog({
  item,
  unit,
  received,
  packType,
  packNouns,
  perPack,
  places = 3,
  initial,
  onSave,
  onClose,
  rollColumns = false,
}: {
  item: string
  unit: string
  /** What the receipt line says arrived. */
  received: number
  packType: string
  packNouns: Array<{ value: string; label: string }>
  /** The item's own qty per sticker, to start the quick fill with. */
  perPack?: number | null
  /** How finely the item is counted: 0 splits pieces and cartons whole. */
  places?: number
  initial: PackageRow[]
  onSave: (r: { rows: SavedRow[]; packType: string; received?: number }) => void
  onClose: () => void
  /** Each package is a roll: Roll · Qty · Design no. · Shade lot · Note. */
  rollColumns?: boolean
}) {
  const [rows, setRows] = useState<PackageRow[]>(initial.length ? initial : [emptyRow()])
  const [type, setType] = useState(packType)
  const [fillCount, setFillCount] = useState(() =>
    perPack && received > 0 ? String(Math.max(1, Math.ceil(received / perPack))) : '',
  )
  const [fillSize, setFillSize] = useState(() => (perPack ? String(perPack) : ''))
  const [pasting, setPasting] = useState(false)
  const [pasted, setPasted] = useState('')
  const noun = packNouns.find((n) => n.value === type)?.label.toLowerCase() ?? 'packages'
  const one = rollColumns ? 'roll' : noun.replace(/s$/, '')

  const sizes = rows.map((r) => num(r.qty))
  const filled = sizes.filter((q) => q > 0)
  const total = round3(filled.reduce((s, q) => s + q, 0))
  const diff = round3(total - received)
  const empty = rows.findIndex((r) => !(num(r.qty) > 0))
  const matches = filled.length > 0 && empty < 0 && Math.abs(diff) <= 0.0005

  /*
   * "10 packets of 50": the standard pack. Without a size, what arrived is
   * split evenly. Only the sizes change: what was typed in the other columns
   * stays on its row, and a roll already used keeps its size.
   */
  const quickFill = () => {
    const n = Math.floor(num(fillCount))
    if (!(n >= 1)) return
    const each = num(fillSize)
    const qtys = each > 0 ? Array<number>(n).fill(round3(each)) : splitEvenly(received, n, places)
    setRows(qtys.map((q, i) => (rows[i]?.locked ? rows[i] : { ...(rows[i] ?? emptyRow()), qty: String(q) })))
  }
  const usePasted = () => {
    const list = parsePasted(pasted)
    if (!list.length) return
    // Pasted over the rows in order: a roll already numbered keeps its number.
    setRows(list.map((p, i) => ({ ...(rows[i] ?? emptyRow()), qty: String(p.qty), designNo: p.designNo || rows[i]?.designNo || '', shadeLot: p.shadeLot || rows[i]?.shadeLot || '', note: p.note || rows[i]?.note || '' })))
    setPasting(false)
    setPasted('')
  }

  const save = (alsoReceived?: number) =>
    onSave({
      rows: rows
        .filter((r) => num(r.qty) > 0)
        .map((r) => ({ qty: round3(num(r.qty)), note: r.note.trim(), rollNo: r.rollNo ?? null, designNo: (r.designNo ?? '').trim(), shadeLot: (r.shadeLot ?? '').trim() })),
      packType: type,
      ...(alsoReceived != null ? { received: alsoReceived } : {}),
    })

  // Save stays pressable: it says what is missing and goes to it (owner's rule).
  const trySave = () => {
    if (matches) return save()
    if (empty >= 0 && filled.length) document.getElementById(`pack-size-${empty}`)?.focus()
  }

  const status = useMemo(() => {
    if (!filled.length) return { tone: 'muted', text: `Enter the size of each ${one}, or fill them in above.` }
    if (empty >= 0)
      return {
        tone: 'warn',
        text: rollColumns ? `Roll ${empty + 1} has no quantity. Fill it in or remove it.` : `Row ${empty + 1} has no size. Fill it in or remove it.`,
      }
    if (Math.abs(diff) <= 0.0005) return { tone: 'ok', text: `${filled.length} ${plural(one, filled.length)} · ${fmt(total)} ${unit}, the same as arrived.` }
    return {
      tone: 'warn',
      text: `${filled.length} ${plural(one, filled.length)} add up to ${fmt(total)} ${unit}, but ${fmt(received)} ${unit} arrived: ${fmt(Math.abs(diff))} ${unit} ${diff < 0 ? 'short' : 'over'}.`,
    }
  }, [filled.length, empty, diff, total, received, unit, noun, one, rollColumns])

  // Which rolls share a shade lot: they are cut together, the others apart.
  const shades = useMemo(() => {
    if (!rollColumns) return null
    const counts = new Map<string, number>()
    let without = 0
    for (const r of rows) {
      if (!(num(r.qty) > 0)) continue
      const lot = (r.shadeLot ?? '').trim()
      if (lot) counts.set(lot, (counts.get(lot) ?? 0) + 1)
      else without++
    }
    if (!counts.size) return null
    const parts = [...counts].map(([lot, n]) => `${lot} × ${n} ${plural('roll', n)}`)
    if (without) parts.push(`no shade lot × ${without} ${plural('roll', without)}`)
    return `Shade lots: ${parts.join(' · ')}`
  }, [rows, rollColumns])

  return (
    <FormFrame
      icon={Package}
      title="Package sizes"
      subtitle={`${item} · ${fmt(received)} ${unit} arrived. One sticker is made for each ${one} below.`}
      onClose={onClose}
      width={rollColumns ? 'max-w-5xl' : 'max-w-4xl'}
      primaryInHeader={false}
      primary={
        <button type="button" className="btn-primary" onClick={trySave}>
          <CheckCircle2 size={15} /> Save sizes
        </button>
      }
      footer={
        <>
          {!matches && filled.length > 0 && empty < 0 && (
            <button type="button" className="btn-secondary" onClick={() => save(total)} title="The parcels were weighed or measured: what arrived is their total">
              Use {fmt(total)} {unit} as received
            </button>
          )}
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
        </>
      }
      footerNote={<span className={status.tone === 'ok' ? 'text-primary' : status.tone === 'warn' ? 'warn-text' : ''}>{status.text}</span>}
    >
      <div className="space-y-4">
        {/* The standard pack, in one line, and the supplier's list pasted in. */}
        <div className="border-border bg-secondary/40 space-y-2 rounded-xl border p-3">
          <div className="flex flex-wrap items-end gap-2 text-sm">
            <label className="text-muted-foreground flex flex-col text-xs">
              How many
              <StepInput id="pack-fill-count" className="form-input mt-1 h-9 w-20 text-right" value={fillCount} onValueChange={setFillCount} aria-label="How many packages" />
            </label>
            <label className="text-muted-foreground flex flex-col text-xs">
              Of what
              <SmartSelect id="pack-type" className="form-input mt-1 h-9 w-32" value={type} onChange={(e) => setType(e.target.value)} aria-label="What one package is">
                {packNouns.map((n) => (
                  <option key={n.value} value={n.value}>
                    {n.label}
                  </option>
                ))}
              </SmartSelect>
            </label>
            <label className="text-muted-foreground flex flex-col text-xs">
              Each holding
              <span className="mt-1 flex items-center gap-1.5">
                <StepInput id="pack-fill-size" decimals className="form-input h-9 w-24 text-right" value={fillSize} onValueChange={setFillSize} placeholder="even" aria-label="How much each holds" />
                <span className="text-foreground text-sm">{unit}</span>
              </span>
            </label>
            <button type="button" className="btn-secondary h-9" onClick={quickFill} disabled={!(num(fillCount) >= 1)}>
              <Wand2 size={14} /> Fill the rows
            </button>
            <button type="button" className="text-primary ml-auto text-xs font-medium hover:underline" onClick={() => setPasting((p) => !p)}>
              <ClipboardPaste size={13} className="mr-1 inline" />
              {pasting ? 'Close' : 'Paste a packing list'}
            </button>
          </div>
          <p className="text-muted-foreground text-[11px]">
            The standard pack fills every row at once: 10 packets of 50. Leave "each holding" empty to split what arrived evenly. Then change any row that differs.
            {rollColumns ? ' Filling changes only the quantities; design no. and shade lot stay.' : ''}
          </p>
          {pasting && (
            <div className="space-y-1.5">
              <textarea
                id="pack-paste"
                className="form-input min-h-[5rem] w-full text-sm"
                placeholder={
                  rollColumns
                    ? 'One size a line, or rows copied from a sheet:\nsize · design no. · shade lot · note'
                    : 'One size a line, or with commas:\n100\n98.5\n101'
                }
                value={pasted}
                onChange={(e) => setPasted(e.target.value)}
              />
              <button type="button" className="btn-secondary h-8 text-xs" onClick={usePasted} disabled={!parsePasted(pasted).length}>
                Use {parsePasted(pasted).length || ''} sizes
              </button>
            </div>
          )}
        </div>

        {/* One row a package: its size, and a note when one is worth keeping. */}
        <PackageRows rows={rows} onChange={setRows} unit={unit} max={1000} rollColumns={rollColumns} />
        {shades && <p className="text-muted-foreground text-xs">{shades}</p>}
      </div>
    </FormFrame>
  )
}
