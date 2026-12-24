import type { Prisma } from '@prisma/client'
import { COMPANY_STYLE_PREFIX, PIECE_CODE, cleanCodePart, pieceCodeStem, productCodeFor } from '@ld-erp/shared'
import { AppError } from '../middleware/errorHandler'
import { defaultInHouseBrand, ensureInHouseBrand, ensureProductCode } from '../lib/productCode'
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
 * A piece's own code (23 Dec 2026, the owner: "a human-readable, meaningful and unique code so users can identify
 * the exact product simply by looking at the code", made "when the finished goods are created"; then "make it
 * little small" and "in house brand wise: VHA for vhagar, LDCM for Ld cotton mills"):
 *
 *   VHA-SH-2701-BL-M-000457
 *   │   └ product ──┘ └ the piece's serial: one running number for every piece of every style
 *   └ the style's In House Brand's code (LDCM, VHA): never the stock's brand of the day, so it never changes
 *
 * The product is the style's product code (SH-2701, kept on the style: lib/productCode), the colour (its code in
 * the Colours master) and the size (the size run's code), so the code is read without looking anything up. The
 * month made prints on the tag (MFD), not in the code. The serial (23 Dec 2026, the owner: "globally sequential
 * across all styles and garment types", "each unit must have its own unique serial number") is the database's own
 * counter (garment_code_seq): taken one at a time even when two people tag at once, never handed out again (a
 * withdrawn tag keeps its). A save that fails can leave a gap; a number is never given twice. Six digits, growing to
 * seven past 999,999.
 */
/** A piece's code: VHA-SH-2701-BL-M-000457 (@ld-erp/shared PIECE_CODE). */
export const READABLE_GARMENT = PIECE_CODE

/** A piece's colour as a code: its code in the Colours master, else the one its item code ends with (SHI-001/BL), else its first letters. */
function colourPart(p: { itemCode: string; colour: string | null; colourCode: string | null }): string | null {
  if (!p.colour) return null
  return (
    cleanCodePart(p.colourCode) ||
    cleanCodePart(p.itemCode.includes('/') ? p.itemCode.split('/').pop() : '') ||
    cleanCodePart(p.colour).slice(0, 3)
  )
}

/** The codes of these pieces, in order, each with the next serial of the one counter for every piece. */
export async function readableGarmentCodes(
  tx: Prisma.TransactionClient,
  pieces: Array<{ itemId: string; sizeId: string | null | undefined }>,
): Promise<string[]> {
  const items = new Map(
    (
      await tx.item.findMany({
        where: { id: { in: [...new Set(pieces.map((p) => p.itemId))] } },
        select: { id: true, code: true, color: true, styleId: true },
      })
    ).map((i) => [i.id, i]),
  )
  // Each style's product code and In House Brand (made now if it has none yet, and kept from then on).
  const products = new Map<string, string>()
  const brands = new Map<string, string>()
  for (const styleId of new Set([...items.values()].map((i) => i.styleId).filter((x): x is string => !!x))) {
    products.set(styleId, await ensureProductCode(tx, styleId))
    brands.set(styleId, cleanCodePart((await ensureInHouseBrand(tx, styleId)).code))
  }
  const fallbackBrand = cleanCodePart((await defaultInHouseBrand(tx))?.code) || COMPANY_STYLE_PREFIX
  const sizeIds = [...new Set(pieces.map((p) => p.sizeId).filter((x): x is string => !!x))]
  const sizes = new Map((sizeIds.length ? await tx.size.findMany({ where: { id: { in: sizeIds } }, select: { id: true, code: true } }) : []).map((x) => [x.id, x.code]))
  const colourValues = (await tx.parameter.findUnique({ where: { code: 'COLOUR' }, select: { values: { select: { name: true, code: true } } } }))?.values ?? []
  const colourCode = (name: string | null) => colourValues.find((v) => v.name.trim().toLowerCase() === (name ?? '').trim().toLowerCase())?.code ?? null

  const stems = pieces.map((p) => {
    const item = items.get(p.itemId)
    const itemCode = item?.code ?? 'ITEM'
    return pieceCodeStem({
      brandCode: (item?.styleId && brands.get(item.styleId)) || fallbackBrand,
      // An item with no style (made before styles had items) stands for its own product.
      productCode: (item?.styleId && products.get(item.styleId)) || productCodeFor(itemCode.split('/')[0], [], new Set()),
      colourCode: colourPart({ itemCode, colour: item?.color ?? null, colourCode: colourCode(item?.color ?? null) }),
      sizeCode: cleanCodePart(p.sizeId ? sizes.get(p.sizeId) : null) || null,
    })
  })
  if (!stems.length) return []
  // One serial a piece, from the one counter, in the order the pieces come.
  const serials = (
    await tx.$queryRaw<Array<{ n: bigint }>>`SELECT nextval('ld_erp.garment_code_seq') AS n FROM generate_series(1, ${stems.length}::int)`
  )
    .map((r) => Number(r.n))
    .sort((x, y) => x - y)
  return stems.map((stem, i) => `${stem}-${String(serials[i]).padStart(6, '0')}`)
}

/** A scanned or typed piece code, tidied: small letters, spaces, or the QR's link, read as the code itself. */
export function normaliseGarmentCode(raw: string): string {
  // Only a link is cut down to its code: a challan number keeps its slashes (package.service linkTail).
  return linkTail(raw).toUpperCase().replace(/\s+/g, '')
}

/** A piece's code: VHA-SH-2701-BL-M-000457. */
export const isGarmentCode = (raw: string) => READABLE_GARMENT.test(normaliseGarmentCode(raw))

/** Held for the rest of the transaction, so two people cannot tag the same pieces twice. */
export async function lockOrder(tx: Prisma.TransactionClient, moId: string) {
  await tx.$queryRaw`SELECT id FROM ld_erp.manufacturing_orders WHERE id = ${moId} FOR UPDATE`
}

/**
 * Our piece tags go only on own-brand orders (23 Dec 2026, the owner): no customer's brand on the order, and not job
 * work on the customer's material. Those carry the customer's stickers, never our tags. An order's job work already
 * follows its sales order's (production.routes createMo).
 */
export const ownBrandOrder = (mo: { isJobWork: boolean; outsideBrandId: string | null }) => !mo.isJobWork && !mo.outsideBrandId

const notOwnBrand = (moNumber: string) =>
  new AppError(
    `${moNumber} is made under a customer's brand or from the customer's material, so its pieces carry the customer's stickers, not our tags.`,
    400,
    'NOT_OWN_BRAND',
  )

/** Pieces of the order that carry our tags (a withdrawn tag does not count). */
const taggedPieces = (tx: Prisma.TransactionClient, moId: string) => tx.garment.count({ where: { moId, status: { not: 'VOID' } } })

/** Our tags switched on or off for an order: on only for an own-brand order, off only while none of its pieces is tagged. */
export async function setTagGarments(tx: Prisma.TransactionClient, moId: string, on: boolean): Promise<{ moNumber: string; tagGarments: boolean }> {
  // Held first, so Generate cannot tag pieces between the count below and the switch.
  await lockOrder(tx, moId)
  const mo = await tx.manufacturingOrder.findUnique({ where: { id: moId }, select: { moNumber: true, isJobWork: true, outsideBrandId: true } })
  if (!mo) throw new AppError('That manufacturing order does not exist', 404, 'NOT_FOUND')
  if (on && !ownBrandOrder(mo)) throw notOwnBrand(mo.moNumber)
  if (!on) {
    const n = await taggedPieces(tx, moId)
    if (n) throw new AppError(`${n} pieces of ${mo.moNumber} are already tagged, so its tags cannot be switched off.`, 409, 'ALREADY_TAGGED')
  }
  await tx.manufacturingOrder.update({ where: { id: moId }, data: { tagGarments: on } })
  return { moNumber: mo.moNumber, tagGarments: on }
}

/**
 * After an order's brand or job work changes: one no longer own-brand has our tags switched off, refused while any of
 * its pieces carries one; one that has become own-brand has them switched on, as a new own-brand order does.
 */
export async function applyTagRule(tx: Prisma.TransactionClient, moId: string, wasOwn: boolean): Promise<'ON' | 'OFF' | null> {
  const mo = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: moId }, select: { moNumber: true, isJobWork: true, outsideBrandId: true, tagGarments: true } })
  const own = ownBrandOrder(mo)
  if (own === wasOwn) return null
  if (!own) {
    const n = await taggedPieces(tx, moId)
    if (n) {
      throw new AppError(
        `${n} ${n === 1 ? 'piece' : 'pieces'} of ${mo.moNumber} already ${n === 1 ? 'carries' : 'carry'} our tags, so it cannot be made a customer-brand or job-work order.`,
        409,
        'ALREADY_TAGGED',
      )
    }
  }
  if (mo.tagGarments === own) return null
  await tx.manufacturingOrder.update({ where: { id: moId }, data: { tagGarments: own } })
  // Said back, so the save's reply and the order's history can say it.
  return own ? 'ON' : 'OFF'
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
  /** receiptId: only one receipt's pieces (a carton closed at the Packing step, barcodes Phase 3). */
  filter: { itemId?: string; sizeId?: string | null; grade?: string; receiptId?: string },
  userId: string | null,
) {
  await lockOrder(tx, moId)
  const mo = await tx.manufacturingOrder.findUnique({
    where: { id: moId },
    select: {
      moNumber: true,
      tagGarments: true,
      isJobWork: true,
      outsideBrandId: true,
      customerId: true,
      so: { select: { customerId: true } },
      lines: { select: { id: true, styleId: true, color: true } },
    },
  })
  if (!mo) throw new AppError('That manufacturing order does not exist', 404, 'NOT_FOUND')
  // Customer goods carry the customer's stickers, never our tags.
  if (!ownBrandOrder(mo)) throw notOwnBrand(mo.moNumber)
  // Made on a job-work MO — job work from its sales order or the MO itself — a
  // garment is the customer's: the order's customer, or the direct MO's.
  const jobWorkFor = mo.isJobWork ? (mo.so?.customerId ?? mo.customerId) : null
  if (!mo.tagGarments) {
    throw new AppError(`${mo.moNumber} is not set for garment tags. Switch "Tag garments" on for it first.`, 400, 'NOT_TAGGED_ORDER')
  }
  // A tag marks a saleable garment; a style still in sampling has none.
  await assertStylesInProduction(tx, mo.lines.map((l) => l.styleId))

  const receipts = await tx.finishedGoodsReceipt.findMany({
    where: { moId, cancelledAt: null, ...(filter.receiptId ? { id: filter.receiptId } : {}) },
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

  // Each piece's own code: its brand of ours, its product and the next serial.
  const codes = await readableGarmentCodes(
    tx,
    toCreate.map((g) => ({ itemId: g.itemId, sizeId: g.sizeId })),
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
