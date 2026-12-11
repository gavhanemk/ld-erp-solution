/**
 * Tests tools/check-migrations-applied.ts against a SCRATCH database (11 Dec 2026):
 * every migration applied passes; one missing, or one rolled back, fails and names
 * it; one applied on the database but not in the repository passes and is listed;
 * no address, or no connection, stops the build without printing an address.
 * MIGRATION_CHECK=off skips with a warning and exits 0, even with a migration
 * missing or the database down; any other value, or none, checks.
 *
 * It changes rows of `_prisma_migrations` and puts each back, so it refuses any
 * database but a local one named lderp_restore… — never the demo, never live. Bring
 * the scratch database to every migration first (`prisma migrate deploy`). From
 * apps/api, with DATABASE_URL set to it:
 *
 *   npx tsx ../../tools/check-migration-guard.ts
 */
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { prisma } from '../packages/database/src/index'

let pass = 0, fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 400)}` : ''}`)
}
const HERE = dirname(resolve(process.argv[1]))
const TOOL = resolve(HERE, 'check-migrations-applied.ts')
// Node itself runs tsx, with no shell between: a folder name with a space in it stays one argument.
const TSX = resolve(HERE, '..', 'node_modules', 'tsx', 'dist', 'cli.mjs')
const run = (env: Record<string, string | undefined>) => {
  // MIGRATION_CHECK only when a case sets it: one left in this shell must not skip every check here.
  const { MIGRATION_CHECK: _inherited, ...base } = process.env
  const r = spawnSync(process.execPath, [TSX, TOOL], { env: { ...base, ...env }, encoding: 'utf8' })
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }
}

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? '')
  const name = url.pathname.replace(/^\//, '')
  if (url.hostname !== 'localhost' || !name.startsWith('lderp_restore')) {
    throw new Error('Refusing to run: it changes _prisma_migrations, so only on a local scratch database named lderp_restore…')
  }
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== name) throw new Error('Refusing to run: connected to another database than the one named')
  const schema = url.searchParams.get('schema') || 'public'
  const T = `"${schema}"._prisma_migrations`
  console.log(`Scratch database ${db}\n`)

  const base = run({})
  check('every migration applied: passes (exit 0)', base.code === 0 && /Every migration in the repository is applied/.test(base.out), base.out)

  const [newest] = await prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(`SELECT * FROM ${T} WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name DESC LIMIT 1`)
  const nm = String(newest.migration_name)
  try {
    await prisma.$executeRawUnsafe(`DELETE FROM ${T} WHERE id = $1`, newest.id)
    const gone = run({})
    check(`one migration missing (${nm}): fails with exit 1 and names it`, gone.code === 1 && gone.out.includes(`- ${nm}`), gone.out)
    // The emergency override (docs/05): off skips, loudly; anything else still checks.
    const off = run({ MIGRATION_CHECK: 'off' })
    check('MIGRATION_CHECK=off with a migration missing: skipped with the warning, exit 0', off.code === 0 && /MIGRATION CHECK SKIPPED/.test(off.out) && /Remove MIGRATION_CHECK/.test(off.out) && !off.out.includes(`- ${nm}`), off.out)
    const on = run({ MIGRATION_CHECK: 'on' })
    check('MIGRATION_CHECK=on (any other value): still checks, exit 1', on.code === 1 && on.out.includes(`- ${nm}`) && !/SKIPPED/.test(on.out), on.out)
    const blank = run({ MIGRATION_CHECK: '' })
    check('MIGRATION_CHECK set to nothing: still checks, exit 1', blank.code === 1 && !/SKIPPED/.test(blank.out), blank.out)
  } finally {
    await prisma.$executeRawUnsafe(
      `INSERT INTO ${T} (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      newest.id, newest.checksum, newest.finished_at, newest.migration_name, newest.logs, newest.rolled_back_at, newest.started_at, newest.applied_steps_count,
    )
  }
  try {
    await prisma.$executeRawUnsafe(`UPDATE ${T} SET rolled_back_at = now() WHERE id = $1`, newest.id)
    const back = run({})
    check('a migration rolled back counts as not applied: exit 1', back.code === 1 && back.out.includes(`- ${nm}`), back.out)
  } finally {
    await prisma.$executeRawUnsafe(`UPDATE ${T} SET rolled_back_at = NULL WHERE id = $1`, newest.id)
  }

  const extraName = '29991231000000_only_on_the_database'
  try {
    await prisma.$executeRawUnsafe(
      `INSERT INTO ${T} (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count) VALUES (gen_random_uuid()::text, 'test', now(), $1, NULL, NULL, now(), 1)`,
      extraName,
    )
    const extra = run({})
    check('a migration only on the database: passes (exit 0) and is listed', extra.code === 0 && extra.out.includes(`+ ${extraName}`), extra.out)
  } finally {
    await prisma.$executeRawUnsafe(`DELETE FROM ${T} WHERE migration_name = $1`, extraName)
  }

  const none = run({ DATABASE_URL: '' })
  check('no DATABASE_URL: stops the build (exit 2)', none.code === 2 && /DATABASE_URL is not set/.test(none.out), none.out)
  const shut = new URL(url.toString())
  shut.port = '1'
  const down = run({ DATABASE_URL: shut.toString() })
  check('no connection: stops the build (exit 2) without printing the address', down.code === 2 && !/postgres(ql)?:\/\/|demo@/i.test(down.out), down.out)
  const outage = run({ DATABASE_URL: shut.toString(), MIGRATION_CHECK: 'off' })
  check('database down and MIGRATION_CHECK=off: skipped with the warning, exit 0 (the outage it is for)', outage.code === 0 && /MIGRATION CHECK SKIPPED/.test(outage.out), outage.out)

  const after = run({})
  check('everything put back: passes again', after.code === 0, after.out)
  console.log(`\n${pass} passed, ${fail} failed`)
}

main()
  .catch((e) => {
    console.error(String((e as Error).message ?? e).replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'))
    fail++
  })
  .finally(async () => {
    await prisma.$disconnect()
    process.exit(fail ? 1 : 0)
  })
