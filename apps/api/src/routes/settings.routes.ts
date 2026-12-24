import { createHash } from 'node:crypto'
import { BRAND_NUMBERED, brandNumberForms, docInfix, ownBrandPrefixes } from '../lib/brandNumber'
import { DEFAULT_TERMS, getPurchaseBillTo, PURCHASE_BILL_TO_KEY, staleTitle } from '../lib/printData'
import { Router } from 'express'
import { z } from 'zod'
import bcrypt from 'bcryptjs'
import type { Prisma } from '@prisma/client'
import { prisma } from '@ld-erp/database'
import { termsOn } from '../services/tds.service'
import { formatDocumentNumber } from '../lib/docNumber'
import { numbersInUse, peekNextNumber, seriesIsChecked } from '../lib/numberSeries'
import { AppError } from '../middleware/errorHandler'
import { requirePermission, type AuthRequest } from '../middleware/auth'
import { writeAuditLog } from '../lib/audit'
import { samplingEnabled } from '../lib/pilot'
import { gstin, updateCompanySchema } from '../schemas/master.schemas'
import {
  PREFERENCES,
  changeOwnPasswordSchema,
  createNumberSeriesSchema,
  createRoleSchema,
  createTaxRateSchema,
  createTdsSectionSchema,
  createUserSchema,
  preferencesPatchSchema,
  resetPasswordSchema,
  updateNumberSeriesSchema,
  updateRoleSchema,
  updateTaxRateSchema,
  updateTdsSectionSchema,
  tdsRateSchema,
  updateUserSchema,
  withDefaults,
} from '../schemas/settings.schemas'
import { getPreferences, invalidatePreferences } from '../lib/preferences'
import { setContractorLogin, unlockContractorLogin } from '../services/sticker/contractorLogin.service'
import {
  AI_MODELS,
  PROVIDER_LABEL,
  getAiConfig,
  getReaderConfig,
  isReaderKeyFormat,
  maskKey,
  saveAiConfig,
  saveReaderConfig,
  type ReaderConfig,
  type ReaderModel,
} from '../lib/aiConfig'
import { OPENROUTER_BASE, fetchReadingModels, resolveReaderModel } from '../services/techPackReader/models'
import { checkStorageAccess } from '../lib/storage'
import { getStorageConfig, saveStorageConfig, type StorageConfig } from '../lib/storageConfig'
import { testAssistant } from '../services/ai.service'
import { forgetAccess, expandGrants } from '../lib/access'
import { STYLE_SERIES } from '../lib/masterCode'
import { ACCESS_CATALOG, ACTIONS, ACTION_LABELS as CATALOG_ACTION_LABELS, CATALOG_PERMISSIONS, SUPER_ROLE } from '../lib/accessCatalog'

const router = Router()

/** Company profile, number series, tax rates and preferences. */
const SETTINGS = 'settings'
/** Users, roles and the activity trail — a narrower group than SETTINGS. */
const ADMIN = 'admin'


const BCRYPT_ROUNDS = 10

/** There is exactly one company row per install, so nothing should ask which. */
async function companyId(): Promise<string> {
  const company = await prisma.company.findFirst({ select: { id: true } })
  if (!company) {
    throw new AppError('Company profile is not set up yet. Seed the database first.', 409, 'NO_COMPANY')
  }
  return company.id
}

// ═══════════════════════════════════════════
// COMPANY
// ═══════════════════════════════════════════

router.get('/company', requirePermission(SETTINGS, 'view'), async (_req, res) => {
  const company = await prisma.company.findFirst()
  if (!company) throw new AppError('Company profile not set up yet', 404, 'NOT_FOUND')
  res.json({ success: true, data: company })
})

router.patch('/company', requirePermission(SETTINGS, 'edit'), async (req: AuthRequest, res) => {
  const { confirmStickerLinkChange, ...data } = updateCompanySchema.parse(req.body)

  const before = await prisma.company.findFirst()
  if (!before) throw new AppError('Company profile not set up yet', 404, 'NOT_FOUND')

  // The sticker link address, once set, is on every QR printed since (docs/16 §9):
  // changing or clearing it waits for the person to say they have read why.
  const linkChanged = data.stickerLinkAddress !== undefined && (data.stickerLinkAddress ?? null) !== (before.stickerLinkAddress ?? null)
  if (linkChanged && before.stickerLinkAddress && !confirmStickerLinkChange) {
    throw new AppError(
      `Stickers already printed will open the old address (${before.stickerLinkAddress}) on phone cameras. The ERP's own scanner still reads them. Confirm the change to go ahead.`,
      409,
      'CONFIRM_STICKER_LINK',
    )
  }

  const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null)
  if (data.booksStartDate !== undefined && day(data.booksStartDate) !== day(before.booksStartDate)) {
    throw new AppError(
      'The day the books start is set in Accounts → Chart of Accounts, where it is checked against the vouchers already in the books and kept with a reason.',
      409,
      'BOOKS_START_IN_ACCOUNTS',
    )
  }
  if (data.fyStartMonth !== undefined && data.fyStartMonth !== before.fyStartMonth && (await prisma.voucher.count()) > 0) {
    throw new AppError('The month the financial year starts in is fixed once the books have vouchers: moving it would restate every year already in them.', 409, 'FY_START_FIXED')
  }

  const after = await prisma.company.update({ where: { id: before.id }, data })

  await writeAuditLog(req, {
    module: SETTINGS,
    action: 'UPDATE',
    entityType: 'Company',
    entityId: after.id,
    before,
    after,
  })
  // Its own entry, so the address a sticker was printed with can always be found.
  if (linkChanged) {
    await writeAuditLog(req, {
      module: SETTINGS,
      action: 'UPDATE',
      entityType: 'StickerLinkAddress',
      entityId: after.id,
      before: { stickerLinkAddress: before.stickerLinkAddress },
      after: { stickerLinkAddress: after.stickerLinkAddress, confirmed: !!confirmStickerLinkChange },
    })
  }

  res.json({ success: true, data: after })
})

// ═══════════════════════════════════════════
// USERS
// ═══════════════════════════════════════════

/** Everything about a user except the password hash, which never leaves the server. */
const userView = {
  id: true,
  name: true,
  email: true,
  phone: true,
  employeeCode: true,
  status: true,
  roleId: true,
  avatarUrl: true,
  lastLoginAt: true,
  createdAt: true,
  role: { select: { id: true, name: true } },
  // A contractor's own login (docs/16 §5.2): its sign-in phone, and whether wrong PINs have locked it.
  contractorId: true,
  contractor: { select: { id: true, code: true, name: true } },
  pinPhone: true,
  pinLockedUntil: true,
} as const

router.get('/users', requirePermission(ADMIN, 'view'), async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : ''

  const users = await prisma.user.findMany({
    where: q
      ? {
          OR: [
            { name: { contains: q, mode: 'insensitive' } },
            { email: { contains: q, mode: 'insensitive' } },
            { employeeCode: { contains: q, mode: 'insensitive' } },
          ],
        }
      : undefined,
    select: userView,
    orderBy: [{ status: 'asc' }, { name: 'asc' }],
  })

  res.json({ success: true, data: users, pagination: { page: 1, limit: users.length, total: users.length, pages: 1 } })
})

router.post('/users', requirePermission(ADMIN, 'create'), async (req: AuthRequest, res) => {
  const data = createUserSchema.parse(req.body)

  const role = await prisma.role.findUnique({ where: { id: data.roleId } })
  if (!role) throw new AppError('That role no longer exists', 400, 'INVALID_ROLE')
  assertMayGiveRole(req, role.name)

  const existing = await prisma.user.findUnique({ where: { email: data.email } })
  if (existing) throw new AppError('Someone already signs in with that email address', 409, 'DUPLICATE_EMAIL')

  const { password, ...rest } = data
  const user = await prisma.user.create({
    data: { ...rest, passwordHash: await bcrypt.hash(password, BCRYPT_ROUNDS) },
    select: userView,
  })

  await writeAuditLog(req, {
    module: ADMIN,
    action: 'CREATE',
    entityType: 'User',
    entityId: user.id,
    after: user,
  })

  res.status(201).json({ success: true, data: user })
})

router.patch('/users/:id', requirePermission(ADMIN, 'edit'), async (req: AuthRequest, res) => {
  const data = updateUserSchema.parse(req.body)

  const before = await prisma.user.findUnique({ where: { id: req.params.id }, select: userView })
  if (!before) throw new AppError('User not found', 404, 'NOT_FOUND')

  const isSelf = req.user?.id === before.id

  // Editing your own role or status is how an administrator accidentally locks
  // themselves out, and it would also leave the token in their browser
  // claiming permissions the database no longer grants.
  if (isSelf && data.roleId && data.roleId !== before.roleId) {
    throw new AppError('You cannot change your own role. Ask another administrator.', 400, 'SELF_ROLE_CHANGE')
  }
  if (isSelf && data.status && data.status !== before.status) {
    throw new AppError('You cannot change your own status.', 400, 'SELF_STATUS_CHANGE')
  }

  if (data.roleId && data.roleId !== before.roleId) {
    const role = await prisma.role.findUnique({ where: { id: data.roleId } })
    if (!role) throw new AppError('That role no longer exists', 400, 'INVALID_ROLE')
    assertMayGiveRole(req, role.name)
    // Taking Super Admin away is as much a Super Admin's call as giving it.
    assertMayGiveRole(req, before.role.name)
  }

  // Losing every administrator means nobody can ever create one again.
  const losingAdmin =
    before.role.name === SUPER_ROLE &&
    ((data.roleId && data.roleId !== before.roleId) || (data.status && data.status !== 'ACTIVE'))

  if (losingAdmin) await assertAnotherAdminRemains(before.id)

  if (data.email && data.email !== before.email) {
    const clash = await prisma.user.findUnique({ where: { email: data.email } })
    if (clash) throw new AppError('Someone already signs in with that email address', 409, 'DUPLICATE_EMAIL')
  }

  const after = await prisma.user.update({
    where: { id: before.id },
    data,
    select: userView,
  })
  forgetAccess(after.id)

  await writeAuditLog(req, {
    module: ADMIN,
    action: 'UPDATE',
    entityType: 'User',
    entityId: after.id,
    before,
    after,
  })

  res.json({ success: true, data: after })
})

const contractorLoginSchema = z.object({
  contractorId: z.string().min(1, 'Pick the contractor'),
  phone: z.string().trim().min(4, 'Enter the phone they sign in with').max(30),
  pin: z.string().trim().min(4, 'Enter the PIN').max(8),
})

