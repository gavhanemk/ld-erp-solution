/** What one scan resolves to (GET /api/scan/:code) — the API's services/sticker/lookup.ts. */

export type StickerKind = 'PACKAGE' | 'GARMENT' | 'CARTON' | 'BUNDLE' | 'LAY' | 'WASH_LOT' | 'DOCUMENT' | 'RETAIL' | 'BUYER'
export type TraceKind = 'DOCUMENT' | 'PACKAGE' | 'LAY' | 'BUNDLE' | 'WASH_LOT' | 'GARMENT' | 'CARTON'
export type Tone = 'success' | 'info' | 'warning' | 'neutral' | 'danger'

export interface NodeView {
  kind: TraceKind
  code: string
  /** The person may not open it: only its kind and code are shown. */
  locked: boolean
  title: string | null
}

export interface StepView {
  parent: NodeView
  child: NodeView
  qty: number | null
  uom: string | null
  eventType: string
  depth: number
}

export interface Sticker {
  kind: StickerKind
  traceKind: TraceKind | null
  id: string
  code: string
  title: string
  details: string[]
  status: string
  tone: Tone
  left: { qty: number; unit: string } | null
  holder: { name: string; since: string | null } | null
  order: { kind: 'mo' | 'so'; id: string; number: string } | null
  module: 'inventory' | 'production' | 'purchase' | 'sales'
  trace: string | null
  screen: string | null
  /** Its own label can be printed again: the label pages print only what is still in store. */
  printable: boolean
  cameFrom: StepView[]
  wentTo: StepView[]
  /** A bundle's page (Step 1, 24 Dec 2026): each place, who has it, since when, late; lot, rolls, sticker. */
  bundle?: BundlePage
}

/** The API's services/sticker/bundlePage.service.ts. */
export interface BundlePage {
  places: Array<{
    qty: number
    place: string
    step: string
    bucket: string
    holder: string | null
    card: string | null
    since: string | null
    days: number | null
    away: boolean
    due: string | null
    daysLate: number | null
  }>
  lot: string | null
  rolls: string[]
  rejected: Array<{ qty: number; step: string; stepId?: string; causedAt?: string[]; causedAtIds?: string[] }>
  /** For Repair and Replace (Step 6). */
  id?: string
  card?: { jobCardId: string | null; cuttingStepId: string | null }
  replacement?: { left: number; cutting: Array<{ cutOrderNumber: string; qty: number }>; bundles: Array<{ code: string; qty: number }> }
  replaces?: string | null
  splitFrom?: string | null
  splitInto?: Array<{ code: string; qty: number }>
  /** why: the reason, when it was confirmed without a scan (26 Dec 2026). */
  sticker: { how: 'SCANNED' | 'EXISTING' | 'MANUAL' | null; words: string; why?: string | null; at: string | null; by: string | null; printCount: number; lastPrintedAt: string | null }
  rebundledInto: Array<{ code: string; lot: string }>
  /** Packed (Step 7): the carton each part went into, or the receipt when it went into stock without one. */
  packed?: Array<{ qty: number; grade: 'A' | 'B'; carton: string | null; receipt: string; on: string }>
  /** Cut against now (26 Dec 2026): what it was cut with, what it holds now, and pieces moved out or in by size changes. */
  pieces?: { cut: number; now: number; out: Array<{ code: string; size: string; qty: number; step: string }>; in: Array<{ code: string; size: string; qty: number; step: string }> }
}

/** How each kind is named on screen. */
export const KIND_WORD: Record<StickerKind | TraceKind, string> = {
  PACKAGE: 'Store sticker',
  GARMENT: 'Garment tag',
  CARTON: 'Carton',
  BUNDLE: 'Bundle',
  LAY: 'Lay',
  DOCUMENT: 'Document',
  RETAIL: 'Shop barcode',
  BUYER: 'Customer barcode',
  WASH_LOT: 'Wash lot',
}

export const TONE_BADGE: Record<Tone, string> = {
  success: 'badge-success',
  info: 'badge-info',
  warning: 'badge-warning',
  neutral: 'badge-neutral',
  danger: 'badge-danger',
}

/** Where a sticker's own label is printed again, by kind. */
export const PRINT_PAGE: Partial<Record<StickerKind, (id: string) => string>> = {
  PACKAGE: (id) => `/print/packages?ids=${id}`,
  GARMENT: (id) => `/print/garments?ids=${id}`,
  CARTON: (id) => `/print/fg-cartons?ids=${id}`,
  WASH_LOT: (id) => `/print/wash-lots?ids=${id}`,
}
