import type { Step } from './trace.service'

/** One customer barcode saved for an order, as Track & Trace reads it. */
export interface CustomerBarcodeRow {
  barcode: string
  source: 'PRINTED' | 'SENT'
  createdAt: Date
  by: string | null
  item: string
  size: string | null
}

/**
 * Customers' own barcodes in an order's Track & Trace (23 Dec 2026): one step a save — their stickers printed with our
 * products' barcodes, or their ready-printed stickers linked — with who, when, and what each barcode stands for.
 */
export function customerBarcodeSteps(rows: CustomerBarcodeRow[]): Step[] {
  const saves = new Map<string, CustomerBarcodeRow[]>()
  for (const r of rows) {
    // Saved together: the same way, by the same person, in the same minute.
    const key = `${r.source}|${r.by ?? ''}|${r.createdAt.toISOString().slice(0, 16)}`
    saves.set(key, [...(saves.get(key) ?? []), r])
  }
  return [...saves.values()].map((g) => {
    const shown = g.slice(0, 6).map((r) => `${r.barcode} (${r.item}${r.size ? ` size ${r.size}` : ''})`)
    return {
      at: g[0].createdAt,
      phase: 'tag',
      title: g[0].source === 'PRINTED' ? 'Customer barcodes printed' : 'Customer stickers linked',
      detail: `${g.length} ${g.length === 1 ? 'barcode' : 'barcodes'}: ${shown.join(', ')}${g.length > shown.length ? ` and ${g.length - shown.length} more` : ''}`,
      by: g[0].by,
    }
  })
}
