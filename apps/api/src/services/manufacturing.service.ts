import type { MOStatus, Prisma, PrismaClient } from '@prisma/client'
import { categoryWords, guessProcess, type ProcessOption } from './processGuess.service'
import { offeredStock, issuingStore } from './availability.service'
import { qtyPlaces, roundUpToPlaces } from '@ld-erp/shared'
import { AppError } from '../middleware/errorHandler'
import { ITEM_SHADE, isFabricCategory } from '../lib/fabric'
import { bomColourless, bomCovers, linesForColour } from '../lib/bomColours'
import { netSizeChanges } from './sizeChanges.service'
import { openingPiecesAt } from './openingFloor.service'

type Db = PrismaClient | Prisma.TransactionClient

const round3 = (n: number) => Math.round(n * 1000) / 1000

/** Orders still being made: the ones production plans against. */
export const PLANNABLE_ORDER_STATUSES = ['CONFIRMED', 'IN_PRODUCTION', 'PARTIALLY_DISPATCHED'] as const

/**
 * The approved BOM for a style in one colour: that colour's own, else the
 * style's colourless one, the most recently approved first. Null when the
 * style has none approved — the order can still be planned, but its
 * materials cannot be worked out.
 */
export async function findBom(db: Db, styleId: string, color: string | null) {
  const boms = await db.bOM.findMany({
    where: { styleId, status: 'APPROVED', isActive: true },
    select: { id: true, version: true, color: true, colors: true, approvedAt: true },
    orderBy: [{ approvedAt: 'desc' }, { createdAt: 'desc' }],
  })
  // A BOM may cover several colours (8 Dec 2026): any of them is that colour's.
  return (color?.trim() ? boms.find((b) => bomCovers(b, color)) : undefined) ?? boms.find((b) => bomColourless(b)) ?? null
}

/**
 * A style's BOM for one colour still waiting for approval: that colour's own
 * draft, else a colourless one, the newest first. The order forms offer it to
 * open and approve without leaving the order (16 Dec 2026, the owner).
 */
export async function findDraftBom(db: Db, styleId: string, color: string | null) {
  const boms = await db.bOM.findMany({
    where: { styleId, status: 'DRAFT', isActive: true },
    select: { id: true, version: true, color: true, colors: true },
    orderBy: { createdAt: 'desc' },
  })
  return (color?.trim() ? boms.find((b) => bomCovers(b, color)) : undefined) ?? boms.find((b) => bomColourless(b)) ?? null
}

/**
 * Lines planned before their style had an approved BOM take the one approved
 * since. A line keeps the BOM it was given; only a line with none looks
 * again, so an order made a minute before its BOM was approved still gets
 * its materials worked out. One order, or every open one when no id is given.
 * Returns how many lines were linked.
 */
export async function attachLateBoms(db: Db, moId?: string) {
  const lines = await db.mOLine.findMany({
    where: { bomId: null, mo: { ...(moId ? { id: moId } : {}), status: { notIn: ['COMPLETED', 'CLOSED'] } } },
    select: { id: true, styleId: true, color: true },
  })
  let linked = 0
  for (const l of lines) {
    const bom = await findBom(db, l.styleId, l.color || null)
    if (!bom) continue
    await db.mOLine.update({ where: { id: l.id }, data: { bomId: bom.id } })
    linked++
  }
  return linked
}

/**
 * A sales order as production plans it: each line's style (the item's own,
 * else the style number typed on the line, when it is a style in the master),
 * its colour, the approved BOM, and per size what was ordered, what is
 * already planned on manufacturing orders that are not closed, and what is
 * left to plan.
 */
export async function orderForPlanning(db: Db, soId: string, exceptMoId?: string) {
  const so = await db.salesOrder.findUnique({
    where: { id: soId },
    select: {
      id: true,
      soNumber: true,
      status: true,
      isJobWork: true,
      materialSource: true,
      orderDate: true,
      deliveryDate: true,
      brandId: true,
      customerId: true,
      customer: { select: { id: true, name: true } },
      brand: { select: { id: true, name: true } },
      // The customer's brand the order is for, a reference the MO takes by default.
      outsideBrand: { select: { id: true, name: true } },
      lines: {
        orderBy: { sortOrder: 'asc' },
        select: {
          id: true,
          styleCode: true,
          color: true,
          totalQty: true,
          item: {
            select: { id: true, code: true, name: true, color: true, style: { select: { id: true, code: true, name: true } } },
          },
          sizes: { select: { sizeId: true, qty: true, size: { select: { code: true, sequence: true } } }, orderBy: { size: { sequence: 'asc' } } },
          // The job worker and charge on the order line (31 Dec 2026): the MO's How it's made starts from them.
          jobWorkRate: true,
          jobWorker: { select: { id: true, name: true, isActive: true, isJobWorker: true } },
        },
      },
    },
  })
  if (!so) throw new AppError('Sales order not found', 404, 'NOT_FOUND')

  const typed = [...new Set(so.lines.filter((l) => !l.item.style && l.styleCode?.trim()).map((l) => l.styleCode!.trim()))]
  const typedStyles = typed.length
    ? await db.style.findMany({ where: { code: { in: typed, mode: 'insensitive' } }, select: { id: true, code: true, name: true } })
    : []
  const styleByCode = new Map(typedStyles.map((s) => [s.code.toLowerCase(), s]))

  const plannedRows = await db.mOLine.findMany({
    where: {
      soLineId: { in: so.lines.map((l) => l.id) },
      mo: { status: { not: 'CLOSED' }, ...(exceptMoId ? { id: { not: exceptMoId } } : {}) },
    },
    select: {
      id: true,
      soLineId: true,
      totalQty: true,
      sizes: { select: { sizeId: true, qty: true } },
      moId: true,
      mo: { select: { status: true, closedAt: true } },
      soLine: { select: { itemId: true } },
    },
  })
  // An order completed short (597 of 600) holds only what it packed: the
  // pieces it never made are free to plan again. Size by size it holds what
  // it packed, up to each size as made: its plan moved by any size jumps at
  // stitching (cut as M, made as L), so an L made in place of an M counts
  // as an L.
  const shortIds = [...new Set(plannedRows.filter((p) => p.mo.status === 'COMPLETED' && p.mo.closedAt).map((p) => p.moId))]
  const jumpsOf = new Map(await Promise.all(shortIds.map(async (moId) => [moId, await netSizeChanges(db, { moId })] as const)))
  const packedRows = shortIds.length
    ? await db.finishedGoodsReceiptLine.findMany({
        where: { receipt: { moId: { in: shortIds }, cancelledAt: null } },
        select: { qty: true, itemId: true, sizeId: true, receipt: { select: { moId: true } } },
      })
    : []
  const packedOf = (moId: string, itemId: string, sizeId: string | null) =>
    Math.round(
      packedRows
        .filter((r) => r.receipt.moId === moId && r.itemId === itemId && (sizeId === null || r.sizeId === sizeId))
        .reduce((t, r) => t + Number(r.qty), 0),
    )
  const planned = plannedRows.map((p) =>
    shortIds.includes(p.moId) && p.soLine
      ? {
          soLineId: p.soLineId,
          // Sizes changed at stitching on an order completed short: only the line's total is still to make.
          jumped: p.sizes.some((z) => (jumpsOf.get(p.moId)?.(p.id, z.sizeId) ?? 0) !== 0),
          totalQty: Math.min(p.totalQty, packedOf(p.moId, p.soLine.itemId, null)),
          sizes: p.sizes.map((z) => {
            const revised = Math.max(0, z.qty + (jumpsOf.get(p.moId)?.(p.id, z.sizeId) ?? 0))
            return { sizeId: z.sizeId, qty: Math.min(revised, packedOf(p.moId, p.soLine!.itemId, z.sizeId)) }
          }),
        }
      : { soLineId: p.soLineId, jumped: false, totalQty: p.totalQty, sizes: p.sizes },
  )

  const lines = await Promise.all(
    so.lines.map(async (l) => {
      const style = l.item.style ?? (l.styleCode ? styleByCode.get(l.styleCode.trim().toLowerCase()) ?? null : null)
      const color = l.item.color ?? l.color ?? null
      const bom = style ? await findBom(db, style.id, color) : null
      // A BOM waiting for approval, to open from the order and approve there.
      const draft = style ? await findDraftBom(db, style.id, color) : null
      const mine = planned.filter((p) => p.soLineId === l.id)
      const plannedBySize = new Map<string, number>()
      for (const p of mine) for (const s of p.sizes) plannedBySize.set(s.sizeId, (plannedBySize.get(s.sizeId) ?? 0) + s.qty)
      const plannedTotal = mine.reduce((s, p) => s + p.totalQty, 0)
      const ordered = Number(l.totalQty)
      const remaining = Math.max(0, ordered - plannedTotal)
      // What each size has left, in the order's size run, never more in all
      // than the line has left: after a size jump one size can be made over
      // its order and another under, and only the line's total is still to
      // make (ordered M 200 / L 150, packed M 175 / L 170 on an order
      // completed short: 5 left, all M — not 25 M).
      let left = mine.some((p) => p.jumped) ? remaining : Number.POSITIVE_INFINITY
      return {
        soLineId: l.id,
        item: { id: l.item.id, code: l.item.code, name: l.item.name },
        style,
        color,
        bom,
        draft,
        problem: !style
          ? `${l.item.code} is not linked to a style. Link it in Masters → Items, or type its style no. on the order.`
          : !bom
            ? `${style.code}${color ? ` ${color}` : ''} has no approved BOM, so its materials cannot be worked out.`
            : null,
        ordered,
        planned: plannedTotal,
        remaining,
        // A job worker since switched off, or no longer marked one, is not offered.
        jobWork:
          (l.jobWorker && l.jobWorker.isActive && l.jobWorker.isJobWorker) || l.jobWorkRate != null
            ? {
                jobWorkerId: l.jobWorker?.isActive && l.jobWorker.isJobWorker ? l.jobWorker.id : null,
                jobWorkerName: l.jobWorker?.isActive && l.jobWorker.isJobWorker ? l.jobWorker.name : null,
                rate: l.jobWorkRate != null ? Number(l.jobWorkRate) : null,
              }
            : null,
        sizes: l.sizes.map((s) => {
          const was = plannedBySize.get(s.sizeId) ?? 0
          const own = Math.min(Math.max(0, Number(s.qty) - was), left)
          left -= own
          return { sizeId: s.sizeId, code: s.size.code, ordered: Number(s.qty), planned: was, remaining: own }
        }),
      }
    }),
  )
  return { so, lines }
}

