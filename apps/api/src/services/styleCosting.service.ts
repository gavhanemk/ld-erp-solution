import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { bomColourless, bomColoursOf, bomCovers } from '../lib/bomColours'
import { cuttingByMo, jobWorkByMo, materialFlowByMo, materialIssuedByMo, materialIssuedByMoItem, materialIssuedByMoKind } from '../lib/moCost'
import { stepFigures } from './floor.service'
import { qtyPlaces, type WhyPart } from '@ld-erp/shared'
import { ITEM_SHADE } from '../lib/fabric'
import { materialPlan } from './manufacturing.service'

/**
 * Production → Style Costing (12 Dec 2026, the owner): one style's costing in
 * one place. Read from the BOMs as they are — nothing is copied or worked out
 * twice. Step 1: the approved costing of each colour, and every version's.
 */

const num = (v: unknown) => (v == null ? null : Number(v))

/**
 * Fabric, trims or packing, as lib/moCost's materialIssuedByMoKind sorts what
 * was issued: a Fabric category; a Packing category or an item kept as packing
 * material; else trims (thread, buttons, labels, interlining).
 */
function materialKind(i: { type: string; category: { name: string; parent: { name: string } | null } | null }) {
  const names = [i.category?.name ?? '', i.category?.parent?.name ?? '']
  if (names.some((n) => /fabric/i.test(n))) return 'FABRIC'
  if (names.some((n) => /pack/i.test(n)) || i.type === 'PACKING_MATERIAL') return 'PACKING'
  return 'TRIMS'
}
const round2 = (n: number) => Math.round(n * 100) / 100
const round3 = (n: number) => Math.round(n * 1000) / 1000

/** The styles that can be costed: in production, with at least one BOM; matched by code or name. */
export async function costingStyles(q: string) {
  const words = q.trim()
  const styles = await prisma.style.findMany({
    where: {
      stage: 'PRODUCTION',
      boms: { some: {} },
      ...(words ? { OR: [{ code: { contains: words, mode: 'insensitive' } }, { name: { contains: words, mode: 'insensitive' } }] } : {}),
    },
    select: { id: true, code: true, name: true, colors: true, brand: { select: { name: true } }, _count: { select: { boms: true } } },
    orderBy: { code: 'asc' },
    take: 300,
  })
  return styles.map((s) => ({ id: s.id, code: s.code, name: s.name, colours: s.colors, brand: s.brand?.name ?? null, boms: s._count.boms }))
}

/** One style's costing: each colour's approved BOM and every version's figures, then its MOs. */
export async function styleCosting(styleId: string, colour?: string | null) {
  const boms = await styleBomCosting(styleId, colour)
  return { ...(await styleOrders(styleId, boms.style.code, colour?.trim() || null)), ...boms }
}

/** A style's BOMs: each colour's approved one now, and every version's figures. */
export async function styleBomCosting(styleId: string, colour?: string | null) {
  const style = await prisma.style.findUnique({
    where: { id: styleId },
    select: {
      id: true,
      code: true,
      name: true,
      category: true,
      colors: true,
      stage: true,
      brand: { select: { name: true } },
      sizeGroup: { select: { name: true } },
    },
  })
  if (!style) throw new AppError('Style not found', 404, 'NOT_FOUND')

  const boms = await prisma.bOM.findMany({
    where: { styleId },
    select: {
      id: true,
      version: true,
      color: true,
      colors: true,
      status: true,
      totalCost: true,
      labourCost: true,
      jobWorkCost: true,
      overheadCost: true,
      costPerPiece: true,
      sellingPrice: true,
      marginPercent: true,
      createdAt: true,
      approvedAt: true,
      approvedBy: { select: { name: true } },
      copiedFrom: { select: { version: true } },
      baseSize: { select: { code: true } },
      _count: { select: { lines: true } },
    },
    orderBy: [{ createdAt: 'asc' }],
  })

  const figures = (b: (typeof boms)[number]) => {
    const material = num(b.totalCost) ?? 0
    const labour = num(b.labourCost) ?? 0
    const jobWork = num(b.jobWorkCost) ?? 0
    const overhead = num(b.overheadCost) ?? 0
    const cost = num(b.costPerPiece) ?? round2(material + labour + jobWork + overhead)
    const price = num(b.sellingPrice)
    return { material, labour, jobWork, overhead, cost, price, margin: price && price > 0 ? round2(((price - cost) / price) * 100) : null }
  }

  const wanted = colour?.trim() || null
  const shown = wanted ? boms.filter((b) => bomCovers(b, wanted) || bomColourless(b)) : boms

  // Each colour of the style, with the BOM approved for it now (else "all colours"), and any draft on the way.
  const colours = (wanted ? [wanted] : style.colors.length ? style.colors : ['']).map((c) => {
    const forColour = (b: (typeof boms)[number]) => (c ? bomCovers(b, c) : bomColourless(b))
    const approved =
      [...boms].reverse().find((b) => b.status === 'APPROVED' && forColour(b)) ??
      (c ? [...boms].reverse().find((b) => b.status === 'APPROVED' && bomColourless(b)) : undefined)
    const draft = [...boms].reverse().find((b) => b.status === 'DRAFT' && forColour(b))
    return {
      colour: c || null,
      bom: approved
        ? {
            id: approved.id,
            version: approved.version,
            forAllColours: bomColourless(approved),
            components: approved._count.lines,
            baseSize: approved.baseSize?.code ?? null,
            approvedAt: approved.approvedAt,
            approvedBy: approved.approvedBy?.name ?? null,
            ...figures(approved),
          }
        : null,
      draft: draft ? { id: draft.id, version: draft.version } : null,
    }
  })

  // Every version, oldest first, with what its cost per piece moved by from the one before for the same colours.
  const versions = shown.map((b, i) => {
    const f = figures(b)
    const cols = bomColoursOf(b)
    const before = [...shown.slice(0, i)].reverse().find((p) => (cols.length ? bomColoursOf(p).some((c) => cols.includes(c)) : bomColourless(p)))
    const prev = before ? figures(before) : null
    return {
      id: b.id,
      version: b.version,
      colours: cols,
      status: b.status,
      createdAt: b.createdAt,
      approvedAt: b.approvedAt,
      approvedBy: b.approvedBy?.name ?? null,
      copiedFrom: b.copiedFrom?.version ?? null,
      ...f,
      previousVersion: before?.version ?? null,
      costChange: prev ? round2(f.cost - prev.cost) : null,
    }
  })

  return {
    style: {
      id: style.id,
      code: style.code,
      name: style.name,
      garment: style.category,
      brand: style.brand?.name ?? null,
      sizeRun: style.sizeGroup?.name ?? null,
      colours: style.colors,
    },
    colours,
    versions,
  }
}

