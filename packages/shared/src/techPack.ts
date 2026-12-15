/**
 * A sample's tech pack (owner, 15 Dec 2026): the merchandiser's document for a
 * style, revised every sample round and sent to the factory and the buyer —
 * one section per page. What the sample already knows (materials,
 * measurements, colours and pieces) is read from its specification; the rest
 * is typed in the tech pack's own form and kept with it.
 * docs/superpowers/specs/2026-12-15-tech-pack-form-design.md
 */

export const TECH_PACK_SECTIONS = [
  'cover',
  'sketches',
  'construction',
  'materials',
  'colourways',
  'measurements',
  'artwork',
  'labels',
  'revisions',
  'quality',
] as const
export type TechPackSection = (typeof TECH_PACK_SECTIONS)[number]

export const TECH_PACK_SECTION_LABEL: Record<TechPackSection, string> = {
  cover: 'Cover',
  sketches: 'Technical sketches',
  construction: 'Construction',
  materials: 'Bill of materials',
  colourways: 'Colourways',
  measurements: 'Measurement sheet',
  artwork: 'Artwork',
  labels: 'Labels and packing',
  revisions: 'Fit comments and revisions',
  quality: 'Quality',
}

/** The sections built so far (stage 1); the rest follow in stage 2. */
export const TECH_PACK_STAGE_ONE: TechPackSection[] = ['cover', 'sketches', 'construction', 'materials', 'colourways', 'measurements']

export const SKETCH_VIEWS = ['FRONT', 'BACK', 'SIDE', 'DETAIL', 'OTHER'] as const
export type SketchView = (typeof SKETCH_VIEWS)[number]
export const SKETCH_VIEW_LABEL: Record<SketchView, string> = {
  FRONT: 'Front',
  BACK: 'Back',
  SIDE: 'Side',
  DETAIL: 'Detail',
  OTHER: 'Other',
}

/** Where a construction note is about; other words are allowed. */
export const CONSTRUCTION_AREAS = ['Collar', 'Cuff', 'Placket', 'Pocket', 'Side seam', 'Sleeve', 'Hem', 'Yoke', 'Other'] as const
/** A colourway row's part when no material line names it; other words are allowed. */
export const COLOURWAY_COMPONENTS = ['Body fabric', 'Thread', 'Buttons', 'Labels', 'Zip', 'Print'] as const

export const TECH_PACK_MAX_SKETCHES = 12
export const TECH_PACK_MAX_CALLOUTS = 20

export interface TechPackSketch {
  key: string
  /** A picture in the sample's Files. */
  attachmentId: string
  view: SketchView
  title: string
  /** Numbered notes beside the picture: "1. Patch pocket 2 cm below yoke". */
  callouts: string[]
}
export interface TechPackConstructionRow {
  key: string
  area: string
  seam: string
  /** Stitches per inch, a whole number 1–30. */
  spi: number | null
  finish: string
  notes: string
}
/** What the tech pack adds to one of the specification's material lines, found again by its part, item and colour in a new round. */
export interface TechPackMaterialNote {
  lineId: string
  component: string
  itemId: string
  colour: string | null
  supplierRef: string
  placement: string
}
export interface TechPackColourwayRow {
  key: string
  component: string
  /** Typed per colour (by colourKey), for a cell no material line fills. */
  cells: Record<string, string>
}
export interface TechPackContent {
  /** Each section in the PDF or left out; a section not named is in. */
  include: Partial<Record<TechPackSection, boolean>>
  cover: {
    madeBy: string
    buyerStyleRef: string
    description: string
    /** Keys of the sketches shown on the cover. */
    frontSketch: string | null
    backSketch: string | null
  }
  sketches: TechPackSketch[]
  construction: TechPackConstructionRow[]
  materials: TechPackMaterialNote[]
  colourways: TechPackColourwayRow[]
}

export function emptyTechPackContent(): TechPackContent {
  return {
    include: {},
    cover: { madeBy: '', buyerStyleRef: '', description: '', frontSketch: null, backSketch: null },
    sketches: [],
    construction: [],
    materials: [],
    colourways: [],
  }
}

const str = (v: unknown) => (typeof v === 'string' ? v : '')
const strOrNull = (v: unknown) => (typeof v === 'string' && v ? v : null)
const list = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []

/** A stored tech pack in today's shape: anything missing is empty, anything unknown dropped. */
export function normaliseTechPackContent(raw: unknown): TechPackContent {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const cover = r.cover && typeof r.cover === 'object' ? (r.cover as Record<string, unknown>) : {}
  const include: TechPackContent['include'] = {}
  if (r.include && typeof r.include === 'object')
    for (const s of TECH_PACK_SECTIONS) {
      const v = (r.include as Record<string, unknown>)[s]
      if (typeof v === 'boolean') include[s] = v
    }
  return {
    include,
    cover: {
      madeBy: str(cover.madeBy),
      buyerStyleRef: str(cover.buyerStyleRef),
      description: str(cover.description),
      frontSketch: strOrNull(cover.frontSketch),
      backSketch: strOrNull(cover.backSketch),
    },
    sketches: list(r.sketches).map((s) => ({
      key: str(s.key),
      attachmentId: str(s.attachmentId),
      view: (SKETCH_VIEWS as readonly string[]).includes(str(s.view)) ? (s.view as SketchView) : 'OTHER',
      title: str(s.title),
      callouts: Array.isArray(s.callouts) ? s.callouts.map(str) : [],
    })),
    construction: list(r.construction).map((c) => ({
      key: str(c.key),
      area: str(c.area),
      seam: str(c.seam),
      spi: typeof c.spi === 'number' ? c.spi : null,
      finish: str(c.finish),
      notes: str(c.notes),
    })),
    materials: list(r.materials).map((m) => ({
      lineId: str(m.lineId),
      component: str(m.component),
      itemId: str(m.itemId),
      colour: strOrNull(m.colour),
      supplierRef: str(m.supplierRef),
      placement: str(m.placement),
    })),
    colourways: list(r.colourways).map((c) => ({
      key: str(c.key),
      component: str(c.component),
      cells:
        c.cells && typeof c.cells === 'object'
          ? Object.fromEntries(Object.entries(c.cells as Record<string, unknown>).map(([k, v]) => [k, str(v)]))
          : {},
    })),
  }
}