/**
 * What a manufacturing order needs, from the BOM of each of its lines.
 *
 * For every BOM line: the pieces of each size times that size's quantity per
 * piece (the line's own where the BOM gives none by size), wastage already
 * in. A material that differs by size counts each size as now made, after
 * any size jumps at stitching; cloth, cut before, counts the sizes planned.
 * Grouped by material, by whose it is — a customer-supplied line draws on
 * the customer's own stock — and by the department the BOM gives it to, which
 * is who asks the store for it. Beside each: what is in stock, store by
 * store, what this order has already asked for, and what has been issued.
 *
 * Whose it is: on a job-work order the customer sends the cloth, so a
 * material is the customer's when the BOM says so, when this customer has
 * sent us that material before (a customer GRN), or when it is fabric (filed
 * under a Fabric category). Thread, interlining, trims and packing are ours
 * unless the customer sent them. On an order made from the customer's
 * material (materialSource CUSTOMER, 31 Dec 2026) every material is theirs by
 * default. `swap` turns a row the other way — the plan's "ours / customer's"
 * switch — keyed by item and department; left out, the switches saved on the
 * order are read (materialSwaps, 31 Dec 2026).
 *
 * Opening pieces placed on the order (docs/superpowers/specs/2026-12-15-
 * opening-wip-on-floor-design.md §7) went through every stage before their
 * own before go-live (ruling, 15 Dec 2026): a BOM line's material is left out
 * for the opening pieces of each size placed past the step its department
 * works at. A line with no department is cutting's, and pieces at cutting are
 * cut, so they have used cutting's materials too. A department not on the
 * route comes after every step, as for size jumps below, so it is still
 * needed. Their own stage's materials and later ones (labels, trims,
 * packing) are still needed, and pieces still to cut need everything.
 */
