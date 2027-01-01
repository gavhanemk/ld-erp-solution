/**
 * Test data for the manufacturing order form on the demo database (31 Dec 2026, the owner: "add some test data to
 * test"), without running the whole demo seed. Each step is left alone when it is already done, so it can be run
 * again:
 *
 *  1. Finished Goods is the Finished Goods tab's category, as on live (the migration three_main_categories put it
 *     there; the demo had it under Raw Materials, so an item filed under it was no garment and its Style box went),
 *     with the sub-categories Shirts (HSN 6205) and Trousers (HSN 6203) under it. The MO's Add item then starts a
 *     shirt under Shirts, counted in pieces, with its HSN code.
 *  2. The demo's three job work units (SUP-JW-001 to 003: stitching, embroidery, washing) are job workers, so How
 *     it's made and Job Work Out have more than one to pick.
 *  3. The JWB number series, for garments and goods received back from a job worker, copied from the JWR one.
 *  4. Every active style's colours in Masters → Parameters → Colour (the demo had none, so the item form showed each
 *     style colour as "not in Colours" and no variant could be ticked), coded as the master codes a typed value.
 *  5. The garment HSN codes 6205 (shirts) and 6203 (trousers): 5% up to ₹2,500 a piece, 18% above.
 *  6. The items saved under Finished Goods while its Style box was gone (raw materials with no style, named as the
 *     MO's Add item names one: "<style name> — <colour>") made the finished goods they were meant to be: the style
 *     and the colour put on, the type Finished Good, filed under Shirts or Trousers as the style is. Nothing else on
 *     them is changed.
 *
 * Demo only: live has these already, set up by hand.
 *
 *   DATABASE_URL=… npx tsx tools/seed-demo-mo-form-data.ts
 */
import { prisma } from '../packages/database/src/index'

/** The master's own code rule for a value typed with no code (lib/variants valueCodeFrom): Sky Blue → SB. */
function valueCodeFrom(name: string): string {
  const words = name.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean)
  const stem =
    words.length === 1
      ? /\d/.test(words[0])
        ? words[0]
        : words[0].slice(0, 3)
      : words.map((w) => (/^\d/.test(w) ? w.match(/^\d+/)![0] : w[0])).join('')
  return (stem || 'V').slice(0, 9)
}

const HSN = [
  { code: '6205', description: "Men's or boys' shirts, woven" },
  { code: '6203', description: "Men's or boys' suits, trousers and shorts, woven" },
]

const SUBS = [
  { name: 'Shirts', hsnCode: '6205' },
  { name: 'Trousers', hsnCode: '6203' },
]

