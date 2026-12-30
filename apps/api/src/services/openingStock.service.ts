import ExcelJS from 'exceljs'
import type { PackType, Prisma } from '@prisma/client'
import { prisma } from '@ld-erp/database'
import { fitsPlaces, groupOfType, ITEM_GROUP_LABEL, looksLikeSameName, placesMessage, qtyPlaces, typeFitsGroup, type ItemGroup } from '@ld-erp/shared'
import { AppError } from '../middleware/errorHandler'
import { addDropdowns, addHowToSheet, addTemplateSheet, readSheetRows, type SheetColumn } from '../lib/sheet'
import { nextDocumentNumber } from '../lib/docNumber'
import { inwardLotKey, lotsForInward } from '../lib/inwardLots'
import { recordMovement } from './stock.service'
import { createPackages, packageRules, positionsOf, stickerDefaultsFrom, suggestQtys } from './package.service'
import { floorFor } from './processFloor.service'
import { highestCodeNumber, itemPrefix, withGeneratedCode } from '../lib/masterCode'
import { findHsn, loadHsnIndex } from '../lib/hsn'
import { trackedRoutings } from './styleTrack.service'
import { cleanColour, cleanDesignNo, isFabricCategory, isThreadCategory, itemShadeText } from '../lib/fabric'
import { makeVariantsIn, parametersOfCategory, styleColourParameters, type ParameterWithValues } from '../lib/variants'
import { otherUnitsOf, stockRateOf, toStock, type OtherUnit } from './unitQuantity.service'
import { placeOpeningFloor, planOpeningFloor, type OpeningFloorRow } from './openingFloor.service'
import { bomColourless, bomCovers } from '../lib/bomColours'

/*
 * Opening stock from the mill's own 19-column sheet, process by process.
 *
 * Raw materials go into the store named in Department / Location, each row
 * (a roll, a lot, a box) labelled as one package with its lot or roll number
 * when its category is labelled by package. A style's garments at a process go
 * onto the Production Floor at that stage, as bundles on a production order
 * (openingFloor.service; no stock movement); anything else at a process stays
 * stock on that process's own floor (Cutting Floor…). Finished goods go into
 * their store, size by size.
 * Order, style, colour, lot and bundle are kept on every line.
 *
 * Checked first, all or nothing: every row's item, category, unit, size,
 * quantity, rate and status, and nothing brought in twice — on the sheet,
 * across uploads, or on top of stock the ERP is already trading.
 */

export const MAX_ROWS = 3000
const REFERENCE = 'OPENING_IMPORT'

export type OsKey =
  | 'date' | 'process' | 'location' | 'order' | 'style' | 'code' | 'description' | 'category' | 'fabric'
  | 'colour' | 'size' | 'lot' | 'bundle' | 'uom' | 'qty' | 'rate' | 'value' | 'status' | 'remarks'
  /** Only for an item made on import: its HSN code, and its GST % checked against it. */
  | 'hsn' | 'gst'
  /** Optional, fabric only (27 Nov 2026): with its name and colour, which fabric item the row is. */
  | 'designNo'
  /** Optional (multi-brand phase 5): the own brand the stock is earmarked for; empty is central. */
  | 'brand'
  /** Only on the Semi Finished Goods template: checked against the process. */
  | 'department'
  /** Raw Materials template, optional: how the row's stock is packed. */
  | 'packType' | 'packCount' | 'packEach' | 'packQtys' | 'packRefs'
  /** Optional (1 Dec 2026): the customer whose material it is; empty is our own stock. */
  | 'customer'

/**
 * The three kinds opening stock is entered as, each with its own screen and
 * template: finished garments in a store, semi-finished pieces at a process
 * on their style's route, raw materials in a store. The 19-column sheet holds
 * all three.
 */
export type OsKind = 'FG' | 'SFG' | 'RM' | 'FA'
export const KIND_LABEL: Record<OsKind, string> = { FG: 'Finished Goods', SFG: 'Semi Finished Goods', RM: 'Raw Materials', FA: 'Fixed Assets' }

/*
 * Fabric is set up one item per design and colour, thread one per colour
 * (27 Nov 2026): on a sheet the two say which of the items of a name a row
 * is, and a fabric made on import carries them.
 */
/*
 * Stock can come in earmarked for one of our own brands (multi-brand phase
 * 5): the brand's share of the balance, at the rate given. Empty is central
 * stock, the company's for no brand, which is what every row was before.
 */
const BRAND_NOTE =
  'Optional — most rows leave it empty (central stock, for any brand to use). Fill it only when this stock already belongs to one of our own brands, as set up in Masters → In House Brands (LD Cotton Mills, Vhagar…). Customer brands are not used here.'

/*
 * A customer's material kept in our store for job work (1 Dec 2026): theirs,
 * not ours. It comes in at nought, is never valued and never a brand's, and
 * its balance is kept apart from ours, customer by customer, as every other
 * stock document keeps it.
 */
const CUSTOMER_NOTE =
  'Optional. Empty: our own stock. A customer (name or code, Masters → Customers) when it is their material kept in our store: it comes in at nought, is never valued and is kept apart from our stock. Leave the rate empty.'
const VARIANT_SIZE_NOTE =
  "Optional. For an item that comes in colours and sizes: its size (24L), with its Colour, finds the variant. Or give the variant's Item Code."

const DESIGN_NOTE =
  'Optional. Fabric only: its design number, exactly as on the roll. With the item name and Colour it finds the fabric item — or makes it, one item per design and colour.'
const COLOUR_NOTE =
  'Optional. Fabric and thread: its colour. With the item name (and Design No.) it finds the item — or makes it, one item per colour.'

/**
 * The sheet, exactly: these names, in this order (A to S). A trailing * marks
 * a column that must be filled; the reader ignores it, so a sheet made from
 * an older template still reads.
 */
export const OS_COLUMNS: SheetColumn<OsKey>[] = [
  { key: 'date', head: 'Opening Date *', width: 14, note: 'Required. The day the stock was counted: 31-03-2026 or 2026-03-31. Not later than today.' },
  { key: 'process', head: 'Process', width: 16, list: 'processes', note: 'Optional. Empty is Store. Store for stock in a store; the process (Cutting, Stitching…) for work in progress; Finished Goods for finished garments in a store.' },
  { key: 'location', head: 'Department / Location', width: 24, list: 'locations', note: "Optional. Empty: the store called Store (finished goods: the finished goods store); for work in progress, the process's own floor. Name a store or outside unit to put it there." },
  { key: 'order', head: 'Order No.', width: 16, note: 'Optional. The order the pieces belong to: SO or MO number, or the old order number.' },
  { key: 'style', head: 'Style / Article No.', width: 18, note: 'Optional. Finished goods: the style, which with Colour finds the item — or makes it, when the style has no item in that colour yet.' },
  { key: 'code', head: 'Item Code', width: 16, note: 'Optional. The ERP gives every item its own code: leave this empty and the item is found by its description, or made new. Fill it only with a code already in Items & Products.' },
  { key: 'description', head: 'Item Description *', width: 30, note: "Required unless Item Code (or Style and Colour) is given. The item's name: an item of exactly this name is used, else a new item is made with it." },
  { key: 'category', head: 'Item Category', width: 18, note: "Needed for a new item: its subcategory (Fabric, Thread, Buttons…). For an item already there it is checked against the item's category." },
  { key: 'fabric', head: 'Fabric / Material', width: 18, note: "Optional. Kept as a new item's description." },
  { key: 'colour', head: 'Colour', width: 12, note: 'Optional. Finished goods: with Style, finds the item.' },
  { key: 'size', head: 'Size', width: 8, note: "Needed for garments that come in sizes, from the style's size run (S, M, L…). Empty for raw materials." },
  { key: 'lot', head: 'Lot / Batch / Roll No.', width: 18, note: 'Optional.' },
  { key: 'bundle', head: 'Bundle / Barcode No.', width: 18, note: "Optional. A lot's own barcode is kept as its package's identity." },
  { key: 'uom', head: 'UOM', width: 8, list: 'units', note: "Optional. Empty is the item's own unit. Given, it is the item's own unit or one of its other units (Items & Products → Bought in), converted into its own. A new item takes it (else its category's usual unit)." },
  { key: 'qty', head: 'Opening Qty *', width: 12, note: "Required. In the UOM given, else the item's own unit." },
  { key: 'rate', head: 'Unit Rate', width: 12, note: 'Optional. Empty with no Opening Value: valued at nought.' },
  { key: 'value', head: 'Opening Value', width: 14, note: 'Optional. Opening Qty × Unit Rate. Either may be left out: the other is worked out.' },
  { key: 'status', head: 'Stock Status', width: 12, list: 'statuses', note: 'Optional. OK, Hold, Rejected or B-Grade. Empty is OK.' },
  { key: 'remarks', head: 'Remarks', width: 28, note: 'Optional.' },
  { key: 'hsn', head: 'HSN Code', width: 12, note: "Optional. Only for an item made on import: its HSN code, from Masters → HSN / SAC Codes. Empty: its category's; with none there either, the item is made without one, to add later." },
  { key: 'gst', head: 'GST %', width: 8, note: "Optional. Only for an item made on import: checked against its HSN code's rate. Its GST always comes from the HSN code." },
  // Added at the end (27 Nov 2026), so a sheet made from an older template still reads.
  { key: 'designNo', head: 'Design No.', width: 12, note: DESIGN_NOTE },
  // And after it (28 Nov 2026), for the same reason.
  { key: 'brand', head: 'Own Brand', aka: ['Brand'], width: 16, list: 'brands', note: BRAND_NOTE },
  // And after that (1 Dec 2026).
  { key: 'customer', head: 'Customer', width: 22, list: 'customers', note: CUSTOMER_NOTE },
]

/** Each kind's template: only its own columns, in this order. */
export const TYPE_COLUMNS: Record<OsKind, SheetColumn<OsKey>[]> = {
  FG: [
    { key: 'style', head: 'Style / Article No. *', width: 18, list: 'styles', note: 'Required. The style, as in Masters → Styles.' },
    { key: 'code', head: 'Item Code', width: 16, note: 'Optional: the style and colour find the item, or make it when the style has none in that colour yet.' },
    { key: 'colour', head: 'Colour *', width: 14, note: "Required. One of the style's colours." },
    { key: 'size', head: 'Size *', width: 8, note: "Required. From the style's size run." },
    { key: 'qty', head: 'Opening Quantity *', width: 15, note: 'Required. Pieces.' },
    { key: 'rate', head: 'Rate Per Piece', width: 14, note: 'Optional. Empty: valued at nought.' },
    { key: 'location', head: 'Location', width: 22, list: 'stores', note: 'Optional. Empty: the finished goods store.' },
    { key: 'status', head: 'Stock Status', width: 12, list: 'statuses', note: 'Optional. OK, Hold, Rejected or B-Grade. Empty is OK.' },
    { key: 'remarks', head: 'Remarks', width: 24, note: 'Optional.' },
    { key: 'brand', head: 'Own Brand', aka: ['Brand'], width: 16, list: 'brands', note: BRAND_NOTE },
    { key: 'customer', head: 'Customer', width: 22, list: 'customers', note: CUSTOMER_NOTE },
  ],
  SFG: [
    { key: 'style', head: 'Style / Article No. *', width: 18, list: 'styles', note: 'Required. The style, as in Masters → Styles.' },
    { key: 'process', head: 'Process *', width: 16, list: 'processes', note: "Required. Where the pieces are now: a process on the style's route." },
    { key: 'colour', head: 'Colour *', width: 14, note: "Required. One of the style's colours." },
    { key: 'size', head: 'Size *', width: 8, note: "Required. From the style's size run." },
    { key: 'qty', head: 'Opening Quantity *', width: 15, note: 'Required. Pieces.' },
    { key: 'rate', head: 'Rate / Valuation', width: 15, note: 'Optional: what one piece is valued at, at this stage. Empty: nought.' },
    { key: 'department', head: 'Department', width: 16, list: 'processes', note: 'Optional: the process says it.' },
    { key: 'location', head: 'Location', width: 22, list: 'locations', note: 'Optional. Empty: the pieces go onto the production floor at that process. Pieces out at a unit are entered once they are back.' },
    { key: 'order', head: 'Order Reference', width: 16, note: 'Optional. Empty, or an old order number the ERP does not know: the opening makes a production order for these pieces. A sales order or production order number in the ERP: the pieces join that order.' },
    { key: 'bundle', head: 'Batch / Bundle Reference', width: 20, note: 'Optional. Kept on the bundle and printed small on its sticker.' },
    { key: 'status', head: 'Stock Status', width: 12, list: 'statuses', note: 'Optional. OK, Hold, Rejected or B-Grade. Empty is OK.' },
    { key: 'remarks', head: 'Remarks', width: 24, note: 'Optional.' },
    { key: 'brand', head: 'Own Brand', aka: ['Brand'], width: 16, list: 'brands', note: BRAND_NOTE },
    { key: 'customer', head: 'Customer', width: 22, list: 'customers', note: CUSTOMER_NOTE },
  ],
  RM: [
    { key: 'category', head: 'Material Category', width: 18, list: 'materials', note: "Needed for a new item: its subcategory (Fabric, Thread…). For an item already there it is checked against the item's category." },
    { key: 'code', head: 'Item Code', width: 16, note: 'Optional. The ERP gives every item its own code: leave this empty and the item is found by its name, or made new. Fill it only with a code already in Items & Products.' },
    { key: 'description', head: 'Item Name *', width: 28, note: 'Required unless Item Code is given. An item of exactly this name is used, else a new item is made with it.' },
    { key: 'lot', head: 'Lot / Batch / Roll Number', width: 20, note: 'Optional.' },
    { key: 'bundle', head: 'Bundle / Barcode Number', width: 20, note: "Optional. A lot's own barcode is kept as its package's identity." },
    { key: 'uom', head: 'UOM', width: 8, list: 'units', note: "Optional. Empty is the item's own unit. Given, it is the item's own unit or one of its other units (Items & Products → Bought in), converted into its own. A new item takes it (else its category's usual unit)." },
    { key: 'qty', head: 'Opening Quantity *', width: 15, note: "Required. In the UOM given, else the item's own unit." },
    { key: 'rate', head: 'Unit Rate', width: 12, note: 'Optional. Empty: valued at nought.' },
    { key: 'location', head: 'Location', width: 22, list: 'stores', note: 'Optional. Empty: the store called Store.' },
    { key: 'packType', head: 'Package Type', width: 12, list: 'packTypes', note: 'Optional: Roll, Box, Carton, Bag, Bundle, Packet or Other. Empty: the item’s usual.' },
    { key: 'packCount', head: 'Package Count', width: 12, note: 'Optional: how many packages. With no sizes, the stock comes in and the stickers wait until the sizes are known — equal sizes are never assumed.' },
    { key: 'packEach', head: 'Qty per Package', width: 13, note: 'Optional: what one full package holds. 1,200 at 500 is 500 + 500 + 200.' },
    { key: 'packQtys', head: 'Package Quantities', width: 24, note: 'Optional: each package, separated by commas: 200, 250, 150, 180, 220. They must add up to exactly the row\'s quantity.' },
    { key: 'packRefs', head: 'Package References', width: 22, note: "Optional: each package's own number (the supplier's roll no.), in the same order, separated by commas." },
    { key: 'status', head: 'Stock Status', width: 12, list: 'statuses', note: 'Optional. OK, Hold or Rejected. Empty is OK.' },
    { key: 'remarks', head: 'Remarks', width: 24, note: 'Optional.' },
    { key: 'hsn', head: 'HSN Code', width: 12, note: "Optional. Only for an item made on import: its HSN code, from Masters → HSN / SAC Codes. Empty: its category's; with none there either, the item is made without one, to add later." },
    { key: 'gst', head: 'GST %', width: 8, note: "Optional. Only for an item made on import: checked against its HSN code's rate. Its GST always comes from the HSN code." },
    // Added at the end (27 Nov 2026): fabric is one item per design and colour, thread one per colour.
    { key: 'designNo', head: 'Design No.', width: 12, note: DESIGN_NOTE },
    { key: 'colour', head: 'Colour', width: 12, note: COLOUR_NOTE },
    // And after them (28 Nov 2026).
    { key: 'brand', head: 'Own Brand', aka: ['Brand'], width: 16, list: 'brands', note: BRAND_NOTE },
    // And after that (1 Dec 2026): a variant's size, and whose material it is.
    { key: 'size', head: 'Size', width: 8, note: VARIANT_SIZE_NOTE },
    { key: 'customer', head: 'Customer', width: 22, list: 'customers', note: CUSTOMER_NOTE },
  ],
  FA: [
    { key: 'category', head: 'Asset Category', width: 18, list: 'assetCategories', note: "Needed for a new item: its subcategory under Fixed Assets (Machines, Computers…). For an item already there it is checked against the item's category." },
    { key: 'code', head: 'Item Code', width: 16, note: 'Optional. The ERP gives every item its own code: leave this empty and the item is found by its name, or made new.' },
    { key: 'description', head: 'Item Name *', width: 30, note: 'Required unless Item Code is given. An item of exactly this name is used, else a new item is made with it.' },
    { key: 'packRefs', head: 'Serial Numbers', width: 26, note: "Optional: each one's serial number, separated by commas — as many as the quantity. Printed on its asset tag." },
    { key: 'qty', head: 'Quantity *', width: 10, note: 'Required. How many: each one gets its own asset tag.' },
    { key: 'rate', head: 'Cost Each', width: 12, note: 'Optional. What one is valued at. Empty: in at nought, valuation pending.' },
    { key: 'location', head: 'Location', width: 22, list: 'assetPlaces', note: 'Optional. A store, or the department it is installed at (Stitching, Cutting, Accounts…). Empty: the store called Store.' },
    { key: 'status', head: 'Stock Status', width: 12, list: 'statuses', note: 'Optional. OK, Hold or Rejected. Empty is OK.' },
    { key: 'remarks', head: 'Remarks', width: 24, note: 'Optional.' },
    { key: 'hsn', head: 'HSN Code', width: 12, note: "Optional. Only for an item made on import: its HSN code, from Masters → HSN / SAC Codes. Empty: its category's; with none there either, the item is made without one, to add later." },
    { key: 'gst', head: 'GST %', width: 8, note: "Optional. Only for an item made on import: checked against its HSN code's rate. Its GST always comes from the HSN code." },
  ],
}

/** A column's name without the * that marks it required: how problems name it. */
const plainHead = (head: string) => head.replace(/\s*\*\s*$/, '')

/**
 * One filled-in row on each template, in grey, to show how a row reads. It is
 * left out when the sheet comes back exactly as it went. A row still saying
 * the example's remark but changed is refused: typed over in part, it would
 * keep the example's other cells.
 */
const EXAMPLE_REMARK = 'Example row: not brought in. Delete it, or add your stock below it'
const EXAMPLES: Record<OsKind | 'ALL', Raw> = {
  ALL: {
    date: '31-03-2026', process: 'Store', location: 'Store', description: 'Cotton Poplin 58in White', category: 'Fabric',
    fabric: 'Cotton Poplin', colour: 'White', lot: 'ROLL-101', uom: 'mtr', qty: '120.5', rate: '85', status: 'OK', remarks: EXAMPLE_REMARK,
  },
  FG: { style: 'LD-SH-2601', colour: 'Navy', size: 'M', qty: '24', rate: '350', status: 'OK', remarks: EXAMPLE_REMARK },
  SFG: { style: 'LD-SH-2601', process: 'Stitching', colour: 'Navy', size: 'M', qty: '40', rate: '120', bundle: 'B-07', status: 'OK', remarks: EXAMPLE_REMARK },
  RM: {
    category: 'Fabric', description: 'Cotton Poplin 58in White', lot: 'ROLL-101', uom: 'mtr', qty: '120.5', rate: '85', location: 'Store',
    packType: 'Roll', status: 'OK', remarks: EXAMPLE_REMARK,
  },
  FA: {
    category: 'Machines', description: 'Single Needle Lockstitch Machine', packRefs: 'SN-1001, SN-1002', qty: '2', rate: '18500', location: 'Stitching',
    status: 'OK', remarks: EXAMPLE_REMARK,
  },
}
const isExample = (raw: Raw, example: Raw) => {
  const keys = new Set([...Object.keys(raw), ...Object.keys(example)]) as Set<OsKey>
  return [...keys].every((k) => (raw[k] ?? '').trim() === (example[k] ?? '').trim())
}

