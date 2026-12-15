/**
 * Proves the purchase reports' figures against a known set of documents (owner, 14 Dec 2026: "all data
 * calculated with accuracy, no mistake allowed"). Against a running API and the private test copy
 * `lderp_register` only. Each run makes its own ZZTEST items, orders, receipts, bills and a payment,
 * then reads every purchase report for them and compares each figure with the one worked out by hand.
 * From apps/api:
 *
 *   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_register?schema=ld_erp" \
 *   E2E_EMAIL=... E2E_PASSWORD=... E2E_API=http://localhost:5108/api \
 *   npx tsx ../../tools/check-purchase-reports.ts [--dump]
 *
 * The documents (rates and GST as on the orders):
 *   PO1: I1 100 mtr @ ₹100, 5% · I2 50 mtr @ ₹20, 12%        PO2: I3 40 mtr @ ₹50, 5%
 *   G1 (Book GRN, PO1 + PO2): I1 60 · I2 50 · I3 40           G2 (Receive goods, PO1): I1 30, the rest (10) closed short
 *   B1 (bill on G1, across both POs): taxable 9,000 · GST 520 · total 9,520
 *   B2 (bill on G2): taxable 3,000 · GST 150 · total 3,150      P1: ₹5,000 paid on B1
 */
import { writeFileSync } from 'node:fs'
import { prisma } from '../packages/database/src/index'

