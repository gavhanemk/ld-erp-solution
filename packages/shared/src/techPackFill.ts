/**
 * What Fill does with a read tech pack (owner, 22 Dec 2026), as plain logic:
 * which review rows there are, what starts ticked, what cannot be filled and
 * why, the Masters checklist, and exactly what a Fill would write. The server
 * (one transaction) and the review screen both use `planFill`, so what the
 * screen shows is what Fill does; `applyFill` builds its writes from the same
 * plan. No database and no API imports.
 * docs/superpowers/specs/2026-12-22-tech-pack-reader-design.md (3. The review screen, 4. Fill)
 *
 * Row keys come from the reading's own indices and never from anything made
 * at fill time, so the same reading and context always give the same keys.
 */
import { ARTWORK_TECHNIQUE_LABEL, TECH_PACK_LABELS, TECH_PACK_MAX_ARTWORK } from './techPack'
import type { TechPackArtwork, TechPackContent } from './techPack'
import { SAMPLE_CONSTRUCTION_MAX_ROWS, constructionFilled } from './sampling'
import type { SampleConstructionRow } from './sampling'
import { READ_LIMITS, cutText } from './techPackReading'
import type {
  ReadArtwork,
  ReadConstruction,
  ReadFlag,
  ReadValue,
  TechPackReading,
} from './techPackReading'

export interface FillContext {
  request: {
    buyerStyleRef: string | null
    season: string | null
    garmentCategory: string | null
    brief: string
    styleCode: string | null
  }
  /** Why nothing can be filled (handover, cancelled, binned), or null. */
  frozen: string | null
  round: {
    revision: number
    state: string
    constructionRows: SampleConstructionRow[]
    construction: string
  }
  /** The draft, or the start content the browser built (startDraft). */
  techPack: TechPackContent
  /** Active GARMENT_TYPE dropdown labels. */
  garmentTypes: string[]
  /** Seasons used in Styles. */
  seasons: string[]
}
export type FillSection = 'REQUEST' | 'SPECIFICATION' | 'TECH_PACK'
export interface FillRow {
  key: string
  section: FillSection
  label: string
  /** What the ERP holds now; null when the field is empty or the row is new. */
  now: string | null
  /** What the PDF gives, as it would be written. */
  read: string
  page: number
  ticked: boolean
  /** The ERP already holds this: greyed, no tick. */
  same: boolean
  /** Why this cannot be filled, or null. */
  blocked: string | null
}
export interface ChecklistItem {
  key: string
  text: string
  pages: number[]
}
export interface FillPlan {
  rows: FillRow[]
  checklist: ChecklistItem[]
  flags: ReadFlag[]
  frozen: string | null
}
export interface FillResult {
  request: Partial<
    Pick<FillContext['request'], 'buyerStyleRef' | 'season' | 'garmentCategory' | 'brief'>
  > | null
  spec: { constructionRows: SampleConstructionRow[]; construction: string } | null
  techPack: TechPackContent | null
  applied: Array<{ key: string; target: string; was: string | null; now: string }>
}

// Targets that no read text is cut to by READ_LIMITS: the request's brief and the tech pack's cover description.
const BRIEF_MAX = 4000 // createSampleSchema brief: text(4000)
const COVER_DESCRIPTION_MAX = 1000 // techPackContentSchema cover.description: tpText(1000)
/** What the reader adds in front of the buyer's words when it adds to the brief. */
const BRIEF_LEAD = 'From the buyer’s tech pack: '
const BRIEF_JOIN = '\n\n'

const SECTION_NAME: Record<FillSection, string> = {
  REQUEST: 'Request',
  SPECIFICATION: 'Specification',
  TECH_PACK: 'Tech pack',
}

/** What Fill changes while it works out the result: a copy, never the context. */
interface Draft {
  request: NonNullable<FillResult['request']>
  rows: SampleConstructionRow[]
  construction: string
  pack: TechPackContent
}
/** One review row with what ticking it writes. */
interface Entry {
  row: FillRow
  target: string
  /** The text now held after the write; for the brief, the whole new brief. */
  written: string
  write: (d: Draft) => void
}

