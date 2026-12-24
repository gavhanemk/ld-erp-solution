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
