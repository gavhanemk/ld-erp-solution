'use client'
import { useEffect, useRef, useState } from 'react'
import { ImageOff, Loader2, Plus, Save, Trash2, Upload } from 'lucide-react'
import {
  ARTWORK_TECHNIQUES,
  ARTWORK_TECHNIQUE_LABEL,
  COLOURWAY_COMPONENTS,
  SAMPLE_COLOUR_RESULT_LABEL,
  SKETCH_VIEWS,
  SKETCH_VIEW_LABEL,
  TECH_PACK_LABELS,
  TECH_PACK_MAX_ARTWORK,
  TECH_PACK_MAX_CALLOUTS,
  TECH_PACK_MAX_SKETCHES,
  type SampleAttachment,
  type SampleColourResult,
  type SampleConstructionRow,
  type TechPackContent,
  type TechPackLabels,
  type TechPackMaterialNote,
} from '@ld-erp/shared'
import { cn } from '@/lib/utils'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { FileThumb } from '@/components/ui/FilePreview'
import { WashSymbol } from '@/components/packages/WashCare'
import { CELL, TH } from '../spec/parts'
import { ConstructionTable } from '../spec/ConstructionTable'
import type { ConstructionEditRow } from '../specRules'
import type { TechPackTable } from '../techPack'
import type { ColourwayGridRow, TechPackColour, TechPackMaterialRow } from '../techPackForm'

/**
 * The tech pack window's parts (owner, 15 Dec 2026), one per section. What
 * the sample already knows is shown and changed in its specification; the
 * rest is typed here and kept with the tech pack.
 */

export type SetContent = (change: (c: TechPackContent) => TechPackContent) => void
const LINKS = '/sampling/attachments'
let seq = 0
const newKey = (prefix: string) => `${prefix}${Date.now().toString(36)}${++seq}`

