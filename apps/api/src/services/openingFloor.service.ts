import type { Prisma, PrismaClient, ProcessKind, StepExecution, WipBucket } from '@prisma/client'
import { AppError } from '../middleware/errorHandler'
import { defaultBrand } from '../lib/brandRules'
import { runningPart } from '../lib/brandNumber'
import { findBom, orderForPlanning, PLANNABLE_ORDER_STATUSES } from './manufacturing.service'
import { trackedRoutings } from './styleTrack.service'
import { routingProblem } from './route.service'
import { ensureJobCards } from './jobCard.service'
import { balancesOf, keyOf as placeKey, lockMo, PLACE, postEvent, reverseEvent, sizeBalancesOf } from './wip.service'
import { syncProgress } from './floor.service'
import { closedPeriodWords, indianDay, stockLockedUpTo } from './stock.service'
import { reverseLinks, writeLinks, type LinkInput } from './sticker/traceLinks.service'
import { bundleMovesOf } from './sizeChanges.service'
import { bundleTail } from '@ld-erp/shared'
import { logger } from '../utils/logger'

/**
 * Opening work in progress on the Production Floor (docs/superpowers/specs/
 * 2026-12-15-opening-wip-on-floor-design.md §6, §7): which production order
 * each opening row of semi-finished garments goes on, and placing its pieces
 * there as bundles at their stage.
 *
 * The row's order reference is looked up, case and spaces ignored: an MO
 * number (way b, within the line's room), then a sales order number (its one
 * MO for the colour, or a new MO from the order line), then the old reference
 * of an opening MO made earlier for the same brand and customer (it grows).
 * An opening MO's own number is taken as its old reference would be (ruling,
 * 15 Dec 2026). Anything else, or nothing, makes a direct MO for opening (way a).
 * A number that is both a sales order's and an MO's is refused unless written
 * "MO …" or "SO …", which looks up only that kind (ruling, 15 Dec 2026).
 *
 * Placing never posts to the stock ledger (owner, 15 Dec 2026): each MO line
 * gets an opening cut record (cutting in name only, so bundles keep their
 * cutting link), each row a bundle and an OPENING event at its stage, and the
 * MO's cut total and progress follow. Everything runs in the caller's
 * transaction; one refused row stops the lot. A row dated in the closed period
 * (the books' lock) is refused, in the words a stock movement there is.
 */

type Db = PrismaClient | Prisma.TransactionClient
type Tx = Prisma.TransactionClient

/**
 * How an MO is made, read when it is needed: the routes file it lives in loads
 * the opening stock service, which loads this one, so a script that starts at
 * the opening stock service would otherwise meet a half-loaded module.
 */
const moMaker = () => import('../routes/production.routes')

export type OpeningFloorRow = {
  key: string
  rowNo: number
  styleId: string
  colour: string
  itemId: string
  sizeId: string
  qty: number
  departmentId: string
  unitWarehouseId: string | null
  status: 'OK' | 'HOLD' | 'REJECTED' | 'B_GRADE'
  orderRef: string | null
  brandId: string | null
  ownerCustomerId: string | null
  ownership: 'OWNED' | 'CUSTOMER'
  bundleRef: string | null
  openingDate: Date
  /**
   * Its finished item is made by the caller before the pieces are placed (a
   * sheet's new colour, made on import): the check does not ask for it yet.
   */
  itemMadeOnSave?: boolean
}

export type GoesTo = { way: 'EXISTING_MO' | 'NEW_FROM_SO' | 'GROW_OPENING_MO' | 'NEW_OPENING_MO'; moId: string | null; label: string; stepName: string }

/** Case and spaces ignored: " ord 114 " is ORD114. */
const squash = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, '').toLowerCase()
/**
 * "MO LDC-2627-0005" or "so ldc-2627-0005" (a space after it or not): the
 * kind of order the reference names, and the number after it. Sales and
 * production orders can share a number (ruling, 15 Dec 2026); with this in
 * front only that kind is looked up. When no order of that kind has the
 * number, the reference is taken whole, as an old order number may begin so.
 */
const kindNamed = (ref: string | null | undefined) => {
  const m = /^(mo|so)\s*(\S.*)$/i.exec((ref ?? '').trim())
  return m ? { kind: m[1].toUpperCase() as 'MO' | 'SO', number: squash(m[2]) } : null
}
const same = (a: string | null | undefined, b: string | null | undefined) => squash(a) === squash(b)
const uniq = <T>(xs: T[]) => [...new Set(xs)]
const breakupOf = (v: Prisma.JsonValue | null) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, number>) : {})

const moSelect = {
  id: true,
  moNumber: true,
  status: true,
  heldAt: true,
  holdReason: true,
  soId: true,
  brandId: true,
  customerId: true,
  isJobWork: true,
  openingRef: true,
  openingEntryId: true,
  routingId: true,
  routing: { select: { id: true, code: true, styleId: true, category: true, style: { select: { code: true } } } },
  so: { select: { customerId: true } },
  steps: { orderBy: { sequence: 'asc' as const }, select: { id: true, sequence: true, name: true, kind: true, execution: true, skippedAt: true, departmentId: true } },
  lines: { select: { id: true, styleId: true, color: true, totalQty: true, sizes: { select: { sizeId: true, qty: true } } } },
  cuttingOrders: { where: { status: { not: 'CANCELLED' as const } }, select: { moLineId: true, status: true, sizeBreakup: true, plannedBreakup: true } },
} satisfies Prisma.ManufacturingOrderSelect
type MoFacts = Prisma.ManufacturingOrderGetPayload<{ select: typeof moSelect }>

/** Made for opening pieces, not from a sales order: its plan is its opening pieces, and it grows. */
const isOpeningMo = (m: MoFacts) => !m.soId && (!!m.openingEntryId || !!m.openingRef)

type Step = { departmentId: string; name: string; kind: ProcessKind; execution: StepExecution; skippedAt?: Date | null }

type Target =
  | { way: 'EXISTING_MO' | 'GROW_OPENING_MO'; mo: MoFacts }
  | { way: 'NEW_FROM_SO'; soId: string; soNumber: string; routingId: string }
  | { way: 'NEW_OPENING_MO'; ref: string | null; brandId: string; customerId: string | null; isJobWork: boolean; routingId: string }

interface Decision {
  row: OpeningFloorRow
  problems: string[]
  target: Target | null
  /** Rows of one call with the same group share one MO. */
  group: string
  /** The style's own spelling of the colour, as the MO line carries it. */
  colour: string
  stepName: string
  label: string
}

/** The first stage of the route a process works, not left out. */
const stageOn = <T extends Step>(steps: T[], departmentId: string) => steps.find((s) => !s.skippedAt && s.departmentId === departmentId) ?? null

/** Where the pieces sit (rulings 2026-12-15): OK at cutting is done there, ready to send on; elsewhere in hand. */
const bucketOf = (status: OpeningFloorRow['status'], kind: ProcessKind): WipBucket =>
  status === 'HOLD' || status === 'REJECTED' ? 'REJECTED' : status === 'B_GRADE' ? 'B_GRADE' : kind === 'CUTTING' ? 'DONE' : 'WIP'
const STATUS_WORD: Record<OpeningFloorRow['status'], string> = { OK: '', HOLD: 'Hold', REJECTED: 'Rejected', B_GRADE: 'B-Grade' }

const noBom = (style: string, colour: string) => `${style} in ${colour} has no approved BOM. Approve one in Masters → Bill of Materials.`
const notOnRoute = (process: string, whose: string, steps: Array<{ name: string }>) => `${process} is not on ${whose}'s route (${steps.map((s) => s.name).join(' → ')}).`
/**
 * Pieces at a unit are not entered as opening stock (ruling, 15 Dec 2026; spec §15): their return
 * would set against no challan of ours (ITC-04). One message for a stage done outside with no unit
 * named and for a row whose Location is a unit's store.
 */
