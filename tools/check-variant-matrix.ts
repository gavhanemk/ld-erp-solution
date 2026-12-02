/**
 * The colour × size matrix (2 Dec 2026): variants made from explicit
 * combinations, exactly the cells ticked, on the demo database only, through
 * the API, with ZZTEST data:
 *   - a new button with Black 18L and Navy 24L ticked makes exactly those two,
 *     coded parent/colour-size, each with its colour, size and parameter rows;
 *   - Navy 18L added later on its Edit makes the third; the first two are
 *     left exactly as they were;
 *   - an existing combination sent again makes nothing twice, the same cell
 *     twice in one request is made once;
 *   - an incomplete combination (a colour with no size) is refused, on the
 *     Variants window's call, on Edit (the edit not saved) and on a new item
 *     (no item left behind); a value of another parameter, a parameter its
 *     category hasn't — refused;
 *   - a new colour added to the master with no cell ticked makes nothing;
 *   - a switched-off variant stays, its stock and history untouched, when new
 *     combinations are added; a colour switched off in the master since is
 *     still taken for a parent that has it, refused for one that doesn't;
 *   - every cell sent ("Select all combinations") makes the full set, the same
 *     set the cartesian `variantValues` make, which still work.
 *
 * From apps/api, with the demo API running:
 *   DATABASE_URL=<demo> E2E_EMAIL=… E2E_PASSWORD=… npx tsx ../../tools/check-variant-matrix.ts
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
  const run = randomUUID().slice(0, 4).toUpperCase().replace(/[^A-Z0-9]/g, 'X')

  // ── ZZTEST colours and sizes in the master ──
  const master = (await call('GET', '/masters/parameters')).body?.data ?? []
  const colour = master.find((p: any) => p.code === 'COLOUR')
  const size = master.find((p: any) => p.code === 'SIZE')
  const addValue = async (p: any, name: string, code: string) => (await call('POST', `/masters/parameters/${p.id}/values`, { name, code })).body?.data
  const bk = await addValue(colour, `ZZTEST Black ${run}`, `ZB${run}`)
  const nv = await addValue(colour, `ZZTEST Navy ${run}`, `ZN${run}`)
  const wh = await addValue(colour, `ZZTEST White ${run}`, `ZW${run}`)
  const s18 = await addValue(size, `ZZTEST 18L ${run}`, `Z18${run}`)
  const s24 = await addValue(size, `ZZTEST 24L ${run}`, `Z24${run}`)
  const s32 = await addValue(size, `ZZTEST 32L ${run}`, `Z32${run}`)
  check('set-up: ZZTEST colours and sizes in the master', [bk, nv, wh, s18, s24, s32].every((v) => v?.id))
  const cell = (c: any, s: any) => ({ [colour.id]: c.id, [size.id]: s.id })

  // The demo's own Buttons & Fasteners: Colour and Size.
  const cat = await prisma.itemCategory.findFirst({ where: { name: 'Buttons & Fasteners', isActive: true, parentId: { not: null } }, select: { id: true } })
  if (!cat) throw new Error('No Buttons & Fasteners sub-category on the demo')
  const effective = (await call('GET', `/masters/item-categories/${cat.id}/parameters`)).body?.data?.effective ?? []
  check('set-up: Buttons & Fasteners comes in Colour and Size', effective.map((p: any) => p.code).join() === 'COLOUR,SIZE', effective.map((p: any) => p.code))
  const uom = await prisma.uOM.findFirst({ where: { symbol: { in: ['pcs', 'PCS', 'Pcs'] } }, select: { id: true } })
  const kids = (parentId: string) =>
    prisma.item.findMany({
      where: { parentItemId: parentId },
      orderBy: { code: 'asc' },
      select: { id: true, code: true, color: true, size: true, isActive: true, updatedAt: true, variantKey: true, parameterValues: { select: { parameterId: true, valueId: true } } },
    })

  // ── 1. A new item with two cells ticked: exactly those two ──
  const made = await call('POST', '/masters/items', {
    name: `ZZTEST Matrix Button ${run}`,
    uomId: uom!.id,
    categoryId: cat.id,
    standardRate: 2,
    variantCombinations: [cell(bk, s18), cell(nv, s24)],
  })
  const parent = made.body?.data
  let vs = parent?.id ? await kids(parent.id) : []
  check('1. a new item with Black 18L and Navy 24L ticked is saved', made.status === 201 && !!parent?.id, [made.status, made.body?.message])
  check('   …with exactly 2 variants (no Black 24L, no Navy 18L)', vs.length === 2, vs.map((v) => v.code))
  const bk18 = vs.find((v) => v.code === `${parent.code}/${bk.code}-${s18.code}`)
  const nv24 = vs.find((v) => v.code === `${parent.code}/${nv.code}-${s24.code}`)
  check(`   …coded ${parent?.code}/${bk.code}-${s18.code} and ${parent?.code}/${nv.code}-${s24.code}`, !!bk18 && !!nv24, vs.map((v) => v.code))
  check('   …each with its colour and size', bk18?.color === bk.name && bk18?.size === s18.name && nv24?.color === nv.name && nv24?.size === s24.name, [bk18, nv24])
  const rowsOk = (v: any, c: any, s: any) =>
    v?.parameterValues.length === 2 &&
    v.parameterValues.some((x: any) => x.parameterId === colour.id && x.valueId === c.id) &&
    v.parameterValues.some((x: any) => x.parameterId === size.id && x.valueId === s.id) &&
    v.variantKey === [c.id, s.id].sort().join('+')
  check('   …each with its two parameter rows and its key', rowsOk(bk18, bk, s18) && rowsOk(nv24, nv, s24), [bk18?.parameterValues, nv24?.parameterValues])
  check('   …and the parent keeps no colour or size of its own', parent?.color == null && parent?.size == null, [parent?.color, parent?.size])
  const audited = await prisma.auditLog.count({ where: { entityType: 'Item', action: 'CREATE', entityId: { in: vs.map((v) => v.id) } } })
  check('   …each variant with its own audit row', audited === 2, audited)

  // ── 2. Navy 18L added later, on its Edit: the third, the others untouched ──
  await new Promise((r) => setTimeout(r, 50))
  const later = await call('PATCH', `/masters/items/${parent.id}`, { variantCombinations: [cell(nv, s18)] })
  const after2 = await kids(parent.id)
  const nv18 = after2.find((v) => v.code === `${parent.code}/${nv.code}-${s18.code}`)
  check('2. Navy 18L ticked on its Edit makes the third', okay(later) && after2.length === 3 && !!nv18 && nv18.color === nv.name && nv18.size === s18.name, [later.status, later.body?.message, after2.map((v) => v.code)])
  const same = (a: any, b: any) => a && b && a.id === b.id && a.code === b.code && a.isActive === b.isActive && a.updatedAt.getTime() === b.updatedAt.getTime()
  check('   …the first two untouched (same ids, codes, last changed)', same(after2.find((v) => v.id === bk18?.id), bk18) && same(after2.find((v) => v.id === nv24?.id), nv24))

  // ── 3. Never twice ──
  const again = await call('POST', `/masters/items/${parent.id}/variants`, { combinations: [cell(bk, s18)] })
  check('3. Black 18L sent again: nothing made, "already there"', okay(again) && again.body?.data?.made?.length === 0 && again.body?.data?.already?.length === 1 && (await kids(parent.id)).length === 3, [again.status, again.body?.message])
  const twice = await call('POST', `/masters/items/${parent.id}/variants`, { combinations: [cell(bk, s24), cell(bk, s24)] })
  const after3 = await kids(parent.id)
  check('   the same cell twice in one request is made once', twice.status === 201 && twice.body?.data?.made?.length === 1 && after3.length === 4, [twice.status, twice.body?.message, after3.map((v) => v.code)])
  const dupKeys = after3.length - new Set(after3.map((v) => v.variantKey)).size
  check('   no two variants of the parent share a combination', dupKeys === 0, dupKeys)

  // ── 4. Incomplete and wrong combinations: refused ──
  const half = await call('POST', `/masters/items/${parent.id}/variants`, { combinations: [{ [colour.id]: wh.id }] })
  check(`4. a colour with no size refused (${half.status} "${half.body?.message}")`, half.status === 400 && half.body?.code === 'INCOMPLETE_COMBINATION', half.body)
  const descBefore = (await prisma.item.findUnique({ where: { id: parent.id }, select: { description: true, updatedAt: true } }))!
  const halfEdit = await call('PATCH', `/masters/items/${parent.id}`, { description: 'should not save', variantCombinations: [cell(wh, s32), { [colour.id]: wh.id }] })
  const descAfter = (await prisma.item.findUnique({ where: { id: parent.id }, select: { description: true, updatedAt: true } }))!
  check(
    '   …on Edit: refused before saving, the edit not made, nothing made',
    halfEdit.status === 400 && halfEdit.body?.code === 'INCOMPLETE_COMBINATION' && descAfter.description === descBefore.description && descAfter.updatedAt.getTime() === descBefore.updatedAt.getTime() && (await kids(parent.id)).length === 4,
    [halfEdit.status, halfEdit.body?.message, descAfter.description],
  )
  const halfNew = await call('POST', '/masters/items', { name: `ZZTEST Matrix Half ${run}`, uomId: uom!.id, categoryId: cat.id, variantCombinations: [{ [colour.id]: bk.id }] })
  const halfLeft = await prisma.item.count({ where: { name: `ZZTEST Matrix Half ${run}` } })
  check(`   …on a new item: refused, no item left behind (${halfNew.status} "${halfNew.body?.message}")`, halfNew.status === 400 && halfNew.body?.code === 'INCOMPLETE_COMBINATION' && halfLeft === 0, [halfNew.status, halfLeft])
  const crossed = await call('POST', `/masters/items/${parent.id}/variants`, { combinations: [{ [colour.id]: s18.id, [size.id]: s24.id }] })
  check('   a size sent as the colour: refused', crossed.status === 400 && crossed.body?.code === 'BAD_VALUE', crossed.body)
  const stranger = await call('POST', `/masters/items/${parent.id}/variants`, { combinations: [{ ...cell(wh, s18), notAParameter: bk.id }] })
  check('   a parameter its category does not have: refused', stranger.status === 400 && stranger.body?.code === 'PARAMETER_NOT_ON_CATEGORY', stranger.body)
  check('   …and still 4 variants after all of those', (await kids(parent.id)).length === 4)

  // ── 5. A new colour in the master, no cell ticked: nothing made ──
  const teal = await addValue(colour, `ZZTEST Teal ${run}`, `ZT${run}`)
  const plainEdit = await call('PATCH', `/masters/items/${parent.id}`, { description: `ZZTEST matrix ${run}`, variantCombinations: [] })
  const emptyCall = await call('POST', `/masters/items/${parent.id}/variants`, { combinations: [] })
  const after5 = await kids(parent.id)
  check('5. a new colour (Teal) in the master with no cell ticked: the edit saves, nothing made', okay(plainEdit) && after5.length === 4 && !after5.some((v) => v.color === teal?.name), [plainEdit.status, after5.length])
  check(`   an empty Make is refused in words (${emptyCall.status} "${emptyCall.body?.message}")`, emptyCall.status === 400 && (await kids(parent.id)).length === 4, emptyCall.body)

  // ── 6. A switched-off variant keeps its stock and history ──
  const store = await prisma.warehouse.findFirst({ where: { isActive: true, kind: 'GENERAL', purpose: 'GENERAL', departmentId: null, name: { startsWith: 'ZZTEST' } }, select: { id: true } })
  const s = await call('POST', '/inventory/stock-in', { warehouseId: store!.id, source: 'OTHER', notes: `ZZTEST matrix ${run}`, lines: [{ itemId: bk18!.id, qty: 12, unitRate: 2 }] })
  const ap = okay(s) ? await call('POST', `/inventory/adjustments/${s.body.data.id}/approve`, {}) : s
  const ledgerBefore = await prisma.stockLedger.count({ where: { itemId: bk18!.id } })
  check('6. stock taken on Black 18L', okay(ap) && ledgerBefore > 0, [ap.status, ap.body?.message, ledgerBefore])
  const off = await call('PATCH', `/masters/items/${bk18!.id}`, { isActive: false })
  const more = await call('POST', `/masters/items/${parent.id}/variants`, { combinations: [cell(teal, s32), cell(wh, s32)] })
  const after6 = await kids(parent.id)
  const bkNow = after6.find((v) => v.id === bk18!.id)
  const ledgerAfter = await prisma.stockLedger.count({ where: { itemId: bk18!.id } })
  const window6 = (await call('GET', `/masters/items/${parent.id}/variants`)).body?.data?.variants ?? []
  check('   switched off, then 2 new cells made: 6 variants', okay(off) && more.status === 201 && more.body?.data?.made?.length === 2 && after6.length === 6, [off.status, more.status, more.body?.message, after6.length])
  check('   …Black 18L still there, switched off, its code unchanged', bkNow?.isActive === false && bkNow?.code === bk18!.code, bkNow)
  check(`   …its stock ledger rows untouched (${ledgerBefore} → ${ledgerAfter}), 12 still on hand`, ledgerAfter === ledgerBefore && window6.find((v: any) => v.id === bk18!.id)?.onHand === 12, [ledgerBefore, ledgerAfter, window6.find((v: any) => v.id === bk18!.id)])
  // A colour switched off in the master since: fine for a parent that has it, not for one that doesn't.
  await call('PATCH', `/masters/parameter-values/${nv.id}`, { isActive: false })
  const heldOff = await call('POST', `/masters/items/${parent.id}/variants`, { combinations: [cell(nv, s32)] })
  check('   Navy switched off in the master: Navy 32L still made for the parent that has Navy', heldOff.status === 201 && heldOff.body?.data?.made?.length === 1, [heldOff.status, heldOff.body?.message])
  const notHeld = await call('POST', '/masters/items', { name: `ZZTEST Matrix Off ${run}`, uomId: uom!.id, categoryId: cat.id, variantCombinations: [cell(nv, s18)] })
  check('   …and refused for a new item that has none', notHeld.status === 400 && notHeld.body?.code === 'BAD_VALUE' && (await prisma.item.count({ where: { name: `ZZTEST Matrix Off ${run}` } })) === 0, [notHeld.status, notHeld.body?.message])
  await call('PATCH', `/masters/parameter-values/${nv.id}`, { isActive: true })

  // ── 7. Every cell (Select all) = the full set, the same as the cartesian variantValues ──
  const colours = [bk, wh, teal]
  const sizes = [s18, s24, s32]
  const every = colours.flatMap((c) => sizes.map((z) => cell(c, z)))
  const all = await call('POST', '/masters/items', { name: `ZZTEST Matrix All ${run}`, uomId: uom!.id, categoryId: cat.id, variantCombinations: every })
  const allKids = all.body?.data?.id ? await kids(all.body.data.id) : []
  check('7. every cell of 3 colours × 3 sizes sent: 9 variants', all.status === 201 && allKids.length === 9, [all.status, all.body?.message, allKids.length])
  const cart = await call('POST', '/masters/items', {
    name: `ZZTEST Matrix Cartesian ${run}`,
    uomId: uom!.id,
    categoryId: cat.id,
    variantValues: { [colour.id]: colours.map((c) => c.id), [size.id]: sizes.map((z) => z.id) },
  })
  const cartKids = cart.body?.data?.id ? await kids(cart.body.data.id) : []
  const suffix = (rows: any[], code: string) => rows.map((v) => v.code.slice(code.length)).sort().join()
  check('   cartesian variantValues still work: the same 9', cart.status === 201 && cartKids.length === 9 && suffix(allKids, all.body.data.code) === suffix(cartKids, cart.body.data.code), [cart.status, cartKids.length])
  const tickedMore = await call('POST', `/masters/items/${parent.id}/variants`, { values: { [colour.id]: [wh.id], [size.id]: [s18.id, s24.id] } })
  check('   the Variants window call with values (cartesian) still works: White 18L, White 24L made', tickedMore.status === 201 && tickedMore.body?.data?.made?.length === 2, [tickedMore.status, tickedMore.body?.message])

  // ── Never removed: everything made is still there ──
  const final = await kids(parent.id)
  check(`never removed: the parent has all ${final.length} it was given (9), none gone`, final.length === 9 && [bk18, nv24, nv18].every((v) => final.some((f) => f.id === v?.id)), final.map((v) => v.code))

  // Switched off, so the demo's lists stay readable; the variants keep their history.
  for (const id of [parent.id, all.body?.data?.id, cart.body?.data?.id]) {
    if (!id) continue
    for (const v of await kids(id)) if (v.isActive) await call('PATCH', `/masters/items/${v.id}`, { isActive: false })
    await call('PATCH', `/masters/items/${id}`, { isActive: false })
  }
  for (const v of [bk, nv, wh, teal, s18, s24, s32]) if (v?.id) await call('PATCH', `/masters/parameter-values/${v.id}`, { isActive: false })

  console.log(`\n${pass} passed, ${fail} failed — ZZTEST data stays on the demo, switched off (run ${run})`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => {
    console.error(String(e?.message ?? e).replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'))
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
