/**
 * The product code a style's pieces carry, and the style's In House Brand (23 Dec 2026,
 * docs/superpowers/specs/2026-12-23-barcode-labelling-packing-design.md §7.1, §7.4): the style code without its
 * leading company or brand part, worked out once and kept on the style; the brand of ours its pieces are coded under.
 *
 *   npx tsx tools/check-product-code.ts --pure      the rules alone, no database
 *
 * Without --pure, on a test copy only (lderp_restore_thread_test or lderp_demo), after the migration
 * 20261223130000, inside one transaction that always throws, so nothing is kept. From apps/api:
 *
 *   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_restore_thread_test?schema=ld_erp" \
 *   DIRECT_URL="$DATABASE_URL" npx tsx ../../tools/check-product-code.ts
 *
 * VHAGAR is never used (the owner, 17 Oct 2026: "dont take vhagar for testing"): a throwaway brand of ours, made
 * inside the transaction, stands in for a second in-house brand.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import * as codes from '../packages/shared/src/pieceCode'
import { cleanCodePart, productCodeFor } from '../packages/shared/src/pieceCode'

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 700)}` : ''}`)
}
const is = (label: string, got: string, want: string) => check(`${label}: ${want}`, got === want, got)
const ROLLBACK = new Error('ROLLBACK')
const MIGRATION = join(__dirname, '../packages/database/prisma/migrations/20261223130000_style_in_house_brand_product_code/migration.sql')

/** Whether the call is refused with this code. */
async function refusedWith(run: () => Promise<unknown>, code: string): Promise<boolean> {
  try {
    await run()
    return false
  } catch (e) {
    return (e as { code?: string }).code === code
  }
}

function pure() {
  is('LDCM-SH-2701 loses the company part', productCodeFor('LDCM-SH-2701', ['LDCM'], new Set()), 'SH-2701')
  is('LDCM-SHT-2601, an older code', productCodeFor('LDCM-SHT-2601', ['LDCM'], new Set()), 'SHT-2601')
  is("TE-TS-2601 loses an outside brand's code", productCodeFor('TE-TS-2601', ['LDCM', 'TE'], new Set()), 'TS-2601')
  is('collision: the later style keeps its front part', productCodeFor('VH-SH-2601', ['LDCM', 'VH'], new Set(['SH-2601'])), 'VH-SH-2601')
  is('collision, both taken: a -2 is added', productCodeFor('VH-SH-2601', ['VH'], new Set(['SH-2601', 'VH-SH-2601'])), 'VH-SH-2601-2')
  is('cleans odd style codes: spaces and a slash', productCodeFor('sh 2701/a', [], new Set()), 'SH2701A')
  is('cleans odd style codes: no dash at all', productCodeFor('RTAA00140', ['LDCM'], new Set()), 'RTAA00140')
  is('cleans odd style codes: doubled and loose dashes', productCodeFor('--LDCM--SH--2701-', ['LDCM'], new Set()), 'SH-2701')
  // Phase 1 review: a code of only punctuation cleaned to nothing (LDCM--2-…); a fixed word instead.
  is('a style code of only punctuation takes a fixed word', productCodeFor('-- / --', [], new Set()), 'STYLE')
  is('a second such style: STYLE-2', productCodeFor('///', [], new Set(['STYLE'])), 'STYLE-2')
  is('cleanCodePart: a size typed loosely', cleanCodePart(' 2xl '), '2XL')
  is('cleanCodePart: nothing', cleanCodePart(null), '')

  // A piece's code (§7.2): <brand>-<product code>-<serial>; the shape the scanner and search read it by.
  const stem = (p: { brandCode: string; productCode: string; colourCode: string | null; sizeCode: string | null }) =>
    typeof codes.pieceCodeStem === 'function' ? codes.pieceCodeStem(p) : '(pieceCodeStem missing)'
  is('pieceCodeStem: brand, product, colour and size', stem({ brandCode: 'VHA', productCode: 'SH-2701', colourCode: 'BL', sizeCode: 'M' }), 'VHA-SH-2701-BL-M')
  is('pieceCodeStem: no colour', stem({ brandCode: 'VHA', productCode: 'SH-2701', colourCode: null, sizeCode: 'M' }), 'VHA-SH-2701-M')
  is('pieceCodeStem: no size', stem({ brandCode: 'VHA', productCode: 'SH-2701', colourCode: 'BL', sizeCode: null }), 'VHA-SH-2701-BL')
  const shape = (c: string) => (codes.PIECE_CODE instanceof RegExp ? codes.PIECE_CODE.test(c) : null)
  for (const c of ['VHA-SH-2701-BL-M-000123', 'V2-SH-2701-BL-M-1234567']) check(`PIECE_CODE takes ${c}`, shape(c) === true, shape(c))
  for (const c of ['CT-000045', 'PK-000123', 'JWLOT-2627-00001', 'OPLOT-2627-00001-01', 'LDCM-MO-2627-0001-B001', 'P015-G042-L001-01-03-26-27', 'LDCM-SH-2701']) {
    check(`PIECE_CODE refuses ${c}`, shape(c) === false, shape(c))
  }
}

