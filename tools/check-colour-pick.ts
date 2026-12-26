/**
 * The colour picker's matching rules (26 Dec 2026, the owner: "make selection of colour more user friendly and
 * dynamic"): a pasted list, matching by name or code, and Used most. Pure, no database:
 *
 *   npx tsx tools/check-colour-pick.ts
 *
 * With --api, also the usage counts route, read only, on the production test copy's API (localhost:5160) and
 * database (lderp_restore_production) only. From apps/api with DATABASE_URL set to that copy.
 */
import { hasSeparator, matchPasted, normName, splitPasted, usedMost } from '../apps/web/src/lib/pickMany'

let failed = 0
let passed = 0
const check = (what: string, ok: boolean, got?: unknown) => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${ok ? '' : `  — got ${JSON.stringify(got)}`}`)
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function pure() {
  check('normName: lower case, no spaces', normName(' Navy Blue ') === 'navyblue', normName(' Navy Blue '))
  const words = splitPasted('Navy, NAVY ,white\n1630A;\t')
  check('a pasted list: split on , ; tab and new line, trimmed, each once', same(words, ['Navy', 'white', '1630A']), words)
  check('one word is one word', same(splitPasted('Sky Blue'), ['Sky Blue']), splitPasted('Sky Blue'))
  check('a separator is seen', hasSeparator('a, b') && hasSeparator('a\nb') && hasSeparator('a\tb') && !hasSeparator('sky blue'))

  const WHITE = { id: 'w', name: 'WHITE', code: 'WT' }
  const NAVY = { id: 'n', name: 'NAVY', code: 'NY' }
  const SKY = { id: 's', name: 'SKY BLUE', code: 'SB' }
  const m = matchPasted(['navy', 'wt', 'zz', 'Sky blue', 'NAVY'], [WHITE, NAVY, SKY])
  check('matched by name or code, any case or spacing, each once', same(m.found.map((o) => o.id), ['n', 'w', 's']), m)
  check('what matches nothing is named', same(m.missing, ['zz']), m.missing)

  const ten = Array.from({ length: 10 }, (_, i) => ({ id: `c${i}` }))
  check('Used most: not for a short list', usedMost(ten, { c1: 5 }).length === 0)
  const twenty = Array.from({ length: 20 }, (_, i) => ({ id: `c${i}` }))
  const usage: Record<string, number> = Object.fromEntries(twenty.map((o, i) => [o.id, i % 3 === 0 ? 0 : i]))
  const top = usedMost(twenty, usage)
  check('Used most: the top 8, most used first, unused left out', same(top.map((o) => o.id), ['c19', 'c17', 'c16', 'c14', 'c13', 'c11', 'c10', 'c8']), top.map((o) => o.id))
  check('Used most: nothing without counts', usedMost(twenty, null).length === 0)
}

async function api() {
  const { prisma } = await import('../packages/database/src/index')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_restore_production') {
    console.error(`Refusing the --api checks: ${db} is not the production test copy.`)
    process.exitCode = 2
    return
  }
  const colour = await prisma.parameter.findFirstOrThrow({ where: { name: { in: ['Colour', 'COLOUR', 'Color'] } }, select: { id: true } })
  const white = await prisma.parameterValue.findFirstOrThrow({ where: { parameterId: colour.id, name: { equals: 'WHITE', mode: 'insensitive' } }, select: { id: true } })
  const styles = await prisma.style.findMany({ select: { colors: true } })
  const withWhite = styles.filter((s) => s.colors.some((c) => normName(c) === 'white')).length
  const login = (await fetch('http://localhost:5160/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'test.admin@ldcm.test', password: 'Test@12345' }),
  }).then((r) => r.json())) as { accessToken?: string }
  const res = await fetch(`http://localhost:5160/api/masters/parameter-values/usage?parameterId=${colour.id}`, { headers: { Authorization: `Bearer ${login.accessToken}` } })
  const body = (await res.json()) as { data?: Record<string, number> }
  check('usage route answers', res.status === 200 && !!body.data, { status: res.status, body })
  check(`WHITE's count covers the ${withWhite} styles listing it`, (body.data?.[white.id] ?? 0) >= withWhite, body.data?.[white.id])
  await prisma.$disconnect()
}

async function main() {
  pure()
  if (process.argv.includes('--api')) await api()
  console.log(`${failed ? 'FAILED' : 'DONE'}: ${passed} passed, ${failed} failed`)
  if (failed) process.exitCode = 1
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
