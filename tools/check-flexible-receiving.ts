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
  const cats = (await call('GET', '/masters/item-categories?limit=200')).body.data as Array<{ id: string; name: string; parentId: string | null; itemGroup?: string; isActive?: boolean }>
  // Its items are in metres, so they go under Fabric, never Buttons (owner, 10 Dec 2026).
  const leaf = cats.find((c) => c.parentId && c.isActive !== false && (c.itemGroup ?? 'RAW_MATERIALS') === 'RAW_MATERIALS' && /fabric/i.test(c.name))
  if (!leaf) throw new Error('The test copy needs a Fabric category.')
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
    challanNo: `ZZ-${stamp}-${Math.random().toString(36).slice(2, 7)}`,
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

const shortageNoteOf = (billId: string) =>
  prisma.purchaseNote.findFirst({ where: { billId, reason: 'SHORT_QUANTITY', status: { not: 'CANCELLED' } }, include: { lines: true } })
const firstGrnLine = async (r: Res) => (await grnLines(r.body.data.id))[0]

async function billSection() {
  // 1,000 ordered, 980 arrived, the supplier bills 1,000.
  {
    const o = await makeOrder([{ qty: 1000, rate: 100 }])
    const g = await receive(o.poId, [{ poLineId: o.lineIds[0], qty: 980 }])
    const gl = await firstGrnLine(g)
    const b = await bill([{ itemId: o.itemIds[0], grnLineId: gl.id, qty: 1000, unitPrice: 100 }])
    const note = okay(b) ? await shortageNoteOf(b.body.data.id) : null
    check(
      'bill 1,000 on 980 received books; note SHORT_QUANTITY DRAFT raisedForShortfall, qty 20, rate = bill rate',
      okay(b) && !!note && note.status === 'DRAFT' && note.raisedForShortfall && note.lines.length === 1 && near(Number(note.lines[0].qty), 20) && near(Number(note.lines[0].unitPrice), 100),
      { b: b.body, note }
    )
    check('the bill message names the note', okay(b) && !!note && String(b.body.message ?? '').includes(note.noteNumber), b.body?.message)
    const line = await poLine(o.lineIds[0])
    const po = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: o.poId } })
    check('PO line closed short, linked to the note, PO COMPLETED', line.shortClosed && line.shortCloseNoteId === note?.id && po.status === 'COMPLETED', { line, status: po.status })
    const twice = await bill([{ itemId: o.itemIds[0], grnLineId: gl.id, qty: 10, unitPrice: 100 }])
    check('GRN_ALREADY_BILLED still refused', twice.status === 409 && twice.body?.code === 'GRN_ALREADY_BILLED', twice)
  }

  // Two lorries: 500 + 480 of 1,000.
  {
    const o = await makeOrder([{ qty: 1000, rate: 100 }])
    const g1 = await firstGrnLine(await receive(o.poId, [{ poLineId: o.lineIds[0], qty: 500 }]))
    const g2 = await firstGrnLine(await receive(o.poId, [{ poLineId: o.lineIds[0], qty: 480 }]))
    const one = await bill([{ itemId: o.itemIds[0], grnLineId: g1.id, qty: 1000, unitPrice: 100 }])
    check('two lorries, one on the bill → UNBILLED_RECEIPT_FIRST', one.status === 409 && one.body?.code === 'UNBILLED_RECEIPT_FIRST', one)
    const both = await bill([
      { itemId: o.itemIds[0], grnLineId: g1.id, qty: 500, unitPrice: 100 },
      { itemId: o.itemIds[0], grnLineId: g2.id, qty: 500, unitPrice: 100 },
    ])
    const note = okay(both) ? await shortageNoteOf(both.body.data.id) : null
    check('both lorries on the bill → shortfall 20', okay(both) && !!note && near(note.lines.reduce((s, l) => s + Number(l.qty), 0), 20), { both: both.body, note })
  }

  // More than both the order and what arrived.
  {
    const o = await makeOrder([{ qty: 1000, rate: 100 }])
    const gl = await firstGrnLine(await receive(o.poId, [{ poLineId: o.lineIds[0], qty: 980 }]))
    const b = await bill([{ itemId: o.itemIds[0], grnLineId: gl.id, qty: 1100, unitPrice: 100 }])
    check('1,100 billed on 1,000 ordered / 980 received → BILLED_MORE_THAN_ORDERED_AND_RECEIVED', b.status === 409 && b.body?.code === 'BILLED_MORE_THAN_ORDERED_AND_RECEIVED', b)
  }

  // Over-delivery billed as delivered.
  {
    const o = await makeOrder([{ qty: 1000, rate: 100 }])
    const gl = await firstGrnLine(await receive(o.poId, [{ poLineId: o.lineIds[0], qty: 1522 }], { overReceiptReason: 'Supplier sent the whole lot' }))
    const b = await bill([{ itemId: o.itemIds[0], grnLineId: gl.id, qty: 1522, unitPrice: 100 }])
    check('1,522 received billed 1,522 → no note', okay(b) && !(await shortageNoteOf(b.body.data.id)), b.body)
  }

  // The supplier's bills do not cover the order yet.
  {
    const o = await makeOrder([{ qty: 1000, rate: 100 }])
    const gl = await firstGrnLine(await receive(o.poId, [{ poLineId: o.lineIds[0], qty: 980 }]))
    const b = await bill([{ itemId: o.itemIds[0], grnLineId: gl.id, qty: 990, unitPrice: 100 }])
    const note = okay(b) ? await shortageNoteOf(b.body.data.id) : null
    const line = await poLine(o.lineIds[0])
    check('billed 990 of 1,000 with 980 received → note 10, line stays open', !!note && near(Number(note.lines[0].qty), 10) && !line.shortClosed && near(Number(line.pendingQty), 20), { b: b.body, note, line })
  }

  // Review Focus 1: bought in boxes of 20.
  {
    const o = await makeOrder([{ qty: 10, rate: 99, packOf: 20 }])
    const gl = await firstGrnLine(await receive(o.poId, [{ poLineId: o.lineIds[0], qty: 9 }]))
    const b = await bill([{ itemId: o.itemIds[0], grnLineId: gl.id, uomId: ctx.box, qty: 10, unitPrice: 99 }])
    const note = okay(b) ? await shortageNoteOf(b.body.data.id) : null
    const nl = note?.lines[0]
    check('packed shortfall: 20 pcs at ₹99 a box of 20, taxable ₹99', !!nl && near(Number(nl.qty), 20) && near(Number(nl.uomFactor), 20) && near(Number(nl.unitPrice), 99) && near(Number(nl.taxableValue), 99), { b: b.body, nl })
  }

  // Review Focus 2: rejects are part of what arrived.
  {
    const o = await makeOrder([{ qty: 1000, rate: 100 }])
    const gl = await firstGrnLine(await receive(o.poId, [{ poLineId: o.lineIds[0], qty: 980, rejected: 30 }]))
    const b = await bill([{ itemId: o.itemIds[0], grnLineId: gl.id, qty: 1000, unitPrice: 100 }])
    const note = okay(b) ? await shortageNoteOf(b.body.data.id) : null
    check("rejects don't add to the shortfall (20)", !!note && near(Number(note.lines[0].qty), 20), { b: b.body, note })
  }

  // Review Focus 3: a higher rate held to the order's, and a shortage, on one line.
  {
    const o = await makeOrder([{ qty: 1000, rate: 100, discount: 5 }])
    const gl = await firstGrnLine(await receive(o.poId, [{ poLineId: o.lineIds[0], qty: 980 }]))
    const b = await bill([{ itemId: o.itemIds[0], grnLineId: gl.id, qty: 1000, unitPrice: 110, discount: 5, rateAction: 'DEBIT_NOTE' }])
    const rateNote = okay(b) ? await prisma.purchaseNote.findFirst({ where: { billId: b.body.data.id, reason: 'WRONG_RATE' } }) : null
    const note = okay(b) ? await shortageNoteOf(b.body.data.id) : null
    check('rate and shortage: a WRONG_RATE note and a SHORT_QUANTITY note at the order rate net of 5% (₹95)', !!rateNote && !!note && near(Number(note.lines[0].qty), 20) && near(Number(note.lines[0].unitPrice), 95), { b: b.body, rateNote: !!rateNote, note })
  }

  // Review Focus 4: the line closes only once the bills cover the order.
  {
    const o = await makeOrder([{ qty: 1000, rate: 100 }])
    const g1 = await firstGrnLine(await receive(o.poId, [{ poLineId: o.lineIds[0], qty: 500 }]))
    const b1 = await bill([{ itemId: o.itemIds[0], grnLineId: g1.id, qty: 500, unitPrice: 100 }])
    const open = await poLine(o.lineIds[0])
    const g2 = await firstGrnLine(await receive(o.poId, [{ poLineId: o.lineIds[0], qty: 480 }]))
    const b2 = await bill([{ itemId: o.itemIds[0], grnLineId: g2.id, qty: 500, unitPrice: 100 }])
    const closed = await poLine(o.lineIds[0])
    check('close waits for the whole order: open after bill 1, closed after bill 2', okay(b1) && okay(b2) && !open.shortClosed && closed.shortClosed && !!closed.shortCloseNoteId, { b1: b1.body?.code, b2: b2.body?.code, open: open.shortClosed, closed })
  }
}

