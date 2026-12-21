import { Prisma } from '@prisma/client'
import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { usesOfRecord } from './recordUses'

/*
 * Item variants and the Parameter Master (30 Nov 2026).
 *
 * The colours and sizes items come in are kept once, in the Parameter Master,
 * and picked from — never typed item by item. A category says which
 * parameters its items have (Buttons & Fasteners: Colour and Size; Fabric:
 * Colour). An item in such a category is a parent: ticking its colours and
 * sizes makes one variant for each combination, coded from the parent and
 * the values' codes (BUT-005/BK-24L), as RM0186/BK was in the old ERP.
 *
 * A variant is an item record under its parent. Every document, sticker,
 * stock row and report already works item by item, so each variant's stock
 * is kept apart with nothing else rebuilt; the parent holds no stock of its
 * own (recordMovement refuses it). A variant's colour and size are copied
 * onto it from its values, so every screen that shows an item's colour shows
 * a variant's colour and size without knowing about variants.
 */

type Db = Prisma.TransactionClient | typeof prisma

/** The two parameters every mill needs, set up the first time the master is opened. */
const STANDARD = [
  { code: 'COLOUR', name: 'Colour', sortOrder: 1 },
  { code: 'SIZE', name: 'Size', sortOrder: 2 },
] as const

export async function ensureStandardParameters(db: Db = prisma) {
  const have = new Set((await db.parameter.findMany({ select: { code: true } })).map((p) => p.code))
  for (const p of STANDARD) {
    // Two people opening the master at once: the second create meets the unique code and is let go.
    if (!have.has(p.code)) await db.parameter.create({ data: p }).catch(() => undefined)
  }
}

/** A parameter with the values a new variant may take: active ones, in their order. */
export interface ParameterWithValues {
  id: string
  code: string
  name: string
  values: Array<{ id: string; name: string; code: string; sortOrder: number }>
}

/**
 * The parameters a category's items come in, in order: its own, or — a
 * sub-category with none of its own — its main category's.
 */
export async function parametersOfCategory(db: Db, categoryId: string): Promise<ParameterWithValues[]> {
  const cat = await db.itemCategory.findUnique({ where: { id: categoryId }, select: { parentId: true } })
  if (!cat) return []
  const pick = async (id: string) =>
    db.itemCategoryParameter.findMany({
      where: { categoryId: id, parameter: { isActive: true } },
      orderBy: [{ sortOrder: 'asc' }, { parameter: { sortOrder: 'asc' } }],
      select: {
        parameter: {
          select: {
            id: true,
            code: true,
            name: true,
            values: { where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true, code: true, sortOrder: true } },
          },
        },
      },
    })
  let rows = await pick(categoryId)
  if (!rows.length && cat.parentId) rows = await pick(cat.parentId)
  return rows.map((r) => r.parameter)
}

/**
 * A finished good's variants (8 Dec 2026, the owner: a finished good is the
 * style, one item, its colours its variants — like a fabric): one parameter,
 * Colour, its values only the style's own colours, as the Colours master spells
 * them. No sizes: a finished good's stock is kept size by size already.
 */
export async function styleColourParameters(db: Db, styleId: string): Promise<ParameterWithValues[]> {
  const [style, colour] = await Promise.all([
    db.style.findUnique({ where: { id: styleId }, select: { colors: true } }),
    db.parameter.findFirst({
      where: { code: 'COLOUR', isActive: true },
      select: {
        id: true,
        code: true,
        name: true,
        values: { where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true, code: true, sortOrder: true } },
      },
    }),
  ])
  if (!style || !colour) return []
  const its = new Set(style.colors.map((c) => c.trim().toLowerCase()))
  return [{ ...colour, values: colour.values.filter((v) => its.has(v.name.trim().toLowerCase())) }]
}

/** The parameters an item's variants go by: a finished good's style's colours, else its category's. */
export function parametersOfItem(db: Db, item: { type: string; categoryId: string; styleId?: string | null }) {
  return item.type === 'FINISHED_GOOD' && item.styleId ? styleColourParameters(db, item.styleId) : parametersOfCategory(db, item.categoryId)
}

/** The values of a variant as one key, so a parent never has one combination twice. */
export const variantKeyOf = (valueIds: string[]) => [...valueIds].sort().join('+')

/** What the item form sent as its colours and sizes, with the empty ones left out. */
export function tickedOf(sent: unknown): Record<string, string[]> {
  if (!sent || typeof sent !== 'object') return {}
  return Object.fromEntries(
    Object.entries(sent as Record<string, unknown>)
      .map(([k, ids]) => [k, Array.isArray(ids) ? [...new Set(ids.filter((x): x is string => typeof x === 'string' && x.length > 0))] : []] as const)
      .filter(([, ids]) => ids.length > 0),
  )
}

/**
 * The colours and sizes ticked on a new item's form (1 Dec 2026), checked
 * before the item is saved, so the item and its variants are made together or
 * not at all: each parameter its category's, each value its parameter's and
 * switched on. Returns the parameters ticked.
 */
export async function assertTickable(db: Db, categoryId: string, ticked: Record<string, string[]>) {
  const parameters = await parametersOfCategory(db, categoryId)
  for (const [parameterId, ids] of Object.entries(ticked)) {
    const p = parameters.find((x) => x.id === parameterId)
    if (!p) throw new AppError("This category doesn't come in one of the parameters ticked. Set its colours and sizes in Masters → Item Categories.", 400, 'PARAMETER_NOT_ON_CATEGORY')
    if (ids.some((id) => !p.values.some((v) => v.id === id))) {
      throw new AppError(`One of the ${p.name.toLowerCase()}s ticked is not in the Parameter Master, or is switched off.`, 400, 'BAD_VALUE')
    }
  }
  return parameters.filter((p) => ticked[p.id]?.length)
}