/**
 * Step 2: the style's manufacturing orders — who each is for, its colours,
 * pieces planned and made, and its estimated cost (pieces planned × the cost
 * per piece of the BOM version each line is made to) — and the same summed
 * by customer. Made is what came into finished goods against the MO, less
 * cancelled receipts. Read as it is; nothing stored.
 */
async function styleOrders(
  styleId: string,
  styleCode: string,
  colour: string | null,
  opts: {
    keep?: (o: { customerId: string | null; customer: string; date: Date; moNumber: string; soNumber: string | null }) => boolean
    /** For the sales, where they are kept apart from the MOs: given the MOs kept, so an MO asked for keeps only its order. */
    keepSale?: (r: SaleKeep, orders: Array<{ soId: string | null }>) => boolean
    materials?: boolean
    /** False: no sales read (the register shows none). */
    sales?: boolean
  } = {},
) {
  const ck = (c: string | null | undefined) => (c ?? '').trim().toLowerCase()
  const lines = await prisma.mOLine.findMany({
    where: { styleId },
    select: {
      id: true,
      color: true,
      totalQty: true,
      bom: {
        select: {
          version: true,
          costPerPiece: true,
          totalCost: true,
          labourCost: true,
          jobWorkCost: true,
          overheadCost: true,
          // The BOM's labour, process by process: the rate for an in-house step with none of its own.
          costLines: { where: { kind: 'LABOUR' }, select: { departmentId: true, amount: true } },
          // Its materials' cost a piece, to estimate fabric, trims and packing apart.
          lines: { select: { componentItemId: true, unitCost: true, totalCost: true, componentItem: { select: { type: true, category: { select: { name: true, parent: { select: { name: true } } } } } } } },
        },
      },
      mo: {
        select: {
          id: true,
          moNumber: true,
          status: true,
          createdAt: true,
          purpose: true,
          isJobWork: true,
          customer: { select: { id: true, name: true } },
          so: { select: { id: true, soNumber: true, customer: { select: { id: true, name: true } } } },
          steps: {
            select: {
              id: true,
              sequence: true,
              kind: true,
              isQcStep: true,
              skippedAt: true,
              name: true,
              execution: true,
              ratePerPiece: true,
              departmentId: true,
              contractor: { select: { ratePerPiece: true } },
            },
          },
        },
      },
    },
  })
  const kept = colour ? lines.filter((l) => ck(l.color) === ck(colour)) : lines
  const moIds = [...new Set(kept.map((l) => l.mo.id))]
  // What each MO actually cost so far (lib/moCost, as the WIP report counts
  // it), material by kind, job work, and its pieces in all, to share an MO
  // making other styles too.
  const [issued, byKind, jobWork, allLines] = await Promise.all([
    materialIssuedByMo(prisma as never, moIds),
    materialIssuedByMoKind(prisma as never, moIds),
    jobWorkByMo(prisma as never, moIds),
    moIds.length ? prisma.mOLine.groupBy({ by: ['moId'], where: { moId: { in: moIds } }, _sum: { totalQty: true } }) : Promise.resolve([]),
  ])
  const receipts = moIds.length
    ? await prisma.finishedGoodsReceiptLine.findMany({
        where: { item: { styleId }, receipt: { moId: { in: moIds }, cancelledAt: null } },
        select: { qty: true, grade: true, item: { select: { color: true } }, receipt: { select: { moId: true } } },
      })
    : []

  // The production floor, line by line (this style's own pieces): what each
  // step has done, and what was damaged, rejected, set aside as B-grade or
  // scrapped there. A few lines at a time: each reads the order's entries.
  const floorOf = new Map<string, Awaited<ReturnType<typeof stepFigures>>>()
  const withSteps = kept.filter((l) => l.mo.steps.length)
  for (let i = 0; i < withSteps.length; i += 5) {
    const part = withSteps.slice(i, i + 5)
    const figs = await Promise.all(part.map((l) => stepFigures(prisma, l.mo.id, l.mo.steps, Number(l.totalQty), l.id)))
    part.forEach((l, j) => floorOf.set(l.id, figs[j]))
  }

  type Row = {
    id: string
    moNumber: string
    status: string
    date: Date
    soId: string | null
    soNumber: string | null
    customerId: string | null
    customer: string
    jobWork: boolean
    colours: string[]
    versions: string[]
    planned: number
    /** Pieces cut on the production floor (none on an MO not run step by step there). */
    cut: number
    made: number
    madeB: number
    estimate: number
    /** The estimate's parts: the BOM's material (and its fabric, trims and packing), labour and overhead for the pieces planned. */
    estMaterial: number
    estFabric: number
    estTrims: number
    estPacking: number
    estLabour: number
    /** The BOM's job work (outside processes) for the pieces planned. */
    estJobWork: number
    estOverhead: number
    costed: boolean
    /** This style's share of the MO's pieces (1 when the MO makes only it). */
    share: number
    actualMaterial: number
    /** The material issued, by kind: they add up to actualMaterial. */
    fabric: number
    trims: number
    packing: number
    /** Pieces done at each in-house step × its rate; the BOM's labour × pieces made where the floor recorded nothing. */
    labour: number
    labourBasis: 'FLOOR' | 'BOM' | 'NONE'
    /** In-house steps that did pieces but have no rate anywhere: their work is not in the labour. */
    unrated: string[]
    /** The BOM's overhead × pieces made: no overhead is recorded against an MO. */
    overhead: number
    jobWorkBilled: number
    /** Labour and overhead together, as Estimated vs actual has shown them. */
    labourOverhead: number
    actual: number
    /** Pieces found damaged or rejected at a step (some later reworked), set aside as B-grade, and scrapped. */
    damaged: number
    rejected: number
    bGradeFloor: number
    scrapped: number
    /** Those pieces at the BOM cost per piece of the line's version. */
    damagedValue: number
    rejectedValue: number
    scrappedValue: number
    /**
     * The material difference (actual − estimated), in two parts: Quantity —
     * more or less used than the plan, at the BOM's rate; Rate — what was
     * issued, at a price other than the BOM's. Set where the plan was read.
     */
    matQtyVar: number
    matRateVar: number
    /** The material estimate came from the plan, size by size: its difference splits into quantity and price. */
    sizeWise: boolean
  }
  const byMo = new Map<string, Row>()
  // Per MO, the BOM's labour and overhead per piece planned: for labour and overhead on the pieces made.
  const perPiece = new Map<string, { labour: number; overhead: number; qty: number }>()
  for (const l of kept) {
    const mo = l.mo
    const who = mo.so?.customer ?? mo.customer ?? null
    const row =
      byMo.get(mo.id) ??
      ({
        id: mo.id,
        moNumber: mo.moNumber,
        status: mo.status,
        date: mo.createdAt,
        soId: mo.so?.id ?? null,
        soNumber: mo.so?.soNumber ?? null,
        customerId: who?.id ?? null,
        customer: who?.name ?? (mo.purpose === 'SAMPLE' ? 'Samples' : 'Stock'),
        jobWork: mo.isJobWork,
        colours: [],
        versions: [],
        planned: 0,
        cut: 0,
        made: 0,
        madeB: 0,
        estimate: 0,
        estMaterial: 0,
        estFabric: 0,
        estTrims: 0,
        estPacking: 0,
        estLabour: 0,
        estJobWork: 0,
        estOverhead: 0,
        costed: true,
        share: 1,
        actualMaterial: 0,
        fabric: 0,
        trims: 0,
        packing: 0,
        labour: 0,
        labourBasis: 'NONE',
        unrated: [],
        overhead: 0,
        jobWorkBilled: 0,
        labourOverhead: 0,
        actual: 0,
        damaged: 0,
        rejected: 0,
        bGradeFloor: 0,
        scrapped: 0,
        damagedValue: 0,
        rejectedValue: 0,
        scrappedValue: 0,
        matQtyVar: 0,
        matRateVar: 0,
        sizeWise: false,
      } satisfies Row)
    if (l.color && !row.colours.includes(l.color)) row.colours.push(l.color)
    if (l.bom && !row.versions.includes(l.bom.version)) row.versions.push(l.bom.version)
    const qty = Number(l.totalQty)
    row.planned += qty
    if (l.bom?.costPerPiece != null) row.estimate += qty * Number(l.bom.costPerPiece)
    else row.costed = false
    const labourPc = Number(l.bom?.labourCost ?? 0)
    const overheadPc = Number(l.bom?.overheadCost ?? 0)
    row.estMaterial += qty * Number(l.bom?.totalCost ?? 0)
    for (const bl of l.bom?.lines ?? []) {
      const k = materialKind(bl.componentItem)
      const v = qty * Number(bl.totalCost ?? 0)
      if (k === 'FABRIC') row.estFabric += v
      else if (k === 'PACKING') row.estPacking += v
      else row.estTrims += v
    }
    row.estLabour += qty * labourPc
    row.estJobWork += qty * Number(l.bom?.jobWorkCost ?? 0)
    row.estOverhead += qty * overheadPc
    const pp = perPiece.get(mo.id) ?? { labour: 0, overhead: 0, qty: 0 }
    pp.labour += qty * labourPc
    pp.overhead += qty * overheadPc
    pp.qty += qty
    perPiece.set(mo.id, pp)

    // The floor: pieces done step by step, and the losses on the way.
    const figs = floorOf.get(l.id) ?? []
    const bomRate = new Map((l.bom?.costLines ?? []).filter((c) => c.departmentId).map((c) => [c.departmentId as string, Number(c.amount)]))
    const costPc = Number(l.bom?.costPerPiece ?? 0)
    for (const f of figs) {
      const step = mo.steps.find((x) => x.id === f.stepId)
      if (!step) continue
      if (step.kind === 'CUTTING') row.cut += f.received
      row.damaged += f.damaged
      row.rejected += f.rejected
      row.bGradeFloor += f.bGrade
      row.scrapped += f.scrapped
      row.damagedValue += f.damaged * costPc
      row.rejectedValue += f.rejected * costPc
      row.scrappedValue += f.scrapped * costPc
      // An outsourced step's work is the job worker's charge, not our labour.
      if (step.execution !== 'IN_HOUSE' || f.completed <= 0) continue
      const rate = Number(step.ratePerPiece ?? 0) || Number(step.contractor?.ratePerPiece ?? 0) || bomRate.get(step.departmentId) || 0
      if (rate > 0) {
        row.labour += f.completed * rate
        row.labourBasis = 'FLOOR'
      } else if (!row.unrated.includes(step.name)) row.unrated.push(step.name)
    }
    byMo.set(mo.id, row)
  }
  for (const r of receipts) {
    const row = r.receipt.moId ? byMo.get(r.receipt.moId) : undefined
    if (!row || (colour && ck(r.item.color) !== ck(colour))) continue
    if (r.grade === 'B') row.madeB += Number(r.qty)
    else row.made += Number(r.qty)
  }
  for (const row of byMo.values()) {
    const all = Number(allLines.find((a) => a.moId === row.id)?._sum.totalQty ?? 0)
    row.share = all > 0 ? Math.min(1, row.planned / all) : 1
    row.actualMaterial = round2(Number(issued.find((x) => x.moId === row.id)?.value ?? 0) * row.share)
    const kind = (k: string) => round2(Number(byKind.find((x) => x.moId === row.id && x.kind === k)?.value ?? 0) * row.share)
    row.fabric = kind('FABRIC')
    row.trims = kind('TRIMS')
    row.packing = kind('PACKING')
    row.jobWorkBilled = round2(Number(jobWork.find((x) => x.moId === row.id)?.value ?? 0) * row.share)
    const pp = perPiece.get(row.id) ?? { labour: 0, overhead: 0, qty: 0 }
    const madeAll = row.made + row.madeB
    // Nothing recorded on the floor for this MO: the BOM's labour for the pieces made.
    if (row.labourBasis === 'NONE' && madeAll > 0 && pp.qty > 0 && pp.labour > 0) {
      row.labour = (pp.labour / pp.qty) * madeAll
      row.labourBasis = 'BOM'
    }
    row.overhead = pp.qty > 0 ? (pp.overhead / pp.qty) * madeAll : 0
    for (const k of ['labour', 'overhead', 'estMaterial', 'estFabric', 'estTrims', 'estPacking', 'estLabour', 'estJobWork', 'estOverhead', 'damagedValue', 'rejectedValue', 'scrappedValue'] as const) row[k] = round2(row[k])
    row.labourOverhead = round2(row.labour + row.overhead)
    row.actual = round2(row.actualMaterial + row.jobWorkBilled + row.labour + row.overhead)
  }
  const orders = [...byMo.values()]
    .map((r) => ({ ...r, estimate: round2(r.estimate) }))
    .filter((r) => !opts.keep || opts.keep(r))
    .sort((a, b) => b.date.getTime() - a.date.getTime())

  // The material estimate from the plan (15 Dec 2026, the owner: "we issue as
  // per the BOM"): the BOM's quantities size by size, as the plan and the issue
  // take them, at the BOM's rates — not one base-size cost a piece × pieces, so
  // the sizes ordered never show as a difference. And the difference split in
  // two: quantity (used more or less than the plan) and rate (issued at a
  // price other than the BOM's).
  const materials = opts.materials === false ? [] : await styleMaterials(styleCode, orders)
  if (materials.length) {
    const rateOf = new Map<string, number>()
    for (const l of kept) for (const bl of l.bom?.lines ?? []) {
      const key = `${l.mo.id}|${bl.componentItemId}`
      if (!rateOf.has(key)) rateOf.set(key, Number(bl.unitCost ?? 0))
    }
    for (const o of orders) {
      const mine = materials.filter((m) => m.moId === o.id)
      if (!mine.some((m) => m.planned > 0)) continue
      let fabric = 0
      let trims = 0
      let packing = 0
      let qtyVar = 0
      let rateVar = 0
      for (const m of mine) {
        const rate = rateOf.get(`${o.id}|${m.item.id}`) ?? 0
        const est = m.planned * rate
        const kind = materialKind({ type: m.item.type, category: { name: m.item.category, parent: null } })
        if (kind === 'FABRIC') fabric += est
        else if (kind === 'PACKING') packing += est
        else trims += est
        if (rate > 0) {
          const issueRate = m.issued > 0.0005 ? m.value / m.issued : rate
          qtyVar += (m.issued - m.planned) * rate
          rateVar += m.issued * (issueRate - rate)
        } else qtyVar += m.value // Not priced on the BOM: all of it more than planned.
      }
      o.estFabric = round2(fabric)
      o.estTrims = round2(trims)
      o.estPacking = round2(packing)
      o.estMaterial = round2(fabric + trims + packing)
      o.estimate = round2(o.estMaterial + o.estLabour + o.estJobWork + o.estOverhead)
      o.matQtyVar = round2(qtyVar)
      o.matRateVar = round2(rateVar)
      o.sizeWise = true
    }
  }

  // The same, summed by customer (stock and samples as their own rows).
  const byCustomer = new Map<string, { key: string; customer: string; orders: number; planned: number; made: number; estimate: number }>()
  for (const o of orders) {
    const key = o.customerId ?? o.customer
    const c = byCustomer.get(key) ?? { key, customer: o.customer, orders: 0, planned: 0, made: 0, estimate: 0 }
    c.orders += 1
    c.planned += o.planned
    c.made += o.made + o.madeB
    c.estimate = round2(c.estimate + o.estimate)
    byCustomer.set(key, c)
  }
  return {
    orders,
    customers: [...byCustomer.values()].sort((a, b) => b.planned - a.planned),
    materials,
    sales: opts.sales === false ? [] : await styleSales(styleId, colour, opts.keepSale ? (r) => opts.keepSale!(r, orders) : opts.keep),
  }
}

