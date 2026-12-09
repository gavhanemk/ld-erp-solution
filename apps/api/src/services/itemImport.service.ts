import { fitsPlaces, ITEM_GROUP_LABEL, placesMessage, qtyPlaces, typeFitsGroup, type ItemGroup } from '@ld-erp/shared'
import { typeMismatchMessage } from './itemGroups.service'
import ExcelJS from 'exceljs'
import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import type { PackType, Prisma } from '@prisma/client'
import { addDropdowns, addHowToSheet, addTemplateSheet, readSheetRows, type SheetColumn } from '../lib/sheet'
import { createItemSchema } from '../schemas/master.schemas'
import { itemPrefix } from '../lib/masterCode'
import { cleanColour, cleanDesignNo, isFabricCategory, isThreadCategory, ITEM_SHADE, itemShadeText } from '../lib/fabric'
import { makeVariants, openDocumentsOn, parametersOfCategory, styleColourParameters, variantKeyOf, type ParameterWithValues } from '../lib/variants'
import { withHsnRates } from '../lib/hsn'
import { balanceOf, lockedBalanceOf, recordMovement } from './stock.service'

/**
 * Bringing items, and the stock of them, in from a spreadsheet.
 *
 * The mill starts with hundreds of items and a store full of stock, and typing
 * them one at a time through the item form would take days. So a template is
 * handed out with dropdowns for everything that has to match a master, the
 * filled sheet is read back and every row is checked, and the person sees what
 * each row will do before anything is written. Then it is all or nothing: one
 * transaction, so a sheet half imported never has to be untangled.
 *
 * A row names an item and, if it gives a store and a quantity, the stock of it
 * on hand today (opening stock). An item already in the system is matched by
 * its code or its name and is not changed, but for how it comes packed when
 * the row fills that in; its stock is added. The same item on several rows is
 * one item with stock in several stores.
 *
 * Fabric is set up one design and colour per item, and thread one colour per
 * item (lib/fabric), so several items may share a name: "Cotton Twill" in
 * 1164 Navy and in 1165 Black. Their rows carry a Design No. and a Colour, and
 * an item is then the name together with those two, never the name alone.
 *
 * Colours and sizes (1 Dec 2026, lib/variants). A Raw Materials category set
 * to come in colours or sizes keeps one item, the parent, and a variant of it
 * for each colour and size. There a row's Colour and Size are values from the
 * Parameter Master (Black, or its code BK), rows sharing a name and Design
 * No. are one parent with those variants, and the variants are made by
 * makeVariants, as the Variants window makes them. Stock goes on a variant,
 * never on the parent. A category with no colours set up keeps fabric and
 * thread one colour per item, as above, and takes no sizes.
 */

export const MAX_ROWS = 2000

/** What the sheet's columns are called, in order. A trailing * means required. */
const COLUMNS = [
  { key: 'code', head: 'Item Code', width: 14, note: 'Only to match an item already in the system. Leave empty for a new item: the code is given when it is saved.' },
  { key: 'name', head: 'Item Name *', width: 34 },
  { key: 'type', head: 'Item Type *', width: 16, list: 'types' },
  { key: 'category', head: 'Category *', width: 22, list: 'categories' },
  { key: 'subCategory', head: 'Sub Category', width: 22, list: 'subCategories', note: 'Needed when the category has sub-categories.' },
  // Optional, as on the item form (9 Dec 2026); a sheet headed "Department" (before) is still read.
  { key: 'department', head: 'Process', aka: ['Department'], width: 18, list: 'departments', note: 'Optional. The process that uses the item. Empty leaves it without one.' },
  { key: 'unit', head: 'Unit *', width: 12, list: 'units' },
  { key: 'hsn', head: 'HSN Code', width: 12 },
  { key: 'standardRate', head: 'Standard Rate', width: 14 },
  { key: 'reorderLevel', head: 'Reorder Level', width: 14 },
  { key: 'minStock', head: 'Minimum Stock', width: 14 },
  { key: 'maxStock', head: 'Maximum Stock', width: 14 },
  { key: 'packType', head: 'Sticker Package', width: 16, list: 'packTypes', note: 'What one sticker goes on: Packet, Box, Roll and so on. Empty: as the category says.' },
  { key: 'packQty', head: 'Qty per Sticker', width: 14, note: 'How much one package holds: 50 for a packet of 50 buttons. Empty: one sticker for the lot.' },
  { key: 'description', head: 'Description', width: 30 },
  { key: 'store', head: 'Store', width: 22, list: 'stores', note: 'For stock on hand today. Leave the three stock columns empty for an item with none.' },
  { key: 'qty', head: 'Stock Qty', width: 12 },
  { key: 'rate', head: 'Stock Rate', width: 12, note: 'What one unit of the stock cost. Empty takes the Standard Rate.' },
  // Added on 27 Nov 2026, at the end so a sheet filled in before still reads.
  { key: 'designNo', head: 'Design No.', width: 14, note: 'Fabric only: its design number, exactly as it is known (120, 1164). Another design is another item, even with the same name.' },
  { key: 'color', head: 'Colour', width: 16, note: 'A category set to come in colours (Masters → Item Categories): one of its colours from the Parameter Master, by name or code (Black or BK); each colour is a variant of one item. Otherwise, fabric and thread only: the colour of this item. Empty for anything else.' },
  // Added on 1 Dec 2026, with colour and size variants (lib/variants).
  { key: 'size', head: 'Size', width: 10, note: 'Only for a category set to come in sizes: one of its sizes from the Parameter Master, by name or code (24L). Each colour and size is a variant of one item.' },
  // Added on 9 Dec 2026: finished goods, one item per style with its colours as variants (as New Item makes them).
  { key: 'style', head: 'Style', width: 16, list: 'styles', note: "Finished goods only: the style, as in Masters → Styles. With Colour (one of the style's colours), each colour is a variant of the style's one item." },
] as const

type Key = (typeof COLUMNS)[number]['key']
type Raw = Partial<Record<Key, string>>

const TYPES: Record<string, string> = {
  'raw material': 'RAW_MATERIAL',
  'semi finished': 'SEMI_FINISHED',
  'finished good': 'FINISHED_GOOD',
  'finished goods': 'FINISHED_GOOD',
  consumable: 'CONSUMABLE',
  packing: 'PACKING_MATERIAL',
  'packing material': 'PACKING_MATERIAL',
  trim: 'TRIM',
  'fixed asset': 'FIXED_ASSET',
  'fixed assets': 'FIXED_ASSET',
  asset: 'FIXED_ASSET',
}
/** How each type is shown, the same words the item list uses. */
const TYPE_LABEL: Record<string, string> = {
  RAW_MATERIAL: 'Raw Material',
  SEMI_FINISHED: 'Semi Finished',
  FINISHED_GOOD: 'Finished Good',
  CONSUMABLE: 'Consumable',
  PACKING_MATERIAL: 'Packing',
  TRIM: 'Trim',
  FIXED_ASSET: 'Fixed Asset',
}
const TYPE_LABELS = Object.values(TYPE_LABEL)

/** What one sticker goes on, as the item form names them. */
const PACK_LABEL: Record<PackType, string> = {
  PACKET: 'Packet',
  BOX: 'Box',
  ROLL: 'Roll',
  CARTON: 'Carton',
  BAG: 'Bag',
  BUNDLE: 'Bundle',
  OTHER: 'Other',
}
const PACK_LABELS = Object.values(PACK_LABEL)
const packOf = (s: string | undefined) => {
  const t = low(s)
  return (Object.keys(PACK_LABEL) as PackType[]).find((k) => low(k) === t || low(PACK_LABEL[k]) === t)
}

const low = (s: string | undefined | null) => (s ?? '').trim().toLowerCase()

