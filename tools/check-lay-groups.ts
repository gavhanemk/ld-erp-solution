/**
 * A lay of several colours (docs/16 §23, Phase 9). On a database on this machine only, in one
 * transaction that is rolled back: an order of one style in two colours, each colour issued to the
 * same cutter from its own fabric, laid together on one table with its own ratio. From apps/api:
 *
 *   npx tsx ../../tools/check-lay-groups.ts
 *
 * Checks: the colours a lay can take; the lay sheet for both; the preview, colour by colour, each with
 * its own ratio and marker; what is refused (one colour, a colour twice, a roll on two colours, a roll
 * of the other colour's cloth); the save — each colour's cut, bundles on its own job card's line, roll
 * moves and links, all under the lay's number; the same save sent twice; one colour alone cannot be
 * undone; the whole lay undone, every roll back.
 */
import { prisma } from '../packages/database/src/index'
import { createSalesOrderSchema, prepareOrder } from '../apps/api/src/routes/sales.routes'
import { createMo, createMoSchema, releaseMo } from '../apps/api/src/routes/production.routes'
import { applyRouting } from '../apps/api/src/services/route.service'
import { undoLay } from '../apps/api/src/services/sticker/lay.service'
import { DIFFERENT_MARKER, layGroupSchema, laySheetGroupData, openIssues, previewLayGroup, saveLayGroup, undoLayGroup } from '../apps/api/src/services/sticker/layGroup.service'
import { approvedBom } from './testBom'

let pass = 0, fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 400)}` : ''}`)
}
const ROLLBACK = new Error('ROLLBACK')
const local = ['DATABASE_URL', 'DIRECT_URL'].every((n) => {
  const u = process.env[n]
  if (!u) return n === 'DIRECT_URL'
  try {
    return ['localhost', '127.0.0.1'].includes(new URL(u).hostname)
  } catch {
    return false
  }
})
async function refusal(fn: () => Promise<unknown>): Promise<{ code: string | null; message: string }> {
  try {
    await fn()
    return { code: null, message: '' }
  } catch (e) {
    const err = e as { code?: string; message?: string; issues?: Array<{ message: string }> }
    return { code: err.code ?? (err.issues ? 'ZOD' : 'ERROR'), message: err.issues?.[0]?.message ?? err.message ?? String(e) }
  }
}
const close = (a: unknown, b: number) => Math.abs(Number(a) - b) < 0.001

