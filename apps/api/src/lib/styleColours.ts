import { Prisma } from '@prisma/client'
import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { ensureStandardParameters } from './variants'

/*
 * A style's colours come from the Parameter Master's Colour list (2 Dec 2026,
 * the owner: "yes please do that"), the same list raw-material items pick
 * from, so a colour is spelt one way everywhere.
 *
 * Style.colors stays a list of colour NAMES — every order, BOM, finished-goods
 * item and report already reads it — and the name stored is the master's
 * spelling. A colour a style already had before this (typed free text) may
 * stay as it is: nothing is renamed behind anybody's back. The Styles page's
 * colour check lists those, and renames one only when someone presses "Use".
 */

type Db = Prisma.TransactionClient | typeof prisma

/** Case and spaces ignored: "Sky  blue", "SKYBLUE" and "Sky Blue" are one colour. */
export const colourKey = (s: string) => s.toLowerCase().replace(/\s+/g, '')
const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

export interface MasterColour {
  id: string
  name: string
  code: string
  isActive: boolean
}

/** The Colour parameter and every one of its values, switched off ones too, in the master's order. */
export async function colourMaster(db: Db = prisma): Promise<{ parameterId: string; values: MasterColour[] }> {
  await ensureStandardParameters(db)
  const p = await db.parameter.findUnique({
    where: { code: 'COLOUR' },
    select: {
      id: true,
      values: { orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true, code: true, isActive: true } },
    },
  })
  if (!p) throw new AppError('There is no Colour in Masters → Parameters.', 500, 'NO_COLOUR_PARAMETER')
  return { parameterId: p.id, values: p.values }
}

/**
 * The colours a style is being saved with, checked against the master: each
 * one an active Colour value (stored in the master's spelling), or one the
 * style already had (kept exactly as it was). Anything else is refused,
 * naming it.
 */
export async function resolveStyleColours(sent: string[], had: string[] = [], db: Db = prisma): Promise<string[]> {
  if (!sent.length) return []
  const { values } = await colourMaster(db)
  const out: string[] = []
  const unknown: string[] = []
  const off: string[] = []
  for (const raw of sent) {
    const c = raw.trim()
    if (!c) continue
    // Already on the style: kept in the style's own spelling, even if the master spells it otherwise.
    const kept = had.find((h) => sameText(h, c))
    const master = values.find((v) => v.isActive && sameText(v.name, c))
    const name = kept ?? master?.name
    if (!name) {
      if (values.some((v) => !v.isActive && sameText(v.name, c))) off.push(c)
      else unknown.push(c)
      continue
    }
    if (!out.some((x) => sameText(x, name))) out.push(name)
  }
  if (off.length) {
    throw new AppError(
      `${list(off)} ${off.length === 1 ? 'is' : 'are'} switched off in Masters → Parameters → Colour. Switch ${off.length === 1 ? 'it' : 'them'} on there to use ${off.length === 1 ? 'it' : 'them'} on a style.`,
      400,
      'COLOUR_SWITCHED_OFF',
    )
  }
  if (unknown.length) {
    throw new AppError(
      `${list(unknown)} ${unknown.length === 1 ? 'is' : 'are'} not in the Colours master. Add ${unknown.length === 1 ? 'it' : 'them'} in Masters → Parameters → Colour (or with + New colour), then pick ${unknown.length === 1 ? 'it' : 'them'} here.`,
      400,
      'COLOUR_NOT_IN_MASTER',
    )
  }
  return out
}

const list = (xs: string[]) => xs.map((x) => `"${x}"`).join(', ')

export interface ColourCheckRow {
  colour: string
  styles: Array<{ id: string; code: string; name: string }>
  /** Finished-goods items of those styles in this colour. */
  items: number
  /** A master value it differs from only by case or spaces. */
  match: { id: string; name: string; code: string } | null
  /** It is in the master, but switched off there. */
  switchedOff: boolean
}

/** Every style colour not spelt as an active Colour value, with the styles using it. Writes nothing. */
export async function colourCheck(db: Db = prisma) {
  const { values } = await colourMaster(db)
  const active = values.filter((v) => v.isActive)
  const styles = await db.style.findMany({ select: { id: true, code: true, name: true, colors: true }, orderBy: { code: 'asc' } })
  const rows = new Map<string, ColourCheckRow>()
  let colours = 0
  for (const s of styles) {
    for (const c of s.colors) {
      colours++
      if (active.some((v) => v.name === c)) continue
      let row = rows.get(c)
      if (!row) {
        const m = active.find((v) => colourKey(v.name) === colourKey(c))
        row = {
          colour: c,
          styles: [],
          items: 0,
          match: m ? { id: m.id, name: m.name, code: m.code } : null,
          switchedOff: values.some((v) => !v.isActive && v.name === c),
        }
        rows.set(c, row)
      }
      row.styles.push({ id: s.id, code: s.code, name: s.name })
    }
  }
  const out = [...rows.values()].sort((a, b) => a.colour.localeCompare(b.colour))
  for (const r of out) {
    r.items = await db.item.count({ where: { styleId: { in: r.styles.map((s) => s.id) }, color: { equals: r.colour, mode: 'insensitive' } } })
  }
  return { styles: styles.length, colours, notInMaster: out }
}

