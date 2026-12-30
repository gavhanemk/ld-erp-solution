import { createHash } from 'node:crypto'
import ExcelJS from 'exceljs'
import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { packDefaults } from './stickers.service'

/*
 * Opening Stock as one count sheet (26 Dec 2026, the owner: "Make Opening Stock faster"): the raw materials of the
 * categories ticked, a row per stock code with its last purchase rate and what is already counted, an Excel count
 * sheet to fill offline (fabric one row per roll), its upload checked row by row, and drafts kept on the server.
 * Nothing here moves stock: the lines go to the opening stock entry, checked and posted as every entry is.
 */

const low = (s?: string | null) => (s ?? '').trim().toLowerCase()
const squash = (s?: string | null) => low(s).replace(/[\s._-]+/g, '')
const round3 = (n: number) => Math.round(n * 1000) / 1000
const isFabricName = (s?: string | null) => /fabric/i.test(s ?? '')

/** One stock code on the count sheet. */
export interface CountItem {
  id: string
  code: string
  name: string
  /** The item it is a colour or size of (BUT-001 for BUT-001/14L-WT); null for an item with no variants. */
  parent: { id: string; code: string; name: string } | null
  colour: string | null
  size: string | null
  unit: string
  decimals: number | null
  categoryId: string
  category: string
  fabric: boolean
  /** Whether it is kept in packages at all — its category's own setting, the same rule Purchase GRN and
      Job Work In already read (Masters → Item Categories → "Kept as labelled packages"). */
  tracked: boolean
  packType: string | null
  packUnit: string | null
  /** What one full package holds, if the item remembers one from before. */
  perPack: number | null
  standardRate: number | null
  /** The newest purchase rate per the item's own unit, and when. */
  lastRate: number | null
  lastAt: Date | null
  /** Opening stock already counted, by store. */
  counted: Array<{ warehouseId: string; store: string; number: string }>
}

/** The raw-material categories a count sheet loads from: the sub-categories of Raw Materials (or a category without any). */
export async function countCategories() {
  const cats = await prisma.itemCategory.findMany({
    where: { isActive: true },
    select: { id: true, name: true, parentId: true, itemGroup: true, parent: { select: { itemGroup: true, name: true } } },
    orderBy: { name: 'asc' },
  })
  const raw = cats.filter((c) => (c.parentId ? c.parent?.itemGroup : c.itemGroup) === 'RAW_MATERIALS')
  const parents = new Set(raw.map((c) => c.parentId).filter(Boolean))
  return raw.filter((c) => c.parentId || !parents.has(c.id)).map((c) => ({ id: c.id, name: c.name, fabric: isFabricName(c.name) || isFabricName(c.parent?.name) }))
}

