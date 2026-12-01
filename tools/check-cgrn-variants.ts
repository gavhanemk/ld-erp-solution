/**
 * Receive customer material colour-wise and size-wise (1 Dec 2026), on the
 * demo database only, through the API the screen uses, with ZZTEST data:
 *   - a ZZTEST fabric parent with three colours (Black, Navy, White);
 *   - a second Navy row (a second lot) is refused, as any item twice on one
 *     receipt always was: a lot goes on its colour's one row;
 *   - a receipt for a ZZTEST customer with Black 100 and Navy 60 (White left
 *     empty, so not sent), each its own line on its variant — none on the
 *     parent; saved as a draft, then handed over, QC'd and approved (the
 *     admin may check their own count, being an approver);
 *   - the stock: CUSTOMER_OWNED rows per variant, owner = the customer,
 *     rate 0; our own balance of those variants unchanged;
 *   - the draft read back has its lines on variants that share the parent
 *     (what the screen groups them by);
 *   - the Excel import: the parent's code with a Colour finds that colour; a
 *     colour it does not come in is refused; the parent's name with a Colour
 *     finds it too; no colour still asks which.
 *
 * From apps/api, with the demo API running:
 *   DATABASE_URL=<demo> E2E_EMAIL=… E2E_PASSWORD=… E2E_API=http://localhost:5106/api npx tsx ../../tools/check-cgrn-variants.ts
 */
import { prisma } from '../packages/database/src/index'

