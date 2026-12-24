import type { Prisma, PrismaClient } from '@prisma/client'
import { SUPER_ROLE } from '../../lib/accessCatalog'

/*
 * A difference on the floor flagged to the production manager (Step 2 of the after-cutting work, 24 Dec 2026; the
 * owner's decisions 3 and 7): an outside unit counting a challan differently at handover, a count-in that comes
 * out short or over. A notification (the bell) to everyone who may approve production — the Production Manager
 * role, the Super Admin, and any role given production approval — with a link to the card. What was sent never
 * changes.
 */

type Db = Prisma.TransactionClient | PrismaClient

export async function notifyProductionManagers(db: Db, n: { title: string; message: string; href: string; type: string }) {
  const people = await db.user.findMany({
    where: {
      status: 'ACTIVE',
      OR: [
        { role: { name: { in: ['Production Manager', SUPER_ROLE] } } },
        { role: { permissions: { some: { permission: { module: { startsWith: 'production' }, action: 'approve' } } } } },
      ],
    },
    select: { id: true },
  })
  if (!people.length) return 0
  await db.notification.createMany({
    data: people.map((p) => ({ userId: p.id, channel: 'IN_APP' as const, title: n.title, message: n.message, type: n.type, metadata: { href: n.href } })),
  })
  return people.length
}
