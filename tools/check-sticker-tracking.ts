/**
 * Sticker tracking checks against a database (docs/16; prompt §16).
 *
 * 1. What is on file (reads only): the trace links agree with the links the
 *    records already carry, every code in them exists, and old stickers still
 *    open from one scan (S9).
 * 2. A chain made for the check (rolled back, nothing kept): a roll sticker
 *    on a receipt and a piece cut from it, a lay of bundles, finished goods
 *    tagged from them and a carton. Each opens from one scan (S9); history
 *    walks up from a garment to the roll and its receipt, and down from the
 *    roll to the garment (S6). This chain's lay is typed, as lays were before
 *    Phase 2, so the check writes its one link (roll → lay) itself.
 * 3. Phase 2, rolls through cutting (tools/sticker-floor-scenarios.ts): S1,
 *    S2, S3 and the edge cases, rolled back the same way.
 *
 * The chain runs only against a database on this machine. From apps/api, with
 * the database in DATABASE_URL (and DIRECT_URL):
 *
 *   npx tsx ../../tools/check-sticker-tracking.ts
 */
import type { Prisma, TraceKind } from '@prisma/client'
import { prisma } from '../packages/database/src/index'
import { plannedLinks } from './backfill-trace-links'
import { findSticker } from '../apps/api/src/services/sticker/lookup'
import { lineage, writeLinks } from '../apps/api/src/services/sticker/traceLinks.service'
import { stickerLink } from '../apps/api/src/services/sticker/resolve'
import { createPackages } from '../apps/api/src/services/package.service'
import { createSalesOrderSchema, prepareOrder } from '../apps/api/src/routes/sales.routes'
import { createMo, createMoSchema, releaseMo } from '../apps/api/src/routes/production.routes'
import { createFgReceipt, createSchema as fgSchema } from '../apps/api/src/routes/finishedGoods.routes'
import { createCutting, cuttingSchema } from '../apps/api/src/services/cutting.service'
import { applyRouting } from '../apps/api/src/services/route.service'
import { generateGarments } from '../apps/api/src/services/garment.service'
import { packCarton } from '../apps/api/src/services/fgCarton.service'
import { floorScenarios } from './sticker-floor-scenarios'

type Db = Prisma.TransactionClient | typeof prisma
let pass = 0, fail = 0, skip = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 400)}` : ''}`)
}
const skipped = (name: string, why: string) => {
  skip++
  console.log(`SKIP  ${name} — ${why}`)
}
// Any address will do: the real one lives in Settings → Company, never in code.
const ADDRESS = 'https://stickers.example.test'
const ROLLBACK = new Error('ROLLBACK')
const stamp = Date.now().toString(36).toUpperCase()
const key = (l: { eventType: string; eventId: string; parentCode: string; childCode: string }) => `${l.eventType}|${l.eventId}|${l.parentCode}|${l.childCode}`

const opens = async (db: Db, what: string, input: string, kind: string, id: string) => {
  const s = await findSticker(db, input)
  check(`${what}: ${JSON.stringify(input)} opens ${kind}`, s?.kind === kind && s.id === id, s ? { kind: s.kind, code: s.code } : null)
}

/** Every code a link names exists in its own table. */
async function codesExist(db: Db, links: Array<{ parentKind: TraceKind; parentCode: string; childKind: TraceKind; childCode: string }>, label: string) {
  const codesOf = (kind: TraceKind) => [...new Set(links.flatMap((l) => [l.parentKind === kind ? l.parentCode : null, l.childKind === kind ? l.childCode : null]).filter((c): c is string => !!c))]
  const counts: Array<[TraceKind, (c: string[]) => Promise<number>]> = [
    ['PACKAGE', (c) => db.stockPackage.count({ where: { code: { in: c } } })],
    ['BUNDLE', (c) => db.productionBundle.count({ where: { code: { in: c } } })],
    ['GARMENT', (c) => db.garment.count({ where: { code: { in: c } } })],
    ['CARTON', (c) => db.fgCarton.count({ where: { code: { in: c } } })],
    ['LAY', (c) => db.cuttingOrder.count({ where: { cutOrderNumber: { in: c } } })],
  ]
  for (const [kind, count] of counts) {
    const codes = codesOf(kind)
    if (!codes.length) continue
    const found = await count(codes)
    check(`${label}: ${kind.toLowerCase()} codes in links exist (${codes.length})`, found === codes.length, { codes: codes.length, found })
  }
}

