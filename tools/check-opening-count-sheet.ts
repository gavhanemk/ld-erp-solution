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

  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${API}/inventory${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${login.accessToken}` }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: r.status, body: (await r.json()) as { code?: string; message?: string; data?: any } }
  }

  // ── Items to load: stock codes only, last rate, what is already counted ──
  const buttons = await prisma.itemCategory.findFirstOrThrow({ where: { name: 'Buttons & Fasteners' }, select: { id: true } })
  const fabricCat = await prisma.itemCategory.findFirstOrThrow({ where: { name: 'Fabric', parentId: { not: null } }, select: { id: true } })
  const loaded = await call('GET', `/opening-stock/count-items?categoryIds=${buttons.id},${fabricCat.id}`)
  const its: Array<{ code: string; parent: unknown; lastRate: number | null; counted: Array<{ store: string; number: string }>; fabric: boolean }> = loaded.body.data?.items ?? []
  check('Load items: stock codes of the categories ticked, never an item with variants itself', its.some((i) => i.code === 'BUT-001/14L-WT') && its.some((i) => i.code === 'FAB-026/WT') && !its.some((i) => i.code === 'BUT-001' || i.code === 'BUT-002'), its.map((i) => i.code).slice(0, 12))
  const wt = its.find((i) => i.code === 'BUT-001/14L-WT')
  check('… with its last purchase rate (BUT-001/14L-WT)', !!wt && wt.lastRate !== null && wt.lastRate > 0, wt)
  const demo = its.find((i) => i.code === 'BUT-002/WT')
  check(`… and where it is already counted (BUT-002/WT: ${counted.warehouse.name}, ${counted.openingStock.number})`, !!demo?.counted.some((c) => c.store === counted.warehouse.name && c.number === counted.openingStock.number), demo)
  check('… fabric marked as fabric (counted by the roll)', its.find((i) => i.code === 'FAB-026/WT')?.fabric === true)

  // ── The Excel count sheet: downloaded, filled, checked ──
  const ExcelJS = (await import('exceljs')).default
  const dl = await fetch(`${API}/inventory/opening-stock/count-sheet?categoryIds=${buttons.id},${fabricCat.id}`, { headers: { Authorization: `Bearer ${login.accessToken}` } })
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(Buffer.from(await dl.arrayBuffer()) as unknown as ArrayBuffer)
  const itemsTab = wb.getWorksheet('Items')
  const rollsTab = wb.getWorksheet('Fabric rolls')
  check('Download sheet: an Items tab and a Fabric rolls tab', dl.status === 200 && !!itemsTab && !!rollsTab, { status: dl.status, tabs: wb.worksheets.map((w) => w.name) })
  const rowWith = (sheet: typeof itemsTab, code: string) => {
    let at = 0
    sheet?.eachRow((r, n) => {
      if (String(r.getCell(1).value) === code) at = n
    })
    return at
  }
  check('… the Items tab lists the buttons with their last rate; fabric is on the rolls tab', rowWith(itemsTab, 'BUT-001/14L-WT') > 1 && rowWith(itemsTab, 'FAB-026/WT') === 0 && rowWith(rollsTab, 'FAB-026/WT') > 1)
  itemsTab!.getRow(rowWith(itemsTab, 'BUT-001/14L-WT')).getCell(8).value = 100
  itemsTab!.getRow(rowWith(itemsTab, 'BUT-001/14L-NY')).getCell(8).value = 0
  itemsTab!.addRow(['ZZ-NOT-AN-ITEM', 'Made up', '', '', 'pcs', '', '', 5, '', ''])
  itemsTab!.addRow(['BUT-001', 'BUTTON', '', '', 'pcs', '', '', 3, '', ''])
  const roll = rollsTab!.getRow(rowWith(rollsTab, 'FAB-026/WT'))
  roll.getCell(6).value = 'L-1'
  roll.getCell(7).value = 'R-1'
  roll.getCell(8).value = 50
  rollsTab!.addRow(['FAB-026/WT', 'DEMO POPLIN FABRIC', 'WHITE', 'mtr', '', 'L-1', 'R-2', 'abc', '', ''])
  const itemsBefore = await prisma.item.count()
  const filled = Buffer.from(await wb.xlsx.writeBuffer())
  const checked = await call('POST', '/opening-stock/count-sheet/check', { file: filled.toString('base64'), fileName: 'count.xlsx' })
  const d = checked.body.data ?? {}
  check('Upload: the counted rows are good (100, and 0 = counted none found)', d.items?.length === 2 && d.items.some((x: { code: string; qty: number }) => x.code === 'BUT-001/14L-WT' && x.qty === 100) && d.items.some((x: { code: string; qty: number }) => x.code === 'BUT-001/14L-NY' && x.qty === 0), d.items)
  check('… a roll is good with its lot and roll number', d.rolls?.length === 1 && d.rolls[0].lot === 'L-1' && d.rolls[0].roll === 'R-1' && d.rolls[0].qty === 50, d.rolls)
  const reasons = (d.errors ?? []).map((e: { code: string; problem: string }) => `${e.code}: ${e.problem}`)
  check('… error rows with their reason: an unknown code, an item with variants, metres not a number', reasons.some((r: string) => r.startsWith('ZZ-NOT-AN-ITEM') && r.includes('not in Items')) && reasons.some((r: string) => r.startsWith('BUT-001:') && r.includes('variants')) && reasons.some((r: string) => r.includes('"abc" is not a number')), reasons)
  check('… and no item was made from the sheet', (await prisma.item.count()) === itemsBefore)
  check('… its fingerprint, and not saved before', typeof d.fileHash === 'string' && d.fileHash.length === 64 && d.savedAs === null, { fileHash: d.fileHash, savedAs: d.savedAs })

  // The sheet of the rows picked only (sent as ids in the body).
  const two = its.filter((i) => i.code === 'BUT-001/14L-WT' || i.code === 'FAB-026/WT') as unknown as Array<{ id: string; code: string }>
  const picked = await fetch(`${API}/inventory/opening-stock/count-sheet`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${login.accessToken}` },
    body: JSON.stringify({ ids: two.map((x) => x.id) }),
  })
  const pw = new ExcelJS.Workbook()
  await pw.xlsx.load(Buffer.from(await picked.arrayBuffer()) as unknown as ArrayBuffer)
  const rowsIn = (name: string) => Math.max(0, (pw.getWorksheet(name)?.rowCount ?? 1) - 1)
  check('Download sheet of the rows picked: just those two (one button, one fabric roll row)', picked.status === 200 && rowsIn('Items') === 1 && rowsIn('Fabric rolls') === 1, { status: picked.status, items: rowsIn('Items'), rolls: rowsIn('Fabric rolls') })

  // ── Drafts on the server ──
  const drafts: string[] = []
  try {
    const made1 = await call('POST', '/opening-stock/drafts', { kind: 'RM', data: { rows: [{ itemId: 'x', qty: '' }] } })
    if (made1.body.data?.id) drafts.push(made1.body.data.id)
    const id = made1.body.data?.id
    const v2 = await call('PUT', `/opening-stock/drafts/${id}`, { data: { rows: [{ itemId: 'x', qty: '5' }] }, version: 1 })
    check('Draft: kept on the server, and saved over its version', made1.status === 201 && v2.status === 200 && v2.body.data?.version === 2, { made1: made1.body, v2: v2.body })
    const stale = await call('PUT', `/opening-stock/drafts/${id}`, { data: { rows: [] }, version: 1 })
    check('… a save over an older version is refused, saying who changed it', stale.status === 409 && stale.body.code === 'DRAFT_CHANGED' && /changed this draft/.test(stale.body.message ?? ''), stale.body)
    const list = await call('GET', '/opening-stock/drafts?kind=RM')
    check('… listed for anyone to carry on: 1 of 1 rows entered', (list.body.data ?? []).some((x: { id: string; entered: number; rows: number }) => x.id === id && x.entered === 1 && x.rows === 1), list.body.data)
    await call('DELETE', `/opening-stock/drafts/${id}`)
    const gone = await call('GET', `/opening-stock/drafts/${id}`)
    check('… thrown away, it is no longer open', gone.status === 404 && gone.body.code === 'DRAFT_GONE', gone.body)
  } finally {
    // Only the drafts this run made.
    if (drafts.length) await prisma.openingStockDraft.deleteMany({ where: { id: { in: drafts } } })
  }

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
