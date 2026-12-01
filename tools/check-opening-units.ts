/**
 * Opening stock in another of an item's units, and a parent's colours as
 * rows (1 Dec 2026), on the demo database only, through the API, with
 * ZZTEST data:
 *   - a ZZTEST fabric-like parent (mtr) with three colour variants, given a
 *     kg unit (1 kg = 4.2 mtr) on the parent only: the entry form offers kg
 *     on every variant (a variant with no unit of its own takes its
 *     parent's), and a variant's own unit wins over its parent's;
 *   - an entry: Black 60 mtr lot R1 and Black 40 mtr lot R2 (two rolls of
 *     one colour), Blue 50 kg at ₹420 a kg (210 mtr at ₹100 a mtr), Navy of
 *     our own left out, and a customer's Navy in kg at nought: each its
 *     variant's own stock row, by lot, in mtr, the rate per mtr, the line's
 *     unit mtr and its remarks saying what was entered;
 *   - refused: a unit the item does not have (naming the ones it takes), a
 *     whole-number item converted to a fraction (3 kg of a pcs item at
 *     1 kg = 2.5 pcs), the same roll again in another unit (duplicates go by
 *     item and lot, never the unit);
 *   - the Excel import goes through the same check.
 *
 * From apps/api, with the demo API running:
 *   DATABASE_URL=<demo> E2E_EMAIL=… E2E_PASSWORD=… npx tsx ../../tools/check-opening-units.ts
 */
import ExcelJS from 'exceljs'
import { prisma } from '../packages/database/src/index'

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
const rowOf = (r: Res, row: number) => ((r.body?.data?.rows ?? []) as any[]).find((x) => x.row === row)
const problems = (r: Res, row: number) => (rowOf(r, row)?.problems ?? []).join(' | ')

