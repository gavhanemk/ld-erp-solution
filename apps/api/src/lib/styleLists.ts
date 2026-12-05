import { Prisma } from '@prisma/client'
import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { isFabricCategory } from './fabric'
import { garmentCode } from './masterCode'

/*
 * A style's Garment Type, Collar Type, Sleeve Type and Fit are picked from
 * Masters → Dropdown Lists (2 Dec 2026, the owner: yes to all of it), so
 * "Shirt", "shirt" and "Shirts" stop being three garments.
 *
 * The style still keeps the words, not a link: styles.category, collarType,
 * sleeveType and fit hold the list value's label, as every report, filter and
 * print already reads them. A word a style had before the lists (typed free
 * text) may stay as it is; renaming a list value renames it on the styles
 * that have it, in the same transaction.
 *
 * Its fabric is an item from Raw Materials → Fabric (fabricItemId), with the
 * item's name kept in fabricType for everything that shows it.
 */

type Db = Prisma.TransactionClient | typeof prisma

export const STYLE_LISTS = {
  GARMENT_TYPE: { field: 'category', label: 'Garment Type', plural: 'Garment types' },
  COLLAR_TYPE: { field: 'collarType', label: 'Collar Type', plural: 'Collar types' },
  SLEEVE_TYPE: { field: 'sleeveType', label: 'Sleeve Type', plural: 'Sleeve types' },
  FIT: { field: 'fit', label: 'Fit', plural: 'Fits' },
} as const
export type StyleList = keyof typeof STYLE_LISTS
export const STYLE_LIST_KEYS = Object.keys(STYLE_LISTS) as StyleList[]
export const isStyleList = (list: unknown): list is StyleList => typeof list === 'string' && list in STYLE_LISTS
type StyleField = (typeof STYLE_LISTS)[StyleList]['field']

/** A value as it is kept: spaces at the ends taken off, runs of spaces made one. */
export const cleanLabel = (s: unknown) => String(s ?? '').trim().replace(/\s+/g, ' ')
/** Capitals and extra spaces ignored: "Slim  fit" and "SLIM FIT" are one value. */
export const labelKey = (s: unknown) => cleanLabel(s).toLowerCase()

/** A garment type's short code: two or three capital letters, the SH in LD-SH-2606. */
export const SHORT_CODE = /^[A-Z]{2,3}$/

/** Every value of one list, switched-off ones too, in the list's order. */
export function listValues(list: string, db: Db = prisma) {
  return db.dropdownValue.findMany({
    where: { list },
    select: { id: true, label: true, behavesAs: true, isActive: true },
    orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
  })
}

/**
 * Tidies a Dropdown Lists value before it is saved, and refuses one its list
 * already has, ignoring capitals and extra spaces. A garment type gets its
 * short code in capitals, or the one its name would give (Kurta → KR); the
 * other style lists keep no code.
 */
export async function dropdownValueOnSave(
  data: Record<string, unknown>,
  before?: Record<string, unknown>,
  db: Db = prisma,
): Promise<Record<string, unknown>> {
  const list = String(data.list ?? before?.list ?? 'RETURN_REASON')
  const out: Record<string, unknown> = { ...data }
  if (data.label !== undefined) out.label = cleanLabel(data.label)
  const label = String(out.label ?? before?.label ?? '')
  const clash = (await listValues(list, db)).find((v) => v.id !== before?.id && labelKey(v.label) === labelKey(label))
  if (clash) {
    throw new AppError(
      `There is already one called "${clash.label}"${clash.isActive ? '' : ' (switched off — edit it to bring it back)'}.`,
      409,
      'DUPLICATE',
    )
  }
  if (list === 'GARMENT_TYPE') {
    const typed = String(out.behavesAs ?? '').trim().toUpperCase()
    if (typed) out.behavesAs = typed
    // Left empty: today's guess from the name, so every garment type has one.
    else if (!before || data.behavesAs !== undefined || data.label !== undefined) out.behavesAs = garmentCode(label)
  } else if (isStyleList(list)) {
    out.behavesAs = null
  } else if (list === 'WASH_CARE' && data.behavesAs !== undefined) {
    // Its symbol, or none (it prints as words): a blank one is none.
    out.behavesAs = String(data.behavesAs ?? '').trim() || null
  }
  return out
}

/**
 * The four list fields of a style being saved, checked against their lists:
 * each one a switched-on value (saved in the list's spelling), or the word the
 * style already had (kept exactly as it was). Anything else is refused, naming
 * it and the list it should be in. Fields not sent are left alone.
 */
