import type { Prisma } from '@prisma/client'
import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { createItemSchema } from '../schemas/master.schemas'
import { assertItemFitsCategory, groupOfCategory } from '../services/itemGroups.service'
import { packUnitOnSave } from '../services/package.service'
import { typeFitsGroup, type ItemGroup } from '@ld-erp/shared'
import { assertUniqueFields } from './crud'
import { assertItemStyleColorValid, rethrowItemStyleColorClash } from './itemStyleColor'
import { cleanColour, cleanDesignNo, isFabricCategory, isThreadCategory, ITEM_SHADE } from './fabric'
import {
  assertCanBecomeParent,
  assertCombinationsFor,
  assertSwitchable,
  assertTickable,
  assertTicksFitVariants,
  canBecomeParent,
  changeVariants,
  combinationsOf,
  extensionOf,
  followParentName,
  followParentTax,
  hasExtension,
  hasSwitch,
  makeVariantsIn,
  parametersOfCategory,
  planExtension,
  resolveCombinations,
  shapeOfCombinations,
  styleColourParameters,
  switchOf,
  tickedOf,
  variantKeyOf,
} from './variants'
import { writeAuditLog } from './audit'
import type { AuthRequest } from '../middleware/auth'
import { CODE_ATTEMPTS, isDuplicateCode, isGeneratedCode, nextMasterCode } from './masterCode'

/**
 * The item master's own rules for adding an item, in one place: Masters →
 * Items (the CRUD factory in master.routes) and a sample's quick-add of a
 * material both go through them, so an item made from a sample request is
 * coded, named and filed exactly as one made in the masters.
 */

/**
 * What an item is sent back with.
 *
 * - taxRate travels with the item so an order form can fill the GST in from
 *   the item itself. Without it the purchase order screen read
 *   `item.taxRate.rate`, found nothing, and left the field blank for someone
 *   to type from memory — and a rate typed from memory is the one thing the
 *   business rules say must never happen. The alternative source, the tax
 *   rate list in Settings, needs a permission a purchase clerk does not have.
 * - The category's parent too, so the form can show a sub-category under the
 *   main one it belongs to.
 * - The style, for a finished good: which garment it is, with the colours it
 *   comes in.
 */
export const itemInclude = {
  category: { include: { parent: true } },
  uom: true,
  taxRate: true,
  department: { select: { id: true, name: true, code: true } },
  style: { select: { id: true, code: true, name: true, colors: true } },
  tdsSection: { select: { id: true, section: true, label: true } },
  // A variant's parent, and how many variants a parent has (lib/variants).
  parentItem: { select: { id: true, code: true, name: true } },
  _count: { select: { variants: true } },
  // A variant's parameters other than Colour and Size (a fabric's Width), for its shade.
  parameterValues: ITEM_SHADE.parameterValues,
  // The packs it is bought in (1 Box = 20 pcs), the usual one first.
  buyUnits: {
    select: { id: true, factor: true, isDefault: true, uom: { select: { id: true, name: true, symbol: true, decimalPlaces: true } } },
    orderBy: [{ isDefault: 'desc' as const }, { factor: 'asc' as const }],
  },
}

/*
 * An item's department is its category's: the sub-category's own, or else its
 * main category's. The item form does not ask for it. Worked out when an item
 * is added, and again when its category changes; a department sent on purpose
 * is kept, and so is one an item already has while its category stays.
 */
export async function departmentFromCategory(
  data: Record<string, unknown>,
  before?: Record<string, unknown>,
) {
  if (data.departmentId !== undefined || typeof data.categoryId !== 'string') return data
  if (before && before.categoryId === data.categoryId && before.departmentId) return data
  const category = await prisma.itemCategory.findUnique({
    where: { id: data.categoryId },
    select: { departmentId: true, parent: { select: { departmentId: true } } },
  })
  return { ...data, departmentId: category?.departmentId ?? category?.parent?.departmentId ?? null }
}

/**
 * The checks an item needs that a schema cannot make, on adding and on
 * editing. Its type has to fit its category's tab. A finished good is one style in one colour, and the colour must be
 * one of that style's own. Checked here because it needs the style looked up,
 * which a schema cannot do. On an edit the saved type, style and colour stand
 * in for whatever the edit leaves out.
 */
/**
 * The type a category gives a new item: its group's one — a finished good, a
 * semi-finished piece, a fixed asset — and among raw materials what the
 * sub-category's items already are, else what its name says (Trims, Packing
 * Material, Consumables), else a raw material.
 */