async function main() {
  if (!local) {
    console.log('SKIP  it writes (and rolls back), so it runs only against a database on this machine')
    return
  }
  const stamp = Date.now().toString(36).toUpperCase()
  // A style of the brand the order is made under (one order carries one brand): our own LD Cotton Mills brands, the first
  // by name as the brand below, oldest first so the pick does not hang on row order.
  const style = await prisma.style.findFirstOrThrow({
    where: { sizeGroup: { sizes: { some: {} } }, OR: [{ brandId: null }, { brand: { is: { isActive: true, type: 'LD_COTTON_MILLS', NOT: { name: { contains: 'vhagar', mode: 'insensitive' } } } } }] },
    orderBy: [{ brand: { name: 'asc' } }, { createdAt: 'asc' }],
    include: { sizeGroup: { include: { sizes: true } } },
  })
  const sizes = [...style.sizeGroup!.sizes].sort((a, b) => a.sequence - b.sequence)
  if (sizes.length < 2) throw new Error('This check needs a style with two sizes.')
  const [SA, SB] = sizes
  const fgTemplate = await prisma.item.findFirstOrThrow({ where: { type: 'FINISHED_GOOD', isActive: true } })
  // A database whose finished goods carry no GST rate (a copy of live): the test items take one of its rates.
  const anyRate = fgTemplate.taxRateId ? null : await prisma.taxRate.findFirst({ orderBy: { rate: 'desc' }, select: { id: true } })
  const fabrics = await prisma.item.findMany({ where: { isActive: true, type: 'RAW_MATERIAL', uomId: { not: undefined } }, take: 2, orderBy: { code: 'asc' } })
  if (fabrics.length < 2) throw new Error('This check needs two raw materials, one fabric a colour.')
  const [FA, FB] = fabrics
  const cust = await prisma.customer.findFirstOrThrow({ where: { isActive: true, isBlacklisted: false, NOT: { name: { contains: 'vhagar', mode: 'insensitive' } }, OR: [{ shippingStateCode: { not: null } }, { billingStateCode: { not: null } }] } })
  const brand = await prisma.brand.findFirst({ where: { isActive: true, type: 'LD_COTTON_MILLS', NOT: { name: { contains: 'vhagar', mode: 'insensitive' } } }, orderBy: { name: 'asc' } })
  const company = await prisma.company.findFirstOrThrow({ select: { id: true } })
  const store = await prisma.warehouse.findFirstOrThrow({ where: { isActive: true, departmentId: null } })
  const user = await prisma.user.findFirstOrThrow({ where: { status: 'ACTIVE' } })
  const cutOp = await prisma.operation.findFirstOrThrow({ where: { kind: 'CUTTING', isActive: true } })
  const sewOp = await prisma.operation.findFirstOrThrow({ where: { kind: 'STITCHING', isActive: true } })

  try {
    await prisma.$transaction(
      async (tx) => {
        const refused = async (fn: () => Promise<unknown>) => {
          await tx.$executeRawUnsafe('SAVEPOINT refusal')
          const r = await refusal(fn)
          await tx.$executeRawUnsafe(r.code ? 'ROLLBACK TO SAVEPOINT refusal' : 'RELEASE SAVEPOINT refusal')
          return r
        }
        await tx.operation.updateMany({ where: { id: { in: [cutOp.id, sewOp.id] } }, data: { captureFields: [] } })
        const cutter = await tx.contractor.create({ data: { code: `ZZG${stamp}`.slice(0, 20), name: `ZZ Lay cutter ${stamp}`, operationIds: [cutOp.id] } })
        const brandId = brand?.id ?? (await tx.brand.create({ data: { companyId: company.id, name: `ZZ Lays ${stamp}`, code: `ZZ${stamp.slice(-4)}`, docPrefix: `ZZ${stamp.slice(-2)}`, type: 'LD_COTTON_MILLS' } })).id
        // One style in two colours.
        const colours = [`ZZ White ${stamp}`, `ZZ Blue ${stamp}`]
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: colours } } })
        await approvedBom(tx, style.id, colours)
        const fgs = []
        for (const [k, color] of colours.entries()) {
          fgs.push(
            await tx.item.create({
              data: { code: `ZZ-FGG${k}-${stamp}`, name: `Lay test shirt ${k}`, type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 250, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId ?? anyRate?.id ?? null },
            }),
          )
        }
        const plan = [{ sizeId: SA.id, qty: 10 }, { sizeId: SB.id, qty: 10 }]
        const { header, lines } = await prepareOrder(
          tx,
          createSalesOrderSchema.parse({ customerId: cust.id, brandId, lines: fgs.map((fg, k) => ({ itemId: fg.id, color: colours[k], totalQty: 20, unitPrice: 300, sizes: plan })) }),
        )
        const so = await tx.salesOrder.create({ data: { ...header, soNumber: `ZZ-SOG-${stamp}`, status: 'CONFIRMED', createdById: user.id, lines: { create: lines } }, include: { lines: true } })
        const routing = await tx.routing.create({
          data: {
            code: `ZZ-RTG-${stamp}`,
            name: `ZZ-RTG-${stamp}`,
            styleId: style.id,
            steps: {
              create: [
                { sequence: 1, operationId: cutOp.id, departmentId: cutOp.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false },
                { sequence: 2, operationId: sewOp.id, departmentId: sewOp.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false },
              ],
            },
          },
        })
        const draft = await createMo(tx, createMoSchema.parse({ soId: so.id, lines: so.lines.map((l) => ({ soLineId: l.id, sizes: plan })) }), user.id)
        await applyRouting(tx, draft.id, routing.id)
        const mo = await releaseMo(tx, draft.id)
        const moLines = await tx.mOLine.findMany({ where: { moId: mo.id }, orderBy: { id: 'asc' } })
        const lineOf = (color: string) => moLines.find((l) => l.color === color)!
        await tx.materialRequisition.create({
          data: { mrNumber: `ZZ-MRG-${stamp}`, moId: mo.id, departmentId: cutOp.departmentId, status: 'APPROVED', lines: { create: [FA, FB].map((f) => ({ itemId: f.id, requestedQty: 100, issuedQty: 100, warehouseId: store.id })) } },
        })
        // Each colour issued to the cutter from its own fabric.
        const issueOf = (k: number, fabricItemId: string) =>
          tx.cuttingOrder.create({
            data: { cutOrderNumber: `ZZ-CUTG-${stamp}-${k + 1}`, moId: mo.id, moLineId: lineOf(colours[k]).id, plannedPieces: 20, status: 'IN_PROGRESS', cutterName: cutter.name, fabricItemId, plannedBreakup: { [SA.id]: 10, [SB.id]: 10 }, bundleSize: 5 },
          })
        const white = await issueOf(0, FA.id)
        const blue = await issueOf(1, FB.id)
        const roll = (code: string, itemId: string, qty: number) =>
          tx.stockPackage.create({
            data: { code, itemId, warehouseId: store.id, ownership: 'OWNED', packType: 'ROLL', initialQty: qty, qty, lotNo: 'ZZL1', sourceType: 'GRN', status: 'ON_FLOOR', holderKind: 'CONTRACTOR', holderId: cutter.id, heldForMoId: mo.id },
          })
        const w1 = await roll(`PK-ZGW${stamp}`, FA.id, 30)
        const b1 = await roll(`PK-ZGB${stamp}`, FB.id, 30)

        // ── The colours a lay can take, and the lay sheet for both ──
        const open = await openIssues(tx, mo.id)
        check('the order’s colours with the cutter, not yet laid, are offered for the lay', open.length === 2 && open.some((i) => i.colour === colours[0]) && open.some((i) => i.colour === colours[1]), open.map((i) => i.colour))
        const sheet = await laySheetGroupData(tx, [white.id, blue.id])
        check('the lay sheet for both colours: each colour its own rolls, under the first colour’s number', sheet.colours === 2 && sheet.code === white.cutOrderNumber && sheet.parts[0].rolls.some((r) => r.code === w1.code) && !sheet.parts[0].rolls.some((r) => r.code === b1.code) && sheet.parts[1].rolls.some((r) => r.code === b1.code), sheet.parts.map((p) => p.rolls.map((r) => r.code)))

        // White: 2 of size A and 1 of size B a ply, 5 plies of a 2.50 m marker. Blue: its own ratio and marker, 1 A and 2 B a ply, 4 plies of 3.00 m.
        const body = (extra: object = {}, parts?: object[]) =>
          layGroupSchema.parse({
            contractorId: cutter.id,
            markerLength: 2.5,
            bundleSize: 5,
            clientKey: `ZZG-${stamp}`,
            parts: parts ?? [
              { issueId: white.id, sizes: [{ sizeId: SA.id, perPly: 2 }, { sizeId: SB.id, perPly: 1 }], rolls: [{ packageId: w1.id, plies: 5, endBit: 17.5 }] },
              { issueId: blue.id, markerLength: 3, sizes: [{ sizeId: SA.id, perPly: 1 }, { sizeId: SB.id, perPly: 2 }], rolls: [{ packageId: b1.id, plies: 4, endBit: 18 }] },
            ],
            ...extra,
          })
        const pv = await previewLayGroup(tx, mo.id, body())
        const pw = pv.parts.find((p) => p.issueId === white.id)!.check
        const pb = pv.parts.find((p) => p.issueId === blue.id)!.check
        check('the preview, colour by colour: nothing stops it', pv.problems.length === 0, pv.problems)
        check('White by its own ratio: 10 of A, 5 of B from 5 plies', pw.sizes.find((z) => z.sizeId === SA.id)?.good === 10 && pw.sizes.find((z) => z.sizeId === SB.id)?.good === 5, pw.sizes)
        check('Blue by its own ratio and marker: 4 of A, 8 of B from 4 plies, 12.00 m used', pb.sizes.find((z) => z.sizeId === SA.id)?.good === 4 && pb.sizes.find((z) => z.sizeId === SB.id)?.good === 8 && close(pb.rolls[0].used, 12), { sizes: pb.sizes, used: pb.rolls[0].used })
        check('the lay’s totals: 9 plies, 27 pieces, from 2 rolls', pv.totals.plies === 9 && pv.totals.pieces === 27 && pv.totals.rolls === 2, pv.totals)

        // ── The same marker, or a different one (the owner, 14 Dec 2026) ──
        const pvWhite = pv.parts.find((p) => p.issueId === white.id)!
        const pvBlue = pv.parts.find((p) => p.issueId === blue.id)!
        check('different: Blue’s own ratio and marker are said to need a step lay on a longer table', pvBlue.differentMarker && pvBlue.note === DIFFERENT_MARKER && !pvWhite.differentMarker && pvWhite.note === null, [pvWhite.note, pvBlue.note])
        check('… and Blue keeps its own figures', pb.sizes.find((z) => z.sizeId === SA.id)?.good === 4 && close(pb.rolls[0].used, 12))
        const sameRatio = [{ sizeId: SA.id, perPly: 2 }, { sizeId: SB.id, perPly: 1 }]
        const same = await previewLayGroup(tx, mo.id, body({}, [
          { issueId: white.id, sizes: sameRatio, rolls: [{ packageId: w1.id, plies: 5, endBit: 17.5 }] },
          { issueId: blue.id, sizes: sameRatio, rolls: [{ packageId: b1.id, plies: 4, endBit: 20 }] },
        ]))
        check('the same: Blue with White’s ratio and the lay’s marker has no note', same.parts.every((p) => !p.differentMarker && p.note === null) && same.problems.length === 0, same.parts.map((p) => p.note))
        const sameStated = await previewLayGroup(tx, mo.id, body({}, [
          { issueId: white.id, sizes: sameRatio, rolls: [{ packageId: w1.id, plies: 5, endBit: 17.5 }] },
          { issueId: blue.id, markerLength: 2.5, sizes: sameRatio, rolls: [{ packageId: b1.id, plies: 4, endBit: 20 }] },
        ]))
        check('the same: Blue giving the lay’s own marker length again is still the same marker', sameStated.parts.every((p) => !p.differentMarker))
        const markerOnly = await previewLayGroup(tx, mo.id, body({}, [
          { issueId: white.id, sizes: sameRatio, rolls: [{ packageId: w1.id, plies: 5, endBit: 17.5 }] },
          { issueId: blue.id, markerLength: 3, sizes: sameRatio, rolls: [{ packageId: b1.id, plies: 4, endBit: 18 }] },
        ]))
        check('different: the same ratio on another marker length is a different marker', markerOnly.parts.find((p) => p.issueId === blue.id)?.differentMarker === true)
        const ratioOnly = await previewLayGroup(tx, mo.id, body({}, [
          { issueId: white.id, sizes: sameRatio, rolls: [{ packageId: w1.id, plies: 5, endBit: 17.5 }] },
          { issueId: blue.id, sizes: [{ sizeId: SA.id, perPly: 1 }, { sizeId: SB.id, perPly: 2 }], rolls: [{ packageId: b1.id, plies: 4, endBit: 20 }] },
        ]))
        check('different: another ratio on the same marker length is a different marker', ratioOnly.parts.find((p) => p.issueId === blue.id)?.differentMarker === true)

        // ── What is refused ──
        const one = await refused(async () => layGroupSchema.parse({ markerLength: 2.5, parts: [{ issueId: white.id, sizes: [{ sizeId: SA.id, perPly: 1 }], rolls: [{ packageId: w1.id, plies: 1 }] }] }))
        check('one colour is an ordinary lay, not a lay of several colours', one.code === 'ZOD' && one.message.includes('two colours'), one)
        const twice = await previewLayGroup(tx, mo.id, body({}, [
          { issueId: white.id, sizes: [{ sizeId: SA.id, perPly: 2 }], rolls: [{ packageId: w1.id, plies: 5, endBit: 17.5 }] },
          { issueId: white.id, sizes: [{ sizeId: SA.id, perPly: 2 }], rolls: [{ packageId: b1.id, plies: 4, endBit: 18 }] },
        ]))
        check('a colour on the lay twice is refused', twice.problems.some((m) => m.includes('twice')), twice.problems)
        const shared = await previewLayGroup(tx, mo.id, body({}, [
          { issueId: white.id, sizes: [{ sizeId: SA.id, perPly: 2 }], rolls: [{ packageId: w1.id, plies: 5, endBit: 17.5 }] },
          { issueId: blue.id, sizes: [{ sizeId: SA.id, perPly: 1 }], rolls: [{ packageId: w1.id, plies: 2, endBit: 0 }, { packageId: b1.id, plies: 4, endBit: 18 }] },
        ]))
        check('a roll on two colours is refused: a roll is laid as one colour', shared.problems.some((m) => m.includes('on two colours')), shared.problems)
        const mixed = await previewLayGroup(tx, mo.id, body({}, [
          { issueId: white.id, sizes: [{ sizeId: SA.id, perPly: 2 }], rolls: [{ packageId: b1.id, plies: 4, endBit: 20 }] },
          { issueId: blue.id, sizes: [{ sizeId: SA.id, perPly: 1 }], rolls: [{ packageId: w1.id, plies: 5, endBit: 17.5 }] },
        ]))
        check('a roll of the other colour’s cloth is refused, naming the colour’s fabric', mixed.problems.some((m) => m.includes(b1.code) && m.includes(colours[0])), mixed.problems)
        const badSave = await refused(() => saveLayGroup(tx, mo.id, body({ clientKey: `ZZG-${stamp}-bad` }, [
          { issueId: white.id, sizes: [{ sizeId: SA.id, perPly: 2 }], rolls: [{ packageId: b1.id, plies: 4, endBit: 20 }] },
          { issueId: blue.id, sizes: [{ sizeId: SA.id, perPly: 1 }], rolls: [{ packageId: w1.id, plies: 5, endBit: 17.5 }] },
        ]), user.id))
        check('… and saving it is refused, writing nothing', badSave.code === 'LAY_REFUSED' && (await tx.cuttingOrder.count({ where: { id: { in: [white.id, blue.id] }, status: 'COMPLETED' } })) === 0, badSave)

        // ── The save ──
        const saved = await saveLayGroup(tx, mo.id, body(), user.id, { mayApprove: true })
        const cuts = await tx.cuttingOrder.findMany({ where: { id: { in: [white.id, blue.id] } }, orderBy: { cutOrderNumber: 'asc' } })
        check('saved: both colours’ cuts received, under the lay’s number (White’s)', !saved.repeat && saved.code === white.cutOrderNumber && cuts.every((c) => c.status === 'COMPLETED' && c.layGroup === white.cutOrderNumber && c.rollsRecorded), cuts.map((c) => [c.cutOrderNumber, c.status, c.layGroup]))
        check('each colour keeps its own cut number and pieces: White 15, Blue 12', cuts.find((c) => c.id === white.id)?.actualPieces === 15 && cuts.find((c) => c.id === blue.id)?.actualPieces === 12)
        const bundles = await tx.productionBundle.findMany({ where: { cuttingOrderId: { in: [white.id, blue.id] } }, select: { moLineId: true, cuttingOrderId: true, qty: true, sizeId: true } })
        check('bundles tied colour by colour, each on its own job card’s line, never mixed', bundles.length > 0 && bundles.every((b) => b.moLineId === (b.cuttingOrderId === white.id ? lineOf(colours[0]).id : lineOf(colours[1]).id)), bundles.length)
        check('… White 15 pieces and Blue 12 in bundles', bundles.filter((b) => b.cuttingOrderId === white.id).reduce((s, b) => s + b.qty, 0) === 15 && bundles.filter((b) => b.cuttingOrderId === blue.id).reduce((s, b) => s + b.qty, 0) === 12)
        const [w1now, b1now] = await Promise.all([tx.stockPackage.findUniqueOrThrow({ where: { id: w1.id } }), tx.stockPackage.findUniqueOrThrow({ where: { id: b1.id } })])
        check('each roll left holding its end-bit: White’s 17.50, Blue’s 18.00', close(w1now.qty, 17.5) && close(b1now.qty, 18), [w1now.qty, b1now.qty])
        const links = await tx.traceLink.findMany({ where: { eventType: 'LAY', parentCode: { in: [w1.code, b1.code] }, reversedAt: null } })
        check('each roll is linked to its own colour’s cut', links.length === 2 && links.some((l) => l.parentCode === w1.code && l.childCode === white.cutOrderNumber) && links.some((l) => l.parentCode === b1.code && l.childCode === blue.cutOrderNumber), links.map((l) => [l.parentCode, l.childCode]))
        const again = await saveLayGroup(tx, mo.id, body(), user.id, { mayApprove: true })
        check('the same lay sent twice is saved once', again.repeat && again.parts.length === 2 && (await tx.cuttingOrder.count({ where: { moId: mo.id, status: 'COMPLETED' } })) === 2, again)
        check('the colours left to lay: none', (await openIssues(tx, mo.id)).length === 0)

        // ── Undo ──
        const alone = await refused(() => undoLay(tx, blue.id, 'Only Blue', user.id))
        check('one colour of the lay is not undone alone: the whole lay, every colour together', alone.code === 'IN_LAY_GROUP' && alone.message.includes(white.cutOrderNumber), alone)
        const undone = await undoLayGroup(tx, white.cutOrderNumber, 'Laid on the wrong table', user.id)
        const [w1back, b1back] = await Promise.all([tx.stockPackage.findUniqueOrThrow({ where: { id: w1.id } }), tx.stockPackage.findUniqueOrThrow({ where: { id: b1.id } })])
        check('the whole lay undone: both colours cancelled, every roll back to what it held', undone.every((p) => p.status === 'CANCELLED') && close(w1back.qty, 30) && close(b1back.qty, 30), { undone, w1: w1back.qty, b1: b1back.qty })
        check('… and its links marked undone', (await tx.traceLink.count({ where: { eventType: 'LAY', parentCode: { in: [w1.code, b1.code] }, reversedAt: null } })) === 0)

        throw ROLLBACK
      },
      { timeout: 600_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) {
      console.log(e)
      fail++
    }
  }
  console.log(`\n${pass} passed, ${fail} failed`)
  await prisma.$disconnect()
  process.exit(fail ? 1 : 0)
}

main()
