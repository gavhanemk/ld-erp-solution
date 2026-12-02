/**
 * Acceptance: colour and size across the ERP (1 Dec 2026), on the demo
 * database only, through the API, with fresh ZZTEST data every run. Every key
 * row asserted on is read back from the database and written, as evidence, to
 * $ACCEPTANCE_OUT (a JSON file) when that is set.
 *
 *   A. Finished goods: a ZZTEST style in two colours on the Men's Shirt
 *      (Collar) run, its finished item per colour filed under Shirts; opening
 *      stock of ours (2 colours × 2 sizes, rated) and Customer A's (1 colour ×
 *      2 sizes, no rate): one ledger row per item × size × owner, the
 *      customer's at ₹0; Stock Summary one row per size and owner, the value
 *      ours only; Item Stock Ledger with the size; the opening lines with
 *      Category / Sub-category and the customer's line unvalued.
 *   B. Semi-finished: the same style at Cutting and Stitching (its own route),
 *      ours and Customer A's: on the process floor, with the process's
 *      department, size and owner kept apart.
 *   C. Raw materials: a ZZTEST Raw Materials sub-category with Colour and
 *      Size, an item with variants (variantValues) that take the category's
 *      parameters; opening stock by variant code; a transfer and a count on a
 *      variant keep its colour, size and owner; the parent takes no stock.
 *   D. Three owners of one variant: ours, Customer A's, Customer B's —
 *      three balances, ours valued, theirs at nought; Stock Summary's value is
 *      ours only; its Customer filter brings that customer alone.
 *   E. Import / export: the Raw Materials template filled in memory — valid
 *      rows (a variant's code; a parent's name with Colour and Size for
 *      Customer A) and invalid ones (another colour for a code, an unknown
 *      customer, a size on a plain item, a parent's code) — row-wise problems
 *      for the invalid only; the valid imported; the opening lines match the
 *      ledger; the Items export has Parent Code, Colour and Size.
 *   F. Connected modules: a requisition, a job-work challan and a customer
 *      receipt on the parent refused (4xx); a requisition and a receipt
 *      draft on a variant taken (closed / cancelled again at the end).
 *
 * Not done: a third parameter. "ZZTEST Width" is switched off on the demo
 * between runs of check-opening-variants; switching it on would edit another
 * run's record while the regression suite may be using it.
 *
 * From apps/api, with the demo API running:
 *   DATABASE_URL=<demo> E2E_EMAIL=… E2E_PASSWORD=… [ACCEPTANCE_OUT=…/evidence.json] npx tsx ../../tools/check-variant-acceptance.ts
 */
import ExcelJS from 'exceljs'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { prisma } from '../packages/database/src/index'

