import { Router } from 'express'
import { AuthRequest, userCan } from '../middleware/auth'
import { AppError } from '../middleware/errorHandler'
import { getPrintHeader } from '../lib/printData'
import { DOC_RULES } from '../services/purchaseNote.service'

const router = Router()

/**
 * Which module each document code belongs to — the codes a form may preview before it saves
 * (15 Dec 2026: the purchase forms' preview, for every module). A later phase adds its
 * documents here.
 */
export const PREVIEW_DOC_MODULE: Record<string, 'purchase' | 'sales' | 'inventory' | 'production'> = {
  ...Object.fromEntries(['ENQ', 'PO', 'GRN', 'PB', 'PRC', 'SPAY', 'QC', ...Object.values(DOC_RULES).map((r) => r.series)].map((c) => [c, 'purchase' as const])),
  QT: 'sales',
  SO: 'sales',
  INV: 'sales',
  DC: 'sales',
  CN: 'sales',
  RCPT: 'sales',
  CMR: 'inventory',
  // Job Work In and Out (16 Dec 2026, phase 2): receipt, send-out challan, order, receive note.
  CGRN: 'inventory',
  JW: 'inventory',
  JWO: 'inventory',
  JWB: 'inventory',
  // Inventory and production (16 Dec 2026, phase 3): stock transfer note, material issue slip.
  STN: 'inventory',
  MR: 'inventory',
  // The transfer card between two steps of the floor.
  PTC: 'production',
}

/**
 * The letterhead and template wording a document prints with, for the preview a form shows
 * before it saves: the same company block, title, terms and footer the printed sheet reads.
 * Only a code in the map, and only to somebody who may view that code's module — what they
 * could already see on the printed sheet.
 */
router.get('/:docType', async (req: AuthRequest, res) => {
  const code = String(req.params.docType).toUpperCase()
  const module = PREVIEW_DOC_MODULE[code]
  if (!module) throw new AppError('No such document', 404, 'NOT_FOUND')
  if (!userCan(req.user, module, 'view')) {
    throw new AppError(`Your role does not allow you to open ${module}. Ask an administrator to change it in Settings → People.`, 403, 'FORBIDDEN')
  }
  res.json({ success: true, data: await getPrintHeader(code) })
})

export default router
