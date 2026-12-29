// A material not needed on an order (29 Dec 2026, the owner; docs/superpowers/specs/2026-12-29-requisition-line-
// approval-design.md, part 2): the MO stops asking for it, its requisitions let it go, its stage stops waiting for it,
// and Needed again brings it back. Everything runs inside one transaction that is rolled back (nothing is kept).
// Needs the test copy's LDCM-2627-MO0002 with its Packing and Stitching requisitions still pending.
//
//   bash run-prod-check.sh tools check-not-needed.ts     (the production test copy)
import { prisma } from '../packages/database/src/index'
import { materialPlan } from '../apps/api/src/services/manufacturing.service'
import { materialReady } from '../apps/api/src/services/materialReady.service'
import { markNotNeeded, undoNotNeeded } from '../apps/api/src/services/materialNotNeeded.service'
import { approveRequisition } from '../apps/api/src/services/requisition.service'
import { raiseRequisitions } from '../apps/api/src/routes/production.routes'

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra = '') => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ' — ' + extra : ''}`)
}
class Rollback extends Error {}

function refuseUnlessLocal() {
  for (const name of ['DATABASE_URL', 'DIRECT_URL'] as const) {
    const url = process.env[name]
    if (!url && name === 'DIRECT_URL') continue
    let host = ''
    try {
      host = new URL(url ?? '').hostname
    } catch {
      host = ''
    }
    if (host !== 'localhost' && host !== '127.0.0.1') throw new Error(`Refusing to run: ${name} points at "${host || 'nothing'}", not a database on this machine.`)
  }
}

async function main() {
  refuseUnlessLocal()
  const admin = await prisma.user.findFirstOrThrow({ where: { email: 'test.admin@ldcm.test' }, select: { id: true } })
  const asAdmin = { id: admin.id, role: 'Super Admin', superAdmin: true }
  const mo = await prisma.manufacturingOrder.findFirstOrThrow({ where: { moNumber: 'LDCM-2627-MO0002' }, select: { id: true, moNumber: true } })

  try {
    await prisma.$transaction(
      async (tx) => {
        const attempt = async <T>(run: () => Promise<T>) => {
          await tx.$executeRawUnsafe('SAVEPOINT r')
          try {
            const out = await run()
            await tx.$executeRawUnsafe('RELEASE SAVEPOINT r')
            return { code: null as string | null, out }
          } catch (e) {
            await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT r')
            return { code: ((e as { code?: string }).code ?? `ERROR ${(e as Error).message}`) as string | null, out: null as T | null }
          }
        }
        const rowOf = async (code: string) => (await materialPlan(tx, mo.id)).rows.filter((r) => r.item.code === code)
        const pendingLine = (code: string) =>
          tx.materialRequisitionLine.findFirst({ where: { item: { code }, mr: { moId: mo.id, status: 'PENDING', closedAt: null } }, include: { mr: { include: { lines: true } } } })

        // ── The Supporter, on a pending requisition with the Poly Bag: marked from the requisition's line.
        const sup = await pendingLine('PAC-002')
        check('fixture: the Supporter is on a pending requisition of the MO', !!sup, 'run it before approving MR-2627-0007')
        if (!sup) throw new Rollback()
        const noReason = await attempt(() => markNotNeeded(tx, mo.id, { mrLineId: sup.id, reason: ' ' }, admin.id))
        check('no reason: refused', noReason.code === 'NO_REASON', String(noReason.code))
        const marked = await attempt(() => markNotNeeded(tx, mo.id, { mrLineId: sup.id, reason: 'Buyer does not want a supporter' }, admin.id))
        check('marked not needed from its requisition line', marked.code === null, String(marked.code))
        console.log('   ', marked.out?.message)
        const [row] = await rowOf('PAC-002')
        check('the MO asks for no more of it', !!row && row.toRequest === 0 && row.short === 0, JSON.stringify({ toRequest: row?.toRequest, short: row?.short }))
        check('…and says why, and who', row?.notNeeded?.reason === 'Buyer does not want a supporter' && !!row?.notNeeded?.by, JSON.stringify(row?.notNeeded))
        const gone = await tx.materialRequisitionLine.findUnique({ where: { id: sup.id } })
        const stillThere = await tx.materialRequisition.findUniqueOrThrow({ where: { id: sup.mrId }, include: { lines: true } })
        check('its pending line is taken off the requisition', !gone, gone ? `still asks ${gone.requestedQty}` : '')
        check('…the rest of that requisition stays as it was', stillThere.status === 'PENDING' && !stillThere.closedAt && stillThere.lines.length === sup.mr.lines.length - 1)
        // MO0002 is not on the floor yet (no stages): the stage is checked on an order that is.
        const floorMos = await tx.manufacturingOrder.findMany({ where: { status: { in: ['RELEASED', 'CUTTING', 'STITCHING', 'FINISHING', 'QC', 'PACKING'] }, steps: { some: {} } }, select: { id: true, moNumber: true } })
        let staged = false
        for (const f of floorMos) {
          const before = await materialReady(tx, f.id)
          const hit = before.stages.flatMap((s) => s.inHouse.items.filter((i) => i.mustIssue).map((i) => ({ s, i })))[0]
          if (!hit) continue
          const fr = (await materialPlan(tx, f.id)).rows.find((r) => r.item.id === hit.i.itemId)
          if (!fr) continue
          const m = await attempt(() => markNotNeeded(tx, f.id, { itemId: fr.item.id, bomDepartmentId: fr.bomDepartment?.id ?? '', reason: 'Stage check' }, admin.id))
          if (m.code) continue
          const after = await materialReady(tx, f.id)
          const it = after.stages.find((s) => s.stepId === hit.s.stepId)!.inHouse
          const mine = it.items.find((i) => i.itemId === hit.i.itemId)!
          check(`its stage does not wait for it (${f.moNumber}, ${hit.s.name}, ${hit.i.code})`, mine.notNeeded === true && !mine.mustIssue && !it.short.some((i) => i.itemId === hit.i.itemId))
          staged = true
          break
        }
        if (!staged) console.log('   (no order on the floor with a stage material: skipped the stage case)')
        const twice = await attempt(() => markNotNeeded(tx, mo.id, { itemId: row.item.id, bomDepartmentId: row.bomDepartment?.id ?? '', reason: 'again' }, admin.id))
        check('marked twice: refused', twice.code === 'ALREADY_NOT_NEEDED', String(twice.code))
        const raise = await attempt(() =>
          raiseRequisitions(tx, mo.id, { lines: [{ itemId: row.item.id, warehouseId: sup.warehouseId, qty: 1, ownership: row.ownership }] } as never, admin.id),
        )
        check('raising a requisition for it is refused', raise.code === 'NOT_NEEDED', String(raise.code))

        // ── Needed again: the MO asks for it again.
        const undo = await attempt(() => undoNotNeeded(tx, mo.id, { itemId: row.item.id, bomDepartmentId: row.bomDepartment?.id ?? '' }))
        const [back] = await rowOf('PAC-002')
        check('needed again: the MO asks for it again', undo.code === null && !back.notNeeded && back.toRequest > 0, `${undo.code} toRequest ${back?.toRequest}`)
        const undoTwice = await attempt(() => undoNotNeeded(tx, mo.id, { itemId: row.item.id, bomDepartmentId: row.bomDepartment?.id ?? '' }))
        check('needed again twice: refused', undoTwice.code === 'NOT_MARKED', String(undoTwice.code))

        // ── A requisition whose only material is let go is closed.
        const cut = await pendingLine('FAB-002/WT')
        if (cut && cut.mr.lines.length === 1) {
          await attempt(() => markNotNeeded(tx, mo.id, { mrLineId: cut.id, reason: 'Customer sends it cut' }, admin.id))
          const mr = await tx.materialRequisition.findUniqueOrThrow({ where: { id: cut.mrId } })
          check('a requisition left with nothing is closed, with the reason', !!mr.closedAt && (mr.closeReason ?? '').includes('Customer sends it cut'), mr.closeReason ?? '')
        } else console.log('   (no one-material pending requisition: skipped the close case)')

        // ── On an approved requisition the line asks for what was issued (nothing here), and is not taken off.
        const placket = await pendingLine('TRI-015')
        if (placket) {
          await approveRequisition(tx, placket.mrId, {}, asAdmin)
          const m = await attempt(() => markNotNeeded(tx, mo.id, { mrLineId: placket.id, reason: 'Not on this buyer' }, admin.id))
          const l = await tx.materialRequisitionLine.findUnique({ where: { id: placket.id } })
          check('approved: the line stays, asking only for what was issued', m.code === null && !!l && Number(l.requestedQty) === Number(l.issuedQty), `${m.code} ${l?.requestedQty}/${l?.issuedQty}`)
        } else console.log('   (no pending Placket Patti line: skipped the approved case)')

        throw new Rollback()
      },
      { timeout: 180_000 },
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