/**
 * POST /users/contractor-login — a contractor's own login, or a new phone or
 * PIN for one (docs/16 §5.2): signs in by phone and PIN, sees only its own
 * work. A new PIN unlocks a locked login.
 */
router.post('/users/contractor-login', requirePermission(ADMIN, 'create'), async (req: AuthRequest, res) => {
  const data = contractorLoginSchema.parse(req.body)
  const done = await prisma.$transaction((tx) => setContractorLogin(tx, data))
  const user = await prisma.user.findUniqueOrThrow({ where: { id: done.user.id }, select: userView })
  await writeAuditLog(req, {
    module: ADMIN,
    action: done.created ? 'CREATE' : 'UPDATE',
    entityType: 'User',
    entityId: user.id,
    after: { ...user, pinSet: true },
  })
  res.status(done.created ? 201 : 200).json({
    success: true,
    message: done.created
      ? `${done.contractor.code} ${done.contractor.name} can now sign in on a phone with ${done.pinPhone} and the PIN.`
      : `${done.contractor.code} ${done.contractor.name}'s sign-in is now ${done.pinPhone} with the new PIN.`,
    data: user,
  })
})

/** POST /users/:id/unlock-pin — a contractor's login locked by wrong PINs, opened again. */
router.post('/users/:id/unlock-pin', requirePermission(ADMIN, 'edit'), async (req: AuthRequest, res) => {
  const user = await prisma.$transaction((tx) => unlockContractorLogin(tx, req.params.id))
  await writeAuditLog(req, { module: ADMIN, action: 'UPDATE', entityType: 'User', entityId: req.params.id, after: { pinUnlocked: true } })
  res.json({ success: true, message: `${user.name} can sign in again.` })
})

router.post('/users/:id/reset-password', requirePermission(ADMIN, 'edit'), async (req: AuthRequest, res) => {
  const { password } = resetPasswordSchema.parse(req.body)

  const user = await prisma.user.findUnique({ where: { id: req.params.id }, select: { id: true, name: true } })
  if (!user) throw new AppError('User not found', 404, 'NOT_FOUND')

  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await bcrypt.hash(password, BCRYPT_ROUNDS) },
  })

  // The password itself must never reach the audit trail, so only the fact of
  // the reset is recorded.
  await writeAuditLog(req, {
    module: ADMIN,
    action: 'UPDATE',
    entityType: 'User',
    entityId: user.id,
    after: { passwordReset: true },
  })

  res.json({ success: true, message: `Password reset for ${user.name}.` })
})

/**
 * Users are referenced by every document they ever touched, so they are
 * deactivated rather than deleted. An inactive user is refused at login.
 */
router.delete('/users/:id', requirePermission(ADMIN, 'delete'), async (req: AuthRequest, res) => {
  const before = await prisma.user.findUnique({ where: { id: req.params.id }, select: userView })
  if (!before) throw new AppError('User not found', 404, 'NOT_FOUND')

  if (req.user?.id === before.id) {
    throw new AppError('You cannot deactivate your own account.', 400, 'SELF_DEACTIVATE')
  }
  if (before.role.name === SUPER_ROLE) await assertAnotherAdminRemains(before.id)

  const after = await prisma.user.update({
    where: { id: before.id },
    data: { status: 'INACTIVE' },
    select: userView,
  })
  forgetAccess(after.id)

  await writeAuditLog(req, {
    module: ADMIN,
    action: 'DELETE',
    entityType: 'User',
    entityId: after.id,
    before,
    after,
  })

  res.json({ success: true, message: `${after.name} can no longer sign in.`, data: after })
})

/**
 * Everything in the ERP that names a person, counted.
 *
 * Read from the database's own list of links to the users table rather than
 * kept by hand: there are a hundred of them, and a new one added next month
 * must stop a delete without anybody remembering to add it here. Half of them
 * would not even refuse a delete — they are set to blank instead, so an
 * approved order would quietly stop saying who approved it. Their own
 * notifications and assistant chats are left out: those are theirs, and go
 * with them.
 */
const PERSONAL_TABLES = new Set(['notifications', 'ai_conversations'])

async function recordsNaming(userId: string): Promise<Array<{ table: string; count: number }>> {
  const links = await prisma.$queryRaw<Array<{ table: string; column: string }>>`
    SELECT cl.relname AS "table", att.attname AS "column"
    FROM pg_constraint c
    JOIN pg_class cl ON cl.oid = c.conrelid
    JOIN pg_namespace ns ON ns.oid = cl.relnamespace
    JOIN pg_attribute att ON att.attrelid = c.conrelid AND att.attnum = ANY(c.conkey)
    WHERE c.contype = 'f' AND c.confrelid = 'ld_erp.users'::regclass AND ns.nspname = 'ld_erp'`
  const checked = links.filter((l) => !PERSONAL_TABLES.has(l.table))
  if (!checked.length) return []
  // The names come from the database's own catalogue, never from the request,
  // and are quoted as identifiers; the id is the one bound parameter.
  const ident = (s: string) => `"${s.replace(/"/g, '""')}"`
  const sql = checked
    .map(
      (l, i) =>
        `SELECT ${i} AS i, COUNT(*)::int AS n FROM "ld_erp".${ident(l.table)} WHERE ${ident(l.column)} = $1`,
    )
    .join(' UNION ALL ')
  const counts = await prisma.$queryRawUnsafe<Array<{ i: number; n: number }>>(sql, userId)
  const byTable = new Map<string, number>()
  for (const c of counts) {
    if (!c.n) continue
    const table = checked[c.i].table
    byTable.set(table, (byTable.get(table) ?? 0) + c.n)
  }
  return [...byTable.entries()]
    .map(([table, count]) => ({ table, count }))
    .sort((a, b) => b.count - a.count)
}

/** "purchase_orders" as people say it. */
const TABLE_WORDS: Record<string, string> = {
  audit_logs: 'activity log entries',
  grn: 'goods receipts',
  customer_grn: 'Job Work In receipts',
  purchase_invoices: 'purchase bills',
  material_requisitions: 'requisitions',
  bom: 'bills of materials',
  wip_events: 'production entries',
  garment_events: 'garment records',
  stock_package_moves: 'package movements',
  acc_vouchers: 'vouchers',
}
const tableWords = (t: string) => TABLE_WORDS[t] ?? t.replace(/^acc_/, '').replace(/_/g, ' ')

/**
 * Whether a person can be deleted, asked before the delete window offers to:
 * what the ERP holds with their name on, in words, and the answer.
 */
router.get('/users/:id/records', requirePermission(ADMIN, 'delete'), async (req: AuthRequest, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.params.id }, select: { id: true, name: true, status: true } })
  if (!user) throw new AppError('User not found', 404, 'NOT_FOUND')
  const found = await recordsNaming(user.id)
  const isSelf = req.user?.id === user.id
  res.json({
    success: true,
    data: {
      total: found.reduce((t, f) => t + f.count, 0),
      records: found.map((f) => ({ what: tableWords(f.table), count: f.count })),
      canDelete: !found.length && !isSelf,
      reason: isSelf ? 'You cannot delete your own account.' : null,
    },
  })
})

/**
 * Deleting a person outright — for an account made by mistake or a test
 * sign-in that never did anything. Anyone the ERP has a record of is refused,
 * with what was found, and is to be made inactive instead: their name has to
 * stay on what they did.
 */
router.delete('/users/:id/permanent', requirePermission(ADMIN, 'delete'), async (req: AuthRequest, res) => {
  const before = await prisma.user.findUnique({ where: { id: req.params.id }, select: userView })
  if (!before) throw new AppError('User not found', 404, 'NOT_FOUND')

  if (req.user?.id === before.id) {
    throw new AppError('You cannot delete your own account.', 400, 'SELF_DELETE')
  }
  if (before.role.name === SUPER_ROLE && before.status === 'ACTIVE') await assertAnotherAdminRemains(before.id)

  const found = await recordsNaming(before.id)
  if (found.length) {
    const total = found.reduce((t, f) => t + f.count, 0)
    const list = found
      .slice(0, 3)
      .map((f) => `${tableWords(f.table)} (${f.count.toLocaleString('en-IN')})`)
      .join(', ')
    throw new AppError(
      `${before.name} cannot be deleted: the ERP has ${total.toLocaleString('en-IN')} ${total === 1 ? 'record' : 'records'} with their name on — ${list}${found.length > 3 ? ' and more' : ''}. Deleting would lose who made them. Make the account inactive instead; it then cannot sign in.`,
      409,
      'USER_HAS_RECORDS',
    )
  }

  await prisma.$transaction(async (tx) => {
    const convs = await tx.aIConversation.findMany({ where: { userId: before.id }, select: { id: true } })
    if (convs.length) await tx.aIMessage.deleteMany({ where: { conversationId: { in: convs.map((c) => c.id) } } })
    await tx.aIConversation.deleteMany({ where: { userId: before.id } })
    await tx.notification.deleteMany({ where: { userId: before.id } })
    await tx.user.delete({ where: { id: before.id } })
  })
  forgetAccess(before.id)

  await writeAuditLog(req, {
    module: ADMIN,
    action: 'DELETE',
    entityType: 'User',
    entityId: before.id,
    before,
    after: { deleted: true },
  })

  res.json({ success: true, message: `${before.name} has been deleted.` })
})

async function assertAnotherAdminRemains(excludingUserId: string): Promise<void> {
  const others = await prisma.user.count({
    where: {
      id: { not: excludingUserId },
      status: 'ACTIVE',
      role: { name: SUPER_ROLE },
    },
  })
  if (others === 0) {
    throw new AppError(
      'This is the last active administrator. Give someone else the Admin role first, or nobody will be able to manage the ERP.',
      400,
      'LAST_ADMIN',
    )
  }
}

/** Anyone may change their own password, whatever their role. */
router.post('/change-password', async (req: AuthRequest, res) => {
  if (!req.user) throw new AppError('Unauthorized', 401)
  const { currentPassword, newPassword } = changeOwnPasswordSchema.parse(req.body)

  const user = await prisma.user.findUnique({ where: { id: req.user.id } })
  if (!user) throw new AppError('User not found', 404, 'NOT_FOUND')

  if (!(await bcrypt.compare(currentPassword, user.passwordHash))) {
    throw new AppError('Your current password is not correct', 400, 'BAD_PASSWORD')
  }
  if (await bcrypt.compare(newPassword, user.passwordHash)) {
    throw new AppError('Choose a password you have not used here before', 400, 'SAME_PASSWORD')
  }

  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await bcrypt.hash(newPassword, BCRYPT_ROUNDS) },
  })

  await writeAuditLog(req, {
    module: ADMIN,
    action: 'UPDATE',
    entityType: 'User',
    entityId: user.id,
    after: { passwordChanged: true },
  })

  res.json({ success: true, message: 'Password changed.' })
})