/** The masters a sheet is matched against, loaded once. */
async function loadMasters() {
  const [categories, departments, units, stores, items, values, styles] = await Promise.all([
    prisma.itemCategory.findMany({
      where: { isActive: true },
      select: { id: true, name: true, parentId: true, departmentId: true, itemGroup: true },
    }),
    // With one of its processes, if it has any: the sheet's dropdown offers
    // only the departments that are processes, as every Process box does.
    prisma.department.findMany({
      where: { isActive: true },
      select: { id: true, name: true, code: true, operations: { where: { isActive: true }, select: { id: true }, take: 1 } },
    }),
    prisma.uOM.findMany({ where: { isActive: true }, select: { id: true, name: true, symbol: true, decimalPlaces: true } }),
    prisma.warehouse.findMany({ where: { isActive: true }, select: { id: true, name: true, code: true } }),
    prisma.item.findMany({
      select: {
        id: true,
        code: true,
        name: true,
        isActive: true,
        type: true,
        standardRate: true,
        packType: true,
        packQty: true,
        decimalPlaces: true,
        hsnCode: true,
        ...ITEM_SHADE,
        category: { select: { name: true, parent: { select: { name: true } } } },
        department: { select: { name: true } },
        uom: { select: { name: true, decimalPlaces: true } },
        // Variants (lib/variants): whose colour and size a row is, and which items are parents.
        categoryId: true,
        parentItemId: true,
        variantKey: true,
        _count: { select: { variants: true } },
      },
    }),
    // Every colour and size, by name and code, so "BK" on a row finds the item that is Black.
    prisma.parameterValue.findMany({
      where: { parameter: { code: { in: ['COLOUR', 'SIZE'] } } },
      select: { name: true, code: true, parameter: { select: { code: true } } },
    }),
    // Finished goods (9 Dec 2026): the style a row names, and the colours it comes in.
    prisma.style.findMany({ where: { isActive: true }, select: { id: true, code: true, name: true, colors: true } }),
  ])
  return { categories, departments, units, stores, items, values, styles }
}

// ─────────────────────────────────────────────────────────────
// The template
// ─────────────────────────────────────────────────────────────

/**
 * The sheet to fill in. `withItems` fills it with every active item already in
 * the system, so loading today's stock is a matter of typing the store and the
 * quantity against each.
 */
export async function buildTemplate(withItems: boolean): Promise<Buffer> {
  const m = await loadMasters()
  const wb = new ExcelJS.Workbook()
  wb.creator = 'LD ERP'

  const sheet = addTemplateSheet(wb, 'Items', COLUMNS as unknown as SheetColumn[])
  // Text, so a design number typed as 0120 stays 0120 rather than becoming 120.
  sheet.getColumn('designNo').numFmt = '@'

  if (withItems) {
    // A parent with variants holds no stock, so it is not a row: each of its
    // variants is, with its own code, colour and size, and comes back matched.
    const rows = m.items.filter((i) => i.isActive && i._count.variants === 0)
    for (const it of rows.sort((a, b) => a.name.localeCompare(b.name) || a.code.localeCompare(b.code))) {
      const parent = it.category.parent?.name
      sheet.addRow({
        code: it.code,
        name: it.name,
        type: TYPE_LABEL[it.type] ?? it.type,
        category: parent ?? it.category.name,
        subCategory: parent ? it.category.name : '',
        department: it.department?.name ?? '',
        unit: it.uom.name,
        hsn: it.hsnCode ?? '',
        standardRate: it.standardRate != null && Number(it.standardRate) > 0 ? Number(it.standardRate) : '',
        packType: it.packType ? PACK_LABEL[it.packType] : '',
        packQty: it.packQty != null && Number(it.packQty) > 0 ? Number(it.packQty) : '',
        // A finished good: its style and colour (9 Dec 2026); never a design no. or size.
        designNo: it.styleId ? '' : (it.designNo ?? ''),
        color: it.color ?? '',
        size: it.styleId ? '' : (it.size ?? ''),
        style: it.styleId ? (m.styles.find((st) => st.id === it.styleId)?.code ?? '') : '',
      })
    }
  }

  // Dropdowns on the first 2000 rows, so a pasted list still gets them.
  const mains = m.categories.filter((c) => !c.parentId)
  const subs = m.categories.filter((c) => c.parentId)
  addDropdowns(
    wb,
    sheet,
    COLUMNS as unknown as SheetColumn[],
    {
      types: TYPE_LABELS,
      categories: mains.map((c) => c.name).sort(),
      subCategories: [...new Set(subs.map((c) => c.name))].sort(),
      // Processes only (not Accounts, HR & Admin or Store); a name typed in is still read.
      departments: m.departments.filter((d) => d.operations.length > 0).map((d) => d.name).sort(),
      units: m.units.map((u) => u.name).sort(),
      stores: m.stores.map((s) => s.name).sort(),
      packTypes: PACK_LABELS,
      styles: m.styles.map((st) => st.code).sort(),
    },
    MAX_ROWS,
  )

  addHowToSheet(wb, [
    'One row per item. Required: Item Name, Item Type, Category, Unit; Sub Category when the category has sub-categories.',
    'Pick Type, Category, Sub Category, Process, Unit and Store from the dropdowns, so they match what is in the system.',
    'Process is optional: left empty, the item has no process (as on the New Item form).',
    'A new item gets its code when it is saved. Put a code in Item Code only to point at an item already in the system.',
    'An item already in the system (same code; or same name, Design No., Colour and Size) is not changed. Only its stock is added, and its Sticker Package and Qty per Sticker when the row fills them in.',
    'Colours and sizes: where a category is set to come in them (Masters → Item Categories), give each row one colour and one size from the Parameter Master, by name or code (Black or BK, 24L). Rows with the same Item Name (and Design No.) become one item with a variant for each colour and size: three rows Black 18L, Navy 18L and Navy 24L make one item and three variants.',
    'Stock of an item that comes in colours and sizes goes on the row of each colour and size. A row with no colour or size for it is the item itself, which holds no stock.',
    'Fabric or thread in a category with no colours set up: one row, and one item, for each design and colour, with its Design No. and Colour exactly as they are known (thread: its Colour only). Size only where the category comes in sizes. Leave them empty for anything else.',
    'Several items with one name (Cotton Twill in 1164 Navy and in 1165 Black): fill Design No., Colour and Size, or the Item Code, to say which one a row is for.',
    "Finished goods (Item Type Finished Good, Category Finished Goods and its Sub Category): give the Style and one of its colours on each row, Size empty. Rows of one style make the style's one item with each colour a variant, as New Item does; a style that already has its item gets the new colours added to it. Stock goes on each colour's row.",
    'Sticker Package and Qty per Sticker say how an item comes packed: a packet of 50 buttons is Packet and 50. When it comes in, it then gets one sticker a packet.',
    'Stock on hand today: fill Store, Stock Qty and Stock Rate. Empty Stock Rate takes the Standard Rate. Leave all three empty for no stock.',
    'The same item in two stores: two rows with the same name, Design No., Colour and Size, one per store.',
    'Opening stock can only be entered once for an item in a store. After that, correct it with a stock count.',
    'Nothing is saved until you have seen what each row will do and pressed Import. If any row has a problem, nothing is imported.',
  ])

  return Buffer.from(await wb.xlsx.writeBuffer())
}

// ─────────────────────────────────────────────────────────────
// The export
// ─────────────────────────────────────────────────────────────

/**
 * The columns of Masters → Items' Export (1 Dec 2026): each item as the list
 * has it, a variant with its parent's code beside its colour and size, and
 * the GST its HSN code carries in the HSN master. A variant's other values
 * (a fabric's Width) share one column: "Width: 58 inch".
 */
const EXPORT_COLUMNS: SheetColumn[] = [
  { key: 'code', head: 'Code', width: 18 },
  { key: 'name', head: 'Name', width: 34 },
  { key: 'group', head: 'Group', width: 18 },
  { key: 'category', head: 'Category', width: 20 },
  { key: 'subCategory', head: 'Sub-category', width: 22 },
  { key: 'type', head: 'Type', width: 14 },
  { key: 'parentCode', head: 'Parent Code', width: 14, note: 'For a variant: the item it is a colour or size of.' },
  { key: 'designNo', head: 'Design No.', width: 12 },
  { key: 'color', head: 'Colour', width: 14 },
  { key: 'size', head: 'Size', width: 10 },
  { key: 'other', head: 'Other Parameters', width: 22, note: "A variant's values for anything but colour and size, from the Parameter Master." },
  { key: 'unit', head: 'Unit', width: 12 },
  { key: 'hsn', head: 'HSN Code', width: 12 },
  { key: 'gst', head: 'GST %', width: 8 },
  { key: 'standardRate', head: 'Standard Rate', width: 14 },
  { key: 'reorderLevel', head: 'Reorder Level', width: 14 },
  { key: 'minStock', head: 'Minimum Stock', width: 14 },
  { key: 'maxStock', head: 'Maximum Stock', width: 14 },
  { key: 'department', head: 'Process', width: 18 },
  { key: 'active', head: 'Active', width: 8 },
]

