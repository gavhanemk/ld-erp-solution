/**
 * Finished pieces' codes (23 Dec 2026): <In House Brand>-<product code>-<serial>, e.g. LDCM-TS-2601-BL-XS-000001.
 *
 *   - a direct order is released, finished goods are received against it and tagged: every piece gets its code,
 *     with a serial from the one counter for every piece of every style, colour and size (23 Dec 2026);
 *   - the code starts with the style's In House Brand's code and its product code; no month is in it;
 *   - pieces received and tagged later, or in another month, carry on from the last serial: no two pieces share one;
 *   - a style moved to another brand of ours: its new pieces start with that brand's code;
 *   - a code scans (in capitals or small letters, or off its QR link) and finds its piece;
 *   - a code shaped like a piece's that no piece has (a customer's barcode on a package) is still found;
 *   - the database refuses a second piece with the same code.
 *
 * Inside one transaction that always throws: nothing is kept. Test copies only (lderp_restore_thread_test or
 * lderp_demo), after the migration 20261223130000, needing a production style with a size run, an approved BOM and
 * two colour items. VHAGAR is never used (the owner, 17 Oct 2026): a throwaway brand of ours, made inside the
 * transaction, stands in for another brand. From apps/api:
 *
 *   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_restore_thread_test?schema=ld_erp" \
 *   npx tsx ../../tools/check-readable-garment-codes.ts [style code, default TE-TS-2601]
 */
import { prisma } from '../packages/database/src/index'
import { createMo, createMoSchema } from '../apps/api/src/routes/production.routes'
import { createFgReceipt, createSchema as fgSchema } from '../apps/api/src/routes/finishedGoods.routes'
import { generateGarments, isGarmentCode, READABLE_GARMENT } from '../apps/api/src/services/garment.service'
import { findSticker } from '../apps/api/src/services/sticker/lookup'

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 700)}` : ''}`)
}
const ROLLBACK = new Error('ROLLBACK')
const STYLE = process.argv[2] ?? 'TE-TS-2601'

