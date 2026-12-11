import { Router } from 'express'
import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { userCan, type AuthRequest } from '../middleware/auth'
import { getNumericPreference } from '../lib/preferences'
import { findSticker, type Sticker } from '../services/sticker/lookup'
import { lineage, neighbours } from '../services/sticker/traceLinks.service'

/*
 * One scan for every sticker (R27, docs/16 Phase 1): a store sticker, a
 * bundle, a lay, a garment, a carton, a shop barcode or a document number,
 * as a scanner, a phone link or a keyboard hands it over. Reads only.
 *
 * Each answer is checked against the module of what was found — a store
 * sticker needs Inventory, a bundle Production — because one address serves
 * them all. The older /packages, /garments and /fg-cartons scans stay.
 */

const router = Router()

const KIND_WORDS: Record<Sticker['kind'], string> = {
  PACKAGE: 'store stickers',
  GARMENT: 'garment tags',
  CARTON: 'cartons',
  BUNDLE: 'bundles',
  LAY: 'cutting lays',
  DOCUMENT: 'that document',
  RETAIL: 'shop barcodes',
}

/** The sticker a code is, refused when nothing has it or the person may not open its kind. */
async function stickerFor(req: AuthRequest, raw: string) {
  const s = await findSticker(prisma, raw)
  if (!s) throw new AppError(`Nothing on file has the code ${raw.trim().toUpperCase()}. Check the sticker, or type the number printed under the QR.`, 404, 'NOT_FOUND')
  if (!userCan(req.user, s.module, 'view')) {
    throw new AppError(`Your role does not allow you to open ${KIND_WORDS[s.kind]}. Ask an administrator to change it in Settings → People.`, 403, 'FORBIDDEN')
  }
  return s
}

/** GET /api/scan/:code — what the code is, with one step of where it came from and where it went. */
router.get('/:code', async (req: AuthRequest, res) => {
  const s = await stickerFor(req, req.params.code)
  const links = s.traceKind ? await neighbours(prisma, s.traceKind, s.code) : { cameFrom: [], wentTo: [] }
  res.json({ success: true, data: { ...s, ...links } })
})

/** GET /api/scan/:code/lineage?dir=up|down — every step back to where it came from, or on to where it went (R30). */
router.get('/:code/lineage', async (req: AuthRequest, res) => {
  const dir = req.query.dir === 'down' ? 'down' : 'up'
  const s = await stickerFor(req, req.params.code)
  const depth = await getNumericPreference('stickerLineageDepth', 12)
  const steps = s.traceKind ? await lineage(prisma, { kind: s.traceKind, code: s.code }, dir, depth) : []
  res.json({ success: true, data: { kind: s.kind, code: s.code, dir, depth, steps } })
})

export default router
