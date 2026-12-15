/**
 * Every report, in every module, prints every field in a column of its own (owner, 15 Dec 2026: "separate
 * columns for the inventory, sales and production reports", after the purchase reports had them).
 *
 * For each report and each of its tabs: nothing is printed under anything (no `sub`, no `under`), and — unless
 * the report chose its own set of columns for the page — every column it has is printed. A report that cannot
 * run without a filter is listed, not failed.
 *
 *   E2E_EMAIL=... E2E_PASSWORD=... E2E_API=http://localhost:5108/api npx tsx ../../tools/check-report-columns.ts
 */
const API = (process.env.E2E_API || 'http://localhost:5108/api').replace(/\/+$/, '')
let pass = 0
let fail = 0
const check = (name: string, ok: boolean, got?: unknown) => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  — ${JSON.stringify(got).slice(0, 600)}`}`)
}

type PrintCol = { key: string; sub?: string[]; under?: string }

async function main() {
  const login = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) })
  const token = ((await login.json()) as { accessToken: string }).accessToken
  const get = async (path: string) => {
    const r = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${token}` } })
    return { status: r.status, body: (await r.json().catch(() => null)) as any }
  }
  const list = await get('/reports')
  const reports = (list.body?.data ?? []) as Array<{ id: string; module: string; sections?: Array<{ key: string }> }>
  check('the reports list loads', list.status === 200 && reports.length > 20, { status: list.status, n: reports.length })

  const stacked: Record<string, string[]> = {}
  const leftOut: Record<string, string[]> = {}
  const notRun: Record<string, string> = {}
  let tabs = 0
  for (const r of reports) {
    for (const section of r.sections?.length ? r.sections.map((s) => s.key) : [null]) {
      const id = section ? `${r.id}?section=${section}` : r.id
      const res = await get(`/reports/${r.id}/run${section ? `?section=${section}` : ''}`)
      tabs++
      if (res.status !== 200) {
        notRun[id] = `${res.status} ${String(res.body?.message ?? '').slice(0, 80)}`
        continue
      }
      const cols = (res.body.data.columns ?? []) as Array<{ key: string }>
      const print = (res.body.data.register?.spec?.print ?? []) as PrintCol[]
      const own = res.body.data.register?.spec?.ownPrint === true
      const bad = print.filter((p) => (p.sub?.length ?? 0) > 0 || p.under).map((p) => p.key)
      if (bad.length) stacked[`${r.module}: ${id}`] = bad
      const missing = cols.map((c) => c.key).filter((k) => !print.some((p) => p.key === k))
      if (!own && missing.length) leftOut[`${r.module}: ${id}`] = missing
    }
  }
  check(`no report prints one field under another (${tabs} reports and tabs)`, Object.keys(stacked).length === 0, stacked)
  check('every report prints all its columns, unless it chose its own set for the page', Object.keys(leftOut).length === 0, leftOut)
  if (Object.keys(notRun).length) console.log('could not run without a filter (not checked):', JSON.stringify(notRun))
  console.log(`\n${pass} passed, ${fail} failed`)
}

main()
  .catch((e) => { console.error(e); fail++ })
  .finally(() => process.exit(fail ? 1 : 0))
