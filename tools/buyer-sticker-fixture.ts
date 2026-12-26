/**
 * A customer's order to print buyer stickers for, on a TEST COPY ONLY (lderp_restore_thread_test or lderp_demo): the
 * browser check of customers' barcodes needs one, and the copy may have none (23 Dec 2026). From apps/api:
 *
 *   DATABASE_URL=… npx tsx ../../tools/buyer-sticker-fixture.ts make <file.json>     a confirmed sales order (one colour
 *                                                                                    of the style, two sizes) and a draft
 *                                                                                    MO made from it; ids written to the file
 *   DATABASE_URL=… npx tsx ../../tools/buyer-sticker-fixture.ts remove <file.json>   exactly those rows, everything hung on
 *                                                                                    them (buyer barcodes, lines, sizes),
 *                                                                                    their audit rows, and the customer's
 *                                                                                    sticker details put back as they were
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { prisma } from '../packages/database/src/index'
import { createMo, createMoSchema } from '../apps/api/src/routes/production.routes'
import { createSalesOrderSchema, prepareOrder } from '../apps/api/src/routes/sales.routes'

const STYLE = 'TE-TS-2601'
type Fixture = { at: string; customerId: string; customer: string; labelProfile: unknown; soId: string; soNumber: string; soLineId: string; moId: string; moNumber: string }

async function guard() {
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (!['lderp_restore_thread_test', 'lderp_demo'].includes(db)) throw new Error(`Refusing: ${db} is not a test copy.`)
}

async function make(file: string) {
  const style = await prisma.style.findUnique({ where: { code: STYLE }, include: { sizeGroup: { include: { sizes: { orderBy: { sequence: 'asc' } } } } } })
  const item = await prisma.item.findFirst({ where: { styleId: style?.id ?? '', type: 'FINISHED_GOOD', isActive: true, variants: { none: {} }, color: { not: null } }, orderBy: { code: 'asc' }, select: { id: true, color: true } })
  const brand = await prisma.brand.findFirst({ where: { isActive: true, isDefault: true }, select: { id: true } })
  const customer = await prisma.customer.findFirst({ where: { isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true, labelProfile: true } })
  const user = await prisma.user.findFirst({ where: { role: { name: { in: ['Super Admin', 'Admin'] } } }, select: { id: true } })
  if (!style?.sizeGroup || style.sizeGroup.sizes.length < 2 || !item || !brand || !customer || !user) throw new Error('test data missing')
  const [S1, S2] = style.sizeGroup.sizes
  const stamp = Date.now()
  const out = await prisma.$transaction(
    async (tx) => {
      const { header, lines } = await prepareOrder(
        tx,
        createSalesOrderSchema.parse({ customerId: customer.id, brandId: brand.id, customerPORef: `ZZBF-${stamp}`, lines: [{ itemId: item.id, color: item.color, totalQty: 10, unitPrice: 400, sizes: [{ sizeId: S1.id, qty: 5 }, { sizeId: S2.id, qty: 5 }] }] }),
      )
      const so = await tx.salesOrder.create({ data: { ...header, soNumber: `ZZ-BFSO-${stamp}`, status: 'CONFIRMED', createdById: user.id, lines: { create: lines } }, include: { lines: true } })
      const mo = await createMo(tx, createMoSchema.parse({ soId: so.id, lines: [{ soLineId: so.lines[0].id, sizes: [{ sizeId: S1.id, qty: 5 }, { sizeId: S2.id, qty: 5 }] }] }), user.id)
      return { so, mo }
    },
    { timeout: 120_000, maxWait: 20_000 },
  )
  const fx: Fixture = {
    at: new Date().toISOString(),
    customerId: customer.id,
    customer: customer.name,
    labelProfile: customer.labelProfile,
    soId: out.so.id,
    soNumber: out.so.soNumber,
    soLineId: out.so.lines[0].id,
    moId: out.mo.id,
    moNumber: out.mo.moNumber,
  }
  writeFileSync(file, JSON.stringify(fx, null, 2))
  console.log(`made ${fx.soNumber} and ${fx.moNumber} for ${fx.customer} → ${file}`)
}

/** Deletes the rows with these ids and, first, every row that points at them (any depth), inside one transaction. */
async function deleteTree(tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], table: string, ids: string[], depth = 0): Promise<number> {
  if (!ids.length) return 0
  if (depth > 6) throw new Error(`too deep under ${table}`)
  const fks = await tx.$queryRawUnsafe<Array<{ child: string; col: string }>>(
    `SELECT c.relname AS child, a.attname AS col FROM pg_constraint k
       JOIN pg_class c ON c.oid = k.conrelid JOIN pg_class p ON p.oid = k.confrelid JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
     WHERE k.contype = 'f' AND n.nspname = 'ld_erp' AND p.relname = $1 AND array_length(k.conkey, 1) = 1`,
    table,
  )
  let n = 0
  for (const fk of fks) {
    const [{ has }] = await tx.$queryRawUnsafe<Array<{ has: boolean }>>(
      `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'ld_erp' AND table_name = $1 AND column_name = 'id') AS has`,
      fk.child,
    )
    if (!has) {
      n += await tx.$executeRawUnsafe(`DELETE FROM ld_erp."${fk.child}" WHERE "${fk.col}" = ANY($1::text[])`, ids)
      continue
    }
    const rows = await tx.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM ld_erp."${fk.child}" WHERE "${fk.col}" = ANY($1::text[])`, ids)
    n += await deleteTree(tx, fk.child, rows.map((r) => r.id), depth + 1)
  }
  return n + (await tx.$executeRawUnsafe(`DELETE FROM ld_erp."${table}" WHERE id = ANY($1::text[])`, ids))
}

async function remove(file: string) {
  const fx = JSON.parse(readFileSync(file, 'utf8')) as Fixture
  const n = await prisma.$transaction(
    async (tx) => {
      const audits = await tx.$executeRawUnsafe(`DELETE FROM ld_erp.audit_logs WHERE "entityId" = ANY($1::text[]) AND "createdAt" >= $2::timestamp`, [fx.moId, fx.soId], fx.at)
      const rows = await deleteTree(tx, 'sales_orders', [fx.soId])
      await tx.customer.update({ where: { id: fx.customerId }, data: { labelProfile: (fx.labelProfile ?? undefined) as never } })
      if (fx.labelProfile === null) await tx.$executeRawUnsafe(`UPDATE ld_erp.customers SET "labelProfile" = NULL WHERE id = $1`, fx.customerId)
      return { rows, audits }
    },
    { timeout: 120_000, maxWait: 20_000 },
  )
  const left = (await prisma.salesOrder.count({ where: { id: fx.soId } })) + (await prisma.manufacturingOrder.count({ where: { id: fx.moId } })) + (await prisma.buyerBarcode.count({ where: { soLineId: fx.soLineId } }))
  console.log(`removed ${fx.soNumber} and ${fx.moNumber}: ${n.rows} rows and ${n.audits} audit rows; ${fx.customer}'s sticker details put back; left ${left}`)
  if (left) process.exitCode = 1
}

async function main() {
  const [mode, file] = process.argv.slice(2)
  if (!file || !['make', 'remove'].includes(mode)) throw new Error('Usage: buyer-sticker-fixture.ts make|remove <file.json>')
  await guard()
  if (mode === 'make') await make(file)
  else await remove(file)
}
main()
  .catch((e) => {
    console.error(e.message ?? e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
