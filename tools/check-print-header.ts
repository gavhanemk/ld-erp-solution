/**
 * The shared letterhead door every module's "preview before save" reads (15 Dec 2026,
 * docs/superpowers/specs/2026-12-15-preview-before-save-design.md).
 *
 *   GET /api/print-header/:docType → the letterhead and template a document prints with,
 *   only for a document code the map knows, only to somebody who can view its module.
 *
 * Writes a ZZTEST role and user to the test copy for the permission case and deletes them
 * after; refuses any database that is not the local test copy.
 *
 *   DATABASE_URL=<test copy> E2E_EMAIL=... E2E_PASSWORD=... E2E_API=http://localhost:5108/api \
 *     npx tsx ../../tools/check-print-header.ts
 */
import { randomBytes } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'

const API = (process.env.E2E_API || 'http://localhost:5108/api').replace(/\/+$/, '')
if (!/localhost:5433\/lderp_(register|demo)/.test(process.env.DATABASE_URL ?? '')) {
  console.error('Refusing to run: DATABASE_URL is not a local test copy.')
  process.exit(2)
}
const prisma = new PrismaClient()
let pass = 0
let fail = 0
const check = (name: string, ok: boolean, got?: unknown) => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  — ${JSON.stringify(got).slice(0, 400)}`}`)
}

async function login(email: string, password: string) {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
  return ((await r.json()) as { accessToken?: string }).accessToken ?? ''
}
async function header(token: string, code: string) {
  const r = await fetch(`${API}/print-header/${code}`, { headers: { authorization: `Bearer ${token}` } })
  return { status: r.status, body: (await r.json().catch(() => null)) as any }
}

async function main() {
  const token = await login(process.env.E2E_EMAIL!, process.env.E2E_PASSWORD!)
  for (const code of ['INV', 'QT', 'SO', 'DC', 'CN', 'RCPT', 'CMR', 'PO', 'CGRN', 'JW', 'JWO', 'JWB']) {
    const r = await header(token, code)
    check(`${code}: the letterhead and its own template`, r.status === 200 && r.body?.data?.template?.docType === code && !!r.body?.data?.company?.name, { status: r.status, msg: r.body?.message, docType: r.body?.data?.template?.docType })
  }
  const unknown = await header(token, 'NOPE')
  check('an unknown document code is 404', unknown.status === 404, { status: unknown.status })

  // Somebody who may view Purchase and nothing else: Purchase's letterhead yes, Sales' no.
  const stamp = Date.now().toString().slice(-6)
  const password = randomBytes(12).toString('hex')
  const perm = await prisma.permission.upsert({ where: { module_action: { module: 'purchase', action: 'view' } }, update: {}, create: { module: 'purchase', action: 'view' } })
  const role = await prisma.role.create({ data: { name: `ZZTEST print header ${stamp}`, permissions: { create: [{ permissionId: perm.id }] } } })
  const user = await prisma.user.create({ data: { name: `ZZTEST print header ${stamp}`, email: `zztest.ph.${stamp}@example.test`, passwordHash: await bcrypt.hash(password, 10), roleId: role.id } })
  try {
    const t = await login(user.email!, password)
    const inv = await header(t, 'INV')
    const po = await header(t, 'PO')
    check('without Sales view, a Sales letterhead is 403; Purchase still opens', !!t && inv.status === 403 && po.status === 200, { login: !!t, inv: inv.status, po: po.status })
  } finally {
    await prisma.user.delete({ where: { id: user.id } })
    await prisma.role.delete({ where: { id: role.id } })
  }
  console.log(`\n${pass} passed, ${fail} failed`)
}

main()
  .catch((e) => { console.error(e); fail++ })
  .finally(async () => { await prisma.$disconnect(); process.exit(fail ? 1 : 0) })
