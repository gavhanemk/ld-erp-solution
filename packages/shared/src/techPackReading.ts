/**
 * Reading a buyer's tech pack with an AI model (owner, 22 Dec 2026): what the
 * model is asked to return, the prompt it is given, and the check that turns
 * its answer into something safe to show. The answer is untrusted text. Every
 * value must carry the page it came from, every choice must be one of ours,
 * and every text is cut to the field it would be written to; anything else is
 * dropped, never guessed.
 * docs/superpowers/specs/2026-12-22-tech-pack-reader-design.md
 */
import { ARTWORK_TECHNIQUES, CONSTRUCTION_AREAS, TECH_PACK_LABELS, TECH_PACK_MAX_ARTWORK } from './techPack'
import type { ArtworkTechnique, TechPackLabelKey } from './techPack'
import { SAMPLE_CONSTRUCTION_MAX_ROWS } from './sampling'

/** A value the buyer's pages give, and the page (counting from 1) it was read from. */
export interface ReadValue {
  value: string
  page: number
}
export interface ReadConstruction {
  area: (typeof CONSTRUCTION_AREAS)[number]
  seam: string
  finish: string
  notes: string
  spi: number | null
  page: number
}
export interface ReadArtwork {
  placement: string
  technique: ArtworkTechnique
  colours: string
  widthCm: number | null
  heightCm: number | null
  notes: string
  page: number
}
export interface ReadLabelNote {
  placement: string
  notes: string
  page: number
}
/** A warning for the merchandiser: a contradiction, a missing sheet, a blank field. It may name no page. */
export interface ReadFlag {
  text: string
  pages: number[]
}
export interface TechPackReading {
  styleRef: ReadValue | null
  season: ReadValue | null
  garmentCategory: ReadValue | null
  description: ReadValue | null
  construction: ReadConstruction[]
  washAndFinish: ReadValue | null
  artwork: ReadArtwork[]
  labels: Partial<Record<TechPackLabelKey, ReadLabelNote>> & { folding?: ReadValue; polybag?: ReadValue; cartonMarking?: ReadValue }
  qualityNotes: ReadValue | null
  specialInstructions: ReadValue | null
  /** What needs a Masters record: listed for the merchandiser, never written. */
  masters: {
    colours: ReadValue[]
    sizes: ReadValue[]
    measurements: ReadValue[]
    materials: ReadValue[]
    buyerName: ReadValue | null
    brandName: ReadValue | null
  }
  flags: ReadFlag[]
}

/** The model's answer is not an object, or has no JSON in it. The screen says "could not be used". */
export class ReadingUnusable extends Error {
  constructor(message = "The model's answer could not be used.") {
    super(message)
    this.name = 'ReadingUnusable'
  }
}

/**
 * How long each read text may be, copied from the field it is written to
 * (shared cannot import the API). A value that feeds two fields is cut to the
 * larger limit here; the fill cuts again for the field it writes.
 */
export const READ_LIMITS = {
  // createSampleSchema (apps/api/src/schemas/sampling.schemas.ts)
  styleRef: 100, // buyerStyleRef: optionalText(100)
  season: 50, // season: optionalText(50)
  garmentCategory: 100, // garmentCategory: optionalText(100)
  // brief: text(4000) is the larger; techPackContentSchema cover.description is tpText(1000)
  description: 4000,
  // specFields.constructionRows, one constructionRow
  constructionSeam: 200, // seam: draftText(200)
  constructionFinish: 200, // finish: draftText(200)
  constructionNotes: 500, // notes: draftText(500)
  constructionSpiMax: 30, // spi: int().min(0).max(30); a read of 0 means "not printed"
  // specFields.construction (the round's construction notes): draftText(4000)
  washAndFinish: 4000,
  // techPackContentSchema artwork[]
  artworkPlacement: 120, // placement: tpText(120)
  artworkColours: 200, // colours: tpText(200)
  artworkNotes: 500, // notes: tpText() = 500
  artworkSizeCmMax: 500, // widthCm and heightCm: tpCm, above 0 and at most 500
  // techPackContentSchema labels
  labelPlacement: 200, // mainLabel, sizeLabel, hangtag, priceTicket .placement: tpText(200)
  labelNotes: 500, // the same labels' .notes: tpText() = 500
  folding: 200, // folding: tpText(200)
  polybag: 200, // polybag: tpText(200)
  cartonMarking: 500, // cartonMarking: tpText() = 500
  // techPackContentSchema quality.notes: tpText() = 500, for both
  qualityNotes: 500,
  specialInstructions: 500,
  // Nothing is written from these, so no field sets the size: kept short for the screen and the stored read.
  masterValue: 300, // a colour, size, measurement, material, buyer or brand as printed
  masterItems: 100, // one Masters list (a round takes at most 100 material lines)
  flagText: 500,
  flagItems: 50,
  flagPages: 20,
} as const