async function main() {
  const [{ current_database: db }] = await prisma.$queryRaw<{ current_database: string }[]>`select current_database()`
  if (db !== 'lderp_demo') {
    console.error(`Refusing: ${db} is not the demo database. Live has its categories, job workers and number series set up by hand.`)
    process.exitCode = 2
    return
  }
  const said: string[] = []

  // 1. Finished Goods and its sub-categories.
  const fg = await prisma.itemCategory.findUnique({ where: { name: 'Finished Goods' }, select: { id: true, itemGroup: true, parentId: true, departmentId: true } })
  if (!fg) throw new Error('The demo has no Finished Goods category: run the demo seed first.')
  if (fg.itemGroup !== 'FINISHED_GOODS' || fg.parentId) {
    await prisma.itemCategory.update({ where: { id: fg.id }, data: { itemGroup: 'FINISHED_GOODS', parentId: null } })
    said.push('Finished Goods moved to the Finished Goods tab')
  }
  for (const s of SUBS) {
    const had = await prisma.itemCategory.findUnique({ where: { name: s.name }, select: { id: true, parentId: true } })
    if (had) {
      if (had.parentId !== fg.id) {
        await prisma.itemCategory.update({ where: { id: had.id }, data: { parentId: fg.id, itemGroup: 'FINISHED_GOODS' } })
        said.push(`${s.name} put under Finished Goods`)
      }
      continue
    }
    await prisma.itemCategory.create({ data: { name: s.name, parentId: fg.id, itemGroup: 'FINISHED_GOODS', hsnCode: s.hsnCode, departmentId: fg.departmentId } })
    said.push(`${s.name} added under Finished Goods (HSN ${s.hsnCode})`)
  }

  // 2. The job work units as job workers.
  const units = await prisma.supplier.updateMany({ where: { code: { startsWith: 'SUP-JW-' }, isJobWorker: false }, data: { isJobWorker: true } })
  if (units.count) said.push(`${units.count} job work unit${units.count === 1 ? '' : 's'} marked as job workers`)

  // 3. The JWB series, the same shape as JWR's.
  const jwr = await prisma.numberSeries.findMany({ where: { docType: 'JWR' } })
  for (const r of jwr) {
    const had = await prisma.numberSeries.findFirst({ where: { companyId: r.companyId, docType: 'JWB', financialYear: r.financialYear } })
    if (had) continue
    await prisma.numberSeries.create({
      data: { companyId: r.companyId, docType: 'JWB', prefix: 'JWB', separator: r.separator, financialYear: r.financialYear, lastNumber: 0, padding: r.padding, isActive: true },
    })
    said.push(`JWB number series added for ${r.financialYear}`)
  }

  // 4. The styles' colours in the Colour parameter.
  const colour = await prisma.parameter.findFirst({ where: { code: 'COLOUR' }, include: { values: { select: { name: true, code: true } } } })
  if (!colour) throw new Error('The demo has no Colour parameter: run the demo seed first.')
  const names = new Set(colour.values.map((v) => v.name.toLowerCase()))
  const codes = new Set(colour.values.map((v) => v.code.toUpperCase()))
  const styles = await prisma.style.findMany({ where: { isActive: true }, select: { colors: true }, orderBy: { code: 'asc' } })
  const added: string[] = []
  for (const name of styles.flatMap((s) => s.colors)) {
    if (!name.trim() || names.has(name.toLowerCase())) continue
    const stem = valueCodeFrom(name)
    let code = stem
    for (let n = 2; codes.has(code); n += 1) code = `${stem}${n}`.slice(0, 12)
    await prisma.parameterValue.create({ data: { parameterId: colour.id, name, code, sortOrder: (names.size + 1) * 10 } })
    names.add(name.toLowerCase())
    codes.add(code)
    added.push(name)
  }
  if (added.length) said.push(`${added.length} colours added to Colour: ${added.join(', ')}`)

  // 5. The garment HSN codes.
  for (const h of HSN) {
    if (await prisma.hsnCode.findUnique({ where: { code: h.code }, select: { id: true } })) continue
    await prisma.hsnCode.create({ data: { ...h, kind: 'GOODS', gstRate: 5, priceLimit: 2500, rateAbove: 18 } })
    said.push(`HSN ${h.code} added (5% up to ₹2,500 a piece, 18% above)`)
  }

  // 6. The items saved while the Style box was gone.
  const tree = await prisma.itemCategory.findMany({ where: { OR: [{ id: fg.id }, { parentId: fg.id }] }, select: { id: true } })
  const subs = await prisma.itemCategory.findMany({ where: { parentId: fg.id }, select: { id: true, name: true } })
  const strays = await prisma.item.findMany({
    where: {
      categoryId: { in: tree.map((c) => c.id) },
      parentItemId: null,
      OR: [{ styleId: null, type: { not: 'FINISHED_GOOD' } }, { categoryId: fg.id }],
    },
    select: { id: true, code: true, name: true, type: true, styleId: true, color: true, categoryId: true },
  })
  const allStyles = await prisma.style.findMany({ select: { id: true, name: true, colors: true, category: true } })
  for (const it of strays) {
    const match = it.styleId
      ? (() => {
          const s = allStyles.find((x) => x.id === it.styleId)!
          return { s, c: it.color }
        })()
      : allStyles
          .flatMap((s) => s.colors.map((c) => ({ s, c, name: `${s.name} — ${c}` })))
          .find((m) => m.name.toLowerCase() === it.name.trim().toLowerCase())
    if (!match) continue
    // Shirt → Shirts, Trouser → Trousers.
    const sub = subs.find((c) => c.name.toLowerCase() === `${(match.s.category ?? '').toLowerCase()}s`)
    const data = {
      ...(it.type !== 'FINISHED_GOOD' ? { type: 'FINISHED_GOOD' as const } : {}),
      ...(!it.styleId ? { styleId: match.s.id, color: match.c } : {}),
      ...(sub && it.categoryId !== sub.id ? { categoryId: sub.id } : {}),
    }
    if (!Object.keys(data).length) continue
    await prisma.item.update({ where: { id: it.id }, data })
    said.push(`${it.code} ${it.name} made a finished good of its style${sub ? `, under ${sub.name}` : ''}`)
  }

  console.log(said.length ? `On ${db}:\n  ${said.join('\n  ')}` : `On ${db}: everything was already there.`)
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
