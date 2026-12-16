/**
 * Opening work in progress on the production floor (docs/superpowers/specs/
 * 2026-12-15-opening-wip-on-floor-design.md §5, §6, §8), Task 4: the opening
 * import and the hand entry place garment rows on the floor. Against a running
 * API and the demo database (lderp_demo) only; refuses any other database.
 * ZZTEST data stays on the demo: one style (ZZTEST-SH-OFI, made once) with
 * three colours of this run's own — two with an approved BOM, one without.
 * From apps/api:
 *
 *   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_demo?schema=ld_erp" \
 *   E2E_API=http://localhost:5106/api E2E_EMAIL=... E2E_PASSWORD=... npx tsx ../../tools/check-opening-floor-import.ts
 *
 * - The check step gives every garment row at a process its "Goes to" — each
 *   of the four ways — or its refusal words, and nothing is saved while any
 *   row is refused.
 * - After saving, the lines carry their MO and bundle (no stock movement), the
 *   bundles are on the floor at their stages, and Inventory → Stock shows
 *   nothing for them; fabric at the cutting floor still goes to stock.
 * - The hand entry does the same; the same row twice is refused; "Before you
 *   start" lists a colour without an approved BOM.
 * - Task 7: the old order reference on the MO list, window, floor and sticker;
 *   style costing's cut; Track & Trace's opening and take-back steps; the
 *   stickers of an order removed by a take-back, and of a bundle taken back.
 */
import ExcelJS from 'exceljs'
import { prisma } from '../packages/database/src/index'
import { createSalesOrderSchema, prepareOrder } from '../apps/api/src/routes/sales.routes'
import { approvedBom } from './testBom'
import { stickerLinks } from '../apps/web/src/components/inventory/opening/floorLinks'

const API = (process.env.E2E_API || 'http://localhost:5106/api').replace(/\/+$/, '')
const SFG_HEADS = ['Style / Article No.', 'Process', 'Colour', 'Size', 'Opening Quantity', 'Rate / Valuation', 'Department', 'Location', 'Order Reference', 'Batch / Bundle Reference', 'Stock Status', 'Remarks', 'Own Brand', 'Customer']
const ALL_HEADS = [
  'Opening Date', 'Process', 'Department / Location', 'Order No.', 'Style / Article No.', 'Item Code', 'Item Description',
  'Item Category', 'Fabric / Material', 'Colour', 'Size', 'Lot / Batch / Roll No.', 'Bundle / Barcode No.', 'UOM',
  'Opening Qty', 'Unit Rate', 'Opening Value', 'Stock Status', 'Remarks', 'HSN Code', 'GST %', 'Design No.', 'Own Brand', 'Customer',
]

