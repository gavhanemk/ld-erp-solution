import type { Prisma } from '@prisma/client'
import { AppError } from '../middleware/errorHandler'
import { assertStylesInProduction } from '../lib/styleStage'
import { writeLinks } from './sticker/traceLinks.service'
import { linkTail } from './package.service'

/*
 * Individual finished garments, each with its own QR label.
 *
 * A garment is made from a finished-goods receipt: one per piece received, so
 * it only exists once the piece has passed the last check and become stock.
 * The stock ledger still counts pieces by item, size and grade; a garment says
 * which piece is which and where it came from. Nothing here moves stock.
 */

/*
 * A piece's own code, readable (23 Dec 2026, the owner: "a human-readable, meaningful and unique code so users can
 * identify the exact product simply by looking at the code", made "when the finished goods are created"):
 *
 *   LDCM-SH-2701-BL-M-2612-0001
 *   └─ style ─┘ │  │  │    └ running number of that product made that month
 *               │  │  └ year and month made (YYMM, the receipt's date, India time)
 *               │  └ size (the size run's code)
 *               └ colour (its code in the Colours master)
 *
 * The style code already says LDCM, the garment and the style (LDCM-SH-2701); a style coded before without LDCM gets
 * it in front (LDCM-TE-TS-2601-…). Everything before the running number is the product, so the code is read without
 * looking anything up; the running number makes each piece its own. Never given twice: the column is unique, and the
 * numbers of one product and month are taken under a lock, on from the highest given (a withdrawn tag keeps its).
 * Pieces tagged before keep their G-00001234 codes, and both kinds scan.
 */
export const GARMENT_CODE_PREFIX = 'LDCM'
/** A readable piece code: LDCM-…-YYMM-0001. */
export const READABLE_GARMENT = /^LDCM-[A-Z0-9][A-Z0-9-]*-\d{4}-\d{4,}$/
const clean = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')