const outside = (stage: string) =>
  `${stage} is done outside. Pieces at a unit are not entered as opening stock: enter them at the stage after it once they are back, or at the stage before if they have not gone out yet.`

/** Every row's way and stage, or why not — read only. */
async function decide(db: Db, rows: OpeningFloorRow[]): Promise<Decision[]> {
  const [styles, sizes, departments, brands, customers] = await Promise.all([
    db.style.findMany({
      where: { id: { in: uniq(rows.map((r) => r.styleId)) } },
      select: { id: true, code: true, category: true, assignedRoutingId: true, colors: true, isActive: true, stage: true, sizeGroupId: true, brandId: true, brand: { select: { name: true, type: true, isActive: true } } },
    }),
    db.size.findMany({ where: { id: { in: uniq(rows.map((r) => r.sizeId)) } }, select: { id: true, code: true, sizeGroupId: true } }),
    db.department.findMany({ where: { id: { in: uniq(rows.map((r) => r.departmentId)) } }, select: { id: true, name: true } }),
    db.brand.findMany({ where: { id: { in: uniq(rows.map((r) => r.brandId).filter((x): x is string => !!x)) } }, select: { id: true, name: true, type: true, isActive: true } }),
    db.customer.findMany({ where: { id: { in: uniq(rows.map((r) => r.ownerCustomerId).filter((x): x is string => !!x)) } }, select: { id: true, name: true, isActive: true } }),
  ])
  const styleOf = new Map(styles.map((s) => [s.id, s]))
  const sizeOf = new Map(sizes.map((s) => [s.id, s]))
  const deptOf = new Map(departments.map((d) => [d.id, d]))
  const brandOf = new Map(brands.map((b) => [b.id, b]))
  const customerOf = new Map(customers.map((c) => [c.id, c]))
  const tracked = await trackedRoutings(db, styles.map((s) => ({ id: s.id, category: s.category })))
  const fallbackBrand = await defaultBrand(db as Tx).catch(() => null)
  // The books' lock, read once: the same day outsideLock (stock.service) refuses stock up to.
  const lock = await stockLockedUpTo(db as Tx)

  // The references: MO numbers, sales order numbers, opening MOs' old references — each as typed,
  // and, after an "MO" or "SO" in front, the number that follows.
  const refs = uniq(rows.flatMap((r) => [squash(r.orderRef), kindNamed(r.orderRef)?.number ?? '']).filter(Boolean))
  const byNumber = refs.length ? await db.manufacturingOrder.findMany({ where: { OR: refs.map((r) => ({ moNumber: { equals: r, mode: 'insensitive' as const } })) }, select: moSelect }) : []
  const moByRef = new Map(byNumber.map((m) => [squash(m.moNumber), m]))
  const sos = refs.length
    ? await db.salesOrder.findMany({
        where: { OR: refs.map((r) => ({ soNumber: { equals: r, mode: 'insensitive' as const } })) },
        select: { id: true, soNumber: true, status: true, isJobWork: true, customerId: true, cancelRequestedAt: true, customer: { select: { name: true } } },
      })
    : []
  const soByRef = new Map(sos.map((s) => [squash(s.soNumber), s]))
  // An opening MO named by its number goes as its old reference would: that reference is looked up too.
  const oldRefs = uniq([...refs, ...byNumber.filter(isOpeningMo).map((m) => squash(m.openingRef)).filter(Boolean)])
  const openingIds = oldRefs.length
    ? await (db as Tx).$queryRaw<Array<{ id: string }>>`SELECT id FROM ld_erp.manufacturing_orders WHERE "openingRef" IS NOT NULL AND status NOT IN ('CLOSED', 'COMPLETED') AND lower(regexp_replace("openingRef", '\\s', '', 'g')) = ANY(${oldRefs})`
    : []
  const openingMos = openingIds.length ? await db.manufacturingOrder.findMany({ where: { id: { in: openingIds.map((o) => o.id) } }, select: moSelect, orderBy: { createdAt: 'asc' } }) : []

  // Read once each: a sales order's planning and open MOs; a style and colour's BOM and finished item.
  const soFacts = new Map<string, Promise<{ planning: Awaited<ReturnType<typeof orderForPlanning>>; mos: MoFacts[] }>>()
  const factsOf = (soId: string) => {
    if (!soFacts.has(soId)) {
      soFacts.set(soId, (async () => ({ planning: await orderForPlanning(db, soId), mos: await db.manufacturingOrder.findMany({ where: { soId, status: { notIn: ['CLOSED', 'COMPLETED'] } }, select: moSelect }) }))())
    }
    return soFacts.get(soId)!
  }
  const memo = new Map<string, Promise<unknown>>()
  const once = <T>(key: string, f: () => Promise<T>) => {
    if (!memo.has(key)) memo.set(key, f())
    return memo.get(key) as Promise<T>
  }
  const bomOf = (styleId: string, colour: string) => once(`bom|${styleId}|${squash(colour)}`, () => findBom(db, styleId, colour || null))
  const finishedOf = (styleId: string, colour: string, coloured: boolean) =>
    once(`fg|${styleId}|${squash(colour)}`, () =>
      db.item.findFirst({ where: { styleId, type: 'FINISHED_GOOD', isActive: true, variants: { none: {} }, ...(coloured ? { color: { equals: colour, mode: 'insensitive' as const } } : {}) }, select: { id: true } }),
    )

  // Room already taken by earlier rows of this call: MO line and size, or sales order line and size.
  const taken = new Map<string, number>()
  const take = (k: string, n: number) => taken.set(k, (taken.get(k) ?? 0) + n)

  const out: Decision[] = []
  for (const row of rows) {
    const problems: string[] = []
    const d: Decision = { row, problems, target: null, group: '', colour: row.colour.trim(), stepName: '', label: '' }
    out.push(d)
    const style = styleOf.get(row.styleId)
    const size = sizeOf.get(row.sizeId)
    const dept = deptOf.get(row.departmentId)
    // Dated in the closed period: refused as any opening stock is (spec §12), by the India day, though no stock moves.
    if (lock && indianDay(row.openingDate) <= lock) problems.push(closedPeriodWords(lock))
    if (!style) problems.push('Give the style the pieces are of.')
    if (!size) problems.push('Give the size of the pieces.')
    if (!dept) problems.push('Give the process the pieces are at.')
    if (!Number.isInteger(row.qty) || row.qty <= 0) problems.push('The pieces are a whole number more than nought.')
    if (!style || !size || !dept) continue
    const colour = style.colors.find((c) => same(c, row.colour)) ?? (style.colors.length ? null : row.colour.trim())
    if (colour === null) problems.push(`${style.code} does not come in ${row.colour}. Its colours: ${style.colors.join(', ')}.`)
    else d.colour = colour
    if (size.sizeGroupId !== style.sizeGroupId) problems.push(`Size ${size.code} is not in ${style.code}'s size run.`)
    if (problems.length) continue
    const pieces = row.qty

    // The customer's pieces go only on that customer's job work.
    const customer = row.ownerCustomerId ? customerOf.get(row.ownerCustomerId) : null
    const theirsFits = (jobWorkFor: string | null, what: string) => {
      if (row.ownership === 'CUSTOMER' && jobWorkFor !== row.ownerCustomerId) problems.push(`${what} is not ${customer?.name ?? 'the customer'}'s job work, so pieces of their material do not go on it.`)
    }
    const stageAt = <T extends Step>(steps: T[], whose: string) => {
      const step = stageOn(steps, row.departmentId)
      if (!step) problems.push(notOnRoute(dept.name, whose, steps.filter((s) => !s.skippedAt)))
      // Every way places through here, so a row at a unit's store is never placed.
      else if (step.execution === 'OUTSOURCED' || row.unitWarehouseId) problems.push(outside(step.name))
      else d.stepName = step.name
      return step
    }
    // A line the MO does not have yet, made as a direct order's line is.
    const newLineFits = async () => {
      if (!style.isActive) problems.push(`${style.code} is switched off in Masters → Styles, so nothing is made in it.`)
      if (style.stage === 'DEVELOPMENT') problems.push(`${style.code} is still in sampling, so it cannot have a BOM, route or order yet.`)
      if (!(await bomOf(style.id, d.colour))) problems.push(noBom(style.code, d.colour))
      if (!row.itemMadeOnSave && !(await finishedOf(style.id, d.colour, style.colors.length > 0))) {
        problems.push(`${style.code} ${d.colour} has no finished item yet, to book its pieces in as: add it first (Masters → Items & Products).`)
      }
    }
    // Way (b), or an opening MO growing: the order must be open for it, and have the stage.
    const onMo = (mo: MoFacts, way: 'EXISTING_MO' | 'GROW_OPENING_MO') => {
      const n = mo.moNumber
      if (mo.status === 'DRAFT') problems.push(`${n} is still a draft: release it first.`)
      else if (mo.status === 'CLOSED' || mo.status === 'COMPLETED') problems.push(`${n} is ${mo.status.toLowerCase()}, so nothing more goes on it.`)
      else if (mo.heldAt) problems.push(`${n} is on hold${mo.holdReason ? ` (${mo.holdReason})` : ''}: resume it first.`)
      else if (!mo.steps.length) problems.push(`${n} has no route, so its pieces are not tracked step by step. Pick a routing for it first.`)
      if (problems.length) return null
      d.target = { way, mo }
      d.group = `mo|${mo.id}`
      const step = stageAt(mo.steps, n)
      const line = mo.lines.find((l) => l.styleId === style.id && same(l.color, d.colour))
      if (way === 'GROW_OPENING_MO') return { step, line }
      theirsFits(mo.isJobWork ? (mo.so?.customerId ?? mo.customerId) : null, n)
      if (!line) problems.push(`${n} has no line for ${style.code} in ${d.colour}.`)
      else if (!line.sizes.some((z) => z.sizeId === size.id)) problems.push(`${n} has no size ${size.code} on ${style.code} in ${d.colour}.`)
      else {
        // Room: planned − cut (opening pieces included, their cut records carry them) − out with cutters.
        const mine = mo.cuttingOrders.filter((c) => c.moLineId === line.id)
        const cut = mine.reduce((t, c) => t + Number(breakupOf(c.sizeBreakup)[size.id] ?? 0), 0)
        const out = mine.filter((c) => c.status === 'IN_PROGRESS').reduce((t, c) => t + Number(breakupOf(c.plannedBreakup)[size.id] ?? 0), 0)
        const k = `mo|${line.id}|${size.id}`
        const room = (line.sizes.find((z) => z.sizeId === size.id)?.qty ?? 0) - cut - out - (taken.get(k) ?? 0)
        if (pieces > room) problems.push(`${n} has only ${Math.max(0, room)} of size ${size.code} left to place`)
        else if (!problems.length) take(k, pieces)
      }
      return { step, line }
    }
    // The style's route, as a new MO takes it (the same lookup as the opening check): it must start at cutting.
    const routeOf = () => {
      const routing = tracked.get(style.id)?.routing ?? null
      if (!routing) problems.push(`${style.code} has no route yet, so where its pieces can be is not known. Set one in Masters → Routings, then enter its semi-finished stock.`)
      else if (routing.steps[0]?.operation.kind !== 'CUTTING') problems.push(`${routing.code} does not start with cutting. Fix it in Masters → Routings first.`)
      else stageAt(routeSteps(routing), style.code)
      return routing
    }
    const label = (way: GoesTo['way'], ref?: string) =>
      way === 'EXISTING_MO' || way === 'GROW_OPENING_MO'
        ? `${(d.target as { mo: MoFacts }).mo.moNumber} (${way === 'EXISTING_MO' ? 'made before' : 'opening, adds to it'}) · ${d.stepName}`
        : way === 'NEW_FROM_SO'
          ? `New production order for ${ref}`
          : `New production order (opening)${ref ? ` · ref ${ref}` : ''}`

    let ref = (row.orderRef ?? '').trim()
    let key = squash(ref)
    // "MO …" or "SO …" in front: only that kind of order, when one has the number. Otherwise the
    // reference as typed; a number that is both a sales order's and a production order's is not
    // guessed at (ruling, 15 Dec 2026).
    const kind = kindNamed(ref)
    const kindMo = kind?.kind === 'MO' ? moByRef.get(kind.number) : undefined
    const kindSo = kind?.kind === 'SO' ? soByRef.get(kind.number) : undefined
    const mo = kindMo ?? (kindSo || !key ? undefined : moByRef.get(key))
    const so = kindSo ?? (kindMo || !key ? undefined : soByRef.get(key))
    if (mo && so) {
      problems.push(`${ref} is the number of both a sales order and a production order. Write it as MO ${ref} or SO ${ref}.`)
      continue
    }
    // An opening MO's own number: taken as its old reference would be (way a, below).
    const named = mo && isOpeningMo(mo) ? mo : undefined
    if (mo && !named) {
      onMo(mo, 'EXISTING_MO')
      if (!problems.length) d.label = label('EXISTING_MO')
      continue
    }
    if (so) {
      const facts = await factsOf(so.id)
      const of = facts.mos.filter((m) => m.lines.some((l) => l.styleId === style.id && same(l.color, d.colour)))
      if (of.length > 1) problems.push(`${so.soNumber} has several production orders for this colour; give the MO number`)
      else if (of.length === 1) {
        onMo(of[0], 'EXISTING_MO')
        if (!problems.length) d.label = label('EXISTING_MO')
        continue
      }
      if (problems.length) continue
      // None: a new MO from the sales order line, planned as its sizes not yet planned.
      if (!(PLANNABLE_ORDER_STATUSES as readonly string[]).includes(so.status)) {
        problems.push(so.status === 'DRAFT' ? `${so.soNumber} is still a draft. Confirm it before planning production.` : `${so.soNumber} is ${so.status.toLowerCase().replace(/_/g, ' ')}, so nothing more is to be made for it.`)
      } else if (so.cancelRequestedAt) {
        problems.push(`${so.soNumber} has a cancellation waiting for approval, so nothing more is planned for it. Approve or withdraw the cancellation first.`)
      }
      const line = facts.planning.lines.find((l) => l.style?.id === style.id && same(l.color, d.colour))
      const z = line?.sizes.find((s) => s.sizeId === size.id)
      if (!line) problems.push(`${so.soNumber} has no line for ${style.code} in ${d.colour}.`)
      else if (!line.bom) problems.push(noBom(style.code, d.colour))
      else if (!z) problems.push(`${so.soNumber} has no size ${size.code} on ${style.code} in ${d.colour}.`)
      else if (pieces > z.remaining - (taken.get(`so|${line.soLineId}|${size.id}`) ?? 0)) {
        problems.push(`${so.soNumber} has only ${Math.max(0, z.remaining - (taken.get(`so|${line.soLineId}|${size.id}`) ?? 0))} of size ${size.code} left to plan`)
      }
      if (style.stage === 'DEVELOPMENT') problems.push(`${style.code} is still in sampling, so it cannot have a BOM, route or order yet.`)
      theirsFits(so.isJobWork ? so.customerId : null, so.soNumber)
      const routing = routeOf()
      if (problems.length || !routing || !line) continue
      take(`so|${line.soLineId}|${size.id}`, pieces)
      d.target = { way: 'NEW_FROM_SO', soId: so.id, soNumber: so.soNumber, routingId: routing.id }
      d.group = `so|${so.id}|${routing.id}`
      d.label = label('NEW_FROM_SO', so.soNumber)
      continue
    }

    // Way (a): the row's brand; empty, the style's own; the style without one, the default own brand.
    const given = row.brandId ? brandOf.get(row.brandId) : undefined
    const styleBrand = style.brandId && style.brand && style.brand.type !== 'CUSTOM' ? { id: style.brandId, name: style.brand.name, isActive: style.brand.isActive } : null
    const brand = row.brandId ? given : (styleBrand ?? (fallbackBrand ? { ...fallbackBrand, isActive: true } : null))
    if (row.brandId && !given) problems.push('That brand does not exist.')
    else if (!brand) problems.push('No brand of your own is set up. Add one in Masters → In House Brands.')
    else if (!brand.isActive) problems.push(`The brand ${brand.name} is switched off.`)
    else if (given && given.type === 'CUSTOM') problems.push(`${given.name} is a customer's brand. Give one of your own, from Masters → In House Brands.`)
    else if (styleBrand && styleBrand.id !== brand.id) problems.push(`${style.code} is a ${styleBrand.name} style, and the brand given is ${brand.name}. Give ${styleBrand.name}, or leave the brand empty.`)
    if (row.ownerCustomerId && !customer) problems.push('That customer does not exist.')
    else if (customer && !customer.isActive) problems.push(`${customer.name} is switched off in Masters → Customers.`)
    else if (row.ownership === 'CUSTOMER' && !customer) problems.push("Give the customer whose material it is.")
    if (problems.length || !brand) continue
    const customerId = customer?.id ?? null
    const isJobWork = row.ownership === 'CUSTOMER'
    const routing = tracked.get(style.id)?.routing ?? null
    const sameOwner = (m: MoFacts) => m.brandId === brand.id && (m.customerId ?? null) === customerId && m.isJobWork === isJobWork
    // An opening MO named by its number grows when its brand and customer are the row's; otherwise
    // the row goes as that MO's old reference would — to that brand's order of it, or a new one.
    if (named && !sameOwner(named)) {
      ref = named.openingRef ?? ''
      key = squash(ref)
    }
    // The opening MO made earlier with this reference, brand and customer: the one with this line,
    // else this style, else this style's route. Another route makes a separate order.
    const mine = key ? openingMos.filter((m) => same(m.openingRef, key) && sameOwner(m)) : []
    const grow =
      (named && sameOwner(named) ? named : undefined) ??
      mine.find((m) => m.lines.some((l) => l.styleId === style.id && same(l.color, d.colour))) ??
      mine.find((m) => m.lines.some((l) => l.styleId === style.id)) ??
      mine.find((m) => !!routing && m.routingId === routing.id)
    if (grow) {
      const at = onMo(grow, 'GROW_OPENING_MO')
      if (at && !at.line) {
        await newLineFits()
        // A new style on it must suit its route, as on any order.
        const misfit = grow.routing ? routingProblem(grow.routing, [{ id: style.id, code: style.code, category: style.category, assignedRoutingId: style.assignedRoutingId }]) : null
        if (misfit) problems.push(`${grow.routing!.code}, the route of ${grow.moNumber}, does not suit ${style.code}. ${misfit}`)
      }
      if (!problems.length) d.label = label('GROW_OPENING_MO')
      continue
    }
    await newLineFits()
    routeOf()
    if (problems.length || !routing) continue
    d.target = { way: 'NEW_OPENING_MO', ref: ref || null, brandId: brand.id, customerId, isJobWork, routingId: routing.id }
    d.group = `new|${key}|${brand.id}|${customerId ?? ''}|${isJobWork}|${routing.id}`
    d.label = label('NEW_OPENING_MO', ref)
  }
  return out
}

