/**
 * Puts Job Work Out's loss reasons (owner, 12 Dec 2026) on the demo database,
 * without running the whole demo seed: packages/database/prisma/jobWorkLossReasons.ts.
 * A reason already there by name is left as it is; one seeded under a name
 * since changed is renamed, not added again. Demo only: live gets its reasons
 * by hand in Masters → Loss Reasons.
 *
 *   DATABASE_URL=… npx tsx tools/seed-job-work-loss-reasons.ts
 */
import { prisma } from '../packages/database/src/index'
import { JOB_WORK_LOSS_REASONS, RENAMED_LOSS_REASONS } from '../packages/database/prisma/jobWorkLossReasons'

async function main() {
  const [{ current_database: db }] = await prisma.$queryRaw<{ current_database: string }[]>`select current_database()`
  if (db !== 'lderp_demo') {
    console.error(`Refusing: ${db} is not the demo database. Live gets its loss reasons by hand in Masters → Loss Reasons.`)
    process.exitCode = 2
    return
  }
  // Renamed since first seeded: the same reason under its new name, so what was recorded against it keeps it.
  let renamed = 0
  for (const [was, now] of RENAMED_LOSS_REASONS) {
    const old = await prisma.lossReason.findUnique({ where: { name: was }, select: { id: true } })
    if (!old || (await prisma.lossReason.findUnique({ where: { name: now }, select: { id: true } }))) continue
    await prisma.lossReason.update({ where: { id: old.id }, data: { name: now } })
    renamed++
  }
  let made = 0
  for (const [i, [name, paidBy, appliesTo]] of JOB_WORK_LOSS_REASONS.entries()) {
    const had = await prisma.lossReason.findUnique({ where: { name }, select: { id: true } })
    if (had) continue
    await prisma.lossReason.create({ data: { name, paidBy, appliesTo, sortOrder: 200 + i * 10 } })
    made++
  }
  console.log(`Job work loss reasons on ${db}: ${renamed} renamed, ${made} added, ${JOB_WORK_LOSS_REASONS.length - made} already there.`)
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