/** The example row, in grey under the header: numbers as numbers, the rest as typed. */
function addExampleRow(sheet: ExcelJS.Worksheet, columns: SheetColumn<OsKey>[], example: Raw) {
  const row = sheet.getRow(2)
  columns.forEach((c, i) => {
    const v = example[c.key]
    if (v === undefined) return
    row.getCell(i + 1).value = c.key === 'qty' || c.key === 'rate' || c.key === 'value' ? Number(v) : v
  })
  row.font = { italic: true, color: { argb: 'FF7F8C8D' } }
}

/**
 * How a row's stock goes on stickers, as given on the screen or the sheet:
 * each package's quantity, or what one full package holds, or only how many
 * there are (their sizes to give later) — or that it waits. Nothing given
 * follows the row's own barcode (one package), else the item's own qty per
 * sticker; with neither, the stock waits without stickers rather than one
 * made-up sticker for the lot.
 */
export interface PackInput {
  type?: PackType | null
  qtys?: number[] | null
  each?: number | null
  count?: number | null
  later?: boolean | null
  refs?: Array<string | null> | null
}
/** What will be made for a row: its stickers' quantities, or none yet. */
interface PackPlan {
  packType: PackType
  qtys: number[]
  /** Each package's own reference (the supplier's roll no.), in the order of `qtys`. */
  refs: Array<string | null>
  later: boolean
  /** How many packages there are, when their sizes are to be given later. */
  count: number | null
  /** The lot's own barcode, kept as its one package's identity: already labelled, nothing to print. */
  barcode: string | null
  said: string
}
const PACK_WORDS: Array<[RegExp, PackType]> = [
  [/^(roll|rolls|than|thaan|thaans|reel|reels)$/, 'ROLL'],
  [/^(box|boxes|bx)$/, 'BOX'],
  [/^(carton|cartons|ctn|ctns)$/, 'CARTON'],
  [/^(bag|bags|sack|sacks)$/, 'BAG'],
  [/^(bundle|bundles|bdl|bdls)$/, 'BUNDLE'],
  [/^(packet|packets|pkt|pkts|pack|packs)$/, 'PACKET'],
  [/^(other|cone|cones|bale|bales|spool|spools|drum|drums)$/, 'OTHER'],
]
const PACK_PLURAL: Record<PackType, [string, string]> = {
  ROLL: ['roll', 'rolls'],
  BOX: ['box', 'boxes'],
  CARTON: ['carton', 'cartons'],
  BAG: ['bag', 'bags'],
  BUNDLE: ['bundle', 'bundles'],
  PACKET: ['packet', 'packets'],
  OTHER: ['package', 'packages'],
}
const packs = (n: number, t: PackType) => `${n} ${PACK_PLURAL[t][n === 1 ? 0 : 1]}`

/** The sheet's packing columns as a plan's input; problems for what cannot be read. */
function packFromRow(raw: Raw, problems: string[], L: (k: OsKey) => string): PackInput | null {
  const text = (k: OsKey) => (raw[k] ?? '').trim()
  if (!['packType', 'packCount', 'packEach', 'packQtys', 'packRefs'].some((k) => text(k as OsKey))) return null
  const out: PackInput = {}
  if (text('packType')) {
    const word = low(text('packType')).replace(/[^a-z]/g, '')
    const hit = PACK_WORDS.find(([re]) => re.test(word))?.[1] ?? (['ROLL', 'BOX', 'CARTON', 'BAG', 'BUNDLE', 'PACKET', 'OTHER'] as PackType[]).find((t) => t.toLowerCase() === word)
    if (hit) out.type = hit
    else problems.push(`${L('packType')} "${text('packType')}" is not one of: Roll, Box, Carton, Bag, Bundle, Packet, Other.`)
  }
  if (text('packCount')) {
    const n = parseNum(text('packCount'))
    if (n === null || Number.isNaN(n) || !(n >= 1) || !Number.isInteger(n)) problems.push(`${L('packCount')} "${text('packCount')}" is not a whole number of packages.`)
    else out.count = n
  }
  if (text('packEach')) {
    const n = parseNum(text('packEach'))
    if (n === null || Number.isNaN(n) || !(n > 0)) problems.push(`${L('packEach')} "${text('packEach')}" is not a quantity.`)
    else out.each = n
  }
  if (text('packQtys')) {
    const parts = text('packQtys').split(/[,;+\s]+/).filter(Boolean)
    const nums = parts.map((t) => parseNum(t))
    if (nums.some((n) => n === null || Number.isNaN(n) || !(n! > 0))) problems.push(`${L('packQtys')} "${text('packQtys')}": give each package's quantity, separated by commas.`)
    else out.qtys = nums as number[]
  }
  if (text('packRefs')) out.refs = text('packRefs').split(/[,;]+/).map((t) => t.trim() || null)
  return out
}

/** A row's stickers worked out: what the input says, else the row's barcode, else the item's qty per sticker, else none yet. */
function planPacks(
  input: PackInput | null,
  ctx: { qty: number; unit: string; places: number; packType: PackType; perPack: number | null; bundle: string | null; L: (k: OsKey) => string },
  problems: string[],
): PackPlan {
  const type = input?.type ?? ctx.packType
  const fits = (q: number) => fitsPlaces(q, ctx.places)
  const later = (count: number | null, why: string): PackPlan => ({ packType: type, qtys: [], refs: [], later: true, count, barcode: null, said: why })
  const made = (qtys: number[], refs: Array<string | null>): PackPlan => {
    const left = round3(ctx.qty - qtys.reduce((t, q) => t + q, 0))
    const same = qtys.every((q) => Math.abs(q - qtys[0]) < 0.0005)
    // A lot with its own barcode kept as one package: that barcode is the package.
    const barcode = qtys.length === 1 && ctx.bundle ? ctx.bundle : null
    const each = qtys.length === 1 ? `${packs(1, type)} of ${qtys[0]} ${ctx.unit}` : same ? `${packs(qtys.length, type)} × ${qtys[0]} ${ctx.unit}` : `${packs(qtys.length, type)}: ${qtys.join(' + ')} ${ctx.unit}`
    const own = barcode ? `${each}, its own barcode ${barcode} kept` : each
    return { packType: type, qtys, refs, later: false, count: qtys.length, barcode, said: left > 0.0005 ? `${own}; ${left} ${ctx.unit} packaging pending` : own }
  }
  const refsFor = (n: number) => {
    const refs = input?.refs ?? []
    if (refs.length && refs.length !== n) problems.push(`${ctx.L('packRefs')}: ${refs.length} given for ${packs(n, type)}.`)
    return Array.from({ length: n }, (_, i) => refs[i] ?? null)
  }
  if (input?.later) return later(input.count ?? null, input.count ? `Packaging pending: ${packs(input.count, type)}, sizes to give later` : 'Packaging pending')
  if (input?.qtys?.length) {
    const qtys = input.qtys.map(round3)
    const sum = round3(qtys.reduce((t, q) => t + q, 0))
    // All of it on packages, or none of it (packaging pending): never part.
    if (Math.abs(sum - ctx.qty) > 0.0005) {
      problems.push(
        `${ctx.L('packQtys')} add up to ${sum} ${ctx.unit}, but the row has ${ctx.qty} ${ctx.unit}. The packages must hold exactly all of it — or leave the package columns empty for packaging pending.`,
      )
    }
    if (input.count && input.count !== qtys.length) problems.push(`${ctx.L('packCount')} says ${input.count}, but ${qtys.length} quantities are given.`)
    const bad = qtys.find((q) => !fits(q))
    if (bad !== undefined) problems.push(`A package of ${bad} ${ctx.unit}: ${placesMessage(ctx.places)}`)
    // A package with nothing in it is not a package (29 Dec 2026: a roll added blank and left that way
    // would otherwise still add up — zero plus the rest is still the rest — and go through unnoticed).
    const empty = qtys.filter((q) => !(q > 0)).length
    if (empty > 0)
      problems.push(`${empty} of the ${packs(qtys.length, type)} ${empty === 1 ? 'has' : 'have'} no ${ctx.unit}: fill ${empty === 1 ? 'it' : 'them'} in, or remove ${empty === 1 ? 'it' : 'them'}.`)
    return made(qtys, refsFor(qtys.length))
  }
  if (input?.each) {
    const qtys = suggestQtys(ctx.qty, input.each)
    if (input.count && input.count !== qtys.length) problems.push(`${ctx.qty} ${ctx.unit} at ${input.each} a package is ${packs(qtys.length, type)}, not ${input.count}.`)
    return made(qtys, refsFor(qtys.length))
  }
  if (input?.count) {
    if (input.count === 1) return made([ctx.qty], refsFor(1))
    return later(input.count, `Packaging pending: ${packs(input.count, type)}, sizes to give later`)
  }
  if (ctx.bundle) return made([ctx.qty], [null])
  if (ctx.perPack) {
    const qtys = suggestQtys(ctx.qty, ctx.perPack)
    // Each one's own number (a fixed asset's serial numbers), when given.
    return made(qtys, input?.refs?.length ? refsFor(qtys.length) : Array.from({ length: qtys.length }, () => null))
  }
  return later(null, 'Packaging pending: give its packages when you know them')
}
const TYPE_SHEET: Record<OsKind, string> = { FG: 'Finished Goods', SFG: 'Semi Finished Goods', RM: 'Raw Materials', FA: 'Fixed Assets' }

type Raw = Partial<Record<OsKey, string>>
export type OsStatus = 'OK' | 'HOLD' | 'REJECTED' | 'B_GRADE'
const STATUS_LABEL: Record<OsStatus, string> = { OK: 'OK', HOLD: 'Hold', REJECTED: 'Rejected', B_GRADE: 'B-Grade' }
/** What the stock goes in as: A usable, R held (not issued until released), B second quality. */
const STATUS_GRADE: Record<OsStatus, string> = { OK: 'A', HOLD: 'R', REJECTED: 'R', B_GRADE: 'B' }

const low = (s?: string | null) => (s ?? '').trim().toLowerCase()
/** Letters and digits only: "Kaj-Button" and "kaj button" are the same. */
const squash = (s?: string | null) => low(s).replace(/[^a-z0-9]/g, '')
/** A design no. or colour as the Items master compares them: capitals and stray spaces aside, exactly. */
const sameShade = (a?: string | null, b?: string | null) => low(a).replace(/\s+/g, ' ') === low(b).replace(/\s+/g, ' ')
/** An item's name with a fabric's design and colour beside it, so the check's lists tell same-name items apart. */
const shaded = (i: { name: string; designNo?: string | null; color?: string | null; styleId?: string | null }) => {
  const s = itemShadeText(i)
  return s ? `${i.name} (${s})` : i.name
}
/** …and a plural's s dropped: "Raw Materials" and "Raw Material" are the same. */
const stem = (s?: string | null) => squash(s).replace(/s$/, '')

const STATUS_WORDS: Record<OsStatus, string[]> = {
  OK: ['', 'ok', 'okay', 'good', 'fresh', 'available', 'usable', 'a', 'fine'],
  HOLD: ['hold', 'qchold', 'onhold', 'quarantine', 'held'],
  REJECTED: ['rejected', 'reject', 'rej', 'damaged', 'damage', 'defective', 'r'],
  B_GRADE: ['b', 'bgrade', 'second', 'seconds', '2nd'],
}
const STORE_WORDS = ['', 'store', 'stores', 'mainstore', 'rawmaterial', 'rawmaterials', 'rm', 'rmstore', 'rawmaterialstore', 'godown', 'warehouse', 'stock']
const FG_WORDS = ['finishedgoods', 'finishedgood', 'finished', 'fg', 'fgstore', 'finishedgoodsstore', 'packedstock', 'readystock']
const WIP_CATEGORY_WORDS = ['semifinished', 'semifinishedgood', 'wip', 'workinprogres', 'inproces']

/** Common ways of writing a unit, so "Pcs" on the sheet is the item's "pcs". */
const UNIT_ALIASES = [
  ['pcs', 'pc', 'piece', 'pieces', 'nos', 'no', 'number', 'numbers'],
  ['mtr', 'mtrs', 'm', 'meter', 'meters', 'metre', 'metres'],
  ['kg', 'kgs', 'kilogram', 'kilograms', 'kilo', 'kilos'],
  ['gm', 'gms', 'g', 'gram', 'grams'],
  ['box', 'boxes', 'bx'],
  ['roll', 'rolls'],
  ['set', 'sets'],
  ['pair', 'pairs', 'pr'],
  ['doz', 'dozen', 'dozens'],
  ['ctn', 'carton', 'cartons'],
  ['pkt', 'packet', 'packets'],
  ['ltr', 'litre', 'liter', 'litres', 'liters', 'l'],
  ['cone', 'cones'],
  ['yd', 'yard', 'yards'],
]
const unitWords = (u: string) => {
  const s = squash(u)
  return new Set([s, ...(UNIT_ALIASES.find((g) => g.includes(s)) ?? [])])
}

/** 2026-03-31, 31-03-2026 or 31/03/2026 — a day, or 'bad'. */
function parseDay(v?: string): Date | null | 'bad' {
  const t = (v ?? '').trim()
  if (!t) return null
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t)
  let y: number, mo: number, d: number
  if (m) [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  else if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(t))) [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])]
  else return 'bad'
  const out = new Date(Date.UTC(y, mo - 1, d, 6, 30))
  return out.getUTCMonth() === mo - 1 && out.getUTCDate() === d ? out : 'bad'
}
/** "1,250.5" as 1250.5; null when empty, NaN when not a number. */
function parseNum(v?: string): number | null {
  const t = (v ?? '').replace(/[,₹\s]/g, '').trim()
  if (!t) return null
  return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : NaN
}
const round2 = (n: number) => Math.round(n * 100) / 100
const round3 = (n: number) => Math.round(n * 1000) / 1000
const dmy = (d: Date) => d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })

/** One row as the check found it: what goes where, or why it cannot. */
export interface OsRowPlan {
  row: number
  skipped: boolean
  problems: string[]
  /** The item's own group: what the rules go by. */
  group: ItemGroup | null
  /**
   * Where it stands for the summary: a garment or part at a process is
   * semi-finished (work in progress) whatever it will become; raw material
   * stays raw material wherever it lies.
   */
  stage: ItemGroup | null
  process: string
  location: string
  /** The process's floor is made on import: it has none yet. */
  newFloor: boolean
  item: { code: string; name: string } | null
  /** Not in Items & Products yet: made on import, with its own code. What it will get. */
  newItem: {
    key: string
    name: string
    category: string
    unit: string
    type: string
    tax: string
    /** The HSN code it is made with; null: none yet, to be added in Items & Products. */
    hsn: string | null
    similar: Array<{ id: string; code: string; name: string }>
    approved: boolean
    copiedFrom: string | null
  } | null
  /** The sheet named an item not in Items & Products, and it was matched to this one instead of being made. */
  matched?: { key: string; name: string; similar: Array<{ id: string; code: string; name: string }> } | null
  size: string | null
  order: string | null
  lot: string | null
  bundle: string | null
  qty: number | null
  unit: string | null
  rate: number | null
  value: number | null
  status: string
  /** How its stock goes on stickers, in words; null for a category not labelled by package. */
  packing: string | null
  /** The same, for the screen to start an edit from. */
  pack?: { type: PackType; qtys: number[]; later: boolean; count: number | null; barcode: string | null } | null
  /** Stickers to be made for it now. */
  stickers: number
  /** No rate given: in at nought, its value to be set later. */
  valuationPending?: boolean
  /** The own brand it comes in earmarked for; null is central stock. */
  brand?: string | null
  /** The customer whose material it is (1 Dec 2026); null is our own stock. */
  customer?: string | null
  /** Given in another of the item's units (1 Dec 2026): what was entered, "50 kg (1 kg = 4.2 mtr)". Qty, unit and rate are the item's own. */
  entered?: string | null
  /**
   * A garment at a process: the production order its pieces go on, and the
   * stage — "LDC-2627-0402 (made before) · Washing" (spec §5). Null when
   * refused; left out for a row that is not a garment at a process.
   */
  goesTo?: string | null
}

/** What posting needs for a row the check passed. */
interface Ready {
  date: Date
  departmentId: string | null
  warehouseId: string | null
  floorOf: string | null
  itemId: string
  categoryId: string
  sizeId: string | null
  grade: string
  status: OsStatus
  qty: number
  rate: number
  value: number
  orderNo: string | null
  lotNo: string | null
  bundleNo: string | null
  /** The share it comes in on (multi-brand phase 5): an own brand, or null for central. */
  brandId: string | null
  /** Whose it is (1 Dec 2026): a customer's material, or null for our own stock. */
  ownerCustomerId: string | null
  /** Entered in another of the item's units: "50 kg (1 kg = 4.2 mtr)", said on the line; null in its own. */
  enteredAs: string | null
  sticker: boolean
  /** Its stickers: null for stock not labelled by package (garments by size, untracked categories). */
  pack: PackPlan | null
  /** An item to make first: `itemId` is then `new:<key>` until it is made. */
  newItem: NewItem | null
  /** The style the item is a garment of, and the row's colour (its own, else the item's). */
  styleId: string | null
  colour: string | null
  /**
   * A style's garment at a process (spec §6): its pieces go onto the
   * Production Floor at that stage, not into the stock ledger.
   */
  onFloor: boolean
  /** On the floor, the job worker's store named as its Location: the floor check refuses pieces at a unit. */
  unitWarehouseId: string | null
  raw: Raw
}
type Resolved = { plan: OsRowPlan; ready?: Ready }

/** An item the sheet names that is not in Items & Products yet: made on import, once, however many rows name it. */
interface NewItem {
  key: string
  name: string
  type: 'RAW_MATERIAL' | 'TRIM' | 'PACKING_MATERIAL' | 'CONSUMABLE' | 'SEMI_FINISHED' | 'FINISHED_GOOD' | 'FIXED_ASSET'
  categoryId: string
  uomId: string
  hsnCode: string | null
  taxRateId: string | null
  standardRate: unknown
  styleId: string | null
  color: string | null
  /** A fabric's design number, exactly as the sheet gives it; null for anything else. */
  designNo: string | null
  description: string | null
  /**
   * A finished garment's new colour (9 Dec 2026): a variant of the style's one
   * item — the item in the system (parentId), or the one made first (parent).
   */
  variant?: { parentId: string | null; parent: Omit<NewItem, 'variant'> | null; parameterId: string; valueId: string }
}
const NEW = 'new:'

async function loadMasters() {
  const [items, warehouses, departments, styles, sizes, units, brands, customers] = await Promise.all([
    prisma.item.findMany({
      where: { isActive: true },
      select: {
        id: true, code: true, name: true, type: true, color: true, designNo: true, size: true, styleId: true, decimalPlaces: true, parentItemId: true,
        categoryId: true, packType: true, packQty: true,
        category: { select: { name: true, itemGroup: true, isActive: true, parent: { select: { name: true, itemGroup: true } } } },
        uom: { select: { name: true, symbol: true, decimalPlaces: true } },
        style: { select: { code: true, name: true, sizeGroupId: true } },
      },
    }),
    prisma.warehouse.findMany({ where: { isActive: true }, select: { id: true, name: true, code: true, departmentId: true, kind: true, jobWorkerId: true } }),
    prisma.department.findMany({
      where: { isActive: true },
      select: { id: true, name: true, code: true, operations: { where: { isActive: true }, select: { id: true }, take: 1 } },
    }),
    prisma.style.findMany({ select: { id: true, code: true, name: true, sizeGroupId: true, category: true, isActive: true, colors: true } }),
    prisma.size.findMany({ select: { id: true, code: true, label: true, sizeGroupId: true } }),
    prisma.uOM.findMany({ where: { isActive: true }, select: { id: true, symbol: true, name: true, decimalPlaces: true } }),
    prisma.brand.findMany({ select: { id: true, name: true, code: true, type: true, isActive: true } }),
    prisma.customer.findMany({ where: { isActive: true }, select: { id: true, name: true, code: true } }),
  ])
  return { items, warehouses, departments, styles, sizes, units, brands, customers }
}

/** The active item categories, each with its group (its own, else its main category's). */
async function loadCategories() {
  const all = await prisma.itemCategory.findMany({
    where: { isActive: true },
    select: { id: true, name: true, itemGroup: true, isActive: true, parentId: true, hsnCode: true, parent: { select: { name: true, itemGroup: true } } },
  })
  return all.map((c) => ({ ...c, group: (c.itemGroup ?? c.parent?.itemGroup ?? null) as ItemGroup | null }))
}

/**
 * The finished-goods sub-categories (Shirts, Trousers…): the active children
 * of the Finished Goods main category — and, for any category, the one of
 * them it is filed under, however deep.
 */