export async function materialPlan(db: Db, moId: string, opts: { swap?: Set<string> } = {}) {
  const [jumped, opened] = await Promise.all([netSizeChanges(db, { moId }), openingPiecesAt(db, moId)])
  const mo = await db.manufacturingOrder.findUnique({
    where: { id: moId },
    select: {
      id: true,
      moNumber: true,
      status: true,
      isJobWork: true,
      materialSource: true,
      materialSwaps: true,
      customerId: true,
      customer: { select: { name: true } },
      so: { select: { id: true, soNumber: true, customerId: true, isJobWork: true, materialSource: true, customer: { select: { name: true } } } },
      steps: {
        select: {
          id: true,
          kind: true,
          departmentId: true,
          sequence: true,
          sizeChanges: { where: { undoneAt: null }, select: { id: true }, take: 1 },
          operation: { select: { id: true, name: true, kind: true, department: { select: { id: true, name: true } } } },
        },
      },
      lines: {
        select: {
          id: true,
          color: true,
          totalQty: true,
          style: { select: { id: true, code: true, name: true } },
          sizes: { select: { sizeId: true, qty: true } },
          bom: {
            select: {
              id: true,
              version: true,
              color: true,
              lines: {
                orderBy: { sortOrder: 'asc' },
                select: {
                  effectiveQty: true,
                  customerSupplied: true,
                  // The colours it is for: a colour's materials are its common lines and its own.
                  colors: true,
                  department: { select: { id: true, name: true } },
                  componentItem: {
                    select: {
                      id: true,
                      code: true,
                      name: true,
                      // Same-name fabrics told apart by their design and colour.
                      ...ITEM_SHADE,
                      type: true,
                      decimalPlaces: true,
                      uom: { select: { symbol: true, decimalPlaces: true } },
                      category: { select: { name: true, parent: { select: { name: true } } } },
                    },
                  },
                  sizes: { select: { sizeId: true, effectiveQty: true } },
                },
              },
            },
          },
        },
      },
    },
  })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  // Where sizes first changed on this order's route, and where each department first works on it:
  // what a department uses before that step was used in the sizes as cut.
  const jumpAt = Math.min(Infinity, ...mo.steps.filter((s) => s.sizeChanges.length).map((s) => s.sequence))
  const firstStepOf = new Map<string, number>()
  for (const s of mo.steps) firstStepOf.set(s.departmentId, Math.min(firstStepOf.get(s.departmentId) ?? Infinity, s.sequence))
  // Opening pieces of a line (and size) that have already used a BOM line's material: placed past the
  // step its department works at, or at cutting for cutting's (and a line with no department, which is
  // cutting's). A department not on the route comes after every step, as in cutBefore below: still
  // needed by them all. None on an order without opening pieces.
  const stepById = new Map(mo.steps.map((s) => [s.id, s]))
  const cutAt = Math.min(Infinity, ...mo.steps.filter((s) => s.kind === 'CUTTING').map((s) => s.sequence))
  const usedBy = (lineId: string, sizeId: string | undefined, department: { id: string } | null) => {
    const at = department ? (firstStepOf.get(department.id) ?? Infinity) : cutAt
    return opened
      .filter((o) => o.moLineId === lineId && (sizeId === undefined || o.sizeId === sizeId))
      .reduce((t, o) => {
        const s = stepById.get(o.stepId)
        const used = !!s && (s.sequence > at || (s.sequence === at && s.kind === 'CUTTING'))
        return used ? t + o.qty : t
      }, 0)
  }

  // A BOM line naming no department (29 Dec 2026): the process chosen for it on the order, else the one the screen
  // guesses for it — the department it is counted for below, never cutting by default.
  const stepProcesses: ProcessOption[] = [
    ...new Map([...mo.steps].sort((a, b) => a.sequence - b.sequence).filter((s) => s.operation.kind !== 'QC').map((s) => [s.operation.id, s.operation])).values(),
  ]
  const chosenEarly = await db.moMaterialProcess.findMany({ where: { moId: mo.id, bomDepartmentId: '' }, select: { itemId: true, operationId: true } })
  const deptFor = (b: { department: { id: string; name: string } | null; componentItem: { id: string; name: string; type: string; category: { name: string; parent: { name: string } | null } | null } }) => {
    if (b.department) return b.department
    const chosenOp = chosenEarly.find((c) => c.itemId === b.componentItem.id)?.operationId
    const op = chosenOp ?? guessProcess({ item: { name: b.componentItem.name, type: b.componentItem.type, category: categoryWords(b.componentItem.category) }, department: null }, stepProcesses)
    return stepProcesses.find((p) => p.id === op)?.department ?? null
  }

  // Job work from its sales order or the MO itself: whose material it is made from.
  const jobWorkFor = mo.isJobWork ? (mo.so?.customerId ?? mo.customerId) : null
  // The rows turned the other way: as asked, else as saved on the order.
  const swap = opts.swap ?? new Set(mo.materialSwaps ?? [])
  // Whose material: the sales order's when it has one (an amendment moves its MOs with it), else the MO's own.
  const source = mo.so ? mo.so.materialSource : mo.materialSource
  // Made from the customer's material: all of it theirs unless switched.
  const allTheirs = !!jobWorkFor && source === 'CUSTOMER'
  // The customer whose material a line may be: the order's, or a direct job-work MO's.
  const orderCustomer = mo.so?.customerId ?? jobWorkFor
  // What this customer has sent us before: on a job-work order, theirs to use.
  const supplied = new Set<string>(
    jobWorkFor
      ? (
          await db.customerGRNLine.findMany({
            where: { grn: { customerId: jobWorkFor, status: 'POSTED' } },
            select: { itemId: true },
            distinct: ['itemId'],
          })
        ).map((l) => l.itemId)
      : [],
  )

  type Row = {
    key: string
    /** Item and department: what the "ours / customer's" switch is keyed by. */
    baseKey: string
    /** Whose the plan would say without the switch. */
    defaultOwnership: 'OWNED' | 'CUSTOMER_OWNED'
    /** places: how many after the point its quantities may carry (0: whole numbers only). */
    item: {
      id: string
      code: string
      name: string
      /** A fabric's design and colour, a thread's colour (styleId: a finished good, left alone). */
      designNo: string | null
      color: string | null
      styleId: string | null
      type: string
      uom: string | null
      places: number
      category: string
    }
    ownership: 'OWNED' | 'CUSTOMER_OWNED'
    ownerCustomerId: string | null
    department: { id: string; name: string } | null
    /** The style this row's need belongs to (17 Dec 2026, the owner: "style wise not colour wise" led
     * straight into "style wise material requisition" — a material two styles both use is two rows,
     * each its own style's quantity, never merged into one). Null only for an approved extra the BOM
     * of no particular style asked for. */
    styleId: string | null
    styleCode: string | null
    styleName: string | null
    required: number
    /** A material the BOM does not call for, on the plan only for its approved extra. */
    extraOnly?: boolean
  }
  const rows = new Map<string, Row>()
  const missing: Array<{ style: string; color: string; pieces: number }> = []

  for (const line of mo.lines) {
    if (!line.bom) {
      missing.push({ style: line.style.code, color: line.color, pieces: line.totalQty })
      continue
    }
    // Each size as it is now made: the plan moved by size jumps at stitching
    // (20 cut as M made as L: M 180, L 170). The line's total is the same.
    const revised = line.sizes.map((sz) => ({ sizeId: sz.sizeId, qty: Math.max(0, sz.qty + jumped(line.id, sz.sizeId)) }))
    // Only this line's colour's materials (21 Dec 2026): the BOM's common lines and the lines for its colour,
    // so a Yellow line asks for the yellow fabric. A BOM whose lines are all common reads as it always has.
    for (const b of linesForColour(line.bom.lines, line.color)) {
      const cat = b.componentItem.category
      const isFabric = /fabric/i.test(cat?.name ?? '') || /fabric/i.test(cat?.parent?.name ?? '')
      const bySize = new Map(b.sizes.map((s) => [s.sizeId, Number(s.effectiveQty)]))
      // A material that differs by size (a size label) follows the sizes as
      // made, so the labels for a size jumped into can be asked for. Cloth,
      // and whatever Cutting draws, was used before any size changed, in the
      // sizes planned, so it stays on the plan. A material the same for every
      // size comes to the same total either way.
      // The department it is used by: the BOM's, else the process chosen or guessed for it.
      const usedAt = deptFor(b)
      const cutBefore = isFabric || /cutting/i.test(usedAt?.name ?? '') || (!!usedAt && (firstStepOf.get(usedAt.id) ?? Infinity) < jumpAt)
      const counts = b.sizes.length && !cutBefore ? revised : line.sizes
      // Less the opening pieces that have used this material already.
      const required = line.sizes.length
        ? counts.reduce((s, sz) => s + Math.max(0, sz.qty - usedBy(line.id, sz.sizeId, usedAt)) * (bySize.get(sz.sizeId) ?? Number(b.effectiveQty)), 0)
        : Math.max(0, line.totalQty - usedBy(line.id, undefined, usedAt)) * Number(b.effectiveQty)
      const baseKey = `${b.componentItem.id}|${b.department?.id ?? ''}`
      const byDefault = !!orderCustomer && (b.customerSupplied || allTheirs || (!!jobWorkFor && (supplied.has(b.componentItem.id) || isFabric)))
      const theirs = !!orderCustomer && (swap.has(baseKey) ? !byDefault : byDefault)
      const ownership = theirs ? 'CUSTOMER_OWNED' : 'OWNED'
      const ownerCustomerId = theirs ? orderCustomer : null
      // The style sits in the key too: a button both a shirt and a trouser use is two rows, one each.
      const key = `${b.componentItem.id}|${ownership}|${ownerCustomerId ?? ''}|${b.department?.id ?? ''}|${line.style.id}`
      const row = rows.get(key) ?? {
        key,
        baseKey,
        defaultOwnership: (byDefault ? 'CUSTOMER_OWNED' : 'OWNED') as Row['defaultOwnership'],
        item: {
          id: b.componentItem.id,
          code: b.componentItem.code,
          name: b.componentItem.name,
          designNo: b.componentItem.designNo,
          color: b.componentItem.color,
          styleId: b.componentItem.styleId,
          type: b.componentItem.type,
          uom: b.componentItem.uom?.symbol ?? null,
          places: qtyPlaces(b.componentItem),
          category: [cat?.parent?.name, cat?.name].filter(Boolean).join(' › '),
        },
        ownership,
        ownerCustomerId,
        department: b.department,
        styleId: line.style.id,
        styleCode: line.style.code,
        styleName: line.style.name,
        required: 0,
      }
      row.required += required
      rows.set(key, row)
    }
  }

  /*
   * A job-work material defaults to the customer's whole of it, waiting on
   * them to send it. Once some has actually arrived — good stock in the
   * ledger under their name — that much of it is still genuinely theirs to
   * issue, but a real shortfall beyond what they have sent is not something
   * to keep waiting on: it is bought like any other material, and billed to
   * them under the sales order's own material billing (17 Dec 2026, the
   * owner: "some material is sent by customer and some is ours"). So a row
   * still at its plain default — nobody has asked for the whole of it the
   * other way by hand — splits in two once the ledger shows less than it
   * needs: theirs, capped at what they have actually sent; ours, for the
   * rest. Nothing arrived yet still reads as it always has, waiting on them.
   */
  if (jobWorkFor) {
    const theirItemIds = [...new Set([...rows.values()].filter((r) => r.ownership === 'CUSTOMER_OWNED' && !r.extraOnly).map((r) => r.item.id))]
    const custAvail = new Map<string, number>()
    if (theirItemIds.length) {
      const balances = await db.stockLedger.groupBy({
        by: ['itemId'],
        where: { itemId: { in: theirItemIds }, ownership: 'CUSTOMER_OWNED', ownerCustomerId: jobWorkFor, ...offeredStock },
        _sum: { inQty: true, outQty: true },
      })
      for (const b of balances) custAvail.set(b.itemId, round3(Number(b._sum.inQty ?? 0) - Number(b._sum.outQty ?? 0)))
      /*
       * What this order has already taken of theirs (owner, 2 Jan 2027): issued on its requisitions, less what came
       * back, and sent to its job workers, less what came back unworked. It has left the store, but it was theirs,
       * for this order, all the same: MO0004's 50 m sent with 10 m of theirs still on the rack is 50 m theirs, not
       * 10 m theirs and 40 m ours.
       */
      const [issued, sent] = await Promise.all([
        db.materialRequisitionLine.findMany({
          where: { itemId: { in: theirItemIds }, ownership: 'CUSTOMER_OWNED', ownerCustomerId: jobWorkFor, mr: { moId: mo.id } },
          select: { itemId: true, issuedQty: true, returnedQty: true },
        }),
        db.jobWorkChallanLine.findMany({
          where: { itemId: { in: theirItemIds }, ownership: 'CUSTOMER_OWNED', ownerCustomerId: jobWorkFor, challan: { status: { not: 'CANCELLED' }, OR: [{ moId: mo.id }, { order: { moId: mo.id } }] } },
          select: { itemId: true, qty: true, returnLines: { where: { jobWorkReturn: { cancelledAt: null } }, select: { unworkedQty: true } } },
        }),
      ])
      const taken = (itemId: string, q: number) => custAvail.set(itemId, round3((custAvail.get(itemId) ?? 0) + Math.max(0, q)))
      for (const l of issued) taken(l.itemId, Number(l.issuedQty) - Number(l.returnedQty))
      for (const l of sent) taken(l.itemId, Number(l.qty) - l.returnLines.reduce((t, r) => t + Number(r.unworkedQty), 0))
    }
    for (const row of [...rows.values()]) {
      if (row.ownership !== 'CUSTOMER_OWNED' || row.extraOnly || swap.has(row.baseKey)) continue
      const avail = Math.max(0, custAvail.get(row.item.id) ?? 0)
      if (avail <= 0 || avail >= row.required) continue
      const short = round3(row.required - avail)
      row.required = round3(avail)
      const ownKey = `${row.item.id}|OWNED||${row.department?.id ?? ''}|${row.styleId ?? ''}`
      const ownRow = rows.get(ownKey) ?? { ...row, key: ownKey, defaultOwnership: 'OWNED' as const, ownership: 'OWNED' as const, ownerCustomerId: null, required: 0 }
      ownRow.required += short
      rows.set(ownKey, ownRow)
    }
  }

  /*
   * Extra material approved for this MO (multi-brand phase 5): it raises what
   * may be asked for and issued of that material. One the BOM does not call
   * for gets a row of its own, so it can be asked for from the plan.
   */
  const extras = await db.materialExtra.groupBy({ by: ['itemId', 'ownership', 'ownerCustomerId'], where: { moId: mo.id, status: 'APPROVED' }, _sum: { qty: true } })
  const extraOf = new Map(extras.map((e) => [`${e.itemId}|${e.ownership}|${e.ownerCustomerId ?? ''}`, round3(Number(e._sum.qty ?? 0))]))
  const unplanned = extras.filter((e) => ![...rows.values()].some((r) => r.item.id === e.itemId && r.ownership === e.ownership && (r.ownerCustomerId ?? null) === (e.ownerCustomerId ?? null)))
  if (unplanned.length) {
    const extraItems = await db.item.findMany({
      where: { id: { in: unplanned.map((e) => e.itemId) } },
      select: { id: true, code: true, name: true, ...ITEM_SHADE, type: true, decimalPlaces: true, uom: { select: { symbol: true, decimalPlaces: true } }, category: { select: { name: true, parent: { select: { name: true } } } } },
    })
    for (const e of unplanned) {
      const it = extraItems.find((i) => i.id === e.itemId)
      if (!it) continue
      const key = `${e.itemId}|${e.ownership}|${e.ownerCustomerId ?? ''}|extra`
      rows.set(key, {
        key,
        baseKey: `${e.itemId}|`,
        defaultOwnership: e.ownership as Row['defaultOwnership'],
        item: {
          id: it.id,
          code: it.code,
          name: it.name,
          designNo: it.designNo,
          color: it.color,
          styleId: it.styleId,
          type: it.type,
          uom: it.uom?.symbol ?? null,
          places: qtyPlaces(it),
          category: [it.category?.parent?.name, it.category?.name].filter(Boolean).join(' › '),
        },
        ownership: e.ownership as Row['ownership'],
        ownerCustomerId: e.ownerCustomerId ?? null,
        department: null,
        // Approved beyond any one style's BOM, so it belongs to none in particular.
        styleId: null,
        styleCode: null,
        styleName: null,
        required: 0,
        extraOnly: true,
      })
    }
  }
  // An extra counts once, on the first row of its material and owner.
  const extraGiven = new Set<string>()

  const itemIds = [...new Set([...rows.values()].map((r) => r.item.id))]
  const [stock, warehouses, asked, heldElsewhere, pendingElsewhere] = await Promise.all([
    itemIds.length
      ? db.stockLedger.groupBy({
          by: ['itemId', 'warehouseId', 'ownership', 'ownerCustomerId'],
          // By the one rule (services/availability.service): good stock in
          // stores that issue — not rejected or B-grade, not in a sample, QC
          // hold, reject, scrap or in-transit store.
          where: { itemId: { in: itemIds }, ...offeredStock },
          _sum: { inQty: true, outQty: true },
        })
      : Promise.resolve([]),
    db.warehouse.findMany({ where: { isActive: true, ...issuingStore }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    db.materialRequisitionLine.findMany({
      // Every line, refused ones too (29 Dec 2026): a refused material is not counted as asked — it shows again as
      // still to ask for — and the screen says it was refused.
      where: { mr: { moId: mo.id } },
      select: {
        approval: true,
        itemId: true,
        ownership: true,
        ownerCustomerId: true,
        requestedQty: true,
        issuedQty: true,
        returnedQty: true,
        styleId: true,
        mr: { select: { id: true, mrNumber: true, departmentId: true, closedAt: true, status: true } },
      },
    }),
    // Held on the racks for anything but this order's own requisitions: not free for it.
    itemIds.length
      ? db.stockReservation.findMany({
          where: { status: 'ACTIVE', itemId: { in: itemIds }, mr: { OR: [{ moId: null }, { moId: { not: mo.id } }] } },
          select: { itemId: true, warehouseId: true, qty: true },
        })
      : Promise.resolve([]),
    // Another order's requisition not yet approved still has first claim on
    // this stock in practice (26 Dec 2026 audit): without this, two draft
    // plans could each see the same metres as free, and only the one
    // approved first would actually get it. Informational only, the same way
    // "short" always has been — nothing is reserved until a requisition is
    // actually approved.
    itemIds.length
      ? db.materialRequisitionLine.findMany({
          // Each material still waiting (29 Dec 2026): on a waiting requisition, or a part approved one.
          where: { itemId: { in: itemIds }, ownership: 'OWNED', approval: 'PENDING', mr: { status: { not: 'REJECTED' }, closedAt: null, OR: [{ moId: null }, { moId: { not: mo.id } }] } },
          select: { itemId: true, warehouseId: true, requestedQty: true, issuedQty: true },
        })
      : Promise.resolve([]),
  ])
  const storeName = new Map(warehouses.map((w) => [w.id, w.name]))
  const heldFor = (itemId: string, warehouseId: string) =>
    heldElsewhere.filter((h) => h.itemId === itemId && h.warehouseId === warehouseId).reduce((t, h) => t + Number(h.qty), 0)
  const claimedFor = (itemId: string, warehouseId: string) =>
    pendingElsewhere
      .filter((c) => c.itemId === itemId && c.warehouseId === warehouseId)
      .reduce((t, c) => t + Math.max(0, Number(c.requestedQty) - Number(c.issuedQty)), 0)

  // Rows of the same material and owner: a requisition counts against its own
  // department's row, but where the material has one row only it counts
  // whichever department asked, so changing the department on the plan never
  // makes the same cloth look un-asked-for. The same for style: counted
  // against its own only where the material is actually more than one
  // style's on this order — the ordinary one-style case is unaffected, and an
  // old requisition raised before a line had a style on it still counts.
  const rowsOf = new Map<string, number>()
  const stylesOf = new Map<string, Set<string | null>>()
  for (const r of rows.values()) {
    const k = `${r.item.id}|${r.ownership}|${r.ownerCustomerId ?? ''}`
    rowsOf.set(k, (rowsOf.get(k) ?? 0) + 1)
    if (!stylesOf.has(k)) stylesOf.set(k, new Set())
    stylesOf.get(k)!.add(r.styleId)
  }

  // The process chosen for an item on this order (26 Dec 2026): its row is drawn by that process's department.
  const chosen = await db.moMaterialProcess.findMany({ where: { moId: mo.id }, select: { itemId: true, bomDepartmentId: true, operationId: true } })
  const chosenOps = chosen.length
    ? await db.operation.findMany({ where: { id: { in: chosen.map((c) => c.operationId) } }, select: { id: true, name: true, department: { select: { id: true, name: true } } } })
    : []
  const choiceOf = (r: { item: { id: string }; department: { id: string } | null }) => {
    const c = chosen.find((x) => x.itemId === r.item.id && x.bomDepartmentId === (r.department?.id ?? ''))
    return c ? (chosenOps.find((o) => o.id === c.operationId) ?? null) : null
  }
  // Materials not needed on this order (29 Dec 2026, the owner): kept on the order, by item and the BOM's department.
  const notNeeded = await db.moMaterialNotNeeded.findMany({ where: { moId: mo.id }, select: { itemId: true, bomDepartmentId: true, reason: true, markedById: true, markedAt: true } })
  const markers = notNeeded.length ? await db.user.findMany({ where: { id: { in: [...new Set(notNeeded.map((x) => x.markedById))] } }, select: { id: true, name: true } }) : []
  const notNeededOf = (r: { item: { id: string }; department: { id: string } | null }) => {
    const x = notNeeded.find((y) => y.itemId === r.item.id && y.bomDepartmentId === (r.department?.id ?? ''))
    return x ? { reason: x.reason, by: markers.find((u) => u.id === x.markedById)?.name ?? null, at: x.markedAt } : null
  }
  const data = [...rows.values()].map((r) => {
    const choice = choiceOf(r)
    const nn = notNeededOf(r)
    const stores = stock
      .filter((s) => s.itemId === r.item.id && s.ownership === r.ownership && (s.ownerCustomerId ?? null) === r.ownerCustomerId)
      // Free, by the one rule: less what is held for other work (our own stock only is ever held).
      .map((s) => ({
        id: s.warehouseId,
        name: storeName.get(s.warehouseId) ?? 'Store',
        qty: round3(Number(s._sum.inQty ?? 0) - Number(s._sum.outQty ?? 0) - (s.ownership === 'OWNED' ? heldFor(s.itemId, s.warehouseId) + claimedFor(s.itemId, s.warehouseId) : 0)),
      }))
      .filter((s) => s.qty > 0 && storeName.has(s.id))
      .sort((a, b) => b.qty - a.qty)
    const inStock = round3(stores.reduce((s, x) => s + x.qty, 0))
    // For the hint on screen: how much of this material another order has
    // already asked for (pending, not yet approved) — not held back from
    // `inStock` twice, just named so "why is stock lower than I expected"
    // has an answer.
    const claimedElsewhere =
      r.ownership === 'OWNED' ? round3(pendingElsewhere.filter((c) => c.itemId === r.item.id).reduce((t, c) => t + Math.max(0, Number(c.requestedQty) - Number(c.issuedQty)), 0)) : 0
    const mk = `${r.item.id}|${r.ownership}|${r.ownerCustomerId ?? ''}`
    const single = rowsOf.get(mk) === 1
    const sharedByStyle = (stylesOf.get(mk)?.size ?? 0) > 1
    const mineAll = asked.filter(
      (a) =>
        a.itemId === r.item.id &&
        a.ownership === r.ownership &&
        (a.ownerCustomerId ?? null) === r.ownerCustomerId &&
        (single || a.mr.departmentId === (r.department?.id ?? null) || (!!choice && a.mr.departmentId === choice.department.id)) &&
        (!sharedByStyle || a.styleId === r.styleId),
    )
    // Refused (the line, or its whole requisition): not asked; said apart.
    const refusedOf = (a: (typeof mineAll)[number]) => a.approval === 'REJECTED' || a.mr.status === 'REJECTED'
    const mine = mineAll.filter((a) => !refusedOf(a))
    const waitingApproval = round3(mine.filter((a) => a.approval === 'PENDING' && !a.mr.closedAt).reduce((s, a) => s + Number(a.requestedQty), 0))
    const refused = round3(mineAll.filter(refusedOf).reduce((s, a) => s + Number(a.requestedQty), 0))
    // A requisition closed part issued counts at what was issued; an open one at what was asked.
    const requested = round3(mine.reduce((s, a) => s + Number(a.mr.closedAt ? a.issuedQty : a.requestedQty), 0))
    // Issued less what came back from the floor unused.
    const issued = round3(mine.reduce((s, a) => s + Number(a.issuedQty) - Number(a.returnedQty), 0))
    // Up to what can actually be handed over: a carton for every 24 shirts on
    // 50 shirts is 2.08 cartons, asked for as 3; metres stay as worked out.
    const required = roundUpToPlaces(round3(r.required), r.item.places)
    const ek = `${r.item.id}|${r.ownership}|${r.ownerCustomerId ?? ''}`
    const extra = extraGiven.has(ek) ? 0 : (extraOf.get(ek) ?? 0)
    extraGiven.add(ek)
    // Also up: an older requisition asked for 2.1 of 3 cartons leaves 1 to ask, not 0.9.
    const toRequest = nn ? 0 : roundUpToPlaces(round3(Math.max(0, required + extra - requested)), r.item.places)
    return {
      key: r.key,
      baseKey: r.baseKey,
      defaultOwnership: r.defaultOwnership,
      issued,
      item: r.item,
      ownership: r.ownership,
      ownerCustomerId: r.ownerCustomerId,
      // Drawn by the process chosen on this order, else the BOM's department (kept as bomDepartment).
      department: choice?.department ?? r.department,
      bomDepartment: r.department,
      processId: choice?.id ?? null,
      /** The requisitions it was asked on, to open from the screen. */
      mrs: [...new Set(mine.map((a) => a.mr.id))].map((id) => {
        const ls = mine.filter((a) => a.mr.id === id)
        return { id, mrNumber: ls[0].mr.mrNumber, open: !ls[0].mr.closedAt && ls.some((a) => Number(a.requestedQty) > Number(a.issuedQty) + 1e-9) }
      }),
      styleId: r.styleId,
      styleCode: r.styleCode,
      styleName: r.styleName,
      required,
      /** Approved extra material for it (multi-brand phase 5), on top of what the BOM needs. */
      extra,
      extraOnly: !!r.extraOnly,
      inStock,
      claimedElsewhere,
      requested,
      /** Of what is asked, still waiting for approval (29 Dec 2026: a status on each material). */
      waitingApproval,
      /** Asked for and refused: not counted as asked, so it can be asked for again. */
      refused,
      toRequest,
      short: round3(Math.max(0, toRequest - inStock)),
      /** Not needed on this order: why, who and when (29 Dec 2026). It asks for nothing more. */
      notNeeded: nn,
      stores,
      defaultStoreId: stores[0]?.id ?? warehouses[0]?.id ?? null,
    }
  })

  // Whose material a line may be switched to: the order's customer, or a direct job-work MO's.
  const owner = mo.so ? { id: mo.so.customerId, name: mo.so.customer.name } : jobWorkFor && mo.customer ? { id: jobWorkFor, name: mo.customer.name } : null
  return { mo: { id: mo.id, moNumber: mo.moNumber, status: mo.status, so: mo.so, isJobWork: mo.isJobWork, materialSource: source, owner }, rows: data, missing, warehouses }
}

/**
 * Packed pieces on a manufacturing order are the finished goods booked in
 * against it, not a figure anybody types. Fully packed, it is completed; a
 * receipt cancelled after that reopens it.
 */
export async function syncMoPacked(tx: Prisma.TransactionClient, moId: string) {
  const mo = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: moId }, select: { status: true, totalPlannedQty: true, closedAt: true } })
  const agg = await tx.finishedGoodsReceiptLine.aggregate({
    where: { receipt: { moId, cancelledAt: null } },
    _sum: { qty: true },
  })
  const packed = Math.round(Number(agg._sum.qty ?? 0))
  const done = mo.totalPlannedQty > 0 && packed >= mo.totalPlannedQty
  // Completed short on purpose stays completed, whatever is packed later.
  const status =
    mo.status === 'CLOSED' || mo.status === 'DRAFT' || (mo.status === 'COMPLETED' && mo.closedAt)
      ? mo.status
      : done
        ? 'COMPLETED'
        : mo.status === 'COMPLETED'
          ? 'RELEASED'
          : mo.status
  await tx.manufacturingOrder.update({
    where: { id: moId },
    data: {
      totalPackedQty: packed,
      status,
      actualEndDate: status === 'COMPLETED' ? (mo.status === 'COMPLETED' ? undefined : new Date()) : null,
    },
  })
}

