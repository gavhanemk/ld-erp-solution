import type { Prisma } from '@prisma/client'
import type { Panel, ReportDefinition } from '../types'
import { ITEM_SHADE } from '../../lib/fabric'
import { shadeColumns, shadeOf } from './shared'
import { holderNames, ISSUE_REF, RETURN_REF, SETTLE_REF, WASTE_REF } from '../../services/sticker/custody.service'
import { LAY_REF } from '../../services/sticker/lay.service'
import { withSections } from '../sections'
import { fabricConsumption } from './fabric-consumption'

const r3 = (n: number) => Math.round(n * 1000) / 1000

/**
 * Roll reconciliation (docs/16 §9, Phase 2): every roll issued to the floor
 * and kept tracked there, and where each metre of it went — short when it was
 * counted in, laid, damaged on a lay, short on a lay, back in a store as an
 * end-bit, declared waste, or still on the floor. What is left over is
 * unaccounted, and must be nought on a roll that is finished with.
 *
 * Worked out from the hand-overs, the lays' roll rows and the declared waste;
 * the package's own moves give the same answer (tools/check-sticker-tracking.ts).
 */
const rolls: ReportDefinition = {
  id: 'roll-reconciliation',
  module: 'production',
  title: 'Roll Reconciliation',
  description:
    'Each roll issued to the floor, metre by metre: short at count-in, laid, damaged, short on a lay, end-bit back in a store, declared waste, still on the floor — and anything unaccounted.',
  filters: [
    { key: 'q', label: 'Roll, lay or order', type: 'text', help: 'A roll (PK-0812), a lay (CUT/…) or a manufacturing order number.' },
    {
      key: 'which',
      label: 'Rolls',
      type: 'select',
      options: [
        { value: 'all', label: 'Every roll issued to the floor' },
        { value: 'open', label: 'Still on the floor' },
        { value: 'differences', label: 'Only those with metres unaccounted' },
      ],
      emptyLabel: 'Every roll issued to the floor',
    },
  ],
  columns: [
    { key: 'result', label: 'Result', type: 'badge', width: 12, badges: { CLEAR: 'Adds up', OPEN: 'On the floor', CHECK: 'Look at it' }, badgeTones: { CLEAR: 'good', OPEN: 'info', CHECK: 'warn' } },
    { key: 'roll', label: 'Roll', type: 'text', width: 12 },
    { key: 'itemCode', label: 'Item Code', type: 'text', width: 16 },
    { key: 'item', label: 'Fabric', type: 'text', width: 26 },
    ...shadeColumns,
    { key: 'lot', label: 'Lot', type: 'text', width: 10 },
    { key: 'mo', label: 'MO', type: 'text', width: 16 },
    { key: 'lays', label: 'Lays', type: 'text', width: 22 },
    { key: 'holder', label: 'With', type: 'text', width: 18 },
    { key: 'uom', label: 'UOM', type: 'text', width: 6 },
    { key: 'issued', label: 'Issued', type: 'qty', total: 'sum' },
    { key: 'countShort', label: 'Short at Count-in', type: 'qty', total: 'sum' },
    { key: 'found', label: 'Found Later', type: 'qty', total: 'sum' },
    { key: 'used', label: 'Laid', type: 'qty', total: 'sum' },
    { key: 'damaged', label: 'Damaged on Lays', type: 'qty', total: 'sum' },
    { key: 'layShort', label: 'Short on Lays', type: 'qty', total: 'sum' },
    { key: 'returned', label: 'End-bits Returned', type: 'qty', total: 'sum' },
    { key: 'returnShort', label: 'Short at Return', type: 'qty', total: 'sum' },
    { key: 'waste', label: 'Declared Waste', type: 'qty', total: 'sum' },
    { key: 'tolerance', label: 'Lay Tolerance', type: 'qty', total: 'sum' },
    { key: 'onFloor', label: 'Still on the Floor', type: 'qty', total: 'sum' },
    { key: 'unaccounted', label: 'Unaccounted', type: 'qty', total: 'sum' },
  ],

  async run({ tx, params, rowCap }) {
    const q = (params.q ?? '').trim()
    const which = params.which || 'all'
    const where: Prisma.StockPackageWhereInput = {
      handovers: { some: { referenceType: ISSUE_REF } },
      ...(which === 'open' ? { status: 'ON_FLOOR' } : {}),
      ...(q
        ? {
            OR: [
              { code: { contains: q, mode: 'insensitive' } },
              { layRolls: { some: { cuttingOrder: { cutOrderNumber: { contains: q, mode: 'insensitive' } } } } },
              { handovers: { some: { mo: { moNumber: { contains: q, mode: 'insensitive' } } } } },
            ],
          }
        : {}),
    }
    const totalRows = await tx.stockPackage.count({ where })
    const rolls = await tx.stockPackage.findMany({
      where,
      take: rowCap,
      orderBy: { code: 'asc' },
      select: {
        id: true,
        code: true,
        qty: true,
        status: true,
        lotNo: true,
        holderKind: true,
        holderId: true,
        item: { select: { code: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
        handovers: { select: { status: true, referenceType: true, sentQty: true, receivedQty: true, shortQty: true, excessQty: true, mo: { select: { moNumber: true } } }, orderBy: { sentAt: 'asc' } },
        layRolls: {
          // Lays standing: not cancelled, and never an opening cut record (no lay was made).
          where: { cuttingOrder: { status: { not: 'CANCELLED' }, isOpening: false } },
          select: {
            usedQty: true,
            damageQty: true,
            shortQty: true,
            cuttingOrder: { select: { id: true, cutOrderNumber: true, actualPieces: true, rejectedBreakup: true } },
          },
        },
        moves: {
          where: { OR: [{ referenceType: WASTE_REF, type: 'LOSS' }, { referenceType: SETTLE_REF }, { referenceType: LAY_REF, type: 'CORRECTED' }] },
          select: { type: true, qty: true, referenceType: true, referenceId: true },
        },
      },
    })
    const name = await holderNames(tx, rolls.map((r) => ({ kind: r.holderKind, id: r.holderId })))
    const lays = new Map<string, { used: number; damaged: number; pieces: number }>()

    const all = rolls.map((p) => {
      const issues = p.handovers.filter((h) => h.referenceType === ISSUE_REF)
      const issued = r3(issues.reduce((s, h) => s + Number(h.sentQty), 0))
      // Counted in short (or over) on the way: the sender's, never the cutter's (R16).
      const counted = p.handovers.filter((h) => h.status === 'COUNTED' && h.referenceType !== RETURN_REF)
      const countShort = r3(counted.reduce((s, h) => s + Number(h.shortQty) - Number(h.excessQty), 0))
      const returns = p.handovers.filter((h) => h.status === 'COUNTED' && h.referenceType === RETURN_REF)
      const returned = r3(returns.reduce((s, h) => s + Number(h.receivedQty ?? 0), 0))
      const returnShort = r3(returns.reduce((s, h) => s + Number(h.shortQty) - Number(h.excessQty), 0))
      const used = r3(p.layRolls.reduce((s, l) => s + Number(l.usedQty), 0))
      const damaged = r3(p.layRolls.reduce((s, l) => s + Number(l.damageQty), 0))
      const layShort = r3(p.layRolls.reduce((s, l) => s + Number(l.shortQty), 0))
      const waste = r3(-p.moves.filter((m) => m.referenceType === WASTE_REF).reduce((s, m) => s + Number(m.qty), 0))
      // Settled: metres found back on the roll (+), an excess written off (−).
      const found = r3(p.moves.filter((m) => m.referenceType === SETTLE_REF).reduce((s, m) => s + Number(m.qty), 0))
      // What a lay's tolerance let pass on lays still standing.
      const standing = new Set(p.layRolls.map((l) => l.cuttingOrder.id))
      const tolerance = r3(-p.moves.filter((m) => m.referenceType === LAY_REF && m.referenceId && standing.has(m.referenceId)).reduce((s, m) => s + Number(m.qty), 0))
      const onFloor = p.status === 'ON_FLOOR' ? r3(Number(p.qty)) : 0
      const unaccounted = r3(issued - countShort + found - used - damaged - layShort - returned - returnShort - waste - tolerance - onFloor)
      for (const l of p.layRolls) {
        const lay = lays.get(l.cuttingOrder.id) ?? {
          used: 0,
          damaged: 0,
          pieces: l.cuttingOrder.actualPieces + Object.values((l.cuttingOrder.rejectedBreakup ?? {}) as Record<string, number>).reduce((s, x) => s + Number(x), 0),
        }
        lay.used += Number(l.usedQty)
        lay.damaged += Number(l.damageQty)
        lays.set(l.cuttingOrder.id, lay)
      }
      return {
        result: Math.abs(unaccounted) > 0.0005 ? 'CHECK' : p.status === 'ON_FLOOR' ? 'OPEN' : 'CLEAR',
        roll: p.code,
        itemCode: p.item.code,
        item: p.item.name,
        ...shadeOf(p.item),
        lot: p.lotNo ?? '',
        mo: [...new Set(p.handovers.map((h) => h.mo?.moNumber).filter(Boolean))].join(', '),
        lays: [...new Set(p.layRolls.map((l) => l.cuttingOrder.cutOrderNumber))].join(', '),
        holder: p.status === 'ON_FLOOR' ? name({ kind: p.holderKind, id: p.holderId }) : p.status === 'IN_STOCK' ? 'Back in store' : 'Used up',
        uom: p.item.uom?.symbol ?? '',
        issued,
        countShort,
        found,
        used,
        damaged,
        layShort,
        returned,
        returnShort,
        waste,
        tolerance,
        onFloor,
        unaccounted,
      }
    })
    const rows = which === 'differences' ? all.filter((r) => r.result === 'CHECK') : all
    const sum = (k: keyof (typeof rows)[number]) => r3(rows.reduce((s, r) => s + Number(r[k]), 0))
    const issued = sum('issued')
    const unaccounted = sum('unaccounted')
    const layList = [...lays.values()]
    const pieces = layList.reduce((s, l) => s + l.pieces, 0)
    const perPiece = pieces > 0 ? r3(layList.reduce((s, l) => s + l.used + l.damaged, 0) / pieces) : null
    const off = rows.filter((r) => r.result === 'CHECK')

    const where_ = (label: string, value: number) => ({ label, value })
    const panels: Panel[] = [
      {
        title: 'Where the metres went',
        question: 'composition',
        format: 'qty',
        points: [
          where_('Laid', sum('used')),
          where_('Damaged on lays', sum('damaged')),
          where_('Short on lays', sum('layShort')),
          where_('Short at count-in', sum('countShort')),
          where_('End-bits returned', sum('returned')),
          where_('Declared waste', sum('waste')),
          where_('Still on the floor', sum('onFloor')),
        ].filter((x) => x.value > 0),
      } as Panel,
    ].filter((p) => p.points.length > 0)

    return {
      rows,
      totalRows: totalRows > rolls.length ? totalRows : undefined,
      analysis: {
        headline: rows.length
          ? off.length
            ? `${off.length} of ${rows.length} ${rows.length === 1 ? 'roll does' : 'rolls do'} not add up: ${Math.abs(unaccounted)} unaccounted.`
            : `Every one of the ${rows.length} ${rows.length === 1 ? 'roll adds' : 'rolls add'} up: each metre issued is laid, lost with a reason, back in a store or still on the floor.`
          : 'No roll kept tracked on the floor has been issued yet.',
        kpis: [
          { label: 'Rolls', value: rows.length, format: 'integer', basis: 'issued to the floor' },
          { label: 'Issued', value: rows.length ? issued : null, format: 'qty', basis: 'metres sent from the stores' },
          { label: 'Unaccounted', value: rows.length ? unaccounted : null, format: 'qty', basis: 'must be nought on a finished roll', tone: Math.abs(unaccounted) > 0.0005 ? 'warn' : 'good' },
          { label: 'Fabric a piece', value: perPiece, format: 'qty', basis: '(laid + damaged) ÷ pieces cut, on these lays' },
        ],
        panels,
        insights: off.slice(0, 5).map((r) => `${r.roll}: ${r.unaccounted} ${r.uom} unaccounted.`),
        caveats: [
          'Short at count-in is the sender’s or the supplier’s, never the cutter’s; short on a lay or at return is against whoever held the roll.',
          'A lay undone gives its metres back to the roll: it is left out here.',
          'Only rolls of a category kept tracked after issue are here. Others go empty at the issue, as before.',
        ],
      },
    }
  },
}

/** Fabric on the floor (docs/16 §9): each roll metre by metre, and each lay's fabric a piece against its BOM. */
export const rollReconciliation = withSections(
  {
    id: 'roll-reconciliation',
    module: 'production',
    title: 'Roll Reconciliation',
    description:
      'Fabric on the floor: each roll issued, metre by metre, with anything unaccounted; and each lay’s fabric a piece against what its BOM allows.',
  },
  [
    { key: 'rolls', label: 'Rolls', report: rolls },
    { key: 'consumption', label: 'Consumption against BOM', report: fabricConsumption },
  ],
)