/** 1,000 ordered, 980 arrived, billed 1,000: the bill, its shortage note and the order line. */
async function shortBill(extra: Partial<{ rate: number; rateAction: 'DEBIT_NOTE' }> = {}) {
  const o = await makeOrder([{ qty: 1000, rate: 100 }])
  const gl = await firstGrnLine(await receive(o.poId, [{ poLineId: o.lineIds[0], qty: 980 }]))
  const b = await bill([{ itemId: o.itemIds[0], grnLineId: gl.id, qty: 1000, unitPrice: extra.rate ?? 100, ...(extra.rateAction ? { rateAction: extra.rateAction } : {}) }])
  if (!okay(b)) throw new Error(`shortBill: ${JSON.stringify(b.body)}`)
  const note = (await shortageNoteOf(b.body.data.id))!
  return { o, gl, billId: b.body.data.id as string, note, poLineId: o.lineIds[0] }
}

/** The note as an edit body, with `change` applied to its one line. */
function noteBody(note: NonNullable<Awaited<ReturnType<typeof shortageNoteOf>>>, change: Record<string, unknown> = {}, top: Record<string, unknown> = {}) {
  return {
    reason: note.reason,
    reasonNote: note.reasonNote,
    issuedBy: note.issuedBy,
    docType: note.docType,
    effect: note.effect,
    supplierId: note.supplierId,
    billId: note.billId,
    poId: note.poId,
    noteDate: note.noteDate.toISOString().slice(0, 10),
    lines: note.lines.map((l) => ({
      itemId: l.itemId,
      billLineId: l.billLineId,
      description: l.description,
      hsnCode: l.hsnCode,
      originalQty: l.originalQty == null ? null : Number(l.originalQty),
      originalRate: l.originalRate == null ? null : Number(l.originalRate),
      qty: Number(l.qty),
      unitPrice: Number(l.unitPrice),
      gstRate: Number(l.gstRate),
      ...change,
    })),
    ...top,
  }
}

