/**
 * Item variants and the Parameter Master (30 Nov 2026), on the demo database
 * only, through the API, with ZZTEST data:
 *   - the master opens with Colour and Size, and takes new values;
 *   - a category is given Colour and Size; a parent there gets 2 × 2 variants,
 *     coded parent/colour-size, each carrying its colour and size;
 *   - asking again makes none twice; a value of another parameter, a parent
 *     that is a variant, a parameter left out — each refused;
 *   - stock is refused on the parent and taken on a variant;
 *   - pickers that ask for stockable items get the variants, not the parent;
 *   - a purchase order on the parent is refused, on a variant taken;
 *   - a parent renamed renames its variants; a value renamed shows on them;
 *   - a category's parameter its variants use cannot be taken away;
 *   - an item that already has stock cannot become a parent.
 *
 * From apps/api, with the demo API running:
 *   DATABASE_URL=<demo> E2E_EMAIL=… E2E_PASSWORD=… npx tsx ../../tools/check-item-variants.ts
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

  // ── The master ──
  const master = await call('GET', '/masters/parameters')
  const colour = master.body?.data?.find((p: any) => p.code === 'COLOUR')
  const size = master.body?.data?.find((p: any) => p.code === 'SIZE')
  check('the Parameter Master opens with Colour and Size', okay(master) && !!colour && !!size, master.status)
  const addValue = async (p: any, name: string, code: string) => (await call('POST', `/masters/parameters/${p.id}/values`, { name, code })).body?.data
  const c1 = await addValue(colour, `ZZTEST Teal ${run}`, `ZT${run}`)
  const c2 = await addValue(colour, `ZZTEST Rust ${run}`, `ZR${run}`)
  const s1 = await addValue(size, `ZZTEST 18L ${run}`, `Z18${run}`)
  const s2 = await addValue(size, `ZZTEST 24L ${run}`, `Z24${run}`)
  check('values are added to Colour and Size', !!(c1?.id && c2?.id && s1?.id && s2?.id))
  const dup = await call('POST', `/masters/parameters/${colour.id}/values`, { name: `zztest teal ${run}`, code: 'NEW1' })
  check('a value with a name already there is refused', dup.status === 409, dup.status)

  // ── Buttons & Fasteners, in Colour and Size ──
  // The demo's own sub-category, not one made here: a category with test items in it can never be
  // deleted again, and an extra one would sit among the real ones on every list.
  const cat = await prisma.itemCategory.findFirst({ where: { name: 'Buttons & Fasteners', isActive: true, parentId: { not: null } }, select: { id: true } })
  if (!cat) throw new Error('No Buttons & Fasteners sub-category on the demo')
  const setParams = await call('PATCH', `/masters/item-categories/${cat.id}/parameters`, { parameterIds: [colour.id, size.id] })
  check('a category is given Colour and Size', okay(setParams) && setParams.body?.data?.effective?.length === 2, setParams.body)
  const uom = await prisma.uOM.findFirst({ where: { symbol: { in: ['pcs', 'PCS', 'Pcs'] } }, select: { id: true } })
  const parentRes = await call('POST', '/masters/items', { name: `ZZTEST Button ${run}`, uomId: uom!.id, categoryId: cat.id, standardRate: 2.5 })
  const parent = parentRes.body?.data
  check('the parent item is made', okay(parentRes) && !!parent?.id, parentRes.body?.message)

  // ── Variants ──
  const made = await call('POST', `/masters/items/${parent.id}/variants`, { values: { [colour.id]: [c1.id, c2.id], [size.id]: [s1.id, s2.id] } })
  const variants = made.body?.data?.variants ?? []
  check('2 colours × 2 sizes make 4 variants', made.status === 201 && made.body?.data?.made?.length === 4 && variants.length === 4, made.body?.message)
  const teal18 = variants.find((v: any) => v.code === `${parent.code}/ZT${run}-Z18${run}`)
  check('each is coded parent/colour-size', !!teal18, variants.map((v: any) => v.code))
  check('each carries its colour and size', teal18?.color === c1.name && teal18?.size === s1.name, [teal18?.color, teal18?.size])
  const again = await call('POST', `/masters/items/${parent.id}/variants`, { values: { [colour.id]: [c1.id, c2.id], [size.id]: [s1.id] } })
  check('asking again makes none twice', okay(again) && again.body?.data?.made?.length === 0 && again.body?.data?.already?.length === 2, again.body?.message)
  const crossed = await call('POST', `/masters/items/${parent.id}/variants`, { values: { [colour.id]: [s1.id], [size.id]: [s1.id] } })
  check('a size ticked as a colour is refused', crossed.status === 400, crossed.body?.message)
  const leftOut = await call('POST', `/masters/items/${parent.id}/variants`, { values: { [colour.id]: [c1.id] } })
  check('leaving out a parameter its variants have is refused', leftOut.status === 400, leftOut.body?.message)
  const ofVariant = await call('POST', `/masters/items/${teal18.id}/variants`, { values: { [colour.id]: [c2.id], [size.id]: [s2.id] } })
  check('a variant cannot have variants of its own', ofVariant.status === 400, ofVariant.body?.message)

  // ── Stock: never on the parent, kept per variant ──
  const store = await prisma.warehouse.findFirst({ where: { isActive: true, kind: 'GENERAL', purpose: 'GENERAL', departmentId: null, name: { startsWith: 'ZZTEST' } }, select: { id: true } })
  const stockIn = async (itemId: string, qty: number) => {
    const s = await call('POST', '/inventory/stock-in', { warehouseId: store!.id, source: 'OTHER', notes: `ZZTEST variants ${run}`, lines: [{ itemId, qty, unitRate: 2.5 }] })
    if (!okay(s)) return s
    return call('POST', `/inventory/adjustments/${s.body.data.id}/approve`, {})
  }
  const onParent = await stockIn(parent.id, 10)
  check('stock is refused on the parent', !okay(onParent) && /variant/i.test(onParent.body?.message ?? ''), [onParent.status, onParent.body?.message])
  const onVariant = await stockIn(teal18.id, 12)
  check('stock is taken on a variant', okay(onVariant), onVariant.body?.message)
  const after = await call('GET', `/masters/items/${parent.id}/variants`)
  const held = (after.body?.data?.variants ?? []).find((v: any) => v.id === teal18.id)?.onHand
  const others = (after.body?.data?.variants ?? []).filter((v: any) => v.id !== teal18.id).reduce((t: number, v: any) => t + v.onHand, 0)
  check('…and kept on that variant alone', held === 12 && others === 0, [held, others])

  // ── Pickers ──
  const listed = await call('GET', `/masters/items?stockable=true&q=${encodeURIComponent(`ZZTEST Button ${run}`)}&limit=50`)
  const ids = (listed.body?.data ?? []).map((i: any) => i.id)
  check('a stockable picker lists the variants, not the parent', ids.length === 4 && !ids.includes(parent.id), ids.length)
  const folded = await call('GET', `/masters/items?variants=false&q=${encodeURIComponent(`ZZTEST Button ${run}`)}&limit=50`)
  check('the items list can fold variants under their parent', (folded.body?.data ?? []).length === 1 && folded.body.data[0]._count?.variants === 4, (folded.body?.data ?? []).length)

  // ── Orders: bought by colour and size, never as the parent ──
  const supplier = ((await call('GET', '/masters/suppliers?limit=50')).body?.data ?? []).find((s: any) => !/vhagar/i.test(s.name) && s.gstin)
  const poParent = await call('POST', '/purchase/orders', { supplierId: supplier.id, lines: [{ itemId: parent.id, qty: 10, unitRate: 2.5, gstRate: 5 }] })
  const poVariant = await call('POST', '/purchase/orders', { supplierId: supplier.id, lines: [{ itemId: teal18.id, qty: 10, unitRate: 2.5, gstRate: 5 }] })
  check('a purchase order on the parent is refused', poParent.status === 400 && poParent.body?.code === 'PICK_A_VARIANT', [poParent.status, poParent.body?.message])
  check('…and taken on a variant', poVariant.status === 201, poVariant.body?.message)
  for (const id of [poParent.body?.data?.id, poVariant.body?.data?.id]) {
    if (!id) continue
    await call('DELETE', `/purchase/orders/${id}`)
    await call('DELETE', `/purchase/recycle-bin/${id}`)
  }

  // ── Names follow ──
  const renamed = await call('PATCH', `/masters/items/${parent.id}`, { name: `ZZTEST Button ${run} 4-hole` })
  const names = await prisma.item.findMany({ where: { parentItemId: parent.id }, select: { name: true } })
  check('a parent renamed renames its variants', okay(renamed) && names.every((n) => n.name === `ZZTEST Button ${run} 4-hole`), renamed.body?.message)
  const valueRenamed = await call('PATCH', `/masters/parameter-values/${c1.id}`, { name: `ZZTEST Teal Blue ${run}` })
  const tealNow = await prisma.item.findUnique({ where: { id: teal18.id }, select: { color: true, code: true } })
  check('a colour renamed shows on its variants; their codes stay', okay(valueRenamed) && tealNow?.color === `ZZTEST Teal Blue ${run}` && tealNow?.code === teal18.code, tealNow)
  const variantEdit = await call('PATCH', `/masters/items/${teal18.id}`, { standardRate: 3 })
  const tealAfterEdit = await prisma.item.findUnique({ where: { id: teal18.id }, select: { color: true, size: true } })
  check('editing a variant keeps its colour and size', okay(variantEdit) && tealAfterEdit?.color === `ZZTEST Teal Blue ${run}` && tealAfterEdit?.size === s1.name, [variantEdit.body?.message, tealAfterEdit])

  // ── Protections ──
  const strip = await call('PATCH', `/masters/item-categories/${cat.id}/parameters`, { parameterIds: [colour.id] })
  check("a category's parameter its variants use cannot be taken away", strip.status === 409, strip.body?.message)
  const usedValue = await call('DELETE', `/masters/parameter-values/${c1.id}`)
  check('a value on variants is kept (switch it off instead)', usedValue.status === 409, usedValue.body?.message)
  const plainRes = await call('POST', '/masters/items', { name: `ZZTEST Plain Button ${run}`, uomId: uom!.id, categoryId: cat.id })
  await stockIn(plainRes.body?.data?.id, 5)
  const late = await call('POST', `/masters/items/${plainRes.body?.data?.id}/variants`, { values: { [colour.id]: [c2.id], [size.id]: [s2.id] } })
  check('an item that already has stock cannot become a parent', late.status === 409, late.body?.message)

  // Its values and items switched off, so the demo's lists stay readable; the variants keep their history.
  for (const v of [c1, c2, s1, s2]) await call('PATCH', `/masters/parameter-values/${v.id}`, { isActive: false })
  for (const id of [parent.id, plainRes.body?.data?.id, ...variants.map((v: any) => v.id)]) if (id) await call('PATCH', `/masters/items/${id}`, { isActive: false })

  console.log(`\n${pass} passed, ${fail} failed — ZZTEST data stays on the demo, switched off (run ${run})`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => {
    console.error(String(e?.message ?? e).replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'))
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