/** A routing's steps as an MO would take them (applyRouting): named for their process. */
const routeSteps = (r: { steps: Array<{ departmentId: string; execution: StepExecution; operation: { name: string; kind: ProcessKind } }> }): Step[] =>
  r.steps.map((s) => ({ departmentId: s.departmentId, name: s.operation.name, kind: s.operation.kind, execution: s.execution }))

/**
 * Where each row's pieces would go — the "Goes to" of the check step — or why
 * they cannot, keyed by the row's key. Nothing is written.
 */
export async function planOpeningFloor(db: Db, rows: OpeningFloorRow[]): Promise<Map<string, { goesTo: GoesTo | null; problems: string[] }>> {
  const decided = await decide(db, rows)
  return new Map(
    decided.map((d) => [
      d.row.key,
      {
        problems: d.problems,
        goesTo:
          d.target && !d.problems.length
            ? { way: d.target.way, moId: 'mo' in d.target ? d.target.mo.id : null, label: d.label, stepName: d.stepName }
            : null,
      },
    ]),
  )
}

/** The rows of one MO line: one style in one colour. */
function byLine(ds: Decision[]) {
  const out = new Map<string, Decision[]>()
  for (const d of ds) {
    const k = `${d.row.styleId}|${squash(d.colour)}`
    out.set(k, [...(out.get(k) ?? []), d])
  }
  return [...out.values()]
}