async function noteSection() {
  // The note can't go on its own while the bill still claims more than arrived.
  {
    const s = await shortBill()
    const cancel = await call('POST', `/purchase/notes/${s.note.id}/cancel`, { reason: 'Not needed' })
    check('note cancel refused NOTE_STILL_NEEDED while the bill over-claims', cancel.status === 409 && cancel.body?.code === 'NOTE_STILL_NEEDED', cancel)
    const del = await call('DELETE', `/purchase/notes/${s.note.id}`)
    check('draft note delete refused the same', del.status === 409 && del.body?.code === 'NOTE_STILL_NEEDED', del)

    const qtyEdit = await call('PATCH', `/purchase/notes/${s.note.id}`, noteBody(s.note, { qty: 10 }))
    check('note edit of qty refused NOTE_FROM_SHORTFALL', qtyEdit.status === 409 && qtyEdit.body?.code === 'NOTE_FROM_SHORTFALL', qtyEdit)
    const remark = await call('PATCH', `/purchase/notes/${s.note.id}`, noteBody(s.note, {}, { notes: 'ZZTEST remark' }))
    check('note edit of remarks allowed', okay(remark), remark.body)

    // Cancelling the bill takes the note with it and reopens the line.
    const bc = await call('PATCH', `/purchase/bills/${s.billId}/cancel`, { reason: 'Wrong bill' })
    const n = await prisma.purchaseNote.findUniqueOrThrow({ where: { id: s.note.id } })
    const l = await poLine(s.poLineId)
    check('bill cancel cancels its note and reopens the line (pending 20)', okay(bc) && n.status === 'CANCELLED' && !l.shortClosed && l.shortCloseNoteId === null && near(Number(l.pendingQty), 20), { bc: bc.body, note: n.status, l })
  }

  // Editing an unpaid bill: the draft note stays when the edit doesn't touch what it claims.
  {
    const s = await shortBill()
    await call('PATCH', `/purchase/notes/${s.note.id}`, noteBody(s.note, {}, { notes: 'ZZTEST accounts remark' }))
    const edit = await call('PATCH', `/purchase/bills/${s.billId}`, { notes: 'ZZTEST due date only' })
    const kept = await prisma.purchaseNote.findUnique({ where: { id: s.note.id }, include: { lines: true } })
    const l = await poLine(s.poLineId)
    check(
      'a bill edit that leaves the shortfall alone keeps the draft note (same note, accounts remark kept, still linked)',
      okay(edit) && kept?.status === 'DRAFT' && kept.notes === 'ZZTEST accounts remark' && !!kept.lines[0]?.billLineId && l.shortClosed && l.shortCloseNoteId === s.note.id,
      { edit: edit.body, kept: kept && { status: kept.status, notes: kept.notes, billLineId: kept.lines[0]?.billLineId }, l: { closed: l.shortClosed, note: l.shortCloseNoteId } }
    )
  }
  // …and is made again when the edit changes what it claims, saying so.
  {
    const s = await shortBill()
    const lines = await prisma.purchaseInvoiceLine.findMany({ where: { billId: s.billId } })
    const edit = await call('PATCH', `/purchase/bills/${s.billId}`, {
      lines: lines.map((l) => ({ itemId: l.itemId, grnLineId: l.grnLineId, qty: Number(l.qty), unitPrice: 99, gstRate: Number(l.gstRate) })),
    })
    const old = await prisma.purchaseNote.findUnique({ where: { id: s.note.id } })
    const fresh = await shortageNoteOf(s.billId)
    const l = await poLine(s.poLineId)
    check(
      'a bill edit that changes the rate remakes the note at the new rate, closes with it, and names both notes',
      okay(edit) && old === null && !!fresh && near(Number(fresh.lines[0].unitPrice), 99) && l.shortCloseNoteId === fresh.id && String(edit.body?.message ?? '').includes(s.note.noteNumber) && String(edit.body?.message ?? '').includes(fresh.noteNumber),
      { edit: edit.body, old: old?.status, fresh: fresh && { n: fresh.noteNumber, rate: fresh.lines[0]?.unitPrice }, l: l.shortCloseNoteId }
    )
  }

  // A posted note: the bill is cancelled and booked again, not edited.
  {
    const s = await shortBill()
    const gst = await call('PATCH', `/purchase/notes/${s.note.id}/gst-treatment`, { gstTreatment: 'ITC_REVERSAL_ONLY' })
    const post = await call('POST', `/purchase/notes/${s.note.id}/post`, {})
    check('setup: shortage note posted', okay(gst) && okay(post), { gst: gst.body, post: post.body })
    const edit = await call('PATCH', `/purchase/bills/${s.billId}`, { notes: 'ZZTEST corrected' })
    check('posted note: bill edit refused BILL_HAS_NOTES', edit.status === 409 && edit.body?.code === 'BILL_HAS_NOTES' && /book it again/.test(edit.body?.message ?? ''), edit)

    const del = await call('DELETE', `/purchase/bills/${s.billId}`, { reason: 'ZZTEST wrong bill' })
    const l = await poLine(s.poLineId)
    check('bill delete (admin) cancels the posted note and reopens the line', okay(del) && !l.shortClosed && near(Number(l.pendingQty), 20), { del: del.body, l })
  }

  // Another note on the bill still blocks cancelling it.
  {
    const s = await shortBill({ rate: 110, rateAction: 'DEBIT_NOTE' })
    const bc = await call('PATCH', `/purchase/bills/${s.billId}/cancel`, { reason: 'Wrong bill' })
    check('another note on the bill still blocks cancel (BILL_HAS_NOTES)', bc.status === 409 && bc.body?.code === 'BILL_HAS_NOTES', bc)
  }
}

