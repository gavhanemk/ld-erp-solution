import type { Prisma } from '@prisma/client'
import type { z } from 'zod'
import { prisma } from '@ld-erp/database'
import { dryRun } from '../lib/dryRun'
import type { issueAllSchema } from '../schemas/inventory.schemas'
import { AppError } from '../middleware/errorHandler'
import type { AuthRequest } from '../middleware/auth'
import { issueRequisition } from '../routes/inventory.routes'
import { checkFifo, lockPackage, looseByLot, packageRules, positionOf, replacementsOf, round3, scanWhere, stickerDefaultsFrom, takeFromPackage } from './package.service'
import { issueToFloor, onFloorRules, receiverFor } from './sticker/custody.service'
import { printedQr } from './sticker/resolve'

type Db = Prisma.TransactionClient

/**
 * The requisition window's issue (26 Dec 2026, the owner: "scan, then confirm
 * once", and stickers made in the window for stock that has none).
 *
 * Which of a requisition's lines are issued by their sticker — the item's
 * category says so, or it has stickers in store — and, for those, how much of
 * its stock in each store has no sticker yet: what the window offers to make
 * stickers for, instead of a typed box the server would refuse.
 */
export async function stickerFacts(db: Db, mrId: string) {
  const lines = await db.materialRequisitionLine.findMany({
    where: { mrId },
    select: {
      id: true,
      itemId: true,
      ownership: true,
      ownerCustomerId: true,
      item: { select: { categoryId: true, packType: true, packQty: true, uom: { select: { symbol: true, name: true } } } },
    },
  })
  type Loose = { lineId: string; warehouseId: string; store: string; qty: number; packType: string; perPack: number | null; lotNo: string | null }
  if (!lines.length) return { bySticker: [] as string[], byQuantity: [] as string[], loose: [] as Loose[] }
  const rule = await packageRules(db)
  const itemIds = [...new Set(lines.map((l) => l.itemId))]
  // The stores each item is in: by its stock on the ledger, and by stickers still on a rack.
  const [held, stickered] = await Promise.all([
    db.$queryRaw<Array<{ itemId: string; warehouseId: string; store: string; ownership: string; ownerCustomerId: string | null }>>`
      SELECT DISTINCT l."itemId", l."warehouseId", w.name AS store, l.ownership::text AS ownership, l."ownerCustomerId"
      FROM ld_erp.stock_ledger l JOIN ld_erp.warehouses w ON w.id = l."warehouseId"
      WHERE l."itemId" = ANY(${itemIds}) AND l."sizeId" IS NULL
      GROUP BY l."itemId", l."warehouseId", w.name, l.ownership, l."ownerCustomerId"
      HAVING SUM(l."inQty" - l."outQty") > 0.0005`,
    db.stockPackage.groupBy({ by: ['itemId'], where: { itemId: { in: itemIds }, status: 'IN_STOCK' }, _count: true }),
  ])
  const hasStickers = new Set(stickered.map((s) => s.itemId))
  const withStickers = lines.filter((l) => hasStickers.has(l.itemId) || (l.item.categoryId ? rule(l.item.categoryId).tracked : false))
  // Issued by quantity (28 Dec 2026, the owner): typed, its stickers taken oldest first. Scan each: fabric rolls, tagged items.
  const modeOf = (l: (typeof lines)[number]) => (l.item.categoryId ? rule(l.item.categoryId).issueMode : 'QUANTITY') ?? 'QUANTITY'
  const byQuantity = withStickers.filter((l) => modeOf(l) === 'QUANTITY').map((l) => l.id)
  const bySticker = withStickers.filter((l) => modeOf(l) !== 'QUANTITY').map((l) => l.id)
  const loose: Loose[] = []
  for (const l of lines) {
    if (!bySticker.includes(l.id)) continue
    const spots = held.filter((h) => h.itemId === l.itemId && h.ownership === l.ownership && (h.ownerCustomerId ?? null) === (l.ownerCustomerId ?? null))
    for (const s of spots) {
      const spot = { itemId: l.itemId, warehouseId: s.warehouseId, ownership: l.ownership, ownerCustomerId: l.ownerCustomerId ?? null }
      const pos = await positionOf(db, spot)
      if (pos.loose <= 0.0005) continue
      // How its stickers are made by default, as Packaging pending makes them: the kind of package and how much on each.
      const d = stickerDefaultsFrom(l.item, l.item.categoryId ? rule(l.item.categoryId) : { tracked: true, packType: null, category: '' })
      // One entry a lot: each sticker carries the lot its stock came in with.
      for (const part of await looseByLot(db, spot, pos.loose)) {
        loose.push({ lineId: l.id, warehouseId: s.warehouseId, store: s.store, qty: part.qty, packType: d.packType, perPack: d.perPack ?? null, lotNo: part.lotNo })
      }
    }
  }
  return { bySticker, byQuantity, loose }
}