async function typeForCategory(categoryId: string, group: ItemGroup): Promise<string> {
  if (group === 'FINISHED_GOODS') return 'FINISHED_GOOD'
  if (group === 'SEMI_FINISHED') return 'SEMI_FINISHED'
  if (group === 'FIXED_ASSETS') return 'FIXED_ASSET'
  if (group === 'EXPENSES') return 'CONSUMABLE'
  const like = await prisma.item.findFirst({
    where: { categoryId, isActive: true, type: { in: ['RAW_MATERIAL', 'TRIM', 'PACKING_MATERIAL', 'CONSUMABLE'] } },
    orderBy: { createdAt: 'desc' },
    select: { type: true },
  })
  if (like) return like.type
  const cat = await prisma.itemCategory.findUnique({ where: { id: categoryId }, select: { name: true, parent: { select: { name: true } } } })
  const said = `${cat?.name ?? ''} ${cat?.parent?.name ?? ''}`
  if (/trim|button|zip|label|tag|lace|elastic|accessor|fastener/i.test(said)) return 'TRIM'
  if (/pack|carton|poly ?bag|tape/i.test(said)) return 'PACKING_MATERIAL'
  if (/consumable|spare|stationer/i.test(said)) return 'CONSUMABLE'
  return 'RAW_MATERIAL'
}

/**
 * The item's type from its category, when it was not sent: a new item takes
 * the category's; an item moved to a category of another group takes the new
 * one's; otherwise it keeps its own (a trim stays a trim). A type sent is kept,
 * and checked against the category as before.
 */
async function typeFromCategory(data: Record<string, unknown>, before?: Record<string, unknown>) {
  if (data.type) return data
  const categoryId = (data.categoryId ?? before?.categoryId) as string | undefined
  if (!categoryId) return data
  const found = await groupOfCategory(categoryId)
  if (!found) return data
  const kept = before?.type as string | undefined
  if (kept && typeFitsGroup(kept, found.group)) return data
  return { ...data, type: await typeForCategory(categoryId, found.group) }
}

/**
 * An item's rules on adding and editing (itemRules below), and the colours
 * and sizes ticked on its form (1 Dec 2026): kept off the item itself and
 * checked here, before it is saved, so that itemAfterSave can make its
 * variants. A parent's colour and size are its variants', so it has none of
 * its own for the ones they vary by.
 */