// ═══════════════════════════════════════════
// ROLES AND PERMISSIONS
// ═══════════════════════════════════════════

/**
 * Plain-English names for the permission matrix. The matrix itself is seeded as
 * bare module/action pairs, which read as jargon on screen.
 */
const MODULE_LABELS: Record<string, string> = {
  dashboard: 'Dashboard',
  masters: 'Master data',
  sales: 'Sales',
  purchase: 'Purchase',
  inventory: 'Inventory',
  production: 'Production',
  sampling: 'Sampling',
  accounts: 'Accounts',
  hr: 'HR & Payroll',
  vhagar: 'VHAGAR brand',
  maintenance: 'Maintenance',
  ai: 'AI assistant',
  settings: 'Settings',
  admin: 'Users & roles',
}

const ACTION_LABELS: Record<string, string> = {
  view: 'View',
  create: 'Add',
  edit: 'Edit',
  delete: 'Remove',
  approve: 'Approve',
  export: 'Export',
}

/**
 * Some tick boxes do not mean what their column heading says.
 *
 * "Add" under AI assistant does not mean adding assistants — it means this role
 * may change records by asking the assistant to. Six identical column headings
 * across thirteen rows is efficient to build and easy to misread, and a wrongly
 * ticked box here hands somebody the ability to edit master data from a chat.
 */
const ACTION_LABEL_OVERRIDES: Record<string, string> = {
  'sales.charge-gst:edit': 'Allow',
  'masters.costing:view': 'Allow',
  'accounts.books-reopen:approve': 'Allow',
  'ai:create': 'May change records',
  'ai:edit': 'May change records',
  'ai:delete': 'May change records',
  'ai:approve': 'May approve documents',
  'ai:view': 'May use the assistant',
  'ai:export': 'May export answers',
}

/**
 * The matrix the role editor draws: every module, every screen in it, and the
 * actions that mean something on each screen — from the access catalogue,
 * which is also what the server checks against.
 */
router.get('/permissions', requirePermission(ADMIN, 'view'), async (_req, res) => {
  const data = ACCESS_CATALOG.map((m) => ({
    module: m.key,
    label: m.label,
    screens: m.screens.map((sc) => ({
      key: sc.key,
      label: sc.label,
      hint: sc.hint ?? null,
      // Given only by ticking its own box: "Allow all" and a column's switch leave it alone.
      explicit: sc.explicit === true,
      actions: sc.actions.map((action) => ({
        action,
        label: ACTION_LABEL_OVERRIDES[`${sc.key}:${action}`] ?? CATALOG_ACTION_LABELS[action],
        key: `${sc.key}:${action}`,
      })),
    })),
  }))
  res.json({ success: true, data, actions: ACTIONS.map((action) => ({ action, label: CATALOG_ACTION_LABELS[action] })) })
})

router.get('/roles', requirePermission(ADMIN, 'view'), async (_req, res) => {
  const roles = await prisma.role.findMany({
    orderBy: [{ isSystem: 'desc' }, { name: 'asc' }],
    include: {
      permissions: { include: { permission: true } },
      _count: { select: { users: true } },
    },
  })

  res.json({
    success: true,
    data: roles.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      isSystem: r.isSystem,
      userCount: r._count.users,
      // Super Admin bypasses the matrix in the auth middleware, so listing
      // its rows and pretending they can be revoked would be misleading.
      unrestricted: r.name === SUPER_ROLE,
      // Spelt out screen by screen: a role set up before screens existed
      // holds "purchase:create", which the editor shows as every Purchase
      // screen ticked, and saves back screen by screen.
      permissions: expandGrants(r.permissions.map((rp) => `${rp.permission.module}:${rp.permission.action}`)),
    })),
  })
})

router.post('/roles', requirePermission(ADMIN, 'create'), async (req: AuthRequest, res) => {
  const data = createRoleSchema.parse(req.body)

  const clash = await prisma.role.findUnique({ where: { name: data.name } })
  if (clash) throw new AppError('A role with that name already exists', 409, 'DUPLICATE_ROLE')

  const permissionIds = await resolvePermissionIds(data.permissions)

  const role = await prisma.role.create({
    data: {
      name: data.name,
      description: data.description ?? null,
      permissions: { create: permissionIds.map((permissionId) => ({ permissionId })) },
    },
  })

  await writeAuditLog(req, {
    module: ADMIN,
    action: 'CREATE',
    entityType: 'Role',
    entityId: role.id,
    after: { ...role, permissions: data.permissions },
  })

  res.status(201).json({ success: true, data: role })
})

router.patch('/roles/:id', requirePermission(ADMIN, 'edit'), async (req: AuthRequest, res) => {
  const data = updateRoleSchema.parse(req.body)

  const before = await prisma.role.findUnique({
    where: { id: req.params.id },
    include: { permissions: { include: { permission: true } } },
  })
  if (!before) throw new AppError('Role not found', 404, 'NOT_FOUND')

  if (before.isSystem && data.name && data.name !== before.name) {
    throw new AppError('Built-in roles cannot be renamed', 400, 'SYSTEM_ROLE')
  }
  if (before.name === SUPER_ROLE && (data.permissions || (data.name && data.name !== before.name))) {
    throw new AppError(
      'Super Admin always has full access and cannot be changed. Use the Admin role, or a new one, for anyone who needs less.',
      400,
      'SYSTEM_ROLE',
    )
  }

  if (data.name && data.name !== before.name) {
    const clash = await prisma.role.findUnique({ where: { name: data.name } })
    if (clash) throw new AppError('A role with that name already exists', 409, 'DUPLICATE_ROLE')
  }

  // Permissions are replaced wholesale in one transaction, so a half-applied
  // change can never leave a role with an arbitrary mix of old and new grants.
  const permissionIds = data.permissions ? await resolvePermissionIds(data.permissions) : null

  const after = await prisma.$transaction(async (tx) => {
    if (permissionIds) {
      await tx.rolePermission.deleteMany({ where: { roleId: before.id } })
      if (permissionIds.length > 0) {
        await tx.rolePermission.createMany({
          data: permissionIds.map((permissionId) => ({ roleId: before.id, permissionId })),
        })
      }
    }

    return tx.role.update({
      where: { id: before.id },
      data: {
        ...(data.name ? { name: data.name } : {}),
        ...(data.description !== undefined ? { description: data.description ?? null } : {}),
      },
      include: { permissions: { include: { permission: true } } },
    })
  })

  await writeAuditLog(req, {
    module: ADMIN,
    action: 'UPDATE',
    entityType: 'Role',
    entityId: after.id,
    before: {
      name: before.name,
      description: before.description,
      permissions: before.permissions.map((rp) => `${rp.permission.module}:${rp.permission.action}`),
    },
    after: {
      name: after.name,
      description: after.description,
      permissions: after.permissions.map((rp) => `${rp.permission.module}:${rp.permission.action}`),
    },
  })

  // Access is read from the database and kept for half a minute, so everyone
  // on this role works to the new matrix on their next request.
  forgetAccess()

  res.json({
    success: true,
    message: 'Saved. Everyone on this role works to the new access straight away.',
    data: {
      id: after.id,
      name: after.name,
      description: after.description,
      permissions: after.permissions.map((rp) => `${rp.permission.module}:${rp.permission.action}`),
    },
  })
})

router.delete('/roles/:id', requirePermission(ADMIN, 'delete'), async (req: AuthRequest, res) => {
  const role = await prisma.role.findUnique({
    where: { id: req.params.id },
    include: { _count: { select: { users: true } } },
  })
  if (!role) throw new AppError('Role not found', 404, 'NOT_FOUND')

  if (role.isSystem) throw new AppError('Built-in roles cannot be deleted', 400, 'SYSTEM_ROLE')
  if (role._count.users > 0) {
    throw new AppError(
      `${role._count.users} ${role._count.users === 1 ? 'person is' : 'people are'} still on this role. Move them to another role first.`,
      400,
      'ROLE_IN_USE',
    )
  }

  await prisma.role.delete({ where: { id: role.id } })
  forgetAccess()

  await writeAuditLog(req, {
    module: ADMIN,
    action: 'DELETE',
    entityType: 'Role',
    entityId: role.id,
    before: { name: role.name, description: role.description },
  })

  res.json({ success: true, message: `Role "${role.name}" deleted.` })
})

/**
 * Only a Super Admin gives anyone the Super Admin role, or takes it away:
 * otherwise anybody allowed to edit people could make themselves one.
 */
function assertMayGiveRole(req: AuthRequest, roleName: string) {
  if (roleName === SUPER_ROLE && !req.user?.superAdmin) {
    throw new AppError('Only a Super Admin can give or take away the Super Admin role.', 403, 'SUPER_ADMIN_ONLY')
  }
}

/**
 * Every permission the access catalogue knows exists as a row, so a role can
 * be given it. Screens are added to the catalogue over time; their rows are
 * made here the first time a role is saved after that, once per server start.
 */
let catalogueSynced = false
async function syncCatalogue() {
  if (catalogueSynced) return
  await prisma.permission.createMany({ data: CATALOG_PERMISSIONS, skipDuplicates: true })
  catalogueSynced = true
}

/** Turns "sales:create" keys into permission ids, rejecting anything unknown. */
async function resolvePermissionIds(keys: string[]): Promise<string[]> {
  if (keys.length === 0) return []
  await syncCatalogue()

  const wanted = new Set(keys)
  const permissions = await prisma.permission.findMany()
  const found = permissions.filter((p) => wanted.has(`${p.module}:${p.action}`))

  if (found.length !== wanted.size) {
    const known = new Set(permissions.map((p) => `${p.module}:${p.action}`))
    const unknown = [...wanted].filter((k) => !known.has(k))
    throw new AppError(`Unknown permission: ${unknown.join(', ')}`, 400, 'UNKNOWN_PERMISSION')
  }

  return found.map((p) => p.id)
}

// ═══════════════════════════════════════════
// DOCUMENT NUMBERING
// ═══════════════════════════════════════════