export async function resolveStyleLists(
  data: Record<string, unknown>,
  before?: Record<string, unknown>,
  db: Db = prisma,
): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { ...data }
  const problems: string[] = []
  for (const list of STYLE_LIST_KEYS) {
    const { field, label, plural } = STYLE_LISTS[list]
    if (!(field in data)) continue
    const text = cleanLabel(data[field])
    if (!text) {
      out[field] = null
      continue
    }
    const values = await listValues(list, db)
    const hit = values.find((v) => v.isActive && labelKey(v.label) === labelKey(text))
    if (hit) {
      out[field] = hit.label
      continue
    }
    const had = before?.[field]
    if (typeof had === 'string' && labelKey(had) === labelKey(text)) {
      out[field] = had
      continue
    }
    const off = values.find((v) => labelKey(v.label) === labelKey(text))
    const on = values.filter((v) => v.isActive).map((v) => v.label)
    problems.push(
      off
        ? `${label} "${text}" is switched off in Masters → Dropdown Lists → ${plural}. Switch it on there, or pick another.`
        : `${label} "${text}" is not in Masters → Dropdown Lists → ${plural}. Add it there first, or with "+ Add new" on the style form. In the list now: ${on.length ? on.join(', ') : 'nothing yet'}.`,
    )
  }
  if (problems.length) throw new AppError(problems.join(' '), 400, 'NOT_IN_DROPDOWN_LIST')
  return out
}

/** The list's spelling of a word when the list has it, else the word tidied: what sampling saves. */
export async function listSpelling(list: StyleList, text: string | null, db: Db = prisma): Promise<string | null> {
  const t = cleanLabel(text)
  if (!t) return null
  const hit = (await listValues(list, db)).find((v) => v.isActive && labelKey(v.label) === labelKey(t))
  return hit?.label ?? t
}

/**
 * Words the styles use for one list that the list does not have yet, with how
 * many styles use each — the most used spelling of each, the others counted
 * with it. A garment type comes with the short code its name gives. Reads only.
 */