/** A correction of a receipt with the same lines and a new vehicle number; `qty` overrides each line's received. */
async function correctGrn(grnId: string, poId: string, qty?: number) {
  const ls = await grnLines(grnId)
  return call('PATCH', `/purchase/grn/${grnId}`, {
    challanNo: `ZZ-${stamp}-${Math.random().toString(36).slice(2, 7)}`,
    challanDate: today,
    vehicleNo: 'MH01ZZ1234',
    editReason: 'ZZTEST vehicle number',
    lines: ls.map((l) => ({ poLineId: l.poLineId, warehouseId: l.warehouseId, receivedQty: qty ?? Number(l.receivedQty), inStockUnit: true })),
    ...(qty ? { overReceiptReason: 'ZZTEST recount' } : {}),
  })
}

async function receivingSection() {
  await loginAs('Store Manager')
  await loginAs('Other')
  const reason = 'Supplier has closed this lot'

  // Close the rest while receiving.
  {
    const o = await makeOrder([{ qty: 1000, rate: 100 }])
    const g = await asUser('Store Manager', () => receive(o.poId, [{ poLineId: o.lineIds[0], qty: 980 }], { closeRest: [o.lineIds[0]], closeRestReason: reason }))
    const l = await poLine(o.lineIds[0])
    const po = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: o.poId } })
    check('Store Manager receives 980 with closeRest → line closed, linked, PO COMPLETED', okay(g) && l.shortClosed && l.shortCloseGrnId === g.body?.data?.id && po.status === 'COMPLETED', { g: g.body, l, status: po.status })

    const fixed = await correctGrn(g.body.data.id, o.poId)
    check('correcting a GRN on a line it closed itself is allowed', okay(fixed), fixed.body)

    const cancel = await call('PATCH', `/purchase/grn/${g.body.data.id}/cancel`, { reason: 'ZZTEST wrong receipt' })
    const after = await poLine(o.lineIds[0])
    check('cancel that GRN → line reopens, pending 1,000', okay(cancel) && !after.shortClosed && after.shortCloseGrnId === null && near(Number(after.pendingQty), 1000), { cancel: cancel.body, after })
  }
  {
    const o = await makeOrder([{ qty: 1000, rate: 100 }])
    const g = await asUser('Store Manager', () => receive(o.poId, [{ poLineId: o.lineIds[0], qty: 980 }], { closeRest: [o.lineIds[0]], closeRestReason: reason }))
    const del = await call('DELETE', `/purchase/grn/${g.body?.data?.id}`)
    const after = await poLine(o.lineIds[0])
    check('delete that GRN → line reopens', okay(del) && !after.shortClosed && near(Number(after.pendingQty), 1000), { del: del.body, after })
  }
  {
    const o = await makeOrder([{ qty: 1000, rate: 100 }])
    const byOther = await asUser('Other', () => receive(o.poId, [{ poLineId: o.lineIds[0], qty: 980 }], { closeRest: [o.lineIds[0]], closeRestReason: reason }))
    check('Other role with closeRest → 403 CLOSE_SHORT_ROLE', byOther.status === 403 && byOther.body?.code === 'CLOSE_SHORT_ROLE', byOther)
    const o2 = await makeOrder([{ qty: 1000, rate: 100 }])
    const noReason = await asUser('Store Manager', () => receive(o2.poId, [{ poLineId: o2.lineIds[0], qty: 980 }], { closeRest: [o2.lineIds[0]], closeRestReason: '   ' }))
    check('closing the balance with a blank reason → 400 asking for the reason', noReason.status === 400 && /reason for closing/i.test(JSON.stringify(noReason.body)), noReason)
    // Required, but any length (owner, 9 Dec 2026).
    const short = await asUser('Store Manager', () => receive(o2.poId, [{ poLineId: o2.lineIds[0], qty: 980 }], { closeRest: [o2.lineIds[0]], closeRestReason: 'x' }))
    check('closing the balance with a one-letter reason is accepted', okay(short) && (await poLine(o2.lineIds[0])).shortClosed, short.body?.code ?? short.body?.message)
    const o3 = await makeOrder([{ qty: 1000, rate: 100 }])
    await receive(o3.poId, [{ poLineId: o3.lineIds[0], qty: 980 }])
    const lineClose = await asUser('Store Manager', () => call('PATCH', `/purchase/orders/${o3.poId}/lines/${o3.lineIds[0]}/short-close`, { reason: 'ok' }))
    check('close short with a two-letter reason is accepted', okay(lineClose), lineClose.body?.code ?? lineClose.body?.message)
  }
  {
    const o = await makeOrder([{ qty: 50, rate: 10 }, { qty: 1000, rate: 100 }])
    const g = await asUser('Store Manager', () =>
      receive(o.poId, [{ poLineId: o.lineIds[0], qty: 50 }, { poLineId: o.lineIds[1], qty: 980 }], { closeRest: o.lineIds, closeRestReason: reason })
    )
    const [full, short] = [await poLine(o.lineIds[0]), await poLine(o.lineIds[1])]
    check('closeRest on a line received in full → skipped, no error', okay(g) && !full.shortClosed && short.shortClosed, { g: g.body?.code, full: full.shortClosed, short: short.shortClosed })
  }

  // A receipt behind a bill that claims more than it.
  {
    const s = await shortBill()
    const fixed = await correctGrn(s.gl.grnId, s.o.poId)
    check('980 received, 1,000 billed with a live note: vehicle number correction allowed', okay(fixed), fixed.body)

    const view = await call('GET', `/purchase/orders/${s.o.poId}?view=receiving`)
    const claims = view.body?.data?.lines?.[0]?.shortClaims
    check('receiving view shows shortClaims for a line with a live note', Array.isArray(claims) && claims.length === 1 && claims[0].noteNumber === s.note.noteNumber && near(claims[0].qty, 20), claims)

    const recount = await correctGrn(s.gl.grnId, s.o.poId, 1000)
    check('correction up to 1,000 saves and names the note', okay(recount) && String(recount.body?.message ?? '').includes(s.note.noteNumber), recount.body)
  }

  // "Why more than ordered" is optional (owner, 9 Dec 2026), however far over.
  {
    const o = await makeOrder([{ qty: 1000, rate: 100 }])
    const g = await receive(o.poId, [{ poLineId: o.lineIds[0], qty: 1522 }])
    check('a receipt 52% over the order saves without "Why more than ordered"', okay(g), g.body?.code ?? g.body?.message)
  }

  // Late goods: reopen, receive the 20, then the note can go.
  {
    const s = await shortBill()
    const reopen = await asUser('Store Manager', () => call('PATCH', `/purchase/orders/${s.o.poId}/lines/${s.poLineId}/reopen`, {}))
    check('reopen of a note-closed line names the note', okay(reopen) && String(reopen.body?.message ?? '').includes(s.note.noteNumber), reopen.body)
    const late = await receive(s.o.poId, [{ poLineId: s.poLineId, qty: 20 }])
    const cancel = await call('POST', `/purchase/notes/${s.note.id}/cancel`, { reason: 'Goods came' })
    check('late goods: reopen, receive 20, note cancel now allowed', okay(late) && okay(cancel), { late: late.body?.code, cancel: cancel.body })
  }
}

