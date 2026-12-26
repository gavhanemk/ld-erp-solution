import { Router } from 'express'
import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { userCan, type AuthRequest } from '../middleware/auth'
import { getNumericPreference } from '../lib/preferences'
import { findSticker, type Sticker } from '../services/sticker/lookup'
import { lineage, neighbours } from '../services/sticker/traceLinks.service'
import { viewSteps, type Module } from '../services/sticker/view'
import { bundleStory, layStory, washLotStory } from '../services/sticker/stories'
import { contractorMaySee, NOT_YOURS } from '../services/sticker/scope'

/*
 * One scan for every sticker (R27, docs/16 Phase 1): a store sticker, a
 * bundle, a lay, a garment, a carton, a shop barcode or a document number,
 * as a scanner, a phone link or a keyboard hands it over. Reads only.
 *
 * Guarding. Every request is signed in (authMiddleware, in index.ts). What a
 * code turns out to be decides the module needed to see it, checked with
 * `view` on that module, as the older scans do:
 *   store sticker, garment, carton, shop barcode, Job Work In receipt,
 *   requisition, floor return, finished goods in, job-work challan or return,
 *   stock adjustment, opening stock                → Inventory
 *   bundle, lay, transfer card, manufacturing order → Production
 *   goods receipt, purchase order                   → Purchase
 *   delivery challan, sales order                   → Sales
 * In the history, an end the person may not open shows its kind and code
 * only (services/sticker/view.ts). The older /packages, /garments and
 * /fg-cartons scans stay as they are.
 */

const router = Router()

const KIND_WORDS: Record<Sticker['kind'], string> = {
  PACKAGE: 'store stickers',
  GARMENT: 'garment tags',
  CARTON: 'cartons',
  BUNDLE: 'bundles',
  LAY: 'cutting lays',
  WASH_LOT: 'wash lots',
  DOCUMENT: 'that document',
  RETAIL: 'shop barcodes',
  BUYER: 'customer barcodes',
}

const mayView = (req: AuthRequest) => (module: Module) => userCan(req.user, module, 'view')

/** The sticker a code is, refused when nothing has it or the person may not open its kind. */
async function stickerFor(req: AuthRequest, raw: string) {
  const s = await findSticker(prisma, raw)
  if (!s) throw new AppError(`Nothing on file has the code ${raw.trim().toUpperCase()}. Check the sticker, or type the number printed under the QR.`, 404, 'NOT_FOUND')
  // A contractor's login opens only what it holds or what is on its way to it (docs/16 R36, E28).
  if (req.user?.contractorId) {
    if (!(await contractorMaySee(prisma, req.user.contractorId, s))) throw new AppError(NOT_YOURS, 403, 'NOT_YOURS')
    // Not the names of others who hold its pieces, nor of the staff who confirmed its sticker.
    return s.bundle ? { ...s, bundle: { ...s.bundle, places: s.bundle.places.map((p) => ({ ...p, holder: null })), sticker: { ...s.bundle.sticker, by: null } } } : s
  }
  if (!userCan(req.user, s.module, 'view')) {
    throw new AppError(`Your role does not allow you to open ${KIND_WORDS[s.kind]}. Ask an administrator to change it in Settings → People.`, 403, 'FORBIDDEN')
  }
  return s
}

/** GET /api/scan/:code — what the code is, with one step of where it came from and where it went. */
router.get('/:code', async (req: AuthRequest, res) => {
  const s = await stickerFor(req, req.params.code)
  const near = s.traceKind ? await neighbours(prisma, s.traceKind, s.code) : { up: [], down: [] }
  const [cameFrom, wentTo] = await Promise.all([viewSteps(prisma, near.up, mayView(req)), viewSteps(prisma, near.down, mayView(req))])
  res.json({ success: true, data: { ...s, cameFrom, wentTo } })
})

/** GET /api/scan/:code/lineage?dir=up|down — every step back to where it came from, or on to where it went (R30). */
router.get('/:code/lineage', async (req: AuthRequest, res) => {
  const dir = req.query.dir === 'down' ? 'down' : 'up'
  const s = await stickerFor(req, req.params.code)
  const depth = await getNumericPreference('stickerLineageDepth', 12)
  const steps = s.traceKind ? await lineage(prisma, { kind: s.traceKind, code: s.code }, dir, depth) : []
  res.json({ success: true, data: { kind: s.kind, code: s.code, dir, depth, steps: await viewSteps(prisma, steps, mayView(req)) } })
})

/**
 * GET /api/scan/:code/story — a bundle's or a lay's history, read off the floor
 * ledger. A store sticker's and a garment's are Track & trace's own
 * (/trace/package/:id, /trace/garment/:code).
 */
router.get('/:code/story', async (req: AuthRequest, res) => {
  const s = await stickerFor(req, req.params.code)
  if (s.kind === 'BUNDLE') return void res.json({ success: true, data: { sticker: s, steps: await bundleStory(prisma, s.id), bundles: [] } })
  if (s.kind === 'LAY') return void res.json({ success: true, data: { sticker: s, ...(await layStory(prisma, s.id)) } })
  if (s.kind === 'WASH_LOT') return void res.json({ success: true, data: { sticker: s, ...(await washLotStory(prisma, s.id)) } })
  throw new AppError(`${s.code}'s history is in Track & trace.`, 400, 'NO_STORY_HERE')
})

export default router
