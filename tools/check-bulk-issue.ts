// Bulk material issue (28 Dec 2026, the owner): each item category is issued by Quantity (typed, the stickers taken
// oldest first by themselves) or by scanning each sticker (fabric rolls, serial-tagged items). Everything runs inside
// transactions that are rolled back (nothing is kept). Needs the requisition test copy with its fixture
// (scratchpad ri-fixture.mjs). Run it from apps/api against a local copy, named explicitly:
//
//   cd apps/api
//   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_reqissue_test?schema=ld_erp" \
//   DIRECT_URL="postgresql://postgres:demo@localhost:5433/lderp_reqissue_test?schema=ld_erp" \
//   npx tsx ../../tools/check-bulk-issue.ts
import { prisma } from '../packages/database/src/index'
import { issueModeOnSave, packageRules } from '../apps/api/src/services/package.service'
import { issueTyped, stickerFacts } from '../apps/api/src/services/requisitionIssue.service'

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

  // ── Task 1: the category setting ──
  const fabric = await prisma.itemCategory.findFirstOrThrow({ where: { name: 'Fabric' }, select: { id: true } })
  const trims = await prisma.itemCategory.findFirstOrThrow({ where: { name: 'Trims & Accessories' }, select: { id: true } })
  const rule = await packageRules(prisma)
  check('fabric is issued by scanning each roll', rule(fabric.id).issueMode === 'SCAN', String(rule(fabric.id).issueMode))
  check('trims are issued by quantity', rule(trims.id).issueMode === 'QUANTITY', String(rule(trims.id).issueMode))
  const sub = await issueModeOnSave(prisma, { name: 'ZZ Check Shirting', parentId: fabric.id })
  check('a new sub-category under Fabric is scanned too', sub.issueMode === 'SCAN', String(sub.issueMode))
  const own = await issueModeOnSave(prisma, { name: 'ZZ Check Tape', parentId: fabric.id, issueMode: 'QUANTITY' })
  check('…unless it is set by hand', own.issueMode === 'QUANTITY', String(own.issueMode))

  // ── Task 2: a typed quantity takes the stickers oldest first ──
  const mr = await prisma.materialRequisition.findFirstOrThrow({
    where: { notes: 'Test requisition for the new issue window', status: 'APPROVED' },
    orderBy: { createdAt: 'desc' },
    include: { lines: { include: { item: { select: { code: true } } } } },
  })
  const lineOf = (code: string) => mr.lines.find((l) => l.item.code === code)!
  const pin = lineOf('TRI-011')
  const fab = lineOf('FAB-012/02')
  const but = lineOf('BUT-001/14L-BR')
  const facts = await stickerFacts(prisma, mr.id)
  check('the trim is issued by quantity', facts.byQuantity.includes(pin.id) && !facts.bySticker.includes(pin.id))
  check('the fabric is still scanned', facts.bySticker.includes(fab.id) && !facts.byQuantity.includes(fab.id))
  const admin = await prisma.user.findFirstOrThrow({ where: { email: 'test.admin@ldcm.test' }, select: { id: true, name: true } })
  const asAdmin = { id: admin.id, email: '', name: admin.name, roleId: '', role: 'Super Admin', superAdmin: true, permissions: [] } as never
  try {
    await prisma.$transaction(
      async (tx) => {
        const codeOf = async (run: () => Promise<unknown>) => {
          await tx.$executeRawUnsafe('SAVEPOINT r')
          try {
            const out = await run()
            return { code: null as string | null, out }
          } catch (e) {
            await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT r')
            return { code: ((e as { code?: string }).code ?? 'ERROR') as string | null, out: null }
          }
        }
        const oldest = await tx.stockPackage.findMany({ where: { itemId: pin.itemId, warehouseId: pin.warehouseId, status: 'IN_STOCK' }, orderBy: [{ createdAt: 'asc' }, { code: 'asc' }], take: 11, select: { id: true, code: true } })
        await tx.$executeRawUnsafe('SAVEPOINT a')
        const done = await codeOf(() => issueTyped(tx, mr.id, { lines: [{ lineId: pin.id, warehouseId: pin.warehouseId, issueQty: 105 }] }, asAdmin))
        const picked = (done.out as { picked: Array<{ code: string; qty: number; left: number }> } | null)?.picked ?? []
        check('105 doz goes from the 11 oldest stickers', done.code === null && picked.length === 11 && picked.every((p, i) => p.code === oldest[i]?.code), `${done.code} ${picked.map((p) => p.code.slice(-5)).join(',')}`)
        check('ten are used up, the eleventh keeps 5', picked.slice(0, 10).every((p) => p.left === 0) && picked[10]?.left === 5, picked.map((p) => p.left).join(','))
        const line = await tx.materialRequisitionLine.findUniqueOrThrow({ where: { id: pin.id }, select: { issuedQty: true } })
        check('the line shows 105 issued', Number(line.issuedQty) === 105, String(line.issuedQty))
        await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT a')
        const tooMuch = await codeOf(() => issueTyped(tx, mr.id, { lines: [{ lineId: pin.id, warehouseId: pin.warehouseId, issueQty: 400 }] }, asAdmin))
        check('more than the store has is refused, nothing issued', tooMuch.code !== null, String(tooMuch.code))
        const scanned = await codeOf(() => issueTyped(tx, mr.id, { lines: [{ lineId: fab.id, warehouseId: fab.warehouseId, issueQty: 10 }] }, asAdmin))
        check('a scan-each fabric typed is still refused', scanned.code === 'SCAN_TO_ISSUE' || scanned.code === 'SCAN_ROLLS', String(scanned.code))
        const loose = await codeOf(() => issueTyped(tx, mr.id, { lines: [{ lineId: but.id, warehouseId: but.warehouseId, issueQty: 8 }] }, asAdmin))
        check('a quantity item with no stickers is issued from its stock', loose.code === null, String(loose.code))
        throw new Rollback()
      },
      { timeout: 120_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (!(e instanceof Rollback)) throw e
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