/**
 * Where a manufacturing order stands, in the words its list and its window
 * show. Its own status says draft, released, completed or closed, and
 * "released" covers everything from asking the store for materials to the
 * last pieces being packed. The stage splits that the way the work goes, the
 * same steps as the order's window:
 *
 *   materials not asked for → asked, the store yet to issue → part issued →
 *   every material issued in full → in production (cutting recorded) →
 *   packing (pieces booked into finished goods) → completed.
 *
 * One more, off the road: its sales order is short-closed or cancelled and
 * nothing was made on it (ORDER_CLOSED), so it is only waiting to be closed.
 *
 * Worked out from what has been done, never stored, so it cannot go stale.
 */
export const MO_STAGES = [
  'DRAFT',
  'NOT_ASKED',
  'ASKED',
  'PART_ISSUED',
  'ISSUED',
  // A complete outsource (owner, 2 Jan 2027): its material goes to the job worker on Job Work Out, not on requisitions.
  'JW_NOT_ASKED',
  'JW_ASKED',
  'JW_PART_SENT',
  'JW_SENT',
  'IN_PRODUCTION',
  'PACKING',
  'ORDER_CLOSED',
  'COMPLETED',
  'CLOSED',
] as const
export type MoStage = (typeof MO_STAGES)[number]