/** What a retired sticker became, in words: scan the sticker that took its place. */
export async function retiredMessage(tx: Prisma.TransactionClient, pkg: { id: string; code: string; status?: string }, unit: string, outcome: string) {
  const now = await replacementsOf(tx, pkg.id)
  const list = now.map((n) => `${n.code} (${n.qty} ${unit})`.replace(' )', ')')).join(', ')
  if (pkg.status === 'MERGED') {
    return now.length
      ? `Sticker ${pkg.code} was retired when its package was put together with others. It is now ${list}: scan that sticker instead. ${outcome}`
      : `Sticker ${pkg.code} was retired when its package was put together with others, and nothing of it is left in stock. ${outcome}`
  }
  return now.length
    ? `Sticker ${pkg.code} was retired when part of its roll went out. What is left of it is now ${list}: scan that sticker instead. ${outcome}`
    : `Sticker ${pkg.code} was retired when its roll was split, and nothing of it is left in stock. ${outcome}`
}

export interface PackageIssueInput {
  mrId: string
  lineId: string
  qty: number
  /** The store manager's reason for taking a newer package before an older one. */
  fifoReason?: string | null
  /** "To whom" (docs/16 R2): a contractor from the master, for a roll kept tracked on the floor. */
  toContractorId?: string | null
  /** Added without scanning its sticker (29 Dec 2026), and why: kept on the sticker's history. */
  unscanned?: boolean
  unscannedReason?: string | null
  /** The phone's issue list it went on (29 Dec 2026): named on the sticker's history, for the trail both ways. */
  viaList?: string | null
}

/** An issue list's short reference, as the desk and the phone show it and each sticker's history names it: "#HMXFVK". */
export const listRef = (id: string) => `#${id.slice(-6).toUpperCase()}`
/** What a sticker's history adds for how it went: without scanning (and why), on the phone's issue list. */
const issueNotes = (input: PackageIssueInput) =>
  [
    input.unscanned ? `issued without scanning${input.unscannedReason ? `: ${input.unscannedReason}` : ''}` : null,
    input.viaList ? `on the phone's issue list ${listRef(input.viaList)}` : null,
  ].filter(Boolean) as string[]

/**
 * What every sticker meets before any of it leaves the store, for a requisition's issue or an order's Job Work Out
 * challan (job work design Part 3, 31 Dec 2026: one set of scan-time checks for both): used up, retired, withdrawn,
 * a fixed asset, held, waiting for inspection, or less in it than asked. `send`: said as sending, for the challan.
 */
export async function assertStickerGoes(tx: Db, pkg: Awaited<ReturnType<typeof lockPackage>>, qty: number, opts: { send?: boolean } = {}) {
  const unit = pkg.item.uom?.symbol ?? ''
  const send = !!opts.send
  if (pkg.status === 'EMPTY') {
    // Already used up: say where it went, so nobody hunts for the roll.
    const last = await tx.stockPackageMove.findFirst({ where: { packageId: pkg.id, type: 'ISSUED' }, orderBy: { createdAt: 'desc' } })
    throw new AppError(
      last
        ? `Sticker ${pkg.code} was already issued on ${last.createdAt.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })} to ${last.referenceNumber ?? 'a requisition'}${last.notes ? ` (${last.notes})` : ''}. ${send ? 'Nothing was sent.' : 'No second issue was posted.'}`
        : `Sticker ${pkg.code} is empty; nothing can be ${send ? 'sent' : 'issued'} from it. ${send ? 'Nothing was sent.' : 'No issue was posted.'}`,
      409,
      'ALREADY_ISSUED',
    )
  }
  if (pkg.status === 'SPLIT' || pkg.status === 'MERGED') throw new AppError(await retiredMessage(tx, pkg, unit, send ? 'Nothing was sent.' : 'Nothing was issued.'), 409, 'STICKER_RETIRED')
  if (pkg.status !== 'IN_STOCK') throw new AppError(`${pkg.code} is withdrawn; nothing can be ${send ? 'sent' : 'issued'} from it.`, 400, 'NOT_IN_STOCK')
  // A machine is not used up: it moves to the department it works at.
  if (pkg.item.type === 'FIXED_ASSET') {
    throw new AppError(`${pkg.code} is a fixed asset (${pkg.item.code}). It is not ${send ? 'sent on a job work challan here' : 'issued'}: move it to the department it goes to, with Move.`, 400, 'FIXED_ASSET')
  }
  // A held roll stays on the rack until an approver releases it or it goes back to the customer.
  if (pkg.grade === 'R') {
    throw new AppError(`${pkg.code} is on hold: rejected at receipt${pkg.sourceRef ? ` on ${pkg.sourceRef}` : ''}. It cannot be ${send ? 'sent' : 'issued'} until an approver releases it.`, 409, 'HELD')
  }
  if (pkg.grade === 'Q') throw new AppError(`${pkg.code} is To inspect: it came back from a job worker and waits for inspection. It cannot be ${send ? 'sent' : 'issued'} until it is inspected.`, 409, 'TO_INSPECT')
  if (qty > Number(pkg.qty) + 1e-9) throw new AppError(`${pkg.code} has only ${Number(pkg.qty)} ${unit} in it.`, 400, 'OVER_PACKAGE')
}

/** Whose rolls an MO's work may take (multi-brand phase 5): its own brand's and central ones for our stock; central alone otherwise. */
export const usableShares = (ownership: string, moBrandId: string | null | undefined): Array<string | null> => (ownership === 'OWNED' && moBrandId ? [moBrandId, null] : [null])