/**
 * The style's sales, sales order by sales order: pieces and value ordered
 * (rate less the line's discount, before GST, as an invoice's taxable value
 * is), and what has been invoiced against it, less credit notes. Invoices
 * raised without a sales order are one row of their own. Cancelled orders,
 * invoices and notes are left out.
 */
/** What a sales row is filtered by. */
type SaleKeep = { soId: string | null; customerId: string | null; customer: string; date: Date; moNumber: string; soNumber: string | null }

async function styleSales(styleId: string, colour: string | null, keep?: (o: SaleKeep) => boolean) {
  const ck = (c: string | null | undefined) => (c ?? '').trim().toLowerCase()
  const colourOk = (itemColour: string | null | undefined, lineColour?: string | null) => !colour || ck(itemColour ?? lineColour) === ck(colour)
  const [soLines, invLines, noteLines] = await Promise.all([
    prisma.salesOrderLine.findMany({
      where: { item: { styleId }, so: { status: { not: 'CANCELLED' } } },
      select: {
        soId: true,
        color: true,
        totalQty: true,
        unitPrice: true,
        discount: true,
        item: { select: { color: true } },
        so: { select: { soNumber: true, orderDate: true, status: true, isJobWork: true, customer: { select: { id: true, name: true } } } },
      },
    }),
    prisma.salesInvoiceLine.findMany({
      where: { item: { styleId }, invoice: { status: { not: 'CANCELLED' }, cancelledAt: null } },
      select: {
        id: true,
        qty: true,
        taxableValue: true,
        item: { select: { color: true } },
        soLine: { select: { soId: true } },
        invoice: { select: { soId: true, invoiceDate: true, customer: { select: { id: true, name: true } } } },
      },
    }),
    prisma.creditNoteLine.findMany({
      where: { item: { styleId }, note: { status: { not: 'CANCELLED' }, cancelledAt: null } },
      select: { qty: true, taxableValue: true, item: { select: { color: true } }, invoiceLine: { select: { id: true } } },
    }),
  ])
  type SaleRow = {
    soId: string | null
    soNumber: string | null
    date: Date
    status: string | null
    customerId: string | null
    customer: string
    jobWork: boolean
    ordered: number
    orderValue: number
    invoicedQty: number
    invoiced: number
  }
  const rows = new Map<string, SaleRow>()
  const blank = (key: string, init: Omit<SaleRow, 'ordered' | 'orderValue' | 'invoicedQty' | 'invoiced'>) =>
    rows.get(key) ?? (rows.set(key, { ...init, ordered: 0, orderValue: 0, invoicedQty: 0, invoiced: 0 }), rows.get(key)!)
  for (const l of soLines) {
    if (!colourOk(l.item.color, l.color)) continue
    const r = blank(l.soId, {
      soId: l.soId,
      soNumber: l.so.soNumber,
      date: l.so.orderDate,
      status: l.so.status,
      customerId: l.so.customer.id,
      customer: l.so.customer.name,
      jobWork: l.so.isJobWork,
    })
    const qty = Number(l.totalQty)
    r.ordered += qty
    r.orderValue += qty * Number(l.unitPrice) * (1 - Number(l.discount) / 100)
  }
  // Each invoice line's sales order: its own line's, else the invoice's.
  const soOfLine = new Map<string, string | null>()
  for (const l of invLines) {
    if (!colourOk(l.item.color)) continue
    const soId = l.soLine?.soId ?? l.invoice.soId ?? null
    soOfLine.set(l.id, soId)
    const r = blank(soId ?? 'none', {
      soId,
      soNumber: null,
      date: l.invoice.invoiceDate,
      status: null,
      customerId: soId ? null : l.invoice.customer.id,
      customer: soId ? '' : l.invoice.customer.name,
      jobWork: false,
    })
    r.invoicedQty += Number(l.qty)
    r.invoiced += Number(l.taxableValue)
  }
  for (const n of noteLines) {
    if (!colourOk(n.item.color) || !n.invoiceLine) continue
    const soId = soOfLine.get(n.invoiceLine.id)
    if (soId === undefined) continue
    const r = rows.get(soId ?? 'none')
    if (!r) continue
    r.invoicedQty -= Number(n.qty)
    r.invoiced -= Number(n.taxableValue)
  }
  return [...rows.values()]
    // An order invoiced but with none of this style's lines left (its line taken off) still names its customer.
    .filter((r) => r.soNumber || !r.soId)
    .map((r) => ({ ...r, orderValue: round2(r.orderValue), invoiced: round2(r.invoiced) }))
    .filter((r) => !keep || keep({ soId: r.soId, customerId: r.customerId, customer: r.customer, date: r.date, moNumber: '', soNumber: r.soNumber }))
    .sort((a, b) => b.date.getTime() - a.date.getTime())
}