export async function itemBeforeSave(
  data: Record<string, unknown>,
  before?: Record<string, unknown>,
): Promise<{ data: Record<string, unknown>; onSaveError: (err: unknown) => void }> {
  const { variantValues, variantCombinations, variantSwitch, variantExtend, variantAdopt, variantColours, ...rest } = data
  /*
   * A finished good is its style, one item, its colours its variants (8 Dec
   * 2026): made with the colours ticked on its form, or one that has them
   * already. It has no colour of its own; each colour is checked here, so a
   * refusal leaves nothing saved.
   */
  const colours = coloursOf(variantColours)
  const fgParent =
    colours.length > 0 ||
    (before?.type === 'FINISHED_GOOD' && !before?.color && !before?.parentItemId && !!before?.id && (await prisma.item.count({ where: { parentItemId: String(before.id) } })) > 0)
  // "Sticker package" picked from Units of Measure: its kind follows from the unit's name.
  const out = await itemRules(packUnitOnSave(rest, before), before, { fgParent })
  if (colours.length) {
    if (String(out.data.type ?? before?.type ?? '') !== 'FINISHED_GOOD') throw new AppError("A style's colours are for a finished good. File the item under Finished Goods.", 400, 'COLOURS_NOT_FG')
    if (before?.parentItemId) throw new AppError('A variant has no variants of its own: its colours are set on its item.', 400, 'VARIANT_OF_VARIANT')
    /*
     * One made the old way, the style in one colour, given more of the
     * style's colours on Edit (8 Dec 2026, the owner: use the item already
     * made): it becomes the style's item, its own colour a variant too — only
     * while nothing is booked against it as itself, which would be left on no
     * colour. Checked now, so a refusal leaves it as it was.
     */
    if (before?.color) {
      await assertCanBecomeParent(prisma, { id: String(before.id), code: String(before.code) })
      await fgColourValues(String(out.data.styleId), withOwnColour(String(before.color), colours), String(before.id))
    } else {
      await fgColourValues(String(out.data.styleId), colours, before?.id ? String(before.id) : undefined)
    }
    return { ...out, data: { ...out.data, color: null } }
  }
  const ticked = tickedOf(variantValues)
  // The cells ticked on the colour × size matrix (2 Dec 2026): exactly those are made.
  const combos = combinationsOf(variantCombinations)
  /*
   * Its variants unticked or ticked again on Edit (2 Dec 2026): switched off
   * or on when the item is saved, never removed. Checked now, so a refusal
   * leaves the edit unsaved.
   */
  const sw = switchOf(variantSwitch)
  if (hasSwitch(sw)) {
    if (!before?.id) throw new AppError('A new item has no variants to switch off or on yet.', 400, 'NOTHING_TO_SWITCH')
    await assertSwitchable(prisma, String(before.id), sw)
  }
  /*
   * A colour or size given to the variants it has (2 Dec 2026: made by size
   * only, now in colours too). Checked now, with the new cells against the
   * parameters its variants go by after it, so a refusal leaves the edit unsaved.
   */
  const extend = extensionOf(variantExtend)
  if (hasExtension(extend)) {
    if (!before?.id) throw new AppError('A new item has no variants to give a colour or size to yet.', 400, 'NOTHING_TO_EXTEND')
    const plan = await planExtension(prisma, String(before.id), extend)
    if (Object.keys(ticked).length) throw new AppError('Tick the new colours and sizes as cells on the matrix.', 400, 'TICKED_WITH_EXTEND')
    if (combos.length) {
      const parameters = await parametersOfCategory(prisma, String(out.data.categoryId ?? before.categoryId ?? ''))
      const first = await prisma.item.findFirst({ where: { parentItemId: String(before.id) }, select: { parameterValues: { select: { parameterId: true } } } })
      const goBy = new Set([...(first?.parameterValues.map((v) => v.parameterId) ?? []), ...plan.added.map((a) => a.parameter.id)])
      resolveCombinations(String(before.code), parameters, parameters.filter((p) => goBy.has(p.id)), combos, [], true)
    }
    return out
  }
  /*
   * An item with stock, orders or documents of its own, given colours on its
   * Edit (21 Dec 2026, the owner): it stays just as it is, as one of them —
   * the one picked as its own — under a new item made for them all, and the
   * colours ticked are added beside it (adoptAsColour, after the save).
   * Checked now, so a refusal leaves the edit unsaved.
   */
  const adopt = combinationsOf([variantAdopt])[0]
  if (adopt && combos.length) {
    if (!before?.id) throw new AppError('A new item has nothing of its own to keep: tick its colours and sizes as usual.', 400, 'NOTHING_TO_ADOPT')
    if (before.parentItemId) throw new AppError('A variant has no variants of its own: its colours and sizes are set on its parent.', 400, 'VARIANT_OF_VARIANT')
    if (String(out.data.type ?? before.type ?? '') === 'FINISHED_GOOD') throw new AppError("A finished good's colours and sizes come from its style.", 400, 'FG_VARIANTS')
    if ((out.data.isActive ?? before.isActive) === false) throw new AppError('Tick Active to make its colours and sizes.', 400, 'ITEM_INACTIVE')
    if (Object.keys(ticked).length) throw new AppError('Tick the new colours and sizes as cells on the matrix.', 400, 'TICKED_WITH_ADOPT')
    if (await prisma.item.count({ where: { parentItemId: String(before.id) } })) throw new AppError(`${before.code} has colours already: add more in its Colours & sizes.`, 400, 'ALREADY_PARENT')
    const parameters = await parametersOfCategory(prisma, String(out.data.categoryId ?? before.categoryId ?? ''))
    const goBy = shapeOfCombinations(parameters, combos)
    const missing = goBy.find((p) => !adopt[p.id])
    if (missing) throw new AppError(`Pick which ${missing.name.toLowerCase()} ${before.code} itself is.`, 400, 'ADOPT_INCOMPLETE')
    if (Object.keys(adopt).some((pid) => !goBy.some((p) => p.id === pid))) {
      throw new AppError(`${before.code}'s own colour and size must be the same kind as the ones ticked.`, 400, 'ADOPT_SHAPE')
    }
    const own = resolveCombinations(String(before.code), parameters, goBy, [adopt], [], false)[0]
    resolveCombinations(String(before.code), parameters, goBy, combos, [], false)
    const name = adoptedName(String(out.data.name ?? before.name), own)
    const taken = await prisma.item.findFirst({ where: { name: { equals: name, mode: 'insensitive' }, NOT: { id: String(before.id) } }, select: { code: true } })
    if (taken) throw new AppError(`${name} is already another item (${taken.code}): its colours go there. A second item of that name is not made.`, 409, 'ADOPT_NAME_TAKEN')
    return out
  }
  if (!Object.keys(ticked).length && !combos.length) return out
  if (before?.parentItemId) throw new AppError('A variant has no variants of its own: its colours and sizes are set on its parent.', 400, 'VARIANT_OF_VARIANT')
  if (String(out.data.type ?? before?.type ?? '') === 'FINISHED_GOOD') throw new AppError("A finished good's colours and sizes come from its style.", 400, 'FG_VARIANTS')
  if ((out.data.isActive ?? before?.isActive) === false) throw new AppError('Tick Active to make its colours and sizes.', 400, 'ITEM_INACTIVE')
  const categoryId = String(out.data.categoryId ?? before?.categoryId ?? '')
  const used = [...(await assertTickable(prisma, categoryId, ticked))]
  if (combos.length) {
    // Each cell checked whole, before anything is saved: for a parent against its variants, else against its category.
    for (const p of await assertCombinationsFor(prisma, { id: before?.id ? String(before.id) : undefined, code: before?.code ? String(before.code) : undefined }, categoryId, combos)) {
      if (!used.some((u) => u.id === p.id)) used.push(p)
    }
  }
  if (before?.id) {
    /*
     * A parent already, given new colours or sizes on its edit (2 Dec 2026): its
     * variants all go by the same parameters, said now, before the edit is
     * saved; and the item itself is left just as it was — its variants have
     * their own colours already.
     */
    const first = await prisma.item.findFirst({ where: { parentItemId: String(before.id) }, select: { parameterValues: { select: { parameterId: true } } } })
    if (first) {
      const parameters = await parametersOfCategory(prisma, categoryId)
      const theirs = parameters.filter((p) => first.parameterValues.some((v) => v.parameterId === p.id))
      if (Object.keys(ticked).length) assertTicksFitVariants(String(before.code), parameters, theirs, ticked)
      return out
    }
    // An item saved before, ticked on its edit (1 Dec 2026): refused now, before the edit is saved, rather
    // than by makeVariants after it, which would leave the edit made (its typed colour cleared) and no variants —
    // saying how it can have colours anyway: as one of them (variantAdopt, above).
    const can = await canBecomeParent(prisma, { id: String(before.id), code: String(before.code) })
    if (!can.ok) {
      throw new AppError(
        `${can.why.split(/, so it can't|\. /)[0]}. Pick which colour ${before.code} itself is, under Colours & sizes: it stays just as it is, as that colour of a new item, and the colours ticked are added beside it.`,
        409,
        'PARENT_NEEDS_OWN_COLOUR',
      )
    }
  }
  return {
    ...out,
    data: {
      ...out.data,
      ...(used.some((p) => p.code === 'COLOUR') ? { color: null } : {}),
      ...(used.some((p) => p.code === 'SIZE') ? { size: null } : {}),
    },
  }
}

