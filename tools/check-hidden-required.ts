/**
 * Master forms that hide a box depending on other choices: when the box is
 * shown and required, the server refuses a save without it — whatever the
 * screen did or did not check. Since 11 Dec 2026 the form no longer asks for
 * a hidden must-fill box (a store's job worker when it is not a job work
 * store), and a hidden box is always sent as null, so the server is the gate.
 *
 * Every hideable required box, from apps/web (showIf + required / mustFill):
 *   Warehouses      jobWorkerId (kind = Job work)          JOB_WORKER_REQUIRED
 *   Items           styleId     (a finished good)          STYLE_REQUIRED
 *   Items           color       (a finished-good variant)  COLOUR_REQUIRED
 *   Extra Charges   defaultGstMode (on purchases)          refused when blank
 *                   defaultHsnCodeId (GST by HSN / SAC)    NO_DEFAULT_HSN
 * and, for each, that the form's own "hidden" payload still saves.
 *
 * Against a running API and the demo database (lderp_demo) only; refuses any
 * other. Touches only ZZTEST records. From apps/api:
 *
 *   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_demo?schema=ld_erp" \
 *   E2E_EMAIL=... E2E_PASSWORD=... E2E_API=http://localhost:5114/api npx tsx ../../tools/check-hidden-required.ts
 */
import { prisma } from '../packages/database/src/index'