/** Another brand's earmark is not this order's to take. `notOurs`: what it is not, in the message's words. */
export async function assertShare(tx: Db, pkg: { code: string; brandId: string | null }, usable: Array<string | null>, notOurs = "this requisition's to issue") {
  if (usable.includes(pkg.brandId ?? null)) return
  const whose = pkg.brandId ? (await tx.brand.findUnique({ where: { id: pkg.brandId }, select: { name: true } }))?.name : null
  throw new AppError(`${pkg.code} is assigned to ${whose ?? 'another brand'}: it is not ${notOurs}. Scan another roll, or move it between the brands first (approved).`, 409, 'OTHER_BRANDS_STOCK')
}

/**
 * One sticker issued against a requisition line: every rule of the scan
 * route (withdrawn, emptied, retired, held, a fixed asset, more than it holds,
 * another item or owner, another brand's share, FIFO), the issue itself, and
 * the package taken down — or handed onto the floor for a roll kept tracked.
 * The body of POST /packages/:id/issue, shared with the requisition window's
 * one issue of several stickers (26 Dec 2026). `exclude`: packages issued in
 * the same go, which do not count as older stock left on the rack.
 */
export async function issueFromPackage(tx: Db, packageId: string, input: PackageIssueInput, user: AuthRequest['user'], opts: { exclude?: string[] } = {}) {
  const pkg = await lockPackage(tx, packageId)
  const unit = pkg.item.uom?.symbol ?? ''
  await assertStickerGoes(tx, pkg, input.qty)
  const line = await tx.materialRequisitionLine.findUnique({ where: { id: input.lineId }, select: { mrId: true, itemId: true, ownership: true, ownerCustomerId: true } })
  if (!line || line.mrId !== input.mrId) throw new AppError('That line is not on this requisition.', 400, 'WRONG_LINE')
  if (line.itemId !== pkg.itemId) throw new AppError(`That requisition line is not for ${pkg.item.name}.`, 400, 'WRONG_ITEM')
  if (line.ownership !== pkg.ownership || (line.ownerCustomerId ?? null) !== (pkg.ownerCustomerId ?? null)) {
    throw new AppError("That requisition wants a different owner's stock than this package holds.", 400, 'WRONG_OWNER')
  }

  // Whose roll it is (multi-brand phase 5): an MO's issue may take its own
  // brand's rolls and central ones; another brand's earmark is not its to take.
  const forMo = await tx.materialRequisition.findUnique({ where: { id: input.mrId }, select: { mo: { select: { brandId: true } } } })
  const usable = usableShares(line.ownership, forMo?.mo?.brandId)
  await assertShare(tx, pkg, usable)

  // FIFO: an older package of the same item in this store goes first,
  // unless the store manager lets this one go, with a reason.
  const fifo = await checkFifo(tx, pkg, user, input.fifoReason, unit, opts.exclude ?? [], usable)

  // The issue itself, with every rule the Issue screen has.
  // The scanned package comes down below, by itself: no other sticker is touched.
  const issued = await issueRequisition(tx, input.mrId, { lines: [{ lineId: input.lineId, issueQty: input.qty, warehouseId: pkg.warehouseId }] }, user, { stickers: 'caller', fromShare: pkg.brandId ?? null })

  // A roll kept tracked after issue (docs/16 R2, R3): it goes on the floor
  // to the receiver, whole or as a sticker of its own for the part issued.
  const category = (await tx.item.findUnique({ where: { id: pkg.itemId }, select: { categoryId: true } }))?.categoryId
  if ((await onFloorRules(tx))(category)) {
    const mr = { id: issued.after.id, mrNumber: issued.after.mrNumber, moId: issued.after.moId ?? null }
    const to = await receiverFor(tx, { moId: mr.moId, departmentId: issued.after.departmentId }, input.toContractorId)
    const went = await issueToFloor(tx, pkg, input.qty, {
      mr,
      to,
      userId: user!.id,
      unit,
      scanned: !input.unscanned,
      fifo,
      note: issueNotes(input).join(' · ') || null,
    })
    const audit = { mr: issued.after as unknown, handedOver: issued.handedOver as unknown }
    const stays = went.cutOff ? round3(Number(pkg.qty) - input.qty) : 0
    return {
      audit,
      pkgId: pkg.id,
      scannedId: pkg.id,
      code: pkg.code,
      mrId: issued.after.id,
      mrNumber: issued.after.mrNumber,
      left: stays,
      issuedAs: went.code,
      newSticker: went.cutOff ? { id: went.id, code: went.code, qty: went.qty } : null,
      fifoReason: fifo.fifoReason,
      onFloor: { handoverId: went.handoverId, to: went.to.name } as { handoverId: string; to: string } | null,
      message: went.cutOff
        ? `${input.qty} ${unit} of ${pkg.code} issued on ${issued.after.mrNumber} as ${went.code}, to ${went.to.name}: print its sticker. It is theirs once they count it in; ${stays} ${unit} stays on ${pkg.code}.`
        : `${pkg.code} (${input.qty} ${unit}) issued on ${issued.after.mrNumber} to ${went.to.name}. It stays tracked on the floor and is theirs once they count it in.`,
    }
  }

  // Part of a packet: it keeps its code and its sticker, and only what it
  // holds goes down — 50, then 40, then 35. All of it: the packet is empty.
  const ref = { referenceType: 'MATERIAL_REQUISITION', referenceId: input.mrId, referenceNumber: issued.after.mrNumber }
  const { left } = await takeFromPackage(tx, pkg, input.qty, {
    ...ref,
    ...fifo,
    notes: [`To ${issued.after.department?.name ?? 'production'}`, ...issueNotes(input)].join(' · '),
    userId: user?.id ?? null,
  })
  const audit = { mr: issued.after as unknown, handedOver: issued.handedOver as unknown }
  return {
    audit,
    pkgId: pkg.id,
    scannedId: pkg.id,
    code: pkg.code,
    mrId: issued.after.id,
    mrNumber: issued.after.mrNumber,
    left,
    issuedAs: pkg.code,
    // A part issued no longer makes a new sticker; kept for a repeat of an issue from before.
    newSticker: null as { id: string; code: string; qty: number } | null,
    fifoReason: fifo.fifoReason,
    onFloor: null as { handoverId: string; to: string } | null,
    message:
      left > 0
        ? `${input.qty} ${unit} issued from ${pkg.code} against ${issued.after.mrNumber}. ${left} ${unit} left on the same sticker.`
        : `${input.qty} ${unit} issued from ${pkg.code} against ${issued.after.mrNumber}. The package is now empty.`,
  }
}