/**
 * Refuses stock on a parent that has variants: its stock is its variants',
 * and a quantity booked to the parent would belong to no colour or size.
 */
export async function assertNotVariantParent(db: Db, itemId: string) {
  const variants = await db.item.count({ where: { parentItemId: itemId } })
  if (!variants) return
  const it = await db.item.findUnique({ where: { id: itemId }, select: { code: true, name: true } })
  throw new AppError(
    `${it?.name ?? 'This item'} (${it?.code ?? ''}) is kept by its colours and sizes: pick one of its ${variants} variants (${it?.code ?? ''}/…), not the item itself.`,
    400,
    'PICK_A_VARIANT',
  )
}

/** A parent among a document's items, with the first few of its variants' codes to name. */
export interface VariantParent {
  id: string
  code: string
  name: string
  variantCodes: string[]
  variants: number
}

/** Which of these items are parents. One query, whatever the number of lines. */
export async function variantParentsAmong(db: Db, itemIds: string[]): Promise<Map<string, VariantParent>> {
  const ids = [...new Set(itemIds.filter(Boolean))]
  if (!ids.length) return new Map()
  const parents = await db.item.findMany({
    where: { id: { in: ids }, variants: { some: {} } },
    select: {
      id: true,
      code: true,
      name: true,
      variants: { where: { isActive: true }, orderBy: { code: 'asc' }, take: 4, select: { code: true } },
      _count: { select: { variants: true } },
    },
  })
  return new Map(parents.map((p) => [p.id, { id: p.id, code: p.code, name: p.name, variantCodes: p.variants.map((v) => v.code), variants: p._count.variants }]))
}

/** "BUT-005/BK-18L, BUT-005/BK-24L, …" */
export const variantsNamed = (p: VariantParent) =>
  p.variantCodes.length ? `${p.variantCodes.join(', ')}${p.variants > p.variantCodes.length ? ', …' : ''}` : `${p.code}/…`

/** What a document is told when a line is on a parent. */
export const pickAVariantText = (p: VariantParent) =>
  `${p.name} (${p.code}) is kept by its colours and sizes: pick one of its variants (${variantsNamed(p)}), not the item itself.`

/**
 * The same, for a document's lines before it is saved — an order, a BOM, a
 * requisition, a count, a receipt or a challan leads to stock later, so a
 * line on a parent would only be refused at the receipt or the issue. No open
 * document saved earlier can be on a parent: an item already on one can't
 * take variants (makeVariants).
 */
export async function assertNoVariantParents(db: Db, itemIds: string[]) {
  const [p] = [...(await variantParentsAmong(db, itemIds)).values()]
  if (!p) return
  throw new AppError(pickAVariantText(p), 400, 'PICK_A_VARIANT')
}

/** What a parent's Variants window shows: what it may take, and what it has. */
export async function variantsOf(db: Db, parentId: string) {
  const parent = await db.item.findUnique({
    where: { id: parentId },
    select: { id: true, code: true, name: true, type: true, categoryId: true, styleId: true, parentItemId: true, isActive: true, uom: { select: { symbol: true } } },
  })
  if (!parent) throw new AppError('That item does not exist.', 404, 'NOT_FOUND')
  const [parameters, variants, ownStock] = await Promise.all([
    parametersOfItem(db, parent),
    db.item.findMany({
      where: { parentItemId: parentId },
      orderBy: { code: 'asc' },
      select: {
        id: true,
        code: true,
        isActive: true,
        color: true,
        size: true,
        parameterValues: { select: { parameterId: true, valueId: true, value: { select: { name: true, code: true, sortOrder: true } } } },
      },
    }),
    db.stockLedger.count({ where: { itemId: parentId } }),
  ])
  // Each variant's stock on hand, our own and customers' together, for the window's column.
  const stock = variants.length
    ? await db.stockLedger.groupBy({ by: ['itemId'], where: { itemId: { in: variants.map((v) => v.id) } }, _sum: { inQty: true, outQty: true } })
    : []
  const onHand = new Map(stock.map((s) => [s.itemId, Number(s._sum.inQty ?? 0) - Number(s._sum.outQty ?? 0)]))
  return {
    parent: { ...parent, unit: parent.uom?.symbol ?? null, hasOwnStock: ownStock > 0 },
    parameters,
    variants: variants.map((v) => ({
      id: v.id,
      code: v.code,
      isActive: v.isActive,
      color: v.color,
      size: v.size,
      values: Object.fromEntries(v.parameterValues.map((pv) => [pv.parameterId, { id: pv.valueId, name: pv.value.name, code: pv.value.code }])),
      onHand: Math.round((onHand.get(v.id) ?? 0) * 1000) / 1000,
    })),
  }
}

/**
 * The documents not finished yet that name an item, by number: what would be
 * left on no colour or size if it became a parent. Each leads to stock later
 * (or holds room for it), so each is refused on a parent once it has
 * variants — one saved before would only fail at its issue or approval.
 * One query per kind of document.
 */