/** Pieces by size over these rows. */
function bySize(ds: Decision[]) {
  const out = new Map<string, number>()
  for (const d of ds) out.set(d.row.sizeId, (out.get(d.row.sizeId) ?? 0) + d.row.qty)
  return [...out.entries()].map(([sizeId, qty]) => ({ sizeId, qty }))
}

/** A direct MO for opening pieces, released on the style's route; its plan is exactly these pieces. */
async function newOpeningMo(tx: Tx, t: Extract<Target, { way: 'NEW_OPENING_MO' }>, ds: Decision[], entry: { id: string; number: string }, userId: string) {
  const { createMo, createMoSchema } = await moMaker()
  const mo = await createMo(
    tx,
    createMoSchema.parse({
      brandId: t.brandId,
      purpose: t.customerId ? 'CUSTOMER' : 'STOCK',
      customerId: t.customerId,
      isJobWork: t.isJobWork,
      routingId: t.routingId,
      release: true,
      notes: `Opening stock ${entry.number}`,
      lines: byLine(ds).map((l) => ({ styleId: l[0].row.styleId, color: l[0].colour, sizes: bySize(l) })),
    }),
    userId,
  )
  await tx.manufacturingOrder.update({ where: { id: mo.id }, data: { openingRef: t.ref, openingEntryId: entry.id } })
  return mo.id
}

/** A new MO from the sales order: each of its lines these rows are of, planned as the sizes not yet planned. */
async function newMoFromSo(tx: Tx, t: Extract<Target, { way: 'NEW_FROM_SO' }>, ds: Decision[], entry: { id: string; number: string }, userId: string) {
  const { lines } = await orderForPlanning(tx, t.soId)
  const wanted = lines.filter((l) => ds.some((d) => l.style?.id === d.row.styleId && same(l.color, d.colour)))
  const { createMo, createMoSchema } = await moMaker()
  const mo = await createMo(
    tx,
    createMoSchema.parse({
      soId: t.soId,
      routingId: t.routingId,
      release: true,
      lines: wanted.map((l) => ({ soLineId: l.soLineId, sizes: l.sizes.filter((z) => z.remaining > 0).map((z) => ({ sizeId: z.sizeId, qty: z.remaining })) })),
    }),
    userId,
  )
  await tx.manufacturingOrder.update({ where: { id: mo.id }, data: { openingEntryId: entry.id } })
  return mo.id
}