export type IssueAllInput = Pick<z.infer<typeof issueAllSchema>, 'stickers' | 'lines'>

/** Each sticker by its id: one named by its code instead (the phone's issue QR carries codes) is looked up. */
export async function withIds(tx: Db, stickers: IssueAllInput['stickers']) {
  const codes = [...new Set(stickers.filter((s) => !s.packageId && s.code).map((s) => s.code!))]
  const found = codes.length ? await tx.stockPackage.findMany({ where: { code: { in: codes } }, select: { id: true, code: true } }) : []
  const idOf = new Map(found.map((p) => [p.code, p.id]))
  return stickers.map((s) => {
    const packageId = s.packageId ?? idOf.get(s.code ?? '')
    if (!packageId) throw new AppError(`No sticker with the code ${s.code ?? '(none)'}. Scan the QR on the desk again.`, 404, 'NOT_FOUND')
    return { ...s, packageId }
  })
}

/**
 * The requisition window's one issue (26 Dec 2026, the owner: "scan, then
 * confirm once"): every sticker on the list through the same rules as a scan,
 * then the typed quantities through the issue's own rules — which still refuse
 * a typed quantity for an item issued by sticker. Inside the caller's
 * transaction, so one refusal leaves nothing issued.
 */
export async function issueAll(tx: Db, mrId: string, input: IssueAllInput, user: AuthRequest['user'], opts: { viaList?: string | null } = {}) {
  const body = { ...input, stickers: await withIds(tx, input.stickers) }
  const ids = body.stickers.map((s) => s.packageId)
  const twice = ids.find((id, i) => ids.indexOf(id) !== i)
  if (twice) {
    const code = (await tx.stockPackage.findUnique({ where: { id: twice }, select: { code: true } }))?.code ?? 'A sticker'
    throw new AppError(`${code} is on the list twice. Take one off, or change its quantity.`, 400, 'SAME_STICKER_TWICE')
  }
  // What each scanned sticker is, for the slip's list of stickers to hand over: its item, its unit and its rack.
  const known = new Map(
    (await tx.stockPackage.findMany({ where: { id: { in: ids } }, select: { id: true, rack: true, item: { select: { name: true, uom: { select: { symbol: true } } } } } })).map((p) => [p.id, p]),
  )
  // Added without scanning: allowed for every item; one whose category is issued by scanning each sticker says why.
  if (body.stickers.some((s) => s.unscanned && !(s.unscannedReason ?? '').trim())) {
    const rule = await packageRules(tx)
    const lines = await tx.materialRequisitionLine.findMany({ where: { mrId }, select: { id: true, item: { select: { name: true, categoryId: true } } } })
    for (const s of body.stickers) {
      if (!s.unscanned || (s.unscannedReason ?? '').trim()) continue
      const l = lines.find((x) => x.id === s.lineId)
      if (l?.item.categoryId && rule(l.item.categoryId).issueMode === 'SCAN') {
        throw new AppError(`${l.item.name.trim()} is issued by scanning its stickers: say why it is added without scanning.`, 400, 'NO_SCAN_REASON')
      }
    }
  }
  const stickers: Array<Awaited<ReturnType<typeof issueFromPackage>> & Partial<PickedSticker>> = []
  for (const s of body.stickers) {
    const out = await issueFromPackage(
      tx,
      s.packageId,
      { mrId, lineId: s.lineId, qty: s.qty, fifoReason: s.fifoReason ?? null, toContractorId: s.toContractorId ?? null, unscanned: !!s.unscanned, unscannedReason: s.unscannedReason ?? null, viaList: opts.viaList ?? null },
      user,
      {
        exclude: ids.filter((id) => id !== s.packageId),
      },
    )
    const k = known.get(s.packageId)
    stickers.push({ ...out, qty: s.qty, unit: k?.item.uom?.symbol ?? '', item: k?.item.name ?? '', rack: k?.rack ?? null })
  }
  // Typed quantities: an item issued by quantity takes its stickers oldest first, never one already in this go.
  const { typed, picked } = body.lines.length ? await issueTyped(tx, mrId, { lines: body.lines }, user, { exclude: ids, viaList: opts.viaList }) : { typed: null, picked: [] }
  const after = await tx.materialRequisition.findUniqueOrThrow({ where: { id: mrId }, select: { mrNumber: true, lines: { where: { approval: 'APPROVED' }, select: { requestedQty: true, issuedQty: true } } } })
  const words = (x: { audit: { handedOver: unknown } }) => (Array.isArray(x.audit.handedOver) ? (x.audit.handedOver as string[]) : [])
  const handedOver = [...stickers.flatMap(words), ...picked.flatMap(words), ...(typed?.handedOver ?? [])]
  const stillOwed = after.lines.filter((l) => Number(l.requestedQty) - Number(l.issuedQty) > 0.0005).length
  return { mrNumber: after.mrNumber, stickers: [...stickers, ...picked], picked, typed, handedOver, stillOwed }
}

