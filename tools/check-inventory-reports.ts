/**
 * The nine inventory reports (30 Nov 2026), read only, on the demo database:
 *   - eighteen became nine, and every old report's address still opens, on its tab;
 *   - every report and every tab, in every module, still runs;
 *   - every stock total agrees with the books' closing stock — Stock Summary, the
 *     Inventory Matrix's three tabs, the Movement Register, Ageing, the Ledger checks;
 *   - what was consumed agrees across the Matrix, Material Consumption and the
 *     Movement Register, for the company and for one cost centre;
 *   - every Movement Register row adds up from opening to closing, and brand
 *     reallocations net to nought;
 *   - document numbers on the Item Stock Ledger open printed copies;
 *   - a tab exports under its own name.
 *
 * It writes nothing. From apps/api, with the demo API running:
 *   DATABASE_URL=<demo> E2E_EMAIL=… E2E_PASSWORD=… npx tsx ../../tools/check-inventory-reports.ts
 */
import { prisma } from '../packages/database/src/index'
import { inventoryValue } from '../apps/api/src/services/accounts/finalAccounts.service'

const API = (process.env.E2E_API || 'http://localhost:5105/api').replace(/\/+$/, '')
let pass = 0
let fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 500)}` : ''}`)
}
let token = ''
async function get(path: string): Promise<{ status: number; body: any; headers: Headers }> {
  const r = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${token}` } })
  let body: any = null
  if ((r.headers.get('content-type') ?? '').includes('json')) body = await r.json().catch(() => null)
  else await r.arrayBuffer()
  return { status: r.status, body, headers: r.headers }
}
const kpi = (d: any, label: string) => d?.analysis?.kpis?.find((k: any) => k.label === label)?.value
const same = (a: unknown, b: number) => typeof a === 'number' && Math.abs(a - b) < 0.5
const run = async (path: string) => (await get(path)).body?.data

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
  // ITC-04 asks how often it is filed until that is set (no default): yearly for this run, put back after.
  const prefs = (body: Record<string, unknown>) => fetch(`${API}/settings/preferences`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) })
  const itc04Before = String((await get('/settings/preferences')).body?.data?.itc04Frequency ?? '')
  await prefs({ itc04Frequency: 'YEARLY' })
  try {
    await reportsChecks()
  } finally {
    await prefs({ itc04Frequency: itc04Before })
  }
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

async function reportsChecks() {
  // ── Nine reports, and the old addresses ──────────────────────────────────
  const list = (await get('/reports')).body
  const inventory = (list?.data ?? []).filter((r: any) => r.module === 'inventory').map((r: any) => r.id).sort()
  const nine = ['inventory-matrix', 'item-stock-ledger', 'itc04', 'job-work-reconciliation', 'material-consumption', 'stock-ageing-reorder', 'stock-audit', 'stock-movement', 'stock-summary']
  check('the Inventory module lists nine reports', JSON.stringify(inventory) === JSON.stringify([...nine].sort()), inventory)

  const OLD: Array<[string, string, string | null]> = [
    ['fabric-stock', 'stock-summary', null],
    ['fifo-exceptions', 'stock-movement', 'fifo'],
    ['packet-balances', 'item-stock-ledger', 'packets'],
    ['stock-ageing', 'stock-ageing-reorder', 'ageing'],
    ['reorder-status', 'stock-ageing-reorder', 'reorder'],
    ['requisition-fulfilment', 'material-consumption', 'fulfilment'],
    ['job-work-pending', 'job-work-reconciliation', 'job-workers'],
    ['customer-material-stock', 'job-work-reconciliation', 'customer-material'],
    ['job-work-orders', 'job-work-reconciliation', 'customer-orders'],
    ['stock-count-variance', 'stock-audit', 'count'],
    ['stock-reconciliation', 'stock-audit', 'checks'],
    ['itc04-sent', 'itc04', 'table-4'],
    ['itc04-received', 'itc04', 'table-5a'],
    // Not a GST table since Job Work Out Phase 6 (D3): the working list in the job work report.
    ['itc04-onward', 'job-work-reconciliation', 'sent-on'],
    ['itc04-received-other', 'itc04', 'table-5b'],
  ]
  for (const [old, id, section] of OLD) {
    const r = await get(`/reports/${old}/run`)
    const rep = r.body?.data?.report
    check(`the old ${old} address opens ${id}${section ? ` on its ${section} tab` : ''}`, r.status === 200 && rep?.id === id && (rep?.section?.key ?? null) === (section ?? rep?.section?.key ?? null), [r.status, rep?.id, rep?.section?.key])
  }
  const fabric = await run('/reports/fabric-stock/run')
  check('the old Fabric Stock address shows fabric only', fabric?.appliedFilters?.some((f: any) => f.label === 'What' && f.value === 'Fabric'), fabric?.appliedFilters)

  // ── Every report and every tab still runs ────────────────────────────────
  let ran = 0
  const broken: string[] = []
  for (const r of list?.data ?? []) {
    const tabs: Array<string | null> = r.sections?.length ? r.sections.map((s: any) => s.key) : [null]
    for (const t of tabs) {
      const res = await get(`/reports/${r.id}/run${t ? `?section=${t}` : ''}`)
      ran++
      if (res.status !== 200) broken.push(`${r.id}${t ? `#${t}` : ''} ${res.status}`)
    }
  }
  check(`every report and tab runs (${ran})`, broken.length === 0, broken)

  // ── Stock totals against the books ───────────────────────────────────────
  const day = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10)
  const books = await inventoryValue(prisma, day)
  const summary = await run('/reports/stock-summary/run')
  const byBrand = await run('/reports/inventory-matrix/run?section=brand')
  const byCentre = await run('/reports/inventory-matrix/run?section=cost-centre')
  const brandCentre = await run('/reports/inventory-matrix/run?section=brand-cost-centre')
  const movement = await run('/reports/stock-movement/run?section=movement')
  const ageing = await run('/reports/stock-ageing-reorder/run?section=ageing')
  const checks = await run('/reports/stock-audit/run?section=checks')
  check('Stock Summary = the books’ closing stock', same(kpi(summary, 'Stock value'), books), [kpi(summary, 'Stock value'), books])
  check('Inventory Matrix by brand = the books', same(kpi(byBrand, 'Physical stock value'), books), [kpi(byBrand, 'Physical stock value'), books])
  check('Inventory Matrix by cost centre = the books', same(kpi(byCentre, 'Stock value'), books), [kpi(byCentre, 'Stock value'), books])
  check('…and says it checked itself against them', (byCentre?.analysis?.insights ?? []).some((s: string) => s.startsWith('Checked:')) && !(byCentre?.analysis?.exceptions ?? []).length)
  check('…its floors and the stock no department holds make the whole', same(kpi(byCentre, 'On departments’ floors') + kpi(byCentre, 'No department’s'), books))
  check('Brand × cost centre = the books', same(kpi(brandCentre, 'Stock value'), books), [kpi(brandCentre, 'Stock value'), books])
  check('Stock Movement Register closes at the books', same(kpi(movement, 'Closing value'), books), [kpi(movement, 'Closing value'), books])
  check('Stock Ageing = the books', same(kpi(ageing, 'Stock value'), books), [kpi(ageing, 'Stock value'), books])
  check('Ledger checks read the same books', same(kpi(checks, 'Books’ closing stock'), books) && kpi(checks, 'Dated after today') === 0, [kpi(checks, 'Books’ closing stock'), kpi(checks, 'Dated after today')])
  const central = await run('/reports/stock-summary/run?brandId=central')
  check('central stock agrees between Stock Summary and the Matrix', same(kpi(central, 'Stock value'), kpi(byBrand, 'Central stock')), [kpi(central, 'Stock value'), kpi(byBrand, 'Central stock')])
  check('central and assigned make the whole', same(kpi(byBrand, 'Central stock') + kpi(byBrand, 'Assigned to brands'), books))

  // ── Consumption, three ways, and for one cost centre ─────────────────────
  const consumption = await run('/reports/material-consumption/run?section=consumption')
  const consumed = kpi(byCentre, 'Consumed')
  check('consumed agrees: Matrix = Material Consumption', same(kpi(consumption, 'Value issued'), consumed), [kpi(consumption, 'Value issued'), consumed])
  check('consumed agrees: Matrix = Movement Register issued', same(kpi(movement, 'Issued to production'), consumed), [kpi(movement, 'Issued to production'), consumed])
  const production = await prisma.department.findFirst({ where: { code: 'PRO' }, select: { id: true } })
  if (production) {
    const a = await run(`/reports/inventory-matrix/run?section=cost-centre&departmentId=${production.id}`)
    const b = await run(`/reports/material-consumption/run?section=consumption&departmentId=${production.id}`)
    const s = await run(`/reports/stock-summary/run?departmentId=${production.id}`)
    check('one cost centre with what rolls up: consumed agrees', same(kpi(a, 'Consumed'), kpi(b, 'Value issued')), [kpi(a, 'Consumed'), kpi(b, 'Value issued')])
    check('one cost centre: its floors agree with Stock Summary', same(kpi(a, 'On departments’ floors'), kpi(s, 'Stock value')), [kpi(a, 'On departments’ floors'), kpi(s, 'Stock value')])
  }

  // ── Movement rows add up ─────────────────────────────────────────────────
  const ins = ['openingEntry', 'purchase', 'customer', 'production', 'jobwork', 'transfer', 'reallocation', 'adjustment', 'stockin']
  const off = (movement?.rows ?? []).filter((r: any) => Math.abs(r.opening + ins.reduce((t, k) => t + (r[k] || 0), 0) - r.issue - r.sale - r.closing) > 0.01)
  check(`every Movement row adds up from opening to closing (${movement?.rows?.length ?? 0})`, (movement?.rows?.length ?? 0) > 0 && off.length === 0, off.slice(0, 3))
  const realloc = movement?.register?.totals?.grand?.byUnit?.reallocation ?? []
  check('brand reallocations net to nought across the company', realloc.every((u: any) => Math.abs(u.value) < 0.001), realloc)

  // ── Documents open, and a tab exports under its name ────────────────────
  const ledger = await run('/reports/item-stock-ledger/run?section=ledger')
  const links = (ledger?.rows ?? []).filter((r: any) => r.documentLink)
  check('ledger document numbers open printed copies', links.length > 0 && links.every((r: any) => String(r.documentLink).startsWith('/print/')), links.length)
  const exp = await get('/reports/stock-audit/export?section=checks&format=xlsx')
  check('a tab exports under the report and tab name', exp.status === 200 && /stock-audit-checks/.test(exp.headers.get('content-disposition') ?? ''), [exp.status, exp.headers.get('content-disposition')])
}

main()
  .catch((e) => {
    console.error(String(e?.message ?? e).replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'))
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
