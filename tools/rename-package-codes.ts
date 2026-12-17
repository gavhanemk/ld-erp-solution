/**
 * One-time: renames every existing PK-#### sticker to the new
 * ITEMCODE-FY-SERIAL format (the owner, 17 Dec 2026) — FAB-COT-004-2627-00001
 * in place of PK-0001 — item by item, oldest first, through the exact same
 * counter and formatting a brand-new sticker is given (nextPackageCode), so a
 * renamed code can never collide with one made before, during or after this
 * runs, however many times it is interleaved with real traffic.
 *
 * trace_links is the only other place a package's code is kept as text, not a
 * foreign key (docs/16 §5): every row naming the old code, as either side, is
 * rewritten to the new one in the same transaction as the package itself, so
 * Track & Trace never points at a code nothing carries any more. Nothing else
 * does (package.service.ts, packages.routes.ts) — a note that happens to
 * mention an old code ("Put together from PK-0042") is a point-in-time
 * record and is left exactly as it was.
 *
 * Prints what it would do, by item, and writes only with --apply — by really
 * running the rename in a transaction and rolling it back, not by predicting
 * it, so the dry run can never show one thing and the write do another.
 * Running it again does nothing: a package no longer in the PK-#### shape is
 * skipped. One failure is logged and skipped, not fatal to the rest; re-run
 * to retry only what failed.
 *
 * From apps/api, with the database in DATABASE_URL and DIRECT_URL:
 *
 *   npx tsx ../../tools/rename-package-codes.ts            # dry run
 *   npx tsx ../../tools/rename-package-codes.ts --apply    # write
 */
import { prisma } from '../packages/database/src/index'
import { nextPackageCode } from '../apps/api/src/services/package.service'

const OLD_SHAPE = /^PK-\d+$/
const DRY_RUN = Symbol('dry-run, rolled back on purpose')

/** Every package still in the old PK-#### shape, oldest first. */
export async function packagesToRename() {
  // A broad filter in the database, the exact shape checked in JS: an item
  // code that itself happened to start "PK-" must never be caught here.
  const rows = await prisma.stockPackage.findMany({
    where: { code: { startsWith: 'PK-' } },
    orderBy: { createdAt: 'asc' },
    select: { id: true, code: true, createdAt: true, item: { select: { code: true } } },
  })
  return rows.filter((r) => OLD_SHAPE.test(r.code))
}

async function main() {
  const apply = process.argv.includes('--apply')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`

  const due = await packagesToRename()
  console.log(`${apply ? 'Renaming' : 'Dry run on'} ${db}: ${due.length} sticker${due.length === 1 ? '' : 's'} in the old shape.`)
  if (!due.length) return

  const byItem = new Map<string, number>()
  for (const r of due) byItem.set(r.item.code, (byItem.get(r.item.code) ?? 0) + 1)
  console.log('By item:')
  for (const [code, n] of [...byItem].sort(([a], [b]) => a.localeCompare(b))) console.log(`  ${code.padEnd(24)} ${n}`)

  console.log(apply ? '\nRenaming, oldest first:' : '\nWhat each would become (nothing is written):')
  let done = 0
  let failed = 0
  for (const r of due) {
    let newCode = ''
    try {
      await prisma.$transaction(async (tx) => {
        newCode = await nextPackageCode(tx, { code: r.item.code }, r.createdAt)
        if (!apply) throw DRY_RUN
        await tx.stockPackage.update({ where: { id: r.id }, data: { code: newCode } })
        await tx.traceLink.updateMany({ where: { parentKind: 'PACKAGE', parentCode: r.code }, data: { parentCode: newCode } })
        await tx.traceLink.updateMany({ where: { childKind: 'PACKAGE', childCode: r.code }, data: { childCode: newCode } })
      })
      console.log(`  ${r.code} -> ${newCode}`)
      done++
    } catch (e) {
      if (e === DRY_RUN) {
        console.log(`  ${r.code} -> ${newCode}`)
        done++
        continue
      }
      failed++
      console.error(`  FAILED ${r.code}: ${String((e as Error).message ?? e)}`)
    }
  }
  console.log(`\n${done} ${apply ? 'renamed' : 'would be renamed'}, ${failed} failed${failed ? ' (left as they were; re-run to retry only these)' : ''}.`)
  if (!apply) console.log('\nNothing written. Run with --apply to write them.')
}

if (process.argv[1]?.includes('rename-package-codes')) {
  main()
    .catch((e) => {
      console.error(String((e as Error).message ?? e).replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'))
      process.exitCode = 1
    })
    .finally(() => prisma.$disconnect())
}
