// Supplier payments, several bills at once (POST /purchase/payments/bulk) on the DEMO API (E2E_API) and
// DEMO database (lderp_demo). Design: docs/superpowers/specs/2026-12-10-bulk-supplier-payment-design.md
//
// Uses three unpaid bills of one supplier already in the demo, pays small amounts against them, checks
// what each bill and each payment says, then reverses every payment it made so the bills are back
// where they started. Can run again and again.
import { API, demoDb, adminLogin, exit } from '../lib/demo.mjs'
const db = await demoDb()
const q = async (sql, p = []) => (await db.query(sql, p)).rows
if ((await q(`SELECT current_database() d`))[0].d !== 'lderp_demo') { console.log('not the demo database'); process.exit(1) }
const t = await adminLogin(db)
const call = async (m, p, b) => {
  const r = await fetch(`${API}${p}`, { method: m, headers: { 'content-type': 'application/json', authorization: `Bearer ${t}` }, body: b ? JSON.stringify(b) : undefined })
  let j = null; try { j = await r.json() } catch {}
  return { status: r.status, body: j }
}
let pass = 0, fail = 0, skip = 0
const check = (id, name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${id.padEnd(5)} ${name}${extra && !ok ? `  — ${extra}` : ''}`) }
const skipped = (id, name, why) => { skip++; console.log(`SKIP  ${id.padEnd(5)} ${name}  — ${why}`) }
const err = (r) => `${r.status} ${r.body?.code ?? ''} ${(r.body?.message ?? JSON.stringify(r.body?.errors ?? '')).slice(0, 220)}`
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.006
const stamp = Date.now().toString().slice(-6)

// ── Setup: three bills of one supplier with at least ₹3 left, an open bank account ──
const supplier = (await q(`
  SELECT "supplierId" s FROM purchase_invoices
  WHERE status IN ('UNPAID','PARTIAL') AND "balanceAmount" >= 3
  GROUP BY "supplierId" HAVING count(*) >= 3 ORDER BY count(*) DESC LIMIT 1`))[0]?.s
if (!supplier) { console.log('setup failed: no supplier with three unpaid bills in the demo'); await exit(1) }
const [A, B, C] = await q(`
  SELECT id, "billNumber", "billDate", "paidAmount", "balanceAmount" FROM purchase_invoices
  WHERE "supplierId" = $1 AND status IN ('UNPAID','PARTIAL') AND "balanceAmount" >= 3
  ORDER BY "billDate" DESC, "billNumber" DESC LIMIT 3`, [supplier])
// Any bill of another supplier: the two-supplier check comes before anything about the bill itself.
const X = (await q(`SELECT id, "billNumber" FROM purchase_invoices WHERE "supplierId" <> $1 AND status <> 'CANCELLED' LIMIT 1`, [supplier]))[0]
const bank = (await q(`SELECT id FROM bank_accounts WHERE "isActive" LIMIT 1`))[0]?.id
if (!bank) { console.log('setup failed: no open bank account in the demo'); await exit(1) }
const bill = async (id) => (await q(`SELECT status, "paidAmount", "balanceAmount" FROM purchase_invoices WHERE id = $1`, [id]))[0]
const neft = (bills, extra = {}) => ({ mode: 'NEFT', bankAccountId: bank, referenceNo: `ZZTEST-BULK-${stamp}`, bills, ...extra })
const made = []
const keep = (r) => { if (r.status === 201) made.push(...r.body.data.map((p) => p.id)) }

// ── BP1: two bills, part of each ──
const r1 = await call('POST', '/purchase/payments/bulk', neft([{ billId: A.id, amount: 1 }, { billId: B.id, amount: 2 }]))
keep(r1)
const a1 = await bill(A.id), b1 = await bill(B.id)
check('BP1', 'two bills paid in one go: 201, one payment each', r1.status === 201 && r1.body.data.length === 2, err(r1))
if (r1.status === 201) {
  const [p, s] = r1.body.data
  check('BP1', '…two different payment numbers', p.paymentNumber && p.paymentNumber !== s.paymentNumber)
  check('BP1', '…both carry the reference and the same date', p.referenceNo === `ZZTEST-BULK-${stamp}` && s.referenceNo === p.referenceNo && p.paymentDate === s.paymentDate)
}
check('BP1', 'bill A paid ₹1 more, bill B ₹2 more', near(a1.paidAmount, Number(A.paidAmount) + 1) && near(b1.paidAmount, Number(B.paidAmount) + 2), `A ${A.paidAmount}→${a1.paidAmount}, B ${B.paidAmount}→${b1.paidAmount}`)
check('BP1', '…both now part paid', a1.status === 'PARTIAL' && b1.status === 'PARTIAL', `${a1.status} ${b1.status}`)

// ── BP2: the whole of one bill ──
const r2 = await call('POST', '/purchase/payments/bulk', neft([{ billId: C.id, amount: Number(C.balanceAmount) }]))
keep(r2)
const c2 = await bill(C.id)
check('BP2', 'the full outstanding pays the bill off', r2.status === 201 && c2.status === 'PAID' && near(c2.balanceAmount, 0), `${err(r2)} · ${c2.status} ${c2.balanceAmount}`)

// ── BP3: one bad row → nothing saved ──
const r3 = await call('POST', '/purchase/payments/bulk', neft([{ billId: A.id, amount: 1 }, { billId: B.id, amount: Number(b1.balanceAmount) + 1 }]))
keep(r3)
const a3 = await bill(A.id)
check('BP3', 'more than owed on one bill: refused, naming it', r3.status === 400 && r3.body?.code === 'OVERPAYMENT' && (r3.body?.message ?? '').includes(B.billNumber), err(r3))
check('BP3', '…and the good row was not saved either', near(a3.paidAmount, a1.paidAmount), `${a1.paidAmount} → ${a3.paidAmount}`)

// ── BP4–BP7: refused before anything happens ──
const r4 = await call('POST', '/purchase/payments/bulk', neft([{ billId: A.id, amount: 1 }, { billId: A.id, amount: 1 }]))
keep(r4)
check('BP4', 'the same bill twice: refused', r4.status === 400, err(r4))
const r5 = await call('POST', '/purchase/payments/bulk', neft([]))
check('BP5', 'no bills: refused', r5.status === 400, err(r5))
const r6 = await call('POST', '/purchase/payments/bulk', neft([{ billId: A.id, amount: 1 }], { referenceNo: '' }))
keep(r6)
check('BP6', 'NEFT without a reference: refused', r6.status === 400, err(r6))
const dayBefore = new Date(new Date(A.billDate).getTime() - 86_400_000).toISOString().slice(0, 10)
const r7 = await call('POST', '/purchase/payments/bulk', neft([{ billId: A.id, amount: 1 }], { paymentDate: dayBefore }))
keep(r7)
check('BP7', 'paid before the bill date: refused', r7.status === 400 && r7.body?.code === 'PAYMENT_BEFORE_BILL', err(r7))

// ── BP8: two suppliers ──
if (X) {
  const r8 = await call('POST', '/purchase/payments/bulk', neft([{ billId: A.id, amount: 1 }, { billId: X.id, amount: 1 }]))
  keep(r8)
  check('BP8', 'bills of two suppliers: refused', r8.status === 400 && r8.body?.code === 'MIXED_SUPPLIERS', err(r8))
} else skipped('BP8', 'bills of two suppliers: refused', 'only one supplier has unpaid bills in the demo')

// ── BP9: each bill's own history ──
if (r1.status === 201) {
  const hA = await call('GET', `/purchase/payments?billId=${A.id}`)
  const hB = await call('GET', `/purchase/payments?billId=${B.id}`)
  const [pA, pB] = r1.body.data
  check('BP9', 'each payment is in its own bill\'s history', hA.body.data.some((p) => p.id === pA.id && p.invoice?.billNumber === A.billNumber) && hB.body.data.some((p) => p.id === pB.id && p.invoice?.billNumber === B.billNumber))
} else check('BP9', 'each payment is in its own bill\'s history', false, 'BP1 made no payments')

// ── BP14: a saved payment's voucher, to view and print from Payments made ──
if (r1.status === 201) {
  const [pA] = r1.body.data
  const v = await call('GET', `/purchase/payments/${pA.id}/print`)
  const d = v.body?.data
  check('BP14', 'voucher of a saved payment: 200 with the letterhead and template', v.status === 200 && !!d?.company?.name && !!d?.template, err(v))
  check('BP14', '…its number, amount, mode and reference', d?.payment?.paymentNumber === pA.paymentNumber && near(d?.payment?.amount, 1) && d?.payment?.mode === 'NEFT' && d?.payment?.referenceNo === `ZZTEST-BULK-${stamp}`, JSON.stringify(d?.payment ?? {}).slice(0, 300))
  check('BP14', '…the supplier with address fields, the bill and what was owed before it', !!d?.payment?.supplier?.name && 'address' in (d?.payment?.supplier ?? {}) && d?.payment?.invoice?.billNumber === A.billNumber && near(d?.payment?.invoice?.balanceBefore, A.balanceAmount), JSON.stringify(d?.payment?.invoice ?? {}))
  check('BP14', '…the amount in words', /one/i.test(d?.amountInWords ?? ''), d?.amountInWords)
  const none = await call('GET', '/purchase/payments/no-such-payment/print')
  check('BP14', 'voucher of a payment that does not exist: 404', none.status === 404, err(none))
}

// ── BP13: the payment proof, sent once, copied by the server onto the run's other payments ──
if (r1.status === 201) {
  const [pA, pB] = r1.body.data
  const filesOf = async (id) => q(`SELECT id FROM supplier_payment_attachments WHERE "paymentId" = $1`, [id])
  const c0 = await call('POST', `/purchase/payments/${pA.id}/attachments/copy`, { paymentIds: [pB.id] })
  check('BP13', 'copy with no files on the payment: nothing to do', c0.status === 200 && c0.body?.data?.copied === 0 && (c0.body?.fileFailures ?? []).length === 0, err(c0))
  const self = await call('POST', `/purchase/payments/${pA.id}/attachments/copy`, { paymentIds: [pA.id] })
  check('BP13', 'copy onto itself: refused', self.status === 400, err(self))
  const nobody = await call('POST', `/purchase/payments/${pA.id}/attachments/copy`, { paymentIds: ['no-such-payment'] })
  check('BP13', 'copy onto a payment that does not exist: refused', nobody.status === 404, err(nobody))
  // A file row on pA without storage behind it (the demo has none): the copy must fail softly, naming it.
  const admin = (await q(`SELECT id FROM users WHERE lower(email) = lower($1)`, [process.env.E2E_EMAIL]))[0].id
  const fake = (await q(`INSERT INTO supplier_payment_attachments (id, "paymentId", "fileName", "storagePath", "mimeType", "sizeBytes", "uploadedById")
    VALUES ($1, $2, 'zztest-advice.pdf', $3, 'application/pdf', 10, $4) RETURNING id`, [`zztest-${stamp}`, pA.id, `supplier-payments/${pA.id}/zztest-${stamp}.pdf`, admin]))[0].id
  const c1 = await call('POST', `/purchase/payments/${pA.id}/attachments/copy`, { paymentIds: [pB.id] })
  check('BP13', 'storage refusing the copy: answered, the file named as not copied', c1.status === 200 && (c1.body?.fileFailures ?? []).some((x) => x.name === 'zztest-advice.pdf'), err(c1) + JSON.stringify(c1.body?.fileFailures ?? ''))
  check('BP13', '…and no file row left on the other payment', (await filesOf(pB.id)).length === 0)
  await q(`DELETE FROM supplier_payment_attachments WHERE id = $1`, [fake])
}

// ── BP11: someone pays bill X on its own while a batch holding X is still saving ──
// Whichever goes second must see the first: X can never be paid twice over.
const more = await q(`
  SELECT id, "billNumber", "balanceAmount" FROM purchase_invoices
  WHERE "supplierId" = $1 AND status IN ('UNPAID','PARTIAL') AND "balanceAmount" >= 3 AND id <> ALL($2)
  ORDER BY "billDate" DESC, "billNumber" DESC LIMIT 15`, [supplier, [A.id, B.id, C.id]])
if (more.length >= 15) {
  const [Xb, ...rest] = more
  const batch = call('POST', '/purchase/payments/bulk', neft([{ billId: Xb.id, amount: Number(Xb.balanceAmount) }, ...rest.map((b) => ({ billId: b.id, amount: 1 }))]))
  await new Promise((r) => setTimeout(r, 120))
  const single = call('POST', '/purchase/payments', { billId: Xb.id, amount: Number(Xb.balanceAmount), mode: 'NEFT', bankAccountId: bank, referenceNo: `ZZTEST-SINGLE-${stamp}` })
  const [rb, rs] = await Promise.all([batch, single])
  keep(rb)
  if (rs.status === 201) made.push(rs.body.data.id)
  const xPaid = (await q(`SELECT coalesce(sum(amount),0) s FROM supplier_payments WHERE "invoiceId" = $1 AND status = 'POSTED' AND "referenceNo" LIKE $2`, [Xb.id, `ZZTEST-%-${stamp}`]))[0].s
  check('BP11', 'paid alone during a batch: never paid twice over', Number(xPaid) <= Number(Xb.balanceAmount) + 0.005, `batch ${rb.status}, single ${rs.status} ${rs.body?.code ?? ''}, paid ₹${xPaid} of ₹${Xb.balanceAmount}`)
  check('BP11', '…one of the two went through', rb.status === 201 || rs.status === 201, `batch ${err(rb)} · single ${err(rs)}`)
} else skipped('BP11', 'paid alone during a batch', 'fewer than 18 unpaid bills of one supplier in the demo')

// ── BP12: a big batch — every unpaid bill of the supplier (up to 100), ₹1 each ──
const big = await q(`SELECT id FROM purchase_invoices WHERE "supplierId" = $1 AND status IN ('UNPAID','PARTIAL') AND "balanceAmount" >= 1 ORDER BY "billNumber" LIMIT 100`, [supplier])
const t0 = Date.now()
const rBig = await call('POST', '/purchase/payments/bulk', neft(big.map((b) => ({ billId: b.id, amount: 1 }))))
const secs = (Date.now() - t0) / 1000
keep(rBig)
console.log(`      ${big.length} bills in one go took ${secs.toFixed(1)} s`)
check('BP12', `${big.length} bills in one go: saved`, rBig.status === 201 && rBig.body.data.length === big.length, err(rBig))
check('BP12', '…in under 15 seconds on the local copy', secs < 15, `${secs.toFixed(1)} s`)

// ── Cleanup: reverse what this run made; BP10 the bills are back where they started ──
for (const id of made) {
  const r = await call('POST', `/purchase/payments/${id}/reverse`, { reason: 'ZZTEST bulk payment check' })
  if (r.status >= 300) console.log(`cleanup: could not reverse ${id}: ${err(r)}`)
}
const back = []
for (const b of [A, B, C]) back.push(await bill(b.id))
check('BP10', 'after reversing, the three bills are owed exactly what they were', [A, B, C].every((b, i) => near(back[i].balanceAmount, b.balanceAmount)), back.map((b) => b.balanceAmount).join(', '))

console.log(`\n${pass} passed, ${fail} failed${skip ? `, ${skip} skipped` : ''}`)
await exit(fail ? 1 : 0)
