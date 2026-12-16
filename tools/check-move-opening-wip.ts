/**
 * The one-off move of opening work in progress already at the process floors
 * (docs/superpowers/specs/2026-12-15-opening-wip-on-floor-design.md §10), Task 8:
 * tools/move-opening-wip-to-floor.ts, tried on the demo.
 *
 * Demo only (lderp_demo, on this machine): it saves ZZTEST data the way the
 * opening stock and Process Stock's "Move pieces" did before the floor took
 * over (stock-ledger rows at the process floors' stores), then runs the tool
 * on those two entries only (--entry), as the owner would run it:
 *
 *   - the dry run says, for each line or balance, where it goes on the
 *     Production Floor, or why it is not moved (no approved BOM, a stage off
 *     the route, at a store or a job worker's store, not a garment);
 *   - a rehearsal changes nothing; --apply without --user is refused;
 *   - with the books locked up to the first entry's day (rolled back), its
 *     rows are not moved, each saying the period is closed, the second
 *     entry's still go, and the totals still close;
 *   - --apply: opening pieces at the floors before = pieces placed + pieces
 *     refused; the floors' stock for those pieces is nought after, the refused
 *     ones untouched; each whole line became its own bundle (the line carries
 *     its MO and bundle), a balance's lines carry the MO only; every placed
 *     balance left the stock ledger by an OPENING_TO_FLOOR row at the ledger's
 *     own value; one audit entry; no voucher;
 *   - a row placed on its own is taken back as any opening row is (Task 5),
 *     with no stock movement; a balance's line is refused, saying why, and so
 *     is the whole entry, in words for a whole entry;
 *   - --entry's header says other lines of the same balances move too; an
 *     audit note that cannot be written after the move says it moved;
 *   - a second --apply moves nothing;
 *   - the address guard: another machine's database is refused without
 *     printing its address or password.
 *
 * The data stays on the demo, named ZZTEST. From apps/api:
 *
 *   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_demo?schema=ld_erp" npx tsx ../../tools/check-move-opening-wip.ts
 *
 * SHOW_TOOL=1 also prints what the tool printed each time, as the owner would read it.
 */
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import type { Prisma } from '@prisma/client'
import { prisma } from '../packages/database/src/index'
import { runAs } from '../apps/api/src/lib/requestContext'
import { nextDocumentNumber } from '../apps/api/src/lib/docNumber'
import { balanceOf, closedPeriodWords, lockedBalanceOf, recordMovement, sharesOf, transferStock } from '../apps/api/src/services/stock.service'
import { floorFor } from '../apps/api/src/services/processFloor.service'
import { approveChangeIn, requestChangeIn } from '../apps/api/src/services/openingControl.service'
import { applyMove, noteTheMove, planMove, printPlan } from './move-opening-wip-to-floor'
import { approvedBom } from './testBom'