export async function finishedSubCategories() {
  const all = await prisma.itemCategory.findMany({ select: { id: true, name: true, parentId: true, isActive: true, itemGroup: true } })
  const byId = new Map(all.map((c) => [c.id, c]))
  const roots = new Set(all.filter((c) => !c.parentId && c.itemGroup === 'FINISHED_GOODS').map((c) => c.id))
  const subs = all.filter((c) => c.isActive && c.parentId && roots.has(c.parentId)).sort((a, b) => a.name.localeCompare(b.name))
  const subIds = new Set(subs.map((c) => c.id))
  const subOf = (categoryId: string | null | undefined) => {
    let at = categoryId ? byId.get(categoryId) : undefined
    for (let depth = 0; at && depth < 8; depth++) {
      if (subIds.has(at.id)) return at.id
      at = at.parentId ? byId.get(at.parentId) : undefined
    }
    return null
  }
  return { list: subs.map((c) => ({ id: c.id, name: c.name })), subOf }
}

/** Each category's parameters (lib/variants) in the order it gives them: a variants grid's rows and columns. */
export async function parameterOrder(categoryIds: string[]) {
  const ids = [...new Set(categoryIds)]
  const lists = await Promise.all(ids.map((id) => parametersOfCategory(prisma, id)))
  return new Map(ids.map((id, i) => [id, lists[i].map((p) => p.id)]))
}

/**
 * What has to be in the masters before a kind's stock can be entered, said
 * the same way on the screen (the readiness check) and in the template.
 */
const BEFORE_YOU_START: Partial<Record<OsKind, string[]>> = {
  FG: [
    'BEFORE YOU START: every style must already be in Masters → Styles, with its colours and size run. The Lists sheet shows the styles there now; an empty list means none have been made yet.',
    'Own Brand is optional: leave it empty for ordinary stock. Your own brands come from Masters → In House Brands (customer brands are not used here).',
  ],
  SFG: [
    'BEFORE YOU START — four things, in this order:',
    '   (a) the style is in Masters → Styles, with its colours and size run;',
    '   (b) the style has a route in Masters → Routings: the processes it goes through (Cutting → Stitching → Finishing…). The pieces can only be at a process on that route;',
    '   (c) each colour has an approved BOM in Masters → Bill of Materials: the pieces go on a production order, and an order is made only from an approved BOM;',
    '   (d) optional: your own brands in Masters → In House Brands, if some stock already belongs to one brand.',
    'The Lists sheet shows what is there now, with each style’s route; an empty list means none have been made yet. Only a few lines? Add them by hand instead: Inventory → Opening Stock → Add by hand → Semi Finished Goods.',
  ],
}

/** Each style's route as process names in order, or null for a style with none: what its pieces may be at. */
async function routesOfStyles(styles: Array<{ id: string; category: string | null }>) {
  const tracked = await trackedRoutings(prisma, styles)
  return new Map(
    styles.map((st) => {
      const t = tracked.get(st.id)
      if (!t) return [st.id, null] as const
      const seen = new Map<string, string>()
      for (const step of t.routing.steps) if (!seen.has(step.departmentId)) seen.set(step.departmentId, step.department.name)
      return [st.id, [...seen.values()]] as const
    }),
  )
}

/**
 * Whether the masters a kind needs are in place: styles, their routes, our own
 * brands. Shown above the template and the hand entry so nobody fills a sheet
 * that every row of would be refused.
 */
export async function readiness() {
  const [styles, brands, boms] = await Promise.all([
    prisma.style.findMany({ where: { isActive: true }, select: { id: true, code: true, name: true, category: true, sizeGroupId: true, colors: true, stage: true }, orderBy: { code: 'asc' } }),
    prisma.brand.findMany({ where: { isActive: true, type: { not: 'CUSTOM' } }, select: { name: true }, orderBy: { name: 'asc' } }),
    prisma.bOM.findMany({ where: { status: 'APPROVED', isActive: true, style: { isActive: true } }, select: { styleId: true, color: true, colors: true } }),
  ])
  const routes = await routesOfStyles(styles)
  const unrouted = styles.filter((st) => !routes.get(st.id))
  const incomplete = styles.filter((st) => !st.sizeGroupId || st.colors.length === 0)
  // Each colour of a style in production without an approved BOM (one for it, or one for every colour):
  // its pieces cannot go onto the floor, as an order of it cannot be released (owner, 12 Dec 2026).
  const bomsOf = new Map<string, typeof boms>()
  for (const b of boms) bomsOf.set(b.styleId, [...(bomsOf.get(b.styleId) ?? []), b])
  const unbomed = styles
    .filter((st) => st.stage !== 'DEVELOPMENT')
    .flatMap((st) => {
      const own = bomsOf.get(st.id) ?? []
      if (own.some((b) => bomColourless(b))) return []
      return st.colors.filter((c) => c.trim() && !own.some((b) => bomCovers(b, c))).map((colour) => ({ style: st.code, colour }))
    })
  return {
    styles: styles.length,
    routed: styles.length - unrouted.length,
    unrouted: unrouted.slice(0, 12).map((st) => st.code),
    unroutedCount: unrouted.length,
    incomplete: incomplete.slice(0, 12).map((st) => st.code),
    incompleteCount: incomplete.length,
    brands: brands.map((b) => b.name),
    unbomed: unbomed.slice(0, 12),
    unbomedCount: unbomed.length,
  }
}

/** The Lists sheet's headings: what each list is and where it comes from; an empty one says so. */
const LIST_HEADS: Record<string, [string, string]> = {
  styles: ['Styles', 'Masters → Styles'],
  processes: ['Processes', 'Masters → Routings'],
  brands: ['Own brands (optional)', 'Masters → In House Brands'],
  customers: ['Customers', 'Masters → Customers'],
  stores: ['Stores', 'Masters → Warehouses'],
  locations: ['Locations', 'Masters → Warehouses'],
  materials: ['Material categories', 'Masters → Item Categories'],
  assetCategories: ['Asset categories', 'Masters → Item Categories'],
  assetPlaces: ['Stores and departments', 'Masters → Warehouses / Departments'],
  units: ['Units', 'Masters → Units'],
  statuses: ['Stock statuses', ''],
  packTypes: ['Package types', ''],
}
const listHeads = (lists: Record<string, string[]>) =>
  Object.fromEntries(
    Object.entries(lists).map(([key, values]) => {
      const [name, from] = LIST_HEADS[key] ?? [key, '']
      if (!from) return [key, name]
      return [key, values.length ? `${name} — from ${from}` : `${name} — NONE YET: add them in ${from} first`]
    }),
  )

const HOW_TO: Record<OsKind, string[]> = {
  FG: [
    'One row per style, colour and size. Style / Article No. and Colour find the finished item; Item Code may be left empty.',
    'A colour the style has no item for yet: the item is made on import, like the style’s other colours, with its own code. The check lists it first.',
    "Only the style's own colours and sizes are taken (Masters → Styles).",
    'Opening Quantity is in pieces; Rate Per Piece is what one piece is valued at.',
    'Location may be left empty: the finished goods store. Otherwise a store in Masters → Warehouses. Pieces still at a process are semi-finished: use the Semi Finished Goods template.',
    'Stock Status: OK, Hold, Rejected or B-Grade (second quality). Empty is OK.',
    "Customer: empty for our own stock; a customer's name or code for their material kept here, which comes in at nought and is never valued.",
  ],
  SFG: [
    'One row per style, process, colour and size.',
    "Process: where the pieces are now — one of the processes on the style's route (Masters → Routings).",
    'Department may be left empty: the process says where the work is done.',
    'The pieces go onto the Production Floor at their process, as bundles on a production order, and move on from there like any order. Location may be left empty. Pieces out at a unit are entered once they are back, at the process they go to next.',
    'Order Reference empty, or an old order number the ERP does not know: the opening makes a production order for these pieces.',
    'Order Reference a sales order or production order number in the ERP: the pieces join that order.',
    'Batch / Bundle Reference is optional: kept on the bundle and printed small on its sticker.',
    'Stock Status: OK, Hold, Rejected or B-Grade. Empty is OK.',
    "Customer: empty for our own stock; a customer's name or code for their material kept here, which comes in at nought and is never valued.",
  ],
  RM: [
    'One row per item and lot or roll: the same item may come in many rows.',
    "Material Category is checked against the item's category (Fabric, Thread, Buttons…).",
    'Item Code may be left empty: the ERP gives every item its own code, and the item is found by its exact Item Name.',
    'An item not in Items & Products yet is made on import, with its own code: give its Material Category, and its UOM if not the category’s usual one. The check lists every new item, with the items of a similar name, to match or approve first.',
    'Fabric is one item per design and colour, thread one per colour: Design No. and Colour (the last two columns, both optional) say which item of a name the row is, and a new fabric or thread is made with them.',
    "A new item's HSN code: the HSN Code column, else its category's (Masters → Item Categories); with neither, it is made without one, to add in Items & Products later. A code given must be in Masters → HSN / SAC Codes: its GST comes from there, and a GST % given is checked against it.",
    "UOM may be left empty: the item's own unit. Given, it may be one of the item's other units (Items & Products → Bought in: 1 kg = 4.2 mtr); the quantity and rate are then converted into its own unit, and the line says what was entered.",
    'Location may be left empty: the store called Store. Otherwise a store in Masters → Warehouses.',
    'Stickers (where the category is tracked): the five Package columns say how the row is packed — all optional.',
    'Package Quantities lists each package: 200, 250, 150 makes three stickers. They must add up to exactly the row’s quantity: a row is packed in full, or its packaging is pending in full.',
    'Qty per Package makes full packages and one for the rest: 1,200 at 500 is 500 + 500 + 200.',
    'Package Count alone: the stock comes in and its stickers wait until the sizes are known (Stickers → Make stickers on the line). Equal sizes are never assumed.',
    "Nothing given: a row with its own Bundle / Barcode Number is one package; otherwise the item's usual package size, if it has one; else the stickers wait.",
    'Stock Status: OK, Hold or Rejected. Empty is OK.',
    "An item that comes in colours and sizes: give its Colour and Size (the variant's), or the variant's own Item Code (BUT-048/BK-18L).",
    "Customer: empty for our own stock; a customer's name or code for their material kept here, which comes in at nought and is never valued.",
  ],
  FA: [
    'One row per item and place: 3 machines of one kind in Stitching are one row of quantity 3.',
    'Every one gets its own asset tag (a QR sticker with its own number), made as it comes in, ready to print.',
    'Serial Numbers: each one’s, separated by commas, as many as the quantity. Printed on its tag; may be left empty.',
    'Location: a store, or the department it is installed at — Stitching, Cutting, Accounts. Empty: the store called Store.',
    'Item Code may be left empty: the item is found by its exact Item Name, or made new under its Asset Category (a subcategory of Fixed Assets in Masters → Item Categories).',
    "A new item's HSN code: the HSN Code column, else its category's; with neither, it is made without one, to add later. A code given must be in Masters → HSN / SAC Codes.",
    'Cost Each is optional: without it the asset comes in at nought, its valuation pending, to be set later in Opening Stock.',
    'Stock Status: OK, Hold or Rejected. Empty is OK.',
  ],
}

/**
 * A kind's template: its own columns, dropdowns from the masters, and how to
 * fill it. The opening date is picked on the screen for the whole sheet.
 */
async function buildKindTemplate(kind: OsKind): Promise<Buffer> {
  const m = await loadMasters()
  const columns = TYPE_COLUMNS[kind]
  const wb = new ExcelJS.Workbook()
  const sheet = addTemplateSheet(wb, TYPE_SHEET[kind], columns)
  const [materials, assetCategories] = await Promise.all(
    (['RAW_MATERIALS', 'FIXED_ASSETS'] as const).map((itemGroup) =>
      prisma.itemCategory.findMany({ where: { isActive: true, itemGroup, parentId: { not: null } }, select: { name: true }, orderBy: { name: 'asc' } }),
    ),
  )
  const all: Record<string, string[]> = {
    assetCategories: assetCategories.map((c) => c.name),
    assetPlaces: [...m.warehouses.filter((w) => !w.departmentId).map((w) => w.name).sort(), ...m.departments.map((d) => d.name).sort()],
    styles: m.styles.filter((st) => st.isActive).map((st) => st.code).sort(),
    processes: m.departments.filter((d) => d.operations.length > 0).map((d) => d.name).sort(),
    stores: m.warehouses.filter((w) => !w.departmentId).map((w) => w.name).sort(),
    locations: m.warehouses.map((w) => w.name).sort(),
    materials: materials.map((c) => c.name),
    units: m.units.map((u) => u.symbol).sort(),
    statuses: kind === 'RM' || kind === 'FA' ? ['OK', 'Hold', 'Rejected'] : Object.values(STATUS_LABEL),
    packTypes: ['Roll', 'Box', 'Carton', 'Bag', 'Bundle', 'Packet', 'Other'],
    brands: m.brands.filter((b) => b.type !== 'CUSTOM' && b.isActive).map((b) => b.name).sort(),
    customers: m.customers.map((c) => c.name).sort(),
  }
  const used = new Set(columns.map((c) => c.list).filter(Boolean) as string[])
  const lists = Object.fromEntries(Object.entries(all).filter(([k]) => used.has(k)))
  const heads = listHeads(lists)
  // Semi-finished pieces can only be at a process on their style's route: each style's, to read off.
  if (kind === 'SFG') {
    const active = m.styles.filter((st) => st.isActive).sort((a, b) => a.code.localeCompare(b.code))
    const routes = await routesOfStyles(active.map((st) => ({ id: st.id, category: st.category })))
    lists.routes = active.map((st) => `${st.code}: ${routes.get(st.id)?.join(' → ') ?? 'NO ROUTE YET — set one in Masters → Routings'}`)
    heads.routes = active.length ? 'Each style’s route — its pieces can be at these processes only' : 'Each style’s route — no styles yet'
  }
  addDropdowns(wb, sheet, columns, lists, MAX_ROWS, heads)
  addExampleRow(sheet, columns, EXAMPLES[kind])
  addHowToSheet(wb, [
    ...(BEFORE_YOU_START[kind] ?? []),
    'Columns marked * must be filled; every other column is optional.',
    'Row 2 (in grey) is an example, and is not brought in. Add your stock from row 3 on, or delete row 2 first.',
    ...HOW_TO[kind],
    'The opening date is picked on the screen when the sheet is uploaded: one date for the whole sheet.',
    'Nothing is brought in twice: a row matching an earlier entry, or stock already moving in the ERP at that place, is refused. Correct those with a stock count.',
    `Up to ${MAX_ROWS} rows per upload; a bigger stock can go in several uploads.`,
  ])
  return Buffer.from(await wb.xlsx.writeBuffer())
}

/** The template: a kind's own, or the 19 columns in their order with dropdowns from the masters, and how to fill it. */
export async function buildTemplate(kind?: OsKind): Promise<Buffer> {
  if (kind) return buildKindTemplate(kind)
  const m = await loadMasters()
  const processes = m.departments.filter((d) => d.operations.length > 0).map((d) => d.name).sort()
  const wb = new ExcelJS.Workbook()
  const sheet = addTemplateSheet(wb, 'Opening Stock', OS_COLUMNS)
  addDropdowns(
    wb,
    sheet,
    OS_COLUMNS,
    {
      processes: ['Store', 'Finished Goods', ...processes],
      locations: m.warehouses.map((w) => w.name).sort(),
      units: m.units.map((u) => u.symbol).sort(),
      statuses: Object.values(STATUS_LABEL),
      brands: m.brands.filter((b) => b.type !== 'CUSTOM' && b.isActive).map((b) => b.name).sort(),
      customers: m.customers.map((c) => c.name).sort(),
    },
    MAX_ROWS,
  )
  addExampleRow(sheet, OS_COLUMNS, EXAMPLES.ALL)
  addHowToSheet(wb, [
    'Columns marked * must be filled: Opening Date, Item Description (unless Item Code, or Style and Colour, is given) and Opening Qty. Every other column is optional.',
    'Row 2 (in grey) is an example, and is not brought in. Add your stock from row 3 on, or delete row 2 first.',
    'One row per lot, roll, bundle or size: the same item may come in many rows.',
    'Process may be left empty: the stock is then in a store. Otherwise Store, Finished Goods for finished garments in a store, or the process (' + processes.join(', ') + ') for work in progress.',
    "Department / Location may be left empty: the store called Store (finished garments: the finished goods store), or for work in progress that process's own floor (made if it has none yet). Name a store or outside unit from Masters → Warehouses to put it there.",
    'Item Code may be left empty: the ERP gives every item its own code. The item is found by its exact description (a finished garment by Style / Article No. and Colour).',
    'An item not in Items & Products yet is made on import, with its own code: give its Item Category (Fabric, Thread…), and its UOM if not the category’s usual one. The check lists every new item, with the items of a similar name, to match or approve before anything is brought in.',
    'Fabric is one item per design and colour, thread one per colour: Design No. (the last column, optional) and Colour say which item of a name the row is, and a new fabric or thread is made with them.',
    "A new item's HSN code: the HSN Code column, else its category's (Masters → Item Categories); a new colour of a style takes the style's other colours'. With none, it is made without one, to add in Items & Products later. A code given must be in Masters → HSN / SAC Codes: its GST comes from there, and a GST % given is checked against it.",
    "UOM may be left empty: the item's own unit. Given, it may be one of the item's other units (Items & Products → Bought in: 1 kg = 4.2 mtr); the quantity and rate are then converted into its own unit, and the line says what was entered.",
    "Size: needed for garments that come in sizes, from the style's size run (S, M, L…). Raw materials have no size.",
    'Unit Rate and Opening Value are optional: give either, or both (they must agree, Qty × Rate); with neither the stock comes in at nought.',
    'Stock Status may be left empty (OK). Otherwise OK (usable), Hold (held until released), Rejected (held as rejected) or B-Grade (second-quality finished goods).',
    'Opening Date: the day of the count, not later than today.',
    "Customer (last column): empty for our own stock. A customer's name or code when the row is their material kept in our store: it comes in at nought, is never valued, and is kept apart from our stock. Leave its rate and value empty.",
    'Nothing is brought in twice: a row matching an earlier upload, or stock already moving in the ERP at that location, is refused. Correct those with a stock count.',
    `Up to ${MAX_ROWS} rows per upload; a bigger stock can go in several uploads.`,
  ])
  return Buffer.from(await wb.xlsx.writeBuffer())
}

/** The filled rows, the template's example row left out when it is still exactly as it came. */
export async function readSheet(file: Buffer, fileName: string, kind?: OsKind) {
  const rows = await readSheetRows<OsKey>(file, fileName, {
    columns: kind ? TYPE_COLUMNS[kind] : OS_COLUMNS,
    sheetName: kind ? TYPE_SHEET[kind] : 'Opening Stock',
    mustHave: 'qty',
    mustHaveLabel: kind ? 'Opening Quantity' : 'Opening Qty',
    maxRows: MAX_ROWS,
  })
  const filled = rows.filter((r) => !isExample(r.raw, EXAMPLES[kind ?? 'ALL']))
  if (!filled.length) throw new AppError('Only the example row is filled in. Add your stock on the rows below it, or write over it.', 400, 'EMPTY_FILE')
  return filled
}

/**
 * A kind's sheet as the 19 columns: the date picked on the screen on every
 * row, and the process its kind means — finished goods are in a store, raw
 * materials in a store; semi-finished rows say their process themselves.
 */
export function asNineteen(rows: Array<{ row: number; raw: Raw }>, kind: OsKind, openingDate: string) {
  for (const r of rows) {
    if (Object.values(r.raw).every((v) => !(v ?? '').trim())) continue
    r.raw.date = openingDate
    if (kind === 'FG') r.raw.process = 'Finished Goods'
    if (kind === 'RM' || kind === 'FA') r.raw.process = 'Store'
  }
  return rows
}

/** The column names problems are told in: the kind's own template, or the 19 columns. */
export const labelsOf = (kind?: OsKind): Partial<Record<OsKey, string>> =>
  Object.fromEntries((kind ? TYPE_COLUMNS[kind] : OS_COLUMNS).map((c) => [c.key, plainHead(c.head)]))

/**
 * Lines entered by hand on the screen, as sheet rows: the same columns, so
 * they are checked and brought in exactly as an uploaded sheet is.
 */
export function rowsFromEntry(lines: Array<Record<string, unknown>>): Array<{ row: number; raw: Raw; pack?: PackInput | null }> {
  const keys: OsKey[] = [...OS_COLUMNS.map((c) => c.key), 'department']
  return lines.map((l, i) => ({
    row: i + 1,
    raw: Object.fromEntries(
      keys.map((k) => [k, l[k] === null || l[k] === undefined ? '' : String(l[k]).trim()]),
    ) as Raw,
    pack: (l.pack as PackInput | null | undefined) ?? null,
  }))
}