/** The stock codes of some categories (or one search), for the count sheet: never an item with variants itself. */
export async function countItems(opts: { categoryIds?: string[]; q?: string | null; ids?: string[] }) {
  const cats = await countCategories()
  const ids = opts.categoryIds?.length ? cats.filter((c) => opts.categoryIds!.includes(c.id)).map((c) => c.id) : cats.map((c) => c.id)
  const q = (opts.q ?? '').trim()
  const items = await prisma.item.findMany({
    where: {
      isActive: true,
      categoryId: { in: ids },
      variants: { none: {} },
      ...(opts.ids?.length ? { id: { in: opts.ids } } : {}),
      ...(q ? { OR: [{ code: { contains: q, mode: 'insensitive' } }, { name: { contains: q, mode: 'insensitive' } }, { parentItem: { code: { contains: q, mode: 'insensitive' } } }] } : {}),
    },
    select: {
      id: true,
      code: true,
      name: true,
      color: true,
      size: true,
      decimalPlaces: true,
      standardRate: true,
      categoryId: true,
      category: { select: { name: true } },
      uom: { select: { symbol: true } },
      parentItem: { select: { id: true, code: true, name: true } },
    },
    orderBy: [{ category: { name: 'asc' } }, { code: 'asc' }],
    take: q ? 60 : 5000,
  })
  const itemIds = items.map((i) => i.id)
  const [rates, counted, packed] = await Promise.all([
    itemIds.length
      ? prisma.$queryRaw<Array<{ itemId: string; rate: number; at: Date }>>`
          SELECT DISTINCT ON (l."itemId") l."itemId", (l."unitRate" / COALESCE(NULLIF(l."uomFactor", 0), 1))::float8 AS rate, p."poDate" AS at
          FROM ld_erp.purchase_order_lines l
          JOIN ld_erp.purchase_orders p ON p.id = l."poId"
          WHERE l."itemId" = ANY(${itemIds}) AND p."deletedAt" IS NULL AND p.status IN ('SENT', 'PARTIALLY_RECEIVED', 'COMPLETED') AND l."unitRate" > 0
          ORDER BY l."itemId", p."poDate" DESC, p."createdAt" DESC`
      : [],
    itemIds.length
      ? prisma.openingStockLine.findMany({
          where: { itemId: { in: itemIds }, qty: { gt: 0 }, openingStock: { reversedAt: null } },
          select: { itemId: true, warehouseId: true, warehouse: { select: { name: true } }, openingStock: { select: { number: true } } },
          distinct: ['itemId', 'warehouseId'],
        })
      : [],
    itemIds.length ? packDefaults(itemIds) : new Map(),
  ])
  const rateOf = new Map(rates.map((r) => [r.itemId, r]))
  const catOf = new Map(cats.map((c) => [c.id, c]))
  const out: CountItem[] = items.map((i) => ({
    id: i.id,
    code: i.code,
    name: i.name,
    parent: i.parentItem,
    colour: i.color,
    size: i.size,
    unit: i.uom?.symbol ?? '',
    decimals: i.decimalPlaces,
    categoryId: i.categoryId,
    category: i.category?.name ?? '',
    fabric: catOf.get(i.categoryId)?.fabric ?? false,
    tracked: packed.get(i.id)?.tracked ?? false,
    packType: packed.get(i.id)?.packType ?? null,
    packUnit: packed.get(i.id)?.packUnit ?? null,
    perPack: packed.get(i.id)?.perPack ?? null,
    standardRate: i.standardRate != null ? Number(i.standardRate) : null,
    lastRate: rateOf.has(i.id) ? Math.round(rateOf.get(i.id)!.rate * 100) / 100 : null,
    lastAt: rateOf.get(i.id)?.at ?? null,
    counted: counted.filter((c) => c.itemId === i.id).map((c) => ({ warehouseId: c.warehouseId, store: c.warehouse.name, number: c.openingStock.number })),
  }))
  // The stores, with what kind of place each is: a raw material in a finished-goods store is warned about.
  const stores = await prisma.warehouse.findMany({ where: { isActive: true, departmentId: null }, select: { id: true, name: true, kind: true }, orderBy: { name: 'asc' } })
  return { items: out, categories: cats, usualStores: await usualStores(ids), stores }
}

/** Where each category's stock is kept now (stickers in store), most first: what a row's store is checked against. */
async function usualStores(categoryIds: string[]) {
  const pkgs = await prisma.stockPackage.findMany({
    where: { status: 'IN_STOCK', item: { categoryId: { in: categoryIds } } },
    select: { warehouseId: true, item: { select: { categoryId: true } } },
    take: 50000,
  })
  const tally = new Map<string, Map<string, number>>()
  for (const p of pkgs) {
    const t = tally.get(p.item.categoryId) ?? new Map<string, number>()
    t.set(p.warehouseId, (t.get(p.warehouseId) ?? 0) + 1)
    tally.set(p.item.categoryId, t)
  }
  return Object.fromEntries([...tally.entries()].map(([c, t]) => [c, [...t.entries()].sort((a, b) => b[1] - a[1]).map(([warehouseId, n]) => ({ warehouseId, n }))]))
}

// ── The Excel count sheet ──────────────────────────────────────────────────

const ITEMS_TAB = 'Items'
const ROLLS_TAB = 'Fabric rolls'
const ITEM_HEADS = ['Item Code', 'Item Name', 'Colour', 'Size', 'Unit', 'Store', 'Last Rate (₹)', 'Opening Qty', 'Rate (₹)', 'Remarks']
const ROLL_HEADS = ['Item Code', 'Item Name', 'Colour', 'Unit', 'Store', 'Lot', 'Roll No.', 'Metres', 'Rate (₹)', 'Last Rate (₹)']