export async function usedOnStyles(list: StyleList, db: Db = prisma) {
  const { field } = STYLE_LISTS[list]
  const [rows, values] = await Promise.all([
    db.style.findMany({ where: { [field]: { not: null } } as Prisma.StyleWhereInput, select: { [field]: true } as Prisma.StyleSelect }),
    listValues(list, db),
  ])
  const inList = new Set(values.map((v) => labelKey(v.label)))
  const byKey = new Map<string, Map<string, number>>()
  for (const r of rows as Array<Record<StyleField, string | null>>) {
    const word = cleanLabel(r[field])
    const key = labelKey(word)
    if (!key || inList.has(key)) continue
    const spellings = byKey.get(key) ?? new Map<string, number>()
    spellings.set(word, (spellings.get(word) ?? 0) + 1)
    byKey.set(key, spellings)
  }
  return [...byKey.values()]
    .map((spellings) => {
      const ranked = [...spellings.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      const label = ranked[0][0]
      return {
        label,
        styles: ranked.reduce((n, [, c]) => n + c, 0),
        spellings: ranked.map(([s]) => s),
        ...(list === 'GARMENT_TYPE' ? { code: garmentCode(label) } : {}),
      }
    })
    .sort((a, b) => a.label.localeCompare(b.label))
}

/** Adds those words to the list (only the ones named, when `only` is given), together. */
export async function addUsedOnStyles(list: StyleList, only?: string[]) {
  return prisma.$transaction(async (tx) => {
    const wanted = only ? new Set(only.map(labelKey)) : null
    const missing = (await usedOnStyles(list, tx)).filter((m) => !wanted || wanted.has(labelKey(m.label)))
    const made: Array<{ id: string; label: string; behavesAs: string | null }> = []
    for (const m of missing) {
      made.push(
        await tx.dropdownValue.create({
          data: { list, label: m.label, behavesAs: 'code' in m ? m.code : null },
          select: { id: true, label: true, behavesAs: true },
        }),
      )
    }
    return made
  })
}

/**
 * Renames a style-list value and the word on every style that has it, in one
 * transaction. Returns the value as saved and the styles changed.
 */
export async function renameStyleListValue(id: string, list: StyleList, data: Record<string, unknown>, oldLabel: string) {
  const { field } = STYLE_LISTS[list]
  return prisma.$transaction(async (tx) => {
    const updated = await tx.dropdownValue.update({ where: { id }, data })
    let styles: Array<{ id: string; code: string }> = []
    if (updated.label !== oldLabel) {
      const rows = (await tx.style.findMany({
        where: { [field]: { not: null } } as Prisma.StyleWhereInput,
        select: { id: true, code: true, [field]: true } as Prisma.StyleSelect,
      })) as unknown as Array<{ id: string; code: string } & Record<string, string | null>>
      styles = rows.filter((r) => labelKey(r[field]) === labelKey(oldLabel)).map((r) => ({ id: r.id, code: r.code }))
      if (styles.length) {
        await tx.style.updateMany({
          where: { id: { in: styles.map((s) => s.id) } },
          data: { [field]: updated.label } as Prisma.StyleUpdateManyMutationInput,
        })
      }
    }
    return { updated, styles }
  })
}

// ─── Fabric ─────────────────────────────────────────────────────────────────

/**
 * What a style can be made of: a fabric item under Raw Materials (a Fabric
 * category, or one under it), the fabric itself — a plain item or a parent —
 * never one of its colour variants, whose colour the BOM picks.
 */
export const STYLE_FABRIC_WHERE: Prisma.ItemWhereInput = {
  parentItemId: null,
  type: { not: 'FINISHED_GOOD' },
  category: {
    itemGroup: 'RAW_MATERIALS',
    OR: [
      { name: { contains: 'fabric', mode: 'insensitive' } },
      { parent: { name: { contains: 'fabric', mode: 'insensitive' } } },
    ],
  },
}

/** The fabric items the style form offers (switched on), and where a new one is filed. */
export async function styleFabricItems(keep?: string, db: Db = prisma) {
  const [items, categories] = await Promise.all([
    db.item.findMany({
      where: { ...STYLE_FABRIC_WHERE, OR: [{ isActive: true }, ...(keep ? [{ id: keep }] : [])] },
      select: {
        id: true,
        code: true,
        name: true,
        designNo: true,
        color: true,
        isActive: true,
        _count: { select: { variants: true } },
      },
      orderBy: [{ name: 'asc' }, { code: 'asc' }],
    }),
    db.itemCategory.findMany({
      where: { isActive: true, itemGroup: 'RAW_MATERIALS', name: { contains: 'fabric', mode: 'insensitive' } },
      select: { id: true, name: true, parentId: true, parent: { select: { id: true, parentId: true } } },
      orderBy: { name: 'asc' },
    }),
  ])
  // "+ New fabric" files it under Raw Materials → Fabric: the sub-category called
  // just Fabric under a main category, else the first fabric one.
  const sub =
    categories.find((c) => c.parent && !c.parent.parentId && labelKey(c.name) === 'fabric') ??
    categories.find((c) => c.parent && !c.parent.parentId) ??
    null
  return {
    items: items.map(({ _count, ...i }) => ({ ...i, variants: _count.variants })),
    newFabric: sub ? { mainCategoryId: sub.parentId, subCategoryId: sub.id } : null,
  }
}

/**
 * The fabric item a style is being saved with: a fabric under Raw Materials,
 * never a colour variant, switched on unless the style already had it. Its
 * name goes in fabricType. Unlinking clears the name the link put there; a
 * style that only ever had a typed fabric keeps it.
 */
export async function resolveStyleFabric(
  data: Record<string, unknown>,
  before?: Record<string, unknown>,
  db: Db = prisma,
): Promise<Record<string, unknown>> {
  if (!('fabricItemId' in data)) return data
  const id = typeof data.fabricItemId === 'string' ? data.fabricItemId : ''
  if (!id) {
    return before?.fabricItemId ? { ...data, fabricItemId: null, fabricType: null } : { ...data, fabricItemId: null }
  }
  const item = await db.item.findUnique({
    where: { id },
    select: {
      code: true,
      name: true,
      type: true,
      isActive: true,
      parentItem: { select: { code: true, name: true } },
      category: { select: { name: true, itemGroup: true, parent: { select: { name: true } } } },
    },
  })
  if (!item) throw new AppError('That fabric is not in the Items master.', 400, 'FABRIC_NOT_FOUND')
  if (item.parentItem) {
    throw new AppError(
      `${item.code} is a colour of ${item.parentItem.code} ${item.parentItem.name}. Pick ${item.parentItem.name} itself: the style is made of the fabric, and each BOM picks its colour.`,
      400,
      'FABRIC_IS_VARIANT',
    )
  }
  if (item.type === 'FINISHED_GOOD' || item.category.itemGroup !== 'RAW_MATERIALS' || !isFabricCategory(item.category)) {
    throw new AppError(`${item.code} ${item.name} is not filed under Raw Materials → Fabric.`, 400, 'NOT_A_FABRIC')
  }
  if (!item.isActive && before?.fabricItemId !== id) {
    throw new AppError(`${item.code} ${item.name} is switched off. Switch it on in Items, or pick another fabric.`, 400, 'FABRIC_OFF')
  }
  return { ...data, fabricType: item.name }
}

/**
 * The fabric line a new BOM for this style and colour starts with: the
 * style's fabric, or — when the fabric comes in colours — its variant in the
 * BOM's colour (capitals ignored). Nothing when the style has no fabric
 * item, or its fabric has colours but none in this one.
 */
export async function bomFabricSuggestion(styleId: string, colour: string, db: Db = prisma) {
  const style = await db.style.findUnique({
    where: { id: styleId },
    select: { fabricItem: { select: { id: true, code: true, name: true, isActive: true, variants: { select: { id: true, color: true, isActive: true } } } } },
  })
  const fabric = style?.fabricItem
  if (!fabric) return { fabric: null, itemId: null, note: 'The style has no fabric item.' }
  const head = { id: fabric.id, code: fabric.code, name: fabric.name }
  if (!fabric.variants.length) {
    return fabric.isActive
      ? { fabric: head, itemId: fabric.id, note: null }
      : { fabric: head, itemId: null, note: `${fabric.code} is switched off.` }
  }
  const key = labelKey(colour)
  const match = key ? fabric.variants.find((v) => v.isActive && labelKey(v.color) === key) : undefined
  return match
    ? { fabric: head, itemId: match.id, note: null }
    : { fabric: head, itemId: null, note: key ? `${fabric.name} has no ${cleanLabel(colour)} colour yet.` : 'Pick the colour first.' }
}