/** What each seeded document type is called in conversation. */
const DOC_TYPE_LABELS: Record<string, string> = {
  SO: 'Sales order',
  // Purchase orders and service purchase orders share this one series.
  PO: 'Purchase & service order',
  MO: 'Manufacturing order',
  GRN: 'Goods receipt',
  // The L part of a received lot's number (lib/lotNumber): never restarts.
  LOT: 'Lot number (goods received)',
  INV: 'Sales invoice',
  MR: 'Material requisition',
  DC: 'Delivery challan',
  PL: 'Packing list',
  VCH: 'Voucher',
  FGR: 'Finished goods in',
  RCPT: 'Payment receipt',
  QT: 'Quotation',
  CN: 'Credit note',
  PV: 'Payment voucher',
  RV: 'Receipt voucher',
  CV: 'Contra voucher',
  JV: 'Journal voucher',
  // A Job Work In receipt's lot; its materials -01, -02 and their rolls under it (5 Dec 2026).
  JWLOT: 'Lot number (Job Work In)',
  // An opening-stock entry's lot; its materials -01, -02 under it (22 Dec 2026).
  OPLOT: 'Lot number (Opening stock)',
  SILOT: 'Lot number (Stock in)',
  RPLOT: 'Lot number (Supplier replacement goods)',
  // Bundles of one order washed together (docs/16 R25).
  WL: 'Wash lot',
}

/**
 * What the next number off this series will look like — SO-2425-0001.
 *
 * Built by the same function that issues the real one, rather than a second
 * copy of the same arithmetic. The copy that used to live here had already
 * drifted: a series with no financial year previewed as "PO--0001" while the
 * order actually written was "PO-0001". A preview that disagrees with the
 * document is worse than no preview.
 */
function sampleNumber(s: {
  docType: string
  prefix: string
  separator: string
  financialYear: string
  lastNumber: number
  padding: number
}): string {
  return formatDocumentNumber({ ...s, lastNumber: s.lastNumber + 1, infix: docInfix(s.docType) })
}

/**
 * The last number a series gave and the one it gives next, as the documents
 * print them. Sales orders, quotations and MOs print each brand's prefix on the
 * one count (lib/brandNumber): their next number is shown with the default
 * brand's, their last as the document that carries it, and the brands'
 * prefixes come with them.
 */
async function shownNumbers(s: { docType: string; prefix: string; separator: string; financialYear: string; lastNumber: number; padding: number }) {
  if (!BRAND_NUMBERED.has(s.docType)) {
    return { lastUsedNumber: s.lastNumber > 0 ? formatDocumentNumber(s) : null, nextNumber: await peekNextNumber(prisma, s) }
  }
  const brandPrefixes = await ownBrandPrefixes(prisma)
  const shownPrefix = brandPrefixes[0] ?? s.prefix
  const infix = docInfix(s.docType)
  let lastUsedNumber: string | null = null
  if (s.lastNumber > 0) {
    const forms = (await brandNumberForms(prisma, s.prefix)).map((prefix) => formatDocumentNumber({ ...s, prefix, infix }))
    lastUsedNumber = (await numbersInUse(prisma, s.docType, forms))[0] ?? formatDocumentNumber({ ...s, prefix: shownPrefix, infix })
  }
  return { lastUsedNumber, nextNumber: formatDocumentNumber({ ...s, prefix: shownPrefix, lastNumber: s.lastNumber + 1, infix }), brandPrefixes }
}

router.get('/number-series', requirePermission(SETTINGS, 'view'), async (_req, res) => {
  const series = await prisma.numberSeries.findMany({
    // The style codes' counters (LDCM-SH-2701) are not document numbering: never renamed or moved by hand.
    where: { companyId: await companyId(), NOT: { docType: { startsWith: STYLE_SERIES } } },
    orderBy: [{ financialYear: 'desc' }, { docType: 'asc' }],
  })

  // What each series gives next — for purchase orders the one after the last
  // number an order holds, which is what the order form previews too.
  const shown = await Promise.all(series.map((s) => shownNumbers(s)))
  res.json({
    success: true,
    data: series.map((s, i) => ({
      ...s,
      label: DOC_TYPE_LABELS[s.docType] ?? s.docType,
      // The current running series (27 Nov 2026): the last number this series
      // has issued, and the one it gives next.
      ...shown[i],
    })),
  })
})

router.post('/number-series', requirePermission(SETTINGS, 'create'), async (req: AuthRequest, res) => {
  const data = createNumberSeriesSchema.parse(req.body)
  const company = await companyId()

  const clash = await prisma.numberSeries.findUnique({
    where: {
      companyId_docType_financialYear: {
        companyId: company,
        docType: data.docType,
        financialYear: data.financialYear,
      },
    },
  })
  if (clash) {
    throw new AppError(
      `${data.docType} already has a series for ${data.financialYear}`,
      409,
      'DUPLICATE_SERIES',
    )
  }

  const created = await prisma.numberSeries.create({ data: { ...data, companyId: company } })

  await writeAuditLog(req, {
    module: SETTINGS,
    action: 'CREATE',
    entityType: 'NumberSeries',
    entityId: created.id,
    after: created,
  })

  res.status(201).json({ success: true, data: { ...created, nextNumber: sampleNumber(created) } })
})

/**
 * Sets the number a series gives next (27 Nov 2026) — to skip ahead, or to
 * start it again from a lower number. Never so that a number already on a
 * document would be issued again: every number from the new one up to the
 * last issued is checked against the documents of that series first. A
 * series whose documents cannot be checked may only be moved forward.
 */
router.patch('/number-series/:id/next', requirePermission(SETTINGS, 'edit'), async (req: AuthRequest, res) => {
  const { nextNumber } = z
    .object({ nextNumber: z.number().int('A whole number').min(1, 'Start from 1 or more').max(99_999_999) })
    .parse(req.body)
  const before = await prisma.numberSeries.findUnique({ where: { id: req.params.id } })
  if (!before) throw new AppError('Number series not found', 404, 'NOT_FOUND')
  const label = DOC_TYPE_LABELS[before.docType] ?? before.docType
  if (nextNumber - 1 < before.lastNumber) {
    if (!seriesIsChecked(before.docType)) {
      throw new AppError(`${label} numbers can only be moved forward.`, 409, 'SERIES_FORWARD_ONLY')
    }
    if (before.lastNumber - nextNumber + 1 > 10_000) {
      throw new AppError('That is too far back to check. Move it back in smaller steps.', 409, 'SERIES_TOO_FAR')
    }
    // A brand-numbered series is checked under every brand's prefix.
    const prefixes = BRAND_NUMBERED.has(before.docType) ? await brandNumberForms(prisma, before.prefix) : [before.prefix]
    const infix = docInfix(before.docType)
    const wanted = Array.from({ length: before.lastNumber - nextNumber + 1 }, (_, i) =>
      prefixes.map((prefix) => formatDocumentNumber({ ...before, prefix, lastNumber: nextNumber + i, infix })),
    ).flat()
    const used = await numbersInUse(prisma, before.docType, wanted)
    if (used.length) {
      const highest = used.sort().at(-1)!
      throw new AppError(
        `${highest} is already on a ${label.toLowerCase()}, so the next number cannot be ${wanted[0]}. The lowest it can start from is the one after ${highest}.`,
        409,
        'NUMBER_IN_USE',
      )
    }
  }
  // Moved ahead, what it skipped stays skipped: a purchase order deleted for
  // good never steps the count back past it (lib/numberSeries). Moved back,
  // it may run on from there again.
  const after = await prisma.numberSeries.update({
    where: { id: before.id },
    data: {
      lastNumber: nextNumber - 1,
      reuseFloor: nextNumber - 1 > before.lastNumber ? nextNumber - 1 : Math.min(before.reuseFloor, nextNumber - 1),
    },
  })
  const shownAfter = await shownNumbers(after)
  const nextAfter = shownAfter.nextNumber
  await writeAuditLog(req, {
    module: SETTINGS,
    action: 'UPDATE',
    entityType: 'NumberSeries',
    entityId: after.id,
    before,
    after,
  })
  res.json({
    success: true,
    data: { ...after, ...shownAfter },
    message: `The next ${label.toLowerCase()} will be ${nextAfter}${shownAfter.brandPrefixes ? ' (each brand its own prefix)' : ''}.`,
  })
})

router.patch('/number-series/:id', requirePermission(SETTINGS, 'edit'), async (req: AuthRequest, res) => {
  const data = updateNumberSeriesSchema.parse(req.body)

  const before = await prisma.numberSeries.findUnique({ where: { id: req.params.id } })
  if (!before) throw new AppError('Number series not found', 404, 'NOT_FOUND')

  // The update is partial, so the length rule has to be re-checked against the
  // pieces that are not changing. A document number over sixteen characters is
  // not valid under Rule 46(b), whichever field pushed it over.
  const merged = {
    prefix: data.prefix ?? before.prefix,
    financialYear: before.financialYear,
    padding: data.padding ?? before.padding,
    separator: data.separator ?? before.separator,
  }
  const sample = [merged.prefix, merged.financialYear, '9'.repeat(merged.padding)].join(
    merged.separator,
  )
  if (sample.length > 16) {
    throw new AppError(
      `That would produce "${sample}" — ${sample.length} characters. The law allows 16. Shorten the prefix.`,
      400,
      'DOC_NUMBER_TOO_LONG',
    )
  }

  // Changing the prefix once documents exist produces two different formats in
  // the same year, which is legal but confusing, so it is called out. Deleting
  // a new-format order for good never steps the count back into the old ones.
  const reformatted =
    before.lastNumber > 0 &&
    (merged.prefix !== before.prefix || merged.separator !== before.separator || merged.padding !== before.padding)
  const after = await prisma.numberSeries.update({
    where: { id: before.id },
    data: { ...data, ...(reformatted ? { reuseFloor: before.lastNumber } : {}) },
  })

  await writeAuditLog(req, {
    module: SETTINGS,
    action: 'UPDATE',
    entityType: 'NumberSeries',
    entityId: after.id,
    before,
    after,
  })

  res.json({
    success: true,
    data: { ...after, ...(await shownNumbers(after)) },
    message:
      before.lastNumber > 0 && data.prefix && data.prefix !== before.prefix
        ? `${before.lastNumber} document(s) already use the old prefix. They keep their existing numbers.`
        : undefined,
  })
})

// ═══════════════════════════════════════════
// TAX RATES
// ═══════════════════════════════════════════

router.get('/tax-rates', requirePermission(SETTINGS, 'view'), async (_req, res) => {
  const rates = await prisma.taxRate.findMany({
    where: { companyId: await companyId() },
    orderBy: { rate: 'asc' },
  })
  res.json({ success: true, data: rates.map((r) => ({ ...r, rate: Number(r.rate) })) })
})

