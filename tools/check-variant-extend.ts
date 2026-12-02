/**
 * A colour added to an item made by size only, and a variant deleted (2 Dec
 * 2026, the owner: BUT-001 had 14L and 18L and no way to add colours; "give
 * delete option also"). On the demo database only, through the API, with
 * ZZTEST data:
 *   - an item made by size only refuses a colour, as before, without `extend`;
 *   - with `extend` (the colour its variants are) its two variants are given
 *     it — same records, codes made again (P/Z18 → P/ZW-Z18), colour copied,
 *     key and parameter rows updated, an audit row each — and new colour ×
 *     size cells are made beside them, in one save;
 *   - extending twice, a value of another parameter, or a combination still
 *     missing a size is refused, and nothing changes;
 *   - the same from Edit Item (`variantExtend` with `variantCombinations`),
 *     a refused one leaving the edit unsaved;
 *   - Delete removes a variant never used, with an audit row; one with stock
 *     is refused and stays; one of another parent is refused.
 *
 * From apps/api, with the branch API running on the demo:
 *   DATABASE_URL=<demo> E2E_API=http://localhost:5108/api E2E_EMAIL=… E2E_PASSWORD=… npx tsx ../../tools/check-variant-extend.ts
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

  const master = (await call('GET', '/masters/parameters')).body?.data ?? []
  const colour = master.find((p: any) => p.code === 'COLOUR')
  const size = master.find((p: any) => p.code === 'SIZE')
  const addValue = async (p: any, name: string, code: string) => (await call('POST', `/masters/parameters/${p.id}/values`, { name, code })).body?.data
  const wh = await addValue(colour, `ZZTEST White ${run}`, `ZW${run}`)
  const bk = await addValue(colour, `ZZTEST Black ${run}`, `ZB${run}`)
  const s14 = await addValue(size, `ZZTEST 14L ${run}`, `Z14${run}`)
  const s18 = await addValue(size, `ZZTEST 18L ${run}`, `Z18${run}`)
  check('set-up: ZZTEST colours and sizes in the master', [wh, bk, s14, s18].every((v) => v?.id))
  const cell = (c: any, s: any) => ({ [colour.id]: c.id, [size.id]: s.id })

  const cat = await prisma.itemCategory.findFirst({ where: { name: 'Buttons & Fasteners', isActive: true, parentId: { not: null } }, select: { id: true } })
  if (!cat) throw new Error('No Buttons & Fasteners sub-category on the demo')
  const uom = await prisma.uOM.findFirst({ where: { symbol: { in: ['pcs', 'PCS', 'Pcs'] } }, select: { id: true } })
  const kids = (parentId: string) =>
    prisma.item.findMany({
      where: { parentItemId: parentId },
      orderBy: { code: 'asc' },
      select: { id: true, code: true, color: true, size: true, isActive: true, variantKey: true, parameterValues: { select: { parameterId: true, valueId: true } } },
    })
  /** A button made by size only, as BUT-001 was: 14L and 18L, no colour. */
  const bySizeOnly = async (name: string) => {
    const r = await call('POST', '/masters/items', { name, uomId: uom!.id, categoryId: cat.id, variantValues: { [size.id]: [s14.id, s18.id] } })
    return r.body?.data
  }

  // ── 1. Made by size only ──
  const parent = await bySizeOnly(`ZZTEST Size-only Button ${run}`)
  const before = parent?.id ? await kids(parent.id) : []
  check('1. a button made by size only has 2 variants, no colour', before.length === 2 && before.every((v) => v.parameterValues.length === 1 && !v.color), before)
  const p = parent.code
  check(`   …coded ${p}/${s14.code} and ${p}/${s18.code}`, before.map((v) => v.code).sort().join() === [`${p}/${s14.code}`, `${p}/${s18.code}`].sort().join(), before.map((v) => v.code))
  const plain = await call('POST', `/masters/items/${parent.id}/variants`, { combinations: [cell(bk, s14)] })
  check('   a colour without `extend` is still refused (PARAMETER_NOT_USED)', plain.status === 400 && plain.body?.code === 'PARAMETER_NOT_USED', [plain.status, plain.body])

  // ── 2. Refusals leave it as it was ──
  const wrong = await call('POST', `/masters/items/${parent.id}/variants`, { extend: { [colour.id]: s14.id } })
  check('2. extend with a size as the colour is refused', wrong.status === 400 && wrong.body?.code === 'BAD_VALUE', [wrong.status, wrong.body])
  const sizeAgain = await call('POST', `/masters/items/${parent.id}/variants`, { extend: { [size.id]: s14.id } })
  check('   extend with size (which they have) is refused', sizeAgain.status === 400 && sizeAgain.body?.code === 'PARAMETER_ALREADY_USED', [sizeAgain.status, sizeAgain.body])
  const gap = await call('POST', `/masters/items/${parent.id}/variants`, { extend: { [colour.id]: wh.id }, combinations: [{ [colour.id]: bk.id }] })
  const afterGap = await kids(parent.id)
  check('   extend with a cell missing its size is refused, all of it', gap.status === 400 && gap.body?.code === 'INCOMPLETE_COMBINATION', [gap.status, gap.body])
  check('   …and nothing changed (no colour given, codes as they were)', JSON.stringify(afterGap) === JSON.stringify(before), afterGap)

  // ── 3. The colour given, and new colours beside it, in one save ──
  const ext = await call('POST', `/masters/items/${parent.id}/variants`, { extend: { [colour.id]: wh.id }, combinations: [cell(bk, s14), cell(bk, s18)] })
  const after = await kids(parent.id)
  check('3. White given and Black 14L, Black 18L made in one save', okay(ext) && after.length === 4, [ext.status, ext.body?.message, after.map((v) => v.code)])
  check('   …said in its message', /2 variants given/.test(ext.body?.message ?? '') && /2 variants made/.test(ext.body?.message ?? ''), ext.body?.message)
  for (const old of before) {
    const now = after.find((v) => v.id === old.id)
    const s = old.size === s14.name ? s14 : s18
    check(`   ${old.code} → ${p}/${wh.code}-${s.code}: same record, colour White`, now?.code === `${p}/${wh.code}-${s.code}` && now?.color === wh.name && now?.size === s.name, now)
    check('   …its key and its two parameter rows', now?.variantKey === [wh.id, s.id].sort().join('+') && now?.parameterValues.length === 2, now)
  }
  const audits = await prisma.auditLog.count({ where: { entityType: 'Item', action: 'UPDATE', entityId: { in: before.map((v) => v.id) } } })
  check('   …an audit row each for the code change', audits >= 2, audits)
  const shown = (await call('GET', `/masters/items/${parent.id}/variants`)).body?.data
  check('   the window now reads them by colour and size', shown?.variants?.every((v: any) => v.values[colour.id] && v.values[size.id]), shown?.variants)
  const twice = await call('POST', `/masters/items/${parent.id}/variants`, { extend: { [colour.id]: bk.id } })
  check('   extending again is refused (they have a colour now)', twice.status === 400 && twice.body?.code === 'PARAMETER_ALREADY_USED', [twice.status, twice.body])

  // ── 4. The same from Edit Item ──
  const second = await bySizeOnly(`ZZTEST Size-only Edit ${run}`)
  const before2 = await kids(second.id)
  const badEdit = await call('PATCH', `/masters/items/${second.id}`, { description: 'should not save', variantExtend: { [colour.id]: wh.id }, variantCombinations: [{ [size.id]: s14.id }] })
  const still = await prisma.item.findUnique({ where: { id: second.id }, select: { description: true } })
  check('4. Edit with the colour and a cell missing its colour is refused', badEdit.status === 400, [badEdit.status, badEdit.body])
  check('   …the edit not saved, its variants as they were', still?.description !== 'should not save' && JSON.stringify(await kids(second.id)) === JSON.stringify(before2))
  const goodEdit = await call('PATCH', `/masters/items/${second.id}`, { variantExtend: { [colour.id]: bk.id }, variantCombinations: [cell(wh, s18)] })
  const after2 = await kids(second.id)
  check('   Edit with Black for them and White 18L: 3 variants, the 2 old ones Black', okay(goodEdit) && after2.length === 3 && after2.filter((v) => v.color === bk.name).length === 2, [goodEdit.status, goodEdit.body?.message, after2.map((v) => v.code)])

  // ── 5. Delete ──
  const toGo = after2.find((v) => v.color === wh.name)!
  const del = await call('DELETE', `/masters/items/${second.id}/variants/${toGo.id}`)
  const gone = await prisma.item.findUnique({ where: { id: toGo.id } })
  check('5. a variant never used is deleted', okay(del) && !gone && (await kids(second.id)).length === 2, [del.status, del.body])
  const delAudit = await prisma.auditLog.count({ where: { entityType: 'Item', action: 'DELETE', entityId: toGo.id } })
  check('   …with an audit row', delAudit === 1, delAudit)
  const notMine = await call('DELETE', `/masters/items/${second.id}/variants/${after[0].id}`)
  check('   another parent’s variant is refused', notMine.status === 404 && !!(await prisma.item.findUnique({ where: { id: after[0].id } })), [notMine.status, notMine.body])
  const used = await prisma.stockLedger.findFirst({ where: { item: { parentItemId: { not: null } } }, select: { itemId: true, item: { select: { parentItemId: true, code: true } } } })
  if (used) {
    const refused = await call('DELETE', `/masters/items/${used.item.parentItemId}/variants/${used.itemId}`)
    check(`   ${used.item.code}, which has stock, is refused and stays`, refused.status === 409 && refused.body?.code === 'VARIANT_IN_USE' && !!(await prisma.item.findUnique({ where: { id: used.itemId } })), [refused.status, refused.body])
  } else {
    check('   (no variant with stock on the demo to try)', true)
  }

  // Switched off, so the demo's lists stay readable.
  for (const id of [parent.id, second.id]) {
    for (const v of await kids(id)) if (v.isActive) await call('PATCH', `/masters/items/${v.id}`, { isActive: false })
    await call('PATCH', `/masters/items/${id}`, { isActive: false })
  }
  for (const v of [wh, bk, s14, s18]) if (v?.id) await call('PATCH', `/masters/parameter-values/${v.id}`, { isActive: false })

  console.log(`\n${pass} passed, ${fail} failed — ZZTEST data stays on the demo, switched off (run ${run})`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => {
    console.error(String(e?.message ?? e).replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'))
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