/**
 * "Use Black": the styles' colour "BLACK" renamed to the master's "Black",
 * with their finished-goods items and BOMs, in one transaction. Only a pure
 * case-or-spaces difference; refused where a style or item would end up with
 * the colour twice. Orders, quotations and other papers already made keep
 * what they say.
 */
export async function useMasterSpelling(colour: string, valueId: string) {
  return prisma.$transaction(async (tx) => {
    const { values } = await colourMaster(tx)
    const value = values.find((v) => v.id === valueId)
    if (!value || !value.isActive) throw new AppError('That colour is not an active value in Masters → Parameters → Colour.', 400, 'BAD_VALUE')
    if (value.name === colour) throw new AppError(`"${colour}" is already spelt as the master spells it.`, 400, 'NOTHING_TO_DO')
    if (colourKey(value.name) !== colourKey(colour)) {
      throw new AppError(`"${colour}" and "${value.name}" are different colours, not two spellings of one. Add "${colour}" to Colours instead.`, 400, 'NOT_SAME_COLOUR')
    }
    const styles = await tx.style.findMany({ where: { colors: { has: colour } }, select: { id: true, code: true, colors: true } })
    if (!styles.length) throw new AppError(`No style has the colour "${colour}" now.`, 404, 'NOT_FOUND')
    let items = 0
    let boms = 0
    for (const s of styles) {
      // The style has the master's spelling too, or another spelling of it: renaming would list it twice.
      const twin = s.colors.find((c) => c !== colour && colourKey(c) === colourKey(colour))
      if (twin) throw new AppError(`${s.code} has both "${colour}" and "${twin}". Take one off the style first, then rename.`, 409, 'COLOUR_CLASH')
      const its = await tx.item.findMany({ where: { styleId: s.id, color: { equals: colour, mode: 'insensitive' } }, select: { id: true, code: true, color: true } })
      const clash = await tx.item.findFirst({
        where: { styleId: s.id, color: value.name, id: { notIn: its.map((i) => i.id) } },
        select: { code: true },
      })
      if (clash || its.length > 1) {
        throw new AppError(
          `${s.code} has more than one finished-goods item for ${value.name} (${[...its.map((i) => i.code), ...(clash ? [clash.code] : [])].join(', ')}). Each style + colour can only be one item; sort those out first.`,
          409,
          'COLOUR_CLASH',
        )
      }
      await tx.style.update({ where: { id: s.id }, data: { colors: s.colors.map((c) => (c === colour ? value.name : c)) } })
      for (const i of its) {
        if (i.color !== value.name) {
          await tx.item.update({ where: { id: i.id }, data: { color: value.name } })
          items++
        }
      }
      const b = await tx.bOM.updateMany({ where: { styleId: s.id, color: { equals: colour, mode: 'insensitive' }, NOT: { color: value.name } }, data: { color: value.name } })
      boms += b.count
      // A BOM covering several colours (8 Dec 2026) lists the new spelling too.
      for (const m of await tx.bOM.findMany({ where: { styleId: s.id, colors: { has: colour } }, select: { id: true, colors: true } })) {
        await tx.bOM.update({ where: { id: m.id }, data: { colors: m.colors.map((c) => (c === colour ? value.name : c)) } })
      }
      // Its lines for that colour, and the colour's own costs and price (colour-wise BOM, 21 Dec 2026), too: else
      // the colour would lose its own fabric in planning and cutting.
      const same = (c: string) => colourKey(c) === colourKey(colour)
      for (const l of await tx.bOMLine.findMany({ where: { bom: { styleId: s.id }, NOT: { colors: { isEmpty: true } } }, select: { id: true, colors: true } })) {
        if (l.colors.some((c) => same(c) && c !== value.name)) await tx.bOMLine.update({ where: { id: l.id }, data: { colors: l.colors.map((c) => (same(c) ? value.name : c)) } })
      }
      for (const c of await tx.bomColourCost.findMany({ where: { bom: { styleId: s.id } }, select: { id: true, colour: true } })) {
        if (same(c.colour) && c.colour !== value.name) await tx.bomColourCost.update({ where: { id: c.id }, data: { colour: value.name } })
      }
    }
    return { colour, to: value.name, styles: styles.map((s) => s.code), items, boms }
  })
}
