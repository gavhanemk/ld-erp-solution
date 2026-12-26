/**
 * Material ready by stage (26 Dec 2026, docs/superpowers/specs/2026-12-26-material-ready-by-stage-design.md).
 *
 *   npx tsx tools/check-material-ready.ts --pure      the rules alone, no database
 *
 * Without --pure, on the production test copy lderp_restore_production only, inside one transaction that always
 * throws, so nothing is kept. From apps/api, with DATABASE_URL set to that copy.
 */
let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 700)}` : ''}`)
}

async function pure() {
  const shared = (await import('../packages/shared/src/index')) as Record<string, unknown>
  type Step = { operationId: string; departmentId: string; sequence: number; name: string }
  const options = shared.bomStageOptions as ((steps: Step[], departmentId: string | null) => Array<{ operationId: string; name: string }>) | undefined
  const pick = shared.bomStageFor as ((o: Array<{ operationId: string; name: string }>, chosen: string | null) => { operationId: string | null; chosen: boolean; last: boolean }) | undefined
  if (!options || !pick) {
    check('bomStageOptions and bomStageFor are in the shared package', false, 'not written yet')
    return
  }
  const route: Step[] = [
    { operationId: 'cut', departmentId: 'd-cut', sequence: 1, name: 'Cutting' },
    { operationId: 'sti', departmentId: 'd-sti', sequence: 3, name: 'Stitching' },
    { operationId: 'fus', departmentId: 'd-fus', sequence: 2, name: 'Fusing' },
    { operationId: 'pkg', departmentId: 'd-pack', sequence: 8, name: 'Packing' },
    { operationId: 'fqc', departmentId: 'd-pack', sequence: 7, name: 'Final QC' },
  ]
  const sti = pick(options(route, 'd-sti'), null)
  check('a department with one stage: filled in (Stitching), not "the last"', sti.operationId === 'sti' && !sti.chosen && !sti.last, sti)
  const pack = options(route, 'd-pack')
  check('a department with two stages: both offered, in route order (Final QC, Packing)', pack.map((o) => o.name).join(',') === 'Final QC,Packing', pack)
  const none = pick(pack, null)
  check('… none chosen: the department\'s last stage (Packing), said as the last', none.operationId === 'pkg' && none.last && !none.chosen, none)
  const fqc = pick(pack, 'fqc')
  check('… Final QC chosen: Final QC', fqc.operationId === 'fqc' && fqc.chosen && !fqc.last, fqc)
  const stray = pick(pack, 'sti')
  check('… a chosen stage of another department: back to the last (Packing)', stray.operationId === 'pkg' && stray.last, stray)
  const nodept = pick(options(route, null), null)
  check('no department: no stage', nodept.operationId === null, nodept)
  const off = pick(options(route, 'd-kaj'), null)
  check('a department not on the routing: no stage', off.operationId === null, off)
}

async function database() {
  const { prisma } = await import('../packages/database/src/index')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_restore_production') {
    console.error(`Refusing to run: ${db} is not the production test copy.`)
    process.exitCode = 2
    return
  }
  const { priceBomLines, toLineCreate } = await import('../apps/api/src/services/bom.service')
  const mo = await prisma.manufacturingOrder.findFirstOrThrow({ where: { moNumber: 'LDCM-2627-MO0001' }, select: { id: true, lines: { select: { bomId: true } } } })
  const bomId = mo.lines[0].bomId!
  const ROLLBACK = new Error('ROLLBACK')
  try {
    await prisma.$transaction(
      async (tx) => {
        // ── The BOM item's stage and "must be issued", saved as the BOM window saves a line.
        const wash = await tx.bOMLine.findFirstOrThrow({ where: { bomId, componentItem: { code: 'RAW-001' } }, select: { componentItemId: true, departmentId: true } })
        const fqc = await tx.operation.findFirstOrThrow({ where: { code: 'OP-FINQC' }, select: { id: true } })
        const { priced } = await priceBomLines(tx, [{ componentItemId: wash.componentItemId, departmentId: wash.departmentId, qtyPerUnit: 1, stageOperationId: fqc.id, mustIssue: false }])
        const made = await tx.bOMLine.create({ data: { ...toLineCreate(priced[0]), bomId }, select: { stageOperationId: true, mustIssue: true } })
        check('a BOM line saved with a stage and "must be issued" off keeps both', made.stageOperationId === fqc.id && made.mustIssue === false, made)
        const { priced: plain } = await priceBomLines(tx, [{ componentItemId: wash.componentItemId, departmentId: wash.departmentId, qtyPerUnit: 1 }])
        const def = await tx.bOMLine.create({ data: { ...toLineCreate(plain[0]), bomId }, select: { stageOperationId: true, mustIssue: true } })
        check('… a line saved without them: no stage chosen, must be issued (the default)', def.stageOperationId === null && def.mustIssue === true, def)
        const old = await tx.bOMLine.count({ where: { bomId, mustIssue: false } })
        check('… lines saved before this: all "must be issued"', old === 1, old)

        throw ROLLBACK
      },
      { timeout: 300_000, maxWait: 30_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  console.log('(rolled back: nothing kept)')
  await prisma.$disconnect()
}

async function main() {
  await pure()
  if (!process.argv.includes('--pure')) await database()
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}
main().catch((e) => {
  console.error(e)
  process.exit(1)
})