const API = (process.env.E2E_API || 'http://localhost:5108/api').replace(/\/+$/, '')
const DUMP = process.argv.includes('--dump')
let pass = 0, fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 700)}` : ''}`)
}
type Res = { status: number; body: any }
let token = ''
async function call(method: string, path: string, body?: unknown): Promise<Res> {
  const r = await fetch(`${API}${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) })
  let j: any = null
  try { j = await r.json() } catch {}
  return { status: r.status, body: j }
}
const okay = (r: Res) => r.status >= 200 && r.status < 300
const must = (r: Res, what: string) => { if (!okay(r)) throw new Error(`${what}: ${r.status} ${JSON.stringify(r.body).slice(0, 400)}`); return r.body.data }
const stamp = Date.now().toString().slice(-6)
const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
const near = (a: unknown, b: number, eps = 0.005) => Math.abs(Number(a) - b) <= eps
const LABEL = `ZZTEST Rep ${stamp}`

async function main() {
  const db = (process.env.DATABASE_URL ?? '')
  if (!/localhost:5433\/lderp_register/.test(db)) throw new Error('Refusing: this check runs on the private test copy lderp_register only.')
  const login = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) })
  token = ((await login.json()) as any).accessToken

  // ── the documents ──
  const units = must(await call('GET', '/masters/uoms?limit=100'), 'uoms') as Array<{ id: string; symbol: string }>
  const mtr = units.find((u) => u.symbol === 'mtr')!.id
  const cats = must(await call('GET', '/masters/item-categories?limit=300'), 'categories') as Array<{ id: string; name: string; parentId: string | null; itemGroup?: string; isActive?: boolean }>
  const fabric = cats.find((c) => c.parentId && c.isActive !== false && (c.itemGroup ?? 'RAW_MATERIALS') === 'RAW_MATERIALS' && /fabric/i.test(c.name))!
  const store = (must(await call('GET', '/masters/warehouses?limit=50'), 'stores') as Array<{ id: string; name: string }>).find((w) => w.name === 'Store')!
  const supplierId = (must(await call('GET', '/masters/suppliers?limit=5'), 'suppliers') as Array<{ id: string }>)[0].id
  const supplier = must(await call('GET', `/masters/suppliers/${supplierId}`), 'supplier') as { name: string; gstin?: string | null }
  const item = async (n: number) => must(await call('POST', '/masters/items', { name: `${LABEL}-${n}`, type: 'RAW_MATERIAL', categoryId: fabric.id, uomId: mtr }), 'item').id as string
  const I1 = await item(1), I2 = await item(2), I3 = await item(3)
  const order = async (lines: Array<{ itemId: string; qty: number; unitRate: number; gstRate: number }>) => {
    const po = must(await call('POST', '/purchase/orders', { supplierId, deliveryWarehouseId: store.id, poDate: today, lines }), 'order')
    must(await call('PATCH', `/purchase/orders/${po.id}/send`), 'send')
    return po as { id: string; poNumber: string; lines: Array<{ id: string; itemId: string }> }
  }
  const PO1 = await order([{ itemId: I1, qty: 100, unitRate: 100, gstRate: 5 }, { itemId: I2, qty: 50, unitRate: 20, gstRate: 12 }])
  const PO2 = await order([{ itemId: I3, qty: 40, unitRate: 50, gstRate: 5 }])
  const lineOf = (po: typeof PO1, itemId: string) => po.lines.find((l) => l.itemId === itemId)!.id
  const G1 = must(await call('POST', '/purchase/grn', {
    poIds: [PO1.id, PO2.id], challanNo: `ZZRP-${stamp}-1`, challanDate: today,
    lines: [
      { poLineId: lineOf(PO1, I1), warehouseId: store.id, receivedQty: 60 },
      { poLineId: lineOf(PO1, I2), warehouseId: store.id, receivedQty: 50 },
      { poLineId: lineOf(PO2, I3), warehouseId: store.id, receivedQty: 40 },
    ],
  }), 'G1') as { id: string; grnNumber: string }
  const G2 = must(await call('POST', '/purchase/grn', {
    poId: PO1.id, challanNo: `ZZRP-${stamp}-2`, challanDate: today,
    lines: [{ poLineId: lineOf(PO1, I1), warehouseId: store.id, receivedQty: 30 }],
    closeRest: [lineOf(PO1, I1)], closeRestReason: 'ZZTEST balance not coming',
  }), 'G2') as { id: string; grnNumber: string }
  const gl = async (grnId: string) => prisma.gRNLine.findMany({ where: { grnId }, select: { id: true, itemId: true } })
  const g1 = await gl(G1.id), g2 = await gl(G2.id)
  const at = (lines: Array<{ id: string; itemId: string }>, itemId: string) => lines.find((l) => l.itemId === itemId)!.id
  const B1 = must(await call('POST', '/purchase/bills', {
    supplierId, supplierInvoiceNo: `ZZRP-INV-${stamp}-1`, supplierInvoiceDate: today,
    lines: [
      { itemId: I1, grnLineId: at(g1, I1), qty: 60, unitPrice: 100, gstRate: 5 },
      { itemId: I2, grnLineId: at(g1, I2), qty: 50, unitPrice: 20, gstRate: 12 },
      { itemId: I3, grnLineId: at(g1, I3), qty: 40, unitPrice: 50, gstRate: 5 },
    ],
  }), 'B1')
  const B2 = must(await call('POST', '/purchase/bills', {
    supplierId, supplierInvoiceNo: `ZZRP-INV-${stamp}-2`, supplierInvoiceDate: today,
    lines: [{ itemId: I1, grnLineId: at(g2, I1), qty: 30, unitPrice: 100, gstRate: 5 }],
  }), 'B2')
  const bill1 = (B1.bill ?? B1) as { id: string; billNumber: string; totalAmount?: unknown; cgst: unknown; sgst: unknown; igst: unknown }
  const bill2 = (B2.bill ?? B2) as typeof bill1
  must(await call('POST', '/purchase/payments', { billId: bill1.id, amount: 5000, mode: 'CASH', paymentDate: today }), 'payment')
  const intra = Number(bill1.cgst) > 0
  console.log(`documents: ${PO1.poNumber}, ${PO2.poNumber} · ${G1.grnNumber} (both POs), ${G2.grnNumber} · ${bill1.billNumber}, ${bill2.billNumber} · tax ${intra ? 'CGST+SGST' : 'IGST'}`)

  // ── the reports ──
  const run = async (id: string, extra: Record<string, string> = {}) => {
    const qs = new URLSearchParams({ from: today, to: today, supplierId, ...extra }).toString()
    const r = must(await call('GET', `/reports/${id}/run?${qs}`), `report ${id}`)
    const mine = (r.rows as Array<Record<string, unknown>>).filter((row) => Object.values(row).some((v) => typeof v === 'string' && v.includes(LABEL)) || [PO1.poNumber, PO2.poNumber, G1.grnNumber, G2.grnNumber, bill1.billNumber, bill2.billNumber].some((n) => Object.values(row).some((v) => typeof v === 'string' && v.includes(n))))
    return { all: r, mine }
  }
  const dump: Record<string, unknown> = {}
  const itemOf = (row: Record<string, unknown>) => String(row.item ?? row.itemName ?? '').match(new RegExp(`${LABEL}-(\\d)`))?.[1]
  const split = (gst: number) => (intra ? { cgst: gst / 2, sgst: gst / 2, igst: 0 } : { cgst: 0, sgst: 0, igst: gst })

  // Purchase Register: one row a bill line, each naming its own PO and GRN.
  {
    const { mine } = await run('purchase-register'); dump['purchase-register'] = mine
    const want: Record<string, { bill: string; po: string; grn: string; qty: number; rate: number; taxable: number; gst: number }> = {
      [`${bill1.billNumber}/1`]: { bill: bill1.billNumber, po: PO1.poNumber, grn: G1.grnNumber, qty: 60, rate: 100, taxable: 6000, gst: 300 },
      [`${bill1.billNumber}/2`]: { bill: bill1.billNumber, po: PO1.poNumber, grn: G1.grnNumber, qty: 50, rate: 20, taxable: 1000, gst: 120 },
      [`${bill1.billNumber}/3`]: { bill: bill1.billNumber, po: PO2.poNumber, grn: G1.grnNumber, qty: 40, rate: 50, taxable: 2000, gst: 100 },
      [`${bill2.billNumber}/1`]: { bill: bill2.billNumber, po: PO1.poNumber, grn: G2.grnNumber, qty: 30, rate: 100, taxable: 3000, gst: 150 },
    }
    check('Purchase Register: one row per bill line (4)', mine.length === 4, mine.length)
    for (const [k, w] of Object.entries(want)) {
      const row = mine.find((r) => r.billNumber === w.bill && itemOf(r) === k.split('/')[1])
      const s = split(w.gst)
      check(`Purchase Register ${k}: supplier, GSTIN, PO ${w.po}, GRN ${w.grn}`, !!row && row.supplier === supplier.name && (row.gstin ?? null) === (supplier.gstin ?? null) && String(row.poNumber ?? '').includes(w.po) && String(row.grnNumber ?? '').includes(w.grn), row && { supplier: row.supplier, gstin: row.gstin, po: row.poNumber, grn: row.grnNumber })
      check(`Purchase Register ${k}: qty ${w.qty}, rate ${w.rate}, taxable ${w.taxable}, GST ${w.gst} split right`, !!row && near(row.qty, w.qty) && near(row.rate, w.rate) && near(row.taxable, w.taxable) && near(row.gst, w.gst) && near(row.cgst, s.cgst) && near(row.sgst, s.sgst) && near(row.igst, s.igst), row && { qty: row.qty, rate: row.rate, taxable: row.taxable, gst: row.gst, cgst: row.cgst, sgst: row.sgst, igst: row.igst })
    }
    const sum = (k: string, bill: string) => mine.filter((r) => r.billNumber === bill).reduce((t, r) => t + Number(r[k] ?? 0), 0)
    check('Purchase Register: B1 adds up to 9,520 (bill total counted once across its lines)', near(sum('total', bill1.billNumber), 9520), sum('total', bill1.billNumber))
    check('Purchase Register: B1 paid 5,000, outstanding 4,520 (counted once)', near(sum('paid', bill1.billNumber), 5000) && near(sum('balance', bill1.billNumber), 4520), { paid: sum('paid', bill1.billNumber), balance: sum('balance', bill1.billNumber) })
    check('Purchase Register: B2 total 3,150, outstanding 3,150', near(sum('total', bill2.billNumber), 3150) && near(sum('balance', bill2.billNumber), 3150), { total: sum('total', bill2.billNumber), balance: sum('balance', bill2.billNumber) })
  }

  // Goods Receipt Register: one row a receipt line, the multi-PO receipt under its supplier with each line's own PO.
  {
    const { mine } = await run('goods-receipt-register'); dump['goods-receipt-register'] = mine
    const want = [
      { grn: G1.grnNumber, item: '1', po: PO1.poNumber, ordered: 100, received: 60, billed: 60 },
      { grn: G1.grnNumber, item: '2', po: PO1.poNumber, ordered: 50, received: 50, billed: 50 },
      { grn: G1.grnNumber, item: '3', po: PO2.poNumber, ordered: 40, received: 40, billed: 40 },
      { grn: G2.grnNumber, item: '1', po: PO1.poNumber, ordered: 100, received: 30, billed: 30 },
    ]
    check('Goods Receipt Register: one row per receipt line (4), the Book GRN included', mine.length === 4, mine.length)
    for (const w of want) {
      const row = mine.find((r) => r.grnNumber === w.grn && itemOf(r) === w.item)
      check(`Goods Receipt Register ${w.grn} item ${w.item}: supplier, PO ${w.po}, received ${w.received}, billed ${w.billed}, nothing unbilled`,
        !!row && row.supplier === supplier.name && String(row.poNumber ?? '').includes(w.po) && near(row.received, w.received) && near(row.billedQty, w.billed) && near(row.unbilledQty, 0) && near(row.unbilledValue, 0),
        row && { supplier: row.supplier, po: row.poNumber, ordered: row.ordered, received: row.received, billed: row.billedQty, unbilled: row.unbilledQty, value: row.unbilledValue })
    }
  }

  // Purchase Order Status: one row a PO line; I1 received 90 of 100, the 10 closed short, so nothing still due.
  {
    const { mine } = await run('purchase-order-status'); dump['purchase-order-status'] = mine
    const want = [
      { po: PO1.poNumber, item: '1', ordered: 100, received: 90, pending: 0, billed: 90, value: 10000, pendingValue: 0 },
      { po: PO1.poNumber, item: '2', ordered: 50, received: 50, pending: 0, billed: 50, value: 1000, pendingValue: 0 },
      { po: PO2.poNumber, item: '3', ordered: 40, received: 40, pending: 0, billed: 40, value: 2000, pendingValue: 0 },
    ]
    for (const w of want) {
      const row = mine.find((r) => r.poNumber === w.po && itemOf(r) === w.item)
      check(`Purchase Order Status ${w.po} item ${w.item}: ordered ${w.ordered}, received ${w.received}, still due ${w.pending}, billed ${w.billed}, value ${w.value}`,
        !!row && near(row.orderedQty, w.ordered) && near(row.receivedQty, w.received) && near(row.pendingQty, w.pending) && near(row.billedQty, w.billed) && near(row.lineValue, w.value) && near(row.pendingValue, w.pendingValue),
        row && { ordered: row.orderedQty, received: row.receivedQty, pending: row.pendingQty, billed: row.billedQty, value: row.lineValue, pendingValue: row.pendingValue, status: row.status })
    }
  }

  // Supplier Outstanding: B1 4,520 · B2 3,150.
  {
    const { mine } = await run('supplier-outstanding'); dump['supplier-outstanding'] = mine
    const b1 = mine.find((r) => r.billNumber === bill1.billNumber), b2 = mine.find((r) => r.billNumber === bill2.billNumber)
    check('Supplier Outstanding: B1 total 9,520, paid 5,000, outstanding 4,520', !!b1 && near(b1.total, 9520) && near(b1.paid, 5000) && near(b1.balance, 4520), b1)
    check('Supplier Outstanding: B2 total 3,150, paid 0, outstanding 3,150', !!b2 && near(b2.total, 3150) && near(b2.paid, 0) && near(b2.balance, 3150), b2)
  }

  // Purchases by Item: I1 90 mtr ₹9,000 · I2 50 mtr ₹1,000 · I3 40 mtr ₹2,000 (taxable, from the bills).
  {
    const { mine } = await run('purchases-by-item'); dump['purchases-by-item'] = mine
    for (const [n, qty, value] of [['1', 90, 9000], ['2', 50, 1000], ['3', 40, 2000]] as const) {
      const rows = mine.filter((r) => itemOf(r) === n)
      const q = rows.reduce((t, r) => t + Number(r.qty ?? r.quantity ?? 0), 0)
      const v = rows.reduce((t, r) => t + Number(r.taxable ?? r.value ?? r.amount ?? 0), 0)
      check(`Purchases by Item: item ${n} ${qty} mtr worth ₹${value}`, near(q, qty) && near(v, value), { rows: rows.length, q, v, keys: rows[0] && Object.keys(rows[0]) })
    }
  }

  // ── What the final audit found on the receipt side (14 Dec 2026) ──
  const grandQty = (r: any, key: string, unit = 'mtr') => {
    const g = r.register?.totals?.grand
    const u = (g?.byUnit?.[key] as Array<{ unit: string; value: number }> | undefined)?.find((x) => x.unit === unit)
    return u ? Number(u.value) : g?.sums?.[key] !== undefined ? Number(g.sums[key]) : 0
  }
  // A receipt cancelled and booked again: listed, but its quantity is not added twice.
  {
    const PO4 = await order([{ itemId: I3, qty: 10, unitRate: 50, gstRate: 5 }])
    const recv = (n: number) => call('POST', '/purchase/grn', { poId: PO4.id, challanNo: `ZZRP-${stamp}-${n}`, challanDate: today, lines: [{ poLineId: PO4.lines[0].id, warehouseId: store.id, receivedQty: 10 }] })
    const G3 = must(await recv(3), 'G3')
    must(await call('PATCH', `/purchase/grn/${G3.id}/cancel`, { reason: 'ZZTEST wrong challan' }), 'cancel G3')
    must(await recv(4), 'G4')
    const { all } = await run('goods-receipt-register', { q: PO4.poNumber })
    check('Goods Receipt Register: a cancelled receipt is not added to the totals (received 10, not 20)', near(grandQty(all, 'received'), 10), { received: grandQty(all, 'received'), rows: all.rows.length })
  }
  // A cancelled order adds nothing to the order value.
  {
    const PO5 = await order([{ itemId: I2, qty: 10, unitRate: 20, gstRate: 12 }])
    must(await call('PATCH', `/purchase/orders/${PO5.id}/cancel`, { reason: 'ZZTEST not needed' }), 'cancel PO5')
    const { all } = await run('purchase-order-status', { q: PO5.poNumber })
    const value = Number(all.register?.totals?.grand?.sums?.lineValue ?? 0)
    check('Purchase Order Status: a cancelled PO adds nothing to Order Value', near(value, 0), { value, rows: all.rows.length })
  }
  // The ordered quantity of a PO line is not added up once per delivery against it.
  {
    const { all } = await run('goods-receipt-register', { itemId: I1 })
    check('Goods Receipt Register: "Ordered" is not totalled across deliveries (it repeats the PO line)', grandQty(all, 'ordered') === 0 || near(grandQty(all, 'ordered'), 100), { ordered: grandQty(all, 'ordered') })
  }
  // The Item filter shows that item's lines only.
  {
    const { all } = await run('goods-receipt-register', { itemId: I2 })
    const others = (all.rows as Array<Record<string, unknown>>).filter((r) => !String(r.item ?? '').includes(`${LABEL}-2`))
    check('Goods Receipt Register: the Item filter shows only that item\'s lines', others.length === 0, { rows: all.rows.length, others: others.length })
  }
  // What was closed short shows on the order.
  {
    const { mine } = await run('purchase-order-status')
    const row = mine.find((r) => r.poNumber === PO1.poNumber && itemOf(r) === '1')
    check('Purchase Order Status: the 10 mtr closed short shows, with its reason', !!row && near(row.shortClosedQty, 10) && /balance not coming/.test(String(row.shortCloseReason ?? '')), row && { shortClosedQty: row.shortClosedQty, reason: row.shortCloseReason })
  }

  // GRN QC Register: rejects used after all are not owed back; a cancelled check adds nothing.
  {
    const receiveOne = async (qty: number, n: number) => {
      const po = await order([{ itemId: I3, qty, unitRate: 50, gstRate: 5 }])
      const g = must(await call('POST', '/purchase/grn', { poId: po.id, challanNo: `ZZRP-${stamp}-${n}`, challanDate: today, lines: [{ poLineId: po.lines[0].id, warehouseId: store.id, receivedQty: qty }] }), `G${n}`) as { id: string; grnNumber: string }
      return { g, line: (await gl(g.id))[0].id }
    }
    const A6 = await receiveOne(30, 6)
    const qc1 = must(await call('POST', '/purchase/qc', { grnId: A6.g.id, lines: [{ grnLineId: A6.line, rejectedQty: 10, reasonCode: 'QUALITY_REJECTION', reason: 'ZZTEST shade off' }] }), 'QC 1') as { id: string }
    must(await call('POST', `/purchase/qc/${qc1.id}/use`, { grnLineId: A6.line, qty: 10, reason: 'ZZTEST shade fine for this order after all' }), 'use after all')
    const qcRow = (await run('grn-qc-register', { q: A6.g.grnNumber })).all.rows.find((r: Record<string, unknown>) => r.grnNumber === A6.g.grnNumber)
    check('GRN QC Register: 10 mtr rejected, all used after all — nothing still to send back', !!qcRow && near(qcRow.rejected, 10) && near(qcRow.toReturn, 0) && near(qcRow.toReturnValue, 0), qcRow && { rejected: qcRow.rejected, toReturn: qcRow.toReturn, value: qcRow.toReturnValue })
    check('GRN QC Register: rejected value 10 mtr × ₹50 = ₹500', !!qcRow && near(qcRow.rejectedValue, 500), qcRow && { rejectedValue: qcRow.rejectedValue })

    const A7 = await receiveOne(20, 7)
    const qc2 = must(await call('POST', '/purchase/qc', { grnId: A7.g.id, lines: [{ grnLineId: A7.line, rejectedQty: 5, reasonCode: 'QUALITY_REJECTION', reason: 'ZZTEST holes' }] }), 'QC 2') as { id: string }
    must(await call('POST', `/purchase/qc/${qc2.id}/cancel`, { reason: 'ZZTEST checked the wrong roll' }), 'cancel QC 2')
    const { all } = await run('grn-qc-register', { q: A7.g.grnNumber })
    check('GRN QC Register: a cancelled check adds nothing to Rejected', near(grandQty(all, 'rejected'), 0), { rejected: grandQty(all, 'rejected'), rows: all.rows.length })
    // Goods Receipt Register: Rejected and the QC state come from the live checks.
    const grnRow = async (n: string) => ((await run('goods-receipt-register', { q: n })).all.rows as Array<Record<string, unknown>>).find((r) => r.grnNumber === n)
    const r6 = await grnRow(A6.g.grnNumber), r7 = await grnRow(A7.g.grnNumber)
    check('Goods Receipt Register: 10 of 30 mtr rejected on QC shows Rejected 10, QC "Part rejected"', !!r6 && near(r6.rejected, 10) && r6.qcState === 'Part rejected', r6 && { rejected: r6.rejected, qc: r6.qcState })
    check('Goods Receipt Register: a receipt whose check was cancelled reads "Not checked", nothing rejected', !!r7 && near(r7.rejected, 0) && r7.qcState === 'Not checked', r7 && { rejected: r7.rejected, qc: r7.qcState })
  }

  // ── What the final audit found on the money side (14 Dec 2026) ──
  // A bill part-paid with TDS kept back at payment: every row adds across (total − TDS − notes − paid = outstanding).
  {
    const PO6 = await order([{ itemId: I2, qty: 10, unitRate: 20, gstRate: 12 }])
    const G5 = must(await call('POST', '/purchase/grn', { poId: PO6.id, challanNo: `ZZRP-${stamp}-5`, challanDate: today, lines: [{ poLineId: PO6.lines[0].id, warehouseId: store.id, receivedQty: 10 }] }), 'G5')
    const g5 = await gl(G5.id)
    const B3 = must(await call('POST', '/purchase/bills', { supplierId, supplierInvoiceNo: `ZZRP-INV-${stamp}-3`, supplierInvoiceDate: today, lines: [{ itemId: I2, grnLineId: at(g5, I2), qty: 10, unitPrice: 20, gstRate: 12 }] }), 'B3')
    const bill3 = (B3.bill ?? B3) as { id: string; billNumber: string }
    const pay3 = must(await call('POST', '/purchase/payments', { billId: bill3.id, amount: 100, tdsAmount: 10, mode: 'CASH', paymentDate: today }), 'payment with TDS') as { paymentNumber: string }
    const across = (r: Record<string, unknown>) => Number(r.total ?? 0) - Number(r.tds ?? 0) - Number(r.adjusted ?? 0) - Number(r.paid ?? 0) - Number(r.balance ?? 0)
    const reg = (await run('purchase-register')).mine.find((r) => r.billNumber === bill3.billNumber && r.total !== undefined)
    check('Purchase Register: TDS kept back at payment shows, so the row adds across (224 = 10 TDS + 100 paid + 114 owed)', !!reg && near(across(reg), 0) && near(reg.balance, 114), reg && { total: reg.total, tds: reg.tds, paid: reg.paid, balance: reg.balance })
    const out = ((await run('supplier-outstanding')).all.rows as Array<Record<string, unknown>>).find((r) => r.billNumber === bill3.billNumber)
    // TDS Register: TDS at payment is deducted on the bill's taxable value that payment settled: 200 × 110/224 = 98.21.
    const tdsRow = ((await run('tds-register', { q: pay3.paymentNumber })).all.rows as Array<Record<string, unknown>>).find((r) => r.document === pay3.paymentNumber)
    check('TDS Register: TDS at payment is on the taxable value it settled (₹98.21 for ₹10), not cash plus GST (₹110)', !!tdsRow && near(tdsRow.amount, 98.21) && near(tdsRow.tds, 10), tdsRow && { amount: tdsRow.amount, rate: tdsRow.rate, tds: tdsRow.tds })
    check('Supplier Outstanding: the row adds across (TDS and notes shown beside Paid)', !!out && near(across(out), 0) && near(out.balance, 114), out && { total: out.total, tds: out.tds, adjusted: out.adjusted, paid: out.paid, balance: out.balance })
  }

  // Purchase Adjustment Register (notes): the screens' filters work, and its total nets the two directions.
  {
    const notesRun = (qs: string) => call('GET', `/reports/note-register/run?${qs}`)
    const debitScreen = await notesRun('type=OUR_DEBIT_NOTE,SUPPLIER_DEBIT_NOTE,OTHER&status=DRAFT,SUBMITTED,APPROVED,REJECTED')
    const waitingCard = await notesRun('type=OUR_DEBIT_NOTE,SUPPLIER_DEBIT_NOTE,OTHER&gstTreatment=NOT_REVIEWED&status=DRAFT,SUBMITTED,APPROVED,REJECTED,POSTED')
    check('Notes report: the Debit Notes screen\'s filters (kind and status lists, GST treatment) run', okay(debitScreen) && okay(waitingCard), { a: debitScreen.status, b: waitingCard.status, msg: debitScreen.body?.message?.slice(0, 120) })
    const bad = await notesRun('type=DEBIT')
    check('Notes report: an unknown filter value is refused in words (400), not a crash', bad.status === 400 && /Unknown document type/.test(String(bad.body?.message ?? '')), { status: bad.status, msg: bad.body?.message })
    // Our claim of ₹525 (5 mtr × ₹100 + 5%) takes off; the supplier's debit note of ₹210 adds on: ₹315 off, not ₹735.
    const b2Line = (await prisma.purchaseInvoiceLine.findFirst({ where: { billId: bill2.id }, select: { id: true } }))!.id
    const note = (body: Record<string, unknown>) => call('POST', '/purchase/notes', { supplierId, billId: bill2.id, noteDate: today, ...body })
    const claim = await note({ docType: 'OUR_DEBIT_NOTE', issuedBy: 'OUR_COMPANY', reason: 'DAMAGED_MATERIAL', lines: [{ itemId: I1, billLineId: b2Line, qty: 5, unitPrice: 100, gstRate: 5 }] })
    const theirs = await note({ docType: 'SUPPLIER_DEBIT_NOTE', issuedBy: 'SUPPLIER', reason: 'OTHER', reasonNote: 'ZZTEST freight under-billed', supplierDocNo: `ZZRP-SDN-${stamp}`, lines: [{ itemId: I1, billLineId: b2Line, qty: 1, unitPrice: 200, gstRate: 5 }] })
    const mineNotes = await notesRun(`q=${encodeURIComponent(bill2.billNumber)}`)
    const got = Number(mineNotes.body?.data?.register?.totals?.grand?.sums?.net)
    const gross = mineNotes.body?.data?.register?.totals?.grand?.sums?.total
    check('Notes report: a ₹525 claim and a ₹210 supplier debit note net to ₹315 off; Note Total is not added across directions', okay(claim) && okay(theirs) && near(got, 315) && gross === undefined, { claim: claim.status, theirs: theirs.status, msg: JSON.stringify(claim.body?.errors ?? claim.body?.fieldErrors ?? claim.body).slice(0, 300), got, gross, rows: mineNotes.body?.data?.rows?.length })
    const claimRow = (mineNotes.body?.data?.rows ?? []).find((r: Record<string, unknown>) => okay(claim) && r.noteNumber === claim.body.data.noteNumber)
    check('Notes report: a note names the PO and GRN of the bill lines it is on (B2: PO1, G2)', !!claimRow && claimRow.poNumbers === PO1.poNumber && claimRow.grnNumbers === G2.grnNumber, claimRow && { pos: claimRow.poNumbers, grns: claimRow.grnNumbers })
    const supGstin = (await prisma.supplier.findUnique({ where: { id: supplierId }, select: { gstin: true } }))?.gstin ?? ''
    check('Notes report: GSTIN and the GST split — ₹500 claim at 5% within the state is ₹12.50 CGST + ₹12.50 SGST, no IGST', !!claimRow && claimRow.gstin === supGstin && near(claimRow.cgst, 12.5) && near(claimRow.sgst, 12.5) && near(claimRow.igst, 0), claimRow && { gstin: claimRow.gstin, want: supGstin, cgst: claimRow.cgst, sgst: claimRow.sgst, igst: claimRow.igst })
    // The Item filter: a claim on two items counts only the picked item's part (₹224 of ₹749).
    const b1Lines = await prisma.purchaseInvoiceLine.findMany({ where: { billId: bill1.id }, select: { id: true, itemId: true } })
    const lineFor = (itemId: string) => b1Lines.find((l) => l.itemId === itemId)!.id
    const twoItems = await call('POST', '/purchase/notes', { supplierId, billId: bill1.id, noteDate: today, docType: 'OUR_DEBIT_NOTE', issuedBy: 'OUR_COMPANY', reason: 'DAMAGED_MATERIAL', lines: [{ itemId: I1, billLineId: lineFor(I1), qty: 5, unitPrice: 100, gstRate: 5 }, { itemId: I2, billLineId: lineFor(I2), qty: 10, unitPrice: 20, gstRate: 12 }] })
    const byItem = await notesRun(`itemId=${I2}&q=${encodeURIComponent(bill1.billNumber)}`)
    const itemRow = (byItem.body?.data?.rows ?? []).find((r: Record<string, unknown>) => r.billNumber === bill1.billNumber)
    check('Notes report: with an item picked, a ₹749 claim on two items counts that item\'s ₹224 (Item Value, Net); Note Total stays ₹749', okay(twoItems) && !!itemRow && near(itemRow.itemValue, 224) && near(itemRow.net, 224) && near(itemRow.total, 749) && near(byItem.body?.data?.register?.totals?.grand?.sums?.net, 224), { status: twoItems.status, row: itemRow && { itemValue: itemRow.itemValue, net: itemRow.net, total: itemRow.total } })
    if (okay(twoItems)) await call('DELETE', `/purchase/notes/${twoItems.body.data.id}`)
    // Months are India's: a return saved at 00:30 on 1 Dec (India) is 30 Nov on the UTC server, and its note is dated with it.
    if (okay(claim) && okay(theirs)) {
      await prisma.purchaseNote.update({ where: { id: claim.body.data.id }, data: { noteDate: new Date('2026-12-01T00:30:00+05:30') } })
      await prisma.purchaseNote.update({ where: { id: theirs.body.data.id }, data: { noteDate: new Date('2026-11-20T12:00:00+05:30') } })
    }
    const byMonthRun = await notesRun(`q=${encodeURIComponent(bill2.billNumber)}`)
    const points = (byMonthRun.body?.data?.analysis?.trend?.points ?? []) as Array<{ label: string; value: number }>
    const dec = points.find((pt) => /^Dec/.test(pt.label))
    const nov = points.find((pt) => /^Nov/.test(pt.label))
    check('Notes report: the month chart reads India months — a note dated 1 Dec 00:30 (India) is in December (₹525), not November', !!dec && near(dec.value, 525) && !!nov && near(nov.value, -210), { points, tz: Intl.DateTimeFormat().resolvedOptions().timeZone })
    for (const n of [claim, theirs]) if (okay(n)) await call('DELETE', `/purchase/notes/${n.body.data.id}`)
  }

  // The Excel Data sheet never adds metres and pieces into one total.
  {
    const nos = units.find((u) => /^(nos|no|pcs)$/i.test(u.symbol))!.id
    const I5 = must(await call('POST', '/masters/items', { name: `${LABEL}-5`, type: 'RAW_MATERIAL', categoryId: fabric.id, uomId: nos }), 'item nos').id as string
    const PO9 = await order([{ itemId: I5, qty: 12, unitRate: 10, gstRate: 12 }])
    const G9 = must(await call('POST', '/purchase/grn', { poId: PO9.id, challanNo: `ZZRP-${stamp}-9`, challanDate: today, lines: [{ poLineId: PO9.lines[0].id, warehouseId: store.id, receivedQty: 12 }] }), 'G9') as { id: string }
    const g9 = await gl(G9.id)
    must(await call('POST', '/purchase/bills', { supplierId, supplierInvoiceNo: `ZZRP-INV-${stamp}-9`, supplierInvoiceDate: today, lines: [{ itemId: I5, grnLineId: at(g9, I5), qty: 12, unitPrice: 10, gstRate: 12 }] }), 'B9')
    // QC on the pieces too, so the QC dashboard has metres and pieces to (not) add together.
    must(await call('POST', '/purchase/qc', { grnId: G9.id, lines: [{ grnLineId: at(g9, I5), rejectedQty: 6, reasonCode: 'QUALITY_REJECTION', reason: 'ZZTEST broken' }] }), 'QC 9')
    const r = await fetch(`${API}/reports/purchase-register/export?format=xlsx&from=${today}&to=${today}&supplierId=${supplierId}&q=ZZRP-INV-${stamp}`, { headers: { authorization: `Bearer ${token}` } })
    const ExcelJS = (await import('exceljs')).default
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(Buffer.from(await r.arrayBuffer()) as any)
    const ws = wb.getWorksheet('Data')!
    const head = (ws.getRow(1).values as unknown[]).map((v) => String(v ?? ''))
    const qtyCol = head.indexOf('Qty')
    const last = ws.getRow(ws.rowCount)
    const cell = last.getCell(qtyCol).value as unknown
    const text = typeof cell === 'string' ? cell : JSON.stringify(cell)
    check('Excel: the Data sheet totals Qty unit by unit when units differ (never metres + pieces in one figure)', r.ok && /mtr/.test(text) && /nos|pcs|no/.test(text) && !/SUBTOTAL/.test(text), { status: r.status, qtyCol, text })
  }

  // A charge with no GST is not in Taxable: Taxable is the GST base, as in GSTR-2B.
  {
    const chargeTypes = must(await call('GET', '/masters/charge-types?limit=100'), 'charge types') as Array<{ id: string; name: string; isActive?: boolean; applyOnPurchase?: boolean }>
    const freight = chargeTypes.find((c) => c.isActive !== false && c.applyOnPurchase !== false) ?? chargeTypes[0]
    const PO10 = await order([{ itemId: I1, qty: 10, unitRate: 100, gstRate: 5 }])
    const G10 = must(await call('POST', '/purchase/grn', { poId: PO10.id, challanNo: `ZZRP-${stamp}-10`, challanDate: today, lines: [{ poLineId: PO10.lines[0].id, warehouseId: store.id, receivedQty: 10 }] }), 'G10') as { id: string }
    const g10 = await gl(G10.id)
    const B10 = must(await call('POST', '/purchase/bills', { supplierId, supplierInvoiceNo: `ZZRP-INV-${stamp}-10`, supplierInvoiceDate: today, lines: [{ itemId: I1, grnLineId: at(g10, I1), qty: 10, unitPrice: 100, gstRate: 5 }], charges: [{ chargeTypeId: freight.id, amount: 100, taxOverride: { gstApplicable: false, mode: 'NONE', treatment: 'NON_TAXABLE', gstRate: 0, taxCategory: 'NON_GST', reason: 'ZZTEST freight carries no GST' } }] }), 'B10')
    const bill10 = (B10.bill ?? B10) as { id: string; billNumber: string }
    const saved = await prisma.purchaseInvoice.findUniqueOrThrow({ where: { id: bill10.id }, select: { taxableAmount: true, cgst: true, sgst: true, igst: true, roundOff: true, totalAmount: true, charges: { select: { amount: true, cgst: true, sgst: true, igst: true } } } })
    const noGst = saved.charges.filter((c) => Number(c.cgst) + Number(c.sgst) + Number(c.igst) === 0).reduce((t, c) => t + Number(c.amount), 0)
    const gstBase = Number(saved.taxableAmount) - noGst
    // The bill's rows together (its lines, then each charge on a row of its own).
    const rowsOf10 = ((await run('purchase-register', { q: bill10.billNumber })).all.rows as Array<Record<string, unknown>>).filter((r) => r.billNumber === bill10.billNumber)
    const sum10 = (k: string) => rowsOf10.reduce((t, r) => t + Number(r[k] ?? 0), 0)
    const adds = sum10('taxable') + sum10('gst') + sum10('nonGst') + sum10('roundOff')
    check(`Purchase Register: Taxable is the GST base (₹${gstBase}); ₹${noGst} freight without GST shows on its own; the rows add to the bill total`, rowsOf10.length > 0 && noGst > 0 && near(sum10('taxable'), gstBase) && near(sum10('nonGst'), noGst) && near(adds, Number(saved.totalAmount)), { taxable: sum10('taxable'), nonGst: sum10('nonGst'), gst: sum10('gst'), adds, total: Number(saved.totalAmount), rows: rowsOf10.length })
  }

  // Pending TDS on a bill or payment (#165): a delete undoes it rather than failing, an edit keeps what was taken.
  {
    const billOn = async (n: number) => {
      const po = await order([{ itemId: I1, qty: 10, unitRate: 100, gstRate: 5 }])
      const g = must(await call('POST', '/purchase/grn', { poId: po.id, challanNo: `ZZRP-${stamp}-${n}`, challanDate: today, lines: [{ poLineId: po.lines[0].id, warehouseId: store.id, receivedQty: 10 }] }), `G${n}`) as { id: string }
      const b = must(await call('POST', '/purchase/bills', { supplierId, supplierInvoiceNo: `ZZRP-INV-${stamp}-${n}`, supplierInvoiceDate: today, lines: [{ itemId: I1, grnLineId: at(await gl(g.id), I1), qty: 10, unitPrice: 100, gstRate: 5 }] }), `B${n}`)
      return (b.bill ?? b) as { id: string; billNumber: string }
    }
    // A bill that carried TDS forward (as a job-work bill does when it has no room): delete it.
    const b11 = await billOn(11)
    await prisma.pendingTds.create({ data: { supplierId, amount: 10, billId: b11.id, note: 'ZZTEST carried' } })
    const del = await call('DELETE', `/purchase/bills/${b11.id}`, { reason: 'ZZTEST wrong supplier bill' })
    const left11 = await prisma.pendingTds.count({ where: { billId: b11.id } })
    check('Deleting a bill that carried pending TDS undoes it (no database error)', okay(del) && left11 === 0, { status: del.status, msg: String(del.body?.message ?? '').slice(0, 160), left: left11 })
    if (left11) await prisma.pendingTds.deleteMany({ where: { billId: b11.id } })

    // A payment that took pending TDS carried by another bill: delete the payment.
    const b12 = await billOn(12)
    const p12 = must(await call('POST', '/purchase/payments', { billId: b12.id, amount: 500, mode: 'CASH', paymentDate: today }), 'P12') as { id: string }
    const carried = await prisma.pendingTds.create({ data: { supplierId, amount: 10, billId: b12.id, note: 'ZZTEST carried' } })
    await prisma.pendingTds.create({ data: { supplierId, amount: -10, paymentId: p12.id, note: 'ZZTEST taken' } })
    const delP = await call('DELETE', `/purchase/payments/${p12.id}`, { reason: 'ZZTEST entered twice' })
    const left12 = await prisma.pendingTds.count({ where: { paymentId: p12.id } })
    check('Deleting a payment that took pending TDS puts it back to pending (no database error)', okay(delP) && left12 === 0, { status: delP.status, msg: String(delP.body?.message ?? '').slice(0, 160), left: left12 })
    await prisma.pendingTds.deleteMany({ where: { OR: [{ id: carried.id }, { paymentId: p12.id }] } })

    // A bill that took ₹10 of pending TDS when booked: an edit keeps it in the bill's TDS.
    const b13 = await billOn(13)
    const before13 = await prisma.purchaseInvoice.findUniqueOrThrow({ where: { id: b13.id }, select: { tdsAmount: true } })
    const carried13 = await prisma.pendingTds.create({ data: { supplierId, amount: 10, billId: b12.id, note: 'ZZTEST carried' } })
    const taken13 = await prisma.pendingTds.create({ data: { supplierId, amount: -10, billId: b13.id, note: 'ZZTEST taken' } })
    await prisma.purchaseInvoice.update({ where: { id: b13.id }, data: { tdsAmount: Number(before13.tdsAmount) + 10, balanceAmount: { decrement: 10 } } })
    const edit = await call('PATCH', `/purchase/bills/${b13.id}`, { notes: 'ZZTEST edited' })
    const after13 = await prisma.purchaseInvoice.findUniqueOrThrow({ where: { id: b13.id }, select: { tdsAmount: true } })
    check('Editing a bill keeps the pending TDS it took (TDS stays own + ₹10)', okay(edit) && near(after13.tdsAmount, Number(before13.tdsAmount) + 10), { status: edit.status, msg: String(edit.body?.message ?? '').slice(0, 160), before: Number(before13.tdsAmount), after: Number(after13.tdsAmount) })
    await prisma.pendingTds.deleteMany({ where: { id: { in: [carried13.id, taken13.id] } } })
  }

  // Indent against PO: no closed requisition; every row's Still to Order = Indent − (Ordered − Closed Short).
  {
    const r = await call('GET', '/reports/indent-against-po/run')
    const rows = (r.body?.data?.rows ?? []) as Array<Record<string, unknown>>
    const closed = new Set((await prisma.materialRequisition.findMany({ where: { closedAt: { not: null } }, select: { mrNumber: true } })).map((m) => m.mrNumber))
    const listedClosed = rows.filter((x) => closed.has(String(x.mrNumber))).length
    const wrong = rows.filter((x) => !near(x.toOrder, Math.max(0, Number(x.indentQty) - (Number(x.orderedQty) - Number(x.closedShort ?? 0)))))
    check(`Indent against PO: no closed requisition listed; Still to Order = Indent − (Ordered − Closed Short) on all ${rows.length} rows`, okay(r) && listedClosed === 0 && wrong.length === 0, { status: r.status, listedClosed, wrong: wrong.slice(0, 2) })
  }

  // Supplier Outstanding: as on a day; a note after full payment leaves the supplier owing us.
  {
    const yesterday = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10)
    const asOnRows = async (asOn: string) => (must(await call('GET', `/reports/supplier-outstanding/run?asOn=${asOn}&supplierId=${supplierId}&q=ZZRP-INV-${stamp}`), 'outstanding as on').rows ?? []) as Array<Record<string, unknown>>
    const before = await asOnRows(yesterday)
    const now = await asOnRows(today)
    const b1Now = now.find((r) => r.billNumber === bill1.billNumber)
    check('Supplier Outstanding as on yesterday: today\'s bills are not yet there; as on today B1 owes 4,520', !before.some((r) => r.billNumber === bill1.billNumber) && !!b1Now && near(b1Now.balance, 4520), { yesterday: before.length, b1: b1Now && b1Now.balance })

    // A bill paid in full, then a ₹525 claim posted on it: the supplier owes us ₹525.
    const PO14 = await order([{ itemId: I1, qty: 10, unitRate: 100, gstRate: 5 }])
    const G14 = must(await call('POST', '/purchase/grn', { poId: PO14.id, challanNo: `ZZRP-${stamp}-14`, challanDate: today, lines: [{ poLineId: PO14.lines[0].id, warehouseId: store.id, receivedQty: 10 }] }), 'G14') as { id: string }
    const B14 = must(await call('POST', '/purchase/bills', { supplierId, supplierInvoiceNo: `ZZRP-INV-${stamp}-14`, supplierInvoiceDate: today, lines: [{ itemId: I1, grnLineId: at(await gl(G14.id), I1), qty: 10, unitPrice: 100, gstRate: 5 }] }), 'B14')
    const bill14 = (B14.bill ?? B14) as { id: string; billNumber: string }
    must(await call('POST', '/purchase/payments', { billId: bill14.id, amount: 1050, mode: 'CASH', paymentDate: today }), 'P14')
    const line14 = (await prisma.purchaseInvoiceLine.findFirst({ where: { billId: bill14.id }, select: { id: true } }))!.id
    const claim = must(await call('POST', '/purchase/notes', { supplierId, billId: bill14.id, noteDate: today, docType: 'OUR_DEBIT_NOTE', issuedBy: 'OUR_COMPANY', reason: 'DAMAGED_MATERIAL', gstTreatment: 'NO_GST_IMPACT', lines: [{ itemId: I1, billLineId: line14, qty: 5, unitPrice: 100, gstRate: 5 }] }), 'claim 14') as { id: string }
    const posted = await call('POST', `/purchase/notes/${claim.id}/post`, {})
    const r14 = (await asOnRows(today)).find((r) => r.billNumber === bill14.billNumber)
    check('Supplier Outstanding: a bill paid in full, then a ₹525 claim posted — the supplier owes us ₹525', okay(posted) && !!r14 && near(r14.balance, -525) && r14.bucket === 'Owed to us', { post: posted.status, msg: String(posted.body?.message ?? '').slice(0, 160), row: r14 && { balance: r14.balance, bucket: r14.bucket, adjusted: r14.adjusted } })
  }

  // GRN dashboard: values, never metres + pieces (this run has both).
  {
    const { all, mine } = await run('goods-receipt-register')
    const live = (all.rows as Array<Record<string, unknown>>).filter((r) => r.status !== 'CANCELLED')
    const units = new Set(mine.map((r) => r.uom))
    const sumVal = live.reduce((t, r) => t + Number(r.receivedValue ?? 0), 0)
    const kpi = (all.analysis?.kpis ?? []).find((k: { label: string }) => k.label === 'Received')
    const each = mine.filter((r) => r.status !== 'CANCELLED').every((r) => near(r.receivedValue, Number(r.received) * Number(r.rate), 0.02))
    check(`GRN dashboard: "Received" is money (₹ = Σ Received Value), each row value = qty × rate — across ${[...units].join(' + ')}`, units.size > 1 && !!kpi && kpi.format === 'money' && near(kpi.value, sumVal, 0.02) && each, { units: [...units], kpi, sumVal, each })
  }

  // GRN QC dashboard: the reject rate is on value — metres and pieces are never divided together.
  {
    const { all } = await run('grn-qc-register')
    const live = (all.rows as Array<Record<string, unknown>>).filter((r) => r.status !== 'CANCELLED')
    const units = new Set(live.map((r) => r.uom))
    const want = live.reduce((t, r) => t + Number(r.rejectedValue ?? 0), 0) / live.reduce((t, r) => t + Number(r.receivedValue ?? 0), 0)
    const kpi = (all.analysis?.kpis ?? []).find((k: { label: string }) => k.label === 'Reject rate')
    check(`GRN QC dashboard: reject rate = rejected value ÷ received value (${(want * 100).toFixed(1)}%) across ${[...units].join(' + ')}`, units.size > 1 && !!kpi && near(kpi.value, want, 0.0005), { units: [...units], kpi, want })
  }

  // TDS Pending: oldest carry taken first; what is left, since when, from which bills, under the section it will be taken in.
  {
    const before = await prisma.pendingTds.count({ where: { supplierId } })
    const [secA, secB] = await prisma.tdsSection.findMany({ take: 2, orderBy: { section: 'asc' }, select: { id: true, section: true } })
    const made = [
      await prisma.pendingTds.create({ data: { supplierId, tdsSectionId: secA?.id ?? null, amount: 100, billId: bill1.id, note: 'ZZTEST carried', createdAt: new Date('2026-11-01T11:00:00+05:30') } }),
      await prisma.pendingTds.create({ data: { supplierId, tdsSectionId: secA?.id ?? null, amount: -100, note: 'ZZTEST taken', createdAt: new Date('2026-11-20T11:00:00+05:30') } }),
      await prisma.pendingTds.create({ data: { supplierId, tdsSectionId: secB?.id ?? null, amount: 50, billId: bill2.id, note: 'ZZTEST carried', createdAt: new Date('2026-12-05T11:00:00+05:30') } }),
    ]
    const tp = async (extra: Record<string, string>) => {
      const r = await call('GET', `/reports/tds-register/run?${new URLSearchParams({ section: 'pending', supplierId, ...extra })}`)
      return { status: r.status, rows: (r.body?.data?.rows ?? []) as Array<Record<string, unknown>>, sums: r.body?.data?.register?.totals?.grand?.sums ?? {}, msg: r.body?.message }
    }
    const now = await tp({})
    const row = now.rows[0]
    const sinceOf = (r?: Record<string, unknown>) => (r?.since ? new Date(String(r.since)).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : '')
    check('TDS Pending: ₹100 carried and taken, ₹50 carried since — ₹50 pending since 5 Dec, from that bill only, under its section; totalled', before === 0 && now.status === 200 && now.rows.length === 1 && near(row.pending, 50) && sinceOf(row) === '2026-12-05' && row.arose === bill2.billNumber && row.section === (secB?.section ?? '') && near(now.sums.pending, 50), { before, status: now.status, msg: now.msg, row: row && { pending: row.pending, since: row.since, arose: row.arose, section: row.section }, sums: now.sums })
    const nov10 = await tp({ asOn: '2026-11-10' })
    const nov25 = await tp({ asOn: '2026-11-25' })
    check('TDS Pending: as on 10 Nov, ₹100 pending since 1 Nov from the first bill; as on 25 Nov, nothing', nov10.status === 200 && nov10.rows.length === 1 && near(nov10.rows[0].pending, 100) && sinceOf(nov10.rows[0]) === '2026-11-01' && nov10.rows[0].arose === bill1.billNumber && nov25.rows.length === 0, { nov10: nov10.rows.map((r) => ({ pending: r.pending, since: r.since, arose: r.arose })), nov25: nov25.rows.length, msg: nov10.msg })
    await prisma.pendingTds.deleteMany({ where: { id: { in: made.map((m) => m.id) } } })
  }

  // Goods or expense by what was bought (lib/billKind), never by whether a receipt was picked — as the Bills and Expenses screens split them.
  {
    const nosU = units.find((u) => /^(nos|no|pcs)$/i.test(u.symbol))!.id
    const expCat = await prisma.itemCategory.findFirstOrThrow({ where: { isActive: true, OR: [{ parentId: null, itemGroup: 'EXPENSES' }, { parent: { itemGroup: 'EXPENSES', isActive: true } }] }, orderBy: { name: 'asc' }, select: { id: true } })
    const head = must(await call('POST', '/masters/items', { name: `${LABEL}-EXP`, categoryId: expCat.id, uomId: nosU }), 'expense head').id as string
    // The department that bears it (an expense line's cost centre).
    const dept = await prisma.department.findFirstOrThrow({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true } })
    // A goods item billed straight from the supplier's invoice (no receipt picked), and an expense head.
    const goodsBill = await call('POST', '/purchase/bills', { supplierId, supplierInvoiceNo: `ZZRP-INV-${stamp}-G`, supplierInvoiceDate: today, lines: [{ itemId: I3, qty: 4, unitPrice: 50, gstRate: 5 }] })
    const expBill = await call('POST', '/purchase/bills', { supplierId, supplierInvoiceNo: `ZZRP-INV-${stamp}-E`, supplierInvoiceDate: today, lines: [{ itemId: head, qty: 1, unitPrice: 1000, gstRate: 18, departmentId: dept.id }] })
    const gNo = okay(goodsBill) ? String(goodsBill.body.data.billNumber) : '?'
    const eNo = okay(expBill) ? String(expBill.body.data.billNumber) : '?'
    const pbi = await call('GET', `/reports/purchases-by-item/run?${new URLSearchParams({ from: today, to: today, supplierId })}`)
    const pRows = (pbi.body?.data?.rows ?? []) as Array<Record<string, unknown>>
    const gRow = pRows.find((r) => r.billNumber === gNo)
    const eRow = pRows.find((r) => r.billNumber === eNo)
    check('Purchases by Item: Kind is by what was bought — fabric billed with no receipt is Goods, an expense head is Expense', okay(goodsBill) && okay(expBill) && gRow?.kind === 'Goods' && eRow?.kind === 'Expense', { goods: goodsBill.status, exp: expBill.status, msg: String(goodsBill.body?.message ?? expBill.body?.message ?? '').slice(0, 160), g: gRow?.kind, e: eRow?.kind })
    const goodsOnly = await call('GET', `/reports/purchases-by-item/run?${new URLSearchParams({ from: today, to: today, supplierId, kind: 'GOODS' })}`)
    const gk = ((goodsOnly.body?.data?.rows ?? []) as Array<Record<string, unknown>>).filter((r) => r.billNumber === gNo || r.billNumber === eNo)
    check('Purchases by Item: Bought = Goods lists the fabric and not the expense head, and every row it lists says Goods', gk.length === 1 && gk[0].billNumber === gNo && ((goodsOnly.body?.data?.rows ?? []) as Array<Record<string, unknown>>).every((r) => r.kind === 'Goods'), gk.map((r) => ({ bill: r.billNumber, kind: r.kind })))
    // The Purchase Register: the Bills screen's Report is goods bills only, as the screen is; the Expenses screen's is expenses only.
    const reg = async (kind: string, extra: Record<string, string> = {}) => {
      const r = await call('GET', `/reports/purchase-register/run?${new URLSearchParams({ from: today, to: today, supplierId, kind, ...extra })}`)
      const nums = new Set(((r.body?.data?.rows ?? []) as Array<Record<string, unknown>>).map((x) => x.billNumber))
      return { status: r.status, goods: nums.has(gNo), exp: nums.has(eNo), msg: r.body?.message }
    }
    const regGoods = await reg('GOODS')
    const regExp = await reg('EXPENSE')
    check('Purchase Register: Bills = Goods holds the goods bill (no receipt picked) and not the expense bill; Expenses the other way round', regGoods.status === 200 && regGoods.goods && !regGoods.exp && regExp.status === 200 && regExp.exp && !regExp.goods, { regGoods, regExp })
    // The Expenses screen's Location filter: a godown, or "none" for head office — honoured, never dropped.
    const eWh = (await prisma.purchaseInvoice.findFirst({ where: { billNumber: eNo }, select: { warehouseId: true } }))?.warehouseId ?? null
    const atIts = await reg('EXPENSE', { warehouseId: eWh ?? 'none' })
    const elsewhere = await reg('EXPENSE', { warehouseId: eWh ? 'none' : store.id })
    check(`Purchase Register: Location (${eWh ? 'a godown' : 'head office'}) keeps the expense bill booked there and drops it elsewhere`, atIts.status === 200 && atIts.exp && elsewhere.status === 200 && !elsewhere.exp, { eWh, atIts, elsewhere })
    const regBad = await reg('SERVICES')
    check('Purchase Register: an unknown Bills value is refused in words (400)', regBad.status === 400, regBad)
  }

  // Purchase Return Register: each challan line at the bill's rate, its debit note beside it, a cancelled challan void.
  {
    const po = await order([{ itemId: I1, qty: 20, unitRate: 100, gstRate: 5 }, { itemId: I2, qty: 10, unitRate: 20, gstRate: 12 }])
    const g = must(await call('POST', '/purchase/grn', { poId: po.id, challanNo: `ZZRP-RET-${stamp}`, challanDate: today, lines: po.lines.map((l) => ({ poLineId: l.id, warehouseId: store.id, receivedQty: l.itemId === I1 ? 20 : 10 })) }), 'G ret') as { id: string }
    const gr = await gl(g.id)
    const billR = must(await call('POST', '/purchase/bills', { supplierId, supplierInvoiceNo: `ZZRP-INV-${stamp}-R`, supplierInvoiceDate: today, lines: [{ itemId: I1, grnLineId: at(gr, I1), qty: 20, unitPrice: 100, gstRate: 5 }, { itemId: I2, grnLineId: at(gr, I2), qty: 10, unitPrice: 20, gstRate: 12 }] }), 'bill R') as { id: string; billNumber: string }
    const bl = await prisma.purchaseInvoiceLine.findMany({ where: { billId: billR.id }, select: { id: true, itemId: true } })
    const lineOf = (itemId: string) => bl.find((l) => l.itemId === itemId)!.id
    // 5 mtr damaged (₹500 + 5% = ₹525) and 3 of I2 the wrong material (₹60 + 12% = ₹67.20): ₹592.20 declared.
    const ret = await call('POST', '/purchase/returns', { billId: billR.id, reason: 'DAMAGED_MATERIAL', vehicleNo: 'MH12ZZ0001', ewayBillNo: '991234567890', lines: [{ billLineId: lineOf(I1), warehouseId: store.id, qty: 5 }, { billLineId: lineOf(I2), warehouseId: store.id, qty: 3, reason: 'WRONG_MATERIAL' }] })
    // A second challan, cancelled: listed so the numbering has no gap, counted nowhere.
    const ret2 = await call('POST', '/purchase/returns', { billId: billR.id, reason: 'DAMAGED_MATERIAL', lines: [{ billLineId: lineOf(I1), warehouseId: store.id, qty: 2 }] })
    if (okay(ret2)) await call('POST', `/purchase/returns/${ret2.body.data.id}/cancel`, { reason: 'ZZTEST cancelled for the check' })
    const rr = await call('GET', `/reports/purchase-return-register/run?${new URLSearchParams({ from: today, to: today, q: billR.billNumber })}`)
    const rows = (rr.body?.data?.rows ?? []) as Array<Record<string, unknown>>
    const num = okay(ret) ? String(ret.body.data.returnNumber) : '?'
    const r1 = rows.find((r) => r.returnNumber === num && r.itemCode && String(r.item).endsWith('-1'))
    const r2 = rows.find((r) => r.returnNumber === num && String(r.item).endsWith('-2'))
    const sums = rr.body?.data?.register?.totals?.grand?.sums ?? {}
    check('Return Register: each line at the bill\'s rate — 5 mtr ₹500 + ₹25 GST = ₹525; 3 at ₹20 = ₹60 + ₹7.20 = ₹67.20; ₹592.20 in all', okay(ret) && okay(rr) && !!r1 && !!r2 && near(r1.taxable, 500) && near(r1.gst, 25) && near(r1.total, 525) && near(r2.taxable, 60) && near(r2.gst, 7.2) && near(r2.total, 67.2) && near(sums.total, 592.2), { ret: ret.status, rr: rr.status, msg: String(rr.body?.message ?? ret.body?.message ?? '').slice(0, 160), r1: r1 && { taxable: r1.taxable, gst: r1.gst, total: r1.total }, r2: r2 && { taxable: r2.taxable, gst: r2.gst, total: r2.total }, sums })
    const gNum = (await prisma.gRN.findUnique({ where: { id: g.id }, select: { grnNumber: true } }))?.grnNumber
    check('Return Register: each line names the GRN it came in on', !!r1 && !!r2 && r1.grnNumber === gNum && r2.grnNumber === gNum, { want: gNum, r1: r1?.grnNumber, r2: r2?.grnNumber })
    check('Return Register: GSTIN and the GST split by line — ₹25 = ₹12.50 CGST + ₹12.50 SGST; ₹7.20 = ₹3.60 + ₹3.60', !!r1 && !!r2 && !!r1.gstin && near(r1.cgst, 12.5) && near(r1.sgst, 12.5) && near(r1.igst, 0) && near(r2.cgst, 3.6) && near(r2.sgst, 3.6) && near(r2.igst, 0) && near(sums.cgst, 16.1) && near(sums.sgst, 16.1), { r1: r1 && { gstin: r1.gstin, cgst: r1.cgst, sgst: r1.sgst, igst: r1.igst }, r2: r2 && { cgst: r2.cgst, sgst: r2.sgst, igst: r2.igst }, sums })
    check('Return Register: each row says why — the challan\'s reason, or the row\'s own (Wrong material sent)', !!r1 && !!r2 && r1.reason === 'Material damaged' && r2.reason === 'Wrong material sent', { r1: r1?.reason, r2: r2?.reason })
    const dn = okay(ret) ? await prisma.purchaseNote.findFirst({ where: { returnId: ret.body.data.id }, select: { noteNumber: true, totalAmount: true } }) : null
    const firstRow = rows.find((r) => r.returnNumber === num)
    check('Return Register: the debit note it wrote is beside it (number, Draft, its own total once per challan)', !!dn && !!firstRow && firstRow.debitNote === dn.noteNumber && firstRow.noteStatus === 'DRAFT' && near(firstRow.noteTotal, Number(dn.totalAmount)) && rows.filter((r) => r.returnNumber === num && r.noteTotal != null).length === 1, { dn, first: firstRow && { debitNote: firstRow.debitNote, noteStatus: firstRow.noteStatus, noteTotal: firstRow.noteTotal } })
    const kpi = (rr.body?.data?.analysis?.kpis ?? []).find((k: { label: string }) => k.label === 'Not yet off the bill')
    check('Return Register: goods sent back on a debit note not yet posted count as "Not yet off the bill" (₹592.20)', !!kpi && near(kpi.value, 592.2), kpi)
    const num2 = okay(ret2) ? String(ret2.body.data.returnNumber) : '?'
    const c = rows.filter((r) => r.returnNumber === num2)
    check('Return Register: a cancelled challan is listed, its figures blank, counted nowhere', c.length === 1 && c[0].status === 'CANCELLED' && c[0].total == null && c[0].qty == null, c.map((r) => ({ status: r.status, qty: r.qty, total: r.total })))
    const byItem = await call('GET', `/reports/purchase-return-register/run?${new URLSearchParams({ from: today, to: today, q: billR.billNumber, itemId: I2, status: 'DISPATCHED' })}`)
    const iRows = (byItem.body?.data?.rows ?? []) as Array<Record<string, unknown>>
    check('Return Register: Item and Status filters — I2 alone, dispatched: one row, ₹67.20', okay(byItem) && iRows.length === 1 && near(iRows[0].total, 67.2), { status: byItem.status, rows: iRows.map((r) => ({ item: r.item, total: r.total })) })
    // A bill line taxed across states: its return line's GST is all IGST.
    await prisma.purchaseInvoiceLine.update({ where: { id: lineOf(I2) }, data: { igst: 7.2 * 10 / 3, cgst: 0, sgst: 0 } })
    const inter = await call('GET', `/reports/purchase-return-register/run?${new URLSearchParams({ from: today, to: today, q: billR.billNumber, itemId: I2, status: 'DISPATCHED' })}`)
    const ir = ((inter.body?.data?.rows ?? []) as Array<Record<string, unknown>>)[0]
    check('Return Register: a line from an inter-state bill line is all IGST (₹7.20), no CGST or SGST', !!ir && near(ir.igst, 7.2) && near(ir.cgst, 0) && near(ir.sgst, 0), ir && { cgst: ir.cgst, sgst: ir.sgst, igst: ir.igst })
    // The Excel file builds (the register sheet and the dashboard).
    const xl = await fetch(`${API}/reports/purchase-return-register/export?${new URLSearchParams({ from: today, to: today, q: billR.billNumber })}`, { headers: { authorization: `Bearer ${token}` } })
    const xlBytes = (await xl.arrayBuffer()).byteLength
    check('Return Register: the Excel file builds', xl.ok && xlBytes > 5000, { status: xl.status, xlBytes })
    // The screens never let a standing challan lose its note (cancel and delete are refused): an older record might.
    const dnId = okay(ret) ? (await prisma.purchaseNote.findFirst({ where: { returnId: ret.body.data.id }, select: { id: true } }))?.id : undefined
    const refused = dnId ? await call('DELETE', `/purchase/notes/${dnId}`) : { status: 0, body: null }
    check('Purchase notes: a return challan\'s debit note cannot be deleted while the challan stands (409)', refused.status === 409, { status: refused.status })
    if (dnId) await prisma.purchaseNote.update({ where: { id: dnId }, data: { status: 'CANCELLED' } })
    const after = await call('GET', `/reports/purchase-return-register/run?${new URLSearchParams({ from: today, to: today, q: billR.billNumber, noteState: 'NONE' })}`)
    const none = (after.body?.data?.rows ?? []) as Array<Record<string, unknown>>
    const nothing = (after.body?.data?.analysis?.exceptions ?? []).find((k: { label: string }) => k.label === 'Sent back, nothing claimed')
    check('Return Register: a challan with no debit note standing shows "No debit note" and is flagged "Sent back, nothing claimed" (₹592.20)', !!dnId && none.length === 2 && none.every((r) => r.noteStatus === 'NONE' && r.debitNote === '') && !!nothing && near(nothing.value, 592.2), { rows: none.map((r) => r.noteStatus), nothing })
    const bad = await call('GET', `/reports/purchase-return-register/run?status=SENT`)
    check('Return Register: an unknown status is refused in words (400)', bad.status === 400, { status: bad.status, msg: bad.body?.message })
  }

  // Every field in a column of its own on screen and paper; PO, GRN and bill numbers by the screens' names (owner, 14 Dec 2026).
  {
    const WANT: Record<string, string[]> = {
      'purchase-register': ['Purchase Bill No.', 'Purchase Bill Date', 'Supplier Bill No.', 'PO No.', 'GRN No.', 'TDS Section', 'Supplier State', 'Place of Supply', 'Tax Type'],
      'purchase-register?section=hsn': ['HSN / SAC', 'GST %', 'UQC', 'Taxable Value', 'CGST', 'SGST', 'IGST', 'Total GST'],
      'purchases-by-item': ['Purchase Bill No.', 'Supplier Bill No.', 'PO No.', 'GRN No.'],
      'goods-receipt-register': ['GRN No.', 'PO No.', 'Purchase Bill No(s).', 'Supplier Bill No(s).'],
      'grn-qc-register': ['GRN No.', 'PO No.', 'Purchase Bill No(s).'],
      'purchase-order-status': ['PO No.', 'PO Date', 'Delivery Date', 'GRN No(s).', 'Purchase Bill No(s).'],
      'indent-against-po': ['PO No(s).', 'GRN No(s).'],
      'supplier-outstanding': ['Purchase Bill No.', 'Supplier Bill No.', 'PO No(s).', 'GRN No(s).'],
      'note-register': ['Purchase Bill No.', 'Supplier Bill No.', 'PO No(s).', 'GRN No(s).', 'Supplier GSTIN', 'CGST', 'SGST', 'IGST'],
      'tds-register': ['Purchase Bill No.', 'Supplier Bill No.', 'Deductee Type'],
      'tds-register?section=pending': ['Deductee Type'],
      'purchase-return-register': ['Purchase Bill No.', 'Supplier Bill No.', 'PO No.', 'GRN No.', 'Supplier GSTIN', 'CGST', 'SGST', 'IGST'],
    }
    const stacked: Record<string, unknown> = {}
    const missing: Record<string, string[]> = {}
    for (const [id, labels] of Object.entries(WANT)) {
      const [rid, qs] = id.split('?')
      const r = await call('GET', `/reports/${rid}/run?${qs ?? ''}`)
      const cols = (r.body?.data?.columns ?? []) as Array<{ key: string; label: string }>
      const print = (r.body?.data?.register?.spec?.print ?? []) as Array<{ key: string; sub?: string[]; under?: string }>
      const bad = print.filter((pc) => (pc.sub?.length ?? 0) > 0 || pc.under).map((pc) => pc.key)
      const unprinted = cols.map((c) => c.key).filter((k) => !print.some((pc) => pc.key === k))
      if (r.status !== 200 || bad.length || unprinted.length) stacked[id] = { status: r.status, stacked: bad, notPrinted: unprinted }
      const lack = labels.filter((l) => !cols.some((c) => c.label === l))
      if (lack.length) missing[id] = lack
    }
    check('Every purchase report prints every field in a column of its own (nothing under anything, nothing left out)', Object.keys(stacked).length === 0, stacked)
    // PO No. and GRN No. straight after the purchase bill's number and date (owner, 15 Dec 2026).
    const orderOf = async (id: string) => ((await call('GET', `/reports/${id}/run`)).body?.data?.columns ?? []).map((c: { key: string }) => c.key) as string[]
    const pr = await orderOf('purchase-register')
    const pbiCols = await orderOf('purchases-by-item')
    const after = (cols: string[], k: string) => cols.slice(cols.indexOf(k) + 1, cols.indexOf(k) + 3).join(',')
    check('Purchase Register and Purchases by Item: PO No. and GRN No. come straight after the purchase bill', after(pr, 'billDate') === 'poNumber,grnNumber' && after(pbiCols, 'billNumber') === 'poNumber,grnNumber', { pr: pr.slice(0, 7), pbi: pbiCols.slice(0, 6) })
    check('Every purchase report names its numbers as the screens do — Purchase Bill No., Supplier Bill No., PO No., GRN No.', Object.keys(missing).length === 0, missing)

    // Purchase Register: the supplier's state, the place of supply and the tax type on every bill.
    {
      const preg = await call('GET', `/reports/purchase-register/run?${new URLSearchParams({ from: today, to: today, supplierId })}`)
      const regRows = (preg.body?.data?.rows ?? []) as Array<Record<string, unknown>>
      const b1row = regRows.find((r) => r.billNumber === bill1.billNumber)
      const sup = await prisma.supplier.findUnique({ where: { id: supplierId }, select: { stateCode: true, gstin: true } })
      const company = await prisma.company.findFirst({ select: { stateCode: true, gstin: true } })
      const supCode = sup?.stateCode ?? sup?.gstin?.slice(0, 2) ?? ''
      const posCode = company?.stateCode ?? company?.gstin?.slice(0, 2) ?? ''
      check(`Purchase Register: Supplier State ${supCode}, Place of Supply ${posCode} and Tax Type on each bill (B1 within the state)`, !!b1row && String(b1row.supplierState).startsWith(supCode) && String(b1row.placeOfSupply).startsWith(posCode) && b1row.taxType === 'CGST + SGST', b1row && { supplierState: b1row.supplierState, placeOfSupply: b1row.placeOfSupply, taxType: b1row.taxType })

      // HSN Summary: the register's own lines, grouped by HSN, GST rate and unit — every group's figures the same.
      const hsn = await call('GET', `/reports/purchase-register/run?${new URLSearchParams({ section: 'hsn', from: today, to: today, supplierId })}`)
      const hsnRows = (hsn.body?.data?.rows ?? []) as Array<Record<string, unknown>>
      const want = new Map<string, { taxable: number; cgst: number; sgst: number; igst: number; qty: number }>()
      for (const r of regRows) {
        if (r.status === 'CANCELLED' || r.gstRate == null || r.taxable == null) continue
        const charge = String(r.description ?? '').startsWith('Charge')
        const key = `${charge ? 'Charges (no HSN)' : String(r.hsn || 'No HSN')}|${Number(r.gstRate)}|${charge ? '' : String(r.unit ?? '')}`
        const e = want.get(key) ?? { taxable: 0, cgst: 0, sgst: 0, igst: 0, qty: 0 }
        e.taxable += Number(r.taxable ?? 0); e.cgst += Number(r.cgst ?? 0); e.sgst += Number(r.sgst ?? 0); e.igst += Number(r.igst ?? 0); e.qty += charge ? 0 : Number(r.qty ?? 0)
        want.set(key, e)
      }
      const got = new Map(hsnRows.map((r) => [`${r.hsn}|${Number(r.gstRate)}|${String(r.uqc ?? '')}`, r]))
      const diffs = [...want].filter(([k, w]) => {
        const g = got.get(k)
        return !g || !near(g.taxable, w.taxable, 0.02) || !near(g.cgst, w.cgst, 0.02) || !near(g.sgst, w.sgst, 0.02) || !near(g.igst, w.igst, 0.02) || !near(g.qty ?? 0, w.qty, 0.002) || !near(g.gst, w.cgst + w.sgst + w.igst, 0.02)
      }).map(([k, w]) => ({ k, want: w, got: got.get(k) && { taxable: got.get(k)!.taxable, cgst: got.get(k)!.cgst, qty: got.get(k)!.qty } }))
      check(`Purchase Register → HSN Summary: ${want.size} HSN × rate × unit groups, each adding to the register's own lines`, hsn.status === 200 && want.size > 0 && hsnRows.length === want.size && diffs.length === 0, { status: hsn.status, msg: hsn.body?.message, groups: want.size, rows: hsnRows.length, diffs: diffs.slice(0, 4) })
    }

    // The numbers themselves, against what this run booked: B1 is G1 (one receipt over PO1 and PO2); B2 is G2 on PO1.
    const pbi = (await run('purchases-by-item')).mine
    const lineOf = (rows: Array<Record<string, unknown>>, bill: string, item: string) => rows.find((r) => r.billNumber === bill && r.itemCode && String(r.item).endsWith(item))
    const b1i1 = lineOf(pbi, bill1.billNumber, '-1'), b1i3 = lineOf(pbi, bill1.billNumber, '-3')
    check('Purchases by Item: each line its own PO No. (B1: item 1 on PO1, item 3 on PO2) and GRN No.', b1i1?.poNumber === PO1.poNumber && b1i3?.poNumber === PO2.poNumber && b1i1?.grnNumber === G1.grnNumber, { b1i1: b1i1 && { po: b1i1.poNumber, grn: b1i1.grnNumber }, b1i3: b1i3 && { po: b1i3.poNumber } })
    const pos = (await run('purchase-order-status')).mine
    const po1i1 = pos.find((r) => r.poNumber === PO1.poNumber && String(r.item).endsWith('-1'))
    const has = (v: unknown, ...nums: string[]) => nums.every((n) => String(v ?? '').split(', ').includes(n))
    check('PO Status: PO1 item 1 lists its GRNs (G1, G2) and its purchase bills (B1, B2)', !!po1i1 && has(po1i1.grnNumbers, G1.grnNumber, G2.grnNumber) && has(po1i1.billNumbers, bill1.billNumber, bill2.billNumber), po1i1 && { grns: po1i1.grnNumbers, bills: po1i1.billNumbers })
    const out = await call('GET', `/reports/supplier-outstanding/run?${new URLSearchParams({ supplierId })}`)
    const o1 = ((out.body?.data?.rows ?? []) as Array<Record<string, unknown>>).find((r) => r.billNumber === bill1.billNumber)
    check('Supplier Outstanding: B1 lists both its POs and its GRN', !!o1 && has(o1.poNumbers, PO1.poNumber, PO2.poNumber) && has(o1.grnNumbers, G1.grnNumber), o1 && { pos: o1.poNumbers, grns: o1.grnNumbers })
    const qcRows = (await run('grn-qc-register')).mine.filter((r) => r.status !== 'CANCELLED')
    const qcWant = await Promise.all(qcRows.map(async (r) => {
      const l = await prisma.gRNLine.findFirst({ where: { grn: { grnNumber: String(r.grnNumber) }, item: { code: String(r.itemCode) } }, select: { poLine: { select: { po: { select: { poNumber: true } } } }, billLines: { where: { bill: { status: { not: 'CANCELLED' } } }, select: { bill: { select: { billNumber: true } } } } } })
      return { got: { po: r.poNumber, bills: r.billNumbers }, want: { po: l?.poLine?.po.poNumber ?? '', bills: [...new Set(l?.billLines.map((b) => b.bill.billNumber) ?? [])].sort().join(', ') } }
    }))
    check('GRN QC Register: each row its PO No. and the purchase bills on that receipt line', qcRows.length > 0 && qcWant.every((x) => x.got.po === x.want.po && String(x.got.bills ?? '').split(', ').filter(Boolean).sort().join(', ') === x.want.bills), qcWant)
    const tdsRun = await call('GET', `/reports/tds-register/run?${new URLSearchParams({ from: today, to: today, supplierId })}`)
    const tdsRows = (tdsRun.body?.data?.rows ?? []) as Array<Record<string, unknown>>
    const billOfPayment = new Map((await prisma.supplierPayment.findMany({ where: { paymentNumber: { in: tdsRows.map((r) => String(r.document)) } }, select: { paymentNumber: true, invoice: { select: { billNumber: true } } } })).map((x) => [x.paymentNumber, x.invoice?.billNumber ?? '']))
    // Deductee type from the PAN's fourth letter (C company, P individual, F firm/LLP, H HUF …); none without a PAN.
    const panBefore = (await prisma.supplier.findUnique({ where: { id: supplierId }, select: { pan: true } }))?.pan ?? null
    const typeAs = async (pan: string | null) => {
      await prisma.supplier.update({ where: { id: supplierId }, data: { pan } })
      const r = await call('GET', `/reports/tds-register/run?${new URLSearchParams({ from: today, to: today, supplierId })}`)
      return [...new Set(((r.body?.data?.rows ?? []) as Array<Record<string, unknown>>).map((x) => x.deducteeType))]
    }
    const asCompany = await typeAs('AAACZ1234Z')
    const asPerson = await typeAs('ABCPZ1234Z')
    const asNone = await typeAs(null)
    await prisma.supplier.update({ where: { id: supplierId }, data: { pan: panBefore } })
    check('TDS Register: Deductee Type from the PAN — AAAC… Company, ABCP… Individual, no PAN says so', asCompany.join() === 'Company' && asPerson.join() === 'Individual' && asNone.join() === 'No PAN', { asCompany, asPerson, asNone })
    check('TDS Register: every row names its purchase bill — the bill itself, or the bill a payment settled', tdsRows.length > 0 && tdsRows.every((r) => r.billNumber && (r.billNumber === r.document || r.billNumber === billOfPayment.get(String(r.document)))), tdsRows.map((r) => ({ document: r.document, bill: r.billNumber })))
  }

  // Brand: a purchase's brand is the one on its PO. PO1 for a brand, PO2 for none — every report keeps PO1's and drops PO2's.
  {
    const brand = await prisma.brand.findFirst({ where: { isActive: true, type: { not: 'VHAGAR' } }, orderBy: { name: 'asc' }, select: { id: true, name: true } })
    const before = await prisma.purchaseOrder.findMany({ where: { id: { in: [PO1.id, PO2.id] } }, select: { id: true, brandId: true } })
    if (brand) {
      await prisma.purchaseOrder.update({ where: { id: PO1.id }, data: { brandId: brand.id } })
      await prisma.purchaseOrder.update({ where: { id: PO2.id }, data: { brandId: null } })
      const b = brand.id
      const byBrand = async (id: string, extra: Record<string, string> = {}) => {
        const [rid, qs] = id.split('?')
        const r = await call('GET', `/reports/${rid}/run?${new URLSearchParams({ ...Object.fromEntries(new URLSearchParams(qs ?? '')), from: today, to: today, supplierId, brandId: b, ...extra })}`)
        return { status: r.status, rows: (r.body?.data?.rows ?? []) as Array<Record<string, unknown>>, sums: r.body?.data?.register?.totals?.grand?.sums ?? {}, msg: r.body?.message }
      }
      const brandBills = new Set((await prisma.purchaseInvoice.findMany({ where: { OR: [{ po: { brandId: b } }, { lines: { some: { OR: [{ poLine: { po: { brandId: b } } }, { grnLine: { poLine: { po: { brandId: b } } } }] } } }] }, select: { billNumber: true } })).map((x) => x.billNumber))

      const pos = await byBrand('purchase-order-status')
      check('Brand: PO Status keeps PO1 (the brand\'s) and drops PO2', pos.status === 200 && pos.rows.some((r) => r.poNumber === PO1.poNumber) && !pos.rows.some((r) => r.poNumber === PO2.poNumber), { status: pos.status, msg: pos.msg, pos: [...new Set(pos.rows.map((r) => r.poNumber))] })
      const pbi = await byBrand('purchases-by-item')
      const pbiB1 = pbi.rows.filter((r) => r.billNumber === bill1.billNumber).map((r) => String(r.item).slice(-2))
      check('Brand: Purchases by Item keeps B1\'s PO1 lines (items 1, 2) and drops its PO2 line (item 3)', pbi.status === 200 && pbiB1.includes('-1') && pbiB1.includes('-2') && !pbiB1.includes('-3'), { status: pbi.status, b1: pbiB1 })
      const grn = await byBrand('goods-receipt-register')
      const g1 = grn.rows.filter((r) => r.grnNumber === G1.grnNumber).map((r) => String(r.item).slice(-2))
      check('Brand: Goods Receipt Register keeps G1\'s PO1 lines and drops its PO2 line; G2 (PO1) stays', grn.status === 200 && g1.includes('-1') && !g1.includes('-3') && grn.rows.some((r) => r.grnNumber === G2.grnNumber), { status: grn.status, g1 })
      const reg = await byBrand('purchase-register')
      const regBills = [...new Set(reg.rows.map((r) => String(r.billNumber)))]
      check('Brand: Purchase Register lists only bills with something bought for the brand (B1, B2 in)', reg.status === 200 && regBills.includes(bill1.billNumber) && regBills.includes(bill2.billNumber) && regBills.every((n) => brandBills.has(n)), { status: reg.status, regBills, brandBills: [...brandBills] })
      const hsn = await byBrand('purchase-register?section=hsn')
      check('Brand: the HSN Summary adds to the brand\'s register', hsn.status === 200 && near(hsn.sums.taxable, Number(reg.sums.taxable ?? 0), 0.02), { hsn: hsn.sums.taxable, reg: reg.sums.taxable })
      const out = await byBrand('supplier-outstanding', { from: '', to: '' })
      check('Brand: Supplier Outstanding lists only the brand\'s bills (B1 in)', out.status === 200 && out.rows.some((r) => r.billNumber === bill1.billNumber) && out.rows.every((r) => brandBills.has(String(r.billNumber))), { status: out.status, bills: out.rows.map((r) => r.billNumber || r.noteNumber) })
      const onBills: Array<[string, string]> = [['note-register', 'billNumber'], ['tds-register', 'billNumber'], ['purchase-return-register', 'billNumber']]
      for (const [id, key] of onBills) {
        const x = await byBrand(id)
        check(`Brand: ${id} keeps only rows on the brand's bills`, x.status === 200 && x.rows.every((r) => brandBills.has(String(r[key]))), { status: x.status, msg: x.msg, outside: x.rows.filter((r) => !brandBills.has(String(r[key]))).map((r) => r[key]) })
      }
      const qc = await byBrand('grn-qc-register')
      const qcOut = await Promise.all(qc.rows.map(async (r) => {
        const l = await prisma.gRNLine.findFirst({ where: { grn: { grnNumber: String(r.grnNumber) }, item: { code: String(r.itemCode) } }, select: { poLine: { select: { po: { select: { brandId: true } } } }, grn: { select: { po: { select: { brandId: true } } } } } })
        return (l?.poLine?.po.brandId ?? l?.grn.po?.brandId) === b ? null : `${r.grnNumber} ${r.itemCode}`
      }))
      check('Brand: GRN QC Register keeps only lines bought for the brand', qc.status === 200 && qcOut.every((x) => x === null), { status: qc.status, outside: qcOut.filter(Boolean) })
      const ind = await byBrand('indent-against-po')
      check('Brand: Indent against PO takes the filter', ind.status === 200, { status: ind.status, msg: ind.msg })
      for (const x of before) await prisma.purchaseOrder.update({ where: { id: x.id }, data: { brandId: x.brandId } })
    } else check('Brand: a non-VHAGAR brand exists on the test copy', false, null)
  }

  // CSV dates are India's: a receipt saved at 01:00 on 1 Dec (India) is 30 Nov on the UTC server.
  {
    const po = await order([{ itemId: I3, qty: 2, unitRate: 50, gstRate: 5 }])
    const g = must(await call('POST', '/purchase/grn', { poId: po.id, challanNo: `ZZRP-CSV-${stamp}`, challanDate: today, lines: [{ poLineId: po.lines[0].id, warehouseId: store.id, receivedQty: 2 }] }), 'G csv') as { id: string; grnNumber: string }
    await prisma.gRN.update({ where: { id: g.id }, data: { grnDate: new Date('2026-12-01T01:00:00+05:30') } })
    const r = await fetch(`${API}/reports/goods-receipt-register/export?format=csv&q=${encodeURIComponent(g.grnNumber)}`, { headers: { authorization: `Bearer ${token}` } })
    const csv = await r.text()
    const line = csv.split('\r\n').find((l) => l.includes(g.grnNumber)) ?? ''
    check('CSV export: dates are India\'s — a receipt at 01:00 on 1 Dec (India) reads 2026-12-01, not 2026-11-30', r.ok && line.startsWith('2026-12-01'), { status: r.status, line: line.slice(0, 80) })
  }

  // Drafts never show: a draft (on a PO still open) is not a receipt.
  {
    const open = await order([{ itemId: I3, qty: 5, unitRate: 50, gstRate: 5 }])
    const d = await call('POST', '/purchase/grn-drafts', { kind: 'BOOK', supplierId, poIds: [open.id], challanNo: `ZZRP-DRAFT-${stamp}`, payload: { v: 1, entries: {} } })
    const { all } = await run('goods-receipt-register', { q: `ZZRP-DRAFT-${stamp}` })
    check('a saved draft is not in the Goods Receipt Register', okay(d) && !JSON.stringify(all.rows).includes(`ZZRP-DRAFT-${stamp}`), all.rows.length)
    if (okay(d)) await call('DELETE', `/purchase/grn-drafts/${d.body.data.id}`)
  }

  if (DUMP) writeFileSync('purchase-reports-dump.json', JSON.stringify(dump, null, 2))
  console.log(`\n${pass} passed, ${fail} failed`)
}

main()
  .catch((e) => { console.error(e); fail++ })
  .finally(async () => { await prisma.$disconnect(); process.exit(fail ? 1 : 0) })