let pass = 0, fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 900)}` : ''}`)
}
const HERE = dirname(resolve(process.argv[1]))
const TOOL = resolve(HERE, 'move-opening-wip-to-floor.ts')
// Node itself runs tsx, with no shell between: a folder name with a space in it stays one argument.
const TSX = resolve(HERE, '..', 'node_modules', 'tsx', 'dist', 'cli.mjs')
const tool = (args: string[], env: Record<string, string | undefined> = {}) => {
  const { APPROVED_FOR_LIVE: _inherited, ...base } = process.env
  const r = spawnSync(process.execPath, [TSX, TOOL, ...args], { env: { ...base, ...env }, encoding: 'utf8', timeout: 600_000 })
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`
  // SHOW_TOOL=1: what the tool printed, as the owner would read it.
  if (process.env.SHOW_TOOL) console.log(`\n--- move-opening-wip-to-floor ${args.join(' ')} (exit ${r.status})\n${out.replace(/^prisma:.*\n?/gm, '')}---\n`)
  return { code: r.status, out }
}
const ROLLBACK = new Error('ROLLBACK')
const day = (offset: number) => {
  const d = new Date(Date.now() + 330 * 60_000)
  d.setUTCDate(d.getUTCDate() + offset)
  return new Date(`${d.toISOString().slice(0, 10)}T00:00:00.000Z`)
}
const low = (s?: string | null) => (s ?? '').trim().toLowerCase()
const squash = (s?: string | null) => low(s).replace(/[^a-z0-9]/g, '')

type Owner = { ownership: 'OWNED' | 'CUSTOMER_OWNED'; ownerCustomerId: string | null }
type OldRow = {
  row: number
  date: Date
  process: { id: string; name: string }
  warehouseId: string
  item: { id: string; code: string }
  colour?: string | null
  sizeId?: string | null
  qty: number
  rate: number
  status: 'OK' | 'HOLD' | 'REJECTED' | 'B_GRADE'
  orderNo?: string | null
  lotNo?: string | null
  bundleNo?: string | null
  brandId?: string | null
  ownerCustomerId?: string | null
}
const GRADE = { OK: 'A', HOLD: 'R', REJECTED: 'R', B_GRADE: 'B' } as const

/**
 * An opening entry as the code before the floor took over saved it
 * (openingStock.service postImport at 7b5fc5c05): the entry, a stock-ledger IN
 * row per line at its place (a process floor's store, a store or a unit),
 * tagged with the order, size, grade, lot, brand and owner, and the line.
 */
async function oldEntry(rows: OldRow[], userId: string, fileName: string) {
  return runAs(userId, () =>
    prisma.$transaction(
      async (tx) => {
        const latest = rows.reduce((d, r) => (r.date > d ? r.date : d), rows[0].date)
        const number = await nextDocumentNumber(tx, 'OPS', latest)
        const doc = await tx.openingStock.create({ data: { number, fileName, kind: 'SFG', notes: 'ZZTEST opening at the process floors, saved the old way (move check)', createdById: userId } })
        const ordered = [...rows].sort((a, b) => a.date.getTime() - b.date.getTime() || a.row - b.row)
        for (const d of ordered) {
          const owner: Owner = d.ownerCustomerId ? { ownership: 'CUSTOMER_OWNED', ownerCustomerId: d.ownerCustomerId } : { ownership: 'OWNED', ownerCustomerId: null }
          const grade = GRADE[d.status]
          const posted = await recordMovement(tx, {
            brandId: d.brandId ?? null,
            ...owner,
            itemId: d.item.id,
            warehouseId: d.warehouseId,
            transactionType: 'OPENING',
            direction: 'IN',
            qty: d.qty,
            unitRate: d.rate,
            referenceType: 'OPENING_IMPORT',
            referenceId: doc.id,
            batchNumber: d.lotNo ?? null,
            orderNo: d.orderNo ?? null,
            sizeId: d.sizeId ?? null,
            grade,
            transactionDate: d.date,
            notes: [`${number} row ${d.row}`, d.bundleNo ? `bundle ${d.bundleNo}` : null].filter(Boolean).join(' · '),
            stickers: 'caller',
          })
          const dedupeKey = [d.item.id, d.warehouseId, d.sizeId ?? '', grade, squash(d.orderNo), squash(d.lotNo), squash(d.bundleNo), ...(d.brandId ? [d.brandId] : []), ...(d.ownerCustomerId ? [`customer:${d.ownerCustomerId}`] : [])].join('|')
          await tx.openingStockLine.create({
            data: {
              openingStockId: doc.id,
              rowNo: d.row,
              openingDate: d.date,
              processText: d.process.name,
              departmentId: d.process.id,
              warehouseId: d.warehouseId,
              orderNo: d.orderNo ?? null,
              itemId: d.item.id,
              itemCodeText: d.item.code,
              colour: d.colour ?? null,
              sizeId: d.sizeId ?? null,
              lotNo: d.lotNo ?? null,
              bundleNo: d.bundleNo ?? null,
              qty: d.qty,
              unitRate: d.rate,
              value: Math.round(d.qty * d.rate * 100) / 100,
              status: d.status,
              grade,
              dedupeKey,
              valuationPending: d.rate === 0 && !d.ownerCustomerId,
              ledgerId: posted.ledgerId,
              brandId: d.brandId ?? null,
              ...owner,
            },
          })
        }
        return { id: doc.id, number }
      },
      { timeout: 120_000, maxWait: 20_000 },
    ),
  )
}

/**
 * Inventory → Process Stock's "Move pieces", as it was (processStock.service
 * moveStock at 92131d877): an STN with the order and bundle on its line, the
 * pieces taken off one place and put on the other share by share, our own
 * first-quality pieces only.
 */
async function oldMovePieces(input: { itemId: string; fromWarehouseId: string; toWarehouseId: string; orderNo: string; sizeId: string; qty: number; bundleNo?: string; date: Date }, userId: string) {
  return runAs(userId, () =>
    prisma.$transaction(async (tx) => {
      const [from, to] = await Promise.all([
        tx.warehouse.findUniqueOrThrow({ where: { id: input.fromWarehouseId }, select: { id: true, name: true } }),
        tx.warehouse.findUniqueOrThrow({ where: { id: input.toWarehouseId }, select: { id: true, name: true } }),
      ])
      const all = await lockedBalanceOf(tx, { itemId: input.itemId, warehouseId: from.id, ownership: 'OWNED', sizeId: input.sizeId, grade: 'A' })
      if (input.qty > all.qty) throw new Error(`${from.name} has ${all.qty}, not ${input.qty}`)
      const transferNumber = await nextDocumentNumber(tx, 'STN', input.date)
      const transfer = await tx.stockTransfer.create({
        data: {
          transferNumber,
          fromWarehouseId: from.id,
          toWarehouseId: to.id,
          transferDate: input.date,
          notes: 'ZZTEST Move pieces, the old way (move check)',
          movedById: userId,
          lines: { create: [{ itemId: input.itemId, qty: input.qty, sizeId: input.sizeId, orderNo: input.orderNo, lotNo: null, bundleNo: input.bundleNo ?? null }] },
        },
        include: { lines: true },
      })
      for (const line of transfer.lines) {
        const shares = (await sharesOf(tx, { itemId: input.itemId, warehouseId: from.id, ownership: 'OWNED', sizeId: line.sizeId, grade: 'A' })).filter((x) => x.qty > 0.0005)
        let left = Number(line.qty)
        let first = true
        for (const sh of shares) {
          if (left <= 0.0005) break
          const q = Math.min(left, sh.qty)
          const carried = await balanceOf(tx, { itemId: input.itemId, warehouseId: from.id, ownership: 'OWNED', sizeId: line.sizeId, grade: 'A', brandId: sh.brandId })
          await transferStock(tx, {
            brandId: sh.brandId,
            itemId: input.itemId,
            fromWarehouseId: from.id,
            toWarehouseId: to.id,
            qty: q,
            referenceType: 'STOCK_TRANSFER',
            referenceId: transfer.id,
            sizeId: line.sizeId,
            grade: 'A',
            batchNumber: line.lotNo,
            orderNo: input.orderNo,
            transactionDate: input.date,
            notes: [`${transferNumber}: ${from.name} → ${to.name}`, input.orderNo, line.bundleNo ? `bundle ${line.bundleNo}` : null].filter(Boolean).join(' · '),
            stickers: 'caller',
          })
          if (first) await tx.stockTransferLine.update({ where: { id: line.id }, data: { qty: q, unitRate: carried.avgRate, brandId: sh.brandId } })
          first = false
          left -= q
        }
      }
      return transferNumber
    }),
  )
}

/** Pieces of a balance at a place (every share), for one order. */
async function piecesAt(itemId: string, warehouseId: string, sizeId: string | null, grade: string, orderNo: string | null, ownership: 'OWNED' | 'CUSTOMER_OWNED' = 'OWNED') {
  const r = await prisma.stockLedger.aggregate({ where: { itemId, warehouseId, sizeId, grade, ownership, orderNo }, _sum: { inQty: true, outQty: true } })
  return Number(r._sum.inQty ?? 0) - Number(r._sum.outQty ?? 0)
}

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? 'postgresql://x@nowhere/none')
  if (!['localhost', '127.0.0.1'].includes(url.hostname)) {
    console.error('Refusing to run: it saves ZZTEST data, so only on the demo database on this machine.')
    process.exitCode = 2
    return
  }
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_demo') {
    console.error('Refusing to run: it saves ZZTEST data, so only on lderp_demo.')
    process.exitCode = 2
    return
  }
  const stamp = Date.now().toString(36).toUpperCase().slice(-6)
  const admin =
    (await prisma.user.findFirst({ where: { email: 'zztest.admin@ldcottonmills.com', status: 'ACTIVE' }, select: { id: true, email: true } })) ??
    (await prisma.user.findFirstOrThrow({ where: { email: { startsWith: 'zztest' }, status: 'ACTIVE', role: { name: 'Super Admin' } }, select: { id: true, email: true } }))
  const adminEmail = admin.email!

  // ── The masters: a style (made once) with this run's two colours — A with an approved BOM, N without —
  // its route Cutting → Stitching → Finishing, the finished items, a fabric, the floors, a store and a unit's store. ──
  const model = await prisma.style.findFirstOrThrow({ where: { code: 'ZZTEST-SH-01' }, select: { brandType: true, brandId: true, category: true, sizeGroupId: true, brand: { select: { type: true } } } })
  const style = await prisma.style.upsert({
    where: { code: 'ZZTEST-SH-MOW' },
    create: { code: 'ZZTEST-SH-MOW', name: 'ZZTEST opening moved to the floor', brandType: model.brandType, brandId: model.brandId, category: model.category, sizeGroupId: model.sizeGroupId, colors: [] },
    update: {},
    select: { id: true, code: true, brandId: true, sizeGroupId: true, brand: { select: { type: true } } },
  })
  const [A, N] = [`ZZA${stamp}`, `ZZN${stamp}`]
  await prisma.style.update({ where: { id: style.id }, data: { colors: [A, N] } })
  const [S, M] = await prisma.size.findMany({ where: { sizeGroupId: style.sizeGroupId! }, orderBy: { sequence: 'asc' }, select: { id: true, code: true } })
  const fgModel = await prisma.item.findFirstOrThrow({ where: { styleId: { not: null }, type: 'FINISHED_GOOD', isActive: true }, select: { categoryId: true, uomId: true, hsnCode: true, taxRateId: true } })
  const fg = (c: string, t: string) =>
    prisma.item.create({
      data: { code: `ZZTEST-MOW-${stamp}-${t}`, name: `ZZTEST moved shirt ${c}`, type: 'FINISHED_GOOD', styleId: style.id, color: c, categoryId: fgModel.categoryId, uomId: fgModel.uomId, hsnCode: fgModel.hsnCode, taxRateId: fgModel.taxRateId, standardRate: 250 },
      select: { id: true, code: true },
    })
  const [itemA, itemN] = [await fg(A, 'A'), await fg(N, 'N')]
  await approvedBom(prisma, style.id, A)
  const fabricCat = await prisma.itemCategory.findFirstOrThrow({ where: { name: 'Fabric', isActive: true }, select: { id: true } })
  const mtr = await prisma.uOM.findFirstOrThrow({ where: { symbol: 'mtr' }, select: { id: true } })
  const fabric = await prisma.item.create({ data: { code: `ZZTEST-MOW-${stamp}-F`, name: `ZZTEST moved fabric ${stamp}`, type: 'RAW_MATERIAL', categoryId: fabricCat.id, uomId: mtr.id, standardRate: 100 }, select: { id: true, code: true } })
  const op = (name: string) => prisma.operation.findFirstOrThrow({ where: { name, isActive: true }, select: { id: true, departmentId: true, name: true, department: { select: { id: true, name: true } } } })
  const [cutOp, sewOp, finOp, fusOp] = [await op('Cutting'), await op('Stitching'), await op('Finishing'), await op('Fusing')]
  if (!(await prisma.routing.findFirst({ where: { styleId: style.id, isActive: true }, select: { id: true } }))) {
    await prisma.routing.create({
      data: { code: 'ZZTEST-RT-MOW', name: 'ZZTEST route for the opening move check', styleId: style.id, steps: { create: [cutOp, sewOp, finOp].map((o, i) => ({ sequence: i + 1, operationId: o.id, departmentId: o.departmentId })) } },
    })
  }
  const [cutF, sewF, finF, fusF] = await prisma.$transaction((tx) => Promise.all([cutOp, sewOp, finOp, fusOp].map((o) => floorFor(tx, o.departmentId))))
  const store = await prisma.warehouse.findFirstOrThrow({ where: { isActive: true, kind: 'GENERAL', departmentId: null, jobWorkerId: null, name: { startsWith: 'ZZTEST' }, purpose: { not: 'SAMPLING' } }, select: { id: true, name: true } })
  const unit = await prisma.warehouse.findFirstOrThrow({ where: { isActive: true, kind: 'JOB_WORK', name: { startsWith: 'ZZTEST' } }, select: { id: true, name: true } })
  const customer = await prisma.customer.findFirstOrThrow({ where: { isActive: true, isBlacklisted: false, name: { startsWith: 'ZZTEST' } }, select: { id: true } })
  // E2's first row names the style's own brand (a brand's share in the ledger); the rest are central stock.
  const ownBrand = style.brandId && style.brand?.type !== 'CUSTOM' ? style.brandId : null
  check('test style, colours, items, BOM, route, floors, store and unit', Boolean(itemA && itemN && fabric && S && M && cutF && sewF && finF && fusF && store && unit))

  const R1 = `ZZ-MOW-${stamp}`
  const R2 = `ZZ-MOW2-${stamp}`
  const [D1, D2] = [day(-3), day(-2)]
  const g = { item: itemA, colour: A }
  const e1 = await oldEntry(
    [
      { row: 1, date: D1, process: sewOp.department, warehouseId: sewF.id, ...g, sizeId: S.id, qty: 30, rate: 40, status: 'OK', orderNo: R1, bundleNo: `OLD-${stamp}-1` },
      { row: 2, date: D1, process: cutOp.department, warehouseId: cutF.id, ...g, sizeId: M.id, qty: 20, rate: 30, status: 'OK', orderNo: R1, bundleNo: `OLD-${stamp}-2` },
      { row: 3, date: D1, process: finOp.department, warehouseId: finF.id, ...g, sizeId: S.id, qty: 10, rate: 45, status: 'HOLD', orderNo: R1 },
      { row: 4, date: D1, process: sewOp.department, warehouseId: sewF.id, item: itemN, colour: N, sizeId: S.id, qty: 15, rate: 40, status: 'OK', orderNo: R2 },
      { row: 5, date: D1, process: cutOp.department, warehouseId: cutF.id, item: fabric, qty: 50, rate: 100, status: 'OK' },
      { row: 6, date: D1, process: sewOp.department, warehouseId: store.id, ...g, sizeId: S.id, qty: 5, rate: 40, status: 'OK', orderNo: R1 },
      { row: 7, date: D1, process: sewOp.department, warehouseId: unit.id, ...g, sizeId: M.id, qty: 4, rate: 40, status: 'OK', orderNo: R1 },
    ],
    admin.id,
    `zz-mow-${stamp}-1.xlsx`,
  )
  // Move pieces, the old way: part of row 2 from the cutting floor to stitching, to fusing (off the route) and to a store.
  const moved = []
  for (const [to, qty] of [[sewF.id, 8], [fusF.id, 3], [store.id, 2]] as const) {
    moved.push(await oldMovePieces({ itemId: itemA.id, fromWarehouseId: cutF.id, toWarehouseId: to, orderNo: R1, sizeId: M.id, qty, bundleNo: `OLD-${stamp}-2`, date: new Date(D1.getTime() + 6 * 3600_000) }, admin.id))
  }
  const e2 = await oldEntry(
    [
      { row: 1, date: D2, process: sewOp.department, warehouseId: sewF.id, ...g, sizeId: S.id, qty: 12, rate: 40, status: 'OK', orderNo: R1, bundleNo: `OLD-${stamp}-3`, brandId: ownBrand },
      { row: 2, date: D2, process: sewOp.department, warehouseId: sewF.id, ...g, sizeId: S.id, qty: 9, rate: 40, status: 'OK' },
      { row: 3, date: D2, process: sewOp.department, warehouseId: sewF.id, ...g, sizeId: S.id, qty: 7, rate: 0, status: 'OK', ownerCustomerId: customer.id },
    ],
    admin.id,
    `zz-mow-${stamp}-2.xlsx`,
  )
  check('the old way: two entries posted at the floors, a store and a unit, and three moves by Move pieces', moved.length === 3 && (await piecesAt(itemA.id, cutF.id, M.id, 'A', R1)) === 7 && (await piecesAt(itemA.id, sewF.id, S.id, 'A', R1)) === 42)
  const scope = ['--entry', e1.number, '--entry', e2.number]
  const lineOf = async (entryId: string, rowNo: number) =>
    prisma.openingStockLine.findFirstOrThrow({ where: { openingStockId: entryId, rowNo }, select: { id: true, moId: true, bundleId: true, qty: true, bundle: { select: { id: true, code: true, oldRef: true, qty: true } } } })

  // ── The dry run: where each goes, and what is not moved and why. ──
  const plan = await planMove(prisma, { entries: [e1.number, e2.number] })
  const rowFor = (ref: string) => plan.rows.find((r) => r.kind === 'LINE' && r.lineRefs.length === 1 && r.lineRefs[0] === ref)
  const balanceAt = (floorId: string) => plan.rows.find((r) => r.kind === 'BALANCE' && r.warehouseId === floorId && r.itemId === itemA.id)
  const ok = (r?: { goesTo: unknown; problems: string[] }) => !!r?.goesTo && !r.problems.length
  const newR1 = `New production order (opening) · ref ${R1}`
  check('dry run: a whole line still at its floor goes as its own row', ok(rowFor(`${e1.number} row 1`)) && rowFor(`${e1.number} row 1`)?.qty === 30 && rowFor(`${e1.number} row 1`)?.goesTo?.label === newR1, rowFor(`${e1.number} row 1`))
  check('dry run: a held line goes as its own row at its floor', ok(rowFor(`${e1.number} row 3`)) && rowFor(`${e1.number} row 3`)?.status === 'HOLD', rowFor(`${e1.number} row 3`))
  check(
    "dry run: the second entry's lines go as their own rows — one with the same reference and a brand's share, one with none, one a customer's",
    ok(rowFor(`${e2.number} row 1`)) && ok(rowFor(`${e2.number} row 2`)) && ok(rowFor(`${e2.number} row 3`)) && rowFor(`${e2.number} row 2`)?.goesTo?.label === 'New production order (opening)' && rowFor(`${e2.number} row 3`)?.ownerCustomerId === customer.id,
    [rowFor(`${e2.number} row 1`), rowFor(`${e2.number} row 2`), rowFor(`${e2.number} row 3`)],
  )
  const cutBal = balanceAt(cutF.id)
  const sewBal = balanceAt(sewF.id)
  const fusBal = balanceAt(fusF.id)
  check(
    'dry run: a line partly moved away is placed as balances where its pieces are now, dated with its own date',
    ok(cutBal) && cutBal?.qty === 7 && ok(sewBal) && sewBal?.qty === 8 && cutBal?.lineRefs.join() === `${e1.number} row 2` && sewBal?.lineRefs.join() === `${e1.number} row 2` && cutBal?.openingDate.getTime() === D1.getTime(),
    { cutBal, sewBal },
  )
  check(
    'dry run: refused — a colour with no approved BOM, and pieces moved to a stage off the route',
    !rowFor(`${e1.number} row 4`)?.goesTo &&
      (rowFor(`${e1.number} row 4`)?.problems ?? []).includes(`${style.code} in ${N} has no approved BOM. Approve one in Masters → Bill of Materials.`) &&
      fusBal?.qty === 3 &&
      !fusBal.goesTo &&
      (fusBal.problems[0] ?? '').startsWith(`${fusOp.department.name} is not on ${style.code}'s route`),
    { row4: rowFor(`${e1.number} row 4`), fusBal },
  )
  const nm = (kind: string, warehouseId: string, itemId: string, sizeId: string | null) => plan.notMoved.find((x) => x.kind === kind && x.warehouseId === warehouseId && x.itemId === itemId && x.sizeId === sizeId)
  check(
    "dry run: not moved — a line entered at a store, one at a job worker's store, pieces Move pieces took to a store, fabric at a floor",
    nm('STORE', store.id, itemA.id, S.id)?.qty === 5 &&
      nm('STORE', unit.id, itemA.id, M.id)?.qty === 4 &&
      /job worker/.test(nm('STORE', unit.id, itemA.id, M.id)?.where ?? '') &&
      nm('STORE', store.id, itemA.id, M.id)?.qty === 2 &&
      /Move pieces/.test(nm('STORE', store.id, itemA.id, M.id)?.reason ?? '') &&
      nm('NOT_GARMENT', cutF.id, fabric.id, null)?.qty === 50,
    plan.notMoved,
  )
  check(
    'dry run totals: 101 opening pieces at the floors = 83 to move + 18 refused',
    plan.totals.atFloors === 101 && plan.totals.toMove === 83 && plan.totals.refusedAtFloors === 18 && plan.rows.filter(ok).length === 7 && plan.rows.length === 9,
    plan.totals,
  )
  const dry = tool(scope)
  check(
    'the dry run on the command line: the summary, each row and why not, nothing written',
    dry.code === 0 && /Dry run/i.test(dry.out) && dry.out.includes(`${e1.number} row 1`) && dry.out.includes(newR1) && /Not moved/.test(dry.out) && dry.out.includes('no approved BOM') && /Nothing was written/i.test(dry.out),
    dry.out.slice(0, 1500),
  )
  // Final review: --entry reaches every line of the balances those entries' lines are in, so the header says so.
  check(
    '--entry: the header says other lines of the same balances move with them',
    dry.out.includes(`Only the balances holding what opening entries ${e1.number}, ${e2.number} brought in. Other lines in the same balances (the same item, order, size, status, brand and owner at one floor) move with them, whichever entry they are on.`),
    dry.out.slice(0, 600),
  )

  // ── Refusals before anything is written. ──
  const noUser = tool(['--apply', ...scope])
  check('--apply without --user is refused', noUser.code === 2 && /--user/.test(noUser.out), noUser.out.slice(0, 400))
  const nobody = tool(['--apply', '--user', `nobody-${stamp}@zz.invalid`, ...scope])
  check('--apply as someone who is not a user is refused', nobody.code === 2 && /no user/i.test(nobody.out), nobody.out.slice(0, 400))
  const far = 'postgresql://zzuser:Zz5ecretPw@db.invalid:5432/elsewhere?schema=ld_erp'
  const remote = tool([], { DATABASE_URL: far, DIRECT_URL: far })
  check('a database on another machine is refused, its address and password not printed', remote.code === 2 && /this machine/.test(remote.out) && !remote.out.includes('Zz5ecretPw') && !remote.out.includes('db.invalid'), remote.out.slice(0, 400))
  const approved = tool([], { DATABASE_URL: far, DIRECT_URL: far, APPROVED_FOR_LIVE: 'yes' })
  check('with APPROVED_FOR_LIVE=yes it goes on, and a failed connection still prints no address or password', approved.code === 1 && !approved.out.includes('Zz5ecretPw') && !approved.out.includes('db.invalid'), approved.out.slice(0, 400))

  // ── The rehearsal: the move and its checks, rolled back. ──
  const mosOfStyle = () => prisma.manufacturingOrder.count({ where: { lines: { some: { styleId: style.id } } } })
  const mosBefore = await mosOfStyle()
  const rehearse = tool(['--rehearse', '--user', adminEmail, ...scope])
  check(
    'the rehearsal moves everything, its totals agree, and it is rolled back',
    rehearse.code === 0 && /Rehears/i.test(rehearse.out) && /rolled back/i.test(rehearse.out) && (await mosOfStyle()) === mosBefore && (await piecesAt(itemA.id, sewF.id, S.id, 'A', R1)) === 42,
    rehearse.out.slice(-1500),
  )

  // ── The books locked up to the first entry's day (rolled back): its rows and balances are not moved, each
  // saying the period is closed, in a stock movement's words; the second entry's still go; the totals close. ──
  try {
    await prisma.$transaction(
      async (tx: Prisma.TransactionClient) => {
        const co = await tx.company.findFirstOrThrow({ select: { id: true } })
        const lockDay = D1.toISOString().slice(0, 10)
        await tx.company.update({ where: { id: co.id }, data: { booksLockedUpTo: new Date(`${lockDay}T00:00:00+05:30`) } })
        const lockWords = closedPeriodWords(lockDay)
        const locked = await planMove(tx, { entries: [e1.number, e2.number] })
        const [ofE1, ofE2] = [locked.rows.filter((r) => r.entry.id === e1.id), locked.rows.filter((r) => r.entry.id === e2.id)]
        check(
          "books locked to the first entry's day: its 3 lines and 3 balances are not moved, each saying the period is closed; the second entry's 3 still go",
          ofE1.length === 6 && ofE1.every((r) => !r.goesTo && r.problems[0] === lockWords) && ofE2.length === 3 && ofE2.every(ok),
          { lockWords, ofE1: ofE1.map((r) => ({ refs: r.lineRefs, problems: r.problems })), ofE2: ofE2.map((r) => r.problems) },
        )
        check('…and the totals still close: 101 at the floors = 28 to move + 73 not moved', locked.totals.atFloors === 101 && locked.totals.toMove === 28 && locked.totals.refusedAtFloors === 73, locked.totals)
        const printed: string[] = []
        printPlan(locked, null, (s) => printed.push(s))
        const text = printed.join('\n')
        check('the dry run lists them under "Not moved", with the reason', text.indexOf('Not moved\n') > 0 && text.slice(text.indexOf('Not moved\n')).includes(`${e1.number} row 1 · `) && text.includes(`at Stitching Floor: ${lockWords}`), text.slice(-1500))
        const done = await applyMove(tx, { entries: [e1.number, e2.number], userId: admin.id })
        check(
          'applied with the lock: only the second entry moves, and its checks agree (101 = 28 placed + 73 left; 73 left at the floors)',
          done.placed.length === 3 && done.placed.every((p) => p.row.entry.id === e2.id) && done.totals.before === 101 && done.totals.placed === 28 && done.totals.left === 73 && done.totals.atFloorsAfter === 73 && done.totals.againToMove === 0,
          done.totals,
        )
        throw ROLLBACK
      },
      { timeout: 300_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }

  // ── The move. ──
  const started = new Date()
  const ledgerBefore = await prisma.stockLedger.count({ where: { itemId: itemA.id } })
  const applied = tool(['--apply', '--user', adminEmail, ...scope])
  check('--apply: done', applied.code === 0 && /Done/.test(applied.out), applied.out.slice(-2000))
  const mos = await prisma.manufacturingOrder.findMany({
    where: { lines: { some: { styleId: style.id, color: A } } },
    select: { id: true, moNumber: true, openingRef: true, openingEntryId: true, customerId: true, isJobWork: true, status: true, lines: { select: { sizes: { select: { sizeId: true, qty: true } } } } },
  })
  const mo1 = mos.find((m) => m.openingRef === R1)
  const mo2 = mos.find((m) => !m.openingRef && !m.customerId)
  const mo3 = mos.find((m) => !m.openingRef && m.customerId === customer.id)
  const planned = (m: typeof mo1, sizeId: string) => m?.lines.flatMap((l) => l.sizes).filter((z) => z.sizeId === sizeId).reduce((t, z) => t + z.qty, 0) ?? 0
  check(
    'three opening MOs: the old reference made by the first entry and grown by the second, a plain one and a job-work one made by the second',
    mos.length === 3 && mo1?.openingEntryId === e1.id && planned(mo1, S.id) === 52 && planned(mo1, M.id) === 15 && mo2?.openingEntryId === e2.id && planned(mo2, S.id) === 9 && mo3?.openingEntryId === e2.id && mo3?.isJobWork === true && planned(mo3, S.id) === 7 && mos.every((m) => m.status === 'RELEASED'),
    mos,
  )
  const opening = await prisma.wipEntry.findMany({
    where: { moId: { in: mos.map((m) => m.id) }, eventType: 'OPENING' },
    select: { qty: true, bucket: true, bundleId: true, step: { select: { departmentId: true } } },
  })
  const placed = opening.reduce((t, e) => t + e.qty, 0)
  check('opening pieces at the floors before (101) = placed on the floor (83) + refused (18)', placed === 83 && plan.totals.atFloors === placed + plan.totals.refusedAtFloors, { placed })
  const after = {
    sewS: await piecesAt(itemA.id, sewF.id, S.id, 'A', R1),
    sewM: await piecesAt(itemA.id, sewF.id, M.id, 'A', R1),
    cutM: await piecesAt(itemA.id, cutF.id, M.id, 'A', R1),
    finS: await piecesAt(itemA.id, finF.id, S.id, 'R', R1),
    sewPlain: await piecesAt(itemA.id, sewF.id, S.id, 'A', null),
    sewTheirs: await piecesAt(itemA.id, sewF.id, S.id, 'A', null, 'CUSTOMER_OWNED'),
    fusM: await piecesAt(itemA.id, fusF.id, M.id, 'A', R1),
    sewN: await piecesAt(itemN.id, sewF.id, S.id, 'A', R2),
    storeM: await piecesAt(itemA.id, store.id, M.id, 'A', R1),
    storeS: await piecesAt(itemA.id, store.id, S.id, 'A', R1),
    unitM: await piecesAt(itemA.id, unit.id, M.id, 'A', R1),
    fabric: await piecesAt(fabric.id, cutF.id, null, 'A', null),
  }
  check(
    "the floors' stock for the moved pieces is nought; the refused, the store's, the unit's and the fabric stay",
    after.sewS === 0 && after.sewM === 0 && after.cutM === 0 && after.finS === 0 && after.sewPlain === 0 && after.sewTheirs === 0 && after.fusM === 3 && after.sewN === 15 && after.storeM === 2 && after.storeS === 5 && after.unitM === 4 && after.fabric === 50,
    after,
  )
  const sewValue = await prisma.$queryRaw<Array<{ qty: number; value: number }>>`
    SELECT COALESCE(SUM("inQty" - "outQty"), 0)::float8 AS qty, COALESCE(SUM(("inQty" - "outQty") * COALESCE("unitRate", 0)), 0)::float8 AS value
      FROM ld_erp.stock_ledger WHERE "itemId" = ${itemA.id} AND "warehouseId" IN (${sewF.id}, ${cutF.id}, ${finF.id})`
  check('nothing is left at those floors, in pieces or in value: each balance left at its own value', Math.abs(sewValue[0].qty) < 1e-9 && Math.abs(sewValue[0].value) < 0.005, sewValue[0])
  const outs = await prisma.stockLedger.findMany({ where: { itemId: itemA.id, referenceType: 'OPENING_TO_FLOOR' }, select: { outQty: true, inQty: true, referenceId: true, transactionType: true, createdById: true, orderNo: true } })
  check(
    'each placed row left the stock ledger by one OPENING_TO_FLOOR row, against its opening entry, written as the user',
    outs.length === 7 && outs.reduce((t, o) => t + Number(o.outQty), 0) === 83 && outs.every((o) => Number(o.inQty) === 0 && [e1.id, e2.id].includes(o.referenceId ?? '') && o.createdById === admin.id && o.transactionType === 'OPENING'),
    outs,
  )
  const [l1, l2, l3, l4, l5, l6, l7] = await Promise.all([1, 2, 3, 4, 5, 6, 7].map((n) => lineOf(e1.id, n)))
  const [m1, m2, m3] = await Promise.all([1, 2, 3].map((n) => lineOf(e2.id, n)))
  check(
    'each whole line carries its MO and its own bundle (its pieces, its old reference)',
    [l1, l3, m1, m2, m3].every((l) => l.moId && l.bundleId && l.bundle?.qty === Number(l.qty)) && l1.moId === mo1?.id && m1.moId === mo1?.id && m2.moId === mo2?.id && m3.moId === mo3?.id && l1.bundle?.oldRef === `OLD-${stamp}-1` && m1.bundle?.oldRef === `OLD-${stamp}-3`,
    { l1, l3, m1, m2, m3 },
  )
  check("a balance's line carries its MO only; the lines not moved carry nothing", l2.moId === mo1?.id && !l2.bundleId && [l4, l5, l6, l7].every((l) => !l.moId && !l.bundleId), { l2, l4, l5, l6, l7 })
  const at = (bundleId: string | null | undefined) => opening.filter((e) => e.bundleId === bundleId)
  const cutBundle = opening.find((e) => e.step.departmentId === cutOp.departmentId)
  check(
    'on the floor at their stages: in hand at Stitching, held at Finishing, done at Cutting (the balance moved there)',
    at(l1.bundleId)[0]?.step.departmentId === sewOp.departmentId && at(l1.bundleId)[0]?.bucket === 'WIP' && at(l3.bundleId)[0]?.step.departmentId === finOp.departmentId && at(l3.bundleId)[0]?.bucket === 'REJECTED' && cutBundle?.qty === 7 && cutBundle?.bucket === 'DONE',
    opening,
  )
  const audits = await prisma.auditLog.findMany({ where: { userId: admin.id, entityType: 'OpeningToFloor', createdAt: { gte: started } }, select: { after: true } })
  check('one audit entry for the run', audits.length === 1, audits)
  check('no accounting voucher', (await prisma.voucher.count({ where: { createdAt: { gte: started } } })) === 0)

  // ── Taking back (Task 5): a row placed on its own, with no stock movement; a balance's line refused. ──
  try {
    await prisma.$transaction(
      async (tx: Prisma.TransactionClient) => {
        const asked = await requestChangeIn(tx, { openingStockId: e1.id, kind: 'REVERSAL', reason: 'ZZTEST take back a moved row', lines: [{ lineId: l1.id }] }, admin.id)
        const done = await approveChangeIn(tx, asked.id, { id: admin.id, isAdmin: true })
        const left = await tx.wipEntry.aggregate({ where: { bundleId: l1.bundleId! }, _sum: { qty: true } })
        check('a row placed on its own is taken back as any opening row (its bundle off the floor)', done.status === 'APPROVED' && done.floor === 1 && (left._sum.qty ?? 0) === 0, { done, left })
        check('…and the take-back posts no stock movement', (await tx.stockLedger.count({ where: { itemId: itemA.id } })) === ledgerBefore + 7)
        throw ROLLBACK
      },
      { timeout: 120_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  let refused = ''
  try {
    await prisma.$transaction((tx) => requestChangeIn(tx, { openingStockId: e1.id, kind: 'REVERSAL', reason: 'ZZTEST take back a balance line', lines: [{ lineId: l2.id }] }, admin.id))
  } catch (e) {
    refused = (e as Error).message
  }
  check("a balance's line is refused on its own, saying it went with other pieces", refused === `Row 2 went onto the production floor with other pieces of ${mo1?.moNumber}, so it cannot be taken back on its own.`, refused)
  // Final review: asked for the whole entry, the words say so.
  let refusedWhole = ''
  try {
    await prisma.$transaction((tx) => requestChangeIn(tx, { openingStockId: e1.id, kind: 'REVERSAL', reason: 'ZZTEST take back the whole entry' }, admin.id))
  } catch (e) {
    refusedWhole = (e as Error).message
  }
  check(
    "…and so is the whole entry, saying why the entry cannot be taken back whole",
    refusedWhole === `Row 2 went onto the production floor with other pieces of ${mo1?.moNumber}, so the entry cannot be taken back whole: take back its other rows on their own.`,
    refusedWhole,
  )

  // Final review: the audit note is written after the move has committed. If it cannot be written, the tool says the pieces
  // moved and the note is missing; never "nothing changed".
  const noted = await noteTheMove(admin.id, { placed: [], plan: { rows: [], notMoved: [] }, totals: {}, mos: [] } as never, async () => {
    throw new Error('ZZ audit table unreachable')
  })
  check('an audit note that cannot be written: the tool says it moved, and why the note is missing', noted === 'Moved. The audit note could not be written: ZZ audit table unreachable', noted)

  // ── Again: nothing left to move. ──
  const outsBefore = outs.length
  const again = tool(['--apply', '--user', adminEmail, ...scope])
  check(
    'a second --apply moves nothing',
    again.code === 0 && /Nothing to move/i.test(again.out) && (await mosOfStyle()) === mosBefore + 3 && (await prisma.stockLedger.count({ where: { itemId: itemA.id, referenceType: 'OPENING_TO_FLOOR' } })) === outsBefore,
    again.out.slice(-1200),
  )

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => {
    console.error(String((e as Error)?.stack ?? e).replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'))
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
