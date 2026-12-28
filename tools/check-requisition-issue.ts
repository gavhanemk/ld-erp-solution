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
import { checkSticker, issueAll, issueFromPackage, stickerFacts } from '../apps/api/src/services/requisitionIssue.service'
import { issueAllSchema } from '../apps/api/src/schemas/inventory.schemas'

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
  // Buttons are issued by quantity (28 Dec 2026): their stock without a sticker needs no stickers to go.
  check('a quantity item whose stock has no sticker is issued by quantity', facts.byQuantity.includes(loose.id) && !facts.bySticker.includes(loose.id))
  const looseHere = facts.loose.filter((x) => x.lineId === loose.id)
  check('…and is not offered Make stickers', looseHere.length === 0, JSON.stringify(looseHere))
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

        // ── Task 3: stickers and typed lines in one go ──
        const store = await tx.warehouse.findFirstOrThrow({ where: { name: 'LD COTTON' }, select: { id: true } })
        const go = {
          stickers: [
            { packageId: older.id, lineId: stickered.id, qty: Number(older.qty) },
            { packageId: newer.id, lineId: stickered.id, qty: 150 - Number(older.qty) },
          ],
          lines: [{ lineId: typed.id, warehouseId: store.id, issueQty: 20 }],
        }
        const all = await codeOf(async () => {
          await issueAll(tx, mr.id, go, asAdmin)
          const ls = await tx.materialRequisitionLine.findMany({ where: { mrId: mr.id }, select: { id: true, issuedQty: true } })
          const pk = await tx.stockPackage.findMany({ where: { id: { in: [older.id, newer.id] } }, select: { id: true, qty: true, status: true } })
          return { ls, pk }
        })
        const got = all.out as { ls: Array<{ id: string; issuedQty: unknown }>; pk: Array<{ id: string; qty: unknown; status: string }> } | null
        const issuedOf = (id: string) => Number(got?.ls.find((l) => l.id === id)?.issuedQty ?? -1)
        check('one go: the fabric line issued 150 from its two stickers', all.code === null && Math.abs(issuedOf(stickered.id) - 150) < 1e-6, `${all.code} ${issuedOf(stickered.id)}`)
        check('one go: the typed line issued 20', Math.abs(issuedOf(typed.id) - 20) < 1e-6, String(issuedOf(typed.id)))
        const pOld = got?.pk.find((p) => p.id === older.id)
        const pNew = got?.pk.find((p) => p.id === newer.id)
        check('the older sticker leaves the store (used up, or on the floor for a roll kept tracked)', pOld?.status === 'EMPTY' || pOld?.status === 'ON_FLOOR', JSON.stringify(pOld))
        check('the newer keeps the rest', Math.abs(Number(pNew?.qty ?? -1) - (Number(older.qty) + Number(newer.qty) - 150)) < 1e-6, JSON.stringify(pNew))
        const twice = await codeOf(() => issueAll(tx, mr.id, { stickers: [go.stickers[0], { ...go.stickers[0], qty: 1 }], lines: [] }, asAdmin))
        check('the same sticker twice in one go is refused', twice.code === 'SAME_STICKER_TWICE', String(twice.code))
        const held = await codeOf(async () => {
          await tx.stockPackage.update({ where: { id: newer.id }, data: { grade: 'R' } })
          return issueAll(tx, mr.id, { stickers: go.stickers, lines: [] }, asAdmin)
        })
        check('a held sticker stops the whole go', held.code === 'HELD', String(held.code))
        const typedSticker = await codeOf(() => issueAll(tx, mr.id, { stickers: [], lines: [{ lineId: stickered.id, warehouseId: store.id, issueQty: 8 }] }, asAdmin))
        check('a fabric roll still cannot be typed', typedSticker.code === 'SCAN_TO_ISSUE' || typedSticker.code === 'SCAN_ROLLS', String(typedSticker.code))
        throw new Rollback()
      },
      { timeout: 120_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (!(e instanceof Rollback)) throw e
  }

  // ── Task 3: the schema, and a sticker checked as it is scanned (each a dry run of its own) ──
  check('the schema refuses a go with nothing in it', !issueAllSchema.safeParse({ stickers: [], lines: [] }).success)
  check('the schema takes stickers alone', issueAllSchema.safeParse({ stickers: [{ packageId: 'p', lineId: 'l', qty: 2 }] }).success)
  const fresh = await checkSticker(mr.id, { code: newer.code, picked: [] }, asAdmin)
  check('scanning the newer sticker first says the older goes first', !fresh.ok && fresh.problem.code === 'FIFO_OLDER', JSON.stringify(fresh))
  const after = await checkSticker(mr.id, { code: newer.code, picked: [{ packageId: older.id, lineId: stickered.id, qty: Number(older.qty) }] }, asAdmin)
  check('with the older on the list, the newer is taken for what is still owed', after.ok && after.lineId === stickered.id && Math.abs(after.qty - (150 - Number(older.qty))) < 1e-6, JSON.stringify(after))
  const again = await checkSticker(mr.id, { code: older.code, picked: [{ packageId: older.id, lineId: stickered.id, qty: 1 }] }, asAdmin)
  check('a sticker already on the list is not taken twice', !again.ok && again.problem.code === 'SAME_STICKER_TWICE', JSON.stringify(again))
  const unknown = await checkSticker(mr.id, { code: 'NOPE-0000', picked: [] }, asAdmin)
  check('an unknown code says so', !unknown.ok && unknown.problem.code === 'NOT_FOUND', JSON.stringify(unknown))
  const other = await prisma.stockPackage.findFirstOrThrow({ where: { status: 'IN_STOCK', item: { code: 'PAC-001' } }, select: { code: true } })
  const notAsked = await checkSticker(mr.id, { code: other.code, picked: [] }, asAdmin)
  check('a sticker of an item not on the requisition says so', !notAsked.ok && notAsked.problem.code === 'NOT_ON_REQUISITION', JSON.stringify(notAsked))

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