function isLocal() {
  return ['DATABASE_URL', 'DIRECT_URL'].every((name) => {
    const url = process.env[name]
    if (!url) return name === 'DIRECT_URL'
    try {
      return ['localhost', '127.0.0.1'].includes(new URL(url).hostname)
    } catch {
      return false
    }
  })
}

async function onFile() {
  // ── The links agree with what is on file ───────────────────────────────
  const planned = await plannedLinks()
  const links = await prisma.traceLink.findMany()
  const have = new Map(links.map((l) => [key(l), l]))
  const missing = planned.filter((p) => !have.has(key(p)))
  check(`every link the records call for is written (${planned.length})`, missing.length === 0, missing.slice(0, 5))
  const wrongUndo = planned.filter((p) => {
    const l = have.get(key(p))
    return l && !!l.reversedAt !== !!p.reversedAt
  })
  check('a link is undone exactly when its record was undone (cancelled lay)', wrongUndo.length === 0, wrongUndo.slice(0, 5))
  const wanted = new Set(planned.map(key))
  // A piece sent out and later taken back on a credit note keeps its challan link; nothing else may stand alone.
  const stray = links.filter((l) => !l.reversedAt && !wanted.has(key(l)) && l.eventType !== 'DISPATCH')
  check('no link disagrees with a typed link on file', stray.length === 0, stray.slice(0, 5).map(key))
  await codesExist(prisma, links, 'on file')

  // ── Old stickers open from one scan (S9, E26) ─────────────────────────
  const pkg = await prisma.stockPackage.findFirst({ where: { code: { startsWith: 'PK-' } }, orderBy: { createdAt: 'asc' }, select: { id: true, code: true } })
  if (pkg) {
    const no = String(Number(pkg.code.slice(3)))
    await opens(prisma, 'package', pkg.code, 'PACKAGE', pkg.id)
    await opens(prisma, 'package, bare number', no, 'PACKAGE', pkg.id)
    await opens(prisma, 'package, typed by hand', `pk ${no}`, 'PACKAGE', pkg.id)
    await opens(prisma, 'package, old six digits', `PK-${no.padStart(6, '0')}`, 'PACKAGE', pkg.id)
    await opens(prisma, 'package, phone link', stickerLink(ADDRESS, pkg.code), 'PACKAGE', pkg.id)
  } else skipped('package scans', 'no package on file')
  const barcoded = await prisma.stockPackage.findFirst({ where: { barcode: { not: null } }, select: { id: true, barcode: true } })
  if (barcoded?.barcode) await opens(prisma, "package, the supplier's own barcode", barcoded.barcode, 'PACKAGE', barcoded.id)
  else skipped("supplier's barcode", 'no package carries one')
  const roll = await prisma.customerGRNRoll.findFirst({ where: { rollKey: { not: '' } }, select: { rollKey: true, barcode: true } })
  if (roll?.rollKey) {
    const p = await prisma.stockPackage.findFirst({ where: { barcode: { in: [roll.barcode ?? roll.rollKey, roll.rollKey] } }, select: { id: true } })
    if (p) await opens(prisma, 'package, a job-work roll key', roll.rollKey, 'PACKAGE', p.id)
    else skipped('job-work roll key', 'its roll has no sticker')
  } else skipped('job-work roll key', 'no roll on file')
  const grn = await prisma.gRN.findFirst({ select: { id: true, grnNumber: true } })
  if (grn) await opens(prisma, 'goods receipt number, in small letters', grn.grnNumber.toLowerCase(), 'DOCUMENT', grn.id)
  else skipped('document scans', 'no goods receipt on file')
  check('an unknown code opens nothing', (await findSticker(prisma, 'NO-SUCH-CODE-12345')) === null)
}

