import { Router } from 'express'
import { AuthRequest, userCan } from '../middleware/auth'
import { AppError } from '../middleware/errorHandler'
import { getPrintHeader } from '../lib/printData'
import { DOC_RULES } from '../services/purchaseNote.service'

const router = Router()

type Module = 'purchase' | 'sales' | 'inventory' | 'production'

/**
 * Which module (or modules) each document code belongs to — the codes a form may preview
 * before it saves (15 Dec 2026: the purchase forms' preview, for every module). A code is
 * open to whoever may view ANY of its modules: the job work challan is raised from Inventory
 * and from the Production floor, and either one's view right is enough. A later phase adds
 * its documents here.
 */
export const PREVIEW_DOC_MODULE: Record<string, Module | Module[]> = {
  ...Object.fromEntries(['ENQ', 'PO', 'GRN', 'PB', 'PRC', 'SPAY', 'QC', ...Object.values(DOC_RULES).map((r) => r.series)].map((c) => [c, 'purchase' as const])),
  QT: 'sales',
  SO: 'sales',
  INV: 'sales',
  DC: 'sales',
  CN: 'sales',
  RCPT: 'sales',
  CMR: 'inventory',
  // Job Work In and Out (16 Dec 2026, phase 2): receipt, send-out challan, order, receive note.
  // JW also goes out from the Production floor (Send on to an outside unit), so either
  // module's view right opens its letterhead (16 Dec 2026).
  CGRN: 'inventory',
  JW: ['inventory', 'production'],
  JWO: 'inventory',
  JWB: 'inventory',
  // Inventory and production (16 Dec 2026, phase 3): stock transfer note, material issue slip.
  STN: 'inventory',
  MR: 'inventory',
  // The transfer card between two steps of the floor.
  PTC: 'production',
  // A manufacturing order (16 Dec 2026): no printed sheet, so its preview is a plain summary card,
  // not a document — the same window and rules still gate on this code's right to view.
  MO: 'production',
}

/**
 * The letterhead and template wording a document prints with, for the preview a form shows
 * before it saves: the same company block, title, terms and footer the printed sheet reads.
 * Only a code in the map, and only to somebody who may view at least one of that code's
 * modules — what they could already see on the printed sheet.
 */
router.get('/:docType', async (req: AuthRequest, res) => {
  const code = String(req.params.docType).toUpperCase()
  const entry = PREVIEW_DOC_MODULE[code]
  if (!entry) throw new AppError('No such document', 404, 'NOT_FOUND')
  const modules = Array.isArray(entry) ? entry : [entry]
  if (!modules.some((m) => userCan(req.user, m, 'view'))) {
    throw new AppError(`Your role does not allow you to open ${modules.join(' or ')}. Ask an administrator to change it in Settings → People.`, 403, 'FORBIDDEN')
  }
  res.json({ success: true, data: await getPrintHeader(code) })
})

export default router
