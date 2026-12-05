/**
 * Wash care as a master (5 Dec 2026), on the demo database only, through the
 * API, with ZZTEST data:
 *   - The list: Masters → Dropdown Lists → Wash care, each with a symbol or
 *     none; an unknown symbol and a duplicate name (other capitals, extra
 *     spaces) refused.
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
const made = { styles: [] as string[], values: [] as string[] }
const restore: Array<{ id: string; washCare: string[] }> = []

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
    const wring = await add('WASH_CARE', `ZZTEST Do not wring ${run}`, 'NO_WRING')
    check('a wash care is added with its symbol', okay(wring) && wring.body?.data?.behavesAs === 'NO_WRING', [wring.status, wring.body?.message, wring.body?.data])
    const words = await add('WASH_CARE', `ZZTEST Inside out ${run}`, '')
    check('…and one with no symbol, kept as none', okay(words) && words.body?.data?.behavesAs === null, [words.status, words.body?.message, words.body?.data])
    const badSymbol = await add('WASH_CARE', `ZZTEST Bad symbol ${run}`, 'NOT_A_SYMBOL')
    check(
      'a symbol that is not in the set is refused, saying so on the Symbol box',
      badSymbol.status === 400 &&
        (badSymbol.body?.errors ?? []).some((e: any) => e.path?.includes('behavesAs') && /Pick one of the symbols/.test(e.message)),
      [badSymbol.status, badSymbol.body?.errors],
    )
    const dup = await add('WASH_CARE', `  zztest   DO NOT wring ${run.toLowerCase()} `, 'NO_WRING')
    check('a duplicate name is refused, ignoring capitals and extra spaces', dup.status === 409 && dup.body?.code === 'DUPLICATE', [dup.status, dup.body?.message])
    const otherList = await add('FIT', `ZZTEST Do not wring ${run}`)
    check('…but the same word in another list is fine', okay(otherList), [otherList.status, otherList.body?.message])
  } finally {
    // ZZTEST only: what this run made, and the styles it changed put back.
    for (const s of restore) await prisma.style.update({ where: { id: s.id }, data: { washCare: s.washCare } })
    await prisma.style.deleteMany({ where: { id: { in: made.styles } } })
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
