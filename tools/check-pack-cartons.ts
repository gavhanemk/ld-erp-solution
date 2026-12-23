/**
 * Cartons and Pack cartons (barcodes Phase 3, 23 Dec 2026; docs/superpowers/specs/2026-12-23-barcode-labelling-
 * packing-design.md §7.3, §8, §16): six-digit carton codes, pieces sealed by what is still inside for every owner,
 * cartons closed at the Packing step (receipt, tags, carton), undone, emptied and moved.
 *
 *   npx tsx tools/check-pack-cartons.ts --pure      the codes alone, no database
 *
 * Without --pure, on the test copy lderp_restore_thread_test only, after the migration 20261223180000, inside one
 * transaction that always throws, so nothing is kept. From apps/api:
 *
 *   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_restore_thread_test?schema=ld_erp" \
 *   DIRECT_URL="$DATABASE_URL" npx tsx ../../tools/check-pack-cartons.ts
 */
import { cartonCodeCandidates } from '../apps/api/src/services/fgCarton.service'

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 700)}` : ''}`)
}

async function pure() {
  const old = cartonCodeCandidates('CT-0045')
  check("cartonCodeCandidates: CT-0045 → the six-digit form first, then the old forms", JSON.stringify(old) === JSON.stringify(['CT-000045', 'CT-0045', 'CT-45']), old)
  const big = cartonCodeCandidates('ct 1234567')
  check('cartonCodeCandidates: past six digits the number is kept whole', big[0] === 'CT-1234567', big)
}

/** Database checks: added task by task (Tasks 2–5). */
async function database() {
  const { prisma } = await import('../packages/database/src/index')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_restore_thread_test') {
    console.error(`Refusing to run: ${db} is not the test copy.`)
    process.exitCode = 2
    return
  }
  await prisma.$disconnect()
}

async function main() {
  await pure()
  if (!process.argv.includes('--pure')) await database()
  console.log(`\n${pass} passed, ${fail} failed`)
  if (!process.exitCode) process.exitCode = fail ? 1 : 0
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