router.post('/tax-rates', requirePermission(SETTINGS, 'create'), async (req: AuthRequest, res) => {
  const data = createTaxRateSchema.parse(req.body)
  const company = await companyId()

  const created = await prisma.$transaction(async (tx) => {
    if (data.isDefault) await tx.taxRate.updateMany({ where: { companyId: company }, data: { isDefault: false } })
    return tx.taxRate.create({ data: { ...data, companyId: company } })
  })

  await writeAuditLog(req, {
    module: SETTINGS,
    action: 'CREATE',
    entityType: 'TaxRate',
    entityId: created.id,
    after: created,
  })

  res.status(201).json({ success: true, data: { ...created, rate: Number(created.rate) } })
})

router.patch('/tax-rates/:id', requirePermission(SETTINGS, 'edit'), async (req: AuthRequest, res) => {
  const data = updateTaxRateSchema.parse(req.body)

  const before = await prisma.taxRate.findUnique({ where: { id: req.params.id } })
  if (!before) throw new AppError('Tax rate not found', 404, 'NOT_FOUND')

  // Exactly one rate may be the default, so setting a new one clears the rest
  // in the same transaction.
  const after = await prisma.$transaction(async (tx) => {
    if (data.isDefault) {
      await tx.taxRate.updateMany({
        where: { companyId: before.companyId, id: { not: before.id } },
        data: { isDefault: false },
      })
    }
    return tx.taxRate.update({ where: { id: before.id }, data })
  })

  await writeAuditLog(req, {
    module: SETTINGS,
    action: 'UPDATE',
    entityType: 'TaxRate',
    entityId: after.id,
    before,
    after,
  })

  res.json({ success: true, data: { ...after, rate: Number(after.rate) } })
})

router.delete('/tax-rates/:id', requirePermission(SETTINGS, 'delete'), async (req: AuthRequest, res) => {
  const before = await prisma.taxRate.findUnique({ where: { id: req.params.id } })
  if (!before) throw new AppError('Tax rate not found', 404, 'NOT_FOUND')

  const after = await prisma.taxRate.update({ where: { id: before.id }, data: { isActive: false } })

  await writeAuditLog(req, {
    module: SETTINGS,
    action: 'DELETE',
    entityType: 'TaxRate',
    entityId: after.id,
    before,
    after,
  })

  res.json({ success: true, message: `${before.name} is no longer offered on new documents.` })
})

// ═══════════════════════════════════════════
// TDS SECTIONS
// ═══════════════════════════════════════════

/** A section with its history, numbers as numbers, oldest rate first. */
type SectionWithRates = Prisma.TdsSectionGetPayload<{ include: { rates: true } }>
const shapeSection = (s: SectionWithRates) => ({
  ...s,
  rate: Number(s.rate),
  rates: [...s.rates]
    .sort((a, b) => a.effectiveFrom.getTime() - b.effectiveFrom.getTime())
    .map((r) => ({
      ...r,
      rate: Number(r.rate),
      noPanRate: r.noPanRate == null ? null : Number(r.noPanRate),
      singleLimit: r.singleLimit == null ? null : Number(r.singleLimit),
      yearlyLimit: r.yearlyLimit == null ? null : Number(r.yearlyLimit),
    })),
})

/**
 * Writes today's rate onto the section, from its history.
 *
 * The section's own `rate` is only what the list shows at a glance; every
 * bill reads the history for its own date. Kept in step after each change so
 * the two never disagree about today.
 */
async function syncSectionRate(tx: Prisma.TransactionClient, sectionId: string) {
  const section = await tx.tdsSection.findUniqueOrThrow({
    where: { id: sectionId },
    include: { rates: true },
  })
  const today = termsOn(section, new Date())
  await tx.tdsSection.update({ where: { id: sectionId }, data: { rate: today.rate } })
}

router.get('/tds-sections', requirePermission(SETTINGS, 'view'), async (_req, res) => {
  const sections = await prisma.tdsSection.findMany({
    where: { companyId: await companyId() },
    include: { rates: true },
    orderBy: [{ section: 'asc' }, { label: 'asc' }],
  })
  res.json({ success: true, data: sections.map(shapeSection) })
})

router.post('/tds-sections', requirePermission(SETTINGS, 'create'), async (req: AuthRequest, res) => {
  const { effectiveFrom, noPanRate, singleLimit, yearlyLimit, ...data } = createTdsSectionSchema.parse(
    req.body
  )
  const company = await companyId()

  const created = await prisma.$transaction(async (tx) => {
    if (data.isDefault) await tx.tdsSection.updateMany({ where: { companyId: company }, data: { isDefault: false } })
    const section = await tx.tdsSection.create({
      data: {
        ...data,
        companyId: company,
        rates: {
          create: {
            // A calendar day, stored as bill dates are (midnight UTC), so a rate
            // from the 1st applies to a bill dated the 1st on any server.
            effectiveFrom: effectiveFrom ?? new Date(new Date().toISOString().slice(0, 10)),
            rate: data.rate,
            noPanRate: noPanRate ?? null,
            singleLimit: singleLimit ?? null,
            yearlyLimit: yearlyLimit ?? null,
          },
        },
      },
    })
    await syncSectionRate(tx, section.id)
    return tx.tdsSection.findUniqueOrThrow({ where: { id: section.id }, include: { rates: true } })
  })

  await writeAuditLog(req, {
    module: SETTINGS,
    action: 'CREATE',
    entityType: 'TdsSection',
    entityId: created.id,
    after: created,
  })

  res.status(201).json({ success: true, data: shapeSection(created) })
})

/**
 * A new rate from a date. The old one stays for the bills dated before it.
 *
 * A row on the same start date is replaced rather than refused: that is
 * somebody correcting a typo in the change they just entered.
 */
router.post('/tds-sections/:id/rates', requirePermission(SETTINGS, 'edit'), async (req: AuthRequest, res) => {
  const data = tdsRateSchema.parse(req.body)
  const before = await prisma.tdsSection.findUnique({ where: { id: req.params.id }, include: { rates: true } })
  if (!before) throw new AppError('TDS section not found', 404, 'NOT_FOUND')

  // A calendar day, stored as bill dates are (midnight UTC).
  const effectiveFrom = new Date(data.effectiveFrom.toISOString().slice(0, 10))

  const after = await prisma.$transaction(async (tx) => {
    await tx.tdsSectionRate.upsert({
      where: { sectionId_effectiveFrom: { sectionId: before.id, effectiveFrom } },
      create: {
        sectionId: before.id,
        effectiveFrom,
        rate: data.rate,
        noPanRate: data.noPanRate ?? null,
        singleLimit: data.singleLimit ?? null,
        yearlyLimit: data.yearlyLimit ?? null,
      },
      update: {
        rate: data.rate,
        noPanRate: data.noPanRate ?? null,
        singleLimit: data.singleLimit ?? null,
        yearlyLimit: data.yearlyLimit ?? null,
      },
    })
    await syncSectionRate(tx, before.id)
    return tx.tdsSection.findUniqueOrThrow({ where: { id: before.id }, include: { rates: true } })
  })

  await writeAuditLog(req, {
    module: SETTINGS,
    action: 'UPDATE',
    entityType: 'TdsSection',
    entityId: after.id,
    before,
    after,
  })

  res.json({ success: true, data: shapeSection(after) })
})

/** Takes back a rate entered by mistake. The last one cannot go. */
router.delete(
  '/tds-sections/:id/rates/:rateId',
  requirePermission(SETTINGS, 'edit'),
  async (req: AuthRequest, res) => {
    const before = await prisma.tdsSection.findUnique({ where: { id: req.params.id }, include: { rates: true } })
    if (!before) throw new AppError('TDS section not found', 404, 'NOT_FOUND')
    if (!before.rates.some((r) => r.id === req.params.rateId)) {
      throw new AppError('That rate is not on this section', 404, 'NOT_FOUND')
    }
    if (before.rates.length <= 1) {
      throw new AppError(
        'A section needs at least one rate. Add the right one first, then remove this.',
        409,
        'LAST_RATE'
      )
    }

    const after = await prisma.$transaction(async (tx) => {
      await tx.tdsSectionRate.delete({ where: { id: req.params.rateId } })
      await syncSectionRate(tx, before.id)
      return tx.tdsSection.findUniqueOrThrow({ where: { id: before.id }, include: { rates: true } })
    })

    await writeAuditLog(req, {
      module: SETTINGS,
      action: 'UPDATE',
      entityType: 'TdsSection',
      entityId: after.id,
      before,
      after,
    })

    res.json({ success: true, data: shapeSection(after) })
  }
)

router.patch('/tds-sections/:id', requirePermission(SETTINGS, 'edit'), async (req: AuthRequest, res) => {
  const data = updateTdsSectionSchema.parse(req.body)

  const before = await prisma.tdsSection.findUnique({ where: { id: req.params.id } })
  if (!before) throw new AppError('TDS section not found', 404, 'NOT_FOUND')

  // Exactly one section may be the default, so setting a new one clears the rest
  // in the same transaction.
  const after = await prisma.$transaction(async (tx) => {
    if (data.isDefault) {
      await tx.tdsSection.updateMany({
        where: { companyId: before.companyId, id: { not: before.id } },
        data: { isDefault: false },
      })
    }
    return tx.tdsSection.update({ where: { id: before.id }, data, include: { rates: true } })
  })

  await writeAuditLog(req, {
    module: SETTINGS,
    action: 'UPDATE',
    entityType: 'TdsSection',
    entityId: after.id,
    before,
    after,
  })

  res.json({ success: true, data: shapeSection(after) })
})

router.delete('/tds-sections/:id', requirePermission(SETTINGS, 'delete'), async (req: AuthRequest, res) => {
  const before = await prisma.tdsSection.findUnique({ where: { id: req.params.id } })
  if (!before) throw new AppError('TDS section not found', 404, 'NOT_FOUND')

  const after = await prisma.tdsSection.update({ where: { id: before.id }, data: { isActive: false } })

  await writeAuditLog(req, {
    module: SETTINGS,
    action: 'DELETE',
    entityType: 'TdsSection',
    entityId: after.id,
    before,
    after,
  })

  res.json({ success: true, message: `${before.label} is no longer offered on new documents.` })
})

// ═══════════════════════════════════════════
// PREFERENCES
// ═══════════════════════════════════════════

/**
 * The subset every signed-in user needs in order to render a screen correctly.
 *
 * Only Admin and MD hold settings:view, but a stitching supervisor still has to
 * see dates in the company's format and the right number of rows per page, so
 * this one is open to anyone with a valid token and carries nothing sensitive.
 */