/** Findings of the whole-branch review (9 Dec 2026). */
async function reviewSection() {
  await loginAs('Store Manager')

  // #1: late goods, note cancelled, the late receipt can't be billed again.
  {
    const s = await shortBill()
    await asUser('Store Manager', () => call('PATCH', `/purchase/orders/${s.o.poId}/lines/${s.poLineId}/reopen`, {}))
    const late = await firstGrnLine(await receive(s.o.poId, [{ poLineId: s.poLineId, qty: 20 }]))
    const cancel = await call('POST', `/purchase/notes/${s.note.id}/cancel`, { reason: 'Goods came' })
    const again = await bill([{ itemId: s.o.itemIds[0], grnLineId: late.id, qty: 20, unitPrice: 100 }])
    check('late goods, note cancelled: billing the late receipt again is refused', okay(cancel) && again.status === 409 && again.body?.code === 'BILLED_MORE_THAN_ORDERED_AND_RECEIVED', { cancel: cancel.body?.code, again: again.body })
  }

  // #2: the over-billing bill comes first, an exact one finishes the order.
  {
    const o = await makeOrder([{ qty: 1000, rate: 100 }])
    const g1 = await firstGrnLine(await receive(o.poId, [{ poLineId: o.lineIds[0], qty: 500 }]))
    const b1 = await bill([{ itemId: o.itemIds[0], grnLineId: g1.id, qty: 520, unitPrice: 100 }])
    const n1 = okay(b1) ? await shortageNoteOf(b1.body.data.id) : null
    const g2 = await firstGrnLine(await receive(o.poId, [{ poLineId: o.lineIds[0], qty: 480 }]))
    const b2 = await bill([{ itemId: o.itemIds[0], grnLineId: g2.id, qty: 480, unitPrice: 100 }])
    const l = await poLine(o.lineIds[0])
    check('over-billing bill first, exact bill second: the line closes, linked to the first note', okay(b2) && !!n1 && l.shortClosed && l.shortCloseNoteId === n1.id && !(await shortageNoteOf(b2.body.data.id)), { b2: b2.body?.code, n1: n1?.noteNumber, l: { c: l.shortClosed, n: l.shortCloseNoteId } })
  }

  // #3: two bills each over by 10; claims are netted, and cancelling a bill re-checks the close.
  const twoOver = async () => {
    const o = await makeOrder([{ qty: 1000, rate: 100 }])
    const g1 = await firstGrnLine(await receive(o.poId, [{ poLineId: o.lineIds[0], qty: 490 }]))
    const b1 = await bill([{ itemId: o.itemIds[0], grnLineId: g1.id, qty: 500, unitPrice: 100 }])
    const g2 = await firstGrnLine(await receive(o.poId, [{ poLineId: o.lineIds[0], qty: 490 }]))
    const b2 = await bill([{ itemId: o.itemIds[0], grnLineId: g2.id, qty: 500, unitPrice: 100 }])
    return { o, b1: b1.body.data.id as string, b2: b2.body.data.id as string, n1: (await shortageNoteOf(b1.body.data.id))!, n2: (await shortageNoteOf(b2.body.data.id))! }
  }
  {
    const t = await twoOver()
    await asUser('Store Manager', () => call('PATCH', `/purchase/orders/${t.o.poId}/lines/${t.o.lineIds[0]}/reopen`, {}))
    await receive(t.o.poId, [{ poLineId: t.o.lineIds[0], qty: 10 }])
    const c1 = await call('POST', `/purchase/notes/${t.n1.id}/cancel`, { reason: 'Goods came' })
    const c2 = await call('POST', `/purchase/notes/${t.n2.id}/cancel`, { reason: 'Goods came' })
    check('two notes of 10 and 10 late goods: one can be cancelled, the other is still needed', okay(c1) && c2.status === 409 && c2.body?.code === 'NOTE_STILL_NEEDED', { c1: c1.body?.code, c2: c2.body?.code })
  }
  {
    const t = await twoOver()
    const closedBy = (await poLine(t.o.lineIds[0])).shortCloseNoteId
    const bc = await call('PATCH', `/purchase/bills/${t.b1}/cancel`, { reason: 'Wrong bill' })
    const l = await poLine(t.o.lineIds[0])
    check("cancelling bill 1 reopens a line bill 2's note closed, now the bills don't cover the order", closedBy === t.n2.id && okay(bc) && !l.shortClosed, { closedBy, n2: t.n2.id, bc: bc.body?.code, l: l.shortClosed })
  }

  // #6: measured on the order line — a bill split +20 / −20 across two receipts claims nothing.
  {
    const o = await makeOrder([{ qty: 1000, rate: 100 }])
    const g1 = await firstGrnLine(await receive(o.poId, [{ poLineId: o.lineIds[0], qty: 500 }]))
    const g2 = await firstGrnLine(await receive(o.poId, [{ poLineId: o.lineIds[0], qty: 480 }]))
    const b = await bill([
      { itemId: o.itemIds[0], grnLineId: g1.id, qty: 480, unitPrice: 100 },
      { itemId: o.itemIds[0], grnLineId: g2.id, qty: 500, unitPrice: 100 },
    ])
    check('a bill split +20 / −20 across two receipts raises no note', okay(b) && !(await shortageNoteOf(b.body.data.id)), b.body?.code ?? b.body?.message)
  }
}