/** Which part of the review a row belongs to, from its key. */
const sectionOf = (key: string): FillSection =>
  key.startsWith('request.') ? 'REQUEST' : key.startsWith('spec.') ? 'SPECIFICATION' : 'TECH_PACK'
const cut = (v: unknown, max: number): string => cutText(typeof v === 'string' ? v.trim() : '', max)
const low = (s: string): string => s.trim().toLowerCase()
/** Spaces, runs of spaces and hyphens do not tell two spellings apart ("SS27", "SS-27"). */
const looseKey = (s: string): string => s.toLowerCase().replace(/[\s-]+/g, '')
const squash = (s: string): string => s.replace(/\s+/g, ' ').trim().toLowerCase()
const joinParts = (parts: Array<string | null | undefined>, by: string): string =>
  parts
    .map((p) => (p ?? '').trim())
    .filter(Boolean)
    .join(by)
const rowText = (r: Pick<SampleConstructionRow, 'seam' | 'spi' | 'finish' | 'notes'>): string =>
  joinParts([r.seam, (r.spi ?? 0) > 0 ? `${r.spi} SPI` : '', r.finish, r.notes], ', ')
/** Stitches per inch: a whole number above 0 up to the form's maximum, else not taken. */
const spiOf = (v: unknown): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= READ_LIMITS.constructionSpiMax
    ? v
    : null
/** A size in cm the form would take, else not taken. */
const cmOf = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= READ_LIMITS.artworkSizeCmMax
    ? v
    : null
const sizeText = (w: number | null, h: number | null): string =>
  w !== null && h !== null
    ? `${w} x ${h} cm`
    : w !== null
      ? `width ${w} cm`
      : h !== null
        ? `height ${h} cm`
        : ''