let pass = 0, fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 700)}` : ''}`)
}
type Res = { status: number; body: any }
let token = ''
async function call(method: string, path: string, body?: unknown): Promise<Res> {
  const r = await fetch(`${API}${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) })
  let j: any = null
  try { j = await r.json() } catch {}
  return { status: r.status, body: j }
}

/** A template from the API with these rows filled in (its grey example row deleted first), as an upload body. */
async function sheet(type: 'SFG' | null, rows: Array<Partial<Record<string, string | number>>>, name: string) {
  const res = await fetch(`${API}/inventory/opening-stock/import-template${type ? `?type=${type}` : ''}`, { headers: { authorization: `Bearer ${token}` } })
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(Buffer.from(await res.arrayBuffer()) as unknown as ExcelJS.Buffer)
  const ws = wb.getWorksheet(type ? 'Semi Finished Goods' : 'Opening Stock')!
  const heads = type ? SFG_HEADS : ALL_HEADS
  ws.spliceRows(2, 1)
  rows.forEach((r, i) => heads.forEach((h, c) => { if (r[h] !== undefined) ws.getCell(i + 2, c + 1).value = r[h] as string | number }))
  return { fileName: `${name}.xlsx`, file: Buffer.from(await wb.xlsx.writeBuffer()).toString('base64') }
}
type Row = { row: number; problems: string[]; goesTo?: string | null }
const rowsOf = (r: Res) => (r.body?.data?.rows ?? []) as Row[]
const rowOf = (r: Res, n: number) => rowsOf(r).find((x) => x.row === n)

async function main() {
  const email = process.env.E2E_EMAIL
  const password = process.env.E2E_PASSWORD
  if (!email || !password) { console.error('Set E2E_EMAIL and E2E_PASSWORD.'); process.exitCode = 2; return }
  const [{ current_database: dbName }] = await prisma.$queryRaw<{ current_database: string }[]>`select current_database()`
  if (dbName !== 'lderp_demo') { console.error('Refusing to run: not lderp_demo.'); process.exitCode = 2; return }
  token = (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }).then((r) => r.json() as Promise<{ accessToken?: string }>)).accessToken ?? ''
  if (!token) throw new Error('login failed')
  const stamp = Date.now().toString(36).toUpperCase().slice(-6)
  const today = new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10)

  // ── Setup: the style (made once), this run's colours, their finished items and BOMs, its route. ──
  const model = await prisma.style.findFirstOrThrow({ where: { code: 'ZZTEST-SH-01' }, select: { brandType: true, brandId: true, category: true, sizeGroupId: true } })
  const style = await prisma.style.upsert({
    where: { code: 'ZZTEST-SH-OFI' },
    create: { code: 'ZZTEST-SH-OFI', name: 'ZZTEST opening floor import', brandType: model.brandType, brandId: model.brandId, category: model.category, sizeGroupId: model.sizeGroupId, colors: [] },
    update: {},
    select: { id: true, code: true, colors: true, brandId: true, sizeGroupId: true },
  })
  const [A, B, C] = ['A', 'B', 'C'].map((t) => `ZZ${t}${stamp}`)
  // The colours of earlier runs are let go: only this run's, so the style stays small.
  await prisma.style.update({ where: { id: style.id }, data: { colors: [A, B, C] } })
  const sizes = await prisma.size.findMany({ where: { sizeGroupId: style.sizeGroupId! }, orderBy: { sequence: 'asc' }, select: { id: true, code: true } })
  const [S, M] = sizes
  const fgModel = await prisma.item.findFirstOrThrow({ where: { styleId: { not: null }, type: 'FINISHED_GOOD', isActive: true }, select: { categoryId: true, uomId: true, hsnCode: true, taxRateId: true } })
  const fgOf = (c: string) =>
    prisma.item.create({
      data: { code: `ZZTEST-OFI-${stamp}-${c.slice(2, 3)}`, name: `ZZTEST opening floor shirt ${c}`, type: 'FINISHED_GOOD', styleId: style.id, color: c, categoryId: fgModel.categoryId, uomId: fgModel.uomId, hsnCode: fgModel.hsnCode, taxRateId: fgModel.taxRateId, standardRate: 250 },
      select: { id: true, code: true },
    })
  const [itemA, itemB, itemC] = [await fgOf(A), await fgOf(B), await fgOf(C)]
  // "Before you start" counts the colours without an approved BOM: before and after A's and B's.
  const unbomedNow = async () => {
    const r = await call('GET', '/inventory/opening-stock/readiness')
    return { count: r.body?.data?.unbomedCount as number, listed: (r.body?.data?.unbomed ?? []) as Array<{ style: string; colour: string }> }
  }
  const noBoms = await unbomedNow()
  await approvedBom(prisma, style.id, A)
  await approvedBom(prisma, style.id, B)
  const op = (name: string) => prisma.operation.findFirstOrThrow({ where: { name, isActive: true }, select: { id: true, departmentId: true, name: true } })
  const [cutOp, sewOp, finOp] = [await op('Cutting'), await op('Stitching'), await op('Finishing')]
  let routing = await prisma.routing.findFirst({ where: { styleId: style.id, isActive: true }, select: { id: true } })
  if (!routing) {
    routing = await prisma.routing.create({
      data: { code: 'ZZTEST-RT-OFI', name: 'ZZTEST route for the opening floor import check', styleId: style.id, steps: { create: [cutOp, sewOp, finOp].map((o, i) => ({ sequence: i + 1, operationId: o.id, departmentId: o.departmentId })) } },
      select: { id: true },
    })
  }
  const fabricCat = await prisma.itemCategory.findFirstOrThrow({ where: { name: 'Fabric', isActive: true }, select: { id: true } })
  const mtr = await prisma.uOM.findFirstOrThrow({ where: { symbol: 'mtr' }, select: { id: true } })
  const fabric = (await call('POST', '/masters/items', { name: `ZZTEST Floor Fabric ${stamp}`, type: 'RAW_MATERIAL', categoryId: fabricCat.id, uomId: mtr.id })).body?.data
  const unitStore = await prisma.warehouse.findFirstOrThrow({ where: { isActive: true, kind: 'JOB_WORK' }, select: { name: true } })
  check('test style, colours, items and BOMs', Boolean(itemA && itemB && itemC && fabric?.code && S && M))

  // Way (b): a direct MO made before for colour A, released.
  const made = await call('POST', '/production/orders', { brandId: style.brandId, purpose: 'STOCK', routingId: routing.id, release: true, notes: 'ZZTEST opening floor import', lines: [{ styleId: style.id, color: A, sizes: [{ sizeId: S.id, qty: 30 }, { sizeId: M.id, qty: 20 }] }] })
  const before = made.body?.data as { id: string; moNumber: string; status: string } | undefined
  check('an MO made before, released', made.status === 201 && before?.status === 'RELEASED', made.body)
  // A new MO from a sales order: a confirmed order for colour B, with no MO yet.
  const customer = await prisma.customer.findFirstOrThrow({ where: { isActive: true, isBlacklisted: false, name: { startsWith: 'ZZTEST' }, OR: [{ shippingStateCode: { not: null } }, { billingStateCode: { not: null } }] }, select: { id: true } })
  const user = await prisma.user.findFirstOrThrow({ where: { email }, select: { id: true } })
  const so = await prisma.$transaction(async (tx) => {
    const { header, lines } = await prepareOrder(tx, createSalesOrderSchema.parse({ customerId: customer.id, brandId: style.brandId, lines: [{ itemId: itemB.id, color: B, totalQty: 30, unitPrice: 300, sizes: [{ sizeId: S.id, qty: 20 }, { sizeId: M.id, qty: 10 }] }] }))
    return tx.salesOrder.create({ data: { ...header, soNumber: `ZZ-SOOFI-${stamp}`, status: 'CONFIRMED', createdById: user.id, lines: { create: lines } }, select: { id: true, soNumber: true } })
  })
  const stepName = async (moId: string, departmentId: string) => (await prisma.mOStep.findFirst({ where: { moId, departmentId }, select: { name: true } }))?.name ?? '(no such stage)'

  // ── "Before you start": the colours without an approved BOM are counted and listed, by style and colour. ──
  const twoBoms = await unbomedNow()
  check(
    'readiness counts a colour without an approved BOM, and drops one once it has one',
    noBoms.count - twoBoms.count === 2 && twoBoms.count >= 1 && twoBoms.listed.length === Math.min(12, twoBoms.count) && twoBoms.listed.every((u) => u.style && u.colour) && !twoBoms.listed.some((u) => u.style === style.code && (u.colour === A || u.colour === B)),
    { before: noBoms.count, after: twoBoms.count, listed: twoBoms.listed.slice(0, 4) },
  )

  // ── By hand: a garment at Stitching with an old order reference → a new opening MO. ──
  const R1 = `ZZ-ORD-${stamp}`
  const handLine = { date: today, process: 'Stitching', location: '', order: R1, bundle: `OLD-${stamp}-1`, style: style.code, code: itemA.code, colour: A, size: S.code, qty: 5, rate: 40 }
  const handBody = { kind: 'SFG', labels: { process: 'Process', location: 'Location', qty: 'Pieces' }, lines: [handLine] }
  const handCheck = await call('POST', '/inventory/opening-stock/entry', handBody)
  check('by hand: the check says where it goes', rowOf(handCheck, 1)?.goesTo === `New production order (opening) · ref ${R1}` && rowOf(handCheck, 1)?.problems.length === 0, rowsOf(handCheck))
  // A store named as the Location of pieces at a process: they are at the stage, so the line is kept at the process's floor.
  const inStore = await call('POST', '/inventory/opening-stock/entry', { ...handBody, lines: [{ ...handLine, location: 'Store' }] })
  check('by hand: a store named for pieces at a process still goes on the floor, kept at the process floor', rowOf(inStore, 1)?.goesTo === `New production order (opening) · ref ${R1}` && (rowOf(inStore, 1) as { location?: string } | undefined)?.location === 'Stitching Floor', rowsOf(inStore))
  const hand = await call('POST', '/inventory/opening-stock/entry', { ...handBody, confirm: true, requestKey: `zz-ofi-hand-${stamp}` })
  const handData = hand.body?.data
  check('by hand: saved, with the MO it made and its bundle', hand.status === 201 && handData?.mos?.length === 1 && handData.mos[0].made === true && handData?.bundles?.length === 1 && /-B001$/.test(handData.bundles[0].code), hand.body)
  const openingMo = await prisma.manufacturingOrder.findUnique({ where: { id: handData?.mos?.[0]?.id ?? '' }, select: { id: true, moNumber: true, openingRef: true, openingEntryId: true, status: true } })
  check('by hand: the MO keeps the old reference and the entry that made it', openingMo?.openingRef === R1 && openingMo?.openingEntryId === handData?.id && openingMo?.status === 'RELEASED', openingMo)
  const handLines = await prisma.openingStockLine.findMany({ where: { openingStockId: handData?.id ?? '' }, select: { moId: true, bundleId: true, ledgerId: true, unitRate: true, value: true } })
  check('by hand: the line carries its MO and bundle, no stock movement, and keeps its rate', handLines.length === 1 && handLines[0].moId === openingMo?.id && handLines[0].bundleId === handData?.bundles?.[0]?.id && handLines[0].ledgerId === null && Number(handLines[0].value) === 200, handLines)
  check('by hand: nothing in the stock ledger', (await prisma.stockLedger.count({ where: { referenceId: handData?.id ?? '' } })) === 0)
  const handOnFloor = await prisma.wipEntry.findMany({ where: { bundleId: handData?.bundles?.[0]?.id ?? '', eventType: 'OPENING' }, select: { qty: true, bucket: true, step: { select: { departmentId: true } } } })
  check('by hand: the bundle is on the floor at Stitching, in hand', handOnFloor.length === 1 && handOnFloor[0].qty === 5 && handOnFloor[0].bucket === 'WIP' && handOnFloor[0].step.departmentId === sewOp.departmentId, handOnFloor)
  check('by hand: the message says what went on the floor', /production floor/i.test(hand.body?.message ?? ''), hand.body?.message)
  const handAgain = await call('POST', '/inventory/opening-stock/entry', handBody)
  check('by hand: the same line again is refused', /Already brought in on OPS-/.test(rowOf(handAgain, 1)?.problems.join(' ') ?? '') && !rowOf(handAgain, 1)?.goesTo, rowsOf(handAgain))

  // ── The sheet: every way, and the refusals. ──
  const sfg = (o: Partial<Record<string, string | number>>) => ({ 'Style / Article No.': style.code, 'Rate / Valuation': 50, ...o })
  const good = [
    sfg({ Process: 'Stitching', Colour: A, Size: S.code, 'Opening Quantity': 10, 'Order Reference': before?.moNumber ?? '' }), // 2: made before
    sfg({ Process: 'Cutting', Colour: B, Size: S.code, 'Opening Quantity': 8, 'Order Reference': so.soNumber }), // 3: from the sales order
    sfg({ Process: 'Finishing', Colour: A, Size: M.code, 'Opening Quantity': 4, 'Order Reference': ` ${R1.toLowerCase()} ` }), // 4: the opening MO grows
    sfg({ Process: 'Stitching', Colour: B, Size: M.code, 'Opening Quantity': 6, 'Batch / Bundle Reference': `OLD-${stamp}-5`, 'Stock Status': 'Hold' }), // 5: a new opening MO
  ]
  const bad = [
    sfg({ Process: 'Stitching', Colour: C, Size: S.code, 'Opening Quantity': 3, 'Order Reference': `ZZ-ORD2-${stamp}` }), // 6: no approved BOM
    sfg({ Process: 'Stitching', Colour: A, Size: M.code, 'Opening Quantity': 999, 'Order Reference': before?.moNumber ?? '' }), // 7: no room
    sfg({ Process: 'Stitching', Colour: A, Size: S.code, 'Opening Quantity': 2, Location: unitStore.name, 'Order Reference': `ZZ-ORD3-${stamp}` }), // 8: at a unit
    { ...good[3] }, // 9: the same as row 5
  ]
  const asSheet = (rows: typeof good, name: string) => sheet('SFG', rows, name).then((s) => ({ ...s, kind: 'SFG', openingDate: today }))
  const checked = await call('POST', '/inventory/opening-stock/import', await asSheet([...good, ...bad], `ofi-check-${stamp}`))
  check('the sheet is checked', checked.status === 200, checked.body)
  const [mStitch, sCut] = before ? [await stepName(before.id, sewOp.departmentId), cutOp.name] : ['', '']
  const want: Array<[number, string, string]> = [
    [2, `${before?.moNumber} (made before) · ${mStitch}`, 'an MO number: the MO made before'],
    [3, `New production order for ${so.soNumber}`, 'a sales order with no MO for the colour: a new MO from it'],
    [4, `${openingMo?.moNumber} (opening, adds to it) · ${finOp.name}`, "an opening MO's old reference, any case and spacing: it grows"],
    [5, 'New production order (opening)', 'no reference: a new opening MO'],
  ]
  for (const [n, label, what] of want) check(`goes to: ${what}`, rowOf(checked, n)?.goesTo === label && rowOf(checked, n)?.problems.length === 0, rowOf(checked, n))
  const refusedWith: Array<[number, string, string]> = [
    [6, `${style.code} in ${C} has no approved BOM. Approve one in Masters → Bill of Materials.`, 'a colour without an approved BOM'],
    [7, `${before?.moNumber} has only 20 of size ${M.code} left to place`, 'more than the MO has room for'],
    [8, `${mStitch} is done outside. Pieces at a unit are not entered as opening stock: enter them at the stage after it once they are back, or at the stage before if they have not gone out yet.`, "a job worker's store as the Location"],
  ]
  for (const [n, words, what] of refusedWith) check(`refused: ${what}`, (rowOf(checked, n)?.problems ?? []).includes(words) && !rowOf(checked, n)?.goesTo, rowOf(checked, n))
  check('refused: the same row twice on one sheet', /Same as row 5/.test(rowOf(checked, 9)?.problems.join(' ') ?? ''), rowOf(checked, 9))
  check('the summary counts the refused rows', checked.body?.data?.summary?.problems === 4, checked.body?.data?.summary)
  void sCut
  const mosBefore = await prisma.manufacturingOrder.count({ where: { lines: { some: { styleId: style.id } } } })
  const refusedSave = await call('POST', '/inventory/opening-stock/import', { ...(await asSheet([...good, ...bad], `ofi-bad-${stamp}`)), confirm: true })
  check(
    'nothing is saved while any row is refused',
    refusedSave.status === 400 && (await prisma.manufacturingOrder.count({ where: { lines: { some: { styleId: style.id } } } })) === mosBefore && (await prisma.productionBundle.count({ where: { moId: before?.id ?? '' } })) === 0,
    refusedSave.body,
  )

  // ── Saved: on the floor, no stock movement. ──
  const saved = await call('POST', '/inventory/opening-stock/import', { ...(await asSheet(good, `ofi-good-${stamp}`)), confirm: true, requestKey: `zz-ofi-sheet-${stamp}` })
  const data = saved.body?.data
  check('the good rows are saved', saved.status === 201 && data?.lines === 4, saved.body)
  const mos = (data?.mos ?? []) as Array<{ id: string; moNumber: string; made: boolean }>
  const fromSo = await prisma.manufacturingOrder.findFirst({ where: { soId: so.id }, select: { id: true, moNumber: true, openingEntryId: true } })
  check(
    'four MOs: the one made before and the grown one not made by it; the new opening MO and the one from the sales order made by it',
    mos.length === 4 &&
      mos.some((m) => m.id === before?.id && !m.made) &&
      mos.some((m) => m.id === openingMo?.id && !m.made) &&
      mos.some((m) => m.id === fromSo?.id && m.made) &&
      mos.filter((m) => m.made).length === 2 &&
      fromSo?.openingEntryId === data?.id,
    { mos, fromSo },
  )
  const lines = await prisma.openingStockLine.findMany({
    where: { openingStockId: data?.id ?? '' },
    orderBy: { rowNo: 'asc' },
    select: { rowNo: true, moId: true, bundleId: true, ledgerId: true, bundle: { select: { code: true, oldRef: true } } },
  })
  check('every line carries its MO and bundle, and no stock movement', lines.length === 4 && lines.every((l) => l.moId && l.bundleId && l.ledgerId === null), lines)
  check('the bundles are the ones the save gives back, to print', (data?.bundles ?? []).length === 4 && lines.every((l) => (data?.bundles ?? []).some((b: { id: string; code: string }) => b.id === l.bundleId && b.code === l.bundle?.code)), data?.bundles)
  check('the batch reference is kept on its bundle', lines.find((l) => l.rowNo === 5)?.bundle?.oldRef === `OLD-${stamp}-5`, lines.find((l) => l.rowNo === 5))
  check('nothing in the stock ledger for the entry', (await prisma.stockLedger.count({ where: { referenceId: data?.id ?? '' } })) === 0)
  const at = async (rowNo: number) => {
    const l = lines.find((x) => x.rowNo === rowNo)
    return prisma.wipEntry.findMany({ where: { bundleId: l?.bundleId ?? '', eventType: 'OPENING' }, select: { qty: true, bucket: true, moId: true, step: { select: { departmentId: true } } } })
  }
  const stages: Array<[number, string, string, number, string | undefined]> = [
    [2, sewOp.departmentId, 'WIP', 10, before?.id],
    [3, cutOp.departmentId, 'DONE', 8, fromSo?.id],
    [4, finOp.departmentId, 'WIP', 4, openingMo?.id],
    [5, sewOp.departmentId, 'REJECTED', 6, mos.find((m) => m.made && m.id !== fromSo?.id)?.id],
  ]
  for (const [rowNo, dept, bucket, qty, moId] of stages) {
    const e = await at(rowNo)
    check(`row ${rowNo}: its bundle is on the floor at its stage (${bucket})`, e.length === 1 && e[0].step.departmentId === dept && e[0].bucket === bucket && e[0].qty === qty && e[0].moId === moId, e)
  }
  check('the message says what went on the floor', /4 production orders, 4 bundles at 3 stages/.test(saved.body?.message ?? ''), saved.body?.message)
  const stockOf = async (itemId: string) => ((await call('GET', `/inventory/stock?itemId=${itemId}`)).body?.data ?? []) as Array<{ warehouseId: string; qty?: number }>
  const floors = new Set((await prisma.warehouse.findMany({ where: { departmentId: { not: null } }, select: { id: true } })).map((w) => w.id))
  const shownA = await stockOf(itemA.id)
  const shownB = await stockOf(itemB.id)
  check('Inventory → Stock shows nothing for them at the process floors', ![...shownA, ...shownB].some((r) => floors.has(r.warehouseId)), { shownA, shownB })

  const again = await call('POST', '/inventory/opening-stock/import', await asSheet(good, `ofi-again-${stamp}`))
  check('the same sheet again: every row already brought in', rowsOf(again).length === 4 && rowsOf(again).every((r) => /Already brought in on OPS-/.test(r.problems.join(' ')) && !r.goesTo), rowsOf(again))
  const twice = await call('POST', '/inventory/opening-stock/import', { ...(await asSheet(good, `ofi-good-${stamp}`)), confirm: true, requestKey: `zz-ofi-sheet-${stamp}` })
  check('the same save sent twice: the first one back, with its bundles', twice.status === 200 && twice.body?.data?.again === true && twice.body?.data?.bundles?.length === 4 && twice.body?.data?.mos?.length === 4, twice.body?.data)

  // ── Printing the bundle stickers: one short link per order, by the opening cut records, never a list of bundles. ──
  // The links are built as the screen builds them (floorLinks), and each is asked of the stickers endpoint the print page calls.
  type Placed = { id: string; moNumber: string; made: boolean; cuttings?: string[] }
  const entryBundles = (data?.bundles ?? []) as Array<{ id: string; moId: string }>
  const printed = await Promise.all(
    (mos as Placed[]).map(async (m) => {
      const links = stickerLinks(m, entryBundles.filter((b) => b.moId === m.id).map((b) => b.id))
      const query = links.length === 1 ? new URL(links[0], 'http://x').searchParams : null
      query?.delete('mo')
      const got = query ? (((await call('GET', `/production/orders/${m.id}/stickers?${query}`)).body?.data?.bundles ?? []) as Array<{ id: string }>).map((b) => b.id).sort() : []
      return { mo: m.moNumber, made: m.made, links, got, want: entryBundles.filter((b) => b.moId === m.id).map((b) => b.id).sort() }
    }),
  )
  check(
    'each order prints from one short link by its opening cut records, with no list of bundles, whether made by the entry or added to',
    printed.length === 4 && printed.every((p) => p.links.length === 1 && /[?&]cutting=/.test(p.links[0]) && !/[?&]ids=/.test(p.links[0]) && p.links[0].length < 200),
    printed.map((p) => ({ mo: p.mo, links: p.links })),
  )
  check(
    "the stickers endpoint gives back exactly the entry's bundles for each link — not the bundle placed on the grown order earlier by hand",
    printed.every((p) => p.got.length > 0 && JSON.stringify(p.got) === JSON.stringify(p.want)) && !printed.some((p) => p.got.includes(handData?.bundles?.[0]?.id)),
    printed.map((p) => ({ mo: p.mo, made: p.made, got: p.got.length, want: p.want.length })),
  )
  const twiceMos = (twice.body?.data?.mos ?? []) as Placed[]
  check('a save sent twice gives back the same opening cut records to print by', (mos as Placed[]).every((m) => JSON.stringify(twiceMos.find((t) => t.id === m.id)?.cuttings) === JSON.stringify(m.cuttings)), { mos, twiceMos })
  const many = Array.from({ length: 550 }, (_, i) => `c${String(i).padStart(24, '0')}`)
  const fallback = stickerLinks({ id: 'cmo0000000000000000000000' }, many)
  check('without the cut records, a long list of bundles is split so no link passes 4 KB', fallback.length === 6 && fallback.every((l) => l.length < 4096) && fallback.flatMap((l) => new URL(l, 'http://x').searchParams.get('ids')!.split(',')).length === 550, fallback.map((l) => l.length))

  // ── Screens (Task 7, spec §6, §7): the old order reference beside the MO number, the MO list's words, the
  // sticker's opening cut and old references, style costing's cut, and Track & Trace's opening steps. ──
  const [sewName, finName] = [await stepName(openingMo?.id ?? '', sewOp.departmentId), await stepName(openingMo?.id ?? '', finOp.departmentId)]
  const [handEntry, sheetEntry] = [
    await prisma.openingStock.findUnique({ where: { id: handData?.id ?? '' }, select: { number: true } }),
    await prisma.openingStock.findUnique({ where: { id: data?.id ?? '' }, select: { number: true } }),
  ]
  const listedMos = await call('GET', `/production/orders?q=${encodeURIComponent(R1)}`)
  const listedMo = ((listedMos.body?.data ?? []) as Array<{ id: string; openingRef?: string | null; editBlock?: string | null }>).find((m) => m.id === openingMo?.id)
  check(
    'the MO list finds an opening order by its old reference, shows it, and says opening stock is on the floor for it',
    listedMo?.openingRef === R1 && listedMo?.editBlock === 'Opening stock is on the floor for it',
    listedMo ?? listedMos.body,
  )
  const moDetail = await call('GET', `/production/orders/${openingMo?.id}`)
  const moFlow = await call('GET', `/production/orders/${openingMo?.id}/flow`)
  check(
    'the MO window and the Production Floor carry the old reference; the MO window lists no opening cut among its cuttings',
    moDetail.body?.data?.openingRef === R1 && moFlow.body?.data?.mo?.openingRef === R1 && (moDetail.body?.data?.cuttingOrders ?? []).length === 0,
    { detail: moDetail.body?.data?.openingRef, cuttings: moDetail.body?.data?.cuttingOrders, flow: moFlow.body?.data?.mo },
  )
  const handCuts = ((handData?.mos?.[0]?.cuttings ?? []) as string[]).join(',')
  const handStickers = await call('GET', `/production/orders/${openingMo?.id}/stickers?cutting=${handCuts}`)
  const handSticker = handStickers.body?.data?.bundles?.[0]
  check(
    "the bundle sticker: the order's old reference, the opening cut and the bundle's old reference",
    handStickers.body?.data?.mo?.openingRef === R1 && handSticker?.cuttingOrder?.isOpening === true && handSticker?.oldRef === `OLD-${stamp}-1`,
    handStickers.body?.data,
  )
  // The per-style costing list (/production/style-costing/:id) was removed once the screen became
  // the register alone (main #180); it no longer publishes a raw cut count, only orderQty/producedQty/pendingQty.
  // An order with only opening pieces has nothing produced yet (so costed work is 0), and reads In Production
  // only because it carries opening pieces on the floor (production.routes.ts's status line), not because it
  // was wrongly counted as cut (Task 7's fix to cuttingByMo).
  const register = await call('GET', `/production/style-costing/register?style=${style.id}&mo=${encodeURIComponent(openingMo?.moNumber ?? '')}`)
  const regRow = ((register.body?.data?.rows ?? []) as Array<{ moId: string; status: string; producedQty: number; orderQty: number; pendingQty: number }>).find((r) => r.moId === openingMo?.id)
  check(
    'style costing: an order with only opening pieces has nothing produced, and the register still reads it as in production',
    register.status === 200 && regRow?.producedQty === 0 && regRow?.pendingQty === regRow?.orderQty && regRow?.status === 'In Production',
    { register: register.status, regRow },
  )
  const traced = await call('GET', `/trace/order/MO/${openingMo?.id}`)
  const timeline = (traced.body?.data?.timeline ?? []) as Array<{ title: string; ref: string | null; undone?: boolean }>
  check(
    'Track & Trace: each opening as "Opening: N at <stage>" with its opening stock number, no cutting for it, no second "Opening stock" line',
    timeline.some((t) => t.title === `Opening: 5 at ${sewName}` && t.ref === handEntry?.number && !t.undone) &&
      timeline.some((t) => t.title === `Opening: 4 at ${finName}` && t.ref === sheetEntry?.number) &&
      !timeline.some((t) => (t.ref ?? '').startsWith('OPEN/') || t.title.startsWith('Opening stock')),
    timeline,
  )
  const hits = await call('GET', `/trace/search?q=${encodeURIComponent(R1)}`)
  check(
    '… the order found by its old reference, and shown beside its number',
    traced.body?.data?.mos?.[0]?.openingRef === R1 && ((hits.body?.data ?? []) as Array<{ kind: string; id: string; sub: string }>).some((h) => h.kind === 'MO' && h.id === openingMo?.id && h.sub.includes(R1)),
    { mos: traced.body?.data?.mos, hits: hits.body?.data },
  )

  // ── The 19-column sheet: fabric at the cutting floor still goes to stock; a garment there goes on the floor. ──
  const base = { 'Opening Date': today, 'Stock Status': 'OK' }
  const mixed = [
    { ...base, Process: 'Cutting', 'Item Code': fabric?.code, UOM: 'mtr', 'Opening Qty': 12, 'Unit Rate': 100, 'Lot / Batch / Roll No.': `L-${stamp}` }, // 2: fabric
    { ...base, Process: 'Stitching', 'Order No.': R1, 'Style / Article No.': style.code, 'Item Code': itemA.code, Colour: A, Size: M.code, 'Opening Qty': 3, 'Unit Rate': 60 }, // 3: a garment
  ]
  const mixedCheck = await call('POST', '/inventory/opening-stock/import', await sheet(null, mixed, `ofi-mixed-${stamp}`))
  check('19 columns: the fabric has no "Goes to", the garment grows the opening MO', !rowOf(mixedCheck, 2)?.goesTo && rowOf(mixedCheck, 2)?.problems.length === 0 && rowOf(mixedCheck, 3)?.goesTo === `${openingMo?.moNumber} (opening, adds to it) · ${await stepName(openingMo?.id ?? '', sewOp.departmentId)}`, rowsOf(mixedCheck))
  const mixedSaved = await call('POST', '/inventory/opening-stock/import', { ...(await sheet(null, mixed, `ofi-mixed-${stamp}`)), confirm: true })
  const mixedLines = await prisma.openingStockLine.findMany({ where: { openingStockId: mixedSaved.body?.data?.id ?? '' }, orderBy: { rowNo: 'asc' }, select: { rowNo: true, moId: true, bundleId: true, ledgerId: true, warehouse: { select: { name: true } } } })
  const fabricLedger = await prisma.stockLedger.findMany({ where: { referenceId: mixedSaved.body?.data?.id ?? '' }, select: { itemId: true, inQty: true, warehouse: { select: { name: true, departmentId: true } } } })
  check(
    'fabric at the cutting floor still posts to the stock ledger there; the garment does not',
    mixedSaved.status === 201 && fabricLedger.length === 1 && fabricLedger[0].itemId === fabric?.id && fabricLedger[0].warehouse.departmentId === cutOp.departmentId && Number(fabricLedger[0].inQty) === 12 &&
      !!mixedLines[0]?.ledgerId && !mixedLines[0]?.moId && mixedLines[1]?.moId === openingMo?.id && !!mixedLines[1]?.bundleId && !mixedLines[1]?.ledgerId,
    { status: mixedSaved.status, body: mixedSaved.status === 201 ? undefined : mixedSaved.body, fabricLedger, mixedLines },
  )
  const fabricShown = await stockOf(fabric?.id ?? '')
  check('Inventory → Stock shows the fabric at the cutting floor', fabricShown.some((r) => floors.has(r.warehouseId)), fabricShown)

  // C was counted among the colours without one: approved now, it is not.
  await approvedBom(prisma, style.id, C)
  const allBoms = await unbomedNow()
  check('readiness: C, without a BOM until now, was one of them', twoBoms.count - allBoms.count === 1, { before: twoBoms.count, after: allBoms.count })

  // ── Taking back (Task 5, spec §9): Set rate and a rate correction on the line alone, a quantity correction
  // refused, one row taken back, then the rest of the entry; and the sheet entry taken back whole. ──
  const approve = (id: string | undefined) => call('POST', `/inventory/opening-stock/changes/${id}/approve`, {})
  const piecesOf = async (bundleId: string | null) => (bundleId ? ((await prisma.wipEntry.aggregate({ where: { bundleId }, _sum: { qty: true } }))._sum.qty ?? 0) : 0)
  const R5 = `ZZ-ORD5-${stamp}`
  const tbLines = [
    { ...handLine, order: R5, bundle: `OLD-${stamp}-T1`, size: S.code, qty: 4, rate: '' },
    { ...handLine, order: R5, bundle: `OLD-${stamp}-T2`, size: M.code, qty: 3, rate: 30 },
  ]
  const tb = await call('POST', '/inventory/opening-stock/entry', { ...handBody, lines: tbLines, confirm: true, requestKey: `zz-ofi-tb-${stamp}` })
  const tbId: string = tb.body?.data?.id ?? ''
  const tbMo = tb.body?.data?.mos?.[0] as { id: string; moNumber: string; made: boolean } | undefined
  const tbRows = await prisma.openingStockLine.findMany({ where: { openingStockId: tbId }, orderBy: { rowNo: 'asc' }, select: { id: true, rowNo: true, bundleId: true, valuationPending: true } })
  check('take-back: an entry of two rows on a new opening MO, one waiting for its rate', tb.status === 201 && tbRows.length === 2 && tbRows[0].valuationPending && !tbRows[1].valuationPending && !!tbMo?.made, tb.body)
  const [t1, t2] = tbRows
  const ledgerOf = () => prisma.stockLedger.count({ where: { OR: [{ referenceId: tbId }, { itemId: itemA.id }] } })
  const ledgerBefore = await ledgerOf()
  const rated = await call('POST', `/inventory/opening-stock/lines/${t1?.id}/rate`, { rate: 50 })
  const t1Rated = await prisma.openingStockLine.findUnique({ where: { id: t1?.id ?? '' }, select: { unitRate: true, value: true, valuationPending: true, ledgerId: true } })
  check(
    'Set rate on a floor line: the line valued, no stock movement',
    rated.status === 200 && Number(t1Rated?.value) === 200 && !t1Rated?.valuationPending && !t1Rated?.ledgerId && /production floor/.test(rated.body?.message ?? ''),
    { rated: rated.body, t1Rated },
  )
  const qtyAsked = await call('POST', `/inventory/opening-stock/${tbId}/changes`, { kind: 'CORRECTION', reason: 'Recounted', lines: [{ lineId: t2?.id, qty: 2 }] })
  check('quantity correction refused for floor lines', qtyAsked.status === 400 && qtyAsked.body?.message === 'Pieces on the floor are not changed in place: take the row back and enter it again.', qtyAsked.body)
  const rateAsked = await call('POST', `/inventory/opening-stock/${tbId}/changes`, { kind: 'CORRECTION', reason: 'Rate from the costing sheet', lines: [{ lineId: t2?.id, rate: 35 }] })
  const rateOk = await approve(rateAsked.body?.data?.id)
  const t2Rated = await prisma.openingStockLine.findUnique({ where: { id: t2?.id ?? '' }, select: { unitRate: true, value: true, qty: true, ledgerId: true } })
  check(
    'rate correction still allowed: on the line alone',
    rateAsked.status === 201 && rateOk.status === 200 && Number(t2Rated?.unitRate) === 35 && Number(t2Rated?.value) === 105 && Number(t2Rated?.qty) === 3 && !t2Rated?.ledgerId,
    { rateAsked: rateAsked.body, rateOk: rateOk.body, t2Rated },
  )
  const rowAsked = await call('POST', `/inventory/opening-stock/${tbId}/changes`, { kind: 'REVERSAL', reason: 'Wrong size on the first row', lines: [{ lineId: t1?.id }] })
  check('one row asked to be taken back, named in the message', rowAsked.status === 201 && /taking back row 1 asked for/.test(rowAsked.body?.message ?? ''), rowAsked.body)
  const rowOk = await approve(rowAsked.body?.data?.id)
  check(
    'one row taken back: its bundle off the floor, the other row and the MO kept',
    rowOk.status === 200 && (await piecesOf(t1?.bundleId ?? null)) === 0 && (await piecesOf(t2?.bundleId ?? null)) === 3 && !!(await prisma.manufacturingOrder.findUnique({ where: { id: tbMo?.id ?? '' } })) &&
      /row 1 taken back off the production floor/.test(rowOk.body?.message ?? ''),
    rowOk.body,
  )
  const tbDetail = await call('GET', `/inventory/opening-stock/${tbId}`)
  const shown = (id?: string) => ((tbDetail.body?.data?.lines ?? []) as Array<{ id: string; takenBack: boolean; bundle: { code: string } | null }>).find((l) => l.id === id)
  check('the entry shows the row taken back, and the other on its bundle', shown(t1?.id)?.takenBack === true && shown(t2?.id)?.takenBack === false && !!shown(t2?.id)?.bundle?.code, tbDetail.body?.data?.lines)
  const restAsked = await call('POST', `/inventory/opening-stock/${tbId}/changes`, { kind: 'REVERSAL', reason: 'The whole entry was wrong' })
  const restOk = await approve(restAsked.body?.data?.id)
  const tbAfter = await prisma.openingStock.findUnique({ where: { id: tbId }, select: { reversedAt: true } })
  check(
    'the rest of the entry taken back: the MO it made removed, the entry reversed',
    restOk.status === 200 && !(await prisma.manufacturingOrder.findUnique({ where: { id: tbMo?.id ?? '' } })) && !!tbAfter?.reversedAt && restOk.body?.message?.includes(`${tbMo?.moNumber} removed`),
    { restOk: restOk.body, tbAfter },
  )
  check('… and nothing in the stock ledger for any of it', (await ledgerOf()) === ledgerBefore, { before: ledgerBefore, after: await ledgerOf() })
  const reEntered = await call('POST', '/inventory/opening-stock/entry', { ...handBody, lines: tbLines })
  check('the same rows may be entered again after', rowsOf(reEntered).length === 2 && rowsOf(reEntered).every((r) => !r.problems.length && r.goesTo === `New production order (opening) · ref ${R5}`), rowsOf(reEntered))

  // A bundle sent on through a transfer card: taking the entry back is refused when asked for, naming it, and
  // nothing is left waiting; the other row is still taken back on its own.
  const R7 = `ZZ-ORD7-${stamp}`
  const mvLines = [
    { ...handLine, order: R7, bundle: `OLD-${stamp}-M1`, size: S.code, qty: 4 },
    { ...handLine, order: R7, bundle: `OLD-${stamp}-M2`, size: M.code, qty: 2 },
  ]
  const mv = await call('POST', '/inventory/opening-stock/entry', { ...handBody, lines: mvLines, confirm: true, requestKey: `zz-ofi-mv-${stamp}` })
  const mvId: string = mv.body?.data?.id ?? ''
  const mvRows = await prisma.openingStockLine.findMany({ where: { openingStockId: mvId }, orderBy: { rowNo: 'asc' }, select: { id: true, moId: true, bundleId: true, bundle: { select: { code: true } } } })
  const [m1, m2] = mvRows
  const fromStitch = await prisma.mOStep.findFirst({ where: { moId: m1?.moId ?? '', departmentId: sewOp.departmentId }, select: { id: true } })
  const sent = await call('POST', `/production/orders/${m1?.moId}/transfers`, { fromStepId: fromStitch?.id, lines: [{ bundleId: m1?.bundleId, qty: 4 }] })
  const pendingMv = () => prisma.openingStockChange.count({ where: { openingStockId: mvId, status: 'PENDING' } })
  const mvWhole = await call('POST', `/inventory/opening-stock/${mvId}/changes`, { kind: 'REVERSAL', reason: 'Whole entry wrong' })
  check(
    'a bundle sent on: taking the entry back is refused when asked for, naming the bundle, and nothing is left waiting',
    mv.status === 201 && sent.status === 201 && mvWhole.status === 409 && mvWhole.body?.code === 'MOVED_ON' && String(mvWhole.body?.message ?? '').includes(m1?.bundle?.code ?? '§') && (await pendingMv()) === 0,
    { mv: mv.status, sent: sent.body?.message ?? sent.body, mvWhole: mvWhole.body },
  )
  const mvRow2 = await call('POST', `/inventory/opening-stock/${mvId}/changes`, { kind: 'REVERSAL', reason: 'Second row only', lines: [{ lineId: m2?.id }] })
  const mvRow2Ok = await approve(mvRow2.body?.data?.id)
  check('… the other row is still taken back on its own', mvRow2.status === 201 && mvRow2Ok.status === 200 && (await piecesOf(m2?.bundleId ?? null)) === 0 && (await piecesOf(m1?.bundleId ?? null)) === 4, { mvRow2: mvRow2.body, mvRow2Ok: mvRow2Ok.body })

  // The sheet entry, whole: the MO made before stays with its cut total back; the MO from the sales order and the
  // new opening MO it made are removed (the sales order confirmed again); the opening MO it grew stays, smaller.
  const grownBefore = await prisma.manufacturingOrder.findUnique({ where: { id: openingMo?.id ?? '' }, select: { totalPlannedQty: true, totalCutQty: true } })
  const newOpening = mos.find((m) => m.made && m.id !== fromSo?.id)
  const sheetAsked = await call('POST', `/inventory/opening-stock/${data?.id}/changes`, { kind: 'REVERSAL', reason: 'Entered against the wrong orders' })
  const sheetOk = await approve(sheetAsked.body?.data?.id)
  const [beforeAfter, grownAfter, soAfter] = await Promise.all([
    prisma.manufacturingOrder.findUnique({ where: { id: before?.id ?? '' }, select: { totalCutQty: true, totalPlannedQty: true, actualStartDate: true } }),
    prisma.manufacturingOrder.findUnique({ where: { id: openingMo?.id ?? '' }, select: { totalPlannedQty: true, totalCutQty: true } }),
    prisma.salesOrder.findUnique({ where: { id: so.id }, select: { status: true } }),
  ])
  check(
    'the sheet entry taken back: the MO made before stays, its cut total back and no start date',
    sheetOk.status === 200 && beforeAfter?.totalCutQty === 0 && beforeAfter.totalPlannedQty === 50 && beforeAfter.actualStartDate === null,
    { sheetOk: sheetOk.body, beforeAfter },
  )
  check(
    '… the MO from the sales order and the new opening MO removed, the sales order confirmed again',
    !(await prisma.manufacturingOrder.findUnique({ where: { id: fromSo?.id ?? '' } })) && !(await prisma.manufacturingOrder.findUnique({ where: { id: newOpening?.id ?? '' } })) && soAfter?.status === 'CONFIRMED',
    { soAfter, removed: sheetOk.body?.message },
  )
  check(
    '… the opening MO it grew stays, its plan and cut down by the 4 pieces it added',
    grownAfter?.totalPlannedQty === (grownBefore?.totalPlannedQty ?? 0) - 4 && grownAfter?.totalCutQty === (grownBefore?.totalCutQty ?? 0) - 4,
    { grownBefore, grownAfter },
  )

  // ── After taking back (Task 7, carried items 4 and 5): Track & Trace shows the take-back and survives the orders
  // it removed; the stickers of a removed order say so in words; a bundle taken back is not printed. ──
  const sheetChange = await prisma.openingStockChange.findUnique({ where: { id: sheetAsked.body?.data?.id ?? '' }, select: { number: true } })
  const tracedBefore = await call('GET', `/trace/order/MO/${before?.id}`)
  const tlBefore = (tracedBefore.body?.data?.timeline ?? []) as Array<{ title: string; ref: string | null; undone?: boolean }>
  check(
    'Track & Trace: an opening taken back is shown undone, with "Opening taken back" and the change that took it back',
    tracedBefore.status === 200 && tlBefore.some((t) => t.title === `Opening: 10 at ${mStitch}` && t.undone) &&
      tlBefore.some((t) => t.title === `Opening taken back: 10 at ${mStitch}` && t.ref === sheetChange?.number) && !tlBefore.some((t) => t.title.startsWith('Opening stock')),
    tlBefore,
  )
  const tracedSo = await call('GET', `/trace/order/SO/${so.id}`)
  const tlSo = (tracedSo.body?.data?.timeline ?? []) as Array<{ title: string; ref: string | null; undone?: boolean }>
  check(
    '… a sales order whose opening production order was removed still opens, its opening shown taken back',
    tracedSo.status === 200 && tlSo.some((t) => t.title.startsWith('Opening stock taken back: 8 ') && t.undone && t.ref === sheetEntry?.number),
    { status: tracedSo.status, tlSo },
  )
  const tracedGone = await call('GET', `/trace/order/MO/${tbMo?.id}`)
  check('… and the removed order itself answers in words', tracedGone.status === 404 && typeof tracedGone.body?.message === 'string', tracedGone.body)
  const goneStickers = await call('GET', `/production/orders/${tbMo?.id}/stickers?cutting=${((tb.body?.data?.mos?.[0]?.cuttings ?? []) as string[]).join(',')}`)
  check(
    'the stickers of an order removed by a take-back: plain words, nothing to print',
    goneStickers.status === 404 && /is no longer there/.test(goneStickers.body?.message ?? ''),
    goneStickers.body,
  )
  const mvCuts = ((mv.body?.data?.mos?.[0]?.cuttings ?? []) as string[]).join(',')
  const mvStickers = await call('GET', `/production/orders/${m1?.moId}/stickers?cutting=${mvCuts}`)
  const mvPrinted = (mvStickers.body?.data?.bundles ?? []) as Array<{ id: string }>
  check(
    'a bundle taken back is not printed and is counted as gone; the one still on the floor prints',
    mvStickers.status === 200 && mvPrinted.length === 1 && mvPrinted[0].id === m1?.bundleId && mvStickers.body?.data?.missing?.takenBack === 1,
    { bundles: mvPrinted, missing: mvStickers.body?.data?.missing },
  )
  const askedGone = await call('GET', `/production/orders/${m1?.moId}/stickers?ids=${m1?.bundleId},zzgone${stamp}`)
  check(
    '… and a bundle asked for that is no longer there is counted, not an error',
    askedGone.status === 200 && (askedGone.body?.data?.bundles ?? []).length === 1 && askedGone.body?.data?.missing?.bundles === 1,
    askedGone.body?.data?.missing ?? askedGone.body,
  )

  console.log(`\n${pass} passed, ${fail} failed — ZZTEST data stays on the demo (run ${stamp})`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1 })
  .finally(() => prisma.$disconnect())
