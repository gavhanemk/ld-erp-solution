import { Prisma } from '@prisma/client'
import { prisma } from '@ld-erp/database'
import { OLD_WASH_CARE, washCareName, washKey } from '@ld-erp/shared'
import { AppError } from '../middleware/errorHandler'
import { listValues } from './styleLists'

/*
 * A style's wash care (5 Dec 2026, the owner): picked from Masters → Dropdown
 * Lists → Wash care, each option with the symbol its retail tag prints, or
 * none. The style keeps the names, in the list's spelling, as it keeps its
 * collar and fit. A style saved before the list may still hold the old codes
 * (WASH_30): they are read as the names they became, and saved as names.
 */

type Db = Prisma.TransactionClient | typeof prisma

/** Every Wash care option, switched-off ones too. */
export const washCareOptions = (db: Db = prisma) => listValues('WASH_CARE', db)

const WHERE = 'Masters → Dropdown Lists → Wash care'

/**
 * The wash care of a style being saved, checked against the list: each a
 * switched-on option (saved in the list's spelling) or one the style already
 * had (kept, as a name). The same one twice is kept once. Anything else is
 * refused, naming it. Left alone when not sent.
 */
export async function resolveWashCare(
  data: Record<string, unknown>,
  before?: Record<string, unknown>,
  db: Db = prisma,
): Promise<Record<string, unknown>> {
  if (!('washCare' in data) || !Array.isArray(data.washCare)) return data
  const options = await washCareOptions(db)
  const had = new Map(
    (Array.isArray(before?.washCare) ? (before.washCare as string[]) : []).map((e) => [washKey(washCareName(e)), washCareName(e)]),
  )
  const out: string[] = []
  const seen = new Set<string>()
  const problems: string[] = []
  for (const entry of data.washCare as string[]) {
    const name = washCareName(entry)
    const key = washKey(name)
    if (!key || seen.has(key)) continue
    seen.add(key)
    const option = options.find((o) => washKey(o.label) === key)
    if (option?.isActive) out.push(option.label)
    else if (had.has(key)) out.push(had.get(key)!)
    else if (option) problems.push(`Wash care "${name}" is switched off in ${WHERE}. Switch it on there, or untick it.`)
    else problems.push(`Wash care "${name}" is not in ${WHERE}. Add it there, or with "+ New wash care" on the style form.`)
  }
  if (problems.length) throw new AppError(problems.join(' '), 400, 'NOT_IN_WASH_CARE')
  return { ...data, washCare: out }
}

/** The styles that have this wash care (capitals and old codes ignored). */
export async function stylesWithWashCare(label: string, db: Db = prisma) {
  const key = washKey(label)
  const rows = await db.style.findMany({ where: { washCare: { isEmpty: false } }, select: { id: true, code: true, washCare: true } })
  return rows.filter((r) => r.washCare.some((e) => washKey(washCareName(e)) === key))
}

// washKey(washCareName(entry)) in SQL: an old code as its name, spaces
// collapsed and trimmed, lower case.
const OLD_CODES = JSON.stringify(OLD_WASH_CARE)
const sqlKey = (entry: Prisma.Sql) =>
  Prisma.sql`lower(btrim(regexp_replace(COALESCE(${OLD_CODES}::jsonb ->> btrim(${entry}), ${entry}), '[[:space:]]+', ' ', 'g')))`

/**
 * Renames a wash care on every style that has it, in one statement: the
 * database is far away, so one update per style would run out the
 * transaction's time on a wash care many styles have, and each style's list
 * is rewritten from what it holds then, not from an earlier read. Order and
 * the other entries are kept. The codes of the styles renamed.
 */
async function renameOnStyles(oldLabel: string, newLabel: string, tx: Prisma.TransactionClient) {
  const e = Prisma.raw('u.e')
  const rows = await tx.$queryRaw<{ code: string }[]>`
    UPDATE ld_erp.styles s
    SET "washCare" = ARRAY(
          SELECT CASE WHEN ${sqlKey(e)} = ${washKey(oldLabel)} THEN ${newLabel} ELSE u.e END
          FROM unnest(s."washCare") WITH ORDINALITY AS u(e, i)
          ORDER BY u.i
        ),
        "updatedAt" = now()
    WHERE EXISTS (SELECT 1 FROM unnest(s."washCare") AS u(e) WHERE ${sqlKey(e)} = ${washKey(oldLabel)})
    RETURNING s.code`
  return rows.map((r) => r.code).sort()
}

/**
 * Saves a Wash care option and, in the same transaction, renames it on every
 * style that has it (the style keeps the name, as with collar and fit). Says
 * which styles were renamed, and which print a new symbol when it changed.
 */
export async function saveWashCareOption(id: string, data: Record<string, unknown>, before: { label: string; behavesAs: string | null }) {
  return prisma.$transaction(async (tx) => {
    const updated = await tx.dropdownValue.update({ where: { id }, data })
    const renamed = updated.label !== before.label
    const newSymbol = (updated.behavesAs ?? null) !== (before.behavesAs ?? null)
    const renamedOn = renamed ? await renameOnStyles(before.label, updated.label, tx) : []
    const symbolOn = !newSymbol ? [] : renamed ? renamedOn : (await stylesWithWashCare(before.label, tx)).map((s) => s.code)
    return { updated, renamedOn, symbolOn }
  })
}

/** "LD-SH-2601, LD-SH-2602 and 3 more": at most ten codes named. */
export const someCodes = (codes: string[]) => (codes.length > 10 ? `${codes.slice(0, 10).join(', ')} and ${codes.length - 10} more` : codes.join(', '))

/** "1 style (LD-SH-2601)", "3 styles (…)". */
export const onStyles = (codes: string[]) => `${codes.length} ${codes.length === 1 ? 'style' : 'styles'} (${someCodes(codes)})`