/**
 * Every row checked; nothing written. Lines entered by hand are called lines,
 * not rows. Given a kind, its own rules too: finished goods only in a store,
 * semi-finished pieces only at a process on their style's route, raw
 * materials only in a store. Problems name the columns as the kind's
 * template (or the screen) does.
 */
export async function planImport(
  rows: Array<{ row: number; raw: Raw; pack?: PackInput | null }>,
  /**
   * makeItems: an item not in Items & Products yet is made on import (a
   * sheet; never lines typed on the screen). resolve: what was decided for
   * each such item, by its key — 'NEW' to make it, or the id of an item
   * already there to use instead.
   */
  opts: {
    rowWord?: 'row' | 'line'
    kind?: OsKind
    labels?: Partial<Record<OsKey, string>>
    makeItems?: boolean
    resolve?: Record<string, string>
    /** An HSN code typed for a new item on the review, by its key: before the sheet's and the category's. */
    hsn?: Record<string, string>
  } = {},
): Promise<Resolved[]> {
  const m = await loadMasters()
  // Items with colour and size variants (lib/variants): they hold no stock themselves.
  const parentIds = new Set(m.items.filter((i) => i.parentItemId).map((i) => i.parentItemId as string))
  // Whether a category's items come in colours (Parameter Master): only then may an item with
  // no colour of its own carry one on its line. Each category asked once.
  const colourSet = new Map<string, Promise<boolean>>()
  const keptByColour = (categoryId: string) => {
    if (!colourSet.has(categoryId)) colourSet.set(categoryId, parametersOfCategory(prisma, categoryId).then((ps) => ps.some((p) => p.code === 'COLOUR')))
    return colourSet.get(categoryId)!
  }
  // The units an item may be given in besides its own (a variant's, else its parent's): each item asked once.
  const unitsAsked = new Map<string, Promise<OtherUnit[]>>()
  const otherUnits = (itemId: string) => {
    if (!unitsAsked.has(itemId)) unitsAsked.set(itemId, otherUnitsOf(prisma, [itemId]).then((u) => u.get(itemId) ?? []))
    return unitsAsked.get(itemId)!
  }
  const L = (k: OsKey) => opts.labels?.[k] ?? plainHead(OS_COLUMNS.find((c) => c.key === k)?.head ?? k)
  const ruleOf = await packageRules(prisma)
  // Only the 19-column sheet has an Opening Value column.
  const departmentById = new Map(m.departments.map((d) => [d.id, d]))
  const styleById = new Map(m.styles.map((st) => [st.id, st]))
  // Each style's route, as an order's stages are offered: its own, its category's, any style's.
  const tracked = await trackedRoutings(prisma, m.styles.map((st) => ({ id: st.id, category: st.category })))
  const routeOf = (styleId: string) => {
    const t = tracked.get(styleId)
    if (!t) return null
    const seen = new Map<string, string>()
    for (const step of t.routing.steps) if (!seen.has(step.departmentId)) seen.set(step.departmentId, step.department.name)
    return [...seen.entries()].map(([id, name]) => ({ id, name }))
  }
  // Orders whose pieces are already on the Production Floor: counted there, not as opening stock.
  const orders = [...new Set(rows.map((r) => (r.raw.order ?? '').trim()).filter(Boolean))]
  const onFloor = new Map<string, string>()
  if (orders.length) {
    const mos = await prisma.manufacturingOrder.findMany({
      where: {
        bundles: { some: {} },
        OR: orders.flatMap((o) => [
          { moNumber: { equals: o, mode: 'insensitive' as const } },
          { so: { soNumber: { equals: o, mode: 'insensitive' as const } } },
        ]),
      },
      select: { moNumber: true, so: { select: { soNumber: true } } },
    })
    for (const mo of mos) {
      onFloor.set(squash(mo.moNumber), mo.moNumber)
      if (mo.so) onFloor.set(squash(mo.so.soNumber), onFloor.has(squash(mo.so.soNumber)) ? `${onFloor.get(squash(mo.so.soNumber))}, ${mo.moNumber}` : mo.moNumber)
    }
  }
  const processByName = new Map<string, (typeof m.departments)[number]>()
  for (const d of m.departments) {
    processByName.set(squash(d.name), d)
    processByName.set(squash(d.code), d)
  }
  const warehouseByName = new Map<string, (typeof m.warehouses)[number]>()
  for (const w of m.warehouses) {
    warehouseByName.set(squash(w.code), w)
    warehouseByName.set(squash(w.name), w)
  }
  const floorByProcess = new Map(m.warehouses.filter((w) => w.departmentId).map((w) => [w.departmentId!, w]))
  const itemByCode = new Map(m.items.map((i) => [low(i.code), i]))
  const itemsByName = new Map<string, typeof m.items>()
  for (const i of m.items) itemsByName.set(low(i.name), [...(itemsByName.get(low(i.name)) ?? []), i])
  const styleByKey = new Map<string, (typeof m.styles)[number]>()
  for (const s of m.styles) {
    styleByKey.set(squash(s.code), s)
    if (!styleByKey.has(squash(s.name))) styleByKey.set(squash(s.name), s)
  }
  const fgByStyleColour = new Map(m.items.filter((i) => i.styleId && i.color).map((i) => [`${i.styleId}|${squash(i.color)}`, i]))
  const sizesOfGroup = new Map<string, Map<string, (typeof m.sizes)[number]>>()
  const sizesByCode = new Map<string, typeof m.sizes>()
  for (const s of m.sizes) {
    const g = sizesOfGroup.get(s.sizeGroupId) ?? new Map()
    g.set(squash(s.code), s)
    if (!g.has(squash(s.label))) g.set(squash(s.label), s)
    sizesOfGroup.set(s.sizeGroupId, g)
    sizesByCode.set(squash(s.code), [...(sizesByCode.get(squash(s.code)) ?? []), s])
  }

  // Where stock with no Location goes: the store called Store; finished
  // garments, the finished goods store (as a challan starts from), else Store.
  const stores = m.warehouses.filter((w) => !w.departmentId)
  const mainStore =
    stores.find((w) => squash(w.name) === 'store' || squash(w.code) === 'store') ??
    stores.find((w) => squash(w.name) !== '' && STORE_WORDS.includes(squash(w.name))) ??
    (stores.length === 1 ? stores[0] : null)
  const fgStore = stores.find((w) => /finish/i.test(w.name)) ?? mainStore

  // Items made on import, each worked out once however many rows name it.
  type MasterItem = (typeof m.items)[number]
  type Unit = (typeof m.units)[number]
  const categories = opts.makeItems ? await loadCategories() : []
  type Category = (typeof categories)[number]
  const unitOf = (text: string) => {
    const want = unitWords(text)
    return m.units.find((u) => [...unitWords(u.symbol), ...unitWords(u.name ?? '')].some((w) => want.has(w))) ?? null
  }
  const pcsUnit = m.units.find((u) => squash(u.symbol) === 'pcs') ?? null
  /** A category named as the sheet names it: a subcategory, the one a new item goes under. */
  const subcategoryNamed = (text: string) => {
    const hits = categories.filter((c) => stem(c.name) === stem(text))
    return { subs: hits.filter((c) => c.parentId), mains: hits.filter((c) => !c.parentId) }
  }
  // The newest item in a category: a new item there is made like it (type, unit, HSN, GST).
  const likeCache = new Map<string, Promise<{ code: string; type: string; uomId: string; hsnCode: string | null; taxRateId: string | null } | null>>()
  const likeIn = (categoryId: string) => {
    if (!likeCache.has(categoryId)) {
      likeCache.set(
        categoryId,
        prisma.item.findFirst({ where: { categoryId, isActive: true }, orderBy: { createdAt: 'desc' }, select: { code: true, type: true, uomId: true, hsnCode: true, taxRateId: true } }),
      )
    }
    return likeCache.get(categoryId)!
  }
  const garmentCache = new Map<string, ReturnType<typeof garmentTemplate>>()
  const hsnIndex = opts.makeItems ? await loadHsnIndex(prisma) : new Map()
  const taxRates = opts.makeItems ? await prisma.taxRate.findMany({ where: { isActive: true }, select: { id: true, rate: true } }) : []
  /**
   * A new item's HSN code — typed for it on the review, else the sheet's,
   * else what it is made like (a style's other colours, its category) —
   * always one in the HSN list, whose GST it carries; a GST % on the sheet
   * only checked against it. With none anywhere it is still made, without an
   * HSN code (as Items & Products allows), and said so: never refused for it.
   */
  const taxOf = (key: string, raw: Raw, base: { hsnCode: string | null; from: string }, problems: string[]) => {
    const typed = (opts.hsn?.[key] ?? '').replace(/\s+/g, '')
    const sheetHsn = (raw.hsn ?? '').replace(/\s+/g, '')
    const hsnCode = typed || sheetHsn || (base.hsnCode ?? '').replace(/\s+/g, '')
    const from = typed ? 'the HSN code typed for it' : sheetHsn ? `the ${L('hsn')} column` : base.from
    if (!hsnCode) return { hsnCode: null, taxRateId: null, said: 'No HSN code yet: add it in Items & Products before it is bought or sold' }
    const hsn = findHsn(hsnIndex, hsnCode)
    if (!hsn) {
      problems.push(`HSN ${hsnCode} (from ${from}) is not in Masters → HSN / SAC Codes, so its GST is not known: add it there with its rate.`)
      return null
    }
    const rate = Number(hsn.gstRate)
    const gstText = (raw.gst ?? '').replace(/[%\s]/g, '')
    if (gstText) {
      const given = Number(gstText)
      if (Number.isNaN(given)) problems.push(`${L('gst')} "${raw.gst}" is not a rate.`)
      else if (Math.abs(given - rate) > 0.001) problems.push(`HSN ${hsnCode} carries GST ${rate}% in Masters → HSN / SAC Codes, not ${given}%.`)
    }
    return {
      hsnCode,
      taxRateId: taxRates.find((t) => Math.abs(Number(t.rate) - rate) < 0.001)?.id ?? null,
      said: `HSN ${hsnCode} · GST ${rate}% (from ${from})`,
    }
  }
  const madeNew = new Map<string, { item: MasterItem; spec: NewItem; row: number; said: NonNullable<OsRowPlan['newItem']> }>()
  /** The new item as the rest of the check sees an item: its category, unit and style. */
  const keep = (spec: NewItem, cat: Category, unit: Unit, style: (typeof m.styles)[number] | null, row: number, copiedFrom: string | null, tax: string) => {
    // A garment's new colour (a variant of the style's item, which carries its name) reads with its colour.
    const label = spec.variant ? `${spec.name} — ${spec.color}` : spec.name
    const item = {
      id: `${NEW}${spec.key}`, code: label, name: label, type: spec.type, color: spec.color, designNo: spec.designNo, styleId: spec.styleId, decimalPlaces: null,
      categoryId: spec.categoryId, packType: null, packQty: null,
      category: { name: cat.name, itemGroup: cat.itemGroup, isActive: true, parent: cat.parent },
      uom: { name: unit.name, symbol: unit.symbol, decimalPlaces: unit.decimalPlaces },
      style: style ? { code: style.code, name: style.name, sizeGroupId: style.sizeGroupId } : null,
    } as unknown as MasterItem
    const said = {
      key: spec.key,
      // A new fabric named with its design and colour, so two of one name read apart on the review; a garment's colour likewise.
      name: spec.variant ? label : shaded(spec),
      category: [cat.parent?.name, cat.name].filter(Boolean).join(' › '),
      unit: unit.symbol,
      type: cat.group ? ITEM_GROUP_LABEL[cat.group] : '',
      tax,
      hsn: spec.hsnCode,
      // A garment's new colour is named for its style: no other item is spelt like it.
      similar: spec.styleId ? [] : similarTo(spec.name, spec.categoryId),
      approved: opts.resolve?.[spec.key] === 'NEW',
      copiedFrom,
    }
    madeNew.set(spec.key, { item, spec, row, said })
    return { item, spec }
  }
  const rowWord = opts.rowWord ?? 'row'
  /** Items already there whose name looks like this one typed again: a spelling slip, not a new item. */
  const similarTo = (name: string, categoryId: string | null) =>
    m.items
      .filter((i) => looksLikeSameName(name, i.name))
      .sort((a, b) => (a.categoryId === categoryId ? 0 : 1) - (b.categoryId === categoryId ? 0 : 1))
      .slice(0, 5)
      .map((i) => ({ id: i.id, code: i.code, name: shaded(i) }))

  // A style's colours, as the parameter its item's variants go by (lib/variants), asked once a style.
  const styleParamCache = new Map<string, Promise<ParameterWithValues[]>>()
  const paramsOfStyle = (styleId: string) => {
    let p = styleParamCache.get(styleId)
    if (!p) styleParamCache.set(styleId, (p = styleColourParameters(prisma, styleId)))
    return p
  }

  /**
   * A finished garment not made yet in this colour: a variant of the style's
   * one item (9 Dec 2026, the owner: a finished good is the style, its colours
   * its variants) — the item there already, or one made first for a style with none.
   */
  const newGarment = async (style: (typeof m.styles)[number], colourText: string, raw: Raw, row: number, problems: string[]) => {
    const colour = style.colors.find((c) => squash(c) === squash(colourText))
    if (!colour) {
      problems.push(`${style.code} does not come in ${colourText}. Its colours: ${style.colors.join(', ') || 'none yet'} (Masters → Styles).`)
      return null
    }
    // The style's one item (no colour of its own). A style whose garments were made one item
    // per colour before colours were variants gets one made, as New Item does beside those old items.
    const styleItem = m.items.find((i) => i.styleId === style.id && !i.parentItemId && !i.color) ?? null
    const colourParam = (await paramsOfStyle(style.id)).find((p) => p.code === 'COLOUR')
    const value = colourParam?.values.find((v) => squash(v.name) === squash(colour))
    if (!colourParam || !value) {
      problems.push(`${colour} is not in Masters → Parameters → Colour: put ${style.code}'s colours right first (Masters → Styles).`)
      return null
    }
    const key = `style:${style.id}|${squash(colour)}`
    const seen = madeNew.get(key)
    if (seen) return seen
    // Its category: a finished-goods subcategory the row names, else the style's own.
    const named = (raw.category ?? '').trim() ? subcategoryNamed(raw.category!).subs.filter((c) => c.group === 'FINISHED_GOODS') : []
    const categoryId = named.length === 1 ? named[0].id : null
    const cacheKey = `${style.id}|${categoryId ?? ''}`
    if (!garmentCache.has(cacheKey)) garmentCache.set(cacheKey, garmentTemplate(style, categoryId))
    const t = await garmentCache.get(cacheKey)!
    if ('needCategory' in t) {
      const choose = t.categories.map((c) => c.name).join(', ')
      // Only the 19-column sheet has a category column to give it in.
      problems.push(
        !opts.kind
          ? `${style.code} has no finished item yet, so its category is not known: give its ${L('category')} for the new item (${choose}).`
          : `${style.code} has no finished item yet, so its category is not known: make its first colour on the Finished Goods screen or in Items & Products.`,
      )
      return null
    }
    const cat = categories.find((c) => c.id === t.template.categoryId)
    const unit = m.units.find((u) => u.id === t.template.uomId)
    if (!cat || !unit) {
      problems.push(`${style.code}'s finished items are filed under a category or unit that is switched off: put that right in Items & Products first.`)
      return null
    }
    // The style's item's name (its variants carry it), else the style's own for the item made first.
    const name = styleItem?.name ?? style.name
    const tax = taxOf(key, raw, { hsnCode: t.template.hsnCode, from: t.hsnFrom }, problems)
    if (!tax) return null
    const base = {
      name, type: 'FINISHED_GOOD' as const, categoryId: styleItem?.categoryId ?? cat.id, uomId: unit.id,
      hsnCode: tax.hsnCode, taxRateId: tax.taxRateId, standardRate: t.template.standardRate, styleId: style.id, designNo: null, description: null,
    }
    const spec: NewItem = {
      key,
      ...base,
      color: colour,
      variant: {
        parentId: styleItem?.id ?? null,
        parent: styleItem ? null : { key: `style:${style.id}`, ...base, color: null },
        parameterId: colourParam.id,
        valueId: value.id,
      },
    }
    return keep(spec, cat, unit, style, row, t.copiedFrom, tax.said)
  }

  /**
   * A new item's key: its name — and, for fabric, its design no. and colour,
   * for thread its colour: one item each (27 Nov 2026). From the row's own
   * category, so the review's decisions find it again.
   */
  const newKeyOf = (name: string, raw: Raw) => {
    const cat = (raw.category ?? '').trim() ? subcategoryNamed(raw.category!).subs[0] : undefined
    const fabric = isFabricCategory(cat)
    const designNo = fabric ? cleanDesignNo(raw.designNo) : null
    const colour = fabric || isThreadCategory(cat) ? cleanColour(raw.colour) : null
    return [`name:${low(name)}`, designNo && `d:${low(designNo)}`, colour && `c:${low(colour)}`].filter(Boolean).join('|')
  }

  /** Any other item not in Items & Products yet: made from its name, category and unit. */
  const newNamed = async (name: string, raw: Raw, row: number, problems: string[]) => {
    const key = newKeyOf(name, raw)
    const catText = (raw.category ?? '').trim()
    const seen = madeNew.get(key)
    if (seen) {
      if (catText && !subcategoryNamed(catText).subs.some((c) => c.id === seen.spec.categoryId)) {
        problems.push(`"${name}" is made new on ${rowWord} ${seen.row} under ${seen.said.category}; here it says ${catText}.`)
      }
      return seen
    }
    if (!catText) {
      problems.push(`"${name}" is not in Items & Products yet. To make it on import, give its ${L('category')} (Fabric, Thread, Buttons…).`)
      return null
    }
    const { subs, mains } = subcategoryNamed(catText)
    if (subs.length > 1) {
      problems.push(`"${catText}" is the name of ${subs.length} subcategories (${subs.map((c) => `${c.parent?.name} › ${c.name}`).join(', ')}): rename one in Masters → Item Categories.`)
      return null
    }
    if (!subs.length) {
      const main = mains[0]
      const under = main ? categories.filter((c) => c.parentId && c.group === main.group).map((c) => c.name) : []
      problems.push(
        main
          ? `${main.name} is a main category: give the subcategory the new item "${name}" goes under (${under.slice(0, 8).join(', ')}${under.length > 8 ? '…' : ''}).`
          : `No item category "${catText}" in Masters → Item Categories, to make "${name}" under.`,
      )
      return null
    }
    const cat = subs[0]
    if (cat.group === 'FINISHED_GOODS') {
      problems.push(`A new finished item is made from its ${L('style')} and ${L('colour')}, like the style's other colours: give both.`)
      return null
    }
    // As Masters → Items has it: fabric keeps its design no. and colour, thread its colour, nothing else either.
    const fabric = isFabricCategory(cat)
    const thread = !fabric && isThreadCategory(cat)
    const designNo = cleanDesignNo(raw.designNo)
    if (designNo && !fabric) {
      problems.push(`${L('designNo')} is for fabric, and "${name}" goes under ${cat.name}. Clear it, or give a Fabric category.`)
      return null
    }
    if (cat.group !== 'RAW_MATERIALS' && cat.group !== 'SEMI_FINISHED' && cat.group !== 'FIXED_ASSETS') {
      problems.push(`${cat.name} is ${cat.group === 'EXPENSES' ? 'an expense head' : 'not under Raw Materials, Semi-Finished Goods, Finished Goods or Fixed Assets'}, not stock.`)
      return null
    }
    const like = await likeIn(cat.id)
    const uomText = (raw.uom ?? '').trim()
    const unit = uomText ? unitOf(uomText) : ((like && m.units.find((u) => u.id === like.uomId)) ?? pcsUnit)
    if (!unit) {
      problems.push(uomText ? `No unit "${uomText}" in Masters → Units.` : `Give the ${L('uom')} the new item "${name}" is counted in.`)
      return null
    }
    const type = (
      like && typeFitsGroup(like.type, cat.group) ? like.type : cat.group === 'SEMI_FINISHED' ? 'SEMI_FINISHED' : cat.group === 'FIXED_ASSETS' ? 'FIXED_ASSET' : 'RAW_MATERIAL'
    ) as NewItem['type']
    const tax = taxOf(key, raw, { hsnCode: cat.hsnCode, from: `the category ${cat.name}` }, problems)
    if (!tax) return null
    const spec: NewItem = {
      key, name: name.slice(0, 200), type, categoryId: cat.id, uomId: unit.id, hsnCode: tax.hsnCode, taxRateId: tax.taxRateId,
      standardRate: null, styleId: null,
      // Any other item's colour stays on its opening line only.
      color: fabric || thread ? cleanColour(raw.colour) : null,
      designNo: fabric ? designNo : null,
      description: (raw.fabric ?? '').trim() || null,
    }
    return keep(spec, cat, unit, null, row, like?.code ?? null, tax.said)
  }

  // The end of today in India: a sheet dated today is never "later than
  // today", whatever the hour (a day is read as noon, India time).
  const india = new Date(Date.now() + 330 * 60 * 1000)
  const endOfToday = Date.UTC(india.getUTCFullYear(), india.getUTCMonth(), india.getUTCDate() + 1) - 330 * 60 * 1000

  const out: Resolved[] = []
  for (const { row, raw, pack: packGiven } of rows) {
    const problems: string[] = []
    const plan: OsRowPlan = {
      row, skipped: false, problems, group: null, stage: null, process: (raw.process ?? '').trim() || 'Store', location: (raw.location ?? '').trim(),
      newFloor: false, item: null, newItem: null, size: (raw.size ?? '').trim() || null, order: (raw.order ?? '').trim() || null,
      lot: (raw.lot ?? '').trim() || null, bundle: (raw.bundle ?? '').trim() || null, qty: null, unit: null,
      rate: null, value: null, status: STATUS_LABEL.OK, packing: null, stickers: 0,
    }
    if (Object.values(raw).every((v) => !(v ?? '').trim())) {
      plan.skipped = true
      out.push({ plan })
      continue
    }
    // The template's example, typed over in part: its other cells are still the example's.
    if ((raw.remarks ?? '').trim() === EXAMPLE_REMARK) {
      problems.push(`This ${opts.rowWord ?? 'row'} still has the example row's cells (its Remarks says "Example row"): delete the row, or clear every cell that is not your stock.`)
    }

    // Opening Date.
    const date = parseDay(raw.date)
    if (date === null) problems.push(`${L('date')} is empty.`)
    else if (date === 'bad') problems.push(`${L('date')} "${raw.date}" is not a date: write it as 31-03-2026.`)
    else if (date.getTime() >= endOfToday) problems.push(`${L('date')} ${dmy(date)} is later than today.`)

    // Process: a store, finished goods in a store, or one of the processes.
    const procText = squash(raw.process)
    let kind: 'STORE' | 'FG' | 'PROCESS' | null = null
    let process: (typeof m.departments)[number] | null = null
    if (STORE_WORDS.includes(procText)) kind = 'STORE'
    else if (FG_WORDS.includes(procText)) {
      kind = 'FG'
      plan.process = 'Finished Goods'
    } else {
      const d = processByName.get(procText)
      if (!d) problems.push(`Process "${raw.process}" is not one: Store, Finished Goods, or a process in Routing Masters.`)
      else if (!d.operations.length) problems.push(`${d.name} is a department, not a process. Use Store for stock in a store, or a process such as Cutting.`)
      else {
        kind = 'PROCESS'
        process = d
        plan.process = d.name
      }
    }
    // Semi-finished pieces are at a process; the Department column, if given, is that process.
    if (opts.kind === 'SFG' && kind && kind !== 'PROCESS') problems.push(`Semi-finished pieces are at a process: give the ${L('process')} (Cutting, Stitching…).`)
    if ((raw.department ?? '').trim() && process && ![squash(process.name), squash(process.code)].includes(squash(raw.department))) {
      problems.push(`${L('department')} "${raw.department}" is not where ${process.name} is done: leave it empty or give ${process.name}.`)
    }

    // Department / Location: where it lies.
    let warehouseId: string | null = null
    let floorOf: string | null = null
    let needsStore = false
    // A department named as the place: only a fixed asset may be installed there.
    // floor: the process floor's own name was given, not the department's.
    let atDepartment: { id: string; name: string; floor?: string } | null = null
    const locText = squash(raw.location)
    if (kind === 'PROCESS' && process) {
      const floor = floorByProcess.get(process.id)
      const isFloor =
        !locText ||
        locText === squash(process.name) ||
        locText === squash(process.code) ||
        locText === squash(`${process.name} floor`) ||
        (floor && (locText === squash(floor.name) || locText === squash(floor.code)))
      if (isFloor) {
        if (floor) {
          warehouseId = floor.id
          plan.location = floor.name
        } else {
          floorOf = process.id
          plan.location = `${process.name} Floor`
          plan.newFloor = true
        }
      } else {
        const w = warehouseByName.get(locText)
        if (w && w.departmentId && w.departmentId !== process.id) {
          problems.push(`${w.name} is ${departmentById.get(w.departmentId)?.name ?? 'another process'}'s floor, not ${process.name}'s. Leave ${L('location')} empty for ${process.name}'s own floor.`)
        } else if (w) {
          warehouseId = w.id
          plan.location = w.name
        } else {
          problems.push(`No location named "${raw.location}". Leave it empty for ${process.name}'s own floor, or add the location in Masters → Warehouses.`)
        }
      }
    } else if (kind) {
      // Empty: the store called Store, or the finished goods store — chosen once the item is known.
      if (!locText) needsStore = true
      else {
        const w = warehouseByName.get(locText)
        const d = w ? undefined : processByName.get(locText)
        if (w && w.departmentId) {
          const dept = departmentById.get(w.departmentId)
          atDepartment = { id: w.departmentId, name: dept?.name ?? w.name, floor: w.name }
        } else if (w) {
          warehouseId = w.id
          plan.location = w.name
        } else if (d) atDepartment = { id: d.id, name: d.name }
        else if (opts.kind === 'FA') problems.push(`No store or department named "${raw.location}". Use one in Masters → Warehouses or Departments.`)
        else problems.push(`No store named "${raw.location}". Use one in Masters → Warehouses.`)
      }
    }

    // The item: by code, else a finished garment by style and colour, else by
    // name — and, on a sheet, one not in Items & Products yet is made on import.
    let item: MasterItem | null = null
    let newItem: NewItem | null = null
    const styleText = (raw.style ?? '').trim()
    const style = styleText ? (styleByKey.get(squash(styleText)) ?? null) : null
    if (styleText && !style) problems.push(`No style "${styleText}" in Masters → Styles.`)
    const colourText = (raw.colour ?? '').trim()
    const nameText = (raw.description ?? '').trim()
    // A fabric's design no. (27 Nov 2026), exactly as typed: with the name and
    // colour it is the item, as Masters → Items keeps one per design and colour.
    const designText = cleanDesignNo(raw.designNo)
    if ((raw.code ?? '').trim()) {
      item = itemByCode.get(low(raw.code)) ?? null
      if (!item) {
        problems.push(
          opts.makeItems
            ? `No item with code ${raw.code} in Items & Products. The ERP gives items their own codes: leave ${L('code')} empty and the item is found by its ${style ? `${L('style')} and ${L('colour')}` : L('description')}, or made new.`
            : `No item with code ${raw.code} in Items & Products.`,
        )
      } else if (designText && item.designNo && !sameShade(item.designNo, designText)) {
        problems.push(`${item.code} is design ${item.designNo}, not ${designText}.`)
      }
    } else {
      const garment = style && colourText ? (fgByStyleColour.get(`${style.id}|${squash(colourText)}`) ?? null) : null
      const named = nameText ? (itemsByName.get(low(nameText)) ?? []) : []
      // A name of an item with colour and size variants: the Size column is a variant's size
      // (Parameter Master), never a garment size run, which goes with a style.
      const variantSize = named.some((i) => i.parentItemId || parentIds.has(i.id)) ? (raw.size ?? '').trim() : ''
      /*
       * Several items may share a name, one per design and colour (fabric) or
       * colour (thread). A Design No. says which; a Colour alone picks between
       * several of a name, or — against a fabric or thread of another colour —
       * makes the row a new item. Without either, the name finds it as before.
       */
      const fits = (i: MasterItem) =>
        !i.styleId && (!designText || sameShade(i.designNo, designText)) && (!colourText || sameShade(i.color, colourText)) && (!variantSize || sameShade(i.size, variantSize))
      const otherColour = (i: MasterItem) =>
        !i.styleId && !!i.color && !sameShade(i.color, colourText) && (isFabricCategory(i.category) || isThreadCategory(i.category))
      const pool =
        designText || variantSize || (colourText && named.length > 1) ? named.filter(fits) : colourText && named.length === 1 && otherColour(named[0]) ? [] : named
      // A name that is an item with colour and size variants (lib/variants): its colour and size say which variant.
      const parentNamed = named.find((i) => parentIds.has(i.id))
      if (garment) item = garment
      else if (parentNamed && pool.filter((i) => !parentIds.has(i.id)).length !== 1) {
        // Several variants still fit (1 Dec 2026): what was given leaves a colour or a size open,
        // so the row says which is missing and what it may be, not that there is no such variant.
        const left = pool.filter((i) => !parentIds.has(i.id))
        const given = [colourText, variantSize].filter(Boolean).join(' ')
        const open = (of: (i: MasterItem) => string | null) =>
          [...new Set(left.map(of).filter((v): v is string => !!v))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
        const colours = colourText ? [] : open((i) => i.color)
        const sizes = variantSize ? [] : open((i) => i.size)
        const missing = [colours.length > 1 && { box: L('colour'), list: `${colours.length} colours (${colours.join(', ')})` }, sizes.length > 1 && { box: L('size'), list: `${sizes.length} sizes (${sizes.join(', ')})` }].filter(
          (x): x is { box: string; list: string } => !!x,
        )
        problems.push(
          !given
            ? `${parentNamed.code} "${nameText}" comes in colours and sizes: give its ${L('colour')} and ${L('size')}, or the variant's ${L('code')}.`
            : left.length > 1 && missing.length
              ? `${parentNamed.code} "${nameText}" in ${given} comes in ${missing.map((x) => x.list).join(' and ')}: give its ${missing.map((x) => x.box).join(' and ')} too, or the variant's ${L('code')}.`
              : left.length > 1
                ? `${parentNamed.code} "${nameText}" has ${left.length} variants in ${given} (${left.map((i) => i.code).join(', ')}): give the variant's ${L('code')}.`
                : `${parentNamed.code} "${nameText}" has no variant in ${given}: make it in its Variants window (Items & Products), or give the variant's ${L('code')}.`,
        )
      } else if (parentNamed) item = pool.find((i) => !parentIds.has(i.id)) ?? null
      else if (pool.length === 1) item = pool[0]
      else if (pool.length > 1) problems.push(`"${nameText}" is the name of ${pool.length} items${designText || colourText ? ' in that design and colour' : ''}: give the Item Code.`)
      else if (named.length > 1 && !designText) problems.push(`"${nameText}" is the name of ${named.length} items: give the Item Code.`)
      else if (!nameText && !(style && colourText)) {
        if (!(styleText && !style)) {
          problems.push(
            style
              ? `${L('colour')} is empty: ${style.code} and its colour find the item.`
              : opts.kind === 'FG' || opts.kind === 'SFG'
                ? `Give the ${L('style')} and ${L('colour')}.`
                : `${L('description')} is empty: give the item's name (or its ${L('code')}).`,
          )
        }
      } else if (!opts.makeItems) {
        problems.push(
          style && colourText
            ? `No finished item for ${style.code} in ${colourText}. Add it in Items & Products, or give its Item Code.`
            : named.length
              ? `No item named "${nameText}" in that design and colour: give the Item Code.`
              : `No item named "${nameText}": give the Item Code.`,
        )
      } else {
        // Made new: a garment from its style and colour — unless the row names
        // something else (raw material by its category, in a store).
        const catGroup = (raw.category ?? '').trim() ? (subcategoryNamed(raw.category!).subs[0]?.group ?? subcategoryNamed(raw.category!).mains[0]?.group ?? null) : null
        const asGarment =
          Boolean(style && colourText) &&
          (!nameText || opts.kind === 'FG' || opts.kind === 'SFG' || kind === 'FG' || catGroup === 'FINISHED_GOODS' || (kind === 'PROCESS' && catGroup !== 'RAW_MATERIALS'))
        const key = newKeyOf(nameText, raw)
        const chosen = !asGarment ? opts.resolve?.[key] : undefined
        if (chosen && chosen !== 'NEW') {
          // Matched on the review to an item already there: that item, as if its code were given.
          item = m.items.find((i) => i.id === chosen) ?? null
          if (!item) problems.push(`The item chosen for "${nameText}" is no longer in Items & Products: choose again.`)
          else plan.matched = { key, name: shaded({ name: nameText, designNo: designText, color: colourText || null }), similar: similarTo(nameText, item.categoryId) }
        } else {
          const made = asGarment ? await newGarment(style!, colourText, raw, row, problems) : await newNamed(nameText, raw, row, problems)
          if (made) {
            item = made.item
            newItem = made.spec
            plan.newItem = madeNew.get(made.spec.key)!.said
          }
        }
      }
    }
    if (opts.kind === 'SFG' && !style && !item?.styleId) problems.push(`Give the ${L('style')}: semi-finished pieces are entered style by style.`)
    if (item && parentIds.has(item.id)) {
      problems.push(`${item.code} comes in colours and sizes and holds no stock itself: give the variant's ${L('code')}, or its ${L('colour')} and ${L('size')}.`)
      item = null
    }

    let sizeId: string | null = null
    // Given in another of the item's units: its quantity and rate are converted into the item's own.
    let entered: OtherUnit | null = null
    // A style's garment at a process: its pieces go onto the Production Floor (spec §6).
    let floorRow = false
    if (item) {
      // Named with a fabric's design and colour, so the check shows which of a name it found.
      plan.item = { code: newItem ? '' : item.code, name: shaded(item) }
      if (designText && !isFabricCategory(item.category)) {
        problems.push(`${L('designNo')} is for fabric, and ${newItem ? `"${item.name}"` : item.code} is ${item.category?.name ?? 'not fabric'}. Clear it.`)
      }
      const group = groupOfType(item.type)
      plan.group = group
      plan.stage = kind === 'PROCESS' && group !== 'RAW_MATERIALS' ? 'SEMI_FINISHED' : group
      plan.unit = item.uom?.symbol ?? null

      // Unit (1 Dec 2026): the item's own, or one of its other units — its "Bought in" list, a
      // variant's else its parent's — found here, so the quantity and rate are in its own unit
      // before anything else is checked: 50 kg at 1 kg = 4.2 mtr is 210 mtr, ₹420 a kg ₹100 a mtr.
      if ((raw.uom ?? '').trim() && item.uom) {
        const said = unitWords(raw.uom!)
        const fits = (u: { symbol: string; name?: string | null }) => [...unitWords(u.symbol), ...unitWords(u.name ?? '')].some((w) => said.has(w))
        if (!fits(item.uom)) {
          const others = newItem ? [] : await otherUnits(item.id)
          entered = others.find(fits) ?? null
          if (!entered) {
            const may = [item.uom.symbol, ...others.map((u) => `${u.symbol} (1 ${u.symbol} = ${round3(u.factor)} ${item!.uom!.symbol})`)]
            problems.push(`${item.code} is counted in ${item.uom.symbol}, not ${raw.uom}. Give the quantity in ${may.length > 1 ? `${may.slice(0, -1).join(', ')} or ${may[may.length - 1]}` : may[0]}.`)
          }
        }
      }
      if (!item.category?.isActive) problems.push(`${item.code} is filed under ${item.category?.name}, which is switched off.`)

      // Finished Goods rows hold finished goods; each kind holds its own.
      if (kind === 'FG' && group !== 'FINISHED_GOODS') problems.push(`A Finished Goods row, but ${item.code} is ${ITEM_GROUP_LABEL[group].toLowerCase()}.`)
      if (opts.kind === 'RM' && group !== 'RAW_MATERIALS') {
        problems.push(`${item.code} is ${ITEM_GROUP_LABEL[group].toLowerCase()}, not a raw material: enter it under ${ITEM_GROUP_LABEL[group] === 'Semi-Finished Goods' ? 'Semi Finished Goods' : ITEM_GROUP_LABEL[group]}.`)
      }
      if (opts.kind === 'SFG' && group === 'RAW_MATERIALS') problems.push(`${item.code} is a raw material: enter it under Raw Materials.`)
      if (opts.kind === 'FA' && group !== 'FIXED_ASSETS') problems.push(`${item.code} is ${ITEM_GROUP_LABEL[group].toLowerCase()}, not a fixed asset.`)
      if (opts.kind !== 'FA' && opts.kind && group === 'FIXED_ASSETS') problems.push(`${item.code} is a fixed asset: enter it under Fixed Assets.`)
      if (kind === 'PROCESS' && group === 'FIXED_ASSETS') problems.push(`${item.code} is a fixed asset, not work in progress: give the department it is at as its Location, with Process Store.`)

      // A garment at a process: on its style's route. A style's garment (semi-finished or finished)
      // goes onto the Production Floor at that stage, on the order its reference names or one the
      // opening makes (spec §6, asked after every row is checked); anything else stays stock at the
      // process's floor, and not for an order whose pieces are already on the Production Floor.
      const routeStyle = item.styleId ? styleById.get(item.styleId) : style
      floorRow = kind === 'PROCESS' && !!process && !!item.styleId && (group === 'SEMI_FINISHED' || group === 'FINISHED_GOODS')
      if (kind === 'PROCESS' && process && group !== 'RAW_MATERIALS') {
        if (routeStyle) {
          const route = routeOf(routeStyle.id)
          if (!route) problems.push(`${routeStyle.code} has no route yet, so where its pieces can be is not known. Set one in Masters → Routings, then enter its semi-finished stock.`)
          else if (!route.some((d) => d.id === process!.id)) problems.push(`${process.name} is not on ${routeStyle.code}'s route (${route.map((d) => d.name).join(' → ')}).`)
        }
        const mo = !floorRow && plan.order ? onFloor.get(squash(plan.order)) : undefined
        if (mo) problems.push(`${plan.order} is already on the Production Floor (${mo}): its pieces are counted there, not as opening stock.`)
      }

      // Category, as the sheet says it.
      const cat = stem(raw.category)
      if (cat) {
        const names = [item.category?.name, item.category?.parent?.name, ITEM_GROUP_LABEL[(item.category?.parent?.itemGroup ?? item.category?.itemGroup ?? 'RAW_MATERIALS') as ItemGroup]].map(stem)
        if (!names.includes(cat) && !(kind === 'PROCESS' && WIP_CATEGORY_WORDS.includes(cat))) {
          problems.push(`${item.code} is filed under ${[item.category?.parent?.name, item.category?.name].filter(Boolean).join(' › ')}, not "${raw.category}".`)
        }
      }

      // A finished garment's style and colour must be its own.
      if (item.styleId && item.style) {
        if (style && style.id !== item.styleId) problems.push(`${item.code} is style ${item.style.code}, not ${raw.style}.`)
        if ((raw.colour ?? '').trim() && item.color && squash(raw.colour) !== squash(item.color)) problems.push(`${item.code} is ${item.color}, not ${raw.colour}.`)
      }

      // Any other item's colour (1 Dec 2026), found by its code or its name: the row's Colour
      // must be its own. With none of its own, a raw material or fixed asset carries a colour on
      // its line only where its category is kept by colour — fabric, thread, or a category with
      // Colour in the Parameter Master; a variant's colour is its own, or it has none.
      const colourGiven = (raw.colour ?? '').trim()
      if (colourGiven && !item.styleId) {
        const what = newItem ? `"${item.name}"` : item.code
        if (item.color) {
          if (!sameShade(item.color, colourGiven)) problems.push(`${what} is ${item.color}, not ${colourGiven}.`)
        } else if (item.parentItemId) {
          problems.push(`${what} is a variant with no colour. Leave ${L('colour')} empty.`)
        } else if (
          (group === 'RAW_MATERIALS' || group === 'FIXED_ASSETS') &&
          !isFabricCategory(item.category) &&
          !isThreadCategory(item.category) &&
          !(await keptByColour(item.categoryId))
        ) {
          problems.push(
            `${what} is ${group === 'FIXED_ASSETS' ? 'a fixed asset' : `filed under ${item.category?.name ?? 'its category'}`}, which is kept without colours. Leave ${L('colour')} empty, or put it in ${L('remarks')}.`,
          )
        }
      }

      // Size: garments and parts by size; raw materials have none — a variant's, or an item's own, is checked.
      const sizeText = squash(raw.size)
      const run = item.style?.sizeGroupId ?? (style?.sizeGroupId ?? null)
      if (group === 'RAW_MATERIALS' || group === 'FIXED_ASSETS') {
        if (sizeText && (item.parentItemId || item.size)) {
          if (!sameShade(item.size, raw.size ?? '')) problems.push(`${item.code} is size ${item.size ?? 'none'}, not ${raw.size}.`)
        } else if (sizeText) problems.push(`${item.code} is ${group === 'FIXED_ASSETS' ? 'a fixed asset' : 'a raw material'}, which is kept without sizes. Leave Size empty, or put it in Remarks.`)
      } else if (sizeText) {
        if (run) {
          const s = sizesOfGroup.get(run)?.get(sizeText)
          if (s) {
            sizeId = s.id
            plan.size = s.code
          } else problems.push(`Size ${raw.size} is not in the size run of ${item.style?.code ?? style?.code}.`)
        } else {
          const candidates = sizesByCode.get(sizeText) ?? []
          if (candidates.length === 1) {
            sizeId = candidates[0].id
            plan.size = candidates[0].code
          } else if (candidates.length > 1) problems.push(`Size ${raw.size} is in ${candidates.length} size runs: give the Style / Article No. to say which.`)
          else problems.push(`No size ${raw.size} in any size run.`)
        }
      } else if (group === 'FINISHED_GOODS' && item.style?.sizeGroupId) {
        problems.push(`${item.code} comes in sizes: give the Size.`)
      } else if (floorRow) {
        problems.push(`Give the ${L('size')}: pieces on the production floor are kept size by size.`)
      }

      // Quantity, in the places the item allows: in its own unit, as given or converted.
      const typed = parseNum(raw.qty)
      const qty = entered && typed !== null && !Number.isNaN(typed) ? toStock(typed, entered) : typed
      if (qty === null) problems.push(`${L('qty')} is empty.`)
      else if (Number.isNaN(qty)) problems.push(`${L('qty')} "${raw.qty}" is not a number.`)
      else if (!(qty > 0)) problems.push(`${L('qty')} has to be more than nought.`)
      else {
        plan.qty = round3(qty)
        const places = qtyPlaces(item)
        if (entered) {
          const own = item.uom?.symbol ?? ''
          plan.entered = `${typed} ${entered.symbol} (1 ${entered.symbol} = ${round3(entered.factor)} ${own})`
          // 2.5 boxes is no quantity, nor is 3 kg of buttons at 1 kg = 2.5 pcs (7.5 pcs).
          if (!fitsPlaces(typed!, entered.places)) problems.push(`${L('qty')} ${typed} ${entered.symbol}: ${placesMessage(entered.places)}`)
          else if (!fitsPlaces(qty, places)) problems.push(`${L('qty')} ${typed} ${entered.symbol} is ${round3(qty)} ${own}: ${placesMessage(places)}`)
        } else if (!fitsPlaces(qty, places)) problems.push(`${L('qty')} ${qty}: ${placesMessage(places)}`)
      }
    } else {
      const qty = parseNum(raw.qty)
      if (qty !== null && !Number.isNaN(qty)) plan.qty = round3(qty)
    }

    // Rate and value: optional — with neither, the stock comes in valued at
    // nought, to be valued later; given both, they must agree. A rate per
    // another of the item's units is a rate per its own: ₹420 a kg at
    // 1 kg = 4.2 mtr is ₹100 a mtr.
    const typedRate = parseNum(raw.rate)
    const rate = entered && typedRate !== null && !Number.isNaN(typedRate) ? stockRateOf(typedRate, entered.factor) : typedRate
    const value = parseNum(raw.value)
    if (rate !== null && (Number.isNaN(rate) || rate < 0)) problems.push(`${L('rate')} "${raw.rate}" is not a rate.`)
    if (value !== null && (Number.isNaN(value) || value < 0)) problems.push(`${L('value')} "${raw.value}" is not an amount.`)
    if (plan.qty && plan.qty > 0) {
      if (rate !== null && !Number.isNaN(rate) && rate >= 0) {
        plan.rate = round2(rate)
        plan.value = round2(plan.qty * rate)
        if (value !== null && !Number.isNaN(value) && Math.abs(plan.qty * rate - value) > Math.max(1, value * 0.005)) {
          problems.push(`${plan.qty} × ₹${rate} is ₹${round2(plan.qty * rate)}, but ${L('value')} says ₹${value}.`)
        }
      } else if (value !== null && !Number.isNaN(value) && value >= 0) {
        plan.rate = round2(value / plan.qty)
        plan.value = round2(value)
      } else if (rate === null && value === null) {
        plan.rate = 0
        plan.value = 0
      }
      if (plan.rate === 0) plan.valuationPending = true
    }

    // Stock Status.
    const statusText = squash(raw.status)
    const status = (Object.keys(STATUS_WORDS) as OsStatus[]).find((s) => STATUS_WORDS[s].includes(statusText)) ?? null
    if (!status) problems.push(`${L('status')} "${raw.status}" is not one of: OK, Hold, Rejected, B-Grade.`)
    else {
      plan.status = STATUS_LABEL[status]
      if (status === 'B_GRADE' && (plan.group === 'RAW_MATERIALS' || plan.group === 'FIXED_ASSETS')) problems.push('B-Grade is for semi-finished and finished goods only.')
    }

    // Brand (multi-brand phase 5): one of our own, the stock earmarked for it; empty is central.
    let brandId: string | null = null
    const brandText = squash(raw.brand)
    if (brandText) {
      const b = m.brands.find((x) => squash(x.name) === brandText || (x.code && squash(x.code) === brandText))
      if (!b) problems.push(`${L('brand')} "${(raw.brand ?? '').trim()}" is not one of our brands: pick one from Masters → In House Brands, or leave it empty for central stock.`)
      else if (b.type === 'CUSTOM') problems.push(`${b.name} is a customer’s brand: stock is assigned only to our own brands. Leave ${L('brand')} empty for central stock.`)
      else if (plan.group === 'FIXED_ASSETS') problems.push(`A fixed asset is not a brand’s stock: leave ${L('brand')} empty.`)
      else {
        brandId = b.id
        plan.brand = b.name
      }
    }

    // Whose it is (1 Dec 2026): empty is our own stock; a customer's material comes in at
    // nought, never valued, never a brand's, its balance kept apart from ours.
    let ownerCustomerId: string | null = null
    const customerText = (raw.customer ?? '').trim()
    if (customerText) {
      const c = m.customers.find((x) => x.id === customerText || squash(x.name) === squash(customerText) || squash(x.code) === squash(customerText))
      if (!c) problems.push(`${L('customer')} "${customerText}" is not in Masters → Customers (or is switched off).`)
      else if (plan.group === 'FIXED_ASSETS' || opts.kind === 'FA') problems.push(`A fixed asset is ours: leave ${L('customer')} empty.`)
      else if (brandId) problems.push(`${c.name}'s material is never a brand's stock: leave ${L('brand')} empty.`)
      else if ((rate !== null && !Number.isNaN(rate) && rate > 0) || (value !== null && !Number.isNaN(value) && value > 0)) {
        problems.push(`${c.name}'s material is not ours to value: leave ${L('rate')} empty. It comes in at nought.`)
      } else {
        ownerCustomerId = c.id
        plan.customer = c.name
        plan.rate = plan.qty !== null ? 0 : plan.rate
        plan.value = plan.qty !== null ? 0 : plan.value
        plan.valuationPending = false
      }
    }

    // Its stickers: raw materials of a category labelled by package, kept without sizes.
    let pack: PackPlan | null = null
    const packInput = packGiven ?? packFromRow(raw, problems, L)
    if (item && plan.qty && plan.qty > 0 && !sizeId && status !== 'B_GRADE') {
      const defaults = stickerDefaultsFrom(item, ruleOf(item.categoryId))
      if (defaults.tracked) {
        pack = planPacks(
          packInput,
          { qty: plan.qty, unit: item.uom?.symbol ?? '', places: qtyPlaces(item), packType: defaults.packType, perPack: defaults.perPack, bundle: plan.bundle, L },
          problems,
        )
        plan.packing = pack.said
        // A fixed asset: one asset tag each.
        if (plan.group === 'FIXED_ASSETS' && !pack.later) plan.packing = `${pack.qtys.length} asset ${pack.qtys.length === 1 ? 'tag' : 'tags'}${pack.refs.some(Boolean) ? ', each with its serial number' : ''}`
        // Stickers to print: a package keeping its own barcode needs none.
        plan.stickers = pack.qtys.length - (pack.barcode ? 1 : 0)
        plan.pack = { type: pack.packType, qtys: pack.qtys, later: pack.later, count: pack.count, barcode: pack.barcode }
        // A lot's own barcode, not one of the ERP's sticker numbers (checked against other packages after the repeats).
        if (pack.barcode && /^PK-\d+$/i.test(pack.barcode)) problems.push(`${L('bundle')} ${pack.barcode} is an ERP sticker number, not the lot's own barcode.`)
      } else if (packInput) problems.push(`${item.code} is filed under ${item.category?.name}, which is not labelled by package: leave its package columns empty.`)
    }

    if (atDepartment) {
      if (plan.group !== 'FIXED_ASSETS') {
        problems.push(
          atDepartment.floor
            ? `${atDepartment.floor} is a process's floor, not a store. Pieces still at a process are semi-finished goods; give the store the stock is in.`
            : `${atDepartment.name} is a department: only a fixed asset is kept at a department. Give the store the stock is in${plan.group === 'SEMI_FINISHED' || plan.group === 'FINISHED_GOODS' ? ', or the process for pieces still being made' : ''}.`,
        )
      } else {
        const floor = floorByProcess.get(atDepartment.id)
        if (floor) {
          warehouseId = floor.id
          plan.location = floor.name
        } else {
          floorOf = atDepartment.id
          plan.location = `${atDepartment.name} Floor`
          plan.newFloor = true
        }
      }
    }

    // No Location: the store called Store; finished garments, the finished goods store.
    if (needsStore) {
      const w = kind === 'FG' || plan.group === 'FINISHED_GOODS' ? fgStore : mainStore
      if (w) {
        warehouseId = w.id
        plan.location = w.name
      } else problems.push(`${L('location')} is empty, and there is no store called Store to put it in: name the store it is in.`)
    }

    // On the floor, the pieces are at the stage: the line is kept at the process's own floor, whatever
    // store was named. A job worker's store is told to the floor check, which refuses pieces at a unit.
    let unitWarehouseId: string | null = null
    if (floorRow && process && (warehouseId || floorOf)) {
      const named = warehouseId ? m.warehouses.find((w) => w.id === warehouseId) : undefined
      if (named && (named.kind === 'JOB_WORK' || named.jobWorkerId)) unitWarehouseId = named.id
      else if (named?.departmentId !== process.id) {
        const floor = floorByProcess.get(process.id)
        warehouseId = floor?.id ?? null
        floorOf = floor ? null : process.id
        plan.location = floor?.name ?? `${process.name} Floor`
        plan.newFloor = !floor
      }
    }

    const ready =
      !problems.length && item && date instanceof Date && status && plan.qty !== null && plan.rate !== null && (warehouseId || floorOf)
        ? ({
            date,
            departmentId: process?.id ?? null,
            warehouseId,
            floorOf,
            itemId: item.id,
            categoryId: item.categoryId,
            sizeId,
            grade: STATUS_GRADE[status],
            status,
            qty: plan.qty,
            rate: plan.rate,
            value: plan.value ?? round2(plan.qty * plan.rate),
            orderNo: plan.order,
            lotNo: plan.lot,
            bundleNo: plan.bundle,
            brandId,
            ownerCustomerId,
            enteredAs: plan.entered ?? null,
            sticker: false,
            pack,
            newItem,
            styleId: item.styleId ?? null,
            colour: colourText || item.color || null,
            onFloor: floorRow,
            unitWarehouseId,
            raw,
          } satisfies Ready)
        : undefined
    out.push({ plan, ready })
  }

  await checkDuplicates(out, opts.rowWord ?? 'row', L('bundle'))
  await planFloor(out)
  return out
}

/**
 * A row going onto the floor, as the floor service takes it. Checking, a
 * new colour made on import is not asked for yet: it is made on saving,
 * before the pieces are placed, and placing asks for it then.
 */
function floorRowOf(r: Resolved, checking: boolean): OpeningFloorRow {
  const d = r.ready!
  return {
    key: String(r.plan.row),
    rowNo: r.plan.row,
    styleId: d.styleId!,
    colour: d.colour ?? '',
    itemId: d.itemId,
    sizeId: d.sizeId!,
    qty: d.qty,
    departmentId: d.departmentId!,
    unitWarehouseId: d.unitWarehouseId,
    status: d.status,
    orderRef: d.orderNo,
    brandId: d.brandId,
    ownerCustomerId: d.ownerCustomerId,
    ownership: d.ownerCustomerId ? 'CUSTOMER' : 'OWNED',
    bundleRef: d.bundleNo,
    openingDate: d.date,
    itemMadeOnSave: checking && Boolean(d.newItem),
  }
}

/**
 * Where each garment row at a process goes on the floor — its "Goes to" —
 * or why it cannot (spec §5, §6): asked once, for every such row still
 * right, after the repeats are refused, so a refused row takes no order's
 * room. A refused row is not saved, as for any other problem.
 */
async function planFloor(resolved: Resolved[]) {
  const rows = resolved.filter((r) => r.ready?.onFloor)
  if (!rows.length) return
  const planned = await planOpeningFloor(prisma, rows.map((r) => floorRowOf(r, true)))
  for (const r of rows) {
    const p = planned.get(String(r.plan.row))
    if (p?.goesTo && !p.problems.length) {
      r.plan.goesTo = p.goesTo.label
      continue
    }
    r.plan.goesTo = null
    r.plan.problems.push(...(p?.problems.length ? p.problems : ['Where these pieces go on the production floor could not be worked out.']))
    r.ready = undefined
  }
}

/** Where a row's stock sits, for telling one row from another: a floor not made yet goes by its process. */
const placeOf = (r: Ready) => r.warehouseId ?? `floor:${r.floorOf}`
// A customer's line carries its owner, so ours and theirs of one item are two lines; ours keep the key they always had.
const dedupeKey = (r: Ready, warehouseId: string) =>
  [r.itemId, warehouseId, r.sizeId ?? '', r.grade, squash(r.orderNo), squash(r.lotNo), squash(r.bundleNo), ...(r.brandId ? [r.brandId] : []), ...(r.ownerCustomerId ? [`customer:${r.ownerCustomerId}`] : [])].join('|')

/**
 * Nothing in twice: the same item, place, size, status, order, lot and bundle
 * on two rows; a row already brought in by an earlier upload; or stock that
 * is already moving in the ERP at that place, which a count corrects instead.
 */
async function checkDuplicates(resolved: Resolved[], rowWord: 'row' | 'line', bundleLabel: string) {
  const seen = new Map<string, number>()
  for (const r of resolved) {
    if (!r.ready) continue
    const key = dedupeKey(r.ready, placeOf(r.ready))
    const earlier = seen.get(key)
    if (earlier) {
      r.plan.problems.push(`Same as ${rowWord} ${earlier}: item, location, size, status, order, lot, bundle and owner all match. Put them on one ${rowWord} with the total.`)
      r.ready = undefined
    } else seen.set(key, r.plan.row)
  }

  const ready = resolved.filter((r) => r.ready?.warehouseId)
  if (!ready.length) return
  const keys = ready.map((r) => dedupeKey(r.ready!, r.ready!.warehouseId!))
  const already = await prisma.openingStockLine.findMany({
    where: { dedupeKey: { in: keys } },
    select: { dedupeKey: true, rowNo: true, openingStock: { select: { number: true } } },
  })
  const alreadyByKey = new Map(already.map((a) => [a.dedupeKey, a]))

  const itemIds = [...new Set(ready.map((r) => r.ready!.itemId))]
  const warehouseIds = [...new Set(ready.map((r) => r.ready!.warehouseId!))]
  const [trading, openings, floors] = await Promise.all([
    prisma.stockLedger.groupBy({
      by: ['itemId', 'warehouseId', 'sizeId', 'grade', 'orderNo', 'ownerCustomerId'],
      where: { itemId: { in: itemIds }, warehouseId: { in: warehouseIds }, referenceType: { notIn: [REFERENCE, 'OPENING_CORRECTION', 'OPENING_REVERSAL'] } },
      _min: { transactionDate: true },
    }),
    prisma.stockLedger.groupBy({
      by: ['itemId', 'warehouseId', 'sizeId', 'grade', 'ownerCustomerId'],
      where: { itemId: { in: itemIds }, warehouseId: { in: warehouseIds }, referenceType: REFERENCE },
      _max: { transactionDate: true },
    }),
    prisma.warehouse.findMany({ where: { id: { in: warehouseIds }, departmentId: { not: null } }, select: { id: true } }),
  ])
  // Owner by owner: our own stock moving at a spot never holds back a customer's opening there, nor theirs ours.
  const spot = (x: { itemId: string; warehouseId: string; sizeId: string | null; grade: string; ownerCustomerId: string | null }) =>
    `${x.itemId}|${x.warehouseId}|${x.sizeId ?? ''}|${x.grade}|${x.ownerCustomerId ?? ''}`
  // Movement since, at each spot and for each order there. On a process floor
  // every piece carries its order, so a row for an order is held back only by
  // that order's movement: another order's pieces found later can still come
  // in. In a store, receipts carry no order, so any movement holds a row back.
  const tradingSince = new Map<string, Date>()
  for (const t of trading) {
    const at = t._min.transactionDate
    if (!at) continue
    for (const k of [spot(t), `${spot(t)}|${squash(t.orderNo)}`]) {
      const was = tradingSince.get(k)
      if (!was || at < was) tradingSince.set(k, at)
    }
  }
  const onFloor = new Set(floors.map((w) => w.id))
  const openedUpTo = new Map(openings.map((t) => [spot(t), t._max.transactionDate]))

  for (const r of ready) {
    const d = r.ready!
    const key = dedupeKey(d, d.warehouseId!)
    const a = alreadyByKey.get(key)
    if (a) {
      r.plan.problems.push(`Already brought in on ${a.openingStock.number}, row ${a.rowNo}.`)
      r.ready = undefined
      continue
    }
    // Pieces going onto the Production Floor never touch the stock ledger: stock moving at the
    // process's floor is not theirs, and where they may go is the floor check's (planFloor).
    if (d.onFloor) continue
    const s = spot({ itemId: d.itemId, warehouseId: d.warehouseId!, sizeId: d.sizeId, grade: d.grade, ownerCustomerId: d.ownerCustomerId })
    const byOrder = Boolean(d.orderNo) && onFloor.has(d.warehouseId!)
    const since = tradingSince.get(byOrder ? `${s}|${squash(d.orderNo)}` : s)
    if (since) {
      r.plan.problems.push(
        `${r.plan.item?.code}${byOrder ? ` for order ${d.orderNo}` : ''} already has stock moving at ${r.plan.location}${r.plan.size ? `, size ${r.plan.size}` : ''} since ${dmy(since)}. Opening stock is brought in once; put a difference right with a stock count.`,
      )
      r.ready = undefined
      continue
    }
    const upTo = openedUpTo.get(s)
    if (upTo && d.date.getTime() < new Date(upTo).setUTCHours(0, 0, 0, 0)) {
      r.plan.problems.push(`Opening Date ${dmy(d.date)} is before the opening already brought in here on ${dmy(upTo)}: give that date or later.`)
      r.ready = undefined
    }
  }

  // One barcode, one package: a lot's own barcode is not already on a
  // package, nor on two rows here. After the repeats, which say it plainer.
  const barcoded = resolved.filter((r) => r.ready?.pack?.barcode)
  if (!barcoded.length) return
  const wanted = [...new Set(barcoded.map((r) => r.ready!.pack!.barcode!.toLowerCase()))]
  const taken = await prisma.$queryRaw<Array<{ barcode: string; code: string }>>`SELECT lower(barcode) AS barcode, code FROM ld_erp.stock_packages WHERE lower(barcode) = ANY(${wanted})`
  const onPackage = new Map(taken.map((b) => [b.barcode, b.code]))
  const firstRow = new Map<string, number>()
  for (const r of barcoded) {
    const barcode = r.ready!.pack!.barcode!
    const k = barcode.toLowerCase()
    const problem = onPackage.has(k)
      ? `${bundleLabel} ${barcode} is already on package ${onPackage.get(k)}: one barcode is one package.`
      : firstRow.has(k)
        ? `${bundleLabel} ${barcode} is also on ${rowWord} ${firstRow.get(k)}: one barcode is one package.`
        : null
    if (problem) {
      r.plan.problems.push(problem)
      r.ready = undefined
    } else firstRow.set(k, r.plan.row)
  }
}

export function summarise(resolved: Resolved[]) {
  const lines = resolved.filter((r) => r.ready)
  const byPlace = new Map<string, { process: string; location: string; group: string; lines: number; qty: number; value: number }>()
  const byGroup = new Map<string, { lines: number; value: number }>()
  for (const r of lines) {
    const k = `${r.plan.process}|${r.plan.location}`
    const p = byPlace.get(k) ?? { process: r.plan.process, location: r.plan.location, group: r.plan.stage ?? '', lines: 0, qty: 0, value: 0 }
    p.lines += 1
    p.qty = round3(p.qty + (r.plan.qty ?? 0))
    p.value = round2(p.value + (r.plan.value ?? 0))
    byPlace.set(k, p)
    const g = byGroup.get(r.plan.stage ?? '') ?? { lines: 0, value: 0 }
    g.lines += 1
    g.value = round2(g.value + (r.plan.value ?? 0))
    byGroup.set(r.plan.stage ?? '', g)
  }
  return {
    rows: resolved.filter((r) => !r.plan.skipped).length,
    lines: lines.length,
    skipped: resolved.filter((r) => r.plan.skipped).length,
    problems: resolved.filter((r) => r.plan.problems.length).length,
    value: round2(lines.reduce((s, r) => s + (r.plan.value ?? 0), 0)),
    floorsToMake: [...new Set(lines.filter((r) => r.plan.newFloor).map((r) => r.plan.location))],
    /** Items not in Items & Products yet, made on import with their own codes. */
    itemsToMake: [...new Map(lines.filter((r) => r.ready?.newItem).map((r) => [r.ready!.newItem!.key, r.plan.newItem!])).values()],
    /** Each item the sheet names that is not in Items & Products: to make, or matched to one already there. */
    decisions: [
      ...new Map(
        resolved
          .filter((r) => r.plan.newItem || r.plan.matched)
          .map((r) => {
            const n = r.plan.newItem
            const m = r.plan.matched
            return [
              n?.key ?? m!.key,
              n
                ? { key: n.key, name: n.name, category: n.category, unit: n.unit, tax: n.tax, hsn: n.hsn, similar: n.similar, decision: n.approved ? 'NEW' : 'PENDING', matched: null }
                : { key: m!.key, name: m!.name, category: '', unit: r.plan.unit ?? '', tax: '', hsn: null, similar: m!.similar, decision: 'MATCHED', matched: r.plan.item },
            ] as const
          }),
      ).values(),
    ],
    /** New items made without an HSN code: it is added in Items & Products later. */
    noHsn: [...new Set(resolved.filter((r) => r.plan.newItem && !r.plan.newItem.hsn).map((r) => r.plan.newItem!.key))].length,
    /** Lines coming in without a rate: valuation pending until it is set. */
    valuationPending: lines.filter((r) => r.plan.valuationPending).length,
    /** Garment rows at a process: placed on the Production Floor as bundles, not stock. */
    onFloor: lines.filter((r) => r.ready?.onFloor).length,
    /** Customers' material on the entry (1 Dec 2026): at nought, kept apart from our stock. */
    customers: [...new Set(lines.map((r) => r.plan.customer).filter((c): c is string => Boolean(c)))],
    customerLines: lines.filter((r) => r.plan.customer).length,
    /** New items still to be approved or matched: nothing is brought in until there are none. */
    undecided: [...new Set(resolved.filter((r) => r.plan.newItem && !r.plan.newItem.approved).map((r) => r.plan.newItem!.key))].length,
    /** Stickers to print; packages keeping their own barcode; rows whose packaging is pending. */
    stickers: lines.reduce((t, r) => t + (r.ready?.pack ? r.ready.pack.qtys.length - (r.ready.pack.barcode ? 1 : 0) : 0), 0),
    kept: lines.filter((r) => r.ready?.pack?.barcode).length,
    waiting: lines.filter((r) => r.ready?.pack?.later).length,
    byGroup: [...byGroup].map(([group, g]) => ({ group, label: ITEM_GROUP_LABEL[group as ItemGroup] ?? group, ...g })),
    byPlace: [...byPlace.values()],
  }
}

/** Posts every row, in one transaction: stock in, floors made, stickers made, the sheet kept. */
/**
 * The entry a save was sent with, when it has already gone in: a retry, a
 * second click or a refresh finds it instead of posting the stock twice.
 */
export async function savedFor(requestKey: string | null | undefined) {
  if (!requestKey) return null
  const doc = await prisma.openingStock.findUnique({ where: { requestKey }, select: { id: true, number: true, _count: { select: { lines: true } } } })
  if (!doc) return null
  const [stickers, placed] = await Promise.all([
    prisma.stockPackage.count({ where: { sourceId: doc.id } }),
    prisma.openingStockLine.findMany({
      where: { openingStockId: doc.id, bundleId: { not: null } },
      orderBy: { rowNo: 'asc' },
      select: { departmentId: true, bundle: { select: { id: true, code: true, moId: true, cuttingOrderId: true } }, mo: { select: { id: true, moNumber: true, openingEntryId: true } } },
    }),
  ])
  return {
    id: doc.id,
    number: doc.number,
    lines: doc._count.lines,
    stickers,
    floorsMade: [] as string[],
    itemsMade: [] as Array<{ code: string; name: string }>,
    ...floorDone(
      placed.flatMap((l) =>
        l.bundle && l.mo
          ? [{ bundle: { id: l.bundle.id, code: l.bundle.code, moId: l.bundle.moId, cuttingId: l.bundle.cuttingOrderId }, mo: { id: l.mo.id, moNumber: l.mo.moNumber, made: l.mo.openingEntryId === doc.id }, departmentId: l.departmentId }]
          : [],
      ),
    ),
    again: true,
  }
}

/**
 * What a save put on the Production Floor, for the screen: each order once
 * (made by this entry, or one it added to) with the opening cut records its
 * bundles of this entry hang off — exactly those bundles, so the stickers
 * print by them, a short link however many bundles there are — each bundle,
 * and how many stages they are at.
 */
function floorDone(placed: Array<{ bundle: { id: string; code: string; moId: string; cuttingId: string }; mo: { id: string; moNumber: string; made: boolean }; departmentId: string | null }>) {
  const mos = new Map<string, { id: string; moNumber: string; made: boolean; cuttings: string[] }>()
  for (const p of placed) {
    const mo = mos.get(p.mo.id) ?? { ...p.mo, cuttings: [] }
    if (!mo.cuttings.includes(p.bundle.cuttingId)) mo.cuttings.push(p.bundle.cuttingId)
    mos.set(p.mo.id, mo)
  }
  return {
    mos: [...mos.values()],
    bundles: placed.map((p) => p.bundle),
    stages: new Set(placed.map((p) => p.departmentId)).size,
  }
}

/** A stock code counted and none found (26 Dec 2026, the owner: "0 means counted, none found"): kept on the entry, no stock moved. */
export interface ZeroCount {
  itemId: string
  warehouseId: string
  date: Date
  code: string
  colour: string | null
  sizeText: string | null
  location: string
}

/** The lines of nought an entry was sent with, each checked: a stock code (not an item with variants), a store, a day. */
export async function resolveZeros(zeros: Array<{ code: string; location: string; date: string }>): Promise<{ zeros: ZeroCount[]; problems: string[] }> {
  const out: ZeroCount[] = []
  const problems: string[] = []
  if (!zeros.length) return { zeros: out, problems }
  const codes = [...new Set(zeros.map((z) => z.code.trim()))]
  const [items, stores] = await Promise.all([
    prisma.item.findMany({
      where: { OR: codes.map((code) => ({ code: { equals: code, mode: 'insensitive' as const } })) },
      select: { id: true, code: true, color: true, size: true, _count: { select: { variants: true } } },
    }),
    prisma.warehouse.findMany({ where: { isActive: true }, select: { id: true, name: true, code: true } }),
  ])
  for (const z of zeros) {
    const it = items.find((i) => low(i.code) === low(z.code))
    const w = stores.find((x) => x.id === z.location || squash(x.name) === squash(z.location) || squash(x.code) === squash(z.location))
    const day = parseDay(z.date)
    if (!it) problems.push(`${z.code}: not in Items & Products.`)
    else if (it._count.variants) problems.push(`${z.code} comes in variants: count each of them, not the item itself.`)
    else if (!w) problems.push(`${z.code}: there is no store "${z.location}".`)
    else if (!day || day === 'bad') problems.push(`${z.code}: the opening date "${z.date}" is not a date.`)
    else out.push({ itemId: it.id, warehouseId: w.id, date: day, code: it.code, colour: it.color, sizeText: it.size, location: w.name })
  }
  return { zeros: out, problems }
}

/**
 * Raw materials counted once (26 Dec 2026, the owner): a stock code with opening stock in that store, on an entry
 * not reversed, is not counted again — unless more is added to it on purpose ("Add more to it"), with the reason.
 * Another store is another count.
 */
export async function refuseCountedAgain(resolved: Resolved[], addMore: Map<number, string>) {
  const rows = resolved.filter((r) => r.ready && r.ready.warehouseId && !r.ready.itemId.startsWith('new:') && r.plan.group === 'RAW_MATERIALS')
  if (!rows.length) return
  const had = await prisma.openingStockLine.findMany({
    where: { qty: { gt: 0 }, openingStock: { reversedAt: null }, OR: rows.map((r) => ({ itemId: r.ready!.itemId, warehouseId: r.ready!.warehouseId! })) },
    select: { itemId: true, warehouseId: true, warehouse: { select: { name: true } }, openingStock: { select: { number: true } } },
  })
  const where = new Map(had.map((h) => [`${h.itemId}|${h.warehouseId}`, h]))
  for (const r of rows) {
    const h = where.get(`${r.ready!.itemId}|${r.ready!.warehouseId}`)
    if (h && !(addMore.get(r.plan.row) ?? '').trim())
      r.plan.problems.push(`Already has opening stock in ${h.warehouse.name} (${h.openingStock.number}). Tick "Add more to it" and say why, or leave it out.`)
  }
}

/** Brought in, all or nothing. No file name: entered by hand on the screen. */
export async function runImport(
  resolved: Resolved[],
  opts: {
    fileName: string | null
    notes?: string | null
    userId: string | null
    kind?: OsKind | null
    requestKey?: string | null
    /** Counted, none found: lines of nought, no stock (26 Dec 2026). */
    zeros?: ZeroCount[]
    /** Why more was added to stock already counted, by line. */
    addMore?: Map<number, string>
    /** The count sheet's fingerprint: the same file is not saved twice. */
    fileHash?: string | null
  },
) {
  const byHand = !opts.fileName
  if (resolved.some((r) => r.plan.problems.length > 0)) {
    throw new AppError(
      byHand ? 'Some lines have problems. Put them right and save again.' : 'Some rows have problems. Fix them and upload the sheet again.',
      400,
      'IMPORT_HAS_PROBLEMS',
    )
  }
  const rows = resolved.filter((r) => r.ready)
  if (!rows.length && !opts.zeros?.length) throw new AppError(byHand ? 'Nothing to save: enter a quantity on at least one line.' : 'The sheet has no rows to bring in.', 400, 'NOTHING_TO_IMPORT')
  if (opts.fileHash) {
    const was = await prisma.openingStock.findFirst({ where: { fileHash: opts.fileHash, reversedAt: null }, select: { number: true } })
    if (was) throw new AppError(`This sheet was already saved as ${was.number}. Nothing was saved twice.`, 409, 'FILE_ALREADY_SAVED')
  }
  const undecided = new Set(rows.filter((r) => r.ready!.newItem && !r.plan.newItem?.approved).map((r) => r.ready!.newItem!.key))
  if (undecided.size) {
    throw new AppError(
      `${undecided.size} new ${undecided.size === 1 ? 'item is' : 'items are'} not decided yet: approve making ${undecided.size === 1 ? 'it' : 'each'}, or match ${undecided.size === 1 ? 'it' : 'each'} to an item already in Items & Products.`,
      400,
      'NEW_ITEMS_UNDECIDED',
    )
  }

  try {
    return await postImport(rows, opts, byHand)
  } catch (err) {
    // Sent twice at once: the other one went in first.
    const again = (err as { code?: string }).code === 'P2002' ? await savedFor(opts.requestKey) : null
    if (again) return again
    throw err
  }
}

async function postImport(rows: Resolved[], opts: Parameters<typeof runImport>[1], byHand: boolean) {
  return prisma.$transaction(
    async (tx) => {
      const dates = [...rows.map((r) => r.ready!.date), ...(opts.zeros ?? []).map((z) => z.date)]
      const latest = dates.reduce((d, x) => (x > d ? x : d), dates[0])
      const number = await nextDocumentNumber(tx, 'OPS', latest)
      const doc = await tx.openingStock.create({
        data: { number, fileName: opts.fileName, notes: opts.notes?.trim() || null, kind: opts.kind ?? null, requestKey: opts.requestKey ?? null, fileHash: opts.fileHash ?? null, createdById: opts.userId },
      })

      // Floors for the processes that have none yet.
      const floors = new Map<string, string>()
      const made: string[] = []
      for (const r of rows) {
        const d = r.ready!
        if (d.warehouseId || !d.floorOf) continue
        if (!floors.has(d.floorOf)) {
          const before = await tx.warehouse.findUnique({ where: { departmentId: d.floorOf }, select: { id: true } })
          const floor = await floorFor(tx, d.floorOf)
          if (!before) made.push(floor.name)
          floors.set(d.floorOf, floor.id)
        }
        d.warehouseId = floors.get(d.floorOf)!
      }

      // Items not in Items & Products yet, each made once with its own code:
      // the category's prefix and the next number, as a form makes it.
      const itemsMade: Array<{ code: string; name: string }> = []
      const madeId = new Map<string, string>()
      const nextNo = new Map<string, number>()
      const createWithCode = async (spec: Omit<NewItem, 'variant'>) => {
        const prefix = await itemPrefix(spec.categoryId)
        if (!nextNo.has(prefix)) {
          const taken = await tx.item.findMany({ where: { code: { startsWith: `${prefix}-` } }, select: { code: true } })
          nextNo.set(prefix, highestCodeNumber(taken.map((t) => t.code)))
        }
        const n = nextNo.get(prefix)! + 1
        nextNo.set(prefix, n)
        const { key: _key, standardRate, ...data } = spec
        const item = await tx.item.create({
          data: { ...data, standardRate: standardRate as Prisma.Decimal | null, code: `${prefix}-${String(n).padStart(3, '0')}` },
          select: { id: true, code: true, name: true },
        })
        madeId.set(spec.key, item.id)
        itemsMade.push({ code: item.code, name: item.name })
        return item
      }
      for (const r of rows) {
        const spec = r.ready!.newItem
        if (!spec || madeId.has(spec.key)) continue
        const { variant, ...plain } = spec
        if (!variant) {
          await createWithCode(plain)
          continue
        }
        // A garment's new colour (9 Dec 2026): a variant of the style's one item, made under it as New Item makes it.
        const parentId = variant.parentId ?? (variant.parent ? (madeId.get(variant.parent.key) ?? (await createWithCode(variant.parent)).id) : null)
        if (!parentId) throw new AppError(`${spec.name}: the style's item to put ${spec.color} under was not found.`, 409, 'NO_STYLE_ITEM')
        const out = await makeVariantsIn(tx, parentId, { [variant.parameterId]: [variant.valueId] })
        const v = out.made[0] ?? out.already[0]
        madeId.set(spec.key, v.id)
        itemsMade.push({ code: v.code, name: `${spec.name} — ${spec.color}` })
      }
      for (const r of rows) {
        const d = r.ready!
        if (d.newItem) {
          d.itemId = madeId.get(d.newItem.key)!
          d.categoryId = d.newItem.categoryId
        }
      }

      const items = await tx.item.findMany({
        where: { id: { in: [...new Set(rows.map((r) => r.ready!.itemId))] } },
        select: { id: true, name: true, type: true, categoryId: true, packType: true, packQty: true, uom: { select: { symbol: true, name: true } } },
      })
      const itemById = new Map(items.map((i) => [i.id, i]))
      const ruleOf = await packageRules(tx)

      // Garments at a process go onto the Production Floor (spec §6, §7), all together so the rows of
      // one order share its MO, checked again under the orders' locks. No stock movement for them:
      // their rate and value stay on the line (owner, 15 Dec 2026).
      const floorRows = rows.filter((r) => r.ready!.onFloor)
      let onFloor: Awaited<ReturnType<typeof placeOpeningFloor>> | null = null
      if (floorRows.length) {
        if (!opts.userId) throw new AppError('Sign in again: the pieces placed on the floor are kept with who placed them.', 401, 'NO_USER')
        onFloor = await placeOpeningFloor(tx, floorRows.map((r) => floorRowOf(r, false)), { id: doc.id, number }, opts.userId)
      }
      const moById = new Map((onFloor?.mos ?? []).map((m) => [m.id, m]))

      /*
       * Its lots (22 Dec 2026, the owner: every lot number unique, past and future). The entry's own from the
       * OPLOT series (OPLOT-2627-00001), as a Job Work In receipt's from JWLOT; each material — and each customer's
       * material apart — a lot under it (OPLOT-2627-00001-01) in the lots register, whose numbers are unique. The
       * lot typed on a line (an old ERP's, the supplier's) is its supplier lot, kept beside it. Not for pieces
       * placed on the floor (bundles: no stock) or a fixed asset (a tag, not a lot).
       */
      const lotKey = (d: Ready) => inwardLotKey({ itemId: d.itemId, customerId: d.ownerCustomerId })
      const stocked = [...rows].sort((a, b) => a.plan.row - b.plan.row).filter((r) => !r.ready!.onFloor && itemById.get(r.ready!.itemId)?.type !== 'FIXED_ASSET')
      const lots = await lotsForInward(tx, {
        series: 'OPLOT',
        date: latest,
        sourceType: 'OPENING',
        sourceId: doc.id,
        userId: opts.userId,
        materials: stocked.map((r) => ({ itemId: r.ready!.itemId, customerId: r.ready!.ownerCustomerId, qty: r.ready!.qty })),
      })
      if (lots.entryLot) await tx.openingStock.update({ where: { id: doc.id }, data: { lotNo: lots.entryLot, lotSeq: lots.count } })
      const lotOf = lots.lotOf

      // Earliest first, so each place's stock is dated in order.
      const ordered = [...rows].sort((a, b) => a.ready!.date.getTime() - b.ready!.date.getTime() || a.plan.row - b.plan.row)
      let stickers = 0
      // Packages keeping a lot's own barcode: labelled already.
      let kept = 0
      for (const r of ordered) {
        const d = r.ready!
        // The system's lot for it; the lot typed on the line is its supplier lot.
        const lotNo = lotOf.get(lotKey(d)) ?? null
        const supplierLot = d.lotNo
        // The line's remarks, and what was entered when it came in another of the item's units.
        const remarks = [(d.raw.remarks ?? '').trim(), d.enteredAs ? `Entered as ${d.enteredAs}.` : ''].filter(Boolean).join(' ') || null
        const note = [`${number} ${byHand ? 'line' : 'row'} ${r.plan.row}`, d.bundleNo ? `bundle ${d.bundleNo}` : null, remarks].filter(Boolean).join(' · ')
        const owner = d.ownerCustomerId ? ({ ownership: 'CUSTOMER_OWNED', ownerCustomerId: d.ownerCustomerId } as const) : ({ ownership: 'OWNED', ownerCustomerId: null } as const)
        const placed = d.onFloor ? onFloor?.placed.get(String(r.plan.row)) : undefined
        if (d.onFloor && !placed) throw new AppError(`${byHand ? 'Line' : 'Row'} ${r.plan.row} was not placed on the production floor. Nothing was saved: try again.`, 500, 'OPENING_NOT_PLACED')
        const posted = placed ? null : await recordMovement(tx, {
          brandId: d.brandId,
          ...owner,
          itemId: d.itemId,
          warehouseId: d.warehouseId!,
          transactionType: 'OPENING',
          direction: 'IN',
          qty: d.qty,
          unitRate: d.rate,
          referenceType: REFERENCE,
          referenceId: doc.id,
          batchNumber: lotNo,
          orderNo: d.orderNo,
          sizeId: d.sizeId,
          grade: d.grade,
          transactionDate: d.date,
          notes: note.slice(0, 500),
          stickers: 'caller',
        })

        const item = itemById.get(d.itemId)!
        const raw = d.raw
        const line = await tx.openingStockLine.create({
          data: {
            openingStockId: doc.id,
            rowNo: r.plan.row,
            openingDate: d.date,
            processText: (raw.process ?? '').trim() || null,
            departmentId: d.departmentId,
            locationText: (raw.location ?? '').trim() || null,
            warehouseId: d.warehouseId!,
            orderNo: d.orderNo,
            styleText: (raw.style ?? '').trim() || null,
            itemId: d.itemId,
            itemCodeText: (raw.code ?? '').trim() || null,
            description: (raw.description ?? '').trim() || null,
            categoryText: (raw.category ?? '').trim() || null,
            fabricText: (raw.fabric ?? '').trim() || null,
            colour: (raw.colour ?? '').trim() || null,
            sizeId: d.sizeId,
            sizeText: (raw.size ?? '').trim() || null,
            lotNo,
            supplierLot,
            bundleNo: d.bundleNo,
            // Converted from another unit: the quantity is in the item's own, so is its unit.
            uomText: d.enteredAs ? (item.uom?.symbol ?? null) : (raw.uom ?? '').trim() || null,
            qty: d.qty,
            unitRate: d.rate,
            value: d.value,
            status: d.status,
            grade: d.grade,
            remarks,
            packType: d.pack?.packType ?? null,
            packCount: d.pack?.count ?? null,
            dedupeKey: dedupeKey(d, d.warehouseId!),
            // In without a rate: valued at nought until its rate is set. A customer's is never valued.
            valuationPending: d.rate === 0 && !d.ownerCustomerId,
            addMoreReason: opts.addMore?.get(r.plan.row)?.trim() || null,
            ledgerId: posted?.ledgerId ?? null,
            // On the floor: the order and bundle its pieces became, in place of a stock movement.
            moId: placed?.moId ?? null,
            bundleId: placed?.bundleId ?? null,
            brandId: d.brandId,
            ...owner,
          },
        })

        // Its stickers, as planned, each naming the line it was made for; a
        // line waiting for its sizes has none yet and its stock stays loose.
        if (d.pack && d.pack.qtys.length) {
          const pkgs = await createPackages(tx, {
            spot: { itemId: d.itemId, warehouseId: d.warehouseId!, ...owner, brandId: d.brandId },
            packType: d.pack.packType,
            qtys: d.pack.qtys,
            notesEach: d.pack.refs.map((ref) => (ref ? `${item.type === 'FIXED_ASSET' ? 'S/N' : 'Ref'} ${ref}`.slice(0, 120) : null)),
            barcodesEach: [d.pack.barcode],
            lotNo,
            supplierLot,
            notes: d.bundleNo ? `Barcode ${d.bundleNo}`.slice(0, 120) : null,
            sourceType: 'OPENING',
            sourceId: doc.id,
            sourceRef: number,
            sourceLineId: line.id,
            userId: opts.userId,
            unit: item.uom?.symbol ?? '',
            itemName: item.name,
            grade: d.grade,
          })
          // Stickers to print: a package keeping its own barcode is labelled already.
          stickers += pkgs.length - (d.pack.barcode ? 1 : 0)
          if (d.pack.barcode) kept += 1
          if (pkgs[0]) await tx.openingStockLine.update({ where: { id: line.id }, data: { packageId: pkgs[0].id } })
        }
      }
      // Counted, none found (26 Dec 2026): a line of nought after the stock lines — no movement, no sticker, no lot.
      let zeroRow = rows.reduce((n, r) => Math.max(n, r.plan.row), 0)
      for (const z of opts.zeros ?? []) {
        zeroRow += 1
        await tx.openingStockLine.create({
          data: {
            openingStockId: doc.id,
            rowNo: zeroRow,
            openingDate: z.date,
            processText: 'Store',
            locationText: z.location,
            warehouseId: z.warehouseId,
            itemId: z.itemId,
            itemCodeText: z.code,
            colour: z.colour,
            sizeText: z.sizeText,
            qty: 0,
            unitRate: 0,
            value: 0,
            status: 'OK',
            grade: 'A',
            remarks: 'Counted: none found.',
            dedupeKey: `zero:${doc.id}:${zeroRow}`,
          },
        })
      }
      // Each bundle once, in row order, with the order it is on: printed from the order's stickers.
      const floor = floorDone(
        floorRows.flatMap((r) => {
          const p = onFloor?.placed.get(String(r.plan.row))
          const mo = p ? moById.get(p.moId) : undefined
          return p && mo ? [{ bundle: { id: p.bundleId, code: p.code, moId: p.moId, cuttingId: p.cuttingId }, mo, departmentId: r.ready!.departmentId }] : []
        }),
      )
      return { id: doc.id, number, lines: rows.length + (opts.zeros?.length ?? 0), stickers, kept, floorsMade: made, itemsMade, ...floor }
    },
    { timeout: 300_000, maxWait: 20_000 },
  )
}

/**
 * The finished item for a style in one colour: found, or made when missing —
 * on the person's click in the entry window, never on its own. Made like the
 * style's other colours (category, unit, HSN, GST, rate). With none, under the
 * finished-goods category that is plainly the style's (or the one chosen),
 * like the other items there; when none is plain, the categories to choose
 * from are given back instead.
 */
export async function colourItem(input: { styleId: string; colour: string; categoryId?: string | null; preview?: boolean; name?: string | null }) {
  const style = await prisma.style.findUnique({ where: { id: input.styleId }, select: { id: true, code: true, name: true, colors: true, category: true } })
  if (!style) throw new AppError('That style does not exist.', 404, 'NOT_FOUND')
  const colour = style.colors.find((c) => low(c) === low(input.colour))
  if (!colour) throw new AppError(`${style.code} does not come in ${input.colour}. Its colours: ${style.colors.join(', ')}.`, 400, 'INVALID_COLOUR')

  const pick = { id: true, code: true, name: true, color: true } as const
  const existing = await prisma.item.findFirst({ where: { styleId: style.id, color: { equals: colour, mode: 'insensitive' } }, select: pick })
  if (existing) return { item: existing, made: false as const }

  const found = await garmentTemplate(style, input.categoryId)
  if ('needCategory' in found) return found
  const { copiedFrom, hsnFrom } = found
  const template = { ...found.template }
  // Its HSN code from the style's other colours or its category, and one in the HSN list: its GST comes from there.
  // None anywhere: made without one (as Items & Products allows), to be added there later.
  const hsn = template.hsnCode ? findHsn(await loadHsnIndex(prisma), template.hsnCode) : null
  if (template.hsnCode && !hsn) throw new AppError(`HSN ${template.hsnCode} (from ${hsnFrom}) is not in Masters → HSN / SAC Codes, so its GST is not known: add it there first.`, 400, 'HSN_NOT_LISTED')
  if (!template.taxRateId && hsn) {
    template.taxRateId = (await prisma.taxRate.findFirst({ where: { isActive: true, rate: Number(hsn.gstRate) }, select: { id: true } }))?.id ?? null
  }
  const name = input.name?.trim() || `${style.name} — ${colour}`

  // Shown first, created only when asked: everything the new item gets, and where it comes from.
  if (input.preview) {
    const [category, unit, tax] = await Promise.all([
      prisma.itemCategory.findUnique({ where: { id: template.categoryId }, select: { name: true, parent: { select: { name: true } } } }),
      prisma.uOM.findUnique({ where: { id: template.uomId }, select: { symbol: true, name: true } }),
      template.taxRateId ? prisma.taxRate.findUnique({ where: { id: template.taxRateId }, select: { name: true, rate: true } }) : null,
    ])
    return {
      preview: {
        name,
        type: 'Finished Good',
        style: style.code,
        colour,
        category: category?.parent?.name ?? null,
        subCategory: category?.name ?? null,
        unit: unit ? `${unit.name} (${unit.symbol})` : null,
        hsnCode: template.hsnCode,
        gst: tax ? `${tax.name} (${Number(tax.rate)}%)` : null,
        standardRate: template.standardRate != null ? Number(template.standardRate) : null,
        copiedFrom,
        categoryId: template.categoryId,
      },
    }
  }

  const item = await withGeneratedCode(
    'item',
    {
      name,
      type: 'FINISHED_GOOD',
      categoryId: template.categoryId,
      uomId: template.uomId,
      hsnCode: template.hsnCode,
      taxRateId: template.taxRateId,
      standardRate: template.standardRate,
      styleId: style.id,
      color: colour,
    },
    (data) => prisma.item.create({ data: data as never, select: pick }),
  )
  return { item, made: true as const }
}

/**
 * What a style's new colour is made with: copied from the style's first
 * finished item (category, unit, HSN, GST, rate); with none, from the newest
 * item under the finished-goods category that is plainly the style's (or the
 * one chosen). When none is plain, the categories to choose from instead.
 */
type GarmentTemplate = { categoryId: string; uomId: string; hsnCode: string | null; taxRateId: string | null; standardRate: unknown }
export async function garmentTemplate(
  style: { id: string; name: string; category: string | null },
  categoryId?: string | null,
): Promise<{ template: GarmentTemplate; copiedFrom: string | null; hsnFrom: string } | { needCategory: true; categories: Array<{ id: string; name: string }> }> {
  const sibling = await prisma.item.findFirst({
    where: { styleId: style.id, type: 'FINISHED_GOOD', variants: { none: {} } },
    orderBy: { createdAt: 'asc' },
    select: { code: true, categoryId: true, uomId: true, hsnCode: true, taxRateId: true, standardRate: true },
  })
  // The style's own items: a new colour is the same garment, so the same HSN code.
  if (sibling?.hsnCode) return { template: sibling, copiedFrom: sibling.code, hsnFrom: `the style's ${sibling.code}` }
  if (sibling) {
    const own = await prisma.itemCategory.findUnique({ where: { id: sibling.categoryId }, select: { name: true, hsnCode: true } })
    return { template: { ...sibling, hsnCode: own?.hsnCode ?? null, taxRateId: null }, copiedFrom: sibling.code, hsnFrom: `the category ${own?.name ?? ''}` }
  }
  const finished = await prisma.itemCategory.findMany({
    where: { isActive: true, itemGroup: 'FINISHED_GOODS', parentId: { not: null } },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  })
  let chosen = categoryId ?? null
  if (!chosen) {
    // Plainly the style's: its category word, or its name, names exactly one.
    const said = [stem(style.category), ...low(style.name).split(/[^a-z0-9]+/).map((w) => stem(w))].filter(Boolean)
    const hits = finished.filter((c) => said.includes(stem(c.name)))
    if (hits.length === 1) chosen = hits[0].id
  }
  if (!chosen || !finished.some((c) => c.id === chosen)) return { needCategory: true, categories: finished }
  // Its unit as the category's garments are counted; its HSN code the category's own.
  const [like, category] = await Promise.all([
    prisma.item.findFirst({ where: { categoryId: chosen, type: 'FINISHED_GOOD' }, orderBy: { createdAt: 'desc' }, select: { code: true, uomId: true } }),
    prisma.itemCategory.findUnique({ where: { id: chosen }, select: { name: true, hsnCode: true } }),
  ])
  const pcs = like?.uomId ?? (await prisma.uOM.findFirst({ where: { symbol: { equals: 'pcs', mode: 'insensitive' } }, select: { id: true } }))?.id
  if (!pcs) throw new AppError('There is no "pcs" unit to count garments in. Add it in Masters → Units.', 400, 'NO_PCS_UNIT')
  const template: GarmentTemplate = { categoryId: chosen, uomId: pcs, hsnCode: category?.hsnCode ?? null, taxRateId: null, standardRate: null }
  return { template, copiedFrom: null, hsnFrom: `the category ${category?.name ?? ''}` }
}

/**
 * Which template a workbook is, by its sheet's name: a kind's own, the
 * 19-column sheet ('ALL'), or not known (a .csv, a sheet renamed).
 */
export async function templateOf(file: Buffer, fileName: string): Promise<OsKind | 'ALL' | null> {
  if (/\.csv$/i.test(fileName)) return null
  const wb = new ExcelJS.Workbook()
  try {
    await wb.xlsx.load(file as unknown as ExcelJS.Buffer)
  } catch {
    return null
  }
  const names = wb.worksheets.map((w) => w.name)
  const kind = (Object.keys(TYPE_SHEET) as OsKind[]).find((k) => names.includes(TYPE_SHEET[k]))
  return kind ?? (names.includes('Opening Stock') ? 'ALL' : null)
}

/**
 * The sheet as it was uploaded, with a Problems column: each row's problems
 * beside it and those rows shaded, on the same row numbers. Put right, it
 * goes back up as it is — the Problems column is passed over.
 */
export async function errorReport(rows: Array<{ row: number; raw: Raw }>, resolved: Resolved[], kind?: OsKind): Promise<Buffer> {
  const columns = kind ? TYPE_COLUMNS[kind] : OS_COLUMNS
  const wb = new ExcelJS.Workbook()
  const sheet = addTemplateSheet(wb, kind ? TYPE_SHEET[kind] : 'Opening Stock', [...columns, { key: 'problems', head: 'Problems', width: 80 }])
  const problemsAt = new Map(resolved.map((r) => [r.plan.row, r.plan.problems]))
  const shade = { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: 'FFFDE2E1' } }
  for (const r of rows) {
    const line = sheet.getRow(r.row)
    columns.forEach((c, i) => {
      const v = r.raw[c.key]
      if (v !== undefined && v !== '') line.getCell(i + 1).value = v
    })
    const problems = problemsAt.get(r.row) ?? []
    if (problems.length) {
      line.getCell(columns.length + 1).value = problems.join(' · ')
      for (let i = 1; i <= columns.length + 1; i++) line.getCell(i).fill = shade
    }
  }
  const bad = resolved.filter((r) => r.plan.problems.length).length
  addHowToSheet(wb, [
    `${bad} ${bad === 1 ? 'row has' : 'rows have'} problems, shaded, with what is wrong in the Problems column.`,
    'Put each one right in this sheet (or take the row out), save it, and upload it again: the Problems column is passed over.',
    'Nothing is brought in until every row is right.',
  ])
  return Buffer.from(await wb.xlsx.writeBuffer())
}