/** A read value as it would be written: cut to its target, with its page; null when nothing is left. */
function textOf(
  v: ReadValue | null | undefined,
  max: number
): { text: string; page: number } | null {
  const text = v ? cut(v.value, max) : ''
  return v && text ? { text, page: v.page } : null
}
/** A new artwork row's key: any id that no other row has. */
function newKey(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()
  return `a-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

function build(
  reading: TechPackReading,
  ctx: FillContext
): { entries: Entry[]; checklist: ChecklistItem[] } {
  const entries: Entry[] = []
  const checklist: ChecklistItem[] = []
  const frozen = ctx.frozen || null
  const released =
    ctx.round.state !== 'DRAFT'
      ? `Round R${ctx.round.revision} is released. Make a new round to change it.`
      : null

  function add(e: {
    key: string
    label: string
    now: string | null
    read: string
    page: number
    same: boolean
    /** Starts ticked when the field is empty, or is added to. */
    startsTicked: boolean
    /** A reason of this row's own, after the frozen request and the released round. */
    own?: string | null
    written?: string
    write: (d: Draft) => void
  }): void {
    const section = sectionOf(e.key)
    const blocked = frozen || (section === 'SPECIFICATION' ? released : null) || e.own || null
    entries.push({
      row: {
        key: e.key,
        section,
        label: e.label,
        now: e.now,
        read: e.read,
        page: e.page,
        ticked: e.startsTicked && !e.same && !blocked,
        same: e.same,
        blocked,
      },
      target: `${SECTION_NAME[section]} · ${e.label}`,
      written: e.written ?? e.read,
      write: e.write,
    })
  }

  /** The tick rule: an empty field starts ticked, the same value is greyed, a different one starts unticked and is replaced when ticked. */
  function simple(
    key: string,
    label: string,
    current: string | null | undefined,
    read: { text: string; page: number },
    write: (d: Draft, value: string) => void,
    own: string | null = null
  ): void {
    const now = (current ?? '').trim() || null
    const { text, page } = read
    add({
      key,
      label,
      now,
      read: text,
      page,
      same: now === text,
      startsTicked: now === null,
      own,
      write: (d) => write(d, text),
    })
  }

  // ── Request ────────────────────────────────────────────────────────────────
  const req = ctx.request
  const fromStyle = req.styleCode
    ? `From style ${req.styleCode}. Change them with Edit style.`
    : null

  const styleRef = textOf(reading.styleRef, READ_LIMITS.styleRef)
  if (styleRef)
    simple('request.buyerStyleRef', 'Buyer style ref', req.buyerStyleRef, styleRef, (d, v) => {
      d.request.buyerStyleRef = v
    })

  const season = textOf(reading.season, READ_LIMITS.season)
  if (season) {
    // A season already used in Styles keeps its spelling.
    const spelt = ctx.seasons.find((s) => looseKey(s) === looseKey(season.text))
    const read = { text: spelt ? cut(spelt, READ_LIMITS.season) : season.text, page: season.page }
    simple(
      'request.season',
      'Season',
      req.season,
      read,
      (d, v) => {
        d.request.season = v
      },
      fromStyle
    )
  }

  const garment = textOf(reading.garmentCategory, READ_LIMITS.garmentCategory)
  // Only an exact match of an active Garment Type is filled; it feeds the style code, which never changes.
  const garmentType = garment
    ? ctx.garmentTypes.find((g) => looseKey(g) === looseKey(garment.text))
    : undefined
  if (garment && garmentType)
    simple(
      'request.garmentCategory',
      'Garment category',
      req.garmentCategory,
      { text: cut(garmentType, READ_LIMITS.garmentCategory), page: garment.page },
      (d, v) => {
        d.request.garmentCategory = v
      },
      fromStyle
    )

  // The brief is added to, never replaced.
  const description = textOf(reading.description, READ_LIMITS.description)
  if (description) {
    const base = req.brief.trim()
    const join = base ? BRIEF_JOIN : ''
    const same = squash(base).includes(squash(description.text))
    const room = BRIEF_MAX - base.length - join.length - BRIEF_LEAD.length
    const added = room >= 1 ? cutText(description.text, room) : description.text
    const brief = base + join + BRIEF_LEAD + added
    add({
      key: 'request.brief',
      label: 'Brief',
      now: base || null,
      read: added,
      page: description.page,
      same,
      startsTicked: true,
      own:
        !same && room < 1
          ? `The brief is full. It holds ${BRIEF_MAX.toLocaleString('en-US')} characters at most.`
          : null,
      written: brief,
      write: (d) => {
        d.request.brief = brief
      },
    })
  }

  // ── Specification (the round's draft) ──────────────────────────────────────
  // Rows are merged by area. An empty row of the area is filled in place; a filled one is shown beside the read
  // and replaced only when ticked; an area with no row (or a second detail for it) is added at the end.
  // No row is ever removed.
  const have = ctx.round.constructionRows
  const claimed = new Set<number>()
  let added = 0
  reading.construction.forEach((c: ReadConstruction, i) => {
    const seam = cut(c.seam, READ_LIMITS.constructionSeam)
    const finish = cut(c.finish, READ_LIMITS.constructionFinish)
    const notes = cut(c.notes, READ_LIMITS.constructionNotes)
    const spi = spiOf(c.spi)
    const detail = { seam, spi, finish, notes }
    const read = rowText(detail)
    if (!read) return
    const free = have
      .map((_, at) => at)
      .filter((at) => !claimed.has(at) && low(have[at].area) === low(c.area))
    const at = free.find((n) => !constructionFilled(have[n])) ?? free[0]
    const key = `spec.row.${i}`
    if (at !== undefined) {
      claimed.add(at)
      const target = have[at]
      const empty = !constructionFilled(target)
      const same =
        !empty &&
        target.seam.trim() === seam &&
        target.finish.trim() === finish &&
        target.notes.trim() === notes &&
        (spi === null || target.spi === spi)
      add({
        key,
        label: c.area,
        now: empty ? null : rowText(target),
        read,
        page: c.page,
        same,
        startsTicked: empty,
        write: (d) => {
          // A read with no stitches per inch leaves the typed one alone.
          d.rows[at] = {
            area: target.area,
            seam,
            spi: spi ?? (empty ? null : target.spi),
            finish,
            notes,
          }
        },
      })
    } else {
      added++
      add({
        key,
        label: c.area,
        now: null,
        read,
        page: c.page,
        same: false,
        startsTicked: true,
        own:
          have.length + added > SAMPLE_CONSTRUCTION_MAX_ROWS
            ? `Only ${SAMPLE_CONSTRUCTION_MAX_ROWS} construction rows fit.`
            : null,
        write: (d) => {
          d.rows.push({ area: c.area, seam, spi, finish, notes })
        },
      })
    }
  })

  const wash = textOf(reading.washAndFinish, READ_LIMITS.washAndFinish)
  if (wash)
    simple('spec.notes', 'Notes', ctx.round.construction, wash, (d, v) => {
      d.construction = v
    })

  // ── Tech pack form (the draft) ─────────────────────────────────────────────
  const pack = ctx.techPack
  const cover = textOf(reading.description, COVER_DESCRIPTION_MAX)
  if (cover)
    simple('pack.cover.description', 'Cover description', pack.cover.description, cover, (d, v) => {
      d.pack.cover.description = v
    })

  // Artwork is added after the existing rows, up to the form's maximum. A row already on the form takes no room.
  let used = pack.artwork.length
  reading.artwork.forEach((a: ReadArtwork, i) => {
    const row = {
      placement: cut(a.placement, READ_LIMITS.artworkPlacement),
      colours: cut(a.colours, READ_LIMITS.artworkColours),
      notes: cut(a.notes, READ_LIMITS.artworkNotes),
      widthCm: cmOf(a.widthCm),
      heightCm: cmOf(a.heightCm),
    }
    const read = joinParts(
      [
        row.placement,
        ARTWORK_TECHNIQUE_LABEL[a.technique],
        row.colours,
        sizeText(row.widthCm, row.heightCm),
        row.notes,
      ],
      ' · '
    )
    const same = pack.artwork.some(
      (e: TechPackArtwork) =>
        low(e.placement) === low(row.placement) &&
        e.technique === a.technique &&
        low(e.colours) === low(row.colours) &&
        low(e.notes) === low(row.notes) &&
        e.widthCm === row.widthCm &&
        e.heightCm === row.heightCm
    )
    let own: string | null = null
    if (!same) {
      if (used >= TECH_PACK_MAX_ARTWORK) own = `Only ${TECH_PACK_MAX_ARTWORK} artwork rows fit.`
      else used++
    }
    add({
      key: `pack.artwork.${i}`,
      label: 'Artwork',
      now: null,
      read,
      page: a.page,
      same,
      startsTicked: true,
      own,
      write: (d) => {
        d.pack.artwork.push({ key: newKey(), ...row, technique: a.technique, attachmentId: null })
      },
    })
  })

  for (const [key, name] of TECH_PACK_LABELS) {
    const l = reading.labels[key]
    if (!l) continue
    const placement = cut(l.placement, READ_LIMITS.labelPlacement)
    const notes = cut(l.notes, READ_LIMITS.labelNotes)
    if (!placement && !notes) continue
    const cur = pack.labels[key]
    const now = joinParts([cur.placement, cur.notes], ' · ') || null
    add({
      key: `pack.labels.${key}`,
      label: name,
      now,
      read: joinParts([placement, notes], ' · '),
      page: l.page,
      same: now !== null && cur.placement.trim() === placement && cur.notes.trim() === notes,
      startsTicked: now === null,
      write: (d) => {
        d.pack.labels[key] = { placement, notes }
      },
    })
  }
  const packing = [
    ['folding', 'Folding', READ_LIMITS.folding],
    ['polybag', 'Polybag', READ_LIMITS.polybag],
    ['cartonMarking', 'Carton marking', READ_LIMITS.cartonMarking],
  ] as const
  for (const [key, name, max] of packing) {
    const t = textOf(reading.labels[key], max)
    if (t)
      simple(`pack.labels.${key}`, name, pack.labels[key], t, (d, v) => {
        d.pack.labels[key] = v
      })
  }

  // The buyer's quality notes and special instructions go to the one notes box, a blank line apart.
  const quality = [
    textOf(reading.qualityNotes, READ_LIMITS.qualityNotes),
    textOf(reading.specialInstructions, READ_LIMITS.specialInstructions),
  ].filter((t): t is { text: string; page: number } => t !== null)
  if (quality.length) {
    const joined = {
      text: cutText(quality.map((t) => t.text).join('\n\n'), READ_LIMITS.qualityNotes),
      page: quality[0].page,
    }
    simple('pack.quality.notes', 'Quality notes', pack.quality.notes, joined, (d, v) => {
      d.pack.quality.notes = v
    })
  }

  // ── The Masters checklist: listed for the merchandiser, never written ──────
  if (garment && !garmentType)
    checklist.push({
      key: 'masters.garmentType',
      text: `PDF says "${garment.text}"; not in Dropdown Lists`,
      pages: [garment.page],
    })
  const m = reading.masters
  for (const key of ['buyerName', 'brandName'] as const) {
    const t = textOf(m[key], READ_LIMITS.masterValue)
    if (t) checklist.push({ key: `masters.${key}`, text: t.text, pages: [t.page] })
  }
  for (const list of ['colours', 'sizes', 'measurements', 'materials'] as const)
    m[list].forEach((v, i) => {
      const t = textOf(v, READ_LIMITS.masterValue)
      if (t) checklist.push({ key: `masters.${list}.${i}`, text: t.text, pages: [t.page] })
    })

  return { entries, checklist }
}

/** The review list for a reading in the state the sample is in now. Pure: the same inputs always give the same keys. */
export function planFill(reading: TechPackReading, ctx: FillContext): FillPlan {
  const { entries, checklist } = build(reading, ctx)
  return {
    rows: entries.map((e) => e.row),
    checklist,
    flags: reading.flags,
    frozen: ctx.frozen || null,
  }
}

/**
 * What Fill writes for the ticked keys: the changed parts only (a part nobody
 * ticked comes back null), and one `applied` line for each value written.
 * Throws an Error naming the first ticked key that is unknown or blocked, and
 * the reason when the whole request is frozen; nothing is written then. A
 * ticked row that is already the same writes nothing.
 */
export function applyFill(
  reading: TechPackReading,
  ctx: FillContext,
  ticked: string[]
): FillResult {
  const { entries } = build(reading, ctx)
  const byKey = new Map(entries.map((e) => [e.row.key, e]))
  const want = new Set<string>()
  for (const key of ticked) {
    const e = byKey.get(key)
    if (!e) throw new Error(`Fill has no row "${key}".`)
    if (e.row.blocked) throw new Error(`"${key}" cannot be filled. ${e.row.blocked}`)
    want.add(key)
  }
  if (ctx.frozen) throw new Error(ctx.frozen)

  const draft: Draft = {
    request: {},
    rows: ctx.round.constructionRows.map((r) => ({ ...r })),
    construction: ctx.round.construction,
    pack: JSON.parse(JSON.stringify(ctx.techPack)) as TechPackContent,
  }
  const applied: FillResult['applied'] = []
  const touched = new Set<FillSection>()
  for (const e of entries) {
    if (!want.has(e.row.key) || e.row.same) continue
    e.write(draft)
    touched.add(e.row.section)
    applied.push({ key: e.row.key, target: e.target, was: e.row.now, now: e.written })
  }
  return {
    request: touched.has('REQUEST') ? draft.request : null,
    spec: touched.has('SPECIFICATION')
      ? { constructionRows: draft.rows, construction: draft.construction }
      : null,
    techPack: touched.has('TECH_PACK') ? draft.pack : null,
    applied,
  }
}