async function itemRules(
  data: Record<string, unknown>,
  before?: Record<string, unknown>,
  /** The style's one finished-goods item with its colours as variants (8 Dec 2026): no colour of its own. */
  opts: { fgParent?: boolean } = {},
): Promise<{ data: Record<string, unknown>; onSaveError: (err: unknown) => void }> {
  data = await departmentFromCategory(data, before)
  data = await typeFromCategory(data, before)
  // A finished good is never filed under Fabric, nor a button under Finished Goods.
  await assertItemFitsCategory(data, before)

  /*
   * A packing item's own size, in inches (26 Dec 2026 audit): set only on a
   * PACKING_MATERIAL item, same rule as a fabric's Design No. below. Moving
   * an item out of Packing Material clears whatever size it had.
   */
  const packing = String(data.type ?? before?.type ?? '') === 'PACKING_MATERIAL'
  const hasADimension = (v: unknown) => v !== undefined && v !== null && v !== ''
  if (!packing && (hasADimension(data.lengthIn) || hasADimension(data.widthIn) || hasADimension(data.heightIn))) {
    throw new AppError('Length, width and height are for packing materials. File the item under Packing Material, or clear them.', 400, 'DIMENSIONS_NOT_PACKING')
  }
  if (!packing && (before?.lengthIn || before?.widthIn || before?.heightIn)) {
    data = { ...data, lengthIn: null, widthIn: null, heightIn: null }
  }

  /*
   * A variant (lib/variants): its colour, size and design come from its
   * parent and its Parameter Master values, never typed here, and it stays in
   * its parent's category. A parent with variants keeps its category too:
   * its variants are filed with it.
   */
  const movedCategory = data.categoryId !== undefined && before && data.categoryId !== before.categoryId
  if (before?.parentItemId) {
    if (movedCategory) throw new AppError('A variant stays in its parent’s category.', 400, 'VARIANT_CATEGORY')
    const { color: _c, size: _s, designNo: _d, styleId: _st, ...rest } = data
    return { data: rest, onSaveError: () => undefined }
  }
  if (movedCategory) {
    const variants = await prisma.item.count({ where: { parentItemId: String(before.id) } })
    if (variants) throw new AppError(`${String(before.code)} has ${variants} variants filed with it: it stays in its category.`, 400, 'PARENT_CATEGORY')
  }

  /*
   * Fabric and thread are set up one colour per item (lib/fabric): filed
   * under Fabric, an item keeps the Design No. and Colour typed for it; under
   * Thread, its Colour. Anything else carries no design number, and only a
   * finished good a colour (from its style).
   */
  const categoryId = (data.categoryId ?? before?.categoryId) as string | undefined
  const category = categoryId
    ? await prisma.itemCategory.findUnique({ where: { id: categoryId }, select: { name: true, parent: { select: { name: true } } } })
    : null
  const notFinished = String(data.type ?? before?.type ?? '') !== 'FINISHED_GOOD'
  const fabric = notFinished && isFabricCategory(category)
  const thread = notFinished && !fabric && isThreadCategory(category)
  if (cleanDesignNo(data.designNo) && !fabric) {
    throw new AppError('Design No. is for fabric. File the item under a Fabric category, or clear the Design No.', 400, 'DESIGN_NOT_FABRIC')
  }
  if (fabric || thread) {
    const designNo = fabric && data.designNo !== undefined ? cleanDesignNo(data.designNo) : fabric ? ((before?.designNo as string | null | undefined) ?? null) : null
    const color = data.color !== undefined ? cleanColour(data.color) : ((before?.color as string | null | undefined) ?? null)
    return { data: { ...data, styleId: null, designNo, color }, onSaveError: () => undefined }
  }
  if (data.designNo !== undefined || before?.designNo) data = { ...data, designNo: null }
  if (notFinished && cleanColour(data.color)) {
    throw new AppError('Colour is for fabric, thread and finished goods. File the item under a Fabric or Thread category, or clear the Colour.', 400, 'COLOUR_NOT_FABRIC')
  }

  const checked = await assertItemStyleColorValid(
    String(data.type ?? before?.type ?? ''),
    (data.styleId !== undefined ? data.styleId : before?.styleId) as string | null | undefined,
    (data.color !== undefined ? data.color : before?.color) as string | null | undefined,
    before?.id as string | undefined,
    { asParent: opts.fgParent },
  )
  return {
    data: { ...data, styleId: checked.styleId, color: checked.color },
    // Two people saving the same style and colour at once: the database
    // catches the second, and this says so in words.
    onSaveError: (err: unknown) => {
      if (checked.styleName && checked.color) {
        rethrowItemStyleColorClash(err, checked.styleName, checked.color)
      }
    },
  }
}