async function chain() {
  if (!isLocal()) return skipped('the chain made for the check', 'it writes (and rolls back), so it runs only against a database on this machine')
  // Masters to build on: the demo's own where they exist, else the first of each kind.
  const fabric =
    (await prisma.item.findUnique({ where: { code: 'FAB-COT-001' }, include: { uom: true } })) ??
    (await prisma.item.findFirst({ where: { isActive: true, OR: [{ category: { name: { contains: 'fabric', mode: 'insensitive' } } }, { category: { parent: { name: { contains: 'fabric', mode: 'insensitive' } } } }] }, include: { uom: true } }))
  const style =
    (await prisma.style.findUnique({ where: { code: 'LD-SH-2601' }, include: { sizeGroup: { include: { sizes: true } } } })) ??
    (await prisma.style.findFirst({ where: { sizeGroup: { sizes: { some: {} } } }, include: { sizeGroup: { include: { sizes: true } } } }))
  const fgTemplate = (await prisma.item.findUnique({ where: { code: 'FG-SHRT-001' } })) ?? (await prisma.item.findFirst({ where: { type: 'FINISHED_GOOD', isActive: true } }))
  const cust = await prisma.customer.findFirst({ where: { isActive: true, isBlacklisted: false, OR: [{ shippingStateCode: { not: null } }, { billingStateCode: { not: null } }] }, select: { id: true } })
  // An own brand that is not VHAGAR: never VHAGAR in a test, even one that is rolled back.
  // Where there is none, the chain makes one of its own inside the transaction.
  const ownBrand = { isActive: true, type: 'LD_COTTON_MILLS' as const, NOT: { name: { contains: 'vhagar', mode: 'insensitive' as const } } }
  const brand = (await prisma.brand.findFirst({ where: { ...ownBrand, isDefault: true } })) ?? (await prisma.brand.findFirst({ where: ownBrand, orderBy: { name: 'asc' } })) ?? { id: '' }
  const company = await prisma.company.findFirst({ select: { id: true } })
  const store = await prisma.warehouse.findFirst({ where: { isActive: true, departmentId: null }, select: { id: true } })
  const user = await prisma.user.findFirst({ select: { id: true } })
  const cutOp = await prisma.operation.findFirst({ where: { kind: 'CUTTING', isActive: true }, select: { id: true, departmentId: true } })
  const sizes = [...(style?.sizeGroup?.sizes ?? [])].sort((a, b) => a.sequence - b.sequence)
  const missing = Object.entries({ fabric, style, sizes: sizes[0], fgTemplate, cust, company, store, user, cutOp }).filter(([, v]) => !v).map(([k]) => k)
  if (missing.length) return skipped('the chain made for the check', `the database has no ${missing.join(', ')} to build on`)
  const S = sizes[0]

  try {
    await prisma.$transaction(
      async (tx) => {
        // ── A roll sticker on a receipt, and a piece cut from it ──
        const unit = fabric!.uom.symbol
        const grnRef = `ZZ-GRN-${stamp}`
        const [rollPkg] = await createPackages(tx, {
          spot: { itemId: fabric!.id, warehouseId: store!.id, ownership: 'OWNED', ownerCustomerId: null },
          packType: 'ROLL', qtys: [60], sourceType: 'GRN', sourceRef: grnRef, userId: user!.id, fromPackage: true, unit, itemName: fabric!.name,
        })
        const [piece] = await createPackages(tx, {
          spot: { itemId: fabric!.id, warehouseId: store!.id, ownership: 'OWNED', ownerCustomerId: null },
          packType: 'ROLL', qtys: [5], sourceType: 'SPLIT', sourceRef: grnRef, parentId: rollPkg.id, userId: user!.id, fromPackage: true, unit, itemName: fabric!.name,
        })
        check('a sticker labelled on a receipt is linked to it (code)', (await tx.traceLink.count({ where: { parentKind: 'DOCUMENT', parentCode: grnRef, childCode: rollPkg.code, eventType: 'GRN' } })) === 1)
        check('a piece cut from a sticker is linked to it (code)', (await tx.traceLink.count({ where: { parentCode: rollPkg.code, childCode: piece.code, eventType: 'SPLIT' } })) === 1)

        // ── An order on a one-step route, cut into bundles ──
        const brandId =
          brand.id || (await tx.brand.create({ data: { companyId: company!.id, name: `ZZ Trace test ${stamp}`, code: `ZZ${stamp.slice(-4)}`, docPrefix: `ZZ${stamp.slice(-2)}`, type: 'LD_COTTON_MILLS' } })).id
        const color = `ZZ Trace ${stamp}`
        await tx.style.update({ where: { id: style!.id }, data: { colors: { push: color } } })
        const taxRateId = fgTemplate!.taxRateId ?? (await tx.taxRate.findFirstOrThrow({ where: { rate: 5 } })).id
        const fg = await tx.item.create({
          data: { code: `ZZ-FG-${stamp}`, name: 'Trace test shirt', type: 'FINISHED_GOOD', categoryId: fgTemplate!.categoryId, uomId: fgTemplate!.uomId, styleId: style!.id, color, standardRate: 250, hsnCode: fgTemplate!.hsnCode ?? '6205', taxRateId },
        })
        const { header, lines } = await prepareOrder(tx, createSalesOrderSchema.parse({ customerId: cust!.id, brandId, lines: [{ itemId: fg.id, color, totalQty: 10, unitPrice: 300, sizes: [{ sizeId: S.id, qty: 10 }] }] }))
        const so = await tx.salesOrder.create({ data: { ...header, soNumber: `ZZ-SO-${stamp}`, status: 'CONFIRMED', createdById: user!.id, lines: { create: lines } }, include: { lines: true } })
        const routing = await tx.routing.create({
          data: { code: `ZZ-RT-${stamp}`, name: `ZZ-RT-${stamp}`, styleId: style!.id, steps: { create: [{ sequence: 1, operationId: cutOp!.id, departmentId: cutOp!.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false }] } },
        })
        const draft = await createMo(tx, createMoSchema.parse({ soId: so.id, lines: [{ soLineId: so.lines[0].id, sizes: [{ sizeId: S.id, qty: 10 }] }] }), user!.id)
        await applyRouting(tx, draft.id, routing.id)
        const mo = await releaseMo(tx, draft.id)
        await tx.materialRequisition.create({
          data: { mrNumber: `ZZ-MR-${stamp}`, moId: mo.id, departmentId: cutOp!.departmentId, status: 'APPROVED', lines: { create: [{ itemId: fabric!.id, requestedQty: 20, issuedQty: 20, warehouseId: store!.id }] } },
        })
        const lay = await createCutting(tx, mo.id, cuttingSchema.parse({ fabricItemId: fabric!.id, fabricUsed: 12, sizes: [{ sizeId: S.id, qty: 10 }], bundleSize: 5 }), user!.id)
        const bundles = await tx.productionBundle.findMany({ where: { cuttingOrderId: lay.id }, select: { id: true, code: true }, orderBy: { bundleNo: 'asc' } })
        check(`the lay ${lay.cutOrderNumber} made bundles (${bundles.length})`, bundles.length === 2)
        check('each bundle is linked to its lay (code)', (await tx.traceLink.count({ where: { parentKind: 'LAY', parentCode: lay.cutOrderNumber, childKind: 'BUNDLE', reversedAt: null } })) === bundles.length)
        // Phase 2 lays record their rolls and write this link themselves; until then the check writes it.
        await writeLinks(tx, [{ parentKind: 'PACKAGE', parentCode: rollPkg.code, childKind: 'LAY', childCode: lay.cutOrderNumber, qty: 12, uom: unit, eventType: 'LAY', eventId: lay.id }])

        // ── Into finished goods, tagged, and a carton packed ──
        await tx.manufacturingOrder.update({ where: { id: mo.id }, data: { tagGarments: true } })
        await createFgReceipt(tx, fgSchema.parse({ warehouseId: store!.id, moId: mo.id, lines: [{ itemId: fg.id, sizeId: S.id, qty: 10 }] }), user!.id)
        const tagged = await generateGarments(tx, mo.id, { itemId: fg.id }, user!.id)
        const garments = await tx.garment.findMany({ where: { moId: mo.id }, select: { id: true, code: true, bundleId: true }, orderBy: { code: 'asc' } })
        check(`finished goods tagged (${tagged.created})`, garments.length === 10 && garments.every((g) => g.bundleId))
        check('each tag is linked to its bundle (code)', (await tx.traceLink.count({ where: { parentKind: 'BUNDLE', childKind: 'GARMENT', childCode: { in: garments.map((g) => g.code) } } })) === garments.length)
        const { carton } = await packCarton(tx, { warehouseId: store!.id, soId: so.id, lines: [{ itemId: fg.id, sizeId: S.id, qty: 4 }] }, user!.id)

        // ── One scan opens each of them (S9, E27) ──
        const g = garments[0]
        const b = bundles.find((x) => x.id === g.bundleId)!
        await opens(tx, 'garment, typed short', `g-${Number(g.code.slice(2))}`, 'GARMENT', g.id)
        await opens(tx, 'garment, phone link', stickerLink(ADDRESS, g.code), 'GARMENT', g.id)
        await opens(tx, 'bundle, in small letters', b.code.toLowerCase(), 'BUNDLE', b.id)
        await opens(tx, 'bundle, phone link', stickerLink(ADDRESS, b.code), 'BUNDLE', b.id)
        await opens(tx, 'lay', lay.cutOrderNumber, 'LAY', lay.id)
        await opens(tx, 'lay, phone link', stickerLink(ADDRESS, lay.cutOrderNumber), 'LAY', lay.id)
        // E15 (R18): a lay with typed fabric figures, as every lay before Phase 2, stays as it was and says so.
        check('E15 a typed lay reads "Rolls not recorded for this lay"', !!(await findSticker(tx, lay.cutOrderNumber))?.details.includes('Rolls not recorded for this lay'))
        await opens(tx, 'roll sticker', rollPkg.code, 'PACKAGE', rollPkg.id)
        await opens(tx, 'carton, typed short', `ct${Number(carton.code.slice(3))}`, 'CARTON', carton.id)
        await opens(tx, 'order number', mo.moNumber.toLowerCase(), 'DOCUMENT', mo.id)

        // ── History up and down (S6) ──
        const up = await lineage(tx, { kind: 'GARMENT', code: g.code }, 'up', 12)
        const reaches = (steps: typeof up, kind: TraceKind, code: string, side: 'parent' | 'child') => steps.some((s) => (side === 'parent' ? s.parentKind === kind && s.parentCode === code : s.childKind === kind && s.childCode === code))
        check(`garment ${g.code}: history up reaches its bundle ${b.code}`, reaches(up, 'BUNDLE', b.code, 'parent'), up)
        check(`  … the lay ${lay.cutOrderNumber}`, reaches(up, 'LAY', lay.cutOrderNumber, 'parent'))
        check(`  … the roll ${rollPkg.code}`, reaches(up, 'PACKAGE', rollPkg.code, 'parent'))
        check(`  … and the receipt ${grnRef}`, reaches(up, 'DOCUMENT', grnRef, 'parent'))
        const down = await lineage(tx, { kind: 'PACKAGE', code: rollPkg.code }, 'down', 12)
        check(`roll ${rollPkg.code}: history down reaches the piece ${piece.code}`, reaches(down, 'PACKAGE', piece.code, 'child'))
        check(`  … the lay, both bundles and all ${garments.length} garments`, reaches(down, 'LAY', lay.cutOrderNumber, 'child') && bundles.every((x) => reaches(down, 'BUNDLE', x.code, 'child')) && garments.every((x) => reaches(down, 'GARMENT', x.code, 'child')))
        const capped = await lineage(tx, { kind: 'GARMENT', code: g.code }, 'up', 2)
        check('the depth limit holds (2 steps: bundle, lay; not the roll)', capped.every((s) => s.depth <= 2) && !reaches(capped, 'PACKAGE', rollPkg.code, 'parent'))

        await codesExist(tx, await tx.traceLink.findMany({ where: { createdAt: { gte: new Date(Date.now() - 10 * 60_000) } } }), 'chain')
        throw ROLLBACK
      },
      { timeout: 120_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  check('nothing the chain made was kept', (await prisma.stockPackage.count({ where: { sourceRef: `ZZ-GRN-${stamp}` } })) === 0 && (await prisma.traceLink.count({ where: { parentCode: `ZZ-GRN-${stamp}` } })) === 0)
}

async function main() {
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  console.log(`Checking ${db}\n`)
  await onFile()
  console.log('')
  await chain()
  console.log('')
  // Phase 2: rolls through cutting (S1, S2, S3, E1–E15, E19, E31–E33).
  if (isLocal()) await floorScenarios(check, skipped)
  else skipped('Phase 2: rolls through cutting', 'it writes (and rolls back), so it runs only against a database on this machine')
  console.log(`\n${pass} passed, ${fail} failed, ${skip} skipped`)
}

main()
  .catch((e) => {
    console.error(String((e as Error).stack ?? e).replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'))
    fail++
  })
  .finally(async () => {
    await prisma.$disconnect()
    process.exit(fail ? 1 : 0)
  })