/** What the Style Costing report asks for: one style or every style made, and the MO filters. */
export interface CostingFilter {
  styleId?: string
  colour?: string
  /** A customer's id; their MOs only. */
  customerId?: string
  /** The day an MO was made between, yyyy-mm-dd, as the day reads in India. */
  from?: string
  to?: string
  /** Part of an MO or SO number. */
  mo?: string
  /** Material use too: each MO's material plan is read, so only when the tab shows it. */
  materials?: boolean
}

/** The day a moment falls on in India (IST, no daylight saving), yyyy-mm-dd. */
const istDay = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10)

/**
 * The Style Costing report (Reports → Production): the same figures as the
 * screen, for one style or for every style with an MO, filtered as the
 * screen filters its MOs. A style none of whose MOs pass is left out.
 */
export async function costingAcrossStyles(f: CostingFilter) {
  const colour = f.colour?.trim() || null
  const ids = f.styleId
    ? [f.styleId]
    : (
        await prisma.mOLine.findMany({
          where: colour ? { color: { equals: colour, mode: 'insensitive' } } : {},
          select: { styleId: true },
          distinct: ['styleId'],
        })
      ).map((l) => l.styleId)
  const styles = await prisma.style.findMany({
    where: { id: { in: ids } },
    select: { id: true, code: true, name: true, brand: { select: { name: true } } },
    orderBy: { code: 'asc' },
  })
  const words = f.mo?.trim().toLowerCase() || ''
  const keep = (o: { customerId: string | null; date: Date; moNumber: string; soNumber: string | null }) =>
    (!f.customerId || o.customerId === f.customerId) &&
    (!f.from || istDay(o.date) >= f.from) &&
    (!f.to || istDay(o.date) <= f.to) &&
    (!words || o.moNumber.toLowerCase().includes(words) || (o.soNumber ?? '').toLowerCase().includes(words))
  const out = []
  for (const st of styles) {
    const r = await styleOrders(st.id, st.code, colour, { keep, materials: f.materials })
    if (r.orders.length) out.push({ style: { id: st.id, code: st.code, name: st.name, brand: st.brand?.name ?? null }, ...r })
  }
  return out
}

