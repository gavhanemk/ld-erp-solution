// Added without scanning (26 Dec 2026, the owner's "manual entry"), inside one transaction that always throws
// (nothing is kept): a sticker confirmed without a scan reads "Confirmed without scan" until its first real scan
// makes it "Scanned" — on Confirm stickers, and on any floor entry that scanned it; a send takes a bundle added
// without scanning as it takes a scanned one, and still refuses one only picked; the schema takes "MANUAL" only with
// a reason. Run it from apps/api against the demo database (or a copy of it), named explicitly:
//
//   cd apps/api
//   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_demo?schema=ld_erp" \
//   DIRECT_URL="postgresql://postgres:demo@localhost:5433/lderp_demo?schema=ld_erp" \
//   npx tsx ../../tools/check-no-scan.ts
import { prisma } from '../packages/database/src/index'
import { confirmOnSend, confirmSticker } from '../apps/api/src/services/sticker/confirm.service'
import { captureFields, manualWhy } from '../apps/api/src/services/sticker/floorCapture'
import { balancesOf, postEvent } from '../apps/api/src/services/wip.service'
import { z } from 'zod'

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra = '') => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ' — ' + extra : ''}`)
}
const ROLLBACK = new Error('ROLLBACK')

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
  const user = await prisma.user.findFirstOrThrow({ select: { id: true } })
  try {
    await prisma.$transaction(
      async (tx) => {
        const refused = async (run: () => Promise<unknown>) => {
          await tx.$executeRawUnsafe('SAVEPOINT r')
          try {
            await run()
            await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT r')
            return null
          } catch (e) {
            await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT r')
            return (e as { code?: string }).code ?? 'ERROR'
          }
        }
        // ── The schema: "MANUAL" only with a reason ──
        const schema = z.object(captureFields)
        check('schema: a bundle added without scanning, with why, is taken', schema.safeParse({ addedHow: { b1: { how: 'MANUAL', why: 'No scanner here' } } }).success)
        check('schema: without a reason it is refused', !schema.safeParse({ addedHow: { b1: { how: 'MANUAL', why: '' } } }).success)
        check('schema: scanned, picked and typed still taken', schema.safeParse({ addedHow: { a: 'SCANNED', b: 'PICKED', c: 'TYPED' } }).success)
        check('manualWhy reads the reason, and nothing from a scan', manualWhy({ how: 'MANUAL', why: 'Urgent' }) === 'Urgent' && manualWhy('SCANNED') === null)

        // ── A bundle on the floor, its sticker not confirmed yet ──
        // One with pieces on our floor, so a floor entry can scan it below.
        const held = await tx.wipEntry.groupBy({ by: ['bundleId'], where: { vendorId: null, bucket: { in: ['WIP', 'DONE'] }, bundle: { cuttingOrder: { status: { not: 'CANCELLED' } } } }, _sum: { qty: true }, orderBy: { bundleId: 'asc' } })
        const onFloor = held.find((h) => (h._sum.qty ?? 0) > 0)
        const b = onFloor ? await tx.productionBundle.findUnique({ where: { id: onFloor.bundleId }, select: { id: true, code: true, moId: true } }) : null
        if (!b) throw new Error('No bundle on the floor in the demo database')
        await tx.productionBundle.update({ where: { id: b.id }, data: { confirmedAt: null, confirmedHow: null, confirmedById: null } })

        // ── Confirm stickers ──
        const m1 = await confirmSticker(tx, { code: b.code, moId: b.moId, why: 'Sticker damaged or missing' }, user.id)
        check('Confirm stickers without a scan: "MANUAL"', !m1.already && m1.bundle.confirmedHow === 'MANUAL')
        const m2 = await confirmSticker(tx, { code: b.code, moId: b.moId, why: 'Again' }, user.id)
        check('… again without a scan: already confirmed, still "MANUAL"', m2.already && m2.bundle.confirmedHow === 'MANUAL')
        const s1 = await confirmSticker(tx, { code: b.code, moId: b.moId }, user.id)
        check('… the first real scan makes it "Scanned"', !s1.already && s1.bundle.confirmedHow === 'SCANNED')
        const s2 = await confirmSticker(tx, { code: b.code, moId: b.moId }, user.id)
        check('… a second scan changes nothing', s2.already && s2.bundle.confirmedHow === 'SCANNED')

        // ── A send: added without scanning confirms it as "MANUAL"; only picked is still refused ──
        await tx.productionBundle.update({ where: { id: b.id }, data: { confirmedAt: null, confirmedHow: null } })
        const one = [{ id: b.id, code: b.code, confirmedAt: null }]
        check('send: a bundle only picked, not confirmed, is still refused', (await refused(() => confirmOnSend(tx, one, { [b.id]: 'PICKED' }, user.id))) === 'STICKER_NOT_CONFIRMED')
        await confirmOnSend(tx, one, { [b.id]: { how: 'MANUAL', why: 'No scanner here' } }, user.id)
        check('send: added without scanning confirms it as "MANUAL"', (await tx.productionBundle.findUniqueOrThrow({ where: { id: b.id } })).confirmedHow === 'MANUAL')

        // ── Any floor entry that scanned it makes it "Scanned" ──
        const at = (await balancesOf(tx, b.moId)).find((r) => r.bundleId === b.id && r.qty > 0 && !r.vendorId && (r.bucket === 'WIP' || r.bucket === 'DONE'))
        if (at) {
          await postEvent(tx, {
            moId: b.moId,
            type: 'PROCESS',
            stepId: at.stepId,
            createdById: user.id,
            addedHow: { [b.id]: 'SCANNED' },
            moves: [
              { stepId: at.stepId, bundleId: b.id, bucket: at.bucket, qty: -1 },
              { stepId: at.stepId, bundleId: b.id, bucket: at.bucket === 'WIP' ? 'DONE' : 'WIP', qty: 1 },
            ],
          })
          check('a floor entry that scanned it: "Scanned" now', (await tx.productionBundle.findUniqueOrThrow({ where: { id: b.id } })).confirmedHow === 'SCANNED')
        } else check('a floor entry that scanned it', false, 'no pieces of it in one place')
        throw ROLLBACK
      },
      { timeout: 120_000, maxWait: 30_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
