/**
 * Sending on from in hand needs the stage's material, as recorded work does (28 Dec 2026, the owner: "if material is
 * not issued for that stage then how can user able to record"): refused; a reason without a production manager's
 * right refused; a production manager's reason lets it go, kept as Material pending.
 *
 * On the production test copy lderp_restore_production only (its MO0001, 120 in hand at Stitching, Stitching's
 * material MR-2627-0003 not issued). Every case in a transaction that always throws, so nothing is kept. From apps/api
 * (scratchpad run-prod-check.sh tools check-send-material.ts).
 */

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 500)}` : ''}`)
}
const ROLLBACK = new Error('ROLLBACK')

async function main() {
  const { prisma } = await import('../packages/database/src/index')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_restore_production') {
    console.error(`Refusing to run: ${db} is not the production test copy.`)
    process.exitCode = 2
    return
  }
  const floor = await import('../apps/api/src/services/floor.service')
  const { balancesOf } = await import('../apps/api/src/services/wip.service')
  const { stickersScanned } = await import('./testStickers')
  const user = await prisma.user.findFirstOrThrow({ where: { email: 'test.admin@ldcm.test' }, select: { id: true } })
  const mo = await prisma.manufacturingOrder.findFirstOrThrow({ where: { moNumber: 'LDCM-2627-MO0001' }, select: { id: true, steps: { select: { id: true, name: true, sequence: true }, orderBy: { sequence: 'asc' } } } })
  const stitching = mo.steps.find((s) => s.name === 'Stitching')!
  const next = mo.steps.find((s) => s.sequence > stitching.sequence)!
  const inHand = (await balancesOf(prisma as never, mo.id)).filter((r) => r.stepId === stitching.id && r.bucket === 'WIP' && !r.vendorId && r.qty > 0)
  const total = inHand.reduce((t, r) => t + r.qty, 0)
  console.log(`MO0001: ${total} in hand at Stitching, next ${next.name}`)
  if (!inHand.length) throw new Error('Nothing in hand at Stitching on the test copy')
  const lines = [{ bundleId: inHand[0].bundleId, qty: Math.min(5, inHand[0].qty) }]

  const run = async (label: string, body: (tx: never) => Promise<void>) => {
    try {
      await prisma.$transaction(
        async (tx) => {
          await body(tx as never)
          throw ROLLBACK
        },
        { timeout: 60_000 },
      )
    } catch (e) {
      if (e !== ROLLBACK) check(label, false, (e as Error).message)
    }
  }
  const send = (tx: never, extra: Record<string, unknown>, mayApprove: boolean) =>
    floor.dispatchWithSizes(tx, mo.id, floor.dispatchSchema.parse({ fromStepId: stitching.id, toStepId: next.id, lines, ...extra }), user.id, { mayApprove })
  const codeOf = async (fn: () => Promise<unknown>) => {
    try {
      await fn()
      return 'sent'
    } catch (e) {
      return (e as { code?: string }).code ?? (e as Error).message
    }
  }

  await run('refused without material', async (tx) => {
    await stickersScanned(tx, mo.id)
    const why = await codeOf(() => send(tx, {}, false))
    check('sending 5 pcs on from Stitching with its material not issued is refused (MATERIAL_SHORT)', why === 'MATERIAL_SHORT', why)
  })
  await run('a reason without the right', async (tx) => {
    await stickersScanned(tx, mo.id)
    const why = await codeOf(() => send(tx, { materialReason: 'Store closed today' }, false))
    check('a reason from someone who is not a production manager is refused (NEEDS_APPROVAL)', why === 'NEEDS_APPROVAL', why)
  })
  await run('a production manager allows it', async (tx) => {
    await stickersScanned(tx, mo.id)
    const before = await (tx as typeof prisma).materialPending.count({ where: { moId: mo.id, stepId: stitching.id } })
    const why = await codeOf(() => send(tx, { materialReason: 'Store closed today, trims from the counter' }, true))
    check('a production manager with a reason sends them on', why === 'sent', why)
    const after = await (tx as typeof prisma).materialPending.findMany({ where: { moId: mo.id, stepId: stitching.id }, select: { reason: true } })
    check('… kept as Material pending with that reason', after.length > before && after.every((p) => /Store closed today/.test(p.reason)), after)
  })
  await run('recording work is unchanged', async (tx) => {
    await stickersScanned(tx, mo.id)
    const why = await codeOf(() =>
      floor.recordWork(tx, mo.id, stitching.id, floor.workSchema.parse({ lines: [{ bundleId: lines[0].bundleId, done: lines[0].qty }] }), user.id, { mayApprove: false }),
    )
    check('recording work at Stitching without its material is still refused (MATERIAL_SHORT)', why === 'MATERIAL_SHORT', why)
  })

  console.log(`\n${pass} passed, ${fail} failed · rolled back`)
  process.exitCode = fail ? 1 : 0
  await prisma.$disconnect()
}

void main()