/** Released and not finished. */
const ON_FLOOR: MOStatus[] = ['RELEASED', 'CUTTING', 'STITCHING', 'FINISHING', 'QC', 'PACKING']

/** A requisition still asking: not rejected, and not closed with nothing issued. */
const askingMr: Prisma.MaterialRequisitionWhereInput = {
  status: { not: 'REJECTED' },
  OR: [{ closedAt: null }, { lines: { some: { issuedQty: { gt: 0 } } } }],
}
/** A requisition the store has issued something against. */
const issuedMr: Prisma.MaterialRequisitionWhereInput = { lines: { some: { issuedQty: { gt: 0 } } } }
const liveCutting: Prisma.CuttingOrderWhereInput = { status: { not: 'CANCELLED' } }

/** On the floor with nothing cut or packed: still at its materials. */
const atMaterials: Prisma.ManufacturingOrderWhereInput = {
  status: { in: ON_FLOOR },
  totalPackedQty: { lte: 0 },
  totalCutQty: { lte: 0 },
  cuttingOrders: { none: liveCutting },
}

/** A complete outsource, whose material goes out on Job Work Out; and every other order (none chosen reads as ours). */
const completeOutsource: Prisma.ManufacturingOrderWhereInput = { makeMode: 'COMPLETE_OUTSOURCE' }
const notCompleteOutsource: Prisma.ManufacturingOrderWhereInput = { OR: [{ makeMode: null }, { makeMode: { not: 'COMPLETE_OUTSOURCE' } }] }
/** Its Job Work Out request(s) for the whole garment, still standing; and a challan that has actually gone (fresh goods). */
const liveOutsource: Prisma.JobWorkOrderWhereInput = { moScope: 'COMPLETE', status: { not: 'CANCELLED' } }
const sentChallan: Prisma.JobWorkChallanWhereInput = { status: { notIn: ['CANCELLED', 'PENDING_APPROVAL'] }, purpose: { not: 'REWORK' } }