/** An item as the list reads it (lib/itemMaster's itemInclude), the fields the export uses. */
interface ExportedItem {
  id: string
  code: string
  name: string
  type: string
  isActive?: boolean
  designNo?: string | null
  color?: string | null
  size?: string | null
  hsnCode?: string | null
  standardRate?: unknown
  reorderLevel?: unknown
  minStock?: unknown
  maxStock?: unknown
  category?: { name: string; itemGroup?: ItemGroup; parent?: { name: string; itemGroup?: ItemGroup } | null } | null
  parentItem?: { code: string } | null
  uom?: { name: string } | null
  department?: { name: string } | null
  taxRate?: { rate: unknown } | null
}

const figure = (v: unknown) => (v === null || v === undefined || v === '' ? '' : Number(v))

/** The items list as a spreadsheet: what Masters → Items has on screen, every page of it. */
export async function itemWorkbook(rows: Array<Record<string, unknown>>): Promise<Buffer> {
  // The rate each item's HSN code carries, where the list finds it too.
  const items = (await withHsnRates(prisma, rows)) as unknown as ExportedItem[]
  const others = items.length
    ? await prisma.itemParameterValue.findMany({
        where: { itemId: { in: items.map((i) => i.id) }, parameter: { code: { notIn: ['COLOUR', 'SIZE'] } } },
        orderBy: { parameter: { sortOrder: 'asc' } },
        select: { itemId: true, parameter: { select: { name: true } }, value: { select: { name: true } } },
      })
    : []
  const otherOf = new Map<string, string[]>()
  for (const o of others) otherOf.set(o.itemId, [...(otherOf.get(o.itemId) ?? []), `${o.parameter.name}: ${o.value.name}`])

  const wb = new ExcelJS.Workbook()
  wb.creator = 'LD ERP'
  const sheet = addTemplateSheet(wb, 'Items', EXPORT_COLUMNS)
  sheet.getColumn('designNo').numFmt = '@'
  for (const it of items) {
    const main = it.category?.parent ?? it.category
    sheet.addRow({
      code: it.code,
      name: it.name,
      group: main?.itemGroup ? ITEM_GROUP_LABEL[main.itemGroup] : '',
      category: main?.name ?? '',
      subCategory: it.category?.parent ? it.category.name : '',
      type: TYPE_LABEL[it.type] ?? it.type,
      parentCode: it.parentItem?.code ?? '',
      designNo: it.designNo ?? '',
      color: it.color ?? '',
      size: it.size ?? '',
      other: (otherOf.get(it.id) ?? []).join('; '),
      unit: it.uom?.name ?? '',
      hsn: it.hsnCode ?? '',
      gst: it.taxRate ? figure(it.taxRate.rate) : '',
      standardRate: figure(it.standardRate),
      reorderLevel: figure(it.reorderLevel),
      minStock: figure(it.minStock),
      maxStock: figure(it.maxStock),
      department: it.department?.name ?? '',
      active: it.isActive === false ? 'No' : 'Yes',
    })
  }
  return Buffer.from(await wb.xlsx.writeBuffer())
}

// ─────────────────────────────────────────────────────────────
// Reading a filled sheet
// ─────────────────────────────────────────────────────────────

/** The rows of the Items sheet, keyed by the template's columns. */
export function readSheet(file: Buffer, fileName: string): Promise<Array<{ row: number; raw: Raw }>> {
  return readSheetRows(file, fileName, {
    columns: COLUMNS as unknown as SheetColumn<Key>[],
    sheetName: 'Items',
    mustHave: 'name',
    mustHaveLabel: 'Item Name',
    maxRows: MAX_ROWS,
  })
}

// ─────────────────────────────────────────────────────────────
// Working out what each row will do
// ─────────────────────────────────────────────────────────────

export interface RowPlan {
  row: number
  name: string
  /** A fabric's design and colour, a thread's colour: what tells same-name items apart. */
  designNo: string | null
  color: string | null
  /** A variant's size, from the Parameter Master (1 Dec 2026). */
  size: string | null
  /** Set on a finished good, whose colour is its style's. */
  styleId: string | null
  /** What happens to the item: made new, found already there, or nothing (a problem). */
  item: 'new' | 'existing' | 'none'
  code: string | null
  /**
   * A variant (1 Dec 2026): the item it is a colour or size of — its code,
   * or its name while this sheet is making it too.
   */
  variantOf: string | null
  /** The item is kept by its colours and sizes, and holds no stock of its own. */
  parent: boolean
  stock: { store: string; qty: number; rate: number } | null
  /** How it comes packed, set on the item by this row: "Packet of 50". */
  pack: string | null
  /**
   * An item already in the system with no stock on its row: left alone. The
   * sheet of current items lists every item, and most rows of it are only
   * there to be skipped past.
   */
  skipped: boolean
  problems: string[]
}

interface Resolved {
  plan: RowPlan
  create?: Record<string, unknown> & { categoryId: string }
  itemKey: string
  existingId?: string
  stock?: { warehouseId: string; qty: number; rate: number }
  /** An item already in the system: how it comes packed, from this row. */
  packUpdate?: { packType?: PackType; packUnit?: string | null; packQty?: number }
  /**
   * A variant to be made (1 Dec 2026): the parent it goes under — `parentId`
   * for one already in the system, else the parent this sheet makes, by its
   * key — and its value of each parameter, made with makeVariants once the
   * parent is there.
   */
  variant?: {
    parentKey: string
    parentId?: string
    values: Record<string, string>
    /** On the row that first names a new parent: what the parent is made with. */
    makeParent?: Record<string, unknown> & { categoryId: string }
    /** Its own stock levels, and its rate where it differs: a parent's levels are not copied to its variants. */
    own?: Partial<Record<'standardRate' | 'reorderLevel' | 'minStock' | 'maxStock', number>>
  }
}

/**
 * How many new items and new variants a checked sheet makes: a new parent
 * counted once, however many of its colours and sizes are on the sheet.
 */
export function newCounts(plans: Resolved[]) {
  const items = new Set<string>()
  const variants = new Set<string>()
  for (const p of plans) {
    if (p.plan.item !== 'new') continue
    if (p.plan.variantOf) variants.add(p.itemKey)
    else items.add(p.itemKey)
    if (p.variant?.makeParent) items.add(p.variant.parentKey)
  }
  return { items: items.size, variants: variants.size }
}

const num = (s: string | undefined) => {
  if (s === undefined || s === '') return undefined
  const n = Number(String(s).replace(/,/g, ''))
  return Number.isFinite(n) ? n : NaN
}

/** An item a sheet's colour and size rows go under (lib/variants): already in the system, or made by the sheet. */
interface ParentOf {
  /** Its key among the plans: `id:…` for one already there, else the key of the row that makes it. */
  key: string
  id?: string
  code?: string
  name: string
  categoryName: string
  params: ParameterWithValues[]
  /** The parameters its variants go by: those of the ones it has, else the first row's. */
  used: Array<{ id: string; code: string; name: string }> | null
  /** How finely its stock is counted, and its rate: a variant takes both from it. */
  places: number
  standardRate?: number
  /** Why it can't be given variants, said on each of its rows. */
  refused?: string
}

type Picked = { parameter: ParameterWithValues; value: ParameterWithValues['values'][number] }

const keptWithoutSizes = (category: string) =>
  `${category} is kept without sizes. Clear the Size, or give ${category} its sizes in Masters → Item Categories.`