async function main() {
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (!['lderp_restore_thread_test', 'lderp_restore_picker_test', 'lderp_demo'].includes(db)) {
    console.error(`Refusing to run: ${db} is not a test copy.`)
    process.exitCode = 2
    return
  }
  const style = await prisma.style.findUnique({ where: { code: STYLE }, include: { sizeGroup: { include: { sizes: true } }, inHouseBrand: { select: { code: true } } } })
  const items = await prisma.item.findMany({
    where: { styleId: style?.id ?? '', type: 'FINISHED_GOOD', isActive: true, variants: { none: {} }, color: { not: null } },
    select: { id: true, code: true, color: true },
    orderBy: { code: 'asc' },
    take: 2,
  })
  const brand = await prisma.brand.findFirst({ where: { isActive: true, isDefault: true }, select: { id: true, companyId: true } })
  const user = await prisma.user.findFirst({ where: { role: { name: { in: ['Super Admin', 'Admin'] } } }, select: { id: true } })
  const company = await prisma.warehouse.findFirst({ select: { companyId: true } })
  if (!style?.sizeGroup || !style.productCode || items.length < 2 || !brand || !user || !company) throw new Error(`test data missing for ${STYLE}`)
  // What every code starts with: the In House Brand's code and the product code (TE-TS-2601 is LD Cotton Mills', TS-2601).
  const HEAD = STYLE === 'TE-TS-2601' ? 'LDCM-TS-2601-' : `${style.inHouseBrand?.code}-${style.productCode}-`
  const [S1, S2] = [...style.sizeGroup.sizes].sort((a, b) => a.sequence - b.sequence)
  const [A, B] = items
  const garmentsBefore = await prisma.garment.count()
  console.log(`${STYLE} (codes start ${HEAD}): ${A.code} (${A.color}) and ${B.code} (${B.color}), sizes ${S1.code} and ${S2.code}`)

  try {
    await prisma.$transaction(
      async (tx) => {
        const store = await tx.warehouse.create({
          data: { name: 'ZZTEST readable codes store', code: `ZZRC-${Date.now().toString(36).slice(-5).toUpperCase()}`, kind: 'FINISHED_GOODS', companyId: company.companyId },
          select: { id: true },
        })
        // A direct order for stock, released (no route: its pieces come straight into finished goods).
        const mo = await createMo(
          tx,
          createMoSchema.parse({
            brandId: brand.id,
            purpose: 'STOCK',
            release: true,
            lines: [
              { styleId: style.id, color: A.color, sizes: [{ sizeId: S1.id, qty: 10 }, { sizeId: S2.id, qty: 5 }] },
              { styleId: style.id, color: B.color, sizes: [{ sizeId: S1.id, qty: 5 }] },
            ],
          }),
          user.id,
        )
        await tx.manufacturingOrder.update({ where: { id: mo.id }, data: { tagGarments: true } })
        const receive = (date: string, lines: Array<{ itemId: string; sizeId: string; qty: number }>) =>
          createFgReceipt(tx, fgSchema.parse({ receiptDate: date, warehouseId: store.id, moId: mo.id, lines }), user.id)
        const codesOf = async (itemId: string, sizeId: string) =>
          (await tx.garment.findMany({ where: { moId: mo.id, itemId, sizeId }, select: { code: true }, orderBy: { code: 'asc' } })).map((g) => g.code)

        // 1. Received on 20 Nov 2026 and tagged (receipts cannot be dated after today).
        await receive('2026-11-20', [
          { itemId: A.id, sizeId: S1.id, qty: 5 },
          { itemId: A.id, sizeId: S2.id, qty: 3 },
          { itemId: B.id, sizeId: S1.id, qty: 2 },
        ])
        const first = await generateGarments(tx, mo.id, {}, user.id)
        const a1 = await codesOf(A.id, S1.id)
        const a2 = await codesOf(A.id, S2.id)
        const b1 = await codesOf(B.id, S1.id)
        console.log('tagged:', { [`${A.color} ${S1.code}`]: a1, [`${A.color} ${S2.code}`]: a2, [`${B.color} ${S1.code}`]: b1 })
        const all = [...a1, ...a2, ...b1]
        check('1a. Every piece received is tagged (10)', first.created === 10, first)
        // After the head: the colour's code, the size's code and the serial — three parts, no month among them.
        check(
          `1b. Every code reads ${HEAD}<colour>-<size>-<serial>, with no month in it`,
          all.every((c) => READABLE_GARMENT.test(c) && c.startsWith(HEAD) && /^[A-Z0-9]+-[A-Z0-9]+-\d{6}$/.test(c.slice(HEAD.length))),
          all,
        )
        const stem = (c: string) => c.replace(/-\d{6,}$/, '')
        const serial = (c: string) => Number(c.split('-').pop())
        check(`1c. It starts with the In House Brand's code and the product code (${HEAD})`, all.every((c) => c.startsWith(HEAD)), a1)
        check('1d. The serial is six digits', all.every((c) => /-\d{6,}$/.test(c)), all)
        // One counter for every piece: the ten serials are ten numbers in a row, whatever the colour or size.
        const all1 = all.map(serial).sort((x, y) => x - y)
        check('1e. One serial a piece, running on across colours and sizes (ten in a row, none twice)', new Set(all1).size === 10 && all1[9] - all1[0] === 9, all1)
        check(`1f. ${A.color} ${S2.code} and ${B.color} ${S1.code} keep their own colour and size in the code`, stem(a2[0]) !== stem(a1[0]) && stem(b1[0]) !== stem(a1[0]), [a1[0], a2[0], b1[0]])

        // 2. More of the same product, received and tagged later in the month.
        await receive('2026-11-28', [{ itemId: A.id, sizeId: S1.id, qty: 2 }])
        const second = await generateGarments(tx, mo.id, {}, user.id)
        const a1b = await codesOf(A.id, S1.id)
        check('2a. Only the new pieces are tagged (2)', second.created === 2, second)
        const next2 = a1b.filter((c) => !a1.includes(c)).map(serial).sort((x, y) => x - y)
        check('2b. They carry on after every serial given so far', a1b.length === 7 && next2.length === 2 && next2[0] === all1[9] + 1 && next2[1] === all1[9] + 2, { before: all1[9], next2 })

        // 3. Received the next month (December): the same stem (no month in it), the serial carries on.
        await receive('2026-12-02', [{ itemId: A.id, sizeId: S1.id, qty: 1 }])
        await generateGarments(tx, mo.id, {}, user.id)
        const dec = (await codesOf(A.id, S1.id)).filter((c) => !a1b.includes(c))
        check('3. A piece received in December 2026: the same stem as November\'s, with the next serial', dec.length === 1 && stem(dec[0]) === stem(a1[0]) && serial(dec[0]) === next2[1] + 1, { dec, nov: a1[0], after: next2[1] })

        // 3b. The style moved to another brand of ours: its new pieces start with that brand's code.
        const ours = await tx.brand.create({ data: { companyId: brand.companyId, name: 'ZZTEST In House Brand', code: 'ZZT', type: 'LD_COTTON_MILLS' }, select: { id: true } })
        await tx.style.update({ where: { id: style.id }, data: { inHouseBrandId: ours.id } })
        await receive('2026-12-05', [{ itemId: A.id, sizeId: S1.id, qty: 1 }])
        await generateGarments(tx, mo.id, {}, user.id)
        const moved = (await codesOf(A.id, S1.id)).filter((c) => !a1b.includes(c) && !dec.includes(c))
        const ZZT_HEAD = `ZZT-${HEAD.split('-').slice(1).join('-')}`
        check(`3b. Moved to ZZTEST In House Brand: the new piece starts ${ZZT_HEAD}, the older ones keep theirs`, moved.length === 1 && moved[0].startsWith(ZZT_HEAD) && a1.every((c) => c.startsWith(HEAD)), { moved, kept: a1[0] })

        // 3c. A style saved without an In House Brand (made by older code, seed data), whose own Brand is ours: its
        // pieces carry that brand's code, never the default's, and the style keeps it from then on.
        await tx.style.update({ where: { id: style.id }, data: { brandId: ours.id, brandType: 'LD_COTTON_MILLS', inHouseBrandId: null } })
        await receive('2026-12-06', [{ itemId: A.id, sizeId: S1.id, qty: 1 }])
        await generateGarments(tx, mo.id, {}, user.id)
        const unset = (await codesOf(A.id, S1.id)).filter((c) => !a1b.includes(c) && !dec.includes(c) && !moved.includes(c))
        const kept = await tx.style.findUniqueOrThrow({ where: { id: style.id }, select: { inHouseBrandId: true } })
        check(`3c. No In House Brand saved, Brand ZZTEST In House Brand: the new piece starts ${ZZT_HEAD}, and the style keeps it`, unset.length === 1 && unset[0].startsWith(ZZT_HEAD) && kept.inHouseBrandId === ours.id, { unset, kept })

        // 4. Scanned: in capitals, small letters, or off its QR link, it finds its piece.
        const code = a1[0]
        const found = await findSticker(tx, code)
        const small = await findSticker(tx, code.toLowerCase())
        const link = await findSticker(tx, `https://erp.example.test/s/${encodeURIComponent(code)}`)
        check('4a. Scanned, the code finds its piece', found?.kind === 'GARMENT' && found.code === code, found)
        check('4b. Typed in small letters too', small?.kind === 'GARMENT' && small.code === code, small)
        check('4c. Read off its QR link too', link?.kind === 'GARMENT' && link.code === code, link)
        check('4d. The piece is shown with its colour and size', JSON.stringify(found?.details ?? []).includes(String(A.color)) && JSON.stringify(found?.details ?? []).includes(S1.code), found?.details)
        check('4e. Every code counts as a piece code', [...a1b, ...a2, ...b1, ...moved].every((c) => isGarmentCode(c)))
        // Phase 1 review: a tag printed before the month left the code still scans as a piece.
        check('4f. An old tag with the month (LDCM-SH-2701-BL-M-2612-000457) still counts as a piece code', isGarmentCode('LDCM-SH-2701-BL-M-2612-000457') && isGarmentCode('ldcm-sh-2701-bl-m-2612-000457'))
        // Phase 1 review: the stock count says "a garment tag" only for a code a piece really has.
        const { realPieces } = await import('../apps/api/src/services/stockCount.service')
        const real = a1b[0]
        const seen = await realPieces(tx, [{ code: real.toLowerCase(), result: 'UNKNOWN' }, { code: 'LDCM-ZZ-NOT-2612-123456', result: 'UNKNOWN' }])
        check(`4g. Stock count: ${real} is a garment tag; LDCM-ZZ-NOT-2612-123456 (shaped like one, no such piece) is not`, seen.has(real) && !seen.has('LDCM-ZZ-NOT-2612-123456'), [...seen])

        // 4f. Lookup falls back: shaped like a piece's code, but a customer's barcode on a package.
        const pkgs = await tx.stockPackage.findMany({ select: { id: true, code: true }, orderBy: { code: 'asc' }, take: 2 })
        if (pkgs.length === 2) {
          for (const [i, barcode] of ['AB-SUPPLIER-123456', 'LDCM-ZZ-NOT-2612-123456'].entries()) {
            await tx.stockPackage.update({ where: { id: pkgs[i].id }, data: { barcode } })
            const theirs = await findSticker(tx, barcode)
            check(`4f. Lookup falls back: ${barcode} finds the package it is on (${pkgs[i].code})`, theirs?.kind === 'PACKAGE' && theirs.code === pkgs[i].code, theirs)
          }
        } else console.log('SKIP  4f. fewer than two stock packages on this copy to carry a barcode')

        // 5. A second piece with the same code is refused by the database.
        const one = await tx.garment.findFirstOrThrow({ where: { code }, select: { moId: true, fgReceiptId: true, fgReceiptLineId: true, itemId: true, sizeId: true, warehouseId: true } })
        await tx.$executeRawUnsafe('SAVEPOINT dup')
        try {
          await tx.garment.create({ data: { ...one, code, grade: 'A', ownership: 'OWNED' } })
          await tx.$executeRawUnsafe('RELEASE SAVEPOINT dup')
          check('5. A duplicate code is refused', false, 'was allowed')
        } catch (e) {
          await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT dup')
          check('5. A duplicate code is refused', (e as { code?: string }).code === 'P2002', (e as Error).message)
        }
        throw ROLLBACK
      },
      { timeout: 120_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  const garmentsAfter = await prisma.garment.count()
  const brandLeft = await prisma.brand.count({ where: { code: 'ZZT' } })
  check('Nothing kept: no piece or brand left on the copy', garmentsAfter === garmentsBefore && brandLeft === 0, { garmentsBefore, garmentsAfter, brandLeft })
  console.log(`\n${pass} passed, ${fail} failed`)
  await prisma.$disconnect()
  if (fail) process.exitCode = 1
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