/** Names unique without regard to capitals, as Masters → Items has them. */
export const ITEM_UNIQUE_FIELDS = ['name']

/**
 * Where an item's name has to be unique. A finished good: among all items, as
 * before. Anything else: among items of the same design number and colour, so
 * "Cotton Twill" can be set up once for each design and colour it comes in.
 * Other items have neither, so for them nothing changes.
 */
export function itemUniqueScope(data: Record<string, unknown>, before?: Record<string, unknown>) {
  if (String(data.type ?? before?.type ?? '') === 'FINISHED_GOOD') return undefined
  const designNo = cleanDesignNo(data.designNo !== undefined ? data.designNo : before?.designNo)
  const color = cleanColour(data.color !== undefined ? data.color : before?.color)
  // A variant's size, from its values: one parent's black 18L and black 24L share a name and a colour.
  const size = cleanColour(data.size !== undefined ? data.size : before?.size)
  return {
    designNo: designNo ? { equals: designNo, mode: 'insensitive' } : null,
    color: color ? { equals: color, mode: 'insensitive' } : null,
    size: size ? { equals: size, mode: 'insensitive' } : null,
  }
}

/** An item's own colour first, then the ones ticked, each once: one made the old way becoming the style's item. */
/**
 * A name without its colour at the end: "Shirts-dcsh01-Brown", "Formal Shirt (Brown)" and
 * "Formal Shirt Brown" become "Shirts-dcsh01" and "Formal Shirt". A name that does not end in
 * the colour, or is nothing but it, is kept.
 */
export function withoutColour(name: string, colour: string): string {
  const c = colour.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (!c) return name
  const plain = name.replace(new RegExp(`\\s*[-–—_/]?\\s*\\(?\\s*${c}\\s*\\)?\\s*$`, 'i'), '').trim()
  return plain || name
}

/** The name of the new item an item is kept under as one colour: its own name without its colour (and size) on the end. */
function adoptedName(name: string, own: Array<{ value: { name: string } }>): string {
  return own.reduce((n, c) => withoutColour(n, c.value.name), name)
}

/**
 * An item with stock, orders or documents of its own, kept as one colour of a
 * new item (21 Dec 2026, the owner): nothing of it moves. The new item takes
 * its name without its colour ("Cotton Oxford 20s — Navy" → "Cotton Oxford
 * 20s"), the next code of its category, and its unit, HSN, tax, rate and
 * sticker settings; the item itself becomes its variant in its own colour,
 * keeping its code, stock, stickers and every document; and the colours
 * ticked are made beside it. All together, or none.
 */