/**
 * Where a complete outsource's materials stand on Job Work Out, before its garments come back: nothing requested,
 * requested (waiting for approval, or approved and not sent), part sent, or every material sent in full. Counted line
 * by line over its requests, as the request's page counts Sent against Requested.
 */
async function outsourceStages(db: Db, moIds: string[]): Promise<Map<string, MoStageOf>> {
  const out = new Map<string, MoStageOf>()
  if (!moIds.length) return out
  const orders = await db.jobWorkOrder.findMany({
    where: { moId: { in: moIds }, ...liveOutsource },
    select: { moId: true, lines: { select: { plannedQty: true, challanLines: { where: { challan: sentChallan }, select: { qty: true } } } } },
  })
  for (const id of moIds) {
    const lines = orders.filter((o) => o.moId === id).flatMap((o) => o.lines)
    if (!lines.length) {
      out.set(id, { stage: 'JW_NOT_ASKED' })
      continue
    }
    const sent = lines.map((l) => ({ planned: Number(l.plannedQty), sent: l.challanLines.reduce((t, c) => t + Number(c.qty), 0) }))
    const inFull = sent.filter((l) => l.sent >= l.planned - 0.0005).length
    const stage: MoStage = !sent.some((l) => l.sent > 0) ? 'JW_ASKED' : inFull >= sent.length ? 'JW_SENT' : 'JW_PART_SENT'
    out.set(id, { stage, materialItems: sent.length, materialItemsInFull: inFull })
  }
  return out
}