/** The GRN No and Lot No shown before saving are the ones saving gives (owner, 9 Dec 2026). */
async function numbersSection() {
  const o = await makeOrder([{ qty: 1000, rate: 100 }, { qty: 50, rate: 10 }])
  const ask = () => call('GET', `/purchase/grn/next-numbers?poId=${o.poId}&date=${today}`)
  const first = await ask()
  const again = await ask()
  check('next numbers: a GRN No and a receipt lot', okay(first) && /^GRN-\d{4}-\d{4}$/.test(first.body?.data?.grnNumber ?? '') && /^P\d{3,}-G\d{3,}-L\d{3,}-\d{2}-\d{2}$/.test(first.body?.data?.receiptLot ?? ''), first.body)
  check('asking twice uses no number up', okay(again) && again.body?.data?.grnNumber === first.body?.data?.grnNumber && again.body?.data?.receiptLot === first.body?.data?.receiptLot, { first: first.body?.data, again: again.body?.data })
  const g = await receive(o.poId, [{ poLineId: o.lineIds[0], qty: 980 }, { poLineId: o.lineIds[1], qty: 50 }])
  const saved = await prisma.gRN.findUnique({ where: { id: g.body?.data?.id ?? '' }, include: { lines: { orderBy: { id: 'asc' } } } })
  const lot = first.body?.data?.receiptLot as string
  const material = (n: number) => lot.replace(/^(.*-L\d+)(-\d{2}-\d{2})$/, (_, a, b) => `${a}-${String(n).padStart(2, '0')}${b}`)
  const lots = new Set(saved?.lines.map((l) => l.batchNumber))
  check('saving gives the GRN No and lots that were shown', saved?.grnNumber === first.body?.data?.grnNumber && saved?.lotNo === lot && lots.has(material(1)) && lots.has(material(2)), { shown: first.body?.data, saved: saved && { grn: saved.grnNumber, lot: saved.lotNo, lines: [...lots] } })
}