/**
 * Step 4: each MO's material, item by item. Planned is the MO's material plan
 * — the one its requisitions are raised from: the BOM by size, after any size
 * jumps — and issued is what the store handed over less what came back from
 * the floor, with its value at stock cost (lib/moCost, as Estimated vs actual
 * counts it). An MO that makes other styles or colours too is shared by
 * pieces planned, as its cost is.
 */
async function styleMaterials(styleCode: string, mos: Array<{ id: string; share: number }>) {
  const ids = mos.map((m) => m.id)
  if (!ids.length) return []
  const issued = await materialIssuedByMoItem(prisma as never, ids)
  // A few orders at a time: each plan reads the BOMs, requisitions and stock.
  const plans: Array<Awaited<ReturnType<typeof materialPlan>>> = []
  for (let i = 0; i < ids.length; i += 5) plans.push(...(await Promise.all(ids.slice(i, i + 5).map((id) => materialPlan(prisma, id)))))

  type Item = { id: string; code: string; name: string; designNo: string | null; color: string | null; uom: string | null; places: number; category: string; type: string }
  type Mat = { moId: string; item: Item; ownership: string; planned: number; extra: number; issued: number; value: number; mine: boolean }
  const out = new Map<string, Mat>()
  for (const [i, plan] of plans.entries()) {
    for (const r of plan.rows) {
      const k = `${ids[i]}|${r.item.id}|${r.ownership}`
      const m = out.get(k) ?? { moId: ids[i], item: r.item, ownership: r.ownership, planned: 0, extra: 0, issued: 0, value: 0, mine: false }
      m.planned += r.required
      m.extra += r.extra
      // This style's material, or extra approved for the MO; a material only another style on it uses is left out.
      if (r.styles.includes(styleCode) || r.extraOnly) m.mine = true
      out.set(k, m)
    }
  }
  // What was issued that the plan never called for: its item as it is now.
  const unplanned = issued.filter((x) => !out.has(`${x.moId}|${x.itemId}|${x.ownership}`))
  const items = unplanned.length
    ? await prisma.item.findMany({
        where: { id: { in: [...new Set(unplanned.map((x) => x.itemId))] } },
        select: { id: true, code: true, name: true, type: true, ...ITEM_SHADE, decimalPlaces: true, uom: { select: { symbol: true, decimalPlaces: true } }, category: { select: { name: true, parent: { select: { name: true } } } } },
      })
    : []
  for (const x of issued) {
    const k = `${x.moId}|${x.itemId}|${x.ownership}`
    let m = out.get(k)
    if (!m) {
      const it = items.find((i) => i.id === x.itemId)
      if (!it) continue
      m = {
        moId: x.moId,
        item: {
          id: it.id,
          code: it.code,
          name: it.name,
          designNo: it.designNo,
          color: it.color,
          uom: it.uom?.symbol ?? null,
          places: qtyPlaces(it),
          category: [it.category?.parent?.name, it.category?.name].filter(Boolean).join(' › '),
          type: it.type,
        },
        ownership: x.ownership,
        planned: 0,
        extra: 0,
        issued: 0,
        value: 0,
        mine: true,
      }
      out.set(k, m)
    }
    m.issued += Number(x.qty)
    m.value += Number(x.value)
  }

  const shareOf = new Map(mos.map((m) => [m.id, m.share]))
  return [...out.values()]
    .filter((m) => m.mine && (m.planned > 0 || m.extra > 0 || Math.abs(m.issued) > 0.0005))
    .map((m) => {
      const share = shareOf.get(m.moId) ?? 1
      return {
        moId: m.moId,
        item: m.item,
        ownership: m.ownership,
        planned: round3(m.planned * share),
        extra: round3(m.extra * share),
        issued: round3(m.issued * share),
        value: round2(m.value * share),
      }
    })
}

