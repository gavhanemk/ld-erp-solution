// Requisition approval material by material (29 Dec 2026, the owner; docs/superpowers/specs/2026-12-29-requisition-line-
// approval-design.md): approve all, approve some (the rest waits in a new requisition), approve less, and what is refused.
// Everything runs inside one transaction that is rolled back (nothing is kept). Run against a local copy only:
//
//   bash run-prod-check.sh tools check-requisition-approve.ts     (the production test copy)
import { prisma } from '../packages/database/src/index'
import { approveRequisition } from '../apps/api/src/services/requisition.service'
import { createRequisition } from '../apps/api/src/routes/inventory.routes'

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
  const user = (email: string) => prisma.user.findFirstOrThrow({ where: { email }, select: { id: true, role: { select: { name: true } } } })
  const [admin, store] = await Promise.all([user('test.admin@ldcm.test'), user('test.store@ldcm.test')])
  const asAdmin = { id: admin.id, role: 'Super Admin', superAdmin: true }
  const asStore = { id: store.id, role: store.role?.name ?? 'Store', superAdmin: false }
  // Two pieces items from one general store, as an MO's Packing requisition asks for them.
  const [a, b] = await Promise.all(['PAC-001', 'PAC-002'].map((code) => prisma.item.findFirstOrThrow({ where: { code }, select: { id: true, name: true } })))
  const src = await prisma.materialRequisitionLine.findFirstOrThrow({ where: { itemId: a.id }, select: { warehouseId: true, mr: { select: { departmentId: true } } } })

  try {
    await prisma.$transaction(
      async (tx) => {
        const fresh = (by = store.id) =>
          createRequisition(
            tx,
            {
              departmentId: src.mr.departmentId,
              requiredDate: new Date('2027-01-05'),
              notes: 'Test requisition for approval by material',
              lines: [
                { itemId: a.id, requestedQty: 60, warehouseId: src.warehouseId },
                { itemId: b.id, requestedQty: 20, warehouseId: src.warehouseId },
              ],
            } as never,
            by,
          )
        const lineOf = (mr: { lines: Array<{ id: string; itemId: string }> }, itemId: string) => mr.lines.find((l) => l.itemId === itemId)!.id
        const attempt = async (run: () => Promise<unknown>) => {
          await tx.$executeRawUnsafe('SAVEPOINT r')
          try {
            const out = await run()
            await tx.$executeRawUnsafe('RELEASE SAVEPOINT r')
            return { code: null as string | null, out: out as Awaited<ReturnType<typeof approveRequisition>> }
          } catch (e) {
            await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT r')
            return { code: ((e as { code?: string }).code ?? `ERROR ${(e as Error).message}`) as string | null, out: null }
          }
        }
        const read = (id: string) => tx.materialRequisition.findUniqueOrThrow({ where: { id }, include: { lines: true } })

        // ── Everything, at what was asked: as before.
        const m1 = await fresh()
        const all = await attempt(() => approveRequisition(tx, m1.id, {}, asAdmin))
        const r1 = await read(m1.id)
        check('no lines sent: the whole requisition is approved', all.code === null && r1.status === 'APPROVED' && r1.lines.length === 2 && all.out!.split === null, String(all.code))
        check('…its message is as before', all.out?.message === `${m1.mrNumber} approved.`, all.out?.message)
        const again = await attempt(() => approveRequisition(tx, m1.id, {}, asAdmin))
        check('approved twice: the second is refused', again.code === 'NOT_PENDING', String(again.code))

        // ── One approved, the other waits in a new requisition.
        const m2 = await fresh()
        const la = lineOf(m2, a.id)
        const lb = lineOf(m2, b.id)
        const some = await attempt(() => approveRequisition(tx, m2.id, { lines: [{ lineId: la, qty: 60 }] }, asAdmin))
        const r2 = await read(m2.id)
        check('one ticked: it is approved on the requisition', some.code === null && r2.status === 'APPROVED' && r2.lines.length === 1 && r2.lines[0].id === la, String(some.code))
        const split = some.out?.split ? await read(some.out.split.id) : null
        check('…the other waits in a new requisition, the same line', !!split && split.status === 'PENDING' && split.lines.length === 1 && split.lines[0].id === lb)
        check(
          '…with the same department, order, raiser and date',
          !!split && split.departmentId === r2.departmentId && split.moId === r2.moId && split.soId === r2.soId && split.raisedById === store.id && split.requiredDate?.getTime() === r2.requiredDate?.getTime(),
        )
        check('…numbered on its own, its note saying where it came from', !!split && split.mrNumber !== r2.mrNumber && (split.notes ?? '').startsWith(`Split from ${r2.mrNumber}`), split?.notes ?? '')
        check('…and the message says so', !!some.out && some.out.message.includes(`waits for approval in ${split?.mrNumber}`), some.out?.message)

        // ── Less than asked.
        const m3 = await fresh()
        const less = await attempt(() =>
          approveRequisition(tx, m3.id, { lines: [{ lineId: lineOf(m3, a.id), qty: 40 }, { lineId: lineOf(m3, b.id), qty: 20 }] }, asAdmin),
        )
        const r3 = await read(m3.id)
        const cut = r3.lines.find((l) => l.itemId === a.id)!
        check('approved less: the line asks for what was approved', less.code === null && Number(cut.requestedQty) === 40 && less.out!.split === null, String(less.code))
        check('…and the message says how much of what', !!less.out && less.out.message.includes('(40 of 60 pcs)'), less.out?.message)

        // ── What is refused.
        const m4 = await fresh()
        const above = await attempt(() => approveRequisition(tx, m4.id, { lines: [{ lineId: lineOf(m4, a.id), qty: 61 }] }, asAdmin))
        check('more than was asked is refused', above.code === 'QTY_ABOVE_ASKED', String(above.code))
        const half = await attempt(() => approveRequisition(tx, m4.id, { lines: [{ lineId: lineOf(m4, a.id), qty: 2.5 }] }, asAdmin))
        check('2.5 pieces is refused', half.code === 'QTY_NOT_IN_UNIT', String(half.code))
        const none = await attempt(() => approveRequisition(tx, m4.id, { lines: [] }, asAdmin))
        check('nothing ticked is refused', none.code === 'NOTHING_TICKED', String(none.code))
        const other = await attempt(() => approveRequisition(tx, m4.id, { lines: [{ lineId: 'nope', qty: 1 }] }, asAdmin))
        check("another requisition's line is refused", other.code === 'NOT_ON_REQUISITION', String(other.code))
        const r4 = await read(m4.id)
        check('…and after all of those it is still pending, whole', r4.status === 'PENDING' && r4.lines.length === 2)
        const self = await attempt(() => approveRequisition(tx, m4.id, { lines: [{ lineId: lineOf(m4, a.id), qty: 60 }] }, asStore))
        check('the person who raised it cannot approve it', self.code === 'SELF_APPROVAL', String(self.code))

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