export async function openDocumentsOn(db: Db, itemId: string): Promise<string[]> {
  const [requisitions, adjustments, challans, receipts, enquiries, samples, extras] = await Promise.all([
    // Raised and still owed something: not refused, not closed or cancelled, not issued in full.
    db.materialRequisitionLine.findMany({
      where: { itemId, mr: { status: { not: 'REJECTED' }, closedAt: null } },
      select: { requestedQty: true, issuedQty: true, mr: { select: { mrNumber: true } } },
    }),
    // Counts and stock-ins waiting for a store manager.
    db.stockAdjustmentLine.findMany({ where: { itemId, adjustment: { status: 'PENDING' } }, select: { adjustment: { select: { adjustmentNumber: true } } } }),
    // Waiting for its value to be approved: nothing has gone out yet.
    db.jobWorkChallanLine.findMany({ where: { itemId, challan: { status: 'PENDING_APPROVAL' } }, select: { challan: { select: { challanNumber: true } } } }),
    // A customer's material received but not approved into stock.
    db.customerGRNLine.findMany({ where: { itemId, grn: { status: { in: ['DRAFT', 'SUBMITTED', 'INSPECTED'] } } }, select: { grn: { select: { grnNumber: true } } } }),
    db.purchaseEnquiryLine.findMany({ where: { itemId, enquiry: { status: { not: 'CLOSED' }, deletedAt: null } }, select: { enquiry: { select: { enquiryNumber: true } } } }),
    // A sample round's material, until the buyer has decided on the round or the request is cancelled.
    db.sampleMaterial.findMany({
      where: { itemId, round: { state: { notIn: ['APPROVED', 'REJECTED'] }, request: { cancelledAt: null } } },
      select: { round: { select: { request: { select: { number: true } } } } },
    }),
    // Extra material asked for, or approved for an MO still being made.
    db.materialExtra.findMany({
      where: { itemId, OR: [{ status: 'PENDING' }, { status: 'APPROVED', mo: { status: { notIn: ['COMPLETED', 'CLOSED'] } } }] },
      select: { number: true },
    }),
  ])
  return [
    ...new Set([
      ...requisitions.filter((l) => Number(l.issuedQty) < Number(l.requestedQty)).map((l) => l.mr.mrNumber),
      ...adjustments.map((l) => l.adjustment.adjustmentNumber),
      ...challans.map((l) => l.challan.challanNumber),
      ...receipts.map((l) => l.grn.grnNumber),
      ...enquiries.map((l) => l.enquiry.enquiryNumber),
      ...samples.map((m) => `sample ${m.round.request.number}`),
      ...extras.map((e) => e.number),
    ]),
  ]
}

/**
 * Refuses to make a parent of an item with no variants yet that already moved
 * stock, was ordered, is on a BOM or is on a document not finished yet: those
 * would belong to no colour or size. makeVariants checks it; so does an item's
 * edit with colours ticked, before the edit is saved, so a refusal leaves the
 * item just as it was.
 */
export async function assertCanBecomeParent(db: Db, item: { id: string; code: string }) {
  const refused = await parentRefusal(db, item)
  if (refused) throw refused
}

/**
 * Whether the item could become a parent, and if not, why, in words (21 Dec
 * 2026): for its Edit form, which then offers to keep it as one colour of a
 * new item instead (adoptAsColour, lib/itemMaster).
 */
export async function canBecomeParent(db: Db, item: { id: string; code: string }): Promise<{ ok: true } | { ok: false; why: string; reason: string }> {
  const refused = await parentRefusal(db, item)
  return refused ? { ok: false, why: refused.message, reason: refused.code ?? 'PARENT_IN_USE' } : { ok: true }
}

async function parentRefusal(db: Db, item: { id: string; code: string }): Promise<AppError | null> {
  const [moved, ordered, bom] = await Promise.all([
    db.stockLedger.count({ where: { itemId: item.id } }),
    db.purchaseOrderLine.count({ where: { itemId: item.id } }),
    db.bOMLine.count({ where: { componentItemId: item.id } }),
  ])
  if (moved || ordered || bom) {
    const why = [moved && 'stock entries', ordered && 'purchase order lines', bom && 'BOM lines'].filter(Boolean).join(', ')
    return new AppError(
      `${item.code} already has ${why} of its own, so it can't become a parent: they would belong to no colour or size. Set up a new item for its colours and sizes.`,
      409,
      'PARENT_IN_USE',
    )
  }
  const open = await openDocumentsOn(db, item.id)
  if (open.length) {
    const named = open.slice(0, 6).join(', ') + (open.length > 6 ? ` and ${open.length - 6} more` : '')
    return new AppError(
      `${item.code} is on ${open.length === 1 ? 'a document' : 'documents'} not finished yet: ${named}. ${open.length === 1 ? 'It' : 'They'} would be left on no colour or size. Finish, cancel or close ${open.length === 1 ? 'it' : 'them'} first, or set up a new item for its colours and sizes.`,
      409,
      'PARENT_ON_OPEN_DOCUMENTS',
    )
  }
  return null
}

/**
 * A parent's variants all vary by the same parameters (the first ones made
 * decide which): a value ticked for another parameter, or none ticked for
 * one of them, is refused.
 */
export function assertTicksFitVariants(code: string, parameters: ParameterWithValues[], used: ParameterWithValues[], ticked: Record<string, string[]>) {
  const usedIds = new Set(used.map((p) => p.id))
  for (const p of parameters) {
    const n = (ticked[p.id] ?? []).length
    if (n && !usedIds.has(p.id)) {
      throw new AppError(`${code}'s variants are set up without ${p.name.toLowerCase()}, so a ${p.name.toLowerCase()} can't be added to them now.`, 400, 'PARAMETER_NOT_USED')
    }
    if (!n && usedIds.has(p.id)) {
      throw new AppError(`Tick at least one ${p.name.toLowerCase()}: ${code}'s variants each have one.`, 400, 'PARAMETER_MISSING')
    }
  }
}

/**
 * One colour × size combination, by parameter: { [colourId]: blackId,
 * [sizeId]: size18Id } — one cell of the matrix the item form and the
 * Variants window draw (2 Dec 2026, the owner: "allow users to select
 * individual colour-size combinations instead of forcing all combinations").
 */
export type Combination = Record<string, string>

