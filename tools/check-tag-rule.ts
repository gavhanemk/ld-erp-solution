/**
 * Our tags only on own-brand orders (23 Dec 2026, the owner; docs/superpowers/specs/2026-12-23-barcode-labelling-
 * packing-design.md §7.2): an order with no outside brand and not job work gets our piece tags, switched on as it is
 * made; a customer-brand or job-work order carries the customer's stickers, never our tags; an order that stops being
 * own-brand switches its tags off, unless pieces already carry them.
 *
 * Inside one transaction that always throws: nothing is kept. Test copies only (lderp_restore_thread_test or
 * lderp_demo), after the migration 20261223130000, needing a production style with a size run and an approved BOM, a
 * colour item, a customer and an outside brand. From apps/api:
 *
 *   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_restore_thread_test?schema=ld_erp" \
 *   DIRECT_URL="$DATABASE_URL" npx tsx ../../tools/check-tag-rule.ts [style code, default TE-TS-2601]
 */
import { prisma } from '../packages/database/src/index'
import * as production from '../apps/api/src/routes/production.routes'
import { createMo, createMoSchema } from '../apps/api/src/routes/production.routes'
import { createSalesOrderSchema, prepareOrder } from '../apps/api/src/routes/sales.routes'
import { createFgReceipt, createSchema as fgSchema } from '../apps/api/src/routes/finishedGoods.routes'
import * as garments from '../apps/api/src/services/garment.service'

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 500)}` : ''}`)
}
const ROLLBACK = new Error('ROLLBACK')
const STYLE = process.argv[2] ?? 'TE-TS-2601'

/** The refusal's code and message, or 'not refused'. */
async function refusal(run: () => Promise<unknown>): Promise<{ code?: string; message: string }> {
  try {
    await run()
    return { message: 'not refused' }
  } catch (e) {
    return { code: (e as { code?: string }).code, message: (e as Error).message }
  }
}

