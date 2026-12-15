'use client'
import { ImageOff, Plus, Trash2 } from 'lucide-react'
import {
  COLOURWAY_COMPONENTS,
  CONSTRUCTION_AREAS,
  SKETCH_VIEWS,
  SKETCH_VIEW_LABEL,
  TECH_PACK_MAX_CALLOUTS,
  TECH_PACK_MAX_SKETCHES,
  type SampleAttachment,
  type TechPackContent,
  type TechPackMaterialNote,
} from '@ld-erp/shared'
import { cn } from '@/lib/utils'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { FileThumb } from '@/components/ui/FilePreview'
import { CELL, TH } from '../spec/parts'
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
const FromSpec = ({ part }: { part: string }) => (
  <p className="text-muted-foreground text-xs">From the sample’s specification. Change it in Specification → {part}.</p>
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
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Made by">
          <input className="form-input w-full" value={content.cover.madeBy} disabled={readOnly} maxLength={120} onChange={(e) => cover({ madeBy: e.target.value })} />
        </Field>
        <Field label="Buyer’s style ref">
          <input className="form-input w-full" value={content.cover.buyerStyleRef} disabled={readOnly} maxLength={120} onChange={(e) => cover({ buyerStyleRef: e.target.value })} />
        </Field>
        {sketchPick(content.cover.frontSketch, (v) => cover({ frontSketch: v }), 'Front sketch on the cover')}
        {sketchPick(content.cover.backSketch, (v) => cover({ backSketch: v }), 'Back sketch on the cover')}
      </div>
      <Field label="Description">
        <textarea
          className="form-input w-full"
          rows={3}
          maxLength={1000}
          disabled={readOnly}
          placeholder="e.g. Men’s camp-collar shirt, regular fit, short sleeve"
          value={content.cover.description}
          onChange={(e) => cover({ description: e.target.value })}
        />
      </Field>
    </div>
  )
}

export function SketchesPart({
  content,
  set,
  pictures,
  readOnly,
}: {
  content: TechPackContent
  set: SetContent
  /** The pictures in the sample's Files. */
  pictures: SampleAttachment[]
  readOnly: boolean
}) {
  const sketch = (key: string, patch: Partial<TechPackContent['sketches'][number]>) =>
    set((c) => ({ ...c, sketches: c.sketches.map((s) => (s.key === key ? { ...s, ...patch } : s)) }))
  const add = () =>
    set((c) => ({
      ...c,
      sketches: [
        ...c.sketches,
        { key: newKey('k'), attachmentId: pictures[0]?.id ?? '', view: c.sketches.length ? 'DETAIL' : 'FRONT', title: '', callouts: [''] },
      ],
    }))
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
        Front, back and detail drawings or photos from the sample’s Files, each with numbered notes beside it. Add a picture in Files to use it here.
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
        <button
          type="button"
          className="btn-secondary h-9 px-3 text-sm"
          disabled={!pictures.length || content.sketches.length >= TECH_PACK_MAX_SKETCHES}
          title={!pictures.length ? 'Add a picture to the sample’s Files first' : undefined}
          onClick={add}
        >
          <Plus size={14} /> Add sketch
        </button>
      )}
      {!pictures.length && <p className="warn-text text-xs">The sample has no pictures in Files yet.</p>}
    </div>
  )
}