/** Checks every row against the masters and against each other. Writes nothing. */
export async function planImport(rows: Array<{ row: number; raw: Raw }>): Promise<Resolved[]> {
  const m = await loadMasters()
  const mains = new Map(m.categories.filter((c) => !c.parentId).map((c) => [low(c.name), c]))
  const dept = new Map(m.departments.flatMap((d) => [[low(d.name), d], [low(d.code), d]] as const))
  const unit = new Map(m.units.flatMap((u) => [[low(u.name), u], [low(u.symbol), u]] as const))
  const store = new Map(m.stores.flatMap((s) => [[low(s.name), s], [low(s.code), s]] as const))
  const byCode = new Map(m.items.map((i) => [low(i.code), i]))
  const byId = new Map(m.items.map((i) => [i.id, i]))
  const catById = new Map(m.categories.map((c) => [c.id, c]))
  // Finished goods (9 Dec 2026): a style by its code, else its name.
  const styleByKey = new Map<string, (typeof m.styles)[number]>()
  for (const st of m.styles) styleByKey.set(low(st.name), st)
  for (const st of m.styles) styleByKey.set(low(st.code), st)
  // A style's colours, as the parameter its item's variants go by (lib/variants), asked once a style.
  const styleParamCache = new Map<string, Promise<ParameterWithValues[]>>()
  const paramsOfStyle = (styleId: string) => {
    let p = styleParamCache.get(styleId)
    if (!p) styleParamCache.set(styleId, (p = styleColourParameters(prisma, styleId)))
    return p
  }
  // An item is its name together with its design no., colour and size:
  // several fabric items share a name (lib/fabric), and so do a parent's
  // variants (lib/variants). A finished good's colour is its style's, so it
  // goes by its name alone.
  const keyOf = (name: string, designNo: string | null | undefined, color: string | null | undefined, size: string | null | undefined) =>
    `${low(name)}|${low(designNo)}|${low(color)}|${low(size)}`
  const itemKeyOf = (i: (typeof m.items)[number]) => (i.styleId ? keyOf(i.name, null, null, null) : keyOf(i.name, i.designNo, i.color, i.size))
  // Variants first, so where one shares its parent's key (a variant by width alone) the parent is the one found.
  const byKey = new Map([...m.items].sort((a, b) => Number(!a.parentItemId) - Number(!b.parentItemId)).map((i) => [itemKeyOf(i), i]))
  const byName = new Map<string, typeof m.items>()
  for (const i of m.items) byName.set(low(i.name), [...(byName.get(low(i.name)) ?? []), i])

  // ── Colours and sizes (lib/variants) ──
  // A parent's variants by their values, keyed as makeVariants keys them.
  const variantByValues = new Map(m.items.filter((i) => i.parentItemId && i.variantKey).map((i) => [`${i.parentItemId}|${i.variantKey}`, i]))
  // A colour or size typed as its code (BK) read as its name (Black), as items carry it; a name wins over a code.
  const valueNames = { COLOUR: new Map<string, string>(), SIZE: new Map<string, string>() }
  for (const v of m.values) valueNames[v.parameter.code as 'COLOUR' | 'SIZE'].set(low(v.code), v.name)
  for (const v of m.values) valueNames[v.parameter.code as 'COLOUR' | 'SIZE'].set(low(v.name), v.name)
  const named = (code: 'COLOUR' | 'SIZE', s: string | null) => (s ? (valueNames[code].get(low(s)) ?? s) : s)
  // The parameters each category comes in, asked once a category.
  const paramCache = new Map<string, Promise<ParameterWithValues[]>>()
  const paramsOf = (categoryId: string) => {
    let p = paramCache.get(categoryId)
    if (!p) paramCache.set(categoryId, (p = parametersOfCategory(prisma, categoryId)))
    return p
  }
  const comesIn = (params: ParameterWithValues[], code: 'COLOUR' | 'SIZE') => params.find((p) => p.code === code)
  // Whether a row's colour or size is one its category's items are kept by: then it is a variant's.
  const byParams = (params: ParameterWithValues[], color: string | null, size: string | null) =>
    Boolean((color && comesIn(params, 'COLOUR')) || (size && comesIn(params, 'SIZE')))
  const unitById = new Map(m.units.map((u) => [u.id, u]))

  /**
   * A row's colour and size as values of its category's parameters: each one
   * of that parameter's values switched on, by name or code (Black or BK).
   * A colour or size the category is not kept by is said.
   */
  const pickValues = (params: ParameterWithValues[], category: string, color: string | null, size: string | null, problems: string[]) => {
    const picked: Picked[] = []
    for (const [code, typed, label] of [['COLOUR', color, 'Colour'], ['SIZE', size, 'Size']] as const) {
      if (!typed) continue
      const p = comesIn(params, code)
      if (!p) {
        problems.push(
          code === 'SIZE'
            ? keptWithoutSizes(category)
            : `${category} comes in sizes, not colours. Clear the Colour, or give ${category} its colours in Masters → Item Categories.`,
        )
        continue
      }
      const v = p.values.find((x) => low(x.name) === low(typed)) ?? p.values.find((x) => low(x.code) === low(typed))
      if (v) picked.push({ parameter: p, value: v })
      else {
        const allowed = p.values.map((x) => (low(x.code) === low(x.name) ? x.name : `${x.name} (${x.code})`)).join(', ')
        problems.push(
          `${label} "${typed}" is not one of the ${p.name.toLowerCase()}s ${category} comes in. Pick one from the Parameter Master: ${allowed || 'none is switched on yet'}.`,
        )
      }
    }
    // In the order the category lists them, as makeVariants codes a variant: BUT-005/BK-24L.
    return picked.sort((a, b) => params.indexOf(a.parameter) - params.indexOf(b.parameter))
  }

  /** A parent's variants all go by the same parameters (makeVariants): for one with none yet, the first row decides. */
  const checkUsed = (under: ParentOf, picked: Picked[], problems: string[]) => {
    const given = picked.map((x) => x.parameter)
    if (!under.used) {
      under.used = given.map(({ id, code, name }) => ({ id, code, name }))
      return
    }
    const label = under.code ?? under.name
    const others = under.used.filter((p) => p.code !== 'COLOUR' && p.code !== 'SIZE')
    if (others.length) {
      problems.push(
        `${label}'s variants also go by ${others.map((p) => p.name.toLowerCase()).join(' and ')}, which this sheet has no column for. Add its variants from its Variants window in Masters → Items.`,
      )
      return
    }
    for (const p of given) {
      if (!under.used.some((u) => u.id === p.id)) problems.push(`${label}'s variants are set up without ${p.name.toLowerCase()}, so a row for it can't give one. Clear the ${p.name}.`)
    }
    for (const u of under.used) {
      if (!given.some((p) => p.id === u.id)) problems.push(`Give the ${u.name.toLowerCase()}: each of ${label}'s variants has one.`)
    }
  }

  /** A variant row's own stock levels, and its rate where it is not its parent's: a parent's levels are not copied. */
  const ownOf = (raw: Raw, parentRate: number | undefined, problems: string[]) => {
    const own: NonNullable<NonNullable<Resolved['variant']>['own']> = {}
    for (const k of ['standardRate', 'reorderLevel', 'minStock', 'maxStock'] as const) {
      const v = num(raw[k])
      if (v === undefined) continue
      if (Number.isNaN(v) || v < 0) problems.push(`${COLUMNS.find((c) => c.key === k)!.head} "${raw[k]}" has to be a number, nought or more.`)
      else if (k !== 'standardRate' || v !== parentRate) own[k] = v
    }
    if (own.minStock !== undefined && own.maxStock !== undefined && own.minStock > own.maxStock) problems.push('Minimum stock cannot exceed maximum stock.')
    return own
  }

  // The parents a sheet's colour and size rows go under, by name and design no.
  const parents = new Map<string, ParentOf>()

  /** An item already in the system, as the parent of a colour or size row; none when its category comes in neither. */
  const parentInSystem = async (it: (typeof m.items)[number]): Promise<ParentOf | null> => {
    const params = await paramsOf(it.categoryId)
    if (!comesIn(params, 'COLOUR') && !comesIn(params, 'SIZE')) return null
    const p: ParentOf = {
      key: `id:${it.id}`,
      id: it.id,
      code: it.code,
      name: it.name,
      categoryName: it.category.name,
      params,
      used: null,
      places: qtyPlaces(it),
      standardRate: it.standardRate != null ? Number(it.standardRate) : undefined,
    }
    if (!it.isActive) p.refused = `${it.code} is switched off. Switch it on in Masters → Items to add its colours and sizes.`
    if (it._count.variants) {
      const used = await prisma.itemParameterValue.findMany({
        where: { item: { parentItemId: it.id } },
        distinct: ['parameterId'],
        select: { parameter: { select: { id: true, code: true, name: true } } },
      })
      p.used = used.map((u) => u.parameter)
    } else {
      // Stock, an order or a BOM of its own would belong to no colour or size (makeVariants refuses it).
      const [moved, ordered, bom] = await Promise.all([
        prisma.stockLedger.count({ where: { itemId: it.id } }),
        prisma.purchaseOrderLine.count({ where: { itemId: it.id } }),
        prisma.bOMLine.count({ where: { componentItemId: it.id } }),
      ])
      const why = [moved && 'stock entries', ordered && 'purchase order lines', bom && 'BOM lines'].filter(Boolean).join(', ')
      if (why) {
        p.refused ??= `${it.code} already has ${why} of its own, so it can't be given colours and sizes: they would belong to no colour or size. Set up a new item for its colours and sizes.`
      } else {
        // Documents not finished yet on it, which makeVariants refuses too: said here, before Import.
        const open = await openDocumentsOn(prisma, it.id)
        if (open.length) {
          p.refused ??= `${it.code} is on documents not finished yet (${open.slice(0, 6).join(', ')}${open.length > 6 ? ` and ${open.length - 6} more` : ''}), so it can't be given colours and sizes yet. Finish, cancel or close them first, or set up a new item for its colours and sizes.`
        }
      }
    }
    return p
  }

  /**
   * The parent a colour or size row names, by its name and design no.: one a
   * row above already has, one in the system, or a plain new item a row above
   * sets up — which then becomes their parent.
   */
  const parentFor = async (pk: string, it?: (typeof m.items)[number]): Promise<ParentOf | null> => {
    const known = parents.get(pk)
    if (known) return known
    const inSystem = it ?? byKey.get(pk)
    let p: ParentOf | null = null
    if (inSystem && !inSystem.parentItemId && !inSystem.styleId) p = await parentInSystem(inSystem)
    else {
      const above = seen.get(pk)
      if (above?.create && !above.plan.variantOf) {
        const params = await paramsOf(above.create.categoryId)
        if (comesIn(params, 'COLOUR') || comesIn(params, 'SIZE')) {
          p = {
            key: above.itemKey,
            name: above.plan.name,
            categoryName: catById.get(above.create.categoryId)?.name ?? '',
            params,
            used: null,
            places: qtyPlaces({ uom: unitById.get(String(above.create.uomId)) ?? null }),
            standardRate: above.create.standardRate as number | undefined,
          }
        }
      }
    }
    if (p) parents.set(pk, p)
    return p
  }

  /**
   * The style's one finished item (9 Dec 2026): set up by a row above, or in
   * the system with its colours as variants. None when the style has no item
   * yet, or only items made one per colour before colours were variants.
   */
  const fgParentFor = async (style: (typeof m.styles)[number]): Promise<ParentOf | null> => {
    const known = parents.get(`style:${style.id}`)
    if (known) return known
    const it = m.items.find((i) => i.styleId === style.id && !i.parentItemId && i._count.variants > 0)
    if (!it) return null
    const params = await paramsOfStyle(style.id)
    const p: ParentOf = {
      key: `id:${it.id}`,
      id: it.id,
      code: it.code,
      name: it.name,
      categoryName: style.code,
      params,
      used: params.filter((x) => x.code === 'COLOUR').map(({ id, code, name }) => ({ id, code, name })),
      places: qtyPlaces(it),
      standardRate: it.standardRate != null ? Number(it.standardRate) : undefined,
    }
    if (!it.isActive) p.refused = `${it.code} is switched off. Switch it on in Masters → Items to add its colours.`
    parents.set(`style:${style.id}`, p)
    return p
  }

  // The first row naming an item defines it; later rows naming the same item
  // (name, design no., colour and size) only add stock in another store.
  const seen = new Map<string, Resolved>()
  const seenByName = new Map<string, Resolved[]>()
  // New variants by their parent and values, so Black on one row and BK on another are one.
  const seenVariants = new Map<string, Resolved>()
  // How finely a new item's or variant's stock is counted, and its rate, for later rows of it.
  const placesOf = new Map<string, number>()
  const rateOf = new Map<string, number | undefined>()
  const stockKeys = new Set<string>()
  const out: Resolved[] = []

  /** A row's new variant of a parent: what makeVariants is asked for, and how later rows find it. */
  const newVariant = (
    res: Resolved,
    under: ParentOf,
    picked: Picked[],
    own: NonNullable<NonNullable<Resolved['variant']>['own']>,
    designNo: string | null,
    makeParent?: Record<string, unknown> & { categoryId: string },
  ) => {
    const { plan } = res
    const vk = variantKeyOf(picked.map((x) => x.value.id))
    res.itemKey = `${under.key}|${vk}`
    res.variant = {
      parentKey: under.key,
      ...(under.id ? { parentId: under.id } : {}),
      values: Object.fromEntries(picked.map((x) => [x.parameter.id, x.value.id])),
      ...(makeParent ? { makeParent } : {}),
      ...(Object.keys(own).length ? { own } : {}),
    }
    plan.item = 'new'
    plan.name = under.name
    plan.variantOf = under.code ?? under.name
    plan.color = picked.find((x) => x.parameter.code === 'COLOUR')?.value.name ?? null
    plan.size = picked.find((x) => x.parameter.code === 'SIZE')?.value.name ?? null
    // Its code as makeVariants will give it, where the parent already has one.
    if (under.code) {
      plan.code = `${under.code}/${picked.map((x) => x.value.code).join('-')}`
      const clash = byCode.get(low(plan.code))
      if (clash) plan.problems.push(`Code ${plan.code} is already another item's (${clash.name}). Change a value's code in the Parameter Master.`)
    }
    seenVariants.set(res.itemKey, res)
    seen.set(keyOf(under.name, designNo, plan.color, plan.size), res)
    placesOf.set(res.itemKey, under.places)
    rateOf.set(res.itemKey, own.standardRate ?? under.standardRate)
  }

  for (const { row, raw } of rows) {
    const problems: string[] = []
    const name = (raw.name ?? '').trim()
    // A fabric's design number and colour, a thread's colour, a variant's colour and size, exactly as typed.
    const designNo = cleanDesignNo(raw.designNo)
    const color = cleanColour(raw.color)
    const size = cleanColour(raw.size)
    const shaded = Boolean(designNo || color || size)
    // …and as the Parameter Master names them, where typed as their codes (BK for Black).
    const colorName = named('COLOUR', color)
    const sizeName = named('SIZE', size)
    const plan: RowPlan = {
      row,
      name,
      designNo,
      color,
      size,
      styleId: null,
      item: 'none',
      code: null,
      variantOf: null,
      parent: false,
      stock: null,
      pack: null,
      skipped: false,
      problems,
    }
    const res: Resolved = { plan, itemKey: keyOf(name, designNo, colorName, sizeName) }
    // A new item's or variant's places and rate, for its stock.
    let places: number | undefined
    let standard: number | undefined

    // How it comes packed, when the row says.
    const packType = raw.packType ? packOf(raw.packType) : undefined
    if (raw.packType && !packType) problems.push(`Sticker Package "${raw.packType}" is not one of: ${PACK_LABELS.join(', ')}.`)
    const packQty = num(raw.packQty)
    if (packQty !== undefined && (Number.isNaN(packQty) || !(packQty > 0))) problems.push(`Qty per Sticker "${raw.packQty}" has to be a number more than nought.`)
    const pack = {
      // The unit's name goes with it, so the item's form shows the same: "Box"; "Other" has none.
      ...(packType ? { packType, packUnit: packType === 'OTHER' ? null : PACK_LABEL[packType] } : {}),
      ...(packQty !== undefined && packQty > 0 ? { packQty } : {}),
    }
    const packBad = Boolean(raw.packType && !packType) || (packQty !== undefined && (Number.isNaN(packQty) || !(packQty > 0)))
    const packText = (t?: PackType, q?: number) => [t ? PACK_LABEL[t] : 'Sticker', q ? `of ${q}` : null].filter(Boolean).join(' ')

    // Which item this row is about: by its code; else by its name, design no.,
    // colour and size — in the system, or made by a row above; else, on a row
    // with none (a sheet from before them), by its name when only one item has it.
    let existing = raw.code ? byCode.get(low(raw.code)) : undefined
    if (raw.code && !existing) problems.push(`No item with code ${raw.code} in the system. Leave Item Code empty for a new item.`)
    // A colour or size of a parent, already in the system or set up by a row above.
    let under: ParentOf | null = null
    // A finished good (9 Dec 2026): the style named, and the row's colour a variant of its one item —
    // the item in the system, one a row above sets up, or (fgNew) one this row sets up.
    const style = raw.style ? styleByKey.get(low(raw.style)) : undefined
    if (raw.style && !style) problems.push(`No style "${raw.style}" in Masters → Styles.`)
    let fgNew: (typeof m.styles)[number] | undefined
    if (style && !existing) {
      plan.styleId = style.id
      if (size) problems.push("Size is not given for a finished good: its sizes are counted size by size on orders, not as items. Clear the Size.")
      if (!color) problems.push(`Give the Colour: one of ${style.code}'s colours (${style.colors.join(', ') || 'none yet'}).`)
      else {
        under = await fgParentFor(style)
        if (!under) {
          const own = m.items.filter((i) => i.styleId === style.id && !i.parentItemId)
          const old = own.find((i) => low(i.color) === low(colorName ?? color))
          if (old) existing = old
          else if (own.length) {
            problems.push(
              `${style.code}'s finished goods were made one item per colour (${own.map((i) => i.code).join(', ')}), before colours were variants. Add ${color} on Edit Item of ${own[0].code} in Masters → Items, then import its stock.`,
            )
          } else fgNew = style
        }
      }
    }
    // A parent's own code with a colour or size: that colour or size of it.
    if (existing && (color || size) && !existing.parentItemId && !existing.styleId && !existing.color && !existing.size) {
      const p = await parentFor(itemKeyOf(existing), existing)
      if (p && byParams(p.params, color, size)) {
        under = p
        existing = undefined
      }
    }
    let first: Resolved | undefined
    let unsure = false
    if (!existing && !under && name && !style) {
      // As typed, and with a colour or size typed as its code read as its name.
      const keys = [...new Set([keyOf(name, designNo, color, size), res.itemKey])]
      existing = keys.map((k) => byKey.get(k)).find(Boolean)
      if (!existing) first = keys.map((k) => seen.get(k)).find(Boolean)
      if (!existing && !first && (color || size)) {
        const p = await parentFor(keyOf(name, designNo, null, null))
        if (p && byParams(p.params, color, size)) under = p
      }
      if (!existing && !first && !under && !shaded) {
        const inSystem = byName.get(low(name)) ?? []
        const onSheet = seenByName.get(low(name)) ?? []
        if (inSystem.length + onSheet.length === 1) {
          existing = inSystem[0]
          first = onSheet[0]
        } else if (inSystem.length + onSheet.length > 1) {
          unsure = true
          const which = [
            ...inSystem.map((i) => `${i.code}: ${itemShadeText(i) || 'no design no. or colour'}`),
            ...onSheet.map((r) => `row ${r.plan.row}: ${itemShadeText(r.plan) || 'no design no. or colour'}`),
          ]
          problems.push(
            `${which.length} items are called ${name} (${which.slice(0, 4).join('; ')}${which.length > 4 ? '; …' : ''}). Fill in Design No., Colour and Size, or the Item Code, to say which one.`,
          )
        }
      }
    }
    if (!name && !existing && !under && !fgNew && !style) problems.push('Item Name is empty.')

    // Under a parent: the colour and size as its values, and the variant they
    // make — already in the system, on a row above, or new.
    let picked: Picked[] | null = null
    if (under) {
      const before = problems.length
      const values = pickValues(under.params, under.categoryName, color, size, problems)
      if (under.refused) problems.push(under.refused)
      if (problems.length === before) checkUsed(under, values, problems)
      plan.name = under.name
      plan.variantOf = under.code ?? under.name
      if (problems.length === before) {
        picked = values
        const vk = variantKeyOf(values.map((x) => x.value.id))
        existing = under.id ? variantByValues.get(`${under.id}|${vk}`) : undefined
        if (!existing) first = seenVariants.get(`${under.key}|${vk}`)
      }
    }

    // An item already in the system keeps its design, colour and size: a row
    // giving others is not quietly passed over. A colour typed as its code is its colour.
    const differs = (typed: string | null, asNamed: string | null, has: string | null | undefined) =>
      Boolean(typed) && low(typed) !== low(has) && low(asNamed) !== low(has)
    const shadeBad = Boolean(
      existing &&
        ((designNo && low(designNo) !== low(existing.designNo)) || differs(color, colorName, existing.color) || differs(size, sizeName, existing.size)),
    )
    if (existing && shadeBad) {
      problems.push(
        `${existing.code} is ${itemShadeText({ designNo: existing.designNo, color: existing.color, size: existing.size }) || 'set up with no design no., colour or size'} in Masters → Items, and this row says ${itemShadeText({ designNo, color, size })}. An item already in the system is not changed here: change it in Masters → Items, or clear the Item Code to add a new item.`,
      )
    }

    if (existing) {
      res.itemKey = `id:${existing.id}`
      res.existingId = existing.id
      plan.item = 'existing'
      plan.code = existing.code
      plan.name = existing.name
      plan.designNo = existing.designNo
      plan.color = existing.color
      plan.size = existing.size
      plan.styleId = existing.styleId
      // A variant names its parent; a parent is kept by its colours and sizes.
      plan.variantOf = existing.parentItemId ? (byId.get(existing.parentItemId)?.code ?? null) : null
      plan.parent = existing._count.variants > 0
      if (!existing.isActive) problems.push(`${existing.code} is deactivated. Reactivate it first to add stock.`)
      // Only what differs from the item is set.
      const change = {
        ...(pack.packType && pack.packType !== existing.packType ? { packType: pack.packType, packUnit: pack.packUnit } : {}),
        ...(pack.packQty && pack.packQty !== Number(existing.packQty ?? 0) ? { packQty: pack.packQty } : {}),
      }
      if (Object.keys(change).length) {
        res.packUpdate = change
        plan.pack = packText(pack.packType ?? existing.packType ?? undefined, pack.packQty ?? (existing.packQty != null ? Number(existing.packQty) : undefined))
      }
    } else if (first) {
      res.itemKey = first.itemKey
      plan.item = first.plan.item
      plan.code = first.plan.code
      plan.name = first.plan.name
      plan.designNo = first.plan.designNo
      plan.color = first.plan.color
      plan.size = first.plan.size
      plan.variantOf = first.plan.variantOf
      plan.parent = first.plan.parent
      places = placesOf.get(first.itemKey)
      standard = rateOf.get(first.itemKey)
    } else if (under) {
      // A new colour or size of a parent: made once the parent is there.
      if (picked) {
        newVariant(res, under, picked, ownOf(raw, under.standardRate, problems), designNo)
        places = under.places
        standard = res.variant?.own?.standardRate ?? under.standardRate
      }
    } else if ((fgNew || (name && !style)) && !unsure) {
      // A new item: every field that has to match a master is looked up.
      plan.item = 'new'
      // A finished good's item is named after its style when the row gives no name.
      const itemName = fgNew ? name || fgNew.name : name
      plan.name = itemName
      const type =
        TYPES[low(raw.type)] ??
        (Object.values(TYPES).includes((raw.type ?? '').toUpperCase()) ? (raw.type ?? '').toUpperCase() : undefined) ??
        (fgNew && !raw.type ? 'FINISHED_GOOD' : undefined)
      if (!raw.type && !fgNew) problems.push('Item Type is empty.')
      else if (!type) problems.push(`Item Type "${raw.type}" is not one of: ${TYPE_LABELS.join(', ')}.`)
      else if (fgNew && type !== 'FINISHED_GOOD') problems.push('A row with a Style is a finished good: set Item Type to Finished Good, or clear the Style.')

      const main = mains.get(low(raw.category))
      let categoryId: string | undefined
      if (!raw.category) problems.push('Category is empty.')
      else if (!main) problems.push(`No category "${raw.category}". Pick one from the dropdown.`)
      else {
        const children = m.categories.filter((c) => c.parentId === main.id)
        if (raw.subCategory) {
          const sub = children.find((c) => low(c.name) === low(raw.subCategory))
          if (!sub) problems.push(`"${raw.subCategory}" is not a sub-category of ${main.name}.`)
          else categoryId = sub.id
        } else if (children.length > 0) {
          problems.push(`Pick a sub-category of ${main.name}: ${children.map((c) => c.name).join(', ')}.`)
        } else categoryId = main.id
        // The type has to fit the category's tab, as on the item form.
        if (type && categoryId && !typeFitsGroup(type, main.itemGroup)) {
          problems.push(typeMismatchMessage(type, main.name, main.itemGroup))
        }
      }

      // Process (9 Dec 2026, the owner): optional, as on the item form; empty leaves the item without one.
      const d = raw.department ? dept.get(low(raw.department)) : undefined
      if (raw.department && !d) problems.push(`No process "${raw.department}" in Routing Masters.`)

      const u = unit.get(low(raw.unit))
      if (!raw.unit) problems.push('Unit is empty.')
      else if (!u) problems.push(`No unit "${raw.unit}".`)

      // Design No. and Colour as the item form takes them (itemBeforeSave in
      // lib/itemMaster, in its words): a design number only under a Fabric
      // category, a colour under Fabric or Thread. Checked here against the
      // categories already loaded, so a long sheet is not a query a row.
      const filed = categoryId ? catById.get(categoryId) : undefined
      const above = filed?.parentId ? catById.get(filed.parentId) : undefined
      const cat = filed ? { name: filed.name, parent: above ? { name: above.name } : null } : null
      const notFinished = type !== 'FINISHED_GOOD'
      const fabric = notFinished && isFabricCategory(cat)
      const thread = notFinished && !fabric && isThreadCategory(cat)
      // A finished good is its style, its colours its variants (9 Dec 2026): the Style column says which.
      if (type === 'FINISHED_GOOD' && !fgNew) {
        problems.push('A finished good needs its Style: fill the Style column with the style, and Colour with one of its colours.')
      }
      // A category set to come in colours or sizes (lib/variants): a row giving
      // one is a variant, and the item it names their parent.
      const params = fgNew ? await paramsOfStyle(fgNew.id) : filed && notFinished ? await paramsOf(filed.id) : []
      const asVariant = byParams(params, color, size)
      if (filed && designNo && !fabric) {
        problems.push('Design No. is for fabric. File the item under a Fabric category, or clear the Design No.')
      }
      if (filed && notFinished && color && !asVariant && !fabric && !thread) {
        problems.push(
          'Colour is for fabric, thread, finished goods and a category set to come in colours. File the item under one of those, or clear the Colour.',
        )
      }
      if (filed && notFinished && size && !asVariant) problems.push(keptWithoutSizes(filed.name))
      const valueProblems = problems.length
      const picks = filed && asVariant ? pickValues(params, fgNew ? fgNew.code : filed.name, color, size, problems) : null
      // Only a colour and size all found make a variant.
      const values = picks && problems.length === valueProblems ? picks : null

      const numbers = {
        standardRate: num(raw.standardRate),
        reorderLevel: num(raw.reorderLevel),
        minStock: num(raw.minStock),
        maxStock: num(raw.maxStock),
      }
      for (const [k, v] of Object.entries(numbers)) {
        if (Number.isNaN(v)) problems.push(`${COLUMNS.find((c) => c.key === k)!.head} "${raw[k as Key]}" is not a number.`)
      }

      let makeParent: (Record<string, unknown> & { categoryId: string }) | undefined
      if (type && (notFinished || fgNew) && categoryId && (d || !raw.department) && u && !Object.values(numbers).some(Number.isNaN)) {
        // A parent holds no stock, so its stock levels are its variants' own.
        const kept = asVariant ? { standardRate: numbers.standardRate } : numbers
        const candidate = {
          name: itemName,
          type,
          categoryId,
          // A finished good's one item is its style's; its colours are its variants.
          ...(fgNew ? { styleId: fgNew.id } : {}),
          departmentId: d?.id ?? null,
          uomId: u.id,
          hsnCode: raw.hsn ? raw.hsn.replace(/\s+/g, '') : undefined,
          description: raw.description || undefined,
          ...(fabric && designNo ? { designNo } : {}),
          ...(!asVariant && (fabric || thread) && color ? { color } : {}),
          ...pack,
          ...Object.fromEntries(Object.entries(kept).filter(([, v]) => v !== undefined)),
        }
        if (pack.packType || pack.packQty) plan.pack = packText(pack.packType, pack.packQty)
        const checked = createItemSchema.safeParse(candidate)
        if (!checked.success) problems.push(...checked.error.issues.map((i) => i.message))
        else if (asVariant) makeParent = { ...(checked.data as Record<string, unknown>), categoryId }
        else res.create = { ...(checked.data as Record<string, unknown>), categoryId }
      }

      if (filed && values?.length) {
        // The first row of a new parent: the parent is set up from it, and
        // this row is its first variant. Later rows naming it go under it —
        // a finished good's by its style (9 Dec 2026).
        const pk = fgNew ? `style:${fgNew.id}` : keyOf(name, designNo, null, null)
        const parent: ParentOf = {
          key: pk,
          name: itemName,
          categoryName: fgNew ? fgNew.code : filed.name,
          params,
          used: null,
          places: qtyPlaces({ uom: u ?? null }),
          standardRate: numbers.standardRate !== undefined && !Number.isNaN(numbers.standardRate) ? numbers.standardRate : undefined,
        }
        parents.set(pk, parent)
        checkUsed(parent, values, problems)
        const own = Object.fromEntries(
          (['reorderLevel', 'minStock', 'maxStock'] as const).flatMap((k) => (numbers[k] !== undefined && !Number.isNaN(numbers[k]) ? [[k, numbers[k]]] : [])),
        ) as NonNullable<NonNullable<Resolved['variant']>['own']>
        if (own.minStock !== undefined && own.maxStock !== undefined && own.minStock > own.maxStock) problems.push('Minimum stock cannot exceed maximum stock.')
        newVariant(res, parent, values, own, designNo, makeParent)
        places = parent.places
        standard = parent.standardRate
        // The parent itself, for a later row that names it with no colour or size.
        const stub: Resolved = {
          plan: { ...plan, problems: [], item: 'new', code: null, color: null, size: null, variantOf: null, parent: true, stock: null },
          itemKey: pk,
        }
        seen.set(pk, stub)
        seenByName.set(low(itemName), [...(seenByName.get(low(itemName)) ?? []), stub])
      } else if (!asVariant) {
        places = u ? qtyPlaces({ uom: u }) : undefined
        standard = res.create?.standardRate as number | undefined
        placesOf.set(res.itemKey, places ?? qtyPlaces(null))
        rateOf.set(res.itemKey, standard)
        seen.set(res.itemKey, res)
        seenByName.set(low(name), [...(seenByName.get(low(name)) ?? []), res])
      }
    }

    // Stock on hand today, if the row gives any. Never on a parent: its stock is its variants'.
    if ((raw.store || raw.qty || raw.rate) && plan.parent) problems.push(parentStock(plan))
    else if (raw.store || raw.qty || raw.rate) {
      const s = store.get(low(raw.store))
      const qty = num(raw.qty)
      if (existing) standard = Number(existing.standardRate ?? 0)
      const rate = num(raw.rate) ?? (standard && standard > 0 ? standard : undefined)
      if (!raw.store) problems.push('Stock Qty is given but Store is empty.')
      else if (!s) problems.push(`No store "${raw.store}".`)
      if (qty === undefined || Number.isNaN(qty) || !(qty > 0)) problems.push('Stock Qty has to be a number more than nought.')
      // 2.5 cartons is not stock: the item's own places, else its unit's (the row's for a new item, its parent's for a variant).
      else {
        const allowed = existing ? qtyPlaces(existing) : (places ?? qtyPlaces({ uom: unit.get(low(raw.unit)) ?? null }))
        if (!fitsPlaces(qty, allowed)) problems.push(`Stock Qty ${qty}: ${placesMessage(allowed)}`)
      }
      if (rate === undefined || Number.isNaN(rate) || !(rate > 0)) {
        problems.push('Stock Rate is needed (or a Standard Rate on the item): stock at ₹0 would be worth nothing.')
      }
      if (s && qty && qty > 0 && rate && rate > 0) {
        const key = `${res.itemKey}|${s.id}`
        if (stockKeys.has(key)) {
          const shade = itemShadeText(plan)
          problems.push(`${plan.name || name}${shade ? ` (${shade})` : ''} is in ${s.name} twice on this sheet. Enter it once, with the total.`)
        }
        stockKeys.add(key)
        if (res.existingId) {
          const bal = await balanceOf(prisma, { itemId: res.existingId, warehouseId: s.id })
          if (bal.qty !== 0) {
            problems.push(`${plan.code} already has ${bal.qty} in ${s.name}. Opening stock is entered once; correct it with a stock count.`)
          }
        }
        res.stock = { warehouseId: s.id, qty, rate }
        plan.stock = { store: s.name, qty, rate }
      }
    }

    if (plan.item === 'existing' && !plan.stock && !raw.store && !raw.qty && !raw.rate && !res.packUpdate && !packBad && !shadeBad) {
      // Nothing asked of an item that is already there: not a problem, just
      // nothing to do, and any complaint about it being deactivated is moot.
      // A design no. or colour changed against it is said, not skipped past.
      plan.skipped = true
      problems.length = 0
    }
    out.push(res)
  }

  // An item the sheet gives colours or sizes becomes their parent: a row of
  // its own with stock is refused here, rather than when the stock is booked.
  const parentKeys = new Set(out.flatMap((r) => (r.variant ? [r.variant.parentKey] : [])))
  for (const r of out) {
    if (r.plan.variantOf || r.plan.parent || !parentKeys.has(r.itemKey)) continue
    r.plan.parent = true
    if (r.stock) r.plan.problems.push(parentStock(r.plan))
  }
  return out
}

