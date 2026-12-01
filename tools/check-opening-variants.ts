/**
 * Opening stock: sub-categories, colours and sizes (1 Dec 2026), on the demo
 * database only, through the API, with ZZTEST data:
 *   - the style list for Finished / Semi Finished Goods narrowed by a
 *     finished-goods sub-category (Shirts…) holds exactly the styles with
 *     finished items filed there; All holds as many or more;
 *   - a Raw Materials line's Colour and Size are checked against the item:
 *     a variant's code with another colour or size refused, its own taken;
 *     a plain item kept without colours refuses a colour, one in a category
 *     with Colour takes it; a plain item with its own colour must match;
 *     a parent's name and colour only, its variants Colour × Size, asks for
 *     the size and lists them;
 *   - a category with three parameters (Colour, Size, ZZTEST Width): its
 *     2 × 2 × 2 variants each land in exactly one cell of the entry grid —
 *     Size across, Colour · Width down;
 *   - the opening lines (what the Excel export is made from): our own and a
 *     customer's line of one variant, the customer's never valued, each with
 *     its category and main category; the Size filter finds a variant's size.
 *
 * From apps/api, with the demo API running:
 *   DATABASE_URL=<demo> E2E_EMAIL=… E2E_PASSWORD=… npx tsx ../../tools/check-opening-variants.ts
 */
import { randomUUID } from 'node:crypto'
import { prisma } from '../packages/database/src/index'

