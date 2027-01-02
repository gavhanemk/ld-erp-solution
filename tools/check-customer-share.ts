/**
 * The customer's share of a material, on an MO made from their material (owner, 2 Jan 2027): what the order has
 * already taken of theirs — sent to its job worker, issued on its requisitions — counts as theirs, so a send does not
 * turn the rest into ours. Test copy's LDCM-2627-MO0004: 60 m of Test customer's fabric came in, 50 m went to Test
 * Washing House, 10 m is still on the rack; its plan must read 50 m theirs, all sent, and nothing of ours.
 *
 *   MO=LDCM-2627-MO0004 ITEM=FAB-023/WT npx tsx tools/check-customer-share.ts
 *
 * Reads only, on a local copy only.
 */
let passed = 0
let failed = 0
const check = (what: string, ok: boolean, got?: unknown) => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${ok ? '' : `  — got ${JSON.stringify(got)}`}`)
}

async function main() {
  const { prisma } = await import('../packages/database/src/index')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_restore_production' && db !== 'lderp_demo') {
    console.log(`Refusing to run on ${db}: a local copy only.`)
    process.exitCode = 2
    await prisma.$disconnect()
    return
  }
  const { materialPlan } = await import('../apps/api/src/services/manufacturing.service')
  const out = await import('../apps/api/src/services/moJobWorkOut.service')
  const moNumber = process.env.MO || 'LDCM-2627-MO0004'
  const code = process.env.ITEM || 'FAB-023/WT'
  const mo = await prisma.manufacturingOrder.findUniqueOrThrow({ where: { moNumber }, select: { id: true } })
  const plan = await materialPlan(prisma, mo.id)
  const rows = plan.rows.filter((r) => r.item.code === code)
  const theirs = rows.filter((r) => r.ownership === 'CUSTOMER_OWNED').reduce((t, r) => t + r.required, 0)
  const ours = rows.filter((r) => r.ownership === 'OWNED').reduce((t, r) => t + r.required, 0)
  console.log(`      (${moNumber} ${code}: theirs ${theirs}, ours ${ours})`)
  check(`${code} is all the customer's: 50 m theirs`, Math.abs(theirs - 50) < 1e-6, { theirs, ours })
  check('…none of it ours', ours < 1e-6, { ours })
  const lines = (await out.jobWorkOutPlan(prisma, mo.id)).lines.filter((l) => rows.some((r) => r.item.id === l.itemId))
  check('…and its Job Work Out has nothing left to send or request', lines.every((l) => l.owed <= 1e-6 && l.toRequest <= 1e-6), lines)
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exitCode = failed ? 1 : 0
  await prisma.$disconnect()
}
main()
