/**
 * Sizes, variants and owners on the reports and stock screens (1 Dec 2026),
 * read only, on the demo database, checked against the stock ledger itself:
 *   - a variant's other parameters (a Width) are in its shade and in the
 *     Items list; the cutting panel picker offers no parent;
 *   - every report with Design No. and Colour columns has a Size column too,
 *     and an export carries it;
 *   - Stock Summary: a finished good is one row per garment size, and its
 *     sizes add up to its stock per item, store and owner; a variant shows
 *     its own size; the Customer filter brings that customer's material only;
 *     picking a parent brings its variants;
 *   - Item Stock Ledger and Material Consumption: a parent in the Item filter
 *     brings every variant's movements;
 *   - Stock Movement with Both: ours and each customer's are rows of their
 *     own, each closing at that owner's stock;
 *   - the Stock screen size by size adds up to the item-and-store rows, holds
 *     never counted twice; the Inward & Outward ledger carries each
 *     movement's garment size;
 *   - Brand Stock → Customers' material: the Store filter.
 *
 * It writes nothing. From apps/api, with the demo API running:
 *   DATABASE_URL=<demo> E2E_EMAIL=… E2E_PASSWORD=… npx tsx ../../tools/check-variant-reports.ts
 */
import { prisma } from '../packages/database/src/index'
import { ITEM_SHADE, itemShadeText } from '../apps/api/src/lib/fabric'
import { itemAndVariants } from '../apps/api/src/reports/definitions/shared'