async function database() {
  const { prisma } = await import('../packages/database/src/index')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (!['lderp_restore_thread_test', 'lderp_restore_picker_test', 'lderp_demo'].includes(db)) {
    console.error(`Refusing to run: ${db} is not a test copy.`)
    process.exitCode = 2
    return
  }
  // Loaded here, so the checks that need it fail one by one while it is missing.
  const lib = await import('../apps/api/src/lib/productCode').catch((e: Error) => {
    console.log(`(lib/productCode not loaded: ${e.message.split('\n')[0]})`)
    return null
  })
  const { createStyleRecord } = await import('../apps/api/src/lib/styleSave')

  // ── After the migration ────────────────────────────────────────────────
  const styles = await prisma.style.findMany({ select: { code: true, productCode: true, inHouseBrand: { select: { name: true, type: true } } } })
  check(
    `After the migration: every style (${styles.length}) has an In House Brand of ours`,
    styles.every((s) => s.inHouseBrand && s.inHouseBrand.type !== 'CUSTOM'),
    styles.filter((s) => !s.inHouseBrand || s.inHouseBrand.type === 'CUSTOM').map((s) => s.code),
  )
  check(
    'After the migration: every style has a product code, and no two share one',
    styles.every((s) => s.productCode) && new Set(styles.map((s) => s.productCode)).size === styles.length,
    styles.map((s) => `${s.code}=${s.productCode}`),
  )
  const def = await prisma.brand.findFirst({ where: { isDefault: true, isActive: true, type: { not: 'CUSTOM' } }, select: { id: true, name: true, code: true, companyId: true } })
  for (const [code, want] of [['LDCM-SHT-2601', 'SHT-2601'], ['TE-TS-2601', 'TS-2601']]) {
    const s = styles.find((x) => x.code === code)
    if (!s) {
      console.log(`SKIP  ${code} is not on ${db}`)
      continue
    }
    check(`After the migration: ${code} → ${want}, under the default ${def?.name}`, s.productCode === want && s.inHouseBrand?.name === def?.name, s)
  }

  // ── Inside a transaction that is always rolled back ───────────────────
  const before = await prisma.style.count()
  const outside = await prisma.brand.findFirst({ where: { type: 'CUSTOM', isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true } })
  const user = await prisma.user.findFirst({ where: { role: { name: { in: ['Super Admin', 'Admin'] } } }, select: { id: true } })
  const sample = await prisma.style.findFirst({ where: { stage: 'PRODUCTION', category: { not: null } }, select: { category: true } })
  if (!def || !outside || !user || !sample) throw new Error('test data missing: a default brand of ours, an outside brand, an admin and a production style')

  try {
    await prisma.$transaction(
      async (tx) => {
        // A second brand of ours, gone with the transaction.
        const ours = await tx.brand.create({
          data: { companyId: def.companyId, name: 'ZZTEST In House Brand', code: 'ZZT', type: 'LD_COTTON_MILLS' },
          select: { id: true, name: true },
        })

        // Collision: the migration's own block, run again on four styles with no product code, oldest first.
        const codes = ['LDCM-ZZ-9901', 'ZZT-ZZ-9901', 'TE-ZZ-9901', 'ZZ-9901']
        const t0 = Date.UTC(2020, 0, 1)
        for (const [i, code] of codes.entries()) {
          await tx.style.create({ data: { code, name: 'ZZTEST product code', brandType: 'CUSTOM', createdAt: new Date(t0 + i * 60_000) } })
        }
        const sql = readFileSync(MIGRATION, 'utf8')
        await tx.$executeRawUnsafe(sql.slice(sql.indexOf('-- product-code-backfill:start'), sql.indexOf('-- product-code-backfill:end')))
        const got = new Map((await tx.style.findMany({ where: { code: { in: codes } }, select: { code: true, productCode: true } })).map((s) => [s.code, s.productCode]))
        check(
          "Collision, the migration's own block: the oldest gets ZZ-9901, the later ones keep their whole code, then -2",
          codes.map((c) => got.get(c)).join(' ') === 'ZZ-9901 ZZT-ZZ-9901 TE-ZZ-9901 ZZ-9901-2',
          Object.fromEntries(got),
        )

        // In-house brand rules.
        const rules: Array<[string, Record<string, unknown>, Record<string, unknown> | null, string]> = [
          [`Brand ${outside.name} (outside), nothing sent → ${def.name} (the default)`, { brandId: outside.id }, null, def.id],
          [`Brand ${ours.name} (ours), nothing sent → ${ours.name}`, { brandId: ours.id }, null, ours.id],
          [`Brand ${ours.name}, ${def.name} sent → ${ours.name} (the Brand wins)`, { brandId: ours.id, inHouseBrandId: def.id }, null, ours.id],
          [`Brand ${outside.name}, ${ours.name} sent → ${ours.name}`, { brandId: outside.id, inHouseBrandId: ours.id }, null, ours.id],
          [`an edit sending nothing keeps ${ours.name}`, {}, { brandId: outside.id, inHouseBrandId: ours.id }, ours.id],
          [`an edit sending none → ${def.name}`, { inHouseBrandId: null }, { brandId: outside.id, inHouseBrandId: ours.id }, def.id],
        ]
        // Phase 1 review: a style saved with one of our brand types but no Brand (older data) takes that type's brand.
        const typed = await tx.brand.findFirst({ where: { type: 'LD_COTTON_MILLS', isActive: true }, orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }], select: { id: true, name: true } })
        if (typed) rules.push([`no Brand, brand type LD Cotton Mills → ${typed.name}`, { brandType: 'LD_COTTON_MILLS' }, null, typed.id])
        for (const [label, data, was, want] of rules) {
          const got = lib ? await lib.resolveInHouseBrand(tx, data, was) : null
          check(`In-house brand rules: ${label}`, got === want, got)
        }
        check(
          `In-house brand rules: Brand ${outside.name}, ${outside.name} sent → refused NOT_IN_HOUSE`,
          !!lib && (await refusedWith(() => lib.resolveInHouseBrand(tx, { brandId: outside.id, inHouseBrandId: outside.id }), 'NOT_IN_HOUSE')),
        )

        // New styles get their product code when they are made.
        const style = { name: 'ZZTEST product code new', brandType: 'CUSTOM', brandId: outside.id, inHouseBrandId: def.id, category: sample.category }
        const first = (await createStyleRecord(tx, style, undefined, user.id)).created
        const firstSaved = await tx.style.findUniqueOrThrow({ where: { id: first.id }, select: { code: true, productCode: true } })
        // Its code without LDCM-, unless an older style already has that (TE-TS-2601 has TS-2601): then its whole code.
        const shortForm = firstSaved.code.replace(/^LDCM-/, '')
        const clash = await tx.style.findFirst({ where: { productCode: shortForm, id: { not: first.id } }, select: { code: true } })
        const want = clash ? firstSaved.code : shortForm
        check(
          `New styles: ${firstSaved.code} gets ${want} when it is made${clash ? ` (${shortForm} is ${clash.code}'s)` : ''}`,
          firstSaved.productCode === want,
          firstSaved,
        )
        const second = (await createStyleRecord(tx, { ...style, code: `ZZT-${firstSaved.productCode}`, brandType: 'LD_COTTON_MILLS', brandId: ours.id, inHouseBrandId: ours.id }, undefined, user.id)).created
        const secondSaved = await tx.style.findUniqueOrThrow({ where: { id: second.id }, select: { code: true, productCode: true } })
        check(`New styles: ${secondSaved.code} keeps its whole code (${firstSaved.productCode} is taken)`, secondSaved.productCode === secondSaved.code, secondSaved)

        // Fixed for life.
        const again = lib ? [await lib.ensureProductCode(tx, first.id), await lib.ensureProductCode(tx, first.id)] : []
        check('Fixed for life: asked twice, the same product code', again.length === 2 && again.every((c) => c === firstSaved.productCode), again)
        throw ROLLBACK
      },
      { timeout: 120_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  const after = await prisma.style.count()
  const brandLeft = await prisma.brand.count({ where: { code: 'ZZT' } })
  check('Nothing kept: no style or brand left behind', after === before && brandLeft === 0, { before, after, brandLeft })
  await prisma.$disconnect()
}

async function main() {
  pure()
  if (!process.argv.includes('--pure')) await database()
  console.log(`\n${pass} passed, ${fail} failed`)
  if (!process.exitCode) process.exitCode = fail ? 1 : 0
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
