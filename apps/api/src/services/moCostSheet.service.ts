import { Prisma, type PrismaClient } from '@prisma/client'
import { AppError } from '../middleware/errorHandler'
import { isFabricCategory } from '../lib/fabric'
import { bomByColour, linesForColour } from '../lib/bomColours'

/**
 * An MO's cost sheet (docs/15 §8.1 decision 1; Job Work Out Phase 5): the BOM
 * against what it actually cost, heading by heading — fabric, trims and other
 * material, each process done outside, and in-house work — with the
 * difference in rupees and as a percentage of the BOM.
 *
 * Finished goods stay at the BOM cost; this sheet is where the difference shows.
 *
 * Actual = material issued on the MO's requisitions at its stock value (less
 * what came back), plus the Production Floor's job work charges on the MO.
 * A Job Work Out (store) charge is never added: it is already in the stock
 * value of the material issued (R46). In-house work has no actual in the ERP
 * (wages are paid outside it), so its row shows the BOM only.
 *
 * A customer's material (customer-supplied BOM lines; a job-work MO's own
 * material at ₹0) is on neither side. An MO with a floor charge for a process
 * its BOM has no line for is flagged.
 */

type Db = PrismaClient | Prisma.TransactionClient

const round2 = (n: number) => Math.round(n * 100) / 100

export type CostRow = {
  key: string
  heading: string
  kind: 'FABRIC' | 'TRIMS' | 'JOB_WORK' | 'IN_HOUSE'
  bom: number
  /** Null where the ERP records no actual (in-house work). */
  actual: number | null
  difference: number | null
  differencePct: number | null
  /** Charges still waiting for a rate, counted at nothing. */
  waitingForRate?: number
}

const norm = (s: string) => s.trim().toLowerCase()

