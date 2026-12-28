import type { Prisma, PrismaClient, TraceKind } from '@prisma/client'
import { normaliseBuyerBarcode } from '@ld-erp/shared'
import { scanWhere } from '../package.service'
import { cartonCodeCandidates } from './resolve'
import { PACKAGE_STATUS } from '../trace.service'
import { PLACE, TERMINAL } from '../wip.service'
import { resolveCode, type Resolved } from './resolve'
import { holderNames } from './custody.service'
import { bundlePage, packedWords, rebundledWords, type BundlePage } from './bundlePage.service'

/*
 * The scan resolver's second half (R27): the record a code is, and what its
 * sticker page shows first — what it is, how much is left, who has it and
 * since when, the order it is for — with where to read the rest. Reads only.
 */

type Db = Prisma.TransactionClient | PrismaClient

export type StickerKind = 'PACKAGE' | 'GARMENT' | 'CARTON' | 'BUNDLE' | 'LAY' | 'WASH_LOT' | 'DOCUMENT' | 'RETAIL' | 'BUYER'
export type Tone = 'success' | 'info' | 'warning' | 'neutral' | 'danger'

export interface Sticker {
  kind: StickerKind
  /** Its kind in trace_links, for where it came from and where it went; null for a retail barcode. */
  traceKind: TraceKind | null
  id: string
  code: string
  /** What it is: the item, the style, the document's kind. */
  title: string
  details: string[]
  status: string
  tone: Tone
  left: { qty: number; unit: string } | null
  holder: { name: string; since: Date | null } | null
  order: { kind: 'mo' | 'so'; id: string; number: string } | null
  /** The module a person needs to open it (R27; docs/16 §8). */
  module: 'inventory' | 'production' | 'purchase' | 'sales'
  /** Track & trace for it: `p=<id>`, `g=<code>`, `b=<code>`, `l=<code>`, `mo=<id>`, `so=<id>`. */
  trace: string | null
  /** The screen it is kept on, for a document. */
  screen: string | null
  /** Its own label can be printed again (the label pages print only what is still in store). */
  printable: boolean
  /** A bundle's page on a phone (Step 1, 24 Dec 2026): each place, who has it, since when, late; lot, rolls, sticker. */
  bundle?: BundlePage
}

