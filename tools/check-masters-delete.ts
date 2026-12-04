/**
 * Delete for good on every master (3 Dec 2026, the owner: "delete option in
 * the entire masters module … only admin and superadmin"). On the demo
 * database only, through the API, with ZZTEST data:
 *   - a customer, a supplier and an item nothing uses are deleted by an
 *     Admin, each with an audit row, and gone;
 *   - an item with stock is refused, named ("… stock ledger entries"), and
 *     stays; delete-check says the same beforehand;
 *   - a non-admin is refused (403) on delete-check and on delete, and the
 *     record stays; a plain DELETE still only deactivates.
 *
 * From apps/api, with the branch API running on the demo:
 *   DATABASE_URL=<demo> E2E_API=… E2E_EMAIL=… E2E_PASSWORD=… E2E_BUYER_EMAIL=… E2E_BUYER_PASSWORD=… npx tsx ../../tools/check-masters-delete.ts
 */
import { randomUUID } from 'node:crypto'
import { prisma } from '../packages/database/src/index'

const API = (process.env.E2E_API || 'http://localhost:5105/api').replace(/\/+$/, '')
let pass = 0
let fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 600)}` : ''}`)
}
type Res = { status: number; body: any }
async function login(email: string, password: string) {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }).then((x) => x.json())
  return r.accessToken as string | undefined
}
async function call(token: string, method: string, path: string, body?: unknown): Promise<Res> {
  const r = await fetch(`${API}${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  let j: any = null
  try {
    j = await r.json()
  } catch {}
  return { status: r.status, body: j }
}
const okay = (r: Res) => r.status >= 200 && r.status < 300

async function main() {
  const { E2E_EMAIL, E2E_PASSWORD, E2E_BUYER_EMAIL, E2E_BUYER_PASSWORD } = process.env
  if (!E2E_EMAIL || !E2E_PASSWORD) {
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
  const admin = await login(E2E_EMAIL, E2E_PASSWORD)
  if (!admin) throw new Error('admin login failed')
  const run = randomUUID().slice(0, 4).toUpperCase()

  // ── 1. Unused masters: deleted for good ──
  const cust = await call(admin, 'POST', '/masters/customers', { name: `ZZTEST Delete Customer ${run}`, type: 'DOMESTIC' })
  const sup = await call(admin, 'POST', '/masters/suppliers', { name: `ZZTEST Delete Supplier ${run}` })
  const uom = await prisma.uOM.findFirst({ where: { symbol: { in: ['pcs', 'PCS', 'Pcs'] } }, select: { id: true } })
  const cat = await prisma.itemCategory.findFirst({ where: { name: 'Trims & Accessories', isActive: true, parentId: { not: null } }, select: { id: true } })
  const item = await call(admin, 'POST', '/masters/items', { name: `ZZTEST Delete Item ${run}`, uomId: uom!.id, categoryId: cat!.id })
  check('set-up: a ZZTEST customer, supplier and item', okay(cust) && okay(sup) && okay(item), [cust.status, cust.body?.message, sup.status, sup.body?.message, item.status, item.body?.message])

  for (const [label, resource, id, model] of [
    ['customer', 'customers', cust.body?.data?.id, 'customer'],
    ['supplier', 'suppliers', sup.body?.data?.id, 'supplier'],
    ['item', 'items', item.body?.data?.id, 'item'],
  ] as const) {
    if (!id) continue
    const before = await call(admin, 'GET', `/masters/${resource}/${id}/delete-check`)
    check(`1. ${label} nothing uses: delete-check finds nothing in the way`, okay(before) && (before.body?.data?.refuse ?? []).length === 0, [before.status, before.body])
    const del = await call(admin, 'DELETE', `/masters/${resource}/${id}?permanent=true`)
    const gone = await (prisma as any)[model].findUnique({ where: { id } })
    check(`   …deleted for good by an Admin`, okay(del) && !gone, [del.status, del.body])
    const audit = await prisma.auditLog.count({ where: { action: 'DELETE', entityId: id } })
    check(`   …with an audit row`, audit === 1, audit)
  }

  // ── 2. A used master: refused, named, kept ──
  const used = await prisma.stockLedger.findFirst({ where: { item: { parentItemId: null, isActive: true } }, select: { itemId: true, item: { select: { code: true } } } })
  if (used) {
    const pre = await call(admin, 'GET', `/masters/items/${used.itemId}/delete-check`)
    const words = (pre.body?.data?.refuse ?? []).join(', ')
    check(`2. ${used.item.code} (has stock): delete-check names what uses it`, okay(pre) && /stock ledger entr/.test(words), [pre.status, pre.body])
    const del = await call(admin, 'DELETE', `/masters/items/${used.itemId}?permanent=true`)
    const still = await prisma.item.findUnique({ where: { id: used.itemId }, select: { id: true } })
    check('   …delete refused (409) and the item stays', del.status === 409 && !!still, [del.status, del.body])
  } else {
    check('2. (no item with stock on the demo to try)', true)
  }

  // ── 3. Not an Admin: refused; plain DELETE still deactivates ──
  if (E2E_BUYER_EMAIL && E2E_BUYER_PASSWORD) {
    const buyer = await login(E2E_BUYER_EMAIL, E2E_BUYER_PASSWORD)
    const c2 = await call(admin, 'POST', '/masters/customers', { name: `ZZTEST Delete Customer B ${run}`, type: 'DOMESTIC' })
    const id = c2.body?.data?.id
    if (buyer && id) {
      const chk = await call(buyer, 'GET', `/masters/customers/${id}/delete-check`)
      const del = await call(buyer, 'DELETE', `/masters/customers/${id}?permanent=true`)
      const still = await prisma.customer.findUnique({ where: { id }, select: { id: true } })
      check('3. a non-admin is refused on delete-check and delete (403); the customer stays', chk.status === 403 && del.status === 403 && !!still, [chk.status, chk.body?.message, del.status, del.body?.message])
      const off = await call(admin, 'DELETE', `/masters/customers/${id}`)
      const row = await prisma.customer.findUnique({ where: { id }, select: { isActive: true } })
      check('   a plain DELETE (no ?permanent) still only deactivates', okay(off) && row?.isActive === false, [off.status, row])
    } else {
      check('3. (buyer login or set-up failed)', false, [Boolean(buyer), c2.status, c2.body?.message])
    }
  } else {
    check('3. (no buyer login given: non-admin case not run)', true)
  }

  // ── 4. Bill of Materials: one nothing uses deleted; one an MO uses refused ──
  const style = await prisma.style.findFirst({ where: { NOT: { brand: { name: { contains: 'VHAGAR', mode: 'insensitive' } } } }, select: { id: true, code: true } })
  if (style) {
    const bom = await prisma.bOM.create({ data: { styleId: style.id, version: `ZZ${run}`, color: `ZZTEST ${run}` }, select: { id: true } })
    const del = await call(admin, 'DELETE', `/masters/bom/${bom.id}?permanent=true`)
    const gone = await prisma.bOM.findUnique({ where: { id: bom.id } })
    check(`4. a BOM nothing uses (${style.code} ZZTEST) is deleted for good by an Admin`, okay(del) && !gone, [del.status, del.body])
  } else {
    check('4. (no style on the demo to make a BOM for)', true)
  }
  const usedBom = await prisma.mOLine.findFirst({ where: { bomId: { not: null } }, select: { bomId: true } })
  if (usedBom?.bomId) {
    const del = await call(admin, 'DELETE', `/masters/bom/${usedBom.bomId}?permanent=true`)
    const still = await prisma.bOM.findUnique({ where: { id: usedBom.bomId }, select: { id: true } })
    check('   a BOM an MO uses is refused (409), named, and kept', del.status === 409 && /used by/.test(del.body?.message ?? '') && !!still, [del.status, del.body?.message])
  } else {
    check('   (no BOM used by an MO on the demo to try)', true)
  }

  // ── 5. Not an Admin: no BOM or routing deleted for good ──
  if (E2E_BUYER_EMAIL && E2E_BUYER_PASSWORD) {
    const buyer = await login(E2E_BUYER_EMAIL, E2E_BUYER_PASSWORD)
    const anyBom = await prisma.bOM.findFirst({ select: { id: true } })
    const anyRouting = await prisma.routing.findFirst({ select: { id: true } })
    if (buyer && anyBom && anyRouting) {
      const b = await call(buyer, 'DELETE', `/masters/bom/${anyBom.id}?permanent=true`)
      const r = await call(buyer, 'DELETE', `/masters/routings/${anyRouting.id}`)
      const kept = (await prisma.bOM.count({ where: { id: anyBom.id } })) + (await prisma.routing.count({ where: { id: anyRouting.id } }))
      check('5. a non-admin is refused (403) on a BOM and a routing; both stay', b.status === 403 && r.status === 403 && kept === 2, [b.status, b.body?.message, r.status, r.body?.message])
    }
  }

  console.log(`\n${pass} passed, ${fail} failed (run ${run})`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => {
    console.error(String(e?.message ?? e).replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'))
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
