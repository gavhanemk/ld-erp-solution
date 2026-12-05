/**
 * Wash care as a master (5 Dec 2026), on the demo database only, through the
 * API, with ZZTEST data:
 *   - The list: Masters → Dropdown Lists → Wash care, each with a symbol or
 *     none; an unknown symbol and a duplicate name (other capitals, extra
 *     spaces) refused.
 *   - On a style, changing an option, and the tag print data: each wash care
 *     with its symbol (one ZZTEST garment is made for it, the demo has none).
 *   - Renaming one that 50,000 styles have, within the transaction's time.
 * What it made is removed at the end, and any style it changed is put back.
 *
 * From apps/api, with the demo API running:
 *   DATABASE_URL=<demo> E2E_API=<demo api>/api E2E_EMAIL=… E2E_PASSWORD=… npx tsx ../../tools/check-wash-care.ts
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

/** What this run made, removed at the end; styles it changed, put back as they were. */
const made = { styles: [] as string[], values: [] as string[], item: '', mo: '', fgr: '', garment: '' }
const restore: Array<{ id: string; washCare: string[] }> = []
/** The codes of the many styles one run makes, removed by this prefix at the end. */
const manyPrefix = (run: string) => `ZZTEST-MANY-${run}-`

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

  const add = async (list: string, label: string, behavesAs?: string | null) => {
    const r = await call('POST', '/masters/dropdown-values', { list, label, ...(behavesAs !== undefined ? { behavesAs } : {}) })
    if (r.body?.data?.id) made.values.push(r.body.data.id)
    return r
  }

  try {
    // ── The list ──
    const wring = await add('WASH_CARE', `ZZTEST Do not wring ${run}`, 'NO_TUMBLE')
    check('a wash care is added with its symbol', okay(wring) && wring.body?.data?.behavesAs === 'NO_TUMBLE', [wring.status, wring.body?.message, wring.body?.data])
    const words = await add('WASH_CARE', `ZZTEST Inside out ${run}`, '')
    check('…and one with no symbol, kept as none', okay(words) && words.body?.data?.behavesAs === null, [words.status, words.body?.message, words.body?.data])
    const badSymbol = await add('WASH_CARE', `ZZTEST Bad symbol ${run}`, 'NOT_A_SYMBOL')
    check(
      'a symbol that is not in the set is refused, saying so on the Symbol box',
      badSymbol.status === 400 &&
        (badSymbol.body?.errors ?? []).some((e: any) => e.path?.includes('behavesAs') && /Pick one of the symbols/.test(e.message)),
      [badSymbol.status, badSymbol.body?.errors],
    )
    // Only the international set: "Do not wring" has no symbol there, so it prints as words.
    const wringSymbol = await add('WASH_CARE', `ZZTEST Wring symbol ${run}`, 'NO_WRING')
    check('…the American "Do not wring" symbol too', wringSymbol.status === 400, [wringSymbol.status, wringSymbol.body?.message])
    const dup = await add('WASH_CARE', `  zztest   DO NOT wring ${run.toLowerCase()} `, 'NO_TUMBLE')
    check('a duplicate name is refused, ignoring capitals and extra spaces', dup.status === 409 && dup.body?.code === 'DUPLICATE', [dup.status, dup.body?.message])
    const otherList = await add('FIT', `ZZTEST Do not wring ${run}`)
    check('…but the same word in another list is fine', okay(otherList), [otherList.status, otherList.body?.message])

    // ── On a style ──
    const A = wring.body?.data?.label as string
    const brand = await prisma.brand.findFirst({ where: { isActive: true, type: 'LD_COTTON_MILLS' }, select: { id: true } })
    if (!brand) throw new Error('No LD Cotton Mills brand on the demo')
    const newStyle = async (name: string, washCare: string[]) => {
      const r = await call('POST', '/masters/styles', { name: `ZZTEST ${name} ${run}`, brandId: brand.id, washCare })
      if (r.body?.data?.id) made.styles.push(r.body.data.id)
      return r
    }
    const st = await newStyle('Wash care style', [`zztest DO NOT wring ${run.toLowerCase()}`])
    check('a style is saved with a wash care in other capitals', okay(st), [st.status, st.body?.message])
    check("…kept in the list's spelling", JSON.stringify(st.body?.data?.washCare) === JSON.stringify([A]), st.body?.data?.washCare)
    const unknown = await newStyle('Unknown wash care', [`ZZTEST Never heard of ${run}`])
    check(
      'a wash care not in the list is refused, naming it',
      unknown.status === 400 && unknown.body?.code === 'NOT_IN_WASH_CARE' && (unknown.body?.message ?? '').includes(`ZZTEST Never heard of ${run}`),
      [unknown.status, unknown.body?.code, unknown.body?.message],
    )
    const twice = await newStyle('Wash care twice', [A, A.toUpperCase()])
    check('the same wash care twice is kept once', okay(twice) && JSON.stringify(twice.body?.data?.washCare) === JSON.stringify([A]), [twice.status, twice.body?.data?.washCare])

    const off = await call('PATCH', `/masters/dropdown-values/${wring.body.data.id}`, { isActive: false })
    check('a wash care can be switched off', okay(off), [off.status, off.body?.message])
    const keep = await call('PATCH', `/masters/styles/${st.body.data.id}`, { washCare: [A] })
    check('…a style that has it keeps it when saved', okay(keep) && JSON.stringify(keep.body?.data?.washCare) === JSON.stringify([A]), [keep.status, keep.body?.message, keep.body?.data?.washCare])
    const another = await newStyle('Switched off wash care', [A])
    check(
      '…another style cannot take it, saying it is switched off',
      another.status === 400 && another.body?.code === 'NOT_IN_WASH_CARE' && /switched off/.test(another.body?.message ?? ''),
      [another.status, another.body?.message],
    )
    await call('PATCH', `/masters/dropdown-values/${wring.body.data.id}`, { isActive: true })

    // A style saved before the list, still holding an old code.
    await prisma.style.update({ where: { id: st.body.data.id }, data: { washCare: ['WASH_30'] } })
    const oldCode = await call('PATCH', `/masters/styles/${st.body.data.id}`, { washCare: ['WASH_30'] })
    check(
      'a style with an old code (WASH_30) saves, as its name',
      okay(oldCode) && JSON.stringify(oldCode.body?.data?.washCare) === JSON.stringify(['Machine wash 30°']),
      [oldCode.status, oldCode.body?.message, oldCode.body?.data?.washCare],
    )

    // ── Changing an option ──
    const S = st.body.data
    await call('PATCH', `/masters/styles/${S.id}`, { washCare: [A] })
    const washOf = async (id: string) => (await prisma.style.findUnique({ where: { id }, select: { washCare: true } }))?.washCare
    const renamed = await call('PATCH', `/masters/dropdown-values/${wring.body.data.id}`, { label: `ZZTEST Never wring ${run}` })
    check('renaming a wash care works', okay(renamed) && renamed.body?.data?.label === `ZZTEST Never wring ${run}`, [renamed.status, renamed.body?.message])
    check('…its message names the style it is on', (renamed.body?.message ?? '').includes(S.code), renamed.body?.message)
    check('…and the style now has the new name', JSON.stringify(await washOf(S.id)) === JSON.stringify([`ZZTEST Never wring ${run}`]), await washOf(S.id))
    const audit = await prisma.auditLog.count({ where: { entityType: 'Style', entityId: `DROPDOWN-${wring.body.data.id}` } })
    check('…and the change to the styles is in the audit trail', audit >= 1, audit)
    const symbol = await call('PATCH', `/masters/dropdown-values/${wring.body.data.id}`, { behavesAs: 'NO_WASH' })
    check(
      'changing its symbol says which styles print the new one',
      okay(symbol) && /^Symbol changed\./.test(symbol.body?.message ?? '') && (symbol.body?.message ?? '').includes(S.code) && symbol.body?.data?.behavesAs === 'NO_WASH',
      [symbol.status, symbol.body?.message, symbol.body?.data?.behavesAs],
    )
    check('…and gives it as a notice for the screen', (symbol.body?.notice ?? '').includes(S.code) && symbol.body?.notice === symbol.body?.message, symbol.body?.notice)
    const quiet = await call('PATCH', `/masters/dropdown-values/${wring.body.data.id}`, { sortOrder: 7 })
    check('…a save no style sees gives no notice', okay(quiet) && quiet.body?.notice === undefined, [quiet.status, quiet.body?.notice])
    const other = await add('WASH_CARE', `ZZTEST Other ${run}`, null)
    const clash = await call('PATCH', `/masters/dropdown-values/${wring.body.data.id}`, { label: `zztest other ${run.toLowerCase()}` })
    check('a rename onto another wash care is refused', clash.status === 409, [clash.status, clash.body?.message])
    check('…and the style is left as it was', JSON.stringify(await washOf(S.id)) === JSON.stringify([`ZZTEST Never wring ${run}`]), await washOf(S.id))

    const delCheck = await call('GET', `/masters/dropdown-values/${wring.body.data.id}/delete-check`)
    const refuse: string[] = delCheck.body?.data?.refuse ?? []
    check('the delete check says a wash care on a style cannot go, naming it', okay(delCheck) && refuse.length === 1 && refuse[0].includes(S.code), [delCheck.status, delCheck.body?.data])
    const del = await call('DELETE', `/masters/dropdown-values/${wring.body.data.id}?permanent=true`)
    check('…and deleting it for good is refused', del.status === 409 && del.body?.code === 'IN_USE' && (del.body?.message ?? '').includes(S.code), [del.status, del.body?.code, del.body?.message])
    check('…so it is still there', !!(await prisma.dropdownValue.findUnique({ where: { id: wring.body.data.id } })))
    const switchOff = await call('DELETE', `/masters/dropdown-values/${wring.body.data.id}`)
    const afterOff = await prisma.dropdownValue.findUnique({ where: { id: wring.body.data.id }, select: { isActive: true } })
    check('…but it can still be switched off', okay(switchOff) && afterOff?.isActive === false, [switchOff.status, switchOff.body?.message, afterOff])
    const delOther = await call('DELETE', `/masters/dropdown-values/${other.body.data.id}?permanent=true`)
    check('one no style has is deleted for good', okay(delOther) && !(await prisma.dropdownValue.findUnique({ where: { id: other.body.data.id } })), [delOther.status, delOther.body?.message])

    // ── Renaming one that many styles have ──
    // Each style also holds an old code, kept as it is, and the name in other capitals and spaces.
    const many = await add('WASH_CARE', `ZZTEST Many ${run}`, 'DRY_FLAT')
    // Enough that one update per style would run past the 20-second transaction limit
    // (packages/database) on this local database. On the shared one, a few hundred
    // milliseconds away, a hundred styles or so would.
    const MANY = 50000
    for (let from = 0; from < MANY; from += 2000) {
      await prisma.style.createMany({
        data: Array.from({ length: Math.min(2000, MANY - from) }, (_, n) => ({
          code: `${manyPrefix(run)}${from + n}`,
          name: `ZZTEST Many ${run} ${from + n}`,
          brandId: brand.id,
          brandType: 'LD_COTTON_MILLS' as const,
          washCare: ['WASH_30', `  zztest   MANY ${run.toLowerCase()} `],
        })),
      })
    }
    const plenty = await call('PATCH', `/masters/dropdown-values/${many.body?.data?.id}`, { label: `ZZTEST Plenty ${run}` })
    check(`renaming a wash care ${MANY} styles have works`, okay(plenty) && (plenty.body?.message ?? '').includes(`${MANY} styles`), [plenty.status, plenty.body?.message])
    const after = await prisma.style.findMany({ where: { code: { startsWith: manyPrefix(run) } }, select: { washCare: true } })
    check(
      '…every one of them has the new name, the old code beside it kept, in order',
      after.length === MANY && after.every((s) => JSON.stringify(s.washCare) === JSON.stringify(['WASH_30', `ZZTEST Plenty ${run}`])),
      after.find((s) => JSON.stringify(s.washCare) !== JSON.stringify(['WASH_30', `ZZTEST Plenty ${run}`]))?.washCare,
    )

    // ── Print data ──
    // The demo has no garments: one ZZTEST piece of style S, made here and removed at the end.
    const W = (await add('WASH_CARE', `ZZTEST Words only ${run}`, '')).body?.data?.label as string
    const A2 = `ZZTEST Never wring ${run}`
    await prisma.style.update({ where: { id: S.id }, data: { washCare: ['WASH_30', A2, W] } })
    const like = await prisma.item.findFirst({ where: { type: 'FINISHED_GOOD' }, select: { categoryId: true, uomId: true } })
    const store = await prisma.warehouse.findFirst({ where: { isActive: true }, select: { id: true } })
    const me = await prisma.user.findUnique({ where: { email }, select: { id: true } })
    if (!like || !store || !me) throw new Error('The demo needs a finished-goods item, a warehouse and the login user')
    const item = await prisma.item.create({
      data: { code: `ZZTEST-WC-${run}`, name: `ZZTEST Wash care piece ${run}`, type: 'FINISHED_GOOD', categoryId: like.categoryId, uomId: like.uomId, styleId: S.id },
    })
    made.item = item.id
    const mo = await prisma.manufacturingOrder.create({ data: { moNumber: `ZZTEST-MO-${run}`, brandId: brand.id, createdById: me.id } })
    made.mo = mo.id
    const fgr = await prisma.finishedGoodsReceipt.create({
      data: { fgrNumber: `ZZTEST-FGR-${run}`, warehouseId: store.id, createdById: me.id, moId: mo.id, lines: { create: { itemId: item.id, qty: 1, unitRate: 0, rateSource: 'ZZTEST' } } },
      select: { id: true, lines: { select: { id: true } } },
    })
    made.fgr = fgr.id
    const piece = await prisma.garment.create({
      data: { code: `ZZTEST-${run}-1`, moId: mo.id, fgReceiptId: fgr.id, fgReceiptLineId: fgr.lines[0].id, itemId: item.id, warehouseId: store.id },
    })
    made.garment = piece.id
    const labels = await call('GET', `/garments/labels?ids=${piece.id}&retail=1&detail=1`)
    const printed = labels.body?.data?.garments?.[0]
    const lines = [
      { label: 'Machine wash 30°', symbol: 'WASH_30' },
      { label: A2, symbol: 'NO_WASH' },
      { label: W, symbol: null },
    ]
    check('the retail tag gets each wash care with its symbol (an old code, a list one, one with none)', okay(labels) && JSON.stringify(printed?.retail?.washCare) === JSON.stringify(lines), [labels.status, labels.body?.message, printed?.retail?.washCare])
    check('…and the detail tag the same', okay(labels) && JSON.stringify(printed?.detail?.washCare) === JSON.stringify(lines), printed?.detail?.washCare)
  } finally {
    // ZZTEST only: what this run made, and the styles it changed put back.
    if (made.garment) await prisma.garment.delete({ where: { id: made.garment } })
    if (made.fgr) await prisma.finishedGoodsReceipt.delete({ where: { id: made.fgr } })
    if (made.mo) await prisma.manufacturingOrder.delete({ where: { id: made.mo } })
    if (made.item) {
      await prisma.retailBarcode.deleteMany({ where: { itemId: made.item } })
      await prisma.item.delete({ where: { id: made.item } })
    }
    for (const s of restore) await prisma.style.update({ where: { id: s.id }, data: { washCare: s.washCare } })
    await prisma.style.deleteMany({ where: { id: { in: made.styles } } })
    await prisma.style.deleteMany({ where: { code: { startsWith: manyPrefix(run) } } })
    await prisma.dropdownValue.deleteMany({ where: { id: { in: made.values } } })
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
