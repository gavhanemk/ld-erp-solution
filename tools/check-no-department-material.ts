// A BOM material naming no department (29 Dec 2026, the owner's LDC-2627-1024: "Needed 0 pcs", "its process is not a
// stage on this order"): it is counted, and checked, at the process the Materials screen shows for it — not as
// cutting's. Opening pieces put at Stitching have not used a button yet, so the button is still needed for them.
// Everything runs inside one transaction that is rolled back (nothing is kept).
//
//   bash run-prod-check.sh tools check-no-department-material.ts     (the production test copy)
import { prisma } from '../packages/database/src/index'
import { materialPlan } from '../apps/api/src/services/manufacturing.service'
import { materialReady } from '../apps/api/src/services/materialReady.service'

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra = '') => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ' — ' + extra : ''}`)
}
class Rollback extends Error {}

async function main() {
  const host = new URL(process.env.DATABASE_URL ?? '').hostname
  if (host !== 'localhost' && host !== '127.0.0.1') throw new Error('Refusing to run: not a database on this machine.')
  const admin = await prisma.user.findFirstOrThrow({ where: { email: 'test.admin@ldcm.test' }, select: { id: true } })
  const mo = await prisma.manufacturingOrder.findFirstOrThrow({
    where: { moNumber: 'LDCM-2627-MO0001' },
    select: { id: true, steps: { orderBy: { sequence: 'asc' }, select: { id: true, name: true, kind: true } }, lines: { select: { id: true, bomId: true, totalQty: true } } },
  })
  const stitch = mo.steps.find((s) => s.kind === 'STITCHING')
  const bundle = await prisma.productionBundle.findFirst({ where: { moId: mo.id }, select: { id: true, moLineId: true, sizeId: true } })
  const line = mo.lines.find((l) => l.id === bundle?.moLineId) ?? mo.lines[0]
  const bl = await prisma.bOMLine.findFirst({
    where: { bomId: line.bomId ?? '', componentItem: { name: { contains: 'BUTTON', mode: 'insensitive' } }, department: { isNot: null } },
    select: { id: true, componentItemId: true, componentItem: { select: { code: true } } },
  })
  if (!stitch || !bundle || !bl) {
    console.log('fixture missing (MO0001 Stitching step, a bundle, a button on its BOM)')
    process.exit(1)
  }
  const rowOf = async (db: typeof prisma) => (await materialPlan(db, mo.id)).rows.find((r) => r.item.id === bl.componentItemId)!
  const before = await rowOf(prisma)
  console.log(`   ${bl.componentItem.code} with its department: needed ${before.required}`)

  try {
    await prisma.$transaction(
      async (tx) => {
        // Opening pieces at Stitching for the bundle's line (and size): they have been cut, not stitched.
        const ev = await tx.wipEvent.create({ data: { moId: mo.id, type: 'OPENING', createdById: admin.id }, select: { id: true } })
        await tx.wipEntry.create({ data: { eventId: ev.id, eventType: 'OPENING', moId: mo.id, stepId: stitch.id, bundleId: bundle.id, moLineId: bundle.moLineId, sizeId: bundle.sizeId, bucket: 'WIP', qty: 4 } })
        const withDept = await rowOf(tx as never)
        // The same button, its department taken off the BOM line.
        await tx.bOMLine.update({ where: { id: bl.id }, data: { departmentId: null, stageOperationId: null } })
        const noDept = (await materialPlan(tx as never, mo.id)).rows.find((r) => r.item.id === bl.componentItemId && !r.bomDepartment)
        check('with no department it is still needed as with one (opening pieces at Stitching have not used it)', !!noDept && noDept.required === withDept.required && noDept.required > 0, `${noDept?.required} vs ${withDept.required}`)
        const ready = await materialReady(tx as never, mo.id)
        const at = ready.stages.find((s) => s.inHouse.items.some((i) => i.itemId === bl.componentItemId))
        check('it is checked at a stage, not "not a stage on this order"', !ready.noStage.some((x) => x.itemId === bl.componentItemId) && !!at, at?.name ?? 'none')
        throw new Rollback()
      },
      { timeout: 120_000 },
    )
  } catch (e) {
    if (!(e instanceof Rollback)) throw e
  }
  console.log(`\n${pass} passed, ${fail} failed (everything rolled back)`)
  await prisma.$disconnect()
  process.exit(fail ? 1 : 0)
}

void main().catch(async (e) => {
  console.error(e)
  await prisma.$disconnect()
  process.exit(1)
})