/*
 * The issue list for the store phone (29 Dec 2026, the owner: "one consolidated Issue QR … it should only act as a
 * link to the selected issue transaction"). The desk's list is kept, and the QR carries only its id — small enough
 * for a phone to read off the screen whatever the number of stickers. It holds nothing and reserves nothing: the
 * phone runs the issue's own rules when Issue is pressed. Whether the desk added a sticker without scanning is not
 * kept: the phone checks each box itself.
 */
type Reader = Prisma.TransactionClient | typeof prisma

export async function saveIssueList(db: Reader, mrId: string, body: IssueAllInput, userId: string) {
  const mr = await db.materialRequisition.findUnique({ where: { id: mrId }, select: { id: true, mrNumber: true, lines: { select: { id: true } } } })
  if (!mr) throw new AppError('Requisition not found', 404, 'NOT_FOUND')
  const mine = new Set(mr.lines.map((l) => l.id))
  if ([...body.stickers, ...body.lines].some((x) => !mine.has(x.lineId))) throw new AppError(`One of those lines is not on ${mr.mrNumber}. Reopen it and try again.`, 400, 'WRONG_LINE')
  const stickers = await withIds(db as Db, body.stickers)
  const found = await db.stockPackage.count({ where: { id: { in: stickers.map((s) => s.packageId) } } })
  if (found !== new Set(stickers.map((s) => s.packageId)).size) throw new AppError('One of those stickers no longer exists. Build the list again.', 404, 'NOT_FOUND')
  const kept = {
    stickers: stickers.map((s) => ({ packageId: s.packageId, lineId: s.lineId, qty: s.qty, fifoReason: s.fifoReason ?? null, toContractorId: s.toContractorId ?? null })),
    lines: body.lines.map((l) => ({ lineId: l.lineId, warehouseId: l.warehouseId ?? null, issueQty: l.issueQty })),
  }
  const list = await db.issuePickList.create({ data: { mrId, body: kept, createdById: userId }, select: { id: true } })
  // What each sticker's label carries, so the desk can show it on the screen exactly as printed.
  const [labels, company] = await Promise.all([
    db.stockPackage.findMany({ where: { id: { in: kept.stickers.map((s) => s.packageId) } }, select: { id: true, code: true, printedLinkAddress: true, printCount: true } }),
    db.company.findFirst({ select: { stickerLinkAddress: true } }),
  ])
  const qr = Object.fromEntries(labels.map((p) => [p.id, printedQr(p, company?.stickerLinkAddress)]))
  return { id: list.id, ref: listRef(list.id), mrNumber: mr.mrNumber, stickers: kept.stickers.length, lines: kept.lines.length, qr }
}

/** The list as the phone reads it: each sticker with its code, and whether it has been issued already. */
export async function readIssueList(db: Reader, mrId: string, id: string) {
  const list = await db.issuePickList.findFirst({ where: { id, mrId } })
  if (!list) throw new AppError('This issue list was not found. Scan the QR on the desk again.', 404, 'NOT_FOUND')
  const body = list.body as unknown as {
    stickers: Array<{ packageId: string; lineId: string; qty: number; fifoReason: string | null; toContractorId: string | null }>
    lines: Array<{ lineId: string; warehouseId: string | null; issueQty: number }>
  }
  const [codes, maker] = await Promise.all([
    db.stockPackage.findMany({ where: { id: { in: body.stickers.map((s) => s.packageId) } }, select: { id: true, code: true } }),
    db.user.findUnique({ where: { id: list.createdById }, select: { name: true } }),
  ])
  const codeOf = new Map(codes.map((p) => [p.id, p.code]))
  const issuer = list.issuedById ? await db.user.findUnique({ where: { id: list.issuedById }, select: { name: true } }) : null
  return {
    id: list.id,
    ref: listRef(list.id),
    mrId: list.mrId,
    createdAt: list.createdAt,
    createdBy: maker?.name ?? null,
    issuedAt: list.issuedAt,
    issuedBy: issuer?.name ?? null,
    /** What each sticker did, once issued. */
    result: (list.result as { stickers?: Array<{ code: string; item: string; unit: string; qty: number; left: number; issuedAs: string | null }> } | null)?.stickers ?? null,
    stickers: body.stickers.map((s) => ({ ...s, code: codeOf.get(s.packageId) ?? '' })),
    lines: body.lines,
  }
}