function headRow(sheet: ExcelJS.Worksheet, heads: string[], widths: number[]) {
  sheet.columns = heads.map((h, i) => ({ header: h, width: widths[i] }))
  const r = sheet.getRow(1)
  r.font = { bold: true }
  r.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8F1EF' } }
  sheet.views = [{ state: 'frozen', ySplit: 1 }]
}

/** The count sheet of the items loaded: an Items tab, a Fabric rolls tab (a row per roll), and how to fill it. */
export async function buildCountSheet(items: CountItem[], storeName: string): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'LD ERP'
  const its = wb.addWorksheet(ITEMS_TAB)
  headRow(its, ITEM_HEADS, [20, 32, 12, 8, 7, 22, 13, 13, 11, 30])
  for (const i of items.filter((x) => !x.fabric)) its.addRow([i.code, i.parent?.name ?? i.name, i.colour ?? '', i.size ?? '', i.unit, storeName, i.lastRate ?? '', null, i.lastRate ?? '', ''])
  const rolls = wb.addWorksheet(ROLLS_TAB)
  headRow(rolls, ROLL_HEADS, [20, 32, 12, 7, 22, 16, 11, 10, 11, 13])
  for (const i of items.filter((x) => x.fabric)) rolls.addRow([i.code, i.parent?.name ?? i.name, i.colour ?? '', i.unit, storeName, '', '', null, i.lastRate ?? '', i.lastRate ?? ''])
  for (const sh of [its, rolls]) {
    sh.getColumn(1).font = { name: 'Consolas' }
    for (const c of sh === its ? [7, 8, 9] : [8, 9, 10]) sh.getColumn(c).numFmt = '0.###'
  }
  const how = wb.addWorksheet('How to fill')
  how.getColumn(1).width = 110
  for (const line of [
    'How to fill the count sheet',
    '',
    'Items: type what you counted in Opening Qty. Leave it blank if you did not count it: a blank row is not saved.',
    '         Type 0 when you counted it and found none.',
    'Rate (₹) starts at the last purchase rate. Change it where the stock is worth something else. Each size has its own row and rate.',
    'Store starts at the store chosen on screen. Change it on a row whose stock is somewhere else.',
    '',
    'Fabric rolls: one row per roll. Copy a row for each more roll of the same fabric and colour.',
    '         Lot is the supplier lot or dye lot; Roll No. is the number on the roll; Metres is what the roll holds.',
    '',
    'Keep the Item Code as it is: the sheet is matched by it. A code that is not in Items & Products is shown as an error and never made.',
    'Upload it on Opening Stock → Raw materials → Upload sheet. You see every good row and every error row before anything is saved.',
  ])
    how.addRow([line])
  how.getRow(1).font = { bold: true, size: 13 }
  return Buffer.from(await wb.xlsx.writeBuffer())
}

export interface SheetError {
  tab: string
  row: number
  code: string
  problem: string
}

