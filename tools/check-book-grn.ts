/**
 * Checks Book GRN — one goods receipt against several POs of one supplier
 * (design: docs/superpowers/specs/2026-12-11-book-grn-multi-po-design.md) — against a
 * running API and the private test copy `lderp_register` only. Refuses any other
 * database. Each run makes its own ZZTEST items, orders and receipts, named with the time.
 * From apps/api:
 *
 *   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_register?schema=ld_erp" \
 *   E2E_EMAIL=... E2E_PASSWORD=... E2E_API=http://localhost:5108/api \
 *   npx tsx ../../tools/check-book-grn.ts [--only=schema,create,lots,challan,once,correct,reads,bills,chain]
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
let token = ''
export async function call(method: string, path: string, body?: unknown): Promise<Res> {
  const r = await fetch(`${API}${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  let j: any = null
  try { j = await r.json() } catch {}
  return { status: r.status, body: j }
}
async function login(email: string, password: string) {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
  const j: any = await r.json().catch(() => null)
  return (j?.accessToken ?? j?.data?.accessToken ?? '') as string
}
/** Runs `fn` inside a transaction that is always rolled back: what it writes never stays. */
async function rolledBack<T>(fn: (tx: any) => Promise<T>): Promise<T> {
  const SENTINEL = Symbol('rollback')
  let out: T | undefined
  try {
    await prisma.$transaction(async (tx) => {
      out = await fn(tx)
      throw SENTINEL
    })
  } catch (e) {
    if (e !== SENTINEL) throw e
  }
  return out as T
}
const n = (rows: Array<{ n: number | bigint }>) => Number(rows[0]?.n ?? -1)

// ── schema: the database change (Task 1) ─────────────────────────────────────

async function schemaSection() {
  console.log('\n── schema')
  try {
    const missing = n(await prisma.$queryRawUnsafe(`SELECT count(*)::int AS n FROM ld_erp.grn WHERE "supplierId" IS NULL`))
    const differ = n(await prisma.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM ld_erp.grn g JOIN ld_erp.purchase_orders p ON p.id = g."poId" WHERE g."supplierId" IS DISTINCT FROM p."supplierId"`))
    check("every GRN has supplierId = its PO's supplierId", missing === 0 && differ === 0, { missing, differ })
  } catch (e) { check("every GRN has supplierId = its PO's supplierId", false, String(e).slice(0, 200)) }

  try {
    const po = (await prisma.$queryRawUnsafe<Array<{ id: string; supplierId: string }>>(
      `SELECT id, "supplierId" FROM ld_erp.purchase_orders WHERE "deletedAt" IS NULL LIMIT 1`))[0]
    const got = await rolledBack(async (tx) => {
      await tx.$executeRawUnsafe(
        `INSERT INTO ld_erp.grn (id, "grnNumber", "poId", "updatedAt") VALUES ('zztest-trigger', 'ZZTEST-TRIGGER', $1, now())`, po.id)
      return (await tx.$queryRawUnsafe(`SELECT "supplierId" FROM ld_erp.grn WHERE id = 'zztest-trigger'`))[0]?.supplierId as string | null
    })
    check("inserting a GRN without supplierId takes the PO's supplier", got === po.supplierId, { got, want: po.supplierId })
  } catch (e) { check("inserting a GRN without supplierId takes the PO's supplier", false, String(e).slice(0, 200)) }

  try {
    const sup = (await prisma.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM ld_erp.suppliers LIMIT 1`))[0]
    const got = await rolledBack(async (tx) => {
      await tx.$executeRawUnsafe(
        `INSERT INTO ld_erp.grn (id, "grnNumber", "poId", "supplierId", "updatedAt") VALUES ('zztest-nopo', 'ZZTEST-NOPO', NULL, $1, now())`, sup.id)
      return (await tx.$queryRawUnsafe(`SELECT "poId", "supplierId" FROM ld_erp.grn WHERE id = 'zztest-nopo'`))[0]
    })
    check('grn.poId accepts NULL', !!got && got.poId === null && got.supplierId === sup.id, got)
  } catch (e) { check('grn.poId accepts NULL', false, String(e).slice(0, 200)) }

  try {
    const unmatched = n(await prisma.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM ld_erp.grn g WHERE g."lotNo" IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM ld_erp.grn_po_lots l WHERE l."grnId" = g.id AND l."lotNo" = g."lotNo" AND l."poId" = g."poId" AND l."lotSeq" = g."lotSeq")`))
    check('every GRN with a lotNo has a grn_po_lots row with that lotNo and its poId and lotSeq', unmatched === 0, { unmatched })
  } catch (e) { check('every GRN with a lotNo has a grn_po_lots row with that lotNo and its poId and lotSeq', false, String(e).slice(0, 200)) }
}

async function main() {
  const db = process.env.DATABASE_URL ?? ''
  if (!/localhost:5433\/lderp_register\b/.test(db)) { console.error('Refusing to run: DATABASE_URL is not the private test copy lderp_register.'); process.exitCode = 2; return }
  if (!['localhost', '127.0.0.1'].includes(new URL(API).hostname)) { console.error(`Refusing to run: ${API} is not a local test API.`); process.exitCode = 2; return }
  token = await login(process.env.E2E_EMAIL ?? '', process.env.E2E_PASSWORD ?? '')
  if (!token) throw new Error('login failed')

  if (runs('schema')) await schemaSection()

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1 })
  .finally(() => prisma.$disconnect())

void call