export async function adoptAsColour(itemId: string, own: Record<string, string>, combinations: ReturnType<typeof combinationsOf>) {
  for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt += 1) {
    try {
      return await prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('ld_erp.items.create')::bigint)`
          const x = await tx.item.findUniqueOrThrow({ where: { id: itemId }, include: { buyUnits: true } })
          if (x.parentItemId) throw new AppError(`${x.code} is a colour of another item already.`, 409, 'VARIANT_OF_VARIANT')
          if (await tx.item.count({ where: { parentItemId: x.id } })) throw new AppError(`${x.code} has colours already.`, 409, 'ALREADY_PARENT')
          const parameters = await parametersOfCategory(tx, x.categoryId)
          const goBy = parameters.filter((p) => own[p.id])
          const values = resolveCombinations(x.code, parameters, goBy, [own], [], false)[0]
          const valueOf = (code: string) => values.find((c) => c.parameter.code === code)?.value.name ?? null
          const name = adoptedName(x.name, values)
          const code = await nextMasterCode('item', { categoryId: x.categoryId }, attempt, tx)
          const parent = await tx.item.create({
            data: {
              code,
              name,
              description: x.description,
              type: x.type,
              categoryId: x.categoryId,
              uomId: x.uomId,
              departmentId: x.departmentId,
              hsnCode: x.hsnCode,
              taxRateId: x.taxRateId,
              tdsSectionId: x.tdsSectionId,
              standardRate: x.standardRate,
              designNo: x.designNo,
              imageUrl: x.imageUrl,
              packType: x.packType,
              packUnit: x.packUnit,
              packQty: x.packQty,
              contentQty: x.contentQty,
              contentUnit: x.contentUnit,
              labelCopies: x.labelCopies,
              decimalPlaces: x.decimalPlaces,
              isToolOrDie: x.isToolOrDie,
              buyUnits: { create: x.buyUnits.map((u) => ({ uomId: u.uomId, factor: u.factor, isDefault: u.isDefault })) },
            },
            select: { id: true, code: true, name: true },
          })
          // The item itself: its own colour (and size), its name as its new item's — the colour shows beside it, as on every colour.
          await tx.itemParameterValue.deleteMany({ where: { itemId: x.id, parameterId: { in: goBy.map((p) => p.id) } } })
          const after = { parentItemId: parent.id, name, color: valueOf('COLOUR') ?? x.color, size: valueOf('SIZE') ?? x.size }
          await tx.item.update({
            where: { id: x.id },
            data: {
              ...after,
              variantKey: variantKeyOf(values.map((c) => c.value.id)),
              parameterValues: { create: values.map((c) => ({ parameterId: c.parameter.id, valueId: c.value.id })) },
            },
          })
          const made = await makeVariantsIn(tx, parent.id, {}, combinations)
          return {
            parent,
            adopted: { id: x.id, code: x.code, before: { parentItemId: null, name: x.name, color: x.color, size: x.size }, after },
            made: made.made,
          }
        },
        { timeout: 60_000, maxWait: 15_000 },
      )
    } catch (err) {
      if (!isDuplicateCode(err)) throw err
    }
  }
  throw new AppError(`Could not find a free item code after ${CODE_ATTEMPTS} tries. Nothing was changed: save again.`, 409, 'CODE_BUSY')
}

export function withOwnColour(own: string, colours: string[]): string[] {
  return [own, ...colours.filter((c) => c.trim().toLowerCase() !== own.trim().toLowerCase())]
}

/** A finished good's colours ticked on its form (8 Dec 2026), as sent: blanks and repeats left out. */
export function coloursOf(sent: unknown): string[] {
  if (!Array.isArray(sent)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const c of sent) {
    const name = String(c ?? '').trim()
    if (!name || seen.has(name.toLowerCase())) continue
    seen.add(name.toLowerCase())
    out.push(name)
  }
  return out
}

/**
 * The colours ticked for a style's finished-goods item, as the Colour values
 * its variants are made of (8 Dec 2026): each one the style's own and in the
 * Colours master, and none already with a finished-goods item of its own (one
 * made the old way, a style in one colour), which stays as it is. Returns what
 * makeVariants takes: { [Colour parameter id]: value ids }.
 */
export async function fgColourValues(styleId: string, colours: string[], parentId?: string): Promise<Record<string, string[]>> {
  const [param] = await styleColourParameters(prisma, styleId)
  if (!param) throw new AppError('There is no Colour list in Masters → Parameters.', 400, 'NO_PARAMETERS')
  const ids: string[] = []
  for (const c of colours) {
    const v = param.values.find((x) => x.name.trim().toLowerCase() === c.toLowerCase())
    if (!v) throw new AppError(`${c} is not one of the style's colours in Masters → Parameters → Colour. Pick the style's colours on the style first.`, 400, 'COLOUR_NOT_ON_STYLE')
    ids.push(v.id)
  }
  const own = await prisma.item.findMany({
    where: {
      styleId,
      OR: colours.map((c) => ({ color: { equals: c, mode: 'insensitive' as const } })),
      // Not the item itself (one made the old way, becoming the style's item), nor its own variants.
      ...(parentId ? { id: { not: parentId }, AND: [{ OR: [{ parentItemId: null }, { parentItemId: { not: parentId } }] }] } : {}),
    },
    select: { code: true, color: true },
  })
  if (own.length) {
    throw new AppError(
      `${own.map((i) => `${i.color} (${i.code})`).join(', ')} already ${own.length === 1 ? 'has its own finished-goods item' : 'have their own finished-goods items'} for this style. Untick ${own.length === 1 ? 'it' : 'them'} here.`,
      409,
      'COLOUR_HAS_ITEM',
    )
  }
  return { [param.id]: ids }
}

/**
 * Saves a new item and the variants ticked on its form together, or neither
 * (1 Dec 2026, the owner: "no duplicate rows"). One transaction: a refusal
 * while making the variants (a code another item has) leaves no parent
 * without its variants. One new item at a time, behind a lock: a second Save
 * of the same item — a double click, a retry after a slow answer — waits for
 * the first and then meets it in the name check, rather than both passing
 * the check together and making two. A code somebody else took first (an
 * import running) is stepped past, as withGeneratedCode does. Returns the
 * item as the master sends it, with its variants counted, and the variants
 * made, for their audit rows.
 */
export async function saveNewItem(
  data: Record<string, unknown>,
  /** The colours and sizes ticked (cartesian), and the matrix's cells (exactly those), as sent. */
  variants: { values?: unknown; combinations?: unknown } | undefined,
  /** The name check, read through the transaction it is given. */
  assertUnique: (db: Prisma.TransactionClient) => Promise<void>,
) {
  const ticked = tickedOf(variants?.values)
  const combos = combinationsOf(variants?.combinations)
  for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt += 1) {
    try {
      const out = await prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('ld_erp.items.create')::bigint)`
          await assertUnique(tx)
          const code = data.code ?? (isGeneratedCode('item') ? await nextMasterCode('item', data, attempt, tx) : undefined)
          const item = await tx.item.create({ data: { ...data, code } as never, select: { id: true } })
          const made = Object.keys(ticked).length || combos.length ? (await makeVariantsIn(tx, item.id, ticked, combos)).made : []
          return { id: item.id, made }
        },
        { timeout: 60_000, maxWait: 15_000 },
      )
      const item = await prisma.item.findUniqueOrThrow({ where: { id: out.id }, include: itemInclude })
      return { item, variants: out.made.map((v) => ({ ...v, parentItemId: out.id })) }
    } catch (err) {
      // Only a code taken by a save outside the lock is worth another try; anything else is the person's to see.
      if (data.code || !isDuplicateCode(err)) throw err
    }
  }
  throw new AppError(`Could not find a free item code after ${CODE_ATTEMPTS} tries. Nothing was saved: save again.`, 409, 'CODE_BUSY')
}