/** A filled count sheet, checked row by row: the good rows for the screen, the bad ones with their reason. Nothing is saved. */
export async function checkCountSheet(file: Buffer) {
  const fileHash = createHash('sha256').update(file).digest('hex')
  const wb = new ExcelJS.Workbook()
  try {
    await wb.xlsx.load(file as unknown as ArrayBuffer)
  } catch {
    throw new AppError('That file is not an Excel count sheet (.xlsx). Download the sheet from this screen and fill it in.', 400, 'NOT_A_SHEET')
  }
  const tab = (name: string) => wb.worksheets.find((w) => low(w.name) === low(name))
  const its = tab(ITEMS_TAB)
  const rolls = tab(ROLLS_TAB)
  if (!its && !rolls) throw new AppError(`That is not the count sheet: it has no "${ITEMS_TAB}" or "${ROLLS_TAB}" tab. Download the sheet from this screen.`, 400, 'NOT_A_SHEET')

  const text = (v: ExcelJS.CellValue) => {
    if (v == null) return ''
    if (typeof v === 'object' && 'result' in (v as object)) return String((v as { result: unknown }).result ?? '')
    if (typeof v === 'object' && 'text' in (v as object)) return String((v as { text: unknown }).text ?? '')
    if (typeof v === 'object' && 'richText' in (v as object)) return (v as { richText: Array<{ text: string }> }).richText.map((t) => t.text).join('')
    return String(v)
  }
  const cols = (sheet: ExcelJS.Worksheet) => {
    const m = new Map<string, number>()
    sheet.getRow(1).eachCell((c, i) => m.set(squash(text(c.value)), i))
    return (head: string) => m.get(squash(head)) ?? -1
  }
  const num = (s: string) => (s.trim() === '' ? null : Number(s.replace(/,/g, '')))

  type Row = { tab: string; row: number; code: string; qty: string; rate: string; store: string; lot?: string; roll?: string }
  const read = (sheet: ExcelJS.Worksheet | undefined, heads: { qty: string }) => {
    const out: Row[] = []
    if (!sheet) return out
    const at = cols(sheet)
    sheet.eachRow((r, n) => {
      if (n === 1) return
      const cell = (head: string) => (at(head) > 0 ? text(r.getCell(at(head)).value).trim() : '')
      const row: Row = { tab: sheet.name, row: n, code: cell('Item Code'), qty: cell(heads.qty), rate: cell('Rate (₹)'), store: cell('Store'), lot: cell('Lot'), roll: cell('Roll No.') }
      if (!row.code && !row.qty) return
      out.push(row)
    })
    return out
  }
  const itemRows = read(its, { qty: 'Opening Qty' }).filter((r) => r.qty !== '')
  const rollRows = read(rolls, { qty: 'Metres' }).filter((r) => r.qty !== '')

  const codes = [...new Set([...itemRows, ...rollRows].map((r) => low(r.code)).filter(Boolean))]
  const [items, stores, saved] = await Promise.all([
    codes.length
      ? prisma.item.findMany({
          where: { OR: codes.map((code) => ({ code: { equals: code, mode: 'insensitive' as const } })) },
          select: { id: true, code: true, isActive: true, decimalPlaces: true, category: { select: { name: true, parent: { select: { name: true } } } }, _count: { select: { variants: true } } },
        })
      : [],
    prisma.warehouse.findMany({ where: { isActive: true, departmentId: null }, select: { id: true, name: true, code: true } }),
    prisma.openingStock.findFirst({ where: { fileHash, reversedAt: null }, select: { number: true } }),
  ])
  const itemOf = new Map(items.map((i) => [low(i.code), i]))
  const storeOf = (s: string) => stores.find((w) => squash(w.name) === squash(s) || squash(w.code) === squash(s))
  const errors: SheetError[] = []
  const good: Array<{ itemId: string; code: string; qty: number; rate: number | null; storeId: string | null; lot: string; roll: string; roll_: boolean }> = []
  for (const r of [...itemRows, ...rollRows]) {
    const isRoll = r.tab === rolls?.name
    const bad = (problem: string) => errors.push({ tab: r.tab, row: r.row, code: r.code, problem })
    const it = itemOf.get(low(r.code))
    const qty = num(r.qty)
    const rate = num(r.rate)
    const fabric = it ? isFabricName(it.category?.name) || isFabricName(it.category?.parent?.name) : false
    if (!r.code) bad('No Item Code.')
    else if (!it) bad(`${r.code} is not in Items & Products. Nothing is made from the sheet: add the item first, or correct the code.`)
    else if (!it.isActive) bad(`${it.code} is switched off in Items & Products.`)
    else if (it._count.variants) bad(`${it.code} comes in variants: count each of them on its own row.`)
    else if (qty === null || Number.isNaN(qty)) bad(`${isRoll ? 'Metres' : 'Opening Qty'} "${r.qty}" is not a number.`)
    else if (qty < 0) bad(`${isRoll ? 'Metres' : 'Opening Qty'} cannot be below nought.`)
    else if (isRoll && qty === 0) bad('A roll of 0 metres: leave the row out.')
    else if (rate !== null && (Number.isNaN(rate) || rate < 0)) bad(`Rate "${r.rate}" is not a rate.`)
    else if (r.store && !storeOf(r.store)) bad(`There is no store "${r.store}".`)
    else if (!isRoll && fabric && qty > 0) bad(`${it.code} is fabric: enter it on the ${ROLLS_TAB} tab, a row per roll.`)
    else if (it.decimalPlaces === 0 && !Number.isInteger(qty)) bad(`${it.code} is counted in whole numbers: ${qty} is not one.`)
    else good.push({ itemId: it.id, code: it.code, qty: round3(qty), rate, storeId: r.store ? storeOf(r.store)!.id : null, lot: r.lot ?? '', roll: r.roll ?? '', roll_: isRoll })
  }
  return {
    fileHash,
    savedAs: saved?.number ?? null,
    items: good.filter((g) => !g.roll_).map(({ roll_: _r, lot: _l, roll: _o, ...g }) => g),
    rolls: good.filter((g) => g.roll_).map(({ roll_: _r, ...g }) => g),
    errors,
    checked: itemRows.length + rollRows.length,
  }
}