const DISPLAY_PREFERENCE_KEYS = ['rowsPerPage', 'dateFormat', 'qcInDailyProduction'] as const

router.get('/app', async (_req, res) => {
  const [values, company] = await Promise.all([
    getPreferences(),
    prisma.company.findFirst({ select: { name: true, logoUrl: true } }),
  ])
  const data: Record<string, unknown> = {}
  for (const key of DISPLAY_PREFERENCE_KEYS) data[key] = values[key]
  // The menu carries the company's own name and logo. The logo is kept as a
  // picture of up to 400 KB, so only a fingerprint of it travels here, on
  // every screen; the picture itself comes from /app/logo when it changes.
  data.companyName = company?.name ?? null
  data.logoKey = company?.logoUrl ? createHash('sha1').update(company.logoUrl).digest('hex').slice(0, 12) : null
  res.json({ success: true, data })
})

// The logo for the menu. Open to anyone signed in, like /app: it is printed on
// every document the mill sends out, so there is nothing in it to withhold.
router.get('/app/logo', async (_req, res) => {
  const company = await prisma.company.findFirst({ select: { logoUrl: true } })
  res.json({ success: true, data: { logoUrl: company?.logoUrl ?? null } })
})

router.get('/preferences', requirePermission(SETTINGS, 'view'), async (_req, res) => {
  const values = await getPreferences()
  res.json({ success: true, data: values, definitions: PREFERENCES })
})

router.patch('/preferences', requirePermission(SETTINGS, 'edit'), async (req: AuthRequest, res) => {
  const patch = preferencesPatchSchema.parse(req.body)
  const company = await companyId()

  const before = await getPreferences()

  for (const [key, value] of Object.entries(patch)) {
    await prisma.appSetting.upsert({
      where: { companyId_key: { companyId: company, key } },
      update: { value: value as never },
      create: { companyId: company, key, value: value as never },
    })
  }

  invalidatePreferences()
  const after = await getPreferences()

  await writeAuditLog(req, {
    module: SETTINGS,
    action: 'UPDATE',
    entityType: 'Preferences',
    entityId: company,
    before,
    after,
  })

  res.json({ success: true, data: after })
})

// ═══════════════════════════════════════════
// PRINTED DOCUMENTS
// ═══════════════════════════════════════════

/** Every document type we can print, in the order it appears on the tab. */
const DOC_TYPES = [
  { docType: 'SO', label: 'Sales Order', defaultTitle: 'SALES ORDER' },
  { docType: 'INV', label: 'Sales Invoice', defaultTitle: 'TAX INVOICE' },
  { docType: 'PO', label: 'Purchase Order', defaultTitle: 'PURCHASE ORDER' },
  { docType: 'DC', label: 'Delivery Challan', defaultTitle: 'DELIVERY CHALLAN' },
  // Our goods out to a job worker: its own document, never the delivery challan (28 Nov 2026).
  { docType: 'JW', label: 'Job Work Challan', defaultTitle: 'DELIVERY CHALLAN' },
  { docType: 'RCPT', label: 'Payment Receipt', defaultTitle: 'PAYMENT RECEIPT' },
  { docType: 'QT', label: 'Quotation', defaultTitle: 'QUOTATION' },
  { docType: 'CN', label: 'Credit Note', defaultTitle: 'CREDIT NOTE' },
] as const
/** Printed only where sampling runs (the local pilot until it is rolled out). */
const SAMPLING_DOC_TYPES = [
  { docType: 'SDC', label: 'Sample Delivery Challan', defaultTitle: 'SAMPLE DELIVERY CHALLAN' },
  { docType: 'SCS', label: 'Sample Charges', defaultTitle: 'SAMPLE CHARGES' },
] as const
const docTypes = (): ReadonlyArray<{ docType: string; label: string; defaultTitle: string }> =>
  samplingEnabled() ? [...DOC_TYPES, ...SAMPLING_DOC_TYPES] : DOC_TYPES

const documentTemplateSchema = z.object({
  title: z.string().min(1, 'A heading is required').max(80),
  termsText: z.string().max(4000).optional().nullable(),
  declaration: z.string().max(1000).optional().nullable(),
  footerNote: z.string().max(300).optional().nullable(),
  showHsn: z.boolean().optional(),
  showAmountInWords: z.boolean().optional(),
  showBankDetails: z.boolean().optional(),
  showSignature: z.boolean().optional(),
  copies: z.array(z.string().max(60)).max(4).optional(),
  isActive: z.boolean().optional(),
})

/**
 * Images are held inline as data URLs rather than as files on disk.
 *
 * A logo is a few kilobytes, it belongs to the company record, and keeping it
 * in the database means a backup of the database is a complete backup — no
 * separate uploads folder to lose. The size cap is what stops someone pasting
 * a two-megabyte photograph into a letterhead.
 */
const MAX_IMAGE_BYTES = 400 * 1024

const imageDataUrl = z
  .string()
  .regex(/^data:image\/(png|jpeg|jpg|svg\+xml|webp);base64,/, 'That is not a PNG, JPG, SVG or WebP image')
  .refine((v) => v.length * 0.75 <= MAX_IMAGE_BYTES, {
    message: 'That image is too large. Keep it under 400 KB — a letterhead does not need more.',
  })

