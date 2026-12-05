/**
 * What each process is (5 Dec 2026): a database set up after the 12 Oct
 * migration had every process as "Other" — Cutting too — so no routing could
 * start with cutting and none could be saved. On the demo database only:
 *   - the migration 20261205160000_process_kinds_by_name, run here inside a
 *     transaction that is rolled back, marks ZZTEST processes by name: a
 *     check first ("Cutting QC" is a check), then cutting, stitching,
 *     finishing, packing; one already set by hand is left as it is;
 *   - after the migration, the demo's own Cutting is cutting and its checks
 *     are checks.
 *
 * From apps/api:  DATABASE_URL=<demo> npx tsx ../../tools/check-process-kinds.ts
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { prisma } from '../packages/database/src/index'

let pass = 0
let fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 500)}` : ''}`)
}
const MIGRATION = join(__dirname, '../packages/database/prisma/migrations/20261205160000_process_kinds_by_name/migration.sql')
class RollBack extends Error {}

async function main() {
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_demo') {
    console.error('Refusing to run: not lderp_demo.')
    process.exitCode = 2
    return
  }

  // ── The migration, on ZZTEST processes, rolled back ──
  let sql = ''
  try {
    sql = readFileSync(MIGRATION, 'utf8')
  } catch {}
  check('the migration is there', sql.length > 0, MIGRATION)
  if (sql) {
    const run = randomUUID().slice(0, 5).toUpperCase()
    const dept = await prisma.department.findFirst({ where: { isActive: true }, select: { id: true } })
    const cases: Array<[string, 'OTHER' | 'STITCHING', string]> = [
      [`ZZTEST Cutting desk ${run}`, 'OTHER', 'CUTTING'],
      [`ZZTEST Cutting QC ${run}`, 'OTHER', 'QC'],
      [`ZZTEST Hand stitching ${run}`, 'OTHER', 'STITCHING'],
      [`ZZTEST Pressing ${run}`, 'OTHER', 'FINISHING'],
      [`ZZTEST Packing ${run}`, 'OTHER', 'PACKING'],
      [`ZZTEST Fusing ${run}`, 'OTHER', 'OTHER'],
      // Set by hand to something else: the migration leaves it.
      [`ZZTEST Cutting by hand ${run}`, 'STITCHING', 'STITCHING'],
    ]
    let after: Record<string, string> = {}
    try {
      await prisma.$transaction(async (tx) => {
        for (const [name, kind] of cases) {
          await tx.operation.create({ data: { name, code: `ZZTEST-${randomUUID().slice(0, 8)}`, departmentId: dept!.id, kind } })
        }
        for (const statement of sql.split(';').map((s) => s.replace(/^\s*--.*$/gm, '').trim()).filter(Boolean)) {
          await tx.$executeRawUnsafe(statement)
        }
        const rows = await tx.operation.findMany({ where: { name: { in: cases.map(([n]) => n) } }, select: { name: true, kind: true } })
        after = Object.fromEntries(rows.map((r) => [r.name, r.kind]))
        throw new RollBack()
      })
    } catch (e) {
      if (!(e instanceof RollBack)) throw e
    }
    for (const [name, kind, expected] of cases) {
      const label = name.replace(/ ZZTEST|ZZTEST | [A-Z0-9]{5}$/g, '')
      check(`"${label}" (was ${kind}) is ${expected}`, after[name] === expected, after[name])
    }
    const left = await prisma.operation.count({ where: { name: { startsWith: 'ZZTEST' } } })
    check('…and nothing of the test is left', left === 0, left)
  }

  // ── The demo's own processes, once migrated ──
  const own = await prisma.operation.findMany({ where: { code: { in: ['OP-CUT', 'OP-CUTQC', 'OP-STI', 'OP-LINEQC', 'OP-FINQC', 'OP-FIN', 'OP-PKG'] } }, select: { code: true, kind: true } })
  const kindOf = Object.fromEntries(own.map((o) => [o.code, o.kind]))
  check('Cutting is cutting', kindOf['OP-CUT'] === 'CUTTING', kindOf['OP-CUT'])
  check('…its checks are checks', ['OP-CUTQC', 'OP-LINEQC', 'OP-FINQC'].every((c) => kindOf[c] === 'QC'), kindOf)
  check('…stitching, finishing and packing are what they say', kindOf['OP-STI'] === 'STITCHING' && kindOf['OP-FIN'] === 'FINISHING' && kindOf['OP-PKG'] === 'PACKING', kindOf)

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
