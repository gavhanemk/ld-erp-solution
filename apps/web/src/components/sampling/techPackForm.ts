import {
  TECH_PACK_SECTIONS,
  colourKey,
  emptyTechPackContent,
  normaliseDecision,
  normaliseSpec,
  piecesFor,
  printSymbols,
  washCareLines,
  type SampleBomLine,
  type TechPackContent,
  type TechPackLogLine,
} from '@ld-erp/shared'
import type { SampleRequest, SampleRound } from './types'

/**
 * What the tech pack form knows without being told (owner, 15 Dec 2026),
 * worked out here without a screen so the checks hold it to its word. No
 * imports through '@/': the checks run this file in Node.
 *
 * A tech pack covers every colour of the style: each colour as the newest
 * round that makes it has it; one the buyer dropped or rejected there is left
 * out.
 */

export interface TechPackColour {
  colour: string
  key: string
  roundId: string
  revision: number
  sizes: Array<{ sizeId: string; qty: number }>
}
export interface TechPackMaterialRow {
  revision: number
  line: SampleBomLine
  /** The garment colour the line is for; null for every colour. */
  colour: string | null
}
export interface ColourwayGridRow {
  key: string
  component: string
  /** A row typed in the tech pack, not named by a material line. */
  typed: boolean
  cells: Record<string, { text: string; fromMaterials: boolean }>
}
type RoundFacts = Pick<SampleRound, 'id' | 'revision' | 'specification'> & { decision?: unknown }
type ItemFacts = { id: string; name: string; color?: string | null; designNo?: string | null }

const same = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase()
const newestFirst = <T extends { revision: number }>(rounds: T[]) => [...rounds].sort((a, b) => b.revision - a.revision)

/**
 * Every colour of the style, each from the newest round that makes it; dropped or rejected ones
 * left out. A colour at 0 pieces in a round is not made there (review, 16 Dec 2026).
 */
export function styleColours(rounds: RoundFacts[]): TechPackColour[] {
  const seen = new Set<string>()
  const out: TechPackColour[] = []
  for (const round of newestFirst(rounds)) {
    const spec = normaliseSpec(round.specification)
    const decision = normaliseDecision(round.decision, spec)
    for (const row of spec.colours) {
      const key = colourKey(row.colour)
      if (!key || seen.has(key) || piecesFor({ colours: [row] }, null) <= 0) continue
      seen.add(key)
      const result = decision?.colours[key]?.result
      if (result === 'DROPPED' || result === 'REJECTED') continue
      out.push({ colour: row.colour, key, roundId: round.id, revision: round.revision, sizes: row.sizes })
    }
  }
  return out
}

/** The bill of materials: each colour's own lines from its round, then the newest round's lines for every colour. */
export function techPackMaterials(rounds: RoundFacts[], colours: TechPackColour[]): TechPackMaterialRow[] {
  const ordered = newestFirst(rounds)
  const rows: TechPackMaterialRow[] = []
  for (const c of colours) {
    const round = ordered.find((r) => r.id === c.roundId)
    if (!round) continue
    for (const line of normaliseSpec(round.specification).materials)
      if (line.colour && colourKey(line.colour) === c.key) rows.push({ revision: round.revision, line, colour: line.colour })
  }
  const newest = ordered[0]
  if (newest)
    for (const line of normaliseSpec(newest.specification).materials)
      if (!line.colour) rows.push({ revision: newest.revision, line, colour: null })
  return rows
}

/** Supplier and placement typed against material lines, found again by line, else by part, item and colour. */
export function rematchMaterialNotes(
  notes: TechPackContent['materials'],
  rows: TechPackMaterialRow[]
): TechPackContent['materials'] {
  const taken = new Set<string>()
  const out: TechPackContent['materials'] = []
  for (const note of notes) {
    const row =
      rows.find((r) => r.line.id === note.lineId && !taken.has(r.line.id ?? '')) ??
      rows.find(
        (r) =>
          !taken.has(r.line.id ?? '') &&
          same(r.line.component, note.component) &&
          r.line.itemId === note.itemId &&
          same(r.line.colour, note.colour)
      )
    if (!row?.line.id) continue
    taken.add(row.line.id)
    out.push({ ...note, lineId: row.line.id })
  }
  return out
}

const itemText = (item: ItemFacts | undefined) =>
  item ? [item.name, item.color, item.designNo].filter((x) => !!x && String(x).trim()).join(' · ') : ''