/**
 * After an item is edited: a parent renamed passes its name to its variants,
 * and the colours and sizes ticked on its form become its variants, each with
 * its own audit row, as the Variants window makes them. (A new item's are
 * made with it, in saveNewItem.)
 */
export async function itemAfterSave(saved: Record<string, any>, input: Record<string, unknown>, before: Record<string, unknown> | undefined, req: AuthRequest) {
  if (before && saved.name !== before.name && !saved.parentItemId) await followParentName(prisma, String(saved.id), String(saved.name))
  // Every save, not only a changed one, so re-saving a parent also catches up a variant made before it had this HSN code or rate.
  if (before && !saved.parentItemId) {
    await followParentTax(prisma, String(saved.id), { hsnCode: saved.hsnCode ?? null, taxRateId: saved.taxRateId ?? null, tdsSectionId: saved.tdsSectionId ?? null })
  }
  // A fabric renamed is renamed on the styles made of it (styles.fabricType keeps its name for display).
  if (before && saved.name !== before.name) await prisma.style.updateMany({ where: { fabricItemId: String(saved.id) }, data: { fabricType: String(saved.name) } })
  // A finished good given more of its style's colours on Edit (8 Dec 2026): a variant each, made together.
  // One made the old way (the style in one colour) became the style's item: its own colour is a variant too.
  const colours = before?.color && !before?.parentItemId ? withOwnColour(String(before.color), coloursOf(input.variantColours)) : coloursOf(input.variantColours)
  if (before && coloursOf(input.variantColours).length && saved.type === 'FINISHED_GOOD' && !saved.parentItemId) {
    // One made the old way carries its colour in its name ("Shirts-…-Brown"). As the style's item it is
    // every colour, so the colour comes off its name before its variants take it (16 Dec 2026): a Navy
    // shirt is never named "…-Brown". Kept as it was when the plain name is another item's.
    if (before.color && !before.parentItemId) {
      const plain = withoutColour(String(saved.name), String(before.color))
      if (plain !== saved.name && !(await prisma.item.findFirst({ where: { name: plain, NOT: { id: String(saved.id) } }, select: { id: true } }))) {
        await prisma.item.update({ where: { id: String(saved.id) }, data: { name: plain } })
        await writeAuditLog(req, { module: 'masters', action: 'UPDATE', entityType: 'Item', entityId: String(saved.id), before: { name: saved.name }, after: { name: plain } })
        saved.name = plain
        await followParentName(prisma, String(saved.id), plain)
      }
    }
    const values = await fgColourValues(String(saved.styleId), colours, String(saved.id))
    const out = await prisma.$transaction((tx) => makeVariantsIn(tx, String(saved.id), values), { timeout: 60_000, maxWait: 15_000 })
    for (const v of out.made) await writeAuditLog(req, { module: 'masters', action: 'CREATE', entityType: 'Item', entityId: v.id, after: { ...v, parentItemId: String(saved.id) } })
    return
  }
  const ticked = tickedOf(input.variantValues)
  const combos = combinationsOf(input.variantCombinations)
  // Kept as one colour of a new item (21 Dec 2026), checked in itemBeforeSave: the new item, the item itself and the colours ticked.
  const adopt = combinationsOf([input.variantAdopt])[0]
  if (before && adopt && combos.length && !saved.parentItemId) {
    const out = await adoptAsColour(String(saved.id), adopt, combos)
    await writeAuditLog(req, { module: 'masters', action: 'CREATE', entityType: 'Item', entityId: out.parent.id, after: { ...out.parent, madeFor: `${out.adopted.code} and its colours` } })
    await writeAuditLog(req, { module: 'masters', action: 'UPDATE', entityType: 'Item', entityId: out.adopted.id, before: out.adopted.before, after: out.adopted.after })
    for (const v of out.made) await writeAuditLog(req, { module: 'masters', action: 'CREATE', entityType: 'Item', entityId: v.id, after: { ...v, parentItemId: out.parent.id } })
    return
  }
  const sw = switchOf(input.variantSwitch)
  const extend = extensionOf(input.variantExtend)
  if (!Object.keys(ticked).length && !combos.length && !hasSwitch(sw) && !hasExtension(extend)) return
  // The colour given to the ones it has, the new ones made and the ones unticked or ticked again switched, together or not at all.
  const out = await changeVariants(String(saved.id), { ticked, combinations: combos, switch: sw, extend })
  await auditExtended(req, out)
  for (const v of out.made) await writeAuditLog(req, { module: 'masters', action: 'CREATE', entityType: 'Item', entityId: v.id, after: { ...v, parentItemId: out.parent.id } })
  await auditSwitched(req, out)
}

