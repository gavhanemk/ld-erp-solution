/**
 * Dispatch and the packing list (barcodes Phase 4, 24 Dec 2026; docs/superpowers/specs/2026-12-23-barcode-labelling-
 * packing-design.md §9, §13.5): the PL number series, one challan for cartons and loose pieces, the packing list
 * issued at dispatch and cancelled with its challan.
 *
 * On the test copy lderp_restore_thread_test only, inside one transaction that always throws, so nothing is kept
 * (a number series' counter is put back with it). From apps/api:
 *
 *   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_restore_thread_test?schema=ld_erp" \
 *   DIRECT_URL="$DATABASE_URL" npx tsx ../../tools/check-packing-list.ts
 */

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 700)}` : ''}`)
}
const ROLLBACK = new Error('ROLLBACK')

async function main() {
  const { prisma } = await import('../packages/database/src/index')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_restore_thread_test') {
    console.error(`Refusing to run: ${db} is not the test copy.`)
    process.exitCode = 2
    return
  }
  const { nextDocumentNumber } = await import('../apps/api/src/lib/docNumber')

  try {
    await prisma.$transaction(
      async (tx) => {
        // ── Task 1: the PL series and the packing list table ──
        const pl = await nextDocumentNumber(tx, 'PL', new Date('2026-12-24T06:00:00Z')).catch((e: Error & { code?: string }) => `${e.code}: ${e.message}`)
        check(`PL number series: the next packing list number reads PL-2627-nnnn (${pl})`, /^PL-2627-\d{4}$/.test(pl), pl)
        const lists = await (tx as unknown as { packingList?: { count: () => Promise<number> } }).packingList?.count().catch(() => -1)
        check('packing lists: the table is there', typeof lists === 'number' && lists >= 0, lists)
        throw ROLLBACK
      },
      { timeout: 300_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  await prisma.$disconnect()
  console.log(`\n${pass} passed, ${fail} failed`)
  if (!process.exitCode) process.exitCode = fail ? 1 : 0
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