/** What the master report is narrowed by: the style (one, or words of its code or name), colour, customer, SO, MO and dates. */
export interface MasterFilter {
  styleId?: string
  /** Words of a style's code or name. */
  styleQuery?: string
  colour?: string
  customerId?: string
  /** Part of an SO number. */
  so?: string
  /** Part of an MO number. */
  mo?: string
  /** The day an MO was made (an SO taken) between, yyyy-mm-dd, as the day reads in India. */
  from?: string
  to?: string
}

/**
 * Why a finished MO cost more or less than its BOM (the owner, 14 Dec 2026:
 * "we issue as per the BOM, so why is actual different?"): the difference
 * in parts that add up to it — material bought at another price (Price),
 * more or less material used (Quantity: wastage, extra issues, returns),
 * labour, job work and overhead. Where the material was not estimated size
 * by size it stays one part (Material). Parts under ₹1 are left out.
 */
function whyDifferent(
  o: { estMaterial: number; estLabour: number; estJobWork: number; estOverhead: number; estimate: number; labour: number; jobWorkBilled: number; overhead: number; matRateVar: number; sizeWise: boolean },
  material: number,
  actual: number,
): Array<{ part: WhyPart; amount: number }> {
  const parts: Array<{ part: WhyPart; amount: number }> = []
  const materialDiff = round2(material - o.estMaterial)
  if (o.sizeWise) {
    const price = round2(o.matRateVar)
    parts.push({ part: 'PRICE', amount: price }, { part: 'QUANTITY', amount: round2(materialDiff - price) })
  } else parts.push({ part: 'MATERIAL', amount: materialDiff })
  parts.push(
    { part: 'LABOUR', amount: round2(o.labour - o.estLabour) },
    // Against the BOM's own job work lines; a BOM costed before them carries outside work as labour.
    { part: 'JOB_WORK', amount: round2(o.jobWorkBilled - o.estJobWork) },
    { part: 'OVERHEAD', amount: round2(o.overhead - o.estOverhead) },
  )
  // Whatever the parts leave of the whole difference (a BOM's own rounding).
  const rest = round2(actual - o.estimate - parts.reduce((t, p) => t + p.amount, 0))
  parts.push({ part: 'OTHER', amount: rest })
  return parts.filter((p) => Math.abs(p.amount) >= 1)
}