const brandingSchema = z.object({
  logoUrl: z.union([imageDataUrl, z.literal('')]).optional().nullable(),
  signatureUrl: z.union([imageDataUrl, z.literal('')]).optional().nullable(),
  bankName: z.string().max(120).optional().nullable(),
  bankBranch: z.string().max(120).optional().nullable(),
  bankAccount: z.string().max(40).optional().nullable(),
  bankIFSC: z
    .union([z.string().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Invalid IFSC code'), z.literal('')])
    .optional()
    .nullable(),
  upiId: z.string().max(80).optional().nullable(),
})

router.get('/documents', requirePermission(SETTINGS, 'view'), async (_req, res) => {
  const company = await prisma.company.findFirst()
  if (!company) throw new AppError('Company profile not set up yet', 404, 'NOT_FOUND')

  const saved = await prisma.documentTemplate.findMany({ where: { companyId: company.id } })
  const byType = new Map(saved.map((d) => [d.docType, d]))

  res.json({
    success: true,
    data: {
      branding: {
        logoUrl: company.logoUrl,
        signatureUrl: company.signatureUrl,
        bankName: company.bankName,
        bankBranch: company.bankBranch,
        bankAccount: company.bankAccount,
        bankIFSC: company.bankIFSC,
        upiId: company.upiId,
      },
      // Every document type is listed whether or not it has been set up, so the
      // screen shows the full set rather than only what happens to exist.
      documents: docTypes().map((t) => {
        const row = byType.get(t.docType)
        return {
          docType: t.docType,
          label: t.label,
          // The old sales order default heading reads as the new one (28 Nov 2026).
          title: (staleTitle(t.docType, row?.title) ? null : row?.title) ?? t.defaultTitle,
          // Until saved: the document's default terms, to edit (the tax invoice's, 28 Nov 2026).
          termsText: row?.termsText?.trim() ? row.termsText : (DEFAULT_TERMS[t.docType] ?? null),
          declaration: row?.declaration ?? null,
          footerNote: row?.footerNote ?? null,
          showHsn: row?.showHsn ?? true,
          showAmountInWords: row?.showAmountInWords ?? true,
          showBankDetails: row?.showBankDetails ?? t.docType === 'INV',
          showSignature: row?.showSignature ?? true,
          copies: row?.copies ?? [],
          isActive: row?.isActive ?? true,
          configured: Boolean(row),
        }
      }),
      // Who the supplier bills, printed on every purchase enquiry (5 Dec 2026).
      purchaseBillTo: await getPurchaseBillTo(),
    },
  })
})

/**
 * The Bill To on purchase enquiries: name, address (one line per printed
 * line) and GSTIN. An app setting, so changing it needs no database change.
 */
const purchaseBillToSchema = z.object({
  name: z.string().trim().min(1, 'Enter the name to bill').max(120),
  address: z.string().max(500).default(''),
  // Left empty: no GSTIN line is printed.
  gstin: z.preprocess((v) => (typeof v === 'string' && !v.trim() ? null : v), gstin),
})

router.patch('/documents/purchase-bill-to', requirePermission(SETTINGS, 'edit'), async (req: AuthRequest, res) => {
  const data = purchaseBillToSchema.parse(req.body)
  const company = await companyId()
  const value = {
    name: data.name,
    // Blank lines at either end are typing, not layout.
    address: data.address.replace(/\r\n/g, '\n').trim(),
    gstin: data.gstin ?? null,
  }

  const before = await getPurchaseBillTo()
  await prisma.appSetting.upsert({
    where: { companyId_key: { companyId: company, key: PURCHASE_BILL_TO_KEY } },
    update: { value },
    create: { companyId: company, key: PURCHASE_BILL_TO_KEY, value },
  })

  await writeAuditLog(req, {
    module: SETTINGS,
    action: 'UPDATE',
    entityType: 'PurchaseBillTo',
    entityId: company,
    before,
    after: value,
  })

  res.json({ success: true, data: value, message: 'Saved. Every purchase enquiry now prints this Bill To.' })
})

router.patch('/documents/branding', requirePermission(SETTINGS, 'edit'), async (req: AuthRequest, res) => {
  const data = brandingSchema.parse(req.body)

  const before = await prisma.company.findFirst()
  if (!before) throw new AppError('Company profile not set up yet', 404, 'NOT_FOUND')

  // An empty string means "remove this", which is different from not sending it.
  const clean = Object.fromEntries(
    Object.entries(data).map(([k, v]) => [k, v === '' ? null : v]),
  )

  const after = await prisma.company.update({ where: { id: before.id }, data: clean })

  await writeAuditLog(req, {
    module: SETTINGS,
    action: 'UPDATE',
    entityType: 'DocumentBranding',
    entityId: after.id,
    // The images are large and unreadable in a log; record only that they moved.
    before: { ...before, logoUrl: Boolean(before.logoUrl), signatureUrl: Boolean(before.signatureUrl) },
    after: { ...after, logoUrl: Boolean(after.logoUrl), signatureUrl: Boolean(after.signatureUrl) },
  })

  res.json({ success: true, message: 'Saved.' })
})

router.patch('/documents/:docType', requirePermission(SETTINGS, 'edit'), async (req: AuthRequest, res) => {
  const docType = req.params.docType.toUpperCase()
  const known = docTypes().find((t) => t.docType === docType)
  if (!known) throw new AppError(`There is no ${docType} document`, 404, 'UNKNOWN_DOC_TYPE')

  const data = documentTemplateSchema.parse(req.body)
  const company = await companyId()

  const before = await prisma.documentTemplate.findUnique({
    where: { companyId_docType: { companyId: company, docType } },
  })

  const after = await prisma.documentTemplate.upsert({
    where: { companyId_docType: { companyId: company, docType } },
    update: {
      ...data,
      termsText: data.termsText ?? null,
      declaration: data.declaration ?? null,
      footerNote: data.footerNote ?? null,
    },
    create: {
      companyId: company,
      docType,
      title: data.title,
      termsText: data.termsText ?? null,
      declaration: data.declaration ?? null,
      footerNote: data.footerNote ?? null,
      showHsn: data.showHsn ?? true,
      showAmountInWords: data.showAmountInWords ?? true,
      showBankDetails: data.showBankDetails ?? docType === 'INV',
      showSignature: data.showSignature ?? true,
      copies: data.copies ?? [],
      isActive: data.isActive ?? true,
    },
  })

  await writeAuditLog(req, {
    module: SETTINGS,
    action: before ? 'UPDATE' : 'CREATE',
    entityType: 'DocumentTemplate',
    entityId: after.id,
    before,
    after,
  })

  res.json({ success: true, data: { ...after, label: known.label } })
})

// ═══════════════════════════════════════════
// ASSISTANT
// ═══════════════════════════════════════════

const aiSettingsSchema = z.object({
  provider: z.enum(['openai', 'gemini']).optional(),
  // An empty string clears the key; undefined leaves it alone.
  apiKey: z.string().max(200).optional(),
  model: z.string().max(60).optional(),
  enabled: z.boolean().optional(),
  dailySummary: z.boolean().optional(),
})

/** Everything the assistant screen needs, minus the one thing it must never get. */
function aiPayload(config: Awaited<ReturnType<typeof getAiConfig>>) {
  return {
    provider: config.provider,
    providerLabel: PROVIDER_LABEL[config.provider],
    // The key itself is never sent back — only enough to show one is saved.
    configured: Boolean(config.apiKey),
    keyHint: maskKey(config.apiKey),
    source: config.source,
    model: config.model,
    enabled: config.enabled,
    dailySummary: config.dailySummary,
    models: AI_MODELS,
    /** Which providers already have a key, so the screen can say so. */
    available: config.available,
    /** Explains the guardrail on screen rather than offering it as a toggle. */
    permissionScoped: true,
  }
}

router.get('/ai', requirePermission(SETTINGS, 'view'), async (_req, res) => {
  res.json({ success: true, data: aiPayload(await getAiConfig(true)) })
})

router.patch('/ai', requirePermission(SETTINGS, 'edit'), async (req: AuthRequest, res) => {
  const data = aiSettingsSchema.parse(req.body)
  const company = await companyId()

  // A model belongs to one provider. Saving a Gemini model against OpenAI would
  // leave the assistant broken in a way the screen would still call configured.
  if (data.model) {
    const chosen = AI_MODELS.find((m) => m.value === data.model)
    const provider = data.provider ?? (await getAiConfig()).provider
    if (!chosen) throw new AppError('That model is not one we support', 400, 'INVALID_MODEL')
    if (chosen.provider !== provider) {
      throw new AppError(
        `${chosen.label.split(' —')[0]} is a ${PROVIDER_LABEL[chosen.provider]} model, and the assistant is set to ${PROVIDER_LABEL[provider]}.`,
        400,
        'MODEL_PROVIDER_MISMATCH',
      )
    }
  }

  await saveAiConfig(company, {
    ...(data.provider !== undefined ? { provider: data.provider } : {}),
    ...(data.apiKey !== undefined ? { apiKey: data.apiKey.trim() || null } : {}),
    ...(data.model !== undefined ? { model: data.model } : {}),
    ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
    ...(data.dailySummary !== undefined ? { dailySummary: data.dailySummary } : {}),
  })

  const after = await getAiConfig(true)

  // The key must never reach the audit trail, so only the fact of a change is
  // recorded alongside the settings that are safe to keep.
  await writeAuditLog(req, {
    module: SETTINGS,
    action: 'UPDATE',
    entityType: 'AssistantSettings',
    entityId: company,
    after: {
      apiKeyChanged: data.apiKey !== undefined,
      provider: after.provider,
      model: after.model,
      enabled: after.enabled,
      dailySummary: after.dailySummary,
    },
  })

  res.json({ success: true, data: aiPayload(after) })
})

/**
 * Asks the model a trivial question and reports what came back.
 *
 * A key that merely exists proves nothing — it can be revoked, mistyped, or out
 * of credit — so this asks the real provider a real question. The provider
 * adapter already turns the common failures into sentences a mill owner can act
 * on, which is why there is no error handling of its own here beyond catching.
 */
router.post('/ai/test', requirePermission(SETTINGS, 'edit'), async (_req, res) => {
  const started = Date.now()
  try {
    const { provider, model } = await testAssistant()
    res.json({
      success: true,
      message: `${PROVIDER_LABEL[provider]} answered in ${Date.now() - started} ms.`,
      model,
    })
  } catch (err) {
    res.json({
      success: false,
      message:
        err instanceof AppError
          ? err.message
          : `Could not reach the assistant: ${(err as Error).message.slice(0, 160)}`,
    })
  }
})

// ── Tech pack reader (LD-550) ──
// The card under the assistant's: an OpenRouter key, a model and a switch of its
// own, so the chat can stay on OpenAI or Gemini while the reader uses OpenRouter.

/**
 * One five-page tech pack in tokens: what goes in (the pages as pictures and the
 * instructions) and what comes back (the filled-in list). It is an estimate, so
 * the card can say "about $0.04 a tech pack" beside each model; what a read
 * really cost is what OpenRouter reports for it.
 */
const TECH_PACK_TOKENS = { prompt: 20000, completion: 4000 }

const readerSettingsSchema = z
  .object({
    // An empty string clears the key; undefined leaves it alone.
    apiKey: z.string().max(200).optional(),
    // null is Auto; undefined leaves the choice alone.
    pinned: z.string().max(200).nullable().optional(),
    enabled: z.boolean().optional(),
  })
  .strict()

function perTechPackUsd(m: Pick<ReaderModel, 'promptPrice' | 'completionPrice'>): number {
  const usd = m.promptPrice * TECH_PACK_TOKENS.prompt + m.completionPrice * TECH_PACK_TOKENS.completion
  // Prices are tiny floats; to the millionth of a dollar the sum reads back clean.
  return Math.round(usd * 1e6) / 1e6
}

/** Everything the card needs, minus the one thing it must never get. */
function readerView(config: ReaderConfig, models: ReaderModel[]) {
  // Said only when the list was read: with OpenRouter out of reach nothing is known about the pin.
  const pinGone = config.pinned !== null && models.length > 0 && !models.some((m) => m.id === config.pinned)
  return {
    configured: Boolean(config.apiKey),
    keyHint: maskKey(config.apiKey),
    source: config.source,
    enabled: config.enabled,
    pinned: config.pinned,
    auto: config.auto
      ? { id: config.auto.id, name: config.auto.name, perTechPackUsd: perTechPackUsd(config.auto), checkedAt: config.auto.checkedAt }
      : null,
    pinNote: pinGone ? `${config.pinned} can no longer read a tech pack, so Auto is used.` : null,
    models: models.map((m) => ({ id: m.id, name: m.name, perTechPackUsd: perTechPackUsd(m) })),
  }
}

/** The list for the Pin choice. A card that cannot get it still opens and still saves; it just offers no models. */
const readerModelsOrNone = (): Promise<ReaderModel[]> => fetchReadingModels().catch(() => [])

// Reading only. resolveReaderModel would keep a fresh Auto answer, and opening a
// screen must not change which model reads; Check again does that, on purpose.
router.get('/ai/reader', requirePermission(SETTINGS, 'view'), async (_req, res) => {
  const [config, models] = await Promise.all([getReaderConfig(true), readerModelsOrNone()])
  res.json({ success: true, data: readerView(config, models) })
})

router.patch('/ai/reader', requirePermission(SETTINGS, 'edit'), async (req: AuthRequest, res) => {
  const data = readerSettingsSchema.parse(req.body)
  // Refused before anything is saved, and without repeating what was typed.
  const typedKey = data.apiKey?.trim()
  if (typedKey && !isReaderKeyFormat(typedKey))
    throw new AppError('An OpenRouter key has only letters, numbers and symbols, with no spaces.', 400, 'INVALID_KEY')
  const company = await companyId()

  // undefined leaves the choice alone; null, blank or "auto" is Auto.
  const typed = data.pinned?.trim()
  const pin = data.pinned === undefined ? undefined : typed && typed !== 'auto' ? typed : null

  // A pin is worth saving only if the reader could use it, and that is known only
  // from OpenRouter's list. It is asked before anything is saved, so a refused
  // pin does not leave the key or the switch half-changed.
  let models: ReaderModel[] | null = null
  if (pin) {
    try {
      models = await fetchReadingModels()
    } catch {
      throw new AppError(
        'A pin cannot be checked while OpenRouter is unreachable. Try again in a minute, or leave the model on Auto.',
        502,
        'OPENROUTER_UNREACHABLE',
      )
    }
    if (!models.some((m) => m.id === pin)) {
      throw new AppError(`${pin} is not one of the models that can read a tech pack.`, 400, 'INVALID_MODEL')
    }
  }

  await saveReaderConfig(company, {
    ...(data.apiKey !== undefined ? { apiKey: data.apiKey } : {}),
    ...(pin !== undefined ? { pinned: pin } : {}),
    ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
  })

  const after = await getReaderConfig(true)

  // The key must never reach the audit trail, so only the fact of a change is recorded.
  await writeAuditLog(req, {
    module: SETTINGS,
    action: 'UPDATE',
    entityType: 'TechPackReaderSettings',
    entityId: company,
    after: { apiKeyChanged: data.apiKey !== undefined, pinned: after.pinned, enabled: after.enabled },
  })

  res.json({ success: true, data: readerView(after, models ?? (await readerModelsOrNone())) })
})

/** Check again: makes Auto's pick now (low cost and fast, see autoModel), whatever the 24 hours say, and keeps it. */
router.post('/ai/reader/check', requirePermission(SETTINGS, 'edit'), async (_req, res) => {
  await resolveReaderModel({ recheck: true })
  const [config, models] = await Promise.all([getReaderConfig(true), readerModelsOrNone()])
  res.json({ success: true, data: readerView(config, models) })
})

/**
 * Asks OpenRouter about the saved key: whether it is accepted, and what is left on it.
 *
 * Every answer is a sentence written here. What OpenRouter sends back is never
 * passed on, because an error body can echo the key it was sent.
 */
async function readerKeyStatus(apiKey: string): Promise<{ success: boolean; message: string; creditUsd: number | null }> {
  const fail = (message: string) => ({ success: false, message, creditUsd: null })

  let answer: Response
  try {
    answer = await fetch(`${OPENROUTER_BASE}/key`, {
      headers: { accept: 'application/json', authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(15_000),
    })
  } catch {
    return fail('Could not reach OpenRouter. Check the connection and try again.')
  }

  if (answer.status === 401) return fail('OpenRouter did not accept this key. Copy it again from openrouter.ai/keys and replace it.')
  if (answer.status === 402) return fail('The OpenRouter key is out of credit.')
  if (answer.status === 403 || answer.status === 429) return fail('OpenRouter is limiting requests. Try again in a minute.')
  if (!answer.ok) return fail(`OpenRouter answered with an error (${answer.status}). Try again in a minute.`)

  const body = (await answer.json().catch(() => null)) as { data?: { limit_remaining?: unknown } } | null
  const left = body?.data?.limit_remaining
  // A key with no spending limit has no figure to show: null, not zero.
  const creditUsd = typeof left === 'number' && Number.isFinite(left) ? left : null

  if (creditUsd === null) return { success: true, message: 'The key works. It has no spending limit set.', creditUsd }
  if (creditUsd <= 0) return { success: false, message: 'The OpenRouter key is out of credit.', creditUsd }
  return { success: true, message: `The key works. $${creditUsd.toFixed(2)} left on this key.`, creditUsd }
}

// Tests whatever is saved (or set in the server's own settings), not a key still in the box.
router.post('/ai/reader/test', requirePermission(SETTINGS, 'edit'), async (_req, res) => {
  const { apiKey } = await getReaderConfig(true)
  if (!apiKey) {
    res.json({ success: false, message: 'No OpenRouter key is saved.', creditUsd: null })
    return
  }
  res.json(await readerKeyStatus(apiKey))
})

// ═══════════════════════════════════════════
// FILE STORAGE
// ═══════════════════════════════════════════

const storageSettingsSchema = z.object({
  url: z
    .string()
    .trim()
    .max(200)
    .url('Paste the project address, like https://abcd.supabase.co'),
  serviceKey: z.string().trim().min(20, 'That is too short to be a service key').max(400),
})

/** What the File storage card shows. Never the key: only its last four characters. */
function storagePayload(config: StorageConfig, req: AuthRequest) {
  return {
    configured: Boolean(config.url && config.key),
    source: config.source,
    url: config.url,
    keyHint: maskKey(config.key),
    // The service key opens the whole file store, so only Super Admin sets it;
    // and the server's own settings win, so there is nothing to change here then.
    canChange: Boolean(req.user?.superAdmin) && config.source !== 'environment',
  }
}

router.get('/storage', requirePermission(SETTINGS, 'view'), async (req: AuthRequest, res) => {
  res.json({ success: true, data: storagePayload(await getStorageConfig(true), req) })
})

router.patch('/storage', requirePermission(SETTINGS, 'edit'), async (req: AuthRequest, res) => {
  if (!req.user?.superAdmin) {
    throw new AppError('Only a Super Admin can change where files are stored.', 403, 'FORBIDDEN')
  }
  if ((await getStorageConfig(true)).source === 'environment') {
    throw new AppError(
      'The server’s own settings already say where files go, and they come first. Change them there.',
      409,
      'STORAGE_FROM_ENVIRONMENT',
    )
  }
  // Said in words, not as the generic "Validation error": this box is filled by
  // people pasting from another screen, and the browser likes to fill it too.
  const parsed = storageSettingsSchema.safeParse(req.body)
  if (!parsed.success) {
    throw new AppError(parsed.error.issues[0]?.message ?? 'Check the two boxes.', 400, 'BAD_STORAGE_INPUT')
  }
  const data = parsed.data
  const url = data.url.replace(/\/+$/, '')
  const host = new URL(url)
  // Only a Supabase project over https: the key is sent to this address, and
  // the server asks it a question before anything is saved.
  if (host.protocol !== 'https:' || !host.hostname.endsWith('.supabase.co') || host.pathname !== '/') {
    throw new AppError('Use the project address from Supabase, like https://abcd.supabase.co', 400, 'BAD_STORAGE_URL')
  }
  const check = await checkStorageAccess(url, data.serviceKey)
  if (!check.ok) throw new AppError(check.message, 400, 'STORAGE_CHECK_FAILED')

  const before = await getStorageConfig(true)
  await saveStorageConfig(await companyId(), { url, key: data.serviceKey })
  const after = await getStorageConfig(true)

  // The key must never reach the audit trail: only that it changed.
  await writeAuditLog(req, {
    module: SETTINGS,
    action: 'UPDATE',
    entityType: 'FileStorageSettings',
    entityId: 'file-storage',
    before: { url: before.url, configured: before.source !== 'none' },
    after: { url: after.url, serviceKeyChanged: true },
  })

  res.json({ success: true, message: check.message, data: storagePayload(after, req) })
})

// ═══════════════════════════════════════════
// ACTIVITY TRAIL
// ═══════════════════════════════════════════

router.get('/activity', requirePermission(ADMIN, 'view'), async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1)
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25))

  const where: Record<string, unknown> = {}
  if (typeof req.query.module === 'string' && req.query.module) where.module = req.query.module
  if (typeof req.query.action === 'string' && req.query.action) where.action = req.query.action
  if (typeof req.query.userId === 'string' && req.query.userId) where.userId = req.query.userId

  const [rows, total] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      include: { user: { select: { id: true, name: true, email: true } } },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.auditLog.count({ where }),
  ])

  res.json({
    success: true,
    data: rows.map((r) => ({
      id: r.id,
      module: r.module,
      moduleLabel: MODULE_LABELS[r.module] ?? r.module,
      action: r.action,
      entityType: r.entityType,
      entityId: r.entityId,
      user: r.user,
      ipAddress: r.ipAddress,
      createdAt: r.createdAt,
      changed: changedFields(r.before, r.after),
    })),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  })
})