/**
 * The colourway grid: a row per part the materials name, its cells from the
 * material lines (shown, changed in Specification → Materials); then the rows
 * typed in the tech pack. Only a cell no line fills is typed.
 */
export function colourwayGrid(
  content: TechPackContent,
  rows: TechPackMaterialRow[],
  colours: TechPackColour[],
  items: ItemFacts[]
): ColourwayGridRow[] {
  const parts: string[] = []
  for (const r of rows) if (r.line.component.trim() && !parts.some((p) => same(p, r.line.component))) parts.push(r.line.component.trim())
  const typedFor = (component: string) => content.colourways.find((c) => same(c.component, component))
  const fromParts = parts.map((part) => {
    const typed = typedFor(part)
    const cells: ColourwayGridRow['cells'] = {}
    for (const c of colours) {
      const line =
        rows.find((r) => same(r.line.component, part) && r.colour && colourKey(r.colour) === c.key) ??
        rows.find((r) => same(r.line.component, part) && !r.colour)
      cells[c.key] = line
        ? { text: itemText(items.find((i) => i.id === line.line.itemId)), fromMaterials: true }
        : { text: typed?.cells[c.key] ?? '', fromMaterials: false }
    }
    return { key: `m:${part.toLowerCase()}`, component: part, typed: false, cells }
  })
  const own = content.colourways
    .filter((c) => !parts.some((p) => same(p, c.component)))
    .map((c) => ({
      key: c.key,
      component: c.component,
      typed: true,
      cells: Object.fromEntries(colours.map((col) => [col.key, { text: c.cells[col.key] ?? '', fromMaterials: false }])),
    }))
  return [...fromParts, ...own]
}

/**
 * A new draft: from the last version (its sketches whose picture is no longer
 * in Files dropped, its material notes found again), or from the facts. The
 * buyer's style ref and the construction are read from the sample, not kept
 * here (16 Dec 2026). `reason` starts the next version's "what changed": why
 * the round after the last version was started (roundReasonSince).
 */
export function startDraft(
  request: Pick<SampleRequest, 'rounds'> & { attachments?: Array<{ id: string }> },
  userName: string,
  last: TechPackContent | null,
  reason = ''
): TechPackContent {
  // The next version: what changed starts from the round's reason; the log goes on.
  if (last) return { ...freshenDraft(request, last), revision: { changed: reason } }
  const fresh = emptyTechPackContent()
  return {
    ...fresh,
    // Every section in, but Artwork until a row is added (stage 2).
    include: Object.fromEntries(TECH_PACK_SECTIONS.map((s) => [s, s !== 'artwork'])),
    cover: { ...fresh.cover, madeBy: userName },
  }
}

/**
 * Why the round after the last version was started (16 Dec 2026): the newest
 * round above `lastRevision` whose reason was given, else ''. With no version
 * yet (null), the newest reason there is.
 */
export function roundReasonSince(
  rounds: Array<{ revision: number; specification: unknown }>,
  lastRevision: number | null
): string {
  const newer = [...rounds]
    .filter((r) => lastRevision === null || r.revision > lastRevision)
    .sort((a, b) => b.revision - a.revision)
  for (const r of newer) {
    const reason = (normaliseSpec(r.specification).reason ?? '').trim()
    if (reason) return reason
  }
  return ''
}

/**
 * A draft or the last version as the sample stands now (review, 15 Dec 2026):
 * its sketches whose picture is no longer in Files dropped (and off the
 * cover), and its supplier and placement notes found again on today's
 * material lines — a new round gives every line a new id.
 */
export function freshenDraft(
  request: Pick<SampleRequest, 'rounds'> & { attachments?: Array<{ id: string }> },
  content: TechPackContent
): TechPackContent {
  const files = new Set((request.attachments ?? []).map((f) => f.id))
  const sketches = content.sketches.filter((s) => files.has(s.attachmentId))
  const kept = (key: string | null) => (key && sketches.some((s) => s.key === key) ? key : null)
  const colours = styleColours(request.rounds)
  // The carton ratio keeps only the sizes the style is made in now.
  const made = new Set(colours.flatMap((c) => c.sizes.filter((z) => z.qty > 0).map((z) => z.sizeId)))
  const ratio = Object.fromEntries(Object.entries(content.labels.ratio).filter(([sizeId]) => made.has(sizeId)))
  return {
    ...content,
    cover: { ...content.cover, frontSketch: kept(content.cover.frontSketch), backSketch: kept(content.cover.backSketch) },
    sketches,
    materials: rematchMaterialNotes(content.materials, techPackMaterials(request.rounds, colours)),
    labels: { ...content.labels, ratio },
  }
}