// ── What the model is asked to return ───────────────────────────────────────

type JsonSchema = Record<string, unknown>
/** Structured output in strict mode wants every property listed as required, so "not in the PDF" is null. */
const nullable = (schema: JsonSchema): JsonSchema => ({ anyOf: [schema, { type: 'null' }] })
const closed = (properties: Record<string, JsonSchema>): JsonSchema => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
})
const array = (items: JsonSchema): JsonSchema => ({ type: 'array', items })
const STRING: JsonSchema = { type: 'string' }
const PAGE: JsonSchema = { type: 'integer', description: 'The page of the file the value was read from, counting from 1.' }
const VALUE = closed({ value: STRING, page: PAGE })
const LABEL = closed({ placement: STRING, notes: STRING, page: PAGE })

/** The JSON Schema the model must fill: sent as `response_format`, strict. The check below does not rely on the model obeying it. */
export const TECH_PACK_READING_JSON_SCHEMA: JsonSchema = closed({
  styleRef: nullable(VALUE),
  season: nullable(VALUE),
  garmentCategory: nullable(VALUE),
  description: nullable(VALUE),
  construction: array(
    closed({
      area: { type: 'string', enum: [...CONSTRUCTION_AREAS] },
      seam: STRING,
      finish: STRING,
      notes: STRING,
      spi: { type: ['integer', 'null'], description: 'Stitches per inch, only if printed.' },
      page: PAGE,
    })
  ),
  washAndFinish: nullable(VALUE),
  artwork: array(
    closed({
      placement: STRING,
      technique: { type: 'string', enum: [...ARTWORK_TECHNIQUES] },
      colours: STRING,
      widthCm: { type: ['number', 'null'], description: 'Centimetres, only if the size is printed.' },
      heightCm: { type: ['number', 'null'], description: 'Centimetres, only if the size is printed.' },
      notes: STRING,
      page: PAGE,
    })
  ),
  labels: closed({
    ...Object.fromEntries(TECH_PACK_LABELS.map(([key]) => [key, nullable(LABEL)])),
    folding: nullable(VALUE),
    polybag: nullable(VALUE),
    cartonMarking: nullable(VALUE),
  }),
  qualityNotes: nullable(VALUE),
  specialInstructions: nullable(VALUE),
  masters: closed({
    colours: array(VALUE),
    sizes: array(VALUE),
    measurements: array(VALUE),
    materials: array(VALUE),
    buyerName: nullable(VALUE),
    brandName: nullable(VALUE),
  }),
  flags: array(closed({ text: STRING, pages: array({ type: 'integer' }) })),
})

/** The instructions sent with the file. */
export const TECH_PACK_READING_PROMPT = [
  "You are reading a garment buyer's tech pack. The file is attached. Answer with one JSON object that follows the schema you were given, and nothing else.",
  '',
  'Rules:',
  '1. Read only what the pages show. If a field is not printed, leave it out: null, or an empty list. Never guess, and never fill a gap with what is usual for such a garment.',
  "2. Quote the buyer's own words. Do not reword, translate, tidy up or shorten them.",
  '3. Give the page number for every value. Count the pages of the file from 1, in the order they come. A value with no page is thrown away.',
  '4. If the pages contradict each other, or a sheet a tech pack should have is missing (for example no measurement sheet), or a field is left blank, report it under flags, with the pages it concerns. Do not choose a side, and do not fill the gap.',
  '5. When the text of a row is not printed, give an empty string. Never write "N/A", "Not specified", "-" or anything like them.',
  '',
  'What to read:',
  "- styleRef: the buyer's style or design number on the cover. season: only if it is printed. garmentCategory: the garment type, as the buyer words it. description: the buyer's description of the garment.",
  `- construction: one row for each construction detail (seam, stitch, finish), with area one of ${CONSTRUCTION_AREAS.join(', ')} (use Other when none fits). Put the seam or stitch type in seam, the finish in finish, and anything else in notes. Give spi (stitches per inch) only if it is printed. If the buyer gives two details for one area, give two rows. Notes written beside a flat sketch belong here too.`,
  '- washAndFinish: the wash or garment finish, such as a softener or silicon wash.',
  `- artwork: one row for each print, embroidery or other decoration, with technique one of ${ARTWORK_TECHNIQUES.join(', ')}. Put the colours in colours and any effect (for example glow) in notes. Give widthCm and heightCm only if the size is printed, in centimetres.`,
  '- labels: main label, size label, hangtag, price ticket, folding, polybag and carton marking. Skip any trim row that only says "-".',
  "- qualityNotes and specialInstructions: the buyer's quality notes and special instructions, as written.",
  '- masters: colours, sizes, measurements, materials, buyerName and brandName, each as printed, one value for each. List them only. Do not match them to anything, and do not choose between colourways.',
  '',
  'Return only the JSON object, with no text before or after it.',
].join('\n')