/** An MO's status as the register names it. */
const REGISTER_STATUS: Record<string, string> = {
  DRAFT: 'Planned',
  RELEASED: 'Released',
  CUTTING: 'In Production',
  STITCHING: 'In Production',
  FINISHING: 'In Production',
  QC: 'In Production',
  PACKING: 'In Production',
  COMPLETED: 'Completed',
  CLOSED: 'Short-Closed',
}

/**
 * The Style Costing register (14 Dec 2026, the owner's own sample, "Master
 * Style Costing - Sample Export.xlsx": "create exact same report"): one row
 * per MO of every style the filters leave — the order and its production,
 * material issued and consumed, the actual cost head by head, wastage,
 * damage, rejection and shortage, and the total against the BOM. Cost per
 * piece and the variance are for closed MOs (Completed, Short-Closed) only.
 * The screen, the Excel and the PDF all read these rows.
 *
 *   - Accessories = packing material; trims = every other material but fabric.
 *   - Wastage and shortage are fabric metres from cutting (a lay of scanned
 *     rolls records its shortage apart), valued at the fabric's issue rate.
 *   - Material consumed = fabric + trims + accessories less that wastage and
 *     shortage; material issued is before the floor's returns.
 *   - Damaged and rejected pieces at the MO's actual cost per piece cut.
 */
