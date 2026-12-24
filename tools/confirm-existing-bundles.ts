/*
 * The one-time update of Step 1 (the owner's decision 6, 24 Dec 2026): bundles already on the floor when sticker
 * confirmation began count as confirmed, marked "Existing bundle, not scanned". Every new bundle is confirmed by a
 * scan (POST /production/bundles/confirm, or a scan in a send window).
 *
 * Which bundles: every bundle not confirmed yet, made before this runs, of a cut receipt that was not undone.
 * A cancelled bundle (its receipt undone) is left out: it cannot be sent anyway.
 *
 *   npx tsx ../../tools/confirm-existing-bundles.ts            the count and the list, by order — nothing written
 *   npx tsx ../../tools/confirm-existing-bundles.ts --apply    marks them, in one transaction
 *
 * A database on this machine only; on live only with the owner's "APPROVED FOR LIVE" (APPROVED_FOR_LIVE=yes),
 * after he has seen the count and list from a dry run, and after a backup.
 */
import { prisma } from '../packages/database/src/index'

const LOCAL = ['localhost', '127.0.0.1', '::1', '[::1]']

function guard() {
  const hosts = ['DATABASE_URL', 'DIRECT_URL'].flatMap((n) => {
    const v = process.env[n]
    if (!v) return []
    try {
      return [new URL(v).hostname]
    } catch {
      return ['']
    }
  })
  if (!hosts.length) throw new Error('Set DATABASE_URL to the database to work on.')
  if (hosts.every((h) => LOCAL.includes(h))) return
  if (process.env.APPROVED_FOR_LIVE === 'yes') {
    console.log('A database not on this machine: going on because APPROVED_FOR_LIVE=yes.')
    return
  }
  throw new Error('Refused: the database is not on this machine. On live only with the owner\'s "APPROVED FOR LIVE" (APPROVED_FOR_LIVE=yes), after a backup.')
}

async function main() {
  guard()
  const apply = process.argv.includes('--apply')
  const startedAt = new Date()
  const where = { confirmedAt: null, createdAt: { lt: startedAt }, cuttingOrder: { status: { not: 'CANCELLED' as const } } }
  const list = await prisma.productionBundle.findMany({
    where,
    select: { code: true, qty: true, size: { select: { code: true } }, mo: { select: { moNumber: true } } },
    orderBy: [{ moId: 'asc' }, { bundleNo: 'asc' }],
  })
  const cancelledLeft = await prisma.productionBundle.count({ where: { confirmedAt: null, cuttingOrder: { status: 'CANCELLED' } } })
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  console.log(`${apply ? 'Marking' : 'Dry run on'} ${db}: ${list.length} ${list.length === 1 ? 'bundle' : 'bundles'} to mark "Existing bundle, not scanned"${cancelledLeft ? ` (${cancelledLeft} cancelled left out)` : ''}.`)
  const byMo = new Map<string, typeof list>()
  for (const b of list) byMo.set(b.mo.moNumber, [...(byMo.get(b.mo.moNumber) ?? []), b])
  for (const [mo, rows] of byMo) {
    console.log(`  ${mo}: ${rows.length} ${rows.length === 1 ? 'bundle' : 'bundles'}, ${rows.reduce((s, r) => s + r.qty, 0)} pcs`)
    console.log(`    ${rows.map((r) => `${r.code.slice(mo.length + 1)}${r.size ? ` (${r.size.code})` : ''}`).join(', ')}`)
  }
  if (!apply) {
    console.log('Nothing was written. Run with --apply to mark them.')
    return
  }
  const done = await prisma.productionBundle.updateMany({ where, data: { confirmedAt: startedAt, confirmedHow: 'EXISTING' } })
  console.log(`Marked ${done.count}.`)
}

main()
  .catch((e) => {
    console.error(String(e?.message ?? e).replace(/postgres(ql)?:\/\/\S+/g, '[hidden]'))
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