/** An opening MO grows by these pieces: a new line for a new colour, more of a size on a line it has. */
async function growOpeningMo(tx: Tx, moId: string, ds: Decision[]) {
  const lines = await tx.mOLine.findMany({ where: { moId }, select: { id: true, styleId: true, color: true } })
  for (const l of byLine(ds)) {
    const { styleId } = l[0].row
    const line = lines.find((x) => x.styleId === styleId && same(x.color, l[0].colour))
    const sizes = bySize(l)
    const pieces = sizes.reduce((t, z) => t + z.qty, 0)
    if (!line) {
      const bom = await findBom(tx, styleId, l[0].colour || null)
      await tx.mOLine.create({ data: { moId, styleId, color: l[0].colour, totalQty: pieces, bomId: bom?.id ?? null, sizes: { create: sizes } } })
      continue
    }
    for (const z of sizes) {
      await tx.mOLineSize.upsert({ where: { moLineId_sizeId: { moLineId: line.id, sizeId: z.sizeId } }, create: { moLineId: line.id, ...z }, update: { qty: { increment: z.qty } } })
    }
    await tx.mOLine.update({ where: { id: line.id }, data: { totalQty: { increment: pieces } } })
  }
  const total = await tx.mOLine.aggregate({ where: { moId }, _sum: { totalQty: true } })
  await tx.manufacturingOrder.update({ where: { id: moId }, data: { totalPlannedQty: total._sum.totalQty ?? 0 } })
  await ensureJobCards(tx, moId)
}

/**
 * The pieces onto the floor: an opening cut record per MO line (completed, its
 * pieces by size, numbered OPEN/<order>/<nn>), a bundle per row with its old
 * reference, and an OPENING event per row at its stage, dated its opening date,
 * with nobody named. One event per row, not per stage, so one row can be taken
 * back while another of the same stage has moved on (spec §9).
 */
async function putOnFloor(tx: Tx, moId: string, ds: Decision[], entry: { id: string; number: string }, userId: string) {
  await lockMo(tx, moId)
  const mo = await tx.manufacturingOrder.findUniqueOrThrow({
    where: { id: moId },
    select: { id: true, moNumber: true, steps: { orderBy: { sequence: 'asc' }, select: { id: true, departmentId: true, name: true, kind: true, execution: true, skippedAt: true } }, lines: { select: { id: true, styleId: true, color: true } } },
  })
  const prefix = `OPEN/${runningPart(mo.moNumber)}/`
  const [last, numbered] = await Promise.all([
    tx.productionBundle.aggregate({ where: { moId }, _max: { bundleNo: true } }),
    tx.cuttingOrder.findMany({ where: { cutOrderNumber: { startsWith: prefix } }, select: { cutOrderNumber: true } }),
  ])
  let bundleNo = last._max.bundleNo ?? 0
  let cutNo = Math.max(0, ...numbered.map((c) => Number(c.cutOrderNumber.slice(prefix.length)) || 0))
  const placed = new Map<string, { moId: string; bundleId: string; code: string; cuttingId: string }>()
  const links: LinkInput[] = []
  let total = 0
  for (const l of byLine(ds)) {
    const line = mo.lines.find((x) => x.styleId === l[0].row.styleId && same(x.color, l[0].colour))
    if (!line) throw new AppError(`${mo.moNumber} has no line for row ${l[0].row.rowNo}.`, 500, 'OPENING_NO_LINE')
    const sizes = bySize(l)
    const pieces = sizes.reduce((t, z) => t + z.qty, 0)
    cutNo += 1
    const cut = await tx.cuttingOrder.create({
      data: {
        cutOrderNumber: `${prefix}${String(cutNo).padStart(2, '0')}`,
        moId,
        moLineId: line.id,
        cutDate: new Date(Math.min(...l.map((d) => d.row.openingDate.getTime()))),
        plannedPieces: pieces,
        actualPieces: pieces,
        sizeBreakup: Object.fromEntries(sizes.map((z) => [z.sizeId, z.qty])),
        status: 'COMPLETED',
        isOpening: true,
        notes: `Opening stock ${entry.number}`,
        createdById: userId,
      },
    })
    for (const d of l) {
      const step = stageOn(mo.steps, d.row.departmentId)
      if (!step) throw new AppError(`Row ${d.row.rowNo}: that process is not on ${mo.moNumber}'s route.`, 500, 'OPENING_NO_STAGE')
      bundleNo += 1
      const bundle = await tx.productionBundle.create({
        data: {
          code: `${mo.moNumber}-B${String(bundleNo).padStart(3, '0')}`,
          bundleNo,
          moId,
          moLineId: line.id,
          cuttingOrderId: cut.id,
          sizeId: d.row.sizeId,
          qty: d.row.qty,
          oldRef: d.row.bundleRef?.trim() || null,
          // Already on the floor before the ERP (Step 1, the owner's decision 6): an existing bundle, not scanned.
          confirmedAt: new Date(),
          confirmedHow: 'EXISTING',
        },
      })
      // The bundle's first link, as a lay's bundles have (docs/16 §2.2).
      links.push({ parentKind: 'LAY', parentCode: cut.cutOrderNumber, childKind: 'BUNDLE', childCode: bundle.code, qty: bundle.qty, uom: 'pcs', eventType: 'BUNDLE', eventId: bundle.id })
      await postEvent(tx, {
        moId,
        type: 'OPENING',
        stepId: step.id,
        eventDate: d.row.openingDate,
        contractorId: null,
        cuttingOrderId: cut.id,
        notes: [`Opening stock ${entry.number}`, STATUS_WORD[d.row.status]].filter(Boolean).join(' · '),
        createdById: userId,
        moves: [{ stepId: step.id, bundleId: bundle.id, bucket: bucketOf(d.row.status, step.kind), qty: d.row.qty }],
      })
      placed.set(d.row.key, { moId, bundleId: bundle.id, code: bundle.code, cuttingId: cut.id })
    }
    total += pieces
  }
  await writeLinks(tx, links)
  // Counted as cut: the cutting guard reads the stored total (cutting.service), and the figures the ledger.
  await tx.manufacturingOrder.update({ where: { id: moId }, data: { totalCutQty: { increment: total } } })
  await syncProgress(tx, moId)
  return { moNumber: mo.moNumber, placed }
}

/**
 * Places the rows on the floor, inside the caller's transaction. Refused as a
 * whole when any row is (planOpeningFloor says why). An MO it makes — new for
 * opening, or from a sales order — is marked as made by this entry; an MO made
 * before never is (ruling, 15 Dec 2026), so taking the entry back removes only
 * what it made. Each row comes back with its bundle and the opening cut record
 * it hangs off: one call's bundles on an order are exactly those cuts', so
 * their stickers print by them (a short link, however many bundles).
 */
