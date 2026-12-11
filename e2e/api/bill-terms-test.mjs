// Book Bill → "+ Add new terms": PATCH /purchase/bills/supplier-terms/:supplierId on the DEMO API (E2E_API)
// and DEMO database (lderp_demo). Design: docs/superpowers/specs/2026-12-11-bill-payment-terms-design.md
// Changes one supplier's Payment Terms and puts the old value back at the end.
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
let pass = 0, fail = 0
const check = (id, name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${id.padEnd(5)} ${name}${extra && !ok ? `  — ${extra}` : ''}`) }
const err = (r) => `${r.status} ${r.body?.code ?? ''} ${(r.body?.message ?? '').slice(0, 200)}`

const s = (await q(`SELECT id, name, "paymentTerms", "creditDays" FROM suppliers WHERE "isActive" ORDER BY name LIMIT 1`))[0]
if (!s) { console.log('setup failed: no supplier in the demo'); await exit(1) }
const stamp = Date.now().toString().slice(-5)
// Counted, not dated: the audit table's times are not in the database session's time zone.
const auditCount = async () => (await q(`SELECT count(*)::int n FROM audit_logs WHERE "entityType" = 'Supplier' AND "entityId" = $1`, [s.id]))[0].n
const auditBefore = await auditCount()
try {
  const r1 = await call('PATCH', `/purchase/bills/supplier-terms/${s.id}`, { paymentTerms: `  ${stamp} days from bill ` })
  const now = (await q(`SELECT "paymentTerms", "creditDays" FROM suppliers WHERE id = $1`, [s.id]))[0]
  check('BT1', 'saves the supplier\'s Payment Terms, trimmed', r1.status === 200 && now.paymentTerms === `${stamp} days from bill`, err(r1))
  check('BT1', '…and answers with them', r1.body?.data?.paymentTerms === `${stamp} days from bill`, JSON.stringify(r1.body?.data ?? {}))
  check('BT1', '…Credit Days untouched', now.creditDays === s.creditDays, `${s.creditDays} → ${now.creditDays}`)
  const r2 = await call('PATCH', `/purchase/bills/supplier-terms/${s.id}`, { paymentTerms: '   ' })
  check('BT2', 'empty terms: refused', r2.status === 400, err(r2))
  const r3 = await call('PATCH', '/purchase/bills/supplier-terms/no-such-supplier', { paymentTerms: '30 days' })
  check('BT3', 'unknown supplier: 404', r3.status === 404, err(r3))
  const auditAfter = await auditCount()
  check('BT4', 'the change is in the audit log', auditAfter > auditBefore, `${auditBefore} → ${auditAfter}`)
} finally {
  await q(`UPDATE suppliers SET "paymentTerms" = $2 WHERE id = $1`, [s.id, s.paymentTerms])
}
console.log(`\n${pass} passed, ${fail} failed`)
await exit(fail ? 1 : 0)