// ── Drafts on the server ───────────────────────────────────────────────────

const userNames = async (ids: Array<string | null>) => {
  const want = [...new Set(ids.filter((x): x is string => !!x))]
  const users = want.length ? await prisma.user.findMany({ where: { id: { in: want } }, select: { id: true, name: true } }) : []
  return new Map(users.map((u) => [u.id, u.name]))
}

/** The open drafts of a kind, newest first: who last changed each and when, and how far it has got. */
export async function listDrafts(kind: string) {
  const rows = await prisma.openingStockDraft.findMany({ where: { kind, closedAt: null }, orderBy: { updatedAt: 'desc' }, take: 20 })
  const names = await userNames(rows.flatMap((r) => [r.createdById, r.updatedById]))
  return rows.map((r) => {
    // The screen keeps the whole entry; its count sheet's rows are under `sheet` (a fabric's rolls count as entered).
    const d = (r.data ?? {}) as { rows?: Array<{ qty?: string; rolls?: unknown[] }>; sheet?: { rows?: Array<{ qty?: string; rolls?: unknown[] }> } }
    const rows = d.sheet?.rows ?? d.rows ?? []
    const all = rows.length
    const entered = rows.filter((x) => (x.qty ?? '').trim() !== '' || (x.rolls?.length ?? 0) > 0).length
    return { id: r.id, version: r.version, updatedAt: r.updatedAt, by: names.get(r.updatedById ?? r.createdById ?? '') ?? null, startedBy: names.get(r.createdById ?? '') ?? null, rows: all, entered }
  })
}

export async function getDraft(id: string) {
  const d = await prisma.openingStockDraft.findUnique({ where: { id } })
  if (!d || d.closedAt) throw new AppError('That draft is no longer open: it was saved or thrown away.', 404, 'DRAFT_GONE')
  const names = await userNames([d.updatedById ?? d.createdById])
  return { id: d.id, kind: d.kind, version: d.version, data: d.data, updatedAt: d.updatedAt, by: names.get(d.updatedById ?? d.createdById ?? '') ?? null }
}

export async function createDraft(kind: string, data: unknown, userId: string | null) {
  const d = await prisma.openingStockDraft.create({ data: { kind, data: data as object, createdById: userId, updatedById: userId } })
  return { id: d.id, version: d.version, updatedAt: d.updatedAt }
}

/** Saved over the version it was read at; a newer one (someone else carried on) is not overwritten. */
export async function saveDraft(id: string, data: unknown, version: number, userId: string | null) {
  const done = await prisma.openingStockDraft.updateMany({ where: { id, version, closedAt: null }, data: { data: data as object, version: { increment: 1 }, updatedById: userId } })
  if (!done.count) {
    const now = await prisma.openingStockDraft.findUnique({ where: { id }, select: { closedAt: true, updatedById: true, updatedAt: true } })
    if (!now || now.closedAt) throw new AppError('That draft is no longer open: it was saved or thrown away.', 404, 'DRAFT_GONE')
    const names = await userNames([now.updatedById])
    throw new AppError(
      `${names.get(now.updatedById ?? '') ?? 'Someone'} changed this draft at ${now.updatedAt.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })}. Open it again to carry on from their changes.`,
      409,
      'DRAFT_CHANGED',
    )
  }
  return { id, version: version + 1 }
}

export async function closeDraft(id: string, userId: string | null) {
  await prisma.openingStockDraft.updateMany({ where: { id, closedAt: null }, data: { closedAt: new Date(), updatedById: userId } })
}