/** The combinations sent, cleaned: each an object of non-empty ids, none twice. */
export function combinationsOf(sent: unknown): Combination[] {
  if (!Array.isArray(sent)) return []
  const out = new Map<string, Combination>()
  for (const c of sent) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) continue
    const combo = Object.fromEntries(
      Object.entries(c as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1].length > 0 && e[0].length > 0),
    )
    if (!Object.keys(combo).length) continue
    out.set(
      Object.entries(combo)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}=${v}`)
        .join('&'),
      combo,
    )
  }
  return [...out.values()]
}

type Resolved = Array<{ parameter: ParameterWithValues; value: ParameterWithValues['values'][number] }>

/** "a colour and a size" */
const andList = (ps: ParameterWithValues[]) => {
  const words = ps.map((p) => `a ${p.name.toLowerCase()}`)
  return words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}` : (words[0] ?? '')
}

/**
 * Explicit combinations checked against what a parent's variants go by
 * (`used`: its variants' parameters, or — a parent with none yet — every
 * parameter its category has): each gives exactly one value of each, every
 * value its own parameter's and switched on in the Parameter Master, or one
 * the parent's variants already hold (a value switched off since). Returned
 * in the category's order, as a variant's code is made from them. A
 * combination missing one is refused, never made with a gap.
 */
export function resolveCombinations(
  code: string,
  parameters: ParameterWithValues[],
  used: ParameterWithValues[],
  combinations: Combination[],
  offButHeld: Array<{ id: string; name: string; code: string; sortOrder: number; parameterId: string }>,
  hasVariants: boolean,
): Resolved[] {
  const usedIds = new Set(used.map((p) => p.id))
  return combinations.map((combo) => {
    for (const pid of Object.keys(combo)) {
      const p = parameters.find((x) => x.id === pid)
      if (!p) throw new AppError("This category doesn't come in one of the parameters sent. Set its colours and sizes in Masters → Item Categories.", 400, 'PARAMETER_NOT_ON_CATEGORY')
      if (!usedIds.has(pid)) {
        throw new AppError(`${code}'s variants are set up without ${p.name.toLowerCase()}, so a ${p.name.toLowerCase()} can't be added to them now.`, 400, 'PARAMETER_NOT_USED')
      }
    }
    const missing = used.find((p) => !combo[p.id])
    if (missing) {
      throw new AppError(
        hasVariants
          ? `Each of ${code}'s variants has ${andList(used)}: a combination was sent without a ${missing.name.toLowerCase()}. Tick the cell for both.`
          : `Each combination needs ${andList(used)}: one was sent without a ${missing.name.toLowerCase()}. Tick the cell for both.`,
        400,
        'INCOMPLETE_COMBINATION',
      )
    }
    return used.map((p) => {
      const id = combo[p.id]
      const v = p.values.find((x) => x.id === id) ?? offButHeld.find((x) => x.id === id && x.parameterId === p.id)
      if (!v) throw new AppError(`One of the ${p.name.toLowerCase()}s ticked is not in the Parameter Master, or is switched off.`, 400, 'BAD_VALUE')
      return { parameter: p, value: v }
    })
  })
}

/**
 * The parameters a parent's variants go by, and the values they hold that are
 * switched off in the Parameter Master since, for checking what is sent.
 */
async function variantShapeOf(db: Db, parentId: string, parameters: ParameterWithValues[]) {
  const existing = await db.item.findMany({
    where: { parentItemId: parentId },
    select: { id: true, code: true, isActive: true, variantKey: true, parameterValues: { select: { parameterId: true, valueId: true } } },
  })
  // A value switched off in the Parameter Master since: still fine for the variants that already have it.
  const valuesHeld = new Set(existing.flatMap((e) => e.parameterValues.map((v) => v.valueId)))
  const offButHeld = valuesHeld.size
    ? await db.parameterValue.findMany({
        where: { id: { in: [...valuesHeld] }, isActive: false },
        select: { id: true, name: true, code: true, sortOrder: true, parameterId: true },
      })
    : []
  // A parent's variants all vary by the same parameters: the first ones made decide which.
  const theirs = existing.length ? parameters.filter((p) => existing[0].parameterValues.some((v) => v.parameterId === p.id)) : null
  return { existing, offButHeld, theirs }
}

/**
 * The combinations sent with an item's form, checked before the item is
 * saved (lib/itemMaster itemBeforeSave), so a refusal leaves the item as it
 * was: for a parent, against its variants; for an item with none yet, against
 * every parameter its category has. Returns the parameters they go by.
 */
/**
 * What a parent with no variants yet goes by, from the combinations sent
 * (21 Dec 2026, the owner: a label needs its size, its colour optional): the
 * parameters they carry, in the category's order — a size alone, or a colour
 * and a size. All of them alike, since a parent's variants all go by the same;
 * a colour can be given to them later (the Edit form's "add colour").
 */
export function shapeOfCombinations(parameters: ParameterWithValues[], combinations: Combination[]): ParameterWithValues[] {
  const kind = (c: Combination) => parameters.filter((p) => c[p.id]).map((p) => p.id).join('+')
  if (!combinations.length) return parameters
  const first = kind(combinations[0])
  if (combinations.some((c) => kind(c) !== first)) {
    throw new AppError(
      'Some of the combinations ticked have a colour and some do not. Tick them all the same way: each with its colour and size, or each by its size alone.',
      400,
      'MIXED_COMBINATIONS',
    )
  }
  const used = parameters.filter((p) => combinations[0][p.id])
  return used.length ? used : parameters
}

