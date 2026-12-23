/**
 * Finished pieces' readable codes (23 Dec 2026): LDCM-<style>-<colour>-<size>-<YYMM>-<nnnn>.
 *
 *   - a direct order is released, finished goods are received against it and tagged: every piece gets its code,
 *     with a serial from the one counter for every piece of every style, colour and size (23 Dec 2026);
 *   - pieces received and tagged later, or in another month, carry on from the last serial: no two pieces share one;
 *   - a code scans (in capitals or small letters, or off its QR link) and finds its piece;
 *   - the database refuses a second piece with the same code.
 *
 * Inside one transaction that always throws: nothing is kept. Test copies only (lderp_restore_thread_test or
 * lderp_demo), needing a production style with a size run, an approved BOM and two colour items. From apps/api:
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
  if (!['lderp_restore_thread_test', 'lderp_demo'].includes(db)) {
    console.error(`Refusing to run: ${db} is not a test copy.`)
    process.exitCode = 2
    return
  }
  const style = await prisma.style.findUnique({ where: { code: STYLE }, include: { sizeGroup: { include: { sizes: true } } } })
  const items = await prisma.item.findMany({
    where: { styleId: style?.id ?? '', type: 'FINISHED_GOOD', isActive: true, variants: { none: {} }, color: { not: null } },
    select: { id: true, code: true, color: true },
    orderBy: { code: 'asc' },
    take: 2,
  })
  const brand = await prisma.brand.findFirst({ where: { isActive: true, isDefault: true }, select: { id: true } })
  const user = await prisma.user.findFirst({ where: { role: { name: { in: ['Super Admin', 'Admin'] } } }, select: { id: true } })
  const company = await prisma.warehouse.findFirst({ select: { companyId: true } })
  if (!style?.sizeGroup || items.length < 2 || !brand || !user || !company) throw new Error(`test data missing for ${STYLE}`)
  const [S1, S2] = [...style.sizeGroup.sizes].sort((a, b) => a.sequence - b.sequence)
  const [A, B] = items
  console.log(`${STYLE}: ${A.code} (${A.color}) and ${B.code} (${B.color}), sizes ${S1.code} and ${S2.code}`)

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
        check('1a. Every piece received is tagged (10)', first.created === 10, first)
        check('1b. Every code reads LDCM-…-2611-nnnn (November 2026)', [...a1, ...a2, ...b1].every((c) => READABLE_GARMENT.test(c) && c.includes('-2611-')), [...a1, ...a2, ...b1])
        const stem = (c: string) => c.replace(/-\d{4}-\d+$/, '')
        const serial = (c: string) => Number(c.split('-').pop())
        check(`1c. It starts with the style (${STYLE}, LDCM in front where its code lacks it)`, a1.every((c) => c.startsWith(STYLE.startsWith('LDCM') ? `${STYLE}-` : `LDCM-${STYLE}-`)), a1)
        check('1d. The serial is six digits', [...a1, ...a2, ...b1].every((c) => /-\d{6,}$/.test(c)), [...a1, ...a2, ...b1])
        // One counter for every piece: the ten serials are ten numbers in a row, whatever the colour or size.
        const all1 = [...a1, ...a2, ...b1].map(serial).sort((x, y) => x - y)
        check('1e. One serial a piece, running on across colours and sizes (ten in a row, none twice)', new Set(all1).size === 10 && all1[9] - all1[0] === 9, all1)
        check(`1f. ${A.color} ${S2.code} and ${B.color} ${S1.code} keep their own colour and size in the code`, stem(a2[0]) !== stem(a1[0]) && stem(b1[0]) !== stem(a1[0]), [a1[0], a2[0], b1[0]])

        // 2. More of the same product, received and tagged later in the month: on from 0005.
        await receive('2026-11-28', [{ itemId: A.id, sizeId: S1.id, qty: 2 }])
        const second = await generateGarments(tx, mo.id, {}, user.id)
        const a1b = await codesOf(A.id, S1.id)
        check('2a. Only the new pieces are tagged (2)', second.created === 2, second)
        const next2 = a1b.filter((c) => !a1.includes(c)).map(serial).sort((x, y) => x - y)
        check('2b. They carry on after every serial given so far', a1b.length === 7 && next2.length === 2 && next2[0] === all1[9] + 1 && next2[1] === all1[9] + 2, { before: all1[9], next2 })

        // 3. Received the next month (December): the month changes in the code, the serial carries on.
        await receive('2026-12-02', [{ itemId: A.id, sizeId: S1.id, qty: 1 }])
        await generateGarments(tx, mo.id, {}, user.id)
        const dec = (await codesOf(A.id, S1.id)).filter((c) => c.includes('-2612-'))
        check('3. A piece received in December 2026: …-2612-, with the next serial', dec.length === 1 && serial(dec[0]) === next2[1] + 1, { dec, after: next2[1] })

        // 4. Scanned: in capitals, small letters, or off its QR link, it finds its piece.
        const code = a1[0]
        const found = await findSticker(tx, code)
        const small = await findSticker(tx, code.toLowerCase())
        const link = await findSticker(tx, `https://erp.example.test/s/${encodeURIComponent(code)}`)
        check('4a. Scanned, the code finds its piece', found?.kind === 'GARMENT' && found.code === code, found)
        check('4b. Typed in small letters too', small?.kind === 'GARMENT' && small.code === code, small)
        check('4c. Read off its QR link too', link?.kind === 'GARMENT' && link.code === code, link)
        check('4d. The piece is shown with its colour and size', JSON.stringify(found?.details ?? []).includes(String(A.color)) && JSON.stringify(found?.details ?? []).includes(S1.code), found?.details)
        check('4e. Every code counts as a piece code', [...a1b, ...a2, ...b1].every((c) => isGarmentCode(c)))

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
  const left = await prisma.garment.count({ where: { code: { startsWith: 'LDCM-' } } })
  check('Nothing kept: no readable-code pieces left on the copy', left === 0, left)
  console.log(`\n${pass} passed, ${fail} failed`)
  await prisma.$disconnect()
  if (fail) process.exitCode = 1
}

void main()
