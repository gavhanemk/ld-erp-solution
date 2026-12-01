/**
 * Items from a spreadsheet, with colours and sizes (1 Dec 2026), on the demo
 * database only, through the API, with ZZTEST data:
 *   1. three rows of one button — Black 18L, Navy 18L, Navy 24L — make one
 *      parent and three variants, coded parent/colour-size, each with its
 *      colour, size and Parameter Master values; a colour typed as its code
 *      (NV) is that colour; stock on a variant's row goes on that variant;
 *   2. a colour the Parameter Master does not have is a row problem, and
 *      nothing is made;
 *   3. stock on a row that is the parent itself is refused in the preview,
 *      for a parent the sheet makes and for one already there;
 *   4. the same sheet again makes nothing twice; a new colour and size of
 *      the parent already there is added to it, and only that;
 *   5. the items export has the variants' Size and Parent Code;
 *   6. a Size on a packing material (a category kept without sizes) is a row
 *      problem; a finished good says it can't be added here;
 *   7. the sheet with the current list has each variant on its own row with
 *      its code and size, not the parent, and comes back matched;
 *   8. a variant makeVariants refuses part way through the import: the error
 *      is said, and the items the import had already saved are taken back.
 *
 * From apps/api, with the demo API running:
 *   DATABASE_URL=<demo> E2E_EMAIL=… E2E_PASSWORD=… npx tsx ../../tools/check-item-import-variants.ts
 */
import { randomUUID } from 'node:crypto'
import ExcelJS from 'exceljs'
import { prisma } from '../packages/database/src/index'