export async function assertCombinationsFor(db: Db, item: { id?: string; code?: string }, categoryId: string, combinations: Combination[]) {
  const parameters = await parametersOfCategory(db, categoryId)
  if (!parameters.length) throw new AppError("This category doesn't come in colours or sizes. Set them in Masters → Item Categories.", 400, 'NO_PARAMETERS')
  const shape = item.id ? await variantShapeOf(db, item.id, parameters) : { existing: [], offButHeld: [], theirs: null }
  const used = shape.theirs ?? shapeOfCombinations(parameters, combinations)
  resolveCombinations(item.code ?? 'The item', parameters, used, combinations, shape.offButHeld, Boolean(shape.theirs))
  return used
}

/**
 * Makes a parent's variants: one for each combination of the values ticked
 * (two colours × three sizes = six), and/or exactly the combinations sent
 * (2 Dec 2026: the matrix's cells — Black 18L and Navy 24L make those two
 * and no more), skipping any it already has. All of them or none: one
 * transaction. Each takes the parent's name, unit, HSN, rate, sticker
 * settings and buying units; its stock levels are its own. Nothing here
 * removes a variant: one no longer wanted is switched off.
 */
export async function makeVariants(parentId: string, ticked: Record<string, string[]>, combinations: Combination[] = []) {
  return prisma.$transaction((tx) => makeVariantsIn(tx, parentId, ticked, combinations), { timeout: 60_000, maxWait: 15_000 })
}

/**
 * Variants unticked or ticked again on the matrix (2 Dec 2026, the owner:
 * "untick an existing colour"): switched off or back on, never removed — a
 * switched-off variant keeps its code, stock and history and is listed
 * faded. By variant id.
 */
export interface VariantSwitch {
  off: string[]
  on: string[]
}

/** What was sent as variants to switch, cleaned: ids only, none twice. */
export function switchOf(sent: unknown): VariantSwitch {
  const ids = (x: unknown) => (Array.isArray(x) ? [...new Set(x.filter((s): s is string => typeof s === 'string' && s.length > 0))] : [])
  const o = sent && typeof sent === 'object' ? (sent as Record<string, unknown>) : {}
  return { off: ids(o.off), on: ids(o.on) }
}
export const hasSwitch = (s: VariantSwitch) => s.off.length + s.on.length > 0

/**
 * Checks the variants to switch before anything is saved: each one of this
 * parent's own variants, none both off and on. (A variant is switched off
 * with its stock on hand, as the Variants window always allowed: it is no
 * longer offered, and its stock and history stay.)
 */
export async function assertSwitchable(db: Db, parentId: string, sw: VariantSwitch) {
  if (!hasSwitch(sw)) return
  if (sw.off.some((id) => sw.on.includes(id))) throw new AppError('A variant was sent to be switched both off and on. Tick or untick it once.', 400, 'SWITCH_BOTH')
  const ids = [...sw.off, ...sw.on]
  const mine = await db.item.count({ where: { id: { in: ids }, parentItemId: parentId } })
  if (mine !== ids.length) throw new AppError('One of the variants to switch off or on is not one of this item’s. Open the item again and retry.', 400, 'NOT_ITS_VARIANT')
}

/** Switches a parent's variants off and on, in the transaction given; returns the ones changed. */
export async function switchVariantsIn(tx: Prisma.TransactionClient, parentId: string, sw: VariantSwitch) {
  await assertSwitchable(tx, parentId, sw)
  const pick = (ids: string[], isActive: boolean) =>
    ids.length ? tx.item.findMany({ where: { id: { in: ids }, parentItemId: parentId, isActive }, select: { id: true, code: true } }) : Promise.resolve([])
  // Only the ones not already so: switching an inactive one off again changes nothing.
  const [off, on] = await Promise.all([pick(sw.off, true), pick(sw.on, false)])
  if (off.length) await tx.item.updateMany({ where: { id: { in: off.map((v) => v.id) } }, data: { isActive: false } })
  if (on.length) await tx.item.updateMany({ where: { id: { in: on.map((v) => v.id) } }, data: { isActive: true } })
  return { switchedOff: off, switchedOn: on }
}

/**
 * A parameter added to the variants a parent has (2 Dec 2026, the owner:
 * BUT-001 was made by size only, then needed colours too): { [colourId]:
 * whiteId } — the one value its variants made so far are of that parameter.
 * Each is given it, keeping its record, stock and history; its code is made
 * again as a new one's would be (BUT-001/14L → BUT-001/WH-14L) unless it was
 * changed by hand.
 */
export type Extension = Record<string, string>

/** What was sent as an extension, cleaned: one non-empty value id per parameter id. */
export function extensionOf(sent: unknown): Extension {
  if (!sent || typeof sent !== 'object' || Array.isArray(sent)) return {}
  return Object.fromEntries(
    Object.entries(sent as Record<string, unknown>).filter((e): e is [string, string] => e[0].length > 0 && typeof e[1] === 'string' && e[1].length > 0),
  )
}
export const hasExtension = (e: Extension) => Object.keys(e).length > 0

/**
 * Checks an extension before anything is saved, and works out what it does:
 * each parameter its category's and not one its variants go by yet, each
 * value its own parameter's and switched on, and the parent with variants to
 * give it to. Returns each variant's new key, code, colour and size.
 */
