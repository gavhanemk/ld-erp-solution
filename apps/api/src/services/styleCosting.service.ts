import { prisma } from '@ld-erp/database'
import { cuttingByMo, jobWorkByMo, materialFlowByMo, materialIssuedByMo, materialIssuedByMoItem, materialIssuedByMoKind } from '../lib/moCost'
import { workFigures } from './floor.service'
import { qtyPlaces } from '@ld-erp/shared'
import { ITEM_SHADE } from '../lib/fabric'
import { materialPlan } from './manufacturing.service'
import { bomFiguresFor, COLOUR_FIGURES, linesForColour } from '../lib/bomColours'

/**
 * Production → Style Costing: the register (14 Dec 2026, laid out as the
 * owner's sample) — one row per MO of every style the filters leave, read from
 * the BOMs, the store and the production floor as they are; nothing is copied
 * or worked out twice. The screen, its Excel and its PDF all read
 * costingRegister below.
 */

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
/**
 * A colour of an MO row: its Order and Produced Qty, its BOM versions, and its
 * standard material use (21 Dec 2026): pieces × its own BOM materials, kind by
 * kind — what the material issued is shared by (colour-wise BOM decision 3).
 * Null when a line of it has no BOM: then everything is shared by Order Qty.
 */
type ColourRow = { colour: string; itemCode: string | null; planned: number; made: number; madeB: number; versions: string[]; std: { FABRIC: number; TRIMS: number; PACKING: number } | null }
const noStd = () => ({ FABRIC: 0, TRIMS: 0, PACKING: 0 })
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

/**
 * A style's manufacturing orders — who each is for, its colours, pieces
 * planned and made, its estimated cost (the BOM version each line is made to)
 * and its actual cost head by head. Made is what came into finished goods
 * against the MO, less cancelled receipts. Read as it is; nothing stored.
 */
