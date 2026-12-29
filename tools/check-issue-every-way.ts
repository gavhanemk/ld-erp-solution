// Every way material is issued against a requisition (29 Dec 2026, the owner: "audit all possible ways we can scan
// and issue, single scan, multiple scan … so on live site no problem occur"). Run as the store manager, not an admin,
// as the store issues on live: a requisition raised by Production, approved by the MD, issued by the store. One
// sticker scanned, several in one go, picked on screen, added without scanning (with and without a reason), by
// quantity, a roll kept on the floor, FIFO, and every refusal. Everything runs inside one transaction that is rolled
// back (nothing is kept). Run against a local copy only:
//
//   bash run-prod-check.sh tools check-issue-every-way.ts     (the production test copy)
import { prisma } from '../packages/database/src/index'
import { accessFor } from '../apps/api/src/lib/access'
import { approveRequisition, refuseRequisition } from '../apps/api/src/services/requisition.service'
import { createRequisition } from '../apps/api/src/routes/inventory.routes'
import { checkStickersInOrder, claimIssueList, issueAll, issueFromPackage, issueListsOf, issueTyped, listRef, readIssueList, recordIssueList, saveIssueList } from '../apps/api/src/services/requisitionIssue.service'
import { issueAllSchema } from '../apps/api/src/schemas/inventory.schemas'

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra = '') => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra && !ok ? ' — ' + extra : ''}`)
}
const section = (s: string) => console.log(`\n── ${s}`)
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

const near = (a: number, b: number) => Math.abs(a - b) < 1e-6

async function main() {
  refuseUnlessLocal()
  // The three people, with their real rights, as the sign-in gives them.
  const signedIn = async (email: string) => {
    const u = await prisma.user.findFirstOrThrow({ where: { email }, select: { id: true, name: true, email: true } })
    const a = (await accessFor(u.id))!
    return { id: u.id, email: u.email, name: u.name, roleId: a.roleId, role: a.role, permissions: a.grants, superAdmin: a.superAdmin } as never as {
      id: string
      role: string
      superAdmin: boolean
      permissions: string[]
    }
  }
  const [raiser, approver, store] = await Promise.all(['test.production@ldcm.test', 'test.approver@ldcm.test', 'test.store@ldcm.test'].map(signedIn))
  console.log(`issued by ${store.role} (admin: ${store.superAdmin}); approved by ${approver.role}; raised by ${raiser.role}`)

  const itemOf = (code: string) => prisma.item.findFirstOrThrow({ where: { code }, select: { id: true, code: true, name: true, categoryId: true } })
  const [button, fabric] = await Promise.all([itemOf('BUT-001/18L-WT'), itemOf('FAB-012/01')])
  const store1 = await prisma.warehouse.findFirstOrThrow({ where: { name: 'LD COTTON' }, select: { id: true } })
  const dept = await prisma.department.findFirstOrThrow({ where: { name: { contains: 'Cutting', mode: 'insensitive' } }, select: { id: true, name: true } })
  const fabricCat = await prisma.itemCategory.findUniqueOrThrow({ where: { id: fabric.categoryId! }, select: { id: true, name: true, parentId: true } })

  try {
    await prisma.$transaction(
      async (tx) => {
        // Stickers as the issue takes them: oldest first, central, good, in this store.
        const stickersOf = (itemId: string) =>
          tx.stockPackage.findMany({
            where: { itemId, warehouseId: store1.id, ownership: 'OWNED', status: 'IN_STOCK', grade: { notIn: ['R', 'Q'] }, qty: { gt: 0 }, brandId: null },
            orderBy: [{ createdAt: 'asc' }, { code: 'asc' }],
            select: { id: true, code: true, qty: true },
          })
        // Earlier runs on this copy leave stickers part used: for this run (rolled back) they go to the back of the
        // queue, so every case starts from whole boxes and rolls, oldest first.
        const used = await tx.stockPackage.findMany({ where: { itemId: { in: [button.id, fabric.id] }, status: 'IN_STOCK' }, select: { id: true, qty: true, initialQty: true } })
        const partUsed = used.filter((p) => p.initialQty != null && Number(p.qty) < Number(p.initialQty) - 1e-9)
        for (const [i, p] of partUsed.entries()) await tx.stockPackage.update({ where: { id: p.id }, data: { createdAt: new Date(Date.now() + 60_000 + i) } })
        const boxes = await stickersOf(button.id)
        const rolls = await stickersOf(fabric.id)
        console.log(`${button.code}: ${boxes.length} boxes of ${Number(boxes[0].qty)}; ${fabric.code}: ${rolls.length} rolls (${rolls.map((r) => Number(r.qty)).join(', ')})`)

        // A fresh requisition: raised by Production, then decided by the MD (all, or as asked).
        const fresh = async (want: { button?: number; fabric?: number }, decide: 'all' | 'none' | { approve: string[]; refuse?: string[] } = 'all') => {
          const lines = [
            ...(want.button ? [{ itemId: button.id, requestedQty: want.button, warehouseId: store1.id }] : []),
            ...(want.fabric ? [{ itemId: fabric.id, requestedQty: want.fabric, warehouseId: store1.id }] : []),
          ]
          const mr = await createRequisition(tx, { departmentId: dept.id, requiredDate: new Date('2027-01-05'), notes: 'Audit: every way to issue', lines } as never, raiser.id)
          const lineOf = (itemId: string) => mr.lines.find((l) => l.itemId === itemId)?.id ?? ''
          const b = lineOf(button.id)
          const f = lineOf(fabric.id)
          if (decide === 'all') await approveRequisition(tx, mr.id, {}, approver)
          else if (decide !== 'none') {
            const ids = (keys: string[]) => keys.map((k) => (k === 'button' ? b : f))
            await approveRequisition(
              tx,
              mr.id,
              { lines: ids(decide.approve).map((lineId) => ({ lineId, qty: Number(lines.find((l) => (l.itemId === button.id ? b : f) === lineId)!.requestedQty) })), refuse: ids(decide.refuse ?? []).map((lineId) => ({ lineId, reason: 'Not needed' })) },
              approver,
            )
          }
          return { id: mr.id, number: mr.mrNumber, b, f }
        }
        // One case: run, read what it left, then undo it — each case starts from the same stock.
        const attempt = async <T>(run: () => Promise<T>) => {
          await tx.$executeRawUnsafe('SAVEPOINT c')
          try {
            const out = await run()
            await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT c')
            return { code: null as string | null, out, message: '' }
          } catch (e) {
            await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT c')
            return { code: ((e as { code?: string }).code ?? `ERROR ${(e as Error).message}`) as string | null, out: null as T | null, message: (e as Error).message }
          }
        }
        const pkg = (id: string) => tx.stockPackage.findUniqueOrThrow({ where: { id }, select: { id: true, code: true, qty: true, status: true } })
        const lastMove = (packageId: string) => tx.stockPackageMove.findFirst({ where: { packageId }, orderBy: { createdAt: 'desc' }, select: { type: true, qty: true, notes: true, fifoReason: true } })
        const issuedOf = async (lineId: string) => Number((await tx.materialRequisitionLine.findUniqueOrThrow({ where: { id: lineId }, select: { issuedQty: true } })).issuedQty)
        const ledgerOut = async (mrId: string, itemId: string) => {
          const rows = await tx.stockLedger.findMany({ where: { referenceId: mrId, itemId }, select: { outQty: true, inQty: true } })
          return rows.reduce((t, r) => t + Number(r.outQty) - Number(r.inQty), 0)
        }
        const handoverOf = (packageId: string) => tx.packageHandover.findFirst({ where: { packageId }, orderBy: { createdAt: 'desc' }, select: { scanned: true, sentQty: true, toKind: true } })
        const go = (mrId: string, body: { stickers?: Array<Record<string, unknown>>; lines?: Array<Record<string, unknown>> }, who = store) =>
          issueAll(tx, mrId, issueAllSchema.parse({ stickers: body.stickers ?? [], lines: body.lines ?? [] }), who as never)

        const box = Number(boxes[0].qty)

        section('Buttons (issued by quantity): one sticker scanned')
        {
          const mr = await fresh({ button: 300 })
          const r = await attempt(async () => {
            const out = await go(mr.id, { stickers: [{ packageId: boxes[0].id, lineId: mr.b, qty: 100 }] })
            return { out, p: await pkg(boxes[0].id), m: await lastMove(boxes[0].id), issued: await issuedOf(mr.b), ledger: await ledgerOut(mr.id, button.id) }
          })
          check('part of one box scanned is issued', r.code === null, `${r.code} ${r.message}`)
          check('…the box keeps its own code and the rest', r.out?.p.status === 'IN_STOCK' && near(Number(r.out.p.qty), box - 100), JSON.stringify(r.out?.p))
          check('…its history says ISSUED 100, not "without scanning"', r.out?.m?.type === 'ISSUED' && near(Math.abs(Number(r.out.m.qty)), 100) && !/without scanning/.test(r.out.m.notes ?? ''), JSON.stringify(r.out?.m))
          check('…the requisition line shows 100 issued', near(r.out?.issued ?? -1, 100), String(r.out?.issued))
          check('…the stock ledger takes out exactly 100', near(r.out?.ledger ?? -1, 100), String(r.out?.ledger))
          check('…200 still owed: the result says 1 line still to go', r.out?.out.stillOwed === 1, String(r.out?.out.stillOwed))
        }

        section('Buttons: several stickers in one go (multiple scan)')
        {
          const mr = await fresh({ button: 300 })
          const r = await attempt(async () => {
            await go(mr.id, { stickers: [boxes[0], boxes[1]].map((b) => ({ packageId: b.id, lineId: mr.b, qty: Number(b.qty) })) })
            return { a: await pkg(boxes[0].id), b: await pkg(boxes[1].id), issued: await issuedOf(mr.b), ledger: await ledgerOut(mr.id, button.id) }
          })
          check('two whole boxes in one go are issued', r.code === null, `${r.code} ${r.message}`)
          check('…both boxes are used up', r.out?.a.status === 'EMPTY' && r.out?.b.status === 'EMPTY', JSON.stringify([r.out?.a, r.out?.b]))
          check('…line and ledger both show the two boxes', near(r.out?.issued ?? -1, 2 * box) && near(r.out?.ledger ?? -1, 2 * box), `${r.out?.issued} / ${r.out?.ledger}`)
          const twice = await attempt(() => go(mr.id, { stickers: [{ packageId: boxes[0].id, lineId: mr.b, qty: 10 }, { packageId: boxes[0].id, lineId: mr.b, qty: 5 }] }))
          check('the same sticker twice in one go is refused', twice.code === 'SAME_STICKER_TWICE', String(twice.code))
          const newer = await attempt(() => go(mr.id, { stickers: [{ packageId: boxes[2].id, lineId: mr.b, qty: 10 }] }))
          check('a newer box scanned alone: older first (FIFO)', newer.code === 'FIFO_OLDER', String(newer.code))
          const why = await attempt(async () => {
            await go(mr.id, { stickers: [{ packageId: boxes[2].id, lineId: mr.b, qty: 10, fifoReason: 'Older box is at the back of the rack' }] })
            return lastMove(boxes[2].id)
          })
          check('…the store manager lets it go with a reason, kept on its history', why.code === null && why.out?.fifoReason === 'Older box is at the back of the rack', `${why.code} ${why.message}`)
          const noRight = await attempt(() =>
            go(mr.id, { stickers: [{ packageId: boxes[2].id, lineId: mr.b, qty: 10, fifoReason: 'Because' }] }, { ...store, permissions: store.permissions.filter((p) => !/^inventory(\.[a-z-]+)?:(approve|\*)$/.test(p)) }),
          )
          check('…someone without the approve right cannot', noRight.code === 'FIFO_NEEDS_MANAGER', String(noRight.code))
        }

        section('Buttons: added without scanning (the oldest boxes, quantities go down as if scanned)')
        {
          const mr = await fresh({ button: 200 })
          const r = await attempt(async () => {
            await go(mr.id, {
              stickers: [
                { packageId: boxes[0].id, lineId: mr.b, qty: box, unscanned: true },
                { packageId: boxes[1].id, lineId: mr.b, qty: 200 - box, unscanned: true, unscannedReason: 'Label torn' },
              ],
            })
            return { a: await pkg(boxes[0].id), b: await pkg(boxes[1].id), ma: await lastMove(boxes[0].id), mb: await lastMove(boxes[1].id), issued: await issuedOf(mr.b) }
          })
          check('no reason needed for an item issued by quantity', r.code === null, `${r.code} ${r.message}`)
          check('…the first box is used up, the second keeps the rest', r.out?.a.status === 'EMPTY' && near(Number(r.out?.b.qty ?? -1), 2 * box - 200), JSON.stringify([r.out?.a, r.out?.b]))
          check('…its history says "issued without scanning"', /issued without scanning/.test(r.out?.ma?.notes ?? ''), r.out?.ma?.notes ?? '')
          check('…with the reason, when one is given', /issued without scanning: Label torn/.test(r.out?.mb?.notes ?? ''), r.out?.mb?.notes ?? '')
          check('…the line is issued in full', near(r.out?.issued ?? -1, 200), String(r.out?.issued))
        }

        section('Buttons: by quantity, typed (its stickers taken oldest first)')
        {
          const want = 2 * box + 12
          const mr = await fresh({ button: want })
          const r = await attempt(async () => {
            const out = await go(mr.id, { lines: [{ lineId: mr.b, warehouseId: store1.id, issueQty: want }] })
            return { out, a: await pkg(boxes[0].id), b: await pkg(boxes[1].id), c: await pkg(boxes[2].id), issued: await issuedOf(mr.b), ledger: await ledgerOut(mr.id, button.id), done: (await tx.materialRequisition.findUniqueOrThrow({ where: { id: mr.id }, select: { issuedAt: true } })).issuedAt }
          })
          check(`${want} typed is issued`, r.code === null, `${r.code} ${r.message}`)
          check('…from the three oldest boxes: two used up, 12 off the third', r.out?.a.status === 'EMPTY' && r.out?.b.status === 'EMPTY' && near(Number(r.out?.c.qty ?? -1), box - 12), JSON.stringify([r.out?.a, r.out?.b, r.out?.c]))
          check('…the slip lists the three boxes it took', r.out?.out.picked.length === 3, String(r.out?.out.picked.length))
          check('…line, ledger and stickers agree', near(r.out?.issued ?? -1, want) && near(r.out?.ledger ?? -1, want), `${r.out?.issued} / ${r.out?.ledger}`)
          check('…the requisition is issued in full', !!r.out?.done)
          const mix = await attempt(async () => {
            await go(mr.id, { stickers: [{ packageId: boxes[0].id, lineId: mr.b, qty: box }], lines: [{ lineId: mr.b, warehouseId: store1.id, issueQty: 50 }] })
            return { a: await pkg(boxes[0].id), b: await pkg(boxes[1].id), issued: await issuedOf(mr.b) }
          })
          check('a scanned box and a typed quantity in one go: the typed part skips the scanned box', mix.code === null && mix.out?.a.status === 'EMPTY' && near(Number(mix.out?.b.qty ?? -1), box - 50) && near(mix.out?.issued ?? -1, box + 50), `${mix.code} ${mix.message} ${JSON.stringify(mix.out)}`)
          const half = await attempt(() => go(mr.id, { lines: [{ lineId: mr.b, warehouseId: store1.id, issueQty: 2.5 }] }))
          check(`2.5 pcs typed is refused (pieces are whole): ${half.code}`, half.code !== null, 'accepted')
          const halfScan = await attempt(() => go(mr.id, { stickers: [{ packageId: boxes[0].id, lineId: mr.b, qty: 2.5 }] }))
          check(`2.5 pcs from a scanned box is refused (pieces are whole): ${halfScan.code}`, halfScan.code !== null, 'accepted')
        }

        section('Fabric rolls (scan each, kept on the floor)')
        const roll0 = Number(rolls[0].qty)
        {
          const mr = await fresh({ fabric: 1000 })
          const whole = await attempt(async () => {
            await go(mr.id, { stickers: [{ packageId: rolls[0].id, lineId: mr.f, qty: roll0 }] })
            return { p: await pkg(rolls[0].id), h: await handoverOf(rolls[0].id), issued: await issuedOf(mr.f), ledger: await ledgerOut(mr.id, fabric.id) }
          })
          check('a whole roll scanned is issued', whole.code === null, `${whole.code} ${whole.message}`)
          check('…it goes on the floor, handed over as scanned', whole.out?.p.status === 'ON_FLOOR' && whole.out?.h?.scanned === true, JSON.stringify([whole.out?.p, whole.out?.h]))
          check('…line and ledger show the roll', near(whole.out?.issued ?? -1, roll0) && near(whole.out?.ledger ?? -1, roll0), `${whole.out?.issued} / ${whole.out?.ledger}`)
          const part = await attempt(async () => {
            const out = await go(mr.id, { stickers: [{ packageId: rolls[0].id, lineId: mr.f, qty: 10 }] })
            const cut = out.stickers[0]?.newSticker
            return { cut, p: await pkg(rolls[0].id), c: cut ? await pkg(cut.id) : null }
          })
          check('part of a roll: a sticker of its own is cut off for the part, on the floor', part.code === null && part.out?.c?.status === 'ON_FLOOR' && near(Number(part.out?.c?.qty ?? -1), 10), `${part.code} ${part.message} ${JSON.stringify(part.out)}`)
          check('…the roll keeps its code and the rest in the store', part.out?.p.status === 'IN_STOCK' && near(Number(part.out?.p.qty ?? -1), roll0 - 10), JSON.stringify(part.out?.p))
          const three = rolls.slice(0, 3)
          const many = await attempt(async () => {
            await go(mr.id, { stickers: three.map((x) => ({ packageId: x.id, lineId: mr.f, qty: Number(x.qty) })) })
            return { ps: await Promise.all(three.map((x) => pkg(x.id))), issued: await issuedOf(mr.f) }
          })
          const sum3 = three.reduce((t, x) => t + Number(x.qty), 0)
          check('three rolls scanned in one go: all on the floor, no FIFO complaint', many.code === null && !!many.out?.ps.every((p) => p.status === 'ON_FLOOR') && near(many.out?.issued ?? -1, sum3), `${many.code} ${many.message}`)
          const newest = rolls[rolls.length - 1]
          const fifo = await attempt(() => go(mr.id, { stickers: [{ packageId: newest.id, lineId: mr.f, qty: Number(newest.qty) }] }))
          check('the newest roll alone: older first (FIFO)', fifo.code === 'FIFO_OLDER', String(fifo.code))
          const noWhy = await attempt(() => go(mr.id, { stickers: [{ packageId: rolls[0].id, lineId: mr.f, qty: roll0, unscanned: true }] }))
          check('a roll added without scanning needs a reason', noWhy.code === 'NO_SCAN_REASON', String(noWhy.code))
          const noWhyMixed = await attempt(async () => {
            await go(mr.id, { stickers: [{ packageId: rolls[1].id, lineId: mr.f, qty: Number(rolls[1].qty) }, { packageId: rolls[0].id, lineId: mr.f, qty: roll0, unscanned: true, unscannedReason: '  ' }] })
          })
          check('…a blank reason is no reason, and the whole go is refused', noWhyMixed.code === 'NO_SCAN_REASON', String(noWhyMixed.code))
          const withWhy = await attempt(async () => {
            await go(mr.id, { stickers: [{ packageId: rolls[0].id, lineId: mr.f, qty: roll0, unscanned: true, unscannedReason: 'Sticker wet, unreadable' }] })
            return { h: await handoverOf(rolls[0].id), m: await lastMove(rolls[0].id) }
          })
          check('…with a reason it goes: handed over as not scanned, the reason on its history', withWhy.code === null && withWhy.out?.h?.scanned === false && /without scanning: Sticker wet, unreadable/.test(withWhy.out?.m?.notes ?? ''), `${withWhy.code} ${withWhy.message} ${JSON.stringify(withWhy.out)}`)
          const typed = await attempt(() => go(mr.id, { lines: [{ lineId: mr.f, warehouseId: store1.id, issueQty: 10 }] }))
          check('a roll cannot be typed: it is scanned', typed.code === 'SCAN_TO_ISSUE' || typed.code === 'SCAN_ROLLS', String(typed.code))
          const wrong = await attempt(() => go(mr.id, { stickers: [{ packageId: boxes[0].id, lineId: mr.f, qty: 1 }] }))
          check("a box of buttons on the fabric line is refused", wrong.code === 'WRONG_ITEM', String(wrong.code))
          const over = await attempt(() => go(mr.id, { stickers: [{ packageId: rolls[0].id, lineId: mr.f, qty: roll0 + 1 }] }))
          check('more than the roll holds is refused', over.code === 'OVER_PACKAGE', String(over.code))
        }

        section('Fabric whose category is scan-each but not kept on the floor')
        {
          // Off for this case only (rolled back): the roll is taken down on its own sticker, as a box is.
          const flip = await tx.itemCategory.findMany({ where: { trackOnFloor: true }, select: { id: true } })
          await tx.itemCategory.updateMany({ where: { id: { in: flip.map((c) => c.id) } }, data: { trackOnFloor: false } })
          const mr = await fresh({ fabric: 1000 })
          const noWhy = await attempt(() => go(mr.id, { stickers: [{ packageId: rolls[0].id, lineId: mr.f, qty: 10, unscanned: true }] }))
          check('added without scanning, no reason: refused', noWhy.code === 'NO_SCAN_REASON', String(noWhy.code))
          const withWhy = await attempt(async () => {
            await go(mr.id, { stickers: [{ packageId: rolls[0].id, lineId: mr.f, qty: 10, unscanned: true, unscannedReason: 'Scanner broken' }] })
            return { p: await pkg(rolls[0].id), m: await lastMove(rolls[0].id) }
          })
          check('…with a reason: 10 off the same sticker, the reason on its history', withWhy.code === null && withWhy.out?.p.status === 'IN_STOCK' && near(Number(withWhy.out?.p.qty ?? -1), roll0 - 10) && /without scanning: Scanner broken/.test(withWhy.out?.m?.notes ?? ''), `${withWhy.code} ${withWhy.message} ${JSON.stringify(withWhy.out)}`)
          await tx.itemCategory.updateMany({ where: { id: { in: flip.map((c) => c.id) } }, data: { trackOnFloor: true } })
        }

        section('Stickers that cannot go')
        {
          const mr = await fresh({ button: 300, fabric: 1000 })
          const held = await attempt(async () => {
            await tx.stockPackage.update({ where: { id: rolls[0].id }, data: { grade: 'R' } })
            return go(mr.id, { stickers: [{ packageId: boxes[0].id, lineId: mr.b, qty: 10 }, { packageId: rolls[0].id, lineId: mr.f, qty: 10 }] })
          })
          check('a roll on hold stops the whole go (the box with it is not issued either)', held.code === 'HELD', String(held.code))
          const inspect = await attempt(async () => {
            await tx.stockPackage.update({ where: { id: rolls[0].id }, data: { grade: 'Q' } })
            return go(mr.id, { stickers: [{ packageId: rolls[0].id, lineId: mr.f, qty: 10 }] })
          })
          check('a roll waiting for inspection is refused', inspect.code === 'TO_INSPECT', String(inspect.code))
          const empty = await attempt(async () => {
            await go(mr.id, { stickers: [{ packageId: boxes[0].id, lineId: mr.b, qty: box }] })
            return go(mr.id, { stickers: [{ packageId: boxes[0].id, lineId: mr.b, qty: 1 }] })
          })
          check('a box already used up says when and where it went', empty.code === 'ALREADY_ISSUED' && /already issued/.test(empty.message), `${empty.code} ${empty.message}`)
          const brand = await tx.brand.findFirst({ select: { id: true } })
          if (brand) {
            const theirs = await attempt(async () => {
              await tx.stockPackage.update({ where: { id: boxes[0].id }, data: { brandId: brand.id } })
              return go(mr.id, { stickers: [{ packageId: boxes[0].id, lineId: mr.b, qty: 10 }] })
            })
            check("a box assigned to a brand is not a general requisition's to take", theirs.code === 'OTHER_BRANDS_STOCK', String(theirs.code))
          }
          const owed = await attempt(() => go(mr.id, { stickers: [{ packageId: boxes[0].id, lineId: mr.b, qty: box }, { packageId: boxes[1].id, lineId: mr.b, qty: box }, { packageId: boxes[2].id, lineId: mr.b, qty: box }] }))
          check(`more than is owed (${3 * box} of 300) is refused`, owed.code === 'OVER_ISSUE', String(owed.code))
        }

        section('Approval and who may issue')
        {
          const part = await fresh({ button: 100, fabric: 100 }, { approve: ['button'] })
          const waiting = await attempt(() => go(part.id, { stickers: [{ packageId: rolls[0].id, lineId: part.f, qty: 10 }] }))
          check('a material still waiting for approval cannot be issued (scan)', waiting.code === 'LINE_NOT_APPROVED', String(waiting.code))
          const waitingTyped = await attempt(() => issueTyped(tx, part.id, { lines: [{ lineId: part.f, issueQty: 10, warehouseId: store1.id }] }, store as never))
          check('…nor typed', waitingTyped.code === 'LINE_NOT_APPROVED' || waitingTyped.code === 'SCAN_TO_ISSUE' || waitingTyped.code === 'SCAN_ROLLS', String(waitingTyped.code))
          const approvedPart = await attempt(async () => {
            const out = await go(part.id, { lines: [{ lineId: part.b, warehouseId: store1.id, issueQty: 100 }] })
            return { out, mr: await tx.materialRequisition.findUniqueOrThrow({ where: { id: part.id }, select: { issuedAt: true } }) }
          })
          check('the approved material is issued while the other waits', approvedPart.code === null, `${approvedPart.code} ${approvedPart.message}`)
          check('…the requisition is not issued in full while one waits', approvedPart.out?.mr.issuedAt === null, String(approvedPart.out?.mr.issuedAt))
          check('…and the result says nothing approved is still owed', approvedPart.out?.out.stillOwed === 0, String(approvedPart.out?.out.stillOwed))

          const refused = await fresh({ button: 100, fabric: 100 }, { approve: ['button'], refuse: ['fabric'] })
          const onRefused = await attempt(() => go(refused.id, { stickers: [{ packageId: rolls[0].id, lineId: refused.f, qty: 10 }] }))
          check('a refused material cannot be issued', onRefused.code === 'LINE_NOT_APPROVED', String(onRefused.code))
          const full = await attempt(async () => {
            await go(refused.id, { lines: [{ lineId: refused.b, warehouseId: store1.id, issueQty: 100 }] })
            return (await tx.materialRequisition.findUniqueOrThrow({ where: { id: refused.id }, select: { issuedAt: true } })).issuedAt
          })
          check('…the rest issued: the requisition is issued in full (the refused one is not owed)', full.code === null && !!full.out, `${full.code} ${full.message}`)

          const notYet = await fresh({ button: 100 }, 'none')
          const pending = await attempt(() => go(notYet.id, { stickers: [{ packageId: boxes[0].id, lineId: notYet.b, qty: 10 }] }))
          check('a requisition not approved yet: nothing is issued', pending.code === 'NOT_APPROVED', String(pending.code))
          await refuseRequisition(tx, notYet.id, 'Audit refusal', approver)
          const allRefused = await attempt(() => go(notYet.id, { stickers: [{ packageId: boxes[0].id, lineId: notYet.b, qty: 10 }] }))
          check('a refused requisition: nothing is issued', allRefused.code === 'NOT_APPROVED', String(allRefused.code))

          const mr = await fresh({ button: 100 })
          const byApprover = await attempt(() => go(mr.id, { stickers: [{ packageId: boxes[0].id, lineId: mr.b, qty: 10 }] }, approver))
          check('the person who approved it cannot hand it over', byApprover.code === 'SELF_ISSUE', String(byApprover.code))
          const byRaiser = await attempt(() => go(mr.id, { stickers: [{ packageId: boxes[0].id, lineId: mr.b, qty: 10 }] }, raiser))
          check('the person who raised it cannot hand it over', byRaiser.code === 'SELF_ISSUE', String(byRaiser.code))
          const closed = await attempt(async () => {
            await tx.materialRequisition.update({ where: { id: mr.id }, data: { closedAt: new Date(), closeReason: 'Audit' } })
            return go(mr.id, { stickers: [{ packageId: boxes[0].id, lineId: mr.b, qty: 10 }] })
          })
          check('a closed requisition: nothing is issued', closed.code === 'CLOSED', String(closed.code))
          const done = await attempt(async () => {
            await go(mr.id, { stickers: [{ packageId: boxes[0].id, lineId: mr.b, qty: 100 }] })
            return go(mr.id, { stickers: [{ packageId: boxes[0].id, lineId: mr.b, qty: 1 }] })
          })
          check('issued in full: nothing more goes on it', done.code === 'ALREADY_ISSUED', String(done.code))
        }

        section("The phone's issue QR: stickers named by their code")
        {
          const mr = await fresh({ button: 300, fabric: 1000 })
          const r = await attempt(async () => {
            await go(mr.id, {
              stickers: [
                { code: boxes[0].code, lineId: mr.b, qty: 100 },
                { code: rolls[0].code, lineId: mr.f, qty: roll0, unscanned: true, unscannedReason: 'Label torn' },
              ],
            })
            return { a: await pkg(boxes[0].id), h: await handoverOf(rolls[0].id), issued: [await issuedOf(mr.b), await issuedOf(mr.f)] }
          })
          check('a box and a roll named by their codes are issued, each off its own sticker', r.code === null && near(Number(r.out?.a.qty ?? -1), box - 100) && r.out?.h?.scanned === false && near(r.out?.issued[1] ?? -1, roll0), `${r.code} ${r.message} ${JSON.stringify(r.out)}`)
          const unknown = await attempt(() => go(mr.id, { stickers: [{ code: `${button.code}-2627-99999`, lineId: mr.b, qty: 1 }] }))
          check('a code that is no sticker is refused', unknown.code === 'NOT_FOUND', String(unknown.code))
          const both = await attempt(() => go(mr.id, { stickers: [{ packageId: boxes[0].id, lineId: mr.b, qty: 10 }, { code: boxes[0].code, lineId: mr.b, qty: 10 }] }))
          check('the same sticker by its id and by its code is still the same sticker twice', both.code === 'SAME_STICKER_TWICE', String(both.code))
        }

        section('The issue list for the phone: one QR, kept on the server, issued once')
        {
          const mr = await fresh({ button: 300, fabric: 1000 })
          const body = issueAllSchema.parse({
            stickers: [
              ...boxes.slice(0, 2).map((b) => ({ packageId: b.id, lineId: mr.b, qty: Number(b.qty) })),
              ...rolls.slice(0, 2).map((r) => ({ packageId: r.id, lineId: mr.f, qty: Number(r.qty), unscanned: true, unscannedReason: 'at the desk' })),
            ],
            lines: [],
          })
          const kept = await attempt(async () => {
            const saved = await saveIssueList(tx, mr.id, body, store.id)
            return { saved, read: await readIssueList(tx, mr.id, saved.id) }
          })
          check('the desk keeps its list for the phone', kept.code === null && kept.out?.saved.stickers === 4, `${kept.code} ${kept.message}`)
          check('…the phone reads it back: each sticker, its code, its quantity', kept.out?.read.stickers.map((s) => s.code).join() === [...boxes.slice(0, 2), ...rolls.slice(0, 2)].map((x) => x.code).join() && kept.out?.read.stickers.every((s, i) => near(s.qty, Number([...boxes.slice(0, 2), ...rolls.slice(0, 2)][i].qty))) === true)
          check("…the desk's without-scanning mark is not kept (the phone checks each box itself)", kept.out?.read.stickers.every((s) => !('unscanned' in s)) === true)
          const wrongMr = await attempt(async () => {
            const saved = await saveIssueList(tx, mr.id, body, store.id)
            const other = await fresh({ button: 10 })
            return readIssueList(tx, other.id, saved.id)
          })
          check("another requisition's link does not open it", wrongMr.code === 'NOT_FOUND', String(wrongMr.code))
          const wrongLine = await attempt(async () => {
            const other = await fresh({ button: 10 })
            return saveIssueList(tx, mr.id, issueAllSchema.parse({ stickers: [{ packageId: boxes[0].id, lineId: other.b, qty: 1 }], lines: [] }), store.id)
          })
          check("a line of another requisition is refused", wrongLine.code === 'WRONG_LINE', String(wrongLine.code))
          const once = await attempt(async () => {
            const saved = await saveIssueList(tx, mr.id, body, store.id)
            const read = await readIssueList(tx, mr.id, saved.id)
            // The phone's Issue, as the route runs it: the list claimed, then the issue, in one transaction.
            await claimIssueList(tx, mr.id, saved.id)
            const out = await issueAll(tx, mr.id, issueAllSchema.parse({ stickers: read.stickers.map(({ code: _c, ...x }) => x), lines: [] }), store as never, { viaList: saved.id })
            await recordIssueList(tx, saved.id, store.id, out.stickers)
            const after = await readIssueList(tx, mr.id, saved.id)
            const kept = (await issueListsOf(tx, mr.id)).find((x) => x.id === saved.id)
            const boxNote = (await lastMove(boxes[0].id))?.notes ?? ''
            const rollNote = (await tx.stockPackageMove.findFirst({ where: { packageId: rolls[0].id, type: 'HANDED_OVER' }, orderBy: { createdAt: 'desc' }, select: { notes: true } }))?.notes ?? ''
            await tx.$executeRawUnsafe('SAVEPOINT again')
            let second: string | null = null
            try {
              await claimIssueList(tx, mr.id, saved.id)
            } catch (e) {
              second = (e as { code?: string }).code ?? 'ERROR'
            }
            await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT again')
            return { after, kept, second, ref: listRef(saved.id), boxNote, rollNote, a: await pkg(boxes[0].id), r: await pkg(rolls[0].id), issued: [await issuedOf(mr.b), await issuedOf(mr.f)] }
          })
          check('issued from the phone: each box off its own sticker', once.code === null && once.out?.a.status === 'EMPTY' && once.out?.r.status === 'ON_FLOOR' && near(once.out?.issued[0] ?? -1, 2 * box), `${once.code} ${once.message} ${JSON.stringify(once.out)}`)
          check('…the list is marked issued', !!once.out?.after.issuedAt)
          check(`…each box's and roll's history names the list (${once.out?.ref})`, !!once.out && once.out.boxNote.includes(`issue list ${once.out.ref}`) && once.out.rollNote.includes(`issue list ${once.out.ref}`), JSON.stringify([once.out?.boxNote, once.out?.rollNote]))
          check("…and the phone's reference is the list's own", once.out?.after.ref === once.out?.ref)
          const listKept = once.out?.kept
          check('…the list is kept in detail: who issued it, and each sticker', !!listKept && !!listKept.issuedAt && !!listKept.issuedBy && listKept.stickers.length === 4, JSON.stringify(listKept))
          check("…each sticker's outcome: the box used up, the roll gone whole", listKept?.stickers.find((x) => x.code === boxes[0].code)?.left === 0 && listKept?.stickers.find((x) => x.code === rolls[0].code)?.issuedAs === null, JSON.stringify(listKept?.stickers))
          check('…and a second Issue of the same list is refused', once.out?.second === 'LIST_ISSUED', String(once.out?.second))
          const refused = await attempt(async () => {
            const saved = await saveIssueList(tx, mr.id, body, store.id)
            await tx.$executeRawUnsafe('SAVEPOINT issue')
            let code: string | null = null
            try {
              await tx.stockPackage.update({ where: { id: rolls[0].id }, data: { grade: 'R' } })
              await claimIssueList(tx, mr.id, saved.id)
              await go(mr.id, { stickers: body.stickers })
            } catch (e) {
              code = (e as { code?: string }).code ?? 'ERROR'
            }
            await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT issue')
            return { code, open: !(await readIssueList(tx, mr.id, saved.id)).issuedAt }
          })
          check('a refused issue (a roll on hold) leaves the list open, to issue once fixed', refused.out?.code === 'HELD' && refused.out?.open === true, JSON.stringify(refused.out))
        }

        section('The Stickers & Scan page (one sticker, its own route)')
        {
          const mr = await fresh({ button: 100 })
          const r = await attempt(async () => {
            const out = await issueFromPackage(tx, boxes[0].id, { mrId: mr.id, lineId: mr.b, qty: 40 }, store as never)
            return { out, p: await pkg(boxes[0].id), m: await lastMove(boxes[0].id) }
          })
          check('a scanned box issued from the scan page', r.code === null && near(Number(r.out?.p.qty ?? -1), box - 40) && !/without scanning/.test(r.out?.m?.notes ?? ''), `${r.code} ${r.message}`)
          check('…its message names what is left on the same sticker', /left on the same sticker/.test(r.out?.out.message ?? ''), r.out?.out.message)
        }
        throw new Rollback()
      },
      { timeout: 300_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (!(e instanceof Rollback)) throw e
  }

  section('Several stickers checked in one go (Issue now, Add without scanning)')
  {
    // Against a committed approved requisition, as the window calls it: its own dry run, nothing kept.
    const mr = await prisma.materialRequisition.findFirst({
      where: { notes: 'Audit test: every way to issue (big)', status: 'APPROVED', issuedAt: null },
      select: { id: true, lines: { select: { id: true, itemId: true, requestedQty: true, issuedQty: true } } },
    })
    const bl = mr?.lines.find((l) => l.itemId === button.id)
    if (!mr || !bl) console.log('   (skipped: no open audit requisition on this copy)')
    else {
      const oldest = await prisma.stockPackage.findMany({
        where: { itemId: button.id, warehouseId: store1.id, ownership: 'OWNED', status: 'IN_STOCK', grade: { notIn: ['R', 'Q'] }, qty: { gt: 0 }, brandId: null },
        orderBy: [{ createdAt: 'asc' }, { code: 'asc' }],
        select: { id: true, code: true, qty: true },
        take: 40,
      })
      const before = await prisma.stockPackage.findMany({ where: { id: { in: oldest.map((x) => x.id) } }, select: { id: true, qty: true } })
      const got = await checkStickersInOrder(mr.id, { lineId: bl.id, qty: 300, candidates: oldest.map((x) => x.id), picked: [] }, store as never)
      const ok = got.filter((x) => x.ok)
      let need = 300
      const expect: string[] = []
      for (const x of oldest) {
        if (need <= 0) break
        expect.push(x.code)
        need -= Number(x.qty)
      }
      check(`300 checked in one call: the oldest stickers in order (${ok.length})`, ok.map((x) => x.code).join() === expect.join() && near(ok.reduce((t, x) => t + (x.ok ? x.qty : 0), 0), 300), JSON.stringify(got.map((x) => [x.code, x.ok ? x.qty : x.problem.code])))
      const newestFirst = await checkStickersInOrder(mr.id, { lineId: bl.id, qty: 300, candidates: [...oldest].reverse().map((x) => x.id), picked: [] }, store as never)
      check('newest first: stopped by FIFO at once, nothing taken', newestFirst.length === 1 && !newestFirst[0].ok && newestFirst[0].problem.code === 'FIFO_OLDER', JSON.stringify(newestFirst.map((x) => (x.ok ? x.code : x.problem.code))))
      const owed = Number(bl.requestedQty) - Number(bl.issuedQty)
      const capped = await checkStickersInOrder(mr.id, { lineId: bl.id, qty: owed + 1000, candidates: oldest.map((x) => x.id), picked: [] }, store as never)
      check(`never more than is owed (${owed})`, capped.filter((x) => x.ok).reduce((t, x) => t + (x.ok ? x.qty : 0), 0) <= owed + 1e-9)
      const after = await prisma.stockPackage.findMany({ where: { id: { in: oldest.map((x) => x.id) } }, select: { id: true, qty: true } })
      check('…and nothing was issued: every sticker as it was', JSON.stringify(after.map((x) => [x.id, Number(x.qty)]).sort()) === JSON.stringify(before.map((x) => [x.id, Number(x.qty)]).sort()))
    }
  }

  section('The issue body')
  check('a go with nothing in it is refused', !issueAllSchema.safeParse({ stickers: [], lines: [] }).success)
  check('a reason longer than 200 letters is refused', !issueAllSchema.safeParse({ stickers: [{ packageId: 'p', lineId: 'l', qty: 1, unscanned: true, unscannedReason: 'x'.repeat(201) }] }).success)
  check('a sticker with no quantity is refused', !issueAllSchema.safeParse({ stickers: [{ packageId: 'p', lineId: 'l', qty: 0 }] }).success)
  check('a sticker with neither its id nor its code is refused', !issueAllSchema.safeParse({ stickers: [{ lineId: 'l', qty: 1 }] }).success)

  console.log(`\n${pass} passed, ${fail} failed`)
  await prisma.$disconnect()
  process.exit(fail ? 1 : 0)
}

main().catch(async (e) => {
  console.error(e)
  await prisma.$disconnect()
  process.exit(1)
})
