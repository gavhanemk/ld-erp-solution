/**
 * A preview waits for a database connection as long as a save does (16 Dec
 * 2026). A save made through `createOnce` waits up to 20 s for a free
 * connection; a preview that gave up sooner would refuse, on a busy server,
 * a save that would have gone through — and the save is reached only through
 * its preview.
 *
 * With the pool cut to one connection and that one held for 12 s, a dry run
 * started meanwhile must wait for it and finish. (Where the connection URL
 * leaves the pool's own wait at Prisma's 10 s, saves and previews alike stop
 * there; the two waits only matter once that is raised.)
 *
 * Run against the test copy only: DATABASE_URL must be the private test
 * database (see run-check.sh).
 */
async function main() {
  const url = new URL(process.env.DATABASE_URL!)
  url.searchParams.set('connection_limit', '1')
  // The pool's own wait (pool_timeout, 10 s by default) lifted, so what is measured is the dry run's.
  url.searchParams.set('pool_timeout', '40')
  process.env.DATABASE_URL = url.toString()
  const { prisma } = await import('@ld-erp/database')
  const { dryRun } = await import('../apps/api/src/lib/dryRun')

  const busy = prisma.$transaction(async (tx) => { await tx.$queryRaw`SELECT pg_sleep(12)::text` }, { timeout: 30_000, maxWait: 5_000 })
  await new Promise((r) => setTimeout(r, 500))
  let ok = false
  let said = ''
  try {
    ok = (await dryRun(async (tx) => (await tx.$queryRaw<Array<{ n: number }>>`SELECT 1 AS n`)[0].n)) === 1
  } catch (err) {
    said = String((err as { code?: string; message?: string }).code ?? (err as Error).message).slice(0, 200)
  }
  await busy
  console.log(`${ok ? 'PASS' : 'FAIL'}  a preview started while the only connection is busy for 12 s waits for it and finishes${ok ? '' : `  — ${said}`}`)
  console.log(`\n${ok ? 1 : 0} passed, ${ok ? 0 : 1} failed`)
  await prisma.$disconnect()
  process.exit(ok ? 0 : 1)
}

void main()