// ── The check of the answer ─────────────────────────────────────────────────

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const obj = (v: unknown): Record<string, unknown> => (isObject(v) ? v : {})
const rowsOf = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObject) : [])
/** A page is a whole number from 1; a string, 0 or 1.5 is not a page. */
const pageOf = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : null)

/** Cut to `max` characters, never ending in half a character or a space. */
export function cutText(s: string, max: number): string {
  if (s.length <= max) return s
  let out = s.slice(0, max)
  if (/[\ud800-\udbff]$/.test(out)) out = out.slice(0, -1)
  return out.trimEnd()
}

/**
 * What a model writes for a gap instead of leaving it empty. Compared as words: case, dots, slashes and spaces do not
 * matter. Digits do: "NA-1234" and "TBD 2026" are values, and only the bare word is a gap.
 */
const PLACEHOLDERS = new Set(['n a', 'na', 'not specified', 'not mentioned', 'none', 'nil', 'tbd', 'tba', 'unknown', 'not given', 'not applicable'])
const isPlaceholder = (s: string): boolean => PLACEHOLDERS.has(s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim())

/** A lone half of a surrogate pair cannot be stored as JSON text; it becomes U+FFFD. A whole pair is left alone. */
const wellFormed = (s: string): string => (s as unknown as { toWellFormed(): string }).toWellFormed()

/**
 * A text as the field would keep it: trimmed, cut to `max`, never ending in
 * half a character. Markup is kept as written (the screen shows it as text).
 * A NUL is removed because the stored read could not hold it, and a lone
 * surrogate anywhere is replaced. A text that is only dashes, or only a
 * placeholder such as "N/A" or "Not specified", says nothing and is empty;
 * text that merely contains such a word is kept.
 */
function clip(v: unknown, max: number): string {
  if (typeof v !== 'string') return ''
  const s = cutText(wellFormed(v.replace(/\u0000/g, '')).trim(), max)
  return /^[\s\-\u2013\u2014]*$/.test(s) || isPlaceholder(s) ? '' : s
}

/** Stitches per inch: a whole number from 1 to the form's maximum, else not read. */
const spiOf = (v: unknown): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= READ_LIMITS.constructionSpiMax ? v : null
/** A size in cm the form would take: above 0 and at most its maximum, else not read. */
const cmOf = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= READ_LIMITS.artworkSizeCmMax ? v : null

function readValue(raw: unknown, max: number): ReadValue | null {
  const o = obj(raw)
  const page = pageOf(o.page)
  const value = clip(o.value, max)
  return page && value ? { value, page } : null
}

function valueList(raw: unknown): ReadValue[] {
  const out: ReadValue[] = []
  for (const row of rowsOf(raw)) {
    const v = readValue(row, READ_LIMITS.masterValue)
    if (v) out.push(v)
    if (out.length >= READ_LIMITS.masterItems) break
  }
  return out
}

function readConstruction(raw: unknown): ReadConstruction[] {
  const out: ReadConstruction[] = []
  for (const r of rowsOf(raw)) {
    const area = CONSTRUCTION_AREAS.find((a) => a === r.area)
    const page = pageOf(r.page)
    if (!area || !page) continue
    const seam = clip(r.seam, READ_LIMITS.constructionSeam)
    const finish = clip(r.finish, READ_LIMITS.constructionFinish)
    const notes = clip(r.notes, READ_LIMITS.constructionNotes)
    const spi = spiOf(r.spi)
    // A row that says nothing about the area is not a detail.
    if (seam || finish || notes || spi !== null) out.push({ area, seam, finish, notes, spi, page })
    if (out.length >= SAMPLE_CONSTRUCTION_MAX_ROWS) break
  }
  return out
}

function readArtwork(raw: unknown): ReadArtwork[] {
  const out: ReadArtwork[] = []
  for (const r of rowsOf(raw)) {
    const technique = ARTWORK_TECHNIQUES.find((t) => t === r.technique)
    const page = pageOf(r.page)
    if (!technique || !page) continue
    const placement = clip(r.placement, READ_LIMITS.artworkPlacement)
    const colours = clip(r.colours, READ_LIMITS.artworkColours)
    const notes = clip(r.notes, READ_LIMITS.artworkNotes)
    const widthCm = cmOf(r.widthCm)
    const heightCm = cmOf(r.heightCm)
    if (placement || colours || notes || widthCm !== null || heightCm !== null)
      out.push({ placement, technique, colours, widthCm, heightCm, notes, page })
    if (out.length >= TECH_PACK_MAX_ARTWORK) break
  }
  return out
}