const Field = ({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) => (
  <label className="block">
    <span className="form-label">{label}</span>
    {children}
    {hint && <span className="text-muted-foreground mt-1 block text-xs">{hint}</span>}
  </label>
)
/** Opens that part of the sample's specification (LD-559): the window asks first if there is something unsaved. */
const OpenSpec = ({ part, onOpen }: { part: string; onOpen: () => void }) => (
  <button type="button" className="btn-secondary h-7 shrink-0 px-2.5 text-xs" onClick={onOpen}>
    Open Specification → {part}
  </button>
)
const FromSpec = ({ part, onOpen, source = 'the sample’s specification' }: { part: string; onOpen?: () => void; source?: string }) => (
  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
    <p className="text-muted-foreground text-xs">From {source}. Change it in Specification → {part}.</p>
    {onOpen && <OpenSpec part={part} onOpen={onOpen} />}
  </div>
)

/** A table as the PDF prints it, shown read-only. */
export function ReadTable({ table }: { table: TechPackTable }) {
  if (!table.rows.length) return <p className="text-muted-foreground text-sm">{table.empty}</p>
  return (
    <div className="border-border overflow-x-auto rounded-lg border">
      <table className="w-full min-w-max text-sm">
        <thead className="bg-secondary/60">
          <tr className="border-border border-b">
            {table.head.map((h) => (
              <th key={h} className={cn(TH, 'px-3')}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, i) => (
            <tr key={i} className="border-border/50 border-b align-top">
              {row.map((cell, j) => (
                <td key={j} className="whitespace-pre-line px-3 py-1.5">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function CoverPart({
  facts,
  content,
  set,
  readOnly,
}: {
  facts: Array<[string, string]>
  content: TechPackContent
  set: SetContent
  readOnly: boolean
}) {
  const cover = (patch: Partial<TechPackContent['cover']>) => set((c) => ({ ...c, cover: { ...c.cover, ...patch } }))
  const sketchPick = (value: string | null, onPick: (v: string | null) => void, label: string) => (
    <Field label={label} hint={content.sketches.length ? undefined : 'Add sketches in Technical sketches first.'}>
      <SmartSelect
        className="form-input w-full"
        value={value ?? ''}
        disabled={readOnly || !content.sketches.length}
        onChange={(e) => onPick(e.target.value || null)}
        aria-label={label}
      >
        <option value="">None</option>
        {content.sketches.map((s, i) => (
          <option key={s.key} value={s.key}>
            {`${i + 1}. ${SKETCH_VIEW_LABEL[s.view]}${s.title ? ` — ${s.title}` : ''}`}
          </option>
        ))}
      </SmartSelect>
    </Field>
  )
  return (
    <div className="space-y-4">
      <dl className="border-border grid gap-x-6 gap-y-1.5 rounded-lg border p-3 text-sm sm:grid-cols-2">
        {facts.map(([k, v]) => (
          <div key={k} className="flex gap-3">
            <dt className="text-muted-foreground w-28 shrink-0">{k}</dt>
            <dd className="font-medium">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="text-muted-foreground text-xs">These come from the sample and its style. The version and date are added when the PDF is made.</p>
      {/* The buyer's style ref is the request's, among the facts above (16 Dec 2026). */}
      <div className="grid gap-3 sm:grid-cols-2">
        {sketchPick(content.cover.frontSketch, (v) => cover({ frontSketch: v }), 'Front sketch on the cover')}
        {sketchPick(content.cover.backSketch, (v) => cover({ backSketch: v }), 'Back sketch on the cover')}
      </div>
      <Field label="Description">
        <textarea
          className="form-input w-full"
          rows={3}
          maxLength={1000}
          disabled={readOnly}
          placeholder="What the garment is, in a line"
          value={content.cover.description}
          onChange={(e) => cover({ description: e.target.value })}
        />
      </Field>
    </div>
  )
}

/** A new sketch on a picture: the first is the front view, the rest are details. */
export const sketchOn = (attachmentId: string, already: number): TechPackContent['sketches'][number] => ({
  key: newKey('k'),
  attachmentId,
  view: already ? 'DETAIL' : 'FRONT',
  title: '',
  callouts: [''],
})

export function SketchesPart({
  content,
  set,
  pictures,
  readOnly,
  onUpload,
  uploading = false,
}: {
  content: TechPackContent
  set: SetContent
  /** The pictures in the sample's Files. */
  pictures: SampleAttachment[]
  readOnly: boolean
  /**
   * Adds a picture to the sample's Files and a sketch on it (LD-559). Given only to
   * someone who may add files; the window says where a refusal goes.
   */
  onUpload?: (file: File) => Promise<void>
  /** A picture is being sent. */
  uploading?: boolean
}) {
  const pick = useRef<HTMLInputElement>(null)
  const sketch = (key: string, patch: Partial<TechPackContent['sketches'][number]>) =>
    set((c) => ({ ...c, sketches: c.sketches.map((s) => (s.key === key ? { ...s, ...patch } : s)) }))
  const add = () => set((c) => ({ ...c, sketches: [...c.sketches, sketchOn(pictures[0]?.id ?? '', c.sketches.length)] }))
  const remove = (key: string) =>
    set((c) => ({
      ...c,
      sketches: c.sketches.filter((s) => s.key !== key),
      cover: {
        ...c.cover,
        frontSketch: c.cover.frontSketch === key ? null : c.cover.frontSketch,
        backSketch: c.cover.backSketch === key ? null : c.cover.backSketch,
      },
    }))
  return (
    <div className="space-y-3">
      <p className="text-muted-foreground text-xs">
        Front, back and detail drawings or photos from the sample’s Files, each with numbered notes beside it. Add a picture here or in Files to use it.
      </p>
      {!content.sketches.length && <p className="text-muted-foreground text-sm">No sketches yet.</p>}
      {content.sketches.map((s, i) => {
        const file = pictures.find((p) => p.id === s.attachmentId)
        return (
          <div key={s.key} className="border-border flex flex-col gap-3 rounded-lg border p-3 sm:flex-row">
            <div className="bg-secondary/40 flex h-32 w-full shrink-0 items-center justify-center overflow-hidden rounded-md sm:w-40">
              {file ? (
                <FileThumb linkBasePath={LINKS} file={file} />
              ) : (
                <span className="warn-text flex flex-col items-center gap-1 text-center text-xs">
                  <ImageOff size={18} /> Picture no longer in Files
                </span>
              )}
            </div>
            <div className="min-w-0 flex-1 space-y-2">
              <div className="grid gap-2 sm:grid-cols-[2fr_1fr_2fr]">
                <Field label={`${i + 1}. Picture`}>
                  <SmartSelect className="form-input w-full" value={s.attachmentId} disabled={readOnly} onChange={(e) => sketch(s.key, { attachmentId: e.target.value })} aria-label={`Sketch ${i + 1} picture`}>
                    {!file && <option value={s.attachmentId}>Picture no longer in Files</option>}
                    {pictures.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.fileName}
                      </option>
                    ))}
                  </SmartSelect>
                </Field>
                <Field label="View">
                  <SmartSelect className="form-input w-full" value={s.view} disabled={readOnly} onChange={(e) => sketch(s.key, { view: e.target.value as typeof s.view })} aria-label={`Sketch ${i + 1} view`}>
                    {SKETCH_VIEWS.map((v) => (
                      <option key={v} value={v}>
                        {SKETCH_VIEW_LABEL[v]}
                      </option>
                    ))}
                  </SmartSelect>
                </Field>
                <Field label="Title">
                  <input className="form-input w-full" value={s.title} disabled={readOnly} maxLength={120} placeholder="e.g. Front view" onChange={(e) => sketch(s.key, { title: e.target.value })} />
                </Field>
              </div>
              <div className="space-y-1.5">
                <span className="form-label">Notes beside the picture</span>
                {s.callouts.map((note, j) => (
                  <div key={j} className="flex items-center gap-2">
                    <span className="text-primary w-5 shrink-0 text-right font-mono text-xs font-semibold">{j + 1}.</span>
                    <input
                      className={cn(CELL, 'w-full')}
                      value={note}
                      disabled={readOnly}
                      maxLength={200}
                      placeholder="e.g. Patch pocket 2 cm below yoke"
                      aria-label={`Sketch ${i + 1} note ${j + 1}`}
                      onChange={(e) => sketch(s.key, { callouts: s.callouts.map((x, k) => (k === j ? e.target.value : x)) })}
                    />
                    {!readOnly && (
                      <button type="button" className="btn-ghost h-8 px-2" title="Take this note off" onClick={() => sketch(s.key, { callouts: s.callouts.filter((_, k) => k !== j) })}>
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                ))}
                {!readOnly && (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="btn-secondary h-8 px-3 text-xs"
                      disabled={s.callouts.length >= TECH_PACK_MAX_CALLOUTS}
                      onClick={() => sketch(s.key, { callouts: [...s.callouts, ''] })}
                    >
                      <Plus size={14} /> Add a note
                    </button>
                    <button type="button" className="btn-ghost h-8 px-3 text-xs" onClick={() => remove(s.key)}>
                      <Trash2 size={14} /> Remove sketch
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )
      })}
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-secondary h-9 px-3 text-sm"
            disabled={!pictures.length || content.sketches.length >= TECH_PACK_MAX_SKETCHES}
            title={!pictures.length ? (onUpload ? 'Upload a picture first' : 'Add a picture to the sample’s Files first') : undefined}
            onClick={add}
          >
            <Plus size={14} /> Add sketch
          </button>
          {onUpload && (
            <>
              <input
                ref={pick}
                type="file"
                accept="image/*"
                hidden
                aria-label="Choose a picture to upload"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  // Cleared, so the same picture can be chosen again after a refusal.
                  e.target.value = ''
                  if (file) void onUpload(file)
                }}
              />
              <button type="button" className="btn-secondary h-9 px-3 text-sm" disabled={uploading} onClick={() => pick.current?.click()}>
                {uploading ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />} Upload picture
              </button>
            </>
          )}
        </div>
      )}
      {!pictures.length && (
        <p className="warn-text text-xs">
          {onUpload && !readOnly ? 'The sample has no pictures yet. Upload one to start a sketch.' : 'The sample has no pictures in Files yet.'}
        </p>
      )}
    </div>
  )
}

/**
 * Construction, as it is being changed here (LD-559). The window holds it, not the
 * card: a folded card is not drawn, and what was typed in it must stay counted as
 * unsaved.
 */
export interface ConstructionEdit {
  rows: ConstructionEditRow[]
  notes: string
  /** The rows or notes differ from the saved ones. */
  changed: boolean
  saving: boolean
  /** The server's sentence when the save was refused; the edits stay. */
  error: string
  onChange: (rows: ConstructionEditRow[], notes: string) => void
  onSave: () => void
}

/**
 * Construction (16 Dec 2026): the specification's table and notes, printed from
 * there. Read only here, until the latest round is a draft and nothing in the
 * specification behind is unsaved (LD-559): then it is changed in place and
 * saved to that round's specification. `lock` says why it is not, in words.
 */
export function ConstructionPart({
  rows,
  notes,
  lock,
  edit,
  readOnly,
  onOpen,
}: {
  /** The specification's filled rows, for the read-only view. */
  rows: SampleConstructionRow[]
  notes: string
  /** Why it cannot be changed here (constructionLock); null when it can. */
  lock: string | null
  edit?: ConstructionEdit
  /** The window is saving or making: nothing is typed meanwhile. */
  readOnly: boolean
  onOpen?: () => void
}) {
  if (lock === null && edit) {
    const locked = readOnly || edit.saving
    return (
      <div className="space-y-3">
        <ConstructionTable rows={edit.rows} readOnly={locked} onChange={(next) => edit.onChange(next, edit.notes)} />
        <Field label="Construction notes">
          <textarea
            rows={2}
            className="form-input w-full"
            maxLength={4000}
            disabled={locked}
            placeholder="Anything the table does not say"
            value={edit.notes}
            onChange={(e) => edit.onChange(edit.rows, e.target.value)}
          />
        </Field>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="btn-primary h-9 px-3 text-sm" disabled={locked || !edit.changed} onClick={edit.onSave}>
            {edit.saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Save construction
          </button>
          <span className="text-muted-foreground text-xs">
            {edit.changed ? 'Not saved yet. ' : ''}Saving here changes the sample’s specification.
          </span>
        </div>
        {edit.error && (
          <p role="alert" className="warn-text text-sm">
            {edit.error}
          </p>
        )}
        <FromSpec part="Style & colours" onOpen={onOpen} />
      </div>
    )
  }
  const keyed = rows.map((r, i) => ({ ...r, key: `spec-${i}` }))
  return (
    <div className="space-y-3">
      <ConstructionTable rows={keyed} readOnly />
      {notes.trim() && (
        <div className="border-border rounded-lg border p-3 text-sm">
          <span className="form-label">Construction notes</span>
          <p className="whitespace-pre-line">{notes.trim()}</p>
        </div>
      )}
      {lock && <p className="text-muted-foreground text-xs">{lock}</p>}
      <FromSpec part="Style & colours" onOpen={onOpen} />
    </div>
  )
}

export function MaterialsPart({
  rows,
  table,
  content,
  set,
  readOnly,
  onOpen,
}: {
  rows: TechPackMaterialRow[]
  /** The rows as the PDF prints them, for the columns read from the specification. */
  table: TechPackTable
  content: TechPackContent
  set: SetContent
  readOnly: boolean
  /** Opens Specification → Materials. */
  onOpen?: () => void
}) {
  const note = (r: TechPackMaterialRow, patch: Partial<Pick<TechPackMaterialNote, 'supplierRef' | 'placement'>>) =>
    set((c) => {
      const id = r.line.id ?? ''
      const had = c.materials.find((m) => m.lineId === id)
      const next: TechPackMaterialNote = {
        lineId: id,
        component: r.line.component,
        itemId: r.line.itemId,
        colour: r.line.colour,
        supplierRef: had?.supplierRef ?? '',
        placement: had?.placement ?? '',
        ...patch,
      }
      return { ...c, materials: had ? c.materials.map((m) => (m.lineId === id ? next : m)) : [...c.materials, next] }
    })
  if (!rows.length)
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="text-muted-foreground text-sm">
          None yet. The bill of materials is the sample’s BOM: add or make it in Specification → Materials.
        </p>
        {onOpen && <OpenSpec part="Materials" onOpen={onOpen} />}
      </div>
    )
  const shown = table.head.slice(0, -2)
  return (
    <div className="space-y-2">
      {/* The bill of materials is the sample's BOM (LD-559), said with rows as without. */}
      <FromSpec part="Materials" source="the sample’s BOM" onOpen={onOpen} />
      <div className="border-border overflow-x-auto rounded-lg border">
        <table className="w-full min-w-max text-sm">
          <thead className="bg-secondary/60">
            <tr className="border-border border-b">
              {shown.map((h) => (
                <th key={h} className={cn(TH, 'px-3')}>
                  {h}
                </th>
              ))}
              <th className={cn(TH, 'w-44')}>Supplier / article</th>
              <th className={cn(TH, 'w-48 pr-3')}>Placement</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const n = content.materials.find((m) => m.lineId === r.line.id)
              return (
                <tr key={`${r.line.id}-${i}`} className="border-border/50 border-b">
                  {table.rows[i].slice(0, -2).map((cell, j) => (
                    <td key={j} className="px-3 py-1.5">
                      {cell}
                    </td>
                  ))}
                  <td className="px-1.5 py-1.5">
                    <input className={cn(CELL, 'w-full')} value={n?.supplierRef ?? ''} disabled={readOnly || !r.line.id} maxLength={120} onChange={(e) => note(r, { supplierRef: e.target.value })} aria-label={`Line ${i + 1} supplier or article`} />
                  </td>
                  <td className="py-1.5 pl-1.5 pr-3">
                    <input className={cn(CELL, 'w-full')} value={n?.placement ?? ''} disabled={readOnly || !r.line.id} maxLength={200} onChange={(e) => note(r, { placement: e.target.value })} aria-label={`Line ${i + 1} placement`} />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

export function ColourwaysPart({
  grid,
  colours,
  pieces,
  content,
  set,
  readOnly,
  onOpen,
}: {
  grid: ColourwayGridRow[]
  colours: TechPackColour[]
  /** The colour × size pieces, as the PDF prints them. */
  pieces: TechPackTable
  content: TechPackContent
  set: SetContent
  readOnly: boolean
  /** Opens Specification → Style & colours. */
  onOpen?: () => void
}) {
  // A typed cell, on a typed row or on a material row no line fills for that colour.
  const type = (row: ColourwayGridRow, colourKey: string, text: string) =>
    set((c) => {
      const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
      const had = row.typed ? c.colourways.find((x) => x.key === row.key) : c.colourways.find((x) => same(x.component, row.component))
      const next = had
        ? { ...had, cells: { ...had.cells, [colourKey]: text } }
        : { key: newKey('w'), component: row.component, cells: { [colourKey]: text } }
      return { ...c, colourways: had ? c.colourways.map((x) => (x === had ? next : x)) : [...c.colourways, next] }
    })
  const addRow = (component: string) =>
    component.trim() &&
    !grid.some((g) => g.component.trim().toLowerCase() === component.trim().toLowerCase()) &&
    set((c) => ({ ...c, colourways: [...c.colourways, { key: newKey('w'), component: component.trim(), cells: {} }] }))
  if (!colours.length)
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="text-muted-foreground text-sm">None yet. The colours come from Specification → Style & colours.</p>
        {onOpen && <OpenSpec part="Style & colours" onOpen={onOpen} />}
      </div>
    )
  return (
    <div className="space-y-4">
      <p className="text-muted-foreground text-xs">
        A cell a material fills is shown as the material, and changed in Specification → Materials. Type only what no material says: a print’s Pantone, a thread shade.
      </p>
      <div className="border-border overflow-x-auto rounded-lg border">
        <table className="w-full min-w-max text-sm">
          <thead className="bg-secondary/60">
            <tr className="border-border border-b">
              <th className={cn(TH, 'w-44 pl-3')}>Part</th>
              {colours.map((c) => (
                <th key={c.key} className={cn(TH, 'w-52')}>
                  {c.colour} <span className="text-muted-foreground font-normal normal-case">· R{c.revision}</span>
                </th>
              ))}
              <th className={cn(TH, 'w-12 pr-3')}>
                <span className="sr-only">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {grid.map((g) => (
              <tr key={g.key} className="border-border/50 border-b">
                <td className="py-1.5 pl-3 pr-1.5 font-medium">{g.component}</td>
                {colours.map((c) => {
                  const cell = g.cells[c.key]
                  return (
                    <td key={c.key} className="px-1.5 py-1.5">
                      {cell?.fromMaterials ? (
                        <span title="From the materials">{cell.text || '—'}</span>
                      ) : (
                        <input
                          className={cn(CELL, 'w-full')}
                          value={cell?.text ?? ''}
                          disabled={readOnly}
                          maxLength={120}
                          placeholder="e.g. Pantone 19-4052"
                          onChange={(e) => type(g, c.key, e.target.value)}
                          aria-label={`${g.component}, ${c.colour}`}
                        />
                      )}
                    </td>
                  )
                })}
                <td className="py-1.5 pl-1 pr-3">
                  {g.typed && !readOnly && (
                    <button type="button" className="btn-ghost h-8 px-2" title="Take this row off" onClick={() => set((c) => ({ ...c, colourways: c.colourways.filter((x) => x.key !== g.key) }))}>
                      <Trash2 size={14} />
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!readOnly && content.colourways.length < 40 && (
        <div className="w-64">
          <SmartSelect className="form-input w-full" value="" onChange={(e) => addRow(e.target.value)} onCreate={(typed) => addRow(typed)} createNoun="part" aria-label="Add a part">
            <option value="">Add a part…</option>
            {COLOURWAY_COMPONENTS.filter((p) => !grid.some((g) => g.component.toLowerCase() === p.toLowerCase())).map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </SmartSelect>
        </div>
      )}
      <div className="space-y-1.5">
        <span className="form-label">Colours and pieces</span>
        <ReadTable table={pieces} />
        <FromSpec part="Style & colours" onOpen={onOpen} />
      </div>
    </div>
  )
}

export function MeasurementsPart({ table, onOpen }: { table: TechPackTable; onOpen?: () => void }) {
  return (
    <div className="space-y-2">
      <FromSpec part="Measurements" onOpen={onOpen} />
      <ReadTable table={table} />
    </div>
  )
}

const whole = (v: string, min: number, max: number) => (v.trim() ? Math.min(max, Math.max(min, Math.round(Number(v)) || min)) : null)
/**
 * A figure with decimals (review, 15 Dec 2026): the box keeps what is being
 * typed — "2." stays "2." until the "5" comes — and the form gets the number
 * (two decimals, 0 to `max`, none when empty). Built from the number alone,
 * the box turned "2." into "2", and "2.5" was saved as 25.
 */
function DecimalBox({
  value,
  onChange,
  max,
  className,
  disabled,
  placeholder,
  label,
}: {
  value: number | null
  onChange: (n: number | null) => void
  max: number
  className: string
  disabled?: boolean
  placeholder?: string
  label: string
}) {
  const [text, setText] = useState(value == null ? '' : String(value))
  // A change from elsewhere (the draft opened again) shows; this box's own typing is left as typed.
  useEffect(() => {
    const shown = text.trim() === '' ? null : Number(text)
    if (shown !== value) setText(value == null ? '' : String(value))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value])
  return (
    <StepInput
      decimals
      step={0.5}
      max={max}
      className={className}
      value={text}
      disabled={disabled}
      placeholder={placeholder}
      aria-label={label}
      onValueChange={(v) => {
        setText(v)
        const n = v.trim() === '' ? null : Number(v)
        onChange(n == null || !Number.isFinite(n) ? null : Math.min(max, Math.max(0, Math.round(n * 100) / 100)))
      }}
    />
  )
}

export function ArtworkPart({
  content,
  set,
  pictures,
  readOnly,
}: {
  content: TechPackContent
  set: SetContent
  pictures: SampleAttachment[]
  readOnly: boolean
}) {
  const row = (key: string, patch: Partial<TechPackContent['artwork'][number]>) =>
    set((c) => ({ ...c, artwork: c.artwork.map((a) => (a.key === key ? { ...a, ...patch } : a)) }))
  const add = () =>
    set((c) => ({
      ...c,
      // The first row brings Artwork into the PDF.
      include: c.artwork.length ? c.include : { ...c.include, artwork: true },
      artwork: [
        ...c.artwork,
        { key: newKey('a'), placement: '', technique: 'PRINT', widthCm: null, heightCm: null, colours: '', attachmentId: null, notes: '' },
      ],
    }))
  return (
    <div className="space-y-3">
      <p className="text-muted-foreground text-xs">
        Prints, embroideries and badges: where each goes, how it is made, its size and colours. A picture of it comes from the sample’s Files.
      </p>
      <div className="border-border overflow-x-auto rounded-lg border">
        <table className="w-full min-w-max text-sm">
          <thead className="bg-secondary/60">
            <tr className="border-border border-b">
              <th className={cn(TH, 'w-10 pl-3')}>#</th>
              <th className={cn(TH, 'w-44')}>Placement</th>
              <th className={cn(TH, 'w-36')}>Technique</th>
              <th className={cn(TH, 'w-24 text-right')}>Width (cm)</th>
              <th className={cn(TH, 'w-24 text-right')}>Height (cm)</th>
              <th className={cn(TH, 'w-40')}>Colours</th>
              <th className={cn(TH, 'w-44')}>Picture</th>
              <th className={cn(TH, 'w-48')}>Notes</th>
              <th className={cn(TH, 'w-12 pr-3')}>
                <span className="sr-only">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {content.artwork.map((a, i) => (
              <tr key={a.key} className="border-border/50 border-b">
                <td className="text-primary py-1.5 pl-3 pr-2 font-mono text-xs font-semibold">{i + 1}</td>
                <td className="px-1.5 py-1.5">
                  <input
                    className={cn(CELL, 'w-full')}
                    value={a.placement}
                    disabled={readOnly}
                    maxLength={120}
                    placeholder="e.g. Left chest"
                    onChange={(e) => row(a.key, { placement: e.target.value })}
                    aria-label={`Artwork ${i + 1} placement`}
                  />
                </td>
                <td className="px-1.5 py-1.5">
                  <SmartSelect
                    className={cn(CELL, 'w-full')}
                    value={a.technique}
                    disabled={readOnly}
                    onChange={(e) => row(a.key, { technique: e.target.value as typeof a.technique })}
                    aria-label={`Artwork ${i + 1} technique`}
                  >
                    {ARTWORK_TECHNIQUES.map((t) => (
                      <option key={t} value={t}>
                        {ARTWORK_TECHNIQUE_LABEL[t]}
                      </option>
                    ))}
                  </SmartSelect>
                </td>
                <td className="px-1.5 py-1.5">
                  <DecimalBox
                    max={500}
                    className={cn(CELL, 'w-full text-right tabular-nums')}
                    value={a.widthCm}
                    disabled={readOnly}
                    placeholder="—"
                    onChange={(n) => row(a.key, { widthCm: n && n > 0 ? n : null })}
                    label={`Artwork ${i + 1} width`}
                  />
                </td>
                <td className="px-1.5 py-1.5">
                  <DecimalBox
                    max={500}
                    className={cn(CELL, 'w-full text-right tabular-nums')}
                    value={a.heightCm}
                    disabled={readOnly}
                    placeholder="—"
                    onChange={(n) => row(a.key, { heightCm: n && n > 0 ? n : null })}
                    label={`Artwork ${i + 1} height`}
                  />
                </td>
                <td className="px-1.5 py-1.5">
                  <input
                    className={cn(CELL, 'w-full')}
                    value={a.colours}
                    disabled={readOnly}
                    maxLength={200}
                    placeholder="e.g. Navy thread"
                    onChange={(e) => row(a.key, { colours: e.target.value })}
                    aria-label={`Artwork ${i + 1} colours`}
                  />
                </td>
                <td className="px-1.5 py-1.5">
                  <SmartSelect
                    className={cn(CELL, 'w-full')}
                    value={a.attachmentId ?? ''}
                    disabled={readOnly}
                    onChange={(e) => row(a.key, { attachmentId: e.target.value || null })}
                    aria-label={`Artwork ${i + 1} picture`}
                  >
                    <option value="">None</option>
                    {a.attachmentId && !pictures.some((p) => p.id === a.attachmentId) && (
                      <option value={a.attachmentId}>Picture no longer in Files</option>
                    )}
                    {pictures.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.fileName}
                      </option>
                    ))}
                  </SmartSelect>
                </td>
                <td className="px-1.5 py-1.5">
                  <input
                    className={cn(CELL, 'w-full')}
                    value={a.notes}
                    disabled={readOnly}
                    maxLength={500}
                    onChange={(e) => row(a.key, { notes: e.target.value })}
                    aria-label={`Artwork ${i + 1} notes`}
                  />
                </td>
                <td className="py-1.5 pl-1 pr-3">
                  {!readOnly && (
                    <button
                      type="button"
                      className="btn-ghost h-8 px-2"
                      title="Take this row off"
                      onClick={() => set((c) => ({ ...c, artwork: c.artwork.filter((x) => x.key !== a.key) }))}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {!content.artwork.length && (
              <tr>
                <td colSpan={9} className="text-muted-foreground px-3 py-4 text-center">
                  No artwork yet. Add a row for each print or embroidery; Artwork goes into the PDF once it has one.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {!readOnly && (
        <button type="button" className="btn-secondary h-9 px-3 text-sm" disabled={content.artwork.length >= TECH_PACK_MAX_ARTWORK} onClick={add}>
          <Plus size={14} /> Add artwork
        </button>
      )}
    </div>
  )
}

export function LabelsPart({
  content,
  set,
  readOnly,
  care,
  style,
  sizes,
}: {
  content: TechPackContent
  set: SetContent
  readOnly: boolean
  /** The style's wash care, in words and as symbols. */
  care: { words: string[]; symbols: string[] }
  style: { composition?: string | null; mrp?: number | string | null } | null
  /** The sizes the style is made in now, for the carton ratio. */
  sizes: Array<{ id: string; code: string }>
}) {
  const labels = (patch: Partial<TechPackLabels>) => set((c) => ({ ...c, labels: { ...c.labels, ...patch } }))
  const l = content.labels
  const mrp = style?.mrp != null && style.mrp !== '' && Number(style.mrp) ? `₹ ${Number(style.mrp)}` : '—'
  return (
    <div className="space-y-4">
      <div className="border-border rounded-lg border p-3">
        <span className="form-label">Care label</span>
        <div className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[2fr_1fr_1fr]">
          <div>
            <span className="text-muted-foreground block text-xs">Wash care</span>
            {care.symbols.length > 0 && (
              <span className="text-foreground my-1 flex flex-wrap gap-1.5">
                {care.symbols.map((s) => (
                  <WashSymbol key={s} symbol={s} size="22" />
                ))}
              </span>
            )}
            <span>{care.words.length ? care.words.join(', ') : '—'}</span>
          </div>
          <div>
            <span className="text-muted-foreground block text-xs">Composition</span>
            {style?.composition?.trim() || '—'}
          </div>
          <div>
            <span className="text-muted-foreground block text-xs">MRP</span>
            {mrp}
          </div>
        </div>
        <p className="text-muted-foreground mt-2 text-xs">From the style. Change them with Edit style on the sample.</p>
        <div className="mt-3 w-full sm:w-64">
          <Field label="Country of origin">
            <input
              className="form-input w-full"
              value={l.countryOfOrigin}
              disabled={readOnly}
              maxLength={60}
              onChange={(e) => labels({ countryOfOrigin: e.target.value })}
            />
          </Field>
        </div>
      </div>
      <div className="border-border overflow-x-auto rounded-lg border">
        <table className="w-full min-w-max text-sm">
          <thead className="bg-secondary/60">
            <tr className="border-border border-b">
              <th className={cn(TH, 'w-36 pl-3')}>Label</th>
              <th className={cn(TH, 'w-72')}>Placement</th>
              <th className={cn(TH, 'w-72 pr-3')}>Notes</th>
            </tr>
          </thead>
          <tbody>
            {TECH_PACK_LABELS.map(([key, label]) => (
              <tr key={key} className="border-border/50 border-b">
                <td className="py-1.5 pl-3 pr-1.5 font-medium">{label}</td>
                <td className="px-1.5 py-1.5">
                  <input
                    className={cn(CELL, 'w-full')}
                    value={l[key].placement}
                    disabled={readOnly}
                    maxLength={200}
                    placeholder={key === 'mainLabel' ? 'e.g. Centre back neck' : undefined}
                    onChange={(e) => labels({ [key]: { ...l[key], placement: e.target.value } } as Partial<TechPackLabels>)}
                    aria-label={`${label} placement`}
                  />
                </td>
                <td className="py-1.5 pl-1.5 pr-3">
                  <input
                    className={cn(CELL, 'w-full')}
                    value={l[key].notes}
                    disabled={readOnly}
                    maxLength={500}
                    onChange={(e) => labels({ [key]: { ...l[key], notes: e.target.value } } as Partial<TechPackLabels>)}
                    aria-label={`${label} notes`}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="grid gap-3 sm:grid-cols-4">
        <Field label="Folding">
          <input className="form-input w-full" value={l.folding} disabled={readOnly} maxLength={200} placeholder="e.g. Folded with board" onChange={(e) => labels({ folding: e.target.value })} />
        </Field>
        <Field label="Polybag">
          <input className="form-input w-full" value={l.polybag} disabled={readOnly} maxLength={200} placeholder="e.g. Self-seal, warning printed" onChange={(e) => labels({ polybag: e.target.value })} />
        </Field>
        <Field label="Pieces per polybag">
          <StepInput
            className="form-input w-full"
            min={1}
            max={500}
            value={l.piecesPerPolybag == null ? '' : String(l.piecesPerPolybag)}
            disabled={readOnly}
            placeholder="1"
            onValueChange={(v) => labels({ piecesPerPolybag: whole(v, 1, 500) })}
          />
        </Field>
        <Field label="Carton marking">
          <input className="form-input w-full" value={l.cartonMarking} disabled={readOnly} maxLength={500} placeholder="e.g. Buyer, style, colour, ratio" onChange={(e) => labels({ cartonMarking: e.target.value })} />
        </Field>
      </div>
      <div>
        <span className="form-label">Size ratio in a carton</span>
        {sizes.length ? (
          <div className="flex flex-wrap gap-2">
            {sizes.map((z) => (
              <label key={z.id} className="w-20">
                <span className="text-muted-foreground block text-center text-xs font-medium">{z.code}</span>
                <StepInput
                  className="form-input w-full text-center tabular-nums"
                  min={0}
                  max={999}
                  value={l.ratio[z.id] == null ? '' : String(l.ratio[z.id])}
                  disabled={readOnly}
                  placeholder="—"
                  onValueChange={(v) => {
                    const n = whole(v, 0, 999)
                    const ratio = { ...l.ratio }
                    if (n == null) delete ratio[z.id]
                    else ratio[z.id] = n
                    labels({ ratio })
                  }}
                  aria-label={`Pieces of size ${z.code} in a carton`}
                />
              </label>
            ))}
          </div>
        ) : (
          <p className="text-muted-foreground text-sm">The sizes come from Specification → Style & colours.</p>
        )}
      </div>
    </div>
  )
}

export function RevisionsPart({
  content,
  comments,
  nextVersion,
}: {
  content: TechPackContent
  comments: Array<{ revision: number; colour: string; result: string; comments: string }>
  nextVersion: number
}) {
  return (
    <div className="space-y-4">
      <p className="text-muted-foreground text-xs">Each version adds its line when its PDF is made. Say what changed in this one at the top of the tech pack.</p>
      <div className="border-border overflow-x-auto rounded-lg border">
        <table className="w-full min-w-max text-sm">
          <thead className="bg-secondary/60">
            <tr className="border-border border-b">
              {['Version', 'Date', 'Round', 'What changed', 'By'].map((h) => (
                <th key={h} className={cn(TH, 'px-3')}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {content.log.map((line) => (
              <tr key={line.version} className="border-border/50 border-b">
                <td className="px-3 py-1.5 font-semibold">v{line.version}</td>
                <td className="px-3 py-1.5">{line.date}</td>
                <td className="px-3 py-1.5">{line.revision}</td>
                <td className="px-3 py-1.5">{line.changed || '—'}</td>
                <td className="px-3 py-1.5">{line.by || '—'}</td>
              </tr>
            ))}
            <tr className="bg-primary/5">
              <td className="text-primary px-3 py-1.5 font-semibold">v{nextVersion}</td>
              <td className="text-muted-foreground px-3 py-1.5" colSpan={2}>
                This version, when its PDF is made
              </td>
              <td className="px-3 py-1.5">
                {content.revision.changed.trim() || (nextVersion === 1 ? 'First version' : <span className="warn-text">Not said yet</span>)}
              </td>
              <td className="px-3 py-1.5" />
            </tr>
          </tbody>
        </table>
      </div>
      <div className="space-y-1.5">
        <span className="form-label">Buyer’s comments</span>
        {comments.length ? (
          <ul className="space-y-1 text-sm">
            {comments.map((c, i) => (
              <li key={i}>
                <span className="text-muted-foreground">
                  Round {c.revision} · {c.colour} · {SAMPLE_COLOUR_RESULT_LABEL[c.result as SampleColourResult] ?? c.result}:
                </span>{' '}
                {c.comments}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground text-sm">No comments from the buyer yet.</p>
        )}
      </div>
    </div>
  )
}

const AQL_LEVELS = ['1.0', '1.5', '2.5', '4.0', '6.5']

export function QualityPart({ content, set, readOnly }: { content: TechPackContent; set: SetContent; readOnly: boolean }) {
  const quality = (patch: Partial<TechPackContent['quality']>) => set((c) => ({ ...c, quality: { ...c.quality, ...patch } }))
  const q = content.quality
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Shrinkage allowed (%)" hint="After washing, length and width">
          <DecimalBox
            max={100}
            className="form-input w-full"
            value={q.shrinkagePct}
            disabled={readOnly}
            placeholder="e.g. 3"
            onChange={(n) => quality({ shrinkagePct: n })}
            label="Shrinkage allowed (%)"
          />
        </Field>
        <Field label="Colour fastness (grade)" hint="1 to 5, 5 the best">
          <input className="form-input w-full" value={q.colourFastness} disabled={readOnly} maxLength={60} placeholder="e.g. 4" onChange={(e) => quality({ colourFastness: e.target.value })} />
        </Field>
        <Field label="AQL level" hint="Acceptable quality limit for inspection">
          <SmartSelect
            className="form-input w-full"
            value={q.aql}
            disabled={readOnly}
            onChange={(e) => quality({ aql: e.target.value })}
            onCreate={readOnly ? undefined : (typed) => quality({ aql: typed.trim() })}
            createNoun="level"
            aria-label="AQL level"
          >
            <option value="">None</option>
            {q.aql && !AQL_LEVELS.includes(q.aql) && <option value={q.aql}>{q.aql}</option>}
            {AQL_LEVELS.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </SmartSelect>
        </Field>
      </div>
      <Field label="Other tests">
        <textarea
          className="form-input w-full"
          rows={2}
          maxLength={500}
          disabled={readOnly}
          placeholder="e.g. Seam strength, pilling, button pull"
          value={q.otherTests}
          onChange={(e) => quality({ otherTests: e.target.value })}
        />
      </Field>
      <Field label="Notes">
        <textarea className="form-input w-full" rows={2} maxLength={500} disabled={readOnly} value={q.notes} onChange={(e) => quality({ notes: e.target.value })} />
      </Field>
    </div>
  )
}