export async function planExtension(db: Db, parentId: string, extension: Extension) {
  const parent = await db.item.findUnique({ where: { id: parentId }, select: { id: true, code: true, categoryId: true, parentItemId: true } })
  if (!parent) throw new AppError('That item does not exist.', 404, 'NOT_FOUND')
  if (parent.parentItemId) throw new AppError(`${parent.code} is a variant itself: its colours and sizes are set on its parent.`, 400, 'VARIANT_OF_VARIANT')
  const parameters = await parametersOfCategory(db, parent.categoryId)
  const existing = await db.item.findMany({
    where: { parentItemId: parentId },
    orderBy: { code: 'asc' },
    select: { id: true, code: true, color: true, size: true, parameterValues: { select: { parameterId: true, valueId: true, value: { select: { code: true } } } } },
  })
  if (!existing.length) throw new AppError(`${parent.code} has no variants yet to give a colour or size to. Tick its cells instead.`, 400, 'NO_VARIANTS_TO_EXTEND')
  const added = Object.entries(extension).map(([pid, vid]) => {
    const p = parameters.find((x) => x.id === pid)
    if (!p) throw new AppError("This category doesn't come in one of the parameters sent. Set its colours and sizes in Masters → Item Categories.", 400, 'PARAMETER_NOT_ON_CATEGORY')
    if (existing.some((e) => e.parameterValues.some((v) => v.parameterId === pid))) {
      throw new AppError(`${parent.code}'s variants have a ${p.name.toLowerCase()} already.`, 400, 'PARAMETER_ALREADY_USED')
    }
    const v = p.values.find((x) => x.id === vid)
    if (!v) throw new AppError(`The ${p.name.toLowerCase()} picked is not in the Parameter Master, or is switched off.`, 400, 'BAD_VALUE')
    return { parameter: p, value: v }
  })
  // In the category's order, as makeVariants codes a variant.
  const order = (pid: string) => {
    const i = parameters.findIndex((p) => p.id === pid)
    return i < 0 ? parameters.length : i
  }
  const sorted = <T extends { parameterId: string }>(xs: T[]) => [...xs].sort((a, b) => order(a.parameterId) - order(b.parameterId))
  const madeCode = (vals: Array<{ code: string }>) => `${parent.code}/${vals.map((v) => v.code).join('-')}`
  return {
    parent,
    added,
    variants: existing.map((e) => {
      const had = e.parameterValues.map((v) => ({ parameterId: v.parameterId, valueId: v.valueId, code: v.value.code }))
      const all = sorted([...had, ...added.map((a) => ({ parameterId: a.parameter.id, valueId: a.value.id, code: a.value.code }))])
      const of = (paramCode: string) => added.find((x) => x.parameter.code === paramCode)?.value.name
      return {
        id: e.id,
        code: e.code,
        // A code changed by hand is left as it is.
        newCode: e.code === madeCode(sorted(had)) ? madeCode(all) : e.code,
        variantKey: variantKeyOf(all.map((v) => v.valueId)),
        color: of('COLOUR') ?? e.color,
        size: of('SIZE') ?? e.size,
      }
    }),
  }
}

/** Gives a parent's variants the values sent, in the transaction given; returns the ones changed. */
export async function extendVariantsIn(tx: Prisma.TransactionClient, parentId: string, extension: Extension) {
  if (!hasExtension(extension)) return []
  await tx.$queryRaw`SELECT id FROM ld_erp.items WHERE id = ${parentId} FOR UPDATE`
  const plan = await planExtension(tx, parentId, extension)
  // "White", "White · 24L": what each was given, for the message and its audit row.
  const given = plan.added.map((a) => a.value.name).join(' · ')
  const out: Array<{ id: string; code: string; newCode: string; given: string }> = []
  for (const v of plan.variants) {
    if (v.newCode !== v.code) {
      const clash = await tx.item.findFirst({ where: { code: v.newCode, NOT: { id: v.id } }, select: { id: true } })
      if (clash) throw new AppError(`Code ${v.newCode} is already another item's. Change a value's code in the Parameter Master.`, 409, 'CODE_TAKEN')
    }
    await tx.itemParameterValue.createMany({ data: plan.added.map((a) => ({ itemId: v.id, parameterId: a.parameter.id, valueId: a.value.id })) })
    await tx.item.update({ where: { id: v.id }, data: { code: v.newCode, variantKey: v.variantKey, color: v.color, size: v.size } })
    out.push({ id: v.id, code: v.code, newCode: v.newCode, given })
  }
  return out
}

/**
 * Everything a Save on the matrix asks of a parent, in one transaction: a
 * colour or size given to the variants it has (`extend`), the new variants
 * (values ticked, cells ticked) and the ones switched off or on. A refusal in
 * any part leaves all of it as it was.
 */
export async function changeVariants(
  parentId: string,
  opts: { ticked?: Record<string, string[]>; combinations?: Combination[]; switch?: VariantSwitch; extend?: Extension },
) {
  const ticked = opts.ticked ?? {}
  const combinations = opts.combinations ?? []
  const sw = opts.switch ?? { off: [], on: [] }
  const extend = opts.extend ?? {}
  const toMake = Object.values(ticked).some((ids) => ids.length > 0) || combinations.length > 0
  return prisma.$transaction(
    async (tx) => {
      // First, so the new cells are checked against the parameters its variants go by after it.
      const extended = await extendVariantsIn(tx, parentId, extend)
      const made = toMake || (!hasSwitch(sw) && !extended.length) ? await makeVariantsIn(tx, parentId, ticked, combinations) : null
      const switched = await switchVariantsIn(tx, parentId, sw)
      const parent = made?.parent ?? (await tx.item.findUniqueOrThrow({ where: { id: parentId }, select: { id: true, code: true, name: true } }))
      return { parent, extended, made: made?.made ?? [], already: made?.already ?? [], ...switched }
    },
    { timeout: 60_000, maxWait: 15_000 },
  )
}

/**
 * makeVariants inside a transaction already open: a new item and the
 * variants ticked on its form are saved in one (lib/itemMaster saveNewItem),
 * so a refusal here leaves no parent without its variants.
 */