/** What comes before the running number: the product and the month made. */
function codeStem(p: { styleCode: string | null; itemCode: string; colour: string | null; colourCode: string | null; size: string | null; madeOn: Date }) {
  const style = (p.styleCode ?? p.itemCode).toUpperCase().replace(/\s+/g, '').replace(/[^A-Z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '')
  const head = style.startsWith(GARMENT_CODE_PREFIX) ? style : `${GARMENT_CODE_PREFIX}-${style}`
  // Its colour's code in the Colours master, else the one its item code ends with (SHI-001/BL), else its first letters.
  const colour = p.colour ? clean(p.colourCode) || clean(p.itemCode.includes('/') ? p.itemCode.split('/').pop() : '') || clean(p.colour).slice(0, 3) : ''
  const ist = new Date(p.madeOn.getTime() + 5.5 * 3600 * 1000)
  const yymm = `${String(ist.getUTCFullYear()).slice(-2)}${String(ist.getUTCMonth() + 1).padStart(2, '0')}`
  return [head, colour, clean(p.size), yymm].filter(Boolean).join('-')
}

/** The codes of these pieces, in order: each product and month numbered on from the last given. */
export async function readableGarmentCodes(
  tx: Prisma.TransactionClient,
  pieces: Array<{ itemId: string; sizeId: string | null | undefined; madeOn: Date }>,
): Promise<string[]> {
  const items = new Map(
    (
      await tx.item.findMany({
        where: { id: { in: [...new Set(pieces.map((p) => p.itemId))] } },
        select: { id: true, code: true, color: true, style: { select: { code: true } } },
      })
    ).map((i) => [i.id, i]),
  )
  const sizeIds = [...new Set(pieces.map((p) => p.sizeId).filter((s): s is string => !!s))]
  const sizes = new Map((sizeIds.length ? await tx.size.findMany({ where: { id: { in: sizeIds } }, select: { id: true, code: true } }) : []).map((s) => [s.id, s.code]))
  const colourValues = (await tx.parameter.findUnique({ where: { code: 'COLOUR' }, select: { values: { select: { name: true, code: true } } } }))?.values ?? []
  const colourCode = (name: string | null) => colourValues.find((v) => v.name.trim().toLowerCase() === (name ?? '').trim().toLowerCase())?.code ?? null

  const stems = pieces.map((p) => {
    const item = items.get(p.itemId)
    return codeStem({
      styleCode: item?.style?.code ?? null,
      itemCode: item?.code ?? 'ITEM',
      colour: item?.color ?? null,
      colourCode: colourCode(item?.color ?? null),
      size: p.sizeId ? (sizes.get(p.sizeId) ?? null) : null,
      madeOn: p.madeOn,
    })
  })
  // Each product-and-month's numbers under its own lock, in one order, so two receipts tagged at once never clash.
  const next = new Map<string, number>()
  for (const stem of [...new Set(stems)].sort()) {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${'garment:' + stem}, 0))`
    const [top] = await tx.$queryRaw<Array<{ n: number | null }>>`
      SELECT max(substring(code from ${stem.length + 2}::int)::int) AS n FROM ld_erp.garments
      WHERE code LIKE ${stem + '-%'} AND substring(code from ${stem.length + 2}::int) ~ '^[0-9]+$'`
    next.set(stem, Number(top?.n ?? 0) + 1)
  }
  return stems.map((stem) => {
    const n = next.get(stem)!
    next.set(stem, n + 1)
    return `${stem}-${String(n).padStart(4, '0')}`
  })
}

/** A scanned or typed garment code, tidied: "g 1234", a link, or the code itself. */
export function normaliseGarmentCode(raw: string): string {
  // Only a link is cut down to its code: a challan number keeps its slashes (package.service linkTail).
  let s = linkTail(raw)
  s = s.toUpperCase().replace(/\s+/g, '')
  const digits = s.match(/^G-?(\d{1,10})$/)
  return digits ? `G-${digits[1].padStart(8, '0')}` : s
}

/** A piece's code: a readable one (LDCM-SH-2701-BL-M-2612-0001), or one from before (G-00001234). */
export const isGarmentCode = (raw: string) => {
  const code = normaliseGarmentCode(raw)
  return /^G-\d{8}$/.test(code) || READABLE_GARMENT.test(code)
}

/** Held for the rest of the transaction, so two people cannot tag the same pieces twice. */
export async function lockOrder(tx: Prisma.TransactionClient, moId: string) {
  await tx.$queryRaw`SELECT id FROM ld_erp.manufacturing_orders WHERE id = ${moId} FOR UPDATE`
}

const sameColour = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase()

/**
 * Tags every piece of an order received into finished goods and not yet
 * tagged — or only one item, size or grade of it. Each piece is put back to
 * the cutting bundle it was packed from, oldest bundle first, so scanning it
 * shows its own bundle's journey through the floor.
 */
export async function generateGarments(
  tx: Prisma.TransactionClient,
  moId: string,
  filter: { itemId?: string; sizeId?: string | null; grade?: string },
  userId: string | null,
) {
  await lockOrder(tx, moId)
  const mo = await tx.manufacturingOrder.findUnique({
    where: { id: moId },
    select: {
      moNumber: true,
      tagGarments: true,
      isJobWork: true,
      customerId: true,
      so: { select: { customerId: true } },
      lines: { select: { id: true, styleId: true, color: true } },
    },
  })
  if (!mo) throw new AppError('That manufacturing order does not exist', 404, 'NOT_FOUND')
  // Made on a job-work MO — job work from its sales order or the MO itself — a
  // garment is the customer's: the order's customer, or the direct MO's.
  const jobWorkFor = mo.isJobWork ? (mo.so?.customerId ?? mo.customerId) : null
  if (!mo.tagGarments) {
    throw new AppError(`${mo.moNumber} is not set for garment tags. Switch "Tag garments" on for it first.`, 400, 'NOT_TAGGED_ORDER')
  }
  // A tag marks a saleable garment; a style still in sampling has none.
  await assertStylesInProduction(tx, mo.lines.map((l) => l.styleId))

  const receipts = await tx.finishedGoodsReceipt.findMany({
    where: { moId, cancelledAt: null },
    select: {
      id: true,
      fgrNumber: true,
      receiptDate: true,
      warehouseId: true,
      soId: true,
      brandId: true,
      so: { select: { isJobWork: true, customerId: true } },
      lines: {
        where: {
          ...(filter.itemId ? { itemId: filter.itemId } : {}),
          ...(filter.sizeId !== undefined ? { sizeId: filter.sizeId } : {}),
          ...(filter.grade ? { grade: filter.grade } : {}),
        },
        select: { id: true, itemId: true, sizeId: true, grade: true, qty: true, item: { select: { styleId: true, color: true } } },
      },
    },
    orderBy: { receiptDate: 'asc' },
  })
  const lineIds = receipts.flatMap((r) => r.lines.map((l) => l.id))
  const tagged = await tx.garment.groupBy({
    by: ['fgReceiptLineId'],
    where: { fgReceiptLineId: { in: lineIds }, status: { not: 'VOID' } },
    _count: true,
  })
  const taggedOf = new Map(tagged.map((t) => [t.fgReceiptLineId, t._count]))

  // The bundles each receipt packed from, and how many of each are already tagged.
  const packed = await tx.wipEntry.findMany({
    where: {
      eventType: 'PACK',
      qty: { gt: 0 },
      bucket: { in: ['PACKED', 'PACKED_B'] },
      event: { fgReceiptId: { in: receipts.map((r) => r.id) }, reversedAt: null },
    },
    select: { bundleId: true, moLineId: true, sizeId: true, bucket: true, qty: true, bundle: { select: { bundleNo: true } }, event: { select: { fgReceiptId: true } } },
  })
  const usedRows = await tx.garment.groupBy({
    by: ['fgReceiptId', 'bundleId', 'sizeId', 'grade'],
    where: { fgReceiptId: { in: receipts.map((r) => r.id) }, status: { not: 'VOID' }, bundleId: { not: null } },
    _count: true,
  })
  const used = new Map(usedRows.map((u) => [`${u.fgReceiptId}|${u.bundleId}|${u.sizeId ?? ''}|${u.grade}`, u._count]))
  const moLineOf = new Map(mo.lines.map((l) => [l.id, l]))

  const toCreate: Array<Prisma.GarmentCreateManyInput> = []
  for (const r of receipts) {
    const ownership = jobWorkFor || r.so?.isJobWork ? ('CUSTOMER_OWNED' as const) : ('OWNED' as const)
    for (const l of r.lines) {
      const left = Math.round(Number(l.qty)) - (taggedOf.get(l.id) ?? 0)
      if (left <= 0) continue
      // Bundles of this item, size and grade that this receipt packed.
      const pool = packed
        .filter((p) => {
          const ml = moLineOf.get(p.moLineId)
          return (
            p.event.fgReceiptId === r.id &&
            (p.sizeId ?? null) === (l.sizeId ?? null) &&
            p.bucket === (l.grade === 'B' ? 'PACKED_B' : 'PACKED') &&
            (!ml || (ml.styleId === l.item.styleId && sameColour(ml.color, l.item.color)))
          )
        })
        .sort((a, b) => a.bundle.bundleNo - b.bundle.bundleNo)
        .map((p) => {
          const key = `${r.id}|${p.bundleId}|${l.sizeId ?? ''}|${l.grade}`
          return { key, bundleId: p.bundleId, moLineId: p.moLineId, qty: p.qty }
        })
      let need = left
      for (const b of pool) {
        const free = Math.max(0, b.qty - (used.get(b.key) ?? 0))
        const take = Math.min(need, free)
        for (let i = 0; i < take; i++) toCreate.push(row(r, l, ownership, b.bundleId, b.moLineId))
        used.set(b.key, (used.get(b.key) ?? 0) + take)
        need -= take
        if (!need) break
      }
      // Received without a route (or more than the floor recorded): no bundle to point at.
      for (let i = 0; i < need; i++) toCreate.push(row(r, l, ownership, null, null))
    }
  }
  if (!toCreate.length) return { created: 0, first: null as string | null, last: null as string | null }
  if (toCreate.length > 20_000) throw new AppError('More than 20,000 pieces at once. Tag one size or item at a time.', 400, 'TOO_MANY')

  // Each piece's own readable code, made from its product and the month its receipt brought it in.
  const madeOn = new Map(receipts.map((r) => [r.id, r.receiptDate]))
  const codes = await readableGarmentCodes(
    tx,
    toCreate.map((g) => ({ itemId: g.itemId, sizeId: g.sizeId, madeOn: madeOn.get(g.fgReceiptId) ?? new Date() })),
  )
  toCreate.forEach((g, i) => (g.code = codes[i]))
  const made = await tx.garment.createManyAndReturn({ data: toCreate, select: { id: true, code: true, bundleId: true } })
  await tx.garmentEvent.createMany({
    data: made.map((g) => ({ garmentId: g.id, type: 'TAGGED' as const, createdById: userId })),
  })
  // Each tag's bundle (docs/16 §2.2): where the piece came from on the floor.
  const fromBundles = [...new Set(made.map((g) => g.bundleId).filter((b): b is string => !!b))]
  if (fromBundles.length) {
    const bundleCode = new Map((await tx.productionBundle.findMany({ where: { id: { in: fromBundles } }, select: { id: true, code: true } })).map((b) => [b.id, b.code]))
    await writeLinks(
      tx,
      made
        .filter((g) => g.bundleId && bundleCode.has(g.bundleId))
        .map((g) => ({ parentKind: 'BUNDLE' as const, parentCode: bundleCode.get(g.bundleId!)!, childKind: 'GARMENT' as const, childCode: g.code, qty: 1, uom: 'pcs', eventType: 'TAG', eventId: g.id })),
    )
  }
  return { created: made.length, first: codes[0], last: codes[codes.length - 1] }

  function row(
    r: (typeof receipts)[number],
    l: (typeof receipts)[number]['lines'][number],
    ownership: 'OWNED' | 'CUSTOMER_OWNED',
    bundleId: string | null,
    moLineId: string | null,
  ): Prisma.GarmentCreateManyInput {
    return {
      code: '',
      moId,
      moLineId,
      bundleId,
      fgReceiptId: r.id,
      fgReceiptLineId: l.id,
      itemId: l.itemId,
      sizeId: l.sizeId,
      grade: l.grade,
      warehouseId: r.warehouseId,
      ownership,
      ownerCustomerId: ownership === 'CUSTOMER_OWNED' ? (jobWorkFor ?? r.so?.customerId ?? null) : null,
      // On the share its receipt brought the pieces in on (multi-brand phase 5).
      brandId: ownership === 'OWNED' ? (r.brandId ?? null) : null,
      soId: r.soId,
      createdById: userId,
    }
  }
}

/**
 * A receipt cancelled takes its pieces out of stock, so their tags go too.
 * Pieces already packed or sent cannot be un-received: the stock service has
 * refused the cancel by then, but this says why if it is ever reached.
 */
export async function voidForCancelledReceipt(tx: Prisma.TransactionClient, receiptId: string, reason: string, userId: string | null) {
  const moving = await tx.garment.count({ where: { fgReceiptId: receiptId, status: { in: ['PACKED', 'DISPATCHED'] } } })
  if (moving) throw new AppError(`${moving} tagged pieces of this receipt are packed or sent, so it cannot be cancelled.`, 409, 'GARMENTS_MOVED')
  const live = await tx.garment.findMany({ where: { fgReceiptId: receiptId, status: 'IN_STOCK' }, select: { id: true } })
  if (!live.length) return 0
  await tx.garment.updateMany({ where: { id: { in: live.map((g) => g.id) } }, data: { status: 'VOID' } })
  await tx.garmentEvent.createMany({
    data: live.map((g) => ({ garmentId: g.id, type: 'VOIDED' as const, notes: reason, referenceType: 'FG_RECEIPT_CANCEL', referenceId: receiptId, createdById: userId })),
  })
  return live.length
}