/** The names the stickers window gives its boxes, for a line's problems. */
const PACK_LABELS: Partial<Record<OsKey, string>> = { packQtys: 'The packages', packCount: 'How many', packRefs: 'The references', packEach: 'Each holds' }

/**
 * Stickers made for an opening line later — its sizes known now, or more of
 * its stock packed. Never more than the line brought in and is not yet on its
 * stickers, nor more than the store holds without one (stickered stock is
 * never stickered twice), so making them later never adds stock.
 */
export async function packLine(lineId: string, input: PackInput, userId: string | null) {
  return prisma.$transaction(async (tx) => {
    const line = await tx.openingStockLine.findUnique({
      where: { id: lineId },
      include: {
        openingStock: { select: { id: true, number: true } },
        item: {
          select: {
            id: true, code: true, name: true, categoryId: true, packType: true, packQty: true, decimalPlaces: true, type: true,
            uom: { select: { symbol: true, name: true, decimalPlaces: true } },
          },
        },
      },
    })
    if (!line) throw new AppError('That opening stock line does not exist.', 404, 'NOT_FOUND')
    if (line.sizeId) throw new AppError('Stock kept size by size is not put on package stickers.', 400, 'SIZED')
    const defaults = stickerDefaultsFrom(line.item, (await packageRules(tx))(line.item.categoryId))
    if (!defaults.tracked) throw new AppError(`${line.item.code} is not labelled by package.`, 400, 'NOT_TRACKED')
    const done = await tx.stockPackage.aggregate({ where: stickeredFrom([line.id]), _sum: { initialQty: true } })
    const unit = line.item.uom?.symbol ?? ''
    const left = round3(Number(line.qty) - Number(done._sum.initialQty ?? 0))
    if (!(left > 0.0005)) throw new AppError(`All ${Number(line.qty)} ${unit} of this line is already on stickers.`, 400, 'ALL_PACKED')
    const problems: string[] = []
    const plan = planPacks(
      { ...input, later: false },
      { qty: left, unit, places: qtyPlaces(line.item), packType: defaults.packType, perPack: defaults.perPack, bundle: null, L: (k) => PACK_LABELS[k] ?? k },
      problems,
    )
    if (problems.length) throw new AppError(problems.join(' '), 400, 'BAD_PACKAGES')
    if (!plan.qtys.length) throw new AppError(`Give the packages for the ${left} ${unit} not yet on stickers.`, 400, 'NO_PACKAGES')
    const pkgs = await createPackages(tx, {
      spot: { itemId: line.itemId, warehouseId: line.warehouseId, ownership: line.ownership, ownerCustomerId: line.ownerCustomerId, brandId: line.brandId },
      packType: plan.packType,
      qtys: plan.qtys,
      notesEach: plan.refs.map((ref) => (ref ? `${line.item.type === 'FIXED_ASSET' ? 'S/N' : 'Ref'} ${ref}`.slice(0, 120) : null)),
      lotNo: line.lotNo,
      supplierLot: line.supplierLot,
      notes: line.bundleNo ? `Barcode ${line.bundleNo}`.slice(0, 120) : null,
      sourceType: 'OPENING',
      sourceId: line.openingStock.id,
      sourceRef: line.openingStock.number,
      sourceLineId: line.id,
      userId,
      unit,
      itemName: line.item.name,
      grade: line.grade,
    })
    await tx.openingStockLine.update({ where: { id: line.id }, data: { packageId: line.packageId ?? pkgs[0].id, packType: plan.packType } })
    const after = round3(left - plan.qtys.reduce((t, q) => t + q, 0))
    return { ids: pkgs.map((p) => p.id), said: plan.said, number: line.openingStock.number, left: after, unit }
  })
}