/** Stock on a row that names a parent rather than one of its colours and sizes. */
const parentStock = (plan: RowPlan) =>
  `${plan.code ?? plan.name} is kept by its colours and sizes, so it holds no stock of its own. Put its stock on a row for each colour and size, with Colour and Size filled in.`

// ─────────────────────────────────────────────────────────────
// Doing it
// ─────────────────────────────────────────────────────────────

/** An item made by the import, as the done view lists it. */
type Created = { code: string; name: string; designNo: string | null; color: string | null; size: string | null; styleId: string | null }

// A few hundred rows over a pooler an ocean away take a while.
const LONG = { timeout: 300_000, maxWait: 20_000 }

/**
 * The new items, and the parents the sheet's colours and sizes go under.
 *
 * Codes are handed out here the way the item form hands them out, from the
 * category, counting on from the highest already used, so a sheet of forty
 * fabrics becomes FAB-012 to FAB-051 in order.
 */
async function makeItems(tx: Prisma.TransactionClient, plans: Resolved[]) {
  const idByKey = new Map<string, string>()
  for (const p of plans) if (p.existingId) idByKey.set(p.itemKey, p.existingId)

  // Next number for each code prefix, read once and counted on from.
  const next = new Map<string, number>()
  const created: Created[] = []
  const ids: string[] = []
  const toMake = plans.flatMap((p) => [
    ...(p.create ? [{ key: p.itemKey, data: p.create }] : []),
    ...(p.variant?.makeParent ? [{ key: p.variant.parentKey, data: p.variant.makeParent }] : []),
  ])
  for (const { key, data } of toMake) {
    if (idByKey.has(key)) continue
    const prefix = await itemPrefix(data.categoryId)
    if (!next.has(prefix)) {
      const rows = await tx.item.findMany({ where: { code: { startsWith: `${prefix}-` } }, select: { code: true } })
      const highest = rows.reduce((max, r) => {
        const n = Number.parseInt(r.code.slice(r.code.lastIndexOf('-') + 1), 10)
        return Number.isFinite(n) && n > max ? n : max
      }, 0)
      next.set(prefix, highest + 1)
    }
    const n = next.get(prefix)!
    next.set(prefix, n + 1)
    const code = `${prefix}-${String(n).padStart(3, '0')}`
    const item = await tx.item.create({
      data: { ...(data as Record<string, unknown>), code } as never,
      select: { id: true, code: true, name: true, ...ITEM_SHADE },
    })
    idByKey.set(key, item.id)
    ids.push(item.id)
    created.push({ code: item.code, name: item.name, designNo: item.designNo, color: item.color, size: item.size, styleId: item.styleId })
  }
  return { idByKey, created, ids }
}