/** An audit row for each variant given a colour or size it had none of (its code made again with it). */
export async function auditExtended(req: AuthRequest, out: { extended: Array<{ id: string; code: string; newCode: string; given: string }> }) {
  for (const v of out.extended) await writeAuditLog(req, { module: 'masters', action: 'UPDATE', entityType: 'Item', entityId: v.id, before: { code: v.code }, after: { code: v.newCode, given: v.given } })
}

/** An audit row for each variant switched off or on, as its own edit would write. */
export async function auditSwitched(req: AuthRequest, out: { switchedOff: Array<{ id: string; code: string }>; switchedOn: Array<{ id: string; code: string }> }) {
  for (const v of out.switchedOff) await writeAuditLog(req, { module: 'masters', action: 'UPDATE', entityType: 'Item', entityId: v.id, before: { code: v.code, isActive: true }, after: { code: v.code, isActive: false } })
  for (const v of out.switchedOn) await writeAuditLog(req, { module: 'masters', action: 'UPDATE', entityType: 'Item', entityId: v.id, before: { code: v.code, isActive: false }, after: { code: v.code, isActive: true } })
}

/**
 * Adds an item exactly as Masters → Items does (the factory's POST): the
 * item schema, a name no other item has, the department from the category,
 * the finished-good rules, and a code made from the category (FAB-007).
 * `types` narrows which kinds of item may be added from here. Returns the
 * item as the master returns it; the caller writes the masters audit row.
 */
export async function createItemRecord(raw: unknown, opts: { types?: readonly string[] } = {}) {
  // A material added in passing is one colour and size, never a parent: colours ticked are for Masters → Items.
  const { variantValues: _ticked, variantCombinations: _cells, variantSwitch: _switch, ...parsed } = createItemSchema.parse(raw) as Record<string, unknown>
  const { data, onSaveError } = await itemBeforeSave(parsed)
  // Checked once the category has decided the type: a fabric's name is unique per design and colour.
  await assertUniqueFields('item', ITEM_UNIQUE_FIELDS, data, undefined, undefined, itemUniqueScope(data))
  // The type as it comes out — sent, or from the category — has to be one this place may add.
  if (opts.types && !opts.types.includes(String(data.type)))
    throw new AppError(
      'Only a raw material, trim, packing material or consumable can be added here.',
      400,
      'ITEM_TYPE_NOT_ALLOWED',
    )
  try {
    // Checked again inside saveNewItem's lock, where a second quick-add of the same name cannot pass with it.
    return (await saveNewItem(data, undefined, (tx) => assertUniqueFields('item', ITEM_UNIQUE_FIELDS, data, undefined, undefined, itemUniqueScope(data), tx))).item
  } catch (err) {
    onSaveError(err)
    throw err
  }
}
