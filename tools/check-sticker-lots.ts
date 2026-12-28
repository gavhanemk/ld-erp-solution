// Stock without stickers, by lot (26 Dec 2026, the owner: "we generate lot no auto" — a sticker carries the lot its
// stock came in with, never a typed one). Inside a transaction that is rolled back (nothing is kept). Needs the
// requisition test copy (scratchpad ri-fixture.mjs: BUT-001/14L-BR's 144 pcs in LD COTTON with no sticker, lot
// P013-G011-L011-01-26-27). Run it from apps/api against a local copy, named explicitly:
//
//   cd apps/api
//   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_reqissue_test?schema=ld_erp" \
//   DIRECT_URL="postgresql://postgres:demo@localhost:5433/lderp_reqissue_test?schema=ld_erp" \
//   npx tsx ../../tools/check-sticker-lots.ts
import { prisma } from '../packages/database/src/index'
import { looseByLot } from '../apps/api/src/services/package.service'
import { stickerFacts } from '../apps/api/src/services/requisitionIssue.service'
import { labelGroup } from '../apps/api/src/services/stickers.service'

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
  const LOT = 'P013-G011-L011-01-26-27'
  const item = await prisma.item.findFirstOrThrow({ where: { code: 'BUT-001/14L-BR' }, select: { id: true } })
  const store = await prisma.warehouse.findFirstOrThrow({ where: { name: 'LD COTTON' }, select: { id: true } })
  const spot = { itemId: item.id, warehouseId: store.id, ownership: 'OWNED' as const, ownerCustomerId: null }

  const before = await looseByLot(prisma, spot)
  check('its stock without a sticker is one lot, the one it came in with', before.length === 1 && before[0].lotNo === LOT && Math.abs(before[0].qty - 144) < 1e-6, JSON.stringify(before))

  const mr = await prisma.materialRequisition.findFirstOrThrow({ where: { notes: 'Test requisition for the new issue window', status: 'APPROVED' }, orderBy: { createdAt: 'desc' }, select: { id: true } })
  // Make stickers is offered for items scanned one by one (28 Dec 2026): buttons set to Scan each, for this check only.
  try {
    await prisma.$transaction(async (tx) => {
      await tx.itemCategory.updateMany({ where: { name: 'Buttons & Fasteners' }, data: { issueMode: 'SCAN' } })
      const facts = await stickerFacts(tx, mr.id)
      const butLoose = facts.loose.filter((x) => x.qty > 100)
      check("the requisition's stock without a sticker names its lot", butLoose.some((x) => x.lotNo === LOT), JSON.stringify(butLoose))
      throw new Rollback()
    })
  } catch (e) {
    if (!(e instanceof Rollback)) throw e
  }

  const user = await prisma.user.findFirstOrThrow({ where: { email: 'test.admin@ldcm.test' }, select: { id: true } })
  try {
    await prisma.$transaction(
      async (tx) => {
        await labelGroup(tx, { ...spot, packType: 'BOX', qtys: [100], lotNo: LOT }, { type: 'STOCK', id: store.id, ref: null }, user.id)
        const after = await looseByLot(tx, spot)
        check('a 100-piece sticker of that lot leaves 44 on it', after.length === 1 && after[0].lotNo === LOT && Math.abs(after[0].qty - 44) < 1e-6, JSON.stringify(after))
        throw new Rollback()
      },
      { timeout: 60_000, maxWait: 20_000 },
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
