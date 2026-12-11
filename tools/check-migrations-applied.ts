/**
 * Every migration in the repository is applied to the database (11 Dec 2026).
 *
 * Twice in one afternoon a branch was merged before its migration was on live:
 * Render deployed code that asked for columns the database did not have, and
 * screens failed until somebody ran `migrate deploy` by hand. This runs in the
 * API's Render build, after the Prisma client is generated. A migration in
 * packages/database/prisma/migrations that the database has not applied fails
 * the build, so the new version is never deployed and the running one carries
 * on (Render keeps the last successful deploy when a build fails).
 *
 * Applied = a row in `_prisma_migrations` that finished and was not rolled
 * back. A migration the database has and the repository does not — applied on
 * live ahead of its branch's merge, as the deploy order asks — is fine: it is
 * only listed. Nothing is written; the database address is never printed.
 *
 * From the repository root (or apps/api, with ../../), with the database in
 * DATABASE_URL:
 *
 *   npx tsx tools/check-migrations-applied.ts
 *   npx tsx tools/check-migrations-applied.ts --migrations-dir=<folder>   (tests)
 *
 * Exit codes: 0 every migration applied; 1 one or more missing (each named);
 * 2 the check could not be made (no DATABASE_URL, no connection, no table).
 *
 * Emergency override: MIGRATION_CHECK=off on the service skips the check with
 * a loud warning and exits 0 — for a database outage during an urgent fix
 * only, and removed right after that deploy (docs/05). Any other value, or
 * none, checks.
 */
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { prisma } from '../packages/database/src/index'

const hide = (s: string) => s.replace(/postgres(ql)?:\/\/\S+/gi, '[address hidden]').replace(/@[\w.-]+:\d+/g, '@[host hidden]')

function migrationsDir(): string {
  const given = process.argv.find((a) => a.startsWith('--migrations-dir='))
  if (given) return resolve(given.slice('--migrations-dir='.length))
  // Beside this file, wherever it is run from.
  return resolve(dirname(resolve(process.argv[1])), '..', 'packages', 'database', 'prisma', 'migrations')
}

/** The schema Prisma uses: the `schema` parameter of the address, else public. */
function schemaOf(url: string): string {
  let schema = 'public'
  try {
    schema = new URL(url).searchParams.get('schema') || 'public'
  } catch {
    // Not a URL Prisma could use either; the connection below says so.
  }
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(schema)) throw new Error('The schema named in DATABASE_URL is not a plain name.')
  return schema
}

/** Said when MIGRATION_CHECK=off: the one way past the check, and why it is dangerous. */
const SKIPPED = [
  '',
  '!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!',
  '!!  MIGRATION CHECK SKIPPED: MIGRATION_CHECK=off is set on this service.',
  '!!',
  '!!  This build was NOT checked against the database. If this code needs a',
  "!!  migration the live database does not have, every screen that uses it",
  '!!  fails as soon as it deploys, as on 11 Dec 2026.',
  '!!',
  '!!  For a database outage during an urgent fix ONLY. Remove MIGRATION_CHECK',
  '!!  from the Render environment right after this deploy.',
  '!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!',
  '',
].join('\n')

async function main(): Promise<number> {
  // Before anything touches the database: the override is for when it cannot be reached.
  if ((process.env.MIGRATION_CHECK ?? '').trim() === 'off') {
    console.error(SKIPPED)
    return 0
  }
  const url = process.env.DATABASE_URL
  if (!url) {
    console.error('Migration check: DATABASE_URL is not set, so it cannot be checked. Stopping the build.')
    return 2
  }
  const dir = migrationsDir()
  if (!existsSync(dir)) {
    console.error(`Migration check: no migrations folder at ${dir}.`)
    return 2
  }
  const inRepo = readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(dir, d.name, 'migration.sql')))
    .map((d) => d.name)
    .sort()

  const schema = schemaOf(url)
  const rows = await prisma.$queryRawUnsafe<Array<{ migration_name: string; finished: boolean; rolled_back: boolean }>>(
    `SELECT migration_name, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS rolled_back FROM "${schema}"._prisma_migrations`,
  )
  const applied = new Set(rows.filter((r) => r.finished && !r.rolled_back).map((r) => r.migration_name))
  const failed = new Set(rows.filter((r) => !r.finished && !r.rolled_back).map((r) => r.migration_name))
  const missing = inRepo.filter((m) => !applied.has(m))
  const extra = [...applied].filter((m) => !inRepo.includes(m)).sort()

  console.log(`Migration check: ${inRepo.length} migrations in the repository, ${applied.size} applied to the database (schema ${schema}).`)
  if (extra.length) {
    console.log(`Applied to the database ahead of this code (fine): ${extra.length}`)
    for (const m of extra) console.log(`  + ${m}`)
  }
  if (missing.length) {
    console.error(`NOT applied to the database: ${missing.length}. This code needs them; it is not deployed.`)
    for (const m of missing) console.error(`  - ${m}${failed.has(m) ? '  (started and failed: look at it before running it again)' : ''}`)
    console.error('Apply them with "prisma migrate deploy" (with APPROVED FOR LIVE), then redeploy.')
    return 1
  }
  console.log('Every migration in the repository is applied.')
  return 0
}

main()
  .then((code) => {
    process.exitCode = code
  })
  .catch((e) => {
    const msg = hide(String((e as Error)?.message ?? e))
    console.error(`Migration check: could not read the database's migrations, so the build stops. ${msg.split('\n').filter(Boolean).slice(-1)[0] ?? ''}`)
    process.exitCode = 2
  })
  .finally(() => prisma.$disconnect())