export async function costingRegister(f: MasterFilter) {
  const colour = f.colour?.trim() || null
  const ids = f.styleId
    ? [f.styleId]
    : (await prisma.mOLine.findMany({ where: colour ? { color: { equals: colour, mode: 'insensitive' } } : {}, select: { styleId: true }, distinct: ['styleId'] })).map((x) => x.styleId)
  const words = f.styleQuery?.trim()
  const styles = await prisma.style.findMany({
    where: { id: { in: ids }, ...(words ? { OR: [{ code: { contains: words, mode: 'insensitive' } }, { name: { contains: words, mode: 'insensitive' } }] } : {}) },
    select: { id: true, code: true, name: true, boms: { where: { status: 'APPROVED' }, select: { version: true, approvedAt: true }, orderBy: { approvedAt: 'desc' } } },
    orderBy: { code: 'asc' },
  })
  const moWords = f.mo?.trim().toLowerCase() || ''
  const soWords = f.so?.trim().toLowerCase() || ''
  const inDates = (d: Date) => (!f.from || istDay(d) >= f.from) && (!f.to || istDay(d) <= f.to)
  const keepMo = (o: { customerId: string | null; date: Date; moNumber: string; soNumber: string | null }) =>
    (!f.customerId || o.customerId === f.customerId) &&
    inDates(o.date) &&
    (!moWords || o.moNumber.toLowerCase().includes(moWords)) &&
    (!soWords || (o.soNumber ?? '').toLowerCase().includes(soWords))

  // Each style's MOs, oldest first, styles in code order.
  type Order = Awaited<ReturnType<typeof styleOrders>>['orders'][number]
  const found: Array<{ st: (typeof styles)[number]; o: Order }> = []
  for (const st of styles) {
    const r = await styleOrders(st.id, st.code, colour, { keep: keepMo, materials: true, sales: false })
    for (const o of [...r.orders].sort((a, b) => a.date.getTime() - b.date.getTime())) found.push({ st, o })
  }
  const moIds = [...new Set(found.map((x) => x.o.id))]
  const [flows, cuts] = await Promise.all([materialFlowByMo(prisma as never, moIds), cuttingByMo(prisma as never, moIds)])
  const flowOf = new Map(flows.map((x) => [x.moId, x]))
  const cutOf = new Map(cuts.map((x) => [x.moId, x]))

  const rows = found.map(({ st, o }, i) => {
    // An MO making other styles too: this style's share of it.
    const sh = o.share
    const flow = flowOf.get(o.id)
    const cut = cutOf.get(o.id)
    const closed = o.status === 'COMPLETED' || o.status === 'CLOSED'
    const produced = o.made + o.madeB
    // The fabric's rate as issued, net of returns: what its waste and shortage are valued at.
    const fabricRate = flow && flow.fabricNetMtr > 0.0005 ? flow.fabricNetValue / flow.fabricNetMtr : 0
    const shortageMtr = (cut?.short ?? 0) * sh
    const wastageMtr = Math.max(0, (cut?.wastage ?? 0) * sh - shortageMtr)
    const wastageCost = round2(wastageMtr * fabricRate)
    const shortageCost = round2(shortageMtr * fabricRate)
    const material = round2(o.fabric + o.trims + o.packing)
    const actual = round2(material + o.labour + o.jobWorkBilled + o.overhead)
    const cutPcs = o.cut || (cut?.pieces ?? 0) * sh
    const perCut = cutPcs > 0 ? actual / cutPcs : 0
    const variance = closed ? round2(actual - o.estimate) : null
    return {
      sr: i + 1,
      styleId: st.id,
      styleCode: st.code,
      styleName: st.name,
      moId: o.id,
      customerId: o.customerId,
      customer: o.customerId ? o.customer : o.customer === 'Stock' ? 'Stock (Make-to-stock)' : o.customer,
      soNumber: o.soNumber,
      moNumber: o.moNumber,
      date: o.date,
      colours: o.colours.join(', '),
      bomVersion: o.versions.map((v) => `v${v}`).join(', '),
      // Released, but cutting or making begun: in production.
      status: o.status === 'RELEASED' && (cutPcs > 0 || produced > 0) ? 'In Production' : (REGISTER_STATUS[o.status] ?? o.status),
      closed,
      orderQty: o.planned,
      producedQty: produced,
      pendingQty: Math.max(o.planned - produced, 0),
      fabricIssuedMtr: round2((flow?.fabricIssuedMtr ?? 0) * sh),
      fabricConsumedMtr: round2((cut?.used ?? 0) * sh),
      materialIssued: round2((flow?.issuedValue ?? 0) * sh),
      materialConsumed: round2(material - wastageCost - shortageCost),
      fabric: o.fabric,
      trims: o.trims,
      accessories: o.packing,
      labour: o.labour,
      jobWork: o.jobWorkBilled,
      overhead: o.overhead,
      wastageMtr: round2(wastageMtr),
      wastageCost,
      damagedQty: o.damaged,
      damagedCost: round2(o.damaged * perCut),
      rejectedQty: o.rejected,
      rejectedCost: round2(o.rejected * perCut),
      shortageMtr: round2(shortageMtr),
      shortageCost,
      estimate: o.estimate,
      actual,
      costPerPc: closed && produced > 0 ? round2(actual / produced) : null,
      variance,
      variancePct: variance != null && o.estimate > 0 ? variance / o.estimate : null,
      why: closed ? whyDifferent(o, material, actual) : null,
    }
  })

  // Each style shown: its approved BOM versions now (one a colour, or one for all).
  const styleInfo = styles
    .filter((st) => rows.some((r) => r.styleId === st.id))
    .map((st) => {
      const versions = new Map<string, Date | null>()
      for (const b of st.boms) if (!versions.has(b.version)) versions.set(b.version, b.approvedAt)
      return { styleId: st.id, styleCode: st.code, styleName: st.name, activeBoms: [...versions.entries()].map(([version, approvedAt]) => ({ version: `v${version}`, approvedAt })) }
    })
  const first = rows.reduce<Date | null>((d, r) => (!d || r.date < d ? r.date : d), null)
  return {
    rows,
    styles: styleInfo,
    // The period covered: the dates asked for, else the first MO's day up to today.
    period: { from: f.from || (first ? istDay(first) : null), to: f.to || istDay(new Date()) },
  }
}

export type CostingRegister = Awaited<ReturnType<typeof costingRegister>>