async function styleOrders(
  styleId: string,
  styleCode: string,
  colour: string | null,
  opts: {
    keep?: (o: { customerId: string | null; customer: string; date: Date; moNumber: string; soNumber: string | null }) => boolean
    materials?: boolean
  } = {},
) {
  const ck = (c: string | null | undefined) => (c ?? '').trim().toLowerCase()
  const lines = await prisma.mOLine.findMany({
    where: { styleId, mo: { deletedAt: null } },
    select: {
      id: true,
      color: true,
      totalQty: true,
      soLine: { select: { item: { select: { code: true } } } },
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
          // Its materials' cost a piece, to estimate fabric, trims and packing apart; each line's colours (21 Dec 2026).
          lines: { select: { componentItemId: true, unitCost: true, totalCost: true, colors: true, componentItem: { select: { type: true, category: { select: { name: true, parent: { select: { name: true } } } } } } } },
          // A colour-wise BOM's own figures for each colour.
          colourCosts: COLOUR_FIGURES,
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
  // Each colour's own finished-good item (its SKU): the style's item in that
  // colour, the colour-level one before a size variant of it.
  const fgItems = await prisma.item.findMany({
    where: { styleId, type: 'FINISHED_GOOD', color: { not: null } },
    select: { code: true, color: true, size: true },
    orderBy: { code: 'asc' },
  })
  const itemOfColour = new Map<string, string>()
  for (const it of [...fgItems].sort((a, b) => Number(!!a.size) - Number(!!b.size))) {
    const key = ck(it.color)
    if (!itemOfColour.has(key)) itemOfColour.set(key, it.code)
  }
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
  // The floor's own work only (spec 2026-12-15 §7): opening stock put on the
  // floor was cut and worked before go-live, so it is not cut, labour or a
  // loss here; work done on it since is. Its pieces are counted apart.
  const floorOf = new Map<string, Awaited<ReturnType<typeof workFigures>>>()
  const withSteps = kept.filter((l) => l.mo.steps.length)
  for (let i = 0; i < withSteps.length; i += 5) {
    const part = withSteps.slice(i, i + 5)
    const figs = await Promise.all(part.map((l) => workFigures(prisma, l.mo.id, l.mo.steps, Number(l.totalQty), l.id)))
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
    /** Pieces cut on the production floor (none on an MO not run step by step there), not opening pieces. */
    cut: number
    /** Opening pieces put on the floor for it at go-live (spec 2026-12-15 §7): on the floor, not cut in the ERP. */
    openingPieces: number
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
    /**
     * This style's pieces on the MO, by colour (14 Dec 2026 → 19 Dec 2026,
     * the owner: colour-wise sub rows). Order Qty and Produced Qty are real,
     * counted against each colour's own lines and finished-goods receipts;
     * everything money or material is not tracked by colour on the floor, so
     * the register shares it out when it builds the colour rows below:
     * material by each colour's standard use (21 Dec 2026), the rest by each
     * colour's share of this row's Order Qty.
     */
    byColour: Map<string, ColourRow>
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
        openingPieces: 0,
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
        byColour: new Map<string, ColourRow>(),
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
    if (l.color) {
      const ck2 = ck(l.color)
      const c: ColourRow = row.byColour.get(ck2) ?? { colour: l.color, itemCode: null, planned: 0, made: 0, madeB: 0, versions: [], std: noStd() }
      c.itemCode ??= itemOfColour.get(ck2) ?? l.soLine?.item?.code ?? null
      c.planned += qty
      if (l.bom && !c.versions.includes(l.bom.version)) c.versions.push(l.bom.version)
      // Its standard use: this line's pieces × its colour's own BOM materials (common and its own).
      if (!l.bom) c.std = null
      else if (c.std) for (const bl of linesForColour(l.bom.lines, l.color)) c.std[materialKind(bl.componentItem)] += qty * Number(bl.totalCost ?? 0)
      row.byColour.set(ck2, c)
    }
    // The line's colour's own cost and material on a colour-wise BOM (21 Dec 2026), else the BOM's.
    const fig = l.bom ? bomFiguresFor(l.bom, l.color) : null
    if (fig?.cost != null) row.estimate += qty * fig.cost
    else row.costed = false
    const labourPc = Number(l.bom?.labourCost ?? 0)
    const jobWorkPc = Number(l.bom?.jobWorkCost ?? 0)
    const materialPc = fig?.material ?? 0
    // A colour's overhead: its cost less its material, labour and job work (a percentage overhead follows its material).
    const overheadPc = fig?.byColour && fig.cost != null ? round2(fig.cost - materialPc - labourPc - jobWorkPc) : Number(l.bom?.overheadCost ?? 0)
    row.estMaterial += qty * materialPc
    for (const bl of linesForColour(l.bom?.lines ?? [], l.color)) {
      const k = materialKind(bl.componentItem)
      const v = qty * Number(bl.totalCost ?? 0)
      if (k === 'FABRIC') row.estFabric += v
      else if (k === 'PACKING') row.estPacking += v
      else row.estTrims += v
    }
    row.estLabour += qty * labourPc
    row.estJobWork += qty * jobWorkPc
    row.estOverhead += qty * overheadPc
    const pp = perPiece.get(mo.id) ?? { labour: 0, overhead: 0, qty: 0 }
    pp.labour += qty * labourPc
    pp.overhead += qty * overheadPc
    pp.qty += qty
    perPiece.set(mo.id, pp)

    // The floor: pieces done step by step, and the losses on the way.
    const floor = floorOf.get(l.id)
    const figs = floor?.figures ?? []
    row.openingPieces += floor?.opened ?? 0
    const bomRate = new Map((l.bom?.costLines ?? []).filter((c) => c.departmentId).map((c) => [c.departmentId as string, Number(c.amount)]))
    const costPc = fig?.cost ?? 0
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
    if (r.item.color) {
      const ck2 = ck(r.item.color)
      const c: ColourRow = row.byColour.get(ck2) ?? { colour: r.item.color, itemCode: itemOfColour.get(ck2) ?? null, planned: 0, made: 0, madeB: 0, versions: [], std: noStd() }
      if (r.grade === 'B') c.madeB += Number(r.qty)
      else c.made += Number(r.qty)
      row.byColour.set(ck2, c)
    }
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
    for (const l of kept) for (const bl of linesForColour(l.bom?.lines ?? [], l.color)) {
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

  return { orders, materials }
}

/** The day a moment falls on in India (IST, no daylight saving), yyyy-mm-dd. */
const istDay = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10)

/**
 * Each MO's material, item by item. Planned is the MO's material plan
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
      if (r.styleCode === styleCode || r.extraOnly) m.mine = true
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
 * damage, rejection and shortage, and the total actual cost (owner, 16 Dec
 * 2026: actual cost only, no estimate). Cost per piece is for closed MOs
 * (Completed, Short-Closed) only.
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
    // The material plan is read for the BOM estimate size by size: Style Costing shows actual cost only
    // (owner, 16 Dec 2026), but Sales → profit per order compares its orders with that estimate.
    const r = await styleOrders(st.id, st.code, colour, { keep: keepMo, materials: true })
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
    const madeTotal = o.made + o.madeB
    // Each colour's own Order Qty and Produced Qty (real); everything else on
    // this MO is shared by colour in the same proportion as Order Qty, since
    // the store and the floor do not keep fabric, labour or losses apart by
    // colour (the owner, 19 Dec 2026: share it by Order Qty).
    /*
     * Material issued is shared by each colour's standard use, kind by kind
     * (21 Dec 2026, colour-wise BOM decision 3): a colour on a dearer fabric
     * carries more of the fabric, each colour its own trims. On a BOM whose
     * lines are all common this is the same as sharing by Order Qty. When a
     * colour has no BOM (or nothing is costed) it falls back to Order Qty.
     */
    const colours = [...o.byColour.values()]
    const stdOk = colours.every((c) => c.std !== null || c.planned === 0)
    const stdTotal = (k: 'FABRIC' | 'TRIMS' | 'PACKING') => colours.reduce((t, c) => t + (c.std?.[k] ?? 0), 0)
    const totals = { FABRIC: stdTotal('FABRIC'), TRIMS: stdTotal('TRIMS'), PACKING: stdTotal('PACKING') }
    const allStd = totals.FABRIC + totals.TRIMS + totals.PACKING
    const colourRows = colours.map((c) => {
      const share = o.planned > 0 ? c.planned / o.planned : 1 / Math.max(o.byColour.size, 1)
      const kindShare = (k: 'FABRIC' | 'TRIMS' | 'PACKING') => (stdOk && totals[k] > 0 ? (c.std?.[k] ?? 0) / totals[k] : share)
      const matShare = stdOk && allStd > 0 ? ((c.std?.FABRIC ?? 0) + (c.std?.TRIMS ?? 0) + (c.std?.PACKING ?? 0)) / allStd : share
      const fab = kindShare('FABRIC')
      const colMaterial = o.fabric * fab + o.trims * kindShare('TRIMS') + o.packing * kindShare('PACKING')
      const colActual = colMaterial + (o.labour + o.jobWorkBilled + o.overhead) * share
      const colProduced = c.made + c.madeB
      return {
        colours: c.colour,
        itemCode: c.itemCode,
        bomVersion: c.versions.map((v) => `v${v}`).join(', '),
        orderQty: c.planned,
        producedQty: colProduced,
        pendingQty: Math.max(c.planned - colProduced, 0),
        fabricIssuedMtr: round2((flow?.fabricIssuedMtr ?? 0) * sh * fab),
        fabricConsumedMtr: round2((cut?.used ?? 0) * sh * fab),
        materialIssued: round2((flow?.issuedValue ?? 0) * sh * matShare),
        materialConsumed: round2(colMaterial - (wastageCost + shortageCost) * fab),
        fabric: round2(o.fabric * fab),
        trims: round2(o.trims * kindShare('TRIMS')),
        accessories: round2(o.packing * kindShare('PACKING')),
        labour: round2(o.labour * share),
        jobWork: round2(o.jobWorkBilled * share),
        overhead: round2(o.overhead * share),
        wastageMtr: round2(wastageMtr * fab),
        wastageCost: round2(wastageCost * fab),
        damagedQty: Math.round(o.damaged * share),
        damagedCost: round2(o.damaged * perCut * share),
        rejectedQty: Math.round(o.rejected * share),
        rejectedCost: round2(o.rejected * perCut * share),
        shortageMtr: round2(shortageMtr * fab),
        shortageCost: round2(shortageCost * fab),
        actual: round2(colActual),
        costPerPc: closed && colProduced > 0 ? round2(colActual / colProduced) : null,
        status: o.status === 'RELEASED' && (cutPcs > 0 || madeTotal > 0 || o.openingPieces > 0) ? 'In Production' : (REGISTER_STATUS[o.status] ?? o.status),
      }
    })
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
      // Released, but cutting or making begun, or opening pieces on the floor for it: in production.
      status: o.status === 'RELEASED' && (cutPcs > 0 || produced > 0 || o.openingPieces > 0) ? 'In Production' : (REGISTER_STATUS[o.status] ?? o.status),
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
      actual,
      costPerPc: closed && produced > 0 ? round2(actual / produced) : null,
      colourSplit: colourRows,
      // The BOM estimate: not shown in Style Costing (actual cost only), read by Sales → profit per order.
      estimate: o.estimate,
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