const API = (process.env.E2E_API || 'http://localhost:5105/api').replace(/\/+$/, '')
let pass = 0
let fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 600)}` : ''}`)
}
let token = ''
async function get(path: string): Promise<{ status: number; body: any; text: string }> {
  const r = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${token}` } })
  const text = await r.text()
  let body: any = null
  try {
    body = JSON.parse(text)
  } catch {}
  return { status: r.status, body, text }
}
const run = async (path: string) => (await get(path)).body?.data
const r3 = (n: number) => Math.round(n * 1000) / 1000
const same = (a: number, b: number) => Math.abs(a - b) < 0.001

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
  token = (
    await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }).then((r) => r.json())
  ).accessToken
  if (!token) throw new Error('login failed')

  // ── Labels: a variant's other parameters, and the cutting panel picker ────
  const wide = await prisma.item.findFirst({
    where: { parentItemId: { not: null }, parameterValues: { some: { parameter: { code: { notIn: ['COLOUR', 'SIZE'] } } } } },
    select: { id: true, code: true, ...ITEM_SHADE },
  })
  if (wide) {
    const other = await prisma.itemParameterValue.findFirst({
      where: { itemId: wide.id, parameter: { code: { notIn: ['COLOUR', 'SIZE'] } } },
      select: { parameter: { select: { name: true } }, value: { select: { name: true } } },
    })
    const text = itemShadeText(wide)
    check(`${wide.code}: its shade names its ${other?.parameter.name} (${text})`, !!other && text.includes(`${other.parameter.name}: ${other.value.name}`) && (!wide.size || text.includes(`Size: ${wide.size}`)), text)
    check(`…and never Colour or Size twice`, (text.match(/Colour:/g) ?? []).length <= 1 && (text.match(/Size:/g) ?? []).length <= 1, text)
    const listed = await run(`/masters/items?q=${encodeURIComponent(wide.code)}&limit=5`)
    const row = (Array.isArray(listed) ? listed : []).find((i: any) => i.id === wide.id)
    const pv = (row?.parameterValues ?? []) as Array<{ parameter: { name: string }; value: { name: string } }>
    check('the Items list sends the other parameters with the variant', pv.some((p) => p.parameter.name === other?.parameter.name && p.value.name === other?.value.name), row?.parameterValues)
  } else check('a variant with a third parameter is on the demo database', false)

  const mo = await prisma.manufacturingOrder.findFirst({ orderBy: { createdAt: 'desc' }, select: { id: true, moNumber: true } })
  if (mo) {
    const cutting = await run(`/production/orders/${mo.id}/cutting`)
    const panels = (cutting?.panelItems ?? []) as Array<{ id: string; shade?: string }>
    const parents = new Set(
      (await prisma.item.findMany({ where: { id: { in: panels.map((p) => p.id) }, variants: { some: {} } }, select: { id: true } })).map((p) => p.id),
    )
    const anyParent = await prisma.item.count({ where: { type: 'SEMI_FINISHED', isActive: true, variants: { some: {} } } })
    check(`the cutting panel picker offers no parent (${panels.length} items; ${anyParent} parents exist)`, Array.isArray(cutting?.panelItems) && parents.size === 0, [...parents])
    check('…and names each with its shade', panels.every((p) => typeof p.shade === 'string'))
  }

  // ── Size beside Design No. and Colour, on every report ───────────────────
  const list = (await get('/reports')).body?.data ?? []
  const sets: Array<{ id: string; keys: string[] }> = []
  for (const r of list) {
    if (r.sections?.length) for (const s of r.sections) sets.push({ id: `${r.id}#${s.key}`, keys: s.columns.map((c: any) => c.key) })
    else sets.push({ id: r.id, keys: r.columns.map((c: any) => c.key) })
  }
  const shaded = sets.filter((s) => s.keys.includes('designNo') && s.keys.includes('colour'))
  const noSize = shaded.filter((s) => !s.keys.includes('size'))
  check(`every report with Design No. and Colour has a Size column (${shaded.length})`, shaded.length > 0 && noSize.length === 0, noSize.map((s) => s.id))
  for (const id of ['stock-summary', 'stock-movement#movement', 'item-stock-ledger#ledger', 'material-consumption#consumption', 'stock-ageing-reorder#ageing']) {
    check(`${id} has a Size column`, !!sets.find((s) => s.id === id)?.keys.includes('size'))
  }
  check('Stock Movement has an Owner column', !!sets.find((s) => s.id === 'stock-movement#movement')?.keys.includes('owner'))
  const csv = await get('/reports/stock-movement/export?section=movement&format=csv&ownership=ALL')
  const head = csv.text.replace(/^﻿/, '').split(/\r?\n/).find((l) => l.includes('Item Code')) ?? ''
  check('the Stock Movement export carries Size and Owner', csv.status === 200 && /(^|,)"?Size"?(,|$)/.test(head) && /(^|,)"?Owner"?(,|$)/.test(head), [csv.status, head.slice(0, 200)])

  // ── Stock Summary: finished goods size by size ───────────────────────────
  const summary = await run('/reports/stock-summary/run?kind=FG&ownership=ALL')
  const fgRows = (summary?.rows ?? []) as any[]
  const sqlFg = await prisma.$queryRaw<Array<{ code: string; store: string; owner: string; size: string | null; qty: number }>>`
    SELECT i.code, w.name AS store, CASE WHEN s.ownership::text = 'OWNED' THEN 'Ours' ELSE COALESCE(c.name, 'Customer') END AS owner,
           COALESCE(z.label, z.code) AS size, SUM(s."inQty" - s."outQty")::float8 AS qty
      FROM ld_erp.stock_ledger s
      JOIN ld_erp.items i ON i.id = s."itemId"
      JOIN ld_erp.warehouses w ON w.id = s."warehouseId"
      LEFT JOIN ld_erp.customers c ON c.id = s."ownerCustomerId"
      LEFT JOIN ld_erp.sizes z ON z.id = s."sizeId"
     WHERE i.type::text = 'FINISHED_GOOD' AND s."transactionDate" <= now()
     GROUP BY 1, 2, 3, 4`
  const want = new Map<string, number>()
  const wantBySize = new Map<string, number>()
  for (const s of sqlFg) {
    const k = `${s.code}|${s.store}|${s.owner}`
    want.set(k, r3((want.get(k) ?? 0) + s.qty))
    const ks = `${k}|${s.size ?? ''}`
    wantBySize.set(ks, r3((wantBySize.get(ks) ?? 0) + s.qty))
  }
  const got = new Map<string, number>()
  const gotBySize = new Map<string, number>()
  for (const r of fgRows) {
    const k = `${r.itemCode}|${r.store}|${r.owner}`
    got.set(k, r3((got.get(k) ?? 0) + r.qty))
    const ks = `${k}|${r.size ?? ''}`
    gotBySize.set(ks, r3((gotBySize.get(ks) ?? 0) + r.qty))
  }
  const sized = fgRows.filter((r) => r.size)
  check(`Stock Summary lists finished goods by garment size (${sized.length} of ${fgRows.length} rows carry a size)`, sized.length > 0)
  const offTotal = [...got].filter(([k, q]) => !same(q, want.get(k) ?? 0))
  check(`…its sizes add up to the stock per item, store and owner (${got.size})`, got.size > 0 && offTotal.length === 0, offTotal.slice(0, 5))
  const offSize = [...gotBySize].filter(([k, q]) => !same(q, wantBySize.get(k) ?? 0))
  check('…and each size is that size’s own stock', offSize.length === 0, offSize.slice(0, 5))
  const multi = [...new Set(sized.map((r) => `${r.itemCode}|${r.store}|${r.owner}`))].find((k) => new Set(sized.filter((r) => `${r.itemCode}|${r.store}|${r.owner}` === k).map((r) => r.size)).size > 1)
  check(`…one garment in several sizes is several rows (${multi ?? 'none'})`, !!multi)
  const fgValue = (await run('/reports/stock-summary/run?kind=FG'))?.analysis?.kpis?.find((k: any) => k.label === 'Stock value')?.value
  const [{ fgBooks }] = await prisma.$queryRaw<Array<{ fgBooks: number }>>`
    SELECT COALESCE(SUM((s."inQty" - s."outQty") * COALESCE(s."unitRate", 0)), 0)::float8 AS "fgBooks"
      FROM ld_erp.stock_ledger s JOIN ld_erp.items i ON i.id = s."itemId"
     WHERE i.type::text = 'FINISHED_GOOD' AND s.ownership::text = 'OWNED' AND s."transactionDate" <= now()`
  check('…the value is still our own stock only', typeof fgValue === 'number' && Math.abs(fgValue - fgBooks) < 0.5, [fgValue, fgBooks])

  // A variant's own size, and a customer picked.
  const tri = await prisma.item.findFirst({ where: { code: 'TRI-018/BK-Z25MM' }, select: { id: true, size: true, parentItemId: true } })
  const custA = await prisma.customer.findFirst({ where: { code: 'CUS-020' }, select: { id: true, name: true } })
  if (tri && custA) {
    const both = (await run(`/reports/stock-summary/run?ownership=ALL&parentItemId=${tri.parentItemId}`))?.rows ?? []
    check(`a variant's row shows its size (${tri.size})`, both.length > 0 && both.every((r: any) => r.size === tri.size), both.map((r: any) => r.size))
    const family = await prisma.item.findMany({ where: { OR: [{ id: tri.parentItemId! }, { parentItemId: tri.parentItemId! }] }, select: { code: true } })
    check('picking the parent in Stock Summary brings its variants only', both.every((r: any) => family.some((f) => f.code === r.itemCode)))
    const mine = (await run(`/reports/stock-summary/run?customerId=${custA.id}`))?.rows ?? []
    const sqlMine = await prisma.$queryRaw<Array<{ code: string; store: string; qty: number }>>`
      SELECT i.code, w.name AS store, SUM(s."inQty" - s."outQty")::float8 AS qty
        FROM ld_erp.stock_ledger s JOIN ld_erp.items i ON i.id = s."itemId" JOIN ld_erp.warehouses w ON w.id = s."warehouseId"
       WHERE s.ownership::text = 'CUSTOMER_OWNED' AND s."ownerCustomerId" = ${custA.id} AND i.type::text <> 'FIXED_ASSET'
       GROUP BY 1, 2 HAVING ABS(SUM(s."inQty" - s."outQty")) > 0.0005`
    check(`the Customer filter shows ${custA.name}'s material only`, mine.length > 0 && mine.every((r: any) => r.owner === custA.name), mine.map((r: any) => r.owner))
    const mineSum = new Map<string, number>()
    for (const r of mine) mineSum.set(`${r.itemCode}|${r.store}`, r3((mineSum.get(`${r.itemCode}|${r.store}`) ?? 0) + r.qty))
    check(`…and all of it, as the ledger has it (${sqlMine.length} lines)`, sqlMine.length === mineSum.size && sqlMine.every((s) => same(mineSum.get(`${s.code}|${s.store}`) ?? 0, s.qty)), [sqlMine, [...mineSum]])
    const mineKpi = (await run(`/reports/stock-summary/run?customerId=${custA.id}`))?.analysis?.kpis?.find((k: any) => k.label === 'Stock value')?.value
    check('…with no value of ours', mineKpi === 0 || mineKpi === null, mineKpi)

    // ── A parent in the Item filter brings its variants ────────────────────
    const ids = await itemAndVariants(prisma, tri.parentItemId)
    const variants = await prisma.item.count({ where: { parentItemId: tri.parentItemId } })
    check(`the item filter helper: the parent and its ${variants} variants`, ids?.length === variants + 1 && ids?.[0] === tri.parentItemId)
    const ledger = await run(`/reports/item-stock-ledger/run?section=ledger&ownership=ALL&itemId=${tri.parentItemId}`)
    const sqlLedger = await prisma.stockLedger.count({ where: { itemId: { in: ids! } } })
    check(`Item Stock Ledger: the parent brings its variants' ${sqlLedger} movements`, sqlLedger > 0 && (ledger?.rows ?? []).length === sqlLedger, [(ledger?.rows ?? []).length, sqlLedger])
    check('…each with the variant’s size', (ledger?.rows ?? []).every((r: any) => family.some((f) => f.code === r.itemCode) && typeof r.size === 'string'))
    const consumption = await get(`/reports/material-consumption/run?section=consumption&itemId=${tri.parentItemId}`)
    const sqlUsed = await prisma.stockLedger.count({
      where: {
        itemId: { in: ids! },
        OR: [{ referenceType: { in: ['MATERIAL_REQUISITION', 'MR_RETURN', 'MR_RETURN_CANCELLED'] } }, { referenceType: 'SAMPLING', transactionType: { in: ['ISSUE', 'RETURN'] } }],
      },
    })
    check(`Material Consumption: the parent brings its variants' issues (${sqlUsed} on the ledger)`, consumption.status === 200 && (consumption.body?.data?.rows ?? []).length === sqlUsed, [consumption.status, (consumption.body?.data?.rows ?? []).length])
    // Where variants were issued (any parent on the demo database), the same count both ways.
    const [issued] = await prisma.$queryRaw<Array<{ parentId: string; n: number }>>`
      SELECT i."parentItemId" AS "parentId", COUNT(*)::int AS n FROM ld_erp.stock_ledger s JOIN ld_erp.items i ON i.id = s."itemId"
       WHERE i."parentItemId" IS NOT NULL AND s."referenceType" IN ('MATERIAL_REQUISITION', 'MR_RETURN', 'MR_RETURN_CANCELLED')
       GROUP BY 1 ORDER BY 2 DESC LIMIT 1`
    if (issued) {
      const c = await run(`/reports/material-consumption/run?section=consumption&itemId=${issued.parentId}`)
      check(`…a parent with issued variants brings all ${issued.n}`, (c?.rows ?? []).length >= issued.n, (c?.rows ?? []).length)
    } else console.log('NOTE  no variant has been issued on the demo database; consumption checked on an empty family only')

    // ── Stock Movement, Both: owners apart ─────────────────────────────────
    const movement = await run('/reports/stock-movement/run?section=movement&ownership=ALL')
    const mRows = (movement?.rows ?? []) as any[]
    const sqlOwn = await prisma.$queryRaw<Array<{ code: string; store: string; owner: string; qty: number }>>`
      SELECT i.code, w.name AS store, CASE WHEN s.ownership::text = 'OWNED' THEN 'Ours' ELSE COALESCE(c.name, 'Customer') END AS owner,
             SUM(s."inQty" - s."outQty")::float8 AS qty
        FROM ld_erp.stock_ledger s JOIN ld_erp.items i ON i.id = s."itemId" JOIN ld_erp.warehouses w ON w.id = s."warehouseId"
        LEFT JOIN ld_erp.customers c ON c.id = s."ownerCustomerId"
       WHERE i.type::text <> 'FIXED_ASSET' AND s."transactionDate" <= now()
       GROUP BY 1, 2, 3`
    const own = new Map(sqlOwn.map((s) => [`${s.code}|${s.store}|${s.owner}`, r3(s.qty)]))
    const keys = mRows.map((r) => `${r.itemCode}|${r.store}|${r.owner}`)
    check(`Stock Movement, Both: one row per item, store and owner (${mRows.length})`, mRows.length > 0 && new Set(keys).size === keys.length)
    const offOwner = mRows.filter((r) => !same(r.closing, own.get(`${r.itemCode}|${r.store}|${r.owner}`) ?? 0))
    check('…each row closes at that owner’s own stock', offOwner.length === 0, offOwner.slice(0, 3).map((r) => [r.itemCode, r.store, r.owner, r.closing]))
    const triRows = mRows.filter((r) => r.itemCode === 'TRI-018/BK-Z25MM')
    check(`…ours and each customer's apart for TRI-018/BK-Z25MM (${triRows.map((r) => `${r.owner} ${r.closing}`).join(', ')})`, new Set(triRows.map((r) => r.owner)).size === triRows.length && triRows.length >= 3 && triRows.some((r) => r.owner === 'Ours'))
    const ours = ((await run('/reports/stock-movement/run?section=movement'))?.rows ?? []) as any[]
    const oursTri = ours.filter((r) => r.itemCode === 'TRI-018/BK-Z25MM')
    check('…and our own stock alone reads the same as the Ours row', oursTri.length === 1 && same(oursTri[0].closing, triRows.find((r) => r.owner === 'Ours')?.closing ?? NaN), oursTri.map((r) => r.closing))
    const custOnly = ((await run('/reports/stock-movement/run?section=movement&ownership=CUSTOMER_OWNED'))?.rows ?? []) as any[]
    const custTri = custOnly.filter((r) => r.itemCode === 'TRI-018/BK-Z25MM')
    check("…and customers' material alone, the customers' rows", custTri.length === triRows.length - 1 && custTri.every((r) => same(r.closing, triRows.find((t) => t.owner === r.owner)?.closing ?? NaN)))
  } else check('TRI-018/BK-Z25MM and CUS-020 are on the demo database', false)

  // ── Stock screen size by size, and the ledger's garment size ─────────────
  const whole = ((await run('/inventory/stock')) ?? []) as any[]
  const split = ((await run('/inventory/stock?bySize=1')) ?? []) as any[]
  const key = (r: any) => `${r.itemId}|${r.warehouseId}|${r.ownership}|${r.ownerCustomerId ?? ''}`
  const sumBy = (rows: any[], f: string) => {
    const m = new Map<string, number>()
    for (const r of rows) m.set(key(r), r3((m.get(key(r)) ?? 0) + Number(r[f] ?? 0)))
    return m
  }
  const qWhole = sumBy(whole, 'qty'), qSplit = sumBy(split, 'qty')
  const rWhole = sumBy(whole, 'reserved'), rSplit = sumBy(split, 'reserved')
  check(`Stock screen: the other callers still get one row per item and store (${whole.length})`, whole.every((r) => r.sizeId === null) && new Set(whole.map(key)).size === whole.length)
  check(`…size by size (${split.length} rows) adds up to them`, split.length >= whole.length && [...qWhole].every(([k, q]) => same(qSplit.get(k) ?? 0, q)) && qSplit.size === qWhole.size)
  check('…holds are never counted twice across sizes', [...rWhole].every(([k, q]) => same(rSplit.get(k) ?? 0, q)))
  const vWhole = whole.filter((r) => r.ownership === 'OWNED').reduce((s, r) => s + r.value, 0)
  const vSplit = split.filter((r) => r.ownership === 'OWNED').reduce((s, r) => s + r.value, 0)
  check(`…and the stock value is the same either way (₹${Math.round(vSplit)})`, Math.abs(vWhole - vSplit) < 0.5, [vWhole, vSplit])
  const fgSplit = split.filter((r) => r.sizeLabel)
  check(`…a finished good's rows carry their garment size (${fgSplit.length})`, fgSplit.length > 0)
  const triStock = split.find((r) => r.itemCode === 'TRI-018/BK-Z25MM')
  check("…and a variant's row its own size", !triStock || triStock.size === 'ZZTEST 25mm', triStock?.size)

  const tro = await prisma.stockLedger.findFirst({ where: { sizeId: { not: null } }, orderBy: { transactionDate: 'desc' }, select: { itemId: true, size: { select: { label: true } } } })
  if (tro) {
    const led = await get(`/inventory/ledger?itemId=${tro.itemId}&limit=200`)
    const lRows = (led.body?.data ?? []) as any[]
    const withSize = await prisma.stockLedger.findMany({ where: { id: { in: lRows.map((r) => r.id) } }, select: { id: true, size: { select: { label: true } } } })
    const sizeOf = new Map(withSize.map((w) => [w.id, w.size?.label ?? null]))
    check(`Inward & Outward: each movement carries its garment size (${lRows.length})`, led.status === 200 && lRows.length > 0 && lRows.every((r) => (r.size?.label ?? null) === sizeOf.get(r.id)))
  }

  // ── Brand Stock → Customers' material: the Store filter ──────────────────
  const store = await prisma.warehouse.findFirst({ where: { name: 'ZZTEST UAT Fabric' }, select: { id: true } })
  if (store) {
    const cm = await get(`/inventory/reallocations/customer-material?warehouseId=${store.id}`)
    const cmRows = (cm.body?.data ?? []) as any[]
    const [{ n }] = await prisma.$queryRaw<Array<{ n: number }>>`
      SELECT COUNT(*)::int AS n FROM (
        SELECT 1 FROM ld_erp.stock_ledger s
         WHERE s.ownership::text = 'CUSTOMER_OWNED' AND s."warehouseId" = ${store.id}
         GROUP BY s."ownerCustomerId", s."itemId", s."sizeId", s.grade
        HAVING ABS(SUM(s."inQty" - s."outQty")) > 0.0005) h`
    check(`Customers' material: the Store filter shows that store's lines only (${cmRows.length})`, cm.status === 200 && cmRows.length > 0 && cmRows.every((r) => r.warehouseId === store.id))
    check('…every one of them', cmRows.length === n, [cmRows.length, n])
  }

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => {
    console.error(String(e?.message ?? e).replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'))
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