export async function makeVariantsIn(tx: Prisma.TransactionClient, parentId: string, ticked: Record<string, string[]>, combinations: Combination[] = []) {
  // One parent's variants are made one request at a time.
  await tx.$queryRaw`SELECT id FROM ld_erp.items WHERE id = ${parentId} FOR UPDATE`
  const parent = await tx.item.findUnique({ where: { id: parentId }, include: { buyUnits: true, category: { select: { name: true } } } })
  if (!parent) throw new AppError('That item does not exist.', 404, 'NOT_FOUND')
  if (parent.parentItemId) throw new AppError(`${parent.code} is a variant itself: its colours and sizes are set on its parent.`, 400, 'VARIANT_OF_VARIANT')
  // A finished good's variants are its style's colours (8 Dec 2026): it needs its style.
  if (parent.type === 'FINISHED_GOOD' && !parent.styleId) throw new AppError("A finished good's colours come from its style: pick its style first.", 400, 'FG_VARIANTS')
  if (!parent.isActive) throw new AppError(`${parent.code} is switched off. Switch it on first.`, 400, 'ITEM_INACTIVE')

  const parameters = await parametersOfItem(tx, parent)
  if (!parameters.length || !parameters.some((p) => p.values.length)) {
    throw new AppError(
      parent.type === 'FINISHED_GOOD'
        ? "None of the style's colours is in Masters → Parameters → Colour. Pick its colours on the style first."
        : `${parent.category.name} has no colours or sizes set. Choose its parameters in Masters → Item Categories first.`,
      400,
      'NO_PARAMETERS',
    )
  }

  const { existing, offButHeld, theirs } = await variantShapeOf(tx, parentId, parameters)
  const asked = combinationsOf(combinations)
  const anyTicked = Object.values(ticked).some((ids) => ids.length > 0)
  /*
   * The parameters its variants go by: the ones they have already; for a
   * parent with none yet, the ones the combinations sent carry (a cell of the
   * matrix is a colour and a size; a label's size can come alone), else the
   * ones ticked.
   */
  const used = theirs ?? (asked.length ? shapeOfCombinations(parameters, asked) : parameters.filter((p) => (ticked[p.id] ?? []).length > 0))
  if (!used.length) throw new AppError('Tick at least one value.', 400, 'NOTHING_TICKED')

  let combos: Resolved[] = []
  // Ticked values, as before: checked whenever they are sent, or when nothing at all is.
  if (anyTicked || !asked.length) {
    assertTicksFitVariants(parent.code, parameters, used, ticked)
    // Each value ticked, checked against the master: its own parameter's, and in use.
    const chosen = used.map((p) => {
      const ids = [...new Set(ticked[p.id])]
      return ids.map((id) => {
        const v = p.values.find((x) => x.id === id) ?? offButHeld.find((x) => x.id === id && x.parameterId === p.id)
        if (!v) throw new AppError(`One of the ${p.name.toLowerCase()}s ticked is not in the Parameter Master, or is switched off.`, 400, 'BAD_VALUE')
        return { parameter: p, value: v }
      })
    })
    // Every combination: two colours × three sizes is six.
    combos = [[]]
    for (const list of chosen) combos = combos.flatMap((c) => list.map((v) => [...c, v]))
  }
  // Exactly the combinations sent, each checked whole.
  combos.push(...resolveCombinations(parent.code, parameters, used, asked, offButHeld, existing.length > 0))

  // An item that already moved stock as itself would leave that stock under no colour or size.
  if (!existing.length) await assertCanBecomeParent(tx, { id: parentId, code: parent.code })

  // The same combination sent twice (ticked and as a cell) is made once.
  const seen = new Set<string>()
  combos = combos.filter((c) => {
    const k = variantKeyOf(c.map((x) => x.value.id))
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })

  const keys = new Map(existing.map((e) => [e.variantKey, e]))
  const made: Array<{ id: string; code: string }> = []
  const already: Array<{ id: string; code: string; isActive: boolean }> = []
  for (const combo of combos) {
    const key = variantKeyOf(combo.map((c) => c.value.id))
    const had = keys.get(key)
    if (had) {
      already.push({ id: had.id, code: had.code, isActive: had.isActive })
      continue
    }
    const code = `${parent.code}/${combo.map((c) => c.value.code).join('-')}`
    const clash = await tx.item.findUnique({ where: { code }, select: { id: true } })
    if (clash) throw new AppError(`Code ${code} is already another item's. Change a value's code in the Parameter Master.`, 409, 'CODE_TAKEN')
    const of = (paramCode: string) => combo.find((c) => c.parameter.code === paramCode)?.value.name ?? null
    const v = await tx.item.create({
      data: {
        code,
        name: parent.name,
        description: parent.description,
        type: parent.type,
        categoryId: parent.categoryId,
        uomId: parent.uomId,
        departmentId: parent.departmentId,
        hsnCode: parent.hsnCode,
        taxRateId: parent.taxRateId,
        tdsSectionId: parent.tdsSectionId,
        standardRate: parent.standardRate,
        designNo: parent.designNo,
        // Copied from its values, so every screen that shows an item's colour shows these.
        color: of('COLOUR') ?? parent.color,
        size: of('SIZE'),
        // A finished good's variant is its style in that colour: still found as style + colour (8 Dec 2026).
        styleId: parent.styleId,
        imageUrl: parent.imageUrl,
        packType: parent.packType,
        packQty: parent.packQty,
        contentQty: parent.contentQty,
        contentUnit: parent.contentUnit,
        labelCopies: parent.labelCopies,
        decimalPlaces: parent.decimalPlaces,
        parentItemId: parent.id,
        variantKey: key,
        parameterValues: { create: combo.map((c) => ({ parameterId: c.parameter.id, valueId: c.value.id })) },
        buyUnits: { create: parent.buyUnits.map((u) => ({ uomId: u.uomId, factor: u.factor, isDefault: u.isDefault })) },
      },
      select: { id: true, code: true },
    })
    made.push(v)
  }
  return { parent: { id: parent.id, code: parent.code, name: parent.name }, made, already }
}