/** What each sticker did on the phone's Issue of a list, kept on the list with who pressed it. */
export async function recordIssueList(
  tx: Db,
  id: string,
  userId: string | null,
  stickers: Array<{ code: string; item?: string; unit?: string; qty?: number; left?: number; issuedAs?: string }>,
) {
  const result = {
    stickers: stickers.map((x) => ({ code: x.code, item: x.item ?? '', unit: x.unit ?? '', qty: x.qty ?? 0, left: x.left ?? 0, issuedAs: x.issuedAs && x.issuedAs !== x.code ? x.issuedAs : null })),
  }
  await tx.issuePickList.update({ where: { id }, data: { issuedById: userId, result } })
}

/**
 * A requisition's issue lists for the phone, newest first, in detail (29 Dec 2026, the owner: "we should have track of
 * this sticker (one sticker for all) also in detail"): its reference, who made it and when, whether it was issued, by
 * whom and when, and each sticker on it — how much went, what is left on it, or the sticker made for the part that went.
 */
export async function issueListsOf(db: Reader, mrId: string) {
  const lists = await db.issuePickList.findMany({ where: { mrId }, orderBy: { createdAt: 'desc' }, take: 30 })
  if (!lists.length) return []
  type Body = { stickers: Array<{ packageId: string; lineId: string; qty: number }>; lines: Array<{ lineId: string; issueQty: number }> }
  const ids = [...new Set(lists.flatMap((l) => (l.body as unknown as Body).stickers.map((s) => s.packageId)))]
  const [packs, people, lines] = await Promise.all([
    db.stockPackage.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, item: { select: { name: true, uom: { select: { symbol: true } } } } } }),
    db.user.findMany({ where: { id: { in: [...new Set(lists.flatMap((l) => [l.createdById, l.issuedById].filter((x): x is string => !!x)))] } }, select: { id: true, name: true } }),
    db.materialRequisitionLine.findMany({ where: { mrId }, select: { id: true, item: { select: { name: true, uom: { select: { symbol: true } } } } } }),
  ])
  const pack = new Map(packs.map((p) => [p.id, p]))
  const who = new Map(people.map((u) => [u.id, u.name]))
  const line = new Map(lines.map((l) => [l.id, l]))
  return lists.map((l) => {
    const body = l.body as unknown as Body
    const done = (l.result as { stickers?: Array<{ code: string; item: string; unit: string; qty: number; left: number; issuedAs: string | null }> } | null)?.stickers
    const stickers =
      done ??
      body.stickers.map((s) => {
        const p = pack.get(s.packageId)
        return { code: p?.code ?? '', item: p?.item.name.trim() ?? '', unit: p?.item.uom?.symbol ?? '', qty: s.qty, left: null as number | null, issuedAs: null as string | null }
      })
    return {
      id: l.id,
      ref: listRef(l.id),
      createdAt: l.createdAt,
      createdBy: who.get(l.createdById) ?? null,
      issuedAt: l.issuedAt,
      issuedBy: l.issuedById ? (who.get(l.issuedById) ?? null) : null,
      stickers,
      loose: body.lines.map((x) => ({ item: line.get(x.lineId)?.item.name.trim() ?? '', unit: line.get(x.lineId)?.item.uom?.symbol ?? '', qty: x.issueQty })),
    }
  })
}

/** The phone's Issue of a list: issued once. Inside the issue's own transaction, so a refused issue leaves it open. */
export async function claimIssueList(tx: Db, mrId: string, id: string) {
  const [list] = await tx.$queryRaw<Array<{ mrId: string; issuedAt: Date | null }>>`SELECT "mrId", "issuedAt" FROM ld_erp.issue_pick_lists WHERE id = ${id} FOR UPDATE`
  if (!list || list.mrId !== mrId) throw new AppError('This issue list was not found. Scan the QR on the desk again.', 404, 'NOT_FOUND')
  if (list.issuedAt) {
    const when = list.issuedAt.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
    throw new AppError(`This list was already issued, on ${when}. Nothing more was issued.`, 409, 'LIST_ISSUED')
  }
  await tx.issuePickList.update({ where: { id }, data: { issuedAt: new Date() } })
}

/** A sticker the issue took by itself, for the slip's pick list: which box to hand over, and from where. */
export interface PickedSticker {
  packageId: string
  code: string
  lineId: string
  item: string
  qty: number
  unit: string
  rack: string | null
}

/**
 * Typed quantities issued (28 Dec 2026, the owner: bulk items issued by
 * quantity, not sticker by sticker). An item whose category is issued by
 * quantity takes the quantity from its stickers in that store, oldest first —
 * the same order FIFO asks for — each through the sticker's own issue, so
 * stock, sticker balances and the trail move together; what the stickers do
 * not cover comes from its stock without a sticker. Everything else goes
 * through the issue's own rules as typed (a scan-each item is refused there).
 * `exclude`: stickers already in this go.
 */
