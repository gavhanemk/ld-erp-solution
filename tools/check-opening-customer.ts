/**
 * Customers' material as opening stock (1 Dec 2026), on the demo database
 * only, through the API, with ZZTEST items:
 *   - the entry form offers the customers; a line names one or none;
 *   - our own stock, Customer A's and Customer B's of one variant in one
 *     store come in as three separate balances, the customers' at nought;
 *   - a customer's line with a rate, a brand, an unknown customer, or a
 *     fixed asset of a customer's: each refused;
 *   - the books' stock value takes our own stock only;
 *   - Set rate is refused on a customer's line; a correction keeps its
 *     owner and gives it no rate; a reversal takes each owner's stock out;
 *   - opening stock is held back owner by owner: our own stock moving does
 *     not hold back a customer's opening, and does hold back ours;
 *   - Excel: the Customer column (by name or code), Colour and Size finding
 *     a variant by its parent's name, a parent alone refused;
 *   - the opening lines' customer filter, Brand Stock's customers'
 *     material, Stock Documents' customer filter;
 *   - Sampling's material search offers the variants, never the parent;
 *   - every opening line made before this run is still our own stock.
 *
 * From apps/api, with the demo API running:
 *   DATABASE_URL=<demo> E2E_EMAIL=… E2E_PASSWORD=… npx tsx ../../tools/check-opening-customer.ts
 */
import ExcelJS from 'exceljs'
import { prisma } from '../packages/database/src/index'
import { inventoryValue } from '../apps/api/src/services/accounts/finalAccounts.service'
import { searchSampleItems } from '../apps/api/src/services/sampling.service'