/** Goods Receipt History: lines, receipts, lots, who did what (owner, 9 Dec 2026). */
async function historySection() {
  await loginAs('Store Manager')
  const history = async (poId: string) => (await call('GET', `/purchase/orders/${poId}/history`)).body?.data
  const smLogin = async () => (await prisma.user.findFirst({ where: { name: { startsWith: `ZZTEST Store Manager ${stamp}` } }, select: { email: true } }))?.email

  // 980 received, the rest closed by the Store Manager.
  {
    const o = await makeOrder([{ qty: 1000, rate: 100 }])
    const g = await receive(o.poId, [{ poLineId: o.lineIds[0], qty: 980 }])
    await asUser('Store Manager', () => call('PATCH', `/purchase/orders/${o.poId}/short-close`, { reason: 'supplier has no more stock' }))
    const h = await history(o.poId)
    const line = h?.lines?.[0]
    const login = await smLogin()
    check('history: a closed line reads Closed short 20, still due 0, with who, when and why',
      line?.status === 'CLOSED_SHORT' && near(line.closedShort, 20) && near(line.stillDue, 0) && line.closedBy?.login === login && line.closeReason === 'supplier has no more stock' && !!line.closedAt,
      line)
    check('history: totals add up (ordered 1,000 · received 980 · closed 20 · due 0 · 1 delivery · 1 lot)',
      near(h?.totals?.ordered, 1000) && near(h?.totals?.received, 980) && near(h?.totals?.closedShort, 20) && near(h?.totals?.stillDue, 0) && h?.totals?.deliveries === 1 && h?.totals?.lots === 1,
      h?.totals)
    const r = h?.receipts?.[0]
    check('history: the receipt with its lot, store, QC, bill and who booked it (login ID)',
      r?.grnNumber === g.body?.data?.grnNumber && !!r?.lines?.[0]?.lot && r?.lines?.[0]?.store === 'Store' && near(r?.lines?.[0]?.received, 980) && r?.qc === 'PENDING' && Array.isArray(r?.bills) && !!r?.createdBy?.login && !!r?.createdAt,
      r)
    const whats = (h?.activity ?? []).map((a: any) => a.what)
    const closed = (h?.activity ?? []).find((a: any) => /^Balance closed/.test(a.what))
    check('history: activity has order created, goods received, balance closed (by the Store Manager, with the reason)',
      whats.some((w: string) => w === 'Order created') && whats.some((w: string) => /^Goods received/.test(w)) && closed?.by?.login === login && closed?.details === 'supplier has no more stock',
      h?.activity)
    check('history: activity is newest first', (h?.activity ?? []).every((a: any, i: number, all: any[]) => i === 0 || new Date(all[i - 1].at) >= new Date(a.at)), (h?.activity ?? []).map((a: any) => a.at))
  }

  // A bill over what arrived: its bill, its shortage note and the close that came with it.
  {
    const s = await shortBill()
    const h = await history(s.o.poId)
    const whats = (h?.activity ?? []).map((a: any) => `${a.what} | ${a.document}`)
    const bill = await prisma.purchaseInvoice.findUniqueOrThrow({ where: { id: s.billId } })
    check('history: bill booked, shortage note raised and the balance it closed are all in the activity',
      whats.some((w: string) => w.startsWith('Bill booked') && w.includes(bill.billNumber)) && whats.some((w: string) => w.startsWith('Debit note raised') && w.includes(s.note.noteNumber)) && whats.some((w: string) => w.startsWith('Balance closed')),
      whats)
    check('history: the closed line names the note that closed it', h?.lines?.[0]?.closedVia === s.note.noteNumber, h?.lines?.[0])
    check('history: the receipt lists its bill', (h?.receipts?.[0]?.bills ?? []).some((b: any) => b.billNumber === bill.billNumber), h?.receipts?.[0]?.bills)
  }

  // Cancelled receipt and a reopened line.
  {
    const o = await makeOrder([{ qty: 1000, rate: 100 }])
    const g = await receive(o.poId, [{ poLineId: o.lineIds[0], qty: 500 }])
    await asUser('Store Manager', () => call('PATCH', `/purchase/orders/${o.poId}/lines/${o.lineIds[0]}/short-close`, { reason: 'wait' }))
    await asUser('Store Manager', () => call('PATCH', `/purchase/orders/${o.poId}/lines/${o.lineIds[0]}/reopen`, {}))
    await call('PATCH', `/purchase/grn/${g.body.data.id}/cancel`, { reason: 'ZZTEST wrong receipt' })
    const h = await history(o.poId)
    const whats = (h?.activity ?? []).map((a: any) => a.what)
    check('history: a reopen and a cancelled receipt are in the activity', whats.includes('Line reopened') && whats.includes('Receipt cancelled'), whats)
    check('history: a cancelled receipt counts for nothing (received 0, due 1,000)', near(h?.totals?.received, 0) && near(h?.totals?.stillDue, 1000) && h?.receipts?.[0]?.status === 'CANCELLED', h?.totals)
  }
}