/** PARTLY_BACK → "Partly back". */
const words = (s: string | null | undefined) => (s ? s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ') : '')
const n = (v: unknown) => Number(v ?? 0)

const GARMENT_STATUS: Record<string, [string, Tone]> = {
  IN_STOCK: ['In store', 'success'],
  PACKED: ['In a carton', 'success'],
  DISPATCHED: ['Sent out', 'neutral'],
  VOID: ['Tag withdrawn', 'neutral'],
  SCRAPPED: ['Written off', 'danger'],
}
const PACKAGE_TONE: Record<string, Tone> = { IN_STOCK: 'success', ON_FLOOR: 'info', EMPTY: 'neutral', SPLIT: 'neutral', VOID: 'neutral', MERGED: 'neutral' }

/** What a scanned or typed code is, or null when nothing on file has it. */
export async function findSticker(db: Db, input: string): Promise<Sticker | null> {
  const r = resolveCode(input)
  if (!r.code) return null
  // Our own stickers first; a customer's own barcode of the same shape after them (buyer_barcodes, 23 Dec 2026).
  if (r.shape === 'PACKAGE') return (await packageOf(db, r)) ?? buyerOf(db, r)
  // Shaped like a piece's code but no piece has it (a customer's barcode, 23 Dec 2026): asked of every table, as below.
  if (r.shape === 'GARMENT') return (await garmentOf(db, r.code)) ?? anyOf(db, r)
  if (r.shape === 'CARTON') return (await cartonOf(db, r.code)) ?? buyerOf(db, r)
  // Thirteen digits no shirt has: asked of every table, a customer's barcode last.
  if (r.shape === 'RETAIL') return (await retailOf(db, r.code)) ?? anyOf(db, r)
  return anyOf(db, r)
}

/** Not one of the fixed shapes: a bundle, a lay, a document — or a supplier's barcode or a roll's key on a package, or a customer's own barcode. */
async function anyOf(db: Db, r: Resolved): Promise<Sticker | null> {
  return (
    (await bundleOf(db, r.code)) ??
    (await layOf(db, r.code)) ??
    (await washLotOf(db, r.code)) ??
    (await documentOf(db, r.code)) ??
    (await packageOf(db, r)) ??
    buyerOf(db, r)
  )
}

/**
 * A customer's own barcode for one of our products (buyer_barcodes): printed by us on their stickers, or on stickers
 * they sent. Read as saved — capitals, no spaces — whether typed with spaces or scanned as a bare number.
 */
async function buyerOf(db: Db, r: Resolved): Promise<Sticker | null> {
  const keys = [...new Set([normaliseBuyerBarcode(r.code), normaliseBuyerBarcode(r.raw ?? '')].filter(Boolean))]
  if (!keys.length) return null
  const rows = await db.buyerBarcode.findMany({
    where: { barcode: { in: keys } },
    orderBy: { createdAt: 'asc' },
    take: 20,
    select: {
      id: true,
      barcode: true,
      source: true,
      customer: { select: { name: true } },
      item: { select: { code: true, name: true, color: true } },
      size: { select: { code: true } },
      soLine: { select: { so: { select: { id: true, soNumber: true } } } },
    },
  })
  const b = rows[0]
  if (!b) return null
  // The same barcode saved for several customers: each one's product, oldest first.
  const customers = [...new Set(rows.map((x) => x.customer.name))]
  const productOf = (x: (typeof rows)[number]) => [`${x.item.code} · ${x.item.name}`, x.size ? `Size ${x.size.code}` : null].filter(Boolean).join(' · ')
  return {
    kind: 'BUYER',
    traceKind: null,
    id: b.id,
    code: b.barcode,
    title: customers.length > 1 ? `Barcode saved for ${customers.length} customers` : `${b.customer.name}'s barcode`,
    details:
      customers.length > 1
        ? customers.map((name) => `${name}: ${productOf(rows.find((x) => x.customer.name === name)!)}`)
        : [`${b.item.code} · ${b.item.name}`, b.item.color, b.size ? `Size ${b.size.code}` : null].filter((x): x is string => !!x),
    // How it came: the kind already says "Customer barcode".
    status: b.source === 'PRINTED' ? 'Printed by us' : 'Their own sticker',
    tone: 'info',
    left: null,
    holder: null,
    order: b.soLine ? { kind: 'so', id: b.soLine.so.id, number: b.soLine.so.soNumber } : null,
    module: 'inventory',
    trace: null,
    screen: null,
    printable: false,
  }
}

async function packageOf(db: Db, r: Resolved): Promise<Sticker | null> {
  const p = await db.stockPackage.findFirst({
    where: await scanWhere(db, r.raw || r.code),
    select: {
      id: true,
      code: true,
      qty: true,
      status: true,
      lotNo: true,
      rack: true,
      grade: true,
      createdAt: true,
      ownership: true,
      ownerCustomer: { select: { name: true } },
      item: { select: { name: true, uom: { select: { symbol: true } } } },
      warehouse: { select: { name: true } },
      mergedInto: { select: { code: true } },
      moves: { where: { type: { in: ['CREATED', 'SPLIT_FROM', 'MERGED_FROM', 'TRANSFERRED', 'RETURNED'] } }, select: { createdAt: true }, orderBy: { createdAt: 'desc' }, take: 1 },
      holderKind: true,
      holderId: true,
      heldSince: true,
      heldForMo: { select: { id: true, moNumber: true } },
      openHandover: { select: { toKind: true, toId: true, sentAt: true } },
      // Sent to an outside unit on a job-work challan (E35): the unit holds it from the challan.
      handovers: { where: { status: 'IN_TRANSIT', toKind: 'VENDOR' }, orderBy: { sentAt: 'desc' }, take: 1, select: { toId: true, sentAt: true, referenceNumber: true } },
    },
    orderBy: { code: 'asc' },
  })
  if (!p) return null
  const atUnit = p.status === 'IN_STOCK' ? p.handovers[0] : undefined
  const unitName = atUnit ? await holderNames(db as Prisma.TransactionClient, [{ kind: 'VENDOR', id: atUnit.toId }]) : null
  const inStore = p.status === 'IN_STOCK' && !atUnit
  // On the floor (docs/16 Phase 2): who has it, or whom it is on its way to.
  const onFloor = p.status === 'ON_FLOOR'
  const name = onFloor
    ? await holderNames(db as Prisma.TransactionClient, [
        { kind: p.holderKind, id: p.holderId },
        ...(p.openHandover ? [{ kind: p.openHandover.toKind, id: p.openHandover.toId }] : []),
      ])
    : null
  const floorHolder = name
    ? p.openHandover
      ? { name: `On its way to ${name({ kind: p.openHandover.toKind, id: p.openHandover.toId })}`, since: p.openHandover.sentAt }
      : { name: name({ kind: p.holderKind, id: p.holderId }), since: p.heldSince }
    : null
  return {
    kind: 'PACKAGE',
    traceKind: 'PACKAGE',
    id: p.id,
    code: p.code,
    title: p.item.name,
    details: [
      p.lotNo ? `Lot ${p.lotNo}` : null,
      p.grade === 'R' ? 'On hold' : null,
      // A roll back from a job worker, waiting for its inspection (agreed with Job Work Out, 11 Dec 2026).
      p.grade === 'Q' ? 'To inspect' : null,
      p.ownership === 'CUSTOMER_OWNED' && p.ownerCustomer ? `${p.ownerCustomer.name}'s` : null,
    ].filter((x): x is string => !!x),
    status:
      p.status === 'MERGED' && p.mergedInto
        ? `Put into ${p.mergedInto.code}`
        : onFloor && p.openHandover
          ? 'In transit'
          : atUnit
            ? 'At an outside unit'
            : (PACKAGE_STATUS[p.status] ?? words(p.status)),
    tone: onFloor && p.openHandover ? 'warning' : atUnit ? 'info' : (PACKAGE_TONE[p.status] ?? 'neutral'),
    left: { qty: n(p.qty), unit: p.item.uom.symbol },
    holder: atUnit
      ? { name: `${unitName!({ kind: 'VENDOR', id: atUnit.toId })}, sent on ${atUnit.referenceNumber ?? 'a job-work challan'}`, since: atUnit.sentAt }
      : inStore
        ? { name: `${p.warehouse.name}${p.rack ? `, rack ${p.rack}` : ''}`, since: p.moves[0]?.createdAt ?? p.createdAt }
        : floorHolder,
    order: onFloor && p.heldForMo ? { kind: 'mo', id: p.heldForMo.id, number: p.heldForMo.moNumber } : null,
    module: 'inventory',
    trace: `p=${p.id}`,
    screen: null,
    printable: p.status === 'IN_STOCK',
  }
}

async function garmentOf(db: Db, code: string): Promise<Sticker | null> {
  const g = await db.garment.findUnique({
    where: { code },
    select: {
      id: true,
      code: true,
      status: true,
      grade: true,
      updatedAt: true,
      item: { select: { name: true, color: true } },
      size: { select: { code: true } },
      warehouse: { select: { name: true } },
      mo: { select: { id: true, moNumber: true } },
      dc: { select: { dcNumber: true } },
    },
  })
  if (!g) return null
  const [status, tone] = GARMENT_STATUS[g.status] ?? [words(g.status), 'neutral' as Tone]
  const here = g.status === 'IN_STOCK' || g.status === 'PACKED'
  return {
    kind: 'GARMENT',
    traceKind: 'GARMENT',
    id: g.id,
    code: g.code,
    title: g.item.name,
    details: [g.item.color, g.size ? `Size ${g.size.code}` : null, g.grade === 'B' ? 'B-grade' : null].filter((x): x is string => !!x),
    status: g.status === 'DISPATCHED' && g.dc ? `Sent out on ${g.dc.dcNumber}` : status,
    tone,
    left: { qty: here ? 1 : 0, unit: 'pc' },
    holder: here ? { name: g.warehouse.name, since: g.updatedAt } : null,
    order: { kind: 'mo', id: g.mo.id, number: g.mo.moNumber },
    module: 'inventory',
    trace: `g=${g.code}`,
    screen: null,
    printable: here,
  }
}

async function cartonOf(db: Db, code: string): Promise<Sticker | null> {
  const c = await db.fgCarton.findFirst({
    where: { code: { in: cartonCodeCandidates(code) } },
    select: {
      id: true,
      code: true,
      status: true,
      createdAt: true,
      dispatchedAt: true,
      warehouse: { select: { name: true } },
      so: { select: { id: true, soNumber: true, customer: { select: { name: true } } } },
      dc: { select: { dcNumber: true, packingList: { select: { plNumber: true, status: true } } } },
      lines: { select: { qty: true, outQty: true } },
      grossKg: true,
      netKg: true,
    },
  })
  if (!c) return null
  // What is still inside: packed less taken out (barcodes Phase 3).
  const pieces = c.lines.reduce((s, l) => s + l.qty - l.outQty, 0)
  const here = c.status === 'PACKED' || c.status === 'OPEN'
  const kg = (v: unknown) => (v == null ? null : `${Number(v)} kg`)
  const weights = [c.grossKg != null ? `Gross ${kg(c.grossKg)}` : null, c.netKg != null ? `net ${kg(c.netKg)}` : null].filter(Boolean).join(', ')
  return {
    kind: 'CARTON',
    traceKind: 'CARTON',
    id: c.id,
    code: c.code,
    title: 'Carton of finished garments',
    details: [c.so ? `${c.so.customer.name}` : null, weights || null].filter((x): x is string => !!x),
    status:
      c.status === 'DISPATCHED' && c.dc
        ? `Sent out on ${c.dc.dcNumber}${c.dc.packingList?.status === 'ISSUED' ? ` · packing list ${c.dc.packingList.plNumber}` : ''}`
        : c.status === 'OPENED'
          ? 'Opened'
          : c.status === 'EMPTY'
            ? 'Empty'
            : c.dc
              ? `Loaded on ${c.dc.dcNumber}`
              : c.status === 'OPEN'
                ? 'Open, pieces taken out'
                : 'Packed, in store',
    tone: here ? 'success' : 'neutral',
    left: { qty: here ? pieces : 0, unit: 'pcs' },
    holder: here ? { name: c.warehouse.name, since: c.createdAt } : null,
    order: c.so ? { kind: 'so', id: c.so.id, number: c.so.soNumber } : null,
    module: 'inventory',
    trace: c.so ? `so=${c.so.id}` : null,
    screen: null,
    printable: here,
  }
}

async function retailOf(db: Db, ean: string): Promise<Sticker | null> {
  const b = await db.retailBarcode.findUnique({
    where: { ean },
    select: { id: true, ean: true, mrp: true, item: { select: { name: true, color: true } }, size: { select: { code: true } } },
  })
  if (!b) return null
  return {
    kind: 'RETAIL',
    traceKind: null,
    id: b.id,
    code: b.ean,
    title: b.item.name,
    details: [b.item.color, b.size ? `Size ${b.size.code}` : null].filter((x): x is string => !!x),
    status: 'Shop barcode',
    tone: 'info',
    left: null,
    holder: null,
    order: null,
    module: 'inventory',
    trace: null,
    screen: null,
    printable: false,
  }
}

async function bundleOf(db: Db, code: string): Promise<Sticker | null> {
  const b = await db.productionBundle.findFirst({
    where: { code: { equals: code, mode: 'insensitive' } },
    select: {
      id: true,
      code: true,
      qty: true,
      createdAt: true,
      mo: { select: { id: true, moNumber: true } },
      moLine: { select: { color: true, style: { select: { code: true, name: true } } } },
      size: { select: { code: true } },
      cuttingOrder: { select: { cutOrderNumber: true, status: true } },
    },
  })
  if (!b) return null
  // Where its pieces are now: every place that still holds some.
  const rows = await db.wipEntry.groupBy({ by: ['stepId', 'vendorId', 'bucket'], where: { bundleId: b.id }, _sum: { qty: true } })
  const held = rows.filter((x) => n(x._sum.qty) !== 0)
  const live = held.filter((x) => !TERMINAL.includes(x.bucket))
  const steps = new Map(
    (await db.mOStep.findMany({ where: { id: { in: [...new Set(held.map((x) => x.stepId))] } }, select: { id: true, name: true } })).map((s) => [s.id, s.name]),
  )
  const vendors = new Map(
    (await db.supplier.findMany({ where: { id: { in: [...new Set(held.map((x) => x.vendorId).filter((v): v is string => !!v))] } }, select: { id: true, name: true } })).map((s) => [s.id, s.name]),
  )
  const where = live
    .sort((a, b) => n(b._sum.qty) - n(a._sum.qty))
    .map((x) => `${n(x._sum.qty)} pcs ${PLACE[x.bucket]} ${steps.get(x.stepId) ?? 'a step'}${x.vendorId ? ` (${vendors.get(x.vendorId) ?? 'an outside unit'})` : ''}`)
  const left = live.reduce((s, x) => s + n(x._sum.qty), 0)
  const cancelled = b.cuttingOrder.status === 'CANCELLED'
  const page = await bundlePage(db, b.id)
  // Mixed in a wash lot, nothing of it left: which bundles it went into, not "Finished" (G18); packed: its cartons (Step 7).
  const into = !left ? (rebundledWords(page.rebundledInto) ?? packedWords(page.packed)) : null
  return {
    bundle: page,
    kind: 'BUNDLE',
    traceKind: 'BUNDLE',
    id: b.id,
    code: b.code,
    title: `${b.moLine.style.code} · ${b.moLine.style.name}`,
    details: [`${left} pcs now · cut ${b.qty}`, b.moLine.color, b.size ? `Size ${b.size.code}` : null, `Cut on ${b.cuttingOrder.cutOrderNumber}`].filter((x): x is string => !!x),
    // Part of it sent on: every place, "10 pcs on the way to Fusing · 5 pcs done at Cutting" (24 Dec 2026, the owner).
    status: cancelled ? 'Cancelled' : left ? (where.join(' · ') || 'On the floor') : (into ?? 'Finished on the floor'),
    tone: cancelled ? 'neutral' : left ? 'info' : 'neutral',
    left: { qty: left, unit: 'pcs' },
    holder: where.length ? { name: where.join('; '), since: null } : null,
    order: { kind: 'mo', id: b.mo.id, number: b.mo.moNumber },
    module: 'production',
    trace: `b=${encodeURIComponent(b.code)}`,
    screen: null,
    printable: false,
  }
}

const LOT_STATUS: Record<string, [string, Tone]> = {
  OPEN: ['In the wash', 'info'],
  WASHED: ['Washed, to count out', 'warning'],
  CLOSED: ['Counted out', 'success'],
  CANCELLED: ['Cancelled', 'neutral'],
}

/** A wash lot (docs/16 R25, R26): one order's bundles washed together, and where they are. */
async function washLotOf(db: Db, code: string): Promise<Sticker | null> {
  const l = await db.washLot.findFirst({
    where: { code: { equals: code, mode: 'insensitive' } },
    select: {
      id: true,
      code: true,
      status: true,
      recipe: true,
      startedAt: true,
      regroupReason: true,
      step: { select: { name: true } },
      vendor: { select: { name: true } },
      contractor: { select: { code: true, name: true } },
      mo: { select: { id: true, moNumber: true } },
    },
  })
  if (!l) return null
  const [into, made] = await Promise.all([
    db.traceLink.findMany({ where: { parentKind: 'BUNDLE', childKind: 'WASH_LOT', childCode: l.code, reversedAt: null }, select: { qty: true } }),
    db.traceLink.count({ where: { parentKind: 'WASH_LOT', parentCode: l.code, reversedAt: null } }),
  ])
  const pieces = into.reduce((s, x) => s + Number(x.qty), 0)
  const [status, tone] = LOT_STATUS[l.status] ?? [words(l.status), 'neutral' as Tone]
  return {
    kind: 'WASH_LOT',
    traceKind: 'WASH_LOT',
    id: l.id,
    code: l.code,
    title: `Wash lot at ${l.step.name}`,
    details: [
      `${into.length} ${into.length === 1 ? 'bundle' : 'bundles'}, ${pieces} pcs`,
      l.recipe ? `Recipe: ${l.recipe}` : null,
      l.vendor ? `Washed at ${l.vendor.name}` : null,
      made ? `Re-bundled into ${made} ${made === 1 ? 'bundle' : 'bundles'}: the washer mixed them${l.regroupReason ? ` (${l.regroupReason})` : ''}` : null,
    ].filter((x): x is string => !!x),
    status,
    tone,
    left: l.status === 'OPEN' || l.status === 'WASHED' ? { qty: pieces, unit: 'pcs' } : null,
    holder: l.vendor ? { name: l.vendor.name, since: l.startedAt } : l.contractor ? { name: `${l.contractor.code} ${l.contractor.name}`, since: l.startedAt } : null,
    order: { kind: 'mo', id: l.mo.id, number: l.mo.moNumber },
    module: 'production',
    trace: `mo=${l.mo.id}`,
    screen: null,
    printable: l.status !== 'CANCELLED',
  }
}

async function layOf(db: Db, code: string): Promise<Sticker | null> {
  const c = await db.cuttingOrder.findFirst({
    where: { cutOrderNumber: { equals: code, mode: 'insensitive' } },
    select: {
      id: true,
      cutOrderNumber: true,
      status: true,
      cutDate: true,
      cutterName: true,
      actualPieces: true,
      plannedPieces: true,
      lotNo: true,
      mo: { select: { id: true, moNumber: true } },
      moLine: { select: { color: true, style: { select: { code: true } } } },
      fabricItem: { select: { name: true } },
      rollsRecorded: true,
      _count: { select: { bundles: true, layRolls: true } },
    },
  })
  if (!c) return null
  return {
    kind: 'LAY',
    traceKind: 'LAY',
    id: c.id,
    code: c.cutOrderNumber,
    title: `Lay on ${c.mo.moNumber}`,
    details: [
      c.moLine ? `${c.moLine.style.code} ${c.moLine.color}` : null,
      c.fabricItem?.name ?? null,
      c.lotNo ? `Lot ${c.lotNo}` : null,
      `${c.actualPieces || c.plannedPieces} pcs in ${c._count.bundles} ${c._count.bundles === 1 ? 'bundle' : 'bundles'}`,
      // Lays made before rolls were recorded keep their typed fabric figures (docs/16 R18).
      c.rollsRecorded ? `${c._count.layRolls} ${c._count.layRolls === 1 ? 'roll' : 'rolls'} recorded` : 'Rolls not recorded for this lay',
    ].filter((x): x is string => !!x),
    status: words(c.status),
    tone: c.status === 'CANCELLED' ? 'neutral' : c.status === 'COMPLETED' ? 'success' : 'info',
    left: null,
    holder: c.cutterName ? { name: c.cutterName, since: c.cutDate } : null,
    order: { kind: 'mo', id: c.mo.id, number: c.mo.moNumber },
    module: 'production',
    trace: `l=${encodeURIComponent(c.cutOrderNumber)}`,
    screen: null,
    printable: false,
  }
}

/** A document's number, in the tables the sticker chain touches. Each is looked up as written. */
async function documentOf(db: Db, code: string): Promise<Sticker | null> {
  const eq = { equals: code, mode: 'insensitive' as const }
  const doc = (
    id: string,
    number: string,
    title: string,
    module: Sticker['module'],
    screen: string,
    extra: { status?: string | null; date?: Date | null; order?: Sticker['order'] } = {},
  ): Sticker => ({
    kind: 'DOCUMENT',
    traceKind: 'DOCUMENT',
    id,
    code: number,
    title,
    details: extra.date ? [extra.date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })] : [],
    status: words(extra.status) || 'On file',
    tone: extra.status === 'CANCELLED' ? 'neutral' : 'info',
    left: null,
    holder: null,
    order: extra.order ?? null,
    module,
    trace: extra.order ? `${extra.order.kind}=${extra.order.id}` : null,
    screen,
    printable: false,
  })
  const [grn, cgrn, mr, fr, dc, fgr, jwc, jwr, pt, mo, so, po, adj, ops, pl] = await Promise.all([
    db.gRN.findFirst({ where: { grnNumber: eq }, select: { id: true, grnNumber: true, status: true, grnDate: true } }),
    db.customerGRN.findFirst({ where: { grnNumber: eq }, select: { id: true, grnNumber: true, status: true, receiptDate: true } }),
    db.materialRequisition.findFirst({ where: { mrNumber: eq }, select: { id: true, mrNumber: true, status: true, createdAt: true, mo: { select: { id: true, moNumber: true } } } }),
    db.floorReturn.findFirst({ where: { returnNumber: eq }, select: { id: true, returnNumber: true, returnDate: true } }),
    db.deliveryChallan.findFirst({ where: { dcNumber: eq }, select: { id: true, dcNumber: true, status: true, dcDate: true, so: { select: { id: true, soNumber: true } } } }),
    db.finishedGoodsReceipt.findFirst({ where: { fgrNumber: eq }, select: { id: true, fgrNumber: true, receiptDate: true, mo: { select: { id: true, moNumber: true } } } }),
    db.jobWorkChallan.findFirst({ where: { challanNumber: eq }, select: { id: true, challanNumber: true, status: true, challanDate: true } }),
    db.jobWorkReturn.findFirst({ where: { returnNumber: eq }, select: { id: true, returnNumber: true, createdAt: true } }),
    db.processTransfer.findFirst({ where: { transferNumber: eq }, select: { id: true, transferNumber: true, status: true, createdAt: true, mo: { select: { id: true, moNumber: true } } } }),
    db.manufacturingOrder.findFirst({ where: { moNumber: eq }, select: { id: true, moNumber: true, status: true, createdAt: true } }),
    db.salesOrder.findFirst({ where: { soNumber: eq }, select: { id: true, soNumber: true, status: true, createdAt: true } }),
    db.purchaseOrder.findFirst({ where: { poNumber: eq }, select: { id: true, poNumber: true, status: true, createdAt: true } }),
    db.stockAdjustment.findFirst({ where: { adjustmentNumber: eq }, select: { id: true, adjustmentNumber: true, status: true, createdAt: true } }),
    db.openingStock.findFirst({ where: { number: eq }, select: { id: true, number: true, createdAt: true } }),
    // A packing list (barcodes Phase 5): issued at dispatch, or cancelled with its challan.
    db.packingList.findFirst({
      where: { plNumber: eq },
      select: { id: true, plNumber: true, status: true, issuedAt: true, snapshot: true, dc: { select: { dcNumber: true } }, so: { select: { id: true, soNumber: true } } },
    }),
  ])
  const moOf = (m: { id: string; moNumber: string } | null | undefined) => (m ? { kind: 'mo' as const, id: m.id, number: m.moNumber } : null)
  if (grn) return doc(grn.id, grn.grnNumber, 'Goods receipt', 'purchase', '/purchase/grn', { status: grn.status, date: grn.grnDate })
  if (cgrn) return doc(cgrn.id, cgrn.grnNumber, 'Job Work In receipt', 'inventory', '/inventory/customer-material', { status: cgrn.status, date: cgrn.receiptDate })
  // Its QR is on its printed slip (28 Dec 2026): scanned, it opens the requisition's issue window.
  if (mr) return doc(mr.id, mr.mrNumber, 'Material requisition', 'inventory', `/inventory/requisitions?process=${mr.id}`, { status: mr.status, date: mr.createdAt, order: moOf(mr.mo) })
  if (fr) return doc(fr.id, fr.returnNumber, 'Return from the floor', 'inventory', '/inventory/requisitions', { date: fr.returnDate })
  if (dc) return doc(dc.id, dc.dcNumber, 'Delivery challan', 'sales', '/sales/challan', { status: dc.status, date: dc.dcDate, order: dc.so ? { kind: 'so', id: dc.so.id, number: dc.so.soNumber } : null })
  if (fgr) return doc(fgr.id, fgr.fgrNumber, 'Finished goods in', 'inventory', '/inventory/finished-goods', { date: fgr.receiptDate, order: moOf(fgr.mo) })
  if (jwc) return doc(jwc.id, jwc.challanNumber, 'Job-work challan', 'inventory', '/inventory/job-work', { status: jwc.status, date: jwc.challanDate })
  if (jwr) return doc(jwr.id, jwr.returnNumber, 'Job-work return', 'inventory', '/inventory/job-work', { date: jwr.createdAt })
  if (pt) return doc(pt.id, pt.transferNumber, 'Transfer card', 'production', '/production/transfers', { status: pt.status, date: pt.createdAt, order: moOf(pt.mo) })
  if (mo) return doc(mo.id, mo.moNumber, 'Manufacturing order', 'production', '/production/orders', { status: mo.status, date: mo.createdAt, order: moOf(mo) })
  if (so) return doc(so.id, so.soNumber, 'Sales order', 'sales', '/sales/orders', { status: so.status, date: so.createdAt, order: { kind: 'so', id: so.id, number: so.soNumber } })
  if (po) return doc(po.id, po.poNumber, 'Purchase order', 'purchase', '/purchase/orders', { status: po.status, date: po.createdAt })
  if (adj) return doc(adj.id, adj.adjustmentNumber, 'Stock adjustment', 'inventory', '/inventory/documents', { status: adj.status, date: adj.createdAt })
  if (ops) return doc(ops.id, ops.number, 'Opening stock', 'inventory', '/inventory/opening-stock', { date: ops.createdAt })
  if (pl) {
    const t = (pl.snapshot as { totals?: { cartons?: number; pieces?: number } } | null)?.totals
    const cartons = t?.cartons ?? 0
    // Inventory's, as the cartons it lists are: a store or gate person scanning the printed list may open it.
    const card = doc(pl.id, pl.plNumber, 'Packing list', 'inventory', `/print/packing-list?id=${pl.id}`, {
      status: pl.status,
      date: pl.issuedAt,
      order: pl.so ? { kind: 'so', id: pl.so.id, number: pl.so.soNumber } : null,
    })
    // Its challan, and what it lists.
    const pieces = t?.pieces ?? 0
    return { ...card, details: [...card.details, pl.dc.dcNumber, `${cartons} ${cartons === 1 ? 'carton' : 'cartons'}, ${pieces} ${pieces === 1 ? 'pc' : 'pcs'}`] }
  }
  return null
}
