/**
 * Customers' own barcodes (23 Dec 2026, docs/superpowers/specs/2026-12-23-barcode-labelling-packing-design.md §7.5):
 * built the same way on the server and on the sticker sheet, saved against our product, refused when one barcode would
 * stand for two products, and found by the scanner in any shape.
 *
 *   npx tsx tools/check-buyer-barcodes.ts --pure      the builder alone, no database
 *
 * Without --pure, on a test copy only (lderp_restore_thread_test or lderp_demo), after the migration 20261223160000,
 * inside one transaction that always throws, so nothing is kept. From apps/api:
 *
 *   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_restore_thread_test?schema=ld_erp" \
 *   DIRECT_URL="$DATABASE_URL" npx tsx ../../tools/check-buyer-barcodes.ts [style code, default TE-TS-2601]
 */
import * as shared from '../packages/shared/src/buyerBarcode'

const { buyerBarcode, normaliseBuyerBarcode } = shared

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 700)}` : ''}`)
}
const is = (label: string, got: string, want: string) => check(`${label}: ${want}`, got === want, got)

async function pure() {
  const pattern = 'X{size}{article}-{colour}{yy}100'
  is('buyerBarcode: the default pattern', buyerBarcode(pattern, { position: 2, code: 'M', article: 'SH01', colour: 'BL', mfd: new Date('2026-12-10T06:00:00Z') }), 'X02SH01-BL26100')
  is('buyerBarcode: 31 Dec 20:00 UTC is 1 Jan in India', buyerBarcode(pattern, { position: 2, code: 'M', article: 'SH01', colour: 'BL', mfd: new Date('2026-12-31T20:00:00Z') }), 'X02SH01-BL27100')
  is('buyerBarcode: size code, month, full year, an unknown part left as typed', buyerBarcode('{sizecode}/{mm}/{yyyy}-{foo}', { position: 1, code: 'XL', article: '', colour: '', mfd: new Date('2026-12-10T06:00:00Z') }), 'XL/12/2026-{foo}')
  is('normaliseBuyerBarcode: small letters and spaces', normaliseBuyerBarcode(' x02sh01-bl 26100 '), 'X02SH01-BL26100')
  const mfdText = (shared as { buyerMfdText?: (d: Date) => string }).buyerMfdText
  is("buyerMfdText: the sticker's MFD month in India time, 31 Dec 20:00 UTC", mfdText?.(new Date('2026-12-31T20:00:00Z')) ?? 'missing', '01/2027')

  // Track & Trace: customer barcodes saved for an order, one step a save.
  const stepsMod = await import('../apps/api/src/services/buyerBarcodeSteps').catch(() => null)
  type Row = { barcode: string; source: 'PRINTED' | 'SENT'; createdAt: Date; by: string | null; item: string; size: string | null }
  const group = (stepsMod as { customerBarcodeSteps?: (rows: Row[]) => Array<{ at: Date; phase: string; title: string; detail?: string | null; by?: string | null }> } | null)?.customerBarcodeSteps
  const at = (t: string) => new Date(`2026-12-23T${t}Z`)
  const made =
    group?.([
      { barcode: 'X01SH01-A126100', source: 'PRINTED', createdAt: at('10:00:05'), by: 'Asha', item: 'SHI-002/BL', size: 'M' },
      { barcode: 'X02SH01-A126100', source: 'PRINTED', createdAt: at('10:00:05'), by: 'Asha', item: 'SHI-002/BL', size: 'L' },
      { barcode: 'X01SH01-B126100', source: 'PRINTED', createdAt: at('10:00:40'), by: 'Asha', item: 'SHI-002/RD', size: 'M' },
      { barcode: 'RAY-0001', source: 'SENT', createdAt: at('10:00:10'), by: 'Asha', item: 'SHI-002/BL', size: 'M' },
      { barcode: 'X01SH01-A127100', source: 'PRINTED', createdAt: at('11:30:00'), by: 'Asha', item: 'SHI-002/BL', size: 'M' },
    ]) ?? []
  check(
    'customerBarcodeSteps: one step a save (three printed together, one linked, one printed later), on the tag part of the journey',
    made.length === 3 &&
      made.every((s) => s.phase === 'tag' && s.by === 'Asha') &&
      made.some((s) => s.title === 'Customer barcodes printed' && /^3 barcodes: X01SH01-A126100 \(SHI-002\/BL size M\)/.test(s.detail ?? '')) &&
      made.some((s) => s.title === 'Customer stickers linked' && /^1 barcode: RAY-0001/.test(s.detail ?? '')),
    made,
  )
}

