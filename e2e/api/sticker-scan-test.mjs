// One scan for every sticker (GET /api/scan/:code, /lineage, /story) and the sticker link address
// (Settings → Company), on the DEMO API (E2E_API) and DEMO database (lderp_demo). Design: docs/16.
//
// Who may open what: the admin opens every kind; a store keeper (Inventory and Sales view, no
// Production, no Purchase) opens stickers, tags and challans but is refused bundles, lays and goods
// receipts; a floor viewer (Production view only) the other way round. In a history, an end the
// person may not open shows its kind and code only — no title, no quantity.
// The address: https only, nothing after it; changing a saved one waits for a confirmation and is
// audited. The demo's own address is put back at the end. Can run again and again.
import { API, demoDb, adminLogin, staffLogins, login, required, exit } from '../lib/demo.mjs'
const db = await demoDb()
const q = async (sql, p = []) => (await db.query(sql, p)).rows
if ((await q(`SELECT current_database() d`))[0].d !== 'lderp_demo') { console.log('Refusing to run: not lderp_demo.'); process.exit(2) }
const admin = await adminLogin(db)
const as = (token) => async (m, p, b) => {
  const r = await fetch(`${API}${p}`, { method: m, headers: { 'content-type': 'application/json', connection: 'close', authorization: `Bearer ${token}` }, body: b ? JSON.stringify(b) : undefined })
  let j = null; try { j = await r.json() } catch {}
  return { status: r.status, body: j }
}
let pass = 0, fail = 0
const check = (id, name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${id.padEnd(5)} ${name}${extra && !ok ? `  — ${extra}` : ''}`) }
const err = (r) => `${r.status} ${r.body?.code ?? ''} ${(r.body?.message ?? '').slice(0, 200)}`
const enc = encodeURIComponent

// ── Test users: the store keeper from the shared helper, and a floor viewer made here ──
const A = as(admin)
const { KEEPER } = await staffLogins(admin)
const password = process.env.E2E_STAFF_PASSWORD || required('E2E_PASSWORD')
const FLOOR_ROLE = 'ZZTEST Floor Viewer', FLOOR_EMAIL = 'zztest.floor@ldcottonmills.com'
const roles = (await A('GET', '/settings/roles')).body.data
let floorRole = roles.find((r) => r.name === FLOOR_ROLE)?.id
if (!floorRole) floorRole = (await A('POST', '/settings/roles', { name: FLOOR_ROLE, description: 'Demo test: sees the production floor, nothing else', permissions: ['production:view'] })).body?.data?.id
if (!(await q(`SELECT 1 FROM users WHERE email = $1`, [FLOOR_EMAIL])).length) await A('POST', '/settings/users', { name: 'ZZTEST Floor Viewer', email: FLOOR_EMAIL, password, roleId: floorRole })
const floorToken = await login(FLOOR_EMAIL, password)
if (!floorToken) { console.log(`setup failed: cannot sign in as ${FLOOR_EMAIL}`); await exit(1) }
const K = as(KEEPER), F = as(floorToken)

// ── What to scan: one of each, from the demo ──
const one = async (sql) => (await q(sql))[0]
const grnPkg = await one(`SELECT l."childCode" code, l."parentCode" grn FROM trace_links l WHERE l."eventType" = 'GRN' AND l."reversedAt" IS NULL LIMIT 1`)
const bundle = await one(`SELECT b.code, c."cutOrderNumber" lay FROM production_bundles b JOIN cutting_orders c ON c.id = b."cuttingOrderId" WHERE c.status <> 'CANCELLED' AND NOT c."isOpening" AND b."parentId" IS NULL AND b."washLotId" IS NULL ORDER BY b."createdAt" DESC LIMIT 1`) // a bundle cut in a lay (not an opening one), not a split or regrouped one
const garment = await one(`SELECT code FROM garments LIMIT 1`)
const dc = await one(`SELECT "dcNumber" n FROM delivery_challans WHERE "cancelledAt" IS NULL LIMIT 1`)
if (!grnPkg || !bundle || !garment || !dc) { console.log('setup failed: the demo needs a labelled GRN sticker, a bundle, a garment and a challan'); await exit(1) }

// ── The admin opens every kind ──
for (const [id, code, kind] of [['A1', grnPkg.code, 'PACKAGE'], ['A2', bundle.code, 'BUNDLE'], ['A3', bundle.lay, 'LAY'], ['A4', garment.code, 'GARMENT'], ['A5', grnPkg.grn, 'DOCUMENT'], ['A6', dc.n, 'DOCUMENT']]) {
  const r = await A('GET', `/scan/${enc(code)}`)
  check(id, `admin: ${code} opens as ${kind}`, r.status === 200 && r.body?.data?.kind === kind, err(r))
}
const up = await A('GET', `/scan/${enc(grnPkg.code)}/lineage?dir=up`)
const grnNode = up.body?.data?.steps?.find((s) => s.parent.code === grnPkg.grn)?.parent
check('A7', `admin: ${grnPkg.code}'s history names its receipt ${grnPkg.grn} in full`, grnNode && !grnNode.locked && grnNode.title === 'Goods receipt', JSON.stringify(up.body?.data?.steps?.[0] ?? err(up)))
const story = await A('GET', `/scan/${enc(bundle.code)}/story`)
check('A8', `admin: ${bundle.code}'s story comes from the floor ledger`, story.status === 200 && Array.isArray(story.body?.data?.steps) && story.body.data.steps.some((s) => s.title === 'Cut'), err(story))
const layStory = await A('GET', `/scan/${enc(bundle.lay)}/story`)
check('A9', `admin: ${bundle.lay}'s story lists its bundles`, layStory.status === 200 && layStory.body?.data?.bundles?.some((b) => b.code === bundle.code), err(layStory))
const nothing = await A('GET', `/scan/NO-SUCH-CODE-${Date.now()}`)
check('A10', 'an unknown code: 404 with what to do', nothing.status === 404 && /Check the sticker/.test(nothing.body?.message ?? ''), err(nothing))

// ── The store keeper: Inventory and Sales, not Production or Purchase ──
check('K1', 'keeper: a store sticker opens', (await K('GET', `/scan/${enc(grnPkg.code)}`)).status === 200)
check('K2', 'keeper: a garment tag opens', (await K('GET', `/scan/${enc(garment.code)}`)).status === 200)
check('K3', 'keeper: a delivery challan opens (Sales view)', (await K('GET', `/scan/${enc(dc.n)}`)).status === 200)
const kb = await K('GET', `/scan/${enc(bundle.code)}`)
check('K4', 'keeper: a bundle is refused, saying so', kb.status === 403 && /not allow you to open bundles/.test(kb.body?.message ?? ''), err(kb))
check('K5', 'keeper: a lay is refused', (await K('GET', `/scan/${enc(bundle.lay)}`)).status === 403)
check('K6', 'keeper: a goods receipt is refused (Purchase)', (await K('GET', `/scan/${enc(grnPkg.grn)}`)).status === 403)
check('K7', "keeper: a bundle's history is refused too", (await K('GET', `/scan/${enc(bundle.code)}/lineage?dir=up`)).status === 403)
const kup = await K('GET', `/scan/${enc(grnPkg.code)}/lineage?dir=up`)
const kstep = kup.body?.data?.steps?.find((s) => s.parent.code === grnPkg.grn)
check('K8', "keeper: in the sticker's history the receipt shows its kind and code only", kstep && kstep.parent.locked === true && kstep.parent.title === null && kstep.parent.kind === 'DOCUMENT' && kstep.qty === null && kstep.uom === null, JSON.stringify(kstep ?? err(kup)))
check('K9', '  … and the sticker end, which the keeper may open, keeps its title', kstep && kstep.child.locked === false && !!kstep.child.title, JSON.stringify(kstep?.child ?? ''))
const kscan = await K('GET', `/scan/${enc(grnPkg.code)}`)
const kfrom = kscan.body?.data?.cameFrom?.[0]
check('K10', "keeper: the scan's one step back is locked the same way", kfrom && kfrom.parent.locked && kfrom.parent.title === null && kfrom.qty === null, JSON.stringify(kfrom ?? err(kscan)))
check('K11', 'keeper: nothing about money in any answer', !/(rate|price|amount|value|cost)"\s*:/i.test(JSON.stringify([kscan.body, kup.body])))

// ── The floor viewer: Production only ──
check('F1', 'floor: a bundle opens', (await F('GET', `/scan/${enc(bundle.code)}`)).status === 200)
check('F2', 'floor: a lay opens', (await F('GET', `/scan/${enc(bundle.lay)}`)).status === 200)
check('F3', 'floor: a store sticker is refused', (await F('GET', `/scan/${enc(grnPkg.code)}`)).status === 403)
check('F4', 'floor: a garment tag is refused', (await F('GET', `/scan/${enc(garment.code)}`)).status === 403)
const fup = await F('GET', `/scan/${enc(bundle.code)}/lineage?dir=up`)
const flay = fup.body?.data?.steps?.find((s) => s.parent.kind === 'LAY')
check('F5', "floor: a bundle's history opens its lay in full", flay && !flay.parent.locked && /^Lay on /.test(flay.parent.title ?? ''), JSON.stringify(fup.body?.data?.steps ?? err(fup)))

// ── The sticker link address ──
const before = (await q(`SELECT "stickerLinkAddress" a FROM company LIMIT 1`))[0].a
const audits = async () => Number((await q(`SELECT count(*) n FROM audit_logs WHERE "entityType" = 'StickerLinkAddress'`))[0].n)
const set = (stickerLinkAddress, confirm) => A('PATCH', '/settings/company', confirm ? { stickerLinkAddress, confirmStickerLinkChange: true } : { stickerLinkAddress })
try {
  if (before) await set(null, true)
  const plain = await set('http://stickers.example.test')
  check('L1', 'an http address is refused', plain.status === 400, err(plain))
  const path = await set('https://stickers.example.test/erp')
  check('L2', 'an address with a path after it is refused', path.status === 400, err(path))
  const n0 = await audits()
  const first = await set('https://stickers.example.test/')
  check('L3', 'set for the first time: no confirmation needed, kept as its origin', first.status === 200 && first.body?.data?.stickerLinkAddress === 'https://stickers.example.test', err(first))
  const second = await set('https://stickers-two.example.test')
  check('L4', 'changed without a confirmation: refused with the warning', second.status === 409 && second.body?.code === 'CONFIRM_STICKER_LINK' && /already printed will open the old address/.test(second.body?.message ?? ''), err(second))
  check('L5', '  … and nothing changed', (await q(`SELECT "stickerLinkAddress" a FROM company LIMIT 1`))[0].a === 'https://stickers.example.test')
  const confirmed = await set('https://stickers-two.example.test', true)
  check('L6', 'changed with the confirmation', confirmed.status === 200 && confirmed.body?.data?.stickerLinkAddress === 'https://stickers-two.example.test', err(confirmed))
  check('L7', 'each change has its own audit entry (2)', (await audits()) - n0 === 2)
  const pk = await one(`SELECT id FROM stock_packages WHERE status = 'IN_STOCK' LIMIT 1`)
  const labels = await A('GET', `/packages/labels?ids=${pk.id}`)
  check('L8', 'package labels carry the address for their QR', labels.body?.data?.linkAddress === 'https://stickers-two.example.test', err(labels))
  const unchanged = await set('https://stickers-two.example.test')
  check('L9', 'saving the same address again needs no confirmation', unchanged.status === 200, err(unchanged))
} finally {
  const back = await set(before ?? null, true)
  check('L10', `the demo's own address is put back (${before ?? 'empty'})`, back.status === 200 && (back.body?.data?.stickerLinkAddress ?? null) === (before ?? null), err(back))
}

console.log(`\n${pass} passed, ${fail} failed`)
await exit(fail ? 1 : 0)