export async function issueTyped(
  tx: Db,
  mrId: string,
  body: { lines: Array<{ lineId: string; issueQty: number; warehouseId?: string | null }>; issueDate?: Date },
  user: AuthRequest['user'],
  opts: { exclude?: string[]; viaList?: string | null } = {},
) {
  const rule = await packageRules(tx)
  const mr = await tx.materialRequisition.findUnique({
    where: { id: mrId },
    select: {
      mo: { select: { brandId: true } },
      lines: { select: { id: true, itemId: true, warehouseId: true, ownership: true, ownerCustomerId: true, item: { select: { name: true, categoryId: true, uom: { select: { symbol: true } } } } } },
    },
  })
  if (!mr) throw new AppError('Requisition not found', 404, 'NOT_FOUND')
  const taken = new Set(opts.exclude ?? [])
  const picked: Array<Awaited<ReturnType<typeof issueFromPackage>> & PickedSticker> = []
  const rest: typeof body.lines = []
  for (const t of body.lines) {
    const line = mr.lines.find((l) => l.id === t.lineId)
    const mode = line?.item.categoryId ? rule(line.item.categoryId).issueMode : 'QUANTITY'
    if (!line || mode !== 'QUANTITY' || !(t.issueQty > 0)) {
      rest.push(t)
      continue
    }
    const warehouseId = t.warehouseId || line.warehouseId
    // The requisition's own brand's stickers and central ones, as a scan would take (multi-brand phase 5).
    const shares = line.ownership === 'OWNED' && mr.mo?.brandId ? [mr.mo.brandId] : []
    const stickers = await tx.stockPackage.findMany({
      where: {
        itemId: line.itemId,
        warehouseId,
        ownership: line.ownership,
        ownerCustomerId: line.ownerCustomerId ?? null,
        status: 'IN_STOCK',
        grade: { notIn: ['R', 'Q'] },
        qty: { gt: 0 },
        id: { notIn: [...taken] },
        OR: [{ brandId: null }, ...(shares.length ? [{ brandId: { in: shares } }] : [])],
      },
      orderBy: [{ createdAt: 'asc' }, { code: 'asc' }],
      select: { id: true, code: true, qty: true, rack: true },
    })
    let left = round3(t.issueQty)
    for (const p of stickers) {
      if (left <= 0.0005) break
      const qty = round3(Math.min(left, Number(p.qty)))
      taken.add(p.id)
      const out = await issueFromPackage(tx, p.id, { mrId, lineId: line.id, qty, viaList: opts.viaList ?? null }, user, { exclude: [...taken] })
      picked.push({ ...out, packageId: p.id, code: p.code, lineId: line.id, item: line.item.name, qty, unit: line.item.uom?.symbol ?? '', rack: p.rack })
      left = round3(left - qty)
    }
    // What its stickers do not cover: from its stock without a sticker, by the issue's own rules.
    if (left > 0.0005) rest.push({ ...t, warehouseId, issueQty: left })
  }
  const typed = rest.length ? await issueRequisition(tx, mrId, { ...(body.issueDate ? { issueDate: body.issueDate } : {}), lines: rest }, user) : null
  return { typed, picked }
}

/**
 * Several stickers onto the list in one go (29 Dec 2026, the owner: Issue now "taking too much time" on live — a call a
 * sticker): the oldest first, in the order the window shows them, each through the very check a scan gets — its own
 * issue run and undone — until the quantity is covered, the last only in part. One request, one transaction rolled
 * back; nothing is issued. Stops at the first sticker refused, with why, as the one-by-one loop did.
 */
export async function checkStickersInOrder(
  mrId: string,
  input: { lineId: string; qty: number; candidates: string[]; picked: Array<{ packageId: string; lineId: string; qty: number }> },
  user: AuthRequest['user'],
): Promise<StickerCheck[]> {
  return dryRun(async (tx) => {
    const line = await tx.materialRequisitionLine.findUnique({ where: { id: input.lineId }, select: { mrId: true, requestedQty: true, issuedQty: true } })
    if (!line || line.mrId !== mrId) return [{ ok: false, packageId: null, code: '', lineId: input.lineId, problem: { code: 'WRONG_LINE', message: 'That line is not on this requisition.' } }]
    const onList = input.picked.filter((p) => p.lineId === input.lineId).reduce((t, p) => t + p.qty, 0)
    let left = round3(Math.min(input.qty, Number(line.requestedQty) - Number(line.issuedQty) - onList))
    const floor = await onFloorRules(tx)
    const taken = new Set(input.picked.map((p) => p.packageId))
    const out: StickerCheck[] = []
    for (const id of input.candidates) {
      if (left <= 0.0005) break
      if (taken.has(id)) continue
      const pkg = await tx.stockPackage.findUnique({
        where: { id },
        select: { id: true, code: true, qty: true, item: { select: { name: true, categoryId: true, uom: { select: { symbol: true } } } }, warehouse: { select: { name: true } } },
      })
      if (!pkg) continue
      const qty = round3(Math.min(left, Number(pkg.qty)))
      if (!(qty > 0)) continue
      // Its own check, as a scan of it alone would be: run, then undone.
      await tx.$executeRawUnsafe('SAVEPOINT fill_one')
      try {
        await issueFromPackage(tx, pkg.id, { mrId, lineId: input.lineId, qty }, user, { exclude: [...taken] })
        await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT fill_one')
      } catch (e) {
        await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT fill_one')
        if (!(e instanceof AppError)) throw e
        out.push({ ok: false, packageId: pkg.id, code: pkg.code, lineId: input.lineId, problem: { code: e.code ?? 'REFUSED', message: e.message } })
        break
      }
      taken.add(pkg.id)
      out.push({ ok: true, packageId: pkg.id, code: pkg.code, lineId: input.lineId, qty, max: Number(pkg.qty), unit: pkg.item.uom?.symbol ?? '', item: pkg.item.name, store: pkg.warehouse?.name ?? '', onFloor: floor(pkg.item.categoryId) })
      left = round3(left - qty)
    }
    return out
  })
}

