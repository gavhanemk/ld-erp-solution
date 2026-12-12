import { randomBytes } from 'node:crypto'
import bcrypt from 'bcryptjs'
import type { Prisma } from '@prisma/client'
import { AppError } from '../../middleware/errorHandler'
import { getNumericPreference } from '../../lib/preferences'
import { forgetAccess } from '../../lib/access'
import { toE164 } from '../../lib/phone'

/*
 * A contractor's own login (docs/16 §5.2, R35): a user linked to one contractor
 * from the Contractors master, signing in on a phone with the phone number and
 * a PIN. It has the Contractor role, which opens My Work only; what the login
 * can reach is enforced in the API (services/sticker/scope.ts), not by the role.
 */

type Tx = Prisma.TransactionClient

export const CONTRACTOR_ROLE = 'Contractor'
/** The Contractor role's grants: its own home and nothing else. */
const CONTRACTOR_GRANTS: Array<[string, string]> = [
  ['production.my-work', 'view'],
  ['production.my-work', 'create'],
]
const ROUNDS = 10

/** The Contractor role, made the first time a contractor is given a login. */
export async function ensureContractorRole(tx: Tx) {
  const had = await tx.role.findUnique({ where: { name: CONTRACTOR_ROLE }, select: { id: true } })
  if (had) return had.id
  const role = await tx.role.create({
    data: { name: CONTRACTOR_ROLE, description: "A contractor's own login: My Work only — what is coming to them, what they hold, what they did today", isSystem: true },
  })
  for (const [module, action] of CONTRACTOR_GRANTS) {
    const p = await tx.permission.upsert({ where: { module_action: { module, action } }, update: {}, create: { module, action } })
    await tx.rolePermission.create({ data: { roleId: role.id, permissionId: p.id } })
  }
  return role.id
}

async function checkedPin(pin: string) {
  const length = await getNumericPreference('contractorPinLength', 6)
  if (!new RegExp(`^\\d{${length}}$`).test(pin)) throw new AppError(`The PIN is ${length} numbers.`, 400, 'BAD_PIN')
  if (/^(\d)\1+$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin)) {
    throw new AppError('That PIN is too easy to guess: no repeated or running numbers.', 400, 'WEAK_PIN')
  }
  return pin
}

async function checkedPhone(tx: Tx, raw: string, userId: string | null) {
  const company = await tx.company.findFirst({ select: { phoneCountryCode: true } })
  const e164 = toE164(raw, company?.phoneCountryCode)
  if (!e164.ok) throw new AppError(e164.message, 400, 'BAD_PHONE')
  const taken = await tx.user.findUnique({ where: { pinPhone: e164.phone }, select: { id: true, name: true } })
  if (taken && taken.id !== userId) throw new AppError(`${e164.phone} already signs in as ${taken.name}.`, 409, 'PHONE_TAKEN')
  return e164.phone
}

/**
 * Gives a contractor a login, or changes its phone and PIN: the user named
 * after the contractor, with no email and a password nobody knows, on the
 * Contractor role. A PIN set here unlocks a locked login.
 */
export async function setContractorLogin(tx: Tx, input: { contractorId: string; phone: string; pin: string }) {
  const contractor = await tx.contractor.findUnique({ where: { id: input.contractorId }, select: { id: true, code: true, name: true, isActive: true } })
  if (!contractor?.isActive) throw new AppError('That contractor is not in the Contractors master, or is no longer in use.', 400, 'BAD_CONTRACTOR')
  const pin = await checkedPin(input.pin)
  const existing = await tx.user.findUnique({ where: { contractorId: contractor.id }, select: { id: true } })
  const pinPhone = await checkedPhone(tx, input.phone, existing?.id ?? null)
  const roleId = await ensureContractorRole(tx)
  const pinHash = await bcrypt.hash(pin, ROUNDS)
  const user = existing
    ? await tx.user.update({ where: { id: existing.id }, data: { pinPhone, pinHash, pinFailedCount: 0, pinLockedUntil: null, phone: input.phone.trim(), roleId } })
    : await tx.user.create({
        data: {
          name: contractor.name,
          email: null,
          phone: input.phone.trim(),
          // Never used: a contractor signs in by phone and PIN only.
          passwordHash: await bcrypt.hash(randomBytes(24).toString('hex'), ROUNDS),
          roleId,
          contractorId: contractor.id,
          pinPhone,
          pinHash,
        },
      })
  forgetAccess(user.id)
  return { user, contractor, created: !existing, pinPhone }
}

/** Unlocks a contractor's login without changing its PIN. */
export async function unlockContractorLogin(tx: Tx, userId: string) {
  const user = await tx.user.findUnique({ where: { id: userId }, select: { contractorId: true, name: true } })
  if (!user?.contractorId) throw new AppError('That is not a contractor’s login.', 400, 'NOT_CONTRACTOR_LOGIN')
  await tx.user.update({ where: { id: userId }, data: { pinFailedCount: 0, pinLockedUntil: null } })
  return user
}