/** A reason per over-received line (owner, 9 Dec 2026). */
async function overSection() {
  const o = await makeOrder([{ qty: 50, rate: 100 }, { qty: 50, rate: 100 }, { qty: 50, rate: 100 }])
  const g = await call('POST', '/purchase/grn', {
    poId: o.poId,
    challanNo: `ZZ-${stamp}-over-${Math.random().toString(36).slice(2, 7)}`,
    challanDate: today,
    lines: [
      { poLineId: o.lineIds[0], warehouseId: ctx.storeId, receivedQty: 100, overReason: 'supplier sent the full roll' },
      { poLineId: o.lineIds[1], warehouseId: ctx.storeId, receivedQty: 65 },
      { poLineId: o.lineIds[2], warehouseId: ctx.storeId, receivedQty: 50 },
    ],
  })
  const reasonOf = async (grnId: string, poLineId: string) =>
    (await prisma.gRNLine.findFirst({ where: { grnId, poLineId }, select: { overReceiptReason: true } }))?.overReceiptReason ?? null
  check('each over line keeps its own reason (one with, one without, the exact line none)',
    okay(g) && (await reasonOf(g.body.data.id, o.lineIds[0])) === 'supplier sent the full roll' && (await reasonOf(g.body.data.id, o.lineIds[1])) === null && (await reasonOf(g.body.data.id, o.lineIds[2])) === null,
    g.body?.code ?? g.body?.message)

  const lines = await grnLines(g.body.data.id)
  const fixed = await call('PATCH', `/purchase/grn/${g.body.data.id}`, {
    challanNo: `ZZ-${stamp}-over-${Math.random().toString(36).slice(2, 7)}`,
    challanDate: today,
    editReason: 'ZZTEST reasons',
    lines: lines.map((l) => ({
      poLineId: l.poLineId,
      warehouseId: l.warehouseId,
      receivedQty: Number(l.receivedQty),
      inStockUnit: true,
      overReason: l.poLineId === o.lineIds[1] ? 'extra given free' : (l.overReceiptReason ?? undefined),
    })),
  })
  check('correcting the receipt saves a line reason and keeps the others',
    okay(fixed) && (await reasonOf(g.body.data.id, o.lineIds[1])) === 'extra given free' && (await reasonOf(g.body.data.id, o.lineIds[0])) === 'supplier sent the full roll',
    fixed.body?.code ?? fixed.body?.message)

  const h = (await call('GET', `/purchase/orders/${o.poId}/history`)).body?.data
  const rl = h?.receipts?.[0]?.lines ?? []
  check('the history shows each line its reason', rl.some((l: any) => l.extraReason === 'supplier sent the full roll') && rl.some((l: any) => l.extraReason === 'extra given free'), rl)
}

// ── rates: only an Admin or Super Admin bills a receipt line at another rate (owner, 12 Dec 2026) ──

async function ratesSection() {
  console.log('\n── rates')
  await loginAs('Other')
  const o = await makeOrder([{ qty: 10, rate: 100 }])
  const g = await receive(o.poId, [{ poLineId: o.lineIds[0], qty: 10 }])
  const gl = (await grnLines(g.body.data.id))[0]
  const changed = await asUser('Other', () =>
    bill([{ itemId: o.itemIds[0], grnLineId: gl.id, qty: 10, unitPrice: 90, rateAction: 'ACCEPT' }], { rateVarianceReason: 'ZZTEST supplier price' }),
  )
  check('a non-admin cannot bill a receipt line at another rate', changed.status === 403 && changed.body?.code === 'RATE_LOCKED', changed.body)
  const atOrder = await asUser('Other', () => bill([{ itemId: o.itemIds[0], grnLineId: gl.id, qty: 10, unitPrice: 100 }]))
  check("…but can bill it at the order's rate", okay(atOrder), atOrder.body)

  const o2 = await makeOrder([{ qty: 10, rate: 100 }])
  const g2 = await receive(o2.poId, [{ poLineId: o2.lineIds[0], qty: 10 }])
  const gl2 = (await grnLines(g2.body.data.id))[0]
  const byAdmin = await bill([{ itemId: o2.itemIds[0], grnLineId: gl2.id, qty: 10, unitPrice: 90, rateAction: 'ACCEPT' }], { rateVarianceReason: 'ZZTEST supplier price' })
  check('an Admin can bill it at another rate', okay(byAdmin), byAdmin.body)
  if (!okay(byAdmin)) return
  const id = byAdmin.body.data.id as string
  const keep = await asUser('Other', () => call('PATCH', `/purchase/bills/${id}`, { notes: 'ZZTEST kept the rate' }))
  check("a non-admin's correction that keeps that line's rate is allowed", okay(keep), keep.body)
  const change = await asUser('Other', () =>
    call('PATCH', `/purchase/bills/${id}`, { lines: [{ itemId: o2.itemIds[0], grnLineId: gl2.id, qty: 10, unitPrice: 80, gstRate: 5 }] }),
  )
  check('…one that changes it is refused', change.status === 403 && change.body?.code === 'RATE_LOCKED', change.body)
}

async function main() {
  const email = process.env.E2E_EMAIL
  const password = process.env.E2E_PASSWORD
  if (!email || !password) { console.error('Set E2E_EMAIL and E2E_PASSWORD.'); process.exitCode = 2; return }
  const [{ current_database: dbName }] = await prisma.$queryRaw<{ current_database: string }[]>`select current_database()`
  if (dbName !== 'lderp_register') { console.error(`Refusing to run: ${dbName} is not lderp_register.`); process.exitCode = 2; return }
  // Every write goes through the API (users, roles, orders…): it must be this computer's test API.
  if (!['localhost', '127.0.0.1'].includes(new URL(API).hostname)) { console.error(`Refusing to run: ${API} is not a local test API.`); process.exitCode = 2; return }
  tokens.set('Admin', await login(email, password))
  if (!tokens.get('Admin')) throw new Error('login failed')
  await setup()

  if (runs('schema')) await schemaSection()
  if (runs('roles')) await rolesSection()
  if (runs('bill')) await billSection()
  if (runs('note')) await noteSection()
  if (runs('receiving')) await receivingSection()
  if (runs('review')) await reviewSection()
  if (runs('numbers')) await numbersSection()
  if (runs('history')) await historySection()
  if (runs('over')) await overSection()
  if (runs('rates')) await ratesSection()

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1 })
  .finally(() => prisma.$disconnect())

// Used by later sections.
void [near, poLine, grnLines, makeOrder, receive, bill, loginAs]