const API = (process.env.E2E_API || 'http://localhost:5114/api').replace(/\/+$/, '')
let pass = 0, fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 600)}` : ''}`)
}
type Res = { status: number; body: any }
const okay = (r: Res) => r.status >= 200 && r.status < 300
const refused = (r: Res, code?: string) => r.status >= 400 && r.status < 500 && (!code || r.body?.code === code)
let token = ''
async function call(method: string, path: string, body?: unknown): Promise<Res> {
  const r = await fetch(`${API}${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) })
  let j: any = null
  try { j = await r.json() } catch {}
  return { status: r.status, body: j }
}
const said = (r: Res) => ({ status: r.status, code: r.body?.code, message: r.body?.message })

async function main() {
  const email = process.env.E2E_EMAIL
  const password = process.env.E2E_PASSWORD
  if (!email || !password) { console.error('Set E2E_EMAIL and E2E_PASSWORD.'); process.exitCode = 2; return }
  const [{ current_database: dbName }] = await prisma.$queryRaw<{ current_database: string }[]>`select current_database()`
  if (dbName !== 'lderp_demo') { console.error('Refusing to run: not lderp_demo.'); process.exitCode = 2; return }
  const login = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }).then((r) => r.json())
  token = login.accessToken ?? login.data?.accessToken
  if (!token) throw new Error('login failed')
  const stamp = Date.now().toString().slice(-6)

  // ── Warehouses: a job work store names its job worker ──
  console.log('\nWarehouses — "Job worker" shows only when the kind is Job work')
  const worker = await prisma.supplier.findFirst({ where: { name: { startsWith: 'ZZTEST JW Unit' }, isJobWorker: true, isActive: true }, select: { id: true, name: true } })
  const notWorker = await prisma.supplier.findFirst({ where: { name: { startsWith: 'ZZTEST' }, isJobWorker: false, isActive: true }, select: { id: true } })
  if (!worker) throw new Error('A ZZTEST job worker is needed (run check-job-work-out first)')
  const jwName = `ZZTEST Hidden Check JW Store ${stamp}`
  let r = await call('POST', '/masters/warehouses', { name: jwName, kind: 'JOB_WORK', jobWorkerId: null, distanceKm: null })
  check('job work store with the job worker blank is refused', refused(r, 'JOB_WORKER_REQUIRED'), said(r))
  r = await call('POST', '/masters/warehouses', { name: jwName, kind: 'JOB_WORK' })
  check('job work store with the job worker left out is refused', refused(r, 'JOB_WORKER_REQUIRED'), said(r))
  if (notWorker) {
    r = await call('POST', '/masters/warehouses', { name: jwName, kind: 'JOB_WORK', jobWorkerId: notWorker.id })
    check('job work store naming a supplier who is not a job worker is refused', refused(r, 'NOT_JOB_WORKER'), said(r))
  }
  r = await call('POST', '/masters/warehouses', { name: jwName, kind: 'GENERAL', jobWorkerId: worker.id })
  check('an ordinary store naming a job worker is refused', refused(r, 'NOT_JOB_WORK_STORE'), said(r))
  const jwStore = await prisma.warehouse.findFirst({ where: { kind: 'JOB_WORK', jobWorkerId: worker.id, isActive: true }, select: { id: true, jobWorkerId: true } })
  if (jwStore) {
    r = await call('PATCH', `/masters/warehouses/${jwStore.id}`, { jobWorkerId: null })
    const still = await prisma.warehouse.findUniqueOrThrow({ where: { id: jwStore.id }, select: { jobWorkerId: true } })
    check("clearing an existing job work store's job worker is refused, and it keeps them", refused(r, 'JOB_WORKER_REQUIRED') && still.jobWorkerId === jwStore.jobWorkerId, said(r))
  }
  // The form's payload for an ordinary store: the hidden job worker and distance sent as null.
  // Made fresh each run and removed after, so every run makes the same checks.
  const plainName = `ZZTEST Hidden Check Store ${stamp}`
  r = await call('POST', '/masters/warehouses', { name: plainName, kind: 'GENERAL', jobWorkerId: null, distanceKm: null })
  check('an ordinary store saves with the hidden job worker sent as null', okay(r), said(r))
  const plainId: string | undefined = r.body?.data?.id
  r = plainId ? await call('PATCH', `/masters/warehouses/${plainId}`, { name: plainName, kind: 'GENERAL', jobWorkerId: null, distanceKm: null }) : r
  check('an ordinary store edits with the hidden job worker sent as null', Boolean(plainId) && okay(r), said(r))
  if (plainId) await prisma.warehouse.delete({ where: { id: plainId } })

  // ── Items: a finished good is a style; its variants are colours ──
  console.log('\nItems — "Style" shows for a finished good, "Colour" for a finished-good variant')
  // Its own categories, made the first time (12 Dec 2026): picking the first one on a shared demo found
  // another session's fabric category one day, where an item's style is dropped rather than refused.
  const ownCategory = async (name: string, itemGroup: 'FINISHED_GOODS' | 'RAW_MATERIALS') => {
    const root = await prisma.itemCategory.findFirst({ where: { parentId: null, itemGroup }, orderBy: { name: 'asc' }, select: { id: true } })
    return prisma.itemCategory.upsert({ where: { name }, create: { name, itemGroup, parentId: root?.id ?? null }, update: { isActive: true, itemGroup }, select: { id: true } })
  }
  const fgCategory = await ownCategory('ZZTEST Hidden Check Garments', 'FINISHED_GOODS')
  const rawCategory = await ownCategory('ZZTEST Hidden Check Trims', 'RAW_MATERIALS')
  const pcs = await prisma.uOM.findFirst({ where: { symbol: { in: ['pcs', 'PCS', 'Pcs'] } }, select: { id: true } })
  // LD's demo shirt, as the other checks use; never VHAGAR's.
  const style = await prisma.style.findFirst({ where: { code: 'LD-SH-2601' }, select: { id: true } })
  if (!fgCategory || !pcs) throw new Error('A finished-goods category and the pcs unit are needed')
  r = await call('POST', '/masters/items', { name: `ZZTEST Hidden FG ${stamp}`, categoryId: fgCategory.id, uomId: pcs.id, styleId: null })
  check('a finished good with the style blank is refused', refused(r, 'STYLE_REQUIRED'), said(r))
  r = await call('POST', '/masters/items', { name: `ZZTEST Hidden FG ${stamp}`, categoryId: fgCategory.id, uomId: pcs.id, variantColours: ['White'] })
  check('a finished good with colours ticked but no style is refused', refused(r, 'STYLE_REQUIRED'), said(r))
  if (rawCategory && style) {
    r = await call('POST', '/masters/items', { name: `ZZTEST Hidden Raw ${stamp}`, categoryId: rawCategory.id, uomId: pcs.id, styleId: style.id })
    check('a raw material carrying a style is refused, not saved with it', refused(r, 'STYLE_COLOR_NOT_ALLOWED'), said(r))
  }
  const variant = await prisma.item.findFirst({
    where: { type: 'FINISHED_GOOD', parentItemId: { not: null }, color: { not: null }, name: { startsWith: 'ZZTEST' }, isActive: true },
    select: { id: true, color: true },
  })
  if (variant) {
    // A variant's colour comes from its parent (lib/itemMaster itemRules): an edit to it is dropped, never saved.
    r = await call('PATCH', `/masters/items/${variant.id}`, { color: null })
    const still = await prisma.item.findUniqueOrThrow({ where: { id: variant.id }, select: { color: true } })
    check("a finished-good variant's colour cannot be cleared: it keeps its parent's", still.color === variant.color, { ...said(r), color: still.color })
    r = await call('PATCH', `/masters/items/${variant.id}`, { color: '' })
    check('a finished-good variant with its colour blank is refused', refused(r), said(r))
  } else {
    check('a ZZTEST finished-good variant to try the colour on', false, 'none found: make a ZZTEST style item with colours first')
  }
  // One made before colours were variants: the style in one colour, no variants. Its colour is required.
  const single = await prisma.item.findFirst({
    where: { type: 'FINISHED_GOOD', parentItemId: null, color: { not: null }, variants: { none: {} }, name: { startsWith: 'ZZTEST' }, isActive: true },
    select: { id: true, color: true },
  })
  if (single) {
    r = await call('PATCH', `/masters/items/${single.id}`, { color: null })
    const still = await prisma.item.findUniqueOrThrow({ where: { id: single.id }, select: { color: true } })
    check('a one-colour finished good with its colour cleared is refused, and keeps it', refused(r, 'COLOUR_REQUIRED') && still.color === single.color, said(r))
  }

  // ── Extra Charges: purchase GST shows only when it is used on purchases ──
  console.log('\nExtra Charges — "Purchase GST source" shows when "On purchases" is ticked; "Usual SAC" when it is by HSN')
  const chargeName = `ZZTEST Hidden Check Charge ${stamp}`
  r = await call('POST', '/masters/charge-types', { name: chargeName, applyOnPurchase: true, defaultGstMode: '' })
  check('a purchase charge with the GST source blank is refused', refused(r), said(r))
  r = await call('POST', '/masters/charge-types', { name: chargeName, applyOnPurchase: true, defaultGstMode: 'HSN', defaultHsnCodeId: null })
  check('a purchase charge by HSN with no SAC picked is refused', refused(r, 'NO_DEFAULT_HSN'), said(r))
  // The form's payload for a sales-only charge: both purchase boxes hidden, sent as null.
  // Made fresh each run and removed after, so every run makes the same checks.
  const salesName = `ZZTEST Hidden Check Charge ${stamp}`
  r = await call('POST', '/masters/charge-types', { name: salesName, applyOnSale: true, applyOnPurchase: false, defaultGstMode: null, defaultHsnCodeId: null })
  check('a sales-only charge saves with the hidden purchase boxes sent as null', okay(r), said(r))
  const salesId: string | undefined = r.body?.data?.id
  r = salesId ? await call('PATCH', `/masters/charge-types/${salesId}`, { name: salesName, applyOnSale: true, applyOnPurchase: false, defaultGstMode: null, defaultHsnCodeId: null }) : r
  check('a sales-only charge edits with the hidden purchase boxes sent as null', Boolean(salesId) && okay(r), said(r))
  // Left out altogether (not from the form): the server starts it at "a % I set", a valid choice.
  r = salesId ? await call('PATCH', `/masters/charge-types/${salesId}`, { applyOnPurchase: true }) : r
  const now = salesId ? await prisma.chargeType.findUniqueOrThrow({ where: { id: salesId }, select: { defaultGstMode: true } }) : null
  check('ticking "On purchases" with the source left out keeps a valid source', okay(r) && ['MANUAL', 'HSN', 'INHERIT', 'NONE'].includes(String(now?.defaultGstMode)), { ...said(r), mode: now?.defaultGstMode })
  if (salesId) await prisma.chargeType.delete({ where: { id: salesId } })

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1 })
  .finally(() => prisma.$disconnect())
