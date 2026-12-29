// One requisition, a status on each material (29 Dec 2026, the owner: "make it sap like but user friendly";
// docs/superpowers/specs/2026-12-29-requisition-line-approval-design.md, part 3): approve all, approve some (the rest
// waits on the same requisition), approve the rest later, refuse one, refuse all, approve less; the store refuses a
// waiting material; a requisition is not issued in full while one waits; a refused material shows on the MO again.
// Everything runs inside one transaction that is rolled back (nothing is kept). Run against a local copy only:
//
//   bash run-prod-check.sh tools check-requisition-approve.ts     (the production test copy)
import { prisma } from '../packages/database/src/index'
import { approveRequisition, refuseRequisition } from '../apps/api/src/services/requisition.service'
import { createRequisition, issueRequisition, reserveForRequisition } from '../apps/api/src/routes/inventory.routes'
import { materialPlan } from '../apps/api/src/services/manufacturing.service'
import { issueFromPackage } from '../apps/api/src/services/requisitionIssue.service'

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
  const user = (email: string) => prisma.user.findFirstOrThrow({ where: { email }, select: { id: true, name: true, role: { select: { name: true } } } })
  const [admin, store] = await Promise.all([user('test.admin@ldcm.test'), user('test.store@ldcm.test')])
  const asAdmin = { id: admin.id, role: 'Super Admin', superAdmin: true }
  const asStore = { id: store.id, role: store.role?.name ?? 'Store', superAdmin: false }
  const adminReq = { id: admin.id, email: '', name: admin.name, roleId: '', role: 'Super Admin', superAdmin: true, permissions: [] } as never
  const [a, b] = await Promise.all(['PAC-001', 'PAC-002'].map((code) => prisma.item.findFirstOrThrow({ where: { code }, select: { id: true, name: true } })))
  const src = await prisma.materialRequisitionLine.findFirstOrThrow({ where: { itemId: a.id }, select: { warehouseId: true, mr: { select: { departmentId: true } } } })

  try {
    await prisma.$transaction(
      async (tx) => {
        const fresh = (lines = [{ itemId: a.id, requestedQty: 60 }, { itemId: b.id, requestedQty: 20 }], warehouseId = src.warehouseId) =>
          createRequisition(
            tx,
            { departmentId: src.mr.departmentId, requiredDate: new Date('2027-01-05'), notes: 'Test requisition for approval by material', lines: lines.map((l) => ({ ...l, warehouseId })) } as never,
            store.id,
          )
        const lineOf = (mr: { lines: Array<{ id: string; itemId: string }> }, itemId: string) => mr.lines.find((l) => l.itemId === itemId)!.id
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
        const read = (id: string) => tx.materialRequisition.findUniqueOrThrow({ where: { id }, include: { lines: true } })
        const approvalOf = (mr: Awaited<ReturnType<typeof read>>, itemId: string) => mr.lines.find((l) => l.itemId === itemId)!

        // ── New lines wait.
        const m1 = await fresh()
        const r0 = await read(m1.id)
        check('a new requisition: every material waits', r0.status === 'PENDING' && r0.lines.every((l) => l.approval === 'PENDING'))
        // ── Everything, as before.
        const all = await attempt(() => approveRequisition(tx, m1.id, {}, asAdmin))
        const r1 = await read(m1.id)
        check('nothing named: every material approved, and the requisition', all.code === null && r1.status === 'APPROVED' && r1.lines.every((l) => l.approval === 'APPROVED' && l.decidedById === admin.id), String(all.code))
        check('…its message is as before', all.out?.message === `${m1.mrNumber} approved.`, all.out?.message)
        const again = await attempt(() => approveRequisition(tx, m1.id, {}, asAdmin))
        check('nothing left waiting: approving again is refused', again.code === 'NOT_PENDING', String(again.code))

        // ── One approved, the other waits on the same requisition; approved later.
        const m2 = await fresh()
        const la = lineOf(m2, a.id)
        const lb = lineOf(m2, b.id)
        const some = await attempt(() => approveRequisition(tx, m2.id, { lines: [{ lineId: la, qty: 60 }] }, asAdmin))
        const r2 = await read(m2.id)
        check('one ticked: the requisition is approved (part approved)', some.code === null && r2.status === 'APPROVED', String(some.code))
        check('…the ticked one approved, the other still waiting, on the same requisition', approvalOf(r2, a.id).approval === 'APPROVED' && approvalOf(r2, b.id).approval === 'PENDING' && r2.lines.length === 2)
        check('…no new requisition is made', (await tx.materialRequisition.count({ where: { notes: { startsWith: 'Split from' } } })) === 0)
        check('…and the message says what waits', !!some.out && /POLY BAG approved\. SUPPORTER still waits for approval\./.test(some.out.message), some.out?.message)
        const approvedAgain = await attempt(() => approveRequisition(tx, m2.id, { lines: [{ lineId: la, qty: 60 }] }, asAdmin))
        check('an approved material cannot be approved again', approvedAgain.code === 'NOT_WAITING', String(approvedAgain.code))

        // ── The store works only on approved materials.
        const issueWaiting = await attempt(() => issueRequisition(tx, m2.id, { lines: [{ lineId: lb, issueQty: 1, warehouseId: src.warehouseId }] } as never, adminReq))
        check('issuing a waiting material is refused by name', issueWaiting.code === 'LINE_NOT_APPROVED', String(issueWaiting.code))
        const holdWaiting = await attempt(() => reserveForRequisition(tx, m2.id, { lines: [{ lineId: lb, warehouseId: src.warehouseId, qty: 1 }] } as never, admin.id))
        check('holding stock for a waiting material is refused', holdWaiting.code === 'LINE_NOT_APPROVED', String(holdWaiting.code))

        const later = await attempt(() => approveRequisition(tx, m2.id, {}, asAdmin))
        const r2b = await read(m2.id)
        check('the waiting one approved later, under the same number', later.code === null && r2b.lines.every((l) => l.approval === 'APPROVED'), String(later.code))

        // ── Refuse one, with a reason.
        const m3 = await fresh()
        const noWhy = await attempt(() => approveRequisition(tx, m3.id, { lines: [{ lineId: lineOf(m3, a.id), qty: 60 }], refuse: [{ lineId: lineOf(m3, b.id), reason: ' ' }] }, asAdmin))
        check('refusing without a reason is refused', noWhy.code === 'NO_REASON', String(noWhy.code))
        const one = await attempt(() => approveRequisition(tx, m3.id, { lines: [{ lineId: lineOf(m3, a.id), qty: 60 }], refuse: [{ lineId: lineOf(m3, b.id), reason: 'Not on this buyer' }] }, asAdmin))
        const r3 = await read(m3.id)
        const refused = approvalOf(r3, b.id)
        check('one approved, one refused: the requisition stays approved', one.code === null && r3.status === 'APPROVED' && refused.approval === 'REJECTED' && refused.refuseReason === 'Not on this buyer', String(one.code))
        check('…and the message says so', !!one.out && /POLY BAG approved\. SUPPORTER refused\./.test(one.out.message), one.out?.message)

        // ── Refuse all.
        const m4 = await fresh()
        const ownRefuse = await attempt(() => refuseRequisition(tx, m4.id, 'Raised twice by mistake', asStore))
        const r4 = await read(m4.id)
        check('refusing every material: the requisition is refused, with the reason', ownRefuse.code === null && r4.status === 'REJECTED' && r4.rejectionReason === 'Raised twice by mistake' && r4.lines.every((l) => l.approval === 'REJECTED'), String(ownRefuse.code))

        // ── Less than asked, and what is refused.
        const m5 = await fresh()
        const less = await attempt(() => approveRequisition(tx, m5.id, { lines: [{ lineId: lineOf(m5, a.id), qty: 40 }, { lineId: lineOf(m5, b.id), qty: 20 }] }, asAdmin))
        const r5 = await read(m5.id)
        check('approved less: the line asks for what was approved', less.code === null && Number(approvalOf(r5, a.id).requestedQty) === 40, String(less.code))
        check('…and the message says how much of what', !!less.out && less.out.message.includes('(40 of 60 pcs)'), less.out?.message)
        const m6 = await fresh()
        const cases: Array<[string, string, Parameters<typeof approveRequisition>[2], typeof asAdmin]> = [
          ['more than was asked is refused', 'QTY_ABOVE_ASKED', { lines: [{ lineId: lineOf(m6, a.id), qty: 61 }] }, asAdmin],
          ['2.5 pieces is refused', 'QTY_NOT_IN_UNIT', { lines: [{ lineId: lineOf(m6, a.id), qty: 2.5 }] }, asAdmin],
          ['nothing ticked is refused', 'NOTHING_TICKED', { lines: [] }, asAdmin],
          ["another requisition's line is refused", 'NOT_ON_REQUISITION', { lines: [{ lineId: 'nope', qty: 1 }] }, asAdmin],
          ['the person who raised it cannot approve it', 'SELF_APPROVAL', { lines: [{ lineId: lineOf(m6, a.id), qty: 60 }] }, asStore],
        ]
        for (const [label, code, body, by] of cases) {
          const r = await attempt(() => approveRequisition(tx, m6.id, body, by))
          check(label, r.code === code, String(r.code))
        }
        const r6 = await read(m6.id)
        check('…and after all of those it is still waiting, whole', r6.status === 'PENDING' && r6.lines.every((l) => l.approval === 'PENDING'))

        // ── Not issued in full while a material waits: an approved one issued in full by its sticker (as a scan does),
        // the other waiting. The oldest sticker of an item in a store that issues, tried until one goes.
        const pkgs = await tx.$queryRaw<Array<{ id: string; itemId: string; warehouseId: string }>>`
          SELECT DISTINCT ON (p."itemId") p.id, p."itemId", p."warehouseId"
          FROM ld_erp.stock_packages p JOIN ld_erp.warehouses w ON w.id = p."warehouseId"
          WHERE p.status = 'IN_STOCK' AND p.qty >= 1 AND p.ownership = 'OWNED' AND w."isActive"
          ORDER BY p."itemId", p."createdAt" ASC, p.code ASC LIMIT 25`
        let tried = false
        for (const pk of pkgs) {
          const m7 = await attempt(() => fresh([{ itemId: pk.itemId, requestedQty: 1 }, { itemId: b.id, requestedQty: 5 }], pk.warehouseId))
          if (!m7.out) continue
          const mr7 = m7.out
          await approveRequisition(tx, mr7.id, { lines: [{ lineId: lineOf(mr7, pk.itemId), qty: 1 }] }, asAdmin)
          const issued = await attempt(() => issueFromPackage(tx, pk.id, { mrId: mr7.id, lineId: lineOf(mr7, pk.itemId), qty: 1 }, adminReq))
          if (issued.code) continue
          const r7 = await read(mr7.id)
          check('the approved material issued in full, the other waiting: not issued in full', !r7.issuedAt && Number(approvalOf(r7, pk.itemId).issuedQty) === 1, `issuedAt ${r7.issuedAt}`)
          tried = true
          break
        }
        if (!tried) console.log('   (no sticker to issue: skipped the issued-in-full case)')

        // ── A refused material shows on the MO again as still to ask for (the owner's MO0002, MR-2627-0007).
        const mo = await tx.manufacturingOrder.findFirst({ where: { moNumber: 'LDCM-2627-MO0002' }, select: { id: true } })
        const sup = mo ? await tx.materialRequisitionLine.findFirst({ where: { item: { code: 'PAC-002' }, approval: 'PENDING', mr: { moId: mo.id } }, select: { id: true, mrId: true } }) : null
        if (mo && sup) {
          const before = (await materialPlan(tx, mo.id)).rows.find((r) => r.item.code === 'PAC-002')!
          await refuseRequisition(tx, sup.mrId, 'Check: refused', asAdmin)
          const after = (await materialPlan(tx, mo.id)).rows.find((r) => r.item.code === 'PAC-002')!
          check('a refused material shows on the MO as still to ask for', before.toRequest === 0 && after.toRequest > 0, `${before.toRequest} → ${after.toRequest}`)
        } else console.log('   (MR-2627-0007 not waiting: skipped the MO case)')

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
