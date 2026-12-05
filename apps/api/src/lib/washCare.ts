import { Prisma } from '@prisma/client'
import { prisma } from '@ld-erp/database'
import { washCareName, washKey } from '@ld-erp/shared'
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