/**
 * Each opening line's stickers: how many, what they hold, and what of it
 * still waits — its packaging pending. Never more than is really without a
 * sticker in its store: stock labelled from Stickers → Packaging pending, or
 * issued meanwhile, no longer waits.
 */
export async function linesPacking(
  lines: Array<{
    id: string
    qty: unknown
    sizeId: string | null
    itemId: string
    warehouseId: string
    ownership?: 'OWNED' | 'CUSTOMER_OWNED'
    ownerCustomerId?: string | null
    item: { categoryId: string; packType: PackType | null; packQty: unknown; uom: { symbol: string; name?: string | null } | null }
  }>,
) {
  if (!lines.length) return new Map<string, { tracked: boolean; made: number; qty: number; waiting: number }>()
  const ids = lines.map((l) => l.id)
  const spotOf = (l: (typeof lines)[number]) => ({ itemId: l.itemId, warehouseId: l.warehouseId, ownership: l.ownership ?? ('OWNED' as const), ownerCustomerId: l.ownerCustomerId ?? null })
  const [packed, inUse, ruleOf, positionOf] = await Promise.all([
    prisma.stockPackage.groupBy({ by: ['sourceLineId'], where: stickeredFrom(ids), _sum: { initialQty: true } }),
    prisma.stockPackage.groupBy({ by: ['sourceLineId'], where: { sourceLineId: { in: ids }, parentId: null, status: { notIn: ['VOID', 'MERGED'] } }, _count: { _all: true } }),
    packageRules(prisma),
    positionsOf(prisma, lines.filter((l) => !l.sizeId).map(spotOf)),
  ])
  const qtyOf = new Map(packed.map((p) => [p.sourceLineId as string, Number(p._sum.initialQty ?? 0)]))
  const madeOf = new Map(inUse.map((p) => [p.sourceLineId as string, p._count._all]))
  return new Map(
    lines.map((l) => {
      const tracked = !l.sizeId && stickerDefaultsFrom({ ...l.item, packQty: l.item.packQty as number | null }, ruleOf(l.item.categoryId)).tracked
      const qty = round3(qtyOf.get(l.id) ?? 0)
      const loose = tracked ? Math.max(0, positionOf(spotOf(l)).loose) : 0
      return [l.id, { tracked, made: madeOf.get(l.id) ?? 0, qty, waiting: tracked ? Math.max(0, round3(Math.min(Number(l.qty) - qty, loose))) : 0 }]
    }),
  )
}

/**
 * The stickers a line's stock first went on: withdrawn ones left out, and
 * one made by putting others together too — the ones it replaced still
 * count, so its stock is counted once.
 */
const stickeredFrom = (lineIds: string[]): Prisma.StockPackageWhereInput => ({
  sourceLineId: { in: lineIds },
  parentId: null,
  status: { not: 'VOID' },
  mergedFrom: { none: {} },
})