const API = (process.env.E2E_API || 'http://localhost:5105/api').replace(/\/+$/, '')
let pass = 0
let fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 700)}` : ''}`)
}
type Res = { status: number; body: any }
let token = ''
async function call(method: string, path: string, body?: unknown): Promise<Res> {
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

/** A sheet the API hands out, read. */
async function workbook(path: string) {
  const res = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${token}` } })
  if (!res.ok) throw new Error(`${path}: ${res.status}`)
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(Buffer.from(await res.arrayBuffer()) as unknown as ExcelJS.Buffer)
  return wb
}
const plain = (h: string) => h.replace(/\s*\*$/, '')
const headsOf = (ws: ExcelJS.Worksheet) => ((ws.getRow(1).values as unknown[]) ?? []).slice(1).map((v) => plain(String(v ?? '')))
/** A sheet's rows as { header: text }. */
function rowsOf(ws: ExcelJS.Worksheet) {
  const heads = headsOf(ws)
  const out: Array<Record<string, string>> = []
  ws.eachRow((r, n) => {
    if (n === 1) return
    const o: Record<string, string> = {}
    heads.forEach((h, c) => {
      const v = r.getCell(c + 1).value
      o[h] = v === null || v === undefined ? '' : String(v)
    })
    out.push(o)
  })
  return out
}

/** The blank template with these rows filled in from row 2, by header. */
async function sheetOf(rows: Array<Record<string, string | number>>) {
  const wb = await workbook('/masters/items/import-template?withItems=false')
  const ws = wb.getWorksheet('Items')!
  const heads = headsOf(ws)
  rows.forEach((r, i) => heads.forEach((h, c) => {
    if (r[h] !== undefined) ws.getCell(i + 2, c + 1).value = r[h]
  }))
  return { fileName: 'zztest-item-variants.xlsx', file: Buffer.from(await wb.xlsx.writeBuffer()).toString('base64') }
}
const preview = async (rows: Array<Record<string, string | number>>) => call('POST', '/masters/items/import', await sheetOf(rows))
const confirm = async (rows: Array<Record<string, string | number>>) => call('POST', '/masters/items/import', { ...(await sheetOf(rows)), confirm: true })
const planRows = (r: Res) => (r.body?.data?.rows ?? []) as any[]
const problemsAt = (r: Res, row: number) => (planRows(r).find((p) => p.row === row)?.problems ?? []).join(' | ')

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
  const run = randomUUID().slice(0, 5).toUpperCase().replace(/[^A-Z0-9]/g, 'X')

  // ── The demo's own masters: Buttons & Fasteners in Colour and Size, Packing Material in neither ──
  const rawMain = await prisma.itemCategory.findFirst({ where: { parentId: null, itemGroup: 'RAW_MATERIALS', isActive: true }, select: { id: true, name: true } })
  const cat = await prisma.itemCategory.findFirst({ where: { name: 'Buttons & Fasteners', isActive: true, parentId: rawMain?.id }, select: { id: true, name: true } })
  const packing = await prisma.itemCategory.findFirst({ where: { name: 'Packing Material', isActive: true, parentId: rawMain?.id }, select: { id: true, name: true } })
  if (!rawMain || !cat || !packing) throw new Error('The demo has no Raw Materials → Buttons & Fasteners / Packing Material')
  const params = (await call('GET', `/masters/item-categories/${cat.id}/parameters`)).body?.data?.effective ?? []
  const colour = params.find((p: any) => p.code === 'COLOUR')
  const size = params.find((p: any) => p.code === 'SIZE')
  check(`${cat.name} comes in Colour and Size on the demo`, !!colour && !!size, params.map((p: any) => p.code))
  const value = (p: any, name: string) => p?.values?.find((v: any) => v.name === name)
  const black = value(colour, 'Black')
  const navy = value(colour, 'Navy')
  const s18 = value(size, '18L')
  const s24 = value(size, '24L')
  if (!black || !navy || !s18 || !s24) throw new Error('Black, Navy, 18L and 24L are not all switched on in the Parameter Master')
  const store = await prisma.warehouse.findFirst({ where: { isActive: true, kind: 'GENERAL', name: { startsWith: 'ZZTEST' } }, select: { id: true, name: true } })
  if (!store) throw new Error('No ZZTEST store on the demo')

  const name = `ZZTEST-${run} Button`
  const base = { 'Item Name': name, 'Item Type': 'Trim', Category: rawMain.name, 'Sub Category': cat.name, Unit: 'Piece', 'Standard Rate': 2 }
  const sheet1 = [
    { ...base, Colour: 'Black', Size: '18L' },
    // Navy by its code: the same colour.
    { ...base, Colour: navy.code, Size: '18L', Store: store.name, 'Stock Qty': 40, 'Stock Rate': 2.5 },
    { ...base, Colour: 'Navy', Size: '24L', 'Reorder Level': 10 },
  ]

  // ── 1. One parent and three variants ──
  const look = await preview(sheet1)
  const s = look.body?.data?.summary
  check('1. the preview: one new item, three new variants, no problems', okay(look) && s?.newItems === 1 && s?.newVariants === 3 && s?.problems === 0, [look.status, s, planRows(look).map((r) => r.problems)])
  check('   each row is a new variant of the button, its colour and size by name', planRows(look).every((r) => r.item === 'new' && r.variantOf === name) && planRows(look)[1]?.color === 'Navy', planRows(look))
  const done = await confirm(sheet1)
  check('   imported', done.status === 201 && done.body?.data?.created?.length === 4 && done.body?.data?.variants === 3, [done.status, done.body?.message])
  const parent = await prisma.item.findFirst({ where: { name, parentItemId: null }, select: { id: true, code: true, color: true, size: true } })
  const variants = parent
    ? await prisma.item.findMany({
        where: { parentItemId: parent.id },
        select: { id: true, code: true, color: true, size: true, reorderLevel: true, parameterValues: { select: { parameterId: true, valueId: true } } },
      })
    : []
  check('   one parent, with no colour or size of its own', !!parent && parent.color == null && parent.size == null, parent)
  const want = [
    { c: black, z: s18 },
    { c: navy, z: s18 },
    { c: navy, z: s24 },
  ].map(({ c, z }) => ({ code: `${parent?.code}/${c.code}-${z.code}`, color: c.name, size: z.name, values: [c.id, z.id].sort().join() }))
  check('   three variants, coded parent/colour-size', variants.length === 3 && want.every((w) => variants.some((v) => v.code === w.code)), variants.map((v) => v.code))
  check(
    '   each with its colour, size and Parameter Master values',
    want.every((w) => {
      const v = variants.find((x) => x.code === w.code)
      return v?.color === w.color && v?.size === w.size && v.parameterValues.map((p) => p.valueId).sort().join() === w.values && v.parameterValues.length === 2
    }),
    variants,
  )
  const navy18 = variants.find((v) => v.code === want[1].code)
  const navy24 = variants.find((v) => v.code === want[2].code)
  const onHand = async (itemId: string | undefined) => {
    if (!itemId) return null
    const g = await prisma.stockLedger.aggregate({ where: { itemId, warehouseId: store.id }, _sum: { inQty: true, outQty: true } })
    return Number(g._sum.inQty ?? 0) - Number(g._sum.outQty ?? 0)
  }
  check('   the stock on Navy 18L is on that variant, none on the parent', (await onHand(navy18?.id)) === 40 && (await onHand(parent?.id)) === 0, [await onHand(navy18?.id), await onHand(parent?.id)])
  check("   a variant's own reorder level from its row", Number(navy24?.reorderLevel) === 10, navy24?.reorderLevel)

  // ── 2. A colour the Parameter Master does not have ──
  const bad = [{ ...base, 'Item Name': `ZZTEST-${run} Snap`, Colour: `Mauve${run}`, Size: '18L' }]
  const badLook = await preview(bad)
  check('2. an unknown colour is a row problem, naming the colours there are', /Mauve/.test(problemsAt(badLook, 2)) && problemsAt(badLook, 2).includes('Black'), problemsAt(badLook, 2))
  const badRun = await confirm(bad)
  const snaps = await prisma.item.count({ where: { name: `ZZTEST-${run} Snap` } })
  check('   …and nothing is made', badRun.status === 400 && snaps === 0, [badRun.status, snaps])

  // ── 3. Stock on the parent itself ──
  const hook = { ...base, 'Item Name': `ZZTEST-${run} Hook` }
  const onNew = await preview([
    { ...hook, Store: store.name, 'Stock Qty': 5, 'Stock Rate': 2 },
    { ...hook, Colour: 'Black', Size: '24L' },
  ])
  check('3. stock on the row of a parent the sheet makes is refused in the preview', /kept by its colours and sizes/.test(problemsAt(onNew, 2)) && problemsAt(onNew, 3) === '', [problemsAt(onNew, 2), problemsAt(onNew, 3)])
  const after = await preview([
    { ...hook, Colour: 'Black', Size: '24L' },
    { ...hook, Store: store.name, 'Stock Qty': 5, 'Stock Rate': 2 },
  ])
  check('   …whichever row comes first', /kept by its colours and sizes/.test(problemsAt(after, 3)), problemsAt(after, 3))
  const onOld = await preview([{ ...base, Store: store.name, 'Stock Qty': 5, 'Stock Rate': 2 }])
  check('   …and on the row of a parent already there', /kept by its colours and sizes/.test(problemsAt(onOld, 2)) && planRows(onOld)[0]?.parent === true, planRows(onOld)[0])
  check('   nothing booked on the parent', (await onHand(parent?.id)) === 0)

  // ── 4. The same sheet again ──
  const again = await preview(sheet1)
  const sa = again.body?.data?.summary
  check(
    '4. the same sheet again: every row already there, nothing new',
    sa?.newItems === 0 && sa?.newVariants === 0 && planRows(again).every((r) => r.item === 'existing'),
    [sa, planRows(again).map((r) => [r.item, r.code])],
  )
  check('   its stock row is refused: opening stock goes in once', /already has 40/.test(problemsAt(again, 3)), problemsAt(again, 3))
  const noStock = sheet1.map(({ Store: _s, 'Stock Qty': _q, 'Stock Rate': _r, ...r }: Record<string, string | number>) => r)
  const againRun = await confirm(noStock)
  const count = await prisma.item.count({ where: { name } })
  check('   imported without its stock: nothing made twice', againRun.status === 201 && againRun.body?.data?.created?.length === 0 && count === 4, [againRun.status, againRun.body?.message, count])
  const more = [...noStock, { ...base, Colour: 'Black', Size: '24L' }]
  const moreLook = await preview(more)
  const black24 = `${parent?.code}/${black.code}-${s24.code}`
  check(
    '   a new colour and size of the parent already there: only that is new, with its code',
    moreLook.body?.data?.summary?.newVariants === 1 && moreLook.body?.data?.summary?.newItems === 0 && planRows(moreLook)[3]?.code === black24,
    [moreLook.body?.data?.summary, planRows(moreLook)[3]],
  )
  const moreRun = await confirm(more)
  const nowVariants = await prisma.item.findMany({ where: { parentItemId: parent?.id }, select: { code: true } })
  check('   …and made under it', moreRun.status === 201 && nowVariants.length === 4 && nowVariants.some((v) => v.code === black24), [moreRun.body?.message, nowVariants.map((v) => v.code)])

  // ── 5. The export ──
  const exported = await workbook(`/masters/items/export?q=${encodeURIComponent(name)}&sort=code&order=asc`)
  const ews = exported.worksheets[0]
  const eheads = headsOf(ews)
  const erows = rowsOf(ews).filter((r) => r.Name === name)
  check('5. the export has Size and Parent Code', eheads.includes('Size') && eheads.includes('Parent Code') && eheads.includes('GST %') && eheads.includes('Group'), eheads)
  const eNavy24 = erows.find((r) => r.Code === want[2].code)
  check(
    '   …each variant with its parent, colour and size; the parent with none',
    erows.length === 5 && eNavy24?.['Parent Code'] === parent?.code && eNavy24?.Size === '24L' && eNavy24?.Colour === 'Navy' && erows.find((r) => r.Code === parent?.code)?.['Parent Code'] === '',
    erows.map((r) => [r.Code, r['Parent Code'], r.Colour, r.Size]),
  )

  // ── 6. Sizes where there are none; a finished good ──
  const bag = [{ 'Item Name': `ZZTEST-${run} Poly Bag`, 'Item Type': 'Packing', Category: rawMain.name, 'Sub Category': packing.name, Unit: 'Piece', Size: '24L' }]
  const bagLook = await preview(bag)
  check('6. a Size on a packing material is a row problem', /kept without sizes/.test(problemsAt(bagLook, 2)), problemsAt(bagLook, 2))
  const bagRun = await confirm(bag)
  check('   …and nothing is made', bagRun.status === 400 && (await prisma.item.count({ where: { name: `ZZTEST-${run} Poly Bag` } })) === 0, bagRun.status)
  const fgMain = await prisma.itemCategory.findFirst({ where: { parentId: null, itemGroup: 'FINISHED_GOODS', isActive: true }, select: { name: true, children: { where: { isActive: true }, select: { name: true }, take: 1 } } })
  if (fgMain) {
    const fg = await preview([{ 'Item Name': `ZZTEST-${run} Shirt`, 'Item Type': 'Finished Good', Category: fgMain.name, 'Sub Category': fgMain.children[0]?.name ?? '', Unit: 'Piece' }])
    check('   a finished good says, on its row, that it needs its style', /Style column/.test(problemsAt(fg, 2)), problemsAt(fg, 2))
  }

  // ── 7. The sheet with the current list ──
  const current = await workbook('/masters/items/import-template?withItems=true')
  const crows = rowsOf(current.getWorksheet('Items')!).filter((r) => r['Item Name'] === name)
  check(
    '7. the current list: each variant on its own row with its code, colour and size; not the parent',
    crows.length === 4 && !crows.some((r) => r['Item Code'] === parent?.code) && crows.find((r) => r['Item Code'] === want[0].code)?.Size === '18L' && crows.every((r) => r['Standard Rate'] === '2'),
    crows.map((r) => [r['Item Code'], r.Colour, r.Size, r['Standard Rate']]),
  )
  const back = await preview(crows.map((r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== ''))))
  check('   …and comes back matched, every row skipped', back.body?.data?.summary?.skipped === 4 && back.body?.data?.summary?.problems === 0, back.body?.data?.summary)

  // ── 8. A variant refused part way: what the import had made is taken back ──
  // An item already holding the code the new parent's first variant would get
  // (makeVariants refuses it), so the parent and a plain item, saved first, go again.
  const butCodes = await prisma.item.findMany({ where: { code: { startsWith: 'BUT-' } }, select: { code: true } })
  const next = butCodes.reduce((max, r) => {
    const n = Number.parseInt(r.code.slice(r.code.lastIndexOf('-') + 1), 10)
    return Number.isFinite(n) && n > max ? n : max
  }, 0) + 1
  const piece = await prisma.uOM.findFirst({ where: { name: 'Piece' }, select: { id: true } })
  const blocker = await call('POST', '/masters/items', { name: `ZZTEST-${run} Blocker`, code: `BUT-${String(next).padStart(3, '0')}/${black.code}-${s18.code}`, categoryId: packing.id, uomId: piece?.id })
  const clash = [
    { 'Item Name': `ZZTEST-${run} Clip`, 'Item Type': 'Packing', Category: rawMain.name, 'Sub Category': packing.name, Unit: 'Piece' },
    { ...base, 'Item Name': `ZZTEST-${run} Clash`, Colour: 'Black', Size: '18L' },
  ]
  const clashLook = await preview(clash)
  const clashRun = await confirm(clash)
  const leftOver = await prisma.item.count({ where: { name: { in: [`ZZTEST-${run} Clip`, `ZZTEST-${run} Clash`] } } })
  check(
    '8. a variant refused part way: the error is said, and the items made before it are taken back',
    okay(blocker) && clashLook.body?.data?.summary?.problems === 0 && clashRun.status === 409 && /already another item/.test(clashRun.body?.message ?? '') && leftOver === 0,
    [blocker.status, blocker.body?.message, clashLook.body?.data?.summary, clashRun.status, clashRun.body?.message, leftOver],
  )
  if (blocker.body?.data?.id) await call('PATCH', `/masters/items/${blocker.body.data.id}`, { isActive: false })

  // Switched off, so the demo's lists stay readable; the variants keep their history.
  for (const v of await prisma.item.findMany({ where: { parentItemId: parent?.id }, select: { id: true } })) await call('PATCH', `/masters/items/${v.id}`, { isActive: false })
  if (parent) await call('PATCH', `/masters/items/${parent.id}`, { isActive: false })

  console.log(`\n${pass} passed, ${fail} failed — ZZTEST data stays on the demo, switched off (run ${run})`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => {
    console.error(String(e?.message ?? e).replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'))
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