/** How items already in the system come packed, where the sheet says, and the opening stock. */
async function bookStock(tx: Prisma.TransactionClient, plans: Resolved[], idByKey: Map<string, string>, reference: string) {
  let packsSet = 0
  for (const p of plans) {
    if (!p.packUpdate || !p.existingId) continue
    await tx.item.update({ where: { id: p.existingId }, data: p.packUpdate })
    packsSet += 1
  }

  let stockLines = 0
  for (const p of plans) {
    if (!p.stock) continue
    const itemId = idByKey.get(p.itemKey)!
    const bal = await lockedBalanceOf(tx, { itemId, warehouseId: p.stock.warehouseId })
    if (bal.qty !== 0) {
      throw new AppError(
        `Row ${p.plan.row}: that item already has stock in this store. Opening stock is entered once.`,
        409,
        'OPENING_ALREADY_SET',
      )
    }
    await recordMovement(tx, {
      itemId,
      warehouseId: p.stock.warehouseId,
      transactionType: 'OPENING',
      direction: 'IN',
      qty: p.stock.qty,
      unitRate: p.stock.rate,
      referenceType: 'OPENING_STOCK',
      referenceId: reference,
      notes: 'Opening stock, imported from a sheet',
    })
    stockLines += 1
  }
  return { stockLines, packsSet }
}

