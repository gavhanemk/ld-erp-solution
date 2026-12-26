import type { ReportDefinition } from '../types'
import { materialReady } from '../../services/materialReady.service'

const r3 = (n: number) => Math.round(n * 1000) / 1000

/**
 * Work ahead of material (26 Dec 2026, the owner): every open order and stage where the pieces worked used more of an
 * item than was issued for it — work recorded before the material check, or allowed by a production manager since.
 * Nothing recorded is changed by it; it says what the store still has to issue. Reads only.
 */
export const workAheadOfMaterial: ReportDefinition = {
  id: 'work-ahead-of-material',
  module: 'production',
  title: 'Work ahead of material',
  description: 'Open orders where the pieces worked at a stage used more material than was issued for it: the item, how many pieces the issue covers, and how much the store still has to issue.',
  filters: [{ key: 'q', label: 'Order', type: 'text', help: 'An order number, or part of one.' }],
  columns: [
    { key: 'order', label: 'Order', type: 'text', width: 18 },
    { key: 'stage', label: 'Stage', type: 'text', width: 14 },
    { key: 'where', label: 'Done by', type: 'text', width: 18 },
    { key: 'item', label: 'Item', type: 'text', width: 22 },
    { key: 'worked', label: 'Worked (pcs)', type: 'integer', width: 11 },
    { key: 'covers', label: 'Issue covers (pcs)', type: 'integer', width: 13 },
    { key: 'short', label: 'Short', type: 'qty', width: 10 },
    { key: 'unit', label: 'Unit', type: 'text', width: 7 },
    { key: 'requisition', label: 'Requisition', type: 'text', width: 16 },
  ],

  async run({ tx, params, rowCap }) {
    const q = (params.q ?? '').trim()
    const orders = await tx.manufacturingOrder.findMany({
      where: {
        status: { notIn: ['DRAFT', 'CLOSED', 'COMPLETED'] },
        steps: { some: {} },
        // Only orders with work recorded on the floor can be ahead of their material.
        wipEvents: { some: { type: { in: ['PROCESS', 'VENDOR_RETURN'] }, reversedAt: null } },
        ...(q ? { moNumber: { contains: q, mode: 'insensitive' as const } } : {}),
      },
      select: { id: true },
      orderBy: { moNumber: 'asc' },
    })
    const rows: Array<Record<string, string | number>> = []
    for (const o of orders) {
      const m = await materialReady(tx, o.id)
      for (const s of m.stages) {
        for (const [where, part] of [['Our floor', s.inHouse] as const, ...s.units.map((u) => [u.vendorName, u] as const)]) {
          for (const it of part.items) {
            if (!it.mustIssue || it.used <= it.ready + 1e-6) continue
            rows.push({ order: m.moNumber, stage: s.name, where, item: it.name, worked: it.workedPieces, covers: it.covers, short: r3(it.used - it.ready), unit: it.unit ?? '', requisition: it.mrNumbers.join(', ') || 'None raised' })
          }
        }
      }
    }
    const capped = rows.slice(0, rowCap)
    const ordersAhead = new Set(capped.map((r) => r.order)).size
    return {
      rows: capped,
      totalRows: rows.length > capped.length ? rows.length : undefined,
      analysis: {
        headline: capped.length ? `${ordersAhead} ${ordersAhead === 1 ? 'order has' : 'orders have'} work ahead of the material issued: ${capped.length} ${capped.length === 1 ? 'item' : 'items'} to issue.` : 'No work is ahead of the material issued.',
        kpis: [
          { label: 'Orders', value: ordersAhead, format: 'integer', basis: 'with work ahead of their material', tone: ordersAhead ? 'warn' : 'good' },
          { label: 'Items to issue', value: capped.length, format: 'integer', basis: 'one row per stage and item' },
        ],
        exceptions: [],
        panels: [],
        insights: [],
        caveats: [
          'Cutting is left out: its fabric is tracked by rolls.',
          'Items marked "brought by the contractor" on the BOM are left out.',
          'Short is in each item\'s own unit; units are never added together.',
        ],
      },
    }
  },
}