/** Sales orders that are over: nothing more is made for them. */
const CLOSED_ORDER = ['COMPLETED', 'CANCELLED']
const soClosed: Prisma.ManufacturingOrderWhereInput = { so: { status: { in: ['COMPLETED', 'CANCELLED'] } } }
const soOpen: Prisma.ManufacturingOrderWhereInput = { OR: [{ soId: null }, { so: { status: { notIn: ['COMPLETED', 'CANCELLED'] } } }] }

/**
 * Which of these manufacturing orders work has started on, and what: material
 * issued to it, cutting recorded, or pieces packed, the first found, in a few
 * words. One with none of these has made nothing, and closes with its sales
 * order when that is cancelled or short-closed. An order whose only cut
 * records are opening ones (spec 2026-12-15 §7) was not cut in the ERP: its
 * opening stock was placed on the floor, and it says so.
 */
export async function workStarted(db: Db, moIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (!moIds.length) return out
  const [made, cut, issued] = await Promise.all([
    db.manufacturingOrder.findMany({
      where: { id: { in: moIds }, OR: [{ totalPackedQty: { gt: 0 } }, { totalCutQty: { gt: 0 } }, { fgReceipts: { some: { cancelledAt: null } } }] },
      select: { id: true, totalPackedQty: true },
    }),
    db.cuttingOrder.findMany({ where: { moId: { in: moIds }, ...liveCutting }, select: { moId: true, cutOrderNumber: true, isOpening: true, madeOutside: true }, orderBy: { isOpening: 'asc' } }),
    db.materialRequisition.findMany({ where: { moId: { in: moIds }, ...issuedMr }, select: { moId: true, mrNumber: true } }),
  ])
  const realCut = new Set(cut.filter((c) => !c.isOpening).map((c) => c.moId))
  const openingOnly = (moId: string) => !realCut.has(moId) && cut.some((c) => c.moId === moId && c.isOpening)
  for (const m of made) out.set(m.id, m.totalPackedQty > 0 ? 'pieces packed' : openingOnly(m.id) ? 'opening stock placed' : 'pieces cut')
  // Real cutting first (ordered so), then an opening cut record.
  for (const c of cut) if (!out.has(c.moId)) out.set(c.moId, c.madeOutside ? 'garments back from the job worker' : c.isOpening ? 'opening stock placed' : `cutting on ${c.cutOrderNumber}`)
  for (const r of issued) if (r.moId && !out.has(r.moId)) out.set(r.moId, `material issued on ${r.mrNumber}`)
  return out
}

/**
 * How many of the materials its BOM asks for are issued in full, by the rule
 * the window's Materials step ticks by: issued, less returned, at least what
 * is required.
 */
async function materialsInFull(db: Db, moId: string) {
  const { rows } = await materialPlan(db, moId)
  const needed = rows.filter((r) => r.required > 0)
  const inFull = needed.filter((r) => r.issued >= r.required - 0.0005).length
  return { items: needed.length, inFull, all: needed.length > 0 && inFull >= needed.length }
}

/** `fn` over `list` a few at a time, so a long list does not take every connection at once. */
async function fewAtATime<T, R>(list: T[], fn: (t: T) => Promise<R>, size = 8): Promise<R[]> {
  const out: R[] = []
  for (let i = 0; i < list.length; i += size) out.push(...(await Promise.all(list.slice(i, i + size).map(fn))))
  return out
}

export interface MoStageOf {
  stage: MoStage
  /** Part issued or issued: the materials its BOM asks for, and how many are issued in full. */
  materialItems?: number
  materialItemsInFull?: number
}

/** The stage of each of these orders, by id. `soStatus`: its sales order's, when it has one. */
export async function moStages(
  db: Db,
  mos: Array<{ id: string; status: MOStatus; totalCutQty: number; totalPackedQty: number; soStatus?: string | null; makeMode?: string | null }>,
): Promise<Map<string, MoStageOf>> {
  const out = new Map<string, MoStageOf>()
  const open: typeof mos = []
  for (const mo of mos) {
    if (mo.status === 'COMPLETED' || mo.status === 'CLOSED') out.set(mo.id, { stage: mo.status })
    else if (mo.status === 'DRAFT') out.set(mo.id, { stage: mo.soStatus && CLOSED_ORDER.includes(mo.soStatus) ? 'ORDER_CLOSED' : 'DRAFT' })
    else if (mo.totalPackedQty > 0) out.set(mo.id, { stage: 'PACKING' })
    else open.push(mo)
  }
  if (!open.length) return out
  const ids = open.map((m) => m.id)
  const [cutOn, askedOn, issuedOn] = await Promise.all([
    db.cuttingOrder.findMany({ where: { moId: { in: ids }, ...liveCutting }, select: { moId: true }, distinct: ['moId'] }),
    db.materialRequisition.findMany({ where: { moId: { in: ids }, ...askingMr }, select: { moId: true }, distinct: ['moId'] }),
    db.materialRequisition.findMany({ where: { moId: { in: ids }, ...issuedMr }, select: { moId: true }, distinct: ['moId'] }),
  ])
  const cut = new Set(cutOn.map((c) => c.moId))
  const asked = new Set(askedOn.map((m) => m.moId))
  const issued = new Set(issuedOn.map((m) => m.moId))
  const toCount: string[] = []
  const outsourced: typeof open = []
  for (const mo of open) {
    if (mo.totalCutQty > 0 || cut.has(mo.id)) out.set(mo.id, { stage: 'IN_PRODUCTION' })
    // A complete outsource: until its garments come back, where it stands is its Job Work Out, not requisitions.
    else if (mo.makeMode === 'COMPLETE_OUTSOURCE') outsourced.push(mo)
    else if (issued.has(mo.id)) toCount.push(mo.id)
    // Nothing made on it, and its sales order is over: only waiting to be closed.
    else if (mo.soStatus && CLOSED_ORDER.includes(mo.soStatus)) out.set(mo.id, { stage: 'ORDER_CLOSED' })
    else out.set(mo.id, { stage: asked.has(mo.id) ? 'ASKED' : 'NOT_ASKED' })
  }
  const counted = await fewAtATime(toCount, (id) => materialsInFull(db, id))
  toCount.forEach((id, i) => {
    const c = counted[i]
    out.set(id, { stage: c.all ? 'ISSUED' : 'PART_ISSUED', materialItems: c.items, materialItemsInFull: c.inFull })
  })
  const jw = await outsourceStages(db, outsourced.map((m) => m.id))
  for (const mo of outsourced) {
    const st = jw.get(mo.id)!
    // Nothing sent, and its sales order is over: only waiting to be closed.
    const nothingSent = st.stage === 'JW_NOT_ASKED' || st.stage === 'JW_ASKED'
    out.set(mo.id, nothingSent && mo.soStatus && CLOSED_ORDER.includes(mo.soStatus) ? { stage: 'ORDER_CLOSED' } : st)
  }
  return out
}

/**
 * The orders at a stage, for the list's Status filter. Part issued and issued
 * differ only by what the BOM asks for, so those are counted order by order
 * among the ones with something issued; `within` (search, brand, sales
 * order) narrows them first.
 */