/** A sticker scanned into the window's list: where it goes, how much of it, or why it cannot. */
export type StickerCheck =
  | { ok: true; packageId: string; code: string; lineId: string; qty: number; max: number; unit: string; item: string; store: string; onFloor: boolean }
  | { ok: false; packageId: string | null; code: string; lineId: string | null; problem: { code: string; message: string } }

/**
 * A sticker scanned or picked in the requisition window, checked at once
 * (26 Dec 2026): the line it is for — its item and owner, the one with most
 * still owed after the stickers already on the list — how much of it to take
 * (what is still owed, never more than it holds), and every rule of the issue,
 * run and rolled back. Nothing is issued here.
 */
export async function checkSticker(
  mrId: string,
  input: { code: string; picked: Array<{ packageId: string; lineId: string; qty: number }>; fifoReason?: string | null },
  user: AuthRequest['user'],
): Promise<StickerCheck> {
  const raw = input.code.trim()
  const no = (code: string, message: string, extra: { packageId?: string | null; lineId?: string | null; code?: string } = {}): StickerCheck => ({
    ok: false,
    packageId: extra.packageId ?? null,
    code: extra.code ?? raw,
    lineId: extra.lineId ?? null,
    problem: { code, message },
  })
  const found = raw ? await prisma.stockPackage.findFirst({ where: await scanWhere(prisma, raw), select: { id: true } }) : null
  if (!found) return no('NOT_FOUND', `No sticker with the code ${raw || '(nothing)'}. Check the sticker, or type the number under the QR.`)
  const pkg = await prisma.stockPackage.findUniqueOrThrow({
    where: { id: found.id },
    select: {
      id: true,
      code: true,
      qty: true,
      itemId: true,
      ownership: true,
      ownerCustomerId: true,
      item: { select: { name: true, categoryId: true, uom: { select: { symbol: true } } } },
      warehouse: { select: { name: true } },
    },
  })
  const unit = pkg.item.uom?.symbol ?? ''
  const at = { packageId: pkg.id, code: pkg.code }
  if (input.picked.some((p) => p.packageId === pkg.id)) return no('SAME_STICKER_TWICE', `${pkg.code} is already on the list. Change its quantity there instead.`, at)
  const mr = await prisma.materialRequisition.findUnique({
    where: { id: mrId },
    select: { mrNumber: true, lines: { select: { id: true, itemId: true, ownership: true, ownerCustomerId: true, requestedQty: true, issuedQty: true } } },
  })
  if (!mr) return no('NOT_FOUND', 'That requisition no longer exists.', at)
  const ofItem = mr.lines.filter((l) => l.itemId === pkg.itemId)
  if (!ofItem.length) return no('NOT_ON_REQUISITION', `${pkg.code} is ${pkg.item.name}, which is not asked for on ${mr.mrNumber}.`, at)
  const mine = ofItem.filter((l) => l.ownership === pkg.ownership && (l.ownerCustomerId ?? null) === (pkg.ownerCustomerId ?? null))
  if (!mine.length) {
    const theirs = pkg.ownership === 'CUSTOMER_OWNED'
    return no('WRONG_OWNER', `${pkg.code} is ${theirs ? "the customer's own" : 'our own'} stock; ${mr.mrNumber} asks for ${theirs ? 'our own' : "the customer's own"}.`, at)
  }
  const owed = (l: (typeof mine)[number]) =>
    round3(Number(l.requestedQty) - Number(l.issuedQty) - input.picked.filter((p) => p.lineId === l.id).reduce((t, p) => t + p.qty, 0))
  const line = [...mine].sort((a, b) => owed(b) - owed(a))[0]
  if (owed(line) <= 0.0005) return no('NOTHING_OWED', `${pkg.item.name} is already covered on the list: nothing more of it is still owed on ${mr.mrNumber}.`, { ...at, lineId: line.id })
  const qty = round3(Math.min(Number(pkg.qty), owed(line)))
  try {
    await dryRun((tx) =>
      issueFromPackage(tx, pkg.id, { mrId, lineId: line.id, qty, fifoReason: input.fifoReason ?? null }, user, { exclude: input.picked.map((p) => p.packageId) }),
    )
  } catch (e) {
    if (e instanceof AppError) return no(e.code ?? 'REFUSED', e.message, { ...at, lineId: line.id })
    throw e
  }
  const onFloor = (await onFloorRules(prisma))(pkg.item.categoryId)
  return { ok: true, ...at, lineId: line.id, qty, max: Number(pkg.qty), unit, item: pkg.item.name, store: pkg.warehouse?.name ?? '', onFloor }
}
