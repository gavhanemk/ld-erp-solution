// The requisition window's issue (26 Dec 2026, the owner: scan, then confirm once; stickers made in the window):
// which lines go by sticker and how much stock has none, one sticker's issue, and stickers with typed lines in one
// go. Everything runs inside transactions that are rolled back (nothing is kept).
//
// Needs the test requisition the window is tried on (scratchpad ri-fixture.mjs): BUT-001/14L-BR 8 pcs with no
// sticker on its stock, FAB-012/02 150 mtr with two stickers, RAW-001 20 pcs not issued by sticker. Run it from
// apps/api against a local copy, named explicitly:
//
//   cd apps/api
//   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_reqissue_test?schema=ld_erp" \
//   DIRECT_URL="postgresql://postgres:demo@localhost:5433/lderp_reqissue_test?schema=ld_erp" \
//   npx tsx ../../tools/check-requisition-issue.ts
import { prisma } from '../packages/database/src/index'
import { issueFromPackage, stickerFacts } from '../apps/api/src/services/requisitionIssue.service'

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
  const mr = await prisma.materialRequisition.findFirstOrThrow({
    where: { notes: 'Test requisition for the new issue window', status: 'APPROVED' },
    orderBy: { createdAt: 'desc' },
    include: { lines: { include: { item: { select: { code: true } } } } },
  })
  const lineOf = (code: string) => mr.lines.find((l) => l.item.code === code)!
  const loose = lineOf('BUT-001/14L-BR')
  const stickered = lineOf('FAB-012/02')
  const typed = lineOf('RAW-001')

  // ── Task 1: which lines go by sticker, and the stock with none ──
  const facts = await stickerFacts(prisma, mr.id)
  check('a sticker item whose stock has no sticker is issued by sticker', facts.bySticker.includes(loose.id))
  const looseHere = facts.loose.filter((x) => x.lineId === loose.id)
  check('its stock with no sticker is named, with its store', looseHere.length === 1 && Math.abs(looseHere[0].qty - 144) < 1e-6 && looseHere[0].store === 'LD COTTON', JSON.stringify(looseHere))
  check('an item with stickers is issued by sticker', facts.bySticker.includes(stickered.id))
  check('…and has no stock without a sticker', !facts.loose.some((x) => x.lineId === stickered.id))
  check('an item whose category is not by sticker is typed', !facts.bySticker.includes(typed.id) && !facts.loose.some((x) => x.lineId === typed.id))

  // ── Task 2: one sticker's issue, as the scan route does it ──
  const admin = await prisma.user.findFirstOrThrow({ where: { email: 'test.admin@ldcm.test' }, select: { id: true, name: true } })
  const asAdmin = { id: admin.id, email: '', name: admin.name, roleId: '', role: 'Super Admin', superAdmin: true, permissions: [] } as never
  const [older, newer] = await prisma.stockPackage.findMany({
    where: { item: { code: 'FAB-012/02' }, status: 'IN_STOCK' },
    orderBy: [{ createdAt: 'asc' }, { code: 'asc' }],
    select: { id: true, code: true, qty: true },
  })
  try {
    await prisma.$transaction(
      async (tx) => {
        const codeOf = async (run: () => Promise<unknown>) => {
          await tx.$executeRawUnsafe('SAVEPOINT r')
          try {
            const out = await run()
            await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT r')
            return { code: null as string | null, out }
          } catch (e) {
            await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT r')
            return { code: ((e as { code?: string }).code ?? 'ERROR') as string | null, out: null }
          }
        }
        const base = { mrId: mr.id, lineId: stickered.id }
        const fifo = await codeOf(() => issueFromPackage(tx, newer.id, { ...base, qty: 3 }, asAdmin))
        check('the newer sticker without a reason is refused: older first', fifo.code === 'FIFO_OLDER', String(fifo.code))
        const part = await codeOf(() => issueFromPackage(tx, older.id, { ...base, qty: 3 }, asAdmin))
        const left = (part.out as { left?: number } | null)?.left
        check('3 of the older sticker issued, the rest stays on it', part.code === null && Math.abs((left ?? -1) - (Number(older.qty) - 3)) < 1e-6, `${part.code} left ${left}`)
        const wrong = await codeOf(() => issueFromPackage(tx, older.id, { mrId: mr.id, lineId: typed.id, qty: 1 }, asAdmin))
        check("a sticker against another item's line is refused", wrong.code === 'WRONG_ITEM', String(wrong.code))
        const excused = await codeOf(() => issueFromPackage(tx, newer.id, { ...base, qty: 3 }, asAdmin, { exclude: [older.id] }))
        check('the newer sticker is not held back by an older one in the same go', excused.code === null, String(excused.code))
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