/**
 * Names the fields that actually differ between two audit snapshots. The full
 * before/after objects are far too wide to read in a list, and on an update
 * almost every field is unchanged.
 */
function changedFields(before: unknown, after: unknown): string[] {
  if (!before || !after || typeof before !== 'object' || typeof after !== 'object') return []

  const a = before as Record<string, unknown>
  const b = after as Record<string, unknown>
  const skip = new Set(['updatedAt', 'createdAt'])

  return Object.keys(b)
    .filter((k) => !skip.has(k))
    .filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]))
}

// ═══════════════════════════════════════════
// SYSTEM
// ═══════════════════════════════════════════

/**
 * What is connected and what is not. Every answer is measured rather than
 * assumed, because a status screen that reports from configuration alone will
 * happily claim a dead database is fine.
 */
router.get('/system', requirePermission(SETTINGS, 'view'), async (_req, res) => {
  const startedAt = Date.now()

  let database: { connected: boolean; latencyMs: number | null; error?: string }
  try {
    await prisma.$queryRaw`SELECT 1`
    database = { connected: true, latencyMs: Date.now() - startedAt }
  } catch (err) {
    database = { connected: false, latencyMs: null, error: (err as Error).message }
  }

  const [users, roles, auditEntries, company] = await Promise.all([
    prisma.user.count({ where: { status: 'ACTIVE' } }),
    prisma.role.count(),
    prisma.auditLog.count(),
    prisma.company.findFirst({ select: { name: true, currentFY: true } }),
  ])

  // The .env template ships every credential as "your-something". Treating one
  // of those as a real value makes this screen claim a connection that does not
  // exist, which is worse than saying nothing — so a placeholder counts as unset.
  const configured = (...names: string[]) =>
    names.every((name) => {
      const value = process.env[name]
      return Boolean(value) && !value!.startsWith('your-')
    })

  // The assistant's key can live in Settings as well as in .env, so this asks
  // the config rather than the environment. Reading only .env made the screen
  // report "not connected" for a key that was working perfectly.
  const ai = await getAiConfig()
  // File storage can be set in Settings too, so this asks its config as well.
  const files = await getStorageConfig().catch(() => ({ url: null, key: null, source: 'none' as const }))
  const emailConfigured = configured('SMTP_HOST', 'SMTP_USER', 'SMTP_PASS')
  const whatsappConfigured = configured('WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID')

  res.json({
    success: true,
    data: {
      company: company?.name ?? null,
      financialYear: company?.currentFY ?? null,
      database,
      counts: { activeUsers: users, roles, auditEntries },
      connections: [
        {
          key: 'database',
          name: 'Database (Supabase)',
          connected: database.connected,
          detail: database.connected
            ? `Answered in ${database.latencyMs} ms`
            : 'Not reachable — the ERP cannot save anything',
        },
        {
          key: 'ai',
          name: `AI assistant (${PROVIDER_LABEL[ai.provider]})`,
          connected: Boolean(ai.apiKey) && ai.enabled,
          detail: !ai.apiKey
            ? 'No API key set, so the assistant cannot answer'
            : !ai.enabled
              ? 'A key is saved but the assistant is switched off'
              : `Model ${ai.model}, key from ${ai.source === 'settings' ? 'Settings' : 'the server file'}`,
        },
        {
          key: 'files',
          name: 'File storage (attachments)',
          connected: files.source !== 'none',
          detail:
            files.source === 'none'
              ? 'Not set up, so no file can be attached'
              : `Set in ${files.source === 'settings' ? 'Settings' : 'the server file'}`,
        },
        {
          key: 'whatsapp',
          name: 'WhatsApp notifications',
          connected: whatsappConfigured,
          detail: whatsappConfigured ? 'Access token set' : 'Not set up yet',
        },
        {
          key: 'email',
          name: 'Email notifications',
          connected: emailConfigured,
          detail: emailConfigured
            ? `Sending through ${process.env.SMTP_HOST}`
            : 'Not set up yet — no mail will go out',
        },
      ],
      server: {
        environment: process.env.NODE_ENV ?? 'development',
        node: process.version,
        uptimeSeconds: Math.floor(process.uptime()),
      },
    },
  })
})

export default router