/** A parent renamed: its variants carry its name, so they follow. */
export async function followParentName(db: Db, parentId: string, name: string) {
  await db.item.updateMany({ where: { parentItemId: parentId, NOT: { name } }, data: { name } })
}

/**
 * A parent's GST classification, so every variant carries the same one (a
 * colour or size never changes what an item is taxed as). Called on every
 * save of a parent item, not only when these actually changed, so simply
 * reopening and saving a parent is also how an older variant — given its own
 * copy when it was made, before the parent's HSN code was ever set — is
 * brought back into line (the owner, 17 Dec 2026: a colour's own item still
 * had no HSN code after the main item was given one).
 */
export async function followParentTax(
  db: Db,
  parentId: string,
  fields: { hsnCode: string | null; taxRateId: string | null; tdsSectionId: string | null },
) {
  // `{ not: value }` alone still isn't enough when a variant has no value
  // yet (null) and the parent's is being set for the first time (non-null):
  // SQL's `column <> value` is NULL, not true, when the column is actually
  // null, so that variant never counted as "different" and was skipped. An
  // explicit `OR column IS NULL` alongside catches that case too.
  const differsFrom = (field: 'hsnCode' | 'taxRateId' | 'tdsSectionId', value: string | null) =>
    value === null ? { [field]: { not: null } } : { OR: [{ [field]: { not: value } }, { [field]: null }] }
  await db.item.updateMany({
    where: {
      parentItemId: parentId,
      OR: [differsFrom('hsnCode', fields.hsnCode), differsFrom('taxRateId', fields.taxRateId), differsFrom('tdsSectionId', fields.tdsSectionId)],
    },
    data: fields,
  })
}

/** A value renamed: the variants made with it show the new name, as a colour or size. */
export async function followValueName(db: Db, valueId: string) {
  const v = await db.parameterValue.findUnique({ where: { id: valueId }, select: { name: true, parameter: { select: { code: true } } } })
  if (!v) return
  const field = v.parameter.code === 'COLOUR' ? 'color' : v.parameter.code === 'SIZE' ? 'size' : null
  if (!field) return
  await db.item.updateMany({ where: { parameterValues: { some: { valueId } } }, data: { [field]: v.name } })
}

/**
 * A value's short code made from its name, when none is typed (1 Dec 2026,
 * the owner: "keep short code optional"): one word gives its first three
 * letters (Black → BLA, 24L → 24L), several give the first letter of each,
 * a number kept whole (Sky Blue → SB, 58 inch → 58I). Capitals and digits
 * only, at most 12, as a typed code must be.
 *
 * One word with a digit in it is a shade or size number, kept whole (21 Dec
 * 2026, the owner: shade 1630B was coded 1632, the next free code after
 * 1630A's 163, so FAB-025/1632 read as another shade): 1630B → 1630B,
 * 40013 → 40013, 24L → 24L.
 */
export function valueCodeFrom(name: string): string {
  const words = name.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean)
  const stem =
    words.length === 1
      ? /\d/.test(words[0])
        ? words[0]
        : words[0].slice(0, 3)
      : words.map((w) => (/^\d/.test(w) ? w.match(/^\d+/)![0] : w[0])).join('')
  return (stem || 'V').slice(0, 9)
}

/**
 * The code for a new value of a parameter: made from its name, with 2, 3…
 * on the end when another value of that parameter has it already (Black →
 * BLA, Blue → BLU, Blanket → BLA2). Read from the values themselves; the
 * database keeps a parameter's codes unique, so two saves at the same instant
 * cannot both keep one.
 */
export async function nextValueCode(db: Db, parameterId: string, name: string): Promise<string> {
  const stem = valueCodeFrom(name)
  const taken = new Set(
    (await db.parameterValue.findMany({ where: { parameterId, code: { startsWith: stem, mode: 'insensitive' } }, select: { code: true } })).map((v) =>
      v.code.toUpperCase(),
    ),
  )
  let code = stem
  for (let n = 2; taken.has(code); n += 1) code = `${stem}${n}`.slice(0, 12)
  return code
}

/**
 * Every row anywhere that points at an item, counted by table: what keeps a
 * variant from being deleted (lib/recordUses — its own buy units and
 * colour/size values go with it).
 */
export const usesOfItem = (db: Db, itemId: string) => usesOfRecord(db, 'items', itemId)

/**
 * Deletes a variant for good (2 Dec 2026, the owner: "give delete option also
 * so user can delete variants"): only one never used — no stock, no document,
 * no BOM, nothing anywhere pointing at it — so no history is lost. One that is
 * used is refused, named where, and can still be switched off.
 */
export async function deleteVariant(parentId: string, variantId: string) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM ld_erp.items WHERE id = ${parentId} FOR UPDATE`
      const v = await tx.item.findUnique({
        where: { id: variantId },
        select: { id: true, code: true, name: true, parentItemId: true, isActive: true, variantKey: true, color: true, size: true },
      })
      if (!v || v.parentItemId !== parentId) throw new AppError('That variant is not one of this item’s. Open the item again and retry.', 404, 'NOT_ITS_VARIANT')
      const uses = await usesOfItem(tx, variantId)
      if (uses.length) {
        const words = uses.map((u) => u.label)
        throw new AppError(
          `${v.code} is used (${words.join(', ')}), so it can’t be deleted — its history must stay. Switch it off instead.`,
          409,
          'VARIANT_IN_USE',
        )
      }
      await tx.item.delete({ where: { id: variantId } })
      return v
    },
    { timeout: 30_000, maxWait: 15_000 },
  )
}
