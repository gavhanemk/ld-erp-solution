/**
 * Opening Stock count sheet (26 Dec 2026, the owner's 12 points): the entry's new rules, through the test API.
 *
 *   - a stock code already counted in a store is refused there, allowed with "Add more to it" and a reason, and
 *     fine in another store (previews: nothing written);
 *   - a line of nought saves as "counted, none found": an opening line of 0, no stock movement, no sticker; an entry
 *     of noughts only saves;
 *   - an item with variants is not counted as nought itself;
 *   - the same uploaded sheet is not saved twice.
 *
 * On the production test copy lderp_restore_production only, through its API on localhost:5160. The entries this
 * run saves (noughts only: no stock, no lots, no stickers) are removed afterwards; nothing else is touched.
 * From apps/api, with DATABASE_URL set to that copy.
 */
import { randomUUID, randomBytes } from 'node:crypto'

const API = 'http://localhost:5160/api'
let failed = 0
let passed = 0
const check = (what: string, ok: boolean, got?: unknown) => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${ok ? '' : `  — got ${JSON.stringify(got).slice(0, 400)}`}`)
}

async function main() {
  const { prisma } = await import('../packages/database/src/index')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_restore_production') {
    console.error(`Refusing to run: ${db} is not the production test copy.`)
    process.exitCode = 2
    return
  }
  const login = (await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'test.admin@ldcm.test', password: 'Test@12345' }),
  }).then((r) => r.json())) as { accessToken?: string }
  if (!login.accessToken) throw new Error('Could not log in to the test API on 5160.')
  const post = async (body: unknown) => {
    const r = await fetch(`${API}/inventory/opening-stock/entry`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${login.accessToken}` }, body: JSON.stringify(body) })
    return { status: r.status, body: (await r.json()) as { code?: string; message?: string; data?: { id?: string; number?: string; rows?: Array<{ problems: string[] }>; zeros?: number; zeroProblems?: string[] } } }
  }

  // A stock code with opening stock in a store already: the dummy button on the test copy (OPS-2627-0002, Store).
  const counted = await prisma.openingStockLine.findFirstOrThrow({
    where: { qty: { gt: 0 }, openingStock: { reversedAt: null }, item: { code: 'BUT-002/WT' } },
    select: { warehouse: { select: { name: true } }, openingStock: { select: { number: true } } },
  })
  const other = await prisma.warehouse.findFirstOrThrow({ where: { isActive: true, departmentId: null, name: { not: counted.warehouse.name }, kind: { in: ['GENERAL', 'RAW_MATERIAL'] } }, select: { name: true } })
  const day = new Date().toISOString().slice(0, 10)
  const line = (location: string, extra: Record<string, string> = {}) => ({ date: day, status: 'OK', process: 'Store', location, code: 'BUT-002/WT', qty: 10, rate: '0.5', ...extra })

  const again = await post({ kind: 'RM', lines: [line(counted.warehouse.name)] })
  const said = again.body.data?.rows?.[0]?.problems ?? []
  check(`counted again in ${counted.warehouse.name}: refused, naming ${counted.openingStock.number}`, said.some((p) => p.includes('Already has opening stock') && p.includes(counted.openingStock.number)), said)
  const more = await post({ kind: 'RM', lines: [line(counted.warehouse.name, { addMore: 'Two more boxes found in the back room' })] })
  check('… with "Add more to it" and a reason: no longer refused for it', !(more.body.data?.rows?.[0]?.problems ?? []).some((p) => p.includes('Already has opening stock')), more.body)
  const elsewhere = await post({ kind: 'RM', lines: [line(other.name)] })
  check(`… in another store (${other.name}): not refused for it`, !(elsewhere.body.data?.rows?.[0]?.problems ?? []).some((p) => p.includes('Already has opening stock')), elsewhere.body)

  const parent = await post({ kind: 'RM', lines: [], zeros: [{ code: 'BUT-002', location: other.name, date: day }] })
  check('a nought for an item with variants (BUT-002): said, not saved', (parent.body.data?.zeroProblems ?? []).some((p) => p.includes('variants')), parent.body)

  const made: string[] = []
  try {
    const hash = randomBytes(32).toString('hex')
    const zero = await post({ kind: 'RM', lines: [], zeros: [{ code: 'THR-001', location: other.name, date: day }], confirm: true, requestKey: randomUUID(), fileHash: hash, notes: 'check-opening-count-sheet: removed by the check' })
    if (zero.body.data?.id) made.push(zero.body.data.id)
    check('an entry of noughts only saves', zero.status === 201 && !!zero.body.data?.number, zero.body)
    const lines = zero.body.data?.id ? await prisma.openingStockLine.findMany({ where: { openingStockId: zero.body.data.id }, select: { qty: true, ledgerId: true, packageId: true, remarks: true } }) : []
    check('… one opening line of 0, "Counted: none found", no stock movement, no sticker', lines.length === 1 && Number(lines[0].qty) === 0 && !lines[0].ledgerId && !lines[0].packageId && lines[0].remarks === 'Counted: none found.', lines)
    const ledger = zero.body.data?.id ? await prisma.stockLedger.count({ where: { referenceId: zero.body.data.id } }) : -1
    check('… and nothing in the stock ledger for it', ledger === 0, ledger)

    const twice = await post({ kind: 'RM', lines: [], zeros: [{ code: 'THR-001', location: other.name, date: day }], confirm: true, requestKey: randomUUID(), fileHash: hash })
    if (twice.body.data?.id) made.push(twice.body.data.id)
    check(`the same sheet again: refused, naming ${zero.body.data?.number}`, twice.status === 409 && twice.body.code === 'FILE_ALREADY_SAVED' && (twice.body.message ?? '').includes(zero.body.data?.number ?? '?'), twice.body)
  } finally {
    // Only what this run made: its entries of noughts (no stock, lots or stickers), their lines and audit rows.
    for (const id of made) {
      await prisma.openingStockLine.deleteMany({ where: { openingStockId: id } })
      await prisma.auditLog.deleteMany({ where: { entityType: 'OpeningStock', entityId: id } })
      await prisma.openingStock.delete({ where: { id } })
    }
    await prisma.$disconnect()
  }
  console.log(`${failed ? 'FAILED' : 'DONE'}: ${passed} passed, ${failed} failed`)
  if (failed) process.exitCode = 1
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