export async function moCostSheet(db: Db, moId: string) {
  const mo = await db.manufacturingOrder.findUnique({
    where: { id: moId },
    select: {
      id: true,
      moNumber: true,
      isJobWork: true,
      lines: {
        select: {
          id: true,
          styleId: true,
          color: true,
          totalQty: true,
          style: { select: { code: true } },
          bom: { select: { id: true, status: true } },
        },
      },
    },
  })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  const pieces = mo.lines.reduce((t, l) => t + l.totalQty, 0)

  // ── The BOM side: each line's own BOM once approved, else the approved one of its style and colour.
  const bomPick = {
    id: true,
    version: true,
    style: { select: { code: true } },
    color: true,
    // Each line's colours: a colour's materials are the BOM's common lines and its own (21 Dec 2026).
    lines: { select: { totalCost: true, customerSupplied: true, colors: true, componentItem: { select: { category: { select: { name: true, parent: { select: { name: true } } } } } } } },
    costLines: { select: { kind: true, name: true, amount: true, basis: true, value: true, departmentId: true, department: { select: { name: true } } } },
  } as const
  const boms: Array<{ qty: number; label: string; colour: string; bom: Prisma.BOMGetPayload<{ select: typeof bomPick }> | null }> = []
  for (const l of mo.lines) {
    const bom =
      l.bom && l.bom.status !== 'DRAFT'
        ? await db.bOM.findUnique({ where: { id: l.bom.id }, select: bomPick })
        : await db.bOM.findFirst({
            where: { styleId: l.styleId, status: 'APPROVED', OR: [{ color: l.color }, { colors: { has: l.color } }, { color: null }] },
            orderBy: [{ color: { sort: 'asc', nulls: 'last' } }, { createdAt: 'desc' }],
            select: bomPick,
          })
    boms.push({ qty: l.totalQty, label: `${l.style.code} ${l.color}`.trim(), colour: l.color, bom })
  }
  const noBom = boms.filter((b) => !b.bom).map((b) => b.label)

  // The processes done outside: the MO steps run by an outside unit, and the floor's orders.
  const [steps, charges] = await Promise.all([
    db.mOStep.findMany({ where: { moId, execution: 'OUTSOURCED' }, select: { operationId: true, departmentId: true, operation: { select: { id: true, name: true } } } }),
    db.jobWorkCharge.findMany({
      where: { waived: false, order: { moId, source: 'FLOOR' } },
      select: { amount: true, rate: true, order: { select: { operationId: true, operation: { select: { id: true, name: true, departmentId: true } }, step: { select: { operationId: true, departmentId: true, name: true } } } } },
    }),
  ])

  type Head = { key: string; heading: string; kind: CostRow['kind']; bom: number; actual: number | null; waitingForRate: number; departmentIds: Set<string>; names: Set<string> }
  const heads = new Map<string, Head>()
  const head = (key: string, heading: string, kind: CostRow['kind']) => {
    if (!heads.has(key)) heads.set(key, { key, heading, kind, bom: 0, actual: kind === 'IN_HOUSE' ? null : 0, waitingForRate: 0, departmentIds: new Set(), names: new Set() })
    return heads.get(key)!
  }
  head('FABRIC', 'Fabric', 'FABRIC')
  head('TRIMS', 'Trims and other material', 'TRIMS')

  // A process's heading: its name, and the department it works in, so a BOM line finds it by either.
  const processHead = (op: { id: string; name: string } | null, departmentId: string | null, fallbackName: string) => {
    const h = head(`JW:${op?.id ?? norm(fallbackName)}`, `Job work: ${op?.name ?? fallbackName}`, 'JOB_WORK')
    if (departmentId) h.departmentIds.add(departmentId)
    h.names.add(norm(op?.name ?? fallbackName))
    return h
  }
  for (const s of steps) processHead(s.operation, s.departmentId, s.operation.name)

  for (const b of boms) {
    if (!b.bom) continue
    // This line's colour's materials only: a Sky Blue line is costed on the sky blue fabric.
    const mine = linesForColour(b.bom.lines, b.colour)
    for (const l of mine) {
      if (l.customerSupplied) continue
      const h = isFabricCategory(l.componentItem.category) ? heads.get('FABRIC')! : heads.get('TRIMS')!
      h.bom += Number(l.totalCost ?? 0) * b.qty
    }
    // A colour-wise BOM's percentage overhead is of this colour's own material, labour and job work, as
    // its cost per colour is worked out (bom.service costBom); its stored amount is its first colour's.
    const colourWise = bomByColour(b.bom.lines)
    const base = round2(
      mine.reduce((t, l) => t + Number(l.totalCost ?? 0), 0) +
        b.bom.costLines.filter((c) => c.kind !== 'OVERHEAD').reduce((t, c) => t + Number(c.amount), 0),
    )
    for (const c of b.bom.costLines) {
      const each = colourWise && c.kind === 'OVERHEAD' && c.basis === 'PERCENT' ? round2((base * Number(c.value)) / 100) : Number(c.amount)
      const amount = each * b.qty
      // A job work line, or a labour line of an outside process's department or
      // named as it is (BOMs before job work had its own lines): that process's heading.
      const jw =
        c.kind === 'LABOUR' || c.kind === 'JOB_WORK'
          ? [...heads.values()].find((h) => h.kind === 'JOB_WORK' && ((c.departmentId && h.departmentIds.has(c.departmentId)) || h.names.has(norm(c.name))))
          : undefined
      if (jw) jw.bom += amount
      // Job work for a process this MO's route does not name: a heading of its own.
      else if (c.kind === 'JOB_WORK') processHead(null, c.departmentId, c.name).bom += amount
      else head(c.kind === 'OVERHEAD' ? 'OVERHEAD' : 'IN_HOUSE', c.kind === 'OVERHEAD' ? 'Overheads' : 'In-house work', 'IN_HOUSE').bom += amount
    }
  }

  // ── The actual side: material issued, by item.
  const issued = await db.$queryRaw<Array<{ itemId: string; value: number }>>`
    SELECT s."itemId", SUM((s."outQty" - s."inQty") * COALESCE(s."unitRate", 0))::float8 AS value
    FROM ld_erp.stock_ledger s
    JOIN ld_erp.material_requisitions mr ON mr.id = s."referenceId"
    WHERE s."referenceType" IN ('MATERIAL_REQUISITION', 'MR_RETURN', 'MR_RETURN_CANCELLED') AND mr."moId" = ${moId}
    GROUP BY s."itemId"`
  if (issued.length) {
    const items = await db.item.findMany({ where: { id: { in: issued.map((r) => r.itemId) } }, select: { id: true, category: { select: { name: true, parent: { select: { name: true } } } } } })
    const fabric = new Set(items.filter((i) => isFabricCategory(i.category)).map((i) => i.id))
    for (const r of issued) {
      const h = heads.get(fabric.has(r.itemId) ? 'FABRIC' : 'TRIMS')!
      h.actual = (h.actual ?? 0) + Number(r.value)
    }
  }

  // …and the floor's job work charges, by process (never a store order's: R46).
  const unmatched = new Map<string, number>()
  for (const c of charges) {
    const op = c.order.operation
    const h = processHead(op ? { id: op.id, name: op.name } : null, op?.departmentId ?? c.order.step?.departmentId ?? null, c.order.step?.name ?? 'Outside work')
    if (c.amount == null) h.waitingForRate++
    else h.actual = (h.actual ?? 0) + Number(c.amount)
  }
  // A charge for a process the BOM has no line for is flagged (§8.1 decision 1).
  for (const h of heads.values()) if (h.kind === 'JOB_WORK' && h.bom === 0 && (h.actual ?? 0) > 0) unmatched.set(h.heading.replace(/^Job work: /, ''), round2(h.actual ?? 0))

  const order: CostRow['kind'][] = ['FABRIC', 'TRIMS', 'JOB_WORK', 'IN_HOUSE']
  const rows: CostRow[] = [...heads.values()]
    .filter((h) => h.bom !== 0 || (h.actual ?? 0) !== 0 || h.waitingForRate > 0 || h.kind === 'FABRIC' || h.kind === 'TRIMS')
    .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.heading.localeCompare(b.heading))
    .map((h) => {
      const bom = round2(h.bom)
      const actual = h.actual == null ? null : round2(h.actual)
      const difference = actual == null ? null : round2(actual - bom)
      return {
        key: h.key,
        heading: h.heading,
        kind: h.kind,
        bom,
        actual,
        difference,
        differencePct: difference == null || bom === 0 ? null : round2((difference / bom) * 100),
        ...(h.waitingForRate ? { waitingForRate: h.waitingForRate } : {}),
      }
    })

  const sum = (f: (r: CostRow) => number | null) => round2(rows.reduce((t, r) => t + (f(r) ?? 0), 0))
  // The totals compare like with like: rows with an actual on both sides.
  const measured = rows.filter((r) => r.actual != null)
  const bomTotal = sum((r) => r.bom)
  const bomMeasured = round2(measured.reduce((t, r) => t + r.bom, 0))
  const actualTotal = round2(measured.reduce((t, r) => t + (r.actual ?? 0), 0))
  return {
    mo: { id: mo.id, moNumber: mo.moNumber, isJobWork: mo.isJobWork },
    pieces,
    rows,
    totals: {
      bom: bomTotal,
      /** The BOM of the headings that have an actual (all but in-house work and overheads). */
      bomMeasured,
      actual: actualTotal,
      difference: round2(actualTotal - bomMeasured),
      differencePct: bomMeasured === 0 ? null : round2(((actualTotal - bomMeasured) / bomMeasured) * 100),
      bomPerPiece: pieces ? round2(bomTotal / pieces) : null,
      actualPerPiece: pieces ? round2(actualTotal / pieces) : null,
    },
    flags: [
      ...[...unmatched.entries()].map(([process, amount]) => `${process}: ₹${amount.toLocaleString('en-IN')} charged on the floor, and the BOM has no line for it.`),
      ...(noBom.length ? [`No approved BOM for ${noBom.join(', ')}: their BOM side is empty.`] : []),
      ...rows.filter((r) => r.waitingForRate).map((r) => `${r.heading}: ${r.waitingForRate} ${r.waitingForRate === 1 ? 'charge waits' : 'charges wait'} for a rate, counted at nothing until it is set.`),
    ],
  }
}