/** Every round's buyer comments, newest round first: what the merchandiser copies into "what changed". */
export function buyerComments(rounds: RoundFacts[]): Array<{ revision: number; colour: string; result: string; comments: string }> {
  const out: Array<{ revision: number; colour: string; result: string; comments: string }> = []
  for (const round of newestFirst(rounds)) {
    const decision = normaliseDecision(round.decision, normaliseSpec(round.specification))
    for (const d of Object.values(decision?.colours ?? {}))
      if (d.conditions?.trim()) out.push({ revision: round.revision, colour: d.colour, result: d.result, comments: d.conditions.trim() })
  }
  return out
}

/** The version's line in the log, added when it is made; v1 with nothing typed is the first version. */
export function withLogLine(content: TechPackContent, line: Omit<TechPackLogLine, 'changed'>): TechPackContent {
  const changed = content.revision.changed.trim() || (line.version === 1 ? 'First version' : '')
  return { ...content, log: [...content.log, { ...line, changed }] }
}

/** Why Make PDF cannot make this version yet, or null: from v2 on, what changed has to be said. */
export function makeProblem(content: TechPackContent, nextVersion: number): string | null {
  return nextVersion > 1 && !content.revision.changed.trim() ? 'Say what changed in this version, at the top of the tech pack.' : null
}

/**
 * Whether what the tech pack prints from the sample (colours, materials,
 * measurements, and construction once a version recorded it) differs from the
 * newest version's. A version made before construction was the sample's
 * (16 Dec 2026) is not "changed" for that alone.
 */
export function techPackChangedSince(printedNow: Record<string, unknown>, lastPrinted: Record<string, unknown> | null): boolean {
  if (!lastPrinted) return false
  const withConstruction = 'construction' in lastPrinted
  const pick = (p: Record<string, unknown>) =>
    canonical([p.colours ?? null, p.materials ?? null, p.measurements ?? null, ...(withConstruction ? [p.construction ?? null] : [])])
  return pick(printedNow) !== pick(lastPrinted)
}
/** JSON with every object's keys in one order: the database keeps them in its own. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v && typeof v === 'object')
    return `{${Object.keys(v as Record<string, unknown>)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(',')}}`
  return JSON.stringify(v ?? null)
}

/** The care label: every wash care in words, and the symbols among them in the standard order. */
export function careLines(washCare: string[], options: Array<{ label: string; behavesAs: string | null }>) {
  const lines = washCareLines(washCare, options)
  return { words: lines.map((l) => l.label), symbols: printSymbols(lines) }
}

/** The cover's facts, shown and printed: what the sample and its style already say. */
export function coverFacts(
  request: Pick<SampleRequest, 'number' | 'season' | 'garmentCategory'> & {
    buyerStyleRef?: string | null
    customer: { name: string } | null
    brand: { name: string }
    style: {
      code: string
      name: string
      season?: string | null
      category?: string | null
      collarType?: string | null
      sleeveType?: string | null
      fit?: string | null
      gsm?: number | null
      fabricItem?: { name: string } | null
    } | null
  },
  round: Pick<SampleRound, 'revision' | 'specification'>,
  colours: TechPackColour[]
): Array<[string, string]> {
  const dash = (v: string | null | undefined) => (v && v.trim() ? v : '—')
  // The style holds season and garment once there is one; how it is made is the style's (16 Dec 2026).
  const style = request.style
  return [
    ['Style No', dash(style?.code)],
    ['Style name', dash(style?.name)],
    ['Buyer', dash(request.customer?.name)],
    ['Brand', request.brand.name],
    ['Season', dash(style ? style.season : request.season)],
    ['Garment type', dash(style ? style.category : request.garmentCategory)],
    ['Buyer’s style ref', dash(request.buyerStyleRef)],
    ['Fabric', dash(style?.fabricItem?.name)],
    ['GSM', style?.gsm ? String(style.gsm) : '—'],
    ['Collar', dash(style?.collarType)],
    ['Sleeve', dash(style?.sleeveType)],
    ['Fit', dash(style?.fit)],
    ['Sample No', request.number],
    ['Round', String(round.revision)],
    ['Milestone', dash(normaliseSpec(round.specification).milestone)],
    ['Colours', dash(colours.map((c) => c.colour).join(', '))],
  ]
}