/** One balance: item, store and owner (our own stock when no customer is named). */
async function held(itemId: string, warehouseId: string, customerId: string | null = null) {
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
  return { fileName: `${name}.xlsx`, file: Buffer.from(await wb.xlsx.writeBuffer()).toString('base64') }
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

  // ── A ZZTEST fabric-like parent: counted in mtr, three colours, and a kg unit on the parent only ──
  const store = await prisma.warehouse.findFirstOrThrow({ where: { isActive: true, departmentId: null, name: { equals: 'Store', mode: 'insensitive' } }, select: { id: true, name: true } })
  const unit = (symbol: string) => prisma.uOM.findFirstOrThrow({ where: { symbol: { equals: symbol, mode: 'insensitive' } }, select: { id: true, symbol: true } })
  const [mtr, kg, pcs, box] = await Promise.all([unit('mtr'), unit('kg'), unit('pcs'), unit('box')])
  const params: any[] = (await call('GET', '/masters/parameters')).body?.data ?? []
  const colour = params.find((p) => p.code === 'COLOUR')
  const value = (code: string) => colour?.values.find((v: any) => v.code === code)
  // A ZZTEST blue of our own, kept from run to run and switched on for this one.
  const colourValues = async () => ((await call('GET', `/masters/parameter-values?parameterId=${colour.id}&limit=200`)).body?.data ?? []) as any[]
  let blue = (await colourValues()).find((v) => v.code === 'ZZBLUE')
  if (!blue) blue = (await call('POST', '/masters/parameter-values', { parameterId: colour.id, name: 'ZZTEST Blue', code: 'ZZBLUE' })).body?.data
  else if (!blue.isActive) await call('PATCH', `/masters/parameter-values/${blue.id}`, { isActive: true })
  const black = value('BK')
  const navy = value('NV')
  if (!black?.isActive || !navy?.isActive || !blue?.id) throw new Error('Colour BK and NV, and a ZZTEST Blue, are needed in the Parameter Master on the demo')

  const rmMain = await prisma.itemCategory.findFirstOrThrow({ where: { parentId: null, itemGroup: 'RAW_MATERIALS', isActive: true }, select: { id: true } })
  const cat = (await call('POST', '/masters/item-categories', { name: `ZZTEST Fabric Units ${run}`, parentId: rmMain.id })).body?.data
  const setParams = await call('PATCH', `/masters/item-categories/${cat?.id}/parameters`, { parameterIds: [colour.id] })
  check('a ZZTEST Raw Materials sub-category kept by Colour', okay(setParams), setParams.body?.message)
  const parentName = `ZZTEST Units Fabric ${run}`
  const made = await call('POST', '/masters/items', { name: parentName, uomId: mtr.id, categoryId: cat?.id, standardRate: 90, variantValues: { [colour.id]: [black.id, blue.id, navy.id] } })
  const parent = made.body?.data
  const variants: any[] = (await call('GET', `/masters/items/${parent?.id}/variants`)).body?.data?.variants ?? []
  const vBlack = variants.find((v) => v.code.endsWith('/BK'))
  const vBlue = variants.find((v) => v.code.endsWith('/ZZBLUE'))
  const vNavy = variants.find((v) => v.code.endsWith('/NV'))
  if (!vBlack || !vBlue || !vNavy) throw new Error(`variants not made: ${made.body?.message}`)
  check('the parent has three colour variants, counted in mtr', variants.length === 3, variants.map((v) => v.code))

  // kg on the parent only, after its variants were made: they have none of their own.
  const parentKg = await call('PATCH', `/masters/items/${parent.id}/buy-units`, { units: [{ uomId: kg.id, factor: 4.2, isDefault: false }] })
  check('the parent is given kg (1 kg = 4.2 mtr)', okay(parentKg), parentKg.body?.message)
  check('…its variants have no unit of their own', (await prisma.itemUnit.count({ where: { itemId: { in: variants.map((v) => v.id) } } })) === 0)

  // A plain item counted whole (pcs), bought by weight: 1 kg = 2.5 pcs.
  const snap = (await call('POST', '/masters/items', { name: `ZZTEST Units Snap ${run}`, uomId: pcs.id, categoryId: cat?.id, standardRate: 1 })).body?.data
  const snapKg = await call('PATCH', `/masters/items/${snap?.id}/buy-units`, { units: [{ uomId: kg.id, factor: 2.5, isDefault: false }] })
  check('a plain pcs item with kg (1 kg = 2.5 pcs)', okay(snapKg), snapKg.body?.message)

  // ── The entry form: every variant offers kg, through its parent ──
  const form = await call('GET', '/inventory/opening-stock/form')
  const fItems: any[] = form.body?.data?.items ?? []
  const fOf = (id: string) => fItems.find((i) => i.id === id)
  const kgOf = (i: any) => (i?.units ?? []).find((u: any) => u.symbol === kg.symbol)
  check(
    'the form offers kg at 4.2 on each variant (its parent’s), with the own unit mtr and its id',
    [vBlack, vBlue, vNavy].every((v) => kgOf(fOf(v.id))?.factor === 4.2 && fOf(v.id)?.unit === mtr.symbol && fOf(v.id)?.unitId === mtr.id),
    [vBlack, vBlue, vNavy].map((v) => fOf(v.id)?.units),
  )
  check('…and on the parent itself', kgOf(fOf(parent.id))?.factor === 4.2, fOf(parent.id)?.units)
  // A variant's own unit wins: Navy weighs differently.
  await call('PATCH', `/masters/items/${vNavy.id}/buy-units`, { units: [{ uomId: kg.id, factor: 4, isDefault: false }] })
  const form2 = await call('GET', '/inventory/opening-stock/form')
  const navyKg = ((form2.body?.data?.items ?? []) as any[]).find((i) => i.id === vNavy.id)?.units?.find((u: any) => u.symbol === kg.symbol)
  const blackKg = ((form2.body?.data?.items ?? []) as any[]).find((i) => i.id === vBlack.id)?.units?.find((u: any) => u.symbol === kg.symbol)
  check('a variant with a unit of its own keeps it (Navy 1 kg = 4 mtr; Black still its parent’s 4.2)', navyKg?.factor === 4 && blackKg?.factor === 4.2, [navyKg, blackKg])

  // ── A ZZTEST job-work customer ──
  const cust = await call('POST', '/masters/customers', {
    name: `ZZTEST Units Customer ${run}`,
    type: 'JOB_WORK',
    billingAddress: 'ZZTEST opening units run (demo only)',
    billingCity: 'Bhiwandi',
    billingStateCode: '27',
  })
  const customer = cust.body?.data
  check('a ZZTEST job-work customer', cust.status === 201 && !!customer?.id, cust.body?.message)

  // ── The entry: two rolls of Black, Blue in kg, Navy of ours left out, the customer's Navy in kg ──
  const line = (code: string, qty: number, extra: Record<string, unknown> = {}) => ({ date: today, status: 'OK', process: 'Store', location: store.name, code, qty, ...extra })
  const r1 = `R1-${run}`
  const r2 = `R2-${run}`
  const lines = [
    line(vBlack.code, 60, { lot: r1, uom: mtr.symbol, rate: 100 }),
    line(vBlack.code, 40, { lot: r2, uom: mtr.symbol, rate: 100 }),
    line(vBlue.code, 50, { uom: kg.symbol, rate: 420 }),
    line(vNavy.code, 10, { uom: kg.symbol, customer: customer?.id }),
  ]
  const checked = await call('POST', '/inventory/opening-stock/entry', { kind: 'RM', lines })
  check('the entry is checked: all four lines right', okay(checked) && [1, 2, 3, 4].every((n) => problems(checked, n) === ''), [1, 2, 3, 4].map((n) => problems(checked, n)))
  const blueRow = rowOf(checked, 3)
  check(
    'Blue 50 kg at ₹420 a kg: 210 mtr at ₹100 a mtr, ₹21,000, entered as 50 kg',
    blueRow?.qty === 210 && blueRow?.unit === mtr.symbol && blueRow?.rate === 100 && blueRow?.value === 21000 && blueRow?.entered === `50 kg (1 kg = 4.2 ${mtr.symbol})`,
    blueRow,
  )
  const custRow = rowOf(checked, 4)
  check('the customer’s Navy 10 kg: 40 mtr (Navy’s own 1 kg = 4 mtr), at nought, named', custRow?.qty === 40 && custRow?.rate === 0 && custRow?.value === 0 && custRow?.customer === customer?.name, custRow)

  const saved = await call('POST', '/inventory/opening-stock/entry', { kind: 'RM', lines, confirm: true, requestKey: `zz-units-${run}` })
  const docId = saved.body?.data?.id
  check('the entry is saved', saved.status === 201 && !!docId, saved.body?.message)
  const ledger = await prisma.stockLedger.findMany({
    where: { referenceId: docId },
    select: { itemId: true, inQty: true, unitRate: true, batchNumber: true, ownership: true, ownerCustomerId: true },
  })
  const led = (itemId: string, lot: string | null) => ledger.find((x) => x.itemId === itemId && (x.batchNumber ?? null) === lot)
  check('four stock rows, one per variant and lot', ledger.length === 4, ledger.length)
  check('Black lot R1 60 mtr and lot R2 40 mtr, each at ₹100', Number(led(vBlack.id, r1)?.inQty) === 60 && Number(led(vBlack.id, r2)?.inQty) === 40 && Number(led(vBlack.id, r1)?.unitRate) === 100, [led(vBlack.id, r1), led(vBlack.id, r2)])
  check('Blue 210 mtr at ₹100 a mtr', Number(led(vBlue.id, null)?.inQty) === 210 && Number(led(vBlue.id, null)?.unitRate) === 100, led(vBlue.id, null))
  check('the customer’s Navy 40 mtr at ₹0, theirs', Number(led(vNavy.id, null)?.inQty) === 40 && Number(led(vNavy.id, null)?.unitRate ?? 0) === 0 && led(vNavy.id, null)?.ownerCustomerId === customer?.id, led(vNavy.id, null))
  const [ownBlack, ownBlue, ownNavy, theirNavy] = await Promise.all([held(vBlack.id, store.id), held(vBlue.id, store.id), held(vNavy.id, store.id), held(vNavy.id, store.id, customer?.id)])
  check('balances: Black 100, Blue 210, Navy of ours nothing, the customer’s Navy 40', ownBlack === 100 && ownBlue === 210 && ownNavy === 0 && theirNavy === 40, [ownBlack, ownBlue, ownNavy, theirNavy])
  const osLines = await prisma.openingStockLine.findMany({ where: { openingStockId: docId }, orderBy: { rowNo: 'asc' }, select: { itemId: true, uomText: true, qty: true, unitRate: true, value: true, remarks: true, valuationPending: true } })
  const blueLine = osLines.find((l) => l.itemId === vBlue.id)
  const navyLine = osLines.find((l) => l.itemId === vNavy.id)
  check(
    'the Blue line: unit mtr, 210, ₹100, ₹21,000, its remarks say what was entered',
    blueLine?.uomText === mtr.symbol && Number(blueLine?.qty) === 210 && Number(blueLine?.unitRate) === 100 && Number(blueLine?.value) === 21000 && blueLine?.remarks === `Entered as 50 kg (1 kg = 4.2 ${mtr.symbol}).`,
    blueLine,
  )
  check('the customer’s line: unit mtr, ₹0, not pending a rate, entered as 10 kg', navyLine?.uomText === mtr.symbol && Number(navyLine?.value) === 0 && !navyLine?.valuationPending && navyLine?.remarks === `Entered as 10 kg (1 kg = 4 ${mtr.symbol}).`, navyLine)
  check('the Black lines say nothing of another unit', osLines.filter((l) => l.itemId === vBlack.id).every((l) => l.uomText === mtr.symbol && !(l.remarks ?? '').includes('Entered as')), osLines)

  // ── Refused ──
  const refused = await call('POST', '/inventory/opening-stock/entry', {
    kind: 'RM',
    lines: [
      line(vBlue.code, 5, { uom: box.symbol, lot: `B-${run}` }), // 1: a unit it does not have
      line(snap.code, 3, { uom: kg.symbol }), // 2: 3 kg = 7.5 pcs
      line(snap.code, 4, { uom: kg.symbol, lot: `S-${run}` }), // 3: 4 kg = 10 pcs, taken
      line(vBlack.code, 10, { uom: kg.symbol, lot: r1, rate: 420 }), // 4: roll R1 again, now in kg
      line(vBlue.code, 2, { uom: kg.symbol, customer: customer?.id, rate: 420, lot: `C-${run}` }), // 5: a customer's in kg with a rate
    ],
  })
  check('a unit the item does not have is refused, naming the ones it takes', /counted in mtr, not box/.test(problems(refused, 1)) && /mtr or kg \(1 kg = 4\.2 mtr\)/.test(problems(refused, 1)), problems(refused, 1))
  check('a whole-number item converted to a fraction is refused (3 kg is 7.5 pcs)', /3 kg is 7\.5 pcs/.test(problems(refused, 2)) && /whole number/.test(problems(refused, 2)), problems(refused, 2))
  check('…4 kg (10 pcs) is taken', problems(refused, 3) === '' && rowOf(refused, 3)?.qty === 10 && rowOf(refused, 3)?.unit === pcs.symbol, rowOf(refused, 3))
  check('the same roll again in another unit is still the same roll: already brought in', /Already brought in/.test(problems(refused, 4)), problems(refused, 4))
  check('a customer’s line in kg with a rate is refused as before', /not ours to value/.test(problems(refused, 5)), problems(refused, 5))

  // ── Excel: the same check ──
  const day = `${today.slice(8, 10)}-${today.slice(5, 7)}-${today.slice(0, 4)}`
  const base = { 'Opening Date': day, Process: 'Store', 'Department / Location': store.name, 'Item Code': vBlue.code }
  const xl = await call(
    'POST',
    '/inventory/opening-stock/import',
    await sheet(
      [
        { ...base, UOM: 'Kgs', 'Opening Qty': 5, 'Unit Rate': 420, 'Lot / Batch / Roll No.': `XL-${run}` },
        { ...base, UOM: 'Box', 'Opening Qty': 5, 'Lot / Batch / Roll No.': `XB-${run}` },
      ],
      `zz-units-${run}`,
    ),
  )
  check('Excel: 5 Kgs at ₹420 is 21 mtr at ₹100', okay(xl) && problems(xl, 2) === '' && rowOf(xl, 2)?.qty === 21 && rowOf(xl, 2)?.rate === 100 && rowOf(xl, 2)?.unit === mtr.symbol, rowOf(xl, 2))
  check('Excel: a unit it does not have is refused the same way', /counted in mtr, not Box/.test(problems(xl, 3)), problems(xl, 3))

  // Switched off, so the demo's lists stay readable: the items, the category, our blue.
  for (const id of [parent?.id, ...variants.map((v) => v.id), snap?.id]) if (id) await call('PATCH', `/masters/items/${id}`, { isActive: false })
  if (cat?.id) await call('PATCH', `/masters/item-categories/${cat.id}`, { isActive: false })
  if (blue?.id) await call('PATCH', `/masters/parameter-values/${blue.id}`, { isActive: false })

  console.log(`\n${pass} passed, ${fail} failed — ZZTEST data stays on the demo, switched off (run ${run})`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => {
    console.error(String(e?.message ?? e).replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'))
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