export async function placeOpeningFloor(
  tx: Tx,
  rows: OpeningFloorRow[],
  entry: { id: string; number: string },
  userId: string,
): Promise<{ mos: Array<{ id: string; moNumber: string; made: boolean }>; placed: Map<string, { moId: string; bundleId: string; code: string; cuttingId: string }> }> {
  // The orders it goes on are locked first, then every row is checked again: their room is read
  // under the lock, as a cutting's is, so two entries saved at once cannot both take the last pieces.
  const first = await decide(tx, rows)
  const onOrders = uniq(first.flatMap((d) => (d.target && 'mo' in d.target ? [d.target.mo.id] : []))).sort()
  for (const id of onOrders) await lockMo(tx, id)
  const decided = onOrders.length ? await decide(tx, rows) : first
  const refused = decided.find((d) => d.problems.length || !d.target)
  if (refused) throw new AppError(`Row ${refused.row.rowNo}: ${refused.problems[0] ?? 'it cannot be placed on the floor'}`, 400, 'OPENING_NOT_PLACED')
  const groups = new Map<string, Decision[]>()
  for (const d of decided) groups.set(d.group, [...(groups.get(d.group) ?? []), d])
  const mos: Array<{ id: string; moNumber: string; made: boolean }> = []
  const placed = new Map<string, { moId: string; bundleId: string; code: string; cuttingId: string }>()
  for (const ds of groups.values()) {
    const t = ds[0].target!
    let moId: string
    if (t.way === 'NEW_OPENING_MO') moId = await newOpeningMo(tx, t, ds, entry, userId)
    else if (t.way === 'NEW_FROM_SO') moId = await newMoFromSo(tx, t, ds, entry, userId)
    else {
      moId = t.mo.id
      const growing = ds.filter((d) => d.target?.way === 'GROW_OPENING_MO')
      if (growing.length) await growOpeningMo(tx, moId, growing)
    }
    const done = await putOnFloor(tx, moId, ds, entry, userId)
    // Made by this entry only when it made it (ruling 1): an MO made before, or grown, never is.
    mos.push({ id: moId, moNumber: done.moNumber, made: t.way === 'NEW_OPENING_MO' || t.way === 'NEW_FROM_SO' })
    for (const [k, v] of done.placed) placed.set(k, v)
  }
  return { mos, placed }
}

// ─── Taking back (spec §9) ───────────────────────────────────────

/**
 * Every place the bundle's pieces are now, in words: "10 on the way to
 * Washing", "4 done at Stitching (Raju Washers)".
 */
async function whereNow(tx: Tx, moId: string, bundleId: string) {
  const here = (await balancesOf(tx, moId)).filter((b) => b.bundleId === bundleId && b.qty > 0)
  const [steps, vendors] = await Promise.all([
    tx.mOStep.findMany({ where: { id: { in: uniq(here.map((h) => h.stepId)) } }, select: { id: true, name: true } }),
    tx.supplier.findMany({ where: { id: { in: uniq(here.map((h) => h.vendorId).filter((v): v is string => !!v)) } }, select: { id: true, name: true } }),
  ])
  const name = (id: string) => steps.find((s) => s.id === id)?.name ?? 'another stage'
  const unit = (id: string | null) => (id ? ` (${vendors.find((v) => v.id === id)?.name ?? 'a unit'})` : '')
  return here.map((h) => `${h.qty} ${PLACE[h.bucket]} ${name(h.stepId)}${unit(h.vendorId)}`).join(', ') || 'none of them where they were placed'
}

/** Refused, naming the bundle and where its pieces went (spec §9). */
function movedOn(row: number, code: string, where: string, whole: boolean) {
  return new AppError(
    `Row ${row}'s bundle ${code} has moved on since it was entered: ${where} now. ` +
      (whole
        ? 'The entry cannot be taken back whole: take back its other rows on their own, or undo what came after first.'
        : 'Undo what came after it first (cancel the transfer, or undo the work recorded), then take it back.'),
    409,
    'MOVED_ON',
  )
}

/**
 * Nothing on the order but opening pieces, all taken back: no other floor event, no real cutting, and none of
 * the documents that hang off an order (transfers, receipts, requisitions, job work, garments, packages…).
 */
async function onlyOpening(tx: Tx, moId: string) {
  const counts = await Promise.all([
    tx.wipEvent.count({ where: { moId, NOT: { OR: [{ type: 'OPENING', reversedAt: { not: null } }, { type: 'REVERSAL', reversalOf: { is: { type: 'OPENING' } } }] } } }),
    tx.cuttingOrder.count({ where: { moId, isOpening: false } }),
    tx.processTransfer.count({ where: { moId } }),
    tx.finishedGoodsReceipt.count({ where: { moId } }),
    tx.materialRequisition.count({ where: { moId } }),
    tx.jobWorkOrder.count({ where: { moId } }),
    tx.jobWorkChallan.count({ where: { moId } }),
    tx.garment.count({ where: { moId } }),
    tx.materialExtra.count({ where: { moId } }),
    tx.packageHandover.count({ where: { moId } }),
    tx.packingOrder.count({ where: { moId } }),
    tx.productionEntry.count({ where: { moId } }),
    tx.productionQC.count({ where: { moId } }),
    tx.stockPackage.count({ where: { heldForMoId: moId } }),
    tx.stockReallocation.count({ where: { moId } }),
    tx.washLot.count({ where: { moId } }),
    tx.sizeChange.count({ where: { moId } }),
    tx.floorChallanValue.count({ where: { moLine: { moId } } }),
  ])
  return counts.every((n) => n === 0)
}

let savepoints = 0

/**
 * An MO made by an opening entry, all its opening pieces taken back and nothing else on it: removed, with
 * its floor ledger, job cards and opening cut records (its number is not used
 * again). Should anything unforeseen still refer to it, it is closed instead,
 * saying why, so the take-back never fails half way. Its sales order, with
 * nothing else being made for it, is confirmed again.
 */