const API = (process.env.E2E_API || 'http://localhost:5105/api').replace(/\/+$/, '')
let pass = 0
let fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 600)}` : ''}`)
}
type Res = { status: number; body: any }
let token = ''
async function call(method: string, path: string, body?: unknown): Promise<Res> {
  const r = await fetch(`${API}${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) })
  let j: any = null
  try {
    j = await r.json()
  } catch {}
  return { status: r.status, body: j }
}
const okay = (r: Res) => r.status >= 200 && r.status < 300
const problems = (r: Res, row: number) => (((r.body?.data?.rows ?? []) as any[]).find((x) => x.row === row)?.problems ?? []).join(' | ')
const same = (a: Iterable<string>, b: Iterable<string>) => {
  const x = [...new Set(a)].sort()
  const y = [...new Set(b)].sort()
  return x.length === y.length && x.every((v, i) => v === y[i])
}

async function main() {
  const email = process.env.E2E_EMAIL
  const password = process.env.E2E_PASSWORD
  if (!email || !password) {
    console.error('Set E2E_EMAIL and E2E_PASSWORD.')
    process.exitCode = 2
    return
  }
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_demo') {
    console.error('Refusing to run: not lderp_demo.')
    process.exitCode = 2
    return
  }
  token = (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }).then((r) => r.json())).accessToken
  if (!token) throw new Error('login failed')
  const run = randomUUID().slice(0, 5).toUpperCase().replace(/[^A-Z0-9]/g, 'X')
  const today = new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10)

  // ── 1. Styles by finished-goods sub-category ──
  const form = await call('GET', '/inventory/opening-stock/form')
  const allStyles: any[] = form.body?.data?.styles ?? []
  const subs: any[] = form.body?.data?.fgCategories ?? []
  const shirts = subs.find((c) => c.name === 'Shirts')
  check('the entry form lists the finished-goods sub-categories (Shirts among them)', okay(form) && !!shirts, subs.map((c) => c.name))
  if (shirts) {
    const narrowed = await call('GET', `/inventory/opening-stock/form?subCategory=${shirts.id}`)
    const shirtStyles: any[] = narrowed.body?.data?.styles ?? []
    const under = [shirts.id, ...(await prisma.itemCategory.findMany({ where: { parentId: shirts.id }, select: { id: true } })).map((c) => c.id)]
    const truth = await prisma.item.findMany({ where: { isActive: true, type: 'FINISHED_GOOD', categoryId: { in: under }, style: { isActive: true } }, select: { styleId: true } })
    const expected = truth.map((i) => i.styleId as string)
    check(
      'Shirts: exactly the styles with finished items filed under Shirts',
      okay(narrowed) && shirtStyles.length > 0 && same(shirtStyles.map((s) => s.id), expected),
      [shirtStyles.length, new Set(expected).size],
    )
    check('…each of them says Shirts among its sub-categories', shirtStyles.every((s) => (s.subCategories ?? []).includes(shirts.id)))
    check('All gives as many styles or more', allStyles.length >= shirtStyles.length, [allStyles.length, shirtStyles.length])
    check('the Shirts count beside the box is the number of its styles', shirts.styles === shirtStyles.length, [shirts.styles, shirtStyles.length])
    // Every other sub-category too: its styles are the ones with items there, no more.
    for (const c of subs.filter((x) => x.id !== shirts.id && x.styles > 0)) {
      const got: any[] = (await call('GET', `/inventory/opening-stock/form?subCategory=${c.id}`)).body?.data?.styles ?? []
      const there = await prisma.item.findMany({ where: { isActive: true, type: 'FINISHED_GOOD', category: { OR: [{ id: c.id }, { parentId: c.id }] }, style: { isActive: true } }, select: { styleId: true } })
      check(`${c.name}: exactly the styles with finished items filed there`, same(got.map((s) => s.id), there.map((i) => i.styleId as string)), [got.length, there.length])
    }
  }

  // ── 2. Colour and size on a Raw Materials line ──
  const store = await prisma.warehouse.findFirstOrThrow({ where: { isActive: true, departmentId: null, name: { equals: 'Store', mode: 'insensitive' } }, select: { id: true, name: true } })
  const pcs = await prisma.uOM.findFirstOrThrow({ where: { symbol: { in: ['pcs', 'PCS', 'Pcs'] } }, select: { id: true } })
  const params: any[] = (await call('GET', '/masters/parameters')).body?.data ?? []
  const colour = params.find((p) => p.code === 'COLOUR')
  const size = params.find((p) => p.code === 'SIZE')
  const value = (p: any, code: string) => p?.values.find((v: any) => v.code === code && v.isActive)
  const [black, white, s18, s24] = [value(colour, 'BK'), value(colour, 'WH'), value(size, '18L'), value(size, '24L')]
  if (!black || !white || !s18 || !s24) throw new Error('Colour BK/WH and Size 18L/24L are needed in the Parameter Master on the demo')
  const buttons = await prisma.itemCategory.findFirstOrThrow({ where: { name: 'Buttons & Fasteners', isActive: true, parentId: { not: null } }, select: { id: true } })
  const parentName = `ZZTEST Colour Size Button ${run}`
  const made = await call('POST', '/masters/items', { name: parentName, uomId: pcs.id, categoryId: buttons.id, standardRate: 2, variantValues: { [colour.id]: [black.id, white.id], [size.id]: [s18.id, s24.id] } })
  const parent = made.body?.data
  const variants: any[] = (await call('GET', `/masters/items/${parent?.id}/variants`)).body?.data?.variants ?? []
  const bk18 = variants.find((v) => v.code.endsWith('/BK-18L'))
  if (!bk18 || variants.length !== 4) throw new Error(`variants not made: ${made.body?.message}`)

  const line = (extra: Record<string, unknown>) => ({ date: today, status: 'OK', process: 'Store', location: store.name, qty: 5, ...extra })
  // A plain item in a category kept without colours (no Colour in the Parameter Master, not fabric or thread),
  // one in a category with Colour, and a fabric with its own colour.
  const plainCat = await prisma.itemCategory.findFirstOrThrow({ where: { name: 'Labels & Tags', isActive: true, parentId: { not: null } }, select: { id: true, name: true } })
  const plainParams = (await call('GET', `/masters/item-categories/${plainCat.id}/parameters`)).body?.data?.effective ?? []
  const plain = (await call('POST', '/masters/items', { name: `ZZTEST Plain Tag ${run}`, uomId: pcs.id, categoryId: plainCat.id, standardRate: 1 })).body?.data
  const trims = await prisma.itemCategory.findFirstOrThrow({ where: { name: 'Trims & Accessories', isActive: true, parentId: { not: null } }, select: { id: true } })
  const trimParams: any[] = (await call('GET', `/masters/item-categories/${trims.id}/parameters`)).body?.data?.effective ?? []
  const trim = (await call('POST', '/masters/items', { name: `ZZTEST Plain Trim ${run}`, uomId: pcs.id, categoryId: trims.id, standardRate: 1 })).body?.data
  // A fabric of its own colour, made fresh so no earlier opening of it stands in the way.
  const fabricCat = await prisma.itemCategory.findFirstOrThrow({ where: { name: 'Fabric', isActive: true, parentId: { not: null } }, select: { id: true } })
  const mtr = (await prisma.uOM.findFirst({ where: { symbol: { in: ['mtr', 'MTR', 'm', 'Mtr'] } }, select: { id: true } })) ?? pcs
  const fabricMade = await call('POST', '/masters/items', { name: `ZZTEST Poplin ${run}`, uomId: mtr.id, categoryId: fabricCat.id, color: 'Navy', standardRate: 80 })
  const fabric = okay(fabricMade) ? { code: fabricMade.body.data.code as string, color: (fabricMade.body.data.color ?? 'Navy') as string } : null
  if (!plain?.code || !trim?.code) throw new Error('the ZZTEST plain items were not made')

  const checked = await call('POST', '/inventory/opening-stock/entry', {
    kind: 'RM',
    lines: [
      line({ code: bk18.code, colour: 'White' }), // 1: a variant's code, another colour
      line({ code: bk18.code, colour: 'black', size: '18l' }), // 2: its own, in other capitals
      line({ code: bk18.code, size: '24L' }), // 3: another size
      line({ code: plain.code, colour: 'Red' }), // 4: kept without colours
      line({ code: plain.code }), // 5: no colour: as before
      line({ description: parentName, colour: 'Black' }), // 6: the parent's name and colour only
      line({ description: parentName, colour: 'White', size: '24L' }), // 7: name, colour and size find the variant
      line({ code: trim.code, colour: 'Red' }), // 8: a category with Colour: the line keeps it
      ...(fabric ? [line({ code: fabric.code, colour: 'ZZ Other' }), line({ code: fabric.code, colour: fabric.color!.toUpperCase() })] : []), // 9, 10
    ],
  })
  check('the check runs', okay(checked), checked.body?.message)
  check('a variant’s code with another colour is refused', /is Black, not White/.test(problems(checked, 1)), problems(checked, 1))
  check('…with its own colour and size, in other capitals, it is taken', problems(checked, 2) === '', problems(checked, 2))
  check('a variant’s code with another size is refused', /is size 18L, not 24L/.test(problems(checked, 3)), problems(checked, 3))
  check(
    `a plain item in ${plainCat.name} (no Colour parameter) refuses a colour: kept without colours`,
    !plainParams.some((p: any) => p.code === 'COLOUR') && /kept without colours/.test(problems(checked, 4)),
    problems(checked, 4),
  )
  check('…and without one it is taken as before', problems(checked, 5) === '', problems(checked, 5))
  const colourOnly = problems(checked, 6)
  check('a parent’s name and colour only (Colour × Size): asks for the Size and lists the sizes', /Size/.test(colourOnly) && /18L/.test(colourOnly) && /24L/.test(colourOnly) && !/has no variant/.test(colourOnly), colourOnly)
  check('name, colour and size find the variant', problems(checked, 7) === '' && checked.body?.data?.rows?.[6]?.item?.code?.endsWith('/WH-24L'), [problems(checked, 7), checked.body?.data?.rows?.[6]?.item])
  check('a plain item in a category with Colour keeps a colour on its line', trimParams.some((p: any) => p.code === 'COLOUR') && problems(checked, 8) === '', problems(checked, 8))
  if (fabric) {
    check(`a plain item with its own colour (${fabric.code}, ${fabric.color}): another colour is refused`, new RegExp(`is ${fabric.color}, not ZZ Other`).test(problems(checked, 9)), problems(checked, 9))
    check('…its own colour, in other capitals, is taken', problems(checked, 10) === '', problems(checked, 10))
  } else console.log(`note  the ZZTEST fabric was not made (${fabricMade.body?.message}): the own-colour check was left out`)

  // The 19-column sheet goes through the same check: a Colour given with a code is checked there too.
  const xlCheck = await call('POST', '/inventory/opening-stock/entry', { lines: [line({ code: bk18.code, colour: 'Navy', size: '18L' })] })
  check('…the same on a line with no kind (the 19-column sheet’s rules)', /is Black, not Navy/.test(problems(xlCheck, 1)), problems(xlCheck, 1))

  // ── 3. Three parameters: every variant one cell ──
  // A ZZTEST parameter of our own, kept from run to run and switched on for this one.
  let width = params.find((p) => p.code === 'ZZWIDTH')
  if (!width) width = (await call('POST', '/masters/parameters', { name: 'ZZTEST Width', code: 'ZZWIDTH' })).body?.data
  if (width && width.isActive === false) await call('PATCH', `/masters/parameters/${width.id}`, { isActive: true })
  const widthValues = async () => ((await call('GET', `/masters/parameter-values?parameterId=${width.id}&limit=50`)).body?.data ?? []) as any[]
  for (const [name, code] of [
    ['ZZTEST 58 inch', 'ZW58'],
    ['ZZTEST 44 inch', 'ZW44'],
  ]) {
    const had = (await widthValues()).find((v) => v.code === code)
    if (!had) await call('POST', '/masters/parameter-values', { parameterId: width.id, name, code })
    else if (!had.isActive) await call('PATCH', `/masters/parameter-values/${had.id}`, { isActive: true })
  }
  const wv = await widthValues()
  const w58 = wv.find((v) => v.code === 'ZW58')
  const w44 = wv.find((v) => v.code === 'ZW44')
  check('a ZZTEST Width parameter with two values', !!(width?.id && w58?.id && w44?.id), [width?.id, wv.length])

  const rmMain = await prisma.itemCategory.findFirstOrThrow({ where: { parentId: null, itemGroup: 'RAW_MATERIALS', isActive: true }, select: { id: true, name: true } })
  const catName = `ZZTEST Three Way ${run}`
  const cat = (await call('POST', '/masters/item-categories', { name: catName, parentId: rmMain.id })).body?.data
  const setParams = await call('PATCH', `/masters/item-categories/${cat?.id}/parameters`, { parameterIds: [colour.id, size.id, width.id] })
  check('a ZZTEST Raw Materials sub-category with Colour, Size and ZZTEST Width', okay(setParams) && setParams.body?.data?.effective?.length === 3, setParams.body?.message)
  const threeName = `ZZTEST Three Way Item ${run}`
  const three = await call('POST', '/masters/items', {
    name: threeName,
    uomId: pcs.id,
    categoryId: cat?.id,
    standardRate: 3,
    variantValues: { [colour.id]: [black.id, white.id], [size.id]: [s18.id, s24.id], [width.id]: [w58.id, w44.id] },
  })
  const threeParent = three.body?.data
  const made8: any[] = (await call('GET', `/masters/items/${threeParent?.id}/variants`)).body?.data?.variants ?? []
  check('2 × 2 × 2 values make 8 variants', okay(three) && made8.length === 8, [three.body?.message, made8.length])

  const after = await call('GET', '/inventory/opening-stock/form')
  const cells: any[] = (after.body?.data?.items ?? []).filter((i: any) => i.parentItemId === threeParent?.id)
  const codes = (i: any) => (i.values ?? []).map((v: any) => v.parameterCode).join(',')
  check('the entry form gives all 8, each with its 3 values in the category’s order (Colour, Size, Width)', cells.length === 8 && cells.every((i) => codes(i) === 'COLOUR,SIZE,ZZWIDTH'), cells.map(codes))
  // The grid as the screen draws it: Size across, every other parameter down, one row for each combination.
  const across = (i: any) => i.values.find((v: any) => v.parameterCode === 'SIZE')?.valueId
  const rowOf = (i: any) => i.values.filter((v: any) => v.parameterCode !== 'SIZE').map((v: any) => v.valueId).join('|')
  const placed = new Set(cells.map((i) => `${rowOf(i)}#${across(i)}`))
  check('…each variant exactly one cell: 4 rows (Colour · Width) × 2 sizes', placed.size === 8 && new Set(cells.map(rowOf)).size === 4 && new Set(cells.map(across)).size === 2, [placed.size])
  const label = cells.find((i) => i.code.endsWith('/BK-18L-ZW58'))
  const rowLabel = label?.values.filter((v: any) => v.parameterCode !== 'SIZE').map((v: any) => v.value).join(' · ')
  check('…a row reads "Black · ZZTEST 58 inch"', rowLabel === 'Black · ZZTEST 58 inch', rowLabel)
  const twoLeft = await call('POST', '/inventory/opening-stock/entry', { kind: 'RM', lines: [line({ description: threeName, colour: 'Black', size: '18L' })] })
  check('its name with colour and size only: two widths left, the row says which codes', /has 2 variants in Black 18L/.test(problems(twoLeft, 1)), problems(twoLeft, 1))

  // ── 4. The lines the export is made from: ours and a customer's of one variant ──
  const customer = await prisma.customer.findFirst({ where: { isActive: true, name: { startsWith: 'ZZTEST' } }, select: { id: true, name: true }, orderBy: { name: 'asc' } })
  if (!customer) throw new Error('A ZZTEST customer is needed on the demo')
  const v = cells.find((i) => i.code.endsWith('/BK-18L-ZW58'))
  const saved = await call('POST', '/inventory/opening-stock/entry', {
    kind: 'RM',
    lines: [line({ code: v.code, qty: 5, rate: 2 }), line({ code: v.code, qty: 3, customer: customer.id })],
    confirm: true,
    requestKey: `zz-variants-${run}`,
  })
  const docId = saved.body?.data?.id
  check('our own and a customer’s line of one variant are saved', saved.status === 201 && !!docId, saved.body?.message)
  const lines: any[] = (await call('GET', `/inventory/opening-stock/lines?entry=${docId}&limit=200`)).body?.data?.lines ?? []
  const ours = lines.find((l) => !l.ownerCustomer)
  const theirs = lines.find((l) => l.ownerCustomer)
  check('the customer’s line is named and never valued (the export leaves its rate and value empty)', theirs?.ownerCustomer?.name === customer.name && Number(theirs?.unitRate) === 0 && Number(theirs?.value) === 0, theirs)
  check('…ours keeps its rate and value', Number(ours?.unitRate) === 2 && Number(ours?.value) === 10, [ours?.unitRate, ours?.value])
  check(
    'each line carries its sub-category and main category (the Category and Sub-category columns)',
    lines.length === 2 && lines.every((l) => l.item?.category?.name === catName && l.item?.category?.parent?.name === rmMain.name),
    lines.map((l) => l.item?.category),
  )
  const bySize = await call('GET', `/inventory/opening-stock/lines?entry=${docId}&size=${encodeURIComponent('i:18L')}`)
  const otherSize = await call('GET', `/inventory/opening-stock/lines?entry=${docId}&size=${encodeURIComponent('i:24L')}`)
  check('the Size filter finds a variant’s own size (18L: both lines; 24L: none)', bySize.body?.data?.total === 2 && otherSize.body?.data?.total === 0, [bySize.body?.data?.total, otherSize.body?.data?.total])
  const filters = await call('GET', '/inventory/opening-stock/filters')
  check('…and offers it among the sizes', (filters.body?.data?.size ?? []).some((o: any) => o.value === 'i:18L'), (filters.body?.data?.size ?? []).slice(-5))

  // Switched off, so the demo's lists stay readable: the items, the category, our parameter and its values.
  for (const id of [parent?.id, ...variants.map((x) => x.id), plain?.id, trim?.id, fabricMade.body?.data?.id, threeParent?.id, ...made8.map((x) => x.id)]) {
    if (id) await call('PATCH', `/masters/items/${id}`, { isActive: false })
  }
  if (cat?.id) await call('PATCH', `/masters/item-categories/${cat.id}`, { isActive: false })
  for (const x of [w58, w44]) if (x?.id) await call('PATCH', `/masters/parameter-values/${x.id}`, { isActive: false })
  if (width?.id) await call('PATCH', `/masters/parameters/${width.id}`, { isActive: false })

  console.log(`\n${pass} passed, ${fail} failed — ZZTEST data stays on the demo, switched off (run ${run})`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => {
    console.error(String(e?.message ?? e).replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'))
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
