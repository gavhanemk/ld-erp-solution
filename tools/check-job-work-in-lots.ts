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
  // The receipt's own number, shown as the PO shows its PO No (owner, 2 Jan 2027).
  const grnCount = async () => (await prisma.numberSeries.findMany({ where: { docType: 'CGRN' }, select: { financialYear: true, lastNumber: true } })).map((s) => `${s.financialYear}:${s.lastNumber}`).sort().join(',')
  const grnBefore = await grnCount()
  const g1 = await peekDocumentNumber(prisma, 'CGRN', new Date('2027-01-02'))
  const g2 = await peekDocumentNumber(prisma, 'CGRN', new Date('2027-01-02'))
  check('A5 the receipt number is read without being taken', g1 !== null && g1 === g2 && /^CGRN-2627-\d+$/.test(g1 ?? '') && (await grnCount()) === grnBefore, `${g1} / ${g2}`)
}

async function partB() {
  const helper = await import('../apps/web/src/components/inventory/jobWorkInLots').catch(() => null)
  if (!helper) return check('B0 the preview helper exists', false, 'apps/web/src/components/inventory/jobWorkInLots.ts not found')
  const { lotsPreview } = helper
  const rolls = (n: number) => Array.from({ length: n }, () => ({ rollNo: null, rollKey: '' }))
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

  // 1. A new receipt: each material the next number under the receipt's lot, in line order; keys from 01.
  const p1 = lotsPreview(
    [
      { key: 'A', lotNumber: '', rolls: rolls(2) },
      { key: 'B', lotNumber: '', rolls: rolls(0) },
      { key: 'C', lotNumber: '', rolls: rolls(3) },
    ],
    { lotNo: null, lotSeq: 0 },
    'JWLOT-2627-00012',
  )
  check('B1 new receipt: receipt lot is the next one, not yet given', p1.receiptLot === 'JWLOT-2627-00012' && p1.given === false, JSON.stringify(p1))
  check('B1 new receipt: materials -01, -02, -03 in line order', same([p1.lotOf.A, p1.lotOf.B, p1.lotOf.C], ['JWLOT-2627-00012-01', 'JWLOT-2627-00012-02', 'JWLOT-2627-00012-03']), JSON.stringify(p1.lotOf))
  check('B1 new receipt: keys under each material from 01', same(p1.keysOf.A, ['JWLOT-2627-00012-01-01', 'JWLOT-2627-00012-01-02']) && p1.keysOf.C?.[2] === 'JWLOT-2627-00012-03-03' && same(p1.keysOf.B, []), JSON.stringify(p1.keysOf))

  // 2. A saved receipt: a kept material keeps its lot and keys, a new package on it takes the lot's next roll number;
  //    a new material takes the next number after the receipt's count.
  const p2 = lotsPreview(
    [
      { key: 'A', lotNumber: 'JWLOT-2627-00007-01', nextRollNo: 4, rolls: [{ rollNo: 1, rollKey: 'JWLOT-2627-00007-01-01' }, { rollNo: null, rollKey: '' }] },
      { key: 'D', lotNumber: '', rolls: rolls(1) },
    ],
    { lotNo: 'JWLOT-2627-00007', lotSeq: 2 },
    'JWLOT-2627-00014',
  )
  check('B2 saved receipt: its own lot, given', p2.receiptLot === 'JWLOT-2627-00007' && p2.given === true, JSON.stringify(p2))
  check('B2 saved receipt: kept lot and keys; a new package takes the next roll number', p2.lotOf.A === 'JWLOT-2627-00007-01' && same(p2.keysOf.A, ['JWLOT-2627-00007-01-01', 'JWLOT-2627-00007-01-04']), JSON.stringify(p2))
  check('B2 saved receipt: a new material is -03 after two', p2.lotOf.D === 'JWLOT-2627-00007-03' && same(p2.keysOf.D, ['JWLOT-2627-00007-03-01']), JSON.stringify(p2))

  // 3. Only the lines passed (the ones that are saved) take numbers.
  const p3 = lotsPreview(
    [
      { key: 'A', lotNumber: '', rolls: rolls(0) },
      { key: 'C', lotNumber: '', rolls: rolls(0) },
    ],
    { lotNo: null, lotSeq: 0 },
    'JWLOT-2627-00012',
  )
  check('B3 only saved lines take numbers: the second is -02', p3.lotOf.C === 'JWLOT-2627-00012-02', JSON.stringify(p3.lotOf))

  // 4. A row whose colour was changed lost its lot: it takes the next number.
  const p4 = lotsPreview([{ key: 'E', lotNumber: '', rolls: rolls(0) }], { lotNo: 'JWLOT-2627-00007', lotSeq: 2 }, null)
  check('B4 a row with its lot taken off takes the next number', p4.lotOf.E === 'JWLOT-2627-00007-03', JSON.stringify(p4.lotOf))

  // 5. No lot known yet: nothing to show.
  const p5 = lotsPreview([{ key: 'A', lotNumber: '', rolls: rolls(2) }], { lotNo: null, lotSeq: 0 }, null)
  check('B5 no lot known: nothing shown', p5.receiptLot === null && same(p5.lotOf, {}) && same(p5.keysOf, {}), JSON.stringify(p5))

  // A kept roll number used twice, or one at or past the lot's next number, is a new package (as saving treats it).
  const p6 = lotsPreview(
    [{ key: 'A', lotNumber: 'JWLOT-2627-00007-01', nextRollNo: 3, rolls: [{ rollNo: 2, rollKey: 'JWLOT-2627-00007-01-02' }, { rollNo: 2, rollKey: 'JWLOT-2627-00007-01-02' }, { rollNo: 9, rollKey: '' }] }],
    { lotNo: 'JWLOT-2627-00007', lotSeq: 1 },
    null,
  )
  check('B6 a repeated or unknown roll number takes the next one', same(p6.keysOf.A, ['JWLOT-2627-00007-01-02', 'JWLOT-2627-00007-01-03', 'JWLOT-2627-00007-01-04']), JSON.stringify(p6.keysOf))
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