async function removeMo(tx: Tx, mo: { id: string; moNumber: string; soId: string | null }, why: string, userId: string): Promise<'REMOVED' | 'CLOSED'> {
  const name = `opening_take_back_${++savepoints}`
  await tx.$executeRawUnsafe(`SAVEPOINT ${name}`)
  let outcome: 'REMOVED' | 'CLOSED' = 'REMOVED'
  try {
    // Children first: the ledger (its entries go with it), the job cards, the opening cut records (their
    // bundles go with them, the opening lines keep only their history), then the order (lines, steps).
    await tx.wipEvent.deleteMany({ where: { moId: mo.id } })
    await tx.jobCard.deleteMany({ where: { moId: mo.id } })
    await tx.cuttingOrder.deleteMany({ where: { moId: mo.id } })
    await tx.manufacturingOrder.delete({ where: { id: mo.id } })
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${name}`)
  } catch (err) {
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${name}`)
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${name}`)
    logger.warn(`Opening take-back: ${mo.moNumber} could not be removed, so it is closed instead: ${(err as Error).message}`)
    await tx.manufacturingOrder.update({ where: { id: mo.id }, data: { status: 'CLOSED', closedAt: new Date(), closedById: userId, closeReason: why.slice(0, 500), heldAt: null, heldById: null, holdReason: null } })
    outcome = 'CLOSED'
  }
  if (mo.soId) {
    const { LIVE } = await moMaker()
    const others = await tx.manufacturingOrder.count({ where: { soId: mo.soId, status: { in: LIVE } } })
    if (!others) await tx.salesOrder.updateMany({ where: { id: mo.soId, status: 'IN_PRODUCTION' }, data: { status: 'CONFIRMED' } })
  }
  return outcome
}

/**
 * The lines' OPENING events, each still holding its pieces where it put them
 * and in the size it entered them: refused otherwise, naming the bundle and
 * where its pieces are now (MOVED_ON), or its sizes now (SIZE_CHANGED). Writes nothing. Asked when a take-back is requested — so a
 * request that could never be approved is not left waiting — and again, under
 * the orders' locks, when it is approved, as pieces may move in between.
 */
async function stillPlaced(tx: Tx, lineIds: string[], whole: boolean) {
  const lines = await tx.openingStockLine.findMany({
    where: { id: { in: uniq(lineIds) } },
    orderBy: { rowNo: 'asc' },
    select: { id: true, rowNo: true, openingStockId: true, openingStock: { select: { number: true } }, bundle: { select: { id: true, code: true, moId: true } }, mo: { select: { moNumber: true } } },
  })
  for (const l of lines) {
    if (l.bundle) continue
    // Moved from Process Stock as part of a balance (tools/move-opening-wip-to-floor.ts): on the floor
    // with other pieces, in no bundle of its own.
    if (l.mo) {
      const words = whole ? 'so the entry cannot be taken back whole: take back its other rows on their own.' : 'so it cannot be taken back on its own.'
      throw new AppError(`Row ${l.rowNo} went onto the production floor with other pieces of ${l.mo.moNumber}, ${words}`, 400, 'PLACED_TOGETHER')
    }
    throw new AppError(`Row ${l.rowNo} is not on the production floor.`, 400, 'NOT_ON_FLOOR')
  }
  const bundleOf = new Map(lines.map((l) => [l.bundle!.id, l]))
  const moIds = uniq(lines.map((l) => l.bundle!.moId)).sort()
  const events = lines.length
    ? await tx.wipEvent.findMany({
        where: { type: 'OPENING', reversedAt: null, entries: { some: { bundleId: { in: [...bundleOf.keys()] } } } },
        select: { id: true, moId: true, eventDate: true, cuttingOrderId: true, entries: { select: { bundleId: true, stepId: true, vendorId: true, bucket: true, reworkStepId: true, moLineId: true, sizeId: true, qty: true } } },
      })
    : []
  for (const e of events) {
    if (e.entries.some((x) => !bundleOf.has(x.bundleId))) throw new AppError('An opening entry on the floor holds other rows too, so it cannot be taken back on its own.', 500, 'OPENING_SHARED')
  }
  for (const l of lines) {
    if (!events.some((e) => e.entries.some((x) => x.bundleId === l.bundle!.id))) throw new AppError(`Row ${l.rowNo} is taken back already.`, 400, 'TAKEN_BACK')
  }
  // Still where they were placed? Every bundle checked before anything is written.
  for (const moId of moIds) {
    const held = new Map((await balancesOf(tx, moId)).map((b) => [placeKey(b), b.qty]))
    for (const e of events.filter((x) => x.moId === moId)) {
      for (const x of e.entries.filter((y) => y.qty > 0)) {
        if ((held.get(placeKey(x)) ?? 0) >= x.qty) continue
        const line = bundleOf.get(x.bundleId)!
        // Pieces a size change moved into another bundle there (since 26 Dec 2026): said as the size change it was.
        const moved = await bundleMovesOf(tx, { fromBundleId: x.bundleId, stepId: x.stepId })
        if (moved.length) throw await sizeMovedOut(tx, line.rowNo, line.bundle!.code, x, moved, whole)
        throw movedOn(line.rowNo, line.bundle!.code, await whereNow(tx, moId, x.bundleId), whole)
      }
    }
  }
  // Still in the size they were entered in? A size change (or anything else done in place) keeps every piece
  // where it lies, so the count by place above does not see it: the pieces are counted size by size too.
  const bySize = events.length ? await sizeBalancesOf(tx, [...bundleOf.keys()]) : new Map<string, Map<string | null, number>>()
  for (const e of events) {
    for (const x of e.entries.filter((y) => y.qty > 0)) {
      if ((bySize.get(placeKey(x))?.get(x.sizeId) ?? 0) >= x.qty) continue
      const line = bundleOf.get(x.bundleId)!
      throw await sizeChanged(tx, line.rowNo, line.bundle!.code, x, bySize, whole)
    }
  }
  return { lines, bundleOf, moIds, events }
}

/** The words after a size change refusal: what to do. */
const undoFirst = (whole: boolean) =>
  whole
    ? 'The entry cannot be taken back whole: undo the size change on the Production Floor first, or take back its other rows on their own.'
    : 'Undo the size change on the Production Floor first, then take the row back; or leave the row as it is and put it right another way.'

/**
 * Refused: some of the bundle's pieces moved into another bundle of a new size (a size change since 26 Dec 2026).
 * Names the bundle, the size it was entered in, and where its pieces went.
 */
async function sizeMovedOut(
  tx: Tx,
  row: number,
  code: string,
  entered: { sizeId: string | null; qty: number },
  moves: Awaited<ReturnType<typeof bundleMovesOf>>,
  whole: boolean,
) {
  const size = entered.sizeId ? ((await tx.size.findUnique({ where: { id: entered.sizeId }, select: { code: true } }))?.code ?? 'another size') : 'no size'
  const went = moves.map((m) => `${m.qty} of its pieces moved to ${bundleTail(m.into.code)} as size ${m.toSize.code}`).join(', ')
  return new AppError(`Row ${row}'s bundle ${code} had its size changed after it was entered (as ${entered.qty} in size ${size}): ${went}. ` + undoFirst(whole), 409, 'SIZE_CHANGED')
}

/**
 * Refused: the bundle's pieces are no longer the size they were entered as — a size jump at stitching made
 * them another size where they lie (12 Nov – 26 Dec 2026). Names the bundle, the size it was entered in and its
 * sizes now.
 */
async function sizeChanged(
  tx: Tx,
  row: number,
  code: string,
  entered: { bundleId: string; sizeId: string | null; qty: number },
  bySize: Map<string, Map<string | null, number>>,
  whole: boolean,
) {
  // The bundle's pieces wherever they are (the place key's fourth part is the bundle), size by size.
  const now = new Map<string | null, number>()
  for (const [k, sizes] of bySize) {
    if (k.split('|')[3] !== entered.bundleId) continue
    for (const [sizeId, q] of sizes) if (q > 0) now.set(sizeId, (now.get(sizeId) ?? 0) + q)
  }
  const codes = new Map((await tx.size.findMany({ where: { id: { in: uniq([entered.sizeId, ...now.keys()].filter((s): s is string => !!s)) } }, select: { id: true, code: true } })).map((s) => [s.id, s.code]))
  const sizeWord = (id: string | null) => (id ? (codes.get(id) ?? 'another size') : 'no size')
  const holds = [...now].map(([sizeId, q]) => `${q} in size ${sizeWord(sizeId)}`).join(', ') || 'no pieces'
  return new AppError(
    `Row ${row}'s bundle ${code} had its size changed after it was entered (as ${entered.qty} in size ${sizeWord(entered.sizeId)}): it holds ${holds} now. ` + undoFirst(whole),
    409,
    'SIZE_CHANGED',
  )
}

/**
 * Refuses a take-back that could not be approved now: rows not on the floor,
 * taken back already, whose pieces have moved on (MOVED_ON, naming the bundle
 * and where its pieces are), or whose size was changed (SIZE_CHANGED, naming
 * its sizes now). Read only; for the request.
 */
export async function assertCanTakeBack(tx: Tx, lineIds: string[], opts: { whole?: boolean } = {}) {
  await stillPlaced(tx, lineIds, !!opts.whole)
}

/**
 * Takes opening rows back off the floor (spec §9), inside the caller's
 * transaction: each line's OPENING event is reversed while its pieces are
 * still where it put them — otherwise refused, naming the bundle and where its
 * pieces are now. Then, order by order:
 *
 *  - its opening cut records hold only what is still placed, and one left
 *    with no live bundle is cancelled;
 *  - its cut total drops by the pieces taken back, and an opening MO's plan
 *    (exactly its opening pieces) with it;
 *  - a start date that came from an opening now taken back is worked out
 *    again from what remains, or cleared;
 *  - an MO made by an opening entry — this one or any other (coordinator,
 *    15 Dec 2026) — with nothing else left on it is removed; any other stays,
 *    with the opening pieces taken off. An MO made before, in the ERP, is
 *    never removed, however empty.
 *
 * No stock movement either way: floor lines never had one (§8).
 */