async function main() {
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (!['lderp_restore_thread_test', 'lderp_restore_picker_test', 'lderp_demo'].includes(db)) {
    console.error(`Refusing to run: ${db} is not a test copy.`)
    process.exitCode = 2
    return
  }
  const style = await prisma.style.findUnique({ where: { code: STYLE }, include: { sizeGroup: { include: { sizes: true } } } })
  const item = await prisma.item.findFirst({
    where: { styleId: style?.id ?? '', type: 'FINISHED_GOOD', isActive: true, variants: { none: {} }, color: { not: null } },
    select: { id: true, color: true },
    orderBy: { code: 'asc' },
  })
  const brand = await prisma.brand.findFirst({ where: { isActive: true, isDefault: true }, select: { id: true } })
  const outside = await prisma.brand.findFirst({ where: { isActive: true, type: 'CUSTOM' }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true } })
  const customer = await prisma.customer.findFirst({ where: { isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true } })
  const user = await prisma.user.findFirst({ where: { role: { name: { in: ['Super Admin', 'Admin'] } } }, select: { id: true } })
  const company = await prisma.warehouse.findFirst({ select: { companyId: true } })
  if (!style?.sizeGroup || !item || !brand || !outside || !customer || !user || !company) throw new Error(`test data missing for ${STYLE}`)
  const S1 = [...style.sizeGroup.sizes].sort((a, b) => a.sequence - b.sequence)[0]
  const mosBefore = await prisma.manufacturingOrder.count()
  const { setTagGarments, applyTagRule, generateGarments } = garments as typeof garments & {
    setTagGarments?: (tx: unknown, moId: string, on: boolean) => Promise<unknown>
    applyTagRule?: (tx: unknown, moId: string, wasOwn: boolean) => Promise<'ON' | 'OFF' | null | void>
  }
  const missing = async () => {
    throw Object.assign(new Error('not written yet'), { code: 'MISSING' })
  }

  try {
    await prisma.$transaction(
      async (tx) => {
        const store = await tx.warehouse.create({
          data: { name: 'ZZTEST tag rule store', code: `ZZTR-${Date.now().toString(36).slice(-5).toUpperCase()}`, kind: 'FINISHED_GOODS', companyId: company.companyId },
          select: { id: true },
        })
        const line = { styleId: style.id, color: item.color, sizes: [{ sizeId: S1.id, qty: 5 }] }
        const order = (extra: Record<string, unknown>) =>
          createMo(tx, createMoSchema.parse({ brandId: brand.id, purpose: 'STOCK', release: true, lines: [line], ...extra }), user.id)
        const tagsOn = async (id: string) => (await tx.manufacturingOrder.findUniqueOrThrow({ where: { id }, select: { tagGarments: true } })).tagGarments

        // Made: own brand on, the customer's off.
        const own = await order({})
        check(`An own-brand order for stock (${own.moNumber}): our tags on as it is made`, await tagsOn(own.id))
        const jw = await order({ purpose: 'CUSTOMER', customerId: customer.id, isJobWork: true, release: false })
        check(`A job-work order for ${customer.name} (${jw.moNumber}): our tags off`, !(await tagsOn(jw.id)))
        const on = await refusal(() => (setTagGarments ?? missing)(tx, jw.id, true))
        check(`  Switching our tags on for it: refused NOT_OWN_BRAND`, on.code === 'NOT_OWN_BRAND' && on.message.includes(jw.moNumber), on)
        const gen = await refusal(() => generateGarments(tx, jw.id, {}, user.id))
        check(`  Making our tags for it: refused NOT_OWN_BRAND, before any receipt is read`, gen.code === 'NOT_OWN_BRAND', gen)
        const theirs = await order({ outsideBrandId: outside.id })
        check(`An order under ${outside.name}, a customer's brand (${theirs.moNumber}): our tags off`, !(await tagsOn(theirs.id)))

        // Changing an order's brand.
        const plain = await order({})
        await tx.manufacturingOrder.update({ where: { id: plain.id }, data: { tagGarments: true, outsideBrandId: outside.id } })
        const offSaid = await (applyTagRule ?? missing)(tx, plain.id, true).catch((e: Error) => console.log(`  (${e.message})`))
        check(`Changing an order's brand: ${plain.moNumber}, no tags yet, given ${outside.name} → our tags switched off`, !(await tagsOn(plain.id)))
        // Phase 1 review: the switch is said, so the edit's reply and the order's history can say it.
        check('Changing an order\'s brand: the rule says it switched the tags OFF', offSaid === 'OFF', offSaid)
        const { moChanges } = await import('../apps/api/src/services/moHistory.service')
        const said = moChanges({ tagGarments: true } as never, { tagGarments: false } as never)
        check('An order edit that switched the tags off says so in its changes (reply and History)', said.some((c) => /Garment tags switched off/.test(c)), said)

        const tagged = await order({})
        await tx.manufacturingOrder.update({ where: { id: tagged.id }, data: { tagGarments: true } })
        await createFgReceipt(tx, fgSchema.parse({ receiptDate: '2026-12-10', warehouseId: store.id, moId: tagged.id, lines: [{ itemId: item.id, sizeId: S1.id, qty: 1 }] }), user.id)
        const made = await generateGarments(tx, tagged.id, {}, user.id)
        await tx.manufacturingOrder.update({ where: { id: tagged.id }, data: { outsideBrandId: outside.id } })
        const kept = await refusal(() => (applyTagRule ?? missing)(tx, tagged.id, true))
        check(
          `Changing an order's brand: ${tagged.moNumber} with ${made.created} tagged piece, given ${outside.name} → refused ALREADY_TAGGED, naming 1 piece`,
          made.created === 1 && kept.code === 'ALREADY_TAGGED' && /\b1 piece\b/.test(kept.message) && kept.message.includes(tagged.moNumber),
          { made, kept },
        )

        await tx.manufacturingOrder.update({ where: { id: theirs.id }, data: { outsideBrandId: null } })
        const onSaid = await (applyTagRule ?? missing)(tx, theirs.id, false).catch((e: Error) => console.log(`  (${e.message})`))
        check(`Changing an order's brand: ${theirs.moNumber}, ${outside.name} taken off → our tags switched on`, await tagsOn(theirs.id))
        check('Changing an order\'s brand: the rule says it switched the tags ON', onSaid === 'ON', onSaid)

        // Linking a direct order to a sales order: a customer's brand on the sales order comes with it, as it does on an
        // order made from that sales order, and our tags follow.
        const link = (production as typeof production & { linkMoToOrder?: (tx: unknown, moId: string, soId: string) => Promise<unknown> }).linkMoToOrder
        let n = 0
        const salesOrder = async (outsideBrandId: string | null) => {
          const { header, lines } = await prepareOrder(
            tx,
            createSalesOrderSchema.parse({ customerId: customer.id, brandId: brand.id, customerPORef: `ZZTR-${Date.now()}-${++n}`, lines: [{ itemId: item.id, color: item.color, totalQty: 5, unitPrice: 400, sizes: [{ sizeId: S1.id, qty: 5 }] }] }),
          )
          return tx.salesOrder.create({ data: { ...header, outsideBrandId, soNumber: `ZZ-TRSO-${Date.now()}-${n}`, status: 'CONFIRMED', createdById: user.id, lines: { create: lines } }, select: { id: true, soNumber: true } })
        }
        const forOurs = await salesOrder(null)
        const plainDirect = await order({})
        const ok1 = await refusal(() => (link ?? missing)(tx, plainDirect.id, forOurs.id))
        const after1 = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: plainDirect.id }, select: { soId: true, outsideBrandId: true, tagGarments: true } })
        check(`Linking ${plainDirect.moNumber} to ${forOurs.soNumber} (our own brand): linked, our tags stay on`, ok1.message === 'not refused' && after1.soId === forOurs.id && !after1.outsideBrandId && after1.tagGarments, { ok1, after1 })

        const forTheirs = await salesOrder(outside.id)
        const direct = await order({})
        const ok2 = await refusal(() => (link ?? missing)(tx, direct.id, forTheirs.id))
        const after2 = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: direct.id }, select: { soId: true, outsideBrandId: true, tagGarments: true } })
        check(`Linking ${direct.moNumber} to ${forTheirs.soNumber} (under ${outside.name}): it takes ${outside.name}, our tags switched off`, ok2.message === 'not refused' && after2.soId === forTheirs.id && after2.outsideBrandId === outside.id && !after2.tagGarments, { ok2, after2 })

        const forTheirs2 = await salesOrder(outside.id)
        const taggedDirect = await order({})
        await createFgReceipt(tx, fgSchema.parse({ receiptDate: '2026-12-11', warehouseId: store.id, moId: taggedDirect.id, lines: [{ itemId: item.id, sizeId: S1.id, qty: 1 }] }), user.id)
        await generateGarments(tx, taggedDirect.id, {}, user.id)
        const no = await refusal(() => (link ?? missing)(tx, taggedDirect.id, forTheirs2.id))
        check(`Linking ${taggedDirect.moNumber}, with 1 piece carrying our tags, to ${forTheirs2.soNumber} (under ${outside.name}): refused ALREADY_TAGGED`, no.code === 'ALREADY_TAGGED' && /\b1 piece\b/.test(no.message), no)
        throw ROLLBACK
      },
      { timeout: 120_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  const mosAfter = await prisma.manufacturingOrder.count()
  check('Nothing kept: no order left on the copy', mosAfter === mosBefore, { mosBefore, mosAfter })
  console.log(`\n${pass} passed, ${fail} failed`)
  await prisma.$disconnect()
  if (fail) process.exitCode = 1
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
