/**
 * Finished pieces' readable codes (23 Dec 2026): LDCM-<style>-<colour>-<size>-<YYMM>-<nnnn>.
 *
 *   - a direct order is released, finished goods are received against it and tagged: every piece gets its code,
 *     numbered 0001 on for each product (style, colour, size) and month;
 *   - pieces received and tagged later carry on from the last number; a receipt the next month starts it at 0001;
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
        check(`1c. It starts with the style (${STYLE}, LDCM in front where its code lacks it)`, a1.every((c) => c.startsWith(STYLE.startsWith('LDCM') ? `${STYLE}-` : `LDCM-${STYLE}-`)), a1)
        check(`1d. ${A.color} ${S1.code}: 0001 to 0005`, a1.map((c) => c.slice(-4)).join(',') === '0001,0002,0003,0004,0005', a1)
        check(`1e. ${A.color} ${S2.code} numbers on its own: 0001 to 0003`, a2.map((c) => c.slice(-4)).join(',') === '0001,0002,0003' && stem(a2[0]) !== stem(a1[0]), a2)
        check(`1f. ${B.color} ${S1.code} has its own colour code and numbers: 0001, 0002`, b1.map((c) => c.slice(-4)).join(',') === '0001,0002' && stem(b1[0]) !== stem(a1[0]), b1)

        // 2. More of the same product, received and tagged later in the month: on from 0005.
        await receive('2026-11-28', [{ itemId: A.id, sizeId: S1.id, qty: 2 }])
        const second = await generateGarments(tx, mo.id, {}, user.id)
        const a1b = await codesOf(A.id, S1.id)
        check('2a. Only the new pieces are tagged (2)', second.created === 2, second)
        check('2b. They carry on: 0006, 0007', a1b.slice(-2).map((c) => c.slice(-4)).join(',') === '0006,0007' && a1b.length === 7, a1b)

        // 3. Received the next month (December): that month starts at 0001.
        await receive('2026-12-02', [{ itemId: A.id, sizeId: S1.id, qty: 1 }])
        await generateGarments(tx, mo.id, {}, user.id)
        const dec = (await codesOf(A.id, S1.id)).filter((c) => c.includes('-2612-'))
        check('3. A piece received in December 2026: …-2612-0001', dec.length === 1 && dec[0].endsWith('-2612-0001'), dec)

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