export async function takeBackOpening(
  tx: Tx,
  lineIds: string[],
  reason: string,
  userId: string,
  opts: { whole?: boolean } = {},
): Promise<{ removedMos: string[]; closedMos: string[] }> {
  // The orders locked first, then everything checked again under the locks.
  const onOrders = await tx.openingStockLine.findMany({ where: { id: { in: uniq(lineIds) } }, select: { bundle: { select: { moId: true } } } })
  for (const id of uniq(onOrders.flatMap((l) => (l.bundle ? [l.bundle.moId] : []))).sort()) await lockMo(tx, id)
  const { lines, bundleOf, moIds, events } = await stillPlaced(tx, lineIds, !!opts.whole)
  if (!lines.length) return { removedMos: [], closedMos: [] }
  for (const e of events) {
    const line = bundleOf.get(e.entries[0].bundleId)!
    try {
      await reverseEvent(tx, e.id, `${line.openingStock.number} row ${line.rowNo} taken back: ${reason}`.slice(0, 500), userId)
    } catch (err) {
      if (err instanceof AppError && err.code === 'NOT_ENOUGH_PIECES') throw movedOn(line.rowNo, line.bundle!.code, await whereNow(tx, e.moId, line.bundle!.id), !!opts.whole)
      throw err
    }
  }
  // Their bundles hold nothing now: their links to the opening cut are kept, marked undone (as a cancelled cutting's).
  await reverseLinks(tx, 'BUNDLE', [...bundleOf.keys()])

  const numbers = uniq(lines.map((l) => l.openingStock.number))
  const removedMos: string[] = []
  const closedMos: string[] = []
  for (const moId of moIds) {
    const mine = events.filter((e) => e.moId === moId)
    const out = mine.flatMap((e) => e.entries.filter((x) => x.qty > 0))
    const pieces = out.reduce((t, x) => t + x.qty, 0)
    const rows = uniq(mine.map((e) => bundleOf.get(e.entries[0].bundleId)!.rowNo)).sort((a, b) => a - b)
    const said = `${numbers.join(', ')} ${rows.length === 1 ? 'row' : 'rows'} ${rows.join(', ')} taken back`
    const mo = await tx.manufacturingOrder.findUniqueOrThrow({
      where: { id: moId },
      select: { id: true, moNumber: true, soId: true, openingEntryId: true, openingRef: true, actualStartDate: true, totalCutQty: true },
    })

    // The opening cut records: what is still placed on each, or cancelled with none left.
    for (const cutId of uniq(mine.map((e) => e.cuttingOrderId).filter((c): c is string => !!c))) {
      const live = await tx.wipEntry.groupBy({ by: ['sizeId'], where: { eventType: 'OPENING', qty: { gt: 0 }, event: { cuttingOrderId: cutId, reversedAt: null } }, _sum: { qty: true } })
      const left = live.reduce((t, r) => t + (r._sum.qty ?? 0), 0)
      const cut = await tx.cuttingOrder.findUniqueOrThrow({ where: { id: cutId }, select: { notes: true } })
      const notes = [cut.notes, said].filter(Boolean).join(' · ').slice(0, 1000)
      await tx.cuttingOrder.update({
        where: { id: cutId },
        data: left
          ? { sizeBreakup: Object.fromEntries(live.filter((r) => r.sizeId).map((r) => [r.sizeId!, r._sum.qty ?? 0])), actualPieces: left, plannedPieces: left, notes }
          : { status: 'CANCELLED', notes },
      })
    }

    // An opening MO's plan is exactly its opening pieces: it shrinks by those taken back. Any other keeps
    // its plan, and the pieces are to be cut again.
    if (!mo.soId && (mo.openingEntryId || mo.openingRef)) {
      const bySize = new Map<string, { moLineId: string; sizeId: string; qty: number }>()
      for (const x of out) {
        if (!x.sizeId) continue
        const k = `${x.moLineId}|${x.sizeId}`
        bySize.set(k, { moLineId: x.moLineId, sizeId: x.sizeId, qty: (bySize.get(k)?.qty ?? 0) + x.qty })
      }
      for (const z of bySize.values()) {
        await tx.mOLineSize.updateMany({ where: { moLineId: z.moLineId, sizeId: z.sizeId }, data: { qty: { decrement: z.qty } } })
        await tx.mOLine.update({ where: { id: z.moLineId }, data: { totalQty: { decrement: z.qty } } })
      }
      await tx.mOLineSize.deleteMany({ where: { moLine: { moId }, qty: { lte: 0 } } })
      const total = await tx.mOLine.aggregate({ where: { moId }, _sum: { totalQty: true } })
      await tx.manufacturingOrder.update({ where: { id: moId }, data: { totalPlannedQty: Math.max(0, total._sum.totalQty ?? 0) } })
    }

    // Not counted as cut any more; a start date from an opening that no longer exists is worked out again
    // from what remains (cutting and openings), or cleared (ruling, 15 Dec 2026).
    const fromTakenBack = !!mo.actualStartDate && mine.some((e) => e.eventDate.getTime() === mo.actualStartDate!.getTime())
    const remains = fromTakenBack
      ? (await tx.wipEvent.aggregate({ where: { moId, type: { in: ['CUT', 'OPENING'] }, reversedAt: null }, _min: { eventDate: true } }))._min.eventDate
      : undefined
    await tx.manufacturingOrder.update({
      where: { id: moId },
      data: { totalCutQty: Math.max(0, mo.totalCutQty - pieces), ...(fromTakenBack ? { actualStartDate: remains ?? null } : {}) },
    })
    await syncProgress(tx, moId)

    // Made by an opening entry — this one, or an earlier one taken back before — and nothing else left on it:
    // removed. Anything else on it keeps it; an MO made before in the ERP (no opening entry) is always kept.
    if (mo.openingEntryId && (await onlyOpening(tx, moId))) {
      const outcome = await removeMo(tx, mo, `Made for opening stock; its last opening pieces were taken back with ${numbers.join(', ')}: ${reason}`, userId)
      ;(outcome === 'REMOVED' ? removedMos : closedMos).push(mo.moNumber)
    }
  }
  return { removedMos, closedMos }
}

/**
 * Pieces placed on the MO as opening, by line and size (`moLineId|sizeId`).
 * Read from the floor ledger, so a taken-back opening no longer counts.
 */
export async function openingPiecesOf(db: Db, moId: string): Promise<Map<string, number>> {
  const rows = await db.wipEntry.groupBy({ by: ['moLineId', 'sizeId'], where: { moId, eventType: 'OPENING', qty: { gt: 0 }, event: { reversedAt: null } }, _sum: { qty: true } })
  return new Map(rows.map((r) => [`${r.moLineId}|${r.sizeId ?? ''}`, r._sum.qty ?? 0]))
}

/**
 * The same, with the stage each was placed at: the material plan counts the
 * materials of the stages before it as used (ruling, 15 Dec 2026).
 */
export async function openingPiecesAt(db: Db, moId: string): Promise<Array<{ moLineId: string; sizeId: string | null; stepId: string; qty: number }>> {
  const rows = await db.wipEntry.groupBy({ by: ['moLineId', 'sizeId', 'stepId'], where: { moId, eventType: 'OPENING', qty: { gt: 0 }, event: { reversedAt: null } }, _sum: { qty: true } })
  return rows.map((r) => ({ moLineId: r.moLineId, sizeId: r.sizeId, stepId: r.stepId, qty: r._sum.qty ?? 0 }))
}
