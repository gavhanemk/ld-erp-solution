import type { Panel, ReportDefinition } from '../types'
import { dateRangeFilters, istDayEnd, istDayStart, periodLabel } from './shared'
import { lineForColour } from '../../lib/bomColours'

const r3 = (n: number) => Math.round(n * 1000) / 1000
const r4 = (n: number) => Math.round(n * 10000) / 10000

/**
 * Consumption against BOM (docs/16 §9, Phase 6): lay by lay, the fabric each
 * piece took — (laid + damaged at the lay) ÷ pieces cut, rejects at the lay
 * included — against what the order line's BOM allows a piece of that fabric,
 * size by size and with its wastage. A lay made before rolls were recorded
 * uses its typed figures: used + wasted.
 */
export const fabricConsumption: ReportDefinition = {
  id: 'roll-reconciliation-consumption',
  module: 'production',
  title: 'Consumption against BOM',
  description: 'Lay by lay: fabric a piece took against what the BOM allows a piece, size by size with its wastage, and the metres over or under.',
  filters: [...dateRangeFilters, { key: 'q', label: 'Lay or order', type: 'text' }],
  columns: [
    { key: 'result', label: 'Result', type: 'badge', width: 12, badges: { OVER: 'Over the BOM', WITHIN: 'Within the BOM', NO_BOM: 'No BOM line' }, badgeTones: { OVER: 'warn', WITHIN: 'good', NO_BOM: 'neutral' } },
    { key: 'date', label: 'Cut on', type: 'date', width: 12 },
    { key: 'lay', label: 'Lay', type: 'text', width: 18 },
    { key: 'mo', label: 'MO', type: 'text', width: 16 },
    { key: 'style', label: 'Style · Colour', type: 'text', width: 22 },
    { key: 'fabric', label: 'Fabric', type: 'text', width: 24 },
    { key: 'unit', label: 'Unit', type: 'text', width: 6 },
    { key: 'pieces', label: 'Pieces Cut', type: 'integer', total: 'sum' },
    { key: 'actual', label: 'Fabric Taken', type: 'qty', unitKey: 'unit', total: 'sum' },
    { key: 'bom', label: 'BOM Allows', type: 'qty', unitKey: 'unit', total: 'sum' },
    { key: 'over', label: 'Over (+) / Under (−)', type: 'qty', unitKey: 'unit', total: 'sum' },
    { key: 'actualPerPiece', label: 'Taken a Piece', type: 'qty', unitKey: 'unit', total: 'none' },
    { key: 'bomPerPiece', label: 'BOM a Piece', type: 'qty', unitKey: 'unit', total: 'none' },
    { key: 'overPct', label: 'Over %', type: 'percent', total: 'none' },
    { key: 'recorded', label: 'Figures', type: 'text', width: 14 },
  ],

  async run({ tx, params, rowCap }) {
    const from = params.from ? istDayStart(params.from) : new Date(0)
    const to = params.to ? istDayEnd(params.to) : new Date()
    const q = (params.q ?? '').trim()
    const lays = await tx.cuttingOrder.findMany({
      where: {
        status: { not: 'CANCELLED' },
        // A lay: not an opening cut record, which only ties opening pieces to their order.
        isOpening: false,
        fabricItemId: { not: null },
        cutDate: { gte: from, lte: to },
        ...(q ? { OR: [{ cutOrderNumber: { contains: q, mode: 'insensitive' } }, { mo: { moNumber: { contains: q, mode: 'insensitive' } } }] } : {}),
      },
      take: rowCap,
      orderBy: { cutDate: 'desc' },
      select: {
        cutOrderNumber: true,
        cutDate: true,
        rollsRecorded: true,
        fabricUsed: true,
        wastage: true,
        actualPieces: true,
        rejectedBreakup: true,
        fabricItemId: true,
        fabricItem: { select: { name: true, uom: { select: { symbol: true } } } },
        mo: { select: { moNumber: true } },
        moLine: { select: { color: true, style: { select: { code: true } }, bom: { select: { lines: { select: { componentItemId: true, effectiveQty: true, colors: true, sizes: { select: { sizeId: true, effectiveQty: true } } } } } } } },
        layRolls: { select: { usedQty: true, damageQty: true } },
        // The bundles the lay made, as cut: not those made later by a split, a size change or a wash lot.
        bundles: { where: { parentId: null, washLotId: null }, select: { sizeId: true, qty: true } },
      },
    })
    const rows = lays.map((l) => {
      const cut = new Map<string, number>()
      for (const b of l.bundles) if (b.sizeId) cut.set(b.sizeId, (cut.get(b.sizeId) ?? 0) + b.qty)
      for (const [sizeId, n] of Object.entries((l.rejectedBreakup ?? {}) as Record<string, number>)) cut.set(sizeId, (cut.get(sizeId) ?? 0) + Number(n))
      const pieces = [...cut.values()].reduce((s, n) => s + n, 0) || l.actualPieces
      const actual = l.rollsRecorded
        ? r3(l.layRolls.reduce((s, r) => s + Number(r.usedQty) + Number(r.damageQty), 0))
        : r3(Number(l.fabricUsed ?? 0) + Number(l.wastage ?? 0))
      // The fabric's lines for this lay's colour (a colour-wise BOM, 21 Dec 2026): the common ones and the colour's own.
      const lines = (l.moLine?.bom?.lines ?? []).filter((x) => x.componentItemId === l.fabricItemId && lineForColour(x, l.moLine?.color))
      // Size by size, its own quantity where the BOM gives one, else the line's.
      const eff = (sizeId: string) => lines.reduce((s, x) => s + Number(x.sizes.find((z) => z.sizeId === sizeId)?.effectiveQty ?? x.effectiveQty), 0)
      const bom = lines.length ? r3([...cut.entries()].reduce((s, [sizeId, n]) => s + eff(sizeId) * n, 0) || lines.reduce((s, x) => s + Number(x.effectiveQty), 0) * pieces) : null
      const over = bom != null ? r3(actual - bom) : null
      return {
        result: bom == null ? 'NO_BOM' : over! > 0 ? 'OVER' : 'WITHIN',
        date: l.cutDate,
        lay: l.cutOrderNumber,
        mo: l.mo.moNumber,
        style: l.moLine ? `${l.moLine.style.code} · ${l.moLine.color}` : '',
        fabric: l.fabricItem?.name ?? '',
        unit: l.fabricItem?.uom?.symbol ?? '',
        pieces,
        actual,
        bom,
        over,
        actualPerPiece: pieces ? r4(actual / pieces) : null,
        bomPerPiece: bom != null && pieces ? r4(bom / pieces) : null,
        // A fraction, as the report engine takes a share: 0.05 prints 5%.
        overPct: bom ? Math.round(((actual - bom) / bom) * 10000) / 10000 : null,
        recorded: l.rollsRecorded ? 'Roll by roll' : 'Typed',
      }
    })
    const withBom = rows.filter((r) => r.bom != null)
    const overRows = withBom.filter((r) => r.result === 'OVER')
    const units = [...new Set(withBom.map((r) => r.unit))]
    const panels: Panel[] = units.map((u) => ({
      title: `Over the BOM, in ${u}`,
      question: 'ranking',
      format: 'qty',
      points: overRows.filter((r) => r.unit === u).map((r) => ({ label: r.lay, value: r.over!, tone: 'warn' as const })).sort((a, b) => b.value - a.value).slice(0, 10),
    }))
    return {
      rows,
      analysis: {
        headline: rows.length
          ? `${rows.length} lays in ${periodLabel(params) || 'everything on record'}: ${overRows.length} took more fabric than the BOM allows.`
          : 'No lay with a fabric recorded in these dates.',
        kpis: [
          { label: 'Lays', value: rows.length, format: 'integer', basis: 'not cancelled, with their fabric named' },
          ...units.map((u) => ({ label: `Over, in ${u}`, value: r3(overRows.filter((r) => r.unit === u).reduce((s, r) => s + r.over!, 0)), format: 'qty' as const, unit: u, basis: `${overRows.filter((r) => r.unit === u).length} lays over the BOM` })),
          { label: 'Without a BOM line', value: rows.length - withBom.length, format: 'integer', basis: 'the order line has no BOM, or its BOM no line for this fabric' },
        ],
        panels: panels.filter((p) => p.points.length),
        insights: overRows.slice(0, 5).map((r) => `${r.lay}: ${r.actualPerPiece} ${r.unit} a piece against ${r.bomPerPiece} (${Math.round(r.overPct! * 1000) / 10}% over).`),
        caveats: [
          'Pieces cut include those rejected at the lay: the fabric went into them too.',
          'A lay recorded roll by roll counts laid + damaged; one typed before counts used + wasted.',
          'The BOM is the order line’s own, size by size where it gives a size its own quantity, with its wastage.',
        ],
      },
    }
  },
}