const API = (process.env.E2E_API || 'http://localhost:5105/api').replace(/\/+$/, '')
const OUT = process.env.ACCEPTANCE_OUT || ''
let pass = 0
let fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 700)}` : ''}`)
}
type Res = { status: number; body: any }
let token = ''
async function call(method: string, path: string, body?: unknown): Promise<Res> {
  const send = () =>
    fetch(`${API}${path}`, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  // The demo API reloads when a file is saved: a refused connection is tried again, never a request it answered.
  let r: Response | null = null
  for (let i = 0; !r; i++) {
    try {
      r = await send()
    } catch (e: any) {
      if (i >= 10 || e?.cause?.code !== 'ECONNREFUSED') throw e
      await new Promise((ok) => setTimeout(ok, 3000))
    }
  }
  let j: any = null
  try {
    j = await r.json()
  } catch {}
  return { status: r.status, body: j }
}
const okay = (r: Res) => r.status >= 200 && r.status < 300
const is4xx = (r: Res) => r.status >= 400 && r.status < 500
const problems = (r: Res, row: number) => (((r.body?.data?.rows ?? []) as any[]).find((x) => x.row === row)?.problems ?? []).join(' | ')
const rowOf = (r: Res, row: number) => ((r.body?.data?.rows ?? []) as any[]).find((x) => x.row === row)
const r3 = (n: number) => Math.round(n * 1000) / 1000
const r2 = (n: number) => Math.round(n * 100) / 100

/** Stock ledger rows as evidence: item code, colour, size, store, owner, quantity, rate, value. */
type LedgerRow = {
  ref: string
  refId: string
  tx: string
  itemId: string
  itemCode: string
  colour: string | null
  size: string | null
  store: string
  storeDept: string | null
  ownership: string
  customerCode: string | null
  customer: string | null
  qty: number
  rate: number
  value: number
  grade: string
}
async function ledgerOf(opts: { itemIds?: string[]; refIds?: string[] }): Promise<LedgerRow[]> {
  const items = opts.itemIds?.length ? opts.itemIds : null
  const refs = opts.refIds?.length ? opts.refIds : null
  const rows = await prisma.$queryRaw<LedgerRow[]>`
    SELECT s."referenceType" AS ref, s."referenceId" AS "refId", s."transactionType"::text AS tx, i.id AS "itemId", i.code AS "itemCode",
           i.color AS colour, COALESCE(z.label, z.code, i.size) AS size, w.name AS store, d.name AS "storeDept",
           s.ownership::text AS ownership, c.code AS "customerCode", c.name AS customer,
           (s."inQty" - s."outQty")::float8 AS qty, COALESCE(s."unitRate", 0)::float8 AS rate,
           ((s."inQty" - s."outQty") * COALESCE(s."unitRate", 0))::float8 AS value, s.grade
      FROM ld_erp.stock_ledger s
      JOIN ld_erp.items i ON i.id = s."itemId"
      JOIN ld_erp.warehouses w ON w.id = s."warehouseId"
      LEFT JOIN ld_erp.departments d ON d.id = w."departmentId"
      LEFT JOIN ld_erp.customers c ON c.id = s."ownerCustomerId"
      LEFT JOIN ld_erp.sizes z ON z.id = s."sizeId"
     WHERE (${items}::text[] IS NULL OR s."itemId" = ANY(${items}::text[]))
       AND (${refs}::text[] IS NULL OR s."referenceId" = ANY(${refs}::text[]))
     ORDER BY s."createdAt", i.code, z.sequence NULLS FIRST, s.ownership, c.code NULLS FIRST`
  return rows.map((r) => ({ ...r, qty: r3(r.qty), rate: r2(r.rate), value: r2(r.value) }))
}
/** A balance: item, store, owner (and a garment size), from the ledger itself. */
async function held(itemId: string, warehouseId: string, customerId: string | null, sizeId?: string | null) {
  const a = await prisma.stockLedger.aggregate({
    where: { itemId, warehouseId, ownership: customerId ? 'CUSTOMER_OWNED' : 'OWNED', ownerCustomerId: customerId, ...(sizeId !== undefined ? { sizeId } : {}) },
    _sum: { inQty: true, outQty: true },
  })
  return r3(Number(a._sum.inQty ?? 0) - Number(a._sum.outQty ?? 0))
}
/** A sheet the API hands out, read. */
async function workbook(path: string) {
  const res = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${token}` } })
  if (!res.ok) throw new Error(`${path}: ${res.status}`)
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(Buffer.from(await res.arrayBuffer()) as unknown as ExcelJS.Buffer)
  return wb
}
const plainHead = (h: unknown) => String(h ?? '').replace(/\s*\*$/, '')
const headsOf = (ws: ExcelJS.Worksheet) => ((ws.getRow(1).values as unknown[]) ?? []).slice(1).map(plainHead)
function rowsOf(ws: ExcelJS.Worksheet) {
  const heads = headsOf(ws)
  const out: Array<Record<string, string>> = []
  ws.eachRow((r, n) => {
    if (n === 1) return
    const o: Record<string, string> = {}
    heads.forEach((h, c) => {
      const v = r.getCell(c + 1).value
      o[h] = v === null || v === undefined ? '' : String(v)
    })
    out.push(o)
  })
  return out
}

const evidence: Record<string, any> = { tests: {} }
const save = () => {
  if (!OUT) return
  mkdirSync(dirname(OUT), { recursive: true })
  writeFileSync(OUT, JSON.stringify(evidence, null, 2))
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
  const run = randomUUID().replace(/[^a-z0-9]/gi, '').slice(0, 5).toUpperCase()
  const today = new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10)
  const note = `ZZTEST variant acceptance ${run}`
  evidence.run = run
  evidence.startedAt = new Date().toISOString()
  evidence.openingDate = today
  console.log(`run ${run}`)

  // ── What every test needs: two customers of this run's own, the stores, units, parameters ──
  const customer = async (letter: string) => {
    const r = await call('POST', '/masters/customers', {
      name: `ZZTEST Acc Customer ${letter} ${run}`,
      type: 'JOB_WORK',
      billingAddress: 'ZZTEST acceptance run (demo only)',
      billingCity: 'Bhiwandi',
      billingStateCode: '27',
    })
    if (r.status !== 201) throw new Error(`customer ${letter}: ${r.status} ${r.body?.message}`)
    return r.body.data as { id: string; code: string; name: string }
  }
  const custA = await customer('A')
  const custB = await customer('B')
  check(`two ZZTEST job-work customers made (${custA.code}, ${custB.code})`, !!custA.id && !!custB.id)
  const store = await prisma.warehouse.findFirstOrThrow({ where: { isActive: true, departmentId: null, name: { equals: 'Store', mode: 'insensitive' } }, select: { id: true, name: true } })
  let store2 = await prisma.warehouse.findFirst({ where: { isActive: true, departmentId: null, kind: 'GENERAL', name: 'ZZTEST UAT Fabric 2' }, select: { id: true, name: true } })
  if (!store2) {
    const w = await call('POST', '/masters/warehouses', { name: `ZZTEST Acc Store ${run}`, kind: 'GENERAL', isActive: true })
    store2 = w.body?.data ?? null
  }
  if (!store2) throw new Error('no second ZZTEST store')
  const pcs = await prisma.uOM.findFirstOrThrow({ where: { symbol: { in: ['pcs', 'PCS', 'Pcs'] } }, select: { id: true, symbol: true } })
  const params: any[] = (await call('GET', '/masters/parameters')).body?.data ?? []
  const colour = params.find((p) => p.code === 'COLOUR')
  const size = params.find((p) => p.code === 'SIZE')
  const value = (p: any, code: string) => p?.values.find((v: any) => v.code === code && v.isActive)
  const [black, white, s18, s24] = [value(colour, 'BK'), value(colour, 'WH'), value(size, '18L'), value(size, '24L')]
  if (!black || !white || !s18 || !s24) throw new Error('Colour BK/WH and Size 18L/24L are needed in the Parameter Master on the demo')
  evidence.setup = { customerA: custA, customerB: custB, store: store.name, store2: store2.name }

  // ═══ A. Finished goods ═══════════════════════════════════════════════════
  const shirts = await prisma.itemCategory.findFirstOrThrow({ where: { name: 'Shirts', isActive: true, itemGroup: 'FINISHED_GOODS' }, select: { id: true, name: true, parent: { select: { name: true } } } })
  const collar = await prisma.sizeGroup.findFirstOrThrow({ where: { name: "Men's Shirt (Collar)", isActive: true }, select: { id: true, name: true, sizes: { orderBy: { sequence: 'asc' }, select: { id: true, code: true } } } })
  const [z38, z40] = collar.sizes
  const styleCode = `ZZTEST-ACC-${run}`
  // A style's colours come from the Colours master (2 Dec 2026): Sky Blue and Rust are added to it once, if missing.
  for (const name of ['Sky Blue', 'Rust']) {
    if (!colour.values.some((v: any) => v.name.toLowerCase() === name.toLowerCase())) {
      const added = await call('POST', `/masters/parameters/${colour.id}/values`, { name })
      if (!okay(added) && added.status !== 409) throw new Error(`Could not add ${name} to the Colours master: ${added.body?.message}`)
    }
  }
  const styleRes = await call('POST', '/masters/styles', {
    code: styleCode,
    name: `ZZTEST Acc Shirt ${run}`,
    brandId: 'brand-ld',
    category: 'Shirt',
    sizeGroupId: collar.id,
    colors: ['Sky Blue', 'Rust'],
  })
  const style = styleRes.body?.data
  check(`A. a ZZTEST style ${styleCode} in Sky Blue and Rust on the ${collar.name} run (${collar.sizes.map((s) => s.code).join(' ')})`, styleRes.status === 201 && !!style?.id, styleRes.body?.message)
  if (!style?.id) throw new Error('no style')
  // Its own route (Cutting → Stitching → Finishing), as ZZTEST-SH-01 has, so semi-finished stock can sit at a process.
  const ops = await prisma.operation.findMany({ where: { code: { in: ['OP-CUT', 'OP-STI', 'OP-FIN'] } }, select: { id: true, code: true, departmentId: true } })
  const op = (c: string) => ops.find((o) => o.code === c)!
  const routing = await call('POST', '/masters/routings', {
    name: `ZZTEST Acc route ${run}`,
    styleId: style.id,
    notes: note,
    steps: ['OP-CUT', 'OP-STI', 'OP-FIN'].map((c, i) => ({ sequence: i + 1, operationId: op(c).id, departmentId: op(c).departmentId, execution: 'IN_HOUSE' })),
  })
  check('A. …its own route: Cutting → Stitching → Finishing', routing.status === 201, routing.body?.message)
  const colourItem = async (c: string) => (await call('POST', '/inventory/opening-stock/colour-item', { styleId: style.id, colour: c, categoryId: shirts.id })).body?.data?.item
  const sky = await colourItem('Sky Blue')
  const rust = await colourItem('Rust')
  check(`A. its finished item per colour, made as the entry screen makes it (${sky?.code}, ${rust?.code})`, !!sky?.id && !!rust?.id)
  if (!sky?.id || !rust?.id) throw new Error('no colour items')
  const fgItems = await prisma.item.findMany({ where: { id: { in: [sky.id, rust.id] } }, select: { id: true, code: true, color: true, type: true, category: { select: { name: true, parent: { select: { name: true } } } } } })
  check('A. …both FINISHED_GOOD, filed under Finished Goods › Shirts, each its own colour', fgItems.length === 2 && fgItems.every((i) => i.type === 'FINISHED_GOOD' && i.category.name === 'Shirts' && i.category.parent?.name === 'Finished Goods'), fgItems)
  const formShirts = await call('GET', `/inventory/opening-stock/form?subCategory=${shirts.id}`)
  const formStyle = (formShirts.body?.data?.styles ?? []).find((s: any) => s.id === style.id)
  check(
    'A. the entry form, narrowed to Shirts, offers the style with both colours’ items, sizes 38–48 and its route',
    !!formStyle && formStyle.colours.every((c: any) => !!c.item) && formStyle.sizes.map((s: any) => s.code).join(',') === collar.sizes.map((s) => s.code).join(',') && (formStyle.route ?? []).map((r: any) => r.name).join('>') === 'Cutting>Stitching>Finishing',
    formStyle,
  )

  const fgLine = (item: any, colourName: string, z: { code: string }, qty: number, extra: Record<string, unknown> = {}) => ({
    date: today,
    status: 'OK',
    process: 'Finished Goods',
    location: store.name,
    order: '',
    bundle: '',
    style: styleCode,
    code: item.code,
    colour: colourName,
    size: z.code,
    qty,
    ...extra,
  })
  const fgOwnLines = [
    fgLine(sky, 'Sky Blue', z38, 10, { rate: 300 }),
    fgLine(sky, 'Sky Blue', z40, 8, { rate: 310 }),
    fgLine(rust, 'Rust', z38, 6, { rate: 300 }),
    fgLine(rust, 'Rust', z40, 4, { rate: 320 }),
  ]
  const fgCustLines = [fgLine(sky, 'Sky Blue', z38, 5, { customer: custA.id, rate: '' }), fgLine(sky, 'Sky Blue', z40, 3, { customer: custA.id, rate: '' })]
  const fgCheck = await call('POST', '/inventory/opening-stock/entry', { kind: 'FG', lines: [...fgOwnLines, ...fgCustLines] })
  check('A. the six lines pass the check', okay(fgCheck) && [1, 2, 3, 4, 5, 6].every((n) => problems(fgCheck, n) === ''), [1, 2, 3, 4, 5, 6].map((n) => problems(fgCheck, n)))
  check('A. …the customer’s lines come back named, at nought, not "valuation pending"', [5, 6].every((n) => rowOf(fgCheck, n)?.customer === custA.name && rowOf(fgCheck, n)?.rate === 0 && rowOf(fgCheck, n)?.value === 0 && !rowOf(fgCheck, n)?.valuationPending), [rowOf(fgCheck, 5), rowOf(fgCheck, 6)].map((r) => r && { customer: r.customer, rate: r.rate, value: r.value }))
  // As the screen saves them: one entry for our own stock, one for the customer's.
  const fgOwn = await call('POST', '/inventory/opening-stock/entry', { kind: 'FG', lines: fgOwnLines, confirm: true, requestKey: `zz-acc-${run}-fg-own`, notes: note })
  const fgCust = await call('POST', '/inventory/opening-stock/entry', { kind: 'FG', lines: fgCustLines, confirm: true, requestKey: `zz-acc-${run}-fg-cust`, notes: note })
  check(`A. saved: ours as ${fgOwn.body?.data?.number}, Customer A’s as ${fgCust.body?.data?.number}`, fgOwn.status === 201 && fgCust.status === 201, [fgOwn.body?.message, fgCust.body?.message])
  const fgDocs = [fgOwn.body?.data?.id, fgCust.body?.data?.id].filter(Boolean)
  const fgLedger = await ledgerOf({ refIds: fgDocs })
  const fgKeys = new Set(fgLedger.map((r) => `${r.itemCode}|${r.size}|${r.ownership}|${r.customerCode ?? ''}`))
  check('A. six ledger rows, one per item × size × owner', fgLedger.length === 6 && fgKeys.size === 6, fgLedger)
  const want = (code: string, sz: string, cust: string | null, qty: number, rate: number) => fgLedger.some((r) => r.itemCode === code && r.size === sz && (cust ? r.customerCode === cust && r.ownership === 'CUSTOMER_OWNED' : r.ownership === 'OWNED' && !r.customerCode) && r.qty === qty && r.rate === rate && r.store === store.name)
  check(
    'A. …ours at our rates (Sky 38: 10 @300, 40: 8 @310; Rust 38: 6 @300, 40: 4 @320), Customer A’s Sky 38: 5 and 40: 3 at ₹0',
    want(sky.code, '38', null, 10, 300) && want(sky.code, '40', null, 8, 310) && want(rust.code, '38', null, 6, 300) && want(rust.code, '40', null, 4, 320) && want(sky.code, '38', custA.code, 5, 0) && want(sky.code, '40', custA.code, 3, 0),
    fgLedger,
  )
  const [o38, a38, o40, a40] = await Promise.all([held(sky.id, store.id, null, z38.id), held(sky.id, store.id, custA.id, z38.id), held(sky.id, store.id, null, z40.id), held(sky.id, store.id, custA.id, z40.id)])
  check('A. Sky Blue in the Store: size 38 ours 10 / Customer A 5, size 40 ours 8 / Customer A 3 — four balances', [o38, a38, o40, a40].join() === '10,5,8,3', [o38, a38, o40, a40])

  const summary = async (q: string) => (await call('GET', `/reports/stock-summary/run?${q}`)).body?.data
  const kpi = (d: any, label: string) => (d?.analysis?.kpis ?? []).find((k: any) => k.label === label)?.value
  const skySum = await summary(`ownership=ALL&parentItemId=${sky.id}`)
  const skyRows = ((skySum?.rows ?? []) as any[]).map((r) => ({ itemCode: r.itemCode, colour: r.colour, size: r.size, store: r.store, owner: r.owner, qty: r.qty, rate: r.rate, value: r.value, category: r.category, subCategory: r.subCategory }))
  const sRow = (sz: string, owner: string) => skyRows.find((r) => r.size === sz && r.owner === owner && r.store === store.name)
  check(
    'A. Stock Summary (Both): one row per size and owner — Ours 38: 10, Ours 40: 8, Customer A 38: 5, Customer A 40: 3',
    skyRows.length === 4 && sRow('38', 'Ours')?.qty === 10 && sRow('40', 'Ours')?.qty === 8 && sRow('38', custA.name)?.qty === 5 && sRow('40', custA.name)?.qty === 3,
    skyRows,
  )
  check('A. …the customer’s rows carry no value; ours at 3000 and 2480', sRow('38', custA.name)?.value === 0 && sRow('40', custA.name)?.value === 0 && sRow('38', 'Ours')?.value === 3000 && sRow('40', 'Ours')?.value === 2480, skyRows)
  check('A. …the Stock value figure is our own only (₹5,480)', kpi(skySum, 'Stock value') === 5480, kpi(skySum, 'Stock value'))
  check('A. …each row says Finished Goods › Shirts and the colour Sky Blue', skyRows.every((r) => r.category === 'Finished Goods' && r.subCategory === 'Shirts' && r.colour === 'Sky Blue'), skyRows)
  const skyOurs = ((await summary(`parentItemId=${sky.id}`))?.rows ?? []) as any[]
  check('A. …and with our own stock only (the default), just the two Ours rows', skyOurs.length === 2 && skyOurs.every((r) => r.owner === 'Ours'), skyOurs.map((r) => [r.size, r.owner, r.qty]))
  const rustRows = ((await summary(`ownership=ALL&parentItemId=${rust.id}`))?.rows ?? []) as any[]
  check('A. …Rust: Ours 38: 6, Ours 40: 4', rustRows.length === 2 && rustRows.some((r) => r.size === '38' && r.qty === 6 && r.owner === 'Ours') && rustRows.some((r) => r.size === '40' && r.qty === 4 && r.owner === 'Ours'), rustRows.map((r) => [r.size, r.owner, r.qty]))
  const isl = await call('GET', `/reports/item-stock-ledger/run?section=ledger&ownership=ALL&itemId=${sky.id}`)
  const islRows = ((isl.body?.data?.rows ?? []) as any[]).map((r) => ({ itemCode: r.itemCode, size: r.size, colour: r.colour, store: r.store, owner: r.owner, inQty: r.inQty, balance: r.balance, rate: r.rate }))
  check(
    'A. Item Stock Ledger shows each movement’s size and owner (38/40, Ours/Customer A)',
    islRows.length === 4 && islRows.filter((r) => r.size === '38').length === 2 && islRows.filter((r) => r.size === '40').length === 2 && islRows.filter((r) => r.owner === custA.name).length === 2,
    islRows,
  )
  const fgLinesApi: any[] = []
  for (const d of fgDocs) fgLinesApi.push(...(((await call('GET', `/inventory/opening-stock/lines?entry=${d}&limit=200`)).body?.data?.lines ?? []) as any[]))
  const fgLinesView = fgLinesApi.map((l) => ({
    number: l.openingStock?.number,
    itemCode: l.item?.code,
    category: l.item?.category?.parent?.name,
    subCategory: l.item?.category?.name,
    colour: l.colour,
    size: l.size?.code,
    whose: l.ownerCustomer ? 'Customer' : 'Ours',
    customer: l.ownerCustomer?.name ?? '',
    qty: Number(l.qty),
    unitRate: l.ownerCustomer ? '' : Number(l.unitRate),
    value: l.ownerCustomer ? '' : Number(l.value),
  }))
  check('A. the opening lines (list / export): Category Finished Goods, Sub-category Shirts on all six', fgLinesView.length === 6 && fgLinesView.every((l) => l.category === 'Finished Goods' && l.subCategory === 'Shirts'), fgLinesView)
  const custLines = fgLinesApi.filter((l) => l.ownerCustomer)
  check('A. …the customer’s two lines named, unit rate and value nought in the API (blank on the list and in the export)', custLines.length === 2 && custLines.every((l) => l.ownerCustomer.name === custA.name && Number(l.unitRate) === 0 && Number(l.value) === 0 && !l.valuationPending), custLines.map((l) => [l.unitRate, l.value]))
  check('A. …ours keep rate and value (10 × 300 = 3000)', fgLinesApi.some((l) => !l.ownerCustomer && l.size?.code === '38' && l.item?.code === sky.code && Number(l.unitRate) === 300 && Number(l.value) === 3000))
  const stockApi = ((await call('GET', `/inventory/stock?bySize=1&itemId=${sky.id}`)).body?.data ?? []) as any[]
  const stockMine = stockApi.filter((r) => r.itemId === sky.id && r.warehouseId === store.id).map((r) => ({ itemCode: r.itemCode, size: r.sizeLabel ?? r.size, ownership: r.ownership, owner: r.ownerCustomerId === custA.id ? custA.code : r.ownerCustomerId, qty: r.qty, value: r.value }))
  check('A. the Stock screen size by size: four Sky Blue rows in the Store (Size column, ours and Customer A apart)', stockMine.length === 4 && new Set(stockMine.map((r) => `${r.size}|${r.ownership}`)).size === 4, stockMine)
  evidence.tests.A = {
    style: { id: style.id, code: styleCode, colours: ['Sky Blue', 'Rust'], sizeRun: collar.name },
    items: { sky: sky.code, rust: rust.code },
    documents: { own: fgOwn.body?.data?.number, customerA: fgCust.body?.data?.number },
    stockLedger: fgLedger,
    stockSummary: { rows: skyRows, stockValueKpi: kpi(skySum, 'Stock value') },
    itemStockLedger: islRows,
    openingLines: fgLinesView,
    stockScreen: stockMine,
  }
  save()

  // ═══ B. Semi-finished ════════════════════════════════════════════════════
  const sfgLine = (process: string, item: any, colourName: string, z: { code: string }, qty: number, extra: Record<string, unknown> = {}) => ({
    date: today,
    status: 'OK',
    process,
    location: '',
    order: '',
    bundle: '',
    style: styleCode,
    code: item.code,
    colour: colourName,
    size: z.code,
    qty,
    ...extra,
  })
  const sfgOwnLines = [sfgLine('Cutting', sky, 'Sky Blue', z38, 20, { rate: 120 }), sfgLine('Stitching', rust, 'Rust', z40, 12, { rate: 150 })]
  const sfgCustLines = [sfgLine('Cutting', sky, 'Sky Blue', z38, 7, { customer: custA.id, rate: '' })]
  const sfgCheck = await call('POST', '/inventory/opening-stock/entry', { kind: 'SFG', lines: [...sfgOwnLines, ...sfgCustLines] })
  check('B. the three semi-finished lines pass the check', okay(sfgCheck) && [1, 2, 3].every((n) => problems(sfgCheck, n) === ''), [1, 2, 3].map((n) => problems(sfgCheck, n)))
  const sfgOwn = await call('POST', '/inventory/opening-stock/entry', { kind: 'SFG', lines: sfgOwnLines, confirm: true, requestKey: `zz-acc-${run}-sfg-own`, notes: note })
  const sfgCust = await call('POST', '/inventory/opening-stock/entry', { kind: 'SFG', lines: sfgCustLines, confirm: true, requestKey: `zz-acc-${run}-sfg-cust`, notes: note })
  check(`B. saved: ours as ${sfgOwn.body?.data?.number}, Customer A’s as ${sfgCust.body?.data?.number}`, sfgOwn.status === 201 && sfgCust.status === 201, [sfgOwn.body?.message, sfgCust.body?.message])
  const sfgDocs = [sfgOwn.body?.data?.id, sfgCust.body?.data?.id].filter(Boolean)
  const sfgLedger = await ledgerOf({ refIds: sfgDocs })
  const cuttingDept = op('OP-CUT').departmentId
  const stitchingDept = op('OP-STI').departmentId
  const floors = await prisma.warehouse.findMany({ where: { departmentId: { in: [cuttingDept, stitchingDept] }, isActive: true }, select: { id: true, name: true, departmentId: true } })
  const cutFloor = floors.find((f) => f.departmentId === cuttingDept)
  const stiFloor = floors.find((f) => f.departmentId === stitchingDept)
  check(
    'B. three ledger rows on the process floors: Sky 38 ours 20 @120 and Customer A 7 @0 on the Cutting floor, Rust 40 ours 12 @150 on the Stitching floor',
    sfgLedger.length === 3 &&
      sfgLedger.some((r) => r.itemCode === sky.code && r.size === '38' && r.ownership === 'OWNED' && r.qty === 20 && r.rate === 120 && r.storeDept === 'Cutting') &&
      sfgLedger.some((r) => r.itemCode === sky.code && r.size === '38' && r.customerCode === custA.code && r.qty === 7 && r.rate === 0 && r.storeDept === 'Cutting') &&
      sfgLedger.some((r) => r.itemCode === rust.code && r.size === '40' && r.ownership === 'OWNED' && r.qty === 12 && r.rate === 150 && r.storeDept === 'Stitching'),
    sfgLedger,
  )
  const [cutOurs, cutTheirs] = cutFloor ? await Promise.all([held(sky.id, cutFloor.id, null, z38.id), held(sky.id, cutFloor.id, custA.id, z38.id)]) : [NaN, NaN]
  check(`B. …two balances at ${cutFloor?.name}: ours 20, Customer A 7 (size 38 each)`, cutOurs === 20 && cutTheirs === 7, [cutOurs, cutTheirs])
  const sfgLines: any[] = []
  for (const d of sfgDocs) sfgLines.push(...(((await call('GET', `/inventory/opening-stock/lines?entry=${d}&limit=200`)).body?.data?.lines ?? []) as any[]))
  const sfgView = sfgLines.map((l) => ({ number: l.openingStock?.number, itemCode: l.item?.code, process: l.department?.name ?? l.processText, place: l.warehouse?.name, size: l.size?.code, whose: l.ownerCustomer ? l.ownerCustomer.name : 'Ours', qty: Number(l.qty), unitRate: Number(l.unitRate), value: Number(l.value) }))
  check('B. the opening lines keep the process (department) and the floor', sfgView.length === 3 && sfgView.filter((l) => l.process === 'Cutting' && l.place === cutFloor?.name).length === 2 && sfgView.some((l) => l.process === 'Stitching' && l.place === stiFloor?.name), sfgView)
  const sfgGroup = ((await call('GET', `/inventory/opening-stock/lines?group=SFG&q=${encodeURIComponent(styleCode)}&limit=200`)).body?.data?.lines ?? []) as any[]
  const fgGroup = ((await call('GET', `/inventory/opening-stock/lines?group=FG&q=${encodeURIComponent(styleCode)}&limit=200`)).body?.data?.lines ?? []) as any[]
  check('B. the list’s Semi Finished tab has these 3, the Finished Goods tab the 6 in the Store', sfgGroup.length === 3 && fgGroup.length === 6, [sfgGroup.length, fgGroup.length])
  const skyAll = (((await summary(`ownership=ALL&parentItemId=${sky.id}`))?.rows ?? []) as any[]).filter((r) => r.store === cutFloor?.name)
  check('B. Stock Summary shows the Cutting floor as work in progress, ours and Customer A’s apart', skyAll.length === 2 && skyAll.every((r) => r.storeKind === 'Work in progress' && r.size === '38') && skyAll.some((r) => r.owner === custA.name && r.qty === 7), skyAll.map((r) => [r.store, r.storeKind, r.size, r.owner, r.qty]))
  evidence.tests.B = { documents: { own: sfgOwn.body?.data?.number, customerA: sfgCust.body?.data?.number }, floors: { cutting: cutFloor?.name, stitching: stiFloor?.name }, stockLedger: sfgLedger, openingLines: sfgView }
  save()

  // ═══ C. Raw materials with variants ══════════════════════════════════════
  const rmMain = await prisma.itemCategory.findFirstOrThrow({ where: { parentId: null, itemGroup: 'RAW_MATERIALS', isActive: true }, select: { id: true, name: true } })
  const catName = `ZZTEST Acc Trims ${run}`
  const catRes = await call('POST', '/masters/item-categories', { name: catName, parentId: rmMain.id })
  const cat = catRes.body?.data
  const setParams = await call('PATCH', `/masters/item-categories/${cat?.id}/parameters`, { parameterIds: [colour.id, size.id] })
  const effective = ((await call('GET', `/masters/item-categories/${cat?.id}/parameters`)).body?.data?.effective ?? []) as any[]
  check(`C. a ZZTEST Raw Materials sub-category "${catName}" with Colour and Size`, catRes.status === 201 && okay(setParams) && effective.map((p) => p.code).join(',') === 'COLOUR,SIZE', [catRes.body?.message, setParams.body?.message, effective.map((p) => p.code)])
  const makeParent = async (name: string) => {
    const r = await call('POST', '/masters/items', { name, uomId: pcs.id, categoryId: cat.id, standardRate: 2, variantValues: { [colour.id]: [black.id, white.id], [size.id]: [s18.id, s24.id] } })
    const p = r.body?.data
    const vs: any[] = p?.id ? ((await call('GET', `/masters/items/${p.id}/variants`)).body?.data?.variants ?? []) : []
    return { r, parent: p, variants: vs }
  }
  const buttonName = `ZZTEST Acc Button ${run}`
  const { r: madeRes, parent, variants } = await makeParent(buttonName)
  check(`C. ${buttonName}: a parent and 4 variants (Black/White × 18L/24L) from variantValues`, madeRes.status === 201 && variants.length === 4, [madeRes.status, madeRes.body?.message, variants.length])
  if (!parent?.id || variants.length !== 4) throw new Error('no variants')
  const v = (suffix: string) => variants.find((x) => x.code.endsWith(`/${suffix}`))
  const [bk18, bk24, wh18, wh24] = [v('BK-18L'), v('BK-24L'), v('WH-18L'), v('WH-24L')]
  const vRows = await prisma.item.findMany({
    where: { parentItemId: parent.id },
    select: { id: true, code: true, color: true, size: true, categoryId: true, type: true, parameterValues: { select: { parameter: { select: { code: true } }, value: { select: { name: true } } } } },
    orderBy: { code: 'asc' },
  })
  const vView = vRows.map((x) => ({ code: x.code, colour: x.color, size: x.size, category: x.categoryId === cat.id ? catName : x.categoryId, parameters: x.parameterValues.map((p) => `${p.parameter.code}=${p.value.name}`).sort().join(', ') }))
  check(
    'C. each variant takes the category’s parameters: in the sub-category, its Colour and Size values set, the colour and size on the item',
    vRows.length === 4 &&
      vRows.every((x) => x.categoryId === cat.id && x.parameterValues.length === 2 && x.parameterValues.some((p) => p.parameter.code === 'COLOUR' && p.value.name === x.color) && x.parameterValues.some((p) => p.parameter.code === 'SIZE' && p.value.name === x.size)),
    vView,
  )
  const form = await call('GET', '/inventory/opening-stock/form')
  const cells: any[] = (form.body?.data?.items ?? []).filter((i: any) => i.parentItemId === parent.id)
  check('C. the entry grid gets the 4 variants, each with Colour then Size', cells.length === 4 && cells.every((i) => (i.values ?? []).map((x: any) => x.parameterCode).join(',') === 'COLOUR,SIZE'), cells.map((i) => i.code))
  const rmLine = (item: any, qty: number, extra: Record<string, unknown> = {}) => ({ date: today, status: 'OK', process: 'Store', location: store.name, category: catName, code: item.code, uom: pcs.symbol, qty, lot: '', bundle: '', ...extra })
  const rmOwnLines = [rmLine(bk18, 100, { rate: 2 }), rmLine(bk24, 80, { rate: 2 }), rmLine(wh18, 60, { rate: 2.5 }), rmLine(wh24, 40, { rate: 2.5 })]
  const rmOwn = await call('POST', '/inventory/opening-stock/entry', { kind: 'RM', lines: rmOwnLines, confirm: true, requestKey: `zz-acc-${run}-rm-own`, notes: note })
  const rmCust = await call('POST', '/inventory/opening-stock/entry', { kind: 'RM', lines: [rmLine(bk18, 20, { customer: custA.id, rate: '' })], confirm: true, requestKey: `zz-acc-${run}-rm-cust`, notes: note })
  check(`C. opening stock by the grid’s variant codes: ours ${rmOwn.body?.data?.number}, Customer A’s ${rmCust.body?.data?.number}`, rmOwn.status === 201 && rmCust.status === 201, [rmOwn.body?.message, rmCust.body?.message])
  const rmOpenLedger = await ledgerOf({ refIds: [rmOwn.body?.data?.id, rmCust.body?.data?.id].filter(Boolean) })
  check(
    'C. …five ledger rows, each on its variant (colour, size), ours at our rates, Customer A’s at ₹0',
    rmOpenLedger.length === 5 &&
      rmOpenLedger.some((r) => r.itemCode === bk18.code && r.colour === 'Black' && r.size === '18L' && r.ownership === 'OWNED' && r.qty === 100 && r.rate === 2) &&
      rmOpenLedger.some((r) => r.itemCode === wh24.code && r.colour === 'White' && r.size === '24L' && r.ownership === 'OWNED' && r.qty === 40 && r.rate === 2.5) &&
      rmOpenLedger.some((r) => r.itemCode === bk18.code && r.customerCode === custA.code && r.qty === 20 && r.rate === 0),
    rmOpenLedger,
  )

  // The parent itself takes no stock.
  const parentOpen = await call('POST', '/inventory/opening-stock/entry', { kind: 'RM', lines: [rmLine(parent, 5, { rate: 2 })] })
  check('C. the parent on an opening line: "comes in colours and sizes"', /comes in colours and sizes/.test(problems(parentOpen, 1)), problems(parentOpen, 1))
  const parentOpenSave = await call('POST', '/inventory/opening-stock/entry', { kind: 'RM', lines: [rmLine(parent, 5, { rate: 2 })], confirm: true, requestKey: `zz-acc-${run}-rm-parent` })
  check('C. …and saving it is refused (4xx)', is4xx(parentOpenSave), [parentOpenSave.status, parentOpenSave.body?.code, parentOpenSave.body?.message])
  const parentIn = await call('POST', '/inventory/stock-in', { warehouseId: store.id, source: 'OTHER', notes: note, lines: [{ itemId: parent.id, qty: 5, unitRate: 2 }] })
  check('C. a stock-in on the parent is refused (4xx PICK_A_VARIANT)', is4xx(parentIn) && parentIn.body?.code === 'PICK_A_VARIANT', [parentIn.status, parentIn.body?.code, parentIn.body?.message])
  const parentCount = await call('POST', '/inventory/adjustments', { warehouseId: store.id, reason: note, lines: [{ itemId: parent.id, countedQty: 3 }] })
  check('C. a count on the parent is refused (4xx)', is4xx(parentCount), [parentCount.status, parentCount.body?.code, parentCount.body?.message])
  const parentMove = await call('POST', '/inventory/transfers', { requestId: randomUUID(), fromWarehouseId: store.id, toWarehouseId: store2.id, notes: note, lines: [{ itemId: parent.id, qty: 1 }] })
  check('C. a transfer of the parent is refused (4xx)', is4xx(parentMove), [parentMove.status, parentMove.body?.code, parentMove.body?.message])
  const parentRows = await prisma.stockLedger.count({ where: { itemId: parent.id } })
  check('C. …the parent has no stock row at all', parentRows === 0, parentRows)

  // A transfer of one variant, ours and Customer A's, to another store.
  const tr = await call('POST', '/inventory/transfers', {
    requestId: randomUUID(),
    fromWarehouseId: store.id,
    toWarehouseId: store2.id,
    notes: note,
    lines: [
      { itemId: bk18.id, qty: 30 },
      { itemId: bk18.id, qty: 5, ownership: 'CUSTOMER_OWNED', ownerCustomerId: custA.id },
    ],
  })
  check(`C. a transfer of ${bk18.code} (ours 30, Customer A’s 5) from ${store.name} to ${store2.name}: ${tr.body?.data?.transferNumber ?? tr.body?.message}`, tr.status === 201, [tr.status, tr.body?.message])
  const trLedger = tr.body?.data?.id ? await ledgerOf({ refIds: [tr.body.data.id] }) : []
  check(
    'C. …four ledger rows on the same variant (Black, 18L), each owner kept: ours out/in 30 @2, Customer A’s out/in 5 @0',
    trLedger.length === 4 &&
      trLedger.every((r) => r.itemCode === bk18.code && r.colour === 'Black' && r.size === '18L') &&
      trLedger.some((r) => r.store === store.name && r.ownership === 'OWNED' && r.qty === -30 && r.rate === 2) &&
      trLedger.some((r) => r.store === store2.name && r.ownership === 'OWNED' && r.qty === 30 && r.rate === 2) &&
      trLedger.some((r) => r.store === store.name && r.customerCode === custA.code && r.qty === -5 && r.rate === 0) &&
      trLedger.some((r) => r.store === store2.name && r.customerCode === custA.code && r.qty === 5 && r.rate === 0),
    trLedger,
  )
  const afterTr = await Promise.all([held(bk18.id, store.id, null), held(bk18.id, store.id, custA.id), held(bk18.id, store2.id, null), held(bk18.id, store2.id, custA.id)])
  check(`C. …balances: ${store.name} ours 70 / Customer A 15, ${store2.name} ours 30 / Customer A 5`, afterTr.join() === '70,15,30,5', afterTr)

  // A count on variants: ours of one, Customer A's of another.
  const cnt = await call('POST', '/inventory/adjustments', {
    requestId: randomUUID(),
    warehouseId: store.id,
    reason: `${note}: count`,
    lines: [
      { itemId: bk24.id, countedQty: 75 },
      { itemId: bk18.id, countedQty: 14, ownership: 'CUSTOMER_OWNED', ownerCustomerId: custA.id },
    ],
  })
  const cntOk = cnt.body?.data?.id ? await call('POST', `/inventory/adjustments/${cnt.body.data.id}/approve`, {}) : null
  check(`C. a count on variants (${bk24.code} ours 80→75, ${bk18.code} Customer A 15→14) saved and approved: ${cnt.body?.data?.adjustmentNumber}`, cnt.status === 201 && !!cntOk && okay(cntOk), [cnt.body?.message, cntOk?.body?.message])
  const cntLedger = cnt.body?.data?.id ? await ledgerOf({ refIds: [cnt.body.data.id] }) : []
  check(
    'C. …two ledger rows, each on its variant and owner: BK-24L ours −5 @2, BK-18L Customer A −1 @0',
    cntLedger.length === 2 &&
      cntLedger.some((r) => r.itemCode === bk24.code && r.colour === 'Black' && r.size === '24L' && r.ownership === 'OWNED' && r.qty === -5 && r.rate === 2) &&
      cntLedger.some((r) => r.itemCode === bk18.code && r.colour === 'Black' && r.size === '18L' && r.customerCode === custA.code && r.qty === -1 && r.rate === 0),
    cntLedger,
  )
  const afterCnt = await Promise.all([held(bk24.id, store.id, null), held(bk18.id, store.id, custA.id), held(bk18.id, store.id, null)])
  check('C. …balances: BK-24L ours 75, BK-18L Customer A 14, BK-18L ours untouched at 70', afterCnt.join() === '75,14,70', afterCnt)
  evidence.tests.C = {
    category: { name: catName, main: rmMain.name, parameters: effective.map((p) => p.code) },
    parent: { code: parent.code, name: buttonName },
    variants: vView,
    documents: { openingOwn: rmOwn.body?.data?.number, openingCustomerA: rmCust.body?.data?.number, transfer: tr.body?.data?.transferNumber, count: cnt.body?.data?.adjustmentNumber },
    parentRefused: {
      opening: problems(parentOpen, 1),
      openingSave: [parentOpenSave.status, parentOpenSave.body?.code],
      stockIn: [parentIn.status, parentIn.body?.code, parentIn.body?.message],
      count: [parentCount.status, parentCount.body?.code],
      transfer: [parentMove.status, parentMove.body?.code],
      parentLedgerRows: parentRows,
    },
    stockLedger: { opening: rmOpenLedger, transfer: trLedger, count: cntLedger },
  }
  save()

  // ═══ D. Three owners of one variant ══════════════════════════════════════
  const dEntry = await call('POST', '/inventory/opening-stock/entry', {
    kind: 'RM',
    lines: [rmLine(wh24, 12, { customer: custA.id, rate: '' }), rmLine(wh24, 7, { customer: custB.id, rate: '' })],
    confirm: true,
    requestKey: `zz-acc-${run}-three`,
    notes: note,
  })
  check(`D. ${wh24.code}: Customer A’s 12 and Customer B’s 7 brought in beside our 40 (${dEntry.body?.data?.number})`, dEntry.status === 201, dEntry.body?.message)
  const three = await Promise.all([held(wh24.id, store.id, null), held(wh24.id, store.id, custA.id), held(wh24.id, store.id, custB.id)])
  check('D. three independent balances by owner: ours 40, Customer A 12, Customer B 7', three.join() === '40,12,7', three)
  const byOwner = await prisma.$queryRaw<Array<{ ownership: string; customerCode: string | null; qty: number; value: number }>>`
    SELECT s.ownership::text AS ownership, c.code AS "customerCode", SUM(s."inQty" - s."outQty")::float8 AS qty,
           SUM((s."inQty" - s."outQty") * COALESCE(s."unitRate", 0))::float8 AS value
      FROM ld_erp.stock_ledger s LEFT JOIN ld_erp.customers c ON c.id = s."ownerCustomerId"
     WHERE s."itemId" = ${wh24.id} GROUP BY 1, 2 ORDER BY 1 DESC, 2`
  check('D. …ours valued at its rate (40 × 2.5 = ₹100), each customer’s at ₹0', byOwner.length === 3 && byOwner.some((o) => o.ownership === 'OWNED' && r3(o.qty) === 40 && r2(o.value) === 100) && byOwner.filter((o) => o.ownership === 'CUSTOMER_OWNED').every((o) => r2(o.value) === 0), byOwner)
  const dSum = await summary(`ownership=ALL&parentItemId=${wh24.id}`)
  const dRows = ((dSum?.rows ?? []) as any[]).map((r) => ({ itemCode: r.itemCode, colour: r.colour, size: r.size, store: r.store, owner: r.owner, qty: r.qty, value: r.value }))
  check(
    'D. Stock Summary (Both): three rows — Ours 40 (₹100), Customer A 12 (₹0), Customer B 7 (₹0) — each White 24L',
    dRows.length === 3 &&
      dRows.every((r) => r.colour === 'White' && r.size === '24L' && r.store === store.name) &&
      dRows.some((r) => r.owner === 'Ours' && r.qty === 40 && r.value === 100) &&
      dRows.some((r) => r.owner === custA.name && r.qty === 12 && r.value === 0) &&
      dRows.some((r) => r.owner === custB.name && r.qty === 7 && r.value === 0),
    dRows,
  )
  check('D. …its Stock value is ours only: ₹100', kpi(dSum, 'Stock value') === 100, kpi(dSum, 'Stock value'))
  const dA = await summary(`customerId=${custA.id}`)
  const dARows = ((dA?.rows ?? []) as any[]).map((r) => ({ itemCode: r.itemCode, size: r.size, store: r.store, owner: r.owner, qty: r.qty, value: r.value }))
  const wantA = await ledgerOf({ itemIds: [...variants.map((x) => x.id), sky.id, rust.id] })
  const aBal = new Map<string, number>()
  for (const r of wantA.filter((x) => x.customerCode === custA.code)) aBal.set(`${r.itemCode}|${r.store}|${r.size}`, r3((aBal.get(`${r.itemCode}|${r.store}|${r.size}`) ?? 0) + r.qty))
  check(
    `D. the Customer filter (Customer A) returns Customer A’s material only — ${dARows.length} rows, all theirs, as the ledger has them`,
    dARows.length > 0 && dARows.every((r) => r.owner === custA.name && aBal.get(`${r.itemCode}|${r.store}|${r.size}`) === r.qty) && [...aBal.values()].filter((q) => Math.abs(q) > 0.0005).length === dARows.length,
    { report: dARows, ledger: [...aBal] },
  )
  check('D. …with no value of ours', kpi(dA, 'Stock value') === 0 || kpi(dA, 'Stock value') === null, kpi(dA, 'Stock value'))
  const dBRows = ((await summary(`customerId=${custB.id}`))?.rows ?? []) as any[]
  check('D. …and Customer B: just their 7 of White 24L', dBRows.length === 1 && dBRows[0].owner === custB.name && dBRows[0].qty === 7 && dBRows[0].itemCode === wh24.code, dBRows.map((r) => [r.itemCode, r.owner, r.qty]))
  const mv = ((await call('GET', `/reports/stock-movement/run?section=movement&ownership=ALL&categoryId=${cat.id}`)).body?.data?.rows ?? []) as any[]
  const mvW = mv.filter((r) => r.itemCode === wh24.code).map((r) => ({ itemCode: r.itemCode, size: r.size, store: r.store, owner: r.owner, closing: r.closing }))
  check('D. Stock Movement (Both): an Owner column, ours and each customer’s a row of its own, closing 40 / 12 / 7', mvW.length === 3 && mvW.some((r) => r.owner === 'Ours' && r.closing === 40) && mvW.some((r) => r.owner === custA.name && r.closing === 12) && mvW.some((r) => r.owner === custB.name && r.closing === 7), mvW)
  evidence.tests.D = {
    variant: { code: wh24.code, colour: 'White', size: '24L' },
    document: dEntry.body?.data?.number,
    stockLedger: await ledgerOf({ itemIds: [wh24.id] }),
    balancesByOwner: byOwner.map((o) => ({ ...o, qty: r3(o.qty), value: r2(o.value) })),
    stockSummary: { rows: dRows, stockValueKpi: kpi(dSum, 'Stock value') },
    stockSummaryCustomerA: { rows: dARows, stockValueKpi: kpi(dA, 'Stock value') },
    stockMovementBoth: mvW,
  }
  save()

  // ═══ E. Import and export ════════════════════════════════════════════════
  const importName = `ZZTEST Acc Import Button ${run}`
  const { parent: p2, variants: v2 } = await makeParent(importName)
  const p2v = (suffix: string) => v2.find((x) => x.code.endsWith(`/${suffix}`))
  const plainCat = await prisma.itemCategory.findFirstOrThrow({ where: { name: 'Labels & Tags', isActive: true, parentId: { not: null } }, select: { id: true, name: true } })
  const plainRes = await call('POST', '/masters/items', { name: `ZZTEST Acc Plain Tag ${run}`, uomId: pcs.id, categoryId: plainCat.id, standardRate: 1 })
  const plain = plainRes.body?.data
  check(`E. a second ZZTEST parent with 4 variants (${p2?.code}) and a plain item in ${plainCat.name} (${plain?.code})`, v2.length === 4 && !!plain?.id, [v2.length, plainRes.body?.message])
  const template = await workbook('/inventory/opening-stock/import-template?type=RM')
  const tws = template.getWorksheet('Raw Materials') ?? template.worksheets[0]
  const theads = headsOf(tws)
  check('E. the Raw Materials template has Item Code, Item Name, Colour, Size and Customer columns', ['Item Code', 'Item Name', 'Colour', 'Size', 'Customer', 'Opening Quantity', 'Unit Rate', 'Location'].every((h) => theads.includes(h)), theads)
  const fill = async (rows: Array<Record<string, string | number>>, name: string) => {
    const wb = await workbook('/inventory/opening-stock/import-template?type=RM')
    const ws = wb.getWorksheet('Raw Materials') ?? wb.worksheets[0]
    const heads = headsOf(ws)
    ws.spliceRows(2, 1) // the grey example row, as a person deletes it
    rows.forEach((r, i) => heads.forEach((h, c) => (r[h] !== undefined ? (ws.getCell(i + 2, c + 1).value = r[h]) : undefined)))
    return { fileName: `${name}.xlsx`, file: Buffer.from(await wb.xlsx.writeBuffer()).toString('base64') }
  }
  const good = [
    { 'Item Code': p2v('BK-18L').code, 'Opening Quantity': 10, 'Unit Rate': 3, Location: store.name },
    { 'Item Name': importName, Colour: 'White', Size: '24L', 'Opening Quantity': 6, Location: store.name, Customer: custA.name },
  ]
  const nobody = `ZZTEST Nobody ${run}`
  const bad = [
    { 'Item Code': p2v('BK-24L').code, Colour: 'White', 'Opening Quantity': 4, 'Unit Rate': 3, Location: store.name },
    { 'Item Code': p2v('WH-18L').code, 'Opening Quantity': 4, Location: store.name, Customer: nobody },
    { 'Item Code': plain.code, Size: '18L', 'Opening Quantity': 4, 'Unit Rate': 1, Location: store.name },
    { 'Item Code': p2.code, 'Opening Quantity': 4, 'Unit Rate': 3, Location: store.name },
  ]
  const planned = await call('POST', '/inventory/opening-stock/import', { ...(await fill([...good, ...bad], `zz-acc-${run}-check`)), kind: 'RM', openingDate: today })
  const planView = [2, 3, 4, 5, 6, 7].map((n) => ({ row: n, item: rowOf(planned, n)?.item?.code ?? null, customer: rowOf(planned, n)?.customer ?? null, problems: problems(planned, n) }))
  check('E. the check (preview) runs', okay(planned), planned.body?.message)
  check('E. row 2 (a variant’s code, ours) is clean', problems(planned, 2) === '' && rowOf(planned, 2)?.item?.code === p2v('BK-18L').code, planView[0])
  check('E. row 3 (the parent’s name + White + 24L, Customer A) is clean and finds the variant', problems(planned, 3) === '' && rowOf(planned, 3)?.item?.code === p2v('WH-24L').code && rowOf(planned, 3)?.customer === custA.name, planView[1])
  check('E. row 4: another colour for a code is refused ("is Black, not White")', /is Black, not White/.test(problems(planned, 4)), planView[2])
  check('E. row 5: an unknown customer is refused ("not in Masters → Customers")', /not in Masters → Customers/.test(problems(planned, 5)), planView[3])
  check('E. row 6: a size on a plain item is refused ("kept without sizes")', /kept without sizes/.test(problems(planned, 6)), planView[4])
  check('E. row 7: the parent’s code is refused ("comes in colours and sizes")', /comes in colours and sizes/.test(problems(planned, 7)), planView[5])
  const imported = await call('POST', '/inventory/opening-stock/import', { ...(await fill(good, `zz-acc-${run}`)), kind: 'RM', openingDate: today, confirm: true, requestKey: `zz-acc-${run}-import` })
  const impId = imported.body?.data?.id
  check(`E. the two valid rows imported: ${imported.body?.data?.number}`, imported.status === 201 && imported.body?.data?.lines === 2, [imported.status, imported.body?.message])
  const impLedger = impId ? await ledgerOf({ refIds: [impId] }) : []
  check(
    `E. …two ledger rows: ${p2v('BK-18L').code} ours 10 @3, ${p2v('WH-24L').code} Customer A 6 @0`,
    impLedger.length === 2 &&
      impLedger.some((r) => r.itemCode === p2v('BK-18L').code && r.colour === 'Black' && r.size === '18L' && r.ownership === 'OWNED' && r.qty === 10 && r.rate === 3 && r.store === store.name) &&
      impLedger.some((r) => r.itemCode === p2v('WH-24L').code && r.colour === 'White' && r.size === '24L' && r.customerCode === custA.code && r.qty === 6 && r.rate === 0),
    impLedger,
  )
  const impLines = impId ? (((await call('GET', `/inventory/opening-stock/lines?entry=${impId}&limit=200`)).body?.data?.lines ?? []) as any[]) : []
  const impDb = impId
    ? await prisma.openingStockLine.findMany({ where: { openingStockId: impId }, select: { id: true, itemId: true, qty: true, unitRate: true, value: true, ownership: true, ownerCustomerId: true, ledgerId: true } })
    : []
  const impView = impLines.map((l) => ({
    itemCode: l.item?.code,
    colour: l.item?.color,
    size: l.item?.size,
    category: l.item?.category?.parent?.name,
    subCategory: l.item?.category?.name,
    whose: l.ownerCustomer ? 'Customer' : 'Ours',
    customer: l.ownerCustomer?.name ?? '',
    qty: Number(l.qty),
    unitRate: l.ownerCustomer ? '' : Number(l.unitRate),
    value: l.ownerCustomer ? '' : Number(l.value),
  }))
  const matches = impLines.length === 2 && impLines.every((l) => {
    const d = impDb.find((x) => x.id === l.id)
    const led = impLedger.find((r) => r.itemCode === l.item?.code)
    return (
      !!d && !!led &&
      Number(d.qty) === Number(l.qty) && led.qty === Number(l.qty) &&
      d.ownership === l.ownership && (d.ownerCustomerId ?? null) === (l.ownerCustomer?.id ?? null) &&
      Number(d.unitRate) === Number(l.unitRate) && led.rate === Number(l.unitRate) &&
      (l.ownerCustomer ? led.customerCode === custA.code : led.ownership === 'OWNED')
    )
  })
  check('E. the opening lines (what the list and its Export show) match the saved lines and the ledger rows', matches && impView.every((l) => l.category === rmMain.name && l.subCategory === catName), { api: impView, db: impDb })
  const exported = await workbook(`/masters/items/export?q=${encodeURIComponent(importName)}&sort=code&order=asc`)
  const ews = exported.worksheets[0]
  const eheads = headsOf(ews)
  const erows = rowsOf(ews).filter((r) => r.Name === importName).map((r) => ({ Code: r.Code, 'Parent Code': r['Parent Code'], Colour: r.Colour, Size: r.Size, Category: r.Category, 'Sub-category': r['Sub-category'] }))
  check('E. the Items export has Parent Code, Colour and Size columns', ['Parent Code', 'Colour', 'Size'].every((h) => eheads.includes(h)), eheads)
  check(
    'E. …the parent with no Parent Code; each variant with its parent’s code, colour and size',
    erows.length === 5 &&
      erows.find((r) => r.Code === p2.code)?.['Parent Code'] === '' &&
      v2.every((x) => {
        const r = erows.find((e) => e.Code === x.code)
        const [c, s] = x.code.split('/')[1].split('-')
        return r?.['Parent Code'] === p2.code && r.Colour === (c === 'BK' ? 'Black' : 'White') && r.Size === s
      }),
    erows,
  )
  evidence.tests.E = {
    parent: { code: p2.code, name: importName },
    plainItem: plain.code,
    preview: planView,
    document: imported.body?.data?.number,
    stockLedger: impLedger,
    openingLines: impView,
    openingLinesDb: impDb.map((d) => ({ ...d, qty: Number(d.qty), unitRate: Number(d.unitRate), value: Number(d.value) })),
    itemsExport: erows,
  }
  save()

  // ═══ F. Connected modules: the parent refused, a variant taken ══════════════
  const dept = await prisma.department.findFirst({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true } })
  const refusedFor = (r: Res) => is4xx(r) && String(r.body?.message ?? '').includes(`${parent.code}/`)
  const mrParent = await call('POST', '/inventory/requisitions', { departmentId: dept!.id, warehouseId: store.id, notes: note, lines: [{ itemId: parent.id, requestedQty: 5 }] })
  check('F. a requisition on the parent is refused (4xx), naming its variants', refusedFor(mrParent), [mrParent.status, mrParent.body?.code, mrParent.body?.message])
  const mrVariant = await call('POST', '/inventory/requisitions', { departmentId: dept!.id, warehouseId: store.id, notes: note, lines: [{ itemId: wh18.id, requestedQty: 5 }] })
  check(`F. …and taken on a variant (${wh18.code}): ${mrVariant.body?.data?.mrNumber}`, mrVariant.status === 201, [mrVariant.status, mrVariant.body?.message])
  const challan = await prisma.jobWorkChallan.findFirst({
    where: { cancelledAt: null, jobWorker: { isActive: true }, toWarehouse: { isActive: true } },
    orderBy: { createdAt: 'desc' },
    select: { jobWorkerId: true, toWarehouseId: true },
  })
  let jwParent: Res | null = null
  if (challan) {
    jwParent = await call('POST', '/inventory/job-work', { jobWorkerId: challan.jobWorkerId, process: note, fromWarehouseId: store.id, toWarehouseId: challan.toWarehouseId, lines: [{ itemId: parent.id, qty: 1 }] })
    check('F. a job-work challan on the parent is refused (4xx), naming its variants', refusedFor(jwParent), [jwParent.status, jwParent.body?.code, jwParent.body?.message])
  } else check('F. a job worker to send a challan to', false, 'none on the demo')
  const grnBody = (itemId: string) => ({ customerId: custA.id, warehouseId: store.id, action: 'DRAFT', notes: note, lines: [{ itemId, challanQty: 2, receivedQty: 2 }] })
  const grnParent = await call('POST', '/inventory/customer-grn', grnBody(parent.id))
  check('F. a customer receipt on the parent is refused (4xx), naming its variants', refusedFor(grnParent), [grnParent.status, grnParent.body?.code, grnParent.body?.message])
  const grnVariant = await call('POST', '/inventory/customer-grn', grnBody(wh18.id))
  check(`F. …and kept as a draft on a variant: ${grnVariant.body?.data?.grnNumber}`, grnVariant.status === 201 && grnVariant.body?.data?.status === 'DRAFT', [grnVariant.status, grnVariant.body?.message])
  evidence.tests.F = {
    requisitionParent: [mrParent.status, mrParent.body?.code, mrParent.body?.message],
    requisitionVariant: [mrVariant.status, mrVariant.body?.data?.mrNumber, wh18.code],
    jobWorkParent: jwParent ? [jwParent.status, jwParent.body?.code, jwParent.body?.message] : null,
    customerReceiptParent: [grnParent.status, grnParent.body?.code, grnParent.body?.message],
    customerReceiptVariant: [grnVariant.status, grnVariant.body?.data?.grnNumber, grnVariant.body?.data?.status],
  }
  // Tidy: this run's open documents closed again (its stock and items stay, for the screens).
  if (mrVariant.body?.data?.id) await call('POST', `/inventory/requisitions/${mrVariant.body.data.id}/close`, { reason: note })
  if (grnVariant.body?.data?.id) await call('PATCH', `/inventory/customer-grn/${grnVariant.body.data.id}/cancel`, { reason: note })

  evidence.result = { passed: pass, failed: fail }
  evidence.ids = {
    style: style.id,
    styleCode,
    sky: sky.id,
    rust: rust.id,
    category: cat.id,
    categoryName: catName,
    parent: parent.id,
    parentCode: parent.code,
    parentName: buttonName,
    variants: Object.fromEntries(variants.map((x) => [x.code.split('/')[1], x.id])),
    importParent: p2.id,
    customerA: custA.id,
    customerB: custB.id,
    shirts: shirts.id,
    fgOwnDoc: fgOwn.body?.data?.id,
    store: store.id,
    store2: store2.id,
  }
  save()
  console.log(`\n${pass} passed, ${fail} failed — ZZTEST data stays on the demo (run ${run})`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => {
    save()
    console.error(String(e?.stack ?? e?.message ?? e).replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'))
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