/**
 * A parent's new variants as makeVariants calls that make exactly them and no
 * more. It makes every combination of what is ticked, so colours that come
 * in the same sizes go in one call (2 colours × 3 sizes), and the rest apart:
 * Black in 18L, and Navy in 18L and 24L, are two calls.
 */
function ticksFor(combos: Array<Record<string, string>>): Array<Record<string, string[]>> {
  const ids = Object.keys(combos[0] ?? {})
  if (ids.length === 1) return [{ [ids[0]]: [...new Set(combos.map((c) => c[ids[0]]))] }]
  if (ids.length !== 2) return combos.map((c) => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, [v]])))
  const [a, b] = ids
  const sizesOf = new Map<string, Set<string>>()
  for (const c of combos) sizesOf.set(c[a], (sizesOf.get(c[a]) ?? new Set<string>()).add(c[b]))
  const together = new Map<string, { as: string[]; bs: string[] }>()
  for (const [av, bs] of sizesOf) {
    const sorted = [...bs].sort()
    const group = together.get(sorted.join('+')) ?? { as: [], bs: sorted }
    group.as.push(av)
    together.set(sorted.join('+'), group)
  }
  return [...together.values()].map((g) => ({ [a]: g.as, [b]: g.bs }))
}

/**
 * What a failed import had made, taken back: the variants first (a parent
 * cannot go while it has any), then the items. Only what this import made a
 * moment ago, which nothing else has used.
 */
