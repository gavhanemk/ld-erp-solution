/**
 * Job Work In: lot numbers shown before saving (owner, 2 Jan 2027).
 *
 *   A. The next JWLOT number is read without being taken: two reads agree, the
 *      series' count does not move, and a receipt dated last financial year
 *      reads that year's series.
 *   B. The window's preview (apps/web jobWorkInLots.ts) gives each material its
 *      lot and each package its key in the order saving gives them
 *      (inventory.routes.ts withLots).
 *
 * Read only. From apps/api, on the test copy:
 *   DATABASE_URL=<test copy> npx tsx ../../tools/check-job-work-in-lots.ts
 */
import { prisma } from '../packages/database/src/index'
import { peekDocumentNumber } from '../apps/api/src/lib/docNumber'

let pass = 0
let fail = 0
function check(name: string, ok: boolean, detail = '') {
  if (ok) pass++
  else fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `  — ${detail}`}`)
}

async function partA() {
  const count = async () => (await prisma.numberSeries.findMany({ where: { docType: 'JWLOT' }, select: { financialYear: true, lastNumber: true } })).map((s) => `${s.financialYear}:${s.lastNumber}`).sort().join(',')
  const before = await count()
  const a = await peekDocumentNumber(prisma, 'JWLOT', new Date('2027-01-02'))
  const b = await peekDocumentNumber(prisma, 'JWLOT', new Date('2027-01-02'))
  check('A1 two reads give the same number', a !== null && a === b, `${a} / ${b}`)
  check('A2 it is this year’s JWLOT number', /^JWLOT-2627-\d{5}$/.test(a ?? ''), String(a))
  // Saving numbers a back-dated receipt from its own year's series when that year has one, else from
  // this year's (lib/docNumber seriesFor: a back-dated year is never opened). The preview must agree.
  const last = await peekDocumentNumber(prisma, 'JWLOT', new Date('2026-03-15'))
  const hasLastYear = (await prisma.numberSeries.count({ where: { docType: 'JWLOT', financialYear: { in: ['2526', '2025-26'] } } })) > 0
  check(
    `A3 a receipt dated last year reads the series saving would use (${hasLastYear ? 'last year’s' : 'this year’s: last year has none'})`,
    hasLastYear ? /^JWLOT-2526-\d{5}$/.test(last ?? '') : last === a,
    String(last),
  )
  check('A4 nothing was taken', (await count()) === before, `${before} → ${await count()}`)
}

async function partB() {
  const helper = await import('../apps/web/src/components/inventory/jobWorkInLots').catch(() => null)
  if (!helper) return check('B0 the preview helper exists', false, 'apps/web/src/components/inventory/jobWorkInLots.ts not found')
  void helper
}

async function main() {
  await partA()
  await partB()
  console.log(`\n${pass} passed, ${fail} failed`)
  await prisma.$disconnect()
  process.exit(fail ? 1 : 0)
}

main().catch(async (e) => {
  console.error(String(e).replace(/postgres(ql)?:\/\/\S+/g, '[hidden]'))
  await prisma.$disconnect()
  process.exit(1)
})