function readLabels(raw: unknown): TechPackReading['labels'] {
  const l = obj(raw)
  const out: TechPackReading['labels'] = {}
  for (const [key] of TECH_PACK_LABELS) {
    const o = obj(l[key])
    const page = pageOf(o.page)
    const placement = clip(o.placement, READ_LIMITS.labelPlacement)
    const notes = clip(o.notes, READ_LIMITS.labelNotes)
    if (page && (placement || notes)) out[key] = { placement, notes, page }
  }
  const folding = readValue(l.folding, READ_LIMITS.folding)
  if (folding) out.folding = folding
  const polybag = readValue(l.polybag, READ_LIMITS.polybag)
  if (polybag) out.polybag = polybag
  const cartonMarking = readValue(l.cartonMarking, READ_LIMITS.cartonMarking)
  if (cartonMarking) out.cartonMarking = cartonMarking
  return out
}

function readFlags(raw: unknown): ReadFlag[] {
  const out: ReadFlag[] = []
  for (const f of rowsOf(raw)) {
    const text = clip(f.text, READ_LIMITS.flagText)
    if (!text) continue
    const pages: number[] = []
    for (const p of Array.isArray(f.pages) ? f.pages : []) {
      const page = pageOf(p)
      if (page && !pages.includes(page) && pages.length < READ_LIMITS.flagPages) pages.push(page)
    }
    out.push({ text, pages })
    if (out.length >= READ_LIMITS.flagItems) break
  }
  return out
}

/** The top-level keys of the schema the model is given. */
const READING_KEYS = Object.keys(TECH_PACK_READING_JSON_SCHEMA.properties as Record<string, unknown>)

/**
 * The model's answer made safe. Throws ReadingUnusable when it is not an
 * object at all, or an object with none of the schema's keys (a model that
 * ignored the schema, such as `{"tech_pack": {...}}`; it is not unwrapped, a
 * guess at where the answer went could read the wrong thing). Otherwise
 * returns a reading in which every value has a page, every choice is one of
 * ours, every text fits its field, and anything missing is null or an empty list.
 */
export function checkReading(raw: unknown): TechPackReading {
  if (!isObject(raw)) throw new ReadingUnusable('The answer is not a JSON object.')
  if (!READING_KEYS.some((key) => Object.prototype.hasOwnProperty.call(raw, key)))
    throw new ReadingUnusable('The answer has none of the keys the schema asks for.')
  return shapeReading(raw)
}

/** A reading with nothing in it: the stand-in for a kept read whose stored answer is unreadable. */
export function emptyReading(): TechPackReading {
  return shapeReading({})
}

function shapeReading(raw: Record<string, unknown>): TechPackReading {
  const m = obj(raw.masters)
  return {
    styleRef: readValue(raw.styleRef, READ_LIMITS.styleRef),
    season: readValue(raw.season, READ_LIMITS.season),
    garmentCategory: readValue(raw.garmentCategory, READ_LIMITS.garmentCategory),
    description: readValue(raw.description, READ_LIMITS.description),
    construction: readConstruction(raw.construction),
    washAndFinish: readValue(raw.washAndFinish, READ_LIMITS.washAndFinish),
    artwork: readArtwork(raw.artwork),
    labels: readLabels(raw.labels),
    qualityNotes: readValue(raw.qualityNotes, READ_LIMITS.qualityNotes),
    specialInstructions: readValue(raw.specialInstructions, READ_LIMITS.specialInstructions),
    masters: {
      colours: valueList(m.colours),
      sizes: valueList(m.sizes),
      measurements: valueList(m.measurements),
      materials: valueList(m.materials),
      buyerName: readValue(m.buyerName, READ_LIMITS.masterValue),
      brandName: readValue(m.brandName, READ_LIMITS.masterValue),
    },
    flags: readFlags(raw.flags),
  }
}

/**
 * The JSON object in the model's text. A provider that ignores strict mode may
 * wrap it in ```json fences or add a sentence before or after it; both are
 * stripped. Throws ReadingUnusable when there is no JSON object to find.
 */
export function parseModelText(text: string): unknown {
  if (typeof text !== 'string') throw new ReadingUnusable('The model gave no text.')
  const tries = [text]
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced) tries.push(fenced[1])
  const open = text.indexOf('{')
  const close = text.lastIndexOf('}')
  if (open >= 0 && close > open) tries.push(text.slice(open, close + 1))
  for (const t of tries) {
    try {
      const parsed: unknown = JSON.parse(t.trim())
      if (isObject(parsed)) return parsed
    } catch {
      // Try the next way of finding it.
    }
  }
  throw new ReadingUnusable('The answer holds no JSON object.')
}