async function takeBack(variantIds: string[], itemIds: string[]) {
  await prisma.$transaction(async (tx) => {
    await tx.item.deleteMany({ where: { OR: [{ id: { in: variantIds } }, { parentItemId: { in: itemIds } }] } })
    await tx.item.deleteMany({ where: { id: { in: itemIds } } })
  })
}

/**
 * Writes the new items, their colours and sizes, and the opening stock.
 *
 * Without colours and sizes to make, it is one transaction, as it always was.
 * With them, the variants are made by makeVariants (lib/variants), which keeps
 * a transaction of its own and needs its parent saved first: so the items go
 * in, then the variants, then the stock and packing, and should a later step
 * fail, what the earlier ones made is taken back. Either way the sheet goes
 * in whole or not at all.
 */
export async function runImport(plans: Resolved[]) {
  if (plans.some((p) => p.plan.problems.length > 0)) {
    throw new AppError('Some rows have problems. Fix them and upload the sheet again.', 400, 'IMPORT_HAS_PROBLEMS')
  }
  const reference = `IMPORT-${Date.now()}`

  if (!plans.some((p) => p.variant)) {
    return prisma.$transaction(async (tx) => {
      const { idByKey, created } = await makeItems(tx, plans)
      return { reference, created, variants: 0, ...(await bookStock(tx, plans, idByKey, reference)) }
    }, LONG)
  }

  const items = await prisma.$transaction((tx) => makeItems(tx, plans), LONG)
  const { idByKey } = items
  const made: string[] = []
  try {
    // Each parent's new variants, by their values.
    const byParent = new Map<string, { parentId: string; combos: Array<Record<string, string>> }>()
    for (const p of plans) {
      if (!p.variant) continue
      const parentId = p.variant.parentId ?? idByKey.get(p.variant.parentKey)!
      const entry = byParent.get(p.variant.parentKey) ?? { parentId, combos: [] }
      entry.combos.push(p.variant.values)
      byParent.set(p.variant.parentKey, entry)
    }
    for (const [parentKey, { parentId, combos }] of byParent) {
      for (const ticked of ticksFor(combos)) {
        const out = await makeVariants(parentId, ticked)
        made.push(...out.made.map((v) => v.id))
      }
      // Each variant's id, under the key its rows know it by.
      const variants = await prisma.item.findMany({ where: { parentItemId: parentId }, select: { id: true, variantKey: true } })
      for (const v of variants) if (v.variantKey) idByKey.set(`${parentKey}|${v.variantKey}`, v.id)
    }

    const done = await prisma.$transaction(async (tx) => {
      // A new variant's own stock levels, and its rate where it is not its parent's.
      const fresh = new Set(made)
      for (const p of plans) {
        const id = idByKey.get(p.itemKey)
        if (p.variant?.own && id && fresh.has(id)) await tx.item.update({ where: { id }, data: p.variant.own })
      }
      return bookStock(tx, plans, idByKey, reference)
    }, LONG)

    const variants = await prisma.item.findMany({
      where: { id: { in: made } },
      orderBy: { code: 'asc' },
      select: { code: true, name: true, ...ITEM_SHADE },
    })
    const created: Created[] = [
      ...items.created,
      ...variants.map((v) => ({ code: v.code, name: v.name, designNo: v.designNo, color: v.color, size: v.size, styleId: v.styleId })),
    ]
    return { reference, created, variants: variants.length, ...done }
  } catch (err) {
    try {
      await takeBack(made, items.ids)
    } catch {
      const codes = items.created.map((c) => c.code).join(', ')
      throw new AppError(
        `The import stopped part way (${err instanceof Error ? err.message : 'an error'}), and what it had made could not be taken back. Look for ${codes || 'the new variants'} in Masters → Items.`,
        500,
        'IMPORT_PART_DONE',
      )
    }
    throw err
  }
}
