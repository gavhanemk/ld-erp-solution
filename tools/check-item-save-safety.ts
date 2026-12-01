/**
 * Saving an item safely (1 Dec 2026, the owner: "duplicate rows getting
 * added of same item"), on the demo database only, through the API, with
 * ZZTEST data:
 *   - the same new item with two colours ticked, saved twice at once (a
 *     double click, a retry): one parent and its two variants, the second
 *     save refused by name in plain words;
 *   - a new item whose variants cannot be made (a variant code another item
 *     has) leaves no parent behind; a switched-off colour ticked likewise;
 *   - a second parent of the same name (no colour of its own) is refused;
 *   - making the same variants again makes none twice;
 *   - the Items list with parents only: one row per parent, found by a
 *     variant's code or colour, its variants by parentItemId;
 *   - a colour added without a short code gets one made from its name, unique
 *     within Colour; the same name again is refused; two names with the same
 *     initials get two codes.
 *
 * From apps/api, with the demo API running:
 *   DATABASE_URL=<demo> E2E_EMAIL=… E2E_PASSWORD=… E2E_API=… npx tsx ../../tools/check-item-save-safety.ts
 */
import { randomUUID } from 'node:crypto'
import { prisma } from '../packages/database/src/index'

const API = (process.env.E2E_API || 'http://localhost:5105/api').replace(/\/+$/, '')
let pass = 0
let fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 500)}` : ''}`)
}
type Res = { status: number; body: any }
let token = ''
async function call(method: string, path: string, body?: unknown): Promise<Res> {
  const r = await fetch(`${API}${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  let j: any = null
  try {
    j = await r.json()
  } catch {}
  return { status: r.status, body: j }
}
const okay = (r: Res) => r.status >= 200 && r.status < 300
const said = (r: Res) => String(r.body?.errors?.[0]?.message ?? r.body?.message ?? '')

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
  token = (
    await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }).then((r) => r.json())
  ).accessToken
  if (!token) throw new Error('login failed')
  const run = randomUUID().slice(0, 5).toUpperCase().replace(/[^A-Z0-9]/g, 'X')

  // ── Set-up: a ZZTEST Raw Materials sub-category with Colour, two colours of its own ──
  const master = await call('GET', '/masters/parameters')
  const colour = master.body?.data?.find((p: any) => p.code === 'COLOUR')
  const cats = (await call('GET', '/masters/item-categories?limit=1000')).body.data
  const rm = cats.find((c: any) => c.name === 'Raw Materials' && !c.parentId)
  const uoms = (await call('GET', '/masters/uoms?limit=500')).body.data
  const mtr = uoms.find((u: any) => u.symbol === 'mtr') ?? uoms[0]
  const cat = (await call('POST', '/masters/item-categories', { name: `ZZTEST Save Safety ${run}`, parentId: rm.id })).body?.data
  const plainCat = (await call('POST', '/masters/item-categories', { name: `ZZTEST Save Plain ${run}`, parentId: rm.id })).body?.data
  await call('PATCH', `/masters/item-categories/${cat.id}/parameters`, { parameterIds: [colour.id] })
  const addValue = async (name: string, code?: string) => call('POST', `/masters/parameters/${colour.id}/values`, code ? { name, code } : { name })
  const a = (await addValue(`ZZTEST Ash ${run}`, `ZA${run}`)).body?.data
  const b = (await addValue(`ZZTEST Bark ${run}`, `ZB${run}`)).body?.data
  check('set-up: a ZZTEST category with Colour, and two colours', !!(cat?.id && plainCat?.id && a?.id && b?.id))
  const body = (name: string, extra: Record<string, unknown> = {}) => ({
    name,
    uomId: mtr.id,
    categoryId: cat.id,
    variantValues: { [colour.id]: [a.id, b.id] },
    ...extra,
  })
  const countNamed = (name: string) =>
    prisma.item.findMany({ where: { name }, select: { id: true, code: true, parentItemId: true }, orderBy: { code: 'asc' } })

  // ── 1. The same new item saved twice at once ──
  const twice = `ZZTEST Twice ${run}`
  const [r1, r2] = await Promise.all([call('POST', '/masters/items', body(twice)), call('POST', '/masters/items', body(twice))])
  const made = [r1, r2].filter(okay)
  const refused = [r1, r2].filter((r) => !okay(r))
  check('two saves of one new item at once: one made', made.length === 1, [r1.status, r2.status])
  check('… the other refused by its name, in plain words', refused.length === 1 && refused[0].status === 400 && /already exists in Items/.test(said(refused[0])), said(refused[0]))
  const rows1 = await countNamed(twice)
  check(
    `… the database holds one parent and its 2 variants (${rows1.map((r) => r.code).join(', ')})`,
    rows1.filter((r) => !r.parentItemId).length === 1 && rows1.filter((r) => r.parentItemId).length === 2,
    rows1,
  )
  check('… the new item comes back with its variants counted (2)', made[0]?.body?.data?._count?.variants === 2, made[0]?.body?.data?._count)
  const parent = rows1.find((r) => !r.parentItemId)!

  // Three at once, for good measure.
  const thrice = `ZZTEST Thrice ${run}`
  const r3 = await Promise.all([0, 1, 2].map(() => call('POST', '/masters/items', body(thrice))))
  const rows3 = await countNamed(thrice)
  check(
    'three saves at once: one parent, 2 variants, two refusals',
    r3.filter(okay).length === 1 && rows3.filter((r) => !r.parentItemId).length === 1 && rows3.filter((r) => r.parentItemId).length === 2,
    { statuses: r3.map((r) => r.status), rows: rows3.map((r) => r.code) },
  )

  // ── 2. Saved again later, and a parent of the same name ──
  const again = await call('POST', '/masters/items', body(twice))
  check('the same item saved again later is refused (no second parent)', again.status === 400 && (await countNamed(twice)).length === 3, said(again))
  const noColour = await call('POST', '/masters/items', { name: twice, uomId: mtr.id, categoryId: cat.id })
  check('a plain item named like the parent (no colour of its own) is refused', noColour.status === 400, said(noColour))
  const sameVariants = await call('POST', `/masters/items/${parent.id}/variants`, { values: { [colour.id]: [a.id, b.id] } })
  check('making the same variants again makes none ("2 already there")', okay(sameVariants) && sameVariants.body?.data?.made?.length === 0 && /2 already there/.test(sameVariants.body?.message), sameVariants.body?.message)
  check('… still 2 variants', (await prisma.item.count({ where: { parentItemId: parent.id } })) === 2)

  // ── 3. Variants that cannot be made leave no parent ──
  const clashCode = `ZZTCL${run}`
  const blocker = await call('POST', '/masters/items', { name: `ZZTEST Blocker ${run}`, code: `${clashCode}/${a.code}`, uomId: mtr.id, categoryId: plainCat.id })
  check(`set-up: another item already has the code ${clashCode}/${a.code}`, okay(blocker), said(blocker))
  const clashName = `ZZTEST Clash ${run}`
  const clash = await call('POST', '/masters/items', body(clashName, { code: clashCode }))
  check('a new item whose variant code is taken is refused, saying why', clash.status === 409 && /already another item/.test(said(clash)), [clash.status, said(clash)])
  const left = await prisma.item.count({ where: { OR: [{ name: clashName }, { code: clashCode }] } })
  check('… and nothing of it is left: no parent without variants', left === 0, left)
  const auditLeft = await prisma.auditLog.count({ where: { entityType: 'Item', after: { path: ['name'], equals: clashName } } })
  check('… and no audit row for an item that was never kept', auditLeft === 0, auditLeft)

  const off = (await addValue(`ZZTEST Off ${run}`, `ZO${run}`)).body?.data
  await call('PATCH', `/masters/parameter-values/${off.id}`, { isActive: false })
  const offName = `ZZTEST Off Tick ${run}`
  const offTry = await call('POST', '/masters/items', { ...body(offName), variantValues: { [colour.id]: [off.id] } })
  check('a switched-off colour ticked is refused', offTry.status === 400, said(offTry))
  check('… and leaves no parent', (await prisma.item.count({ where: { name: offName } })) === 0)

  // ── 4. The Items list: parents only, found by a variant ──
  const list = await call('GET', `/masters/items?variants=false&q=${encodeURIComponent(twice)}&limit=50`)
  check('the list of parents shows the item once', okay(list) && list.body.data.length === 1 && list.body.pagination.total === 1, list.body?.data?.map((r: any) => r.code))
  const vCode = rows1.find((r) => r.parentItemId)!.code
  const byVariant = await call('GET', `/masters/items?variants=false&q=${encodeURIComponent(vCode)}&limit=50`)
  check(`searching a variant's code (${vCode}) finds its parent`, okay(byVariant) && byVariant.body.data.some((r: any) => r.id === parent.id) && byVariant.body.data.every((r: any) => !r.parentItemId), byVariant.body?.data?.map((r: any) => r.code))
  const byColour = await call('GET', `/masters/items?variants=false&q=${encodeURIComponent(a.name)}&limit=50`)
  check(`searching a variant's colour (${a.name}) finds its parent`, okay(byColour) && byColour.body.data.some((r: any) => r.id === parent.id), byColour.body?.data?.map((r: any) => r.code))
  const plainSearch = await call('GET', `/masters/items?q=${encodeURIComponent(vCode)}&limit=50`)
  check('without parents-only, the search finds the variant itself as before', okay(plainSearch) && plainSearch.body.data.some((r: any) => r.code === vCode), plainSearch.body?.data?.map((r: any) => r.code))
  const under = await call('GET', `/masters/items?parentItemId=${parent.id}&sort=code&order=asc&limit=200`)
  check('its variants come by parentItemId, in code order', okay(under) && under.body.data.length === 2 && under.body.data[0].code < under.body.data[1].code, under.body?.data?.map((r: any) => r.code))
  const facets = await call('GET', `/masters/items/facets?variants=false&categoryId=${cat.id}`)
  const facetTotal = Object.values(facets.body?.data?.uomId ?? {}).reduce((n: number, v) => n + Number(v), 0)
  check('the filter counts count parents only (2 in the category)', okay(facets) && facetTotal === 2, facets.body?.data?.uomId)
  const tree = await call('GET', '/masters/items/groups?active=true&variants=false')
  const sub = tree.body?.data?.groups?.flatMap((g: any) => g.categories).flatMap((m: any) => m.subs).find((s: any) => s.id === cat.id)
  const treeAll = await call('GET', '/masters/items/groups?active=true')
  const subAll = treeAll.body?.data?.groups?.flatMap((g: any) => g.categories).flatMap((m: any) => m.subs).find((s: any) => s.id === cat.id)
  check('the tabs count parents only when asked (2), every item otherwise (6)', sub?.count === 2 && subAll?.count === 6, { parents: sub?.count, all: subAll?.count })

  // ── 5. A colour without a short code ──
  const teal = await addValue(`ZZTEST Teal ${run}`)
  const tealCode = String(teal.body?.data?.code ?? '')
  check(`a colour added with no short code gets one from its name (${tealCode})`, teal.status === 201 && /^[A-Z0-9.]{1,12}$/.test(tealCode), [teal.status, said(teal)])
  const tealAgain = await addValue(`ZZTEST Teal ${run}`)
  check('… the same name again is refused as a duplicate', tealAgain.status === 409 && /already/.test(said(tealAgain)), [tealAgain.status, said(tealAgain)])
  const sky = await addValue(`ZZTEST Sky ${run}`)
  const sea = await addValue(`ZZTEST Sea ${run}`)
  const skyCode = String(sky.body?.data?.code ?? '')
  const seaCode = String(sea.body?.data?.code ?? '')
  check(`two names with the same initials get two codes (${skyCode}, ${seaCode})`, sky.status === 201 && sea.status === 201 && skyCode !== seaCode && skyCode.slice(0, 2) === seaCode.slice(0, 2), [skyCode, seaCode])
  const crudNew = await call('POST', '/masters/parameter-values', { parameterId: colour.id, name: `ZZTEST Sand ${run}` })
  const sandCode = String(crudNew.body?.data?.code ?? '')
  check(`the Parameters page's New Colour saves with Short Code empty (${sandCode})`, crudNew.status === 201 && /^[A-Z0-9.]{1,12}$/.test(sandCode), [crudNew.status, said(crudNew)])
  const crudBlank = await call('POST', '/masters/parameter-values', { parameterId: colour.id, name: `ZZTEST Slate ${run}`, code: '' })
  check('… and with Short Code sent blank', crudBlank.status === 201 && !!crudBlank.body?.data?.code, [crudBlank.status, said(crudBlank)])
  const edited = await call('PATCH', `/masters/parameter-values/${crudNew.body?.data?.id}`, { name: `ZZTEST Sand ${run}`, code: '' })
  check('editing a value with Short Code left blank keeps its code', okay(edited) && edited.body?.data?.code === sandCode, edited.body?.data?.code)
  const tealItem = await call('POST', '/masters/items', { name: `ZZTEST Teal Item ${run}`, uomId: mtr.id, categoryId: cat.id, variantValues: { [colour.id]: [teal.body.data.id] } })
  const tealVariant = await prisma.item.findFirst({ where: { parentItemId: tealItem.body?.data?.id }, select: { code: true } })
  check(`a variant takes the made code (${tealVariant?.code})`, okay(tealItem) && tealVariant?.code === `${tealItem.body.data.code}/${tealCode}`, tealVariant)

  // Tidy: the ZZTEST colours made here switched off, so they are not offered on other items.
  for (const v of [a, b, teal.body?.data, sky.body?.data, sea.body?.data, crudNew.body?.data, crudBlank.body?.data]) {
    if (v?.id) await call('PATCH', `/masters/parameter-values/${v.id}`, { isActive: false })
  }

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