export async function stageWhere(db: Db, stage: MoStage, within: Prisma.ManufacturingOrderWhereInput = {}): Promise<Prisma.ManufacturingOrderWhereInput> {
  switch (stage) {
    case 'DRAFT':
      return { AND: [{ status: 'DRAFT' }, soOpen] }
    case 'COMPLETED':
    case 'CLOSED':
      return { status: stage }
    case 'ORDER_CLOSED':
      return {
        AND: [
          soClosed,
          { OR: [{ status: 'DRAFT' }, { AND: [atMaterials, { materialRequisitions: { none: issuedMr } }] }] },
        ],
      }
    case 'PACKING':
      return { status: { in: ON_FLOOR }, totalPackedQty: { gt: 0 } }
    case 'IN_PRODUCTION':
      return { status: { in: ON_FLOOR }, totalPackedQty: { lte: 0 }, OR: [{ totalCutQty: { gt: 0 } }, { cuttingOrders: { some: liveCutting } }] }
    case 'NOT_ASKED':
      return { AND: [atMaterials, soOpen, notCompleteOutsource, { materialRequisitions: { none: askingMr } }] }
    case 'ASKED':
      return { AND: [atMaterials, soOpen, notCompleteOutsource, { materialRequisitions: { some: askingMr, none: issuedMr } }] }
    case 'JW_NOT_ASKED':
      return { AND: [atMaterials, soOpen, completeOutsource, { jobWorkOrders: { none: liveOutsource } }] }
    case 'JW_ASKED':
      return { AND: [atMaterials, soOpen, completeOutsource, { jobWorkOrders: { some: liveOutsource } }, { jobWorkOrders: { none: { ...liveOutsource, challans: { some: sentChallan } } } }] }
    case 'JW_PART_SENT':
    case 'JW_SENT': {
      const some = await db.manufacturingOrder.findMany({
        where: { AND: [within, atMaterials, completeOutsource, { jobWorkOrders: { some: { ...liveOutsource, challans: { some: sentChallan } } } }] },
        select: { id: true },
      })
      const st = await outsourceStages(db, some.map((m) => m.id))
      return { id: { in: some.filter((m) => st.get(m.id)?.stage === stage).map((m) => m.id) } }
    }
    case 'PART_ISSUED':
    case 'ISSUED': {
      const some = await db.manufacturingOrder.findMany({
        where: { AND: [within, atMaterials, notCompleteOutsource, { materialRequisitions: { some: issuedMr } }] },
        select: { id: true },
      })
      const counted = await fewAtATime(some, (m) => materialsInFull(db, m.id))
      return { id: { in: some.filter((_, i) => counted[i].all === (stage === 'ISSUED')).map((m) => m.id) } }
    }
  }
}

/**
 * Standard use by colour (colour-wise BOM, 21 Dec 2026, plan 6.4): for each
 * line of an MO — a style in one colour — the materials its BOM gives that
 * colour (the common ones and its own), each at its quantity a piece, for the
 * pieces planned and for the pieces cut so far, size by size where the BOM has
 * a size's own quantity. Read only: what a colour should have used, to set
 * beside what the store issued and the floor cut.
 */
export async function standardUseByColour(db: Db, moId: string) {
  const mo = await db.manufacturingOrder.findUnique({
    where: { id: moId },
    select: {
      moNumber: true,
      lines: {
        orderBy: { id: 'asc' },
        select: {
          id: true,
          color: true,
          totalQty: true,
          style: { select: { code: true } },
          sizes: { select: { sizeId: true, qty: true } },
          bom: {
            select: {
              version: true,
              lines: {
                orderBy: { sortOrder: 'asc' },
                select: {
                  effectiveQty: true,
                  wastagePercent: true,
                  colors: true,
                  sizes: { select: { sizeId: true, effectiveQty: true } },
                  componentItem: {
                    select: {
                      id: true, code: true, name: true, ...ITEM_SHADE, decimalPlaces: true,
                      uom: { select: { symbol: true, decimalPlaces: true } },
                      category: { select: { name: true, parent: { select: { name: true } } } },
                    },
                  },
                },
              },
            },
          },
        },
      },
      // fabricUsed/wastage/isOpening: so a colour's actual cutting wastage can be set beside its
      // BOM's own wastage% (26 Dec 2026 audit) — not just the metres already shown in Style Costing.
      cuttingOrders: { where: { status: { not: 'CANCELLED' } }, select: { moLineId: true, actualPieces: true, sizeBreakup: true, fabricUsed: true, wastage: true, isOpening: true } },
    },
  })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  const round3 = (n: number) => Math.round(n * 1000) / 1000
  return mo.lines.map((l) => {
    // Cut so far, size by size where the cutting has sizes.
    const cuts = mo.cuttingOrders.filter((c) => c.moLineId === l.id)
    const cutBySize = new Map<string, number>()
    for (const c of cuts) {
      const b = c.sizeBreakup && typeof c.sizeBreakup === 'object' ? (c.sizeBreakup as Record<string, number>) : {}
      for (const [sizeId, q] of Object.entries(b)) cutBySize.set(sizeId, (cutBySize.get(sizeId) ?? 0) + Number(q))
    }
    const cut = cuts.reduce((t, c) => t + c.actualPieces, 0)
    const lines = l.bom ? linesForColour(l.bom.lines, l.color) : []
    const materials = new Map<string, { itemId: string; code: string; name: string; designNo: string | null; color: string | null; styleId: string | null; uom: string | null; places: number; category: string | null; own: boolean; perPiece: number; planned: number; cut: number }>()
    for (const b of lines) {
      const each = (sizeId: string) => Number(b.sizes.find((z) => z.sizeId === sizeId)?.effectiveQty ?? b.effectiveQty)
      const planned = l.sizes.length ? l.sizes.reduce((t, z) => t + z.qty * each(z.sizeId), 0) : l.totalQty * Number(b.effectiveQty)
      const cutUse = cutBySize.size ? [...cutBySize].reduce((t, [sizeId, q]) => t + q * each(sizeId), 0) : cut * Number(b.effectiveQty)
      const it = b.componentItem
      const m = materials.get(it.id) ?? {
        itemId: it.id,
        code: it.code,
        name: it.name,
        designNo: it.designNo,
        color: it.color,
        styleId: it.styleId,
        uom: it.uom?.symbol ?? null,
        places: qtyPlaces(it),
        // The group a material is shown under — its own category, main over sub (26 Dec 2026, Standard Use redesign).
        category: it.category?.name ?? it.category?.parent?.name ?? null,
        own: false,
        perPiece: 0,
        planned: 0,
        cut: 0,
      }
      // A line for this colour only (not every colour's): the colour's own material.
      m.own ||= b.colors.length > 0
      m.perPiece = round3(m.perPiece + Number(b.effectiveQty))
      m.planned = round3(m.planned + planned)
      m.cut = round3(m.cut + cutUse)
      materials.set(it.id, m)
    }

    /*
     * Planned vs actual wastage, fabric only (26 Dec 2026 audit: wastage% was
     * tracked actual-only, with nothing to set it beside). Planned is the
     * colour's own fabric line(s), weighted by how much each draws — a BOM
     * with one contrast fabric reads as one blended figure here, same as the
     * cost side already does. Actual is this colour's own cutting, net of
     * opening records (no lay was made for those, so they carry no wastage of
     * their own — same exclusion Style Costing's wastage figure already uses).
     */
    const fabricLines = lines.filter((b) => isFabricCategory(b.componentItem.category))
    const fabricWeight = fabricLines.reduce((t, b) => t + Number(b.effectiveQty), 0)
    const plannedWastagePercent = fabricWeight > 0 ? round3(fabricLines.reduce((t, b) => t + Number(b.effectiveQty) * Number(b.wastagePercent), 0) / fabricWeight) : null
    const ownCuts = cuts.filter((c) => !c.isOpening)
    const actualUsed = ownCuts.reduce((t, c) => t + Number(c.fabricUsed ?? 0), 0)
    const actualWastage = ownCuts.reduce((t, c) => t + Number(c.wastage ?? 0), 0)
    const actualWastagePercent = actualUsed > 0.0005 ? round3((actualWastage / actualUsed) * 100) : null

    return {
      lineId: l.id,
      colour: l.color,
      style: l.style.code,
      bomVersion: l.bom?.version ?? null,
      planned: l.totalQty,
      cut,
      materials: [...materials.values()],
      plannedWastagePercent,
      actualWastagePercent,
    }
  })
}
