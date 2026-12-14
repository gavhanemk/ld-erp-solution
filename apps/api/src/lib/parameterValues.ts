import type { Prisma } from '@prisma/client'
import { prisma } from '@ld-erp/database'
import { ZodError } from 'zod'
import { nextValueCode } from './variants'

type Db = Prisma.TransactionClient | typeof prisma

/**
 * Refuses a name or code another value of the parameter already has, however
 * it is capitalised, naming that value: "Colour has Navy (NAV) already."
 */
export async function parameterValueClash(db: Db, parameterId: string, field: 'name' | 'code', value: string, exceptId?: string) {
  const clash = await db.parameterValue.findFirst({
    where: { parameterId, [field]: { equals: value, mode: 'insensitive' }, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
    include: { parameter: { select: { name: true } } },
  })
  if (clash) {
    const off = clash.isActive ? '' : ' (switched off: edit it and tick Active to use it again)'
    throw new ZodError([{ code: 'custom', path: [field], message: `${clash.parameter.name} has ${clash.name} (${clash.code}) already${off}.` }])
  }
}

/**
 * A new value of a parameter, as Masters → Parameters adds one: its name once
 * however capitalised, a code made from the name, at the end of the list.
 * A sample's style form adds a buyer's colour this way (14 Dec 2026).
 */
export async function addParameterValue(db: Db, parameterId: string, name: string) {
  const clean = name.trim()
  await parameterValueClash(db, parameterId, 'name', clean)
  const count = await db.parameterValue.count({ where: { parameterId } })
  return db.parameterValue.create({
    data: { parameterId, name: clean, code: await nextValueCode(db, parameterId, clean), sortOrder: (count + 1) * 10 },
    select: { id: true, name: true, code: true },
  })
}