const ROLLBACK = new Error('ROLLBACK')
const STYLE = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'TE-TS-2601'
const IST_MS = 5.5 * 60 * 60 * 1000

/** The refusal's code and message, or 'not refused'. */
async function refusal(run: () => Promise<unknown>): Promise<{ code?: string; message: string }> {
  try {
    await run()
    return { message: 'not refused' }
  } catch (e) {
    return { code: (e as { code?: string }).code, message: (e as Error).message }
  }
}

async function database() {
  const { prisma } = await import('../packages/database/src/index')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (!['lderp_restore_thread_test', 'lderp_demo'].includes(db)) {
    console.error(`Refusing to run: ${db} is not a test copy.`)
    process.exitCode = 2
    return
  }
  const { createMo, createMoSchema } = await import('../apps/api/src/routes/production.routes')
  const { createSalesOrderSchema, prepareOrder } = await import('../apps/api/src/routes/sales.routes')
  const { buyerLabelsOf } = await import('../apps/api/src/services/buyerLabels.service')
  // Loaded here, so the checks that need it fail one by one while it is missing.
  const svc = await import('../apps/api/src/services/buyerBarcodes.service').catch((e: Error) => {
    console.log(`(buyerBarcodes.service not loaded: ${e.message.split('\n')[0]})`)
    return null
  })
  const missing = async (..._args: unknown[]): Promise<never> => {
    throw Object.assign(new Error('not written yet'), { code: 'MISSING' })
  }

  const style = await prisma.style.findUnique({ where: { code: STYLE }, include: { sizeGroup: { include: { sizes: { orderBy: { sequence: 'asc' } } } } } })
  const items = await prisma.item.findMany({
    where: { styleId: style?.id ?? '', type: 'FINISHED_GOOD', isActive: true, variants: { none: {} }, color: { not: null } },
    select: { id: true, code: true, color: true },
    orderBy: { code: 'asc' },
    take: 2,
  })
  const brand = await prisma.brand.findFirst({ where: { isActive: true, isDefault: true }, select: { id: true } })
  const customer = await prisma.customer.findFirst({ where: { isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true } })
  const user = await prisma.user.findFirst({ where: { role: { name: { in: ['Super Admin', 'Admin'] } } }, select: { id: true } })
  if (!style?.sizeGroup || style.sizeGroup.sizes.length < 2 || items.length < 2 || !brand || !customer || !user) throw new Error(`test data missing for ${STYLE}`)
  const [S1, S2] = style.sizeGroup.sizes
  const [A, B] = items
  const yy = String(new Date(Date.now() + IST_MS).getUTCFullYear()).slice(2)
  const before = await prisma.buyerBarcode.count()
  console.log(`${STYLE}: ${A.code} and ${B.code}, sizes ${S1.code} and ${S2.code}; customer ${customer.name}`)

  try {
    await prisma.$transaction(
      async (tx) => {
        // A customer's order: two colours, two sizes, each line's colour code set; the customer's pattern saved.
        await tx.customer.update({ where: { id: customer.id }, data: { labelProfile: { barcodePattern: 'X{size}{article}-{colour}{yy}100' } } })
        const line = (it: { id: string; color: string | null }) => ({ itemId: it.id, color: it.color, totalQty: 10, unitPrice: 400, sizes: [{ sizeId: S1.id, qty: 5 }, { sizeId: S2.id, qty: 5 }] })
        const { header, lines } = await prepareOrder(tx, createSalesOrderSchema.parse({ customerId: customer.id, brandId: brand.id, customerPORef: `ZZBB-${Date.now()}`, lines: [line(A), line(B)] }))
        const so = await tx.salesOrder.create({ data: { ...header, soNumber: `ZZ-BBSO-${Date.now()}`, status: 'CONFIRMED', createdById: user.id, lines: { create: lines } }, include: { lines: { orderBy: { id: 'asc' } } } })
        const lineA = so.lines.find((l) => l.itemId === A.id)!
        const lineB = so.lines.find((l) => l.itemId === B.id)!
        for (const [l, colour] of [[lineA, 'A1'], [lineB, 'B1']] as const) {
          await tx.salesOrderLine.update({ where: { id: l.id }, data: { labelInfo: { article: 'SH01', colour, product: 'Shirt', mrp: null, packQty: 1 } } })
        }
        const mo = await createMo(tx, createMoSchema.parse({ soId: so.id, lines: [lineA, lineB].map((l) => ({ soLineId: l.id, sizes: [{ sizeId: S1.id, qty: 5 }, { sizeId: S2.id, qty: 5 }] })) }), user.id)
        const counts = [
          { soLineId: lineA.id, sizeId: S1.id, n: 2 },
          { soLineId: lineA.id, sizeId: S2.id, n: 1 },
          { soLineId: lineB.id, sizeId: S1.id, n: 1 },
          { soLineId: lineB.id, sizeId: S2.id, n: 1 },
        ]
        const rows = () => tx.buyerBarcode.findMany({ where: { customerId: customer.id }, select: { barcode: true, itemId: true, sizeId: true, source: true, soLineId: true }, orderBy: { barcode: 'asc' } })
        const print = (svc?.printBuyerBarcodes ?? missing) as (...a: unknown[]) => Promise<{ made: number; kept: number }>
        const link = (svc?.linkBuyerBarcodes ?? missing) as (...a: unknown[]) => Promise<{ made: number; kept: number }>

        // print
        const printed = await print(tx, mo.id, counts, user.id).catch((e: Error) => ({ error: e.message }))
        const want = [`X01SH01-A1${yy}100`, `X01SH01-B1${yy}100`, `X02SH01-A1${yy}100`, `X02SH01-B1${yy}100`]
        const saved = await rows()
        check(
          'print: four sizes printed → four barcodes saved, as the pattern makes them by hand, PRINTED, each on its item and size',
          (printed as { made?: number }).made === 4 &&
            JSON.stringify(saved.map((r) => r.barcode)) === JSON.stringify(want) &&
            saved.every((r) => r.source === 'PRINTED') &&
            saved.find((r) => r.barcode === `X02SH01-B1${yy}100`)?.itemId === B.id &&
            saved.find((r) => r.barcode === `X02SH01-B1${yy}100`)?.sizeId === S2.id &&
            saved.find((r) => r.barcode === `X01SH01-A1${yy}100`)?.soLineId === lineA.id,
          { printed, saved },
        )

        // printing again
        const again = await print(tx, mo.id, counts, user.id).catch((e: Error) => ({ error: e.message }))
        check('printing again: the same stickers → nothing new, all four kept', (again as { made?: number }).made === 0 && (again as { kept?: number }).kept === 4 && (await rows()).length === 4, again)

        // clash on print
        await tx.customer.update({ where: { id: customer.id }, data: { labelProfile: { barcodePattern: 'X{size}{article}{yy}100' } } })
        const clash = await refusal(() => print(tx, mo.id, counts, user.id))
        check(
          `clash on print: a pattern without the colour gives ${A.code} and ${B.code} one barcode → refused BARCODE_CLASH, naming both, nothing saved`,
          clash.code === 'BARCODE_CLASH' && clash.message.includes(A.code) && clash.message.includes(B.code) && (await rows()).length === 4,
          clash,
        )
        await tx.customer.update({ where: { id: customer.id }, data: { labelProfile: { barcodePattern: 'X{article}-{colour}{yy}100' } } })
        const sizeClash = await refusal(() => print(tx, mo.id, counts, user.id))
        check(
          `clash on print: a pattern without the size gives ${A.code}'s two sizes one barcode → the message asks for {size}, not {colour}`,
          sizeClash.code === 'BARCODE_CLASH' && sizeClash.message.includes('{size}') && !sizeClash.message.includes('{colour}'),
          sizeClash,
        )
        // The size run changed since the first print: S2 now comes before S1, so S2 is size 01 — S1's saved barcode.
        await tx.customer.update({ where: { id: customer.id }, data: { labelProfile: { barcodePattern: 'X{size}{article}-{colour}{yy}100' } } })
        await tx.size.update({ where: { id: S1.id }, data: { sequence: S2.sequence + 1 } })
        const moved = await refusal(() => print(tx, mo.id, counts, user.id))
        await tx.size.update({ where: { id: S1.id }, data: { sequence: S1.sequence } })
        check(
          `clash on print: ${S2.code} moved before ${S1.code} in the size run since the first print → refused, saying the sizes have moved, nothing saved`,
          moved.code === 'BARCODE_CLASH' && /moved in the size run/.test(moved.message) && (await rows()).length === 4,
          moved,
        )
        await tx.customer.update({ where: { id: customer.id }, data: { labelProfile: { barcodePattern: '{colour}' } } })
        await tx.salesOrderLine.update({ where: { id: lineA.id }, data: { labelInfo: { article: 'SH01', colour: '', product: 'Shirt', mrp: null, packQty: 1 } } })
        const empty = await refusal(() => print(tx, mo.id, counts, user.id))
        await tx.salesOrderLine.update({ where: { id: lineA.id }, data: { labelInfo: { article: 'SH01', colour: 'A1', product: 'Shirt', mrp: null, packQty: 1 } } })
        await tx.customer.update({ where: { id: customer.id }, data: { labelProfile: { barcodePattern: 'X{size}{article}-{colour}{yy}100' } } })
        check(`print: a pattern that makes no barcode for ${A.code} (no colour code) → refused EMPTY_BARCODE, naming it`, empty.code === 'EMPTY_BARCODE' && empty.message.includes(A.code), empty)

        // link
        const linked = await link(tx, mo.id, [{ soLineId: lineA.id, sizeId: S1.id, barcode: 'RAY-889012345678' }], user.id).catch((e: Error) => ({ error: e.message }))
        const sent = (await rows()).find((r) => r.barcode === 'RAY-889012345678')
        check(`link: RAY-889012345678 linked to ${A.code} size ${S1.code} → saved as their own sticker (SENT)`, (linked as { made?: number }).made === 1 && sent?.source === 'SENT' && sent.itemId === A.id && sent.sizeId === S1.id, { linked, sent })
        check('link: a barcode none of our own codes has → nothing hidden', JSON.stringify((linked as { hidden?: string[] }).hidden) === '[]', linked)
        const wrong = await refusal(() => link(tx, mo.id, [{ soLineId: lineB.id, sizeId: S1.id, barcode: 'ray-889012345678' }], user.id))
        check(`link: the same sticker on ${B.code} → refused BARCODE_CLASH, naming ${A.code}`, wrong.code === 'BARCODE_CLASH' && wrong.message.includes(A.code), wrong)
        const same = await link(tx, mo.id, [{ soLineId: lineA.id, sizeId: S1.id, barcode: 'RAY-889012345678' }], user.id).catch((e: Error) => ({ error: e.message }))
        check('link: the same sticker on the same size again → nothing new', (same as { made?: number }).made === 0, same)

        // remove: a sticker linked to the wrong size is taken off, then linked to the right one.
        const remove = ((svc as { removeBuyerBarcode?: unknown } | null)?.removeBuyerBarcode ?? missing) as (...a: unknown[]) => Promise<{ barcode: string }>
        const wrongRow = await tx.buyerBarcode.findFirst({ where: { customerId: customer.id, barcode: 'RAY-889012345678' }, select: { id: true } })
        const removed = await remove(tx, mo.id, wrongRow?.id).catch((e: Error) => ({ error: e.message }))
        const relinked = await link(tx, mo.id, [{ soLineId: lineB.id, sizeId: S1.id, barcode: 'RAY-889012345678' }], user.id).catch((e: Error) => ({ error: e.message }))
        const now = await tx.buyerBarcode.findFirst({ where: { customerId: customer.id, barcode: 'RAY-889012345678' }, select: { itemId: true } })
        check(
          `remove: RAY-889012345678 taken off ${A.code}, then linked to ${B.code}`,
          (removed as { barcode?: string }).barcode === 'RAY-889012345678' && (relinked as { made?: number }).made === 1 && now?.itemId === B.id,
          { removed, relinked, now },
        )
        const other = await tx.customer.findFirst({ where: { isActive: true, id: { not: customer.id } }, select: { id: true } })
        if (other) {
          const theirs = await tx.buyerBarcode.create({ data: { customerId: other.id, barcode: 'ZZ-OTHER-0001', itemId: A.id, sizeId: S1.id, source: 'SENT' }, select: { id: true } })
          const refusedRemove = await refusal(() => remove(tx, mo.id, theirs.id))
          check("remove: another customer's barcode can't be removed through this order → refused NOT_FOUND", refusedRemove.code === 'NOT_FOUND' && (await tx.buyerBarcode.count({ where: { id: theirs.id } })) === 1, refusedRemove)
          await tx.buyerBarcode.delete({ where: { id: theirs.id } })
        }
        // Back as the later checks expect: RAY-889012345678 on line A, size S1.
        const back = await tx.buyerBarcode.findFirst({ where: { customerId: customer.id, barcode: 'RAY-889012345678' }, select: { id: true } })
        if (back) await tx.buyerBarcode.update({ where: { id: back.id }, data: { itemId: A.id, sizeId: S1.id, soLineId: lineA.id } })

        // The same barcode saved for another customer too: the scan card lists each customer's product.
        if (other) {
          const { findSticker } = await import('../apps/api/src/services/sticker/lookup')
          const otherName = (await tx.customer.findUniqueOrThrow({ where: { id: other.id }, select: { name: true } })).name
          const twin = await tx.buyerBarcode.create({ data: { customerId: other.id, barcode: 'RAY-889012345678', itemId: B.id, sizeId: S2.id, source: 'SENT' }, select: { id: true } })
          const card = await findSticker(tx, 'RAY-889012345678')
          const said = JSON.stringify([card?.title, ...(card?.details ?? [])])
          check(
            `two customers: RAY-889012345678 is ${customer.name}'s ${A.code} and ${otherName}'s ${B.code} → the scan card lists both`,
            card?.kind === 'BUYER' && said.includes(A.code) && said.includes(B.code) && said.includes(otherName) && said.includes(customer.name),
            card,
          )
          await tx.buyerBarcode.delete({ where: { id: twin.id } })
        }

        // labels show saved barcodes
        const labels = await (buyerLabelsOf as (moId: string, db?: unknown) => ReturnType<typeof buyerLabelsOf>)(mo.id, tx).catch((e: Error) => ({ error: e.message }))
        const lineOfA = (labels as { lines?: Array<{ soLineId: string; itemId?: string; sizes: Array<{ sizeId: string; barcodes?: string[] }> }> }).lines?.find((l) => l.soLineId === lineA.id)
        const sizeA1 = lineOfA?.sizes.find((z) => z.sizeId === S1.id)
        check(
          `labels show saved barcodes: ${A.code} size ${S1.code} lists RAY-889012345678 and X01SH01-A1${yy}100, and the line carries its item`,
          !!sizeA1?.barcodes?.includes('RAY-889012345678') && !!sizeA1.barcodes.includes(`X01SH01-A1${yy}100`) && lineOfA?.itemId === A.id,
          sizeA1 ?? labels,
        )
        await scans(tx, link, { lineId: lineA.id, sizeId: S1.id, moId: mo.id, itemCode: A.code })
        throw ROLLBACK
      },
      { timeout: 120_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  const [idx] = await prisma.$queryRaw<{ indexdef: string }[]>`SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'buyer_barcodes_barcode_idx'`
  check('index: the barcode index serves "starts with" searches whatever the database sorting (text_pattern_ops)', !!idx?.indexdef.includes('text_pattern_ops'), idx)
  const after = await prisma.buyerBarcode.count()
  check('Nothing kept: no buyer barcode left on the copy', after === before, { before, after })
  await prisma.$disconnect()
}

/** A customer's barcode found by the scanner in any shape; our own stickers still found first. */
async function scans(
  tx: import('@prisma/client').Prisma.TransactionClient,
  link: (...a: unknown[]) => Promise<{ made: number; kept: number }>,
  ctx: { lineId: string; sizeId: string; moId: string; itemCode: string },
) {
  const { findSticker } = await import('../apps/api/src/services/sticker/lookup')
  for (const barcode of ['8901234567890', '123456789', 'AB-RAY-123456', 'RAYMOND SH 01']) {
    await link(tx, ctx.moId, [{ soLineId: ctx.lineId, sizeId: ctx.sizeId, barcode }], null).catch((e: Error) => console.log(`  (link ${barcode}: ${e.message})`))
  }
  const shapes: Array<[string, string]> = [
    ['8901234567890', '13 digits (an EAN)'],
    ['123456789', '9 digits'],
    ['AB-RAY-123456', 'shaped like a piece code'],
    ['RAYMONDSH01', 'free text, as saved'],
    ['ab-ray-123456', 'in small letters'],
    ['raymond sh 01', 'with spaces'],
  ]
  for (const [code, what] of shapes) {
    const found = await findSticker(tx, code)
    check(`scans in every shape: ${code} (${what}) → the customer's barcode for ${ctx.itemCode}`, (found?.kind as string) === 'BUYER' && JSON.stringify(found?.details ?? []).includes(ctx.itemCode), found)
  }
  // Our own codes, saved as the customer's barcode too: ours are still found first.
  const pkg = await tx.stockPackage.findFirst({ select: { code: true }, orderBy: { code: 'asc' } })
  if (pkg) {
    const res = await link(tx, ctx.moId, [{ soLineId: ctx.lineId, sizeId: ctx.sizeId, barcode: pkg.code }], null).catch((e: Error) => ({ error: e.message }))
    check(`link: our own sticker ${pkg.code} saved as their barcode → the link says the scanner finds ours first`, ((res as { hidden?: string[] }).hidden ?? []).includes(normaliseBuyerBarcode(pkg.code)), res)
    const ours = await findSticker(tx, pkg.code)
    check(`scans in every shape: our own sticker ${pkg.code}, also saved as their barcode, is still our package`, ours?.kind === 'PACKAGE', ours?.kind)
  }
  const doc = await tx.salesOrder.findFirst({ where: { soNumber: { startsWith: 'ZZ-BBSO-' } }, select: { soNumber: true } })
  if (doc) {
    await link(tx, ctx.moId, [{ soLineId: ctx.lineId, sizeId: ctx.sizeId, barcode: doc.soNumber }], null).catch((e: Error) => console.log(`  (link ${doc.soNumber}: ${e.message})`))
    const ours = await findSticker(tx, doc.soNumber)
    check(`scans in every shape: our document ${doc.soNumber}, also saved as their barcode, is still our document`, ours?.kind === 'DOCUMENT', ours?.kind)
  }
  // Shaped like our carton code, but no carton has it: still the customer's barcode.
  const ct = 'CT987654'
  if (await findSticker(tx, ct)) console.log(`  (skipped: ${ct} is on file)`)
  else {
    await link(tx, ctx.moId, [{ soLineId: ctx.lineId, sizeId: ctx.sizeId, barcode: ct }], null).catch((e: Error) => console.log(`  (link ${ct}: ${e.message})`))
    const found = await findSticker(tx, ct)
    check(`scans in every shape: ${ct} (shaped like our carton code, no carton has it) → the customer's barcode`, (found?.kind as string) === 'BUYER', found?.kind)
  }
  const none = await findSticker(tx, '8909999999999')
  check('scans in every shape: a 13-digit code nobody has → nothing found', none === null, none?.kind)
}

async function main() {
  await pure()
  if (!process.argv.includes('--pure')) await database()
  console.log(`\n${pass} passed, ${fail} failed`)
  if (!process.exitCode) process.exitCode = fail ? 1 : 0
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
