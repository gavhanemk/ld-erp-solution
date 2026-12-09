/**
 * Checks flexible receiving (design: docs/superpowers/specs/2026-12-09-flexible-receiving-design.md)
 * against a running API and the private test copy `lderp_register` only. Refuses any other
 * database. Each run makes its own ZZTEST item, orders, receipts and bills, named with the time.
 * From apps/api:
 *
 *   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_register?schema=ld_erp" \
 *   E2E_EMAIL=... E2E_PASSWORD=... E2E_API=http://localhost:5108/api \
 *   npx tsx ../../tools/check-flexible-receiving.ts [--only=schema,roles,bill,note,receiving]
 *
 * E2E_EMAIL must be a user in the Admin (or Super Admin) role: it makes the role users below.
 */
import { prisma } from '../packages/database/src/index'

const API = (process.env.E2E_API || 'http://localhost:5108/api').replace(/\/+$/, '')
const only = (process.argv.find((a) => a.startsWith('--only='))?.slice(7) ?? '').split(',').filter(Boolean)
const runs = (section: string) => !only.length || only.includes(section)

let pass = 0, fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 600)}` : ''}`)
}

export type Res = { status: number; body: any }
const tokens = new Map<string, string>()
let as = 'Admin'
/** Every call is made as the user `as` names; `asUser` switches for one block. */
export async function call(method: string, path: string, body?: unknown): Promise<Res> {
  const r = await fetch(`${API}${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens.get(as) ?? ''}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  let j: any = null
  try { j = await r.json() } catch {}
  return { status: r.status, body: j }
}
export async function asUser<T>(role: string, fn: () => Promise<T>): Promise<T> {
  const was = as
  as = role
  try { return await fn() } finally { as = was }
}
const okay = (r: Res) => r.status >= 200 && r.status < 300
const near = (a: number, b: number) => Math.abs(a - b) < 0.006
const stamp = Date.now().toString().slice(-6)
const today = new Date().toISOString().slice(0, 10)

async function login(email: string, password: string) {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
  const j: any = await r.json().catch(() => null)
  return (j?.accessToken ?? j?.data?.accessToken ?? '') as string
}

/**
 * Signs in as a user of that role, making a ZZTEST one the first time. 'Other' is
 * an existing role outside the four that can edit purchase documents.
 */
export async function loginAs(role: 'MD' | 'Store Manager' | 'Other') {
  if (tokens.has(role)) return
  const roles = (await asUser('Admin', () => call('GET', '/settings/roles'))).body?.data as Array<{ id: string; name: string; permissions?: Array<{ module: string; action: string } | string> }>
  const FOUR = ['Super Admin', 'Admin', 'MD', 'Store Manager']
  const canEditPurchase = (r: (typeof roles)[number]) =>
    (r.permissions ?? []).some((p) => (typeof p === 'string' ? /^purchase(\.orders)?:edit$/.test(p) : /^purchase(\.orders)?$/.test(p.module) && p.action === 'edit'))
  let target = role === 'Other' ? roles.find((r) => !FOUR.includes(r.name) && canEditPurchase(r)) : roles.find((r) => r.name === role)
  // The test copy may have no such role: make a purchase clerk who can do everything but close short.
  if (!target && role === 'Other') {
    const permissions = ['purchase.orders', 'purchase.grn', 'purchase.bills', 'purchase.notes'].flatMap((s) => ['view', 'create', 'edit'].map((a) => `${s}:${a}`))
    const made = await asUser('Admin', () => call('POST', '/settings/roles', { name: 'ZZTEST Purchase Clerk', description: 'Flexible receiving checks', permissions }))
    if (!okay(made)) throw new Error(`Could not make the purchase clerk role: ${JSON.stringify(made.body)}`)
    target = made.body.data
  }
  if (!target) throw new Error(`No role named ${role}.`)
  const email = `zztest.${role.toLowerCase().replace(/\s+/g, '')}.${stamp}@ldcottonmills.com`
  const password = `Zz${stamp}test1`
  const made = await asUser('Admin', () => call('POST', '/settings/users', { name: `ZZTEST ${role} ${stamp}`, email, password, roleId: target.id }))
  if (!okay(made)) throw new Error(`Could not make the ${role} user: ${JSON.stringify(made.body)}`)
  tokens.set(role, await login(email, password))
}

// ── Test data ────────────────────────────────────────────────────────────────

let ctx: { supplierId: string; storeId: string; mtr: string; box: string; pcs: string; leafCategoryId: string }

async function setup() {
  const units = (await call('GET', '/masters/uoms?limit=100')).body.data as Array<{ id: string; symbol: string }>
  const unit = (s: string) => units.find((x) => x.symbol === s)?.id ?? ''
  const cats = (await call('GET', '/masters/item-categories?limit=200')).body.data as Array<{ id: string; parentId: string | null; itemGroup?: string; isActive?: boolean }>
  const leaf = cats.find((c) => c.parentId && c.isActive !== false && (c.itemGroup ?? 'RAW_MATERIALS') === 'RAW_MATERIALS') ?? cats[0]
  const store = ((await call('GET', '/masters/warehouses?limit=50')).body.data as Array<{ id: string; name: string }>).find((w) => w.name === 'Store')!
  const supplier = ((await call('GET', '/masters/suppliers?limit=5')).body.data as Array<{ id: string }>)[0]
  ctx = { supplierId: supplier.id, storeId: store.id, mtr: unit('mtr'), box: unit('box'), pcs: unit('pcs'), leafCategoryId: leaf.id }
}

let itemNo = 0
/** A fresh ZZTEST item in metres, or in pieces bought in boxes of `packOf`. */
async function makeItem(packOf?: number) {
  itemNo++
  const made = await call('POST', '/masters/items', {
    name: `ZZTEST Shortfall ${stamp}-${itemNo}`,
    type: packOf ? 'TRIM' : 'RAW_MATERIAL',
    categoryId: ctx.leafCategoryId,
    uomId: packOf ? ctx.pcs : ctx.mtr,
  })
  if (!okay(made)) throw new Error(`item: ${JSON.stringify(made.body)}`)
  const id = made.body.data.id as string
  if (packOf) await call('PATCH', `/masters/items/${id}/buy-units`, { units: [{ uomId: ctx.box, factor: packOf, isDefault: true }] })
  return id
}

/** A sent order: one line per entry, `qty` in the line's own unit (boxes when packOf). */
export async function makeOrder(lines: Array<{ qty: number; rate: number; packOf?: number; discount?: number }>) {
  const itemIds: string[] = []
  for (const l of lines) itemIds.push(await makeItem(l.packOf))
  const po = await call('POST', '/purchase/orders', {
    supplierId: ctx.supplierId,
    deliveryWarehouseId: ctx.storeId,
    lines: lines.map((l, i) => ({ itemId: itemIds[i], qty: l.qty, unitRate: l.rate, gstRate: 5, ...(l.packOf ? { uomId: ctx.box } : {}), ...(l.discount ? { discount: l.discount } : {}) })),
  })
  if (!okay(po)) throw new Error(`order: ${JSON.stringify(po.body)}`)
  const sent = await call('PATCH', `/purchase/orders/${po.body.data.id}/send`)
  if (!okay(sent)) throw new Error(`send: ${JSON.stringify(sent.body)}`)
  const lineIds = (po.body.data.lines as Array<{ id: string; sortOrder?: number }>).map((l) => l.id)
  return { poId: po.body.data.id as string, lineIds, itemIds }
}

/** A receipt into Store; `qty` in pieces / metres. */
export async function receive(poId: string, lines: Array<{ poLineId: string; qty: number; rejected?: number }>, extra: Record<string, unknown> = {}) {
  return call('POST', '/purchase/grn', {
    poId,
    challanNo: `ZZ-${stamp}`,
    challanDate: today,
    lines: lines.map((l) => ({ poLineId: l.poLineId, warehouseId: ctx.storeId, receivedQty: l.qty, ...(l.rejected ? { rejectedQty: l.rejected } : {}) })),
    ...extra,
  })
}

let invoiceNo = 0
/** A goods bill; each line names its receipt line, `qty` in the bill's unit. */
export async function bill(lines: Array<{ itemId: string; grnLineId: string; poLineId?: string; qty: number; unitPrice: number; discount?: number; uomId?: string; rateAction?: 'ACCEPT' | 'DEBIT_NOTE' }>, extra: Record<string, unknown> = {}) {
  invoiceNo++
  return call('POST', '/purchase/bills', {
    supplierId: ctx.supplierId,
    supplierInvoiceNo: `ZZ-INV-${stamp}-${invoiceNo}`,
    supplierInvoiceDate: today,
    lines: lines.map((l) => ({ gstRate: 5, ...l })),
    ...extra,
  })
}

const poLine = (id: string) => prisma.purchaseOrderLine.findUniqueOrThrow({ where: { id } })
const grnLines = (grnId: string) => prisma.gRNLine.findMany({ where: { grnId }, orderBy: { id: 'asc' } })

// ── Sections ─────────────────────────────────────────────────────────────────

async function schemaSection() {
  const line = await prisma.purchaseOrderLine.findFirst({ select: { id: true, shortCloseNoteId: true, shortCloseGrnId: true } })
  check('PO line has shortCloseNoteId and shortCloseGrnId', !!line && line.shortCloseNoteId === null && line.shortCloseGrnId === null, line)
  const note = await prisma.purchaseNote.findFirst({ select: { id: true, raisedForShortfall: true } })
  check('note has raisedForShortfall (false on old notes)', !note || note.raisedForShortfall === false, note)
}

async function rolesSection() {
  await loginAs('MD')
  await loginAs('Store Manager')
  await loginAs('Other')

  // A line 980 of 1,000 short, and a line received in full.
  const o = await makeOrder([{ qty: 1000, rate: 100 }, { qty: 50, rate: 10 }])
  const [short, full] = o.lineIds
  const g = await receive(o.poId, [{ poLineId: short, qty: 980 }, { poLineId: full, qty: 50 }])
  check('setup: receipt saved', okay(g), g.body)

  const byOther = await asUser('Other', () => call('PATCH', `/purchase/orders/${o.poId}/lines/${short}/short-close`, { reason: 'Supplier will not send it' }))
  check('Other role: close short refused 403 CLOSE_SHORT_ROLE', byOther.status === 403 && byOther.body?.code === 'CLOSE_SHORT_ROLE', byOther)
  const remainingByOther = await asUser('Other', () => call('PATCH', `/purchase/orders/${o.poId}/short-close`, { reason: 'Supplier will not send it' }))
  check('Other role: close remaining refused 403 CLOSE_SHORT_ROLE', remainingByOther.status === 403 && remainingByOther.body?.code === 'CLOSE_SHORT_ROLE', remainingByOther)

  const byMd = await asUser('MD', () => call('PATCH', `/purchase/orders/${o.poId}/lines/${short}/short-close`, { reason: 'Supplier will not send it' }))
  check('MD can close short (no purchase edit right needed)', okay(byMd) && (await poLine(short)).shortClosed, byMd)

  const reopenByOther = await asUser('Other', () => call('PATCH', `/purchase/orders/${o.poId}/lines/${short}/reopen`, {}))
  check('Other role: reopen refused 403 CLOSE_SHORT_ROLE', reopenByOther.status === 403 && reopenByOther.body?.code === 'CLOSE_SHORT_ROLE', reopenByOther)

  // Links set by hand here stand in for a note or receipt (Tasks 3 and 5 set them for real).
  const someGrn = await prisma.gRN.findFirstOrThrow({ where: { poId: o.poId } })
  await prisma.purchaseOrderLine.update({ where: { id: short }, data: { shortCloseGrnId: someGrn.id } })
  const reopened = await asUser('Store Manager', () => call('PATCH', `/purchase/orders/${o.poId}/lines/${short}/reopen`, {}))
  const after = await poLine(short)
  check('reopen clears both links', okay(reopened) && !after.shortClosed && after.shortCloseGrnId === null && after.shortCloseNoteId === null, { reopened: reopened.body, after })

  // Review Focus 5: only the line with a balance closes; the order completes.
  const rem = await asUser('Store Manager', () => call('PATCH', `/purchase/orders/${o.poId}/short-close`, { reason: 'Supplier closed this lot' }))
  const [s2, f2] = [await poLine(short), await poLine(full)]
  const po = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: o.poId } })
  check('Store Manager can close remaining', okay(rem), rem.body)
  check('close remaining closes only lines with a balance; PO COMPLETED', s2.shortClosed && near(Number(s2.pendingQty), 0) && !f2.shortClosed && f2.shortCloseReason === null && po.status === 'COMPLETED', { s2, f2, status: po.status })

  const again = await asUser('Store Manager', () => call('PATCH', `/purchase/orders/${o.poId}/short-close`, { reason: 'Supplier closed this lot' }))
  // With no balance left the order is COMPLETED, so the order-status refusal is the one that answers.
  check('close remaining refused once nothing is still due (completed order)', again.status === 400 && again.body?.code === 'PO_NOT_RECEIVABLE', again)

  const none = await makeOrder([{ qty: 100, rate: 10 }])
  const empty = await asUser('Store Manager', () => call('PATCH', `/purchase/orders/${none.poId}/short-close`, { reason: 'Supplier closed this lot' }))
  check('close remaining refused NOTHING_ARRIVED on a PO with no receipt', empty.status === 409 && empty.body?.code === 'NOTHING_ARRIVED', empty)
}

async function main() {
  const email = process.env.E2E_EMAIL
  const password = process.env.E2E_PASSWORD
  if (!email || !password) { console.error('Set E2E_EMAIL and E2E_PASSWORD.'); process.exitCode = 2; return }
  const [{ current_database: dbName }] = await prisma.$queryRaw<{ current_database: string }[]>`select current_database()`
  if (dbName !== 'lderp_register') { console.error(`Refusing to run: ${dbName} is not lderp_register.`); process.exitCode = 2; return }
  tokens.set('Admin', await login(email, password))
  if (!tokens.get('Admin')) throw new Error('login failed')
  await setup()

  if (runs('schema')) await schemaSection()
  if (runs('roles')) await rolesSection()

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1 })
  .finally(() => prisma.$disconnect())

// Used by later sections.
void [near, poLine, grnLines, makeOrder, receive, bill, loginAs]
