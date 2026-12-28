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

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra = '') => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ' — ' + extra : ''}`)
}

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

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