const API = (process.env.E2E_API || 'http://localhost:5105/api').replace(/\/+$/, '')
let pass = 0
let fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 600)}` : ''}`)
}
type Res = { status: number; body: any }
let token = ''
async function call(method: string, path: string, body?: unknown): Promise<Res> {
  const r = await fetch(`${API}${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) })
  let j: any = null
  try {
    j = await r.json()
  } catch {}
  return { status: r.status, body: j }
}
const okay = (r: Res) => r.status >= 200 && r.status < 300
const problems = (r: Res, row: number) => (((r.body?.data?.rows ?? []) as any[]).find((x) => x.row === row)?.problems ?? []).join(' | ')
const rowOf = (r: Res, row: number) => ((r.body?.data?.rows ?? []) as any[]).find((x) => x.row === row)

/** One balance: item, store and owner (our own stock when no customer is named). */
async function held(itemId: string, warehouseId: string, customerId: string | null) {
  const a = await prisma.stockLedger.aggregate({
    where: { itemId, warehouseId, ownership: customerId ? 'CUSTOMER_OWNED' : 'OWNED', ownerCustomerId: customerId },
    _sum: { inQty: true, outQty: true },
  })
  return Math.round((Number(a._sum.inQty ?? 0) - Number(a._sum.outQty ?? 0)) * 1000) / 1000
}

/** The 19-column template with the example row taken out and these rows filled in. */
async function sheet(rows: Array<Record<string, string | number>>, name: string) {
  const res = await fetch(`${API}/inventory/opening-stock/import-template`, { headers: { authorization: `Bearer ${token}` } })
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(Buffer.from(await res.arrayBuffer()) as unknown as ExcelJS.Buffer)
  const ws = wb.getWorksheet('Opening Stock')!
  ws.spliceRows(2, 1)
  const heads = ((ws.getRow(1).values as unknown[]) ?? []).slice(1).map((v) => String(v).replace(/\s*\*$/, ''))
  rows.forEach((r, i) => heads.forEach((h, c) => (r[h] !== undefined ? (ws.getCell(i + 2, c + 1).value = r[h]) : undefined)))
  return { heads, upload: { fileName: `${name}.xlsx`, file: Buffer.from(await wb.xlsx.writeBuffer()).toString('base64') } }
}

async function main() {
  const email = process.env.E2E_EMAIL
  const password = process.env.E2E_PASSWORD
  if (!email || !password) {
    console.error('Set E2E_EMAIL and E2E_PASSWORD.')
    process.exitCode = 2
    return
  }
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_demo') {
    console.error('Refusing to run: not lderp_demo.')
    process.exitCode = 2
    return
  }
  token = (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }).then((r) => r.json())).accessToken
  if (!token) throw new Error('login failed')
  const run = Date.now().toString(36).slice(-5).toUpperCase()
  const today = new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10)
  const startedAt = new Date()
  const oldLines = await prisma.openingStockLine.count()

  // ── Two ZZTEST customers, one store, and a button with colour and size variants ──
  const [custA, custB] = await prisma.customer.findMany({ where: { isActive: true, name: { startsWith: 'ZZTEST' } }, select: { id: true, name: true, code: true }, orderBy: { name: 'asc' }, take: 2 })
  if (!custA || !custB) throw new Error('Two ZZTEST customers are needed on the demo')
  const store = await prisma.warehouse.findFirstOrThrow({ where: { isActive: true, departmentId: null, name: { equals: 'Store', mode: 'insensitive' } }, select: { id: true, name: true } })
  const buttons = await prisma.itemCategory.findFirstOrThrow({ where: { name: 'Buttons & Fasteners', isActive: true, parentId: { not: null } }, select: { id: true } })
  const params = (await call('GET', '/masters/parameters')).body?.data ?? []
  const colour = params.find((p: any) => p.code === 'COLOUR')
  const size = params.find((p: any) => p.code === 'SIZE')
  const black = colour.values.find((v: any) => v.code === 'BK' && v.isActive)
  const white = colour.values.find((v: any) => v.code === 'WH' && v.isActive)
  const s18 = size.values.find((v: any) => v.code === '18L' && v.isActive)
  const uom = await prisma.uOM.findFirstOrThrow({ where: { symbol: { in: ['pcs', 'PCS', 'Pcs'] } }, select: { id: true } })
  const parentName = `ZZTEST Owner Button ${run}`
  const made = await call('POST', '/masters/items', { name: parentName, uomId: uom.id, categoryId: buttons.id, standardRate: 2, variantValues: { [colour.id]: [black.id, white.id], [size.id]: [s18.id] } })
  const parent = made.body?.data
  const variants: any[] = (await call('GET', `/masters/items/${parent?.id}/variants`)).body?.data?.variants ?? []
  const vBlack = variants.find((v) => v.code.endsWith('/BK-18L'))
  const vWhite = variants.find((v) => v.code.endsWith('/WH-18L'))
  if (!vBlack || !vWhite) throw new Error(`variants not made: ${made.body?.message}`)

  // ── The form, and the check ──
  const form = await call('GET', '/inventory/opening-stock/form')
  check('the entry form offers the customers', (form.body?.data?.customers ?? []).some((c: any) => c.id === custA.id), form.status)

  const line = (itemCode: string, qty: number, extra: Record<string, unknown> = {}) => ({ date: today, status: 'OK', process: 'Store', location: store.name, code: itemCode, qty, ...extra })
  const three = [line(vBlack.code, 100, { rate: 2 }), line(vBlack.code, 40, { customer: custA.id }), line(vBlack.code, 25, { customer: custB.id })]
  const checked = await call('POST', '/inventory/opening-stock/entry', { kind: 'RM', lines: three })
  check('our own, Customer A’s and Customer B’s of one variant in one store: all three pass', okay(checked) && [1, 2, 3].every((n) => problems(checked, n) === ''), [problems(checked, 1), problems(checked, 2), problems(checked, 3)])
  check('…the customer’s line comes in at nought, named, and not "valuation pending"', rowOf(checked, 2)?.customer === custA.name && rowOf(checked, 2)?.rate === 0 && rowOf(checked, 2)?.value === 0 && !rowOf(checked, 2)?.valuationPending, rowOf(checked, 2))

  const refused = await call('POST', '/inventory/opening-stock/entry', {
    kind: 'RM',
    lines: [
      line(vWhite.code, 5, { customer: custA.id, rate: 3 }),
      line(vWhite.code, 5, { customer: custA.id, brand: 'LD Cotton' }),
      line(vWhite.code, 5, { customer: 'ZZTEST nobody at all' }),
      line(parent.code, 5),
    ],
  })
  check('a customer’s line with a rate is refused', /not ours to value/.test(problems(refused, 1)), problems(refused, 1))
  const brandRefused = /never a brand/.test(problems(refused, 2)) || /not one of our brands/.test(problems(refused, 2))
  check('a customer’s line with a brand is refused', brandRefused, problems(refused, 2))
  check('a customer not in Masters → Customers is refused', /not in Masters → Customers/.test(problems(refused, 3)), problems(refused, 3))
  check('the parent itself is refused: its colours and sizes hold the stock', /comes in colours and sizes/.test(problems(refused, 4)), problems(refused, 4))
  const asset = await prisma.item.findFirst({ where: { isActive: true, type: 'FIXED_ASSET' }, select: { code: true } })
  if (asset) {
    const fa = await call('POST', '/inventory/opening-stock/entry', { kind: 'FA', lines: [line(asset.code, 1, { customer: custA.id })] })
    check('a fixed asset is never a customer’s', /fixed asset is ours/.test(problems(fa, 1)), problems(fa, 1))
  }

  // ── Saved: three balances, the books taking ours only ──
  const valueBefore = await inventoryValue(prisma as never, today)
  const saved = await call('POST', '/inventory/opening-stock/entry', { kind: 'RM', lines: three, confirm: true, requestKey: `zz-owner-${run}-1` })
  const docId = saved.body?.data?.id
  check('the entry is saved', saved.status === 201 && Boolean(docId), saved.body?.message)
  const [own, a, b] = await Promise.all([held(vBlack.id, store.id, null), held(vBlack.id, store.id, custA.id), held(vBlack.id, store.id, custB.id)])
  check('three separate balances: ours 100, Customer A 40, Customer B 25', own === 100 && a === 40 && b === 25, [own, a, b])
  const rows = await prisma.stockLedger.findMany({ where: { referenceId: docId }, select: { ownership: true, ownerCustomerId: true, unitRate: true, brandId: true } })
  check('…one stock row each, the customers’ at ₹0 and in no brand', rows.length === 3 && rows.filter((r) => r.ownership === 'CUSTOMER_OWNED').every((r) => Number(r.unitRate ?? 0) === 0 && !r.brandId), rows)
  const lines = await prisma.openingStockLine.findMany({ where: { openingStockId: docId }, orderBy: { rowNo: 'asc' }, select: { id: true, ownership: true, ownerCustomerId: true, value: true, valuationPending: true } })
  check('the opening lines say whose: ours, Customer A, Customer B', lines[0]?.ownership === 'OWNED' && !lines[0].ownerCustomerId && lines[1]?.ownerCustomerId === custA.id && lines[2]?.ownerCustomerId === custB.id, lines)
  check('…the customers’ lines valued at nought, never pending a rate', [lines[1], lines[2]].every((l) => Number(l?.value) === 0 && !l?.valuationPending), lines)
  const valueAfter = await inventoryValue(prisma as never, today)
  check('the books’ stock value grew by our own ₹200 only', Math.abs(valueAfter - valueBefore - 200) < 0.01, [valueBefore, valueAfter])

  // ── Set rate, corrections and reversals keep the owner ──
  const setRate = await call('POST', `/inventory/opening-stock/lines/${lines[1].id}/rate`, { rate: 5 })
  check('Set rate is refused on a customer’s line', setRate.status === 400 && setRate.body?.code === 'CUSTOMER_STOCK_NO_RATE', setRate.body)
  const rated = await call('POST', `/inventory/opening-stock/${docId}/changes`, { kind: 'CORRECTION', reason: 'ZZTEST rate on customer', lines: [{ lineId: lines[1].id, rate: 4 }] })
  check('a correction may not give a customer’s line a rate', rated.status === 400 && rated.body?.code === 'CUSTOMER_STOCK_NO_RATE', rated.body)
  const corr = await call('POST', `/inventory/opening-stock/${docId}/changes`, { kind: 'CORRECTION', reason: 'ZZTEST recount of A', lines: [{ lineId: lines[1].id, qty: 35 }] })
  const corrOk = await call('POST', `/inventory/opening-stock/changes/${corr.body?.data?.id}/approve`, {})
  const afterCorr = await Promise.all([held(vBlack.id, store.id, null), held(vBlack.id, store.id, custA.id), held(vBlack.id, store.id, custB.id)])
  check('a correction of Customer A’s line moves Customer A’s balance only (100, 35, 25)', okay(corr) && okay(corrOk) && afterCorr.join() === '100,35,25', [corr.body?.message, corrOk.body?.message, afterCorr])

  // ── Held back owner by owner ──
  const first = await call('POST', '/inventory/opening-stock/entry', { kind: 'RM', lines: [line(vWhite.code, 10, { rate: 2 })], confirm: true, requestKey: `zz-owner-${run}-2` })
  const moved = await call('POST', '/inventory/stock-in', { warehouseId: store.id, source: 'OTHER', notes: `ZZTEST owner ${run}`, lines: [{ itemId: vWhite.id, qty: 5, unitRate: 2 }] })
  if (okay(moved)) await call('POST', `/inventory/adjustments/${moved.body.data.id}/approve`, {})
  const theirs = await call('POST', '/inventory/opening-stock/entry', { kind: 'RM', lines: [line(vWhite.code, 7, { customer: custA.id })] })
  // Ours again: the very same line is a repeat; another lot of ours meets the stock now moving.
  const ours = await call('POST', '/inventory/opening-stock/entry', { kind: 'RM', lines: [line(vWhite.code, 3, { rate: 2 }), line(vWhite.code, 3, { rate: 2, lot: `ZZ-OTHER-${run}` })] })
  check('our own stock moving does not hold back a customer’s opening there', okay(first) && okay(moved) && problems(theirs, 1) === '', [first.body?.message, moved.body?.message, problems(theirs, 1)])
  check('…the same line of ours again is refused as already brought in', /Already brought in/.test(problems(ours, 1)), problems(ours, 1))
  check('…and another opening of ours there is held back by the stock now moving', /already has stock moving/.test(problems(ours, 2)), problems(ours, 2))

  // ── Excel: the Customer column, and a variant found by its parent's name, colour and size ──
  const day = `${today.slice(8, 10)}-${today.slice(5, 7)}-${today.slice(0, 4)}`
  const base = { 'Opening Date': day, Process: 'Store', 'Department / Location': store.name, 'Item Description': parentName, 'Opening Qty': 6 }
  const { heads, upload } = await sheet(
    [
      { ...base, Colour: 'White', Size: '18L', Customer: custB.name },
      { ...base, Colour: 'White', Size: '18L', Customer: custB.code, 'Lot / Batch / Roll No.': `ZZ-${run}` },
      { ...base },
      { ...base, Colour: 'Navy', Size: '18L' },
      { ...base, Colour: 'White', Size: '18L', Customer: custA.name, 'Unit Rate': 9 },
    ],
    `zz-owner-${run}`,
  )
  check('the template has a Customer column', heads.includes('Customer'), heads.slice(-4))
  const xl = await call('POST', '/inventory/opening-stock/import', upload)
  check('Excel: a customer by name, the variant by its parent’s name, colour and size', problems(xl, 2) === '' && rowOf(xl, 2)?.customer === custB.name && rowOf(xl, 2)?.item?.code === vWhite.code, rowOf(xl, 2))
  check('Excel: a customer by code', problems(xl, 3) === '' && rowOf(xl, 3)?.customer === custB.name, problems(xl, 3))
  check('Excel: the parent’s name alone is refused (give its colour and size)', /comes in colours and sizes/.test(problems(xl, 4)), problems(xl, 4))
  check('Excel: a colour it has no variant in is refused', /has no variant in/.test(problems(xl, 5)), problems(xl, 5))
  check('Excel: a customer’s row with a rate is refused', /not ours to value/.test(problems(xl, 6)), problems(xl, 6))
  const rmTemplate = await fetch(`${API}/inventory/opening-stock/import-template?type=RM`, { headers: { authorization: `Bearer ${token}` } })
  const rmBook = new ExcelJS.Workbook()
  await rmBook.xlsx.load(Buffer.from(await rmTemplate.arrayBuffer()) as unknown as ExcelJS.Buffer)
  const rmHeads = ((rmBook.worksheets[0].getRow(1).values as unknown[]) ?? []).slice(1).map((v) => String(v))
  check('the Raw Materials template has Size and Customer columns', rmHeads.includes('Size') && rmHeads.includes('Customer'), rmHeads.slice(-4))

  // ── Where it is seen: the opening lines, Brand Stock, Stock Documents ──
  const onlyA = await call('GET', `/inventory/opening-stock/lines?customer=${custA.id}&limit=200`)
  check('opening lines filtered to Customer A show Customer A’s only', okay(onlyA) && (onlyA.body?.data?.lines ?? []).length > 0 && onlyA.body.data.lines.every((l: any) => l.ownerCustomerId === custA.id && l.ownerCustomer?.name === custA.name), onlyA.body?.data?.lines?.length)
  const onlyOwn = await call('GET', `/inventory/opening-stock/lines?customer=OWN&entry=${docId}`)
  check('…and "our own stock" shows ours only', (onlyOwn.body?.data?.lines ?? []).length === 1 && onlyOwn.body.data.lines[0].ownership === 'OWNED', onlyOwn.body?.data?.lines?.length)
  const filters = await call('GET', '/inventory/opening-stock/filters')
  const whose = (filters.body?.data?.customer ?? []).map((o: any) => o.value)
  check('the lines’ Whose filter offers our own stock and each customer', whose.includes('OWN') && whose.includes(custA.id) && whose.includes(custB.id), whose.length)
  const cm = await call('GET', `/inventory/reallocations/customer-material?customerId=${custA.id}`)
  const cmRow = (cm.body?.data ?? []).find((r: any) => r.itemId === vBlack.id && r.warehouseId === store.id)
  check('Brand Stock → Customers’ material: Customer A’s 35, with no value or rate', okay(cm) && cmRow?.qty === 35 && !('value' in (cmRow ?? {})) && !('rate' in (cmRow ?? {})), cmRow)
  check('…only Customer A’s when filtered to them; both customers offered', (cm.body?.data ?? []).every((r: any) => r.customerId === custA.id) && [custA.id, custB.id].every((id) => (cm.body?.customers ?? []).some((c: any) => c.id === id)), cm.body?.customers?.length)
  const anyCust = await call('GET', '/inventory/adjustments?customer=ANY&limit=100')
  const custDocs = await prisma.stockAdjustment.count({ where: { lines: { some: { ownership: 'CUSTOMER_OWNED' } } } })
  check('Stock Documents: adjustments with customers’ material, filtered', okay(anyCust) && anyCust.body?.pagination?.total === custDocs, [anyCust.body?.pagination?.total, custDocs])

  // ── Reversed: each owner's stock out again ──
  const rev = await call('POST', `/inventory/opening-stock/${docId}/changes`, { kind: 'REVERSAL', reason: 'ZZTEST take back' })
  const revOk = await call('POST', `/inventory/opening-stock/changes/${rev.body?.data?.id}/approve`, {})
  const afterRev = await Promise.all([held(vBlack.id, store.id, null), held(vBlack.id, store.id, custA.id), held(vBlack.id, store.id, custB.id)])
  check('a reversal takes each owner’s stock out: 0, 0, 0', okay(rev) && okay(revOk) && afterRev.join() === '0,0,0', [rev.body?.message, revOk.body?.message, afterRev])
  const revRows = await prisma.stockLedger.findMany({ where: { referenceType: 'OPENING_REVERSAL', referenceId: rev.body?.data?.id }, select: { ownership: true, ownerCustomerId: true, outQty: true } })
  check('…each out on its own owner', revRows.length === 3 && revRows.some((r) => r.ownerCustomerId === custA.id && Number(r.outQty) === 35) && revRows.some((r) => r.ownership === 'OWNED' && Number(r.outQty) === 100), revRows)

  // ── Sampling: variants, never the parent ──
  const found = await searchSampleItems(prisma as never, parentName, 50)
  check('Sampling’s material search offers the variants, never the parent', found.length === 2 && found.every((i) => i.id !== parent.id) && found.some((i) => i.id === vBlack.id), found.map((i) => i.code))
  const viaApi = await call('GET', `/sampling/items/search?q=${encodeURIComponent(parentName)}&limit=50`)
  if (viaApi.status === 404) console.log('note  Sampling is switched off on this API: its search was checked directly above')
  else check('…the same through the Sampling API', okay(viaApi) && (viaApi.body?.data ?? []).length === 2 && !(viaApi.body?.data ?? []).some((i: any) => i.id === parent.id), viaApi.body?.data?.map((i: any) => i.code))

  // ── Existing records: every line there before the owner was added is still ours ──
  const [migrated] = await prisma.$queryRaw<Array<{ at: Date }>>`SELECT finished_at AS at FROM ld_erp._prisma_migrations WHERE migration_name = '20261201100000_opening_stock_owner'`
  const before = await prisma.openingStockLine.findMany({ where: { openingStock: { createdAt: { lt: migrated?.at ?? startedAt } } }, select: { ownership: true, ownerCustomerId: true } })
  check(`every opening line made before the owner was added (${before.length}) is still our own stock`, before.length > 0 && before.length <= oldLines && before.every((l) => l.ownership === 'OWNED' && !l.ownerCustomerId), before.length)

  console.log(`\n${pass} passed, ${fail} failed — ZZTEST data stays on the demo (run ${run})`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => {
    console.error(String(e?.message ?? e).replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'))
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