export function ConstructionPart({
  instructions,
  content,
  set,
  readOnly,
}: {
  instructions: string
  content: TechPackContent
  set: SetContent
  readOnly: boolean
}) {
  const row = (key: string, patch: Partial<TechPackContent['construction'][number]>) =>
    set((c) => ({ ...c, construction: c.construction.map((r) => (r.key === key ? { ...r, ...patch } : r)) }))
  return (
    <div className="space-y-3">
      <div className="border-border rounded-lg border p-3 text-sm">
        <span className="form-label">Construction instructions</span>
        <p className="whitespace-pre-line">{instructions.trim() || '—'}</p>
        <FromSpec part="Style & colours" />
      </div>
      <div className="border-border overflow-x-auto rounded-lg border">
        <table className="w-full min-w-max text-sm">
          <thead className="bg-secondary/60">
            <tr className="border-border border-b">
              <th className={cn(TH, 'w-40 pl-3')}>Area</th>
              <th className={cn(TH, 'w-48')}>Seam / stitch</th>
              <th className={cn(TH, 'w-28 text-right')}>Stitches per inch</th>
              <th className={cn(TH, 'w-56')}>Finish</th>
              <th className={cn(TH, 'w-56')}>Notes</th>
              <th className={cn(TH, 'w-12 pr-3')}>
                <span className="sr-only">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {content.construction.map((r, i) => (
              <tr key={r.key} className="border-border/50 border-b">
                <td className="py-1.5 pl-3 pr-1.5">
                  <SmartSelect
                    className={cn(CELL, 'w-full')}
                    value={r.area}
                    disabled={readOnly}
                    onChange={(e) => row(r.key, { area: e.target.value })}
                    onCreate={readOnly ? undefined : (typed) => row(r.key, { area: typed.trim() })}
                    createNoun="area"
                    aria-label={`Row ${i + 1} area`}
                  >
                    {r.area && !(CONSTRUCTION_AREAS as readonly string[]).includes(r.area) && <option value={r.area}>{r.area}</option>}
                    {CONSTRUCTION_AREAS.map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  </SmartSelect>
                </td>
                <td className="px-1.5 py-1.5">
                  <input className={cn(CELL, 'w-full')} value={r.seam} disabled={readOnly} maxLength={120} placeholder="e.g. 301 lockstitch" onChange={(e) => row(r.key, { seam: e.target.value })} aria-label={`Row ${i + 1} seam`} />
                </td>
                <td className="px-1.5 py-1.5">
                  <StepInput
                    className={cn(CELL, 'w-full text-right tabular-nums')}
                    min={1}
                    max={30}
                    value={r.spi == null ? '' : String(r.spi)}
                    disabled={readOnly}
                    placeholder="—"
                    onValueChange={(v) => row(r.key, { spi: v.trim() ? Math.min(30, Math.max(1, Math.round(Number(v)) || 1)) : null })}
                    aria-label={`Row ${i + 1} stitches per inch`}
                  />
                </td>
                <td className="px-1.5 py-1.5">
                  <input className={cn(CELL, 'w-full')} value={r.finish} disabled={readOnly} maxLength={500} placeholder="e.g. Top-stitch 1/16 in" onChange={(e) => row(r.key, { finish: e.target.value })} aria-label={`Row ${i + 1} finish`} />
                </td>
                <td className="px-1.5 py-1.5">
                  <input className={cn(CELL, 'w-full')} value={r.notes} disabled={readOnly} maxLength={500} onChange={(e) => row(r.key, { notes: e.target.value })} aria-label={`Row ${i + 1} notes`} />
                </td>
                <td className="py-1.5 pl-1 pr-3">
                  {!readOnly && (
                    <button type="button" className="btn-ghost h-8 px-2" title="Take this row off" onClick={() => set((c) => ({ ...c, construction: c.construction.filter((x) => x.key !== r.key) }))}>
                      <Trash2 size={14} />
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {!content.construction.length && (
              <tr>
                <td colSpan={6} className="text-muted-foreground px-3 py-4 text-center">
                  No construction rows yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {!readOnly && (
        <button
          type="button"
          className="btn-secondary h-9 px-3 text-sm"
          disabled={content.construction.length >= 60}
          onClick={() => set((c) => ({ ...c, construction: [...c.construction, { key: newKey('c'), area: '', seam: '', spi: null, finish: '', notes: '' }] }))}
        >
          <Plus size={14} /> Add a row
        </button>
      )}
    </div>
  )
}

export function MaterialsPart({
  rows,
  table,
  content,
  set,
  readOnly,
}: {
  rows: TechPackMaterialRow[]
  /** The rows as the PDF prints them, for the columns read from the specification. */
  table: TechPackTable
  content: TechPackContent
  set: SetContent
  readOnly: boolean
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
  if (!rows.length) return <p className="text-muted-foreground text-sm">{table.empty}</p>
  const shown = table.head.slice(0, -2)
  return (
    <div className="space-y-2">
      <FromSpec part="Materials" />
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
}: {
  grid: ColourwayGridRow[]
  colours: TechPackColour[]
  /** The colour × size pieces, as the PDF prints them. */
  pieces: TechPackTable
  content: TechPackContent
  set: SetContent
  readOnly: boolean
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
  if (!colours.length) return <p className="text-muted-foreground text-sm">None yet. The colours come from Specification → Style & colours.</p>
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
        <FromSpec part="Style & colours" />
      </div>
    </div>
  )
}

export function MeasurementsPart({ table }: { table: TechPackTable }) {
  return (
    <div className="space-y-2">
      <FromSpec part="Measurements" />
      <ReadTable table={table} />
    </div>
  )
}