const API = (process.env.E2E_API || 'http://localhost:5106/api').replace(/\/+$/, '')
let pass = 0
let fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 500)}` : ''}`)
}
type Res = { status: number; body: any }
let token = ''
async function call(method: string, path: string, body?: unknown): Promise<Res> {
  const send = () =>
    fetch(`${API}${path}`, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  // The demo API reloads when a file is saved: a refused connection is tried again, never a request it answered.
  let r: Response | null = null
  for (let i = 0; !r; i++) {
    try {
      r = await send()
    } catch (e: any) {
      if (i >= 10 || e?.cause?.code !== 'ECONNREFUSED') throw e
      await new Promise((ok) => setTimeout(ok, 3000))
    }
  }
  let j: any = null
  try {
    j = await r.json()
  } catch {}
  return { status: r.status, body: j }
}
const okay = (r: Res) => r.status >= 200 && r.status < 300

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
  if (!/localhost:5106\b/.test(API)) {
    console.error(`Refusing to run against ${API}: the demo API on 5106 only.`)
    process.exitCode = 2
    return
  }
  token = (
    await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }).then((r) => r.json())
  ).accessToken
  if (!token) throw new Error('login failed')
  const run = Date.now().toString(36).slice(-5).toUpperCase()
  const note = `ZZTEST cgrn variants ${run}`

  // ── A ZZTEST customer, the store, and a fabric with three colours ──
  const customer = await prisma.customer.findFirstOrThrow({
    where: { isActive: true, name: { startsWith: 'ZZTEST' }, NOT: { name: { contains: 'vhagar', mode: 'insensitive' } } },
    orderBy: { name: 'asc' },
    select: { id: true, name: true },
  })
  const store = await prisma.warehouse.findFirstOrThrow({ where: { isActive: true, departmentId: null, name: { equals: 'Store', mode: 'insensitive' } }, select: { id: true, name: true } })
  const fabricCat = await prisma.itemCategory.findFirstOrThrow({ where: { name: 'Fabric', isActive: true, parentId: { not: null } }, select: { id: true } })
  const mtr = await prisma.uOM.findFirstOrThrow({ where: { symbol: { in: ['mtr', 'MTR', 'm', 'Mtr'] } }, select: { id: true } })
  const params = (await call('GET', '/masters/parameters')).body?.data ?? []
  const colour = params.find((p: any) => p.code === 'COLOUR')
  const val = (code: string) => colour?.values?.find((v: any) => v.code === code && v.isActive)
  const [bk, nv, wh] = [val('BK'), val('NV'), val('WH')]
  if (!colour || !bk || !nv || !wh) throw new Error('No Colour parameter with Black, Navy and White on the demo')
  const parentName = `ZZTEST Dream Cotton ${run}`
  const made = await call('POST', '/masters/items', { name: parentName, uomId: mtr.id, categoryId: fabricCat.id, standardRate: 80, variantValues: { [colour.id]: [bk.id, nv.id, wh.id] } })
  const parent = made.body?.data
  const variants: any[] = parent?.id ? ((await call('GET', `/masters/items/${parent.id}/variants`)).body?.data?.variants ?? []) : []
  check('a ZZTEST fabric parent is made with three colours', made.status === 201 && variants.length === 3, [made.status, made.body?.message, variants.length])
  if (!parent?.id || variants.length !== 3) throw new Error('No parent to test with')
  const byColour = (name: string) => variants.find((v) => String(v.color ?? '').toLowerCase() === name.toLowerCase())
  const [vBlack, vNavy, vWhite] = [byColour('Black'), byColour('Navy'), byColour('White')]
  if (!vBlack || !vNavy || !vWhite) throw new Error(`variants without their colours: ${JSON.stringify(variants.map((v) => [v.code, v.color]))}`)

  // The item list the screen reads: the parent offered once, with its three variants beside it.
  const list = (await call('GET', `/masters/items?active=true&q=${encodeURIComponent(parentName)}&limit=50`)).body?.data ?? []
  check(
    'the item list (parents included) has the parent and its three colours, each variant naming its parent',
    list.some((i: any) => i.id === parent.id && i._count?.variants === 3) && list.filter((i: any) => i.parentItemId === parent.id).length === 3,
    list.map((i: any) => [i.code, i.parentItemId, i._count?.variants]),
  )

  const ownBefore = await prisma.stockLedger.aggregate({ where: { itemId: { in: [vBlack.id, vNavy.id, vWhite.id, parent.id] }, ownership: 'OWNED' }, _sum: { inQty: true, outQty: true } })

  // ── The receipt, as the screen sends it: one line per colour row ──
  const body = (action: 'DRAFT' | 'SUBMIT') => ({
    customerId: customer.id,
    warehouseId: store.id,
    challanNumber: `ZZ-CV-${run}`,
    notes: note,
    action,
    lines: [
      { itemId: vBlack.id, challanQty: 100, receivedQty: 100, markings: 'Lot 1', declaredUnitValue: null, rolls: [] },
      { itemId: vNavy.id, challanQty: 62, receivedQty: 60, markings: 'Lot 1, Lot 2', declaredUnitValue: 95, rolls: [] },
    ],
  })
  const onParent = await call('POST', '/inventory/customer-grn', { ...body('DRAFT'), lines: [{ itemId: parent.id, challanQty: 5, receivedQty: 5, rolls: [] }] })
  check('a line on the parent itself is still refused', onParent.status >= 400 && onParent.status < 500, [onParent.status, onParent.body?.message])
  const twoNavy = await call('POST', '/inventory/customer-grn', {
    ...body('DRAFT'),
    lines: [...body('DRAFT').lines, { itemId: vNavy.id, challanQty: 40, receivedQty: 40, markings: 'Lot 3', rolls: [] }],
  })
  check('a second Navy row (another lot) is refused: each colour once on a receipt', twoNavy.status === 400, [twoNavy.status, twoNavy.body?.message, twoNavy.body?.errors])
  const draft = await call('POST', '/inventory/customer-grn', body('DRAFT'))
  const grn = draft.body?.data
  check('the draft is saved with two lines (Black, Navy)', draft.status === 201 && grn?.status === 'DRAFT' && grn?.lines?.length === 2, [draft.status, draft.body?.message])
  if (!grn?.id) throw new Error('no receipt')

  // Reopened as the screen opens it: three lines, on the variants, which share the parent.
  const back = (await call('GET', `/inventory/customer-grn/${grn.id}`)).body?.data
  const lines: any[] = back?.lines ?? []
  const parentsOf = new Set((await prisma.item.findMany({ where: { id: { in: lines.map((l) => l.itemId) } }, select: { parentItemId: true } })).map((i) => i.parentItemId))
  const navyLine = lines.find((l) => l.itemId === vNavy.id)
  check(
    'the draft read back: Black 100, Navy 62 on the challan / 60 received at ₹95 their value — none on the parent',
    lines.length === 2 && !lines.some((l) => l.itemId === parent.id) &&
      lines.filter((l) => l.itemId === vBlack.id).map((l) => Number(l.receivedQty)).join() === '100' &&
      Number(navyLine?.challanQty) === 62 && Number(navyLine?.receivedQty) === 60 && Number(navyLine?.declaredUnitValue) === 95 && navyLine?.markings === 'Lot 1, Lot 2',
    lines.map((l) => [l.item?.code, Number(l.challanQty), Number(l.receivedQty), l.markings]),
  )
  check('…both on variants of the one parent, which is what the screen groups them under', parentsOf.size === 1 && parentsOf.has(parent.id), [...parentsOf])
  const noStockYet = await prisma.stockLedger.count({ where: { referenceId: grn.id } })
  check('…and nothing in stock while it is a draft', noStockYet === 0, noStockYet)

  // Handed over (the same save, as "Hand over for QC" sends it), QC'd with nothing rejected, approved.
  const handed = await call('PATCH', `/inventory/customer-grn/${grn.id}`, body('SUBMIT'))
  check('handed over for QC', okay(handed) && handed.body?.data?.status === 'SUBMITTED', [handed.status, handed.body?.message])
  const qcLines: any[] = handed.body?.data?.lines ?? []
  const qc = await call('POST', `/inventory/customer-grn/${grn.id}/inspect`, { lines: qcLines.map((l) => ({ lineId: l.id, rejectedQty: 0 })), inspectionNotes: note, approve: true })
  check('QC checked and approved into stock', okay(qc) && qc.body?.data?.status === 'POSTED', [qc.status, qc.body?.message])

  // ── The stock ──
  const rows = await prisma.stockLedger.findMany({
    where: { referenceId: grn.id },
    select: { itemId: true, inQty: true, outQty: true, ownership: true, ownerCustomerId: true, unitRate: true, warehouseId: true, grade: true },
  })
  const inOf = (itemId: string) => rows.filter((r) => r.itemId === itemId).reduce((s, r) => s + Number(r.inQty) - Number(r.outQty), 0)
  check('stock rows per variant: Black 100, Navy 60 (what was received), White none', inOf(vBlack.id) === 100 && inOf(vNavy.id) === 60 && inOf(vWhite.id) === 0, rows.map((r) => [r.itemId, Number(r.inQty)]))
  check('…one row for each colour', rows.filter((r) => r.itemId === vBlack.id).length === 1 && rows.filter((r) => r.itemId === vNavy.id).length === 1, rows.length)
  check('…every row CUSTOMER_OWNED, owner = the customer, rate 0, in the store', rows.length > 0 && rows.every((r) => r.ownership === 'CUSTOMER_OWNED' && r.ownerCustomerId === customer.id && Number(r.unitRate ?? 0) === 0 && r.warehouseId === store.id), rows)
  check('…none on the parent', !rows.some((r) => r.itemId === parent.id), rows.length)
  const ownAfter = await prisma.stockLedger.aggregate({ where: { itemId: { in: [vBlack.id, vNavy.id, vWhite.id, parent.id] }, ownership: 'OWNED' }, _sum: { inQty: true, outQty: true } })
  const own = (a: typeof ownBefore) => Number(a._sum.inQty ?? 0) - Number(a._sum.outQty ?? 0)
  check('our own balance of those colours is unchanged', own(ownBefore) === own(ownAfter), [own(ownBefore), own(ownAfter)])

  // ── The Excel import: Colour (and Size) under the parent ──
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`
  const csv = [
    ['Customer', 'Store', 'Their Challan No', 'Item Code', 'Item Name', 'Colour', 'Size', 'Arrived Qty'],
    [customer.name, store.name, `ZZ-CVX-${run}-1`, parent.code, '', 'navy', '', '12'], // 2: code + colour
    [customer.name, store.name, `ZZ-CVX-${run}-2`, parent.code, '', 'Red', '', '3'], // 3: a colour it has not
    [customer.name, store.name, `ZZ-CVX-${run}-3`, '', parentName, 'White', '', '4'], // 4: name + colour
    [customer.name, store.name, `ZZ-CVX-${run}-4`, parent.code, '', '', '', '5'], // 5: no colour
    [customer.name, store.name, `ZZ-CVX-${run}-5`, vBlack.code, '', 'Navy', '', '6'], // 6: a variant's code, another colour
  ]
    .map((r) => r.map(q).join(','))
    .join('\n')
  const preview = await call('POST', '/inventory/customer-grn/import', { fileName: `zztest-${run}.csv`, file: Buffer.from(csv).toString('base64') })
  const plan: any[] = preview.body?.data?.rows ?? []
  const said = (row: number) => (plan.find((r) => r.row === row)?.problems ?? []).join(' | ')
  const codeOf = (row: number) => plan.find((r) => r.row === row)?.itemCode
  check('import: the parent’s code with Colour "navy" is taken as the Navy variant', okay(preview) && said(2) === '' && codeOf(2) === vNavy.code, [preview.status, said(2), codeOf(2)])
  check('…a colour the item does not come in is refused, listing what it has', /does not come in Red/.test(said(3)) && said(3).includes(vBlack.code), said(3))
  check('…the parent’s name with a Colour finds that colour', said(4) === '' && codeOf(4) === vWhite.code, [said(4), codeOf(4)])
  check('…no colour still asks which, naming the colours', /colours and sizes/.test(said(5)) && said(5).includes(vNavy.code), said(5))
  check('…a variant’s code with another colour is refused', /not Navy/.test(said(6)), said(6))
  // Nothing imported: the preview writes nothing.
  const imported = await prisma.customerGRN.count({ where: { challanNumber: { startsWith: `ZZ-CVX-${run}` } } })
  check('…and the preview wrote nothing', imported === 0, imported)

  console.log(`\n${pass} passed, ${fail} failed — ZZTEST data stays on the demo (receipt ${grn.grnNumber}, run ${run})`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => {
    console.error(String(e?.message ?? e).replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'))
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
